"""Server tests: the page is served, and the FamilySearch API refuses anything but the Shoebox page.

    python3 -m unittest discover -s test
"""
import http.client
import json
import os
import socket
import sys
import tempfile
import subprocess
import threading
import time
import types
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fsjobs  # noqa: E402
import serve  # noqa: E402


class StartTest(unittest.TestCase):
    def test_a_start_that_cannot_work_says_why(self):
        with socket.create_server(("127.0.0.1", 0)) as busy:
            port = str(busy.getsockname()[1])
            for args, words in (([port], "Can't use port " + port), (["banana"], "isn't a port number"), (["70000"], "isn't a port number"),
                                (["--host"], "needs an address")):
                env = {k: v for k, v in os.environ.items() if k != "PORT"}
                r = subprocess.run([sys.executable, serve.__file__, *args], env=env, capture_output=True, text=True, timeout=20)
                self.assertEqual(r.returncode, 1, args)
                self.assertIn(words, r.stderr)
                self.assertNotIn("Traceback", r.stderr)


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Host": f"localhost:{self.port}"}
        h.update(headers or {})
        data = json.dumps(body).encode() if isinstance(body, dict) else body
        if isinstance(body, dict):
            h.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=data, headers=h)
        r = conn.getresponse()
        out = r.status, r.read().decode()
        conn.close()
        return out

    def test_page_and_health(self):
        status, page = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("<title>Shoebox", page)
        status, body = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["familysearch"], fsjobs.AVAILABLE)

    def test_other_hosts_refused(self):
        # DNS rebinding: a page on another name pointed at 127.0.0.1
        status, _ = self.request("GET", "/api/health", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)
        status, _ = self.request("GET", "/", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

    def test_only_the_page_is_served(self):
        for path in ("/", "/index.html", "/js/app.js", "/css/app.css", "/img/logo.svg"):
            self.assertEqual(self.request("GET", path)[0], 200, path)
        for path in ("/.git/config", "/js/", "/js", "/test/", "/test/fixtures/sample.ged", "/serve.py", "/package.json", "/js/../serve.py",
                     "/js/%2e%2e/serve.py", "/js/..%2fserve.py", "/js//../../serve.py", "/node_modules/", "/../../etc/passwd"):
            for method in ("GET", "HEAD"):
                self.assertEqual(self.request(method, path)[0], 404, f"{method} {path}")
        self.assertEqual(self.request("HEAD", "/", headers={"Host": "evil.example"})[0], 403)

    def test_the_page_may_not_run_other_code(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request("GET", "/", headers={"Host": "localhost"})
        r = conn.getresponse()
        page, csp = r.read().decode(), r.getheader("Content-Security-Policy")
        conn.close()
        scripts = csp.split("script-src")[1].split(";")[0]
        self.assertNotIn("unsafe-inline", scripts)
        self.assertNotIn("'unsafe-eval'", scripts)
        self.assertNotRegex(page, r"<script(?![^>]*src=)|\son[a-z]+=")

    def test_other_sites_refused(self):
        status, _ = self.request("POST", "/api/fs/login", {"username": "a", "password": "b"},
                                 {"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

    def test_json_required(self):
        # a plain form post can be sent cross-site without a preflight; JSON cannot
        status, _ = self.request("POST", "/api/fs/login", b"username=a&password=b",
                                 {"Content-Type": "application/x-www-form-urlencoded"})
        self.assertEqual(status, 400)

    def test_needs_login(self):
        status, body = self.request("POST", "/api/fs/login", {"username": "", "password": ""})
        self.assertEqual(status, 401)
        status, body = self.request("POST", "/api/fs/jobs", {"token": "nope", "ids": ["KWZX-123"]})
        self.assertEqual(status, 401)

    def test_malformed_bodies_get_a_400(self):
        login, jobs = "/api/fs/login", "/api/fs/jobs"
        json_type = {"Content-Type": "application/json"}
        cases = [(login, b) for b in (b"[]", b"5", b"null", b"{", b"\xff\xfe", b"[" * 100_000,
                                      b'{"username": 5, "password": ["x"]}')]
        cases += [("/api/fs/logout", b'{"token": []}'), (jobs, b'{"token": {}, "ids": ["KWZX-123"]}')]
        for path, body in cases:
            with self.subTest(body[:40]):
                self.assertEqual(self.request("POST", path, body, json_type)[0], 400)

    def test_malformed_job_options_get_a_400(self):
        fsjobs._sessions["t"] = {"fs": types.SimpleNamespace(job=None), "used": time.time(), "job": None}
        self.addCleanup(fsjobs._sessions.clear)
        for extra in ({"ids": 5}, {"ids": [5]}, {"ids": "KWZX-123"}, {"ids": []}, {"ids": ["../../x"]},
                      {"ids": ["KWZX-123"], "base": 5}):
            with self.subTest(extra):
                self.assertEqual(self.request("POST", "/api/fs/jobs", {"token": "t", **extra})[0], 400)

    def test_bad_lengths_refused_at_once(self):
        for length in ("-1", "abc", str(serve.MAX_BODY + 1)):
            with self.subTest(length):
                status, _ = self.request("POST", "/api/fs/login", b"", {"Content-Type": "application/json", "Content-Length": length})
                self.assertEqual(status, 400)

    def test_paths_outside_the_app_refused(self):
        for path in ("/../serve.py/../../etc/passwd", "/..%2f..%2f..%2fetc/passwd", "/%2e%2e/%2e%2e/%2e%2e/etc/passwd"):
            with self.subTest(path):
                self.assertEqual(self.request("GET", path)[0], 404)

    def test_unknown_job(self):
        status, _ = self.request("GET", "/api/fs/jobs/nonexistent")
        self.assertEqual(status, 404)


class ExpiryTest(unittest.TestCase):
    def setUp(self):
        fsjobs._sessions.clear()
        fsjobs._jobs.clear()
        self.addCleanup(fsjobs._sessions.clear)
        self.addCleanup(fsjobs._jobs.clear)

    def session(self, idle, job=None):
        fsjobs._sessions["t"] = {"fs": types.SimpleNamespace(job=None), "used": time.time() - idle, "job": job}

    def test_idle_login_refused_and_dropped(self):
        self.session(fsjobs.SESSION_IDLE + 1)
        with self.assertRaises(fsjobs.LoginFailed):
            fsjobs._session("t")
        self.assertEqual(fsjobs._sessions, {})

    def test_recent_or_busy_login_kept(self):
        self.session(fsjobs.SESSION_IDLE - 60)
        fsjobs._session("t")
        self.session(fsjobs.SESSION_IDLE + 1, job=fsjobs.Job({}))
        fsjobs._session("t")

    def test_pruner_drops_idle_login_unprompted(self):
        self.session(fsjobs.SESSION_IDLE + 1)
        fsjobs.start_pruner(every=0.02)
        end = time.time() + 3
        while fsjobs._sessions and time.time() < end:
            time.sleep(0.02)
        self.assertEqual(fsjobs._sessions, {})

    def test_old_result_dropped(self):
        j = fsjobs.Job({})
        j.finished = time.time() - fsjobs.JOB_KEEP - 1
        fsjobs._jobs[j.id] = j
        with self.assertRaises(KeyError):
            fsjobs.job(j.id)


class ToolFolderTest(unittest.TestCase):
    """The command-line tools must not mount the home folder. A fake podman stands in."""

    def run_in(self, cwd, home):
        with open(os.path.join(home, "podman"), "w") as f:
            f.write("#!/bin/sh\necho podman \"$@\"\n")
        os.chmod(f.name, 0o755)
        env = dict(os.environ, HOME=home, PATH=home + os.pathsep + os.environ["PATH"])
        script = os.path.join(os.path.dirname(os.path.abspath(serve.__file__)), "shoebox.sh")
        return subprocess.run(["sh", script, "getmyancestors", "-h"], cwd=cwd, env=env, capture_output=True, text=True)

    def test_home_and_parents_refused(self):
        with tempfile.TemporaryDirectory() as home:
            trees = os.path.join(home, "family-trees")
            os.mkdir(trees)
            link = os.path.join(trees, "link")
            os.symlink(home, link)
            for cwd in (home, os.path.dirname(home), "/", link):
                r = self.run_in(cwd, home)
                self.assertEqual((r.returncode, r.stdout), (2, ""), cwd)
            r = self.run_in(trees, home)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn(f"{trees}:/work", r.stdout)


@unittest.skipUnless(fsjobs.AVAILABLE, "getmyancestors not installed")
class CrawlTest(unittest.TestCase):
    def test_child_linked_when_other_parent_missing(self):
        from getmyancestors.classes.tree import Tree, Indi
        tree = Tree()
        # father F is in the tree; mother M's record can't be fetched; child C
        links = {"F": {("F", "M", "C")}}

        def add_indis(fids):
            for f in fids:
                if f and f not in tree.indi and f != "M":
                    tree.indi[f] = Indi(f, tree)
                    tree.indi[f].children = set(links.get(f, set()))
        tree.add_indis = add_indis
        add_indis({"F"})
        self.assertEqual(fsjobs.add_children(tree, {"F"}), {"C"})
        self.assertEqual(tree.indi["C"].famc_fid, {("F", None)})


if __name__ == "__main__":
    unittest.main()
