#!/bin/zsh
# The Mac end of the Apple Health bridge — http://<this mac>:8787
# Keep this Terminal window open while the iPhone companion syncs; close it to stop.
# The token it prints is also in health/data/token.txt — paste it into the iPhone app.
cd "$(dirname "$0")/.." || exit 1
exec python3 health/server.py
