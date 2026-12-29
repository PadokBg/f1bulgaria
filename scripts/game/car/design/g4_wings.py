"""G4 wings sections of p26_design.json: the front wing (elements, active flap, endplates, footplates, pylons) and the
rear wing (stack, active flap, endplates, pylons, brace).

Built by the parts front_wing and rear_wing (scripts/game/car/p26/parts).
Units: FIA car frame, mm. Composed by make_design.py.
"""

S = {}

S["front_wing"] = {
    "span_half": 675,
    "le_line": {"Y": [0, 100, 700], "X": [-1250, -1250, -1025], "rule": "RS-FW-SECTION plane X = -1250 + 0.375 (Y - 100)",
                "blend_r": 500.0, "tip_setback": {"mm": 10, "from_Y": 575},
                "tip_setback_note": "W1: el1's LE eases 10 mm back from the plane over Y 575 -> 675 (smoothstep; the chord "
                                    "shrinks, the TE and the flaps stay put) so the tip LE sits inside the endplate's "
                                    "full-thickness front (X -1033; C3.10.9). The RS-FW-PROFILES coverage starts at X -1000 "
                                    "at Y 675",
                "blend_note": "W0-D (C3.10.1 l: the rearmost points of the Y-sections, projected on Z = 0, must form ONE "
                              "tangent-continuous curve with R >= 200): el1's LE follows the plane with the Y 100 corner "
                              "rounded by an R500 plan arc (Y 9.3 -> 184.9, at most 2.0 mm behind the plane, so still "
                              "inside RV-FW-PROFILES). With the sharp corner the trailing-edge curve kinked 19 deg at Y 69"},
    "flap_aoa_scale": {"centre_Y_end": 250, "tip_Y_start": 475,
                       "note": "W0-D (C3.10.1 l): el2 / el3 AoA scale. Under the Z 200 centre ceiling and the falling tip "
                               "ceiling the stack must flatten (solved: s 0.75 at Y 0 back to 1 by Y ~80; 0.93 at Y 675 "
                               "from Y ~640). Those short ramps bent the trailing-edge line at R ~80, so s is ramped with "
                               "smoothsteps over Y 0 -> 250 and 475 -> 675 instead (never above the solved value; checked on "
                               "a 20 mm grid). The flap pieces get <= 20 mm stations where the TE curve bends (inside Y 220, "
                               "outboard of Y 500), moving-flap rings lie in planes normal to the Primary Axis and the tip "
                               "rings turn from that normal to +Y. W1: LOD0 stations are error-driven (lod0), and the centre "
                               "pieces' rings turn from Y-sections to the A plane the same way"},
    "te_limit": {"Y": [0, 440, 675], "X": [-750, -475, -475]},
    "lower_bound_Z": {"Y": [0, 100, 675], "Z": [60, 60, 115]},
    "el1_floor_blend": {"half_width": 60,
                        "note": "W1: el1's lowest point follows the RV-FW-PROFILES floor + 3, but the floor's Y 100 kink (flat "
                                "centre -> 55 mm dihedral) put a crease across the main plane; a tangent parabola over Y 40-160 "
                                "replaces it, lying on or above the floor (1.4 mm above it at Y 100), so el1 stays in the RV"},
    "lod0": {"pts": [12, 10, 10], "max_step": 75, "tol": 0.45, "te_tol": 0.22, "grid": 5, "plate_max_edge": 80,
             "footplate_max_edge": 110,
             "w2_budget_note": "W2 (P-polish, lead decision W7: reclaim LOD0 triangles from the front wing for the AO "
                               "edge splits): points per airfoil surface 14 / 12 / 12 -> 12 / 10 / 10, span tolerance "
                               "0.3 -> 0.45 mm, el3 trailing-edge tolerance 0.2 -> 0.22 mm (0.3 left the TE plan polyline "
                               "at circumradius 190 < 200 over 15 mm, C3.10.1 l, tests/test_wings): 10,274 -> 8,954 "
                               "triangles (the endplate, footplates and fillets keep their AO grids; the stack is still "
                               "solved at 24 points)",
             "note": "W1 LOD0 tessellation: points per airfoil surface (el1, el2, el3; the stack is solved at 24 for every LOD). "
                     "Span stations are error-driven: the longest steps (<= max_step, the AO edge limit) whose straight loft "
                     "stays within tol mm of the true section at every 5 mm; el3's trailing edge - the rearmost points whose "
                     "plan curve C3.10.1 l wants tangent-continuous with R >= 200 (validator: circumradius over 15 mm "
                     "neighbours) - within te_tol, which keeps the kink at a station under ~3 deg where the curve bends "
                     "(R ~430 inside Y 200). W0-D used 16 points and fixed 20 mm stations (13,482 triangles)."},
    "upper_bound_Z": {"Y": [0, 400, 675], "Z": [200, 300, 275]},
    "elements": [
        {"id": "el1_main", "chord": [250, 230], "camber": 0.06, "thickness": 0.08, "aoa_deg": 4, "span": [0, 675], "moves": False},
        {"id": "el2", "chord": [150, 160], "camber": 0.08, "thickness": 0.07, "aoa_deg": 16, "slot": 8, "overlap": 12,
         "span": [0, 675], "moves": True,
         "chord_bulge": {"mm": 8, "Y": [120, 380, 440, 660], "end": 0.3},
         "aoa_twist": {"deg": 2, "Y": [120, 380, 440, 660], "end": 0.15}},
        {"id": "el3", "chord": [100, 112], "camber": 0.10, "thickness": 0.07, "aoa_deg": 30, "slot": 8, "overlap": 10,
         "span": [0, 675], "moves": True,
         "chord_bulge": {"mm": 30, "Y": [120, 380, 440, 660], "end": 0.3},
         "aoa_twist": {"deg": 5, "Y": [120, 380, 440, 660], "end": 0.15}},
    ],
    "flap_form_note": "W1 gate fix (realism panel r1, major: near-constant-chord flaps on one straight dihedral read as a "
                      "venetian blind of flat planks). Inside RV-FW-PROFILES (both modes) and C3.10.1 l (the rearmost "
                      "points one tangent-continuous curve, R >= 200): el3 grows 30 mm and el2 8 mm over Y 120 -> 380 "
                      "(p26/parts/front_wing.span_law: smoothstep up, held to Y 440, easing to 30 % at the tip at Y 660) and "
                      "both twist up (el3 +5, el2 +2 deg; 15 % at the tip), so the flap stack grows and steepens over the "
                      "mid-span and its trailing edge bows back in plan (el3 TE X -664 -> -639 at Y 440). Searched "
                      "(scratch search_fw*.py): stronger or further-outboard laws put the Corner-Mode stack over the RV "
                      "ceiling (5 mm margin) at Y 470-500 or bent the TE curve under R 200 (min R now 246, was 432). The "
                      "panel's 'twist up toward Y 500-640' is not possible: the stack top is within 3-12 mm of the "
                      "ceiling (275 at Y 675) there, and the tip AoA scale falls 0.95 -> 0.87 to hold it. Not done: "
                      "flap / endplate junction fillets (the tips end 1 mm inside the endplate; a flare would cross the "
                      "tip ceiling) and an outboard-curved endplate TE (RV-FWEP-BODY leaves 4 mm to Y 680)",
    "flap_span_note": "W0-C: el2 / el3 now run the full span 0 -> 675 (they were Y 150 -> 672). C3.10.1 b allows up to "
                      "three simply connected volumes (split flaps made five) and d wants RS-FW-PROFILES (min_planform_RS: "
                      "X -1225..-850 at Y 0) fully obscured from above (el1 alone left 12 % uncovered). The FW Primary "
                      "Flap (the moving portion, C3.10.10 a/h) lies between the Primary Rotation Surfaces: planes normal to "
                      "the Primary Axis through Points A and B (el2 splits near Y 140 / 640, el3 near Y 80 / 565 - the "
                      "planes are swept by the axis angle). Centre and tip portions are fixed. The nose underside arches "
                      "over the fixed centre portion (nose_chassis.underside_note).",
    "chord_note": "W0-C: el2 170 -> 150 and el3 120 -> 112 -> 100 at the centreline (linear to the tip values, which are "
                  "unchanged): the RV-FW-PROFILES rear limit is a chevron, X -750 at Y 0 swept back to -475 at Y 440, and "
                  "the centre stack (flattened under the Z 200 ceiling) ended at X -741.",
    "hinge": {"A_Y": 145, "B_Y": 620,
              "A_Y_note": "W0-C: Y 150 -> 145. C3.10.10 f wants Point A inboard of Y 150 (and d i inside the flap)",
              "B_Y_note": "W0-C: Y 640 -> 620. The Primary Flap ends on the rotation plane through B, which reaches ~5 mm "
                          "outboard of B at el2's leading edge; at 640 the moving flap would cut into the endplate (inner "
                          "face Y 635). Outboard of the plane el2 / el3 are fixed and join the endplate (C3.10.10 g: "
                          "B within Y 475-675)",
              "rule": "Primary Axis through Point A (Y 145) and Point B (Y 640), each 15 mm behind the el2 leading edge "
                      "along the chord, inside el2 (C3.10.10 d,f,g); rotation-surface normal <= 30 deg to Y (j)",
              "indicative_A": [-984, 150, 120], "indicative_B": [-815, 640, 165],
              "axis_to_Y_deg_indicative": 19.7, "derived_by": "generator from the built el2; written to extras"},
    "straight_mode_rad": -0.21, "transition_s": 0.35,
    "straight_mode_rule": "flaps stay inside RV-FW-PROFILES in BOTH modes (C3.10.10 s i) - hard gate",
    "endplate": {
        "Y": 671, "thick": 10, "lean_out_deg": 0, "front_X": -1033, "bottom": "joins the inner footplate",
        "front_X_note": "W1: -1000 -> -1033. el1's tip leading edge (X -1034.4 at Y 675, on RS-FW-SECTION) stood 34 mm proud of "
                        "the endplate's front edge. The plate's full-round front edge (Y 671) is now 2.9 mm behind "
                        "RS-FW-SECTION (X -1035.9 there), el1's tip LE is set back to X -1024.4 inside it (le_line."
                        "tip_setback), and the front-top corner (-1033, 250) is 7 mm under the RV-FWEP-BODY 23.5 plane "
                        "(257.1 at X -1033)",
        "Y_note": "W0-D: Y 640 leaning out 4 deg -> Y 671 vertical (faces 666 / 676). C3.10.9: Front Wing Profiles outboard "
                  "of the Front Wing Endplate are discarded, and the profiles are defined out to Y 675 (C3.10.1 d needs "
                  "RS-FW-PROFILES covered to 675): at Y 640 the element tips stood 10-35 mm proud of the endplate's outer "
                  "face. Now every tip ends 1 mm inside the plate (RV-FWEP-BODY: Y 575-680)",
        "top_edge": {"rule": "Z <= 250 + 0.4167 (X + 1050) - 5 (RV-FWEP-BODY 23.5 plane) and <= 370",
                     "points_XZ": [[-1033, 250], [-750, 370], [-470, 370]],
                     "knee_note": "the knee (-750, 370) stays index 1 (precheck and the POV knee rules read it there)"},
        "trailing_edge": "follows the Ø925 tyre-clearance cylinder about [0, 360] with 8 mm clearance: "
                         "(-470, 370) -> (-450, 225) -> (-376, 80)",
        "must_cover_RS_FWEP_SIDE_from_inboard": [[-950, 80], [-975, 175], [-625, 350], [-475, 350], [-460, 225], [-400, 80]],
        "corner_r": 12, "join_fillet_max": 10, "edge_r": 5.0, "te_points": 6,
        "corner_radii": {"front_bottom": 12, "rear_bottom": 12, "rear_top": 12, "knee": 30, "front_top": 40},
        "corner_note": "W1 LOD0: the side-profile corners at mid-thickness (a rounded plate: every edge a full R5 round, both "
                       "faces gridded <= 80 mm for the AO bake). knee R30 moves the visible knee point < 1 px in the POV; "
                       "front_top R40 softens the leading corner",
        "edge_note": "W0-D (C3.10.2 c: Endplate Body surfaces, convex R >= 5): the 10 mm blade's edges are a full R5 "
                     "round (they were R3.2)",
    },
    "inner_footplate": {"Y": [640, 750], "Z": [80, 92], "X": ["RS-FW-SECTION plane + 2", "tyre cylinder - 1 at Z 92"],
                        "edge_r": 6.0, "corner_r": 12.0, "corner_segs": 2, "X_rear": -396, "corner_r_joint": 8.0,
                        "corner_r_joint_w2_r2": "realism r2 (major 'footplate joint': a notch, a seam segment and a "
                                                "chevron step where the plates meet at Y 750): the plan corners AT the "
                                                "joint R12 -> R8 on both plates (outer_footplate.blend.inboard_r too; "
                                                "R5 measured 3.65 on its 2-segment arc, REG.FW.FOOTPLATE_RADII >= 5), "
                                                "so the notch between the two R-corners shrinks from ~12 to ~8 mm and "
                                                "the seam filler only shows as a short round; one blended plate is "
                                                "still open (geometry rewrite)",
                        "X_rear_note": "W1: the rear face stays where W0-D had it (X -395, the tyre cylinder + 1 at Z 118): "
                                       "cut 1 mm outside the cylinder at the new top Z 92 (X -378) the plate met the front "
                                       "tyre at 0.667 rad steer and -25 mm heave (STEER.FRONT)",
                        "note": "W1: a 12 mm plate (was a 38 mm block over Y 560-750, Z 80-118: the 'brick' of the W0 renders). "
                                "It carries the endplate foot and covers RS-FWEP-TOP between the endplate (Y 676) and the "
                                "outer footplate (Y 750); inboard of Y 640 it only hid under el1's tip"},
    "outer_footplate": {"Y": [750, 898], "Z": [80, 158], "mid_Z": [86, 150], "thick": 12, "corner_r": 12.0, "corner_segs": 4,
                        "corner_note": "W1: plan corners R12 at mid-thickness: with the R6 full-round edge the corner is "
                                       "a torus whose inner radius is 12 - 6 = 6 (C3.10.3 d: no radius under 5 anywhere; "
                                       "R8 gave 2)",
                        "plan_front_edge": [[-1002, 750], [-875, 898]],
                        "shape_note": "W1: a 12 mm plate swept up outboard: its mid-surface is the plane through Z 86 at Y 750 "
                                      "(level with the inner footplate) and Z 150 at the tip (23 deg), thickness normal to "
                                      "that plane, so the full-round edges are true R6 and no surface is concave (C3.10.3 d, "
                                      "e). Z 80-158 is its envelope (RV-FWEP-OFP Z 75-170). It was a 68 mm slab over Z "
                                      "100-168. The inboard edge starts 1 mm outboard of Y 750 so the tilted round stays in "
                                      "the RV; the rear face is 1 mm outside the tyre cylinder at the plate's top (X -417)",
                        "plan_front_edge_note": "W0-D: was the line (-1000, 670) -> (-875, 898), i.e. X -956 at the inboard "
                                                "edge Y 750; with every plan corner rounded (C3.10.3 d) that acute inboard-"
                                                "front corner left a sliver of RS-FWEP-TOP uncovered where the inner "
                                                "footplate stops (Y 750). The edge now starts at X -1002 (4 mm behind "
                                                "RS-FW-SECTION there), so the corner sits 46 mm ahead of the RS",
                        "X_rear": -425, "tip": "20 deg chamfer", "overlaps_inner_Z": [100, 118], "edge_r": 6.0,
                        "X_rear_plate": -421,
                        "X_rear_plate_note": "W1: the W0-D rear face (the tyre cylinder + 1 at Z 168) is kept for the "
                                             "steered-tyre clearance; RS-FWEP-TOP ends at X -425",
                        "edge_note": "W0-D (C3.10.3 d: Outboard Footplate surfaces, NO radius under 5): every edge of the "
                                     "slab is rounded R6 and its plan corners R8 (it was a square-edged slab)",
                        "blend": {
                            "flat_b": 15.0, "bend_r": 150.0, "bend_deg": 28.0, "bend_steps": 4,
                            "front": "RS-FW-SECTION + 2 (the inner footplate's front line, continued)",
                            "rear_X": [-396.0, -421.0], "toe_r": 60.0, "toe_segs": 5, "tip_rear_r": 12.0,
                            "inboard_r": 8.0, "b_step": 40.0,
                            "butt_joint": True,
                            "butt_joint_w2_gate_fix_r3": "realism r3 (major 'footplate joint', the third round): the "
                                                         "two plates met at Y 750 with their own rounded edges and plan "
                                                         "corners, and a filler sleeve of another section between them "
                                                         "read as a pipe coupling (a notch, a sleeve, a torn edge). The "
                                                         "plates are now BUTT-JOINED: both are cut square at Y 750 "
                                                         "(_wing.rounded_plate square_edges) with the same 12 mm full-"
                                                         "round section, the same front line and the same rear X there, "
                                                         "so their rounded front / rear edges run on through the joint "
                                                         "as one sweep; the outer plate starts exactly at Y 750 (inside "
                                                         "RV-FWEP-OFP), the inner ends there (RV-FWEP-IFP), and the seam "
                                                         "filler is gone (its row stays as data)",
                            "seam": {"Y": [738.0, 762.0], "inset": 0.04, "round_segs": 6, "step_mm": 3.0,
                                     "gate_fix_w2_r1": "realism r1 (major: a dark gap, an end cap and a step where the "
                                                       "footplate edge crosses Y 750): rings every 3 mm (the notch "
                                                       "gets its own baked AO instead of the buried ends'), inset "
                                                       "0.1 -> 0.04 mm (flush with the plates' R6 full-round edge)"},
                            "fillet": {"r": 10.0, "X": [-1022.0, -402.0], "taper": 60.0, "stations": 4, "arc_segs": 3},
                            "budget_note": "LOD0 cost ~ +700 triangles over the W1 flat plates (the seam is one "
                                           "14-point stadium loft across Y 738-762, the fillets 5-point rings on 6 "
                                           "stations)",
                            "why": "W1 gate fix r1 (originality panel, major: the square footplate - a flat rectangle "
                                   "under a right-angled endplate foot beside a separate tilted plank with a notch between "
                                   "them - read as a stock L). One blended footplate, still two components in their own "
                                   "RVs: the outer footplate's mid-surface leaves the inner one LEVEL (Z 86, flat for "
                                   "flat_b) and turns up through an R150 bend of 28 deg (convex from below, concave R >= 50 "
                                   "only inboard of Y 825: C3.10.4 d-f) to the tip; its plan front edge continues the "
                                   "inner footplate's (RS-FW-SECTION + 2) to the tip, whose front-outboard corner is an "
                                   "R60 toe; its rear edge runs from the inner plate's X -396 at Y 750 to -421 at the tip "
                                   "(RS-FWEP-TOP still ends at -425). The two plates are combined (C3.10.6: Trim and "
                                   "Combination, one simply connected volume) by a seam piece over Y 738-762 that fills the "
                                   "groove their full-round edges left at Y 750, and the endplate foot gets R10 fillets on "
                                   "both faces (C3.10.6: fillets <= 10 between the components), tapered to nothing at "
                                   "both ends. LOD1 / LOD2 keep the W1 flat plates."}},
    "must_cover_RS_FWEP_TOP_from_above": [[-875, 895], [-425, 895], [-425, 670], [-1000, 670]],
    "pylons": {"Y": 100, "thick": 20, "X": [-1200, -1035], "rake_fwd_deg": 20, "Z_top": 150, "X_min": -1195, "r_te": 3.0,
               "section_note": "W1 LOD0: streamlined blades (a 20 mm round nose tapering to an R3 tail, section.teardrop_ring) "
                               "whose foot follows el1's mean line - buried at every X instead of floating over el1's surface "
                               "near its leading edge; LOD1 keeps the flat plates",
               "X_note": "W0-C: -1180/-960 -> -1200/-1035: el2 now spans the centre (LE ~X -1016 at Y 100), the pylons "
                         "stay ahead of it (RV-FW-PYLON X -1200..-950)"},
    "tyre_clearance_cylinder": {"centre_XZ": [0, 360], "d": 925},
    "removed_in_1_1": "v1.0 'top plate' Z158-172 over Y645-900 (in no volume between Y680 and 750, 2 mm over the OFP ceiling)",
}

S["rear_wing"] = {
    "volume": {"X": [3565, 4030], "Z": [725, 880], "Z_min_tip": 785, "half_span": 575,
               "lower_plane": "Z = 725 + 60 (Y - 150) / 425 for Y >= 150"},
    "el1_floor_blend": {"half_width": 70,
                        "note": "W1: el1's lowest point follows the RV floor + 3; the floor's Y 150 kink is replaced by a "
                                "tangent parabola over Y 80-220 on or above it (1.2 mm above at Y 150): the main plane had a "
                                "crease there"},
    "aoa_scale": {"blend": 0.1, "safety_mm": 0.3, "table_step": 0.0125,
                  "note": "W1: s(Y) scales all three AoAs so the Corner-Mode top stays <= 880 - 15. The stack height H(s) "
                          "does not depend on Y (constant chords; the stack only rises with the floor), so it is tabulated once "
                          "and s(Y) = H^-1(room(Y) - safety_mm), joined to s = 1 by a smooth minimum of width `blend` (never "
                          "above either). W0 bisected s per station: a kink where s left 1, a kink at the floor corner and "
                          "12-iteration solves at every station of every LOD (the 28 s LOD0 of W0-D). Every station is "
                          "still checked against the ceiling"},
    "lod0": {"pts": [12, 12, 12], "max_step": 75, "tol": 0.3, "grid": 5,
             "endplate": {"columns": 5, "end_segs": 6, "n_bend": 4, "max_dz": 75, "panel_blend_Z": [650, 700]},
             "note": "W1 LOD0 tessellation: points per surface (el1, el2, el3), error-driven span stations (tol mm, <= "
                     "max_step), endplate rings: `columns` face points, `end_segs` segments round each full-round edge, "
                     "`n_bend` per R110 bend"},
    "elements": [
        {"id": "el1_main", "le": [3570, 728], "chord": 230, "aoa_deg": 3, "camber": 0.03, "camber_pos": 0.30,
         "thickness": 0.09, "flat_aft": [0.70, 7.0], "flat_aft_tangent": True, "lower_Z_tips": 788, "moves": False,
         "flat_aft_note": "W1: the 7 deg flat starts where the NACA lower surface reaches 7 deg (tangent, ~0.6 chord) "
                          "instead of at 0.70, where the surface is already at 9.7 deg: the old junction was a concave "
                          "crease along the underside (C3.11.1 e)",
         "rule": "flat underside over the last 30% chord at 7 deg: lower-surface tangent within 40 mm of the TE <= 10 deg "
                 "to X (C3.11.1 d); 'le' Z = lowest point of the section (floor 725 + 3)"},
        {"id": "el2", "le": [3775, 766], "chord": 155, "aoa_deg": 14, "camber": 0.08, "thickness": 0.08,
         "slot": 10, "overlap": 25, "moves": True, "span": [-532.5, 532.5]},
        {"id": "el3", "le": [3905, 816], "chord": 110, "aoa_deg": 24, "camber": 0.09, "thickness": 0.08,
         "slot": 10, "overlap": 20, "moves": True, "span": [-532.5, 532.5]},
    ],
    "flap_split_note": "W0-D: the RW Flap / fixed-tip split moves from a 5 mm gap (flap to 530, stubs from 535) to one plane "
                       "at Y 532.5 where the flap and the stub touch in Corner Mode. C3.11.1 b allows up to three simply "
                       "connected volumes (the gap made el2 and el3 three volumes each); C3.11.7 a only requires the flap to "
                       "include every volume inboard of 530 and exclude every volume outboard of 535",
    "stack_note": "v1.0 (7/22/38 deg, 230/170/130) needed ~206 mm of Z inside a 155 mm volume; this stack (inverted slots, flap above-behind) spans Z 728-861 and X 3570-4006 in Corner Mode (regs_check.py). 'le' of el2/el3 = camber-line LE",
    "fixed_tips_Y": [532.5, 575],
    "hinge": {"axis": "Y", "X": 3915, "Z": 830,
              "rule": "C3.11.7 b: Y-aligned; in Corner Mode inside RV-RW-PROFILES; at Y 50 between the mid-point (~3891) "
                      "and the rearmost point (~4010) of RW Flap = el2 + el3; obscured from below by the flap"},
    "straight_mode_rad": -0.42, "transition_s": 0.35,
    "straight_mode_effect": "-0.42 rad (24.1 deg) lays el3 flat (0 deg; el2 -10) and opens the slot: the near-flat "
                            "open flap of a real Straight Mode",
    "straight_mode_w2_5": "step 7 W2.5 (cars-08 / R12): -0.31 -> -0.42 ('about -0.45' in the roadmap). From the live "
                          "chase at >= 55 m/s (W1.1 re-shoot, step7/w1/cam/sheets/aero-chase-open-vs-closed.jpg) the "
                          "-0.31 open / closed difference was a 2-4 px band at 1920 wide; from the live chase framing "
                          "-0.42 changes 27-31 % more rear-wing pixels than -0.31 (-0.45: 34-35 %), and -0.42 is the "
                          "largest angle that keeps Straight Mode inside RV-RW-PROFILES (REG.RW.PROFILES_RV_STRAIGHT: "
                          "-0.45 put the flap tip's leading edge 3.1 mm over the Z 880 ceiling at Y 532, a new soft "
                          "WARN). Presentation only (carAero.js: the sim never reads it); one angle per flap for every "
                          "LOD (extras.aero.rwFlap.straight, a GLSL constant of the corner patch: no new program)",
    "straight_mode_rule": "C3.11.7 g ii exempts Straight Mode from C3.11.1 (the RV); we still keep it inside X <= 4030 and "
                          "Z <= 880 for a clean silhouette (soft gate, warn only)",
    "corner_mode_top_margin": 15,
    "endplate": {
        "thick": 12, "section_Y": {"lower": [354, 366], "upper": [549, 561]}, "knee_Z": [400, 690],
        "side_profile_XZ": [[3565, 875], [4145, 875], [4030, 305], [3775, 305], [3565, 690]], "corner_r": 12,
        "corner_radii": {"top_front": 70, "top_rear": 8, "bottom_rear": 12, "bottom_front": 3, "front_knee": 40},
        "corner_note": "W1 LOD0 (the side-profile corners, in profile order): top_front R70 stays outside the RS-RWEP chamfer "
                       "(3565, 800) -> (3650, 870) (3.9 mm at its lower tangent point); top_rear R8 and bottom_front R3 keep "
                       "the RS corners (4140, 870) and (3775, 310) covered (5 mm inside the profile); front_knee R40 starts "
                       "at Z 700.3, above the RS corner (3565, 700). The plate is full-round on every edge (R6) and 0.5 mm "
                       "proud of the profile",
        "panel_loops": {"X": [3680, 4020], "Z": [745, 835],
                        "note": "the padok.bg mark panel of p26/parts/marks.py (X 3850 +- 170, Z 790 +- 45, outer faces): the "
                                "LOD0 endplate has edge loops exactly on it, so the panel's faces form a clean rectangle"},
        "bend_r_centre": 110.0,
        "bend_note": "W0-D (C3.11.2 d: Endplate Body surfaces, no concave radius under 100): the dog-leg's two bends "
                     "(Z 400 and 690) are R110 arcs on the plate's centre line; the faces are its +-6 mm offsets in Y, so "
                     "both faces bend at R110 in X-plane sections (they were sharp 34 deg folds)",
    },
    "endplate_light": {"X": [4130, 4145], "Z": [715, 860], "w": 14, "light_id": [2, 3], "flush_dx": 0.5,
                       "flush_note": "W1 gate fix (realism r1: the lamp stood 2 mm proud of the TE and 1 mm outside both "
                                     "faces, a separate plate): now 11 mm wide (inside the 12 mm plate) with its rear face "
                                     "0.5 mm inside the TE line, set into the plate's full-round edge"},
    "pylons": {"Y": 80, "thick": 16, "le": [[3455, 320], [3620, 735]], "te": [[3750, 320], [3790, 735]], "r_te": 2.0,
               "wedge": 60,
               "wedge_note": "gate fix r2 (realism r2, minor: the teardrop pylon sides were twisted quads - their slope "
                             "changes with the chord, 295 -> 170 - and shaded as light / dark triangles from the chase "
                             "camera): LOD0 pylons are now constant-thickness plates, a half-round nose, flat parallel "
                             "sides and a 60 mm wedge to the R2 tail (_wing.slab_blade_ring): every quad is a "
                             "parallelogram, the flat sides keep their own normals. Largest Z-section ~4,350 mm2 per "
                             "side (was ~2,960; C3.11.6 b i limit 5,000)",
               "note": "W0-D (C3.11.6 b i: each pylon's Z-plane section <= 5000 mm2 except within 30 mm of the tailpipe - the "
                       "whole pylon counts, its root inside the crash structure too; c: the pylon must not hide any Rear "
                       "Wing Profile from above): 20 -> 16 mm thick, chord 360 -> 295 at the root and 210 -> 170 at el1, "
                       "the root at Z 320 inside the lowered crash structure (top Z 345). Largest section ~4720 mm2 per "
                       "side (was 7370). The top edge follows el1's mean line (generator), so it never shows above el1",
               "top_clip": "el1 camber line (buried in the main plane)"},
    "brace": {"X": 3900, "Z": 330, "d": 36, "Y": [-365, 365], "chord": 90, "thick": 26, "r_te": 2.0,
              "note": "W1 LOD0: a streamlined strut 90 x 26 (X 3855-3945, Z 317-343 in RV-RW-BRACE X 3775-4025, Z 310-350) "
                      "instead of the 36 mm tube; LOD1 keeps the tube"},
}
