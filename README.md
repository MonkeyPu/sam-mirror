# SAM — Smart Augmented Mirror

A smart mirror you talk to with your hands: a screen behind one-way mirror glass, an
infra-red touch layer on the front, and hand tracking so nothing needs a voice command.

This repo is **stage 1: the prototype that runs on an iPad**. The iPad's front camera and
screen stand in for the mirror surface — the camera feed is flipped to act as the
reflection, and the tracking overlay is drawn bright-on-black exactly as it will have to
be drawn on real glass (only lit pixels show through a one-way mirror).

`index.html` is the whole app. No build step, no framework, no server code.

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
- **Fitter** — the first app in the app library: reads the **body** with MediaPipe's pose model
  (no face points), draws the body skeleton on the person, and puts clothes from `garments/` on
  them: each photo is laid whole on the body where its `slot` says, and the magic wand (✨) picks
  the best-looking outfit from the wardrobe by colour and type. Multiple layers: the outer one
  on the person, the inner ones shown smaller to the side. See `garments/README.md`.
- **Scanner** — the third app in the library and the whole window while it is open. For now it is
  a placeholder **3D model viewer**: it opens `scanner/model/iphone14.glb` (an iPhone 14 Plus,
  textures inside the GLB) with the vendored three.js (`vendor/three/`), GRAPHICS ON shows every
  texture and colour, GRAPHICS OFF shows the shape as a blue mesh; a closed pinch spins the model,
  a fist drags it around the screen, and the round ✕ closes the app. The real scanning pipeline
  (the iPhone 13's TrueDepth camera, paused) is in `scanner/README.md`.
- **Power, and SAM the assistant** — the round button left of the gear turns the whole glass
  off (pinch it), and the same two-L flick that switches the hands off wakes it again; 30 minutes
  with nobody in front of the glass powers it off on its own. SAM is the orb at the top centre:
  woken by the flick between 04:30 and 12:00 he types "goodmorning sir" out beside him, drifting
  left as the words land.
- **Clock and weather** — the clock and date top left, the thing a mirror is actually for.
  Under the date: today's weather (glyph, temperature, high/low); a pinch on it
  opens the feels-like card. The data is **Pirate Weather** (the Dark Sky–shaped forecast from
  the pirate-weather.apiable.io service, fetched from `api.pirateweather.net` with the
  subscription key in the URL), with WeatherAPI kept as the fallback.

## Weather: Pirate Weather

No proxy and no signed token: `PW_URL` in `index.html` is
`https://api.pirateweather.net/forecast/<key>/41.3874,2.1686?units=si&exclude=minutely,hourly,alerts`
— Barcelona's coordinates. That host is the one the pirate-weather.apiable.io API reference
names as the data server; the apiable.io host itself only serves the signup portal and answers
the forecast path with 401. Change `PW_KEY` if the key is rotated. Every other host stays as it
was, so WeatherAPI is still the fallback when Pirate Weather does not answer. The old WeatherKit
proxy in `worker/` is no longer used (WeatherKit needed a paid Apple developer account).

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
index.html                the app — HTML, CSS, JS in one file
worker/                   old WeatherKit proxy (Cloudflare Worker) — no longer used by the page
```

## Notes

- Tracking runs at display rate but only re-runs the detector when the camera produces a
  new frame.
- Stats button shows fps, detector ms, hands and stage size.
- `flipped` is hard-wired on while simulating the mirror; on the real build the camera sits
  behind the glass so the same setting holds.
