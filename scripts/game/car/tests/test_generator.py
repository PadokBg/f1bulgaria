# SPDX-License-Identifier: GPL-3.0-or-later
"""Generator and validator-geometry regression checks (W0-C integration, W0-D fixes), run inside Blender:

    blender -b --factory-startup --python scripts/game/car/tests/test_generator.py -- <p26_design.json> <envelopes.json>

Validator geometry: source-polygon slicing (no triangulation kink), inset coverage samples, touching-loop groups.
Generator: rounded_chain edge allocation, rounded_slab (convex corners only), the strap tunnel (closed genus-1 shell,
clear rays), the FW flap split (tilted rings on the rotation planes, moving part ids only between them), the coaming
bead outside the opening, the fixed game scale, the exhaust bore / wall, the rear-body ramp top and its Z-plane
sections at the XC contour switch (C3.8.2 b). Exit code 1 on any failure; nothing is written.
"""
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
argv = sys.argv[sys.argv.index("--") + 1:]
DESIGN, ENV = argv[0], argv[1]
CAR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CAR)
sys.path.insert(0, os.path.join(CAR, "p26"))

import numpy as np  # noqa: E402
from mathutils import Vector, bvhtree  # noqa: E402

import validate_clauses as VCL  # noqa: E402
import validate_geom as G  # noqa: E402
import validate_regs as VR  # noqa: E402
from p26 import BuildContext, frame as F, spec as S  # noqa: E402
from p26.mesh import MeshData, rounded_slab  # noqa: E402
from p26.parts import cockpit, engine_cover_airbox, exhaust, front_wing, rear_body  # noqa: E402
from p26.section import rounded_chain  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


# ------------------------------------------------------------------ validator geometry
# A twisted quad strip between two X-stations: ring A is a square, ring B the same square rotated 12 deg. Cut half-way,
# the triangles add a vertex on every diagonal (a kink whose sign depends on the diagonal); the quads do not.
sq = np.array([(-100.0, -100.0), (100.0, -100.0), (100.0, 100.0), (-100.0, 100.0)])
a = math.radians(12.0)
rot = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
ringA = np.c_[np.zeros(4), sq]
ringB = np.c_[np.full(4, 100.0), sq @ rot.T]
V = np.vstack([ringA, ringB])
quads = [[k, (k + 1) % 4, 4 + (k + 1) % 4, 4 + k] for k in range(4)] + [[3, 2, 1, 0], [4, 5, 6, 7]]
tris = np.array([t for q in quads for t in ([q[0], q[1], q[2]], [q[0], q[2], q[3]])])
by_tri = [lp for lp in G.slice_mesh(V, tris, 0, 50.0) if lp["closed"]]
by_quad = [lp for lp in G.slice_polys(V, [np.array(q) for q in quads], 0, 50.0) if lp["closed"]]
check("slice_polys: a quad strip cut between stations gives one vertex per longitudinal edge",
      len(by_quad) == 1 and len(by_quad[0]["pts"]) == 4, f"{len(by_quad[0]['pts'])} pts (triangles: {len(by_tri[0]['pts'])})")
mid = 0.5 * (ringA[:, 1:] + ringB[:, 1:])
d = min(np.linalg.norm(by_quad[0]["pts"][:, None, :] - mid[None, :, :], axis=2).min(axis=1))
check("slice_polys: the section points are the bilinear midpoints", d < 1e-9)

# Coverage: geometry that ends 0.02 mm short of the RS edge (hub-fitted frame noise) covers it.
plate = np.array([[-1000.0, 0.0, 0.0], [-700.0, 0.0, 0.0], [-700.0, 674.98, 0.0], [-1000.0, 674.98, 0.0]])
frac, miss = G.coverage_of_region(plate, np.array([[0, 1, 2], [0, 2, 3]]), 2, np.array([[-1000.0, 0], [-700, 0], [-700, 675], [-1000, 675]]))
check("coverage: boundary samples are inset (0.25 mm)", frac == 1.0, f"{frac:.4f}, {len(miss)} missed")
frac2, _ = G.coverage_of_region(plate, np.array([[0, 1, 2], [0, 2, 3]]), 2, np.array([[-1000.0, 0], [-700, 0], [-700, 690], [-1000, 690]]))
check("coverage: a real 15 mm shortfall is still reported", frac2 < 1.0, f"{frac2:.4f}")
tri = np.array([[-400.0, 80.0], [-950.0, 80.0], [-975.0, 175.0], [-625.0, 350.0], [-475.0, 350.0], [-460.0, 225.0]])
samples = G._inset_samples(tri, 5.0, 0.25)
check("coverage: inset samples at acute corners stay inside the polygon", bool(G.points_in_polygons(samples, [tri]).all()))

# Touching loops (two shells meeting on a plane) are one section; an 8 mm slot keeps two.
L1 = np.array([[0.0, 0], [50, 0], [50, 10], [0, 10]])
L2 = np.array([[50.0, 0], [90, 0], [90, 10], [50, 10]])
L3 = np.array([[98.0, 0], [140, 0], [140, 10], [98, 10]])
groups = VR._touching_groups([L1, L2, L3], 0.5)
check("touching loops: 2 sections for [touching pair, 8 mm away]", len(groups) == 2, str([len(g) for g in groups]))

# ------------------------------------------------------------------ generator
# rounded_chain: an edge is shared by the arcs at its ends in proportion to what they need.
pts = [(0.0, 0.0), (100.0, 0.0), (100.0, 40.0), (0.0, 40.0)]
chain, feats = rounded_chain(pts, [0, 75.0, 10.0, 0], [0, 3, 3, 0])
arc1 = chain[feats[1][0]:feats[1][1] + 1]
t_needed = 75.0 + 10.0  # both 90 deg corners on a 40 mm edge
check("rounded_chain: R75 corner takes 75/85 of the 98 % budget", abs(arc1[-1][1] - 0.98 * 40 * 75 / t_needed) < 0.05)

sp = S.load(DESIGN, ENV)
ctx = BuildContext(sp, None, F.Frame(sp.d))

# Strap slot: closed genus-1 hoop, rays through the slot clear.
hoop = [m for n, m in engine_cover_airbox.build(ctx, 0) if m.src and m.src[0].endswith(":hoop")][0]
rep = hoop.edge_report()
eu = len(hoop.v) - rep["edges"] + hoop.n_faces
check("strap slot: the hoop shell is closed, consistently wound, positive volume",
      rep["closed"] and hoop.signed_volume() > 0, str(rep))
check("strap slot: Euler characteristic 0 (one through-hole)", eu == 0, f"V - E + F = {eu}")
T, _ = hoop.triangles()
bvh = bvhtree.BVHTree.FromPolygons([Vector(v) for v in hoop.v], [tuple(int(i) for i in t) for t in T], all_triangles=True)
so = sp.d["engine_cover"]["airbox"]["strap_opening"]
clear = sum(bvh.ray_cast(Vector((so["X"] + dx, -300.0, so["Z"] + dz)), Vector((0, 1.0, 0)), 600.0)[0] is None
            for dx in (-28, -8, 0, 8, 28) for dz in (-13, -4, 0, 4, 13))
check("strap slot: 25 rays across 56 x 26 of the 60 x 30 slot pass", clear == 25, f"{clear}/25")

# FW flap split: tilted rings on the rotation planes; only the portion between them moves.
out = front_wing.build(ctx, 0)
body = MeshData.merge([m for n, m in out])
A, B = (np.array(p) for p in ctx.anchors["fw_hinge_right_fia"])
ax = (B - A) / np.linalg.norm(B - A)
moving = np.isin(body.part, [2])
Tm, own = body.triangles()
mv_v = np.unique(Tm[moving[own]])
dA = (body.v[mv_v] - A) @ ax
dB = (body.v[mv_v] - B) @ ax
check("FW flap split: the moving flap lies between the planes through A and B (normal = axis)",
      dA.min() > -1e-6 and dB.max() < 1e-6, f"A-plane min {dA.min():.4f}, B-plane max {dB.max():.4f} mm")
fixed_el = np.array([s in ("front_wing:el2", "front_wing:el3") for s in body.src]) & (body.part == 0)
fv = np.unique(Tm[fixed_el[own]])
check("FW flap split: fixed el2/el3 portions reach the centreline and the RV half-span",
      abs(body.v[fv][:, 1].min() + 675.0) < 0.01 and abs(body.v[fv][:, 1].max() - 675.0) < 0.01)

# Coaming bead: its inner face never enters the opening (the entry-template keep-out). The opening is the tub's MESH
# edge: the loft's corner stations never pass side_half_Y (the analytic R150 corner overshoots to front_half + R = 205
# just ahead of X 1130, between two stations), so the plan limit is min(w_in, side_half_Y).
tub = cockpit.Tub(sp)
_ck = cockpit.build(ctx, 0)
bead = [m for n, m in _ck if n == "cockpit_bead"][0]
tub_mesh = [m for n, m in _ck if n == "body" and m.src and m.src[0] == "cockpit:tub"][0]
inside = [(x, y) for x, y, z in bead.v if tub.x0 + 1.0 < x < 1500 and abs(y) < min(tub.w_in(x), tub.side_half) - 0.5]
check("coaming bead: no bead vertex inside the opening plan", not inside, f"{len(inside)} inside")
if tub.bead_form:
    # W2 gate fix r1 (realism r1, major): the trim is seated on the chassis surface - its crest never under the surface
    # it covers, never over the cockpit top limit, closed, and it ends inside the side pads
    zs = cockpit.SurfaceZ(tub, tub_mesh)
    P_, N_ = cockpit.trim_path(tub, ctx.anchors["stations_fia"]["cockpit:tub"], int(tub.bead_form["path_points_half"]))
    low = []
    n_h = len(P_)
    n_ring = len(bead.v) // (2 * n_h - 1)
    for i in range(0, n_h, 3):  # the right-half rings follow the mirrored left half and the shared centre ring
        (x, y), (nx, ny) = P_[i], N_[i]
        ring = bead.v[(n_h - 1 + i) * n_ring:(n_h + i) * n_ring]
        crest = float(ring[:, 2].max())
        under = max(zs(x + a * nx, y + a * ny) for a in (0.0, 3.0, 6.0, 9.0))
        if crest < under - 0.05 and x < float(sp.d["cockpit"]["headrest"]["side_pads"]["X"][0]):  # visible part
            low.append((round(x), round(y), round(crest - under, 2)))
    rep_b = bead.edge_report()
    check("coaming trim (W2 r1): closed, crest >= the surface under it everywhere, <= 645 (REG.COCKPIT.RIM_Z), ends "
          "inside the side pads", rep_b["closed"] and not low and float(bead.v[:, 2].max()) <= 645.0
          and float(bead.v[:, 0].max()) <= float(sp.d["cockpit"]["headrest"]["side_pads"]["X"][0]) + 60.0,
          f"low {low[:4]}, z max {bead.v[:, 2].max():.1f}, X max {bead.v[:, 0].max():.0f}")

# ------------------------------------------------------------------ W0-D
# rounded_slab: convex outline corners are rounded, a concave corner stays one plain vertex at every level.
L_poly = np.array([(0.0, 0.0), (200.0, 0.0), (200.0, 60.0), (80.0, 60.0), (80.0, 160.0), (0.0, 160.0)])
slab = rounded_slab(lambda c: L_poly, (0.0, 10.0, 3), lambda a, b, c: np.stack([a, b, c], axis=1), 5.0, 12.0, 4)
rep = slab.edge_report()
at_concave = np.linalg.norm(slab.v[:, :2] - np.array([80.0, 60.0]), axis=1)
at_convex = np.linalg.norm(slab.v[:, :2] - np.array([200.0, 0.0]), axis=1)
check("rounded_slab: closed shell", rep["closed"] and slab.signed_volume() > 0, str(rep))
check("rounded_slab: the concave corner keeps a vertex on it (mid-thickness levels)", at_concave.min() < 1e-6, f"{at_concave.min():.3f} mm")
check("rounded_slab: convex corners are rounded (no vertex within 3 mm of the sharp corner)", at_convex.min() > 3.0,
      f"{at_convex.min():.2f} mm")

# slab_regions (REG.COMPONENT.SECTIONS): a U-shaped section is one region, cut by the slab into two; a thin diagonal
# sliver loop inside the slab stays one region; loops that touch within 0.5 mm join; nested loops fill.
U = np.array([(0.0, 0.0), (300.0, 0.0), (300.0, 300.0), (200.0, 300.0), (200.0, 100.0), (100.0, 100.0), (100.0, 300.0), (0.0, 300.0)])
check("slab_regions: a U is one region", VCL.slab_regions([U]) == 1)
Ut = U[:, ::-1]  # the U on its side: base X 0-100, arms along X at Y 0-100 and 200-300
check("slab_regions: the slab X 150-400 cuts the U through its arms: two regions",
      VCL.slab_regions([Ut], 150.0, 400.0) == 2, str(VCL.slab_regions([Ut], 150.0, 400.0)))
sliver = np.array([(0.0, 0.0), (400.0, 380.0), (401.5, 380.0), (1.5, 0.0)])
check("slab_regions: a 1.5 mm diagonal sliver inside the slab is one region", VCL.slab_regions([sliver]) == 1)
A_ = np.array([(0.0, 0.0), (100.0, 0.0), (100.0, 50.0), (0.0, 50.0)])
B_ = A_ + np.array([100.3, 0.0])
C_ = A_ + np.array([101.0, 0.0])
check("slab_regions: loops 0.3 mm apart join, 1 mm apart do not",
      VCL.slab_regions([A_, B_]) == 1 and VCL.slab_regions([A_, C_]) == 2)
hole = np.array([(20.0, 10.0), (20.0, 40.0), (80.0, 40.0), (80.0, 10.0)])
check("slab_regions: a hole does not add a region", VCL.slab_regions([A_, hole]) == 1)

# Frame: the game scale is FIXED at the design value (lead decision W0); only the centre comes from the geometry.
fr = F.Frame(sp.d)
info = fr.fit([np.array([[-1000.0, 0, 0], [3000.0, 0, 0]])])
check("frame: game scale fixed at the design value whatever the bbox length",
      abs(info["game_scale"] - sp.d["scale"]["game_scale"]) < 1e-9 and info["game_scale_source"].startswith("design"),
      f"{info['game_scale']} vs design {sp.d['scale']['game_scale']}; fitted {info['fitted_game_scale']}")

# Exhaust (C3.9.2 e): wall <= 3 mm, a constant bore over >= 370 mm (the lathe keeps inner_d over the whole bore).
ex_out = exhaust.build(ctx, 0)
anc = ctx.anchors["exhaust_fia"]
wall = 0.5 * (anc["outer_d"] - anc["inner_d"])
check("exhaust: wall <= 3 mm", wall <= 3.0 + 1e-9, f"{wall:.2f} mm")
check("exhaust: constant-diameter bore >= 370 mm", anc["bore_len"] >= 370.0, f"{anc['bore_len']} mm")
pipe = [m for n, m in ex_out if m.src and m.src[0] == "exhaust"][0]
ax = np.array(anc["dir"])
rel = pipe.v - np.array(anc["pos"])
radial = np.linalg.norm(rel - np.outer(rel @ ax, ax), axis=1)
inner = radial[(radial > 1.0) & (radial < 0.5 * (anc["inner_d"] + anc["outer_d"]) / 2.0)]
check("exhaust: bore vertices sit on the inner diameter (measured perpendicular to the pipe axis)",
      inner.size > 0 and abs(2 * inner.max() - anc["inner_d"]) < 0.05 and abs(2 * inner.min() - anc["inner_d"]) < 0.05,
      f"bore D {2 * inner.min():.2f}-{2 * inner.max():.2f} vs {anc['inner_d']}")

# Rear body (C3.8.2 b): beside the cockpit the ramp top rises monotonically to XC, and across the XC contour switch
# the loft's Z-plane sections stay one loop (the W0-D try had 3 in a 12 mm Z band: islands of the cockpit-zone tops).
ctx.cache.pop("tub", None)
cockpit.build(ctx, 0)
rb_out = rear_body.build(ctx, 0)
RB = ctx.cache["rear_body"]
tops = []
for x in np.arange(1150.0, 1832.5, 10.0):
    h, fe = RB.half_section(float(x), 3)
    tops.append(h[fe["shoulder"][0]:fe["inner"][1] + 1][:, 1].max())
drops = np.diff(tops)
check("rear body: cockpit-zone ramp top non-decreasing X 1150 -> 1832", drops.min() > -0.05, f"worst step {drops.min():.3f} mm")
check("rear body: ramp top at XC under RV-EC's Z 600 plane", tops[-1] <= 600.0, f"{tops[-1]:.1f}")
loftm = rb_out[0][1]
Tl, _ = loftm.triangles()
worst = (0, None)
for z in np.arange(560.0, 640.0, 0.5):
    loops = [lp["pts"][:, :2] for lp in G.slice_mesh(loftm.v, Tl, 2, float(z)) if lp["closed"] and len(lp["pts"]) > 2]
    # a section = an outer loop (not inside another loop); the cockpit well beside the tub is a hole loop inside one
    outer = sum(1 for i, L in enumerate(loops)
                if not any(G.points_in_polygons(L[:1], [M]).all() for j, M in enumerate(loops) if j != i))
    if outer > worst[0]:
        worst = (outer, float(z))
check("rear body: one Z-plane section per plane over Z 560-640 (no islands at the XC switch)", worst[0] <= 1,
      f"max {worst[0]} sections at Z {worst[1]}")

# W1 (G2) rear body: the XC blend, the crowned LOD0 sections and the RV-EC sidepod-top plane.
if RB.xb is not None:
    h0, f0 = RB.half_section(1832.0, 3)
    h1, f1 = RB.half_section(1838.0, 3)
    k1 = f0["split"][1]  # undercut, flank, shoulder band, crown ramp and the split crease band
    dev = float(np.abs(h0[f0["undercut"][0]:k1 + 1] - h1[f1["undercut"][0]:k1 + 1]).max())
    check("rear body: XC blend - outboard of the tub the first engine-cover ring continues the last cockpit ring",
          dev <= 3.0, f"max deviation {dev:.2f} mm (W0-D: a ~30 mm step in the ramp over 6 mm of X)")
    fold = [RB.half_section(float(x), 3)[1]["fold_deg"] for x in np.arange(1838.0, RB.xb[1] + 1.0, 10.0)]
    check("rear body: XC blend - the split-crease fold fades monotonically to 0 over the blend",
          all(b <= a + 1e-6 for a, b in zip(fold, fold[1:])) and fold[-1] < 0.5, f"{[round(v, 1) for v in fold]}")
shrunk, dropped = [], []
for x in np.arange(1150.0, 3350.1, 10.0):
    h, fe = RB.half_section(float(x), 3)
    if fe["crown_dropped"]:
        dropped.append(float(x))
    if any(v < 0.97 for v in fe["radius_scaled"].values()):
        shrunk.append((float(x), fe["radius_scaled"]))
check("rear body: crowned LOD0 sections keep every face's crown and every fillet within 3 % of its radius",
      not shrunk and not dropped, f"shrunk {shrunk[:3]} dropped {dropped[:3]}")
tp = sp.regs["engine_cover_RV"]["sidepod_top_plane_Z"]
y_split = sp.regs["engine_cover_RV"]["spine_Y_half_max"]
worst_top = (np.inf, None)
for x in np.arange(tp["X"][0], tp["X"][1] + 0.1, 10.0):
    h, _ = RB.half_section(float(x), 3)
    lim = float(np.interp(x, tp["X"], tp["Z"]))
    for a, b in zip(h[:-1], h[1:]):
        for t in np.linspace(0.0, 1.0, 21):
            q = a + (b - a) * t
            if abs(q[0]) > y_split and lim - q[1] < worst_top[0]:
                worst_top = (lim - q[1], (float(x), round(float(q[0]), 1), round(float(q[1]), 1)))
check("rear body: outboard of |Y| 400 every section point is under RV-EC's sidepod-top plane (C3.8.3 a)",
      worst_top[0] >= 0.0, f"min margin {worst_top[0]:.2f} mm at {worst_top[1]}")

# ------------------------------------------------------------------ W1 (G1 driver zone)
from p26.parts import halo as HALO, mirrors as MIRRORS, nose_chassis as NOSE  # noqa: E402

# Nose (LOD0, crowned): the spine apex stays on the analytic top line, the half-section never turns concave (C3.7.1 c:
# the crowns are fillets, not vertex nudges), the keyline edge sits at Y 20 over the keyline's X range, and every
# station has the same point count (the loft's feature indices).
NP = NOSE.NoseParams(sp)
counts, apex_err, concave, key_err = set(), 0.0, [], 0.0
for x in (-1240.0, -900.0, -600.0, -250.0, 0.0, 300.0, 500.0, 600.0, 700.0, 821.0, 955.0, 980.0):
    h, fe = NP.half_section(x, 3, 1, crowned=True)
    counts.add(len(h))
    apex_err = max(apex_err, abs(h[-1][1] - sp.top_z(x, rounded=False)))
    d = np.diff(h, axis=0)
    turn = np.degrees(np.arctan2(d[:-1, 0] * d[1:, 1] - d[:-1, 1] * d[1:, 0], (d[:-1] * d[1:]).sum(1)))
    if turn.min() < -0.05:  # the half chain runs bottom centre -> top centre counter-clockwise: convex = left turns
        concave.append((x, round(float(turn.min()), 2)))
    if NP.keyline_X[0] <= x <= NP.keyline_X[1]:
        # W1 gate fix: the keyline keeps its 20 mm half-width to keyline.taper.from_X, then narrows to a point
        key_err = max(key_err, abs(h[fe["keyline_edge"]][0] - NP.keyline_half_at(x)))
check("nose: crowned sections keep one point count", len(counts) == 1, f"{sorted(counts)}")
check("nose: spine apex on the top line (arc - margin)", apex_err < 0.01, f"{apex_err:.4f} mm")
check("nose: crowned half-sections never turn concave", not concave, f"{concave[:3]}")
kt = sp.d["nose_chassis"]["keyline"].get("taper") or {}
k0, k1 = (float(v) for v in NP.keyline_X)
check("nose: keyline edge on its half-width law over its X range (20, tapering to a point at its end)", key_err < 1e-6
      and abs(NP.keyline_half_at(k0) - 20.0) < 1e-9 and abs(NP.keyline_half_at(float(kt.get("from_X", k1))) - 20.0) < 1e-9
      and NP.keyline_half_at(k1) <= 20.0, f"{key_err:.2e}; half-width at {k1:.0f}: {NP.keyline_half_at(k1):.1f}")

# Tub junction: the tub's first section continues the nose's last one (chine, side crown, shoulder): the tub ring's
# points from the bottom corner up to its outer rim corner lie on the nose's X 980 section.
T = cockpit.Tub(sp)
nh, nfe = NP.half_section(T.x0, 3, 1, crowned=True)
th, tfe = T.half_section(T.x0, 3, crowned=True)
seg_a, seg_b = nh[:-1], nh[1:]


def dist_to_poly(p):
    ab = seg_b - seg_a
    t = np.clip(((p - seg_a) * ab).sum(1) / np.maximum((ab * ab).sum(1), 1e-12), 0.0, 1.0)
    return float(np.linalg.norm(seg_a + ab * t[:, None] - p, axis=1).min())


outer = th[tfe["bottom_corner"][0]:tfe["rim_outer"][1] + 1]
dev = max(dist_to_poly(p) for p in outer)
check("tub: its first section lies on the nose's last one (bottom corner .. shoulder)", dev < 0.3, f"max {dev:.3f} mm")

# Rim rise: tangent-continuous, smallest concave radius = the design's R80 (C3.7.3 c: >= 50)
xs = np.arange(1440.0, 1700.0, 0.5)
zr = np.array([T.rim_top(x) for x in xs])
z1, z2 = np.gradient(zr, xs), np.gradient(np.gradient(zr, xs), xs)
rc = (1 + z1 ** 2) ** 1.5 / np.maximum(z2, 1e-12)
check("tub: rim rise concave radius >= 0.97 x design (C3.7.3 c needs 50)",
      rc.min() >= 0.97 * sp.d["cockpit"]["form"]["rim"]["concave_r"], f"min R {rc.min():.1f}")
check("tub: rim still <= 645 up to X 1479.5 (C3.7.3 a)", max(T.rim_top(x) for x in np.arange(980.0, 1479.6, 0.5)) <= 645.0)

# Halo (D1): each leg ends on one flat face ON Z 695 (C12.4.3); the block below is chassis (cockpit:halo_mount).
hparts = dict((n, m) for n, m in HALO.build(ctx, 0) if n != "body")
hb = [m for n, m in HALO.build(ctx, 0) if n == "body"][0]
hoop = hparts["halo"]
tri, _own = hoop.triangles()
P3 = hoop.v[tri]
flat = (np.abs(P3[:, :, 2] - 695.0) < 1e-6).all(axis=1)
area = 0.5 * np.linalg.norm(np.cross(P3[:, 1] - P3[:, 0], P3[:, 2] - P3[:, 0]), axis=1)
yc = P3[:, :, 1].mean(axis=1)
check("halo: lowest point exactly Z 695", abs(hoop.v[:, 2].min() - 695.0) < 1e-6, f"{hoop.v[:, 2].min():.4f}")
check("halo: each leg ends on a flat Z 695 face (>= 500 mm2)",
      area[flat & (yc < 0)].sum() >= 500 and area[flat & (yc > 0)].sum() >= 500,
      f"{area[flat & (yc < 0)].sum():.0f} / {area[flat & (yc > 0)].sum():.0f} mm2")
blk = hb.keep_faces(np.array([sx == "cockpit:halo_mount" for sx in hb.src]))
bv = blk.v[np.unique([v for f in blk.faces for v in f])] if blk.n_faces else np.zeros((0, 3))
# W1 gate fix (realism r1, XC): the block is a faired boss standing on the lowered rear shoulder; its rear face runs
# down aft of XC, where the Mid Chassis must stay under Z 680 (C3.7.3 a), and its outboard face is flush with the tub side
aft = bv[:, 0] > sp.regs["planes_abs_X"]["XC"] + 1e-6 if len(bv) else np.zeros(0, bool)
check("halo: the rear-mount block is chassis, tops out at Z 695, under Z 680 aft of XC, |Y| <= 345",
      len(bv) > 0 and abs(bv[:, 2].max() - 695.0) < 1e-6 and (bv[aft, 2] <= 680.0 + 1e-6).all()
      and np.abs(bv[:, 1]).max() <= 345.0 + 1e-6, f"{bv.min(0).round(1).tolist()} .. {bv.max(0).round(1).tolist()}")
feet = []
for lod_ in (1, 2):
    hh = [m for n, m in HALO.build(ctx, lod_) if n == "halo"][0]
    feet.append((lod_, round(float(hh.v[:, 0].max()), 1), round(float(hh.v[:, 2].min()), 3)))
HALO.build(ctx, 0)  # the anchors are LOD0's
check("halo: LOD1 / LOD2 feet are cut on Z 695 along the same tangent and end ahead of XC",
      all(x <= 1826.0 and abs(z - 695.0) < 1e-6 for _, x, z in feet), f"{feet}")
# car wave 5 (E35): the LOD0 plinth boot left `body` for `halo_pillar`, so the halo-tagged chassis pieces are looked
# for in every non-hoop node the halo builder emits (body: the rear-mount blocks; halo_pillar: the pillar and the boot)
hc = MeshData.merge([m for n, m in HALO.build(ctx, 0) if n != "halo"])
halo_tagged = hc.keep_faces(np.array([sx.startswith("halo") for sx in hc.src]))
used = np.unique(np.array([v for f in halo_tagged.faces for v in f], dtype=np.int64))
check("halo: nothing tagged halo reaches aft of X 1600 below Z 695 (the old rear-mount block is gone)",
      len(used) > 0 and not ((halo_tagged.v[used][:, 0] > 1600.0) & (halo_tagged.v[used][:, 2] < 695.0 - 1e-6)).any())
hp = [(n, m.src[0]) for n, m in HALO.build(ctx, 0) if m.src]
ck0 = [(n, m.src[0]) for n, m in cockpit.build(ctx, 0) if m.src and m.src[0] == "camera:pos1"]
check("wave 5 (E35): LOD0 plinth boot and position-1 pod in halo_pillar, the rear-mount blocks in body",
      ("halo_pillar", "halo:plinth") in hp and ("body", "cockpit:halo_mount") in hp and ck0 == [("halo_pillar", "camera:pos1")]
      and not any(n == "body" and s == "halo:plinth" for n, s in hp), f"{hp} {ck0}")
# step 5 (errata E40): the LOD0 hoop and pillar carry region halo (8) and the satin flag exactly on the faces that look
# down (body-frame y < -0.3) or at the design eye within 60 deg from ahead of it (step 5 review: the rear hoop above
# and behind the head stays gloss); the plinth boot, the pod and the rear-mount blocks stay prow without a flag;
# LOD1 / LOD2 keep the halo in prow
from p26 import registry as REG  # noqa: E402
lac = {s: m for n, m in HALO.build(ctx, 0) + cockpit.build(ctx, 0) if m.src for s in [m.src[0]]
       if s in ("halo:hoop", "halo:pillar", "halo:plinth", "camera:pos1", "cockpit:halo_mount")}
eye_fia = np.asarray(sp.d["cockpit"]["helmet"]["eye"], dtype=np.float64)
lac_bad = []
behind_eye_gloss = 0  # hoop faces that look at the eye from behind it: gloss since the step 5 review
for s_, m_ in lac.items():
    n_, c_, _ = m_.unit_normals()
    by_ = ctx.frame.rake_dir(n_)[:, 2]
    te_ = eye_fia[None, :] - c_
    te_ /= np.linalg.norm(te_, axis=1)[:, None]
    looks_ = (n_ * te_).sum(axis=1) > HALO.LACQUER_SATIN_EYE_COS
    ahead_ = ctx.frame.rake(c_)[:, 0] < ctx.frame.rake(eye_fia[None, :])[0, 0]
    want_satin = (by_ < HALO.LACQUER_SATIN_DOWN_Y) | (looks_ & ahead_)
    if s_ == "halo:hoop":
        behind_eye_gloss = int((looks_ & ~ahead_ & ~want_satin).sum())
    if s_ in ("halo:hoop", "halo:pillar"):
        if not (m_.region == REG.REGION["halo"]).all() or not (m_.flag[want_satin] == REG.FLAG["satin"]).all()                 or not (m_.flag[~want_satin] == REG.FLAG["default"]).all() or not want_satin.any() or want_satin.all():
            lac_bad.append(f"{s_}: regions {sorted(set(m_.region.tolist()))} satin {int((m_.flag == 4).sum())} / want {int(want_satin.sum())}")
    elif not (m_.region == REG.REGION["prow"]).all() or (m_.flag != REG.FLAG["default"]).any():
        lac_bad.append(f"{s_}: regions {sorted(set(m_.region.tolist()))} flags {sorted(set(m_.flag.tolist()))}")
lod_halo = [m for lod_ in (1, 2) for n, m in HALO.build(ctx, lod_) if m.src and m.src[0] in ("halo:hoop", "halo:pillar")]
check("step 5 (E40): LOD0 hoop + pillar region halo, satin on the down / eye-facing (from ahead) faces only; boot, pod, "
      "mounts and LOD1 / LOD2 halo prow", len(lac) == 5 and not lac_bad and lod_halo and behind_eye_gloss > 0
      and all((m.region == REG.REGION["prow"]).all() and (m.flag == 0).all() for m in lod_halo),
      f"{sorted(lac)} {lac_bad} rear-hoop eye-facing gloss faces {behind_eye_gloss}")
HALO.build(ctx, 0)  # the anchors are LOD0's

# Mirrors (D3 / D4): the rear face is parallel to the glass (26 deg), the inner stay's lowest point is the RV floor
# Z 600 at the RV's rear face, and the whole stay stays inside RV-MIRROR-ISTAY.
md = sp.d["mirrors"]
H = MIRRORS.Housing(md)
face = H.p_ro - H.p_ri
ang = math.degrees(math.atan2(face[0], face[1]))
check("mirror: the housing's rear face is parallel to the glass", abs(ang - md["glass"]["inboard_normal_deg_to_X"]) < 1e-9,
      f"{ang:.4f} deg")
st = MIRRORS.inner_stay_blade(md["inner_stay"])
xc = sp.regs["planes_abs_X"]["XC"]
ay = np.abs(st.v[:, 1])
in1 = (st.v[:, 0] >= xc - 830) & (st.v[:, 0] <= xc - 730) & (ay >= 175) & (ay <= 500) & (st.v[:, 2] >= 600) & (st.v[:, 2] <= 665)
in2 = (st.v[:, 0] >= xc - 830) & (st.v[:, 0] <= xc - 730) & (ay >= 175) & (ay <= 260) & (st.v[:, 2] >= 570) & (st.v[:, 2] <= 600)
check("mirror: inner stay inside RV-MIRROR-ISTAY (C3.7.6 d)", bool((in1 | in2).all()), f"{int((~(in1 | in2)).sum())} outside")
low = st.v[np.argmin(st.v[:, 2])]
check("mirror: the stay's trailing edge sits on the RV floor at its rear face (D4)",
      abs(low[2] - 600.0) < 0.05 and low[0] > xc - 731.0, f"lowest {low.round(2).tolist()}")

# W1 integration (D4): the inlet cowl's top (the lip's top edge and the skin) ends on RV-SIDEPOD's ceiling, Z 600, under
# the stay's trailing edge (X 1085-1105, |Y| 450-495), and nowhere above it; the aperture keeps its 575 top.
from p26.parts import inlet_cowl as COWL  # noqa: E402
cw = [m for n, m in COWL.build(ctx, 0) if n == "body"][0]
ztop = float(sp.regs["sidepod_inlet_RV"]["Z"][1])
top_v = cw.v[cw.v[:, 2] >= ztop - 1e-6]
ty = np.abs(top_v[:, 1])
# the top edge between two ring samples is straight, so the flat Z 600 top spans the |Y| range of its vertices
check("inlet cowl: top on Z 600 over |Y| 450-495 (under the mirror stay), nothing above the RV ceiling (D4)",
      cw.v[:, 2].max() <= ztop + 1e-6 and len(top_v) > 0 and ty.min() <= 450.0 and ty.max() >= 495.0
      and top_v[:, 0].min() <= 1085.0 and top_v[:, 0].max() >= 1100.0,
      f"max Z {cw.v[:, 2].max():.3f}; Z 600 vertices |Y| {ty.min() if len(ty) else None}-{ty.max() if len(ty) else None}, "
      f"X {top_v[:, 0].min() if len(ty) else None}-{top_v[:, 0].max() if len(ty) else None}")

# ------------------------------------------------------------------ W1 gate fix (realism panel r1)
# Blocker: the rear-body loft starts behind the inlet's radiator face, so the duct's first surface is the radiator; the
# cowl's radiator stays ahead of it and the cowl ends inside RV-SIDEPOD (X <= 1300, Z >= 125).
fm = sp.d["sidepods"]["inlet"].get("form")
if fm:
    x_s = float(fm["body_start_X"])
    check("inlet: the rear-body loft starts at form.body_start_X (behind the radiator face)",
          abs(float(RB.stations[0]) - x_s) < 1e-9, f"first station {float(RB.stations[0]):.1f} vs {x_s}")
    ca = ctx.anchors.get("inlet_cowl") or {}
    check("inlet: the radiator face lies ahead of the body's start everywhere",
          bool(ca) and ca["radiator_X"][1] <= x_s - 1.0, f"radiator X {ca.get('radiator_X')} vs body {x_s}")
    rv = sp.regs["sidepod_inlet_RV"]
    check("inlet: the cowl stays in RV-SIDEPOD (X <= 1300, Z 125-600)",
          cw.v[:, 0].max() <= rv["X"][1] + 1e-6 and cw.v[:, 2].min() >= rv["Z"][0] - 1e-6,
          f"X max {cw.v[:, 0].max():.1f}, Z min {cw.v[:, 2].min():.1f}")

# Major, XC: the tub's rear corners meet the engine cover within 20 mm at |Y| 250-330 (they stood 20-103 mm proud)
if (sp.d["cockpit"].get("form") or {}).get("rear_shoulder"):
    T_ = ctx.cache["tub"]
    ht, ft = T_.half_section(T_.x1, 3, crowned=True)
    top_t = ht[ft["rim_outer"][0]:ft["rim_inner"][1] + 1]
    ot = np.argsort(top_t[:, 0])
    steps = []
    for yy in (250.0, 300.0, 330.0):
        zt_ = float(np.interp(yy, top_t[ot, 0], top_t[ot, 1]))
        ze_ = RB.top_z(1838.0, yy)
        steps.append(round(zt_ - ze_, 1))
    check("XC: the tub's rear corners stand <= 20 mm over the engine cover at |Y| 250 / 300 / 330", max(steps) <= 20.0,
          f"tub - engine cover {steps} mm")

# Major, louvres: every gill slot and lip lies on the ramp's flat run (clear of the shoulder band, the ramp-inner band and
# the split crease, which ends with the XC blend) and inside RV-BW-APERTURE
lv = sp.d["sidepods"]["louvres"]
if lv.get("style") == "gill_panel":
    lvm = rb_out[1][1]
    P = lvm.v[lvm.v[:, 1] > 0.0]
    worst_run = np.inf
    for q in P[::3]:
        h, fe = RB.half_section(float(q[0]), 3)
        y_lo, y_hi = float(h[fe["inner"][0]][0]), float(h[fe["shoulder"][1]][0])
        worst_run = min(worst_run, float(q[1]) - y_lo, y_hi - float(q[1]))
    blend_end = RB.xb[1] if RB.xb is not None else 0.0
    check("louvres: the gill panel sits on the ramp's flat run, aft of the XC blend / split crease",
          worst_run >= 2.0 and P[:, 0].min() >= blend_end, f"min margin to the bands {worst_run:.1f} mm, X min {P[:, 0].min():.1f}")

# Major, airbox: the engine cover's top stays under the kite (so the whole inlet shows) until behind the filter face,
# and the bezel ends on it
ab = sp.d["engine_cover"]["airbox"]
kite_bot = float(ab["inlet_kite_YZ"]["bottom"][1])
x_filter = float(ab["inlet_plane_X"]) + float(ab.get("duct_depth", 120.0))
deck = max(RB.top_z(float(x), float(y)) for x in np.arange(1840.0, x_filter + 0.1, 10.0) for y in (0.0, 50.0, 100.0))
check("airbox: the engine-cover top stays under the kite's bottom up to the filter face", deck < kite_bot,
      f"max deck Z {deck:.1f} vs kite bottom {kite_bot}")

# ------------------------------------------------------------------ livery template v3 (D5-REVISED)
# The Padok livery C: red upper canvas / navy lower band split on the Острие line (nose + tub chine, rear-body shoulder
# crease), the split-crease band as its own region (red in C), navy lips, a navy fin with an endplate-slot TE band, RW endplates
# red outside / navy inside, calm wheels. Every red | navy boundary is ONE ring vertex index of the lofted section.
from p26 import registry as REG  # noqa: E402
from p26.parts import fin as FIN, inlet_cowl as COWL, rear_wing as RWING  # noqa: E402

RID = REG.REGION
C_ = REG.PALETTES["C"]
check("livery: C is the default palette", REG.DEFAULT_PALETTE == "C")
check("livery C (gate fix r3): red canvas and red flaps, lifted navy lower band + lips, the split-crease band red, no "
      "white number fields",
      C_["slots"]["crown"] == "#E10600" and C_["slots"]["prow"] == "#203F8F" and C_["slots"]["accent_line"] == "#E10600"
      and C_["slots"]["lip"] == C_["slots"]["prow"] and C_["slots"]["blade"] == C_["slots"]["crown"]
      and not C_.get("number_field"), str(C_["slots"]))
check("livery C: calm wheels (dark cover, no cover ring, no red compound band, dark rim: no light ring)",
      C_["tyre"]["cover_ring"] == C_["tyre"]["cover"] and C_["tyre"]["compound"] != "#E10600"
      and max(int(C_["tyre"]["rim"][i:i + 2], 16) for i in (1, 3, 5)) < 0x50, str(C_["tyre"]))
check("livery: flag 4 is the satin finish", REG.FLAG.get("satin") == 4 and "matte" not in REG.FLAG)


def boundary_vertices(md, faces_mask, a, b):
    """Vertex ids on the edges shared by a region-a face and a region-b face."""
    edges = {}
    for fi, f in enumerate(md.faces):
        if not faces_mask[fi]:
            continue
        for i in range(len(f)):
            e = tuple(sorted((int(f[i]), int(f[(i + 1) % len(f)]))))
            edges.setdefault(e, []).append(fi)
    out = set()
    for e, fs_ in edges.items():
        if len(fs_) == 2 and {int(md.region[fs_[0]]), int(md.region[fs_[1]])} == {a, b}:
            out.update(e)
    return out


ctx.cache.pop("tub", None)
ctx.cache.pop("rear_body", None)
nose_m = [m for n, m in NOSE.build(ctx, 0) if m.src and m.src[0] == NOSE.NAME][0]
_, cen_n, _ = nose_m.unit_normals()
top_face = cen_n[:, 2] > 600.0
tip = np.abs(cen_n[:, 0] - float(nose_m.v[:, 0].min())) < 1e-6  # the chisel face (start cap)
_h_tip, _f_tip = NOSE.NoseParams(sp).half_section(NOSE.X_TIP, 3, 1, NOSE.TIP_R, crowned=True)
z_ch_tip = float(_h_tip[(_f_tip["chine"][0] + _f_tip["chine"][1]) // 2][1])
_tip_lower = bool((sp.d["nose_chassis"].get("form") or {}).get("tip_face_lower_band"))
check("livery nose: the deck is the upper canvas, the underside the lower band; the tip's chisel face is ONE ground - "
      "all lower band with form.tip_face_lower_band (W2 gate fix r2: the maker name sits on one colour), else red above "
      "the tip ring's chine and the lower band below it (W2 r1: no red plate between navy flanks)",
      (bool((nose_m.region[tip] == RID["prow"]).all()) and bool(tip.any()) if _tip_lower else
       bool((nose_m.region[tip & (cen_n[:, 2] > z_ch_tip)] == RID["crown"]).all())
       and bool((nose_m.region[tip & (cen_n[:, 2] < z_ch_tip)] == RID["prow"]).all())
       and bool((tip & (cen_n[:, 2] < z_ch_tip)).any()) and bool((tip & (cen_n[:, 2] > z_ch_tip)).any()))
      and bool((nose_m.region[top_face & (cen_n[:, 0] > 500) & (cen_n[:, 0] < 975) & (np.abs(cen_n[:, 1]) < 60)] == RID["crown"]).all())
      and int(nose_m.region[np.argmin(cen_n[:, 2] + 1e-3 * np.abs(cen_n[:, 1]))]) == RID["prow"],
      f"chine at the tip Z {z_ch_tip:.1f}")
check("livery nose: no accent strip on the nose (the keyline strip carries the deck region)",
      not bool((nose_m.region == RID["accent_line"]).any()))
check("livery nose: the satin deck (flag 4) is red", bool((nose_m.region[nose_m.flag == REG.FLAG["satin"]] == RID["crown"]).all()))
# the red | navy boundary on the nose is one Z level per station: every boundary vertex is the chine's middle vertex
NP_ = ctx.cache["nose"]
bv = boundary_vertices(nose_m, np.ones(nose_m.n_faces, bool), RID["crown"], RID["prow"])
V_n = nose_m.v[list(bv)]
dev = []
for q in V_n[::5]:
    h, fe = NP_.half_section(float(q[0]), 3, 1, crowned=True) if float(q[0]) > -1240.0 else (None, None)
    if h is None:
        continue
    cm = h[(fe["chine"][0] + fe["chine"][1]) // 2]
    dev.append(min(abs(abs(float(q[1])) - cm[0]) + abs(float(q[2]) - cm[1]), 99.0))
check("livery nose: the red | navy boundary runs on the chine's middle vertex (an edge loop)",
      len(dev) > 5 and max(dev) < 0.5, f"{len(dev)} samples, max {max(dev) if dev else -1:.3f} mm")

ctx.cache.pop("tub", None)
cockpit.build(ctx, 0)
rb2 = rear_body.build(ctx, 0)
RB2 = ctx.cache["rear_body"]
rbm = rb2[0][1]
_, cen_r, _ = rbm.unit_normals()
mid_flank = (cen_r[:, 0] > 1600) & (cen_r[:, 0] < 2200) & (cen_r[:, 2] > 350) & (cen_r[:, 2] < 400) & (np.abs(cen_r[:, 1]) > 500)
top_ramp = (cen_r[:, 0] > 1600) & (cen_r[:, 0] < 2200) & (cen_r[:, 2] > 560)
check("livery rear body: the flank under the shoulder crease is the lower band, the tops / engine cover the canvas",
      bool((rbm.region[mid_flank] == RID["prow"]).all()) and mid_flank.any()
      and float((rbm.region[top_ramp] == RID["crown"]).mean()) > 0.9,
      f"flank {np.unique(rbm.region[mid_flank]).tolist()}, top crown share {float((rbm.region[top_ramp] == RID['crown']).mean()):.3f}")
kl = rbm.region == RID["accent_line"]
check("livery rear body: the accent_line region only on the split crease, ahead of the arrowhead's tip",
      kl.any() and float(cen_r[kl, 0].max()) < 1700.0 and float(cen_r[kl, 2].min()) > 540.0,
      f"{int(kl.sum())} faces, X {cen_r[kl, 0].min():.0f}-{cen_r[kl, 0].max():.0f}" if kl.any() else "none")
ctx.cache["rear_body"] = RB2
cowl = COWL.build(ctx, 0)[0][1]
check("livery cowl: the inlet lips are the lip slot (navy in C), never red",
      bool((cowl.region == RID["lip"]).any()) and REG.PALETTES["C"]["slots"]["lip"] != "#E10600")
if (sp.d["sidepods"]["inlet"].get("form") or {}).get("lip_band_rings"):
    # W2 gate fix r1 (realism r1, major 'inlet_cowl'): no canvas red within ~30 mm of the lip ring (the red notch on
    # the navy frame's top-outboard corner): the red | navy split lands on the skin behind the lip
    _, cen_c, _ = cowl.unit_normals()
    lipv = np.unique([v for f, r_ in zip(cowl.faces, cowl.region) if r_ == RID["lip"] for v in f])
    L_ = cowl.v[lipv]
    crown_c = cen_c[cowl.region == RID["crown"]]
    near = [c for c in crown_c if np.min(np.linalg.norm(L_ - c, axis=1)) < 30.0]
    check("livery cowl (W2 r1): no canvas-red face within 30 mm of the lip", not near, f"{len(near)} faces")

fin_m = FIN.build(ctx, 0)[0][1]
_, cen_f, _ = fin_m.unit_normals()
d_fin = sp.d["fin"]
x_band = float(d_fin["trailing_edge"]["from"][0]) - float(d_fin["te_band_w"])
band = fin_m.region == RID["endplate"]
check("livery fin (gate fix r3): engine-cover canvas (crown) with the TE band from the station ring X = TE top - 50 "
      "(an edge loop)",
      bool((fin_m.region[~band] == RID["crown"]).all()) and bool((cen_f[band, 0] >= x_band).all())
      and bool((cen_f[~band, 0] < x_band).all()), f"band from X {x_band}")

rw_out = RWING.build(ctx, 0)
ep_faces = [m for n, m in rw_out if m.src is not None and any(":endplate" in str(t) for t in m.src)]
epm = MeshData.merge(ep_faces) if ep_faces else None
if epm is not None:
    nrm_e, cen_e, _ = epm.unit_normals()
    right = cen_e[:, 1] > 300.0
    flat = (np.abs(nrm_e[:, 1]) > 0.95) & (np.abs(nrm_e[:, 0]) < 0.1)  # the flat faces, not the rounds' last segments
    outer = right & flat & (nrm_e[:, 1] > 0)
    inner = right & flat & (nrm_e[:, 1] < 0)
    is_ep = np.array([":endplate" in str(t) for t in epm.src])
    check("livery RW: endplate outer faces are the endplate slot (red in C), inner faces the lower band",
          bool((epm.region[outer & is_ep] == RID["endplate"]).all()) and bool((epm.region[inner & is_ep] == RID["prow"]).all()),
          f"outer {np.unique(epm.region[outer & is_ep]).tolist()} inner {np.unique(epm.region[inner & is_ep]).tolist()}")
    # W2 gate fix r1 (realism r1, minor): the full-round LE / TE are one slot (the outer red) - the two-tone split lies on
    # the inner face's tangent line, not along the rounds' apex (a red / navy double piping seen from behind)
    rounds = right & is_ep & (np.abs(nrm_e[:, 0]) > 0.5)  # the LE / TE rounds face forward / rearward
    check("livery RW (W2 r1): the endplates' full-round leading / trailing edges are wholly the endplate slot",
          rounds.any() and bool((epm.region[rounds] == RID["endplate"]).all()),
          f"{np.unique(epm.region[rounds]).tolist()}")

# ------------------------------------------------------------------ blended footplate (originality r1)
fwd = sp.d["front_wing"]
if fwd["outer_footplate"].get("blend"):
    fw_meshes = front_wing.build(ctx, 0)
    allm = MeshData.merge([m for n, m in fw_meshes])
    srcs = np.array([str(t) for t in allm.src])
    ofp_m = allm.keep_faces(np.char.endswith(srcs.astype(str), ":outer_footplate"))
    P = ofp_m.v[np.unique([i for f in ofp_m.faces for i in f])]
    P = P[P[:, 1] > 0.0]
    near = P[(P[:, 1] < 760.0) & (P[:, 0] > -900.0) & (P[:, 0] < -500.0)]
    z_in_top = float(fwd["inner_footplate"]["Z"][1])
    check("footplate blend: the outer plate leaves the inner one level (its top at the inner plate's top near Y 750)",
          len(near) > 0 and abs(float(near[:, 2].max()) - z_in_top) < 0.6, f"top {near[:, 2].max():.2f} vs {z_in_top}")
    butt = bool(fwd["outer_footplate"]["blend"].get("butt_joint"))
    # W2 gate fix r3 (butt joint): the square inboard end sits 0.3 mm inside the inner plate (validator TOL 0.5)
    y_floor = 750.0 - (0.3 if butt else 0.0) - 1e-6
    check("footplate blend: the outer plate stays in RV-FWEP-OFP (Y >= 750, butt joint >= 749.7; Z 75-170)",
          float(P[:, 1].min()) >= y_floor and float(P[:, 2].min()) >= 75.0 and float(P[:, 2].max()) <= 170.0,
          f"Y min {P[:, 1].min():.2f}, Z {P[:, 2].min():.1f}-{P[:, 2].max():.1f}")
    front_line = -1250.0 + 0.375 * (P[:, 1] - 100.0)
    check("footplate blend: the plan front edge stays behind RS-FW-SECTION", bool((P[:, 0] >= front_line - 1e-6).all()),
          f"worst {float((P[:, 0] - front_line).min()):.2f} mm")
    seam = allm.keep_faces(np.char.endswith(srcs.astype(str), ":footplate_seam"))
    fil = allm.keep_faces(np.char.endswith(srcs.astype(str), ":endplate_fillet"))
    if butt:
        # realism r3 (major 'footplate joint'): no filler sleeve; the two plates' sections coincide at the joint - the
        # outer plate's inboard ring (its vertices at Y <= 750) lies on the inner plate's Y 750 section
        ifp_m = allm.keep_faces(np.char.endswith(srcs.astype(str), ":inner_footplate"))
        Q = ifp_m.v[np.unique([i for f in ifp_m.faces for i in f])]
        Q = Q[Q[:, 1] > 0.0]
        qi = Q[np.abs(Q[:, 1] - 750.0) < 0.01]
        po = P[P[:, 1] < 750.0 + 1e-6]
        span = lambda A: (round(float(A[:, 0].min()), 2), round(float(A[:, 0].max()), 2), round(float(A[:, 2].min()), 2),
                          round(float(A[:, 2].max()), 2)) if len(A) else None  # noqa: E731
        check("footplate butt joint: no seam filler, both plates end square at Y 750 with the same section (X / Z span "
              "within 0.2 mm)", seam.n_faces == 0 and fil.edge_report()["closed"] and fil.n_faces > 0 and len(qi) > 0
              and len(po) > 0 and all(abs(a - b) <= 0.2 for a, b in zip(span(qi), span(po))), f"{span(qi)} vs {span(po)}")
    else:
        check("footplate blend: the seam piece and the endplate-foot fillets are closed shells",
              seam.edge_report()["closed"] and fil.edge_report()["closed"] and seam.n_faces > 0 and fil.n_faces > 0)

# ------------------------------------------------------------------ gate fix r2 (realism r2 / brand-ads r2)
# Roll hoop: the tapered section keeps the pos-3 camera band wide, narrows to a round crown, stays convex; the kite duct
# ends ahead of the strap tunnel; the bezel and the fillet's face ring stay under Z 935 (C12.4.2 c)
se = ab["hoop"]["section"]
if se.get("type") == "tapered":
    zc_h = float(se["centre_Z"])
    out_f = engine_cover_airbox._hoop_outline(se["rings"]["front"], zc_h, se)
    Rh = out_f[out_f[:, 0] >= 0.0]
    oh = np.argsort(Rh[:, 1])

    def hw_at(z):
        return float(np.interp(z, Rh[oh, 1], Rh[oh, 0]))
    check("hoop r2: >= 150 half-width over the pos-3 camera band (Z 850-890)", min(hw_at(z) for z in (850, 870, 890)) >= 150.0,
          f"{[round(hw_at(z)) for z in (850, 870, 890)]}")
    check("hoop r2: the crown narrows (half-width 60-85 at Z 950, < 50 at Z 960)", 60.0 <= hw_at(950) <= 85.0 and hw_at(960) < 50.0,
          f"950: {hw_at(950):.1f}, 960: {hw_at(960):.1f}")
    e1 = np.roll(out_f, -1, axis=0) - out_f
    e0 = out_f - np.roll(out_f, 1, axis=0)
    turn = e0[:, 0] * e1[:, 1] - e0[:, 1] * e1[:, 0]
    check("hoop r2: the outline is convex (no inflection)", bool((turn >= -1e-6).all()), f"min cross {turn.min():.2e}")
    taper_ok = True
    k_mid, k_rear = engine_cover_airbox._taper_k(se)
    for u in np.linspace(0.0, 1.0, 11):
        ring_u = {k: se["rings"]["mid"][k] + (se["rings"]["rear"][k] - se["rings"]["mid"][k]) * u * u
                  for k in ("half_w", "top", "bottom")}
        ring_u["k"] = k_mid + (k_rear - k_mid) * u * u
        tp = se["taper"]
        r_top = ring_u["half_w"] ** 2 * float(tp["p"]) * (1.0 - ring_u["k"]) ** 2 / (2.0 * (ring_u["top"] - zc_h))
        taper_ok &= r_top >= 20.0
    check("hoop r2: every rear-taper ring keeps a crown radius >= 20 (C12.4.2 c)", taper_ok)
    kt = ab["inlet_kite_YZ"]
    half_top = math.atan2(kt["side"][0], kt["top"][1] - kt["side"][1])
    bez_top = kt["top"][1] + ab["bezel_w"] / math.sin(half_top) - kt["vertex_r"] * (1 / math.sin(half_top) - 1)
    check("hoop r2: bezel top and fillet face ring under Z 935", bez_top < 935.0
          and zc_h + (se["rings"]["front"]["top"] - zc_h) - float(ab["hoop"]["fillet_face_pull"]) < 935.0,
          f"bezel {bez_top:.1f}")
    so_ = ab["strap_opening"]
    x_end = float(ab["inlet_plane_X"]) - (float(so_["Z"]) - so_["h"] / 2.0 - kt["side"][1]) * math.tan(
        math.radians(ab["inlet_face_lean_fwd_deg"])) + float(ab["duct_depth"])
    check("hoop r2: the kite duct ends ahead of the strap tunnel at its floor height", x_end < float(so_["X"]) - so_["w"] / 2.0,
          f"duct end X {x_end:.1f} vs tunnel {so_['X'] - so_['w'] / 2}")
    Hv = [m for n, m in engine_cover_airbox.build(ctx, 0) if m.src and m.src[0].endswith(":hoop")][0].v
    check("hoop r2: the built crown reaches Z 970 and no vertex rises above it", abs(float(Hv[:, 2].max()) - 970.0) < 0.5,
          f"max Z {Hv[:, 2].max():.2f}")

# ------------------------------------------------------------------ gate fix r3 (realism / brand-ads / originality / phone r3)
# Roll hoop / engine cover junction: no waist (the hoop's lower half is a vertical wall), no neck (the union's half-width
# at Z 850 / 900 never increases going aft from the mid ring to the taper's end), the crown top descends convexly into
# the spine; W2: on LOD0 the rear-body loft carries the taper with an R >= 50 junction fillet (no separate strip) and
# the hoop shell ends on a handover ring at X_start; the fin starts inside the crown.
ctx.cache.pop("tub", None)
ctx.cache.pop("rear_body", None)
cockpit.build(ctx, 0)
rb_m3 = MeshData.merge([m for n, m in rear_body.build(ctx, 0) if m.src and m.src[0] == rear_body.NAME])
ec_parts3 = engine_cover_airbox.build(ctx, 0)
hoop3 = [m for n, m in ec_parts3 if m.src and m.src[0].endswith(":hoop")][0]
fil3 = [m for n, m in ec_parts3 if m.src and m.src[0].endswith(":fillet")]
tp3 = sp.d["engine_cover"]["airbox"]["hoop"]["rear_taper"]
mg3 = tp3.get("lod0_merge")


def _half_w(md, x, z):
    segs = engine_cover_airbox._slice_x(md, x)
    if not len(segs):
        return -1.0
    best = -1.0
    for (y0, z0), (y1, z1) in segs:
        if (z0 - z) * (z1 - z) <= 0.0 and z0 != z1:
            best = max(best, abs(y0 + (y1 - y0) * (z - z0) / (z1 - z0)))
    return best


def _top(md, x):
    segs = engine_cover_airbox._slice_x(md, x)
    near = segs[(np.abs(segs[:, :, 0]) < 6.0).any(1)] if len(segs) else segs
    return float(near[:, :, 1].max()) if len(near) else -1.0


xs3 = np.linspace(2000.0, float(tp3["X_end"]) - 10.0, 14)
env = {z: [max(_half_w(hoop3, x, z), _half_w(rb_m3, x, z)) for x in xs3] for z in (850.0, 900.0)}
worst_rise = max(max(b - a for a, b in zip(v[:-1], v[1:])) for v in env.values())
check("hoop r3: no neck - the hoop + cover half-width at Z 850 / 900 never grows going aft (X 2000 -> X_end)",
      worst_rise <= 1.0, f"worst rise {worst_rise:.2f} mm; Z850 {[round(v) for v in env[850.0]]}")
wall = [_half_w(hoop3, 1960.0, z) for z in (730.0, 760.0, 790.0, 822.0, 850.0)]
check("hoop r3: no waist - at X 1960 the wall is vertical from Z 730 up to the pos-3 band (within 1 mm)",
      max(wall) - min(wall) <= 1.0, f"{[round(v, 1) for v in wall]}")
tops = [max(_top(hoop3, x), _top(rb_m3, x)) for x in np.linspace(2000.0, float(tp3["X_end"]) - 30.0, 9)]
sl = np.diff(tops)
step3 = (float(tp3["X_end"]) - 30.0 - 2000.0) / 8.0
check("hoop r3: the crown top descends into the spine (monotone; any concave wobble flatter than R1000, C12.4.2 c)",
      bool((sl <= 0.2).all()) and bool((np.diff(sl) <= step3 * step3 / 1000.0).all()),
      f"tops {[round(t, 1) for t in tops]}")
if mg3:
    RB3 = ctx.cache["rear_body"]
    zone3 = [float(x) for x in RB3.stations if float(mg3["X_start"]) <= x < float(tp3["X_end"]) - 60.0]
    fr3 = [RB3.half_section(x, 3)[1].get("hoop") for x in zone3]
    check("hoop W2: the rear-body loft carries the hoop taper - every merge-zone station (bar the last 60 mm) has the "
          "hoop / cover junction as a fillet of radius >= 50 (C3.8.2 e), no separate fillet strip",
          len(zone3) >= 4 and all(f is not None and f["R"] >= 50.0 for f in fr3) and not fil3,
          f"{[(round(x), None if f is None else (f['R'], f['deflection_deg'])) for x, f in zip(zone3, fr3)]}")
    hx3 = float(hoop3.v[:, 0].max())
    check("hoop W2: the hoop shell ends at the handover station (its buried cap within 40 mm aft of X_start)",
          float(mg3["X_start"]) <= hx3 <= float(mg3["X_start"]) + 40.0, f"shell max X {hx3:.1f}")
    dsec = []
    for x in (float(mg3["X_start"]) + 30.0, 2150.0):
        h3, _f3 = RB3.half_section(x, 3)
        y850 = max(abs(a[0] + (b[0] - a[0]) * (850.0 - a[1]) / (b[1] - a[1])) for a, b in zip(h3[:-1], h3[1:])
                   if (a[1] - 850.0) * (b[1] - 850.0) <= 0.0 and a[1] != b[1])
        dsec.append(round(y850, 1))
    check("hoop W2: the loft's hoop walls stand at the hoop's half-width behind the handover (Z 850: >= 140 mm)",
          dsec[0] >= 140.0, f"half-width at Z 850 (X_start + 30, X 2150): {dsec}")
else:
    check("hoop r3: the junction fillet is built (both flanks, closed shells)",
          len(fil3) == 1 and fil3[0].edge_report()["closed"] and fil3[0].v[:, 1].min() < -100 and fil3[0].v[:, 1].max() > 100,
          str(fil3[0].edge_report()) if fil3 else "missing")
from p26.parts import fin as FIN3  # noqa: E402
fin3 = FIN3.build(ctx, 0)[0][1]
check("fin r3: the fin starts inside the hoop's crown (X < 2150, its front top under the crown)",
      fin3.v[:, 0].min() < 2100.0 and max(_top(hoop3, float(fin3.v[:, 0].min()) + 2.0),
                                          _top(rb_m3, float(fin3.v[:, 0].min()) + 2.0)) > float(
          fin3.v[fin3.v[:, 0] < fin3.v[:, 0].min() + 1.0, 2].max()), f"fin front X {fin3.v[:, 0].min():.0f}")

# W2 (P-polish) surface fairness beside the hoop: the ramp's inner corner and the (inactive) split point move smoothly
# along X (no station-to-station jumps: they twisted the ramp's quads - dents in the sidepod-top highlight)
RBf = ctx.cache["rear_body"]
if sp.d["sidepods"]["split_crease"].get("inactive_on_plan_line"):
    xs_f = np.arange(1840.0, 2160.0, 10.0)
    inner_y, split_y = [], []
    for x in xs_f:
        h_f, f_f = RBf.half_section(float(x), 3)
        inner_y.append(float(h_f[f_f["inner"][1], 0]))
        split_y.append(float(h_f[f_f["split_mid"], 0]))
    jump = max(float(np.abs(np.diff(inner_y)).max()), float(np.abs(np.diff(split_y)).max()))
    check("fairness W2: the ramp's inner corner and split point move <= 15 mm per 10 mm of X over X 1840-2150", jump <= 15.0,
          f"max step {jump:.1f} mm")

# W2 (P-polish) rear brake-duct winglets: a closed cascade - each winglet ends inside the inboard fence (no free tip)
wbr = sp.d["wheel_bodywork"]["rear"]["fence"]
if wbr.get("inner_fence"):
    fi_ = wbr["inner_fence"]
    ok_w = all(float(w["Y"][0]) >= float(fi_["Y"]) - float(fi_["thick"]) / 2.0 - 1e-6
               and float(w["Y"][0]) <= float(fi_["Y"]) + float(fi_["thick"]) / 2.0
               and float(fi_["Z"][0]) < float(w["Z"]) < float(fi_["Z"][1]) for w in wbr["winglets"])
    check("winglets W2: every rear winglet's inboard end is buried in the inboard fence (a cascade, no free tip)", ok_w,
          f"{[(w['Y'], w['Z']) for w in wbr['winglets']]} vs fence Y {fi_['Y']} Z {fi_['Z']}")

# Position-3 cameras (W2: housings, r3: blisters): crown region with a dark lens, the inner face inside C8.16's 120-170
p3m = [m for n, m in ec_parts3 if m.src and m.src[0] == "camera:pos3"][0]
check("pods r3/W2: body-colour housings (crown) with a dark (tcam) lens; inner face |Y| 120-170, front X >= 1830",
      set(np.unique(p3m.region).tolist()) == {REG.REGION["crown"], REG.REGION["tcam"]}
      and 120.0 <= float(np.abs(p3m.v[:, 1]).min()) <= 170.0 and float(p3m.v[:, 0].min()) >= 1830.0,
      f"regions {sorted(set(np.unique(p3m.region).tolist()))}, inner |Y| {np.abs(p3m.v[:, 1]).min():.1f}")

# Inlet: the duct's inboard wall runs in front of the tub (no livery wall inside the mouth)
cw3 = COWL.build(ctx, 0)[0][1]
duct3 = cw3.keep_faces((cw3.region == REG.REGION["carbon"]) & (cw3.flag == REG.FLAG["satin"]))
T3 = ctx.cache["tub"]
x_rad3 = float(ctx.anchors["inlet_cowl"]["radiator_X"][1])
used3 = np.unique(np.array([v for f in duct3.faces for v in f]))
dvv = duct3.v[used3]
dv = dvv[(dvv[:, 1] > 0.0) & (dvv[:, 0] > 1000.0) & (dvv[:, 0] <= x_rad3 + 0.5)]  # the duct faces' own vertices
def _tub_chine_w(x):
    hs_, _ = T3.half_section(min(float(x), T3.x1), 3, crowned=True)
    band_ = hs_[(hs_[:, 1] >= 320.0) & (hs_[:, 1] <= 605.0)]
    return float(band_[:, 0].max())


gap = min(float(p[1]) - _tub_chine_w(p[0]) for p in dv)
check("inlet r3: the dark duct's inboard wall stays outside the tub wall (>= 1 mm) back to the radiator", gap >= 1.0,
      f"min clearance {gap:.2f} mm")

# Halo rear mount: the boss flares into a boot below its z_top; its outboard face stays flush with the tub side
from p26.parts import halo as HALO3  # noqa: E402
hb = [m for n, m in HALO3.build(ctx, 0) if m.src and "halo_mount" in str(m.src[0])]
if hb:
    hbm = MeshData.merge(hb)
    bs = sp.d["halo"]["rear_mount_block"]
    w_top = float(np.ptp(hbm.v[hbm.v[:, 2] > float(bs["boss"]["boot"]["z_top"]) + 2.0, 0]))
    w_bot = float(np.ptp(hbm.v[hbm.v[:, 2] < float(bs["boss"]["boot"]["z_top"]) - float(bs["boss"]["boot"]["r"]) - 1.0, 0]))
    check("halo r3: the rear-mount boss flares into a boot (wider in X below the boot's top)", w_bot > w_top + 20.0,
          f"X extent {w_top:.0f} -> {w_bot:.0f} mm")

# Position-2 cameras: thin blades (<= 22 mm thick), inside RV-CAMERA-2, a lens pod on the camera (left) side only
from p26.parts import floor as FLOOR, nose_chassis as NOSE, rear_wing as RW2, wheels as WHEELS  # noqa: E402
pd = sp.d["nose_chassis"]["form"]["pos2_pod"]
if pd.get("type") == "blade":
    pods = NOSE.camera_pods(NOSE.NoseParams(sp), 0)
    Vp = pods.v
    rv2 = sp.regs["cameras"]["pos2_RV"]
    inside = ((Vp[:, 0] >= rv2["X"][0]) & (Vp[:, 0] <= rv2["X"][1]) & (np.abs(Vp[:, 1]) >= rv2["Y"][0] - 40.0)
              & (np.abs(Vp[:, 1]) <= rv2["Y"][1]) & (Vp[:, 2] >= rv2["Z"][0]) & (Vp[:, 2] <= rv2["Z"][1]))
    check("pos2 r2: every pod vertex inside RV-CAMERA-2 (|Y| from 45: the root is buried in the nose)", bool(inside.all()),
          f"{int((~inside).sum())} outside")
    right = Vp[Vp[:, 1] > 150.0]
    check("pos2 r2: the blade is thin (Z extent <= 22 mm away from the root)", float(np.ptp(right[:, 2])) <= 22.0 + 6.0,
          f"Z extent {np.ptp(right[:, 2]):.1f} (incl. {pd['dihedral_deg']} deg dihedral)")
    left_n = int((Vp[:, 1] < -150.0).sum())
    right_n = int((Vp[:, 1] > 150.0).sum())
    check("pos2 r2: camera (left) vs housing (right) - the lens pod only on the left", left_n > right_n, f"{left_n} vs {right_n}")
    rep_p = pods.edge_report()
    check("pos2 r2: the pods are closed, outward shells", rep_p["closed"], str(rep_p))

# Floor boards: the joggle / curl keep the faces inside the plan band and >= 15 deg in-wash on the displaced surface
Lf = FLOOR.FloorLaw(sp)
bm = Lf.board_main
if bm.form:
    band = sp.regs["floor"]["floor_board_RV_plan"]["plan_XY"]
    from p26 import floor_geom as FG2  # noqa: E402
    worst = 0.0
    for z in np.linspace(90.0, 345.0, 18):
        xs = np.linspace(bm.X[0], bm.X[1], 240)
        nx, ny = bm.normal(xs)
        for s_ in (-0.5, 0.5):
            o = s_ * bm.t + bm.disp(xs, np.full(len(xs), z))
            Q = np.c_[xs + o * nx, bm.y(xs) + o * ny]
            worst = max(worst, float(FG2.poly_excess(band, Q).max()))
    check("boards r2: the displaced main board stays inside the RV-FLOOR-BOARD band", worst <= 0.5, f"{worst:.2f} mm")
    xs = np.linspace(826.0, bm.X[1], 400)
    worst_a = 90.0
    for z in np.linspace(90.0, 345.0, 18):
        y_ = bm.y(xs) + bm.disp(xs, np.full(len(xs), z)) * bm.normal(xs)[1]
        ang_ = np.degrees(np.arctan(-np.gradient(y_, xs)))
        worst_a = min(worst_a, float(ang_.min()))
    check("boards r2: in-wash >= 15 deg aft of XF 825 on the displaced surface (every Z)", worst_a >= 15.0, f"{worst_a:.2f} deg")
    bpl = FLOOR.board_plate(Lf, bm, sp.d["floor"]["boards"]["main"], sp.d["floor"]["boards"], 0)
    rep_b = bpl.edge_report()
    check("boards r2: the main board is one closed shell", rep_b["closed"], str(rep_b))
    lb_ = float((bm.form or {}).get("le_bulge", 0.0))
    if lb_ > 0.0:
        check("boards W2: the main board's leading edge bows forward (min X <= front X - 0.6 bulge), inside RV X >= 650",
              650.0 <= float(bpl.v[:, 0].min()) <= bm.X[0] - 0.6 * lb_, f"min X {bpl.v[:, 0].min():.1f}")

# RW pylons: constant-thickness plates whose side quads are planar
rw_py = [m for n, m in RW2.build(ctx, 0) if m.src is not None and any(":pylons" in str(t) for t in m.src)]
if rw_py and sp.d["rear_wing"]["pylons"].get("wedge") is not None:
    pm_ = MeshData.merge(rw_py)
    pm_ = pm_.keep_faces(np.array([":pylons" in str(t) for t in pm_.src]))
    worst_np = 0.0
    for f in pm_.faces:
        if len(f) == 4:
            Pq = pm_.v[list(f)]
            nq = np.cross(Pq[1] - Pq[0], Pq[3] - Pq[0])
            ln_ = np.linalg.norm(nq)
            if ln_ > 1e-6 and Pq[:, 2].max() < 700.0:  # the buried top ring follows el1's mean line
                worst_np = max(worst_np, abs(float(np.dot(Pq[2] - Pq[0], nq / ln_))))
    check("pylons r2: every side quad below the buried top is planar (< 0.05 mm)", worst_np < 0.05, f"{worst_np:.4f} mm")

# Wheel nut: a hexagon (corners on the D100 circle), same triangle count
wf = sp.d["wheels"]["front"]
if wf.get("nut_shape") in ("hex", "turned_hex"):
    wm_ = WHEELS.build(ctx, 0)[0][1]
    hub_ = np.array(wf["hub"], float)
    d_ = wm_.v - hub_
    out_ = d_[d_[:, 1] > wf["rim_overall_w"] / 2.0 - wf["cover_recess"] - 25.0]
    rr = np.hypot(out_[:, 0], out_[:, 2])
    ax_ = np.round(out_[:, 1], 3)
    ratios = []
    hmin_ = float((wf.get("nut_turned") or {}).get("hex_min_r", 0.0))
    for a_ in np.unique(ax_):
        r_ = rr[(ax_ == a_) & (rr > max(1.0, hmin_ - 0.5))]  # r3: the round axle end / cone rings share an axial level
        if len(r_) >= 12 and hmin_ - 0.5 <= r_.max() <= wf["nut_d"] / 2.0 + 0.5:  # a hex nut ring (not axle / cone / cover)
            ratios.append(float(r_.min() / r_.max()))
    check("nut r2/r3: every hex ring of the (turned) nut is a hexagon (flats at 0.866 of the corners)",
          len(ratios) >= 2 and all(abs(q - math.cos(math.pi / 6)) < 0.01 for q in ratios), f"{[round(q, 3) for q in ratios]}")
    # W2 (lead decision W4): the nut is recessed - nothing of the wheel's hub side stands past the rim-lip plane
    hub_side = d_[np.hypot(d_[:, 0], d_[:, 2]) < wf["rim_lip_outer_d"] / 2.0 - 1.0]
    check("nut W4: the hub nut is recessed (every hub-side vertex inboard of the rim-lip plane)",
          float(hub_side[:, 1].max()) <= wf["rim_overall_w"] / 2.0 + 1e-6,
          f"max {hub_side[:, 1].max():.1f} vs lip plane {wf['rim_overall_w'] / 2.0:.1f}")

# Brand marks for livery C (brand-ads r2): no mark ink equals its ground
marks = sp.d["livery"]["padok_marks"]
inks = " ".join(m.get("ink", "") for m in marks)
check("marks r2: the wordmark is white on the navy band, no graphite / bone ink left for C",
      "graphite" not in inks and "bone" not in inks and "white" in marks[0]["ink"] and "navy" in marks[0].get("ground", ""))
check("marks r3: no hinge roundel / concentric ring mark (a Target-bullseye lookalike on the red cover)",
      not any("roundel" in m["what"] or "centre" in m.get("ink", "") for m in marks)
      and "hinge_dots" not in sp.d["livery"]["marks_atlas"]["islands"])
check("marks r3: no mark claims the chase view (readability_note, chase brand_check)",
      "roundel" not in sp.d["livery"]["readability_note"] and "roundel" not in sp.d["acceptance"]["chase"]["brand_check"])

# ------------------------------------------------------------------ W3 polish (realism majors before the LOD freeze)
# Deck: the anti-glare satin is the survival cell's whole upper canvas (nose aft of X 0 + tub), so its edges are the
# red | navy split, the coaming trim and XC - never a line along the shoulder or across the deck at X 980.
if sp.d["nose_chassis"]["anti_glare_matte"].get("extent") == "survival_cell_canvas":
    ctx.cache.pop("tub", None)
    nose_w3 = [m for n, m in NOSE.build(ctx, 0) if m.src and m.src[0] == NOSE.NAME][0]
    _, cen_w3, _ = nose_w3.unit_normals()
    x0_m = float(sp.d["nose_chassis"]["anti_glare_matte"]["X"][0])
    sat_n = nose_w3.flag == REG.FLAG["satin"]
    canvas_aft = (nose_w3.region == RID["crown"]) & (cen_w3[:, 0] > x0_m + 1.0) & (cen_w3[:, 0] < float(nose_w3.v[:, 0].max()) - 1.0)
    check("w3 deck: every nose canvas face aft of X 0 is satin, no satin on the lower band or ahead of X 0",
          bool(sat_n[canvas_aft].all()) and not bool((sat_n & (nose_w3.region != RID["crown"])).any())
          and not bool((sat_n & (cen_w3[:, 0] < x0_m - 1.0)).any()),
          f"canvas aft {int(sat_n[canvas_aft].sum())}/{int(canvas_aft.sum())}")
    ck_w3 = cockpit.build(ctx, 0)
    tub_w3 = [m for n, m in ck_w3 if n == "body" and m.src and m.src[0] == "cockpit:tub"][0]
    sat_t = tub_w3.flag == REG.FLAG["satin"]
    check("w3 deck: the tub's canvas is satin exactly (chine -> the rim's inner edge, X 980 -> XC)",
          bool(sat_t.any()) and bool(np.array_equal(sat_t, tub_w3.region == RID["crown"])),
          f"satin {int(sat_t.sum())}, crown {int((tub_w3.region == RID['crown']).sum())}")

# Coaming: the trim's outer feather stays >= feather_min_proud_mm - 0.05 over the tub on BOTH halves, at the rings and
# between them (the left half is not the mirror of the right one: fan-split quads)
T_w3 = cockpit.Tub(sp)
if T_w3.bead_form and T_w3.bead_form.get("feather_min_proud_mm"):
    ctx.cache.pop("tub", None)
    ck_w3 = cockpit.build(ctx, 0)
    tub_w3 = [m for n, m in ck_w3 if n == "body" and m.src and m.src[0] == "cockpit:tub"][0]
    bead_w3 = [m for n, m in ck_w3 if n == "cockpit_bead"][0]
    zs_w3 = cockpit.SurfaceZ(T_w3, tub_w3)
    n_h = int(T_w3.bead_form["path_points_half"])
    n_ring = len(bead_w3.v) // (2 * n_h - 1)
    rings_w3 = bead_w3.v.reshape(2 * n_h - 1, n_ring, 3)
    k_out = n_ring - 3  # [inner bottom] + the top stations (the outer feather last) + 2 bottom points
    need = float(T_w3.bead_form["feather_min_proud_mm"]) - 0.05
    worst_f = 99.0
    for i in range(len(rings_w3) - 1):
        a_, b_ = rings_w3[i][k_out], rings_w3[i + 1][k_out]
        if max(a_[0], b_[0]) > float(sp.d["cockpit"]["headrest"]["side_pads"]["X"][0]):
            continue  # inside the side pads: hidden
        for t_ in np.linspace(0.0, 1.0, 9):
            q = a_ + (b_ - a_) * t_
            worst_f = min(worst_f, float(q[2] - zs_w3(q[0], q[1])))
    check("w3 coaming: the trim's outer feather clears the tub by the design margin on both halves, between rings too",
          worst_f >= need, f"min proud {worst_f:.3f} mm (need {need:.2f})")
    steps_w3 = np.linalg.norm(np.diff(rings_w3[n_h - 1:, 0, :2], axis=0), axis=1)
    check("w3 coaming: curvature-weighted ring spacing (the R150 corner denser than the straight side run)",
          float(steps_w3[:n_h // 2].min()) < 0.7 * float(steps_w3[-5:].mean()),
          f"corner step {steps_w3[:n_h // 2].min():.1f} vs side {steps_w3[-5:].mean():.1f} mm")

# Inlet: per-edge lip thickness; the skin's last segment turns towards the rear body's slope (no 30 deg crease)
fm_w3 = sp.d["sidepods"]["inlet"]["form"]
if fm_w3.get("end_slope_dx"):
    Ap_w3 = COWL.Aperture(sp)
    te_w3 = sp.d["sidepods"]["inlet"]["lip"]["thick_edges"]
    check("w3 inlet: lip thickness per edge (bottom, outboard, top to Z 600, inboard)",
          Ap_w3.lip_edges == [float(te_w3["bottom"]), float(te_w3["outboard"]), Ap_w3.lip_top, float(te_w3["inboard"])],
          str(Ap_w3.lip_edges))
    ctx.cache.pop("tub", None)
    ctx.cache.pop("rear_body", None)
    cw_w3 = COWL.build(ctx, 0)[0][1]
    an_w3 = ctx.anchors["inlet_cowl"]
    K_w3 = int(an_w3["rays"])
    n_duct_w3 = 1 + int(fm_w3["lod0"]["duct_mid_rings"])
    n_rings_w3 = n_duct_w3 + int(an_w3["lip_rings"]) + int(an_w3["skin_rings"]) + 1
    R_w3 = cw_w3.v[:n_rings_w3 * K_w3].reshape(n_rings_w3, K_w3, 3)  # the right half's rings (the mirror follows)
    sk_a, sk_b = R_w3[-3], R_w3[-2]  # the last two skin rings (the sunk ring is last)
    Ap_c = Ap_w3.centre
    turned = []
    for j in range(K_w3):
        ra = float(np.linalg.norm(sk_a[j, 1:] - Ap_c))
        rb_ = float(np.linalg.norm(sk_b[j, 1:] - Ap_c))
        s_skin = (rb_ - ra) / max(float(sk_b[j, 0] - sk_a[j, 0]), 1e-6)
        turned.append(s_skin)
    s_end_max = math.tan(math.radians(float(an_w3["end_slope_deg"][1])))
    check("w3 inlet: the skin's last segment turns outward with the body's flank (max radial slope >= 50 % of the "
          "body's; the fillet gives ~60 %)", max(turned) >= 0.5 * s_end_max - 1e-6,
          f"skin {max(turned):.3f} vs body {s_end_max:.3f}, halvings {an_w3['end_slope_halvings']}")

# Mirror rear stay: its end cap lies under the sidepod top (no square end face standing out of the body)
rs_w3 = sp.d["mirrors"]["rear_stay"]
if rs_w3.get("to_w3_polish"):
    stay_w3 = [m for m in MIRRORS.stays(sp.d["mirrors"], 0) if m.src and m.src[0] == "mirrors:rear_stay"][0]
    ctx.cache.pop("tub", None)
    cockpit.build(ctx, 0)
    rbm_w3 = rear_body.build(ctx, 0)[0][1]
    T_r, _ = rbm_w3.triangles()
    bvh_r = bvhtree.BVHTree.FromPolygons([Vector(v) for v in rbm_w3.v], [tuple(int(i) for i in t) for t in T_r],
                                         all_triangles=True)
    end_x = float(stay_w3.v[:, 0].max())
    cap = stay_w3.v[stay_w3.v[:, 0] > end_x - 6.0]
    above = []
    for p in cap:
        hit = bvh_r.ray_cast(Vector((float(p[0]), float(p[1]), 900.0)), Vector((0.0, 0.0, -1.0)), 1000.0)
        if hit[0] is not None and float(p[2]) > float(hit[0].z):
            above.append(round(float(p[2]) - float(hit[0].z), 1))
    check("w3 mirror: the rear stay's end cap is buried in the sidepod top (no square end face in view)",
          not above and end_x <= float(sp.regs["planes_abs_X"]["XC"]) - 450.0,
          f"{len(above)} cap vertices above the surface (max {max(above) if above else 0}), end X {end_x:.1f}")

# W3 pack (realism check after the W3 polish, majors): (a) the dived rear stay cut through the inlet cowl's
# top-outboard lip (34 triangle pairs) - with rear_stay.via it keeps >= 2 mm off the cowl until it lands in the body;
# (b) the necked duct broke through the cowl skin at its rear end - no duct face (carbon + satin) is the first hit of a
# downward ray over the cowl or of a lateral ray from outboard that cannot enter the mouth
if rs_w3.get("via"):
    ctx.cache.pop("tub", None)
    ctx.cache.pop("rear_body", None)
    cockpit.build(ctx, 0)
    rbm_p = rear_body.build(ctx, 0)[0][1]
    cw_p = COWL.build(ctx, 0)[0][1]
    stay_p = [m for m in MIRRORS.stays(sp.d["mirrors"], 0) if m.src and m.src[0] == "mirrors:rear_stay"][0]

    def _bvh(m):
        T_, _o = m.triangles()
        return bvhtree.BVHTree.FromPolygons([Vector(v) for v in m.v], [tuple(int(i) for i in t) for t in T_],
                                            all_triangles=True), T_

    b_s, t_s = _bvh(stay_p)
    b_c, _t_c = _bvh(cw_p)
    b_r, _t_r = _bvh(rbm_p)
    pairs_p = b_s.overlap(b_c)
    wts = np.array([[a_, b_, 1.0 - a_ - b_] for a_ in np.linspace(0, 1, 6) for b_ in np.linspace(0, 1, 6)
                    if a_ + b_ <= 1.0001])
    pts_p = np.einsum("kj,tjd->tkd", wts, stay_p.v[t_s]).reshape(-1, 3)
    clear_p = 99.0
    for q in pts_p:
        hb = b_r.ray_cast(Vector((float(q[0]), float(q[1]), 1500.0)), Vector((0.0, 0.0, -1.0)), 3000.0)
        if hb[0] is not None and float(q[2]) < float(hb[0].z):
            continue  # the foot, inside the sidepod
        loc_, nrm_, _i, dist_ = b_c.find_nearest(Vector(q))
        if loc_ is not None:
            clear_p = min(clear_p, dist_ if (Vector(q) - loc_).dot(nrm_) >= 0.0 else -dist_)
    check("w3 pack mirror: the rear stay never cuts the inlet cowl and clears it by >= 2 mm until it enters the sidepod",
          not pairs_p and clear_p >= 2.0, f"{len(pairs_p)} stay x cowl triangle pairs, min clearance {clear_p:.2f} mm")
    T_cw, o_cw = cw_p.triangles()
    T_rb, _ = rbm_p.triangles()
    duct_t = np.concatenate([(cw_p.region[o_cw] == RID["carbon"]) & (cw_p.flag[o_cw] == REG.FLAG["satin"]),
                             np.zeros(len(T_rb), dtype=bool)])
    V_p = np.vstack([cw_p.v, rbm_p.v])
    b_all = bvhtree.BVHTree.FromPolygons([Vector(v) for v in V_p],
                                         [tuple(int(i) for i in t) for t in np.vstack([T_cw, T_rb + len(cw_p.v)])],
                                         all_triangles=True)
    ind = sp.d["sidepods"]["inlet"]
    yi_p, zb_p, zt_p = float(ind["inner_edge"]["Y"]), float(ind["bottom_Z"]), float(ind["top_Z"])
    yob_p, yot_p = float(ind["outer_edge"]["Y_bottom"]), float(ind["outer_edge"]["Y_top"])
    rake_p = math.tan(math.radians(ind["face_rake_fwd_deg"]))
    sw_p = (1180.0 - 960.0) / (yot_p - yi_p)
    poke = []
    x0_p, x1_p = float(cw_p.v[:, 0].min()), float(cw_p.v[:, 0].max()) + 40.0
    for xq in np.arange(x0_p, x1_p, 3.0):
        for yq in np.arange(-700.0, -280.0, 3.0):
            h = b_all.ray_cast(Vector((float(xq), float(yq), 1200.0)), Vector((0.0, 0.0, -1.0)), 2000.0)
            if h[0] is not None and duct_t[h[2]]:
                poke.append(("down", round(float(xq)), round(float(yq))))
        for zq in np.arange(250.0, 700.0, 3.0):
            if zb_p - 25.0 <= zq <= zt_p + 25.0:
                tz = min(max((zq - zb_p) / (zt_p - zb_p), 0.0), 1.0)
                zc_ = min(max(zq, zb_p), zt_p)
                if xq < 960.0 + (yob_p + (yot_p - yob_p) * tz + 25.0 - yi_p) * sw_p + (zt_p - zc_) * rake_p + 2.0:
                    continue  # ahead of the outboard lip: this ray can enter the mouth
            h = b_all.ray_cast(Vector((float(xq), -1200.0, float(zq))), Vector((0.0, 1.0, 0.0)), 3000.0)
            if h[0] is not None and duct_t[h[2]]:
                poke.append(("side", round(float(xq)), round(float(zq))))
    check("w3 pack inlet: the duct never breaks through the cowl skin (no duct face first from outside the mouth)",
          not poke, f"{len(poke)} rays, first {poke[:4]}")

# Position-1 pod: seated on the deck (its bottom under the spine at every |Y| it covers), top unchanged
p1_w3 = sp.d["cameras"]["pos1"]
if p1_w3.get("seat_Z") is not None:
    ctx.cache.pop("tub", None)
    pod_w3 = [m for n, m in cockpit.build(ctx, 0) if m.src and m.src[0] == "camera:pos1"][0]
    zt_w3 = NOSE.NoseParams(sp).zt(float(p1_w3["at"][0]))
    check("w3 pos-1 pod: its bottom is buried under the deck's spine, its top where the design puts it",
          float(pod_w3.v[:, 2].min()) < zt_w3 - 1.0
          and abs(float(pod_w3.v[:, 2].max()) - (float(p1_w3["at"][2]) + 0.5 * float(p1_w3["size"][2]))) < 0.5,
          f"bottom {pod_w3.v[:, 2].min():.1f} vs spine {zt_w3:.1f}, top {pod_w3.v[:, 2].max():.1f}")

print(f"{bad} failures")
sys.stdout.flush()
os._exit(1 if bad else 0)
