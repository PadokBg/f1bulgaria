"""Rotation-minimising sweeps (double reflection, Wang et al. 2008) for tubes: halo, pillar, bead, links, brace.

A 2D section (a, b) is placed in each path frame as P = x + a * r + b * s, where r is the rotation-minimising
normal seeded from an `up` hint and s = t x r. Closed paths distribute the holonomy twist along the loop.
"""
import math

import numpy as np

from .loft import loft
from .section import Pchip


def resample_path(points, n, closed=False, smooth=True):
    """Resample a control polyline to n points evenly spaced in arc length.

    Open paths are smoothed with per-coordinate PCHIP over chord length (no overshoot between control points);
    closed paths are resampled on the polyline itself (callers pass a dense outline)."""
    P = np.asarray(points, dtype=np.float64)
    if closed:
        P = np.vstack([P, P[:1]])
    d = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    if smooth and not closed and len(P) > 2:
        fns = [Pchip(d, P[:, k]) for k in range(3)]
    else:
        fns = [(lambda x, k=k: np.interp(x, d, P[:, k])) for k in range(3)]
    fine = np.linspace(0, d[-1], 40 * n)
    Q = np.stack([f(fine) for f in fns], axis=1)
    L = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))])
    targets = np.linspace(0, L[-1], n + 1)[:-1] if closed else np.linspace(0, L[-1], n)
    t = np.interp(targets, L, fine)
    return np.stack([f(t) for f in fns], axis=1)


def rmf(path, up, closed=False, t0=None):
    """Rotation-minimising frames along a sampled path. Returns (T, R, S) each (n, 3).
    t0 overrides the first tangent (e.g. exactly lateral at a symmetry plane)."""
    X = np.asarray(path, dtype=np.float64)
    n = len(X)
    T = np.zeros_like(X)
    if closed:
        T = np.roll(X, -1, axis=0) - np.roll(X, 1, axis=0)
    else:
        T[1:-1] = X[2:] - X[:-2]
        T[0] = X[1] - X[0]
        T[-1] = X[-1] - X[-2]
    if t0 is not None:
        T[0] = np.asarray(t0, dtype=np.float64)
    T /= np.linalg.norm(T, axis=1)[:, None]
    up = np.asarray(up, dtype=np.float64)
    r0 = up - np.dot(up, T[0]) * T[0]
    if np.linalg.norm(r0) < 1e-9:
        r0 = np.cross(T[0], [1.0, 0.0, 0.0])
    R = np.zeros_like(X)
    R[0] = r0 / np.linalg.norm(r0)
    steps = n if closed else n - 1
    for i in range(steps):
        j = (i + 1) % n
        v1 = X[j] - X[i]
        c1 = float(np.dot(v1, v1))
        if c1 < 1e-18:
            if j != 0:
                R[j] = R[i]
            continue
        rL = R[i] - (2.0 / c1) * np.dot(v1, R[i]) * v1
        tL = T[i] - (2.0 / c1) * np.dot(v1, T[i]) * v1
        v2 = T[j] - tL
        c2 = float(np.dot(v2, v2))
        rn = rL if c2 < 1e-18 else rL - (2.0 / c2) * np.dot(v2, rL) * v2
        if j == 0:
            # closed loop: measure the holonomy and spread the correction along the loop
            ang = math.atan2(np.dot(np.cross(rn, R[0]), T[0]), np.dot(rn, R[0]))
            for k in range(1, n):
                a = ang * k / n
                R[k] = R[k] * math.cos(a) + np.cross(T[k], R[k]) * math.sin(a) + T[k] * np.dot(T[k], R[k]) * (1 - math.cos(a))
            break
        R[j] = rn / np.linalg.norm(rn)
    S = np.cross(T, R)
    return T, R, S


def sweep(path, section, up=(0.0, 0.0, 1.0), closed=False, caps=True, apex=0, cap_mode="ladder",
          section_fn=None, **kw):
    """Sweep a closed 2D section (K, 2) along a sampled path (n, 3). section_fn(i) may return a per-station
    section (same point count). Open paths get grid caps at both ends. Returns the loft's MeshData."""
    X = np.asarray(path, dtype=np.float64)
    T, R, S = rmf(X, up, closed=closed)
    rings = []
    for i in range(len(X)):
        sec = np.asarray(section_fn(i) if section_fn else section, dtype=np.float64)
        rings.append(X[i] + sec[:, :1] * R[i] + sec[:, 1:2] * S[i])
    rings = np.array(rings)
    if closed:
        rings = np.concatenate([rings, rings[:1]], axis=0)
        res = loft(rings, cap0=None, cap1=None, apex=apex, **kw)
        return _weld_closed_path(res.mesh, len(X), rings.shape[1])
    mode = cap_mode if caps else None
    return loft(rings, cap0=mode, cap1=mode, apex=apex, **kw).mesh


def sweep_mirrored(half_path, section, up=(0.0, 0.0, 1.0), t0=None, apex=0, cap_mode="ladder", **kw):
    """Sweep a path that is symmetric about Y = 0: frames run from the centre (half_path[0], which must lie on
    Y = 0 with a lateral tangent t0) outwards; the other half is the exact mirror image, so the shell is
    symmetric to machine precision and has no seam at the centre."""
    X = np.asarray(half_path, dtype=np.float64).copy()
    X[0, 1] = 0.0
    T, R, S = rmf(X, up, t0=t0)
    sec = np.asarray(section, dtype=np.float64)
    half_rings = [X[i] + sec[:, :1] * R[i] + sec[:, 1:2] * S[i] for i in range(len(X))]
    half_rings[0][:, 1] = 0.0
    mirrored = []
    for ring in reversed(half_rings[1:]):
        m = ring.copy()
        m[:, 1] *= -1.0
        mirrored.append(m)
    rings = np.array(mirrored + half_rings)
    return loft(rings, cap0=cap_mode, cap1=cap_mode, apex=apex, **kw).mesh


def _weld_closed_path(mesh, n_stations, n_ring):
    """The closed sweep duplicated its first ring as the last; point the last ring's faces at the first ring."""
    last = n_stations * n_ring
    remap = np.arange(len(mesh.v))
    remap[last:last + n_ring] = np.arange(n_ring)
    mesh.faces = [tuple(int(remap[i]) for i in f) for f in mesh.faces]
    mesh.v = mesh.v[:last]
    if mesh.signed_volume() < 0:
        mesh.flip()
    return mesh


def straight_path(p0, p1, n=2):
    p0, p1 = np.asarray(p0, dtype=np.float64), np.asarray(p1, dtype=np.float64)
    t = np.linspace(0, 1, n)[:, None]
    return p0 + (p1 - p0) * t
