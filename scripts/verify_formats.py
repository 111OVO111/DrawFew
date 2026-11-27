"""Round-trip DrawFew's writers through pyembroidery's readers.

Usage: python scripts/verify_formats.py
Prints one JSON line per format and a PASS/FAIL verdict against expected.json.
"""

import json
import os
import sys

PY_LIB = os.path.join(
    os.path.expanduser("~"),
    ".workbuddy-ai",
    "binaries",
    "python",
    "versions",
    "3.13.12",
    "Lib",
    "site-packages",
)
if os.path.isdir(PY_LIB):
    sys.path.insert(0, PY_LIB)

import pyembroidery  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLES = os.path.join(HERE, "tmp", "samples")

STITCH = 0
COLOR_CHANGE = 5
NEEDLE_SET = 9
TRIM = 2

# Formats that carry a thread table of their own.
THREADED = {"jef", "pec", "pes", "xxx", "vp3"}

ALL_FORMATS = ["dst", "jef", "dsb", "pec", "pes", "exp", "vp3", "xxx"]


def cmd(stitch):
    """Command lives in the low byte; DSB packs the needle number above it."""
    return stitch[2] & 0xFF


def summarise(pattern):
    stitches = pattern.stitches
    xs = [s[0] for s in stitches] or [0]
    ys = [s[1] for s in stitches] or [0]
    return {
        "stitches": len(stitches),
        "stitch_only": sum(1 for s in stitches if cmd(s) == STITCH),
        "thread_events": sum(1 for s in stitches if cmd(s) in (COLOR_CHANGE, NEEDLE_SET)),
        "trims": sum(1 for s in stitches if cmd(s) == TRIM),
        "threads": len(pattern.threadlist),
        "bounds": [min(xs), min(ys), max(xs), max(ys)],
        "last": stitches[-1][:2] if stitches else None,
    }


def check(name, fmt, pattern, expected):
    info = summarise(pattern)
    problems = []

    if name == "sample":
        if info["stitch_only"] != expected["stitchOnly"]:
            problems.append(f"stitch count {info['stitch_only']} != {expected['stitchOnly']}")
        if info["thread_events"] != expected["colorChanges"]:
            problems.append(f"thread events {info['thread_events']} != {expected['colorChanges']}")

    want = [expected["minX"], expected["minY"], expected["maxX"], expected["maxY"]]
    if fmt == "dst":
        # pyembroidery's DST reader runs Y opposite to its PES/JEF readers (and to
        # Wilcom's own DST writer, whose bytes ours match byte for byte), so the Y
        # extent is compared with the sign flipped.
        want = [expected["minX"], -expected["maxY"], expected["maxX"], -expected["minY"]]
    for axis, got, exp in zip("xyxy", info["bounds"], want):
        if abs(got - exp) > 1:
            problems.append(f"bounds {got} != {exp}")

    return info, problems


def check_panels():
    """Each hooping must stay inside its window and carry its own threads."""
    path = os.path.join(SAMPLES, "panels.json")
    if not os.path.exists(path):
        return False
    with open(path, "r", encoding="utf-8") as f:
        spec = json.load(f)

    ok = True
    print(f"== hoop split ({spec['columns']} x {spec['rows']}) ==")
    for panel in spec["panels"]:
        file = panel["file"]
        pattern = pyembroidery.read(os.path.join(SAMPLES, file))
        if pattern is None:
            print(f"  {file}: READER RETURNED NONE")
            ok = False
            continue
        info = summarise(pattern)
        # Window comes back in mm; pyembroidery reports 0.1 mm units.
        x0, y0, x1, y1 = [value * 10 for value in panel["window"]]
        # Registration cross sits 3 mm outside the seam at most, so allow 5 mm.
        slack = 50
        problems = []
        if info["bounds"][0] < x0 - slack or info["bounds"][2] > x1 + slack:
            problems.append(f"x outside window {info['bounds']} vs {x0}..{x1}")
        if info["bounds"][1] < y0 - slack or info["bounds"][3] > y1 + slack:
            problems.append(f"y outside window {info['bounds']} vs {y0}..{y1}")
        if info["trims"] < 1:
            problems.append("no trim from the registration cross")
        if info["threads"] > spec["totalThreads"]:
            problems.append(f"threads {info['threads']} exceeds design threads {spec['totalThreads']}")
        status = "ok" if not problems else "FAIL"
        if problems:
            ok = False
        print(
            f"  {file}: {status}  stitches={info['stitch_only']} trims={info['trims']}"
            f" threads={info['threads']} bounds={info['bounds']}"
        )
        for problem in problems:
            print(f"      - {problem}")
    return ok


def main():
    with open(os.path.join(SAMPLES, "expected.json"), "r", encoding="utf-8") as f:
        expected = json.load(f)

    ok = True
    for design in ("sample", "farjump"):
        print(f"== {design} ==")
        for fmt in ALL_FORMATS:
            path = os.path.join(SAMPLES, f"{design}.{fmt}")
            if not os.path.exists(path):
                continue
            pattern = pyembroidery.read(path)
            if pattern is None:
                print(f"  {fmt}: READER RETURNED NONE")
                ok = False
                continue

            info, problems = check(design, fmt, pattern, expected[design])
            if fmt in THREADED and info["threads"] != expected[design]["threads"]:
                problems.append(f"threads {info['threads']} != {expected[design]['threads']}")

            last = info["last"]
            if last and design == "sample":
                if abs(last[0] - expected[design]["lastX"]) > 1:
                    problems.append(f"lastX {last[0]} != {expected[design]['lastX']}")
                want_y = expected[design]["lastY"] * (-1 if fmt == "dst" else 1)
                if abs(last[1] - want_y) > 1:
                    problems.append(f"lastY {last[1]} != {want_y}")

            status = "ok" if not problems else "FAIL"
            if problems:
                ok = False
            print(
                f"  {fmt}: {status}  stitches={info['stitch_only']} events={info['thread_events']}"
                f" threads={info['threads']} bounds={info['bounds']}"
            )
            for problem in problems:
                print(f"      - {problem}")

    ok = check_panels() and ok
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1

if __name__ == "__main__":
    raise SystemExit(main())
