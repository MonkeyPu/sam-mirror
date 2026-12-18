# SAM — Scanner

Turns the mirror's camera into a 3D scanner, with no server and nothing leaving the tab:
pick an area on the glass, let it capture that area empty as the background, hang an object
in it, turn the object once — and the model turns in front of you.

It has no window of its own: the mirror stays on the glass and only its buttons, its status,
the area and its two cards float over it, all of them inside the 12 % inset a hand can reach.
Every control is a pinch target, like the rest of SAM.

```
scanner/
  index.js        the app: camera, the two corners, the states, the buttons, the pinch targets
  camera.js       getUserMedia, device list, error text
  capture.js      the background, the object's mask in every look, the frames as it turns
  hull.js         the visual hull: voxels carved from the masks, surface nets, vertex colours
  viewer.js       WebGL: the mesh, turning by itself
  library.js      the saved scans, in IndexedDB (the mesh itself is in the record)
  scanner.css     the app's own styles — SAM's tokens, nothing else
```

## Running it

1. `serve.command` in the repo root → `http://127.0.0.1:8000/index.html`
2. open the SCANNER tile in the app library

Nothing else to start: the model is built in the browser.

## What happens, in order

1. **the area.** Click two opposite corners of the part of the glass you will scan: one click
   drops a dot, the rectangle follows the pointer, the second click sets it. This is the one
   thing in the app that is not a gesture — no pinch can place a corner, so hands moving in
   front of the camera never grow a rectangle by themselves. Clicks within `PICK_OPEN_GRACE`
   350 ms of opening or of the previous corner are ignored. The rectangle is projected
   back through `project()` into the camera's own, unflipped frame, and everything outside it
   dims.
2. **the background.** Leave the area empty for a second (`BG_WAIT_MS` 1000). Eight looks at
   the empty area are averaged into the background.
3. **the object.** The scan is running already: it says so and nothing waits to notice the
   object. Put it in the area and every look is compared with the background — whatever
   differs (`DIFF_ON` 32 mean |ΔRGB|) is the object: the mask is cleaned with a 3×3 majority,
   the biggest blob only, holes filled and a pixel of slack all round.
4. **the turn.** A frame is kept every 260 ms when the object is sharp (Laplacian variance
   ≥ `SHARP_MIN` 65 on the 0..255 scale), has turned since the last one (`NOVEL_MIN` 0.035)
   and sits wholly inside the area. The scan ends by itself when the object comes round to its
   first pose (`RETURN_MAX` 0.03, after `MIN_FRAMES` 8) or at `TARGET_FRAMES` 36 — or when
   **Finish scanning** is pinched.
5. **the model.** `hull.js` carves a 64×64×· grid: a voxel survives only if it falls inside
   every frame's outline (the object turned 2π·i/N for frame i). Surface nets turn what is left
   into a smooth closed mesh, the field's gradient gives the normals, and each vertex is
   painted from the frame that saw it most squarely. About a tenth of a second, in the tab.
6. **the library.** The mesh, its size and a thumbnail go into IndexedDB (`sam-scanner` →
   `scans`). A pinch on a row puts that model back in the viewer; `×` deletes it.

## What the visual hull is good at, and what it is not

The hull is the intersection of the outlines, so it is exact for anything convex and rounded,
and it fills in concave parts (a mug's handle reads, its inside does not). It also assumes the
object turned **in place** about the vertical axis through the middle of the area: keep it
there, well inside the picked area, and turn it slowly. A hand in the frame is part of the
hull, so hold the object from below or behind the area if you can.

## Numbers to tune on a real object

- `capture.js` — `DIFF_ON` (32) if the room is noisy or the object is close to the wall's
  colour, `SHARP_MIN` (65), `NOVEL_MIN` (0.035), `TARGET_FRAMES` (36).
- `hull.js` — `GX`/`GZ` (64) for more or less detail; the cost is cubic.
