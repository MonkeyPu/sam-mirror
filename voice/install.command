#!/bin/zsh
# One-time setup for SAM's voice: the Kokoro model files and the Python environment.
#
#   voice/install.command
#
# Downloads (once, ~150 MB) into voice/models/ — gitignored, they never go to GitHub — and
# builds the venv in voice/.venv/. After this, everything runs offline on this Mac and costs
# nothing. serve.command starts the voice server with the mirror.
set -e
cd "$(dirname "$0")" || exit 1

mkdir -p models
base="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"

if [ ! -s models/kokoro-v1.0.fp16.onnx ]; then
  echo "→ Kokoro model (122 MB)…"
  curl -# -L -C - -o models/kokoro-v1.0.fp16.onnx "$base/kokoro-v1.0.fp16.onnx"
fi
if [ ! -s models/voices-v1.0.bin ]; then
  echo "→ Voices (28 MB)…"
  curl -# -L -C - -o models/voices-v1.0.bin "$base/voices-v1.0.bin"
fi

if [ ! -x .venv/bin/python ]; then
  echo "→ Python 3.12 environment…"
  if command -v uv >/dev/null; then
    uv venv --python 3.12 .venv
    uv pip install --python .venv/bin/python kokoro-onnx
  else
    python3 -m venv .venv
    .venv/bin/pip install kokoro-onnx
  fi
fi

echo "→ Test line:"
.venv/bin/python say.py "good evening sir" /tmp/sam-voice-test.wav && echo "voice ready — /tmp/sam-voice-test.wav"
