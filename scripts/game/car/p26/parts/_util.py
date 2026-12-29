"""Helpers shared by the part builders (pure numpy)."""
import math

import numpy as np


def stations(x0, x1, n, dense_ends=0.0, must=()):
    """n stations from x0 to x1; dense_ends in [0, 1) packs them towards both ends; `must` X values are inserted
    (region / flag boundaries must fall on station loops) and near-duplicates (< 2 mm) are dropped."""
    t = np.linspace(0.0, 1.0, max(n, 2))
    g = t - dense_ends * np.sin(2 * math.pi * t) / (2 * math.pi)
    xs = x0 + (x1 - x0) * g
    extra = [float(m) for m in must if x0 < m < x1]
    xs = np.sort(np.concatenate([xs, extra]))
    keep = [xs[0]]
    for x in xs[1:]:
        if x - keep[-1] >= 2.0:
            keep.append(x)
        elif x in extra:  # a required value replaces the generated neighbour
            keep[-1] = x
    if keep[-1] != x1:
        keep[-1] = x1
    return np.array(keep)


def half_seg_index(j, M):
    """Ring face index j (between ring j and j+1) of a mirrored half ring (N = 2M - 2) -> half-chain segment k
    (between half points k and k+1), plus the side (+1 right = FIA +Y, -1 left)."""
    N = 2 * M - 2
    j = np.asarray(j)
    k = np.where(j < M - 1, j, N - 1 - j)
    side = np.where(j < M - 1, 1, -1)
    return k, side


def rot_z(P, ang, centre):
    P = np.asarray(P, dtype=np.float64).copy()
    c, s = math.cos(ang), math.sin(ang)
    d = P[:, :2] - np.asarray(centre)[:2]
    P[:, 0] = centre[0] + d[:, 0] * c - d[:, 1] * s
    P[:, 1] = centre[1] + d[:, 0] * s + d[:, 1] * c
    return P


def clip_poly_z(poly, z0, z1):
    """Sutherland-Hodgman clip of an (X, Z) polygon to z0 <= Z <= z1."""
    def clip(pts, keep, inter):
        out = []
        for i in range(len(pts)):
            a, b = pts[i - 1], pts[i]
            ka, kb = keep(a), keep(b)
            if kb:
                if not ka:
                    out.append(inter(a, b))
                out.append(b)
            elif ka:
                out.append(inter(a, b))
        return out

    def at(zc):
        return lambda a, b: (a[0] + (zc - a[1]) * (b[0] - a[0]) / (b[1] - a[1]), zc)

    pts = [tuple(p) for p in poly]
    pts = clip(pts, lambda p: p[1] >= z0, at(z0))
    pts = clip(pts, lambda p: p[1] <= z1, at(z1))
    return pts


def dedupe_ring(pts, tol=0.5):
    out = []
    for p in pts:
        if not out or math.dist(p, out[-1]) > tol:
            out.append(p)
    if len(out) > 2 and math.dist(out[0], out[-1]) <= tol:
        out.pop()
    return out


def polar_resample(ring2d, k, centre, phase=-math.pi / 2, angles=None):
    """Resample a star-shaped closed 2D outline at k rays from `centre` (same angles for every outline, so
    rings built this way correspond point-for-point). `angles` (k values, increasing) overrides the even spacing."""
    P = np.asarray(ring2d, dtype=np.float64)
    c = np.asarray(centre, dtype=np.float64)
    out = []
    for i in range(k):
        a = phase + 2 * math.pi * i / k if angles is None else float(angles[i])
        d = np.array([math.cos(a), math.sin(a)])
        best = None
        for s in range(len(P)):
            p, q = P[s], P[(s + 1) % len(P)]
            e = q - p
            m = np.array([[d[0], -e[0]], [d[1], -e[1]]])
            det = np.linalg.det(m)
            if abs(det) < 1e-12:
                continue
            t, u = np.linalg.solve(m, p - c)
            if t > 0 and -1e-9 <= u <= 1 + 1e-9 and (best is None or t < best):
                best = t
        out.append(c + d * (best if best is not None else 0.0))
    return np.array(out)


def offset_convex(poly, d):
    """Offset a convex CCW polygon outward by d (edge-line offset, sharp corners). d may be one value or one per edge
    (edge i runs from vertex i to vertex i + 1)."""
    P = np.asarray(poly, dtype=np.float64)
    n = len(P)
    ds = [float(d)] * n if np.ndim(d) == 0 else [float(v) for v in d]
    if len(ds) != n:
        raise ValueError(f"offset_convex: {len(ds)} offsets for {n} edges")
    lines = []
    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        e = (b - a) / np.linalg.norm(b - a)
        nrm = np.array([e[1], -e[0]])  # outward for CCW
        lines.append((a + nrm * ds[i], e))
    out = []
    for i in range(n):
        (p1, e1), (p2, e2) = lines[i - 1], lines[i]
        m = np.array([[e1[0], -e2[0]], [e1[1], -e2[1]]])
        t, _ = np.linalg.solve(m, p2 - p1)
        out.append(p1 + e1 * t)
    return np.array(out)


def one_sided_station_normals(mesh, rings, s_target, direction):
    """Re-derive a loft's analytic corner normals on station ring s_target with a ONE-SIDED difference along the loft
    (direction +1: towards the next station, -1: the previous one) where the section jumps inside another part on the
    other side (W2: the roll hoop's handover station - a central difference there would tilt the visible surface's
    normals towards the buried jump). `rings` is the (S, N, 3) array the loft was built from, vertex id = s N + j; the
    side faces' corners are updated in place, oriented like the normals they replace."""
    R = np.asarray(rings, dtype=np.float64)
    S, N, _ = R.shape
    s2 = s_target + (1 if direction > 0 else -1)
    if not (0 <= s2 < S):
        raise ValueError("one_sided_station_normals: no neighbouring station on that side")
    starts = mesh._corner_starts()
    fn, _ = mesh.face_normals()
    for fi, f in enumerate(mesh.faces):
        c0 = int(starts[fi])
        for k, vid in enumerate(f):
            s, j = divmod(int(vid), N)
            if s != s_target or vid >= S * N:
                continue
            du = R[s, (j + 1) % N] - R[s, (j - 1) % N]
            dv = (R[s2, j] - R[s, j]) * (1.0 if direction > 0 else -1.0)
            n = np.cross(du, dv)
            ln = float(np.linalg.norm(n))
            if ln < 1e-12:
                continue
            n /= ln
            ref = mesh.cn[c0 + k] if mesh.cn is not None and not np.isnan(mesh.cn[c0 + k, 0]) else fn[fi]
            if float(np.dot(n, ref)) < 0.0:
                n = -n
            if mesh.cn is None:
                mesh.cn = np.full((mesh.n_corners(), 3), np.nan)
            mesh.cn[c0 + k] = n
    return mesh
