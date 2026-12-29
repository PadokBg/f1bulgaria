"""Part registry: part -> node, material, default region, part id, finish flag, LOD resolution; plus the id tables.

COLOR_0 (FLOAT_COLOR, CORNER, linear): R = baked AO (1.0 until wave 2), G = finish/panel flag / 4,
B = part id / 8 (light id / 8 on `lights`), A = region id / 8. Decode round(c * 8) for B/A, round(g * 4) for G.

Region template v3 (lead decision D5-REVISED, 2026-09-24 12:30): the livery is palette DATA over 8 region slots, 9
since step 5 (errata E40: slot 8 `halo`, the LOD0 hoop and pillar shell, see below).
Direction C „Падок червено“ is the default for every render and for the gate; A „Графит / Кост“ stays only as a
generator-side comparison mapping over the SAME regions (never exported: region_template_extras carries the shipped
palettes only); B „Нейви / Бяло / Червено“ was deleted in W2 gate fix r2. The slots, by the part builders' rules:
  upper canvas (crown)  - everything above the Острие line: the nose / chassis above the chine (tip face included),
                          the tub walls and rim top, the sidepod tops above the shoulder crease (inlet-cowl skin
                          included), the engine cover, the roll hoop / airbox outer + its fillets into the engine
                          cover, the fin (gate fix r3: engine-cover bodywork, one red top line nose -> RW), the
                          rear-body rear face;
  lower band (prow)     - below the Острие line down to the undercut: nose / chassis sides below the chine and the nose
                          underside, the sidepod flanks between the undercut and the shoulder crease, the halo's
                          chassis pieces (plinth boot, rear-mount blocks + boots; LOD1 / LOD2: the whole halo), mirror
                          housings, the position-1 pod, FW / RW main planes (both surfaces), RW endplate INNER faces,
                          the floor-edge line, the tail;
  blade                 - FW + RW el2 / el3, both surfaces (C: canvas red since gate fix r3, so the aero modes read);
  endplate              - FW endplates + footplates (all faces), RW endplate OUTER faces, the fin trailing-edge band;
  accent_line           - the split crease's radius band on the sidepod tops (the arrowhead), kept as a region with its
                          own edge loops; C maps it to the canvas red (see PALETTES["C"]);
  lip                   - the airbox lip band (the bezel ON the inlet face, facing forward) and the sidepod inlet lips
                          (the D section: a 4 mm inner edge round, the front face, the outer round; no red there in C:
                          the Audi R26 device);
  carbon / tcam         - as before (floor, undercut, ducts, radiators, suspension, pods, louvre insets / T-cam);
  halo                  - step 5 (errata E40, plan D2): the LOD0 hoop + fairing + feet (`halo`) and the pillar shell
                          (`halo_pillar` less the plinth boot and the position-1 pod, which stay chassis in prow).
                          Its palette colour is the colour the halo showed before (the lower band, hex-equal in every
                          livery); its finish is a gloss lacquer (FINISH_SLOT halo), the faces that look down
                          (body-frame n.y < -0.3) or into the cockpit (at the design eye within 60 deg, from ahead of
                          the eye: the rear hoop behind the head stays gloss) satin (flag 4).
                          LOD1 / LOD2 keep the halo in prow (their geometry and ids are unchanged).
Inlet interior rule (W2 livery, lead decision W1: "inlet ducts inside are carbon / satin dark - no red or blue sliver
inside the mouth"): every face INSIDE a mouth - deeper than the lip's edge round behind the inlet face - is carbon with
the satin flag in every livery: the airbox duct and filter face, the sidepod duct walls and radiator face (since gate fix
r3 the duct also runs in front of the chassis, so no tub wall shows through). The sidepod lip | duct boundary stays on
the duct-wall ring: REG.SIDEPOD.INLET_APERTURE measures the regulation aperture on exactly that boundary.
PALETTE.INLET_INTERIOR checks the rule on the built body (no non-carbon face inside either sidepod duct prism).
The Острие line (spec 1.2) is the nose chine -> the tub's chine -> the inlet cowl's shoulder ray -> the rear body's
shoulder crease: every red | navy boundary is a feature vertex of a lofted section, so it is an edge loop
(MESH.REGION_BOUNDARY_STEPS).
"""

REGION = {
    "carbon": 0,       # floor, plank, diffuser, boards, undercut, ducts, pylons, suspension, uprights, stays, pods
    "prow": 1,         # LOWER BAND: below the Острие line, halo chassis (LOD1/2: halo), mirrors, main planes, RW EP in
    "crown": 2,        # UPPER CANVAS: nose / chassis top above the chine, sidepod tops, engine cover, roll hoop, fin
    "blade": 3,        # FW + RW el2/el3, both surfaces
    "tcam": 4,         # T-camera (palette slot "tcam")
    "endplate": 5,     # FW endplates + footplates, RW endplate outer faces, fin trailing-edge band
    "accent_line": 6,  # the split crease's band on the sidepod tops (C: canvas red; white read as a swoosh)
    "lip": 7,          # airbox lip band + sidepod inlet lips
    "halo": 8,         # step 5 (E40): LOD0 hoop + pillar shell, gloss lacquer (A = 8 / 8 = 1.0)
}
REGION_DECODE = "round(a * 8)"

# Finish / panel flag (COLOR_0.G * 4). D5-REVISED: flag 4 is the SATIN low-gloss finish - the anti-glare deck ahead of the
# driver (the same red as the nose, low gloss) and the dark ducts / holes / louvre insets (W0-W1 called it "matte").
FLAG = {"default": 0, "marks": 1, "metal": 2, "number": 3, "satin": 4}
FLAG_DECODE = "round(g * 4)"
# Shading per flag for the engine (wave 4) and the review renders; flag 0 takes its slot's finish (FINISH_SLOT).
FINISH_FLAG = {
    "satin": {"rough": 0.55, "clearcoat": 0.2, "cc_rough": 0.35,
              "why": "D5-REVISED: low-gloss anti-glare deck (a red satin, not a dead matte: it still reads as paint in "
                     "the chase view) and the dark ducts / holes"},
    "metal": {"metalness": 1.0, "rough": 0.35},
}
# cc_rough = the clear coat's own roughness (default 0.1: a wet gloss coat). W2 gate fix r1 (realism r1 major 'carbon
# finish' + brand-ads r1 minor 'dark ad plates'): exposed carbon was piano gloss (rough 0.35, coat 1.0 at 0.1), so in the
# studio it mirrored the light floor and rendered as grey primer - lighter than the navy band above it (hero34: carbon
# L* 30.1 against navy 27.8, floor top 46.3), and on the dark plates the floor and links caught the suns as white
# streaks. 2026 cars run satin exposed carbon: rough 0.52 under a thin, soft coat (0.25 at 0.35). The lower band
# (prow) keeps a gloss but a softer one (coat 0.7 -> 0.5), so the navy is not flattened against the studio's reflections.
# W2 gate fix r2 (brand-ads r2, minor 'crown specular over the lockup'): the canvas's wet gloss coat (1.0 at coat
# roughness 0.1) laid a tight white band across the white engine-cover lockup in the 3/4 views (right34 read „Падон.“,
# ink vs ground 1.7-1.8:1). The crown keeps a gloss but a softer coat (0.8 at 0.2): the highlight spreads and drops,
# the lockup keeps >= 3:1 (tools/review ads set, lockup_contrast)
FINISH_SLOT = {  # gloss by default; the lower band a touch softer so the red canvas carries the highlights
    "crown": {"rough": 0.25, "clearcoat": 0.8, "cc_rough": 0.2}, "endplate": {"rough": 0.3, "clearcoat": 1.0},
    "accent_line": {"rough": 0.3, "clearcoat": 1.0}, "blade": {"rough": 0.3, "clearcoat": 1.0},
    "prow": {"rough": 0.42, "clearcoat": 0.5, "cc_rough": 0.15}, "lip": {"rough": 0.45, "clearcoat": 0.5},
    "carbon": {"rough": 0.52, "clearcoat": 0.25, "cc_rough": 0.35}, "tcam": {"rough": 0.5, "clearcoat": 0.0},
    # step 5 (errata E40, plan D2): the halo is lacquered titanium / composite (ultra-specs P3 halo lacquer: a gloss
    # coat with a sky highlight along the tube), not the lower band's softer coat it shared until then. The engine
    # shows this row with visualsV2 on and prow's row with it off (uHaloLacquer, plan D11)
    "halo": {"rough": 0.35, "clearcoat": 1.0, "cc_rough": 0.10},
}
COAT_ROUGH_DEFAULT = 0.1

PART = {"body": 0, "fw_flap_l": 1, "fw_flap_r": 2, "rw_flap": 3,
        "upright_fl": 4, "upright_fr": 5, "upright_rl": 6, "upright_rr": 7}
LIGHT = {"rain": 1, "endplate_l": 2, "endplate_r": 3, "mirror_l": 4, "mirror_r": 5}
# FIA +Y is the driver's RIGHT (game -X). Builders model the right side and mirror, so they emit *_r ids.
# Lens colour per lamp kind (extras.padok.lights.<kind>.colour; W3 fix, contract-integrity panel). padok_lights is one
# uniform red material, so the engine colours the LOD0 `lights` mesh and the LOD1 part-8 faces by light id from these.
# The rain light and the endplate lamps are red (the palette's "lights" colour, the same on every shipped car); the
# 2026 lateral safety lights in the mirror housings (C3.7.6 b,c) are amber - the game's lamp renderer draws them
# amber (rearLights.js LAMP_DISPLAY.amber.core 1.0 / 0.66 / 0.16 -> #FFA829), so the lens matches its glow.
MIRROR_LIGHT_AMBER = "#FFA829"

TYRE_ZONE = {"rubber": 0, "compound": 1, "rim": 2, "cover": 3, "cover_ring": 4, "hole": 5, "nut": 6, "inner": 7}
# Tyre meshes carry the zone id in COLOR_0.A (the engine still zones padok_tyre by wheel-local radius from extras;
# the id is there for tier R, which colours on the CPU).
# W1-G5 note for wave 4: zone padok_tyre by COLOR_0.A (or at least by radius AND the sign of the wheel-local axial
# coordinate), never by radius alone. Since wave 1 the inboard face has its own zones at radii that are cover / ring /
# nut radii on the outboard face (rim flange 228-248 mm, barrel wall and floor 0-228 mm, zone "inner"), and both
# sidewalls carry the compound ring as loop bands (c0-c1). A radius-only shader paints a red nut in the inboard floor.

# LOD1 light encoding - DECISION (W1-G5, for G2's tail/rain light and G1's mirror lights; wave 3 implements it in
# build_car.build_lod and proves it with the COLOR_0 round trip). At LOD0 the lights are their own node (`lights`,
# B = light id / 8). At LOD1 they merge into body__lod1, where B is the PART id: 1-3 are the moving flaps (kept at
# LOD1, the aero animates on rivals) and 4-7 are unused there only because the uprights are baked static, so light
# ids 1-5 in B would drive flaps. Decision: on body__lod1 a light face carries part id 8 (B = 8 / 8 = 1.0, the one
# value no part uses at any LOD) and its LIGHT id in A (A = light id / 8, 1-5) instead of a region; G = flag 0. The
# engine tests round(b * 8) == 8 first and renders those faces emissive by round(a * 8), never through the palette;
# tier R (CPU colours) does the same. Rejected: light ids in 4-7 (five lights, four ids; and it would make the LOD1
# part-id meaning differ from LOD0's), a sixth vertex channel (glTF COLOR_0 is the only colour set the game reads).
# Wave 3 (W3 pack): build_lod writes it (part 8, light id in A, flag 0 on every LOD1 light face); MESH.body__lod1.IDS
# and scripts/game/car-contract-selftest.mjs (three.js round trip of the packed GLB) prove it.
LOD1_LIGHTS = {"part_id": 8, "b": 1.0, "light_id_channel": "A", "decode": "round(b * 8) == 8 -> light round(a * 8)",
               "status": "implemented in wave 3 (W3 pack)"}

# ---------------------------------------------------------------- tyre-zone finish (W2 livery, lead decision W4)
# padok_tyre shading per zone for the engine (wave 4) and the review renders. W4 "wheels calm": the cover is a dark
# satin disc, the rim flange a dark satin metal (no light ring: the zone colour is ~carbon in every palette), the hub nut
# keeps the car's identity colour but SATIN (not a glossy proud hex).
TYRE_FINISH = {
    "rubber": {"rough": 0.9}, "compound": {"rough": 0.85},
    "rim": {"metalness": 1.0, "rough": 0.5, "why": "W4: dark satin metal flange; the geometry keeps its metal flag"},
    "cover": {"rough": 0.5, "clearcoat": 0.3}, "cover_ring": {"rough": 0.5, "clearcoat": 0.3},
    "hole": {"rough": 0.8}, "inner": {"rough": 0.8},
    "nut": {"rough": 0.5, "clearcoat": 0.2, "why": "W4: the hub nut is satin (realism r3: a glossy hex read as a toy bolt)"},
}

# ---------------------------------------------------------------- LOD2 wheels (W2 livery, lead decision W8)
# At LOD2 the wheels are baked into body__lod2, where COLOR_0.A is a REGION, not a tyre zone. Each zone goes to the slot
# whose colour is the zone's colour in EVERY shipped palette (PALETTE.LOD2_WHEELS: dE76 <= 6 zone vs slot): tcam
# (#16181D) = the dark cover, rubber, hole, inner and nut (the D76 nut, W4, is sub-pixel beyond the 60 / 80 m switch); carbon
# (#2B2E33) = the rim flange and the compound band. So a LOD2 wheel keeps the dark cover colour of its LOD1 wheel in
# every livery (gate fix r3 sent rubber to carbon and kept the metal flag on the rim: a glossy grey tyre at LOD2).
# All LOD2 wheel faces take flag 0 (no metal sparkle at 60 m and beyond). build_car.build_lod reads this table.
LOD2_WHEEL_REMAP = {"rubber": "tcam", "compound": "carbon", "rim": "carbon", "cover": "tcam", "cover_ring": "tcam",
                    "hole": "tcam", "nut": "tcam", "inner": "tcam"}

# ---------------------------------------------------------------- tailpipe heat tint (W2 livery, lead decision W9)
# The tailpipe is the only body geometry with the metal flag (2). On flag-2 faces COLOR_0.A carries the METAL ZONE, not
# a region (the same overloading pattern as LOD1_LIGHTS): 0 = steel (palette "metal"), 1 = heat tint (palette
# "metal_heat", a burnt bronze) on the pipe's last heat_len_mm of outer wall and the exit annulus (an edge loop of the
# lathe, LOD0 and LOD1; LOD2 keeps the plain pipe), 2 = soot (palette "metal_soot") on the bore and its floor (seen
# through the exit from the chase camera: a mid-grey bore read as the "pale PVC tube" of realism r1). The engine / tier
# R test the flag FIRST and never read a region on flag-2 faces. Replaces the earlier plan to paint the tint as a
# marks-atlas gradient (an SDF ink model has no gradient channel, and rivals carry no atlas).
# W2 gate fix r1 (realism r1, minor 'exhaust tailpipe': a uniform bronze over the whole pipe read as a copper tube):
# heat_len_mm 80 -> 50, the tint concentrated at the exit
METAL_ZONE = {"steel": 0, "heat": 1, "soot": 2, "heat_len_mm": 50.0, "lods": [0, 1],
              "decode": "round(g * 4) == 2 -> metal zone round(a * 8): 0 steel, 1 heat, 2 soot"}

# ---------------------------------------------------------------- ghost colours (the game's ghost hologram tints)
# The game's tintGhostRig: gold = the official ghost, coral = a leaderboard / race rival's ghost, blue = the player's
# own best. The gold is solo-only (Game.js #updateGhost hides it with opponents on track; errata E7): reported, not
# gated. W4 lead decision: the race-rival tint clears dE(OKLab x100, p26/validate_geom.delta_e_ok) >= 12 against the
# crown AND the lower band (prow) of every rival palette under normal / protan / deutan / tritan vision; the W2-W3
# fuchsia #E879F9 sat 1.3 from Лазур (deutan). #FC787C is the best of an sRGB step-4 search under OKLab L >= 0.70,
# chroma >= 0.10 and >= 15 from the asphalt #3A3B3D: 12.2 to the nearest rival region (Слънчоглед crown, tritan), soft
# terms 12.2 from the Padok red #E10600, 12.8 from the gold, 17.5 from the personal blue (car-w4 contract report).
GHOSTS = {"official": "#F2C14E", "rival": "#FC787C", "personal": "#9FC8FF"}

# ---------------------------------------------------------------- palettes (sRGB hex) for review sheets / tier R
# W1 gate fix (realism r1: the tailpipe read as a pale grey PVC tube): "metal" (flag 2 on body faces = the tailpipe only;
# the rims are coloured by their tyre zone) is a dark heat-treated steel tone, #B8BCC2 -> #57524C. W2 (lead decision
# W9): the heat tint near the exit is a vertex zone (METAL_ZONE above), coloured "metal_heat" - the same in every
# palette (the pipe is the same part on every car).
# Keys: "C" is Padok (the frozen palette C, lead decision W1); the five rivals use the design's latin keys
# (design/common.py livery.palettes: slanchogled, lazur, lavandula, pirin, dunav). Three copies stay equal: this
# table, design/common.py livery.palettes and pov/harness.js (tests/test_livery.py checks all three).
PALETTES = {
    "C": {
        "label": "C Падок червено (D5-REVISED: the default for every render and the gate)",
        # Padok red is the canvas (upper), navy the lower shadow band; the lips are navy (no red airbox / inlet
        # lining), the wing main planes navy with red flaps and red endplates, the wheels calm (dark cover, dark rim,
        # no ring; the compound band a quiet grey, not red). accent_line = the canvas red, NOT white (gate fix r1): the split crease's band runs
        # outboard for its first ~70 mm (X 1290 -> 1360) and then inboard while the solved fold drops from 15.5 to
        # 8.5 deg, so in white it was a hooked stroke tapering from 37 to 17 mm - it read as a swoosh-like tick in
        # every 3/4 view (build/w1-fix-r1c/final_rr/C_c_keyline_34.png), a famous-mark resemblance. White stays for
        # the (wave 2) wordmark and the white ink; a constant-width pinstripe, if wanted, is a wave-2 mark.
        # Gate fix r3:
        # - navy #121E3A -> #203F8F (prow, lip): at L* 11.7 / C* 20 the band rendered near-black under Neutral in shade
        #   and at feed / story thumbnail sizes (brand-ads r3: dE76 vs a black band 5.7-8.6 at 48-110 px), so C read
        #   as the generic red-over-black; #203F8F is L* 29.0 / C* 51.2 (dE76 vs black 51.8, dL* +10.2 over carbon,
        #   white ink 8.4:1). A first try, #1D3A82 (L* 26.4), passed the brand panel's 64 px check with no margin
        #   (median dE76 10.1 against the >= 10 it asks for); #203F8F keeps a navy hue (291 deg) with that margin
        # - blade navy -> red: the RW flaps were navy on a navy main plane over asphalt, so the Straight / Corner Mode
        #   change was ~24 % of the flap pixels in the phone chase view (spec 5.5 needs >= 25 % of the wing), and the
        #   car read as a dark shape head-on. D5-REVISED keeps navy on the main planes, not the flaps
        # - rim #9A9EA3 -> dark gunmetal #3A3D42: the light rim flange read as a white pinstripe ring ("calm wheels,
        #   no white ring") and was the car's main shimmer source on phones. W2 (lead decision W4, "rim zone dark"):
        #   #3A3D42 -> #2C2E33 (L* 25.7 -> 18.9, carbon within dE76 0.5), satin (TYRE_FINISH): the flange still
        #   separates tyre and cover (dE76 10.7 against the cover) without reading as a ring. The nut: red, satin
        # W2 (lead decision W1): palette C is FROZEN - crown / blade / endplate #E10600, prow / lip #203F8F (ratified),
        # carbon #2B2E33, tcam #16181D. accent_line stays #E10600 (= crown) for good: the W3 pinstripe is SDF ink in the
        # marks atlas (livery.padok_marks pinstripe, on the shoulder crease), not the accent_line region, so the old
        # split-crease band stays painted as the canvas it sits in and can never show its swoosh-like hook again
        # (tests/test_livery.py; the rivals follow the same rule: accent_line = crown)
        # - number_field None: no white number fields in C. The fields were the brightest elements on the car, read
        #   as stickers and (face-selected) had stepped outlines; the white ink sits straight on the canvas red
        #   (numbers.ink_rule large-glyph rule: 4.3:1 >= 3:1 for glyphs >= 60 mm)
        # - W2 (lead decision W2, integration): no "fields" either. The gate-fix-r3 white tab for the 32 mm driver code
        #   on the tub is gone with that panel: the code is now 60 mm SDF ink on the navy chassis side (8.4:1,
        #   livery.padok_marks driver_code), so C has no white field of any kind
        "slots": {"carbon": "#2B2E33", "prow": "#203F8F", "crown": "#E10600", "blade": "#E10600", "tcam": "#16181D",
                  "endplate": "#E10600", "accent_line": "#E10600", "lip": "#203F8F",
                  "halo": "#203F8F"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#E10600", "inner": "#141516"},
        "number_field": None, "ink": "#EFEFEC", "visor": "#EFEFEC",
        "number_ink": "#EFEFEC", "marks": True, "name": "Падок", "number": 26,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    "A": {
        "label": "A Графит / Кост (data mapping only)",
        "slots": {"carbon": "#2B2E33", "prow": "#1E1F23", "crown": "#EDE8DE", "blade": "#EDE8DE", "tcam": "#16181D",
                  "endplate": "#1E1F23", "accent_line": "#EDE8DE", "lip": "#1E1F23",
                  "halo": "#1E1F23"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#E10600", "rim": "#9A9EA3", "cover": "#1E1F23",
                 "cover_ring": "#EDE8DE", "hole": "#0C0D0E", "nut": "#E10600", "inner": "#141516"},
        "number_field": "#1E1F23", "ink": "#EDE8DE", "visor": "#EDE8DE",
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.85, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    # "B" Нейви / Бяло / Червено: DELETED in W2 gate fix r2 (lead decision on originality r1 / r2, minor): its block
    # layout matched a published 2026 car (design/common.py livery changelog), so it is not kept even as comparison data
    # ------------------------------------------------------------ the five rivals (W2 livery, lead decision W8)
    # W2 gate fix r3 (originality r3 major 'Слънчоглед = McLaren papaya'; phone-rivals r3 majors 'W8 lighting coverage',
    # 'region-aware re-spacing'; brand-ads r3 minor 'wheels'): judged on the r3 lineup (12 / 20 / 45 m; day, neutral,
    # golden front-lit, floodlit night; region-aware pairs - tools/review pack set) and the lookalike table
    # (review_lib.LOOKALIKE_*):
    # - Слънчоглед crown #F89C00 -> golden #F8B400 (hue 81 deg, 28-31 dE76 from the papaya family; the gold ghost that
    #   kept it amber is solo-only, errata E7) over a lighter, visibly brown band #8A5A2E (L* 43, not the near-black
    #   lower body that read as yellow-over-black); cream flaps stay
    # - Лавандула inverted: a light lilac lower band / main planes #D9C6EC and deep aubergine flaps + endplates #4A2A5A -
    #   the only dark-winged rival, so its flaps no longer copy Лазур's white or Слънчоглед's cream and its band stands
    #   off the night road; the orchid crown stays (#A86CA8: lifting it to reach the asphalt rule collapsed Лазур /
    #   Лавандула under deutan at 45 m)
    # - Пирин: band warm granite -> cool slate #5A6472 and flaps sand -> cool stone #A9B4C2 (its warm secondaries sat on
    #   Слънчоглед's under every vision type at 20 m)
    # - every rim #2C2E33 -> #383B40 (L* 25, still calm-wheel): the rim lip reads round the dark cover
    # Лазур / Дунав unchanged (Лазур's Barclays-blue proximity is a recorded exception, acceptance.palette.
    # lookalike_exceptions); W8 floor: acceptance.palette.rival_cvd_floor
    # Full 8-slot + tyre-zone mappings; uMarksOn = 0 (no Padok marks); numbers 9 / 21 / 38 / 52 / 70.
    # W2 gate fix r2 (phone-rivals r2 majors 'Пирин on asphalt' + 'W8 pairs at equal distance'; originality r2 minors
    # 'Пирин dark + green', 'Лазур ~ Petronas teal'): the crowns were re-chosen on RENDERED colours in the W8 lineup
    # (tools/review pack set: six cars abreast at 20 / 45 m, day + neutral worlds, two orders). A per-position render
    # model fitted on 384 calibration crowns (build/w2-gate-fix-r2/cal, OKLab median error 0.2-0.7) drove a search over
    # ~10,000 candidate crowns per car: no set reaches 12 on every row (the Padok red, frozen, and the gold ghost bind the
    # yellow / blue / violet / white identities at ~9-11 under the CVD types; normal vision reaches >= 12), so the set
    # maximises the minimum with every rival >= 15 from the rendered asphalt (no dark rival); verified by rendering. Lightness tiers: Пирин 92, Слънчоглед 72, Лазур 71, Лавандула 54, Дунав 44.
    # (superseded by the W2 gate fix r2 paragraph above) W2 gate fix r1 (phone-rivals r1, major): the crowns were
    # re-spaced so every pair separates by LIGHTNESS or by a hue
    # difference that survives every CVD type, chosen on RENDERED crowns (the review toolkit's pack set: the six cars in
    # the phone world at 844x390, 7-34 m; 212 candidate sets rendered): lightness tiers Пирин 10 (night slate), Padok 47 /
    # Дунав 45 / Лавандула 44 (apart by hue), Лазур 62, Слънчоглед 96. Rendered worst 10.3 (Padok / Пирин, protan, the
    # chase pack; every other pair and vision type >= 12.4) - was 5.3; flat hexes worst 12.2 (Лазур / Дунав tritan);
    # every rival >= 13.5 from the gold ghost (flat). Two chromatic rivals keep their family (Лазур turquoise, Дунав
    # blue), Слънчоглед a yellow at petal lightness, Лавандула a violet at plum depth, Пирин is the dark neutral. Rules shared by all five: accent_line = crown, lip = prow, tcam = cover = #16181D and no
    # cover ring (calm wheels, W4; LOD2-safe), rim #2C2E33, compound #34373C, hub nut = crown (satin); no lower band
    # darker than L* 25; flaps (blade) >= dE76 25 from the main planes (prow) so Straight / Corner Mode reads.
    "slanchogled": {
        "label": "Слънчоглед (rival 9)",
        # W2 gate fix r3: a golden sunflower crown #F8B400 (L* 78) over a brown lower band #8A5A2E (the flower's
        # centre) with petal-cream flaps + endplates #F4E3B0 (r2: amber #F89C00 over chestnut #6B4226)
        "slots": {"carbon": "#2B2E33", "prow": "#8A5A2E", "crown": "#F8B400", "blade": "#F4E3B0", "tcam": "#16181D",
                  "endplate": "#F4E3B0", "accent_line": "#F8B400", "lip": "#8A5A2E",
                  "halo": "#8A5A2E"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#F8B400", "inner": "#141516"},
        "number_field": None, "number_ink": "#16181D", "marks": False, "name": "Слънчоглед", "number": 9,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    "lazur": {
        "label": "Лазур (rival 21)",
        # W2 gate fix r2 (originality r2: #22A6AE sat ~9 dE76 from the Petronas teal): an azure sky blue #00BCF8 (L* 71, 42 dE76 from that teal), one colour with foam-white flaps + endplates
        "slots": {"carbon": "#2B2E33", "prow": "#00BCF8", "crown": "#00BCF8", "blade": "#EEF1F1", "tcam": "#16181D",
                  "endplate": "#EEF1F1", "accent_line": "#00BCF8", "lip": "#00BCF8",
                  "halo": "#00BCF8"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#00BCF8", "inner": "#141516"},
        "number_field": None, "number_ink": "#16181D", "marks": False, "name": "Лазур", "number": 21,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    "lavandula": {
        "label": "Лавандула (rival 38)",
        # W2 gate fix r3: an orchid lavender crown #A86CA8 (L* 54, dark ink 4.55:1) over a light lilac lower band
        # #D9C6EC with deep aubergine flaps + endplates #4A2A5A (r2: plum band, pale lilac flaps)
        "slots": {"carbon": "#2B2E33", "prow": "#D9C6EC", "crown": "#A86CA8", "blade": "#4A2A5A", "tcam": "#16181D",
                  "endplate": "#4A2A5A", "accent_line": "#A86CA8", "lip": "#D9C6EC",
                  "halo": "#D9C6EC"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#A86CA8", "inner": "#141516"},
        "number_field": None, "number_ink": "#16181D", "marks": False, "name": "Лавандула", "number": 38,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    "pirin": {
        "label": "Пирин (rival 52)",
        # W2 gate fix r2 (phone-rivals r2 major: the night-slate crown was asphalt-coloured; originality r2: dark + green read as a current-grid family): Pirin's snow #F2E8D2 (warm ivory snow, L* 92: a neutral white rendered sky-blue in the day lineup and met Лазур under protan, 8.2) over a warm granite band #6E6A62 with sand-ochre flaps + endplates #C9A46A - no dark body, no green / teal / lime
        "slots": {"carbon": "#2B2E33", "prow": "#5A6472", "crown": "#F2E8D2", "blade": "#A9B4C2", "tcam": "#16181D",
                  "endplate": "#A9B4C2", "accent_line": "#F2E8D2", "lip": "#5A6472",
                  "halo": "#5A6472"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#F2E8D2", "inner": "#141516"},
        "number_field": None, "number_ink": "#16181D", "marks": False, "name": "Пирин", "number": 52,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
    "dunav": {
        "label": "Дунав (rival 70)",
        # W2 gate fix r2: a deeper cobalt #005CF0 (L* 44, white ink 4.95:1) keeps the lineup's lightness
        # tiers apart; mint flaps + endplates
        "slots": {"carbon": "#2B2E33", "prow": "#005CF0", "crown": "#005CF0", "blade": "#36D399", "tcam": "#16181D",
                  "endplate": "#36D399", "accent_line": "#005CF0", "lip": "#005CF0",
                  "halo": "#005CF0"},
        "tyre": {"rubber": "#1A1B1D", "compound": "#34373C", "rim": "#383B40", "cover": "#16181D",
                 "cover_ring": "#16181D", "hole": "#0C0D0E", "nut": "#005CF0", "inner": "#141516"},
        "number_field": None, "number_ink": "#F4F2EC", "marks": False, "name": "Дунав", "number": 70,
        "trim": "#24262B", "glass": "#3A4450", "lights": "#FF1A1A", "satin_mul": 0.9, "metal": "#57524C",
        "metal_heat": "#6E5238", "metal_soot": "#2A2725",
    },
}
# W2 gate fix r3 (brand-ads r3, major 'head-on story'): the review helmet's visor aperture - a dark graphite /
# iridium tint (the palette's "visor" colour is only the thin rim round it); wave 4 buildHelmet takes the same layout
HELMET_VISOR_TINT = "#1A1F2B"
DEFAULT_PALETTE = "C"
PADOK_PALETTE = "C"
RIVAL_PALETTES = ("slanchogled", "lazur", "lavandula", "pirin", "dunav")
SHIPPED_PALETTES = (PADOK_PALETTE,) + RIVAL_PALETTES  # A is generator-side comparison data only (never exported)

# ---------------------------------------------------------------- materials (data carriers; the engine shades)
MATERIALS = {
    "padok_paint": {"base": "#FFFFFF", "rough": 0.4},
    "padok_trim": {"base": "#24262B", "rough": 0.8},
    "padok_mirror_glass": {"base": "#3A4450", "rough": 0.05, "metal": 1.0},
    "padok_lights": {"base": "#FF1A1A", "rough": 0.3, "emissive": "#FF1A1A"},
    "padok_tyre": {"base": "#1A1B1D", "rough": 0.9},
    "padok_proxy": {"base": "#000000", "rough": 1.0},
}

WHEELS = ("fl", "fr", "rl", "rr")

# node -> material (spec 3.2). Wheel empties are added by the exporter.
NODES_LOD0 = {
    "body": "padok_paint", "halo": "padok_paint", "halo_pillar": "padok_paint",
    "cockpit_bead": "padok_trim", "headrest": "padok_trim", "mirror_glass": "padok_mirror_glass",
    "lights": "padok_lights",
    # W2 gate fix r2 (realism r2): steering wheel + column (+ a dash binnacle until step 7 W2.5), LOD0 only, hidden
    # onboard (spec 3.2 rule of cockpit_bead / headrest: the camera-space cockpit draws its own wheel). Paint material
    # with regions (body, column and display tcam since step 7 W2.5 - carbon read as a grey box from the T-cam; grips
    # the car's lower band), so the wheel reads against the dark well by its grips
    "controls": "padok_paint",
    **{f"wheel_{w}_tyre": "padok_tyre" for w in WHEELS},
}
NODES_LOD1 = {"body__lod1": "padok_paint", **{f"wheel_{w}_tyre__lod1": "padok_tyre" for w in WHEELS}}
NODES_LOD2 = {"body__lod2": "padok_paint"}
NODES_PROXY = {"shadow_proxy": "padok_proxy"}
NODE_MATERIAL = {**NODES_LOD0, **NODES_LOD1, **NODES_LOD2, **NODES_PROXY}
HUB_LOCAL_NODES = {f"wheel_{w}_tyre": w for w in WHEELS} | {f"wheel_{w}_tyre__lod1": w for w in WHEELS}
# Hidden in the driver's-eye view (spec 3.2: cockpit_bead, headrest; errata E2: controls - the camera-space cockpit
# draws its own wheel). extras.padok.nodes.onboardHidden carries it to the engine.
ONBOARD_HIDDEN = ("cockpit_bead", "headrest", "controls")

# Where a LOD0 node's geometry goes at the lower LODs (None = dropped). spec 3.2 / JSON lod.lod1 / lod.lod2.
LOD_NODE_MAP = {
    1: {"body": "body__lod1", "halo": "body__lod1", "halo_pillar": "body__lod1", "cockpit_bead": "body__lod1",
        "headrest": "body__lod1", "lights": "body__lod1", "links": "body__lod1", "mirror_glass": None, "controls": None,
        **{f"wheel_{w}_tyre": f"wheel_{w}_tyre__lod1" for w in WHEELS}},
    2: {"body": "body__lod2", "halo": "body__lod2", "halo_pillar": "body__lod2", "cockpit_bead": "body__lod2",
        "headrest": "body__lod2", "lights": None, "links": None, "mirror_glass": None, "controls": None,
        **{f"wheel_{w}_tyre": "body__lod2" for w in WHEELS}},
}

# ---------------------------------------------------------------- per-part resolution by LOD
# pts = points per half-section (nose, rear body) or per airfoil surface; st = stations; seg = arc segments.
RES = {
    "nose_chassis": {0: {"arc": 3, "edge": 1, "st": 34}, 1: {"arc": 1, "edge": 0, "st": 14}, 2: {"arc": 0, "edge": 0, "st": 7}},
    # bead_path 72 -> 60 (gate fix r1, LOD0 budget): the R15 coaming tube is hidden in the driver's view; 30 path points
    # per half keep ~8 deg steps round the R150 plan corners. bead_seg stays 10: an even count with a vertex on the
    # tube's inboard tangent (8) put ring vertices 0.5+ mm inside the opening plan (the entry-template keep-out)
    # bead_path 60 -> 52 (gate fix r3, LOD0 budget: the r3 hoop fillets, boots and blisters): 26 points per half, ~9 deg
    # steps round the R150 plan corners of a tube the driver does not see
    "cockpit": {0: {"arc": 3, "st": 22, "bead_seg": 10, "bead_path": 52}, 1: {"arc": 1, "st": 9, "bead_seg": 4, "bead_path": 24},
                2: {"arc": 0, "st": 5, "bead_seg": 0, "bead_path": 0}},
    "rear_body": {0: {"arc": 3, "st": 44}, 1: {"arc": 1, "st": 16}, 2: {"arc": 0, "st": 8}},
    "inlet_cowl": {0: {"ring": 32, "st": 5}, 1: {"ring": 12, "st": 3}, 2: {"ring": 6, "st": 2}},
    # ring 72 -> 64 (gate fix r2, LOD0 budget): the tapered section has no flat crown to hold; 64 rays still give ~6 deg
    # steps round the R~70 crown
    "engine_cover_airbox": {0: {"ring": 64, "st": 9}, 1: {"ring": 16, "st": 5}, 2: {"ring": 8, "st": 3}},
    # fin st 24 -> 20 (gate fix r3, LOD0 budget): the plate's stations only carry its straight-lined top edge
    "fin": {0: {"st": 20}, 1: {"st": 8}, 2: {"st": 4}},
    "halo": {0: {"path": 64, "sec_seg": 3}, 1: {"path": 20, "sec_seg": 1}, 2: {"path": 10, "sec_seg": 0}},
    "front_wing": {0: {"pts": 16, "span": 13}, 1: {"pts": 6, "span": 5}, 2: {"pts": 2, "span": 2}},
    "rear_wing": {0: {"pts": 16, "span": 13}, 1: {"pts": 6, "span": 5}, 2: {"pts": 2, "span": 2}},
    "wheels": {0: {"seg": 64}, 1: {"seg": 24}, 2: {"seg": 12}},
    "uprights": {0: {"seg": 24}, 1: {"seg": 10}, 2: {"seg": 6}},
    "suspension": {0: {"pts": 12}, 1: {"pts": 6}, 2: {"pts": 4}},
    "mirrors": {0: {"nose_seg": 6}, 1: {"nose_seg": 2}, 2: {"nose_seg": 1}},
    "tail_lights": {0: {"arc": 3, "st": 10}, 1: {"arc": 1, "st": 5}, 2: {"arc": 0, "st": 3}},
    "exhaust": {0: {"seg": 24}, 1: {"seg": 10}, 2: {"seg": 6}},
    "floor": {0: {"vane_pts": 12, "vane_span": 5}, 1: {"vane_pts": 4, "vane_span": 2}, 2: {"vane_pts": 2, "vane_span": 2}},
    "diffuser": {0: {"st": 10}, 1: {"st": 4}, 2: {"st": 2}},
}


def res(part, lod):
    return RES[part][min(lod, max(RES[part]))]


def hex_to_linear(h):
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return tuple(out)


def region_template_extras():
    """What wave 4 puts into extras.padok.regions (engine: one palette uniform per region slot). W2 gate fix r2
    (originality r2, minor): ONLY the shipped palettes (Padok C + the five rivals) - the comparison palette A stays
    generator data and never reaches the public GLB (it sits in a current team's colour family; B, whose block layout
    matched a published 2026 car, is deleted); tests/test_livery.py checks the exported key set."""
    shipped = {k: PALETTES[k] for k in SHIPPED_PALETTES}
    return {"ids": dict(REGION), "decode": REGION_DECODE,
            "palettes": {k: v["slots"] for k, v in shipped.items()},
            "tyre_palettes": {k: v["tyre"] for k, v in shipped.items()},
            "metal": {k: {"steel": v["metal"], "heat": v["metal_heat"], "soot": v["metal_soot"]} for k, v in shipped.items()},
            "default": DEFAULT_PALETTE, "padok": PADOK_PALETTE, "rivals": list(RIVAL_PALETTES),
            "finish_flag": FINISH_FLAG, "finish_slot": FINISH_SLOT, "tyre_finish": TYRE_FINISH,
            "tyre_zone_ids": dict(TYRE_ZONE), "lod2_wheel_remap": dict(LOD2_WHEEL_REMAP), "metal_zone": dict(METAL_ZONE),
            "ghosts": dict(GHOSTS),
            "note": "template v3 (D5-REVISED): crown = the upper canvas above the Острие line, prow = the lower band "
                    "below it + mirrors / fin / main planes, accent_line = the split-crease keylines, lip = the "
                    "airbox bezel / inlet lip faces (the mouths themselves are carbon satin), halo = the LOD0 hoop + "
                    "pillar shell (step 5, E40: the lower band's colour, a gloss lacquer finish, satin flag on the "
                    "faces that look down or into the cockpit from ahead of the eye; LOD1 / LOD2 keep the halo in "
                    "prow); C is the Padok "
                    "livery, the five rivals are full mappings over the same regions"}
