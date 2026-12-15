#!/bin/zsh
# Local dev server for SAM — http://localhost:8000
# Camera needs a secure context, and localhost counts as one.
# Keep this Terminal window open while you use the mirror; close it to stop.
cd "$(dirname "$0")" || exit 1
open "http://localhost:8000/index.html"
exec python3 -m http.server 8000 --bind 127.0.0.1
