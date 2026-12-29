# SPDX-License-Identifier: GPL-3.0-or-later
"""One command for the whole P26 review: Blender (review_eevee.py, one process per set group) then the sheets
(review_sheets.py). System Python 3.11 + Pillow.

  python -B REPO/scripts/game/car/tools/review/run_review.py --build <FULL build dir> --out <ABSOLUTE dir>
         [--atlas auto|none|<png>] [--sets views,marks,ads,aero,rivals,masks,phone,thumbs,navy,pack] [--label "..."]
         [--blender "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe"] [--samples 64]

Each set runs in its own Blender process (a crash costs one set, and the index files stay per set); logs go to
<out>/logs/<set>.log. Wall time on the wave-2 laptop (EEVEE, 64 spp): views ~2.5 min, marks ~2, ads ~6, aero ~4,
rivals ~5, masks ~6, phone ~9, thumbs ~2.5, navy ~1.5.
"""
import argparse
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
BL = r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
SETS = ("views", "marks", "ads", "aero", "rivals", "masks", "phone", "thumbs", "navy", "pack")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--atlas", default="auto")
    ap.add_argument("--sets", default=",".join(SETS))
    ap.add_argument("--label", default="")
    ap.add_argument("--blender", default=BL)
    ap.add_argument("--samples", type=int, default=64)
    ap.add_argument("--palettes", default=None)
    ap.add_argument("--ao", default="on", choices=["on", "off"], help="off: ignore the baked AO (diagnostics)")
    a = ap.parse_args()
    out, build = Path(a.out), Path(a.build).resolve()
    if not out.is_absolute():
        raise SystemExit(f"--out must be absolute (got {a.out!r})")
    if not (build / "blockout.blend").exists():
        raise SystemExit(f"{build} has no blockout.blend (a FULL build folder is needed)")
    (out / "logs").mkdir(parents=True, exist_ok=True)
    fails = []
    for s in [x for x in a.sets.split(",") if x]:
        if s not in SETS:
            raise SystemExit(f"unknown set {s!r}")
        cmd = [a.blender, "-b", str(build / "blockout.blend"), "--factory-startup", "--python",
               str(HERE / "review_eevee.py"), "--", "--build", str(build), "--out", str(out), "--atlas", a.atlas,
               "--sets", s, "--samples", str(a.samples), "--ao", a.ao]
        if a.palettes:
            cmd += ["--palettes", a.palettes]
        t = time.perf_counter()
        with open(out / "logs" / f"{s}.log", "w", encoding="utf-8", errors="replace") as log:
            rc = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT).returncode
        dt = time.perf_counter() - t
        print(f"SET {s}: exit {rc} in {dt:.0f} s", flush=True)
        if rc:
            fails.append(s)
    cmd = [sys.executable, "-B", str(HERE / "review_sheets.py"), str(out)] + (["--label", a.label] if a.label else [])
    rc = subprocess.run(cmd).returncode
    if rc:
        fails.append("sheets")
    print("FAILED: " + ", ".join(fails) if fails else "REVIEW OK", flush=True)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
