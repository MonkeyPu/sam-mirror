#!/usr/bin/env python3
"""SAM's voice — local Kokoro text-to-speech, on 127.0.0.1:8011.

Everything runs on this Mac: the Kokoro v1.0 model sits in voice/models/ (gitignored, downloaded
once), onnxruntime does the inference on the CPU, and nothing leaves the machine — no API, no
key, no subscription, no internet once the model is here.

index.html POSTs /say {text, speed} and gets WAV bytes back; it plays them through WebAudio so
SAM's line is spoken as well as typed. GET /health answers {"ok":true,...} so the page can tell
"the voice is not running" from "the voice is muted".

Voice: Kokoro v1.0 ships 54 voices and none of them is Australian. Australian English is
non-rhotic, so it sits closest to British English, and bm_george — the calm, relaxed British
male — is the nearest thing in the set to a chill Australian bloke. Phonemes are British
(en-gb), which keeps the non-rhotic vowels. Pass --voice to try another (bm_fable, bm_daniel,
am_onyx …), or --blend with a second name to average two styles (see voice/README.md).

Run: voice/.venv/bin/python voice/tts_server.py [--port 8011] [--voice bm_george] [--warm]
"""
from __future__ import annotations

import argparse
import io
import json
import os
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent

# Where the Kokoro files may live, in order: $SAM_VOICE_MODELS, a copy outside iCloud, then the
# repo's voice/models. iCloud evicts big files on ~/Desktop to "dataless" and reading an evicted
# one blocks forever, so the voice server never answers a line (found 2026-12-22).
MODEL_DIRS = [Path(p).expanduser() for p in [
    os.environ.get("SAM_VOICE_MODELS", ""),
    str(Path.home() / "Library/Application Support/SAM/voice/models"),
    str(HERE / "models"),
] if p]

# fp16 first (best quality), then the full model, then the small one
MODEL_CHOICES = ["kokoro-v1.0.fp16.onnx", "kokoro-v1.0.onnx", "kokoro-v1.0.int8.onnx"]
VOICES_FILE = "voices-v1.0.bin"

DEFAULT_VOICE = "bm_george"     # relaxed British male — the closest to a chill Australian voice
LANG = "en-gb"                  # non-rhotic, like Australian English
MAX_TEXT = 400                  # characters; SAM's lines are short — this is only a guard
SPEED_MIN, SPEED_MAX = 0.6, 1.6

_lock = threading.Lock()        # one synthesis at a time: the model is not thread-safe
_kokoro = None
_voice_style = None
_voice_name = DEFAULT_VOICE
_blend_name = None
_cache: dict[tuple[str, float], bytes] = {}
CACHE_MAX = 64


def _ready(p: Path) -> bool:
    """A file that is really on disk and big enough to be a model."""
    try:
        return p.stat().st_size > 1024 * 1024
    except OSError:
        return False


def model_path() -> Path:
    for d in MODEL_DIRS:                      # a dir outside iCloud comes before the repo copy
        for name in MODEL_CHOICES:
            if _ready(d / name):
                return d / name
    raise FileNotFoundError(
        "no Kokoro model on disk — run voice/install.command once, or set $SAM_VOICE_MODELS "
        f"(expected one of: {', '.join(MODEL_CHOICES)})")


def voices_path() -> Path:
    for d in MODEL_DIRS:
        if _ready(d / VOICES_FILE):
            return d / VOICES_FILE
    raise FileNotFoundError(
        "no voices-v1.0.bin on disk — run voice/install.command once, or set $SAM_VOICE_MODELS")


def load():
    """Import and load the model once, on the first line that needs it."""
    global _kokoro, _voice_style
    if _kokoro is not None:
        return _kokoro
    import onnxruntime
    onnxruntime.set_default_logger_severity(3)      # the fp16 graph's constant-fold notes are noise
    from kokoro_onnx import Kokoro
    k = Kokoro(str(model_path()), str(voices_path()))
    style = k.get_voice_style(_voice_name)
    if _blend_name:
        other = k.get_voice_style(_blend_name)
        style = (style * 0.7 + other * 0.3).astype(np.float32)
    _kokoro, _voice_style = k, style
    return k


def wav_bytes(samples: np.ndarray, rate: int) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return out.getvalue()


def say(text: str, speed: float = 1.0) -> bytes:
    """Synthesise one line to WAV bytes, cached by (text, speed)."""
    text = " ".join(text.split())[:MAX_TEXT]
    if not text:
        raise ValueError("empty text")
    speed = max(SPEED_MIN, min(SPEED_MAX, float(speed)))
    key = (text, round(speed, 2))
    if key in _cache:
        return _cache[key]
    with _lock:
        k = load()
        samples, rate = k.create(text, voice=_voice_style, speed=speed, lang=LANG)
    data = wav_bytes(np.asarray(samples), int(rate))
    if len(_cache) >= CACHE_MAX:
        _cache.pop(next(iter(_cache)))
    _cache[key] = data
    return data


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):          # one short line per request, no headers
        print(f"voice {time.strftime('%H:%M:%S')} {fmt % args}", flush=True)

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "content-type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, b"", "text/plain")

    def do_GET(self):
        if self.path.startswith("/health"):
            body = json.dumps({
                "ok": True, "voice": _voice_name, "blend": _blend_name,
                "lang": LANG, "loaded": _kokoro is not None,
                "model": model_path().name,
            }).encode()
            self._send(200, body, "application/json")
        else:
            self._send(404, b'{"ok":false}', "application/json")

    def do_POST(self):
        if not self.path.startswith("/say"):
            self._send(404, b'{"ok":false}', "application/json")
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(min(n, 65536)) or b"{}")
            t0 = time.time()
            data = say(str(req.get("text", "")), float(req.get("speed", 1.0)))
            print(f"voice said {req.get('text')!r} in {time.time() - t0:.2f}s "
                  f"({len(data) / 1024:.0f} KB)", flush=True)
            self._send(200, data, "audio/wav")
        except Exception as e:                                   # noqa: BLE001
            msg = json.dumps({"ok": False, "error": str(e)[:300]}).encode()
            self._send(500, msg, "application/json")


def main():
    global _voice_name, _blend_name
    ap = argparse.ArgumentParser(description="SAM's local Kokoro voice server")
    ap.add_argument("--port", type=int, default=8011)
    ap.add_argument("--voice", default=DEFAULT_VOICE)
    ap.add_argument("--blend", default=None, help="second voice, mixed 30%% in")
    ap.add_argument("--warm", action="store_true", help="load the model before the first line")
    args = ap.parse_args()
    _voice_name, _blend_name = args.voice, args.blend

    voices_path()                                  # fail loudly now, not on the first line
    model_path()

    if args.warm:
        t0 = time.time()
        with _lock:
            load()
        print(f"voice warm in {time.time() - t0:.1f}s", flush=True)

    try:
        srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError as e:
        raise SystemExit(f"cannot listen on 127.0.0.1:{args.port} ({e}) — a stale Python is still "
                         "holding the port; quit it in Activity Monitor, then run serve.command")
    srv.daemon_threads = True
    print(f"SAM voice (Kokoro, {_voice_name}{' + ' + _blend_name if _blend_name else ''}) "
          f"on http://127.0.0.1:{args.port} — Ctrl-C to stop", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
