# SPDX-License-Identifier: GPL-3.0-or-later
"""Unit checks of validate_geom (no Blender needed: Blender's bundled Python or any Python with numpy):

    python scripts/game/car/tests/test_curv.py

curvature_bands on synthetic arcs / creases and on section traces from the W0-A blockout."""
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'p26'))
import numpy as np  # noqa: E402

import validate_geom as G  # noqa: E402

bad = 0


def expect(name, got, lo, hi):
    global bad
    ok = lo <= got <= hi
    bad += not ok
    print('ok ' if ok else 'BAD', name, round(got, 2), [lo, hi])


def rr(w, h, r, seg):
    pts = []
    for cx, cz, a0 in [(w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)]:
        if r == 0:
            pts.append((cx, cz))
            continue
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    return np.array(pts)


def fold(R, phi, n, flat=200):
    pts = [(-flat, 0.0), (0.0, 0.0)]
    for k in range(1, n + 1):
        t = math.radians(phi) * k / n
        pts.append((R * math.sin(t), R * (1 - math.cos(t))))
    e = pts[-1]
    d = (math.cos(math.radians(phi)), math.sin(math.radians(phi)))
    pts.append((e[0] + flat * d[0], e[1] + flat * d[1]))
    return np.array(pts)


def rmin(pts, closed, r_split=150):
    b = G.curvature_bands(np.asarray(pts, float), closed, r_split=r_split)
    return min((x['radius'] for x in b), default=math.inf)


expect('rounded rect R100 x6', rmin(rr(1200, 500, 100, 6), True), 97, 101)
expect('rounded rect R40 x6', rmin(rr(1200, 500, 40, 6), True), 38, 41)
expect('rounded rect knife', rmin(rr(1200, 500, 0, 1), True), 0, 0)
circ = np.array([(100 * math.cos(t), 100 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 64, endpoint=False)])
expect('circle R100', rmin(circ, True, 300), 99, 101)
for R, n, lo, hi in ((75, 3, 73, 76), (75, 1, 73, 76), (0.001, 1, 0, 0.1), (40, 3, 39, 41), (75, 8, 73, 76), (45, 3, 44, 46)):
    expect(f'12 deg fold R{R} x{n}', rmin(fold(R, 12, n), False), lo, hi)
expect('50 deg fold R75 x3', rmin(fold(75, 50, 3), False), 73, 76)
# A twisted-quad zigzag on a straight line must not read as creases.
zz = np.array([(i * 10.0, (0.5 if i % 2 else 0.0)) for i in range(21)])
b = G.curvature_bands(zz, False, r_split=150, info=(info := {}))
expect('zigzag min radius (smooth line)', min((x['radius'] for x in b), default=math.inf), 150, math.inf)
# A crease at the edge of an exempt zone stays whole and is dropped with it.
f = fold(40, 12, 3)
ig = f[:, 0] < 5.0
expect('band touching an exempt zone is dropped', rmin_ig := min((x['radius'] for x in G.curvature_bands(f, False, ignore=ig, r_split=150)),
                                                                 default=math.inf), 1e9, math.inf)
# Blockout traces (validator run on W0-A's raw blockout, 23.09.2026): the reasons for the earlier false creases.
traces = {
    'nose X-1202 (twisted quads, 1 mm chords)': ([[113.4, 173.4], [111.6, 178.6], [111.2, 179.5], [106.8, 188.7], [106.2, 189.6], [101.8, 198.8],
                                                 [101.2, 199.7], [96.8, 205.7], [96.2, 206.6]], 90),
    'rear body X1170 (band split by a 0.46 deg vertex)': ([[642.3, 323.3], [644.3, 330.8], [646.3, 338.9], [646.6, 346.6], [646.9, 355.0],
                                                           [645.6, 373.9], [644.0, 396.5], [642.7, 415.4], [641.1, 438.0]], 150),
}
for name, (pts, rs) in traces.items():
    info = {}
    b = G.curvature_bands(np.array(pts), False, r_split=rs, info=info)
    print('   ', name, 'twist merges', info.get('twist'), [(round(x['radius'], 1), round(x['turn_deg'], 1), x['sign'], x['vertices']) for x in b])
    concave = [x for x in b if x['sign'] < 0 and x['turn_deg'] > 1.0]
    expect(name + ': no concave band > 1 deg', len(concave), 0, 0)
sys.exit(1 if bad else 0)
