"""Cockpit tub X 980 -> 1830 (850 x 400 opening = the C3.16.10 aperture box), coaming bead, headrest pads,
position-1 camera (spec 1.3 "Monocoque and cockpit").

The opening is built by construction (spec 5.2): a loft of U-shaped sections - outer chassis wall continuing the
nose section, the rim top falling 8 deg outward, the inner wall and a 150 mm liner floor - so the well is open
from above without a boolean. The inner edge follows the opening plan: straight at Y +-55 at X 980, R150 plan
corners, sides at Y +-200 from X 1130 (the side pads narrowing it to +-160 from X 1430 are the `headrest` node).
`cockpit_bead` (R15 tube round the opening) and `headrest` are separate nodes (hidden in the driver's-eye view).

Wave 1 (design cockpit.form), all for C3.7.3 c/d (Mid Chassis: concave R >= 50 except near the halo / aperture,
convex R >= 25 below Z 200) and a seamless nose -> tub junction:
- The tub's first section continues the nose's last one: same bottom corner, chine height, side crown, shoulder vertex
  and radius, top crown (W0 had a 16 mm chine step and a 2-5 mm top step at X 980). Over X 980 -> 980 + front_blend
  the outer part morphs into the rim shape (8 deg outward fall, R20 outer corner); the opening edge is the level
  coaming (rim_top) from the start, 1.5 mm proud of the deck at the straight front edge.
- The outer half-width starts with the nose's plan slope at X 980 (W0: a 7.5 deg concave kink in plan) and is the W0
  PCHIP from X 1150 on, so the rear body that buries its inboard edge in the tub wall is untouched.
- The rim top (rim_top) is smooth: the W0 table through PCHIP to X 1478, then a concave R80 arc, a 45 deg ramp and a
  convex R80 arc up to Z 725 (W0: linear, R ~ 0 kinks at X 1480 and 1600). The liner floor keeps the W0 rim table
  (rim_z - liner_depth), which the rear body's buried contour runs under.
- Headrest pads are rounded slabs (R8 inner top edge per spec), not boxes.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, box, rounded_slab
from ..section import Pchip, linear, mirror_half_ring, rounded_chain
from ..sweep import resample_path, sweep_mirrored
from ._g1 import RiseCurve, crown_vertex, hermite, right_normal, smoothstep
from ._util import half_seg_index, stations
from .nose_chassis import NoseParams

NAME = "cockpit"


class Tub:
    def __init__(self, sp):
        d = sp.d
        op = d["cockpit"]["opening_inner_edge"]
        self.sp = sp
        self.x0, self.x1 = float(op["front_X"]), float(op["rear_X"])
        self.front_half = float(op["front_straight_half_Y"])
        self.corner_r = float(op["front_corner_plan_r"])
        self.side_half = float(op["side_half_Y"])
        # W0 rim table, linear: the liner floor (rim_z - depth) and the rear body's buried contour follow it
        self.rim_z = linear(op["rim_Z"]["X"], op["rim_Z"]["Z"])
        self.rim_x = list(op["rim_Z"]["X"])
        ro = d["cockpit"]["rim_outer_half_Y"]
        nc = d["nose_chassis"]
        last = dict(zip(nc["columns"], nc["stations"][-1]))
        # W0 outer half-width: continues the nose's last station (255 at X 980) into the rim outer table
        self._w_out_w0 = Pchip([self.x0] + ro["X"], [last["w_up"]] + ro["Y"])
        self.last = last
        self.depth = float(d["cockpit"]["liner_depth"])
        self.fall = math.radians(d["cockpit"]["coaming_bead"]["top_outward_fall_deg"])
        self.bead_r = float(d["cockpit"]["coaming_bead"]["r"])
        self.bead_end_x = float(d["cockpit"]["coaming_bead"]["end_X"])
        self.bead_form = d["cockpit"]["coaming_bead"].get("form")
        self.form = d["cockpit"].get("form") or {}
        self.nose = NoseParams(sp)
        self.p0 = self.nose.params(self.x0)  # the nose's section parameters at the junction
        f = self.form
        if f.get("rim"):
            rf = f["rim"]
            xs = [x for x in self.rim_x if x < rf["rise_X0"]] + [float(rf["rise_X0"])]
            lead = Pchip(xs, [float(self.rim_z(x)) for x in xs])
            self.rim_top = RiseCurve(lead, rf["rise_X0"], rf["head_Z"], rf["concave_r"], rf["convex_r"], rf["ramp_deg"])
        else:
            self.rim_top = self.rim_z
        if f.get("w_out"):
            wf = f["w_out"]
            self._wx1 = float(wf["blend_to_X"])
            eps = 0.25
            self._s_nose = float((self.nose.f["w_up"](self.x0) - self.nose.f["w_up"](self.x0 - eps)) / eps)
            self._s_w0 = float((self._w_out_w0(self.x0 + eps) - self._w_out_w0(self.x0)) / eps)
        else:
            self._wx1 = None
        self.blend = float(f.get("front_blend", 0.0))
        rs = f.get("rear_shoulder")
        self.rs = None
        if rs:
            self.rs = {"x0": float(rs["from_X"]), "y": float(rs["fold_Y"]), "deg": math.radians(float(rs["fall_deg"])),
                       "r": float(rs["fold_r"]), "law": str(rs.get("law", "quadratic")),
                       "radius_s": float(rs.get("radius_s", 1.0))}

    # ---------------------------------------------------------------- plan and rim
    def w_out(self, x):
        """Outer half-width at X. Wave 1: the W0 PCHIP plus a Hermite correction on [x0, blend_to_X] (zero value at
        both ends, zero slope at the rear) so the plan outline leaves the nose with the nose's own slope."""
        w = float(self._w_out_w0(x))
        if self._wx1 is not None and self.x0 <= x < self._wx1:
            w += float(hermite(x, self.x0, self._wx1, 0.0, 0.0, self._s_nose - self._s_w0, 0.0))
        return w

    def w_in(self, x):
        """Opening inner half-width at X (front straight, R150 plan corner, sides)."""
        cx = self.x0 + self.corner_r
        if x >= cx:
            return self.side_half
        dx = cx - x
        return self.front_half + math.sqrt(max(self.corner_r ** 2 - dx * dx, 0.0))

    def rear_s(self, x):
        """Rear-shoulder weight: 0 ahead of form.rear_shoulder.from_X, rising as u^2 to 1 at XC (u = the fraction of the
        run), so the rim's side profile only ever curves down (convex) and ends at XC at its steepest."""
        if self.rs is None or x <= self.rs["x0"]:
            return 0.0
        u = min((x - self.rs["x0"]) / (self.x1 - self.rs["x0"]), 1.0)
        return u * u

    def b(self, x):
        """0 at the nose junction, 1 once the rim shape has taken over (smoothstep over form.front_blend)."""
        return 1.0 if self.blend <= 0 else smoothstep((x - self.x0) / self.blend)

    def nose_plane(self, y):
        """The nose's (uncrowned) top plane at the junction: z at half-width y."""
        p = self.p0
        return p["z_int"] - y * math.tan(math.radians(p["cf_deg"]))

    def rim_inner(self, x):
        """Rim height at the opening edge: the smooth rim table (the coaming stays level round the front corners; only
        the outer part of the section morphs out of the nose)."""
        return float(self.rim_top(x))

    # ---------------------------------------------------------------- section
    def half_section(self, x, arc, crowned=False):
        """Half U-section at X: bottom centre -> bottom corner -> chine -> (side crown) -> rim outer corner ->
        (top crown) -> rim inner corner -> liner corner -> liner centre."""
        p0 = self.p0
        w_up = self.w_out(x)
        w_in = min(self.w_in(x), w_up - 30.0)
        b = self.b(x)
        rim_t = float(self.rim_top(x))
        z_out_t = rim_t - (w_up - w_in) * math.tan(self.fall)
        cr0 = self.nose.form.get("crown") if crowned else None
        z_sh_n = self.nose_plane(w_up) - (float(cr0.get("shoulder_drop", 0.0)) if cr0 else 0.0)  # = the nose's vertex
        zb = float(p0["zb"])
        z_ch = zb + float(p0["z_ch_frac"]) * (float(p0["zt"]) - zb)  # the nose's chine height, carried on
        ch_off = float(p0["w_ch"] - p0["w_up"])
        z_c = (1 - b) * z_sh_n + b * z_out_t
        # W1 gate fix (realism r1, XC): over the last stretch before XC the rim's outboard part folds down at fold_Y into a
        # steep fall to the outer corner, so the tub's rear corners meet the engine-cover shoulder at XC (the corners
        # stood 20-103 mm proud of it at |Y| 250-345 and ended in a flat vertical face)
        s_r = self.rear_s(x)
        fold = None
        z_c0 = z_c  # the unlowered outer corner: the crown / fold vertex stays on the rim's own top line
        if s_r > 0.0:
            rs = self.rs
            z_f = rim_t - (rs["y"] - w_in) * math.tan(self.fall)
            fold = (rs["y"], z_f)
            z_c = (1.0 - s_r) * z_c + s_r * (z_f - (w_up - rs["y"]) * math.tan(rs["deg"]))
        r_c = (1 - b) * float(p0["r_t"]) + b * float(self.form.get("rim_outer_r", 20.0))
        floor = float(self.rim_z(x)) - self.depth
        cr = self.nose.form.get("crown") if crowned else None
        # the tub's crowns are the nose's circles, sampled more coarsely (form.crown_segments): the chord sag of an
        # R1500 arc over ~35 mm steps is < 0.1 mm, so the junction still matches
        crown_segs = int(self.form.get("crown_segments", cr["segments_lod0"] if cr else 0))
        corners = [(0.0, zb), (w_up, zb), (w_up + ch_off, z_ch)]
        radii = [0, float(p0["r_b"]), float(p0["r_ch"])]
        segs = [0, arc, arc]
        outer = (w_up, z_c)
        if cr and cr["side_frac"] > 0:
            chn = np.array(corners[-1])
            corners.append(tuple(crown_vertex(chn, outer, cr["side_frac"], right_normal(chn, outer))))
            radii.append(float(cr["side_r"]))
            segs.append(crown_segs)
        corners.append(outer)
        radii.append(r_c)
        # W2 gate fix r2: the shoulder (outer) corner takes the nose's refined shoulder segments, so the junction
        # sections still match point for point (nose_chassis.half_section_crowned)
        segs.append(int(cr.get("shoulder_segs_lod0", arc)) if cr else arc)
        if cr:
            # the nose's top crown vertex at the junction (on the old plane's mid-span between the shoulder and the ridge
            # start), easing onto the straight rim top as b -> 1 (a corner on a straight edge rounds to nothing)
            cf = math.radians(p0["cf_deg"])
            y_r0 = self.nose.ridge_r * math.sin(cf)
            zt0 = float(p0["zt"])
            r0 = (y_r0, zt0 - self.nose.ridge_r + math.sqrt(self.nose.ridge_r ** 2 - y_r0 ** 2))
            sh_n = (w_up, z_sh_n)
            m_n = crown_vertex(sh_n, r0, cr["top_frac"], right_normal(sh_n, r0))
            rim_in = rim_t
            m_t = 0.5 * (np.array((w_up, z_c0)) + np.array((w_in, rim_in)))
            m = (1 - b) * m_n + b * m_t
            r_m = float(cr["top_r"])
            if fold is not None:  # the crown vertex becomes the rear shoulder's fold
                m = (1.0 - s_r) * m + s_r * np.array(fold)
                # the radius drops to fold_r while the fold is still shallow (by s = radius_s): a wide crown radius on a
                # growing fold spread the arc over the whole rim top, which sagged inboard and came back up (a concave
                # side profile on the rim top, C3.7.3 c)
                k = max(1.0 - s_r / float(self.rs.get("radius_s", 1.0)), 0.0) ** 2
                r_m = self.rs["r"] + (r_m - self.rs["r"]) * k
            corners.append(tuple(m))
            radii.append(r_m)
            segs.append(crown_segs)
        else:
            rim_in = rim_t
        corners += [(w_in, rim_in), (w_in, floor), (0.0, floor)]
        radii += [6, 10, 0]
        segs += [max(arc - 1, 0), max(arc - 1, 0), 0]
        divs = 0
        if crowned and self.form.get("edge_div"):
            ed = self.form["edge_div"]
            divs = [int(ed["bottom"]), int(ed["lower_side"])] + [0] * (len(corners) - 4) + [int(ed["liner"])]
        half, f = rounded_chain(corners, radii, segs, edge_div=divs)
        n = len(corners)
        feats = {"bottom_corner": f[1], "chine": f[2], "rim_outer": f[n - 5 if cr else n - 4], "rim_inner": f[n - 3],
                 "liner_corner": f[n - 2], "n": len(half)}
        return half, feats


def build(ctx, lod):
    sp = ctx.spec
    r = reg.res(NAME, lod)
    T = Tub(sp)
    out = []
    crowned = lod == 0 and bool(T.nose.form.get("crown"))
    # ---------------- tub
    arc_st = max(3, r["st"] // 3)
    angles = np.linspace(0, math.pi / 2, arc_st)
    if lod == 0 and T.form.get("corner_angles_deg_lod0"):  # W2 gate fix r3: a finer R150 corner (deck facets, coaming)
        angles = np.radians(np.array(T.form["corner_angles_deg_lod0"], dtype=np.float64))
        arc_st = len(angles)
    xs_arc = [T.x0 + T.corner_r - T.corner_r * math.cos(a) for a in angles]
    must = [1430, 1480, 1500, 1600, 1780] if lod == 0 else []
    n_st = r["st"]
    if lod == 0 and T.form:
        rim = T.rim_top
        must = sorted(set(must) | {round(v, 3) for v in getattr(rim, "breakpoints", lambda: [])()}
                      | {T.x0 + T.blend} | set(T.form.get("extra_stations", [])))
        n_st = int(T.form.get("lod0_stations", n_st))
    xs = np.concatenate([xs_arc[:-1], stations(xs_arc[-1], T.x1, n_st - arc_st + 1, must=must)])
    rings, feats = [], None
    for x in xs:
        half, f = T.half_section(float(x), r["arc"], crowned=crowned)
        if feats is not None and len(half) != feats["n"]:
            raise RuntimeError(f"cockpit: tub section point count changed at X {x:.1f}")
        feats = f
        ring2 = mirror_half_ring(half)
        rings.append(np.stack([np.full(len(ring2), x), ring2[:, 0], ring2[:, 1]], axis=1))
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["prow"], src=NAME + ":tub")
    if lod == 0:  # exact loft stations: validators that slice X-planes should slice here (no diagonal kinks)
        ctx.anchors.setdefault("stations_fia", {})["cockpit:tub"] = [round(float(x), 3) for x in xs]
    m = res.mesh
    k, _ = half_seg_index(np.maximum(res.fj, 0), feats["n"])
    side = res.fj >= 0
    # D5-REVISED livery template v3: the nose's Острие line carries on along the tub's chine (the same feature vertex as
    # the nose's last section): below it the lower band, above it (outer wall, rim top) the upper canvas
    chine_mid = (feats["chine"][0] + feats["chine"][1]) // 2
    m.set(side & (k < chine_mid), region=reg.REGION["prow"])
    m.set(side & (k >= chine_mid), region=reg.REGION["crown"])
    m.set(side & (k < feats["bottom_corner"][0]), region=reg.REGION["carbon"])
    m.set(side & (k >= feats["rim_inner"][1]), region=reg.REGION["carbon"])  # inner wall + liner floor
    if lod == 0 and T.bead_form:
        # W2 gate fix r1: the rim's inner edge round (R6) lies under the coaming trim's inner face; any sliver of it the
        # trim leaves in view reads as the dark liner edge, not as a red line along the opening
        m.set(side & (k >= feats["rim_inner"][0]) & (k < feats["rim_inner"][1]), region=reg.REGION["carbon"])
    if T.nose.matte_extent == "survival_cell_canvas":
        # W3 polish (realism major 'deck facets'): the nose's anti-glare satin carries on over the tub's upper canvas
        # (chine -> the rim's inner edge, X 980 -> XC), so no finish line crosses the deck at the nose | tub station
        m.set(side & (k >= chine_mid) & (k < feats["rim_inner"][0]), flag=reg.FLAG["satin"])
    out.append(("body", m))

    if lod == 0 and T.bead_form:
        # ---------------- W2 gate fix r1 (realism r1, major 'cockpit_bead'): the coaming as a seated rubber trim (see
        # coaming_trim) instead of the R15 tube, which sank under the tub's rim near the front corners and split in two
        out.append(("cockpit_bead", coaming_trim(T, m, xs)))
    elif lod < 2:
        # ---------------- coaming bead: an R15 tube round the front and sides of the opening (a U, mirrored). W0-C: the
        # tube sits OUTSIDE the edge (inner tangent on it) - centred on the edge it narrowed the opening by 15 mm per
        # side under the rim (RV-COCKPIT-ENTRY keep-out). It ends inside the side pads (headrest node) instead of
        # closing across the rear: behind the head it would either intrude on the template or rise over Z 680 aft of XC.
        half = opening_half_path(T, 24 if lod == 0 else 8)
        path = resample_path(half, r["bead_path"] // 2, closed=False, smooth=False)
        ang = np.linspace(0, 2 * math.pi, r["bead_seg"], endpoint=False)
        sec = np.stack([T.bead_r * np.cos(ang), T.bead_r * np.sin(ang)], axis=1)
        bead = sweep_mirrored(path, sec, up=(0, 0, 1), t0=(0.0, 1.0, 0.0), apex=r["bead_seg"] // 2,
                              region=reg.REGION["prow"], src=NAME + ":bead")
        out.append(("cockpit_bead", bead))

    # ---------------- headrest: rear pad + side pads (trim material, prow region)
    out.append(("headrest", headrest(sp, T, lod)))

    # ---------------- position-1 camera: 40 x 30 pod behind the halo fixing, facing the driver. W0-D (review POV
    # artefact: a black cube at the pillar foot): R8 section corners, R4 front/back edges, prow tone
    if lod < 2:
        p1 = sp.d["cameras"]["pos1"]
        (cx, cy, cz), (sx, sy, sz) = p1["at"], p1["size"]
        sec = np.array([(cy - sy / 2, cz - sz / 2), (cy + sy / 2, cz - sz / 2), (cy + sy / 2, cz + sz / 2),
                        (cy - sy / 2, cz + sz / 2)])
        ch = p1.get("chamfer")
        if lod == 0 and ch:
            # W1 gate fix (realism r1: still a black box at the pillar foot in the driver's view): the pod's section is
            # a chamfered trapezoid (the 20 deg fold palette: the top narrows by h tan 20 each side) with R4 folds,
            # its front and rear ends raked `end_rake_deg`, prow tone
            t20 = math.tan(math.radians(float(ch["deg"])))
            inset = sz * t20
            sec = np.array([(cy - sy / 2, cz - sz / 2), (cy + sy / 2, cz - sz / 2), (cy + sy / 2 - inset, cz + sz / 2),
                            (cy - sy / 2 + inset, cz + sz / 2)])
            if p1.get("seat_Z") is not None:
                # W3 polish (realism r3 minor 'pos-1 pod floats on a stalk'): the pod's bottom stood 6.5 mm over the
                # deck with only the halo plinth's narrow top under it (a shadow gap round a stalk); vertical walls now
                # carry the section down to seat_Z, under the spine, so the pod sits on the deck (its raked ends flare
                # a little towards the bottom, like a fillet)
                zs_ = float(p1["seat_Z"])
                sec = np.array([(cy - sy / 2, zs_), (cy + sy / 2, zs_), (cy + sy / 2, cz - sz / 2),
                                (cy + sy / 2 - inset, cz + sz / 2), (cy - sy / 2 + inset, cz + sz / 2),
                                (cy - sy / 2, cz - sz / 2)])
            rake = math.tan(math.radians(float(ch["end_rake_deg"])))

            def pod_at(c, _sec=sec):
                return _sec

            def to3d(a, b, c, _cx=cx, _cz=cz):
                # c runs along X; the ends lean back by `rake` with height (the top is shorter than the base)
                return np.stack([_cx + c - np.sign(c) * (b - (_cz - sz / 2)) * rake, a, b], axis=1)

            pod = rounded_slab(pod_at, (-sx / 2, sx / 2, 2), to3d, 4.0, float(ch["fold_r"]), 2,
                               region=reg.REGION["prow"], src="camera:pos1")
        elif lod == 0:
            pod = rounded_slab(lambda c: sec, (cx - sx / 2, cx + sx / 2, 2),
                               lambda a, b, c: np.stack([c, a, b], axis=1), 4.0, 8.0, 2,
                               region=reg.REGION["prow"], src="camera:pos1")
        else:
            z_lo = float(p1["seat_Z"]) if p1.get("seat_Z") is not None else cz - sz / 2
            pod = box(cx - sx / 2, cx + sx / 2, cy - sy / 2, cy + sy / 2, z_lo, cz + sz / 2,
                      region=reg.REGION["prow"], src="camera:pos1")
        # wave 5 (E35): the LOD0 pod sits on the halo plinth boot's tail, so it goes with the boot into `halo_pillar`
        # (the game's 'hidden' halo column then leaves bare nose skin); LOD1 merges halo_pillar into its body anyway.
        # build_car.py finds anchors.cams.pos1 on LOD0 body + halo_pillar.
        out.append(("halo_pillar" if lod == 0 else "body", pod))
    ctx.cache["tub"] = T
    return out


def headrest(sp, T, lod):
    """Rear pad + side pads. LOD0 (design cockpit.form.headrest): rounded slabs - the side pads' side profile has a
    rounded, raked front and rear, every edge across the 100 mm thickness is R `edge_r` (spec: inner top edge R8); the
    rear pad is rounded in front view and across its thickness. LOD1 / LOD2: the W0 boxes."""
    hr = sp.d["cockpit"]["headrest"]
    rp, spd = hr["rear_pad"], hr["side_pads"]
    floor_z = float(T.rim_z(T.x1)) - T.depth
    inner = sp.d["cockpit"]["opening_inner_edge"]["pad_inner_half_Y"]
    side_bottom = float(T.rim_z(spd["X"][0])) - T.depth
    hf = (T.form.get("headrest") or {}) if lod == 0 else {}
    if not hf:
        rear = box(rp["X"][0], rp["X"][1], -rp["width"] / 2, rp["width"] / 2, floor_z, rp["top_Z"],
                   region=reg.REGION["prow"], src=NAME + ":headrest")
        pad = box(spd["X"][0], spd["X"][1], inner, inner + spd["thickness"], side_bottom, spd["top_Z"],
                  region=reg.REGION["prow"], src=NAME + ":headrest")
        return MeshData.merge([rear, pad.with_mirror()])
    s = hf["side"]
    x0, x1 = float(spd["X"][0]), float(spd["X"][1]) - float(s["rear_gap"])
    ztop = float(spd["top_Z"])
    fx, fz = float(s["front_top_X"]), float(s["front_Z"])
    side_prof = np.array([(x0, side_bottom), (x1, side_bottom), (x1, ztop), (fx, ztop), (x0, fz)])
    radii_side = s["corner_r"]

    def side_at(c):
        return side_prof

    pad = rounded_slab(side_at, (float(inner), float(inner) + float(spd["thickness"]), int(s["edge_segs"])),
                       lambda a, b, c: np.stack([a, c, b], axis=1), float(s["edge_r"]), float(radii_side),
                       int(s["corner_segs"]), region=reg.REGION["prow"], src=NAME + ":headrest")
    rr = hf["rear"]
    hw = float(rp["width"]) / 2
    rear_prof = np.array([(-hw, floor_z), (hw, floor_z), (hw, float(rp["top_Z"])), (-hw, float(rp["top_Z"]))])
    rear = rounded_slab(lambda c: rear_prof, (float(rp["X"][0]), float(rp["X"][1]), int(rr["edge_segs"])),
                        lambda a, b, c: np.stack([c, a, b], axis=1), float(rr["edge_r"]), float(rr["corner_r"]),
                        int(rr["corner_segs"]), region=reg.REGION["prow"], src=NAME + ":headrest")
    return MeshData.merge([rear, pad.with_mirror()])


def opening_half_path(T, n_corner):
    """Bead centreline (FIA X, Y, Z) from the front centre round the right-hand side to the end inside the side pad:
    the opening edge offset outward in plan by the bead radius, top of the tube at the rim height of the edge point."""
    x0, fh, sh, R = T.x0, T.front_half, T.side_half, T.corner_r
    r = T.bead_r
    cx = x0 + R
    pts = [(x0 - r, y, x0) for y in np.linspace(0.0, fh, 4)[:-1]]
    for a in np.linspace(math.pi, math.pi / 2, n_corner):
        pts.append((cx + (R + r) * math.cos(a), fh + (R + r) * math.sin(a), cx + R * math.cos(a)))
    x_end = T.bead_end_x
    side_x = sorted(set(np.linspace(cx, x_end, 6)[1:].tolist()) | {float(x) for x in T.rim_x if cx < x < x_end})
    pts += [(x, sh + r, x) for x in side_x]
    return np.array([(x, y, float(T.rim_inner(xe)) - r) for x, y, xe in pts])


def opening_loop(T, n_corner):
    """Closed opening outline at rim height (FIA X, Y, Z): front centre -> right side -> rear -> left side."""
    x0, fh, sh, R, x1 = T.x0, T.front_half, T.side_half, T.corner_r, T.x1
    cx = x0 + R
    right = [(x0, y) for y in np.linspace(0.0, fh, 4)[:-1]]
    right += [(cx + R * math.cos(a), fh + R * math.sin(a)) for a in np.linspace(math.pi, math.pi / 2, n_corner)]
    # side run: every rim_Z breakpoint is a loop point, so the bead follows the rim's kinks exactly
    side_x = sorted(set(np.linspace(cx, x1, 8)[1:].tolist()) | {float(x) for x in T.rim_x if cx < x < x1})
    right += [(x, sh) for x in side_x]
    rear = [(x1, y) for y in np.linspace(sh, -sh, 9)[1:-1]]
    left = [(x, -y) for (x, y) in reversed(right[1:])]
    # the bead IS the rim edge: its top sits at the rim height (centre r below), the rear run stays ahead of XC
    return np.array([(min(x, x1 - T.bead_r), y, float(T.rim_inner(min(x, x1))) - T.bead_r) for x, y in right + rear + left])


# ==================================================================== W2 gate fix r1: the coaming trim
class SurfaceZ:
    """Z of the chassis top at plan points round the opening, from the BUILT tub mesh (its upward-facing triangles,
    barycentric; between loft stations the mesh is not the analytic section: at the R150 corner the rim edge moves 36 mm
    in Y between two stations) and, ahead of the opening (X < front_X, the flat nose deck), from the nose's crowned
    section."""

    def __init__(self, T, tub_mesh):
        self.T = T
        tri, _ = tub_mesh.triangles()
        P = tub_mesh.v[tri]
        n = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
        up = n[:, 2] > 0.2 * np.linalg.norm(n, axis=1)
        self.A, self.B, self.C = P[up, 0], P[up, 1], P[up, 2]
        lo, hi = P[up].min(axis=1), P[up].max(axis=1)
        self.lo, self.hi = lo[:, :2], hi[:, :2]
        self.cache = {}

    def _nose(self, x, y):
        key = round(float(x), 1)
        pr = self.cache.get(key)
        if pr is None:
            half, f = self.T.nose.half_section(key, 3, 1, crowned=True)
            top = np.asarray(half[f["shoulder"][0]:], dtype=np.float64)
            pr = top[np.argsort(top[:, 0], kind="stable")]
            self.cache[key] = pr
        return float(np.interp(abs(float(y)), pr[:, 0], pr[:, 1]))

    def __call__(self, x, y):
        if x < self.T.x0:
            return self._nose(x, y)
        q = np.array([x, y], dtype=np.float64)
        m = np.nonzero((self.lo[:, 0] <= q[0] + 1e-6) & (self.hi[:, 0] >= q[0] - 1e-6) & (self.lo[:, 1] <= q[1] + 1e-6)
                       & (self.hi[:, 1] >= q[1] - 1e-6))[0]
        best = None
        for k in m:
            a, b, c = self.A[k], self.B[k], self.C[k]
            v0, v1, v2 = b[:2] - a[:2], c[:2] - a[:2], q - a[:2]
            den = v0[0] * v1[1] - v1[0] * v0[1]
            if abs(den) < 1e-12:
                continue
            u = (v2[0] * v1[1] - v1[0] * v2[1]) / den
            w = (v0[0] * v2[1] - v2[0] * v0[1]) / den
            if u < -1e-7 or w < -1e-7 or u + w > 1.0 + 1e-7:
                continue
            z = float(a[2] + u * (b[2] - a[2]) + w * (c[2] - a[2]))
            best = z if best is None else max(best, z)
        return best if best is not None else self._nose(min(x, self.T.x0 - 1e-3), y)


def trim_path(T, xs, n_half):
    """The coaming trim's inner line on the RIGHT half (FIA X, Y), front centre -> the end inside the side pad, n_half
    points evenly spaced in arc length, and the outward plan normals. The opening edge is the tub MESH's rim edge: the
    front straight at X front_X, then the rim's inner corner vertex at each loft station (min(w_in, side_half)) - a
    polyline (the R150 corner has ~7 stations). The line is that polyline smoothed (Gaussian, sigma smooth_sigma_mm
    along the arc) and pushed outward (plus inner_gap_mm) wherever it would fall inside it, so it is tangent-continuous
    and never enters the opening."""
    bf = T.bead_form
    x0, fh, sh, x_end = T.x0, T.front_half, T.side_half, T.bead_end_x
    edge = [(x0, y) for y in np.linspace(0.0, fh, 12)]
    for x in xs:
        if x0 < x <= x_end + 60.0:
            edge.append((float(x), min(T.w_in(float(x)), sh)))
    E = np.array(edge)
    keep = np.concatenate([[True], np.linalg.norm(np.diff(E, axis=0), axis=1) > 1e-6])
    E = E[keep]
    L = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(E, axis=0), axis=1))])
    s = np.linspace(0.0, L[-1], int(math.ceil(L[-1])) + 1)
    D = np.column_stack([np.interp(s, L, E[:, 0]), np.interp(s, L, E[:, 1])])
    sig = float(bf["smooth_sigma_mm"])
    k = np.arange(-int(3 * sig), int(3 * sig) + 1)
    w = np.exp(-0.5 * (k / sig) ** 2)
    w /= w.sum()
    # mirror about the centreline (Y -> -Y) at the start and hold the end, so the smoothing keeps both boundary tangents
    pad = len(k) // 2
    Dm = np.vstack([D[pad:0:-1] * np.array([1.0, -1.0]), D, np.repeat(D[-1:], pad, axis=0)])
    Sx = np.convolve(Dm[:, 0], w, mode="same")[pad:pad + len(D)]
    Sy = np.convolve(Dm[:, 1], w, mode="same")[pad:pad + len(D)]
    S = np.column_stack([Sx, Sy])
    S[0, 1] = 0.0

    def normals(P):
        t = np.gradient(P, axis=0)
        t /= np.maximum(np.linalg.norm(t, axis=1), 1e-12)[:, None]
        return np.column_stack([-t[:, 1], t[:, 0]])  # rotate the tangent +90 deg: -X at the front, +Y on the side run

    # the analytic opening edge too (front straight, the R corner capped at side_half, the side): between two corner
    # stations the mesh chord lies up to ~1.3 mm inside the arc - the line keeps outside both, so it never enters the
    # opening by either measure (the arc-to-chord sliver of the rim round it leaves in view is carbon, like the liner)
    cx, R = x0 + T.corner_r, T.corner_r
    arc = [(x0, y) for y in np.linspace(0.0, fh, 12)]
    arc += [(cx - R * math.cos(a_), min(fh + R * math.sin(a_), sh)) for a_ in np.linspace(0.0, math.pi / 2, 181)[1:]]
    arc += [(x, sh) for x in np.linspace(cx, x_end, 40)[1:]]
    A_ = np.array(arc)
    La = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(A_, axis=0), axis=1))])
    sa = np.linspace(0.0, La[-1], int(math.ceil(La[-1])) + 1)
    D2 = np.column_stack([np.interp(sa, La, A_[:, 0]), np.interp(sa, La, A_[:, 1])])
    gap = float(bf["inner_gap_mm"])
    for _ in range(3):  # push out where the smoothed line cuts inside either edge
        N = normals(S)
        for Dk in (D, D2):
            for i in range(len(S)):
                d = Dk - S[i]
                j = int(np.argmin(np.einsum("ij,ij->i", d, d)))
                inside = float(np.dot(Dk[j] - S[i], N[i]))  # > 0: the edge lies outboard of the line
                if inside > -gap:
                    S[i] += N[i] * (inside + gap)
    S = S[S[:, 0] <= x_end + 1e-6]
    Ls = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(S, axis=0), axis=1))])
    gain = float(bf.get("curv_gain_mm", 0.0))
    if gain > 0.0:
        # W3 polish (realism r3 major 'coaming polyline': vertex kinks round the front corner): the same ring count,
        # spaced by arc length weighted with 1 + gain |curvature| - the R150 corner (curvature 1/150) gets ~2.5x the
        # straight runs' density, so the turn per ring segment there drops from ~9 deg to ~4 deg
        th = np.unwrap(np.arctan2(np.gradient(S[:, 1]), np.gradient(S[:, 0])))
        ds = np.maximum(np.gradient(Ls), 1e-9)
        kap = np.abs(np.gradient(th) / ds)
        sg = float(bf.get("curv_sigma_mm", 10.0))
        kk = np.arange(-int(3 * sg), int(3 * sg) + 1)
        wk = np.exp(-0.5 * (kk / sg) ** 2)
        wk /= wk.sum()
        kap = np.convolve(np.pad(kap, len(kk) // 2, mode="edge"), wk, mode="valid")
        dens = 1.0 + gain * kap
        C = np.concatenate([[0.0], np.cumsum(0.5 * (dens[1:] + dens[:-1]) * np.diff(Ls))])
        t = np.interp(np.linspace(0.0, C[-1], n_half), C, Ls)
    else:
        t = np.linspace(0.0, Ls[-1], n_half)
    P = np.column_stack([np.interp(t, Ls, S[:, 0]), np.interp(t, Ls, S[:, 1])])
    P[0, 1] = 0.0
    N = normals(P)
    N[0] = (-1.0, 0.0)
    return P, N


def feather_lift(zs, P, N, z_surf_out, W, bury, bf):
    """W3 polish (realism r3 major 'coaming step'): the trim's outer feather stands -bury mm proud of the surface AT each
    ring, but between two rings it is a straight chord over the tub's faceted, curved top - at the front corner the
    surface rose 0.3-0.5 mm through it (build/w2 probe: 0.11 mm proud at ring 19) and the visible red | trim edge
    became the intersection, a notch. Per ring segment the chord is checked at feather_check_steps points against the
    surface (SurfaceZ) and both end rings are lifted by what the segment needs to stay feather_min_proud_mm proud.
    Returns the lift per ring (mm, >= 0; the fall points take it through their smoothstep weight)."""
    need_min = float(bf.get("feather_min_proud_mm", 0.0))
    steps = int(bf.get("feather_check_steps", 0))
    n = len(P)
    lift = np.zeros(n)
    if need_min <= 0.0 or steps <= 0:
        return lift
    E = np.column_stack([P[:, 0] + W * N[:, 0], P[:, 1] + W * N[:, 1], np.asarray(z_surf_out) - bury])
    for i in range(n - 1):
        worst = 0.0
        for t in np.linspace(0.0, 1.0, steps + 2):
            q = E[i] + (E[i + 1] - E[i]) * t
            worst = max(worst, zs(q[0], q[1]) + need_min - q[2])
        lift[i] = max(lift[i], worst)
        lift[i + 1] = max(lift[i + 1], worst)
    return lift


def coaming_trim(T, tub_mesh, xs):
    """W2 gate fix r1 (realism r1, major): the R15 tube round the opening sat with its top at rim height 15 mm outboard
    of the edge, so where the rim top falls or ramps outward (the front corners: 15-26 deg) the tub surface came up
    through it - the bead split into two strands with a red gap and a notched, wobbling outline, and a navy / red sliver
    of the rim's inner edge showed between it and the opening. Now a seated rubber trim swept along the opening's inner
    line (trim_path) with a section built on the BUILT chassis surface at every path point (SurfaceZ): an inner face on
    the line running down past the rim's R6 inner-edge round, a level crest crest_mm over the highest surface point
    under its first crest_width_mm + 4, an R inner_top_r inner top edge, then a smooth fall that feathers the outer edge
    bury_mm into the surface width_mm from the line, and a bottom bury_bottom_mm under the surface.
    Mid Chassis Z-sections (C3.7.3 b: <= 2 regions per Z-plane) cut the trim wherever its crest is above the plane and
    the tub only where the tub is; so the crest never falls along the path from the front (a running maximum: no
    island round a local high point) and never rises over the tub's own top where the trim ends inside the side pad
    (minus 0.2 mm), where the tub's rim rises on to XC: every trim piece a plane cuts runs on into the tub's piece. It
    stays under z_max (REG.COCKPIT.RIM_Z: 645 up to XC-350)."""
    bf = T.bead_form
    zs_one = SurfaceZ(T, tub_mesh)
    if bf.get("surface_both_halves"):
        # W3 polish: the trim is built on the right half and mirrored, but the tub's quads are fan-split on the SAME
        # corner index on both halves, so the left half's triangles are not the mirror of the right's: on the warped
        # quads of the R150 corner the two surfaces differ by up to ~1 mm (build/w3-polish probe: the left feather sat
        # 0.17 mm UNDER the tub at X 1080 - the notch seen in the left-side close-ups). Every surface sample takes
        # the higher of the point and its mirror image, so the mirrored trim clears both halves
        def zs(x, y):
            return max(zs_one(x, y), zs_one(x, -y))
    else:
        zs = zs_one
    n_half = int(bf["path_points_half"])
    P, N = trim_path(T, xs, n_half)
    W = float(bf["width_mm"])
    H = float(bf["crest_mm"])
    ri = float(bf["inner_top_r"])
    bury, bury_b = float(bf["bury_mm"]), float(bf["bury_bottom_mm"])
    a0 = 0.0  # the path already stands inner_gap_mm outboard of the edge
    a_c = float(bf["crest_width_mm"])
    z_cap = float(bf["z_max"])
    # section stations across the band (a = outward distance from the path, mm): the inner top round, the crest, the
    # fall; the bottom returns under the surface
    arc = [a0 + ri * (1.0 - math.cos(th)) for th in np.linspace(0.0, 0.5 * math.pi, int(bf["inner_round_segs"]) + 1)]
    fall = [a_c + (W - a_c) * u for u in np.linspace(0.0, 1.0, int(bf["fall_steps"]) + 1)]
    a_top = sorted(set([round(v, 6) for v in arc + [a_c] + fall]))
    a_bot = [0.5 * (a_c + W), a_c]
    surf = []
    for (x, y), (nx, ny) in zip(P, N):
        f = [zs(x + a * nx, y + a * ny) for a in a_top + a_bot + [a0]]
        hi = max(zs(x + a * nx, y + a * ny) for a in np.linspace(a0, a_c + 4.0, 9))
        surf.append((f, hi))
    z_hi = np.array([h for _f, h in surf])
    crest = np.maximum.accumulate(np.minimum(z_hi + H, z_cap))
    crest = np.minimum(crest, z_hi[-1] - 0.2)  # the end: at the tub's own top, never an island past it
    lift = feather_lift(zs, P, N, [f[len(a_top) - 1] for f, _hi in surf], W, bury, bf)
    rings = []
    for (x, y), (nx, ny), (f, _hi), z_c, dz in zip(P, N, surf, crest, lift):
        zt, zb, z0 = f[:len(a_top)], f[len(a_top):len(a_top) + len(a_bot)], f[-1]
        ring = [(a0, z0 - bury_b)]  # the inner face's bottom, under the inner-edge round
        for i, a in enumerate(a_top):
            if a <= a0 + ri + 1e-6:  # the inner top round: from the face (a0, z_c - ri) to the crest (a0 + ri, z_c)
                th = math.acos(max(-1.0, min(1.0, 1.0 - (a - a0) / ri))) if ri > 0 else 0.5 * math.pi
                ring.append((a, z_c - ri + ri * math.sin(th)))
            elif a <= a_c + 1e-6:
                ring.append((a, z_c))
            else:
                u = (a - a_c) / (W - a_c)
                sm = u * u * (3.0 - 2.0 * u)
                ring.append((a, z_c + (zt[i] - bury + dz - z_c) * sm))
        for a, z in zip(a_bot, zb):
            ring.append((a, z - bury_b))
        rings.append(np.array([(x + a * nx, y + a * ny, z) for a, z in ring]))
    right = np.array(rings)
    left = right[::-1] * np.array([1.0, -1.0, 1.0])
    allr = np.concatenate([left[:-1], right])  # the centre ring (Y 0) once
    n_top = len(a_top)
    res = loft(allr, cap0="ear", cap1="ear", sharp_j=(0, n_top, n_top + 1), region=reg.REGION["prow"],
               src=NAME + ":bead")
    return res.mesh
