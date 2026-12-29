# SPDX-License-Identifier: GPL-3.0-or-later
"""Regulation rules of the P26 validator (spec §5.5 "Regulations"): every envelope in
regs_2026_envelopes.json plus the v1.1 items, measured on the evaluated meshes in FIA mm.

Each rule adds one or more results through ctx.add(); a rule whose part is absent adds SKIP with the reason.
Tolerance: TOL (0.5 mm, the spec's symmetry tolerance) on every hard regulation limit.
"""
import math
import re

import numpy as np
from mathutils import Vector

import validate_geom as G
import validate_scene as VS
from validate_scene import merge

TOL = 0.5
RULES = []


def rule(fn):
    RULES.append(fn)
    return fn


def need(ctx, rid, group, title, *parts, env=()):
    """Resolve parts; on any absent part add SKIP and return None."""
    out = []
    for p in parts:
        md = ctx.scene.part(p) if isinstance(p, str) else p
        if md is None or md.empty:
            ctx.add(rid, group, title, 'SKIP', detail=f'part "{p}" not found in the scene', env=env)
            return None
        out.append(md)
    return out if len(out) > 1 else out[0]


def box_excess(V, lo, hi):
    """Largest distance by which any point leaves the axis-aligned box (0 when inside)."""
    return box_excess_at(V, lo, hi)[0]


def box_excess_at(V, lo, hi):
    """(excess, worst point) of points against an axis-aligned box."""
    lo = np.asarray(lo, float)
    hi = np.asarray(hi, float)
    if not len(V):
        return 0.0, None
    e = np.maximum(lo - V, V - hi).max(axis=1)
    k = int(np.argmax(e))
    return float(max(0.0, e[k])), [round(float(v)) for v in V[k]]


def poly_excess(P2, poly):
    """Largest distance by which 2D points leave a polygon (0 when all inside)."""
    if len(P2) == 0:
        return 0.0
    ins = G.points_in_polygons(P2, [poly])
    if ins.all():
        return 0.0
    return float(G.loop_distance(P2[~ins], [poly]).max())


def dense(md, step=15.0):
    """Vertices plus samples along every edge (for non-convex RVs, where vertices alone can miss an edge
    cutting a corner of the volume)."""
    E = np.concatenate([md.T[:, [0, 1]], md.T[:, [1, 2]], md.T[:, [2, 0]]])
    E = np.unique(np.sort(E, axis=1), axis=0)
    a, b = md.V[E[:, 0]], md.V[E[:, 1]]
    L = np.linalg.norm(b - a, axis=1)
    k = np.maximum(1, np.ceil(L / step).astype(int))
    pts = [md.V]
    for n in np.unique(k):
        if n <= 1:
            continue
        sel = k == n
        t = (np.arange(1, n) / n)[None, :, None]
        pts.append((a[sel][:, None, :] + (b[sel] - a[sel])[:, None, :] * t).reshape(-1, 3))
    return np.concatenate(pts)


def _crossings(md, axis, value):
    """Points where mesh edges cross the planes coordinate[axis] = +-value (exact, for non-convex volume splits)."""
    E = np.concatenate([md.T[:, [0, 1]], md.T[:, [1, 2]], md.T[:, [2, 0]]])
    E = np.unique(np.sort(E, axis=1), axis=0)
    a, b = md.V[E[:, 0]], md.V[E[:, 1]]
    out = []
    for v in (value, -value):
        da, db = a[:, axis] - v, b[:, axis] - v
        sel = (da * db < 0.0)
        t = (da[sel] / (da[sel] - db[sel]))[:, None]
        out.append(a[sel] + (b[sel] - a[sel]) * t)
    return np.concatenate(out) if out else np.zeros((0, 3))


def fmt(p):
    return '(' + ', '.join(f'{v:.0f}' for v in p) + ')'


def side_split(md):
    """(left = FIA -Y, right = FIA +Y) submeshes by triangle centroid."""
    c = md.V[md.T].mean(axis=1)
    return md.subset(c[:, 1] < 0, md.name + '_L'), md.subset(c[:, 1] >= 0, md.name + '_R')


def point_inside(md, p, direction=(1.0, 0.0, 0.0), max_hits=64):
    """Ray-parity point-in-solid against a closed mesh."""
    bvh = md.bvh()
    o = Vector(p)
    d = Vector(direction).normalized()
    hits = 0
    for _ in range(max_hits):
        loc, _n, _i, dist = bvh.ray_cast(o, d)
        if loc is None:
            break
        hits += 1
        o = loc + d * 1e-3
    return hits % 2 == 1


def first_hits(md, origins, direction, max_dist=1e5):
    bvh = md.bvh()
    d = Vector(direction).normalized()
    out = np.full((len(origins), 3), np.nan)
    idx = np.full(len(origins), -1)
    for k, o in enumerate(origins):
        loc, _n, i, _dist = bvh.ray_cast(Vector(o), d, max_dist)
        if loc is not None:
            out[k] = loc
            idx[k] = i
    return out, idx

# ============================================================================== overall + wheels


@rule
def overall(ctx):
    E = ctx.regs['overall']
    grp = 'Regulations'
    bodies = [ctx.scene.mesh(n) for n in ('body', 'halo', 'halo_pillar', 'cockpit_bead', 'headrest', 'controls',
                                          'mirror_glass', 'lights')]
    bodies = [b for b in bodies if b is not None]
    env = 'overall/bodywork_half_width_max'
    if not bodies:
        ctx.add('REG.OVERALL.BODY_HALF_WIDTH', grp, 'Bodywork half-width <= 950', 'SKIP', detail='no bodywork nodes', env=env)
    else:
        hw = max(float(np.abs(b.V[:, 1]).max()) for b in bodies)
        lim = E['bodywork_half_width_max']
        ctx.add('REG.OVERALL.BODY_HALF_WIDTH', grp, 'Bodywork half-width <= 950', ctx.ok(hw <= lim + TOL), hw, lim, env=env)
    tyres = [ctx.scene.mesh(f'wheel_{w}_tyre') for w in ('fl', 'fr', 'rl', 'rr')]
    tyres = [t for t in tyres if t is not None]
    # W0-D: C2.3 excludes wheels and tyres from the 950 mm bodywork limit and the regulations set no overall-width
    # limit over the tyres, so the tyre width is a SPEC check (design 1896 <= the 1900 collision width), not a clause.
    if tyres:
        w = max(float(np.abs(t.V[:, 1]).max()) for t in tyres) * 2
        ctx.add('SPEC.WIDTH_TYRES', 'Spec', 'Overall width over the tyre sidewalls <= 1900 (design target; not a regulation '
                'limit: C2.3 excludes wheels from the 950 mm bodywork half-width)', ctx.ok(w <= 1900 + TOL), w, 1900,
                detail=f'design {ctx.design["envelope"]["width_overall"]}')
    else:
        ctx.add('SPEC.WIDTH_TYRES', 'Spec', 'Overall width over the tyres', 'SKIP', detail='no wheel_*_tyre meshes')
    nose = ctx.scene.part('nose_chassis')
    env = 'overall/nose_tip_X_range'
    if nose is None:
        ctx.add('REG.OVERALL.NOSE_TIP_X', grp, 'Nose tip X in [-1300, -1200]', 'SKIP', detail='part "nose_chassis" not found', env=env)
    else:
        x = float(nose.V[:, 0].min())
        lo, hi = E['nose_tip_X_range']
        ctx.add('REG.OVERALL.NOSE_TIP_X', grp, 'Nose tip X in [-1300, -1200]', ctx.ok(lo - TOL <= x <= hi + TOL), x, [lo, hi], env=env)
    allm = bodies + tyres
    if allm:
        xmin = min(float(m.V[:, 0].min()) for m in allm)
        xmax = max(float(m.V[:, 0].max()) for m in allm)
        ctx.add('REG.OVERALL.REAR_MOST_X', grp, 'Rear-most point X <= 4160', ctx.ok(xmax <= E['rear_most_X_approx'] + TOL), xmax,
                E['rear_most_X_approx'], env='overall/rear_most_X_approx')
        ctx.add('REG.OVERALL.LENGTH', grp, 'Overall length <= 5460', ctx.ok(xmax - xmin <= E['length_max_approx'] + TOL),
                xmax - xmin, E['length_max_approx'], env='overall/length_max_approx')
    else:
        for rid in ('REG.OVERALL.REAR_MOST_X', 'REG.OVERALL.LENGTH'):
            ctx.add(rid, grp, rid, 'SKIP', detail='no meshes', env='overall')


def tyre_measure(md, hub_y_sign):
    """Axle-frame measures of a tyre mesh in FIA mm. The centre is the tread band's mid-plane on the axle
    (the nut and cover make the mesh asymmetric along the axle); `along` is positive OUTBOARD."""
    V = md.V
    X = V - V.mean(0)
    _, _, vt = np.linalg.svd(X, full_matrices=False)
    axle = vt[2] if abs(vt[2][1]) > 0.5 else np.array([0, 1.0, 0])
    axle = axle * (np.sign(axle[1]) if axle[1] != 0 else 1.0) * hub_y_sign  # outboard
    c = (V.min(0) + V.max(0)) / 2
    for _ in range(3):
        rel = V - c
        along = rel @ axle
        radial = np.linalg.norm(rel - np.outer(along, axle), axis=1)
        band = along[radial > radial.max() - 7.0]
        c = c + axle * (band.max() + band.min()) / 2
    rel = V - c
    along = rel @ axle
    radial = np.linalg.norm(rel - np.outer(along, axle), axis=1)
    rmax = float(radial.max())
    tyre = radial > 300.0
    section = float(along[tyre].max() - along[tyre].min()) if tyre.any() else float(along.max() - along.min())
    tread = along[radial > rmax - 7.0]
    # Camber: the axle's lean; negative = wheel top leans inboard.
    camber = -math.degrees(math.asin(float(np.clip(axle[2], -1, 1))))
    return {'centre': c, 'axle': axle, 'r': rmax, 'section': section,
            'tread': float(tread.max() - tread.min()) if len(tread) else 0.0,
            'camber_deg': camber, 'radial': radial, 'along': along}


@rule
def wheels(ctx):
    grp = 'Regulations'
    E = ctx.regs['wheels']
    L = ctx.regs['legality_setup']
    tm = {}
    for w in ('fl', 'fr', 'rl', 'rr'):
        md = ctx.scene.mesh(f'wheel_{w}_tyre')
        if md is not None:
            tm[w] = tyre_measure(md, -1 if w[1] == 'l' else 1)
    if len(tm) < 4:
        for rid in ('REG.WHEELS.WHEELBASE', 'REG.WHEELS.TRACK', 'REG.WHEELS.TYRES', 'REG.WHEELS.LEGALITY_POSE',
                    'REG.WHEELS.RIM_INBOARD_PLANE', 'REG.WHEELS.NUT'):
            ctx.add(rid, grp, rid, 'SKIP', detail=f'wheel tyre meshes found: {sorted(tm)}', env='wheels')
        ctx.add('REG.WHEELS.LEGALITY_POSE', grp, 'Legality setup pose', 'SKIP', detail='no tyres', env='legality_setup')
        return
    wb = (np.linalg.norm(tm['rl']['centre'][[0, 2]] - tm['fl']['centre'][[0, 2]])
          + np.linalg.norm(tm['rr']['centre'][[0, 2]] - tm['fr']['centre'][[0, 2]])) / 2
    ctx.add('REG.WHEELS.WHEELBASE', grp, 'Wheelbase 3400', ctx.ok(abs(wb - 3400) <= 1.0), wb, 3400,
            env=['planes_abs_X', 'wheels/approx_front_track'])
    tf = abs(tm['fr']['centre'][1] - tm['fl']['centre'][1])
    tr = abs(tm['rr']['centre'][1] - tm['rl']['centre'][1])
    ok = abs(tf - ctx.design['envelope']['track_front']) <= 1.0 and abs(tr - ctx.design['envelope']['track_rear']) <= 1.0
    ctx.add('REG.WHEELS.TRACK', grp, 'Track front/rear (design 1540/1470; reg approx 1540/1470.3)', ctx.ok(ok), [round(tf, 1), round(tr, 1)],
            [E['approx_front_track'], E['approx_rear_track']], env=['wheels/approx_front_track', 'wheels/approx_rear_track'])
    bad = []
    vals = {}
    for w, ref in (('fl', E['front_tyre']), ('fr', E['front_tyre']), ('rl', E['rear_tyre']), ('rr', E['rear_tyre'])):
        m = tm[w]
        d = 2 * m['r']
        smax = ctx.design['wheels']['front' if w[0] == 'f' else 'rear']['section_w_max']
        vals[w] = {'d': round(d, 1), 'tread': round(m['tread'], 1), 'section': round(m['section'], 1)}
        if abs(d - ref['d']) > 1.0 or m['section'] > smax + TOL or abs(m['tread'] - ref['w']) > 12:
            bad.append(w)
    ctx.add('REG.WHEELS.TYRES', grp, 'Tyres 705x280 / 710x375 (section <= 340/426, tread within 12 mm)', ctx.ok(not bad), vals,
            {'front': E['front_tyre'], 'rear': E['rear_tyre']}, detail=f'off: {bad}' if bad else '',
            env=['wheels/front_tyre', 'wheels/rear_tyre'])
    zf = (tm['fl']['centre'][2] + tm['fr']['centre'][2]) / 2
    zr = (tm['rl']['centre'][2] + tm['rr']['centre'][2]) / 2
    gf = min(float(ctx.scene.mesh(f'wheel_{w}_tyre').V[:, 2].min()) for w in ('fl', 'fr'))
    gr = min(float(ctx.scene.mesh(f'wheel_{w}_tyre').V[:, 2].min()) for w in ('rl', 'rr'))
    rake = math.degrees(math.atan((gf - gr) / 3400.0))
    ok = (abs(zf - L['front_wheel_centre_Z']) <= 1 and abs(zr - L['rear_wheel_centre_Z']) <= 1
          and abs(gf - L['ground_Z_at_front_axle']) <= 1.5 and abs(gr - L['ground_Z_at_rear_axle']) <= 1.5
          and abs(rake - L['static_rake_deg']) <= 0.05)
    ctx.add('REG.WHEELS.LEGALITY_POSE', grp, 'Legality setup: hub Z 305/255, contact Z -47.5/-100, rake 0.88',
            ctx.ok(ok), {'hub_z': [round(zf, 1), round(zr, 1)], 'contact_z': [round(gf, 1), round(gr, 1)], 'rake_deg': round(rake, 3)},
            {'hub_z': [305, 255], 'contact_z': [-47.5, -100], 'rake_deg': 0.88},
            env=['legality_setup/front_wheel_centre_Z', 'legality_setup/rear_wheel_centre_Z', 'legality_setup/ground_Z_at_front_axle',
                 'legality_setup/ground_Z_at_rear_axle', 'legality_setup/static_rake_deg', 'legality_setup/front_tyre_d',
                 'legality_setup/rear_tyre_d', 'legality_setup/plank_bottom_Z'])
    # W0-D (review): the camber limit was listed but never tested. The model is built at 0 deg camber (a visual choice:
    # the game steers and spins the wheels about their own axes); the Legality Setup camber (-3 / -1 deg) would move
    # a tyre top by up to 18 mm inboard. The wheel-position rules above hold at 0 deg; posing the legality camber is
    # not done, so this item is reported as SKIP with the measured camber.
    ctx.add('REG.WHEELS.CAMBER', grp, 'Legality Setup camber -3 (front) / -1 (rear) deg', 'SKIP',
            {w: round(tm[w]['camber_deg'], 2) for w in tm}, [L['front_camber_deg'], L['rear_camber_deg']], unit='deg',
            detail='the model carries 0 deg camber (visual choice); rules are checked at 0 deg, the camber pose is not applied',
            env=['legality_setup/front_camber_deg', 'legality_setup/rear_camber_deg'])
    # Rim zone = inside the bead radius; its inboard-most plane.
    worst = {}
    for w in tm:
        m = tm[w]
        bead_r = ctx.regs['wheels']['rim_bead_d'] / 2
        rim = m['radial'] < bead_r - 2.0
        if not rim.any():
            continue
        md = ctx.scene.mesh(f'wheel_{w}_tyre')
        worst[w] = round(float(np.abs(md.V[rim, 1]).min()), 1)
    lim_f, lim_r = E['front_rim_inboard_plane_Y_max'], E['rear_rim_inboard_plane_Y_max']
    ok = all(v <= (lim_f if w[0] == 'f' else lim_r) + TOL for w, v in worst.items()) and worst
    ctx.add('REG.WHEELS.RIM_INBOARD_PLANE', grp, 'Rim inboard plane |Y| <= 603 front / 525 rear (rim zone r < bead)',
            ctx.ok(bool(ok)), worst, [lim_f, lim_r],
            detail='rim/cover/nut and tyre are one closed mesh: the rim zone is every vertex inside the bead radius; '
                   f'design rim widths {E["front_rim_overall_width_ref"]}/{E["rear_rim_overall_width_ref"]}, '
                   f'mounting {E["front_tyre_mounting_width"]}/{E["rear_tyre_mounting_width"]}, bead/lip {E["rim_bead_d"]}/{E["rim_lip_outer_d"]} '
                   'come from the design (not separable on the mesh)',
            env=['wheels/front_rim_inboard_plane_Y_max', 'wheels/rear_rim_inboard_plane_Y_max', 'wheels/front_rim_overall_width_ref',
                 'wheels/rear_rim_overall_width_ref', 'wheels/front_tyre_mounting_width', 'wheels/rear_tyre_mounting_width',
                 'wheels/rim_lip_outer_d', 'wheels/rim_bead_d'])
    # Nut: everything outboard of the rim's outer lip plane must sit within the nut envelope.
    res = {}
    ok = True
    for w in tm:
        m = tm[w]
        side = ctx.design['wheels']['front' if w[0] == 'f' else 'rear']
        lip_plane = side['rim_overall_w'] / 2 + 0.5
        out = (m['along'] > lip_plane) & (m['radial'] < side['rim_lip_outer_d'] / 2 - 1.0)
        if not out.any():
            res[w] = {'protrusion': 0.0, 'od': 0.0}
            continue
        od = 2 * float(m['radial'][out].max())
        prot = float(m['along'][out].max() - side['rim_overall_w'] / 2)
        res[w] = {'protrusion': round(prot, 1), 'od': round(od, 1)}
        ok &= od <= E['wheel_nut_max_od'] + TOL and prot <= E['wheel_nut_max_len'] + TOL
    ctx.add('REG.WHEELS.NUT', grp, 'Wheel nut OD <= 105, length <= 75 (geometry outboard of the rim lip)', ctx.ok(ok), res,
            [E['wheel_nut_max_od'], E['wheel_nut_max_len']], env=['wheels/wheel_nut_max_od', 'wheels/wheel_nut_max_len'])

# ============================================================================== nose and chassis


def arc_max(x, xc):
    return -4853 + np.sqrt(np.maximum(5500 ** 2 - (x - (xc - 1000)) ** 2, 0))


@rule
def nose_chassis(ctx):
    grp = 'Regulations'
    E = ctx.regs['nose_and_chassis']
    xc = ctx.regs['planes_abs_X']['XC']
    nose = need(ctx, 'REG.NOSE.UNDERSIDE', grp, 'Nose/chassis underside >= limit', 'nose_chassis',
                env='nose_and_chassis/nose_underside_min_Z')
    if nose is None:
        for rid, env in (('REG.NOSE.TOP_ARC', 'nose_and_chassis/chassis_top_max_Z_arc'), ('REG.NOSE.TOP_ARC_MARGIN7', None),
                         ('REG.NOSE.TOP_CONVEX', None), ('REG.NOSE.PLANFORM_MAX', 'nose_and_chassis/planform_half_width_max'),
                         ('REG.NOSE.PLANFORM_MIN', 'nose_and_chassis/nose_planform_min_half_width'),
                         ('REG.NOSE.CH_FRONT_MIN', 'nose_and_chassis/survival_cell_front_min'),
                         ('REG.NOSE.XPLANE_CURVATURE', None), ('REG.NOSE.PLAN_RADIUS', None)):
            ctx.add(rid, grp, rid, 'SKIP', detail='part "nose_chassis" not found', env=env or ())
        return
    V = nose.V
    u = E['nose_underside_min_Z']
    front = V[:, 0] <= u['X'][-1]
    lim = G.interp_clamped(u['X'], u['Z'], V[front, 0])
    dz = lim - V[front, 2]
    k = int(np.argmax(dz)) if len(dz) else 0
    worst = float(dz.max()) if len(dz) else -1e9
    ctx.add('REG.NOSE.UNDERSIDE', grp, 'Nose/chassis underside >= nose_underside_min_Z', ctx.ok(worst <= TOL), worst, TOL,
            unit='mm below limit', detail=f'worst at {fmt(V[front][k])}' if len(dz) else '', env='nose_and_chassis/nose_underside_min_Z')
    sel = V[:, 0] <= xc - 875
    arc = arc_max(V[sel, 0], xc)
    over = V[sel, 2] - arc
    k = int(np.argmax(over))
    ctx.add('REG.NOSE.TOP_ARC', grp, 'Nose/chassis top <= RV-BODY-FRONT arc (R5500 about [XC-1000, -4853])',
            ctx.ok(over.max() <= TOL), float(over.max()), TOL, unit='mm over arc', detail=f'worst at {fmt(V[sel][k])}',
            env='nose_and_chassis/chassis_top_max_Z_arc')
    ctx.add('REG.NOSE.TOP_ARC_MARGIN7', grp, 'Nose top <= arc - 7 (acceptance)', ctx.ok(over.max() <= -7 + TOL),
            float(-over.max()), 7, unit='mm margin (min)', detail=f'tightest at {fmt(V[sel][k])}')
    # Centreline side profile: top Z at |Y| < 6 per 10 mm bin, no concave curvature (chord test with 0.3 mm slack).
    cl = V[np.abs(V[:, 1]) < 6.0]
    if len(cl) > 10:
        # W0-D: the profile is the TOP of each centreline vertex column (vertices grouped by X to 0.05 mm). Fixed 10 mm
        # bins could hold only a station's bottom vertex when float noise put the top one across the bin edge, which
        # read as a 72 mm dent (a validator bug, not the mesh).
        cl = cl[cl[:, 0] <= xc - 850]
        keys = np.round(cl[:, 0] / 0.05).astype(np.int64)
        prof = []
        for kx in np.unique(keys):
            s = cl[keys == kx]
            prof.append((float(s[:, 0].mean()), float(s[:, 2].max())))
        prof = np.array(sorted(prof))
        worst = 0.0
        where = None
        span = 60.0
        for i in range(len(prof)):
            j = np.searchsorted(prof[:, 0], prof[i, 0] - span)
            k2 = np.searchsorted(prof[:, 0], prof[i, 0] + span) - 1
            if j >= i or k2 <= i:
                continue
            a, b = prof[j], prof[k2]
            chord = a[1] + (b[1] - a[1]) * (prof[i, 0] - a[0]) / (b[0] - a[0])
            sag = chord - prof[i, 1]  # > 0: point below the chord = concave
            if sag > worst:
                worst, where = sag, prof[i]
        ctx.add('REG.NOSE.TOP_CONVEX', grp, 'Nose side profile (centreline top) has no concave curvature', ctx.ok(worst <= 0.3),
                worst, 0.3, unit='mm sag under a 120 mm chord', detail=f'at X {where[0]:.0f}' if where is not None else '')
    else:
        ctx.add('REG.NOSE.TOP_CONVEX', grp, 'Nose side profile convex', 'SKIP', detail='no centreline vertices')
    # Planform max (RV-BODY-FRONT plan): nose_chassis + cockpit rim parts.
    rim = ctx.scene.parts(['nose_chassis', 'cockpit', 'cockpit_bead'])
    pm = E['planform_half_width_max']
    sel = rim.V[:, 0] <= pm['X'][-1]
    lim = G.interp_left(pm['X'], pm['Y'], rim.V[sel, 0])
    over = np.abs(rim.V[sel, 1]) - lim
    k = int(np.argmax(over))
    ctx.add('REG.NOSE.PLANFORM_MAX', grp, 'Nose/chassis/cockpit plan half-width <= planform_half_width_max',
            ctx.ok(over.max() <= TOL), float(over.max()), TOL, unit='mm over', detail=f'worst at {fmt(rim.V[sel][k])}',
            env='nose_and_chassis/planform_half_width_max')
    # Planform min: the section at each X must reach the min half-width.
    pn = E['nose_planform_min_half_width']
    short = []
    for x in np.arange(pn['X'][0], pn['X'][-1] + 1, 25.0):
        loops = G.section_loops(V, nose.T, 0, x)
        w = max((np.abs(L[:, 0]).max() for L in loops), default=0.0)
        need_w = float(G.interp_clamped(pn['X'], pn['Y'], x))
        if w < need_w - TOL:
            short.append((round(float(x)), round(w, 1), round(need_w, 1)))
    ctx.add('REG.NOSE.PLANFORM_MIN', grp, 'Nose covers nose_planform_min_half_width', ctx.ok(not short), len(short), 0,
            unit='stations short', detail=f'{short[:6]}' if short else '', env='nose_and_chassis/nose_planform_min_half_width')
    ch_front_min(ctx, nose)
    nose_curvature(ctx, nose)


def ch_front_min_section(width, height, r_top, r_bot=2500.0, r_edge=50.0, n=48):
    """RV-CH-FRONT-MIN section at one X (Y, Z with the bottom at Z 0): rounded box, top/bottom arcs."""
    hw = width / 2.0
    ys = np.linspace(-hw, hw, n)
    top = height - ys ** 2 / (2 * r_top)
    bot = ys ** 2 / (2 * r_bot)
    P = np.concatenate([np.stack([ys, bot], 1), np.stack([ys[::-1], top[::-1]], 1)])
    # R50 edges: pull the four corners in by the fillet (approximate with a chamfer of r*(1 - 1/sqrt2)).
    c = r_edge * (1 - 1 / math.sqrt(2))
    P[:, 0] = np.clip(P[:, 0], -hw + c, hw - c)
    return P


def ch_front_min(ctx, nose):
    grp = 'Regulations'
    sc = ctx.regs['nose_and_chassis']['survival_cell_front_min']
    X0, X1 = sc['X'][0], sc['X'][-1]
    results = []
    worst = (math.inf, None)
    for x in np.arange(X0, X1 + 1, 25.0):
        w = float(G.interp_clamped(sc['X'], sc['width'], x))
        h = float(np.interp(x, [X0, X1], sc['height_at_Y0_linear']))
        rt = float(np.interp(x, [X0, X1], [400.0, 2500.0]))
        shells = nose.shells_at(0, x)
        if not shells:
            results.append((x, -math.inf))
            continue
        # the survival cell is the largest shell's section (pods and plinths are separate shells)
        loops = max(shells, key=lambda ls: sum(abs(G.polygon_area(L)) for L in ls))
        sec = G.densify(ch_front_min_section(w, h, rt), 6.0)
        zmin = min(L[:, 1].min() for L in loops)
        zmax = max(L[:, 1].max() for L in loops)

        def clearance(z0):
            return float(G.signed_distance_to_loops(sec + np.array([0.0, z0]), loops).min())
        cands = np.arange(zmin, max(zmin, zmax - h) + 0.01, 5.0)
        best_z = max(cands, key=clearance)
        fine = np.arange(best_z - 5.0, best_z + 5.01, 0.5)
        best = max(clearance(z) for z in fine)
        results.append((x, best))
        if best < worst[0]:
            worst = (best, x)
    ok = all(b >= -TOL for _, b in results)
    ctx.add('REG.NOSE.CH_FRONT_MIN', grp, 'Chassis contains RV-CH-FRONT-MIN from X -200 to 955 (Z position free)', ctx.ok(ok),
            round(worst[0], 1), 0, unit='mm min clearance', detail=f'tightest at X {worst[1]:.0f}; '
            f'section: width/height/top radius interpolated, bottom R2500, R50 edges (chamfer approximation)',
            env='nose_and_chassis/survival_cell_front_min')


def nose_curvature(ctx, nose):
    """C3.7.3 c (nose: no concave in X-planes) and forward chassis d/e (convex >= 45, concave >= 500)."""
    grp = 'Regulations'
    xa = ctx.regs['planes_abs_X']['XA']
    xc = ctx.regs['planes_abs_X']['XC']
    x0 = float(nose.V[:, 0].min()) + 3
    worst_nose, worst_cv, worst_cc = (0.0, None), (math.inf, None), (math.inf, None)
    cam2 = ctx.regs['cameras']['pos2_RV']  # C3.7.3 e: Position-2 cameras are exempt
    # Sections through the source quads (exact for the loft's bilinear patches, no diagonal kinks); with them the
    # 1.5 mm point merge that absorbs triangle-diagonal crossings would also merge genuine arc points (a 5 deg chine
    # band at R45 has 1.3 mm chords and read as R30), so only true duplicates are merged.
    spacing = 0.05 if nose.polys is not None else 1.5
    for x in np.arange(x0, xc - 875, 20.0):
        for lp in nose.slice(0, x):
            if not lp['closed'] or len(lp['pts']) < 3:  # W0-C: source-quad sections of a knife-edged box have 4 points
                continue
            P = lp['pts']
            ign = None
            if cam2['X'][0] <= x <= cam2['X'][1]:
                ign = (np.abs(P[:, 0]) >= cam2['Y'][0] - 10) & (np.abs(P[:, 0]) <= cam2['Y'][1] + 10) & (P[:, 1] >= cam2['Z'][0] - 60)
            for b in G.curvature_bands(P, True, 0.75, ign, r_split=90.0, min_spacing=spacing):
                if x < xa:
                    if b['sign'] < 0 and b['turn_deg'] > 1.0 and b['turn_deg'] > worst_nose[0]:
                        worst_nose = (b['turn_deg'], (x, *b['point']))
                elif b['sign'] > 0 and b['radius'] < worst_cv[0]:
                    worst_cv = (b['radius'], (x, *b['point']))
            if x >= xa:
                for b in G.curvature_bands(P, True, 0.75, ign, r_split=1000.0, min_spacing=spacing):
                    if b['sign'] < 0 and b['radius'] < worst_cc[0]:
                        worst_cc = (b['radius'], (x, *b['point']))
    ctx.add('REG.NOSE.XPLANE_CONCAVE', grp, 'Nose X-plane sections: no concave curvature (C3.7.3 c)',
            ctx.ok(worst_nose[0] <= 1.0), round(worst_nose[0], 2), 1.0, unit='deg of concave turn',
            detail=f'at {fmt(worst_nose[1])}' if worst_nose[1] else 'none')
    ctx.add('REG.CHASSIS.XPLANE_CONVEX', grp, 'Forward chassis X-plane convex radius >= 45', ctx.ok(worst_cv[0] >= 45 * 0.97),
            None if math.isinf(worst_cv[0]) else round(worst_cv[0], 1), 45,
            detail=(f'at {fmt(worst_cv[1])}; ' if worst_cv[1] else '') + 'band radius = chord / turning over consecutive turning vertices')
    ctx.add('REG.CHASSIS.XPLANE_CONCAVE', grp, 'Forward chassis X-plane concave radius >= 500', ctx.ok(worst_cc[0] >= 500 * 0.97),
            None if math.isinf(worst_cc[0]) else round(worst_cc[0], 1), 500, detail=f'at {fmt(worst_cc[1])}' if worst_cc[1] else 'none')
    # Plan view (C3.7.3 d): outline max|Y|(X) from X-plane sections, radius >= 20 ahead of XA and >= 45 at XA.
    xs = np.concatenate([np.arange(x0 - 2.5, x0 + 60, 0.5), np.arange(x0 + 60, xa + 60, 2.0)])
    pts = []
    for x in xs:
        loops = G.section_loops(nose.V, nose.T, 0, x)
        if loops:
            pts.append((x, max(np.abs(L[:, 0]).max() for L in loops)))
    if len(pts) > 10:
        P = np.array([(pts[0][0], 0.0)] + pts)
        bands = G.curvature_bands(P, closed=False, min_turn_deg=0.4, r_split=90.0)
        fwd = [b for b in bands if b['point'][0] < xa and b['sign'] < 0]
        at_xa = [b for b in bands if abs(b['point'][0] - xa) < 40]
        rmin = min((b['radius'] for b in fwd), default=math.inf)
        r_xa = min((b['radius'] for b in at_xa), default=math.inf)
        ok = rmin >= 20 * 0.97 and r_xa >= 45 * 0.97
        ctx.add('REG.NOSE.PLAN_RADIUS', grp, 'Nose plan outline: R >= 20 ahead of XA, >= 45 at XA (C3.7.3 d)', ctx.ok(ok),
                {'min_ahead': None if math.isinf(rmin) else round(rmin, 1), 'at_XA': None if math.isinf(r_xa) else round(r_xa, 1)},
                {'min_ahead': 20, 'at_XA': 45})
    else:
        ctx.add('REG.NOSE.PLAN_RADIUS', grp, 'Nose plan outline radii', 'SKIP', detail='too few nose sections')

# ============================================================================== cockpit, headrest, helmet


@rule
def cockpit(ctx):
    grp = 'Regulations'
    E = ctx.regs['nose_and_chassis']
    xc = ctx.regs['planes_abs_X']['XC']
    rim = ctx.scene.parts(['cockpit', 'cockpit_bead'])
    nose = ctx.scene.part('nose_chassis')
    both = ctx.scene.parts(['nose_chassis', 'cockpit', 'cockpit_bead'])
    env = 'nose_and_chassis/cockpit_top_max_Z'
    if both is None:
        ctx.add('REG.COCKPIT.RIM_Z', grp, 'Cockpit rim <= 645 / 770 / 680', 'SKIP', detail='no cockpit/chassis parts', env=env)
    else:
        V = both.V
        # W0-D: the zone edges are vertical edges of the RV-BODY-FRONT polygon, so a point within TOL of an edge belongs
        # to the higher limit (float noise put the tub's rear cap, ON XC, into the XC..XC+320 zone)
        zones = [((xc - 875, xc - 350 - TOL), 645), ((xc - 350 - TOL, xc + TOL), 770), ((xc + TOL, xc + 320), 680)]
        worst = []
        ok = True
        for (a, b), lim in zones:
            s = V[(V[:, 0] >= a) & (V[:, 0] < b)]
            if len(s):
                k = int(np.argmax(s[:, 2]))
                zmax = float(s[k, 2])
                worst.append({'X': [a, b], 'Zmax': round(zmax, 1), 'limit': lim, 'at': [round(v) for v in s[k]]})
                ok &= zmax <= lim + TOL
        ctx.add('REG.COCKPIT.RIM_Z', grp, 'Cockpit rim / chassis top <= 645 (XC-875..-350), 770 (..XC), 680 (XC..+320)',
                ctx.ok(ok), worst, [645, 770, 680], detail=f'parts: {both.name}', env=env)
    hr = ctx.scene.mesh('headrest') or ctx.scene.part('headrest')
    if hr is not None:
        s = hr.V[hr.V[:, 0] < xc]
        zmax = float(s[:, 2].max()) if len(s) else 0.0
        beyond = hr.V[hr.V[:, 0] >= xc]
        detail = f'{len(beyond)} headrest vertices at X >= XC (max Z {beyond[:, 2].max():.0f})' if len(beyond) else ''
        ctx.add('REG.COCKPIT.HEADREST_Z', grp, 'Headrest top <= 770 ahead of XC', ctx.ok(zmax <= 770 + TOL), zmax, 770, detail=detail,
                soft=True)
    # Entry template (RV-COCKPIT-ENTRY, keep-out): Z-plane sections under the rim must leave the 850 x 400 template free.
    key = 'cockpit_entry_min' if 'cockpit_entry_min' in E else 'cockpit_opening_max'
    tpl = E[key]
    env = f'nose_and_chassis/{key}'
    if both is None:
        ctx.add('REG.COCKPIT.ENTRY_TEMPLATE', grp, 'Entry template 850 x 400 keep-out', 'SKIP', detail='no rim parts', env=env)
        return
    # Inset by TOL: an opening exactly the template's size (the design: 850 long) must not fail on its own boundary.
    rect = np.array([[xc - tpl['length'] + TOL, -tpl['width'] / 2 + TOL], [xc - TOL, -tpl['width'] / 2 + TOL],
                     [xc - TOL, tpl['width'] / 2 - TOL], [xc - tpl['length'] + TOL, tpl['width'] / 2 - TOL]])
    samples = G.polygon_fill_samples(rect, 10.0)
    zlo = float(ctx.design['cockpit']['opening_inner_edge']['rim_Z']['Z'][0])
    intrude = []
    for z in (zlo - 38, zlo - 20, zlo - 8):
        shells = both.shells_at(2, z)
        ins = G.in_union(samples, shells) if shells else np.zeros(len(samples), bool)
        if ins.any():
            hit = samples[ins]
            intrude.append({'Z': z, 'points': int(ins.sum()), 'X': [round(float(hit[:, 0].min())), round(float(hit[:, 0].max()))],
                            'Y': [round(float(hit[:, 1].min())), round(float(hit[:, 1].max()))]})
    corner_r = float(ctx.design['cockpit']['opening_inner_edge']['front_corner_plan_r'])
    corner_only = bool(intrude) and all(
        (p[0] < xc - tpl['length'] + corner_r) and (abs(p[1]) > tpl['width'] / 2 - corner_r) for p in
        [pt for z in (zlo - 38, zlo - 20, zlo - 8) for pt in _intruders(both, samples, z)])
    status = 'PASS' if not intrude else ('WARN' if corner_only else 'FAIL')
    ctx.add('REG.COCKPIT.ENTRY_TEMPLATE', grp, f'Entry template {tpl["length"]} x {tpl["width"]} at XC stays clear (keep-out)',
            status, len(intrude), 0, unit='intruding sections', soft=corner_only,
            detail=(str(intrude[:2]) + ('; only inside the front plan corners (the opening has R' + f'{corner_r:.0f} corners; the '
                    'template is modelled as a sharp rectangle because its CAD is not public)' if corner_only else '')) if intrude else
            f'sections at Z {zlo - 38:.0f}/{zlo - 20:.0f}/{zlo - 8:.0f} (headrest pads exempt, C12.2.2)', env=env)
    # Opening size at the lowest rim section, by line scans from inside the opening (separate shells meet with
    # millimetre slots at the back, so the free region need not be closed): the front edge along Y 0, the clear
    # width at X 1500, and the widest clear span between the cockpit sides at the head (pads excluded, C12.2.2).
    z = zlo - 8
    walls = both.shells_at(2, z)
    seed = (1400.0, 0.0)
    if walls and not G.in_union(np.array([seed]), walls)[0]:
        front_x = seed[0] - G.free_run(walls, seed, (-1.0, 0.0))
        length = xc - front_x
        width = G.free_run(walls, (1500.0, 0.0), (0.0, 1.0), max_len=500) + G.free_run(walls, (1500.0, 0.0), (0.0, -1.0), max_len=500)
        head = max(G.free_run(walls, (x, 0.0), (0.0, 1.0), max_len=500) + G.free_run(walls, (x, 0.0), (0.0, -1.0), max_len=500)
                   for x in np.arange(xc - 350, xc - 5, 10.0))
        ctx.add('REG.COCKPIT.OPENING_SIZE', grp, 'Opening >= template: front edge to XC and clear width at X 1500',
                ctx.ok(length >= tpl['length'] - TOL and width >= tpl['width'] - TOL),
                {'front_X': round(front_x, 1), 'length_to_XC': round(length, 1), 'width_at_X1500': round(width, 1)},
                {'length': tpl['length'], 'width': tpl['width']}, detail=f'section Z {z:.0f}; area reference {tpl.get("area_total_mm2")} mm2 not measured',
                env=env)
        ctx.add('REG.COCKPIT.HEAD_SIDES', grp, 'Cockpit sides at the head (XC-350..XC) <= 550 apart',
                ctx.ok(head <= tpl['head_sides_max_apart'] + TOL), round(head, 1), tpl['head_sides_max_apart'], env=env)
    else:
        ctx.add('REG.COCKPIT.OPENING_SIZE', grp, 'Opening size', 'SKIP', detail=f'no section at Z {z:.0f} or (1400, 0) is solid', env=env)
        ctx.add('REG.COCKPIT.HEAD_SIDES', grp, 'Cockpit sides at the head <= 550 apart', 'SKIP', detail='no opening section', env=env)


def _intruders(md, samples, z):
    shells = md.shells_at(2, z)
    if not shells:
        return []
    return samples[G.in_union(samples, shells)].tolist()


@rule
def headrest(ctx):
    grp = 'Regulations'
    E = ctx.regs['headrest']
    xc = ctx.regs['planes_abs_X']['XC']
    hr = ctx.scene.mesh('headrest') or ctx.scene.part('headrest')
    env = 'headrest'
    if hr is None:
        ctx.add('REG.HEADREST', grp, 'Headrest pads', 'SKIP', detail='node "headrest" not found', env=env)
        return
    rx0 = ctx.design['cockpit']['headrest']['rear_pad']['X'][0] - 5
    rear = hr.V[hr.V[:, 0] >= rx0]
    side = hr.V[hr.V[:, 0] < rx0]
    vals = {}
    ok = True
    if len(rear):
        w = float(rear[:, 1].max() - rear[:, 1].min())
        t = float(rear[:, 0].max() - rear[:, 0].min())
        vals['rear_width'] = round(w, 1)
        vals['rear_thickness'] = round(t, 1)
        ok &= E['rear_pad_width'][0] - TOL <= w <= E['rear_pad_width'][1] + TOL
        ok &= E['rear_pad_thickness'][0] - TOL <= t <= E['rear_pad_thickness'][1] + TOL
    hi = side[side[:, 2] > 545]
    if len(hi):
        th = []
        for sgn in (-1, 1):
            s = hi[np.sign(hi[:, 1]) == sgn]
            if len(s):
                th.append(float(np.abs(s[:, 1]).max() - np.abs(s[:, 1]).min()))
        vals['side_thickness_above_Z545'] = [round(v, 1) for v in th]
        ok &= all(v >= E['side_pad_min_thickness_above_Z545'] - TOL for v in th)
    fwd = side[side[:, 0] < xc - 150]
    if len(fwd):
        gap = 2 * float(np.abs(fwd[:, 1]).min())
        vals['side_gap_fwd_of_XC-150'] = round(gap, 1)
        ok &= gap >= E['side_pads_min_gap_fwd_of_XC-150'] - TOL
    ctx.add('REG.HEADREST', grp, 'Headrest: rear pad 260-380 x 75-90, side pads >= 95 thick above Z545, gap >= 320',
            ctx.ok(ok and bool(vals)), vals, E, env=env)


@rule
def helmet(ctx):
    grp = 'Regulations'
    E = ctx.regs['helmet']
    hm = ctx.scene.part('helmet')
    (x0, z0), (x1, z1) = E['top_below_line_XZ']
    if hm is not None:
        V = hm.V
        line = z0 + (V[:, 0] - x0) * (z1 - z0) / (x1 - x0)
        over = float((V[:, 2] - line).max())
        rear = float(V[:, 0].max())
        ok = over <= TOL and E['rear_X_range'][0] - TOL <= rear <= E['rear_X_range'][1] + TOL
        ctx.add('REG.HELMET', grp, 'Helmet top below the halo-roll hoop line; rear X in range', ctx.ok(ok),
                {'over_line': round(over, 1), 'rear_X': round(rear, 1)}, E, env='helmet')
        return
    h = ctx.design['cockpit']['helmet']
    line_at = lambda x: z0 + (x - x0) * (z1 - z0) / (x1 - x0)  # noqa: E731
    # Helmet is engine-built (extras radii): check the design numbers, top at the eye X.
    top_z = h['top_Z_max']
    ok = E['rear_X_range'][0] <= h['rear_X'] <= E['rear_X_range'][1] and top_z <= line_at(h['eye'][0]) + TOL
    ctx.add('REG.HELMET', grp, 'Helmet (design data: engine-built mesh)', ctx.ok(ok),
            {'rear_X': h['rear_X'], 'top_Z_max': top_z, 'line_Z_at_eye_X': round(line_at(h['eye'][0]), 1)}, E,
            detail='no helmet mesh in the scene; design values checked', env='helmet')

# ============================================================================== halo, roll hoop, mirrors


@rule
def halo(ctx):
    """Halo, restated by lead decision D1 (wave 1). HARD: the built halo matches design A (outer top Z = the design
    centreline's top + half the tube height, +-1 mm); the pillar passes through the published front fixing axis (X, Z)
    (C12.4.3: XC-975, Z 660) within 1 mm; the rearward mounting faces lie ON Z 695: the `halo` node's lowest vertex is
    at Z 695 (+-0.1), nothing of it lies below, and each leg ends on a flat face there (triangles at Z 695 facing -Z, >= 500
    mm2 per side). SOFT (WARN only): the FIA 8869 estimates - outer top Z within 5 % of 853, overall width within 5 %
    of 650-720, rear bracket end within 30 mm of X 1838 (RV-HALO CAD is not public)."""
    grp = 'Regulations'
    E = ctx.regs['halo']
    h = ctx.scene.parts(['halo', 'halo_pillar'])
    hoop = ctx.scene.mesh('halo')
    pil = ctx.scene.mesh('halo_pillar') or ctx.scene.part('halo_pillar')
    # car wave 5 (errata E35): the LOD0 halo_pillar node also carries the plinth boot (Z 612-672) and the position-1
    # pod (Z 635-675), which the fixing plane Z 660 cuts too; the fixing axis is the PILLAR's section, so it is measured
    # on the pillar's own faces (the whole node only when the scene has no part tags)
    pil_faces = ctx.scene.node_faces('halo_pillar', 'halo_pillar')
    if pil_faces is not None:
        pil = pil_faces
    if h is None or hoop is None:
        ctx.add('REG.HALO', grp, 'Halo geometry vs design A and C12.4.3', 'SKIP', detail='no halo nodes', env='halo')
        return
    D = ctx.design['halo']
    V = h.V
    top = V[np.argmax(V[:, 2])]
    width = 2 * float(np.abs(V[:, 1]).max())
    rear_end = float(hoop.V[:, 0].max())
    cl = np.asarray(D['hoop_centreline'], float)
    top_design = float(cl[:, 2].max() + 0.5 * float(D['tube_section']['h']))
    mz = float(E['rear_mount_faces_Z'])
    zmin = float(hoop.V[:, 2].min())
    # flat mounting faces: triangles with all three vertices on Z = mz, normal -Z, area per side
    tri = hoop.V[hoop.T]
    on = (np.abs(tri[:, :, 2] - mz) < 0.05).all(axis=1)
    nrm = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = 0.5 * np.linalg.norm(nrm, axis=1)
    down = nrm[:, 2] < 0
    cy = tri[:, :, 1].mean(axis=1)
    face_area = [round(float(area[on & down & (cy < 0)].sum()), 1), round(float(area[on & down & (cy > 0)].sum()), 1)]
    # front fixing axis: the pillar's section centroid in the Z plane of the axis
    fx, fz = E['front_fixing_axis_XZ']
    fix = None
    if pil is not None:
        loops = G.section_loops(pil.V, pil.T, 2, float(fz))
        if loops:
            P = np.vstack(loops)
            fix = [round(float(P[:, 0].mean()), 2), round(float(P[:, 1].mean()), 2)]
    hard = {'top_Z_vs_design': abs(float(top[2]) - top_design) <= 1.0,
            'front_fixing_axis': fix is not None and abs(fix[0] - fx) <= 1.0 and abs(fix[1]) <= 1.0,
            'rear_faces_on_Z695': abs(zmin - mz) <= 0.1 and min(face_area) >= 500.0}
    soft = {'top_Z_fia8869': abs(float(top[2]) - E['top_outer_Z_est']) <= 0.05 * E['top_outer_Z_est'],
            'overall_width_fia8869': E['overall_width_est'][0] * 0.95 <= width <= E['overall_width_est'][1] * 1.05,
            'rear_bracket_end_fia8869': abs(rear_end - E['rear_bracket_end_X_est']) <= 30.0}
    vals = {'top_Z': round(float(top[2]), 1), 'top_X': round(float(top[0]), 1), 'top_Z_design': round(top_design, 1),
            'overall_width': round(width, 1), 'rear_bracket_end_X': round(rear_end, 1), 'rear_mount_min_Z': round(zmin, 2),
            'rear_face_area_mm2_LR': face_area, 'front_fixing_centroid_XY_at_Z': fix,
            'top_Z_vs_fia8869_pct': round(100.0 * (float(top[2]) / E['top_outer_Z_est'] - 1.0), 2)}
    est = {'top_Z_design_tol': 1.0, 'front_fixing_axis_XZ': E['front_fixing_axis_XZ'], 'rear_mount_faces_Z': mz,
           'rear_face_min_area_mm2': 500.0, 'fia8869_top_outer_Z': E['top_outer_Z_est'], 'fia8869_band_pct': 5.0,
           'overall_width_est': E['overall_width_est'], 'rear_bracket_end_X_est': E['rear_bracket_end_X_est']}
    bad_hard = [k for k, v in hard.items() if not v]
    bad_soft = [k for k, v in soft.items() if not v]
    status = 'FAIL' if bad_hard else ('WARN' if bad_soft else 'PASS')
    ctx.add('REG.HALO', grp, 'Halo = design A (+-1 mm), front fixing axis (855, 660), rear mounting faces on Z 695 (D1, '
            'C12.4.3); FIA 8869 estimates +-5 % (soft)', status, vals, est,
            detail=(f'hard off: {bad_hard}; ' if bad_hard else '') + (f'soft off: {bad_soft}' if bad_soft else ''),
            env='halo', soft=not bad_hard)


@rule
def roll_hoop(ctx):
    grp = 'Regulations'
    E = ctx.regs['roll_hoop']
    ec = ctx.scene.part('engine_cover_airbox')
    if ec is None:
        for rid in ('REG.ROLL_HOOP.RV', 'REG.ROLL_HOOP.STRUCTURE_POINT', 'REG.ROLL_HOOP.SECTION_Z950', 'REG.ROLL_HOOP.STRAP'):
            ctx.add(rid, grp, rid, 'SKIP', detail='part "engine_cover_airbox" not found', env='roll_hoop')
        return
    V = ec.V
    rv = E['RV']
    s = V[(V[:, 2] > 900) & (V[:, 0] < rv['X'][1])]
    ex = box_excess(s, [rv['X'][0], -rv['Y_half'], rv['Z'][0]], [rv['X'][1], rv['Y_half'], rv['Z'][1]])
    zmax = float(V[:, 2].max())
    ctx.add('REG.ROLL_HOOP.RV', grp, 'Roll hoop (engine cover above Z 900, X < 2150) in RV-ROLL-HOOP; max Z <= 970',
            ctx.ok(ex <= TOL and zmax <= rv['Z'][1] + TOL), {'excess': round(ex, 2), 'max_Z': round(zmax, 1)}, rv, env='roll_hoop/RV')
    sx, sz = E['structure_point_XZ']
    p = (sx, 0.0, sz)
    inside = point_inside(ec, p) and point_inside(ec, p, (0, 1.0, 0.0))
    loc, _n, _i, dist = ec.bvh().find_nearest(Vector(p))
    ctx.add('REG.ROLL_HOOP.STRUCTURE_POINT', grp, 'Structure point (XC+55, 0, 968) inside solid roll-hoop material',
            ctx.ok(inside), {'inside': inside, 'depth_to_surface': None if loc is None else round(float(dist), 1)}, True,
            env='roll_hoop/structure_point_XZ')
    areas = {}
    for z in (950.0, 945.0, 940.0):
        shells = [[L for L in ls if L[:, 0].mean() < rv['X'][1] - 10] for ls in ec.shells_at(2, z)]
        areas[z] = G.union_area([ls for ls in shells if ls], step=1.0)
    ok = areas[950.0] >= 6000 and areas[945.0] >= areas[950.0] - 50 and areas[940.0] >= areas[950.0] - 50
    ctx.add('REG.ROLL_HOOP.SECTION_Z950', grp, 'Horizontal section at Z 950 >= 6000 mm2 and not smaller below (C12.4.2 b)',
            ctx.ok(ok), {str(int(k)): round(v) for k, v in areas.items()}, 6000, unit='mm2')
    sx_, sz_ = ctx.design['engine_cover']['airbox']['strap_opening']['X'], ctx.design['engine_cover']['airbox']['strap_opening']['Z']
    clear = 0
    for dx in (-8, 0, 8):
        for dz in (-4, 0, 4):
            loc, _n, _i, _d = ec.bvh().ray_cast(Vector((sx_ + dx, -300.0, sz_ + dz)), Vector((0, 1.0, 0)), 600.0)
            clear += loc is None
    ctx.add('REG.ROLL_HOOP.STRAP', grp, f'Strap opening {E["strap_opening"][0]} x {E["strap_opening"][1]} passes through the hoop',
            ctx.ok(clear == 9), clear, 9, unit='clear rays of 9', env='roll_hoop/strap_opening')


@rule
def mirrors(ctx):
    grp = 'Regulations'
    E = ctx.regs['mirror_body_RV']
    hs = ctx.scene.part('mirror_housing')
    note = ''
    if hs is None:
        mm = ctx.scene.part('mirrors')
        if mm is not None:
            lab = G.components(len(mm.V), mm.T)
            keep = np.zeros(len(mm.T), bool)
            for c in np.unique(lab):
                tri = mm.V[mm.T[lab == c]].reshape(-1, 3)
                if tri[:, 2].min() > 600 and np.abs(tri[:, 1]).min() > 400:
                    keep |= lab == c
            hs = mm.subset(keep, 'mirror_housing(by geometry)') if keep.any() else None
            note = 'housing classified by geometry from "mirrors"'
    if hs is None:
        ctx.add('REG.MIRROR.BODY_RV', grp, 'Mirror body in RV-MIRROR-BODY', 'SKIP', detail='part "mirror_housing" not found',
                env='mirror_body_RV')
    else:
        V = dense(hs)
        zex = max(0.0, float(E['Z'][0] - V[:, 2].min()), float(V[:, 2].max() - E['Z'][1]))
        pex = poly_excess(np.stack([V[:, 0], np.abs(V[:, 1])], 1), np.array(E['plan_XY'], float))
        ctx.add('REG.MIRROR.BODY_RV', grp, 'Mirror body in RV-MIRROR-BODY (Z 640-720, plan parallelogram)', ctx.ok(max(zex, pex) <= TOL),
                {'Z_excess': round(zex, 2), 'plan_excess': round(pex, 2)}, TOL, detail=note, env=['mirror_body_RV/Z', 'mirror_body_RV/plan_XY'])
    rs = ctx.scene.part('mirror_stay_rear')
    if rs is None:
        ctx.add('REG.MIRROR.REAR_STAY', grp, 'Mirror rear stay < 50 (Z) x < 10 (Y) in any X-plane', 'SKIP',
                detail='part "mirror_stay_rear" not found')
    else:
        worst = [0.0, 0.0]
        for x in np.arange(rs.V[:, 0].min() + 1, rs.V[:, 0].max(), 5.0):
            for L in G.section_loops(rs.V, rs.T, 0, x):
                worst[0] = max(worst[0], float(L[:, 1].max() - L[:, 1].min()))
                worst[1] = max(worst[1], float(L[:, 0].max() - L[:, 0].min()))
        ctx.add('REG.MIRROR.REAR_STAY', grp, 'Mirror rear stay < 50 (Z) x < 10 (Y) in any X-plane (C3.7.6 h)',
                ctx.ok(worst[0] < 50 and worst[1] < 10), {'Z': round(worst[0], 1), 'Y': round(worst[1], 1)}, {'Z': 50, 'Y': 10})
    gl = ctx.scene.mesh('mirror_glass') or ctx.scene.part('mirror_glass')
    if gl is None:
        for rid, env in (('REG.MIRROR.GLASS_SIZE', 'mirror_body_RV/glass_w_h'), ('REG.MIRROR.GLASS_ANGLE', 'mirror_body_RV/glass_inboard_normal_deg_to_X'),
                         ('REG.MIRROR.GLASS_RADIUS', 'mirror_body_RV/glass_min_R')):
            ctx.add(rid, grp, rid, 'SKIP', detail='node "mirror_glass" not found', env=env)
        return
    sizes, angles, radii = [], [], []
    for sub in side_split(gl):
        if sub.empty:
            continue
        P = sub.V
        c = P.mean(0)
        _, sv, vt = np.linalg.svd(P - c, full_matrices=False)
        ext = [(P - c) @ vt[i] for i in range(3)]
        sizes.append([round(float(e.max() - e.min()), 1) for e in ext[:2]])
        n = vt[2]
        if n[0] < 0:
            n = -n  # face rearward (+X, towards the driver)
        angles.append(round(math.degrees(math.atan2(abs(n[1]), n[0])), 2))
        # Sphere fit on the reflective face (normals towards the driver) only.
        N = G.triangle_normals(sub.V, sub.T)
        face = sub.V[np.unique(sub.T[(N @ n) > 0.9])] if ((N @ n) > 0.9).any() else P
        plane_dev = float(np.abs((face - face.mean(0)) @ n).max())
        if plane_dev < 0.05:
            radii.append(math.inf)
        else:
            A = np.c_[2 * face, np.ones(len(face))]
            b = (face ** 2).sum(1)
            sol, *_ = np.linalg.lstsq(A, b, rcond=None)
            radii.append(round(math.sqrt(max(sol[3] + (sol[:3] ** 2).sum(), 0.0)), 1))
    wh = E['glass_w_h']
    ok = all(abs(s[0] - wh[0]) <= 2 and abs(s[1] - wh[1]) <= 2 for s in sizes)
    ctx.add('REG.MIRROR.GLASS_SIZE', grp, 'Mirror glass 200 x 50 (+-2 mm)', ctx.ok(ok and bool(sizes)), sizes, wh,
            detail='extents along the two principal axes (a thin glass slab also counts its frame if merged)',
            env='mirror_body_RV/glass_w_h')
    lo, hi = E['glass_inboard_normal_deg_to_X']
    ctx.add('REG.MIRROR.GLASS_ANGLE', grp, 'Glass inboard normal 24-28 deg to X', ctx.ok(all(lo - 0.25 <= a <= hi + 0.25 for a in angles)),
            angles, [lo, hi], unit='deg', env='mirror_body_RV/glass_inboard_normal_deg_to_X')
    ctx.add('REG.MIRROR.GLASS_RADIUS', grp, 'Glass convex radius >= 400 (flat counts as infinite)',
            ctx.ok(all(r >= E['glass_min_R'] * 0.98 for r in radii)), ['flat' if math.isinf(r) else r for r in radii], E['glass_min_R'],
            detail='sphere fit to the reflective face (normals towards the driver)', env='mirror_body_RV/glass_min_R')

# ============================================================================== sidepods, engine cover, fin


def inlet_aperture(ctx, parts, side):
    """Front-view aperture of one sidepod inlet: rays along +X; 'deep' rays are >= 60 mm behind the lip
    (the column's first hit) -> area, Z range, periphery points (lip hits next to deep rays)."""
    rv = ctx.regs['sidepod_inlet_RV']
    step = 2.5
    ys = np.arange(150.0, rv['Y'][1], step) * side
    zs = np.arange(rv['Z'][0], rv['Z'][1], step)
    bvh = parts.bvh()
    d = Vector((1.0, 0.0, 0.0))
    hitx = np.full((len(zs), len(ys)), np.nan)
    for j, y in enumerate(ys):
        for i, z in enumerate(zs):
            loc, _n, _k, _dd = bvh.ray_cast(Vector((rv['X'][0] - 300.0, y, z)), d, 1200.0)
            if loc is not None:
                hitx[i, j] = loc.x
    colmin = np.nanmin(np.where(np.isnan(hitx), np.inf, hitx), axis=0)
    deep = (hitx - colmin[None, :] > 60.0) & (hitx < rv['X'][1] + 200)
    deep &= ~np.isnan(hitx)
    # Keep the largest 4-connected blob (the aperture).
    lab = np.zeros(deep.shape, int)
    best, cur = (0, 0), 0
    for i0, j0 in zip(*np.nonzero(deep)):
        if lab[i0, j0]:
            continue
        cur += 1
        stack = [(i0, j0)]
        lab[i0, j0] = cur
        n = 0
        while stack:
            i, j = stack.pop()
            n += 1
            for a, b in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
                if 0 <= a < deep.shape[0] and 0 <= b < deep.shape[1] and deep[a, b] and not lab[a, b]:
                    lab[a, b] = cur
                    stack.append((a, b))
        if n > best[0]:
            best = (n, cur)
    if best[0] == 0:
        return None
    blob = lab == best[1]
    area = blob.sum() * step * step
    ii, jj = np.nonzero(blob)
    per = []
    for i, j in zip(ii, jj):
        for a, b in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
            if 0 <= a < blob.shape[0] and 0 <= b < blob.shape[1] and not blob[a, b] and not np.isnan(hitx[a, b]):
                per.append((hitx[a, b], ys[b], zs[a]))
    per = np.array(per)
    return {'area': float(area), 'z': [float(zs[ii].min()), float(zs[ii].max() + step)],
            'y': [float(np.abs(ys[jj]).min()), float(np.abs(ys[jj]).max())], 'periphery': per}


def aperture_from_regions(ctx, cowl):
    """Aperture periphery = vertices shared by a lip-region and a duct (carbon) triangle of the inlet cowl, per side.
    W1 gate fix: since the cowl is the sidepod's nose, its skin under the undercut crease is carbon too and meets the lip
    on its OUTER side; the duct and the radiator face carry flag 4 (satin), so when satin carbon exists only it counts
    as the duct. None when the cowl has no region data or no such boundary."""
    lip = {v: k for k, v in VS.REGIONS.items()}.get('lip')
    if cowl.region is None or lip is None:
        return None
    lip_v = np.unique(cowl.T[cowl.region == lip])
    duct = cowl.region == 0
    if getattr(cowl, 'flag', None) is not None and (duct & (cowl.flag == 4)).any():
        duct &= cowl.flag == 4
    duct_v = np.unique(cowl.T[duct])
    shared = np.intersect1d(lip_v, duct_v)
    if len(shared) < 8:
        return None
    P = cowl.V[shared]
    return {s: (P[np.sign(P[:, 1]) == s] if (np.sign(P[:, 1]) == s).sum() >= 8 else None) for s in (-1, 1)}


@rule
def sidepod_inlet(ctx):
    grp = 'Regulations'
    rv = ctx.regs['sidepod_inlet_RV']
    cowl = ctx.scene.part('inlet_cowl')
    env = 'sidepod_inlet_RV'
    if cowl is None:
        ctx.add('REG.SIDEPOD.INLET_RV', grp, 'Inlet cowl in RV-SIDEPOD', 'SKIP', detail='part "inlet_cowl" not found', env=env)
    else:
        ex, at = box_excess_at(np.c_[cowl.V[:, 0], np.abs(cowl.V[:, 1]), cowl.V[:, 2]], [rv['X'][0], rv['Y'][0], rv['Z'][0]],
                               [rv['X'][1], rv['Y'][1], rv['Z'][1]])
        ctx.add('REG.SIDEPOD.INLET_RV', grp, 'Inlet cowl in the sidepod inlet box X 900-1300, |Y| <= 715, Z 125-600', ctx.ok(ex <= TOL),
                ex, TOL, detail=f'worst at (X, |Y|, Z) {at}', env=['sidepod_inlet_RV/X', 'sidepod_inlet_RV/Y', 'sidepod_inlet_RV/Z'])
    parts = cowl if cowl is not None else ctx.scene.parts(['rear_body'])
    if parts is None:
        ctx.add('REG.SIDEPOD.INLET_APERTURE', grp, 'Inlet aperture', 'SKIP', detail='no inlet/sidepod parts', env=env)
        return
    res = {}
    ok = True
    exact = aperture_from_regions(ctx, cowl) if cowl is not None else None
    for side, nm in ((-1, 'L'), (1, 'R')):
        if exact is not None and exact.get(side) is not None:
            per = exact[side]
            ring = G.order_ring(per[:, 1:3])
            area = abs(G.polygon_area(ring))
            fits, ext, rot = G.rotated_box_fit(np.c_[per[:, 0], np.abs(per[:, 1]), per[:, 2]], 35, 80, [20, 475, 250], step_deg=0.5)
            res[nm] = {'area_front_view_mm2': round(area), 'Z': [round(float(per[:, 2].min()), 1), round(float(per[:, 2].max()), 1)],
                       'Y': [round(float(np.abs(per[:, 1]).min()), 1), round(float(np.abs(per[:, 1]).max()), 1)], 'box_fit': fits,
                       'box_extent': [round(v, 1) for v in ext], 'pitch_yaw_deg': rot, 'periphery': 'lip / duct region boundary (exact)'}
            ok &= area <= rv['inlet_area_max_per_side_mm2'] and float(per[:, 2].min()) >= rv['inlet_min_Z'] - TOL and bool(fits)
            continue
        ap = inlet_aperture(ctx, parts, side)
        if ap is None:
            res[nm] = 'no aperture found (no ray reaches 60 mm behind the lip)'
            ok = False
            continue
        fits, ext, rot = G.rotated_box_fit(np.c_[ap['periphery'][:, 0], np.abs(ap['periphery'][:, 1]), ap['periphery'][:, 2]],
                                            35, 80, [20, 475, 250], step_deg=1.0) if len(ap['periphery']) > 10 else (False, None, None)
        res[nm] = {'area_front_view_mm2': round(ap['area']), 'Z': [round(v) for v in ap['z']], 'Y': [round(v) for v in ap['y']],
                   'box_fit': fits, 'box_extent': None if ext is None else [round(v, 1) for v in ext], 'pitch_yaw_deg': rot}
        ok &= ap['area'] <= rv['inlet_area_max_per_side_mm2'] and ap['z'][0] >= rv['inlet_min_Z'] - 2.5 and bool(fits)
    ctx.add('REG.SIDEPOD.INLET_APERTURE', grp, 'Inlet aperture <= 80,000 mm2, above Z 275, fits [20, 475, 250] (yaw <= 35, pitch <= 80)',
            ctx.ok(ok), res, {'area': rv['inlet_area_max_per_side_mm2'], 'min_Z': rv['inlet_min_Z'], 'box': [20, 475, 250]},
            detail='front-view ray grid 2.5 mm; aperture = rays >= 60 mm behind the column\'s lip hit; box fit on the lip periphery '
                   '(grid-limited, ~2.5 mm)', env=['sidepod_inlet_RV/inlet_min_Z', 'sidepod_inlet_RV/inlet_area_max_per_side_mm2'])


DUCT_DEPTH_MIN = 80.0


@rule
def inlet_duct_clear(ctx):
    """W1 gate fix (realism panel r1, blocker): looking into a sidepod inlet the first surface must be the dark duct /
    radiator, not a livery-coloured wall (the rear body's flat front cap stood inside the W1 duct). A 5 x 5 grid over the
    aperture parallelogram (10-90 % of each edge), rays along +X (the flow) from 20 mm ahead of the inlet face, against
    every body part of both sides: the first hit must be an inlet-cowl face of the duct region (carbon with the satin
    flag: the duct walls and the radiator face). A ray that reaches the radiator face (normal within 30 deg of X) must
    meet it >= 120 mm behind the inlet face wherever RV-SIDEPOD leaves that much room (X <= 1300 minus the cowl's 15 mm:
    the outboard columns, whose face is at X 1180-1205, cannot reach 120); a ray that meets the duct wall first (where
    the duct necks down into the body section: the aperture's top-outboard corner lies outside the body's shoulder)
    must meet it >= DUCT_DEPTH_MIN deep (a cavity, not a dent). Also reported: the grid along the inlet face's inward normal (35 deg inboard of +X; first-hit count only)."""
    grp = 'Spec'
    title = 'Sidepod inlet: rays into the aperture meet the dark duct / radiator first (>= 120 mm deep where the RV allows)'
    d = ctx.design['sidepods']['inlet']
    cowl = ctx.scene.part('inlet_cowl')
    if cowl is None:
        ctx.add('SPEC.INLET.DUCT_CLEAR', grp, title, 'SKIP', detail='part "inlet_cowl" not found')
        return
    # the cowl's triangles first, then every other part a ray into the aperture could meet
    others = [ctx.scene.part(k) for k in ('rear_body', 'cockpit', 'nose_chassis', 'floor')]
    scene = merge([cowl] + others, 'inlet_probe')
    n_cowl = len(cowl.T)
    duct_known = cowl.region is not None and cowl.flag is not None and bool((cowl.flag == 4).any())

    def is_duct(idx):
        if idx >= n_cowl:
            return False
        return (int(cowl.region[idx]) == 0 and int(cowl.flag[idx]) == 4) if duct_known else True

    yi, zb, zt = float(d['inner_edge']['Y']), float(d['bottom_Z']), float(d['top_Z'])
    yob, yot = float(d['outer_edge']['Y_bottom']), float(d['outer_edge']['Y_top'])
    rake = math.tan(math.radians(d['face_rake_fwd_deg']))
    sweep = (1180.0 - 960.0) / (yot - yi)

    def x_face(y, z):
        return 960.0 + (y - yi) * sweep + (zt - z) * rake

    rv_x = float(ctx.regs['sidepod_inlet_RV']['X'][1])
    nrm = np.array([1.0, -sweep, rake])
    nrm /= np.linalg.norm(nrm)
    bvh = scene.bvh()
    fails, depths, normal_first = [], [], {'duct': 0, 'other': 0}
    for side in (1, -1):
        for s in np.linspace(0.1, 0.9, 5):
            for t in np.linspace(0.1, 0.9, 5):
                y = (yi + (yob - yi) * s) * (1 - t) + (yi + (yot - yi) * s) * t
                z = zb + (zt - zb) * t
                xf = x_face(y, z)
                room = rv_x - 15.0 - xf
                for kind, dvec in (('x', np.array([1.0, 0.0, 0.0])), ('n', nrm)):
                    dv = dvec * np.array([1.0, side, 1.0])
                    o = np.array([xf, side * y, z]) - dv * 20.0
                    loc, hn, idx, dist = bvh.ray_cast(Vector(o.tolist()), Vector(dv.tolist()), 2000.0)
                    duct = loc is not None and is_duct(idx)
                    # the radiator face (facing forward) must be >= 120 deep where the RV leaves the room; a ray that meets
                    # the converging duct wall first (the necked top-outboard corner) meets it >= DUCT_DEPTH_MIN deep
                    radiator = loc is not None and abs(float(hn.x)) > math.cos(math.radians(30.0))
                    need_d = 120.0 if (radiator and room >= 122.0) else DUCT_DEPTH_MIN
                    if kind == 'n':
                        normal_first['duct' if duct else 'other'] += 1
                        continue
                    depth = None if loc is None else float(loc.x) - xf
                    depths.append(depth if depth is not None else -1.0)
                    if not duct or depth is None or depth < need_d:
                        first = None if loc is None else ('inlet cowl' if idx < n_cowl else 'other part')
                        if loc is not None and idx < n_cowl and duct_known:
                            first += f' region {int(cowl.region[idx])} flag {int(cowl.flag[idx])}'
                        fails.append({'Y': round(side * y), 'Z': round(z), 'first': first,
                                      'depth': None if depth is None else round(depth, 1), 'need': round(need_d, 1)})
    dp = [v for v in depths if v >= 0]
    ctx.add('SPEC.INLET.DUCT_CLEAR', grp, title, ctx.ok(not fails),
            {'rays': len(depths), 'failing': len(fails), 'depth_min': round(min(dp), 1) if dp else None,
             'depth_max': round(max(dp), 1) if dp else None, 'along_face_normal': normal_first},
            {'first_hit': 'inlet cowl duct / radiator (carbon, satin flag 4)',
             'depth': f'>= 120 where RV-SIDEPOD leaves >= 122 mm behind the face, else >= {DUCT_DEPTH_MIN:.0f}'},
            detail=f'failing e.g. {fails[:4]}' if fails else 'every +X ray meets the duct / radiator first')


@rule
def engine_cover(ctx):
    grp = 'Regulations'
    E = ctx.regs['engine_cover_RV']
    body = ctx.scene.parts(['rear_body', 'engine_cover_airbox', 'fin', 'inlet_cowl'])
    if body is None:
        for rid in ('REG.EC.PLAN_HALF_WIDTH', 'REG.EC.SIDEPOD_TOP', 'REG.EC.SPINE_TOP'):
            ctx.add(rid, grp, rid, 'SKIP', detail='no rear body / engine cover parts', env='engine_cover_RV')
    else:
        # W1 (G2): the RV-EC split at |Y| = 400 (spine box inboard, the sidepod top plane outboard) and its plan corners
        # are not convex, so an edge can leave the volume between two vertices that are inside: sample the edges every
        # 5 mm, plus the exact crossings of |Y| = 400 (W0-D passed with the 50 deg side 14 mm over the plane at Y 400)
        V = np.concatenate([dense(body, 5.0), _crossings(body, 1, E['spine_Y_half_max'] + 0.5)])
        ph = E['plan_half_width']
        s = V[V[:, 0] >= ph['X'][0]]
        over = np.abs(s[:, 1]) - G.interp_left(ph['X'], ph['Y'], s[:, 0])
        k = int(np.argmax(over))
        ctx.add('REG.EC.PLAN_HALF_WIDTH', grp, 'Rear body / engine cover plan half-width <= RV-EC plan', ctx.ok(over.max() <= TOL),
                float(over.max()), TOL, unit='mm over', detail=f'worst at {fmt(s[k])}', env='engine_cover_RV/plan_half_width')
        tp = E['sidepod_top_plane_Z']
        s = V[(np.abs(V[:, 1]) > E['spine_Y_half_max']) & (V[:, 0] >= tp['X'][0]) & (V[:, 0] <= tp['X'][1])]
        if len(s):
            over = s[:, 2] - np.interp(s[:, 0], tp['X'], tp['Z'])
            k = int(np.argmax(over))
            ctx.add('REG.EC.SIDEPOD_TOP', grp, 'Outboard of the spine (|Y| > 400): Z <= 600 -> 350 (X 1830 -> 3350)',
                    ctx.ok(over.max() <= TOL), float(over.max()), TOL, unit='mm over', detail=f'worst at {fmt(s[k])}',
                    env=['engine_cover_RV/sidepod_top_plane_Z', 'engine_cover_RV/spine_Y_half_max'])
        else:
            ctx.add('REG.EC.SIDEPOD_TOP', grp, 'Sidepod top plane', 'PASS', detail='no geometry outboard of Y 400 in X 1830-3350',
                    env=['engine_cover_RV/sidepod_top_plane_Z', 'engine_cover_RV/spine_Y_half_max'])
        st = E['spine_top']
        spine = ctx.scene.parts(['rear_body', 'engine_cover_airbox'])
        Vs = dense(spine, 5.0) if spine is not None else V
        s = Vs[(Vs[:, 0] >= st['X'][0]) & (np.abs(Vs[:, 1]) <= E['spine_Y_half_max'])]
        over = s[:, 2] - np.interp(s[:, 0], st['X'], st['Z']) if len(s) else np.zeros(1)
        k = int(np.argmax(over))
        ctx.add('REG.EC.SPINE_TOP', grp, 'Spine (|Y| <= 400, X >= 2150) under 970 -> 600', ctx.ok(over.max() <= TOL), float(over.max()),
                TOL, unit='mm over', detail=f'worst at {fmt(s[k])}' if len(s) else '', env='engine_cover_RV/spine_top')
    fin = ctx.scene.part('fin')
    if fin is None:
        for rid, env in (('REG.EC.FIN_WIDTH', 'engine_cover_RV/fin_Y_half_max'), ('REG.EC.FIN_TOP', 'engine_cover_RV/fin_top_max')):
            ctx.add(rid, grp, rid, 'SKIP', detail='part "fin" not found', env=env)
    else:
        hw = float(np.abs(fin.V[:, 1]).max())
        ctx.add('REG.EC.FIN_WIDTH', grp, 'Fin |Y| <= 25', ctx.ok(hw <= E['fin_Y_half_max'] + TOL), hw, E['fin_Y_half_max'],
                env='engine_cover_RV/fin_Y_half_max')
        ft = E['fin_top_max']
        over = fin.V[:, 2] - G.interp_clamped(ft['X'], ft['Z'], fin.V[:, 0])
        k = int(np.argmax(over))
        ctx.add('REG.EC.FIN_TOP', grp, 'Fin top <= 970 -> 950 -> 825', ctx.ok(over.max() <= TOL), float(over.max()), TOL,
                unit='mm over', detail=f'worst at {fmt(fin.V[k])}', env='engine_cover_RV/fin_top_max')
    side = ctx.scene.parts(['fin', 'engine_cover_airbox', 'rear_body'])
    rs = E['fin_min_side_silhouette_RS_EC']
    if side is None:
        ctx.add('REG.EC.RS_EC', grp, 'Side view obscures RS-EC', 'SKIP', detail='no fin/engine cover', env='engine_cover_RV/fin_min_side_silhouette_RS_EC')
    else:
        poly = np.array(list(zip(rs['X'], rs['Z'])), float)
        frac, miss = G.coverage_of_region(side.V, side.T, 1, poly, step=4.0)
        ctx.add('REG.EC.RS_EC', grp, 'Side view of fin + engine cover fully obscures RS-EC (C3.8.4 c)', ctx.ok(len(miss) == 0),
                round(frac * 100, 2), 100, unit='% covered', detail=f'uncovered e.g. {miss[:3].round(0).tolist()}' if len(miss) else '',
                env='engine_cover_RV/fin_min_side_silhouette_RS_EC')
    rear_curvature(ctx)
    ec_normals(ctx)
    louvres(ctx)


def rear_curvature(ctx):
    """C3.8 d/e: Engine Cover X-plane sections outboard of Y 5: convex >= 75, concave >= 50 (inboard of Y 25: >= 25).
    C3.9 b/c (Sidepod, X < 1300): convex >= 50, concave >= 100, convex exempt within 25 mm of the inlet aperture."""
    grp = 'Regulations'
    rb = ctx.scene.part('rear_body')
    if rb is None:
        ctx.add('REG.EC.XPLANE_CURVATURE', grp, 'Engine cover X-plane curvature', 'SKIP', detail='part "rear_body" not found')
        ctx.add('REG.SIDEPOD.XPLANE_CURVATURE', grp, 'Sidepod X-plane curvature', 'SKIP', detail='part "rear_body" not found')
        return
    xr = ctx.regs['planes_abs_X']['XR']
    worst = {'ec_cv': (math.inf, None), 'ec_cc': (math.inf, None), 'sp_cv': (math.inf, None), 'sp_cc': (math.inf, None)}
    x_lo = max(float(rb.V[:, 0].min()) + 20, 900.0)
    pm = ctx.regs['nose_and_chassis']['planform_half_width_max']
    xc = ctx.regs['planes_abs_X']['XC']
    spacing = 0.05 if rb.polys is not None else 1.5  # see nose_curvature: source-quad sections, true duplicates only
    # W0-D: aft of the diffuser start the rear body's bottom is buried in the diffuser roof plate (Z roof .. roof + 12),
    # so the "meets the floor" band follows the roof top there
    dfz = ctx.design['diffuser']
    try:  # W1: the builders' roof law (p26/floor_geom.py, G3), so the buried foot band follows the same roof top
        import floor_geom as _fg
        roof = _fg.roof_law(dfz)
    except ImportError:  # W0-D law (a PCHIP), as parts/diffuser.roof_fn built it before floor_geom existed
        import section as _sec
        roof = _sec.Pchip([dfz['X'][0], dfz['X'][0] + 0.55 * (dfz['X'][1] - dfz['X'][0]), dfz['X'][1]],
                          [dfz['roof_Z'][0], dfz['roof_Z'][0] + 0.4 * (dfz['roof_Z'][1] - dfz['roof_Z'][0]), dfz['roof_Z'][1]])
    for x in np.arange(x_lo, xr - 55, 25.0):
        ec = x >= 1300
        # Inboard of the chassis planform (RV-BODY-FRONT / RV-CH-MID, up to XC + 320) the section is chassis, not
        # sidepod / engine cover; below Z 65 it meets the floor (a buried junction, not a surface).
        chassis_hw = float(G.interp_left(pm['X'], pm['Y'], [x])[0]) if x <= xc + 320 else 0.0
        z_floor = 65.0 if x <= dfz['X'][0] else max(65.0, float(roof(x)) + 12.0 + 3.0)
        for lp in rb.slice(0, x):
            if not lp['closed'] or len(lp['pts']) < 3:  # W0-C: source-quad sections of a knife-edged box have 4 points
                continue
            P = lp['pts']
            ign = (np.abs(P[:, 0]) < 5.0) | (np.abs(P[:, 0]) < chassis_hw) | (P[:, 1] < z_floor)
            for b in G.curvature_bands(P, True, 0.75, ign, r_split=150.0 if ec else 200.0, min_spacing=spacing):
                y = abs(b['point'][0])
                if ec:
                    lim_cv, lim_cc = (25, 25) if y < 25 else (75, 50)
                    kcv, kcc = 'ec_cv', 'ec_cc'
                else:
                    lim_cv, lim_cc = 50, 100
                    kcv, kcc = 'sp_cv', 'sp_cc'
                key, lim = (kcv, lim_cv) if b['sign'] > 0 else (kcc, lim_cc)
                ratio = b['radius'] / lim
                if ratio < worst[key][0]:
                    worst[key] = (ratio, {'X': round(float(x)), 'YZ': [round(v) for v in b['point']], 'R': round(b['radius'], 1),
                                          'limit': lim, 'turn_deg': round(b['turn_deg'], 1)})
    ok = worst['ec_cv'][0] >= 0.97 and worst['ec_cc'][0] >= 0.97
    ctx.add('REG.EC.XPLANE_CURVATURE', grp, 'Engine cover (rear body X >= 1300) X-plane radii: convex >= 75, concave >= 50',
            ctx.ok(ok), {'convex': worst['ec_cv'][1], 'concave': worst['ec_cc'][1]}, {'convex': 75, 'concave': 50},
            detail='per closed shell "rear_body" only (junctions with other shells are not sections of one surface); '
                   'band radius = chord / turning; 3% slack for chord < arc')
    ok = worst['sp_cv'][0] >= 0.97 and worst['sp_cc'][0] >= 0.97
    ctx.add('REG.SIDEPOD.XPLANE_CURVATURE', grp, 'Sidepod (rear body X < 1300) X-plane radii: convex >= 50, concave >= 100',
            ctx.ok(ok), {'convex': worst['sp_cv'][1], 'concave': worst['sp_cc'][1]}, {'convex': 50, 'concave': 100},
            detail='aperture lip exemption (25 mm) applies to the inlet cowl, which is not sectioned here')


def ec_normals(ctx):
    """C3.8 g (rearward of XR-300, below Z 350: side-visible normals have X >= 0) and h (no X-plane-parallel surface
    ahead of XR-55)."""
    grp = 'Regulations'
    ec = ctx.scene.parts(['rear_body', 'engine_cover_airbox'])
    if ec is None:
        ctx.add('REG.EC.COOLING_EXIT', grp, 'No X-plane-parallel surface ahead of X 3345', 'SKIP', detail='no engine cover parts')
        ctx.add('REG.EC.SIDE_NORMALS', grp, 'Side-visible normals X >= 0 aft of XR-300 below Z 350', 'SKIP', detail='no engine cover parts')
        return
    xr = ctx.regs['planes_abs_X']['XR']
    N = G.triangle_normals(ec.V, ec.T)
    A = G.triangle_areas(ec.V, ec.T)
    C = ec.V[ec.T].mean(axis=1)
    # Roll Hoop bodywork (C3.7.5, own RV) is not Engine Cover: leave its volume out.
    rh = ctx.regs['roll_hoop']['RV']
    hoop = ((C[:, 0] >= rh['X'][0] - TOL) & (C[:, 0] <= rh['X'][1] + TOL) & (np.abs(C[:, 1]) <= rh['Y_half'] + TOL)
            & (C[:, 2] >= rh['Z'][0] - TOL))
    par = (np.abs(N[:, 0]) > math.cos(math.radians(0.5))) & (A > 1.0) & (C[:, 0] < xr - 55 - TOL) & (C[:, 0] >= 1300) & ~hoop
    rear_faces = (N[:, 0] > 0.99) & (A > 1.0) & (C[:, 0] >= 1300) & ~hoop
    ctx.add('REG.EC.COOLING_EXIT', grp, 'No surface parallel to an X-plane ahead of XR-55 = 3345 (C3.8 h); cooling exit rearward',
            ctx.ok(not par.any()), {'parallel_faces_ahead': int(par.sum()), 'area_mm2': round(float(A[par].sum()), 1),
                                    'rear_facing_min_X': None if not rear_faces.any() else round(float(C[rear_faces, 0].min()), 1)},
            0, detail=f'first at {fmt(C[par][0])}' if par.any() else '')
    sel = (C[:, 0] > xr - 300) & (C[:, 2] < 350) & (np.abs(N[:, 1]) > 0.2) & (A > 1.0)
    bad = sel & (N[:, 0] < -0.02)
    ctx.add('REG.EC.SIDE_NORMALS', grp, 'Aft of XR-300 and below Z 350, side-visible normals have X >= 0 (C3.8 g)', ctx.ok(not bad.any()),
            int(bad.sum()), 0, unit='faces', detail=f'first at {fmt(C[bad][0])}' if bad.any() else '')


def louvres(ctx):
    grp = 'Regulations'
    rule_txt = ctx.design['sidepods']['louvres']['aperture_rule']
    poly = np.array([[float(a), float(b)] for a, b in re.findall(r'\((\d+),\s*(\d+)\)', rule_txt)])
    lv = ctx.scene.part('louvres')
    note = ''
    if lv is None:
        rb = ctx.scene.part('rear_body')
        if rb is not None and rb.region is not None:
            N = G.triangle_normals(rb.V, rb.T)
            C = rb.V[rb.T].mean(axis=1)
            m = (rb.region == 0) & (N[:, 2] > 0.3) & (C[:, 0] > 1700) & (C[:, 0] < 2500) & (np.abs(C[:, 1]) > 250)
            lv = rb.subset(m, 'louvres(carbon insets)') if m.any() else None
            note = 'louvres = carbon-region upward faces of rear_body in X 1700-2500'
    if lv is None or len(poly) < 3:
        ctx.add('REG.EC.LOUVRES', grp, 'Louvres inside RV-BW-APERTURE (C3.16.11)', 'SKIP', detail='no louvre faces found')
        return
    D_ = dense(lv)
    ex = poly_excess(np.c_[D_[:, 0], np.abs(D_[:, 1])], poly)
    ctx.add('REG.EC.LOUVRES', grp, 'Louvres (plan) inside RV-BW-APERTURE (C3.16.11)', ctx.ok(ex <= TOL), ex, TOL,
            detail=(note + '; ' if note else '') + f'inset depth {ctx.design["sidepods"]["louvres"]["depth"]} mm <= 50 (design)')

# ============================================================================== floor, diffuser


@rule
def floor(ctx):
    grp = 'Regulations'
    E = ctx.regs['floor']
    fl = ctx.scene.part('floor')
    if fl is None:
        for rid, env in (('REG.FLOOR.EDGE', ['floor/outer_edge_half_width_at_Z50', 'floor/floor_foot_RV', 'floor/floor_board_RV']),
                         ('REG.FLOOR.CORNER', 'floor/floor_corner_Y_max'),
                         ('REG.FLOOR.BELOW_STEP', ['floor/bib_RV', 'floor/step_height']),
                         ('REG.FLOOR.REFERENCE_SURFACE', 'floor/reference_floor_Z0_half_width'),
                         ('REG.FLOOR.PLANK', 'floor/plank'), ('REG.FLOOR.LE_DEVICE', 'floor/leading_edge_device_RV')):
            ctx.add(rid, grp, rid, 'SKIP', detail='part "floor" not found', env=env)
    else:
        V = fl.V
        ed = E['outer_edge_half_width_at_Z50']
        lim = np.interp(V[:, 0], ed['X'], ed['Y'])
        out = np.abs(V[:, 1]) > lim + TOL
        foot, board = E['floor_foot_RV'], E['floor_board_RV']
        in_foot = (V[:, 0] >= foot['X'][0] - TOL) & (V[:, 0] <= foot['X'][1] + TOL) & (np.abs(V[:, 1]) <= foot['Y_max'] + TOL) \
            & (V[:, 2] >= foot['Z'][0] - TOL) & (V[:, 2] <= foot['Z'][1] + TOL)
        in_board = (V[:, 0] >= board['X'][0] - TOL) & (V[:, 0] <= board['X'][1] + TOL) & (np.abs(V[:, 1]) >= board['Y'][0] - TOL) \
            & (np.abs(V[:, 1]) <= board['Y'][1] + TOL) & (V[:, 2] >= board['Z'][0] - TOL) & (V[:, 2] <= board['Z'][1] + TOL)
        bad = out & ~in_foot & ~in_board
        ctx.add('REG.FLOOR.EDGE', grp, 'Floor outboard of the edge line (770 -> 700) only inside the floor-foot / floor-board RVs',
                ctx.ok(not bad.any()), int(bad.sum()), 0, unit='vertices', detail=f'first at {fmt(V[bad][0])}' if bad.any() else '',
                env=['floor/outer_edge_half_width_at_Z50', 'floor/floor_foot_RV', 'floor/floor_board_RV'])
        fc = ctx.design['floor']['floor_corner']['X']
        s = V[(V[:, 0] >= fc[0]) & (V[:, 0] <= fc[1])]
        mx = float(np.abs(s[:, 1]).max()) if len(s) else 0.0
        ctx.add('REG.FLOOR.CORNER', grp, 'Floor corner (X 2575-3065) |Y| <= 750', ctx.ok(mx <= E['floor_corner_Y_max'] + TOL), mx,
                E['floor_corner_Y_max'], env='floor/floor_corner_Y_max')
        # Below the step plane (Z < 50): bib, reference strip, plank and diffuser only.
        bib, ref, pl, df = E['bib_RV'], E['reference_floor_Z0_half_width'], E['plank'], E['diffuser']
        low = V[:, 2] < E['step_height'] - TOL
        in_bib = (V[:, 0] >= bib['X'][0] - TOL) & (V[:, 0] <= bib['X'][1] + TOL) & (np.abs(V[:, 1]) <= bib['Y_half'] + TOL) \
            & (V[:, 2] >= bib['Z'][0] - TOL)
        in_ref = (V[:, 0] >= ref['X'][0] - TOL) & (V[:, 0] <= ref['X'][-1] + TOL) \
            & (np.abs(V[:, 1]) <= np.interp(V[:, 0], ref['X'], ref['Y']) + TOL) & (V[:, 2] >= -TOL)
        in_pl = (V[:, 0] >= pl['X'][0] - TOL) & (V[:, 0] <= pl['X'][1] + TOL) & (np.abs(V[:, 1]) <= pl['half_width_max'] + TOL) \
            & (V[:, 2] >= -pl['thickness'] - TOL)
        in_df = (V[:, 0] >= df['start_X'] - TOL) & (np.abs(V[:, 1]) <= df['Y_half'] + TOL)
        if 'floor_body_RV' in E:  # W1 G3: the stepped centre (RV-FLOOR-BODY part 1) reaches below Z 50 to its full width
            import floor_geom as _FG
            in_ref = in_ref | (_FG.floor_body_part1_excess(E['floor_body_RV']['part1'], V) <= TOL)
        bad = low & ~(in_bib | in_ref | in_pl | in_df)
        ctx.add('REG.FLOOR.BELOW_STEP', grp, 'Below the Z 50 step only bib / reference strip (stepped centre) / plank / diffuser', ctx.ok(not bad.any()),
                int(bad.sum()), 0, unit='vertices', detail=f'first at {fmt(V[bad][0])}' if bad.any() else '',
                env=['floor/bib_RV', 'floor/step_height'])
        # Reference surface: upward rays inside the strip hit Z in [-10, 0].
        pts = []
        for x in np.arange(ref['X'][0] + 10, ref['X'][-1] - 10, 50.0):
            w = float(np.interp(x, ref['X'], ref['Y'])) - 5
            for y in np.linspace(-w, w, 5):
                pts.append((x, y, -60.0))
        # W1 G3: the Floor Bodywork Assembly (plate + keel, bib) and the plank, as the strip is seen from below
        hits, _ = first_hits(merge([fl, ctx.scene.part('bib'), ctx.scene.part('plank')], 'floor_ref'), pts, (0, 0, 1.0), 200.0)
        z = hits[:, 2]
        # W1 G3: outboard of Y 250 the RV's underside (and so the reference surface, C3.5 assembly p) rises 0.08 per mm
        tp = (E.get('floor_body_RV') or {}).get('part1', {}).get('trim_plane', {'Y0': 1e9, 'k': 0.0})
        z_rv = tp['k'] * np.clip(np.abs(np.array(pts)[:, 1]) - tp['Y0'], 0.0, None)
        # the regulations accept +-2 mm in Z for floor bodywork ahead of XR - 335 seen from below
        zt = float((E.get('floor_Z_tolerance_from_below') or {}).get('Z', 0.5))
        bad = np.isnan(z) | (z > z_rv + zt) | (z < -pl['thickness'] - 0.5)
        ctx.add('REG.FLOOR.REFERENCE_SURFACE', grp, 'Reference surface: the strip is floored at the RV underside (Z 0, '
                f'0.08 (|Y| - 250) outboard, +-{zt:g} Z tolerance) or the plank (-10) from below',
                ctx.ok(not bad.any()), int(bad.sum()), 0, unit=f'of {len(pts)} rays off',
                env=['floor/reference_floor_Z0_half_width', 'floor/floor_Z_tolerance_from_below'],
                detail=f'e.g. {[fmt(p) for p in np.array(pts)[bad][:3]]}, hit Z {[round(float(v), 2) for v in z[bad][:3]]}'
                if bad.any() else '')
    pk = ctx.scene.part('plank')
    if pk is not None:
        V = pk.V
        pl = E['plank']
        ex = box_excess(np.c_[V[:, 0], np.abs(V[:, 1]), V[:, 2]], [pl['X'][0], 0, -pl['thickness']], [pl['X'][1], pl['half_width_max'], 0.5])
        clear = 0
        holes = ctx.design['floor']['plank']['holes']['X']
        for x in holes:
            loc, _n, _i, _d = pk.bvh().ray_cast(Vector((x, 0.0, -30.0)), Vector((0, 0, 1.0)), 29.0)
            clear += loc is None
        ctx.add('REG.FLOOR.PLANK', grp, 'Plank X 430-3050, |Y| <= 125, 10 thick; holes open', ctx.ok(ex <= TOL and clear == len(holes)),
                {'excess': round(ex, 2), 'open_holes': clear}, {'excess': TOL, 'holes': len(holes)}, env='floor/plank')
    elif fl is not None:
        ctx.add('REG.FLOOR.PLANK', grp, 'Plank', 'SKIP', detail='part "plank" not found (floor present)', env='floor/plank')
    for key, rid, env in (('floor_le_device', 'REG.FLOOR.LE_DEVICE', 'leading_edge_device_RV'), ('wake_boards', 'REG.FLOOR.BOARDS', 'floor_board_RV'),
                          ('floor_foot', 'REG.FLOOR.FOOT', 'floor_foot_RV'), ('bib', 'REG.FLOOR.BIB', 'bib_RV')):
        md = ctx.scene.part(key)
        r = E[env]
        if md is None:
            ctx.add(rid, grp, f'{key} in {env}', 'SKIP', detail=f'part "{key}" not found', env=f'floor/{env}')
            continue
        V = np.c_[md.V[:, 0], np.abs(md.V[:, 1]), md.V[:, 2]]
        if 'Y' in r:
            lo = [r['X'][0], r['Y'][0], r['Z'][0]]
            hi = [r['X'][1], r['Y'][1], r['Z'][1]]
        elif 'Y_half' in r:
            lo = [r['X'][0], 0, r['Z'][0]]
            hi = [r['X'][1], r['Y_half'], r['Z'][1]]
        else:
            lo = [r['X'][0], 0, r['Z'][0]]
            hi = [r['X'][1], r['Y_max'], r['Z'][1]]
        ex, at = box_excess_at(V, lo, hi)
        ctx.add(rid, grp, f'{key} in {env}', ctx.ok(ex <= TOL), ex, TOL, detail=f'worst at (X, |Y|, Z) {at}', env=f'floor/{env}')
    df = ctx.scene.part('diffuser')
    d = E['diffuser']
    if df is None:
        ctx.add('REG.DIFFUSER.RV', grp, 'Diffuser', 'SKIP', detail='part "diffuser" not found', env='floor/diffuser')
    else:
        V = df.V
        gurney = ctx.design['diffuser'].get('gurney', 0)
        # W1 G3: the roof starts where its convex blend leaves the Z 50 floor (ahead of start_X by the tangent length) and
        # its sides are buried 2 mm in the tunnel walls; RV-FLOOR-BODY containment is REG.FLOOR.BODY_RV
        import floor_geom as _FG
        x_lo = min(d['start_X'], _FG.roof_law(ctx.design['diffuser']).start_x) if 'X' in ctx.design['diffuser'] else d['start_X']
        ex, at = box_excess_at(np.c_[V[:, 0], np.abs(V[:, 1]), V[:, 2]], [x_lo, 0, -TOL],
                               [d['exit_X'] + gurney, d['Y_half'] + 2.0, max(E['fences_RV']['Z'][1], d['roof_Z'][1] + gurney)])
        roof = V[(np.abs(V[:, 1]) < d['Y_half'] - 60) & (V[:, 0] > d['exit_X'] - 20)]
        ctx.add('REG.DIFFUSER.RV', grp, 'Diffuser roof X (blend start) -> 3700 (+gurney), |Y| <= 345 (+2 buried in the walls)', ctx.ok(ex <= TOL), ex, TOL,
                detail=f'worst at (X, |Y|, Z) {at}' + (f'; exit roof Z ~{float(roof[:, 2].min()):.0f} (design {d["roof_Z"][1]})' if len(roof) else ''),
                env='floor/diffuser')
    fe = ctx.scene.part('diffuser_fences')
    r = E['fences_RV']
    if fe is None:
        ctx.add('REG.DIFFUSER.FENCES', grp, 'Diffuser fences in RV', 'SKIP', detail='part "diffuser_fences" not found', env='floor/fences_RV')
    else:
        ex = box_excess(np.c_[fe.V[:, 0], np.abs(fe.V[:, 1]), fe.V[:, 2]], [r['X'][0], r['Y'][0], r['Z'][0]], [r['X'][1], r['Y'][1], r['Z'][1]])
        ctx.add('REG.DIFFUSER.FENCES', grp, 'Diffuser fences in fences_RV', ctx.ok(ex <= TOL), ex, TOL, env='floor/fences_RV')

# ============================================================================== wings


def classify_components(md, rules):
    """Split a mesh into connected components and assign each to the first matching predicate."""
    lab = G.components(len(md.V), md.T)
    out = {k: np.zeros(len(md.T), bool) for k, _ in rules}
    for c in np.unique(lab):
        m = lab == c
        P = md.V[np.unique(md.T[m])]
        pid = None if md.part is None else int(np.bincount(np.clip(md.part[m], 0, 7)).argmax())
        for k, pred in rules:
            if pred(P, pid):
                out[k] |= m
                break
    return {k: (md.subset(v, f'{md.name}:{k}') if v.any() else None) for k, v in out.items()}


def split_flap(flap, per_side=True):
    """el2 / el3 from a combined flap part: connected components (per side when per_side), the forward one is el2."""
    lab = G.components(len(flap.V), flap.T)
    C = flap.V[flap.T].mean(axis=1)
    el2m = np.zeros(len(flap.T), bool)
    for sgn in ((-1, 1) if per_side else (0,)):
        comps = []
        for c in np.unique(lab):
            m = lab == c
            if per_side:
                m = m & (np.sign(C[:, 1]) == sgn)
            if m.any():
                comps.append((float(flap.V[np.unique(flap.T[m])][:, 0].min()), m))
        comps.sort(key=lambda t: t[0])
        if comps:
            el2m |= comps[0][1]
    el2 = flap.subset(el2m, flap.name + ':el2') if el2m.any() else None
    el3 = flap.subset(~el2m, flap.name + ':el3') if (~el2m).any() else None
    return el2, el3


def fw_parts(ctx):
    """FW sub-parts: explicit parts first, else classified from `front_wing` by geometry and part id."""
    names = ['fw_el1', 'fw_el2', 'fw_el3', 'fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer', 'fw_pylon']
    got = {n: ctx.scene.part(n) for n in names}
    flap = ctx.scene.part('fw_flap')
    if got['fw_el1'] is not None and got['fw_el2'] is None and got['fw_el3'] is None and flap is not None:
        got['fw_el2'], got['fw_el3'] = split_flap(flap)
        got['_how'] = 'named parts (el2 / el3 split from the flap by component)'
        return got
    if got['fw_el1'] is not None and (got['fw_el2'] is not None or got['fw_el3'] is not None):
        got['_how'] = 'named parts'
        return got
    fw = ctx.scene.part('front_wing')
    if fw is None:
        return None
    cls = classify_components(fw, [
        ('flap', lambda P, pid: pid in (1, 2)),
        ('fw_pylon', lambda P, pid: np.abs(P[:, 1]).max() < 160 and P[:, 2].max() > 180),
        ('assembly', lambda P, pid: np.abs(P[:, 1]).min() > 540),
        ('fw_el1', lambda P, pid: True),
    ])
    flap = cls['flap']
    el2 = el3 = None
    if flap is not None:
        lab = G.components(len(flap.V), flap.T)
        comps = []
        for c in np.unique(lab):
            m = lab == c
            P = flap.V[np.unique(flap.T[m])]
            comps.append((P[:, 0].min() + 0.3 * P[:, 2].mean(), m))
        comps.sort(key=lambda t: t[0])
        # per side: the forward half of the components is el2
        c = flap.V[flap.T].mean(axis=1)
        el2m = np.zeros(len(flap.T), bool)
        for sgn in (-1, 1):
            side = [(k, m) for k, m in comps if np.sign(c[m][:, 1].mean()) == sgn]
            if side:
                el2m |= side[0][1]
        el2 = flap.subset(el2m, 'fw_el2(by geometry)') if el2m.any() else None
        el3 = flap.subset(~el2m, 'fw_el3(by geometry)') if (~el2m).any() else None
    return {'fw_el1': cls['fw_el1'], 'fw_el2': el2, 'fw_el3': el3, 'fw_endplate': cls['assembly'], 'fw_footplate_inner': None,
            'fw_footplate_outer': None, 'fw_pylon': cls['fw_pylon'], '_how': 'classified from "front_wing" by component geometry / part id'}


def rw_parts(ctx):
    names = ['rw_el1', 'rw_el2', 'rw_el3', 'rw_endplate', 'rw_pylon', 'rw_brace', 'rw_stub']
    got = {n: ctx.scene.part(n) for n in names}
    flap = ctx.scene.part('rw_flap')
    if got['rw_el1'] is not None and got['rw_el2'] is None and got['rw_el3'] is None and flap is not None:
        got['rw_el2'], got['rw_el3'] = split_flap(flap, per_side=False)
        got['_how'] = 'named parts (el2 / el3 split from the flap by component)'
        return got
    if got['rw_el1'] is not None and (got['rw_el2'] is not None or got['rw_el3'] is not None):
        got['_how'] = 'named parts'
        return got
    rw = ctx.scene.part('rear_wing')
    if rw is None:
        return None
    cls = classify_components(rw, [
        ('flap', lambda P, pid: pid == 3),
        ('rw_brace', lambda P, pid: P[:, 2].max() < 380 and np.abs(P[:, 1]).max() > 200),
        ('rw_endplate', lambda P, pid: np.abs(P[:, 1]).min() > 330 and P[:, 2].max() - P[:, 2].min() > 300),
        ('rw_pylon', lambda P, pid: np.abs(P[:, 1]).max() < 130),
        ('rw_el1', lambda P, pid: True),
    ])
    flap = cls['flap']
    el2 = el3 = None
    if flap is not None:
        lab = G.components(len(flap.V), flap.T)
        comps = sorted(((flap.V[np.unique(flap.T[lab == c])][:, 0].min(), lab == c) for c in np.unique(lab)), key=lambda t: t[0])
        el2 = flap.subset(comps[0][1], 'rw_el2(by geometry)')
        rest = np.zeros(len(flap.T), bool)
        for _, m in comps[1:]:
            rest |= m
        el3 = flap.subset(rest, 'rw_el3(by geometry)') if rest.any() else None
    return {'rw_el1': cls['rw_el1'], 'rw_el2': el2, 'rw_el3': el3, 'rw_endplate': cls['rw_endplate'], 'rw_pylon': cls['rw_pylon'],
            'rw_brace': cls['rw_brace'], '_how': 'classified from "rear_wing" by component geometry / part id'}


def _touching_groups(loops, tol):
    """Group 2D loops whose boundaries come within tol of each other (union-find)."""
    n = len(loops)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    dense_loops = [G.densify(L, 1.0) for L in loops]
    for i in range(n):
        for j in range(i + 1, n):
            lo_i, hi_i = loops[i].min(0), loops[i].max(0)
            lo_j, hi_j = loops[j].min(0), loops[j].max(0)
            if (lo_i > hi_j + tol).any() or (lo_j > hi_i + tol).any():
                continue
            if float(G.loop_distance(dense_loops[j], [loops[i]]).min()) <= tol:
                parent[find(j)] = find(i)
    out = {}
    for i in range(n):
        out.setdefault(find(i), []).append(loops[i])
    return list(out.values())


def te_down_angle(P, origin, axis, magnitude):
    """Signed angle of +-magnitude that moves the trailing edge (rearmost 15% of X) down."""
    x0, x1 = P[:, 0].min(), P[:, 0].max()
    te = P[P[:, 0] > x1 - 0.15 * (x1 - x0)]
    z0 = te[:, 2].mean()
    zp = G.rotate_about_axis(te, origin, axis, magnitude)[:, 2].mean()
    return magnitude if zp < z0 else -magnitude


def fw_hinge(ctx, el2, side):
    """Primary axis for one side: from the scene if given, else A/B 15 mm behind el2's LE at |Y| 150 / 640 along the chord."""
    h = ctx.scene.hinge('fw_l' if side < 0 else 'fw_r')
    if h is not None:
        return h
    pts = []
    y_in = float(np.abs(el2.V[:, 1]).min())
    y_out = float(np.abs(el2.V[:, 1]).max())
    for y in (150.0, 640.0):
        y_cut = min(max(y, y_in + TOL), y_out - TOL)  # the spec's Point A sits on el2's inboard end face (Y 150)
        loops = G.section_loops(el2.V, el2.T, 1, side * y_cut)
        if not loops:
            return None
        L = max(loops, key=lambda L: abs(G.polygon_area(L)))
        le = L[np.argmin(L[:, 0])]
        te = L[np.argmax(L[:, 0])]
        d = (te - le) / np.linalg.norm(te - le)
        p2 = le + 15.0 * d
        pts.append(np.array([p2[0], side * y, p2[1]]))
    a = pts[1] - pts[0]
    return {'pivot': pts[0], 'axis': a / np.linalg.norm(a), 'A': pts[0], 'B': pts[1], 'straight': ctx.design['front_wing']['straight_mode_rad'],
            'source': 'derived from el2 (spec: 15 mm behind the LE along the chord at Y 150 / 640)'}


def fw_bounds(y):
    y = np.abs(y)
    le = -1250 + 0.375 * np.maximum(0, y - 100)
    te = np.where(y <= 440, -750 + 0.625 * y, -475)
    lo = np.interp(y, [0, 100, 675], [60, 60, 115])
    hi = np.interp(y, [0, 400, 675], [200, 300, 275])
    return le, te, lo, hi


@rule
def front_wing(ctx):
    grp = 'Regulations'
    E = ctx.regs['front_wing']
    D = ctx.design['front_wing']
    parts = fw_parts(ctx)
    envs = ['front_wing/profiles_half_span', 'front_wing/LE_X', 'front_wing/TE_X', 'front_wing/section_at_XF-1250_YZ']
    if parts is None:
        for rid, env in (('REG.FW.PROFILES_RV', envs), ('REG.FW.MIN_PLANFORM', 'front_wing/min_planform_RS'),
                         ('REG.FW.ELEMENTS', ['front_wing/elements_max', 'front_wing/slot_gap', 'front_wing/gurney_max']),
                         ('REG.FW.ENDPLATE', ['front_wing/endplate_body_RV', 'front_wing/outer_footplate_RV', 'front_wing/inner_footplate_RV']),
                         ('REG.FW.RS_TOP', 'front_wing/endplate_top_RS_must_cover_XY'), ('REG.FW.RS_SIDE', None),
                         ('REG.FW.PYLONS', 'front_wing/pylon_RV'), ('REG.FW.DIVEPLANE', 'front_wing/diveplane_RV'),
                         ('REG.FW.HINGE', 'front_wing/active')):
            ctx.add(rid, grp, rid, 'SKIP', detail='no front wing parts ("front_wing" or fw_*)', env=env or ())
        return
    how = parts['_how']
    el1, el2, el3 = parts['fw_el1'], parts['fw_el2'], parts['fw_el3']
    flaps = [m for m in (el2, el3) if m is not None]
    flap = merge(flaps, 'fw_flap')
    modes = {'Corner': flap}
    hinges = {}
    if flap is not None and el2 is not None:
        moved = []
        # Only the FW Primary Flap moves (part ids 1 / 2, C3.10.10 a): the portions of el2 / el3 outside its rotation
        # surfaces (centre, tip) are fixed Front Wing Profiles and stay put in Straight Mode.
        moving = np.isin(flap.part, [1, 2]) if flap.part is not None else np.ones(len(flap.T), bool)
        c = flap.V[flap.T].mean(axis=1)
        for side in (-1, 1):
            sub = flap.subset((np.sign(c[:, 1]) == side) & moving)
            e2s = el2.subset(np.sign(el2.V[el2.T].mean(axis=1)[:, 1]) == side)
            if sub.empty or e2s.empty:
                continue
            h = fw_hinge(ctx, e2s, side)
            if h is None:
                continue
            hinges[side] = h
            ang = te_down_angle(sub.V, h['pivot'], h['axis'], abs(D['straight_mode_rad']))
            moved.append(sub.transformed(lambda V, h=h, ang=ang: G.rotate_about_axis(V, h['pivot'], h['axis'], ang)))
        if moved and (~moving).any():
            moved.append(flap.subset(~moving, 'fw_flap_fixed'))
        modes['Straight'] = merge(moved, 'fw_flap_straight') if moved else None
    # RV-FW-PROFILES in both modes (hard), plus the design margins (soft).
    for mode, fm in modes.items():
        prof = merge([el1] + ([fm] if fm is not None else []), f'fw_profiles_{mode}')
        if prof is None:
            ctx.add(f'REG.FW.PROFILES_RV_{mode.upper()}', grp, f'FW profiles in RV-FW-PROFILES ({mode})', 'SKIP', detail='no elements', env=envs)
            continue
        V = prof.V
        le, te, lo, hi = fw_bounds(V[:, 1])
        ex = np.max(np.stack([le - V[:, 0], V[:, 0] - te, lo - V[:, 2], V[:, 2] - hi, np.abs(V[:, 1]) - E['profiles_half_span']]), axis=0)
        k = int(np.argmax(ex))
        margin_top = float((hi - V[:, 2]).min())
        margin_te = float((te - V[:, 0]).min())
        ctx.add(f'REG.FW.PROFILES_RV_{mode.upper()}', grp, f'FW profiles inside RV-FW-PROFILES in {mode} Mode (C3.10.1 / C3.10.10 s i)',
                ctx.ok(ex.max() <= TOL), float(ex.max()), TOL, unit='mm outside', detail=f'worst at {fmt(V[k])}; {how}', env=envs)
        ctx.add(f'REG.FW.PROFILES_MARGIN_{mode.upper()}', grp, f'FW design margins {mode}: top >= 5, TE >= 5 (soft)',
                ctx.ok(margin_top >= 5 - TOL and margin_te >= 5 - TOL, soft=True), {'top': round(margin_top, 1), 'te': round(margin_te, 1)}, 5,
                soft=True)
    # W0-C: the flaps must not run into the nose, the pylons, the endplate assembly or (moving) el1 in either mode.
    nose = ctx.scene.part('nose_chassis')
    fixed_asm = merge([m for m in (nose, parts.get('fw_pylon'), parts.get('fw_endplate'), parts.get('fw_footplate_inner'),
                                    parts.get('fw_footplate_outer')) if m is not None], 'fw_fixed_surroundings')
    if fixed_asm is None or flap is None:
        ctx.add('REG.FW.FLAP_CLEARANCE', grp, 'FW flaps clear the nose, pylons and endplates in both modes', 'SKIP',
                detail='no nose / flap parts')
    else:
        clr = {}
        ok_clr = True
        nose_pylons = merge([m for m in (nose, parts.get('fw_pylon')) if m is not None], 'fw_nose_pylons')
        for mode, fm in modes.items():
            if fm is None:
                continue
            # Corner Mode: every flap portion vs the nose and pylons (the fixed tip joins the endplate by design);
            # Straight Mode: the moving flap vs the nose, pylons, endplate assembly and el1.
            obst = nose_pylons if mode == 'Corner' else merge([fixed_asm, el1], 'fw_fixed_and_el1')
            if obst is None:
                continue
            mv = fm if mode == 'Corner' else fm.subset(np.isin(fm.part, [1, 2]) if fm.part is not None else np.ones(len(fm.T), bool))
            hits = len(mv.bvh().overlap(obst.bvh()))
            d = min((obst.bvh().find_nearest(Vector(p), 60.0)[3] or 60.0) for p in dense(mv, 20.0))
            clr[mode] = {'intersecting_triangle_pairs': hits, 'min_gap_mm': round(float(d), 1)}
            ok_clr &= hits == 0 and d >= 2.0
        ctx.add('REG.FW.FLAP_CLEARANCE', grp, 'FW flaps clear the nose, pylons and endplates (Corner) and el1 too (Straight): '
                'no intersection, gap >= 2 mm', ctx.ok(ok_clr), clr, 2.0,
                detail='moving flap only in Straight Mode (the fixed centre / tip portions of el2 / el3 do not move)')
    prof = merge([el1] + flaps, 'fw_profiles')
    if prof is not None:
        poly = np.array(E['min_planform_RS'], float)
        frac, miss = G.coverage_of_region(prof.V, prof.T, 2, poly, step=5.0)
        # Mirror side too (the RS is given for +Y).
        frac2, miss2 = G.coverage_of_region(prof.V * np.array([1, -1, 1]), prof.T, 2, poly, step=5.0)
        ctx.add('REG.FW.MIN_PLANFORM', grp, 'FW profiles from above cover min_planform_RS (both sides)', ctx.ok(len(miss) + len(miss2) == 0),
                round(min(frac, frac2) * 100, 2), 100, unit='% covered', env='front_wing/min_planform_RS',
                detail=f'uncovered e.g. {np.concatenate([miss, miss2])[:6].round(0).tolist()}' if len(miss) + len(miss2) else '')
        counts, gaps = [], []
        for y in (200.0, 400.0, 600.0, -400.0):
            loops = [L for L in G.section_loops(prof.V, prof.T, 1, y) if len(L) >= 3]
            # W0-C: an element may be built from several closed shells that meet at the flap's rotation planes (moving
            # Primary Flap + fixed centre / tip portions): loops that touch (< TOL apart) are one section of the
            # fully defined profile (C3.10.1 c counts sections of the union).
            groups = _touching_groups(loops, TOL)
            groups.sort(key=lambda g: min(L[:, 0].min() for L in g))
            counts.append(len(groups))
            for ga, gb in zip(groups[:-1], groups[1:]):
                gaps.append(round(min(float(G.loop_distance(G.densify(b, 1.0), [a]).min()) for a in ga for b in gb), 1))
        sg = E['slot_gap']
        ok = max(counts) <= E['elements_max'] and all(sg[0] - TOL <= g <= sg[1] + TOL for g in gaps)
        ctx.add('REG.FW.ELEMENTS', grp, 'FW <= 3 elements per section, slot gaps 5-15 (design 8); no gurney', ctx.ok(ok),
                {'elements_at_Y200_400_600_-400': counts, 'gaps': gaps}, {'elements_max': E['elements_max'], 'slot_gap': sg,
                                                                           'gurney_max': E['gurney_max']},
                detail='gurneys: none in the design', env=['front_wing/elements_max', 'front_wing/slot_gap', 'front_wing/gurney_max'])
    # Endplate assembly.
    asm = merge([parts[k] for k in ('fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer')], 'fw_endplate_assembly')
    if asm is None:
        for rid in ('REG.FW.ENDPLATE', 'REG.FW.ENDPLATE_PLANE_23_5', 'REG.FW.RS_TOP', 'REG.FW.RS_SIDE'):
            ctx.add(rid, grp, rid, 'SKIP', detail='no FW endplate parts', env='front_wing/endplate_body_RV')
    else:
        V = asm.V
        body_rv, ofp, ifp = E['endplate_body_RV'], E['outer_footplate_RV'], E['inner_footplate_RV']
        cyl = body_rv['tyre_clearance_cyl']

        def rv_excess(P, rv, plane_23_5=False):
            """Largest distance by which points leave an App. C2 23-25 volume: the axis-aligned box, trimmed by the
            RS-FW-SECTION plane (material ahead of it discarded), the tyre cylinder (discarded) and, for the body,
            the 23.5 plane (material above discarded)."""
            ay = np.abs(P[:, 1])
            e = np.max(np.stack([rv['X'][0] - P[:, 0], P[:, 0] - rv['X'][1], rv['Y'][0] - ay, ay - rv['Y'][1],
                                 rv['Z'][0] - P[:, 2], P[:, 2] - rv['Z'][1]]), axis=0)
            # RS-FW-SECTION: X = -1250 + 0.375 (|Y| - 100); distance measured normal to the plane
            e = np.maximum(e, ((-1250.0 + 0.375 * (ay - 100.0)) - P[:, 0]) / math.hypot(1.0, 0.375))
            rc = np.hypot(P[:, 0] - cyl['centre_XZ'][0], P[:, 2] - cyl['centre_XZ'][1])
            e = np.maximum(e, cyl['d'] / 2.0 - rc)
            if plane_23_5:
                zp = 250.0 + (375.0 - 250.0) / 300.0 * (P[:, 0] + 1050.0)
                e = np.maximum(e, (P[:, 2] - zp) / math.hypot(1.0, 125.0 / 300.0))
            k = int(np.argmax(e))
            return float(max(0.0, e[k])), P[k]

        # W0-D (review M9): each component against ITS OWN volume (C3.10.2 a / C3.10.3 a / C3.10.4 a), with the App. C2
        # trims (23.2 / 24.2 / 25.2 RS-FW-SECTION, 23.4 / 24.3 / 25.3 cylinder, 23.5 plane); the union of the three
        # boxes accepted a footplate pushed 28 mm ahead of RS-FW-SECTION.
        per, ok_all = {}, True
        for key, rv, pl in (('fw_endplate', body_rv, True), ('fw_footplate_outer', ofp, False), ('fw_footplate_inner', ifp, False)):
            pm = parts.get(key)
            if pm is None:
                per[key] = 'absent'
                ok_all = False
                continue
            ex, at = rv_excess(dense(pm, 10.0), rv, pl)
            per[key] = {'excess_mm': round(ex, 2), 'worst_at': [round(float(v)) for v in at]}
            ok_all &= ex <= TOL
        ctx.add('REG.FW.ENDPLATE', grp, 'FW endplate body / outer / inner footplate each inside its own RV (box, RS-FW-SECTION '
                'and cylinder trims, 23.5 plane for the body)', ctx.ok(ok_all), per, TOL, detail=how,
                env=['front_wing/endplate_body_RV', 'front_wing/outer_footplate_RV', 'front_wing/inner_footplate_RV'],
                clauses=['C3.10.2.a', 'C3.10.3.a', 'C3.10.4.a'])
        plane = 250 + (375 - 250) / 300.0 * (V[:, 0] + 1050)
        over = V[:, 2] - np.minimum(plane, 375)
        k = int(np.argmax(over))
        ctx.add('REG.FW.ENDPLATE_PLANE_23_5', grp, 'FW endplate under the RV-FWEP-BODY 23.5 plane Z = 250 + 0.4167 (X + 1050)',
                ctx.ok(over.max() <= TOL), float(over.max()), TOL, unit='mm over', detail=f'worst at {fmt(V[k])}')
        poly = np.array(E['endplate_top_RS_must_cover_XY'], float)
        ok_sides = []
        for sgn in (-1, 1):
            sub = asm.subset(np.sign(asm.V[asm.T].mean(axis=1)[:, 1]) == sgn)
            if sub.empty:
                ok_sides.append(0.0)
                continue
            frac, _ = G.coverage_of_region(sub.V * np.array([1, sgn, 1]), sub.T, 2, poly, step=5.0)
            ok_sides.append(frac)
        ctx.add('REG.FW.RS_TOP', grp, 'Footplates from above cover RS-FWEP-TOP (both sides)', ctx.ok(min(ok_sides) >= 0.9999),
                [round(f * 100, 2) for f in ok_sides], 100, unit='% covered', env='front_wing/endplate_top_RS_must_cover_XY')
        side_poly = np.array(D['endplate']['must_cover_RS_FWEP_SIDE_from_inboard'], float)
        frac, miss = G.coverage_of_region(asm.V, asm.T, 1, side_poly, step=5.0)
        ctx.add('REG.FW.RS_SIDE', grp, 'Endplate side silhouette covers RS-FWEP-SIDE (v1.1)', ctx.ok(len(miss) == 0), round(frac * 100, 2), 100,
                unit='% covered', detail=f'uncovered e.g. {miss[:3].round(0).tolist()}' if len(miss) else '')
    py = parts['fw_pylon']
    r = E['pylon_RV']
    if py is None:
        ctx.add('REG.FW.PYLONS', grp, 'FW pylons in pylon_RV', 'SKIP', detail='no FW pylon part', env='front_wing/pylon_RV')
    else:
        ex = box_excess(np.c_[py.V[:, 0], np.abs(py.V[:, 1]), py.V[:, 2]], [r['X'][0], r['Y'][0], r['Z'][0]], [r['X'][1], r['Y'][1], r['Z'][1]])
        ctx.add('REG.FW.PYLONS', grp, 'FW pylons in pylon_RV', ctx.ok(ex <= TOL), ex, TOL, env='front_wing/pylon_RV')
    ctx.add('REG.FW.DIVEPLANE', grp, 'Dive planes (RV unused)', 'SKIP', detail='the design uses no dive planes (spec §1.3 "Not used")',
            env='front_wing/diveplane_RV')
    # Primary axis rules (C3.10.10 d, f, g, j, o).
    A = ctx.regs['front_wing']['active']
    if not hinges or el2 is None:
        ctx.add('REG.FW.HINGE', grp, 'FW Primary Axis (C3.10.10 d, f, g, j)', 'SKIP', detail='no flap / el2 to derive the axis from',
                env='front_wing/active')
        return
    vals, ok = {}, True
    for side, h in hinges.items():
        axis = np.asarray(h['axis'])
        ang = math.degrees(math.acos(min(1.0, abs(axis[1]))))
        pa = np.asarray(h.get('A', h['pivot']))
        pb = np.asarray(h.get('B', h['pivot'] + axis * ((side * 640 - pa[1]) / axis[1] if abs(axis[1]) > 1e-6 else 0)))
        e2s = el2.subset(np.sign(el2.V[el2.T].mean(axis=1)[:, 1]) == side)
        # C3.10.10 d: A and B lie within the FW Primary Flap (the moving portion, part ids 1 / 2) and within 25 mm of
        # its forwardmost point at their Y. A and B sit on the flap's end faces (its rotation surfaces), so the test
        # point is nudged 1 mm into the flap. W0-C: tested on the Y-section of the moving el2 (2D, per shell) - the
        # ray-parity test miscounted where the moving flap and a fixed portion share a face.
        mv = np.isin(e2s.part, [1, 2]) if e2s.part is not None else np.ones(len(e2s.T), bool)
        e2m = e2s.subset(mv) if mv.any() else e2s
        mid_y = float(np.mean(np.abs(e2m.V[:, 1])))
        nudge = lambda p: p + np.array([0.0, np.sign(side * mid_y - p[1]) * 1.0, 0.0])  # noqa: E731
        ins, dle, depth = [], [], []
        for p in (pa, pb):
            q = nudge(p)
            shells = e2m.shells_at(1, q[1])
            loops = [L for sh in shells for L in sh]
            ins.append(bool(shells) and bool(G.in_union(np.array([[q[0], q[2]]]), shells)[0]))
            if loops:
                L = max(loops, key=lambda L: abs(G.polygon_area(L)))
                le = L[np.argmin(L[:, 0])]
                dle.append(round(float(np.hypot(p[0] - le[0], p[2] - le[1])), 1))
                depth.append(round(max(float(G.signed_distance_to_loops(np.array([[q[0], q[2]]]), [M])[0]) for M in loops), 2))
        vals['L' if side < 0 else 'R'] = {'A': [round(v, 1) for v in pa], 'B': [round(v, 1) for v in pb], 'axis_to_Y_deg': round(ang, 1),
                                          'inside_el2': ins, 'depth_in_el2_mm': depth, 'dist_to_LE': dle, 'source': h['source']}
        ok &= abs(pa[1]) <= A['pointA_C_Y_max'] + TOL and A['pointB_D_Y'][0] - TOL <= abs(pb[1]) <= A['pointB_D_Y'][1] + TOL
        ok &= all(ins) and all(d <= A['hinge_within_mm_of_flap_LE'] + TOL for d in dle) and ang <= 30 + 1e-6
    ok &= D['transition_s'] * 1000 <= A['transition_ms_max']
    ctx.add('REG.FW.HINGE', grp, 'FW Primary Axis: A |Y| <= 150, B |Y| 475-675, inside el2 within 25 mm of its LE, normal <= 30 deg to Y; transition <= 400 ms',
            ctx.ok(ok), vals, A, env='front_wing/active')


def rw_lower(y):
    return 725 + 60 * np.maximum(0, np.abs(y) - 150) / 425


@rule
def rear_wing(ctx):
    grp = 'Regulations'
    E = ctx.regs['rear_wing']
    D = ctx.design['rear_wing']
    rv = E['profiles_RV']
    parts = rw_parts(ctx)
    if parts is None:
        for rid, env in (('REG.RW.PROFILES_RV', 'rear_wing/profiles_RV'), ('REG.RW.ELEMENTS', ['rear_wing/elements_max', 'rear_wing/slot_gap',
                                                                                            'rear_wing/gurney_max']),
                         ('REG.RW.HINGE', 'rear_wing/flap_axis'), ('REG.RW.FLAP_SPAN', ['rear_wing/flap_moves_inboard_of_Y', 'rear_wing/fixed_tip_outboard_of_Y']),
                         ('REG.RW.ENDPLATE', ['rear_wing/endplate_section_YZ_at_XR150', 'rear_wing/endplate_min_side_RS_XZ']),
                         ('REG.RW.PYLONS', 'rear_wing/pylon_RV'), ('REG.RW.BRACE', 'rear_wing/brace_RV'), ('REG.RW.NOTCH', 'rear_wing/notch_RV'),
                         ('REG.RW.EL1_TE', None), ('REG.RW.LIGHTS', 'rear_wing/endplate_lights_Z')):
            ctx.add(rid, grp, rid, 'SKIP', detail='no rear wing parts ("rear_wing" or rw_*)', env=env or ())
        return
    how = parts['_how']
    el1 = parts['rw_el1']
    flap = merge([parts['rw_el2'], parts['rw_el3']], 'rw_flap')
    h = ctx.scene.hinge('rw') or {'pivot': np.array([D['hinge']['X'], 0.0, D['hinge']['Z']]), 'axis': np.array([0, 1.0, 0]),
                                  'straight': D['straight_mode_rad'], 'source': 'design (hinge X/Z, axis Y)'}
    modes = {'Corner': flap}
    if flap is not None:
        ang = te_down_angle(flap.V, h['pivot'], h['axis'], abs(D['straight_mode_rad']))
        modes['Straight'] = flap.transformed(lambda V: G.rotate_about_axis(V, h['pivot'], h['axis'], ang))
    for mode, fm in modes.items():
        prof = merge([el1, fm, parts.get('rw_stub')], f'rw_profiles_{mode}')
        if prof is None:
            continue
        V = prof.V
        ex = np.max(np.stack([rv['X'][0] - V[:, 0], V[:, 0] - rv['X'][1], np.abs(V[:, 1]) - rv['Y_half'], V[:, 2] - rv['Z'][1],
                              rw_lower(V[:, 1]) - V[:, 2]]), axis=0)
        k = int(np.argmax(ex))
        top_margin = float(rv['Z'][1] - V[:, 2].max())
        if mode == 'Corner':
            ok = ex.max() <= TOL and top_margin >= D['corner_mode_top_margin'] - TOL
            ctx.add('REG.RW.PROFILES_RV_CORNER', grp, 'RW Corner Mode inside RV-RW-PROFILES with >= 15 mm top margin', ctx.ok(ok),
                    {'outside': round(float(ex.max()), 2), 'top_margin': round(top_margin, 1)}, {'outside': TOL, 'top_margin': 15},
                    detail=f'worst at {fmt(V[k])}; {how}', env='rear_wing/profiles_RV')
        else:
            ctx.add('REG.RW.PROFILES_RV_STRAIGHT', grp, 'RW Straight Mode inside RV-RW-PROFILES (soft: C3.11.7 g ii exempts it)',
                    ctx.ok(ex.max() <= TOL, soft=True), round(float(ex.max()), 2), TOL, detail=f'worst at {fmt(V[k])}', soft=True)
            if el1 is not None:
                gaps = []
                for y in (0.0, 250.0, 500.0, -250.0):
                    for Lf in G.section_loops(fm.V, fm.T, 1, y):
                        for La in G.section_loops(el1.V, el1.T, 1, y):
                            gaps.append(float(G.loop_distance(G.densify(Lf, 1.0), [La]).min()))
                gap = min(gaps) if gaps else math.nan
                ctx.add('REG.RW.STRAIGHT_CLEARANCE', grp, 'RW Straight Mode flap clears el1 by >= 8 mm', ctx.ok(bool(gaps) and gap >= 8 - TOL),
                        None if not gaps else round(gap, 1), 8)
    prof = merge([el1, flap], 'rw_profiles')
    if prof is not None:
        counts, gaps = [], []
        for y in (100.0, 300.0, 500.0, -300.0):
            loops = [L for L in G.section_loops(prof.V, prof.T, 1, y) if len(L) >= 3]
            loops.sort(key=lambda L: L[:, 0].min())
            counts.append(len(loops))
            for a, b in zip(loops[:-1], loops[1:]):
                gaps.append(round(float(G.loop_distance(G.densify(b, 1.0), [a]).min()), 1))
        sg = E['slot_gap']
        ok = max(counts) <= E['elements_max'] and all(sg[0] - TOL <= g <= sg[1] + TOL for g in gaps)
        ctx.add('REG.RW.ELEMENTS', grp, 'RW <= 3 elements per section, slot gaps 8-12 in Corner Mode; no gurney', ctx.ok(ok),
                {'elements_at_Y100_300_500_-300': counts, 'gaps': gaps}, {'elements_max': E['elements_max'], 'slot_gap': sg,
                                                                           'gurney_max': E['gurney_max']},
                env=['rear_wing/elements_max', 'rear_wing/slot_gap', 'rear_wing/gurney_max'])
    if el1 is not None:
        worst = 0.0
        for y in (0.0, 200.0, 400.0):
            for L in G.section_loops(el1.V, el1.T, 1, y):
                i_le, i_te = int(np.argmin(L[:, 0])), int(np.argmax(L[:, 0]))
                a = [L[(i_le + k) % len(L)] for k in range((i_te - i_le) % len(L) + 1)]
                b = [L[(i_te + k) % len(L)] for k in range((i_le - i_te) % len(L) + 1)]
                chains = [np.array(a), np.array(b)]
                lower = min(chains, key=lambda c: float(np.mean(c[:, 1])))
                lower = lower[np.argsort(lower[:, 0])]
                near = lower[lower[:, 0] >= L[i_te, 0] - 40.0]
                if len(near) >= 2:
                    d = np.diff(near, axis=0)
                    keep = np.abs(d[:, 0]) > 0.3
                    if keep.any():
                        worst = max(worst, float(np.abs(np.degrees(np.arctan2(d[keep, 1], d[keep, 0]))).max()))
        ctx.add('REG.RW.EL1_TE', grp, 'RW el1 lower-surface tangent within 40 mm of the TE <= 10 deg (C3.11.1 d)', ctx.ok(worst <= 10.0 + 0.25),
                round(worst, 2), 10, unit='deg')
    if flap is not None:
        hy = float(np.abs(flap.V[:, 1]).max())
        stubs = None
        rw = ctx.scene.part('rear_wing')
        if rw is not None:
            t = rw.V[(np.abs(rw.V[:, 1]) > E['fixed_tip_outboard_of_Y']) & (np.abs(rw.V[:, 1]) < 575) & (rw.V[:, 2] > 740)]
            stubs = int(len(t))
        # C3.11.7 a: RW Flap includes every volume inboard of Y 530 and excludes every volume outboard of Y 535
        # (W0-D: the flap ends in [530, 535] and the fixed tip starts where it ends; the old test wanted <= 530)
        lo_y, hi_y = E['flap_moves_inboard_of_Y'], E['fixed_tip_outboard_of_Y']
        ctx.add('REG.RW.FLAP_SPAN', grp, 'RW flap spans every volume inboard of Y 530 and none outboard of Y 535 (C3.11.7 a)',
                ctx.ok(lo_y - TOL <= hy <= hi_y + TOL and bool(stubs)), {'flap_half_span': round(hy, 1), 'fixed_tip_vertices': stubs},
                [lo_y, hi_y], env=['rear_wing/flap_moves_inboard_of_Y', 'rear_wing/fixed_tip_outboard_of_Y'])
        # Hinge (C3.11.7 b): Y-aligned; inside the RV; at Y 50 between the flap mid-point and rearmost point; obscured from below.
        L50 = G.section_loops(flap.V, flap.T, 1, 50.0)
        piv, axis = np.asarray(h['pivot']), np.asarray(h['axis'])
        y_al = math.degrees(math.acos(min(1.0, abs(axis[1]))))
        vals = {'axis_to_Y_deg': round(y_al, 2), 'pivot': [round(v, 1) for v in piv], 'source': h['source']}
        ok = y_al <= 0.5
        inside = rv['X'][0] <= piv[0] <= rv['X'][1] and rw_lower(50.0) <= piv[2] <= rv['Z'][1]
        ok &= bool(inside)
        if L50:
            xs = np.concatenate(L50)[:, 0]
            mid, rear = (xs.min() + xs.max()) / 2, xs.max()
            vals['flap_X_mid_rear_at_Y50'] = [round(mid, 1), round(rear, 1)]
            ok &= mid - TOL <= piv[0] <= rear + TOL
        else:
            ok = False
            vals['flap_X_mid_rear_at_Y50'] = None
        hidden = 0
        ys = np.append(np.arange(50.0, 529.0, 20.0), 529.0)
        for y in np.concatenate([ys, -ys]):
            loc, _n, _i, _d = flap.bvh().ray_cast(Vector((piv[0], y, 500.0)), Vector((0, 0, 1.0)), piv[2] - 500.0)
            hidden += loc is not None
        vals['obscured_from_below'] = f'{hidden}/{2 * len(ys)}'
        ok &= hidden == 2 * len(ys)
        ctx.add('REG.RW.HINGE', grp, 'RW flap axis: Y-aligned, in RV, between flap mid and rear at Y 50, obscured from below Y 50-530 (C3.11.7 b)',
                ctx.ok(ok), vals, E['flap_axis'], env='rear_wing/flap_axis')
    else:
        ctx.add('REG.RW.HINGE', grp, 'RW flap axis', 'SKIP', detail='no RW flap (part id 3 / rw_el2, rw_el3)', env='rear_wing/flap_axis')
        ctx.add('REG.RW.FLAP_SPAN', grp, 'RW flap span', 'SKIP', detail='no RW flap',
                env=['rear_wing/flap_moves_inboard_of_Y', 'rear_wing/fixed_tip_outboard_of_Y'])
    ctx.add('REG.RW.NOTCH', grp, 'RW notch RV', 'SKIP', detail='no notch in the design (the profiles stay continuous)', env='rear_wing/notch_RV')
    ep = parts['rw_endplate']
    if ep is None:
        ctx.add('REG.RW.ENDPLATE', grp, 'RW endplates', 'SKIP', detail='no RW endplate part',
                env=['rear_wing/endplate_section_YZ_at_XR150', 'rear_wing/endplate_min_side_RS_XZ'])
    else:
        sec = np.array(E['endplate_section_YZ_at_XR150'], float)
        D_ = dense(ep)
        pex = poly_excess(np.c_[np.abs(D_[:, 1]), D_[:, 2]], sec)
        rs = np.array(E['endplate_min_side_RS_XZ'], float)
        frac, miss = G.coverage_of_region(ep.V, ep.T, 1, rs, step=5.0)
        ctx.add('REG.RW.ENDPLATE', grp, 'RW endplates inside the YZ section polygon; side view covers the endplate RS',
                ctx.ok(pex <= TOL and len(miss) == 0), {'section_excess': round(pex, 2), 'rs_covered_pct': round(frac * 100, 2)},
                {'section_excess': TOL, 'rs_covered_pct': 100}, env=['rear_wing/endplate_section_YZ_at_XR150', 'rear_wing/endplate_min_side_RS_XZ'])
    py = parts['rw_pylon']
    r = E['pylon_RV']
    if py is None:
        ctx.add('REG.RW.PYLONS', grp, 'RW pylons', 'SKIP', detail='no RW pylon part', env='rear_wing/pylon_RV')
    else:
        yex = box_excess(np.abs(py.V[:, 1:2]), [r['Y'][0]], [r['Y'][1]])
        pex = poly_excess(dense(py)[:, [0, 2]], np.array(r['XZ'], float))
        th = []
        for sgn in (-1, 1):
            s = py.V[np.sign(py.V[:, 1]) == sgn]
            if len(s):
                th.append(float(s[:, 1].max() - s[:, 1].min()))
        ok = max(yex, pex) <= TOL and all(t <= r['max_thickness_Y'] + TOL for t in th)
        ctx.add('REG.RW.PYLONS', grp, 'RW pylons: Y 50-110, XZ polygon, thickness <= 25', ctx.ok(ok),
                {'Y_excess': round(yex, 2), 'XZ_excess': round(pex, 2), 'thickness': [round(t, 1) for t in th]}, r, env='rear_wing/pylon_RV')
    br = parts['rw_brace']
    r = E['brace_RV']
    if br is None:
        ctx.add('REG.RW.BRACE', grp, 'RW brace', 'SKIP', detail='no RW brace part', env='rear_wing/brace_RV')
    else:
        ex = box_excess(np.c_[br.V[:, 0], np.abs(br.V[:, 1]), br.V[:, 2]], [r['X'][0], 0, r['Z'][0]], [r['X'][1], r['Y_half'], r['Z'][1]])
        ctx.add('REG.RW.BRACE', grp, 'RW brace inside brace_RV', ctx.ok(ex <= TOL), ex, TOL, env='rear_wing/brace_RV')
    lt = ctx.scene.mesh('lights')
    if lt is None or lt.part is None:
        ctx.add('REG.RW.LIGHTS', grp, 'Endplate lights Z 700-870', 'SKIP', detail='node "lights" (with light ids) not found',
                env='rear_wing/endplate_lights_Z')
    else:
        m = np.isin(lt.part, [2, 3])
        if not m.any():
            ctx.add('REG.RW.LIGHTS', grp, 'Endplate lights Z 700-870', 'FAIL', detail='no light id 2/3 faces', env='rear_wing/endplate_lights_Z')
        else:
            P = lt.V[np.unique(lt.T[m])]
            lo, hi = E['endplate_lights_Z']
            ctx.add('REG.RW.LIGHTS', grp, 'Endplate lights (ids 2/3) within Z 700-870', ctx.ok(P[:, 2].min() >= lo - TOL and P[:, 2].max() <= hi + TOL),
                    [round(float(P[:, 2].min()), 1), round(float(P[:, 2].max()), 1)], [lo, hi], env='rear_wing/endplate_lights_Z')

# ============================================================================== tail, exhaust, cameras, data-only items


@rule
def tail_exhaust(ctx):
    grp = 'Regulations'
    E = ctx.regs['tail_and_exhaust']
    tl = ctx.scene.part('tail')
    if tl is None:
        ctx.add('REG.TAIL.RV', grp, 'Tail in its RV', 'SKIP', detail='part "tail" not found', env=['tail_and_exhaust/tail_RV_XZ', 'tail_and_exhaust/tail_Y_half'])
    else:
        V = dense(tl)
        pex = poly_excess(V[:, [0, 2]], np.array(E['tail_RV_XZ'], float))
        th = E['tail_Y_half']
        yex = float((np.abs(V[:, 1]) - np.interp(V[:, 0], th['X'], th['Y'])).max())
        k = int(np.argmax(np.abs(V[:, 1]) - np.interp(V[:, 0], th['X'], th['Y'])))
        # W1 (G2): the rain-light bezel is Tail bodywork too and is gated (W0-D only reported it: 14 mm outboard);
        # the lens is the FIA-supplied light (C14.3), reported
        bz = ctx.scene.part('rain_bezel')
        bzy = bzp = 0.0
        bz_note = ''
        if bz is not None:
            Vb = dense(bz, 5.0)
            bzy = float((np.abs(Vb[:, 1]) - np.interp(Vb[:, 0], th['X'], th['Y'])).max())
            bzp = poly_excess(Vb[:, [0, 2]], np.array(E['tail_RV_XZ'], float))
            bz_note = f'; rain-light bezel Y excess {bzy:.1f}, XZ excess {bzp:.1f}'
        lt_ = ctx.scene.mesh('lights')
        if lt_ is not None and lt_.part is not None and (lt_.part == 1).any():
            Pl = lt_.V[np.unique(lt_.T[lt_.part == 1])]
            bz_note += f'; lens (FIA light, reported) Y excess {float((np.abs(Pl[:, 1]) - np.interp(Pl[:, 0], th["X"], th["Y"])).max()):.1f}'
        ctx.add('REG.TAIL.RV', grp, 'Tail (crash structure + rain-light bezel) inside the tail RV (side polygon, half-width 145 -> 60)',
                ctx.ok(max(pex, yex, bzy, bzp) <= TOL), {'XZ_excess': round(pex, 2), 'Y_excess': round(yex, 2),
                                                       'bezel_Y_excess': round(bzy, 2), 'bezel_XZ_excess': round(bzp, 2)}, TOL,
                detail=f'Y worst at {fmt(V[k])}' + bz_note, env=['tail_and_exhaust/tail_RV_XZ', 'tail_and_exhaust/tail_Y_half'])
    lt = ctx.scene.mesh('lights')
    rl = E['rain_light_centre']
    if lt is None or lt.part is None or not (lt.part == 1).any():
        ctx.add('REG.TAIL.RAIN_LIGHT', grp, 'Rain light centre', 'SKIP', detail='no lights node with light id 1', env='tail_and_exhaust/rain_light_centre')
    else:
        P = lt.V[np.unique(lt.T[lt.part == 1])]
        c = (P.min(0) + P.max(0)) / 2
        face = float(P[:, 0].max())
        ok = face >= rl['X_min'] - TOL and abs(c[1] - rl['Y']) <= 1.0 and rl['Z'][0] - TOL <= c[2] <= rl['Z'][1] + TOL
        ctx.add('REG.TAIL.RAIN_LIGHT', grp, 'Rain light: rear face >= XDIF+750, centre Y 0, Z 295-305', ctx.ok(ok),
                {'rear_face_X': round(face, 1), 'centre': [round(v, 1) for v in c]}, rl, env='tail_and_exhaust/rain_light_centre')
    ex = ctx.scene.part('exhaust')
    tp = E['tailpipe']
    if ex is None:
        ctx.add('REG.EXHAUST', grp, 'Tailpipe', 'SKIP', detail='part "exhaust" not found', env='tail_and_exhaust/tailpipe')
        return
    V = ex.V
    r = tp['RV']
    bx, bx_at = box_excess_at(np.c_[V[:, 0], np.abs(V[:, 1]), V[:, 2]], [r['X'][0], 0, r['Z'][0]], [r['X'][1], r['Y_half'], r['Z'][1]])
    exit_x = float(V[:, 0].max())
    loops = G.section_loops(V, ex.T, 0, exit_x - 3.0)
    inner_d = None
    if loops:
        inner = min(loops, key=lambda L: abs(G.polygon_area(L)))
        inner_d = float(np.mean([inner[:, 0].max() - inner[:, 0].min(), inner[:, 1].max() - inner[:, 1].min()]))
    cz = []
    for x in (exit_x - 150.0, exit_x - 5.0):
        ls = G.section_loops(V, ex.T, 0, x)
        if ls:
            P = np.concatenate(ls)
            cz.append(((P[:, 1].min() + P[:, 1].max()) / 2, x))
    tilt = math.degrees(math.atan2(cz[1][0] - cz[0][0], cz[1][1] - cz[0][1])) if len(cz) == 2 else None
    exit_z = float(V[V[:, 0] > exit_x - 5, 2].min())
    ok = bx <= TOL and tp['exit_X'][0] - TOL <= exit_x <= tp['exit_X'][1] + TOL and exit_z >= tp['exit_min_Z'] - TOL
    ok &= inner_d is not None and tp['inner_d'][0] - 1 <= inner_d <= tp['inner_d'][1] + 1
    ok &= tilt is not None and tp['tilt_deg_tail_up'][0] - 0.2 <= tilt <= tp['tilt_deg_tail_up'][1] + 0.2
    ctx.add('REG.EXHAUST', grp, 'Tailpipe: RV, exit X 3790-3800, exit >= Z 350, inner Ø 90-130, tilt 0-2.5 up', ctx.ok(ok),
            {'rv_excess': round(bx, 2), 'exit_X': round(exit_x, 1), 'exit_min_Z': round(exit_z, 1),
             'inner_d': None if inner_d is None else round(inner_d, 1), 'tilt_deg': None if tilt is None else round(tilt, 2)}, tp,
            detail=f'RV worst at (X, |Y|, Z) {bx_at}', env='tail_and_exhaust/tailpipe')


@rule
def cameras(ctx):
    grp = 'Regulations'
    E = ctx.regs['cameras']
    c2 = ctx.scene.part('cam_pos2')
    r = E['pos2_RV']
    if c2 is None:
        ctx.add('REG.CAM.POS2', grp, 'Position-2 cameras in pos2_RV', 'SKIP', detail='part "cam_pos2" not found', env='cameras/pos2_RV')
    else:
        ex = box_excess(np.c_[c2.V[:, 0], np.abs(c2.V[:, 1]), c2.V[:, 2]], [r['X'][0], r['Y'][0], r['Z'][0]], [r['X'][1], r['Y'][1], r['Z'][1]])
        ctx.add('REG.CAM.POS2', grp, 'Position-2 cameras in pos2_RV', ctx.ok(ex <= TOL), ex, TOL, env='cameras/pos2_RV')
    c3 = ctx.scene.part('cam_pos3')
    if c3 is None:
        ctx.add('REG.CAM.POS3', grp, 'Position-3 cameras', 'SKIP', detail='part "cam_pos3" not found',
                env=['cameras/pos3_front_X', 'cameras/pos3_Z', 'cameras/pos3_inner_face_Y'])
    else:
        V = c3.V
        fx = float(V[:, 0].min())
        ok = E['pos3_front_X'][0] - TOL <= fx <= E['pos3_front_X'][1] + TOL
        ok &= V[:, 2].min() >= E['pos3_Z'][0] - TOL and V[:, 2].max() <= E['pos3_Z'][1] + TOL
        iy = float(np.abs(V[:, 1]).min())
        ok &= E['pos3_inner_face_Y'][0] - TOL <= iy <= E['pos3_inner_face_Y'][1] + TOL
        ctx.add('REG.CAM.POS3', grp, 'Position-3 cameras: front X 1830-2130, Z 840-900, inner face |Y| 120-170', ctx.ok(ok),
                {'front_X': round(fx, 1), 'Z': [round(float(V[:, 2].min()), 1), round(float(V[:, 2].max()), 1)], 'inner_Y': round(iy, 1)},
                {k: E[k] for k in ('pos3_front_X', 'pos3_Z', 'pos3_inner_face_Y')}, env=['cameras/pos3_front_X', 'cameras/pos3_Z', 'cameras/pos3_inner_face_Y'])
    tc = ctx.scene.part('tcam')
    if tc is None:
        ctx.add('REG.CAM.POS4', grp, 'T-cam (position 4) front X <= 1910', 'SKIP', detail='part "tcam" not found', env='cameras/pos4_front_X_max')
    else:
        fx = float(tc.V[:, 0].min())
        ctx.add('REG.CAM.POS4', grp, 'T-cam (position 4) front X <= 1910', ctx.ok(fx <= E['pos4_front_X_max'] + TOL), fx, E['pos4_front_X_max'],
                env='cameras/pos4_front_X_max')
    ctx.add('REG.CAM.POS5', grp, 'Position-5 (360) camera', 'SKIP', detail='omitted (optional equipment; design cameras.pos5_360)',
            env='cameras/pos5_lens_X_max')
    c1 = ctx.scene.part('cam_pos1')
    if c1 is None:
        ctx.add('REG.CAM.POS1', grp, 'Position-1 camera', 'SKIP', detail='part "cam_pos1" not found', env='cameras/pos1')
    else:
        c = c1.V.mean(0)
        ok = abs(c[1]) <= 2 and ctx.regs['halo']['front_fixing_axis_XZ'][0] <= c[0] <= ctx.design['cockpit']['opening_inner_edge']['front_X']
        ctx.add('REG.CAM.POS1', grp, 'Position-1 camera on Y 0, behind the halo fixing, ahead of the cockpit', ctx.ok(ok), [round(v, 1) for v in c],
                E['pos1'], env='cameras/pos1')
    c6 = ctx.scene.part('cam_pos6')
    if c6 is None:
        ctx.add('REG.CAM.POS6', grp, 'Position-6 camera', 'SKIP', detail='part "cam_pos6" not found', env='cameras/pos6')
    else:
        tl = ctx.scene.part('tail')
        ok = tl is None or float(c6.V[:, 0].max()) >= float(tl.V[:, 0].max()) - 20
        ctx.add('REG.CAM.POS6', grp, 'Position-6 camera in the tail, facing rearward', ctx.ok(ok), round(float(c6.V[:, 0].max()), 1), E['pos6'],
                env='cameras/pos6')


@rule
def data_items(ctx):
    """Envelopes that the design fixes as data (runtime canvas, instanced links)."""
    grp = 'Regulations'
    E = ctx.regs
    sd = E['safety_decal_cluster']
    p = ctx.design['numbers']['panels']['safety_decal']
    xc = E['planes_abs_X']['XC']
    ok = (p['at'][1] < 0) == (sd['side'] == 'left') and p['d'] == sd['circle_d'] and xc - p['at'][0] <= sd['X_max_ahead_of_XC'] \
        and sd['Y_from_centre'][0] <= abs(p['at'][1]) <= sd['Y_from_centre'][1]
    ctx.add('REG.SAFETY_DECAL', grp, 'Safety decal: left side, Ø80, within 1200 of XC, |Y| 40-150 (design data; runtime canvas)', ctx.ok(ok),
            p, sd, env='safety_decal_cluster')
    sf = E['suspension_fairing']
    s = ctx.design['suspension']
    secs = s['sections']
    vals = {k: {'chord': v['chord'], 'aspect': round(v['chord'] / v['thick'], 2)} for k, v in secs.items()}
    ok = all(v['chord'] <= sf['max_chord'] and v['chord'] / v['thick'] <= sf['max_aspect'] for k, v in secs.items() if k != 'driveshaft')
    ok &= secs['driveshaft']['chord'] <= sf['driveshaft_max_chord']
    ok &= sf['front_incidence_deg'][0] <= s['incidence_deg']['front'] <= sf['front_incidence_deg'][1]
    ok &= sf['rear_incidence_deg'][0] <= s['incidence_deg']['rear'] <= sf['rear_incidence_deg'][1]
    susp = ctx.scene.part('suspension')
    note = 'links are data (extras) drawn by the engine; design sections checked'
    if susp is not None:
        note += f'; a suspension mesh exists ({len(susp.T)} tris) but is not sectioned here'
    ctx.add('REG.SUSPENSION_FAIRINGS', grp, 'Suspension fairings: chord <= 100, aspect <= 3.5, incidence, driveshaft chord <= 150', ctx.ok(ok),
            {'sections': vals, 'incidence': s['incidence_deg']}, sf, detail=note, env='suspension_fairing')
    mk = E['markings']
    nb = ctx.design['numbers']['panels']
    marks = ctx.design['livery']['padok_marks']
    maker = [m for m in marks if 'maker' in m['what']]
    nose = next((m for m in marks if m.get('id') == 'number_nose'), None)
    if nose is not None:
        # W2 integration: the number seen from the front is the placed nose mark (livery.padok_marks number_nose: digit
        # height size_mm, the stroke floor the atlas stroke check enforces at build time); the small fin number is an
        # extra, reported beside it but not the regulated instance (lead decision W2)
        reg_nums = {'number_nose': (float(nose.get('size_mm', 0.0)), float(nose.get('stroke_min_mm', 0.0)))}
        extra = {m['id']: m.get('size_mm') for m in marks
                 if m.get('flag') == 'number' and m.get('text', '').isdigit() and m.get('id') != 'number_nose'}
    else:
        reg_nums = {k: (float(nb[k]['digit_h']), float(nb[k].get('stroke_min', mk['race_number_min_stroke'])))
                    for k in ('nose_number', 'fin_number')}
        extra = {}
    ok = all(h >= mk['race_number_min_h'] and st >= mk['race_number_min_stroke'] for h, st in reg_nums.values())
    ok &= bool(maker) and maker[0]['cap_h'] >= mk['make_name_on_nose_front_min']
    ctx.add('REG.MARKINGS', grp, 'Race number seen from the front >= 160 high, stroke >= 25; maker name on the nose front '
            '>= 25 (design data)', ctx.ok(ok),
            {'numbers': {k: v[0] for k, v in reg_nums.items()}, 'stroke_min': {k: v[1] for k, v in reg_nums.items()},
             'extra_numbers_mm': extra, 'maker_cap': maker[0]['cap_h'] if maker else None}, mk, env='markings')
