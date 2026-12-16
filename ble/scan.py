#!/usr/bin/env python3
"""Scan for nearby Bluetooth LE devices and flag smart-scale candidates.

Usage:
    python3 ble/scan.py [--duration 12] [--all]

Prints every advertiser seen (name, address, RSSI, advertised service UUIDs)
and, at the end, the ones whose name looks like a scale so the AFit can be
identified. Read-only: it never connects to anything.
"""
import argparse
import asyncio
import sys

from bleak import BleakScanner

SCALE_WORDS = ("afit", "scale", "weight", "health", "body", "fit", "smart", "ble")

# The scale Nadim's phone app shows as "SWAN" (AFit) — its name is not scale-like, so it is
# matched by name too. The MAC only helps on hosts that expose one (Linux/Android); macOS
# CoreBluetooth hands bleak a per-Mac UUID instead, so there the name is the way in.
TARGET = {"address": "B4:C1:01:B9:D5:E0", "name": "SWAN"}


def looks_like_scale(name: str, address: str = "") -> bool:
    if address.upper() == TARGET["address"]:
        return True
    if (name or "").strip().lower() == TARGET["name"].lower():
        return True
    n = (name or "").lower()
    return any(w in n for w in SCALE_WORDS)


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--duration", type=float, default=12.0, help="seconds to scan")
    ap.add_argument("--all", action="store_true", help="also show unnamed advertisers")
    args = ap.parse_args()

    seen: dict[str, dict] = {}

    def on_detect(device, adv) -> None:
        name = adv.local_name or device.name or ""
        entry = seen.setdefault(device.address, {
            "name": name or "(unnamed)",
            "address": device.address,
            "rssi": adv.rssi,
            "services": [],
            "manufacturer": {},
        })
        if name:
            entry["name"] = name
        entry["rssi"] = adv.rssi
        for u in adv.service_uuids or []:
            if u not in entry["services"]:
                entry["services"].append(u)
        for k, v in (adv.manufacturer_data or {}).items():
            entry["manufacturer"][k] = v.hex()

    print(f"Scanning BLE for {args.duration:g} s ...", flush=True)
    async with BleakScanner(detection_callback=on_detect):
        await asyncio.sleep(args.duration)

    rows = sorted(seen.values(), key=lambda d: -d["rssi"])
    print(f"\n{len(rows)} advertiser(s) seen\n")
    print(f"{'RSSI':>5}  {'NAME':<26} {'ADDRESS':<40} SERVICES")
    for d in rows:
        if not args.all and d["name"] == "(unnamed)" and not d["services"]:
            continue
        svcs = ", ".join(d["services"]) or "-"
        print(f"{d['rssi']:>5}  {d['name'][:26]:<26} {d['address']:<40} {svcs}")
        if d["manufacturer"]:
            for cid, hexval in d["manufacturer"].items():
                print(f"{'':>7}  mfr 0x{cid:04X}: {hexval}")

    cands = [d for d in rows if looks_like_scale(d["name"], d["address"])]
    print("\nScale candidates:", ", ".join(f"{c['name']} ({c['address']}, {c['rssi']} dBm)" for c in cands) or "none")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(130)
