"""Rear wing (active): el1 main plane, RW Flap = el2 + el3 (part id 3) out to Y 532.5, fixed stubs from Y 532.5 into
the endplate (W0-D: flap and stub touch in Corner Mode), dog-leg endplates with rounded bends, endplate lights,
pylons, brace (spec 1.3 "Rear wing").

At the centre the stack is regs_check.py's (el1 lowest point 728, el2/el3 by the slot solver; W1: AoA scale 0.99, the
foot of the smooth minimum below). Outboard,
RV-RW-PROFILES' floor rises to 785 at Y 575 while the ceiling stays 880, and a straight 60 mm dihedral of the whole
stack would put el3 at ~921. el1's lowest point follows the floor + 3 and all three AoAs are scaled down by one factor
s(Y) so the Corner-Mode top stays <= 880 - corner_mode_top_margin; slots stay exact (solver).

W1: the floor's Y 150 kink is blended (el1_floor) and s(Y) is SMOOTH: the stack height H(s) is tabulated once (it does
not depend on Y: the chords are constant and the stack only rises with the floor), s(Y) = H^-1(room at Y) joined to
s = 1 by a smooth minimum (design aoa_scale), then every station is checked against the ceiling (W0 bisected s per
station: two creases across the span and twisted, faceted flaps). The stack is solved once per station at SOLVE_PTS and
every LOD samples it. LOD0: error-driven span stations, seamless shading across the flap / stub split, rounded dog-leg
endplates with edge loops on the padok.bg panel, streamlined pylons and brace.
Flaps are built in Corner Mode; the hinge axis (X 3915, Z 830, along Y) goes to the anchors.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, cylinder, offset_polygon, plate_xz
from ..section import airfoil_ring, naca4_inverted, rounded_chain
from . import _wing as W

NAME = "rear_wing"
P_CAMBER = 0.4
SOLVE_PTS = 24
_CACHE = {}


def floor_z(rw, y):
    v = rw["volume"]
    ay = abs(y)
    if ay <= 150.0:
        return float(v["Z"][0])
    return float(v["Z"][0]) + (float(v["Z_min_tip"]) - float(v["Z"][0])) * (ay - 150.0) / (float(v["half_span"]) - 150.0)


def el1_floor(rw, y):
    """The RV floor el1's lowest point clears by 3 mm, with its Y 150 kink replaced by a tangent parabola on or above it
    (design el1_floor_blend)."""
    fb = rw.get("el1_floor_blend")
    if not fb:
        return floor_z(rw, y)
    v = rw["volume"]
    z0 = float(v["Z"][0])
    slope = (float(v["Z_min_tip"]) - z0) / (float(v["half_span"]) - 150.0)
    return W.kink_blend(y, 150.0, float(fb["half_width"]), z0, slope)


def _el1(e1, a1, le, n):
    """el1 section (up, lo) LE -> TE: the flat aft underside TANGENT to the NACA lower surface when the design asks for it
    (W1, _wing.naca4_tangent_flat), else section.naca4_inverted's fixed-fraction flat_aft."""
    fa = tuple(e1["flat_aft"])
    if e1.get("flat_aft_tangent"):
        return W.naca4_tangent_flat(e1["chord"], e1["camber"], e1["camber_pos"], e1["thickness"], a1, le, n, fa[1])
    return naca4_inverted(e1["chord"], e1["camber"], e1["camber_pos"], e1["thickness"], a1, le, n=n, flat_aft=fa)


def _solve(rw, y, s):
    """Placement at |y| for AoA scale s at the solve resolution: el1 shift, el2 / el3 LEs, stack top. Memoised."""
    ay = abs(float(y))
    key = ("solve", round(ay, 6), round(float(s), 12), id(rw))
    if key in _CACHE:
        return _CACHE[key]
    e1, e2, e3 = rw["elements"]
    n = SOLVE_PTS
    a1, a2, a3 = e1["aoa_deg"] * s, e2["aoa_deg"] * s, e3["aoa_deg"] * s
    _, lo = _el1(e1, a1, (e1["le"][0], 0.0), n)
    shift = el1_floor(rw, ay) + 3.0 - lo[:, 1].min()
    up1, _ = _el1(e1, a1, (e1["le"][0], shift), n)
    le2 = W.place_next_fast(up1, up1[:, 0].max(), e2["chord"], e2["camber"], P_CAMBER, e2["thickness"], a2, e2["overlap"],
                            e2["slot"])
    up2, _ = naca4_inverted(e2["chord"], e2["camber"], P_CAMBER, e2["thickness"], a2, le2, n=n)
    le3 = W.place_next_fast(up2, up2[:, 0].max(), e3["chord"], e3["camber"], P_CAMBER, e3["thickness"], a3, e3["overlap"],
                            e3["slot"])
    up3, _ = naca4_inverted(e3["chord"], e3["camber"], P_CAMBER, e3["thickness"], a3, le3, n=n)
    out = {"shift": float(shift), "a": (a1, a2, a3), "le2": le2, "le3": le3, "s": s,
           "top": float(max(up1[:, 1].max(), up2[:, 1].max(), up3[:, 1].max()))}
    _CACHE[key] = out
    return out


def _ceiling(rw):
    return float(rw["volume"]["Z"][1]) - float(rw["corner_mode_top_margin"])


def _height_table(rw):
    """H(s): stack top above el1's lowest point, for s on a grid (translation-invariant: constant chords)."""
    key = ("H", id(rw))
    if key not in _CACHE:
        cfg = rw.get("aoa_scale") or {}
        ss = np.linspace(0.0, 1.0, int(round(1.0 / float(cfg.get("table_step", 0.0125)))) + 1)
        H = np.array([_solve(rw, 0.0, s)["top"] - (el1_floor(rw, 0.0) + 3.0) for s in ss])
        if np.any(np.diff(H) <= 0):
            raise ValueError("rear_wing: the stack height is not monotone in the AoA scale")
        _CACHE[key] = (ss, H)
    return _CACHE[key]


def aoa_scale(rw, y):
    """Smooth AoA scale s(|y|) <= the largest one whose Corner-Mode top fits under the ceiling (W1, see the module
    docstring); raises if a station would break the ceiling."""
    key = ("s", round(abs(float(y)), 6), id(rw))
    if key in _CACHE:
        return _CACHE[key]
    cfg = rw.get("aoa_scale") or {}
    ss, H = _height_table(rw)
    room = _ceiling(rw) - float(cfg.get("safety_mm", 0.3)) - (el1_floor(rw, y) + 3.0)
    if room >= H[-1]:
        s_raw = 1.0 + (room - H[-1]) / max(H[-1] - H[-2], 1e-9) * (ss[-1] - ss[-2])
    else:
        s_raw = float(np.interp(room, H, ss))
    s = W.smooth_min(1.0, s_raw, float(cfg.get("blend", 0.1)))
    top = _solve(rw, y, s)["top"]
    if top > _ceiling(rw) + 1e-6:
        raise ValueError(f"rear_wing: Corner-Mode top {top:.2f} over the ceiling {_ceiling(rw)} at Y {y} (s {s:.4f})")
    _CACHE[key] = s
    return s


def stack_at(rw, y, n):
    """(r1, r2, r3, meta) at |y|: sections at n points per surface from the station's solve."""
    ay = abs(float(y))
    key = (round(ay, 6), int(n), id(rw))
    if key in _CACHE:
        return _CACHE[key]
    e1, e2, e3 = rw["elements"]
    s = aoa_scale(rw, ay)
    sv = _solve(rw, ay, s)
    a1, a2, a3 = sv["a"]
    up1, lo1 = _el1(e1, a1, (e1["le"][0], sv["shift"]), n)
    up2, lo2 = naca4_inverted(e2["chord"], e2["camber"], P_CAMBER, e2["thickness"], a2, sv["le2"], n=n)
    up3, lo3 = naca4_inverted(e3["chord"], e3["camber"], P_CAMBER, e3["thickness"], a3, sv["le3"], n=n)
    meta = {"aoa_scale": round(s, 4), "top_Z": round(sv["top"], 1), "floor_Z": round(floor_z(rw, ay), 1),
            "fits": bool(sv["top"] <= _ceiling(rw) + 0.5)}
    _CACHE[key] = (airfoil_ring(up1, lo1), airfoil_ring(up2, lo2), airfoil_ring(up3, lo3), meta)
    return _CACHE[key]


def _lod0(rw):
    return rw.get("lod0") or {}


def lod_pts(rw, lod, k):
    if lod == 0 and "pts" in _lod0(rw):
        p = _lod0(rw)["pts"]
        return int(p[k] if isinstance(p, (list, tuple)) else p)
    return max(4, reg.res(NAME, lod)["pts"])


def element_stations(rw, k, n, y1):
    key = ("stations", k, int(n), round(float(y1), 6), id(rw))
    if key not in _CACHE:
        c = _lod0(rw)
        _CACHE[key] = W.adaptive_stations(lambda y: stack_at(rw, y, n)[k], 0.0, float(y1), float(c.get("max_step", 75.0)),
                                          float(c.get("tol", 0.3)), float(c.get("grid", 5.0)))
    return _CACHE[key]


def _rings3d(rw, k, n, ys):
    out = []
    for y in ys:
        r = stack_at(rw, y, n)[k]
        out.append(np.stack([r[:, 0], np.full(len(r), float(y)), r[:, 1]], axis=1))
    return out


def _loft(rings, n, region_up, region_lo, part=0, src=""):
    res = W.loft_fast(np.array(rings), apex=n, sharp_j=(0, 2 * n), region=region_up, part=part, src=src)
    res.mesh.set((res.fj >= n) & (res.fj >= 0), region=region_lo)
    return res


def _mir(r):
    return np.asarray(r) * np.array([1.0, -1.0, 1.0])


# ==================================================================== endplate
def _x_range(prof, z):
    xs_ = []
    for i in range(len(prof)):
        (xa, za), (xb, zb) = prof[i], prof[(i + 1) % len(prof)]
        if (za - z) * (zb - z) <= 0 and za != zb:
            xs_.append(xa + (z - za) * (xb - xa) / (zb - za))
        elif za == zb == z:
            xs_ += [xa, xb]
    return min(xs_), max(xs_)


def _dogleg(ep, n_bend):
    (ylo0, ylo1), (yup0, yup1) = ep["section_Y"]["lower"], ep["section_Y"]["upper"]
    y_lo, y_up = 0.5 * (ylo0 + ylo1), 0.5 * (yup0 + yup1)
    k0, k1 = ep["knee_Z"]
    zs_prof = [float(z) for _, z in ep["side_profile_XZ"]]
    z_bot, z_top = min(zs_prof) - 1.0, max(zs_prof) + 1.0
    bend_r = float(ep.get("bend_r_centre", 0.0))
    if bend_r > 0.0 and n_bend > 0:
        path, _ = rounded_chain([(y_lo, z_bot), (y_lo, float(k0)), (y_up, float(k1)), (y_up, z_top)],
                                [0.0, bend_r, bend_r, 0.0], [0, n_bend, n_bend, 0])
    else:
        path = np.array([(y_lo, z_bot), (y_lo, float(k0)), (y_up, float(k1)), (y_up, z_top)])
    return path, y_lo, y_up


def endplate_lod0(rw):
    """W1 LOD0 endplate: the dog-leg plate lofted up Z through STADIUM rings (full-round leading and trailing edges,
    radius = half the thickness), its top and bottom edges rounded by shrinking rings, the side profile's corners
    rounded (design corner_radii; the top-front one inside the RS chamfer (3565, 800) -> (3650, 870)). The ring centre
    follows the dog-leg centre line (R110 bends, C3.11.2 d). Face columns: fractions of the chord, and on the upper plate
    exact X loops on the padok.bg mark panel (design panel_loops), with row levels on its Z limits; about <= 80 mm
    apart elsewhere (AO)."""
    ep = rw["endplate"]
    c = _lod0(rw).get("endplate", {})
    t = float(ep["thick"])
    h = 0.5 * t
    prof0 = np.array(ep["side_profile_XZ"], dtype=np.float64)
    cr = ep["corner_radii"]
    radii = [cr["top_front"], cr["top_rear"], cr["bottom_rear"], cr["bottom_front"], cr["front_knee"]]
    segs = [4, 2, 2, 2, 3]
    base = offset_polygon(prof0, -0.5)  # 0.5 mm proud: the side view covers the RS boundary samples
    prof, _ = rounded_chain(base, radii, segs, closed=True)
    z_bot, z_top = float(prof[:, 1].min()), float(prof[:, 1].max())
    path, _, _ = _dogleg(ep, int(c.get("n_bend", 5)))

    def y_at(z):
        return float(np.interp(z, path[:, 1], path[:, 0]))

    # ---- levels: (z, half-thickness, end inset)
    lev = []
    for phi in (80.0, 45.0):
        a = math.radians(phi)
        lev.append((z_bot + h - h * math.sin(a), h * math.cos(a), h * (1.0 - math.cos(a))))
    body = {round(z_bot + h, 6), round(z_top - h, 6)}
    body |= {round(float(z), 6) for z in path[:, 1] if z_bot + h < z < z_top - h}
    # the top-front corner is the only large profile radius: its arc points become levels (the other corners are
    # sampled by the bend and edge-rounding levels)
    tf = np.array(ep["side_profile_XZ"][0], dtype=np.float64)
    body |= {round(float(z), 6) for x, z in prof if z_bot + h + 1.0 < z < z_top - h - 1.0
             and abs(x - tf[0]) <= float(cr["top_front"]) + 1.0 and z >= tf[1] - float(cr["top_front"]) - 1.0}
    pl = ep.get("panel_loops", {})
    body |= {round(float(z), 6) for z in pl.get("Z", [])}
    zs = sorted(body)
    keep = [zs[0]]
    must = {round(float(z), 6) for z in pl.get("Z", [])} | {round(float(z), 6) for z in path[:, 1]}
    for z in zs[1:]:
        if z - keep[-1] >= 3.0 or z in must:
            if z - keep[-1] < 3.0 and keep[-1] not in must and len(keep) > 1:
                keep[-1] = z
            else:
                keep.append(z)
    if keep[-1] != round(z_top - h, 6):
        keep.append(round(z_top - h, 6))
    max_dz = float(c.get("max_dz", 75.0))
    filled = [keep[0]]
    for z in keep[1:]:
        gap = z - filled[-1]
        if gap > max_dz:
            k = int(math.ceil(gap / max_dz))
            filled += [filled[-1] + gap * i / k for i in range(1, k)]
        filled.append(z)
    lev += [(z, h, 0.0) for z in filled]
    for phi in (45.0, 80.0):
        a = math.radians(phi)
        lev.append((z_top - h + h * math.sin(a), h * math.cos(a), h * (1.0 - math.cos(a))))

    # ---- columns: K interior points per face
    fixed = [float(x) for x in pl.get("X", [])]
    K = int(c.get("columns", 6))
    n_end = int(c.get("end_segs", 6))
    zf0, zf1 = float(c.get("panel_blend_Z", [650.0, 700.0])[0]), float(c.get("panel_blend_Z", [650.0, 700.0])[1])

    def columns(xa, xb, z):
        frac = [xa + (xb - xa) * (i + 1) / (K + 1) for i in range(K)]
        if not fixed:
            return frac
        # upper plate: one column between the front and the panel, the panel's two loops with K - 4 even columns between
        # them, one column between the panel and the trailing edge
        n_mid = K - 4
        up = [0.5 * (xa + fixed[0])] + [fixed[0] + (fixed[-1] - fixed[0]) * i / (n_mid + 1) for i in range(n_mid + 1)] \
            + [fixed[-1], 0.5 * (fixed[-1] + xb)]
        w = min(1.0, max(0.0, (z - zf0) / (zf1 - zf0)))
        w = w * w * (3.0 - 2.0 * w)
        return [(1.0 - w) * f + w * u for f, u in zip(frac, up)]

    rings = []
    ang_f = np.linspace(0.5 * math.pi, 1.5 * math.pi, n_end + 1)
    ang_r = np.linspace(1.5 * math.pi, 2.5 * math.pi, n_end + 1)
    for z, hh, ins in lev:
        x0, x1 = _x_range(prof, min(max(z, z_bot + 1e-3), z_top - 1e-3))
        x0, x1 = x0 + ins, x1 - ins
        xf, xr = x0 + hh, x1 - hh
        yc = y_at(z)
        cols = columns(xf, xr, z)
        pts = [(xf + hh * math.cos(a), yc + hh * math.sin(a)) for a in ang_f]
        pts += [(x, yc - hh) for x in cols]
        pts += [(xr + hh * math.cos(a), yc + hh * math.sin(a)) for a in ang_r]
        pts += [(x, yc + hh) for x in reversed(cols)]
        P = np.array(pts)
        rings.append(np.stack([P[:, 0], P[:, 1], np.full(len(P), z)], axis=1))
    res = W.loft_fast(np.array(rings), apex=n_end // 2, region=reg.REGION["endplate"], src=NAME + ":endplate")
    res.mesh.cn = None  # angle-based normals: flat faces stay flat, the rounds and bends shade smooth
    # D5-REVISED template v3: the OUTER face is the endplate slot (red in C), the inner FLAT face the lower band (navy
    # in C). W2 gate fix r1 (realism r1, minor 'RW endplate edge paint'): the split ran along the LE and TE apex loops,
    # so seen from behind each full-round edge showed a red half beside a navy half along the whole height (double
    # piping). The full-round LE and TE now belong wholly to the outer slot and the two-tone split falls on the inner
    # face's tangent loops (ring points n_end and n_end + K + 1), i.e. exactly on the inner edge line
    j_in0 = n_end
    j_in1 = n_end + K + 1
    res.mesh.set((res.fj >= j_in0) & (res.fj < j_in1), region=reg.REGION["prow"])
    return res.mesh


def endplate_lod12(rw, lod):
    """LOD1 / LOD2: ONE closed shell lofted up Z through thin X-Y rectangles whose X range is the side profile at that
    height and whose Y follows the dog-leg (W0-D; C3.11.2 d: the bends are R110 arcs on the centre line)."""
    ep = rw["endplate"]
    prof = [tuple(p) for p in ep["side_profile_XZ"]]
    k0, k1 = ep["knee_Z"]
    t = float(ep["thick"])
    zs_prof = sorted({float(z) for _, z in prof})
    z_bot, z_top = zs_prof[0], zs_prof[-1]
    zs = sorted(set([z_bot, z_top, float(k0), float(k1)] + zs_prof + list(np.linspace(z_bot, z_top, 4))))
    path, _, _ = _dogleg(ep, 3 if lod == 1 else 0)
    zs_all = sorted(set(zs) | {round(float(z), 6) for z in path[:, 1] if z_bot <= z <= z_top})
    zs = [zs_all[0]]
    for z in zs_all[1:]:  # drop near-duplicate levels (no sliver rings)
        if z - zs[-1] >= 0.5:
            zs.append(z)
    zs[-1] = zs_all[-1]

    def y_at(z):
        return float(np.interp(z, path[:, 1], path[:, 0]))

    rings = []
    for z in zs:
        x0, x1 = _x_range(prof, min(max(z, z_bot + 0.01), z_top - 0.01))
        x0, x1 = x0 - 0.5, x1 + 0.5  # 0.5 mm proud so the side view covers the RS boundary samples
        y = y_at(z)
        rings.append([(x0, y - t / 2, z), (x1, y - t / 2, z), (x1, y + t / 2, z), (x0, y + t / 2, z)])
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["endplate"], src=NAME + ":endplate")
    res.mesh.set(res.fj == 0, region=reg.REGION["prow"])  # the inner face (template v3: outer red, inner navy in C)
    return res.mesh


# ==================================================================== build
def build(ctx, lod):
    rw = ctx.spec.d["rear_wing"]
    r = reg.res(NAME, lod)
    ep = rw["endplate"]
    y_ep = 0.5 * (ep["section_Y"]["upper"][0] + ep["section_Y"]["upper"][1])
    flap_max = float(rw["elements"][1]["span"][1])
    stub0, stub1 = float(rw["fixed_tips_Y"][0]), y_ep
    out = []
    # ---------------- el1 across the span into the endplates (symmetric stations)
    n1 = lod_pts(rw, lod, 0)
    if lod == 0:
        yh = np.array(element_stations(rw, 0, n1, y_ep))
    else:
        yh = np.unique(np.concatenate([[0.0, 150.0], np.linspace(150.0, y_ep, max(r["span"] - 1, 2))]))
    ys1 = np.concatenate([-yh[:0:-1], yh])
    # template v3: the main plane is the lower band on both surfaces (C: "wing main-plane lower surfaces" navy)
    out.append(("body", _loft(_rings3d(rw, 0, n1, ys1), n1, reg.REGION["prow"], reg.REGION["prow"],
                              src=NAME + ":el1").mesh))
    # ---------------- flap (el2 + el3) out to Y 532.5 (C3.11.7 a: all of it inboard of 530, none outboard of 535), part id 3;
    # fixed stubs from the flap end (touching it in Corner Mode) into the endplate. Shading is continuous across the split.
    flap_parts, stub_parts = [], []
    for k in (1, 2):
        n = lod_pts(rw, lod, k)
        if lod == 0:
            fh = np.array(element_stations(rw, k, n, flap_max))
        else:
            fh = np.unique(np.concatenate([[0.0, 150.0], np.linspace(150.0, flap_max, max(r["span"] - 2, 2))]))
        ysf = np.concatenate([-fh[:0:-1], fh])
        flap_r = _rings3d(rw, k, n, ysf)
        stub_r = _rings3d(rw, k, n, [stub0, stub1])
        rf = _loft(flap_r, n, reg.REGION["blade"], reg.REGION["blade"], part=reg.PART["rw_flap"], src=NAME + ":flap")
        W.seam_normals(rf, [_mir(stub_r[1])] + flap_r + [stub_r[1]], 1, (0, 2 * n))
        rs = _loft(stub_r, n, reg.REGION["blade"], reg.REGION["blade"], src=NAME + ":stub")
        W.seam_normals(rs, [flap_r[-2]] + stub_r, 1, (0, 2 * n))
        flap_parts.append(rf.mesh)
        stub_parts.append(rs.mesh)
    out.append(("body", MeshData.merge(flap_parts)))
    out.append(("body", MeshData.merge(stub_parts).with_mirror()))
    ctx.anchors["rw_stack"] = {str(int(y)): stack_at(rw, y, SOLVE_PTS)[3]
                               for y in (0.0, 100.0, 150.0, 200.0, 300.0, 400.0, 500.0, flap_max, stub1)}

    # ---------------- dog-leg endplates (endplate region)
    parts = [endplate_lod0(rw) if lod == 0 else endplate_lod12(rw, lod)]
    if lod < 2:
        # pylons (carbon): the top edge runs along el1's mean line (buried in the main plane, so the pylon never shows
        # above el1: C3.11.6 c); root inside the crash structure. LOD0: streamlined blades (W1).
        py = rw["pylons"]
        (l0, l1), (t0, t1) = py["le"], py["te"]
        e1r = stack_at(rw, float(py["Y"]), SOLVE_PTS)[0]
        i_le = int(np.argmin(e1r[:, 0]))
        upper, lower = e1r[:i_le + 1][::-1], e1r[i_le:]  # both LE -> TE

        def z_mid(x):
            return 0.5 * (np.interp(x, upper[:, 0], upper[:, 1]) + np.interp(x, lower[:, 0], lower[:, 1]))

        if lod == 0:
            z0, z1 = float(l0[1]), float(l1[1])
            n_lev = max(2, int(math.ceil((z1 - z0) / float(_lod0(rw).get("max_step", 75.0)))) + 1)
            levels = []
            for zz in np.linspace(z0, z1, n_lev):
                f = (zz - z0) / (z1 - z0)
                levels.append((zz, l0[0] + f * (l1[0] - l0[0]), t0[0] + f * (t1[0] - t0[0])))
            pyl = W.blade_z(levels, float(py["Y"]), float(py["thick"]), r_te=float(py.get("r_te", 2.0)),
                            top_z=z_mid, wedge=py.get("wedge"), region=reg.REGION["carbon"], src=NAME + ":pylons")
            if py.get("wedge") is not None:  # gate fix r2: the flat sides shade flat (planar parallelogram quads)
                un, _c, _a = pyl.unit_normals()
                pyl.lock_flat_normals(np.abs(un[:, 1]) > 0.999)
            parts.append(pyl)
        else:
            top = [(float(x), float(z_mid(x))) for x in np.linspace(l1[0], t1[0], 6)]
            parts.append(plate_xz([tuple(l0)] + top + [tuple(t0)], py["Y"], py["thick"],
                                  region=reg.REGION["carbon"], src=NAME + ":pylons"))
    out.append(("body", MeshData.merge(parts).with_mirror()))
    if lod < 2:
        br = rw["brace"]
        if lod == 0 and "chord" in br:
            y0, y1 = (float(v) for v in br["Y"])
            n_st = max(2, int(math.ceil((y1 - y0) / float(_lod0(rw).get("max_step", 75.0)))) + 1)
            out.append(("body", W.blade_y(np.linspace(y0, y1, n_st), float(br["X"]), float(br["Z"]), float(br["chord"]),
                                          float(br["thick"]), r_te=float(br.get("r_te", 2.0)),
                                          region=reg.REGION["carbon"], src=NAME + ":brace")))
        else:
            out.append(("body", cylinder((br["X"], br["Y"][0], br["Z"]), (br["X"], br["Y"][1], br["Z"]), br["d"] / 2.0,
                                         segments=12 if lod == 0 else 6, region=reg.REGION["carbon"],
                                         src=NAME + ":brace")))
        # endplate lights on the trailing edge of the upper plate (ids 3 right / 2 left). W1: their src tag no longer
        # starts with "rear_wing": the validator's part resolver took them for the whole "rear_wing" part (BUDGET.BREAKDOWN
        # counted 24 triangles, REG.RW.FLAP_SPAN counted the lamp vertices as the fixed tips)
        el = rw["endplate_light"]
        (ax, az), (bx, bz) = ep["side_profile_XZ"][1], ep["side_profile_XZ"][2]  # TE line (4145, 875) -> (4030, 305)

        def te_x(z):
            return ax + (z - az) * (bx - ax) / (bz - az)

        z0, z1 = el["Z"]
        # W1 gate fix (realism r1: the lamp stood proud of the endplate's trailing edge as a separate plate): sunk flush -
        # 1 mm narrower than the plate (inside both faces) and its rear face `flush_dx` behind the TE line, where the
        # plate's full-round edge still covers its sides
        fdx = float(el.get("flush_dx", -2.0))
        w_l = min(float(el["w"]), float(ep["thick"]) - 1.0) if "flush_dx" in el else float(el["w"])
        lp = [(te_x(z0) - 10.0, z0), (te_x(z0) - fdx, z0), (te_x(z1) - fdx, z1), (te_x(z1) - 10.0, z1)]
        light = plate_xz(lp, y_ep, w_l, part=reg.LIGHT["endplate_r"], src="lights:rw_endplate_lamp")
        left = light.mirrored_y(swap_part_ids=False)
        left.part[:] = reg.LIGHT["endplate_l"]
        out.append(("lights", MeshData.merge([light, left])))
    ctx.anchors["rw_hinge_fia"] = [float(rw["hinge"]["X"]), 0.0, float(rw["hinge"]["Z"])]
    return out
