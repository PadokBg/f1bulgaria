"""Suspension links (front pushrod, rear pullrod): DATA first (extras.suspension.links, 26 links), meshes second.

LOD0 draws the links with one global InstancedMesh aimed every frame (spec D3), so the GLB's LOD0 carries no link
geometry: the swept members go to the review-only node `links` (renders) and are baked rigidly into body__lod1.
Sections: wishbone airfoil 80 x 24, rod 60 x 18, driveshaft fairing 130 x 40; leading edge forward, pitched by the
design incidence about the link axis.

Inboard points are snapped to the body along -Y (design suspension.snap, wave 1): the structural bodies (nose /
chassis at the front, rear body and tail at the rear) are built once at LOD0 in a PRIVATE context (no anchors or
cache of the real build are touched), a line through the design point's (X, Z) travelling inboard from the outboard
end's Y meets the first body surface, and the pickup goes `sink` mm past it. Outboard points live in the wheel frame
and are never moved. The snap is computed once per build (every LOD and the anchors use the same points), on
the right side, and mirrored.
"""
import importlib
import math

import numpy as np

from .. import BuildContext
from .. import registry as reg
from ..mesh import MeshData
from ..section import symmetric_airfoil
from ..sweep import straight_path, sweep

NAME = "suspension"
CACHE_KEY = "suspension_snap"


def design_rows(d):
    """[(name, corner, inboard FIA, outboard FIA, section, axle)] for all 26 links (right side from the JSON + mirror)."""
    rows = []
    for axle, corner_r, corner_l in (("front", "fr", "fl"), ("rear", "rr", "rl")):
        for name, p_in, p_out, sec in d["suspension"]["links_right_side"][axle]:
            rows.append((f"{corner_r}_{name}", corner_r, list(map(float, p_in)), list(map(float, p_out)), sec, axle))
            rows.append((f"{corner_l}_{name}", corner_l, [p_in[0], -p_in[1], p_in[2]], [p_out[0], -p_out[1], p_out[2]],
                         sec, axle))
    rows.sort(key=lambda r: r[0])
    return rows


def y_crossings(md, X, Z, y_lo, y_hi):
    """Y of every crossing of the line (X, ., Z) with the mesh's triangles, y_lo <= Y <= y_hi, descending."""
    tris, _ = md.triangles()
    V = md.v
    A, B, Cc = V[tris[:, 0]], V[tris[:, 1]], V[tris[:, 2]]
    near = (np.minimum(np.minimum(A[:, 0], B[:, 0]), Cc[:, 0]) <= X) & (np.maximum(np.maximum(A[:, 0], B[:, 0]), Cc[:, 0]) >= X) \
        & (np.minimum(np.minimum(A[:, 2], B[:, 2]), Cc[:, 2]) <= Z) & (np.maximum(np.maximum(A[:, 2], B[:, 2]), Cc[:, 2]) >= Z)
    A, B, Cc = A[near], B[near], Cc[near]
    if len(A) == 0:
        return []

    def c2(p, q, r):
        return (q[..., 0] - p[..., 0]) * (r[..., 2] - p[..., 2]) - (q[..., 2] - p[..., 2]) * (r[..., 0] - p[..., 0])

    P = np.array([X, 0.0, Z])
    den = c2(A, B, Cc)
    ok = np.abs(den) > 1e-12
    den = np.where(ok, den, 1.0)
    w0 = c2(P, B, Cc) / den
    w1 = c2(A, P, Cc) / den
    w2 = 1.0 - w0 - w1
    inside = ok & (w0 >= -1e-9) & (w1 >= -1e-9) & (w2 >= -1e-9)
    y = (w0 * A[:, 1] + w1 * B[:, 1] + w2 * Cc[:, 1])[inside]
    y = y[(y >= y_lo) & (y <= y_hi)]
    out = []
    for v in sorted((float(v) for v in y), reverse=True):  # a line through a shared edge hits both triangles
        if not out or out[-1] - v > 1e-6:
            out.append(v)
    return out


def snap_targets(ctx):
    """{axle: MeshData} of the structural bodies, built at LOD0 in a private context; None where a builder fails."""
    sn = ctx.spec.d["suspension"]["snap"]
    out, notes = {}, []
    for axle, names in sn["targets"].items():
        meshes = []
        for name in names:
            sub = BuildContext(ctx.spec, ctx.args, ctx.frame)  # private anchors / cache: no side effects
            try:
                mod = importlib.import_module(f"{__package__}.{name}")
                meshes += [md for node, md in mod.build(sub, 0) if node == "body"]
            except Exception as exc:  # another group's part mid-edit must not take the links down
                notes.append(f"{axle}: snap target {name} failed ({type(exc).__name__}: {exc}); design points kept")
        out[axle] = MeshData.merge(meshes) if meshes else None
    return out, notes


def snapped_rows(ctx):
    """Design rows with the inboard points snapped (cached on ctx for every LOD); plus the per-link snap report."""
    got = ctx.cache.get(CACHE_KEY)
    if got is not None:
        return got
    d = ctx.spec.d
    sn = d["suspension"]["snap"]
    targets, notes = snap_targets(ctx)
    rows, report, right = [], {}, {}
    drows = design_rows(d)
    # snap the right side (FIA +Y) and mirror it: the body is symmetric, its fan-triangulated mirror quads are not
    # (up to 0.5 mm on the curved rear-body quads), and the links must stay exactly symmetric
    for name, corner, p_in, p_out, sec, axle in drows:
        if corner not in ("fr", "rr"):
            continue
        tgt = targets.get(axle)
        y_new = None
        rec = {"design_in_Y": round(p_in[1], 2)}
        if tgt is not None:
            # travel inboard from the outboard end's Y along -Y through (X, Z): the first body surface met
            ys = y_crossings(tgt, p_in[0], p_in[2], 0.0, p_out[1])
            if ys:
                y_new = max(ys[0] - float(sn["sink"][sec]), 0.0)
                rec.update({"surface_Y": round(ys[0], 2), "snapped_in_Y": round(y_new, 2),
                            "moved_mm": round(y_new - p_in[1], 2)})
            else:
                rec["floating"] = "no target body along the line; design point kept"
        else:
            rec["floating"] = "no target body built; design point kept"
        right[name.split("_", 1)[1] + ":" + axle] = (y_new, rec)
    for name, corner, p_in, p_out, sec, axle in drows:
        y_new, rec = right[name.split("_", 1)[1] + ":" + axle]
        side = 1.0 if corner in ("fr", "rr") else -1.0
        new = list(p_in)
        if y_new is not None:
            new[1] = side * y_new
        report[name] = dict(rec, design_in_Y=round(p_in[1], 2))
        rows.append((name, corner, new, p_out, sec, axle))
    got = (rows, {"links": report, "notes": notes})
    ctx.cache[CACHE_KEY] = got
    return got


def link_table(d, ctx=None):
    """[(name, corner, inboard FIA, outboard FIA, section)]; snapped when a build context is given."""
    rows = snapped_rows(ctx)[0] if ctx is not None else design_rows(d)
    return [(n, c, pi, po, s) for n, c, pi, po, s, _a in rows]


def build(ctx, lod):
    d = ctx.spec.d
    r = reg.res(NAME, lod)
    secs = d["suspension"]["sections"]
    inc = d["suspension"]["incidence_deg"]
    rows, snap_report = snapped_rows(ctx)
    ctx.anchors["links_fia"] = [{"name": n, "corner": c, "in": pi, "out": po, "section": s} for n, c, pi, po, s, _a in rows]
    ctx.anchors["links_snap"] = snap_report
    if lod >= 2:
        return []
    meshes = []
    for name, corner, p_in, p_out, sec, axle in rows:
        if corner in ("fl", "rl"):
            continue  # built on the right and mirrored
        sd = secs[sec]
        foil = symmetric_airfoil(sd["chord"], sd["thick"], r["pts"])
        # (chordwise, normal) with the leading edge forward (-X via the up hint), pitched by the incidence:
        # positive = leading edge up
        a = math.radians(float(inc[axle]))
        ch, nm = -foil[:, 0], foil[:, 1]
        sec2 = np.stack([ch * math.cos(a) - nm * math.sin(a), ch * math.sin(a) + nm * math.cos(a)], axis=1)
        m = sweep(straight_path(p_in, p_out), sec2, up=(-1.0, 0.0, 0.0),
                  apex=len(foil) // 2, region=reg.REGION["carbon"], src=NAME + ":" + name.split("_", 1)[1])
        meshes.append(m)
    return [("links", MeshData.merge(meshes).with_mirror())]
