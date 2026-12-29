"""Derive an absolute reference layout (mm) from FIA 2026 Section C Issue 20 envelopes -> regs_2026_envelopes.json.

    python -B scripts/game/car/design/regs_layout.py --out <file> [--eol lf|crlf]

Car coordinates as in C2.1.1: X rearward, Y to the driver's right, Z up;
Z=0 = bottom of sprung part (top of plank). Origin X=0 at the front axle plane (XF=0).
Values tagged DESIGN are our choice inside the regulation range, not regulation.
The numbers are facts read from the regulations (with their clause ids); the regulation text is not in this repository.
The committed regs_2026_envelopes.json next to this file is this script's output with --eol lf (tests/test_design.py
regenerates it and compares); crlf reproduces the wave-0 file, written in Windows text mode.
"""
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # the repo's .gitignore has no __pycache__ rule

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

A = 100    # DESIGN: front axle 100 mm behind XA=0 (reg: 0..150, C2.3.4)
C = 1930   # DESIGN: XA->XC 1930 (reg: 1830..2030, C2.3.5)
WB = 3400  # reg max (C2.3.3)
XA0, XF0 = -A, 0
XC0 = XA0 + C
XPU0 = XC0 + 380  # DESIGN (reg >= 360, C2.3.6)
XR0 = XF0 + WB
XDIF0 = XR0       # DESIGN: final drive on rear axle plane (RV-DIFF positioned at XR=0)


def F(v): return XF0 + v
def R(v): return XR0 + v
def Cc(v): return XC0 + v
def Aa(v): return XA0 + v
def D(v): return XDIF0 + v


def chassis_top_arc(x_abs):
    """RV-BODY-FRONT cylinder D=11000 centred [XC=-1000, Z=-4853] (App. C2 s12.1)."""
    dx = x_abs - Cc(-1000)
    return round(-4853 + math.sqrt(5500 ** 2 - dx ** 2), 1)


legal = {"front_wheel_centre_Z": 305, "rear_wheel_centre_Z": 255, "front_tyre_d": 705, "rear_tyre_d": 710}
gf = legal["front_wheel_centre_Z"] - legal["front_tyre_d"] / 2
gr = legal["rear_wheel_centre_Z"] - legal["rear_tyre_d"] / 2

out = {
    "_note": "mm, FIA car coords (X rearward, Y right, Z up, Z=0 plank top). X origin = front axle. "
             "Source: FIA 2026 F1 Regs Section C Issue 20 (2026-08-05). DESIGN = our choice inside the reg range; _est = estimate.",
    "planes_abs_X": {"XA": XA0, "XF": XF0, "XC": XC0, "XPU": XPU0, "XR": XR0, "XDIF": XDIF0},
    "legality_setup": {**legal, "ground_Z_at_front_axle": gf, "ground_Z_at_rear_axle": gr,
                       "static_rake_deg": round(math.degrees(math.atan((gf - gr) / WB)), 2),
                       "front_camber_deg": -3, "rear_camber_deg": -1, "plank_bottom_Z": -10},
    "wheels": {"front_rim_inboard_plane_Y_max": 603, "rear_rim_inboard_plane_Y_max": 525,
               "front_rim_overall_width_ref": 334, "rear_rim_overall_width_ref": 420.3,
               "front_tyre_mounting_width": 315, "rear_tyre_mounting_width": 401.3,
               "rim_lip_outer_d": 496, "rim_bead_d": 462.5,
               "front_tyre": {"d": 705, "w": 280}, "rear_tyre": {"d": 710, "w": 375},
               "approx_front_track": 2 * (603 + 334 / 2), "approx_rear_track": round(2 * (525 + 420.3 / 2), 1),
               "wheel_nut_max_od": 105, "wheel_nut_max_len": 75},
    "overall": {"bodywork_half_width_max": 950, "nose_tip_X_range": [F(-1300), F(-1200)],
                "rear_most_X_approx": R(760), "length_max_approx": R(760) - F(-1300)},
    "nose_and_chassis": {
        "nose_underside_min_Z": {"X": [F(-1300), F(-1000), Cc(-1830), Cc(-875)], "Z": [125, 125, 225, 195]},
        "chassis_top_max_Z_arc": {str(x): chassis_top_arc(x) for x in
                                  [F(-1300), F(-1000), F(-500), F(0), Aa(0), Cc(-1330), Cc(-1000), Cc(-875)]},
        "cockpit_top_max_Z": {"XC-875..-350": 645, "XC-350..0": 770, "XC0..320": 680},
        "planform_half_width_max": {"X": [F(-1300), Cc(-1830), Cc(-1015), Cc(-400), Cc(75), Cc(75), Cc(320)],
                                    "Y": [150, 200, 265, 400, 400, 170, 170]},
        "nose_planform_min_half_width": {"X": [F(-1200), F(-1175), Cc(-2030), Cc(-1330)], "Y": [0, 100, 134, 190]},
        "survival_cell_front_min": {"X": [Cc(-2030), Cc(-1330), Cc(-875)], "width": [268, 380, 490],
                                    "height_at_Y0_linear": [300, 415]},
        # C12.2.2: RV-COCKPIT-ENTRY (FIA-LEG-0004, at XC) is a KEEP-OUT volume, so the opening must CONTAIN it:
        # length/width/area are minimums (CAD not public: estimates). v1.0 called this "cockpit_opening_max".
        "cockpit_entry_min": {"length": 850, "width": 400, "area_total_mm2": 350000,
                              "head_sides_max_apart": 550,
                              "_semantics": "RV-COCKPIT-ENTRY keep-out template (C12.2.2): length, width and area are "
                                            "MINIMUMS of the cockpit opening (estimates, CAD not public); "
                                            "head_sides_max_apart is a MAXIMUM (survival-cell sides at the head); "
                                            "the volume must be fully visible from above and invisible from the sides"}},
    "halo": {"front_fixing_axis_XZ": [Cc(-975), 660], "rear_mount_faces_Z": 695,
             "top_outer_Z_est": 853, "top_X_est": Cc(-975) + 300, "rear_bracket_end_X_est": Cc(-975) + 983,
             "tube_od_est": [45, 50], "overall_width_est": [650, 720]},
    "roll_hoop": {"structure_point_XZ": [Cc(55), 968], "RV": {"X": [Cc(0), Cc(320)], "Y_half": 170, "Z": [680, 970]},
                  "strap_opening": [60, 30]},
    "helmet": {"rear_X_range": [Cc(-125), Cc(-50)], "top_below_line_XZ": [[Cc(-975), 660], [Cc(55), 893]]},
    "headrest": {"rear_pad_width": [260, 380], "rear_pad_thickness": [75, 90], "side_pad_min_thickness_above_Z545": 95,
                 "side_pads_min_gap_fwd_of_XC-150": 320},
    "mirror_body_RV": {"Z": [640, 720],
                       "plan_XY": [[Cc(-830), 470], [Cc(-730), 470], [Cc(-650), 680], [Cc(-750), 680]],
                       "glass_w_h": [200, 50], "glass_inboard_normal_deg_to_X": [24, 28], "glass_min_R": 400},
    "sidepod_inlet_RV": {"X": [F(900), F(1300)], "Y": [0, 715], "Z": [125, 600], "inlet_min_Z": 275,
                         "inlet_area_max_per_side_mm2": 80000},
    "engine_cover_RV": {
        "plan_half_width": {"X": [F(1300), R(-1500), R(-500), R(-500), R(-50)], "Y": [715, 715, 575, 350, 300]},
        "sidepod_top_plane_Z": {"X": [Cc(0), R(-50)], "Z": [600, 350]},
        "spine_Y_half_max": 400, "spine_top": {"X": [Cc(320), Cc(500), R(-50)], "Z": [970, 970, 600]},
        "fin_Y_half_max": 25, "fin_top_max": {"X": [Cc(500), R(-900), R(-150)], "Z": [970, 950, 825]},
        "fin_min_side_silhouette_RS_EC": {"X": [Cc(320), R(-1000), R(-475), R(-150), R(-75), R(-53)],
                                          "Z": [967, 955, 850, 815, 575, 570]}},
    "floor": {
        "outer_edge_half_width_at_Z50": {"X": [F(1100), R(-335)], "Y": [770, 700]},
        "floor_corner_Y_max": 750,
        "floor_foot_RV": {"X": [F(650), F(1350)], "Y_max": 890, "Z": [50, 100]},
        "floor_board_RV": {"X": [F(650), F(1350)], "Y": [710, 890], "Z": [70, 450]},
        "bib_RV": {"X": [F(425), F(1200)], "Y_half": 300, "Z": [0, 50]},
        "leading_edge_device_RV": {"X": [F(1075), F(1225)], "Y": [310, 600], "Z": [50, 150]},
        "reference_floor_Z0_half_width": {"X": [F(450), F(1080), F(1400), R(-1100), R(-800), R(-545)],
                                          "Y": [50, 200, 310, 310, 260, 200]},
        "step_height": 50,
        "diffuser": {"start_X": R(-525), "exit_X": R(300), "Y_half": 345, "roof_Z": [50, 165]},
        "fences_RV": {"X": [R(-315), R(135)], "Y": [170, 310], "Z": [25, 225]},
        "plank": {"X": [F(430), R(-350)], "half_width_max": 125, "thickness": 10, "hole_d": 34},
        # W1 (G3): the floor appendix's reference volumes and surfaces as numbers (C3.5, C3.6; Section C appendix
        # "Floor Body / Sidewall / Foot / Board / Bib / LED / Corner / Plank Reference Volume" and the reference-surface
        # table). Half plans are given for Y >= 0; p26/floor_geom.py rebuilds the volumes, p26/validate_floor.py checks.
        "floor_body_RV": {
            # part 1, the stepped centre: Z-0 plan extruded to Z 275, trimmed outboard by Z >= 0.08 (Y - 250) (R200 at
            # Y 250, below 0.2 mm, ignored), under a sheet on Y = 0 (none ahead of XF 1450), behind a raked front plane
            "part1": {"plan_XY": [[F(350), 0], [F(350), 25], [F(1250), 340], [F(1400), 390], [R(-1050), 390],
                                  [R(-775), 350], [R(-625), 300], [R(-475), 240], [R(300), 75], [R(300), 0]],
                      "trim_plane": {"Y0": 250, "k": 0.08}, "Z_max": 275,
                      "top_sheet_XZ": [[F(1450), 75], [R(-600), 75], [R(-350), 175], [R(300), 250]],
                      "front_plane": {"X0": F(425), "X_at_Ztop": F(350), "Ztop": 275}},
            # part 2, the Z-50 floor: plan extruded Z 50 -> 250 under a Y-0 sheet and an X-plane edge sheet, less the
            # rear-corner block (outboard of a vertical plane), the diffuser tunnel and the block beside the diffuser
            "part2": {"plan_XY": [[F(1100), 0], [F(1100), 770], [R(-335), 700], [R(-335), 400], [R(-150), 365],
                                  [R(300), 365], [R(300), 0]],
                      "Z": [50, 250],
                      "top_sheet_XZ": [[F(1100), 175], [F(1775), 75], [R(-600), 75], [R(-350), 175], [R(300), 250],
                                       [R(350), 250]],
                      "edge_sheet_YZ": {"X": [F(930), F(1775)], "YZ": [[350, 175], [650, 125], [770, 75]]},
                      "corner_block": {"X": [R(-600), R(-335)], "Y_max": 760, "Z": [75, 250],
                                       "trim_line_XY": [[R(-600), 550], [R(-335), 400]]},
                      "tunnel": {"X": [R(-525), R(300)], "Y_half": 345, "Z": [50, 165]},
                      "rear_block": {"X": [R(-325), R(300)], "Y": [345, 400], "Z": [50, 100]}}},
        "floor_foot_RV_plan": {"plan_XY": [[F(650), 650], [F(650), 890], [F(825), 890], [F(1350), 760], [F(1350), 625]],
                               "Z": [50, 100]},
        "floor_sidewall_RV_plan": {"plan_XY": [[R(-335), 400], [R(-150), 365], [R(350), 365], [R(350), 345], [R(-335), 345]],
                                   "Z": [35, 250], "top_sheet_XZ": [[F(1100), 175], [F(1775), 75], [R(-600), 75],
                                                                    [R(-350), 175], [R(300), 250], [R(350), 250]]},
        "floor_corner_RV_plan": {"plan_XY": [[R(-825), 750], [R(-825), 625], [R(-495), 580], [R(-495), 510], [R(-335), 420],
                                             [R(-335), 750]],
                                 "Z": [50, 85], "edge_line_XY": [[F(1100), 770], [R(-335), 700]]},
        "floor_board_RV_plan": {"plan_XY": [[F(650), 890], [F(825), 890], [F(1350), 750], [F(1350), 710], [F(750), 800],
                                            [F(650), 800]],
                                "Z": [70, 450], "top_plane": {"X0": F(1350), "Z0": 200, "dZ_dX": -200.0 / 350.0}},
        "bib_RV_plan": {"plan_XY": [[F(425), 0], [F(425), 100], [F(1075), 300], [F(1200), 300], [F(1200), 0]], "Z": [0, 50]},
        "led_RV_plan": {"plan_XY": [[F(1075), 310], [F(1075), 600], [F(1225), 600], [F(1225), 310]], "Z": [50, 150],
                        "edge_sheet_YZ": [[350, 175], [650, 125], [770, 75]]},
        "RS_floor_body_XY": [[F(450), 0], [F(450), 50], [F(1150), 250], [F(1150), 730], [R(-360), 680], [R(-360), 350],
                             [R(290), 350], [R(290), 0]],
        "RS_floor_foot_XY": [[F(675), 700], [F(675), 800], [F(750), 850], [F(1225), 725], [F(1225), 650]],
        "RS_floor_board_XZ": {"Y": 600, "XZ": [[F(675), 325], [F(1050), 325], [F(1300), 160], [F(1300), 90], [F(675), 90]]},
        "RS_floor_sidewall_XZ": {"Y": 325, "XZ": [[R(-75), 40], [R(-75), 115], [R(150), 145], [R(300), 210], [R(300), 95],
                                                  [R(50), 40]]},
        "board_rules": {"side_visible_from_X": F(825), "min_deg": 15, "max_sections": 3, "exempt_points_max": 3,
                        "exempt_r": 35, "exempt_forward_of_X": F(1100), "exempt_min_spacing": 50},
        "led_rules": {"min_thickness": 4, "thickness_above_Z": 60, "hidden_from_rear_ahead_of_X": F(1500)},
        "fence_rules": {"box": [450, 40, 200], "max_Y_sections": 2, "trailing_len": 100, "trailing_max_deg": 5},
        "plank_RV": {"plan_XY": [[F(430), 0], [F(430), 75], [F(690), 125], [R(-1300), 125], [R(-350), 50], [R(-350), 0]],
                     "fillets": {"1": 25, "2": 2000, "3": 2000}, "Z": [-10, 0], "chamfer_lower": [6, 12],
                     "chamfer_rear": [6, 100], "tol": 0.5},
        "plank_holes": {"d": 34, "Y": 0, "X_ranges": [[F(500), F(500)], [Cc(-800), Cc(-600)], [XPU0 + 470, XPU0 + 630]],
                        "rearmost_X_max": R(-500)},
        # Section C manufacturing tolerances: floor bodywork ahead of XR - 335 and the plank, seen from below, +-2 in Z
        "floor_Z_tolerance_from_below": {"ahead_of_X": R(-335), "Z": 2},
        "floor_winglet": {"rotation_axis_XZ": [R(295), 200], "rotation_deg": 5, "translation_Z": 10,
                          "reference": "RS / RV-FLOOR-WINGLET are FIA CAD (not public)"}},
    "front_wing": {
        "profiles_half_span": 675, "LE_X": {"Y<=100": F(-1250), "Y700": F(-1025)},
        "TE_X": {"Y0": F(-750), "Y>=440": F(-475)},
        "section_at_XF-1250_YZ": [[0, 60], [100, 60], [675, 115], [675, 275], [400, 300], [0, 200]],
        "min_planform_RS": [[F(-1225), 0], [F(-1000), 675], [F(-700), 675], [F(-850), 0]],
        "elements_max": 3, "slot_gap": [5, 15], "gurney_max": 10,
        "endplate_body_RV": {"X": [F(-1250), F(-300)], "Y": [575, 680], "Z": [75, 375],
                             "tyre_clearance_cyl": {"centre_XZ": [F(0), 360], "d": 925}},
        "outer_footplate_RV": {"X": [F(-1250), F(-300)], "Y": [750, 900], "Z": [75, 170]},
        "inner_footplate_RV": {"X": [F(-1250), F(-300)], "Y": [560, 750], "Z": [75, 120]},
        "endplate_top_RS_must_cover_XY": [[F(-875), 895], [F(-425), 895], [F(-425), 670], [F(-1000), 670]],
        "diveplane_RV": {"X": [F(-950), F(-550)], "Y": [575, 900], "Z": [175, 340]},
        "pylon_RV": {"X": [F(-1200), F(-950)], "Y": [50, 150], "Z": [60, 275]},
        "active": {"hinge_within_mm_of_flap_LE": 25, "pointA_C_Y_max": 150, "pointB_D_Y": [475, 675],
                   "transition_ms_max": 400}},
    "rear_wing": {
        "profiles_RV": {"X": [R(165), R(630)], "Y_half": 575, "Z": [725, 880], "Z_min_at_Y575": 785, "Z_min_at_Y150": 725},
        "notch_RV": {"X": [R(580), R(630)], "Y_half": 50, "Z": [830, 880]},
        "elements_max": 3, "slot_gap": [8, 12], "gurney_max": 10,
        "flap_moves_inboard_of_Y": 530, "fixed_tip_outboard_of_Y": 535,
        "flap_axis": "Y-aligned; at Y=50 between flap mid-chord and TE",
        "endplate_section_YZ_at_XR150": [[345, 250], [345, 425], [535, 700], [535, 880], [575, 880], [575, 675], [375, 375], [375, 250]],
        "endplate_min_side_RS_XZ": [[R(250), 870], [R(740), 870], [R(625), 310], [R(375), 310], [R(165), 700], [R(165), 800]],
        "pylon_RV": {"Y": [50, 110], "XZ": [[R(0), 300], [R(0), 450], [R(200), 825], [R(450), 825], [D(400), 300]],
                     "max_thickness_Y": 25},
        "brace_RV": {"X": [R(375), R(625)], "Y_half": 375, "Z": [310, 350], "box": [100, 375, 40]},
        "endplate_lights_Z": [700, 870]},
    "tail_and_exhaust": {
        "tail_RV_XZ": [[D(-110), 0], [D(-110), 500], [D(260), 500], [D(450), 380], [D(760), 380], [D(760), 175], [D(450), 175], [D(10), 0]],
        "tail_Y_half": {"X": [D(-110), D(10), D(760)], "Y": [145, 145, 60]},
        "rain_light_centre": {"X_min": D(750), "Y": 0, "Z": [295, 305]},
        "tailpipe": {"exit_X": [R(390), R(400)], "exit_min_Z": 350, "RV": {"X": [R(-55), R(400)], "Y_half": 75, "Z": [350, 550]},
                     "inner_d": [90, 130], "tilt_deg_tail_up": [0, 2.5]}},
    "cameras": {"pos1": "above survival cell, ahead of cockpit, behind halo front mount, on Y=0, facing driver",
                "pos2_RV": {"X": [F(-450), F(-150)], "Y": [85, 330], "Z": [325, 550]},
                "pos3_front_X": [Cc(0), Cc(300)], "pos3_Z": [840, 900], "pos3_inner_face_Y": [120, 170],
                "pos4_front_X_max": Cc(80), "pos5_lens_X_max": Cc(-1250), "pos6": "in RIS facing rearwards"},
    "safety_decal_cluster": {"side": "left", "circle_d": 80, "X_max_ahead_of_XC": 1200, "Y_from_centre": [40, 150]},
    "suspension_fairing": {"max_chord": 100, "max_aspect": 3.5, "front_incidence_deg": [-10, 0],
                           "rear_incidence_deg": [-10, 10], "driveshaft_max_chord": 150},
    "markings": {"race_number_min_h": 160, "race_number_min_stroke": 25, "make_name_on_nose_front_min": 25},
}

# W0-D: the audited clause registry (regs_clauses.py); the validator reports coverage per clause
from regs_clauses import registry  # noqa: E402

out["clauses"] = registry()

EOL = {"lf": "\n", "crlf": "\r\n"}


def render(eol="lf"):
    """The exact bytes of regs_2026_envelopes.json (json.dump(indent=1), ASCII, no trailing newline)."""
    return json.dumps(out, indent=1).replace("\n", EOL[eol]).encode("utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="regs_layout.py")
    ap.add_argument("--out", required=True, help="envelopes JSON to write")
    ap.add_argument("--eol", default="lf", choices=sorted(EOL))
    a = ap.parse_args(argv)
    data = render(a.eol)
    target = Path(a.out)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    print(f"wrote {target} {len(data)} bytes eol={a.eol} sha256={hashlib.sha256(data).hexdigest()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
