"""Server tests: the page is served, and the FamilySearch API refuses anything but the Shoebox page.

    python3 -m unittest discover -s test
"""
import http.client
import json
import os
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fsjobs  # noqa: E402
import serve  # noqa: E402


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

    def test_unknown_job(self):
        status, _ = self.request("GET", "/api/fs/jobs/nonexistent")
        self.assertEqual(status, 404)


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
