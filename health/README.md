# SAM health — Apple Health instead of BLE

    AFit Health → Apple Health → iPhone companion (health/ios) → this Mac (health/server.py)
                 ↑ or an Apple Health export file (health/import_apple_export.py)
                 → health/data/health.json → the mirror's #health card (index.html)

The BLE probe route is on hold: the scale never advertised while it was awake long enough to
be caught. Everything here works without talking to the scale at all.

## 1. Which measurements does AFit actually write? (no phone needed)

Health app → profile picture → **Export All Health Data** → AirDrop the `export.zip` to the Mac, then

    python3 health/import_apple_export.py ~/Downloads/export.zip

It prints every measurement type with a per-source sample count, so the answer to "is AFit
writing body fat at all, or only weight" comes out of the data. Add `--apply` to backfill the
Mac's store from the export (works today, before any iPhone app exists):

    python3 health/import_apple_export.py ~/Downloads/export.zip --apply
    python3 health/import_apple_export.py ~/Downloads/export.zip --apply --source "AFit Health"

## 2. The Mac API

    ./health/health.command          # or: python3 health/server.py   → http://<this mac>:8787

It prints the LAN URL and the token (`health/data/token.txt`, mode 600). Keep the Terminal
open while you use the phone.

| | |
|---|---|
| `GET /health/ping` | no auth, no health data |
| `POST /health/sync` | `Authorization: Bearer <token>` — `{"device": "...", "records": [...]}` |
| `GET /health/summary?history=8` | latest per type + recent records — open on the Mac itself, token needed from anywhere else |
| `GET /health/records?type=bodyMass&limit=200` | full history |

- Duplicates are dropped by HealthKit sample UUID (and by type+time+source+value for
  records that arrive without one), so a re-send costs nothing.
- "No data" and "not permitted" are both simply no record: nothing is ever filled in. Values
  that cannot be a person (0 kg, body fat 300 %) are rejected with a reason and reported back.
- Writes need the token over the LAN; the store file and token file are 0600. Nothing leaves
  the Mac, and health records are never written to the log.
- The mirror card reads `127.0.0.1:8787` and stays hidden until the store has a measurement.

## 3. The iPhone companion (`health/ios/AFitBridge`)

Straight Swift + SwiftUI + HealthKit. It requests read access, reads the four priority types
(body mass, body fat %, lean body mass, BMI) plus height, waist, temperature, heart rate,
resting heart rate, steps and VO2 max, keeps the newest sample of each and everything newer
than the last sync, and POSTs it to the Mac. It syncs on becoming active and on a button; iOS
does not promise background time, so nothing is assumed to happen while it is closed.

**It cannot be built on this Mac yet: Xcode is not installed** (only the Command Line Tools,
so there is no iOS SDK and no device build). Once Xcode is in /Applications:

    cd health/ios
    xcodegen generate          # or make an iOS App target by hand and add these 5 files
    open AFitBridge.xcodeproj

Then, in Xcode: set your team under Signing & Capabilities, check the HealthKit capability is
there (the entitlements file has it), pick your iPhone, Run. On the phone: type the Mac's IP
(`ipconfig getifaddr en0`), port 8787, and paste the token; allow Apple Health access; Sync now.
A free Apple ID works; the provisioning profile expires after 7 days.

A real phone build also needs `NSHealthShareUsageDescription` (in `Info.plist`), the
`com.apple.developer.healthkit` entitlement (in `AFitBridge.entitlements`) and local-network
ATS permission — all three are already in the files.
