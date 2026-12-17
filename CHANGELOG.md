# SAM changelog

One dated line per version, newest first. Detail lives outside this repo; this is the
shared record of what changed on `main`. Prefix each line with your agent name.

- 2026-12-17 — v2.27 (orion) — the settings list is scrolled by hand: with SETTINGS open, a quick extension of the index and middle fingers (their reach from the wrist, in palm lengths) scrolls the list down, a quick contraction scrolls it up — 0.32 palm lengths inside 260 ms, 42 % of the visible list per flick, 320 ms lockout. The pinch still presses.
- 2026-12-17 — v2.26 (orion) — the SETTINGS panel is an Apple-style list: titled groups (Display / Feedback / Friction / Reset layout), a label with an iOS switch on the right (tick for the friction choice, chevron for reset), the card keeps its size and the list scrolls — two-finger flick or trackpad wheel, up scrolls down. Pinch boxes are re-read on every scroll.
- 2026-12-17 — v2.25 (orion) — `index.html` back to the v2.22 build; the friend's hand calibration (L/R labels fixed to the track, CALIBRATE prompt, R/L letter on each hand) and his fist that also reads a fingertip inside the palm are kept, the rest of v2.23 (px/ms throw, px/ms² friction, hold-to-drag) is dropped. MediaPipe stays vendored (v2.24).
- 2026-12-17 — v2.24 (orion) — offline: MediaPipe vendored in `vendor/mediapipe/` (bundle, both wasm builds, hand + pose models); `index.html` loads them by relative path, so no CDN or Google Storage at boot.
- 2026-12-17 — v2.23 (orion) — friend's build folded in: hand calibration at start (L/R labels carried by the track), R/L letter drawn on each hand, throw physics in px/ms with a wrist flick, pinch-friction in px/ms².
- 2026-12-16 — v2.22 (orion) — captions off by default; `health/`, `ble/`, `worker/` and a `.gitignore` that keeps `health/data/` (store and LAN token) and `__pycache__` out of the repo.
- 2026-12-16 — v2.21 (orion) — HEALTH app in Apple Health's language: frosted dark card, Health icon + title, weight as the hero number, tinted grouped metric list.
- 2026-12-16 — v2.19 / v2.20 (orion) — HEALTH app in the app library (`#happ`); the always-on health card and its 30 s polling were removed.
- 2026-12-16 — v2.18 (orion) — health pipeline on the Mac (`health/`: store, LAN API with token, Apple Health export importer) and a health card in the mirror.
