"""Thick plates from structured quad patches (G3 floor / diffuser, wave 1). Pure numpy.

A plate is described in a 2D parameter plane (a, b): Coons patches are sampled there and welded into ONE conforming
quad mesh (shared patch boundaries are sampled identically, so their points coincide exactly). The same 2D mesh is
lifted twice by `surf(P2, h)` - h = 0 the bottom surface, h = 1 the top - and every boundary loop is closed by a rim:
an elliptic half-arc per boundary vertex (in-plane radius r_i along the outward 2D normal, the local thickness as the
other semi-axis), k steps from the bottom face's edge to the top face's edge. The boundary vertices of both faces are
inset by r_i, so the arc is tangent to them: rounded plate edges by construction (no bevel operator, spec 5.2), square
where r_i = 0. The shell is closed and outward (every rim ring shares its end points with the two faces).

Why not rounded_slab (mesh.py): its faces are ear-clipped caps (one polygon per side), so a 2 m floor has 2 m
triangles - no crown, no upturned edge, no AO density (spec 5.2: <= 80 mm edges on LOD0 bodywork).
"""
import math

import numpy as np

from ..mesh import MeshData


# ==================================================================== patches
def polyline(points, n, weights=None):
    """n points along a 2D polyline, evenly spaced in arc length (or at the cumulative `weights`, 0..1)."""
    P = np.asarray(points, dtype=np.float64)
    d = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    t = np.linspace(0.0, 1.0, n) if weights is None else np.asarray(weights, dtype=np.float64)
    s = t * d[-1]
    return np.stack([np.interp(s, d, P[:, 0]), np.interp(s, d, P[:, 1])], axis=1)


def coons(bottom, top, left, right):
    """Transfinite (Coons) patch in the plane. bottom/top: (nu, 2) curves along u; left/right: (nv, 2) along v, with
    bottom[0] = left[0], bottom[-1] = right[0], top[0] = left[-1], top[-1] = right[-1]. Blending runs on the sample
    index (the curves are sampled by the caller, so opposite sides share their spacing law). Returns (nu, nv, 2)."""
    B, T = np.asarray(bottom, float), np.asarray(top, float)
    L, R = np.asarray(left, float), np.asarray(right, float)
    nu, nv = len(B), len(L)
    if len(T) != nu or len(R) != nv:
        raise ValueError("coons: opposite sides need the same point count")
    u = np.linspace(0.0, 1.0, nu)[:, None, None]
    v = np.linspace(0.0, 1.0, nv)[None, :, None]
    S = (1 - v) * B[:, None, :] + v * T[:, None, :] + (1 - u) * L[None, :, :] + u * R[None, :, :]
    S -= ((1 - u) * (1 - v) * B[0] + u * (1 - v) * B[-1] + (1 - u) * v * T[0] + u * v * T[-1])
    # exact boundaries (the blend reproduces them up to rounding; welding needs them bit-identical)
    S[:, 0], S[:, -1], S[0, :], S[-1, :] = B, T, L, R
    return S


def grid_faces(nu, nv, offset=0):
    """Quads of an (nu, nv) grid, counter-clockwise when u runs along +a and v along +b."""
    f = []
    for i in range(nu - 1):
        for j in range(nv - 1):
            a = offset + i * nv + j
            f.append((a, a + nv, a + nv + 1, a + 1))
    return f


class Mesh2D:
    """A conforming 2D quad mesh built from grids. Points closer than `tol` are welded."""

    def __init__(self, tol=1e-6):
        self.P = np.zeros((0, 2))
        self.F = []
        self.tag = []  # per face: the patch label
        self.tol = tol
        self._key = {}

    def _index(self, p):
        k = (round(float(p[0]) / self.tol), round(float(p[1]) / self.tol))
        i = self._key.get(k)
        if i is None:
            i = len(self.P)
            self._key[k] = i
            self.P = np.vstack([self.P, np.asarray(p, float)[None, :]])
        return i

    def add_grid(self, G, label="", flip=False):
        """Add an (nu, nv, 2) grid; faces are made counter-clockwise in the plane whatever the grid's handedness."""
        G = np.asarray(G, float)
        nu, nv = G.shape[:2]
        idx = np.array([[self._index(G[i, j]) for j in range(nv)] for i in range(nu)])
        for i in range(nu - 1):
            for j in range(nv - 1):
                q = [idx[i, j], idx[i + 1, j], idx[i + 1, j + 1], idx[i, j + 1]]
                pts = self.P[q]
                area2 = float(np.dot(pts[:, 0], np.roll(pts[:, 1], -1)) - np.dot(np.roll(pts[:, 0], -1), pts[:, 1]))
                if area2 < 0:
                    q = q[::-1]
                if len(set(q)) < 4:
                    q = [v for k, v in enumerate(q) if v not in q[:k]]
                    if len(q) < 3:
                        continue
                self.F.append(tuple(int(v) for v in q))
                self.tag.append(label)
        return idx

    def boundary_loops(self):
        """Boundary loops (edges used by one face), each in face order: CCW for outer loops, CW round holes."""
        count = {}
        for f in self.F:
            for k in range(len(f)):
                a, b = f[k], f[(k + 1) % len(f)]
                key = (min(a, b), max(a, b))
                count[key] = count.get(key, 0) + 1
        nxt = {}
        for f in self.F:
            for k in range(len(f)):
                a, b = f[k], f[(k + 1) % len(f)]
                if count[(min(a, b), max(a, b))] == 1:
                    if a in nxt:
                        raise ValueError(f"Mesh2D: vertex {a} has two outgoing boundary edges (pinched boundary)")
                    nxt[a] = b
        loops, seen = [], set()
        for start in sorted(nxt):
            if start in seen:
                continue
            loop, v = [], start
            while v not in seen:
                seen.add(v)
                loop.append(v)
                v = nxt[v]
            loops.append(loop)
        return loops


def loop_normals(P, loop):
    """Outward 2D unit normals (and miter factors) at the vertices of a boundary loop in face order."""
    Q = P[loop]
    e = np.roll(Q, -1, axis=0) - Q
    en = np.stack([e[:, 1], -e[:, 0]], axis=1)
    en /= np.maximum(np.linalg.norm(en, axis=1), 1e-12)[:, None]
    vn = en + np.roll(en, 1, axis=0)
    ln = np.linalg.norm(vn, axis=1)
    vn /= np.maximum(ln, 1e-12)[:, None]
    cos_half = np.clip(np.einsum("ij,ij->i", vn, en), 0.35, 1.0)
    return vn, 1.0 / cos_half


# ==================================================================== plate
def round_rim(r, k=2):
    """Rim profile: an elliptic half-arc of in-plane radius r (per boundary vertex, array) from the bottom face's edge to
    the top face's edge, k steps. Returns rim(P, n) -> (O (m, k+1) in-plane offsets along the outward normal, <= 0,
    H (m, k+1) height fractions 0..1)."""
    phis = np.linspace(-0.5 * math.pi, 0.5 * math.pi, k + 1)

    def rim(P, nrm, miter):
        rr = (np.asarray(r(P), dtype=np.float64) if callable(r) else np.full(len(P), float(r))) * miter
        O = rr[:, None] * (np.cos(phis)[None, :] - 1.0)
        H = np.tile(0.5 * (1.0 + np.sin(phis)), (len(P), 1))
        return O, H
    return rim


def plate(mesh2d, surf, rim, face_attr=None, smooth_deg=65.0, src="", region=0):
    """Closed plate shell from a Mesh2D.

    surf(P2 (n, 2), h (n,)) -> (n, 3) FIA points: h = 0 bottom, 1 top (between on the rim).
    rim(P (m, 2), outward normals (m, 2), miter (m,)) -> (O, H), each (m, K + 1): the rim profile of every boundary
    vertex from the bottom face's edge (H = 0) to the top face's edge (H = 1); O is the in-plane offset along the
    outward normal (0 = on the outline, < 0 = inset). Different loops may use different K; round_rim() is the
    default rounded edge. The bottom and top faces take their boundary vertices at O[:, 0] and O[:, -1].
    face_attr(kind, centroid2d) -> (region, flag, src) for kind 'top' / 'bottom' / 'rim' (optional).
    Returns MeshData with per-corner normals (angle-weighted within smooth_deg, so rim arcs blend into the faces)."""
    n = len(mesh2d.P)
    loops = mesh2d.boundary_loops()
    Pb, Pt = mesh2d.P.copy(), mesh2d.P.copy()
    rims = []
    for loop in loops:
        vn, miter = loop_normals(mesh2d.P, loop)
        O, H = rim(mesh2d.P[loop], vn, miter)
        O, H = np.asarray(O, dtype=np.float64), np.asarray(H, dtype=np.float64)
        Pb[loop] = mesh2d.P[loop] + vn * O[:, :1]
        Pt[loop] = mesh2d.P[loop] + vn * O[:, -1:]
        rims.append((loop, vn, O, H))
    V = [surf(Pb, np.zeros(n)), surf(Pt, np.ones(n))]  # bottom 0..n-1, top n..2n-1
    faces, kinds, cen2 = [], [], []
    for f in mesh2d.F:
        c = mesh2d.P[list(f)].mean(axis=0)
        faces.append(tuple(n + v for v in f))
        faces.append(tuple(reversed(f)))
        kinds += ["top", "bottom"]
        cen2 += [c, c]
    base = 2 * n
    for loop, vn, O, H in rims:
        m, K = len(loop), O.shape[1] - 1
        ring_ids = np.zeros((m, K + 1), dtype=np.int64)
        ring_ids[:, 0] = loop
        ring_ids[:, -1] = [n + v for v in loop]
        for k in range(1, K):
            V.append(surf(mesh2d.P[loop] + vn * O[:, k:k + 1], H[:, k]))
            ring_ids[:, k] = base + np.arange(m)
            base += m
        for i in range(m):
            j = (i + 1) % m
            c = 0.5 * (mesh2d.P[loop[i]] + mesh2d.P[loop[j]])
            for k in range(K):
                q = (int(ring_ids[i, k]), int(ring_ids[j, k]), int(ring_ids[j, k + 1]), int(ring_ids[i, k + 1]))
                if len(set(q)) < 4:  # a square rim step of zero height: skip the degenerate quad
                    continue
                faces.append(q)
                kinds.append("rim")
                cen2.append(c)
    md = MeshData(np.vstack(V), faces, region=region, src=src)
    if face_attr is not None:
        for fi, kind in enumerate(kinds):
            rg, fl, sc = face_attr(kind, cen2[fi])
            md.region[fi] = rg
            md.flag[fi] = fl
            md.src[fi] = sc
    md.orient_outward()
    md.cn = md.corner_normals(smooth_deg)
    return md
