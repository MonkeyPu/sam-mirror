#!/usr/bin/env python3
"""Speak one line to a WAV file, for testing the voice without the mirror.

    voice/.venv/bin/python voice/say.py "good evening sir" /tmp/out.wav [--speed 1.0] [--voice bm_george]
    voice/.venv/bin/python voice/say.py --list
"""
import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tts_server as tts                                    # noqa: E402


def main():
    ap = argparse.ArgumentParser(description="Kokoro TTS, one line to a WAV")
    ap.add_argument("text", nargs="?")
    ap.add_argument("out", nargs="?", default="/tmp/sam-voice.wav")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--voice", default=tts.DEFAULT_VOICE)
    ap.add_argument("--blend", default=None)
    ap.add_argument("--list", action="store_true", help="list the voices in voices-v1.0.bin")
    a = ap.parse_args()
    tts._voice_name, tts._blend_name = a.voice, a.blend

    if a.list:
        with tts._lock:
            print(" ".join(tts.load().get_voices()))
        return
    if not a.text:
        ap.error("text is required (or --list)")

    t0 = time.time()
    data = tts.say(a.text, a.speed)
    Path(a.out).write_bytes(data)
    print(f"{a.out} — {len(data) / 1024:.0f} KB, {time.time() - t0:.1f}s, voice {a.voice}")


if __name__ == "__main__":
    main()
