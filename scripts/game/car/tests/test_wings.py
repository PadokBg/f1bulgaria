"""Wing-generator checks (G4, wave 1). No Blender needed: Blender's bundled Python or any Python with numpy.

    python -B scripts/game/car/tests/test_wings.py <design.json> <regs_2026_envelopes.json>

- _wing helpers: the shift-invariant slot solver agrees with section.place_next; loft_fast is loft() bit for bit;
  kink_blend stays on the cleared side of the kinked line; rounded_plate makes one closed, outward shell whose face
  edges stay under the requested length and whose corners keep the edge-curvature radius.
- Front wing: the slot solve is LOD-independent (same hinge anchors at LOD0/1/2); el3's trailing-edge plan curve keeps
  a circumradius over 15 mm neighbours >= 200 (C3.10.1 l); the shading is continuous across the flap split planes
  (identical corner normals on the shared rings); el1's tip LE sits inside the endplate's full-thickness front.
- Rear wing: the AoA scale is smooth (no step in ds/dY over 5 mm) and every station fits the Corner-Mode ceiling;
  el1's aft underside has no concave kink; the endplate has edge loops on the padok.bg panel.
Exit code 1 on any failure; nothing is written.
"""
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
CAR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CAR)

import numpy as np  # noqa: E402

from p26 import BuildContext, spec as S  # noqa: E402
from p26.frame import Frame  # noqa: E402
from p26.loft import loft  # noqa: E402
from p26.mesh import MeshData  # noqa: E402
from p26.parts import _wing as W, front_wing as FW, rear_wing as RW  # noqa: E402
from p26.section import airfoil_ring, naca4_inverted, place_next  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


def circum_min(P, step=15.0):
    """Smallest circumradius of (P(s - step), P(s), P(s + step)) along a plan polyline resampled every 1 mm."""
    d = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    s = np.arange(step, d[-1] - step, 1.0)
    Q = np.stack([np.interp(s, d, P[:, k]) for k in range(2)], axis=1)
    A = np.stack([np.interp(s - step, d, P[:, k]) for k in range(2)], axis=1)
    B = np.stack([np.interp(s + step, d, P[:, k]) for k in range(2)], axis=1)
    a, b, c = np.linalg.norm(Q - A, axis=1), np.linalg.norm(B - Q, axis=1), np.linalg.norm(B - A, axis=1)
    cr = np.abs((Q - A)[:, 0] * (B - A)[:, 1] - (Q - A)[:, 1] * (B - A)[:, 0])
    R = a * b * c / np.maximum(2.0 * cr, 1e-12)
    return float(R.min())


def main():
    design, regs = sys.argv[1], sys.argv[2]
    sp = S.load(design, regs)
    fw, rw = sp.d["front_wing"], sp.d["rear_wing"]

    # ---------------------------------------------------------------- helpers
    up1, _ = naca4_inverted(250, 0.06, 0.4, 0.08, 4, (-1250.0, 63.0), n=24)
    worst = 0.0
    for aoa in (4.0, 12.0, 16.0, 24.0):
        a = place_next(up1, up1[:, 0].max(), 150, 0.08, 0.4, 0.07, aoa, 12, 8)
        b = W.place_next_fast(up1, up1[:, 0].max(), 150, 0.08, 0.4, 0.07, aoa, 12, 8)
        worst = max(worst, float(np.abs(a - b).max()))
    check("place_next_fast agrees with section.place_next", worst < 1e-6, f"max |d| {worst:.2e} mm")

    rings = []
    for k, y in enumerate(np.linspace(0.0, 300.0, 6)):
        up, lo = naca4_inverted(150 + 5 * k, 0.08, 0.4, 0.07, 10 + 2 * k, (0.0, 3.0 * k), n=8)
        r = airfoil_ring(up, lo)
        rings.append(np.stack([r[:, 0], np.full(len(r), y), r[:, 1]], axis=1))
    ra = loft(np.array(rings), cap0="ladder", cap1="ladder", apex=8, sharp_j=(0, 16), uv=False)
    rb = W.loft_fast(np.array(rings), apex=8, sharp_j=(0, 16))
    same = ra.mesh.faces == rb.mesh.faces and np.array_equal(ra.fj, rb.fj) and np.array_equal(ra.fs, rb.fs)
    dn = float(np.nanmax(np.abs(ra.mesh.cn - rb.mesh.cn)))
    check("loft_fast == loft (faces, fs / fj, corner normals)", same and dn < 1e-12
          and np.array_equal(np.isnan(ra.mesh.cn), np.isnan(rb.mesh.cn)), f"normals max |d| {dn:.1e}")

    ys = np.linspace(0.0, 300.0, 601)
    zb = np.array([W.kink_blend(y, 150.0, 60.0, 725.0, 0.14) for y in ys])
    zk = np.where(ys <= 150.0, 725.0, 725.0 + 0.14 * (ys - 150.0))
    slope = np.diff(zb) / np.diff(ys)
    check("kink_blend: on or above the kinked floor, slope continuous", bool((zb >= zk - 1e-9).all())
          and float(np.abs(np.diff(slope)).max()) < 1e-3, f"max lift {float((zb - zk).max()):.2f} mm")

    outline = np.array([(0.0, 0.0), (500.0, 0.0), (500.0, 160.0), (60.0, 160.0)])
    plate = W.rounded_plate(outline, [0, 1, 2, 3], 12.0, 6.0, [12.0] * 4, [4] * 4,
                            lambda a, b, c: np.stack([a, b, c], axis=1), max_edge=80.0)
    rep = plate.edge_report()
    T, _ = plate.triangles()
    E = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    PE = np.array([(f[k], f[(k + 1) % len(f)]) for f in plate.faces for k in range(len(f))])
    longest = float(np.linalg.norm(plate.v[PE[:, 1]] - plate.v[PE[:, 0]], axis=1).max())
    diag = float(np.linalg.norm(plate.v[E[:, 1]] - plate.v[E[:, 0]], axis=1).max())
    check("rounded_plate: one closed outward shell", rep["closed"] and len(plate.shells()) == 1
          and plate.signed_volume() > 0, str(rep))
    # vertex spacing (polygon edges) is what the AO bake samples; triangle diagonals of the quads are reported only
    check("rounded_plate: polygon edges <= max_edge (80 mm)", longest <= 80.0 * 1.02,
          f"longest polygon edge {longest:.1f} mm, longest triangle edge {diag:.1f} mm")
    # the validator's estimator (validate_clauses.edge_curvature, angle-weighted vertex normals) must read >= 5 mm
    fn = np.cross(plate.v[T[:, 1]] - plate.v[T[:, 0]], plate.v[T[:, 2]] - plate.v[T[:, 0]])
    fn /= np.maximum(np.linalg.norm(fn, axis=1), 1e-12)[:, None]
    vn = np.zeros_like(plate.v)
    for k in range(3):
        a = plate.v[T[:, (k + 1) % 3]] - plate.v[T[:, k]]
        b = plate.v[T[:, (k + 2) % 3]] - plate.v[T[:, k]]
        cosang = (a * b).sum(1) / np.maximum(np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1), 1e-12)
        ang = np.arccos(np.clip(cosang, -1.0, 1.0))
        np.add.at(vn, T[:, k], fn * ang[:, None])
    vn /= np.maximum(np.linalg.norm(vn, axis=1), 1e-12)[:, None]
    Eu = np.unique(np.sort(E, axis=1), axis=0)
    d = plate.v[Eu[:, 1]] - plate.v[Eu[:, 0]]
    kap = ((vn[Eu[:, 1]] - vn[Eu[:, 0]]) * d).sum(1) / np.maximum((d * d).sum(1), 1e-12)
    check("rounded_plate: R12 corners on an R6 round read >= 5 mm (edge-curvature estimator)",
          1.0 / float(kap.max()) >= 5.0, f"smallest convex R {1.0 / float(kap.max()):.2f} mm")

    # ---------------------------------------------------------------- front wing
    anchors = {}
    for lod in (0, 1, 2):
        ctx = BuildContext(sp, None, Frame(sp.d))
        FW.build(ctx, lod)
        anchors[lod] = np.array(ctx.anchors["fw_hinge_right_fia"])
    dmax = max(float(np.abs(anchors[k] - anchors[0]).max()) for k in (1, 2))
    check("FW: hinge anchors identical at LOD0 / 1 / 2 (one solve per station)", dmax < 1e-9, f"max |d| {dmax:.1e}")

    ctx = BuildContext(sp, None, Frame(sp.d))
    out = FW.build(ctx, 0)
    body = MeshData.merge([m for n, m in out if n == "body"])
    n3 = FW.lod_pts(fw, 0, 2)
    st = FW.element_stations(fw, 2, n3)
    te = []
    for y in st:
        r = FW.stack_at(fw, y, n3)[2]
        te.append((y, float(r[:, 0].max())))
    te = np.array(te)
    full = np.vstack([te[::-1] * [-1.0, 1.0], te[1:]])
    Rmin = circum_min(full)
    check("FW: el3 trailing-edge plan polyline, circumradius over 15 mm >= 200 (C3.10.1 l)", Rmin >= 200.0,
          f"min {Rmin:.0f} mm over {len(st)} stations per side")

    # continuous shading across the flap split rings: equal corner normals at equal vertex positions
    src = np.array(body.src)
    cv, cf, _ = body.corner_arrays()
    flap = np.isin(src[cf], ["front_wing:el2", "front_wing:el3"]) & ~np.isnan(body.cn[:, 0])
    P = np.round(body.v[cv[flap]], 6)
    N = body.cn[flap]
    part = body.part[cf[flap]]
    keys = {}
    for p, nn, pid in zip(map(tuple, P), N, part):
        keys.setdefault(p, []).append((nn, pid))
    worst, shared = 0.0, 0
    for p, lst in keys.items():
        pids = {pid for _, pid in lst}
        if len(pids) > 1:  # a vertex position on a moving / fixed split ring
            shared += 1
            ref = lst[0][0]
            for nn, _ in lst[1:]:
                if float(np.dot(ref, nn)) > 0.5:  # same side of the trailing-edge split
                    worst = max(worst, float(np.degrees(np.arccos(np.clip(np.dot(ref, nn), -1, 1)))))
    check("FW: flap split rings shade continuously (moving vs fixed corner normals)", shared > 0 and worst < 0.5,
          f"{shared} shared ring points, worst {worst:.3f} deg")

    ep = fw["endplate"]
    le_tip = FW.stack_at(fw, fw["span_half"], FW.lod_pts(fw, 0, 0))[0][:, 0].min()
    h = ep["thick"] / 2.0  # the endplate's full-round front edge, cut at the element tip's Y
    rim_tip = float(ep["front_X"]) + h - math.sqrt(max(h * h - (fw["span_half"] - ep["Y"]) ** 2, 0.0))
    check("FW: el1's tip LE inside the endplate's rounded front (C3.10.9)", le_tip > rim_tip + 1.0,
          f"el1 tip LE X {le_tip:.1f}, endplate front at Y {fw['span_half']} X {rim_tip:.1f}")

    # ---------------------------------------------------------------- rear wing
    yy = np.arange(0.0, 555.0, 5.0)
    s = np.array([RW.aoa_scale(rw, y) for y in yy])
    ds = np.diff(s) / 5.0
    jump = float(np.abs(np.diff(ds)).max())
    tops = np.array([RW._solve(rw, y, RW.aoa_scale(rw, y))["top"] for y in yy])
    ceiling = rw["volume"]["Z"][1] - rw["corner_mode_top_margin"]
    check("RW: AoA scale smooth (ds/dY steps < 2e-4 / mm between 5 mm steps)", jump < 2e-4, f"max step {jump:.2e}")
    check("RW: every station under the Corner-Mode ceiling (880 - 15)", float(tops.max()) <= ceiling + 1e-6,
          f"max top {tops.max():.2f}")
    e1 = rw["elements"][0]
    up, lo = RW._el1(e1, e1["aoa_deg"], (e1["le"][0], 728.0), 12)
    ang = np.degrees(np.arctan2(np.diff(lo[:, 1]), np.diff(lo[:, 0])))
    turn = np.diff(ang)
    check("RW: el1 underside has no concave kink at the flat (tangent flat_aft)", float(turn.min()) > -0.5,
          f"most concave turn {float(turn.min()):.2f} deg")
    plate = RW.endplate_lod0(rw)
    zs = set(np.round(plate.v[:, 2], 3))
    pl = rw["endplate"]["panel_loops"]
    upper = plate.v[(plate.v[:, 2] > 740) & (plate.v[:, 2] < 840)]
    xs = set(np.round(upper[:, 0], 3))
    check("RW: endplate edge loops on the padok.bg panel (rows Z, columns X)",
          all(round(float(z), 3) in zs for z in pl["Z"]) and all(round(float(x), 3) in xs for x in pl["X"]))
    print(f"{'FAIL' if bad else 'PASS'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
