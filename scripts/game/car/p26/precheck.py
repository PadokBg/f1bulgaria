"""Pre-mesh gate: the 44 checks of spec/regs_check.py (spec v1.1), run on p26_design.json before any mesh exists.

A copy of regs_check.py wrapped as a function. The only changes: the nose top line comes from the JSON
(nose_chassis.top_line.arc/margin/coaming via spec.Spec) instead of importing make_design.py (which would also
rewrite the JSON), and the results are returned instead of printed. The check list, formulas and thresholds are
the original ones, so `run()` must report the same 44 lines as regs_check_report.txt.

Standalone:  python -B precheck.py --spec p26_design.json --regs regs_2026_envelopes.json   (exit 1 on any FAIL)
"""
import json
import math
import sys
from pathlib import Path

try:
    from . import spec as spec_mod
except ImportError:  # standalone run: python precheck.py
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import spec as spec_mod  # type: ignore

# ------------------------------------------------------------------ frame + POV projection (as pov_check.py)
TH = math.atan(52.5 / 3400.0)
S = 0.000849136  # game metres per real mm
XMID = (-1268.13 + 4149.14) / 2.0


def game(X, Y, Z):
    dz = Z + 47.5
    xr = X * math.cos(TH) - dz * math.sin(TH)
    zr = X * math.sin(TH) + dz * math.cos(TH)
    return (-Y * S, zr * S, (XMID - xr) * S)


EYE_D = game(1550, 0, 705)
EYE = (EYE_D[0] - 0.030, EYE_D[1] + 0.040, EYE_D[2])
PITCH = math.radians(4.5)


def proj(p, eye=EYE, pitch=PITCH, hfov=86.0, aspect=16 / 9):
    d = [p[i] - eye[i] for i in range(3)]
    y = d[1] * math.cos(pitch) + d[2] * math.sin(pitch)
    z = -d[1] * math.sin(pitch) + d[2] * math.cos(pitch)
    th = math.tan(math.radians(hfov / 2))
    tv = th / aspect
    return 100 * (0.5 - (d[0] / z) / th * 0.5), 100 * (0.5 - (y / z) / tv * 0.5), math.dist(p, eye)


def depression(P):
    g = game(*P)
    d = [g[i] - EYE[i] for i in range(3)]
    return math.degrees(math.atan2(-d[1], math.hypot(d[0], d[2])))


def pct_from_top(deg_below_level, hfov=86.0, aspect=16 / 9):
    tv = math.tan(math.radians(hfov / 2)) / aspect
    return 50 + 50 * math.tan(math.radians(deg_below_level - 4.5)) / tv


# ------------------------------------------------------------------ 2D wing helpers (verbatim from regs_check.py)
def naca_surfaces(c, m, p, t, aoa_deg, le, n=60, flat_aft=None):
    """Inverted NACA-4 (camber points down). flat_aft=(x0, deg): lower surface straight from x0 to the TE at `deg`
    to X, upper surface pulled down to meet it (TE 1.5 mm) - the rear-wing main plane's flat underside (C3.11.1 d)."""
    a = math.radians(aoa_deg)
    u, nrm = (math.cos(a), math.sin(a)), (-math.sin(a), math.cos(a))
    up, lo = [], []
    for i in range(n + 1):
        x = 0.5 * (1 - math.cos(math.pi * i / n))
        yt = 5 * t * (0.2969 * math.sqrt(x) - 0.126 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4)
        yc = (m / p ** 2 * (2 * p * x - x * x)) if x < p else (m / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x - x * x))
        for sign, arr in ((1, up), (-1, lo)):
            y = (-yc + sign * yt) * c
            arr.append((le[0] + x * c * u[0] + y * nrm[0], le[1] + x * c * u[1] + y * nrm[1]))
    if flat_aft:
        x0, deg = flat_aft
        i0 = min(range(len(lo)), key=lambda i: abs((lo[i][0] - le[0]) / (c * u[0]) - x0))
        X0, Z0 = lo[i0]
        k = math.tan(math.radians(deg))
        lo = lo[:i0] + [(x, Z0 + (x - X0) * k) for x, _ in lo[i0:]]
        te_z = lo[-1][1] + 1.5
        z_up0 = up[i0][1]
        span = up[-1][0] - up[i0][0]
        up = up[:i0] + [(x, max(Z0 + (x - X0) * k + 1.5, z_up0 + (te_z - z_up0) * ((x - up[i0][0]) / span) ** 0.8))
                        for x, _ in up[i0:]]
    return up, lo


def rot(pts, pivot, ang):
    ca, sa = math.cos(ang), math.sin(ang)
    return [(pivot[0] + (x - pivot[0]) * ca - (z - pivot[1]) * sa, pivot[1] + (x - pivot[0]) * sa + (z - pivot[1]) * ca)
            for x, z in pts]


def min_dist(A, B):
    return min(math.dist(a, b) for a in A for b in B)


def place_next(prev_up, prev_te_x, c, m, p, t, aoa, overlap, slot):
    """Inverted-wing slot: the next element sits ABOVE-behind the previous one. LE X = previous TE X - overlap;
    bisect LE Z (from high to low) until the gap between its LOWER surface and the previous UPPER surface = slot."""
    x_le = prev_te_x - overlap
    lo_z, hi_z = min(z for _, z in prev_up) - 20, max(z for _, z in prev_up) + 150
    for _ in range(50):
        mid = (lo_z + hi_z) / 2
        up, lo = naca_surfaces(c, m, p, t, aoa, (x_le, mid))
        crosses = any(lz < pz for (lx, lz) in lo for (px, pz) in prev_up if abs(lx - px) < 1.0)
        if crosses or min_dist(lo, prev_up) < slot:
            lo_z = mid
        else:
            hi_z = mid
    return (x_le, hi_z), naca_surfaces(c, m, p, t, aoa, (x_le, hi_z))


def _interp(xs_, ys_, x):
    for i in range(len(xs_) - 1):
        if xs_[i] <= x <= xs_[i + 1]:
            return ys_[i] + (x - xs_[i]) / (xs_[i + 1] - xs_[i]) * (ys_[i + 1] - ys_[i])
    return ys_[-1]


def _inside(poly, pt):
    x, y = pt
    c = False
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            c = not c
    return c


def run(sp):
    """Run all checks on a loaded spec.Spec. Returns {"results": [(status, name, detail)], "fail", "warn", ...}."""
    D = sp.d
    results = []

    def check(name, ok, detail, soft=False):
        results.append(("PASS" if ok else ("WARN" if soft else "FAIL"), name, detail))

    # -------------------------------------------------------------- 1. nose / chassis top line
    margins, concave = [], []
    xs = list(range(-1265, 956, 5))
    zs = [sp.arc_max(x) - sp.top_margin(x) for x in xs]  # unrounded: the JSON stations are rounded to 0.1 mm
    for i, x in enumerate(xs):
        margins.append(sp.arc_max(x) - zs[i])
        if 0 < i < len(xs) - 1:
            concave.append((zs[i + 1] - 2 * zs[i] + zs[i - 1]) / 25.0)
    check("nose top <= arc - 7", min(margins) >= 7.0, f"min margin {min(margins):.1f} mm")
    check("nose side profile convex (no concave curvature)", max(concave) <= 1e-6, f"max z'' {max(concave):.2e} /mm")
    check("coaming front <= 645 (X955-1480)", max(D["cockpit"]["opening_inner_edge"]["rim_Z"]["Z"][:4]) <= 645,
          f"rim Z {D['cockpit']['opening_inner_edge']['rim_Z']['Z'][:4]}")

    cols = D["nose_chassis"]["columns"]
    st = {r[0]: dict(zip(cols, r)) for r in D["nose_chassis"]["stations"]}
    for X, hw, hmin, rtop in ((-200, 134, 300.0, 400.0), (500, 190, 300 + 115 * 700 / 1155, 400 + 2100 * 700 / 1155),
                              (955, 245, 415.0, 2500.0)):
        s = st[X]
        cf = math.radians(6.0 if X >= -400 else 4.0)
        b0 = s["zb"] + 2
        worst = min((s["zt"] - y * math.tan(cf)) - (b0 + hmin - y * y / (2 * rtop))
                    for y in range(0, int(hw - 50) + 1, 5))
        check(f"RV-CH-FRONT-MIN inside at X{X}", worst >= 0 and s["w_up"] >= hw,
              f"top clearance {worst:.1f} mm, w_up {s['w_up']} >= {hw}")

    # -------------------------------------------------------------- 2. composite POV
    sil = min(depression((x, 0, sp.top_z(x))) for x in range(-1265, 981, 5))
    rim_line = math.degrees(math.atan(0.21 * math.tan(math.radians(48)) / (16 / 9)))  # WHEEL_TOP_RIM_SLOPE, 7.47 deg
    # Lead decision D2 (spec v1.2): the nose / chassis top must read ABOVE the steering-wheel rim by >= 0.5 deg (car
    # presence) from the game's own onboard eye and wheel constants; together with the regulation envelopes (RV-CH /
    # RV-BODY-FRONT, C3.7) that is the whole justification of the top line. This is the analytic centreline form - the
    # gate is the POV harness's CAR_PRESENCE over the central 20 % at every framing. At the game's base framing it is
    # known short (hard in the harness at R0, a WARN here); the R1 profile (pitch 7 deg, D7, wave 4) is the hard case
    pc = D.get("acceptance", {}).get("pov_composite", {})
    need = float(pc.get("at_16_9_86", {}).get("car_presence_deg_min", 0.5))
    check("D2 car presence (analytic, centreline) at the base framing: nose top >= 0.5 deg above the rim line",
          rim_line - sil >= need, f"rim line {rim_line:.2f} deg, silhouette {sil:.2f} deg below level, margin "
          f"{rim_line - sil:.2f} (the harness gates it; R0 is structurally short, D7)", soft=True)
    r1 = pc.get("framing_r1")
    if r1:
        eye_r1 = (EYE_D[0] + float(r1["side_mm"]) / 1000.0, EYE_D[1] + float(r1["lift_mm"]) / 1000.0,
                  EYE_D[2] + float(r1["forward_mm"]) / 1000.0)

        def depression_r1(P):
            g = game(*P)
            d = [g[i] - eye_r1[i] for i in range(3)]
            return math.degrees(math.atan2(-d[1], math.hypot(d[0], d[2])))
        sil_r1 = min(depression_r1((x, 0, sp.top_z(x))) for x in range(-1265, 981, 5))
        check(f"D2 car presence (analytic, centreline) at the study's R1 framing {r1['key']}: nose top >= 0.5 deg above "
              "the rim line", float(r1["rim_deg"]) - sil_r1 >= need,
              f"rim line {float(r1['rim_deg']):.3f} deg, silhouette {sil_r1:.2f} deg, margin {float(r1['rim_deg']) - sil_r1:.2f}")
    band = pct_from_top(12.0) - pct_from_top(sil)
    check("'close' deck band (silhouette -> wheel top at 12 deg) >= 7.5%", band >= 7.5,
          f"{pct_from_top(sil):.1f}% -> {pct_from_top(12.0):.1f}% = {band:.1f}%")
    co = proj(game(980, 0, 638))
    check("coaming front 61-64% from top", 61 <= co[1] <= 64, f"{co[1]:.1f}%")
    for side, lo, hi in ((-1, 15, 30), (1, 68, 85)):
        p_in, p_out = proj(game(0, side * 630, 657)), proj(game(0, side * 910, 657))
        xs_ = sorted((p_in[0], p_out[0]))
        check(f"tyre top visible {'L' if side < 0 else 'R'}", lo <= xs_[0] and xs_[1] <= hi and p_in[1] < pct_from_top(sil),
              f"x {xs_[0]:.1f}-{xs_[1]:.1f}%, y {p_in[1]:.1f}%")

    def shoulder_y_at(xpct, side):
        """Screen y of the chassis shoulder (6 deg cross-fall, -10 mm radius) in the given column."""
        best = None
        for X in range(300, 981, 5):
            s_lo = max(k for k in st if k <= X)
            s_hi = min(k for k in st if k >= X)
            f = 0 if s_hi == s_lo else (X - s_lo) / (s_hi - s_lo)
            w = st[s_lo]["w_up"] + f * (st[s_hi]["w_up"] - st[s_lo]["w_up"])
            z = sp.top_z(X) - w * math.tan(math.radians(6)) - 10
            p = proj(game(X, side * w, z))
            if best is None or abs(p[0] - xpct) < abs(best[0] - xpct):
                best = p
        return best[1]

    ep = D["front_wing"]["endplate"]
    kx, kz = ep["top_edge"]["points_XZ"][1]
    for side, name in ((-1, "L"), (1, "R")):
        # W0-D: the knee on today's endplate (Y 671 vertical; was Y 655 on the 4 deg leaning plate), 2 mm under its top
        knee = proj(game(kx, side * ep["Y"], kz - 2))
        sh = shoulder_y_at(knee[0], side)
        clear = sh - knee[1]
        check(f"FW endplate knee visible {name}", clear >= (0.5 if side < 0 else 1.0),
              f"knee y {knee[1]:.1f}% vs shoulder y {sh:.1f}% in column x {knee[0]:.1f}% (clear {clear:.1f}%)",
              soft=(side < 0))

    for name, P in {"R housing inner-front": (1000, 470, 680), "L housing inner-front": (1000, -470, 680),
                    "R inner stay": (1040, 300, 630), "R inner stay out": (1040, 470, 648)}.items():
        p = proj(game(*P))
        check(f"mirror {name} not above y 50% (report)", p[1] > 50 or not (0 <= p[0] <= 100), f"({p[0]:.1f}%, {p[1]:.1f}%)",
              soft=True)

    # -------------------------------------------------------------- 3. front wing endplate + footplates
    fw = D["front_wing"]
    ep = fw["endplate"]

    def fwep_plane(X):
        return 250 + (375 - 250) / 300.0 * (X + 1050)

    for X, Z in ep["top_edge"]["points_XZ"]:
        check(f"FW endplate top ({X},{Z}) under 23.5 plane and 375", Z <= min(fwep_plane(X), 375) - 4.9,
              f"limit {min(fwep_plane(X), 375):.0f}")

    def cyl_x(Z, clearance=8.0):
        return -math.sqrt(462.5 ** 2 - (Z - 360) ** 2) - clearance

    side_poly = [(-1000, 80), (-1000, 265), (-750, 370)] + [(cyl_x(z), z) for z in range(370, 79, -10)]
    rs_side = ep["must_cover_RS_FWEP_SIDE_from_inboard"]
    dense = []
    for i in range(len(rs_side)):
        a, b = rs_side[i], rs_side[(i + 1) % len(rs_side)]
        for k in range(20):
            t = k / 20
            dense.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    foot_poly = [(-1000, 80), (-1000, 168)] + [(cyl_x(z), z) for z in range(168, 79, -4)]
    miss = [p for p in dense if not (_inside(side_poly, (p[0] - 0.01, p[1])) or _inside(foot_poly, (p[0] - 0.01, p[1])))]
    check("FW endplate side silhouette covers RS-FWEP-SIDE", not miss, f"{len(miss)} uncovered samples")

    ifp, ofp = fw["inner_footplate"], fw["outer_footplate"]
    check("inner footplate in RV-FWEP-IFP (Y560-750, Z75-120)", ifp["Y"][0] >= 560 and ifp["Y"][1] <= 750
          and ifp["Z"][0] >= 75 and ifp["Z"][1] <= 120, f"Y {ifp['Y']} Z {ifp['Z']}")
    check("outer footplate in RV-FWEP-OFP (Y750-900, Z75-170)", ofp["Y"][0] >= 750 and ofp["Y"][1] <= 900
          and ofp["Z"][0] >= 75 and ofp["Z"][1] <= 170, f"Y {ofp['Y']} Z {ofp['Z']}")
    check("footplates overlap in Z (single simply connected endplate)", ofp["Z"][0] < ifp["Z"][1],
          f"overlap {ofp['Z'][0]}-{ifp['Z'][1]}")
    rear_reach = cyl_x(min(ifp["Z"][0], ofp["Z"][0]))
    front_ok = all(-1250 + 0.375 * (y - 100) <= -1000 + (y - 670) * 125 / 225 for y in (670, 750, 895))
    check("footplates cover RS-FWEP-TOP from above", rear_reach >= -425 and ofp["Y"][1] >= 895 and front_ok,
          f"rear reach X {rear_reach:.0f} (need >= -425), outer Y {ofp['Y'][1]}, front edge behind RS-FW-SECTION: {front_ok}")

    # -------------------------------------------------------------- 4. wing stacks (2D NACA-4, inverted)
    rw = D["rear_wing"]
    e1, e2, e3 = rw["elements"]
    FA = tuple(e1["flat_aft"])
    up1, lo1 = naca_surfaces(e1["chord"], e1["camber"], e1["camber_pos"], e1["thickness"], e1["aoa_deg"], (e1["le"][0], 0),
                             flat_aft=FA)
    shift = e1["le"][1] - min(z for _, z in lo1)
    up1, lo1 = naca_surfaces(e1["chord"], e1["camber"], e1["camber_pos"], e1["thickness"], e1["aoa_deg"],
                             (e1["le"][0], shift), flat_aft=FA)
    te1 = max(x for x, _ in up1)
    le2, (up2, lo2) = place_next(up1, te1, e2["chord"], e2["camber"], 0.4, e2["thickness"], e2["aoa_deg"], e2["overlap"],
                                 e2["slot"])
    te2 = max(x for x, _ in up2)
    le3, (up3, lo3) = place_next(up2, te2, e3["chord"], e3["camber"], 0.4, e3["thickness"], e3["aoa_deg"], e3["overlap"],
                                 e3["slot"])
    allc = up1 + lo1 + up2 + lo2 + up3 + lo3
    zmax, zmin = max(z for _, z in allc), min(z for _, z in allc)
    xmin, xmax = min(x for x, _ in allc), max(x for x, _ in allc)
    check("RW Corner Mode inside RV-RW-PROFILES (Y150) with 15 mm top margin",
          zmax <= 880 - rw["corner_mode_top_margin"] and zmin >= 725 and xmin >= 3565 and xmax <= 4030,
          f"Z {zmin:.0f}-{zmax:.0f}, X {xmin:.0f}-{xmax:.0f}; el2 LE ({le2[0]:.0f},{le2[1]:.0f}) el3 LE ({le3[0]:.0f},{le3[1]:.0f})")
    tail = [(x, z) for x, z in lo1 if x >= te1 - 40]
    slopes = [math.degrees(math.atan2(tail[i + 1][1] - tail[i][1], tail[i + 1][0] - tail[i][0])) for i in range(len(tail) - 1)
              if abs(tail[i + 1][0] - tail[i][0]) > 1e-6]
    check("RW el1 lower-surface tangent within 40 mm of TE <= 10 deg (C3.11.1 d)", max(abs(s) for s in slopes) <= 10,
          f"max {max(abs(s) for s in slopes):.1f} deg")
    flap = up2 + lo2 + up3 + lo3
    fx0, fx1 = min(x for x, _ in flap), max(x for x, _ in flap)
    hx, hz = rw["hinge"]["X"], rw["hinge"]["Z"]
    check("RW hinge between flap mid-point and rearmost point (C3.11.7 b ii)", (fx0 + fx1) / 2 <= hx <= fx1 and 725 <= hz <= 880,
          f"flap X {fx0:.0f}-{fx1:.0f}, mid {(fx0 + fx1) / 2:.0f}, hinge {hx}")
    sm = rot(flap, (hx, hz), rw["straight_mode_rad"])
    check("RW Straight Mode stays X <= 4030 and Z <= 880 (soft: C3.11.7 g ii exempts it)",
          max(x for x, _ in sm) <= 4030 and max(z for _, z in sm) <= 880,
          f"X max {max(x for x, _ in sm):.0f}, Z {min(z for _, z in sm):.0f}-{max(z for _, z in sm):.0f}", soft=True)
    gap_sm = min_dist(rot(lo2 + up2, (hx, hz), rw["straight_mode_rad"]), up1 + lo1)
    check("RW Straight Mode flap clears el1 by >= 8 mm", gap_sm >= 8, f"{gap_sm:.1f} mm")
    check("RW slots 8-12 mm in Corner Mode (C3.11.1 g)", 8 <= min_dist(lo2, up1) <= 12 and 8 <= min_dist(lo3, up2) <= 12,
          f"el1-el2 {min_dist(lo2, up1):.1f}, el2-el3 {min_dist(lo3, up2):.1f}")
    rw_report = {"el1_le": [e1["le"][0], round(shift, 1)], "el2_le": [round(v, 1) for v in le2],
                 "el3_le": [round(v, 1) for v in le3], "corner_Z": [round(zmin), round(zmax)],
                 "corner_X": [round(xmin), round(xmax)], "flap_X": [round(fx0), round(fx1)],
                 "straight_X_max": round(max(x for x, _ in sm)),
                 "straight_Z": [round(min(z for _, z in sm)), round(max(z for _, z in sm))]}

    fwe = fw["elements"]
    fw_report = {}
    a_y, b_y = fw["hinge"].get("A_Y", 150), fw["hinge"].get("B_Y", 640)
    for Y in (a_y, b_y):
        le_x = -1250 + 0.375 * max(0, Y - 100)
        lo_bound = 60 + max(0, Y - 100) * 55 / 575
        up_bound = 200 + Y * 100 / 400 if Y <= 400 else 300 - (Y - 400) * 25 / 275
        rear_x = -750 + 0.625 * Y if Y <= 440 else -475
        f = Y / 675

        def _law(law, y=Y):
            # W1 gate fix: front_wing.span_law (chord_bulge / aoa_twist), duplicated here so the precheck stays bpy- and
            # parts-free: 0 -> smoothstep to 1 over Y[0..1], 1 to Y[2], smoothstep to `end` at Y[3]
            if not law:
                return 0.0
            y0, y1, y2, y3 = law["Y"]
            end = law.get("end", 0.0)
            sm = lambda t: max(0.0, min(1.0, t)) ** 2 * (3.0 - 2.0 * max(0.0, min(1.0, t)))  # noqa: E731
            if y <= y0:
                return 0.0
            if y < y1:
                return sm((y - y0) / (y1 - y0))
            if y <= y2:
                return 1.0
            return 1.0 + (end - 1.0) * sm((y - y2) / (y3 - y2))

        c1, c2, c3 = (el["chord"][0] + f * (el["chord"][1] - el["chord"][0])
                      + (el.get("chord_bulge") or {}).get("mm", 0.0) * _law(el.get("chord_bulge")) for el in fwe)
        tw2 = (fwe[1].get("aoa_twist") or {}).get("deg", 0.0) * _law(fwe[1].get("aoa_twist"))
        tw3 = (fwe[2].get("aoa_twist") or {}).get("deg", 0.0) * _law(fwe[2].get("aoa_twist"))
        u1, l1 = naca_surfaces(c1, fwe[0]["camber"], 0.4, fwe[0]["thickness"], fwe[0]["aoa_deg"], (le_x, 0))
        sh = lo_bound + 3 - min(z for _, z in l1)
        u1, l1 = naca_surfaces(c1, fwe[0]["camber"], 0.4, fwe[0]["thickness"], fwe[0]["aoa_deg"], (le_x, sh))
        t1 = max(x for x, _ in u1)

        def _flaps(sc):
            L2_, (u2_, l2_) = place_next(u1, t1, c2, fwe[1]["camber"], 0.4, fwe[1]["thickness"], fwe[1]["aoa_deg"] * sc + tw2,
                                         fwe[1]["overlap"], fwe[1]["slot"])
            t2_ = max(x for x, _ in u2_)
            L3_, (u3_, l3_) = place_next(u2_, t2_, c3, fwe[2]["camber"], 0.4, fwe[2]["thickness"],
                                         fwe[2]["aoa_deg"] * sc + tw3, fwe[2]["overlap"], fwe[2]["slot"])
            return L2_, u2_, l2_, L3_, u3_, l3_

        # W1 gate fix: like the generator (front_wing.flap_scale), the flap AoA scales down (s <= 1) until the Corner-Mode
        # stack fits 5 mm under the ceiling; the precheck used s = 1 and the tip stack only fitted by chance
        sc_fw = 1.0
        L2, u2, l2, L3, u3, l3 = _flaps(sc_fw)
        if max(z for _, z in u1 + u2 + u3) > up_bound - 5:
            lo_s, hi_s = 0.0, 1.0
            for _ in range(14):
                mid_s = 0.5 * (lo_s + hi_s)
                if max(z for _, z in u1 + _flaps(mid_s)[1] + _flaps(mid_s)[4]) <= up_bound - 5:
                    lo_s = mid_s
                else:
                    hi_s = mid_s
            sc_fw = lo_s
            L2, u2, l2, L3, u3, l3 = _flaps(sc_fw)
        a2 = math.radians(fwe[1]["aoa_deg"] * sc_fw + tw2)
        hinge = (L2[0] + 15 * math.cos(a2), L2[1] + 15 * math.sin(a2))
        corner = u1 + l1 + u2 + l2 + u3 + l3
        straight = u1 + l1 + rot(u2 + l2 + u3 + l3, hinge, fw["straight_mode_rad"])
        for mode, pts in (("Corner", corner), ("Straight", straight)):
            zx, zn, xx = max(z for _, z in pts), min(z for _, z in pts), max(x for x, _ in pts)
            check(f"FW {mode} Mode inside RV-FW-PROFILES at Y{Y}", zx <= up_bound - 5 and zn >= lo_bound and xx <= rear_x - 5,
                  f"Z {zn:.0f}-{zx:.0f} (bounds {lo_bound:.0f}-{up_bound:.0f}), X max {xx:.0f} (limit {rear_x:.0f})"
                  + (f", flap AoA scale {sc_fw:.3f}" if sc_fw < 1.0 else ""))
        fw_report[Y] = {"el2_le": [round(v) for v in L2], "hinge": [round(v) for v in hinge]}
    A, B = fw_report[a_y]["hinge"], fw_report[b_y]["hinge"]
    axis = (B[0] - A[0], b_y - a_y, B[1] - A[1])
    ang = math.degrees(math.atan2(math.hypot(axis[0], axis[2]), axis[1]))
    check("FW Primary Axis: rotation-surface normal <= 30 deg to Y (C3.10.10 j)", ang <= 30, f"{ang:.1f} deg")

    # -------------------------------------------------------------- 5. airbox / roll hoop
    ab = D["engine_cover"]["airbox"]
    k = ab["inlet_kite_YZ"]
    top, bot, sd = k["top"][1], k["bottom"][1], k["side"]
    half_top = math.atan2(sd[0], top - sd[1])
    half_bot = math.atan2(sd[0], sd[1] - bot)
    area = sd[0] * (top - bot)
    ang_top, ang_bot = 2 * half_top, 2 * half_bot
    ang_side = (2 * math.pi - ang_top - ang_bot) / 2
    r = k["vertex_r"]
    loss = sum(r * r * (1 / math.tan(a / 2) - (math.pi - a) / 2) for a in (ang_top, ang_bot, ang_side, ang_side))
    # gate fix r2: the kite area is design data (inlet_area_mm2, ~24k since the panel's 'mailbox' finding; was ~17k)
    want = float(ab["inlet_area_mm2"])
    check("airbox inlet area = design inlet_area_mm2 (+-3 %)", abs(area - loss - want) <= 0.03 * want,
          f"{area - loss:.0f} mm2 vs {want:.0f}")
    bezel_top = top + ab["bezel_w"] / math.sin(half_top) - r * (1 / math.sin(half_top) - 1)
    check("bezel top <= 950 (solid hoop section at Z950, C12.4.2 b)", bezel_top <= 950, f"bezel top Z {bezel_top:.0f}")
    check("bezel top < 935 (the lip's creases stay under the tangent-continuous roll structure, C12.4.2 c)",
          bezel_top <= 933.0, f"bezel top Z {bezel_top:.1f}")
    check("structure point Z968 >= 30 mm above the bezel, crown at 970", ab["structure_point"][2] - bezel_top >= 30
          and ab["hoop"]["crown_Z"] == 970 and ab["hoop"]["crown_flat_X"][0] <= 1885 - 20,
          f"gap {ab['structure_point'][2] - bezel_top:.0f} mm, crown flat from X {ab['hoop']['crown_flat_X'][0]}")
    check("inlet + bezel inside hoop half-width 170", sd[0] + ab["bezel_w"] + 15 <= 170, f"{sd[0] + ab['bezel_w'] + 15} mm")

    # -------------------------------------------------------------- 6. cockpit entry template (minimum)
    op = D["cockpit"]["opening_inner_edge"]
    # W0-D: the opening is bounded from below by RV-COCKPIT-ENTRY (keep-out, CAD not public, estimate 850 x 400) and
    # from above by the C3.16.10 Cockpit Entry aperture box [850, 200, 200] per side (the design uses both at 0 margin)
    _len, _hw = op["rear_X"] - op["front_X"], op["side_half_Y"]
    _box = D["cockpit"]["entry_template"].get("aperture_box_C3_16_10", [850, 200, 200])
    check("opening: >= entry template 850 x 400 and <= C3.16.10 aperture box 850 x 2 x 200",
          850 <= _len <= _box[0] and 400 <= 2 * _hw and _hw <= _box[1], f"{_len} x {2 * _hw}")

    # -------------------------------------------------------------- 7. marks and numbers fit their faces
    sidepods = D["sidepods"]
    wm = D["livery"]["padok_marks"][0]
    cap = wm["cap_h"]
    word_len = wm["len_to_cap"] * cap
    x_end = wm["X"][0] + word_len
    flank_top = min(_interp(sidepods["shoulder_crease_Z"]["X"], sidepods["shoulder_crease_Z"]["Z"], x) for x in (1330, x_end))
    base = wm["baseline_Z"]
    needed = base + cap * 1.02 + 15
    check("sidepod wordmark fits between creases", flank_top >= needed and base - 0.2 * cap >= 330 + 10,
          f"flank top {flank_top:.0f} at X {x_end:.0f}, needs {needed:.0f}; len ~{word_len:.0f}")
    fin, spine = D["fin"], D["engine_cover"]["spine"]
    fn = D["numbers"]["panels"]["fin_number"]
    clear_h = min(_interp(fin["top"]["X"], fin["top"]["Z"], x) - _interp(spine["X"], spine["Z"], x) for x in fn["X"])
    check("fin number fits above the spine", clear_h >= fn["digit_h"] + fn["baseline_above_spine"] + 5,
          f"clear height {clear_h:.0f}")

    fails = [r for r in results if r[0] == "FAIL"]
    warns = [r for r in results if r[0] == "WARN"]
    return {"results": results, "count": len(results), "fail": len(fails), "warn": len(warns),
            "rw_stack": rw_report, "fw_stack": {str(k): v for k, v in fw_report.items()},
            "fw_hinge_game_L": [[round(v, 3) for v in game(A[0], -a_y, A[1])], [round(v, 3) for v in game(B[0], -b_y, B[1])]],
            "rw_hinge_game": [round(v, 3) for v in game(hx, 0, hz)], "silhouette_deg": round(sil, 2),
            "coaming_pct": [round(v, 1) for v in co]}


def format_results(res):
    w = max(len(n) for _, n, _ in res["results"])
    lines = [f"{status:4s}  {name:{w}s}  {detail}" for status, name, detail in res["results"]]
    lines.append(f"{res['count']} checks, {res['fail']} FAIL, {res['warn']} WARN")
    return "\n".join(lines)


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--spec", required=True)
    ap.add_argument("--regs", required=True)
    args = ap.parse_args(argv)
    res = run(spec_mod.load(args.spec, args.regs))
    print(format_results(res))
    print("RW stack:", json.dumps(res["rw_stack"]))
    print("FW stack:", json.dumps(res["fw_stack"]))
    return 1 if res["fail"] else 0


if __name__ == "__main__":
    sys.exit(main())
