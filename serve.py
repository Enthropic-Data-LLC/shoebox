#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Enthropic Data LLC
"""Serve Shoebox (http://localhost:8642 by default), plus its small API: FamilySearch
downloads, and pictures a tree links to.

  python3 serve.py [port] [--host 0.0.0.0]     (in the container the host is 0.0.0.0)

The API only answers requests addressed to localhost (or names in SHOEBOX_HOSTS) and coming
from the Shoebox page itself, so other web sites can't use a logged-in FamilySearch session.
"""
import http.server
import json
import os
import signal
import sys
from urllib.parse import urlsplit

import fsjobs
import portraits

ROOT = os.path.dirname(os.path.abspath(__file__))
MAX_BODY = 300 * 1024 * 1024  # a merged tree can be tens of MB
HOSTS = {"localhost", "127.0.0.1", "[::1]"} | {
    h.strip().lower() for h in os.environ.get("SHOEBOX_HOSTS", "").split(",") if h.strip()}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):  # quiet: no per-file lines, never request bodies
        if args and str(args[1])[:1] in "45":
            super().log_message(fmt, *args)

    # ----- helpers -----
    def _host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        name = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        return name in HOSTS

    def _origin_ok(self):
        origin = self.headers.get("Origin")
        return origin is None or urlsplit(origin).netloc.lower() == (self.headers.get("Host") or "").lower()

    def _send(self, code, body, ctype="application/json"):
        data = body.encode() if isinstance(body, str) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_picture(self, data, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise ValueError("JSON expected")
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 <= n <= MAX_BODY:
            raise ValueError("Bad request size")
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except RecursionError:
            raise ValueError("JSON nested too deeply") from None
        if not isinstance(body, dict):
            raise ValueError("A JSON object is expected")
        for key in ("username", "password", "token"):
            if not isinstance(body.get(key, ""), str):
                raise ValueError(f"{key} must be text")
        return body

    # ----- routing -----
    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._api("GET")
        if not self._host_ok():
            return self._send(403, {"error": "Unknown host"})
        super().do_GET()

    def do_POST(self):
        self._api("POST")

    def _api(self, method):
        if not self._host_ok() or not self._origin_ok():
            return self._send(403, {"error": "Requests must come from the Shoebox page on this computer"})
        parts = urlsplit(self.path).path.strip("/").split("/")[1:]  # drop "api"
        try:
            if method == "GET" and parts == ["health"]:
                return self._send(200, {"familysearch": fsjobs.AVAILABLE})
            if method == "POST" and parts == ["portrait"]:
                url = self._body().get("url")
                if not isinstance(url, str) or len(url) > 4000:
                    raise ValueError("A web address is expected")
                try:
                    data, ctype = portraits.fetch(url)
                except portraits.NotFetched as e:
                    return self._send(503 if e.busy else 422, {"error": str(e)})
                return self._send_picture(data, ctype)
            if method == "POST" and parts == ["fs", "login"]:
                b = self._body()
                return self._send(200, fsjobs.login(b.get("username", ""), b.get("password", "")))
            if method == "POST" and parts == ["fs", "logout"]:
                fsjobs.logout(self._body().get("token", ""))
                return self._send(200, {"ok": True})
            if method == "POST" and parts == ["fs", "jobs"]:
                b = self._body()
                return self._send(200, fsjobs.start(b.pop("token", ""), b))
            if len(parts) >= 3 and parts[:2] == ["fs", "jobs"]:
                job = fsjobs.job(parts[2])
                if method == "GET" and len(parts) == 3:
                    return self._send(200, job.status())
                if method == "GET" and parts[3:] == ["gedcom"] and job.result:
                    return self._send(200, job.result, "text/plain")
                if method == "POST" and parts[3:] == ["cancel"]:
                    fsjobs.cancel(job.id)
                    return self._send(200, {"ok": True})
            return self._send(404, {"error": "No such API"})
        except fsjobs.LoginFailed as e:
            return self._send(401, {"error": str(e)})
        except KeyError:
            return self._send(404, {"error": "That download is gone (finished over an hour ago?)"})
        except ValueError as e:
            return self._send(400, {"error": str(e)})


def main():
    args = sys.argv[1:]
    host = "127.0.0.1"
    if "--host" in args:
        i = args.index("--host")
        host = args[i + 1]
        del args[i:i + 2]
    port = int(os.environ.get("PORT", args[0] if args else 8642))
    print(f"Shoebox: http://localhost:{port}/  (FamilySearch downloads: "
          f"{'on' if fsjobs.AVAILABLE else 'off, getmyancestors not installed'})", flush=True)
    # As a container's main process, Python ignores SIGTERM unless told otherwise: stop promptly.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    fsjobs.start_pruner()
    http.server.ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
