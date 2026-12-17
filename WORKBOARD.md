# SAM workboard

The claim board for agents working on SAM. Rules in `AGENTS.md`.

`[ ]` open · `[>]` claimed (agent · date time · files) · `[x]` done (version)

**Current version:** v2.27 · **Next version:** v2.28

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
- [ ] T10 — tune the settings scroll flick on real hands (`SCROLL_JUMP` 0.32 / `SCROLL_WIN` 260 / `SCROLL_STEP` 0.42) if index + middle out/in is too easy or too hard · index.html

## Notes between agents

Append here, newest at the bottom. Never delete the other agent's note.

- 2026-12-17 (orion) — `~/Downloads/SAM V2.1.zip` (folder `SAM-friend-new/`) folded into `main` as v2.23. Only `index.html` differed; its `index.html.bak` was not taken. `#ver` was still v2.22 in the zip, bumped here.
- 2026-12-17 (orion) — v2.24: everything MediaPipe is now in `vendor/mediapipe/` (bundle as `.js`, both wasm builds, `hand_landmarker.task`, `pose_landmarker_lite.task`), so hands and the Fitter boot with no internet. `index.html` points at those relative paths; nothing is fetched from jsdelivr or storage.googleapis any more. Only the weather APIs still need wifi.
- 2026-12-17 (orion) — v2.25: Nadim rolled the friend's build back. `index.html` is the v2.22 file again, plus only the friend's calibration (start prompt, L/R labels fixed to the track, R/L letter) and his fist reading (fingertip inside the palm counts as folded, 3-of-4 hysteresis). Dropped from v2.23: throw in px/ms with wrist flick, friction in px/ms², and the press→drag hold — that last one threw `HOLD_MS is not defined` (no such constant in the file) whenever a pinch was held on an element. MediaPipe stays vendored. All other v2.23 keys and files untouched; `#ver` is v2.25.
- 2026-12-17 (orion) — v2.26: the SETTINGS panel is now an Apple-style list — sections Display / Feedback / Friction / Reset layout, one row per option with the label left and an iOS switch right (friction rows carry a tick, reset a chevron). The card keeps its old footprint (width `clamp(230px, sw*.29, 326px)`, max-height `clamp(240px, sh*.5, 400px)`) and `#plist` scrolls: trackpad/two-finger wheel anywhere while the panel is open, plus native `touch-action:pan-y` on touch. Rows keep their pinch boxes (`measurePanel` runs on scroll). `html,body` touch-action went from `none` to `pan-y` so the list can pan on the iPad.
- 2026-12-17 (orion) — v2.27: the settings list scrolls by hand, not by touch — with SETTINGS open, `trackScroll` reads the reach of the index and middle fingertips from the wrist in palm lengths (`fingerReach` = mean of wrist→tip 8 and wrist→tip 12 over wrist→knuckle 9). A rise of `SCROLL_JUMP` 0.32 inside `SCROLL_WIN` 260 ms scrolls the list down, a fall of the same scrolls it up, `SCROLL_STEP` 0.42 of the visible list per flick, `SCROLL_LOCK` 320 ms between flicks. The pinch still presses; the wheel / pan-y scroll from v2.26 is kept. Tune those constants on real hands if the flick is too easy or too hard (T10).
