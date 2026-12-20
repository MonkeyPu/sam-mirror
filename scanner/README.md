# SAM — Scanner

**v5.0 (2026-12-20) — the Scanner app is a placeholder 3D model viewer for now.** Opening the
SCANNER tile loads `model/iphone14.glb` (an Apple iPhone 14 Plus in yellow, every texture embedded
in the GLB) with three.js vendored in `../vendor/three/` (no CDN, no build step).
GRAPHICS ON = the model as authored — every texture and colour, lit by a studio environment;
GRAPHICS OFF = the shape alone, a blue shell under a cyan wireframe. A closed pinch spins the
model (horizontal travel turns it, vertical travel tilts it), a whole fist drags it around the
screen, and the round ✕ closes it. `scanner.js` is the layer, `scan.css` its styles.

The pages below describe the iPhone 13 TrueDepth pipeline, which is **paused** (T14–T20, Chest
note `SAM Scanner Paused`): `ios/` and `server.py` are still here and still work, the viewer
does not use them.

# SAM — Scanner (v4.0, iPhone 13 TrueDepth — paused)

The scanning head is Nadim's iPhone 13: its front TrueDepth camera measures real depth in
infra-red and streams it to SAM over the local Wi-Fi. Nothing here uses the mirror's webcam,
photogrammetry, COLMAP, or Face ID.

    ios/SAMScanner/      the companion iPhone app (Swift, AVFoundation)
    server.py            the Mac backend: static site + the /ws socket + Bonjour
    scanner.js           the Scanner layer inside SAM (status, live feeds, counters, controls)
    scan.css             its styles
    storage/             completed scans land here (mesh, texture, metadata, thumbnail — later stage)

## Files, and who talks to whom

    iPhone 13                Mac: scanner/server.py              browser (SAM)
    SAMScanner  ── ws ──▶  /ws?role=iphone  →  hub  →  /ws?role=sam  ──▶  scanner.js
    (depth + colour)        keeps the session counters       draws depth + colour, controls

* `serve.command` starts `scanner/server.py --port 8000` instead of `python3 -m http.server`.
  Static files are served to this Mac only (loopback); `/ws` is open to the LAN; the service
  `_samscan._tcp` is advertised with `dns-sd` so the iPhone finds the Mac by name.
* The backend relays frames byte-for-byte: it never decodes or re-encodes, so Python's speed
  never limits the frame rate.

## The wire format (iPhone → backend → mirror)

    "SAMS"                 4 bytes magic
    uint32                  header length, big-endian
    header JSON             UTF-8, one object:
                            t:"frame", seq, ts (CMTime seconds),
                            rgb:{w,h,n,enc:"jpeg"},
                            depth:{w,h,fmt:"f16",unit:"m",scale:1,accuracy,downscale:2},
                            intr:{fx,fy,cx,cy,w,h},
                            stats:{valid,near,far}, lens:{center,table}
    RGB                     JPEG, header.rgb.n bytes
    depth                   Float16 little-endian, w*h values, 0 = no depth

Intrinsics are already scaled to the depth map's own resolution, so a depth pixel `(u, v)` with
value `d` metres is the point `((u - cx) * d / fx, (v - cy) * d / fy, d)` in the camera frame.

## The iPhone app (Stage 1)

`AVCaptureSession` with `AVCaptureDevice.default(.builtInTrueDepthCamera, for: .video, position: .front)`,
an `AVCaptureVideoDataOutput` for colour and an `AVCaptureDepthDataOutput` (**filtering off** —
raw measurements) for depth, paired by an `AVCaptureDataOutputSynchronizer` so one colour frame
always carries its own depth map and one timestamp. Both outputs stay in the sensor's landscape
orientation and unmirrored, which is what keeps colour and depth pixel-aligned.
Depth is sent as 2×2-averaged Float16 (320×240 from a 640×480 map), colour as 480×360 JPEG,
at most 8 frames a second; a frame that cannot be sent is dropped, never queued.

ARKit is deliberately not used: the front TrueDepth camera is not part of ARKit's scene-depth
API, and world tracking has nothing to say about a phone pointed at an object on a desk.

### Building it

1. Install **Xcode** from the App Store (it is not on this Mac at the moment — only the
   command-line tools are, so nothing here can compile for iOS until it is installed).
2. `open scanner/ios/SAMScanner.xcodeproj`, select the SAMScanner scheme, pick the iPhone 13.
3. Signing & Capabilities → choose your Apple ID team (bundle id is `com.monkeypu.samscanner`;
   change it if the team wants its own).
4. Run. Allow camera and local-network access when asked.

The app shows the TrueDepth picture, the depth resolution it got, the frame rate it is sending
and the number of valid depth pixels — that is the Stage 1 proof that real depth is flowing.
If Bonjour cannot find the Mac, type `192.168.0.106:8000` (or whatever `server.py` prints) into
the field at the bottom and press Connect.

## What is real, and what is not there yet

Real, now: TrueDepth depth maps and colour frames arrive from the iPhone, the depth map is
rendered live inside SAM, and every counter on the glass is measured from the frames.

Not there yet, and not faked: point clouds, tracking, reconstruction, the mesh and the 3D
viewer, automatic completion, and saved scans. Stage 1 has no progress bar because there is
nothing yet to measure progress against.

## Stage plan

1. **TrueDepth access** — this build: the iPhone app captures depth and streams it.
2. **Backend + link** — done in this build too, in the same pass.
3. **Depth on the glass** — done: live depth map, colour feed, honest counters.
4. **Point clouds** — depth → 3D points with the intrinsics, colour attached.
5. **Multi-frame reconstruction** — ICP between clouds, object pose, TSDF fusion.
6. **Textured mesh + Three.js viewer.**
7. **Automatic completion, storage, polish.**
