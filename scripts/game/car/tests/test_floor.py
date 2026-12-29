"""G3 (floor, diffuser) generator checks, pure numpy (no bpy): Blender's bundled Python runs them.

    "<Blender>/5.2/python/bin/python.exe" -B scripts/game/car/tests/test_floor.py <design.json> <regs_2026_envelopes.json>

- _plate: welded Coons patches with a hole give one closed, outward shell of Euler characteristic 0.
- the diffuser roof law: on or above both regulation lines (Z 50 floor, the RV tunnel ramp), C1 at the blend ends,
  <= 51 mm at X 2875 (the rear body's bottom, Z 52 up to X 2875, stays inside the roof plate).
- floor / diffuser at LOD0 / 1 / 2: closed outward shells, mirror symmetry, triangle budgets (LOD0 <= 8000 for G3;
  LOD1 / LOD2 no more than W0-D's 664 / 236, spec 3.5), every Main Floor vertex inside the union of its volumes.
- boards: in-wash >= 15 deg aft of XF 825 on the built centrelines, inside the RV-FLOOR-BOARD band.
- plank: holes at the C3.6 c positions; bottom face 12 mm inside the outline, the rear 6 x 100 ramp.
- determinism: two builds give identical vertex arrays.
Exit 1 on any failure; nothing is written.
"""
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo

CAR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CAR))

import numpy as np  # noqa: E402

from p26 import floor_geom as FG  # noqa: E402
from p26 import spec as S  # noqa: E402
from p26.parts import _plate, diffuser, floor  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


def closed_outward(md):
    out = []
    for sh in md.shells():
        er = md.edge_report(sh)
        if not er["closed"] or md.signed_volume(sh) <= 0:
            out.append((md.src[sh[0]], er["boundary"], er["nonmanifold"], round(md.signed_volume(sh))))
    return out


def mirror_dev(md):
    V = md.v
    M = V * np.array([1.0, -1.0, 1.0])
    worst = 0.0
    for i in range(0, len(M), max(1, len(M) // 3000)):
        worst = max(worst, float(np.min(np.linalg.norm(V - M[i], axis=1))))
    return worst


class Ctx:
    def __init__(self, sp):
        self.spec, self.anchors, self.cache = sp, {}, {}


def main():
    design, regs = sys.argv[1], sys.argv[2]
    sp = S.load(design, regs)
    d = sp.d
    E = sp.regs["floor"]

    # ---------------- _plate
    m2 = _plate.Mesh2D()
    ring_in = [(20 * math.cos(a), 20 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 13)[:-1]]
    sq = [(60 * math.cos(a) / max(abs(math.cos(a)), abs(math.sin(a))), 60 * math.sin(a) / max(abs(math.cos(a)), abs(math.sin(a))))
          for a in np.linspace(0, 2 * math.pi, 13)[:-1]]
    for k in range(12):
        j = (k + 1) % 12
        G = np.array([[ring_in[k], sq[k]], [ring_in[j], sq[j]]])
        m2.add_grid(G)
    md = _plate.plate(m2, lambda P, h: np.c_[P, 10.0 * h], _plate.round_rim(lambda P: np.where(
        np.linalg.norm(P, axis=1) < 30, 0.0, 3.0), 2))
    V, F = len(md.v), md.n_faces
    E_ = md.edge_report()["edges"]
    check("_plate: a plate round a hole is one closed outward shell", not closed_outward(md) and len(md.shells()) == 1)
    check("_plate: Euler characteristic 0 (one through-hole)", V - E_ + F == 0, f"V - E + F = {V - E_ + F}")

    # ---------------- roof law
    law = FG.roof_law(d["diffuser"])
    xs = np.linspace(law.start_x - 50, d["diffuser"]["X"][1], 2000)
    z = law(xs)
    ramp = 50.0 + 115.0 * (xs - 2875.0) / 825.0
    check("roof law on or above Z 50 and the RV tunnel ramp", bool(np.all(z >= np.maximum(50.0, ramp) - 1e-9)),
          f"min margin {float(np.min(z - np.maximum(50.0, ramp))):.3f}")
    dz = np.gradient(z, xs)
    jumps = np.abs(np.diff(dz)).max()
    check("roof law is C1 (no slope jump)", jumps < 0.01, f"max slope step {jumps:.5f}")
    check("roof at X 2875 <= 51 (the rear body's Z 52 bottom stays in the plate)", law(2875.0) <= 51.0, f"{law(2875.0):.2f}")
    check("roof blend radius >= 25 (Main Floor surfaces)", law.R >= 25.0, law.R)

    # ---------------- builds
    ctx = Ctx(sp)
    tris = {}
    for mod in (floor, diffuser):
        for lod in (0, 1, 2):
            m = mod.build(ctx, lod)[0][1]
            tris[(mod.NAME, lod)] = m.tri_count()
            check(f"{mod.NAME} LOD{lod}: closed outward shells", not closed_outward(m), closed_outward(m)[:3])
            check(f"{mod.NAME} LOD{lod}: mirror symmetric (<= 0.5 mm)", mirror_dev(m) <= 0.5, f"{mirror_dev(m):.4f} mm")
            check(f"{mod.NAME} LOD{lod}: no degenerate face (area >= 0.01 mm2)", m.min_face_area() >= 0.01,
                  f"{m.min_face_area():.4f}")
    l0 = tris[("floor", 0)] + tris[("diffuser", 0)]
    l1 = tris[("floor", 1)] + tris[("diffuser", 1)]
    l2 = tris[("floor", 2)] + tris[("diffuser", 2)]
    check("LOD0 floor + diffuser <= 8000 triangles (spec 3.5: 6000 + 2000)", l0 <= 8000, l0)
    check("LOD1 floor + diffuser <= W0-D's 664 (spec 3.5: LOD1 may not grow)", l1 <= 664, l1)
    check("LOD2 floor + diffuser <= W0-D's 236 (spec 3.5: LOD2 may not grow)", l2 <= 236, l2)

    # ---------------- volumes (LOD0): every Main Floor vertex inside the union of its RVs
    fl = floor.build(ctx, 0)[0][1]
    df = diffuser.build(ctx, 0)[0][1]
    tri, own = fl.triangles()
    keep = np.array([s in ("floor:floor", "floor:keel", "floor:floor_foot") for s in fl.src])
    vid = np.unique(tri[keep[own]].ravel())
    tri2, own2 = df.triangles()
    keep2 = np.array([s in ("diffuser:roof", "diffuser:floor_sidewall") for s in df.src])
    vid2 = np.unique(tri2[keep2[own2]].ravel())
    P = np.vstack([fl.v[vid], df.v[vid2]])
    e = FG.main_floor_excess(E, P)
    k = int(np.argmax(e))
    check("Main Floor vertices inside RV-FLOOR-BODY u FOOT u CORNER u SIDEWALL", e.max() <= 0.5,
          f"worst {e.max():.2f} mm at {np.round(P[k]).tolist()}")

    # ---------------- boards
    L = floor.FloorLaw(sp)
    for name, b in (("main", L.board_main), ("inner", L.board_inner)):
        xs = np.linspace(825.0, b.X[1], 200)
        ang = np.degrees(np.arctan(-b.slope(xs)))
        check(f"{name} board: in-wash >= 15 deg aft of XF 825", float(ang.min()) >= 15.0, f"min {ang.min():.2f} deg")
        xs = np.linspace(b.X[0], b.X[1], 200)
        band = E["floor_board_RV_plan"]
        for s in (-1.0, 1.0):
            # gate fix r2: the main board's joggle / curl (Board.disp, along the plan normal) at its worst Z
            dmax = max((b.disp(xs, np.full(len(xs), z)) for z in np.linspace(90.0, 345.0, 12)), key=lambda a: float(a.sum()))
            nx_, ny_ = b.normal(xs)
            o = s * b.t / 2 + dmax
            Q = np.c_[xs + o * nx_, b.y(xs) + o * ny_]
            ex = FG.poly_excess(band["plan_XY"], Q).max()
            check(f"{name} board face {'+' if s > 0 else '-'}t/2 inside the RV-FLOOR-BOARD band", ex <= 0.5, f"{ex:.2f}")

    # ---------------- plank
    pk = d["floor"]["plank"]
    rng = E["plank_holes"]["X_ranges"]
    check("plank holes at the C3.6 c positions", all(lo <= x <= hi for x, (lo, hi) in zip(sorted(pk["holes"]["X"]), rng)),
          pk["holes"]["X"])
    pm = floor.plank(sp, 0)
    bot = pm.v[pm.v[:, 2] < -9.5]
    fil = FG.fillet_polygon([tuple(p) for p in pk["plan"]], {int(k): float(v) for k, v in pk["fillets"].items()}, 0.25)
    poly = np.vstack([fil, fil[::-1][1:-1] * np.array([1.0, -1.0])])
    din = FG.poly_distance(poly, bot[:, :2])
    check("plank bottom face >= 12 mm inside the outline (6 x 12 chamfer)", din.min() >= 12.0 - 0.5, f"min {din.min():.2f}")
    check("plank bottom face ends >= 100 mm ahead of the rear edge (6 x 100)", bot[:, 0].max() <= pk["X"][1] - 100.0 + 0.5,
          f"max X {bot[:, 0].max():.1f}")

    # ---------------- determinism
    a = floor.build(ctx, 0)[0][1].v
    b_ = floor.build(ctx, 0)[0][1].v
    check("floor LOD0 is deterministic (bit-identical vertices)", a.shape == b_.shape and np.array_equal(a, b_))

    print(f"\n{'PASS' if not bad else 'FAIL'}: {bad} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
