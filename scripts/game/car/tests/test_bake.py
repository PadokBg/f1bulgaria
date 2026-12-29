# SPDX-License-Identifier: GPL-3.0-or-later
"""AO bake, AO edge-split and BUDGET.AO_* checks (p26/bake.py, wave 2), run inside Blender on synthetic geometry (no
design file, no build):

    blender -b --factory-startup --python scripts/game/car/tests/test_bake.py

- helpers: the stratified cosine directions (mean cos = 2/3), right-handed tangent frames, components / group_pairs;
- split_edges: a fan split and a quad loop cut keep a box closed with its volume, add one triangle per edge and face,
  interpolate UVs / custom normals; two adjacent edges of one quad are refused;
- poly_edge_table: bend 0 along a cylinder's axial edges, the segment angle along its ring edges;
- buried_points: the corners of a small box inside a big one are buried, the rest are not; contact_points (W3 polish)
  buries the rings of a 0.3 mm butt joint between two plates and nothing else, and the weld pairs them across;
- seam_fill: b = v + (seam - v) / f, and the seam value itself below seam_min_fraction;
- sample_surface takes the LOD0 face seen from outside along the normal (also from inside LOD0); fit_corner_values
  recovers a linear AO field from surface samples;
- split_long_edges on a coarse sphere: closed, same volume, mirror-symmetric, no bent long edge left, triangles as
  reported, budget 0 = measure only;
- aero caps (car wave 5 review): a moving flap (part 3) butting two fixed tips: exactly the four end faces are caps
  (both sides), Cycles leaves them near black, the fill gives each cap face the mean skin AO round its ring, symmetric, G/B/A
  untouched; no caps without a moving part;
- bake_scene + write_ao on a small symmetric scene (a slab with a block standing in it, tyres, a LOD1 copy): the
  contact shade, buried corners, R on the k/255 grid, G/B/A untouched, exact mirror symmetry, unit nodes at 1.0, LOD1
  close to LOD0, a byte-identical second run, and the scene left exactly as found;
- the validator's BUDGET.AO_* rules on that scene: PASS where they should, FAIL / WARN / SKIP on planted defects.
Exit code 1 on any failure; nothing is written.
"""
import json
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
CAR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CAR)
sys.path.insert(0, os.path.join(CAR, "p26"))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

from p26 import bake as B  # noqa: E402
from p26 import export  # noqa: E402
from p26.mesh import MeshData, cylinder, lathe  # noqa: E402

import validate as V  # noqa: E402
import validate_checks as VC  # noqa: E402
import validate_scene as VS  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


def raises(fn, exc):
    try:
        fn()
    except exc:
        return True
    except Exception:
        return False
    return False


# ------------------------------------------------------------------ geometry builders
def unit_box(L):
    """Closed outward box [0, L] as 6 quads (vertex index = x + 2y + 4z)."""
    V = np.array([[(i & 1) * L[0], ((i >> 1) & 1) * L[1], ((i >> 2) & 1) * L[2]] for i in range(8)], dtype=float)
    F = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    return MeshData(V, F)


def grid_box(lo, hi, n, region=0):
    """Closed outward box with every face cut into n x n quads (shared vertices welded)."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    pts, quads = [], []
    for axis in range(3):
        u, w = (axis + 1) % 3, (axis + 2) % 3
        for side in (0, 1):
            base = len(pts)
            for j in range(n + 1):
                for i in range(n + 1):
                    p = np.empty(3)
                    p[axis] = hi[axis] if side else lo[axis]
                    p[u] = lo[u] + (hi[u] - lo[u]) * i / n
                    p[w] = lo[w] + (hi[w] - lo[w]) * j / n
                    pts.append(p)
            for j in range(n):
                for i in range(n):
                    a, b = base + j * (n + 1) + i, base + j * (n + 1) + i + 1
                    c, d = b + n + 1, a + n + 1
                    quads.append((a, b, c, d) if side else (a, d, c, b))  # u x w = +axis
    P = np.round(np.array(pts), 9)
    Vu, inv = np.unique(P, axis=0, return_inverse=True)
    inv = inv.ravel()
    md = MeshData(Vu, [tuple(int(inv[k]) for k in q) for q in quads], region=region)
    return md


def sphere(r, seg, rings, centre=(0.0, 0.0, 0.0)):
    elev = np.linspace(-math.pi / 2, math.pi / 2, rings + 1)
    prof = [(r * math.sin(e), r * math.cos(e) if 0 < k < rings else 0.0) for k, e in enumerate(elev)]
    cx, cy, cz = centre
    return lathe(prof, seg, lambda a, rr, ang: np.stack([cx + rr * np.cos(ang), cy + rr * np.sin(ang),
                                                        np.full_like(ang, cz + a)], axis=1))


# ------------------------------------------------------------------ 1. helpers
d = B.hemisphere_dirs(256)
check("hemisphere_dirs: unit, upper hemisphere, cosine-weighted mean cos 2/3",
      np.allclose(np.linalg.norm(d, axis=1), 1.0) and d[:, 2].min() > 0 and abs(d[:, 2].mean() - 2 / 3) < 0.01,
      f"mean z {d[:, 2].mean():.4f}")
N = np.array([[0, 0, 1], [0, 0, -1], [1, 0, 0], [0.3, -0.5, 0.81], [-0.6, 0.6, -0.53]], float)
N /= np.linalg.norm(N, axis=1)[:, None]
T, Bv, Nn = B.tangent_frames(N)
check("tangent_frames: orthonormal and right-handed (T x B = N)",
      np.allclose(np.einsum("ij,ij->i", T, Bv), 0, atol=1e-12) and np.allclose(np.cross(T, Bv), N, atol=1e-12)
      and np.allclose(np.linalg.norm(T, axis=1), 1) and np.allclose(np.linalg.norm(Bv, axis=1), 1))
lab = B.components(6, [0, 1, 4], [1, 2, 5])
check("components", lab.tolist() == [0, 0, 0, 3, 4, 4], lab.tolist())
i, j = B.group_pairs(np.array([5, 3, 5, 5, 3]))
check("group_pairs", sorted(tuple(sorted(p)) for p in zip(i.tolist(), j.tolist())) == [(0, 2), (0, 3), (1, 4), (2, 3)])

# ------------------------------------------------------------------ 2. split_edges
L = (100.0, 40.0, 20.0)


def with_data(md):
    cv, cf, _ = md.corner_arrays()
    md.uv = md.v[cv][:, :2] / 100.0  # affine in position: a correct split keeps uv == position / 100
    n, _, _ = md.unit_normals()
    md.cn = n[cf].copy()
    md.region[:] = np.arange(md.n_faces)
    return md


def closed_volume(md):
    er = md.edge_report()
    return er["closed"], md.signed_volume()


md = with_data(unit_box(L))
added = B.split_edges(md, [(0, 1)])
ok, vol = closed_volume(md)
cv, cf, _ = md.corner_arrays()
check("split_edges fan: +1 triangle per face, closed, volume kept", added == 2 and md.tri_count() == 14 and ok
      and abs(vol - 80000.0) < 1e-6, f"added {added} closed {ok} vol {vol}")
check("split_edges fan: midpoint vertex, UVs interpolated", np.allclose(md.v[8], [50, 0, 0])
      and np.allclose(md.uv, md.v[cv][:, :2] / 100.0))
n_face, _, _ = md.unit_normals()
check("split_edges fan: custom normals follow the face, regions follow the face",
      np.allclose(md.cn, n_face[cf], atol=1e-12) and sorted(set(md.region.tolist())) == list(range(6)))
md = with_data(unit_box(L))
added = B.split_edges(md, [(0, 1), (4, 5)])  # opposite edges of the front quad (0, 1, 5, 4)
ok, vol = closed_volume(md)
front = [f for f in md.faces if len(f) == 4 and all(md.v[k][1] == 0.0 for k in f)]
check("split_edges loop cut: the quad becomes two quads, closed, volume kept",
      added == 4 and len(front) == 2 and ok and abs(vol - 80000.0) < 1e-6, f"added {added} quads {len(front)}")
check("split_edges: two adjacent edges of one quad are refused",
      raises(lambda: B.split_edges(unit_box(L), [(0, 1), (1, 5)]), ValueError))

# ------------------------------------------------------------------ 3. poly_edge_table (bend)
cyl = cylinder((0, 0, 0), (300, 0, 0), 50.0, segments=12)
s = B.Surf.from_meshdata("cyl", cyl)
t = B.poly_edge_table(s)
P0, P1 = s.V[t["a"]], s.V[t["b"]]
axial = np.abs(P0[:, 0] - P1[:, 0]) > 1.0
ring = ~axial & (np.abs(t["len"] - 100.0 * math.sin(math.pi / 12)) < 1e-6)  # between neighbouring segments
check("poly_edge_table: bend 0 along the axial edges of a cylinder", axial.any() and t["bend"][axial].max() < 0.01,
      f"max {t['bend'][axial].max():.4f}")
check("poly_edge_table: ring edges bend by the segment angle (30 deg)",
      ring.any() and np.allclose(t["bend"][ring], 30.0, atol=0.05), f"{t['bend'][ring].min():.3f}..{t['bend'][ring].max():.3f}")

# ------------------------------------------------------------------ 4. buried_points
big = unit_box((100.0, 100.0, 100.0))
small = unit_box((40.0, 20.0, 20.0)).translate([80.0, 40.0, 40.0])
both = MeshData.merge([big, small])
s = B.Surf.from_meshdata("pair", both)
soup = B.Soup([s])
buried, ties = B.buried_points(soup, s.V + 0.3 * s.VN, soup.global_shell(s), 0.001)
expect = np.zeros(16, bool)
expect[8:] = both.v[8:, 0] < 100.0  # the small box's x = 80 corners are inside the big one
check("buried_points: corners inside another shell only", buried.tolist() == expect.tolist(),
      f"{np.nonzero(buried)[0].tolist()} ties {ties}")

# ------------------------------------------------------------------ 4b. contact vertices (W3 polish)
# Two plates of one section butt-joined with a 0.3 mm overlap along Y (the FW footplates at Y 750): the joint rings
# pass the outward-nudge burial test, yet sit inside / on the other plate, where Cycles shades them from inside (AO
# ~0). The contact test (within SETTINGS contact_mm of another shell's surface - a distance test: the plates' side
# faces are coplanar, which fools a parity ray) buries exactly those rings and nothing else.
plate_a = grid_box((0.0, 0.0, 0.0), (50.0, 100.0, 12.0), 4)
plate_b = grid_box((0.0, 99.7, 0.0), (50.0, 200.0, 12.0), 4)
pair = MeshData.merge([plate_a, plate_b])
s = B.Surf.from_meshdata("butt", pair)
soup = B.Soup([s])
own = soup.global_shell(s)
out_bur, _ = B.buried_points(soup, s.V + B.SETTINGS["burial_offset_mm"] * s.VN, own, 0.001)
con_bur = B.contact_points(soup, s.V, own, B.SETTINGS["contact_mm"])
joint = (np.abs(s.V[:, 1] - 100.0) < 1e-6) | (np.abs(s.V[:, 1] - 99.7) < 1e-6)
check("contact: the outward test misses the butt joint's rings (the bug it fixes)", not out_bur[joint].all(),
      f"{int(out_bur[joint].sum())}/{int(joint.sum())} buried by the outward test")
check("contact: with the contact test every joint-ring vertex is buried (the end walls' inner vertices already by the "
      "outward test), and no other vertex", (con_bur | out_bur)[joint].all() and not con_bur[~joint].any()
      and con_bur[joint & ~out_bur].all(), f"joint {int((con_bur | out_bur)[joint].sum())}/{int(joint.sum())} "
      f"other {int(con_bur[~joint].sum())}")
wa, wb = B.contact_weld_pairs(s, con_bur & ~out_bur, 0.5, 10.0)
va, vb = s.loop_v[wa], s.loop_v[wb]
check("contact weld: the joint's two rings pair up corner by corner across the shells (one AO at the joint)",
      len(wa) > 0 and bool((s.shell[va] != s.shell[vb]).all())
      and float(np.linalg.norm(s.V[va] - s.V[vb], axis=1).max()) <= 0.5
      and float(np.einsum("ij,ij->i", s.CN[wa], s.CN[wb]).min()) >= math.cos(math.radians(10.0)),
      f"{len(wa)} pairs")
apart = MeshData.merge([plate_a, grid_box((0.0, 100.5, 0.0), (50.0, 200.0, 12.0), 4)])  # a 0.5 mm gap: no contact
s = B.Surf.from_meshdata("gap", apart)
soup = B.Soup([s])
con_gap = B.contact_points(soup, s.V, soup.global_shell(s), B.SETTINGS["contact_mm"])
check("contact: plates 0.5 mm apart are not in contact", not con_gap.any(), f"{int(con_gap.sum())}")

# W3 pack (realism check after the W3 polish: the contact rule buried the flush nose | tub ring at X 980 and printed a
# dark band): joint_points tells a FLUSH joint (the two shells share the ring and continue one surface) from the
# overlapping butt joint. Flush ring vertices are not buried (only welded); the 0.3 mm overlap stays a contact.
s = B.Surf.from_meshdata("butt", pair)
soup = B.Soup([s])
own = soup.global_shell(s)
j_con, j_fl = B.joint_points(soup, s, own, B.SETTINGS["contact_mm"], B.SETTINGS["flush_mm"],
                             B.SETTINGS["flush_normal_deg"])
check("joint_points: the 0.3 mm overlapping butt joint is contact, never flush (FW footplates keep the W3 fix)",
      not j_fl.any() and bool(np.array_equal(j_con, con_bur)), f"contact {int(j_con.sum())} flush {int(j_fl.sum())}")
flush_pair = MeshData.merge([plate_a, grid_box((0.0, 100.0, 0.0), (50.0, 200.0, 12.0), 4)])  # one shared ring at Y 100
s = B.Surf.from_meshdata("flush", flush_pair)
soup = B.Soup([s])
j_con, j_fl = B.joint_points(soup, s, soup.global_shell(s), B.SETTINGS["contact_mm"], B.SETTINGS["flush_mm"],
                             B.SETTINGS["flush_normal_deg"])
at_y = np.abs(s.V[:, 1] - 100.0) < 1e-6
rim = at_y & ((np.abs(s.V[:, 0]) < 1e-6) | (np.abs(s.V[:, 0] - 50.0) < 1e-6) | (np.abs(s.V[:, 2]) < 1e-6)
              | (np.abs(s.V[:, 2] - 12.0) < 1e-6))
check("joint_points: the shared ring of a flush joint (outer surface continues) is flush, not contact",
      bool(j_fl[rim].all()) and not bool(j_con[rim].any()) and not bool(j_fl[~at_y].any()),
      f"rim {int(rim.sum())}: flush {int(j_fl[rim].sum())} contact {int(j_con[rim].sum())}")
check("joint_points: the cap-interior vertices of the flush joint (hidden, face to face) stay contact",
      bool(j_con[at_y & ~rim].all()), f"{int(j_con[at_y & ~rim].sum())}/{int((at_y & ~rim).sum())}")
wa, wb = B.contact_weld_pairs(s, j_con | j_fl, 0.5, 10.0)
check("joint weld: the flush ring's coincident corners pair up across the shells (one AO at the seam)",
      len(wa) > 0 and bool((s.shell[s.loop_v[wa]] != s.shell[s.loop_v[wb]]).all()), f"{len(wa)} pairs")

# ------------------------------------------------------------------ 5. seam_fill
tri = B.Surf("t", np.array([[0.0, 0, 0], [1, 0, 0], [0, 1, 0]]), [0, 1, 2], np.tile([0, 0, 1.0], (3, 1)), [[0, 1, 2]], [3])
st = dict(B.SETTINGS)
out, n_filled = B.seam_fill(tri, np.array([0.8, 0.5, 0.5]), np.array([0]), np.array([1]), np.array([0.5]),
                            np.array([0.4]), st)
check("seam_fill: b = v + (seam - v) / f", np.allclose(out, [0.8, 0.0, 0.5]) and n_filled == 1, out.tolist())
out, _ = B.seam_fill(tri, np.array([0.5, 0.5, 0.5]), np.array([0]), np.array([1]), np.array([0.3]),
                     np.array([0.9]), st)
check("seam_fill: clamped to [0, 1]", np.allclose(out, [0.5, 1.0, 0.5]), out.tolist())
out, _ = B.seam_fill(tri, np.array([0.8, 0.5, 0.5]), np.array([0]), np.array([1]), np.array([0.02]),
                     np.array([0.4]), st)
check("seam_fill: a tiny visible fraction takes the seam value", np.allclose(out, [0.8, 0.4, 0.5]), out.tolist())
out, _ = B.seam_fill(tri, np.array([0.8, 0.5, 0.5]), np.array([0]), np.array([1]), np.array([0.9]),
                     np.array([0.02]), st, floor=np.array([0.0, st["contact_floor"], 0.0]))
check("seam_fill: a contact vertex's extrapolation stops at contact_floor (W3 pack: no black flap tips)",
      np.allclose(out, [0.8, st["contact_floor"], 0.5]), out.tolist())


# ------------------------------------------------------------------ 5b. LOD lookup and least-squares fit
bx = unit_box((100.0, 100.0, 100.0))
sbx = B.Surf.from_meshdata("box", bx)
soup_bx = B.Soup([sbx])
ao_bx = np.where(sbx.V[sbx.loop_v][:, 2] > 50.0, 0.9, 0.3)  # top corners 0.9, bottom corners 0.3
vals, dist, fb, by_ray = B.sample_surface(soup_bx, [ao_bx], np.array([[50.0, 50.0, 104.0], [50.0, 50.0, 96.0]]),
                                          np.array([[0.0, 0, 1], [0.0, 0, 1]]), 1.0, dict(B.SETTINGS))
check("sample_surface: the LOD0 face seen from outside along the normal, also from a point inside LOD0",
      np.allclose(vals, 0.9) and by_ray.all(), f"{vals.tolist()} by_ray {by_ray.tolist()}")
quad = MeshData(np.array([[0.0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]]), [(0, 1, 2, 3)])
sq = B.Surf.from_meshdata("quad", quad)
ft, fbc, fP, fN = B.surface_samples(sq, 4000, 7)
ref = 0.2 + 0.005 * fP[:, 0]  # linear across the quad: interpolation can match it exactly
u, info = B.fit_corner_values(sq, np.arange(4), np.full(4, 0.5), ft, fbc, ref, 1e-4)
check("fit_corner_values: recovers a linear AO field from surface samples",
      np.allclose(u, 0.2 + 0.005 * sq.V[sq.loop_v][:, 0], atol=2e-3) and info["rms_fitted"] < 1e-3, f"{u.round(4).tolist()} {info}")

# ------------------------------------------------------------------ 6. split_long_edges on a coarse sphere
class Spec:
    def __init__(self, reserve):
        self.d = {"budgets": {"lod0_tris_max": 10 ** 6, "lod0_breakdown": {"ao_edge_split_reserve": reserve}},
                  "acceptance": {"mesh": {"sym_tol_mm": 0.5}}}


class Ctx:
    def __init__(self, md, reserve):
        self.nodes = {0: {"body": md}}
        self.spec = Spec(reserve)


def bent_long(md, lim=80.0, flat=5.0):
    t = B.poly_edge_table(B.Surf.from_meshdata("body", md))
    return int(((t["len"] > lim) & (t["bend"] > flat)).sum())


sph = sphere(400.0, 8, 6)
tris0, vol0, bent0 = sph.tri_count(), sph.signed_volume(), bent_long(sph)
ctx = Ctx(sph.copy(), 0)
rep = B.split_long_edges(ctx)
check("split_long_edges budget 0: measures only", rep["tris_added"] == 0 and ctx.nodes[0]["body"].tri_count() == tris0
      and rep["rounds"][0]["candidates"] > 0, json.dumps(rep["rounds"][0]))
ctx = Ctx(sph.copy(), 20000)
rep = B.split_long_edges(ctx)
md = ctx.nodes[0]["body"]
er = md.edge_report()
mv = B.mirror_vertex_map(md.v, B.MIRROR_FIA, 1e-6)
check("split_long_edges: closed, same volume, triangles as reported", er["closed"]
      and abs(md.signed_volume() - vol0) < 1e-6 * abs(vol0) and md.tri_count() - tris0 == rep["tris_added"] > 0,
      f"+{rep['tris_added']}")
check("split_long_edges: every vertex keeps an exact mirror (FIA Y)", bool((mv >= 0).all()), f"{int((mv < 0).sum())} without")
check("split_long_edges: no bent long edge left", bent0 > 0 and bent_long(md) == 0, f"{bent0} -> {bent_long(md)}")
ctx = Ctx(sph.copy(), 40)
rep = B.split_long_edges(ctx)
check("split_long_edges: never over its budget", 0 < rep["tris_added"] <= 40, rep["tris_added"])

# ------------------------------------------------------------------ 7. bake_scene on a synthetic scene (game frame)
S_MM = VS.S_DESIGN  # game metres per real mm, as in a build


class Shim:
    """export.mesh_object's frame: the MeshData is already in Blender coordinates here."""

    def to_blender(self, P):
        return np.asarray(P, dtype=np.float64)

    def dir_to_game(self, D):
        return VS.blender_to_game(D)


def scene_objects():
    export.reset_scene()
    mats = export.make_materials()
    col = export.collection(export.EXPORT_COLLECTION)
    root = export.empty("padok_car", col)
    root["padok_frame_fit"] = json.dumps({"s_per_mm": S_MM})
    slab = grid_box((-0.6, -1.5, 0.0), (0.6, 1.5, 0.03), 12, region=0)
    block = grid_box((-0.15, -0.3, 0.01), (0.15, 0.3, 0.3), 3, region=2)  # its foot is buried in the slab
    halo = sphere(0.12, 8, 6, centre=(0.0, 0.9, 0.35))  # long bent edges (AO_EDGE)
    body = MeshData.merge([slab, block])
    lod1 = MeshData.merge([grid_box((-0.6, -1.5, 0.0), (0.6, 1.5, 0.03), 4), grid_box((-0.15, -0.3, 0.01),
                                                                                        (0.15, 0.3, 0.3), 2, region=2)])
    tyres = {f"wheel_{w}_tyre": grid_box((sx - 0.1, -1.2, 0.0), (sx + 0.1, -0.8, 0.3), 1)
             for w, sx in (("fl", 1.0), ("fr", -1.0))}
    objs = {"padok_car": root}
    for name, md in [("body", body), ("halo", halo), ("body__lod1", lod1)] + list(tyres.items()):
        objs[name] = export.mesh_object(name, md, Shim(), mats[export.reg.NODE_MATERIAL[name]], col, parent=root,
                                        tags=False)
    bpy.context.view_layer.update()
    return objs


def rgba(obj):
    a = np.empty(len(obj.data.loops) * 4, np.float32)
    obj.data.color_attributes["padok"].data.foreach_get("color", a)
    return a.reshape(-1, 4)


objs = scene_objects()
scn = bpy.context.scene
before = {"engine": scn.render.engine, "world": scn.world, "hide": {o.name: o.hide_render for o in scn.objects},
          "active_col": objs["body"].data.color_attributes.active_color_name, "n_obj": len(bpy.data.objects),
          "n_mesh": len(bpy.data.meshes), "n_world": len(bpy.data.worlds)}
gba0 = {n: rgba(o)[:, 1:].copy() for n, o in objs.items() if o.type == "MESH"}
ao, buried, rep = B.bake_scene(objs, S_MM)
B.write_ao(objs, ao, buried, rep)
after = {"engine": scn.render.engine, "world": scn.world, "hide": {o.name: o.hide_render for o in scn.objects},
         "active_col": objs["body"].data.color_attributes.active_color_name, "n_obj": len(bpy.data.objects),
         "n_mesh": len(bpy.data.meshes), "n_world": len(bpy.data.worlds)}
check("bake: the scene is left as found (engine, world, visibility, active colour, no probe / world left)",
      before == after and B.PROBE_NAME not in bpy.data.objects
      and all(o.data.color_attributes.get(B.BAKE_ATTR) is None for o in objs.values() if o.type == "MESH"),
      f"{before} vs {after}")
check("bake: G / B / A untouched", all(np.array_equal(rgba(o)[:, 1:], gba0[n]) for n, o in objs.items() if o.type == "MESH"))
R = {n: rgba(o)[:, 0].astype(float) for n, o in objs.items() if o.type == "MESH"}
check("bake: R on the k/255 grid and in [0, 1]", all(np.abs(r * 255 - np.rint(r * 255)).max() < 1e-3 and r.min() >= 0
                                                   and r.max() <= 1 for r in R.values()))
check("bake: tyres never baked (R = 1)", all((R[n] == 1.0).all() for n in R if "tyre" in n))
sb = B.Surf.from_object("body", objs["body"])
top = np.abs(sb.V[sb.loop_v][:, 2] - 0.03) < 1e-6
dxy = np.max(np.abs(sb.V[sb.loop_v][:, :2]) - np.array([0.15, 0.3]), axis=1)
near, far = top & ~buried["body"][sb.loop_v] & (dxy > 0.0) & (dxy < 0.08), top & (dxy > 0.5)
check("bake: contact shade by the block, open slab bright", near.any() and far.any()
      and R["body"][near].mean() < R["body"][far].mean() - 0.15 and R["body"][far].mean() > 0.9,
      f"near {R['body'][near].mean():.3f} far {R['body'][far].mean():.3f}")
in_plan = np.all(np.abs(sb.V[:, :2]) <= np.array([0.15, 0.3]) + 1e-9, axis=1)
foot = (np.abs(sb.V[:, 2] - 0.01) < 1e-6) & in_plan  # the block's bottom face (a slab side has a row at z 0.01 too)
slab_top = np.abs(sb.V[:, 2] - 0.03) < 1e-6
under = np.all(np.abs(sb.V[:, :2]) < np.array([0.15, 0.3]) - 1e-6, axis=1)
outside = slab_top & (np.max(np.abs(sb.V[:, :2]) - np.array([0.15, 0.3]), axis=1) > 1e-3)
check("bake: buried = the block's foot (in the slab) and the slab top under the block, nothing else on the slab top",
      buried["body"][foot].all() and buried["body"][slab_top & under].all() and not buried["body"][outside].any(),
      f"foot {int(buried['body'][foot].sum())}/{int(foot.sum())} under {int(buried['body'][slab_top & under].sum())}/"
      f"{int((slab_top & under).sum())} outside {int(buried['body'][outside].sum())}/{int(outside.sum())}")
c, cm, _ = B.mirror_corner_pairs(sb, B.MIRROR_BLENDER, 1e-6, 2.0)
check("bake: exactly mirror-symmetric", len(c) == len(sb.loop_v) and np.array_equal(R["body"][c], R["body"][cm]))
check("bake: LOD1 transferred close to LOD0", abs(R["body__lod1"].mean() - R["body"].mean()) < 0.1
      and R["body__lod1"].mean() < 0.999, f"{R['body__lod1'].mean():.3f} vs {R['body'].mean():.3f}")
check("bake: buried masks stored as POINT attributes", all(objs[n].data.attributes.get(B.BURIED_ATTR) is not None
                                                          for n in ("body", "halo", "body__lod1")))
ao2, _, rep2 = B.bake_scene(objs, S_MM)
check("bake: a second run is byte-identical", rep2["ao_sha256"] == rep["ao_sha256"])
check("bake: no aero caps without a moving part", rep["per_node"]["body"]["aero_caps"]["corners"] == 0)


# ------------------------------------------------------------------ 7b. aero caps (car wave 5 review, 'flap seams')
def cap_scene():
    """A moving flap (part 3) between two fixed tips (part 0) that butt against its end faces at x = +-0.2 (one
    ring, like the generator's RW flap | fixed-tip split), 20 mm above a slab (its underside skin dark, its top
    bright: a per-vertex fill would print a dark lower edge); mirror-symmetric in Blender X."""
    export.reset_scene()
    mats = export.make_materials()
    col = export.collection(export.EXPORT_COLLECTION)
    root = export.empty("padok_car", col)
    root["padok_frame_fit"] = json.dumps({"s_per_mm": S_MM})
    # One quad per face: like the generator's ladder caps, the end faces have no vertex off their ring
    flap = grid_box((-0.2, 0.9, 0.05), (0.2, 1.1, 0.07), 1, region=3)
    flap.part[:] = 3
    tips = [grid_box((0.2, 0.9, 0.05), (0.26, 1.1, 0.07), 1, region=3), grid_box((-0.26, 0.9, 0.05), (-0.2, 1.1, 0.07), 1, region=3)]
    slab = grid_box((-0.6, -1.5, 0.0), (0.6, 1.5, 0.03), 6, region=0)
    body = MeshData.merge([slab, flap] + tips)
    objs_c = {"padok_car": root, "body": export.mesh_object("body", body, Shim(), mats[export.reg.NODE_MATERIAL["body"]],
                                                            col, parent=root, tags=False)}
    bpy.context.view_layer.update()
    return objs_c


objs_c = cap_scene()
s_c = B.Surf.from_object("body", objs_c["body"])
parts_c = B.corner_parts(objs_c["body"])
cap_c = B.aero_cap_corners(s_c, parts_c, 0.05 * S_MM, -0.99)
P_c = s_c.V[s_c.loop_v]
at_split = np.abs(np.abs(P_c[:, 0]) - 0.2) < 1e-6  # float32 vertices in Blender
end_face = at_split & (np.abs(np.abs(s_c.CN[:, 0]) - 1.0) < 1e-6)
check("aero caps: exactly the flap's two end faces and the tips' two faces against them",
      np.array_equal(cap_c, end_face) and int(cap_c.sum()) == 4 * 4,
      f"{int(cap_c.sum())} corners, {int(end_face.sum())} expected")
check("aero caps: both sides (moving and fixed)", set(parts_c[cap_c].tolist()) == {0, 3})
gba_c = rgba(objs_c["body"])[:, 1:].copy()
ao_c, bur_c, rep_c = B.bake_scene(objs_c, S_MM)
B.write_ao(objs_c, ao_c, bur_c, rep_c)
R_c = rgba(objs_c["body"])[:, 0].astype(float)
caps_rep = rep_c["per_node"]["body"]["aero_caps"]
tot = np.bincount(s_c.loop_v[~cap_c], weights=R_c[~cap_c], minlength=len(s_c.V))
cnt = np.bincount(s_c.loop_v[~cap_c], minlength=len(s_c.V))
skin_v = tot / np.maximum(cnt, 1)  # each vertex's skin AO (its non-cap corners)
cap_x = np.round(P_c[cap_c, 0], 4)  # the four end faces sit at x = -0.2 / +0.2, two per plane (flap and tip)
cap_s = np.sign(s_c.CN[cap_c, 0])
expect = np.empty(int(cap_c.sum()))
for xv in np.unique(cap_x):
    for sv in (-1.0, 1.0):
        m = (cap_x == xv) & (cap_s == sv)
        expect[m] = skin_v[np.unique(s_c.loop_v[cap_c][m])].mean()
check("aero caps: raw Cycles AO on the butting faces is near black (the defect the fill removes)",
      caps_rep["corners"] == int(cap_c.sum()) and caps_rep["raw"]["mean"] < 0.15, json.dumps(caps_rep["raw"]))
per_vertex = skin_v[s_c.loop_v[cap_c]]
check("aero caps: the ring's skin is uneven (dark underside, bright top), so the per-face value matters",
      per_vertex.max() - per_vertex.min() > 0.2, f"skin {per_vertex.min():.3f}..{per_vertex.max():.3f}")
check("aero caps: each cap face takes one AO, the mean skin AO round its ring (within one 1/255 step), none dark",
      np.abs(R_c[cap_c] - expect).max() <= 1.0 / 255 + 1e-9 and R_c[cap_c].min() > 0.3,
      f"max |d| {np.abs(R_c[cap_c] - expect).max():.4f}, min {R_c[cap_c].min():.3f}, filled {json.dumps(caps_rep['filled'])}")
c_c, cm_c, _ = B.mirror_corner_pairs(s_c, B.MIRROR_BLENDER, 1e-6, 2.0)
check("aero caps: still exactly mirror-symmetric, G / B / A untouched",
      len(c_c) == len(s_c.loop_v) and np.array_equal(R_c[c_c], R_c[cm_c]) and np.array_equal(rgba(objs_c["body"])[:, 1:], gba_c))


# ------------------------------------------------------------------ 7c. halo footprint (step 5, errata E42)
def footprint_scene():
    """A `halo_pillar` block (the game hides that node in the 'hidden' halo column) standing with its foot buried in a
    `body` slab, and a `body` post beside it whose foot is buried too (a body-only footprint: never the halo's).
    Mirror-symmetric in Blender X."""
    export.reset_scene()
    mats = export.make_materials()
    col = export.collection(export.EXPORT_COLLECTION)
    root = export.empty("padok_car", col)
    root["padok_frame_fit"] = json.dumps({"s_per_mm": S_MM})
    slab = grid_box((-0.6, -1.5, 0.0), (0.6, 1.5, 0.03), 12, region=0)
    post = grid_box((-0.15, 0.7, 0.01), (0.15, 1.3, 0.3), 3, region=0)
    column = grid_box((-0.15, -0.3, 0.01), (0.15, 0.3, 0.3), 3, region=1)
    objs_f = {"padok_car": root}
    for name, md in (("body", MeshData.merge([slab, post])), ("halo_pillar", column)):
        objs_f[name] = export.mesh_object(name, md, Shim(), mats[export.reg.NODE_MATERIAL[name]], col, parent=root,
                                          tags=False)
    bpy.context.view_layer.update()
    return objs_f


objs_f = footprint_scene()
ao_off, bur_f, rep_off = B.bake_scene(objs_f, S_MM, {"halo_footprint": False})
ao_on, _, rep_on = B.bake_scene(objs_f, S_MM)
s_f = B.Surf.from_object("body", objs_f["body"])
Pv = s_f.V
top_f = np.abs(Pv[:, 2] - 0.03) < 1e-6
under_column = top_f & np.all(np.abs(Pv[:, :2]) < np.array([0.15, 0.3]) - 1e-6, axis=1)
under_post = top_f & (np.abs(Pv[:, 0]) < 0.15 - 1e-6) & (Pv[:, 1] > 0.7 + 1e-6) & (Pv[:, 1] < 1.3 - 1e-6)
changed_v = np.zeros(len(Pv), bool)
changed_v[s_f.loop_v[ao_on["body"] != ao_off["body"]]] = True
fp = rep_on["per_node"]["body"]["halo_footprint"]
check("halo footprint: exactly the slab top under the halo_pillar block changes (not under the body post, not the "
      "post's own buried foot, nothing visible)", under_column.any() and under_post.any()
      and np.array_equal(changed_v, under_column) and fp["filled_vertices"] == int(under_column.sum())
      and fp["footprints"] == 1, f"changed {int(changed_v.sum())} under column {int(under_column.sum())} report {json.dumps(fp)}")
fc_f = under_column[s_f.loop_v]
vis_f = ~bur_f["body"]
tv_f = s_f.tri_verts
ring_f = np.unique(tv_f[under_column[tv_f].any(axis=1)])
ring_f = ring_f[~under_column[ring_f] & vis_f[ring_f]]
ring_mean = s_f.vertex_mean(ao_off["body"])[ring_f].mean()
check("halo footprint: without the stage the bared skin is the contact shade (the 'hidden' stain)",
      ao_off["body"][fc_f].mean() < ring_mean - 0.2 and ao_off["body"][fc_f].min() < ring_mean - 0.4,
      f"mean {ao_off['body'][fc_f].mean():.3f} min {ao_off['body'][fc_f].min():.3f} ring {ring_mean:.3f}")
check("halo footprint: each bared corner takes the mean AO of the visible ring round it (within one 1/255 step)",
      np.abs(ao_on["body"][fc_f] - ring_mean).max() <= 1.0 / 255 + 1e-6 and len(ring_f) > 0,
      f"values {np.unique(ao_on['body'][fc_f]).round(4).tolist()} ring {ring_mean:.4f} ({len(ring_f)} vertices)")
check("halo footprint: the column's own AO, the LOD-free nodes and the k/255 grid are as without the stage",
      np.array_equal(ao_on["halo_pillar"], ao_off["halo_pillar"])
      and np.abs(ao_on["body"] * 255 - np.rint(ao_on["body"] * 255)).max() < 1e-3)
c_f, cm_f, _ = B.mirror_corner_pairs(s_f, B.MIRROR_BLENDER, 1e-6, 2.0)
check("halo footprint: still exactly mirror-symmetric", np.array_equal(ao_on["body"][c_f], ao_on["body"][cm_f]))
ao_on2, _, rep_on2 = B.bake_scene(objs_f, S_MM)
check("halo footprint: deterministic (second run byte-identical)", rep_on2["ao_sha256"] == rep_on["ao_sha256"])
check("halo footprint: off when the scene has no halo_pillar (the first scene's body block is body)",
      "halo_footprint" not in rep["per_node"]["body"])

objs = scene_objects()  # section 8 rules on the first scene again (cap_scene replaced it)
ao, buried, rep = B.bake_scene(objs, S_MM)
B.write_ao(objs, ao, buried, rep)
scn = bpy.context.scene

# ------------------------------------------------------------------ 8. BUDGET.AO_* on that scene
scn["padok_frame"] = "game"
DESIGN = {"wheels": {}, "budgets": {"ao_max_edge_mm_lod0_bodywork": 80}}


def run_rules():
    ctx = V.Ctx(VS.Scene({"frame": "game", "scene": scn}), DESIGN, {}, {})
    VC._ao_rules(ctx, "Budgets", DESIGN["budgets"])
    return {r["id"]: r for r in ctx.results}


res = run_rules()
for rid, want in (("BUDGET.AO_BAKED", "PASS"), ("BUDGET.AO_SYMMETRY", "PASS"), ("BUDGET.AO_EDGE", "WARN"),
                  ("BUDGET.AO_LOD", "PASS")):
    check(f"rules on the baked scene: {rid} {want}", res[rid]["status"] == want,
          f"{res[rid]['status']} {res[rid]['value']} {res[rid]['detail'][:160]}")
check("rules: AO_LERP ran on the bake's long-edge probes", res["BUDGET.AO_LERP"]["status"] in ("PASS", "WARN"),
      res["BUDGET.AO_LERP"]["detail"][:160])
col = objs["body"].data.color_attributes["padok"]
arr = rgba(objs["body"])
arr[0, 0] = min(1.0, arr[0, 0] + 5.0 / 255.0) if arr[0, 0] < 0.5 else arr[0, 0] - 5.0 / 255.0
col.data.foreach_set("color", arr.ravel())
check("rules: a one-corner defect fails AO_SYMMETRY", run_rules()["BUDGET.AO_SYMMETRY"]["status"] == "FAIL")
t = objs["wheel_fl_tyre"].data.color_attributes["padok"]
arr = rgba(objs["wheel_fl_tyre"])
arr[:, 0] = 0.5
t.data.foreach_set("color", arr.ravel())
check("rules: AO on a never-baked node fails AO_BAKED", run_rules()["BUDGET.AO_BAKED"]["status"] == "FAIL")
st_off = B.mark_off(objs, "--ao off (test)")
res = run_rules()
check("rules: --ao off -> the bake rules SKIP, AO_EDGE still runs",
      all(res[r]["status"] == "SKIP" for r in ("BUDGET.AO_BAKED", "BUDGET.AO_SYMMETRY", "BUDGET.AO_LERP", "BUDGET.AO_LOD"))
      and res["BUDGET.AO_EDGE"]["status"] == "WARN", st_off["reason"])
state = json.loads(objs["padok_car"][B.ROOT_PROP])
check("mark_off leaves the reason on the root", state["status"] == "off")

print(f"\ntest_bake: {'FAILED ' + str(bad) if bad else 'all ok'}")
sys.stdout.flush()
if bad:
    sys.exit(1)
