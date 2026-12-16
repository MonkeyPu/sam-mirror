#!/usr/bin/env python3
"""Shared store + record normalising for the SAM health pipeline.

    AFit Health -> Apple Health -> iPhone companion (health/ios) -> health/server.py
                 (or an Apple Health export.xml through import_apple_export.py)
                 -> health/data/health.json -> the mirror's #health card

Nothing here is invented. A record that is missing, non-numeric or impossible (a 0 kg
weigh-in) is rejected with a reason, never filled in. A type with no records simply does
not appear: "no data" and "not permitted" both look the same on purpose, because HealthKit
will not tell a reader which one it is.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data")
STORE_PATH = os.path.join(DATA_DIR, "health.json")
TOKEN_PATH = os.path.join(DATA_DIR, "token.txt")
API_VERSION = 1

_LOCK = threading.RLock()

# Apple's HKQuantityTypeIdentifier -> the short key the API and the mirror speak.
TYPES = {
    "HKQuantityTypeIdentifierBodyMass": "bodyMass",
    "HKQuantityTypeIdentifierBodyFatPercentage": "bodyFatPercentage",
    "HKQuantityTypeIdentifierLeanBodyMass": "leanBodyMass",
    "HKQuantityTypeIdentifierBodyMassIndex": "bodyMassIndex",
    "HKQuantityTypeIdentifierHeight": "height",
    "HKQuantityTypeIdentifierWaistCircumference": "waistCircumference",
    "HKQuantityTypeIdentifierBodyTemperature": "bodyTemperature",
    "HKQuantityTypeIdentifierHeartRate": "heartRate",
    "HKQuantityTypeIdentifierRestingHeartRate": "restingHeartRate",
    "HKQuantityTypeIdentifierStepCount": "stepCount",
    "HKQuantityTypeIdentifierVO2Max": "vo2Max",
}
# the same map keyed by our own short names, so the iPhone app may send either
ALIASES = {v: v for v in TYPES.values()}
ALIASES.update({k: v for k, v in TYPES.items()})

CANON_UNIT = {
    "bodyMass": "kg", "leanBodyMass": "kg", "bodyFatPercentage": "%",
    "bodyMassIndex": "count", "height": "cm", "waistCircumference": "cm",
    "bodyTemperature": "degC", "heartRate": "count/min",
    "restingHeartRate": "count/min", "stepCount": "count", "vo2Max": "mL/kg/min",
}
# a zero is a real measurement for these and a broken sample for the rest
ZERO_OK = {"stepCount"}

# (lowest plausible, highest plausible) in the canonical unit — a sample outside this is
# a broken write, not a person, and is rejected instead of stored
PLAUSIBLE = {
    "bodyMass": (5.0, 500.0), "leanBodyMass": (1.0, 400.0),
    "bodyFatPercentage": (2.0, 70.0), "bodyMassIndex": (5.0, 100.0),
    "height": (30.0, 260.0), "waistCircumference": (20.0, 250.0),
    "bodyTemperature": (25.0, 45.0), "heartRate": (20.0, 250.0),
    "restingHeartRate": (20.0, 250.0), "stepCount": (0.0, 200000.0),
    "vo2Max": (5.0, 100.0),
}


def _convert(kind, value, unit):
    """Return (value, unit) in the canonical unit, or (None, reason)."""
    u = (unit or "").strip().lower().replace(" ", "")
    if kind in ("bodyMass", "leanBodyMass"):
        if u in ("", "kg", "kgs", "kilogram", "kilograms"):
            return value, "kg"
        if u in ("lb", "lbs", "pound", "pounds"):
            return value * 0.45359237, "kg"
        if u in ("g", "gram", "grams"):
            return value / 1000.0, "kg"
        if u in ("st", "stone"):
            return value * 6.35029318, "kg"
        return None, "unknown mass unit %r" % (unit,)
    if kind == "bodyFatPercentage":
        if u in ("", "%", "percent", "pct"):
            # HealthKit hands out the fraction (0.21) in some paths and 21 in others;
            # a body-fat reading of 1 % or less does not exist, so this is unambiguous
            return (value * 100.0 if 0 < value <= 1.0 else value), "%"
        return None, "unknown percentage unit %r" % (unit,)
    if kind == "height":
        if u in ("", "cm"):
            return value, "cm"
        if u in ("m", "meter", "metre"):
            return value * 100.0, "cm"
        if u in ("in", "inch", "inches"):
            return value * 2.54, "cm"
        if u in ("ft", "foot", "feet"):
            return value * 30.48, "cm"
        return None, "unknown length unit %r" % (unit,)
    if kind == "waistCircumference":
        if u in ("", "cm"):
            return value, "cm"
        if u in ("m", "meter", "metre"):
            return value * 100.0, "cm"
        if u in ("in", "inch", "inches"):
            return value * 2.54, "cm"
        return None, "unknown length unit %r" % (unit,)
    if kind == "bodyTemperature":
        if u in ("", "degc", "c", "°c", "celsius"):
            return value, "degC"
        if u in ("degf", "f", "°f", "fahrenheit"):
            return (value - 32.0) * 5.0 / 9.0, "degC"
        return None, "unknown temperature unit %r" % (unit,)
    if kind in ("heartRate", "restingHeartRate"):
        return value, "count/min"
    if kind == "stepCount":
        return value, "count"
    if kind == "bodyMassIndex":
        return value, "count"
    if kind == "vo2Max":
        return value, CANON_UNIT["vo2Max"]
    return value, u or CANON_UNIT.get(kind, "")


def _iso(ts):
    """Anything date-ish -> an ISO 8601 string with an offset, or None."""
    if not ts:
        return None
    if isinstance(ts, (int, float)):
        return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds")
    s = str(ts).strip()
    if not s:
        return None
    s = s.replace(" ", "T", 1) if "T" not in s else s
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    # "+0100" -> "+01:00" so every parser (and the browser) reads the same instant
    if len(s) >= 5 and s[-5] in "+-" and s[-4:].isdigit():
        s = s[:-2] + ":" + s[-2:]
    try:
        datetime.fromisoformat(s)
    except ValueError:
        try:                                  # Health export: "2026-12-16 07:12:00 +0100"
            s = datetime.strptime(str(ts).strip(), "%Y-%m-%d %H:%M:%S %z").isoformat()
        except ValueError:
            return None
    return s


def normalise(raw, origin="unknown"):
    """One incoming record -> (record, None) or (None, reason)."""
    if not isinstance(raw, dict):
        return None, "not an object"
    kind = ALIASES.get(str(raw.get("type") or "").strip())
    if not kind:
        return None, "unsupported type %r" % (raw.get("type"),)

    v = raw.get("value")
    if isinstance(v, bool) or v is None:
        return None, "no value"
    unit = raw.get("unit")
    if isinstance(v, str) and v.strip().endswith("%"):   # Apple's export writes "21%"
        v = v.strip()[:-1]
        if not unit:
            unit = "%"
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None, "non-numeric value %r" % (v,)
    if math.isnan(v) or math.isinf(v):
        return None, "non-finite value"
    if v == 0 and kind not in ZERO_OK:
        return None, "zero value for %s" % kind

    v, unit = _convert(kind, v, unit)
    if v is None:
        return None, unit
    lo, hi = PLAUSIBLE.get(kind, (-math.inf, math.inf))
    if not (lo <= v <= hi):
        return None, "%s out of range (%.2f)" % (kind, v)

    start = _iso(raw.get("start"))
    if not start:
        return None, "no start timestamp"
    end = _iso(raw.get("end")) or start
    source = (str(raw.get("source") or "").strip() or "Apple Health")[:80]
    device = (str(raw.get("device") or "").strip() or None)
    if device:
        device = device[:120]

    uid = str(raw.get("uuid") or raw.get("id") or "").strip()
    if uid:
        rid = uid[:120]
    else:
        rid = hashlib.sha1(
            ("%s|%s|%s|%.3f" % (kind, start, source, v)).encode("utf-8")
        ).hexdigest()

    return {
        "id": rid,
        "type": kind,
        "value": round(v, 3),
        "unit": unit,
        "start": start,
        "end": end,
        "source": source,
        "device": device,
        "origin": origin,
        "received": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }, None


def _empty():
    return {"api": API_VERSION, "updated": None, "records": [], "syncs": []}


def load():
    """Read the store from disk, every time: the importer and the server can both write."""
    with _LOCK:
        try:
            with open(STORE_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            return _empty()
    if not isinstance(data, dict) or not isinstance(data.get("records"), list):
        return _empty()
    data.setdefault("api", API_VERSION)
    data.setdefault("syncs", [])
    data.setdefault("updated", None)
    return data


def save(data):
    with _LOCK:
        os.makedirs(DATA_DIR, exist_ok=True)
        data["updated"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        tmp = STORE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, STORE_PATH)
        try:
            os.chmod(STORE_PATH, 0o600)      # health data: owner only
        except OSError:
            pass


def add_records(raws, origin="ios"):
    """Merge a batch. Returns {"added", "duplicates", "rejected": [[reason, raw], ...]}."""
    if not isinstance(raws, list):
        return {"added": 0, "duplicates": 0, "rejected": [["batch is not a list", None]]}
    out = {"added": 0, "duplicates": 0, "rejected": []}
    with _LOCK:
        data = load()
        seen = {r.get("id") for r in data["records"] if isinstance(r, dict)}
        for raw in raws:
            rec, why = normalise(raw, origin)
            if rec is None:
                out["rejected"].append([why, raw])
                continue
            if rec["id"] in seen:
                out["duplicates"] += 1
                continue
            seen.add(rec["id"])
            data["records"].append(rec)
            out["added"] += 1
        if out["added"]:
            data["records"].sort(key=lambda r: (r.get("start") or "", r.get("type") or ""))
        data["syncs"].append({
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "origin": origin,
            "received": len(raws),
            "added": out["added"],
            "duplicates": out["duplicates"],
            "rejected": len(out["rejected"]),
        })
        data["syncs"] = data["syncs"][-50:]
        save(data)
    return out


def latest_by_type(records):
    latest = {}
    for r in records:
        kind = r.get("type")
        cur = latest.get(kind)
        if cur is None or (r.get("start") or "") > (cur.get("start") or ""):
            latest[kind] = r
    return latest


def summary(history=8):
    data = load()
    records = [r for r in data["records"] if isinstance(r, dict)]
    syncs = data.get("syncs") or []
    recent = sorted(records, key=lambda r: (r.get("start") or ""), reverse=True)[: max(0, int(history))]
    return {
        "ok": True,
        "api": API_VERSION,
        "now": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "count": len(records),
        "updated": data.get("updated"),
        "lastSync": (syncs[-1] if syncs else None),
        "latest": latest_by_type(records),
        "recent": recent,
        "types": sorted({r.get("type") for r in records if r.get("type")}),
    }


def history(kind=None, limit=200):
    data = load()
    records = [r for r in data["records"] if isinstance(r, dict)]
    if kind:
        kind = ALIASES.get(kind, kind)
        records = [r for r in records if r.get("type") == kind]
    records.sort(key=lambda r: (r.get("start") or ""), reverse=True)
    return records[: max(1, int(limit))]


def token(create=True):
    """The shared secret for the local API. 0600, never leaves the Mac except to the phone."""
    try:
        with open(TOKEN_PATH, "r", encoding="utf-8") as fh:
            t = fh.read().strip()
            if t:
                return t
    except OSError:
        pass
    if not create:
        return ""
    import secrets
    os.makedirs(DATA_DIR, exist_ok=True)
    t = secrets.token_urlsafe(24)
    with open(TOKEN_PATH, "w", encoding="utf-8") as fh:
        fh.write(t + "\n")
    try:
        os.chmod(TOKEN_PATH, 0o600)
    except OSError:
        pass
    return t
