"""Rear body: ONE station loft X 1290 -> 3350 (sidepods + engine cover + spine), louvres, cooling exit. The loft
starts at sidepods.inlet.form.body_start_X (LOD0 / LOD1; X 1150 at LOD2): behind the inlet's radiator face, with the inlet
cowl as the sidepod's nose ahead of it (W1 gate fix, realism r1).

Each station is one closed contour (spec 5.2), mirrored from a half chain with fixed feature indices:
  0 bottom centre (buried in the floor) - 1 floor foot - 2 undercut crease (R78) - 3 shoulder crease (R78)
  - 4 split crease (R150, W0-D) - 5 inner end of the ramp (R55 / R75) - 6 spine edge - 7 top centre.
The undercut is an inclined face; the flank leans in (sidepods.flank_lean_in_deg); the crown ramp rises inboard
at 8 + 12 deg to the split crease (a convex 12 deg fold on the prow | crown line, split_crease) and the prow facet
continues at 8 deg to the inner corner, where it meets the engine-cover side falling at 50 deg from the spine crest (or,
beside the cockpit, the tub). Where the prow is inactive (aft of the arrowhead) the whole ramp is 8 deg. Alongside the
cockpit (X < 1835) the contour's inboard part dives inside the tub wall and under the liner floor (buried), so the loft
never covers the opening. Plan half-width at the undercut crease = sidepods.body_plan_W, a PCHIP coke-bottle (W0-D;
RV-EC's 575 -> 350 step at X 2900 would be an X-plane-parallel face ahead of XR-55, C3.8.2 h). Livery (template v3,
D5-REVISED): carbon below the undercut crease, the lower band (prow) up to the shoulder crease's middle ring vertex, the
upper canvas (crown) above it, and the split crease's radius band on the arrowhead stations as its own region
(accent_line): every boundary is a feature index or one station ring, so region boundaries are edge loops by
construction.

W1 (G2):
- XC blend (sidepods.xc_blend): the engine-cover contour just aft of XC first CONTINUES the cockpit-zone contour
  outboard of the tub wall (same shoulder, same solved split-crease fold, the 8 deg prow facet carried inboard until it
  meets the 50 deg engine-cover side) and blends into the plain engine-cover contour with a smoothstep over ~100 mm.
  W0-D switched the two in one 6 mm strip (X 1832 -> 1838), a sheared step ~30 mm tall in the ramp beside the headrest.
- Crown (sidepods.crown, spec 1.2): on LOD0 every visible face of the half-section is a circular arc bulging outward
  by its crown fraction of the chord (p26/crown.py keeps rounded_chain's points, feature indices and fillet radii; the
  fillets stay tangent to the arcs). An inactive split crease sits ON the ramp's single arc, so the ramp has no kink.
- LOD0 face subdivision (sidepods.lod0_edge_div) keeps visible ring edges under ~80 mm (AO, spec 5.2 E4).
- Louvres are conforming stadium slots (a ladder-capped slab following the surface), no longer flat boxes that dipped
  in and out of the curved ramp; the cooling-exit panel is a conforming grid slab.
"""
import math

import numpy as np

from .. import registry as reg
from ..crown import crowned_chain
from ..loft import loft
from ..mesh import MeshData, grid_slab
from ..section import Pchip, linear, mirror_half_ring, rounded_chain
from ._util import half_seg_index, one_sided_station_normals, stations
from .inlet_cowl import body_start_x

NAME = "rear_body"
T8 = math.tan(math.radians(8.0))
T50 = math.tan(math.radians(50.0))
COCKPIT_ZONE_END = (1832.0, 1838.0)  # the contour switches from "buried under the liner" to "engine cover" here
DIV_LOD0_DEFAULT = [1, 2, 2, 2, 2, 2, 1]


class RearBody:
    def __init__(self, sp, tub):
        d = sp.d
        sd = d["sidepods"]
        pw = sd["body_plan_W"]
        self.W = (Pchip if pw.get("interp") == "pchip" else linear)(pw["X"], pw["Y"])
        uc = sd["undercut"]["stations"]
        ui = Pchip if sd["undercut"].get("interp") == "pchip" else linear
        self.Zu = ui(uc["X"], [p[1] for p in uc["top"]])
        self.F = ui(uc["X"], [p[0] for p in uc["floor"]])
        self.floor_z0 = float(uc["floor"][0][1])
        # W0-D (C3.12, Upper to Floor d: no Engine Cover visible from below): aft of the diffuser start the bottom rises
        # with the diffuser roof and stays buried in its 12 mm plate (it sat at Z 52 inside the diffuser tunnel)
        from .diffuser import ROOF_T, roof_fn
        self._roof, self._roof_x0 = roof_fn(d["diffuser"]), float(d["diffuser"]["X"][0])
        self._roof_t = ROOF_T
        sc = sd["shoulder_crease_Z"]
        self.Zsh = (Pchip if sc.get("interp") == "pchip" else linear)(sc["X"], sc["Z"])
        fl = sd["flank_lean_in_deg"]
        lean_deg = linear(fl["X"], fl["deg"]) if isinstance(fl, dict) else (lambda x, v=float(fl): v)
        self.lean = lambda x: math.tan(math.radians(float(lean_deg(x))))
        sp_ = d["engine_cover"]["spine"]
        self.spine_x0 = float(sp_["X"][0])
        hoop = d["engine_cover"]["airbox"]["hoop"]
        # under the roll hoop (X 1838 -> 2150) the engine cover rises to meet the spine; the hoop shell covers it
        tw = sp_["top_half_w"]
        fr = sp_.get("front")
        if fr:
            # W1 integration (engine_cover.spine.front): the top just aft of XC starts as wide as the tub's rim top
            # and narrows to the spine, so the engine-cover shoulders continue the tub's rear corners
            self.Zs = Pchip(list(fr["Z_X"]) + sp_["X"], list(fr["Z"]) + sp_["Z"])
            self.hw = linear(list(fr["X"]) + tw["X"], list(fr["half_w"]) + tw["Y"])
            ql = fr.get("Q_law")
            if ql:
                # W2 (P-polish, surface fairness X 1800-2150): outboard of the crest the engine-cover side is the 50 deg
                # line z = Q - tan50 y with Q = Zs + tan50 hw, so Q alone places the visible side (and the ramp's inner
                # corner, the hoop fillet's height). Zs and hw came from two tables (PCHIP and linear) and Q had a
                # flat valley that turned up sharply at X 1970 (0 -> 1.55 mm/mm): the ramp's inner corner jumped
                # outboard ~65 mm over 40 mm. Up to Q_law.X[-1] the crest height is now Q(x) - tan50 hw(x), Q a PCHIP
                qf = Pchip(ql["X"], ql["Q"])
                hwf, x_q1 = self.hw, float(ql["X"][-1])
                kx = list(fr["Z_X"]) + sp_["X"]
                kz = [float(qf(x)) - T50 * float(hwf(x)) if x <= x_q1 + 1e-9 else z
                      for x, z in zip(kx, list(fr["Z"]) + sp_["Z"])]
                zs_tail = Pchip(kx, kz)
                self.Zs = lambda x, _q=qf, _h=hwf, _t=zs_tail, _x1=x_q1: (
                    float(_q(x)) - T50 * float(_h(x)) if x <= _x1 else float(_t(x)))
        else:
            self.Zs = Pchip([COCKPIT_ZONE_END[1], 2000.0] + sp_["X"], [700.0, 900.0] + sp_["Z"])
            self.hw = linear([COCKPIT_ZONE_END[1]] + tw["X"], [110.0] + tw["Y"])
        self.tub = tub
        self.split = d["sidepods"]["split_crease"]
        self.hoop_front = float(hoop["front_face_X_min"])
        rr = sd["section_radii"]  # W0-C: crease radii are design data (C3.8.2 d/e: convex >= 75, concave >= 50)
        self.r_foot, self.r_undercut, self.r_shoulder = float(rr["floor_foot"]), float(rr["undercut"]), float(rr["shoulder"])
        self.r_ramp_inner, self.r_crest = float(rr["ramp_inner"]), float(rr["spine_crest"])
        self.r_cockpit_ramp, self.r_cockpit_valley = float(rr["cockpit_zone_ramp_inner"]), float(rr["cockpit_zone_valley"])
        sc = self.split
        self.r_split = float(sc.get("r", 78.0))
        self.split_fold = math.radians(float(sc.get("fold_deg", 12.0)))
        et = sd.get("ec_ramp_top_Z")
        self.ec_top = ((Pchip if et.get("interp") == "pchip" else linear)(et["X"], et["Z"])) if et else None
        self.ec_top_x1 = float(et["X"][-1]) if et else -math.inf
        # W0-D: alongside the cockpit the fold is SOLVED per station so the ramp top follows ramp_top_Z (see _corners)
        rt = sc.get("cockpit_ramp_top_Z")
        self.ramp_top = linear(rt["X"], rt["Z"]) if rt else None
        self.fold_range = [math.radians(float(v)) for v in (rt or {}).get("fold_deg_range", [6.0, 18.0])]
        self.split_min = float(sc.get("min_facet", 55.0))
        self.split_continuous = bool(sc.get("inactive_on_plan_line", False))
        self.split_margin = float(sc.get("edge_margin", 30.0))
        # W1: XC blend, crown, LOD0 face subdivision (all optional design data; absent = W0-D behaviour)
        xb = sd.get("xc_blend")
        self.xb = (float(xb["X"][0]), float(xb["X"][1])) if xb else None
        cr = sd.get("crown") or {}
        self.crown = {k: float(cr.get(k, 0.0)) for k in ("undercut", "flank", "crown_ramp", "crown_ramp_at_crease",
                                                           "prow_facet", "ec_side", "top")}
        self.crown_turn_share = float(cr.get("max_turn_share", 0.5)) if cr else None
        self.div0 = list(sd.get("lod0_edge_div", DIV_LOD0_DEFAULT))
        # W2 (P-polish): LOD0 top resampling (sidepods.lod0_top_resample) and the roll hoop's rear taper carried by
        # this loft (engine_cover.airbox.hoop.rear_taper.lod0_merge), see _resample_top / _merge_top
        self.top_rs = sd.get("lod0_top_resample")
        tpr = hoop.get("rear_taper", {})
        mg = tpr.get("lod0_merge")
        self.merge = None
        if mg and self.top_rs:
            from .engine_cover_airbox import _hoop_outline
            se = hoop["section"]
            zc = float(se.get("centre_Z", 822.0))
            self.merge = {"x0": float(mg["X_start"]), "x1": float(tpr["X_end"]),
                          "x_mid": float(hoop["crown_flat_X"][1]), "r": float(mg["fillet_r"]),
                          "min_deflection": math.radians(float(mg.get("min_deflection_deg", 2.0))),
                          "centre": np.array([0.0, zc]),
                          "H": _hoop_outline(se["rings"]["mid"], zc, se, samples=2880),
                          "wall_y": float(se["rings"]["mid"]["half_w"])}
        rs = sd.get("ramp_slope_deg")
        rs_deg = ((Pchip if rs.get("interp") == "pchip" else linear)(rs["X"], rs["deg"])) if rs else (lambda x: 8.0)
        self.ramp_t = lambda x: math.tan(math.radians(float(rs_deg(x))))
        self._cont_ref = None
        self._ostrie = None
        if sc.get("plan_source") == "ostrie_line":
            cp = [tuple(p) for p in d["design_language"]["ostrie_line"]["control_points"]]                 if "design_language" in d else None
            if cp is None:
                raise ValueError("split_crease.plan_source 'ostrie_line' needs design_language.ostrie_line")
            i1 = [k for k, p in enumerate(cp) if abs(p[0] - sc["from"][0]) < 1e-6 and abs(p[1] - sc["from"][1]) < 1e-6]
            if not i1 or i1[0] + 1 >= len(cp) or i1[0] == 0:
                raise ValueError("split_crease.from must be an inner control point of the Острие line")
            k = i1[0]
            P0, P1, P2, P3 = (np.array(cp[j][:2], dtype=np.float64) for j in (k - 1, k, k + 1, min(k + 2, len(cp) - 1)))
            m1, m2 = 0.5 * (P2 - P0), 0.5 * (P3 - P1)
            t = np.linspace(0.0, 1.0, 201)
            h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
            h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
            C = h00[:, None] * P1 + h10[:, None] * m1 + h01[:, None] * P2 + h11[:, None] * m2
            if np.any(np.diff(C[:, 0]) <= 0):
                raise ValueError("the Острие line's plan projection is not monotone in X over the split crease")
            # straight continuations along the end tangents, so X 1150 (before the first control point) is defined
            e0, e1 = _unit2(m1), _unit2(m2)
            pre = C[0] - e0 * (C[0][0] - 900.0) / max(e0[0], 1e-9)
            post = C[-1] + e1 * (3400.0 - C[-1][0]) / max(e1[0], 1e-9)
            C = np.vstack([pre, C, post])
            self._ostrie = (C[:, 0], C[:, 1])

    def floor_z(self, x):
        if x <= self._roof_x0:
            return self.floor_z0
        return max(self.floor_z0, float(self._roof(x)) + 0.5 * self._roof_t)

    def split_y(self, x):
        """Plan Y of the prow | crown split crease at X: the straight plan line of split_crease from -> to, or (W1,
        split_crease.plan_source 'ostrie_line') the plan projection of the Острие line between those two control
        points (a uniform Catmull-Rom segment with the neighbouring control points as tangent guides; straight beyond)."""
        (x0, y0, _), (x1, y1, _) = self.split["from"], self.split["to"]
        if self._ostrie is None:
            return y0 + (x - x0) * (y1 - y0) / (x1 - x0)
        xs, ys = self._ostrie
        return float(np.interp(x, xs, ys))

    # ---------------------------------------------------------------- section corners
    def _base(self, x):
        W = float(self.W(x))
        Zu = float(self.Zu(x))
        F = min(float(self.F(x)), W - 25.0)
        Zsh = float(self.Zsh(x))
        Ysh = W - (Zsh - Zu) * self.lean(x)
        return W, Zu, F, Zsh, Ysh

    def _corners(self, x, arc, mode):
        """Corner polygon of the half-section at X. mode: 'cockpit' (X < XC, inboard part buried in the tub), 'ec' (the
        engine-cover contour) or 'cont' (just aft of XC: the cockpit-zone contour carried on outboard of the tub wall,
        see sidepods.xc_blend). Returns a dict with corners, radii, the split-crease activity and livery data."""
        W, Zu, F, Zsh, Ysh = self._base(x)
        cockpit = mode == "cockpit"
        if mode == "cont":
            ref = self._cont_reference(arc)
            ys = Ysh - ref["dys"]
            fold = ref["fold"]
            zsp = Zsh + (Ysh - ys) * math.tan(math.atan(T8) + fold)
            Zs, hw = float(self.Zs(x)), float(self.hw(x))
            Yi = (Zs + hw * T50 - zsp - ys * T8) / (T50 - T8)
            Yi = min(max(Yi, hw + 15.0), ys - 10.0)
            Zi = zsp + (ys - Yi) * T8
            corners = [(0.0, self.floor_z(x)), (F, self.floor_z(x)), (W, Zu), (Ysh, Zsh), (ys, zsp), (Yi, Zi), (hw, Zs),
                       (0.0, Zs)]
            radii = [0, self.r_foot, self.r_undercut, self.r_shoulder, self.r_split, self.r_ramp_inner, self.r_crest, 0]
            return {"corners": corners, "radii": radii, "active": True, "prow": False, "fold": fold, "ys": ys,
                    "Yi": Yi, "tr": T8, "cockpit": False}
        tr, steep = T8, False  # ramp slope (rising inboard); steep: the ec_ramp_top_Z zone (no split crease there)
        if not cockpit:
            Zs, hw = float(self.Zs(x)), float(self.hw(x))
            tr = self.ramp_t(x)  # W1: the ramp steepens toward the coke-bottle waist (sidepods.ramp_slope_deg)
            Yi = (Zs + hw * T50 - Zsh - Ysh * tr) / (T50 - tr)
            if self.ec_top is not None and x <= self.ec_top_x1:
                # just aft of XC the ramp steepens so its inner corner meets the 50 deg side no lower than
                # sidepods.ec_ramp_top_Z: at the switch from the cockpit-zone contour (ramp top at the tub, then buried)
                # to the engine-cover contour the ramp tops must line up ring vertex for ring vertex, or the loft
                # strip between the two stations leaves the cockpit-zone top as a Z-plane island (C3.8.2 b)
                zt = float(self.ec_top(x))
                if zt > Zsh + (Ysh - Yi) * tr:
                    Yi = hw + (Zs - zt) / T50
                    tr, steep = (zt - Zsh) / (Ysh - Yi), True
            Yi = min(max(Yi, hw + 15.0), Ysh - 20.0)
        else:
            w_tub = float(self.tub.w_out(min(x, self.tub.x1))) - 5.0
            Yi = min(w_tub, Ysh - 20.0)
        # the split crease on the ramp, clear of the tangent runs of the shoulder band and of the inner-corner band
        # (it must not shorten them: the Engine Cover radii are >= 75 convex / 50 concave, C3.8.2 d/e)
        zi0 = Zsh + (Ysh - Yi) * tr
        nxt = (Yi - 100.0, zi0 - 60.0) if cockpit else (float(self.hw(x)), float(self.Zs(x)))
        r_in = self.r_cockpit_ramp if cockpit else self.r_ramp_inner
        t_sh = _tangent((W, Zu), (Ysh, Zsh), (Yi, zi0), self.r_shoulder)
        t_in = _tangent((Ysh, Zsh), (Yi, zi0), nxt, r_in)
        # the crease clamps use the largest fold the station may get, so the solved fold always has its tangent runs
        fold = self.fold_range[1] if (cockpit and self.ramp_top is not None) else self.split_fold
        t_sp = self.r_split * math.tan(0.5 * fold)
        lo, hi = Yi + t_in + t_sp + 3.0, Ysh - t_sh - t_sp - 3.0
        room = hi >= lo
        y_line = self.split_y(x)
        room = room and not steep
        prow = room and (y_line - Yi) >= self.split_min  # the livery prow: the arrowhead, truncated by the tub
        if cockpit:
            # alongside the cockpit the fold carries on to XC as a min_facet strip beside the tub: ending it at the
            # arrowhead's tip dropped the ramp top ~57 mm in 40 mm, a local maximum along X that left the prow tops
            # as islands in Z-planes 565-620 (C3.8.2 b: up to two sections in any Z-plane)
            y_line = max(y_line, Yi + self.split_min)
        if self.split_continuous and hi >= lo:
            # W2 (P-polish, surface fairness X 1800-2150): an INACTIVE split point (no fold) is only a ring vertex on
            # the straight ramp, but it jumped between two placement rules (the plan line where there was room, the
            # ramp's middle in the steep zone / without room) - 40-50 mm steps along X that twisted the ramp's quads
            # (the dents in the sidepod-top highlight). It now follows the plan line wherever the tangent runs leave
            # room, active or not; the ramp's shape is unchanged
            ys = min(max(y_line, lo), hi)
        else:
            ys = min(max(y_line, lo), hi) if room else 0.5 * (Yi + t_in + Ysh - t_sh)
        facet = ys - Yi
        # the fold is full (12 deg) wherever the prow facet is at least min_facet wide and ends with it at one station
        # ring: a fading fold under ~5 deg is a near-straight corner that rounded_chain cannot give its radius
        f = 1.0 if (room and facet >= self.split_min - 1e-6) else 0.0
        if f > 0.0 and cockpit and self.ramp_top is not None:
            # the fold that puts the inner corner (the ramp top) on cockpit_ramp_top_Z: a top rising monotonically
            # along X to XC, where RV-EC's top plane is Z 600 (C3.8.3 a), so no Z-plane leaves the prow tops as
            # islands (C3.8.2 b)
            need = (float(self.ramp_top(x)) - Zsh - facet * T8) / (Ysh - ys)
            fold = min(max(math.atan(need) - math.radians(8.0), self.fold_range[0]), self.fold_range[1])
        # the crown ramp outboard of the crease rises at 8 + fold deg, the prow facet inboard of it at 8 deg: a convex
        # fold with both facets still rising inboard (no local maximum on the ramp, so Z-plane sections of the Engine
        # Cover do not break into islands, C3.8.2 b)
        zsp = Zsh + (Ysh - ys) * math.tan(math.atan(tr) + f * fold)
        tp = tr  # prow facet slope (rising inboard)
        if cockpit:
            Zi = zsp + (ys - Yi) * tp
            # buried inside the tub: descend ~45 deg through the tub wall to just under the liner floor, then run
            # inboard; the corners fit the EC rule anyway (convex R75, concave R50) so no crease exists anywhere
            floor = float(self.tub.rim_z(min(x, self.tub.x1))) - self.tub.depth
            valley = min(floor - 12.0, Zi - 40.0)
            p5 = (Yi - 100.0, valley)
            p6 = (0.0, valley)
            r4, r5 = self.r_cockpit_ramp, self.r_cockpit_valley
        else:
            if f > 0.0:  # the prow facet meets the 50 deg engine-cover side at another Y
                Yi = (Zs + hw * T50 - zsp - ys * tp) / (T50 - tp)
                Yi = min(max(Yi, hw + 15.0), ys - 10.0)
            Zi = zsp + (ys - Yi) * tp
            p5, p6 = (hw, Zs), (0.0, Zs)
            r4, r5 = self.r_ramp_inner, self.r_crest
        fz = self.floor_z(x)
        # the floor-foot corner sits inside the floor slab (Z 50-62): the visible junction is the undercut plane
        # entering the floor top, a Floor / Engine Cover junction (C3.13.1), not an Engine Cover crease
        corners = [(0.0, fz), (F, fz), (W, Zu), (Ysh, Zsh), (ys, zsp), (Yi, Zi), p5, p6]
        # an inactive crease is a straight ramp point: radius 0 keeps its points within 1 mm of it
        r_sp = self.r_split if f > 0.0 else 0.0
        radii = [0, self.r_foot, self.r_undercut, self.r_shoulder, r_sp, r4, r5, 0]
        return {"corners": corners, "radii": radii, "active": f > 0.0, "prow": bool(prow), "fold": f * fold,
                "ys": ys, "Yi": Yi, "tr": tr, "cockpit": cockpit, "facet": facet}

    def _cont_reference(self, arc):
        """The cockpit-zone contour's crease at XC (last cockpit station): its offset from the shoulder and its fold."""
        if self._cont_ref is None:
            xc = COCKPIT_ZONE_END[0]
            c = self._corners(xc, arc, "cockpit")
            _, _, _, _, Ysh = self._base(xc)
            self._cont_ref = {"dys": Ysh - c["ys"], "fold": c["fold"] if c["active"] else self.split_fold}
        return self._cont_ref

    def _crowns(self, c, cockpit):
        """Per-face crown fractions for a corner set (faces 0..6). Buried faces (the bottom; the tub part in the
        cockpit zone) get none; an inactive split point lies on the ramp's single arc (sub-arc crowns)."""
        k = self.crown
        # beside an ACTIVE split crease each crowned face turns its end tangent into the fold by 4 x crown (rad), so the
        # faces there take crown_ramp_at_crease / prow_facet (small): the crease must stay a visible convex fold
        cr = [0.0, k["undercut"], k["flank"], k["crown_ramp_at_crease"] if c["active"] else k["crown_ramp"],
              k["prow_facet"], 0.0 if cockpit else k["ec_side"], 0.0 if cockpit else k["top"]]
        if not c["active"] and k["crown_ramp"] > 0.0:
            a, s, b = (np.asarray(c["corners"][i], dtype=np.float64) for i in (3, 4, 5))
            L = float(np.linalg.norm(b - a))
            cs = c["corners"]
            # aft of ~X 2100 the shoulder and ramp-inner bands leave almost no flat ramp between them: crowning that
            # sliver only pushes the tangent points past each other, so the crown fades out with the flat run; the
            # engine-cover side's crown turns its end tangent into the concave ramp-inner corner by 4 x crown, which
            # that band's tangent run must absorb too (C3.8.2 e: concave >= 50), so it fades below a 30 mm flat run
            flat = L - _tangent(cs[2], cs[3], cs[5], self.r_shoulder) - _tangent(cs[3], cs[5], cs[6], c["radii"][5])
            kr = k["crown_ramp"] * min(max((flat - 20.0) / 80.0, 0.0), 1.0)
            if not cockpit:
                cr[5] = k["ec_side"] * min(max(flat / 30.0, 0.0), 1.0)
            cr[3] = cr[4] = 0.0
            if L > 1e-6 and kr > 0.0:
                h = kr * L
                R = (0.25 * L * L + h * h) / (2.0 * h)
                d = (b - a) / L
                right = np.array([d[1], -d[0]])
                mid = 0.5 * (a + b)
                O = mid - right * (R - h)
                s = O + (s - O) * (R / max(float(np.linalg.norm(s - O)), 1e-9))  # the split point onto the arc
                c["corners"][4] = (float(s[0]), float(s[1]))
                for fi, (p, q) in ((3, (a, s)), (4, (s, b))):
                    l = float(np.linalg.norm(q - p))
                    hs = R - math.sqrt(max(R * R - 0.25 * l * l, 0.0))
                    cr[fi] = hs / l if l > 1e-6 else 0.0
        return cr

    def half_section(self, x, arc):
        """Half chain from the bottom centre to the top centre. W0-D: the split crease is a FEATURE CORNER on the ramp
        between the shoulder and the inner corner (review W0-C: the prow | crown boundary was a staircase); outboard of
        it the crown ramp rises at 8 + fold deg, inboard the prow facet at 8 deg - a convex fold (R150). Alongside the
        cockpit the fold carries on to XC as a min_facet strip and is solved so the ramp top follows
        split_crease.cockpit_ramp_top_Z; elsewhere it is fold_deg (12). The livery prow (feats['prow']) is the arrowhead:
        the stations where the plan line leaves a facet of at least min_facet. W1: aft of XC the section blends from the
        carried-on cockpit-zone contour into the engine-cover contour (sidepods.xc_blend); LOD0 faces are crowned."""
        cockpit = x < COCKPIT_ZONE_END[1] - 1e-6
        if arc == 0:  # LOD2 (> 80 m, a few pixels): no split crease, the budget is 3000 triangles
            c = self._corners(x, arc, "cockpit" if cockpit else "ec")
            cs = c["corners"]
            corners = cs[:4] + cs[5:]
            half, fe = rounded_chain(corners, [0] * 7, [0] * 7, edge_div=[0, 0, 0, 1, 0, 0])
            return half, {"undercut": fe[2], "shoulder": fe[3], "split": fe[4], "split_mid": fe[4][0], "inner": fe[4],
                          "n": len(half), "prow": False, "split_Y": c["Yi"], "facet": 0.0}
        c = self._corners(x, arc, "cockpit" if cockpit else "ec")
        blend = 0.0
        if not cockpit and self.xb is not None and self.xb[0] - 1e-6 <= x < self.xb[1]:
            u = (x - self.xb[0]) / (self.xb[1] - self.xb[0])
            blend = 1.0 - u * u * (3.0 - 2.0 * u)  # 1 at XC (continuation) -> 0 (plain engine-cover contour)
        crown = self._crowns(c, cockpit) if arc >= 2 else None
        if blend > 0.0:
            cc = self._corners(x, arc, "cont")
            ccr = self._crowns(cc, False) if arc >= 2 else None
            c["corners"] = [tuple(blend * np.asarray(p) + (1.0 - blend) * np.asarray(q))
                            for p, q in zip(cc["corners"], c["corners"])]
            c["radii"] = list(c["radii"])
            c["radii"][4] = self.r_split  # the fading crease keeps its radius; under ~5 deg it is a straight point
            if crown is not None:
                crown = [blend * a + (1.0 - blend) * b for a, b in zip(ccr, crown)]
            c["fold"] = blend * cc["fold"]
            c["ys"] = c["corners"][4][0]
        segs = [0, max(arc - 1, 0), arc, arc, arc, arc, max(arc - 1, 0), 0]
        div = self.div0 if arc >= 2 else [0, 0, 0, 1, 0, 0, 0]
        if crown is not None and any(v > 0.0 for v in crown):
            half, fe = crowned_chain(c["corners"], c["radii"], segs, edge_div=div, crown=crown, sym_last=True,
                                     max_turn_share=self.crown_turn_share)
        else:
            half, fe = rounded_chain(c["corners"], c["radii"], segs, edge_div=div)
        hoop_info = None
        if arc >= 2 and self.top_rs:
            # W2: the top part (inner corner -> centre) is resampled from a dense copy of the same chain: a junction
            # group J on the engine-cover side, the crest band on curvature-weighted spacing; in the roll-hoop merge
            # zone the top part is the hoop taper + R fillet instead (_merge_top)
            dense = crowned_chain if (crown is not None and any(v > 0.0 for v in crown)) else None
            hd, fd = (dense(c["corners"], c["radii"], [0, 8, 24, 24, 24, 24, 48, 0], edge_div=[8, 40, 20, 40, 40, 120, 30],
                            crown=crown, sym_last=True, max_turn_share=self.crown_turn_share) if dense else
                      rounded_chain(c["corners"], c["radii"], [0, 8, 24, 24, 24, 24, 48, 0],
                                    edge_div=[8, 40, 20, 40, 40, 120, 30]))
            top, hoop_info = self._resample_top(x, hd[fd[5][1]:], fd[6][0] - fd[5][1], fd[6][1] - fd[5][1], cockpit)
            half = np.vstack([half[:fe[5][1] + 1], top])
        sp_first, sp_last = fe[4]
        feats = {"undercut": fe[2], "shoulder": fe[3], "split": fe[4], "split_mid": (sp_first + sp_last) // 2,
                 "inner": fe[5], "n": len(half), "prow": c["prow"], "fold_deg": math.degrees(c["fold"]),
                 "split_Y": c["ys"], "facet": c.get("facet", 0.0), "xc_blend": round(blend, 4),
                 "crown_dropped": fe.get("crown_dropped", []), "radius_scaled": fe.get("radius_scaled", {}),
                 "hoop": hoop_info}
        return half, feats

    # ---------------------------------------------------------------- W2: LOD0 top part (inner corner -> centre)
    def _resample_top(self, x, D, ic0, ic1, cockpit):
        """Fixed-count top part from the dense chain D (inner corner's arc end -> top centre; D[ic0] / D[ic1] = the
        crest arc's first / last point): n_side points on the engine-cover side, a junction group of j_seg + 1 points
        (the roll hoop's R fillet in the merge zone, else a 2 x j_pad stretch of the side round |Y| = the hoop's wall
        half-width), then n_upper = n_side_upper + (n_crest + 1) + n_top points - the side above J, the crest arc from
        tangent point to tangent point (every station has the same share of the arc, so the loft's quads between
        stations run along it and X-plane cuts between stations keep its radius) and the top - and the centre. In the
        merge zone the upper points lie on the hoop taper on the rays (about the hoop section's centre) through the
        plain chain's samples, so the zone's end meets the plain stations point for point.
        Returns (points after D[0], hoop info or None)."""
        t = self.top_rs
        n_side, j_seg = int(t["n_side"]), int(t["j_seg"])
        n_a, n_c, n_t = int(t["n_side_upper"]), int(t["n_crest"]), int(t["n_top"])
        pad = float(t["j_pad"])
        D = np.asarray(D, dtype=np.float64)
        sD = _arclen(D)
        sc0, sc1 = float(sD[ic0]), float(sD[ic1])
        info = None
        mg = self.merge
        zone = None
        if mg is not None and not cockpit and mg["x0"] - 1e-6 <= x < mg["x1"] - 1e-6:
            zone = self._merge_top(x, D)

        def plain_upper(sa):
            """n_side_upper + n_crest + 1 + n_top points of D after arc length sa (the crest arc's tangent points are
            samples)."""
            sa = min(sa, sc0 - 1.0)
            ss = [sa + (sc0 - sa) * k / (n_a + 1) for k in range(1, n_a + 1)]
            ss += [sc0 + (sc1 - sc0) * k / n_c for k in range(n_c + 1)]
            ss += [sc1 + (sD[-1] - sc1) * k / (n_t + 1) for k in range(1, n_t + 1)]
            return [_at(D, sD, v) for v in ss]

        if zone is None:
            curve, s = D, sD
            # J: where the side crosses the hoop wall's half-width (the merge zone's junction line continued), clamped
            # into the side's run
            wy = mg["wall_y"] if mg is not None else float(t.get("j_Y", 158.0))
            side, ss = D[:ic0 + 1], sD[:ic0 + 1]
            sj = float(np.interp(-wy, -side[:, 0], ss)) if side[0, 0] > wy > side[-1, 0] else 0.5 * ss[-1]
            sj = min(max(sj, pad + 12.0), ss[-1] - pad - 4.0) if ss[-1] > 2.0 * pad + 16.0 else 0.5 * ss[-1]
            h = min(pad, 0.45 * ss[-1])
            s0, s1 = sj - h, sj + h
            fb, fa = sj, sj  # the plain group is the zero-deflection limit of the fillet group
        else:
            curve, (fb, fa), info, _w = zone
            s = _arclen(curve)
        # the junction group: j_seg + 1 points - a pad on the side, the fillet's tangent points (spread to at least
        # j_arc_min: a short fillet must not leave slivers) with the arc between them, a pad on the taper. The fillet's
        # turning then lies between points >= its arc apart (the X-plane band radius stays >= r), and the plain group
        # (2 x j_pad of the side round J) is its zero-deflection limit, so the rows run on through the zone's end
        amin, pmin = float(t["j_arc_min"]), float(t["j_pad_min"])
        g = max(0.0, 0.5 * (amin - (fa - fb)))
        q1, q3 = fb - g, fa + g
        e = max(pmin, pad - 0.5 * (q3 - q1))
        s0, s1 = max(q1 - e, 1e-3), q3 + e
        n_in = j_seg - 2  # arc points between the tangent points, evenly spaced
        grp = [s0, q1] + [q1 + (q3 - q1) * k / n_in for k in range(1, n_in)] + [q3, s1]
        pts = [_at(curve, s, s0 * k / (n_side + 1)) for k in range(1, n_side + 1)]
        pts += [_at(curve, s, v) for v in grp]
        if zone is None:
            pts += plain_upper(s1)
        else:
            # rays about the hoop section's centre (a radial morph, like the r3 shell's taper rings): fixed fractions
            # tau of the angle from the group's end to the crown top, spaced on the hoop's own outline by run +
            # turn_mm_per_rad x turning (the crown gets its points where it turns); over the zone's last part (taper
            # weight w from late_w to 1) they move onto the rays through the plain chain's samples, so the zone ends on
            # the plain stations point for point and the loft's quads join corresponding points (X-plane cuts between
            # stations keep the section's radii)
            mg = self.merge
            O = mg["centre"]
            p1 = _at(curve, s, s1)
            a1 = math.atan2(p1[1] - O[1], p1[0] - O[0])
            thD = np.arctan2(D[:, 1] - O[1], D[:, 0] - O[0])
            sa = float(np.interp(a1, thD, sD))
            th_cov = np.array([math.atan2(p[1] - O[1], p[0] - O[0]) for p in plain_upper(sa)])
            th_own = a1 + (0.5 * math.pi - a1) * self._hoop_tau(n_a + n_c + 1 + n_t)
            lw = float(t["late_w"])
            b = min(max((_w - lw) / (1.0 - lw), 0.0), 1.0)
            b = b * b * (3.0 - 2.0 * b)
            th = (1.0 - b) * th_own + b * th_cov
            up = curve[s >= s1 - 1e-9]
            r = _ray_hits(np.vstack([p1, up]), O, th)
            if np.isnan(r).any():
                raise ValueError(f"rear_body merge zone X {x}: an upper sample ray missed the hoop taper")
            pts += [O + np.array([math.cos(a), math.sin(a)]) * rr for a, rr in zip(th, r)]
        pts.append(curve[-1].copy())
        out = np.array(pts)
        out[-1, 0] = 0.0
        return out, info

    def _hoop_tau(self, n):
        """n fractions in (0, 1) of the polar angle from the hoop's wall (at the mid ring's first-station junction) to
        its crown top, spaced on the mid ring's outline by run + turn_mm_per_rad x turning (memoised)."""
        key = ("tau", n)
        if key not in self.merge:
            mg, t = self.merge, self.top_rs
            O, H = mg["centre"], mg["H"]
            th = np.arctan2(H[:, 1] - O[1], H[:, 0] - O[0])
            a0 = math.radians(float(t.get("tau_from_deg", -10.0)))
            sel = (H[:, 0] >= 0.0) & (th >= a0)
            P = H[sel]
            P = P[np.argsort(np.arctan2(P[:, 1] - O[1], P[:, 0] - O[0]))]
            s = _arclen(P)
            seg = np.diff(P, axis=0)
            ang = np.arctan2(seg[:, 1], seg[:, 0])
            turn = np.abs((np.diff(ang) + math.pi) % (2.0 * math.pi) - math.pi)
            cost = s + float(t["turn_mm_per_rad"]) * np.concatenate([[0.0, 0.0], np.cumsum(turn)])
            ck = cost[-1] * np.arange(1, n + 1) / (n + 1)
            pts = np.stack([np.interp(ck, cost, P[:, 0]), np.interp(ck, cost, P[:, 1])], axis=1)
            tk = np.arctan2(pts[:, 1] - O[1], pts[:, 0] - O[0])
            mg[key] = (tk - a0) / (0.5 * math.pi - a0)
        return self.merge[key]

    def _merge_top(self, x, D):
        """Merge zone (hoop.rear_taper.lod0_merge, X_start <= X < X_end): the top part is the union of the engine
        cover's chain C (= D) and the roll hoop's taper U = C + (1 - w) (H - C) (radial about the hoop section's centre,
        H = the mid ring's outline, w = smoothstep((X - x_mid) / (X_end - x_mid)), the r3 taper law) with a concave
        rolling-ball fillet of radius r where they meet: the hoop's walls run into the engine-cover sides as ONE surface
        of this loft. Returns (dense curve, (s0, s1) of the fillet along it, info, w) or None (no crossing / small
        deflection)."""
        mg = self.merge
        O = mg["centre"]
        D = np.asarray(D, dtype=np.float64)
        u = min(max((x - mg["x_mid"]) / (mg["x1"] - mg["x_mid"]), 0.0), 1.0)
        w = u * u * (3.0 - 2.0 * u)
        th0 = math.atan2(D[0, 1] - O[1], D[0, 0] - O[0]) + 1e-4
        ths = np.linspace(th0, 0.5 * math.pi, 1441)
        rC = _ray_hits(D, O, ths)
        rH = _ray_hits(mg["H"], O, ths, closed=True)
        ok = ~np.isnan(rC) & ~np.isnan(rH)
        if not ok.all():
            ths, rC, rH = ths[ok], rC[ok], rH[ok]
        dif = rH - rC
        cr = np.nonzero((dif[:-1] <= 0.0) & (dif[1:] > 0.0))[0]
        if not len(cr):
            return None
        i = int(cr[0])
        tj = ths[i] + (ths[i + 1] - ths[i]) * (-dif[i]) / (dif[i + 1] - dif[i])
        dirs = np.stack([np.cos(ths), np.sin(ths)], axis=1)
        rU = rC + (1.0 - w) * dif
        # A: the hoop taper above the junction (upward), B: the cover chain below it (inner end -> junction)
        above = ths > tj
        A = O + dirs[above] * rU[above, None]
        J = O + np.array([math.cos(tj), math.sin(tj)]) * float(np.interp(tj, ths, rC))
        A = np.vstack([J, A])
        jD = int(np.argmax(np.arctan2(D[:, 1] - O[1], D[:, 0] - O[0]) > tj))
        B = np.vstack([D[:jD], J])
        R = mg["r"]
        got = _concave_fillet(B, A, R)
        if got is None:
            return None
        Oc, ib, ia, TB, TA, defl = got
        if defl < mg["min_deflection"]:
            return None
        a0 = math.atan2(TB[1] - Oc[1], TB[0] - Oc[0])
        a1 = math.atan2(TA[1] - Oc[1], TA[0] - Oc[0])
        da = (a1 - a0 + math.pi) % (2.0 * math.pi) - math.pi
        n_arc = max(8, int(abs(da) / math.radians(1.0)))
        arc = np.array([Oc + R * np.array([math.cos(a0 + da * k / n_arc), math.sin(a0 + da * k / n_arc)])
                        for k in range(n_arc + 1)])
        arc[0], arc[-1] = TB, TA
        curve = np.vstack([B[:ib + 1], arc, A[ia + 1:]])
        curve[-1, 0] = 0.0
        s = _arclen(curve)
        s0 = float(s[ib + 1])
        s1 = float(s[ib + 1 + n_arc])
        info = {"w": round(w, 4), "J_YZ": [round(float(J[0]), 1), round(float(J[1]), 1)],
                "deflection_deg": round(math.degrees(defl), 1), "R": R, "top_Z": round(float(curve[-1, 1]), 1)}
        return curve, (s0, s1), info, w

    def _top_curve(self, x, arc):
        """(ys ascending, zs) of the section's top part (shoulder -> centre) at X; memoised (gate fix r3: the roll
        hoop's cover blend and junction fillet query hundreds of points per station)."""
        cache = self.__dict__.setdefault("_top_cache", {})
        key = (round(float(x), 6), int(arc))
        if key not in cache:
            half, f = self.half_section(float(x), arc)
            top = half[f["shoulder"][0]:]
            order = np.argsort(top[:, 0])
            cache[key] = (top[order, 0].copy(), top[order, 1].copy())
        return cache[key]

    def top_z(self, x, y, arc=3):
        """Z of the top surface at (X, |Y|) (shoulder -> centre part of the section)."""
        ys, zs = self._top_curve(x, arc)
        return float(np.interp(abs(y), ys, zs))

    def loft_top_curve(self, x, ys, arc=3):
        """Vectorised loft_top_z: Z of the BUILT loft's top surface at X for every |Y| in ys (the straight blend of the
        two neighbouring stations' sections, as the loft mesh is)."""
        ys = np.abs(np.asarray(ys, dtype=np.float64))
        xs = getattr(self, "stations", None)
        if xs is None or not (xs[0] <= x <= xs[-1]):
            y0, z0 = self._top_curve(x, arc)
            return np.interp(ys, y0, z0)
        i = int(np.clip(np.searchsorted(xs, x) - 1, 0, len(xs) - 2))
        t = (x - xs[i]) / (xs[i + 1] - xs[i])
        ya, za = self._top_curve(float(xs[i]), arc)
        yb, zb = self._top_curve(float(xs[i + 1]), arc)
        return (1.0 - t) * np.interp(ys, ya, za) + t * np.interp(ys, yb, zb)

    def loft_top_z(self, x, y, arc=3):
        """Z of the BUILT loft's top surface at (X, |Y|): between two loft stations the mesh is the straight blend of
        their sections (W1 gate fix: parts that hug the surface, the gill slots, followed the true section and dipped
        under the mesh between stations). Falls back to top_z before the loft is built."""
        xs = getattr(self, "stations", None)
        if xs is None or not (xs[0] <= x <= xs[-1]):
            return self.top_z(x, y, arc)
        i = int(np.clip(np.searchsorted(xs, x) - 1, 0, len(xs) - 2))
        t = (x - xs[i]) / (xs[i + 1] - xs[i])
        return (1.0 - t) * self.top_z(float(xs[i]), y, arc) + t * self.top_z(float(xs[i + 1]), y, arc)


def _unit2(v):
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else v


def _arclen(P):
    """Cumulative arc length along the polyline P (N, 2)."""
    return np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])


def _at(P, s, v):
    """Point at arc length v along the polyline P with cumulative arc length s."""
    return np.array([np.interp(v, s, P[:, 0]), np.interp(v, s, P[:, 1])])


def _ray_hits(P, centre, thetas, closed=False):
    """Distance from `centre` along each ray angle to the nearest crossing with the polyline P (N, 2) (closed: the
    last point joins the first); NaN where a ray misses."""
    P = np.asarray(P, dtype=np.float64)
    A = P if closed else P[:-1]
    B = np.roll(P, -1, axis=0) if closed else P[1:]
    e = B - A
    w = A - np.asarray(centre, dtype=np.float64)
    dx, dy = np.cos(thetas)[:, None], np.sin(thetas)[:, None]
    den = e[None, :, 0] * dy - dx * e[None, :, 1]
    good = np.abs(den) > 1e-12
    den = np.where(good, den, 1.0)
    t = (e[None, :, 0] * w[None, :, 1] - w[None, :, 0] * e[None, :, 1]) / den
    u = (dx * w[None, :, 1] - w[None, :, 0] * dy) / den
    hit = good & (t > 0.0) & (u >= -1e-9) & (u <= 1.0 + 1e-9)
    t = np.where(hit, t, np.inf)
    r = t.min(axis=1)
    return np.where(np.isinf(r), np.nan, r)


def _foot(P, q):
    """Closest point of the polyline P to q: (segment index, point)."""
    a, b = P[:-1], P[1:]
    e = b - a
    L2 = np.maximum((e * e).sum(1), 1e-12)
    t = np.clip(((q - a) * e).sum(1) / L2, 0.0, 1.0)
    C = a + e * t[:, None]
    k = int(np.argmin(np.linalg.norm(C - q, axis=1)))
    return k, C[k]


def _concave_fillet(B, A, R):
    """Rolling ball of radius R in the concave corner where the polyline B (ending at the corner) meets A (starting
    there), both running counter-clockwise round the section (air on the right of travel): the centre is the crossing
    of the two R-offset curves nearest the corner. Returns (centre, ib, ia, TB, TA, sweep rad) so the filleted curve is
    B[:ib + 1] + arc(TB -> TA) + A[ia + 1:], or None."""
    def offset(P):
        d = np.gradient(P, axis=0)
        d /= np.maximum(np.linalg.norm(d, axis=1), 1e-12)[:, None]
        return P + R * np.stack([d[:, 1], -d[:, 0]], axis=1)

    OB, OA = offset(B), offset(A)
    pa, ea = OA[:-1], OA[1:] - OA[:-1]
    pb, eb = OB[:-1], OB[1:] - OB[:-1]
    den = eb[:, None, 0] * ea[None, :, 1] - eb[:, None, 1] * ea[None, :, 0]
    good = np.abs(den) > 1e-12
    den = np.where(good, den, 1.0)
    dq = pa[None, :, :] - pb[:, None, :]
    tb = (dq[:, :, 0] * ea[None, :, 1] - dq[:, :, 1] * ea[None, :, 0]) / den
    ta = (dq[:, :, 0] * eb[:, None, 1] - dq[:, :, 1] * eb[:, None, 0]) / den
    hit = good & (tb >= 0.0) & (tb <= 1.0) & (ta >= 0.0) & (ta <= 1.0)
    if not hit.any():
        return None
    ib_, ia_ = np.nonzero(hit)
    # nearest the corner: the latest B segment, then the earliest A segment
    k = int(np.lexsort((ia_, -ib_))[0])
    i, j = int(ib_[k]), int(ia_[k])
    Oc = pb[i] + eb[i] * tb[i, j]
    ib, TB = _foot(B, Oc)
    ia, TA = _foot(A, Oc)
    a0 = math.atan2(TB[1] - Oc[1], TB[0] - Oc[0])
    a1 = math.atan2(TA[1] - Oc[1], TA[0] - Oc[0])
    sweep = abs((a1 - a0 + math.pi) % (2.0 * math.pi) - math.pi)
    return Oc, ib, ia, TB, TA, sweep


def _tangent(a, c, b, r):
    """Tangent length a radius-r arc needs at corner c between the edges to a and to b (0 for a straight corner)."""
    u1 = np.subtract(a, c, dtype=np.float64)
    u2 = np.subtract(b, c, dtype=np.float64)
    u1 /= max(np.linalg.norm(u1), 1e-9)
    u2 /= max(np.linalg.norm(u2), 1e-9)
    inner = math.acos(float(np.clip(np.dot(u1, u2), -1.0, 1.0)))
    return 0.0 if inner > math.radians(175.0) else r / math.tan(0.5 * inner)


def build(ctx, lod):
    sp = ctx.spec
    r = reg.res(NAME, lod)
    tub = ctx.cache.get("tub")
    if tub is None:
        from .cockpit import Tub
        tub = Tub(sp)
    RB = RearBody(sp, tub)
    must = [1300, COCKPIT_ZONE_END[0], COCKPIT_ZONE_END[1], 2150, 2900]
    if lod == 0:
        # extra stations where the plan changes fast (sidepod nose, coke-bottle taper): less quad twist
        must += [float(v) for v in sp.d["sidepods"].get("lod0_extra_stations_X", [
            1175, 1200, 1225, 1250, 1275, 1320, 1400, 1500, 1550, 1600, 1650, 1700, 1750, 1880, 1900, 2000, 2300,
            2400, 2650, 2780, 2810, 2840, 2870, 3100])]
    n_st = int(sp.d["sidepods"].get("lod0_stations", r["st"])) if lod == 0 else r["st"]
    # W1 gate fix (realism r1 blocker): at LOD0 / LOD1 the loft starts BEHIND the inlet's radiator face
    # (sidepods.inlet.form.body_start_X); the inlet cowl is the sidepod's nose ahead of it (p26/parts/inlet_cowl.py)
    x0 = body_start_x(sp, lod)
    xs = stations(x0, 3350.0, n_st, dense_ends=0.15, must=must)
    gap = float(sp.d["sidepods"].get("lod0_station_min_gap", 0.0)) if lod == 0 else 0.0
    if gap > 0.0:  # W1: a generated station this close to a required one only adds a sliver of quads
        req = np.array([float(v) for v in must], dtype=np.float64)
        xs = np.array([x for x in xs if x in (x0, 3350.0) or np.any(np.abs(req - x) < 1e-6)
                       or np.min(np.abs(req - x)) >= gap])
    # every LOD's rear body knows its own loft stations (gate fix r3: the roll hoop blends onto the BUILT cover of its
    # own LOD, rear_body.loft_top_curve)
    RB.stations = np.array(xs, dtype=np.float64)
    rings, feats, prow_st = [], None, []
    dropped = set()
    for x in xs:
        half, feats = RB.half_section(float(x), r["arc"])
        prow_st.append(bool(feats["prow"]))
        dropped.update(feats.get("crown_dropped", []))
        ring2 = mirror_half_ring(half)
        rings.append(np.stack([np.full(len(ring2), x), ring2[:, 0], ring2[:, 1]], axis=1))
    res = loft(np.array(rings), cap0="grid", cap1="grid", region=reg.REGION["crown"], src=NAME)
    if RB.merge is not None and r["arc"] >= 2:
        # W2: the roll hoop's handover station - the loft jumps from the plain cover (buried in the hoop shell) to the
        # hoop there, so its normals take the difference towards the NEXT station only (no shading seam where the
        # shell ends)
        k_h = np.nonzero(np.abs(np.asarray(xs) - RB.merge["x0"]) < 1e-6)[0]
        if len(k_h):
            one_sided_station_normals(res.mesh, rings, int(k_h[0]), +1)
    if lod == 0:  # exact loft stations: validators that slice X-planes should slice here (no diagonal kinks)
        ctx.anchors.setdefault("stations_fia", {})["rear_body"] = [round(float(x), 3) for x in xs]
        if dropped:
            ctx.anchors["rear_body_crown_dropped_faces"] = sorted(dropped)
    m = res.mesh
    k, _ = half_seg_index(np.maximum(res.fj, 0), feats["n"])
    side = res.fj >= 0
    # D5-REVISED livery template v3: the shoulder crease is the Острие line on the sidepods - the flank between the
    # undercut crease and the shoulder crease's middle ring vertex is the lower band (prow), everything above it (top
    # ramp, engine cover) the upper canvas (crown); both boundaries are feature vertices, i.e. edge loops
    sh_mid = (feats["shoulder"][0] + feats["shoulder"][1]) // 2
    m.set(side & (k < sh_mid), region=reg.REGION["prow"])
    m.set(side & (k < feats["undercut"][0]), region=reg.REGION["carbon"])
    # the accent_line region (canvas red in C): the split crease's radius band (its first -> last arc vertex, R150 x the fold)
    # on the arrowhead stations (where the prow facet is at least min_facet wide; elsewhere the fold fades and the band
    # collapses): two edge loops plus one station ring at the arrowhead's tip, never a staircase
    active = np.array(prow_st, dtype=bool)
    fs = np.clip(res.fs, 0, len(xs) - 2)
    quad_active = active[fs] & active[np.minimum(fs + 1, len(xs) - 1)]
    sp0, sp1 = feats["split"]
    if sp1 > sp0:
        m.set(side & (k >= sp0) & (k < sp1) & quad_active, region=reg.REGION["accent_line"])
    # front cap: inside the cowl's last ring except its strip under the cowl (below RV-SIDEPOD's floor), at the back of
    # the undercut: carbon, like the undercut itself
    m.set(res.fs == -1, region=reg.REGION["carbon"])
    if lod == 0:
        tip = [float(x) for x, a in zip(xs, active) if a]
        ctx.anchors["split_crease_fia"] = {"prow_stations_X": [round(tip[0], 1), round(tip[-1], 1)] if tip else None,
                                           "min_facet": RB.split_min}
    if lod == 0 and sp.d["sidepods"].get("lod0_cap_cell"):
        # W1 (G2, AO): the end caps' rungs spanned the whole section (1280 mm at X 1150): zipper-triangulated strips
        # between consecutive rungs, each rung split into cells of <= lod0_cap_cell mm [front, rear] (new interior
        # vertices only; the front cap sits behind the inlet cowl and the chassis, so its cells are coarser)
        m = _grid_caps(m, res, [float(v) for v in sp.d["sidepods"]["lod0_cap_cell"]])
    out = [("body", m)]
    ctx.cache["rear_body"] = RB
    # gate fix r3: the roll hoop's junction fillet slices the BUILT loft (its quads between stations are not the
    # fixed-|Y| blend loft_top_curve reads), so it lies on the mesh itself
    ctx.cache[f"rear_body_mesh_lod{lod}"] = m
    if lod == 0:
        out.append(("body", louvres(ctx, RB)))
    if lod < 2:
        out.append(("body", cooling_exit(ctx, RB, lod)))
    return out


def _grid_caps(m, res, cells):
    """Replace the loft's two mirrored grid caps by strips between consecutive rungs (ring points j and N - j), each
    rung split into cells of at most `cell` mm by new interior vertices, the strips zipper-triangulated. Rungs that lie on
    one line (the flat bottom) merge into one polyline, so no strip is degenerate; the ring's own vertices stay on the
    cap boundary (no T-junctions). Regions: the front cap carbon (inside the inlet cowl but for its strip at the back of
    the undercut), the rear cap crown."""
    S, N = res.S, res.N
    M = N // 2 + 1
    keep = (res.fs >= 0) & (res.fs < S - 1)
    out = m.keep_faces(keep)
    for which, region, cell in ((0, reg.REGION["carbon"], cells[0]), (S - 1, reg.REGION["crown"], cells[1])):
        base = which * N
        P = out.v[base:base + N]
        levels = []  # each: list of vertex ids left -> right
        i = 0
        while i < M:
            j = i
            # merge following rungs whose both ends sit at this rung's Z (the flat bottom / flat top)
            while j + 1 < M and abs(P[j + 1][2] - P[i][2]) < 1e-6 and abs(P[(N - j - 1) % N][2] - P[i][2]) < 1e-6:
                j += 1
            members = set(range(i, j + 1))
            ring_ids = set(base + k for k in members) | set(base + (N - k) % N for k in members)
            ids = sorted(ring_ids, key=lambda v: (out.v[v][1], v))  # left -> right
            if j == i and 0 < i < M - 1:  # a single rung: split it into cells
                a, b = out.v[base + (N - i) % N], out.v[base + i]
                k = max(1, int(math.ceil(float(np.linalg.norm(b - a)) / cell)))
                if k > 1:
                    new = a[None, :] + (b - a)[None, :] * (np.arange(1, k) / k)[:, None]
                    first = len(out.v)
                    out.v = np.vstack([out.v, new])
                    ids = [base + (N - i) % N] + list(range(first, first + k - 1)) + [base + i]
            levels.append(ids)
            i = j + 1
        faces = []
        for lo, hi in zip(levels[:-1], levels[1:]):
            faces.extend(_zipper(out.v, lo, hi))
        # orientation, once for the whole cap (the zipper winds every strip the same way; where the cockpit-zone
        # contour folds back down into the tub the strips overlap, so a per-triangle normal test would tear them):
        # the front cap faces -X, the rear cap +X
        want = -1.0 if which == 0 else 1.0
        n = sum(np.cross(out.v[f[1]] - out.v[f[0]], out.v[f[2]] - out.v[f[0]]) for f in faces)
        if n[0] * want < 0.0:
            faces = [(f[0], f[2], f[1]) for f in faces]
        out.add_faces(faces, region=region, src=NAME)
    return out


def _zipper(V, lo, hi):
    """Triangulate the strip between two left -> right polylines (vertex ids) by advancing along the one whose next
    vertex lies further left (by Y)."""
    faces = []
    a, b = 0, 0
    while a < len(lo) - 1 or b < len(hi) - 1:
        if a == len(lo) - 1:
            faces.append((lo[a], hi[b + 1], hi[b]))
            b += 1
        elif b == len(hi) - 1:
            faces.append((lo[a], lo[a + 1], hi[b]))
            a += 1
        elif V[lo[a + 1]][1] <= V[hi[b + 1]][1]:
            faces.append((lo[a], lo[a + 1], hi[b]))
            a += 1
        else:
            faces.append((lo[a], hi[b + 1], hi[b]))
            b += 1
    return [f for f in faces if len(set(f)) == 3]


def _stadium(length, width, n_end, n_side):
    """Closed stadium outline (u along the length, v across), CCW, starting at the apex (-length/2, 0); symmetric
    about v = 0 so point i and point N - i mirror each other (ladder-cap rungs run across the slot)."""
    r = 0.5 * width
    a = 0.5 * length - r
    pts = []
    for k in range(n_end):  # left end, apex -> bottom tangent point
        t = math.pi + 0.5 * math.pi * k / n_end
        pts.append((-a + r * math.cos(t), r * math.sin(t)))
    for k in range(n_side + 1):  # bottom side
        pts.append((-a + 2.0 * a * k / n_side, -r))
    for k in range(1, 2 * n_end):  # right end
        t = -0.5 * math.pi + math.pi * k / (2 * n_end)
        pts.append((a + r * math.cos(t), r * math.sin(t)))
    for k in range(n_side + 1):  # top side
        pts.append((a - 2.0 * a * k / n_side, r))
    for k in range(1, n_end):  # left end, top tangent point -> apex
        t = 0.5 * math.pi + 0.5 * math.pi * k / n_end
        pts.append((-a + r * math.cos(t), r * math.sin(t)))
    return np.array(pts)


def louvres(ctx, RB):
    """Cooling louvres on the sidepod's top ramp (C3.16.11: inside RV-BW-APERTURE). W1 gate fix (realism panel r1: the
    three 240 x 22 diagonal slabs read as claw marks - kinked outlines of varying width crossing the shoulder and split
    creases): a GILL PANEL (sidepods.louvres.style 'gill_panel') of `count` slots of constant width `w` at `pitch`,
    each aligned with the local flow on the ramp (the panel's centre line runs along the middle of the ramp's flat run,
    between the R78 shoulder band and the R55 ramp-inner band), the outer slots shorter so the panel follows the run as it
    narrows aft, never onto either band. Each slot is a dark (carbon, matte) stadium slab from `depth` under the crowned
    LOD0 surface to `proud` over it, with a lip along its outboard (upwind) edge: a rounded ridge `lip.h` proud in the
    ramp's own colour, so at three-quarter view the lips catch the light over dark slots."""
    lv = ctx.spec.d["sidepods"]["louvres"]
    if lv.get("style") != "gill_panel":
        return _louvres_w1g2(ctx, RB, lv)
    n = int(lv["count"])
    (x0, x1), (yc0, yc1) = lv["X"], lv["centre_Y"]
    d = np.array([x1 - x0, yc1 - yc0], dtype=np.float64)
    L = float(np.linalg.norm(d))
    u = d / L
    v = np.array([-u[1], u[0]])  # u ~ +X (the flow), v ~ +Y: outboard on the right-hand side (built right, mirrored)
    w, pitch = float(lv["w"]), float(lv["pitch"])
    proud, depth = float(lv["proud"]), float(lv["depth"])
    lip = lv["lip"]
    matte = reg.FLAG["satin"]
    parts = []
    for i in range(n):
        off = (i - 0.5 * (n - 1)) * pitch
        cut = float(lv["len_taper"]) * abs(i - 0.5 * (n - 1))
        l_i = L - cut
        c = np.array([x0, yc0]) + u * (0.5 * cut + 0.5 * l_i) + v * off
        r = 0.5 * w
        a = 0.5 * l_i - r
        outline = _stadium(l_i, w, 2, int(lv.get("side_segs", 3)))
        P2 = c[None, :] + outline[:, :1] * u[None, :] + outline[:, 1:] * v[None, :]
        zt = np.array([RB.loft_top_z(float(p[0]), float(p[1])) for p in P2])
        top = np.stack([P2[:, 0], P2[:, 1], zt + proud], axis=1)
        bot = np.stack([P2[:, 0], P2[:, 1], zt - depth], axis=1)
        res = loft(np.array([bot, top]), cap0="ladder", cap1="ladder", apex=0, uv=False,
                   region=reg.REGION["carbon"], flag=matte, src=NAME + ":louvres")
        parts.append(res.mesh)
        # lip: a rounded ridge along the slot's outboard (+v) edge, from one end's tangent point to the other
        m = int(lip["stations"])
        lw, lh = float(lip["w"]), float(lip["h"])
        rings = []
        for k in range(m):
            t = -a + 2.0 * a * k / (m - 1)
            base = c + u * t + v * (r + 0.5 * lw)
            ring = []
            for (dv, dz) in ((0.5 * lw, -depth), (-0.5 * lw, -depth), (-0.5 * lw, 0.0), (0.0, lh), (0.5 * lw, 0.0)):
                q = base + v * dv
                ring.append((q[0], q[1], dz))
            ring = np.array(ring)
            ring[:, 2] += np.array([RB.loft_top_z(float(q[0]), float(q[1])) for q in ring])
            rings.append(ring)
        res = loft(np.array(rings), cap0="ladder", cap1="ladder", apex=0, uv=False,
                   region=reg.REGION[str(lip.get("region", "crown"))], src=NAME + ":louvres")
        parts.append(res.mesh)
    return MeshData.merge(parts).with_mirror()


def _louvres_w1g2(ctx, RB, lv):
    """W1-G2 louvres (style absent): 3 dark stadium slots, 240 x 22 at 20 deg to X, 55 mm pitch, inside RV-BW-APERTURE,
    each a slab from `depth` under the surface to 1.5 mm proud of it (ladder caps across the slot)."""
    lv = {**lv, **lv.get("w1g2", {})}
    ang = math.radians(lv["angle_to_X_deg"])
    u = np.array([math.cos(ang), math.sin(ang)])
    v = np.array([-u[1], u[0]])
    xc = 0.5 * (lv["X"][0] + lv["X"][1])
    proud = float(lv.get("proud", 1.5))
    parts = []
    outline = _stadium(float(lv["len"]), float(lv["w"]), 2, 6)
    for i in range(lv["count"]):
        yc = lv["Y"][0] + 15.0 + i * lv["pitch"]
        c = np.array([xc, yc])
        P = c[None, :] + outline[:, :1] * u[None, :] + outline[:, 1:] * v[None, :]
        zt = np.array([RB.top_z(float(p[0]), float(p[1])) for p in P])
        top = np.stack([P[:, 0], P[:, 1], zt + proud], axis=1)
        bot = np.stack([P[:, 0], P[:, 1], zt - float(lv["depth"])], axis=1)
        res = loft(np.array([bot, top]), cap0="ladder", cap1="ladder", apex=0, uv=False,
                   region=reg.REGION["carbon"], src=NAME + ":louvres")
        parts.append(res.mesh)
    return MeshData.merge(parts).with_mirror()


def cooling_exit(ctx, RB, lod=0):
    """Dark panel on the engine cover's rear face (X 3350), clipped to the section above Z 390, |Y| <= 150. W1: a
    conforming grid slab (9 x 3 cells on LOD0), so no face spans the whole panel."""
    ce = ctx.spec.d["engine_cover"]["cooling_exit"]
    x = float(ce["face_X"])
    z0 = float(ce["Z"][0])
    ys = np.linspace(0.0, ce["Y_half"], 7)
    tops = [min(RB.top_z(x, y) - 8.0, ce["Z"][1]) for y in ys]
    keep = [(y, t) for y, t in zip(ys, tops) if t > z0 + 10.0]
    ymax = keep[-1][0]
    ny, nz = (5, 3) if lod == 0 else (3, 1)
    yy = np.linspace(-ymax, ymax, 2 * ny - 1)
    top_of = np.interp(np.abs(yy), [p[0] for p in keep], [p[1] for p in keep])
    zz = np.linspace(0.0, 1.0, nz + 1)
    grid = np.stack([np.stack([np.zeros_like(zz), np.full_like(zz, yv), z0 + (tv - z0) * zz], axis=1)
                     for yv, tv in zip(yy, top_of)])
    front, back = grid.copy(), grid.copy()
    front[..., 0] = x + 3.0
    back[..., 0] = x - 1.0
    return grid_slab(front, back, region=reg.REGION["carbon"], src=NAME + ":cooling_exit")
