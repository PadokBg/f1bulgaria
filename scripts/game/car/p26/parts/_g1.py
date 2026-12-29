"""Helpers of the G1 driver-zone parts (nose_chassis, cockpit, halo, mirrors): crowned rounded sections, clamped
Hermite curves, the cockpit-rim rise, Z-level lofts with rounded perimeter edges, and torus-like rings.

Pure numpy, deterministic. Everything here is tangent-continuous by construction: crowns are extra corners with a large
fillet radius (never vertex nudges, which would leave kinks the C3.7 radius rules read as R ~ 0).
"""
import math

import numpy as np

from ..loft import loft
from ..mesh import MeshData, offset_polygon, polygon_area2
from ..section import rounded_chain


# ==================================================================== 1-D curves
def hermite(x, x0, x1, y0, y1, d0, d1):
    """Cubic Hermite on [x0, x1] with end values y0 / y1 and end slopes d0 / d1 (dy/dx)."""
    h = x1 - x0
    t = (x - x0) / h
    h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
    h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
    return h00 * y0 + h10 * h * d0 + h01 * y1 + h11 * h * d1


def smoothstep(t):
    t = min(max(float(t), 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


class RiseCurve:
    """Side-profile rise z(x): a lead-in function up to x0 (value z0, slope s0), then a concave arc of radius rc up to a
    straight ramp at ramp_deg, a convex arc of radius rv, and flat at z1. Tangent-continuous; the concave radius is
    the smallest concave radius of the whole profile (C3.7.3 c wants >= 50 on the Mid Chassis)."""

    def __init__(self, lead, x0, z1, rc, rv, ramp_deg):
        self.lead, self.x0 = lead, float(x0)
        self.z0 = float(lead(self.x0))
        eps = 0.5
        self.s0 = float((lead(self.x0) - lead(self.x0 - eps)) / eps)
        self.z1, self.rc, self.rv = float(z1), float(rc), float(rv)
        a0, a = math.atan(self.s0), math.radians(ramp_deg)
        rise_c = self.rc * (math.cos(a0) - math.cos(a))
        run_c = self.rc * (math.sin(a) - math.sin(a0))
        rise_v, run_v = self.rv * (1 - math.cos(a)), self.rv * math.sin(a)
        ramp = self.z1 - self.z0 - rise_c - rise_v
        if ramp < 0:
            raise ValueError("RiseCurve: the arcs alone rise more than z1 - z0 (smaller radii or a flatter ramp)")
        self.a0, self.a = a0, a
        self.xa = self.x0 + run_c  # concave arc end
        self.xb = self.xa + ramp / math.tan(a)  # ramp end
        self.xc = self.xb + run_v  # convex arc end, z = z1
        self.za = self.z0 + rise_c
        self.cc = (self.x0 - self.rc * math.sin(a0), self.z0 + self.rc * math.cos(a0))  # concave centre (above)
        self.cv = (self.xc, self.z1 - self.rv)  # convex centre (below)

    def __call__(self, x):
        x = float(x)
        if x <= self.x0:
            return float(self.lead(x))
        if x <= self.xa:
            cx, cz = self.cc
            return cz - math.sqrt(max(self.rc ** 2 - (x - cx) ** 2, 0.0))
        if x <= self.xb:
            return self.za + (x - self.xa) * math.tan(self.a)
        if x <= self.xc:
            cx, cz = self.cv
            return cz + math.sqrt(max(self.rv ** 2 - (x - cx) ** 2, 0.0))
        return self.z1

    def breakpoints(self):
        return [self.x0, self.xa, self.xb, self.xc]


# ==================================================================== crowned rounded chains
def crown_vertex(p, q, frac, outward):
    """Mid-point of the edge p -> q pushed along the unit vector `outward` by frac * |pq| (the crown's sagitta)."""
    p, q = np.asarray(p, float), np.asarray(q, float)
    return 0.5 * (p + q) + np.asarray(outward, float) * frac * float(np.linalg.norm(q - p))


def right_normal(p, q):
    """Unit normal to the right of the direction p -> q: the outside of a (y, z) half-section walked counter-clockwise
    (bottom centre -> side -> top centre, the solid on the left)."""
    d = np.asarray(q, float) - np.asarray(p, float)
    d /= np.linalg.norm(d)
    return np.array([d[1], -d[0]])


def ridge_circle(t1, apex):
    """Circle centred on y = 0 through the tangent point t1 = (y, z) and the apex (0, z_apex): (z_centre, R)."""
    ty, tz = float(t1[0]), float(t1[1])
    za = float(apex)
    R = (ty * ty + (tz - za) ** 2) / (2.0 * (za - tz))
    return za - R, R


def crowned_top_chain(lower, shoulder, r_shoulder, cf_deg, zt, ridge_r, top_frac, top_r, top_segs, arc_segs,
                      shoulder_segs=None, edge_div=None, lower_radii=None, lower_segs=None, iters=4):
    """Open half chain (y, z) from lower[0] (bottom centre) over the corners lower[1:], the shoulder, a crown vertex on
    the top panel and the R`ridge_r` spine ridge, ending at the ridge's tangent point. The ridge apex lands on zt.

    lower: [(0, zb), corner1, corner2, ...] (corners below the shoulder, their radii / segs in lower_radii / lower_segs)
    shoulder: (w_up, z_sh), the old plane's shoulder vertex (kept, so the shoulder silhouette stays where it was)
    cf_deg: the old top plane's cross-fall; the crown vertex sits on that plane's mid-span, top_frac * span above it.
    Returns (chain, feats, ridge_tangent_index, (z_centre, R) of the ridge circle)."""
    cf = math.radians(cf_deg)
    sh = np.asarray(shoulder, float)
    z_int0 = zt + ridge_r * (1.0 / math.cos(cf) - 1.0)
    y_r0 = ridge_r * math.sin(cf)
    r0 = np.array([y_r0, zt - ridge_r + math.sqrt(ridge_r ** 2 - y_r0 ** 2)])
    m = crown_vertex(sh, r0, top_frac, right_normal(sh, r0)) if top_frac > 0 else None
    vz = z_int0
    lower = [np.asarray(p, float) for p in lower]
    n_low = len(lower)
    radii = list(lower_radii) + [r_shoulder] + ([top_r] if m is not None else []) + [ridge_r, 0.0]
    segs = list(lower_segs) + [shoulder_segs if shoulder_segs is not None else arc_segs] + \
        ([top_segs] if m is not None else []) + [8, 0]
    for _ in range(iters):
        v = np.array([0.0, vz])
        mm = m if m is not None else sh + (v - sh) * 0.5
        far = np.array([-mm[0], mm[1]])  # the mirrored crown vertex: makes the ridge a symmetric interior corner
        pts = lower + [sh] + ([m] if m is not None else []) + [v, far]
        divs = edge_div if edge_div is not None else 0
        chain, feats = rounded_chain(np.array(pts), radii, segs, edge_div=divs)
        ridge_k = len(pts) - 2
        f0, f1 = feats[ridge_k]
        apex_z = float(chain[(f0 + f1) // 2][1])
        vz += zt - apex_z
        if abs(zt - apex_z) < 1e-6:
            break
    f0, f1 = feats[ridge_k]
    zc, R = ridge_circle(chain[f0], zt)
    out_feats = {"lower": [feats[i] for i in range(1, n_low)], "shoulder": feats[n_low],
                 "crown": feats[n_low + 1] if m is not None else None}
    return chain[:f0 + 1], out_feats, f0, (zc, R)


def ridge_points(t1y, zc, R, keyline_half):
    """The three fixed ridge points after the tangent point: y1, the keyline edge (keyline_half, or a third of the
    ridge where the ridge is narrower than the strip: only near the tip, outside the keyline's X range), centre (0)."""
    yk = float(keyline_half) if t1y > keyline_half + 2.0 else t1y / 3.0
    ys = [min(2 * keyline_half, 0.5 * (t1y + yk)), yk, 0.0]
    return np.array([(y, zc + math.sqrt(max(R * R - y * y, 0.0))) for y in ys])


# ==================================================================== lofts
def z_level_loft(plan_at, levels, region=0, flag=0, part=0, src=""):
    """Closed shell from plan outlines (X, Y) at Z levels (fixed point count, same start point, CCW or CW), flat
    ear-clipped caps top and bottom. plan_at(z) -> (N, 2)."""
    rings = []
    for z in levels:
        P = np.asarray(plan_at(z), float)
        rings.append(np.column_stack([P, np.full(len(P), float(z))]))
    return loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=region, flag=flag, part=part, src=src).mesh


def edge_round_levels(z0, z1, r, segs, extra=()):
    """Z levels for a slab z0..z1 whose top and bottom perimeter edges are rounded with radius r: (levels, insets),
    plus any `extra` levels (inset 0 unless they fall inside a rounding band)."""
    zs, ds = [], []
    for k in range(segs + 1):
        phi = -0.5 * math.pi + 0.5 * math.pi * k / max(segs, 1)
        zs.append(z0 + r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    for k in range(1, segs + 1):
        phi = 0.5 * math.pi * k / max(segs, 1)
        zs.append(z1 - r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    for z in extra:
        if z0 + r < z < z1 - r:
            zs.append(float(z))
            ds.append(0.0)
    order = np.argsort(zs, kind="stable")
    zs, ds = [zs[i] for i in order], [ds[i] for i in order]
    keep_z, keep_d = [], []
    for z, d in zip(zs, ds):
        if keep_z and abs(z - keep_z[-1]) < 1e-6:
            continue
        keep_z.append(z)
        keep_d.append(d)
    return keep_z, keep_d


def ring_shell(rings, region=0, flag=0, part=0, src=""):
    """Closed torus-like shell from K >= 3 closed rings of N points each, joined cyclically (ring K-1 back to ring 0).
    Outward orientation by signed volume."""
    R = np.asarray(rings, float)
    K, N, _ = R.shape
    V = R.reshape(-1, 3)
    faces = []
    for k in range(K):
        k2 = (k + 1) % K
        for j in range(N):
            j2 = (j + 1) % N
            faces.append((k * N + j, k * N + j2, k2 * N + j2, k2 * N + j))
    m = MeshData(V, faces, region, flag, part, src)
    if m.signed_volume() < 0:
        m.flip()
    return m


def rounded_plan(sharp, radii, segs, divs, inset=0.0):
    """A sharp closed plan polygon inset by `inset` (mesh.offset_polygon: > 0 moves every edge inward), then every
    corner rounded with radius max(r - inset, 0.5): the rounded corners stay concentric through the insets, so a
    Z-level loft of these outlines has perimeter edges of constant radius. Fixed point count for fixed segs / divs."""
    P = offset_polygon(np.asarray(sharp, float), inset) if inset else np.asarray(sharp, float)
    rr = [max(float(r) - inset, 0.5) for r in radii]
    pts, _ = rounded_chain(P, rr, segs, edge_div=divs, closed=True)
    return pts


def ccw(P):
    """The polygon in counter-clockwise order (same start point)."""
    P = np.asarray(P, float)
    return P if polygon_area2(P) > 0 else np.vstack([P[:1], P[1:][::-1]])
