"""G2 rear body sections of p26_design.json: sidepods / rear-body loft, engine cover + airbox + roll hoop, fin, tail,
exhaust.

Built by the parts rear_body, inlet_cowl, engine_cover_airbox, fin, tail_lights and exhaust (scripts/game/car/p26/parts).
Units: FIA car frame, mm, unless a key ends in _game (metres, glTF/game frame). Composed by make_design.py.
"""

S = {}

S["sidepods"] = {
    "front_edge_plan_regulation": [[900, 275], [1200, 715]],
    "inlet": {
        "shape": "parallelogram in front view", "inner_edge": {"Y": 290, "Z": [330, 575]},
        "outer_edge": {"Y_bottom": 575, "Y_top": 615}, "top_Z": 575, "bottom_Z": 330,
        "area_mm2_target": 74700, "face_rake_fwd_deg": 12, "plan_sweep": "inner X 960 -> outer X 1180",
        "aperture_rule": "C3.16.9 Sidepod Inlet: fits a [20, 475, 250] box (yaw <= 35, pitch <= 80), area <= 80000, "
                         "above Z 275 -> opening height <= 250 in its own plane (v1.0 was 285 tall)",
        "lip": {"thick": 12, "r": 9, "top_to_rv_top": True, "top_margin": 0.0,
                "thick_edges": {"bottom": 10, "outboard": 14, "inboard": 8},
                "thick_edges_w3_polish": "realism r3 major ('picture-frame inlet': a uniform-section frame round "
                                         "the mouth, raised since r1): the lip is now thicker outboard (14), "
                                         "thinner at the bottom (10) and inboard beside the chassis (8); the top "
                                         "keeps its 25 mm to Z 600 (D4)",
                "thick_gate_fix_r2": "18 -> 12 on the bottom, inboard and outboard edges (realism r2, minor: a constant "
                                     "thick 'picture frame' round the mouth); the top lip keeps its 25 mm up to Z 600 "
                                     "(D4: it closes the road rays under the mirror's inner stay), so the lip is thinner "
                                     "at the sides than at the top - the panel's 'taper thinner on the top' would reopen "
                                     "D4",
                "top_why": "W1 integration (lead decision D4, nearest visible road >= 3.0 m): G1 put the mirror inner "
                           "stay's trailing edge on RV-MIRROR-ISTAY's floor (Z 600) at its rear face (X 1100) and proved "
                           "the stay cannot close the rest: the road rays pass X 1095-1110 between the lip (Z 597.8-598.8) "
                           "and Z 600-604.6 (under the stay's belly, which rises forward at 12 deg), 7 rays at R0 and 85 at "
                           "the study's R1 (gate/gap_*.json). The lip's top edge and the skin top now end on RV-SIDEPOD's "
                           "ceiling, Z 600 (was 593 and 599): the top lip is 25 mm instead of 18, the cowl top flat at 600 "
                           "back to the skin blend. A cowl change (D4 said 'the cowl is not changed'), recorded for the "
                           "lead; within REG.SIDEPOD.INLET_RV (Z <= 600, tol 0.5); the aperture is unchanged."},
        "duct_depth": 160, "radiator_face": "dark carbon plane",
        "duct_depth_gate_fix_r2": "150 -> 160: with the lip's corner rays (form.lod0.corner_rays) the radiator cap's "
                                  "triangles run between different rays and one grid ray met it 0.8 mm short of the 120 "
                                  "mm SPEC.INLET.DUCT_CLEAR depth; the outboard radiator stays capped at the body start "
                                  "- 5 (X 1285, RV-SIDEPOD)",
        "built_as": "own closed cowl shell buried into the sidepod and chassis (no boolean)",
        "skin_blend": {"dX": [30, 100, 200], "w": [0.0, 0.5, 1.0], "sink": 10,
                       "why": "W1 (G2): the skin behind the lip was a uniform 24 mm offset of the aperture back to X 1298, "
                              "so the cowl top stood up to ~55 mm proud of the sidepod's crown ramp (shoulder Z ~525, "
                              "inlet top 575): a box with a flat back. The skin rings (dX behind the inlet face) now "
                              "sink under the rear body's crowned surface and inside its flank by `sink` mm, blended "
                              "by w, so the inlet top runs back as a hood into the sidepod",
                       "lod": "LOD2 only since the W1 gate fix (form below builds LOD0 / LOD1)"},
        "form": {
            "body_start_X": 1290, "rad_gap": 5, "rad_margin": 10, "z_min": 130, "tub_bury": 20, "tub_snap": 10,
            "rad_margin_w3_pack": "6 -> 10 (realism check after the W3 polish, major 'the carbon duct breaks through the "
                                  "navy skin near the cowl's rear end': downward rays over the cowl hit the duct's "
                                  "satin carbon first over X 1247-1261, |Y| 544-556 - the necked top-outboard duct "
                                  "corner stood above the skin's facets between two rays even with the fillet off). "
                                  "The radiator face now sits 10 mm inside the body section where the duct necks "
                                  "down: 0 carbon first-hits from outside (down + lateral rays, 2 mm grid), the mouth "
                                  "rays still all carbon, and the end fillet keeps its full slope on every ray (0 "
                                  "halvings, was 8). No triangle cost",
            "duct_tub_clear": 1.5,
            "duct_tub_clear_note": "gate fix r3 (realism + brand-ads + originality r3, minor: a red / navy sliver inside "
                                   "the mouth): the tub widens to Y 305 at X 1290 and stood up to 15 mm outboard of the "
                                   "duct's inboard wall (Y 290) over X ~1170-1285, so the chassis livery was the first "
                                   "surface there; the duct rings' inboard points now stay 1.5 mm outside the tub wall "
                                   "(the radiator face's inboard edge moves out ~16 mm), so the dark duct wall runs in "
                                   "front of the chassis all the way to the radiator",
            "over": 1.5, "sink": 4, "end_dx": 2, "last_dx": 8, "hold": 0.1, "lip_r": 4, "top_brow": 8,
            "lip_r_sides": 6, "end_slope_dx": 10, "end_slope_max": 1.0, "end_fillet_t": 0.55,
            "end_fillet_duct_clear": 3.0,
            "w3_polish": "realism r3 major (inlet cowl): (1) lip_r_sides 6 - the bottom / outboard / inboard lips "
                         "take a near half-round leading edge (capped at 0.45 x the lip depth) instead of a flat "
                         "face between R4 rounds; the top lip keeps lip_r 4 and its full-height face (D4 sight "
                         "lines); (2) end_slope_dx 10 / end_fillet_t 0.55 - the skin's last 45 % bends into the "
                         "rear body's own radial slope at its start (measured over 10 mm): a concave fillet into "
                         "the body instead of a ~30 deg crease (the body's flank splays outward from X 1290); a ray "
                         "whose fillet would come within 1 mm of the duct wall gets its slope halved until it fits; "
                         "over 2.5 -> 1.5 mm (1.0 brought the skin within 0.9 mm of the duct wall at X 1245 on the "
                         "top-outboard rays), so the skin's end is a panel line rather than a step",
            "skin_m0": 0.8, "lip_band_rings": 6,
            "lip_band_w2_r2": "W2 gate fix r2 (realism r2, major 'inlet_cowl'): with 2 band strips a red wedge stayed on "
                              "the cowl skin between the navy band behind the lip and the navy sidepod flank - its split "
                              "ran along the snapped shoulder ray, at another slope than the rear body's crease, and broke "
                              "at the cowl | body crease. All 6 skin strips now take the lower band (the cowl is the navy "
                              "inlet surround, lip = prow in every shipped palette), so the red | navy split starts at "
                              "that crease on the rear body's own shoulder crease, where the pinstripe starts too",
            "lod0": {"rays": 36, "corner_rays": 5, "lip_arc_steps": 2, "duct_mid_rings": 1,
                     "skin_t": [0.12, 0.3, 0.55, 0.75, 0.9, 1.0],
                     "skin_t_w3_polish": "one more skin ring (0.8 -> 0.75 + 0.9, +144 LOD0 triangles) so the end "
                                         "fillet into the body's slope (end_fillet_t 0.55) is sampled twice"},
            "gate_fix_w2_r1": "realism r1 (major 'inlet_cowl': a TV-screen picture frame - a uniform bezel on a flat "
                              "front wall with a hard crease to the sidepod skin, a red notch on the navy lip): the "
                              "skin now leaves the lip with a Hermite law (skin_m0 0.8: slope at the lip, 0 at the "
                              "body; hold unused) so it runs straight on towards the sidepod surface - flaring where "
                              "the body is wider, tucking under the overhanging top-outboard lip - with 5 skin rings "
                              "(first at 12 % of the run) and 2 steps per lip edge round (was a single 45 deg facet); "
                              "the first two skin strips take the lower band all round (lip_band_rings 2: >= 30 mm "
                              "behind the lip on the shortest run), so no canvas red touches the lip ring",
            "lod0_w2_note": "W2 (P-polish, W7 triangle reclaim): 44 -> 36 rays, 7 -> 5 per R22 aperture corner (4 x 22.5 "
                            "deg segments; the side runs keep their 16 rays): 1,928 -> 1,576 triangles",
            "lod0_gate_fix_r2": "realism r2 (minor 'inlet lip': faceted corners, a thick frame): the 44 rays now hit "
                                "every vertex of the aperture's R22 corners, 7 per corner (6 segments; even polar "
                                "angles gave ~2), and the other 16 run along the straight sides by length (same "
                                "triangle count); lip_r 6 -> 4 (a sharper leading edge)",
            "lod0_note": "44 rays, a 45 deg facet on each lip edge (smooth-shaded) and 4 skin rings: the LOD0 budget "
                         "(75,000; the first cut, 64 rays and 15 rings, took the cowls from 888 to 3,832 triangles). "
                         "`over` 2.5 mm covers the 44-ray chords' sag against the body's R78 creases at the junction",
            "lod1": {"rays": 24, "lip_arc_steps": 1, "duct_mid_rings": 0, "skin_t": [0.4, 1.0]},
            "what": "the inlet cowl as the sidepod's nose (p26/parts/inlet_cowl.py): radiator face -> duct -> the lip "
                    "(a D section: flat front face on the inlet face, both edges R lip_r, closed on all four edges; a "
                    "half-round lip let the D4 road rays through over the top lip; the top lip's outer edge leans "
                    "top_brow mm forward, so the rays grazing it at Z 598-601 under the mirror's inner stay meet it) "
                    "-> skin rings that "
                    "leave the lip along X (smoothstep weight, held for the first `hold` of the run) and end ON the rear "
                    "body's own section at body_start_X (+`over` mm, so the body's front cap edge stays inside the cowl), "
                    "clipped to Z >= z_min (RV-SIDEPOD floor 125 + 5) and buried `tub_bury` mm in the tub inboard -> a "
                    "last ring `sink` mm inside the body at body_start_X + last_dx (<= X 1298, RV-SIDEPOD). The radiator "
                    "face is the aperture clipped to `rad_margin` inside the body section (the aperture's top-outboard "
                    "corner reaches outside the body's shoulder: there the duct necks down and the lip overhangs). Duct "
                    "and radiator: carbon + matte flag; lip `lip`; skin by ray the body region it runs into",
            "why": "W1 gate fix (realism panel r1, BLOCKER): the rear-body loft started at X 1150 with a flat front cap that "
                   "stood inside the duct ahead of the radiator face (X 1157-1274) and 25-65 mm outboard of the lip's "
                   "outer edge: every ray through the aperture met a lit, livery-coloured wall, the outboard lip was cut "
                   "by it and the lower lip ended in mid-air. The body now starts at X 1290, 5 mm behind the radiator "
                   "face's rearmost point (X 1285, RV-SIDEPOD X <= 1300 caps the duct), so the radiator is the first "
                   "surface in the mouth; the lip is the forward-most and outer-most element and the flank grows "
                   "rearward from it"},
    },
    "body_half_width": {"X": [1300, 1450, 1650, 1850, 2100, 2400, 2650, 2900, 3350], "Y": [700, 700, 684, 648, 584, 500, 420, 340, 298],
                        "note": "W1: follows body_plan_W (W0-D 700 / 702 / 682 / 622 / 540 / 452 / 346 / 298 at X 1300 / "
                                "1550 / 1800 / 2100 / 2400 / 2650 / 2900 / 3350; before that the RV-filling 705 / 705 / "
                                "570 -> 348 / 298)"},
    "body_plan_W": {
        "X": [1150, 1290, 1400, 1480, 1650, 1850, 2100, 2400, 2650, 2900, 3350],
        "Y": [600, 632, 688, 700, 684, 648, 584, 500, 420, 340, 298],
        "interp": "pchip",
        "gate_fix_note": "W1 gate fix (realism r1: the body stood 25-65 mm outboard of the lip's outer edge at the inlet): "
                         "the loft now starts at X 1290 (sidepods.inlet.form) and its undercut crease starts at 632, "
                         "39 mm outboard of the lip's bottom-outboard edge (593) and inboard of its top-outboard edge "
                         "(633), then grows to the full 700 by X 1480 (was 640 / 700 at X 1150 / 1300, full width X "
                         "1300-1450), so the flank sweeps out of the lip instead of standing outboard of it. The mirror "
                         "rear stay's end (X 1340, Y 600, Z 560) still lands in the ramp (W 660 there). X 1150 is only "
                         "used by LOD2",
        "w1_note": "W1 (G2, review M5 'pontoon'): the full width now ends at X 1450 (the inlet, the mirror rear stay at "
                   "X 1340 and the wordmark's front keep 700 there) and the taper starts ~150 mm earlier and runs "
                   "~40 mm tighter over X 2100-2650 (584 / 500 / 420 against 622 / 540 / 452), so from above the body "
                   "pinches in right behind the radiators instead of holding a slab to X 1800; 340 at the X 2900 waist.",
        "what": "half-width of the rear-body loft at the undercut crease, as the generator builds it",
        "why": "W0-D (review: 'bathtub'): the W0-C plan filled the RV-EC plan almost exactly (705 from X 1300 to 1900 "
               "against 715, then a straight taper to an abrupt 560 -> 348 waist over X 2780 -> 2900). Now one continuous "
               "PCHIP coke-bottle: full width only over X 1300-1550 (the inlet and the wordmark's front), tapering from "
               "X 1600 through 622 at 2100 and 452 at 2650 to 346 at X 2900, where RV-EC steps to 350 (the old step "
               "would be a surface parallel to an X-plane ahead of XR-55, C3.8.2 h). PCHIP is monotone between the "
               "rows, so it never crosses the RV-EC plan line (715 -> 575 over X 1900-2900; margin >= 60 mm aft of "
               "X 2100) nor, aft of X 2900, the 350 -> 300 line (it falls faster: slope -0.18 at X 2900 against "
               "-0.11). X 1150 (640) sits 1.7 mm inside RV-SIDEPOD's plan line (900, 275) -> (1200, 715)."},
    "shoulder_crease_Z": {"X": [1300, 1600, 1880, 2150, 2400, 2650, 2900], "Z": [525, 512, 500, 476, 450, 420, 388],
                          "w1_note": "W1 (G2, M5): unchanged to the wordmark's end (>= 493 at X 1880, precheck 7), then "
                                     "falling faster (450 at X 2400 against 465) so the white flank band tapers with the "
                                     "undercut crease rising behind it",
                          "note": "W0-D: was [1300, 2300, 2900] -> [540, 470, 380]; the shoulder now drops from X 1900 "
                                  "(the wordmark needs the flank top >= baseline 364 + cap 112 + 15 = 491 up to X 1880: "
                                  "501 there) so the side view tapers with the plan; 390 at the waist keeps the ramp to the "
                                  "engine-cover side long enough for its R78 / R55 bands (a lower shoulder meets the 50 deg "
                                  "side further outboard). 525 / 512 at X 1300 / 1600 (was 540 / 520): with the ramp top "
                                  "held under RV-EC's Z 600 plane beside the cockpit (split_crease.cockpit_ramp_top_Z) a "
                                  "540 shoulder left the solved crease fold at 4 deg, too weak to read as a crease"},
    "ec_ramp_top_Z": {"X": [1838, 1900, 2000], "Z": [604, 585, 520], "interp": "pchip",
                      "interp_w2_note": "W2 (P-polish, surface fairness): PCHIP instead of linear - the kink at X 1900 was "
                                        "a crease along X in the ramp's inner corner beside the hoop",
                      "why": "W0-D (C3.8.2 b): at XC the rear-body contour switches in one 6 mm loft strip from the "
                             "cockpit-zone section (ramp top at the tub wall, Z 596, then buried) to the engine-cover "
                             "section (8 deg ramp meeting the 50 deg side at Z 560-580). Ring vertices around the ramp "
                             "top did not line up in height, so Z-planes 584-596 cut the cockpit-zone tops off as islands "
                             "(left and right differently: triangulation). Just aft of XC the ramp now steepens so it "
                             "meets the 50 deg side no lower than this line (604 -> 585 -> natural by X 2000); no split "
                             "crease there. The switch strip is otherwise unchanged (open problem: a proper blend)"},
    "xc_blend": {"X": [1838, 1938], "law": "smoothstep",
                 "why": "W1 (G2; W0-D open problem): the loft switched from the cockpit-zone contour to the engine-cover "
                        "contour in one 6 mm strip (X 1832 -> 1838), so beside the headrest the ramp dropped ~30 mm "
                        "(Z 585 -> 557 at Y 400) over 6 mm: a sheared step. Now the first engine-cover station CONTINUES "
                        "the cockpit-zone contour outboard of the tub wall (same shoulder, the crease at the same offset "
                        "with the fold solved at XC, the 8 deg prow facet carried inboard to the 50 deg engine-cover "
                        "side) and blends into the plain engine-cover contour with a smoothstep over these 100 mm. "
                        "Inboard of the tub wall the switch stays at XC: the tub ends at X 1830, so that part is the "
                        "engine cover's front face behind the headrest"},
    "crown": {"undercut": 0.02, "flank": 0.025, "crown_ramp": 0.02, "crown_ramp_at_crease": 0.01, "prow_facet": 0.0,
              "ec_side": 0.015, "top": 0.02, "max_turn_share": 0.35,
              "turn_share_note": "p26/crown.py max_turn_share: the two crowns at a rounded corner may take at most 35 % "
                                 "of its turning; at the waist the undercut crease turns only ~12 deg (a near-vertical "
                                 "undercut into the 7 deg flank) and full crowns flattened it to a 5 deg band that read "
                                 "R51 (C3.8.2 d: convex >= 75)",
              "ec_side_note": "0.015, not 0.025: the side's chord reaches 600 mm under the airbox, so 2.5 % is a 15 mm "
                              "bulge; at Y 400 it ate the whole margin to the RV-EC sidepod-top plane (C3.8.3 a)",
              "crease_note": "beside an ACTIVE split crease a crowned face turns its end tangent into the fold by 4 x crown "
                             "(rad): 0.02 + 0.015 ate 8 deg of the 7.5-12.5 deg solved fold (it read concave at X 1300). "
                             "There the crown ramp takes 0.01 (-2.3 deg) and the prow facet none, so the livery crease "
                             "stays a convex fold of >= 5 deg; aft of the arrowhead the whole ramp is one arc (crown_ramp)",
              "what": "spec 1.2 crown: sagitta / chord of each LOD0 half-section face (p26/crown.py); 'top' is the spine "
                      "crest, bulged symmetrically about Y 0 (the top centre rises crown x 2 x half-width)",
              "why": "W1 (G2): flat facets joined by radius bands read as CAD primitives; a 2-2.5 % crown gives every "
                     "panel a highlight gradient. Arcs of R ~ 5 x chord (convex) never approach the C3.8.2 d/e limits, "
                     "the fillets keep their design radii tangent to the arcs, and the ramp still rises inboard "
                     "everywhere (8 deg at the ends minus 4 x crown rad), so no Z-plane island (C3.8.2 b). LOD1/LOD2 "
                     "stay straight (no extra points: their budgets have no headroom)"},
    "lod0_edge_div": [1, 2, 1, 2, 2, 7, 1],
    "lod0_edge_div_w2_note": "W2 (P-polish, W7 triangle reclaim): the undercut 4 -> 2 interior points (a flat inclined "
                             "carbon plane under the sidepod, long-edge vertex AO is accepted there); the engine-cover "
                             "side and top entries are superseded on LOD0 by lod0_top_resample",
    "lod0_top_resample": {"n_side": 4, "j_seg": 4, "j_pad": 12.0, "j_arc_min": 12.0, "j_pad_min": 6.0, "n_side_upper": 2, "n_crest": 5, "n_top": 2,
                          "turn_mm_per_rad": 120.0, "tau_from_deg": -10.0, "late_w": 0.7,
                          "why": "W2 (P-polish: surface fairness X 1800-2150, realism r3; the roll hoop's rear taper "
                                 "in this loft): on LOD0 the top part of every station (the ramp's inner corner -> the "
                                 "centre) is resampled from a dense copy of the same chain: n_side points on the "
                                 "engine-cover side, a junction group of j_seg + 1 points (the hoop fillet in the merge "
                                 "zone: its tangent points spread to >= j_arc_min, a pad of >= j_pad_min each side, so an "
                                 "X-plane cut reads the fillet's radius; else a 2 x j_pad stretch of the side at the hoop "
                                 "wall's half-width, the group's zero-deflection limit, so the point rows run on through "
                                 "the zone's ends), n_side_upper points on the side above "
                                 "it, the crest arc tangent point to tangent point in n_crest segments (~7 deg each; was "
                                 "2 x 20 deg, whose facets broke the crest highlight) and n_top points on the top. In the "
                                 "merge zone the same count lies on the hoop taper at polar angles blended (weight w) "
                                 "from its own spacing by run + turn_mm_per_rad x turning (the crown needs points where "
                                 "it turns) and the plain chain's, so the zone ends on the plain stations point for "
                                 "point"},
    "lod0_edge_div_note": "W1 (G2, spec 5.2 E4: AO edge <= 80 mm on LOD0 bodywork): interior points per half-section "
                          "face (bottom, undercut, flank, crown ramp, prow facet, engine-cover side, top); W0-D was "
                          "[1, 2, 2, 2, 2, 2, 1], which left 120-200 mm runs on the undercut and the engine-cover side",
    "lod0_stations": 34, "lod0_station_min_gap": 20, "lod0_cap_cell": [300, 90],
    "lod0_stations_w2_note": "W2 (P-polish, W7 triangle reclaim): 38 -> 34 evenly spread stations and the XC blend's "
                             "extra stations every ~25 mm (1848 / 1872 / 1900 / 1925 dropped): each LOD0 station costs "
                             "~196 triangles since the top part got its crest band and the roll hoop's taper "
                             "(lod0_top_resample)",
    "lod0_cap_note": "W1 (G2, AO): the end caps [front X 1150, rear X 3350] are strips between rungs split into cells of "
                     "at most these mm (the mirrored grid cap's rungs spanned the section: 1280 mm edges, the longest "
                     "on the car); the front cap sits behind the inlet cowl and the chassis, so it stays coarse",
    "lod0_stations_note": "W1 (G2): evenly spread LOD0 stations before the extra ones below (registry default 44): the "
                          "31 extra stations already pack the inlet, the XC blend and the waist, and the finer rings "
                          "(lod0_edge_div) cost 24 triangles per station; 40 (with the sliver pruning below) keeps the "
                          "rear body under W0-D's triangle count (LOD0 was 79k on the 07:30 full build against 75k) "
                          "with station gaps <= ~70 mm",
    "lod0_extra_stations_X": [1200, 1250, 1400, 1500, 1600, 1700, 1860, 1886, 1912, 1938, 1952,
                              1970, 1990, 2000, 2060, 2110, 2190, 2260, 2300, 2400, 2650, 2780, 2840, 3100],
    "lod0_extra_stations_w2_note": "W2 (P-polish): 2000 (the roll hoop's handover station, engine_cover.airbox.hoop."
                                   "rear_taper.lod0_merge), 2060 / 2110 / 2190 / 2260 carry the hoop's rear taper, now "
                                   "part of this loft (gaps <= ~50 mm where the crown descends into the spine)",
    "lod0_extra_stations_r3_note": "gate fix r3: 1952 / 1970 / 1990 (was 2000) carry the cover's crest rise behind the "
                                   "kite duct; the roll hoop's rear taper and its junction fillet read the BUILT loft "
                                   "between stations (rear_body.loft_top_curve), so they need no stations of their own",
    "lod0_extra_stations_note": "W1 (G2): the XC blend's seven stations plus the W0 stations where the plan changes fast; "
                                "generated stations within lod0_station_min_gap of one of them are dropped (W0-D's list "
                                "left 5-15 mm slivers next to the evenly spread stations)",
    "top_plane_Z_inboard": {"X": [1300, 3000], "Z": [590, 360]}, "top_cross_fall_out_deg": 8,
    "undercut": {"crease_Z": 330,
                 "stations": {"X": [1400, 1880, 2150, 2400, 2650, 2900],
                              "top": [[700, 330], [660, 330], [590, 340], [500, 346], [420, 346], [340, 318]],
                              "floor": [[440, 52], [405, 52], [375, 52], [350, 52], [325, 52], [300, 52]]},
                 "w1_note": "W1 (G2, review M5 'pontoon': from the side a white slab of constant height sat on a black "
                            "band whose top, the undercut crease, ran flat at Z 330 then FELL to 260 at the waist, so "
                            "the band never tapered). The crease now holds Z 330 under the wordmark (to X 1880) and "
                            "then RISES to 346 before closing in at the waist (318), while the shoulder falls: the "
                            "white flank tapers from 195 mm at X 1300 to ~105 at X 2400 and ~70 at the waist, a wedge "
                            "that reads shrink-wrapped. The floor foot moves 30-50 mm inboard (440 -> 300), deepening "
                            "the undercut from the inlet back. The Y column of 'top' is informative (the crease's Y "
                            "is body_plan_W).",
                 "floor_note": "W0-C: the rear body's bottom sits at Z 52 inside the floor slab (Z 50-62, floor.py) with an "
                               "R8 foot, so the whole foot corner is buried and the visible junction is the undercut plane "
                               "entering the floor top (Floor / Engine Cover junction, C3.13.1). At Z 55 with R50 the foot "
                               "arc rose to Z 72, 10 mm of R50 above the floor: an exposed Engine Cover crease < R75."},
    "section_radii": {
        "floor_foot": 8, "undercut": 84, "shoulder": 78, "ramp_inner": 55, "spine_crest": 78,
        "undercut_w1_note": "W1 (G2): R78 -> R84. With crowned faces REG.EC.XPLANE_CURVATURE's band (chord / turning over "
                            "the band's vertices) also counts half a face segment's turn at each tangent vertex; on the "
                            "waist's 23-30 deg undercut crease that read R72.5 (limit 75, 3 % slack). R84 keeps >= 6 mm "
                            "over the limit as read; the true band radius is the design value",
        "cockpit_zone_ramp_inner": 75, "cockpit_zone_valley": 50,
        "rule": "C3.8.2 d/e (Engine Cover, X-planes outboard of Y 5): convex >= 75, concave >= 50; the design keeps a "
                "3 mm (convex) / 5 mm (concave) margin so tessellation never reads under the limit. Cockpit-zone values "
                "apply to the part buried under the tub (X < 1838).",
        "why_crest": "W0-C: the spine edge was R40 (a 50 deg fold at R75 needs a 36 mm tangent on the top face, and the "
                     "flat top was 30-70 wide): the crest is now an R78 band and the top never narrows below 2 x 40."},
    "split_crease": {"from": [1190, 615, 575], "to": [1980, 190, 800], "fold_deg": 12, "r": 150,
                     "inactive_on_plan_line": True,
                     "inactive_note": "W2 (P-polish, surface fairness): where the crease is inactive (no fold) its ring "
                                      "vertex stays on the plan line (clamped to the ramp's free run) instead of jumping "
                                      "to the ramp's middle in the steep / no-room stations - a pure vertex-distribution "
                                      "fix (the ramp's shape is unchanged) against the twisted quads beside the hoop",
                     "plan_source": "ostrie_line",
                     "ostrie_note": "W1 (G2, spec 1.2 / 5.7 item 1): the crease's PLAN line is the plan projection of the "
                                    "Острие line between its control points (1190, 615) and (1980, 190) (uniform "
                                    "Catmull-Rom with the neighbouring control points as tangent guides; W0 used the "
                                    "straight chord). It bows 20-30 mm outboard over X 1300-1550, so the solved fold is "
                                    "crisper (8.5-10 deg instead of 7.6) and the arrowhead's tip moves from X ~1575 to "
                                    "~1600. Recorded deviations (lead to confirm): the line's Z (575 -> 800) is not "
                                    "used - the crease sits on the ramp section, under RV-EC's Z 600 plane beside the "
                                    "cockpit (C3.8.3 a); the engine-cover shoulder segment (1980, 190, 800) -> (2600, 30, "
                                    "905) is not built - the spine crest edge follows engine_cover.spine (Y 110 -> 50, "
                                    "Z 700 -> 946) inside RV-EC's spine box; the fin TE matches the line in X / Z "
                                    "(3300, 819) -> (3356, 540) at |Y| <= 5 (the line's Y 8 would leave C3.8.2's "
                                    "curvature-exempt band)",
                     "r_note": "W0-D: R150 (not R75/78): the crease runs 28 deg to the X axis in plan and rises, so an X-plane "
                               "cuts it obliquely and reads a smaller radius (~R cos 31 deg, less between loft stations); "
                               "C3.8.2 d measures in X-planes, so the true band radius carries the margin",
                     "note": "physical crease = livery split prow|crown on the top; part of the Острие line",
                     "built_as": "W0-D (review: the prow|crown boundary was a staircase - region by face centroid against "
                                 "a straight plan line): a FEATURE CORNER of the rear-body half-section on the 8 deg ramp, "
                                 "at Y_split(X) = the plan line from 'from' to 'to'. It is a convex 12 deg ridge (R150, see r_note; "
                                 "Engine Cover convex >= 75 in X-planes, C3.8.2 d): the crown ramp outboard of it rises at "
                                 "8 + 12 = 20 deg, the prow facet inboard at 8 deg, so both still rise toward the tub (a "
                                 "falling facet made a local maximum: Z-plane sections broke into islands, C3.8.2 b). The prow region is every face inboard of the crease's "
                                 "middle ring vertex (a continuous edge loop along the loft), so the boundary is an edge "
                                 "loop by construction. Where the facet between the crease and the tub (or the ramp's "
                                 "inner corner) is narrower than min_facet, the fold and the prow strip end together at "
                                 "one station ring (the arrowhead's tip, truncated by the cockpit tub near X 1560). "
                                 "Alongside the cockpit (X < 1835) the FOLD carries on to XC as a min_facet strip beside "
                                 "the tub (the livery prow still ends at the arrowhead's tip) and steepens per fold_deg_X",
                     "cockpit_ramp_top_Z": {"X": [1150, 1832], "Z": [590, 598], "fold_deg_range": [6, 18],
                                            "why": "W0-D (C3.8.2 b, up to two sections in any Z-plane; C3.8.3 a, "
                                                   "RV-EC's top plane is Z 600 at XC): ending the fold at the arrowhead's "
                                                   "tip dropped the ramp top from 620 to 563 in 40 mm, so the prow tops "
                                                   "(up to Z 623 at X 1600) were islands in Z-planes 565-620. Beside the "
                                                   "cockpit the fold is now solved per station so the inner corner (the "
                                                   "ramp top at the tub) rises monotonically 590 -> 598 to XC: every "
                                                   "Z-plane contour of the side runs on into the engine cover, and the top "
                                                   "stays under the Z 600 plane at XC. Solved folds 7.5-12.5 deg (range "
                                                   "clamp 6-18)"},
                     "min_facet": 55.0, "edge_margin": 30.0},
    "louvres": {"style": "gill_panel", "count": 6, "X": [1945, 2045], "centre_Y": [440, 473], "w": 6.5, "pitch": 13,
                "gate_fix_r3_note": "7 slots X 1945-2075 on centre Y 430-440 -> 6 slots X 1945-2045 on Y 440-473: the "
                                    "engine cover's crest now rises behind the kite duct (engine_cover.spine.front), "
                                    "so its 50 deg side meets the ramp further outboard aft of X 1980 and the ramp's "
                                    "flat run narrows to ~95 mm by X 2045 (Y 426-522); the panel follows it outboard "
                                    "and ends 30 mm earlier, still inside RV-BW-APERTURE (outboard lip ~513 vs 524)",
                "len_taper": 10, "side_segs": 2, "depth": 6, "proud": 1.2,
                "lip": {"w": 4, "h": 3.2, "stations": 3, "region": "prow"},
                "lip_region_w2_gate_fix_r3": "brand-ads r3 (minor 'cheap cues'): dark slots between canvas-red lips read "
                                             "as a black-striped barcode sticker on the red ramp in every rear-3/4 crop; "
                                             "the lips take the lower band's navy, so the panel reads as one dark-navy "
                                             "vent insert with its slots",
                "budget_gate_fix_r3": "side_segs 3 -> 2 (R3.25 slot ends) and lip stations 4 -> 3: LOD0 budget for the r3 "
                                      "hoop junction fillets",
                "gate_fix_note": "W1 gate fix (realism panel r1, major: the three 240 x 22 slabs at 20 deg to X read as claw "
                                 "marks - kinked outlines, widths varying ~2x, crossing the shoulder and split creases, the "
                                 "lowest one notched). Now a gill panel on the sidepod's top ramp: 7 slots 6.5 wide at a 13 mm "
                                 "pitch, along the local flow (centre line (1945, 430) -> (2075, 440), the middle of the "
                                 "ramp's flat run between the R78 shoulder band and the R55 ramp-inner band: Y 301-553 at X "
                                 "1945, ~340-515 at X 2075), aft of the XC blend and the fading split-crease fold (both end at "
                                 "X 1938), the outer slots 10 mm shorter per step; dark matte carbon slots on the BUILT loft "
                                 "surface (RearBody.loft_top_z), each with a 4 x 3.2 mm lip in the ramp's colour on its "
                                 "outboard (upwind) edge. Inside RV-BW-APERTURE (the outboard lip at Y <= ~486 against 524)",
                "w1g2": {"count": 3, "X": [1850, 2300], "len": 240, "w": 22, "angle_to_X_deg": 20, "pitch": 55,
                         "Y": [320, 460], "proud": 1.5},
                "built_as": "W1: conforming dark stadium slots from `depth` under the crowned LOD0 surface to `proud` above "
                            "it (ladder caps across the slot; no boolean). W0 built flat 240 mm boxes on the four corner "
                            "heights, so the curved ramp swallowed their middles and they rendered as dashes",
                "aperture_rule": "C3.16.11 EC Louvre Cooling: inside RV-BW-APERTURE (plan polygon (1400,380) (2600,80) "
                                 "(2600,400) (1750,600) (1400,600)), exposed faces within 50 mm of the untrimmed surface"},
    "curvature": {"rule": "aft of X 1300 the 'sidepod' is Engine Cover bodywork (RV-EC): convex R >= 75, concave R >= 50 in "
                          "X-plane sections outboard of Y 5 -> shoulder, undercut and split creases are R75 bands (3 segments LOD0); "
                          "the inlet region (RV-SIDEPOD) needs convex >= 50, concave >= 100"},
    "flank_lean_in_deg": {"X": [1300, 2300, 2900], "deg": [10, 10, 7]},
    "ramp_slope_deg": {"X": [2100, 2200, 2300, 2400, 2500, 2650, 2800, 2950, 3100, 3200],
                       "deg": [8, 11.5, 20.5, 25.5, 23.5, 19.5, 15.5, 12.5, 9.5, 8], "interp": "pchip",
                       "solved": "W1: per station the least slope (1 deg steps) that keeps the R78 shoulder and R55 "
                                 "ramp-inner bands at full radius with >= 25 mm of flat ramp between them, + ~1.5 deg",
                       "why": "W1 (G2): aft of X ~2100 the 8 deg ramp between the R78 shoulder and the R55 ramp-inner "
                              "band shrank to a 6-20 mm sliver: a shelf that the fillets barely fit (C3.8.2 d/e) and no "
                              "room for the crown. Steepening it toward the waist turns the sidepod top into the "
                              "engine-cover side (both bands turn less, so the flat run comes back): the section wraps "
                              "the gearbox in one S instead of stepping onto a shelf. Forward of X 2100 (the arrowhead, "
                              "the cockpit strip, the XC blend) the ramp stays 8 deg"},
    "flank_lean_note": "W0-D: 4 -> 10 deg (7 at the X 2900 waist). The near-vertical flank read as a constant-height "
                       "pontoon slab from the side (review); the steeper lean shades the flank darker than the ramp above "
                       "it. At the waist the ramp between the shoulder and the engine-cover side is only ~88 mm long, and "
                       "the R78 shoulder + R55 ramp-inner bands need ~81 mm of it at 7 deg (C3.8.2 d/e)",
}

S["engine_cover"] = {
    "airbox": {
        "inlet_kite_YZ": {"top": [0, 915], "bottom": [0, 735], "side": [138, 840], "vertex_r": 24},
        "inlet_area_mm2": 24140, "inlet_plane_X": 1880, "inlet_face_lean_fwd_deg": 8,
        "bezel_w": 15, "bezel_r": 39, "lip_band_w": 15, "lip_region": "prow (was red in v1.0)", "bezel_on_deck": 2.0,
        "duct_depth": 55,
        "gate_fix_r2_note": "W1 gate fix r2 (realism r2, major 'roll hoop / airbox': still a mailbox / robot head - a "
                            "flat-crowned superellipse as wide at the top as at the middle round a small kite in a thick "
                            "red face): the kite grows from 17,240 to ~24,140 mm2 (top 900 -> 915, sides 108 -> 138 at Z 840, was 822) and "
                            "the bezel thins from 30 to 15 mm (corners R39), so the inlet is 35-37 % of the hoop's visible "
                            "front face (hoop.section.visible_face_note); the section tapers above the pos-3 camera band "
                            "(hoop.section.taper). The kite top stops at 915 (not the panel's ~925): the bezel top (~928) "
                            "and the fillet's face ring (fillet_face_pull, ~933) must both stay under Z 935, where the "
                            "roll structure's surface has to be tangent continuous (C12.4.2 c), and the bezel stays 40 mm "
                            "under the structure point (Z 968). duct_depth 120 -> 55: the taller kite's "
                            "duct would otherwise run into the 60 x 30 strap tunnel (X 1930-1990, Z 903-933); the filter "
                            "face ends at X <= 1924 at the tunnel's floor height",
        "bezel_on_deck_note": "W1 gate fix (realism r1, major 'roll hoop / airbox'): the bezel's bottom lobe (Z ~696) hung "
                              "below the hoop face and poked, crumpled, out of the engine cover, and the engine cover's top "
                              "(rising 715 -> 900 over X 1838 -> 2000) ran THROUGH the kite duct, so only its upper part "
                              "showed (an arch). Now the engine cover stays a low deck under the kite until behind the filter "
                              "face (spine.front) and every bezel point is held this far above the deck: the bezel ends on "
                              "the engine cover and the whole kite reads as the inlet",
        "bezel_r_note": "W0-D: the bezel ring is the kite's 30 mm offset, so its corners are R24 + 30 = R54 (it was built "
                        "with R24 corners again: a peaked top). Its top drops from Z 931 to ~924; the prechecks keep the "
                        "conservative R24 figure",
        "hoop": {"crown_Z": 970, "crown_flat_X": [1860, 1990], "front_face_X_min": 1832, "front_edge_r_max": 25,
                 "note": "Roll Hoop bodywork only has to lie in RV-ROLL-HOOP (C3.7.5), but the principal roll STRUCTURE "
                         "above Z 935 must be tangent continuous, with no concave radius and no convex radius under 20 "
                         "(C12.4.2 c); the hoop shell is that structure's outer surface",
                 "section": {"type": "tapered", "n": 3.0, "centre_Z": 822, "n_lower": 12.0,
                             "n_lower_note": "gate fix r3 (realism r3, major 'roll hoop / airbox': the n 3 lower half "
                                             "narrowed from 158 at Z 850 to 130 at Z 680 - an undercut under the hoop, "
                                             "a dark shadow line, the hoop read as a pod set ON the cover): below the "
                                             "centre the outline is an n 12 superellipse - a vertical wall at the "
                                             "half-width down into the engine cover (every X-station's half-width is "
                                             "non-increasing in Z); the corners it rounds are buried",
                             "rings": {"front": {"half_w": 158, "top": 970, "bottom": 690},
                                       "mid": {"half_w": 158, "top": 970, "bottom": 685},
                                       "rear": {"half_w": 60, "top": 940, "bottom": 700}},
                             "taper": {"p": 4.0, "k": 0.51, "m": 4.0, "k_rear": 0.0,
                                       "k_w2_note": "W2 (P-polish): 0.545 -> 0.51. The LOD0 rear taper is now part of "
                                                    "the rear-body loft (rear_taper.lod0_merge), whose X-plane sections"
                                                    " are Engine Cover sections for the validator (C3.8.2 d: convex >= "
                                                    "75): the crown radius half_w^2 p (1 - k)^2 / (2 (top - 822)) rises"
                                                    " from 69.8 to 81.1 (half-width at Z 950 73 -> 75, at Z 960 46 -> "
                                                    "48)",
                                       "law": "below the centre (Z 822) a superellipse of exponent n (as before); above it "
                                              "y = half_w * sqrt(1 - u^p) * (1 - k u^m), u = (Z - 822) / (top - 822): a "
                                              "vertical tangent at the side (G1 with the lower half), concave in u for "
                                              "every k in [0, 0.545] (convex outline, no inflection), and a round crown "
                                              "of radius half_w^2 p (1 - k)^2 / (2 (top - 822)). The rear taper blends k "
                                              "to k_rear with the same u^2 law, so its narrow rings keep R >= 20",
                                       "numbers": "front / mid rings: half-width 158 at Z 850, 156 at 870, 151 at 890 "
                                                  "(the pos-3 pods' inner faces stay at |Y| >= 131, C8.16: 120-170), 138 "
                                                  "at 910, 105 at 935, 73 at 950, 46 at 960; crown R ~70 (was a flat "
                                                  "crown 2 x ~120 wide)"},
                             "min_radius": {"front_mid": 68, "rear": 61,
                                            "note": "the outline's smallest convex radius: the crown (front / mid) and the "
                                                    "buried rear ring's crown (k_rear 0); the lower half's n 3 cheeks are "
                                                    "larger"},
                             "visible_face_note": "gate fix r2: the front ring's outline above the engine-cover deck is "
                                                  "68,550 mm2 above Z 720 (65,880 above 730); the kite's 24,140 is 35-37 % "
                                                  "of it (W1 r1: 17,240 of 72,170 = 24 %), the 15 mm bezel ~9,000",
                             "gate_fix_r2_note": "W1 gate fix r2 (realism r2: the r1 hoop still read as a rounded cube / "
                                                 "mailbox - the superellipse was as wide at the crown as at the middle): "
                                                 "the upper half now tapers from the pos-3 camera band (>= 150 at Z "
                                                 "850-890) to a round R ~70 crown - a rounded-trapezoid / teardrop "
                                                 "section, no flat top and no ears",
                             "gate_fix_note": "W1 gate fix (realism r1: the hoop read as a rounded cube, n 3.5 and 334 wide, "
                                              "around a small inlet): n 3.5 -> 3.0 (the cheeks round off, the crown stays "
                                              "flat at Y 0 and the structure point inside) and half-width 167 -> 158, so "
                                              "the bezel (half-width ~146) takes most of the face; the Z 950 section is "
                                              "still ~27,000 mm2 (limit 6,000) and the Z 910 hull holds its 70 mm square"},
                 "front_ring_ahead_of_face": 20, "front_edge_r": 25, "fillet_rings": 4, "fillet_face_pull": 37,
                 "front_ring_lower_behind_face": 20, "front_ring_blend_deg": [-25, 5],
                 "front_ring_lower_note": "gate fix r2 (realism r2: 'a small kite-shaped hole in a thick red face'): the "
                                          "W1 front ring stood 20 mm AHEAD of the inlet plane all round, so the red "
                                          "surround jutted forward of a recessed lip. Below the kite's side vertices "
                                          "(ray angle < -25 deg from the section centre) it now sits 20 mm BEHIND the "
                                          "plane, blended back to -20 by +5 deg: the lower lip stands proud and the "
                                          "cheeks sweep back into the engine cover; the crown's front edge (structure "
                                          "point, C12.4.2 c) and the pos-3 camera band are unchanged",
                 "fillet_face_pull_note": "gate fix r2: the fillet's lower tangent follows the front ring pulled this far "
                                          "towards the section centre on the upper rays (was a fixed 46): 37 keeps that "
                                          "ring under Z 935 at the crown (822 + 148 - 37 = 933) and >= 3 mm outside the "
                                          "thinner, taller bezel on every upper ray (the builder checks it)",
                 "front_edge_note": "W0-D: R25 (the design's own maximum) puts the fillet's lower tangent line at Z ~932, "
                                    "under Z 935: above it the structure's surface is fillet and crown only; the inlet face "
                                    "below keeps the bezel's shape",
                 "rear_taper": {"stations": 8, "to": "engine_cover", "X_end": 2330, "inset": 1.5,
                                "lod0_merge": {"X_start": 2000, "fillet_r": 52.0, "min_deflection_deg": 2.0,
                                               "handover_inset": 0.8, "cap_inset": 4.0, "cap_tilt": 0.08,
                                               "structure_block": {"X": [2002, 2094], "half_w": 62, "Z": [846, 926],
                                                                   "why": "C12.4.2 d (REG.ROLL_HOOP.SECTION_Z910 reads "
                                                                          "the hoop part): the strap tunnel (X 1930-1990) "
                                                                          "leaves the shell's Z 910 section 60 mm long "
                                                                          "ahead of it, so the structure's 70 mm square "
                                                                          "is this block behind it, buried in the loft's "
                                                                          "hoop zone behind the handover (92 x 124 at Z 910)"},
                                               "why": "W2 (P-polish, realism r3 major: the hoop read as a pod on the "
                                                      "cover, joined by a separate R50 fillet strip with two visible "
                                                      "lips): on LOD0 the rear-body loft itself carries the hoop from "
                                                      "X_start to X_end - every station there is the union of the "
                                                      "engine cover's own section and the r3 taper U = C + (1 - w) (H -"
                                                      " C) (radial about Z 822, H = the mid ring, w = smoothstep((X - "
                                                      "1990) / (X_end - 1990))) with a concave rolling-ball fillet (>= "
                                                      "R50, C3.8.2 e) where they meet, so the hoop walls, the fillet "
                                                      "and the engine-cover sides are ONE surface of one shell. The "
                                                      "hoop shell ends at X_start on a handover ring lying "
                                                      "handover_inset mm inside that station (its end cap buried, "
                                                      "cap_inset mm in and tilted, C3.8.2 h), just behind the strap "
                                                      "tunnel's rear wall (X 1990) and the kite duct; ahead of it the "
                                                      "airbox front meets the deck on a crease. LOD1 / LOD2 keep the "
                                                      "radial taper to the cover (stations, inset, clip); no junction "
                                                      "strip"},

                                "clip": {"half_y": 260, "z_min": 640},
                                "law": "gate fix r3: every taper ring is the radial blend r = r_C + (1 - w) (r_H - r_C) of "
                                       "the mid ring's outline H and the engine cover's OWN section C at that X (the "
                                       "rear body's top curve, inset 1.5 mm, clipped to |Y| <= 260 / Z >= 640), "
                                       "w = smoothstep((X - 1990) / (X_end - 1990)): the hoop surface converges onto "
                                       "the cover with zero slope difference at X_end (G1) and leaves the mid ring "
                                       "tangentially; C is read from the BUILT loft between its stations "
                                       "(rear_body.loft_top_curve), so the blend lands on the mesh",
                                "why": "realism r3 (major): the r2 taper ran to a buried 120 mm-wide ring at X 2150 - "
                                       "at Z 850 the half-width went 158 -> 111 (X 2120) -> 135 (the cover at X 2200), "
                                       "a neck 47 mm narrower than the hoop and 24 mm narrower than the cover behind "
                                       "it, and the crown ended in a notch ahead of the fin. Now the Z 850-900 half-"
                                       "width falls monotonically from the hoop to the cover and the crown top "
                                       "descends convexly (970 -> 922 at X 2330) into the spine"},
                 "junction_fillet": {"r": 50.0, "r_front": 4.0, "ramp_mm": 45.0, "X": [1938, 2300], "step": 24.0,
                                     "step_front": 17.0, "dense_to_X": 2050, "lift": 0.4, "ext": 2.5,
                                     "seg": 4, "min_deflection_deg": 2.5, "max_Z": 928.0, "fade_n": 4, "r_end": 6.0,
                                     "why": "gate fix r3 (realism r3: 'make the junction G1 with a concave fillet of at "
                                            "least R50'): a rolling-ball R50 fillet, solved per X-plane on slices of the "
                                            "two BUILT meshes (hoop and rear-body loft), lofted along both flanks as a "
                                            "closed crown-region strip 0.4 mm proud of both surfaces with 2.5 mm lips "
                                            "(a tangent-touching strip z-fought the facets it grazed); denser stations "
                                            "where the landing line climbs (ahead of X 2050); it ramps in from R4 at "
                                            "the hoop's front face, runs to where the surfaces meet within 2.5 deg and "
                                            "fades to R6 over its last 4 stations (no blunt end)"},
                 "w0d_note": "W0-D (C12.4.2 c): the W0-C hoop had sharp folds above Z 935 - the crown's front edge "
                             "(110 deg, R0), the crown shoulders in X-sections (the polar resampling of R25 corners at 9 deg "
                             "per ray left 1-2 points: R0 turns of 30 deg), the crown-to-rear fold (10.6 deg) and dents where "
                             "rings of different aspect were joined ray by ray. Now every outer ring is one superellipse "
                             "family (n 3.5, centre Z 822: smooth, convex, R >= 72 front/mid, >= 31 at the buried rear ring), "
                             "sampled at 72 rays on LOD0; each ray's station polyline is filleted at the crown's front "
                             "edge (R25, the front ring 20 mm ahead of the inlet face), and the rear taper to the buried "
                             "X 2150 ring is a smooth u^2 law instead of one straight ruling (the mid ring at X 1990 stays "
                             "a station: it is the strap slot's rear wall)"},
        "pos3_housing": {"front_X": 1884, "len": 100, "Z": [852, 888], "tail_h": 18, "tail_from": 0.5, "proud": 13,
                         "depth": 17, "edge_r": 5, "edge_segs": 3, "corner_r": 10, "corner_segs": 3, "lens_r": 7,
                         "lens_proud": 3, "lens_seg": 10,
                         "why": "W2 (P-polish, realism r3 minor: position-3 camera pods as housings - the r3 teardrop "
                                "blisters still grew out of the hoop like bumps): a mounted housing on each flank - a "
                                "rounded-rectangle side outline (R10 corners) tapering to an 18 mm tail over its rear "
                                "half, its outer face 13 mm proud of the hoop's side with R5 edges, a flat front face "
                                "with a dark R7 lens 3 mm proud. Body colour (crown). cameras.pos3_pods (common) keeps "
                                "the regulation placement: front X 1884 (C8.16 1830-2130), Z 852-888 inside 840-900, "
                                "the inner face 17 mm inside the hoop side (|Y| ~134-141, C8.16 120-170)"},
        "structure_point": [1885, 0, 968], "structure_rules": [
            "C12.4.1 a: structure at [XC+55, 0, 968] -> inside the solid band, >= 30 mm from the bezel",
            "C12.4.2 b: horizontal section at Z 950 >= 6000 mm2, and no smaller below (bodywork proxy: no inlet cut above Z 937; "
            "the bezel top is ~929 since gate fix r2)"],
        "strap_opening": {"X": 1960, "Z": 918, "w": 60, "h": 30,
                          "note": "W0-C: Z 930 -> 918 (slot Z 903-933). C12.4.2 c: above Z 935 the roll structure's "
                                  "surface must be tangent continuous with no concave radius, so the slot stays under 935; "
                                  "it clears the airbox duct top (~894) and the engine-cover crest under the hoop (~893 at "
                                  "X 1990). X 1930-1990: its rear wall is the crown-end station. Built by construction "
                                  "(no boolean). C12.4.2 b/d areas are convex hulls, so the slot does not reduce them."},
        "planform_half_Y_max": 170,
    },
    "spine": {"X": [2150, 2330, 2600, 2900, 3150, 3350], "Z": [946, 922, 800, 632, 575, 520],
              "Z_w1_note": "W1 (G2): 950 / 930 -> 946 / 922 at X 2150 / 2330, with the narrower crest (top_half_w) "
                           "the 50 deg side then crosses Y 400 >= 8 mm under the RV-EC sidepod-top plane; the buried "
                           "roll-hoop rear ring (top 940, half-width 60 at X 2150) stays inside",
              "Z_note": "W0-C: 690/600 -> 632/575 at X 2900/3150. Behind the coke-bottle step (W 348 at X 2900) the 8 deg "
                        "downwash ramp met the 50 deg engine-cover side after 32-80 mm, too short for the R78 shoulder + R55 "
                        "ramp-inner bands (86 mm): a lower spine moves the side line down/inboard so the ramp is >= 86 mm",
              "top_half_w": {"X": [2150, 2450, 3350], "Y": [50, 50, 40]}, "side_fall_deg": 50,
              "front": {"X": [1838, 1860, 1900, 1938, 1952, 1970, 1990, 2050, 2100],
                        "half_w": [235, 225, 185, 158, 150, 72, 60, 55, 52],
                        "Q_law": {"X": [1838, 1900, 1938, 1960, 1985, 2010, 2050, 2100],
                                  "Q": [994.7, 940.0, 913.0, 905.0, 915.0, 942.0, 982.0, 1001.0],
                                  "why": "W2 (P-polish, surface fairness X 1800-2150): the visible engine-cover side "
                                         "outboard of the crest is z = Q - tan50 y; Q (= Zs + tan50 hw) from the two "
                                         "tables below dipped to a flat 905 over X 1952-1970 and turned up at 1.55 mm/mm "
                                         "there, so the ramp's inner corner beside the hoop jumped ~65 mm outboard in "
                                         "40 mm (kinked highlights on the sidepod top). Up to X 2100 the crest height is "
                                         "now Q(x) - tan50 hw(x) with this smooth Q (same end values: the tub corners at "
                                         "XC, the spine at X 2100; the crest stays under the kite duct and the strap "
                                         "tunnel, both inside the hoop shell)"},
                        "Z_X": [1838, 1920, 1938, 1952, 1970, 1990, 2050, 2100],
                        "Z": [715, 722, 725, 727, 820, 868, 925, 942],
                        "gate_fix_r3_note": "realism r3 (major 'roll hoop / airbox'): the cover stayed a low deck "
                                           "(Z 731, half-width 85) under the whole hoop and leapt to the spine (946) "
                                           "over X 2010 -> 2150, so the hoop's flanks overhung a narrow pedestal and "
                                           "the cover's crest ran up inside a pinched taper. Behind the kite duct's "
                                           "filter face (X ~1950 at the kite bottom) the crest now rises inside the "
                                           "hoop to 868 at X 1990 (the strap tunnel floor is 903) and 942 at X 2100, "
                                           "and narrows (158 -> 52), so the cover's 50 deg sides meet the hoop's "
                                           "vertical walls on a line rising from Z ~718 (X 1970) to ~817 (X 2150): "
                                           "the hoop's walls run down INTO the engine-cover shoulders. Outboard of "
                                           "the hoop the cover barely moves (|Y| 200: Z 670 -> 665 at X 1952 -> "
                                           "1970). Ahead of X 1952 unchanged (the deck stays under the kite)",
                        "Z_gate_fix_note": "W1 gate fix (realism r1, airbox): Z 715 -> 900 over X 1838 -> 2000 ran the "
                                           "engine cover's top through the airbox duct (kite Z 735-900, face X ~1880, "
                                           "filter face ~X 2000): only the kite's upper part showed and the bezel's bottom "
                                           "lobe poked out of the cover. The top now stays a deck under the kite (715 -> "
                                           "722 -> 731) until behind the filter face and rises to the spine (946 at X "
                                           "2150) inside the hoop's rear taper, which hides it",
                        "why": "W1 integration (G1 -> G2 request): the tub's rear corners (rim top 718-725 at |Y| 200-250, "
                               "701 at 345, X 1780-1830) stood 100-120 mm above the engine cover just aft of XC (Z ~600-617 "
                               "there): a navy box with a flat rear face beside the headrest. The engine-cover top now starts "
                               "wider (half-width 235 at X 1838, was 110; Z 715, was 700) and narrows to the spine by X "
                               "2000 (85; the table then goes on at 50 from X 2150), so a shoulder runs back from each "
                               "corner at ~Z 720-735 over |Y| ~200-250 and fades into the engine-cover side. At XC the top "
                               "is 718 / 697 / 641 / 598 at |Y| 200 / 250 / 300 / 345 (tub 718 / 717 / 711 / 701; was "
                               "617 / 610 / 603 / 597). Limits: the 50 deg side stays under RV-EC's sidepod-top plane at "
                               "|Y| 400 (C3.8.3 a; 588 at XC as before), and 235 is the widest start that keeps G2's XC "
                               "blend (first ring = last cockpit ring outboard of the tub, <= 3 mm) and one Z-plane "
                               "section over Z 560-640 (265 broke both: 5.65 mm, 2 sections at Z 594.5). The outer ~100 "
                               "mm of each tub corner (|Y| 250-345) still steps down 20-100 mm (open, G1 + G2)."},
              "top_half_w_w1_note": "W1 (G2, C3.8.3 a / RV-EC: outboard of Y 400 the Engine Cover lies under the plane "
                                    "Z 600 at XC -> 350 at XR - 50): with the crest edge at Y 70 the 50 deg side "
                                    "crossed Y 400 up to 17 mm ABOVE that plane over X 2150-2380 (Z 553 against 539 at "
                                    "X 2200). REG.EC.SIDEPOD_TOP read vertices only and the side had none between the "
                                    "ramp band and Y 380, so it passed. A 50 mm crest edge (100 mm flat top, still > 2 x "
                                    "the R78 band's 36 mm tangent) puts the side at Y 400 5-16 mm under the plane; the "
                                    "rule now samples the surface (edges every 5 mm)",
              "top_half_w_note": "W0-C: 30 -> 40 at X 3350 so the R78 crest band (tangent 36.4 mm on the top face) fits "
                                 "at every station (C3.8.2 d: convex >= 75 outboard of Y 25)"},
    "cooling_exit": {"face_X": 3350, "Y_half": 150, "Z": [390, 520],
                     "rule": "EC rear exit aperture must lie rearward of XR-55 (X 3345); no X-plane-parallel surface ahead "
                             "of X 3345 (C3.8.2 h) - v1.0 had it at X 3250-3350"},
    "convex_r_min": 75, "concave_r_min": 50, "curvature_rule_plane": "any X-Plane outboard of Y 5 (C3.8.2 d,e)",
}

S["fin"] = {
    "thickness": 10,
    "thickness_note": "W0-C: 16 -> 10. The fin is Engine Cover bodywork (it covers RS-EC, C3.8.2 c); its X-plane section "
                      "is exempt from the curvature rules only inboard of Y 5 (C3.8.2 d/e), and between Y 5 and 25 it would "
                      "need R >= 25 (f iii), impossible on a plate. |Y| <= 5 keeps the whole plate in the exempt band.",
    "top": {"X": [2030, 2090, 2150, 2330, 2500, 2925, 3250, 3300], "Z": [963, 968, 968, 968, 948, 858, 820, 819]},
    "front_bottom_Z": 900,
    "top_gate_fix_r3_note": "realism r3 (major): the fin began as a separate flat plate at X 2150 behind a dip in the "
                            "hoop's crown. It now starts at X 2030 INSIDE the crown (top 963 under the crown's ~966) "
                            "and rises to 968 by X 2090 while the crown descends, so the fin grows out of the crown's "
                            "trailing slope and the side-view top line runs on from the hoop (970) to the fin (968) "
                            "without a notch. Ahead of the spine (X < 2150) the fin's buried bottom is front_bottom_Z. "
                            "A lateral root fillet >= R30 is not possible here: the fin must stay within |Y| <= 25 "
                            "(C3.8, REG.EC.FIN_WIDTH) and on the flat spine crest an R30 fillet needs |Y| 35",
    "trailing_edge": {"from": [3300, 819], "to": [3356, 540]}, "te_band_w": 50, "te_band_region": "blade",
    "must_cover_RS_EC": [[2150, 967], [2400, 955], [2925, 850], [3250, 815], [3325, 575], [3347, 570]],
}

S["tail"] = {
    "side_poly_XZ": [[3290, 112], [3290, 345], [4155, 345], [4155, 180], [3850, 180], [3695, 166]],
    "top_line": [[3290, 345], [4155, 345]], "bottom_line": [[3290, 112], [3695, 166], [3850, 180], [4155, 180]],
    "side_poly_note": "W0-D. (1) C3.9.1 b: forward of XR + 295 (X 3695) the Tail must be hidden from below by the Floor "
                      "Body; the W0-C tail followed the RV floor down to Z 0 inside the diffuser tunnel (roof Z 50 -> 165), "
                      "so all of its underside was visible from below. Its bottom now runs over the diffuser roof "
                      "(roof 50 + 115 (X - 2875) / 825: tail 112 over 107.8 at X 3290, 166 over 164.3 at X 3695), then to Z 180. (2) C3.9.2 f: "
                      "the tailpipe must stay unobstructed internally; the old tail top (Z 500 -> 380) ran through the "
                      "pipe's bore, so the crash structure's top is now Z 345, under the pipe (bottom >= 350)",
    "half_w": {"X": [3290, 3410, 4155], "Y": [145, 145, 60]}, "corner_r": 20, "corner_r_max": 38,
    "corner_r_note": "W1 (G2): the section's corner radius is min(corner_r_max, 45 % of the height, 90 % of the "
                     "half-width): R38 over most of the length instead of R20 everywhere, so the crash structure reads "
                     "moulded, not a box; RV-TAIL is unaffected (rounding only removes material)",
    "lod0_stations": 12, "lod0_edge_div": 2,
    "half_w_note": "W0: 62 -> 60 at X 4155 (RV-TAIL half-width runs 145 at X 3410 -> 60 at X 4160, i.e. 60.6 at 4155)",
    "rain_light": {"centre": [4155, 0, 300], "lens": [96, 44], "bezel": [112, 60], "bezel_r": 8, "light_id": 1,
                   "w1_note": "W1 (G2): lens 130 x 50 -> 96 x 44 and bezel 150 x 70 -> 112 x 60 (R8 corners): RV-TAIL is "
                              "121 mm wide at the rear face (half-width 145 at X 3410 -> 60 at X 4160), so W0-D's bezel "
                              "stood 14 mm outboard of it (REG.TAIL.RV reported it, not gated; it is gated now). The "
                              "rain light is an FIA-supplied component (C14.3); only its position is regulated, so the "
                              "lens size is ours"},
}

S["exhaust"] = {"exit": [3795, 0, 420], "inner_d": 110, "outer_d": 115, "tilt_up_deg": 1.5, "from_X": 3352,
                "bore_constant_len": 370, "finish": "metal (finish flag 2)",
                "w0d_note": "W0-D (C3.9.2): c. wall 0.5-3 mm -> outer D115 (was D126, an 8 mm wall); e. a circular "
                            "internal section of constant diameter over the LAST 370 mm (the bore was 120 mm) -> the pipe "
                            "starts at X 3352 against the engine cover's cooling-exit panel and the D110 bore runs its whole "
                            "length (443 mm); its bottom clears the RV-TAILPIPE floor (Z 350) by 0.9 mm at the front end",
                "bracket": {"X": [3700, 3728], "Y_half": 8.0, "Z": [335.0, 361.5],
                            "blade": {"corner_r": 7.5, "corner_segs": 2, "edge_r": 2.0,
                                      "why": "W2 gate fix r2 (realism r2 minor): a rounded strut, not a cube; the pipe's "
                                             "2.5 mm wall stays (C3.9.2 c: 0.5-3 mm), so no thick exit lip"},
                            "rule": "C3.9.2 g: over its last 150 mm the tailpipe is a single tailpipe plus one support that "
                                    "lies in RV-TAILPIPE-BRACKET ([30, 25, 80] box, free orientation, App. C2 33.8) and "
                                    "intersects both the tailpipe and the Tail; the top stops inside the pipe wall (bore "
                                    "bottom ~363) so the bore stays unobstructed (f)"}}
