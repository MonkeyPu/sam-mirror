# SAM — Scanner

Turns the mirror's camera into a 3D scanner: hold an object in the middle of the view, rotate it
once, and get a real textured mesh back. Built in stages, one module per stage, so each piece can
be tested on its own.

```
scanner/
  index.js        the app card: scanning window, status, progress, controls, pinch targets
  camera.js       getUserMedia, device list, error text            (stage 1)
  scanner.css     the card's own styles — SAM's tokens, nothing else
  detect.js       central object, boundary, stable frames          (stage 2)
  capture.js      frames per angle, blur/redundancy rejection      (stage 3)
  reconstruct.js  COLMAP on the Mac, progress, failure reasons     (stage 4)
  viewer.js       Three.js: rotate, pinch/scroll zoom, reset, full (stage 5)
  library.js      saved scans: thumbnail, model, date, name        (stage 6)
```

## Stages

- [x] **1 — camera interface.** Live feed (unflipped, whole frame), the central scanning window
      with corner marks, dimmed surroundings and a centre reticle, status pill, progress bar,
      START/STOP (disabled until stage 3), camera switch when there is more than one camera, and
      every camera error in words. Opens from the SCANNER tile in SAM's app library; close and
      camera are pinch targets like the rest of SAM. The scanner shares SAM's mirror stream when
      it wants the same camera, so the device is never opened twice.
- [ ] **2 — object detection.** The central object, its boundary on the feed, tracking between
      frames, a stability read.
- [ ] **3 — automatic capture.** Frames as the object turns, blur/occlusion/redundancy rejection,
      rotation and coverage estimation, full-turn detection, manual Finish Scan.
- [ ] **4 — 3D reconstruction.** COLMAP: sparse SfM → dense MVS → mesh → texture atlas.
- [ ] **5 — model viewer.** Three.js with drag/pinch/scroll orbit, reset, fullscreen.
- [ ] **6 — scan library.** Local saved scans with preview, editable name, reopen/delete.

## Photogrammetry engine

**COLMAP** (`brew install colmap`, bottle 4.2.1, available now) — the only one of the four that
both works reliably on macOS and can be driven from the command line without a GUI:

- Meshroom / AliceVision: no current macOS builds; it is a Windows/Linux app.
- OpenMVG + OpenMVS: source builds only, and OpenMVS needs a hand-rolled CMake toolchain here.
- COLMAP ships every step the scanner needs as a subcommand:
  `feature_extractor` → `exhaustive_matcher` → `mapper` → `image_undistorter` →
  `patch_match_stereo` → `stereo_fusion` → `poisson_mesher` (or `delaunay_mesher`) →
  `texture_mesh`. The last one writes the OBJ + MTL + texture PNG the viewer reads directly, so
  no glTF conversion step is needed.

## How stage 4 will be served

A browser page cannot spawn COLMAP, so reconstruction runs on the Mac behind a small local
Python server (`scanner/server.py`, the same shape as `health/server.py`): the page POSTs the
captured JPEGs, the server runs COLMAP in a work folder under `scanner/data/scans/<id>/` and the
page polls progress and failure text. `scanner/data/` is gitignored. Nothing leaves the Mac.

## Storage

Stage 6 keeps everything local: models, textures, thumbnails and the image sets on disk under
`scanner/data/scans/<id>/`, the index (name, date, size, counts) in IndexedDB in the browser — no
cloud, no account.
