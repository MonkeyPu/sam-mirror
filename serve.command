#!/bin/zsh
# Local dev server for SAM — http://127.0.0.1:8000/index.html
#
# This is the scanner's backend as well as the site's server: scanner/server.py serves the
# static files to this Mac (loopback only) and the scanner's WebSocket on /ws to the iPhone 13
# on the same Wi-Fi, and advertises _samscan._tcp over Bonjour so the iPhone finds the Mac.
#
# Camera needs a secure context, and 127.0.0.1 counts as one. It is deliberately the address
# and not localhost: the browser keeps a separate camera permission per address, and a
# localhost tab that is waiting on an unanswered prompt just sits at "starting camera…".
# Keep this Terminal window open while you use the mirror; close it to stop it.
cd "$(dirname "$0")" || exit 1
# v3.16: SAM's voice — Kokoro TTS on 127.0.0.1:8011, loopback only. Started beside the mirror so
# every line he types is spoken; if voice/.venv is missing he just types (see voice/README.md).
if [ -x voice/.venv/bin/python ]; then
  voice/.venv/bin/python voice/tts_server.py --warm &
fi
# v3.20: SAM's brain — the chat bar in the bottom-left corner talks to brain/sam_brain.py on
# 127.0.0.1:8012, which holds SAM's own API key in brain/.env (gitignored, never on the page).
if [ -f brain/sam_brain.py ]; then
  python3 brain/sam_brain.py &
fi
open "http://127.0.0.1:8000/index.html"
exec python3 scanner/server.py --port 8000
