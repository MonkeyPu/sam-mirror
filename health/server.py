#!/usr/bin/env python3
"""SAM health API — the Mac end of the Apple Health bridge.

    python3 health/server.py            # http://0.0.0.0:8787, LAN only, token on every write

Endpoints
    GET  /health/ping                      no auth, no health data, just "am I up"
    POST /health/sync       Bearer token   {"records": [...]} -> added / duplicates / rejected
    GET  /health/summary                   latest per type + recent history (loopback, or token)
    GET  /health/records?type=&limit=      full history (loopback, or token)

Reads are open to the Mac itself (127.0.0.1) so the mirror page needs no secret; anything
coming from another machine on the LAN must present the token. Nothing is sent anywhere
else — no cloud, no external service, no telemetry.
"""
from __future__ import annotations

import json
import os
import socket
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store  # noqa: E402

HOST = os.environ.get("SAM_HEALTH_HOST", "0.0.0.0")
PORT = int(os.environ.get("SAM_HEALTH_PORT", "8787"))
ALLOWED_ORIGINS = {
    "http://localhost:8000", "http://127.0.0.1:8000",
    "http://localhost:8788", "http://127.0.0.1:8788",
}
MAX_BODY = 4 * 1024 * 1024
TOKEN = store.token(create=True)


def log(*a):
    print(*a, flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "SAMHealth/1"
    protocol_version = "HTTP/1.1"

    # ---------- plumbing ----------
    def log_message(self, fmt, *args):          # never log record contents or the token
        log("%s %s -> %s" % (self.client_address[0], self.command,
                             args[1] if len(args) > 1 else ""))

    def _origin(self):
        o = self.headers.get("Origin", "")
        return o if o in ALLOWED_ORIGINS else ""

    def _send(self, code, payload, extra=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        origin = self._origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _local(self):
        return self.client_address[0] in ("127.0.0.1", "::1")

    def _authed(self):
        if self._local():
            return True
        h = self.headers.get("Authorization", "")
        presented = h[7:].strip() if h.lower().startswith("bearer ") else ""
        if not presented:
            presented = (self.headers.get("X-SAM-Token") or "").strip()
        import hmac
        return bool(presented) and hmac.compare_digest(presented, TOKEN)

    def _json_body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0:
            return None, "empty body"
        if n > MAX_BODY:
            return None, "body too large"
        try:
            return json.loads(self.rfile.read(n).decode("utf-8")), None
        except (ValueError, UnicodeDecodeError):
            return None, "body is not JSON"

    def do_OPTIONS(self):
        origin = self._origin()
        self.send_response(204)
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-SAM-Token")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.send_header("Vary", "Origin")
        self.end_headers()

    def do_HEAD(self):
        self._route()

    def do_GET(self):
        self._route()

    def do_POST(self):
        self._route()

    # ---------- routes ----------
    def _route(self):
        url = urllib.parse.urlparse(self.path)
        path = url.path.rstrip("/") or "/"
        q = urllib.parse.parse_qs(url.query)
        try:
            if path in ("/", "/health", "/health/ping"):
                return self._send(200, {"ok": True, "service": "sam-health",
                                        "api": store.API_VERSION,
                                        "authRequired": not self._local()})
            if path == "/health/sync" and self.command == "POST":
                if not self._authed():
                    return self._send(401, {"ok": False, "error": "unauthorised"})
                body, err = self._json_body()
                if err:
                    return self._send(400, {"ok": False, "error": err})
                raws = body.get("records") if isinstance(body, dict) else body
                result = store.add_records(raws or [], origin="ios")
                return self._send(200, {
                    "ok": True,
                    "added": result["added"],
                    "duplicates": result["duplicates"],
                    "rejected": [r[0] for r in result["rejected"]][:20],
                    "rejectedCount": len(result["rejected"]),
                    "total": len(store.load()["records"]),
                    "serverTime": store.summary(0)["now"],
                })
            if path == "/health/summary":
                if not self._authed():
                    return self._send(401, {"ok": False, "error": "unauthorised"})
                try:
                    n = int((q.get("history") or ["8"])[0])
                except ValueError:
                    n = 8
                return self._send(200, store.summary(max(0, min(n, 200))))
            if path == "/health/records":
                if not self._authed():
                    return self._send(401, {"ok": False, "error": "unauthorised"})
                kind = (q.get("type") or [""])[0] or None
                try:
                    n = int((q.get("limit") or ["200"])[0])
                except ValueError:
                    n = 200
                recs = store.history(kind, max(1, min(n, 1000)))
                return self._send(200, {"ok": True, "count": len(recs), "records": recs})
            return self._send(404, {"ok": False, "error": "no such endpoint"})
        except BrokenPipeError:
            pass
        except Exception as exc:                 # never leak a stack trace to the phone
            log("error on %s: %r" % (path, exc))
            try:
                self._send(500, {"ok": False, "error": "internal error"})
            except Exception:
                pass


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.168.1.1", 9))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


def main():
    ip = lan_ip()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    store.load()                                  # touch the store so the file exists
    log("SAM health API on http://%s:%d  (this Mac: http://127.0.0.1:%d)" % (ip, PORT, PORT))
    log("token:  %s" % TOKEN)
    log("        health/data/token.txt — paste it into the iPhone app (AFitBridge)")
    log("ctrl-c to stop. Keep this Terminal window open while the phone syncs.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log("\nstopped")


if __name__ == "__main__":
    main()
