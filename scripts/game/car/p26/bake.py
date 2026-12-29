# SPDX-License-Identifier: GPL-3.0-or-later
"""AO for the Padok P26 (spec 5.3 step 3, wave 2): budgeted AO edge splits on LOD0, then a Cycles CPU ambient-occlusion
bake of LOD0 into COLOR_0.R, fitted onto LOD1 / LOD2.

Two build hooks (build_car.py; --ao auto = on for a full --lod all build, off otherwise):
  split_long_edges(ctx)  on ctx.nodes[0] (FIA mm) before the mesh checks: lead decision W7 accepts long-edge vertex AO
                         only where the panel is flat, so visible LOD0 polygon edges longer than diag_edge_mm whose
                         shading normal turns along them (bend > split_flat_deg) are split at their midpoints, bent ones
                         first, worst estimated AO error first (ray_ao: a deterministic cosine-weighted ray estimate, no
                         scene yet), longest edge first within a 0.1 error band (Rivara longest-edge bisection, lepp, so
                         no slivers), mirror partners together. The split never changes the surface the validator
                         measures: a warped quad is only loop-cut into two quads (sub-patches of the bilinear patch that
                         validate_geom.slice_polys slices), a planar quad or a triangle may take a fan (coplanar
                         pieces).
                         Flat-panel edges follow only from split_flat_err_min up, once no bent edge is left. Budget:
                         the design's ao_edge_split_reserve capped by what lod0_tris_max leaves.
  apply(ctx)             on the built scene (after export.build_scene, before the glTF export): rewrites only the R
                         channel of the `padok` corner attribute; G / B / A (flag, part, region ids) are never touched.
Nothing depends on vertex or face indices of a particular build: every stage works from the geometry it finds.

Bake stages (deterministic; wall and CPU seconds per stage go to the report):
  1. Snapshot + buried vertices. A receiver vertex, nudged burial_offset_mm out along its normal, that lies inside any
     OTHER closed shell (receivers, glass, lights, tyres) by crossing parity (two rays; a third breaks a tie). Nothing
     can see a buried vertex; it is excluded from the statistics, the LOD transfer sources and the validator's AO edge
     rules. W3 polish: a CONTACT vertex - within contact_mm of another shell's surface (a face-to-face joint such as
     the FW footplates' butt joint) - is buried too: Cycles would shade it from inside / on the other shell. W3 pack:
     except at a FLUSH joint (joint_points: the two shells share the ring and continue one surface, e.g. the nose | tub
     ring at X 980), which Cycles shades correctly; burying it printed a dark band there. Flush rings are only welded.
  2. Probes (0.1 mm triangles facing the local normal, baked like a receiver). Seam probes: a triangle that straddles a
     seam (one corner visible, one buried) interpolates towards the buried corner's value across its VISIBLE part, and
     Cycles gives a buried corner whatever its hemisphere sees inside the shell that buries it (0 in a thin slab, ~1
     deep inside a big one); so along each straddling edge v -> b the entry into the burying shell (fraction f) is found
     by ray casting and a probe sits seam_backoff_mm short of it. Long-edge probes: at the midpoint of every visible
     LOD0 polygon edge longer than diag_edge_mm, the bake's own measure of what linear interpolation loses there
     ("long_edges", read by the validator's BUDGET.AO_LERP).
  3. One Cycles bake: CPU, `samples` samples, fixed seed, no adaptive sampling, no denoising, AO distance `distance_mm`
     REAL mm (x the frame's gameScale -> Blender units). Baked: the LOD0 paint / trim nodes (RECEIVERS) and the probes.
     Renderable: those plus the glass and lights (OCCLUDERS). Excluded: the tyres (they steer and spin, so a static tyre
     shadow on the body would be wrong most of the time), LOD1 / LOD2 / the proxy (they sit on top of LOD0), the review
     links and helmet (the engine draws both itself).
  4. Seam fill: buried vertex b = v + (seam - v) / f (clamped to [0, 1], averaged over b's straddling edges), so the
     visible part of each straddling edge runs from v's value to the AO just outside the seam: a contact shade instead
     of whatever the inside of the burying shell saw. A visible fraction below seam_min_fraction takes the seam value.
     W3 pack: a contact vertex never fills below contact_floor (the extrapolation drove flap tips in a slot to 0.00).
  4b. Aero caps (car wave 5 review, 'flap seams'): where a moving flap (part 1-3: the FW Primary Flap between its
     Primary Rotation Surfaces, the RW Flap at its Y 532.5 split) butts against fixed geometry (the FW centre and tip
     portions, the RW fixed tips), the two end faces lie on each other in Corner Mode, so Cycles shades both ~0.02. The
     2026 rules keep those fixed portions (C3.10.10 h, C3.11.7 a), so Straight Mode shows the faces: a black crescent
     at every wing tip. Such a face (aero_cap_corners) takes one AO, the mean of the skin's AO round its ring (fill_caps),
     about as it would bake in the open; nothing else changes, LOD1 / LOD2 the same after their fit. Corner Mode never
     shows them (the faces are inside the union).
  5. Clusters: corners that share a position and a normal (vertices split at region boundaries) and their mirror
     corners (Blender X -> -X, the game's lateral axis; the car is built as a mirrored half) take their mean, which
     removes region-boundary noise seams and makes the AO exactly symmetric. W3 polish: corners of contact vertices of
     two shells within contact_weld_mm (a butt joint's two coincident rings) join one cluster too, so the joint shows
     one AO instead of two noisy seam values. Values are rounded to k / 255, the grid an
     8-bit colour keeps (gltfpack quantises colours in wave 3).
  6. LOD1 / LOD2: each corner first takes the LOD0 AO a viewer sees there (sample_surface: a ray from transfer_ray_mm
     out along the normal, back face -> start further out; else the nearest LOD0 point whose normal agrees), buried LOD
     vertices (parity in their own LOD) get the stage-4 seam fill, the clusters average; then the vertex values are
     least-squares fitted (fit_corner_values) so the RENDERED interpolation matches the LOD0 AO at lod_fit_samples
     visible surface samples: a coarse LOD's few vertices would otherwise print a junction's contact shade across a
     whole slab. Sources: the receivers (fully buried triangles dropped) plus the tyres, glass, lights and review links
     at AO 1.0, so a LOD2 tyre baked into body__lod2 finds its LOD0 tyre and stays 1.0 and a LOD1 link (baked rigid
     into body__lod1) stays 1.0 like the engine's link rig.
  6b. Halo footprint (step 5, errata E42): the game's 'hidden' halo column hides the whole LOD0 `halo_pillar` node
     (pillar, plinth boot, position-1 pod: E35), which bares the skin under it. Stage 4 gave that skin the contact
     shade (its vertices are buried by the boot, ~0 at the boot's foot), so 'hidden' showed a dark stain where the boot
     stood. Every vertex of another receiver that only `halo_pillar` covers (inside one of its shells or on it, inside
     / on nothing else; whole positions, mirror-closed) takes one AO per connected footprint: the mean vertex AO of its
     ring (the visible vertices sharing a triangle with it), mirror footprints averaged. LOD0 only and after stage 6,
     so LOD1 / LOD2 (no 'hidden' there) keep the contact shade they were fitted to; the Cycles values elsewhere are
     untouched. Trade-off: the visible strip of a skin triangle that runs under the boot shades towards the ring value
     instead of the contact shade.
Nodes that are never baked (tyres, glass, lights, proxy) keep R = 1.0.

For the standalone validator the bake leaves a POINT boolean attribute `padok_ao_buried` on each baked mesh (receivers
and LOD1 / LOD2 bodies; not exported: export_attributes is off) and the JSON summary in the root empty's custom
property `padok_ao` (settings, per-node statistics, long-edge probes, timings, sha256 of the AO arrays).

Standalone use (re-bake a saved build; writes only the paths you give, all absolute; no edge splits):
  BL -b B/blockout.blend --factory-startup --python REPO/scripts/game/car/p26/bake.py -- --glb W/raw_ao.glb
     --report W/ao_report.json [--save-blend W/blockout_ao.blend] [--samples N] [--seed N]
"""
import hashlib
import json
import math
import os
import sys
import time

sys.dont_write_bytecode = True  # the repo's .gitignore has no __pycache__ rule

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector, bvhtree, kdtree  # noqa: E402

if not __package__:  # run as a script (standalone mode) or imported with p26/ itself on sys.path (the validator)
    _here = os.path.dirname(os.path.abspath(__file__))
    for _p in (_here, os.path.dirname(_here)):
        if _p not in sys.path:
            sys.path.insert(0, _p)
    import registry as reg  # noqa: E402
else:
    from . import registry as reg  # noqa: E402

SETTINGS = {
    "engine": "CYCLES", "device": "CPU", "samples": 128, "seed": 26, "adaptive_sampling": False, "denoising": False,
    "distance_mm": 300.0,          # AO ray length, REAL mm (x gameScale in the scene)
    "burial_offset_mm": 0.3,       # a vertex is tested this far out along its normal (seams, coplanar mirror halves)
    "contact_mm": 0.1,             # a vertex this close to ANOTHER shell's surface (a contact vertex) counts as buried
                                   # too (W3 polish, see stage 1)
    "contact_weld_mm": 0.5,        # contact vertices of two shells this close (a butt joint) share one AO (stage 5)
    "contact_weld_normal_deg": 10.0,  # ... corner by corner, where their normals agree this well
    "flush_mm": 0.01,              # W3 pack: a contact vertex sharing a vertex of the other shell within this, on a
    "flush_normal_deg": 30.0,      # ... triangle whose normal agrees within this, is a FLUSH joint: not buried, welded
    "contact_floor": 0.35,         # W3 pack: a seam-filled contact vertex never goes below this (RW flap tips: 0.00)
    "aero_cap_mm": 0.05,           # car wave 5: a moving flap's face and a fixed face this close, facing each other
    "aero_cap_dot": -0.99,         # ... (normals' dot at most this) are an aero split cap pair (stage 4b)
    "parity_eps_mm": 0.001,        # parity / entry rays restart this far past a hit
    "probe_radius_mm": 0.1,        # probe triangle size
    "probe_lift_mm": 0.05,         # probes sit this far off the surface along their normal
    "seam_backoff_mm": 1.0,        # a seam probe sits this far on the visible side of the burying surface
    "seam_min_fraction": 0.05,     # below this visible fraction of an edge the buried vertex takes the seam value
    "diag_edge_mm": 80.0,          # visible LOD0 edges longer than this get a midpoint probe (spec 5.2 E4)
    "cluster_normal_deg": 1.0,     # corners at one position within this angle share one value
    "mirror_tol_mm": 0.05,         # a vertex's mirror image must lie this close to a vertex of the same node
    "mirror_normal_deg": 2.0,      # ... and the mirror corner's normal this close to the mirrored normal
    "quantum": 255,                # values are rounded to k / quantum
    "transfer_ray_mm": 15.0,       # LOD1 / LOD2: first the LOD0 surface seen along the normal from this far out
    "transfer_slack_mm": 15.0,     # ... else the nearest candidates up to nearest + slack
    "transfer_normal_min": 0.3,    # ... whose face normal agrees (dot) at least this much with the corner normal
    "lod_fit_samples": {"1": 40000, "2": 20000},  # least-squares fit of the LOD vertex AO at this many surface samples
    "lod_fit_lambda": 0.05,        # ... pulled this much towards the point-sampled values (relative weight)
    # AO edge splits (split_long_edges, before the scene; lead decision W7)
    "split_flat_deg": 5.0,         # an edge whose corner normals turn more than this along it is not on a flat panel
    "split_err_min": 0.0,          # split bent long edges whose |AO(mid) - lerp(ends)| is at least this (0: all; W7)
    "split_flat_err_min": 0.25,    # flat-panel long edges split only from this |error| up, once no bent one is left
    "split_planar_mm": 0.01,       # a quad warped more than this is only ever loop-cut, never fanned
    "split_ring_max": 64,          # a group (loop cut + mirror) adding more triangles than this is not split
    "split_rounds": 16,            # each round splits at most one group per face, then re-measures
    "split_dirs": 64,              # stratified rays per estimate
    "split_budget": None,          # None: design ao_edge_split_reserve capped by lod0_tris_max headroom
    "halo_footprint": True,        # stage 6b (step 5, E42): the skin only the halo column covers bakes as its ring
}
BAKE_ATTR = "_padok_ao_bake"
BURIED_ATTR = "padok_ao_buried"
ROOT_PROP = "padok_ao"
PROBE_NAME = "_padok_ao_probes"
RECEIVERS = ("body", "halo", "halo_pillar", "cockpit_bead", "headrest")  # LOD0 paint / trim nodes: baked
HALO_COLUMN = "halo_pillar"  # the node the game's 'hidden' halo column hides (E35); stage 6b bakes the skin it covers
# W2 gate fix r2: `controls` (steering wheel + dash, trim, hidden onboard) occludes the well in the bake but keeps R = 1
# itself - no AO split triangles are spent on it inside the W7 78k budget
OCCLUDERS = ("mirror_glass", "lights", "controls")  # LOD0, render in the bake, keep R = 1
TYRES_LOD0 = tuple(f"wheel_{w}_tyre" for w in reg.WHEELS)
UNIT_SOURCES = OCCLUDERS + TYRES_LOD0 + ("review_links",)  # LOD transfer sources at AO 1.0
LOD_TARGETS = {1: ("body__lod1",), 2: ("body__lod2",)}  # transfer targets; their LOD's tyres count for burial
MIRROR_BLENDER = np.array([-1.0, 1.0, 1.0])  # Blender X = game X = the lateral axis
MIRROR_FIA = np.array([1.0, -1.0, 1.0])  # FIA Y


# ==================================================================== small numpy helpers
def components(n, a, b):
    """Connected-component label (the smallest member index) per node for the undirected pairs (a[i], b[i])."""
    lab = np.arange(n)
    a = np.asarray(a, dtype=np.int64)
    b = np.asarray(b, dtype=np.int64)
    if not len(a):
        return lab
    while True:
        m = np.minimum(lab[a], lab[b])
        new = lab.copy()
        np.minimum.at(new, a, m)
        np.minimum.at(new, b, m)
        new = new[new]
        if np.array_equal(new, lab):
            return lab
        lab = new


def group_pairs(keys):
    """All index pairs (i < j) with keys[i] == keys[j] (small groups: vertex copies, corners of one position)."""
    order = np.argsort(keys, kind="stable")
    sk = keys[order]
    start = np.flatnonzero(np.r_[True, sk[1:] != sk[:-1]])
    size = np.diff(np.r_[start, len(sk)])
    gid = np.repeat(np.arange(len(start)), size)
    pos = np.arange(len(sk))
    n_after = start[gid] + size[gid] - 1 - pos  # members after this one in its group
    i = np.repeat(pos, n_after)
    off = np.arange(len(i)) - np.repeat(np.cumsum(n_after) - n_after, n_after)
    j = i + 1 + off
    return order[i], order[j]


def row_ids(*arrays):
    """One integer id per distinct row across `arrays` (exact float equality); returns one id array per input."""
    allv = np.concatenate(arrays)
    _, inv = np.unique(allv, axis=0, return_inverse=True)
    inv = inv.ravel()
    out, k = [], 0
    for a in arrays:
        out.append(inv[k:k + len(a)])
        k += len(a)
    return out


# ==================================================================== mesh snapshot
class Surf:
    """World-space (Blender frame, game metres) snapshot of one mesh object: vertices, loops, loop triangles, corner /
    face / area-weighted vertex normals and closed-shell labels."""

    def __init__(self, name, V, loop_v, CN, tri_loops, poly_len, obj=None):
        self.name, self.obj = name, obj
        self.poly_len = np.asarray(poly_len, dtype=np.int64)
        self.poly_start = np.concatenate([[0], np.cumsum(self.poly_len)[:-1]]).astype(np.int64)
        self.V = np.asarray(V, dtype=np.float64)
        n_v = len(self.V)
        lv = np.asarray(loop_v, dtype=np.int64)
        self.loop_v = lv
        cn = np.asarray(CN, dtype=np.float64)
        self.CN = cn / np.maximum(np.linalg.norm(cn, axis=1), 1e-12)[:, None]
        self.tri_loops = np.asarray(tri_loops, dtype=np.int64).reshape(-1, 3)
        self.tri_verts = lv[self.tri_loops]
        P = self.V[self.tri_verts]
        fn = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])  # |fn| = 2 x area
        vn = np.zeros_like(self.V)
        for k in range(3):
            np.add.at(vn, self.tri_verts[:, k], fn)
        self.VN = vn / np.maximum(np.linalg.norm(vn, axis=1), 1e-30)[:, None]
        self.FN = fn / np.maximum(np.linalg.norm(fn, axis=1), 1e-30)[:, None]
        t = self.tri_verts
        lab = components(n_v, np.r_[t[:, 0], t[:, 0]], np.r_[t[:, 1], t[:, 2]])
        _, self.shell = np.unique(lab, return_inverse=True)
        self.shell = self.shell.ravel()
        order = np.argsort(lv, kind="stable")
        counts = np.bincount(lv, minlength=n_v)
        self._corner_order, self._corner_count = order, counts
        self._corner_start = np.concatenate([[0], np.cumsum(counts)[:-1]]).astype(np.int64)

    @classmethod
    def from_object(cls, name, obj, frame=None):
        """A scene node: world space (game metres, Blender axes), Blender's loop triangles and corner normals; with
        `frame` (the validator's Blender -> FIA similarity: to_fia(P), rotation R) in FIA mm instead."""
        me = obj.data
        M = np.array(obj.matrix_world, dtype=np.float64)
        co = np.empty(len(me.vertices) * 3, np.float32)
        me.vertices.foreach_get("co", co)
        V = co.reshape(-1, 3).astype(np.float64) @ M[:3, :3].T + M[:3, 3]
        lv = np.empty(len(me.loops), np.int64)
        me.loops.foreach_get("vertex_index", lv)
        cn = np.empty(len(me.loops) * 3, np.float32)
        me.corner_normals.foreach_get("vector", cn)
        cn = cn.reshape(-1, 3).astype(np.float64) @ M[:3, :3].T
        if frame is not None:
            V = frame.to_fia(V)
            cn = cn @ np.asarray(frame.R, dtype=np.float64).T
        me.calc_loop_triangles()
        tl = np.empty(len(me.loop_triangles) * 3, np.int64)
        me.loop_triangles.foreach_get("loops", tl)
        pl = np.empty(len(me.polygons), np.int64)
        me.polygons.foreach_get("loop_total", pl)
        return cls(name, V, lv, cn, tl, pl, obj)

    @classmethod
    def from_meshdata(cls, name, md, angle_deg=40.0):
        """A generator MeshData (FIA mm): corners in face order (= Blender's loops after from_pydata), fan triangles,
        the corner normals export.mesh_object writes (analytic where present, angle-based elsewhere)."""
        cv, cf, lens = md.corner_arrays()
        cn = md.corner_normals(angle_deg)
        if md.cn is not None:
            ok = ~np.isnan(md.cn[:, 0])
            cn[ok] = md.cn[ok]
        starts = np.concatenate([[0], np.cumsum(lens)[:-1]]).astype(np.int64)
        nt = lens - 2
        s = np.repeat(starts, nt)
        i = np.arange(int(nt.sum())) - np.repeat(np.cumsum(nt) - nt, nt) + 1
        tl = np.stack([s, s + i, s + i + 1], axis=1)
        return cls(name, md.v, cv, cn, tl, lens)

    def corners_of(self, v):
        s = self._corner_start[v]
        return self._corner_order[s:s + self._corner_count[v]]

    def tri_edges(self):
        """Unique undirected triangle edges (what the GPU interpolates along): (E, 2) sorted vertex pairs."""
        e = np.concatenate([self.tri_verts[:, [0, 1]], self.tri_verts[:, [1, 2]], self.tri_verts[:, [2, 0]]])
        e.sort(axis=1)
        return np.unique(e, axis=0)

    def vertex_mean(self, corner_values):
        s = np.zeros(len(self.V))
        np.add.at(s, self.loop_v, corner_values)
        return s / np.maximum(self._corner_count, 1)


class Soup:
    """Several Surfs as one triangle soup with one BVH; shell ids made global (surf offset + local shell)."""

    def __init__(self, surfs, tri_masks=None):
        self.surfs = list(surfs)
        Vs, Ts, sh, own, loc = [], [], [], [], []
        voff = shoff = 0
        self.shell_offset = {}
        for si, s in enumerate(self.surfs):
            keep = np.ones(len(s.tri_verts), bool) if tri_masks is None or tri_masks[si] is None else tri_masks[si]
            Vs.append(s.V)
            Ts.append(s.tri_verts[keep] + voff)
            sh.append(s.shell[s.tri_verts[keep, 0]] + shoff)
            own.append(np.full(int(keep.sum()), si))
            loc.append(np.nonzero(keep)[0])
            self.shell_offset[s.name] = shoff
            voff += len(s.V)
            shoff += int(s.shell.max()) + 1 if len(s.shell) else 0
        self.V = np.concatenate(Vs)
        self.T = np.concatenate(Ts)
        self.tri_shell = np.concatenate(sh)
        self.tri_surf = np.concatenate(own)
        self.tri_local = np.concatenate(loc)
        self.tree = bvhtree.BVHTree.FromPolygons(self.V.tolist(), self.T.tolist(), all_triangles=True)

    def global_shell(self, surf):
        return surf.shell + self.shell_offset[surf.name]


# ==================================================================== ray helpers (mathutils BVH)
def tangent_frames(N):
    """Right-handed orthonormal frames (T, B, N), T x B = N, per row of the unit normals N (Duff et al. 2017)."""
    sign = np.where(N[:, 2] >= 0.0, 1.0, -1.0)
    a = -1.0 / (sign + N[:, 2])
    b = N[:, 0] * N[:, 1] * a
    T = np.stack([1.0 + sign * N[:, 0] * N[:, 0] * a, sign * b, -sign * N[:, 0]], axis=1)
    Bv = np.stack([b, sign + N[:, 1] * N[:, 1] * a, -N[:, 1]], axis=1)
    return T, Bv, N


# Three fixed, generic directions for the parity test (never parallel to the axes or to 45-degree diagonals, so a ray
# does not run along a lofted station plane or through a row of edges).
INSIDE_DIRS = np.array([[0.5774, 0.6547, 0.4880], [-0.7071, 0.1924, 0.6804], [0.1500, -0.8660, -0.4770]])
INSIDE_DIRS = INSIDE_DIRS / np.linalg.norm(INSIDE_DIRS, axis=1)[:, None]


def hemisphere_dirs(n, cosine=True):
    """n fixed unit directions on the +Z hemisphere, spherical-Fibonacci spaced; cosine=True spaces them by projected
    area (a stratified cosine-weighted set: the fraction of unblocked rays estimates AO). No random numbers."""
    i = np.arange(n) + 0.5
    if cosine:
        r = np.sqrt(i / n)  # uniform on the unit disc, lifted to the hemisphere (Malley's method)
        z = np.sqrt(np.maximum(0.0, 1.0 - r * r))
    else:
        z = 1.0 - i / n
        r = np.sqrt(np.maximum(0.0, 1.0 - z * z))
    phi = i * math.pi * (3.0 - math.sqrt(5.0))
    return np.stack([r * np.cos(phi), r * np.sin(phi), z], axis=1)


def ray_ao(soup, P, N, dirs, dist, eps):
    """Deterministic AO estimate per point: the fraction of the fixed cosine-weighted `dirs` (about N) that travel
    `dist` without a hit - Cycles' AO definition (cosine-weighted, hard cut-off, back faces occlude) without the noise.
    Used where there is no scene yet (the split pass) and by the validator's independent spot checks."""
    T, Bv, Nn = tangent_frames(N)
    out = np.empty(len(P))
    k = len(dirs)
    for i in range(len(P)):
        W = dirs[:, 0:1] * T[i] + dirs[:, 1:2] * Bv[i] + dirs[:, 2:3] * Nn[i]
        o = Vector(P[i] + eps * Nn[i])
        free = 0
        for w in W.tolist():
            if soup.tree.ray_cast(o, Vector(w), dist)[0] is None:
                free += 1
        out[i] = free / k
    return out


def inside_parity(soup, P, own, direction, eps, max_hits=512):
    """Per point: True when the ray from it along `direction` crosses some shell other than `own[i]` an odd number of
    times (= the point is inside that closed shell). Each hit flips its shell; the ray restarts `eps` past the hit."""
    d = Vector(direction)
    step = np.asarray(direction, dtype=np.float64) * eps
    out = np.zeros(len(P), dtype=bool)
    for i in range(len(P)):
        o = Vector(P[i])
        odd = set()
        for _ in range(max_hits):
            loc, nrm, idx, dist = soup.tree.ray_cast(o, d)
            if loc is None:
                break
            odd ^= {int(soup.tri_shell[idx])}
            o = Vector((loc.x + step[0], loc.y + step[1], loc.z + step[2]))
        odd.discard(int(own[i]))
        out[i] = bool(odd)
    return out


def buried_points(soup, P, own, eps):
    """Parity along INSIDE_DIRS[0] and [1]; where they disagree (a ray grazed an edge or a tangent) [2] decides.
    Returns (mask, number of tie-breaks)."""
    a = inside_parity(soup, P, own, INSIDE_DIRS[0], eps)
    b = inside_parity(soup, P, own, INSIDE_DIRS[1], eps)
    tie = np.nonzero(a != b)[0]
    if len(tie):
        a[tie] = inside_parity(soup, P[tie], own[tie], INSIDE_DIRS[2], eps)
    return a, int(len(tie))


def contact_points(soup, P, own, tol):
    """Per point: True when a triangle of a shell other than `own[i]` lies within `tol` of it (W3 polish: contact
    vertices of face-to-face joints; see bake_scene stage 1)."""
    out = np.zeros(len(P), dtype=bool)
    for i in range(len(P)):
        for _co, _n, idx, _d in soup.tree.find_nearest_range(Vector(P[i]), tol):
            if idx is not None and int(soup.tri_shell[idx]) != int(own[i]):
                out[i] = True
                break
    return out


def joint_points(soup, s, own, tol, flush_tol, flush_deg):
    """W3 pack (realism check after the W3 polish, major 'the contact rule buries the flush nose | tub ring at X 980'):
    contact_points split in two. Per vertex of Surf s: (contact, flush) masks.
      flush   - a FLUSH, co-surface joint: a triangle of another shell within `tol` that has a vertex within `flush_tol`
                of this one (the two shells share the ring) and whose face normal is within `flush_deg` of one of this
                vertex's corner normals (the other shell continues this surface: the nose | tub ring at X 980, a flap
                split plane). Cycles shades such a vertex correctly (it is not inside anything), so it is NOT buried;
                burying it extrapolated the seam probe's value and printed a dark band down the shoulder.
      contact - within `tol` of another shell and not flush: an overlapping butt joint (the FW footplates: one plate's
                end ring 0.3 mm inside the other, on its side faces but on none of its vertices), a flap tip on an
                endplate, a plinth on a deck. Buried, as in the W3 polish.
    Both masks feed the stage-5 weld (one AO across the joint)."""
    P = s.V
    cos_f = math.cos(math.radians(flush_deg))
    if not hasattr(soup, "_fn"):
        Q = soup.V[soup.T]
        fn = np.cross(Q[:, 1] - Q[:, 0], Q[:, 2] - Q[:, 0])
        soup._fn = fn / np.maximum(np.linalg.norm(fn, axis=1), 1e-30)[:, None]
    contact = np.zeros(len(P), dtype=bool)
    flush = np.zeros(len(P), dtype=bool)
    for i in range(len(P)):
        near = [idx for _co, _n, idx, _d in soup.tree.find_nearest_range(Vector(P[i]), tol)
                if idx is not None and int(soup.tri_shell[idx]) != int(own[i])]
        if not near:
            continue
        cn = s.CN[s.corners_of(i)]
        for idx in near:
            tv = soup.V[soup.T[idx]]
            if float(np.min(np.linalg.norm(tv - P[i], axis=1))) <= flush_tol \
                    and float(np.max(cn @ soup._fn[idx])) >= cos_f:
                flush[i] = True
                break
        contact[i] = not flush[i]
    return contact, flush


def surface_crossing(soup, a, b, own_shell, eps, entering):
    """Fraction along a -> b of the first crossing of a shell other than `own_shell`: entering=True looks for a front
    face (the segment enters that shell), False for a back face (it leaves one). None when there is none. Hits on the
    segment's own shell (the segment runs along that surface) are stepped over."""
    d = b - a
    L = float(np.linalg.norm(d))
    if L <= 0.0:
        return None
    u = d / L
    dv = Vector(u)
    t = 0.0
    for _ in range(256):
        loc, nrm, idx, dist = soup.tree.ray_cast(Vector(a + u * t), dv, L - t)
        if loc is None:
            return None
        t += dist
        if int(soup.tri_shell[idx]) != own_shell and (nrm.dot(dv) < 0.0) == entering:
            return t / L
        t += eps
        if t >= L:
            return None
    return None


def seam_fraction(soup, a, b, own_shell, eps):
    """Visible fraction of edge a (visible) -> b (buried): where the edge enters the burying shell. Forward ray first;
    else the reverse ray's exit point; else 1.0 (b lies within the burial offset of the other surface, so the seam is at
    b). Returns (fraction, how) with how in {"entry", "exit", "at_b"}."""
    f = surface_crossing(soup, a, b, own_shell, eps, entering=True)
    if f is not None:
        return f, "entry"
    r = surface_crossing(soup, b, a, own_shell, eps, entering=False)
    if r is not None:
        return 1.0 - r, "exit"
    return 1.0, "at_b"


# ==================================================================== probes
def make_probe_object(scene, P, N, radius, lift):
    """One mesh object of tiny triangles, one per probe point, facing N (custom normals = N) and lifted along it. Its
    corners are baked like a receiver's; a probe's AO is the mean of its three corners."""
    T, Bv, Nn = tangent_frames(N)
    ang = np.array([0.0, 2.0 * math.pi / 3.0, 4.0 * math.pi / 3.0])
    base = P + lift * Nn
    V = (base[:, None, :] + radius * (np.cos(ang)[None, :, None] * T[:, None, :]
                                      + np.sin(ang)[None, :, None] * Bv[:, None, :])).reshape(-1, 3)
    F = np.arange(len(V)).reshape(-1, 3)  # counter-clockwise about N (T x B = N)
    me = bpy.data.meshes.new(PROBE_NAME)
    me.from_pydata(V.tolist(), [], F.tolist())
    me.polygons.foreach_set("use_smooth", np.ones(len(F), dtype=bool))
    me.normals_split_custom_set(np.repeat(Nn, 3, axis=0).tolist())
    me.update()
    obj = bpy.data.objects.new(PROBE_NAME, me)
    scene.collection.objects.link(obj)
    return obj


def remove_probe_object(obj):
    me = obj.data
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(me)


# ==================================================================== Cycles
def cycles_bake(scene, baked, visible, distance, settings):
    """Bake AO into a temporary corner attribute of each object in `baked`; returns ({name: float64 corner AO}, info).
    Everything it changes on the scene (engine, Cycles settings, world, hide_render, selection, active object / colour)
    is restored, and the temporary attribute and world are removed."""
    vl = bpy.context.view_layer
    saved = {"engine": scene.render.engine, "world": scene.world, "active": vl.objects.active,
             "hide_render": {o.name: o.hide_render for o in scene.objects},
             "selected": [o.name for o in vl.objects if o.select_get()]}
    cy = scene.cycles
    cy_keys = ("device", "samples", "seed", "use_animated_seed", "use_adaptive_sampling", "use_denoising")
    saved_cy = {k: getattr(cy, k) for k in cy_keys}
    world = bpy.data.worlds.new("_padok_ao_world")
    active_colour = {}
    try:
        scene.render.engine = "CYCLES"
        cy.device = settings["device"]
        cy.samples = int(settings["samples"])
        cy.seed = int(settings["seed"])
        cy.use_animated_seed = False
        cy.use_adaptive_sampling = bool(settings["adaptive_sampling"])
        cy.use_denoising = bool(settings["denoising"])
        world.light_settings.distance = float(distance)
        scene.world = world
        names = set(visible)
        for o in scene.objects:
            o.hide_render = o.name not in names
        for o in vl.objects:
            o.select_set(False)
        for o in baked:
            me = o.data
            active_colour[o.name] = me.color_attributes.active_color_name
            ca = me.color_attributes.get(BAKE_ATTR) or me.color_attributes.new(BAKE_ATTR, "FLOAT_COLOR", "CORNER")
            me.color_attributes.active_color = ca
            o.select_set(True)
        vl.objects.active = baked[0]
        res = bpy.ops.object.bake(type="AO", target="VERTEX_COLORS")
        if "FINISHED" not in res:
            raise RuntimeError(f"Cycles AO bake returned {res}")
        out = {}
        for o in baked:
            me = o.data
            a = np.empty(len(me.loops) * 4, np.float32)
            me.color_attributes[BAKE_ATTR].data.foreach_get("color", a)
            out[o.name] = a.reshape(-1, 4)[:, 0].astype(np.float64)
        info = {"sampling_pattern": cy.sampling_pattern, "threads_mode": scene.render.threads_mode,
                "threads": scene.render.threads}
        return out, info
    finally:
        for o in baked:
            me = o.data
            ca = me.color_attributes.get(BAKE_ATTR)
            if ca is not None:
                me.color_attributes.remove(ca)
            prev = active_colour.get(o.name)
            if prev and me.color_attributes.get(prev) is not None:
                me.color_attributes.active_color = me.color_attributes[prev]
        scene.world = saved["world"]
        bpy.data.worlds.remove(world)
        scene.render.engine = saved["engine"]
        for k, v in saved_cy.items():
            setattr(cy, k, v)
        for o in scene.objects:
            if o.name in saved["hide_render"]:
                o.hide_render = saved["hide_render"][o.name]
        for o in vl.objects:
            o.select_set(o.name in saved["selected"])
        vl.objects.active = saved["active"]


# ==================================================================== clusters (region-split corners, mirror)
def mirror_corner_pairs(s, mirror, tol, normal_deg):
    """(corner, its mirror corner) pairs of Surf s: the corner at the mirror image of its vertex (exact match, else the
    nearest vertex within `tol`, s's units) whose normal is closest to the mirrored normal, if within normal_deg.
    Returns (c, c_mirror, info)."""
    pos_id, mir_id = row_ids(s.V, s.V * mirror)  # mirror halves are exact negations (float32 in the mesh)
    first_at = {}
    for v, p in enumerate(pos_id.tolist()):
        first_at.setdefault(p, v)
    mv = np.array([first_at.get(p, -1) for p in mir_id.tolist()], dtype=np.int64)
    miss = np.nonzero(mv < 0)[0]
    approx = 0
    if len(miss):
        kd = kdtree.KDTree(len(s.V))
        for i, v in enumerate(s.V):
            kd.insert(v, i)
        kd.balance()
        for v in miss:
            co, j, d = kd.find(s.V[v] * mirror)
            if j is not None and d <= tol:
                mv[v] = j
                approx += 1
    cpos = pos_id[s.loop_v]
    c_idx = np.nonzero(mv[s.loop_v] >= 0)[0]
    target_pos = pos_id[mv[s.loop_v[c_idx]]]
    order = np.argsort(cpos, kind="stable")
    sp = cpos[order]
    lo = np.searchsorted(sp, target_pos, "left")
    hi = np.searchsorted(sp, target_pos, "right")
    cnt = hi - lo
    rep_c = np.repeat(c_idx, cnt)
    rep_k = order[np.repeat(lo, cnt) + (np.arange(cnt.sum()) - np.repeat(np.cumsum(cnt) - cnt, cnt))]
    dots = np.einsum("ij,ij->i", s.CN[rep_c] * mirror, s.CN[rep_k])
    srt = np.lexsort((-dots, rep_c))  # best candidate per corner: (corner, -dot) order, first of each corner
    first = np.r_[True, rep_c[srt][1:] != rep_c[srt][:-1]] if len(srt) else np.zeros(0, bool)
    best = srt[first]
    ok = dots[best] >= math.cos(math.radians(normal_deg))
    info = {"vertices_without_mirror": int((mv < 0).sum()), "mirror_by_tolerance": approx,
            "corners_without_mirror_corner": int(len(s.loop_v) - ok.sum())}
    return rep_c[best][ok], rep_k[best][ok], info


def contact_weld_pairs(s, contact, tol, normal_deg):
    """W3 polish: corner pairs across a face-to-face joint - corners of CONTACT vertices (stage 1) of different shells
    that lie within `tol` (s's units) of each other with normals within normal_deg. Each side's seam fill takes the AO
    of a probe ~1 mm on ITS side of the joint; two single Cycles points 2 mm apart differ by sampling noise (~0.1-0.2
    at the FW footplates' butt joint), which printed a step across one coincident pair of rings. Returns (ca, cb)."""
    idx = np.nonzero(np.asarray(contact, dtype=bool))[0]
    if len(idx) < 2:
        return np.zeros(0, np.int64), np.zeros(0, np.int64)
    kd = kdtree.KDTree(len(idx))
    for k, v in enumerate(idx):
        kd.insert(s.V[v], k)
    kd.balance()
    cos_w = math.cos(math.radians(normal_deg))
    ca, cb = [], []
    for v in idx:
        for _co, k, _d in kd.find_range(s.V[v], tol):
            w = int(idx[k])
            if w <= v or s.shell[w] == s.shell[v]:
                continue
            for x in s.corners_of(v):
                for y in s.corners_of(w):
                    if float(np.dot(s.CN[x], s.CN[y])) >= cos_w:
                        ca.append(int(x))
                        cb.append(int(y))
    return np.array(ca, np.int64), np.array(cb, np.int64)


def corner_clusters(s, s_per_mm, settings, mirror=MIRROR_BLENDER, contact=None):
    """Cluster label per corner of Surf s: corners at one position whose normals agree within cluster_normal_deg,
    united with their mirror corners (mirror_corner_pairs) and, with a `contact` vertex mask, the corner pairs welded
    across face-to-face joints (contact_weld_pairs). Returns (labels, info)."""
    cos_c = math.cos(math.radians(settings["cluster_normal_deg"]))
    pos_id = row_ids(s.V)[0]
    ia, ib = group_pairs(pos_id[s.loop_v])
    keep = np.einsum("ij,ij->i", s.CN[ia], s.CN[ib]) >= cos_c
    ma, mb, info = mirror_corner_pairs(s, mirror, settings["mirror_tol_mm"] * s_per_mm, settings["mirror_normal_deg"])
    wa = wb = np.zeros(0, np.int64)
    if contact is not None and float(settings.get("contact_weld_mm", 0.0)) > 0.0:
        wa, wb = contact_weld_pairs(s, contact, float(settings["contact_weld_mm"]) * s_per_mm,
                                    float(settings.get("contact_weld_normal_deg", 10.0)))
        info["contact_weld_pairs"] = int(len(wa))
    labels = components(len(s.loop_v), np.concatenate([ia[keep], ma, wa]), np.concatenate([ib[keep], mb, wb]))
    info["clusters"] = int(len(np.unique(labels)))
    return labels, info


def cluster_mean(values, labels):
    sums = np.bincount(labels, weights=values, minlength=len(values))
    cnt = np.bincount(labels, minlength=len(values))
    return sums[labels] / cnt[labels]


# ==================================================================== seams
def straddling_edges(s, buried):
    """(visible vertex, buried vertex) per triangle edge with one end buried."""
    E = s.tri_edges()
    m = buried[E[:, 0]] != buried[E[:, 1]]
    E = E[m]
    vis = np.where(buried[E[:, 0]], E[:, 1], E[:, 0])
    bur = np.where(buried[E[:, 0]], E[:, 0], E[:, 1])
    return vis, bur


def seam_points(s, vis, bur, soup, s_per_mm, settings):
    """Seam probe point + normal per straddling edge, and its fraction along v -> b. Returns (Q, NQ, fq, stats)."""
    own = soup.global_shell(s)
    eps = settings["parity_eps_mm"] * s_per_mm
    f = np.empty(len(vis))
    how = {"entry": 0, "exit": 0, "at_b": 0}
    for k in range(len(vis)):
        f[k], h = seam_fraction(soup, s.V[vis[k]], s.V[bur[k]], int(own[vis[k]]), eps)
        how[h] += 1
    L = np.linalg.norm(s.V[bur] - s.V[vis], axis=1)
    fq = np.maximum(0.0, f - settings["seam_backoff_mm"] * s_per_mm / np.maximum(L, 1e-30))
    Q = s.V[vis] + fq[:, None] * (s.V[bur] - s.V[vis])
    NQ = s.VN[vis] * (1.0 - fq[:, None]) + s.VN[bur] * fq[:, None]
    NQ = NQ / np.maximum(np.linalg.norm(NQ, axis=1), 1e-30)[:, None]
    stats = {"straddling_edges": int(len(vis)), "seam_found_by": how,
             "edge_len_mm_max": round(float(L.max() / s_per_mm), 1) if len(L) else 0.0,
             "visible_fraction_median": round(float(np.median(fq)), 3) if len(fq) else None}
    return Q, NQ, fq, stats


def seam_fill(s, ao, vis, bur, fq, ao_seam, settings, floor=None):
    """Corner AO with each buried vertex replaced: b = v + (seam - v) / f per straddling edge, clamped, averaged.
    `floor` (per vertex of s, optional): the lowest value a filled vertex may take (W3 pack: contact vertices keep
    contact_floor - the linear extrapolation drove the rear wing's flap tips on the endplates to 0.00, black)."""
    vao = s.vertex_mean(ao)
    small = fq < settings["seam_min_fraction"]
    lo = 0.0 if floor is None else np.asarray(floor, dtype=np.float64)[bur]
    val = np.clip(vao[vis] + (ao_seam - vao[vis]) / np.where(small, 1.0, np.maximum(fq, 1e-9)), lo, 1.0)
    acc = np.zeros(len(s.V))
    cnt = np.zeros(len(s.V))
    np.add.at(acc, bur, val)
    np.add.at(cnt, bur, 1.0)
    filled = cnt > 0
    vv = acc / np.maximum(cnt, 1.0)
    return np.where(filled[s.loop_v], vv[s.loop_v], ao), int(filled.sum())


# ==================================================================== LOD transfer
def barycentric(P, A, B, C):
    """Barycentric weights of points P on triangles (A, B, C), clamped into the triangle."""
    v0, v1, v2 = B - A, C - A, P - A
    d00 = np.einsum("ij,ij->i", v0, v0)
    d01 = np.einsum("ij,ij->i", v0, v1)
    d11 = np.einsum("ij,ij->i", v1, v1)
    d20 = np.einsum("ij,ij->i", v2, v0)
    d21 = np.einsum("ij,ij->i", v2, v1)
    den = np.maximum(d00 * d11 - d01 * d01, 1e-300)
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    W = np.clip(np.stack([1.0 - v - w, v, w], axis=1), 0.0, 1.0)
    return W / np.maximum(W.sum(axis=1), 1e-300)[:, None]


def sample_surface(soup, src_ao, P, N, s_per_mm, settings):
    """AO at points P (normals N) from the LOD0 surface a viewer sees there: a ray from transfer_ray_mm out along N
    back towards P (to transfer_ray_mm beyond it); its first hit, if it is a front face, is the surface seen from
    outside (a coarse LOD's wing slab takes the upper element's top, not the slot face beneath it). A back face first
    means the start was inside LOD0, so the ray starts 3x, then 6x as far out. Else the nearest soup surface point
    whose face normal agrees with N (dot >= transfer_normal_min; else the best-agreeing candidate). src_ao[si] = corner
    AO of soup.surfs[si]. Returns (values, distances in game units, mask of points that fell back to the best-agreeing
    candidate, mask of points sampled by the ray)."""
    slack = settings["transfer_slack_mm"] * s_per_mm
    back = settings["transfer_ray_mm"] * s_per_mm
    nmin = settings["transfer_normal_min"]
    tri_n = [s.FN for s in soup.surfs]
    n = len(P)
    tri = np.zeros(n, np.int64)
    pt = np.zeros((n, 3))
    dist = np.zeros(n)
    fb = np.zeros(n, bool)
    by_ray = np.zeros(n, bool)
    for i in range(n):
        p = Vector(P[i])
        if back > 0.0:
            nv = Vector(N[i])
            for k in (1.0, 3.0, 6.0):  # a back face first: the ray started inside LOD0 (a thinner coarse LOD), go out
                off = back * k
                loc, nrm, idx, d = soup.tree.ray_cast(p + nv * off, -nv, off + back)
                if loc is None or nrm.dot(nv) > 0.0:
                    break
            if loc is not None and nrm.dot(nv) > 0.0:
                tri[i], pt[i], dist[i], by_ray[i] = idx, tuple(loc), abs(d - off), True
                continue
        loc0, _, idx0, d0 = soup.tree.find_nearest(p)
        hits = soup.tree.find_nearest_range(p, d0 + slack) or [(loc0, None, idx0, d0)]
        H_idx = np.fromiter((h[2] for h in hits), np.int64, len(hits))
        H_d = np.fromiter((h[3] for h in hits), np.float64, len(hits))
        H_n = np.array([tri_n[soup.tri_surf[k]][soup.tri_local[k]] for k in H_idx])
        dots = H_n @ N[i]
        ok = dots >= nmin
        if ok.any():
            k = int(np.flatnonzero(ok)[np.argmin(H_d[ok])])
        else:
            k = int(np.argmax(dots))
            fb[i] = True
        tri[i], pt[i], dist[i] = H_idx[k], tuple(hits[k][0]), H_d[k]
    out = np.ones(n)
    si = soup.tri_surf[tri]
    lt = soup.tri_local[tri]
    for s_i, s in enumerate(soup.surfs):
        m = si == s_i
        if not m.any():
            continue
        P3 = s.V[s.tri_verts[lt[m]]]
        W = barycentric(pt[m], P3[:, 0], P3[:, 1], P3[:, 2])
        out[m] = (W * src_ao[s_i][s.tri_loops[lt[m]]]).sum(axis=1)
    return out, dist, fb, by_ray


def transfer_corners(tgt, soup, src_ao, s_per_mm, settings):
    """AO per corner of `tgt`: one query per (vertex, distinct corner normal)."""
    key = np.round(tgt.CN * 1e6).astype(np.int64)
    uniq, inv = np.unique(np.c_[tgt.loop_v, key], axis=0, return_inverse=True)
    inv = inv.ravel()
    first = np.zeros(len(uniq), np.int64)
    first[inv[::-1]] = np.arange(len(inv))[::-1]
    vals, dist, fb, by_ray = sample_surface(soup, src_ao, tgt.V[tgt.loop_v[first]], tgt.CN[first], s_per_mm, settings)
    stats = {"queries": int(len(uniq)), "by_ray": int(by_ray.sum()),
             "dist_mm_p50": round(float(np.median(dist) / s_per_mm), 2),
             "dist_mm_p95": round(float(np.percentile(dist, 95) / s_per_mm), 2),
             "dist_mm_max": round(float(dist.max() / s_per_mm), 2), "normal_fallback": int(fb.sum())}
    return vals[inv], stats, dist[inv] / s_per_mm


def surface_samples(s, n, seed):
    """n points area-uniform on the triangles of Surf s (fixed seed): (triangle, barycentric, points, normals)."""
    P3 = s.V[s.tri_verts]
    a = 0.5 * np.linalg.norm(np.cross(P3[:, 1] - P3[:, 0], P3[:, 2] - P3[:, 0]), axis=1)
    rng = np.random.default_rng(seed)
    tri = rng.choice(len(a), size=n, p=a / a.sum())
    r1, r2 = np.sqrt(rng.random(n)), rng.random(n)
    bc = np.stack([1.0 - r1, r1 * (1.0 - r2), r1 * r2], axis=1)
    return tri, bc, (P3[tri] * bc[:, :, None]).sum(axis=1), s.FN[tri]


def fit_corner_values(s, labels, prior, tri, bc, ref, lam_rel, iters=400, tol=1e-7):
    """Least-squares vertex AO for a coarse LOD: one unknown per corner cluster (labels), chosen so that the rendered
    interpolation at the surface samples (triangle tri, barycentric bc) matches `ref` (the LOD0 AO seen there), plus a
    weak pull towards `prior` (per corner) so clusters no visible sample touches keep their point-sampled value:
        min |A u - ref|^2 + lam |u - u0|^2,   lam = lam_rel x samples / clusters.
    Preconditioned conjugate gradients on the normal equations, all in numpy (deterministic). Returns corner values."""
    uniq, cl = np.unique(labels, return_inverse=True)
    cl = cl.ravel()
    C = len(uniq)
    u0 = np.bincount(cl, weights=prior, minlength=C) / np.maximum(np.bincount(cl, minlength=C), 1)
    cols = cl[s.tri_loops[tri]].ravel()
    vals = bc.ravel()
    lam = lam_rel * len(ref) / max(C, 1)

    def A(u):
        return (vals * u[cols]).reshape(-1, 3).sum(axis=1)

    def At(r):
        return np.bincount(cols, weights=vals * np.repeat(r, 3), minlength=C)

    diag = np.bincount(cols, weights=vals * vals, minlength=C) + lam
    b = At(ref) + lam * u0
    u = u0.copy()
    r = b - (At(A(u)) + lam * u)
    z = r / diag
    p = z.copy()
    rz = float(r @ z)
    bn = float(np.linalg.norm(b)) or 1.0
    k = 0
    for k in range(iters):
        if float(np.linalg.norm(r)) <= tol * bn:
            break
        q = At(A(p)) + lam * p
        alpha = rz / float(p @ q)
        u += alpha * p
        r -= alpha * q
        z = r / diag
        rz_new = float(r @ z)
        p = z + (rz_new / rz) * p
        rz = rz_new
    res0 = float(np.sqrt(np.mean((A(u0) - ref) ** 2)))
    res1 = float(np.sqrt(np.mean((A(np.clip(u, 0.0, 1.0)) - ref) ** 2)))
    return np.clip(u, 0.0, 1.0)[cl], {"samples": int(len(ref)), "clusters": int(C), "cg_iterations": int(k),
                                      "rms_point_sampled": round(res0, 4), "rms_fitted": round(res1, 4)}


# ==================================================================== orchestration
def quantise(a, q):
    return np.round(np.clip(a, 0.0, 1.0) * q) / q


MOVING_PARTS = (reg.PART["fw_flap_l"], reg.PART["fw_flap_r"], reg.PART["rw_flap"])


def corner_parts(obj, attr="padok"):
    """The part id per corner (the `padok` attribute's B channel x 8, export.colour_data); None without it."""
    ca = obj.data.color_attributes.get(attr) if obj is not None else None
    if ca is None:
        return None
    col = np.empty(len(obj.data.loops) * 4, np.float32)
    ca.data.foreach_get("color", col)
    return np.rint(col.reshape(-1, 4)[:, 2].astype(np.float64) * 8.0).astype(np.int64)


def aero_cap_corners(s, parts, tol, dot_max):
    """Stage 4b: the corners of the aero split caps of one node (bool per corner): every triangle of a moving flap
    (part 1-3) whose centroid lies within `tol` of a fixed triangle (any other part) facing it (dot of the face
    normals <= dot_max), and every such fixed triangle (by its own centroid against the moving ones). The generator
    builds both sides of a split from one ring with the same ladder cap, so the pairs coincide exactly; skin faces
    never face each other at zero distance. Deterministic (BVH nearest point)."""
    cap = np.zeros(len(s.loop_v), bool)
    if parts is None or not len(s.tri_loops):
        return cap
    tri_part = parts[s.tri_loops[:, 0]]
    moving = np.isin(tri_part, MOVING_PARTS)
    if not moving.any() or moving.all():
        return cap
    P = s.V[s.tri_verts]
    C = P.mean(axis=1)
    hit = np.zeros(len(s.tri_loops), bool)
    for own, other in ((moving, ~moving), (~moving, moving)):
        idx = np.flatnonzero(other)
        tree = bvhtree.BVHTree.FromPolygons(s.V.tolist(), s.tri_verts[idx].tolist(), all_triangles=True)
        for t in np.flatnonzero(own):
            loc, _n, k, d = tree.find_nearest(Vector(C[t].tolist()), tol)
            if loc is not None and float(np.dot(s.FN[t], s.FN[idx[k]])) <= dot_max:
                hit[t] = True
    cap[s.tri_loops[hit].ravel()] = True
    return cap


def fill_caps(s, a, cap):
    """Stage 4b: each aero cap (the connected cap triangles of one shell's end face) takes one AO, the mean over its
    ring vertices of their other corners' AO (the skin round the split): an end face in the open is shaded about like
    the skin it closes, evenly. Per vertex instead, a ring vertex on a flap's slot side (the skin there faces el1 10 mm
    away, ~0.05) printed a dark band along the face's edge. A cap with no skin corner keeps its own values."""
    if not cap.any():
        return a
    out = a.copy()
    v = s.loop_v
    skin = ~cap
    tot = np.bincount(v[skin], weights=a[skin], minlength=len(s.V))
    cnt = np.bincount(v[skin], minlength=len(s.V))
    tv = s.tri_verts[cap[s.tri_loops].all(axis=1)]
    lab = components(len(s.V), np.r_[tv[:, 0], tv[:, 0]], np.r_[tv[:, 1], tv[:, 2]])
    ring = np.unique(tv)
    ring = ring[cnt[ring] > 0]
    cap_tot = np.bincount(lab[ring], weights=tot[ring] / cnt[ring], minlength=len(s.V))
    cap_cnt = np.bincount(lab[ring], minlength=len(s.V))
    k = lab[v[cap]]
    out[cap] = np.where(cap_cnt[k] > 0, cap_tot[k] / np.maximum(cap_cnt[k], 1), a[cap])
    return out


def halo_footprint_vertices(s, s_column, surfs_rest, buried, st, mm):
    """Stage 6b: the vertices of receiver Surf `s` that only the halo column covers: buried at stage 1 (`buried`), inside
    one of `s_column`'s closed shells (stage-1 parity, the same outward nudge) or on it (within contact_mm), and neither
    inside nor on any shell of `surfs_rest` (every other burying Surf, `s` included: its own shell is skipped as in
    stage 1). Closed over vertex copies (every vertex at a footprint position) and mirror images, so the fill stays
    symmetric. Only buried vertices in the column's bounding box (grown by the nudge and contact distances) are tested.
    Returns (bool per vertex, the mirror vertex map or None when the footprint is empty)."""
    out = np.zeros(len(s.V), bool)
    if not len(s.V) or not len(s_column.tri_verts):
        return out, None
    eps = st["parity_eps_mm"] * mm
    tol = float(st["contact_mm"]) * mm
    grow = (st["burial_offset_mm"] + st["contact_mm"]) * mm + eps
    lo, hi = s_column.V.min(axis=0) - grow, s_column.V.max(axis=0) + grow
    idx = np.flatnonzero(np.all((s.V >= lo) & (s.V <= hi), axis=1) & buried)
    if not len(idx):
        return out, None
    P = s.V[idx] + (st["burial_offset_mm"] * mm) * s.VN[idx]
    soup_column = Soup([s_column])
    none = np.full(len(idx), -1, dtype=np.int64)  # `s` is not in this soup: every column shell counts
    inside, _ = buried_points(soup_column, P, none, eps)
    covered = idx[inside | contact_points(soup_column, s.V[idx], none, tol)]
    if len(covered):
        soup_rest = Soup(surfs_rest)
        own = soup_rest.global_shell(s)
        k = np.searchsorted(idx, covered)
        other, _ = buried_points(soup_rest, P[k], own[covered], eps)
        other |= contact_points(soup_rest, s.V[covered], own[covered], tol)
        out[covered[~other]] = True
    if not out.any():
        return out, None
    pos_id = row_ids(s.V)[0]
    out = np.isin(pos_id, pos_id[out])
    mv = mirror_vertex_map(s.V, MIRROR_BLENDER, st["mirror_tol_mm"] * mm)
    has = mv >= 0
    out[has] |= out[mv[has]]
    return out, mv


def fill_footprint(s, a, foot, buried, mirror_map):
    """Stage 6b: each connected footprint (`foot` vertices joined by triangle edges) takes one AO, the mean over its ring
    (the visible, unburied vertices that share a triangle with it) of their vertex-mean AO; a vertex and its mirror
    image (`mirror_map`, -1 = none) then take the mean of their two values, so the result is exactly symmetric. A
    footprint without a ring vertex keeps its values. Returns (corner values, stats)."""
    v = s.loop_v
    tv = s.tri_verts
    pairs = [(0, 1), (1, 2), (2, 0)]
    edges = np.concatenate([tv[foot[tv[:, i]] & foot[tv[:, j]]][:, [i, j]] for i, j in pairs] + [np.zeros((0, 2), np.int64)])
    lab = components(len(s.V), edges[:, 0], edges[:, 1])
    ring = [np.zeros((0, 2), np.int64)]
    for i in range(3):
        for j in range(3):
            if i != j:
                m = foot[tv[:, i]] & ~foot[tv[:, j]] & ~buried[tv[:, j]]
                ring.append(np.stack([lab[tv[m, i]], tv[m, j]], axis=1))
    ring = np.unique(np.concatenate(ring), axis=0)
    vmean = s.vertex_mean(a)
    tot = np.bincount(ring[:, 0], weights=vmean[ring[:, 1]], minlength=len(s.V))
    cnt = np.bincount(ring[:, 0], minlength=len(s.V))
    filled = foot & (cnt[lab] > 0)
    value = np.where(filled, tot[lab] / np.maximum(cnt[lab], 1), 0.0)
    twin = filled & (mirror_map >= 0)
    twin[twin] &= filled[mirror_map[twin]]
    value[twin] = 0.5 * (value[twin] + value[mirror_map[twin]])
    out = a.copy()
    fc = filled[v]
    out[fc] = value[v[fc]]
    stats = {"vertices": int(foot.sum()), "filled_vertices": int(filled.sum()), "corners": int(fc.sum()),
             "footprints": int(len(np.unique(lab[foot]))), "ring_vertices": int(len(np.unique(ring[:, 1]))),
             "before": _stats(a[fc]), "after": _stats(out[fc])}
    return out, stats


def _stats(a):
    if not len(a):
        return {}
    return {"mean": round(float(a.mean()), 4), "p5": round(float(np.percentile(a, 5)), 4),
            "p50": round(float(np.percentile(a, 50)), 4), "min": round(float(a.min()), 4)}


def long_visible_edges(s, buried, min_len):
    """Polygon edges longer than min_len (s's units) with both ends visible: (E, 2), lengths, bends (deg)."""
    t = poly_edge_table(s)
    m = (t["len"] > min_len) & ~buried[t["a"]] & ~buried[t["b"]]
    return np.stack([t["a"][m], t["b"][m]], axis=1), t["len"][m], t["bend"][m]


# ==================================================================== AO edge splits (MeshData, before the scene)
def poly_edge_table(s):
    """Manifold POLYGON edges of Surf s (what the generator lofts and the split pass cuts; not a quad's diagonal):
    sorted (a, b), the two faces, per face the corner indices at a and b, the length and the BEND - the larger, over
    the two faces, of the angle between that face's corner normals at a and at b. A bend of ~0 means the shading
    normal does not turn along the edge: a flat panel (lead decision W7); a crease ACROSS the edge (split normals)
    does not count. Edges used by other than two faces (none in a closed shell) are left out."""
    n = len(s.loop_v)
    ends = np.repeat(s.poly_start + s.poly_len, s.poly_len)
    nxt = np.arange(n) + 1
    nxt = np.where(nxt == ends, np.repeat(s.poly_start, s.poly_len), nxt)
    cf = np.repeat(np.arange(len(s.poly_len)), s.poly_len)
    u, w = s.loop_v, s.loop_v[nxt]
    lo, hi = np.minimum(u, w), np.maximum(u, w)
    here = np.arange(n)
    c_lo = np.where(u < w, here, nxt)
    c_hi = np.where(u < w, nxt, here)
    order = np.lexsort((cf, hi, lo))
    lo, hi, f_s, c_lo, c_hi = lo[order], hi[order], cf[order], c_lo[order], c_hi[order]
    new_key = np.r_[True, (lo[1:] != lo[:-1]) | (hi[1:] != hi[:-1])]
    first = np.flatnonzero(new_key)
    cnt = np.diff(np.r_[first, len(lo)])
    f0 = first[cnt == 2]
    t = {"a": lo[f0], "b": hi[f0], "f1": f_s[f0], "f2": f_s[f0 + 1], "ca1": c_lo[f0], "cb1": c_hi[f0],
         "ca2": c_lo[f0 + 1], "cb2": c_hi[f0 + 1]}
    t["len"] = np.linalg.norm(s.V[t["b"]] - s.V[t["a"]], axis=1)
    cos = np.minimum(np.einsum("ij,ij->i", s.CN[t["ca1"]], s.CN[t["cb1"]]),
                     np.einsum("ij,ij->i", s.CN[t["ca2"]], s.CN[t["cb2"]]))
    t["bend"] = np.degrees(np.arccos(np.clip(cos, -1.0, 1.0)))
    return t


def split_edges(md, edges):
    """Split each (a, b) of `edges` at its midpoint in every face that uses it (+1 triangle per edge and face).
    - a face with one split edge (a triangle or a convex quad) becomes a fan of triangles from the midpoint;
    - a quad with its two OPPOSITE edges split becomes two quads (a loop cut: no sliver diagonals on long strips).
    Any other combination raises. Faces keep their index where possible (the first piece), the rest are appended;
    region / flag / part / src follow the face, UVs are interpolated and custom normals renormalised (NaN, i.e.
    angle-based, stays NaN). The shell stays closed: both faces of an edge get the same new vertex. Returns the number
    of triangles added."""
    if not len(edges):
        return 0
    before = md.tri_count()
    starts = md._corner_starts()
    where = {}
    for fi, f in enumerate(md.faces):
        n = len(f)
        for k in range(n):
            where[(f[k], f[(k + 1) % n])] = (fi, k)
    base = len(md.v)
    new_pts = []
    face_split = {}
    for a, b in edges:
        m = base + len(new_pts)
        new_pts.append(0.5 * (md.v[a] + md.v[b]))
        for u, w in ((a, b), (b, a)):
            fi, k = where[(u, w)]
            face_split.setdefault(fi, []).append((k, m))
    for fi, sp in face_split.items():
        n = len(md.faces[fi])
        ks = sorted(k for k, _ in sp)
        if n > 4 or len(sp) > 2 or (len(sp) == 2 and not (n == 4 and ks[1] - ks[0] == 2)):
            raise ValueError(f"face {fi} ({n} corners): splits at edges {ks} (one edge, or two opposite quad edges)")
    faces, c1, c2 = [], [], []
    extra, e1, e2, esrc = [], [], [], []
    for fi, f in enumerate(md.faces):
        n = len(f)
        s0 = int(starts[fi])
        if fi not in face_split:
            faces.append(f)
            c1.extend(range(s0, s0 + n))
            c2.extend([-1] * n)
            continue
        sp = sorted(face_split[fi])
        k, m = sp[0]
        p = [f[(k + i) % n] for i in range(n)]
        pc = [s0 + (k + i) % n for i in range(n)]
        # pieces as corner specs: an index into p, or ("m", i, j) / ("n", i, j) = the midpoint between p[i] and p[j]
        if len(sp) == 1:  # fan from m (between p0 and p1): (m, p1, p2), (m, p2, p3) ..., (m, p_last, p0)
            mids = {"m": (m, 0, 1)}
            pieces = [("m", 1, 2)] + [("m", i, i + 1) for i in range(2, n - 1)] + [("m", n - 1, 0)]
        else:  # quad loop cut: m on p0-p1, n on p2-p3 -> (p0, m, n, p3) and (m, p1, p2, n)
            mids = {"m": (m, 0, 1), "n": (sp[1][1], 2, 3)}
            pieces = [(0, "m", "n", 3), ("m", 1, 2, "n")]
        for ti, piece in enumerate(pieces):
            vs, s1, s2 = [], [], []
            for q in piece:
                if isinstance(q, str):
                    vid, i, j = mids[q]
                    vs.append(vid)
                    s1.append(pc[i])
                    s2.append(pc[j])
                else:
                    vs.append(p[q])
                    s1.append(pc[q])
                    s2.append(-1)
            if ti == 0:
                faces.append(tuple(vs))
                c1.extend(s1)
                c2.extend(s2)
            else:
                extra.append(tuple(vs))
                e1.extend(s1)
                e2.extend(s2)
                esrc.append(fi)
    esrc = np.array(esrc, dtype=np.int64)
    c1 = np.array(c1 + e1, dtype=np.int64)
    c2 = np.array(c2 + e2, dtype=np.int64)
    mid = c2 >= 0

    def corner_data(arr, normalise):
        out = arr[c1].copy()
        out[mid] = 0.5 * (arr[c1[mid]] + arr[c2[mid]])
        if normalise:
            ln = np.linalg.norm(out[mid], axis=1)
            out[mid] = out[mid] / np.where(ln > 0, ln, np.nan)[:, None]
        return out

    md.faces = faces + extra
    md.v = np.vstack([md.v, np.array(new_pts)])
    md.region = np.concatenate([md.region, md.region[esrc]])
    md.flag = np.concatenate([md.flag, md.flag[esrc]])
    md.part = np.concatenate([md.part, md.part[esrc]])
    md.src = md.src + [md.src[i] for i in esrc.tolist()]
    if md.uv is not None:
        md.uv = corner_data(md.uv, False)
    if md.cn is not None:
        md.cn = corner_data(md.cn, True)
    return md.tri_count() - before


def split_candidates(md, s, buried, soup_occ, unit_per_mm, st, cache=None):
    """Polygon edges of one receiver (s = Surf.from_meshdata(md)) that the split pass may split, with the estimated AO
    error at the midpoint and a `bent` flag: longer than diag_edge_mm, both ends visible, both faces triangles or quads
    without a marks / number panel. bent = the normal turns more than split_flat_deg along the edge (not a flat panel,
    W7). `cache` ({endpoint positions: error}) carries the estimates across rounds: a split never changes the surface,
    so an edge that survives a round keeps its error. Returns dict of arrays."""
    t = poly_edge_table(s)
    a, b = t["a"], t["b"]
    panel = np.isin(md.flag, (reg.FLAG["marks"], reg.FLAG["number"]))
    ok = ((t["len"] > st["diag_edge_mm"] * unit_per_mm) & ~buried[a] & ~buried[b]
          & (s.poly_len[t["f1"]] <= 4) & (s.poly_len[t["f2"]] <= 4) & ~panel[t["f1"]] & ~panel[t["f2"]])
    idx = np.nonzero(ok)[0]
    out = {k: v[idx] for k, v in t.items()}
    out["bent"] = out["bend"] > st["split_flat_deg"]
    if not len(idx):
        out["err"] = np.zeros(0)
        return out

    def unit(X):
        return X / np.maximum(np.linalg.norm(X, axis=1), 1e-30)[:, None]

    cache = {} if cache is None else cache
    keys = [md.v[x].tobytes() + md.v[y].tobytes() for x, y in zip(out["a"], out["b"])]
    todo = np.array([k not in cache for k in keys], dtype=bool)
    if todo.any():
        ia, ib = out["a"][todo], out["b"][todo]
        na = s.CN[out["ca1"][todo]] + s.CN[out["ca2"][todo]]
        nb = s.CN[out["cb1"][todo]] + s.CN[out["cb2"][todo]]
        dirs = hemisphere_dirs(int(st["split_dirs"]), cosine=True)
        dist = st["distance_mm"] * unit_per_mm
        eps = 0.02 * unit_per_mm
        ea = ray_ao(soup_occ, md.v[ia], unit(na), dirs, dist, eps)
        eb = ray_ao(soup_occ, md.v[ib], unit(nb), dirs, dist, eps)
        em = ray_ao(soup_occ, 0.5 * (md.v[ia] + md.v[ib]), unit(na + nb), dirs, dist, eps)
        for k, e in zip([k for k, t_ in zip(keys, todo) if t_], (em - 0.5 * (ea + eb)).tolist()):
            cache[k] = e
    out["err"] = np.array([cache[k] for k in keys], dtype=np.float64)
    return out


def mirror_vertex_map(V, mirror, tol):
    """Index of each vertex's mirror image (exact float match first, then the nearest vertex within tol), -1 if none."""
    pos_id, mir_id = row_ids(V, V * mirror)
    first_at = {}
    for v, p in enumerate(pos_id.tolist()):
        first_at.setdefault(p, v)
    mv = np.array([first_at.get(p, -1) for p in mir_id.tolist()], dtype=np.int64)
    miss = np.nonzero(mv < 0)[0]
    if len(miss):
        kd = kdtree.KDTree(len(V))
        for i, v in enumerate(V):
            kd.insert(v, i)
        kd.balance()
        for v in miss:
            co, j, d = kd.find(V[v] * mirror)
            if j is not None and d <= tol:
                mv[v] = j
    return mv


def quad_opposite(face, e):
    """The edge (sorted pair) opposite `e` in a quad face, or None (not a quad, or e not in it)."""
    if len(face) != 4:
        return None
    for k in range(4):
        u, w = face[k], face[(k + 1) % 4]
        if (min(u, w), max(u, w)) == e:
            x, y = face[(k + 2) % 4], face[(k + 3) % 4]
            return (min(x, y), max(x, y))
    return None


def quad_warp(md, face):
    """Distance (md units) between the midpoints of a quad's two diagonals: 0 for a planar quad."""
    p = md.v[list(face)]
    return float(np.linalg.norm(0.5 * (p[0] + p[2]) - 0.5 * (p[1] + p[3])))


def split_groups(md, s, c, pick, mv, planar_tol, ring_max):
    """Split groups for one receiver (s = Surf.from_meshdata(md), c = split_candidates, pick = the candidates to split,
    mv = mirror vertex map). The split must not change the surface the validator measures: it slices a quad as the
    bilinear patch it stands for (validate_geom.slice_polys), so a WARPED quad may only be cut into two quads (a loop
    cut: the halves are sub-patches, exact), while a triangle or a planar quad (warp <= planar_tol) may take a fan
    (coplanar pieces, exact). A group therefore grows from the picked edge (first moved to the longest edge of its
    triangles, lepp) into a ring: across every quad whose opposite edge is also a candidate or which is warped, until it
    closes, ends in triangles or ends in a planar quad (fanned); plus the mirror of every ring edge. A ring that meets
    an n-gon or a marks / number panel, a face reached twice in a way no cut allows, a missing mirror edge, or a cost
    above ring_max triangles (a loop cut round a whole floor) blocks the group. Returns ([(tier, score, length, edges,
    face incidences)], {reason: blocked count})."""
    t = poly_edge_table(s)
    fidx = {(int(x), int(y)): i for i, (x, y) in enumerate(zip(t["a"], t["b"]))}
    cidx = {(int(x), int(y)): i for i, (x, y) in enumerate(zip(c["a"], c["b"]))}
    panel = np.isin(md.flag, (reg.FLAG["marks"], reg.FLAG["number"]))

    def faces_of(x):
        i = fidx[x]
        return int(t["f1"][i]), int(t["f2"][i])

    warped = {}

    def is_warped(f):
        if f not in warped:
            warped[f] = len(md.faces[f]) == 4 and quad_warp(md, md.faces[f]) > planar_tol
        return warped[f]

    def ring(e):
        out, seen, stack = [], {e}, [e]
        while stack:
            x = stack.pop()
            out.append(x)
            for f in faces_of(x):
                face = md.faces[f]
                if len(face) > 4 or panel[f]:
                    return None
                o = quad_opposite(face, x)
                if o is not None and o not in seen and (o in cidx or is_warped(f)):
                    seen.add(o)
                    stack.append(o)
        return out

    def lepp(e):
        """Longest-edge propagation (Rivara): while e sits in a triangle whose longest edge is longer and a candidate,
        move to that edge, so a triangle is only ever split across its longest edge (no sliver fans)."""
        for _ in range(64):
            nxt = None
            for f in faces_of(e):
                face = md.faces[f]
                if len(face) != 3:
                    continue
                es = [(min(face[k], face[(k + 1) % 3]), max(face[k], face[(k + 1) % 3])) for k in range(3)]
                lens = [float(np.linalg.norm(md.v[x[1]] - md.v[x[0]])) for x in es]
                k = int(np.argmax(lens))
                if es[k] != e and es[k] in cidx and lens[k] > float(t["len"][fidx[e]]) * (1.0 + 1e-9):
                    nxt = es[k]
                    break
            if nxt is None:
                return e
            e = nxt
        return e

    def mirror(e):
        ma, mb = int(mv[e[0]]), int(mv[e[1]])
        m = (min(ma, mb), max(ma, mb))
        return m if ma >= 0 and mb >= 0 and m in fidx else None

    def valid(edges):
        per_face = {}
        for x in edges:
            for f in faces_of(x):
                per_face.setdefault(f, []).append(x)
        for f, xs in per_face.items():
            face = md.faces[f]
            if len(face) == 4:
                cut = len(xs) == 2 and quad_opposite(face, xs[0]) == xs[1]
                if not (cut or (len(xs) == 1 and not is_warped(f))):
                    return None  # a warped quad takes a loop cut or nothing; a planar one a loop cut or a fan
            elif len(xs) != 1:
                return None
        return [f for f, xs in per_face.items() for _ in xs]

    out, done, blocked = [], set(), {"ngon_or_panel": 0, "no_mirror": 0, "no_valid_cut": 0, "ring_cost": 0}
    order = np.nonzero(pick)[0]
    for i in order[np.lexsort((-np.abs(c["err"][order]), -c["len"][order], ~c["bent"][order]))]:
        e = lepp((int(c["a"][i]), int(c["b"][i])))
        if e in done:
            continue
        r = ring(e)
        edges = fs = None
        why = "ngon_or_panel"
        if r is not None:
            mirrors = [mirror(x) for x in r]
            why = "no_mirror"
            if None not in mirrors:
                edges = sorted(set(r) | set(mirrors))
                fs = valid(edges)
                why = "no_valid_cut" if fs is None else ("ring_cost" if len(fs) > ring_max else "")
        if why:
            blocked[why] += 1
            done.update(edges or [e])
            continue
        done.update(edges)
        members = [cidx[x] for x in edges if x in cidx]
        picked = [j for j in members if pick[j]] or members or [int(i)]
        tier = 0 if any(bool(c["bent"][j]) for j in picked) else 1
        score = max(abs(float(c["err"][j])) for j in picked)
        out.append((tier, round(score, 6), round(float(t["len"][fidx[e]]), 3), edges, fs))
    return out, blocked


def split_long_edges(ctx, settings=None):
    """AO edge splits (lead decision W7: long-edge vertex AO is accepted only on flat panels). On the LOD0 receivers,
    every visible polygon edge longer than diag_edge_mm on a bent panel is split at its midpoint, with its ring (quad
    strips are loop-cut, split_groups) and the mirror of every ring edge (an edge without a splittable mirror is left
    alone: the car stays symmetric). Bent edges first, by estimated AO error in 0.1 bands, then longest first;
    flat-panel edges only from split_flat_err_min up and only in a round with no bent group left. One group per face per
    round, split_rounds rounds, within the triangle budget: the design's ao_edge_split_reserve capped by what
    lod0_tris_max leaves (settings["split_budget"] overrides; 0 measures only). Runs on ctx.nodes[0] (FIA mm) BEFORE the
    mesh checks and the scene, so the error comes from the deterministic ray estimator (ray_ao), not Cycles. Meshes
    change in place; returns the report."""
    st = dict(SETTINGS, **(settings or {}))
    t0, c0 = time.perf_counter(), time.process_time()
    nodes0 = ctx.nodes.get(0, {})
    rec = [n for n in RECEIVERS if n in nodes0]
    occ = [n for n in OCCLUDERS if n in nodes0]
    tyres = [n for n in TYRES_LOD0 if n in nodes0]
    bud = ctx.spec.d.get("budgets", {})
    cap = int(bud.get("lod0_tris_max", 75000))
    reserve = int(bud.get("lod0_breakdown", {}).get("ao_edge_split_reserve", 3000))
    before = int(sum(m.tri_count() for m in nodes0.values()))
    budget = max(0, min(reserve, cap - before)) if st.get("split_budget") is None else int(st["split_budget"])
    sym_tol = float(ctx.spec.d.get("acceptance", {}).get("mesh", {}).get("sym_tol_mm", 0.5))
    rep = {"tris_before": before, "cap": cap, "reserve": reserve, "budget": budget, "rounds": [], "by_part": {}}
    spent = 0
    remaining = None
    fixed = {n: Surf.from_meshdata(n, nodes0[n]) for n in occ + tyres}  # never split
    caches = {n: {} for n in rec}
    burial = {n: {} for n in rec}  # vertex position -> buried: splits never move a vertex, so only new ones are tested
    for _ in range(int(st["split_rounds"])):
        surf = dict(fixed, **{n: Surf.from_meshdata(n, nodes0[n]) for n in rec})
        soup_bur = Soup([surf[n] for n in rec + occ + tyres])
        soup_occ = Soup([surf[n] for n in rec + occ])
        groups = []  # (tier, score, length, node, [edges], [face incidences])
        n_cand, blocked = 0, {}
        for n in rec:
            md, s = nodes0[n], surf[n]
            keys = [v.tobytes() for v in s.V]
            new = np.array([k not in burial[n] for k in keys], dtype=bool)
            if new.any():
                idx = np.nonzero(new)[0]
                b_new, _ = buried_points(soup_bur, s.V[idx] + st["burial_offset_mm"] * s.VN[idx],
                                         soup_bur.global_shell(s)[idx], st["parity_eps_mm"])
                for i, b in zip(idx.tolist(), b_new.tolist()):
                    burial[n][keys[i]] = b
            buried = np.array([burial[n][k] for k in keys], dtype=bool)
            c = split_candidates(md, s, buried, soup_occ, 1.0, st, caches[n])
            # tier 0: every long edge on a bent panel (W7); tier 1: flat-panel edges whose midpoint AO is off by at
            # least split_flat_err_min, only with what tier 0 leaves of the budget
            pick = ((c["bent"] & (np.abs(c["err"]) >= st["split_err_min"]))
                    | (~c["bent"] & (np.abs(c["err"]) >= st["split_flat_err_min"])))
            n_cand += int(pick.sum())
            if not pick.any():
                continue
            g, u = split_groups(md, s, c, pick, mirror_vertex_map(md.v, MIRROR_FIA, sym_tol), st["split_planar_mm"],
                                st["split_ring_max"])
            for k, v in u.items():
                blocked[k] = blocked.get(k, 0) + v
            groups += [(t, sc, L, n, e, fs) for t, sc, L, e, fs in g]
        # the estimated error in 0.1 bands first (a short budget goes where the AO is worst), then the longest edge:
        # longest-edge bisection converges and never leaves the slivers that splitting a triangle's shorter edge does
        groups.sort(key=lambda g: (g[0], -math.floor(g[1] * 10.0), -g[2], g[3], g[4]))
        bent_groups = [g for g in groups if g[0] == 0]
        levels = [max(1.0, math.ceil(math.log2(max(g[2] / st["diag_edge_mm"], 1.0 + 1e-9)))) for g in bent_groups]
        remaining = {"bent_groups": len(bent_groups), "flat_groups": len(groups) - len(bent_groups),
                     "tris_this_round": sum(len(g[5]) for g in groups),
                     "bent_tris_to_finish_estimate": int(sum(len(g[5]) * (2 ** lv - 1)
                                                             for g, lv in zip(bent_groups, levels)))}
        chosen = {n: [] for n in rec}
        used = {n: set() for n in rec}
        cost = 0
        tiers = [0, 0]
        skipped = []
        for tier, score, length, n, edges, fs in groups:
            if tier == 1 and bent_groups:
                break  # flat-panel splits only once no bent group is left (they may not eat the bent edges' budget)
            if used[n].intersection(fs):
                skipped.append((tier, score, length, n, edges[:4], "face used"))
                continue  # one group per face per round; the next round measures the new faces
            if spent + cost + len(fs) > budget:
                skipped.append((tier, score, length, n, edges[:4], "budget"))
                continue
            chosen[n].extend(edges)
            used[n].update(fs)
            cost += len(fs)
            tiers[tier] += len(edges)
            for f in set(fs):
                part = nodes0[n].src[f]
                rep["by_part"][part] = rep["by_part"].get(part, 0) + fs.count(f)
        added = 0
        for n in rec:
            if chosen[n]:
                added += split_edges(nodes0[n], chosen[n])
        spent += added
        rep["rounds"].append({"candidates": n_cand, "blocked": blocked, **remaining,
                              "split_edges_bent_groups": tiers[0], "split_edges_flat_groups": tiers[1],
                              "tris_added": added, "worst_bent_err": bent_groups[0][1] if bent_groups else 0.0})
        if not added:
            break
        rep["skipped_last_round"] = [list(x) for x in skipped[:12]]
    rep["by_part"] = {k: rep["by_part"][k] for k in sorted(rep["by_part"])}  # triangles added per source part
    rep["tris_added"] = spent
    rep["tris_after"] = before + spent
    rep["left_after_last_round"] = remaining
    rep["timing"] = {"wall_s": round(time.perf_counter() - t0, 3), "cpu_s": round(time.process_time() - c0, 3)}
    return rep


def bake_scene(objects, s_per_mm, settings=None, log=print):
    """Compute COLOR_0.R for every node in `objects` ({name: bpy object}, the build's ctx.objects). Returns
    ({name: float32 corner AO}, {name: buried vertex mask}, report). Writes nothing to the nodes (write_ao does)."""
    st = dict(SETTINGS, **(settings or {}))
    scene = bpy.context.scene
    T = {}
    clock = [time.perf_counter(), time.process_time()]

    def lap(key):
        T[key] = {"wall_s": round(time.perf_counter() - clock[0], 3), "cpu_s": round(time.process_time() - clock[1], 3)}
        clock[0], clock[1] = time.perf_counter(), time.process_time()

    rec = [n for n in RECEIVERS if n in objects]
    occ = [n for n in OCCLUDERS if n in objects]
    tyres = [n for n in TYRES_LOD0 if n in objects]
    if not rec:
        raise RuntimeError("AO bake: no LOD0 receiver node in the scene")
    mm = s_per_mm  # game units per real mm
    surf = {n: Surf.from_object(n, objects[n]) for n in rec + occ + tyres}
    soup_bur = Soup([surf[n] for n in rec + occ + tyres])  # what hides a vertex
    lap("snapshot")
    # ---- 1. buried vertices
    buried, ties, contact, flush = {}, {}, {}, {}
    for n in rec:
        s = surf[n]
        buried[n], ties[n] = buried_points(soup_bur, s.V + (st["burial_offset_mm"] * mm) * s.VN,
                                           soup_bur.global_shell(s), st["parity_eps_mm"] * mm)
        # W3 polish (realism r3 major 'footplate AO step at Y 750'): where two shells meet face to face (the FW
        # footplates' butt joint overlaps 0.3 mm; flap tips on an endplate; plinths on a deck) a vertex ON the joint
        # passes the outward-nudge test, yet Cycles shades it at its own position - inside or on the other shell - so
        # its corners baked 0.0-0.03 beside 0.9 (build/w2: the dark crescent at the footplate joint). Such contact
        # vertices (within contact_mm of another shell's surface) are buried as well, so the seam fill
        # gives them the AO just outside the joint (stage 4), like any other buried vertex. A distance test, not a
        # parity one: on a butt joint the two shells' faces are coplanar / co-surface, and a parity ray that leaves
        # one shell through such a face reports only one of the two coincident hits
        ci = float(st.get("contact_mm", 0.0))
        if ci > 0.0:
            # W3 pack: a flush, co-surface joint (the nose | tub ring at X 980) is not a contact - joint_points
            con, fl = joint_points(soup_bur, s, soup_bur.global_shell(s), ci * mm,
                                   float(st.get("flush_mm", 0.01)) * mm, float(st.get("flush_normal_deg", 30.0)))
            contact[n] = con & ~buried[n]
            flush[n] = fl & ~buried[n]
            buried[n] = buried[n] | con
    lap("burial")
    # ---- 6b (masks now, the fill after stage 6): the skin only the halo column covers
    foot = {}
    if st.get("halo_footprint") and HALO_COLUMN in rec:
        rest = [surf[n] for n in rec + occ + tyres if n != HALO_COLUMN]
        for n in rec:
            if n != HALO_COLUMN:
                foot[n] = halo_footprint_vertices(surf[n], surf[HALO_COLUMN], rest, buried[n], st, mm)
        lap("footprint")
    # ---- 2. probes: seams + long-edge midpoints
    seam, seam_stats, diag = {}, {}, {}
    probe_P, probe_N, probe_slices = [], [], {}
    k0 = 0
    for n in rec:
        s = surf[n]
        vis, bur = straddling_edges(s, buried[n])
        Q, NQ, fq, seam_stats[n] = seam_points(s, vis, bur, soup_bur, mm, st)
        seam[n] = (vis, bur, fq)
        E, L, bend = long_visible_edges(s, buried[n], st["diag_edge_mm"] * mm)
        Nm = s.VN[E[:, 0]] + s.VN[E[:, 1]]
        Nm = Nm / np.maximum(np.linalg.norm(Nm, axis=1), 1e-30)[:, None]
        diag[n] = (E, L, bend)
        probe_P += [Q, 0.5 * (s.V[E[:, 0]] + s.V[E[:, 1]])]
        probe_N += [NQ, Nm]
        probe_slices[n] = (k0, k0 + len(Q), k0 + len(Q) + len(E))
        k0 += len(Q) + len(E)
    P_all = np.concatenate(probe_P)
    N_all = np.concatenate(probe_N)
    lap("probes")
    # ---- 3. Cycles
    probe_obj = make_probe_object(scene, P_all, N_all, st["probe_radius_mm"] * mm, st["probe_lift_mm"] * mm) \
        if len(P_all) else None
    try:
        baked = [objects[n] for n in rec] + ([probe_obj] if probe_obj else [])
        raw, cy_info = cycles_bake(scene, baked, [o.name for o in baked] + occ, st["distance_mm"] * mm, st)
    finally:
        if probe_obj is not None:
            remove_probe_object(probe_obj)
    probe_ao = raw[PROBE_NAME].reshape(-1, 3).mean(axis=1) if probe_obj else np.zeros(0)
    lap("cycles")
    # ---- 4./5. seam fill, clusters, aero caps (4b), rounding
    ao, clus, long_edges, caps, cap_stats = {}, {}, {}, {}, {}
    for n in rec:
        s = surf[n]
        weld = (contact[n] | flush[n]) if n in contact else None
        labels, clus[n] = corner_clusters(s, mm, st, contact=weld)
        a = cluster_mean(raw[n], labels)
        k_a, k_b, k_c = probe_slices[n]
        vis, bur, fq = seam[n]
        floor = np.where(contact[n], float(st.get("contact_floor", 0.0)), 0.0) if n in contact else None
        a, seam_stats[n]["filled_vertices"] = seam_fill(s, a, vis, bur, fq, probe_ao[k_a:k_b], st, floor=floor)
        a = cluster_mean(a, labels)
        caps[n] = aero_cap_corners(s, corner_parts(objects[n]), float(st["aero_cap_mm"]) * mm, float(st["aero_cap_dot"]))
        cap_stats[n] = {"corners": int(caps[n].sum()), "raw": _stats(a[caps[n]])}
        ao[n] = quantise(fill_caps(s, a, caps[n]), st["quantum"])
        cap_stats[n]["filled"] = _stats(ao[n][caps[n]])
        E, L, bend = diag[n]
        vmean = s.vertex_mean(ao[n])
        err = probe_ao[k_b:k_c] - 0.5 * (vmean[E[:, 0]] + vmean[E[:, 1]])
        long_edges[n] = {"edges": E.tolist(), "len_mm": np.round(L / mm, 1).tolist(),
                         "bend_deg": np.round(bend, 2).tolist(), "mid_ao": np.round(probe_ao[k_b:k_c], 4).tolist(),
                         "mid_err": np.round(err, 4).tolist()}
    lap("seam_clusters")
    # ---- 6. LOD transfer
    src_names = rec + [n for n in UNIT_SOURCES if n in objects]
    for n in src_names:
        if n not in surf:
            surf[n] = Surf.from_object(n, objects[n])
    masks = [~buried[n][surf[n].tri_verts].all(axis=1) if n in buried else None for n in src_names]
    soup_src = Soup([surf[n] for n in src_names], masks)
    src_ao = [ao[n] if n in ao else np.ones(len(surf[n].loop_v)) for n in src_names]
    transfer_stats = {}
    for lod, targets in LOD_TARGETS.items():
        tnames = [n for n in targets if n in objects]
        if not tnames:
            continue
        lod_tyres = [n for n in reg.NODE_MATERIAL if n in objects and n in reg.HUB_LOCAL_NODES
                     and n.endswith(f"__lod{lod}")]
        tsurf = {n: Surf.from_object(n, objects[n]) for n in tnames + lod_tyres}
        soup_lod = Soup([tsurf[n] for n in tnames + lod_tyres])
        for n in tnames:
            t = tsurf[n]
            b, tie = buried_points(soup_lod, t.V + (st["burial_offset_mm"] * mm) * t.VN, soup_lod.global_shell(t),
                                   st["parity_eps_mm"] * mm)
            a, tstats, tdist = transfer_corners(t, soup_src, src_ao, mm, st)
            vis, bur = straddling_edges(t, b)
            Q, NQ, fq, sstats = seam_points(t, vis, bur, soup_lod, mm, st)
            q_ao = sample_surface(soup_src, src_ao, Q, NQ, mm, st)[0] if len(Q) else np.zeros(0)
            a, sstats["filled_vertices"] = seam_fill(t, a, vis, bur, fq, q_ao, st)
            labels, clus[n] = corner_clusters(t, mm, st)
            a = cluster_mean(a, labels)
            n_fit = int(st["lod_fit_samples"].get(str(lod), 0))
            if n_fit:  # least-squares vertex values against the LOD0 AO seen at visible surface samples
                ft, fbc, fP, fN = surface_samples(t, n_fit, int(st["seed"]) + lod)
                hid, _ = buried_points(soup_lod, fP + (st["burial_offset_mm"] * mm) * fN,
                                       soup_lod.global_shell(t)[t.tri_verts[ft, 0]], st["parity_eps_mm"] * mm)
                ref = sample_surface(soup_src, src_ao, fP[~hid], fN[~hid], mm, st)[0]
                a, tstats["fit"] = fit_corner_values(t, labels, a, ft[~hid], fbc[~hid], ref, st["lod_fit_lambda"])
            caps[n] = aero_cap_corners(t, corner_parts(objects[n]), float(st["aero_cap_mm"]) * mm, float(st["aero_cap_dot"]))
            cap_stats[n] = {"corners": int(caps[n].sum()), "raw": _stats(a[caps[n]])}
            ao[n] = quantise(fill_caps(t, a, caps[n]), st["quantum"])
            cap_stats[n]["filled"] = _stats(ao[n][caps[n]])
            vis_c = ~b[t.loop_v]
            tstats["visible_dist_mm_p95"] = round(float(np.percentile(tdist[vis_c], 95)), 2) if vis_c.any() else None
            tstats["visible_dist_mm_max"] = round(float(tdist[vis_c].max()), 2) if vis_c.any() else None
            transfer_stats[n] = {"transfer": tstats, "seam": sstats, "buried_vertices": int(b.sum()),
                                 "parity_tie_breaks": tie}
            buried[n] = b
            surf[n] = t
    lap("transfer")
    # ---- 6b. halo footprint (LOD0 only, after the LOD fit read the stage-5 values)
    foot_stats = {}
    for n, (mask, mv) in foot.items():
        if mv is None:
            foot_stats[n] = {"vertices": 0}
            continue
        filled, foot_stats[n] = fill_footprint(surf[n], ao[n], mask, buried[n], mv)
        ao[n] = quantise(filled, st["quantum"])
        foot_stats[n]["after"] = _stats(ao[n][mask[surf[n].loop_v]])
    if foot:
        lap("footprint_fill")
    for n, obj in objects.items():
        if obj.type == "MESH" and n in reg.NODE_MATERIAL and n not in ao:
            ao[n] = np.ones(len(obj.data.loops))
    h = hashlib.sha256()
    per_node = {}
    for n in sorted(ao):
        ao[n] = ao[n].astype(np.float32)
        h.update(n.encode("utf-8"))
        h.update(ao[n].tobytes())
        if n in buried:
            vis_c = ~buried[n][surf[n].loop_v]
            per_node[n] = {"corners": int(len(ao[n])), "buried_vertices": int(buried[n].sum()),
                           "visible": _stats(ao[n][vis_c]), "clusters": clus[n]}
            if n in cap_stats:
                per_node[n]["aero_caps"] = cap_stats[n]
            if n in foot_stats:
                per_node[n]["halo_footprint"] = foot_stats[n]
            if n in transfer_stats:
                per_node[n].update(transfer_stats[n])
            else:
                per_node[n].update({"parity_tie_breaks": ties[n], "seam": seam_stats[n],
                                    "contact_vertices": int(contact[n].sum()) if n in contact else 0,
                                    "flush_joint_vertices": int(flush[n].sum()) if n in flush else 0})
        else:
            per_node[n] = {"corners": int(len(ao[n])), "unit": True}
    T["total"] = {"wall_s": round(sum(v["wall_s"] for v in T.values()), 3),
                  "cpu_s": round(sum(v["cpu_s"] for v in T.values()), 3)}
    report = {"status": "baked", "settings": st, "distance_blender_units": st["distance_mm"] * mm,
              "cycles": cy_info, "receivers": rec, "occluders": occ,
              "excluded": tyres + ["review_*", "body__lod1", "body__lod2", "shadow_proxy"],
              "probes": int(len(P_all)), "per_node": per_node, "long_edges": long_edges, "timings": T,
              "ao_sha256": h.hexdigest(), "blender": bpy.app.version_string}
    return ao, buried, report


def write_ao(objects, ao, buried, report, attr="padok"):
    """R channel of the `padok` corner attribute per node; the buried masks as POINT attributes; the summary (without
    the per-edge lists' bulk only when asked) on the root empty (padok_car)."""
    for n, a in ao.items():
        me = objects[n].data
        ca = me.color_attributes.get(attr)
        if ca is None or ca.domain != "CORNER" or ca.data_type != "FLOAT_COLOR":
            raise RuntimeError(f"{n}: no FLOAT_COLOR corner attribute {attr!r}")
        col = np.empty(len(me.loops) * 4, np.float32)
        ca.data.foreach_get("color", col)
        col = col.reshape(-1, 4)
        col[:, 0] = a
        ca.data.foreach_set("color", col.ravel())
    for n, b in buried.items():
        me = objects[n].data
        old = me.attributes.get(BURIED_ATTR)
        if old is not None:
            me.attributes.remove(old)
        at = me.attributes.new(BURIED_ATTR, "BOOLEAN", "POINT")
        at.data.foreach_set("value", np.asarray(b, dtype=bool))
    for n in ao:
        objects[n].data.update()
    root = objects.get("padok_car")
    if root is not None:
        root[ROOT_PROP] = json.dumps(report, sort_keys=True, default=float)


def apply(ctx, settings=None):
    """Build hook (build_car.py, between the scene build and the glTF export). Returns the report (without the bulky
    per-edge lists, which stay on the root empty for the validator)."""
    ao, buried, report = bake_scene(ctx.objects, ctx.frame.s, settings)
    write_ao(ctx.objects, ao, buried, report)
    return summary(report)


def summary(report, flat_deg=None, err_warn=0.10):
    """The report without the per-edge lists (they stay on the root empty for the validator): per receiver the long
    visible edges split into flat (accepted, W7) and bent, with the Cycles midpoint errors."""
    flat_deg = report.get("settings", {}).get("split_flat_deg", 5.0) if flat_deg is None else flat_deg
    out = {k: v for k, v in report.items() if k != "long_edges"}
    le = {}
    for n, v in report.get("long_edges", {}).items():
        err = np.abs(np.asarray(v["mid_err"], dtype=np.float64))
        bent = np.asarray(v["bend_deg"], dtype=np.float64) > flat_deg
        L = np.asarray(v["len_mm"], dtype=np.float64)
        le[n] = {"count": int(len(err)), "bent": int(bent.sum()),
                 "bent_len_mm_max": round(float(L[bent].max()), 1) if bent.any() else 0.0,
                 "bent_abs_err_max": round(float(err[bent].max()), 4) if bent.any() else 0.0,
                 "flat_abs_err_max": round(float(err[~bent].max()), 4) if (~bent).any() else 0.0,
                 f"flat_err_over_{err_warn}": int((err[~bent] > err_warn).sum()),
                 f"bent_err_over_{err_warn}": int((err[bent] > err_warn).sum())}
    out["long_edges"] = le
    return out


def mark_off(objects, reason):
    """--ao off: R stays 1.0 everywhere; the root says why (the validator's AO rules SKIP on it)."""
    root = objects.get("padok_car")
    rep = {"status": "off", "reason": reason}
    if root is not None:
        root[ROOT_PROP] = json.dumps(rep, sort_keys=True)
    return rep


# ==================================================================== standalone
def _main():
    import argparse
    from pathlib import Path

    from p26 import export  # noqa: E402 (sys.path set up at import time)

    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="bake.py")
    ap.add_argument("--glb", required=True, help="absolute path of the re-exported GLB")
    ap.add_argument("--report", required=True, help="absolute path of the AO report JSON")
    ap.add_argument("--save-blend", default=None)
    ap.add_argument("--samples", type=int, default=None)
    ap.add_argument("--seed", type=int, default=None)
    a = ap.parse_args(argv)
    for p in (a.glb, a.report) + ((a.save_blend,) if a.save_blend else ()):
        if not Path(p).is_absolute():
            raise SystemExit(f"{p}: pass an absolute path")
    col = bpy.data.collections.get(export.EXPORT_COLLECTION)
    objects = {o.name: o for o in bpy.data.objects
               if (col is not None and col.objects.get(o.name) is not None) or o.name.startswith("review_")}
    fit = json.loads(objects["padok_car"]["padok_frame_fit"])
    over = {k: v for k, v in (("samples", a.samples), ("seed", a.seed)) if v is not None}
    ao, buried, report = bake_scene(objects, float(fit["s_per_mm"]), over)
    write_ao(objects, ao, buried, report)
    Path(a.glb).parent.mkdir(parents=True, exist_ok=True)
    report["export"] = export.export_glb(Path(a.glb))
    Path(a.report).write_text(json.dumps(summary(report), indent=1, ensure_ascii=False, default=float),
                              encoding="utf-8")
    if a.save_blend:
        bpy.ops.wm.save_as_mainfile(filepath=a.save_blend, check_existing=False)
    print("AO", json.dumps(report["timings"]["total"]), report["ao_sha256"])


if __name__ == "__main__":
    _main()
