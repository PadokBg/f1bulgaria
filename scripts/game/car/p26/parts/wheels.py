"""Wheels: tyre + rim + cover + nut as ONE closed lathe per wheel (spin group), built at the hub (spec 1.3).

18" rims (bead D462.5, lip D496), front 705 x 280 (section 340), rear 710 x 375 (section 426).

Section (wave 1, design wheels.<axle>.profile), outboard half from the bead to the crown:
- the rubber leaves the rim flange a few mm inboard of the lip plane (a concave bead crease);
- the sidewall is a circular barrel whose outermost point is the section width at `sidewall_max_r`, with edge
  loops at the compound ring (c0 / c1: the colour band's edges are real loops, both sidewalls);
- the shoulder is a quarter-ellipse (lateral `shoulder_lateral`, radial `shoulder_r`) from the tread edge, joined to
  the barrel TANGENTIALLY: the barrel radius is solved so the circle through the section-width point is tangent to the
  ellipse (shoulder_sidewall), which is what makes the tyre read as a rounded, bulging slick instead of a drum;
- the crown is a parabola dropping `crown_drop` to the tread edge.
The inboard sidewall is the exact mirror (the driver sees it from the cockpit), then the inboard rim flange (metal
zone, its inner edge rolled by `flange_chamfer` [dr, da]), the rim barrel (`barrel_inner_r`, `barrel_depth` deep: the
brake-duct drum sits in it) and its dark floor.
Outboard: the recessed cover (dish, D150 hole) and a turned hex centre-lock nut (nut_d across the corners, D76 since
W2) whose top sits inside the rim-lip plane (design wheels.nut_protrusion).

LOD1 uses a reduced section (no compound loops, no cover steps, flat inboard face); LOD2 a crowned drum.
Segments come from the design (wheels.segments; registry RES is the fallback). No camber: the engine spins the wheel
about its local X. COLOR_0.A carries the tyre zone (registry.TYRE_ZONE) per face, exact on edge loops.
"""
import math

import numpy as np

from .. import registry as reg
from ..mesh import lathe

NAME = "wheels"
Z = reg.TYRE_ZONE
COVER_R_GAME = 0.2089  # spec 3.3 extras.wheels.*.coverRadius (game m) -> mm via the design scale


# ==================================================================== section geometry (pure maths, tested)
def shoulder_sidewall(w):
    """Solve the tangent shoulder -> barrel join of the outboard half-section (a >= 0 outboard, r radius).

    Shoulder: ellipse centred (T, R - drop - e_r), semi-axes (e_a, e_r), parameter phi from its top (phi = 0 at the
    tread edge (T, R - drop)). Barrel: circle through (S, r_m) with its centre on r = r_m (so (S, r_m) is the widest
    point). The join phi_j is where the ellipse normal, followed inward to r = r_m, lands on a centre whose circle
    reaches exactly a = S (bisection; the residual changes sign once on (5, 89.5) deg for every sane design)."""
    p = w["profile"]
    R = w["tyre_d"] / 2.0
    T = w["tread_w"] / 2.0
    S = w["section_w_max"] / 2.0
    e_r = float(w["shoulder_r"])
    e_a = float(p["shoulder_lateral"])
    drop = float(w["crown_drop"])
    r_m = float(p["sidewall_max_r"])
    cx, cz = T, R - drop - e_r

    def at(phi):
        P = np.array([cx + e_a * math.sin(phi), cz + e_r * math.cos(phi)])
        t = np.array([e_a * math.cos(phi), -e_r * math.sin(phi)])
        t /= np.linalg.norm(t)
        n = np.array([t[1], -t[0]])
        if n[0] < 0:
            n = -n
        s = (P[1] - r_m) / n[1]
        C = P - s * n
        rho = float(np.linalg.norm(P - C))
        return (S - C[0]) - rho, C, rho, P

    lo, hi = math.radians(5.0), math.radians(89.5)
    f_lo = at(lo)[0]
    if (f_lo > 0) == (at(hi)[0] > 0):
        raise ValueError(f"wheels profile: no tangent shoulder/sidewall join (tread {T}, section {S}, e {e_a}x{e_r}, "
                         f"r_m {r_m}); widen shoulder_lateral or move sidewall_max_r")
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        f_mid = at(mid)[0]
        if (f_mid > 0) == (f_lo > 0):
            lo, f_lo = mid, f_mid
        else:
            hi = mid
    _, C, rho, P = at(lo)
    return {"R": R, "T": T, "S": S, "e_a": e_a, "e_r": e_r, "drop": drop, "r_m": r_m, "centre": (cx, cz),
            "phi_join": lo, "join": P, "barrel_centre": C, "barrel_r": rho}


def _barrel_a(g, r):
    """Barrel a(r) (outboard half) below / above the widest point."""
    c = g["barrel_centre"]
    return float(c[0] + math.sqrt(max(g["barrel_r"] ** 2 - (r - g["r_m"]) ** 2, 0.0)))


def rubber_half(w, lod=0):
    """Outboard half of the rubber from the bead crease to the crown centre: [(a, r, zone of the band to the next)].

    The band zones are listed for the OUTBOARD direction of travel (bead -> crown); mirror_rubber turns them round."""
    g = shoulder_sidewall(w)
    p = w["profile"]
    lip_r = w["rim_lip_outer_d"] / 2.0
    a_lip = w["rim_overall_w"] / 2.0
    da, dr = p["bead_crease"]
    c0, c1 = w["compound_ring_r"]
    R, T, drop = g["R"], g["T"], g["drop"]
    cx, cz = g["centre"]
    pts = [(a_lip + da, lip_r + dr, Z["rubber"])]  # bead crease: the rubber leaves the flange here
    if lod == 0:
        for r in p["lower_sidewall_r"]:
            pts.append((_barrel_a(g, r), r, Z["rubber"]))
    pts.append((g["S"], g["r_m"], Z["rubber"]))  # widest point
    if lod == 0:
        pts.append((_barrel_a(g, c0), c0, Z["compound"]))  # compound ring: a real loop band
        pts.append((_barrel_a(g, c1), c1, Z["rubber"]))
    pj = g["phi_join"]
    pts.append((float(g["join"][0]), float(g["join"][1]), Z["rubber"]))
    phis = [math.radians(v) for v in (p["shoulder_phi_deg"] if lod == 0 else p["shoulder_phi_deg_lod1"])]
    for phi in sorted((f for f in phis if 0.0 < f < pj), reverse=True):
        pts.append((cx + g["e_a"] * math.sin(phi), cz + g["e_r"] * math.cos(phi), Z["rubber"]))
    pts.append((T, R - drop, Z["rubber"]))  # tread edge (ellipse top)
    if lod == 0:
        for f in p["crown_frac"]:
            a = f * T
            pts.append((a, R - drop * (a / T) ** 2, Z["rubber"]))
    pts.append((0.0, R, Z["rubber"]))
    return pts


def mirror_rubber(half):
    """The inboard half (crown -> bead crease, a < 0), zones re-assigned to the bands in that direction."""
    pts = half[::-1]  # crown centre first
    out = []
    for k in range(1, len(pts)):
        a, r, _ = pts[k]
        # the band from this point to the next (towards the bead) is the band that, outboard, ran from the next point
        # to this one: its zone is stored on the next point of the outboard list
        zone = pts[k + 1][2] if k + 1 < len(pts) else Z["rubber"]
        out.append((-a, r, zone))
    return out


def profile(w, cover_r, lod=0):
    """(axial a, radius r) points from the outboard nut centre to the inboard pole, and per point the zone of the band
    to the next point. a > 0 is outboard."""
    p = w["profile"]
    lip_r = w["rim_lip_outer_d"] / 2.0
    a_lip = w["rim_overall_w"] / 2.0
    sect = w["section_w_max"] / 2.0
    a_c = a_lip - w["cover_recess"]
    nut_r, hole_r = w["nut_d"] / 2.0, w["cover_hole_d"] / 2.0
    # nut_protrusion (20) is from the cover plane; capped at 2 mm past the rim lip so the nut never pokes out of
    # the tyre's section width (uncapped, the rear nuts would make the car 1914 mm wide against the 1900 limit)
    a_nut = min(a_c + w["nut_protrusion"], min(a_lip, sect) + 2.0, sect - 1.0)
    step = w["cover_step_h"]
    s9, s7, s5 = (f * cover_r for f in w["cover_steps_r_frac"])
    q0, q1 = (f * cover_r for f in w["cover_ring_r_frac"])
    ch = float(p["nut_chamfer"])
    nt = w.get("nut_turned") if w.get("nut_shape") == "turned_hex" else None
    if lod == 0 and nt:
        # gate fix r3 (realism r3: the hex prism on a flat disc read as a toy bolt head): a turned centre-lock nut -
        # dark axle end, raised cone, chamfered hex top, hex flank, round flange under the cover plane - and a 4 mm dish
        # across the cover instead of its two 2 mm steps: the same 14 hub-side profile points as before
        cr, fr, fd, dish = (float(nt[k]) for k in ("corner", "flange_r", "flange_below_cover", "cover_dish"))
        ch_h = float(nt["cone_h"])

        def dish_a(r):
            return a_c - dish * (1.0 - (r - hole_r) / (cover_r - hole_r))
        hub = [
            (a_nut, 0.0, Z["hole"]), (a_nut, float(nt["axle_r"]), Z["nut"]), (a_nut - ch_h, float(nt["cone_r"]), Z["nut"]),
            (a_nut - ch_h, nut_r - cr, Z["nut"]), (a_nut - ch_h - cr, nut_r, Z["nut"]), (a_c - fd, nut_r, Z["nut"]),
            (a_c - fd, fr, Z["nut"]), (a_c - 30.0, fr, Z["hole"]), (a_c - dish, hole_r, Z["cover"]),
            (dish_a(q0), q0, Z["cover_ring"]), (dish_a(q1), q1, Z["cover"]), (a_c, cover_r, Z["rim"]),
            (a_lip, cover_r, Z["rim"]), (a_lip, lip_r, Z["rubber"]),
        ]
    elif lod == 0:
        hub = [
            (a_nut, 0.0, Z["nut"]), (a_nut, nut_r - ch, Z["nut"]), (a_nut - ch, nut_r, Z["nut"]),
            (a_c - 30.0, nut_r, Z["hole"]), (a_c - 2 * step, hole_r, Z["cover"]), (a_c - 2 * step, s7, Z["cover"]),
            (a_c - step, s7, Z["cover"]), (a_c - step, q0, Z["cover_ring"]), (a_c - step, q1, Z["cover"]),
            (a_c - step, s9, Z["cover"]), (a_c, s9, Z["cover"]), (a_c, cover_r, Z["rim"]),
            (a_lip, cover_r, Z["rim"]), (a_lip, lip_r, Z["rubber"]),
        ]
    else:
        hub = [
            (a_nut, 0.0, Z["nut"]), (a_nut, nut_r, Z["nut"]), (a_c - 30.0, nut_r, Z["hole"]),
            (a_c - step, hole_r, Z["cover"]), (a_c - step, q0, Z["cover_ring"]), (a_c - step, q1, Z["cover"]),
            (a_c, cover_r, Z["rim"]), (a_lip, cover_r, Z["rim"]), (a_lip, lip_r, Z["rubber"]),
        ]
    half = rubber_half(w, lod)
    inboard = mirror_rubber(half)
    if lod == 0:
        rb = float(p["barrel_inner_r"])
        a_floor = -a_lip + float(p["barrel_depth"])
        # the band from the last inboard rubber point (bead crease) to the flange lip is the crease (rubber)
        inboard[-1] = (inboard[-1][0], inboard[-1][1], Z["rubber"])
        cr_r, cr_a = p.get("flange_chamfer", (0.0, 0.0))
        tail = [(-a_lip, lip_r, Z["rim"])]
        if cr_r > 0:  # the flange's inner edge is rolled (a chamfer from the rim plane into the barrel)
            tail.append((-a_lip, rb + float(cr_r), Z["rim"]))
            tail.append((-a_lip + float(cr_a), rb, Z["inner"]))
        else:
            tail.append((-a_lip, rb, Z["inner"]))
        tail += [(a_floor, rb, Z["inner"]), (a_floor, 0.0, Z["inner"])]
    else:
        inboard[-1] = (inboard[-1][0], inboard[-1][1], Z["rubber"])
        tail = [(-a_lip, lip_r, Z["inner"]), (-a_lip, 0.0, Z["inner"])]
    prof = hub + half + inboard + tail
    # the outboard half's zones are for bands running bead -> crown; the hub list's last point (the lip edge) starts
    # the crease band (rubber), which is already its zone
    return [(a, r) for a, r, _ in prof], [z for _, _, z in prof]


def profile_lod2(w):
    """LOD2 / far wheels: a crowned drum with the rim face, 7 bands."""
    R = w["tyre_d"] / 2.0
    tread, sect = w["tread_w"] / 2.0, w["section_w_max"] / 2.0
    lip_r, a_lip = w["rim_lip_outer_d"] / 2.0, w["rim_overall_w"] / 2.0
    c0 = w["compound_ring_r"][0]
    pts = [(a_lip, 0.0, Z["cover"]), (a_lip, lip_r, Z["rubber"]), (sect, c0, Z["rubber"]), (tread, R, Z["rubber"]),
           (-tread, R, Z["rubber"]), (-sect, c0, Z["rubber"]), (-a_lip, lip_r, Z["inner"]), (-a_lip, 0.0, Z["inner"])]
    return [(a, r) for a, r, _ in pts], [z for _, _, z in pts]


def segments(d, lod):
    seg = (d["wheels"].get("segments") or {}).get(f"lod{min(lod, 2)}")
    return int(seg) if seg else reg.res(NAME, lod)["seg"]


def build_one(w, hub, outboard_sign, n_seg, cover_r, src, lod=0):
    prof, zones = profile_lod2(w) if lod >= 2 else profile(w, cover_r, lod)
    hub = np.asarray(hub, dtype=np.float64)
    lateral = np.array([0.0, float(outboard_sign), 0.0])
    ex, ez = np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0])

    # gate fix r2 (realism r2: 'the red nut a flat D100 cylinder standing proud like a button'): nut_shape 'hex' turns
    # the nut's profile rings (outboard of the cover hole, r <= nut_d / 2) into a hexagon - corners on the nut_d circle,
    # flats 0.866 of it - by scaling each ring point's radius with its angle; the corners fall on ring vertices for any
    # multiple-of-6 segment count, so the lathe topology and the triangle count are unchanged
    hex_nut = lod < 2 and w.get("nut_shape") in ("hex", "turned_hex")
    nut_r = w["nut_d"] / 2.0
    a_nut0 = w["rim_overall_w"] / 2.0 - w["cover_recess"] - 30.0
    # gate fix r3: the turned nut's axle end and cone rings (under hex_min_r) stay round
    hex_min_r = float((w.get("nut_turned") or {}).get("hex_min_r", 0.0)) if w.get("nut_shape") == "turned_hex" and lod == 0 else 0.0

    def frame(a, r, ang):
        if (hex_nut and len(r) > 1 and hex_min_r - 1e-6 <= float(r[0]) <= nut_r + 1e-6
                and float(a[0]) >= a_nut0 - 1e-6):
            d = np.mod(ang + math.pi / 2.0, math.pi / 3.0) - math.pi / 6.0  # corners at the contact-patch ray + k 60 deg
            r = r * (math.cos(math.pi / 6.0) / np.cos(d))
        return (hub[None, :] + a[:, None] * lateral[None, :]
                + r[:, None] * (np.cos(ang)[:, None] * ex[None, :] + np.sin(ang)[:, None] * ez[None, :]))

    def region_fn(k):
        return zones[k], (reg.FLAG["metal"] if zones[k] == Z["rim"] else reg.FLAG["default"])

    # phase -pi/2: a ring vertex sits exactly at the contact patch
    return lathe(prof, n_seg, frame, region_fn=region_fn, phase=-math.pi / 2, src=src)


def build(ctx, lod):
    d = ctx.spec.d["wheels"]
    n_seg = segments(ctx.spec.d, lod)
    cover_r = COVER_R_GAME / (ctx.spec.d["scale"]["game_scale"] / 1000.0)
    out = []
    for key, name_r, name_l in (("front", "fr", "fl"), ("rear", "rr", "rl")):
        w = d[key]
        hub = w["hub"]
        right = build_one(w, hub, +1, n_seg, cover_r, NAME + ":" + key, lod=lod)
        out.append((f"wheel_{name_r}_tyre", right))
        out.append((f"wheel_{name_l}_tyre", right.mirrored_y(swap_part_ids=False)))
    return out


def hubs(d):
    """FIA hub centres per wheel key (fl/fr/rl/rr); FIA +Y is the driver's right."""
    f, r = d["wheels"]["front"]["hub"], d["wheels"]["rear"]["hub"]
    return {"fr": list(f), "fl": [f[0], -f[1], f[2]], "rr": list(r), "rl": [r[0], -r[1], r[2]]}
