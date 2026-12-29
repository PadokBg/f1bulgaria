"""Sidepod inlet cowl: its own closed shell (spec 1.3, 5.2: no boolean) - the sidepod's nose, from the lip to the
rear-body loft.

Aperture: a parallelogram in front view (inner edge Y 290, Z 330-575; outer edge Y 575 bottom -> 615 top), face raked
12 deg forward and swept in plan from X 960 (inboard top) to X 1180 (outboard top). Every ring below is polar-resampled
about the aperture centre on the SAME rays, so the rings correspond point for point and never cross along a ray.

W1 gate fix (realism panel r1, blocker "a flat plate fills the inlet"): the rear-body loft started at X 1150 with a flat
front cap that stood INSIDE the duct, ahead of the radiator face (the first surface every ray through the aperture
met was that lit, livery-coloured cap), and outboard of the lip (the body's half-width at X 1150 was 25-65 mm outboard
of the lip's outer edge, so the cap also cut through the outboard lip). Now (sidepods.inlet.form, LOD0 / LOD1):
- the rear-body loft starts at form.body_start_X (behind the radiator face, p26/parts/rear_body.py);
- the cowl is the sidepod's nose: a "cup" of rings
    radiator face (A at the face + duct_depth, <= body start - rad_gap) -> duct -> ROUNDED LIP (A -> O through a
    half-round in the (radial, X) plane, the full lip ring closed on all four edges and the forward-most element) ->
    skin rings that leave the lip tangentially and blend into the rear body's own section at the body start (clipped
    to Z >= RV-SIDEPOD's floor + margin and buried in the tub inboard) -> a last ring sunk into the body;
- regions: duct walls + radiator carbon with the MATTE flag (a fixed dark region, the same in every livery; the
  validator's aperture periphery reads the lip | satin-carbon boundary), the lip `lip`, the skin per ray the region of
  the body point it runs into (D5-REVISED template v3: carbon under the undercut crease, the lower band on the flank up
  to the shoulder crease, the upper canvas above it; the rays are snapped onto those two region-boundary vertices, so
  every boundary is an edge loop that meets the body's boundary at the junction).
LOD2 (and a design without the form) keeps the W1-G2 construction below (_build_legacy): the uniform lip, skin rings
sunk under the body's crowned surface, and the rear body from X 1150.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..section import rounded_chain
from ._util import offset_convex, polar_resample

NAME = "inlet_cowl"
LEGACY_BODY_START_X = 1150.0


def _rear_body(ctx):
    RB = ctx.cache.get("rear_body")
    if RB is None:
        from .cockpit import Tub
        from .rear_body import RearBody
        tub = ctx.cache.get("tub") or Tub(ctx.spec)
        RB = RearBody(ctx.spec, tub)
    return RB


def form(sp):
    return sp.d["sidepods"]["inlet"].get("form")


def body_start_x(sp, lod):
    """X where the rear-body loft starts at this LOD: sidepods.inlet.form.body_start_X at LOD0 / LOD1 (behind the
    radiator face), X 1150 at LOD2 or without the form."""
    f = form(sp)
    return float(f["body_start_X"]) if (f and lod < 2) else LEGACY_BODY_START_X


def _outer_y_at(half, z):
    """Largest Y of the half-section's outer contour (bottom -> shoulder -> top) at height z (None above it)."""
    best = None
    for a, b in zip(half[:-1], half[1:]):
        if (a[1] - z) * (b[1] - z) <= 0.0 and a[1] != b[1]:
            y = a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            best = y if best is None else max(best, y)
    return best


def _sink(RB, pts3, depth, arc):
    """Each (X, Y, Z) point pulled `depth` under the rear body's surface: below the top surface at its (X, Y) and
    inside the flank at its (X, Z). Points already that deep stay."""
    out = pts3.copy()
    cache = {}
    for k, (x, y, z) in enumerate(pts3):
        key = round(float(x), 3)
        if key not in cache:
            cache[key] = RB.half_section(float(x), arc)
        half, f = cache[key]
        # top surface: the shoulder band to the ramp's inner corner (inboard of it the cockpit-zone contour dives into
        # the tub, so Z is held at the ramp top there)
        top = half[f["shoulder"][0]:f["inner"][1] + 1]
        order = np.argsort(top[:, 0])
        zt = float(np.interp(abs(y), top[order, 0], top[order, 1]))
        z_new = min(z, zt - depth)
        yo = _outer_y_at(half[:f["shoulder"][1] + 1], z_new)
        y_new = y if yo is None else math.copysign(min(abs(y), yo - depth), y)
        out[k, 1], out[k, 2] = y_new, z_new
    return out


class Aperture:
    """The inlet aperture (Y, Z parallelogram), its face plane X(y, z) and the lip outline."""

    def __init__(self, sp):
        d = sp.d["sidepods"]["inlet"]
        self.d = d
        yi, zb, zt = d["inner_edge"]["Y"], d["bottom_Z"], d["top_Z"]
        yob, yot = d["outer_edge"]["Y_bottom"], d["outer_edge"]["Y_top"]
        self.yi, self.zb, self.zt, self.yob, self.yot = float(yi), float(zb), float(zt), float(yob), float(yot)
        self.rake = math.tan(math.radians(d["face_rake_fwd_deg"]))
        self.x_in, self.x_out = 960.0, 1180.0  # plan_sweep "inner X 960 -> outer X 1180" (top edge)
        self.sweep_k = (self.x_out - self.x_in) / (self.yot - self.yi)
        self.ap = np.array([(yi, zb), (yob, zb), (yot, zt), (yi, zt)], dtype=np.float64)  # CCW (Y, Z); edge 2 = top
        self.centre = self.ap.mean(axis=0)
        self.lip_t = float(d["lip"]["thick"])
        self.z_rv_top = float(sp.regs["sidepod_inlet_RV"]["Z"][1])  # 600
        self.x_rv = float(sp.regs["sidepod_inlet_RV"]["X"][1])  # 1300
        # W1 integration (lead decision D4): the top of the cowl may reach the RV-SIDEPOD ceiling (sidepods.inlet.lip
        # top_to_rv_top: the lip's top edge and the skin's top both end on Z 600 - top_margin), so the slit between the
        # mirror's inner stay (its trailing edge on RV-MIRROR-ISTAY's floor, Z 600) and the lip closes
        self.top_to_rv = bool(d["lip"].get("top_to_rv_top", False))
        self.top_margin = float(d["lip"].get("top_margin", 1.0))
        self.lip_top = self.z_rv_top - self.top_margin - self.zt if self.top_to_rv else self.lip_t
        # W3 polish (realism r3 major 'picture-frame inlet'): optional per-edge lip thickness (bottom, outboard,
        # inboard; the top keeps lip_top for D4), so the lip is not one constant-section frame round the mouth
        te = d["lip"].get("thick_edges") or {}
        self.lip_edges = [float(te.get("bottom", self.lip_t)), float(te.get("outboard", self.lip_t)), self.lip_top,
                          float(te.get("inboard", self.lip_t))]

    def x_face(self, y, z):
        return self.x_in + (y - self.yi) * self.sweep_k + (self.zt - z) * self.rake

    def x_face_v(self, P):
        P = np.asarray(P, dtype=np.float64)
        return self.x_in + (P[:, 0] - self.yi) * self.sweep_k + (self.zt - P[:, 1]) * self.rake

    def outlines(self, n_arc, corner_r=22.0, feats=False):
        """(aperture, lip outer) rounded outlines in (Y, Z) (+ the aperture's corner features with feats=True)."""
        lt = self.lip_t
        e = self.lip_edges
        outer = offset_convex(self.ap, [e[0], e[1], self.lip_top, e[3]])
        ap_r, f_ap = rounded_chain(self.ap, [corner_r] * 4, [n_arc] * 4, closed=True)
        if e[0] == e[1] == e[3] == lt:
            r_out = [corner_r + lt] * 4
        else:  # corner i lies between edges i - 1 and i: its outer round grows by the thinner one (as lt did; the
            # mean rounded the top-outboard corner off by ~7 mm, into the skin's clearance over the necked duct)
            r_out = [corner_r + min(e[i - 1], e[i]) for i in range(4)]
        out_r, _ = rounded_chain(outer, r_out, [n_arc] * 4, closed=True)
        return (ap_r, out_r, f_ap) if feats else (ap_r, out_r)


def _clip(poly, axis, value):
    """Sutherland-Hodgman: the closed polygon's part with poly[:, axis] >= value."""
    out = []
    P = [np.asarray(p, dtype=np.float64) for p in poly]
    for i in range(len(P)):
        a, b = P[i - 1], P[i]
        ka, kb = a[axis] >= value, b[axis] >= value
        if kb:
            if not ka:
                t = (value - a[axis]) / (b[axis] - a[axis])
                out.append(a + (b - a) * t)
            out.append(b)
        elif ka:
            t = (value - a[axis]) / (b[axis] - a[axis])
            out.append(a + (b - a) * t)
    return np.array(out)


def body_target(RB, tub, x, arc, z_min, y_margin):
    """The rear body's half-section at X as a closed (Y, Z) polygon (the half chain closed along Y = 0), clipped to
    Z >= z_min (RV-SIDEPOD's floor) and to Y >= the tub's outer half-width - y_margin (inboard of that the cowl is
    buried in the tub). Returns (polygon, half chain, feats, y_in)."""
    half, f = RB.half_section(float(x), arc)
    y_in = float(tub.w_out(min(float(x), tub.x1))) - float(y_margin)
    poly = _clip(_clip(half, 0, y_in), 1, float(z_min))
    return poly, half, f, y_in


def _snapped_angles(K, centre, snap_pts, phase=-math.pi / 2):
    """K increasing polar angles about `centre`, evenly spaced from `phase`, with the ray nearest each snap point moved
    exactly onto it (region boundaries end on the body's boundary vertices)."""
    ang = [phase + 2.0 * math.pi * i / K for i in range(K)]
    used = set()
    for p in snap_pts:
        th = math.atan2(p[1] - centre[1], p[0] - centre[0])
        while th < phase:
            th += 2.0 * math.pi
        while th >= phase + 2.0 * math.pi:
            th -= 2.0 * math.pi
        i = int(round((th - phase) * K / (2.0 * math.pi))) % K
        if i in used or i == 0:
            raise ValueError(f"inlet_cowl: snap rays collide at K={K} (ray {i})")
        used.add(i)
        ang[i] = th
    if any(ang[i] >= ang[i + 1] for i in range(K - 1)):
        raise ValueError("inlet_cowl: snapped rays out of order; raise the ray count")
    return ang


def _feature_angles(K, centre, outline, feats, corner_pts, snap_pts, phase=-math.pi / 2):
    """Gate fix r2 (realism r2: the lip's corners were visibly faceted - 44 rays evenly spaced in angle put ~2 on each
    R22 corner): K increasing polar angles about `centre` that hit every vertex of the aperture's four rounded corners
    (corner_pts = arc points per corner, the outline built with corner_pts - 1 segments) and spread the rest evenly
    along the straight sides by length; then the ray nearest each snap point is moved onto it (region boundaries end on
    the body's boundary vertices; a snapped corner ray costs that corner one exact arc vertex)."""
    P = np.asarray(outline, dtype=np.float64)
    c = np.asarray(centre, dtype=np.float64)
    n_c = 4 * corner_pts
    if K <= n_c + 4:
        raise ValueError(f"inlet_cowl: {K} rays cannot hold {corner_pts} per corner")

    def ang(p):
        th = math.atan2(p[1] - c[1], p[0] - c[0])
        while th < phase:
            th += 2.0 * math.pi
        while th >= phase + 2.0 * math.pi:
            th -= 2.0 * math.pi
        return th

    corner = [ang(P[k]) for i in range(4) for k in range(feats[i][0], feats[i][1] + 1)]
    sides = []
    for i in range(4):
        a, b = P[feats[i][1]], P[feats[(i + 1) % 4][0]]
        sides.append((a, b, float(np.linalg.norm(b - a))))
    total = sum(s_[2] for s_ in sides)
    left = K - n_c
    counts = [int(math.floor(left * s_[2] / total)) for s_ in sides]
    for i in np.argsort([-(left * s_[2] / total - n) for s_, n in zip(sides, counts)])[:left - sum(counts)]:
        counts[int(i)] += 1
    side = []
    for (a, b, _l), n in zip(sides, counts):
        for t in np.linspace(0.0, 1.0, n + 2)[1:-1]:
            side.append(ang(a + (b - a) * t))
    allang = sorted([(v, False) for v in corner] + [(v, True) for v in side])  # (angle, side ray)
    angles = [v for v, _ in allang]
    movable = [m for _, m in allang]
    snapped = set()
    for p in snap_pts:
        th = ang(p)
        # the nearest ray (a side ray on a tie): moving any farther one would cross its neighbours
        i = min((k for k in range(K) if k not in snapped), key=lambda k: (abs(angles[k] - th), not movable[k]))
        angles[i] = th
        snapped.add(i)
    if any(angles[i] >= angles[i + 1] for i in range(K - 1)):
        raise ValueError("inlet_cowl: feature rays out of order after snapping")
    return angles


def _shoulder_mid(f):
    return (f["shoulder"][0] + f["shoulder"][1]) // 2


def _classify(pt, half, f, y_in, z_min):
    """Livery region of the rear body at the target point `pt` (Y, Z): the nearest half-chain segment k (the rear body
    regions, template v3 / D5-REVISED: carbon below the undercut crease's first vertex, the lower band (prow) up to the
    shoulder crease's middle vertex, the upper canvas (crown) above it), or a clip line (the floor clip and the tub
    clip, which is buried, are carbon: one boundary at the top-inboard corner instead of two around the bottom-inboard
    one). The split-crease keyline starts on the body itself (at the body start), not on the cowl skin."""
    if abs(pt[1] - z_min) < 0.5 or abs(pt[0] - y_in) < 0.5:
        return reg.REGION["carbon"]
    a, b = half[:-1], half[1:]
    e = b - a
    t = np.clip(((pt - a) * e).sum(1) / np.maximum((e * e).sum(1), 1e-12), 0.0, 1.0)
    dist = np.linalg.norm(a + e * t[:, None] - pt, axis=1)
    k = int(np.argmin(dist))
    if k < f["undercut"][0]:
        return reg.REGION["carbon"]
    if k < _shoulder_mid(f):
        return reg.REGION["prow"]
    return reg.REGION["crown"]


def _smoothstep(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build(ctx, lod):
    fm = form(ctx.spec)
    if not fm or lod >= 2:
        return _build_legacy(ctx, lod)
    sp = ctx.spec
    d = sp.d["sidepods"]["inlet"]
    Ap = Aperture(sp)
    RB = _rear_body(ctx)
    tub = RB.tub
    arc = 3 if lod == 0 else 1
    L = fm["lod0"] if lod == 0 else fm["lod1"]
    K = int(L["rays"])
    x_s = body_start_x(sp, lod)
    c = Ap.centre

    # ---------------- the rear body's section where its loft starts: the skin's target
    tgt, half, f, y_in = body_target(RB, tub, x_s, arc, float(fm["z_min"]), float(fm["tub_bury"]))
    snaps = [half[f["undercut"][0]], half[_shoulder_mid(f)]]
    cp = int(L.get("corner_rays", 0))
    if cp:
        ap_r, out_r, f_ap = Ap.outlines(cp - 1, feats=True)
        angles = _feature_angles(K, c, ap_r, f_ap, cp, snaps)
    else:
        angles = _snapped_angles(K, c, snaps)
        ap_r, out_r = Ap.outlines(3 if lod == 0 else 1)
    A = polar_resample(ap_r, K, c, angles=angles)
    O = polar_resample(out_r, K, c, angles=angles)
    B = polar_resample(tgt, K, c, angles=angles)
    rA, rO, rB = (np.linalg.norm(P - c, axis=1) for P in (A, O, B))
    u = (B - c) / rB[:, None]
    # the radiator face must fit inside the body section it sits in front of: where the aperture reaches outside it (the
    # top-outboard corner: the aperture is 615 wide at Z 575, the body's shoulder at X 1290 is ~600 wide at Z 525) the
    # duct necks down to it, so the lip there overhangs the body and the skin falls away behind it
    rR = np.minimum(rA, rB - float(fm["rad_margin"]))
    if (rR < 0.6 * rA).any():
        j = int(np.argmin(rR / rA))
        raise ValueError(f"inlet_cowl: the duct would neck down to {rR[j] / rA[j]:.0%} of the aperture on ray {j}")
    R = c + u * rR[:, None]

    def ring(YZ, X):
        return np.column_stack([X, YZ[:, 0], YZ[:, 1]])

    # ---------------- lip: a "D" section in the (radial rho, X xi) plane - from the duct wall (rho 0, xi r) round an
    # R r edge onto the flat front face ON the inlet face (xi 0), round the outer R r edge to the outer side (rho d,
    # xi r), where the skin leaves along X. The front face stays full height up to the edge rounds, so the top lip
    # (25 mm, up to Z 600) still closes the D4 sight lines under the mirror's inner stay (a half-round lip let the road
    # through between X 1089 and 1100)
    dlip = rO - rA
    top = np.clip((A[:, 1] - (Ap.zt - 30.0)) / 30.0, 0.0, 1.0)  # 0 below the top lip's band, 1 on it
    lip_r = float(fm["lip_r"])
    if fm.get("lip_r_sides") is not None:
        # W3 polish (realism r3 major 'picture-frame inlet'): the bottom / outboard / inboard lips take a near
        # half-round leading edge (lip_r_sides, capped at 0.45 of the lip's depth), so they read as a moulded lip, not a
        # flat-faced bezel; the top lip keeps lip_r and its full-height front face (D4 sight lines under the stay)
        lip_r = float(fm["lip_r_sides"]) * (1.0 - top) + lip_r * top
    r_l = np.minimum(lip_r, 0.45 * dlip)
    prof = []
    n_arc = int(L["lip_arc_steps"])
    for k in range(n_arc + 1):  # inner edge: (0, r) -> (r, 0)
        th = 0.5 * math.pi * k / n_arc
        prof.append((r_l * (1.0 - math.cos(th)), r_l * (1.0 - math.sin(th))))
    for k in range(n_arc + 1):  # outer edge: (d - r, 0) -> (d, r)
        th = 0.5 * math.pi + 0.5 * math.pi * k / n_arc
        prof.append((dlip - r_l * (1.0 + math.cos(th)), r_l * (1.0 - math.sin(th))))
    # the top lip leans forward by top_brow at its outer edge (rho / d): the D4 sight lines graze the top lip's outer
    # edge at Z 598-601 just ahead of the mirror's inner stay, and nothing may rise over Z 600 (RV-SIDEPOD)
    brow = float(fm.get("top_brow", 0.0)) * top
    lip = []
    for rho, xi in prof:
        YZ = A + u * rho[:, None]
        lip.append(ring(YZ, Ap.x_face_v(YZ) + xi - brow * (rho / dlip)))
    x_lip0 = lip[0][:, 0]
    x_lip1 = lip[-1][:, 0]

    # ---------------- skin: leaves the lip's outer side along X, blends into the body section at x_s
    x_end = x_s + float(fm["end_dx"])
    Bo = c + u * (rB + float(fm["over"]))[:, None]  # just outside the body there: the body's front cap edge stays hidden
    hold = float(fm["hold"])

    m0 = float(fm.get("skin_m0", 0.0))

    def w_at(X):
        """Skin blend weight at X along each ray (0 at the lip's outer side, 1 at x_end). W2 gate fix r1 (realism r1,
        major 'inlet_cowl': a TV-screen picture frame): with skin_m0 > 0 the weight is a Hermite with slope m0 at the
        lip and 0 at the body, so the skin leaves the lip already running towards the sidepod surface (flaring out where
        the body is wider, tucking under where the lip overhangs it) instead of a straight box wall behind the frame;
        skin_m0 0 keeps the held smoothstep"""
        t = np.clip((X - x_lip1) / (x_end - x_lip1), 0.0, 1.0)
        if m0 > 0.0:
            return 3.0 * t * t - 2.0 * t ** 3 + m0 * (t ** 3 - 2.0 * t * t + t)
        return _smoothstep((t - hold) / (1.0 - hold))

    def w_duct(X):
        """The duct's neck-down weight: the held smoothstep whatever the skin law (a Hermite neck would shorten the
        clear duct at the top-outboard corner under SPEC.INLET.DUCT_CLEAR's 80 mm)"""
        t = np.clip((X - x_lip1) / (x_end - x_lip1), 0.0, 1.0)
        return _smoothstep((t - hold) / (1.0 - hold))

    # W3 polish (realism r3 major 'hard vertical crease at the cowl | rear-body junction'): the skin arrived at the body
    # running straight along X (the Hermite's end slope 0) while the rear body's flank splays outward ~30 deg from its
    # start (build/w2 probe: cowl face normal X +0.03 against the body's -0.48 at Z 477): a concave crease down the whole
    # junction. With end_slope_dx the skin's last stretch (t >= end_fillet_t) bends into the body's own radial slope
    # along each ray (measured over end_slope_dx behind the body start): r += slope * span * (1 - t_f) * (tau^3 - tau^2),
    # tau = (t - t_f) / (1 - t_f) - zero value and slope at t_f, the body's slope at the end: a concave fillet instead of
    # the crease. Where the fillet's dip would bring the skin within 1 mm of the duct wall (the top-outboard corner,
    # where the lip overhangs the body) that ray's slope is halved until it fits. `over` shrinks with it, so the skin's
    # end is a panel line rather than a step
    end_dx = float(fm.get("end_slope_dx", 0.0))
    t_f = float(fm.get("end_fillet_t", 0.55))
    if end_dx > 0.0:
        tgt2, _h2, _f2, _y2 = body_target(RB, tub, x_s + end_dx, arc, float(fm["z_min"]), float(fm["tub_bury"]))
        rB2 = np.linalg.norm(polar_resample(tgt2, K, c, angles=angles) - c, axis=1)
        s_max = float(fm.get("end_slope_max", 1.0))
        end_slope = np.clip((rB2 - rB) / end_dx, -s_max, s_max)
    else:
        end_slope = np.zeros(K)

    def make_skin(slope):
        rings_ = []
        for t in L["skin_t"]:
            t = float(t)
            X = x_lip1 + t * (x_end - x_lip1)
            P = O + (Bo - O) * w_at(X)[:, None]
            if end_dx > 0.0 and t > t_f:
                tau = (t - t_f) / (1.0 - t_f)
                dr = slope * (x_end - x_lip1) * (1.0 - t_f) * (tau ** 3 - tau * tau)
                P = P + u * dr[:, None]
            rings_.append(ring(P, X))
        return rings_

    skin = make_skin(end_slope)

    # ---------------- duct: back along X to the dark radiator face, ahead of the body's start; where it necks down it
    # follows the skin's weight at the same X, so the duct wall stays inside the skin along every ray
    x_rad = np.minimum(Ap.x_face_v(A) + float(d["duct_depth"]), x_s - float(fm["rad_gap"]))
    if (x_rad <= x_lip0 + 10.0).any():
        raise ValueError("inlet_cowl: the radiator face is not behind the lip everywhere")
    duct = [ring(R, x_rad)]
    n_mid = int(L["duct_mid_rings"])
    for k in range(n_mid, 0, -1):
        X = x_lip0 + (x_rad - x_lip0) * (k / (n_mid + 1))
        rr = rA + (rR - rA) * np.minimum(w_duct(X) / np.maximum(w_duct(x_rad), 1e-9), 1.0)
        duct.append(ring(c + u * rr[:, None], X))
    # gate fix r3 (realism / brand-ads / originality r3: a red + navy sliver of the chassis showed inside the duct): the
    # tub widens from 264 (X 1040) to 305 (X 1290) and stood up to 15 mm OUTBOARD of the duct's inboard wall (Y 290)
    # over X ~1170-1285, so its livery wall was the first surface there. The duct rings' inboard points now stay
    # duct_tub_clear mm outside the tub's outer wall, so the dark duct wall runs in front of the chassis to the radiator
    clear = float(fm.get("duct_tub_clear", 0.0))
    if clear > 0.0:
        # the tub's widest point over the inlet's height is its chine (w_out + the nose's chine offset + the side
        # crown), not w_out: take the crowned half-section's max |Y| within the aperture's Z band at each X
        z_lo, z_hi = float(d["bottom_Z"]) - 10.0, float(d["top_Z"]) + 30.0
        w_cache = {}

        def tub_w(x):
            key = round(min(float(x), tub.x1), 3)
            if key not in w_cache:
                hs, _ = tub.half_section(key, 3, crowned=True)
                band = hs[(hs[:, 1] >= z_lo) & (hs[:, 1] <= z_hi)]
                w_cache[key] = float(band[:, 0].max()) if len(band) else float(tub.w_out(key))
            return w_cache[key]

        for P in duct:
            for i in range(K):
                w_t = tub_w(P[i, 0])
                if P[i, 1] < w_t + clear:
                    P[i, 1] = w_t + clear
    # the duct wall must stay inside the skin wherever both exist (checked along every ray, 2 mm steps in X)
    def dips(skin_, margin=1.0):
        bad = []
        for j in range(K):
            xd = np.array([lip[0][j, 0]] + [r_[j, 0] for r_ in duct[::-1]])
            rd = np.array([rA[j]] + [np.linalg.norm(r_[j, 1:] - c) for r_ in duct[::-1]])
            xk = np.array([lip[-1][j, 0]] + [r_[j, 0] for r_ in skin_])
            rk = np.array([rO[j]] + [np.linalg.norm(r_[j, 1:] - c) for r_ in skin_])
            xs_ = np.arange(max(xd[0], xk[0]), min(xd[-1], xk[-1]), 2.0)
            if len(xs_) and (np.interp(xs_, xk, rk) < np.interp(xs_, xd, rd) + margin).any():
                gap = np.interp(xs_, xk, rk) - np.interp(xs_, xd, rd)
                i_ = int(np.argmin(gap))
                bad.append(j)
                worst[j] = (round(float(xs_[i_]), 1), round(float(gap[i_]), 2))
        return bad

    worst = {}

    # the fillet keeps end_fillet_duct_clear (> the 1 mm rule): between two rays the skin's and the duct's facets are
    # not parallel, and at 1 mm a ray through the mouth met the skin's livery face first (PALETTE.INLET_INTERIOR)
    fill_clear = float(fm.get("end_fillet_duct_clear", 1.0)) if end_dx > 0.0 else 1.0
    bad = dips(skin, fill_clear)
    halvings = 0
    while bad and end_dx > 0.0 and halvings < 8:
        end_slope[bad] *= 0.5
        if halvings == 7:
            end_slope[bad] = 0.0
        skin = make_skin(end_slope)
        bad = dips(skin, fill_clear)
        halvings += 1
    if bad:
        bad = dips(skin)
    if bad:
        raise ValueError(f"inlet_cowl: the skin dips into the duct on ray {bad[0]} (X, skin - duct mm: "
                         f"{worst.get(bad[0])}; rays {bad})")
    Bs = c + u * (rB - float(fm["sink"]))[:, None]
    last = ring(Bs, np.full(K, x_s + float(fm["last_dx"])))
    # inboard, the skin lies against the tub: points within tub_snap of its outer wall are pulled 3 mm inside it (the lip
    # itself stays a closed ring standing off the chassis)
    snap = float(fm["tub_snap"])
    for P in skin + [last]:
        for i in range(K):
            w_t = float(tub.w_out(min(float(P[i, 0]), tub.x1)))
            if P[i, 1] < w_t + snap:
                P[i, 1] = min(P[i, 1], w_t - 3.0)
    if (np.diff(np.stack([duct[0][:, 0]] + [r[:, 0] for r in duct[1:]]), axis=0) >= 0).any():
        raise ValueError("inlet_cowl: duct rings out of order")
    rings = duct + lip + skin + [last]
    for a_, b_ in zip(lip[-1:] + skin, skin + [last]):
        if (b_[:, 0] <= a_[:, 0] + 0.2).any():
            raise ValueError("inlet_cowl: skin rings are not strictly behind each other")
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["prow"], src=NAME)
    m = res.mesh
    n_duct = len(duct)
    n_lip = len(lip)
    matte = reg.FLAG["satin"]
    # duct walls (strips 0 .. n_duct - 1, up to the lip's phi-0 ring) and the radiator cap: carbon, matte
    duct_f = (res.fs == -1) | ((res.fs >= 0) & (res.fs < n_duct))
    m.set(duct_f, region=reg.REGION["carbon"], flag=matte)
    lip_f = (res.fs >= n_duct) & (res.fs < n_duct + n_lip - 1)
    m.set(lip_f, region=reg.REGION["lip"])
    # skin columns: the body region their ray runs into (column j between rays j and j + 1)
    col = np.zeros(K, dtype=np.int16)
    for j in range(K):
        a0, a1 = angles[j], angles[(j + 1) % K] + (2.0 * math.pi if j == K - 1 else 0.0)
        am = 0.5 * (a0 + a1)
        pm = polar_resample(tgt, 1, c, angles=[am])[0]
        col[j] = _classify(pm, half, f, y_in, float(fm["z_min"]))
    skin_f = (res.fs >= n_duct + n_lip - 1) & (res.fs < len(rings) - 1)
    for j in range(K):
        m.set(skin_f & (res.fj == j), region=int(col[j]))
    # W2 gate fix r1 (realism r1, major 'inlet_cowl'): the canvas red ran up to the lip ring on the rays that end above
    # the shoulder crease, so the navy frame carried a red notch at its top-outboard corner. The first lip_band_rings
    # skin strips take the lower band (the lip's own colour in every shipped palette: lip = prow) all the way round, so
    # the red | navy split lands on the cowl skin behind the lip ring (a ring loop, then the ray lines)
    nb = int(fm.get("lip_band_rings", 0))
    if nb > 0:
        first = n_duct + n_lip - 1
        band = (res.fs >= first) & (res.fs < first + nb)
        m.set(band & (m.region == reg.REGION["crown"]), region=reg.REGION["prow"])
    if lod == 0:
        ctx.anchors["inlet_cowl"] = {"body_start_X": x_s, "rays": K, "radiator_X": [round(float(x_rad.min()), 1),
                                                                                    round(float(x_rad.max()), 1)],
                                     "lip_rings": n_lip, "skin_rings": len(skin),
                                     "end_slope_deg": [round(math.degrees(math.atan(float(end_slope.min()))), 1),
                                                       round(math.degrees(math.atan(float(end_slope.max()))), 1)],
                                     "end_slope_halvings": halvings,
                                     "duct_depth_X": [round(float((x_rad - Ap.x_face_v(A)).min()), 1),
                                                      round(float((x_rad - Ap.x_face_v(A)).max()), 1)]}
    return [("body", m.with_mirror())]


def _build_legacy(ctx, lod):
    """W1-G2 construction (LOD2, or a design without sidepods.inlet.form): the 18 mm flat lip, a duct to the radiator
    face clamped at X 1285, skin rings sunk under the rear body (which starts at X 1150)."""
    d = ctx.spec.d["sidepods"]["inlet"]
    r = reg.res(NAME, lod)
    Ap = Aperture(ctx.spec)
    ap = Ap.ap
    lip_t = Ap.lip_t
    z_top = Ap.z_rv_top
    lip_top = Ap.lip_top
    outer = offset_convex(ap, [lip_t, lip_t, lip_top, lip_t])
    n_arc = 3 if lod == 0 else 1
    ap_r, _ = rounded_chain(ap, [22.0] * 4, [n_arc] * 4, closed=True)
    out_r, _ = rounded_chain(outer, [22.0 + lip_t] * 4, [n_arc] * 4, closed=True)
    skin_off = min(lip_t + 12.0, z_top - 1.0 - Ap.zt)  # skin top <= Z 599
    skin_top = max(skin_off, lip_top) if Ap.top_to_rv else skin_off
    skin_r, _ = rounded_chain(offset_convex(ap, [skin_off, skin_off, skin_top, skin_off]), [22.0 + skin_off] * 4, [n_arc] * 4,
                              closed=True)
    centre = Ap.centre
    K = r["ring"]
    A = polar_resample(ap_r, K, centre)
    O = polar_resample(out_r, K, centre)
    S = polar_resample(skin_r, K, centre)
    x_rv = Ap.x_rv  # 1300: the cowl (duct included) stays inside RV-SIDEPOD

    def ring3(pts2, dx, x_max=None):
        X = np.array([Ap.x_face(y, z) for y, z in pts2]) + dx
        if x_max is not None:
            X = np.minimum(X, x_max)
        return np.stack([X, pts2[:, 0], pts2[:, 1]], axis=1)

    depth = float(d["duct_depth"])
    blend = d.get("skin_blend")
    if blend and lod < 2:
        RB = _rear_body(ctx)
        arc = 3 if lod == 0 else 1
        sink = float(blend.get("sink", 10.0))
        dxs = blend["dX"] if lod == 0 else [blend["dX"][len(blend["dX"]) // 2]]
        ws = blend["w"] if lod == 0 else [blend["w"][len(blend["w"]) // 2]]
        duct_back = ring3(A, depth, x_rv - 15.0)
        r_duct = np.linalg.norm(A - centre, axis=1)

        def outside_duct(R0, R):
            R = R.copy()
            over = R0[:, 0] <= duct_back[:, 0] + 5.0
            d0 = R0[:, 1:] - centre
            u = d0 / np.maximum(np.linalg.norm(d0, axis=1), 1e-9)[:, None]
            rr = np.linalg.norm(R[:, 1:] - centre, axis=1)
            push = over & (rr < r_duct + 3.0)
            R[push, 1:] = centre + u[push] * (r_duct[push] + 3.0)[:, None]
            return R

        skin = []
        for k, (dx, w) in enumerate(zip(dxs, ws)):
            R0 = ring3(S, float(dx), x_rv - 2.0 - 6.0 * (len(dxs) - k))
            R1 = outside_duct(R0, _sink(RB, R0, sink, arc))
            skin.append(R0 + (R1 - R0) * float(w))
        R0 = ring3(S, 400.0, x_rv - 2.0)
        last = outside_duct(R0, _sink(RB, R0, sink + 5.0, arc))
        rings = [ring3(A, depth, x_rv - 15.0), ring3(A, 0.0), ring3(O, 0.0)] + skin + [last]
    else:
        rings = [ring3(A, depth, x_rv - 15.0), ring3(A, 0.0), ring3(O, 0.0), ring3(S, 60.0, x_rv - 8.0),
                 ring3(S, 400.0, x_rv - 2.0)]
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["prow"], src=NAME)
    m = res.mesh
    m.set((res.fs == 0) | (res.fs == -1), region=reg.REGION["carbon"], flag=reg.FLAG["satin"])  # duct + radiator face
    m.set(res.fs == 1, region=reg.REGION["lip"])
    # D5-REVISED template v3 (LOD2 only in the current design, a handful of rays): the skin above the rear body's
    # shoulder crease is the upper canvas, like the body it runs into (no edge-loop rule on LOD2)
    _, cen, _ = m.unit_normals()
    RB = _rear_body(ctx)
    half, f = RB.half_section(1300.0, 0)
    z_sh = float(half[f["shoulder"][0]][1])
    m.set((res.fs >= 2) & (res.fj >= 0) & (cen[:, 2] >= z_sh), region=reg.REGION["crown"])
    return [("body", m.with_mirror())]
