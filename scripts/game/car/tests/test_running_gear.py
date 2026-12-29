"""G5 running-gear checks (numpy, no Blender scene; run with Blender's bundled Python, which has numpy):

    "C:/Program Files/Blender Foundation/Blender 5.2/5.2/python/bin/python.exe" -B
        scripts/game/car/tests/test_running_gear.py <design.json> <regs_2026_envelopes.json>

Wheels: the shoulder ellipse meets the sidewall barrel tangentially and the barrel's widest point is the section width;
the section never folds back, stays inside the tyre envelope, keeps the 7 mm crown band at the tread width (what
REG.WHEELS.TYRES measures), carries the compound ring as loop bands on both sidewalls, the rim zones on the lip and the
inboard flange and the dark zone on the barrel; every wheel is one closed outward shell with the budgeted triangle count.
Uprights: closed shells, part ids on their sides, LOD0 edges <= 80 mm (AO), no LOD2 geometry, the drum inside the rim
barrel and proud of the rim plane, the scoop's buried end inside the drum, the rear fence's foot buried in the drum.
Suspension: the Y-line crossing helper on a known box; the front ball joints inside the drum; snapping never moves an
outboard point and moves inboard points along Y only. Shadow proxy: <= 700 triangles, closed.
Exit code 1 on any failure; nothing is written.
"""
import math
import os
import sys

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
DESIGN, ENV = sys.argv[1], sys.argv[2]
CAR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CAR)

import numpy as np  # noqa: E402

from p26 import BuildContext, spec as S  # noqa: E402
from p26 import registry as reg  # noqa: E402
from p26.frame import Frame  # noqa: E402
from p26.mesh import MeshData, box  # noqa: E402
from p26.parts import shadow_proxy, suspension, uprights, wheels  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("ok   " if ok else "BAD  ") + name + (f"  [{detail}]" if detail else ""))


class Args:
    pass


sp = S.load(DESIGN, ENV)
d = sp.d
Z = reg.TYRE_ZONE
cover_r = wheels.COVER_R_GAME / (d["scale"]["game_scale"] / 1000.0)

# ------------------------------------------------------------------ wheels: section geometry
for key in ("front", "rear"):
    w = d["wheels"][key]
    g = wheels.shoulder_sidewall(w)
    phi = g["phi_join"]
    e_a, e_r = g["e_a"], g["e_r"]
    t = np.array([e_a * math.cos(phi), -e_r * math.sin(phi)])
    n = np.array([t[1], -t[0]]) / np.linalg.norm(t)
    to_c = np.asarray(g["barrel_centre"]) - np.asarray(g["join"])
    cross = abs(n[0] * to_c[1] - n[1] * to_c[0]) / np.linalg.norm(to_c)
    check(f"{key}: the barrel centre lies on the shoulder ellipse's normal at the join (tangent join)", cross < 1e-6,
          f"sin(angle) {cross:.2e}, join phi {math.degrees(phi):.2f} deg, barrel R {g['barrel_r']:.1f}")
    check(f"{key}: the barrel's widest point is the section width", abs(g["barrel_centre"][0] + g["barrel_r"] - g["S"]) < 1e-6)
    R, T, S_ = g["R"], g["T"], g["S"]
    for lod in (0, 1):
        prof, zones = wheels.profile(w, cover_r, lod)
        P = np.array(prof)
        a, r = P[:, 0], P[:, 1]
        check(f"{key} lod{lod}: profile runs pole to pole", r[0] == 0.0 and r[-1] == 0.0 and (r[1:-1] > 0).all())
        check(f"{key} lod{lod}: inside the tyre envelope (|a| <= section/2, r <= R)",
              np.abs(a).max() <= S_ + 1e-9 and r.max() <= R + 1e-9, f"max |a| {np.abs(a).max():.2f}, max r {r.max():.2f}")
        crown = np.abs(a[r > R - 7.0])
        check(f"{key} lod{lod}: the 7 mm crown band is the tread width (REG.WHEELS.TYRES 'tread')",
              abs(2 * crown.max() - w["tread_w"]) <= 1e-6, f"{2 * crown.max():.1f} vs {w['tread_w']}")
        half = wheels.rubber_half(w, lod)
        rr = [p[1] for p in half]
        check(f"{key} lod{lod}: the rubber half never folds back (r rises bead -> crown)",
              all(rr[i + 1] > rr[i] for i in range(len(rr) - 1)), f"{[round(v, 1) for v in rr]}")
        comp = [(a[k], a[k + 1]) for k in range(len(zones) - 1) if zones[k] == Z["compound"]]
        if lod == 0:
            c0, c1 = w["compound_ring_r"]
            sides = sorted(np.sign(x + y) for x, y in comp)
            check(f"{key} lod0: compound ring is a loop band on both sidewalls", sides == [-1.0, 1.0] and all(
                {round(r[k], 3), round(r[k + 1], 3)} == {c0, c1} for k in range(len(zones) - 1) if zones[k] == Z["compound"]))
            rim_out = [k for k in range(len(zones) - 1) if zones[k] == Z["rim"] and a[k] > 0]
            rim_in = [k for k in range(len(zones) - 1) if zones[k] == Z["rim"] and a[k] < 0]
            check(f"{key} lod0: rim (metal) zone on the outboard lip and on the inboard flange", bool(rim_out) and bool(rim_in))
            inner = [k for k in range(len(zones) - 1) if zones[k] == Z["inner"]]
            fl = w["profile"]
            check(f"{key} lod0: the barrel is open {fl['barrel_depth']} mm deep at r {fl['barrel_inner_r']} (dark zone)",
                  bool(inner) and min(r[k] for k in inner if r[k] > 0) == fl["barrel_inner_r"]
                  and max(a[k] for k in inner) == -w["rim_overall_w"] / 2 + fl["barrel_depth"])
        else:
            check(f"{key} lod1: no compound loops (radius-zoned by the engine)", not comp)
    n0, n1 = wheels.segments(d, 0), wheels.segments(d, 1)
    for lod, nseg in ((0, n0), (1, n1)):
        m = wheels.build_one(w, w["hub"], +1, nseg, cover_r, "t", lod=lod)
        er = m.edge_report()
        npts = len(wheels.profile(w, cover_r, lod)[0])
        want = 2 * nseg * (npts - 3) + 2 * nseg
        check(f"{key} lod{lod}: one closed outward shell, {want} triangles", er["closed"] and len(m.shells()) == 1
              and m.signed_volume() > 0 and m.tri_count() == want, f"{m.tri_count()} tris, {er}")
        contact = m.v[:, 2].min()
        check(f"{key} lod{lod}: a ring vertex sits on the contact patch", abs(contact - (w["hub"][2] - w["tyre_d"] / 2)) < 1e-6)

# ------------------------------------------------------------------ uprights
frame = Frame(d)
ctx = BuildContext(sp, Args(), frame)
out0 = uprights.build(ctx, 0)
check("uprights: LOD2 builds nothing (hidden by the LOD2 wheel's inner face)", uprights.build(ctx, 2) == [])
body = MeshData.merge([m for _node, m in out0])
for lod, out in ((0, out0), (1, uprights.build(ctx, 1))):
    m = MeshData.merge([mm for node, mm in out])
    check(f"uprights lod{lod}: every contribution goes to the body node", {node for node, _m in out} == {"body"})
    shells = m.shells()
    closed = all(m.edge_report(sh)["closed"] and m.signed_volume(sh) > 0 for sh in shells)
    check(f"uprights lod{lod}: every shell closed and outward", closed, f"{len(shells)} shells")
    ids = sorted(set(m.part.tolist()))
    check(f"uprights lod{lod}: part ids {'4-7 (steered)' if lod == 0 else '0 (baked static)'}",
          ids == ([4, 5, 6, 7] if lod == 0 else [0]), f"{ids}")
tris, owner = body.triangles()
pc = body.v[tris].mean(axis=1)
# buried = inside a wheel beyond its rim barrel's floor (the drum's outboard end): spec 5.2 excludes buried vertices
buried = np.zeros(len(tris), bool)
for key in ("front", "rear"):
    w = d["wheels"][key]
    floor_y = w["hub"][1] - w["rim_overall_w"] / 2 + w["profile"]["barrel_depth"]
    near = np.abs(pc[:, 0] - w["hub"][0]) < 400
    buried |= near & (np.abs(pc[:, 1]) > floor_y + 1.0)
E = np.stack([np.linalg.norm(body.v[tris[:, k]] - body.v[tris[:, (k + 1) % 3]], axis=1) for k in range(3)], axis=1).max(1)
check("uprights lod0: every visible edge <= 80 mm (AO, spec 5.2: buried vertices excluded)", E[~buried].max() <= 80.0 + 1e-6,
      f"max {E[~buried].max():.1f} mm visible, {E[buried].max():.1f} mm buried in the wheel")
tri_part = body.part[owner]
side_ok = all(((pc[tri_part == 5][:, 1] > 0).all(), (pc[tri_part == 4][:, 1] < 0).all(),
               (pc[tri_part == 7][:, 1] > 0).all(), (pc[tri_part == 6][:, 1] < 0).all(),
               (pc[np.isin(tri_part, [4, 5])][:, 0] < 1700).all(), (pc[np.isin(tri_part, [6, 7])][:, 0] > 1700).all()))
check("uprights: fr 5 / fl 4 / rr 7 / rl 6 on their sides (MESH.PART_SIDES)", side_ok)
check("uprights lod0: triangles within the 3600 breakdown (spec 3.5 uprights_in_body)", body.tri_count() <= 3600,
      f"{body.tri_count()}")
for key in ("front", "rear"):
    wb = d["wheel_bodywork"][key]
    w = d["wheels"][key]
    dr = wb["drum"]
    barrel = w["profile"]["barrel_inner_r"]
    check(f"{key}: drum inside the rim barrel (r {dr['r']} < {barrel} - 4) and proud of the rim plane",
          dr["r"] <= barrel - 4 and dr["Y"][0] < w["rim_inboard_plane_Y"], f"inboard face Y {dr['Y'][0]}")
    X, yc, wd, zc, h = wb["scoop"]["stations"][-1]
    hub = w["hub"]
    far = max(math.hypot(X - hub[0], z - hub[2]) for z in (zc - h / 2, zc + h / 2))
    check(f"{key}: the scoop's buried end is inside the drum", far < dr["r"] and yc - wd / 2 >= dr["Y"][0]
          and yc + wd / 2 <= dr["Y"][1], f"r {far:.0f}, Y {yc - wd / 2:.0f}-{yc + wd / 2:.0f}")
    mouth_y = wb["scoop"]["stations"][0][1] + wb["scoop"]["stations"][0][2] / 2
    check(f"{key}: the scoop mouth stays inboard of the tyre's inner sidewall", mouth_y < hub[1] - w["section_w_max"] / 2 - 5,
          f"mouth outer Y {mouth_y}")
    if "fence" in wb:
        f = wb["fence"]
        tops = [hub[2] + math.sqrt(max(dr["r"] ** 2 - (x - hub[0]) ** 2, 0.0)) for x in f["X"]]
        check("rear: the fence's foot is buried in the drum at both ends", all(f["Z"][0] < t_ for t_ in tops)
              and dr["Y"][0] < f["Y"] - f["thick"] / 2, f"drum top {[round(t_) for t_ in tops]}, foot {f['Z'][0]}")

# ------------------------------------------------------------------ suspension
b = box(-50.0, 50.0, -120.0, 120.0, 0.0, 100.0)
ys = suspension.y_crossings(b, 0.0, 50.0, 0.0, 500.0)
check("suspension: y_crossings finds a box face on the +Y side only (range 0..500)", len(ys) == 1 and abs(ys[0] - 120.0) < 1e-9,
      f"{ys}")
ys2 = suspension.y_crossings(b, 0.0, 50.0, -500.0, 500.0)
check("suspension: y_crossings finds both faces, descending", [round(v, 6) for v in ys2] == [120.0, -120.0])
fr_links = {n: (np.array(i, float), np.array(o, float)) for n, i, o, s in d["suspension"]["links_right_side"]["front"]}
hub = np.array(d["wheels"]["front"]["hub"], float)
dr = d["wheel_bodywork"]["front"]["drum"]
w = d["wheels"]["front"]
floor_y = hub[1] - w["rim_overall_w"] / 2 + w["profile"]["barrel_depth"]
for nm in ("uwb_f", "lwb_f"):
    o = fr_links[nm][1]
    r = math.hypot(o[0] - hub[0], o[2] - hub[2])
    check(f"front {nm} ball joint hidden: inside the drum radius, past the drum face and the rim barrel's floor",
          r < dr["r"] and o[1] > dr["Y"][0] and o[1] > floor_y and dr["Y"][1] > floor_y, f"r {r:.1f}, Y {o[1]}")
rows, rep = suspension.snapped_rows(ctx)
design = {n: (pi, po) for n, c, pi, po, s, a in suspension.design_rows(d)}
moved_ok = all(po == design[n][1] and pi[0] == design[n][0][0] and pi[2] == design[n][0][2] for n, c, pi, po, s, a in rows)
check("suspension: the snap moves inboard points along Y only and never an outboard point", moved_ok)
check("suspension: no pickup floats (every Y-line meets a structural body)",
      not [n for n, r_ in rep["links"].items() if "floating" in r_] and not rep["notes"], f"{rep['notes']}")
inb = {n: pi for n, c, pi, *_rest in rows}
sym = all(inb[n][1] == -inb[{"fr": "fl", "rr": "rl"}[n[:2]] + n[2:]][1] for n in inb if n[:2] in ("fr", "rr"))
check("suspension: snapped pickups stay exactly mirror-symmetric", sym)

# ------------------------------------------------------------------ shadow proxy
px = shadow_proxy.build(ctx)[0][1]
check("shadow proxy: <= 700 triangles, every shell closed and outward",
      px.tri_count() <= 700 and all(px.edge_report(sh)["closed"] and px.signed_volume(sh) > 0 for sh in px.shells()),
      f"{px.tri_count()} tris")

print(f"{'FAILED' if bad else 'PASSED'}: {bad} failure(s)")
sys.exit(1 if bad else 0)
