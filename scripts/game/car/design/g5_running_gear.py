"""G5 running gear sections of p26_design.json: wheels + tyres, suspension links and the wheel bodywork (drums,
scoops, deflectors, winglets).

Built by the parts wheels, uprights and suspension (scripts/game/car/p26/parts).
Units: FIA car frame, mm. Composed by make_design.py.
"""

S = {}

S["wheels"] = {
    "front": {
        "hub": [0, 770, 305], "tyre_d": 705, "tread_w": 280, "section_w_max": 340, "shoulder_r": 32, "crown_drop": 5,
        "rim_inboard_plane_Y": 603, "rim_bead_d": 462.5, "rim_lip_outer_d": 496, "rim_overall_w": 334,
        "cover_recess": 8, "cover_steps_r_frac": [0.9, 0.7, 0.5], "cover_step_h": 2, "cover_ring_r_frac": [0.78, 0.82],
        "cover_hole_d": 150, "nut_d": 76, "nut_len": 70, "nut_protrusion": 7, "nut_shape": "turned_hex",
        "nut_turned": {"axle_r": 10, "cone_r": 22, "cone_h": 2.5, "corner": 3, "flange_r": 46, "flange_below_cover": 10,
                       "hex_min_r": 24, "cover_dish": 10,
                       "cover_dish_w2_r2": "realism r2 (minor 'flat wheel cover'): the 4 mm dish was invisible; 10 mm, the "
                                           "cover's own colour (W4 bans a light ring / proud glossy nut, not a dish)"},
        "compound_ring_r": [299, 308], "compound_arcs": {"r": [313, 319], "count": 3, "arc_deg": 70, "phase_deg": 0},
        "profile": {
            "sidewall_max_r": 290, "shoulder_lateral": 26, "shoulder_phi_deg": [52, 37, 22], "shoulder_phi_deg_lod1": [35],
            "crown_frac": [0.5], "lower_sidewall_r": [266], "bead_crease": [-5, 3], "nut_chamfer": 5,
            "barrel_inner_r": 228, "barrel_depth": 40, "flange_chamfer": [0, 0],
        },
    },
    "rear": {
        "hub": [3400, 735, 255], "tyre_d": 710, "tread_w": 375, "section_w_max": 426, "shoulder_r": 36, "crown_drop": 6,
        "rim_inboard_plane_Y": 525, "rim_bead_d": 462.5, "rim_lip_outer_d": 496, "rim_overall_w": 420.3,
        "cover_recess": 8, "cover_steps_r_frac": [0.9, 0.7, 0.5], "cover_step_h": 2, "cover_ring_r_frac": [0.78, 0.82],
        "cover_hole_d": 150, "nut_d": 76, "nut_len": 70, "nut_protrusion": 7, "nut_shape": "turned_hex",
        "nut_turned": {"axle_r": 10, "cone_r": 22, "cone_h": 2.5, "corner": 3, "flange_r": 46, "flange_below_cover": 10,
                       "hex_min_r": 24, "cover_dish": 10,
                       "cover_dish_w2_r2": "realism r2 (minor 'flat wheel cover'): the 4 mm dish was invisible; 10 mm, the "
                                           "cover's own colour (W4 bans a light ring / proud glossy nut, not a dish)"},
        "compound_ring_r": [301, 310], "compound_arcs": {"r": [315, 321], "count": 3, "arc_deg": 70, "phase_deg": 0},
        "profile": {
            "sidewall_max_r": 288, "shoulder_lateral": 22, "shoulder_phi_deg": [50, 35, 20], "shoulder_phi_deg_lod1": [33],
            "crown_frac": [0.5], "lower_sidewall_r": [266], "bead_crease": [-5, 3], "nut_chamfer": 5,
            "barrel_inner_r": 228, "barrel_depth": 40, "flange_chamfer": [0, 0],
        },
    },
    "profile_note": "W1-G5: the section is a tyre, not a drum. Outboard half from the rim: a bead crease (the rubber "
                    "leaves the flange `bead_crease` = [da, dr] from the lip edge), a circular barrel sidewall whose widest "
                    "point is the section width at `sidewall_max_r`, a quarter-ellipse shoulder (lateral "
                    "`shoulder_lateral` x radial `shoulder_r`) from the tread edge, joined TANGENTIALLY to the barrel "
                    "(the barrel radius is solved: p26/parts/wheels.shoulder_sidewall), and a parabolic crown. A true "
                    "R32 / R36 circle cannot fit between the tread edge and the section width (30 / 25.5 mm per side), "
                    "so shoulder_r is the ellipse's radial semi-axis, as in W0. The first shoulder sample sits >= 20 deg "
                    "below the tread edge so the 7 mm crown band (REG.WHEELS.TYRES 'tread') stays the tread width. The "
                    "inboard sidewall mirrors the outboard one (the driver sees it); inboard of the flange the rim barrel "
                    "is open `barrel_depth` deep at `barrel_inner_r` (dark floor), so the brake-duct drum sits in a rim "
                    "with depth instead of against a flat disc. The compound ring is a loop band on BOTH sidewalls.",
    "camber_note": "gate fix r2 (realism r2, minor: every wheel stands at 0 deg camber): open, for wave 4. A visual "
                   "camber (~-2.5 deg front, ~-1.5 deg rear) needs a tilted wheel node with the spin on a child node - a "
                   "change to the GLB node contract (spec 3) that the game's car.js consumes, plus STEER / tyre-clearance "
                   "re-runs at the cambered pose; it is recorded here instead of being slipped into a geometry round",
    "nut_shape_note": "gate fix r2 (realism r2, minor 'small primitives'): the red nut is a hexagon (corners on the D100 "
                      "circle, 86.6 across flats, 5 mm chamfer) instead of a plain disc; it stands 10 mm off the cover "
                      "(nut_protrusion 20 is capped 2 mm past the rim lip, as before). Same lathe, same triangles",
    "nut_turned_note": "gate fix r3 (realism r3, minor 'wheel nut': a glossy flat-topped hex prism on a flat disc read "
                       "as a toy bolt head and was the most saturated element in side views): a turned centre-lock "
                       "nut - a dark R12 axle end on a raised cone (R30 base, 3.5 mm tall) in the hex's top face, a 3 mm "
                       "chamfer round the hex top, the hex flank down to a round R58 flange 12 mm under the cover plane, "
                       "then the cover hole. Rings under hex_min_r stay round (axle end, cone), the rest keep the hex "
                       "(corners on the D100 circle). Satin (review renders: roughness 0.5). The two 2 mm cover steps "
                       "become a 4 mm dish (hole lip -> rim), so the section keeps its 41 points: same triangles",
    "nut_w2_note": "W2 (P-polish, lead decision W4 'wheels calm: the red hub nut kept for identity but satin, smaller "
                   "and recessed, not a proud glossy hex'): D100 -> D76 across the hex corners (the flange R58 -> R46, the "
                   "axle end R10, the cone R22 x 2.5), nut_protrusion 20 -> 7 - the cone's top 7 mm over the cover plane, "
                   "so the whole nut sits 1 mm INSIDE the rim-lip plane (was 2 mm proud of it), recessed in the dark D150 "
                   "hole. Same 41-point section, same triangles; satin is the tyre-zone finish (registry.TYRE_FINISH). "
                   "extras nutRadius follows nut_d",
    "segments": {"lod0": 48, "lod1": 24, "lod2": 12, "proxy": 12},
    "segments_note": "W1-G5: LOD0 64 -> 48 around, to spend the budget on the section (41 profile points: 3744 tris "
                     "per wheel, under W0's 3840). 48-gon sagitta at the tread is 0.75 mm: 0.55 px for the front tyre "
                     "top in the POV at 1920x1080 / 86 deg (1.4 m away), 1.1 px at 4K; silhouettes elsewhere are "
                     "farther. LOD1 keeps 24 around with a 22-point section (960 tris, W0 1440).",
    "profile_points": {"lod0": 41, "lod1": 22, "lod2": 8},
    "steer_visible_max_rad": 0.667, "heave_check_mm": 25,
}

S["suspension"] = {
    "front": "pushrod", "rear": "pullrod",
    "sections": {"wishbone": {"chord": 80, "thick": 24}, "rod": {"chord": 60, "thick": 18},
                 "driveshaft": {"chord": 90, "thick": 40}},
    "driveshaft_note": "W1 integration: chord 130 -> 90 (aspect 2.25; regs: chord <= 150, aspect <= 3.5). The 130 mm "
                       "fairing spanned X 3335-3465 at hub height, so its leading edge ran into the rear body's last "
                       "section (X <= 3350) and it left no room aft of it for the lower wishbone's rear leg (see "
                       "rear_geometry_w1_note).",
    "incidence_deg": {"front": -3, "rear": 0},
    "links_right_side": {
        "front": [
            ["uwb_f", [-140, 175, 490], [14, 657, 485], "wishbone"], ["uwb_r", [120, 190, 475], [14, 657, 485], "wishbone"],
            ["lwb_f", [-220, 150, 250], [2, 677, 155], "wishbone"], ["lwb_r", [200, 165, 240], [2, 677, 155], "wishbone"],
            ["track", [110, 160, 330], [120, 650, 330], "rod"], ["push", [240, 150, 560], [160, 600, 200], "rod"],
        ],
        "rear": [
            ["uwb_f", [3060, 200, 470], [3390, 600, 470], "wishbone"], ["uwb_r", [3470, 125, 335], [3390, 600, 470], "wishbone"],
            ["lwb_f", [2980, 180, 200], [3400, 620, 162], "wishbone"], ["lwb_r", [3620, 120, 305], [3400, 620, 162], "wishbone"],
            ["toe", [3610, 140, 228], [3610, 610, 238], "rod"], ["pull", [3200, 110, 130], [3380, 560, 450], "rod"],
            ["drive", [3400, 150, 255], [3400, 580, 255], "driveshaft"],
        ],
    },
    "rule": "inboard points are snapped to the body surface along -Y; outboard points live in the wheel (steer) frame",
    "rear_geometry_w1_note": "W1 integration (G3 request; spec 5.5 'no body intersection ... including links'; new rule "
                             "STEER.LINKS_BODY): on the merged W1 car both rear lower wishbone legs ran through the diffuser "
                             "(lwb_f through the tunnel's outer wall at Y ~350, lwb_r through the roof plate and the wall) "
                             "and the pull rod ran through the driveshaft fairing. The rear corner is packed: wall top "
                             "Z 140 -> 218 over X 2980 -> 3500 at Y ~350, roof 77 -> 158 inboard of it, driveshaft at hub "
                             "height Z 255 +- 20, toe rod, pull rod, upper wishbone. Now: the lower ball joint moves up "
                             "inside the drum (3400, 620, 80) -> (3400, 620, 162) (r 93 from the hub, hidden); lwb_f's "
                             "pickup rises 110 -> 200 so the leg crosses the wall ~28 mm clear; lwb_r's pickup moves to "
                             "(3620, 120, 305) on the crash structure so the leg crosses the wall at X ~3515 aft of the "
                             "90 mm driveshaft fairing (~4 mm over the wall top, ~6 mm under the shaft where they overlap "
                             "in plan) and passes over the roof; the toe rod moves aft and down (X 3560 -> 3610, Z 240 -> "
                             "228) out of lwb_r's path; the pull rod's pickup moves forward (X 3300 -> 3200) so it passes "
                             "~55 mm ahead of the driveshaft fairing. Checked by STEER.LINKS_BODY / STEER.LINKS_CROSSING "
                             "(faired sections, triangle overlap).",
    "front_push_w1_note": "W1 integration (STEER.LINKS_CROSSING): the pushrod (180, 150, 560) -> (30, 610, 140) ran "
                          "through the track rod at Y ~400 (both at X ~100-120, Z 330), the upper wishbone's rear leg near "
                          "the chassis and the lower wishbone's rear leg near the upright. Now (240, 150, 560) -> (160, "
                          "600, 200): it passes ~73 mm behind the track rod at Z 330 (chords 60 + 60), ~120 mm behind "
                          "the upper rear leg, and ends inside the drum (r 191 from the hub, Y 600) above the lower "
                          "wishbone.",
    "front_pickups_note": "W0-C: front wishbone inboard X narrowed (upper -230/+240 -> -140/+120, lower -260/+300 -> "
                          "-220/+200). At the game's visible lock (0.667 rad = 38 deg) with 25 mm heave the tyre's inner "
                          "shoulder and the rim lip sweep through legs splayed wider than about -180..+170 (upper) and "
                          "-260..+250 (lower); these pickups keep 7-18 mm (half-thickness included).",
    "ball_joint_note": "W1-G5: both front ball joints slide along the W0 kingpin line towards the axle: upper "
                       "(15, 655, 520) -> (14, 657, 485), lower (0, 680, 110) -> (2, 677, 155) (r 215 -> 181 and "
                       "195 -> 150 from the hub; both within 0.5 mm of the W0 kingpin line, so the kingpin sweep is "
                       "unchanged). The wave-1 rim is a real barrel (a flange ring on the rim plane, no longer a flat "
                       "closing disc), and at the game's 0.667 rad lock the legs, splayed up to ~60 deg to the steered "
                       "axle, cross the rim plane well off the joint: with the W0 joints they touched the flange by 3-4 "
                       "mm (STEER.LINKS, STEER.GAME_PIVOT.LINKS). Moving the joints inboard instead would have moved the "
                       "kingpin 15 mm inboard (tried in W1: ~50 more locked-tyre / front-wing intersections). Both "
                       "joints stay hidden: inside the drum radius and beyond the rim barrel's floor.",
    "rear_pickups_note": "(Superseded for lwb_r, lwb_f, pull and toe by rear_geometry_w1_note.) W1-G5: the rear body ends at X 3350 (G2) and the crash structure (tail) behind it is Z ~130-345, "
                         "|Y| <= 145 (G2 C3.9.2 f / C3.9.1 b), so two W0 rear inboard points floated in the air: uwb_r "
                         "(3480, 150, 480) 135 mm above the tail and lwb_r (3520, 130, 110) under it, inside the diffuser "
                         "tunnel. They now sit in the tail (uwb_r (3470, 125, 335) on its top edge, lwb_r (3500, 120, "
                         "150) on its lower edge); snapped, lwb_r crosses Y 205-285 at X 3466-3482, aft of G3's fences "
                         "(end X 3425).",
    "snap": {
        "targets": {"front": ["nose_chassis"], "rear": ["rear_body", "tail_lights"]},
        "sink": {"wishbone": 8, "rod": 8, "driveshaft": 12},
        "why": "W1-G5 (spec 1.3 / 5.7 item 6): the generator snaps every inboard pickup to the body along -Y: the first "
               "surface a line from the outboard end's Y meets, travelling inboard through (X, Z) of the design point, "
               "then `sink` mm into it (a link's end face stays buried where the surface leans). On the W1 body the "
               "front upper wishbone floated 18-24 mm off the chassis (visible from the cockpit), the rear upper "
               "front leg 48 mm off the coke-bottle flank; buried points are pulled out to the skin they emerge "
               "from. Targets are the structural bodies only (not wings, floor fences or vanes); a line that meets no "
               "target keeps the design point and is reported (report anchors links_snap).",
    },
    "incidence_note": "W1-G5: incidence is applied to the faired sections (review + LOD1 meshes): the chord is pitched "
                      "about the link axis, leading edge down for negative values (C3.17 fairings). The engine's link "
                      "rig (wave 4) needs it too: extras_draft.suspension.incidenceDeg carries it.",
}

S["wheel_bodywork"] = {
    "front": {
        "drum": {"r": 222, "Y": [572, 655], "edge_r": 14, "edge_segs": 3, "end_rings": [75, 150], "body_rings": 1,
                 "face": [[160, 6], [100, 10], [45, 12], [0, 13]]},
        "scoop": {"stations": [[-272, 555, 72, 308, 118], [-236, 555, 70, 308, 116], [-212, 562, 62, 309, 108],
                               [-194, 575, 50, 310, 98], [-178, 590, 36, 310, 86]],
                  "corner_r": 20, "corner_segs": 3, "side_div": 1, "lip_wall": 8, "lip_segs": 2, "recess": 30},
        "res": {"lod0": {"drum_seg": 20}, "lod1": {"drum_seg": 8}},
    },
    "rear": {
        "drum": {"r": 222, "Y": [500, 580], "edge_r": 14, "edge_segs": 3, "end_rings": [75, 150], "body_rings": 1,
                 "face": [[160, 6], [100, 10], [45, 12], [0, 13]]},
        "scoop": {"stations": [[3150, 482, 56, 318, 150], [3180, 482, 55, 318, 148], [3202, 490, 50, 318, 140],
                               [3222, 503, 42, 318, 126], [3240, 518, 30, 318, 110]],
                  "corner_r": 20, "corner_segs": 3, "side_div": 1, "lip_wall": 8, "lip_segs": 2, "recess": 30},
        "fence": {"X": [3462, 3570], "Y": 510, "Z": [390, 575], "thick": 10, "foil_pts": 12, "stations": 4,
                  "winglets": [{"X": [3468, 3572], "Y": [456, 508], "Z": 525, "thick": 11, "aoa_deg": -4, "camber": 0.06,
                                "tip_chord": 1.0, "tip_round": 0, "stations": 2},
                               {"X": [3468, 3572], "Y": [456, 508], "Z": 560, "thick": 11, "aoa_deg": -4, "camber": 0.06,
                                "tip_chord": 1.0, "tip_round": 0, "stations": 2}],
                  "inner_fence": {"X": [3466, 3574], "Y": 458, "Z": [506, 580], "thick": 8, "stations": 3},
                  "inner_fence_w2_note": "W2 (P-polish, realism r3 minor 'rear brake-duct winglets not saw-teeth': "
                                         "still dark spikes against the red cover in the r3 rear-low crop - free "
                                         "tapered tips seen edge-on): the two winglets now run between the duct "
                                         "fence and a second, inboard aerofoil fence at Y 458 - a closed cascade "
                                         "(fence, two cambered blades, fence) with no free tip, as on the real "
                                         "cars' rear duct winglet stacks; the blades keep their full chord to the "
                                         "inner fence (tip_chord 1, no rounded tip)",
                  "winglets_gate_fix_r3_note": "realism r3 (minor): the 8 mm symmetric winglets with flat cut tips read "
                                               "as dark saw teeth against the red cover; now 11 mm thick, 6 % camber, a "
                                               "trapezoid plan (tip chord 72 %, leading edges in line) and a softened "
                                               "tip station 8 mm beyond the free end (Y 462 -> 454, the inner end "
                                               "unchanged)"},
        "res": {"lod0": {"drum_seg": 20}, "lod1": {"drum_seg": 8}},
    },
    "placement": "folded into `body` as part ids 4-7 (fl, fr, rl, rr), steered in the vertex shader like the duct steer patch",
    "why": "W1-G5. Drum: C3.14 lets a flexible seal close the gap between the drum and the rim, so the drum fills the "
           "barrel (r 222 in a 228 barrel) instead of W0's D340 can; its inboard face stands 31 mm (front) / 25 mm "
           "(rear) proud of the rim plane and domes 13 mm more over the bearing; it ends just past the rim barrel's "
           "floor (the rest would be buried in the wheel). Every ball joint lies inside its radius (front r 181 / "
           "150, rear 215 / 175) and beyond that floor, so the links disappear into carbon, never through the rim. "
           "Scoop: a forward-facing inlet (R20 outer corners, rounded 8 mm lip, 30 mm dark throat) on the drum's front-"
           "inboard corner whose duct curves outboard into the drum; W0's box sat inside the drum (invisible). The "
           "front carries nothing else: the game steers about the hub, and at 0.667 rad a deflector or fence 200+ mm "
           "inboard of the hub sweeps through the links' fixed inner halves (checked by STEER.UPRIGHTS). Rear (no "
           "steer): a vertical fence above the drum with two winglets on its inboard face, aft of the upper wishbone's "
           "rear leg; W0's winglets were buried inside the tyre. RS/RV-?WH-* are FIA CAD (C3.14.wheel_bodywork "
           "cad_not_public), so none of this is checked against the reference volumes.",
}
