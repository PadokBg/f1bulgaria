"""G1 driver zone sections of p26_design.json: nose + chassis (with the D2 top line), cockpit, halo, mirrors.

Built by the parts nose_chassis, cockpit, halo and mirrors (scripts/game/car/p26/parts). The nose top line is data: the
generator and its precheck evaluate the same function from nose_chassis.top_line (p26/spec.py), never by importing this
file. `python make_design.py --variant <name>` applies one of VARIANTS below (decision packages, not the design).
Units: FIA car frame, mm, unless a key ends in _game (metres, glTF/game frame). Composed by make_design.py.
"""
import math

S = {}

# ---------------------------------------------------------------- nose / chassis top line (D2)
# W0: the top-line constants are written to the JSON (nose_chassis.top_line.arc/margin/coaming) so the generator and
# its precheck evaluate the SAME function without importing this file. The functions below read these dicts only.
TOP_ARC = {"R": 5500.0, "centre_XZ": [830.0, -4853.0],
           "source": "RV-BODY-FRONT cylinder D=11000 centred [XC-1000, Z-4853] (C3.7.x); valid to X 955"}
TOP_MARGIN = {"peak": 44.0, "peak_X": -900.0, "k": 4.2e-5, "blend_X": [-100.0, 400.0], "flat": 8.0,
              "form": "X <= blend_X[0]: peak - k (X - peak_X)^2; blend_X[0]..blend_X[1]: cubic Hermite to 'flat' with "
                      "the parabola's slope at the start and 0 at the end; after: flat"}
COAMING = {"from_X": 955.0, "Z": 637.5, "rule": "X > from_X: top = Z (coaming front 637.5 at X 975, cockpit max 645)",
           "Z_note": "W0-C: 638 -> 637.5. The arc line reaches 637.58 at X 955; a flat 638 after it was a 0.42 mm step UP "
                     "(a concave kink in the centreline side profile, C3.7.3); 637.5 makes it a 0.08 mm step down"}


def arc_max(x):
    """Chassis-top maximum: R5500 arc centred [XC-1000, Z-4853] (C3.7.x), valid to X 955."""
    cx, cz = TOP_ARC["centre_XZ"]
    return cz + math.sqrt(TOP_ARC["R"] ** 2 - (x - cx) ** 2)


def top_margin(x):
    """Distance under the arc. Parabola peak 44 at X-900; Hermite blend to 8 at X400; 8 after.

    m'' >= -5.1e-5 everywhere, so top'' = arc'' - m'' < 0: no concave curvature (checked in regs_check.py).
    """
    m = TOP_MARGIN
    x0, x1 = m["blend_X"]
    if x <= x0:
        return m["peak"] - m["k"] * (x - m["peak_X"]) ** 2
    if x <= x1:
        t = (x - x0) / (x1 - x0)
        p0, p1 = m["peak"] - m["k"] * (x0 - m["peak_X"]) ** 2, m["flat"]
        m0 = -2 * m["k"] * (x0 - m["peak_X"]) * (x1 - x0)
        h00, h10, h01 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t, -2 * t ** 3 + 3 * t ** 2
        return h00 * p0 + h10 * m0 + h01 * p1
    return m["flat"]


def top_z(x):
    if x > COAMING["from_X"]:
        return COAMING["Z"]
    return round(arc_max(x) - top_margin(x), 1)


cols = ["X", "zt", "zb", "w_up", "w_ch", "z_ch_frac", "w_bot", "r_t", "r_ch", "r_b"]
rows_w = [  # X, zb, w_up, w_ch, z_ch_frac, w_bot, r_t, r_ch, r_b   (zt comes from top_z)
    [-1265, 132, 92, 112, 0.45, 100, 25, 25, 20],
    [-1200, 130, 95, 116, 0.46, 103, 25, 25, 20],
    [-1100, 128, 98, 120, 0.47, 106, 28, 28, 22],
    [-1000, 128, 102, 124, 0.48, 110, 30, 30, 24],
    [-950, 136, 104, 126, 0.48, 111, 31, 31, 25],
    [-900, 156, 105, 127, 0.49, 113, 31, 31, 25],
    [-850, 190, 107, 129, 0.49, 114, 32, 32, 26],
    [-800, 218, 109, 131, 0.49, 115, 33, 33, 27],
    [-750, 246, 110, 132, 0.50, 117, 34, 34, 27],
    [-700, 248, 112, 134, 0.50, 118, 35, 35, 28],
    [-550, 241, 118, 139, 0.51, 123, 38, 38, 30],
    [-400, 230, 126, 144, 0.52, 130, 40, 40, 34],
    [-250, 218, 139, 150, 0.53, 142, 44, 44, 42],
    [-200, 214, 144, 152, 0.53, 146, 45, 45, 45],
    [-100, 218, 152, 160, 0.54, 154, 45, 45, 45],
    [0, 228, 158, 168, 0.55, 160, 45, 45, 45],
    [150, 225, 167, 177, 0.56, 169, 45, 45, 45],
    [300, 220, 176, 186, 0.56, 178, 45, 45, 45],
    [500, 212, 197, 205, 0.57, 198, 45, 45, 45],
    [700, 206, 222, 230, 0.57, 222, 45, 45, 45],
    [855, 201, 240, 248, 0.58, 240, 45, 45, 45],
    [955, 198, 252, 260, 0.58, 252, 45, 45, 45],
    [980, 198, 255, 263, 0.58, 255, 45, 45, 45],
]
rows = [[r[0], top_z(r[0])] + r[1:] for r in rows_w]
S["nose_chassis"] = {
    "section_type": "rounded_polygon_half", "columns": cols, "stations": rows,
    "top_line": {"rule": "zt = arc_max(X) - margin(X); margin 38 at the tip, 44 at X-900, 17 at X-100, 8 from X400; "
                         "coaming front 637.5 at X975 (cockpit max 645)",
                 "arc": TOP_ARC, "margin": TOP_MARGIN, "coaming": COAMING,
                 "why": "lead decision D2: from the game's own onboard eye (camera.js / cockpitFraming.js constants) "
                        "the deck must read above the steering-wheel rim sight line (WHEEL_TOP_NDC -0.21 = 7.47 deg "
                        "below the eye) - car presence >= 0.5 deg over the central 20 % of the frame; the silhouette "
                        "sits ~7.2 deg below level. p26/precheck.py checks it analytically at the base and the study's "
                        "R1 framing, the POV harness (CAR_PRESENCE) is the gate"},
    "top": {"spine_ridge_r": 600, "cross_fall_deg": {"X": [-1265, -400, 980], "deg": [4, 6, 6]},
            "note": "two planes meeting at a soft centre ridge = the Острие spine; fold 12 deg aft of X-400. "
                    "The 6 deg fall keeps the shoulders ~25 mm under the spine so both FW endplate knees stay in the POV"},
    "anti_glare_matte": {"X": [0, 980], "faces": "top planes + spine, not the shoulders",
                         "extent": "survival_cell_canvas",
                         "extent_w3_polish": "W3 polish (realism r1-r3 major 'nose_chassis deck facets', raised three "
                                             "rounds): the 'flat quad with a full-width crease and a diagonal one at "
                                             "the tub corner' was the satin patch's own outline, not geometry - the "
                                             "satin finish (rough 0.55, coat 0.2, albedo x0.9) stopped at the "
                                             "shoulder fillet's top tangent line (a straight line along the deck) and "
                                             "at the X 980 station across the tub corner; a render with the satin "
                                             "shaded as the canvas shows a fair deck (build/w3-polish/diag_nosatin). "
                                             "The satin is now the survival cell's whole upper canvas: on the nose "
                                             "from X (front) back, chine to spine, and on the tub chine to the rim's "
                                             "inner edge, to XC. Its edges lie where the surface already changes: the "
                                             "red | navy split at the chine (the lower band stays gloss), the coaming "
                                             "trim, the sidepod tops' intersection with the tub wall and XC; only the "
                                             "front edge at X 0 (the nose-box / chassis joint) is a finish line on a "
                                             "smooth surface"},
    "end_inside_tub": 0,
    "end_inside_tub_note": "W0-D: 2 -> 0. The cockpit opening is now exactly the C3.16.10 Cockpit Entry aperture box "
                           "(850 long, X 980 -> XC), so the nose loft's rear cap is the well's front wall AT X 980; its "
                           "coplanar overlap with the tub's front cap lies inside the union (both faces hidden)",
    "keyline": {"X": [-250, 700], "w": 40, "built_as": "geometric strip: two extra feature points either side of the spine",
                "taper": {"from_X": 540, "to_half": 3,
                          "why": "W1 gate fix (realism r1: a red fragment beside the position-1 pod at the pillar foot in "
                                 "the driver's view). The strip ran to the plinth's front (X 821), but from the eye the "
                                 "plinth's top hides the deck only aft of X ~694, so the strip's last 130 mm showed as a "
                                 "red sliver beside the plinth and pod. It now narrows to a point over X 540 -> 700 "
                                 "(half-width 20 -> 3, smoothstep) and ends at X 700: a tip pointing at the pillar that "
                                 "disappears behind the plinth's top (W0-C's squared end at 700 was the old fragment)"},
                "pov_visible_X": [500, 700],
                "X_note": "W0-D: rear end 700 -> 821 = the halo plinth's front (front fixing X 855 - 34). Ending mid-deck at "
                          "700 left a bone fragment beside the position-1 camera in the POV (review W0-C); now the strip "
                          "runs into the plinth and ends behind the pillar foot"},
    "tip_cap": "blunt chisel face 224 x 62 (Z 132-194), grid cap (no fan); plan corner radius 25 (>=20 ahead of XA), >=45 at XA",
    "underside_note": "W0-C: the underside (zb) arches over the full-span FW flap stack with >= 8 mm clearance in Corner "
                      "Mode (stack top 121 at X -1020 -> 234 at X -740, the el3 trailing edge) and comes back to 214 at "
                      "X -200, where RV-CH-FRONT-MIN (300 tall at Y 0) still fits with 10 mm to spare. Rows -950/-900/"
                      "-800/-750 are new; their widths and radii interpolate the neighbouring rows.",
    "form": {
        "tip_face_lower_band": True,
        "tip_face_w2_r2": "W2 gate fix r2: the chisel face (Z 132-194, Y +-97 where it faces forward within 25 deg) "
                          "is all lower band, so the maker name sits on one ground (brand-ads r2 / realism r2 majors)",
        "crown": {"top_frac": 0.02, "top_r": 2000, "side_frac": 0.02, "side_r": 1500, "segments_lod0": 3,
                  "shoulder_segs_lod0": 3,
                  "shoulder_segs_w2_r2": "realism r2 (major 'nose_chassis deck facets'), NOT fixed: the crease is the "
                                         "R45 shoulder fillet's 3 segments (probe_normals on build/w2: a 25.4 deg "
                                         "face-normal step along every shoulder edge X 530-980). 4 segments failed "
                                         "REG.CHASSIS.XPLANE_CONVEX (band radius 42.6 < 43.65 at X -82: the fillet sits "
                                         "on the C3.7.3 d R45 limit); the knob stays (nose + tub) for a wave-3 retry "
                                         "with a larger design shoulder radius",
                  "bottom_edge_div": 1, "lower_side_div": 1, "shoulder_drop": 1.5,
                  "shoulder_drop_note": "the crowns steepen both edges into the R45 shoulder fillet, lifting the rounded "
                                        "shoulder ~2 mm at |Y| 185-210; the vertex drops 1.5 mm to hold the W0 "
                                        "silhouette there (framing study: -6.6 / +2.4 mm band at X 650-800)"},
        "lod0_stations": 40,
        "pos2_pod": {"type": "blade", "stations_Y": [118, 138, 170, 200, 209, 214], "tip_Y": 214,
                     "le_X_at_root": -362, "te_X_at_root": -246, "root_ref_Y": 138, "le_sweep_deg": 32, "te_sweep_deg": 8,
                     "thick": [18, 14], "z_mid_root": 470, "dihedral_deg": 3, "section_pts": 6,
                     "tip_round": {"209": [0.82, 0.72], "214": [0.45, 0.35]},
                     "lens_pod": {"side": "left", "Y": 196, "length": 58, "r": 11, "nose_ahead_of_le": 14, "segments": 8,
                                  "rings": [[0.0, 0.0], [0.08, 0.62], [0.25, 0.95], [0.45, 1.0], [0.75, 0.62], [1.0, 0.0]]},
                     "gate_fix_r2_note": "W1 gate fix r2 (realism r2, major 'position-2 camera pods': chunky bevelled "
                                         "bricks, 120 long x 80 wide, the most toy-like detail in the front 3/4 hero "
                                         "view): each pod is now a thin horizontal aerofoil blade - symmetric section 18 "
                                         "-> 14 mm thick (t/c ~0.16), chord 116 -> ~84, leading edge swept 32 deg, a 3 "
                                         "deg dihedral and a rounded tip - rooted in the nose's shoulder (buried inboard "
                                         "of |Y| ~130, exits at |Y| 130-138) and reaching |Y| 214. The camera side (left, "
                                         "FIA -Y) carries a teardrop lens pod at the blade's leading edge; the right pod is "
                                         "the housing (blade only). Not the panel's vertical blades 'at Y ~190 on the "
                                         "shoulder': the nose is only ~148 mm half-wide at X -300 (its shoulder is at |Y| "
                                         "115-140), so a vertical blade there would stand in the air, and one on the nose "
                                         "top (|Y| ~110) could rise only ~35 mm under the pods' 'nose top + 30' cap - a "
                                         "stub. Horizontal blade pods on the nose flanks are the 2022+ layout. In RV-CAMERA-2 "
                                         "(X -450..-150, |Y| 85-330, Z 325-550); top ~486 <= nose top + 30"},
        "why": "wave 1 final LOD0 form (spec 1.2 crown rule): the side panel (chine -> shoulder) and the top panel "
               "(shoulder -> spine) bulge 2 % of their span, built as an extra corner with an R1500 / R2000 fillet, so "
               "every junction stays tangent-continuous (C3.7.1 c, C3.7.2 d/e). The shoulder vertex, the spine apex "
               "(zt) and the old planes' cross-fall are kept: the POV silhouette over the shoulder stays inside the "
               "framing study's pinned band (X 650-800, |Y| 185-210: -6.6 / +2.4 mm). The spine fold narrows from 12 deg "
               "to ~9 deg (the crown takes the rest of the planes' fall). 40 stations: loft steps <= 80 mm (AO, E4). "
               "The position-2 pods are thin horizontal aerofoil blades (gate fix r2; W1: rounded 80 mm-thick slabs, W0: "
               "plain 90 mm boxes).",
        "lod": "LOD1 / LOD2 keep the W0 sections (budgets: LOD1 / LOD2 must not grow)",
    },
    "points_per_section": {"lod0": 66, "lod1": 20, "lod2": 8, "lod0_note": "wave 1: 34 per half with the crowns"},
    "interpolation": "section PARAMETERS are interpolated along X with PCHIP (never linear, never point blending)",
    "feature_indices": "bottom corner, chine, shoulder, keyline edges and spine sit at fixed point indices -> region/sharp/UV seams",
    "checks": [
        "top <= arc_max - 7 (margin table above) and no concave curvature in the side profile",
        "bottom >= nose_underside_min_Z",
        "contains RV-CH-FRONT-MIN from X-200 (width 268/380/490 at X-200/500/955, height at Y0 300->415 linear X-200..955, "
        "top arc R400->R2500, bottom arc R2500, R50 edges, Z position free) with the 6 deg cross-fall",
        "plan inside planform_half_width_max", "covers nose_planform_min_half_width",
        "no concave section curvature; nose tangent-continuous; chassis convex r >= 45",
    ],
}
S["cockpit"] = {
    "opening_inner_edge": {
        "front_X": 980, "front_X_note": "W0-D: 975 -> 980 and side_half_Y 205 -> 200. C3.16.10 'Cockpit Entry' is the "
                                        "aperture that makes the opening in the Mid Chassis / Engine Cover bodywork: it must "
                                        "lie in an [850, 200, 200] axis-aligned box per side (175,000 mm2 per side), so the "
                                        "opening is at most 850 x 400. The W0-C opening (X 975 -> 1830, Y +-205) was 855 x 410. "
                                        "The nose loft now ends AT the opening front (end_inside_tub 0), so the well is exactly "
                                        "850 long; RV-COCKPIT-ENTRY (keep-out, CAD not public) cannot exceed the aperture "
                                        "box, so its 850 x 400 estimate is an upper bound and is met at zero margin",
        "front_straight_half_Y": 55, "front_corner_plan_r": 150, "side_half_Y": 200,
        "side_from_X": 1130, "pads_from_X": 1430, "pad_inner_half_Y": 160, "rear_X": 1830,
        "rim_Z": {"X": [980, 1200, 1430, 1480, 1600, 1830], "Z": [637.5, 640, 642, 643, 725, 725]},
    },
    "entry_template": {"rule": "RV-COCKPIT-ENTRY (FIA-LEG-0004, at XC) is a KEEP-OUT volume: the opening is a minimum. "
                               "CAD not public; the C3.16.10 aperture box bounds it at 850 long x 400 wide, which the "
                               "opening now equals (850 x 400; pads exempt, C12.2.2).", "sides_at_head_max_apart": 550,
                       "aperture_box_C3_16_10": [850, 200, 200], "aperture_area_max_per_side_mm2": 175000},
    "rim_outer_half_Y": {"X": [1000, 1400, 1600, 1900], "Y": [260, 320, 345, 345]},
    "coaming_bead": {"r": 15, "top_outward_fall_deg": 8, "end_X": 1470,
                     "form": {"path_points_half": 30, "smooth_sigma_mm": 14, "inner_gap_mm": 0.4, "width_mm": 24,
                              "crest_mm": 2.0, "crest_width_mm": 9, "inner_top_r": 2.5, "inner_round_segs": 2,
                              "fall_steps": 4, "bury_mm": -0.5, "bury_bottom_mm": 3.5, "taper_mm": 90, "z_max": 644.5,
                              "curv_gain_mm": 225, "curv_sigma_mm": 10, "feather_min_proud_mm": 0.5,
                              "feather_check_steps": 6, "surface_both_halves": True,
                              "w3_polish": "realism r3 major 'coaming polyline with a step': (1) the 30 rings per half "
                                           "are spaced by arc length x (1 + curv_gain_mm |curvature|), so the R150 "
                                           "front corner gets ~2.5x the straight runs' ring density (turn per segment "
                                           "~9 -> ~4 deg) at no triangle cost; (2) the outer feather, 0.5 mm proud at "
                                           "each ring, dipped under the faceted tub top BETWEEN rings at the corner "
                                           "(0.11 mm proud at a ring, below zero between: the notch at X ~1075) - each "
                                           "ring segment is now checked at 6 points and its end rings lifted so the "
                                           "chord stays >= feather_min_proud_mm over the surface (cockpit.feather_lift); "
                                           "(3) surface_both_halves - the tub's mirrored quads are fan-split on the "
                                           "same corner, so the left half's triangles differ from the right's by up to "
                                           "~1 mm on the warped corner quads and the mirrored trim cut into the left "
                                           "tub (-0.17 mm at X 1080): every sample takes max(z(x, y), z(x, -y))",
                              "bury_w2_r2": "W2 gate fix r2 (realism r2, major 'cockpit coaming': the red | trim edge was "
                                            "a notched polyline): feathered 0.6 mm INTO the faceted tub, the trim's outer "
                                            "edge was the intersection with the tub's triangles - a stepped line. It now "
                                            "stands 0.5 mm proud of the sampled surface (bury_mm -0.5), so the visible "
                                            "edge is the trim's own swept curve (constant 24 mm from the smoothed line); "
                                            "the bottom stays 3.5 mm under the surface, the seam hides under the lip",
                              "what": "LOD0: a seated rubber coaming trim (p26/parts/cockpit.coaming_trim) - inner face "
                                      "0.4 mm outboard of the opening edge, a level crest 2 mm over the highest surface "
                                      "point under its first 13 mm, an R2.5 inner top edge, a smooth fall feathered "
                                      "0.6 mm into the surface 24 mm out, the bottom 3.5 mm under it; the section is "
                                      "rebuilt on the actual chassis surface at each of 30 path points per half; the "
                                      "crest eases to the surface over the last 90 mm (inside the side pads). LOD1 keeps "
                                      "the R15 tube",
                              "why": "W2 gate fix r1 (realism r1, major): the R15 tube (top at rim height, centre 15 mm "
                                     "outboard) sank under the tub where the rim falls / ramps outward - at the front "
                                     "corners it split into two strands with a red gap, notched edges and a navy sliver "
                                     "between it and the opening, in the car's most photographed zone"},
                     "end_X_note": "wave 1: 1500 -> 1470, ahead of the rim's rise (X 1478): on the smooth rise the bead's "
                                   "crest stood 0.5 mm over the rim beside it and read as Mid Chassis islands at Z 645 "
                                   "(C3.7.3 b); it still ends inside the side pads (X 1430-1750)",
                     "note": "W0-C: the R15 tube lies OUTSIDE the opening edge (its inner tangent on the edge; centred on "
                             "the edge it narrowed the opening to 391 mm under the rim) and runs round the front and "
                             "sides only, ending at X 1500 inside the side pads (X 1430-1755): across the rear it would "
                             "intrude on the entry template or rise over Z 680 aft of XC"},
    "headrest": {
        "rear_pad": {"X": [1760, 1840], "width": 320, "top_Z": 725},
        "side_pads": {"X": [1430, 1755], "thickness": 100, "top_Z": 725, "inner_top_edge_r": 8},
    },
    "helmet": {"rear_X": 1754, "top_Z_max": 823, "eye": [1550, 0, 705], "radii_game": [0.106, 0.116, 0.125],
               "anchor_from_eye_game": [0.0, -0.016, -0.048],
               "anchor_note": "W0-C: helmet anchor = design eye + this offset (game frame), set by the C12 'Helmet "
                              "Position' line from the halo front fixing (855, 660) to 75 below the roll-hoop top (1885, "
                              "893): the helmet ellipsoid stays under it around the design eye (so every POV number "
                              "follows the eye alone): clearance 3.2 mm, helmet rear X 1754 (range 1705-1780, "
                              "6 mm ahead of the headrest rear pad at 1760), top Z 823 = eye + 118. Wave 4: camera.js "
                              "designEye() must use extras.eye.design - extras.eye.helmetAnchor for padok."},
    "form": {
        "front_blend": 120, "rim_outer_r": 20,
        "rim": {"rise_X0": 1478, "head_Z": 725, "concave_r": 80, "convex_r": 80, "ramp_deg": 45},
        "w_out": {"blend_to_X": 1150},
        "edge_div": {"bottom": 1, "lower_side": 1, "liner": 1},
        "crown_segments": 2,
        "lod0_stations": 22,
        "corner_angles_deg_lod0": [0, 7.5, 15, 22.5, 30, 37.5, 45, 52.5, 60, 75, 90],
        "corner_stations_w2_gate_fix_r3": "realism r3 (majors 'chassis deck facets' + 'coaming polyline'): the R150 "
                                          "front corner of the opening had 7 loft stations (every 15 deg), so the deck "
                                          "between the halo pillar base and the coaming broke into big flat facets "
                                          "(face-normal jumps of 37-50 deg at X 985-1055, build/w2 probe) and the "
                                          "coaming trim, which follows the rim's corner vertex at each station, read "
                                          "as a polyline with kinks. The first 60 deg of the corner now has a station "
                                          "every 7.5 deg (the steps halve where they were worst); the last 30 deg keeps "
                                          "15 deg - an even 12-station corner also sampled the inner wall where it "
                                          "bows out under the rim and widened the free opening to 203 mm a side "
                                          "(REG.COCKPIT.APERTURE <= 200). lod0_stations 18 -> 22 keeps the run aft of "
                                          "the corner at 12 stations (~+500 LOD0 triangles inside the 78k cap: the "
                                          "footplate seam filler is gone and the AO split no longer fills its reserve)",
        "extra_stations": [1040, 1720, 1800],
        "rear_shoulder": {
            "from_X": 1680, "fold_Y": 245, "fall_deg": 48, "fold_r": 60, "radius_s": 0.08, "law": "quadratic",
            "what": "over X from_X -> XC (weight u^2, so the rim's side profile only curves down) the rim's outboard part "
                    "folds at |Y| fold_Y (on the 8 deg rim top) into a fall_deg fall to the outer corner; on LOD0 the top "
                    "crown vertex becomes that fold (radius top_r -> fold_r), on LOD1 / LOD2 the outer corner just drops",
            "why": "W1 gate fix (realism panel r1, major 'XC'): the tub's rear corners stood 0 / 20 / 70 / 103 mm proud of "
                   "the engine cover at |Y| 200 / 250 / 300 / 345 at XC (tub 718 / 717 / 711 / 701 against 718 / 697 / "
                   "641 / 598) and ended in a flat vertical face that the engine cover wrapped with a crumple. The engine "
                   "cover cannot rise there (outboard of |Y| 400 it must stay under Z 600 at XC, and G2's XC blend and "
                   "one-section checks cap its top at half-width 235), so the tub comes down to it: at XC the fold is at "
                   "(245, 719) and the outer corner at (345, ~608), within ~20 mm of the engine cover at every |Y|. The "
                   "halo's rear mounting faces (Z 695, |Y| 292-340, X 1723-1813) now stand on a faired chassis boss "
                   "(halo.rear_mount_block) instead of being buried in the rim"},
        "headrest": {"side": {"rear_gap": 5, "front_top_X": 1515, "front_Z": 652, "edge_r": 8, "edge_segs": 2,
                              "corner_r": 28, "corner_segs": 2},
                     "rear": {"edge_r": 10, "edge_segs": 1, "corner_r": 45, "corner_segs": 3}},
        "why": "wave 1 (C3.7.3 c/d Mid Chassis radii, seamless nose -> tub): the tub's first section is the nose's last "
               "(chine height, side and top crowns, shoulder R45, top plane) and morphs into the rim over front_blend "
               "mm (W0: a 16 mm chine step and a 2-5 mm top step at X 980); the plan outline leaves the nose with the "
               "nose's slope (W0: a 7.5 deg concave kink) and is the W0 PCHIP from X 1150, where the rear body buries "
               "its inboard edge; the rim top rises 643 -> 725 through a concave R80 arc, a 45 deg ramp and a convex R80 "
               "arc (W0: linear, R ~ 0 kinks at X 1480 / 1600). The liner floor keeps the W0 rim table (rim_Z - "
               "liner_depth) so the rear body's buried contour is unchanged. Headrest pads are rounded slabs: side pads "
               "with a raked front, R8 edges across the thickness (spec: inner top edge R8), ending 5 mm short of the "
               "rear pad; the rear pad R45 in front view.",
    },
    "liner": "closed dark carbon well 150 mm deep inside the opening (TV/chase only; POV uses the camera-space tub)",
    "liner_depth": 150,
    "floorY_game": 0.40,
    "nodes": {"cockpit_bead": "coaming bead + rim top band", "headrest": "rear + side pads (outer surfaces)",
              "controls": "steering wheel + column (LOD0 only, padok_paint; W2 gate fix r2; the dash binnacle dropped in step 7 W2.5)",
              "onboard": "all three hidden in the driver's-eye view as a rule (the camera-space cockpit draws its own; "
                         "wave 4 adds 'controls' to the engine's onboard-hidden node list)"},
    "controls": {
        "why": "W2 gate fix r2 (realism r2, major 'cockpit interior'): with no wheel or dash in the GLB every cockpit "
               "close-up and every top / 3/4 ad plate showed an empty dark well ahead of the helmet. p26/parts/"
               "controls.py builds them as the `controls` node (paint material: tcam body, column and display, "
               "grips in the lower band; LOD0 only, hidden onboard like the bead "
               "and the headrest). The wheel's top stays under the rim line (C12.5); the C12 entry template is "
               "applied with the wheel removed (quick release), so no RV-COCKPIT check reads this node",
        "dark_w2_5": "step 7 W2.5 (R7 prerequisites, onboard-tcam-pitch-r7): rim body and column carbon -> tcam, the "
                     "binnacle dropped (binnacle_w2_5). In carbon the wheel's flat top read as a grey box and the "
                     "binnacle's sky-facing top as a pale sunlit slab in the T-cam frame (the shot W4.7 pitches down "
                     "into the cockpit)",
        "wheel": {"centre": [1190, 0, 565], "tilt_deg": 22, "width_mm": 270, "height_mm": 120, "thick_mm": 28,
                  "corner_r": 30, "corner_segs": 3, "edge_r": 8, "edge_segs": 2,
                  "display_mm": [120, 50, 4], "display_up_mm": 8,
                  "grip_r": 19, "grip_len_mm": 125, "grip_inset_mm": 8, "grip_back_mm": 4, "grip_segs": 10,
                  "segs_w2_gate_fix_r3": "realism r3 (minor 'the wheel reads as a barbell'): grips 6 -> 10 segments (the "
                                         "6-gons rendered as faceted gems), the rim edge 1 -> 2 segments, the column "
                                         "6 -> 10: ~+200 LOD0 triangles from the AO split's reserve",
                  "note": "centre 360 mm ahead of the design eye (X 1550) and 140 mm under it; top Z ~621 (rim 640)"},
        "column": {"to": [978, 0, 520], "r": 16, "segs": 10,
                   "to_w2_5": "step 7 W2.5: the line from the hub through the old binnacle face (1060, 0, 540) runs on "
                              "into the well's front wall (the nose end cap at X 980; 2 mm in)"},
        "binnacle": None,
        "binnacle_w2_5": "step 7 W2.5 (R7 prerequisite): dropped. Its top (X 978-1062, half Y 80-118, Z 485-566 on the "
                         "liner floor against the front wall) faced the sky ~75 mm under the rim with AO 1.0 "
                         "(`controls` is a bake occluder), so in the T-cam and every top view it was a pale sunlit "
                         "box in the black well; a 2026 car carries its display on the wheel",
    },
    "opening_export": "left half from X 1430 round the front to Y 0, >= 20 points, game frame -> extras.cockpit.opening",
}
S["halo"] = {
    "status": "estimated from the FIA 8869 drawing, +-5%; RV-HALO CAD is not public",
    "front_fixing": [855, 0, 660], "fixing_plinth": "22 mm faceted plinth on the chassis top (top at 638)",
    "pillar": {"from": [855, 0, 660], "to": [1040, 0, 842], "section": "teardrop 22 wide x 48 deep",
               "section_lod0": {"chord": 62.0, "width": 20.0, "r_te": 2.5, "n_le": 9, "n_line": 3, "n_te": 5,
                                "why": "W2 gate fix r1 (realism r1, major: a plain round tube beside the driver): a "
                                       "flatter aerofoil teardrop, chord 62 x 20 wide, R2.5 tail (C3.13 fairing b: "
                                       ">= 2); LOD1 / LOD2 keep the 48 x 22 section"}},
    "plinth_boot": {"z_bottom": 612.0, "z_deck": 630.0, "z_top": 672.0, "flare_mm": 16.0, "tail_mm": 30.0,
                    "levels": 8, "flare_exp": 2.2,
                    "why": "W2 gate fix r1 (realism r1, major 'halo front foot'): the 22 mm octagonal extrusion (a "
                           "blocky shoe) with the position-1 pod as a separate block beside it read as primitives. "
                           "LOD0: a faired boot grown out of the pillar - Z-level rings, each the pillar's own "
                           "horizontal cut offset outward on a concave law (0 at Z 672, where the boot's top lies on "
                           "the pillar and its cap is buried in it; 16 mm at the deck, ~636 there, the lowest ring "
                           "buried), the aft half stretched up to 30 mm so the position-1 pod sits on its tail "
                           "(p26/parts/halo.plinth_boot)"},
    "hoop_centreline": [[1010, 0, 846], [1080, -150, 852], [1155, -250, 853], [1300, -305, 832],
                        [1450, -320, 800], [1650, -322, 758]],
    "hoop_centreline_note": "wave 1 (D1): A unchanged up to X 1450 (the POV hoop: centreline top 853, outer top 879). "
                            "The rear leg is re-derived for the Z 695 mounting faces: W0 ran the tube at -13.5 deg to "
                            "(1838, 330, 700) with a box under it, so no flat Z 695 face existed and the block hung aft "
                            "of XC, where the Mid Chassis must stay under Z 680 (C3.7.3 a). Now (1650, 322, 758) -> "
                            "rear_leg bend -> a straight run at 35 deg cut by Z 695: the foot face spans X ~1723-1813 at "
                            "|Y| ~292-340, inside the tub rim (hidden), rear end within 30 mm of the 8869 estimate 1838",
    "rear_leg": {"bend_r": 200, "end_pitch_deg": 35, "foot_Y": -316, "arc_samples": 6,
                 "cut": "past the bend the tube runs straight along its end tangent and is cut by the plane "
                        "Z = rear_mount_face_Z: one flat mounting face per leg (C12.4.3)"},
    "tube_section": {"w": 48, "h": 52, "type": "rounded_rect r=18", "lod": "LOD1 / LOD2 (LOD0: fairing_section_lod0)"},
    "fairing_section_lod0": {"crown_w": 22, "chamfer_deg": 20, "r_bottom": 18, "r_side": 6, "r_crown": 4, "segs": [3, 2, 1],
                             "note": "48 x 52 tube with the fairing's faceted top: flat 22 mm crown, two 20 deg chamfers "
                                     "(fold palette), R4 crown folds, R6 side folds (C3.13 fairing b: convex R >= 2)"},
    "path_lod0": 48,
    "path_lod0_w2_r2": "W2 gate fix r2 (LOD0 budget, W7 78k): 56 -> 48 path points per half (~24 mm chords on the "
                       "hoop's R >= 400 bends) frees ~560 triangles for the AO split pass after the steering wheel, "
                       "the stay blades and the finer chassis shoulder",
    "fairing": {"type": "faceted top: flat crown + two 20 deg chamfers", "convex_r_min": 2, "join_fillet_max": 10},
    "rear_mount_face_Z": 695,
    "rear_mount_block": {"src": "cockpit:halo_mount", "bottom_Z": 585, "margin": 5, "outer_Y_max": 345, "max_X": 1826,
                         "edge_r": 3, "edge_segs": 1, "corner_r": 16, "corner_segs": 2,
                         "boss": {"style": "sleeve", "top_margin": 0.0, "draft": {"Z": 684, "offset": 5.0},
                                  "rear_stretch": 0.9, "max_X_low": 1902,
                                  "follow_leg": {"depth_mm": 9.0, "draft_levels": 4}, "soft_clip_r": 6.0,
                                  "w2_gate_fix_r2": "realism r2 (major 'halo rear feet': tube -> angular collar with a "
                                                    "crease ring -> a dented shoe with a sharp corner and a dark step "
                                                    "at its front edge): the sleeve starts ON the leg's cut outline "
                                                    "(top_margin 1 -> 0) and grows on a smoothstep over 4 draft levels; "
                                                    "its top 9 mm carry on along the leg's 35 deg run before turning "
                                                    "down (a knee, not a ring); the max_X clips are soft minima (R6), "
                                                    "not flat cuts with corners; the base goes 15 mm deeper (Z 600 -> "
                                                    "585) so its front edge is buried in the falling shoulder",
                                  "sleeve_note": "W2 (P-polish, realism r3 minor 'halo rear mounts' - still a block in "
                                                 "the r3 renders: a 218 x 96 mm rounded box under a 92 x 50 mm foot): "
                                                 "the boss is now a sleeve of the leg itself - each ring is the foot's "
                                                 "own cut outline (the leg's section on the Z 695 plane) offset "
                                                 "outward, 1 mm at the Z 695 face, 5 mm at Z 684, then an R30 concave "
                                                 "boot into the chassis shoulder; the aft side stretches aft 0.9 mm "
                                                 "per mm under Z 684 (only below Z 680 past X 1826, C3.7.3 a), the "
                                                 "outboard side flush with the tub wall. The leg reads as flaring into "
                                                 "the chassis; the Z 695 faces and the chassis tag (D1) are unchanged",
                                  "edge_r": 8, "edge_segs": 3, "draft_deg": 12, "rear_ramp_deg": 55,
                                  "levels_below": [680, 668], "boot": {"r": 30, "z_top": 676, "segs": 4},
                                  "levels_after_boot": [630],
                                  "gate_fix_r3_note": "realism r3 (minor 'halo rear mounts': a faceted block with sharp "
                                                      "edges on the shoulder, a CAD primitive): the boss's top edge "
                                                      "R4 -> R8 and plan corners R12 -> R16, and below Z 668 a fairing "
                                                      "boot - every face flares outward on an R18 concave arc into "
                                                      "the chassis shoulder (the boss stands 20-70 mm proud of it), "
                                                      "so the leg's foot blends into the chassis. The chassis retag "
                                                      "and the Z 695 faces (D1) are unchanged"},
                         "gate_fix_note": "W1 gate fix (realism r1, XC): the tub's rear corners fold down to the engine "
                                          "cover now (cockpit.form.rear_shoulder), so the block under each Z 695 face "
                                          "stands 20-70 mm proud of the shoulder under the rear of the foot. LOD0 builds "
                                          "it as a faired boss (p26/parts/halo.mount_block): R4 top edge, 12 deg draft "
                                          "forward and inboard, the rear face running down aft at 55 deg (under Z 680 "
                                          "aft of XC, C3.7.3 a), the outboard face flush with the tub side (|Y| 345, "
                                          "was 341 to stay buried), the foot buried to Z 600 (was 660)",
                         "note": "D1: the block under each Z 695 face is CHASSIS (part tag cockpit:halo_mount, node body, "
                                 "prow region), ahead of XC (C3.7.3 a: Z <= 680 aft of XC) and inside the tub's outer "
                                 "top edge (|Y| <= 341: the R20 edge is at Z 697.7 there, so the pad stays buried)"},
    "nodes": {"halo": "hoop + fairing (closed shell)", "halo_pillar": "centre pillar (closed shell)"},
    "occluder_pieces": ["pillarLower", "pillarUpper", "junction", "hoopFront", "hoopSide", "hoopRear", "hoopLeg"],
}
S["mirrors"] = {
    "housing_plan_rv": [[1000, 470], [1100, 470], [1180, 680], [1080, 680]], "Z_rv": [640, 720],
    "housing": {
        "Z": [643.5, 716.5], "inboard_Y": 471.5, "outboard_Y": 678.5, "rear_outboard_corner": [1178.5, 678.5],
        "Z_gate_fix_note": "W1 gate fix (realism r1, minor: the housings read as 78 mm pencil-case boxes round a 50 mm "
                           "glass): 78 -> 73 mm (Z 641-719 -> 643.5-716.5; the R6 edges leave a 61 mm flat rear face, "
                           "the glass + bezel need 59) and the leading-face chamfers 10 -> 14 mm tall, so the front "
                           "reads as a wedge. Not done: a cambered top / bottom (the Z-level loft's caps are flat and "
                           "the rear face must keep the glass flat), an aerofoil trailing edge behind the glass",
        "rear_corner_r": 6, "edge_r": 6,
        "leading_face": {"inboard_X": 1030, "outboard_X": 1090, "mid": [1041.6, 575], "mid_r": 300, "corner_r": 22},
        "chamfer": {"deg": 20, "h": 14, "fold_r": 6, "levels": 1},
        "nose": {"depth": 36.0, "power": 2.4, "levels_u": [0.3, 0.52, 0.68, 0.8, 0.88],
                 "why": "W2 gate fix r1 (realism r1, major 'mirrors': chamfered rectangular boxes with flat tops): the "
                        "leading face is a streamlined nose in side view (superellipse, p 2.4) rolling 36 mm back into "
                        "the top and bottom faces - the fold-palette chamfers are dropped here; the rear face (glass, "
                        "bezel), the plan and the RV fit are unchanged (the nose only recedes)"},
        "segs": {"lod0": {"rear": 2, "front": 2, "mid": 3, "divs": [2, 0, 0, 0, 0], "edge": 2},
                 "lod1": {"rear": 0, "front": 1, "mid": 0, "divs": 0},
                 "lod2": {"rear": 0, "front": 0, "mid": 0, "divs": 0}},
        "why": "wave 1 (D3, review m7): the rear face is parallel to the glass (26 deg; W0 followed the RV's 20.9 deg "
               "edge, which buried the glass's inboard end 13 mm deep: 24 % of it hidden at 15 deg head yaw); end faces "
               "on the RV's Y 470 / 680 edges (1.5 mm inside), the leading face one convex curve touching the RV's front "
               "edge at Y 575 (R300 between two R22 corners), 20 deg chamfers top and bottom on the leading face with an "
               "R6 fold, every top / bottom edge R6. Encloses the lateral light on the outboard face (C3.7.6 b, c).",
    },
    "glass": {"w": 200, "h": 50, "corner_r": 8, "convex_R": 1000, "inboard_normal_deg_to_X": 26, "recess": 4, "frame": 10,
              "offset_t": -3.0, "offset_z": 0.0,
              "convex_R_note": "wave 1: 450 -> 1000 (C14.2: >= 400). R450 bulged 11.9 mm, so a glass recessed 4 mm at its "
                               "edge stood 8 mm proud of its frame; R1000 (5.3 mm) sits in the bezel",
              "offset_note": "D3: centred on the flat part of the rear face (the R6 corners take 3.8 / 9.6 mm at the "
                             "inboard / outboard ends)"},
    "bezel": {"width": 4, "height": 4.5, "clearance": 0.5, "corner_segs": 2,
              "note": "raised frame (closed ring on the rear face): the glass edge sits recess = 4 mm below its top"},
    "housing_style": "rounded leading face (plan: one convex curve), 20 deg top/bottom chamfers, R6 edges; "
                     "encloses RV-LATERAL-SAFETY-LIGHT with its outer face coincident (C3.7.6 b,c)",
    "lateral_light": {"face": "outboard end (Y 678.5)", "size": [60, 10], "light_id": [4, 5], "x_offset": 2.0},
    "inner_stay": {"from": [1040, 260, 612], "to": [1040, 480, 648], "chord": 60, "thick": 10,
                   "lod": "from / to / chord / thick: the W0 blade (LOD1 / LOD2); blade: LOD0",
                   "blade": {"chord": 64, "chord_tip": 46, "turn_Y": [472, 490], "thick": 10, "incidence_deg": 12,
                             "foil_pts": 8, "stations": 20,
                             "path": [[1068.5, 250, 607.41], [1068.5, 360, 607.41], [1068.5, 472, 607.41],
                                      [1067, 479, 609.5], [1063.5, 484.5, 616], [1060.5, 488, 628], [1058.5, 489.5, 644],
                                      [1058, 490.5, 660]],
                             "turn_w1i_note": "W1 integration (D4 at the framing study's R1): with the cowl top on Z 600 "
                                              "the last sub-3 m road rays (2.994 m, 8 px at 1920x1080) passed under "
                                              "the blade's turn at Y 480-490; the straight run now goes 4 mm further "
                                              "(Y 468 -> 472) and the turn ends at Y 490.5 (surface <= Y 499.5, inside "
                                              "RV-MIRROR-ISTAY's |Y| <= 500; +7 mm put 58 samples outside it). Probe "
                                              "(1280 px): 6 -> 3 rays, all 2.997-2.999 m.",
                             "path_note": "mid-chord line; its Z on the straight run puts the trailing edge's lowest "
                                          "point at Z 600.0 = the RV floor (607.41 - 32 sin 12 - 0.75 cos 12)",
                             "why": "D4: the road showed through the gap between the W0 stay (lower edge ~Z 631 at Y 410) "
                                    "and the inlet-cowl lip. The mid-chord line sits so the trailing edge runs along "
                                    "RV-MIRROR-ISTAY's rear face (X 1100) ON its floor (Z 600) from the chassis to "
                                    "Y 468, pitched 12 deg nose-up: from the eye its lower silhouette IS that edge, so "
                                    "every sight line passing X 1100 above Z 600 is blocked. Outboard the blade sweeps "
                                    "forward and turns up into the housing's underside (inside the housing's depth at "
                                    "Y 484, so no stub shows behind the glass). Rays under Z 600 at X 1100 cannot be "
                                    "blocked inside the RV (report: the cowl lip)."}},
    "rear_stay": {"from": [1120, 590, 648], "via": [[1215, 596, 614], [1290, 599, 566]], "to": [1335, 600, 528],
                  "thick_Y": 8, "height_Z": 40,
                  "section": "blade",
                  "via_w3_pack": "realism check after the W3 polish (major 'the dived rear stay runs THROUGH the inlet "
                                 "cowl's top-outboard lip': 34 stay x cowl triangle pairs at X 1134-1244): the stay "
                                 "keeps the W2 high line over the cowl (from -> via, ~22 deg) and dives only aft of the "
                                 "lip (via -> to, ~41 deg), one PCHIP curve through two via points over 8 stations "
                                 "(mirrors._stay_path_via; one via over 6 stations turned 12.8 deg at one station: a "
                                 "visible dogleg in the close-ups; now <= 6.9 deg per station). Probe: 0 stay x cowl "
                                 "pairs, >= 5.8 mm clearance to the cowl until the foot lands on the sidepod top at X "
                                 "~1296, end cap buried, X-plane section <= 46.3 x 8.4 (C3.7.6 h < 50 x < 10); LOD1 / "
                                 "LOD2 follow from -> vias -> end unsmoothed",
                  "to_w3_polish": "realism r3 major ('mirror stay: a plank with a square-cut end plugged into the "
                                  "sidepod'): with 'to' at (1340, 600, 560) the end cap (12 % past 'to') stood "
                                  "~14 mm out of the sidepod top at X ~1365 (top Z ~550 against the surface's "
                                  "537): a square end face. 'to' moves to (1335, 600, 530): the blade dives at "
                                  "~29 deg (was 22) and its flared foot runs into the sidepod, the cap ~5 mm under "
                                  "the surface; still inside RV-MIRROR-RSTAY (X <= 1380 incl. the tilted chord, "
                                  "Z >= 450) and < 50 x < 10 in any X-plane (~45 x 9.2 at the foot)",
                  "taper": {"stations": 8, "chord_from": 30, "chord_to": 22, "foot": {"len_frac": 0.3, "scale": 1.6},
                            "why": "W2 gate fix r2 (realism r2, major: the stay read as a thick flat plank with a "
                                   "square end on the sidepod top): a slimmer blade (40 -> 30 -> 22 mm chord along Z, "
                                   "8 mm thick) that flares x1.6 into a fillet-like foot over the last 30 % of its "
                                   "run before the body (C3.7.6 h: < 10 x < 50 in any X-plane - the foot's extra "
                                   "thickness is capped at x1.15 = 9.2 mm)"},
                  "section_note": "W1 gate fix (realism r1): a slim symmetric aerofoil section (40 along Z, 8 along Y) "
                                  "instead of a rounded bar",
                  "from_note": "wave 1: (1130, 590, 640) -> (1120, 590, 648), deeper into the new housing (its rear face "
                               "is at X 1135 at Y 590)",
                  "to_note": "W0-D: X 1350 -> 1340. RV-MIRROR-RSTAY (App. C2 33.7) ends at XC - 450 = X 1380; the stay "
                             "(end buried 12 % past 'to', 40 mm section tilted 20 deg) reached X 1383"},
    "pov_fact": "W0: at 86 deg 16:9 the right housing's inner-front corner projects to (92%, 56%); the glass is out of frame "
                "(~51-55 deg off-axis) until ~15 deg head yaw.",
}


# ------------------------------------------------------------------ W0-D halo decision package (variants, NOT the design)
# `python make_design.py --variant <name> --out <file>` writes the design with one variant applied to <file>; the base
# design is unchanged. Wave-1 lead decision D1: keep A (the sections above: tube centreline 853, outer top 879), so
# neither variant is folded in. They stay so the W0-D decision sheet (B, C) can be rebuilt from git.
def _variant_halo_fia853(V):
    """The halo moved onto the FIA 8869 estimate: top OUTER surface Z 853 at X 1155 (the design has the tube CENTRELINE
    at 853, so its outer top is at 879). The hoop and the pillar top drop 26 mm up to X 1155, blending to 0 at the rear
    mounting (X 1838, unchanged), the front fixing is unchanged."""
    dz = -0.5 * V["halo"]["tube_section"]["h"]
    x_end = V["halo"]["hoop_centreline"][-1][0]  # wave 1: the rear leg starts here (W0: the rear mount at X 1838)

    def drop(x):
        return dz if x <= 1155 else dz * max(0.0, (x_end - x) / (x_end - 1155))

    V["halo"]["hoop_centreline"] = [[x, y, round(z + drop(x), 1)] for x, y, z in V["halo"]["hoop_centreline"]]
    px, py, pz = V["halo"]["pillar"]["to"]
    V["halo"]["pillar"]["to"] = [px, py, round(pz + drop(px), 1)]
    V["variant"] = {"name": "halo_fia853", "what": _variant_halo_fia853.__doc__}


def _variant_halo_fia853_eye_down20(V):
    """halo_fia853 plus the design eye (and the helmet with it) 20 mm lower: Z 705 -> 685. Shows how far an eye change
    moves the hoop band (review W0-C M4 option c)."""
    _variant_halo_fia853(V)
    h = V["cockpit"]["helmet"]
    ex, ey, ez = h["eye"]
    h["eye"] = [ex, ey, ez - 20]
    h["top_Z_max"] = h["top_Z_max"] - 20
    V["variant"] = {"name": "halo_fia853_eye_down20", "what": _variant_halo_fia853_eye_down20.__doc__}


VARIANTS = {"halo_fia853": _variant_halo_fia853, "halo_fia853_eye_down20": _variant_halo_fia853_eye_down20}
