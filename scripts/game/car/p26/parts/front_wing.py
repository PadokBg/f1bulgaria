"""Front wing (active): el1 main plane, el2 + el3 flap per side (part ids 2 right / 1 left), endplates, footplates,
pylons (spec 1.3 "Front wing").

Per span station the 2D stack is solved as regs_check.py does: el1's lowest point 3 mm over the RV-FW-PROFILES floor
(dihedral 60 -> 115; W1: the floor's Y 100 kink is blended, el1_floor), its LE on the RS-FW-SECTION plane; el2 and
el3 sit above-behind the element ahead with the slot measured from its upper surface. W1: the stack is solved ONCE per
station at a fixed resolution (SOLVE_PTS) and every LOD samples its sections from that solve, so the element positions,
the Primary Axis and the anchors no longer depend on the LOD. Flaps are built in Corner Mode. The Primary Axis is derived
from el2 (15 mm behind its LE on the camber line at Points A / B, design hinge.A_Y / B_Y). The flaps span the centreline
(W0-C); the nose underside arches over them.

W1 form (LOD0): error-driven span stations per element (design lod0: tol, te_tol for el3's trailing edge, the plan curve
of C3.10.1 l), the fixed centre portion of el2 / el3 is ONE loft across the centreline whose rings turn from Y-sections
to the A-plane, shading is continuous across the rotation planes (_wing.seam_normals), the endplate and footplates are
rounded plates with gridded faces (thin footplates, the outer one swept up), the pylons are streamlined blades.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, extrude, plate_xz
from ..section import airfoil_ring, naca4_inverted
from ..spec import interp
from . import _wing as W

NAME = "front_wing"
P_CAMBER = 0.4  # camber position used by regs_check.py for all FW elements
SOLVE_PTS = 24  # resolution of the slot solve (all LODs share its element positions)


def lower_bound(fw, y):
    lb = fw["lower_bound_Z"]
    return interp(lb["Y"], lb["Z"], abs(y))


def el1_floor(fw, y):
    """The line el1's lowest point sits 3 mm above: the RV-FW-PROFILES floor, with its Y 100 kink (flat centre -> 55 mm
    dihedral) replaced by a tangent parabola lying on or above it (design el1_floor_blend; W1: the kink was a crease
    across the main plane)."""
    fb = fw.get("el1_floor_blend")
    lb = fw["lower_bound_Z"]
    if not fb:
        return lower_bound(fw, y)
    (_, yk, y1), (z0, _, z1) = lb["Y"], lb["Z"]
    return W.kink_blend(y, float(yk), float(fb["half_width"]), float(z0), (float(z1) - float(z0)) / (float(y1) - float(yk)))


def le_x(fw, y):
    """el1 leading edge X at |y|: on the RS-FW-SECTION plane, with the plane's Y 100 corner rounded by a plan arc of
    radius le_line.blend_r (W0-D, C3.10.1 l: the trailing-edge curve must be tangent continuous, R >= 200). The arc
    lies behind the plane (the corner of a convex region is cut from inside), so el1 stays in RV-FW-PROFILES."""
    ll = fw["le_line"]
    ay = abs(float(y))
    R = float(ll.get("blend_r", 0.0))
    ys, xs = ll["Y"], ll["X"]
    if R <= 0.0:
        return interp(ys, xs, ay)
    yc, xc = float(ys[1]), float(xs[1])  # the plane's corner (Y 100, X -1250)
    slope = (float(xs[2]) - xc) / (float(ys[2]) - yc)
    th = math.atan(slope)
    t = R * math.tan(0.5 * th)
    y0 = yc - t
    y1 = y0 + R * math.sin(th)
    if ay <= y0:
        return xc
    if ay >= y1:
        return xc + slope * (ay - yc)
    return xc + R - math.sqrt(max(R * R - (ay - y0) ** 2, 0.0))


_STACK_CACHE = {}
TOP_MARGIN = 5.0  # regs_check.py keeps the Corner-Mode stack 5 mm under the RV-FW-PROFILES ceiling
SCALE_STEP = 20.0  # W0-D: grid on which the ramped AoA scale is checked against the per-station solve


def upper_bound(fw, y):
    ub = fw["upper_bound_Z"]
    return interp(ub["Y"], ub["Z"], abs(y))


def _raw_scale(fw, y):
    """Largest AoA scale in [0, 1] for el2 / el3 whose Corner-Mode stack top stays TOP_MARGIN under the RV ceiling at
    |y| (bisection). s < 1 inside Y ~80 (Z 200 centre ceiling) and outboard of Y ~640 (the dihedral meets the falling
    ceiling, 275 at Y 675)."""
    ceiling = upper_bound(fw, y) - TOP_MARGIN
    if _solve(fw, y, 1.0)["top"] <= ceiling:
        return 1.0
    lo_s, hi_s = 0.0, 1.0
    for _ in range(14):
        mid = 0.5 * (lo_s + hi_s)
        if _solve(fw, y, mid)["top"] <= ceiling:
            lo_s = mid
        else:
            hi_s = mid
    return lo_s


def _smoothstep(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3.0 - 2.0 * t)


def flap_scale(fw, y):
    """AoA scale for el2 / el3 at |y| (W0-D, C3.10.1 l): the per-station solve (_raw_scale) drops from 1 over ~80 mm at
    the centre and ~35 mm at the tip, which bends the trailing-edge line at R ~80. The design ramps it instead with
    smoothsteps over longer runs (flap_aoa_scale.centre_Y_end / tip_Y_start) - flattening a little more than
    needed, never less: every value is checked against the solve on a SCALE_STEP grid."""
    key = ("s", round(abs(float(y)), 6), id(fw))
    if key in _STACK_CACHE:
        return _STACK_CACHE[key]
    fkey = ("s_par", id(fw))
    span = float(fw["span_half"])
    cfg = fw.get("flap_aoa_scale") or {}
    if fkey not in _STACK_CACHE:
        s0, s_tip = _raw_scale(fw, 0.0), _raw_scale(fw, span)
        par = (s0, s_tip, float(cfg.get("centre_Y_end", 250.0)), float(cfg.get("tip_Y_start", 475.0)))
        _STACK_CACHE[fkey] = par
        # W1: the stack top rises with s, so "ramp <= solved scale" is "the stack at the ramped s fits": one solve per
        # grid point instead of a 14-step bisection
        for g in list(np.arange(0.0, span, SCALE_STEP)) + [span]:
            got = _ramped(par, span, g)
            top, ceiling = _solve(fw, g, got)["top"], upper_bound(fw, g) - TOP_MARGIN
            if top > ceiling + 1e-6:
                raise ValueError(f"front_wing.flap_aoa_scale ramps too little at Y {g}: s {got:.4f} puts the Corner-Mode "
                                 f"top at {top:.2f} > {ceiling:.1f}")
    s = _ramped(_STACK_CACHE[fkey], span, abs(float(y)))
    _STACK_CACHE[key] = s
    return s


def _ramped(par, span, ay):
    s0, s_tip, y_end, y_tip = par
    s = 1.0
    if ay < y_end:
        s = min(s, s0 + (1.0 - s0) * _smoothstep(ay / y_end))
    if ay > y_tip:
        s = min(s, 1.0 - (1.0 - s_tip) * _smoothstep((ay - y_tip) / (span - y_tip)))
    return s


def tip_setback(fw, y):
    """W1: el1's leading edge eases back from RS-FW-SECTION over the last `from_Y` .. span_half (design le_line.tip_setback;
    the chord shrinks with it, so el1's trailing edge - and the flaps placed behind it - stay put). On the plane, el1's
    tip LE (X -1034.4) could never sit inside the endplate's rounded front edge, which is behind the same plane
    (C3.10.9: no profile surface outboard of the endplate)."""
    ts = fw["le_line"].get("tip_setback")
    if not ts:
        return 0.0
    y0, span = float(ts["from_Y"]), float(fw["span_half"])
    return float(ts["mm"]) * _smoothstep((abs(float(y)) - y0) / (span - y0))


def span_law(ay, law):
    """A smooth spanwise weight (W1 gate fix): 0 inboard of Y[0], smoothstep up to 1 at Y[1], 1 to Y[2], smoothstep to
    `end` at Y[3] (the tip). No law -> 0."""
    if not law:
        return 0.0
    y0, y1, y2, y3 = (float(v) for v in law["Y"])
    end = float(law.get("end", 0.0))
    if ay <= y0:
        return 0.0
    if ay < y1:
        return _smoothstep((ay - y0) / (y1 - y0))
    if ay <= y2:
        return 1.0
    if ay < y3:
        return 1.0 + (end - 1.0) * _smoothstep((ay - y2) / (y3 - y2))
    return end


def _chords(fw, ay):
    """Element chords at |y|: linear centre -> tip, plus (W1 gate fix, realism r1: near-constant-chord flaps read as
    flat planks) each element's chord_bulge (mm x span_law): the flaps grow outboard into the room the RV-FW-PROFILES
    rear limit leaves (X -475 from Y 440), so their trailing edge curves back in plan."""
    f = ay / fw["span_half"]
    c = [el["chord"][0] + f * (el["chord"][1] - el["chord"][0])
         + float((el.get("chord_bulge") or {}).get("mm", 0.0)) * span_law(ay, el.get("chord_bulge")) for el in fw["elements"]]
    c[0] -= tip_setback(fw, ay) / math.cos(math.radians(fw["elements"][0]["aoa_deg"]))
    return c


def twist(el, ay):
    """Extra flap AoA (deg) at |y|: el.aoa_twist.deg x span_law (W1 gate fix: the flaps twist up over the mid-span, where
    the Corner-Mode stack has 30-45 mm under the RV ceiling; at the centre and the tip the ceiling already flattens them)."""
    tw = el.get("aoa_twist")
    return float(tw["deg"]) * span_law(ay, tw) if tw else 0.0


def _solve(fw, y, s):
    """The element placement at |y| for AoA scale s, at the solve resolution: el1 LE / shift, el2 / el3 LEs (slot
    solver), the hinge point and the stack top. Memoised."""
    ay = abs(float(y))
    key = ("solve", round(ay, 6), round(float(s), 12), id(fw))
    if key in _STACK_CACHE:
        return _STACK_CACHE[key]
    e1, e2, e3 = fw["elements"]
    c1, c2, c3 = _chords(fw, ay)
    n = SOLVE_PTS
    x0 = le_x(fw, ay) + tip_setback(fw, ay)
    _, lo = naca4_inverted(c1, e1["camber"], P_CAMBER, e1["thickness"], e1["aoa_deg"], (x0, 0.0), n=n)
    shift = el1_floor(fw, ay) + 3.0 - lo[:, 1].min()
    up1, _ = naca4_inverted(c1, e1["camber"], P_CAMBER, e1["thickness"], e1["aoa_deg"], (x0, shift), n=n)
    a2d, a3d = e2["aoa_deg"] * s + twist(e2, ay), e3["aoa_deg"] * s + twist(e3, ay)
    le2 = W.place_next_fast(up1, up1[:, 0].max(), c2, e2["camber"], P_CAMBER, e2["thickness"], a2d, e2["overlap"], e2["slot"])
    up2, _ = naca4_inverted(c2, e2["camber"], P_CAMBER, e2["thickness"], a2d, le2, n=n)
    le3 = W.place_next_fast(up2, up2[:, 0].max(), c3, e3["camber"], P_CAMBER, e3["thickness"], a3d, e3["overlap"], e3["slot"])
    up3, _ = naca4_inverted(c3, e3["camber"], P_CAMBER, e3["thickness"], a3d, le3, n=n)
    out = {"x0": x0, "shift": float(shift), "a2": a2d, "a3": a3d, "le2": le2, "le3": le3,
           "hinge": camber_point(c2, e2["camber"], P_CAMBER, a2d, le2, 15.0),
           "top": float(max(up1[:, 1].max(), up2[:, 1].max(), up3[:, 1].max())), "s": s}
    _STACK_CACHE[key] = out
    return out


def stack_at(fw, y, n):
    """(ring1, ring2, ring3, meta) at |y| in FIA (X, Z), sampled at n points per surface from the station's solve."""
    ay = abs(float(y))
    key = (round(ay, 6), int(n), id(fw))
    if key in _STACK_CACHE:
        return _STACK_CACHE[key]
    s = flap_scale(fw, ay)
    sv = _solve(fw, ay, s)
    e1, e2, e3 = fw["elements"]
    c1, c2, c3 = _chords(fw, ay)
    up1, lo1 = naca4_inverted(c1, e1["camber"], P_CAMBER, e1["thickness"], e1["aoa_deg"], (sv["x0"], sv["shift"]), n=n)
    up2, lo2 = naca4_inverted(c2, e2["camber"], P_CAMBER, e2["thickness"], sv["a2"], sv["le2"], n=n)
    up3, lo3 = naca4_inverted(c3, e3["camber"], P_CAMBER, e3["thickness"], sv["a3"], sv["le3"], n=n)
    meta = {"le2": sv["le2"].tolist(), "le3": sv["le3"].tolist(), "hinge": sv["hinge"], "top": round(sv["top"], 1),
            "flap_aoa_scale": s, "ceiling": round(upper_bound(fw, ay), 1)}
    _STACK_CACHE[key] = (airfoil_ring(up1, lo1), airfoil_ring(up2, lo2), airfoil_ring(up3, lo3), meta)
    return _STACK_CACHE[key]


def camber_point(c, m, p, aoa_deg, le, dist):
    """Point `dist` mm behind the LE on the (inverted) CAMBER line. The spec's "15 mm behind the el2 LE along the
    chord" read on the straight chord line lies ~0.9 mm OUTSIDE el2 (8 % camber at 16 deg); C3.10.10 f/g want the
    Primary Axis points inside el2, so the generator takes the camber-line point (4.4 mm inside)."""
    a = math.radians(aoa_deg)
    u = np.array([math.cos(a), math.sin(a)])
    nrm = np.array([-math.sin(a), math.cos(a)])
    x = dist / c
    yc = m / p ** 2 * (2 * p * x - x * x) if x < p else m / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x - x * x)
    P = np.asarray(le, dtype=np.float64) + x * c * u - yc * c * nrm
    return (float(P[0]), float(P[1]))


def _lod0(fw):
    return fw.get("lod0") or {}


def lod_pts(fw, lod, k):
    """Points per airfoil surface of element k at this LOD (LOD0 from the design, W1; LOD1/2 from the registry)."""
    if lod == 0 and "pts" in _lod0(fw):
        p = _lod0(fw)["pts"]
        return int(p[k] if isinstance(p, (list, tuple)) else p)
    return max(4, reg.res(NAME, lod)["pts"])


def element_stations(fw, k, n):
    """LOD0 span stations (0 .. span_half) of element k: error-driven (_wing.adaptive_stations) on the Y-sections; el3's
    trailing edge (the rearmost points, C3.10.1 l) gets the tighter te_tol so its plan curve stays tangent-continuous
    at the tessellation scale."""
    key = ("stations", k, int(n), id(fw))
    if key not in _STACK_CACHE:
        c = _lod0(fw)
        span = float(fw["span_half"])
        tol_pts = {0: c.get("te_tol", 0.12), 2 * n: c.get("te_tol", 0.12)} if k == 2 else None
        _STACK_CACHE[key] = W.adaptive_stations(lambda y: stack_at(fw, y, n)[k], 0.0, span, float(c.get("max_step", 75.0)),
                                                float(c.get("tol", 0.3)), float(c.get("grid", 5.0)), tol_pts)
    return _STACK_CACHE[key]


def _span_loft(rings2d, ys, region_up, region_lo, n, part=0, src=""):
    rings = [np.stack([r[:, 0], np.full(len(r), y), r[:, 1]], axis=1) for r, y in zip(rings2d, ys)]
    res = W.loft_fast(np.array(rings), apex=n, sharp_j=(0, 2 * n), region=region_up, part=part, src=src)
    m = res.mesh
    m.set((res.fj >= n) & (res.fj >= 0), region=region_lo)
    return m


def _loft3d(rings, n, region, part=0, src=""):
    """A closed loft through 3D airfoil rings (the tilted flap pieces); returns the LoftResult."""
    return W.loft_fast(np.array(rings), apex=n, sharp_j=(0, 2 * n), region=region, part=part, src=src)


def _piece_stations(y0, y1, n_min, pitch):
    """Interior Y stations strictly between y0 and y1 (both ends are separate rings), about `pitch` apart."""
    k = max(n_min, int(math.ceil((y1 - y0) / pitch)) - 1)
    return list(np.linspace(y0, y1, k + 2)[1:-1])


def cyl_x(z, clearance=8.0, fw=None):
    c = fw["tyre_clearance_cylinder"]
    r = c["d"] / 2.0
    return c["centre_XZ"][0] - math.sqrt(max(r * r - (z - c["centre_XZ"][1]) ** 2, 0.0)) - clearance


def _mir(r):
    return np.asarray(r) * np.array([1.0, -1.0, 1.0])


# ==================================================================== endplate, footplates, pylons
def endplate_outline(fw, lod):
    """Side profile (X, Z) of the endplate, CCW: front-bottom, rear-bottom, up the trailing edge (the Ø925 tyre-clearance
    cylinder minus 8), the flat top, the knee, the sloped top edge to the front. Returns (outline, patch, radii, segs)."""
    ep = fw["endplate"]
    top = [tuple(p) for p in ep["top_edge"]["points_XZ"]]  # front-top, knee, rear-top
    z_bot = float(fw["inner_footplate"]["Z"][0])
    n_te = int(ep.get("te_points", 6)) if lod == 0 else 3
    te = [(cyl_x(z, fw=fw), z) for z in np.linspace(z_bot, top[-1][1], n_te)]
    fx = float(ep["front_X"])
    pts = [(fx, z_bot)] + te + [top[1], top[0]]
    cr = ep.get("corner_radii", {})
    r_fb, r_rb, r_rt = cr.get("front_bottom", 12.0), cr.get("rear_bottom", 12.0), cr.get("rear_top", 12.0)
    r_knee, r_ft = cr.get("knee", 12.0), cr.get("front_top", 12.0)
    radii = [r_fb, r_rb] + [0.0] * (n_te - 2) + [r_rt, r_knee, r_ft]
    segs = [2, 2] + [0] * (n_te - 2) + [2, 3, 4]
    patch = [0, 1, n_te, n_te + 2]
    return np.array(pts, dtype=np.float64), patch, radii, segs


def _plate_quad(front_fn, x_rear, y0, y1, corner_r):
    """Plan outline (X, Y) of a footplate: front edge x = front_fn(y), rear edge x = x_rear; CCW in (X, Y)."""
    return np.array([(front_fn(y0), y0), (x_rear, y0), (x_rear, y1), (front_fn(y1), y1)], dtype=np.float64)


def build_endplate(fw, lod):
    ep = fw["endplate"]
    y0 = float(ep["Y"])
    if lod == 0:
        outline, patch, radii, segs = endplate_outline(fw, 0)
        return W.rounded_plate(outline, patch, float(ep["thick"]), float(ep.get("edge_r", 5.0)), radii, segs,
                               lambda a, b, c: np.stack([a, y0 + c, b], axis=1),
                               max_edge=float(_lod0(fw).get("plate_max_edge", 80.0)), level_segs=3,
                               region=reg.REGION["endplate"], src=NAME + ":endplate")
    outline, _, _, _ = endplate_outline(fw, lod)
    return plate_xz([tuple(p) for p in outline], y0, ep["thick"], region=reg.REGION["endplate"], src=NAME + ":endplate")


def build_footplates(fw, lod):
    """Inner footplate: a flat 12 mm plate under the wing tip (Y 640-750, Z 80-92). Outer footplate: a 12 mm plate swept
    up outboard (mid-surface Z 86 at Y 750 -> 150 at the tip, a plane: no concave radius, C3.10.3 e), its thickness
    normal to the plane so the full-round edges stay R6 (C3.10.3 d). Rear faces at the design X_rear (the steered front
    tyre sets them, not the Ø925 clearance cylinder), never behind the cylinder + 1 at the plate's top; fronts on
    RS-FW-SECTION (inner) / the design plan front edge (outer)."""
    ifp, ofp = fw["inner_footplate"], fw["outer_footplate"]
    out = []
    # ---- inner
    (iy0, iy1), (iz0, iz1) = ifp["Y"], ifp["Z"]
    t_i = float(iz1) - float(iz0)
    zc_i = 0.5 * (float(iz0) + float(iz1))
    xr_i = min(float(ifp.get("X_rear", 0.0)), cyl_x(float(iz1), clearance=1.0, fw=fw))
    front_i = lambda y: -1250.0 + 0.375 * (y - 100.0) + 2.0  # noqa: E731  RS-FW-SECTION plane + 2
    poly_i = _plate_quad(front_i, xr_i, float(iy0), float(iy1), 0.0)
    # ---- outer (a tilted plane through the inboard edge at mid Z z_in, rising to z_tip at the tip)
    (fx0, fy0), (fx1, fy1) = ofp["plan_front_edge"]
    oy0, oy1 = float(ofp["Y"][0]), float(ofp["Y"][1])
    z_in, z_tip = (float(v) for v in ofp["mid_Z"])
    t_o = float(ofp["thick"])
    th = math.atan2(z_tip - z_in, oy1 - oy0)
    ct, st = math.cos(th), math.sin(th)
    er_o = float(ofp.get("edge_r", 6.0))
    b0 = er_o / ct - er_o + 0.5  # the rounded inboard edge stays outboard of Y 750 (RV-FWEP-OFP) after the tilt
    z_top = z_tip + 0.5 * t_o * ct + er_o * st
    xr_o = min(float(ofp.get("X_rear_plate", 0.0)), cyl_x(z_top, clearance=1.0, fw=fw))

    def front_o(y):
        return fx0 + (y - fy0) * (fx1 - fx0) / (fy1 - fy0)

    L = (oy1 - oy0) / ct  # the plate's length along its tilted span direction
    poly_o = np.array([(front_o(oy0 + b0 * ct), b0), (xr_o, b0), (xr_o, L), (front_o(oy1), L)], dtype=np.float64)

    def to3d_o(a, b, c):
        return np.stack([a, oy0 + b * ct - c * st, z_in + b * st + c * ct], axis=1)

    if lod == 0:
        me = _lod0(fw).get("footplate_max_edge", _lod0(fw).get("plate_max_edge", 80.0))
        # W2 gate fix r2 (realism r2, major 'footplate joint'): the corners at the Y 750 joint (vertices 2, 3) take
        # their own, smaller plan radius, so the notch the two plates' rounded corners left there shrinks with it
        r_i = float(ifp.get("corner_r", 12.0))
        r_ob = float(ifp.get("corner_r_joint", r_i))
        # W2 gate fix r3 (realism r3, major 'footplate joint'): with outer_footplate.blend.butt_joint the inner plate
        # is cut square along its Y 750 edge (edge 2: vertex 2 (rear, Y 750) -> 3 (front, Y 750)) to meet the outer one
        butt = bool((ofp.get("blend") or {}).get("butt_joint"))
        out.append(W.rounded_plate(poly_i, [0, 1, 2, 3], t_i, float(ifp.get("edge_r", 6.0)),
                                   [r_i, r_i, r_ob, r_ob], [int(ifp.get("corner_segs", 2))] * 4,
                                   lambda a, b, c: np.stack([a, b, zc_i + c], axis=1), max_edge=me,
                                   square_edges=(2,) if butt else (),
                                   region=reg.REGION["endplate"], src=NAME + ":inner_footplate"))
        if ofp.get("blend"):
            out += blended_footplate(fw, ofp, front_i, xr_i, zc_i, t_i, me)
        else:
            out.append(W.rounded_plate(poly_o, [0, 1, 2, 3], t_o, er_o, [ofp.get("corner_r", 12.0)] * 4,
                                       [int(ofp.get("corner_segs", 4))] * 4, to3d_o, max_edge=me,
                                       region=reg.REGION["endplate"], src=NAME + ":outer_footplate"))
    else:
        out.append(extrude(poly_i, -0.5 * t_i, 0.5 * t_i, lambda a, b, c: np.stack([a, b, zc_i + c], axis=1),
                           region=reg.REGION["endplate"], src=NAME + ":inner_footplate"))
        out.append(extrude(poly_o, -0.5 * t_o, 0.5 * t_o, to3d_o, region=reg.REGION["endplate"],
                           src=NAME + ":outer_footplate"))
    return out


def _bend_curve(bl, y0, z0, y_tip):
    """The outer footplate's mid-surface section (design outer_footplate.blend): level for flat_b, an arc of bend_r over
    bend_deg, then straight to Y y_tip. Returns (b_end, b_arc, fn(b) -> (y, z, phi)); b = arc length from Y y0."""
    bf, R, th = float(bl["flat_b"]), float(bl["bend_r"]), math.radians(float(bl["bend_deg"]))
    y_arc = y0 + bf + R * math.sin(th)
    z_arc = z0 + R * (1.0 - math.cos(th))
    b_arc = bf + R * th
    b_end = b_arc + (y_tip - y_arc) / math.cos(th)

    def at(b):
        b = np.asarray(b, dtype=np.float64)
        phi = np.clip((b - bf) / R, 0.0, th)
        y = np.where(b <= bf, y0 + b, np.where(b <= b_arc, y0 + bf + R * np.sin(phi), y_arc + (b - b_arc) * math.cos(th)))
        z = np.where(b <= bf, z0, np.where(b <= b_arc, z0 + R * (1.0 - np.cos(phi)), z_arc + (b - b_arc) * math.sin(th)))
        return y, z, phi

    return b_end, b_arc, at


def blended_footplate(fw, ofp, front_i, xr_i, zc_i, t_i, max_edge):
    """W1 gate fix r1 (originality panel, major: the square footplate). LOD0 only (design outer_footplate.blend):
    - the outer footplate as one blended piece with the inner one: its mid-surface leaves the inner plate LEVEL and turns
      up through an R150 bend (convex from below; the concave side, from above, only inboard of Y 825: C3.10.4 d-f);
      its plan front edge continues the inner plate's (RS-FW-SECTION + 2) out to an R60 toe; its rear edge runs from
      the inner plate's X at Y 750 to X -421 at the tip (and never behind the tyre-clearance cylinder + 1);
    - the seam piece that combines the two plates (C3.10.6 Trim and Combination: one simply connected volume) where
      their full-round edges left a groove at Y 750 (a hair thinner and inset, so it only shows in the groove);
    - R10 fillets (C3.10.6: <= 10 between the components) along both faces of the endplate foot, tapered to nothing.
    Returns [MeshData]."""
    bl = ofp["blend"]
    t_o = float(ofp["thick"])
    er_o = float(ofp.get("edge_r", 6.0))
    y0, y_tip = float(ofp["Y"][0]), float(ofp["Y"][1])
    z0 = float(ofp["mid_Z"][0])
    b_end, b_arc, at = _bend_curve(bl, y0, z0, y_tip)
    butt = bool(bl.get("butt_joint"))
    # the rounded inboard edge stays 0.5 mm outboard of Y 750 (RV-FWEP-OFP); a butt joint (W2 gate fix r3) starts the
    # plate square 0.3 mm INSIDE the inner plate's square end at Y 750 (within the RV tolerance), so each square wall is
    # buried in the other plate - never a surface of the car (the radius clauses exempt buried vertices) - and the two
    # identical full-round sections overlap by 0.3 mm instead of meeting edge to edge; the start is level either way
    b0 = -0.3 if butt else 0.5
    xr0, xr1 = (float(v) for v in bl["rear_X"])

    def x_front(bb):
        y, _, _ = at(bb)
        return front_i(y)

    def x_rear(bb):
        y, z, phi = at(bb)
        lin = xr0 + (xr1 - xr0) * (y - y0) / (y_tip - y0)
        z_hi = z + 0.5 * t_o * np.cos(phi) + er_o * np.sin(phi)  # the plate's local top
        cyl = np.array([cyl_x(float(v), clearance=1.0, fw=fw) for v in np.atleast_1d(z_hi)])
        return np.minimum(lin, cyl)

    # b samples along the front / rear edges: the level start, through the bend, clear of the toe's tangent run
    step = float(bl["b_step"])
    toe_clear = float(bl["toe_r"]) * 0.9
    # (no vertex at the level run's end: it would sit inside the inboard corners' tangent runs and pinch their rounds;
    # the mesh vertices lie on the true mid-surface, the level run is one chord)
    bs = [b0] + [float(v) for v in np.linspace(float(bl["flat_b"]), b_arc, int(bl["bend_steps"]) + 1)[1:]]
    b = b_arc + step
    while b < b_end - toe_clear:
        bs.append(b)
        b += step
    bs = sorted(set(round(v, 6) for v in bs if v < b_end - toe_clear)) + [b_end]
    bs_a = np.array(bs)
    fr = np.atleast_1d(x_front(bs_a))
    rr = np.atleast_1d(x_rear(bs_a))
    n = len(bs)
    rear_pts = [(float(rr[i]), float(bs[i])) for i in range(n)]
    front_pts = [(float(fr[i]), float(bs[i])) for i in range(n)]
    # vertex order (CCW in (a, b)): 0 inboard-front, 1..n the rear edge (inboard-rear .. outboard-rear), n + 1 the
    # outboard-front toe, then the front edge back towards the start
    outline = [front_pts[0]] + rear_pts + list(reversed(front_pts[1:]))
    radii = [float(bl["inboard_r"]), float(bl["inboard_r"])] + [0.0] * (n - 2) + [float(bl["tip_rear_r"]),
                                                                                 float(bl["toe_r"])] + [0.0] * (n - 2)
    segs = [4, 4] + [0] * (n - 2) + [4, int(bl["toe_segs"])] + [0] * (n - 2)
    patch = [0, 1, n, n + 1]

    def to3d(a, bb, c):
        y, z, phi = at(bb)
        return np.stack([a, y - c * np.sin(phi), z + c * np.cos(phi)], axis=1)

    out = [W.rounded_plate(np.array(outline), patch, t_o, er_o, radii, segs, to3d, max_edge=max_edge,
                           square_edges=(0,) if butt else (), region=reg.REGION["endplate"], src=NAME + ":outer_footplate")]
    if butt:  # no seam filler: the two square ends meet flush
        return out + _foot_fillets(fw, bl, zc_i, t_i)
    # ---- seam piece over the groove / notch at Y 750: the plates' own stadium section (flat top and bottom, full-round
    # front and rear edges) lofted across Y ys0 -> ys1, `inset` smaller all round, so it is hidden wherever a plate is
    # and only fills the groove their full-round edges and R12 plan corners leave (top, bottom, front and rear)
    sm = bl["seam"]
    ys0, ys1 = (float(v) for v in sm["Y"])
    ins = float(sm["inset"])
    rs = 0.5 * t_i - ins
    k_s = int(sm.get("round_segs", 6))
    rings = []
    # W2 gate fix r1 (realism r1, major 'front_wing footplate edge'): the seam had rings at its two ends only - both
    # buried in the plates - so its visible middle (the notch between the plates' R12 plan corners) interpolated the
    # buried ends' baked AO and read as a dark gap with an end cap beside it. Rings every seam.step_mm put vertices out
    # in the notch (the AO bake sees them), and the inset shrinks so the filler's round runs on flush with the plates'
    step = float(sm.get("step_mm", ys1 - ys0))
    ys_seam = np.unique(np.concatenate([np.arange(ys0, ys1, step), [ys1]]))
    for yy in ys_seam:
        xf = front_i(yy) + ins
        xr = (xr_i if yy <= y0 else xr0 + (xr1 - xr0) * (yy - y0) / (y_tip - y0)) - ins
        ring = [(xf + rs - rs * math.sin(a), yy, zc_i + rs * math.cos(a)) for a in np.linspace(0.0, math.pi, k_s + 1)]
        ring += [(xr - rs + rs * math.sin(a), yy, zc_i - rs * math.cos(a)) for a in np.linspace(0.0, math.pi, k_s + 1)]
        rings.append(ring)
    out.append(loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["endplate"],
                    src=NAME + ":footplate_seam").mesh)
    return out + _foot_fillets(fw, bl, zc_i, t_i)


def _foot_fillets(fw, bl, zc_i, t_i):
    """R10 fillets along both faces of the endplate foot, on the inner plate's top (C3.10.6: <= 10 between the
    components), tapered to nothing at both ends."""
    out = []
    fl = bl["fillet"]
    ep = fw["endplate"]
    r = float(fl["r"])
    y_ep, h_ep = float(ep["Y"]), 0.5 * float(ep["thick"])
    z_top = zc_i + 0.5 * t_i
    xa, xb = (float(v) for v in fl["X"])
    tap = float(fl["taper"])
    xs = np.unique(np.concatenate([np.linspace(xa, xb, int(fl["stations"])), [xa + tap, xb - tap]]))
    k_arc = int(fl["arc_segs"])
    for sgn in (-1.0, 1.0):
        yf = y_ep + sgn * h_ep  # the endplate's face on this side
        rings = []
        for x in xs:
            u = min((x - xa) / tap, (xb - x) / tap, 1.0)
            rf = max(r * u * u * (3.0 - 2.0 * u), 0.4)
            ring = [(yf - sgn * 1.5, z_top - 1.5)]  # buried corner (inside the plate and the endplate)
            for a in np.linspace(0.0, 0.5 * math.pi, k_arc + 1):
                ring.append((yf + sgn * rf * (1.0 - math.sin(a)), z_top + rf * (1.0 - math.cos(a))))
            if sgn < 0:
                ring = [ring[0]] + ring[1:][::-1]  # the same winding on both faces
            rings.append([(float(x), yy, zz) for yy, zz in ring])
        out.append(loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["endplate"],
                        src=NAME + ":endplate_fillet").mesh)
    return out


def build_pylons(fw, lod, n):
    """Two pylons at Y +-100 from el1 into the nose, raked forward (LOD0: streamlined blades whose foot follows el1's
    mean line, buried in the main plane; LOD1: flat plates)."""
    py = fw["pylons"]
    px0, px1 = (float(v) for v in py["X"])
    y_p = float(py["Y"])
    r1 = stack_at(fw, y_p, n)[0]
    z_lo = float(r1[:, 1].max()) - 6.0
    z_hi = float(py.get("Z_top", 150.0))
    k = math.tan(math.radians(py["rake_fwd_deg"]))
    x_min = float(py.get("X_min", -1195.0))
    if lod == 0:
        i_le = int(np.argmin(r1[:, 0]))
        upper, lower = r1[:i_le + 1][::-1], r1[i_le:]

        def mean_z(x):
            return 0.5 * (np.interp(x, upper[:, 0], upper[:, 1]) + np.interp(x, lower[:, 0], lower[:, 1]))

        zs = np.linspace(z_lo, z_hi, 3)
        levels = [(z, max(px0 - (z - z_lo) * k, x_min), px1 - (z - z_lo) * k) for z in zs]
        blade = W.blade_z(levels, y_p, float(py["thick"]), r_te=float(py.get("r_te", 3.0)), n_le=7, n_line=1, n_te=3,
                          region=reg.REGION["carbon"], src=NAME + ":pylons")
        # the foot ring follows el1's mean line (buried in the main plane at every X, never floating over its surface)
        foot = np.abs(blade.v[:, 2] - z_lo) < 1e-9
        blade.v[foot, 2] = mean_z(blade.v[foot, 0])
        return blade.with_mirror()
    dx = (z_hi - z_lo) * k
    prof = [(px0, z_lo), (px1, z_lo), (px1 - dx, z_hi), (max(px0 - dx, x_min), z_hi)]
    return plate_xz(prof, y_p, py["thick"], region=reg.REGION["carbon"], src=NAME + ":pylons").with_mirror()


# ==================================================================== build
def build(ctx, lod):
    fw = ctx.spec.d["front_wing"]
    r = reg.res(NAME, lod)
    span = float(fw["span_half"])
    out = []
    pitch = span / max(r["span"] - 1, 1)
    n1 = lod_pts(fw, lod, 0)
    # ---------------- el1 across the full span (symmetric stations)
    if lod == 0:
        yh = np.array(element_stations(fw, 0, n1))
    else:
        yh = np.unique(np.concatenate([[0.0, 100.0], np.linspace(100.0, span, max(r["span"], 2))]))
    ys1 = np.concatenate([-yh[:0:-1], yh])
    rings1 = [stack_at(fw, y, n1)[0] for y in ys1]
    # template v3: the main plane is the lower band on both surfaces (C: "wing main-plane lower surfaces" navy)
    out.append(("body", _span_loft(rings1, ys1, reg.REGION["prow"], reg.REGION["prow"], n1, src=NAME + ":el1")))

    # ---------------- flaps el2 + el3
    # W0-C: el2 and el3 run the full span (0 -> 675), so each is one volume across the car (C3.10.1 b) and, with el1,
    # covers RS-FW-PROFILES from above (C3.10.1 d). The FW Primary Flap is the portion between the two Primary
    # Rotation Surfaces (C3.10.10 h): planes perpendicular to the Primary Axis through Point A (inboard of Y 150) and
    # Point B. Only that portion moves (part id 2, mirrored 1); the centre and the tip outboard of B are fixed (part 0).
    # Its end faces lie in the rotation planes, so the Straight-Mode rotation keeps them in place: no reach past the
    # RV half-span and no clash with the fixed portions. The nose arches over the fixed centre portion.
    a_y, b_y = float(fw["hinge"]["A_Y"]), float(fw["hinge"]["B_Y"])
    hA = _solve(fw, a_y, flap_scale(fw, a_y))["hinge"]
    hB = _solve(fw, b_y, flap_scale(fw, b_y))["hinge"]
    pA = np.array([hA[0], a_y, hA[1]])
    pB = np.array([hB[0], b_y, hB[1]])
    ax = (pB - pA) / np.linalg.norm(pB - pA)
    ctx.anchors["fw_hinge_right_fia"] = [pA.tolist(), pB.tolist()]
    Yhat = np.array([0.0, 1.0, 0.0])

    fixed_parts, moving_parts, stack_meta = [], [], {}
    for k, el_name in ((1, "el2"), (2, "el3")):
        n = lod_pts(fw, lod, k)
        src = f"{NAME}:{el_name}"
        if lod >= 2:  # LOD2: static slab wings (spec 3.2), one full-span piece per element, nothing moves
            ys = [-span] + _piece_stations(-span, span, 0, pitch) + [span]
            rings = [np.stack([stack_at(fw, y, n)[k][:, 0], np.full(2 * n + 1, float(y)), stack_at(fw, y, n)[k][:, 1]],
                              axis=1) for y in ys]
            fixed_parts.append(_loft3d(rings, n, reg.REGION["blade"], src=src).mesh)
            continue
        fk = _FlapRings(fw, k, n, ax, pA, span)
        ringA, ringB = fk.ring_at(pA), fk.ring_at(pB)
        te_a, te_b = fk.te_y(ringA), fk.te_y(ringB)
        if lod == 0:
            st = element_stations(fw, k, n)
            step = float(_lod0(fw).get("max_step", 75.0))
            centre_t = W.inner_targets(st, 0.0, te_a, step=min(step, 25.0))
            moving_t = W.inner_targets(st, te_a, te_b, step=min(step, 25.0))
            tip_t = W.inner_targets(st, te_b, span, step=min(step, 25.0))
            centre = [fk.flat(0.0)] + [fk.turning(yt, 0.0, te_a, Yhat, ax) for yt in centre_t] + [ringA]
            moving = [ringA] + [fk.moving(yt, te_a) for yt in moving_t] + [ringB]
            tip = [ringB] + fk.tip(ringB, tip_t) + [fk.flat(span)]
        else:
            centre = [fk.flat(y) for y in [0.0] + _piece_stations(0.0, ringA[:, 1].min(), 0, pitch)] + [ringA]
            moving = [ringA] + [fk.flat(y) for y in _piece_stations(ringA[:, 1].max(), ringB[:, 1].min(), 1, pitch)] + [ringB]
            tip = [ringB] + [fk.flat(y) for y in _piece_stations(ringB[:, 1].max(), span, 0, pitch) + [span]]
        # one global right-side sequence: centre (Y 0 -> A plane), moving (A -> B), tip (B -> Y 675)
        seq = centre + moving[1:] + tip[1:]
        ia, ib = len(centre) - 1, len(centre) + len(moving) - 2
        centre_full = [_mir(rr) for rr in centre[:0:-1]] + centre
        sharp = (0, 2 * n)
        rc = _loft3d(centre_full, n, reg.REGION["blade"], src=src)
        W.seam_normals(rc, [_mir(seq[ia + 1])] + centre_full + [seq[ia + 1]], 1, sharp)
        rm = _loft3d(moving, n, reg.REGION["blade"], part=reg.PART["fw_flap_r"], src=src)
        W.seam_normals(rm, seq[ia - 1:ib + 2], 1, sharp)
        rt = _loft3d(tip, n, reg.REGION["blade"], src=src)
        W.seam_normals(rt, seq[ib - 1:], 1, sharp)
        out.append(("body", rc.mesh))
        fixed_parts.append(rt.mesh)
        moving_parts.append(rm.mesh)
        stack_meta[el_name] = {"A_plane_Y": [round(float(ringA[:, 1].min()), 1), round(float(ringA[:, 1].max()), 1)],
                               "B_plane_Y": [round(float(ringB[:, 1].min()), 1), round(float(ringB[:, 1].max()), 1)],
                               "rings": {"centre_half": len(centre), "moving": len(moving), "tip": len(tip)}}
    if lod >= 2:
        out.append(("body", MeshData.merge(fixed_parts)))
    else:
        out.append(("body", MeshData.merge(fixed_parts + moving_parts).with_mirror()))
    ctx.anchors["fw_stack"] = {str(int(y)): stack_at(fw, y, SOLVE_PTS)[3] for y in (0.0, a_y, 300.0, b_y, span)}
    ctx.anchors["fw_flap_split"] = stack_meta

    # ---------------- endplate, footplates (endplate region), pylons (carbon)
    out.append(("body", MeshData.merge([build_endplate(fw, lod)] + build_footplates(fw, lod)).with_mirror()))
    if lod < 2:
        out.append(("body", build_pylons(fw, lod, n1)))
    return out


class _FlapRings:
    """Rings of flap element k (1 = el2, 2 = el3) at resolution n: Y-sections, and sections cut by tilted planes (the
    Primary Rotation Surfaces and the rings that turn towards them)."""

    def __init__(self, fw, k, n, ax, pA, span):
        self.fw, self.k, self.n, self.ax, self.pA, self.span = fw, k, n, ax, pA, span

    def flat(self, y):
        ring = stack_at(self.fw, y, self.n)[self.k]
        return np.stack([ring[:, 0], np.full(len(ring), float(y)), ring[:, 1]], axis=1)

    @staticmethod
    def te_y(ring):
        return float(ring[int(np.argmax(ring[:, 0])), 1])

    def te_point(self, y):
        ring = stack_at(self.fw, y, self.n)[self.k]
        i = int(np.argmax(ring[:, 0]))
        return np.array([ring[i, 0], float(y), ring[i, 1]])

    def ring_at(self, P0, nrm=None):
        """Where the element's lofted surface meets the plane through P0 with normal nrm (default: the Primary Axis):
        per ring point, the Y at which its section point lies on the plane (fixed-point iteration over a 5 mm grid of
        stack sections, since chord, dihedral and the ceiling flattening all vary along the span)."""
        fw, n, k, span = self.fw, self.n, self.k, self.span
        nrm = self.ax if nrm is None else nrm

        def plane_y(xz):
            return P0[1] - (nrm[0] * (xz[:, 0] - P0[0]) + nrm[2] * (xz[:, 1] - P0[2])) / nrm[1]

        yy = plane_y(stack_at(fw, float(np.clip(P0[1], 0.0, span)), n)[k])
        lo = max(0.0, 5.0 * math.floor((yy.min() - 10.0) / 5.0))
        hi = min(span, 5.0 * math.ceil((yy.max() + 10.0) / 5.0))
        grid = np.arange(lo, hi + 0.5, 5.0)
        secs = np.array([stack_at(fw, g, n)[k] for g in grid])  # (G, M, 2)
        j = np.arange(secs.shape[1])
        for _ in range(6):
            t = np.clip((yy - grid[0]) / 5.0, 0.0, len(grid) - 1.000001)
            i = np.floor(t).astype(int)
            f = (t - i)[:, None]
            xz = secs[i, j] * (1.0 - f) + secs[np.minimum(i + 1, len(grid) - 1), j] * f
            yy = np.clip(plane_y(xz), 0.0, span)
        return np.stack([xz[:, 0], yy, xz[:, 1]], axis=1)

    def turning(self, yt, y_start, y_end, n_start, n_end):
        """A ring through the trailing-edge point at yt whose plane normal turns from n_start (at y_start) to n_end (at
        y_end): the fixed pieces approach a tilted end face gradually instead of ending in one sheared wedge."""
        t = (yt - y_start) / (y_end - y_start)
        nrm = (1.0 - t) * n_start + t * n_end
        return self.ring_at(self.te_point(yt), nrm / np.linalg.norm(nrm))

    def moving(self, yt, te_a):
        """W0-D: interior rings of the moving flap lie in planes NORMAL TO THE AXIS (parallel to its end faces), moved
        along the axis so their trailing-edge points land at the station yt."""
        s = (yt - te_a) * self.ax[1]  # a plane moved by s along the axis moves its TE point by s / ax_y in Y
        return self.ring_at(self.pA + self.ax * s)

    def tip(self, ringB, targets):
        """Interior rings of the fixed tip: their planes turn from the axis normal (at ringB) to +Y (at the tip), each
        through the TE point at its target Y, so the last ring is a plain Y-section."""
        te_b = self.te_y(ringB)
        out = []
        for yt in targets:
            ring = self.turning(yt, te_b, self.span, self.ax, np.array([0.0, 1.0, 0.0]))
            if len(out) and ring[:, 1].min() <= out[-1][:, 1].min() + 0.5:
                continue
            out.append(ring)
        return out
