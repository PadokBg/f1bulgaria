# SPDX-License-Identifier: GPL-3.0-or-later
"""Marks checks (wave 2, track M): numpy, no Blender scene - Blender's bundled Python runs them.
    "<Blender>/5.2/python/bin/python.exe" -B scripts/game/car/tests/test_marks.py [--build <B>]
- Font (W6): the vendored Exo 2 Black + OFL.txt, sha256 pinned; the TrueType reader's metrics, advances, GPOS pair
  kerning and glyph bounds equal the reference values (taken with fontTools 4.63; when fontTools is importable the
  test also cross-checks the advances and outline bounds of a Latin + Cyrillic test alphabet live).
- Glyph metrics: the measured ink lengths the design notes quote; the race number's stroke (A2.6.2: >= 25 mm at 160 mm
  digits, by morphological opening).
- Raster / SDF: nonzero winding (Exo 2 keeps overlapping contours), exact truncated EDT against brute force, SDF
  encoding on a disc, PNG determinism and round trip, skyline packing (no overlap, >= 24 px gaps, appended islands
  never move earlier ones).
- Design rows (livery.padok_marks): density >= 800 px per game metre (maker name >= 1000), every drawn mark is text
  (no drawn ring / disc shape), and NO CONCENTRIC INK: rendered, no ink component of any mark sits inside another's
  hole and no mark is one closed ring (W3: the Target bullseye).
- marks.py on synthetic geometry: a sidepod-like crease (flat top red, vertical flank navy) and a pair of endplate
  plates: the stripe is constant width with square ends, the letters fit with the margin, both sides read correctly
  (the right side's U runs against X), every ink pixel lies on its panel, the plan is deterministic.
- --build <B>: a build folder's marks_atlas.json / .png (every fit ok and inside its margin, no ink off a panel, no
  face outside its island, the PNG hash as recorded, the font hash pinned).
Exit 1 on any failure; nothing is written.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
if hasattr(sys.stdout, "reconfigure"):  # the marks are Cyrillic: a redirected Windows console is cp1252
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
CAR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CAR))
sys.path.insert(0, str(CAR / "design"))

import numpy as np  # noqa: E402

import make_design as MD  # noqa: E402
from p26 import BuildContext  # noqa: E402
from p26 import marks_atlas as MA  # noqa: E402
from p26 import registry as reg  # noqa: E402
from p26.mesh import MeshData  # noqa: E402
from p26.parts import marks  # noqa: E402

FONT = CAR / "fonts" / "Exo2-Black.ttf"
OFL = CAR / "fonts" / "OFL.txt"
FONT_SHA = "42584d8e7a0ddc99c3c3a5b866245e2dc64d8e2dadf96e75db7d2020c193c2eb"
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


# ============================================================================== font
def font_checks():
    check("W6: the font is vendored with its licence (fonts/Exo2-Black.ttf + fonts/OFL.txt)", FONT.is_file() and OFL.is_file())
    sha = hashlib.sha256(FONT.read_bytes()).hexdigest()
    check("the vendored TTF is the pinned Exo 2 Black", sha == FONT_SHA, sha[:16])
    ofl = OFL.read_text(encoding="utf-8")
    check("OFL.txt is the SIL OFL 1.1 of the Exo 2 Project Authors", "SIL OPEN FONT LICENSE Version 1.1" in ofl
          and "Exo 2 Project Authors" in ofl)
    f = MA.Font(FONT)
    check("head / OS/2 metrics: upem 1000, cap 690, x 500", (f.upem, f.cap_height, f.x_height) == (1000, 690, 500),
          f"{f.upem} {f.cap_height} {f.x_height}")
    adv = [f.advance(f.glyph_id(c)) for c in "Падок."]
    check("advances of „Падок.“", adv == [718, 594, 673, 611, 594, 259], f"{adv}")
    ref_kern = {"AV": -38, "To": -88, "Го": -118, "LT": -91, "Р.": -66, "Ya": -70, "Па": 0, "к.": 0}
    got = {p: f.kern(f.glyph_id(p[0]), f.glyph_id(p[1])) for p in ref_kern}
    check("GPOS pair kerning (formats 1 and 2) equals the fontTools reference", got == ref_kern, f"{got}")
    ref_box = {"П": (57, 0, 661, 690), "д": (10, -136, 661, 500), "2": (33, 0, 568, 702), "6": (35, -12, 583, 702),
               ".": (34, 0, 225, 185)}
    boxes = {}
    for ch in ref_box:
        P = np.vstack([MA.flatten_contour(c, 0.05) for c in f.contours(f.glyph_id(ch))])
        boxes[ch] = tuple(int(round(v)) for v in (*P.min(0), *P.max(0)))
    check("glyph outline bounds (on-curve extremes, flattened) equal the reference", boxes == ref_box, f"{boxes}")
    check("'П' keeps three overlapping contours (static instance of a variable font)",
          len(f.contours(f.glyph_id("П"))) == 3)
    try:
        from fontTools.ttLib import TTFont  # noqa: F401  (system Python only; Blender's has no fontTools)
    except ImportError:
        print("skip fontTools live cross-check (not importable here)")
    else:
        _fonttools_cross_check(f)
    return f


def _fonttools_cross_check(f):
    from fontTools.pens.boundsPen import BoundsPen
    from fontTools.ttLib import TTFont
    ft = TTFont(str(FONT))
    cm = ft.getBestCmap()
    gs = ft.getGlyphSet()
    chars = sorted(set("Падок.padok.bg26ПДК0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЬЮЯабвгдежзийклмнопрстуфхцчшщъьюя"))
    bad_adv = [c for c in chars if f.advance(f.glyph_id(c)) != ft["hmtx"][cm[ord(c)]][0]]
    check("fontTools: every advance of the test alphabet", not bad_adv, f"{bad_adv}")
    bad_box = []
    for c in chars:
        bp = BoundsPen(gs)
        gs[cm[ord(c)]].draw(bp)
        P = np.vstack([MA.flatten_contour(k, 0.02) for k in f.contours(f.glyph_id(c))]) if f.contours(f.glyph_id(c)) else None
        if P is not None and np.abs(np.array([*P.min(0), *P.max(0)]) - np.array(bp.bounds)).max() > 0.6:
            bad_box.append(c)
    check("fontTools: every glyph's outline bounds (<= 0.6 units)", not bad_box, f"{bad_box}")


# ============================================================================== glyph metrics
def metric_checks(f):
    g, m = MA.text_outline(f, "Падок.", 112.0, -0.025)
    check("wordmark ink at cap 112, -0.025 em: 524.8 mm (the design's len_note)", abs((m["ink_box_mm"][2] - m["ink_box_mm"][0]) - 524.78) < 0.1,
          f"{m['ink_box_mm'][2] - m['ink_box_mm'][0]:.2f}")
    g, m = MA.text_outline(f, "padok.bg", 60.0, 0.0)
    check("padok.bg ink at cap 60: 390.0 mm", abs((m["ink_box_mm"][2] - m["ink_box_mm"][0]) - 390.0) < 0.1)
    cap = 160.0 * f.cap_height / MA.glyph_ink_height(f, "2")
    g, m = MA.text_outline(f, "26", cap, 0.0)
    two = next(x for x in g if x["char"] == "2")["box"]
    check("digit basis: the '2' is exactly the digit height (160 mm)", abs((two[3] - two[1]) - 160.0) < 0.05, f"{two[3] - two[1]:.3f}")
    st = MA.stroke_metrics_mm(MA.flat_polys(g), 25.0)
    check("A2.6.2: race number 26 at 160 mm has a >= 25 mm stroke (opening keeps >= 95 % of the ink)",
          st["keep_at_min"] >= 0.95 and st["stroke_mm"] >= 25.0, f"{st}")


# ============================================================================== raster / SDF / PNG / pack
def raster_checks():
    sq = lambda x0, y0, s: np.array([[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]], float)
    m = MA.coverage([sq(2, 2, 10), sq(6, 6, 10)], 20, 20, 1)
    check("nonzero winding: two overlapping squares fill their union (no even-odd hole)", int(m.sum()) == 100 + 100 - 36, f"{int(m.sum())}")
    rng = np.random.default_rng(7)
    feat = rng.random((40, 50)) < 0.03
    got = MA.edt(feat, 12.0)
    ys, xs = np.nonzero(feat)
    Y, X = np.mgrid[0:40, 0:50]
    brute = np.sqrt(((Y[..., None] - ys) ** 2 + (X[..., None] - xs) ** 2).min(-1))
    inside = brute <= 12.0
    check("EDT is exact inside its radius and > radius beyond", np.allclose(got[inside], brute[inside])
          and bool((got[~inside] > 12.0).all()))
    r = 20.0
    c = MA.circle(32.0, 32.0, r, 256)
    d = MA.sdf(MA.coverage([c], 64, 64, MA.SUPERSAMPLE), MA.SUPERSAMPLE, MA.SPREAD_PX)
    Y, X = np.mgrid[0:64, 0:64] + 0.5
    true = r - np.hypot(X - 32.0, Y - 32.0)
    near = np.abs(true) < MA.SPREAD_PX - 1
    err = float(np.abs(d[near] - true[near]).max())
    check("SDF of a disc within 0.2 px of the true signed distance inside the spread", err < 0.2, f"max err {err:.3f} px")
    b = MA.encode(d, MA.SPREAD_PX)
    check("encoding: the edge is 127.5, the decode inverts inside the spread",
          float(np.abs(MA.decode(b, MA.SPREAD_PX)[near] - d[near]).max()) <= MA.SPREAD_PX / 255.0 + 1e-9)
    img = np.stack([b, b[::-1], b.T], axis=2)
    p1, p2 = MA.png_bytes(img), MA.png_bytes(img.copy())
    check("PNG bytes are deterministic and read back exactly", p1 == p2 and np.array_equal(MA.read_png(p1), img))
    sizes = {"a": (1000, 280), "b": (300, 260), "c": (280, 230), "d": (250, 190), "e": (450, 115), "f": (350, 105)}
    r1 = MA.pack(sizes)
    ok = True
    names = sorted(r1)
    for i, n in enumerate(names):
        x, y, w, h = r1[n]
        ok &= x >= 12 and y >= 12 and x + w <= 2048 - 12 and y + h <= 512 - 12
        for n2 in names[i + 1:]:
            x2, y2, w2, h2 = r1[n2]
            ok &= (x + w + 24 <= x2) or (x2 + w2 + 24 <= x) or (y + h + 24 <= y2) or (y2 + h2 + 24 <= y)
    check("skyline packing: inside the 12 px margin, >= 24 px between islands", ok, f"{r1}")
    order = sorted(sizes, key=lambda n: (-sizes[n][1], -sizes[n][0], n))
    r2 = MA.pack({**sizes, "g": (400, 120)}, order=order + ["g"])
    check("an appended island never moves the ones placed before it", all(r2[n] == r1[n] for n in sizes), f"{r2['g']}")


# ============================================================================== design rows
def ink_components(masks):
    """Connected components (4-neighbour) of each mask; returns labels and count."""
    out = []
    for m in masks:
        lab = np.zeros(m.shape, dtype=np.int32)
        n = 0
        for y0, x0 in zip(*np.nonzero(m)):
            if lab[y0, x0]:
                continue
            n += 1
            stack = [(y0, x0)]
            lab[y0, x0] = n
            while stack:
                y, x = stack.pop()
                for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                    if 0 <= yy < m.shape[0] and 0 <= xx < m.shape[1] and m[yy, xx] and not lab[yy, xx]:
                        lab[yy, xx] = n
                        stack.append((yy, xx))
        out.append((lab, n))
    return out


def concentric_report(ink, px_per_mm=1.0):
    """For one mark's ink ({channel: polys, mm}): (nested, lone_ring). nested: an ink component (any channel) lies
    inside a hole of another component; lone_ring: the mark is a single component with a hole (a ring)."""
    P = np.vstack([p for ps in ink.values() for p in ps])
    lo = P.min(0) - 5.0
    w, h = (np.ceil((P.max(0) - lo + 5.0) * px_per_mm)).astype(int) + 1
    tr = lambda p: np.column_stack([(p[:, 0] - lo[0]) * px_per_mm, (lo[1] + h / px_per_mm - p[:, 1]) * px_per_mm])
    masks = [MA.coverage([tr(p) for p in ps], int(w), int(h), 1) for ps in ink.values()]
    union = np.logical_or.reduce(masks)
    (bg_lab, nbg), = ink_components([~union])
    border = set(np.unique(np.concatenate([bg_lab[0], bg_lab[-1], bg_lab[:, 0], bg_lab[:, -1]])).tolist())
    holes = [k for k in range(1, nbg + 1) if k not in border]
    comps = ink_components([union])[0]
    nested = False
    for k in holes:  # a hole is a background region not touching the border; is any ink component inside it?
        hole = bg_lab == k
        ys, xs = np.nonzero(hole)
        box = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
        lab = comps[0][box]
        # an ink component entirely within the hole's bounding box and not touching the hole's ring
        for c in np.unique(lab[lab > 0]):
            cm = comps[0] == c
            cy, cx = np.nonzero(cm)
            if cy.min() > ys.min() and cy.max() < ys.max() and cx.min() > xs.min() and cx.max() < xs.max():
                grown = np.zeros_like(cm)
                grown[1:, :] |= cm[:-1, :]
                grown[:-1, :] |= cm[1:, :]
                grown[:, 1:] |= cm[:, :-1]
                grown[:, :-1] |= cm[:, 1:]
                if (grown & hole).any():
                    nested = True
    lone_ring = comps[1] == 1 and len(holes) >= 1
    return nested, lone_ring


def design_checks(f, d):
    rows = d["livery"]["padok_marks"]
    game_mm = d["scale"]["game_scale"] / 1000.0
    drawn = [m for m in rows if m.get("kind") in ("crease", "planar")]
    # W2 gate fix r3 (brand-ads r3, major 'rear quarter'): the RW endplate lockup is dropped (kind 'dropped': it stood
    # beside the cover lockup on one reading line in every rear-3/4 frame)
    check("the design draws the flank URL, the engine-cover lockup, pinstripe, maker name, 26 twice and the driver code "
          "(the RW endplate lockup row is kept as data, kind 'dropped')",
          {m["id"] for m in drawn} | {m["id"] for m in rows if m.get("kind") == "stripe"}
          == {"wordmark_flank", "wordmark_engine_cover", "pinstripe", "maker_name_nose", "number_nose",
              "number_fin", "driver_code"}
          and next(m for m in rows if m["id"] == "padok_bg_endplate").get("kind") == "dropped")
    # W2 gate fix r1 (phone-rivals r1, major) took all ink off LOD1: the flank word at 0.7 px per mm was a flickering
    # white fleck on the phone player car. Step 7 W2.5 (cars-02 / P4) puts the two Padok wordmarks (flag 1) back on
    # LOD1 at a phone-safe density (livery.marks_atlas lod1_rule); no number, code or stripe, nothing on LOD2
    lod1_ids = sorted(m["id"] for m in rows if 1 in m.get("lods", [0]))
    check("W2.5: LOD1 ink = the two Padok wordmarks (flag 1), nothing on LOD2",
          lod1_ids == ["wordmark_engine_cover", "wordmark_flank"]
          and all(m.get("flag") == "marks" for m in rows if 1 in m.get("lods", [0]))
          and not [m["id"] for m in rows if 2 in m.get("lods", [0])], f"{lod1_ids}")
    ec = next((m for m in drawn if m["id"] == "wordmark_engine_cover"), None)
    check("brand-ads r1: the engine-cover lockup is a one-colour white lockup (white dot on the red canvas), >= 150 mm cap, "
          "off the pinstripe's faces", ec is not None and ec.get("dot", {}).get("channel") == ec.get("channel") == "R"
          and ec["size_min_mm"] >= 150 and "pinstripe" in ec.get("exclude_marks", []))
    low = [(m["id"], round(m["density_px_per_mm"] / game_mm)) for m in drawn
           if m["density_px_per_mm"] / game_mm < (1000 if "maker" in m["what"] else 800)]
    check("density >= 800 px per game metre (maker name >= 1000), spec 4.4", not low, f"{low}")
    lod1 = [m for m in drawn if 1 in m.get("lods", [0])]
    lo, hi = d["livery"]["marks_atlas"]["lod1_density_px_per_mm_range"]
    dens1 = {m["id"]: m.get("lod1_density_px_per_mm") for m in lod1}
    check(f"W2.5: every LOD1 island density is phone-safe, {lo}-{hi} px per real mm (lod1_rule: never magnified on a "
          f"phone, the fixed SDF edge >= 0.6 px at speed)", bool(lod1) and all(v is not None and lo <= v <= hi
                                                                              for v in dens1.values()), f"{dens1}")
    check("every drawn mark is text (no drawn ring / disc shape)", all("text" in m and "shape" not in m for m in drawn))
    st = next(m for m in rows if m["id"] == "pinstripe")
    check("W3: the pinstripe is constant width 10-12 mm with square ends", 10 <= st["width_mm"] <= 12 and "square" in st["ink"])
    check("W2: no number field / tab in the marks plan", not any("field" in (m.get("ink", "") + m.get("ground", "")).lower()
                                                                  for m in rows))
    for m in drawn:
        size = m["size_mm"]
        ink, _ = marks._text(f, m, size)
        nested, ring = concentric_report(ink, 1.0 if size >= 50 else 4.0)
        check(f"W3 no concentric ink: {m['id']} ({m['text']}{'.' if m.get('dot') else ''})", not nested and not ring,
              f"nested {nested}, lone ring {ring}")
    # the checker itself: a ring with a dot inside IS caught; a ring alone is caught; a letter o is not a lone ring
    ring = {"R": [MA.circle(0, 0, 40, 96), MA.circle(0, 0, 30, 96)[::-1]]}
    check("the concentric check catches a lone ring", concentric_report(ring)[1])
    check("the concentric check catches a ring with a centre dot",
          concentric_report({"R": ring["R"], "G": [MA.circle(0, 0, 10, 64)]})[0])


# ============================================================================== marks.py on synthetic geometry
class _Spec:
    def __init__(self, d):
        self.d = d


class _Args:
    out = None
    font = None


def _grid_quads(P, nu, nv, region, src, flip=False):
    """(nu+1) x (nv+1) points P[i][j] -> quads."""
    V = P.reshape(-1, 3)
    F = []
    for i in range(nu):
        for j in range(nv):
            a, b, c, e = i * (nv + 1) + j, (i + 1) * (nv + 1) + j, (i + 1) * (nv + 1) + j + 1, i * (nv + 1) + j + 1
            F.append((a, e, c, b) if flip else (a, b, c, e))
    m = MeshData(V, F, region=region, src=src)
    return m


def synthetic_body():
    xs = np.linspace(1100.0, 3100.0, 41)  # 50 mm stations
    parts = []
    for side in (1.0, -1.0):
        # red top: Z 500, Y from 300 to 600 (normal +Z); navy flank: Y 600, Z 300..500 (normal +-Y)
        ys = np.array([300.0, 450.0, 560.0, 585.0, 600.0])
        top = np.array([[[x, side * y, 500.0] for y in ys] for x in xs])
        zs = np.array([500.0, 480.0, 440.0, 400.0, 360.0, 320.0, 300.0])
        flank = np.array([[[x, side * 600.0, z] for z in zs] for x in xs])
        t = _grid_quads(top, len(xs) - 1, len(ys) - 1, reg.REGION["crown"], "rear_body", flip=side < 0)
        fl = _grid_quads(flank, len(xs) - 1, len(zs) - 1, reg.REGION["prow"], "rear_body", flip=side > 0)
        # endplate plates at |Y| 561, X 3600..4100, Z 650..900, facing outward
        ep = np.array([[[x, side * 561.0, z] for z in np.linspace(650, 900, 6)] for x in np.linspace(3600, 4100, 11)])
        e = _grid_quads(ep, 10, 5, reg.REGION["endplate"], "rear_wing:endplate", flip=side > 0)
        parts += [t, fl, e]
    body = MeshData.merge(parts)
    return body


def synthetic_checks():
    d = MD.compose()
    rows = {m["id"]: dict(m) for m in d["livery"]["padok_marks"]}
    wm = rows["wordmark_flank"]
    # W2 gate fix r2: the flank row is padok.bg (cap 80, descenders): the synthetic band fits it with the margins
    wm.update({"start_X": 1450, "size_mm": 80, "size_min_mm": 80, "lods": [0]})
    st = rows["pinstripe"]
    st.update({"from_X": 1250, "to_X": 2950})
    ep = rows["padok_bg_endplate"]
    # the row is dropped from the car (W2 gate fix r3); it stays the synthetic both-sides planar mark of this test
    ep.update({"kind": "planar", "anchor": [3850, -561, 775], "normal_min_cos": 0.9, "regions": ["endplate"]})
    d["livery"]["padok_marks"] = [wm, st, ep]
    body = synthetic_body()
    # outward normals: flip wrongly oriented faces (the helper's orientation per side)
    nrm, cen, _ = body.unit_normals()
    wrong = ((np.abs(cen[:, 1] - np.sign(cen[:, 1]) * 600.0) < 1e-6) & (np.sign(cen[:, 1]) * nrm[:, 1] < 0)) | \
            ((np.abs(cen[:, 2] - 500.0) < 1e-6) & (nrm[:, 2] < 0)) | \
            ((np.abs(np.abs(cen[:, 1]) - 561.0) < 1e-6) & (np.sign(cen[:, 1]) * nrm[:, 1] < 0))
    body.flip(wrong)
    ctx = BuildContext(_Spec(d), _Args(), None)
    ctx.nodes = {0: {"body": body}}
    plan = marks.build_plan(ctx)
    ctx2 = BuildContext(_Spec(d), _Args(), None)
    ctx2.nodes = {0: {"body": body.copy()}}
    plan2 = marks.build_plan(ctx2)
    check("synthetic: the plan is deterministic (same atlas bytes twice)", np.array_equal(plan["img"], plan2["img"]))
    fw = plan["fits"]["wordmark_flank"]
    check("synthetic crease: the wordmark fits with the margin", fw["status"] == "ok" and fw["margin_mm"] >= 10.0, f"{fw['margin_mm']}")
    # on the flat flank d = -(500 - Z) exactly: the letters stay off the stripe's faces (the flank row Z 480-500,
    # d 0..-20) and 10 mm above the undercut crease (sidepods.undercut, Z 330: d -170); the feasible range is centred
    bd, box = fw["baseline_d_mm"], fw["ink_box_mm"]
    top_gap = -20.0 - (bd + box[3])
    bottom_gap = (bd + box[1]) - (-170.0 + 10.0)
    check("synthetic crease: the letters are centred between the stripe's faces and the undercut crease + 10 mm",
          top_gap >= -0.6 and bottom_gap >= -0.6 and abs(top_gap - bottom_gap) <= 3.0, f"gaps {top_gap:.1f} / {bottom_gap:.1f} mm")
    # (W2 gate fix r2: 1.5 -> 3.0 mm - padok.bg's narrow ascender stems and p / g descenders make the distance-field
    # margin the fitter centres differ from the ink-box gaps measured here by up to ~3 mm on a 140 mm band)
    chk = plan["checks"]
    check("synthetic: no ink off a panel, no face outside its island", all(v["ink_px_off_panel"] == 0 and v["faces_leaving_island"] == 0
                                                                          for v in chk.values()), f"{chk}")
    # the stripe: its own island, one band of constant width between two square ends
    x0, y0, w, h = plan["rects"]["pinstripe"]
    sub = MA.decode(plan["img"][y0:y0 + h, x0:x0 + w, 0], MA.SPREAD_PX)
    dens = st["density_px_per_mm"]
    widths = [(sub[:, c] > 0).sum() for c in range(w) if (sub[:, c] > 0).any()]
    check("W3 synthetic: the stripe is one constant-width band (11 mm +- 1 px)", len(set(widths)) <= 2
          and abs(np.median(widths) - st["width_mm"] * dens) <= 1.0, f"{sorted(set(widths))} px vs {st['width_mm'] * dens:.1f}")
    ends = np.nonzero((sub > 0).any(axis=0))[0]
    endcols = [sub[:, ends[0]] > 0, sub[:, ends[-1]] > 0]
    check("W3 synthetic: square stripe ends (the end columns are full width)",
          all(abs(e.sum() - np.median(widths)) <= 1 for e in endcols), f"{[int(e.sum()) for e in endcols]}")
    # the stripe ends land where the design puts them, on both sides (s of the end = the crease X for this flat flank)
    uv = plan["uv"][0]
    for side, sgn in (("left", -1.0), ("right", 1.0)):
        fs = [(f, q) for f, (flag, q, isl) in uv.items() if isl == "pinstripe" and np.sign(body.v[body.faces[f][0]][1]) == sgn]
        xs_ = np.concatenate([body.v[list(body.faces[f])][:, 0] for f, _ in fs])
        check(f"synthetic stripe faces on the {side} side reach both ends (X {st['from_X']} / {st['to_X']})",
              xs_.min() <= st["from_X"] and xs_.max() >= st["to_X"], f"{xs_.min():.0f}..{xs_.max():.0f}")
    # both sides read correctly: on the left (FIA -Y) U grows with X, on the right it falls with X
    uv = plan["uv"][0]
    fl = [(f, q) for f, (flag, q, isl) in uv.items() if isl == "padok_bg_endplate"]
    L = [(body.v[list(body.faces[f])][:, 0].mean(), q[:, 0].mean()) for f, q in fl if body.v[body.faces[f][0]][1] < 0]
    R = [(body.v[list(body.faces[f])][:, 0].mean(), q[:, 0].mean()) for f, q in fl if body.v[body.faces[f][0]][1] > 0]
    cl, cr = np.corrcoef(np.array(L).T)[0, 1], np.corrcoef(np.array(R).T)[0, 1]
    check("both sides read: U rises with X on the left, falls on the right (shared island, reflected)", cl > 0.99 and cr < -0.99,
          f"{cl:.3f} / {cr:.3f}")
    for isl_name in ("wordmark_flank", "pinstripe"):
        fl2 = [(f, q) for f, (flag, q, isl) in uv.items() if isl == isl_name]
        L = [(body.v[list(body.faces[f])][:, 0].mean(), q[:, 0].mean()) for f, q in fl2 if body.v[body.faces[f][0]][1] < 0]
        R = [(body.v[list(body.faces[f])][:, 0].mean(), q[:, 0].mean()) for f, q in fl2 if body.v[body.faces[f][0]][1] > 0]
        mono_l = np.all(np.diff(np.array(sorted(L))[:, 1]) >= -1e-9)
        mono_r = np.all(np.diff(np.array(sorted(R))[:, 1]) <= 1e-9)
        check(f"{isl_name}: U monotone along the car on both sides (left rising, right falling)", bool(mono_l and mono_r))
    flags = {plan["islands"][n]["flag"] for n in plan["islands"]}
    check("synthetic: marks rows carry finish flag 1", flags == {reg.FLAG["marks"]})
    check("synthetic: text and stripe never share a face", not (set(f for f, (_, _, i) in uv.items() if i == "pinstripe")
                                                                & set(f for f, (_, _, i) in uv.items() if i == "wordmark_flank")))


def build_checks(bdir):
    j = json.loads((bdir / "marks_atlas.json").read_text(encoding="utf-8"))
    png = (bdir / "marks_atlas.png").read_bytes()
    check("build: the atlas PNG is the one the report records", hashlib.sha256(png).hexdigest() == j["atlas"]["png_sha256"])
    check("build: the font is the pinned Exo 2 Black", j["font"]["sha256"] == FONT_SHA)
    img = MA.read_png(png)
    check("build: 2048 x 512 RGB", img.shape == (512, 2048, 3))
    text = {k: v for k, v in j["fits"].items() if "margin_rule_mm" in v}
    fails = {k: (v.get("status"), v.get("margin_mm"), v.get("margin_rule_mm")) for k, v in text.items()
             if v.get("status") != "ok" or v["margin_mm"] < v["margin_rule_mm"] or v["size_mm"] != v["size_design_mm"]}
    check("build: every text mark fitted inside its margin at its design size (6 text marks since W2 gate fix r3)",
          len(text) == 6 and not fails, f"{sorted(text)} {fails}")
    lod1 = sorted(n for n, v in j["islands"].items() if v.get("lod") != 0)
    check("build: LOD1 islands = the two wordmarks' (W2.5), flag 1, appended after every LOD0 island",
          lod1 == ["wordmark_engine_cover_lod1", "wordmark_flank_lod1"]
          and all(j["islands"][n]["flag"] == 1 and j["islands"][n]["lod"] == 1 for n in lod1), f"{lod1}")
    l1 = {k: (v.get("lod1") or {}) for k, v in j["fits"].items() if k in ("wordmark_engine_cover", "wordmark_flank")}
    lr1 = l1.get("wordmark_engine_cover", {}).get("faces_left_right") or [0, 0]
    check("build: the LOD1 lockup lies on LOD1 faces of BOTH sides (counts within 20 %) and the URL on LOD1 faces",
          min(lr1) > 0 and abs(lr1[0] - lr1[1]) <= 0.2 * max(lr1) and l1.get("wordmark_flank", {}).get("faces", 0) > 0,
          f"{lr1} {l1.get('wordmark_flank', {}).get('faces')}")
    lr = {k: v.get("faces_left_right") for k, v in j["fits"].items() if v.get("faces_left_right")}
    lop = {k: v for k, v in lr.items() if min(v) == 0 or abs(v[0] - v[1]) > 0.2 * max(v)}
    check("build: every both-sides planar mark has faces on BOTH sides (left / right counts within 20 %)",
          bool(lr) and not lop, f"{lr}")
    ec = j["fits"].get("wordmark_engine_cover", {})
    check("build: the engine-cover lockup is placed on both sides (cap >= 150 mm)", ec.get("status") == "ok"
          and ec.get("cap_mm", 0) >= 150 and "wordmark_engine_cover" in j["islands"], f"{ec.get('status')} {ec.get('cap_mm')}")
    ps = j["fits"].get("pinstripe", {})
    check("build: the pinstripe is drawn (11 mm, on faces)", ps.get("status") == "ok" and ps.get("width_mm") == 11.0
          and ps.get("faces", 0) > 0, f"{ps.get('faces')}")
    off = {k: v for k, v in j["checks"].items() if v["ink_px_off_panel"] or v["faces_leaving_island"]}
    check("build: no ink off a panel, no face outside its island", not off, f"{off}")
    nn = j["fits"].get("number_nose", {})
    check("build: A2.6.2 nose number 160 mm, stroke >= 25", nn.get("size_mm") == 160 and nn.get("stroke", {}).get("keep_at_min", 0) >= 0.95)
    rects = [v["rect"] for v in j["islands"].values()]
    ok = all((a[0] + a[2] + 24 <= b[0]) or (b[0] + b[2] + 24 <= a[0]) or (a[1] + a[3] + 24 <= b[1]) or (b[1] + b[3] + 24 <= a[1])
             for i, a in enumerate(rects) for b in rects[i + 1:])
    check("build: islands >= 24 px apart", ok)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", default=None, help="a build folder with marks_atlas.json / .png")
    a = ap.parse_args()
    f = font_checks()
    metric_checks(f)
    raster_checks()
    design_checks(f, MD.compose())
    synthetic_checks()
    if a.build:
        build_checks(Path(a.build))
    print(f"{'FAIL' if bad else 'PASS'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
