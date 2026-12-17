#!/bin/zsh
# SAM scanner API — the Mac end of the 3D scanner. Keep this window open while scanning.
cd "$(dirname "$0")" || exit 1
exec python3 server.py
