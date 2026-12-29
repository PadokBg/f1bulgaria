"""Section samplers: PCHIP parameter blending, rounded polygons with fixed point counts and feature indices,
inverted NACA-4 (with the rear-wing main plane's flat_aft underside), and the numpy slot solver.

Every sampler returns the SAME number of points for the same resolution, whatever the parameters, so stations
can be lofted point-for-point and region/sharp/seam tags can sit on fixed feature indices.
"""
import math

import numpy as np


# ==================================================================== PCHIP (Fritsch-Carlson, scipy-compatible ends)
class Pchip:
    """Monotone piecewise-cubic Hermite interpolant; constant extrapolation outside [x0, xn]."""

    def __init__(self, xs, ys):
        x = np.asarray(xs, dtype=np.float64)
        y = np.asarray(ys, dtype=np.float64)
        if np.any(np.diff(x) <= 0):
            raise ValueError("Pchip needs strictly increasing x")
        self.x, self.y = x, y
        n = len(x)
        if n == 1:
            self.d = np.zeros(1)
            return
        h = np.diff(x)
        delta = np.diff(y) / h
        d = np.zeros(n)
        if n == 2:
            d[:] = delta[0]
        else:
            for k in range(1, n - 1):
                if delta[k - 1] * delta[k] <= 0:
                    d[k] = 0.0
                else:
                    w1, w2 = 2 * h[k] + h[k - 1], h[k] + 2 * h[k - 1]
                    d[k] = (w1 + w2) / (w1 / delta[k - 1] + w2 / delta[k])
            d[0] = self._end(h[0], h[1], delta[0], delta[1])
            d[-1] = self._end(h[-1], h[-2], delta[-1], delta[-2])
        self.d = d

    @staticmethod
    def _end(h0, h1, m0, m1):
        d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1)
        if np.sign(d) != np.sign(m0):
            return 0.0
        if np.sign(m0) != np.sign(m1) and abs(d) > abs(3 * m0):
            return 3 * m0
        return d

    def __call__(self, xq):
        xq = np.asarray(xq, dtype=np.float64)
        scalar = xq.ndim == 0
        xq = np.atleast_1d(xq)
        if len(self.x) == 1:
            out = np.full_like(xq, self.y[0])
            return float(out[0]) if scalar else out
        xc = np.clip(xq, self.x[0], self.x[-1])
        k = np.clip(np.searchsorted(self.x, xc, side="right") - 1, 0, len(self.x) - 2)
        h = self.x[k + 1] - self.x[k]
        t = (xc - self.x[k]) / h
        h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
        h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
        out = h00 * self.y[k] + h10 * h * self.d[k] + h01 * self.y[k + 1] + h11 * h * self.d[k + 1]
        return float(out[0]) if scalar else out


def linear(xs, ys):
    xs, ys = np.asarray(xs, dtype=np.float64), np.asarray(ys, dtype=np.float64)
    return lambda x: np.interp(x, xs, ys)


# ==================================================================== rounded polygon (open chain or closed ring)
def _unit(v):
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def rounded_chain(points, radii, segs, edge_div=0, closed=False):
    """Sample a polyline with rounded corners at a FIXED point count.

    points: (M, 2) corners. Open chain: points[0] and points[-1] are kept exactly (e.g. centreline points) and
    radii/segs apply to the interior corners 1..M-2 (index-aligned; entries 0 and M-1 are ignored). Closed ring:
    every corner is rounded. Each rounded corner gives segs[i] + 1 points; each straight edge gets edge_div interior
    points (int or per-edge list). Returns (pts (K, 2), features) with features[i] = (first, last) point index of
    corner i's arc, so region/sharp tags can use fixed indices.
    """
    P = np.asarray(points, dtype=np.float64)
    m = len(P)
    corner_ids = list(range(m)) if closed else list(range(1, m - 1))
    arcs = {}
    # Pass 1: the tangent length each rounded corner wants (t = r / tan(half interior angle)).
    want, fixed, geo = {}, {}, {}
    for i in corner_ids:
        A, C, B = P[(i - 1) % m], P[i], P[(i + 1) % m]
        u1, u2 = _unit(A - C), _unit(B - C)
        ang = math.acos(float(np.clip(np.dot(u1, u2), -1.0, 1.0)))  # interior angle between the two edges
        n = int(segs[i])
        r = float(radii[i])
        la, lb = np.linalg.norm(A - C), np.linalg.norm(B - C)
        geo[i] = (C, u1, u2, ang, n, r)
        if n == 0:  # sharp corner (low LODs): the corner point itself
            fixed[i] = 0.0
        elif ang > math.radians(175.0) or r <= 0.0:
            fixed[i] = min(max(r, 1.0), 0.25 * min(la, lb))
        else:
            want[i] = r / math.tan(ang / 2.0)
    # Pass 2: every edge is shared by the arcs at its two ends; when their tangent lengths do not fit (98 % of the
    # edge, the rest stays flat), both shrink in proportion - W0-C: the old per-corner cap of 0.49 x the shorter edge
    # halved an edge even when the other end needed almost nothing (R75 rear-body creases came out ~R40).
    scale = {i: 1.0 for i in want}
    t_of = {**fixed, **want}
    n_edges = m if closed else m - 1
    for e in range(n_edges):
        a, b = e, (e + 1) % m
        L = float(np.linalg.norm(P[b] - P[a]))
        budget = 0.98 * L - sum(t_of[k] for k in (a, b) if k in fixed)
        need = sum(t_of[k] for k in (a, b) if k in want)
        if need > 1e-9 and need > budget:
            s = max(budget, 0.0) / need
            for k in (a, b):
                if k in want:
                    scale[k] = min(scale[k], s)
    for i in corner_ids:
        C, u1, u2, ang, n, r = geo[i]
        if i in fixed:
            if n == 0:
                arcs[i] = [C]
            else:
                s = fixed[i]
                T1, T2 = C + u1 * s, C + u2 * s
                arcs[i] = [T1 + (T2 - T1) * (k / n) for k in range(n + 1)]
            continue
        half = ang / 2.0
        t = want[i] * scale[i]
        r = t * math.tan(half)
        T1, T2 = C + u1 * t, C + u2 * t
        bis = _unit(u1 + u2)
        centre = C + bis * (r / math.sin(half))
        a1 = math.atan2(T1[1] - centre[1], T1[0] - centre[0])
        a2 = math.atan2(T2[1] - centre[1], T2[0] - centre[0])
        da = (a2 - a1 + math.pi) % (2 * math.pi) - math.pi
        arcs[i] = [centre + r * np.array([math.cos(a1 + da * k / n), math.sin(a1 + da * k / n)]) for k in range(n + 1)]
    divs = edge_div if isinstance(edge_div, (list, tuple, np.ndarray)) else [edge_div] * m
    out, feats = [], {}

    def add_edge(p, q, nd):
        for k in range(1, nd + 1):
            out.append(p + (q - p) * (k / (nd + 1)))

    if closed:
        for i in range(m):
            feats[i] = (len(out), len(out) + len(arcs[i]) - 1)
            out.extend(arcs[i])
            nxt = arcs[(i + 1) % m][0]
            add_edge(arcs[i][-1], nxt, int(divs[i]))
    else:
        out.append(P[0])
        feats[0] = (0, 0)
        prev = P[0]
        for i in range(1, m - 1):
            add_edge(prev, arcs[i][0], int(divs[i - 1]))
            feats[i] = (len(out), len(out) + len(arcs[i]) - 1)
            out.extend(arcs[i])
            prev = arcs[i][-1]
        add_edge(prev, P[-1], int(divs[m - 2]))
        feats[m - 1] = (len(out), len(out))
        out.append(P[-1])
    return np.array(out), feats


def mirror_half_ring(half):
    """Half chain (y >= 0) from the bottom centreline point to the top centreline point -> full closed ring.

    Ring index 0 is the bottom centre, index len(half)-1 the top centre; the mirrored side follows (y -> -y).
    Centreline points are forced to exactly y = 0 (spec 5.2 symmetry rule).
    """
    H = np.asarray(half, dtype=np.float64).copy()
    H[0, 0] = 0.0
    H[-1, 0] = 0.0
    back = H[-2:0:-1].copy()
    back[:, 0] *= -1.0
    return np.vstack([H, back])


def rounded_rect(w, h, r, segs, centre=(0.0, 0.0)):
    """Closed rounded rectangle, CCW, 4 * (segs + 1) points (y up)."""
    hw, hh = w / 2.0, h / 2.0
    pts = [(hw, -hh), (hw, hh), (-hw, hh), (-hw, -hh)]
    ring, _ = rounded_chain(pts, [r] * 4, [segs] * 4, closed=True)
    return ring + np.asarray(centre)


def ellipse(a, b, n, phase=0.0):
    t = phase + 2 * math.pi * np.arange(n) / n
    return np.stack([a * np.cos(t), b * np.sin(t)], axis=1)


def symmetric_airfoil(chord, thick, n):
    """Closed NACA-00xx-like section centred on its chord: (n, 2) in (chordwise, normal), LE at -chord/2.

    Used for the teardrop halo pillar and the faired suspension members."""
    k = n // 2
    x = 0.5 * (1 - np.cos(np.linspace(0, math.pi, k + 1)))
    t = thick / chord
    yt = 5 * t * (0.2969 * np.sqrt(x) - 0.126 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1015 * x ** 4) * chord
    yt = np.maximum(yt, 0.0)
    yt[-1] = max(yt[-1], 0.75)  # 1.5 mm trailing edge
    up = np.stack([x * chord - chord / 2, yt], axis=1)
    lo = np.stack([x * chord - chord / 2, -yt], axis=1)
    return np.vstack([up[::-1][:-1], lo])  # TE upper -> LE -> TE lower


def teardrop_ring(chord, width, r_te, n_le, n_line, n_te):
    """Closed streamwise teardrop in (chordwise, lateral), LE at -chord/2: the convex hull of a LE circle (diameter
    `width`) and a TE circle (radius r_te) - every convex radius is at least r_te (W0-D: the halo pillar's 1.5 mm open
    trailing edge had two sharp corners, C3.13 fairing b wants no convex radius under 2 mm). Symmetric about the chord
    with the LE point at argmin(chordwise) (the ladder-cap apex); n_le and n_te odd."""
    r1 = width / 2.0
    c1 = np.array([-chord / 2.0 + r1, 0.0])
    c2 = np.array([chord / 2.0 - r_te, 0.0])
    D = float(c2[0] - c1[0])
    nx = (r1 - r_te) / D
    phi = math.atan2(math.sqrt(max(1.0 - nx * nx, 0.0)), nx)  # angle of the upper tangent normal
    pts = []
    for a in np.linspace(phi, 2.0 * math.pi - phi, n_le):  # LE arc, upper tangent point -> front -> lower
        pts.append(c1 + r1 * np.array([math.cos(a), math.sin(a)]))
    p_lo1, p_lo2 = c1 + r1 * np.array([math.cos(-phi), math.sin(-phi)]), c2 + r_te * np.array([math.cos(-phi), math.sin(-phi)])
    for t in np.linspace(0.0, 1.0, n_line + 2)[1:-1]:
        pts.append(p_lo1 + (p_lo2 - p_lo1) * t)
    for a in np.linspace(-phi, phi, n_te):  # TE arc, lower -> rear -> upper
        pts.append(c2 + r_te * np.array([math.cos(a), math.sin(a)]))
    p_up2, p_up1 = c2 + r_te * np.array([math.cos(phi), math.sin(phi)]), c1 + r1 * np.array([math.cos(phi), math.sin(phi)])
    for t in np.linspace(0.0, 1.0, n_line + 2)[1:-1]:
        pts.append(p_up2 + (p_up1 - p_up2) * t)
    return np.array(pts)


# ==================================================================== inverted NACA-4
def naca4_inverted(c, m, p, t, aoa_deg, le, n=24, flat_aft=None, te=1.5):
    """Inverted NACA-4 in the (X, Z) plane: camber points DOWN, positive AoA raises the TE (downforce).

    Same geometry as precheck.naca_surfaces (so meshes match the checked numbers) but with an open trailing edge
    of `te` mm and cosine spacing with n segments per surface. Returns (up, lo): (n + 1, 2) each, LE -> TE.
    flat_aft=(x0, deg): straight lower surface from x0 (chord fraction) to the TE at `deg` (RW main plane, C3.11.1 d).
    """
    a = math.radians(aoa_deg)
    u = np.array([math.cos(a), math.sin(a)])
    nrm = np.array([-math.sin(a), math.cos(a)])
    x = 0.5 * (1 - np.cos(np.pi * np.arange(n + 1) / n))
    yt = 5 * t * (0.2969 * np.sqrt(x) - 0.126 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4)
    yt = yt + x * (te / 2.0) / c  # open trailing edge
    yc = np.where(x < p, m / p ** 2 * (2 * p * x - x * x), m / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x - x * x))
    le = np.asarray(le, dtype=np.float64)
    up = le + (x * c)[:, None] * u + ((-yc + yt) * c)[:, None] * nrm
    lo = le + (x * c)[:, None] * u + ((-yc - yt) * c)[:, None] * nrm
    if flat_aft:
        x0, deg = flat_aft
        i0 = int(np.argmin(np.abs(x - x0)))
        X0, Z0 = lo[i0]
        k = math.tan(math.radians(deg))
        lo[i0:, 1] = Z0 + (lo[i0:, 0] - X0) * k
        te_z = lo[-1, 1] + te
        z_up0 = up[i0, 1]
        span = up[-1, 0] - up[i0, 0]
        frac = np.clip((up[i0:, 0] - up[i0, 0]) / span, 0, 1) ** 0.8
        up[i0:, 1] = np.maximum(Z0 + (up[i0:, 0] - X0) * k + te, z_up0 + (te_z - z_up0) * frac)
    return up, lo


def airfoil_ring(up, lo):
    """(up, lo) LE->TE -> closed ring: TE upper, ..., LE, ..., TE lower (2n + 1 points; apex = n is the LE)."""
    return np.vstack([up[::-1], lo[1:]])


def rotate2d(P, pivot, ang):
    P = np.asarray(P, dtype=np.float64)
    ca, sa = math.cos(ang), math.sin(ang)
    d = P - np.asarray(pivot)
    return np.asarray(pivot) + np.stack([d[:, 0] * ca - d[:, 1] * sa, d[:, 0] * sa + d[:, 1] * ca], axis=1)


def min_dist(A, B):
    A, B = np.asarray(A), np.asarray(B)
    d = np.sqrt(((A[:, None, :] - B[None, :, :]) ** 2).sum(axis=2))
    return float(d.min())


def place_next(prev_up, prev_te_x, c, m, p, t, aoa, overlap, slot, n=60):
    """Numpy port of precheck.place_next: next element above-behind, LE X = prev TE X - overlap, bisect LE Z."""
    prev_up = np.asarray(prev_up)
    x_le = prev_te_x - overlap
    lo_z, hi_z = prev_up[:, 1].min() - 20, prev_up[:, 1].max() + 150
    for _ in range(50):
        mid = (lo_z + hi_z) / 2
        up, lo = naca4_inverted(c, m, p, t, aoa, (x_le, mid), n=n, te=0.0)
        near = np.abs(lo[:, None, 0] - prev_up[None, :, 0]) < 1.0
        crosses = bool(np.any(near & (lo[:, None, 1] < prev_up[None, :, 1])))
        if crosses or min_dist(lo, prev_up) < slot:
            lo_z = mid
        else:
            hi_z = mid
    return np.array([x_le, hi_z])
