"""Exhaust tailpipe: exit (3795, 0, 420), inner D110 / outer D115 (2.5 mm wall), tilted 1.5 deg tail-up, from X 3352,
plus its support bracket (C3.9.2 g).

A lathe profile (front disc -> outer wall -> exit annulus -> bore -> bore floor) gives one closed shell with a real
opening; the bore keeps the D110 internal diameter over the whole pipe (>= the last 370 mm, C3.9.2 e) and is
unobstructed (the crash structure's top stays under the pipe, C3.9.2 f). The bracket is a small plate in
RV-TAILPIPE-BRACKET ([30, 25, 80] box) from inside the Tail to inside the pipe WALL (never into the bore).
Finish flag metal (2) on the pipe; its COLOR_0.A is the METAL zone (registry.METAL_ZONE: 0 steel, 1 heat tint on the
last heat_len_mm of the outer wall and the exit annulus, 2 soot on the bore; LOD0 / LOD1), not a region. The bracket is
plain carbon.
"""
import math

import numpy as np

from .. import registry as reg
from ..mesh import box, lathe, plane_basis, rounded_slab

NAME = "exhaust"
FRONT_WALL = 3.0  # mm between the front disc and the bore floor


def build(ctx, lod):
    ex = ctx.spec.d["exhaust"]
    r = reg.res(NAME, lod)
    exit_p = np.array(ex["exit"], dtype=np.float64)
    tilt = math.radians(ex["tilt_up_deg"])
    axis = np.array([math.cos(tilt), 0.0, math.sin(tilt)])  # rearward and slightly up towards the exit
    length = (exit_p[0] - float(ex["from_X"])) / math.cos(tilt)
    start = exit_p - axis * length
    ro, ri = ex["outer_d"] / 2.0, ex["inner_d"] / 2.0
    bore = length - FRONT_WALL
    if bore < float(ex.get("bore_constant_len", 0.0)):
        raise ValueError(f"exhaust bore {bore:.0f} mm is shorter than bore_constant_len {ex['bore_constant_len']}")
    # W1 (G2): on LOD0 the outer wall is split every <= 115 mm along the axis (AO edges, spec 5.2 E4; it was one
    # 443 mm quad per segment); the bore and the LOD1/LOD2 pipes keep the plain profile
    n_ax = max(1, math.ceil(length / 115.0)) if lod == 0 else 1
    wall_a = [length * k / n_ax for k in range(n_ax + 1)]
    # W2 livery (lead decision W9): the heat tint is a vertex zone - a wall ring heat_len_mm before the exit (an edge
    # loop) and, on the metal-flag faces from it to the exit annulus, METAL_ZONE "heat" in COLOR_0.A (registry
    # METAL_ZONE: on flag-2 faces A is the metal zone, not a region); LOD2 keeps the plain pipe
    heat_len = float(reg.METAL_ZONE["heat_len_mm"]) if lod in reg.METAL_ZONE["lods"] else 0.0
    if heat_len > 0.0:
        a_heat = length - heat_len
        if min(abs(a_heat - a) for a in wall_a) > 5.0:
            wall_a = sorted(wall_a + [a_heat])
        else:  # an existing ring within 5 mm starts the band
            a_heat = min(wall_a, key=lambda a: abs(a - a_heat))
    wall = [(a, ro) for a in wall_a]
    prof = [(0.0, 0.0)] + wall + [(length, ri), (length - bore, ri), (length - bore, 0.0)]
    n_wall = len(wall)
    u, w, _ = plane_basis(axis)

    def frame(a, rr, ang):
        return (start[None, :] + a[:, None] * axis[None, :]
                + rr[:, None] * (np.cos(ang)[:, None] * u[None, :] + np.sin(ang)[:, None] * w[None, :]))

    def zone_fn(k):
        # band k runs from prof[k] to prof[k + 1]: the wall bands from the heat ring on and the exit annulus (the band
        # from the last wall ring to (length, ri)) are the heat zone, the bore and its floor (k > n_wall) soot; the
        # front disc and the rest of the wall are steel. LOD2: steel only
        if heat_len <= 0.0:
            return reg.METAL_ZONE["steel"], reg.FLAG["metal"]
        if k > n_wall:
            return reg.METAL_ZONE["soot"], reg.FLAG["metal"]
        heat = 1 <= k <= n_wall and prof[k][0] >= a_heat - 1e-6
        return (reg.METAL_ZONE["heat"] if heat else reg.METAL_ZONE["steel"]), reg.FLAG["metal"]

    m = lathe(prof, r["seg"], frame, region_fn=zone_fn, src=NAME)
    out = [("body", m)]
    br = ex.get("bracket")
    if br and lod < 2:
        (x0, x1), (z0, z1), hy = br["X"], br["Z"], float(br["Y_half"])
        if lod == 0 and br.get("blade"):
            # W2 gate fix r2 (realism r2, minor: 'a small square block floating under the tailpipe'): a streamlined
            # blade - the same RV-TAILPIPE-BRACKET footprint with a rounded nose and tail in plan and rounded edges -
            # so it reads as a support strut between the Tail and the pipe, not a loose cube
            bl = br["blade"]
            plan = np.array([(x0, -hy), (x1, -hy), (x1, hy), (x0, hy)], dtype=np.float64)
            out.append(("body", rounded_slab(lambda c: plan, (z0, z1, 1), lambda a, b, c: np.stack([a, b, c], axis=1),
                                             float(bl["edge_r"]), float(bl["corner_r"]), int(bl["corner_segs"]),
                                             region=reg.REGION["carbon"], src=NAME + ":bracket")))
        else:
            out.append(("body", box(x0, x1, -hy, hy, z0, z1, region=reg.REGION["carbon"], src=NAME + ":bracket")))
    ctx.anchors["exhaust_fia"] = {"pos": exit_p.tolist(), "dir": axis.tolist(), "inner_d": float(ex["inner_d"]),
                                  "outer_d": float(ex["outer_d"]), "bore_len": round(float(bore), 2)}
    return out
