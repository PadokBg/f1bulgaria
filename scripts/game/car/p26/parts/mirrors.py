"""Mirror housings, glass, bezels, lateral lights and stays (spec 1.3 "Mirrors"). Right side built, left mirrored.

Wave 1 (design mirrors.housing / glass / inner_stay, lead decisions D3 / D4, review m7):
- Housing plan inside RV-MIRROR-BODY: the rear face is PARALLEL to the glass (inboard normal 26 deg to X; W0 followed
  the RV's 20.9 deg edge, so the glass's inboard end sat 13 mm deep in the housing and 24 % of it was hidden at 15 deg
  head yaw), the end faces lie on the RV's Y 470 / 680 edges, the leading face is one convex curve touching the RV's
  front edge (a corner with a large fillet between two rounded front corners). R6 plan corners at the rear.
- Z-level loft: every top / bottom perimeter edge R6, and 20 deg chamfers at the top and bottom of the leading face
  (the leading-face points recede as the level nears the top / bottom face).
- Glass 200 x 50, convex, on the rear face; a raised bezel (closed ring, `bezel`) frames it, so the glass edge sits
  `recess` below the frame (spec: recessed 4 mm) without a boolean.
- Inner stay (D4): a blade whose trailing edge runs along the rear face of RV-MIRROR-ISTAY (X 1100) at its floor
  (Z 600 + margin), pitched nose-up so its lower silhouette from the driver's eye is that trailing edge; outboard it
  sweeps forward and turns up into the housing's underside. It closes the sight-line gap to the inlet-cowl lip down
  to the RV floor (below it only the cowl can: see the wave-1 report).
- Rear stay: a thin rounded bar, < 10 mm in Y and < 50 mm in Z in any X-plane (C3.7.6 h).
LOD1 / LOD2: the same plan, coarse, as a plain extrusion; W0 stays.
"""
import math

import numpy as np

from .. import registry as reg
from ..mesh import MeshData, extrude, grid_slab
from ..section import rounded_chain, symmetric_airfoil
from ..sweep import resample_path, straight_path, sweep
from ._g1 import edge_round_levels, ring_shell, rounded_plan, z_level_loft

NAME = "mirrors"


class Housing:
    """Plan geometry of the right housing (FIA X, Y)."""

    def __init__(self, d):
        hs = d["housing"]
        g = d["glass"]
        self.z0, self.z1 = [float(v) for v in hs["Z"]]
        ang = math.radians(g["inboard_normal_deg_to_X"])
        self.n = np.array([math.cos(ang), -math.sin(ang)])  # glass / rear-face normal, rearward and inboard
        self.t = np.array([math.sin(ang), math.cos(ang)])  # along the rear face, outboard
        self.y_in, self.y_out = float(hs["inboard_Y"]), float(hs["outboard_Y"])
        ro = np.array(hs["rear_outboard_corner"], dtype=np.float64)  # (X, Y) on y_out
        # rear-face line through the outboard rear corner; its inboard end on y_in
        s = (self.y_in - ro[1]) / self.t[1]
        self.p_ri = ro + self.t * s
        self.p_ro = ro
        lf = hs["leading_face"]
        self.p_fo = np.array([float(lf["outboard_X"]), self.y_out])
        self.p_fi = np.array([float(lf["inboard_X"]), self.y_in])
        self.p_m = np.array(lf["mid"], dtype=np.float64)
        self.r_rear = float(hs["rear_corner_r"])
        self.r_front = float(lf["corner_r"])
        self.r_mid = float(lf["mid_r"])
        self.ch = hs["chamfer"]
        self.nose = hs.get("nose")
        self.edge_r = float(hs["edge_r"])
        self.segs = hs["segs"]

    def sharp(self, setback=0.0):
        """Sharp plan polygon CCW (seen from +Z): rear-inboard, rear-outboard, front-outboard, mid, front-inboard.
        setback moves the leading-face vertices rearward (the chamfer bands)."""
        fo = self.p_fo + np.array([setback, 0.0])
        sb_i = setback
        if self.nose:
            # the inboard end is the shallow one (~48 mm from the leading face to the rear face): its front vertex rolls
            # back only as far as its R front + R rear corner arcs still fit on the end edge (a full-depth roll-back
            # collapsed that edge to 0.02 mm and left zero-area cap triangles)
            sb_i = min(setback, float(self.p_ri[0] - self.p_fi[0]) - (self.r_front + self.r_rear) - 3.0)
        fi = self.p_fi + np.array([sb_i, 0.0])
        m = self.p_m + np.array([setback, 0.0])
        return np.array([self.p_ri, self.p_ro, fo, m, fi])

    def setback(self, z):
        """Leading-face recession at Z. W2 gate fix r1 (realism r1, major 'mirrors': chamfered rectangular boxes with
        flat tops read as primitives beside the driver): with design housing.nose the leading face is a streamlined
        nose in side view - a superellipse |u|^p + |s / depth|^p = 1 over the housing's height (u from the mid-height),
        so the face is most forward at mid-height and rolls back `depth` mm into the top and bottom faces (the old 20
        deg chamfers already set the extreme levels back ~38 mm). Without it: 0 on the vertical leading face, the 20
        deg chamfer plane in the top / bottom `h` mm, and a fillet of radius `fold_r` between them."""
        if self.nose:
            depth, pw = float(self.nose["depth"]), float(self.nose["power"])
            zc, hh = 0.5 * (self.z0 + self.z1), 0.5 * (self.z1 - self.z0)
            u = min(abs(z - zc) / hh, 1.0)
            return depth * (1.0 - (1.0 - u ** pw) ** (1.0 / pw))
        h, rf = float(self.ch["h"]), float(self.ch["fold_r"])
        tan = math.tan(math.radians(self.ch["deg"]))
        d = max(z - (self.z1 - h), (self.z0 + h) - z)  # height into the band, from the fold line
        turn = math.radians(90.0 - self.ch["deg"])  # vertical face -> chamfer
        tl = rf * math.tan(turn / 2)  # fillet tangent length
        h_t = rf * (math.cos(math.radians(self.ch["deg"])) - math.tan(turn / 2))  # fillet -> chamfer tangent point
        if d <= -tl:
            return 0.0
        if d >= h_t:
            return d / tan  # on the chamfer plane
        # on the fillet: centre (s = rf, height = -tl) from the fold line (s rearward, height towards the face)
        u = d + tl
        return rf - math.sqrt(max(rf * rf - u * u, 0.0))

    def plan_at(self, z, lod):
        """Rounded plan outline at Z (fixed point count per LOD)."""
        s = self.segs["lod0"] if lod == 0 else self.segs["lod1" if lod == 1 else "lod2"]
        if lod == 0:
            setback, inset = self.setback(z), self._inset(z)
        else:
            setback, inset = 0.0, 0.0
        radii = [self.r_rear, self.r_rear, self.r_front, self.r_mid, self.r_front]
        segs = [s["rear"], s["rear"], s["front"], s["mid"], s["front"]]
        divs = s["divs"]  # edges: rear face, outboard end, front-outboard -> mid, mid -> front-inboard, inboard end
        return rounded_plan(self.sharp(setback), radii, segs, divs, inset)

    def _inset(self, z):
        r = self.edge_r
        if z < self.z0 + r:
            return r - math.sqrt(max(r * r - (self.z0 + r - z) ** 2, 0.0))
        if z > self.z1 - r:
            return r - math.sqrt(max(r * r - (z - (self.z1 - r)) ** 2, 0.0))
        return 0.0

    def levels(self, lod):
        if lod > 0:
            return [self.z0, self.z1]
        if self.nose:
            zc, hh = 0.5 * (self.z0 + self.z1), 0.5 * (self.z1 - self.z0)
            extra = [zc] + [zc + sg * hh * float(u) for u in self.nose["levels_u"] for sg in (-1.0, 1.0)]
            zs, _ = edge_round_levels(self.z0, self.z1, self.edge_r, int(self.segs["lod0"]["edge"]), extra)
            return zs
        h, rf = float(self.ch["h"]), float(self.ch["fold_r"])
        tl = rf * math.tan(math.radians(90.0 - self.ch["deg"]) / 2)
        k = int(self.ch["levels"])
        h_t = rf * (math.cos(math.radians(self.ch["deg"])) - tl / rf)
        band = [-tl + (h_t + tl) * i / k for i in range(k + 1)] + [0.5 * (h_t + h)]  # the fold fillet, the chamfer
        extra = [self.z1 - h + v for v in band] + [self.z0 + h - v for v in band]
        zs, _ = edge_round_levels(self.z0, self.z1, self.edge_r, int(self.segs["lod0"]["edge"]), extra)
        return zs

    def rear_frame(self):
        """Rear-face frame: origin (the face's mid-point at mid-height), t (outboard along the face), n (out of the face,
        rearward-inboard), with the flat face's extents (t from the inboard end, z)."""
        mid = 0.5 * (self.p_ri + self.p_ro)
        return mid, self.t, self.n


def build(ctx, lod):
    d = ctx.spec.d["mirrors"]
    H = Housing(d)
    out = []
    housing = z_level_loft(lambda z: H.plan_at(z, lod), H.levels(lod), region=reg.REGION["prow"], src=NAME + ":housing")
    parts = [housing]
    parts += stays(d, lod)
    if lod == 0:
        parts.append(bezel(d, H))
    body = MeshData.merge(parts)
    out.append(("body", body.with_mirror()))
    if lod == 0:
        out.append(("mirror_glass", glass(d, H).with_mirror(flip_u=True)))
    # lateral safety light on the outboard end face (Y = y_out), light id 5 (right) / 4 (left)
    if lod < 2:
        lw, lh = d["lateral_light"]["size"]
        xc = 0.5 * (H.p_fo[0] + H.p_ro[0]) + float(d["lateral_light"].get("x_offset", 0.0))
        zc = 0.5 * (H.z0 + H.z1)
        quad = np.array([[-lw / 2, -lh / 2], [lw / 2, -lh / 2], [lw / 2, lh / 2], [-lw / 2, lh / 2]])
        light = extrude(quad, -2.0, 3.0, lambda u, v, t: np.stack([xc + u, H.y_out + t, zc + v], axis=1),
                        part=reg.LIGHT["mirror_r"], src=NAME + ":lateral_light")
        out.append(("lights", _light_pair(light, reg.LIGHT["mirror_r"], reg.LIGHT["mirror_l"])))
    return out


def glass_frame(d, H):
    """Glass centre (X, Y, Z) on the rear face and its in-plane axes (t outboard, z up), normal n (towards the
    driver). The centre sits `offset_t` along the face from the flat face's middle (D3: inboard favours the left
    glass, whose outboard end leaves the frame at 15 deg head yaw)."""
    g = d["glass"]
    mid, t, n = H.rear_frame()
    c2 = mid + t * float(g.get("offset_t", 0.0))
    zc = 0.5 * (H.z0 + H.z1) + float(g.get("offset_z", 0.0))
    return np.array([c2[0], c2[1], zc]), np.array([t[0], t[1], 0.0]), np.array([n[0], n[1], 0.0])


def glass(d, H):
    """Glass: a closed slab, reflective face convex (radius convex_R), its EDGE `recess` below the bezel's top; the
    back face buried 2 mm into the housing. UVs 0-1 over the glass."""
    g = d["glass"]
    c, t, n = glass_frame(d, H)
    hw, hh = g["w"] / 2, g["h"] / 2
    R = float(g["convex_R"])
    lift = float(d["bezel"]["height"]) - float(g["recess"])  # glass edge above the rear face
    us, vs = np.linspace(-hw, hw, 9), np.linspace(-hh, hh, 4)
    uu, vv = np.meshgrid(us, vs, indexing="ij")
    sag = R - np.sqrt(R * R - uu * uu - vv * vv)
    bulge = sag.max() - sag  # the centre stands proud towards the viewer (+n)

    def surf(off):
        k = lift + bulge + off
        return c[None, None, :] + uu[..., None] * t + vv[..., None] * np.array([0.0, 0.0, 1.0]) + k[..., None] * n

    gl = grid_slab(surf(0.0), surf(-(lift + 2.0) - bulge), region=reg.REGION["prow"], src=NAME + ":glass")
    gl.uv = _planar_uv(gl, c, t, hw, hh)
    return gl


def bezel(d, H):
    """Raised frame round the glass: a closed ring (torus-like shell) on the rear face, `width` wide, standing `height`
    proud of the face and buried 1 mm; inner edge = the glass outline + clearance (C14.2: 200 x 50 +2/-0)."""
    b = d["bezel"]
    g = d["glass"]
    c, t, n = glass_frame(d, H)
    up = np.array([0.0, 0.0, 1.0])
    cl = float(b["clearance"])
    w, hgt, r_in = float(b["width"]), float(b["height"]), float(g["corner_r"])
    seg = int(b["corner_segs"])

    def outline(grow):
        hw, hh = g["w"] / 2 + cl + grow, g["h"] / 2 + cl + grow
        pts = [(hw, -hh), (hw, hh), (-hw, hh), (-hw, -hh)]
        ring, _ = rounded_chain(np.array(pts), [r_in + cl + grow] * 4, [seg] * 4, closed=True)
        return ring

    def ring3(o, k):
        return c[None, :] + o[:, :1] * t[None, :] + o[:, 1:2] * up[None, :] + k * n[None, :]

    inner, outer = outline(0.0), outline(w)
    rings = [ring3(inner, -1.0), ring3(outer, -1.0), ring3(outer, hgt), ring3(inner, hgt)]
    return ring_shell(rings, region=reg.REGION["prow"], src=NAME + ":bezel")


def stays(d, lod):
    """Inner stay (D4 blade, LOD0; the W0 blade at LOD1 / LOD2) and the rear stay."""
    parts = []
    st = d["inner_stay"]
    if lod == 0 and st.get("blade"):
        parts.append(inner_stay_blade(st))
    else:
        blade = symmetric_airfoil(st["chord"], st["thick"], 8 if lod == 0 else 4)
        parts.append(sweep(straight_path(_extend(st["to"], st["from"], 0.15), st["to"]),
                           np.stack([-blade[:, 0], blade[:, 1]], axis=1), up=(1.0, 0.0, 0.0), apex=len(blade) // 2,
                           region=reg.REGION["carbon"], src=NAME + ":stay"))
    rs = d["rear_stay"]
    hz, ty = rs["height_Z"] / 2, rs["thick_Y"] / 2
    if lod == 0 and rs.get("section") == "blade":
        # W1 gate fix (realism r1: the stays read heavy): a slim streamlined blade across the flow - a symmetric
        # aerofoil of `height_Z` along Z and `thick_Y` along Y (C3.7.6 h: < 50 x < 10 in any X-plane)
        foil = symmetric_airfoil(2.0 * hz, 2.0 * ty, 8)
        rect = np.stack([foil[:, 0] - hz, foil[:, 1]], axis=1)
    elif lod == 0:
        rect, _ = rounded_chain(np.array([[-hz, -ty], [hz, -ty], [hz, ty], [-hz, ty]]), [ty * 0.9] * 4, [2] * 4, closed=True)
    else:
        rect = np.array([[-hz, -ty], [hz, -ty], [hz, ty], [-hz, ty]])
    tp = rs.get("taper") if lod == 0 and rs.get("section") == "blade" else None
    if tp:
        # W2 gate fix r2 (realism r2, major 'mirror stay': a thick flat plank with a square end resting on the sidepod
        # top): the blade's chord (along Z) tapers from chord_from at the housing to chord_to, and over the last
        # foot.len_frac of the run (into the body) it flares by foot.scale on a smoothstep - a fillet-like foot where it
        # meets the sidepod, so the visible junction is a flare, not a square cut
        n_st = int(tp["stations"])
        c_a, c_b = float(tp["chord_from"]), float(tp["chord_to"])
        fl, fs = float(tp["foot"]["len_frac"]), float(tp["foot"]["scale"])
        if rs.get("via"):
            path, L_to = _stay_path_via(rs, n_st)
        else:
            end = _extend(rs["from"], rs["to"], 0.12)
            path = straight_path(rs["from"], end, n_st)
            L_to = 1.0 / 1.12  # the design 'to' along the extended path

        def stay_section(i):
            t = i / (n_st - 1)
            c = c_a + (c_b - c_a) * min(t / L_to, 1.0)
            u = min(max((t - (L_to - fl)) / fl, 0.0), 1.0)
            k = 1.0 + (fs - 1.0) * u * u * (3.0 - 2.0 * u)
            f = symmetric_airfoil(c * k, 2.0 * ty * min(k, 1.15), 8)
            return np.stack([f[:, 0] - 0.5 * c * k, f[:, 1]], axis=1)

        parts.append(sweep(path, stay_section(0), up=(0.0, 0.0, 1.0), section_fn=stay_section, cap_mode="ear",
                           region=reg.REGION["carbon"], src=NAME + ":rear_stay"))
        return parts
    if rs.get("via"):
        # the LOD1 / LOD2 stay follows the same legs (from -> via(s) -> buried end) unsmoothed: one ring per via
        a, b = (np.asarray(rs[k], dtype=np.float64) for k in ("from", "to"))
        vias = np.asarray(rs["via"], dtype=np.float64).reshape(-1, 3)
        end = b + (b - vias[-1]) / np.linalg.norm(b - vias[-1]) * 0.12 * float(np.linalg.norm(b - a))
        coarse = np.vstack([a[None, :], vias, end[None, :]])
    else:
        coarse = straight_path(rs["from"], _extend(rs["from"], rs["to"], 0.12))
    parts.append(sweep(coarse, rect, up=(0.0, 0.0, 1.0), cap_mode="ear", region=reg.REGION["carbon"],
                       src=NAME + ":rear_stay"))
    return parts


def inner_stay_blade(st):
    """The D4 inner stay: path = the blade's mid-chord line (design inner_stay.blade.path: from the chassis root, along
    the RV's rear face at X 1100 - chord/2, then sweeping forward and turning up into the housing), section = a symmetric
    aerofoil pitched `incidence` deg nose-up (trailing edge low) on the horizontal run. Where the path turns up (from
    Y `turn_Y[0]` to `turn_Y[1]`) the pitch eases to 0 and the chord tapers to `chord_tip`, so the blade stays inside
    RV-MIRROR-ISTAY (|Y| <= 500) and within the housing's depth where it enters its underside. Rotation-minimising
    frames seeded with +X keep the chord along X over the whole span."""
    bl = st["blade"]
    c0, c1 = float(bl["chord"]), float(bl["chord_tip"])
    th, inc0 = float(bl["thick"]), math.radians(bl["incidence_deg"])
    y0, y1 = [float(v) for v in bl["turn_Y"]]
    n_foil = int(bl["foil_pts"])
    path = resample_path(np.array(bl["path"], dtype=np.float64), int(bl["stations"]))
    unit = symmetric_airfoil(1.0, th, n_foil)  # (chordwise, normal) for a unit chord; thickness absolute
    apex = int(np.argmin(unit[:, 0]))

    def section(i):
        t = min(max((path[i][1] - y0) / (y1 - y0), 0.0), 1.0)
        t = t * t * (3.0 - 2.0 * t)
        c = c0 + (c1 - c0) * t
        inc = inc0 * (1.0 - t)
        foil = symmetric_airfoil(c, th, n_foil)
        # (a along R ~ +X rearward, b along S): chordwise LE -> TE = +a; nose-up = TE down = +b on the horizontal run
        ca, sa = math.cos(inc), math.sin(inc)
        return np.stack([foil[:, 0] * ca - foil[:, 1] * sa, foil[:, 0] * sa + foil[:, 1] * ca], axis=1)

    return sweep(path, section(0), up=(1.0, 0.0, 0.0), apex=apex, section_fn=section, region=reg.REGION["carbon"],
                 src=NAME + ":stay")


def _stay_path_via(rs, n_st):
    """W3 pack (realism check after the W3 polish, major 'the dived rear stay runs through the inlet cowl's lip'): the
    rear stay keeps its high line over the cowl (from -> via) and only then dives into the sidepod top (via -> to), one
    smooth PCHIP curve (`via` one point or a list); the end is buried past 'to' by 12 % of the from -> to distance
    along the last via -> to direction. Returns (n_st stations evenly spaced in arc length, the arc fraction at 'to') - the taper and the foot
    flare are placed by that fraction, as on the straight stay."""
    a, b = (np.asarray(rs[k], dtype=np.float64) for k in ("from", "to"))
    vias = np.asarray(rs["via"], dtype=np.float64).reshape(-1, 3)  # one point or a list of points
    tail = (b - vias[-1]) / np.linalg.norm(b - vias[-1])
    end = b + tail * 0.12 * float(np.linalg.norm(b - a))
    ctrl = np.vstack([a[None, :], vias, b[None, :], end[None, :]])
    dense = resample_path(ctrl, 401)
    arc = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(dense, axis=0), axis=1))])
    i_to = int(np.argmin(np.linalg.norm(dense - b[None, :], axis=1)))
    return resample_path(ctrl, n_st), float(arc[i_to] / arc[-1])


def _extend(p_keep, p_move, frac):
    """p_move pushed further away from p_keep by frac of their distance (bury a stay end in the body)."""
    a, b = np.asarray(p_keep, dtype=np.float64), np.asarray(p_move, dtype=np.float64)
    return b + (b - a) * frac


def _light_pair(right, id_r, id_l):
    left = right.mirrored_y(swap_part_ids=False)
    left.part[:] = id_l
    right = right.copy()
    right.part[:] = id_r
    return MeshData.merge([right, left])


def _planar_uv(mesh, c, t, hw, hh):
    uv = np.zeros((mesh.n_corners(), 2))
    k = 0
    for f in mesh.faces:
        for vi in f:
            p = mesh.v[vi]
            u = float(np.dot(p - c, t)) / (2 * hw) + 0.5
            v = (p[2] - c[2]) / (2 * hh) + 0.5
            uv[k] = (min(max(u, 0.0), 1.0), min(max(v, 0.0), 1.0))
            k += 1
    return uv
