# SPDX-License-Identifier: GPL-3.0-or-later
"""Floor rules of the P26 validator, wave 1 (G3): C3.5 / C3.6 beyond the W0 box checks (validate_regs.floor).

The floor appendix's reference volumes and surfaces are numbers in regs['floor'] (regs_layout.py); p26/floor_geom.py
rebuilds the volumes. Every rule here reports its clause ids (regs['clauses'], C3.5.* / C3.6.*):

  REG.FLOOR.BODY_RV        Main Floor + corner vertices inside the union of their volumes      C3.5.body_rv
  REG.FLOOR.FOOT_PLAN      floor-foot vertices inside the RV-FLOOR-FOOT plan                   C3.5.foot
  REG.FLOOR.CORNER_RV      the curled corner inside RV-FLOOR-CORNER                            C3.5.corner
  REG.FLOOR.SIDEWALL_RV    the tunnel walls inside RV-FLOOR-SIDEWALL (or the floor body)       C3.5.sidewall
  REG.FLOOR.BIB_PLAN / BOARD_PLAN / LED_PLAN   the RV polygons (and top planes / sheets)      C3.5.bib / boards / led
  REG.FLOOR.BODY_RS        RS-FLOOR-BODY hidden from below by the floor bodywork               C3.5.body_rs
  REG.FLOOR.FOOT_RS        RS-FLOOR-FOOT hidden from above by the foot                         C3.5.foot_rs
  REG.FLOOR.BOARD_RS       RS-FLOOR-BOARD hidden in side view                                  C3.5.board_rs
  REG.FLOOR.SIDEWALL_RS    RS-FLOOR-SIDEWALL hidden in side view by the Main Floor             C3.5.sidewall
  REG.FLOOR.BOARD_INWASH   side-seen board faces aft of XF 825: +X normal, >= 15 deg to X      C3.5.board_inwash
  REG.FLOOR.BOARD_SECTIONS <= 3 board sections in any X-, Y-, Z-plane (per side)               C3.5.board_sections
  REG.FLOOR.LED_THICKNESS  >= 4 mm above Z 60 (rays along the inward normal, per shell)        C3.5.led_thickness
  REG.FLOOR.LED_REAR       the LED hidden from the rear by floor bodywork ahead of XF 1500     C3.5.led_rear
  REG.FLOOR.PLANK_RV       plank inside RV-PLANK and reaching its outline (+-0.5 conformity)   C3.6.plank_rv
  REG.FLOOR.PLANK_HOLES    hole positions per C3.6 c                                            C3.6.holes
  REG.DIFFUSER.FENCE_SHAPE fence box, Y-plane sections, trailing tangents                      C3.5.fence_shape
  REG.FLOOR.WINGLET        (soft) winglet fitted near its rotation axis; its RV is FIA CAD      C3.5.winglet

"Visible from the side / below / above / the rear" is evaluated with rays along the view axis against the meshes the
clause names (occluders from other groups are ignored: the regulation asks what the floor bodywork itself hides).
"""
import math

import numpy as np
from mathutils import Vector

import floor_geom as FG
import validate_scene as VS
from validate_clauses import count_sections
from validate_regs import TOL, dense, fmt, point_inside

GRP = 'Regulations'
RULES = []


def rule(fn):
    RULES.append(fn)
    return fn


def _parts(ctx, keys):
    return VS.merge([ctx.scene.part(k) for k in keys], '+'.join(keys))


def _skip(ctx, rid, title, why, env=(), clauses=()):
    ctx.add(rid, GRP, title, 'SKIP', detail=why, env=env, clauses=clauses)


def _worst(e, P):
    k = int(np.argmax(e)) if len(e) else 0
    return (float(e[k]) if len(e) else 0.0), (fmt(P[k]) if len(e) else '')


def _grid_in_poly(poly, step):
    Q = np.asarray(poly, float)
    lo, hi = Q.min(0), Q.max(0)
    xs = np.arange(lo[0] + step / 2, hi[0], step)
    ys = np.arange(lo[1] + step / 2, hi[1], step)
    G = np.array([(x, y) for x in xs for y in ys])
    if not len(G):
        return G
    return G[FG.poly_contains(Q, G) & (FG.poly_distance(Q, G) > 1.0)]


def _ray_cover(md, origins, direction, max_dist, accept):
    """Fraction of rays hitting md (first hit), and the rays that miss / hit where accept(hit) is False."""
    if md is None:
        return 0, list(map(tuple, origins))
    bvh = md.bvh()
    d = Vector(direction).normalized()
    bad = []
    for o in origins:
        loc, _n, _i, _dist = bvh.ray_cast(Vector(o), d, max_dist)
        if loc is None or not accept(np.array(loc)):
            bad.append(tuple(round(float(v)) for v in o))
    return len(origins), bad


def _shells(md):
    lab = md.labels()
    return [md.subset(lab == k, f'{md.name}#{k}') for k in np.unique(lab)]


def _union_regions(loops, step=1.0):
    """Connected regions of the union of closed 2D loops, rasterised at `step` mm (4-connected). The shared
    count_sections() merges loops that touch or nest; the floor boards' shells CROSS each other (the vane runs through
    both boards), and a component's section is the union of its shells."""
    if not loops:
        return 0
    lo = np.min([L.min(0) for L in loops], axis=0) - step
    hi = np.max([L.max(0) for L in loops], axis=0) + step
    xs = np.arange(lo[0], hi[0] + step, step)
    ys = np.arange(lo[1], hi[1] + step, step)
    G = np.stack(np.meshgrid(xs, ys, indexing='ij'), axis=2).reshape(-1, 2)
    inside = np.zeros(len(G), bool)
    for L in loops:
        inside |= FG.poly_contains(L, G)
    grid = inside.reshape(len(xs), len(ys))
    parent = {}

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    for i, j in zip(*np.nonzero(grid)):
        parent[(i, j)] = (i, j)
        for nb in ((i - 1, j), (i, j - 1)):
            if nb in parent:
                ra, rb = find((i, j)), find(nb)
                if ra != rb:
                    parent[ra] = rb
    return len({find(k) for k in parent})


def _max_regions(md, axis, values, keep=None):
    worst, at = 0, None
    for v in values:
        loops = [lp['pts'] for lp in md.slice(axis, float(v)) if lp['closed'] and len(lp['pts']) >= 3]
        if keep is not None:
            loops = [L for L in loops if keep(L)]
        k = _union_regions(loops)
        if k > worst:
            worst, at = k, float(v)
    return worst, at


# ============================================================================== volumes
@rule
def floor_volumes(ctx):
    E = ctx.regs['floor']
    if 'floor_body_RV' not in E:
        _skip(ctx, 'REG.FLOOR.BODY_RV', 'Floor Body in RV-FLOOR-BODY', 'regs JSON has no floor_body_RV (re-run regs_layout.py)')
        return
    main = _parts(ctx, ('floor', 'floor_foot', 'diffuser', 'floor_sidewall'))
    if main is None:
        _skip(ctx, 'REG.FLOOR.BODY_RV', 'Floor Body in RV-FLOOR-BODY', 'no floor parts', clauses=['C3.5.body_rv'])
    else:
        P = dense(main, 20.0)
        e = FG.main_floor_excess(E, P)
        ex, at = _worst(e, P)
        ctx.add('REG.FLOOR.BODY_RV', GRP, 'Main Floor (plate, keel, diffuser roof, tunnel walls, feet) inside RV-FLOOR-BODY '
                'u RV-FLOOR-FOOT u RV-FLOOR-CORNER u RV-FLOOR-SIDEWALL (appendix construction)', ctx.ok(ex <= TOL),
                round(ex, 2), TOL, detail=f'{len(P)} points (vertices + edge samples every 20 mm); worst at {at}',
                env=['floor/floor_body_RV'], clauses=['C3.5.body_rv'])
    ft = ctx.scene.part('floor_foot')
    if ft is None:
        _skip(ctx, 'REG.FLOOR.FOOT_PLAN', 'Floor foot plan', 'part "floor_foot" not found', env='floor/floor_foot_RV_plan',
              clauses=['C3.5.foot'])
    else:
        P = dense(ft, 20.0)
        ex, at = _worst(FG.prism_excess(E['floor_foot_RV_plan'], P), P)
        ctx.add('REG.FLOOR.FOOT_PLAN', GRP, 'Floor Foot inside the RV-FLOOR-FOOT plan polygon, Z 50-100', ctx.ok(ex <= TOL),
                round(ex, 2), TOL, detail=f'worst at {at}', env='floor/floor_foot_RV_plan', clauses=['C3.5.foot'])
    fl = ctx.scene.part('floor')
    cr = E['floor_corner_RV_plan']
    if fl is None:
        _skip(ctx, 'REG.FLOOR.CORNER_RV', 'Floor corner', 'part "floor" not found', env='floor/floor_corner_RV_plan',
              clauses=['C3.5.corner'])
    else:
        P = dense(fl, 20.0)
        inside_plan = FG.poly_contains(cr['plan_XY'], np.c_[P[:, 0], np.abs(P[:, 1])])
        body_e = FG.floor_body_excess(E['floor_body_RV'], P)
        # corner vertices: in the corner's plan and not already legal as floor body
        sel = inside_plan & (body_e > TOL)
        Q = P[sel]
        ex, at = _worst(FG.prism_excess(cr, Q), Q) if len(Q) else (0.0, '')
        ctx.add('REG.FLOOR.CORNER_RV', GRP, 'Floor Corner (the curled plate outboard of the corner line, X 2575-3065) inside '
                'RV-FLOOR-CORNER: Z 50-85, inboard of the edge plane', ctx.ok(ex <= TOL), round(ex, 2), TOL,
                detail=f'{int(sel.sum())} corner points beyond the floor body volume; worst at {at}; top Z '
                       f'{float(P[inside_plan, 2].max()) if inside_plan.any() else 0:.1f}',
                env='floor/floor_corner_RV_plan', clauses=['C3.5.corner'])
    sw = ctx.scene.part('floor_sidewall')
    if sw is None:
        _skip(ctx, 'REG.FLOOR.SIDEWALL_RV', 'Floor sidewall', 'part "floor_sidewall" not found',
              env='floor/floor_sidewall_RV_plan', clauses=['C3.5.sidewall'])
    else:
        P = dense(sw, 20.0)
        e = np.minimum(FG.prism_excess(E['floor_sidewall_RV_plan'], P), FG.floor_body_excess(E['floor_body_RV'], P))
        ex, at = _worst(e, P)
        ctx.add('REG.FLOOR.SIDEWALL_RV', GRP, 'Tunnel walls inside RV-FLOOR-SIDEWALL (aft of XR -335) or the floor body '
                '(ahead of it)', ctx.ok(ex <= TOL), round(ex, 2), TOL, detail=f'worst at {at}',
                env='floor/floor_sidewall_RV_plan', clauses=['C3.5.sidewall'])
    for key, rid, env, cl, title in (
            ('bib', 'REG.FLOOR.BIB_PLAN', 'bib_RV_plan', 'C3.5.bib', 'Floor Bib inside the RV-FLOOR-BIB plan, Z 0-50'),
            ('wake_boards', 'REG.FLOOR.BOARD_PLAN', 'floor_board_RV_plan', 'C3.5.boards',
             'Floor Boards inside the RV-FLOOR-BOARD plan band, Z 70-450, under its top plane'),
            ('floor_le_device', 'REG.FLOOR.LED_PLAN', 'led_RV_plan', 'C3.5.led',
             'Floor LED inside RV-FLOOR-LED, under the edge sheet')):
        md = ctx.scene.part(key)
        if md is None:
            _skip(ctx, rid, title, f'part "{key}" not found', env=f'floor/{env}', clauses=[cl])
            continue
        P = dense(md, 15.0)
        ex, at = _worst(FG.prism_excess(E[env], P), P)
        ctx.add(rid, GRP, title, ctx.ok(ex <= TOL), round(ex, 2), TOL, detail=f'worst at {at}', env=f'floor/{env}',
                clauses=[cl])


# ============================================================================== reference surfaces (rays)
@rule
def floor_surfaces(ctx):
    E = ctx.regs['floor']
    if 'RS_floor_body_XY' not in E:
        return
    body = _parts(ctx, ('floor', 'floor_foot', 'bib', 'diffuser', 'floor_sidewall', 'diffuser_fences', 'wake_boards',
                        'floor_le_device'))
    # RS-FLOOR-BODY (plane Z 450) from below: every sample is hidden by floor bodywork under Z 450 (the plank is not
    # floor bodywork: it is ignored)
    rs = FG.sym(E['RS_floor_body_XY'])
    G = _grid_in_poly(rs, 40.0)
    n, bad = _ray_cover(body, [(x, y, -500.0) for x, y in G], (0, 0, 1), 950.0, lambda h: h[2] <= 450.0)
    ctx.add('REG.FLOOR.BODY_RS', GRP, 'RS-FLOOR-BODY (Z 450) hidden from below by the Floor Bodywork Assembly',
            ctx.ok(n > 0 and not bad), {'rays': n, 'uncovered': len(bad), 'e.g.': bad[:4]}, 0, unit='rays',
            env='floor/RS_floor_body_XY', clauses=['C3.5.body_rs'])
    # RS-FLOOR-FOOT (plane Z 50) from above: the foot (Main Floor) covers it
    foot = _parts(ctx, ('floor_foot', 'floor'))
    pts = []
    for side in (1, -1):
        for x, y in _grid_in_poly(E['RS_floor_foot_XY'], 20.0):
            pts.append((x, side * y, 1000.0))
    n, bad = _ray_cover(foot, pts, (0, 0, -1), 960.0, lambda h: h[2] >= 49.5)
    ctx.add('REG.FLOOR.FOOT_RS', GRP, 'RS-FLOOR-FOOT (Z 50) hidden from above by the floor foot', ctx.ok(n > 0 and not bad),
            {'rays': n, 'uncovered': len(bad), 'e.g.': bad[:4]}, 0, unit='rays', env='floor/RS_floor_foot_XY',
            clauses=['C3.5.foot_rs'])
    # RS-FLOOR-BOARD (plane Y 600) in side view: floor bodywork outboard of Y 600 hides it (both sides)
    rb = E['RS_floor_board_XZ']
    pts = []
    for side in (1, -1):
        for x, z in _grid_in_poly(rb['XZ'], 15.0):
            pts.append(((x, side * 2000.0, z), side))
    bad, n = [], 0
    bvh = body.bvh() if body is not None else None
    for o, side in pts:
        n += 1
        loc = bvh.ray_cast(Vector(o), Vector((0, -side, 0)), 2000.0)[0] if bvh else None
        if loc is None or side * loc[1] < rb['Y'] - 1e-6:
            bad.append((round(o[0]), round(o[2]), side))
    ctx.add('REG.FLOOR.BOARD_RS', GRP, 'RS-FLOOR-BOARD (Y 600) hidden in side view by the Floor Bodywork', ctx.ok(n > 0 and not bad),
            {'rays': n, 'uncovered': len(bad), 'e.g.': bad[:4]}, 0, unit='rays', env='floor/RS_floor_board_XZ',
            clauses=['C3.5.board_rs'])
    # RS-FLOOR-SIDEWALL (plane Y 325) in side view: the Main Floor (body, foot, sidewall) hides it
    mf = _parts(ctx, ('floor', 'floor_foot', 'diffuser', 'floor_sidewall'))
    rw = E['RS_floor_sidewall_XZ']
    bad, n = [], 0
    bvh = mf.bvh() if mf is not None else None
    for side in (1, -1):
        for x, z in _grid_in_poly(rw['XZ'], 12.0):
            n += 1
            loc = bvh.ray_cast(Vector((x, side * 2000.0, z)), Vector((0, -side, 0)), 2000.0)[0] if bvh else None
            if loc is None or side * loc[1] < rw['Y'] - 1e-6:
                bad.append((round(x), round(z), side))
    ctx.add('REG.FLOOR.SIDEWALL_RS', GRP, 'RS-FLOOR-SIDEWALL (Y 325) hidden in side view by the Main Floor',
            ctx.ok(n > 0 and not bad), {'rays': n, 'uncovered': len(bad), 'e.g.': bad[:4]}, 0, unit='rays',
            env='floor/RS_floor_sidewall_XZ', clauses=['C3.5.sidewall'])


# ============================================================================== boards
@rule
def floor_boards(ctx):
    E = ctx.regs['floor']
    br = E.get('board_rules')
    wb = ctx.scene.part('wake_boards')
    if br is None or wb is None:
        for rid, cl in (('REG.FLOOR.BOARD_INWASH', 'C3.5.board_inwash'), ('REG.FLOOR.BOARD_SECTIONS', 'C3.5.board_sections')):
            _skip(ctx, rid, rid, 'no board_rules in the regs JSON or no "wake_boards" part', env='floor/board_rules',
                  clauses=[cl])
        return
    # boards = the tall shells; the horizontal vane between them is hidden from the side by the main board
    boards = [s for s in _shells(wb) if np.ptp(s.V[:, 2]) > 100.0]
    md = VS.merge(boards, 'boards')
    tri = md.V[md.T]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    ln = np.linalg.norm(n, axis=1)
    ok_area = ln > 1e-9
    n = n[ok_area] / ln[ok_area, None]
    c = tri[ok_area].mean(axis=1)
    side = np.sign(c[:, 1])
    seen = (side * n[:, 1] > 0.2) & (np.abs(n[:, 2]) < 0.7) & (c[:, 0] > br['side_visible_from_X'])
    # the design's exemption points (C3.5 board e): up to three, ahead of XF 1100, >= 50 apart; right side, mirrored
    ex_pts = []
    for b in (ctx.design.get('floor', {}).get('boards', {}) or {}).values():
        if isinstance(b, dict):
            ex_pts += [tuple(p) for p in b.get('inwash_exempt_points', [])]
    ex_ok = len(ex_pts) <= br['exempt_points_max'] and all(p[0] < br['exempt_forward_of_X'] for p in ex_pts) and \
        all(math.dist(a, b) >= br['exempt_min_spacing'] for i, a in enumerate(ex_pts) for b in ex_pts[i + 1:])
    exempt = np.zeros(len(c), bool)
    for p in ex_pts:
        for s in (1, -1):
            exempt |= np.linalg.norm(c - np.array([p[0], s * p[1], p[2]]), axis=1) <= br['exempt_r']
    chk = seen & ~exempt
    ang = np.degrees(np.arctan2(n[:, 0], side * n[:, 1]))  # angle of the face's tangent to X (+ = normal has +X)
    if chk.any():
        k = int(np.argmin(np.where(chk, ang, np.inf)))
        worst = float(ang[k])
        at = fmt(c[k])
    else:
        worst, at = float('nan'), ''
    ok = ex_ok and chk.any() and worst >= br['min_deg'] - 0.25
    ctx.add('REG.FLOOR.BOARD_INWASH', GRP, 'Floor Board faces seen from the side aft of XF 825: normal with +X and >= 15 deg '
            'to X (C3.5 board c, e)', ctx.ok(ok), round(worst, 2) if not math.isnan(worst) else None, br['min_deg'],
            unit='deg', detail=f'{int(chk.sum())} side-seen faces checked, {int((seen & exempt).sum())} exempt within '
                               f'{br["exempt_r"]} mm of {len(ex_pts)} design point(s) {ex_pts}'
                               f'{"" if ex_ok else " (exemption points break the rule: count / position / spacing)"}; '
                               f'worst at {at}',
            env='floor/board_rules', clauses=['C3.5.board_inwash'])
    worst_n, where = 0, ''
    right = wb.subset(wb.V[wb.T].mean(axis=1)[:, 1] > 0, 'wb_R')
    # Z-planes from Z 100 up: board material inside the Main Floor (the foot / pad top is <= 98) is discarded (C3.5
    # assembly j), so lower planes would count buried fragments
    for axis, values in ((0, np.arange(650.0, 1351.0, 15.0)), (2, np.arange(100.0, 451.0, 12.0))):
        k, at = _max_regions(right, axis, values)
        if k > worst_n:
            worst_n, where = k, f"{'XYZ'[axis]} {at:.0f}"
    k, at = _max_regions(right, 1, np.arange(705.0, 892.0, 4.0))
    if k > worst_n:
        worst_n, where = k, f'Y {at:.0f}'
    ctx.add('REG.FLOOR.BOARD_SECTIONS', GRP, 'Floor Boards (one side): <= 3 sections in any X-, Y- and Z-plane',
            ctx.ok(worst_n <= br['max_sections']), worst_n, br['max_sections'], unit='sections', detail=f'worst at {where}',
            env='floor/board_rules', clauses=['C3.5.board_sections'])


# ============================================================================== leading-edge device
@rule
def floor_led(ctx):
    E = ctx.regs['floor']
    lr = E.get('led_rules')
    led = ctx.scene.part('floor_le_device')
    if lr is None or led is None:
        for rid, cl in (('REG.FLOOR.LED_THICKNESS', 'C3.5.led_thickness'), ('REG.FLOOR.LED_REAR', 'C3.5.led_rear')):
            _skip(ctx, rid, rid, 'no led_rules or no "floor_le_device" part', env='floor/led_rules', clauses=[cl])
        return
    thin, where, nchk = math.inf, '', 0
    for sh in _shells(led):
        bvh = sh.bvh()
        tri = sh.V[sh.T]
        nn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        ln = np.linalg.norm(nn, axis=1)
        for k in np.nonzero(ln > 1e-6)[0]:
            cc = tri[k].mean(axis=0)
            if cc[2] <= lr['thickness_above_Z']:
                continue
            d = -nn[k] / ln[k]
            o = Vector(cc + d * 0.01)
            loc, _n, _i, dist = bvh.ray_cast(o, Vector(d), 200.0)
            nchk += 1
            if loc is not None and dist + 0.01 < thin:
                thin, where = dist + 0.01, fmt(cc)
    ctx.add('REG.FLOOR.LED_THICKNESS', GRP, 'Floor LED >= 4 mm thick above Z 60 (along the inward normal, per shell)',
            ctx.ok(nchk > 0 and thin >= lr['min_thickness'] - 0.05), round(thin, 2) if thin < math.inf else None,
            lr['min_thickness'], detail=f'{nchk} faces; thinnest at {where}', env='floor/led_rules',
            clauses=['C3.5.led_thickness'])
    others = _parts(ctx, ('floor', 'floor_foot', 'wake_boards', 'bib'))
    x_lim = lr['hidden_from_rear_ahead_of_X']
    bad, n, buried = [], 0, 0
    bvh = others.bvh() if others is not None else None
    plate = ctx.scene.part('floor')
    for p in dense(led, 10.0):
        if plate is not None and point_inside(plate, tuple(p), direction=(0, 0, 1.0)):
            buried += 1  # inside the floor plate (the end plates' buried feet): not a surface anyone sees
            continue
        n += 1
        loc = bvh.ray_cast(Vector((p[0] + 0.05, p[1], p[2])), Vector((1, 0, 0)), x_lim - p[0])[0] if bvh else None
        if loc is None:
            bad.append(fmt(p))
    ctx.add('REG.FLOOR.LED_REAR', GRP, 'Floor LED hidden from the rear by Floor Bodywork ahead of XF 1500 (C3.5 assembly q)',
            ctx.ok(n > 0 and not bad), {'points': n, 'seen': len(bad), 'buried_skipped': buried, 'e.g.': bad[:4]}, 0,
            unit='points',
            env='floor/led_rules', clauses=['C3.5.led_rear'])


# ============================================================================== plank
@rule
def floor_plank(ctx):
    E = ctx.regs['floor']
    pr, ph = E.get('plank_RV'), E.get('plank_holes')
    pk = ctx.scene.part('plank')
    if pr is None or pk is None:
        for rid, cl, env in (('REG.FLOOR.PLANK_RV', 'C3.6.plank_rv', 'floor/plank_RV'),
                             ('REG.FLOOR.PLANK_HOLES', 'C3.6.holes', 'floor/plank_holes')):
            _skip(ctx, rid, rid, 'no plank_RV in the regs JSON or no "plank" part', env=env, clauses=[cl])
        return
    half = [tuple(p) for p in pr['plan_XY']]
    fil = FG.fillet_polygon(half, {int(k): float(v) for k, v in pr['fillets'].items()}, seg_deg=0.25)
    poly = np.vstack([fil, fil[::-1][1:-1] * np.array([1.0, -1.0])])
    V = pk.V
    e_plan = FG.poly_excess(poly, V[:, :2])
    z0, z1 = pr['Z']
    e_z = np.maximum(z0 - V[:, 2], V[:, 2] - z1).clip(0.0)
    # lower-edge chamfers: the bottom face (Z z0) sits >= chamfer width inside the outline, >= the rear chamfer's length
    # ahead of the rear edge
    ch_h, ch_w = pr['chamfer_lower']
    rh, rw = pr['chamfer_rear']
    x_rear = max(p[0] for p in half)
    low = V[:, 2] < z0 + 0.5
    d_in = FG.poly_distance(poly, V[:, :2])
    e_ch = np.where(low, (ch_w - d_in).clip(0.0), 0.0)
    e_rear = np.where(low, (V[:, 0] - (x_rear - rw)).clip(0.0), 0.0)
    ex = float(max(e_plan.max(), e_z.max(), e_ch.max(), e_rear.max()))
    e_all = np.maximum.reduce([e_plan, e_z, e_ch, e_rear])
    k_w = int(np.argmax(e_all))
    worst_kind = ['plan', 'Z', 'side chamfer', 'rear chamfer'][int(np.argmax([e_plan[k_w], e_z[k_w], e_ch[k_w], e_rear[k_w]]))]
    # conformity: the plank reaches the RV outline (samples 1.5 mm inside it, 2 mm under the top, are inside the plank)
    Pp = np.vstack([poly, poly[:1]])
    L = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(Pp, axis=0), axis=1))])
    ts = np.arange(0.0, L[-1], 40.0)
    B = np.c_[np.interp(ts, L, Pp[:, 0]), np.interp(ts, L, Pp[:, 1])]
    Tn = np.c_[np.interp(ts + 0.5, L, Pp[:, 0]) - np.interp(ts - 0.5, L, Pp[:, 0]),
               np.interp(ts + 0.5, L, Pp[:, 1]) - np.interp(ts - 0.5, L, Pp[:, 1])]
    Nn = np.c_[-Tn[:, 1], Tn[:, 0]] / np.maximum(np.linalg.norm(Tn, axis=1), 1e-9)[:, None]
    miss = []
    for q2, nv in zip(B, Nn):
        for sgn in (1.0, -1.0):
            q = q2 + sgn * 1.5 * nv
            if FG.poly_contains(poly, q[None, :])[0] and FG.poly_distance(poly, q[None, :])[0] > 1.0:
                if not point_inside(pk, (q[0], q[1], z1 - 2.0), direction=(0, 0, 1.0)):
                    miss.append(fmt((q[0], q[1], z1 - 2.0)))
                break
    ctx.add('REG.FLOOR.PLANK_RV', GRP, 'Plank inside RV-PLANK (R25 / R2000 fillets, 6 x 12 lower chamfers, 6 x 100 at the '
            'rear) and reaching its outline (C3.6 b: +-0.5)', ctx.ok(ex <= pr['tol'] and not miss),
            {'excess': round(ex, 2), 'outline_samples_missed': len(miss), 'e.g.': miss[:3]}, {'excess': pr['tol'], 'missed': 0},
            detail=f'worst ({worst_kind}) at {fmt(V[k_w])}',
            env='floor/plank_RV', clauses=['C3.6.plank_rv'])
    holes = [float(x) for x in ctx.design['floor']['plank']['holes']['X']]
    d = float(ctx.design['floor']['plank']['holes']['d'])
    rng = ph['X_ranges']
    placed = len(holes) == len(rng) and all(lo - 0.5 <= x <= hi + 0.5 for x, (lo, hi) in zip(sorted(holes), rng))
    rear_ok = max(holes) <= ph['rearmost_X_max'] + 0.5
    open_ = 0
    for x in holes:
        loc = pk.bvh().ray_cast(Vector((x, 0.0, -30.0)), Vector((0, 0, 1.0)), 29.0)[0]
        open_ += loc is None
    ctx.add('REG.FLOOR.PLANK_HOLES', GRP, 'Plank holes: three D34 on Y 0 at XF 500, XC -800..-600, XPU 470..630, rearmost '
            'ahead of XR -500, open', ctx.ok(placed and rear_ok and abs(d - ph['d']) < 0.01 and open_ == len(holes)),
            {'X': holes, 'd': d, 'open': open_}, {'X_ranges': rng, 'd': ph['d'], 'rearmost_max': ph['rearmost_X_max']},
            env='floor/plank_holes', clauses=['C3.6.holes'])


# ============================================================================== diffuser fences, winglet
@rule
def diffuser_fence_shape(ctx):
    E = ctx.regs['floor']
    fr = E.get('fence_rules')
    fe = ctx.scene.part('diffuser_fences')
    if fr is None or fe is None:
        _skip(ctx, 'REG.DIFFUSER.FENCE_SHAPE', 'Fence shape', 'no fence_rules or no "diffuser_fences" part',
              env='floor/fence_rules', clauses=['C3.5.fence_shape'])
        return
    box = np.array(fr['box'], float)
    # C3.5 assembly i: fence material above the Main Floor is discarded, so a Z-section of the fence ends where the
    # roof's underside comes down to it (the ramp: x_cut(z)); the cut is a lateral line, not a side-seen tangent
    law = FG.roof_law(ctx.design['diffuser']) if 'diffuser' in ctx.design else None

    def x_cut(z):
        if law is None:
            return -math.inf
        return law.x0 + (z - law.z0) / law.slope if z > law.z0 else -math.inf

    worst_box, worst_ysec, worst_tan, where = 0.0, 0, 0.0, ''
    shells = _shells(fe)
    for sh in shells:
        ext = np.ptp(sh.V, axis=0)
        worst_box = max(worst_box, float((ext - box).max()))
        y0, y1 = sh.V[:, 1].min(), sh.V[:, 1].max()
        k, _at = count_sections(sh, 1, np.arange(y0 + 0.25, y1, 1.0))
        worst_ysec = max(worst_ysec, k)
        z0, z1 = sh.V[:, 2].min(), sh.V[:, 2].max()
        for z in np.linspace(z0 + 4.0, z1 - 4.0, 6):
            for lp in sh.slice(2, float(z)):
                if not lp['closed'] or len(lp['pts']) < 3:
                    continue
                P = lp['pts']  # (X, Y)
                xr = P[:, 0].max()
                Q = np.roll(P, -1, axis=0)
                xc = x_cut(z) + 1.0
                win = (P[:, 0] >= max(xr - fr['trailing_len'], xc)) & (Q[:, 0] >= max(xr - fr['trailing_len'], xc))
                dv = Q - P
                L = np.linalg.norm(dv, axis=1)
                ok_len = L > 1e-6
                nrm_y = np.abs(dv[:, 0]) / np.maximum(L, 1e-12)  # |normal_y| of the segment's normal (-dy, dx)/L
                seen = win & ok_len & (nrm_y > 0.26)
                if seen.any():
                    tan = np.degrees(np.arctan2(np.abs(dv[seen, 1]), np.abs(dv[seen, 0])))
                    t = float(tan.max())
                    if t > worst_tan:
                        worst_tan, where = t, f'Z {z:.0f}, near X {xr:.0f}'
    ok = worst_box <= TOL and worst_ysec <= fr['max_Y_sections'] and worst_tan <= fr['trailing_max_deg'] + 0.05
    ctx.add('REG.DIFFUSER.FENCE_SHAPE', GRP, 'Floor Fences: inside a [450, 40, 200] box, <= 2 sections in any Y-plane, side-seen '
            'tangents within 5 deg of X over the last 100 mm (C3.5 fence a i, c, d)', ctx.ok(ok),
            {'fences': len(shells), 'box_excess': round(worst_box, 2), 'max_Y_sections': worst_ysec,
             'max_trailing_tangent_deg': round(worst_tan, 2)},
            {'box': fr['box'], 'Y_sections': fr['max_Y_sections'], 'deg': fr['trailing_max_deg']}, detail=where,
            env='floor/fence_rules', clauses=['C3.5.fence_shape'])


@rule
def floor_winglet(ctx):
    E = ctx.regs['floor']
    fw = E.get('floor_winglet')
    wg = ctx.scene.part('floor_winglet')
    if fw is None or wg is None:
        ctx.add('REG.FLOOR.WINGLET', GRP, 'Floor Winglet fitted', 'WARN' if fw is not None else 'SKIP',
                detail='no "floor_winglet" part (C3.5: the winglet must be fitted)' if fw is not None else 'no regs data',
                soft=True, env='floor/floor_winglet', clauses=['C3.5.winglet'])
        return
    ax, az = fw['rotation_axis_XZ']
    worst_d, inboard = 0.0, 0.0
    for sh in _shells(wg):
        cmid = sh.V.mean(axis=0)
        worst_d = max(worst_d, math.hypot(cmid[0] - ax, cmid[2] - az))
        inboard = max(inboard, 345.0 - float(np.abs(sh.V[:, 1]).min()))
    ok = worst_d <= 250.0 and inboard <= 12.0
    ctx.add('REG.FLOOR.WINGLET', GRP, 'Floor Winglet fitted outboard of the sidewall, near its rotation axis [XR 295, Z 200] '
            '(its RV / RS are FIA CAD: not checked)', ctx.ok(ok, soft=True),
            {'shells': len(_shells(wg)), 'centre_to_axis_mm': round(worst_d, 1), 'root_inboard_of_Y345_mm': round(inboard, 1)},
            {'centre_to_axis_mm': 250, 'root_inboard_mm': 12}, soft=True, env='floor/floor_winglet', clauses=['C3.5.winglet'])
