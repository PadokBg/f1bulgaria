"""Floor and diffuser geometry shared by the part builders (p26/parts/floor.py, diffuser.py, rear_body.py) and the
validator (p26/validate_floor.py, validate_regs.py). Pure numpy, no package-relative imports: the validator imports it
as a top-level module (validate.py puts p26/ on sys.path), the builders as p26.floor_geom.

1. The diffuser roof law (G3, wave 1). RV-FLOOR-BODY (Section C appendix, floor body volume) removes the tunnel below
   the straight line from (XR - 525, Z 50) to (XR + 300, Z 165) inboard of Y 345, so the roof underside may not dip
   below that line: the W0 PCHIP roof (40 % of the rise at 55 % of the length) sat up to 17 mm inside the removed
   tunnel. The roof is now that straight ramp with a convex circular blend (radius blend_R, tangent to the Z 50 floor
   ahead of the ramp's start and to the ramp): a convex fillet only removes material, so the blend stays on the legal
   side of both lines. Main Floor surfaces need R >= 25 (C3.5), blend_R is far above that.
2. The floor's regulation volumes, built from the numbers in regs_2026_envelopes.json["floor"] (the regulation text is
   not in this repository): membership tests and an excess distance (mm) for vertices.
"""
import math

import numpy as np


# ==================================================================== diffuser roof
class RoofLaw:
    """Z(x) of the diffuser roof underside. Callable on scalars and arrays."""

    def __init__(self, dfz):
        self.x0, self.x1 = float(dfz["X"][0]), float(dfz["X"][1])
        self.z0, self.z1 = float(dfz["roof_Z"][0]), float(dfz["roof_Z"][1])
        self.slope = (self.z1 - self.z0) / (self.x1 - self.x0)
        th = math.atan(self.slope)
        self.R = float(dfz.get("blend_R", 0.0))
        self.T = self.R * math.tan(0.5 * th)  # tangent length on both lines
        self.xa = self.x0 - self.T  # blend start (on the Z z0 floor)
        self.xb = self.x0 + self.T * math.cos(th)  # blend end (on the ramp)

    def __call__(self, x):
        xa = np.asarray(x, dtype=np.float64)
        scalar = xa.ndim == 0
        xa = np.atleast_1d(xa)
        ramp = self.z0 + self.slope * (xa - self.x0)
        z = np.where(xa <= self.x0, self.z0, ramp)
        if self.R > 0:
            m = (xa > self.xa) & (xa < self.xb)
            dx = xa[m] - self.xa
            z[m] = self.z0 + self.R - np.sqrt(np.maximum(self.R * self.R - dx * dx, 0.0))
        z = np.where(xa >= self.x1, self.z1 + self.slope * (xa - self.x1), z)
        return float(z[0]) if scalar else z

    @property
    def start_x(self):
        """Where the roof leaves the Z z0 floor plane (the blend start)."""
        return self.xa if self.R > 0 else self.x0


def roof_law(dfz):
    """The diffuser roof underside law for the design's `diffuser` section (see the module docstring)."""
    return RoofLaw(dfz)


# ==================================================================== 2D polygons
def poly_contains(poly, P):
    """Even-odd point in polygon for (N, 2) points; boundary points count as inside within 1e-9."""
    Q = np.asarray(poly, dtype=np.float64)
    P = np.atleast_2d(np.asarray(P, dtype=np.float64))
    x, y = P[:, 0], P[:, 1]
    inside = np.zeros(len(P), dtype=bool)
    n = len(Q)
    for i in range(n):
        (x1, y1), (x2, y2) = Q[i], Q[(i + 1) % n]
        cond = (y1 > y) != (y2 > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            xc = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
        inside ^= cond & (x < xc)
    return inside | (poly_distance(Q, P) < 1e-9)


def poly_distance(poly, P):
    """Unsigned distance from (N, 2) points to the polygon's boundary."""
    Q = np.asarray(poly, dtype=np.float64)
    P = np.atleast_2d(np.asarray(P, dtype=np.float64))
    best = np.full(len(P), np.inf)
    n = len(Q)
    for i in range(n):
        a, b = Q[i], Q[(i + 1) % n]
        ab = b - a
        L2 = float(ab @ ab)
        t = np.clip(((P - a) @ ab) / L2, 0.0, 1.0) if L2 > 0 else np.zeros(len(P))
        d = np.linalg.norm(P - (a + t[:, None] * ab), axis=1)
        best = np.minimum(best, d)
    return best


def poly_excess(poly, P):
    """0 inside, else the distance to the polygon (mm)."""
    inside = poly_contains(poly, P)
    return np.where(inside, 0.0, poly_distance(poly, P))


def fillet_polygon(poly, radii, seg_deg=2.0):
    """A closed polygon with circular fillets at chosen vertices ({index: radius}); densely sampled."""
    Q = np.asarray(poly, dtype=np.float64)
    n = len(Q)
    out = []
    for i in range(n):
        r = float(radii.get(i, 0.0))
        C = Q[i]
        if r <= 0:
            out.append(C)
            continue
        A, B = Q[i - 1], Q[(i + 1) % n]
        u1, u2 = (A - C) / np.linalg.norm(A - C), (B - C) / np.linalg.norm(B - C)
        ang = math.acos(float(np.clip(u1 @ u2, -1.0, 1.0)))
        t = r / math.tan(0.5 * ang)
        T1, T2 = C + u1 * t, C + u2 * t
        bis = (u1 + u2) / np.linalg.norm(u1 + u2)
        cen = C + bis * (r / math.sin(0.5 * ang))
        a1 = math.atan2(T1[1] - cen[1], T1[0] - cen[0])
        a2 = math.atan2(T2[1] - cen[1], T2[0] - cen[0])
        da = (a2 - a1 + math.pi) % (2 * math.pi) - math.pi
        k = max(2, int(abs(math.degrees(da)) / seg_deg))
        for s in range(k + 1):
            a = a1 + da * s / k
            out.append(cen + r * np.array([math.cos(a), math.sin(a)]))
    return np.array(out)


def lin(xs, ys, x):
    return np.interp(np.asarray(x, dtype=np.float64), np.asarray(xs, dtype=np.float64), np.asarray(ys, dtype=np.float64))


# ==================================================================== regulation volumes (regs["floor"])
def sym(poly):
    """Half polygon given for Y >= 0 (first and last point on Y = 0) -> the full symmetric polygon."""
    Q = [tuple(p) for p in poly]
    back = [(x, -y) for x, y in reversed(Q) if y > 0]
    return Q + back


def floor_body_excess(F, P):
    """Excess (mm, 0 = inside) of (N, 3) FIA points w.r.t. RV-FLOOR-BODY, from its construction data F =
    regs['floor']['floor_body_RV']: part 1 (the stepped centre: Z-0 plan polygon, the outboard trim plane, the top sheet
    on Y = 0, the raked front plane) united with part 2 (the Z-50 plan, the top sheets on Y = 0 and on X-planes, less
    the rear-corner block, the diffuser tunnel and the block outboard of the diffuser)."""
    return np.minimum(floor_body_part1_excess(F["part1"], P), floor_body_part2_excess(F["part2"], P))


def floor_body_part1_excess(p1, P):
    """Excess w.r.t. RV-FLOOR-BODY part 1 alone (the stepped centre, the only floor body below Z 50)."""
    P = np.atleast_2d(np.asarray(P, dtype=np.float64))
    X, Y, Z = P[:, 0], np.abs(P[:, 1]), P[:, 2]
    e1 = poly_excess(sym(p1["plan_XY"]), np.c_[X, Y])
    tp = p1["trim_plane"]  # Z >= k (|Y| - y0) outboard of y0
    e1 = np.maximum(e1, np.clip(tp["k"] * (Y - tp["Y0"]) - Z, 0.0, None))
    e1 = np.maximum(e1, np.clip(-Z, 0.0, None))
    e1 = np.maximum(e1, np.clip(Z - lin(*zip(*p1["top_sheet_XZ"]), X), 0.0, None) * (X >= p1["top_sheet_XZ"][0][0]))
    e1 = np.maximum(e1, np.clip(Z - p1["Z_max"], 0.0, None))
    fr = p1["front_plane"]  # X >= x0 - (x0 - x_top) Z / z_top
    return np.maximum(e1, np.clip(fr["X0"] - (fr["X0"] - fr["X_at_Ztop"]) * Z / fr["Ztop"] - X, 0.0, None))


def floor_body_part2_excess(p2, P):
    """Excess w.r.t. RV-FLOOR-BODY part 2 alone (the Z-50 floor, less the corner block, tunnel and rear block)."""
    P = np.atleast_2d(np.asarray(P, dtype=np.float64))
    X, Y, Z = P[:, 0], np.abs(P[:, 1]), P[:, 2]
    e2 = poly_excess(sym(p2["plan_XY"]), np.c_[X, Y])
    e2 = np.maximum(e2, np.clip(p2["Z"][0] - Z, 0.0, None))
    e2 = np.maximum(e2, np.clip(Z - p2["Z"][1], 0.0, None))
    sx = p2["top_sheet_XZ"]
    e2 = np.maximum(e2, np.clip(Z - lin(*zip(*sx), X), 0.0, None))
    ys = p2["edge_sheet_YZ"]
    in_x = (X >= ys["X"][0]) & (X <= ys["X"][1]) & (Y >= ys["YZ"][0][0])
    e2 = np.maximum(e2, np.clip(Z - lin(*zip(*ys["YZ"]), Y), 0.0, None) * in_x)
    # removed regions: a point inside them is outside part 2 by its distance to their boundary (approximate: the
    # smallest escape along one axis)
    cb = p2["corner_block"]
    (xa, ya), (xb, yb) = cb["trim_line_XY"]
    outboard = (Y - ya) - (yb - ya) / (xb - xa) * (X - xa) > 0
    inb = (X > cb["X"][0]) & (X < cb["X"][1]) & (Y < cb["Y_max"]) & (Z > cb["Z"][0]) & (Z < cb["Z"][1]) & outboard
    esc = np.minimum.reduce([Z - cb["Z"][0], X - cb["X"][0], cb["X"][1] - X])
    e2 = np.where(inb, np.maximum(e2, esc), e2)
    tn = p2["tunnel"]
    zl = tn["Z"][0] + (tn["Z"][1] - tn["Z"][0]) * (X - tn["X"][0]) / (tn["X"][1] - tn["X"][0])
    intn = (X > tn["X"][0]) & (X < tn["X"][1]) & (Y < tn["Y_half"]) & (Z > tn["Z"][0]) & (Z < zl)
    esc = np.minimum.reduce([zl - Z, tn["Y_half"] - Y])
    e2 = np.where(intn, np.maximum(e2, esc), e2)
    rb = p2["rear_block"]
    inr = (X > rb["X"][0]) & (X < rb["X"][1]) & (Y > rb["Y"][0]) & (Y < rb["Y"][1]) & (Z > rb["Z"][0]) & (Z < rb["Z"][1])
    esc = np.minimum.reduce([rb["Z"][1] - Z, Y - rb["Y"][0], rb["Y"][1] - Y])
    return np.where(inr, np.maximum(e2, esc), e2)


def prism_excess(R, P):
    """Excess w.r.t. a vertical prism {'plan_XY' (half, Y >= 0 side), 'Z': [lo, hi], optional 'top_plane':
    {'X0', 'Z0', 'dZ_dX'} (Z <= Z0 + dZ_dX (X - X0)), 'top_sheet_XZ', 'edge_line_XY' (|Y| <= line)}."""
    P = np.atleast_2d(np.asarray(P, dtype=np.float64))
    X, Y, Z = P[:, 0], np.abs(P[:, 1]), P[:, 2]
    e = poly_excess(R["plan_XY"], np.c_[X, Y])
    e = np.maximum(e, np.clip(R["Z"][0] - Z, 0.0, None))
    e = np.maximum(e, np.clip(Z - R["Z"][1], 0.0, None))
    if "top_plane" in R:
        tp = R["top_plane"]
        e = np.maximum(e, np.clip(Z - (tp["Z0"] + tp["dZ_dX"] * (X - tp["X0"])), 0.0, None))
    if "top_sheet_XZ" in R:
        e = np.maximum(e, np.clip(Z - lin(*zip(*R["top_sheet_XZ"]), X), 0.0, None))
    if "edge_line_XY" in R:
        e = np.maximum(e, np.clip(Y - lin(*zip(*R["edge_line_XY"]), X), 0.0, None))
    if "edge_sheet_YZ" in R:
        ys = R["edge_sheet_YZ"]
        e = np.maximum(e, np.clip(Z - lin(*zip(*ys), Y), 0.0, None) * (Y >= ys[0][0]))
    return e


def main_floor_excess(F, P):
    """Main Floor (Floor Body + Floor Foot + Floor Sidewall) plus the Floor Corner: the union of their volumes."""
    return np.minimum.reduce([floor_body_excess(F["floor_body_RV"], P), prism_excess(F["floor_foot_RV_plan"], P),
                              prism_excess(F["floor_corner_RV_plan"], P), prism_excess(F["floor_sidewall_RV_plan"], P)])
