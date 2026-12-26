# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Enthropic Data LLC
"""FamilySearch tests against a simulated FamilySearch: nothing here goes online.

Everyone in these tests is invented.
"""
import contextlib
import io
import os
import re
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fsjobs  # noqa: E402

PASSWORD = "not-a-real-password"
# id: (name, sex, father, mother)
PEOPLE = {
    "GGGG-001": ("Walter Hollis", "Male", None, None),
    "GGGG-002": ("Clara Benning", "Female", None, None),
    "FFFF-001": ("Arthur Hollis", "Male", "GGGG-001", "GGGG-002"),
    "MMMM-001": ("Edith Marsh", "Female", None, None),
    "CCCC-001": ("George Hollis", "Male", "FFFF-001", "MMMM-001"),
    "CCCC-002": ("Margaret Hollis", "Female", "FFFF-001", "MMMM-001"),
}
COUPLES = {"RRRR-001": ("GGGG-001", "GGGG-002"), "RRRR-002": ("FFFF-001", "MMMM-001")}


class FakeSearch:
    """Answers get_url like FamilySearch does, for the people above."""
    fid, lang, display_name, logged = "CCCC-001", "en", "Test User", True

    def __init__(self, missing=(), on_request=None):
        self.job, self.missing, self.on_request = None, set(missing), on_request

    def _(self, text):
        return text

    def get_url(self, url, headers=None, no_api=False):
        if self.job:
            self.job.note("Downloading: " + url)
        if self.on_request:
            self.on_request(self)
        if url.startswith("/platform/tree/couple-relationships/"):
            return {"relationships": [{"facts": [{"type": "http://gedcomx.org/Marriage",
                    "date": {"original": "1921"}, "attribution": {}}]}]}
        ids = [i for i in url.split("pids=")[1].split(",") if i in PEOPLE and i not in self.missing]
        if not ids:
            return None
        out = {"persons": [], "childAndParentsRelationships": [], "relationships": [],
               "places": [{"id": "P1", "latitude": 44.26, "longitude": -72.57}]}

        def name(kind, given, surname, preferred=False):
            return {"preferred": preferred, "type": "http://gedcomx.org/" + kind, "attribution": {},
                    "nameForms": [{"parts": [{"type": "http://gedcomx.org/Given", "value": given},
                                             {"type": "http://gedcomx.org/Surname", "value": surname}]}]}

        def fact(kind, date, value=None, why=None):
            return {"type": "http://gedcomx.org/" + kind, "date": {"original": date}, **({"value": value} if value else {}),
                    "place": {"original": "Barre, Washington, Vermont", "description": "#P1"},
                    "attribution": {"changeMessage": why} if why else {}}
        for i in ids:
            given, surname = PEOPLE[i][0].split()
            out["persons"].append({"id": i, "living": False, "gender": {"type": "http://gedcomx.org/" + PEOPLE[i][1]},
                "names": [name("BirthName", given, surname, True), name("BirthName", given + " J", surname),
                          name("AlsoKnownAs", given[:3], surname), name("MarriedName", given, "Newname"),
                          name("Nickname", given[:2] + "y", "")],
                "facts": [fact("Birth", "3 MAR 1900", why="From the parish book"), fact("Residence", "1930"),
                          fact("Residence", "1940"), fact("Occupation", "1930", "Farmer"),
                          {"type": "http://familysearch.org/v1/LifeSketch", "value": "A life of " + given, "attribution": {}}]})
        for child, (_, _, f, m) in PEOPLE.items():
            if f and {child, f, m} & set(ids):
                out["childAndParentsRelationships"].append({"parent1": {"resourceId": f},
                    "parent2": {"resourceId": m}, "child": {"resourceId": child}})
        for rid, (a, b) in COUPLES.items():
            if {a, b} & set(ids):
                out["relationships"].append({"type": "http://gedcomx.org/Couple", "id": rid,
                    "person1": {"resourceId": a}, "person2": {"resourceId": b}})
        return out


def people(ged):
    """{FamilySearch ID or name: name} for every person in a GEDCOM text, counting duplicates."""
    out = []
    for rec in re.split(r"(?m)^(?=0 )", ged):
        if re.match(r"0 @\w+@ INDI", rec):
            fid = re.search(r"(?m)^1 _FSFTID (\S+)", rec)
            name = re.search(r"(?m)^1 NAME (.*)$", rec)
            out.append((fid and fid[1], name and re.sub(r"\s+", " ", name[1].replace("/", " ")).strip()))
    return sorted(out, key=str)


def families(ged):
    """{(husband ID, wife ID): {child IDs}} from a GEDCOM text."""
    ids = dict(re.findall(r"(?ms)^0 (@I\d+@) INDI$.*?^1 _FSFTID (\S+)", ged))
    out = {}
    for rec in re.split(r"(?m)^(?=0 )", ged):
        if re.match(r"0 @\w+@ FAM", rec):
            husb, wife, kids = ([ids.get(x) for x in re.findall(rf"(?m)^1 {tag} (\S+)", rec)] for tag in ("HUSB", "WIFE", "CHIL"))
            out[((husb or [None])[0], (wife or [None])[0])] = set(kids)
    return out


def details(ged):
    """{FamilySearch ID or couple: every event, name and note, in order} with notes spelled out, so
    a lost or repeated one shows up whatever numbers the file uses."""
    notes = dict(re.findall(r"(?ms)^0 (@N\d+@) NOTE (.*?)(?=^0 )", ged))
    out = {}
    for rec in re.split(r"(?m)^(?=0 )", ged):
        if not re.match(r"0 @[IF]\d+@ (INDI|FAM)", rec):
            continue
        rec = re.sub(r"@N\d+@", lambda m: notes[m[0]].strip(), rec)
        who = re.search(r"(?m)^1 _FSFTID (\S+)", rec)
        out[who and who[1]] = sorted(x.strip() for x in re.split(r"(?m)^(?=1 )", rec)[1:]
                                     if not re.match(r"1 (FAMS|FAMC|HUSB|WIFE|CHIL)", x))
    return out


def expect(*ids):
    return sorted(((i, PEOPLE[i][0]) for i in ids), key=str)


@unittest.skipUnless(fsjobs.AVAILABLE, "getmyancestors not installed")
class SimulatedFamilySearch(unittest.TestCase):
    def setUp(self):
        for d in (fsjobs._sessions, fsjobs._jobs):
            d.clear()
            self.addCleanup(d.clear)

    def login(self, fs):
        with mock.patch.object(fsjobs, "KLSession", lambda u, p: fs):
            return fsjobs.login("someone", PASSWORD)["token"]

    def run_job(self, fs, ids=("CCCC-001",), **opts):
        token = self.login(fs)
        o = {"ids": list(ids), "ascend": 1, "descend": 1, "spouses": True, **opts}
        job = fsjobs.job(fsjobs.start(token, o)["id"])
        self.wait(job)
        return token, job

    def wait(self, job):
        end = time.time() + 10
        while not job.finished and time.time() < end:
            time.sleep(0.01)
        self.assertTrue(job.finished, "the download never ended")


class DownloadTest(SimulatedFamilySearch):
    def test_download_has_the_right_people_and_links(self):
        _, job = self.run_job(FakeSearch())
        self.assertEqual((job.state, job.error), ("done", None))
        self.assertEqual(people(job.result), expect("FFFF-001", "MMMM-001", "CCCC-001", "CCCC-002"))
        self.assertEqual(families(job.result)[("FFFF-001", "MMMM-001")], {"CCCC-001", "CCCC-002"})
        self.assertIn("1 MARR", job.result)

    def test_more_generations_reach_further(self):
        _, job = self.run_job(FakeSearch(), ascend=2)
        self.assertEqual(people(job.result), expect(*PEOPLE))

    def test_parent_that_cannot_be_fetched_keeps_the_other(self):
        _, job = self.run_job(FakeSearch(missing=["MMMM-001"]), ids=["FFFF-001"], ascend=0)
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual(families(job.result)[("FFFF-001", None)], {"CCCC-001", "CCCC-002"})

    def test_unknown_ids_are_reported(self):
        _, job = self.run_job(FakeSearch(), ids=["CCCC-001", "ZZZZ-999"])
        self.assertEqual((job.state, job.missing), ("done", ["ZZZZ-999"]))
        _, job = self.run_job(FakeSearch(), ids=["ZZZZ-999"])
        self.assertEqual((job.state, job.result), ("error", None))

    def test_cancel_stops_and_gives_no_partial_tree(self):
        reached, go = threading.Event(), threading.Event()

        def pause(fs):
            reached.set()
            go.wait(5)
        token = self.login(FakeSearch(on_request=pause))
        jid = fsjobs.start(token, {"ids": ["CCCC-001"], "ascend": 5})["id"]
        self.assertTrue(reached.wait(5))
        with self.assertRaisesRegex(ValueError, "already running"):
            fsjobs.start(token, {"ids": ["CCCC-001"]})
        fsjobs.cancel(jid)
        go.set()
        self.wait(fsjobs.job(jid))
        self.assertEqual((fsjobs.job(jid).state, fsjobs.job(jid).result), ("cancelled", None))
        fsjobs.start(token, {"ids": ["CCCC-001"]})  # and the login can be used again

    def test_logout_stops_the_download(self):
        reached, go = threading.Event(), threading.Event()

        def pause(fs):
            reached.set()
            go.wait(5)
        token = self.login(FakeSearch(on_request=pause))
        job = fsjobs.job(fsjobs.start(token, {"ids": ["CCCC-001"]})["id"])
        self.assertTrue(reached.wait(5))
        fsjobs.logout(token)
        go.set()
        self.wait(job)
        self.assertEqual(job.state, "cancelled")
        self.assertEqual(fsjobs._sessions, {})

    def test_login_expiring_mid_download_is_reported(self):
        # getmyancestors calls sys.exit when FamilySearch wants a browser login
        def expire(fs):
            sys.exit(2)
        token, job = self.run_job(FakeSearch(on_request=expire))
        self.assertEqual((job.state, job.result), ("error", None))
        self.assertIn("log in", job.error)
        with self.assertRaises(fsjobs.LoginFailed):
            fsjobs.start(token, {"ids": ["CCCC-001"]})


class MergeTest(SimulatedFamilySearch):
    def download(self, *ids, **opts):
        return self.run_job(FakeSearch(), ids=ids, **opts)[1].result

    def test_overlapping_trees_merge_without_loss_or_duplicates(self):
        base = self.download("GGGG-001", ascend=0)  # grandparents and father
        _, job = self.run_job(FakeSearch(), base=base)  # parents and children
        self.assertEqual((job.state, job.error), ("done", None))
        self.assertEqual(people(job.result), expect(*PEOPLE))
        fams = families(job.result)
        self.assertEqual(fams[("GGGG-001", "GGGG-002")], {"FFFF-001"})
        self.assertEqual(fams[("FFFF-001", "MMMM-001")], {"CCCC-001", "CCCC-002"})
        self.assertEqual(len(fams), 2)
        # and everyone has just what a single download of them all gives
        self.assertEqual(details(job.result), details(self.download("CCCC-001", ascend=2)))

    def test_merging_a_tree_with_itself_changes_nobody(self):
        base = self.download("CCCC-001", ascend=2)
        again = fsjobs.merge([base, base])
        self.assertEqual(people(again), people(base))
        self.assertEqual(families(again), families(base))
        self.assertEqual(details(again), details(base))
        george = "\n".join(details(base)["CCCC-001"])
        for kept in ("1 BIRT", "parish book", "LATI", "DATE 1930", "DATE 1940", "Farmer", "Geo ", "Newname", "NICK Gey", "A life of"):
            self.assertIn(kept, george)

    def test_merging_removes_copies_an_older_version_made(self):
        base = self.download("CCCC-001", ascend=2)
        doubled = re.sub(r"(?ms)(^1 (?:BIRT|RESI|MARR)\b.*?)(?=^[01] )", r"\1\1", base)
        self.assertGreater(doubled.count("1 BIRT"), base.count("1 BIRT"))
        self.assertEqual(details(fsjobs.merge([doubled])), details(base))

    def test_events_that_differ_are_all_kept(self):
        base = self.download("CCCC-001")
        for old, new in (("3 MAR 1900", "4 MAR 1900"), ("Barre,", "Berlin,"), ("Farmer", "Baker"), ("parish book", "census")):
            with self.subTest(new):
                other = base.replace(old, new)
                merged = details(fsjobs.merge([base, other]))["CCCC-001"]
                want = set(details(base)["CCCC-001"]) | set(details(other)["CCCC-001"])
                self.assertEqual(merged, sorted(want))

    def test_blank_lines_do_not_cut_the_tree_short(self):
        base = self.download("CCCC-001", ascend=2)
        gaps = base.replace("0 @", "\n0 @").replace("\n", "\r\n")
        self.assertEqual(people(fsjobs.merge([gaps])), people(base))

    def test_people_without_an_id_are_never_lost(self):
        base = self.download("CCCC-001")
        base = base.replace("0 TRLR", "0 @I901@ INDI\n1 NAME Added /Byhand/\n0 @I902@ INDI\n1 NAME Second /Byhand/\n0 TRLR")
        token = self.login(FakeSearch())
        with self.assertRaisesRegex(ValueError, "FamilySearch ID"):
            fsjobs.start(token, {"ids": ["CCCC-001"], "base": base})

    # Sources. Two downloads both number their sources from 1.
    def tree(self, cites, sources):
        """A tree of {person: [source numbers]} and [(number, title, REFN)], people first as in real files."""
        out = "0 HEAD\n1 CHAR UTF-8\n"
        for i, (fid, nums) in enumerate(cites.items(), 1):
            out += f"0 @I{i}@ INDI\n1 NAME {PEOPLE[fid][0]}\n1 SEX M\n1 _FSFTID {fid}\n"
            out += "".join(f"1 SOUR @S{n}@\n2 PAGE page {n}\n" for n in nums)
        for n, title, refn in sources:
            out += f"0 @S{n}@ SOUR\n1 TITL {title}\n" + (f"1 REFN {refn}\n" if refn else "")
        return out + "0 TRLR\n"

    def titles(self, ged):
        """{person: titles of the sources they cite}, failing on any number used twice."""
        found = re.findall(r"(?m)^0 (@S\d+@) SOUR.*\n1 TITL (.*)$", ged)
        self.assertEqual(len(found), len(dict(found)), "a source number is used twice")
        return {re.search(r"_FSFTID (\S+)", r)[1]: sorted(dict(found)[x] for x in re.findall(r"(?m)^1 SOUR (\S+)", r))
                for r in re.split(r"(?m)^(?=0 )", ged) if " INDI" in r}

    def test_sources_stay_with_their_own_people(self):
        a = self.tree({"GGGG-001": [1, 2], "FFFF-001": [2]}, [(1, "Census", "AAA"), (2, "Will", "BBB")])
        b = self.tree({"CCCC-001": [1], "FFFF-001": [1, 2]}, [(1, "Baptism", "CCC"), (2, "Census", "AAA")])
        want = {"GGGG-001": ["Census", "Will"], "FFFF-001": ["Baptism", "Census", "Will"], "CCCC-001": ["Baptism"]}
        self.assertEqual(self.titles(fsjobs.merge([a, b])), want)
        self.assertEqual(self.titles(fsjobs.merge([b, a])), want)
        self.assertEqual(self.titles(fsjobs.merge([fsjobs.merge([a, b]), a])), want)

    def test_sources_an_older_merge_mixed_up_are_left_out(self):
        bad = self.tree({"GGGG-001": [1, 2]}, [(1, "Census", "AAA"), (1, "Will", "BBB"), (2, "Deed", "DDD")])
        said = []
        merged = fsjobs.merge([bad], notice=said.append)
        self.assertEqual(self.titles(merged), {"GGGG-001": ["Deed"]})
        self.assertIn("Will", merged)
        self.assertRegex(said[0], "^1 source")
        _, job = self.run_job(FakeSearch(), base=bad)  # and the page is told
        self.assertRegex(job.status()["notice"], "^1 source")

    def test_sources_without_an_id_stay_apart(self):
        a = self.tree({"GGGG-001": [1], "FFFF-001": [2]}, [(1, "Bible", None), (2, "Letter", "None")])
        self.assertEqual(self.titles(fsjobs.merge([a, a])), {"GGGG-001": ["Bible"], "FFFF-001": ["Letter"]})

    def test_mixed_up_sources_are_never_handed_over(self):
        a = self.tree({"GGGG-001": [1]}, [(1, "Census", "AAA")])
        with self.assertRaisesRegex(RuntimeError, "mixed up"):
            fsjobs._check_citations([a], a.replace("REFN AAA", "REFN BBB"))

    def test_command_line_never_overwrites(self):
        with tempfile.TemporaryDirectory() as d:
            a, out = os.path.join(d, "a.ged"), os.path.join(d, "out.ged")
            with open(a, "w", encoding="utf-8") as f:
                f.write(self.tree({"GGGG-001": [1]}, [(1, "Census", "AAA")]))
            fsjobs.main(["-i", a, "-o", out])
            with open(out, encoding="utf-8") as f:
                self.assertEqual(self.titles(f.read()), {"GGGG-001": ["Census"]})
            for args in (["-i", a, "-o", a], ["-i", a, "-o", out]):
                with self.assertRaisesRegex(SystemExit, "already exists"):
                    fsjobs.main(args)

    def test_broken_base_tree_fails_cleanly(self):
        for bad in ("0 @I1@ INDI\n1 _FSFTID CCCC-001\nnonsense\n", "0 @Iabc@ INDI\n1 _FSFTID CCCC-001\n"):
            with self.subTest(bad):
                _, job = self.run_job(FakeSearch(), base=bad)
                self.assertEqual((job.state, job.result), ("error", None))


@unittest.skipUnless(fsjobs.AVAILABLE, "getmyancestors not installed")
class LoginTest(unittest.TestCase):
    """The real getmyancestors login code, with only the network replaced."""

    def setUp(self):
        fsjobs._sessions.clear()
        self.addCleanup(fsjobs._sessions.clear)

    def attempt(self, good_password=True, code=True):
        sent, gs = [], fsjobs._gs

        def reply(url="", data=None):
            return types.SimpleNamespace(url=url, status_code=200, text="", json=lambda: data, raise_for_status=lambda: None)

        def get(s, url, **kw):
            sent.append((url, str(kw.get("params"))))
            s.cookies.set("XSRF-TOKEN", "x")
            if "authorization" in url:
                return reply("https://example.test/?code=abc" if code else "https://example.test/login")
            return reply(url, {"users": [{"personId": "CCCC-001", "preferredLanguage": "en", "displayName": "Test User"}]})

        def post(s, url, data=None, **kw):
            sent.append((url, str(data)))
            if url.endswith("/token"):
                if not good_password:
                    return reply(url, {"error": "invalid"})
                s.cookies.set("fssessionid", "y")
                return reply(url, {"access_token": "z"})
            return reply(url)

        clock = types.SimpleNamespace(sleep=lambda s: None, time=time.time, strftime=time.strftime)
        out = io.StringIO()
        with mock.patch.object(gs.Session, "get", get), mock.patch.object(gs.Session, "post", post), \
                mock.patch.object(gs, "time", clock), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            try:
                return fsjobs.login("someone", PASSWORD), sent, out.getvalue()
            except fsjobs.LoginFailed as e:
                return e, sent, out.getvalue()

    def test_good_login(self):
        res, sent, out = self.attempt()
        self.assertEqual((res["name"], res["fid"]), ("Test User", "CCCC-001"))
        self.assertNotIn(PASSWORD, str(res) + out)
        self.assertEqual({u for u, d in sent if PASSWORD in d}, {"https://ident.familysearch.org/login"})

    def test_failed_logins_are_refused_and_leave_nothing(self):
        for kw in ({"good_password": False}, {"code": False}):
            with self.subTest(kw):
                res, _, out = self.attempt(**kw)
                self.assertIsInstance(res, fsjobs.LoginFailed)
                self.assertNotIn(PASSWORD, str(res) + out)
                self.assertEqual(fsjobs._sessions, {})

    def refuse(self, answer):
        """Log in when every request gets `answer` (a status, or an error to raise). Returns (error, requests, sleeps)."""
        import requests
        gs, sent, slept = fsjobs._gs, [], []

        def send(s, method, url, **kw):
            sent.append(kw.get("timeout"))
            if isinstance(answer, Exception):
                raise answer
            s.cookies.set("XSRF-TOKEN", "x")
            r = requests.Response()
            r.status_code, r.url = (200 if method == "GET" else answer), url
            return r
        clock = types.SimpleNamespace(sleep=slept.append, time=time.time, strftime=time.strftime)
        with mock.patch.object(requests.Session, "request", send), mock.patch.object(gs, "time", clock):
            try:
                fsjobs.login("someone", PASSWORD)
            except (fsjobs.LoginFailed, fsjobs.Unavailable) as e:
                return e, sent, slept
        self.fail("the login was accepted")

    def test_a_failed_login_says_why_at_once(self):
        import requests
        for answer, kind, words in ((requests.exceptions.ConnectionError(), fsjobs.Unavailable, "couldn't be reached"),
                                    (requests.exceptions.ReadTimeout(), fsjobs.Unavailable, "couldn't be reached"),
                                    (503, fsjobs.Unavailable, "isn't working"), (401, fsjobs.LoginFailed, "Check the username")):
            with self.subTest(answer):
                e, sent, slept = self.refuse(answer)
                self.assertIsInstance(e, kind)
                self.assertIn(words, str(e))
                self.assertLessEqual(len(sent), 2, "a password must not be tried again and again")
                self.assertEqual(slept, [])
                self.assertTrue(all(sent), "every request needs a time limit")
                self.assertEqual(fsjobs._sessions, {})


if __name__ == "__main__":
    unittest.main()
