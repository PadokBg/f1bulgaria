"""Tail (crash structure), rain light, position-6 camera (spec 1.3 "Tail, rain light, rear camera").

The crash structure is a loft of rounded rectangles between the design's top and bottom lines (inside the regulation
side polygon: over the diffuser roof, under the tailpipe) and the half-width taper 145 -> 60. It ends at X 4150; the
rain-light bezel and lens bring the rear-most face to X 4155 (the lens, `lights` light id 1). Region: prow above Z 300,
carbon below.

W1 (G2): the corner radius follows the section (tail.corner_r_max, capped at 45 % of the smaller side) so the tail
reads as a moulded crash structure rather than a box; the sides are split (tail.lod0_edge_div) and the loft has more
stations on LOD0 (AO edges <= ~80 mm, spec 5.2 E4). The bezel is a rounded slab sized to lie inside RV-TAIL at the
rear face (tail.rain_light.bezel: W0-D's 150 mm bezel stood 14 mm outboard of the 121 mm-wide volume there).
"""
import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import box, cylinder, rounded_slab
from ..section import rounded_chain
from ..spec import interp

NAME = "tail_lights"


def _section(w, h, r, segs, div, zc):
    """Closed rounded rectangle 2w x h (centred at Y 0, Z zc), CCW from the bottom-right corner, with `div` interior
    points per straight side. Returns (ring, features: corner i -> (first, last) ring index; 1 top-right, 2 top-left)."""
    hw, hh = w, 0.5 * h
    pts = [(hw, zc - hh), (hw, zc + hh), (-hw, zc + hh), (-hw, zc - hh)]
    return rounded_chain(pts, [r] * 4, [segs] * 4, edge_div=div, closed=True)


def build(ctx, lod):
    d = ctx.spec.d
    tl = d["tail"]
    r = reg.res(NAME, lod)
    # the side polygon as its top and bottom lines (X ascending). W0-D: the bottom runs over the diffuser roof (hidden
    # from below by the floor, C3.9.1 b) and the top stays under the tailpipe (bore unobstructed, C3.9.2 f)
    top_pts = [tuple(p) for p in tl["top_line"]]
    bot_pts = [tuple(p) for p in tl["bottom_line"]]
    hw = tl["half_w"]
    rl = tl["rain_light"]
    x_end = float(rl["centre"][0]) - 5.0
    n_st = int(tl.get("lod0_stations", r["st"])) if lod == 0 else r["st"]
    xs = np.unique(np.concatenate([[p[0] for p in top_pts + bot_pts if p[0] < x_end] + [x_end],
                                   np.linspace(top_pts[0][0], x_end, n_st)]))
    r_max = float(tl.get("corner_r_max", tl["corner_r"]))
    div = int(tl.get("lod0_edge_div", 0)) if lod == 0 else 0
    rings = []
    for x in xs:
        zt = interp([p[0] for p in top_pts], [p[1] for p in top_pts], x)
        zb = interp([p[0] for p in bot_pts], [p[1] for p in bot_pts], x)
        w = interp(hw["X"], hw["Y"], x)
        rc = min(r_max, 0.45 * (zt - zb), 0.9 * w)
        sec, feats = _section(w, zt - zb, rc, max(r["arc"], 0), div, 0.5 * (zt + zb))
        rings.append(np.stack([np.full(len(sec), x), sec[:, 0], sec[:, 1]], axis=1))
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["carbon"], src=NAME + ":tail")
    m = res.mesh
    # W1: prow = the top (both top corner bands and the top face) by ring index, so the prow | carbon boundary is the
    # edge loop at the top corners' lower tangent line (W0-D tested face centroids against Z 300, which staircased once
    # the sides were split); the flat end caps stay carbon
    top = (res.fj >= feats[1][0]) & (res.fj < feats[2][1])
    m.set(top, region=reg.REGION["prow"])
    if lod == 0:
        # gate fix r2 (realism r2: the crash-box sides shaded in diagonal light / dark triangles): the flat side and top
        # faces keep their own normal, and the corner bands' edges at the tangent lines take it too
        fj = res.fj
        flat = (fj >= 0) & (((fj >= feats[0][1]) & (fj < feats[1][0])) | ((fj >= feats[1][1]) & (fj < feats[2][0]))
                            | ((fj >= feats[2][1]) & (fj < feats[3][0])))
        m.lock_flat_normals(flat)
    out = [("body", m)]
    cx, _, cz = rl["centre"]
    bw, bh = rl["bezel"]
    lw, lh = rl["lens"]
    if lod < 2:
        br = float(rl.get("bezel_r", 0.0))
        if br > 0.0 and lod == 0:  # LOD1 keeps the 12-triangle box (its budget has no headroom)
            # rounded bezel: a slab from X x_end - 4 to x_end + 3 with a rounded outline and 1.5 mm rounded edges
            def outline(c, _w=bw, _h=bh):
                return np.array([(-_w / 2, cz - _h / 2), (_w / 2, cz - _h / 2), (_w / 2, cz + _h / 2), (-_w / 2, cz + _h / 2)])
            bez = rounded_slab(outline, (x_end - 4.0, x_end + 3.0, 2),
                               lambda a, b, c: np.stack([c, a, b], axis=1), 1.5, br, 2,
                               region=reg.REGION["carbon"], src=NAME + ":rain_bezel")
            out.append(("body", bez))
        else:
            out.append(("body", box(x_end - 4.0, x_end + 3.0, -bw / 2, bw / 2, cz - bh / 2, cz + bh / 2,
                                    region=reg.REGION["carbon"], src=NAME + ":rain_bezel")))
        cam = d["cameras"]["pos6_rear"]
        out.append(("body", cylinder((cam["at"][0] - 12.0, 0.0, cam["at"][2]), (cam["at"][0], 0.0, cam["at"][2]),
                                     cam["lens_d"] / 2.0, segments=12, region=reg.REGION["carbon"],
                                     src="camera:pos6")))
        out.append(("lights", box(x_end, cx, -lw / 2, lw / 2, cz - lh / 2, cz + lh / 2, part=rl["light_id"],
                                  src=NAME + ":rain_light")))
    return out
