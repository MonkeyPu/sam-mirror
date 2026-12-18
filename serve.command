#!/bin/zsh
# Local dev server for SAM — http://127.0.0.1:8000/index.html
# Camera needs a secure context, and 127.0.0.1 counts as one. It is deliberately the address
# and not localhost: the browser keeps a separate camera permission per address, and a
# localhost tab that is waiting on an unanswered prompt just sits at "starting camera…".
# Keep this Terminal window open while you use the mirror; close it to stop.
cd "$(dirname "$0")" || exit 1
open "http://127.0.0.1:8000/index.html"
exec python3 -m http.server 8000 --bind 127.0.0.1
