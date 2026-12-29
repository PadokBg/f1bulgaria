"""Design-source checks (plain Python 3.11+, no Blender, no numpy):

    python -B scripts/game/car/tests/test_design.py [--expect-design-sha256 <hex>] [--expect-regs-sha256 <hex>]

- make_design.py composes the per-group section modules into one design: every KEY_ORDER key has exactly one owner,
  the JSON keys come out in KEY_ORDER, rendering is deterministic, --eol only changes line endings, variants never
  touch the base design, and each group module owns exactly the sections p26/selection.py GROUPS says it does.
- regs_layout.py regenerates the committed regs_2026_envelopes.json exactly (compared with CRLF folded to LF, so a
  checkout's line endings cannot fail it).
- Public-repo guards: no FIA regulation text file under scripts/game/car, clause summaries stay short (our own words,
  never pasted regulation text), every file that imports bpy carries the GPL SPDX header, no __pycache__ is left.
The --expect-* options pin the LF sha256 of the regenerated files (a proof run, e.g. the wave-1 prep). Exit 1 on any
failure; nothing is written.
"""
import argparse
import ast
import copy
import hashlib
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo

CAR = Path(__file__).resolve().parents[1]
DESIGN_DIR = CAR / "design"
sys.path.insert(0, str(DESIGN_DIR))
sys.path.insert(0, str(CAR / "p26"))

import make_design as MD  # noqa: E402
import regs_clauses as RC  # noqa: E402
import regs_layout as RL  # noqa: E402
import selection as SEL  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--expect-design-sha256", default=None)
    ap.add_argument("--expect-regs-sha256", default=None)
    a = ap.parse_args()

    # ---------------------------------------------------------------- composition
    owners = MD.owners()
    check("every KEY_ORDER section has exactly one owner module", sorted(owners) == sorted(MD.KEY_ORDER),
          f"{len(owners)} sections")
    design = MD.compose()
    check("composed design keys come out in KEY_ORDER", list(design) == list(MD.KEY_ORDER))
    lf = MD.render(design, "lf")
    check("rendering is deterministic (two compositions, same bytes)", lf == MD.render(MD.compose(), "lf"))
    crlf = MD.render(design, "crlf")
    check("--eol crlf changes line endings only", crlf.replace(b"\r\n", b"\n") == lf and b"\r" not in lf)
    check("the design JSON parses back to the composed dict", json.loads(lf.decode("utf-8")) == design)
    snapshot = {m.__name__: copy.deepcopy(m.S) for m in MD.GROUPS}
    for name in MD.variants():
        v = MD.compose(name)
        check(f"variant {name} is marked and keeps the same sections",
              v.get("variant", {}).get("name") == name and set(v) == set(MD.KEY_ORDER) | {"variant"})
    check("variants never mutate the section modules", all(snapshot[m.__name__] == m.S for m in MD.GROUPS))
    check("the base design carries no variant marker", "variant" not in MD.compose())
    fia = MD.compose("halo_fia853")
    base_pillar, var_pillar = design["halo"]["pillar"]["to"], fia["halo"]["pillar"]["to"]
    drops = [round(b[2] - v[2], 1) for b, v in zip(design["halo"]["hoop_centreline"], fia["halo"]["hoop_centreline"])]
    check("halo_fia853 drops the hoop 26 mm up to X 1155 and blends to 0 at the rear mount",
          drops[:3] == [26.0, 26.0, 26.0] and drops[-1] == 0.0 and round(base_pillar[2] - var_pillar[2], 1) == 26.0,
          f"drops {drops}")
    for group, spec in SEL.GROUPS.items():
        mod = next(m for m in MD.GROUPS if m.__name__ == group)
        check(f"{group}.py owns exactly the sections selection.GROUPS lists", sorted(mod.S) == sorted(spec["design"]),
              f"{sorted(mod.S)}")
    common = next(m for m in MD.GROUPS if m.__name__ == "common")
    grouped = {k for g in SEL.GROUPS.values() for k in g["design"]}
    check("common.py owns every section no group owns", set(common.S) == set(MD.KEY_ORDER) - grouped)
    if a.expect_design_sha256:
        got = hashlib.sha256(lf).hexdigest()
        check("design sha256 (LF) matches the pinned value", got == a.expect_design_sha256, got)

    # ---------------------------------------------------------------- regulations
    committed = (DESIGN_DIR / "regs_2026_envelopes.json").read_bytes().replace(b"\r\n", b"\n")
    regs = RL.render("lf")
    check("regs_layout.py regenerates the committed regs_2026_envelopes.json", regs == committed,
          f"{len(regs)} vs {len(committed)} bytes")
    check("the envelopes carry the clause registry", json.loads(regs)["clauses"] == RC.registry())
    if a.expect_regs_sha256:
        got = hashlib.sha256(regs).hexdigest()
        check("regs sha256 (LF) matches the pinned value", got == a.expect_regs_sha256, got)

    # ---------------------------------------------------------------- public-repo guards
    long_rows = [cid for cid, _line, text, _st, note, _lim in RC.CLAUSES if len(text) > 160 or len(note) > 160]
    check("clause summaries and notes are short (<= 160 chars: our summaries, not regulation text)", not long_rows,
          f"{long_rows}")
    reg_text = [str(p.relative_to(CAR)) for p in CAR.rglob("*") if p.is_file() and p.suffix.lower() in (".txt", ".pdf")
                and ("c20" in p.name.lower() or "regulation" in p.name.lower())]
    check("no FIA regulation text file under scripts/game/car", not reg_text, f"{reg_text}")
    no_spdx = []
    for path in sorted(CAR.rglob("*.py")):
        src = path.read_text(encoding="utf-8")
        tree = ast.parse(src)
        imports_bpy = any(isinstance(n, ast.Import) and any(al.name.split(".")[0] == "bpy" for al in n.names)
                          or isinstance(n, ast.ImportFrom) and (n.module or "").split(".")[0] == "bpy"
                          for n in ast.walk(tree))
        if imports_bpy and not src.startswith("# SPDX-License-Identifier: GPL-3.0-or-later"):
            no_spdx.append(str(path.relative_to(CAR)))
    check("every file importing bpy starts with the GPL-3.0-or-later SPDX line", not no_spdx, f"{no_spdx}")
    # gate fix r3 (originality r3, major): no design value may cite the legacy public/game-models model as its source -
    # it is only a comparison baseline inside the POV harness (pov/). Its file name must not appear under design/, p26/,
    # tests/ (this file names it only through the joined literal below) or build_car.py
    legacy = "car" + ".glb"
    cites = [str(p.relative_to(CAR)) for p in sorted(list((CAR / "design").rglob("*")) + list((CAR / "p26").rglob("*"))
                                                     + list((CAR / "tests").rglob("*")) + [CAR / "build_car.py"])
             if p.is_file() and p.suffix in (".py", ".json", ".mjs", ".js") and legacy in p.read_text(encoding="utf-8")]
    check("no design value cites the legacy model: its name appears only under pov/ (the comparison baseline)", not cites,
          f"{cites}")
    # W2 gate fix r1 (originality r1, minor): pov/ is no longer exempt as a whole - every line there (and in tests/*.mjs)
    # that names the legacy model must say it is the baseline / calibration / legacy path (the wave-4 deletion list)
    allow = ("baseline", "calibration", "legacy", "carglb")
    loose = []
    for p in sorted(list((CAR / "pov").rglob("*")) + list((CAR / "tests").glob("*.mjs"))):
        if p.is_file() and p.suffix in (".mjs", ".js", ".html"):
            for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
                if legacy in line and not any(w in line.lower() for w in allow):
                    loose.append(f"{p.relative_to(CAR)}:{n}")
    check("pov/: every line naming the legacy model marks it as the baseline / calibration / legacy path", not loose,
          f"{loose[:6]}")
    run_src = (CAR / "pov" / "run.mjs").read_text(encoding="utf-8")
    check("pov/run.mjs defaults to the P26 build (the legacy baseline only with an explicit --model carglb)",
          "arg('model', 'raw.glb')" in run_src and "arg('model', 'carglb')" not in run_src)
    # gate fix r3 (originality + brand-ads r3, majors: the hinge roundel was a Target-bullseye lookalike): no planned mark
    # is a concentric ring construction (a disc / ring with a centre of another colour)
    marks = design["livery"]["padok_marks"]
    concentric = [m["what"] for m in marks if any(w in (m.get("what", "") + " " + m.get("ink", "")).lower()
                                                  for w in ("roundel", "bullseye", "concentric", "centre (d", "ring with"))]
    check("no concentric ring / roundel mark in the Padok marks plan", not concentric, f"{concentric}")
    # W2 gate fix r1 (brand-ads r1 + originality r1): the helmet obeys W3 too - its crown colour is a fore-aft crest
    # stripe with square ends running over the top (never a disc centred on the dome), and the review stand-in paints no
    # crown cap
    hl = design["livery"].get("helmet") or {}
    crest = hl.get("crest") or {}
    keys = json.dumps({k: v for k, v in hl.items() if k != "why"}).lower()
    check("W3 helmet: a constant-width fore-aft crest with square ends over the top, no dot / disc / roundel",
          crest.get("ends") == "square" and 0 < float(crest.get("width_mm", 0)) <= 60
          and float(crest.get("from_deg", 90)) < 90 < float(crest.get("to_deg", 0))
          and not any(w in keys for w in ("dot", "disc", "roundel", "ring")), f"{crest}")
    bsrc = (CAR / "build_car.py").read_text(encoding="utf-8")
    check("W3 helmet: the review helmet paints no crown cap (elevation-only crown selection)",
          'elev >= 76.0, region=reg.REGION["crown"]' not in bsrc and "helmet_crest" in bsrc)
    # gate fix r3: the POV harness keeps a read-only copy of the registry palettes (pov/harness.js); it must follow them
    import re
    import registry as REG
    js = (CAR / "pov" / "harness.js").read_text(encoding="utf-8")
    bad_copy = []
    for key in REG.PALETTES:
        m = re.search(r"^\s+" + key + r": \[([^\]]*)\],?$", js[js.index("const PALETTES"):js.index("const TYRE_ZONES")], re.M)
        order = sorted(REG.REGION, key=REG.REGION.get)
        want = [REG.PALETTES[key]["slots"][n].upper() for n in order]
        got = [h.strip().strip("'").upper() for h in m.group(1).split(",")] if m else None
        if got != want:
            bad_copy.append(f"{key}: harness {got} registry {want}")
        m = re.search(key + r": \[([^\]]*)\]", js[js.index("const TYRE_ZONES"):])
        zorder = sorted(REG.TYRE_ZONE, key=REG.TYRE_ZONE.get)
        wantz = [REG.PALETTES[key]["tyre"][n].upper() for n in zorder]
        gotz = [h.strip().strip("'").upper() for h in m.group(1).split(",")] if m else None
        if gotz != wantz:
            bad_copy.append(f"{key} tyre: harness {gotz} registry {wantz}")
    check("pov/harness.js palette copy equals p26/registry.py PALETTES (slots and tyre zones)", not bad_copy,
          "; ".join(bad_copy))
    caches = [str(p.relative_to(CAR)) for p in CAR.rglob("__pycache__")]
    check("no __pycache__ under scripts/game/car", not caches, f"{caches}")

    print(f"{'FAIL' if bad else 'PASS'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
