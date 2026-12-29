# SPDX-License-Identifier: GPL-3.0-or-later
"""Review-tool checks (plain Python 3.11+, no Blender, no numpy, no PIL):

    python -B scripts/game/car/tools/review/test_review.py

- review_lib.MACHADO equals p26/validate_geom.py MACHADO (read with ast, nothing imported), so the review sheets and
  the validator simulate colour vision with the same numbers.
- Palettes, on the composed design (design/make_design.py) and p26/registry.py PALETTES: Padok resolves to registry
  "C" with uMarksOn = 1 and the palette-C numbers of lead decision W1 (red canvas / blade / endplate, lower band and
  lip #203F8F, carbon #2B2E33, tcam #16181D); every rival resolves to all 9 slots (E40: + halo) + 8 tyre zones of
  valid hex with uMarksOn = 0 and its number; the spec 4.6 defaults (endplate = prow, accent_line = blade, lip = prow)
  apply only when a slot is missing, and every default used is reported.
- Views: the ad plates are 1:1, 4:5 and 9:16 with safe rectangles inside the frame (stories keep the top >= 14 % and
  the bottom >= 20 % clear); the phone LOD rule (15 / 30 m -> LOD1, 60 / 80 m -> LOD2); the POV eye applies the R1
  offsets; the chase camera matches camera.js (0, 3.35, -8.8) -> (0, 0.9, 12), 88 deg.
- Hygiene: every tools/review/*.py that imports bpy carries the GPL SPDX header; no __pycache__ under tools/review.
Exit 1 on any failure; nothing is written.
"""
import ast
import importlib.util
import math
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
CAR = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(CAR / "design"))

import review_lib as RL  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} {name}{(' - ' + str(detail)) if detail and not ok else ''}")


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")


def main():
    # ---- CVD parity
    tree = ast.parse((CAR / "p26" / "validate_geom.py").read_text(encoding="utf-8"))
    mach = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "MACHADO" for t in node.targets):
            mach = ast.literal_eval(node.value)
    check("review_lib.MACHADO == p26/validate_geom.py MACHADO", mach == RL.MACHADO)

    # ---- palettes
    reg = load_module("p26_registry_review_test", CAR / "p26" / "registry.py")
    import make_design as MD  # noqa: E402
    design = MD.compose()
    pals = RL.resolve_palettes(design, reg.PALETTES)
    check("all six cars resolve", set(pals) == set(RL.ALL_KEYS), sorted(pals))
    p = pals[RL.PADOK_KEY]
    check("Padok = registry C", p["source"].endswith("PALETTES['C']"), p["source"])
    check("Padok uMarksOn = 1", p["marks"] is True)
    w1 = {"crown": "#E10600", "blade": "#E10600", "endplate": "#E10600", "prow": "#203F8F", "lip": "#203F8F",
          "carbon": "#2B2E33", "tcam": "#16181D"}
    got = {k: p["slots"][k].upper() for k in w1}
    check("Padok slots follow lead decision W1 (palette C frozen)", got == w1, got)
    check("Padok light ink #EFEFEC, red ink #E10600", p["inks"]["light"].upper() == "#EFEFEC"
          and p["inks"]["red"].upper() == "#E10600", p["inks"])
    for key in RL.RIVAL_KEYS:
        r = pals[key]
        ok = (set(r["slots"]) == set(RL.SLOTS) and set(r["tyre"]) == set(RL.TYRE_ZONES)
              and all(HEX.match(v) for v in list(r["slots"].values()) + list(r["tyre"].values())))
        check(f"{key}: {len(RL.SLOTS)} slots + {len(RL.TYRE_ZONES)} tyre zones, valid hex", ok, r["slots"])
        check(f"{key}: uMarksOn = 0", r["marks"] is False)
        check(f"{key}: has a car number", isinstance(r["number"], int), r["number"])
    # spec 4.6 defaults on a synthetic entry
    syn = RL.palette_from_design("x", {"crown": "#112233", "prow": "#445566", "blade": "#778899", "cover": "#101010",
                                      "hub": "#EEEEEE"}, reg.PALETTES["C"])
    check("defaults: endplate = prow, accent_line = blade, lip = prow",
          (syn["slots"]["endplate"], syn["slots"]["accent_line"], syn["slots"]["lip"]) == ("#445566", "#778899",
                                                                                         "#445566"))
    check("defaults: tyre nut = hub, cover_ring = cover (no light ring by default)",
          syn["tyre"]["nut"] == "#EEEEEE" and syn["tyre"]["cover_ring"] == "#101010")
    check("defaults are reported", any("endplate" in u for u in syn["_defaults_used"]), syn["_defaults_used"])
    ck = RL.variant_ck(p)
    check("Ck: prow and lip -> #16181D, the rest untouched",
          ck["slots"]["prow"] == ck["slots"]["lip"] == "#16181D" and ck["slots"]["crown"] == p["slots"]["crown"])
    check("red slots of Padok C are the canvas / blade / endplate / accent_line",
          RL.red_slots(p) == sorted(["crown", "blade", "endplate", "accent_line"]), RL.red_slots(p))

    # ---- views
    ratios = {"ad_feed11": 1.0, "ad_feed45": 0.8, "ad_story_hero": 9 / 16, "ad_story_front": 9 / 16,
              "ad_story_top": 9 / 16, "ad_follow45": 0.8, "ad_feed11_right": 1.0, "ad_story_hero_right": 9 / 16,
              "ad_chase45": 0.8}
    check("W2 gate fix r2: the rear-3/4 follow plate is in the ad set", "ad_follow45" in RL.AD)
    check("W2 gate fix r3: the right-side mirrors and the straight-behind chase plate are gated ad plates",
          {"ad_feed11_right", "ad_story_hero_right", "ad_chase45"} <= set(RL.AD)
          and RL.AD["ad_feed11_right"]["dir"][1] == -RL.AD["ad_feed11"]["dir"][1]
          and RL.AD["ad_story_hero_right"]["dir"][1] == -RL.AD["ad_story_hero"]["dir"][1])
    check("W2 gate fix r3: the head-on story is replaced by a front-3/4 (brand-ads r3 major, option b)",
          abs(RL.AD["ad_story_front"]["dir"][1]) >= 0.3)
    for n, v in RL.AD.items():
        w, h = v["size"]
        x0, y0, x1, y1 = v["safe"]
        check(f"{n}: aspect", abs(w / h - ratios[n]) < 1e-9, (w, h))
        check(f"{n}: safe rect inside the frame", 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1, v["safe"])
        if "story" in n:
            check(f"{n}: story UI zones clear (top >= 14 %, bottom >= 20 %)", y0 >= 0.14 and y1 <= 0.80, v["safe"])
    check("phone LOD: 15 / 30 m -> LOD1, 60 / 80 m -> LOD2",
          [RL.phone_lod(d) for d in RL.PHONE_DISTANCES] == [1, 1, 2, 2])
    eye, tgt = RL.pov_eye([0.0, 0.6592, -0.0830])
    check("POV eye = design + (side -0.030, lift +0.040, forward -0.020)",
          all(abs(a - b) < 1e-12 for a, b in zip(eye, (-0.030, 0.6992, -0.1030))), eye)
    pitch = math.degrees(math.atan2(eye[1] - tgt[1], tgt[2] - eye[2]))
    check("POV pitch 7 deg down", abs(pitch - 7.0) < 1e-9, pitch)
    check("chase camera = camera.js", RL.CHASE == {"eye": (0.0, 3.35, -8.8), "target": (0.0, 0.9, 12.0), "hfov": 88.0})
    check("hfov/vfov round trip", abs(RL.vfov_for(RL.hfov_for(57.1, 844, 390), 844, 390) - 57.1) < 1e-9)

    # ---- livery gates on the flat masks (W2 integration)
    lab_of = lambda h: RL.lab_from_lin(RL.hex_lin(h))  # noqa: E731
    cls = {h: RL.colour_class(*lab_of(h)) for h in ("#E10600", "#EFEFEC", "#203F8F", "#2B2E33", "#16181D", "#00B3C7",
                                                    "#C09B00", "#2836B4")}
    check("colour classes: Padok red R, ink white W, navy B; carbon / black / cyan / mustard none; Dunav blue B",
          [cls[h] for h in ("#E10600", "#EFEFEC", "#203F8F", "#2B2E33", "#16181D", "#00B3C7", "#C09B00", "#2836B4")]
          == ["R", "W", "B", None, None, None, None, "B"], cls)

    def stack(*bands):  # bands: (class, px) top -> bottom
        return [c for c, n in bands for _ in range(n)]

    car_h, car_w = 300, 100
    flag = [stack((None, 20), ("R", 90), ("W", 90), ("B", 90), (None, 10))] * 10 + [stack((None, 300))] * 90
    m = RL.tricolour_scan(flag, car_h, car_w)
    check("tricolour: equal red / white / navy bands over 10 % of the width FAIL", m["status"] == "FAIL"
          and m["longest_span_px"] == 10, m)
    stripe = [stack((None, 20), ("R", 150), ("W", 11), ("B", 150))] * 100
    m = RL.tricolour_scan(stripe, car_h, car_w)
    check("tricolour: an 11 px pinstripe between 150 px fields PASSes (ratio 0.07)", m["status"] == "PASS"
          and abs(m["max_ratio_any_stack"] - 11 / 150) < 1e-3, m)
    aa = [stack((None, 20), ("R", 90), (None, 2), ("W", 90), (None, 1), ("B", 90))] * 5 + [stack((None, 300))] * 95
    m = RL.tricolour_scan(aa, car_h, car_w)
    check("tricolour: 1-2 px anti-aliased edges between the bands are skipped (5 % span FAILs)",
          m["status"] == "FAIL" and m["longest_span_px"] == 5, m)
    small = [stack((None, 20), ("R", 10), ("W", 10), ("B", 10), (None, 250))] * 100
    m = RL.tricolour_scan(small, car_h, car_w)
    check("tricolour: bands under band_min_pct of the car height are not a flag (text-size stacks)",
          m["status"] == "PASS" and m["max_ratio_any_stack"] == 1.0 and m["max_ratio_gated"] == 0.0, m)
    two = [stack(("R", 150), ("B", 150))] * 100
    check("tricolour: red over navy alone is no tricolour", RL.tricolour_scan(two, car_h, car_w)["flagged_columns"] == 0)
    g = RL.red_share_gate({"side": {"red_share_pct": 40.0}, "pov": {"red_share_pct": 16.0}}, RL.RED_SHARE_CAPS_DEFAULT)
    check("red-share gate: side 40 <= 45 PASS, POV 16 > 15 FAIL, absent views skipped",
          g == {"side": {"value": 40.0, "max": 45.0, "status": "PASS"}, "pov": {"value": 16.0, "max": 15.0,
                                                                            "status": "FAIL"}}, g)
    acc = (design.get("acceptance") or {}).get("palette") or {}
    check("design acceptance.palette.red_share_pct_max names the spec 4.7 views",
          set(acc.get("red_share_pct_max", {})) == {"side", "top", "front34", "rear34", "chase", "pov"},
          acc.get("red_share_pct_max"))

    # ---- PALETTE.LOOKALIKE (W2 gate fix r3, originality r3 minor): the exclusion table works and the shipped rivals
    # pass it or carry a recorded, accepted exception
    # (reg: the registry module loaded at the top of main())
    pals = RL.resolve_palettes(design, reg.PALETTES)
    exc = ((design.get("acceptance") or {}).get("palette") or {}).get("lookalike_exceptions") or {}
    lk = RL.lookalike_report(pals, exc)
    check("lookalike: every shipped rival passes the exclusion table or is a recorded exception", lk["status"] == "PASS",
          {k: (v["status"], v["crown_hits"][:1], [h["pair"] for h in v["pair_hits"]]) for k, v in lk["per_rival"].items()})
    fake = {"slanchogled": {**pals["slanchogled"], "slots": {**pals["slanchogled"]["slots"], "crown": "#F89C00"}}}
    check("lookalike: the r2 papaya-family Slanchogled crown (#F89C00) is caught", RL.lookalike_report(fake)["status"] == "FAIL")
    fake = {"lazur": pals["lazur"]}
    check("lookalike: without its exception Lazur (Barclays light blue + white wings) is caught",
          RL.lookalike_report(fake)["status"] == "FAIL")
    fl = ((design.get("acceptance") or {}).get("palette") or {}).get("rival_cvd_floor") or {}
    check("W8: the CVD floor is recorded with its rows, worlds and the wave-4 non-colour cue",
          isinstance(fl.get("min"), (int, float)) and fl.get("rows_m") == [12, 20] and "golden_a" in fl.get("worlds", [])
          and "cue" in fl, fl)

    # ---- hygiene
    for f in sorted(HERE.glob("*.py")):
        src = f.read_text(encoding="utf-8")
        if re.search(r"^\s*import bpy\b", src, re.M):
            check(f"SPDX header: {f.name}", src.startswith("# SPDX-License-Identifier: GPL-3.0-or-later"))
    check("no __pycache__ under tools/review", not any(HERE.rglob("__pycache__")))
    print(f"RESULT {'OK' if not bad else f'{bad} FAILED'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
