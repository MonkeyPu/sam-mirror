# SAM — Scanner

Turns the mirror's camera into a 3D scanner: hold an object in front of the mirror, keep it
still for three seconds, turn it once, and get a real textured mesh back. It has no window of
its own — the mirror stays on the glass and only its buttons, its status, the outline and its
two cards float over it — and every control is a pinch target, like the rest of SAM.

```
scanner/
  index.js        the app: camera, outline, hold timer, capture, build, viewer, library
  camera.js       getUserMedia, device list, error text              (stage 1)
  detect.js       the object, its outline, the 3-second hold        (stage 2)
  capture.js      frames as it turns, blur/redundancy rejection     (stage 3)
  reconstruct.js  the browser's end of COLMAP, behind server.py      (stage 4)
  server.py       the Mac's end: COLMAP, the model files, the list   (stage 4)
  server.command  double-click to start it (port 8791)
  viewer.js       WebGL: orbit, zoom, the textured mesh             (stage 5)
  library.js      the saved scans, in IndexedDB                     (stage 6)
  scanner.css     the app's own styles — SAM's tokens, nothing else
```

## Running it

1. `serve.command` in the repo root → `http://localhost:8000`
2. `scanner/server.command` → the scanner API on `http://127.0.0.1:8791` (needs
   `brew install colmap`; without COLMAP the mirror says so instead of pretending)
3. open the SCANNER tile in the app library

Everything stays on the Mac: the frames go to `127.0.0.1:8791`, COLMAP runs in
`scanner/data/scans/<id>/` (gitignored), the model comes back to the mirror and is saved in
the browser's IndexedDB.

## Stages

- [x] **1 — camera interface.** Live feed, camera switch when there is more than one camera,
      every camera error in words. The scanner shares SAM's mirror stream when it wants the
      same camera, so the device is never opened twice.
- [x] **2 — object detection.** The camera stands still, so the frame before the object was
      there is the background. A 128 px copy of the **unflipped** camera frame is compared with
      a slowly-learning background model; the biggest difference-blob near the centre is the
      object. It gets an **outline** (`#scan .sc-box`) and everything outside it dims. When the
      box holds — centre within `STAB_MOVE` 4 % of the frame, sides within `STAB_SIZE` 14 % —
      for `STABLE_MS` **3 s**, the scan starts by itself. (The glass shows the **flipped**
      picture; only the stylesheet flips it, so detection, capture and COLMAP all work on the
      camera's own frame.)
- [x] **3 — automatic capture.** Every 300 ms a frame is offered: rejected if the object's
      Laplacian variance is under `SHARP_MIN` (blurred) or if its 16×16 descriptor is within
      `NOVEL_MIN` of the last accepted one (it did not turn). The scan ends by itself when the
      object comes full circle (`RETURN_MAX` against the first frame, after `MIN_FRAMES` 12) or
      at `TARGET_FRAMES` 40, or when **Finish scanning** is pinched.
- [x] **4 — 3D reconstruction.** `server.py` writes the frames out and runs COLMAP:
      `feature_extractor → exhaustive_matcher → mapper → image_undistorter →
      patch_match_stereo → stereo_fusion → poisson_mesher → texture_mesh`. The mirror polls
      `/scan/status`, shows the stage name and the bar, and reports a failure in words.
- [x] **5 — model viewer.** A small WebGL viewer (OBJ + MTL + texture): the model turns by
      itself, `nudge()` / `zoomBy()` / `reset()` are there for pinch buttons, and the canvas is
      read for the library thumbnail.
- [x] **6 — scan library.** IndexedDB (`sam-scanner` → `scans`) holds name, date, frames,
      triangles, the model's file names and the thumbnail. The model files stay on the Mac and
      are served back by `server.py`. A pinch on a row reopens the model; the `×` deletes it
      from both.

## Photogrammetry engine

**COLMAP** (`brew install colmap`, bottle 4.2.1) — the only one of the four that both works
reliably on macOS and can be driven from the command line without a GUI:

- Meshroom / AliceVision: no current macOS builds; it is a Windows/Linux app.
- OpenMVG + OpenMVS: source builds only, and OpenMVS needs a hand-rolled CMake toolchain here.
- COLMAP ships every step the scanner needs as a subcommand.

`texture_mesh` writes the OBJ + MTL + texture PNG the viewer reads directly, so there is no
glTF conversion step. If a COLMAP version renames its texturing arguments, that one line in
`build_steps()` is the only thing to change — `collect_model()` finds what it wrote by
extension.

## Not built yet

- COLMAP is not installed on the Mac yet — the app reports that instead of failing silently.
- The viewer is a small WebGL orbit camera, not Three.js: the mirror runs offline and one
  textured mesh does not need a 600 kB library.
- The viewer needs a camera on the same machine as `server.py`; an https page on the iPad
  cannot reach `http://127.0.0.1:8791`.
