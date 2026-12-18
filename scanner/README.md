# SAM — Scanner (v3.0, rebuilt 2026-12-18)

A 3D scanner that lives on the mirror itself: no window, no server, no install — the model is
built in the tab. It is opened from the SCANNER tile in SAM's app library.

    app.js     the camera, the two-click area, the background, the look, the flow
    mesh.js    the carving: the outlines become one 3D shape (the visual hull)
    view.js    the WebGL viewer the model turns in
    scan.css   the styles

## The flow — exactly what Nadim asked for

1. **Two clicks make the area.** The glass is covered by a crosshair: the first click drops a
   dot and the rectangle follows the pointer; the second click sets it. Nothing else can place
   an area — no gesture, no automatic detection.
2. **One empty second, then the background.** The picked rectangle is read from the camera's
   own picture into a 128×128 canvas; eight looks a second apart are averaged into the
   background.
3. **"Put the object in the area and turn it slowly."** Every ~110 ms the area is looked at
   again and compared with the background: whatever differs (mean |ΔRGB| > 32, then a 3×3
   majority, the biggest blob, holes filled, a pixel of slack) **is the object**.
4. **Views are kept as it turns.** A look is kept when it is sharp, has turned since the last
   one and the object sits wholly inside the area — 260 ms apart, at most 36.
5. **A full turn ends it** (or `Finish scanning`, or 36 views). The outlines are carved into a
   model in the tab and it turns in front of you on the glass.

## The numbers

    BG_WAIT_MS 1000   BG_LOOKS 8   DIFF_ON 32   MIN_FILL 0.005   MAX_FILL 0.90
    LOOK_MS 110   REQ_MS 260   SHARP_MIN 65   NOVEL_MIN 0.035   RETURN_MAX 0.03
    MIN_FRAMES 8   TARGET_FRAMES 36   GX/GZ 64 voxels

## Where a click is in the picture

The video sits under the mirror's CSS transforms (the flip, the 90° turn of `#stage`), so a
spot on the glass is mapped into the camera's own picture by inverting those transforms
(`viewMatrix()`), measured rather than assumed: the middle of the video's rectangle must come
back as the middle of the frame, or `project()` is used instead, and failing that a plain
flipped rectangle.

The whole layer is fixed to the window (`position:fixed`), never to `#stage`, so the mirror's
turn does not move it.

## Nothing to install, nothing to start

COLMAP, the Python server and every piece of the old scanner are gone. Just serve the repo
(`serve.command`) and open `http://127.0.0.1:8000/index.html`.
