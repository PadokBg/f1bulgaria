"""Shared sections of p26_design.json: document metadata, reference planes, legality pose and the fixed game scale,
overall envelope, design language, FIA camera positions, number panels, livery (regions, palettes, marks), LODs,
budgets and the acceptance numbers.

Several groups read these (e.g. `cameras`: the position-1/2 pods are built by g1 parts, the T-cam / position-3 pods
and the rear lens by g2 parts), so a change here is a cross-group change: say so in the wave report.
Units: FIA car frame, mm, unless a key ends in _game (metres, glTF/game frame). Composed by make_design.py.
"""

S = {}

S["_meta"] = {
    "name": "Падок P26", "spec_version": "1.2.0", "date": "2026-09-24",
    "units": "mm, FIA car frame (X rearward from front axle, Y to the driver's right, Z up, Z=0 = reference plane / plank top) "
             "unless a key ends in _game (metres, glTF/game frame: +Z forward, +Y up, +X driver's left)",
    "regs_source": "../regs_2026_envelopes.json + ../regs/c20.txt (FIA 2026 Section C Issue 20, 05.08.2026)",
    "rule": "Every number is a DESIGN choice inside a regulation envelope; the generator validates against the regulations "
            "and fails the build on any violation. regs_check.py is the pre-mesh check of this file.",
    "changelog_1_1": [
        "A1 FW endplate top follows the RV-FWEP-BODY 23.5 plane (rises rearward), TE follows the tyre cylinder",
        "A2 illegal top plate removed; inner footplate Y560-750 Z<=118, outer footplate Y750-898 Z<=168 cover RS-FWEP-TOP",
        "A3 airbox inlet top 900 (was 955), kite with R24 corners, solid hoop band 900-970 holds the C12.4.1 point",
        "A4 rear-wing stack re-laid (v1.0 did not fit Z725-880 with slot 10); hinge moved to X3915 Z830 per C3.11.7 b ii",
        "A5 cockpit entry template is a keep-out volume (minimum opening), envelope key renamed",
        "D2 nose/chassis top raised to arc-8..-44: the deck reads above the steering-wheel rim from the game's own eye and "
        "wheel framing (lead decision D2, CAR_PRESENCE; p26/precheck.py + the POV harness)",
        "E1 livery regions carried in COLOR_0.A; atlas holds Padok marks only (2048x512)",
        "B1/B3/C2 marks re-planned: flaps bone on both surfaces, red limited to 3 motifs per view, wordmark = Exo 2 900 + baseline dot",
        "FW hinge now derived from el2 LE (v1.0 listed X-1080, 100 mm ahead of the flap)",
        "found in v1.1 checks: sidepod inlet 285 tall > 250 aperture box; louvres outside RV-BW-APERTURE; cooling exit ahead "
        "of X3345; rear-body creases need R75 (Engine Cover rule); endplate/fin/driver-code mark sizes did not fit their faces",
    ],
}

S["planes"] = {"XA": -100, "XF": 0, "XC": 1830, "XPU": 2210, "XR": 3400, "XDIF": 3400}

S["pose"] = {
    "front_wheel_centre_Z": 305, "rear_wheel_centre_Z": 255, "ground_Z_front": -47.5, "ground_Z_rear": -100.0,
    "rake_deg": 0.885, "camber_front_deg": -3.0, "camber_rear_deg": -1.0,
    "export": "rotate about the lateral axis through the front contact line so both contact lines lie on one plane, "
              "then map to the game frame and scale",
}

S["scale"] = {
    "model_target_length_game": 4.6, "real_length_after_rake": 5417.3, "game_scale": 0.849136,
    "rule": "gameScale is FIXED at game_scale (lead decision W0: s = 0.849136, MODEL_TARGET_LENGTH 4.6, no RACE_VERSION "
            "bump). The generator exports at this scale and only takes the bounding-box centre (x_mid) from the geometry; "
            "the built length after rake must then give 4.600 +- 0.001 m (spec 5.5), which the build checks.",
    "rule_w0d_note": "W0-D: was 'gameScale = 4.6 / bbox length, refitted by the generator' (0.849006 on the W0-C blockout, "
                     "-0.015 %), which contradicted the lead decision; validator GAME.* rules and the POV harness now read "
                     "s and x_mid from report.frame instead of design constants",
}

S["envelope"] = {
    "nose_tip_X": -1265, "rear_most_X": 4155, "rear_most_part": "rain-light lens rear face (XDIF+755)",
    "width_overall": 1896, "wheelbase": 3400, "track_front": 1540, "track_rear": 1470,
}

S["design_language"] = {
    "fold_angle_palette_deg": [12, 20, 50],
    "fold_rule": "every crease between two flat or crowned faces is one of the palette angles "
                 "(spine 12 = 2 x 6 deg cross-fall; chine, split crease 12; halo/mirror/airbox chamfers 20; engine-cover sides 50). "
                 "Surface leans and rakes are chosen so the folds land on the palette.",
    "crown": {"big_panels_pct": [2.0, 3.0], "both_directions": True,
              "note": "bulge polygon edges between stations as well as along the loft, so highlights travel"},
    "radius_band_segments": {"lod0_min": 3, "lod1": 1},
    "ostrie_line": {
        "what": "one G1 3D spline that generates the nose chine, the flank chine, the split crease, the engine-cover shoulder "
                "and the fin trailing edge; seen from the side it is a single rising line that drops at the fin TE",
        "control_points": [[-1265, 112, 162], [-500, 139, 290], [500, 205, 420], [980, 263, 460], [1190, 615, 575],
                           [1980, 190, 800], [2600, 30, 905], [3300, 8, 819], [3356, 8, 540]],
    },
}

S["cameras"] = {
    "tcam": {"X": [1905, 1975], "chord": 70, "w": 110, "stem_h": 26, "stem_thick": 16, "bar_thick": 12,
             "antenna": {"h": 70, "rake_deg": 35, "chord_root": 28, "chord_tip": 12, "thick": 4, "root_X_from_front": 42},
             "colour_slot": "tcam",
             "gate_fix_note": "W1 gate fix (realism r1: a 110 x 60 wedge box with three identical 90 mm vertical blades read "
                              "as a comb crowning the chase / TV silhouette): a low aerofoil T - a streamlined stem 26 mm "
                              "over the crown carrying a 110 mm horizontal aerofoil bar (chord 70, 12 thick, tapered tips) "
                              "- and ONE fin antenna raked back 35 deg (70 tall, chord 28 -> 12). Front X 1905 (C8.16 "
                              "position 4: <= 1910); the bar top is Z 1008, the antenna tip ~1078 (was 1120)"},
    "pos3_pods": {"X": [1884, 1974], "Z": [850, 890], "inner_Y": 140, "size": [50, 40, 120], "proud": 4, "depth": 20,
                  "style": "blister", "bulge": 16, "lens_r": 6.5, "outline_pts": 12, "lens_seg": 8,
                  "gate_fix_r3_note": "realism r3 (minor): the flush pods (a black pill under the strap opening) read as "
                                      "eyes / stickers. Each is now a body-colour (crown) teardrop blister - nose circle "
                                      "R20 at X 1884, sharp tail at X 1974, 16 mm bulge - with a dark R6.5 lens facing "
                                      "forward from its front slope; the base lies 20 mm inside the hoop side (inner "
                                      "face |Y| 131-138, C8.16: 120-170). X 1872 -> 1884: the blister starts behind the "
                                      "crown's R25 front-edge fillet. The light-grey rectangle above it is the C12.4.2 "
                                      "strap opening (60 x 30, through the hoop), a regulation item that stays",
                  "gate_fix_note": "W1 gate fix (realism r1: capsules glued on): flush pods whose outer face follows the "
                                   "hoop's side 4 mm out (<= 5) and whose inner face is 20 mm inside it (|Y| ~134-138, "
                                   "C8.16 position 3: 120-170); X 1840 -> 1872 so they start behind the hoop's front "
                                   "ring (they stood ahead of the face)"},
    "pos2_nose": {"X": [-362, -236], "Y": [118, 214], "Z_above_top": [-40, 30], "Z_max": 550, "left": "camera", "right": "housing",
                  "style": "thin horizontal aerofoil blade from the nose shoulder, LE swept 32 deg; a teardrop lens pod "
                           "on the camera side's leading edge (gate fix r2; nose_chassis.form.pos2_pod)"},
    "pos1": {"at": [905, 0, 660], "size": [40, 30, 30], "note": "behind the halo fixing, facing the driver",
             "seat_Z": 635.0,
             "seat_w3_polish": "W3 polish (realism r3 minor 'pos-1 pod floating on a stalk'): the pod's bottom (Z 645) "
                               "stood 6.5 mm over the deck (spine 638.5 at X 905) with only the halo plinth's narrow "
                               "top under it; vertical walls now carry the section down to Z 635 (3.5 mm under the "
                               "spine, buried at every |Y| <= 15), so it sits on the deck. Top, X and Y unchanged "
                               "(REG.CAM.POS1 reads the pod's centre: on Y 0, X 855-980)",
             "chamfer": {"deg": 20, "fold_r": 4, "end_rake_deg": 20,
                         "why": "W1 gate fix (realism r1: the pod still read as a black box at the pillar foot in the "
                                "driver's view): a 20 deg chamfered section (fold palette) with R4 folds and raked ends; "
                                "prow tone. The keyline now ends in a point at X 700, where the halo plinth's top starts "
                                "to hide the deck from the eye (nose_chassis.keyline.taper), so no red sliver shows "
                                "beside the pod"},
             "shape": "rounded box, R8 edges in the Y-Z section, prow region",
             "shape_note": "W0-D (review POV artefact): the plain carbon cube read as a black block at the pillar foot; "
                           "rounded and in the prow tone it reads as part of the deck"},
    "pos5_360": "omitted (optional equipment, would sit on the aim line)",
    "pos6_rear": {"at": [4150, 0, 230], "lens_d": 30,
                  "at_note": "W0-D: (4155, 355) -> (4150, 230). The crash structure's top is now Z 345 (under the tailpipe), "
                             "so the lens moves below the rain light (bezel Z 265-335) to stay in the RIS (C8.16: 'in RIS "
                             "facing rearwards'), flush with the tail's rear face: at X 4155 and Z 230 the rake would make it "
                             "the rear-most point and stretch the model 1 mm past the 4.600 m frame"},
}

S["numbers"] = {
    "canvas_px": [512, 256], "encoding": "linear coverage mask: R number ink, G code ink, B safety-decal ink",
    "font": "Exo 2 900 (loaded via document.fonts from the site's fonts.bunny.net CSS), fallback Arial 700",
    "cells": {"nose_number": [0, 0, 256, 128], "fin_number": [256, 0, 256, 128],
              "name_code": [0, 128, 384, 128], "safety_decal": [384, 128, 128, 128]},
    "panel_cells": {"nose_number": [0, 0, 256, 128], "fin_number": [256, 0, 256, 128],
                    "driver_code": [0, 128, 384, 128], "safety_decal": [384, 128, 128, 128],
                    "note": "W0-C: generator panel name -> cell (the same rectangles as cells; the code panel is "
                            "'driver_code' in the generator); flag-3 faces carry UVs into these cells, everything that is "
                            "neither a mark nor a number panel carries UV 0"},
    "panels": {
        "nose_number": {"X": [-640, -420], "on": "nose top, digit height along X, reads from the front", "digit_h": 160,
                        "stroke_min": 25},
        "fin_number": {"X": [2980, 3220], "baseline_above_spine": 20, "both_sides": True, "digit_h": 160,
                       "why": "fin clear height above the spine is 127-173 at X2600-2900 (v1.0 place); 185-246 here"},
        "name_code": {"X": [1530, 1656], "Z": [602, 644], "on": "cockpit sides, the flat tub wall ahead of the halo's "
                      "rear mount", "letter_h": 32, "both_sides": True,
                      "why": "v1.0 place (X1150-1450 below the rim) is only ~50 mm tall",
                      "gate_fix_r3": "realism r3 (major) + brand-ads r3 (major): at X 1500-1780 / Z 600-680 the panel "
                                     "wrapped ~50 deg of the tub's rim shoulder (face normals (0.63, -0.51, 0.59) .. "
                                     "(0.997, 0, 0.07)) and the halo's rear leg / mount (X >= 1698) crossed it in "
                                     "side view; its white field (face-selected) read as a torn decal. Now: the flat "
                                     "band of the tub's outer wall between the sidepod ramp top (Z ~598) and the rim "
                                     "shoulder (Z ~648) - normal spread ~5 deg - ending at X 1656, 42 mm clear of the "
                                     "mount; 126 x 42 keeps the canvas cell's 3:1; white ink straight on the canvas "
                                     "red (no field, numbers.fields_gate_fix_r3), 32 mm letters"},
        "safety_decal": {"at": [700, -95], "d": 80, "side": "left (FIA -Y)", "ring_only": True, "ring_w": 8,
                         "note": "the only graphic allowed on the anti-glare deck (regulation item), outline ring only: "
                                 "the canvas B channel draws an 8 mm ring, never a filled disc or square (brand-ads r3: "
                                 "the review renders showed a filled white square)"},
    },
    "ink_rule": "per panel: the palette colour with the highest contrast to the ground under it (the number_field if "
                "the palette has one, else the region) among {crown, prow, blade, #F4F2EC, #16181D}; contrast >= 4.5:1, "
                "or >= 3.0:1 for glyphs at least large_glyph_mm tall (WCAG 2.x AA large text / non-text graphics; every "
                "car number and code glyph is 70-160 mm, the safety decal is a graphic)",
    "large_glyph_mm": 60,
    "fields_gate_fix_r3": "livery C carries NO white number fields (brand-ads r3 + realism r3, majors): the blank fields "
                          "were the brightest elements on the car, read as stickers, and - selected by face centroid - "
                          "had stepped, notched outlines. The ink (C: white #EFEFEC) sits straight on the canvas red "
                          "(4.3:1, large-glyph rule) or on navy (8.4:1); the glyph edges come from the runtime canvas, "
                          "never from the tessellation. A / B keep their number_field as data. Wave 4: a panel's "
                          "flag-3 faces must contain the canvas cell's glyph box (the cells keep >= 8 % padding). "
                          "Gate fix r3 kept one exception, a white tab under the 32 mm driver code on the tub; W2 "
                          "(lead decision W2) drops it: the code is 60 mm SDF ink on the navy chassis side (8.4:1)",
    "panels_w2": "W2: the Padok numbers and the driver code are placed by livery.padok_marks (number_nose, number_fin, "
                 "driver_code: SDF ink in the marks atlas, fitted on the built surface; report.panels.lod0._atlas holds "
                 "the measured placement) and a rival's runtime canvas draws into the same islands. The panels above are "
                 "the W0/W1 canvas plan: fin_number.X stays the fin loft's station hint and safety_decal.at the "
                 "REG.SAFETY_DECAL position; PALETTE.NUMBER_INK and REG.MARKINGS read the padok_marks rows",
    "delivery": "sampled inside the paint shader on LOD0 panels (finish flag 3); no separate mesh, no transparency",
}

S["livery"] = {
    "direction": {
        "default": "C",
        "decision": "D5-REVISED (lead, 2026-09-24 12:30; supersedes D5): livery B (navy base, white engine cover and "
                    "wings, red keyline) is dropped - the panel found its block layout matches the published 2026 Williams "
                    "FW48 description and its red read as scattered trim. Direction C „Падок червено“: Padok red #E10600 "
                    "is the main canvas (nose / chassis top, engine cover, sidepod tops above the shoulder crease, RW "
                    "endplate outer faces; the deck ahead of the driver the same red with the SATIN flag, anti-glare); navy "
                    "#121E3A the lower shadow band (below the Острие line, floor-edge line, prow underside, halo, wing "
                    "main planes); white #EFEFEC only the split-crease keylines, the number fields and (wave 2) the "
                    "wordmark field. Gate fix r1: the split-crease band (region accent_line) is mapped to the canvas "
                    "red, not white - its geometry hooks outboard then tapers 37 -> 17 mm, which in white read as a "
                    "swoosh-like tick (a famous-mark resemblance); the lead ratifies or replaces it with a constant-width "
                    "wave-2 pinstripe. No red airbox / inlet lining (the Audi R26 device); no white horizontal band across "
                    "the engine cover, no yellow, no black nose tip (Ferrari cues); calm wheels (dark cover, no ring). "
                    "A and B stay as data mappings over the same regions (p26/registry.py PALETTES).",
        "gate_fix_r3": "Within D5-REVISED (the lead's #121E3A and the region list are the brief; these are the r3 panel "
                       "fixes, flagged for the lead): (1) the navy lifts to #203F8F - at L* 11.7 it went near-black in "
                       "shade and at feed / story thumbnails (brand-ads r3 major, originality r3 minor: 'red over black', "
                       "the generic Ferrari / Marussia read); #203F8F (L* 29, C* 51) keeps dL* >= 7 over carbon and the "
                       "white ink at 8.4:1. (2) the wing flaps (blade) take the canvas red - D5-REVISED puts navy on the main planes; "
                       "navy flaps on a navy main plane hid the Straight / Corner Mode change in the phone chase view "
                       "(phone r3 major) and left the car a dark shape head-on. (3) the fin joins the red engine cover "
                       "(the continuous red top line; brand-ads r3). (4) no white number fields (brand-ads r3 + realism "
                       "r3 majors; numbers.fields_gate_fix_r3). (5) the hinge roundel is dropped (a Target-bullseye "
                       "lookalike, originality + brand-ads r3 majors). (6) dark gunmetal rims (no light ring).",
        "boundary": "the Острие line: nose chine -> the tub's chine -> the inlet cowl's shoulder ray -> the rear body's "
                    "shoulder crease, every red | navy boundary a feature vertex of a lofted section (an edge loop)",
    },
    "regions_in_geometry": {
        "attribute": "COLOR_0.A = region id / 8: 0 carbon, 1 prow (lower band), 2 crown (upper canvas), 3 blade, "
                     "4 tcam, 5 endplate, 6 accent_line, 7 lip (template v3, p26/registry.py)",
        "rule": "every region boundary lies on an edge loop (feature index, crease, element surface split); vertices are "
                "split at boundaries so each triangle has one region",
    },
    "marks_atlas": {
        "size": [2048, 512], "channels": "SDF: R light ink, G red ink, B dark ink (per palette: light = #EFEFEC in C, bone in "
                                          "A; dark = navy #121E3A in C, graphite in A)",
        "colour_space": "linear data (engine sets NoColorSpace)", "sdf_spread_px": 6, "island_padding_px": 12,
        "islands": {"wordmark_flank": [12, 12, 1000, 244], "maker_name_nose": [1036, 12, 400, 111],
                    "padok_bg_endplate": [1036, 147, 560, 148]},
        "islands_gate_fix_r3": "hinge_dots island and panel dropped with the hinge roundel (padok_marks_gate_fix_r3)",
        "islands_note": "W0-C: [x, y, w, h] in atlas pixels (glTF, origin top-left), aspect = the panel's, >= 24 px "
                        "apart (padding 12 each side). Density (game): wordmark ~2100 px/m, maker name ~2100, padok.bg "
                        "~1940 (spec: marks >= 800, maker name >= 1000). Mirrored panels share an "
                        "island (U flipped on the right). The glyph SDFs themselves are wave 2.",
        "sampled_only_where": "finish flag 1 (marks panel) and uMarksOn = 1 (Padok only)",
        "uv": "planar projection on the mark panels only (6 since gate fix r3); everything else carries UV 0",
        "density_px_per_m_game": {"sidepod_wordmark_min": 400, "nose_front_wordmark_min": 1000},
        "lod1_rule": "step 7 W2.5 (cars-02 / P4: phone players never saw „Падок.“ on their own car): the two Padok "
                     "wordmarks (flag 1, wordmark_engine_cover and wordmark_flank) carry their own LOD1 islands "
                     "(lod1_density_px_per_mm). LOD1 is drawn only on phones (the player in chase from 0 m, the TV / "
                     "replay subject from 15 m effective; desktop players are LOD0, rivals carry no flag-1 ink): at "
                     "most ~0.075 device px per real mm (chase at rest 9.6 m, 92 css px car at DPR 1.5), ~0.045 at "
                     "speed, <= 0.03 in TV shots. The phone paint's SDF edge is a fixed 0.08 of the encoding "
                     "(1.92 atlas px with the 6 px spread), so the island must stay within ~1-3x the screen density: "
                     "0.10 (lockup) / 0.12 (URL, smaller glyphs) px per mm keep that edge ~0.7-1.4 px wide on a phone "
                     "and never magnify an island on one; the LOD0-like 0.7 px per mm of W2 gate fix r1 left it "
                     "~0.1 px wide (the flickering fleck). The spec 4.4 floor (>= 800 px per game metre) is a LOD0 "
                     "rule (close-up crispness); LOD2 carries no ink",
        # [the phone's largest LOD1 screen density (chase at rest: no magnification on a phone), the density that
        # keeps the fixed 1.92 atlas px edge >= 0.6 px at the chase's at-speed 0.045 px per mm]
        "lod1_density_px_per_mm_range": [0.075, 0.144],
    },
    "region_rules": {
        "template": "v3 (D5-REVISED)",
        "carbon": ["floor faces (not the outer edge rim)", "plank", "diffuser + fences", "wake boards", "bib", "floor LE device",
                   "sidepod undercut face", "FW / RW pylons", "RW brace", "suspension", "uprights / drums", "mirror stays",
                   "cockpit liner + the well's front wall", "tail below Z 300", "inlet ducts + radiator faces (satin)",
                   "the chassis wall seen through the sidepod inlet mouth (satin; gate fix r3: no red / navy sliver in "
                   "the duct)",
                   "camera pods (pos 2, pos 3)", "louvre insets (satin)", "tub bottom"],
        "prow": ["LOWER BAND: nose underside + nose / chassis sides below the chine", "tub sides below the chine",
                 "inlet cowl skin between the undercut and the shoulder ray", "sidepod flanks between the undercut and "
                 "the shoulder crease", "halo hoop, fairing, pillar, plinth, rear-mount blocks + their boots",
                 "mirror housings + bezels", "position-1 camera pod", "FW el1 + RW el1 (both surfaces)",
                 "RW endplate inner faces", "floor-edge line (the main plate's outer rim)", "tail above Z 300"],
        "crown": ["UPPER CANVAS: nose / chassis above the chine (tip face included), the deck (satin X 0-980)",
                  "tub outer wall + rim top above the chine", "inlet cowl skin above the shoulder ray",
                  "sidepod tops above the shoulder crease", "engine cover + its rear face", "roll hoop + airbox outer",
                  "the hoop's fillets into the engine cover (gate fix r3)", "position-3 camera blisters (gate fix r3)",
                  "fin both faces (gate fix r3: engine-cover bodywork; one red top line from the nose to the RW)",
                  "the nose keyline strip (kept as geometry, no colour of its own in C)"],
        "blade": ["FW el2 + el3 upper AND lower surfaces", "RW el2 + el3 + stubs upper AND lower surfaces",
                  "(C: canvas red since gate fix r3; the main planes stay navy)"],
        "tcam": ["T-camera"],
        "endplate": ["FW endplates, footplates, the footplate seam and fillets", "RW endplate outer faces",
                     "fin trailing-edge band (from the station ring 50 mm ahead of the TE top)"],
        "accent_line": ["the split crease's R150 band on the arrowhead stations (canvas red in C since gate fix r1)"],
        "lip": ["airbox lip band (40 mm inside the kite)", "sidepod inlet lips"],
    },
    "vertex_colour": {"type": "FLOAT_COLOR (Blender), exported linear; never BYTE_COLOR (sRGB-converted on export)",
                      "R": "baked AO",
                      "G": "finish / panel flag / 4: 0 default, 1 marks panel, 2 metal, 3 number panel, 4 satin (low "
                           "gloss: the anti-glare deck, dark ducts / holes; 'matte' before D5-REVISED)",
                      "B": "part id / 8: 0 body, 1 FW flap L, 2 FW flap R, 3 RW flap, 4-7 upright fl/fr/rl/rr "
                           "(lights mesh: light id / 8)",
                      "A": "region id / 8",
                      "decode": "round(c * 8.0) for B and A, round(g * 4.0) for G (8-bit after gltfpack)"},
    "finish": {"prow_graphite": {"rough": 0.45, "clearcoat": 0.6}, "bone": {"rough": 0.25, "clearcoat": 1.0},
               "carbon": {"rough": 0.52, "clearcoat": 0.25, "cc_rough": 0.35},
               "satin": {"rough": 0.55, "clearcoat": 0.2, "cc_rough": 0.35},
               "finish_note": "D5-REVISED: flag 4 is satin (low gloss, anti-glare), not a dead matte; the per-slot / "
                              "per-flag tables the engine reads are p26/registry.py FINISH_SLOT / FINISH_FLAG",
               "carbon_gate_fix_w2_r1": "realism r1 (major) + brand-ads r1 (minor): exposed carbon was piano gloss "
                                        "(rough 0.35, coat 1.0 at 0.1) and rendered lighter than the navy band in the "
                                        "studio (hero34 carbon L* 30.1, navy 27.8, floor top 46.3); now satin, as on "
                                        "2026 cars: rough 0.52 under a thin soft coat (0.25 at cc_rough 0.35). The "
                                        "prow (lower band) coat 0.7 -> 0.5 (cc_rough 0.15)",
               "metal": {"metalness": 1.0, "rough": 0.35}, "trim": {"colour": "#24262B", "rough": 0.8}},
    "palettes": {
        # W2 livery (lead decision W8): full 8-slot (9 since step 5: halo, errata E40) + tyre-zone mappings, equal to
        # p26/registry.py PALETTES (tests/test_livery.py: registry == this section == pov/harness.js). The flat
        # cover / cover_ring / hub / rim keys are the tyre zones cover / cover_ring / nut / rim, kept flat for the
        # readers of the older shape (validator palette rules, tools/review)
        "padok": {"number": 26, "crown": "#E10600", "prow": "#203F8F", "blade": "#E10600", "carbon": "#2B2E33",
                  "tcam": "#16181D", "endplate": "#E10600", "accent_line": "#E10600", "lip": "#203F8F",
                  "halo": "#203F8F",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#E10600", "rim": "#383B40", "marks": True,
                  "number_ink": "#EFEFEC", "ink": "#EFEFEC", "metal": "#57524C",
                  "metal_heat": "#6E5238", "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#E10600", "inner": "#141516"},
                  "note": "D5-REVISED: direction C „Падок червено“; gate fix r3: navy #121E3A -> #203F8F, red flaps, "
                          "dark rims, no number fields; W2 (lead decision W1): frozen, rim #3A3D42 -> #2C2E33 and "
                          "the nut satin (W4), the tailpipe heat / soot zones (W9); W2 integration: no driver-code "
                          "tab ('fields') either - the code is ink on the navy (livery.padok_marks driver_code)"},
        "slanchogled": {"name": "Слънчоглед", "number": 9, "crown": "#F8B400", "prow": "#8A5A2E", "blade": "#F4E3B0",
                  "carbon": "#2B2E33", "tcam": "#16181D", "endplate": "#F4E3B0", "accent_line": "#F8B400",
                  "lip": "#8A5A2E", "halo": "#8A5A2E",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#F8B400", "rim": "#383B40",
                  "marks": False, "number_ink": "#16181D", "metal": "#57524C", "metal_heat": "#6E5238",
                  "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#F8B400", "inner": "#141516"},
                  "note": "W2 gate fix r3: a golden sunflower crown #F8B400 (L* 78; r2's amber #F89C00 sat in the papaya family) over a visibly brown band #8A5A2E with petal-cream flaps + endplates #F4E3B0 (see p26/registry.py PALETTES)"},
        "lazur": {"name": "Лазур", "number": 21, "crown": "#00BCF8", "prow": "#00BCF8", "blade": "#EEF1F1",
                  "carbon": "#2B2E33", "tcam": "#16181D", "endplate": "#EEF1F1", "accent_line": "#00BCF8",
                  "lip": "#00BCF8", "halo": "#00BCF8",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#00BCF8", "rim": "#383B40",
                  "marks": False, "number_ink": "#16181D", "metal": "#57524C", "metal_heat": "#6E5238",
                  "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#00BCF8", "inner": "#141516"},
                  "note": "W2 gate fix r2 (originality r2: #22A6AE sat ~9 dE76 from the Petronas teal): an azure sky blue #00BCF8 (L* 71, 42 dE76 from that teal), one colour with foam-white flaps + endplates (see p26/registry.py PALETTES)"},
        "lavandula": {"name": "Лавандула", "number": 38, "crown": "#A86CA8", "prow": "#D9C6EC", "blade": "#4A2A5A",
                  "carbon": "#2B2E33", "tcam": "#16181D", "endplate": "#4A2A5A", "accent_line": "#A86CA8",
                  "lip": "#D9C6EC", "halo": "#D9C6EC",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#A86CA8", "rim": "#383B40",
                  "marks": False, "number_ink": "#16181D", "metal": "#57524C", "metal_heat": "#6E5238",
                  "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#A86CA8", "inner": "#141516"},
                  "note": "W2 gate fix r3: an orchid lavender crown #A86CA8 (L* 54, dark ink 4.55:1) over a light lilac band #D9C6EC with deep aubergine flaps + endplates #4A2A5A - the only dark-winged rival (see p26/registry.py PALETTES)"},
        "pirin": {"name": "Пирин", "number": 52, "crown": "#F2E8D2", "prow": "#5A6472", "blade": "#A9B4C2",
                  "carbon": "#2B2E33", "tcam": "#16181D", "endplate": "#A9B4C2", "accent_line": "#F2E8D2",
                  "lip": "#5A6472", "halo": "#5A6472",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#F2E8D2", "rim": "#383B40",
                  "marks": False, "number_ink": "#16181D", "metal": "#57524C", "metal_heat": "#6E5238",
                  "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#F2E8D2", "inner": "#141516"},
                  "note": "W2 gate fix r2 (phone-rivals r2 major: the night-slate crown was asphalt-coloured; originality r2: dark + green read as a current-grid family): Pirin's snow #F2E8D2 (warm ivory snow, L* 92: a neutral white rendered sky-blue in the day lineup and met Лазур under protan, 8.2) over a cool slate band #5A6472 with cool stone flaps + endplates #A9B4C2 (W2 gate fix r3: r2's warm granite / sand sat on Слънчоглед's secondaries) - no dark body, no green / teal / lime (see p26/registry.py PALETTES)"},
        "dunav": {"name": "Дунав", "number": 70, "crown": "#005CF0", "prow": "#005CF0", "blade": "#36D399",
                  "carbon": "#2B2E33", "tcam": "#16181D", "endplate": "#36D399", "accent_line": "#005CF0",
                  "lip": "#005CF0", "halo": "#005CF0",
                  "cover": "#16181D", "cover_ring": "#16181D", "hub": "#005CF0", "rim": "#383B40",
                  "marks": False, "number_ink": "#F4F2EC", "metal": "#57524C", "metal_heat": "#6E5238",
                  "metal_soot": "#2A2725",
                  "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                           "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#005CF0", "inner": "#141516"},
                  "note": "W2 gate fix r2: a deeper cobalt #005CF0 (L* 44, white ink 4.95:1) keeps the lineup's lightness tiers apart; mint flaps + endplates (see p26/registry.py PALETTES)"},
    },
    "palette_changes_w0c": {
        "lazur": "white #F4F6F6 -> #EEF1F1 (spec 5.5: whites <= sRGB 240; the min channel was 244)",
        "lavandula": "crown #7C4DFF -> #8E64FF. The fin number on the crown reached only 4.30:1 with the best ink (#F4F2EC); "
                     "the lighter crown takes #16181D ink at 4.58:1 (>= 4.5) and moves AWAY from Dunav (rival dE "
                     "normal/deutan/protan 17.0/13.5/12.0 -> 18.2/15.8/14.6); vs ghost #e879f9 dE 16.7 (was 21.8). Darker "
                     "crowns that pass the contrast rule fall under dE 12 vs Dunav for protans.",
        "open": "Слънчоглед #FFC20E sits dE 3.3 from the ghost colour #f2c14e (spec 4.3 says the schemes stay clear of the "
                "ghosts): owner decision at the livery sign-off (wave 2)",
        "slanchogled_r3": "prow (lower band, fin, endplates) #16181D -> deep blue-green #1E4B4F (originality r3: yellow over "
                          "black was the Renault R.S.16-18 / Jordan layout); the crown stays, so the rival crown dE and "
                          "the ghost note are unchanged"},
    "wordmark": {"text": "Падок", "font": "Exo 2 900", "tracking_em": -0.025,
                 "dot": "round, brand red #E10600, sits on the baseline like a full stop (as on og-game.png)",
                 "case": "mixed (П + lowercase), same as the site"},
    "padok_marks": [
        # wave 2 (track M): every mark is placed by p26/parts/marks.py from these rows - glyphs measured from the font
        # at build time, fitted inside the creases of the BUILT surface with margin_mm, drawn as SDF ink in the marks
        # atlas (p26/marks_atlas.py). size_mm is the cap height (size_basis 'digit': the height of the flat-based
        # digit 2); a mark shrinks in 2 % steps down to size_min_mm only if the margin fails (the build reports it).
        # kind 'crease': (s, d) frame along the sidepod shoulder crease; 'planar': projection frame (normal, up) at the
        # anchor; sides 'both' = canonical LEFT side (FIA -Y, text reads front -> rear), the right side reads
        # rear -> front through the same island. flag 'marks' = finish flag 1 (uMarksOn, Padok only); 'number' = flag
        # 3, the car's number texture (Padok: this atlas; a rival: a runtime canvas with the same island rectangles).
        # density_px_per_mm is per REAL mm (x 1178 = px per game metre). The first row stays the wordmark: its X /
        # baseline_Z / len_to_cap are the measured w2 placement, which p26/precheck.py check 7 reads.
        {"id": "wordmark_flank", "what": "padok.bg flank URL (the row id is kept: tests / islands key on it)",
         "kind": "crease", "flag": "marks", "lods": [0, 1],
         "text": "padok.bg", "channel": "R",
         "ink": "white #EFEFEC letters (atlas R), no dot", "ground": "navy lower band (prow)",
         "where": "both sidepod flanks on the navy band, baseline parallel to the shoulder crease, >= 10 mm clear of the "
                  "pinstripe's lower edge and of the band's lower boundary",
         "parts": ["rear_body"], "stripe": "pinstripe", "size_mm": 72, "size_min_mm": 72, "cap_h": 72,
         "tracking_em": -0.025, "start_X": 1450, "margin_mm": 10, "density_px_per_mm": 1.0,
         "density_w2_r2": "1.25 -> 1.0 px per real mm (~1,180 px per game metre >= 800): the 500 mm URL island did not "
                          "pack in the 2048 x 512 atlas once the packer kept every island's 24 px right-hand gap",
         "lod1_density_px_per_mm": 0.12, "X": [1450, 1900], "baseline_Z": 390, "len_to_cap": 6.25,
         "lod1_w2_5": "step 7 W2.5 (cars-02): back on LOD1 (lods [0, 1]) at 0.12 px per real mm (was 0.7 when W2 gate "
                      "fix r1 dropped it): livery.marks_atlas lod1_rule",
         "w2_gate_fix_r3": "brand-ads r3 (major 'rear quarter' + minor 'hierarchy'): from every rear-3/4 camera "
                           "(views rear34 / rear34w, ad_follow45, the chase family) the inlet cowl's shoulder hid the "
                           "first letter, so the plates printed a wrong domain, „adok.bg“: the ink now starts at X "
                           "1450 (was 1360), clear of the cowl shoulder, with the flank's room ahead of the rear tyre "
                           "to spare. The cap drops 80 -> 72 (the row's size_min): white on the navy at 8.4:1 the URL "
                           "outweighed the hero lockup on the red (ink x contrast 5611 vs 4892 in ad_feed11); -19 % "
                           "ink puts it under the lockup, which stays the heaviest mark",
         "contrast_wcag": {"white_on_navy": 8.4},
         "w2_gate_fix_r2": "brand-ads r2 (major 'double Падок.'): with the 186 mm engine-cover lockup (gate fix r1) "
                           "the flank „Падок.“ stood one step below it in every side / 3/4 view - the same word twice, "
                           "and the smaller copy on the navy outweighed the hero (ink x WCAG contrast 6990 vs 5073 in "
                           "ad_feed11). The flank now carries the URL padok.bg (white on the navy, 8.4:1) at cap 80: a "
                           "secondary, legible line that keeps a brand read at the low angles where the cover lockup "
                           "foreshortens, while the lockup stays the heaviest mark; the RW endplates carry the „Падок.“ "
                           "lockup instead of the URL (padok_bg_endplate row), so neither word repeats in one view",
         "contrast_note": "gate fix r3 (navy #203F8F): the red dot on the navy reads by hue (red vs blue, dE76 > 90), "
                          "not by luminance; the white letters carry the mark",
         "len_note": "the ink length is measured from the font at build time (Exo 2 Black, -0.025 em: 487.1 mm of ink at cap "
                     "104). The largest white element on the car: the main brand carrier in side and 3/4 views",
         "size_note": "w2: cap 112 -> 104. The baseline runs parallel to the crease, which falls 21 mm over the word, "
                      "while the undercut crease stays at Z 330: with the letters off the pinstripe's faces (the "
                      "row ~28 mm under the crease) and 10 mm above the undercut, the descender of д at X ~1600 and "
                      "the cap of П (at the rear on the right side) leave room for cap <= ~106 (the build fits 104 "
                      "with 11.5 mm margin). X / baseline_Z here = the ink start and the baseline Z there (left side), "
                      "the build's measured placement",
         "lods_gate_fix_w2_r1": "phone-rivals r1 (major): on the phone player car (LOD1 in chase) the word was a 3-4 px "
                                "white fleck / slash on the navy band that flipped on and off by up to 55 L* per 1/8 px "
                                "step without AA (fixed-width SDF edges: hardware MSAA does not anti-alias shader "
                                "coverage) - the white-sticker read W2 bans. LOD1 carried no mark from then until step 7 "
                                "W2.5 (lod1_w2_5): the fleck came from the island density (0.7 px per mm, ~25-35x the "
                                "phone's screen density), not from the LOD"},
        {"id": "pinstripe", "what": "shoulder pinstripe", "kind": "stripe", "flag": "marks", "lods": [0],
         "ink": "white #EFEFEC (atlas R), constant width, square ends", "ground": "the red | navy boundary (half on each)",
         "where": "along the rear body's shoulder crease (the red | navy boundary) from just behind the inlet cowl "
                  "joint to ahead of the rear tyre, both sides; its own atlas island, the letters keep off its faces",
         "parts": ["rear_body"], "width_mm": 11, "from_X": 1300, "to_X": 3200, "density_px_per_mm": 1.25,
         "from_X_gate_fix_w2_r2": "realism r2 (major 'inlet_cowl'): 1310 -> 1300 - the square start now sits at the cowl | "
                                  "body crease (the cowl overlaps the body to X 1298), not on a free surface behind it",
         "why": "W3 (lead, wave 2): replaces the accent_line band whose hooked, tapering outline read as a swoosh; "
                "11 mm (10-12 mm real) against 130-205 mm colour bands reads as a keyline, not a third horizontal "
                "band (LIVERY.TRICOLOUR)",
         "from_X_note": "starts on the rear body, not on the inlet cowl's outer side: the cowl is a separate shell that "
                        "overlaps the rear body at X 1290-1298, so a stripe across both put two mesh islands on one "
                        "UV run (MESH.MARKS_UV overlap / padding) and would z-fight where the shells coincide",
         "to_X_gate_fix_w2_r1": "realism r1 (minor): the square end at X 2850 sat mid-band on a free surface ahead of the "
                                "rear tyre and read as cut off. It now runs on to X 3200, behind the rear tyre's front "
                                "edge (X ~3040), so in the side and 3/4 views the stripe runs into the tyre cutout; the "
                                "end stays square"},
        {"id": "maker_name_nose", "what": "„Падок.“ maker name", "kind": "planar", "sides": "centre", "flag": "marks",
         "lods": [0], "text": "Падок", "dot": {"shape": "round", "channel": "R"}, "channel": "R",
         "ink": "white #EFEFEC, one-colour lockup (white dot)", "ground": "navy chisel face (prow, W2 gate fix r2)",
         "where": "nose tip front face, reads from the front (A: make name on the nose front, >= 25 mm)",
         "parts": ["nose_chassis"], "normal": [-1, 0, 0], "normal_min_cos": 0.9,
         "box": [[-1275, -1240], [-150, 150], [100, 230]], "anchor": [-1265, 0, 163], "up": [0, 0, 1],
         "regions": ["prow"],
         "size_mm": 30, "size_min_mm": 30, "cap_h": 30, "tracking_em": -0.025, "margin_mm": 6, "search_mm": [0, 6],
         "size_w2_r2": "the flat chisel face (normal within 25 deg of -X) is 62 x 193 mm: a 36 mm cap fell short of an 8 mm "
                       "margin; 30 mm fits with 6 mm all round on the single navy ground (brand-ads r2 asked ~45 mm, which "
                       "needs a larger nose tip - a geometry / regulation item, not a marks one)",
         "density_px_per_mm": 1.6,
         "density_w2_r2": "2.0 -> 1.6 px per real mm (~1,880 px per game metre, the maker-name floor is 1,000): the 36 mm "
                          "lockup's island at 2.0 overflowed the 2048 x 512 atlas",
         "ground_gate_fix_w2_r2": "brand-ads r2 (major: the brand did not read in the head-on story) + realism r2 "
                                  "(major: the red | navy split cut every letter at ~70 % of the cap, a misregistered "
                                  "decal): the forward-facing chisel face is only 62 mm tall (Z 132-194) and its red "
                                  "part 38 mm, so no lockup fits there with a margin. The whole face is now the lower "
                                  "band (nose_chassis.form.tip_face_lower_band) and the one-colour white lockup lies on "
                                  "that single ground at 8.4:1, as large as the face allows (30 mm cap, >= 6 mm inside "
                                  "the face; was 30 mm across both colours)",
         "dot_rule": "the red dot never sits on red: on the red canvas the wordmark is the one-colour white lockup",
         "ground_gate_fix_w2_r1": "realism r1 (major 'nose tip maker-name panel'): the whole chisel face was canvas red, "
                                  "so the navy band stopped at its edges and a red sticker plate carried the word. The "
                                  "face now keeps the surface's own livery - navy below the tip ring's chine rung (Z "
                                  "~156), red above - and the one-colour white lockup lies over both (4.3:1 on red, 8.4:1 "
                                  "on navy)"},
        {"id": "wordmark_engine_cover", "what": "„Падок.“ engine-cover lockup", "kind": "planar", "sides": "both",
         "flag": "marks", "lods": [0, 1], "text": "Падок", "dot": {"shape": "round", "channel": "R"}, "channel": "R",
         "lod1_density_px_per_mm": 0.1, "lod1_normal_min_cos": 0.9,
         "lod1_w2_5": "step 7 W2.5 (cars-02 / P4): the lockup on body__lod1 too, the phone player's car in chase: "
                      "the LOD0 fit, the LOD1 faces under it, own island at 0.1 px per real mm (livery.marks_atlas "
                      "lod1_rule), the same paint material and flag 1 (no new program)",
         "ink": "white #EFEFEC, one-colour lockup (white dot: dot_rule)", "ground": "red engine-cover side panel (crown)",
         "ground_region": "crown",
         "where": "both 50 deg engine-cover side panels between the roll hoop (X ~2000) and the fin number (X 2980), "
                  "text reading front -> rear on the left (FIA -Y), rear -> front on the right, letters up the slope",
         "parts": ["rear_body"], "regions": ["crown"], "normal": [0, -0.771, 0.637], "normal_min_cos": 0.9,
         "box": [[1990, 2960], [-640, -40], [430, 990]], "anchor": [2420, -268, 640], "up": [0, 0, 1],
         "exclude_marks": ["pinstripe"], "size_mm": 186, "size_min_mm": 150, "cap_h": 186, "tracking_em": -0.025,
         "margin_mm": 10, "search_mm": [140, 40], "density_px_per_mm": 0.7,
         "why": "W2 gate fix r1 (brand-ads r1, major 'wordmark legibility'): the only readable Падок was the 104 mm flank "
                "word on the navy band (a ~16 px cap at ad_feed11 1080, 5.8 pt in a phone feed; foreshortened, clipped "
                "or missing in 3 of 5 ad formats), while the biggest brand surface - the red engine-cover flank - "
                "carried only the small fin 26. The lockup sits on the 50 deg side panel (normal ~(0, -0.77, 0.64), "
                "a ~340 mm slant between the sidepod shelf and the spine round over X 2050-2750): it reads in side, "
                "3/4 and hero views and, the panel facing up as much as out, it is also the mark that faces UP for "
                "the top-down story and chase frames (the engine cover has no flat spine to carry one: its top is an "
                "R~70 round). One-colour white on the canvas red (4.31:1, large-glyph rule), letters only (W2: no "
                "band or panel behind them), off the pinstripe's faces (exclude_marks) and >= margin_mm inside the "
                "panel",
         "density_note": "0.7 px per real mm = ~824 px per game metre (marks >= 800; the 2048 x 512 atlas has no room for more)"},
        {"id": "padok_bg_endplate", "what": "„Падок.“ endplate lockup (the row id is kept: tests / islands key on it)",
         "kind": "dropped", "status": "not drawn", "sides": "both", "flag": "marks", "lods": [0],
         "w2_gate_fix_r3": "DROPPED (brand-ads r3, major 'rear quarter'): the RW endplate's outer face never reads "
                           "without the engine-cover lockup beside it - in every rear-3/4 frame (views rear34 / "
                           "rear34w, ad_follow45) the two „Падок.“ sat on one reading line ('Падок. Падок.', where they "
                           "overlap 'Падок|Падок.'), the r2 side-view stutter moved to the rear quarter - and from "
                           "straight behind the outer face is edge-on. The red outer faces and the navy inner faces "
                           "stay clean; from behind and in the chase family the brand is the cover lockup (both 50 deg "
                           "panels read from the chase camera). The row is kept as data (kind 'dropped': "
                           "p26/parts/marks.py draws crease / planar rows only)",
         "text": "Падок", "dot": {"shape": "round", "channel": "R"}, "channel": "R",
         "ink": "white #EFEFEC, one-colour lockup (white dot: dot_rule)",
         "w2_gate_fix_r2": "brand-ads r2 (major): the URL moved to the flank, so the rear, chase and follow views carry "
                           "the name here (one-colour white lockup on the red endplate, 4.3:1, large-glyph rule)",
         "ground": "red RW endplate outer faces (endplate slot)",
         "where": "RW endplate outer faces around X 3850 Z 790", "parts": ["rear_wing:endplate"], "regions": ["endplate"],
         "normal": [0, -1, 0], "normal_min_cos": 0.99, "anchor": [3850, -561, 790], "up": [0, 0, 1],
         "size_mm": 60, "size_min_mm": 45, "cap_h": 60, "tracking_em": -0.025, "margin_mm": 10, "search_mm": [0, 10],
         "density_px_per_mm": 1.0},
        {"id": "number_nose", "what": "car number 26 (nose)", "kind": "planar", "sides": "centre", "flag": "number",
         "lods": [0], "text": "26", "channel": "R", "size_basis": "digit", "size_mm": 160, "size_min_mm": 160,
         "stroke_min_mm": 25, "ink": "white #EFEFEC (atlas R; 4.3:1 on the red canvas, large-glyph rule >= 3:1)",
         "ground": "red nose top (crown)", "ground_region": "crown",
         "where": "nose top behind the position-2 camera blades, reads from the front (A2.6.2: visible from the front, "
                  ">= 160 high, stroke >= 25)", "parts": ["nose_chassis"], "regions": ["crown"],
         "normal": [-0.22, 0, 0.975], "normal_min_cos": 0.57, "box": [[-330, 120], [-260, 260], [350, 700]],
         "anchor": [-110, 0, 550], "up": [1, 0, 0], "margin_mm": 10, "search_mm": [0, 20], "density_px_per_mm": 0.9},
        {"id": "number_fin", "what": "car number 26 (fin, small)", "kind": "planar", "sides": "both", "flag": "number",
         "lods": [0], "text": "26", "channel": "R", "size_basis": "digit", "size_mm": 110, "size_min_mm": 90,
         "ink": "white #EFEFEC (atlas R; large-glyph rule)", "ground": "red fin (crown)", "ground_region": "crown",
         "where": "both fin faces above the engine cover", "parts": ["fin"], "normal": [0, -1, 0],
         "normal_min_cos": 0.9, "anchor": [3080, -5, 715], "up": [0, 0, 1], "keep_above": "spine", "margin_mm": 10,
         "search_mm": [40, 30], "density_px_per_mm": 1.0},
        {"id": "driver_code", "what": "driver code ПДК", "kind": "planar", "sides": "both", "flag": "number",
         "lods": [0], "text": "ПДК", "channel": "R", "size_mm": 60, "size_min_mm": 45,
         "ink": "white #EFEFEC (atlas R; 8.4:1 on the navy)",
         "ground": "navy chassis side (prow) between the front wheel and the sidepod inlet", "ground_region": "prow",
         "where": "both chassis sides below the chine (A: the driver's name or code on the bodywork, clearly legible)",
         "parts": ["nose_chassis", "cockpit:tub"], "regions": ["prow"], "normal": [0, -1, 0], "normal_min_cos": 0.85,
         "box": [[400, 950], [-400, 0], [150, 500]], "anchor": [590, -210, 360], "up": [0, 0, 1], "margin_mm": 10,
         "search_mm": [20, 20], "density_px_per_mm": 1.0,
         "anchor_note": "X 590 / Z 360: in the side view the floor's leading-edge device covers the chassis side from "
                        "X ~700 below Z ~290, and the front tyre reaches X ~360; the code (ink ~184 mm) sits between",
         "code_note": "a fictional 3-letter code for the Padok driver in the brand's alphabet (no real driver name, "
                      "spec 4.8); W2: on the navy it needs no white field (8.4:1)"},
        {"id": "safety_decal", "what": "impact-warning light position (numbers.panels.safety_decal)", "status": "not drawn",
         "ink": "none in wave 2",
         "why": "W3: the 8 mm white outline on the red satin deck read red / white / red - the banned bullseye structure - "
                "and a number-flag panel there would drop the deck's satin (anti-glare) finish. The regulation item is a "
                "light recessed into the survival-cell top (C8.14): a lens for the lights node, not a decal (geometry "
                "follow-up); the position stays design data for REG.SAFETY_DECAL"},
    ],
    "padok_marks_w2": "wave 2 (track M, lead decisions W2 / W3 / W6): the number fields and the driver-code tab are gone "
                      "- 26 and the code are SDF ink in the atlas; the spine keyline row is dropped (it is nose geometry, "
                      "region accent_line, which C paints the canvas red: no ink of its own); livery.marks_atlas.islands "
                      "is superseded by the islands the build packs from the measured footprints (marks_atlas.json next "
                      "to the GLB). Dark ink (atlas B) is #16181D; C draws nothing in B",
    "padok_marks_gate_fix_r3": "hinge roundel DROPPED (originality r3 + brand-ads r3, majors): a white disc with a "
                               "concentric red centre on the red cover is red / white ring / red dot - the Target "
                               "Corporation bullseye, a famous mark long carried on red race cars; it also did not fit "
                               "its panel (the spec centre sat on the panel's top face row) and was not visible from "
                               "the game chase camera. No mark replaces it on the shoulders: any future shoulder mark "
                               "is non-concentric and one-colour (the white lockup), >= 20 mm inside the flattest part "
                               "of its panel (tests/test_design.py rejects concentric ring marks)",
    "padok_marks_gate_fix_r2": "brand-ads r2 (major): the marks plan was still livery A's (graphite wordmark on a "
                               "flank that is navy in C: 1.09:1; red hinge dots and a red maker dot on red: 1:1). "
                               "Rewritten for C as data before wave 2: white wordmark + red dot on the navy flank, "
                               "the one-colour white maker name on the red tip, white roundels with red centres on "
                               "the red shoulders, white padok.bg on the red endplates. A and B keep their own inks "
                               "through the palette mapping (light / red / dark atlas channels)",
    "helmet": {
        "what": "the driver's helmet livery (spec 4.8 buildHelmet, wave 4; the review stand-in is build_car.helmet_preview)",
        "shell": "prow", "visor": "dark tinted glossy aperture #1A1F2B (registry.HELMET_VISOR_TINT), recessed 4 mm",
        "visor_rim": "light ink (#EFEFEC), a thin rim round the aperture (elevation -4..0 and 9..13 deg)", "chin": "tcam",
        "visor_w2_gate_fix_r3": "brand-ads r3 (major 'head-on story'): the flat white visor band was the heaviest white "
                                "element in the head-on and front-3/4 ads (ink x contrast 14157 vs the nose lockup's "
                                "5220): a blank white field, against W2's no-blank-white-fields rule; now a dark visor "
                                "with only a thin white rim (realism r3, minor: plus a 36-segment shell)",
        "crest": {"slot": "crown", "width_mm": 40, "from_deg": 34, "to_deg": 150, "ends": "square",
                  "path": "the fore-aft meridian over the top of the shell; deg = the meridian angle from straight ahead "
                          "(0) over the top (90) to straight back (180), in the helmet's normalised frame"},
        "why": "W2 gate fix r1 (brand-ads r1 + originality r1, minors): a red dot centred on the navy dome with the white "
               "visor arc at the rim read from above (top-down story, chase / TV overhead) as a concentric roundel - "
               "the construction W3 bans everywhere; the rivals repeated it (gold / violet dots). The crown colour is "
               "now a constant-width fore-aft crest stripe with square ends, the pinstripe's language, off every "
               "plan-view centre construction (tests/test_design.py checks the helmet layout like the marks plan). "
               "Wave 4: buildHelmet paints this layout for every car (shell = the car's prow, crest = its crown)",
    },
    "red_budget": {"rule": "at most 3 red motifs visible in any one view; the four hub nuts count as one motif",
                   "d5_revised": "retired for the Padok livery: in C red is the canvas (PALETTE.RED_MOTIFS reports only); "
                                 "the rival liveries never carry Padok red",
                   "motifs": ["hub nuts", "wordmark dot(s)"],
                   "dropped_in_1_1": ["red airbox lip (now prow)", "red fin TE band (fin band is blade)", "RW endplate red dots",
                                      "RW el2 wordmark (illegible from the chase camera at any mode: el3 is seen at ~17 deg grazing)"]},
    "readability_note": "from the chase camera on a phone no text is legible (the RW flap stack is 1-3 px tall); "
                        "identity there (livery C) comes from the red body canvas over the lifted navy lower band, the "
                        "red RW flaps over the navy main plane (their Straight / Corner Mode movement) and the red RW "
                        "endplate outer faces (A: bone body + graphite frame + bone flaps). No mark is claimed for the "
                        "chase view unless a chase render shows it >= 12 px",
    "mode_read_note_w2_r1": "phone-rivals r1 (minor): the Straight / Corner Mode read is a PLAYER-car cue (phone chase "
                            "335 px); on rivals ahead the rear wing is edge-on and their flap change moves 1-47 px. The "
                            "2026 mode is presentation only and switches in the same zones for every car, so no rival "
                            "cue is planned; if wave 4 wants one it needs a bigger signal than flap colour (a rain / "
                            "endplate light change)",
}

S["lod"] = {
    "metric": "projected size: d_eff = distance * tan(fovV / 2) / tan(57.1 deg / 2) (57.1 = chase vFOV at 16:9)",
    "switch_d_eff_game_m": {"desktop": {"lod0_to_lod1": 15, "lod1_to_lod2": 80}, "phone": {"lod1_to_lod2": 60},
                            "hysteresis": 0.1},
    "forced": {"tv_subject": "lod0", "player_onboard": "lod0", "player_chase_tv_phone": "lod1", "ghost": "lod1"},
    "lod1": "regenerate: nose/chassis 20 pts, wings 2 elements (flaps merged, part id kept), no bevels, suspension baked rigid, "
            "tyres 24 seg, uprights baked static, no mirror glass, lights merged into the body (emissive by id), "
            "halo + pillar merged into the body",
    "lod2": "regenerate: 8-pt sections, wings as single slabs, wheels baked static (12 seg) into the body, no lights",
    "ao": "baked once on LOD0, transferred to LOD1/LOD2 by nearest surface",
}

S["budgets"] = {
    "lod0_tris_max": 78000, "lod0_draws_max": 14, "lod1_tris_max": 14000, "lod1_draws_max": 5,
    "lod2_tris_max": 3000, "lod2_draws_max": 1, "shadow_proxy_tris_max": 700, "glb_bytes_max": 1300000,
    "lod0_draws": ["body", "halo", "halo_pillar", "cockpit_bead", "headrest", "controls", "mirror_glass", "lights", "4 tyres",
                   "helmet", "link rig (ONE global InstancedMesh for all LOD0 cars)"],
    "lod0_breakdown": {
        "nose_chassis": 6500, "cockpit_bead_headrest": 2500, "sidepods_inlet_cowls": 11000,
        "engine_cover_airbox_fin_cams": 6000, "floor": 6000, "diffuser": 2000, "front_wing": 14000, "rear_wing": 5000,
        "halo": 1800, "halo_pillar": 500, "mirrors": 1600, "tail_exhaust_light": 1200, "uprights_in_body": 3600,
        "tyre_each": 3840, "suspension_instanced": 1300, "ao_edge_split_reserve": 3000, "controls": 600,
    },
    "lod0_breakdown_w2_r2_note": "W2 gate fix r2: + controls 600 (steering wheel, column, dash binnacle; realism r2 major "
                                 "'cockpit interior') inside the same 78,000 total - the AO split pass gives up the "
                                 "difference on its lowest-priority flat-panel edges",
    "lod0_breakdown_gate_fix_note": "W1 gate fix: mirrors 1200 -> 1600 (the housing's taller leading-face chamfers add two "
                                    "loft levels; the housing, glass bezel, D4 stay blade and rear stay blade are 1,560)",
    "lod0_breakdown_note": "W1 integration: restated to spec v1.2 §3.5 guidance (front wing 7k -> 14k for the full-span "
                           "flaps with a per-station solve, rear body + cowls 7.5k -> 11k, tyres 3.6k -> 3.84k); the "
                           "other rows keep the v1.1 table. Soft BUDGET.BREAKDOWN flags a part above +25%; the hard "
                           "limit is the LOD0 total.",
    "ao_max_edge_mm_lod0_bodywork": 80,
    "lod0_tris_max_w2_r1": "W2 gate fix r1: 75,000 -> 78,000, the lead's W7 allowance (desktop LOD0 only; the phones draw "
                           "the player at LOD1): the realism r1 majors (coaming trim, faired halo foot, mirror noses, "
                           "rounder inlet lips) add geometry and the AO split pass gets room for the curved chassis "
                           "panels",
}

S["acceptance"] = {
    "regs": "every envelope in regs_2026_envelopes.json (full list, not only nose/chassis) + the v1.1 fixes above",
    "pov_composite": {
        "camera": "eye_design + (-0.030, +0.040, 0) game, pitch 4.5 deg down; GLB + camera-space wheel/hands/tub in "
                  "'close' AND 'full'",
        "framing_r1": {"key": "p7_f-20_r10.474_c14.5", "pitch_deg": 7.0, "lift_mm": 40, "forward_mm": -20, "side_mm": -30,
                       "rim_deg": 10.474, "close_deg": 14.5,
                       "note": "the W1 framing study's candidate for the wave-4 padok profile (lead decision D7; "
                               "pov/variants.mjs key grammar, game mm): the harness runs every gate at R0 and R1, and "
                               "p26/precheck.py checks D2 analytically at both"},
        "matrix": {"hfov_deg": [80, 86, 96, 105], "aspect": ["16:10", "16:9", "2.17:1", "21:9", "portrait 0.56"],
                   "head_yaw_deg": [0, 15, -15]},
        "at_16_9_86": {
            "car_presence_deg_min": 0.5,
            "car_presence_columns_pct": [40, 60],
            "car_presence_note": "lead decision D2 (spec v1.2): replaces v1.1's silhouette 6.0-7.3 deg band and rim-line "
                                 "clearance >= 0.15 deg (proved infeasible in W0-C); evaluated at the reference view and "
                                 "the laptop set x {75, 90} deg, both framings",
            "close_deck_band_pct_min": 7.5,
            "coaming_front_pct_from_top": [61.0, 64.0],
            "tyre_top_x_pct": {"left": [15, 30], "right": [68, 85]}, "tyre_tops_visible": True,
            "fw_endplate_knees_visible": "right: hard; left: >= 0.5% clear of the chassis shoulder or visible at 96 deg",
            "hoop_lowest_pct_max": 33, "hoop_lowest_pct_target": 30, "pillar_width_pct_at_45": 2.5,
            "max_car_depth_game": 2.35, "min_road_depth_game": 3.0,
        },
        "brand_red_wave4": {"dE76_max": 15, "hue_deg_max": 5, "surfaces": ["satin deck", "engine cover"],
                            "rule": "wave-4 acceptance (brand-ads r3, minor): in POV and chase captures of the engine "
                                    "paint, the median lit red on the deck and the engine cover stays within dE76 15 of "
                                    "#E10600 and within 5 deg of its hue (the harness preview material read salmon pink, "
                                    "(249, 142, 142), at grazing view: satin gloss and the environment are tuned for it)"},
        "mirrors": "report every vertex of housings + stays over the matrix; no mirror/stay pixel above y 50% inside the "
                   "tyre columns; at 15 deg head yaw the right glass >= 90% and the left >= 60% of its whole projected area "
                   "visible (lead decision D3, spec v1.2)",
    },
    "chase": {"camera": "CHASE_TUNING distance 8.8 (A/B 8.2), height 3.35, lookAhead 12, lookHeight 0.9, hFOV 88",
              "car_width_pct": [10.2, 12.2], "rw_straight_vs_corner_pixel_change_pct_min": 25,
              "brand_check": "Corner-Mode chase render: for Padok (C) both red RW endplate outer faces visible and "
                             "the red flaps' Straight / Corner Mode change >= rw_straight_vs_corner_pixel_change_pct_min "
                             "of the rear wing's pixels (A: bone flaps)",
              "navy_band_dE76_min_64px": 10,
              "navy_band_note": "gate fix r3 (brand-ads r3): on the 3/4 feed hero at 64 px, the median dE76 over the "
                                "navy band's pixels between C and C with the band set to #16181D (review tool check)",
              "navy_band_rule_w2": {
                  "views": ["feed11w", "ad_feed11"], "min_64px_median": 9.0, "min_110px_median": 11.0,
                  "max_share_dE_lt5_64px": 0.35,
                  "rule": "navy band (C vs Ck, PIL Lanczos): the 64 px median dE76 >= 9.0 on BOTH feed11w and "
                          "ad_feed11, the 110 px median >= 11 on both, and at 64 px no more than 35 % of the band's "
                          "pixels under dE76 5",
                  "status": "W2 gate fix r1: the brand-ads r1 proposal (seconded by phone-rivals r1), pending the "
                            "lead's ratification. The r3 threshold of 10 was calibrated on the w1 renderer: the "
                            "unchanged w1 build reads 9.81 there and 9.26 on the w2 toolkit; the review keeps reporting "
                            "the r3 number beside it. Palette C (#203F8F) stays frozen (W1)"}},
    "lod_iou": {"lod0_lod1_at_15m": 0.93, "lod1_lod2_at_80m": 0.88},
    "palette": {"white_max_srgb": 240, "black_min_srgb": 18, "graphite_vs_carbon_dL_min": 7, "rival_min_dE_oklab_all_cvd": 12,
                "rival_min_dE_vs_asphalt": 15,
                "padok_vs_asphalt_risk": "accepted risk (phone-rivals r2 minor; C frozen, W1): under protanopia the Padok "
                                         "red renders as a dark olive ~5-6 (OKLab x100) from the asphalt at 20-45 m "
                                         "(normal vision ~20). The player's own car is the camera target; for TV / "
                                         "replay / orbit views wave 4 carries a non-colour cue (name / position tag)",
                "rivals_gate_w2_r2": "W2 gate fix r2 (phone-rivals r2, majors): W8 is judged on the equal-distance lineup "
                                     "(tools/review pack set: six cars abreast at 20 / 45 m, day + neutral worlds, two "
                                     "orders, all crown pixels at 2x) and every rival crown also keeps "
                                     "rival_min_dE_vs_asphalt from the rendered road (a rival you cannot see is a "
                                     "gameplay defect); Padok vs asphalt is reported only (C frozen, W1)",
                "rival_cvd_floor": {
                    "min": 11.0, "applies_to_normal": True, "rows_m": [12, 20],
                    "worlds": ["day", "neutral", "golden_a", "night"],
                    "cue": "wave 4: a non-colour rival cue in race views - the rival's name / position tag over the car "
                           "(phone and desktop), so identity never rests on livery colour alone",
                    "status": "W2 gate fix r3 proposal (phone-rivals r3, major 'W8 threshold'), pending the lead's "
                              "ratification",
                    "why": "the r3 lineup (12 / 20 / 45 m, two orders; day, neutral, the golden preset front-lit, a "
                           "floodlit night proxy; golden backlit reported) with REGION-aware pairs (the largest of "
                           "crown / lower band / flaps, each >= 40 px at 2x) measures every pair >= the floor at the "
                           "race distances 12 / 20 m in every vision type - not the 12 target in every row. At 45 m only "
                           "the crowns are big enough to count and six coloured identities reach ~4-6 under deutan / "
                           "protan in the golden light (crown-only, reported): identity there needs the cue, not paint. "
                           "The floor is the MEASURED minimum (build/w2 review pack gate), not an aspiration",
                    "measured_at": "W2 gate fix r3 lineup (tools/review pack set)"},
                "lookalike_exceptions": {
                    "lazur": "originality r3 (minor, lead decision (a)): the azure crown #00BCF8 sits ~7 dE76 from the "
                             "Barclays light blue and its white wings repeat the FW48's light-blue / white pairing; "
                             "accepted residual risk - a colour alone is not a mark, the FW48's gloss-blue base, black "
                             "sweep and red / white keyline are absent, and every hue move of Лазур out of the light-"
                             "blue family broke the W8 lineup (CVD) elsewhere. P4 compares it with FW48 references at "
                             "71 px once the owner allows reference images"},
                "red_motifs_per_view_max": 3,
                "red_share_pct_max": {"side": 45, "top": 52, "front34": 42, "rear34": 42, "chase": 33, "pov": 15},
                "red_share_status": "W2 integration proposal, pending P4 + chair ratification (spec 4.7: P4 restates "
                                    "the cap for the wave-2 gate). The spec's 12 % per view was written for livery B "
                                    "(red as an accent); in C red is the canvas (D5-REVISED), so the cap now guards the "
                                    "two-colour identity - the navy band, the dark floor and the tyres stay in every "
                                    "view - and the driver's view: the W2 measurement (M b1: top 44.6, side 36.2, 3/4 "
                                    "33.3, chase 25.5, POV 12.2 %) + ~7 pp, POV + ~3 pp. Measured on flat unlit masks "
                                    "(tools/review masks set, PALETTE.RED_SHARE)",
                "tricolour": "LIVERY.TRICOLOUR (spec 4.7, hard at wave 2): P4 judges the images; the automated proxy "
                             "is tools/review/review_lib.TRICOLOUR on the flat masks of every view (red, white and "
                             "blue in adjacent horizontal bands, each >= 4 % of the car's height, thinnest >= 0.25 "
                             "of the thickest, over >= 3 % of the car's width = FAIL). The W3 pinstripe (11 mm "
                             "against 130-205 mm fields, ratio ~0.07) reads as a keyline by this measure"},
    "mesh": {"manifold": True, "closed_shells": "all", "zero_area_eps_m2": 1e-10, "sym_tol_mm": 0.5,
             "region_per_triangle": "uniform", "mark_uv_overlap": False},
    "export": {"color_roundtrip": "COLOR_0 ids survive Blender -> glTF -> gltfpack -> three.js decode (test)"},
}
