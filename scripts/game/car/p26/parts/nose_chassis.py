"""Nose and forward chassis, X -1265 -> the cockpit well (loft_end_x) (spec 1.3 "Nose and chassis").

A loft of rounded-polygon half-sections mirrored at Y = 0: bottom flat, bottom corner, chine, shoulder, top
plane, R600 spine ridge and the keyline edge at fixed point indices. Section PARAMETERS come from the JSON
station table and are blended with PCHIP; the top line is the analytic arc - margin (spec.Spec.top_z).
The tip is a blunt chisel face with R25 plan corners, closed by a grid cap. The loft ends at the cockpit opening
(loft_end_x) so its rear cap is the front wall of the cockpit well.

Wave 1 (LOD0 final form, design nose_chassis.form): the side panel (chine -> shoulder) and the top panel (shoulder ->
spine) are CROWNED - each gets an extra corner at its mid-span, pushed out by a fraction of the span and filleted with
a large radius, so the panel is one smooth convex arc and every junction stays tangent-continuous (no kink for the
C3.7 radius rules). The shoulder vertex, the spine apex (zt) and the cross-fall of the old planes are kept, so the
POV silhouette over the shoulder (the D2 / left-knee band) moves by well under a millimetre. The ridge's tangent
point is solved per station; the keyline points sit exactly on the ridge circle. LOD1 / LOD2 keep the W0 sections.
Also here: the two position-2 camera pods (thin horizontal aerofoil blades from the nose shoulders, gate fix r2).
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, extrude, lathe, rounded_slab
from ..section import Pchip, linear, mirror_half_ring, rounded_chain
from ._g1 import crown_vertex, crowned_top_chain, ridge_points, right_normal
from ._util import half_seg_index, stations

NAME = "nose_chassis"
X_TIP = -1265.0
TIP_R = 25.0


class NoseParams:
    def __init__(self, sp):
        nc = sp.d["nose_chassis"]
        cols = nc["columns"]
        rows = nc["stations"]
        tab = {c: np.array([r[i] for r in rows], dtype=np.float64) for i, c in enumerate(cols)}
        X = tab["X"]
        self.sp = sp
        self.f = {c: Pchip(X, tab[c]) for c in cols if c not in ("X", "zt")}
        cf = nc["top"]["cross_fall_deg"]
        self.cross_fall = linear(cf["X"], cf["deg"])
        self.ridge_r = float(nc["top"]["spine_ridge_r"])
        self.keyline_X = nc["keyline"]["X"]
        self.keyline_half = nc["keyline"]["w"] / 2.0
        self.keyline_taper = nc["keyline"].get("taper")
        self.matte_X = nc["anti_glare_matte"]["X"]
        self.matte_extent = nc["anti_glare_matte"].get("extent", "deck")
        self.form = nc.get("form", {})

    def zt(self, x):
        return self.sp.top_z(x, rounded=False)

    def keyline_half_at(self, x):
        """Keyline half-width at X. W1 gate fix (realism r1: the strip's end peeked out beside the halo plinth and the
        position-1 pod in the driver's view, the eye sits 35 mm right of the centreline): over keyline.taper from_X ->
        the strip's end it narrows to to_half (smoothstep), so it ends in a point hidden behind the plinth."""
        t = self.keyline_taper
        if not t:
            return self.keyline_half
        x0, x1 = float(t["from_X"]), float(self.keyline_X[1])
        u = min(max((x - x0) / (x1 - x0), 0.0), 1.0)
        return self.keyline_half + (float(t["to_half"]) - self.keyline_half) * u * u * (3.0 - 2.0 * u)

    def params(self, x, tip_inset=0.0):
        """The section parameters at X: dict of the PCHIP columns plus the derived top-plane geometry."""
        g = {k: float(fn(x)) for k, fn in self.f.items()}
        zt = self.zt(x)
        zb = g["zb"]
        w_up, w_ch, w_bot = g["w_up"] - tip_inset, g["w_ch"] - tip_inset, g["w_bot"] - tip_inset
        z_ch = zb + g["z_ch_frac"] * (zt - zb)
        cf_deg = float(self.cross_fall(x))
        cf = math.radians(cf_deg)
        z_int = zt + self.ridge_r * (1.0 / math.cos(cf) - 1.0)
        return {**g, "zt": zt, "zb": zb, "w_up": w_up, "w_ch": w_ch, "w_bot": w_bot, "z_ch": z_ch, "cf_deg": cf_deg,
                "z_int": z_int, "z_sh": z_int - w_up * math.tan(cf)}

    def half_section(self, x, arc, edge, tip_inset=0.0, crowned=False):
        """Half chain (y, z) from the bottom centre to the top centre + feature indices."""
        if crowned:
            return self.half_section_crowned(x, arc, tip_inset)
        p = self.params(x, tip_inset)
        zt, zb, w_up, w_ch, w_bot, z_ch = p["zt"], p["zb"], p["w_up"], p["w_ch"], p["w_bot"], p["z_ch"]
        cf = math.radians(p["cf_deg"])
        # the ridge apex is zt; the two top planes meet R*(1/cos - 1) above it
        y_ridge = self.ridge_r * math.sin(cf)
        z_sh = p["z_sh"]
        z_ridge = zt - self.ridge_r + math.sqrt(self.ridge_r ** 2 - y_ridge ** 2)
        corners = [(0.0, zb), (w_bot, zb), (w_ch, z_ch), (w_up, z_sh), (y_ridge, z_ridge)]
        radii = [0, p["r_b"], p["r_ch"], p["r_t"], 0]
        segs = [0, arc, arc, arc, 0]
        chain, feats = rounded_chain(corners, radii, segs, edge_div=edge)
        ridge = []
        for y in (self.keyline_half * 2.0, self.keyline_half, 0.0):
            if y < y_ridge - 1.0:
                ridge.append((y, zt - self.ridge_r + math.sqrt(self.ridge_r ** 2 - y * y)))
            else:  # keep the point count fixed even where the ridge is narrower than the strip
                ridge.append((y_ridge * y / (2 * self.keyline_half), z_ridge + (zt - z_ridge) * (1 - y / (2 * self.keyline_half))))
        half = np.vstack([chain, np.array(ridge)])
        feats = {"bottom_corner": feats[1], "chine": feats[2], "shoulder": feats[3],
                 "ridge_start": len(chain) - 1, "keyline_edge": len(chain) + 1, "top_centre": len(half) - 1}
        return half, feats

    def crowned_corners(self, p, arc):
        """The lower corners (bottom centre, bottom corner, chine, side crown) with radii and segments, and the crown
        settings for the top panel (form.crown in the design)."""
        cr = self.form["crown"]
        segs_c = int(cr["segments_lod0"])
        lower = [(0.0, p["zb"]), (p["w_bot"], p["zb"]), (p["w_ch"], p["z_ch"])]
        radii = [0.0, p["r_b"], p["r_ch"]]
        segs = [0, arc, arc]
        # the crowns steepen both edges into the shoulder fillet, which lifts the rounded shoulder ~2 mm; the vertex
        # drops by shoulder_drop so the shoulder silhouette stays where W0 had it (the POV left-knee band, +2.4 mm max)
        sh = (p["w_up"], p["z_sh"] - float(cr.get("shoulder_drop", 0.0)))
        if cr["side_frac"] > 0:
            ch = np.array(lower[-1])
            lower.append(tuple(crown_vertex(ch, sh, cr["side_frac"], right_normal(ch, sh))))
            radii.append(float(cr["side_r"]))
            segs.append(segs_c)
        return lower, radii, segs, sh, cr

    def half_section_crowned(self, x, arc, tip_inset=0.0):
        p = self.params(x, tip_inset)
        lower, radii, segs, sh, cr = self.crowned_corners(p, arc)
        n_edges = len(lower) + 2  # lower corners .. shoulder, crown, ridge, far point
        divs = [int(cr["bottom_edge_div"])] + [int(cr["lower_side_div"])] + [0] * (n_edges - 1)
        # W2 gate fix r2 (realism r2, major 'chassis deck facets'): the R45 shoulder fillet had `arc` (3) segments, a
        # 25 deg face-normal step on every shoulder edge from X ~530 to the tub (tools probe_normals on build/w2) - the
        # long fore-aft crease along the deck the r2 close-ups show; form.crown.shoulder_segs_lod0 refines only it
        chain, f, t1, (zc, R) = crowned_top_chain(
            lower, sh, p["r_t"], p["cf_deg"], p["zt"], self.ridge_r, float(cr["top_frac"]), float(cr["top_r"]), segs_c_of(cr),
            arc, shoulder_segs=cr.get("shoulder_segs_lod0"), edge_div=divs, lower_radii=radii, lower_segs=segs)
        ridge = ridge_points(float(chain[t1][0]), zc, R, self.keyline_half_at(x))
        half = np.vstack([chain, ridge])
        feats = {"bottom_corner": f["lower"][0], "chine": f["lower"][1], "shoulder": f["shoulder"],
                 "ridge_start": t1, "keyline_edge": t1 + 2, "top_centre": len(half) - 1}
        return half, feats


def segs_c_of(cr):
    return int(cr["segments_lod0"])


def build(ctx, lod):
    sp = ctx.spec
    r = reg.res(NAME, lod)
    P = NoseParams(sp)
    form = P.form
    crowned = lod == 0 and bool(form.get("crown"))
    arc, edge = r["arc"], r["edge"]
    n_st = int(form.get("lod0_stations", r["st"])) if lod == 0 else r["st"]
    tip = [X_TIP + TIP_R * (1 - math.cos(a)) for a in np.radians([0, 30, 60, 90] if lod == 0 else [0, 90])]
    must = [-640, -420, P.keyline_X[0], P.keyline_X[1], -360, -240] if lod < 2 else []
    x_end = loft_end_x(sp)
    matte = [min(P.matte_X[0], x_end - 5.0)]  # the matte deck starts at X 0 (a station loop)
    body_x = stations(tip[-1], x_end, n_st, dense_ends=0.35, must=must + (matte if lod < 2 else []))
    xs = np.concatenate([tip[:-1], body_x])
    rings, feats = [], None
    for x in xs:
        inset = 0.0
        if x < X_TIP + TIP_R:
            a = math.acos(max(-1.0, min(1.0, 1 - (x - X_TIP) / TIP_R)))
            inset = TIP_R * (1 - math.sin(a))
        half, f = P.half_section(float(x), arc, edge, inset, crowned=crowned)
        if feats is not None and len(half) != n_pts:
            raise RuntimeError(f"nose_chassis: section point count changed at X {x:.1f} ({len(half)} vs {n_pts})")
        feats, n_pts = f, len(half)
        ring2 = mirror_half_ring(half)
        rings.append(np.stack([np.full(len(ring2), x), ring2[:, 0], ring2[:, 1]], axis=1))
    res = loft(np.array(rings), cap0="grid", cap1="grid", region=reg.REGION["prow"], src=NAME)
    if lod == 0:  # exact loft stations: validators that slice X-planes should slice here (no diagonal kinks)
        ctx.anchors.setdefault("stations_fia", {})["nose_chassis"] = [round(float(x), 3) for x in xs]
    m = res.mesh
    M = feats["top_centre"] + 1
    k, _side = half_seg_index(np.maximum(res.fj, 0), M)
    side_faces = res.fj >= 0
    _, cen, _ = m.unit_normals()
    fx = cen[:, 0]
    # D5-REVISED livery template v3: the Острие line starts here - the chine's middle ring vertex splits the lower band
    # (prow: the underside and the sides below the chine) from the upper canvas (crown: the side panel above the chine,
    # the top planes and the tip's chisel face, so the nose tip is never dark). The keyline strip keeps its edge loops
    # but carries the deck's own region (no accent strip on the deck in C).
    chine_mid = (feats["chine"][0] + feats["chine"][1]) // 2
    m.set(side_faces & (k < chine_mid), region=reg.REGION["prow"])
    m.set(side_faces & (k >= chine_mid), region=reg.REGION["crown"])
    m.set(res.fs == -1, region=reg.REGION["crown"])  # the start cap: the tip's chisel face
    # W2 gate fix r1 (realism r1, major 'nose tip maker-name panel'): the whole chisel face was canvas red, so the navy
    # lower band stopped at its edges and the face read as a red sticker plate carrying the maker name. The band now
    # runs on across the face: cap faces below the tip ring's chine vertex (a grid-cap rung, so the split is an edge
    # loop that meets the side band's own boundary) take the lower band, and the maker name lies over both colours
    z_chine_tip = float(rings[0][chine_mid][2])
    if lod == 0 and P.form.get("tip_face_lower_band"):
        # W2 gate fix r2 (brand-ads r2 + realism r2, majors): the split across the chisel face cut every letter of the
        # maker name at ~70 % of its cap (the face is only 62 mm tall: no 30 mm lockup fits on its 38 mm red part with
        # a margin). The whole face now takes the lower band - the navy wraps round the tip, the face's own boundary
        # ring (the grid cap's edge loop) is the split - and the white lockup sits on one ground at 8.4:1
        m.set(res.fs == -1, region=reg.REGION["prow"])
    else:
        m.set((res.fs == -1) & (cen[:, 2] < z_chine_tip), region=reg.REGION["prow"])
    m.set(res.fs == len(xs) - 1, region=reg.REGION["carbon"])  # the end cap: the cockpit well's front wall (liner)
    if P.matte_extent == "survival_cell_canvas":
        # W3 polish (realism major 'deck facets'): the anti-glare satin covers the whole upper canvas aft of X 0 (chine
        # to spine), so its edge is the red | navy split itself, not a line along the shoulder fillet's tangent; the
        # tub carries it on to XC (cockpit.build), so there is no finish line across the deck at X 980 either
        satin = side_faces & (k >= chine_mid) & (fx >= P.matte_X[0])
    else:
        # anti-glare deck: the top planes and the spine X 0 -> 980 carry the satin (low-gloss) flag
        top = side_faces & (k >= feats["shoulder"][1])
        satin = top & (fx >= P.matte_X[0]) & (fx <= P.matte_X[1])
    m.set(satin, flag=reg.FLAG["satin"])
    ctx.cache["nose"] = P
    ctx.cache["nose_crowned_lod"] = lod if crowned else ctx.cache.get("nose_crowned_lod")
    out = [("body", m)]
    if lod < 2:
        out.append(("body", camera_pods(P, lod)))
    return out


def loft_end_x(sp):
    """The loft ends at the cockpit opening's front edge (+ end_inside_tub, 0 since W0-D): its rear cap is the front
    wall of the well (W0-C: that wall sets the opening length to XC)."""
    return float(sp.d["cockpit"]["opening_inner_edge"]["front_X"]) + float(sp.d["nose_chassis"]["end_inside_tub"])


def camera_pods(P, lod=0):
    """Position-2 camera pods (left camera, right housing) in RV-CAMERA-2 (X -450..-150, |Y| 85-330, Z 325-550, C8.16).

    Gate fix r2 (realism r2: the W1 pods were 80 mm-thick bevelled bricks; design nose_chassis.form.pos2_pod, type
    'blade'): each pod is a thin horizontal aerofoil blade lofted outwards along Y from a root buried in the nose's
    shoulder - a symmetric NACA-00xx section (thick[0] -> thick[1]) on a planform whose leading edge is swept le_sweep_deg,
    a small dihedral and a rounded tip (tip_round: chord / thickness scale per tip station). The camera side (left, FIA
    -Y) adds a teardrop lens pod of revolution at the blade's leading edge (lens_pod), so the pair is camera vs housing
    (the symmetry check allows it in RV-CAMERA-2). LOD1: the same planform as a 4-point diamond section loft (12
    triangles per pod, as W0's box). A design without the blade form keeps the W1 slab below."""
    pod_d = P.form.get("pos2_pod")
    if pod_d and pod_d.get("type") == "blade":
        return _blade_pods(pod_d, lod)
    x0, x1 = -360.0, -240.0
    zt = P.zt(-300.0)
    ztop = min(zt + 30.0, 550.0) - 6.0
    zbot = ztop - 58.0
    prof = [(x0, zbot), (x1, zbot), (x1 - 25.0, ztop), (x0 + 40.0, ztop)]  # raked shark tooth, side view
    if lod > 0 or not pod_d:
        pod = extrude(prof, 140.0, 230.0, lambda a, b, c: np.stack([a, c, b], axis=1),
                      region=reg.REGION["carbon"], src="camera:pos2")
        return pod.with_mirror()
    y0, y1 = float(pod_d["root_Y"]), float(pod_d["tip_Y"])
    taper = float(pod_d["tip_scale"])
    base = np.array(prof)
    anchor = np.array([x1, zbot])  # the trailing root corner stays put: the pod leans back towards its tip

    def poly_at(c):
        t = min(max((c - y0) / (y1 - y0), 0.0), 1.0)
        s = 1.0 + (taper - 1.0) * t
        Q = anchor + (base - anchor) * s
        return Q[::-1] if _area(Q) < 0 else Q

    pod = rounded_slab(poly_at, (y0, y1, int(pod_d["edge_segs"])),
                       lambda a, b, c: np.stack([a, c, b], axis=1), float(pod_d["edge_r"]), float(pod_d["corner_r"]),
                       int(pod_d["corner_segs"]), region=reg.REGION["carbon"], src="camera:pos2")
    return pod.with_mirror()


def _blade_planform(b):
    """Planform laws of the blade pod (right side): x_le(y), x_te(y), thickness(y), z_mid(y)."""
    ref, tip = float(b["root_ref_Y"]), float(b["tip_Y"])
    kle, kte = math.tan(math.radians(float(b["le_sweep_deg"]))), math.tan(math.radians(float(b["te_sweep_deg"])))
    kd = math.tan(math.radians(float(b["dihedral_deg"])))
    t0, t1 = (float(v) for v in b["thick"])

    def law(y):
        f = min(max((y - ref) / (tip - ref), 0.0), 1.0)
        return (float(b["le_X_at_root"]) + (y - ref) * kle, float(b["te_X_at_root"]) + (y - ref) * kte,
                t0 + (t1 - t0) * f, float(b["z_mid_root"]) + (y - ref) * kd)
    return law


def _blade_pods(b, lod):
    law = _blade_planform(b)
    tips = {float(k): v for k, v in b.get("tip_round", {}).items()}
    C = reg.REGION["carbon"]
    if lod == 0:
        from .engine_cover_airbox import _aerofoil_xy
        n = int(b.get("section_pts", 6)) + 1
        rings = []
        for y in b["stations_Y"]:
            y = float(y)
            xl, xt, th, zm = law(y)
            cs, ts = tips.get(y, (1.0, 1.0))
            ch = (xt - xl) * cs
            xl = xl + 0.4 * (xt - xl) * (1.0 - cs)  # the tip rounds about the 40 % chord point
            sec = _aerofoil_xy(ch, th * ts, n)
            rings.append(np.stack([xl + sec[:, 0], np.full(len(sec), y), zm + sec[:, 1]], axis=1))
        blade = loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=C, src="camera:pos2").mesh
        pods = blade.with_mirror()
        lp = b.get("lens_pod")
        if lp:
            yl = float(lp["Y"])
            xl, _xt, _th, zm = law(yl)
            x_n = xl - float(lp["nose_ahead_of_le"])
            L, R = float(lp["length"]), float(lp["r"])
            prof = [(float(t) * L, float(r) * R) for t, r in lp["rings"]]
            ys = -yl if lp.get("side", "left") == "left" else yl

            def frame(a, r, ang, _x=x_n, _y=ys, _z=zm):
                return np.stack([_x + a, _y + r * np.cos(ang), _z + r * np.sin(ang)], axis=1)

            lens = lathe(prof, int(lp.get("segments", 8)), frame, region=C, src="camera:pos2")
            pods = MeshData.merge([pods, lens])
        return pods
    # LOD1 (and LOD2 if ever asked): a 4-point diamond section at the root and the tip
    ys = [float(b["stations_Y"][0]), float(b["tip_Y"])]
    rings = []
    for y in ys:
        xl, xt, th, zm = law(y)
        rings.append(np.array([(xl, y, zm), (0.5 * (xl + xt), y, zm - th / 2), (xt, y, zm), (0.5 * (xl + xt), y, zm + th / 2)]))
    blade = loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=C, src="camera:pos2").mesh
    return blade.with_mirror()


def _area(Q):
    x, y = Q[:, 0], Q[:, 1]
    return float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))
