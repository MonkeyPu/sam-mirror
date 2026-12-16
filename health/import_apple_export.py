#!/usr/bin/env python3
"""Which measurements does AFit Health actually write to Apple Health?

Point this at the file from Health -> profile picture -> Export All Health Data
(an export.zip, or the export.xml inside it):

    python3 health/import_apple_export.py ~/Downloads/export.zip            # report only
    python3 health/import_apple_export.py ~/Downloads/export.zip --apply    # also store them

The report is the investigation step: it lists every measurement type with, for each one,
how many samples came from each source app — so the answer to "is AFit syncing body fat at
all, or only weight" comes straight out of the data instead of being assumed. --apply then
backfills the mirror's store so the card has real history before any iPhone app exists.
"""
from __future__ import annotations

import argparse
import os
import sys
import zipfile
from collections import Counter, defaultdict
from xml.etree import ElementTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store  # noqa: E402

PRIORITY = ["bodyMass", "bodyFatPercentage", "leanBodyMass", "bodyMassIndex"]
PRETTY = {
    "bodyMass": "Body Mass (weight)",
    "bodyFatPercentage": "Body Fat Percentage",
    "leanBodyMass": "Lean Body Mass",
    "bodyMassIndex": "Body Mass Index",
    "height": "Height",
    "waistCircumference": "Waist Circumference",
    "bodyTemperature": "Body Temperature",
    "heartRate": "Heart Rate",
    "restingHeartRate": "Resting Heart Rate",
    "stepCount": "Step Count",
    "vo2Max": "VO2 Max",
}


def open_xml(path):
    if path.lower().endswith(".zip"):
        zf = zipfile.ZipFile(path)
        names = [n for n in zf.namelist() if n.lower().endswith("export.xml")]
        if not names:
            raise SystemExit("no export.xml inside %s" % path)
        return zf.open(names[0])
    return open(path, "rb")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path", help="Apple Health export.zip or export.xml")
    ap.add_argument("--apply", action="store_true", help="store the mapped records in health/data")
    ap.add_argument("--source", action="append", default=None,
                    help="only this source app (repeatable), e.g. --source 'AFit Health'")
    ap.add_argument("--min-date", default=None, help="ISO date; ignore older records")
    args = ap.parse_args()

    counts = defaultdict(Counter)      # our type -> source -> n
    raw_types = Counter()              # every HK type seen, whatever it is
    taken = []                         # the records we would store
    rejected = Counter()
    known = []
    afit_like = Counter()

    with open_xml(args.path) as fh:
        for _, elem in ElementTree.iterparse(fh, events=("end",)):
            if elem.tag != "Record":
                continue
            hkt = elem.get("type") or ""
            raw_types[hkt] += 1
            kind = store.TYPES.get(hkt)
            if not kind:
                elem.clear()
                continue
            source = (elem.get("sourceName") or "Apple Health").strip()
            counts[kind][source] += 1
            if "afit" in source.lower():
                afit_like[kind] += 1
            want = True
            if args.source:
                want = source in args.source
            if want and args.min_date:
                want = (elem.get("startDate") or "") >= args.min_date
            if want:
                raw = {
                    "type": kind,
                    "value": elem.get("value"),
                    "unit": elem.get("unit"),
                    "start": elem.get("startDate"),
                    "end": elem.get("endDate"),
                    "source": source,
                    "device": elem.get("device"),
                    "uuid": elem.get("uuid"),
                }
                rec, why = store.normalise(raw, "import")
                if rec:
                    taken.append(rec)
                else:
                    rejected[why.split(" (")[0]] += 1
            elem.clear()

    print("\n=== Apple Health export: %s" % args.path)
    print("=== %d records in the file, %d mapped types\n" % (sum(raw_types.values()), len(counts)))

    print("AFit sources in this export:")
    afit_names = sorted({s for c in counts.values() for s in c if "afit" in s.lower()})
    if afit_names:
        for n in afit_names:
            print("  - %s" % n)
    else:
        print("  - none. No source name in this export contains 'afit'.")
    print()

    order = PRIORITY + [k for k in counts if k not in PRIORITY]
    for kind in order:
        if kind not in counts:
            print("%-24s  NOT PRESENT in Apple Health" % PRETTY.get(kind, kind))
            continue
        total = sum(counts[kind].values())
        print("%-24s  %d samples" % (PRETTY.get(kind, kind), total))
        for src, n in sorted(counts[kind].items(), key=lambda kv: -kv[1])[:6]:
            flag = "  <- AFit" if "afit" in src.lower() else ""
            print("      %-28s %6d%s" % (src[:28], n, flag))
    print()

    if afit_like:
        print("AFit writes: " + ", ".join(
            "%s (%d)" % (PRETTY.get(k, k), n) for k, n in sorted(afit_like.items())))
    else:
        print("AFit writes nothing recognisable to Apple Health in this export "
              "(or its records are under a different source name).")
    print()

    print("%d records mapped and valid" % len(taken))
    if rejected:
        print("rejected: " + ", ".join("%s x%d" % (k, v) for k, v in rejected.most_common(6)))

    if args.apply:
        res = store.add_records(taken, origin="import")
        print("\nstored in %s: +%d new, %d already there, %d rejected"
              % (store.STORE_PATH, res["added"], res["duplicates"], len(res["rejected"])))
        s = store.summary(4)
        for kind, rec in sorted(s["latest"].items()):
            print("  latest %-18s %8.2f %-4s  %s  (%s)"
                  % (kind, rec["value"], rec["unit"], rec["start"][:16], rec["source"]))
    else:
        print("\nreport only — add --apply to store these in health/data/health.json")


if __name__ == "__main__":
    main()
