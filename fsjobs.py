# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Enthropic Data LLC
"""FamilySearch downloads for Shoebox, built on getmyancestors' Session and Tree classes.

Differences from running getmyancestors by hand:
  * progress (stage, people, requests, FamilySearch slow-downs) is reported to the page;
  * nothing is written unless the download finishes (getmyancestors writes whatever it has when
    stopped, leaving the last people fetched with no family links);
  * a child is still linked to one parent when the other parent's record can't be fetched;
  * settings default to what photo matching needs: no photos, sources or notes, and a
    request rate FamilySearch tolerates;
  * a download can be merged into the tree already loaded, matching people by FamilySearch ID.

Passwords are held only in memory, inside a logged-in session, and dropped on log out or after
two idle hours. The downloads write nothing to disk.

Run as a program it combines tree files:  python fsjobs.py -i a.ged b.ged -o both.ged
"""
import argparse
import collections
import hashlib
import io
import os
import re
import secrets
import sys
import threading
import time
import types

try:
    import getmyancestors.classes.session as _gs
    from getmyancestors.classes.session import Session
    from getmyancestors.classes.tree import Tree, Indi, Fam
    from getmyancestors.classes.gedcom import Gedcom
    AVAILABLE = True
    # On a failed login getmyancestors opens a web browser; a server has none to open.
    _gs.webbrowser = types.SimpleNamespace(open=lambda *a, **k: False)
except ImportError:  # running without getmyancestors: the page hides the download feature
    AVAILABLE = False

FSID = re.compile(r"^[0-9A-Z]{4}-[0-9A-Z]{3,4}$")
SESSION_IDLE = 2 * 3600   # seconds before an unused login is dropped
JOB_KEEP = 3600           # seconds a finished job's result is kept
RATE = 4                  # requests per second: under FamilySearch's throttle in practice
LOGIN_WAIT = 20           # seconds to wait for each answer while logging in
RETRY_WAIT = 15           # seconds to wait after FamilySearch says "too many requests"

_lock = threading.Lock()
_sessions = {}  # token -> {"fs": session, "used": time, "job": job or None}
_jobs = {}      # job id -> Job


class Cancelled(Exception):
    pass


class LoginFailed(Exception):
    pass


class Unavailable(Exception):
    """FamilySearch couldn't be reached or isn't working, so the login wasn't refused."""


REFUSED = ("FamilySearch didn't accept that login. Check the username and password; "
           "if they're right, log in once at familysearch.org (it sometimes wants that) and try again.")


class Job:
    def __init__(self, opts):
        self.id = secrets.token_urlsafe(12)
        self.opts = opts
        self.state = "running"  # running | done | error | cancelled
        self.stage = "Starting"
        self.started = time.time()
        self.finished = None
        self.requests = 0
        self.slowdowns = 0
        self.wait_until = 0.0
        self.cancel = False
        self.tree = None
        self.result = None
        self.error = None
        self.missing = []
        self.notice = None  # something about the result the user should know
        self.merged = bool(opts.get("base"))
        self._lock = threading.Lock()

    def note(self, text):
        """Fed every getmyancestors log line: count requests and FamilySearch slow-downs."""
        if self.cancel:
            raise Cancelled()
        with self._lock:
            if text.startswith("Downloading: "):
                self.requests += 1
            elif text in ("Status code: 429", "Status code: 503"):
                self.slowdowns += 1
                self.wait_until = time.time() + RETRY_WAIT
            elif text.startswith("Status code: 2"):
                self.wait_until = 0.0

    def status(self):
        tree = self.tree
        return {
            "id": self.id,
            "state": self.state,
            "stage": self.stage,
            "people": len(tree.indi) if tree else 0,
            "families": len(tree.fam) if tree else 0,
            "requests": self.requests,
            "slowdowns": self.slowdowns,
            "waiting": self.state == "running" and time.time() < self.wait_until,
            "elapsed": round((self.finished or time.time()) - self.started),
            "error": self.error,
            "missing": self.missing,
            "notice": self.notice,
            "merged": self.merged,
        }


if AVAILABLE:

    class KLSession(Session):
        """A getmyancestors session that reports to the running job instead of a log file."""

        def __init__(self, username, password):
            self.job = None  # set before Session.__init__, which logs in (and logs)
            super().__init__(username, password, timeout=RETRY_WAIT, rate_limit=RATE)

        def request(self, method, url, **kw):
            self.status = None
            kw["timeout"] = kw.get("timeout") or LOGIN_WAIT  # logging in sets none: it could wait for ever
            r = super().request(method, url, **kw)
            self.status = r.status_code
            return r

        def write_log(self, text):
            if self.job:
                self.job.note(text)
            else:
                self.login_note(text)

        def login_note(self, text):
            """Someone is waiting at the login form. getmyancestors would try five times, 15 seconds
            apart, sending a wrong password again each time: stop at the first failure and say why."""
            status = getattr(self, "status", None)
            if text in ("Connection aborted", "Read timed out"):
                raise Unavailable("FamilySearch couldn't be reached. Check the internet connection, or try again later")
            if text == "HTTPError" and (status == 429 or (status or 0) >= 500):
                raise Unavailable("FamilySearch isn't working properly just now. Try again later")
            if text in ("KeyError", "ValueError"):
                raise Unavailable("FamilySearch's login page didn't answer as expected. Try again later")
            if text in ("HTTPError", "Invalid auth request") or '"error"' in text:
                raise LoginFailed(REFUSED)


def _prune():
    """Drop idle logins and old results. Call with _lock held."""
    now = time.time()
    for token, s in list(_sessions.items()):
        if now - s["used"] > SESSION_IDLE and not s["job"]:
            del _sessions[token]
    for jid, job in list(_jobs.items()):
        if job.finished and now - job.finished > JOB_KEEP:
            del _jobs[jid]


def start_pruner(every=60):
    """Prune once a minute, so an idle login is dropped even if nobody uses the page again."""
    def loop():
        while True:
            time.sleep(every)
            with _lock:
                _prune()
    threading.Thread(target=loop, daemon=True).start()


def login(username, password):
    if not AVAILABLE:
        raise LoginFailed("getmyancestors is not installed on the server")
    if not username or not password:
        raise LoginFailed("Enter your FamilySearch username and password")
    try:
        fs = KLSession(username, password)
    except SystemExit:  # getmyancestors exits when FamilySearch wants a browser login
        fs = None
    if not fs or not fs.logged or not fs.fid:
        raise LoginFailed(REFUSED)
    token = secrets.token_urlsafe(24)
    with _lock:
        _prune()
        _sessions[token] = {"fs": fs, "used": time.time(), "job": None}
    return {"token": token, "name": fs.display_name, "fid": fs.fid}


def logout(token):
    with _lock:
        s = _sessions.pop(token, None)
    if s and s["job"]:
        s["job"].cancel = True


def _session(token):
    with _lock:
        _prune()
        s = _sessions.get(token)
        if not s:
            raise LoginFailed("Not logged in to FamilySearch (or the login expired)")
        s["used"] = time.time()
        return s


def _int(v, lo, hi, default):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def start(token, opts):
    s = _session(token)
    ids, base = opts.get("ids") or [], opts.get("base") or None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids) or not isinstance(base, (str, type(None))):
        raise ValueError("Give FamilySearch IDs as a list, and the tree as text")
    ids = [i.strip().upper() for i in ids if i.strip()]
    bad = [i for i in ids if not FSID.match(i)]
    if not ids or bad:
        raise ValueError("Give FamilySearch IDs like KWZX-123" + (f" (not {', '.join(bad)})" if bad else ""))
    if base and "_FSFTID" not in base:
        raise ValueError("The tree that's loaded didn't come from FamilySearch, so it can't be combined")
    lost = without_id(base) if base else 0
    if lost:
        raise ValueError(f"The tree that's loaded has {lost} {'person' if lost == 1 else 'people'} without a "
                         "FamilySearch ID, who would be lost by combining. Download into a separate tree instead")
    o = {
        "ids": ids,
        "ascend": _int(opts.get("ascend"), 0, 10, 6),
        "descend": _int(opts.get("descend"), 0, 4, 2),
        "spouses": bool(opts.get("spouses", True)),
        "memories": bool(opts.get("memories", False)),
        "base": base,
    }
    with _lock:
        if s["job"] and s["job"].state == "running":
            raise ValueError("A download is already running; wait for it or cancel it")
        job = Job(o)
        _jobs[job.id] = job
        s["job"] = job
    threading.Thread(target=_run, args=(s, job), daemon=True).start()
    return job.status()


def job(jid):
    with _lock:
        _prune()
        j = _jobs.get(jid)
    if not j:
        raise KeyError(jid)
    return j


def cancel(jid):
    job(jid).cancel = True


def _run(s, job):
    fs = s["fs"]
    fs.job = job
    try:
        text = crawl(fs, job)
        if job.opts["base"]:
            job.stage = "Combining with your tree"
            text = merge([job.opts["base"], text], notice=lambda m: setattr(job, "notice", m))
        job.opts["base"] = None  # don't keep a second copy of the tree around
        job.result = text
        job.state = "done"
        job.stage = "Done"
    except Cancelled:
        job.state = "cancelled"
        job.stage = "Cancelled"
    except SystemExit:  # getmyancestors exits when FamilySearch wants a browser login
        job.state = "error"
        job.error = "FamilySearch ended the login. Please log in again"
        with _lock:
            for token in [t for t, x in _sessions.items() if x is s]:
                del _sessions[token]
    except Exception as e:  # report, don't kill the server
        job.state = "error"
        job.error = f"{type(e).__name__}: {e}"
    finally:
        job.opts["base"] = None
        job.finished = time.time()
        fs.job = None
        with _lock:
            s["used"] = time.time()  # the idle time starts when the download ends
            if s["job"] is job:
                s["job"] = None


def add_children(tree, fids):
    """Tree.add_children, except that a child whose other parent couldn't be fetched (a
    restricted or merged record) is still linked to the parent that was; getmyancestors drops
    the link in that case."""
    rels = set()
    for fid in fids & tree.indi.keys():
        rels |= tree.indi[fid].children
    if not rels:
        return set()
    tree.add_indis({p for rel in rels for p in rel if p})
    children = set()
    for father, mother, child in rels:
        f = father if father in tree.indi else None
        m = mother if mother in tree.indi else None
        if child in tree.indi and (f or m):
            tree.add_trio(f, m, child)
            children.add(child)
    return children


def crawl(fs, job):
    o = job.opts
    tree = Tree(fs, no_sources=True, no_memories=not o["memories"])
    job.tree = tree
    job.stage = "Starting people"
    tree.add_indis(o["ids"])
    job.missing = [i for i in o["ids"] if i not in tree.indi]
    if not tree.indi:
        raise ValueError("FamilySearch found none of those IDs")
    todo, done = set(tree.indi), set()
    for i in range(o["ascend"]):
        if not todo:
            break
        done |= todo
        job.stage = f"Ancestors: generation {i + 1} of {o['ascend']}"
        todo = tree.add_parents(todo) - done
    todo, done = set(tree.indi), set()
    for i in range(o["descend"]):
        if not todo:
            break
        done |= todo
        job.stage = f"Descendants: generation {i + 1} of {o['descend']}"
        todo = add_children(tree, todo) - done
    if o["spouses"]:
        job.stage = "Spouses and marriages"
        tree.add_spouses(set(tree.indi))
    job.stage = "Writing the tree"
    tree.reset_num()
    out = io.StringIO()
    tree.print(out)
    return out.getvalue()


def without_id(text):
    """How many people in a GEDCOM text have no FamilySearch ID. merge() goes by that ID, so it
    would fold all of them into one person."""
    count, person, has_id = 0, False, False
    for line in text.splitlines():
        words = line.split()
        if words[:1] == ["0"]:
            count += person and not has_id
            person, has_id = words[2:3] == ["INDI"], False
        elif words[:2] == ["1", "_FSFTID"] and len(words) > 2:
            has_id = True
    return count + (person and not has_id)


def _name_key(n):
    return n.given, n.surname, n.prefix, n.suffix, n.note and n.note.text


def _fact_key(f):
    return f.type, f.value or "", f.date, f.place, f.map, f.note and f.note.text


# What makes two entries the same. getmyancestors compares them as objects, so the same birth read
# from two files counts as two.
_SAME = {
    "facts": _fact_key, "birthnames": _name_key, "nicknames": _name_key, "aka": _name_key, "married": _name_key,
    "notes": lambda n: n.text, "memories": lambda m: (m.url, m.description),
    "sources": lambda s: (s[0].fid or s[0].num, s[1]),
}


def _drop_copies(entry):
    """Keep one of each identical event, name, note and so on. Entries that differ at all stay."""
    for attr, key in _SAME.items():
        items = getattr(entry, attr, None)
        if items:
            setattr(entry, attr, set({key(x): x for x in items}.values()))


def _tidy_sources(text):
    """Make a tree's source numbers safe to merge. Returns (text, citations left out).

    Shoebox 0.1.0 and mergemyancestors 1.2.0 could give one number to several sources. Nothing in
    such a file says which was meant, so citations of a shared number are left out: no source is
    better than a stranger's. The source records stay, each with its own number. Sources without a
    REFN (the FamilySearch source ID that merging goes by) get one made from their contents."""
    records = re.split(r"(?m)^(?=0 )", text)
    head = re.compile(r"0 @S(\d+)@ SOUR\b")
    count = collections.Counter(m[1] for m in map(head.match, records) if m)
    spare = max(map(int, count), default=0)
    seen, dropped = set(), 0

    def cite(m):
        nonlocal dropped
        if count[m[1]] == 1:
            return m[0]
        dropped += 1  # shared, or no such source
        return ""
    for i, rec in enumerate(records):
        m = head.match(rec)
        if not m:
            if "SOUR @S" in rec:
                records[i] = re.sub(r"(?m)^1 SOUR @S(\d+)@.*\n(?:[2-9] .*\n)*", cite, rec)
            continue
        first, _, body = rec.partition("\n")
        if m[1] in seen:
            spare += 1
            first = f"0 @S{spare}@ SOUR"
        seen.add(m[1])
        if not re.search(r"(?m)^1 REFN (?!None\s*$)\S", body):
            body = re.sub(r"(?m)^1 REFN\b.*\n", "", body)
            body += f"1 REFN SHOEBOX-{hashlib.sha256(body.encode()).hexdigest()[:16]}\n"
        records[i] = first + "\n" + body
    return "".join(records), dropped


def citations(text):
    """{person's FamilySearch ID, or couple's IDs: {REFN of each source cited}}, read from the text
    without getmyancestors, so it can check getmyancestors' work."""
    records = [r.splitlines() for r in re.split(r"(?m)^(?=0 )", text) if r.startswith("0 @")]
    ids, refn = {}, {}
    for r in records:
        _, xref, kind = r[0].split()[:3]
        tag = {"INDI": "1 _FSFTID ", "SOUR": "1 REFN "}.get(kind)
        for line in r if tag else ():
            if line.startswith(tag):
                (ids if kind == "INDI" else refn)[xref] = line[len(tag):].strip()
    out = collections.defaultdict(set)
    for r in records:
        _, xref, kind = r[0].split()[:3]
        if kind not in ("INDI", "FAM"):
            continue
        tags = collections.defaultdict(list)
        for line in r:
            w = line.split()
            if w[0] == "1" and len(w) > 2:
                tags[w[1]].append(w[2])
        who = ids.get(xref) if kind == "INDI" else tuple(ids.get((tags[t] or [None])[0]) for t in ("HUSB", "WIFE"))
        if tags["SOUR"]:
            out[who] |= {refn.get(x) for x in tags["SOUR"]}
    return dict(out)


def _check_citations(texts, merged):
    """Stop rather than hand over a tree that credits anyone with the wrong sources."""
    want = collections.defaultdict(set)
    for t in texts:
        for who, refs in citations(t).items():
            want[who] |= refs
    got = citations(merged)
    wrong = [who for who in want.keys() | got.keys() if want.get(who, set()) != got.get(who, set())]
    if wrong:
        raise RuntimeError(f"Combining would have mixed up the sources of {len(wrong)} people or couples, so it was stopped")


def merge(texts, notice=None):
    """Combine getmyancestors GEDCOM texts, one person per FamilySearch ID.

    Adapted from mergemyancestors in getmyancestors (GPL-3.0-or-later),
    Copyright (C) 2014-2021 Giulio Genovese and contributors; reads text instead of files,
    and gives every source a new number. Each file numbers its sources from 1, so keeping those
    numbers credits people with each other's sources.

    notice, if given, is called with a message when citations had to be left out.
    """
    tree = Tree()
    indi_counter = fam_counter = dropped = 0
    # getmyancestors stops reading at a blank line, which would drop everyone after it.
    texts = ["\n".join(line for line in t.splitlines() if line.strip()) + "\n" for t in texts]
    for i, text in enumerate(texts):
        texts[i], n = _tidy_sources(text)
        dropped += n
    if dropped and notice:
        notice(f"{dropped} source citations were left out: an earlier merge made it impossible to tell whose they are")
    for text in texts:
        ged = Gedcom(io.StringIO(text), tree)
        for num in ged.indi:
            src = ged.indi[num]
            fid = src.fid
            if fid not in tree.indi:
                indi_counter += 1
                tree.indi[fid] = Indi(tree=tree, num=indi_counter)
                tree.indi[fid].tree = tree
                tree.indi[fid].fid = fid
            dst = tree.indi[fid]
            dst.fams_fid |= src.fams_fid
            dst.famc_fid |= src.famc_fid
            dst.name = dst.name or src.name
            dst.birthnames |= src.birthnames
            dst.nicknames |= src.nicknames
            dst.aka |= src.aka
            dst.married |= src.married
            dst.gender = dst.gender or src.gender
            dst.facts |= src.facts
            dst.notes |= src.notes
            dst.sources |= src.sources
            dst.memories |= src.memories
            for attr in ("baptism", "confirmation", "initiatory", "endowment"):
                if not getattr(dst, attr):
                    setattr(dst, attr, getattr(src, attr))
            if not (dst.sealing_child and dst.sealing_child.famc):
                dst.sealing_child = src.sealing_child
        for num in ged.fam:
            src = ged.fam[num]
            key = (src.husb_fid, src.wife_fid)
            if key not in tree.fam:
                fam_counter += 1
                tree.fam[key] = Fam(*key, tree, fam_counter)
                tree.fam[key].tree = tree
            dst = tree.fam[key]
            dst.chil_fid |= src.chil_fid
            if src.fid:
                dst.fid = src.fid
            dst.facts |= src.facts or set()
            dst.notes |= src.notes or set()
            dst.sources |= src.sources or set()
            dst.sealing_spouse = src.sealing_spouse
    for i, source in enumerate(tree.sources.values(), 1):
        source.num = i
    for entry in (*tree.indi.values(), *tree.fam.values()):
        # People are read before the sources they cite. If an earlier file had the same source, the
        # citation still points at a stand-in with the old number, so point it at the kept one.
        entry.sources = {(tree.sources[s.fid], page) for s, page in entry.sources or ()}
        _drop_copies(entry)
    tree.notes = sorted(tree.notes, key=lambda x: x.text)
    for i, n in enumerate(tree.notes):
        n.num = 1 if i == 0 else tree.notes[i - 1].num + (n.text != tree.notes[i - 1].text)
    tree.reset_num()
    out = io.StringIO()
    tree.print(out)
    _check_citations(texts, out.getvalue())
    return out.getvalue()


def main(argv=None):
    ap = argparse.ArgumentParser(prog="mergemyancestors", description="Combine FamilySearch GEDCOM files into a new one.")
    ap.add_argument("-i", nargs="+", required=True, metavar="FILE", help="tree files to combine")
    ap.add_argument("-o", required=True, metavar="FILE", help="new file to write; must not exist yet")
    a = ap.parse_args(argv)
    if not AVAILABLE:
        sys.exit("getmyancestors is not installed")
    if os.path.exists(a.o):
        sys.exit(f"{a.o} already exists; choose a new name")
    texts = []
    for path in a.i:
        with open(path, encoding="utf-8-sig") as f:
            texts.append(f.read())
        if not re.search(r"(?m)^0 TRLR", texts[-1]):
            sys.exit(f"{path} is empty or cut short")
        lost = without_id(texts[-1])
        if lost:
            sys.exit(f"{path} has {lost} people without a FamilySearch ID, who can't be matched")
    try:
        text = merge(texts, notice=lambda m: print("Note: " + m, file=sys.stderr))
    except RuntimeError as e:
        sys.exit(str(e))
    with open(a.o, "x", encoding="utf-8") as f:
        f.write(text)


if __name__ == "__main__":
    main()
