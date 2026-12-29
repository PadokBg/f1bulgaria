# SPDX-License-Identifier: GPL-3.0-or-later
"""Pure-numpy geometry for the P26 validator (no bpy here, so it can be reasoned about and tested alone).

Everything is in millimetres of the FIA car frame (X rearward from the front axle, Y to the driver's right,
Z up, Z = 0 the reference plane) unless a function says otherwise. Meshes are (V, T): V float64 (n, 3),
T int (m, 3) triangle vertex indices.
"""
import math

import numpy as np

# ----------------------------------------------------------------------------------------------- basics


def interp_clamped(xs, ys, x):
    """Piecewise-linear interpolation that holds the end values (numpy array or scalar x)."""
    return np.interp(x, np.asarray(xs, float), np.asarray(ys, float))


def interp_left(xs, ys, x):
    """Like interp_clamped, but at a repeated knot (a step, e.g. X 2900 in the EC plan) the value
    left of the step applies strictly left of it and the right value from the knot on."""
    xs = np.asarray(xs, float)
    ys = np.asarray(ys, float)
    x = np.atleast_1d(np.asarray(x, float))
    out = np.empty_like(x)
    for k, xv in enumerate(x):
        if xv <= xs[0]:
            out[k] = ys[0]
            continue
        if xv >= xs[-1]:
            out[k] = ys[-1]
            continue
        i = int(np.searchsorted(xs, xv, side='right')) - 1
        while i + 1 < len(xs) and xs[i + 1] == xs[i]:
            i += 1
        j = i + 1
        t = 0.0 if xs[j] == xs[i] else (xv - xs[i]) / (xs[j] - xs[i])
        out[k] = ys[i] + t * (ys[j] - ys[i])
    return out


def rotate_about_axis(P, origin, axis, angle):
    """Rodrigues rotation of points P (n,3) about the line (origin, axis) by angle (rad, right-hand rule)."""
    P = np.asarray(P, float)
    k = np.asarray(axis, float)
    k = k / np.linalg.norm(k)
    o = np.asarray(origin, float)
    v = P - o
    c, s = math.cos(angle), math.sin(angle)
    return o + v * c + np.cross(k, v) * s + np.outer(v @ k, k) * (1 - c)


def umeyama(src, dst, with_scale=True):
    """Similarity transform (s, R, t) minimising |dst - (s R src + t)|, proper rotation only."""
    src = np.asarray(src, float)
    dst = np.asarray(dst, float)
    mu_s, mu_d = src.mean(0), dst.mean(0)
    xs, xd = src - mu_s, dst - mu_d
    cov = xd.T @ xs / len(src)
    U, D, Vt = np.linalg.svd(cov)
    S = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        S[2, 2] = -1
    R = U @ S @ Vt
    var_s = (xs ** 2).sum() / len(src)
    s = float(np.trace(np.diag(D) @ S) / var_s) if with_scale else 1.0
    t = mu_d - s * R @ mu_s
    return s, R, t


def triangle_areas(V, T):
    a = V[T[:, 1]] - V[T[:, 0]]
    b = V[T[:, 2]] - V[T[:, 0]]
    return 0.5 * np.linalg.norm(np.cross(a, b), axis=1)


def triangle_normals(V, T):
    a = V[T[:, 1]] - V[T[:, 0]]
    b = V[T[:, 2]] - V[T[:, 0]]
    n = np.cross(a, b)
    ln = np.linalg.norm(n, axis=1)
    ln[ln == 0] = 1.0
    return n / ln[:, None]


def signed_volume(V, T):
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    return float(np.einsum('ij,ij->i', a, np.cross(b, c)).sum() / 6.0)


def components(n_vertices, T):
    """Connected components of a triangle soup by shared vertex indices -> label per triangle."""
    parent = np.arange(n_vertices)

    def find(i):
        root = i
        while parent[root] != root:
            root = parent[root]
        while parent[i] != root:
            parent[i], i = root, parent[i]
        return root

    for a, b, c in T:
        ra, rb, rc = find(a), find(b), find(c)
        if ra != rb:
            parent[rb] = ra
        rc = find(c)
        ra = find(a)
        if ra != rc:
            parent[rc] = ra
    roots = np.array([find(i) for i in T[:, 0]])
    _, labels = np.unique(roots, return_inverse=True)
    return labels


def edge_stats(T):
    """Directed/undirected edge usage of a triangle list: counts of boundary, non-manifold and
    inconsistently oriented edges (an edge used twice in the same direction)."""
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    und = np.sort(e, axis=1)
    key_u = und[:, 0].astype(np.int64) * (1 << 32) + und[:, 1]
    _, cnt_u = np.unique(key_u, return_counts=True)
    key_d = e[:, 0].astype(np.int64) * (1 << 32) + e[:, 1]
    _, cnt_d = np.unique(key_d, return_counts=True)
    return {
        'edges': int(len(cnt_u)),
        'boundary': int((cnt_u == 1).sum()),
        'non_manifold': int((cnt_u > 2).sum()),
        'flipped': int((cnt_d > 1).sum()),
    }

# ----------------------------------------------------------------------------------------------- 2D polygons


def polygon_area(P):
    P = np.asarray(P, float)
    x, y = P[:, 0], P[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


def points_in_polygons(pts, loops):
    """Even-odd point-in-polygon of pts (n,2) against a set of closed loops (list of (k,2))."""
    pts = np.asarray(pts, float)
    inside = np.zeros(len(pts), bool)
    x, y = pts[:, 0][:, None], pts[:, 1][:, None]
    for loop in loops:
        L = np.asarray(loop, float)
        if len(L) < 3:
            continue
        x1, y1 = L[:, 0][None, :], L[:, 1][None, :]
        x2, y2 = np.roll(L[:, 0], -1)[None, :], np.roll(L[:, 1], -1)[None, :]
        cond = (y1 > y) != (y2 > y)
        with np.errstate(divide='ignore', invalid='ignore'):
            xi = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
        cross = cond & (x < xi)
        inside ^= (cross.sum(axis=1) % 2).astype(bool)
    return inside


def segment_point_distance(pts, A, B):
    """Distance from each point (n,2|3) to each segment (m) -> (n, m)."""
    pts = np.asarray(pts, float)
    A = np.asarray(A, float)
    B = np.asarray(B, float)
    d = B - A
    dd = np.einsum('ij,ij->i', d, d)
    dd[dd == 0] = 1e-12
    w = pts[:, None, :] - A[None, :, :]
    t = np.clip(np.einsum('nmk,mk->nm', w, d) / dd[None, :], 0, 1)
    proj = A[None, :, :] + t[..., None] * d[None, :, :]
    return np.linalg.norm(pts[:, None, :] - proj, axis=2)


def loop_distance(pts, loops, chunk=None):
    """Unsigned distance from points to the boundary of a set of loops."""
    pts = np.asarray(pts, float)
    best = np.full(len(pts), np.inf)
    segA, segB = [], []
    for L in loops:
        L = np.asarray(L, float)
        segA.append(L)
        segB.append(np.roll(L, -1, axis=0))
    if not segA:
        return best
    A = np.concatenate(segA)
    B = np.concatenate(segB)
    chunk = chunk or max(1, int(1.5e6 // max(1, len(A))))
    for i in range(0, len(pts), chunk):
        best[i:i + chunk] = segment_point_distance(pts[i:i + chunk], A, B).min(axis=1)
    return best


def signed_distance_to_loops(pts, loops):
    """+ inside, - outside (even-odd)."""
    d = loop_distance(pts, loops)
    ins = points_in_polygons(pts, loops)
    return np.where(ins, d, -d)


def densify(poly, step, closed=True):
    P = np.asarray(poly, float)
    out = []
    n = len(P)
    rng = range(n) if closed else range(n - 1)
    for i in rng:
        a, b = P[i], P[(i + 1) % n]
        k = max(1, int(math.ceil(np.linalg.norm(b - a) / step)))
        for j in range(k):
            out.append(a + (b - a) * (j / k))
    if not closed:
        out.append(P[-1])
    return np.array(out)


def polygon_fill_samples(poly, step):
    """Grid samples strictly inside a polygon plus its densified boundary."""
    P = np.asarray(poly, float)
    lo, hi = P.min(0), P.max(0)
    xs = np.arange(lo[0] + step / 2, hi[0], step)
    ys = np.arange(lo[1] + step / 2, hi[1], step)
    if len(xs) and len(ys):
        gx, gy = np.meshgrid(xs, ys)
        g = np.stack([gx.ravel(), gy.ravel()], 1)
        g = g[points_in_polygons(g, [P])]
    else:
        g = np.zeros((0, 2))
    return np.concatenate([densify(P, step), g])

# ----------------------------------------------------------------------------------------------- projections


def points_in_triangles_2d(pts, tri2d, chunk=4096):
    """Whether each 2D point lies inside (or on) any of the projected triangles tri2d (m,3,2)."""
    pts = np.asarray(pts, float)
    tri2d = np.asarray(tri2d, float)
    covered = np.zeros(len(pts), bool)
    if len(tri2d) == 0 or len(pts) == 0:
        return covered
    lo = tri2d.min(axis=1)
    hi = tri2d.max(axis=1)
    a, b, c = tri2d[:, 0], tri2d[:, 1], tri2d[:, 2]
    v0, v1 = c - a, b - a
    d00 = np.einsum('ij,ij->i', v0, v0)
    d01 = np.einsum('ij,ij->i', v0, v1)
    d11 = np.einsum('ij,ij->i', v1, v1)
    den = d00 * d11 - d01 * d01
    ok = np.abs(den) > 1e-12
    a, v0, v1, d00, d01, d11, den, lo, hi = (arr[ok] for arr in (a, v0, v1, d00, d01, d11, den, lo, hi))
    eps = 1e-7
    for i in range(0, len(pts), 256):
        p = pts[i:i + 256]
        box = ((p[:, None, 0] >= lo[None, :, 0] - 1e-6) & (p[:, None, 0] <= hi[None, :, 0] + 1e-6)
               & (p[:, None, 1] >= lo[None, :, 1] - 1e-6) & (p[:, None, 1] <= hi[None, :, 1] + 1e-6))
        pi, ti = np.nonzero(box)
        if len(pi) == 0:
            continue
        v2 = p[pi] - a[ti]
        d02 = np.einsum('ij,ij->i', v0[ti], v2)
        d12 = np.einsum('ij,ij->i', v1[ti], v2)
        u = (d11[ti] * d02 - d01[ti] * d12) / den[ti]
        v = (d00[ti] * d12 - d01[ti] * d02) / den[ti]
        hit = (u >= -eps) & (v >= -eps) & (u + v <= 1 + eps)
        covered[i + np.unique(pi[hit])] = True
    return covered


def _inset_samples(poly, step, inset):
    """polygon_fill_samples with the boundary samples moved `inset` mm inward along their edge normal (W0-C: the
    comment in coverage_of_region promised this nudge but the code tested the exact boundary, so geometry that
    ends exactly on the RS edge - e.g. the FW tips at Y 675, read back through the hub-fitted frame at 674.99 -
    left a line of 'uncovered' samples)."""
    P = np.asarray(poly, float)
    if polygon_area(P) < 0:
        P = P[::-1]
    out = []
    n = len(P)

    def inward(i):
        e = P[(i + 1) % n] - P[i]
        return np.array([-e[1], e[0]]) / max(float(np.linalg.norm(e)), 1e-12)  # inward for a counter-clockwise polygon

    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        e = b - a
        L = float(np.linalg.norm(e))
        if L < 1e-9:
            continue
        nrm = inward(i)
        # the vertex sample moves along the inward bisector, so it stays inside both edges at acute corners
        bis = nrm + inward((i - 1) % n)
        bl = float(np.linalg.norm(bis))
        corner = a + (bis / bl) * inset / max(float(np.dot(bis / bl, nrm)), 0.2) if bl > 1e-9 else a + nrm * inset
        k = max(1, int(math.ceil(L / step)))
        out.append(corner)
        for j in range(1, k):
            out.append(a + e * (j / k) + nrm * inset)
    interior = polygon_fill_samples(P, step)[len(densify(P, step)):]
    return np.concatenate([np.array(out), interior]) if len(interior) else np.array(out)


def coverage_of_region(V, T, drop_axis, region_poly, step=5.0):
    """Project a mesh along drop_axis (0 X, 1 Y, 2 Z) and test which samples of region_poly (given in
    the remaining two axes, in order) it covers. Returns (fraction, uncovered_points)."""
    keep = [i for i in range(3) if i != drop_axis]
    tri2d = V[T][:, :, keep]
    samples = _inset_samples(region_poly, step, 0.25)
    covered = points_in_triangles_2d(samples, tri2d)
    return float(covered.mean()) if len(samples) else 1.0, samples[~covered]

# ----------------------------------------------------------------------------------------------- slicing


def slice_mesh(V, T, axis, value, eps=1e-6):
    """Plane section of a closed triangle mesh at coordinate `axis` = value.

    Returns a list of loops; each loop is a dict {pts: (k,2) in the other two axes (in order), faces: (k,)
    triangle index of the segment that starts at pts[i], closed: bool}. Chaining uses the mesh edge each
    crossing lies on, so it is exact for manifold input. Loops are oriented with the solid on their left
    (outer loops counter-clockwise, holes clockwise) for outward-facing meshes."""
    V = np.asarray(V, float)
    d = V[:, axis] - value
    d = np.where(np.abs(d) < eps, eps, d)  # push on-plane vertices off it
    keep = [i for i in range(3) if i != axis]
    s = np.sign(d[T])
    cross = ~((s[:, 0] == s[:, 1]) & (s[:, 1] == s[:, 2]))
    tri_ids = np.nonzero(cross)[0]
    seg_edges = []  # (edge_key_a, edge_key_b, face)
    points = {}
    for f in tri_ids:
        tri = T[f]
        crossings = []
        for k in range(3):
            i, j = tri[k], tri[(k + 1) % 3]
            if (d[i] > 0) != (d[j] > 0):
                key = (min(i, j), max(i, j))
                if key not in points:
                    t = d[i] / (d[i] - d[j])
                    points[key] = V[i] + (V[j] - V[i]) * t
                crossings.append(key)
        if len(crossings) == 2:
            # Orient the segment so that the solid (the face normal side) keeps a consistent side.
            seg_edges.append((crossings[0], crossings[1], f))
    if not seg_edges:
        return []
    # Orientation: for a triangle with normal n, the section segment direction should satisfy
    # (dir x plane_normal) . n > 0 consistently; fix per segment.
    tri_n = triangle_normals(V, T[[e[2] for e in seg_edges]])
    plane_n = np.zeros(3)
    plane_n[axis] = 1.0
    nxt = {}
    for k, (ka, kb, f) in enumerate(seg_edges):
        pa, pb = points[ka], points[kb]
        if np.dot(np.cross(pb - pa, plane_n), tri_n[k]) < 0:
            ka, kb = kb, ka
        nxt[ka] = (kb, f)
    loops = []
    seen = set()
    for start in list(nxt.keys()):
        if start in seen:
            continue
        pts, faces = [], []
        cur = start
        closed = False
        while cur in nxt and cur not in seen:
            seen.add(cur)
            pts.append(points[cur][keep])
            nb, f = nxt[cur]
            faces.append(f)
            cur = nb
            if cur == start:
                closed = True
                break
        if len(pts) >= 2:
            pts, faces = np.array(pts), np.array(faces)
            if axis == 1:
                # (X, Z) seen along +Y is a left-handed basis: reverse so the solid is on the LEFT of
                # every loop for every axis (left turn = convex, see curvature_bands).
                pts = pts[::-1].copy()
                faces = np.roll(faces[::-1], -1)
            loops.append({'pts': pts, 'faces': faces, 'closed': closed})
    return loops


_RANGE_CACHE = {}


def _poly_ranges(V, polys, axis):
    """Per-polygon min / max of one coordinate, cached per (polygon list, vertex array, axis): the validator slices the
    same parts at hundreds of planes (W0-D: 5 mm Z pitch), and walking every polygon in Python per plane dominated."""
    key = (id(polys), id(V), len(polys), axis)
    hit = _RANGE_CACHE.get(key)
    if hit is not None and hit[0] is polys and hit[1] is V:
        return hit[2], hit[3]
    lens = np.fromiter((len(p) for p in polys), dtype=np.int64, count=len(polys))
    flat = np.concatenate([np.asarray(p, dtype=np.int64) for p in polys]) if len(polys) else np.zeros(0, np.int64)
    starts = np.concatenate([[0], np.cumsum(lens)[:-1]]) if len(polys) else np.zeros(0, np.int64)
    vals = V[flat, axis] if len(flat) else np.zeros(0)
    lo = np.minimum.reduceat(vals, starts) if len(polys) else np.zeros(0)
    hi = np.maximum.reduceat(vals, starts) if len(polys) else np.zeros(0)
    if len(_RANGE_CACHE) > 64:
        _RANGE_CACHE.clear()
    _RANGE_CACHE[key] = (polys, V, lo, hi)  # holding the objects keeps their ids from being reused
    return lo, hi


def slice_polys(V, polys, axis, value, eps=1e-6):
    """slice_mesh over the SOURCE polygons (quads, n-gon caps) instead of their triangles.

    Each polygon crossing the plane contributes the segment(s) between the crossings of its boundary edges, in
    boundary order. For a loft quad between two X-stations cut by an X-plane this is exact for the bilinear patch
    the quad stands for (its X-section is the straight segment between the two longitudinal edges); cutting the
    triangles instead adds a vertex on the diagonal whose kink flips sign with the (arbitrary) diagonal choice, so
    twisted quads read as creases. Output format and orientation rule are those of slice_mesh."""
    V = np.asarray(V, float)
    d = V[:, axis] - value
    d = np.where(np.abs(d) < eps, eps, d)
    keep = [i for i in range(3) if i != axis]
    plane_n = np.zeros(3)
    plane_n[axis] = 1.0
    points = {}
    nxt = {}
    lo, hi = _poly_ranges(V, polys, axis)
    # only the polygons that straddle the plane (ascending order, so the output is the full loop's, just faster)
    for f in np.nonzero((lo < value + 2 * eps) & (hi > value - 2 * eps))[0].tolist():
        poly = np.asarray(polys[f])
        s = d[poly] > 0
        if s.all() or not s.any():
            continue
        crossings = []
        k = len(poly)
        for a in range(k):
            i, j = int(poly[a]), int(poly[(a + 1) % k])
            if (d[i] > 0) != (d[j] > 0):
                key = (min(i, j), max(i, j))
                if key not in points:
                    t = d[i] / (d[i] - d[j])
                    points[key] = V[i] + (V[j] - V[i]) * t
                crossings.append(key)
        if len(crossings) < 2 or len(crossings) % 2:
            continue
        P = V[poly]
        n = np.cross(P, np.roll(P, -1, axis=0)).sum(axis=0)  # Newell normal (outward for outward-wound polygons)
        for c in range(0, len(crossings), 2):
            ka, kb = crossings[c], crossings[c + 1]
            if np.dot(np.cross(points[kb] - points[ka], plane_n), n) < 0:
                ka, kb = kb, ka
            nxt[ka] = (kb, f)
    loops = []
    seen = set()
    for start in list(nxt.keys()):
        if start in seen:
            continue
        pts, faces = [], []
        cur = start
        closed = False
        while cur in nxt and cur not in seen:
            seen.add(cur)
            pts.append(points[cur][keep])
            nb, f = nxt[cur]
            faces.append(f)
            cur = nb
            if cur == start:
                closed = True
                break
        if len(pts) >= 2:
            pts, faces = np.array(pts), np.array(faces)
            if axis == 1:
                pts = pts[::-1].copy()
                faces = np.roll(faces[::-1], -1)
            loops.append({'pts': pts, 'faces': faces, 'closed': closed})
    return loops


def section_loops(V, T, axis, value):
    """Just the 2D point arrays of slice_mesh, closed loops only."""
    return [lp['pts'] for lp in slice_mesh(V, T, axis, value) if lp['closed'] and len(lp['pts']) >= 3]


def section_shells(V, T, axis, value, labels=None):
    """Closed section loops grouped per connected shell (labels = per-triangle component ids, computed if None).
    Interpenetrating closed shells overlap; even-odd across shells would turn every overlap into a false hole, so
    callers test points per shell (even-odd inside one shell keeps real holes) and take the union."""
    if labels is None:
        labels = components(len(V), T)
    out = []
    for c in np.unique(labels):
        loops = section_loops(V, T[labels == c], axis, value)
        if loops:
            out.append(loops)
    return out


def in_union(pts, shells):
    """Points inside the union of shells, each given as its list of section loops (even-odd within a shell)."""
    pts = np.asarray(pts, float)
    inside = np.zeros(len(pts), bool)
    for loops in shells:
        inside |= points_in_polygons(pts, loops)
    return inside


def union_area(shells, step=2.0):
    """Area of the union of per-shell regions (raster, `step` mm cells)."""
    allp = np.concatenate([np.concatenate(ls) for ls in shells]) if shells else np.zeros((0, 2))
    if not len(allp):
        return 0.0
    lo, hi = allp.min(0), allp.max(0)
    xs = np.arange(lo[0] + step / 2, hi[0], step)
    ys = np.arange(lo[1] + step / 2, hi[1], step)
    if not len(xs) or not len(ys):
        return 0.0
    gx, gy = np.meshgrid(xs, ys, indexing='ij')
    return float(in_union(np.stack([gx.ravel(), gy.ravel()], 1), shells).sum() * step * step)


def section_area(V, T, axis, value):
    """Area enclosed by the section (sum of |loop areas| with even-odd holes subtracted by sign)."""
    loops = section_loops(V, T, axis, value)
    if not loops:
        return 0.0
    # With consistent orientation (outward normals) outer loops and holes have opposite signs.
    return abs(sum(polygon_area(L) for L in loops))

# ----------------------------------------------------------------------------------------------- curvature


def curvature_bands(pts, closed=True, min_turn_deg=0.25, ignore=None, r_split=150.0, smooth_turn_deg=7.0,
                    min_spacing=1.5, info=None):
    """Radius bands of a polyline that samples a surface section (mesh = piecewise flat, so every vertex turns).

    Clean-up first, so tessellation is not mistaken for shape:
      - collinear points (a section crossing the diagonal of a planar quad) are dropped;
      - points closer than min_spacing to their neighbour are merged (a crossing right next to a vertex);
      - opposite turns of similar size on neighbouring vertices are merged (a section through a twisted, non-planar
        quad zigzags across its diagonal); the count is returned in info['twist'].
    Then consecutive turning vertices of one sign are linked into a band unless the chord between them is longer
    than r_split x their turn: such a chord is flat relative to the radius being checked, so the turns at its ends
    are separate creases (use r_split = 2 x the largest limit checked). Band radius = sum of inner chords / total
    turn: exact for a polygon inscribed in an arc, 0 for a crease; a lone vertex turning <= smooth_turn_deg is read
    as tessellation of a smooth curve (radius = mean adjacent chord / turn). Bands touching an `ignore` vertex
    (exempt zones) are dropped after the geometry is analysed, so exemptions never split a band.

    Returns dicts {radius, turn_deg, sign (+1 left = convex when the solid is on the left), point, index, vertices}."""
    P = np.asarray(pts, float)
    ig = np.zeros(len(P), bool) if ignore is None else np.asarray(ignore, bool).copy()
    P, ig = _drop_collinear(P, closed, ig)
    P, ig = _merge_close(P, ig, closed, min_spacing)
    P, ig, twist = _merge_zigzag(P, ig, closed)
    if info is not None:
        info['twist'] = info.get('twist', 0) + twist
    n = len(P)
    if n < 3:
        return []
    nxt = np.roll(P, -1, axis=0)
    prv = np.roll(P, 1, axis=0)
    a = P - prv
    b = nxt - P
    chord = np.linalg.norm(b, axis=1)          # chord i: vertex i -> i+1
    ang = np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1))
    if not closed:
        ang[0] = ang[-1] = 0.0
        chord[-1] = np.inf
    active = np.abs(ang) > math.radians(min_turn_deg)
    sgn = np.sign(ang)
    j = (np.arange(n) + 1) % n
    link = active & active[j] & (sgn == sgn[j]) & (chord <= r_split * np.maximum(np.abs(ang), np.abs(ang[j])))
    if not closed:
        link[-1] = False
    bands = []
    seen = np.zeros(n, bool)
    starts = [i for i in range(n) if active[i] and not link[(i - 1) % n]]
    if not starts and active.all() and link.all():
        starts = [0]  # the whole loop is one band (a circle)
    for s0 in starts:
        run, k = [s0], s0
        seen[s0] = True
        csum = 0.0
        while link[k] and not seen[(k + 1) % n]:
            csum += chord[k]
            k = (k + 1) % n
            run.append(k)
            seen[k] = True
        if link[k] and (k + 1) % n == s0:
            csum += chord[k]  # closed full loop
        if ig[run].any():
            continue
        turn = float(np.abs(ang[run]).sum())
        if len(run) == 1:
            i = run[0]
            radius = 0.5 * (chord[i] + chord[(i - 1) % n]) / turn if turn <= math.radians(smooth_turn_deg) else 0.0
        else:
            radius = csum / turn
        mid = run[len(run) // 2]
        bands.append({'radius': float(radius), 'turn_deg': math.degrees(turn), 'sign': int(sgn[run[0]]),
                      'index': int(mid), 'point': P[mid].tolist(), 'vertices': len(run)})
    return bands


def _merge_close(P, ig, closed, min_spacing):
    """Merge neighbours closer than min_spacing into their midpoint (ignore flags OR-ed)."""
    P = P.copy()
    ig = ig.copy()
    while len(P) > 3:
        nxt = np.roll(P, -1, axis=0) if closed else P[1:]
        d = np.linalg.norm(nxt - (P if closed else P[:-1]), axis=1)
        k = int(np.argmin(d))
        if d[k] >= min_spacing:
            break
        k2 = (k + 1) % len(P)
        P[k] = (P[k] + P[k2]) / 2
        ig[k] = ig[k] | ig[k2]
        P = np.delete(P, k2, axis=0)
        ig = np.delete(ig, k2)
    return P, ig


def _merge_zigzag(P, ig, closed, similar=0.35, max_chord=25.0, min_deg=0.5):
    """Merge vertex pairs whose turns are opposite and of similar size (a twisted quad's diagonal kink)."""
    twist = 0
    while len(P) > 3:
        n = len(P)
        a = P - np.roll(P, 1, axis=0)
        b = np.roll(P, -1, axis=0) - P
        ang = np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1))
        chord = np.linalg.norm(b, axis=1)
        idx = np.arange(n) if closed else np.arange(1, n - 2)
        k = (idx + 1) % n
        t1, t2 = ang[idx], ang[k]
        hit = ((np.abs(t1) > math.radians(min_deg)) & (np.abs(t2) > math.radians(min_deg)) & (np.sign(t1) != np.sign(t2))
               & (np.abs(np.abs(t1) - np.abs(t2)) <= similar * np.maximum(np.abs(t1), np.abs(t2))) & (chord[idx] <= max_chord))
        if not hit.any():
            break
        i = int(idx[np.argmax(hit)])
        j = (i + 1) % n
        P = P.copy()
        P[i] = (P[i] + P[j]) / 2
        ig = ig.copy()
        ig[i] = ig[i] | ig[j]
        P = np.delete(P, j, axis=0)
        ig = np.delete(ig, j)
        twist += 1
    return P, ig, twist


def _drop_collinear(P, closed, ignore, eps_deg=0.05):
    keep = np.ones(len(P), bool)
    changed = True
    while changed and keep.sum() > 3:
        changed = False
        idx = np.nonzero(keep)[0]
        Q = P[idx]
        if closed:
            a = Q - np.roll(Q, 1, axis=0)
            b = np.roll(Q, -1, axis=0) - Q
            cand = np.arange(len(Q))
        else:
            a = Q[1:-1] - Q[:-2]
            b = Q[2:] - Q[1:-1]
            cand = np.arange(1, len(Q) - 1)
        la = np.linalg.norm(a, axis=1)
        lb = np.linalg.norm(b, axis=1)
        cr = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
        dt = (a * b).sum(1)
        ang = np.degrees(np.abs(np.arctan2(cr, dt)))
        tiny = (la < 1e-6) | (lb < 1e-6) | ((ang < eps_deg) & (dt > 0))
        if tiny.any():
            # remove every other flagged point per pass so neighbours are re-evaluated
            flagged = cand[tiny]
            drop = flagged[::2]
            keep[idx[drop]] = False
            changed = True
    return P[keep], (None if ignore is None else ignore[keep])


def flood_region(shells, box, seed, step=5.0):
    """Free (non-solid) cells of a section reachable from `seed` inside `box` = (x0, y0, x1, y1); `shells` is a list
    of per-shell loop lists (union of shells). Returns (mask, xs, ys, leaked): leaked = the region touches the box
    border (not enclosed)."""
    xs = np.arange(box[0], box[2] + 1e-9, step)
    ys = np.arange(box[1], box[3] + 1e-9, step)
    gx, gy = np.meshgrid(xs, ys, indexing='ij')
    solid = in_union(np.stack([gx.ravel(), gy.ravel()], 1), shells).reshape(gx.shape)
    i0 = int(np.argmin(np.abs(xs - seed[0])))
    j0 = int(np.argmin(np.abs(ys - seed[1])))
    mask = np.zeros_like(solid)
    if solid[i0, j0]:
        return mask, xs, ys, False
    stack = [(i0, j0)]
    mask[i0, j0] = True
    leaked = False
    while stack:
        i, j = stack.pop()
        if i in (0, len(xs) - 1) or j in (0, len(ys) - 1):
            leaked = True
        for a, b in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
            if 0 <= a < len(xs) and 0 <= b < len(ys) and not mask[a, b] and not solid[a, b]:
                mask[a, b] = True
                stack.append((a, b))
    return mask, xs, ys, leaked


def free_run(shells, start, direction, step=0.5, max_len=2000.0):
    """Distance from `start` along `direction` (2D) to the first point inside the union of shells (max_len if none)."""
    d = np.asarray(direction, float)
    d = d / np.linalg.norm(d)
    t = np.arange(0.0, max_len + step, step)
    pts = np.asarray(start, float)[None, :] + t[:, None] * d[None, :]
    ins = in_union(pts, shells)
    k = np.nonzero(ins)[0]
    return float(t[k[0]]) if len(k) else float(max_len)


def order_ring(P2):
    """Order 2D points of one closed ring by angle about their centroid."""
    c = P2.mean(0)
    return P2[np.argsort(np.arctan2(P2[:, 1] - c[1], P2[:, 0] - c[0]))]


def loop_is_ccw(P):
    return polygon_area(P) > 0

# ----------------------------------------------------------------------------------------------- misc 3D


def capsule_samples(a, b, step=5.0):
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    k = max(2, int(math.ceil(np.linalg.norm(b - a) / step)) + 1)
    t = np.linspace(0, 1, k)[:, None]
    return a + (b - a) * t


def rotated_box_fit(P, yaw_max_deg, pitch_max_deg, box, step_deg=1.0):
    """Smallest axis-aligned extent of points P after rotation about Y (pitch) then Z (yaw) within limits.
    Returns (fits, best_extent, (pitch, yaw)). `box` = [dx, dy, dz] limits (Aperture RV)."""
    P = np.asarray(P, float) - np.asarray(P, float).mean(0)
    best = None
    for yaw in np.arange(-yaw_max_deg, yaw_max_deg + 1e-9, step_deg):
        cy, sy = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
        Rz = np.array([[cy, -sy, 0], [sy, cy, 0], [0, 0, 1]])
        for pitch in np.arange(-pitch_max_deg, pitch_max_deg + 1e-9, step_deg):
            cp, sp = math.cos(math.radians(pitch)), math.sin(math.radians(pitch))
            Ry = np.array([[cp, 0, sp], [0, 1, 0], [-sp, 0, cp]])
            # Box frame -> car: R = Rz @ Ry; car -> box frame: R.T
            Q = P @ (Rz @ Ry)
            ext = Q.max(0) - Q.min(0)
            over = np.maximum(ext - np.asarray(box, float), 0).sum()
            if best is None or over < best[0] or (over == best[0] and ext[0] < best[1][0]):
                best = (over, ext, (float(pitch), float(yaw)))
    return best[0] <= 1e-6, best[1].tolist(), best[2]


def srgb_to_linear(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def hex_rgb(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], float)


def rel_luminance(h):
    r, g, b = srgb_to_linear(hex_rgb(h) / 255.0)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(h1, h2):
    a, b = rel_luminance(h1), rel_luminance(h2)
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def lab_L(h):
    """CIELAB L* (D65) of an sRGB hex colour."""
    y = rel_luminance(h)
    f = y ** (1 / 3) if y > (6 / 29) ** 3 else y / (3 * (6 / 29) ** 2) + 4 / 29
    return 116 * f - 16


def oklab(lin):
    r, g, b = lin
    l_ = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m_ = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s_ = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_, m_, s_ = (math.copysign(abs(x) ** (1 / 3), x) for x in (l_, m_, s_))
    return (0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
            1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
            0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_)


MACHADO = {
    'protan': ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    'deutan': ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    'tritan': ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}


def cvd(lin, kind):
    if kind == 'normal':
        return tuple(lin)
    m = MACHADO[kind]
    return tuple(max(0.0, min(1.0, sum(m[i][j] * lin[j] for j in range(3)))) for i in range(3))


def delta_e_ok(h1, h2, kind='normal'):
    a = cvd(srgb_to_linear(hex_rgb(h1) / 255.0), kind)
    b = cvd(srgb_to_linear(hex_rgb(h2) / 255.0), kind)
    return 100 * math.dist(oklab(a), oklab(b))


def raster_triangles(uv_tris, width, height):
    """Rasterise UV triangles (m,3,2) in [0,1] into a boolean coverage image (height, width), pixel centres."""
    img = np.zeros((height, width), bool)
    for tri in np.asarray(uv_tris, float):
        p = tri * np.array([width, height])
        lo = np.floor(p.min(0)).astype(int)
        hi = np.ceil(p.max(0)).astype(int)
        lo = np.clip(lo, 0, [width - 1, height - 1])
        hi = np.clip(hi, 0, [width - 1, height - 1])
        xs = np.arange(lo[0], hi[0] + 1) + 0.5
        ys = np.arange(lo[1], hi[1] + 1) + 0.5
        if len(xs) == 0 or len(ys) == 0:
            continue
        gx, gy = np.meshgrid(xs, ys)
        pts = np.stack([gx.ravel(), gy.ravel()], 1)
        inside = points_in_triangles_2d(pts, p[None])
        sub = inside.reshape(gy.shape)
        img[lo[1]:hi[1] + 1, lo[0]:hi[0] + 1] |= sub
    return img


def dilate(img, radius):
    """Binary dilation by a disc of `radius` pixels (numpy only)."""
    out = img.copy()
    r = int(math.ceil(radius))
    ys, xs = np.nonzero(img)
    if len(ys) == 0:
        return out
    h, w = img.shape
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dy * dy > radius * radius:
                continue
            y2, x2 = ys + dy, xs + dx
            ok = (y2 >= 0) & (y2 < h) & (x2 >= 0) & (x2 < w)
            out[y2[ok], x2[ok]] = True
    return out
