# SAM's voice

Local text-to-speech for the assistant, with **Kokoro v1.0** (`kokoro-onnx`, onnxruntime on the
CPU). It runs on this Mac only — no API key, no subscription, no internet once the two model files
are here, and the words never leave the machine.

## Run it

```
voice/install.command        # once: model files + the Python environment (~150 MB download)
serve.command                # the mirror — it starts the voice server too
```

`serve.command` runs `voice/.venv/bin/python voice/tts_server.py --warm`, which listens on
**http://127.0.0.1:8011**. `index.html` POSTs `/say {text, speed}` for every line SAM types and
gets a WAV back; `GET /health` answers `{"ok":true,...}`.

By hand:

```
voice/.venv/bin/python voice/tts_server.py --warm
voice/.venv/bin/python voice/say.py "good evening sir" /tmp/out.wav
voice/.venv/bin/python voice/say.py --list          # every voice in voices-v1.0.bin
```

## The voice

**`bm_george`, British English phonemes (`en-gb`).** Kokoro v1.0 ships 54 voices and none of them
is Australian; Australian English is non-rhotic, so it sits closest to British English, and
`bm_george` — the calm, relaxed British male — is the nearest thing in the set to a chill
Australian bloke. Other relaxed males worth a listen: `bm_fable`, `bm_daniel`, `bm_lewis`,
`am_onyx`. `--blend bm_fable` mixes the second voice 30 % in.

## Controls

In the mirror's settings card, section **Voice** (pinch a row to press it):

- **Mute voice** — switch; mutes the output and stops anything playing.
- **Volume** — 30 % / 60 % / 100 %.
- **Speech speed** — 0.85 / 1.00 / 1.15 / 1.30 (Kokoro's own speed, so the pitch stays put).
- **Stop speaking** — cuts him off mid-line.

While he speaks, the orb's ring and core pulse with the audio's level (`--vamp`), then return to
their idle animation when the line ends.

## Browsers and sound

Browsers hold audio back until the page has been touched once. If SAM is silent on a fresh load,
click anywhere on the mirror (or press a key) once — after that every line is spoken. If the voice
server is not running, he simply types, exactly as before.

## Files

- `tts_server.py` — the HTTP server on 127.0.0.1:8011 and the Kokoro wrapper.
- `say.py` — one line to a WAV, and `--list`.
- `install.command` — model download + venv.
- `models/` — `kokoro-v1.0.fp16.onnx` (122 MB) and `voices-v1.0.bin` (28 MB); gitignored. A copy
  in `~/Library/Application Support/SAM/voice/models` (or `$SAM_VOICE_MODELS`) is used first:
  iCloud evicts big files on the synced Desktop, and a dataless model hangs the load forever.
- `.venv/` — kokoro-onnx, onnxruntime, numpy, phonemizer, espeakng-loader; gitignored.
