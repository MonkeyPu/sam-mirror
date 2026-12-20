#!/usr/bin/env python3
"""SAM Scanner backend — Stage 1 (iPhone 13 TrueDepth capture).

One process, one port:

    python3 scanner/server.py [--port 8000]

  * serves the SAM site from the repo root — loopback clients only
  * serves the scanner's WebSocket on /ws to anything on the same Wi-Fi:
        /ws?role=iphone   the SAMScanner iOS app (the sender)
        /ws?role=sam      the mirror page (the viewer)
  * advertises _samscan._tcp with Bonjour so the iPhone finds this Mac by name
  * relays each frame the iPhone sends straight on to the mirror, and keeps the
    session's counters (frames, bytes, fps, last-frame age) for both ends

Standard library only. Frame wire format (iPhone → server → mirror):

    "SAMS"                    4 bytes magic
    uint32 header length (BE)
    header JSON               UTF-8
    RGB JPEG                  header.rgb.n bytes
    depth                     header.depth.w * header.depth.h * 2 bytes,
                              Float16 little-endian, 0 = no depth
"""

import argparse
import base64
import collections
import hashlib
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
MAX_FRAME = 16 * 1024 * 1024


# --------------------------------------------------------------------------- websocket
def _unmask(data, mask):
    n = len(data)
    if not n:
        return b""
    key = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(n, "big")


def ws_read(rfile):
    """One WebSocket frame from a client. Returns (opcode, payload) or None."""
    head = rfile.read(2)
    if not head or len(head) < 2:
        return None
    opcode = head[0] & 0x0F
    masked = head[1] & 0x80
    n = head[1] & 0x7F
    if n == 126:
        n = struct.unpack(">H", rfile.read(2))[0]
    elif n == 127:
        n = struct.unpack(">Q", rfile.read(8))[0]
    if n > MAX_FRAME:
        return None
    mask = rfile.read(4) if masked else None
    buf = bytearray()
    while len(buf) < n:
        chunk = rfile.read(min(n - len(buf), 1 << 16))
        if not chunk:
            return None
        buf += chunk
    return opcode, (_unmask(bytes(buf), mask) if mask else bytes(buf))


def ws_frame(opcode, payload):
    n = len(payload)
    if n < 126:
        head = bytes([0x80 | opcode, n])
    elif n < 65536:
        head = bytes([0x80 | opcode, 126]) + struct.pack(">H", n)
    else:
        head = bytes([0x80 | opcode, 127]) + struct.pack(">Q", n)
    return head + payload


class Conn:
    def __init__(self, wfile, role, peer):
        self.wfile = wfile
        self.role = role
        self.peer = peer
        self.lock = threading.Lock()
        self.alive = True

    def send(self, opcode, payload):
        if not self.alive:
            return False
        try:
            with self.lock:
                self.wfile.write(ws_frame(opcode, payload))
                self.wfile.flush()
            return True
        except OSError:
            self.alive = False
            return False

    def send_json(self, obj):
        return self.send(0x1, json.dumps(obj).encode())


class Hub:
    """The scanning session: who is connected, how many frames arrived, how fast."""

    def __init__(self):
        self.lock = threading.Lock()
        self.phone = None
        self.phone_info = {}
        self.browsers = []
        self.frames = 0
        self.bytes_in = 0
        self.seq = -1
        self.last_frame_at = 0.0
        self.last_header = {}
        self.arrivals = collections.deque(maxlen=40)
        self.last_stats_at = 0.0

    # ---- membership
    def add(self, conn):
        with self.lock:
            if conn.role == "iphone":
                if self.phone and self.phone is not conn:
                    self.phone.alive = False
                self.phone = conn
                self.frames = 0
                self.bytes_in = 0
                self.seq = -1
                self.arrivals.clear()
                self.last_frame_at = 0.0
            else:
                self.browsers.append(conn)
        self.broadcast_status()

    def remove(self, conn):
        with self.lock:
            conn.alive = False
            if self.phone is conn:
                self.phone = None
                self.phone_info = {}
            if conn in self.browsers:
                self.browsers.remove(conn)
        self.broadcast_status()

    def _browsers(self):
        with self.lock:
            return list(self.browsers)

    def broadcast_json(self, obj, skip=None):
        data = json.dumps(obj).encode()
        for b in self._browsers():
            if b is not skip:
                b.send(0x1, data)

    def broadcast_status(self):
        with self.lock:
            phone = self.phone is not None
            info = dict(self.phone_info)
            frames = self.frames
        self.broadcast_json({"t": "status", "phone": phone, "device": info.get("device", ""),
                             "frames": frames})

    def to_phone(self, obj):
        with self.lock:
            p = self.phone
        if p:
            p.send_json(obj)
            return True
        return False

    # ---- frames
    def on_frame(self, payload):
        now = time.time()
        header = {}
        if payload[:4] == b"SAMS" and len(payload) > 8:
            n = struct.unpack(">I", payload[4:8])[0]
            if 0 < n < 65536 and 8 + n <= len(payload):
                try:
                    header = json.loads(payload[8:8 + n].decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    header = {}
        with self.lock:
            self.frames += 1
            self.bytes_in += len(payload)
            self.seq = header.get("seq", self.seq + 1)
            self.last_header = header
            self.last_frame_at = now
            self.arrivals.append(now)
        for b in self._browsers():
            b.send(0x2, payload)          # the frame goes on unchanged: no re-encoding here
        if now - self.last_stats_at > 0.5:
            self.last_stats_at = now
            self.broadcast_json(self.stats())

    def stats(self):
        with self.lock:
            arr = list(self.arrivals)
            h = self.last_header
            frames, nbytes, seq = self.frames, self.bytes_in, self.seq
            phone = self.phone is not None
            age = (time.time() - self.last_frame_at) if self.last_frame_at else None
            info = dict(self.phone_info)
        fps = 0.0
        if len(arr) >= 2 and arr[-1] > arr[0]:
            fps = round((len(arr) - 1) / (arr[-1] - arr[0]), 1)
        return {
            "t": "stats",
            "phone": phone, "device": info.get("device", ""),
            "frames": frames, "bytes": nbytes, "seq": seq,
            "fps": fps, "lastFrameAge": None if age is None else round(age, 2),
            "depth": h.get("depth", {}), "rgb": h.get("rgb", {}),
            "stats": h.get("stats", {}), "intr": h.get("intr", {}),
            "ts": h.get("ts"),
        }


HUB = Hub()


# --------------------------------------------------------------------------- http
class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SAMScanner/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):
        pass                                  # frames are counted, not printed

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _loopback(self):
        return self.client_address[0] in LOOPBACK

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/ws":
            self.handle_ws()
            return
        if path == "/scanner/state":
            body = json.dumps(HUB.stats()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not self._loopback():
            self.send_error(403, "SAM is only served to this Mac")
            return
        super().do_GET()

    def handle_ws(self):
        key = self.headers.get("Sec-WebSocket-Key")
        if not key or self.headers.get("Upgrade", "").lower() != "websocket":
            self.send_error(400, "expected a WebSocket upgrade")
            return
        qs = parse_qs(urlparse(self.path).query)
        role = (qs.get("role") or ["sam"])[0]
        if role not in ("iphone", "sam"):
            role = "sam"
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
        self.wfile.write((
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
        ).encode())
        self.wfile.flush()
        self.close_connection = True
        peer = self.client_address[0]
        conn = Conn(self.wfile, role, peer)
        HUB.add(conn)
        conn.send_json(dict(HUB.stats(), t="stats"))
        label = "iPhone" if role == "iphone" else "SAM"
        print("· %s connected from %s" % (label, peer), flush=True)
        try:
            while conn.alive:
                frame = ws_read(self.rfile)
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x2 and role == "iphone":
                    HUB.on_frame(payload)
                elif opcode == 0x1:
                    self.on_text(conn, payload)
                elif opcode == 0x9:                        # ping
                    conn.send(0xA, payload)
                elif opcode == 0x8:                        # close
                    break
        except (OSError, ValueError):
            pass
        finally:
            HUB.remove(conn)
            print("· %s disconnected" % label, flush=True)

    def on_text(self, conn, payload):
        try:
            msg = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return
        t = msg.get("t")
        if t == "hello":
            with HUB.lock:
                HUB.phone_info = msg
            HUB.broadcast_json({"t": "hello", "role": conn.role, "device": msg.get("device", ""),
                                "depth": msg.get("depth", "")})
            HUB.broadcast_status()
        elif t == "command":
            # the mirror asks the iPhone to start or stop capturing
            HUB.to_phone(msg)
            HUB.broadcast_json({"t": "command", "cmd": msg.get("cmd", "")})
        elif t == "reset":
            with HUB.lock:
                HUB.frames = 0
                HUB.bytes_in = 0
                HUB.seq = -1
                HUB.arrivals.clear()
            HUB.broadcast_json(HUB.stats())
            HUB.to_phone({"t": "command", "cmd": "reset"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.168.0.1", 9))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def advertise_bonjour(port, name="SAM Scanner"):
    exe = "/usr/bin/dns-sd"
    if not os.path.exists(exe):
        return None
    try:
        return subprocess.Popen([exe, "-R", name, "_samscan._tcp", "local", str(port)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser(description="SAM Scanner backend")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--bind", default="0.0.0.0")
    args = ap.parse_args()

    srv = Server((args.bind, args.port), Handler)
    bonjour = advertise_bonjour(args.port)
    print("SAM Scanner backend")
    print("  mirror : http://127.0.0.1:%d/index.html" % args.port)
    print("  iPhone : ws://%s:%d/ws?role=iphone  (Bonjour: _samscan._tcp)" % (lan_ip(), args.port))
    print("  frames arrive here and are relayed to the mirror page", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        if bonjour:
            bonjour.terminate()


if __name__ == "__main__":
    sys.exit(main())
