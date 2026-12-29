# SPDX-License-Identifier: GPL-3.0-or-later
"""Synthetic PASS / FAIL cases for scripts/game/car/p26/validate.py, run inside Blender:

  blender -b --factory-startup --python scripts/game/car/tests/test_validate.py -- <p26_design.json> <envelopes.json> [results.json]

Each case builds a tiny scene in the FIA mm frame (scene['padok_frame'] = 'fia'), runs validate.run() on the
relevant group and checks one rule's status. Exit code 1 on any mismatch; the per-case table goes to results.json when
given (never into the repo).
"""
import copy
import json
import math
import os
import sys
import traceback

import bpy
import numpy as np

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo's p26 folder
args = sys.argv[sys.argv.index('--') + 1:]
DESIGN_PATH, REGS = args[0], args[1]
RESULTS_PATH = args[2] if len(args) > 2 else None
P26 = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'p26')
sys.path.insert(0, P26)
import validate  # noqa: E402

DESIGN = json.load(open(DESIGN_PATH, encoding='utf-8'))
ENV = json.load(open(REGS, encoding='utf-8'))
print('BLENDER', bpy.app.version_string)

# ------------------------------------------------------------------------------------------ builders


def clear():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for me in list(bpy.data.meshes):
        bpy.data.meshes.remove(me)
    for k in list(bpy.context.scene.keys()):
        del bpy.context.scene[k]
    bpy.context.scene['padok_frame'] = 'fia'


def add(name, V, F):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in V], [], [tuple(int(i) for i in f) for f in F])
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


AX = {0: (1, 2), 1: (2, 0), 2: (0, 1)}


def prism(poly, axis, a0, a1):
    """Closed prism: 2D polygon (CCW in the right-handed in-plane axes of `axis`) extruded from a0 to a1."""
    poly = np.asarray(poly, float)
    n = len(poly)
    u, v = AX[axis]
    V = []
    for a in (a0, a1):
        for p in poly:
            q = [0.0, 0.0, 0.0]
            q[axis], q[u], q[v] = a, p[0], p[1]
            V.append(q)
    F = [list(range(n))[::-1], list(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        F.append([i, j, n + j, n + i])
    return V, F


def box(lo, hi):
    return prism([(lo[1], lo[2]), (hi[1], lo[2]), (hi[1], hi[2]), (lo[1], hi[2])], 0, lo[0], hi[0])


def join(*parts):
    V, F = [], []
    for pv, pf in parts:
        off = len(V)
        V += list(pv)
        F += [[i + off for i in f] for f in pf]
    return V, F


def rounded_rect(w, h, r, seg, cy=0.0, cz=0.0):
    """CCW rounded rectangle; r = 0 gives a knife-edged rectangle."""
    pts = []
    corners = [(w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)]
    for cx_, cz_, a0 in corners:
        if r == 0:
            pts.append((cx_ + cy, cz_ + cz))
            continue
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cy + cx_ + r * math.cos(a), cz + cz_ + r * math.sin(a)))
    return pts


def frame_ring(outer, inner, z0, z1):
    """Rectangular ring (outer rect minus inner rect, both (x0, y0, x1, y1)) between z0 and z1: one closed genus-1 shell."""
    ox0, oy0, ox1, oy1 = outer
    ix0, iy0, ix1, iy1 = inner
    o = [(ox0, oy0), (ox1, oy0), (ox1, oy1), (ox0, oy1)]
    i = [(ix0, iy0), (ix1, iy0), (ix1, iy1), (ix0, iy1)]
    V = [(x, y, z0) for x, y in o] + [(x, y, z0) for x, y in i] + [(x, y, z1) for x, y in o] + [(x, y, z1) for x, y in i]
    F = []
    for k in range(4):
        m = (k + 1) % 4
        F.append([8 + k, 8 + m, 12 + m, 12 + k])      # top ring (normal +Z)
        F.append([k, 4 + k, 4 + m, m])                # bottom ring (normal -Z)
        F.append([k, m, 8 + m, 8 + k])                 # outer wall
        F.append([4 + k, 12 + k, 12 + m, 4 + m])       # inner wall (faces the hole)
    return V, F


def prism_xz(pts_xz_ccw, y0, y1):
    """Side-profile prism: polygon CCW in (X, Z) (X right, Z up), extruded along Y."""
    return prism([(z, x) for x, z in pts_xz_ccw][::-1], 1, y0, y1)


def cylinder_y(c, r, half_w, n=64):
    circ = [(c[2] + r * math.cos(2 * math.pi * k / n), c[0] + r * math.sin(2 * math.pi * k / n)) for k in range(n)]
    return prism(circ, 1, c[1] - half_w, c[1] + half_w)

# ------------------------------------------------------------------------------------------ runner


RESULTS = []


def run_rule(group, rid, frame='fia', env=None):
    rep = validate.run({'design': DESIGN, 'regs': env or ENV, 'only': [group], 'frame': frame})
    hit = [r for r in rep['rules'] if r['id'] == rid]
    errs = [r for r in rep['rules'] if r['id'].startswith('VALIDATOR.ERROR')]
    return (hit[0] if hit else None), errs


def case(name, rid, group, expect, build, frame='fia', env=None):
    try:
        clear()
        build()
        r, errs = run_rule(group, rid, frame, env)
        got = r['status'] if r else 'MISSING'
        ok = got == expect
        RESULTS.append((ok, name, rid, expect, got, r['value'] if r else None, errs))
        print(f"{'ok  ' if ok else 'BAD '} {name:48s} {rid:34s} expect {expect:4s} got {got:4s} value={json.dumps(r['value'] if r else None)[:140]}")
        for e in errs:
            print('     rule error:', e['detail'][:400])
    except Exception:
        RESULTS.append((False, name, rid, expect, 'EXC', None, []))
        print('EXC ', name, traceback.format_exc())

# ------------------------------------------------------------------------------------------ cases
# 1. Max width (bodywork half-width <= 950)


case('body 940 wide each side', 'REG.OVERALL.BODY_HALF_WIDTH', 'Regulations', 'PASS', lambda: add('body', *box((0, -940, 0), (3000, 940, 500))))
case('body 960 wide each side', 'REG.OVERALL.BODY_HALF_WIDTH', 'Regulations', 'FAIL', lambda: add('body', *box((0, -960, 0), (3000, 960, 500))))

# 2. Volume containment (RW brace box RV X 3775-4025, |Y| <= 375, Z 310-350)
case('brace inside its RV', 'REG.RW.BRACE', 'Regulations', 'PASS', lambda: (
    add('rw_el1', *box((3570, -560, 730), (3800, 560, 760))), add('rw_el2', *box((3810, -520, 770), (3900, 520, 790))),
    add('rw_brace', *box((3880, -365, 315), (3920, 365, 345)))))
case('brace 10 mm below its RV', 'REG.RW.BRACE', 'Regulations', 'FAIL', lambda: (
    add('rw_el1', *box((3570, -560, 730), (3800, 560, 760))), add('rw_el2', *box((3810, -520, 770), (3900, 520, 790))),
    add('rw_brace', *box((3880, -365, 300), (3920, 365, 340)))))

# 3. Polygon containment (tail RV side polygon + half-width taper)
TAIL_OK = [(3300, 20), (3420, 20), (3850, 190), (4150, 190), (4150, 370), (3850, 370), (3660, 480), (3300, 480)]
TAIL_BAD = [(3300, 20), (3420, 20), (3850, 190), (4150, 190), (4150, 410), (3850, 410), (3660, 480), (3300, 480)]
TAIL_CUT = [(3300, 20), (3400, 20), (4150, 190), (4150, 370), (3300, 480)]  # vertices inside, lower edge cuts the RV corner
case('tail inside its RV', 'REG.TAIL.RV', 'Regulations', 'PASS', lambda: add('tail', *prism_xz(TAIL_OK, -55, 55)))
case('tail 30 mm too tall at the rear', 'REG.TAIL.RV', 'Regulations', 'FAIL', lambda: add('tail', *prism_xz(TAIL_BAD, -55, 55)))
case('tail edge cuts the RV (vertices inside)', 'REG.TAIL.RV', 'Regulations', 'FAIL', lambda: add('tail', *prism_xz(TAIL_CUT, -55, 55)))

# 4. Keep-out (cockpit entry template 850 x 400 at XC)
case('opening 850 x 410', 'REG.COCKPIT.ENTRY_TEMPLATE', 'Regulations', 'PASS', lambda: add('cockpit', *frame_ring(
    (900, -330, 1900, 330), (980, -205, 1830, 205), 450, 636)))
case('opening narrowed to +-180', 'REG.COCKPIT.ENTRY_TEMPLATE', 'Regulations', 'FAIL', lambda: add('cockpit', *frame_ring(
    (900, -330, 1900, 330), (980, -180, 1830, 180), 450, 636)))
case('opening size measured 850 x 410', 'REG.COCKPIT.OPENING_SIZE', 'Regulations', 'PASS', lambda: add('cockpit', *frame_ring(
    (900, -330, 1900, 330), (980, -205, 1830, 205), 450, 636)))
case('head sides 600 apart', 'REG.COCKPIT.HEAD_SIDES', 'Regulations', 'FAIL', lambda: add('cockpit', *frame_ring(
    (900, -400, 1900, 400), (980, -300, 1830, 300), 450, 636)))

# 5. Radius rule, engine cover (X-plane convex >= 75)
case('rear body R100 corners', 'REG.EC.XPLANE_CURVATURE', 'Regulations', 'PASS', lambda: add('rear_body', *prism(
    rounded_rect(1200, 500, 100, 6, 0, 300), 0, 1350, 2400)))
case('rear body R40 corners', 'REG.EC.XPLANE_CURVATURE', 'Regulations', 'FAIL', lambda: add('rear_body', *prism(
    rounded_rect(1200, 500, 40, 6, 0, 300), 0, 1350, 2400)))
case('rear body knife edges', 'REG.EC.XPLANE_CURVATURE', 'Regulations', 'FAIL', lambda: add('rear_body', *prism(
    rounded_rect(1200, 500, 0, 1, 0, 300), 0, 1350, 2400)))

# 6. Radius rule, forward chassis (convex >= 45)
case('chassis R50 corners', 'REG.CHASSIS.XPLANE_CONVEX', 'Regulations', 'PASS', lambda: add('nose_chassis', *prism(
    rounded_rect(300, 250, 50, 4, 0, 330), 0, -150, 900)))
case('chassis R30 corners', 'REG.CHASSIS.XPLANE_CONVEX', 'Regulations', 'FAIL', lambda: add('nose_chassis', *prism(
    rounded_rect(300, 250, 30, 4, 0, 330), 0, -150, 900)))


# 7. Aperture (sidepod inlet: area <= 80,000, above Z 275, fits [20, 475, 250])
def inlet(z0, z1, y0=290, y1=575):
    parts = []
    for s in (-1, 1):
        ya, yb = sorted((s * y0, s * y1))
        parts += [box((960, ya - 30, z1), (978, yb + 30, z1 + 25)),        # top lip
                  box((960, ya - 30, z0 - 25), (978, yb + 30, z0)),        # bottom lip
                  box((960, ya - 30, z0), (978, ya, z1)),                  # side lips
                  box((960, yb, z0), (978, yb + 30, z1)),
                  box((1110, ya - 30, z0 - 25), (1125, yb + 30, z1 + 25))]  # radiator face 150 deep
    add('inlet_cowl', *join(*parts))
    add('rear_body', *box((1140, -720, 200), (2000, 720, 600)))


case('inlet 245 x 285, Z 330-575', 'REG.SIDEPOD.INLET_APERTURE', 'Regulations', 'PASS', lambda: inlet(330, 575))
case('inlet 300 tall, Z 290-590', 'REG.SIDEPOD.INLET_APERTURE', 'Regulations', 'FAIL', lambda: inlet(290, 590))
case('inlet starts at Z 250 (< 275)', 'REG.SIDEPOD.INLET_APERTURE', 'Regulations', 'FAIL', lambda: inlet(250, 480))


# 7b. W1 gate fix (realism r1 blocker): rays into the aperture must meet the cowl's duct / radiator first, not the rear
# body's front cap (which stood inside the W1 duct at X 1150)
def inlet_depth(body_x0):
    add('inlet_cowl', *join(box((1285, 250, 300), (1295, 700, 600)), box((1285, -700, 300), (1295, -250, 600))))
    add('rear_body', *box((body_x0, -720, 52), (2000, 720, 598)))


case('radiator at X 1285, body from X 1300', 'SPEC.INLET.DUCT_CLEAR', 'Regulations', 'PASS', lambda: inlet_depth(1300))
case('body front cap at X 1150 in the duct (W1)', 'SPEC.INLET.DUCT_CLEAR', 'Regulations', 'FAIL', lambda: inlet_depth(1150))


# 8. Symmetry within 0.5 mm
def body_sym(dy=0.0):
    V, F = box((0, -500, 0), (3000, 500, 500))
    V = [list(v) for v in V]
    V[1][1] += dy  # vertex 1 is (x0, +500, 0)
    add('body', V, F)


case('symmetric body', 'MESH.body.SYMMETRY', 'Mesh', 'PASS', lambda: body_sym(0.0))
case('one vertex 2 mm off', 'MESH.body.SYMMETRY', 'Mesh', 'FAIL', lambda: body_sym(2.0))


# 9. Manifold / closed / outward
def body_open():
    V, F = box((0, -500, 0), (3000, 500, 500))
    add('body', V, F[:-1])


def body_flipped():
    V, F = box((0, -500, 0), (3000, 500, 500))
    add('body', V, [f[::-1] for f in F])


case('closed box', 'MESH.body.MANIFOLD', 'Mesh', 'PASS', lambda: add('body', *box((0, -500, 0), (3000, 500, 500))))
case('box with a missing face', 'MESH.body.MANIFOLD', 'Mesh', 'FAIL', body_open)
case('inside-out box', 'MESH.body.SHELLS', 'Mesh', 'FAIL', body_flipped)

# 10. Structure point inside solid roll-hoop material
case('hoop contains (1885, 0, 968)', 'REG.ROLL_HOOP.STRUCTURE_POINT', 'Regulations', 'PASS', lambda: add(
    'engine_cover_airbox', *box((1840, -60, 700), (2000, 60, 970))))
case('hoop top at 960', 'REG.ROLL_HOOP.STRUCTURE_POINT', 'Regulations', 'FAIL', lambda: add(
    'engine_cover_airbox', *box((1840, -60, 700), (2000, 60, 960))))

# 11. Section area at Z 950 >= 6000
case('hoop 150 x 80 at Z 950', 'REG.ROLL_HOOP.SECTION_Z950', 'Regulations', 'PASS', lambda: add(
    'engine_cover_airbox', *box((1840, -40, 700), (1990, 40, 970))))
case('hoop 150 x 30 at Z 950', 'REG.ROLL_HOOP.SECTION_Z950', 'Regulations', 'FAIL', lambda: add(
    'engine_cover_airbox', *box((1840, -15, 700), (1990, 15, 970))))

# 12. Side-view coverage of RS-EC
RS = list(zip(ENV['engine_cover_RV']['fin_min_side_silhouette_RS_EC']['X'], ENV['engine_cover_RV']['fin_min_side_silhouette_RS_EC']['Z']))
case('fin covers RS-EC', 'REG.EC.RS_EC', 'Regulations', 'PASS', lambda: add('fin', *prism_xz(
    [(2140, 969), (2140, 500), (3360, 500), (3360, 575), (3330, 580), (3255, 820), (2925, 855), (2400, 960)], -8, 8)))
case('fin stops at X 3200', 'REG.EC.RS_EC', 'Regulations', 'FAIL', lambda: add('fin', *prism_xz(
    [(2140, 969), (2140, 500), (3200, 500), (3200, 830), (2925, 855), (2400, 960)], -8, 8)))


# 13. Steering sweep: a box ahead-outboard of the front-left tyre
def steer_scene(box_x0):
    add('body', *join(box((-200, -300, 100), (3000, 300, 500)), box((box_x0 - 20, -900, 150), (box_x0, -800, 300)),
                      box((box_x0 - 20, 800, 150), (box_x0, 900, 300))))
    for w, c in (('fl', (0, -770, 305)), ('fr', (0, 770, 305))):
        add(f'wheel_{w}_tyre', *cylinder_y(c, 352.5, 140))


case('tyre sweep clears a plate at X -600', 'STEER.FRONT', 'Steering and heave', 'PASS', lambda: steer_scene(-600))
case('tyre sweep hits a plate at X -380', 'STEER.FRONT', 'Steering and heave', 'FAIL', lambda: steer_scene(-380))


# 14. Uniform region per triangle (padok FLOAT_COLOR CORNER)
def body_colour(bad):
    ob = add('body', *box((0, -500, 0), (3000, 500, 500)))
    me = ob.data
    ca = me.color_attributes.new('padok', 'FLOAT_COLOR', 'CORNER')
    for poly in me.polygons:
        for li in poly.loop_indices:
            ca.data[li].color = (0.5, 0.0, 0.0, 2 / 8)
    if bad:
        li = me.polygons[0].loop_indices[0]
        ca.data[li].color = (0.5, 0.0, 0.0, 1 / 8)


case('uniform regions', 'MESH.body.UNIFORM', 'Mesh', 'PASS', lambda: body_colour(False))
case('one corner with another region', 'MESH.body.UNIFORM', 'Mesh', 'FAIL', lambda: body_colour(True))

# 15. Nose top under the arc
case('nose top 225 (arc 238.5 at the tip)', 'REG.NOSE.TOP_ARC', 'Regulations', 'PASS', lambda: add(
    'nose_chassis', *box((-1250, -100, 150), (900, 100, 225))))
case('nose top 300', 'REG.NOSE.TOP_ARC', 'Regulations', 'FAIL', lambda: add('nose_chassis', *box((-1250, -100, 150), (900, 100, 300))))

# 16. FW endplate under the 23.5 plane (Z = 250 + 0.4167 (X + 1050))
EP_OK = [(-1000, 80), (-470, 80), (-470, 360), (-750, 360), (-1000, 262)]
EP_BAD = [(-1000, 80), (-470, 80), (-470, 360), (-750, 360), (-1000, 300)]


def fw(ep):
    add('fw_el1', *box((-1240, -675, 70), (-1000, 675, 110)))
    add('fw_el2', *box((-990, -670, 120), (-840, 670, 150)))
    add('fw_endplate', *join(prism_xz(ep, 635, 645), prism_xz(ep, -645, -635)))


case('endplate top 262 at X -1000', 'REG.FW.ENDPLATE_PLANE_23_5', 'Regulations', 'PASS', lambda: fw(EP_OK))
case('endplate top 300 at X -1000', 'REG.FW.ENDPLATE_PLANE_23_5', 'Regulations', 'FAIL', lambda: fw(EP_BAD))


# 17. Frame: the same body exported to the game frame (glTF space) with wheel empties -> same half-width verdicts
def game_body(hw):
    import validate_scene as VS
    del bpy.context.scene['padok_frame']
    V, F = box((0, -hw, 0), (3000, hw, 500))
    Vb = VS.game_to_blender(VS.fia_to_game(np.array(V, float)))
    add('body', Vb, F)
    for w, hub in VS.HUBS_FIA.items():
        e = bpy.data.objects.new(f'wheel_{w}', None)
        bpy.context.scene.collection.objects.link(e)
        e.location = tuple(VS.game_to_blender(VS.fia_to_game(np.array([hub], float)))[0])


case('game-frame body 940 (auto frame from hubs)', 'REG.OVERALL.BODY_HALF_WIDTH', 'Regulations', 'PASS', lambda: game_body(940), frame='auto')
case('game-frame body 960 (auto frame from hubs)', 'REG.OVERALL.BODY_HALF_WIDTH', 'Regulations', 'FAIL', lambda: game_body(960), frame='auto')

# 18. Cooling exit / no X-plane-parallel face ahead of X 3345
case('engine cover ends in a raked face', 'REG.EC.COOLING_EXIT', 'Regulations', 'PASS', lambda: add('rear_body', *prism_xz(
    [(1250, 200), (3350, 200), (3300, 500), (1250, 500)], -300, 300)))
case('engine cover has a flat X-plane face at 3200', 'REG.EC.COOLING_EXIT', 'Regulations', 'FAIL', lambda: add('rear_body', *prism_xz(
    [(1250, 200), (3200, 200), (3200, 500), (1250, 500)], -300, 300)))

# ------------------------------------------------------------------------------------------ W0-D
# 19. Sections per Z-plane (C3.8.2 b engine cover from X 1300; C3.7.2 c forward chassis XA -> XC-875, clipped out of
#     the closed nose shell; the Nose ahead of XA has no Z-plane count)
def ec_towers(n):
    parts = [box((1300, -600, 0), (3000, 600, 500))]
    towers = [((1400, 300, 500), (1500, 400, 650)), ((1400, -400, 500), (1500, -300, 650)), ((2500, -100, 500), (2600, 100, 700))]
    parts += [box(lo, hi) for lo, hi in towers[:n]]
    add('rear_body', *join(*parts))


case('engine cover: body + 2 towers (2 sections at Z 600)', 'REG.COMPONENT.SECTIONS', 'Regulations', 'PASS', lambda: ec_towers(2))
case('engine cover: body + 3 towers (3 islands at Z 600)', 'REG.COMPONENT.SECTIONS', 'Regulations', 'FAIL', lambda: ec_towers(3))


def nose_towers(xs):
    parts = [box((-1250, -150, 100), (980, 150, 300))]
    parts += [box((x, -40, 300), (x + 80, 40, 400)) for x in xs]
    add('nose_chassis', *join(*parts))


case('nose: 3 towers, 2 ahead of XA (Nose: no Z count)', 'REG.COMPONENT.SECTIONS', 'Regulations', 'PASS', lambda: nose_towers([-900, -600, 400]))
case('forward chassis: 3 towers between XA and XC-875', 'REG.COMPONENT.SECTIONS', 'Regulations', 'FAIL', lambda: nose_towers([0, 300, 600]))

# 20. Region boundaries on edge loops (spec 3.4): a straight boundary along a grid line vs a staircase picked by
#     face centroid against a diagonal line (the W0-C prow | crown split)
def region_grid(stair):
    n = 12
    V = [(x * 50.0, y * 50.0 - 300.0, 400.0) for y in range(n + 1) for x in range(n + 1)]
    F = [[y * (n + 1) + x, y * (n + 1) + x + 1, (y + 1) * (n + 1) + x + 1, (y + 1) * (n + 1) + x] for y in range(n) for x in range(n)]
    ob = add('body', V, F)
    me = ob.data
    ca = me.color_attributes.new('padok', 'FLOAT_COLOR', 'CORNER')
    for poly in me.polygons:
        c = poly.center
        prow = (c.y > c.x - 300.0) if stair else (c.x < 300.0)
        for li in poly.loop_indices:
            ca.data[li].color = (0.5, 0.0, 0.0, (2 if prow else 1) / 8)


case('region boundary along a grid line', 'MESH.REGION_BOUNDARY_STEPS', 'Mesh', 'PASS', lambda: region_grid(False))
case('region boundary as a face-centroid staircase', 'MESH.REGION_BOUNDARY_STEPS', 'Mesh', 'FAIL', lambda: region_grid(True))

# 21. Clause coverage: every clause marked "rule" needs a rule result that cites it
ENV_CL = copy.deepcopy(ENV)  # the real registry, every clause but C2.3.width set aside (a synthetic scene checks one)
ENV_CL['clauses'] = {cid: dict(c, status='rule' if cid == 'C2.3.width' else 'not_applicable') for cid, c in ENV['clauses'].items()}
ENV_CL_BAD = copy.deepcopy(ENV_CL)
ENV_CL_BAD['clauses']['C99.9.test'] = {'line': 0, 'text': 'a clause no rule checks', 'status': 'rule', 'note': ''}
case('clause registry: every rule clause cited', 'VALIDATOR.CLAUSE_COVERAGE', 'Regulations', 'PASS',
     lambda: add('body', *box((0, -940, 0), (3000, 940, 500))), env=ENV_CL)
case('clause registry: an uncited rule clause', 'VALIDATOR.CLAUSE_COVERAGE', 'Regulations', 'FAIL',
     lambda: add('body', *box((0, -940, 0), (3000, 940, 500))), env=ENV_CL_BAD)

# 22. Rule subsets (build_car.py --validate-subset / validate.py --rules): only matching ids come back, identical to
#     the same rows of a full run, and the clause / envelope coverage rules stay out of a subset report
def subset_case():
    clear()
    add('body', *box((0, -940, 0), (3000, 940, 500)))
    full = validate.run({'design': DESIGN, 'regs': ENV, 'only': ['Regulations'], 'frame': 'fia'})
    sub = validate.run({'design': DESIGN, 'regs': ENV, 'only': ['Regulations'], 'frame': 'fia', 'rules': 'REG.OVERALL'})
    none = validate.run({'design': DESIGN, 'regs': ENV, 'only': ['Regulations'], 'frame': 'fia', 'rules': 'none'})
    want = [r for r in full['rules'] if r['id'].startswith('REG.OVERALL')]
    got = sub['rules']
    ok_ids = bool(want) and [r['id'] for r in got] == [r['id'] for r in want]
    ok_rows = json.dumps(got, sort_keys=True, default=str) == json.dumps(want, sort_keys=True, default=str)
    ok_meta = sub['meta']['subset'] == ['REG.OVERALL'] and not sub['clause_coverage'] and not sub['envelope_coverage']
    for name, ok, value in (('subset REG.OVERALL returns exactly the REG.OVERALL rows', ok_ids, [r['id'] for r in got]),
                            ('subset rows equal the full run rows', ok_rows, len(got)),
                            ('subset report skips coverage and records the prefixes', ok_meta, sub['meta']['subset']),
                            ("subset 'none' runs nothing", none['rules'] == [], len(none['rules']))):
        RESULTS.append((ok, name, 'SUBSET', 'PASS', 'PASS' if ok else 'FAIL', value))
        print(('ok ' if ok else 'BAD'), name, str(value)[:160])


# W1 (G2) cases. The rain-light bezel is Tail bodywork and is gated inside RV-TAIL (121 mm wide at the rear face).
case('rain bezel 112 wide inside the tail RV', 'REG.TAIL.RV', 'Regulations', 'PASS', lambda: (
    add('tail', *prism_xz(TAIL_OK, -55, 55)), add('rain_bezel', *box((4146, -56, 270), (4153, 56, 330)))))
case('rain bezel 150 wide (W0-D) sticks out', 'REG.TAIL.RV', 'Regulations', 'FAIL', lambda: (
    add('tail', *prism_xz(TAIL_OK, -55, 55)), add('rain_bezel', *box((4146, -75, 265), (4153, 75, 335)))))
# RV-EC outboard of |Y| 400 lies under the sidepod-top plane (Z 522.7 at X 2300): an engine-cover side whose vertices are
# all inside (outboard ones low, the high one inboard of Y 400) but whose face crosses Y 400 above the plane must FAIL
EC_TENT_HIGH = [(-560, 52), (560, 52), (560, 450), (380, 560), (0, 900), (-380, 560), (-560, 450)]
EC_TENT_LOW = [(-560, 52), (560, 52), (560, 450), (380, 500), (0, 900), (-380, 500), (-560, 450)]
case('EC side crosses Y 400 above the plane', 'REG.EC.SIDEPOD_TOP', 'Regulations', 'FAIL',
     lambda: add('rear_body', *prism(EC_TENT_HIGH, 0, 2250, 2350)))
case('EC side crosses Y 400 under the plane', 'REG.EC.SIDEPOD_TOP', 'Regulations', 'PASS',
     lambda: add('rear_body', *prism(EC_TENT_LOW, 0, 2250, 2350)))

# W1 (G3) floor cases (p26/validate_floor.py). In-wash boards: aft of XF 825 a side-seen face needs a +X normal and
# >= 15 deg to X; a toed-in board (front inboard, W0) faces forward.


def board_plan(x0, y0, x1, y1, t=8.0):
    ln = math.hypot(x1 - x0, y1 - y0)
    nx, ny = -(y1 - y0) / ln * t / 2, (x1 - x0) / ln * t / 2
    return [(x0 - nx, y0 - ny), (x1 - nx, y1 - ny), (x1 + nx, y1 + ny), (x0 + nx, y0 + ny)]


# (its leading end must lie ahead of XF 825: a forward-facing end face aft of it is side-seen and fails, as it should)
case('board in-wash 16 deg (front outboard)', 'REG.FLOOR.BOARD_INWASH', 'Regulations', 'PASS',
     lambda: add('wake_boards', *prism(board_plan(800, 885, 1300, 885 - 500 * math.tan(math.radians(16))), 2, 80, 300)))
case('board in-wash, leading end aft of XF 825', 'REG.FLOOR.BOARD_INWASH', 'Regulations', 'FAIL',
     lambda: add('wake_boards', *prism(board_plan(850, 885, 1300, 885 - 450 * math.tan(math.radians(16))), 2, 80, 300)))
case('board toed in 16 deg (W0 sense)', 'REG.FLOOR.BOARD_INWASH', 'Regulations', 'FAIL',
     lambda: add('wake_boards', *prism(board_plan(850, 756, 1300, 885), 2, 80, 300)))
case('board in-wash 10 deg (< 15)', 'REG.FLOOR.BOARD_INWASH', 'Regulations', 'FAIL',
     lambda: add('wake_boards', *prism(board_plan(850, 885, 1300, 885 - 450 * math.tan(math.radians(10))), 2, 80, 300)))
# Fences: straight, square-tailed plate passes; a fence whose last 100 mm turns 8 deg fails (C3.5 fence d)
FENCE_BENT = [(3100, 200), (3350, 200), (3450, 214), (3450, 220), (3350, 206), (3100, 206)]
case('fence straight, square trailing edge', 'REG.DIFFUSER.FENCE_SHAPE', 'Regulations', 'PASS',
     lambda: add('diffuser_fences', *box((3100, 200, 40), (3450, 206, 100))))
case('fence tail turned 8 deg over 100 mm', 'REG.DIFFUSER.FENCE_SHAPE', 'Regulations', 'FAIL',
     lambda: add('diffuser_fences', *prism(FENCE_BENT, 2, 40, 100)))
# RV-FLOOR-BODY: a Z-50 plate beside the sidepods is inside; a block in the diffuser tunnel (under the ramp line,
# outboard of the stepped centre) is not
case('floor plate Z 50-62, X 1500-2500, +-600', 'REG.FLOOR.BODY_RV', 'Regulations', 'PASS',
     lambda: add('floor', *box((1500, -600, 50), (2500, 600, 62))))
case('floor block in the diffuser tunnel', 'REG.FLOOR.BODY_RV', 'Regulations', 'FAIL',
     lambda: add('floor', *box((3200, 250, 60), (3400, 300, 80))))
# LED >= 4 mm thick above Z 60
case('LED plate 6 mm thick', 'REG.FLOOR.LED_THICKNESS', 'Regulations', 'PASS',
     lambda: add('floor_le_device', *box((1090, 330, 60), (1210, 336, 120))))
case('LED plate 3 mm thick', 'REG.FLOOR.LED_THICKNESS', 'Regulations', 'FAIL',
     lambda: add('floor_le_device', *box((1090, 330, 60), (1210, 333, 120))))

# W1 (G1) cases. REG.HALO restated (lead decision D1): the `halo` node ends on flat faces ON Z 695 and its top equals
# design A's (centreline top + half the tube, +-1 mm); the pillar passes through the front fixing axis (855, 660).
def halo_scene(foot_z=695.0, pillar_x=855.0):
    top = max(p[2] for p in DESIGN['halo']['hoop_centreline']) + 0.5 * DESIGN['halo']['tube_section']['h']
    legs = [box((1720, s * 340 if s < 0 else 300, foot_z), (1810, -300 if s < 0 else 340, 760)) for s in (-1, 1)]
    add('halo', *join(box((1100, -330, top - 30), (1200, 330, top)), *legs))
    add('halo_pillar', *box((pillar_x - 10, -10, 630), (pillar_x + 10, 10, 840)))


case('halo legs end on Z 695, top = design A', 'REG.HALO', 'Regulations', 'PASS', lambda: halo_scene())
case('halo legs reach Z 674 (W0 block)', 'REG.HALO', 'Regulations', 'FAIL', lambda: halo_scene(foot_z=674.0))
case('halo pillar 15 mm off the fixing axis', 'REG.HALO', 'Regulations', 'FAIL', lambda: halo_scene(pillar_x=870.0))


# REG.CHASSIS.MID_RADII (C3.7.3 c / d): a rounded tub and nose meeting smoothly at the opening front pass; a rim that steps
# up (the W0 linear rim table: an R ~ 0 concave kink in side view) and a nose narrower than the tub at the junction fail.
def section_loft(name, stations, w=600.0, r=50.0, seg=4):
    """stations: [(X, z_bottom, z_top)] -> closed loft of CCW rounded rectangles (Y, Z) with fan caps."""
    rings = []
    for x, zb, zt in stations:
        ring = rounded_rect(w if not isinstance(w, dict) else w[x], zt - zb, r, seg, 0.0, 0.5 * (zb + zt))
        rings.append([(x, y, z) for y, z in ring])
    n = len(rings[0])
    V = [p for ring in rings for p in ring]
    F = []
    for k in range(len(rings) - 1):
        for j in range(n):
            j2 = (j + 1) % n
            F.append([k * n + j, k * n + j2, (k + 1) * n + j2, (k + 1) * n + j])
    V.append((stations[0][0], 0.0, 0.5 * (stations[0][1] + stations[0][2])))
    V.append((stations[-1][0], 0.0, 0.5 * (stations[-1][1] + stations[-1][2])))
    c0, c1 = len(V) - 2, len(V) - 1
    last = (len(rings) - 1) * n
    for j in range(n):
        j2 = (j + 1) % n
        F.append([c0, j2, j])
        F.append([c1, last + j, last + j2])
    add(name, V, F)


MID_X = [980.0, 1100.0, 1300.0, 1470.0, 1490.0, 1600.0, 1830.0]


def mid_scene(step=False, narrow_nose=False):
    tops = {x: (700.0 if (step and x >= 1490.0) else 600.0) for x in MID_X}
    section_loft('cockpit__tub', [(x, 200.0, tops[x]) for x in MID_X])
    section_loft('nose_chassis', [(x, 200.0, 600.0) for x in (-200.0, 400.0, 980.0)], w=560.0 if narrow_nose else 600.0)


case('mid chassis: rounded tub continues the nose', 'REG.CHASSIS.MID_RADII', 'Regulations', 'PASS', lambda: mid_scene())
case('mid chassis: rim steps up 100 mm over 20 mm', 'REG.CHASSIS.MID_RADII', 'Regulations', 'FAIL', lambda: mid_scene(step=True))
case('mid chassis: nose 20 mm narrower at the junction', 'REG.CHASSIS.MID_RADII', 'Regulations', 'FAIL',
     lambda: mid_scene(narrow_nose=True))


# W1 integration cases. STEER.LINKS_BODY / STEER.LINKS_CROSSING: the faired links (design sections) from the anchors
# (links_fia on the root empty, as the standalone validator reads a saved build) against the body parts.
def link_scene(links, diffuser_top=150.0):
    root = bpy.data.objects.new('padok_car', None)
    bpy.context.scene.collection.objects.link(root)
    root['padok_anchors'] = json.dumps({'links_fia': links})
    add('diffuser', *box((3000, -360, 50), (3500, 360, diffuser_top)))       # a tunnel roof block, Z 50 -> top
    add('rear_body', *box((2900, -300, 60), (3600, 300, 500)))


def rl(name, a, b, sec='wishbone'):
    return {'name': name, 'corner': 'rr', 'in': list(a), 'out': list(b), 'section': sec}


case('rear wishbone leg through the diffuser block', 'STEER.LINKS_BODY', 'Steering and heave', 'FAIL', lambda: link_scene(
    [rl('rr_lwb_r', (3450, 290, 120), (3400, 620, 120))]))
case('rear wishbone leg 30 mm over the diffuser block', 'STEER.LINKS_BODY', 'Steering and heave', 'PASS', lambda: link_scene(
    [rl('rr_lwb_r', (3450, 290, 192), (3400, 620, 192))]))
case('inboard end buried 8 mm in its snap target', 'STEER.LINKS_BODY', 'Steering and heave', 'PASS', lambda: link_scene(
    [rl('rr_lwb_f', (3200, 292, 300), (3400, 620, 300))]))
case('push rod through a track rod mid-span', 'STEER.LINKS_CROSSING', 'Steering and heave', 'WARN', lambda: link_scene(
    [rl('rr_track', (3300, 310, 330), (3300, 700, 330), 'rod'), rl('rr_push', (3300, 310, 450), (3300, 700, 200), 'rod')]))
case('two legs of one wishbone (shared joint)', 'STEER.LINKS_CROSSING', 'Steering and heave', 'PASS', lambda: link_scene(
    [rl('rr_uwb_f', (3100, 310, 450), (3400, 700, 450)), rl('rr_uwb_r', (3600, 310, 450), (3400, 700, 450))]))

try:
    subset_case()
except Exception:  # a crash is a mismatch, not a silent skip
    RESULTS.append((False, 'subset cases crashed', 'SUBSET', 'PASS', 'CRASH', traceback.format_exc()[-400:]))
    print(traceback.format_exc())

# ------------------------------------------------------------------------------------------ summary
bad = [r for r in RESULTS if not r[0]]
rules = sorted({r[2] for r in RESULTS})
print(f'\n{len(RESULTS)} cases over {len(rules)} rules, {len(bad)} mismatches')
if RESULTS_PATH:
    json.dump([{'ok': r[0], 'case': r[1], 'rule': r[2], 'expect': r[3], 'got': r[4], 'value': r[5]} for r in RESULTS],
              open(RESULTS_PATH, 'w'), indent=1, default=str)
sys.stdout.flush()
import os  # noqa: E402
os._exit(1 if bad else 0)
