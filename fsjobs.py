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
two idle hours. Nothing here writes to disk.
"""
import io
import re
import secrets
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
RETRY_WAIT = 15           # seconds to wait after FamilySearch says "too many requests"

_lock = threading.Lock()
_sessions = {}  # token -> {"fs": session, "used": time, "job": job or None}
_jobs = {}      # job id -> Job


class Cancelled(Exception):
    pass


class LoginFailed(Exception):
    pass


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
            "merged": self.merged,
        }


if AVAILABLE:

    class KLSession(Session):
        """A getmyancestors session that reports to the running job instead of a log file."""

        def __init__(self, username, password):
            self.job = None  # set before Session.__init__, which logs in (and logs)
            super().__init__(username, password, timeout=RETRY_WAIT, rate_limit=RATE)

        def write_log(self, text):
            if self.job:
                self.job.note(text)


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
        raise LoginFailed(
            "FamilySearch didn't accept that login. Check the username and password; "
            "if they're right, log in once at familysearch.org (it sometimes wants that) and try again.")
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
            text = merge([job.opts["base"], text])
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


def merge(texts):
    """Combine getmyancestors GEDCOM texts, one person per FamilySearch ID.

    Adapted from mergemyancestors in getmyancestors (GPL-3.0-or-later),
    Copyright (C) 2014-2021 Giulio Genovese and contributors; reads text instead of files.
    """
    tree = Tree()
    indi_counter = fam_counter = 0
    for text in texts:
        # getmyancestors stops reading at a blank line, which would drop everyone after it.
        text = "\n".join(line for line in text.splitlines() if line.strip()) + "\n"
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
    for entry in (*tree.indi.values(), *tree.fam.values()):
        _drop_copies(entry)
    tree.notes = sorted(tree.notes, key=lambda x: x.text)
    for i, n in enumerate(tree.notes):
        n.num = 1 if i == 0 else tree.notes[i - 1].num + (n.text != tree.notes[i - 1].text)
    tree.reset_num()
    out = io.StringIO()
    tree.print(out)
    return out.getvalue()
