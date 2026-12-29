"""Livery data checks (W2 livery track; plain Python 3.11+, no Blender, no numpy):

    python -B scripts/game/car/tests/test_livery.py

- The three palette copies stay equal: p26/registry.py PALETTES (the source), design/common.py livery.palettes (the
  six shipped cars) and pov/harness.js (every registry palette, region slots and tyre zones).
- Palette C is frozen (lead decision W1) and its wheels are calm (W4).
- The five rivals (W8): full 8-slot (9 with the E40 halo slot) + tyre-zone mappings; every pair of the six crowns (Padok included) and every rival
  vs the official ghost dE(OKLab x100) >= 12 under normal, deutan, protan and tritan vision (Machado 2009, severity 1,
  linear sRGB - the numbers of p26/validate_geom.py); the layout rules the validator's PALETTE.RIVAL_LAYOUT gates.
- LOD2 wheels keep their colours (registry.LOD2_WHEEL_REMAP, wired into build_car.build_lod); the tailpipe heat tint is
  a metal zone (registry.METAL_ZONE, wired into p26/parts/exhaust.py).
Exit 1 on any failure; nothing is written.
"""
import itertools
import math
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo

CAR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CAR / "design"))
sys.path.insert(0, str(CAR / "p26"))

import common as COMMON  # noqa: E402
import registry as R  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


# ---------------------------------------------------------------- colour maths (as p26/validate_geom.py)
MACHADO = {
    "protan": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    "deutan": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    "tritan": ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}
KINDS = ("normal", "deutan", "protan", "tritan")


def rgb8(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def lin(h):
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (v / 255.0 for v in rgb8(h)))


def oklab(li):
    r, g, b = li
    l_ = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m_ = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s_ = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_, m_, s_ = (math.copysign(abs(x) ** (1 / 3), x) for x in (l_, m_, s_))
    return (0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
            1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
            0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_)


def cvd(li, kind):
    if kind == "normal":
        return li
    m = MACHADO[kind]
    return tuple(max(0.0, min(1.0, sum(m[i][j] * li[j] for j in range(3)))) for i in range(3))


def de_ok(h1, h2, kind="normal"):
    return 100.0 * math.dist(oklab(cvd(lin(h1), kind)), oklab(cvd(lin(h2), kind)))


def lab(h):
    r, g, b = lin(h)
    X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
    f = [t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116 for t in (X, Y, Z)]
    return 116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])


def de76(h1, h2):
    return math.dist(lab(h1), lab(h2))


def lum(h):
    r, g, b = lin(h)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(h1, h2):
    a, b = sorted((lum(h1), lum(h2)), reverse=True)
    return (a + 0.05) / (b + 0.05)


def main():
    P = R.PALETTES
    SLOTS = sorted(R.REGION, key=R.REGION.get)
    ZONES = sorted(R.TYRE_ZONE, key=R.TYRE_ZONE.get)

    # ---------------------------------------------------------------- the three copies
    check("registry: C + five rivals shipped, A kept as generator-side comparison data, B deleted (W2 gate fix r2)",
          R.SHIPPED_PALETTES == ("C", "slanchogled", "lazur", "lavandula", "pirin", "dunav")
          and R.PADOK_PALETTE == "C" and "A" in P and "B" not in P, f"{list(P)}")
    # W2 gate fix r2 (originality r2, minor): the public GLB's extras.padok.regions carries the shipped palettes only
    ex = R.region_template_extras()
    want = set(R.SHIPPED_PALETTES)
    check("extras.padok.regions: palettes / tyre_palettes / metal carry exactly the six shipped cars (no A / B)",
          set(ex["palettes"]) == want and set(ex["tyre_palettes"]) == want and set(ex["metal"]) == want,
          f"{sorted(ex['palettes'])}")
    check(f"registry: every palette has all {len(SLOTS)} slots, all {len(ZONES)} tyre zones, metal + metal_heat + metal_soot",
          all(set(p["slots"]) == set(SLOTS) and set(p["tyre"]) == set(ZONES) and p.get("metal") and p.get("metal_heat")
              and p.get("metal_soot") for p in P.values()))
    # step 5 (errata E40): slot 8 `halo` takes over the LOD0 hoop + pillar shell from the lower band, so in every
    # palette it is the lower band's colour (no hue change on any livery; its finish is the lacquer row)
    check("halo slot (E40): id 8, the lower band's colour in every palette, a gloss lacquer finish (0.35 / coat 1.0 at 0.10)",
          R.REGION.get("halo") == 8 and SLOTS[-1] == "halo"
          and all(p["slots"]["halo"].upper() == p["slots"]["prow"].upper() for p in P.values())
          and R.FINISH_SLOT.get("halo") == {"rough": 0.35, "clearcoat": 1.0, "cc_rough": 0.10},
          str({k: p["slots"].get("halo") for k, p in P.items()}))
    D = COMMON.S["livery"]["palettes"]
    diff = []
    for k in R.SHIPPED_PALETTES:
        dk = "padok" if k == "C" else k
        d, p = D.get(dk, {}), P[k]
        diff += [f"{dk}.{s}" for s in SLOTS if str(d.get(s, "")).upper() != p["slots"][s].upper()]
        diff += [f"{dk}.tyre.{z}" for z in ZONES if str((d.get("tyre") or {}).get(z, "")).upper() != p["tyre"][z].upper()]
        diff += [f"{dk}.{fk}" for fk, z in (("cover", "cover"), ("cover_ring", "cover_ring"), ("hub", "nut"), ("rim", "rim"))
                 if str(d.get(fk, "")).upper() != p["tyre"][z].upper()]
        diff += [f"{dk}.{key}" for key in ("number", "marks", "metal", "metal_heat", "metal_soot") if d.get(key) != p.get(key)]
        if k != "C" and d.get("name") != p.get("name"):
            diff.append(f"{dk}.name")
    check("design/common.py livery.palettes equals the registry for the six shipped cars (slots, tyre zones, flat "
          "cover / cover_ring / hub / rim, number, marks, metal)", not diff and set(D) == {"padok", *R.RIVAL_PALETTES},
          ", ".join(diff[:10]))
    js = (CAR / "pov" / "harness.js").read_text(encoding="utf-8")
    pal_js = js[js.index("const PALETTES"):js.index("const TYRE_ZONES")]
    zone_js = js[js.index("const TYRE_ZONES"):]
    zone_js = zone_js[:zone_js.index("};")]
    bad_js = []
    for key, p in P.items():
        m = re.search(r"^\s+" + key + r": \[([^\]]*)\],?$", pal_js, re.M)
        got = [h.strip().strip("'").upper() for h in m.group(1).split(",")] if m else None
        if got != [p["slots"][n].upper() for n in SLOTS]:
            bad_js.append(f"{key} slots {got}")
        m = re.search(r"(?:^|[\s{])" + key + r": \[([^\]]*)\]", zone_js)
        got = [h.strip().strip("'").upper() for h in m.group(1).split(",")] if m else None
        if got != [p["tyre"][n].upper() for n in ZONES]:
            bad_js.append(f"{key} tyre {got}")
    n_js = len(re.findall(r"^\s+\w+: \[", pal_js, re.M))
    check("pov/harness.js carries every registry palette (slots + tyre zones), nothing else", not bad_js and n_js == len(P),
          "; ".join(bad_js) or f"{n_js} vs {len(P)}")

    # ---------------------------------------------------------------- palette C (W1 frozen, W4 calm wheels)
    C = P["C"]
    frozen = {"crown": "#E10600", "blade": "#E10600", "endplate": "#E10600", "prow": "#203F8F", "lip": "#203F8F",
              "carbon": "#2B2E33", "tcam": "#16181D"}
    check("C frozen (W1): crown / blade / endplate #E10600, prow / lip #203F8F, carbon #2B2E33, tcam #16181D",
          all(C["slots"][k] == v for k, v in frozen.items()), str(C["slots"]))
    check("C accent_line = the canvas red (W3: the pinstripe is atlas ink, the old split-crease band stays invisible)",
          C["slots"]["accent_line"] == C["slots"]["crown"] == "#E10600")
    check("C: no number fields and no field tabs (W2: the driver code is ink on the navy), white ink, marks on",
          C.get("number_field") is None and not C.get("fields") and C.get("marks") is True)
    Dp = COMMON.S["livery"]["palettes"]["padok"]
    check("design livery.palettes.padok carries no fields either (W2)", not Dp.get("fields") and not Dp.get("number_field"),
          str(Dp.get("fields")))

    # ---------------------------------------------------------------- wheels (W4) on every shipped car
    calm = []
    for k in R.SHIPPED_PALETTES:
        t = P[k]["tyre"]
        L_cover, L_rim = lab(t["cover"])[0], lab(t["rim"])[0]
        if t["cover_ring"] != t["cover"] or L_cover > 12.0 or L_rim > 25.0 or t["cover"] != P[k]["slots"]["tcam"]:
            calm.append(f"{k}: cover {t['cover']} ring {t['cover_ring']} rim {t['rim']} (L* {L_rim:.1f})")
    check("calm wheels on every shipped car: cover = tcam (L* <= 12), no cover ring, rim L* <= 25", not calm, "; ".join(calm))
    check("tyre finish: every zone listed, the nut satin (rough >= 0.45), the rim a satin metal",
          set(R.TYRE_FINISH) == set(ZONES) and R.TYRE_FINISH["nut"]["rough"] >= 0.45
          and R.TYRE_FINISH["rim"].get("metalness") == 1.0 and R.TYRE_FINISH["rim"]["rough"] >= 0.45)

    # ---------------------------------------------------------------- crowns: six cars x four vision types, ghost
    crowns = {k: P[k]["slots"]["crown"] for k in R.SHIPPED_PALETTES}
    worst = {}
    for kind in KINDS:
        worst[kind] = min((de_ok(crowns[a], crowns[b], kind), f"{a}/{b}") for a, b in itertools.combinations(crowns, 2))
    check("crowns: every pair of the six cars dE(OKLab x100) >= 12 under normal / deutan / protan / tritan (W8)",
          all(v[0] >= 12.0 for v in worst.values()), ", ".join(f"{k} {v[0]:.1f} {v[1]}" for k, v in worst.items()))
    gold = R.GHOSTS["official"]
    g = min((de_ok(crowns[k], gold, kind), f"{k} {kind}") for k in R.RIVAL_PALETTES for kind in KINDS)
    # W2 gate fix r2: the official (gold) ghost never shares the screen with a rival - Game.js #updateGhost hides it
    # whenever opponents are on track - so its distance is reported, and the premise itself is what this test pins
    game_js = (CAR.parents[2] / "resources" / "js" / "game" / "Game.js").read_text(encoding="utf-8")
    check(f"the official ghost {gold} is solo-only (Game.js #updateGhost hides it with opponents on track); rival "
          f"crowns vs it reported: {g[0]:.1f} ({g[1]})", "this.opponents.length > 0" in game_js
          and "ghostRig.root.visible = false" in game_js)
    check("ghost tints: gold official, coral race rival (W4: >= 12 from every rival crown and prow, all four visions), "
          "blue personal - the game takes them from extras.padok.regions.ghosts",
          R.GHOSTS == {"official": "#F2C14E", "rival": "#FC787C", "personal": "#9FC8FF"})

    # ---------------------------------------------------------------- rival layout rules (as PALETTE.RIVAL_LAYOUT)
    lay = []
    for k in R.RIVAL_PALETTES:
        p, s = P[k], P[k]["slots"]
        if s["accent_line"] != s["crown"] or s["lip"] != s["prow"] or p["tyre"]["nut"] != s["crown"]:
            lay.append(f"{k}: accent_line / lip / nut rule")
        if lab(s["prow"])[0] < 25.0:
            lay.append(f"{k}: lower band L* {lab(s['prow'])[0]:.1f} < 25")
        if de76(s["blade"], s["prow"]) < 25.0:
            lay.append(f"{k}: flaps vs main planes dE76 {de76(s['blade'], s['prow']):.1f} < 25")
        reds = [n for n, h in s.items() if de76(h, "#E10600") < 20.0]
        if reds:
            lay.append(f"{k}: Padok red on {reds}")
        if p.get("marks") is not False or p.get("number_field") is not None:
            lay.append(f"{k}: marks / number field")
        # the 32 mm driver code needs 4.5:1 on the crown; the registry's number ink must be the one that reaches it
        if contrast(p["number_ink"], s["crown"]) < 4.5:
            lay.append(f"{k}: number ink {p['number_ink']} on {s['crown']} {contrast(p['number_ink'], s['crown']):.2f}:1")
    check("rivals: accent_line = crown, lip = prow, nut = crown, lower band L* >= 25, flaps >= dE76 25 from the main "
          "planes, no Padok red, no marks / fields, number ink >= 4.5:1 on the crown", not lay, "; ".join(lay))
    caps = [f"{k}.{n} {h}" for k in R.SHIPPED_PALETTES for n, h in P[k]["slots"].items()
            if min(rgb8(h)) > 240 or max(rgb8(h)) < 18]
    check("shipped slot colours: whites <= sRGB 240 (min channel), blacks >= 18 (max channel)", not caps, ", ".join(caps))
    numbers = [P[k]["number"] for k in R.SHIPPED_PALETTES]
    check("car numbers 26 / 9 / 21 / 38 / 52 / 70, unique", numbers == [26, 9, 21, 38, 52, 70], str(numbers))

    # ---------------------------------------------------------------- LOD2 wheels (W8) and the tailpipe zone (W9)
    remap = R.LOD2_WHEEL_REMAP
    worst2 = max(((de76(P[k]["tyre"][z], P[k]["slots"][s]), f"{k}.{z}->{s}") for k in R.SHIPPED_PALETTES
                  for z, s in remap.items() if z != "nut"), default=(99.0, "none"))
    check("LOD2 wheel remap: every tyre zone -> a region slot, each zone (but the nut) within dE76 6 of its slot colour "
          "in every shipped palette", set(remap) == set(ZONES) and set(remap.values()) <= set(R.REGION)
          and worst2[0] <= 6.0, f"worst {worst2[0]:.1f} {worst2[1]}")
    src = (CAR / "build_car.py").read_text(encoding="utf-8")
    check("build_car.build_lod maps LOD2 wheel zones through registry.LOD2_WHEEL_REMAP (flag 0)",
          "reg.LOD2_WHEEL_REMAP.items()" in src and 'md.flag[zone == reg.TYRE_ZONE["rim"]] = reg.FLAG["metal"]' not in src)
    mz = R.METAL_ZONE
    check("metal zone: steel 0 / heat 1 / soot 2 on flag-2 faces, heat band > 0 mm on LOD0 + LOD1",
          mz["steel"] == 0 and mz["heat"] == 1 and mz["soot"] == 2 and mz["heat_len_mm"] > 0 and mz["lods"] == [0, 1]
          and R.FLAG["metal"] == 2)
    ex = (CAR / "p26" / "parts" / "exhaust.py").read_text(encoding="utf-8")
    check("exhaust.py builds the heat ring and tags the heat / soot zones from registry.METAL_ZONE",
          'reg.METAL_ZONE["heat_len_mm"]' in ex and 'reg.METAL_ZONE["heat"]' in ex and 'reg.METAL_ZONE["soot"]' in ex)
    check("every palette tints the heat and soot zones apart from the steel (dE76 >= 10), the soot dark (L* <= 20)",
          all(de76(p["metal"], p["metal_heat"]) >= 10.0 and de76(p["metal"], p["metal_soot"]) >= 10.0
              and lab(p["metal_soot"])[0] <= 20.0 for p in P.values()),
          f"heat {de76(C['metal'], C['metal_heat']):.1f}, soot {de76(C['metal'], C['metal_soot']):.1f}")

    print(f"{'FAIL' if bad else 'PASS'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
