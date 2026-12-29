"""Wing construction helpers (G4, wave 1; pure numpy): the shift-invariant slot solver, error-driven span stations,
seamless shading across split rings, convex kink blends, streamlined blades and rounded plates with gridded faces.

Everything here is deterministic and bpy-free, like the rest of p26/parts.
"""
import math

import numpy as np

from ..loft import LoftResult, ladder_cap
from ..mesh import MeshData, offset_polygon, polygon_area2
from ..section import naca4_inverted, rounded_chain, teardrop_ring


# ==================================================================== slot solver
def place_next_fast(prev_up, prev_te_x, c, m, p, t, aoa, overlap, slot, n=60, iters=50):
    """section.place_next with the same bisection (LE X = prev TE X - overlap, LE Z bisected until the next element's
    lower surface is `slot` clear of prev_up and never below it), but the airfoil is built ONCE: moving the LE in Z only
    shifts the lower surface, so each step tests the shifted point set instead of rebuilding the section (~40x faster;
    the result agrees with place_next to floating-point rounding)."""
    prev_up = np.asarray(prev_up, dtype=np.float64)
    x_le = prev_te_x - overlap
    lo_z, hi_z = prev_up[:, 1].min() - 20, prev_up[:, 1].max() + 150
    _, lo0 = naca4_inverted(c, m, p, t, aoa, (x_le, 0.0), n=n, te=0.0)
    dx = lo0[:, None, 0] - prev_up[None, :, 0]
    near = np.abs(dx) < 1.0
    dz0 = lo0[:, None, 1] - prev_up[None, :, 1]
    dx2 = dx * dx
    slot2 = slot * slot
    for _ in range(iters):
        mid = (lo_z + hi_z) / 2
        dz = dz0 + mid
        if bool(np.any(near & (dz < 0.0))) or float((dx2 + dz * dz).min()) < slot2:
            lo_z = mid
        else:
            hi_z = mid
    return np.array([x_le, hi_z])


# ==================================================================== sections
def naca4_tangent_flat(c, m, p, t, aoa_deg, le, n, deg, te=1.5):
    """section.naca4_inverted with a flat lower surface at `deg` (world slope) over the aft chord, but starting where the
    NACA lower surface itself reaches that slope, so the flat is TANGENT to it. naca4_inverted's flat_aft starts at a
    fixed chord fraction (0.70 on the RW main plane) where the surface is already steeper (~9.7 deg), which left a
    concave crease along the underside (C3.11.1 e: no concave curvature visible from below). The upper surface closes
    onto the flat exactly as in naca4_inverted. Returns (up, lo), (n + 1, 2) each, LE -> TE."""
    upf, lof = naca4_inverted(c, m, p, t, aoa_deg, le, n=400, te=te)
    ang = np.degrees(np.arctan2(np.diff(lof[:, 1]), np.diff(lof[:, 0])))
    k = int(np.argmax(ang >= deg)) if np.any(ang >= deg) else len(ang) - 1
    k = max(k, 1)
    x_f = 0.5 * (1 - np.cos(np.pi * np.arange(401) / 400))
    a0, a1 = ang[k - 1], ang[k]
    f = 0.0 if a1 == a0 else min(max((deg - a0) / (a1 - a0), 0.0), 1.0)
    x_t = 0.5 * (x_f[k] + x_f[k + 1]) * f + 0.5 * (x_f[k - 1] + x_f[k]) * (1.0 - f)
    up, lo = naca4_inverted(c, m, p, t, aoa_deg, le, n=n, te=te)
    x = 0.5 * (1 - np.cos(np.pi * np.arange(n + 1) / n))
    Xt = float(np.interp(x_t, x_f, lof[:, 0]))
    Zt = float(np.interp(x_t, x_f, lof[:, 1]))
    kk = math.tan(math.radians(deg))
    i0 = int(np.argmax(x >= x_t))
    lo[i0:, 1] = Zt + (lo[i0:, 0] - Xt) * kk
    te_z = lo[-1, 1] + te
    z_up0 = up[i0, 1]
    span = up[-1, 0] - up[i0, 0]
    frac = np.clip((up[i0:, 0] - up[i0, 0]) / span, 0, 1) ** 0.8
    up[i0:, 1] = np.maximum(Zt + (up[i0:, 0] - Xt) * kk + te, z_up0 + (te_z - z_up0) * frac)
    return up, lo


# ==================================================================== blends
def kink_blend(y, y_k, b, z0, slope):
    """C1 blend of the kinked line z = z0 (y <= y_k), z0 + slope (y - y_k) (y >= y_k) over [y_k - b, y_k + b]: a parabola
    tangent to both legs. For slope > 0 it lies on or ABOVE the kinked line (a floor stays cleared), for slope < 0 on or
    below it (a ceiling stays respected)."""
    ay = abs(float(y))
    if ay <= y_k - b:
        return float(z0)
    if ay >= y_k + b:
        return float(z0 + slope * (ay - y_k))
    return float(z0 + slope * (ay - y_k + b) ** 2 / (4.0 * b))


def smooth_min(a, b, k):
    """Polynomial smooth minimum (C1), never above min(a, b); k = blend width in value units."""
    h = max(k - abs(a - b), 0.0) / k
    return min(a, b) - h * h * k / 4.0


# ==================================================================== span stations
def adaptive_stations(section, y0, y1, max_step, tol, grid=5.0, tol_pts=None):
    """Error-driven stations on [y0, y1] (both ends included): greedily the longest steps (<= max_step) for which the
    straight loft between two stations stays within `tol` mm of the true section at every `grid` point between them.
    section(y) -> (K, d) points in a fixed order; tol_pts: optional {point index: tolerance} (e.g. a trailing edge
    whose plan curve must stay tangent-continuous at the tessellation scale). Deterministic."""
    ys = list(np.arange(y0, y1, grid)) + [y1]
    ys = np.array(sorted(set(round(float(v), 6) for v in ys)))
    secs = np.array([section(y) for y in ys])
    tols = np.full(secs.shape[1], float(tol))
    for k, v in (tol_pts or {}).items():
        tols[k] = float(v)
    out = [0]
    i = 0
    while i < len(ys) - 1:
        best = i + 1
        for j in range(i + 2, len(ys)):
            if ys[j] - ys[i] > max_step + 1e-9:
                break
            f = (ys[i + 1:j] - ys[i]) / (ys[j] - ys[i])
            lerp = secs[i][None] * (1.0 - f)[:, None, None] + secs[j][None] * f[:, None, None]
            err = np.linalg.norm(lerp - secs[i + 1:j], axis=2)  # (between, K)
            if np.any(err > tols[None, :]):
                break
            best = j
        out.append(best)
        i = best
    return [float(ys[k]) for k in out]


def inner_targets(stations, a, b, min_frac=0.4, step=None):
    """The stations strictly between a and b, dropping any closer than min_frac x step to an end (no sliver quads)."""
    st = sorted(stations)
    if step is None:
        gaps = np.diff(st) if len(st) > 1 else [b - a]
        step = float(np.median(gaps))
    lim = min_frac * step
    return [y for y in st if a + lim <= y <= b - lim]


# ==================================================================== seamless shading across split rings
def seam_normals(res, R_ext, s0, sharp_j=()):
    """Replace the side-face corner normals of loft result `res` by analytic normals taken from the EXTENDED ring
    sequence R_ext (res's rings are R_ext[s0 : s0 + res.S]; the extra rings are the neighbouring pieces' rings). Two
    pieces that share a ring then shade identically there (loft() uses one-sided differences at its end rings, which
    made a visible crease at every flap split). Same tangent rules as loft(): central in the ring direction, one-sided
    at the sharp indices (trailing edges)."""
    R = np.asarray(R_ext, dtype=np.float64)
    S, N, _ = R.shape
    m = res.mesh
    n_side = (res.S - 1) * N
    F = np.array(m.faces[:n_side], dtype=np.int64)  # (n_side, 4) quads
    s_loc, j = np.divmod(F, N)
    g = s_loc + s0
    jn = np.arange(N)
    nxt, prv = (jn + 1) % N, (jn - 1) % N
    du_c = R[:, nxt] - R[:, prv]
    du_r = R[:, nxt] - R
    du_l = R - R[:, prv]
    sv = np.arange(S)
    dv = R[np.minimum(sv + 1, S - 1)] - R[np.maximum(sv - 1, 0)]
    j0 = np.asarray(res.fj[:n_side])[:, None]
    tu = du_c[g, j]
    if len(sharp_j):
        sh = np.isin(j, list(sharp_j))
        right = sh & (j == j0)
        left = sh & (j != j0)
        tu = np.where(right[..., None], du_r[g, j], np.where(left[..., None], du_l[g, j], tu))
    nrm = np.cross(tu, dv[g, j])
    ln = np.linalg.norm(nrm, axis=2)
    nrm = nrm / np.maximum(ln, 1e-12)[..., None]
    fnrm, _ = m.face_normals()
    if float(np.einsum("fk,fck->", fnrm[:n_side], nrm)) < 0:
        nrm = -nrm
    cn = m.cn.copy() if m.cn is not None else np.full((m.n_corners(), 3), np.nan)
    starts = m._corner_starts()[:n_side]
    idx = starts[:, None] + np.arange(4)[None, :]
    ok = ln > 1e-12
    cn[idx[ok]] = nrm[ok]
    m.cn = cn
    return m


def loft_fast(rings, apex=0, sharp_j=(), region=0, flag=0, part=0, src=""):
    """loft.loft(rings, cap0="ladder", cap1="ladder", uv=False) with the same vertices, faces, orientation and face
    bookkeeping (fs / fj), but the analytic side normals computed in one vectorised pass (seam_normals over the rings
    themselves) instead of loft()'s per-corner loop - the wings' lofts were ~40 % of their build time."""
    R = np.asarray(rings, dtype=np.float64)
    S, N, _ = R.shape
    s = np.arange(S - 1)[:, None]
    j = np.arange(N)[None, :]
    j2 = (j + 1) % N
    F = np.stack(np.broadcast_arrays(s * N + j, s * N + j2, (s + 1) * N + j2, (s + 1) * N + j), axis=2).reshape(-1, 4)
    faces = [tuple(f) for f in F.tolist()]
    fs = list(np.repeat(np.arange(S - 1), N))
    fj = list(np.tile(np.arange(N), S - 1))
    for which in (0, S - 1):
        cf = ladder_cap([which * N + k for k in range(N)], apex)
        if which == 0:
            cf = [tuple(reversed(f)) for f in cf]
        faces.extend(cf)
        fs.extend([-1 if which == 0 else S - 1] * len(cf))
        fj.extend([-1] * len(cf))
    mesh = MeshData(R.reshape(-1, 3), faces, region, flag, part, src)
    if mesh.signed_volume() < 0:
        mesh.flip()
    res = LoftResult(mesh, np.array(fs, dtype=np.int32), np.array(fj, dtype=np.int32), S, N)
    seam_normals(res, R, 0, sharp_j)
    return res


# ==================================================================== streamlined blades
def blade_ring(chord, width, r_te, n_le=7, n_line=1, n_te=3):
    """Closed streamlined section (chordwise, lateral), LE at -chord/2: section.teardrop_ring (every convex radius >= r_te);
    returns (ring, apex) with apex = the LE point (the ladder-cap centre)."""
    ring = teardrop_ring(chord, width, r_te, n_le, n_line, n_te)
    return ring, (n_le - 1) // 2


def slab_blade_ring(chord, width, r_te, wedge, n_le=7, n_te=3):
    """Gate fix r2 (realism r2: the pylons' teardrop sides were twisted quads - the side line's slope changes with the
    chord - and shaded as two triangles): a CONSTANT-THICKNESS section, LE at -chord/2: a half-round nose (diameter
    `width`), flat parallel sides, a wedge of fixed length `wedge` closing to an R r_te tail. With the LE and TE lines
    linear up the blade, every loft quad is a parallelogram (planar). Same ring layout as blade_ring with n_line = 1
    (LE arc upper -> front -> lower, lower wedge start, TE arc, upper wedge start); returns (ring, apex)."""
    r = width / 2.0
    c1 = np.array([-chord / 2.0 + r, 0.0])
    c2 = np.array([chord / 2.0 - r_te, 0.0])
    xw = chord / 2.0 - float(wedge)
    if xw <= c1[0] + 1.0:
        raise ValueError(f"slab_blade_ring: chord {chord:.0f} too short for the {wedge} mm wedge")
    alpha = math.atan2(r - r_te, c2[0] - xw)  # the wedge's half angle (tangent point on the tail circle, near enough)
    pts = [c1 + r * np.array([math.cos(a), math.sin(a)]) for a in np.linspace(0.5 * math.pi, 1.5 * math.pi, n_le)]
    pts.append(np.array([xw, -r]))
    phi = 0.5 * math.pi - alpha
    pts += [c2 + r_te * np.array([math.cos(a), math.sin(a)]) for a in np.linspace(-phi, phi, n_te)]
    pts.append(np.array([xw, r]))
    return np.array(pts), (n_le - 1) // 2


def blade_z(levels, y_c, width, r_te=2.0, n_le=7, n_line=1, n_te=3, top_z=None, wedge=None, **kw):
    """A streamlined blade lofted up Z (pylons): levels = [(z, x_le, x_te)] bottom -> top; each ring is a horizontal
    blade_ring centred on Y = y_c. top_z(X) -> Z replaces the top ring's Z point by point (a buried, non-planar top that
    follows a wing's mean line). Ladder caps at the LE apex."""
    rings = []
    apex = 0
    for k, (z, x0, x1) in enumerate(levels):
        if wedge is not None:
            ring, apex = slab_blade_ring(x1 - x0, width, r_te, wedge, n_le, n_te)
        else:
            ring, apex = blade_ring(x1 - x0, width, r_te, n_le, n_line, n_te)
        X = ring[:, 0] + 0.5 * (x0 + x1)
        Z = np.full(len(ring), float(z)) if (top_z is None or k < len(levels) - 1) else np.asarray(top_z(X), float)
        rings.append(np.stack([X, y_c + ring[:, 1], Z], axis=1))
    return loft_fast(np.array(rings), apex=apex, **kw).mesh


def blade_y(stations, x_c, z_c, chord, thick, r_te=2.0, n_le=7, n_line=1, n_te=3, **kw):
    """A streamlined strut lofted along Y (a brace): section in the X-Z plane, LE forward (-X)."""
    ring, apex = blade_ring(chord, thick, r_te, n_le, n_line, n_te)
    rings = [np.stack([x_c + ring[:, 0], np.full(len(ring), float(y)), z_c + ring[:, 1]], axis=1) for y in stations]
    return loft_fast(np.array(rings), apex=apex, **kw).mesh


# ==================================================================== rounded plate with gridded faces
def _level_offsets(thick, edge_r, segs):
    """(c, inset) per level across the thickness c in [-t/2, t/2]: quarter-round edges of radius edge_r (a full round
    at t/2), `segs` steps each; the same scheme as mesh.rounded_slab."""
    c0, c1 = -0.5 * thick, 0.5 * thick
    r = min(float(edge_r), 0.5 * thick)
    cs, ds = [], []
    for k in range(segs + 1):
        phi = -0.5 * math.pi + 0.5 * math.pi * k / segs
        cs.append(c0 + r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    if c1 - c0 - 2 * r > 1e-6:
        cs.append(c1 - r)
        ds.append(0.0)
    for k in range(1, segs + 1):
        phi = 0.5 * math.pi * k / segs
        cs.append(c1 - r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    return cs, ds


def _coons(B, R, T, L):
    """Discrete transfinite (Coons) grid from four boundary polylines: B (bottom, u), R (right, v), T (top, u) and
    L (left, v), each (n, 2) with matching corners (B[0] = L[0], B[-1] = R[0], T[0] = L[-1], T[-1] = R[-1]).
    Parameters follow the boundary arc lengths. Returns (nu, nv, 2)."""
    def frac(P):
        s = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
        return s / max(s[-1], 1e-12)

    uB, uT, vL, vR = frac(B), frac(T), frac(L), frac(R)
    vbar = 0.5 * (vL + vR)
    ubar = 0.5 * (uB + uT)
    u = (1.0 - vbar)[None, :] * uB[:, None] + vbar[None, :] * uT[:, None]  # (nu, nv)
    v = (1.0 - ubar)[:, None] * vL[None, :] + ubar[:, None] * vR[None, :]
    u3, v3 = u[..., None], v[..., None]
    G = ((1 - v3) * B[:, None, :] + v3 * T[:, None, :] + (1 - u3) * L[None, :, :] + u3 * R[None, :, :]
         - ((1 - u3) * (1 - v3) * B[0] + u3 * (1 - v3) * B[-1] + (1 - u3) * v3 * T[0] + u3 * v3 * T[-1]))
    G[:, 0], G[:, -1], G[0, :], G[-1, :] = B, T, L, R
    return G


def _offset_edges(P, d_edge):
    """mesh.offset_polygon with one inward offset per edge (edge i runs from vertex i to i + 1)."""
    P = np.asarray(P, dtype=np.float64)
    n = len(P)
    inward = 1.0 if polygon_area2(P) > 0 else -1.0
    lines = []
    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        e = (b - a) / np.linalg.norm(b - a)
        lines.append((a + np.array([-e[1], e[0]]) * inward * float(d_edge[i]), e))
    out = []
    for i in range(n):
        (p1, e1), (p2, e2) = lines[i - 1], lines[i]
        m = np.array([[e1[0], -e2[0]], [e1[1], -e2[1]]])
        if abs(np.linalg.det(m)) < 1e-9:
            out.append(p2)
            continue
        t, _ = np.linalg.solve(m, p2 - p1)
        out.append(p1 + e1 * t)
    return np.array(out)


def rounded_plate(outline, patch, thick, edge_r, radii, segs, to3d, max_edge=80.0, level_segs=3, cap_inset=12.0,
                  square_edges=(), **kw):
    """A closed plate whose every edge is rounded (radius edge_r across the thickness, a full round at thick / 2) and
    whose two big faces are STRUCTURED: a border strip `cap_inset` wide (the rounded corners fan into one inner corner
    each) around a transfinite grid over four sides, so no face edge exceeds ~max_edge (AO quality, spec 5.2), no face
    is a long ear-clipped sliver and no grid vertex crowds the dense corner arcs (short, steeply bent edges read as a
    tiny radius to the validator's edge-curvature estimator and shade badly).

    outline: (M, 2) sharp closed polygon in the plate's own (a, b) plane; patch: the four outline vertex indices that
    become the grid corners, in outline order; radii / segs: per outline vertex, the corner radius at mid-thickness and
    its arc segments (0 = sharp). Concave vertices are never rounded. to3d(a, b, c) -> (N, 3) FIA points, c across the
    thickness (in [-t/2, t/2]). Edges are subdivided so opposite grid sides get equal point counts.
    square_edges: outline edge indices (edge i = vertex i -> i + 1) cut SQUARE - a flat wall across the thickness, no
    edge round, sharp plan corners at both ends: a butt joint where two plates of the same section meet (W2 gate fix
    r3, the FW footplates at Y 750), so their rounded front / rear edges run on through the joint.
    Returns MeshData (one closed shell)."""
    P = np.asarray(outline, dtype=np.float64)
    M0 = len(P)
    ccw = polygon_area2(P) > 0
    convex = []
    for i in range(M0):
        a, b, c = P[i - 1], P[i], P[(i + 1) % M0]
        cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        convex.append((cr > 0) == ccw)
    sq = set(int(e) % M0 for e in square_edges)
    sq_v = set(sq) | set((e + 1) % M0 for e in sq)  # the vertices at a square edge's ends stay sharp
    rad = [float(radii[i]) if (convex[i] and i not in sq_v) else 0.0 for i in range(M0)]
    sg = [int(segs[i]) if (convex[i] and rad[i] > 0.0) else 0 for i in range(M0)]
    cs, ds = _level_offsets(thick, edge_r, level_segs)
    d_cap = ds[0]

    def offs(d):
        if not sq:
            return offset_polygon(P, d)
        return _offset_edges(P, [0.0 if i in sq else d for i in range(M0)])

    def level_ring(d, divs):
        Q = offs(d)
        rl = [max(rad[i] - d, 0.5) if sg[i] else 0.0 for i in range(M0)]
        return rounded_chain(Q, rl, sg, edge_div=divs, closed=True)

    # the inner (sharp) outline of the face grid
    Pin = offset_polygon(P, d_cap + cap_inset) if not sq else         _offset_edges(P, [cap_inset if i in sq else d_cap + cap_inset for i in range(M0)])

    def inner_ring(divs):
        pts, corner = [], []
        for i in range(M0):
            corner.append(len(pts))
            a, b = Pin[i], Pin[(i + 1) % M0]
            pts.append(a)
            for k in range(1, divs[i] + 1):
                pts.append(a + (b - a) * (k / (divs[i] + 1)))
        return np.array(pts), corner

    # edge subdivisions: from the mid-level ring's straight runs, then balanced so opposite inner-grid sides match
    base, feats = level_ring(0.0, 0)
    divs = []
    for i in range(M0):
        p, q = base[feats[i][1]], base[feats[(i + 1) % M0][0]]
        divs.append(max(0, int(math.ceil(float(np.linalg.norm(q - p)) / max_edge)) - 1))

    def side_edges(k):
        a, b = patch[k], patch[(k + 1) % 4]
        out, i = [], a
        while i != b:
            out.append(i)
            i = (i + 1) % M0
        return out

    def counts(dv):
        return [sum(1 + dv[e] for e in side_edges(k)) + 1 for k in range(4)]

    for _ in range(256):
        cnt = counts(divs)
        if cnt[0] == cnt[2] and cnt[1] == cnt[3]:
            break
        for a_, b_ in ((0, 2), (1, 3)):
            if cnt[a_] != cnt[b_]:
                short = a_ if cnt[a_] < cnt[b_] else b_
                es = side_edges(short)
                lens = [float(np.linalg.norm(Pin[(e + 1) % M0] - Pin[e])) / (divs[e] + 1) for e in es]
                divs[es[int(np.argmax(lens))]] += 1
    else:
        raise RuntimeError("rounded_plate: could not balance the grid sides")
    rings2d = [level_ring(d, divs)[0] for d in ds]
    Mr = len(rings2d[0])
    ring_ft = level_ring(0.0, divs)[1]
    inner2d, icorner = inner_ring(divs)
    Mi = len(inner2d)
    # border point -> inner point: a corner's arc points -> that inner corner, straight-run point k -> inner run point k
    to_inner = np.zeros(Mr, dtype=np.int64)
    for i in range(M0):
        f0, f1 = ring_ft[i]
        to_inner[f0:f1 + 1] = icorner[i]
        for k in range(divs[i]):
            to_inner[(f1 + 1 + k) % Mr] = icorner[i] + 1 + k
    V = [np.asarray(to3d(r[:, 0], r[:, 1], np.full(Mr, c)), dtype=np.float64) for r, c in zip(rings2d, cs)]
    faces = []
    L = len(cs)
    for s in range(L - 1):
        for j in range(Mr):
            j2 = (j + 1) % Mr
            faces.append((s * Mr + j, s * Mr + j2, (s + 1) * Mr + j2, (s + 1) * Mr + j))
    nverts = L * Mr

    def side_idx(k):
        a, b = icorner[patch[k]], icorner[patch[(k + 1) % 4]]
        n = ((b - a) % Mi) + 1
        return [(a + t) % Mi for t in range(n)]

    S0, S1, S2, S3 = (side_idx(k) for k in range(4))
    nu, nv = len(S0), len(S1)
    G = _coons(inner2d[S0], inner2d[S1], inner2d[S2][::-1], inner2d[S3][::-1])
    for lev, flip in ((L - 1, False), (0, True)):
        c = cs[lev]
        iid = nverts + np.arange(Mi)
        V.append(np.asarray(to3d(inner2d[:, 0], inner2d[:, 1], np.full(Mi, c)), dtype=np.float64))
        nverts += Mi
        cap = []
        for j in range(Mr):  # the border strip
            j2 = (j + 1) % Mr
            a, b = int(iid[to_inner[j]]), int(iid[to_inner[j2]])
            q = (lev * Mr + j, lev * Mr + j2, b, a) if a != b else (lev * Mr + j, lev * Mr + j2, a)
            cap.append(q)
        gid = np.full((nu, nv), -1, dtype=np.int64)
        gid[:, 0] = iid[S0]
        gid[-1, :] = iid[S1]
        gid[:, -1] = iid[S2[::-1]]
        gid[0, :] = iid[S3[::-1]]
        interior = G[1:-1, 1:-1].reshape(-1, 2)
        if len(interior):
            V.append(np.asarray(to3d(interior[:, 0], interior[:, 1], np.full(len(interior), c)), dtype=np.float64))
            gid[1:-1, 1:-1] = (nverts + np.arange(len(interior))).reshape(nu - 2, nv - 2)
            nverts += len(interior)
        for i in range(nu - 1):
            for j in range(nv - 1):
                cap.append((int(gid[i, j]), int(gid[i + 1, j]), int(gid[i + 1, j + 1]), int(gid[i, j + 1])))
        faces += [tuple(reversed(q)) for q in cap] if flip else cap
    md = MeshData(np.vstack(V), faces, **kw)
    if md.signed_volume() < 0:
        md.flip()
    return md
