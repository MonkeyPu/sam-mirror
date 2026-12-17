#!/usr/bin/env python3
"""SAM scanner API — the Mac end of the 3D scanner (stage 4).

    python3 scanner/server.py          # http://127.0.0.1:8791

Endpoints
    GET  /scan/ping                        {ok, colmap, version}
    POST /scan/start    {"frames": [...]}  → {ok, id}   JPEG data URLs → data/scans/<id>/images
    GET  /scan/status?id=                  {ok, state, percent, stage, message, model}
    GET  /scan/list                        every scan on disk, newest first
    POST /scan/delete?id=                  remove a scan and its files
    GET  /scan/file/<id>/<name>            model.obj · model.mtl · texture.png

The frames arrive from the mirror page on this Mac, COLMAP runs here, and the model is served
back from here. Nothing leaves the machine and nothing needs the internet. Start it from a
Terminal with scanner/server.command and keep the window open while a scan is being built.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data", "scans")
HOST = os.environ.get("SAM_SCAN_HOST", "127.0.0.1")
PORT = int(os.environ.get("SAM_SCAN_PORT", "8791"))

MAX_FRAMES = 80                 # more frames than this and COLMAP's exhaustive match crawls
MAX_BODY = 320 * 1024 * 1024    # a full set of 1080p JPEGs, base64
STEP_TIMEOUT = 3600             # seconds per COLMAP step
ALLOWED_ORIGINS = {
    "http://localhost:8000", "http://127.0.0.1:8000",
    "http://localhost:8791", "http://127.0.0.1:8791",
}
SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+$")
JOBS: dict[str, dict] = {}
LOCK = threading.Lock()


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- COLMAP
def build_steps(folder):
    """The COLMAP pipeline, in the order it has to run, with the share of the bar it fills."""
    img    = os.path.join(folder, "images")
    db     = os.path.join(folder, "database.db")
    sparse = os.path.join(folder, "sparse")
    dense  = os.path.join(folder, "dense")
    fused  = os.path.join(dense, "fused.ply")
    mesh   = os.path.join(dense, "meshed.ply")
    texdir = os.path.join(dense, "textured")
    os.makedirs(sparse, exist_ok=True)
    os.makedirs(dense, exist_ok=True)
    os.makedirs(texdir, exist_ok=True)
    return [
        ("finding features", [
            "colmap", "feature_extractor", "--database_path", db, "--image_path", img,
            "--ImageReader.single_camera", "1", "--SiftExtraction.use_gpu", "0"], 4, 20),
        ("matching the views", [
            "colmap", "exhaustive_matcher", "--database_path", db,
            "--SiftMatching.use_gpu", "0"], 20, 34),
        ("solving the camera poses", [
            "colmap", "mapper", "--database_path", db, "--image_path", img,
            "--output_path", sparse], 34, 52),
        ("cleaning the frames", [
            "colmap", "image_undistorter", "--image_path", img,
            "--input_path", os.path.join(sparse, "0"), "--output_path", dense,
            "--output_type", "COLMAP"], 52, 58),
        ("measuring depth", [
            "colmap", "patch_match_stereo", "--workspace_path", dense,
            "--workspace_format", "COLMAP",
            "--PatchMatchStereo.geom_consistency", "true"], 58, 80),
        ("fusing the point cloud", [
            "colmap", "stereo_fusion", "--workspace_path", dense,
            "--workspace_format", "COLMAP", "--input_type", "geometric",
            "--output_path", fused], 80, 88),
        ("building the mesh", [
            "colmap", "poisson_mesher", "--input_path", fused, "--output_path", mesh], 88, 94),
        ("painting the texture", [
            "colmap", "texture_mesh", "--input_path", mesh,
            "--output_path", os.path.join(texdir, "model.obj"), "--output_type", "OBJ"], 94, 100),
    ]


def log_tail(path, lines=6):
    try:
        with open(path, "r", errors="ignore") as fh:
            rows = [r.rstrip() for r in fh if r.strip()]
        return " · ".join(rows[-lines:])[:400]
    except OSError:
        return ""


def collect_model(folder):
    """Find what COLMAP wrote, copy it to the scan's root as model.obj / model.mtl / texture,
    and count the triangles so the mirror can show them."""
    objs = []
    for base, _dirs, files in os.walk(os.path.join(folder, "dense")):
        for fn in files:
            if fn.lower().endswith(".obj"):
                objs.append(os.path.join(base, fn))
    if not objs:
        return None
    src = max(objs, key=os.path.getmtime)
    here = os.path.dirname(src)
    dst = os.path.join(folder, "model.obj")
    shutil.copyfile(src, dst)

    mtl_src = src[:-4] + ".mtl"
    if not os.path.exists(mtl_src):
        found = [os.path.join(here, f) for f in os.listdir(here) if f.lower().endswith(".mtl")]
        mtl_src = found[0] if found else None

    tex_name = None
    if mtl_src:
        with open(mtl_src, "r", errors="ignore") as fh:
            text = fh.read()
        imgs = [os.path.join(here, f) for f in os.listdir(here)
                if f.lower().endswith((".png", ".jpg", ".jpeg"))]
        if imgs:
            big = max(imgs, key=os.path.getsize)
            tex_name = "texture" + os.path.splitext(big)[1].lower()
            shutil.copyfile(big, os.path.join(folder, tex_name))
            text = re.sub(r"(?im)^map_Kd\s+.*$", "map_Kd " + tex_name, text)
        with open(os.path.join(folder, "model.mtl"), "w") as fh:
            fh.write(text)

    verts = faces = 0
    with open(dst, "r", errors="ignore") as fh:
        for line in fh:
            if line.startswith("v "):
                verts += 1
            elif line.startswith("f "):
                faces += 1
    return {
        "obj": "model.obj",
        "mtl": "model.mtl" if os.path.exists(os.path.join(folder, "model.mtl")) else None,
        "tex": tex_name,
        "verts": verts,
        "faces": faces,
    }


def write_status(job, folder):
    job["updated"] = time.time()
    payload = {k: job.get(k) for k in
               ("id", "state", "stage", "percent", "message", "frames", "model", "created", "updated")}
    try:
        with open(os.path.join(folder, "status.json"), "w") as fh:
            json.dump(payload, fh)
    except OSError:
        pass


def run_job(job, folder):
    def say(stage, percent, state="running", message="", model=None):
        job.update({"stage": stage, "percent": percent, "state": state, "message": message})
        if model is not None:
            job["model"] = model
        write_status(job, folder)

    if not shutil.which("colmap"):
        return say("COLMAP is missing", 0, "error",
                   "COLMAP is not installed on this Mac — run: brew install colmap")
    try:
        logf = open(os.path.join(folder, "colmap.log"), "w")
    except OSError as exc:
        return say("cannot start", 0, "error", str(exc))

    with logf:
        for stage, argv, a, b in build_steps(folder):
            say(stage, a)
            try:
                p = subprocess.run(argv, stdout=logf, stderr=subprocess.STDOUT,
                                   timeout=STEP_TIMEOUT)
            except Exception as exc:
                return say(stage + " failed", a, "error", "%s: %s" % (stage, exc))
            if p.returncode != 0:
                tail = log_tail(os.path.join(folder, "colmap.log"))
                return say(stage + " failed", a, "error",
                           (stage + " failed — " + tail) if tail else
                           (stage + " failed (colmap exited %d)" % p.returncode))
            say(stage, b)

    model = collect_model(folder)
    if not model:
        return say("no model", 100, "error",
                   "COLMAP ran but wrote no mesh — the object may not have enough detail "
                   "or the frames were too similar")
    say("done", 100, "done", "model ready", model)
    log("scan %s done — %d faces" % (job["id"], model["faces"]))


def start_thread(job, folder):
    t = threading.Thread(target=run_job, args=(job, folder), daemon=True)
    t.start()


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "SAMScanner/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        log("%s %s -> %s" % (self.client_address[0], self.command,
                             args[1] if len(args) > 1 else ""))

    def _origin(self):
        o = self.headers.get("Origin", "")
        return o if o in ALLOWED_ORIGINS else ""

    def _cors(self):
        origin = self._origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def _json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self._cors()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _bytes(self, code, payload, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def _body(self):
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
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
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

    # ---- routes
    def _route(self):
        url = urllib.parse.urlparse(self.path)
        path = url.path.rstrip("/") or "/"
        q = urllib.parse.parse_qs(url.query)
        try:
            if path in ("/", "/scan", "/scan/ping"):
                return self._json(200, {"ok": True, "service": "sam-scanner", "api": 1,
                                        "colmap": bool(shutil.which("colmap"))})

            if path == "/scan/start" and self.command == "POST":
                return self._start()

            if path == "/scan/status":
                sid = (q.get("id") or [""])[0]
                with LOCK:
                    job = JOBS.get(sid)
                if job:
                    return self._json(200, dict(job, ok=True))
                disk = self._disk_status(sid)
                if disk:
                    return self._json(200, dict(disk, ok=True))
                return self._json(404, {"ok": False, "error": "no such scan"})

            if path == "/scan/list":
                return self._json(200, {"ok": True, "scans": self._list()})

            if path == "/scan/delete" and self.command == "POST":
                sid = self._scan_id(q)
                if not sid:
                    return self._json(400, {"ok": False, "error": "no id"})
                with LOCK:
                    JOBS.pop(sid, None)
                folder = os.path.join(DATA, sid)
                if os.path.isdir(folder):
                    shutil.rmtree(folder, ignore_errors=True)
                return self._json(200, {"ok": True})

            if path.startswith("/scan/file/"):
                rest = path[len("/scan/file/"):].split("/")
                if len(rest) != 2 or not all(SAFE_NAME.match(p) for p in rest):
                    return self._json(400, {"ok": False, "error": "bad file name"})
                sid, name = rest
                fp = os.path.join(DATA, sid, name)
                if not os.path.isfile(fp):
                    return self._json(404, {"ok": False, "error": "no such file"})
                ctype = {"obj": "text/plain; charset=utf-8", "mtl": "text/plain; charset=utf-8",
                         "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg"}.get(
                             name.rsplit(".", 1)[-1].lower(), "application/octet-stream")
                with open(fp, "rb") as fh:
                    return self._bytes(200, fh.read(), ctype)

            return self._json(404, {"ok": False, "error": "no such endpoint"})
        except BrokenPipeError:
            pass
        except Exception as exc:
            log("error on %s: %r" % (path, exc))
            try:
                self._json(500, {"ok": False, "error": "internal error"})
            except Exception:
                pass

    # ---- helpers
    def _scan_id(self, q):
        sid = (q.get("id") or [""])[0]
        return sid if SAFE_NAME.match(sid or "") else ""

    def _disk_status(self, sid):
        if not SAFE_NAME.match(sid or ""):
            return None
        fp = os.path.join(DATA, sid, "status.json")
        if not os.path.isfile(fp):
            return None
        try:
            with open(fp) as fh:
                return json.load(fh)
        except (OSError, ValueError):
            return None

    def _list(self):
        out = []
        if os.path.isdir(DATA):
            for name in os.listdir(DATA):
                st = self._disk_status(name)
                if st:
                    out.append({k: st.get(k) for k in
                                ("id", "state", "stage", "percent", "message", "frames",
                                 "model", "created", "updated")})
        out.sort(key=lambda s: s.get("created") or 0, reverse=True)
        return out

    def _start(self):
        body, err = self._body()
        if err:
            return self._json(400, {"ok": False, "error": err})
        frames = body.get("frames") if isinstance(body, dict) else None
        if not isinstance(frames, list) or len(frames) < 3:
            return self._json(400, {"ok": False, "error": "at least three frames are needed"})
        if len(frames) > MAX_FRAMES:
            return self._json(400, {"ok": False,
                                    "error": "too many frames (%d > %d)" % (len(frames), MAX_FRAMES)})
        if not shutil.which("colmap"):
            return self._json(200, {"ok": False, "id": None,
                                    "error": "COLMAP is not installed on this Mac — "
                                             "run: brew install colmap"})

        sid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
        folder = os.path.join(DATA, sid)
        images = os.path.join(folder, "images")
        os.makedirs(images, exist_ok=True)
        written = 0
        for data in frames:
            if not isinstance(data, str):
                continue
            b64 = data.split(",", 1)[1] if data.startswith("data:") else data
            try:
                raw = base64.b64decode(b64, validate=False)
            except Exception:
                continue
            if len(raw) < 512:
                continue
            with open(os.path.join(images, "frame_%03d.jpg" % written), "wb") as fh:
                fh.write(raw)
            written += 1
        if written < 3:
            shutil.rmtree(folder, ignore_errors=True)
            return self._json(400, {"ok": False, "error": "the frames could not be read"})

        job = {"ok": True, "id": sid, "state": "running", "stage": "queued", "percent": 0,
               "message": "", "frames": written, "model": None,
               "created": time.time(), "updated": time.time()}
        with LOCK:
            JOBS[sid] = job
        write_status(job, folder)
        start_thread(job, folder)
        log("scan %s started — %d frames" % (sid, written))
        return self._json(200, {"ok": True, "id": sid, "frames": written})


def main():
    os.makedirs(DATA, exist_ok=True)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    log("SAM scanner API on http://%s:%d" % (HOST, PORT))
    log("COLMAP: %s" % ("found at " + shutil.which("colmap") if shutil.which("colmap")
                        else "NOT installed — run: brew install colmap"))
    log("keep this window open while a scan is being built. ctrl-c to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log("\nstopped")


if __name__ == "__main__":
    main()
