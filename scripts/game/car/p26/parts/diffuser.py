"""Diffuser X ~2850 -> 3700, +-345 (carbon): the roof plate over the two tunnels, the tunnel walls / Floor Sidewalls,
two fence pairs, the gurney lip and the Floor Winglets (spec 1.3 "Floor, edges and diffuser"; W1 G3).

No mouse-hole (originality list). The roof underside follows p26/floor_geom.RoofLaw: the straight regulation ramp
(RV-FLOOR-BODY's tunnel line, Z 50 at X 2875 -> Z 165 at X 3700) with a convex R400 blend that starts it 28 mm ahead of
X 2875 (the rear body's bottom, Z 52 up to X 2875 and roof + 6 aft of it, stays buried in the 12 mm plate). The roof's
last 45 mm rise 8 mm into a gurney lip. The walls stand at Y 345-357 from the floor (Z 50, X < 3065) or Z 36 (the
Floor Sidewall) to a top that climbs under the RV sheet to Z 242 at the exit. Fences: curved leading 210 mm, straight
(0 deg) trailing part. Every piece is a _plate shell (rounded R3-R5 edges, <= 80 mm faces).
"""
import math

import numpy as np

from .. import floor_geom
from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, extrude
from ..section import rotate2d, teardrop_ring
from ._plate import Mesh2D, coons, plate, round_rim

NAME = "diffuser"
C = reg.REGION["carbon"]
ROOF_T = 12.0  # roof plate thickness (rear_body.py buries its bottom at roof + ROOF_T / 2)


def roof_fn(d):
    """Diffuser roof underside Z(X) for the design's `diffuser` section (p26/floor_geom.RoofLaw). Shared with the rear
    body, whose bottom is buried in the roof plate aft of the diffuser start (W0-D)."""
    return floor_geom.roof_law(d)


def _xs(x0, x1, dx_max, must=()):
    n = max(1, int(math.ceil((x1 - x0) / dx_max)))
    xs = list(np.linspace(x0, x1, n + 1))
    for m in must:
        if x0 < m < x1:
            xs.append(float(m))
    xs = sorted(xs)
    out = [xs[0]]
    for x in xs[1:]:
        if x - out[-1] > 8.0:
            out.append(x)
        elif x in must:
            out[-1] = x
    out[-1] = x1
    return np.array(out)


def _lin(pts, x):
    P = np.asarray(pts, dtype=np.float64)
    return np.interp(x, P[:, 0], P[:, 1])


def _smooth(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def vault(d):
    """A(x, y) >= 0: the tunnels' arch above the roof law aft of the rear body (0 inboard of vault.Y[0] and at the wall)."""
    v = d.get("vault")
    if not v:
        return lambda x, y: np.zeros(np.broadcast(np.asarray(x), np.asarray(y)).shape)
    x0, x1 = float(v["X0"]), float(d["X"][1])
    ya, yb = v["Y"]
    rise = float(v["rise"])

    def A(x, y):
        s = _smooth((np.asarray(x, dtype=np.float64) - x0) / (x1 - x0))
        u = np.clip((np.abs(np.asarray(y, dtype=np.float64)) - ya) / (yb - ya), 0.0, 1.0)
        return rise * s * np.sin(math.pi * u)
    return A


def roof(d, law, lod):
    """The roof plate over both tunnels (|Y| <= 347: its sides are buried in the walls)."""
    x0, x1 = law.start_x, float(d["X"][1])
    hw = float(d["half_w"]) + 2.0
    gx0, gx1 = d["gurney_X"]
    g = float(d["gurney"])
    if lod > 0:
        prof = [(x0, law(x0)), (x1, law(x1)), (x1, law(x1) + ROOF_T + g), (x0, law(x0) + ROOF_T)]
        if lod == 1:
            mid = 0.5 * (x0 + x1)
            prof = [(x0, law(x0)), (mid, law(mid)), (x1, law(x1)), (x1, law(x1) + ROOF_T + g), (mid, law(mid) + ROOF_T),
                    (x0, law(x0) + ROOF_T)]
        m = extrude(prof, -hw, hw, lambda a, b, c: np.stack([a, c, b], axis=1), region=C, src=NAME + ":roof")
        return m
    gr = d["grid"]
    xv = float(d["vault"]["X0"]) if d.get("vault") else x1
    # coarse under the rear body (hidden from above), dx_max through the vaults, dense at the gurney lip
    xs = np.concatenate([_xs(x0, xv, 170.0), _xs(xv, x1, float(gr["dx_max"]), must=(gx0, 0.5 * (gx0 + gx1)))[1:]])
    yh = np.array([float(v) for v in gr["Y"]])
    yh[-1] = hw
    ys = np.concatenate([-yh[:0:-1], yh])
    G = np.stack(np.meshgrid(xs, ys, indexing="ij"), axis=2)
    m2 = Mesh2D()
    m2.add_grid(G, "roof")
    A = vault(d)

    def surf(P, h):
        x = P[:, 0]
        top = ROOF_T + g * _smooth((x - gx0) / (gx1 - gx0))
        return np.stack([x, P[:, 1], law(x) + A(x, P[:, 1]) + h * top], axis=1)

    rr = float(d["gurney_rim_r"])

    def rim_r(P):
        return np.where(P[:, 0] > x1 - 0.5, rr, 0.0)  # only the trailing edge is rounded (sides / front are buried)

    return plate(m2, surf, round_rim(rim_r, 2), smooth_deg=70.0, src=NAME + ":roof", region=C)


def sidewall(d, lod):
    """Tunnel wall + Floor Sidewall (right side, Y 345-357), a plate in the (X, Z) plane."""
    sw = d["sidewall"]
    (ya, yb), (xa, xb) = sw["Y"], sw["X"]
    bot, top = sw["bottom"], sw["top"]
    if lod > 0:
        xs = [xa, 2900.0, 3065.0, 3325.0, xb] if lod == 1 else [xa, 3065.0, xb]
        poly = [(x, float(_lin(bot, x))) for x in xs] + [(x, float(_lin(top, x))) for x in xs[::-1]]
        return extrude(poly, ya, yb, lambda a, b, c: np.stack([a, c, b], axis=1), region=C, src=NAME + ":floor_sidewall")
    xs = _xs(xa, xb, 110.0, must=[3065.0, 3150.0, 3325.0, 3450.0])
    nv = 4
    B = np.stack([xs, _lin(bot, xs)], axis=1)
    T = np.stack([xs, _lin(top, xs)], axis=1)
    L = np.stack([np.full(nv, xa), np.linspace(B[0, 1], T[0, 1], nv)], axis=1)
    R = np.stack([np.full(nv, xb), np.linspace(B[-1, 1], T[-1, 1], nv)], axis=1)
    m2 = Mesh2D()
    m2.add_grid(coons(B, T, L, R), "wall")

    def surf(P, h):
        return np.stack([P[:, 0], ya + h * (yb - ya), P[:, 1]], axis=1)

    r = float(sw["rim_r"])

    def rim_r(P):
        return np.where(P[:, 0] < xa + 0.5, 0.0, r)  # the front end is buried in the floor plate

    return plate(m2, surf, round_rim(rim_r, 2), smooth_deg=70.0, src=NAME + ":floor_sidewall", region=C)


def fence(d, fe, law, lod, A=None):
    """One fence (right side): a plate in the (X, Z) plane on a curved plan centreline, its top buried in the roof."""
    x0, x1 = fe["X"]
    xs0 = float(fe["straight_from_X"])
    y0, sweep = float(fe["Y"]), float(fe["sweep"])
    t = float(d["fence_thick"])
    zb0, zb1 = fe["bottom_Z"]

    def yc(x):
        return y0 + sweep * (1.0 - _smooth((np.asarray(x, dtype=np.float64) - x0) / (xs0 - x0)))

    def dyc(x):
        e = 0.5
        return (yc(x + e) - yc(x - e)) / (2 * e)

    x_le_top = x0 + 10.0
    A = A or (lambda x, y: 0.0)

    def ztop(x):  # buried 6 mm in the (vaulted) roof plate
        return law(x) + A(x, yc(x)) + 6.0

    if lod > 0:
        poly = [(x0, zb0), (x1, zb1), (x1, float(ztop(x1))), (x_le_top, float(ztop(x_le_top)))]
        return extrude(poly, y0 - t / 2, y0 + t / 2, lambda a, b, c: np.stack([a, c, b], axis=1), region=C,
                       src=NAME + ":fences")
    xs = _xs(x0, x1, 80.0, must=[xs0])
    nu, nv = len(xs), 3
    B = np.stack([xs, zb0 + (zb1 - zb0) * (xs - x0) / (x1 - x0)], axis=1)
    xt = x_le_top + (xs - x0) * (x1 - x_le_top) / (x1 - x0)
    T = np.stack([xt, ztop(xt)], axis=1)
    L = np.stack([np.linspace(B[0, 0], T[0, 0], nv), np.linspace(B[0, 1], T[0, 1], nv)], axis=1)
    R = np.stack([np.full(nv, x1), np.linspace(B[-1, 1], T[-1, 1], nv)], axis=1)
    m2 = Mesh2D()
    m2.add_grid(coons(B, T, L, R), "fence")

    def surf(P, h):
        x = P[:, 0]
        s = dyc(x)
        ln = np.sqrt(1.0 + s * s)
        nx, ny = -s / ln, 1.0 / ln
        o = (h - 0.5) * t
        return np.stack([x + o * nx, yc(x) + o * ny, P[:, 1]], axis=1)

    r = float(d["fence_rim_r"])

    def rim_r(P):  # C3.5 fence d: a square trailing edge (a rounded one turns > 5 deg from X in the last 100 mm)
        return np.where(P[:, 0] > x1 - 0.5, 0.0, r)

    return plate(m2, surf, round_rim(rim_r, 2), smooth_deg=70.0, src=NAME + ":fences", region=C)


def winglet(d, lod):
    """Floor Winglet (right side): cambered teardrop sections lofted from inside the sidewall to a flat tip."""
    w = d["winglet"]
    (x0, x1), (y0, y1) = w["X"], w["Y"]
    chord = x1 - x0
    th = float(w["thick"])
    n_le, n_line, n_te = (5, 2, 3) if lod == 0 else (3, 1, 3)
    sec = teardrop_ring(chord, th, 2.0, n_le, n_line, n_te)
    s = sec[:, 0] / chord + 0.5  # 0 at the LE, 1 at the TE
    camber = float(w["camber"]) * chord * 4.0 * s * (1.0 - s)
    sec = np.stack([sec[:, 0], sec[:, 1] - camber], axis=1)  # camber down (an inverted section)
    sec = rotate2d(sec, (0.0, 0.0), math.radians(-float(w["aoa_deg"])))
    cx, cz = 0.5 * (x0 + x1), float(w["Z"])
    ys = np.linspace(y0 - 5.0, y1, 3 if lod == 0 else 2)
    rings = [np.stack([cx + sec[:, 0], np.full(len(sec), y), cz + sec[:, 1]], axis=1) for y in ys]
    return loft(np.array(rings), cap0="ear", cap1="ear", region=C, src=NAME + ":floor_winglet").mesh


def build(ctx, lod):
    d = ctx.spec.d["diffuser"]
    law = roof_fn(d)
    parts = [roof(d, law, lod)]
    parts.append(sidewall(d, lod).with_mirror())
    if lod < 2:
        for fe in d["fences"]:
            parts.append(fence(d, fe, law, lod, vault(d)).with_mirror())
    if lod == 0:
        parts.append(winglet(d, lod).with_mirror())
    return [("body", MeshData.merge(parts))]
