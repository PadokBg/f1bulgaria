"""Station lofts: (S, N, 3) rings -> closed MeshData with analytic UVs and normals and grid caps.

Side faces are quads between consecutive stations at fixed ring indices, so every face knows its station index
(fs) and ring index (fj) and parts tag regions / flags on feature indices. Caps are "ladder" grids (rungs pair
ring points symmetrically about an apex, e.g. the bottom centreline point of a mirrored half-section, or an
airfoil's leading edge) - never fans - or ear-clipped when the ring has no symmetry (the cockpit U-section).
"""
import numpy as np

from .mesh import MeshData, cap_faces


def ladder_cap(ring, apex):
    """Grid cap over a ring of vertex indices, rungs (apex - i, apex + i). Faces follow ring order (end-cap sense)."""
    n = len(ring)
    faces = []

    def r(k):
        return ring[k % n]

    faces.append((r(apex - 1), r(apex), r(apex + 1)))
    i = 1
    while True:
        a0, a1 = apex - i - 1, apex - i
        b0, b1 = apex + i, apex + i + 1
        if (b1 - a0) % n == 0:  # even ring: the two sides meet in one far vertex
            faces.append((r(b0), r(b1), r(a1)))
            break
        if (b1 + 1 - a0) % n == 0:  # odd ring: the far side is one ring edge
            faces.append((r(a0), r(a1), r(b0), r(b1)))
            break
        faces.append((r(a0), r(a1), r(b0), r(b1)))
        i += 1
        if i > n:
            raise RuntimeError("ladder_cap did not close")
    return faces


def _collinear(P, idx, tol=1e-6):
    """True when the polygon P[idx] has (near) zero area."""
    Q = P[list(idx)]
    n = np.cross(Q, np.roll(Q, -1, axis=0)).sum(axis=0)
    span = max(float(np.ptp(Q, axis=0).max()), 1e-9)
    return float(np.linalg.norm(n)) <= tol * span * span


def mirrored_grid_cap(ring, P):
    """Grid cap for a ring built by section.mirror_half_ring (index 0 bottom centre, M-1 top centre, N = 2M-2):
    horizontal rungs (i, N-i). Rows whose faces would be degenerate (flat bottom / flat spine: collinear points)
    are merged with the next proper row and ear-clipped, so no zero-area triangle and no fan over the whole cap."""
    N = len(ring)
    M = N // 2 + 1

    def row_poly(a, b):
        right = list(range(a, b + 1))
        left = [N - k for k in range(b, a - 1, -1) if N - k not in (a, b) and 0 < k < M - 1]
        seq = right + [k % N for k in left]
        out = []
        for k in seq:
            if not out or out[-1] != k:
                out.append(k)
        if len(out) > 1 and out[0] == out[-1]:
            out.pop()
        return out

    degenerate = [_collinear(P, row_poly(i, i + 1)) for i in range(M - 1)]
    groups = []  # [a, b]: the cap strip between rung a and rung b
    i = 0
    while i < M - 1:
        if not degenerate[i]:
            groups.append([i, i + 1])
            i += 1
            continue
        j = i
        while j < M - 1 and degenerate[j]:
            j += 1
        if j < M - 1:
            groups.append([i, j + 1])
            i = j + 1
        else:  # degenerate run reaches the top: merge it into the strip below
            if groups:
                groups[-1][1] = M - 1
            else:
                groups.append([0, M - 1])
            i = M - 1
    faces = []
    for a, b in groups:
        poly = row_poly(a, b)
        if b - a == 1:
            faces.append(tuple(ring[k] for k in poly))
        else:
            faces.extend(cap_faces([ring[k] for k in poly], P[poly]))
    return faces


class LoftResult:
    def __init__(self, mesh, fs, fj, stations, npts):
        self.mesh = mesh
        self.fs = fs  # per face: station index of the side quad (-1 start cap, S-1 end cap)
        self.fj = fj  # per face: ring index of the side quad (-1 for caps)
        self.S = stations
        self.N = npts


def loft(rings, cap0="ladder", cap1="ladder", apex=0, closed_ring=True, sharp_j=(), uv=True,
         region=0, flag=0, part=0, src=""):
    """rings: (S, N, 3) FIA points; every ring has the same point order. Returns LoftResult with a closed shell
    (when both caps are given) oriented outward, analytic per-corner normals on the side faces (split at sharp_j)
    and analytic UVs (u = ring arc length fraction, v = distance along the loft in metres)."""
    R = np.asarray(rings, dtype=np.float64)
    S, N, _ = R.shape
    V = R.reshape(-1, 3)
    faces, fs, fj = [], [], []
    jmax = N if closed_ring else N - 1
    for s in range(S - 1):
        for j in range(jmax):
            j2 = (j + 1) % N
            faces.append((s * N + j, s * N + j2, (s + 1) * N + j2, (s + 1) * N + j))
            fs.append(s)
            fj.append(j)
    n_side = len(faces)
    for which, mode in ((0, cap0), (S - 1, cap1)):
        if not mode:
            continue
        ring = [which * N + j for j in range(N)]
        if mode == "ladder":
            cf = ladder_cap(ring, apex)
        elif mode == "grid":
            cf = mirrored_grid_cap(ring, V[ring])
        else:
            cf = cap_faces(ring, V[ring])
        if which == 0:
            cf = [tuple(reversed(f)) for f in cf]
        faces.extend(cf)
        fs.extend([-1 if which == 0 else S - 1] * len(cf))
        fj.extend([-1] * len(cf))
    mesh = MeshData(V, faces, region, flag, part, src)
    fs = np.array(fs, dtype=np.int32)
    fj = np.array(fj, dtype=np.int32)

    # orientation: flip everything if the shell is inside-out (only meaningful when closed)
    flipped = False
    if cap0 and cap1 and closed_ring and mesh.signed_volume() < 0:
        mesh.flip()
        flipped = True

    # ---------------- analytic normals on the side faces (per corner; caps left to the angle-based pass)
    jn = np.arange(N)
    nxt = (jn + 1) % N if closed_ring else np.minimum(jn + 1, N - 1)
    prv = (jn - 1) % N if closed_ring else np.maximum(jn - 1, 0)
    du_c = R[:, nxt, :] - R[:, prv, :]
    du_r = R[:, nxt, :] - R  # tangent to the right of vertex j (towards j+1)
    du_l = R - R[:, prv, :]
    sv = np.arange(S)
    sn = np.minimum(sv + 1, S - 1)
    sp = np.maximum(sv - 1, 0)
    dv = R[sn] - R[sp]
    sharp = set(int(j) for j in sharp_j)
    C = mesh.n_corners()
    cn = np.full((C, 3), np.nan)
    corner = 0
    sign = -1.0 if flipped else 1.0
    for fi in range(len(faces)):
        f = mesh.faces[fi]
        if fi < n_side:
            s0, j0 = int(fs[fi]), int(fj[fi])
            for vid in f:
                s, j = divmod(vid, N)
                if j in sharp:
                    tu = du_r[s, j] if j == j0 else du_l[s, j]
                else:
                    tu = du_c[s, j]
                nrm = np.cross(tu, dv[s, j]) * sign
                ln = np.linalg.norm(nrm)
                if ln > 1e-12:
                    cn[corner] = nrm / ln
                corner += 1
        else:
            corner += len(f)
    # make the analytic normals agree with the geometric side-face normals (ring order may be CW or CCW)
    fnrm, _ = mesh.face_normals()
    starts = mesh._corner_starts()
    probe = [(fi, starts[fi]) for fi in range(n_side) if not np.isnan(cn[starts[fi], 0])]
    if probe:
        dots = sum(float(np.dot(cn[c], fnrm[fi])) for fi, c in probe)
        if dots < 0:
            cn = -cn
    mesh.cn = cn

    # ---------------- analytic UVs
    if uv:
        seg = np.linalg.norm(np.diff(np.concatenate([R, R[:, :1]], axis=1) if closed_ring else R, axis=1), axis=2)
        cum = np.concatenate([np.zeros((S, 1)), np.cumsum(seg, axis=1)], axis=1)
        u = cum[:, :N] / np.maximum(cum[:, -1:], 1e-9)
        along = np.linalg.norm(R.mean(axis=1)[1:] - R.mean(axis=1)[:-1], axis=1)
        v = np.concatenate([[0.0], np.cumsum(along)]) / 1000.0
        uvs = np.zeros((C, 2))
        corner = 0
        for fi, f in enumerate(mesh.faces):
            for vid in f:
                s, j = divmod(vid, N)
                if fi < n_side:
                    uu = u[s, j]
                    if closed_ring and j == 0 and int(fj[fi]) == N - 1:
                        uu = 1.0  # seam: the last column wraps to u = 1
                    uvs[corner] = (uu, v[s])
                corner += 1
        mesh.uv = uvs
    return LoftResult(mesh, fs, fj, S, N)
