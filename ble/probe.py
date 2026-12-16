#!/usr/bin/env python3
"""Connect to the SWAN scale, dump its advertisement + GATT tree, listen for notifications.

Usage:
    python3 ble/probe.py [--name SWAN] [--address ...] [--wait 90] [--listen 60]

The phone app calls the scale "SWAN" (AFit) at MAC B4:C1:01:B9:D5:E0, but macOS
CoreBluetooth hands bleak a per-Mac UUID instead of the MAC, so the device is found by
name. `--wait` is how long to scan for it (step on the scale to wake it); `--listen` is
how long to stay subscribed after connecting.

Read-only apart from subscribing: it never writes to a characteristic. Every notification
is printed and appended to ble/capture-<timestamp>.log, one line per packet.
"""
import argparse
import asyncio
import pathlib
import sys
import time

from bleak import BleakClient, BleakScanner

TARGET_NAME = "SWAN"
TARGET_ADDR = "B4:C1:01:B9:D5:E0"


async def find_scale(name: str, address: str, wait: float):
    """Scan until the scale advertises (or --wait runs out). Returns (device, adv)."""
    hit: dict = {}

    def on_detect(device, adv) -> None:
        n = (adv.local_name or device.name or "").strip()
        if (name and n.lower() == name.lower()) or (address and device.address.upper() == address.upper()):
            hit["device"], hit["adv"] = device, adv

    print(f"scanning for {name!r} for up to {wait:g} s — step on the scale now", flush=True)
    async with BleakScanner(detection_callback=on_detect):
        t0 = time.monotonic()
        while time.monotonic() - t0 < wait and "device" not in hit:
            await asyncio.sleep(0.25)
    return hit.get("device"), hit.get("adv")


def describe_adv(adv) -> None:
    if adv is None:
        print("  (no advertisement data)", flush=True)
        return
    print(f"  rssi {adv.rssi} dBm   connectable {getattr(adv, 'connectable', '?')}", flush=True)
    print(f"  local name: {adv.local_name!r}", flush=True)
    print(f"  service uuids: {[str(u) for u in (adv.service_uuids or [])] or '-'}", flush=True)
    for cid, val in (adv.manufacturer_data or {}).items():
        print(f"  manufacturer data 0x{cid:04X}: {val.hex()}", flush=True)
    for uid, val in (adv.service_data or {}).items():
        print(f"  service data {uid}: {val.hex()}", flush=True)
    print(f"  tx power: {getattr(adv, 'tx_power', None)}", flush=True)


async def dump_gatt(client: BleakClient) -> int:
    """Print every service / characteristic / descriptor, read the readable ones."""
    subs = 0
    for svc in client.services:
        print(f"\nservice {svc.uuid}  {svc.description}", flush=True)
        for ch in svc.characteristics:
            props = ",".join(ch.properties)
            print(f"  char {ch.uuid}  [{props}]  {ch.description}", flush=True)
            for d in getattr(ch, "descriptors", []) or []:
                print(f"    desc {d.uuid}  {d.description}", flush=True)
            if "read" in ch.properties:
                try:
                    val = await client.read_gatt_char(ch)
                    print(f"    read -> {val.hex()}", flush=True)
                except Exception as e:  # noqa: BLE001
                    print(f"    read failed: {e}", flush=True)
            if "notify" in ch.properties or "indicate" in ch.properties:
                subs += 1
    return subs


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default=TARGET_NAME, help="advertised name of the scale")
    ap.add_argument("--address", default=TARGET_ADDR, help="BLE address/UUID (matched only if the host exposes it)")
    ap.add_argument("--wait", type=float, default=90.0, help="seconds to scan for the scale")
    ap.add_argument("--listen", type=float, default=60.0, help="seconds to listen for notifications")
    args = ap.parse_args()

    device, adv = await find_scale(args.name, args.address, args.wait)
    if device is None:
        print(f"\n{args.name!r} did not advertise within {args.wait:g} s — it was probably asleep", file=sys.stderr)
        return 1

    print(f"\nfound {device.name or '?'} at {device.address}", flush=True)
    describe_adv(adv)

    log_path = pathlib.Path(__file__).with_name(time.strftime("capture-%Y%m%d-%H%M%S.log"))
    log = log_path.open("a", buffering=1)
    log.write(f"# {time.strftime('%Y-%m-%d %H:%M:%S')} {device.name} {device.address}\n")
    t0 = time.monotonic()

    def on_notify(char, data: bytearray) -> None:
        ms = int((time.monotonic() - t0) * 1000)
        line = f"{ms:>7} ms  NOTIFY {char.uuid}  {len(data):>2} B  {data.hex()}"
        print("  " + line, flush=True)
        log.write(line + "\n")

    try:
        async with BleakClient(device, timeout=25.0) as client:
            print(f"\nconnected (mtu {getattr(client, 'mtu_size', '?')})", flush=True)
            subs = await dump_gatt(client)
            n = 0
            for svc in client.services:
                for ch in svc.characteristics:
                    if "notify" in ch.properties or "indicate" in ch.properties:
                        try:
                            await client.start_notify(ch, on_notify)
                            n += 1
                        except Exception as e:  # noqa: BLE001
                            print(f"  notify {ch.uuid} failed: {e}", flush=True)
            print(f"\nsubscribed to {n}/{subs} characteristic(s), listening {args.listen:g} s — weigh in now", flush=True)
            t1 = time.monotonic()
            while time.monotonic() - t1 < args.listen:
                if not client.is_connected:
                    print(f"\n  scale disconnected after {int(time.monotonic() - t1)} s", flush=True)
                    break
                await asyncio.sleep(0.2)
            print(f"\ndone — capture in {log_path.name}", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"\ncould not connect to {device.address}: {e}", file=sys.stderr)
        log.close()
        return 1
    log.close()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(130)
