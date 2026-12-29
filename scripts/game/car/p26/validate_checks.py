# SPDX-License-Identifier: GPL-3.0-or-later
"""Non-regulation groups of the P26 validator (spec §5.5): steering and heave, mesh, game frame / contract,
budgets and the palette parts that need only data."""
import json
import math
import os
import re

import numpy as np
from mathutils import Vector, bvhtree

import validate_geom as G
import validate_scene as VS

CHECKS = []
S_GAME = VS.S_DESIGN  # game metres per real mm


def check(fn):
    CHECKS.append(fn)
    return fn

# ============================================================================== steering and heave


def kingpin(design, side):
    links = {n: (np.array(i, float), np.array(o, float)) for n, i, o, _s in design['suspension']['links_right_side']['front']}
    up, lo = links['uwb_f'][1].copy(), links['lwb_f'][1].copy()
    if side < 0:
        up[1], lo[1] = -up[1], -lo[1]
    return lo, up - lo


def bvh_of(V, T):
    return bvhtree.BVHTree.FromPolygons([Vector(v) for v in V], [tuple(int(i) for i in t) for t in T], all_triangles=True)


def min_distance(points, bvh, limit):
    best, where = math.inf, None
    for p in points:
        loc, _n, _i, d = bvh.find_nearest(Vector(p), limit)
        if loc is not None and d < best:
            best, where = d, (tuple(p), tuple(loc))
    return best, where


@check
def steer_heave(ctx):
    grp = 'Steering and heave'
    D = ctx.design
    body = ctx.scene.mesh('body')
    if body is None:
        ctx.add('STEER.FRONT', grp, 'Front tyres clear the body through +-0.667 rad x +-25 mm', 'SKIP', detail='node "body" not found')
        return
    steer_max = D['wheels']['steer_visible_max_rad']
    heave = D['wheels']['heave_check_mm']
    steers = np.linspace(-steer_max, steer_max, 7)
    heaves = [-heave, 0.0, heave]
    named = {k: ctx.scene.part(k) for k in ('front_wing', 'wake_boards')}
    results = {}
    for w in ('fl', 'fr', 'rl', 'rr'):
        ty = ctx.scene.mesh(f'wheel_{w}_tyre')
        if ty is None:
            results[w] = None
            continue
        side = -1 if w[1] == 'l' else 1
        front = w[0] == 'f'
        hub = np.array(VS.HUBS_FIA[w])
        # Obstacles: body minus the uprights (part ids 4-7 steer with the wheels) and minus anything inside this rim.
        keep = np.ones(len(body.T), bool)
        C = body.V[body.T].mean(axis=1)
        if body.part is not None:
            keep &= ~np.isin(body.part, [4, 5, 6, 7])
        rel = C - hub
        rim_r = D['wheels']['front' if front else 'rear']['rim_lip_outer_d'] / 2
        keep &= ~((np.hypot(rel[:, 0], rel[:, 2]) < rim_r) & (np.abs(rel[:, 1]) < 200))
        near = (np.abs(rel[:, 0]) < 700) & (np.abs(rel[:, 2]) < 700) & (np.abs(rel[:, 1]) < 700)
        obst = body.subset(keep & near, f'body near {w}')
        if obst.empty:
            results[w] = {'min_clearance': None, 'intersections': 0, 'note': 'no body geometry within 700 mm'}
            continue
        ob_bvh = obst.bvh()
        ob_pts = obst.V
        named_bvh = {k: (m.bvh(), m) for k, m in named.items() if m is not None}
        origin, axis = kingpin(D, side) if front else (hub, np.array([0, 0, 1.0]))
        worst = {'clearance': math.inf, 'pose': None, 'at': None}
        inter_total = 0
        named_min = {k: math.inf for k in named_bvh}
        poses = [(s, h) for s in (steers if front else [0.0]) for h in heaves]
        for s, h in poses:
            V = G.rotate_about_axis(ty.V, origin, axis, s) if s != 0 else ty.V.copy()
            V[:, 2] += h
            tb = bvh_of(V, ty.T)
            inter = len(tb.overlap(ob_bvh))
            inter_total += inter
            lo, hi = V.min(0) - 60, V.max(0) + 60
            cand = ob_pts[np.all((ob_pts >= lo) & (ob_pts <= hi), axis=1)]
            d1, w1 = min_distance(V[::2], ob_bvh, 60.0)
            d2, w2 = min_distance(cand, tb, 60.0) if len(cand) else (math.inf, None)
            d, wh = (d1, w1) if d1 <= d2 else (d2, w2)
            if inter:
                d = 0.0
            if d < worst['clearance']:
                worst = {'clearance': d, 'pose': {'steer_rad': round(float(s), 3), 'heave_mm': h}, 'at': wh}
            for k, (nb, nm) in named_bvh.items():
                dn, _ = min_distance(V[::3], nb, 80.0)
                if len(tb.overlap(nb)):
                    dn = 0.0
                named_min[k] = min(named_min[k], dn)
        results[w] = {'min_clearance': None if math.isinf(worst['clearance']) else round(worst['clearance'], 1),
                      'worst_pose': worst['pose'], 'intersections': inter_total,
                      'near_point': None if worst['at'] is None else [round(v) for v in worst['at'][1]],
                      'vs_named': {k: (None if math.isinf(v) else round(v, 1)) for k, v in named_min.items()}}
    for tag, ws, title in (('STEER.FRONT', ('fl', 'fr'), 'Front tyres clear the body through +-0.667 rad x +-25 mm (incl. FW, wake boards)'),
                           ('STEER.REAR', ('rl', 'rr'), 'Rear tyres clear the body through +-25 mm heave')):
        got = {w: results.get(w) for w in ws}
        if any(v is None for v in got.values()):
            ctx.add(tag, grp, title, 'SKIP', detail=f'tyre meshes: {[w for w in ws if results.get(w)]}')
            continue
        ok = all(v['intersections'] == 0 and (v['min_clearance'] is None or v['min_clearance'] > 0) for v in got.values())
        ctx.add(tag, grp, title, ctx.ok(ok), got, '> 0 mm, 0 intersections',
                detail='tyre posed about the kingpin (upper/lower ball joints from the design links), heave as a Z shift; '
                       'uprights (part ids 4-7) and geometry inside the rim excluded; clearance is vertex-to-surface both ways')
    # Links: inboard fixed, outboard moves with the upright; clearance to the posed tyre.
    secs = D['suspension']['sections']
    declared = ctx.scene.anchors().get('links_fia')
    link_src = 'generator anchors links_fia' if declared else 'design suspension.links_right_side'
    out = {}
    ok = True
    # W0-C: the wheel mesh closes its rim barrel with a flat disc at the rim's inboard plane (tyre zone "inner"). That
    # disc is not material - the barrel is open and holds the upright and the ball joints, which is why link points
    # inside it are exempt below - but the exemption window (section half-width + 5 mm) ended 8 mm from the disc,
    # less than a link's half-thickness, so every link read -1..-4 mm at the barrel entrance in every pose. The
    # obstacle is the tyre and the rim (lip) only.
    inner_zone = {v: k for k, v in VS.TYRE_ZONES.items()}.get('inner')
    for w in ('fl', 'fr'):
        ty = ctx.scene.mesh(f'wheel_{w}_tyre')
        if ty is None:
            continue
        T_solid = ty.T if inner_zone is None or ty.region is None else ty.T[ty.region != inner_zone]
        side = -1 if w[1] == 'l' else 1
        origin, axis = kingpin(D, side)
        worst = (math.inf, None)
        for s in steers:
            for h in heaves:
                V = G.rotate_about_axis(ty.V, origin, axis, s)
                V[:, 2] += h
                tb = bvh_of(V, T_solid)
                if declared:
                    links = [(l['name'], l['in'], l['out'], l['section']) for l in declared if l.get('corner') == w]
                else:
                    links = [(n, a, b, s_) for n, a, b, s_ in D['suspension']['links_right_side']['front']]
                for name, a, b, sec in links:
                    a = np.array(a, float)
                    b = np.array(b, float)
                    if side < 0 and not declared:
                        a[1], b[1] = -a[1], -b[1]
                    b = G.rotate_about_axis(b[None], origin, axis, s)[0] + np.array([0, 0, h])
                    pts = G.capsule_samples(a, b, 5.0)
                    # Inside the rim barrel is the upright's space: only the part outside the rim lip cylinder
                    # (or inboard of the wheel) has to clear the tyre.
                    hub = G.rotate_about_axis(np.array([VS.HUBS_FIA[w]], float), origin, axis, s)[0] + np.array([0, 0, h])
                    ax_w = G.rotate_about_axis(np.array([[0.0, 1.0, 0.0]]), np.zeros(3), axis, s)[0]
                    rel = pts - hub
                    along = rel @ ax_w
                    radial = np.linalg.norm(rel - np.outer(along, ax_w), axis=1)
                    rim_r = D['wheels']['front']['rim_lip_outer_d'] / 2
                    half_w = D['wheels']['front']['section_w_max'] / 2 + 5
                    pts = pts[~((radial < rim_r) & (np.abs(along) < half_w))]
                    if not len(pts):
                        continue
                    d, wh = min_distance(pts, tb, 80.0)
                    c = d - secs[sec]['thick'] / 2
                    if c < worst[0]:
                        worst = (c, {'link': name, 'steer_rad': round(float(s), 3), 'heave_mm': h})
        out[w] = {'min_clearance': None if math.isinf(worst[0]) else round(worst[0], 1), 'worst': worst[1]}
        ok &= math.isinf(worst[0]) or worst[0] > 0
    if out:
        ctx.add('STEER.LINKS', grp, 'Front links clear the steered tyre (half thickness as radius)', ctx.ok(ok), out, '> 0 mm',
                detail=f'links from {link_src}; outboard ends rotate about the kingpin (ball joints) and heave as a Z shift; '
                       'the part inside the rim barrel (upright space) is not checked; obstacle = tyre + rim, without the '
                       'barrel closing disc (tyre zone inner)')
    else:
        ctx.add('STEER.LINKS', grp, 'Front links clear the steered tyre', 'SKIP', detail='no front tyre meshes')

# ============================================================================== mesh


def weld(V, T, tol=1e-3):
    """Merge vertices closer than tol (grid rounding): returns (welded positions, remapped triangles)."""
    key = np.round(V / tol).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    return V[first], inv[T]


MESH_NODES = VS.NODES_LOD0 + VS.NODES_LOD1 + VS.NODES_LOD2 + [VS.NODE_PROXY]
SYMMETRIC = ['body', 'halo', 'halo_pillar', 'cockpit_bead', 'headrest', 'controls', 'mirror_glass', 'lights', 'shadow_proxy',
             'body__lod1', 'body__lod2']


@check
def mesh(ctx):
    grp = 'Mesh'
    present = [n for n in MESH_NODES if ctx.scene.mesh(n) is not None]
    if not present:
        ctx.add('MESH.NODES', grp, 'Mesh nodes (§3.2) present', 'FAIL', detail='none of ' + ', '.join(MESH_NODES))
        return
    tol_mm = ctx.design['acceptance']['mesh']['sym_tol_mm']
    min_area_mm2 = ctx.design['acceptance']['mesh']['zero_area_eps_m2'] / (S_GAME ** 2)
    cam2 = ctx.regs['cameras']['pos2_RV']
    for n in present:
        md = ctx.scene.mesh(n)
        T = md.T
        topo = G.edge_stats(T)
        Vw, Tw = weld(md.V, T)
        geo = G.edge_stats(Tw)
        stored_ok = topo['boundary'] == 0 and topo['non_manifold'] == 0 and topo['flipped'] == 0
        welded_ok = geo['boundary'] == 0 and geo['non_manifold'] == 0 and geo['flipped'] == 0
        closed = stored_ok or (topo['boundary'] > 0 and welded_ok)
        use = topo if stored_ok or not welded_ok else geo
        detail = (f'welded at 0.001 mm: {geo} (coincident vertices of separate shells, e.g. interpenetrating parts, weld into '
                  'non-manifold edges; not a defect of either shell)' if topo != geo else '')
        ctx.add(f'MESH.{n}.MANIFOLD', grp, f'{n}: every shell closed, manifold, consistently oriented', ctx.ok(closed), use, 0,
                unit='edges', detail=detail)
        Vs, Ts = (md.V, T) if stored_ok or not welded_ok else (Vw, Tw)
        lab = G.components(len(Vs), Ts)
        vols = []
        for c in np.unique(lab):
            vols.append(G.signed_volume(Vs, Ts[lab == c]))
        vols = np.array(vols)
        ctx.add(f'MESH.{n}.SHELLS', grp, f'{n}: every shell outward (signed volume > 0)', ctx.ok(bool((vols > 0).all())),
                {'shells': int(len(vols)), 'negative': int((vols <= 0).sum()), 'min_volume_mm3': round(float(vols.min()), 1)}, 0)
        A = G.triangle_areas(md.V, T)
        small = int((A < min_area_mm2).sum())
        ctx.add(f'MESH.{n}.FACE_AREA', grp, f'{n}: faces >= 1e-10 m2 (game)', ctx.ok(small == 0), small, 0, unit='faces',
                detail=f'min {float(A.min()) * S_GAME ** 2:.3e} m2')
        if n in SYMMETRIC:
            Vm = md.V * np.array([1, -1, 1])
            bvh = md.bvh()
            d = np.empty(len(Vm))
            for i, p in enumerate(Vm):
                loc, _nn, _ii, dist = bvh.find_nearest(Vector(p), 50.0)
                d[i] = dist if loc is not None else 50.0
            bad = d > tol_mm
            allow = (md.V[:, 0] >= cam2['X'][0] - 20) & (md.V[:, 0] <= cam2['X'][1] + 20) & (np.abs(md.V[:, 1]) >= cam2['Y'][0] - 20) \
                & (np.abs(md.V[:, 1]) <= cam2['Y'][1] + 20) & (md.V[:, 2] >= cam2['Z'][0] - 60)
            hard = bad & ~allow
            snap = int(((np.abs(md.V[:, 1]) > 0) & (np.abs(md.V[:, 1]) < 0.05)).sum())
            ctx.add(f'MESH.{n}.SYMMETRY', grp, f'{n}: mirror symmetric within {tol_mm} mm', ctx.ok(not hard.any()), round(float(d[~allow].max()) if (~allow).any() else 0.0, 3),
                    tol_mm, detail=(f'{int(hard.sum())} vertices off, first at {md.V[hard][0].round(0).tolist()}; ' if hard.any() else '')
                    + (f'{int((bad & allow).sum())} asymmetric vertices in the Position-2 camera zone (allowed: camera vs housing); ' if (bad & allow).any() else '')
                    + f'{snap} vertices within 0.05 mm of Y 0 but not on it')
        if md.uniform is not None:
            nonuni = {k: int((~md.uniform[k]).sum()) for k in ('region', 'flag', 'part')}
            inexact = {k: int((~md.uniform[k + '_exact']).sum()) for k in ('region', 'flag', 'part')}
            ok = all(v == 0 for v in nonuni.values()) and all(v == 0 for v in inexact.values())
            ctx.add(f'MESH.{n}.UNIFORM', grp, f'{n}: region / flag / part uniform per triangle and exactly encoded', ctx.ok(ok),
                    {'non_uniform': nonuni, 'off_grid': inexact}, 0, unit='triangles',
                    detail=f'attribute {md.info.get("attr")}' + ('; BYTE_COLOR is forbidden (sRGB on export)' if md.info.get('attr') == 'BYTE_COLOR' else ''))
            vals = {'region': sorted(set(np.unique(md.region).tolist())), 'flag': sorted(set(np.unique(md.flag).tolist())),
                    'part': sorted(set(np.unique(md.part).tolist()))}
            if n == 'lights':
                ok = set(vals['part']) <= {1, 2, 3, 4, 5}
                ctx.add(f'MESH.{n}.IDS', grp, 'lights: light ids in 1..5', ctx.ok(ok), vals['part'], [1, 5])
            elif n.startswith('wheel_'):
                zones = set(VS.TYRE_ZONES) or set(range(8))
                ok = set(vals['region']) <= zones
                ctx.add(f'MESH.{n}.IDS', grp, f'{n}: tyre zone ids (COLOR_0.A) in the registry table', ctx.ok(ok), vals['region'],
                        sorted(zones))
            elif n == 'body__lod1':
                # wave 3 (registry.LOD1_LIGHTS): light faces carry part 8 and their LIGHT id (1..5) in A, flag 0; every
                # other face the usual region / flag / part (0-7) ids
                lf = md.part == 8
                vals = {'region': sorted(set(np.unique(md.region[~lf]).tolist())),
                        'flag': sorted(set(np.unique(md.flag).tolist())),
                        'part': sorted(set(np.unique(md.part[~lf]).tolist())),
                        'light_ids_on_part_8': sorted(set(np.unique(md.region[lf]).tolist())),
                        'part_8_flags': sorted(set(np.unique(md.flag[lf]).tolist()))}
                ok = (set(vals['region']) <= set(VS.REGIONS) and set(vals['flag']) <= set(VS.FLAGS)
                      and set(vals['part']) <= set(VS.PART_IDS) and set(vals['light_ids_on_part_8']) <= {1, 2, 3, 4, 5}
                      and set(vals['part_8_flags']) <= {0})
                ctx.add(f'MESH.{n}.IDS', grp, f'{n}: region ids {sorted(VS.REGIONS)}, flag 0-4, part 0-7; LOD1 lights = '
                        'part 8 with the light id 1..5 in A, flag 0', ctx.ok(ok), vals,
                        {'region': sorted(VS.REGIONS), 'flag': sorted(VS.FLAGS), 'part': sorted(VS.PART_IDS),
                         'light_ids_on_part_8': [1, 2, 3, 4, 5]})
            else:
                ok = set(vals['region']) <= set(VS.REGIONS) and set(vals['flag']) <= set(VS.FLAGS) and set(vals['part']) <= set(VS.PART_IDS)
                ctx.add(f'MESH.{n}.IDS', grp, f'{n}: region ids {sorted(VS.REGIONS)}, flag 0-4, part 0-7', ctx.ok(ok), vals,
                        {'region': sorted(VS.REGIONS), 'flag': sorted(VS.FLAGS), 'part': sorted(VS.PART_IDS)})
        else:
            ctx.add(f'MESH.{n}.UNIFORM', grp, f'{n}: region / flag uniform per triangle', 'SKIP',
                    detail='no "padok" FLOAT_COLOR CORNER attribute (see GAME.COLOR_ATTR)')
    body = ctx.scene.mesh('body')
    if body is not None and body.part is not None:
        C = body.V[body.T].mean(axis=1)
        errs = []
        exp = {1: lambda c: c[:, 1] < 0, 2: lambda c: c[:, 1] > 0, 3: lambda c: c[:, 0] > 3400,
               4: lambda c: (c[:, 1] < 0) & (c[:, 0] < 1700), 5: lambda c: (c[:, 1] > 0) & (c[:, 0] < 1700),
               6: lambda c: (c[:, 1] < 0) & (c[:, 0] > 1700), 7: lambda c: (c[:, 1] > 0) & (c[:, 0] > 1700)}
        for pid, fn in exp.items():
            m = body.part == pid
            if m.any() and not fn(C[m]).all():
                errs.append(pid)
        fw1 = (body.part == 1) | (body.part == 2)
        if fw1.any() and not (C[fw1][:, 0] < -300).all():
            errs.append('flaps 1/2 outside the FW')
        ctx.add('MESH.PART_SIDES', grp, 'Part ids on their sides: 1 FW flap L (FIA -Y = game +X), 2 R, 3 RW flap, 4-7 uprights fl/fr/rl/rr',
                ctx.ok(not errs), errs, [], detail='present ids: ' + str(sorted(set(np.unique(body.part).tolist()))))
    region_boundaries(ctx)
    marks_uv(ctx)


def region_boundaries(ctx, min_turn_deg=45.0, max_step_mm=80.0, min_run=3):
    """W0-D (review: the prow | crown split was a staircase, spec 3.4 'region boundaries lie on edge loops'): walk every
    livery-region boundary of `body` (edges between two triangles of one shell with different regions) and count stair
    runs - >= min_run consecutive boundary vertices that each turn >= min_turn_deg with alternating sense (about the
    surface normal) over edges shorter than max_step_mm. A boundary that follows an edge loop turns only at real
    corners; a boundary that picks faces by centroid zig-zags along the quad grid."""
    grp = 'Mesh'
    body = ctx.scene.mesh('body')
    if body is None or body.region is None:
        ctx.add('MESH.REGION_BOUNDARY_STEPS', grp, 'Region boundaries on edge loops (no stair runs)', 'SKIP', detail='no body regions')
        return
    V, T, R = body.V, body.T, body.region
    E = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    F = np.tile(np.arange(len(T)), 3)
    Es = np.sort(E, axis=1)
    order = np.lexsort((Es[:, 1], Es[:, 0]))
    Es, F = Es[order], F[order]
    same = (Es[1:] == Es[:-1]).all(axis=1)
    i = np.nonzero(same)[0]
    diff = R[F[i]] != R[F[i + 1]]
    bedges = Es[i[diff]]
    if not len(bedges):
        ctx.add('MESH.REGION_BOUNDARY_STEPS', grp, 'Region boundaries on edge loops (no stair runs)', 'PASS', 0, 0,
                detail='no region boundaries inside a shell')
        return
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    vn = np.zeros_like(V)
    for k in range(3):
        np.add.at(vn, T[:, k], fn)
    vn /= np.maximum(np.linalg.norm(vn, axis=1), 1e-12)[:, None]
    adj = {}
    for a, b in bedges.tolist():
        adj.setdefault(a, []).append(b)
        adj.setdefault(b, []).append(a)
    seen_e = set()
    runs, examples, chains_n = 0, [], 0
    for start in sorted(adj):
        for nb in adj[start]:
            if (min(start, nb), max(start, nb)) in seen_e:
                continue
            # walk a chain through degree-2 vertices
            chain = [start, nb]
            seen_e.add((min(start, nb), max(start, nb)))
            while len(adj.get(chain[-1], ())) == 2:
                nxt = [w for w in adj[chain[-1]] if (min(chain[-1], w), max(chain[-1], w)) not in seen_e]
                if not nxt:
                    break
                seen_e.add((min(chain[-1], nxt[0]), max(chain[-1], nxt[0])))
                chain.append(nxt[0])
            chains_n += 1
            if len(chain) < min_run + 2:
                continue
            P = V[chain]
            e1, e2 = P[1:-1] - P[:-2], P[2:] - P[1:-1]
            l1, l2 = np.linalg.norm(e1, axis=1), np.linalg.norm(e2, axis=1)
            cosang = (e1 * e2).sum(1) / np.maximum(l1 * l2, 1e-12)
            turn = np.degrees(np.arccos(np.clip(cosang, -1.0, 1.0)))
            sgn = np.sign((np.cross(e1, e2) * vn[chain[1:-1]]).sum(1))
            step = (turn >= min_turn_deg) & (l1 <= max_step_mm) & (l2 <= max_step_mm)
            k, n = 0, len(step)
            while k < n:
                if not step[k]:
                    k += 1
                    continue
                j = k
                while j + 1 < n and step[j + 1] and sgn[j + 1] == -sgn[j]:
                    j += 1
                if j - k + 1 >= min_run:
                    runs += 1
                    if len(examples) < 4:
                        examples.append({'at_fia': [round(float(v)) for v in P[k + 1]], 'vertices': j - k + 1})
                k = j + 1
    ctx.add('MESH.REGION_BOUNDARY_STEPS', grp, 'Livery region boundaries follow edge loops: no stair runs (spec 3.4)', ctx.ok(runs == 0),
            runs, 0, unit='stair runs', detail=f'{len(bedges)} boundary edges in {chains_n} chains; '
                                               + (f'e.g. {examples}' if examples else 'none'))


def marks_uv(ctx):
    grp = 'Mesh'
    body = ctx.scene.mesh('body')
    if body is None or body.flag is None or body.uv is None:
        ctx.add('MESH.MARKS_UV', grp, 'Mark UVs: no overlap, padding >= 12 px', 'SKIP', detail='body has no flag data or no UV layer')
        return
    mk = body.flag == 1
    if not mk.any():
        ctx.add('MESH.MARKS_UV', grp, 'Mark UVs: no overlap, padding >= 12 px', 'SKIP', detail='no flag-1 (marks) faces yet')
        return
    W, H = ctx.design['livery']['marks_atlas']['size']
    pad = ctx.design['livery']['marks_atlas']['island_padding_px']
    sub = body.subset(mk)
    lab = G.components(len(sub.V), sub.T)
    C = sub.V[sub.T].mean(axis=1)
    worst = {'overlap_px': 0, 'pad_violations': 0}
    pairs = []
    for sgn in (-1, 1):
        isl = [c for c in np.unique(lab) if np.sign(C[lab == c][:, 1].mean()) == sgn]
        imgs = [G.raster_triangles(sub.uv[lab == c], W, H) for c in isl]
        where = [[round(float(v)) for v in C[lab == c].mean(axis=0)] for c in isl]
        for i in range(len(imgs)):
            di = G.dilate(imgs[i], pad)
            for j in range(i + 1, len(imgs)):
                ov = int((imgs[i] & imgs[j]).sum())
                pv = int((di & imgs[j]).sum() > 0)
                worst['overlap_px'] += ov
                worst['pad_violations'] += pv
                if ov or pv:
                    pairs.append({'islands_at_fia': [where[i], where[j]], 'overlap_px': ov})
    # number panels (flag 3) carry UVs into the runtime number canvas (spec 3.3 numbers.cells), not the atlas
    other = ~mk & (body.flag != 3)
    nonmark_uv = int((np.abs(body.uv[other]).max(axis=(1, 2)) > 1e-6).sum()) if other.any() else 0
    ok = worst['overlap_px'] == 0 and worst['pad_violations'] == 0
    ctx.add('MESH.MARKS_UV', grp, f'Mark UV islands (per side): no overlap, >= {pad} px apart on {W}x{H}', ctx.ok(ok), worst, 0,
            detail=f'{nonmark_uv} faces that are neither mark nor number panels carry a non-zero UV (spec 3.4: UV 0)'
                   + (f'; clashing islands (centroids, FIA mm): {pairs[:4]}' if pairs else ''))

# ============================================================================== game frame and contract


def export_space(ctx):
    """True when the blend's objects are in the glTF export space (game metres, Blender axes): an explicit 'game'
    frame, or a hub-fitted frame whose scale is 1 / gameScale (the generator's blend). W0-D: the GAME.* rules then
    measure the geometry itself instead of converting FIA mm with design constants (review: S / XMID constants)."""
    fr = ctx.scene.frame
    if fr.kind == 'game':
        return True
    return fr.kind == 'hubs' and abs(fr.s * VS.S_DESIGN - 1.0) < 0.01


def game_coords(ctx, md):
    if export_space(ctx):
        return VS.blender_to_game(md.world_blender), 'measured on the export-space blend'
    fit = frame_fit(ctx)
    S, xm = (fit['s_per_mm'], fit['x_mid_mm']) if fit else (VS.S_DESIGN, VS.XMID_DESIGN)
    src = 'report.frame' if fit else 'design constants (no frame fit available)'
    return VS.fia_to_game(md.V, S, xm), f'derived: FIA -> game with S and x_mid from {src}'


def frame_fit(ctx):
    """The generator's frame fit (s per mm, x_mid): from the BuildContext, else the root's padok_frame_fit JSON."""
    build = ctx.scene.build
    fr = getattr(build, 'frame', None) if build is not None else None
    if fr is not None and getattr(fr, 'fit_info', None):
        return {'s_per_mm': fr.s, 'x_mid_mm': fr.x_mid}
    root = ctx.scene.node(VS.NODE_ROOT)
    if root is not None and 'padok_frame_fit' in root.keys():
        try:
            d = json.loads(str(root['padok_frame_fit']))
            return {'s_per_mm': float(d['s_per_mm']), 'x_mid_mm': float(d['x_mid_mm'])}
        except (ValueError, KeyError):
            return None
    return None


@check
def game_frame(ctx):
    grp = 'Game frame'
    # W0-D: the frame is the whole LOD0 model (every LOD0 node, as the generator fits x_mid and the GLB check measures);
    # body + wheels alone missed the rain-light lens (node `lights`), the rear-most point
    meshes = [ctx.scene.mesh(n) for n in VS.NODES_LOD0]
    meshes = [m for m in meshes if m is not None]
    if not meshes:
        ctx.add('GAME.LENGTH', grp, 'Bounding-box length 4.600 +- 0.001', 'SKIP', detail='no LOD0 nodes')
        return
    Gc, how = zip(*[game_coords(ctx, m) for m in meshes])
    P = np.concatenate(Gc)
    L = float(P[:, 2].max() - P[:, 2].min())
    ctx.add('GAME.LENGTH', grp, 'Bounding-box length (all LOD0 nodes) 4.600 +- 0.001 m', ctx.ok(abs(L - 4.6) <= 0.001), round(L, 5), 4.6,
            unit='m', detail=how[0])
    y0 = float(P[:, 1].min())
    ctx.add('GAME.GROUND', grp, 'Ground at y = 0 +- 0.5 mm', ctx.ok(abs(y0) <= 0.0005), round(y0 * 1000, 3), 0, unit='mm', detail=how[0])
    zc = float((P[:, 2].max() + P[:, 2].min()) / 2)
    ctx.add('GAME.CENTRE_Z', grp, 'Bounding-box centre at z = 0 (+- 0.5 mm)', ctx.ok(abs(zc) <= 0.0005), round(zc * 1000, 3), 0, unit='mm')
    body = ctx.scene.mesh('body')
    if body is not None:
        gb, _ = game_coords(ctx, body)
        k = int(np.argmax(gb[:, 2]))
        ctx.add('GAME.NOSE_FORWARD', grp, 'Nose at +Z (the most forward point is ahead of the front axle)', ctx.ok(body.V[k, 0] < 0),
                round(float(body.V[k, 0]), 1), '< 0 (FIA X)')
    contract(ctx)


def export_objects(ctx):
    root = ctx.scene.node(VS.NODE_ROOT)
    if root is None:
        return None, []
    out = []
    stack = list(root.children)
    while stack:
        ob = stack.pop()
        out.append(ob)
        stack.extend(ob.children)
    return root, sorted(out, key=lambda o: o.name)


def contract(ctx):
    grp = 'Game frame'
    root, objs = export_objects(ctx)
    if root is None:
        ctx.add('GAME.CONTRACT', grp, 'Export contract (§3.1-3.2): root, names, empties, transforms', 'SKIP',
                detail='no "padok_car" root in the scene (pre-export blend); node-level rules above ran on names alone')
    else:
        bad_names = [o.name for o in objs + [root] if not re.fullmatch(r'[a-z0-9_]+', o.name)]
        empties = sorted(o.name for o in objs if o.type == 'EMPTY')
        want_empties = sorted(f'wheel_{w}' for w in VS.WHEELS)
        not_identity = []
        for o in objs:
            if o.type != 'MESH':
                continue
            M = np.array(o.matrix_world if not o.name.startswith('wheel_') else o.matrix_basis, float)
            if np.abs(M - np.eye(4)).max() > 1e-6:
                not_identity.append(o.name)
        wheel_rot = [o.name for o in objs if o.type == 'EMPTY' and np.abs(np.array(o.matrix_world.to_3x3(), float) - np.eye(3)).max() > 1e-6]
        missing = [n for n in VS.NODES_LOD0 if n not in {VS.clean_name(o.name) for o in objs}]
        ok = not bad_names and empties == want_empties and not not_identity and not wheel_rot and not missing
        ctx.add('GAME.CONTRACT', grp, 'Export contract: [a-z0-9_] names, only the four wheel empties (identity rotation), identity mesh data, LOD0 nodes',
                ctx.ok(ok), {'bad_names': bad_names, 'empties': empties, 'non_identity_meshes': not_identity, 'rotated_wheels': wheel_rot,
                             'missing_lod0': missing}, None)
        mats = {}
        for o in objs:
            nm = VS.clean_name(o.name)
            want = VS.MATERIALS.get(nm) or ('padok_tyre' if re.fullmatch(r'wheel_(fl|fr|rl|rr)_tyre(__lod1)?', nm) else
                                            'padok_paint' if nm.startswith('body__lod') else None)
            if want and o.type == 'MESH':
                have = [s.material.name if s.material else None for s in o.material_slots]
                if have != [want]:
                    mats[nm] = have
        ctx.add('GAME.MATERIALS', grp, 'Node materials per §3.2 (one slot each)', ctx.ok(not mats, soft=True), mats, {}, soft=True)
    absent = []
    byte = []
    for n in ('body', 'halo', 'halo_pillar', 'lights'):
        md = ctx.scene.mesh(n)
        if md is None:
            continue
        a = md.info.get('attr')
        if a is None:
            absent.append(n)
        elif a != 'FLOAT_COLOR':
            byte.append(n)
    ctx.add('GAME.COLOR_ATTR', grp, '"padok" colour attribute: FLOAT_COLOR, CORNER on paint/light nodes (never BYTE_COLOR)',
            ctx.ok(not absent and not byte), {'absent': absent, 'byte_color': byte}, {'absent': [], 'byte_color': []})

# ============================================================================== budgets


def tri_count(ctx, names):
    return {n: len(ctx.scene.mesh(n).T) for n in names if ctx.scene.mesh(n) is not None}


def draws(ctx, names):
    total = 0
    for n in names:
        md = ctx.scene.mesh(n)
        if md is not None:
            total += max(1, md.info.get('mat_slots', 1))
    return total


@check
def lod2_wheel_regions(ctx):
    """Gate fix r3 (phone r3, major): the LOD2 wheels are baked into body__lod2, their cover / ring / nut zones mapped to
    a body REGION; that region must be dark in every palette (carbon or tcam), else a LOD2 wheel takes the livery's
    lower-band colour (Лазур: solid cyan discs) at the phone LOD2 switch. Faces are picked geometrically: centroid
    inside a wheel's cylinder (radius tyre_d / 2 - 5, axial half-width section_w_max / 2 - 5 about the hub)."""
    grp = 'Mesh'
    md = ctx.scene.mesh('body__lod2')
    if md is None or md.region is None:
        ctx.add('MESH.LOD2_WHEEL_REGIONS', grp, 'LOD2 wheel faces only carbon / tcam', 'SKIP', detail='no body__lod2 regions')
        return
    W = ctx.design['wheels']
    C = md.V[md.T].mean(axis=1)
    inside = np.zeros(len(C), bool)
    for key in ('front', 'rear'):
        w = W[key]
        hx, hy, hz = (float(v) for v in w['hub'])
        rad = float(w['tyre_d']) / 2.0 - 5.0
        half = float(w['section_w_max']) / 2.0 - 5.0
        for sy in (1.0, -1.0):
            inside |= (np.hypot(C[:, 0] - hx, C[:, 2] - hz) <= rad) & (np.abs(C[:, 1] - sy * hy) <= half)
    regs = sorted(set(int(v) for v in md.region[inside]))
    allowed = {0, 4}  # registry REGION carbon, tcam
    bad = [r for r in regs if r not in allowed]
    ctx.add('MESH.LOD2_WHEEL_REGIONS', grp, 'LOD2 wheels (baked into body__lod2): faces only carbon / tcam (dark in every '
            'palette)', ctx.ok(not bad and bool(inside.any())), regs, sorted(allowed),
            detail=f'{int(inside.sum())} faces inside the wheel cylinders; other regions: {bad}' if bad
            else f'{int(inside.sum())} faces inside the wheel cylinders')


@check
def budgets(ctx):
    grp = 'Budgets'
    B = ctx.design['budgets']
    lod0 = tri_count(ctx, VS.NODES_LOD0)
    if not lod0:
        ctx.add('BUDGET.LOD0', grp, 'LOD0 <= 75k triangles, <= 14 draws', 'SKIP', detail='no LOD0 nodes')
    else:
        t = sum(lod0.values())
        d = draws(ctx, VS.NODES_LOD0) + 2  # + helmet + the global link rig
        ctx.add('BUDGET.LOD0', grp, 'LOD0 <= 75k triangles, <= 14 draws (incl. helmet + link rig)',
                ctx.ok(t <= B['lod0_tris_max'] and d <= B['lod0_draws_max']), {'tris': t, 'draws': d, 'per_node': lod0},
                {'tris': B['lod0_tris_max'], 'draws': B['lod0_draws_max']})
    for tag, names, tmax, dmax in (('BUDGET.LOD1', VS.NODES_LOD1, B['lod1_tris_max'], B['lod1_draws_max']),
                                   ('BUDGET.LOD2', VS.NODES_LOD2, B['lod2_tris_max'], B['lod2_draws_max']),
                                   ('BUDGET.PROXY', [VS.NODE_PROXY], B['shadow_proxy_tris_max'], 1)):
        tc = tri_count(ctx, names)
        if not tc:
            ctx.add(tag, grp, f'{tag[7:]} <= {tmax} triangles, {dmax} draws', 'SKIP', detail='nodes not built yet (wave 3)')
            continue
        t = sum(tc.values())
        d = draws(ctx, names)
        ctx.add(tag, grp, f'{tag[7:]} <= {tmax} triangles, {dmax} draws', ctx.ok(t <= tmax and d <= dmax), {'tris': t, 'draws': d}, [tmax, dmax])
    glb = ctx.options.get('glb')
    if glb and os.path.exists(glb):
        size = os.path.getsize(glb)
        packed = False
        try:
            with open(glb, 'rb') as fh:
                head = fh.read(20)
                n = int.from_bytes(head[12:16], 'little')
                js = json.loads(fh.read(n)) if head[:4] == b'glTF' else {}
            used = set(js.get('extensionsUsed', []))
            packed = bool(used & {'EXT_meshopt_compression', 'KHR_mesh_quantization', 'KHR_draco_mesh_compression'})
        except Exception:
            pass
        if packed:
            ctx.add('BUDGET.GLB', grp, 'Packed GLB <= 1.3 MB', ctx.ok(size <= B['glb_bytes_max']), size, B['glb_bytes_max'], unit='bytes')
        else:
            ctx.add('BUDGET.GLB', grp, 'Packed GLB <= 1.3 MB', 'SKIP', size, B['glb_bytes_max'], unit='bytes',
                    detail='raw export (no meshopt / quantization extension): the budget applies after gltfpack + WebP (wave 3)')
    else:
        ctx.add('BUDGET.GLB', grp, 'Packed GLB <= 1.3 MB', 'SKIP', detail='no packed GLB given (--glb); packing is wave 3')
    # Per-part breakdown against §3.5 (soft).
    table = B['lod0_breakdown']
    parts_map = {'nose_chassis': ['nose_chassis'], 'cockpit_bead_headrest': ['cockpit_bead', 'headrest'],
                 'sidepods_inlet_cowls': ['rear_body', 'inlet_cowl'], 'engine_cover_airbox_fin_cams': ['engine_cover_airbox', 'fin', 'tcam', 'cam_pos3'],
                 'floor': ['floor'], 'diffuser': ['diffuser'], 'front_wing': ['front_wing'], 'rear_wing': ['rear_wing'], 'halo': ['halo'],
                 'halo_pillar': ['halo_pillar'], 'mirrors': ['mirror_housing', 'mirror_stay_inner', 'mirror_stay_rear'],
                 'tail_exhaust_light': ['tail', 'exhaust'], 'controls': ['controls']}
    over, got = {}, {}
    for k, keys in parts_map.items():
        md = ctx.scene.parts(keys)
        if md is None:
            continue
        got[k] = len(md.T)
        if len(md.T) > 1.25 * table[k]:
            over[k] = [len(md.T), table[k]]
    ctx.add('BUDGET.BREAKDOWN', grp, 'Per-part LOD0 triangles within +25% of the §3.5 table (soft)', ctx.ok(not over, soft=True) if got else 'SKIP',
            got, table, detail=f'over: {over}' if over else ('' if got else 'no parts resolvable by name'), soft=True)
    _lod_iou(ctx, grp)
    _ao_rules(ctx, grp, B)


# ============================================================================== LOD silhouettes (wave 3)

# (name, azimuth deg about Z from the nose direction (-X) towards +Y, elevation deg): the views a LOD switch happens in -
# a rival seen from the chase camera, beside / ahead of the player, and the TV angles
IOU_VIEWS = (('side', 90.0, 2.0), ('front34', 40.0, 10.0), ('rear34', 145.0, 12.0), ('chase', 180.0, 14.0),
             ('front', 0.0, 4.0), ('top_rear', 160.0, 55.0))
IOU_FOV_V_DEG = 57.1  # the projected-size reference of the game's LOD thresholds (spec §6.2 car.js)
IOU_HEIGHT_PX = 1080  # a desktop viewport: the finer pixel of the two platforms
IOU_LOD0_EXTRA = ('review_links',)  # the engine's link rig is drawn on every LOD0 car (LOD1 bakes the links in)


def _view_basis(centre, view, dist_mm):
    _name, az, el = view
    a, e = math.radians(az), math.radians(el)
    to_cam = np.array([-math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e)])
    f = -to_cam
    r = np.cross(f, [0.0, 0.0, 1.0])
    r /= np.linalg.norm(r)
    return centre + to_cam * dist_mm, f, r, np.cross(r, f)


def _pixel_bounds(V, centre, view, dist_mm):
    """Pixel window (px0, px1, py0, py1) that holds the projection of the points V from `view`."""
    cam, f, r, u = _view_basis(centre, view, dist_mm)
    pix = 2.0 * math.tan(math.radians(IOU_FOV_V_DEG) / 2.0) / IOU_HEIGHT_PX
    D = V - cam
    z = D @ f
    x, y = (D @ r) / z / pix, (D @ u) / z / pix
    return int(math.floor(x.min())) - 1, int(math.ceil(x.max())) + 1, int(math.floor(y.min())) - 1, int(math.ceil(y.max())) + 1


def _silhouette(bvh, centre, view, dist_mm, ss, win):
    """Coverage per pixel (supersampled ss x ss) of one LOD set seen from `view` at `dist_mm` (real mm), perspective,
    IOU_FOV_V_DEG over IOU_HEIGHT_PX, inside the pixel window `win`: {(px, py): covered samples / ss^2}."""
    cam, f, r, u = _view_basis(centre, view, dist_mm)
    pix = 2.0 * math.tan(math.radians(IOU_FOV_V_DEG) / 2.0) / IOU_HEIGHT_PX
    cov = {}
    o = Vector(cam.tolist())
    reach = 2.0 * dist_mm
    offs = [(sx + 0.5) / ss for sx in range(ss)]
    for py in range(win[2], win[3]):
        for px in range(win[0], win[1]):
            hits = 0
            for oy in offs:
                for ox in offs:
                    d = f + r * ((px + ox) * pix) + u * ((py + oy) * pix)
                    if bvh.ray_cast(o, Vector(d.tolist()), reach)[0] is not None:
                        hits += 1
            if hits:
                cov[(px, py)] = hits / (ss * ss)
    return cov


def _lod_iou(ctx, grp):
    """Wave 3: silhouette IoU of neighbouring LODs at their switch distance (design acceptance.lod_iou: LOD0 vs LOD1 at
    15 m, LOD1 vs LOD2 at 80 m, game metres at the 57.1 deg reference FOV on a 1080 px viewport), coverage-weighted
    (sum of min / sum of max of the per-pixel coverage), per view; the worst view is gated."""
    rid = 'BUDGET.LOD_IOU'
    acc = ctx.design.get('acceptance', {}).get('lod_iou')
    title = 'LOD silhouettes match at the switch distances (IoU LOD0/LOD1 at 15 m, LOD1/LOD2 at 80 m)'
    if not acc:
        ctx.add(rid, grp, title, 'SKIP', detail='no acceptance.lod_iou in the design')
        return
    sets = {0: list(VS.NODES_LOD0) + list(IOU_LOD0_EXTRA), 1: list(VS.NODES_LOD1), 2: list(VS.NODES_LOD2)}
    meshes = {k: [ctx.scene.mesh(n) for n in v if ctx.scene.mesh(n) is not None] for k, v in sets.items()}
    if not meshes[0] or not meshes[1] or not meshes[2]:
        ctx.add(rid, grp, title, 'SKIP', detail='LOD1 / LOD2 nodes not built')
        return
    bvhs, verts, centre = {}, {}, None
    for k, ms in meshes.items():
        V = np.vstack([m.V for m in ms])
        off = np.cumsum([0] + [len(m.V) for m in ms[:-1]])
        T = np.vstack([m.T + o for m, o in zip(ms, off)])
        bvhs[k] = bvhtree.BVHTree.FromPolygons(V.tolist(), T.tolist(), all_triangles=True)
        verts[k] = V
        if k == 0:
            centre = 0.5 * (V.min(0) + V.max(0))
    res, worst = {}, {}
    for key, (la, lb), d_game, ss in (('lod0_lod1_at_15m', (0, 1), 15.0, 2), ('lod1_lod2_at_80m', (1, 2), 80.0, 4)):
        dist_mm = d_game / S_GAME
        per = {}
        for view in IOU_VIEWS:
            win = _pixel_bounds(np.vstack([verts[la], verts[lb]]), centre, view, dist_mm)
            ca = _silhouette(bvhs[la], centre, view, dist_mm, ss, win)
            cb = _silhouette(bvhs[lb], centre, view, dist_mm, ss, win)
            keys = set(ca) | set(cb)
            inter = sum(min(ca.get(p, 0.0), cb.get(p, 0.0)) for p in keys)
            union = sum(max(ca.get(p, 0.0), cb.get(p, 0.0)) for p in keys)
            per[view[0]] = round(inter / union, 4) if union else None
        res[key] = per
        worst[key] = min(v for v in per.values() if v is not None)
    ok = all(worst[k] >= float(acc[k]) for k in worst)
    ctx.add(rid, grp, title, ctx.ok(ok), worst, {k: float(acc[k]) for k in worst}, unit='IoU',
            detail=f'per view {res}; views {[v[0] for v in IOU_VIEWS]}, FOV {IOU_FOV_V_DEG} deg over '
                   f'{IOU_HEIGHT_PX} px, coverage-weighted; LOD0 includes the engine link rig (review_links)')


# ============================================================================== AO (wave 2: p26/bake.py)

AO_TITLES = {
    'BUDGET.AO_BAKED': 'AO baked (spec 5.3: Cycles CPU 128 spp, 300 mm): LOD0 paint / trim and the LOD1 / LOD2 bodies carry '
                       'AO in COLOR_0.R (k / 255, in [0, 1]); tyres, glass, lights and the proxy stay 1.0',
    'BUDGET.AO_SYMMETRY': 'AO mirror-symmetric: each corner within 1/255 of its mirror corner',
    'BUDGET.AO_EDGE': 'No visible LOD0 bodywork edge > 80 mm on a bent panel (W7: long-edge vertex AO only where the panel '
                      'is flat; E4, soft)',
    'BUDGET.AO_LERP': 'Bent long edges: Cycles AO at the midpoint within 0.10 of the interpolated vertex AO (soft; flat '
                      'panels reported, accepted by W7)',
    'BUDGET.AO_LOD': 'LOD1 / LOD2 rendered AO against the LOD0 surface seen at the same place: mean bias per region '
                     'slot within 0.05 (soft; a LOD pop in brightness)',
}
AO_LERP_MAX = 0.10
AO_LOD_MAX = 0.05
AO_LOD_SAMPLES = 20000
AO_BAKE_SPEC = {'engine': 'CYCLES', 'device': 'CPU', 'samples': 128, 'distance_mm': 300.0, 'adaptive_sampling': False,
                'denoising': False}


def _ao_state(ctx):
    """The bake summary on the root empty (p26/bake.py writes it), or None."""
    root = ctx.scene.node(VS.NODE_ROOT)
    raw = root.get('padok_ao') if root is not None else None
    try:
        return json.loads(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _ao_corners(obj):
    """(COLOR_0.R per corner, the whole RGBA array) of a node's `padok` attribute, or (None, None)."""
    attr = obj.data.attributes.get('padok') if obj is not None and obj.type == 'MESH' else None
    if attr is None or attr.domain != 'CORNER' or attr.data_type not in ('FLOAT_COLOR', 'BYTE_COLOR'):
        return None, None
    col = np.empty(len(attr.data) * 4, np.float32)
    attr.data.foreach_get('color', col)
    col = col.reshape(-1, 4).astype(np.float64)
    return col[:, 0], col


def _ao_buried(obj, attr_name):
    at = obj.data.attributes.get(attr_name)
    if at is None or at.domain != 'POINT':
        return None
    b = np.zeros(len(obj.data.vertices), bool)
    at.data.foreach_get('value', b)
    return b


def _ao_lod_samples(ctx, AO, n, s, soup_n, n_samples, drop_wheels, seed=26):
    """Visible surface samples of one LOD body: n_samples points drawn area-uniformly on its triangles (fixed seed),
    minus the points inside another closed shell of the LOD itself (soup_n: what the renderer hides) and, with
    drop_wheels, inside the tyre cylinders (LOD2's baked static wheels). Returns (points, normals, rendered AO = the
    interpolated COLOR_0.R, region ids)."""
    R, col = _ao_corners(ctx.scene.node(n))
    P3 = s.V[s.tri_verts]
    a = 0.5 * np.linalg.norm(np.cross(P3[:, 1] - P3[:, 0], P3[:, 2] - P3[:, 0]), axis=1)
    rng = np.random.default_rng(seed)
    tri = rng.choice(len(a), size=n_samples, p=a / a.sum())
    r1, r2 = np.sqrt(rng.random(n_samples)), rng.random(n_samples)
    bc = np.stack([1.0 - r1, r1 * (1.0 - r2), r1 * r2], axis=1)
    P = (P3[tri] * bc[:, :, None]).sum(axis=1)
    keep = np.ones(n_samples, bool)
    W = ctx.design.get('wheels', {})
    if drop_wheels:
        for key in ('front', 'rear'):
            w = W.get(key, {})
            if 'hub' not in w:
                continue
            hx, hy, hz = (float(v) for v in w['hub'])
            rad, half = float(w['tyre_d']) / 2.0, float(w['section_w_max']) / 2.0
            for sy in (1.0, -1.0):
                keep &= ~((np.hypot(P[:, 0] - hx, P[:, 2] - hz) <= rad) & (np.abs(P[:, 1] - sy * hy) <= half))
    hidden, _ = AO.buried_points(soup_n, P + 0.3 * s.FN[tri], soup_n.global_shell(s)[s.tri_verts[tri, 0]], 0.001)
    keep &= ~hidden
    tri, bc, P = tri[keep], bc[keep], P[keep]
    return P, s.FN[tri], (R[s.tri_loops[tri]] * bc).sum(axis=1), np.rint(col[s.tri_loops[tri, 0], 3] * 8).astype(int)


def _ao_rules(ctx, grp, B):
    """BUDGET.AO_*: the wave-2 AO bake (p26/bake.py). AO_EDGE is geometric and runs on every build that has the LOD0
    receivers; the others need the bake (SKIP with the reason when the build ran with --ao off or is partial)."""
    try:
        import bake as AO
    except Exception as exc:  # the validator can run on a foreign blend without the generator
        for rid, title in AO_TITLES.items():
            ctx.add(rid, grp, title, 'SKIP', detail=f'p26/bake.py not importable: {type(exc).__name__}: {exc}')
        return
    state = _ao_state(ctx)
    baked = bool(state) and state.get('status') == 'baked'
    st = dict(AO.SETTINGS, **((state or {}).get('settings') or {}))
    frame = ctx.scene.frame

    def obj(n):
        o = ctx.scene.node(n)
        return o if o is not None and o.type == 'MESH' else None

    rec = [n for n in AO.RECEIVERS if obj(n) is not None]
    surf = {n: AO.Surf.from_object(n, obj(n), frame) for n in rec}
    buried = {n: _ao_buried(obj(n), AO.BURIED_ATTR) for n in rec}
    computed = [n for n in rec if buried[n] is None]
    if computed:  # no bake on this scene: the parity test the bake uses
        others = [n for n in AO.OCCLUDERS + AO.TYRES_LOD0 if obj(n) is not None]
        soup = AO.Soup([surf[n] for n in rec] + [AO.Surf.from_object(n, obj(n), frame) for n in others])
        for n in computed:
            s = surf[n]
            buried[n] = AO.buried_points(soup, s.V + st['burial_offset_mm'] * s.VN, soup.global_shell(s),
                                         st['parity_eps_mm'])[0]
    # ---- AO_EDGE (geometric)
    lim = float(B['ao_max_edge_mm_lod0_bodywork'])
    flat = float(st['split_flat_deg'])
    if not rec:
        ctx.add('BUDGET.AO_EDGE', grp, AO_TITLES['BUDGET.AO_EDGE'], 'SKIP', detail='no LOD0 receiver node')
    else:
        n_bent = n_flat = 0
        bent_max, eg = 0.0, []
        for n in rec:
            t = AO.poly_edge_table(surf[n])
            b = buried[n]
            long_ = (t['len'] > lim) & ~b[t['a']] & ~b[t['b']]
            bent = long_ & (t['bend'] > flat)
            n_bent += int(bent.sum())
            n_flat += int((long_ & ~bent).sum())
            if bent.any():
                bent_max = max(bent_max, float(t['len'][bent].max()))
                for i in np.flatnonzero(bent)[np.argsort(-t['len'][bent])][:3]:
                    mid = 0.5 * (surf[n].V[t['a'][i]] + surf[n].V[t['b'][i]])
                    eg.append(f"{n} {t['len'][i]:.0f} mm bend {t['bend'][i]:.1f} deg at FIA "
                              f"{np.round(mid).astype(int).tolist()}")
        build = ctx.options.get('build')
        split = (getattr(build, 'report', None) or {}).get('ao_split') if build is not None else None
        sp = f"; split pass +{split['tris_added']} tris (budget {split['budget']})" if split else ''
        ctx.add('BUDGET.AO_EDGE', grp, AO_TITLES['BUDGET.AO_EDGE'], ctx.ok(n_bent == 0, soft=True),
                {'bent_long_edges': n_bent, 'bent_len_mm_max': round(bent_max, 1)}, {'edge_mm': lim, 'flat_deg': flat},
                detail=(f'{n_flat} long visible edges on flat panels accepted (W7); buried vertices excluded'
                        f"{' (burial computed: no bake data)' if computed else ''}{sp}" + (f'; e.g. {eg[:4]}' if eg else '')),
                soft=True)
    if not baked:
        why = 'no AO bake data on the root empty' if not state else f"AO bake off ({state.get('reason', '')})"
        for rid in ('BUDGET.AO_BAKED', 'BUDGET.AO_SYMMETRY', 'BUDGET.AO_LERP', 'BUDGET.AO_LOD'):
            ctx.add(rid, grp, AO_TITLES[rid], 'SKIP', detail=why)
        return
    q = float(st['quantum'])
    # ---- AO_BAKED
    problems, means = [], {}
    for k, v in AO_BAKE_SPEC.items():
        got = state['settings'].get(k)
        bad = (not isinstance(got, (int, float)) or abs(float(got) - v) > 1e-9) if isinstance(v, float) else got != v
        if bad:
            problems.append(f'{k} {got!r} (spec {v!r})')
    lod_bodies = [n for n in ('body__lod1', 'body__lod2') if obj(n) is not None]
    unit_nodes = [n for n in VS.NODES_LOD0 + VS.NODES_LOD1 + [VS.NODE_PROXY]
                  if obj(n) is not None and n not in rec and n not in lod_bodies]
    for n in rec + lod_bodies + unit_nodes:
        R, _ = _ao_corners(obj(n))
        if R is None:
            problems.append(f'{n}: no FLOAT_COLOR corner attribute padok')
            continue
        means[n] = round(float(R.mean()), 4)
        if R.min() < 0.0 or R.max() > 1.0:
            problems.append(f'{n}: R outside [0, 1] ({R.min():.4f} .. {R.max():.4f})')
        off = float(np.abs(R * q - np.rint(R * q)).max())
        if off > 1e-3:
            problems.append(f'{n}: R off the 1/{int(q)} grid (max {off:.4f} of a step)')
        if n in unit_nodes and np.any(R != 1.0):
            problems.append(f'{n}: never baked, but R != 1.0 on {int((R != 1.0).sum())} corners')
        if n not in unit_nodes and R.mean() >= 0.999:
            problems.append(f'{n}: R is ~1.0 everywhere (not baked)')
    ctx.add('BUDGET.AO_BAKED', grp, AO_TITLES['BUDGET.AO_BAKED'], ctx.ok(not problems), means, AO_BAKE_SPEC, unit='',
            detail=('; '.join(problems[:8]) if problems else
                    f"sha256 {str(state.get('ao_sha256', ''))[:16]}, {state.get('probes', 0)} probes, "
                    f"bake {state.get('timings', {}).get('total', {})}"))
    # ---- AO_SYMMETRY
    worst, where = 0.0, ''
    for n in rec + lod_bodies:
        s = surf[n] if n in surf else AO.Surf.from_object(n, obj(n), frame)
        surf[n] = s
        R, _ = _ao_corners(obj(n))
        c, cm, _info = AO.mirror_corner_pairs(s, AO.MIRROR_FIA, st['mirror_tol_mm'], st['mirror_normal_deg'])
        if len(c):
            d = np.abs(R[c] - R[cm])
            k = int(np.argmax(d))
            if d[k] > worst:
                worst = float(d[k])
                where = f'{n} corner {int(c[k])} at FIA {np.round(s.V[s.loop_v[c[k]]]).astype(int).tolist()}'
    ctx.add('BUDGET.AO_SYMMETRY', grp, AO_TITLES['BUDGET.AO_SYMMETRY'], ctx.ok(worst <= 1.0 / q + 1e-6),
            round(worst, 5), round(1.0 / q, 5), unit='', detail=where)
    # ---- AO_LERP (the bake's Cycles midpoint probes against the vertex AO as stored now)
    le = state.get('long_edges') or {}
    bent_max = flat_max = 0.0
    n_bent = n_flat_over = n_all = 0
    for n in rec:
        v = le.get(n)
        if not v or not v.get('edges') or 'mid_ao' not in v:
            continue
        E = np.asarray(v['edges'], dtype=np.int64)
        if E.max() >= len(surf[n].V):
            continue  # the mesh changed after the bake
        R, _ = _ao_corners(obj(n))
        vm = surf[n].vertex_mean(R)
        err = np.abs(np.asarray(v['mid_ao'], dtype=np.float64) - 0.5 * (vm[E[:, 0]] + vm[E[:, 1]]))
        bent = np.asarray(v['bend_deg'], dtype=np.float64) > flat
        n_all += len(err)
        n_bent += int(bent.sum())
        if bent.any():
            bent_max = max(bent_max, float(err[bent].max()))
        if (~bent).any():
            flat_max = max(flat_max, float(err[~bent].max()))
            n_flat_over += int((err[~bent] > AO_LERP_MAX).sum())
    if not n_all:
        ctx.add('BUDGET.AO_LERP', grp, AO_TITLES['BUDGET.AO_LERP'], 'SKIP', detail='no long-edge probes in the bake data')
    else:
        ctx.add('BUDGET.AO_LERP', grp, AO_TITLES['BUDGET.AO_LERP'], ctx.ok(bent_max <= AO_LERP_MAX, soft=True),
                {'bent_edges': n_bent, 'bent_abs_err_max': round(bent_max, 4)}, AO_LERP_MAX, unit='',
                detail=f'{n_all} long visible edges probed; flat panels: {n_flat_over} over {AO_LERP_MAX} '
                       f'(max {flat_max:.3f}), accepted by W7', soft=True)
    # ---- AO_LOD: at visible surface samples of each coarse LOD, its rendered AO against the LOD0 surface a viewer sees
    # there (the transfer's own lookup: along the normal from outside), per region slot
    if not lod_bodies:
        ctx.add('BUDGET.AO_LOD', grp, AO_TITLES['BUDGET.AO_LOD'], 'SKIP', detail='no LOD1 / LOD2 body')
    else:
        src = rec + [n for n in AO.UNIT_SOURCES if obj(n) is not None]
        for n in src:
            if n not in surf:
                surf[n] = AO.Surf.from_object(n, obj(n), frame)
        masks = [~buried[n][surf[n].tri_verts].all(axis=1) if n in rec else None for n in src]
        soup_src = AO.Soup([surf[n] for n in src], masks)
        src_ao = [_ao_corners(obj(n))[0] if n in rec else np.ones(len(surf[n].loop_v)) for n in src]
        worst, rows = 0.0, {}
        for n in lod_bodies:
            tyres = [t for t in VS.NODES_LOD1 if t != n and obj(t) is not None] if n == 'body__lod1' else []
            parts = [surf[n]] + [AO.Surf.from_object(t, obj(t), frame) for t in tyres]
            P, N, val, reg_s = _ao_lod_samples(ctx, AO, n, surf[n], AO.Soup(parts), AO_LOD_SAMPLES, n == 'body__lod2')
            ref = AO.sample_surface(soup_src, src_ao, P, N, 1.0, st)[0]
            d = val - ref
            for r in np.unique(reg_s).tolist():
                m = reg_s == r
                if m.sum() >= 0.02 * len(d):
                    bias = float(d[m].mean())
                    rows[f'{n}.{VS.REGIONS.get(r, r)}'] = [round(bias, 3), round(float(np.abs(d[m]).mean()), 3)]
                    worst = max(worst, abs(bias))
        ctx.add('BUDGET.AO_LOD', grp, AO_TITLES['BUDGET.AO_LOD'], ctx.ok(worst <= AO_LOD_MAX, soft=True),
                round(worst, 4), AO_LOD_MAX, unit='',
                detail=f'[mean LODn - LOD0, mean |LODn - LOD0|] per slot over {AO_LOD_SAMPLES} surface samples per LOD '
                       f'(visible ones, slots with >= 2 % of them): {rows}', soft=True)

# ============================================================================== palette (data only)

COLOUR_FIELDS = ('crown', 'prow', 'blade', 'carbon', 'cover', 'cover_ring', 'endplate', 'accent_line', 'lip')
SLOT_NAMES = ('carbon', 'prow', 'crown', 'blade', 'tcam', 'endplate', 'accent_line', 'lip', 'halo')  # halo: E40
TYRE_NAMES = ('rubber', 'compound', 'rim', 'cover', 'cover_ring', 'hole', 'nut', 'inner')
CVD_KINDS = ('normal', 'deutan', 'protan', 'tritan')
PADOK_DESIGN_KEY = 'padok'
# fallbacks when the generator registry is not importable (standalone validator runs on a foreign blend)
GHOST_OFFICIAL_DEFAULT = '#F2C14E'


def _registry():
    """The generator registry module when validate_scene could import it (never edited here), else None."""
    return getattr(VS, '_REG', None)


def _flat(pal):
    """A registry PALETTES entry as the flat design shape (slots + cover / cover_ring / hub, number_field, fields)."""
    slots = dict(pal.get('slots', {}))
    tyre = pal.get('tyre', {})
    slots.setdefault('cover', tyre.get('cover'))
    slots.setdefault('cover_ring', tyre.get('cover_ring'))
    slots['hub'] = tyre.get('nut')
    if tyre.get('rim'):
        slots['rim'] = tyre['rim']
    if pal.get('number_field'):
        slots['number_field'] = pal['number_field']
    if pal.get('fields'):
        slots['fields'] = pal['fields']
    return {k: v for k, v in slots.items() if v}


def palettes(design):
    """{name: flat palette} for the colour rules. W2 livery (lead decision W8): the shipped cars come from the generator
    registry (Padok = registry 'C' under the design key 'padok', the five rivals under their design keys); the design's
    livery.palettes copy is used only when the registry is not importable (PALETTE.COPIES keeps the two equal). The
    comparison mappings (registry A / B, design livery.directions) come as 'direction_<key>'."""
    liv = design['livery']
    R = _registry()
    out = {}
    if R is not None and hasattr(R, 'SHIPPED_PALETTES'):
        for k in R.SHIPPED_PALETTES:
            out[PADOK_DESIGN_KEY if k == R.PADOK_PALETTE else k] = _flat(R.PALETTES[k])
        shipped = set(R.SHIPPED_PALETTES)
    else:
        out = {k: dict(v) for k, v in (liv.get('palettes') or {}).items() if isinstance(v, dict) and 'crown' in v}
        shipped = set()
    for k, v in (liv.get('directions') or {}).items():
        if isinstance(v, dict) and 'crown' in v:
            out[f'direction_{k}'] = v
    for k, v in VS.REGISTRY_PALETTES.items():
        if k not in shipped and 'crown' in v.get('slots', {}):
            out[f'direction_{k}'] = _flat(v)
    return out


def _de76(h1, h2):
    def lab(h):
        r, g, b = G.srgb_to_linear(G.hex_rgb(h) / 255.0)
        X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
        Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
        Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
        f = [t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116 for t in (X, Y, Z)]
        return np.array([116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])])
    return float(np.linalg.norm(lab(h1) - lab(h2)))


@check
def palette(ctx):
    grp = 'Palette'
    P = palettes(ctx.design)
    A = ctx.design['acceptance']['palette']
    R = _registry()
    whites, blacks = [], []
    for name, p in P.items():
        for f in COLOUR_FIELDS + ('hub', 'tcam'):
            h = p.get(f)
            if not isinstance(h, str) or not h.startswith('#'):
                continue
            rgb = G.hex_rgb(h)
            if rgb.min() > A['white_max_srgb']:
                whites.append(f'{name}.{f} {h}')
            if rgb.max() < A['black_min_srgb']:
                blacks.append(f'{name}.{f} {h}')
    ctx.add('PALETTE.WHITES', grp, f'No colour whiter than sRGB {A["white_max_srgb"]} (min channel)', ctx.ok(not whites), whites, A['white_max_srgb'])
    ctx.add('PALETTE.BLACKS', grp, f'No colour blacker than sRGB {A["black_min_srgb"]} (max channel)', ctx.ok(not blacks), blacks, A['black_min_srgb'])
    gc = {}
    for name, p in P.items():
        if name.startswith('padok') or name.startswith('direction_'):
            gc[name] = round(abs(G.lab_L(p['carbon']) - G.lab_L(p['prow'])), 2)
    graphite = {k: v for k, v in gc.items() if k in ('padok', 'direction_A')}
    others = {k: v for k, v in gc.items() if k not in graphite}
    ok = all(v >= A['graphite_vs_carbon_dL_min'] for v in graphite.values()) and graphite
    ctx.add('PALETTE.GRAPHITE_CARBON', grp, 'Graphite prow vs carbon dL* >= 7 (Padok / direction A)', ctx.ok(bool(ok)), graphite,
            A['graphite_vs_carbon_dL_min'])
    if others:
        ok2 = all(v >= A['graphite_vs_carbon_dL_min'] for v in others.values())
        ctx.add('PALETTE.PROW_CARBON_OTHER', grp, 'Prow vs carbon dL* >= 7 for the other livery directions (soft)', ctx.ok(ok2, soft=True),
                others, A['graphite_vs_carbon_dL_min'], soft=True,
                detail='a navy prow sits close to carbon in lightness; the prow/carbon border then reads by hue only')
    # W2 livery (lead decision W8): the six shipped crowns (Padok + the five rivals), every pair >= 12 under all four
    # vision types (tritan is gated now), and every rival >= 12 from the official (gold) ghost under all four
    grid = {k: v for k, v in P.items() if not k.startswith('direction_')}
    need = A['rival_min_dE_oklab_all_cvd']
    res = {}
    names = sorted(grid)
    for kind in CVD_KINDS:
        best = (math.inf, None)
        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                d = G.delta_e_ok(grid[names[i]]['crown'], grid[names[j]]['crown'], kind)
                if d < best[0]:
                    best = (d, f'{names[i]}/{names[j]}')
        res[kind] = [round(best[0], 1), best[1]]
    ok = all(res[k][0] >= need for k in CVD_KINDS) and len(grid) >= 2
    ctx.add('PALETTE.RIVALS_CVD', grp, 'Crowns of the six cars (Padok + 5 rivals): every pair dE(OKLab x100) >= 12 under '
            'normal / deutan / protan / tritan vision (W8)', ctx.ok(ok), res, need,
            detail=f'{len(grid)} crowns: ' + ', '.join(f'{k} {grid[k]["crown"]}' for k in names))
    ghosts = dict(getattr(R, 'GHOSTS', {}) or {}) if R is not None else {}
    official = ghosts.pop('official', GHOST_OFFICIAL_DEFAULT)
    rivals = [k for k in names if k != PADOK_DESIGN_KEY]
    worst = (math.inf, None)
    for k in rivals:
        for kind in CVD_KINDS:
            d = G.delta_e_ok(grid[k]['crown'], official, kind)
            if d < worst[0]:
                worst = (d, f'{k} {kind}')
    # W2 gate fix r2 (proposal, pending the lead's ratification): the official (gold) ghost is a SOLO feature - Game.js
    # #updateGhost hides it whenever opponents are on track ("в състезание позлатеният официален дух ... объркващо"), so
    # it never shares the screen with a rival; the rule is reported (soft), the race-rival (fuchsia) ghost below too
    ctx.add('PALETTE.GHOST', grp, f'Rival crowns dE(OKLab x100) >= 12 from the official ghost {official} under all four '
            'vision types (W8; soft since W2 gate fix r2: the official ghost is solo-only, Game.js #updateGhost)',
            ctx.ok(worst[0] >= need and bool(rivals), soft=True), [round(worst[0], 1), worst[1]], need, soft=True)
    soft = {}
    for g, h in ghosts.items():
        w = (math.inf, None)
        for k in rivals:
            for kind in CVD_KINDS:
                d = G.delta_e_ok(grid[k]['crown'], h, kind)
                if d < w[0]:
                    w = (d, f'{k} {kind}')
        soft[f'{g} {h}'] = [round(w[0], 1), w[1]]
    if soft:
        ctx.add('PALETTE.GHOST_OTHER', grp, 'Rival crowns >= 12 from the other ghost tints (rival fuchsia, personal blue; '
                'soft, reported)', ctx.ok(all(v[0] >= need for v in soft.values()), soft=True), soft, need, soft=True)
    red = ctx.design['livery']['red_budget']
    n = len(red['motifs'])
    # D5-REVISED: in the Padok livery C red is the canvas, so the v1.1 motif cap (A's red accents) is reported only
    ctx.add('PALETTE.RED_MOTIFS', grp, 'Red accent motifs <= 3 (v1.1 rule for direction A; reported only since D5-REVISED: '
            'red is the canvas in C)', ctx.ok(n <= A['red_motifs_per_view_max'], soft=True), n, A['red_motifs_per_view_max'],
            unit='motifs', soft=True)
    inks = ['#F4F2EC', '#16181D']
    # template v3 (D5-REVISED): the nose number, the driver code and the safety decal sit on the upper canvas (crown);
    # gate fix r3: the fin is engine-cover canvas (crown) too, and C has no number fields - the ink sits straight on the
    # region (a palette with a number_field, A / B, prints on the field). design numbers.ink_rule: >= 4.5:1, or >= 3.0:1
    # for glyphs at least numbers.large_glyph_mm tall (WCAG AA large text / graphics); every panel here qualifies
    nb = ctx.design['numbers']
    large = float(nb.get('large_glyph_mm', 0.0))
    # W2 integration: the number / code panels are the livery.padok_marks rows with flag 'number' (placed on the built
    # surface; a rival's runtime canvas draws into the same islands), each with its ground region and glyph height;
    # a design without them falls back to the W0/W1 canvas panel plan (numbers.panels)
    rows = [m for m in ctx.design['livery'].get('padok_marks', [])
            if m.get('flag') == 'number' and m.get('status') != 'not drawn' and m.get('ground_region')]
    if rows:
        glyph = {m['id']: float(m.get('size_mm', 0.0)) for m in rows}
        panels = {m['id']: m['ground_region'] for m in rows}
    else:
        glyph = {'nose_number': nb['panels']['nose_number'].get('digit_h', 0),
                 'fin_number': nb['panels']['fin_number'].get('digit_h', 0),
                 'name_code': nb['panels']['name_code'].get('letter_h', 0),
                 'safety_decal': nb['panels']['safety_decal'].get('d', 0)}
        fin_region = 'crown' if 'fin both faces' in ' '.join(ctx.design['livery']['region_rules'].get('crown', [])) else 'prow'
        panels = {'nose_number': 'crown', 'fin_number': fin_region, 'name_code': 'crown', 'safety_decal': 'crown'}
    worst = (math.inf, None, 4.5)
    for name, p in P.items():
        for panel, region in panels.items():
            under = (p.get('fields') or {}).get(panel) or p.get('number_field') or p[region]
            need_c = 3.0 if large and float(glyph[panel]) >= large else 4.5
            best = max((G.contrast_ratio(under, c), c) for c in [p['crown'], p['prow'], p['blade']] + inks)
            if best[0] / need_c < worst[0] / worst[2]:
                worst = (best[0], f'{name}.{panel} on {region} {under}: ink {best[1]} (needs {need_c}:1, glyph '
                                  f'{glyph[panel]} mm)', need_c)
    ctx.add('PALETTE.NUMBER_INK', grp, 'Number / code / decal ink contrast (best of crown, prow, blade, #F4F2EC, #16181D) '
            '>= 4.5:1, >= 3.0:1 for glyphs >= numbers.large_glyph_mm', ctx.ok(worst[0] >= worst[2]), round(worst[0], 2),
            worst[2], unit=':1', detail=worst[1])
    if R is None or not hasattr(R, 'SHIPPED_PALETTES'):
        for rid in ('PALETTE.COPIES', 'PALETTE.RIVAL_LAYOUT', 'PALETTE.CALM_WHEELS', 'PALETTE.LOD2_WHEELS'):
            ctx.add(rid, grp, rid, 'SKIP', detail='generator registry not importable (standalone run)')
        return
    _palette_registry_rules(ctx, grp, R)


def _palette_registry_rules(ctx, grp, R):
    """W2 livery rules that need the generator registry (the full palettes, tyre zones and tables)."""
    D = (ctx.design['livery'].get('palettes') or {})
    # the design's copy equals the registry (slots, tyre zones, the flat legacy tyre keys)
    diff = []
    for k in R.SHIPPED_PALETTES:
        dk = PADOK_DESIGN_KEY if k == R.PADOK_PALETTE else k
        pal, d = R.PALETTES[k], D.get(dk)
        if d is None:
            diff.append(f'{dk}: missing in design livery.palettes')
            continue
        for s_ in SLOT_NAMES:
            if str(d.get(s_, '')).upper() != pal['slots'][s_].upper():
                diff.append(f'{dk}.{s_}: design {d.get(s_)} registry {pal["slots"][s_]}')
        dt = d.get('tyre') or {}
        for z in TYRE_NAMES:
            if str(dt.get(z, '')).upper() != pal['tyre'][z].upper():
                diff.append(f'{dk}.tyre.{z}: design {dt.get(z)} registry {pal["tyre"][z]}')
        for flat, z in (('cover', 'cover'), ('cover_ring', 'cover_ring'), ('hub', 'nut'), ('rim', 'rim')):
            if flat in d and str(d[flat]).upper() != pal['tyre'][z].upper():
                diff.append(f'{dk}.{flat}: design {d[flat]} registry tyre.{z} {pal["tyre"][z]}')
        for key in ('number', 'marks'):
            if key in pal and d.get(key) != pal[key]:
                diff.append(f'{dk}.{key}: design {d.get(key)} registry {pal[key]}')
    ctx.add('PALETTE.COPIES', grp, 'design livery.palettes equals p26/registry.py PALETTES for the six shipped cars (slots, '
            'tyre zones, numbers, marks switch)', ctx.ok(not diff), len(diff), 0, unit='differences', detail='; '.join(diff[:8]))
    # rival layout rules (W8): the old split-crease band invisible, the mouth frame = the lower band, no near-black lower
    # band, flaps that read against the main planes, no Padok red, no Padok marks, calm dark wheels
    bad = []
    for k in R.RIVAL_PALETTES:
        pal = R.PALETTES[k]
        s = pal['slots']
        if s['accent_line'].upper() != s['crown'].upper():
            bad.append(f'{k}: accent_line {s["accent_line"]} != crown')
        if s['lip'].upper() != s['prow'].upper():
            bad.append(f'{k}: lip {s["lip"]} != prow')
        if G.lab_L(s['prow']) < 25.0:
            bad.append(f'{k}: lower band L* {G.lab_L(s["prow"]):.1f} < 25 (reads black at thumbnails)')
        if _de76(s['blade'], s['prow']) < 25.0:
            bad.append(f'{k}: flaps vs main planes dE76 {_de76(s["blade"], s["prow"]):.1f} < 25 (aero modes do not read)')
        reds = [n for n, h in list(s.items()) + [('nut', pal['tyre']['nut'])] if _de76(h, '#E10600') < 20.0]
        if reds:
            bad.append(f'{k}: Padok red on {reds}')
        if pal.get('marks'):
            bad.append(f'{k}: marks on (uMarksOn must be 0)')
    ctx.add('PALETTE.RIVAL_LAYOUT', grp, 'Rivals: accent_line = crown, lip = prow, lower band L* >= 25, flaps >= dE76 25 from '
            'the main planes, no Padok red (dE76 >= 20), no Padok marks (W8)', ctx.ok(not bad), len(bad), 0, unit='issues',
            detail='; '.join(bad[:8]))
    # calm wheels (W4) on every shipped car: dark cover without a ring, a dark rim (no light ring), a satin nut
    tf = getattr(R, 'TYRE_FINISH', {})
    bad = []
    for k in R.SHIPPED_PALETTES:
        t = R.PALETTES[k]['tyre']
        if t['cover_ring'].upper() != t['cover'].upper():
            bad.append(f'{k}: cover ring {t["cover_ring"]} != cover')
        if G.lab_L(t['cover']) > 12.0:
            bad.append(f'{k}: cover L* {G.lab_L(t["cover"]):.1f} > 12')
        if G.lab_L(t['rim']) > 25.0:
            bad.append(f'{k}: rim L* {G.lab_L(t["rim"]):.1f} > 25 (a light ring)')
    nut_rough = float(tf.get('nut', {}).get('rough', 0.0))
    if nut_rough < 0.45:
        bad.append(f'nut roughness {nut_rough} < 0.45 (not satin)')
    ctx.add('PALETTE.CALM_WHEELS', grp, 'Calm wheels on every shipped car: cover L* <= 12 with no ring, rim L* <= 25, satin '
            'nut (roughness >= 0.45) (W4)', ctx.ok(not bad), len(bad), 0, unit='issues', detail='; '.join(bad[:8]))
    # LOD2 wheels (W8): each tyre zone's colour vs the colour of the slot build_lod maps it to, in every shipped palette;
    # the nut (identity colour, sub-pixel beyond the LOD2 switch) is reported, not gated
    remap = getattr(R, 'LOD2_WHEEL_REMAP', {})
    worst, per = (0.0, None), {}
    for k in R.SHIPPED_PALETTES:
        pal = R.PALETTES[k]
        for z, slot in remap.items():
            d = _de76(pal['tyre'][z], pal['slots'][slot])
            if z == 'nut':
                per[k] = round(d, 1)
                continue
            if d > worst[0]:
                worst = (d, f'{k}.{z} {pal["tyre"][z]} -> {slot} {pal["slots"][slot]}')
    ok = bool(remap) and worst[0] <= 6.0 and set(remap) == set(TYRE_NAMES)
    ctx.add('PALETTE.LOD2_WHEELS', grp, 'LOD2 wheels keep their LOD1 colours: every tyre zone (but the nut) within dE76 6 of '
            'the body slot registry.LOD2_WHEEL_REMAP sends it to, in every shipped palette (W8)', ctx.ok(ok),
            round(worst[0], 2), 6.0, unit='dE76', detail=f'worst {worst[1]}; nut (reported) dE76 {per}')
    _metal_heat(ctx, grp, R)
    _inlet_interior(ctx, grp)


def _metal_heat(ctx, grp, R):
    """W9: the tailpipe's heat tint is a vertex zone - on the body's metal-flag faces A carries the metal zone (0 steel,
    1 heat, 2 soot), the heat faces exist and lie within heat_len_mm (+1) of the exit plane, the soot faces (the bore)
    exist."""
    rid, title = 'PALETTE.METAL_HEAT', 'Tailpipe heat tint as a metal zone (flag 2 faces: zone 0 steel / 1 heat / 2 soot; ' \
                                       'heat only on the last heat_len_mm and the exit annulus, soot in the bore) (W9)'
    mz = getattr(R, 'METAL_ZONE', None)
    body = ctx.scene.mesh('body')
    ex = ctx.scene.anchors().get('exhaust_fia')
    if mz is None or body is None or body.flag is None or ex is None:
        ctx.add(rid, grp, title, 'SKIP', detail='no METAL_ZONE, body flags or exhaust anchor')
        return
    met = body.flag == 2
    zones = sorted(set(int(v) for v in body.region[met]))
    heat = met & (body.region == int(mz['heat']))
    C = body.V[body.T].mean(axis=1)
    axis = np.array(ex['dir'], float)
    back = (np.array(ex['pos'], float)[None, :] - C) @ axis  # mm ahead of the exit plane along the pipe
    far = float(back[heat].max()) if heat.any() else None
    soot = met & (body.region == int(mz.get('soot', -1)))
    allowed = {int(mz['steel']), int(mz['heat'])} | ({int(mz['soot'])} if 'soot' in mz else set())
    ok = heat.any() and set(zones) <= allowed and far is not None and far <= float(mz['heat_len_mm']) + 1.0 \
        and ('soot' not in mz or bool(soot.any()))
    ctx.add(rid, grp, title, ctx.ok(ok), {'metal_faces': int(met.sum()), 'heat_faces': int(heat.sum()),
                                          'soot_faces': int(soot.sum()), 'zones': zones,
                                          'heat_farthest_from_exit_mm': None if far is None else round(far, 1)},
            float(mz['heat_len_mm']))


def _inlet_interior(ctx, grp):
    """W1 (lead decision): no red or blue sliver inside a mouth. Oblique view rays (yaw -40..40, pitch -25..20 deg, the
    hero / 3/4 / chase directions) through a 9 x 9 grid over each sidepod inlet aperture and 7 x 7 over the airbox kite,
    against the whole LOD0 body: a first hit deeper than 6 mm behind the inlet face (inside the mouth, past the lip's
    4 mm edge round) must be carbon. Rays whose first hit is ahead of that (the surround, the lip) do not enter."""
    rid = 'PALETTE.INLET_INTERIOR'
    title = 'Inside the sidepod inlets and the airbox mouth only carbon is seen (oblique rays; W1: no red / blue sliver)'
    body = ctx.scene.mesh('body')
    if body is None or body.region is None:
        ctx.add(rid, grp, title, 'SKIP', detail='no body regions')
        return
    bvh = body.bvh()
    yaws, pitches = (-40.0, -20.0, 0.0, 20.0, 40.0), (-25.0, 0.0, 20.0)
    fails, entered = [], 0
    d = ctx.design['sidepods']['inlet']
    yi, zb, zt = float(d['inner_edge']['Y']), float(d['bottom_Z']), float(d['top_Z'])
    yob, yot = float(d['outer_edge']['Y_bottom']), float(d['outer_edge']['Y_top'])
    rake = math.tan(math.radians(d['face_rake_fwd_deg']))
    sweep = (1180.0 - 960.0) / (yot - yi)

    def x_side(y, z):
        return 960.0 + (y - yi) * sweep + (zt - z) * rake

    ab = ctx.design['engine_cover']['airbox']
    kite = ab['inlet_kite_YZ']
    sy, sz = float(kite['side'][0]), float(kite['side'][1])
    ktop, kbot = float(kite['top'][1]), float(kite['bottom'][1])
    lean = math.tan(math.radians(ab['inlet_face_lean_fwd_deg']))

    def x_airbox(y, z):
        return float(ab['inlet_plane_X']) - (z - sz) * lean

    probes = []  # (label, origin point on the face, face-x function, side sign for the yaw)
    for side in (1, -1):
        for s in np.linspace(0.1, 0.9, 9):
            for t in np.linspace(0.1, 0.9, 9):
                y = (yi + (yob - yi) * s) * (1 - t) + (yi + (yot - yi) * s) * t
                z = zb + (zt - zb) * t
                probes.append(('sidepod', np.array([x_side(y, z), side * y, z]), x_side, side))
    for u in np.linspace(-0.7, 0.7, 7):
        for v in np.linspace(-0.7, 0.7, 7):
            if abs(u) + abs(v) > 0.75:
                continue
            y = u * sy
            z = sz + v * ((ktop - sz) if v > 0 else (sz - kbot))
            probes.append(('airbox', np.array([x_airbox(y, z), y, z]), x_airbox, 1 if y >= 0 else -1))
    for label, p, xf, side in probes:
        for yaw in yaws:
            for pitch in pitches:
                a, b = math.radians(yaw), math.radians(pitch)
                dv = np.array([math.cos(a) * math.cos(b), -side * math.sin(a) * math.cos(b), math.sin(b)])
                o = p - dv * 20.0
                loc, _n, idx, _dist = bvh.ray_cast(Vector(o.tolist()), Vector(dv.tolist()), 3000.0)
                if loc is None:
                    continue
                depth = float(loc.x) - xf(abs(float(loc.y)) if label == 'sidepod' else float(loc.y), float(loc.z))
                if depth <= 6.0:
                    continue
                entered += 1
                reg_ = int(body.region[idx])
                if reg_ != 0:
                    fails.append({'mouth': label, 'yaw_pitch': [yaw, pitch], 'hit': [round(float(loc.x), 1),
                                  round(float(loc.y), 1), round(float(loc.z), 1)], 'region': reg_,
                                  'flag': int(body.flag[idx]) if body.flag is not None else None})
    ctx.add(rid, grp, title, ctx.ok(not fails and entered > 0), {'rays_inside': entered, 'non_carbon': len(fails),
                                                                 'first': fails[:6]}, 0, unit='faces')


# ============================================================================== running gear: the game's pivot, uprights, pickups (W1-G5)


def _corner_links(ctx, w):
    """[(name, inboard, outboard, section)] of one corner: generator anchors (snapped), else the design (mirrored)."""
    declared = ctx.scene.anchors().get('links_fia')
    if declared:
        return [(l['name'], np.array(l['in'], float), np.array(l['out'], float), l['section'])
                for l in declared if l.get('corner') == w]
    side = -1.0 if w[1] == 'l' else 1.0
    axle = 'front' if w[0] == 'f' else 'rear'
    return [(n, np.array([a[0], side * a[1], a[2]], float), np.array([b[0], side * b[1], b[2]], float), s)
            for n, a, b, s in ctx.design['suspension']['links_right_side'][axle]]


def _poses(D, front):
    steer = D['wheels']['steer_visible_max_rad']
    heave = D['wheels']['heave_check_mm']
    return [(float(s), h) for s in (np.linspace(-steer, steer, 7) if front else [0.0]) for h in (-heave, 0.0, heave)]


def _pivot(D, w, which):
    """(origin, axis) of the steering rotation: 'hub' = the game's (car.js: the steer group sits at the hub and turns
    about its rotation.y, a vertical axis through the hub centre); 'kingpin' = the real car's (the ball joints)."""
    hub = np.array(VS.HUBS_FIA[w], float)
    if which == 'hub' or w[0] == 'r':
        return hub, np.array([0.0, 0.0, 1.0])
    return kingpin(D, -1 if w[1] == 'l' else 1)


@check
def steer_running_gear(ctx):
    """W1-G5. The game steers each front wheel about a VERTICAL axis through its hub (car.js wheel.steer.rotation.y,
    carModel.js steer group at the hub) and the uprights with it (body^-1 * wheelSteer), while STEER.FRONT / STEER.LINKS
    pose the real car's kingpin. Both matter: the kingpin for plausibility, the hub pivot for what is drawn.
    STEER.GAME_PIVOT.FRONT / .LINKS repeat the tyre and link checks about the hub pivot; STEER.UPRIGHTS poses the wheel
    bodywork (part ids 4-7) with its wheel (both pivots at the front, heave at the rear) against the rest of the body
    and against its corner's links outside the drum (the links end inside the drum by design); STEER.PICKUPS_SNAPPED
    reports the generator's inboard-pickup snap (spec 1.3: inboard points snapped to the body along -Y)."""
    grp = 'Steering and heave'
    D = ctx.design
    body = ctx.scene.mesh('body')
    if body is None:
        for rid in ('STEER.GAME_PIVOT.FRONT', 'STEER.GAME_PIVOT.LINKS', 'STEER.UPRIGHTS'):
            ctx.add(rid, grp, rid, 'SKIP', detail='node "body" not found')
        return
    secs = D['suspension']['sections']
    inner_zone = {v: k for k, v in VS.TYRE_ZONES.items()}.get('inner')
    C = body.V[body.T].mean(axis=1)
    part = body.part if body.part is not None else np.zeros(len(body.T), int)
    # ---- tyres and links about the game's pivot (same obstacle sets and exemptions as STEER.FRONT / STEER.LINKS)
    tyre_res, link_res = {}, {}
    for w in ('fl', 'fr'):
        ty = ctx.scene.mesh(f'wheel_{w}_tyre')
        if ty is None:
            continue
        hub = np.array(VS.HUBS_FIA[w], float)
        rim_r = D['wheels']['front']['rim_lip_outer_d'] / 2
        half_w = D['wheels']['front']['section_w_max'] / 2 + 5
        rel = C - hub
        keep = ~np.isin(part, [4, 5, 6, 7])
        keep &= ~((np.hypot(rel[:, 0], rel[:, 2]) < rim_r) & (np.abs(rel[:, 1]) < 200))
        keep &= (np.abs(rel) < 700).all(axis=1)
        obst = body.subset(keep, f'body near {w}')
        ob_bvh = None if obst.empty else obst.bvh()
        origin, axis = _pivot(D, w, 'hub')
        worst = {'clearance': math.inf, 'pose': None, 'at': None}
        inter_total = 0
        T_solid = ty.T if inner_zone is None or ty.region is None else ty.T[ty.region != inner_zone]
        lworst = (math.inf, None)
        for s, h in _poses(D, True):
            V = G.rotate_about_axis(ty.V, origin, axis, s)
            V[:, 2] += h
            if ob_bvh is not None:
                tb = bvh_of(V, ty.T)
                inter = len(tb.overlap(ob_bvh))
                inter_total += inter
                lo, hi = V.min(0) - 60, V.max(0) + 60
                cand = obst.V[np.all((obst.V >= lo) & (obst.V <= hi), axis=1)]
                d1, w1 = min_distance(V[::2], ob_bvh, 60.0)
                d2, w2 = min_distance(cand, tb, 60.0) if len(cand) else (math.inf, None)
                dd, wh = (d1, w1) if d1 <= d2 else (d2, w2)
                if inter:
                    dd = 0.0
                if dd < worst['clearance']:
                    worst = {'clearance': dd, 'pose': {'steer_rad': round(s, 3), 'heave_mm': h}, 'at': wh}
            tsb = bvh_of(V, T_solid)
            hub_p = hub + np.array([0, 0, h])
            ax_w = G.rotate_about_axis(np.array([[0.0, 1.0, 0.0]]), np.zeros(3), axis, s)[0]
            for name, a, b, sec in _corner_links(ctx, w):
                b = G.rotate_about_axis(b[None], origin, axis, s)[0] + np.array([0, 0, h])
                pts = G.capsule_samples(a, b, 5.0)
                rr = pts - hub_p
                along = rr @ ax_w
                radial = np.linalg.norm(rr - np.outer(along, ax_w), axis=1)
                pts = pts[~((radial < rim_r) & (np.abs(along) < half_w))]
                if not len(pts):
                    continue
                dd, _ = min_distance(pts, tsb, 80.0)
                c = dd - secs[sec]['thick'] / 2
                if c < lworst[0]:
                    lworst = (c, {'link': name, 'steer_rad': round(s, 3), 'heave_mm': h})
        tyre_res[w] = {'min_clearance': None if math.isinf(worst['clearance']) else round(worst['clearance'], 1),
                       'worst_pose': worst['pose'], 'intersections': inter_total,
                       'near_point': None if worst['at'] is None else [round(v) for v in worst['at'][1]]}
        link_res[w] = {'min_clearance': None if math.isinf(lworst[0]) else round(lworst[0], 1), 'worst': lworst[1]}
    if tyre_res:
        ok = all(v['intersections'] == 0 and (v['min_clearance'] is None or v['min_clearance'] > 0) for v in tyre_res.values())
        ctx.add('STEER.GAME_PIVOT.FRONT', grp, 'Front tyres clear the body about the game pivot (vertical axis through the '
                'hub) through +-0.667 rad x +-25 mm (incl. FW, wake boards)', ctx.ok(ok), tyre_res, '> 0 mm, 0 intersections',
                detail='as STEER.FRONT, but posed the way car.js draws it (wheel.steer.rotation.y at the hub)')
        ok = all(v['min_clearance'] is None or v['min_clearance'] > 0 for v in link_res.values())
        ctx.add('STEER.GAME_PIVOT.LINKS', grp, 'Front links clear the steered tyre and rim about the game pivot (half '
                'thickness as radius)', ctx.ok(ok), link_res, '> 0 mm',
                detail='as STEER.LINKS, outboard ends turning with the wheel about the hub; inside the rim barrel exempt')
    else:
        for rid in ('STEER.GAME_PIVOT.FRONT', 'STEER.GAME_PIVOT.LINKS'):
            ctx.add(rid, grp, rid, 'SKIP', detail='no front tyre meshes')
    # ---- wheel bodywork posed with its wheel: vs the rest of the body and vs its links outside the drum
    up_res = {}
    wb = D.get('wheel_bodywork', {})
    for w, pid in (('fl', 4), ('fr', 5), ('rl', 6), ('rr', 7)):
        up_mask = part == pid
        if not up_mask.any():
            continue
        up = body.subset(up_mask, f'upright {w}')
        hub = np.array(VS.HUBS_FIA[w], float)
        drum = wb.get('front' if w[0] == 'f' else 'rear', {}).get('drum', {})
        r_drum = float(drum.get('r', 0.0))
        a_in, a_out = (float(v) - abs(hub[1]) for v in drum.get('Y', (abs(hub[1]), abs(hub[1]))))
        sgn = -1.0 if w[1] == 'l' else 1.0
        # the links END in the drum (their ball joints are inside it), so the drum itself is not an obstacle for
        # them: only the appendages outside the drum cylinder are (scoop mouth and duct, fence, winglets)
        uc = up.V[up.T].mean(axis=1) - hub
        ua = uc[:, 1] * sgn
        ur = np.hypot(uc[:, 0], uc[:, 2])
        dome = max([float(da) for _r, da in drum.get('face', [])] or [0.0])  # the inboard face domes this far
        app = up.subset(~((ur <= r_drum + 0.5) & (ua >= a_in - dome - 1.0) & (ua <= a_out + 0.5)), f'upright {w} appendages')
        rel = C - hub
        keep = ~np.isin(part, [4, 5, 6, 7]) & (np.abs(rel) < 800).all(axis=1)
        obst = body.subset(keep, f'body near upright {w}')
        ob_bvh = None if obst.empty else obst.bvh()
        links = _corner_links(ctx, w)
        res_w = {}
        for which in (('kingpin', 'hub') if w[0] == 'f' else ('heave',)):
            origin, axis = _pivot(D, w, which)
            bw, lw = (math.inf, None), (math.inf, None)
            inter_total = 0
            for s, h in _poses(D, w[0] == 'f'):
                V = G.rotate_about_axis(up.V, origin, axis, s)
                V[:, 2] += h
                ub = bvh_of(V, up.T)
                Va = G.rotate_about_axis(app.V, origin, axis, s) if not app.empty else None
                if Va is not None:
                    Va[:, 2] += h
                ab = None if Va is None else bvh_of(Va, app.T)
                if ob_bvh is not None:
                    inter = len(ub.overlap(ob_bvh))
                    inter_total += inter
                    dd, _ = min_distance(V[::2], ob_bvh, 80.0)
                    if inter:
                        dd = 0.0
                    if dd < bw[0]:
                        bw = (dd, {'steer_rad': round(s, 3), 'heave_mm': h})
                hub_p = G.rotate_about_axis(hub[None], origin, axis, s)[0] + np.array([0, 0, h])
                ax_w = G.rotate_about_axis(np.array([[0.0, sgn, 0.0]]), np.zeros(3), axis, s)[0]  # outboard
                for name, a, b, sec in links:
                    b = G.rotate_about_axis(b[None], origin, axis, s)[0] + np.array([0, 0, h])
                    pts = G.capsule_samples(a, b, 5.0)
                    rr = pts - hub_p
                    along = rr @ ax_w
                    radial = np.linalg.norm(rr - np.outer(along, ax_w), axis=1)
                    inside = (radial < r_drum + 1.0) & (along > a_in - dome - 1.0) & (along < a_out + 1.0)
                    pts = pts[~inside]
                    if not len(pts) or ab is None:
                        continue
                    dd, _ = min_distance(pts, ab, 80.0)
                    c = dd - secs[sec]['thick'] / 2
                    if c < lw[0]:
                        lw = (c, {'link': name, 'steer_rad': round(s, 3), 'heave_mm': h})
            res_w[which] = {'body_clearance': None if math.isinf(bw[0]) else round(bw[0], 1),
                            'body_intersections': inter_total, 'body_worst': bw[1],
                            'link_clearance': None if math.isinf(lw[0]) else round(lw[0], 1), 'link_worst': lw[1]}
        up_res[w] = res_w
    if up_res:
        ok = all((v['body_clearance'] is None or v['body_clearance'] > 0) and v['body_intersections'] == 0
                 and (v['link_clearance'] is None or v['link_clearance'] > 0) for r_ in up_res.values() for v in r_.values())
        ctx.add('STEER.UPRIGHTS', grp, 'Wheel bodywork (part ids 4-7) posed with its wheel clears the body and its links '
                '(front: kingpin and game pivot, +-0.667 rad x +-25 mm; rear: +-25 mm)', ctx.ok(ok), up_res, '> 0 mm',
                detail='links are capsules (half thickness), inboard ends fixed, outboard ends in the wheel frame, checked '
                       'against the bodywork outside the drum cylinder (design wheel_bodywork.*.drum): the links end in '
                       'the drum, so their part inside it and the drum itself are not a clash')
    else:
        ctx.add('STEER.UPRIGHTS', grp, 'Wheel bodywork posed with its wheel clears the body and links', 'SKIP',
                detail='no part ids 4-7 in body')
    # ---- inboard pickups snapped to the body (generator report)
    snap = ctx.scene.anchors().get('links_snap')
    if snap and snap.get('links'):
        floating = sorted(n for n, r in snap['links'].items() if 'floating' in r)
        moved = {n: r.get('moved_mm') for n, r in sorted(snap['links'].items()) if 'moved_mm' in r}
        ctx.add('STEER.PICKUPS_SNAPPED', grp, 'Every inboard pickup snapped to the structural body along -Y (spec 1.3)',
                ctx.ok(not floating and not snap.get('notes')),
                {'floating': floating, 'notes': snap.get('notes', []), 'moved_mm': moved}, 'no floating pickups',
                detail='moved_mm < 0: the design point floated and the link was extended to the skin; > 0: it was '
                       'buried and the link now ends at the skin it emerges from (+ the design sink)')
    else:
        ctx.add('STEER.PICKUPS_SNAPPED', grp, 'Inboard pickups snapped to the body', 'SKIP', detail='no links_snap anchors')


# W1 integration (G3 -> G5 request; spec 5.5 "Steering and heave: no body intersection ... including ... links").
# STEER.LINKS / .GAME_PIVOT.LINKS / .UPRIGHTS test the links against the tyres, rims and wheel bodywork only, so a
# lower wishbone running through the diffuser tunnel (W1 merge: both rear legs) passed every rule.
LINK_SNAP_TARGETS = {'front': ('nose_chassis',), 'rear': ('rear_body', 'tail_lights')}
LINK_OBSTACLES = ('floor', 'diffuser', 'front_wing', 'rear_wing', 'inlet_cowl', 'mirrors', 'halo', 'engine_cover_airbox',
                  'exhaust', 'cockpit', 'fin', 'nose_chassis', 'rear_body', 'tail_lights')
LINK_END_TRIM_MM = 80.0  # the inboard end is sunk `suspension.snap.sink` (8-12 mm) into its snap target by design, and
# a faired blade (chord up to 100 mm) meeting an oblique skin enters it over a few centimetres along the axis


def _link_faired_mesh(a, b, sec, inc_deg, n=16):
    """The link's faired member exactly as parts/suspension.py sweeps it on a straight path (symmetric airfoil centred
    on its chord, chord along the up hint -X projected normal to the axis, pitched by the incidence): (V, T)."""
    chord, thick = float(sec['chord']), float(sec['thick'])
    k = n // 2
    x = 0.5 * (1 - np.cos(np.linspace(0, math.pi, k + 1)))
    t = thick / chord
    yt = np.maximum(5 * t * (0.2969 * np.sqrt(x) - 0.126 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1015 * x ** 4) * chord, 0.0)
    yt[-1] = max(yt[-1], 0.75)
    up_ = np.stack([x * chord - chord / 2, yt], axis=1)
    lo_ = np.stack([x * chord - chord / 2, -yt], axis=1)
    foil = np.vstack([up_[::-1][:-1], lo_])
    ang = math.radians(inc_deg)
    ch, nm = -foil[:, 0], foil[:, 1]
    sec2 = np.stack([ch * math.cos(ang) - nm * math.sin(ang), ch * math.sin(ang) + nm * math.cos(ang)], axis=1)
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    T = (b - a) / np.linalg.norm(b - a)
    up = np.array([-1.0, 0.0, 0.0])
    R = up - np.dot(up, T) * T
    R = R / np.linalg.norm(R) if np.linalg.norm(R) > 1e-9 else np.cross(T, [1.0, 0.0, 0.0])
    S = np.cross(T, R)
    K = len(sec2)
    # rings every <= 20 mm, so an overlapping triangle's centroid locates the clash along the link
    m = max(2, int(math.ceil(np.linalg.norm(b - a) / 20.0)) + 1)
    rings = [a + (b - a) * u for u in np.linspace(0.0, 1.0, m)]
    V = np.vstack([p + sec2[:, :1] * R + sec2[:, 1:2] * S for p in rings] + [a[None], b[None]])
    tris = []
    for r in range(m - 1):
        o, q = r * K, (r + 1) * K
        for i in range(K):
            j = (i + 1) % K
            tris += [(o + i, o + j, q + j), (o + i, q + j, q + i)]
    c0, c1, last = m * K, m * K + 1, (m - 1) * K
    for i in range(K):
        j = (i + 1) % K
        tris += [(c0, j, i), (c1, last + i, last + j)]
    return V, np.array(tris, int)


@check
def link_clearance(ctx):
    """STEER.LINKS_BODY (hard): every faired link, posed at the design (no steer, no heave), intersects no bodywork but
    its own anchors: the inboard end's snap target (first 80 mm exempt) and the upright / wheel it ends in (not
    obstacles). STEER.LINKS_CROSSING (soft): links of one corner do not pass through each other outside the drum /
    rim barrel (where the ball joints and the upright live). Triangle overlap of the real faired sections, not capsules."""
    grp = 'Steering and heave'
    D = ctx.design
    links = ctx.scene.anchors().get('links_fia') or []
    if not links:
        for rid in ('STEER.LINKS_BODY', 'STEER.LINKS_CROSSING'):
            ctx.add(rid, grp, rid, 'SKIP', detail='no links_fia anchors (build the suspension part)')
        return
    secs = D['suspension']['sections']
    inc = D['suspension']['incidence_deg']
    obst = {}
    for key in LINK_OBSTACLES:
        md = ctx.scene.part(key)
        if md is not None and len(md.T):
            obst[key] = bvh_of(md.V, md.T)
    body_hits, meshes = [], []
    for L in links:
        axle = 'front' if L['corner'] in ('fl', 'fr') else 'rear'
        a, b = np.array(L['in'], float), np.array(L['out'], float)
        V, T = _link_faired_mesh(a, b, secs[L['section']], float(inc[axle]))
        full = bvh_of(V, T)
        cut = a + (b - a) * min(LINK_END_TRIM_MM / max(np.linalg.norm(b - a), 1e-9), 0.5)
        Vt, Tt = _link_faired_mesh(cut, b, secs[L['section']], float(inc[axle]))
        trimmed = bvh_of(Vt, Tt)
        C = V[T].mean(axis=1)
        Ct = Vt[Tt].mean(axis=1)
        meshes.append((L, full, C))
        for key, ob in obst.items():
            use, cen = (trimmed, Ct) if key in LINK_SNAP_TARGETS[axle] else (full, C)
            ov = use.overlap(ob)
            if ov:
                P = np.array([cen[i] for i, _ in ov])
                body_hits.append({'link': L['name'], 'part': key, 'pairs': len(ov), 'box': [P.min(0).round(0).tolist(), P.max(0).round(0).tolist()]})
    ctx.add('STEER.LINKS_BODY', grp, 'Faired links intersect no bodywork except their own snap target (inboard 80 mm) and the '
            'upright / wheel they end in', ctx.ok(not body_hits), {'hits': body_hits[:16], 'count': len(body_hits), 'links': len(links)}, 0,
            'intersections', detail='design pose; sections and incidence as parts/suspension.py sweeps them; obstacles: '
            + ', '.join(sorted(obst)))
    wb = D.get('wheel_bodywork', {})
    hidden_r = {ax: float(wb.get(ax, {}).get('drum', {}).get('r', 222.0)) + 6.0 for ax in ('front', 'rear')}
    hidden_y = {ax: float(wb.get(ax, {}).get('drum', {}).get('Y', [572.0, 655.0] if ax == 'front' else [500.0, 580.0])[0]) - 5.0
                for ax in ('front', 'rear')}
    crossings = []
    for i in range(len(meshes)):
        for j in range(i + 1, len(meshes)):
            Li, bi, Ci = meshes[i]
            Lj, bj, _ = meshes[j]
            if Li['corner'] != Lj['corner']:
                continue
            if any(np.allclose(Li[e], Lj[e], atol=0.5) for e in ('in', 'out')):
                continue  # two legs of one wishbone: straight lines from a common joint meet only there
            ov = bi.overlap(bj)
            if not ov:
                continue
            axle = 'front' if Li['corner'] in ('fl', 'fr') else 'rear'
            hub = np.array(VS.HUBS_FIA[Li['corner']], float)
            P = np.array([Ci[k] for k, _ in ov])
            radial = np.hypot(P[:, 0] - hub[0], P[:, 2] - hub[2])
            vis = P[~((np.abs(P[:, 1]) >= hidden_y[axle]) & (radial < hidden_r[axle]))]
            if len(vis):
                crossings.append({'a': Li['name'], 'b': Lj['name'], 'visible_pairs': int(len(vis)),
                                  'box': [vis.min(0).round(0).tolist(), vis.max(0).round(0).tolist()]})
    ctx.add('STEER.LINKS_CROSSING', grp, 'Links of one corner do not pass through each other outside the drum / rim barrel (soft)',
            ctx.ok(not crossings, soft=True), {'crossings': crossings[:16], 'count': len(crossings)}, 0, 'pairs',
            detail='overlaps inside the drum cylinder (wheel_bodywork.*.drum r + 6 mm, |Y| >= its inboard face - 5) are '
                   'the ball joints and the upright; the two legs of one wishbone (a shared joint) are not a pair',
            soft=True)
