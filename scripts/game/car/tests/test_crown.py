"""Unit checks of p26/crown.py (no Blender needed: Blender's bundled Python or any Python with numpy):

    python -B scripts/game/car/tests/test_crown.py

crowned_chain must give rounded_chain's point count and feature indices, keep every fillet at its (shared) radius and
tangent to both crowned faces, bulge each face by its crown, and make the sym_last crest horizontal on the centreline.
The chains below are the rear-body half-sections of W1 (cockpit zone and engine-cover zone)."""
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np  # noqa: E402

from p26.crown import crowned_chain  # noqa: E402
from p26.section import rounded_chain  # noqa: E402

bad = 0


def expect(name, ok, detail=""):
    global bad
    bad += not ok
    print("ok " if ok else "BAD", name, detail)


def circ(a, b, c):
    a, b, c = map(np.asarray, (a, b, c))
    ab, bc, ca = np.linalg.norm(b - a), np.linalg.norm(c - b), np.linalg.norm(a - c)
    cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    return math.inf if abs(cr) < 1e-12 else ab * bc * ca / (2 * abs(cr))


def max_turn_deg(P, lo, hi):
    """Largest direction change between consecutive segments over points lo..hi (tangent continuity probe)."""
    worst = 0.0
    for k in range(max(lo, 1), min(hi, len(P) - 2) + 1):
        d1, d2 = P[k] - P[k - 1], P[k + 1] - P[k]
        a = math.degrees(math.atan2(d1[0] * d2[1] - d1[1] * d2[0], float(np.dot(d1, d2))))
        worst = max(worst, abs(a))
    return worst


# engine-cover zone half-section (bottom centre -> top centre), X 2100 of W0-D
ec = [(0.0, 52.0), (407.0, 52.0), (622.0, 309.0), (588.0, 460.0), (482.0, 500.0), (450.0, 507.0), (74.0, 900.0),
      (0.0, 900.0)]
radii = [0, 8, 78, 78, 150, 55, 78, 0]
segs = [0, 2, 3, 3, 3, 3, 2, 0]
div = [1, 4, 1, 2, 2, 5, 1]
crown = [0.0, 0.02, 0.025, 0.02, 0.015, 0.025, 0.02]
plain, fp = rounded_chain(ec, radii, segs, edge_div=div)
same, fs = crowned_chain(ec, radii, segs, edge_div=div, crown=[0.0] * 7)
expect("zero crown = rounded_chain", np.array_equal(plain, same) and fp == fs)
pts, f = crowned_chain(ec, radii, segs, edge_div=div, crown=crown, sym_last=True)
expect("point count", len(pts) == len(plain), f"{len(pts)} vs {len(plain)}")
expect("feature indices", {k: v for k, v in f.items() if isinstance(k, int)} == fp)
expect("no radius shrunk", f["radius_scaled"] == {}, str(f["radius_scaled"]))
expect("no face dropped", f["crown_dropped"] == [], str(f["crown_dropped"]))
expect("bottom centre kept", np.allclose(pts[0], ec[0]))
# fillet radii: circle through each band's first / middle / last point
for i, want in ((2, 78), (3, 78), (5, 55), (6, 78)):
    a, b = f[i]
    r = circ(pts[a], pts[(a + b) // 2], pts[b])
    expect(f"corner {i} radius R{want}", abs(r - want) < 0.5, f"{r:.2f}")
# tangent continuity: across each band's ends the direction changes by no more than the band's own step
for i in (2, 3, 5, 6):
    a, b = f[i]
    step = max_turn_deg(pts, a + 1, b - 1)
    ends = max(max_turn_deg(pts, a, a), max_turn_deg(pts, b, b))
    expect(f"corner {i} tangent at its ends", ends <= step * 1.05 + 0.5, f"ends {ends:.2f} step {step:.2f}")
# crown: the flank face (corner 2 -> corner 3) bulges outward by ~2.5 % of its chord
a, b = f[2][1], f[3][0]
chord = pts[b] - pts[a]
n_out = np.array([chord[1], -chord[0]]) / np.linalg.norm(chord)
bulge = max(float(np.dot(pts[k] - pts[a], n_out)) for k in range(a, b + 1))
expect("flank bulges outward", bulge > 0.5, f"{bulge:.2f} mm over a {np.linalg.norm(chord):.0f} mm run")
# sym_last: crest horizontal on the centreline and raised by crown x 2 x half-width
top = pts[-1]
expect("crest on the centreline", abs(top[0]) < 1e-9)
expect("crest raised", abs(top[1] - (900.0 + 0.02 * 2 * 74.0)) < 1e-6, f"{top[1]:.3f}")
d_last = pts[-1] - pts[-2]
expect("crest horizontal at Y 0", abs(math.degrees(math.atan2(d_last[1], -d_last[0]))) < 1.5,
       f"{math.degrees(math.atan2(d_last[1], -d_last[0])):.2f} deg")
# the ramp stays monotonic (rising inboard) with its crown: no Z-plane islands (C3.8.2 b)
seg = pts[f[3][1]:f[5][0] + 1]
expect("ramp rises inboard", bool((np.diff(seg[:, 1]) >= -1e-9).all()))
# cockpit-zone chain (buried inboard part, no crown there) and a near-straight inactive crease point (radius 0)
ck = [(0.0, 52.0), (431.0, 52.0), (678.0, 317.0), (644.0, 483.0), (395.0, 575.0), (345.0, 596.0), (245.0, 556.0),
      (0.0, 556.0)]
p2, f2 = crowned_chain(ck, [0, 8, 78, 78, 0, 75, 50, 0], segs, edge_div=div, crown=[0, 0.02, 0.025, 0.02, 0.015, 0, 0])
pp, fq = rounded_chain(ck, [0, 8, 78, 78, 0, 75, 50, 0], segs, edge_div=div)
expect("cockpit chain count", len(p2) == len(pp) and {k: v for k, v in f2.items() if isinstance(k, int)} == fq)
expect("buried faces untouched", np.allclose(p2[f2[6][0]:], pp[fq[6][0]:]))
# a short straight ramp between a convex shoulder and a concave inner corner next to a crowned engine-cover side (the
# W1 rear-body case at X 2920): the inner fillet must not overrun the ramp; it shrinks a little instead
short = [(0.0, 59.0), (317.0, 59.0), (342.4, 260.0), (325.6, 362.0), (263.0, 398.9), (247.8, 403.0), (47.0, 628.0),
         (0.0, 628.0)]
p3, f3 = crowned_chain(short, [0, 8, 78, 78, 0, 55, 78, 0], segs, edge_div=div, crown=[0, 0.02, 0.025, 0, 0, 0.025, 0.02],
                       sym_last=True)
run = p3[f3[3][1]:f3[5][0] + 1]
along = np.diff(run[:, 0])
expect("short ramp: points run inboard monotonically", bool((along <= 1e-9).all()), f"max step {along.max():.4f}")
expect("short ramp: the overrun fillet shrinks and says so (rear_body fades that crown instead)",
       5 in f3["radius_scaled"] and f3["radius_scaled"][5] < 1.0, str(f3["radius_scaled"]))
# max_turn_share: a 12 deg rounded corner between two 2.5 % crowned faces keeps >= 65 % of its turning with share 0.35
kink = [(0.0, 0.0), (0.0, 200.0), (math.sin(math.radians(12)) * -200.0, 200.0 + math.cos(math.radians(12)) * 200.0),
        (-100.0, 700.0)]


def fillet_turn(pts, f, i):
    a, b = f[i]
    d1, d2 = pts[a] - pts[a - 1], pts[b + 1] - pts[b]
    return abs(math.degrees(math.atan2(d1[0] * d2[1] - d1[1] * d2[0], float(np.dot(d1, d2)))))


full, ff = crowned_chain(kink, [0, 78, 78, 0], [0, 3, 3, 0], edge_div=[2, 2, 2], crown=[0.025, 0.025, 0.0])
lim, fl = crowned_chain(kink, [0, 78, 78, 0], [0, 3, 3, 0], edge_div=[2, 2, 2], crown=[0.025, 0.025, 0.0],
                        max_turn_share=0.35)
expect("unlimited crowns eat a 12 deg crease", fillet_turn(full, ff, 1) < 0.5 * 12.0, f"{fillet_turn(full, ff, 1):.2f} deg")
expect("max_turn_share keeps >= 65 % of it", fillet_turn(lim, fl, 1) >= 0.64 * 12.0, f"{fillet_turn(lim, fl, 1):.2f} deg")
sys.exit(1 if bad else 0)
