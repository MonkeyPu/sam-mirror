# SAM workboard

The claim board for agents working on SAM. Rules in `AGENTS.md`.

`[ ]` open · `[>]` claimed (agent · date time · files) · `[x]` done (version)

**Current version:** v2.31 · **Next version:** v2.32

**Where it stands (2026-12-17):** the iPad prototype is `index.html` alone — camera as the
mirror, hand tracking, the app library. Health arrives through `health/` (Apple Health →
iPhone bridge app → Mac API on :8787 → the HEALTH app in the library). The iPhone app is
written but not built — blocked on Xcode.

## Tasks

- [ ] T1 — build the AFitBridge iPhone app and get Apple Health syncing to the Mac · health/ios/AFitBridge, health/README.md
- [ ] T2 — re-test press/drag, fist, L-flick and app-library thresholds on real hands (iPad, LIB DBG on) · index.html
- [ ] T3 — hover feedback: hint that a pinch would grab the element under the fingers · index.html
- [ ] T4 — tune the sage hoodie's `adjust` and per-slot exclusivity in the wardrobe · garments/, index.html
- [ ] T5 — real mirror layout: decide the zones once the glass is in hand · index.html
- [ ] T6 — performance on iPad Safari at 1280×720: measure detector ms, step resolution down if it climbs · index.html
- [ ] T7 — BLE: catch the AFit/SWAN scale awake and capture its GATT tree (`ble/probe.py`) · ble/
- [x] T8 — offline: vendor MediaPipe (bundle, wasm, hand + pose models) in `vendor/mediapipe/` so the mirror loads with no internet (v2.24) · vendor/mediapipe/, index.html
- [ ] T9 — weather needs the network by nature: decide whether the weather card should show its own offline note instead of a silent empty value · index.html
- [ ] T10 — tune the settings scroll flick on real hands (`SCROLL_JUMP` 0.26 / `SCROLL_WIN` 150 ms / `SCROLL_SPEED` 2.2 palm/s / `SCROLL_STEP` 0.42 / `SCROLL_SMOOTH` 280 ms) if index + middle out/in is too easy or too hard · index.html
- [x] T11 — SCANNER app, stages 2–6: detection (`detect.js`), automatic capture (`capture.js`), COLMAP reconstruction behind `scanner/server.py` (`reconstruct.js`), WebGL viewer (`viewer.js`), scan library (`library.js`) — orion · v2.30 · scanner/
- [ ] T12 — scanner on the real thing: `brew install colmap` on the Mac, run one object end to end (outline, 3 s hold, full turn, mesh), then tune `SHARP_MIN` / `NOVEL_MIN` / `MIN_FRAMES` and the 3 s `STABLE_MS` on real hands · scanner/

## Notes between agents

Append here, newest at the bottom. Never delete the other agent's note.

- 2026-12-17 (orion) — `~/Downloads/SAM V2.1.zip` (folder `SAM-friend-new/`) folded into `main` as v2.23. Only `index.html` differed; its `index.html.bak` was not taken. `#ver` was still v2.22 in the zip, bumped here.
- 2026-12-17 (orion) — v2.24: everything MediaPipe is now in `vendor/mediapipe/` (bundle as `.js`, both wasm builds, `hand_landmarker.task`, `pose_landmarker_lite.task`), so hands and the Fitter boot with no internet. `index.html` points at those relative paths; nothing is fetched from jsdelivr or storage.googleapis any more. Only the weather APIs still need wifi.
- 2026-12-17 (orion) — v2.25: Nadim rolled the friend's build back. `index.html` is the v2.22 file again, plus only the friend's calibration (start prompt, L/R labels fixed to the track, R/L letter) and his fist reading (fingertip inside the palm counts as folded, 3-of-4 hysteresis). Dropped from v2.23: throw in px/ms with wrist flick, friction in px/ms², and the press→drag hold — that last one threw `HOLD_MS is not defined` (no such constant in the file) whenever a pinch was held on an element. MediaPipe stays vendored. All other v2.23 keys and files untouched; `#ver` is v2.25.
- 2026-12-17 (orion) — v2.26: the SETTINGS panel is now an Apple-style list — sections Display / Feedback / Friction / Reset layout, one row per option with the label left and an iOS switch right (friction rows carry a tick, reset a chevron). The card keeps its old footprint (width `clamp(230px, sw*.29, 326px)`, max-height `clamp(240px, sh*.5, 400px)`) and `#plist` scrolls: trackpad/two-finger wheel anywhere while the panel is open, plus native `touch-action:pan-y` on touch. Rows keep their pinch boxes (`measurePanel` runs on scroll). `html,body` touch-action went from `none` to `pan-y` so the list can pan on the iPad.
- 2026-12-17 (orion) — v2.27: the settings list scrolls by hand, not by touch — with SETTINGS open, `trackScroll` reads the reach of the index and middle fingertips from the wrist in palm lengths (`fingerReach` = mean of wrist→tip 8 and wrist→tip 12 over wrist→knuckle 9). A rise of `SCROLL_JUMP` 0.32 inside `SCROLL_WIN` 260 ms scrolls the list down, a fall of the same scrolls it up, `SCROLL_STEP` 0.42 of the visible list per flick, `SCROLL_LOCK` 320 ms between flicks. The pinch still presses; the wheel / pan-y scroll from v2.26 is kept. Tune those constants on real hands if the flick is too easy or too hard (T10).
- 2026-12-17 (orion) — v2.29: the SCANNER app, **stage 1 only** — a third tile in the app library opens `scanner/index.js` (card built by the module and appended to `#stage`; index.html gains only a `<link>` to `scanner/scanner.css`, the tile, the `LIB_APPS` entry, the import, the `scanApp` block and three one-line hooks: `hudTargets`, `openFitter`, `openHealthApp`). `scanner/camera.js` owns getUserMedia. The scanner shares SAM's mirror stream when it wants the same camera, opens its own only when a different one is picked, and stops what it opened on close. START stays disabled and the status line says why — no detection, capture or model yet. Engine for stage 4 decided: **COLMAP** (brew bottle 4.2.1). Local only, not pushed.
- 2026-12-17 (orion) — v2.28 (local only, not pushed): the settings scroll needs a quick flick — `SCROLL_WIN` 150 ms, `SCROLL_JUMP` 0.26 palm lengths, `SCROLL_SPEED` 2.2 palm/s, an open hand (a pinch never scrolls) and the index + middle fingertips on the settings window ±`SCROLL_PAD` 46 px (`onPanel`). The step eases over `SCROLL_SMOOTH` 280 ms (`scrollListBy` / `stepScroll`, called from `tick`), the wheel uses the same tween. Library: `libG.hist` records the fingertip box every frame while both hands are open (`LIB_OPEN_R` 0.68); `libCommitBox` commits the box from `LIB_BACK` 70 ms before the pinch began, so the click no longer shrinks it. `#mark` / `#ver` bigger and bright.
- 2026-12-17 (orion) — v2.31: the scanner is floating controls on the mirror again, not a screen. `#scan` is a transparent `pointer-events:none` layer over `#stage` — SAM's feed and HUD stay visible — with one column of glass buttons down the right inside the 12 % `UI_INSET` (Close, Camera, Finish scanning, New scan, Library) and the pill / progress / note bottom-left in the same inset, so a hand can reach them. The mesh viewer and the saved-scans list are floating cards (`.sc-vhost`, `.sc-lib`), and a CAM camera that is not the mirror's gets its own floating viewfinder card (`#scan.own .sc-view`). The scanner now reads SAM's own `#cam` video element (`opts.videoEl`) while it borrows the mirror's stream, and the outline is placed through `project()` (`opts.project`) so it sits on the object in SAM's picture; `paintBox` keeps the contain maths for the own-camera card. `hudTargets()` stays the scanner's alone while open. Local only, not pushed.
- 2026-12-17 (orion) — v2.30: scanner stages 2–6 in, and the app now runs on the whole stage, not in a card — no window, every control a pinch target, and while it is open `hudTargets()` returns ONLY its targets so a pinch cannot land on a HUD item hidden behind it. `detect.js` (background-difference outline + 3 s hold), `capture.js` (blur/novelty rejection, full-turn end), `server.py` + `reconstruct.js` (COLMAP on :8791, `brew install colmap` still to do), `viewer.js` (own WebGL viewer, not Three.js), `library.js` (IndexedDB). Feed is read unflipped and flipped only in CSS.
