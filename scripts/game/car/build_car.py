# SPDX-License-Identifier: GPL-3.0-or-later
"""Padok P26 generator entry point: precheck gate -> part builders (LOD0/1/2 + shadow proxy, FIA mm, numpy) -> panels /
flags -> fixed gameScale, centre from the LOD0 bounding box -> mesh checks -> Blender scene -> GLB export -> GLB read-back
(per-node bbox in the game frame, COLOR_0 decode) -> p26.validate.run -> Workbench renders -> report.json.

Every output path is an argument (or derived from one: --blend / --bbox-json from --out, the validator report from
--report); there is no shared default folder, so parallel builds never write into each other. Build outputs never go
into the repository. BL = "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe", REPO = the repository root.

Full build (the gate; B is your own build folder):

  python -B REPO/scripts/game/car/design/make_design.py --out B/design.json
  BL -b --factory-startup --python REPO/scripts/game/car/build_car.py -- --spec B/design.json
      --regs REPO/scripts/game/car/design/regs_2026_envelopes.json --out B/raw.glb --report B/report.json
      --renders B/renders

Options:
  --lod all|0               all (default) builds LOD0/1/2 + the shadow proxy; 0 builds LOD0 only
  --no-render               skip the Workbench sheets (they are also skipped when --renders is not given)
  --parts LIST              build only these parts (comma list of p26/parts NAMEs, shadow_proxy, and/or groups g1..g5 /
                            g1_driver_zone ...) plus their build dependencies (p26/selection.py PART_DEPS); a group
                            also brings its context parts (other groups' parts its rules measure against). A --parts
                            build is PARTIAL: the whole-car GLB checks (length 4.600 m, ground, bbox centre) are reported
                            as skipped, and the frame's x_mid comes from --frame-report (else the design frame, 0.03 mm
                            off a full build) because a partial car has no meaningful bounding box.
  --frame-report FILE       a FULL build's report.json: a --parts build takes report.frame.x_mid_mm_exact from it, so
                            its GLB sits exactly where the full car's does (ignored on a full build)
  --validate-subset LIST    validator rule-id prefixes and/or group names ('REG.FW,REG.ASSEMBLY', 'g4'), or all / none.
                            Default: all on a full build, none on a --parts build. Only the rule functions that can emit
                            a matching id run; VALIDATOR.* coverage rules run only on request (a subset cannot cover
                            every clause).
  --validate-report FILE    default: <report dir>/validate_report.json
  --blend FILE              default: <out dir>/blockout.blend       --bbox-json FILE  default: <out dir>/nodes_bbox.json
  --ao auto|on|off          AO (p26/bake.py): the edge-split pass on LOD0 before the mesh checks (budgeted, W7) and the
                            Cycles bake into COLOR_0.R after the scene build (~15 s wall on 8 threads). auto (default) =
                            on for a full --lod all build, off for --parts / --lod 0 (R stays 1.0; report.ao says why)
  --ao-split-budget N       triangles the split pass may add (default: design ao_edge_split_reserve capped by the LOD0
                            limit; 0 = measure only)

Per-group workflow (wave 1). A group owns one design module, its parts and its rule prefixes; it also builds the
context parts its rules measure against (p26/selection.py GROUPS; + = context, (dep) = build dependency):
  g1 g1_driver_zone   design/g1_driver_zone.py   nose_chassis cockpit halo mirrors  + rear_body
  g2 g2_rear_body     design/g2_rear_body.py     rear_body inlet_cowl engine_cover_airbox fin tail_lights exhaust (cockpit)
                                                 + floor diffuser
  g3 g3_floor         design/g3_floor.py         floor diffuser  + rear_body (cockpit)
  g4 g4_wings         design/g4_wings.py         front_wing rear_wing  + nose_chassis
  g5 g5_running_gear  design/g5_running_gear.py  wheels uprights suspension  + every body part within 700 mm of a hub
                                                 (nose_chassis front_wing floor rear_body diffuser rear_wing tail_lights
                                                 exhaust, cockpit): the steering / heave sweep measures against them
  design/common.py (frame, datums, cameras, numbers, livery, LODs, budgets, acceptance) is shared: a change there is a
  cross-group change and must be called out.
  1. Edit only your design module and your part modules. W = your own folder (e.g. <scratchpad>/build/w1-g2), F = the
     last full build's folder (its report.json fixes the frame).
  2. python -B REPO/scripts/game/car/design/make_design.py --out W/design.json
  3. Iterate (your parts + context, your rules):
     BL -b --factory-startup --python REPO/scripts/game/car/build_car.py -- --spec W/design.json
         --regs REPO/scripts/game/car/design/regs_2026_envelopes.json --out W/raw.glb --report W/report.json
         --parts g2 --lod 0 --validate-subset g2 --frame-report F/report.json [--renders W/renders]
     --lod 0 is the fast loop. Since wave 1 (G4) the wing element positions come from ONE slot solve per station that
     every LOD samples, so fw_hinge_right_fia, fw_stack and rw_stack read the same at --lod 0 as in a full build; only
     fw_flap_split's ring counts and plane extents follow the last LOD built (LOD2 in a full build). The halo anchors
     come from LOD0 only (G1). A cross-group rule whose part is neither yours nor context SKIPs: add the part by name
     (--parts g4,halo).
  4. Hand-over: a full build into W (no --parts: every rule runs; exit 0, or 2 = validator FAILs), then the POV harness
     on it: node REPO/scripts/game/car/pov/run.mjs --report W/report.json --model raw.glb --profile padok --out W/pov
     (the game modules come from the POV snapshot, see pov/server.mjs).

Exit codes: 0 ok, 1 precheck FAIL, 2 validator reported failures, 3 validator crashed, 4 build / mesh / export errors.
"""
import sys

sys.dont_write_bytecode = True  # the repo's .gitignore has no __pycache__ rule

import argparse  # noqa: E402
import datetime  # noqa: E402
import hashlib  # noqa: E402
import importlib  # noqa: E402
import importlib.util  # noqa: E402
import itertools  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
import traceback  # noqa: E402
from pathlib import Path  # noqa: E402

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import p26  # noqa: E402
from p26 import bake, export, precheck, registry as reg, selection, spec as spec_mod  # noqa: E402
from p26.frame import DESIGN_X_MID_MM, Frame  # noqa: E402
from p26.mesh import MeshData, grid_slab, lathe  # noqa: E402
from p26.parts import BUILDERS, marks, shadow_proxy  # noqa: E402
from p26.parts.wheels import hubs as wheel_hubs  # noqa: E402
from p26.sweep import rmf  # noqa: E402

LOD0_NODES = list(reg.NODES_LOD0)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="build_car.py")
    ap.add_argument("--spec", required=True)
    ap.add_argument("--regs", required=True)
    ap.add_argument("--out", required=True, help="raw GLB path")
    ap.add_argument("--report", required=True)
    ap.add_argument("--renders", default=None, help="directory for the Workbench sheets")
    ap.add_argument("--lod", default="all", choices=["all", "0"])
    ap.add_argument("--no-render", action="store_true")
    ap.add_argument("--blend", default=None, help="default: <out dir>/blockout.blend")
    ap.add_argument("--bbox-json", default=None, help="default: <out dir>/nodes_bbox.json")
    ap.add_argument("--parts", default="all", help="parts and/or groups to build (+ dependencies); default all")
    ap.add_argument("--frame-report", default=None, help="a full build's report.json: x_mid for a --parts build")
    ap.add_argument("--validate-subset", default=None,
                    help="rule-id prefixes and/or groups, or all / none (default: all, or none with --parts)")
    ap.add_argument("--validate-report", default=None, help="default: <report dir>/validate_report.json")
    ap.add_argument("--ao", default="auto", choices=["auto", "on", "off"],
                    help="AO edge splits + Cycles AO bake (p26/bake.py); auto = on for a full --lod all build")
    ap.add_argument("--ao-split-budget", type=int, default=None,
                    help="AO edge-split triangle budget (default: design reserve capped by the LOD0 limit)")
    a = ap.parse_args(argv)
    out = Path(a.out)
    a.blend = a.blend or str(out.with_name("blockout.blend"))
    a.bbox_json = a.bbox_json or str(out.with_name("nodes_bbox.json"))
    a.validate_report = a.validate_report or str(Path(a.report).with_name("validate_report.json"))
    return a


def select_parts(args):
    """(builders, selection report) for --parts; a full build selects every builder and the shadow proxy."""
    names = [b.NAME for b in BUILDERS]
    parts, added = selection.resolve_parts(args.parts, names)
    partial = set(parts) != set(names) | set(selection.PSEUDO_PARTS)
    info = {"requested": args.parts, "parts": parts, "context_added": added["context"],
            "dependencies_added": added["dependencies"], "partial": partial}
    return [b for b in BUILDERS if b.NAME in parts], info


def partial_x_mid(args):
    """x_mid (mm) and its source for a --parts build: a full build's report.frame, else the design frame."""
    if args.frame_report:
        fr = json.loads(Path(args.frame_report).read_text(encoding="utf-8")).get("frame") or {}
        if "x_mid_mm" not in fr:
            raise SystemExit(f"--frame-report {args.frame_report} has no frame.x_mid_mm (is it a build report.json?)")
        if fr.get("x_mid_source", "bbox") != "bbox":
            raise SystemExit(f"--frame-report {args.frame_report} is itself a partial build (x_mid from "
                             f"{fr['x_mid_source']}): pass a full build's report.json")
        exact = "x_mid_mm_exact" in fr  # reports before W1-prep only carry the 3-decimal value
        source = f"frame-report {args.frame_report}" + ("" if exact else " (3-decimal x_mid_mm)")
        return float(fr["x_mid_mm_exact" if exact else "x_mid_mm"]), source
    return DESIGN_X_MID_MM, "design frame (no --frame-report; about 0.03 mm off a full build's bbox fit)"


def git_info():
    try:
        root = HERE.parents[2]
        sha = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                             timeout=10).stdout.strip()
        status = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--", "scripts/game/car"],
                                capture_output=True, text=True, timeout=10).stdout.strip()
        return {"head": sha, "generator_dirty": bool(status)}
    except Exception as e:  # git missing is not a build failure
        return {"error": str(e)}


def jsonable(o):
    if isinstance(o, dict):
        return {str(k): jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [jsonable(v) for v in o]
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, np.ndarray):
        return jsonable(o.tolist())
    if isinstance(o, float) and not math.isfinite(o):
        return None
    return o


# ==================================================================== build stages
def mesh_stats(md, s_per_mm=None):
    shells = md.shells()
    open_shells, neg = [], []
    min_vol = math.inf
    for sh in shells:
        er = md.edge_report(sh)
        vol = md.signed_volume(sh)
        min_vol = min(min_vol, vol)
        if not er["closed"]:
            open_shells.append({"src": md.src[sh[0]], "faces": len(sh), **er})
        if vol <= 0:
            neg.append({"src": md.src[sh[0]], "volume_mm3": vol})
    area = md.min_face_area()
    out = {"tris": md.tri_count(), "verts": len(md.v), "shells": len(shells), "open_shells": open_shells,
           "nonpositive_volume_shells": neg, "min_shell_volume_mm3": round(min_vol, 1),
           "min_face_area_mm2": round(area, 4), "bbox_fia_mm": [[round(v, 2) for v in c] for c in md.bbox()]}
    if s_per_mm:
        out["min_face_area_m2_game"] = area * s_per_mm * s_per_mm
    return out


def symmetry_error(md, tol=0.5, other=None):
    """Max distance (mm) from each mirrored vertex to the nearest vertex of `md` (or of `other`: a mirror pair such as
    wheel_fl vs wheel_fr), voxel hash with 27 cells; 10 x cell means "nothing within the window"."""
    V = md.v if other is None else other.v
    if len(V) == 0:
        return 0.0
    cell = max(tol, 0.5)
    keys = np.floor(V / cell).astype(np.int64)
    table = {}
    for i, k in enumerate(map(tuple, keys)):
        table.setdefault(k, []).append(i)
    M = md.v * np.array([1.0, -1.0, 1.0])
    mk = np.floor(M / cell).astype(np.int64)
    worst = 0.0
    offs = [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1)]
    for i in range(len(M)):
        k = mk[i]
        best = math.inf
        for o in offs:
            for j in table.get((k[0] + o[0], k[1] + o[1], k[2] + o[2]), ()):
                d = float(np.linalg.norm(V[j] - M[i]))
                if d < best:
                    best = d
        if best == math.inf:
            best = 10 * cell  # nothing within the search window: report "> window"
        worst = max(worst, best)
        if worst >= 10 * cell:
            break
    return worst


def build_lod(ctx, lod, builders=BUILDERS):
    nodes = {}
    preview = {}
    for b in builders:
        t = time.perf_counter()
        rec = {"part": b.NAME, "lod": lod, "status": "ok", "contributions": []}
        try:
            out = b.build(ctx, lod)
        except Exception:
            rec["status"] = "error"
            rec["error"] = traceback.format_exc()
            print(rec["error"])
            ctx.part_stats.append(rec)
            continue
        for node, md in out:
            if lod == 0 and node == "links":
                preview.setdefault("links", []).append(md)
                target = "review:links"
            else:
                target = node if lod == 0 else reg.LOD_NODE_MAP[lod].get(node, node)
                if target is None:
                    rec["contributions"].append({"node": node, "dropped_at_lod": lod, "tris": md.tri_count()})
                    continue
                if lod > 0 and node == "lights":
                    # wave 3 (registry.LOD1_LIGHTS, decided W1-G5): in body__lod1 B is the PART id, so a light id there
                    # would drive a flap / upright. A light face carries part 8 (B = 1.0, used by no part) and its
                    # LIGHT id in A (instead of a region), flag 0; the engine renders part-8 faces emissive by
                    # round(a * 8). Proven by car-contract-selftest's three.js round trip
                    md = md.copy()
                    md.region[:] = md.part
                    md.part[:] = reg.LOD1_LIGHTS["part_id"]
                    md.flag[:] = reg.FLAG["default"]
                if target == "body__lod2" and node in reg.HUB_LOCAL_NODES:
                    md = md.copy()  # baked static wheels: tyre-zone ids -> body regions (A is a REGION in the body)
                    zone = md.region.copy()
                    md.region[:] = reg.REGION["carbon"]
                    # gate fix r3 (phone r3, major): the cover / ring / nut went to 'prow', so a LOD2 wheel took each
                    # livery's lower-band colour (Лазур: solid cyan discs, C: navy) at the phone LOD2 switch (60 m).
                    # W2 livery (lead decision W8): every zone goes to the slot that carries its colour in every
                    # shipped palette (registry.LOD2_WHEEL_REMAP: rubber / cover / nut -> tcam, rim / compound ->
                    # carbon; PALETTE.LOD2_WHEELS, MESH.LOD2_WHEEL_REGIONS), flag 0 (no metal sparkle at 60 m +)
                    for zname, slot in reg.LOD2_WHEEL_REMAP.items():
                        md.region[zone == reg.TYRE_ZONE[zname]] = reg.REGION[slot]
                    md.flag[:] = reg.FLAG["default"]
                nodes.setdefault(target, []).append(md)
            st = mesh_stats(md)
            rec["contributions"].append({"node": target, "tris": st["tris"], "shells": st["shells"],
                                         "open_shells": len(st["open_shells"]),
                                         "nonpositive_volume_shells": len(st["nonpositive_volume_shells"]),
                                         "min_face_area_mm2": st["min_face_area_mm2"], "bbox_fia_mm": st["bbox_fia_mm"]})
            if st["open_shells"] or st["nonpositive_volume_shells"]:
                rec["status"] = "mesh_error"
        rec["ms"] = round(1000 * (time.perf_counter() - t), 1)
        ctx.part_stats.append(rec)
    merged = {name: MeshData.merge(parts) for name, parts in nodes.items()}
    if lod == 0 and "body" in merged:
        # W2 gate fix r1 (realism r1): one shading across the nose -> tub junction (X = the opening front)
        seam_x = float(ctx.spec.d["cockpit"]["opening_inner_edge"]["front_X"])
        ctx.seam_normals = merged["body"].blend_seam_normals("nose_chassis", "cockpit:tub", seam_x)
    for name, parts in preview.items():
        ctx.preview[name] = MeshData.merge(parts)
    return merged


def helmet_preview(ctx):
    """Review-only helmet stand-in: ellipsoid at the helmet anchor with the extras radii (spec 2), painted like the
    engine's buildHelmet (spec 4.8, design livery.helmet)."""
    s = ctx.frame.s
    hm = ctx.spec.d["cockpit"]["helmet"]
    lv = ctx.spec.d["livery"].get("helmet") or {}
    eye = np.array(hm["eye"], dtype=np.float64)
    radii_game = hm["radii_game"]
    rx_g, ry_g, rz_g = radii_game  # game x (lateral), y (up), z (longitudinal)
    centre = eye + ctx.frame.offset_from_game(np.array(hm["anchor_from_eye_game"], dtype=np.float64))
    a_ax, r_lat, r_up = rz_g / s, rx_g / s, ry_g / s
    # gate fix r2 (realism r2: a featureless navy ellipsoid in every showcar render): the spec 4.8 helmet palette - navy
    # shell, a white visor band across the front, a dark chin opening under it. The lathe runs about the VERTICAL axis
    # with rings at the band edges (elevation, deg) and 24 segments phased 7.5 deg, so the band / chin edges lie on ring
    # and segment lines (no staircase). Review only (never exported): the band carries the NUMBER flag, which the review
    # renders paint with the palette's white visor colour; the chin the dark T-camera slot.
    # W2 gate fix r1 (brand-ads r1 + originality r1): the red crown DOT (elevation >= 76 deg) read from above as a
    # concentric roundel on the navy dome; the crown colour is now a separate thin crest strip (livery.helmet.crest):
    # constant width, square ends, along the fore-aft meridian, 0.6 mm proud of the shell
    # W2 gate fix r3 (brand-ads r3, major 'head-on story' + realism r3, minor 'review helmet'): the white visor BAND
    # was the heaviest white element in every head-on / front-3/4 ad (ink x contrast 14157 against the nose lockup's
    # 5220) and the shell a faceted 24-gon. The shell is now 36 segments (10 deg, phased 5 deg so the visor / chin edges
    # stay on segment lines), the visor a dark tinted glossy aperture (registry.HELMET_VISOR_TINT) recessed 4 mm, and
    # the palette's white visor colour only a thin rim round it (rings at -4 / 13 deg); the old band rows -14..-4 and
    # 13..18 are shell
    elevs = [-90.0, -70.0, -55.0, -42.0, -28.0, -14.0, -4.0, 0.0, 9.0, 13.0, 18.0, 35.0, 55.0, 76.0, 90.0]
    prof = [(r_up * math.sin(math.radians(e)), max(0.0, math.cos(math.radians(e)))) for e in elevs]

    def frame_fn(a, r, ang):
        return np.stack([centre[0] + r * a_ax * np.cos(ang), centre[1] + r * r_lat * np.sin(ang), centre[2] + a], axis=1)

    m = lathe(prof, 36, frame_fn, region=reg.REGION["prow"], phase=math.radians(5.0), src="review:helmet")
    # W2 gate fix r2 (realism r2, minor 'review helmet: a bare sphere with a flat stripe'): the visor band's inner rings
    # (elevation 0 / 9 deg, azimuth < 60 deg from straight ahead) sit 4 mm inside the shell - a visor aperture with
    # sloped edges - and the chin's middle ring (-28 deg, azimuth < 30) stands 5 mm proud - a chin bar. Review only
    dv = (m.v - centre[None, :]) / np.array([a_ax, r_lat, r_up])[None, :]
    rn = np.linalg.norm(dv, axis=1)
    el_v = np.degrees(np.arcsin(np.clip(dv[:, 2] / np.maximum(rn, 1e-9), -1.0, 1.0)))
    az_v = np.degrees(np.arctan2(np.abs(dv[:, 1]), -dv[:, 0]))
    r_mean = (a_ax + r_lat + r_up) / 3.0
    for (e0, e1), az_max, delta in (((-1.0, 10.0), 60.0, -4.0), ((-29.0, -27.0), 30.0, 5.0)):
        sel_v = (el_v > e0) & (el_v < e1) & (az_v < az_max)
        m.v[sel_v] = centre[None, :] + (m.v[sel_v] - centre[None, :]) * (1.0 + delta / r_mean)
    _, cen, _ = m.unit_normals()
    dvec = (cen - centre[None, :]) / np.array([a_ax, r_lat, r_up])[None, :]
    elev = np.degrees(np.arctan2(dvec[:, 2], np.hypot(dvec[:, 0], dvec[:, 1])))
    azim = np.degrees(np.arctan2(np.abs(dvec[:, 1]), -dvec[:, 0]))  # 0 = straight ahead (FIA -X)
    # visor: the rim (white, the palette's visor colour) = flag 3 on the shell region; the aperture (dark tint) =
    # flag 3 on the tcam region (render.review_corner_colours paints the two apart); the chin bar the dark T-cam slot
    hl = HELMET_LAYOUT  # one layout for the review stand-in and extras.padok.helmet (wave 4 buildHelmet)
    rim, vis, chin = hl["visor_rim"], hl["visor"], hl["chin"]
    m.set((azim <= rim["azimuth_max_deg"]) & (elev >= rim["elev_deg"][0]) & (elev <= rim["elev_deg"][1]),
          flag=reg.FLAG["number"])
    m.set((azim <= vis["azimuth_max_deg"]) & (elev >= vis["elev_deg"][0]) & (elev <= vis["elev_deg"][1]),
          region=reg.REGION["tcam"])
    m.set((azim <= chin["azimuth_max_deg"]) & (elev >= chin["elev_deg"][0]) & (elev < chin["elev_deg"][1]),
          region=reg.REGION["tcam"])
    crest = lv.get("crest")
    if not crest:
        return m
    half_w = 0.5 * float(crest["width_mm"])
    ts = np.radians(np.linspace(float(crest["from_deg"]), float(crest["to_deg"]), 49))
    vs = np.array([-half_w, -0.5 * half_w, 0.0, 0.5 * half_w, half_w])

    def sheet(lift):
        uy = vs / r_lat
        k = np.sqrt(np.maximum(1.0 - uy ** 2, 0.0))
        g = np.empty((len(ts), len(vs), 3))
        for i, t in enumerate(ts):
            ux, uz = -math.cos(t), math.sin(t)
            g[i] = np.stack([centre[0] + lift * a_ax * ux * k, centre[1] + vs, centre[2] + lift * r_up * uz * k], axis=1)
        return g

    # outer skin 0.6 mm proud of the shell (in the normalised frame), inner skin 0.6 mm under it: a closed thin shell
    lift_o = 1.0 + 0.6 / min(a_ax, r_up)
    lift_i = 1.0 - 0.6 / min(a_ax, r_up)
    strip = grid_slab(sheet(lift_o), sheet(lift_i), region=reg.REGION[crest.get("slot", "crown")], src="review:helmet_crest")
    return MeshData.merge([m, strip])


def mirrored_flap(left):
    """The right FW flap's explicit hinge from the left one's, by the contract's mirror rule (aero.fwFlapR.mirrorRule:
    a rotation mirrored in x): pivot (-x, y, z), axis (ax, -ay, -az), the same straight angle. Car wave 5 writes it out
    so the engine's aero patch reads three flaps alike; negating the already rounded values keeps it exact (+ 0.0 turns
    a -0.0 into 0.0 for the JSON)."""
    px, py, pz = left["pivot"]
    ax, ay, az = left["axis"]
    return {"pivot": [-px + 0.0, py, pz], "axis": [ax, -ay + 0.0, -az + 0.0], "straight": left["straight"]}


def game_extras_draft(ctx):
    """What wave 3/4 will inject as extras.padok, derived from the built geometry (game frame, metres). DRAFT."""
    f = ctx.frame
    s = f.s
    d = ctx.spec.d
    hubs = wheel_hubs(d)
    wheels = {}
    for w in reg.WHEELS:
        wd = d["wheels"]["front" if w[0] == "f" else "rear"]
        wheels[w] = {"hub": [round(v, 4) for v in f.point_game(*hubs[w])], "radius": round(wd["tyre_d"] / 2 * s, 4),
                     "width": round(wd["section_w_max"] * s, 4), "tread": round(wd["tread_w"] * s, 4),
                     "rimRadius": round(wd["rim_lip_outer_d"] / 2 * s, 4), "beadRadius": round(wd["rim_bead_d"] / 2 * s, 4),
                     "coverRingFrac": wd["cover_ring_r_frac"], "holeRadius": round(wd["cover_hole_d"] / 2 * s, 4),
                     "nutRadius": round(wd["nut_d"] / 2 * s, 4)}
    out = {"contract": 1, "name": d["_meta"]["name"], "gameScale": round(s * 1000.0, 6),
           "real": {"wheelbaseMm": d["envelope"]["wheelbase"], "trackMm": [d["envelope"]["track_front"],
                                                                           d["envelope"]["track_rear"]]},
           "wheels": wheels, "steerVisibleMax": d["wheels"]["steer_visible_max_rad"]}
    hm = d["cockpit"]["helmet"]
    eg = f.point_game(*hm["eye"])
    off = hm["anchor_from_eye_game"]
    out["eye"] = {"design": [round(v, 4) for v in eg], "helmetAnchor": [round(eg[i] + off[i], 4) for i in range(3)],
                  "helmetRadii": hm["radii_game"]}
    hinge = ctx.anchors.get("fw_hinge_right_fia")
    aero = {}
    if hinge:
        A = np.array(f.point_game(hinge[0][0], -hinge[0][1], hinge[0][2]))  # left flap = FIA -Y = game +X
        B = np.array(f.point_game(hinge[1][0], -hinge[1][1], hinge[1][2]))
        ax = (B - A) / np.linalg.norm(B - A)
        aero["fwFlapL"] = {"partId": reg.PART["fw_flap_l"], "pivot": [round(v, 4) for v in A],
                           "axis": [round(v, 4) for v in ax], "straight": d["front_wing"]["straight_mode_rad"]}
        aero["fwFlapR"] = {"partId": reg.PART["fw_flap_r"], **mirrored_flap(aero["fwFlapL"]), "mirror": "x"}
    rh = ctx.anchors.get("rw_hinge_fia")
    if rh:
        aero["rwFlap"] = {"partId": reg.PART["rw_flap"], "pivot": [round(v, 4) for v in f.point_game(*rh)],
                          "axis": [1, 0, 0], "straight": d["rear_wing"]["straight_mode_rad"]}
    aero["transitionS"] = d["front_wing"]["transition_s"]
    out["aero"] = aero
    out["uprights"] = {"partIds": {"fl": 4, "fr": 5, "rl": 6, "rr": 7}, "matrix": "body^-1 * wheelSteer, per frame"}
    out["lights"] = {"rain": {"id": reg.LIGHT["rain"]}, "endplate": {"ids": [2, 3]}, "mirror": {"ids": [4, 5]}}
    links = []
    for L in ctx.anchors.get("links_fia", []):
        hub = np.array(f.point_game(*hubs[L["corner"]]))
        links.append({"name": L["name"], "corner": L["corner"], "in": [round(v, 4) for v in f.point_game(*L["in"])],
                      "outHub": [round(v, 4) for v in (np.array(f.point_game(*L["out"])) - hub)],
                      "section": L["section"]})
    secs = d["suspension"]["sections"]
    out["suspension"] = {"links": links, "linkCount": len(links),
                         "sections": {k: [round(v["chord"] * s, 4), round(v["thick"] * s, 4)] for k, v in secs.items()}}
    # W1-G5 (additive): the fairing pitch about the link axis, deg, leading edge up positive (design, C3.17)
    out["suspension"]["incidenceDeg"] = dict(d["suspension"].get("incidence_deg", {}))
    ex = ctx.anchors.get("exhaust_fia")
    if ex:
        out["anchors"] = {"exhaust": {"pos": [round(v, 4) for v in f.point_game(*ex["pos"])],
                                      "dir": [round(v, 4) for v in f.dir_to_game(np.array(ex["dir"]))]}}
    out["regions"] = reg.region_template_extras()
    out["finishFlags"] = {**reg.FLAG, "decode": reg.FLAG_DECODE}
    game_extras_wave3(ctx, out)
    return out


# ==================================================================== wave 3: the rest of extras.padok (spec 3.3)
# The helmet layout the review stand-in draws (helmet_preview) and the engine's buildHelmet takes in wave 4 (errata
# E1 / E10): elevation / azimuth in degrees in the helmet's normalised frame (azimuth 0 = straight ahead)
HELMET_LAYOUT = {"segments": 36, "phase_deg": 5.0, "shell": "prow",
                 "visor": {"tint": reg.HELMET_VISOR_TINT, "elev_deg": [0.0, 9.0], "azimuth_max_deg": 55.0, "recess_mm": 4.0},
                 "visor_rim": {"ink": "visor", "elev_deg": [-4.0, 13.0], "azimuth_max_deg": 65.0},
                 "chin": {"slot": "tcam", "elev_deg": [-42.0, -14.0], "azimuth_max_deg": 35.0}}
# The onboard depth measure (extras.onboard haloDepth / mirrorDepth): view depth of the halo / mirror vertices inside
# the reference driver's view - the design eye, pitched down by the R1 framing study's 7 deg, 80 deg vertical FOV, 16:9
ONBOARD_VIEW = {"pitch_deg": 7.0, "fov_v_deg": 80.0, "aspect": 16.0 / 9.0}
# Car cameras (anchors.cams): build-time src tag, the side to take ('+' FIA +Y = the driver's right, '-' left, '0'
# both), and the direction it looks (FIA)
CAMERA_ANCHORS = (("tcam", "camera:tcam", "0", (-1.0, 0.0, 0.0)), ("pos1", "camera:pos1", "0", (-1.0, 0.0, 0.0)),
                  ("noseL", "camera:pos2", "-", (-1.0, 0.0, 0.0)), ("noseR", "camera:pos2", "+", (-1.0, 0.0, 0.0)))
# The LOD0 nodes the camera pods are searched in: since car wave 5 (E35) the position-1 pod sits in `halo_pillar`
CAMERA_ANCHOR_NODES = ("body", "halo_pillar")
CAMERA_FOV_DEG = 70.0
CAMS_RULE = "pos = lens centre (the pod's front face), dir = optical axis (body frame), fovDeg = horizontal field of view"
# extras.cockpit.opening starts at this FIA X (W4 contract fix): the engine's camera-space shell hangs its side pads
# beside the helmet, aft of the design eye (X 1550), so it needs the edge from there - the W3 export started at
# pads_from_X 1430 (game z +0.018, ahead of the eye) and the shell clamped its pads to that single end point. X 1650 is
# where the R1 POV harness's padokProfile (pov/server.mjs) starts; the side run keeps its 40 mm stations. Export only:
# no design value (pads_from_X included) changes.
OPENING_EXPORT_FROM_X = 1650.0
OPENING_SIDE_STEP_MM = 40.0


def _generator_tree_sha():
    """sha256 over the generator's own source (relative path + bytes of build_car.py, design/, p26/, fonts/; no caches):
    the generator is untracked, so git HEAD alone does not identify it."""
    h = hashlib.sha256()
    files = [HERE / "build_car.py"] + sorted(p for sub in ("design", "p26", "fonts") for p in (HERE / sub).rglob("*")
                                             if p.is_file() and "__pycache__" not in p.parts)
    for p in files:
        h.update(p.relative_to(HERE).as_posix().encode("utf-8") + b"\0")
        h.update(p.read_bytes())
    return h.hexdigest()


def _faces_bbox(md, tag, side):
    """FIA bbox (min, max) of the faces whose src is `tag`, on one side (+ / - / 0 = both), or None."""
    tris, owner = md.triangles()
    keep = np.array([md.src[o] == tag for o in owner], dtype=bool)
    if not keep.any():
        return None
    P = md.v[np.unique(tris[keep].ravel())]
    if side == "+":
        P = P[P[:, 1] > 0.0]
    elif side == "-":
        P = P[P[:, 1] < 0.0]
    return (P.min(0), P.max(0)) if len(P) else None


def _faces_bbox_nodes(meshes, tag, side):
    """_faces_bbox over several nodes' meshes (their union), or None when no node has the tag."""
    boxes = [bb for bb in (_faces_bbox(md, tag, side) for md in meshes) if bb is not None]
    if not boxes:
        return None
    return np.min([lo for lo, _ in boxes], axis=0), np.max([hi for _, hi in boxes], axis=0)


def _view_depths(P, eye, view):
    """View-space depth (m) of game-frame points P inside the reference driver's view (ONBOARD_VIEW) from `eye`."""
    pitch = math.radians(view["pitch_deg"])
    fwd = np.array([0.0, -math.sin(pitch), math.cos(pitch)])
    up = np.array([0.0, math.cos(pitch), math.sin(pitch)])
    right = np.cross(fwd, up)
    D = np.asarray(P, dtype=np.float64) - np.asarray(eye, dtype=np.float64)[None, :]
    z = D @ fwd
    th = math.tan(math.radians(view["fov_v_deg"]) / 2.0)
    ok = (z > 0.05) & (np.abs(D @ up) <= th * z) & (np.abs(D @ right) <= th * view["aspect"] * z)
    return z[ok]


def _polyline_breaks(P, n_seg, fixed_end=True):
    """Indices of the n_seg + 1 points of the dense path P whose chord polyline deviates least from P (max distance),
    first and last points fixed: an exhaustive search over a 40-point subsample (n_seg <= 4)."""
    sub = np.linspace(0, len(P) - 1, 41).round().astype(int)

    def dev(i, j):
        a, b = P[i], P[j]
        ab = b - a
        L2 = float(ab @ ab)
        Q = P[i:j + 1]
        t = np.clip((Q - a) @ ab / max(L2, 1e-12), 0.0, 1.0)
        return float(np.linalg.norm(Q - (a + t[:, None] * ab), axis=1).max())

    best, best_idx = math.inf, None
    for mids in itertools.combinations(range(1, 40), n_seg - 1):
        idx = [0] + [int(sub[m]) for m in mids] + [len(P) - 1]
        worst = max(dev(idx[k], idx[k + 1]) for k in range(n_seg))
        if worst < best:
            best, best_idx = worst, idx
    return best_idx, best


def halo_tubes_from_design(ctx):
    """extras.padok.halo.tubes in the frozen HALO_TUBES format (haloOccluders.js: a flat tube = the points within
    `radius` of the rectangle a + s (b - a) + u across, s in [0, 1], u in [-1, 1]; mirrored pieces given for the
    driver's left, x >= 0), from the generator's own halo: the hoop centreline (left half, front centre -> the rear
    mount cut) split into four chords that deviate least from it (each moved out to the middle of its arc), its
    48 x 52 section as radius 24 + a 2 mm flat core
    along the section's long (up) axis; the pillar from the front fixing to the junction in two pieces, its 62 x 20
    teardrop as radius 10 + a 21 mm core along the chord. game frame, metres. The packer scores the set's shadow
    against a ray cast of the exported halo (haloFit.haloShadowAgreement) and writes the agreement next to it.
    (haloFit's own fitter cannot run on the P26: its hoop window and seeds are the legacy model's - the P26 hoop's
    front sits ~0.2 m further ahead of the eye.)"""
    from p26.parts import halo as HALO
    f, s = ctx.frame, ctx.frame.s
    d = ctx.spec.d["halo"]
    half = HALO.centreline_half(d, 801)  # front centre -> left leg end (FIA, Y <= 0)
    t_end = HALO.end_tangent(d)
    mz = float(d["rear_mount_face_Z"])
    # the hoop runs on along its end tangent to the rear-mount face (Z mz): the leg's visible end
    if half[-1][2] > mz:
        k = (half[-1][2] - mz) / -t_end[2]
        half = np.vstack([half, half[-1] + k * t_end])
    idx, worst = _polyline_breaks(half, 4)
    J = [half[i] for i in idx]  # apex, B, C, D, E
    T, R, S = rmf(half, (0.0, 0.0, 1.0), t0=(0.0, -1.0, 0.0))
    ts = d["tube_section"]
    h, w = float(ts["h"]), float(ts["w"])
    r_hoop = 0.5 * min(h, w)
    core_hoop = 0.5 * abs(h - w)
    g = lambda p: [round(float(v), 4) for v in f.point_game(*p)]  # noqa: E731

    def across_game(v_fia, half_mm):
        v = np.asarray(v_fia, dtype=np.float64)
        v = v / max(np.linalg.norm(v), 1e-12)
        return [round(float(c) * half_mm * s, 4) for c in f.dir_to_game(v)]

    def hoop_piece(name, i0, i1, centre=False):
        mid = (i0 + i1) // 2
        a, b = half[i0], half[i1]
        if centre:
            # a long chord lies inside the arc it spans: move it out by the arc's mean offset from it, so it runs
            # through the middle of the arc (half the sagitta error), the ends no longer on the centreline
            ab = (b - a) / np.linalg.norm(b - a)
            Q = half[i0:i1 + 1]
            off = (Q - a) - np.outer((Q - a) @ ab, ab)
            shift = off.mean(axis=0)
            a, b = a + shift, b + shift
        ax = (b - a) / np.linalg.norm(b - a)
        long_axis = R[mid] if h >= w else S[mid]
        long_axis = long_axis - (long_axis @ ax) * ax  # perpendicular to the piece
        return {"name": name, "a": g(a), "b": g(b), "radius": round(r_hoop * s, 4),
                "across": across_game(long_axis, core_hoop), "mirror": True}

    pl = d["pillar"]
    p0, p1 = np.array(pl["from"], dtype=np.float64), np.array(pl["to"], dtype=np.float64)
    pm = 0.5 * (p0 + p1)
    ps = pl.get("section_lod0") or {"chord": 48.0, "width": 22.0}
    r_p = 0.5 * float(ps["width"])
    core_p = 0.5 * (float(ps["chord"]) - float(ps["width"]))
    pax = (p1 - p0) / np.linalg.norm(p1 - p0)
    chord_dir = np.array([-1.0, 0.0, 0.0]) - (np.array([-1.0, 0.0, 0.0]) @ pax) * pax  # the sweep's RMF seed (-X)

    def pillar_piece(name, a, b):
        return {"name": name, "a": g(a), "b": g(b), "radius": round(r_p * s, 4),
                "across": across_game(chord_dir, core_p), "mirror": False}

    apex = half[0]
    junction = {"name": "junction", "a": g(apex), "b": g(p1), "radius": round(r_hoop * s, 4),
                "across": [0.0, 0.0, 0.0], "mirror": False}
    hoop = [hoop_piece(n, idx[k], idx[k + 1], centre=True)
            for k, n in enumerate(("hoopFront", "hoopSide", "hoopRear", "hoopLeg"))]
    full = [pillar_piece("pillarUpper", p1, pm), pillar_piece("pillarLower", pm, p0), junction] + hoop
    # the phone set (HALO_MAX_LOW: 6 pieces with the mirrors) takes the whole hoop in two chords per side, not the
    # front half of the desktop set: the P26 hoop runs on past the helmet to X ~1770, and its rear half casts most of
    # the cockpit's halo shadow (W3 pack, haloShadowAgreement against the ray cast: the front-half set 0.48, two
    # centreline chords 0.63, two centred chords 0.83; the desktop set 0.84 -> 0.89 with centred chords)
    idx2, worst2 = _polyline_breaks(half, 2)
    hoop2 = [hoop_piece(n, idx2[k], idx2[k + 1], centre=True) for k, n in enumerate(("hoopFront", "hoopSide"))]
    low = [pillar_piece("pillar", p1, p0), hoop2[0], dict(junction), hoop2[1]]
    for piece in full + low:
        piece["across"] = [0.0 if abs(v) < 5e-5 else v for v in piece["across"]]
    return {"full": full, "low": low,
            "source": {"what": "generator halo design (p26/parts/halo.py): hoop centreline + section, pillar line + "
                               "section", "hoop_chord_max_dev_mm": round(worst, 2),
                       "low_hoop_chord_max_dev_mm": round(worst2, 2),
                       "joints_fia": [[round(float(v), 1) for v in p] for p in J]}}


def contract_nodes(ctx):
    """extras.padok.nodes: the GLB's mesh nodes per LOD (registry NODES_LOD*, in that order, as this build exported
    them), the shadow proxy, the wheel empties, the hub-local tyres (node -> wheel key; parent = wheels[key]), the
    nodes hidden in the driver's-eye view (spec 3.2, errata E2) and each node's material. car-contract-selftest
    resolves every name to exactly one mesh on the packed GLB."""
    lods = {}
    for lod, table in ((0, reg.NODES_LOD0), (1, reg.NODES_LOD1), (2, reg.NODES_LOD2)):
        built = ctx.nodes.get(lod, {})
        lods["lod%d" % lod] = [n for n in table if n in built]
    proxy = [n for n in reg.NODES_PROXY if n in ctx.nodes.get("proxy", {})]
    exported = set(lods["lod0"]) | set(lods["lod1"]) | set(lods["lod2"]) | set(proxy)
    return {**lods, "proxy": proxy[0] if proxy else None,
            "wheels": {w: "wheel_%s" % w for w in reg.WHEELS},
            "hubLocal": {n: w for n, w in reg.HUB_LOCAL_NODES.items() if n in exported},
            "onboardHidden": [n for n in reg.ONBOARD_HIDDEN if n in exported],
            "material": {n: reg.NODE_MATERIAL[n] for n in reg.NODE_MATERIAL if n in exported},
            "note": "mesh nodes per LOD; a hubLocal tyre sits under the wheel empty wheels[key] (hub-local frame); "
                    "onboardHidden = hidden in the driver's-eye view (the camera-space cockpit draws its own wheel)"}


def game_extras_wave3(ctx, out):
    """Spec 3.3 fields wave 3 adds to the draft (game frame, metres): eye.designEyeOffset, helmet, cockpit.opening /
    floorY, brakes, anchors.cams / cooling, onboard (geometric depths), marks, numbers, lods (+ phoneSubject), the
    aero planes, LOD1 lights and the lens colours, the node membership, the shipped palettes under the contract name
    "padok" with the rivals' names / numbers, halo.tubes from the generator's halo design, real size and the
    generator's provenance. The packer (scripts/game/car/pack.mjs) adds the halo tubes' shadow score against the
    exported halo, the POV-measured onboard road / car depths and framing, the licence and the copyright."""
    f, s, d = ctx.frame, ctx.frame.s, ctx.spec.d
    fit = ctx.report.get("frame", {})
    r4 = lambda v: [round(float(c), 4) for c in v]  # noqa: E731
    # ---- real size, eye offset, helmet
    out["real"].update({"lengthMm": round(float(fit.get("length_after_rake_mm", 0.0)), 1),
                        "widthMm": float(d["envelope"]["width_overall"])})
    eye = out["eye"]
    eye["designEyeOffset"] = [round(eye["design"][i] - eye["helmetAnchor"][i], 4) for i in range(3)]
    crest = (d["livery"].get("helmet") or {}).get("crest") or {}
    hl = HELMET_LAYOUT
    out["helmet"] = {
        "anchor": eye["helmetAnchor"], "radii": eye["helmetRadii"], "segments": hl["segments"],
        "phaseDeg": hl["phase_deg"], "shell": hl["shell"],
        "visor": {"tint": hl["visor"]["tint"], "elevDeg": hl["visor"]["elev_deg"],
                  "azimuthMaxDeg": hl["visor"]["azimuth_max_deg"], "recess": round(hl["visor"]["recess_mm"] * s, 5)},
        "visorRim": {"ink": hl["visor_rim"]["ink"], "elevDeg": hl["visor_rim"]["elev_deg"],
                     "azimuthMaxDeg": hl["visor_rim"]["azimuth_max_deg"]},
        "chin": {"slot": hl["chin"]["slot"], "elevDeg": hl["chin"]["elev_deg"],
                 "azimuthMaxDeg": hl["chin"]["azimuth_max_deg"]},
        "crest": {"slot": crest.get("slot", "crown"), "width": round(float(crest.get("width_mm", 40.0)) * s, 5),
                  "fromDeg": float(crest.get("from_deg", 34.0)), "toDeg": float(crest.get("to_deg", 150.0)),
                  "ends": crest.get("ends", "square"), "proud": round(0.6 * s, 5)},
        "note": "errata E1 / E10: shell = the car's prow slot, a dark tinted visor aperture with a thin rim in the "
                "palette's visor ink, chin = tcam, a constant-width crest stripe in the crown slot; no crown dot"}
    # ---- cockpit opening (left half = FIA -Y = game +X): the inner edge at rim height (Tub.rim_inner, the smooth rim
    # the tub mesh is lofted on, headrest rise included) from OPENING_EXPORT_FROM_X forward in even steps of at most
    # OPENING_SIDE_STEP_MM, round the R150 plan corner to the front straight and in to the centreline. The corner is
    # capped at side_half like the mesh's rim edge (cockpit.py loft stations, trim_path's analytic edge): the R150
    # arc meets the 200 mm side line from 205 mm (front_straight_half_Y + R), and the loft never samples that bulge.
    from p26.parts.cockpit import Tub
    T = Tub(ctx.spec)
    x_back = OPENING_EXPORT_FROM_X
    cx = T.x0 + T.corner_r
    n_side = int(math.ceil((x_back - cx) / OPENING_SIDE_STEP_MM - 1e-9))
    pts = [(x, -T.side_half) for x in np.linspace(x_back, cx, n_side + 1)[:-1]]
    pts += [(cx + T.corner_r * math.cos(a), -min(T.front_half + T.corner_r * math.sin(a), T.side_half))
            for a in np.linspace(math.pi / 2.0, math.pi, 13)]
    pts += [(T.x0, -y) for y in np.linspace(T.front_half, 0.0, 4)[1:]]
    out["cockpit"] = {"opening": [r4(f.point_game(x, y, T.rim_inner(x))) for x, y in pts],
                      "floorY": float(d["cockpit"]["floorY_game"]),
                      "note": "left half of the opening's inner edge at rim height, from X %.0f (aft of the design eye: "
                              "the engine's shell hangs its side pads beside the helmet) round the front to the "
                              "centreline (game frame); mirror x for the right half" % x_back}
    # ---- brakes: the drums (wheel_bodywork, C3.14) - radius and lateral range; the brake glow sits on the inboard face
    hubs = wheel_hubs(d)
    out["brakes"] = {}
    for axle, w in (("front", "fr"), ("rear", "rr")):
        dr = d["wheel_bodywork"][axle]["drum"]
        hy = float(hubs[w][1])
        out["brakes"][axle] = {"drumRadius": round(float(dr["r"]) * s, 4),
                               "inboard": [round(float(dr["Y"][0]) * s, 4), round(float(dr["Y"][1]) * s, 4)],
                               "faceFromHub": round((float(dr["Y"][0]) - hy) * s, 4)}
    out["brakes"]["note"] = "inboard = |x| of the drum's inboard face and outboard end; faceFromHub = the inboard face " \
                            "along the wheel's local axle (negative = inboard)"
    # ---- camera anchors (the pods' faces on LOD0 body and halo_pillar: the pos1 pod is in halo_pillar since wave 5)
    body0 = ctx.nodes.get(0, {}).get("body")
    cam_meshes = [ctx.nodes[0][n] for n in CAMERA_ANCHOR_NODES if n in ctx.nodes.get(0, {})]
    cams = {}
    if cam_meshes:
        for name, tag, side, look in CAMERA_ANCHORS:
            bb = _faces_bbox_nodes(cam_meshes, tag, side)
            if bb is None:
                continue
            lo, hi = bb
            lens = [float(lo[0]), 0.5 * float(lo[1] + hi[1]), 0.5 * float(lo[2] + hi[2])]
            cams[name] = {"pos": r4(f.point_game(*lens)), "dir": r4(f.dir_to_game(np.array(look))),
                          "fovDeg": CAMERA_FOV_DEG}
    rear = d["cameras"].get("pos6_rear")
    if rear:
        cams["rear"] = {"pos": r4(f.point_game(*rear["at"])), "dir": r4(f.dir_to_game(np.array([1.0, 0.0, 0.0]))),
                        "fovDeg": CAMERA_FOV_DEG}
    out.setdefault("anchors", {})["cams"] = cams
    out["anchors"]["camsRule"] = CAMS_RULE  # errata E33 (prose: the boot module carries no anchors)
    # ---- cooling exit (W3 fix, contract-integrity panel): raceLife's cooling-haze plume starts at
    # carDescriptors.coolingPoint = anchors.cooling.pos; without it the descriptor falls back to the legacy car's offset
    # (0.9 x height, 1.4 m behind the eye), ~0.3 m above the P26 engine cover. The anchor is the centre of the exit
    # panel's rear face (spec 2: engine-cover rear face X 3350, |Y| <= 150, Z 390-520), facing rearward.
    exit_bb = _faces_bbox(body0, "rear_body:cooling_exit", "0") if body0 is not None else None
    if exit_bb is not None:
        lo, hi = exit_bb
        out["anchors"]["cooling"] = {"pos": r4(f.point_game(float(hi[0]), 0.0, 0.5 * float(lo[2] + hi[2]))),
                                     "dir": r4(f.dir_to_game(np.array([1.0, 0.0, 0.0]))),
                                     "size": [round(float(hi[1] - lo[1]) * s, 4), round(float(hi[2] - lo[2]) * s, 4)],
                                     "note": "centre of the cooling-exit panel's rear face; size = its width (x) and "
                                             "height (y)"}
    # ---- onboard: geometric depth bands (the packer adds the POV-measured minRoadDepth / maxCarDepth)
    onboard = {"measure": dict(ONBOARD_VIEW, eye="eye.design")}
    halo_v = [m.v for n, m in ctx.nodes.get(0, {}).items() if n in ("halo", "halo_pillar")]
    if halo_v:
        z = _view_depths(f.to_game(np.vstack(halo_v)), eye["design"], ONBOARD_VIEW)
        onboard["haloDepth"] = [round(float(z.min()), 3), round(float(z.max()), 3)] if len(z) else None
    mir = []
    if body0 is not None:
        tris, owner = body0.triangles()
        keep = np.array([str(body0.src[o]).startswith("mirrors:") for o in owner], dtype=bool)
        if keep.any():
            mir.append(body0.v[np.unique(tris[keep].ravel())])
    if "mirror_glass" in ctx.nodes.get(0, {}):
        mir.append(ctx.nodes[0]["mirror_glass"].v)
    if mir:
        z = _view_depths(f.to_game(np.vstack(mir)), eye["design"], ONBOARD_VIEW)
        onboard["mirrorDepth"] = [round(float(z.min()), 3), round(float(z.max()), 3)] if len(z) else None
    out["onboard"] = onboard
    # ---- marks atlas and number texture (p26/parts/marks.py, marks_atlas.json)
    atlas = ((ctx.report.get("panels") or {}).get("lod0") or {}).get("_atlas") or {}
    a = atlas.get("atlas") or {}
    ma = d["livery"]["marks_atlas"]
    out["marks"] = {"atlas": a.get("size"), "channels": {"r": "light ink", "g": "red ink", "b": "dark ink"},
                    "sdfSpreadPx": a.get("spread_px"), "islandPaddingPx": ma.get("island_padding_px"),
                    "encoding": a.get("encoding"), "colorSpace": "NoColorSpace", "flag": reg.FLAG["marks"],
                    "pngSha256": a.get("png_sha256"),
                    "islands": {k: {"rect": v["rect"], "flag": v["flag"], "lod": v["lod"]}
                                for k, v in sorted((atlas.get("islands") or {}).items())},
                    "inks": {"padok": {"r": reg.PALETTES[reg.PADOK_PALETTE]["ink"],
                                       "g": reg.PALETTES[reg.PADOK_PALETTE]["slots"]["crown"],
                                       "b": reg.PALETTES[reg.PADOK_PALETTE]["slots"]["tcam"]}},
                    "rule": "sampled only where flag = 1 and uMarksOn = 1 (the Padok car; rivals 0)"}
    nt = atlas.get("number_texture") or {}
    out["numbers"] = {"flag": reg.FLAG["number"], "rule": nt.get("rule"), "islands": nt.get("islands"),
                      "channels": {"r": "light ink", "g": "red ink", "b": "dark ink"},
                      "font": "Exo 2 900 (document.fonts), fallback Arial 700", "lod": 0}
    # ---- LOD switch distances (design lod), the LOD1 light encoding
    ld = d["lod"]["switch_d_eff_game_m"]
    # phoneSubject (W3 fix, phone-lod panel major): LOD1 carried no marks or number then (step 7 W2.5 put the two
    # wordmarks back on LOD1 at a phone-safe density; the numbers and the code stay LOD0), and the
    # phone table never selects LOD0, so on phones the Padok car showed no "Падок." / padok.bg / 26 even in the TV
    # director's parc-ferme and low-post shots, where it fills the screen. The one car a TV / replay / parc-ferme /
    # attract camera is framed on uses the desktop LOD0 distance on phones too (LOD0 under 15 m effective distance,
    # LOD1 to the phone LOD2 switch): one car per shot, and phones already draw LOD0 onboard.
    out["lods"] = {"metric": "projected", "refFovV": 57.1,
                   "desktop": [ld["desktop"]["lod0_to_lod1"], ld["desktop"]["lod1_to_lod2"]],
                   "phone": [0, ld["phone"]["lod1_to_lod2"]], "hysteresis": ld.get("hysteresis", 0.1),
                   "phoneSubject": [ld["desktop"]["lod0_to_lod1"], ld["phone"]["lod1_to_lod2"]],
                   "note": "phone: every car on a phone, the player in chase included (no LOD0 while racing); "
                           "phoneSubject: on a phone, the one car a TV / replay / parc-ferme / attract shot is framed "
                           "on; onboard the player is LOD0 on every device; the ghost uses LOD1 (design lod.forced)"}
    out["lights"]["lod1"] = {"partId": reg.LOD1_LIGHTS["part_id"], "decode": reg.LOD1_LIGHTS["decode"],
                             "node": "body__lod1", "flag": reg.FLAG["default"]}
    out["lights"]["rain"]["colour"] = reg.PALETTES[reg.PADOK_PALETTE]["lights"]
    out["lights"]["endplate"]["colour"] = reg.PALETTES[reg.PADOK_PALETTE]["lights"]
    out["lights"]["mirror"]["colour"] = reg.MIRROR_LIGHT_AMBER
    out["lights"]["note"] = "lens colour per lamp kind: padok_lights is one red material, so colour the LOD0 lights " \
                            "mesh (B = light id) and the LOD1 part-8 faces (A = light id) by id from <kind>.colour"
    # ---- node membership (W3 fix, contract-integrity panel): the engine imports the names instead of re-typing them
    out["nodes"] = contract_nodes(ctx)
    # ---- aero: the Primary Rotation Surfaces of the FW flap and the RW flap split
    hinge = ctx.anchors.get("fw_hinge_right_fia")
    if hinge and "fwFlapL" in out["aero"]:
        A = f.point_game(hinge[0][0], -hinge[0][1], hinge[0][2])
        B = f.point_game(hinge[1][0], -hinge[1][1], hinge[1][2])
        out["aero"]["fwFlapL"]["span"] = {"a": r4(A), "b": r4(B),
                                          "rule": "the moving flap lies between the planes normal to axis through a "
                                                  "and b (part id 1; centre and tip portions are part 0)"}
    if "rwFlap" in out["aero"]:
        y_split = 532.5  # design rear_wing flap_split_note: one plane at Y 532.5 (W0-D)
        out["aero"]["rwFlap"]["splitX"] = round(y_split * s, 4)
    out["aero"]["signRule"] = "Straight Mode = each flap rotated by its `straight` angle (rad, signed) about `axis` " \
                              "through `pivot`, right-hand rule: every flap's trailing edge moves DOWN (the flap " \
                              "opens); car-contract-selftest asserts it on the packed GLB"
    if "fwFlapR" in out["aero"]:
        out["aero"]["fwFlapR"]["mirrorRule"] = "pivot (-x, y, z), axis (ax, -ay, -az) of fwFlapL, the same straight " \
                                               "angle (a rotation mirrored in x; p26/render.AeroPose)"
    # ---- shipped palettes under the contract name "padok" (lead decision W3: the build's key "C" is internal)
    rg = out["regions"]
    key = reg.PADOK_PALETTE

    def rename(m):
        return {("padok" if k == key else k): v for k, v in m.items()}

    for k in ("palettes", "tyre_palettes", "metal"):
        rg[k] = rename(rg[k])
    rg["default"] = rg["padok"] = "padok"
    rg["liveries"] = {("padok" if k == key else k): {
        "name": reg.PALETTES[k]["name"], "number": reg.PALETTES[k]["number"],
        "numberInk": reg.PALETTES[k].get("number_ink"), "ink": reg.PALETTES[k].get("ink", reg.PALETTES[k].get("number_ink")),
        "visor": reg.PALETTES[k].get("visor", "#EFEFEC"), "marks": bool(reg.PALETTES[k]["marks"]),
        "trim": reg.PALETTES[k]["trim"], "glass": reg.PALETTES[k]["glass"], "lights": reg.PALETTES[k]["lights"],
        "satinMul": reg.PALETTES[k]["satin_mul"]} for k in reg.SHIPPED_PALETTES}
    # ---- halo tubes (the analytic halo occluders: spec 3.3 frozen halo.tubes.full[] {name, a, b, radius, across})
    out["halo"] = {"tubes": halo_tubes_from_design(ctx)}
    # ---- provenance
    font = atlas.get("font") or {}
    out["generator"] = {"name": "scripts/game/car (Padok P26 generator)", "p26": p26.__version__,
                        "git": git_info(), "tree": _generator_tree_sha(),
                        "spec": "P26 spec v%s + errata E1-E42 (padok-car/spec)" % ctx.spec.summary().get("spec_version"),
                        "designSha256": ctx.spec.sha256, "regsSha256": ctx.spec.regs_sha256,
                        "font": {"file": font.get("file"), "sha256": font.get("sha256"), "licence": "OFL-1.1"},
                        "atlasSha256": a.get("png_sha256"), "blender": bpy.app.version_string}


# ==================================================================== main
def main():
    t_all = time.perf_counter()
    args = parse_args()
    print("BLENDER", bpy.app.version_string, "| p26", p26.__version__)
    timings = {}
    sp = spec_mod.load(args.spec, args.regs)
    frame = Frame(sp.d)
    ctx = p26.BuildContext(sp, args, frame)
    report = ctx.report
    try:
        builders, sel = select_parts(args)
    except selection.SelectionError as exc:
        print(f"ERROR --parts: {exc}")
        return 4
    partial = sel["partial"]
    subset_arg = args.validate_subset if args.validate_subset is not None else ("none" if partial else "all")
    sel["validate_subset"] = selection.rule_prefixes(subset_arg)
    if partial:
        print(f"PARTIAL BUILD parts {sel['parts']} (group context added: {sel['context_added']}; "
              f"dependencies added: {sel['dependencies_added']})")
    elif args.frame_report:
        print("NOTE --frame-report is ignored on a full build (the frame is fitted to the whole car)")
    report["meta"] = {"generator": "scripts/game/car/build_car.py", "p26_version": p26.__version__,
                      "blender": bpy.app.version_string, "numpy": np.__version__, "git": git_info(),
                      "spec": sp.summary(), "generated_at_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                      "args": {k: v for k, v in vars(args).items()}}
    report["selection"] = sel
    status = {"errors": []}
    report["status"] = status
    exit_code = 0

    def write_report():
        report["timings_s"] = {k: round(v, 3) for k, v in timings.items()}
        report["timings_s"]["total"] = round(time.perf_counter() - t_all, 3)
        report["warnings"] = ctx.warnings
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(json.dumps(jsonable(report), indent=1, ensure_ascii=False), encoding="utf-8")

    # ---------------- 1. precheck gate
    t = time.perf_counter()
    pre = precheck.run(sp)
    timings["precheck"] = time.perf_counter() - t
    report["precheck"] = {"count": pre["count"], "fail": pre["fail"], "warn": pre["warn"],
                          "results": [{"status": a, "check": b, "detail": c} for a, b, c in pre["results"]],
                          "rw_stack": pre["rw_stack"], "fw_stack": pre["fw_stack"]}
    print(f"PRECHECK {pre['count']} checks, {pre['fail']} FAIL, {pre['warn']} WARN")
    if pre["fail"]:
        status["result"] = "precheck_failed"
        write_report()
        return 1

    # ---------------- 2. parts (FIA mm)
    lods = [0, 1, 2] if args.lod == "all" else [0]
    for lod in lods:
        t = time.perf_counter()
        ctx.nodes[lod] = build_lod(ctx, lod, builders)
        timings[f"build_lod{lod}"] = time.perf_counter() - t
    if args.lod == "all" and "shadow_proxy" in sel["parts"]:
        t = time.perf_counter()
        ctx.nodes["proxy"] = {n: m for n, m in shadow_proxy.build(ctx)}
        timings["build_proxy"] = time.perf_counter() - t
    t = time.perf_counter()
    report["panels"] = {"lod0": marks.apply(ctx, 0, ctx.nodes[0].get("body"))}
    if 1 in ctx.nodes:
        report["panels"]["lod1"] = marks.apply(ctx, 1, ctx.nodes[1].get("body__lod1"))
    timings["panels"] = time.perf_counter() - t
    report["parts"] = ctx.part_stats
    bad_parts = [p for p in ctx.part_stats if p["status"] != "ok"]
    if bad_parts:
        status["errors"].append({"stage": "parts", "parts": [(p["part"], p["lod"], p["status"]) for p in bad_parts]})

    # ---------------- 3. frame: fixed gameScale (lead decision), centre from the LOD0 bounding box (every LOD0 node);
    # a partial build takes the centre from a full build (or the design): its own bbox is not the car's
    if partial:
        x_mid, x_src = partial_x_mid(args)
        fit = frame.fit([m.v for n, m in ctx.nodes[0].items()], x_mid=x_mid, x_mid_source=x_src)
    else:
        fit = frame.fit([m.v for n, m in ctx.nodes[0].items()])
    report["frame"] = fit
    print(f"FRAME gameScale {fit['game_scale']} (fixed; a length fit would give {fit['fitted_game_scale']}, "
          f"{fit['scale_delta_pct']:+.4f}%), length after rake {fit['length_after_rake_mm']} mm -> {fit['game_length_m']} m, "
          f"x_mid {fit['x_mid_mm']} ({fit['x_mid_source']})")
    if not partial and abs(fit["game_length_m"] - frame.target_length_m) > 0.001:
        ctx.warn("frame", f"game length {fit['game_length_m']} m is outside {frame.target_length_m} +- 0.001 at the fixed "
                          f"gameScale: the geometry's length after rake drifted from the design value")
    ctx.preview["helmet"] = helmet_preview(ctx)

    # ---------------- 3b. AO edge splits (p26/bake.py, lead decision W7): LOD0 receivers, before the mesh checks
    ao_on = args.ao == "on" or (args.ao == "auto" and not partial and args.lod == "all")
    if ao_on:
        t = time.perf_counter()
        try:
            report["ao_split"] = bake.split_long_edges(ctx, {"split_budget": args.ao_split_budget})
            print(f"AO SPLIT +{report['ao_split']['tris_added']} tris (budget {report['ao_split']['budget']})")
        except Exception:
            status["errors"].append({"stage": "ao_split", "traceback": traceback.format_exc()})
            print(traceback.format_exc())
        timings["ao_split"] = time.perf_counter() - t

    # ---------------- 4. mesh checks per node
    t = time.perf_counter()
    node_report = {}
    for lod, nodes in ctx.nodes.items():
        node_report[str(lod)] = {}
        for name, md in nodes.items():
            st = mesh_stats(md, frame.s)
            if name in reg.HUB_LOCAL_NODES:  # a wheel is the mirror of its partner, not of itself
                w = reg.HUB_LOCAL_NODES[name]
                partner = name.replace(f"wheel_{w}_", "wheel_" + {"fl": "fr", "fr": "fl", "rl": "rr", "rr": "rl"}[w] + "_")
                st["symmetry_max_mm"] = round(symmetry_error(md, other=nodes.get(partner)), 3) if partner in nodes else None
                st["symmetry_partner"] = partner
            else:
                st["symmetry_max_mm"] = round(symmetry_error(md), 3)
            node_report[str(lod)][name] = st
            if st["open_shells"] or st["nonpositive_volume_shells"]:
                status["errors"].append({"stage": "mesh", "node": name, "lod": lod,
                                         "open": len(st["open_shells"]), "nonpositive": len(st["nonpositive_volume_shells"])})
            if st["symmetry_max_mm"] is not None and st["symmetry_max_mm"] > 0.5:
                ctx.warn("symmetry", f"{name} (lod {lod}) max mirror deviation {st['symmetry_max_mm']} mm")
            if st.get("min_face_area_m2_game", 1.0) < 1e-10:
                status["errors"].append({"stage": "mesh", "node": name, "lod": lod, "min_face_area_m2": st["min_face_area_m2_game"]})
    report["nodes"] = node_report
    body0 = ctx.nodes[0].get("body")
    if body0 is not None:  # moving parts at a glance (FIA mm): flaps 1-3, uprights 4-7
        tris, owner = body0.triangles()
        per = {}
        for pid in sorted(set(body0.part.tolist())):
            vid = np.unique(tris[body0.part[owner] == pid].ravel())
            per[str(pid)] = [[round(float(v), 1) for v in body0.v[vid].min(0)], [round(float(v), 1) for v in body0.v[vid].max(0)]]
        report["body_part_id_bbox_fia_mm"] = per
    timings["mesh_checks"] = time.perf_counter() - t
    bud = sp.d["budgets"]

    def tris_of(lod, names=None):
        nodes = ctx.nodes.get(lod, {})
        return sum(m.tri_count() for n, m in nodes.items() if names is None or n in names)

    report["budgets"] = {
        "lod0": {"tris": tris_of(0), "max": bud["lod0_tris_max"], "draws": len(ctx.nodes.get(0, {})) + 1,
                 "draws_max": bud["lod0_draws_max"], "draws_note": "GLB nodes + the engine-built helmet; the global link rig is one extra draw per frame",
                 "per_node": {n: m.tri_count() for n, m in ctx.nodes.get(0, {}).items()}},
        "lod1": {"tris": tris_of(1), "max": bud["lod1_tris_max"], "draws": len(ctx.nodes.get(1, {})), "draws_max": bud["lod1_draws_max"]},
        "lod2": {"tris": tris_of(2), "max": bud["lod2_tris_max"], "draws": len(ctx.nodes.get(2, {})), "draws_max": bud["lod2_draws_max"]},
        "proxy": {"tris": tris_of("proxy"), "max": bud["shadow_proxy_tris_max"]},
        "links_lod0_review_only_tris": ctx.preview["links"].tri_count() if "links" in ctx.preview else 0,
    }
    for k in ("lod0", "lod1", "lod2", "proxy"):
        b = report["budgets"][k]
        b["within"] = b["tris"] <= b["max"] and b.get("draws", 0) <= b.get("draws_max", 99)
    report["budgets"]["partial_build"] = partial

    # ---------------- 5. Blender scene + GLB export
    t = time.perf_counter()
    export.reset_scene()
    mats = export.make_materials()
    try:
        ctx.objects = export.build_scene(ctx, mats)
    except Exception:
        status["errors"].append({"stage": "scene", "traceback": traceback.format_exc()})
        print(traceback.format_exc())
        status["result"] = "scene_failed"
        write_report()
        return 4
    timings["scene"] = time.perf_counter() - t
    # ---------------- 5b. AO bake (spec 5.3 step 3): LOD0 -> COLOR_0.R, transferred to LOD1 / LOD2 (p26/bake.py)
    t = time.perf_counter()
    if ao_on:
        try:
            report["ao"] = bake.apply(ctx)
            print(f"AO baked in {report['ao']['timings']['total']} ({report['ao']['ao_sha256'][:12]})")
        except Exception:
            status["errors"].append({"stage": "ao", "traceback": traceback.format_exc()})
            print(traceback.format_exc())
    else:
        report["ao"] = bake.mark_off(ctx.objects, f"--ao {args.ao}" + (" (partial or --lod 0 build)"
                                                                       if args.ao == "auto" else ""))
    timings["ao"] = time.perf_counter() - t
    t = time.perf_counter()
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    report["export"] = export.export_glb(out_path)
    timings["export"] = time.perf_counter() - t
    t = time.perf_counter()
    glb = export.inspect_glb(out_path)
    ctx.glb = glb
    ext = export.lod0_extent(glb, LOD0_NODES)
    tip_game = frame.point_game(-1265.0, 0.0, 163.0)
    checks = {
        "length_4600": {"value": ext["length_z"], "ok": abs(ext["length_z"] - 4.6) <= 0.001},
        "ground_y0": {"value": ext["ground_y"], "ok": abs(ext["ground_y"]) <= 0.0005},
        "bbox_centre_z0": {"value": ext["centre_z"], "ok": abs(ext["centre_z"]) <= 0.001},
        "nose_at_plus_z": {"value": round(tip_game[2], 4), "ok": tip_game[2] > 2.0},
        # Blender 5.2's exporter writes the FLOAT_COLOR attribute as normalized UNSIGNED_SHORT VEC4 (linear, no sRGB
        # step); ids survive it exactly (checked below and via the 1/8-grid test in inspect_glb)
        "color_0_vec4_linear": {"value": sorted({f"{(n.get('color_0') or {}).get('componentType')}"
                                                 f"{'n' if (n.get('color_0') or {}).get('normalized') else ''}"
                                                 for n in glb["nodes"].values() if "tris" in n}),
                                "ok": all((n.get("color_0") or {}).get("type") == "VEC4"
                                          and ((n.get("color_0") or {}).get("componentType") == 5126
                                               or (n.get("color_0") or {}).get("normalized"))
                                          for n in glb["nodes"].values() if "tris" in n)
                                      and not any("off the 1/8 grid" in i for i in glb["issues"])},
        "materials_single_sided": {"ok": all(not m["doubleSided"] for m in glb["materials"])},
        "names_a_z0_9_": {"ok": all(all(c in "abcdefghijklmnopqrstuvwxyz0123456789_" for c in k) for k in glb["nodes"])},
    }
    expected = {}
    for lod, nodes in ctx.nodes.items():
        for name, md in nodes.items():
            expected[name] = {"regions": sorted(set(md.region.tolist())), "flags": sorted(set(md.flag.tolist())),
                              "part_or_light_ids": sorted(set(md.part.tolist())), "tris": md.tri_count()}
    rt = {}
    for name, exp_ in expected.items():
        got = glb["nodes"].get(name, {})
        rt[name] = all(got.get(k) == v for k, v in exp_.items())
    checks["color_roundtrip_blender_to_gltf"] = {"ok": all(rt.values()), "per_node": rt}
    missing = [n for n in expected if n not in glb["nodes"]]
    checks["all_nodes_exported"] = {"ok": not missing, "missing": missing}
    glb["lod0_extent"] = ext
    glb["checks"] = checks
    report["glb"] = glb
    Path(args.bbox_json).write_text(json.dumps(jsonable({
        "frame": "game (glTF): +Z forward, +Y up, +X driver's left; metres", "glb": str(out_path),
        "lod0_extent": ext, "nodes": {k: {kk: v.get(kk) for kk in ("bbox_min", "bbox_max", "translation", "parent", "tris")}
                                      for k, v in glb["nodes"].items()}}), indent=1), encoding="utf-8")
    if partial:  # whole-car checks mean nothing on a partial car: reported, never counted
        for k in ("length_4600", "ground_y0", "bbox_centre_z0"):
            checks[k]["skipped"] = "partial build (--parts)"
    for k, v in checks.items():
        if v.get("skipped"):
            print(f"GLB SKIP {k} {v.get('value', '')} ({v['skipped']})")
            continue
        print(f"GLB {'PASS' if v['ok'] else 'FAIL'} {k} {v.get('value', '')}")
        if not v["ok"]:
            status["errors"].append({"stage": "glb", "check": k})
    timings["glb_inspect"] = time.perf_counter() - t
    report["extras_draft"] = game_extras_draft(ctx)
    report["anchors_fia"] = ctx.anchors
    try:
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(args.blend)), check_existing=False)
    except Exception:
        status["errors"].append({"stage": "blend", "traceback": traceback.format_exc()})

    # ---------------- 6. validator hook (W0-B's p26/validate.py, when present)
    t = time.perf_counter()
    if sel["validate_subset"] == []:
        report["validate"] = {"status": "skipped", "note": "--validate-subset none (the default for a --parts build)"}
        print("VALIDATE skipped (--validate-subset none)")
    elif importlib.util.find_spec("p26.validate") is None:
        report["validate"] = {"status": "absent", "note": "p26/validate.py not present; hook skipped"}
    else:
        try:
            validate = importlib.import_module("p26.validate")
            # W0-B's run() takes a dict (design, regs, report, frame, glb, pov, only, scene); the full BuildContext
            # rides along as "build" for checks that want the FIA-frame MeshData, anchors or the frame fit.
            v_report = args.validate_report
            res = validate.run({"design": sp.d, "regs": sp.regs, "report": v_report, "frame": "auto",
                                "glb": str(out_path), "scene": bpy.context.scene, "build": ctx, "rules": subset_arg})
            summary = res.get("summary", {}) if isinstance(res, dict) else {}
            fails = summary.get("FAIL", res.get("fail", 0) if isinstance(res, dict) else 0) or 0
            report["validate"] = {"status": "ran", "report": v_report, "subset": sel["validate_subset"], "summary": summary,
                                  "by_group": res.get("by_group") if isinstance(res, dict) else None,
                                  "fail_warn": [r for r in (res.get("rules", []) if isinstance(res, dict) else [])
                                                if r.get("status") in ("FAIL", "WARN")]}
            print(f"VALIDATE {summary}")
            if fails or (isinstance(res, dict) and res.get("ok") is False):
                exit_code = max(exit_code, 2)
        except Exception:
            report["validate"] = {"status": "crashed", "traceback": traceback.format_exc()}
            print(report["validate"]["traceback"])
            exit_code = max(exit_code, 3)
    timings["validate"] = time.perf_counter() - t

    # ---------------- 7. renders
    if args.renders and not args.no_render:
        t = time.perf_counter()
        try:
            from p26 import render
            report["renders"] = render.render_all(ctx, ctx.objects, args.renders)
        except Exception:
            report["renders"] = {"status": "failed", "traceback": traceback.format_exc()}
            print(report["renders"]["traceback"])
            status["errors"].append({"stage": "render"})
        timings["render"] = time.perf_counter() - t
        try:
            bpy.ops.wm.save_as_mainfile(filepath=str(Path(args.blend)), check_existing=False)
        except Exception:
            pass

    if status["errors"]:
        exit_code = max(exit_code, 4)
    status["result"] = "ok" if exit_code == 0 else f"exit {exit_code}"
    write_report()
    print(f"DONE exit {exit_code} in {time.perf_counter() - t_all:.1f} s -> {args.out}")
    return exit_code


if __name__ == "__main__":
    code = main()
    sys.stdout.flush()
    if code:
        sys.exit(code)
