"""The picture fetcher: only public websites, only real pictures. Nothing here goes online."""
import http.server
import json
import os
import socket
import sys
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import portraits  # noqa: E402
from test_serve import ServerTest as _Base  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"x" * 100


class Site(http.server.BaseHTTPRequestHandler):
    seen = []

    def do_GET(self):
        Site.seen.append((self.path, dict(self.headers)))
        code, headers, body = {
            "/ok.png": (200, {}, PNG),
            "/page.png": (200, {"Content-Type": "image/png"}, b"<html><script>alert(1)</script>"),
            "/moved": (302, {"Location": "/ok.png"}, b""),
            "/inside": (302, {"Location": "http://192.168.1.1/admin"}, b""),
            "/file": (302, {"Location": "file:///etc/passwd"}, b""),
            "/loop": (302, {"Location": "/loop"}, b""),
            "/busy": (429, {}, b""),
            "/big": (200, {}, PNG + b"x" * 5000),
        }.get(self.path, (404, {}, b""))
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class Portraits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=cls.site.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.site.shutdown()
        cls.site.server_close()

    def setUp(self):
        # Stand-in for the internet: "site.example" is public and leads to the local test site.
        self.asked = []

        def connect(address, timeout=None):
            self.asked.append(address[0])
            sock = socket.socket()
            sock.settimeout(timeout)
            sock.connect(self.site.server_address)
            return sock
        names = {"site.example": "93.184.215.14", "sneaky.example": "127.0.0.1"}
        patches = [
            mock.patch.object(portraits.socket, "getaddrinfo", lambda h, p, **k: [(2, 1, 6, "", (names.get(h, h), p))]),
            mock.patch.object(portraits.socket, "create_connection", connect),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def refused(self, url, text):
        with self.assertRaises(portraits.NotFetched) as e:
            portraits.fetch(url)
        self.assertIn(text, str(e.exception))
        return e.exception

    def test_fetches_a_picture_and_follows_a_redirect(self):
        for path in ("/ok.png", "/moved"):
            self.assertEqual(portraits.fetch(f"http://site.example{path}"), (PNG, "image/png"))
        self.assertEqual(set(self.asked), {"93.184.215.14"}, "connects to the address it checked")
        self.assertFalse({"Cookie", "Authorization", "Referer"} & set(Site.seen[-1][1]))

    def test_never_this_computer_or_the_home_network(self):
        for host in ("127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "sneaky.example"):
            with self.subTest(host):
                self.refused(f"http://{host}/ok.png", "public website")
        self.refused("http://site.example/inside", "public website")
        self.assertEqual(set(self.asked), {"93.184.215.14"})

    def test_addresses(self):
        for a in ("::1", "fe80::1%eth0", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "224.0.0.1"):
            self.assertFalse(portraits.public(a), a)
        for a in ("93.184.215.14", "2606:4700::1111", "::ffff:93.184.215.14"):
            self.assertTrue(portraits.public(a), a)

    def test_other_schemes_ports_and_logins(self):
        self.refused("http://site.example/file", "web address")
        self.refused("ftp://site.example/ok.png", "web address")
        self.refused("http://user:pw@site.example/ok.png", "web address")
        self.refused("http://site.example:22/ok.png", "public website")
        self.refused("http://site.example:99999/", "web address")

    def test_only_pictures(self):
        self.refused("http://site.example/page.png", "isn't a picture")
        self.refused("http://site.example/none.png", "404")
        self.refused("http://site.example/loop", "redirects")
        with mock.patch.object(portraits, "MAX_BYTES", 1000):
            self.refused("http://site.example/big", "too big")

    def test_busy_sites_are_told_apart(self):
        self.assertTrue(self.refused("http://site.example/busy", "pause").busy)

    def test_line_breaks_cannot_add_headers(self):
        try:
            portraits.fetch("http://site.example/ok.png?a=1 HTTP/1.1\r\nX-Evil: 1")
        except portraits.NotFetched:
            pass
        self.assertNotIn("X-Evil", Site.seen[-1][1])


class Api(unittest.TestCase):
    setUpClass, tearDownClass, request = classmethod(_Base.setUpClass.__func__), classmethod(_Base.tearDownClass.__func__), _Base.request

    def test_the_page_can_ask_and_other_sites_cannot(self):
        with mock.patch.object(portraits, "fetch", side_effect=portraits.NotFetched("no")) as f:
            status, body = self.request("POST", "/api/portrait", {"url": "http://site.example/a.jpg"})
            self.assertEqual((status, json.loads(body)["error"]), (422, "no"))
            f.reset_mock()
            self.assertEqual(self.request("POST", "/api/portrait", {"url": "http://a/"}, {"Origin": "https://evil.example"})[0], 403)
            self.assertEqual(self.request("POST", "/api/portrait", {"url": 5})[0], 400)
            self.assertEqual(self.request("GET", "/api/portrait?url=http://a/")[0], 404)
            f.assert_not_called()


del _Base

if __name__ == "__main__":
    unittest.main()
