# SAM — Smart Augmented Mirror

A smart mirror you talk to with your hands: a screen behind one-way mirror glass, an
infra-red touch layer on the front, and hand tracking so nothing needs a voice command.

This repo is **stage 1: the prototype that runs on an iPad**. The iPad's front camera and
screen stand in for the mirror surface — the camera feed is flipped to act as the
reflection, and the tracking overlay is drawn bright-on-black exactly as it will have to
be drawn on real glass (only lit pixels show through a one-way mirror).

`index.html` is the whole app. No build step, no framework, no server code.

**v2.0 — the combined build.** The two builds of this file that had grown apart are one file
again: the gesture build (palm-based grab, whole-hand fist grab, crossed hands held to switch
tracking off, the schedule NowBar) and the app-library build (draggable HUD items, the app
library, Fitter with the pose skeleton, `garments/` and the wardrobe). The upright `vw`/`vh`
layout is the default; the 90° stage turn is still there behind `S.rot`.

## What it does now

- **Front camera as the mirror** — mirrored, dimmed, `object-fit: cover`.
- **Hand tracking** — MediaPipe HandLandmarker (`@mediapipe/tasks-vision`, WASM, GPU
  delegate with a CPU fallback), up to 2 hands, 21 landmarks each. Drawn as glowing
  bones, joints and rings on the fingertips, smoothed between frames so it does not
  chatter, and faded out over ~450 ms when a hand leaves the frame.
- **Glass mode** (on by default) — kills nearly all of the camera image so you see what the
  app will look like behind a one-way mirror: only the bright HUD shows.
- **Touch** — tap anywhere and a bright ripple runs out from the touch point; a bottom bar
  of large targets toggles Skeleton / Glass / Clock / Stats and fades away after 6 s of no
  input.
- **Fitter** — the first app in the app library: reads the body with MediaPipe's pose model,
  draws the 33-point skeleton on the person, and puts clothes from `garments/` on them — a
  photo of a garment plus the template a vision AI fills in from it. See `garments/README.md`.
- **Clock** — thin bright type, top left, the thing a mirror is actually for.

Everything is drawn in `#69F2FF` / white on pure black on purpose: that is the palette the
real mirror needs.

## Run it on the iPad

Camera access needs a **secure context** — `https://` or `localhost`. A plain
`http://192.168.x.x:8000` will be refused by iOS Safari, so either:

- **Hosted (easiest):** open the GitHub Pages URL in Safari on the iPad → Share →
  Add to Home Screen. It launches full screen, black, no browser chrome.
- **Local https tunnel:** `cloudflared tunnel --url http://localhost:8000` (or ngrok) in
  front of `python3 -m http.server 8000`, then open the tunnel's https URL on the iPad.

On the iPad also check Settings → Safari → Camera is allowed.

## Hardware it is being built for

- Display behind **one-way mirror** acrylic/glass: black background, bright ink, no
  mid-tones (they grey out the mirror).
- **Infra-red touch frame** on the front face, reported to the browser as a pointer, so
  the touch layer here is already the real input path.
- Camera behind the glass, so the reflection is mirrored — hence `state.flipped`.
- Hand tracking stays: touch for discrete controls, hands for pointing and proximity.

## Layout

```
index.html   the app — HTML, CSS, JS in one file
```

## Notes

- Tracking runs at display rate but only re-runs the detector when the camera produces a
  new frame.
- Stats button shows fps, detector ms, hands and stage size.
- `flipped` is hard-wired on while simulating the mirror; on the real build the camera sits
  behind the glass so the same setting holds.
