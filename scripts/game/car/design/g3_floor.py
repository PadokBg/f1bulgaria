"""G3 floor sections of p26_design.json: floor body, foot, keel, bib, plank, boards, leading-edge device and the diffuser.

Built by the parts floor and diffuser (scripts/game/car/p26/parts). The diffuser roof law lives in p26/floor_geom.py
(rear_body.py buries its bottom in the roof plate through parts/diffuser.roof_fn).
Units: FIA car frame, mm. Composed by make_design.py. Wave 1 (G3): every number below sits inside the regulation volume
it names (Section C floor appendix: RV-FLOOR-BODY / -FOOT / -BOARD / -BIB / -LED / -CORNER / -SIDEWALL / -FENCE,
RV-PLANK), checked by p26/validate_floor.py.
"""

S = {}

S["floor"] = {
    "outer_Z": 50,
    "edge_half_Y": {"X": [1100, 3065], "Y": [770, 700]},
    "edge_thick": 12,
    "reference_Z0_half_Y": {"X": [450, 1080, 1400, 2300, 2600, 2855, 2855, 3055], "Y": [50, 200, 310, 310, 260, 200, 70, 50],
                            "note": "W1: the full reference-surface outline (it narrows to +-70 at X 2855 and ends +-50 at "
                                    "X 3055 over the plank's tail); the keel's flat bottom covers it"},
    "plate": {
        "what": "Main Floor plate: one closed shell of welded Coons patches (floor body X 1102 -> the diffuser blend start, "
                "the rear corner pieces beside the tunnel, the feet), top and bottom lifted from one 2D quad mesh, "
                "rounded rim (p26/parts/_plate.py)",
        "thick": 12, "le_X": 1102, "rear_X": 3065, "edge_margin": 2, "rim_r": 5, "rim_k": 2,
        "tunnel_inner_Y": 350,
        "why": "W1 (G3): the W0 slab was an extruded polygon (2 m triangles, square edges, a full-width plate over "
               "X 650-1100 where RV-FLOOR-BODY has no floor, only the keel). Now the floor starts at X 1102 (RV X 1100), "
               "the feet carry it forward outboard (RV-FLOOR-FOOT) and every edge is rounded R5 (within 5 mm of the "
               "plan boundary, so the Main Floor R25 rule does not apply)",
        "grid": {"dx_max": 150, "le_stations": [1102, 1122, 1146, 1176, 1212, 1255, 1300, 1380, 1470],
                 "must_X": [1230, 2575, 2700],
                 "v_inner": [0.15, 0.29, 0.40], "v_mid_intervals": 3, "v_outer": [0.885, 0.93, 0.965, 1.0],
                 "foot_u": 5, "rear_dx": 75,
                 "why": "budget (spec 3.5: floor 6000 + diffuser 2000 LOD0 triangles): the plate's top is dense where "
                        "it is seen (the curled outer strip, the leading edge and ridge), coarse under the rear body; "
                        "spec 5.2's 80 mm AO edge is not reachable at this budget (see the wave report)"},
        "edge_curl": {"X": [1100, 1150, 1300, 2575, 2590, 2700, 3065], "rise": [0, 6, 12, 12, 12, 22, 22],
                      "width": [55, 55, 55, 55, 60, 80, 80],
                      "why": "the outer edge curls up (bottom and top rise together, rise * t^2 over the band, t = 1 at "
                             "the edge; R >= 125 at 12 mm over 55): top Z 74 along the sidepods (RV-FLOOR-BODY: Z <= 75 "
                             "at the edge) and 84 in the floor corner (RV-FLOOR-CORNER Z 50-85, X >= 2575); the 22 mm "
                             "corner rise ramps in only aft of X 2590"},
        "livery_edge_line_X": [1102, 2575],
        "livery_edge_line_note": "D5-REVISED (livery C): the main plate's outer rim is the lower band (navy) from its leading "
                                 "edge to X 2575, where the floor corner's curl and chamfer begin (the rim there twists "
                                 "and a navy strip ending on the chamfer's rounded corner read as a staircase)",
        "corner_chamfer": {"from": [3036, 699], "to": [3065, 664.4], "plan_r": 40,
                           "why": "the rear-outboard corner is cut at 50 deg aft of XR -360: RS-FLOOR-BODY (hidden from "
                                  "below, C3.5 assembly o) reaches (XR -360, 680), so a W1-draft chamfer from X 2960 "
                                  "uncovered it"},
        "le_lift": {"X": [1102, 1240], "rise": 8, "Y_full": 600, "Y_zero": 650,
                    "why": "the floor leading edge's underside turns up 8 mm (a bullnose inlet); RS-FLOOR-STEP (flat "
                           "Z 50 from below) starts at X 1250"},
        "ridge": {"X": [1218, 1340, 1380, 1700], "Y": [190, 300, 610, 720], "top_Z": 122,
                  "why": "C3.5 Floor Bodywork Assembly q: ahead of XF 1500 the floor must hide the leading-edge device "
                         "from the rear. The floor body rises behind the device (RV-FLOOR-BODY sheets: Z <= 175 -> 75 "
                         "over X 1100 -> 1775, <= 175 -> 125 over Y 350 -> 650), smoothstep ramps (R >= 30), inboard "
                         "of Y ~470 it is buried in the rear body"},
        "pad": {"top_Z": 74, "half_w": 16, "falloff": 40, "X": [880, 1345], "soft_k": 4,
                "why": "the boards stand on Z >= 70 (RV-FLOOR-BOARD); the floor top under their foot lines is lifted "
                       "to 74 (soft max, 40 mm falloff: R >= 27) so they are buried, never floating over a gap"},
    },
    "foot": {
        "X": [670, 1102], "le_X": 670, "inner": [[700, 651], [1102, 640]], "le_superellipse_n": 4,
        "outer_margin": 3, "board_margin": 12, "lift": 36, "lift_X": [670, 1000],
        "why": "W1: RV-FLOOR-FOOT plan [650,650] [650,890] [825,890] [1350,760] [1350,625], Z 50-100, and RS-FLOOR-FOOT "
               "must be covered from above. The foot runs under the boards (outer edge = board line + 12, <= RV - 3) "
               "and its underside sweeps up 36 mm to a superellipse leading edge (top Z 98)",
    },
    "keel": {
        "what": "Floor Body part 1 (the stepped centre): a loft of rounded sections from the bib to the diffuser; ahead "
                "of X 1185 it rises into the chassis bottom (buried 12 mm), aft of it the top is buried in the plate",
        "X": [425, 3064], "nose_len": 55, "rake": 0.15, "rake_X": [480, 700], "bury": 12, "margin": 2,
        "chassis_clear": 20, "tall_to_X": 1185, "low_from_X": 1205, "bottom_in_bib_Z": 10, "bib_end_X": 1190,
        "wall_Z": 44, "shoulder_r": 10, "trim_k": 0.08, "trim_Y0": 250, "trim_r": 200,
        "rear": {"X": [2855, 2882, 2960, 3040, 3058, 3064], "Y": [266, 86, 68, 62, 44, 22],
                 "bottom_Z": [0, 0, 0, 0, 3, 8],
                 "why": "in the diffuser the keel narrows to the reference strip (+-70 -> +-50, RS-FLOOR-REF) and ends "
                        "over the plank's tail; its top is buried in the roof plate"},
        "stations_dx": 400, "arc_lod0": 2,
        "why": "W1: RV-FLOOR-BODY part 1 is +-25 at X 350 -> +-340 at X 1250 -> +-390 (X 1400-2350) -> 350/300/240, "
               "Z 0 up to Z 275 (ahead of X 1450), its underside Z 0 inboard of Y 250 and 0.08 (Y - 250) outboard "
               "(R200 blend). The W0 'reference step' was the Z-0 strip only, with a 150 mm gap under the chassis "
               "ahead of the floor",
    },
    "bib": {"X": [430, 1197], "half_w": [[430, 96], [1072, 297], [1197, 297]], "le_chevron": 8, "top_Z": 30,
            "edge_Z": 6, "rim_r": 3,
            "why": "RV-FLOOR-BIB [425,0] [425,100] [1075,300] [1200,300]: the T-tray splitter under the keel; flat "
                   "underside (no concave radius visible from below), domed top"},
    "plank": {"X": [430, 3050], "half_w": 125, "thick": 10,
              "plan": [[430, 0], [430, 75], [690, 125], [2100, 125], [3050, 50], [3050, 0]],
              "fillets": {"1": 25, "2": 2000, "3": 2000},
              "chamfer_lower": [6, 12], "chamfer_rear": [6, 100],
              "holes": {"d": 34, "X": [500, 1130, 2760], "segments": 12},
              "why": "W1: RV-PLANK (fillets R25 / R2000, lower chamfers 6 x 12, rear 6 x 100) and C3.6 c: holes on "
                     "Y 0 at XF 500, XC -700 (range -800..-600), XPU 550 (470..630), rearmost ahead of XR -500; W0 had "
                     "them at 900 / 1800 / 2700 (two out of range) and square"},
    "floor_corner": {"X": [2575, 3065], "Y_max": 750, "upturn_top_Z": 84, "chamfer_deg": 50,
                     "note": "W1: the corner is the curled plate aft of X 2575 (plate.edge_curl) cut by plate.corner_chamfer"},
    "boards": {
        "main": {"front": [672, 884], "turn_X": 825, "deg": 15.5, "X": [672, 1328], "top": [[672, 318], [690, 340],
                 [1062, 338], [1328, 174]], "thick": 8, "corner_r": [22, 110, 24], "u": 8, "v": 4,
                 "corner_r_gate_fix_r2": "70 -> 110 at the crest (X 1062): a softer roll-over into the raked rear edge. "
                                         "A top edge sweeping up to a crest was tried and dropped: the upper strip's "
                                         "rows then rise across the curl's Z band and its facets turned outboard "
                                         "(10.3 deg, C3.5 in-wash >= 15)",
                 "inwash_exempt_points": [[1081, 791.8, 211]],
                 "inwash_exempt_why": "C3.5 board e: the slot's trailing end (normal -X, seen through the slot) lies "
                                      "within 35 mm of this point (X, Z on the board line), ahead of XF 1100",
                 "form": {"joggle": 8, "joggle_Z": [203, 219], "curl": 8, "curl_Z": [230, 345], "ramp_X": [735, 815],
                          "le_bulge": 12,
                          "w2_note": "W2 (P-polish, realism r3 minor 'floor main board: still a flat cut sheet'): the "
                                     "curl 5 -> 8 mm with one more row in the upper strip (rows_hi 5; Board.disp depends "
                                     "on Z only aft of the ramp and fades along X, so the plan in-wash holds: validator "
                                     "worst 15.04 deg, the triangles across the curl band set it; 9 mm gave 14.92), the "
                                     "slot 12 -> 16 mm tall (Z 203-219, the joggle's S over the same band, so the "
                                     "upper sheet visibly overlaps outboard of the lower one) and the leading edge "
                                     "bowed 12 mm forward at mid-height (le_bulge, ahead of XF 825). The R4 full-round "
                                     "rim stays. Not done: a crested top edge (r2: its rows crossed the curl band and "
                                     "cost the in-wash) and twist / camber (the band leaves no room)",
                          "joggle_fade_X": [1085, 1175], "curl_fade_X": [1085, 1175], "rows_band": 1, "rows_hi": 5,
                          "level_to_X": 1175, "level_cols": 2, "front_cols": 4,
                          "gate_fix_r2_note": "W1 gate fix r2 (realism r2, major 'floor boards': a flat 8 mm trapezoid "
                                              "with one rectangular slot punched through it - a sheet-metal CAD "
                                              "placeholder under the inlet): the part above the slot now stands "
                                              "`joggle` 8 mm outboard of the part below (a smoothstep S across the "
                                              "slot's Z band in the joined end blocks), so the slot is a real gap "
                                              "between two offset sheets, and the upper sheet curls a further 5 mm "
                                              "outboard towards its top edge (a cambered section with a curled cap). "
                                              "Both offsets run along the plan normal, grow over the ramp_X "
                                              "smoothstep (X 735-815, ahead of XF 825, so the front stays inside "
                                              "RV-FLOOR-BOARD's Y 890 line) and fade out aft of the slot (the sheets "
                                              "rejoin; a fade along X only adds in-wash), so every side-seen face "
                                              "keeps >= 15 deg (C3.5 board c). Not done: the panel's 5-10 "
                                              "deg twist and 4-6 % chordwise camber - the RV-FLOOR-BOARD plan band is "
                                              "43 mm wide at X 1350 and the board must run >= 15 deg in-wash aft of "
                                              "XF 825, which caps a twist at ~3 deg and leaves no room for plan "
                                              "camber aft of the front turn (the turn ahead of 825 is the camber)"},
                 "slot": {"X": [778, 1085], "Z": [203, 219],
                          "Z_gate_fix_r2": "Z 200-222 -> 204-216 and X 770 -> 778 (the slot front wall and the inner board front no longer share the X 770 plane the section rule samples): with the joggle the slot reads as the gap between "
                                           "two sheets, not a 22 mm hole",
                          "why": "a long slot splits the board's middle (two elements joined at both ends); the inner "
                                 "board behind it keeps RS-FLOOR-BOARD covered in side view (X 770-1120, Z 72-246), and "
                                 "every X / Y / Z plane still cuts <= 3 board sections"}},
        "inner": {"front": [770, 846], "deg": 16.0, "X": [770, 1120], "top": [[770, 236], [786, 252], [1000, 246],
                  [1120, 212]], "thick": 8, "corner_r": [14, 50, 18], "u": 6, "v": 3},
        "vane": {"X": [990, 1110], "Z": 230, "chord_thick": 10, "camber": 0.05, "aoa_deg": 6},
        "bottom_min_Z": 70, "rim_r": 4,
        "why": "C3.5 Floor Board: RV-FLOOR-BOARD is a band from [650-825, 890] to [1350, 710-750], Z 70-450 under the "
               "plane Z = 200 + (1350 - X) 4/7; side-visible surfaces aft of XF 825 need a normal with +X and >= 15 deg "
               "to X: the boards are IN-WASH boards (front outboard, rear inboard). W0's 12 deg toe-in (front inboard) "
               "faced forward. The main board covers RS-FLOOR-BOARD (Y 600: X 675-1300, Z 90-325) in side view; the "
               "inner board and the vane between them stay hidden behind it (<= 3 sections in any plane)",
    },
    "le_device": {"X": [1085, 1215], "Y": [335, 585], "Z": [50, 150], "type": "single cambered vane between two end plates",
                  "vane": {"le_Z": 102, "te_Z": 92, "thick": 12, "te_r": 2.5, "camber": 0.05},
                  "end_plates": {"Y": [333, 587], "thick": 6, "rim_r": 3},
                  "why": "RV-FLOOR-LED X 1075-1225, Y 310-600, Z 50-150 under the edge sheet; >= 4 mm thick and "
                         "convex R >= 2 above Z 60 (W0's NACA vane had a 1.5 mm open trailing edge); hidden from the "
                         "rear by the floor ridge (top 122 > vane top ~112)"},
}

S["diffuser"] = {
    "X": [2875, 3700], "half_w": 345, "roof_Z": [50, 165], "blend_R": 400, "roof_thick": 12, "gurney": 8,
    "roof_law": "straight ramp + convex blend (p26/floor_geom.RoofLaw)",
    "roof_why": "W1 (G3): RV-FLOOR-BODY removes the tunnel under the straight line (XR - 525, Z 50) -> (XR + 300, "
                "Z 165) inboard of Y 345; the W0 PCHIP roof dipped up to 17 mm into it. A convex R400 blend starts the "
                "kick-up 28 mm ahead of X 2875 (tangent length) and stays on the legal side of both lines; it lifts "
                "the roof only 0.96 mm by X 2875, so the rear body's bottom (Z 52 up to X 2875, g2) stays buried",
    "grid": {"dx_max": 110, "Y": [0, 75, 150, 200, 250, 300, 347]},
    "vault": {"X0": 3350, "Y": [150, 345], "rise": 22,
              "why": "aft of the rear body (X 3350) each tunnel roof arches up (sine across Y 150-345, smoothstep along X, +22 mm at the exit): the diffuser reads as two vaulted tunnels instead of a flat box. Above the ramp line, so still inside RV-FLOOR-BODY; inboard of Y 150 (the tail) and at the wall the roof keeps the law"},
    "gurney_X": [3672, 3700], "gurney_rim_r": 3,
    "sidewall": {"Y": [345, 357], "X": [2765, 3700],
                 "bottom": [[2765, 50], [3065, 50], [3150, 38], [3450, 36], [3700, 80]],
                 "top": [[2765, 61], [2800, 70], [2900, 110], [3000, 150], [3065, 168], [3325, 198], [3700, 242]],
                 "rim_r": 5,
                 "why": "tunnel wall and Floor Sidewall (RV-FLOOR-SIDEWALL Y 345-400 -> 365, Z 35 up to the Y-0 sheet "
                        "175 -> 250): the wall covers RS-FLOOR-SIDEWALL (Y 325: X 3325-3700, Z 40 -> 210) in side "
                        "view; ahead of X 3065 it is Floor Body (Z >= 50, under the sheet 75 -> 175)"},
    "fences": [{"Y": 205, "X": [3090, 3425], "bottom_Z": [46, 38], "sweep": -26, "straight_from_X": 3300},
               {"Y": 285, "X": [3090, 3425], "bottom_Z": [46, 38], "sweep": -26, "straight_from_X": 3300}],
    "fence_thick": 6, "fence_rim_r": 3, "fence_te": "square",
    "fences_why": "C3.5 Floor Fence: inside RV-FLOOR-FENCE (X 3085-3535, Y 170-310, Z 25-225) and a [450, 40, 200] box, "
                  "<= 2 sections in any Y-plane, straight (<= 5 deg) over the last 100 mm; the front 210 mm turns 26 mm "
                  "inboard. They end at X 3425, ahead of the rear lower wishbone's rear leg (G5 link lwb_r crosses "
                  "Y 205-285 at X 3480-3505)",
    "winglet": {"X": [3525, 3690], "Y": [357, 440], "Z": 206, "thick": 11, "camber": 0.06, "aoa_deg": -7,
                "why": "C3.5 Floor Winglet must be fitted (RS/RV-FLOOR-WINGLET are FIA CAD, not public): a small cambered "
                       "winglet outboard of the sidewall near the exit, rotation axis [XR 295, Z 200]; 82 mm clear of the "
                       "rear tyre's inner face, 15 mm under the toe link"},
    "fences_note": "fence pairs at Y 205 / 285 hang from the roof (tops buried in it)",
    "mouse_hole": False,
}
