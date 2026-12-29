"""Uprights / wheel bodywork folded into `body` as part ids 4-7 (fl, fr, rl, rr), steered in the vertex shader with
body^-1 * wheelSteer (spec 1.3 "Uprights, brake ducts and wheel covers", D10). All carbon.

Wave 1 (design wheel_bodywork):
- Drum: a lathe about the axle that nearly fills the rim barrel (C3.14 drum; the regulations allow a flexible seal
  between drum and rim, so the drum is rim-sized, not a small can). Its outboard end is buried in the wheel, its
  inboard face stands proud of the rim plane with a rounded edge (`edge_r`) and domes a little further inboard over the
  bearing (`face`: [r, depth from Y[0]] down to the axle), so it catches a light gradient instead of reading flat. It
  ends just past the rim barrel's floor; every ball joint lies inside its radius and beyond that floor, so the links
  disappear into carbon, never through the rim.
- Scoop: a forward-facing inlet (rounded-rectangle mouth, R20 outer corners, a rounded lip, `recess` deep dark
  throat) whose duct curves outboard and dives into the drum; built as ONE closed loft (throat floor -> throat -> lip
  -> outer skin -> buried end), grid caps, so every edge stays short (AO).
- Rear only: a vertical aerofoil fence above the drum carrying two small aerofoil winglets on its inboard face (the
  rear wheels do not steer, so appendages there only move with heave). The front has no fence or deflector: the game
  steers about the hub (0.667 rad), and anything that far inboard of the hub sweeps through the links' fixed inner
  ends (STEER.UPRIGHTS).
Built on the right (fr 5 / rr 7) and mirrored (fl 4 / rl 6). LOD1: a plain drum and a 6-sided scoop, baked static
(part 0). LOD2: nothing (the static 12-sided LOD2 wheel's flat inner face hides the drum beyond 80 m).
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, lathe
from ..section import mirror_half_ring, rounded_chain

NAME = "uprights"
C = reg.REGION["carbon"]


# ==================================================================== ring helpers
def rr_ring(hw, hh, r, segs, div=0):
    """Closed rounded rectangle (half widths hw, hh; corner radius r) in the mirror_half_ring layout (index 0 bottom
    centre, M-1 top centre), so lofts can close it with grid caps (short edges, no fans). (N, 2) in (u, v)."""
    r = max(min(float(r), hw - 0.5, hh - 0.5), 0.5)
    half, _ = rounded_chain([(0.0, -hh), (hw, -hh), (hw, hh), (0.0, hh)], [0.0, r, r, 0.0],
                            [0, segs, segs, 0], edge_div=[0, div, 0])
    return mirror_half_ring(half)


def drum(hub, spec, n_seg, src, lod=0):
    """Lathe about the axle (FIA Y through the hub). spec: r, Y [inboard face, outboard end], edge_r, boss."""
    hub = np.asarray(hub, dtype=np.float64)
    r = float(spec["r"])
    y_in, y_out = (float(v) for v in spec["Y"])
    a_in, a_out = y_in - hub[1], y_out - hub[1]
    if lod == 0:
        e = float(spec["edge_r"])
        prof = [(a_out, 0.0)] + [(a_out, rr) for rr in spec["end_rings"]] + [(a_out, r)]
        body = np.linspace(a_out, a_in + e, int(spec["body_rings"]) + 2)[1:]
        prof += [(a, r) for a in body]
        for k in range(1, int(spec["edge_segs"]) + 1):
            t = 0.5 * math.pi * k / int(spec["edge_segs"])
            prof.append((a_in + e - e * math.sin(t), r - e + e * math.cos(t)))
        for rr, da in spec["face"]:  # inboard face: a shallow dome over the bearing, ending on the axle (pole)
            prof.append((a_in - float(da), float(rr)))
    else:
        prof = [(a_out, 0.0), (a_out, r), (a_in, r), (a_in, 0.0)]
    lateral = np.array([0.0, 1.0, 0.0])
    ex, ez = np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0])

    def frame(a, rad, ang):
        return (hub[None, :] + a[:, None] * lateral[None, :]
                + rad[:, None] * (np.cos(ang)[:, None] * ex[None, :] + np.sin(ang)[:, None] * ez[None, :]))

    return lathe(prof, n_seg, frame, region=C, phase=-math.pi / 2, src=src)


def scoop(spec, src, lod=0):
    """Forward-facing inlet: stations [X, Yc, w, Zc, h] from the mouth rearward; the last one is buried in the drum."""
    st = [tuple(float(v) for v in s) for s in spec["stations"]]
    cr = float(spec["corner_r"])
    if lod > 0:  # LOD1: 6-sided tube, flat dark mouth
        rings = []
        for X, yc, w, zc, h in (st[0], st[len(st) // 2], st[-1]):
            hw, hh = w / 2.0, h / 2.0
            P = np.array([(0.0, -hh), (hw, -hh * 0.5), (hw, hh * 0.5), (0.0, hh), (-hw, hh * 0.5), (-hw, -hh * 0.5)])
            rings.append(np.stack([np.full(len(P), X), yc + P[:, 0], zc + P[:, 1]], axis=1))
        res = loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=C, src=src)
        m = res.mesh
        m.flag[res.fs == -1] = reg.FLAG["satin"]
        return m
    segs, div = int(spec["corner_segs"]), int(spec["side_div"])
    wall, depth = float(spec["lip_wall"]), float(spec["recess"])
    X0, yc0, w0, zc0, h0 = st[0]

    def ring(X, yc, zc, hw, hh, r):
        P = rr_ring(hw, hh, r, segs, div)
        return np.stack([np.full(len(P), X), yc + P[:, 0], zc + P[:, 1]], axis=1)

    rings = [ring(X0 + depth, yc0, zc0, w0 / 2 - wall, h0 / 2 - wall, cr - wall)]  # throat floor
    for k in range(int(spec["lip_segs"]) + 1):  # throat edge -> rounded lip -> outer skin, all at the mouth
        th = math.pi * k / int(spec["lip_segs"])
        d = -0.5 * wall * math.cos(th) - 0.5 * wall
        rings.append(ring(X0 - 0.5 * wall * math.sin(th), yc0, zc0, w0 / 2 + d, h0 / 2 + d, cr + d))
    for X, yc, w, zc, h in st[1:]:
        rings.append(ring(X, yc, zc, w / 2, h / 2, cr))  # rr_ring clamps r to the section
    res = loft(np.array(rings), cap0="grid", cap1="grid", uv=False, region=C, src=src)
    m = res.mesh
    m.flag[(res.fs == -1) | (res.fs == 0)] = reg.FLAG["satin"]  # throat floor + throat walls: the dark hole
    return m


def foil_blade(p0, p1, chord_dir, chord, thick, n_pts, n_st, src, camber=0.0, tip_chord=1.0, tip_round=0.0):
    """A thin aerofoil blade (1.5 mm trailing edge, closed tips): the chord lies along `chord_dir` with the leading edge
    at the -chord_dir end, the span runs p0 -> p1 in n_st stations. Ladder caps from the leading edge: short edges, no
    fans. Gate fix r3 (realism r3: the rear winglets read as flat triangles with knife tips, saw teeth against the red
    cover): optional parabolic camber (max `camber` x chord at mid-chord), a trapezoid plan (chord and thickness scale
    to `tip_chord` at p0, the free tip; the leading edges line up) and a softened tip - one extra station `tip_round`
    mm beyond p0 at 60 % chord / 45 % thickness (its plan corners read as ~R10 rounds)."""
    from ..section import symmetric_airfoil
    p0, p1 = np.asarray(p0, dtype=np.float64), np.asarray(p1, dtype=np.float64)
    span = p1 - p0
    t = span / np.linalg.norm(span)
    c = np.asarray(chord_dir, dtype=np.float64)
    c = c - np.dot(c, t) * t
    c /= np.linalg.norm(c)
    nrm = np.cross(t, c)
    foil = symmetric_airfoil(chord, thick, n_pts)
    if camber:
        xc = np.clip(foil[:, 0] / chord, 0.0, 1.0)
        foil = foil + np.stack([np.zeros(len(foil)), 4.0 * camber * chord * xc * (1.0 - xc)], axis=1)
    stations = [(p0 + span * (k / (n_st - 1)), tip_chord + (1.0 - tip_chord) * k / (n_st - 1), 1.0)
                for k in range(n_st)]
    if tip_round > 0.0:
        stations.insert(0, (p0 - t * tip_round, 0.6 * tip_chord, 0.45))
    rings = []
    for o, sc, st in stations:
        f = foil * np.array([sc, sc * st])
        rings.append(o[None, :] + f[:, 0:1] * c[None, :] + f[:, 1:2] * nrm[None, :])
    return loft(np.array(rings), cap0="ladder", cap1="ladder", apex=len(foil) // 2, uv=False, region=C, src=src).mesh


# ==================================================================== build
def build(ctx, lod):
    d = ctx.spec.d
    wb = d["wheel_bodywork"]
    out = []
    if lod >= 2:
        return out
    for key, part in (("front", reg.PART["upright_fr"]), ("rear", reg.PART["upright_rr"])):
        w = wb[key]
        hub = d["wheels"][key]["hub"]
        res_ = w["res"][f"lod{lod}"]
        parts = [drum(hub, w["drum"], int(res_["drum_seg"]), NAME + ":drum", lod)]
        parts.append(scoop(w["scoop"], NAME + ":scoop", lod))
        if lod == 0 and "fence" in w:
            f = w["fence"]
            x0, x1 = f["X"]
            z0, z1 = f["Z"]
            xc = 0.5 * (x0 + x1)
            parts.append(foil_blade((xc, f["Y"], z0), (xc, f["Y"], z1), (1.0, 0.0, 0.0), x1 - x0, f["thick"],
                                    int(f["foil_pts"]), int(f["stations"]), NAME + ":fence"))
            fi = f.get("inner_fence")
            if fi:
                # W2: the inboard fence that closes the winglet cascade (no free, tapered tips seen edge-on)
                ix0, ix1 = fi["X"]
                iz0, iz1 = fi["Z"]
                ixc = 0.5 * (ix0 + ix1)
                parts.append(foil_blade((ixc, fi["Y"], iz0), (ixc, fi["Y"], iz1), (1.0, 0.0, 0.0), ix1 - ix0, fi["thick"],
                                        int(f["foil_pts"]), int(fi.get("stations", 3)), NAME + ":fence"))
            for wl in f["winglets"]:
                y0, y1 = wl["Y"]
                a0, a1 = wl["X"]
                ang = math.radians(float(wl.get("aoa_deg", 0.0)))
                chord = (math.cos(ang), 0.0, -math.sin(ang))  # negative aoa: leading edge down, trailing edge up
                ac = 0.5 * (a0 + a1)
                parts.append(foil_blade((ac, y0, wl["Z"]), (ac, y1, wl["Z"]), chord, a1 - a0, wl["thick"],
                                        int(f["foil_pts"]), int(wl.get("stations", 2)), NAME + ":winglets",
                                        camber=float(wl.get("camber", 0.0)), tip_chord=float(wl.get("tip_chord", 1.0)),
                                        tip_round=float(wl.get("tip_round", 0.0))))
        m = MeshData.merge(parts)
        m.part[:] = part if lod == 0 else reg.PART["body"]
        out.append(("body", m.with_mirror(swap_part_ids=(lod == 0))))
    return out
