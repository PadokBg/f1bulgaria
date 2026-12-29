# SPDX-License-Identifier: GPL-3.0-or-later
"""Clause-level regulation rules of the P26 validator (W0-D).

The W0-C review showed that the envelope JSON was an incomplete hand extraction of Section C: VALIDATOR.ENVELOPE_COVERAGE
counted envelope LEAF NAMES, and two of eight sampled rules missed clauses the design failed (C3.11.6 b i, C3.9.2 c / e).
W0-D audits the Section C text (c20.txt) clause by clause for every part the design contains; regs['clauses'] (built by
regs_layout.py) lists each clause with its status, and every rule here names the clause ids it checks (ctx.add clauses=).
RULE_CLAUSES maps the older rule ids (validate_regs.py / validate_checks.py) onto clause ids.

Geometry is in FIA mm; parts come from the scene resolver (validate_scene.py). Tessellation-robust measures: radius
bands of section polylines (validate_geom.curvature_bands) and, where oblique sections would under-read a fillet,
edge normal curvature from angle-weighted vertex normals.
"""
import math

import numpy as np
from mathutils import Vector

import validate_geom as G
import validate_regs as VR
from validate_regs import TOL, dense, fmt, fw_parts, rw_parts
from validate_scene import merge

RULES = []
GRP = 'Regulations'

# Older rule ids -> the clause ids they check (the clause registry is regs['clauses'], regs_layout.py).
RULE_CLAUSES = {
    'REG.OVERALL.BODY_HALF_WIDTH': ['C2.3.width'],
    'REG.OVERALL.NOSE_TIP_X': ['C3.7.1.a'],
    'REG.OVERALL.REAR_MOST_X': ['C3.9.1.a'], 'REG.OVERALL.LENGTH': ['C3.9.1.a'],
    'REG.WHEELS.WHEELBASE': ['C2.3.wheelbase'], 'REG.WHEELS.TRACK': ['C3.14.rims'],
    'REG.WHEELS.TYRES': ['C3.14.tyres'], 'REG.WHEELS.LEGALITY_POSE': ['C3.3.legality_setup'],
    'REG.WHEELS.CAMBER': ['C3.3.legality_setup_camber'], 'REG.WHEELS.RIM_INBOARD_PLANE': ['C3.14.rims'],
    'REG.WHEELS.NUT': ['C3.14.nut'],
    'REG.NOSE.UNDERSIDE': ['C3.7.1.a'], 'REG.NOSE.TOP_ARC': ['C3.7.1.a', 'C3.7.2.a', 'C3.7.3.a'],
    'REG.NOSE.TOP_ARC_MARGIN7': ['C3.7.1.a'], 'REG.NOSE.TOP_CONVEX': ['C3.7.1.c'],
    'REG.NOSE.PLANFORM_MAX': ['C3.7.1.a', 'C3.7.2.a', 'C3.7.3.a'], 'REG.NOSE.PLANFORM_MIN': ['C3.7.1.b'],
    'REG.NOSE.CH_FRONT_MIN': ['C3.7.2.b', 'C12.2.2.c'], 'REG.NOSE.XPLANE_CONCAVE': ['C3.7.1.c'],
    'REG.CHASSIS.XPLANE_CONVEX': ['C3.7.2.d'], 'REG.CHASSIS.XPLANE_CONCAVE': ['C3.7.2.e'],
    'REG.NOSE.PLAN_RADIUS': ['C3.7.1.d'],
    'REG.COCKPIT.RIM_Z': ['C3.7.3.a'], 'REG.COCKPIT.HEADREST_Z': ['C12.6.headrest'],
    'REG.COCKPIT.ENTRY_TEMPLATE': ['C12.2.1.template'], 'REG.COCKPIT.OPENING_SIZE': ['C12.2.1.template'],
    'REG.COCKPIT.HEAD_SIDES': ['C12.2.1.head_sides'], 'REG.HEADREST': ['C12.6.headrest'],
    'REG.HELMET': ['C12.5.helmet_rear', 'C12.5.helmet_line'],
    'REG.HALO': ['C12.4.3.halo'], 'REG.ROLL_HOOP.RV': ['C3.7.5.a'], 'REG.ROLL_HOOP.STRUCTURE_POINT': ['C12.4.2.a'],
    'REG.ROLL_HOOP.SECTION_Z950': ['C12.4.2.b'], 'REG.ROLL_HOOP.STRAP': ['C12.4.2.strap'],
    'REG.MIRROR.BODY_RV': ['C3.7.6.a'], 'REG.MIRROR.REAR_STAY': ['C3.7.6.h'],
    'REG.MIRROR.GLASS_SIZE': ['C14.2.glass'], 'REG.MIRROR.GLASS_ANGLE': ['C14.2.glass'], 'REG.MIRROR.GLASS_RADIUS': ['C14.2.glass'],
    'REG.SIDEPOD.INLET_RV': ['C3.8.1.a.i'], 'REG.SIDEPOD.INLET_APERTURE': ['C3.16.9'],
    'REG.EC.PLAN_HALF_WIDTH': ['C3.8.2.a'], 'REG.EC.SIDEPOD_TOP': ['C3.8.2.a'], 'REG.EC.SPINE_TOP': ['C3.8.2.a'],
    'REG.EC.FIN_WIDTH': ['C3.8.2.a'], 'REG.EC.FIN_TOP': ['C3.8.2.a'], 'REG.EC.RS_EC': ['C3.8.2.c'],
    'REG.EC.XPLANE_CURVATURE': ['C3.8.2.d', 'C3.8.2.e', 'C3.8.2.f'], 'REG.SIDEPOD.XPLANE_CURVATURE': ['C3.8.1.b', 'C3.8.1.c'],
    'REG.EC.COOLING_EXIT': ['C3.8.2.h', 'C3.16.13'], 'REG.EC.SIDE_NORMALS': ['C3.8.2.g'], 'REG.EC.LOUVRES': ['C3.16.11'],
    'REG.FLOOR.EDGE': ['C3.5.floor'], 'REG.FLOOR.CORNER': ['C3.5.corner'], 'REG.FLOOR.BELOW_STEP': ['C3.5.floor'],
    'REG.FLOOR.REFERENCE_SURFACE': ['C3.5.floor'], 'REG.FLOOR.PLANK': ['C3.6.plank'], 'REG.FLOOR.LE_DEVICE': ['C3.5.led'],
    'REG.FLOOR.BOARDS': ['C3.5.boards'], 'REG.FLOOR.FOOT': ['C3.5.foot'], 'REG.FLOOR.BIB': ['C3.5.bib'],
    'REG.DIFFUSER.RV': ['C3.5.diffuser'], 'REG.DIFFUSER.FENCES': ['C3.5.fences'],
    'REG.FW.PROFILES_RV_CORNER': ['C3.10.1.a'], 'REG.FW.PROFILES_RV_STRAIGHT': ['C3.10.10.s.i'],
    'REG.FW.MIN_PLANFORM': ['C3.10.1.d'], 'REG.FW.ELEMENTS': ['C3.10.1.c'],
    'REG.FW.ENDPLATE_PLANE_23_5': ['C3.10.2.a'], 'REG.FW.RS_TOP': ['C3.10.6.g'], 'REG.FW.RS_SIDE': ['C3.10.6.h'],
    'REG.FW.PYLONS': ['C3.10.7.a'], 'REG.FW.DIVEPLANE': ['C3.10.5'], 'REG.FW.FLAP_CLEARANCE': ['C3.10.1.b', 'C3.12.fw_nose'],
    'REG.FW.HINGE': ['C3.10.10.a', 'C3.10.10.d', 'C3.10.10.f', 'C3.10.10.g', 'C3.10.10.h', 'C3.10.10.j', 'C3.10.10.o',
                     'C3.10.10.mn'],
    'REG.RW.PROFILES_RV_CORNER': ['C3.11.1.a'], 'REG.RW.PROFILES_RV_STRAIGHT': ['C3.11.7.g.ii'],
    'REG.RW.STRAIGHT_CLEARANCE': ['C3.11.7.g.i'], 'REG.RW.ELEMENTS': ['C3.11.1.c'], 'REG.RW.EL1_TE': ['C3.11.1.d'],
    'REG.RW.FLAP_SPAN': ['C3.11.7.a'], 'REG.RW.HINGE': ['C3.11.7.b', 'C3.11.7.cd'], 'REG.RW.NOTCH': ['C3.11.1.f'],
    'REG.RW.ENDPLATE': ['C3.11.2.a', 'C3.11.2.c'], 'REG.RW.PYLONS': ['C3.11.6.a'], 'REG.RW.BRACE': ['C3.11.3.a', 'C3.11.3.c'],
    'REG.RW.LIGHTS': ['C14.3.endplate_lights'],
    'REG.TAIL.RV': ['C3.9.1.a'], 'REG.TAIL.RAIN_LIGHT': ['C14.3.rain_light'],
    'REG.CAM.POS1': ['C8.16.pos1'], 'REG.CAM.POS2': ['C8.16.pos2'], 'REG.CAM.POS3': ['C8.16.pos3'],
    'REG.CAM.POS4': ['C8.16.pos4'], 'REG.CAM.POS5': ['C8.16.pos5'], 'REG.CAM.POS6': ['C8.16.pos6'],
    'REG.SAFETY_DECAL': ['C8.safety_decal'], 'REG.SUSPENSION_FAIRINGS': ['C3.17.fairings'], 'REG.MARKINGS': ['C8.markings'],
}


def rule(fn):
    RULES.append(fn)
    return fn


# ============================================================================== helpers
def vertex_normals(V, T):
    """Angle-weighted vertex normals (unit), from the geometry alone (independent of the generator's custom normals).
    Angle weights, not area weights: a large flat cap next to a narrow edge band would otherwise pin the band's first
    vertex to the cap normal and read the band's first step as a sharper radius than it is."""
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    fn /= np.maximum(np.linalg.norm(fn, axis=1), 1e-12)[:, None]
    vn = np.zeros_like(V)
    for k in range(3):
        a = V[T[:, (k + 1) % 3]] - V[T[:, k]]
        b = V[T[:, (k + 2) % 3]] - V[T[:, k]]
        cosang = (a * b).sum(1) / np.maximum(np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1), 1e-12)
        np.add.at(vn, T[:, k], fn * np.arccos(np.clip(cosang, -1.0, 1.0))[:, None])
    ln = np.linalg.norm(vn, axis=1)
    return vn / np.maximum(ln, 1e-12)[:, None]


def edge_curvature(V, T, keep=None):
    """Normal curvature along every unique edge: kappa = (n_j - n_i) . (p_j - p_i) / |p_j - p_i|^2 (> 0 convex with
    outward normals). keep: optional per-vertex mask; an edge counts when both ends are kept. Returns (E, kappa)."""
    N = vertex_normals(V, T)
    E = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), axis=1), axis=0)
    if keep is not None:
        E = E[keep[E[:, 0]] & keep[E[:, 1]]]
    d = V[E[:, 1]] - V[E[:, 0]]
    L2 = np.maximum((d * d).sum(1), 1e-12)
    kap = ((N[E[:, 1]] - N[E[:, 0]]) * d).sum(1) / L2
    return E, kap


def smooth_vertices(V, T, max_deg=40.0):
    """Vertices whose incident face normals all lie within max_deg of their mean (not on a sharp edge): normal
    curvature across a sharp edge's averaged normal is not a surface radius."""
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    fn /= np.maximum(np.linalg.norm(fn, axis=1), 1e-12)[:, None]
    vn = vertex_normals(V, T)
    ok = np.ones(len(V), bool)
    c = math.cos(math.radians(max_deg))
    for k in range(3):
        d = (fn * vn[T[:, k]]).sum(1)
        bad = T[d < c, k]
        ok[bad] = False
    return ok


def surface_radii(md, others=(), smooth_only=False):
    """Smallest convex and concave radii of md's surface from edge normal curvature, per shell, over the vertices that
    are not buried inside `others` (their surface is not an Aerodynamic Surface). Plane sections under-read a
    rounded edge wherever the plane cuts it obliquely (near a rounded corner a section can read R3 on an R5 edge), so the
    surface-radius clauses use the principal-curvature estimate. Returns ((R, at), (R, at))."""
    cv, cc = (math.inf, None), (math.inf, None)
    for c in np.unique(md.labels()):
        sub = md.subset(md.labels() == c)
        keep = smooth_vertices(sub.V, sub.T) if smooth_only else np.ones(len(sub.V), bool)
        for o in others:
            if o is None:
                continue
            for i in range(len(sub.V)):
                if keep[i] and VR.point_inside(o, tuple(sub.V[i])):
                    keep[i] = False
        E, kap = edge_curvature(sub.V, sub.T, keep)
        if not len(E):
            continue
        i, j = int(np.argmax(kap)), int(np.argmin(kap))
        at = lambda k: [round(float(v), 1) for v in (sub.V[E[k, 0]] + sub.V[E[k, 1]]) / 2]  # noqa: E731
        if kap[i] > 1e-9 and 1.0 / kap[i] < cv[0]:
            cv = (1.0 / float(kap[i]), at(i))
        if kap[j] < -1e-9 and -1.0 / kap[j] < cc[0]:
            cc = (-1.0 / float(kap[j]), at(j))
    return cv, cc


def fmt_rad(w):
    return None if math.isinf(w[0]) else {'R': round(w[0], 2), 'at': w[1]}


def loops_at(md, axis, value):
    """Closed section loops, cut through the source polygons when the mesh has them (a twisted loft quad cut through its
    triangles gains a kink at the arbitrary diagonal - the W0-C finding - which reads as false concave curvature)."""
    return [lp['pts'] for lp in md.slice(axis, value) if lp['closed'] and len(lp['pts']) >= 3]


def union_groups(loops, tol=0.05):
    """Group section loops that touch or nest (one region of the union): touching within tol, or one inside another."""
    n = len(loops)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    boxes = [(L.min(0), L.max(0)) for L in loops]
    for i in range(n):
        for j in range(i + 1, n):
            (a0, a1), (b0, b1) = boxes[i], boxes[j]
            if (a0 > b1 + tol).any() or (b0 > a1 + tol).any():
                continue
            near = float(G.loop_distance(G.densify(loops[j], 1.0), [loops[i]]).min()) <= tol
            nest = G.points_in_polygons(loops[j][:1], [loops[i]])[0] or G.points_in_polygons(loops[i][:1], [loops[j]])[0]
            if near or nest:
                parent[find(j)] = find(i)
    out = {}
    for i in range(n):
        out.setdefault(find(i), []).append(loops[i])
    return list(out.values())


def count_sections(md, axis, values, side=None):
    """Max number of union regions over the planes; side = +1 / -1 keeps loops on that side of Y 0 (per-side counts)."""
    worst, at = 0, None
    for v in values:
        loops = loops_at(md, axis, v)
        if side is not None and axis != 1:
            ycol = 0 if axis == 0 else 1  # X-plane loops are (Y, Z); Z-plane loops are (X, Y)
            loops = [L for L in loops if np.sign(L[:, ycol].mean()) == side]
        k = len(union_groups(loops)) if loops else 0
        if k > worst:
            worst, at = k, float(v)
    return worst, at


def min_bands(md, axis, values, r_split, sign, ignore_fn=None, spacing=0.05):
    """Smallest radius band of the given sign (+1 convex, -1 concave) over plane sections of md."""
    worst = (math.inf, None)
    for v in values:
        for lp in md.slice(axis, v):
            if not lp['closed'] or len(lp['pts']) < 3:
                continue
            P = lp['pts']
            ign = ignore_fn(P, v) if ignore_fn else None
            for b in G.curvature_bands(P, True, 0.75, ign, r_split=r_split, min_spacing=spacing):
                if b['sign'] == sign and b['radius'] < worst[0]:
                    worst = (b['radius'], {'plane': ['X', 'Y', 'Z'][axis] + f' {v:.0f}', 'at': [round(x, 1) for x in b['point']],
                                           'turn_deg': round(b['turn_deg'], 1)})
    return worst


def fmt_r(w):
    return None if math.isinf(w[0]) else {'R': round(w[0], 1), **(w[1] or {})}


def ray_first(md_list, origin, direction, max_dist=1e5):
    """(index into md_list of the first mesh hit, distance) or (None, inf)."""
    best = (None, math.inf)
    for i, md in enumerate(md_list):
        if md is None:
            continue
        loc, _n, _f, dist = md.bvh().ray_cast(Vector(origin), Vector(direction), max_dist)
        if loc is not None and dist < best[1]:
            best = (i, dist)
    return best


def te_curve(prof, step=1.0):
    """Rearmost X per Y-section of the profiles' union (Corner Mode), Y from 0.5 to the half-span."""
    ys = np.arange(0.5, float(np.abs(prof.V[:, 1]).max()) - 0.4, step)
    out = []
    for y in ys:
        L = G.section_loops(prof.V, prof.T, 1, float(y))
        if L:
            out.append((float(y), float(np.concatenate(L)[:, 0].max())))
    return np.array(out)


def circum_radius_min(curve, L=15.0):
    """Smallest circumradius of (P(y-L), P(y), P(y+L)) along a Y-parametrised plan curve (X(y), y): the discrete test for
    'tangent continuous, no radius < R' at the tessellation's scale (a kink > ~4 deg per 30 mm reads under 200)."""
    Y, X = curve[:, 0], curve[:, 1]
    best = (math.inf, None)
    for y in np.arange(Y[0] + L, Y[-1] - L, 1.0):
        a = np.array([np.interp(y - L, Y, X), y - L])
        b = np.array([np.interp(y, Y, X), y])
        c = np.array([np.interp(y + L, Y, X), y + L])
        cr = abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
        if cr < 1e-9:
            continue
        R = np.linalg.norm(b - a) * np.linalg.norm(c - b) * np.linalg.norm(a - c) / (2 * cr)
        if R < best[0]:
            best = (float(R), round(float(y), 1))
    return best


def chains(L):
    """Split a closed wing-section loop (2D: X, Z) into its lower and upper chains, each LE -> TE (X ascending)."""
    i_le, i_te = int(np.argmin(L[:, 0])), int(np.argmax(L[:, 0]))
    n = len(L)
    a = np.array([L[(i_le + k) % n] for k in range((i_te - i_le) % n + 1)])
    b = np.array([L[(i_te + k) % n] for k in range((i_le - i_te) % n + 1)])[::-1]
    return (a, b) if a[:, 1].mean() < b[:, 1].mean() else (b, a)


def crossings(loops, x):
    """Z values where the vertical line X = x crosses the loops (2D X, Z)."""
    out = []
    for L in loops:
        P, Q = L, np.roll(L, -1, axis=0)
        span = (np.minimum(P[:, 0], Q[:, 0]) <= x) & (np.maximum(P[:, 0], Q[:, 0]) > x)
        if span.any():
            t = (x - P[span, 0]) / (Q[span, 0] - P[span, 0])
            out.extend((P[span, 1] + t * (Q[span, 1] - P[span, 1])).tolist())
    return out


def visible(pt, others, direction):
    """In a 2D (X, Z) section: is the vertical ray from pt (direction +1 up / -1 down) free of the other loops?"""
    x, z = pt
    for L in others:
        P, Q = L, np.roll(L, -1, axis=0)
        span = (np.minimum(P[:, 0], Q[:, 0]) <= x) & (np.maximum(P[:, 0], Q[:, 0]) >= x) & (np.abs(Q[:, 0] - P[:, 0]) > 1e-9)
        if not span.any():
            continue
        t = (x - P[span, 0]) / (Q[span, 0] - P[span, 0])
        zz = P[span, 1] + t * (Q[span, 1] - P[span, 1])
        if direction > 0 and (zz > z + 0.05).any():
            return False
        if direction < 0 and (zz < z - 0.05).any():
            return False
    return True


# ============================================================================== wing profiles (C3.10.1 / C3.11.1)
def profile_sections(prof_parts, y):
    """Y-section of a wing's profiles: one group of loops per volume (an element's pieces - moving flap and fixed
    portions meeting on a skewed rotation plane - cut one section into touching loops), sorted by rearmost X."""
    groups = []
    for md in prof_parts:
        if md is None:
            continue
        ls = loops_at(md, 1, y)
        if ls:
            groups.extend(union_groups(ls, 0.5))
    return sorted(groups, key=lambda g: max(float(L[:, 0].max()) for L in g))


def wing_section_rules(ctx, name, parts, ys, lim_above_concave, g_rules, tag):
    """e / f / g / h of C3.10.1 (FW) or e of C3.11.1 (RW) on Corner-Mode Y-sections."""
    res = {'rearmost_hidden_from_below': [], 'rearmost_visible_from_above': [], 'te_slope_not_positive': [],
           'te_thickness': [], 'concave_below': [], 'concave_above': []}
    worst_thick, worst_above = 0.0, math.inf
    for y in ys:
        secs = profile_sections(parts, float(y))
        if not secs:
            continue
        last = len(secs) - 1
        for i, grp in enumerate(secs):
            others = [M for j, g in enumerate(secs) if j != i for M in g]
            allp = np.concatenate(grp)
            x_te = float(allp[:, 0].max())
            te = allp[allp[:, 0] >= x_te - 0.6]
            lo_pt, hi_pt = te[np.argmin(te[:, 1])], te[np.argmax(te[:, 1])]
            if g_rules:
                if not visible(lo_pt, others, -1):
                    res['rearmost_hidden_from_below'].append(round(float(y)))
                if i != last and visible(hi_pt, others, +1):
                    res['rearmost_visible_from_above'].append(round(float(y)))
            if g_rules:
                # lower / upper envelopes of the whole element section (all its pieces) within 40 mm of the rearmost
                # point, sampled every 1 mm (the pieces' own chains are wrong where a skewed rotation plane cuts them)
                env = []
                for xq in np.arange(x_te - 40.0, x_te - 0.3, 1.0):
                    zz = crossings(grp, float(xq))
                    if len(zz) >= 2:
                        env.append((float(xq), min(zz), max(zz)))
                env = np.array(env)
                if len(env) >= 3:
                    lo_env = env[:, [0, 1]]
                    slope = np.diff(lo_env[:, 1]) / np.diff(lo_env[:, 0])
                    vis_lo = np.array([visible(p, others, -1) for p in lo_env[1:]])
                    if ((slope <= 0.0) & vis_lo).any():
                        res['te_slope_not_positive'].append(round(float(y)))
                    hi_env = env[:, [0, 2]]
                    vis = [p for p in hi_env if visible(p, others, +1)]
                    if vis:
                        dd = float(G.loop_distance(np.array(vis), [np.vstack([lo_env, lo_env[::-1]])]).max())
                        lim = 10.0 if abs(y) > 400 else 15.0
                        worst_thick = max(worst_thick, dd / lim)
                        if dd > lim + TOL:
                            res['te_thickness'].append((round(float(y)), round(dd, 1)))
            for P in grp:
                mates = [M for M in grp if M is not P]
                lo_c, up_c = chains(P)
                for b in G.curvature_bands(P, True, 0.3, None, r_split=400.0, min_spacing=0.05):
                    # "no concave radius": a concave band turning <= 1 deg is tessellation noise (the nose rule's floor)
                    if b['sign'] >= 0 or (b['turn_deg'] <= 1.0 and b['radius'] >= lim_above_concave):
                        continue
                    p = np.array(b['point'])
                    if mates and float(G.loop_distance(p[None, :], mates).min()) <= 0.6:
                        continue  # on the cut where two pieces of one element meet (internal to the volume)
                    on_lower = float(np.min(np.linalg.norm(lo_c - p, axis=1))) <= float(np.min(np.linalg.norm(up_c - p, axis=1)))
                    if on_lower and b['turn_deg'] > 1.0 and visible(p, others, -1):
                        res['concave_below'].append((round(float(y)), [round(v, 1) for v in p], round(b['turn_deg'], 1)))
                    if (not on_lower) and visible(p, others, +1):
                        worst_above = min(worst_above, b['radius'])
                        if b['radius'] < lim_above_concave * 0.97:
                            res['concave_above'].append((round(float(y)), [round(v, 1) for v in p], round(b['radius'], 1)))
    return res, worst_thick, worst_above


@rule
def fw_profile_sections(ctx):
    parts = fw_parts(ctx)
    if parts is None or parts.get('fw_el1') is None:
        ctx.add('REG.FW.SECTION_SHAPE', GRP, 'FW profile sections (C3.10.1 e-h)', 'SKIP', detail='no FW profiles',
                clauses=['C3.10.1.e', 'C3.10.1.f', 'C3.10.1.g', 'C3.10.1.h'])
        return
    els = [parts['fw_el1'], parts['fw_el2'], parts['fw_el3']]
    ys = np.arange(12.5, 675.0, 25.0)
    res, thick, above = wing_section_rules(ctx, 'FW', els, ys, 50.0, True, 'fw')
    ok_e = not res['rearmost_hidden_from_below']
    ok_f = not res['rearmost_visible_from_above']
    ok_g = not res['te_slope_not_positive'] and not res['te_thickness']
    ok_h = not res['concave_below'] and not res['concave_above']
    ctx.add('REG.FW.SECTION_REARMOST', GRP, 'FW Y-sections: every rearmost point visible from below; all but the rearmost '
            'section hidden from above (C3.10.1 e, f)', ctx.ok(ok_e and ok_f),
            {k: res[k][:8] for k in ('rearmost_hidden_from_below', 'rearmost_visible_from_above')}, 0, unit='Y stations',
            detail=f'{len(ys)} Y stations (25 mm), Corner Mode', clauses=['C3.10.1.e', 'C3.10.1.f'])
    ctx.add('REG.FW.SECTION_TE', GRP, 'FW within 40 mm of each rearmost point: lower tangent slope > 0, upper visible surface '
            '<= 10 (outboard of Y 400) / 15 mm from the lower (C3.10.1 g)', ctx.ok(ok_g),
            {'slope_not_positive_at_Y': res['te_slope_not_positive'][:8], 'too_thick': res['te_thickness'][:6],
             'worst_thickness_ratio': round(thick, 3)}, 1.0, clauses=['C3.10.1.g'])
    ctx.add('REG.FW.SECTION_CONCAVE', GRP, 'FW sections: no concave curvature visible from below, none under R50 visible from '
            'above (C3.10.1 h)', ctx.ok(ok_h), {'concave_below': res['concave_below'][:6], 'concave_above_lt_50': res['concave_above'][:6],
                                                'smallest_concave_above': None if math.isinf(above) else round(above, 1)},
            {'below': 'none', 'above_min_R': 50}, clauses=['C3.10.1.h'])


@rule
def rw_profile_sections(ctx):
    parts = rw_parts(ctx)
    if parts is None or parts.get('rw_el1') is None:
        ctx.add('REG.RW.SECTION_CONCAVE', GRP, 'RW sections (C3.11.1 e)', 'SKIP', detail='no RW profiles', clauses=['C3.11.1.e'])
        return
    els = [parts['rw_el1'], merge([parts.get('rw_el2'), ctx.scene.part('rw_stub')], 'rw_el2+stub'), parts.get('rw_el3')]
    ys = np.arange(10.0, 575.0, 25.0)
    res, _t, above = wing_section_rules(ctx, 'RW', els, ys, 100.0, False, 'rw')
    ok = not res['concave_below'] and not res['concave_above']
    ctx.add('REG.RW.SECTION_CONCAVE', GRP, 'RW Y-sections: no concave curvature visible from below, none under R100 visible '
            'from above (C3.11.1 e)', ctx.ok(ok), {'concave_below': res['concave_below'][:6], 'concave_above_lt_100': res['concave_above'][:6],
                                                    'smallest_concave_above': None if math.isinf(above) else round(above, 1)},
            {'below': 'none', 'above_min_R': 100}, clauses=['C3.11.1.e'])


def poly_normals(md):
    """Per-triangle unit normal of its SOURCE polygon (Newell), falling back to the triangle normal: a twisted loft quad
    split along an arbitrary diagonal gives two triangles tilted either way of the surface it samples."""
    N = G.triangle_normals(md.V, md.T)
    if md.polys is None or md.tri_poly is None:
        return N
    PN = np.zeros((len(md.polys), 3))
    for k, poly in enumerate(md.polys):
        P = md.V[poly]
        PN[k] = np.cross(P, np.roll(P, -1, axis=0)).sum(axis=0)
    ln = np.linalg.norm(PN, axis=1)
    PN = PN / np.maximum(ln, 1e-12)[:, None]
    out = PN[md.tri_poly]
    bad = ln[md.tri_poly] < 1e-9
    out[bad] = N[bad]
    return out


def internal_faces(md, others, tol=0.05):
    """Faces of md whose centroid lies on another shell's surface (the coincident cut faces where a moving flap meets
    its fixed portions: internal to the fully defined profile)."""
    C = md.V[md.T].mean(axis=1)
    lab = md.labels()
    out = np.zeros(len(md.T), bool)
    for c in np.unique(lab):
        m = lab == c
        rest = [md.subset(lab != c)] + [o for o in others if o is not None]
        rest = [r for r in rest if r is not None and not r.empty]
        if not rest:
            continue
        other = merge(rest, 'rest')
        bvh = other.bvh()
        idx = np.where(m)[0]
        for i in idx:
            loc, _n, _f, d = bvh.find_nearest(Vector(C[i]), 1.0)
            if loc is not None and d <= tol:
                out[i] = True
    return out


@rule
def wing_normals(ctx):
    """C3.10.1 i (FW: normals within 30 deg of a vertical plane normal to RS-FW-SECTION) and C3.11.1 f (RW: within 20 deg
    of a Y-plane); surfaces exactly on Y = 0 / the half-span and the internal cut faces between flap portions exempt."""
    fw = fw_parts(ctx)
    rw = rw_parts(ctx)
    m = np.array([0.375, 1.0, 0.0]) / math.hypot(0.375, 1.0)  # normal of a vertical plane normal to RS-FW-SECTION
    for key, parts, names, span, lim, mvec, rid, cl in (
            ('FW', fw, ('fw_el1', 'fw_el2', 'fw_el3'), 675.0, 30.0, m, 'REG.FW.PROFILE_NORMALS', 'C3.10.1.i'),
            ('RW', rw, ('rw_el1', 'rw_el2', 'rw_el3'), 575.0, 20.0, np.array([0.0, 1.0, 0.0]), 'REG.RW.PROFILE_NORMALS', 'C3.11.1.f')):
        if parts is None:
            ctx.add(rid, GRP, f'{key} profile normals', 'SKIP', detail='no profiles', clauses=[cl])
            continue
        els = [parts.get(n) for n in names]
        if key == 'RW':
            els.append(ctx.scene.part('rw_stub'))
        els = [e for e in els if e is not None]
        prof = merge(els, f'{key}_profiles')
        N = poly_normals(prof)
        C = prof.V[prof.T].mean(axis=1)
        A = G.triangle_areas(prof.V, prof.T)
        exempt = (np.abs(C[:, 1]) >= span - 0.6) | (np.abs(C[:, 1]) <= 0.3)
        internal = internal_faces(prof, [])
        # faces buried inside the endplates (element ends run into them) are not surfaces of the car
        asm = merge([parts.get(k) for k in (('fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer') if key == 'FW'
                                            else ('rw_endplate',))], 'endplates')
        if asm is not None:
            for i in np.nonzero(~exempt & ~internal & (np.abs(C[:, 1]) > span - 60.0))[0]:
                if VR.point_inside(asm, tuple(C[i])):
                    internal[i] = True
        # the RW notch region (C3.11.1 f: 45 deg inside RV-RW-NOTCH) does not exist in the design (REG.RW.NOTCH)
        # the reference plane mirrors with the side (RS-FW-SECTION is X = -1250 + 0.375 (|Y| - 100))
        mv = np.tile(mvec, (len(C), 1))
        mv[:, 1] *= np.where(C[:, 1] < 0, -1.0, 1.0)
        ang = np.degrees(np.arcsin(np.clip(np.abs((N * mv).sum(1)), 0.0, 1.0)))
        bad = (ang > lim + 0.25) & ~exempt & ~internal & (A > 0.05)
        k = int(np.argmax(np.where(bad, ang, -1))) if bad.any() else None
        ctx.add(rid, GRP, f'{key} profile surface normals within {lim:.0f} deg of the reference plane (exempt: Y 0 / {span:.0f} '
                f'faces, internal cut faces)', ctx.ok(not bad.any()),
                {'faces_over': int(bad.sum()), 'worst_deg': None if k is None else round(float(ang[k]), 1),
                 'at': None if k is None else [round(float(v)) for v in C[k]], 'internal_faces_exempt': int(internal.sum())},
                lim, unit='deg', clauses=[cl])


def gauge(fore, aft, ys, band=5.0):
    """Spherical-gauge gap between two adjacent volumes along the span: for each Y station, the smallest 3D distance from
    the aft volume's dense surface samples in [y - band, y + band] to the forward volume."""
    S = dense(aft, 4.0)
    bvh = fore.bvh()
    out = []
    for y in ys:
        sel = S[np.abs(np.abs(S[:, 1]) - abs(y)) <= band]
        if not len(sel):
            continue
        d = min((bvh.find_nearest(Vector(p), 60.0)[3] or 60.0) for p in sel)
        out.append((float(y), float(d)))
    return out


@rule
def wing_gauges(ctx):
    """C3.10.1 k (FW 5-15 mm) and C3.11.1 g (RW 8-12 mm): at all points along the span, the minimum distance between
    adjacent profile volumes (spherical gauge), Corner Mode; W0-D (review: 4 stations, 2D gaps) every 10 mm, 3D."""
    for key, parts, pairs, lim, rid, cl, span in (
            ('FW', fw_parts(ctx), (('fw_el1', 'fw_el2'), ('fw_el2', 'fw_el3')), (5.0, 15.0), 'REG.FW.GAUGE', 'C3.10.1.k', 670.0),
            ('RW', rw_parts(ctx), (('rw_el1', 'rw_el2'), ('rw_el2', 'rw_el3')), (8.0, 12.0), 'REG.RW.GAUGE', 'C3.11.1.g', 570.0)):
        if parts is None:
            ctx.add(rid, GRP, f'{key} slot gauge', 'SKIP', detail='no profiles', clauses=[cl])
            continue
        ys = np.arange(0.0, span + 0.1, 10.0)
        vals, bad = {}, []
        stubs = {}
        if key == 'RW' and ctx.scene.part('rw_stub') is not None:
            # the fixed tips continue el2 and el3 outboard of the flap: el2's stub is the forward shell per side
            s2, s3 = VR.split_flap(ctx.scene.part('rw_stub'))
            stubs = {'rw_el2': s2, 'rw_el3': s3}
        for a, b in pairs:
            A = merge([parts.get(a), stubs.get(a)], a)
            B = merge([parts.get(b), stubs.get(b)], b)
            if A is None or B is None:
                continue
            g = gauge(A, B, ys)
            arr = np.array([d for _, d in g])
            vals[f'{a}-{b}'] = {'min': round(float(arr.min()), 2), 'max': round(float(arr.max()), 2), 'stations': len(g)}
            bad += [(a, b, round(y), round(d, 1)) for y, d in g if not (lim[0] - TOL <= d <= lim[1] + TOL)]
        ctx.add(rid, GRP, f'{key} spherical gauge between adjacent profiles {lim[0]:.0f}-{lim[1]:.0f} mm every 10 mm of span '
                '(Corner Mode, 3D nearest distance)', ctx.ok(not bad), vals, list(lim),
                detail=f'out of range: {bad[:6]}' if bad else '', clauses=[cl])


@rule
def fw_te_curve(ctx):
    """C3.10.1 l: the rearmost points of every Y-section, projected on Z = 0, form one tangent-continuous curve with no
    radius under 200 (tessellation scale: circumradius over 15 mm neighbours)."""
    parts = fw_parts(ctx)
    if parts is None:
        ctx.add('REG.FW.TE_CURVE', GRP, 'FW trailing-edge curve', 'SKIP', detail='no FW profiles', clauses=['C3.10.1.l'])
        return
    prof = merge([parts.get('fw_el1'), parts.get('fw_el2'), parts.get('fw_el3')], 'fw_profiles')
    curve = te_curve(prof)
    R, at = circum_radius_min(curve)
    ctx.add('REG.FW.TE_CURVE', GRP, 'FW rearmost-point curve (plan) tangent continuous, R >= 200 (C3.10.1 l)',
            ctx.ok(R >= 200.0), round(R, 1), 200, unit='mm (min circumradius, 15 mm neighbours)', detail=f'at Y {at}',
            clauses=['C3.10.1.l'])


# ============================================================================== FW endplate, footplates, pylon
@rule
def fw_endplate_shape(ctx):
    parts = fw_parts(ctx)
    ep, ofp = (parts or {}).get('fw_endplate'), (parts or {}).get('fw_footplate_outer')
    if ep is None or ofp is None:
        ctx.add('REG.FW.ENDPLATE_RADII', GRP, 'FW endplate radii', 'SKIP', detail='no endplate / outer footplate',
                clauses=['C3.10.2.c', 'C3.10.2.d', 'C3.10.3.d'])
        return
    right = lambda md: md.subset(md.V[md.T].mean(axis=1)[:, 1] > 0)  # noqa: E731
    ep_r, ofp_r = right(ep), right(ofp)
    ifp_r = right(parts['fw_footplate_inner']) if parts.get('fw_footplate_inner') is not None else None
    xs = np.arange(float(ep_r.V[:, 0].min()) + 4.0, float(ep_r.V[:, 0].max()) - 4.0, 25.0)
    oz = np.arange(float(ofp_r.V[:, 2].min()) + 3.0, float(ofp_r.V[:, 2].max()) - 3.0, 15.0)
    ox = np.arange(float(ofp_r.V[:, 0].min()) + 3.0, float(ofp_r.V[:, 0].max()) - 3.0, 25.0)
    cv, cc = surface_radii(ep_r, [ifp_r, ofp_r])
    ok = cv[0] >= 5.0 * 0.97 and cc[0] >= 100.0 * 0.97
    ctx.add('REG.FW.ENDPLATE_RADII', GRP, 'FW Endplate Body surfaces: convex R >= 5, concave R >= 100 (C3.10.2 c, d)',
            ctx.ok(ok), {'convex': fmt_rad(cv), 'concave': fmt_rad(cc)}, {'convex': 5, 'concave': 100},
            detail='edge normal curvature (angle-weighted vertex normals); surface buried in the footplates exempt; 3 % slack',
            clauses=['C3.10.2.c', 'C3.10.2.d'])
    cv_o, cc_o = surface_radii(ofp_r, [ifp_r, ep_r])
    any_r = min(cv_o, cc_o, key=lambda w: w[0])
    ok = any_r[0] >= 5.0 * 0.97 and cc_o[0] >= 50.0 * 0.97
    ctx.add('REG.FW.FOOTPLATE_RADII', GRP, 'FW Outboard Footplate surfaces: no radius under 5, no concave radius under 50 '
            '(C3.10.3 d, e, f)', ctx.ok(ok), {'smallest_convex': fmt_rad(cv_o), 'smallest_concave': fmt_rad(cc_o)},
            {'any': 5, 'concave': 50}, detail='edge normal curvature; surface buried in the inner footplate / endplate exempt',
            clauses=['C3.10.3.d', 'C3.10.3.e', 'C3.10.3.f'])
    # sections: Endplate Body <= 2 in any Y-plane (b), single in X / Z (C3.2.4 b); Outboard Footplate <= 2 in Z-planes below
    # Z 160 (b) and in X-planes rearward of X -425 (c)
    ys = np.arange(float(ep_r.V[:, 1].min()) + 0.5, float(ep_r.V[:, 1].max()) - 0.5, 1.5)
    n_ep_y, at_y = count_sections(ep_r, 1, ys)
    n_ofp_z, at_z = count_sections(ofp_r, 2, [z for z in oz if z < 160.0])
    n_ofp_x, at_x = count_sections(ofp_r, 0, [x for x in ox if x > -425.0] or [float(ofp_r.V[:, 0].max()) - 5.0])
    ok = n_ep_y <= 2 and n_ofp_z <= 2 and n_ofp_x <= 2
    ctx.add('REG.FW.ENDPLATE_SECTIONS', GRP, 'FW Endplate Body <= 2 sections in any Y-plane; Outboard Footplate <= 2 in Z-planes '
            'below Z 160 and in X-planes aft of X -425 (C3.10.2 b, C3.10.3 b, c)', ctx.ok(ok),
            {'endplate_Y': [n_ep_y, at_y], 'ofp_Z': [n_ofp_z, at_z], 'ofp_X': [n_ofp_x, at_x]}, 2,
            clauses=['C3.10.2.b', 'C3.10.3.b', 'C3.10.3.c'])
    # thickness (C3.10.6 f): >= 10 measured normal to the surface where visible from the side -> rays along the inward
    # normal from the blade's side-face vertices (a full-round R5 edge on a 10 mm plate is 10 thick along every normal)
    vn = vertex_normals(ep_r.V, ep_r.T)
    side = np.abs(vn[:, 1]) > 0.95
    bvh = ep_r.bvh()
    th = []
    for p, n in zip(ep_r.V[side], vn[side]):
        o = p - n * 0.01
        loc, _nn, _i, dist = bvh.ray_cast(Vector(o), Vector(-n), 100.0)
        if loc is not None:
            th.append(float(dist) + 0.01)
    tmin = min(th) if th else math.nan
    ctx.add('REG.FW.ENDPLATE_THICKNESS', GRP, 'FW Endplate at least 10 mm thick, measured normal to the surface, where visible '
            'from the side (C3.10.6 f)', ctx.ok(bool(th) and tmin >= 10.0 - TOL), None if not th else round(tmin, 2), 10,
            detail=f'{len(th)} side-face rays', clauses=['C3.10.6.f'])


@rule
def fw_pylon_rules(ctx):
    parts = fw_parts(ctx)
    py = (parts or {}).get('fw_pylon')
    if py is None:
        ctx.add('REG.FW.PYLON_SECTIONS', GRP, 'FW pylon sections', 'SKIP', detail='no FW pylon',
                clauses=['C3.10.7.b.i', 'C3.10.7.b.ii', 'C3.10.9.f'])
        return
    right = py.subset(py.V[py.T].mean(axis=1)[:, 1] > 0)
    worst_a, worst_t = 0.0, 0.0
    for z in np.arange(float(right.V[:, 2].min()) + 1.0, float(right.V[:, 2].max()) - 0.5, 5.0):
        loops = loops_at(right, 2, float(z))
        if loops:
            worst_a = max(worst_a, sum(abs(G.polygon_area(L)) for L in loops))
            worst_t = max(worst_t, max(float(L[:, 1].max() - L[:, 1].min()) for L in loops))
    ok = worst_a <= 6000.0 + 1.0 and worst_t <= 35.0 + TOL
    ctx.add('REG.FW.PYLON_SECTIONS', GRP, 'FW pylon, any Z-plane: area <= 6000 mm2, Y thickness <= 35 (C3.10.7 b)', ctx.ok(ok),
            {'max_area_mm2': round(worst_a), 'max_thickness': round(worst_t, 1)}, {'area': 6000, 'thickness': 35},
            clauses=['C3.10.7.b.i', 'C3.10.7.b.ii'])
    others = [parts.get(k) for k in ('fw_el1', 'fw_el2', 'fw_el3', 'fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer')]
    lo, hi = right.V.min(0), right.V.max(0)
    seen, n = 0, 0
    for x in np.arange(lo[0] + 2.0, hi[0] - 1.0, 6.0):
        for y in np.arange(lo[1] + 1.0, hi[1] - 0.5, 4.0):
            i, _d = ray_first([right] + others, (x, y, -200.0), (0, 0, 1.0))
            if i is None:
                continue
            n += 1
            seen += i == 0
    ctx.add('REG.FW.PYLON_HIDDEN_BELOW', GRP, 'FW pylon fully obscured from below by the rest of the Front Wing Assembly '
            '(C3.10.9 f)', ctx.ok(n > 0 and seen == 0), {'rays': n, 'pylon_seen_first': seen}, 0, clauses=['C3.10.9.f'])


# ============================================================================== RW pylon, endplate
@rule
def rw_pylon_rules(ctx):
    """C3.11.6 b i (Z-plane area per side <= 5000 mm2 outside 30 mm of the tailpipe), b ii (Y thickness < 25 outside
    RV-TAILPIPE) and c (no Rear Wing Profile hidden by a pylon from above). W0-D: missing from the envelopes before."""
    parts = rw_parts(ctx)
    py = (parts or {}).get('rw_pylon')
    ex = ctx.scene.part('exhaust')
    if py is None:
        ctx.add('REG.RW.PYLON_SECTIONS', GRP, 'RW pylon sections', 'SKIP', detail='no RW pylon',
                clauses=['C3.11.6.b.i', 'C3.11.6.b.ii', 'C3.11.6.c'])
        return
    E = ctx.regs['tail_and_exhaust']['tailpipe']['RV']
    ebvh = ex.bvh() if ex is not None else None
    step = 2.0
    worst = (0.0, None)
    thick = (0.0, None)
    for side in (+1, -1):
        sub = py.subset(np.sign(py.V[py.T].mean(axis=1)[:, 1]) == side)
        if sub.empty:
            continue
        for z in np.arange(float(sub.V[:, 2].min()) + 1.0, float(sub.V[:, 2].max()) - 0.5, 5.0):
            loops = loops_at(sub, 2, float(z))
            if not loops:
                continue
            P = np.concatenate(loops)
            lo, hi = P.min(0), P.max(0)
            gx, gy = np.meshgrid(np.arange(lo[0] + step / 2, hi[0], step), np.arange(lo[1] + step / 2, hi[1], step), indexing='ij')
            pts = np.stack([gx.ravel(), gy.ravel()], 1)
            inside = G.points_in_polygons(pts, loops)
            pts = pts[inside]
            if ebvh is not None and len(pts):
                far = np.array([(ebvh.find_nearest(Vector((p[0], p[1], z)), 30.0)[0] is None) for p in pts])
                pts = pts[far]
            area = len(pts) * step * step
            if area > worst[0]:
                worst = (area, round(float(z)))
            in_tp = (E['X'][0] <= lo[0] and hi[0] <= E['X'][1] and E['Z'][0] <= z <= E['Z'][1])
            if not in_tp:
                for L in loops:
                    t = float(L[:, 1].max() - L[:, 1].min())
                    if t > thick[0]:
                        thick = (t, round(float(z)))
    ok = worst[0] <= 5000.0 and thick[0] < 25.0
    ctx.add('REG.RW.PYLON_SECTIONS', GRP, 'RW pylon, any Z-plane, per side: area <= 5000 mm2 beyond 30 mm of the tailpipe; '
            'Y thickness < 25 outside RV-TAILPIPE (C3.11.6 b)', ctx.ok(ok),
            {'max_area_mm2': round(worst[0]), 'at_Z': worst[1], 'max_thickness': round(thick[0], 1), 'thickness_at_Z': thick[1]},
            {'area': 5000, 'thickness_lt': 25}, detail='area on a 2 mm grid inside the section loops, minus samples within 30 mm '
                                                      '(3D) of the exhaust mesh', clauses=['C3.11.6.b.i', 'C3.11.6.b.ii'])
    profs = [parts.get(k) for k in ('rw_el1', 'rw_el2', 'rw_el3')] + [ctx.scene.part('rw_stub')]
    profs = [p for p in profs if p is not None]
    right = py.subset(py.V[py.T].mean(axis=1)[:, 1] > 0)
    lo, hi = right.V.min(0), right.V.max(0)
    hidden, n = 0, 0
    for x in np.arange(lo[0] + 2.0, hi[0] - 1.0, 5.0):
        for y in np.arange(lo[1] + 1.0, hi[1] - 0.5, 3.0):
            i, d = ray_first([right] + profs, (x, y, 2000.0), (0, 0, -1.0))
            if i is None:
                continue
            n += 1
            if i == 0:  # the pylon is the first thing seen: is there a profile under it?
                j, _dd = ray_first(profs, (x, y, 2000.0 - d - 0.01), (0, 0, -1.0))
                hidden += j is not None
    ctx.add('REG.RW.PYLON_OBSCURES', GRP, 'No part of the Rear Wing Profiles obscured by a pylon from above (C3.11.6 c)',
            ctx.ok(hidden == 0), {'rays': n, 'profile_hidden_by_pylon': hidden}, 0, clauses=['C3.11.6.c'])


@rule
def rw_endplate_shape(ctx):
    parts = rw_parts(ctx)
    ep = (parts or {}).get('rw_endplate')
    if ep is None:
        ctx.add('REG.RW.ENDPLATE_SHAPE', GRP, 'RW endplate shape', 'SKIP', detail='no RW endplate',
                clauses=['C3.11.2.b', 'C3.11.2.d', 'C3.11.2.a'])
        return
    right = ep.subset(ep.V[ep.T].mean(axis=1)[:, 1] > 0)
    # the dog-leg plate has square (unrounded) edges: only smooth vertices carry a surface radius (no convex rule here)
    _cv, cc = surface_radii(right, smooth_only=True)
    ys = np.arange(float(right.V[:, 1].min()) + 0.5, float(right.V[:, 1].max()) - 0.5, 2.0)
    n_y, at_y = count_sections(right, 1, ys)
    # App. C2 31.3 trims of RV-RWEP-BODY (a: forward, b: rearward, c: below)
    V = dense(right, 10.0)
    xr = ctx.regs['planes_abs_X']['XR']
    a = (xr + 375.0 - 0.4778 * (V[:, 2] - 250.0)) - V[:, 0]
    b = V[:, 0] - (xr + 625.0 + (V[:, 2] - 250.0) / 3.0)
    c = (250.0 + 0.25 * (V[:, 0] - (xr + 450.0))) - V[:, 2]
    trim = float(max(a.max(), b.max(), c.max()))
    ok = cc[0] >= 100.0 * 0.97 and n_y <= 2 and trim <= TOL
    ctx.add('REG.RW.ENDPLATE_SHAPE', GRP, 'RW Endplate Body: concave R >= 100, <= 2 sections in any Y-plane, inside the '
            'App. C2 31.3 trim planes (C3.11.2 a, b, d)', ctx.ok(ok),
            {'smallest_concave': fmt_rad(cc), 'max_Y_sections': [n_y, at_y], 'trim_excess_mm': round(trim, 2)},
            {'concave': 100, 'Y_sections': 2, 'trim_excess': TOL}, clauses=['C3.11.2.a', 'C3.11.2.b', 'C3.11.2.d'])


# ============================================================================== tail, exhaust
@rule
def tail_rules(ctx):
    tl = ctx.scene.part('tail')
    if tl is None:
        ctx.add('REG.TAIL.FROM_BELOW', GRP, 'Tail from below', 'SKIP', detail='no tail', clauses=['C3.9.1.b', 'C3.9.1.c'])
        return
    xr = ctx.regs['planes_abs_X']['XR']
    floor = merge([ctx.scene.part(k) for k in ('floor', 'diffuser', 'plank', 'bib')], 'floor_body')
    lo, hi = tl.V.min(0), tl.V.max(0)
    seen, n = [], 0
    for x in np.arange(lo[0] + 2.0, min(hi[0], xr + 295.0), 12.0):
        for y in np.arange(lo[1] + 2.0, hi[1] - 1.0, 12.0):
            i, _d = ray_first([tl, floor], (x, y, -300.0), (0, 0, 1.0))
            if i is None:
                continue
            n += 1
            if i == 0:
                seen.append((round(float(x)), round(float(y))))
    ctx.add('REG.TAIL.FROM_BELOW', GRP, 'Tail hidden from below by the Floor Body forward of XR + 295 (C3.9.1 b)',
            ctx.ok(n > 0 and not seen), {'rays': n, 'tail_seen_first': len(seen), 'e.g.': seen[:4]}, 0, clauses=['C3.9.1.b'])
    zs = np.arange(lo[2] + 1.0, min(hi[2], 450.0) - 0.5, 10.0)
    k, at = count_sections(tl, 2, zs)
    ctx.add('REG.TAIL.SECTIONS', GRP, 'Tail below Z 450: <= 3 sections in any Z-plane (C3.9.1 c)', ctx.ok(k <= 3), [k, at], 3,
            clauses=['C3.9.1.c'])


@rule
def exhaust_rules(ctx):
    """C3.9.2 a-h on the tailpipe (W0-D: c and e were missing; the inner diameter was read 3 mm inside the oblique exit)."""
    ex = ctx.scene.part('exhaust')
    ids = ['C3.9.2.a', 'C3.9.2.b', 'C3.9.2.c', 'C3.9.2.d', 'C3.9.2.e', 'C3.9.2.f', 'C3.9.2.g', 'C3.9.2.h']
    if ex is None:
        ctx.add('REG.EXHAUST.BORE', GRP, 'Tailpipe', 'SKIP', detail='part "exhaust" not found', clauses=ids)
        return
    an = ctx.scene.anchors().get('exhaust_fia') or {}
    axis = np.array(an.get('dir') or [1.0, 0.0, 0.0])
    axis = axis / np.linalg.norm(axis)
    V = ex.V
    exit_x = float(V[:, 0].max())
    # axis point: the exit rim centre
    rim = V[V[:, 0] > exit_x - 3.5]
    c_exit = np.array(an.get('pos') or rim.mean(0), float)
    # sections perpendicular to the axis: transform to the axis frame (u along the axis, measured back from the exit)
    u_ax = axis
    tmp = np.array([0.0, 1.0, 0.0])
    v_ax = tmp - u_ax * float(tmp @ u_ax)
    v_ax /= np.linalg.norm(v_ax)
    w_ax = np.cross(u_ax, v_ax)
    L = (V - c_exit) @ u_ax
    Q = np.stack([L, (V - c_exit) @ v_ax, (V - c_exit) @ w_ax], 1)
    diam, walls, secs = [], [], []
    for back in (10.0, 50.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 370.0):
        loops = G.section_loops(Q, ex.T, 0, -back)
        secs.append(len(loops))
        if len(loops) >= 2:
            areas = [abs(G.polygon_area(Lp)) for Lp in loops]
            inner, outer = loops[int(np.argmin(areas))], loops[int(np.argmax(areas))]
            di = 2.0 * float(np.mean(np.hypot(inner[:, 0], inner[:, 1])))
            do = 2.0 * float(np.mean(np.hypot(outer[:, 0], outer[:, 1])))
            diam.append((back, round(di, 2)))
            walls.append((back, round((do - di) / 2.0, 2)))
        else:
            diam.append((back, None))
    tp = ctx.regs['tail_and_exhaust']['tailpipe']
    ds = [d for _, d in diam if d is not None]
    const = len(ds) == len(diam) and (max(ds) - min(ds) <= 1.0)
    ok_e = const and all(tp['inner_d'][0] - 0.5 <= d <= tp['inner_d'][1] + 0.5 for d in ds)
    ctx.add('REG.EXHAUST.BORE', GRP, 'Tailpipe: circular internal section of constant diameter 90-130 over its last 370 mm '
            '(sections normal to the axis, 10-370 mm inside the exit) (C3.9.2 e)', ctx.ok(ok_e), diam, tp['inner_d'],
            detail='' if const else 'diameter varies or no bore section', clauses=['C3.9.2.e'])
    ws = [w for _, w in walls]
    ok_c = bool(ws) and all(0.5 - 0.05 <= w <= 3.0 + 0.05 for w in ws)
    ctx.add('REG.EXHAUST.WALL', GRP, 'Tailpipe wall thickness 0.5-3 mm (C3.9.2 c)', ctx.ok(ok_c), walls, [0.5, 3.0], clauses=['C3.9.2.c'])
    # exit circumference: X between XR+390 and XR+400, above Z 350 (d)
    xr = ctx.regs['planes_abs_X']['XR']
    ring = V[np.abs((V - c_exit) @ u_ax) < 0.6]
    ok_d = len(ring) > 0 and ring[:, 0].min() >= xr + 390 - TOL and ring[:, 0].max() <= xr + 400 + TOL and ring[:, 2].min() >= 350 - TOL
    ctx.add('REG.EXHAUST.EXIT', GRP, 'Tailpipe exit circumference within XR+390..400 and above Z 350 (C3.9.2 d)', ctx.ok(ok_d),
            None if not len(ring) else {'X': [round(float(ring[:, 0].min()), 2), round(float(ring[:, 0].max()), 2)],
                                        'min_Z': round(float(ring[:, 2].min()), 2)}, {'X': [xr + 390, xr + 400], 'min_Z': 350},
            clauses=['C3.9.2.d'])
    # RV-TAILPIPE (a) for the pipe; the support is checked against RV-TAILPIPE-BRACKET below
    r = tp['RV']
    bx, bat = VR.box_excess_at(np.c_[V[:, 0], np.abs(V[:, 1]), V[:, 2]], [r['X'][0], 0, r['Z'][0]], [r['X'][1], r['Y_half'], r['Z'][1]])
    ctx.add('REG.EXHAUST.RV', GRP, 'Tailpipe inside RV-TAILPIPE (C3.9.2 a)', ctx.ok(bx <= TOL), round(bx, 2), TOL,
            detail=f'worst at (X, |Y|, Z) {bat}', clauses=['C3.9.2.a'])
    # sections: <= 2 in any Y- and Z-plane (b)
    ny, aty = count_sections(ex, 1, np.arange(-55.0, 55.1, 5.0))
    nz, atz = count_sections(ex, 2, np.arange(float(V[:, 2].min()) + 1.0, float(V[:, 2].max()) - 0.5, 5.0))
    ctx.add('REG.EXHAUST.SECTIONS', GRP, 'Tailpipe <= 2 sections in any Y- and Z-plane (C3.9.2 b)', ctx.ok(ny <= 2 and nz <= 2),
            {'Y': [ny, aty], 'Z': [nz, atz]}, 2, clauses=['C3.9.2.b'])
    # unobstructed bore (f): rays along the axis from the exit plane inwards hit only the pipe's own bore floor
    others = [ctx.scene.part(k) for k in ('tail', 'rear_body', 'rw_pylon', 'rw_brace', 'exhaust_bracket', 'diffuser')]
    others = [o for o in others if o is not None]
    blocked, n = 0, 0
    di = min(ds) if ds else 0.0
    for rr in (0.0, 0.35, 0.7):
        for ang in np.linspace(0, 2 * math.pi, 8, endpoint=False):
            o = c_exit + (v_ax * math.cos(ang) + w_ax * math.sin(ang)) * rr * di / 2.0 + u_ax * 5.0
            n += 1
            i, d = ray_first([ex] + others, tuple(o), tuple(-u_ax))
            if i is not None and i > 0 and d < 370.0:
                blocked += 1
    ctx.add('REG.EXHAUST.UNOBSTRUCTED', GRP, 'Tailpipe bore unobstructed by other bodywork over its last 370 mm (C3.9.2 f)',
            ctx.ok(blocked == 0), {'rays': n, 'blocked': blocked}, 0, clauses=['C3.9.2.f'])
    # support (g): exactly one, in a [30, 25, 80] box (free orientation: sorted extents), intersecting pipe and tail
    br = ctx.scene.part('exhaust_bracket')
    tail = ctx.scene.part('tail')
    if br is None:
        ctx.add('REG.EXHAUST.SUPPORT', GRP, 'Tailpipe support over the last 150 mm (C3.9.2 g)', 'FAIL', detail='no support part',
                clauses=['C3.9.2.g'])
    else:
        ext = np.sort(br.V.max(0) - br.V.min(0))
        fits = bool((ext <= np.sort([30.0, 25.0, 80.0]) + TOL).all())
        hits_pipe = len(br.bvh().overlap(ex.bvh())) > 0
        hits_tail = tail is not None and len(br.bvh().overlap(tail.bvh())) > 0
        in_last = float(br.V[:, 0].min()) >= exit_x - 150.0 - TOL
        shells = len(np.unique(br.labels()))
        ok_g = fits and hits_pipe and hits_tail and in_last and shells == 1
        ctx.add('REG.EXHAUST.SUPPORT', GRP, 'Tailpipe: one support over its last 150 mm, inside RV-TAILPIPE-BRACKET [30, 25, 80], '
                'intersecting the tailpipe and the Tail (C3.9.2 g)', ctx.ok(ok_g),
                {'extent_sorted': [round(float(v), 1) for v in ext], 'intersects_pipe': hits_pipe, 'intersects_tail': hits_tail,
                 'within_last_150': in_last, 'supports': shells}, {'box': [30, 25, 80]}, clauses=['C3.9.2.g'])
    # axis (h): Y 0, 0-2.5 deg tail up
    tilt = math.degrees(math.atan2(axis[2], axis[0]))
    ok_h = abs(c_exit[1]) <= 0.5 and abs(axis[1]) < 1e-6 and tp['tilt_deg_tail_up'][0] - 0.05 <= tilt <= tp['tilt_deg_tail_up'][1] + 0.05
    ctx.add('REG.EXHAUST.AXIS', GRP, 'Tailpipe bore: right circular cylinder on Y 0, axis 0-2.5 deg tail up (C3.9.2 h)', ctx.ok(ok_h),
            {'axis_Y_offset': round(float(c_exit[1]), 2), 'tilt_deg': round(tilt, 2)}, tp['tilt_deg_tail_up'], clauses=['C3.9.2.h'])


# ============================================================================== assembly-level rules
@rule
def assembly_rules(ctx):
    # C3.12 Front Wing Bodywork to Nose: apart from the pylons, no FW bodywork may intersect the Nose
    parts = fw_parts(ctx)
    nose = ctx.scene.part('nose_chassis')
    if parts is None or nose is None:
        ctx.add('REG.ASSEMBLY.FW_NOSE', GRP, 'FW vs nose', 'SKIP', detail='no FW / nose', clauses=['C3.12.fw_nose'])
    else:
        fwb = merge([parts.get(k) for k in ('fw_el1', 'fw_el2', 'fw_el3', 'fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer')],
                    'fw_bodywork_no_pylons')
        hits = len(fwb.bvh().overlap(nose.bvh()))
        ctx.add('REG.ASSEMBLY.FW_NOSE', GRP, 'Front Wing Bodywork (pylons excepted) does not intersect the Nose (C3.12)',
                ctx.ok(hits == 0), hits, 0, unit='intersecting triangle pairs', clauses=['C3.12.fw_nose'])
    # C3.12 Upper to Floor d: no part of the Engine Cover visible from below
    rb = ctx.scene.part('rear_body')
    floor = merge([ctx.scene.part(k) for k in ('floor', 'diffuser', 'plank', 'bib', 'floor_foot', 'wake_boards', 'floor_le_device')],
                  'floor_body')
    if rb is None or floor is None:
        ctx.add('REG.ASSEMBLY.EC_FROM_BELOW', GRP, 'Engine cover from below', 'SKIP', detail='no rear body / floor',
                clauses=['C3.12.ec_below'])
    else:
        lo, hi = rb.V.min(0), rb.V.max(0)
        seen, n = [], 0
        for x in np.arange(max(lo[0], 1300.0) + 3.0, hi[0] - 1.0, 25.0):
            for y in np.arange(lo[1] + 3.0, hi[1] - 1.0, 25.0):
                i, _d = ray_first([rb, floor], (x, y, -300.0), (0, 0, 1.0))
                if i is None:
                    continue
                n += 1
                if i == 0:
                    seen.append((round(float(x)), round(float(y))))
        ctx.add('REG.ASSEMBLY.EC_FROM_BELOW', GRP, 'No part of the Engine Cover visible from below with the Floor Body in place '
                '(C3.12 Upper to Floor d)', ctx.ok(n > 0 and not seen), {'rays': n, 'engine_cover_seen': len(seen), 'e.g.': seen[:4]}, 0,
                clauses=['C3.12.ec_below'])
    # C3.8.1 a ii: Sidepod more than 50 mm from the Floor Board
    boards = ctx.scene.part('wake_boards')
    sp = merge([rb.subset(rb.V[rb.T].mean(axis=1)[:, 0] < 1300.0) if rb is not None else None, ctx.scene.part('inlet_cowl')], 'sidepod')
    if boards is None or sp is None:
        ctx.add('REG.SIDEPOD.BOARD_GAP', GRP, 'Sidepod vs floor boards', 'SKIP', detail='no boards / sidepod', clauses=['C3.8.1.a.ii'])
    else:
        bvh = sp.bvh()
        d = min((bvh.find_nearest(Vector(p), 200.0)[3] or 200.0) for p in dense(boards, 10.0))
        ctx.add('REG.SIDEPOD.BOARD_GAP', GRP, 'Sidepod more than 50 mm from the Floor Board (C3.8.1 a ii)', ctx.ok(d > 50.0),
                round(float(d), 1), 50, clauses=['C3.8.1.a.ii'])


@rule
def mirror_stays(ctx):
    """C3.7.6 d-g: inner stay in RV-MIRROR-ISTAY, intersecting the Mirror Body and the Mid Chassis; rear stay in
    RV-MIRROR-RSTAY, intersecting the Mirror Body and the Sidepod (App. C2 33.6 / 33.7 cuboids)."""
    xc = ctx.regs['planes_abs_X']['XC']
    st, rs, hs = ctx.scene.part('mirror_stay_inner'), ctx.scene.part('mirror_stay_rear'), ctx.scene.part('mirror_housing')
    ck = merge([ctx.scene.part('cockpit'), ctx.scene.part('nose_chassis')], 'mid_chassis')
    sp = merge([ctx.scene.part('rear_body'), ctx.scene.part('inlet_cowl')], 'sidepod')
    if st is None or rs is None or hs is None:
        ctx.add('REG.MIRROR.STAYS', GRP, 'Mirror stays', 'SKIP', detail='no stays / housing', clauses=['C3.7.6.d', 'C3.7.6.e',
                                                                                                   'C3.7.6.f', 'C3.7.6.g'])
        return

    def in_cuboids(P, boxes):
        ay = np.abs(P[:, 1])
        ok = np.zeros(len(P), bool)
        for (a, b) in boxes:
            lo, hi = np.minimum(a, b), np.maximum(a, b)
            ok |= ((P[:, 0] >= lo[0] - TOL) & (P[:, 0] <= hi[0] + TOL) & (ay >= lo[1] - TOL) & (ay <= hi[1] + TOL)
                   & (P[:, 2] >= lo[2] - TOL) & (P[:, 2] <= hi[2] + TOL))
        return ok
    istay = [((xc - 830, 175, 600), (xc - 730, 500, 665)), ((xc - 830, 175, 570), (xc - 730, 260, 600))]
    rstay = [((xc - 765, 500, 450), (xc - 450, 630, 700))]
    Pi, Pr = dense(st, 5.0), dense(rs, 5.0)
    out_i, out_r = int((~in_cuboids(Pi, istay)).sum()), int((~in_cuboids(Pr, rstay)).sum())
    x_i = len(st.bvh().overlap(hs.bvh())) > 0 and ck is not None and len(st.bvh().overlap(ck.bvh())) > 0
    x_r = len(rs.bvh().overlap(hs.bvh())) > 0 and sp is not None and len(rs.bvh().overlap(sp.bvh())) > 0
    ok = out_i == 0 and out_r == 0 and x_i and x_r
    ctx.add('REG.MIRROR.STAYS', GRP, 'Mirror inner stay in RV-MIRROR-ISTAY touching the body and the Mid Chassis; rear stay in '
            'RV-MIRROR-RSTAY touching the body and the Sidepod (C3.7.6 d-g)', ctx.ok(ok),
            {'inner_samples_outside': out_i, 'rear_samples_outside': out_r, 'inner_intersects_body_and_chassis': x_i,
             'rear_intersects_body_and_sidepod': x_r}, 0, clauses=['C3.7.6.d', 'C3.7.6.e', 'C3.7.6.f', 'C3.7.6.g', 'C3.7.6.l'])


@rule
def cockpit_aperture(ctx):
    """C3.16.10 'Cockpit Entry' aperture: per side inside an axis-aligned [850, 200, 200] box, <= 175,000 mm2 (W0-D: the
    W0-C opening was 855 x 410)."""
    parts = [ctx.scene.part(k) for k in ('nose_chassis', 'cockpit')]
    parts = [p for p in parts if p is not None]
    if not parts:
        ctx.add('REG.COCKPIT.APERTURE', GRP, 'Cockpit entry aperture', 'SKIP', detail='no cockpit', clauses=['C3.16.10'])
        return
    body = merge(parts, 'rim')
    rim = ctx.design['cockpit']['opening_inner_edge']['rim_Z']
    # the aperture is the opening through the bodywork skin: measured where the inner wall is vertical, under the
    # rim's R6 edge radius (like REG.COCKPIT.ENTRY_TEMPLATE); the flood stops at XC, where the well opens to the
    # headrest and the engine cover behind
    z = float(min(rim['Z'])) - 8.0
    shells = body.shells_at(2, z)
    xc = ctx.regs['planes_abs_X']['XC']
    box = (xc - 1000.0, -300.0, xc, 300.0)
    mask, gxs, gys, leaked = G.flood_region(shells, box, (1400.0, 0.0), step=2.0)
    gx, gy = np.meshgrid(gxs, gys, indexing='ij')
    region = np.stack([gx[mask], gy[mask]], 1)
    # the opening ends at XC (the tub's rear wall is open to the headrest / engine cover behind it): clip there
    region = region[region[:, 0] <= xc + TOL]
    if not len(region):
        ctx.add('REG.COCKPIT.APERTURE', GRP, 'Cockpit entry aperture', 'SKIP', detail=f'no free region at Z {z}', clauses=['C3.16.10'])
        return
    lo, hi = region.min(0), region.max(0)
    # extents by 0.1 mm line scans (the 2 mm grid only gives the area)
    front_x = 1400.0 - G.free_run(shells, (1400.0, 0.0), (-1.0, 0.0), step=0.1, max_len=700.0)
    length = float(xc - front_x)
    half = 0.0
    for x in np.arange(front_x + 1.0, xc, 10.0):
        for sgn in (1.0, -1.0):
            half = max(half, G.free_run(shells, (float(x), 0.0), (0.0, sgn), step=0.1, max_len=400.0))
    area_side = float((region[:, 1] > 0).sum()) * 4.0
    lim = ((ctx.regs.get('clauses') or {}).get('C3.16.10') or {}).get('limit') or {'box': [850, 200, 200], 'area_per_side': 175000}
    ok = length <= lim['box'][0] + TOL and half <= lim['box'][1] + TOL and area_side <= lim['area_per_side']
    ctx.add('REG.COCKPIT.APERTURE', GRP, 'Cockpit opening within the C3.16.10 aperture box: <= 850 long, <= 200 per side, '
            '<= 175,000 mm2 per side', ctx.ok(ok), {'length': round(length, 1), 'half_width': round(half, 1),
                                                    'area_per_side_mm2': round(area_side)}, {'length': 850, 'half_width': 200,
                                                                                            'area_per_side': 175000},
            detail=f'free region at Z {z:.1f} (2 mm grid, from X {lo[0]:.0f} to {hi[0]:.0f})', clauses=['C3.16.10'])


@rule
def roll_structure(ctx):
    """C12.4.2 c (above Z 935: tangent continuous, no concave radius, convex R >= 20) and d (Z 910 section >= 10,000 mm2 and
    containing a 70 mm axis-aligned square, maintained below; convex-hull areas per the C12.4.2 note)."""
    hoop = ctx.scene.part('engine_cover_airbox')
    if hoop is None:
        ctx.add('REG.ROLL_HOOP.ABOVE_Z935', GRP, 'Roll structure above Z 935', 'SKIP', detail='no hoop',
                clauses=['C12.4.2.c', 'C12.4.2.d'])
        return
    V, T = hoop.V, hoop.T
    tc = ctx.design['cameras']['tcam']
    # exempt: the T-camera mount footprint (+25 mm), the duct opening's bezel edge (Z < 935 anyway), buried surface
    near_tcam = (V[:, 0] >= tc['X'][0] - 25.0) & (V[:, 0] <= tc['X'][1] + 25.0) & (np.abs(V[:, 1]) <= tc['w'] / 2 + 25.0)
    keep = (V[:, 2] > 935.0) & ~near_tcam
    buried_by = [ctx.scene.part(k) for k in ('rear_body', 'fin')]
    buried_by = [b for b in buried_by if b is not None]
    if buried_by:
        cand = np.where(keep)[0]
        for i in cand:
            if any(VR.point_inside(b, tuple(V[i] + np.array([0.0, 0.0, 0.01]))) for b in buried_by):
                keep[i] = False
    E, kap = edge_curvature(V, T, keep)
    if not len(E):
        ctx.add('REG.ROLL_HOOP.ABOVE_Z935', GRP, 'Roll structure above Z 935', 'SKIP', detail='no surface above Z 935',
                clauses=['C12.4.2.c'])
    else:
        kmax = float(kap.max())
        kmin = float(kap.min())
        i_cv, i_cc = int(np.argmax(kap)), int(np.argmin(kap))
        r_cv = 1.0 / kmax if kmax > 1e-9 else math.inf
        r_cc = -1.0 / kmin if kmin < -1e-9 else math.inf
        ok = r_cv >= 20.0 * 0.97 and r_cc >= 1000.0
        mid = lambda i: [round(float(v)) for v in (V[E[i, 0]] + V[E[i, 1]]) / 2]  # noqa: E731
        ctx.add('REG.ROLL_HOOP.ABOVE_Z935', GRP, 'Roll structure surface above Z 935: convex R >= 20, no concave radius (flatter '
                'than R1000 counts as flat), no fold (C12.4.2 c)', ctx.ok(ok),
                {'min_convex_R': None if math.isinf(r_cv) else round(r_cv, 1), 'at': mid(i_cv),
                 'min_concave_R': None if math.isinf(r_cc) else round(r_cc, 1), 'concave_at': mid(i_cc), 'edges': int(len(E))},
                {'convex': 20, 'concave': 'none (>= 1000)'}, detail='edge normal curvature from area-weighted vertex normals; '
                                                                     'T-camera mount and surface buried in the engine cover exempt',
                clauses=['C12.4.2.c'])
    rv = ctx.regs['roll_hoop']['RV']
    res, ok = {}, True
    for z in (910.0, 890.0, 870.0, 850.0):
        # gate fix r3: the hoop's rear taper now runs on into the engine cover (to X 2330), so a section loop can start
        # inside RV-ROLL-HOOP and end outside it; such a loop is CLIPPED to the RV's X range (it was dropped whole when
        # its mean X passed X 2140, which lost the hoop's rear block and its 70 mm square)
        loops = [_clip_x(L, rv['X'][1]) for L in loops_at(hoop, 2, z) if L[:, 0].min() < rv['X'][1] - 10]
        loops = [L for L in loops if len(L) >= 3]
        if not loops:
            res[str(int(z))] = None
            ok = False
            continue
        P = np.concatenate(loops)
        hull = _hull(P)
        a = abs(G.polygon_area(hull))
        sq = _square_fits(loops, 70.0)
        res[str(int(z))] = {'hull_area_mm2': round(a), 'square_70': sq}
        ok &= a >= 10000.0 and sq
    ctx.add('REG.ROLL_HOOP.SECTION_Z910', GRP, 'Horizontal sections at Z 910 and below: convex-hull area >= 10,000 mm2 and a 70 mm '
            'axis-aligned square inside (C12.4.2 d)', ctx.ok(ok), res, {'area': 10000, 'square': 70}, clauses=['C12.4.2.d'])


def _clip_x(L, x_max):
    """Clip a closed 2D-in-XY loop (N, 3 or N, 2 points; X in column 0) to X <= x_max (Sutherland-Hodgman)."""
    L = np.asarray(L, dtype=np.float64)
    out = []
    n = len(L)
    for i in range(n):
        a, b = L[i], L[(i + 1) % n]
        ina, inb = a[0] <= x_max, b[0] <= x_max
        if ina:
            out.append(a)
        if ina != inb:
            t = (x_max - a[0]) / (b[0] - a[0])
            out.append(a + (b - a) * t)
    return np.array(out) if out else np.zeros((0, L.shape[1]))


def _hull(P):
    P = np.unique(np.round(P, 4), axis=0)
    P = P[np.lexsort((P[:, 1], P[:, 0]))]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in P:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in P[::-1]:
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return np.array(lower[:-1] + upper[:-1])


def _square_fits(loops, s, step=5.0):
    """Does an axis-aligned s x s square fit inside the section (union of loops, even-odd per loop set)?"""
    P = np.concatenate(loops)
    lo, hi = P.min(0), P.max(0)
    grid = np.linspace(0.0, s, 8)
    gx, gy = np.meshgrid(grid, grid, indexing='ij')
    offs = np.stack([gx.ravel(), gy.ravel()], 1)
    for x in np.arange(lo[0], hi[0] - s + 0.01, step):
        for y in np.arange(lo[1], hi[1] - s + 0.01, step):
            if G.points_in_polygons(offs + np.array([x, y]), loops).all():
                return True
    return False


@rule
def fw_profile_trim(ctx):
    """C3.10.9: Front Wing Profiles remaining outboard of the Front Wing Endplate are discarded before trimming - so no
    profile surface may stand outboard of the endplate (W0-D: at Y 640 the element tips stood 10-35 mm proud)."""
    parts = fw_parts(ctx)
    if parts is None:
        ctx.add('REG.FW.PROFILE_TRIM', GRP, 'FW profiles inside the endplate', 'SKIP', detail='no FW', clauses=['C3.10.9.trim'])
        return
    prof = merge([parts.get(k) for k in ('fw_el1', 'fw_el2', 'fw_el3')], 'fw_profiles')
    asm = merge([parts.get(k) for k in ('fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer')], 'fw_endplate')
    if prof is None or asm is None:
        ctx.add('REG.FW.PROFILE_TRIM', GRP, 'FW profiles inside the endplate', 'SKIP', detail='no profiles / endplate',
                clauses=['C3.10.9.trim'])
        return
    P = prof.V[np.abs(prof.V[:, 1]) > float(np.abs(asm.V[:, 1]).min()) - 5.0]
    bvh = asm.bvh()
    out = []
    for p in P:
        sgn = float(np.sign(p[1]))
        # where the endplate covers this (X, Z) in side view, the first endplate surface met from far outboard must
        # lie outboard of the profile point (else the profile stands proud of the endplate)
        loc, nrm, _i, _dist = bvh.ray_cast(Vector((p[0], sgn * 2000.0, p[2])), Vector((0.0, -sgn, 0.0)), 4000.0)
        # a grazing hit on the endplate's rounded front / rear edge is not "outboard of the endplate"
        if loc is not None and abs(nrm.y) > 0.7 and abs(loc.y) < abs(p[1]) - TOL:
            out.append([round(float(v)) for v in p])
    ctx.add('REG.FW.PROFILE_TRIM', GRP, 'No Front Wing Profile surface outboard of the Front Wing Endplate (C3.10.9)',
            ctx.ok(not out), len(out), 0, unit='profile vertices', detail=f'e.g. {out[:4]}' if out else f'{len(P)} tip vertices tested',
            clauses=['C3.10.9.trim'])


@rule
def halo_fairing(ctx):
    """C3.13 fairing on the Secondary Roll Structure: in RV-HALO (CAD not public: see REG.HALO), no convex radius under 2 mm,
    joined to the Front Bodywork with a fillet <= 10. The model's halo tube doubles as the fairing (spec 1.3): its surface
    curvature is measured with edge normal curvature (sections of a swept tube read smaller radii when cut obliquely)."""
    h = merge([ctx.scene.part('halo'), ctx.scene.mesh('halo_pillar')], 'halo')
    if h is None:
        ctx.add('REG.HALO.FAIRING_RADIUS', GRP, 'Halo fairing radius', 'SKIP', detail='no halo nodes', clauses=['C3.13.halo_fairing.b'])
        return
    lab = h.labels()
    shells = [h.subset(lab == c) for c in np.unique(lab)]
    worst = (math.inf, None)
    for i, sub in enumerate(shells):
        # ends buried in the plinth, the rear mounts or the hoop are not surfaces of the car
        cv, _cc = surface_radii(sub, [o for j, o in enumerate(shells) if j != i])
        if cv[0] < worst[0]:
            worst = cv
    ctx.add('REG.HALO.FAIRING_RADIUS', GRP, 'Halo fairing surfaces: no convex radius under 2 mm (C3.13 fairing b)',
            ctx.ok(worst[0] >= 2.0 * 0.97), fmt_rad(worst), 2, detail='edge normal curvature; buried ends exempt',
            clauses=['C3.13.halo_fairing.b'])


def _row_intervals(L, ys):
    """Inside intervals of a closed loop (X, Y) on the scanlines Y = ys: (row index, x_from, x_to) arrays."""
    A, B = L, np.roll(L, -1, axis=0)
    m = (np.minimum(A[:, 1], B[:, 1])[:, None] <= ys[None, :]) & (np.maximum(A[:, 1], B[:, 1])[:, None] > ys[None, :])
    e, k = np.nonzero(m)
    if not len(e):
        return np.zeros(0, int), np.zeros(0), np.zeros(0)
    t = (ys[k] - A[e, 1]) / (B[e, 1] - A[e, 1])
    x = A[e, 0] + t * (B[e, 0] - A[e, 0])
    order = np.lexsort((x, k))
    k, x = k[order], x[order]
    return k[0::2], x[0::2], x[1::2]  # a closed loop crosses every scanline an even number of times


def slab_regions(loops, x0=-math.inf, x1=math.inf, dy=2.0, tol=0.5):
    """Connected regions of a Z-plane section (loops in (X, Y)) inside the slab x0 <= X <= x1.

    A simple closed loop bounds ONE connected region, so a loop that lies within the slab is one piece by construction
    (thin slivers - a rim cut near its top - never fragment). A loop the slab boundary cuts is split by scanlines every
    dy: its inside intervals, clipped to the slab, joined across rows where they overlap. Pieces of different loops join
    where their intervals overlap or come within tol (0.5 mm) in a row or the next: nesting (holes fill), overlapping
    shells, and shells of one assembly that only touch (the nose and the tub at X 980 are one volume after the
    Combination, C3.7.8). A component cut out of a closed shell by X-planes (the Forward Chassis between XA and
    XC-875) is its section clipped to the slab, not the section of the open face subset."""
    loops = [np.asarray(L, float) for L in loops if len(L) >= 3]
    if not loops:
        return 0
    ylo = min(float(L[:, 1].min()) for L in loops)
    yhi = max(float(L[:, 1].max()) for L in loops)
    ys = np.arange(ylo + 0.5 * dy, yhi, dy)
    if not len(ys):
        ys = np.array([0.5 * (ylo + yhi)])
    rows, lo_, hi_, owner, whole = [], [], [], [], []
    for li, L in enumerate(loops):
        lx0, lx1 = float(L[:, 0].min()), float(L[:, 0].max())
        if lx1 < x0 - tol or lx0 > x1 + tol:
            continue
        k, a, b = _row_intervals(L, ys)
        a, b = np.maximum(a, x0), np.minimum(b, x1)
        keep = b - a > 1e-6
        rows.append(k[keep])
        lo_.append(a[keep])
        hi_.append(b[keep])
        owner.append(np.full(int(keep.sum()), li))
        whole.append(np.full(int(keep.sum()), lx0 >= x0 - tol and lx1 <= x1 + tol))
    if not rows or not sum(len(r) for r in rows):
        return 0
    rows, lo_, hi_ = np.concatenate(rows), np.concatenate(lo_), np.concatenate(hi_)
    owner, whole = np.concatenate(owner), np.concatenate(whole)
    n = len(rows)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri
    first = {}
    for i in range(n):  # a loop inside the slab is one piece
        if whole[i]:
            if owner[i] in first:
                union(first[owner[i]], i)
            else:
                first[owner[i]] = i
    by_row = {}
    for i in np.argsort(rows, kind='stable'):
        by_row.setdefault(int(rows[i]), []).append(int(i))
    for r, idx in by_row.items():
        for nb in (idx, by_row.get(r + 1, [])):
            for i in idx:
                for j in nb:
                    if j == i or (whole[i] and owner[i] == owner[j]):  # already one piece
                        continue
                    if lo_[i] <= hi_[j] + tol and lo_[j] <= hi_[i] + tol:
                        union(i, j)
    return len({find(i) for i in range(n)})


def count_slab_sections(md, values, x0=-math.inf, x1=math.inf):
    """Max regions over Z-planes of md's section clipped to x0 <= X <= x1 (slab_regions)."""
    worst, at = 0, None
    for v in values:
        k = slab_regions(loops_at(md, 2, float(v)), x0, x1)
        if k > worst:
            worst, at = k, float(v)
    return worst, at


@rule
def component_sections(ctx):
    """C3.2.4 b / the component clauses that allow more: sections per plane for the components the model builds as
    separable parts (per side where the car has two). W0-D: components that are an X-range of a shell (Forward
    Chassis, Mid Chassis, Engine Cover) are the shell's closed Z-sections clipped to that range (slab_regions), at a
    5 mm pitch (the W0-D try's XC contour switch left a 12 mm Z band of islands that a 20 mm pitch stepped over)."""
    out, ok = {}, True
    tests = []
    hs = ctx.scene.part('mirror_housing')
    if hs is not None:
        r = hs.subset(hs.V[hs.T].mean(axis=1)[:, 1] > 0)
        lo, hi = r.V.min(0), r.V.max(0)
        tests.append(('mirror_body', r, [(0, np.arange(lo[0] + 1, hi[0] - 0.5, 5.0), 1), (1, np.arange(lo[1] + 1, hi[1] - 0.5, 5.0), 1),
                                         (2, np.arange(lo[2] + 1, hi[2] - 0.5, 5.0), 1)], 'C3.2.4.b', None))
    br = rw_parts(ctx)
    if br is not None and br.get('rw_brace') is not None:
        b = br['rw_brace']
        lo, hi = b.V.min(0), b.V.max(0)
        tests.append(('rw_brace', b, [(1, np.arange(lo[1] + 1, hi[1] - 0.5, 25.0), 1)], 'C3.11.3.b', None))
    nose = ctx.scene.part('nose_chassis')
    if nose is not None:
        xa, xc = ctx.regs['planes_abs_X']['XA'], ctx.regs['planes_abs_X']['XC']
        lo, hi = nose.V.min(0), nose.V.max(0)
        tests.append(('nose_x', nose, [(0, np.arange(lo[0] + 2, xa, 25.0), 1)], 'C3.2.4.b', None))
        # the RV-BODY-FRONT split (App. C2 12.12): Nose ahead of XA (no Z-plane count), Forward Chassis XA -> XC-875,
        # Mid Chassis aft of it (with the tub)
        zs = np.arange(lo[2] + 2, hi[2] - 1, 5.0)
        tests.append(('forward_chassis_z', nose, [(2, zs, 2)], 'C3.7.2.c', (xa, xc - 875.0)))
        # the Mid Chassis = the chassis aft of XC-875: the tub and the coaming bead round the opening (the bead joins
        # the chassis top ahead of the opening to the rim: without it the 5 mm rim step at X 980 reads as islands)
        tub = ctx.scene.part('cockpit:tub') or ctx.scene.part('cockpit')
        mid = merge([nose, tub, ctx.scene.part('cockpit_bead')], 'mid_chassis')
        mlo, mhi = mid.V.min(0), mid.V.max(0)
        tests.append(('mid_chassis_z', mid, [(2, np.arange(mlo[2] + 2, mhi[2] - 1, 5.0), 2)], 'C3.7.3.b', (xc - 875.0, math.inf)))
    rb = merge([ctx.scene.part('rear_body'), ctx.scene.part('fin')], 'engine_cover')
    if rb is not None:
        lo, hi = rb.V.min(0), rb.V.max(0)
        # RV-EC starts at XF 1300 (App. C2 17.1); ahead of it the rear body is Sidepod
        tests.append(('engine_cover_z', rb, [(2, np.arange(lo[2] + 5, hi[2] - 2, 5.0), 2)], 'C3.8.2.b', (1300.0, math.inf)))
    cl = []
    for name, md, planes, clause, slab in tests:
        for axis, vals, lim in planes:
            k, at = count_sections(md, axis, vals) if slab is None else count_slab_sections(md, vals, *slab)
            out[f'{name}_{"XYZ"[axis]}'] = [k, at, lim]
            ok &= k <= lim
        cl.append(clause)
    ctx.add('REG.COMPONENT.SECTIONS', GRP, 'Sections per plane: mirror body single (C3.2.4 b), brace single per Y-plane (C3.11.3 b), '
            'nose single per X-plane ahead of XA, forward chassis (XA -> XC-875), mid chassis (aft of it, with the tub) and '
            'engine cover (from X 1300) <= 2 per Z-plane at a 5 mm pitch (C3.7.2 c, C3.7.3 b, C3.8.2 b)',
            ctx.ok(ok), out, None, clauses=sorted(set(cl)))


def _near(P, Q, dist, chunk=2048):
    """Per point of P: is any point of Q within dist (brute force in chunks; Q is a few thousand vertices)."""
    out = np.zeros(len(P), bool)
    if len(P) == 0 or Q is None or len(Q) == 0:
        return out
    d2 = dist * dist
    for i in range(0, len(P), chunk):
        p = P[i:i + chunk]
        out[i:i + chunk] = (((p[:, None, :] - Q[None, :, :]) ** 2).sum(2) <= d2).any(1)
    return out


@rule
def mid_chassis_radii(ctx):
    """C3.7.3 c / d (wave 1, G1): Mid Chassis aerodynamic surfaces - the nose/chassis aft of XC-875 and the cockpit tub -
    carry no concave radius under 50 mm (except within 50 mm of the halo or 25 mm of the C3.16.10 aperture) and no convex
    radius under 25 mm below Z 200. Sections per closed shell (as REG.EC.XPLANE_CURVATURE): X-planes every 20 mm, Y-planes
    through the rim top (|Y| 230..270: the side profile of the rim rise, its top edge only) and Z-planes every 10 mm up
    to Z 560. Exempt: the cockpit interior
    and the rim band within 25 mm of the opening edge (|Y| <= opening half-width + 25 above the liner floor), points within
    50 mm of the halo nodes, and the loft end caps (the nose / tub junction at the opening front and the tub's rear cap at
    XC, which lies inside the engine cover). The junction itself is checked separately: the plan outline's turn across the
    opening front (nose at X-4 / X-1, tub at X+1 / X+4, i.e. over a 5 mm baseline) at Z 300..550 (the side wall,
    below the shoulder corner) read as a plan radius (5 mm / turn) must be >= 50 when concave: a kink at the junction
    reads as ~5 mm / its angle; and the outlines 2 mm apart (X-1 / X+1) may not differ by more than 1 mm beyond what
    their slope explains (a step). Z-planes are only cut through the walls (Z <= 560): see the note in the scan."""
    xc = ctx.regs['planes_abs_X']['XC']
    x_mid0 = xc - 875.0
    nose = ctx.scene.part('nose_chassis')
    tub = ctx.scene.part('cockpit:tub')
    if tub is None or nose is None:
        ctx.add('REG.CHASSIS.MID_RADII', GRP, 'Mid Chassis radii (C3.7.3 c, d)', 'SKIP', detail='no nose_chassis / cockpit:tub',
                clauses=['C3.7.3.cd'])
        return
    op = ctx.design['cockpit']['opening_inner_edge']
    x0 = float(op['front_X'])
    fh, cr, sh = float(op['front_straight_half_Y']), float(op['front_corner_plan_r']), float(op['side_half_Y'])
    rim_x, rim_z = op['rim_Z']['X'], op['rim_Z']['Z']
    depth = float(ctx.design['cockpit']['liner_depth'])

    def w_in(x):
        cx = x0 + cr
        return np.where(x >= cx, sh, fh + np.sqrt(np.maximum(cr * cr - (cx - x) ** 2, 0.0)))

    halo = merge([ctx.scene.mesh('halo'), ctx.scene.mesh('halo_pillar')], 'halo_nodes')
    HV = None if halo is None else halo.V[::2]

    def exempt(X, Y, Z):
        X, Y, Z = np.asarray(X, float), np.asarray(Y, float), np.asarray(Z, float)
        inside = (X >= x0 - 1.0) & (X <= xc + 1.0) & (np.abs(Y) <= w_in(X) + 25.0) & \
            (Z >= np.interp(X, rim_x, rim_z) - depth - 5.0)
        caps = (np.abs(X - x0) <= 6.0) | (X >= xc - 6.0)
        return inside | caps | _near(np.column_stack([X, Y, Z]), HV, 50.0)

    worst_cc, worst_cv = (math.inf, None), (math.inf, None)
    spacing = 0.05

    def scan(md, axis, values, x_lo=-math.inf):
        nonlocal worst_cc, worst_cv
        for v in values:
            for lp in md.slice(axis, float(v)):
                if not lp['closed'] or len(lp['pts']) < 3:
                    continue
                P = lp['pts']
                if axis == 0:
                    X, Y, Z = np.full(len(P), float(v)), P[:, 0], P[:, 1]
                elif axis == 1:
                    X, Y, Z = P[:, 0], np.full(len(P), float(v)), P[:, 1]
                else:
                    X, Y, Z = P[:, 0], P[:, 1], np.full(len(P), float(v))
                ign = exempt(X, Y, Z) | (X < x_lo)
                if axis == 1:
                    # the side profile of the rim TOP only: a Y-plane through the rounded outer edge or the wall cuts
                    # them obliquely (the edge moves out as the tub widens), which reads as radius but is not one
                    top = np.array([Z[i] >= Z[np.abs(X - X[i]) <= 8.0].max() - 2.0 for i in range(len(P))])
                    ign |= ~top
                if ign.all():
                    continue
                for b in G.curvature_bands(P, True, 0.75, ign, r_split=150.0, min_spacing=spacing):
                    at = {'plane': 'XYZ'[axis] + f' {v:.0f}', 'at': [round(float(c), 1) for c in b['point']],
                          'turn_deg': round(b['turn_deg'], 1)}
                    if b['sign'] < 0 and b['radius'] < worst_cc[0]:
                        worst_cc = (b['radius'], at)
                    if b['sign'] > 0:
                        # a band reaches below Z 200 when its mid-point is within ~its radius of it (the bands keep the
                        # mid-point, not their vertices): the tub's bottom corners, R45, start at Z 198
                        zb = b['point'][1] if axis in (0, 1) else float(v)
                        if zb < 200.0 + min(b['radius'], 60.0) and b['radius'] < worst_cv[0]:
                            worst_cv = (b['radius'], at)

    for md in (nose, tub):
        lo, hi = md.V.min(0), md.V.max(0)
        xs = [x for x in np.arange(max(lo[0], x_mid0) + 2.0, hi[0] - 1.0, 20.0)]
        scan(md, 0, xs, x_lo=x_mid0)
        # Z-planes only through the steep walls (below the shoulders): a Z-plane grazing the 6-8 deg deck / rim top
        # cuts contour lines whose plan curvature is the surface's divided by the slope (Meusnier), not a surface radius
        scan(md, 2, np.arange(lo[2] + 5.0, min(hi[2], 561.0), 10.0), x_lo=x_mid0)
    ys = [s * y for y in (230.0, 250.0, 270.0) for s in (1, -1)]
    scan(tub, 1, ys)
    # the junction: plan outline turn across the opening front
    turns, steps = [], []
    for z in np.arange(300.0, 551.0, 50.0):
        def half_w(md, x):
            """Largest |Y| where the X-plane section's outline crosses height z (interpolated along the loop)."""
            best = None
            for lp in md.slice(0, x):
                if not lp['closed']:
                    continue
                L = lp['pts']
                a, c = L, np.roll(L, -1, axis=0)
                hit = (a[:, 1] - z) * (c[:, 1] - z) <= 0
                for p, q in zip(a[hit], c[hit]):
                    if p[1] == q[1]:
                        continue
                    y = abs(p[0] + (z - p[1]) / (q[1] - p[1]) * (q[0] - p[0]))
                    best = y if best is None else max(best, y)
            return best
        a, b_, c, d = half_w(nose, x0 - 4.0), half_w(nose, x0 - 1.0), half_w(tub, x0 + 1.0), half_w(tub, x0 + 4.0)
        if None in (a, b_, c, d):
            continue
        s_n, s_t = (b_ - a) / 3.0, (d - c) / 3.0
        turns.append((round(math.degrees(math.atan(s_t) - math.atan(s_n)), 2), float(z)))
        # a step (the outlines 2 mm apart differ by more than their slope explains) is a concave + convex pair of R ~ 0
        steps.append((round(abs((c - b_) - 0.5 * (s_n + s_t) * 2.0), 2), float(z)))
    junction = max(turns, default=(0.0, None))
    step = max(steps, default=(0.0, None))
    # the two slopes are 5 mm apart: a concave turn t over that baseline is a plan radius of about 5 / t (a kink of
    # t degrees reads as 5 mm / t, so anything over ~6 deg fails; a smooth flare reads its true radius)
    r_junction = math.inf if junction[0] <= 0 else 5.0 / math.radians(junction[0])
    ok = worst_cc[0] >= 50 * 0.97 and worst_cv[0] >= 25 * 0.97 and r_junction >= 50 * 0.97 and step[0] <= 1.0
    ctx.add('REG.CHASSIS.MID_RADII', GRP, 'Mid Chassis (chassis aft of XC-875 + cockpit tub): concave R >= 50 (halo 50 mm / '
            'aperture 25 mm exempt), convex R >= 25 below Z 200 (C3.7.3 c, d)', ctx.ok(ok),
            {'concave_min': None if math.isinf(worst_cc[0]) else round(worst_cc[0], 1), 'concave_at': worst_cc[1],
             'convex_below_Z200_min': None if math.isinf(worst_cv[0]) else round(worst_cv[0], 1), 'convex_at': worst_cv[1],
             'junction_plan_turn_deg': junction[0], 'junction_plan_R': None if math.isinf(r_junction) else round(r_junction, 1),
             'junction_at_Z': junction[1], 'junction_step_mm': step[0], 'junction_step_at_Z': step[1]},
            {'concave': 50, 'convex_below_Z200': 25, 'junction_plan_R': 50, 'junction_step_mm': 1.0},
            detail='X-planes every 20 mm, Z-planes every 10 mm to Z 560, Y-planes |Y| 230-270 (rim top edge); per closed shell; '
                   'band radius = chord / turning, 3% slack; junction turn > 0 = concave (the tub flares out of the nose)',
            clauses=['C3.7.3.cd'])
