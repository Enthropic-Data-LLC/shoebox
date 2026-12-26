# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Enthropic Data LLC
"""Fetch one picture that a family tree links to, for the Shoebox page to read faces from.

A browser can show another site's picture but usually isn't allowed to read its pixels, so the local
server fetches it. A tree file can contain any address, so this only talks to public websites on
their usual ports (never this computer or the home network), checks the address it actually connects
to, follows few redirects, and returns only real picture files. No cookies or logins are sent.
"""
import http.client
import ipaddress
import socket
import ssl
import time
from urllib.parse import quote, urljoin, urlsplit

MAX_BYTES = 40 * 1024 * 1024
TIMEOUT = 20       # seconds for each network step
TOTAL = 90         # seconds for the whole picture
REDIRECTS = 4
KINDS = ((b"\xff\xd8\xff", "image/jpeg"), (b"\x89PNG\r\n\x1a\n", "image/png"),
         (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"), (b"BM", "image/bmp"))


class NotFetched(Exception):
    """Why a picture couldn't be used. `busy`: the site asked us to slow down, so try later."""

    def __init__(self, text, busy=False):
        super().__init__(text)
        self.busy = busy


def kind(data):
    """The picture type from its first bytes (what the site calls it can't be trusted), or None."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return next((k for magic, k in KINDS if data.startswith(magic)), None)


def public(address):
    """Is this IP address on the public internet?"""
    ip = ipaddress.ip_address(address.split("%")[0])
    if ip.version == 6:
        inner = ip.ipv4_mapped or ip.sixtofour
        if ip in ipaddress.ip_network("64:ff9b::/96"):
            inner = ipaddress.ip_address(int(ip) & 0xFFFFFFFF)
        if inner is not None and not public(str(inner)):
            return False
        if ip.ipv4_mapped:
            return True
    return ip.is_global and not ip.is_multicast


def _connect(host, port, secure):
    try:
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise NotFetched("That website wasn't found") from None
    addresses = list(dict.fromkeys(f[4][0] for f in found))
    # Connect to the very address that was checked: looking the name up again could give another.
    if not addresses or not all(public(a) for a in addresses):
        raise NotFetched("That address isn't a public website")
    for i, a in enumerate(addresses):
        try:
            sock = socket.create_connection((a, port), timeout=TIMEOUT)
            break
        except OSError:
            if i == len(addresses) - 1:
                raise
    if secure:
        try:
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
        except BaseException:
            sock.close()
            raise
    conn = http.client.HTTPConnection(host, port, timeout=TIMEOUT)
    conn.sock = sock
    return conn


def fetch(url):
    """Returns (bytes, content type). Raises NotFetched."""
    end = time.monotonic() + TOTAL
    for _ in range(REDIRECTS + 1):
        try:
            parts = urlsplit(url)
            port = parts.port or (443 if parts.scheme == "https" else 80)
        except ValueError:
            raise NotFetched("That isn't a web address") from None
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None:
            raise NotFetched("That isn't a web address")
        if port not in (80, 443):
            raise NotFetched("That address isn't a public website")
        path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=~-._") + (
            "?" + quote(parts.query, safe="/%:@!$&'()*+,;=~-._?") if parts.query else "")
        conn = None
        try:
            conn = _connect(parts.hostname, port, parts.scheme == "https")
            conn.request("GET", path, headers={"User-Agent": "Shoebox", "Accept": "image/*"})
            r = conn.getresponse()
            if r.status in (301, 302, 303, 307, 308) and r.getheader("Location"):
                url = urljoin(url, r.getheader("Location"))
                continue
            if r.status in (429, 503):
                raise NotFetched("The website asked for a pause", busy=True)
            if r.status != 200:
                raise NotFetched(f"The website answered {r.status}")
            data = bytearray()
            while chunk := r.read(65536):
                data += chunk
                if len(data) >= 12 and not kind(data):
                    raise NotFetched("That link isn't a picture")
                if len(data) > MAX_BYTES:
                    raise NotFetched("That picture is too big")
                if time.monotonic() > end:
                    raise NotFetched("The website took too long")
            if not kind(data):
                raise NotFetched("That link isn't a picture")
            return bytes(data), kind(data)
        except (OSError, http.client.HTTPException, ValueError):
            raise NotFetched("The website couldn't be reached") from None
        finally:
            if conn:
                conn.close()
    raise NotFetched("Too many redirects")
