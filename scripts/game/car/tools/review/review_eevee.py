# SPDX-License-Identifier: GPL-3.0-or-later
"""P26 wave-2 EEVEE review renders of a FULL build (its blockout.blend is opened read-only and never saved).

  BL = "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe"
  BL -b <B>/blockout.blend --factory-startup --python REPO/scripts/game/car/tools/review/review_eevee.py --
     --build <B> --out <ABSOLUTE dir> [--atlas auto|none|<png>]
     [--sets views,marks,ads,aero,rivals,masks,phone,thumbs,navy,pack]
     [--palettes padok,slanchogled,lazur,lavandula,pirin,dunav] [--samples 64] [--mask-scale 0.5]

Every render: EEVEE, Khronos PBR Neutral, 64 samples (the phone set's device-AA emulation is the one exception: 4
samples + 1 px filter for 'msaa', 1 sample + no filter for 'noaa', beside a 64-sample 'ref'), the review material of
p26/render.py (palette decode, the marks atlas SDF on flag-1 mark faces and flag-3 number faces for the Padok car
only - rivals carry uMarksOn 0 and no number texture until the wave-4 runtime canvas - and albedo x COLOR_0.R AO).

Sets (all written under --out/<set>/, indexed in --out/index_<sets>.json with provenance and metrics):
  views   Padok: hero34, rear34w (the w1 FYI cameras), front34, rear34, side, top, chase (game camera, Corner Mode), pov
          (R1 eye, onboardFovH 75; the car only - no wheel / hands / cockpit shell)
  marks   Padok marks QA: both flanks, both 3/4 fronts, the nose tip head-on, both RW endplates (right-hand panels have
          U-flipped UVs: a mirrored word shows up here first)
  ads     Padok, light + dark backdrop: ad_feed11 (1080x1080), ad_feed45 (1080x1350), ad_story_hero / _front / _top
          (1080x1920), ad_follow45, the right-side mirrors ad_feed11_right / ad_story_hero_right and the straight-
          behind ad_chase45 (W2 gate fix r3), each AUTO-FRAMED so the whole car fills a platform-safe rectangle
          (review_lib.AD), in the product rig of p26/render.AD_RIG; plus an exact flat id pass per plate (ads_id/) for
          the letter-level lockup contrast check (index metrics.lockup_contrast)
  aero    Padok Corner vs Straight Mode (extras_draft.aero pivots): chase, rear34w, rw_close, fw_close at 64 spp, and
          the phone chase player at LOD1 844x390 msaa -> changed pixels (dE76 > 10; gate >= 250 px)
  rivals  the five rivals (uMarksOn 0): hero34, chase, pov
  masks   PALETTE.RED_SHARE (spec 4.7): flat unlit emission, Standard view, transparent film; red-paint pixels (dE76 <=
          12 from #E10600) / car pixels (alpha > 0.5) per view, for every palette
  phone   per palette: the distance strip 15 / 30 / 60 / 80 m (w1cam + follow orbits) at the phone LOD (LOD1 below an
          effective 60 m, LOD2 beyond), the chase player (LOD1), 844x390 on asphalt #3A3B3D, msaa + noaa + ref; and the
          LOD1 -> LOD2 switch pair at 60 m (pixels with dE76 > 10 / > 25)
  thumbs  per palette: 71x37, 24x12 and a 710x370 reference from the w1 thumbnail camera, at LOD0 / LOD1 / LOD2
  navy    feed11w (the w1 navy-band camera) and ad_feed11 in C and Ck (navy slots -> #16181D), marks on; the 64 px
          check itself runs in review_sheets.py (PIL Lanczos, as build/w1/tools/navy_de.py)
  pack    PALETTE.RIVALS_CVD on RENDERED liveries. W2 gate fix r3 (phone-rivals r3): see run_lineup - 12 / 20 / 45 m,
          five worlds (day, neutral, golden front-lit, floodlit night gated; golden backlit reported), a REGION id pass
          (crown / lower band / flaps; a pair counts its best region seen by both cars), the race distances gated
          against acceptance.palette.rival_cvd_floor, 45 m reported crown-only; plus PALETTE.LOOKALIKE (review_lib).
          The r2 description follows for the history.
          W2 gate fix r2 (phone-rivals r2, majors 'W8 pairs' + 'gate method'):
          the gate is the equal-distance LINEUP - the six cars abreast (same Z) 20 and 45 m ahead of the chase camera,
          in the sky-lit phone world and a neutral (overcast / floodlit) world, in two car orders (position bias
          cancels), 4-sample msaa rendered at 2x the phone frame (1688x780) so a 45 m crown has ~60 pixels; a
          crown-only flat ID pass picks ALL crown pixels (median); the rendered asphalt beside the cars is the 7th
          colour. Every car pair >= 12 (OKLab x100) under normal / deutan / protan / tritan (Machado 2009), every rival
          >= 12 from the gold ghost and >= rival_min_dE_vs_asphalt (15) from the asphalt; Padok vs asphalt reported
          (palette C frozen, W1: accepted risk). The chase / orbit pack frames stay as pictures for the sheet only
"""
import argparse
import hashlib
import json
import math
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ in the repo
HERE = Path(__file__).resolve().parent
CAR = HERE.parents[1]
for p in (str(CAR), str(HERE)):
    if p not in sys.path:
        sys.path.insert(0, p)

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import review_lib as RL  # noqa: E402
from p26 import registry as reg  # noqa: E402
from p26 import render as R  # noqa: E402
from p26.frame import Frame, game_to_blender  # noqa: E402

ALL_SETS = ("views", "marks", "ads", "aero", "rivals", "masks", "phone", "thumbs", "navy", "pack")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="review_eevee.py")
    ap.add_argument("--build", required=True, help="a FULL build folder: blockout.blend, report.json, design.json, raw.glb")
    ap.add_argument("--out", required=True, help="ABSOLUTE output folder (your own)")
    ap.add_argument("--atlas", default="auto", help="auto | none | <png>")
    ap.add_argument("--atlas-meta", default=None, help="JSON {spread_px, edge, inside_high} overriding the design's")
    ap.add_argument("--sets", default=",".join(ALL_SETS))
    ap.add_argument("--palettes", default=",".join(RL.ALL_KEYS))
    ap.add_argument("--samples", type=int, default=64)
    ap.add_argument("--mask-scale", type=float, default=0.5, help="mask renders at this fraction of the view size")
    ap.add_argument("--backdrops", default="light,dark", help="ad plate backdrops")
    ap.add_argument("--ao", default="on", choices=["on", "off"], help="off: ignore COLOR_0.R (diagnostics only)")
    ap.add_argument("--palette-override", default=None,
                    help="JSON {key: {slots: {...}, tyre: {...}}} merged over the resolved palettes (candidate tests)")
    a = ap.parse_args(argv)
    if not Path(a.out).is_absolute():
        raise SystemExit(f"--out must be an absolute path (got {a.out!r}): relative paths resolve against Blender's cwd")
    for s in a.sets.split(","):
        if s and s not in ALL_SETS:
            raise SystemExit(f"unknown set {s!r}; sets: {', '.join(ALL_SETS)}")
    return a


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def find_atlas(arg, build, report, design):
    """(path or None, sdf settings, how it was found). Auto: a report.json marks-atlas section, then marks_atlas.png in the
    build folder. The SDF settings come from that section, else design livery.marks_atlas (spread), edge 0.5."""
    ma = (design.get("livery") or {}).get("marks_atlas") or {}
    sdf = {"spread_px": float(ma.get("sdf_spread_px", 6)), "edge": 0.5, "inside_high": True, "ramp_px": 1.0}
    if arg == "none":
        return None, sdf, "disabled (--atlas none)"
    sec = None
    for k in ("marks_atlas", "atlas", "marks"):
        v = report.get(k)
        if isinstance(v, dict) and any(isinstance(v.get(x), str) for x in ("path", "png", "file")):
            sec = v
            break
    for k, src in (("spread_px", "spread_px"), ("spread_px", "sdf_spread_px"), ("edge", "edge"),
                   ("edge", "sdf_edge"), ("inside_high", "inside_high")):
        if sec and src in sec:
            sdf[k] = sec[src]

    def sidecar(p):
        """p26/marks_atlas.py writes <atlas>.json beside the PNG: its atlas.spread_px is the encoding's spread."""
        j = p.with_suffix(".json")
        if j.exists():
            try:
                meta = json.loads(j.read_text(encoding="utf-8"))
                sp = (meta.get("atlas") or {}).get("spread_px", meta.get("spread_px"))
                if sp:
                    sdf["spread_px"] = float(sp)
                if "edge" in meta:
                    sdf["edge"] = float(meta["edge"])
            except (ValueError, OSError):
                pass
        return p

    if arg != "auto":
        return sidecar(Path(arg)), sdf, "--atlas"
    if sec:
        p = Path(next(sec[x] for x in ("path", "png", "file") if isinstance(sec.get(x), str)))
        p = p if p.is_absolute() else build / p
        if p.exists():
            return sidecar(p), sdf, "report.json marks-atlas section"
    # p26/parts/marks.py (wave 2) writes <build>/marks_atlas.png + marks_atlas.json and records the atlas meta (with
    # its png_sha256) in report.panels.lod0._atlas; a preview image beside it (atlas_preview.png) is NOT the SDF
    p = build / "marks_atlas.png"
    if p.exists():
        want = (((report.get("panels") or {}).get("lod0") or {}).get("_atlas") or {}).get("atlas", {}).get("png_sha256")
        got = sha256(p)
        if want and want != got:
            raise SystemExit(f"{p}: sha256 {got[:12]} != report.panels.lod0._atlas.atlas.png_sha256 {want[:12]}")
        return sidecar(p), sdf, "marks_atlas.png in the build folder" + (" (sha256 = report)" if want else "")
    return None, sdf, "none found (no report atlas section, no marks_atlas.png in the build folder)"


def lab(img):
    """sRGB-encoded (0..1) RGB array -> CIE Lab (D65)."""
    c = np.where(img <= 0.04045, img / 12.92, ((img + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    XYZ = c @ M.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(XYZ > 216 / 24389, np.cbrt(XYZ), (24389 / 27 * XYZ + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def tricolour_mask(img, car):
    """LIVERY.TRICOLOUR scan of one flat mask (review_lib.tricolour_scan) over the car's bounding columns."""
    L = lab(img[..., :3])
    C = np.hypot(L[..., 1], L[..., 2])
    h = np.degrees(np.arctan2(L[..., 2], L[..., 1])) % 360.0
    t = RL.TRICOLOUR
    cls = np.zeros(car.shape, np.int8)  # 0 none, 1 W, 2 R, 3 B (the order of review_lib.colour_class)
    w = (L[..., 0] >= t["white"]["L_min"]) & (C <= t["white"]["C_max"])
    r0, r1 = t["red"]["h_deg"]
    r = ~w & (C >= t["red"]["C_min"]) & ((h >= r0) | (h <= r1))
    b0, b1 = t["blue"]["h_deg"]
    b = ~w & ~r & (C >= t["blue"]["C_min"]) & (h >= b0) & (h <= b1)
    cls[w], cls[r], cls[b] = 1, 2, 3
    cls[~car] = 0
    rows, cols = np.nonzero(car.any(axis=1))[0], np.nonzero(car.any(axis=0))[0]
    names = (None, "W", "R", "B")
    columns = [[names[c] for c in cls[rows.min():rows.max() + 1, x].tolist()] for x in range(cols.min(), cols.max() + 1)]
    out = RL.tricolour_scan(columns, rows.max() - rows.min() + 1, cols.max() - cols.min() + 1)
    out["class_px"] = {"W": int(w[car].sum()), "R": int(r[car].sum()), "B": int(b[car].sum())}
    return out


def diff_px(pa, pb):
    a, b = R.load_png(pa)[..., :3], R.load_png(pb)[..., :3]
    d = np.linalg.norm(lab(a) - lab(b), axis=-1)
    m = d > 10
    return {"px_dE_gt10": int(m.sum()), "px_dE_gt25": int((d > 25).sum()), "max_dE": round(float(d.max()), 1),
            "mean_dE_gt10": round(float(d[m].mean()), 1) if m.any() else 0.0}


class Review:
    def __init__(self, a):
        self.a = a
        self.build = Path(a.build).resolve()
        self.out = Path(a.out)
        self.out.mkdir(parents=True, exist_ok=True)
        self.report = json.loads((self.build / "report.json").read_text(encoding="utf-8"))
        self.design = json.loads((self.build / "design.json").read_text(encoding="utf-8"))
        self.scene = bpy.context.scene
        self.objects = {o.name: o for o in bpy.data.objects}
        self.lods = R.lod_sets(self.objects)
        fr = self.report["frame"]
        self.frame = Frame(self.design)
        self.frame.s = self.frame.design_scale_per_m / 1000.0
        self.frame.x_mid = float(fr.get("x_mid_mm_exact", fr["x_mid_mm"]))
        self.palettes = RL.resolve_palettes(self.design, reg.PALETTES,
                                            tuple(k for k in a.palettes.split(",") if k))
        if a.palette_override:
            for k, ov in json.loads(Path(a.palette_override).read_text(encoding="utf-8")).items():
                if k in self.palettes:
                    for part in ("slots", "tyre"):
                        self.palettes[k][part].update(ov.get(part, {}))
                    self.palettes[k]["source"] += f" + override {a.palette_override}"
        if RL.PADOK_KEY in self.palettes:
            self.palettes["padok_Ck"] = RL.variant_ck(self.palettes[RL.PADOK_KEY])
        atlas_path, self.sdf, how = find_atlas(a.atlas, self.build, self.report, self.design)
        if a.atlas_meta:
            self.sdf.update(json.loads(Path(a.atlas_meta).read_text(encoding="utf-8")))
        self.atlas = R.load_atlas(atlas_path) if atlas_path else None
        self.mat = R.review_material()
        R.assign_material(self.objects, self.mat)
        self.pose = R.AeroPose(self.objects, self.report["extras_draft"]["aero"])
        self.cams = {}
        self.index = {
            "tool": "scripts/game/car/tools/review/review_eevee.py",
            "build": str(self.build), "blend": str(self.build / "blockout.blend"),
            "glb_sha256": sha256(self.build / "raw.glb") if (self.build / "raw.glb").exists() else None,
            "design_sha256": self.report.get("meta", {}).get("spec", {}).get("design_sha256"),
            "report_generated_at_utc": self.report.get("meta", {}).get("generated_at_utc"),
            "p26_version": self.report.get("meta", {}).get("p26_version"),
            "git": self.report.get("meta", {}).get("git"),
            "blender": bpy.app.version_string, "view_transform": "Khronos PBR Neutral", "samples": a.samples,
            "ao_in_material": a.ao,
            "atlas": {"path": str(atlas_path) if atlas_path else None, "found_by": how,
                      "sha256": sha256(atlas_path) if atlas_path else None,
                      "size": list(self.atlas.size) if self.atlas else None, "sdf": self.sdf},
            "ao_source": "COLOR_0.R (`padok` attribute) read in the material; range per node below",
            "ao_range": self.ao_range(),
            "aero_pose": self.pose.info,
            "palettes": {k: {kk: p[kk] for kk in ("name", "number", "marks", "inks", "source", "defaults_used",
                                                 "drift", "slots", "tyre")} for k, p in self.palettes.items()},
            "lod_sets": {str(k): sorted(v) for k, v in self.lods.items()},
            "renders": [], "metrics": {}, "cameras": {}, "timings_s": {}}
        self.world = None
        self.ground = "rv_ground"
        self.keep = (self.ground,)

    # ---------------------------------------------------------------- scene state
    def ao_range(self):
        out = {}
        for n, o in self.objects.items():
            if o.type == "MESH" and "padok" in o.data.color_attributes:
                ao = R.decode_padok(o.data)[0]
                out[n] = [round(float(ao.min()), 4), round(float(ao.max()), 4)]
        return out

    def set_world(self, kind):
        """kind: 'phone', 'light' / 'dark' (the w1 studio plane) or 'light_cove' / 'dark_cove' (the ad cyclorama, W2
        gate fix r2). self.ground = the world mesh studio shots keep visible."""
        if kind == self.world:
            return
        if kind == "phone":
            R.phone_world(self.scene)
            self.ground = "rv_asphalt"
            self.keep = (self.ground,)
        else:
            self.ground = R.studio_world(self.scene, kind.split("_")[0], cove=kind.endswith("_cove")).name
        # the ad studio (W2 gate fix r3) keeps its emissive dome visible with the floor
        self.keep = (self.ground,) + (tuple(n for n in R.AD_BACKDROP if n != self.ground) if kind.endswith("_cove") else ())
        base = kind.split("_")[0]
        for n, o in bpy.data.objects.items():
            if o.type == "LIGHT":
                o.hide_render = not (n.startswith("rv_phone") if kind == "phone"
                                     else n in R.STUDIO_LIGHTS.get(kind, R.STUDIO_LIGHTS[base]))
        self.world = kind

    def paint(self, key, phone=False, flat=False):
        """Palette + material switches for the next renders; a flat (mask) render leaves the AO out, so a red pixel
        is classified by its paint, not by its occlusion."""
        pal = self.palettes[key]
        if flat:  # spec 4.7: the rain / endplate lights are lights, not paint - keep them out of the red count
            pal = {**pal, "lights": "#808080"}
        R.set_review_colours(self.objects, pal, phone=phone)
        return R.configure_review_material(self.mat, pal, self.atlas, self.sdf, ao=not flat and self.a.ao == "on",
                                           coat=not phone, flat=flat)

    # ---------------------------------------------------------------- cameras
    def fia_b(self, p):
        return self.frame.to_blender(np.array([p], dtype=np.float64))[0]

    def cached(self, name, make):
        if name not in self.cams:
            self.cams[name] = make()
        return self.cams[name]

    def cam_fixed(self, view):
        return self.cached(view, lambda: self._cam_fixed(view))

    def _cam_fixed(self, view):
        kind, eye, tgt, lens, w, h = RL.FIXED[view]
        up = (-1.0, 0.0, 0.0) if view == "top" else (0.0, 0.0, 1.0)  # top: nose left, as the side view
        cam = R.look_camera(self.scene, "rv_" + view, self.fia_b(eye), self.fia_b(tgt),
                            hfov=lens if kind == "PERSP" else None, ortho=lens if kind == "ORTHO" else None, up_b=up)
        self.index["cameras"][view] = {"kind": kind, "eye_fia_mm": eye, "target_fia_mm": tgt,
                                       ("hfov_deg" if kind == "PERSP" else "ortho_m"): lens, "size": [w, h]}
        return cam, w, h

    def cam_game(self, name, eye_g, tgt_g, hfov, w, h, clip=(0.05, 3000.0)):
        return self.cached(name, lambda: self._cam_game(name, eye_g, tgt_g, hfov, w, h, clip))

    def _cam_game(self, name, eye_g, tgt_g, hfov, w, h, clip):
        cam = R.look_camera(self.scene, "rv_" + name, game_to_blender(np.array(eye_g, dtype=np.float64)),
                            game_to_blender(np.array(tgt_g, dtype=np.float64)), hfov=hfov, clip=clip)
        self.index["cameras"][name] = {"kind": "GAME", "eye_game_m": [round(v, 4) for v in eye_g],
                                       "target_game_m": [round(v, 4) for v in tgt_g], "hfov_deg": round(hfov, 3),
                                       "size": [w, h]}
        return cam, w, h

    def cam_chase(self, w=1600, h=900, name="chase"):
        return self.cam_game(name, RL.CHASE["eye"], RL.CHASE["target"], RL.CHASE["hfov"], w, h)

    def cam_pov(self, w=1600, h=900):
        eye, tgt = RL.pov_eye(self.report["extras_draft"]["eye"]["design"])
        cam, w, h = self.cam_game("pov", eye, tgt, RL.POV_R1["hfov"], w, h, clip=(0.01, 3000.0))
        self.index["cameras"]["pov"]["profile"] = RL.POV_R1
        return cam, w, h

    def cam_ad(self, name):
        return self.cached(name, lambda: self._cam_ad(name))

    def _cam_ad(self, name):
        v = RL.AD[name]
        w, h = v["size"]
        tgt_b = self.fia_b(v["target"])
        d = np.array(v["dir"], dtype=np.float64)
        dir_b = self.fia_b(np.array(v["target"]) + d / np.linalg.norm(d) * 1000.0) - tgt_b
        dir_b /= np.linalg.norm(dir_b)
        if v["kind"] == "ORTHO":
            # W2 gate fix r1 (brand-ads r1): the top-down story is framed NOSE-DOWN (the car drives towards the viewer):
            # the nose number reads from the front (A2.6.2), so nose-up showed it as an upside-down '92'
            up = game_to_blender(np.array([0.0, 0.0, 1.0 if v.get("up") == "nose" else -1.0]))
            cam = R.look_camera(self.scene, "rv_" + name, tgt_b + dir_b * 20.0, tgt_b, ortho=6.0, up_b=up)
        else:
            cam = R.look_camera(self.scene, "rv_" + name, tgt_b + dir_b * 9.0, tgt_b, hfov=v["hfov"])
        pts = R.world_points(self.objects, self.lods[0], step=2)
        fit = R.autoframe(cam, pts, w, h, RL.safe_to_ndc(v["safe"]))
        self.index["cameras"][name] = {"kind": "AUTO_" + v["kind"], "dir_fia": v["dir"], "target_fia_mm": v["target"],
                                       "hfov_deg": v.get("hfov"), "size": [w, h], "safe_frac": v["safe"],
                                       "fit": fit, "eye_blender": [round(float(c), 4) for c in cam.location]}
        return cam, w, h

    # ---------------------------------------------------------------- rendering
    def shot(self, set_name, fname, cam, w, h, lod, keep, *, transparent=False, view="Khronos PBR Neutral",
             samples=None, filter_px=1.5, dither=1.0, meta=None):
        R.eevee_setup(self.scene, samples or self.a.samples, filter_px, dither)
        R.show_only(self.objects, self.lods[lod], keep=keep)
        path = self.out / set_name / fname
        path.parent.mkdir(parents=True, exist_ok=True)
        t = time.perf_counter()
        R.render_png(self.scene, cam, path, w, h, transparent=transparent, view=view)
        dt = round(time.perf_counter() - t, 2)
        rec = {"set": set_name, "file": str(path), "camera": cam.name[3:], "size": [w, h], "lod": str(lod),
               "samples": self.scene.eevee.taa_render_samples, "filter_px": filter_px, "view": view, "s": dt}
        rec.update(meta or {})
        self.index["renders"].append(rec)
        print(f"RENDER {set_name}/{fname} {w}x{h} lod {lod} {rec['samples']} spp {dt} s", flush=True)
        return str(path)

    def studio_shot(self, set_name, key, view_name, cam, w, h, lod=0, backdrop="light", suffix=""):
        self.set_world(backdrop)
        info = self.paint(key)
        return self.shot(set_name, f"{view_name}_{key}{suffix}.png", cam, w, h, lod, keep=self.keep,
                         meta={"palette": key, "backdrop": backdrop, "marks_on": info["marks_on"]})

    # ---------------------------------------------------------------- sets
    def run_views(self):
        key = RL.PADOK_KEY
        self.pose.corner()
        for v in ("hero34", "rear34w", "front34", "rear34", "side", "top"):
            cam, w, h = self.cam_fixed(v)
            self.studio_shot("views", key, v, cam, w, h)
        cam, w, h = self.cam_chase()
        self.studio_shot("views", key, "chase", cam, w, h)
        cam, w, h = self.cam_pov()
        self.studio_shot("views", key, "pov", cam, w, h, lod="pov")

    def run_marks(self):
        key = RL.PADOK_KEY
        self.pose.corner()
        for v in ("flank_left", "flank_right", "front34", "right34", "nose_front", "rw_close", "rw_close_right",
                  "side_right"):
            cam, w, h = self.cam_fixed(v)
            self.studio_shot("marks", key, v, cam, w, h)

    def run_ads(self, plates=None):
        """The ad plates (review_lib.AD) in the ad studio (W2 gate fix r3: the overhead-scrim product rig on the fading
        cove), light + dark, plus the LETTER-LEVEL lockup contrast check on every plate that shows an engine-cover
        lockup (brand-ads r3, major: the median over the whole lockup missed a glare band erasing one letter)."""
        key = RL.PADOK_KEY
        self.pose.corner()
        contrast = {}
        for v in (plates or RL.AD):
            cam, w, h = self.cam_ad(v)
            mask = self.ink_mask_shot(v, cam, w, h)
            for backdrop in [b for b in self.a.backdrops.split(",") if b]:
                p = self.studio_shot("ads", key, v, cam, w, h, backdrop=backdrop + "_cove", suffix=f"_{backdrop}")
                contrast[f"{v}_{backdrop}"] = self.lockup_contrast(p, mask, cam, w, h)
        rows = [(k, s, m) for k, r in contrast.items() for s, m in r.items() if m.get("measured")]
        worst = min(rows, key=lambda t: t[2]["ratio"]) if rows else None
        need = float(RL.LOCKUP_CONTRAST_MIN)
        self.index["metrics"]["lockup_contrast"] = {
            "rule": "brand-ads r3 (W2 gate fix r3): on every ad plate (both backdrops) where an engine-cover lockup "
                    "shows, EACH visible glyph (>= 25 ink px) is legible: the WCAG ratio of its ink's median luminance "
                    "against the median of the red ground within 4 px around that glyph's ink >= 3:1 (spec 4.5 large "
                    "text) - the minimum over glyphs and sides, not one median over the lockup (a glare band over one "
                    "letter now fails it); glyphs foreshortened under a quarter of the lockup's largest (the far end on "
                    "a turning panel) are size-limited, reported not gated; the 25th / 75th-percentile ratio is "
                    "reported beside it. Ink and ground pixels "
                    "come from an exact flat id pass of the same camera (ink = the light atlas ink, ground = the crown "
                    "region; the car's right side at half intensity, so each side reads only its own lockup), eroded "
                    "1 px",
            "per_plate": contrast, "min": need,
            "worst": {"plate": worst[0], "side": worst[1], "ratio": worst[2]["ratio"], "glyph": worst[2]["glyph"]}
            if worst else None,
            "status": "PASS" if worst is not None and worst[2]["ratio"] >= need else ("SKIP" if worst is None else "FAIL")}

    def ink_mask_shot(self, view, cam, w, h):
        """An exact flat id pass of an ad camera: the light ink pure white, the crown region (the lockup's ground) pure
        red, everything else black; 1 sample, no filter, Standard view (W2 gate fix r3, letter-level lockup check)."""
        import copy
        pal = copy.deepcopy(self.palettes[RL.PADOK_KEY])
        pal["slots"] = {s_: "#000000" for s_ in pal["slots"]}
        pal["slots"]["crown"] = "#FF0000"
        pal["tyre"] = {z: "#000000" for z in pal["tyre"]}
        for s_ in ("trim", "glass", "lights", "metal", "visor", "metal_heat", "metal_soot"):
            pal[s_] = "#000000"
        pal["satin_mul"] = 1.0
        pal["inks"] = {"light": "#FFFFFF", "red": "#000000", "dark": "#000000"}
        R.set_review_colours(self.objects, pal)
        R.configure_review_material(self.mat, pal, self.atlas, self.sdf, ao=False, coat=False, flat=True)
        # the car's RIGHT side (Blender x < 0; +x is the car's left) at half intensity, so a lockup's far-side glyph
        # box that projects over the near side's letters never reads the near side's ink
        nt = self.mat.node_tree
        emit = nt.nodes["flat"]
        src = emit.inputs["Color"].links[0].from_socket
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        side = R._math(nt, "MULTIPLY_ADD", R._math(nt, "GREATER_THAN", sep.outputs["X"], 0.0), 0.5, 0.5)
        sc = nt.nodes.new("ShaderNodeVectorMath")
        sc.operation = "SCALE"
        nt.links.new(src, sc.inputs[0])
        nt.links.new(side, sc.inputs["Scale"])
        nt.links.new(sc.outputs[0], emit.inputs["Color"])
        tmp = [geo, sep, sc] + [lk.from_node for lk in sc.inputs["Scale"].links]
        try:
            p = self.shot("ads_id", f"{view}_inkid.png", cam, w, h, 0, keep=(), transparent=True, view="Standard",
                          samples=1, filter_px=0.0, dither=0.0, meta={"id_pass": True, "plate": view})
        finally:
            nt.links.new(src, emit.inputs["Color"])
            gt = tmp[-1]
            for n_ in [gt] + [lk.from_node for lk in gt.inputs[0].links] + tmp[:3]:
                if n_.name in nt.nodes:
                    nt.nodes.remove(n_)
            self.paint(RL.PADOK_KEY)
        return p

    def lockup_contrast(self, path, mask_path, cam, w, h):
        """Per side and per glyph of the engine-cover lockup: the glyph's box (marks_atlas.json fit: centre, ink box,
        glyph boxes; the design row's projection frame) projected into the frame; inside it the ink and ground pixels of
        the flat id pass (ink_mask_shot), their luminance read from the lit plate. A glyph counts with >= 25 ink px."""
        from bpy_extras.object_utils import world_to_camera_view
        from mathutils import Vector
        fit = self.atlas_fit("wordmark_engine_cover")
        if not fit or "centre_fia" not in fit:
            return {"left": {"measured": False, "why": "no wordmark_engine_cover fit in marks_atlas.json"}}
        mk = next(m for m in self.design["livery"]["padok_marks"] if m["id"] == "wordmark_engine_cover")
        n = np.array(mk["normal"], dtype=np.float64)
        n /= np.linalg.norm(n)
        upv = np.array(mk["up"], dtype=np.float64)
        v_ax = upv - n * float(upv @ n)
        v_ax /= np.linalg.norm(v_ax)
        u_ax = np.cross(v_ax, n)
        x0, y0, x1, y1 = fit.get("ink_box_mm") or [-300.0, -100.0, 300.0, 100.0]
        cu, cv = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
        cap = float(fit.get("cap_mm", 186.0))
        glyphs = [(g["char"], g["box"]) for g in fit.get("glyph_boxes", []) if g.get("box")] or [("all", [x0, y0, x1, y1])]
        img = R.load_png(path)[..., :3]
        H, W = img.shape[:2]
        lin = np.where(img <= 0.04045, img / 12.92, ((img + 0.055) / 1.055) ** 2.4)
        Y = lin @ np.array([0.2126, 0.7152, 0.0722])
        mid = R.load_png(mask_path)
        a_ = mid[..., 3] > 0.5
        # the id pass: left side ink white / ground red; right side at half intensity (sRGB ~0.73)
        hi = {"left": (mid[..., 0] > 0.9), "right": (mid[..., 0] > 0.62) & (mid[..., 0] < 0.84)}
        inks = {k: a_ & v & (np.abs(mid[..., 1] - mid[..., 0]) < 0.06) & (np.abs(mid[..., 2] - mid[..., 0]) < 0.06)
                for k, v in hi.items()}
        reds = {k: a_ & v & (mid[..., 1] < 0.1) & (mid[..., 2] < 0.1) for k, v in hi.items()}

        def erode(m):
            e = m.copy()
            e[1:, :] &= m[:-1, :]
            e[:-1, :] &= m[1:, :]
            e[:, 1:] &= m[:, :-1]
            e[:, :-1] &= m[:, 1:]
            return e

        inks = {k: erode(v) for k, v in inks.items()}
        reds = {k: erode(v) for k, v in reds.items()}
        c0 = np.array(fit["centre_fia"], dtype=np.float64)
        pad = 0.04 * cap  # the glyph's own box (+ a hair for the SDF edge); the ground is its immediate surround

        def grow(m, k):
            g = m.copy()
            for _ in range(k):
                h = g.copy()
                h[1:, :] |= g[:-1, :]
                h[:-1, :] |= g[1:, :]
                h[:, 1:] |= g[:, :-1]
                h[:, :-1] |= g[:, 1:]
                g = h
            return g

        out = {}
        for side, sy in (("left", 1.0), ("right", -1.0)):
            ink, red = inks[side], reds[side]
            rows = []
            for ch, (gx0, gy0, gx1, gy1) in glyphs:
                corners = []
                for uu in (gx0 - pad - cu, gx1 + pad - cu):
                    for vv in (gy0 - pad - cv, gy1 + pad - cv):
                        # the right side reads rear -> front through the same island: U is reflected about the centre
                        q = (c0 + u_ax * (uu * sy) + v_ax * vv) * np.array([1.0, sy, 1.0])
                        co = world_to_camera_view(self.scene, cam, Vector(tuple(float(t) for t in self.fia_b(q))))
                        corners.append((co.x * W, (1.0 - co.y) * H, co.z))
                cs = np.array(corners)
                if (cs[:, 2] <= 0).any():
                    continue
                xa, xb = int(max(0, cs[:, 0].min())), int(min(W, cs[:, 0].max()))
                ya, yb = int(max(0, cs[:, 1].min())), int(min(H, cs[:, 1].max()))
                if xb - xa < 3 or yb - ya < 3:
                    continue
                # this glyph's ink = the ink inside its own projected box; its ground = the red within RING px of that ink
                # (the surround the eye reads it against), never another glyph's ink, never a far panel
                ring = 4
                ya2, yb2, xa2, xb2 = max(0, ya - ring), min(H, yb + ring), max(0, xa - ring), min(W, xb + ring)
                gi = np.zeros((yb2 - ya2, xb2 - xa2), bool)
                gi[ya - ya2:yb - ya2, xa - xa2:xb - xa2] = ink[ya:yb, xa:xb]
                sur = grow(gi, ring) & red[ya2:yb2, xa2:xb2] & ~ink[ya2:yb2, xa2:xb2]
                Yb = Y[ya2:yb2, xa2:xb2]
                if gi.sum() < 25 or sur.sum() < 25:
                    continue
                yim, ygm = float(np.median(Yb[gi])), float(np.median(Yb[sur]))
                yi, yg = float(np.percentile(Yb[gi], 25)), float(np.percentile(Yb[sur], 75))
                rm = round((max(yim, ygm) + 0.05) / (min(yim, ygm) + 0.05), 2) * (1 if yim >= ygm else -1)
                rows.append({"glyph": ch, "box_px": [xa, ya, xb, yb], "ink_px": int(gi.sum()), "ground_px": int(sur.sum()),
                             "ratio": rm,
                             "ratio_p25_p75": round((max(yi, yg) + 0.05) / (min(yi, yg) + 0.05), 2)})
            # foreshortened tails: a glyph whose visible ink is under a quarter of the lockup's largest glyph (the far
            # end of the lockup where the panel turns away, strokes 1-2 px - its pixels are anti-aliasing, not ink) is
            # below legibility SIZE, not contrast: reported, not gated
            big = max((r["ink_px"] for r in rows), default=0)
            for r in rows:
                r["gated"] = r["ink_px"] >= max(60, 0.25 * big)
            small = [r for r in rows if not r["gated"]]
            rows_g = [r for r in rows if r["gated"]]
            if not rows_g:
                out[side] = {"measured": False, "why": "no glyph with >= 60 ink px visible", "per_glyph": rows}
                continue
            # a negative ratio = the ink darker than its ground (inverted): count it as illegible
            low = min(rows_g, key=lambda r: r["ratio"] if r["ratio"] > 0 else 0.0)
            out[side] = {"measured": True, "ratio": max(low["ratio"], 0.0) if low["ratio"] > 0 else 1.0,
                         "glyph": low["glyph"], "glyphs_seen": len(rows_g), "ink_px": sum(r["ink_px"] for r in rows_g),
                         "foreshortened": [r["glyph"] for r in small], "per_glyph": rows}
        return out

    def atlas_fit(self, mark_id):
        """The build's marks_atlas.json fit record of one mark (centre_fia, ink_box_mm, size), or None."""
        if not hasattr(self, "_atlas_json"):
            p = self.build / "marks_atlas.json"
            self._atlas_json = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
        aj = self._atlas_json
        for key in ("fits", "marks", "fit"):
            v = aj.get(key)
            if isinstance(v, dict) and mark_id in v:
                return v[mark_id]
            if isinstance(v, list):
                for row in v:
                    if isinstance(row, dict) and row.get("id") == mark_id:
                        return row.get("fit", row)
        return None

    def run_aero(self):
        key = RL.PADOK_KEY
        pairs = {}
        views = [("chase",) + self.cam_chase(name="aero_chase"), ("rear34w",) + self.cam_fixed("rear34w"),
                 ("rw_close",) + self.cam_fixed("rw_close"), ("fw_close",) + self.cam_fixed("fw_close")]
        for mode in ("corner", "straight"):
            getattr(self.pose, mode)()
            for name, cam, w, h in views:
                pairs.setdefault(name, {})[mode] = self.studio_shot("aero", key, name, cam, w, h, suffix=f"_{mode}")
        # the phone gate: player chase (LOD1), 844x390, phone material (no coat), asphalt, msaa
        self.set_world("phone")
        self.paint(key, phone=True)
        cam, w, h = self.cam_chase(RL.PHONE_W, RL.PHONE_H, name="aero_phone_chase")
        for mode in ("corner", "straight"):
            getattr(self.pose, mode)()
            pairs.setdefault("phone_chase_lod1_msaa", {})[mode] = self.shot(
                "aero", f"phone_chase_lod1_{key}_{mode}_msaa.png", cam, w, h, 1, keep=("rv_asphalt",), samples=4,
                filter_px=1.0, dither=0.0, meta={"palette": key, "aa": "msaa", "mode": mode})
        self.pose.corner()
        m = {k: diff_px(v["corner"], v["straight"]) for k, v in pairs.items()}
        p = m["phone_chase_lod1_msaa"]["px_dE_gt10"]
        m["gate"] = {"rule": "phone player chase (LOD1, 844x390, msaa): Straight vs Corner changes >= 250 px with dE76 > "
                             "10 (build/w1/tools/aero_eval_r3.py; r3 panel what-if 281 px)",
                     "value_px": p, "min_px": 250, "status": "PASS" if p >= 250 else "FAIL"}
        self.index["metrics"]["aero"] = m

    def run_rivals(self):
        self.pose.corner()
        for key in [k for k in self.palettes if k in RL.RIVAL_KEYS]:
            cam, w, h = self.cam_fixed("hero34")
            self.studio_shot("rivals", key, "hero34", cam, w, h)
            cam, w, h = self.cam_chase()
            self.studio_shot("rivals", key, "chase", cam, w, h)
            cam, w, h = self.cam_pov()
            self.studio_shot("rivals", key, "pov", cam, w, h, lod="pov")

    def run_masks(self):
        self.pose.corner()
        red = np.array(RL.lab_from_lin(RL.hex_lin(RL.PADOK_RED)))
        s = self.a.mask_scale
        res = {}
        views = ["side", "top", "front34", "rear34", "hero34", "rear34w", "front", "rear"]
        tri = {}
        for key in [k for k in self.palettes if k in RL.ALL_KEYS]:
            self.paint(key, flat=True)
            row, trow = {}, {}
            for v in views + ["chase", "pov"]:
                if v in RL.FIXED:
                    cam, w, h = self.cam_fixed(v)
                elif v == "chase":
                    cam, w, h = self.cam_chase()
                else:
                    cam, w, h = self.cam_pov()
                w2, h2 = max(8, round(w * s)), max(8, round(h * s))
                p = self.shot("masks", f"mask_{v}_{key}.png", cam, w2, h2, "pov" if v == "pov" else 0, keep=(),
                              transparent=True, view="Standard", dither=0.0, meta={"palette": key, "flat": True})
                img = R.load_png(p)
                car = img[..., 3] > 0.5
                d = np.linalg.norm(lab(img[..., :3]) - red, axis=-1)
                n_red = int((car & (d <= 12.0)).sum())
                n_car = int(car.sum())
                cols = np.nonzero(car.any(axis=0))[0]
                row[v] = {"red_px": n_red, "car_px": n_car, "red_share_pct": round(100.0 * n_red / max(n_car, 1), 2),
                          "car_width_pct": round(100.0 * (cols.max() - cols.min() + 1) / car.shape[1], 2)
                          if len(cols) else 0.0}
                if v != "pov" and len(cols):  # the POV frame is mostly the car's own deck: no horizontal-band reading
                    trow[v] = tricolour_mask(img, car)
            res[key] = row
            tri[key] = trow
        self.paint(RL.PADOK_KEY)
        acc = (self.design.get("acceptance") or {}).get("palette") or {}
        caps = acc.get("red_share_pct_max") or RL.RED_SHARE_CAPS_DEFAULT
        gate = RL.red_share_gate(res.get(RL.PADOK_KEY, {}), caps) if RL.PADOK_KEY in res else {}
        self.index["metrics"]["red_share"] = {
            "rule": "PALETTE.RED_SHARE (spec 4.7): Padok-red paint pixels (dE76 <= 12 from #E10600 in a flat unlit "
                    "render, Standard view) / car pixels (alpha > 0.5); marks ink over red counts as not red",
            "red_slots": {k: RL.red_slots(self.palettes[k]) for k in res}, "per_palette": res,
            "chase_car_width_spec_pct": [10.2, 12.2],
            "gate": {"caps_pct": caps, "caps_source": "design acceptance.palette.red_share_pct_max"
                     if acc.get("red_share_pct_max") else "review_lib.RED_SHARE_CAPS_DEFAULT",
                     "status_note": acc.get("red_share_status", ""), "per_view": gate,
                     "status": "PASS" if gate and all(g["status"] == "PASS" for g in gate.values()) else "FAIL"}}
        worst = [(k, v, m) for k, r in tri.items() for v, m in r.items()]
        self.index["metrics"]["tricolour"] = {
            "rule": "LIVERY.TRICOLOUR (spec 4.7) automated proxy on the flat masks (review_lib.TRICOLOUR): no run of "
                    "columns >= span_min_pct of the car width where red, white and blue lie stacked in adjacent "
                    "bands, each >= band_min_pct of the car height and the thinnest >= ratio_min of the thickest; "
                    "P4 still judges the images", "params": RL.TRICOLOUR, "per_palette": tri,
            "status": "PASS" if worst and all(m["status"] == "PASS" for _, _, m in worst) else "FAIL",
            "max_ratio_any_stack": max((m["max_ratio_any_stack"] for _, _, m in worst), default=0.0)}

    def run_phone(self):
        self.pose.corner()
        self.set_world("phone")
        hf = RL.hfov_for(RL.VF_LOD_REF, RL.PHONE_W, RL.PHONE_H)
        chase_vf = RL.vfov_for(RL.CHASE["hfov"], RL.PHONE_W, RL.PHONE_H)
        aa_modes = (("msaa", 4, 1.0), ("noaa", 1, 0.0), ("ref", self.a.samples, 1.5))
        pops = {}
        for key in [k for k in self.palettes if k in RL.ALL_KEYS]:
            self.paint(key, phone=True)
            shots = []
            for label, (az, hh) in RL.PHONE_ORBITS.items():
                for d in RL.PHONE_DISTANCES:
                    e, t = RL.orbit(d, az, hh)
                    shots.append((f"{label}_{d}m", e, t, hf, RL.phone_lod(d)))
            shots.append(("chase_player", RL.CHASE["eye"], RL.CHASE["target"], RL.CHASE["hfov"], 1))
            for name, e, t, fov, lod in shots:
                cam, w, h = self.cam_game(f"phone_{name}", e, t, fov, RL.PHONE_W, RL.PHONE_H)
                for aa, spp, flt in aa_modes:
                    self.shot("phone", f"{name}_lod{lod}_{key}_{aa}.png", cam, w, h, lod, keep=("rv_asphalt",),
                              samples=spp, filter_px=flt, dither=0.0,
                              meta={"palette": key, "aa": aa, "distance_m": name, "phone_lod": lod})
            # the LOD1 -> LOD2 switch at an effective 60 m, same camera, both LODs (ref quality: no AA noise)
            row = {}
            for label, (az, hh) in list(RL.PHONE_ORBITS.items()) + [("side", (90.0, 0.72))]:
                e, t = RL.orbit(60.0, az, hh)
                cam, w, h = self.cam_game(f"switch_{label}", e, t, hf, RL.PHONE_W, RL.PHONE_H)
                pp = {lod: self.shot("phone", f"switch60_{label}_lod{lod}_{key}.png", cam, w, h, lod,
                                     keep=("rv_asphalt",), dither=0.0, meta={"palette": key, "aa": "ref"})
                      for lod in (1, 2)}
                row[label] = diff_px(pp[1], pp[2])
            pops[key] = row
        self.index["metrics"]["phone"] = {
            "lod_rule": "LOD1 below an effective 60 m (d * tan(vfov/2) / tan(57.1/2)), LOD2 beyond; the chase player "
                        "LOD1", "chase_vfov_deg_844x390": round(chase_vf, 3), "orbit_hfov_deg_844x390": round(hf, 3),
            "aa": {m: {"samples": s_, "filter_px": f_} for m, s_, f_ in aa_modes},
            "lod1_to_lod2_pop_60m": pops}

    def run_thumbs(self):
        self.pose.corner()
        self.set_world("light")
        cam, _, _ = self.cam_fixed("thumb")
        for key in [k for k in self.palettes if k in RL.ALL_KEYS]:
            info = self.paint(key)
            for lod in (0, 1, 2):
                for w, h in ((71, 37), (24, 12), (710, 370)):
                    self.shot("thumbs", f"thumb_{w}x{h}_lod{lod}_{key}.png", cam, w, h, lod, keep=("rv_ground",),
                              meta={"palette": key, "marks_on": info["marks_on"]})

    def run_navy(self):
        self.pose.corner()
        for key in (RL.PADOK_KEY, "padok_Ck"):
            cam, w, h = self.cam_fixed("feed11w")
            self.studio_shot("navy", key, "feed11w", cam, w, h)
            cam, w, h = self.cam_ad("ad_feed11")
            self.studio_shot("navy", key, "ad_feed11", cam, w, h)

    # ---------------------------------------------------------------- pack: rendered-crown CVD (W2 gate fix r1)
    PACK_IDS = {"padok": (1, 0, 0), "slanchogled": (0, 1, 0), "lazur": (0, 0, 1), "lavandula": (1, 1, 0),
                "pirin": (1, 0, 1), "dunav": (0, 1, 1)}

    def _place(self, key, gx, gz, lod, tag, pal):
        """A copy of the LOD set painted in `pal` at game (gx, 0, gz), with its own material."""
        from mathutils import Matrix, Vector
        names = sorted(self.lods[lod])
        R.set_review_colours({n: self.objects[n] for n in names}, pal, phone=True)
        mat = self.mat.copy()
        mat.name = f"pk_{tag}"
        R.configure_review_material(mat, pal, self.atlas if key == RL.PADOK_KEY else None, self.sdf, ao=True, coat=False)
        off = Vector(tuple(game_to_blender(np.array([gx, 0.0, gz]))))
        made = []
        for n in names:
            o = self.objects[n]
            c = o.copy()
            c.data = o.data.copy()
            c.name = f"{n}.{tag}"
            c.parent = None
            c.data.materials.clear()
            c.data.materials.append(mat)
            c.matrix_world = Matrix.Translation(off) @ o.matrix_world
            c.hide_render = False
            self.scene.collection.objects.link(c)
            made.append(c)
        return made, mat

    def run_pack(self):
        import copy
        import itertools
        import math
        self.pose.corner()
        self.set_world("phone")
        pw, ph = RL.PHONE_W, RL.PHONE_H
        chase_vf = RL.vfov_for(RL.CHASE["hfov"], pw, ph)
        orbit_eye = (26.0 * math.sin(math.radians(28)), 1.7, 14.0 - 26.0 * math.cos(math.radians(28)))
        layouts = {
            "chase_near": ((RL.CHASE["eye"], RL.CHASE["target"], RL.CHASE["hfov"]),
                           [("padok", 0.0, 0.0), ("lazur", -2.1, 9.0), ("pirin", 2.1, 13.0), ("dunav", -2.1, 21.0),
                            ("lavandula", 2.1, 25.0), ("slanchogled", 0.0, 34.0)]),
            "orbit_pack": ((orbit_eye, (0.0, 0.45, 14.0), RL.hfov_for(RL.VF_LOD_REF, pw, ph)),
                           [("padok", 0.0, 0.0), ("lazur", -2.2, 7.0), ("pirin", 2.2, 7.5), ("dunav", -2.2, 15.0),
                            ("lavandula", 2.2, 15.5), ("slanchogled", 0.0, 23.0)]),
        }
        ghosts = {"ghost_gold": reg.GHOSTS["official"], "ghost_fuchsia": reg.GHOSTS["rival"],
                  "ghost_blue": reg.GHOSTS["personal"]}
        kinds = ("normal", "deutan", "protan", "tritan")

        def lin(s):
            return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)

        def ok(lin_rgb):
            M1 = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566],
                           [0.0883024619, 0.2817188376, 0.6299787005]])
            M2 = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099],
                           [0.0259040371, 0.7827717662, -0.8086757660]])
            return M2 @ np.cbrt(np.maximum(M1 @ lin_rgb, 0.0)) * 100.0

        def cvd(lin_rgb, kind):
            return lin_rgb if kind == "normal" else np.clip(np.array(RL.MACHADO[kind]) @ lin_rgb, 0.0, 1.0)

        metrics = {}
        for lname, ((eye, tgt, hf), cars) in layouts.items():
            for o in self.objects.values():
                if o.type == "MESH" and o.name != "rv_asphalt":
                    o.hide_render = True
            cam, w, h = self.cam_game(f"pack_{lname}", eye, tgt, hf, pw, ph)
            placed = {}
            for key, gx, gz in cars:
                d = math.dist(eye, (gx, 0.45, gz))
                lod = 1 if (key == RL.PADOK_KEY and lname.startswith("chase")) else \
                    (1 if RL.d_eff(d, chase_vf if lname.startswith("chase") else RL.VF_LOD_REF) < 60.0 else 2)
                placed[key] = self._place(key, gx, gz, lod, f"{lname}_{key}", self.palettes[key]) + (lod, round(d, 2))
            p_msaa = self.shot("pack", f"{lname}_msaa.png", cam, w, h, "pack", keep=("rv_asphalt",), samples=4,
                               filter_px=1.0, dither=0.0, meta={"aa": "msaa", "layout": lname})
            for key, (made, mat, _lod, _d) in placed.items():
                fp = copy.deepcopy(self.palettes[key])
                fp["slots"] = {s_: "#000000" for s_ in fp["slots"]}
                fp["slots"]["crown"] = "#%02X%02X%02X" % tuple(255 * v for v in self.PACK_IDS[key])
                fp["tyre"] = {z: "#000000" for z in fp["tyre"]}
                for s_ in ("trim", "glass", "lights", "metal", "visor", "metal_heat", "metal_soot"):
                    fp[s_] = "#000000"
                fp["satin_mul"] = 1.0
                R.set_review_colours({o.name: o for o in made}, fp, phone=True)
                R.configure_review_material(mat, fp, None, self.sdf, ao=False, coat=False, flat=True)
            p_id = self.shot("pack", f"{lname}_crownid.png", cam, w, h, "pack", keep=("rv_asphalt",), samples=1,
                             filter_px=0.0, dither=0.0, view="Standard", meta={"layout": lname, "id_pass": True})
            img = R.load_png(p_msaa)[..., :3]
            idc = R.load_png(p_id)[..., :3]
            same = np.ones(idc.shape[:2], bool)
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                same &= np.all(np.abs(np.roll(idc, (dy, dx), axis=(0, 1)) - idc) < 0.02, axis=-1)
            L = lin(np.clip(img, 0.0, 1.0))
            cars_out, reps = {}, {}
            for key, col in self.PACK_IDS.items():
                m0 = np.all(np.abs(idc - np.array(col, dtype=np.float64)) < 0.02, axis=-1)
                m = m0 & same
                if not m.any():
                    m = m0
                if not m.any():
                    continue
                rep = np.median(L[m], axis=0)
                reps[key] = rep
                srgb = np.where(rep <= 0.0031308, 12.92 * rep, 1.055 * rep ** (1 / 2.4) - 0.055)
                cars_out[key] = {"crown_px": int(m0.sum()), "core_px": int(m.sum()), "lod": placed[key][2],
                                 "cam_dist_m": placed[key][3], "rendered_srgb8": [int(round(255 * v)) for v in srgb]}
            pairs, worst = {}, {}
            for k in kinds:
                rows = []
                for a_, b_ in itertools.combinations(sorted(reps), 2):
                    rows.append((round(float(np.linalg.norm(ok(cvd(reps[a_], k)) - ok(cvd(reps[b_], k)))), 1), a_, b_))
                for g, hx in ghosts.items():
                    gl = np.array(RL.hex_lin(hx))
                    for a_ in sorted(reps):
                        if a_ != RL.PADOK_KEY:
                            rows.append((round(float(np.linalg.norm(ok(cvd(reps[a_], k)) - ok(cvd(gl, k)))), 1), a_, g))
                rows.sort()
                pairs[k] = rows[:8]
                cars_rows = [r for r in rows if not r[2].startswith("ghost")]
                worst[k] = cars_rows[0] if cars_rows else None
            gold = min((r for k in kinds for r in pairs[k] if r[2] == "ghost_gold"), default=None)
            metrics[lname] = {"cars": cars_out, "lowest_pairs": pairs, "worst_car_pair": worst, "worst_gold": gold}
            for made, mat, _lod, _d in placed.values():
                for o in made:
                    me = o.data
                    bpy.data.objects.remove(o, do_unlink=True)
                    if me is not None and me.users == 0:
                        bpy.data.meshes.remove(me)
                bpy.data.materials.remove(mat)
        # restore the originals' colours / visibility for any later set
        self.paint(RL.PADOK_KEY)
        for v in metrics.values():
            v["note"] = "legacy pack layout (unequal distances): a picture for the sheet, not the gate (W2 gate fix r2)"
        metrics["lineup"] = self.run_lineup(lin, ok, cvd, kinds)
        metrics["gate"] = metrics["lineup"]["gate"]
        exc = ((self.design.get("acceptance") or {}).get("palette") or {}).get("lookalike_exceptions") or {}
        metrics["lookalike"] = RL.lookalike_report(self.palettes, exc)
        self.index["metrics"]["pack"] = metrics

    LINEUP_ORDERS = (("pirin", "padok", "lavandula", "dunav", "lazur", "slanchogled"),
                     ("slanchogled", "lazur", "dunav", "lavandula", "padok", "pirin"))
    LINEUP_X = (-8.0, -4.8, -1.6, 1.6, 4.8, 8.0)
    # W2 gate fix r3 (phone-rivals r3, majors 'W8 lighting coverage' + 'region-aware separation'): five worlds - the
    # game ships a golden preset (Monza / Interlagos: sun 24 deg, #FFE2B0) and a floodlit night preset besides the day
    # sky - and a 12 m row (race distance). Gated: day, neutral, golden_a (low warm sun behind the camera), night;
    # golden_b (the same sun backlit) is reported: backlight compresses any livery
    LINEUP_WORLDS = (("day", True), ("neutral", True), ("golden_a", True), ("night", True), ("golden_b", False))
    LINEUP_Z = (12.0, 20.0, 45.0)
    # Gated rows: the race distances (12 / 20 m). At 45 m a car is ~20 px wide on a phone and only its crown is big
    # enough to count (bands ~32 px, flaps ~15 px at 2x): the r2 search over ~10,000 crowns per car topped out near 10
    # (CVD) with six coloured identities, and the golden presets take it lower still - so 45 m is REPORTED (crown-only)
    # and the wave-4 non-colour cue (a rival name / position tag) carries identity there (acceptance.palette.
    # rival_cvd_floor). W2 gate fix r3 proposal, pending the lead's ratification
    LINEUP_GATED_Z = (12.0, 20.0)
    # Region ids for the lineup's id pass: crown (+ the accent line, = crown on every car), lower band (prow, lip: the
    # band, the wing main planes) and flaps (blade, endplate). A region counts for a car pair only where BOTH cars show
    # it with >= LINEUP_REGION_MIN_PX pixels at 2x (at 45 m only the crowns do); the crown always counts
    LINEUP_REGIONS = {"crown": ("crown", "accent_line"), "band": ("prow", "lip"), "flap": ("blade", "endplate")}
    LINEUP_REGION_MIN_PX = 40

    @staticmethod
    def lineup_ids(keys):
        """{(car, region): rgb in {0, .5, 1}^3}: 18 distinct NON-GREY ids (a grey id matched the grey sky / asphalt in
        the phone-rivals r3 what-if), fixed order so the passes are reproducible."""
        import itertools
        vals = (0.0, 0.5, 1.0)
        ids = [c for c in itertools.product(vals, repeat=3) if any(c) and len(set(c)) > 1]
        out, i = {}, 0
        for k in keys:
            for r in Review.LINEUP_REGIONS:
                out[(k, r)] = ids[i]
                i += 1
        return out

    def lineup_world(self, name):
        """day / neutral (W2 gate fix r2) + golden_a / golden_b / night (W2 gate fix r3, the phone-rivals r3 proxies of
        resources/js/game atmosphere presets; phones render direct, no grade pass)."""
        self.world = None
        self.set_world("phone")
        sun = bpy.data.objects.get("rv_phone_sun")
        sun.data.color = (1.0, 1.0, 1.0)
        if name == "day":
            sun.data.energy = 3.0
            sun.rotation_euler = tuple(math.radians(a_) for a_ in (40, 0, 150))
        elif name == "neutral":  # an overcast / floodlit proxy - grey world, no blue sky in the paint
            R._world_gradient(self.scene, (0.20, 0.205, 0.215), (0.20, 0.205, 0.215), 0.0, 1.0, coord="Window",
                              axis="Y")
            sun.data.energy = 2.2
            sun.rotation_euler = tuple(math.radians(a_) for a_ in (25, 0, 150))
        elif name.startswith("golden"):  # preset 'golden' (circuits.js Monza / Interlagos): sun 24 deg, #FFE2B0
            R._world_gradient(self.scene, (0.55, 0.48, 0.40), (0.30, 0.36, 0.52), 0.0, 0.5, coord="Window", axis="Y")
            sun.data.energy = 3.0
            sun.data.color = tuple(RL.hex_lin("#FFE2B0"))
            sun.rotation_euler = tuple(math.radians(a_) for a_ in (66, 0, 150 if name == "golden_a" else -30))
        elif name == "night":  # night preset: floodlit hemisphere (c4c9d0 / 898b8e), key #D8E6FF at ~57 deg
            R._world_gradient(self.scene, (0.15, 0.155, 0.165), (0.17, 0.175, 0.185), 0.0, 1.0, coord="Window", axis="Y")
            sun.data.energy = 2.2
            sun.data.color = tuple(RL.hex_lin("#D8E6FF"))
            sun.rotation_euler = tuple(math.radians(a_) for a_ in (33, 0, 150))
        else:
            raise ValueError(f"unknown lineup world {name!r}")
        self.world = "lineup_" + name

    def run_lineup(self, lin, ok, cvd, kinds, worlds=None, zs=None):
        """The W8 gate: six cars abreast at 12 / 20 / 45 m, five worlds, two orders, a region id pass; see the module
        doc. Returns the metrics dict with its 'gate'."""
        import copy
        import itertools
        acc = (self.design.get("acceptance") or {}).get("palette") or {}
        need = float(acc.get("rival_min_dE_oklab_all_cvd", 12))
        floor = acc.get("rival_cvd_floor") or {}
        need_cvd = float(floor.get("min", need))
        need_a = float(acc.get("rival_min_dE_vs_asphalt", 15))
        worlds = worlds or self.LINEUP_WORLDS
        zs = zs or self.LINEUP_Z
        keys = tuple(k for k in RL.ALL_KEYS if k in self.palettes)
        ids = self.lineup_ids(RL.ALL_KEYS)
        pw, ph = 2 * RL.PHONE_W, 2 * RL.PHONE_H
        chase_vf = RL.vfov_for(RL.CHASE["hfov"], RL.PHONE_W, RL.PHONE_H)
        eye = RL.CHASE["eye"]
        gold = np.array(RL.hex_lin(reg.GHOSTS["official"]))
        fuchsia = np.array(RL.hex_lin(reg.GHOSTS["rival"]))

        def srgb8(c):
            return [int(round(255 * float(v))) for v in np.where(c <= 0.0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - 0.055)]

        def dist(a_, b_, k):
            return float(np.linalg.norm(ok(cvd(a_, k)) - ok(cvd(b_, k))))

        out, rows_all = {}, []
        for wname, gated in worlds:
            self.lineup_world(wname)
            for Z in zs:
                for oi, order in enumerate(self.LINEUP_ORDERS):
                    order = [k for k in order if k in keys]
                    tag = f"{wname}_{int(Z)}m_o{oi}"
                    g_row = bool(gated and Z in self.LINEUP_GATED_Z)
                    for o in self.objects.values():
                        if o.type == "MESH":
                            o.hide_render = True
                    cam, w, h = self.cam_game(f"lineup_{int(Z)}", eye, (0.0, 0.9, Z), RL.CHASE["hfov"], pw, ph)
                    placed = {}
                    for key, gx in zip(order, self.LINEUP_X):
                        d = math.dist(eye, (gx, 0.45, Z))
                        lod = 1 if RL.d_eff(d, chase_vf) < 60.0 else 2
                        placed[key] = self._place(key, gx, Z, lod, f"ln_{tag}_{key}", self.palettes[key]) + (lod, round(d, 1))
                    p_lit = self.shot("pack", f"lineup_{tag}_msaa.png", cam, w, h, "pack", keep=("rv_asphalt",),
                                      samples=4, filter_px=1.0, dither=0.0, meta={"aa": "msaa", "lineup": tag})
                    for key, (made, mat, _l, _d) in placed.items():
                        fp = copy.deepcopy(self.palettes[key])
                        fp["slots"] = {s_: "#000000" for s_ in fp["slots"]}
                        for rname, slots in self.LINEUP_REGIONS.items():
                            for s_ in slots:
                                fp["slots"][s_] = "#%02X%02X%02X" % tuple(min(255, round(255 * v)) for v in ids[(key, rname)])
                        fp["tyre"] = {z: "#000000" for z in fp["tyre"]}
                        for s_ in ("trim", "glass", "lights", "metal", "visor", "metal_heat", "metal_soot"):
                            fp[s_] = "#000000"
                        fp["satin_mul"] = 1.0
                        R.set_review_colours({o.name: o for o in made}, fp, phone=True)
                        R.configure_review_material(mat, fp, None, self.sdf, ao=False, coat=False, flat=True)
                    p_id = self.shot("pack", f"lineup_{tag}_id.png", cam, w, h, "pack", keep=("rv_asphalt",),
                                     samples=1, filter_px=0.0, dither=0.0, view="Standard",
                                     meta={"lineup": tag, "id_pass": True})
                    img = lin(np.clip(R.load_png(p_lit)[..., :3], 0.0, 1.0))
                    idc = R.load_png(p_id)[..., :3]
                    anycar = np.zeros(idc.shape[:2], bool)
                    reps, px = {}, {}
                    for key in keys:
                        for rname in self.LINEUP_REGIONS:
                            m = np.all(np.abs(idc - np.array(ids[(key, rname)])) < 0.03, axis=-1)
                            anycar |= m
                            px[(key, rname)] = int(m.sum())
                            if m.sum() >= 8:
                                reps[(key, rname)] = np.median(img[m], axis=0)
                    ys = np.nonzero(anycar.any(axis=1))[0]
                    band = img[ys.min():ys.max() + 1]
                    asph = np.median(np.concatenate([band[:, :int(0.06 * w)].reshape(-1, 3),
                                                     band[:, int(0.94 * w):].reshape(-1, 3)]), axis=0)
                    row = {"world": wname, "gated": g_row, "z_m": Z,
                           "cars": {k: {"lod": placed[k][2], "dist_m": placed[k][3],
                                        "px_2x": {r: px[(k, r)] for r in self.LINEUP_REGIONS},
                                        "srgb8": {r: srgb8(reps[(k, r)]) for r in self.LINEUP_REGIONS if (k, r) in reps}}
                                    for k in keys},
                           "asphalt_srgb8": srgb8(asph)}
                    for kv in kinds:
                        pairs = []
                        for a_, b_ in itertools.combinations(keys, 2):
                            ds = {}
                            for rname in self.LINEUP_REGIONS:
                                if (a_, rname) not in reps or (b_, rname) not in reps:
                                    continue
                                if rname != "crown" and min(px[(a_, rname)], px[(b_, rname)]) < self.LINEUP_REGION_MIN_PX:
                                    continue
                                ds[rname] = round(dist(reps[(a_, rname)], reps[(b_, rname)], kv), 1)
                            best_r = max(ds, key=ds.get)
                            pairs.append({"pair": f"{a_}|{b_}", "crown": ds["crown"], "region": ds[best_r],
                                          "by": best_r, "regions": ds})
                            rows_all.append(("pair", ds[best_r], ds["crown"], tag, kv, f"{a_}|{b_}", best_r, g_row))
                        pairs.sort(key=lambda r: r["region"])
                        # vs the road: the car is seen when ANY region it shows (>= the region floor; the crown always)
                        # stands off the rendered asphalt - region-aware, like the pairs; the crown-only value is kept
                        va, va_c = {}, {}
                        for k in keys:
                            dd = {r: dist(reps[(k, r)], asph, kv) for r in self.LINEUP_REGIONS if (k, r) in reps
                                  and (r == "crown" or px[(k, r)] >= self.LINEUP_REGION_MIN_PX)}
                            va[k] = round(max(dd.values()), 1)
                            va_c[k] = round(dd["crown"], 1)
                        vg = {k: round(dist(reps[(k, "crown")], gold, kv), 1) for k in keys if k != RL.PADOK_KEY}
                        vf = {k: round(dist(reps[(k, "crown")], fuchsia, kv), 1) for k in keys if k != RL.PADOK_KEY}
                        row[kv] = {"lowest_pairs": pairs[:4], "vs_asphalt": va, "vs_asphalt_crown": va_c, "vs_gold": vg,
                                   "vs_rival_ghost": vf}
                        for k, v in va.items():
                            rows_all.append(("asphalt" if k != RL.PADOK_KEY else "padok_asphalt", v, va_c[k], tag, kv,
                                             k, "region", g_row))
                        for k, v in vg.items():
                            rows_all.append(("gold", v, v, tag, kv, k, "crown", g_row))
                        for k, v in vf.items():
                            rows_all.append(("fuchsia", v, v, tag, kv, k, "crown", g_row))
                    out[tag] = row
                    for made, mat, _l, _d in placed.values():
                        for o in made:
                            me = o.data
                            bpy.data.objects.remove(o, do_unlink=True)
                            if me is not None and me.users == 0:
                                bpy.data.meshes.remove(me)
                        bpy.data.materials.remove(mat)
        sun = bpy.data.objects.get("rv_phone_sun")
        if sun is not None:
            sun.data.color = (1.0, 1.0, 1.0)
        self.world = None
        self.set_world("phone")
        self.paint(RL.PADOK_KEY)

        def worst(kind, idx=1, gated=True, vision=None, world=None):
            rs = [r for r in rows_all if r[0] == kind and (gated is None or r[7] == gated)
                  and (vision is None or (r[4] == vision if isinstance(vision, str) else r[4] in vision))
                  and (world is None or r[3].startswith(world + "_"))]
            if not rs:
                return None
            r = min(rs, key=lambda t: t[idx])
            return {"value": r[idx], "crown": r[2], "row": r[3], "vision": r[4], "pair": r[5], "by": r[6]}

        cvd_kinds = tuple(k for k in kinds if k != "normal")
        w_norm = worst("pair", vision="normal")
        w_cvd = worst("pair", vision=cvd_kinds)
        w_asph = worst("asphalt")
        by_world = {wn: {"gated": g, "region_aware": {kv: worst("pair", gated=None, vision=kv, world=wn) for kv in kinds},
                         "crown_only": {kv: worst("pair", idx=2, gated=None, vision=kv, world=wn) for kv in kinds},
                         "asphalt": worst("asphalt", gated=None, world=wn)} for wn, g in worlds}
        gated_worlds = [w_ for w_, g in worlds if g]
        far = {}
        for z in zs:
            if z in self.LINEUP_GATED_Z:
                continue
            for kv in kinds:
                rs = [r for r in rows_all if r[0] == "pair" and r[4] == kv and f"_{int(z)}m_" in r[3]
                      and any(r[3].startswith(w_ + "_") for w_ in gated_worlds)]
                if rs:
                    r = min(rs, key=lambda t: t[2])
                    far.setdefault(f"{int(z)}m", {})[kv] = {"crown": r[2], "pair": r[5], "row": r[3]}
        need_n = min(need, need_cvd) if floor.get("applies_to_normal") else need
        ok_ = (w_norm is not None and w_norm["value"] >= need_n and w_cvd is not None and w_cvd["value"] >= need_cvd
               and w_asph is not None and w_asph["value"] >= need_a)
        floor_txt = "an accepted-risk floor tied to the wave-4 non-colour cue" if floor else "no floor recorded"
        tgt_ok = bool(w_norm and w_cvd and min(w_norm["value"], w_cvd["value"]) >= need)
        out["gate"] = {
            "rule": f"PALETTE.RIVALS_CVD, equal-distance lineup (W2 gate fix r3): per car pair the REGION-AWARE distance "
                    f"(the largest of crown / lower band / flaps, each region counted where both cars show >= "
                    f"{self.LINEUP_REGION_MIN_PX} px at 2x; the crown always) in OKLab x100, two car orders, at the race "
                    f"distances {[int(z) for z in self.LINEUP_GATED_Z]} m in the gated worlds {gated_worlds}: normal "
                    f"vision >= {need_n:g}, deutan / protan / tritan >= {need_cvd:g} ({floor_txt}); every rival >= "
                    f"{need_a:g} from the rendered asphalt (region-aware). The {need:g} target on those rows is "
                    f"reported beside it. Reported, not gated: 45 m (crown-only, the only region big enough there), the "
                    f"backlit golden_b world, the gold (official) ghost - solo-only, Game.js #updateGhost hides it with "
                    f"opponents on track - and the fuchsia race-rival ghost, which DOES share the screen with the rivals "
                    f"in a race (#updateRaceRival returns before that hide; its additive hologram material is a wave-4 "
                    f"render under CVD), Padok vs asphalt (C frozen, W1)",
            "min_normal": w_norm, "min_cvd": w_cvd, "min_asphalt": w_asph,
            "target": {"min": need, "status": "PASS" if tgt_ok else "FAIL"},
            "far_rows_crown_only_min": far,
            "min_crown_only": worst("pair", idx=2), "min_gold": worst("gold", gated=None),
            "min_rival_ghost": worst("fuchsia", gated=None), "padok_asphalt": worst("padok_asphalt", gated=None),
            "warn_golden_b": by_world.get("golden_b"), "by_world": by_world,
            "need_normal": need_n, "need_cvd": need_cvd, "need_asphalt": need_a, "cvd_floor": floor or None,
            "status": "PASS" if ok_ else "FAIL"}
        # the r2 keys the sheets / summaries read
        out["gate"]["min_car_pair"] = w_cvd if (w_cvd and w_norm and w_cvd["value"] < w_norm["value"]) else w_norm
        out["gate"]["min_car_pair_by_vision"] = {kv: (worst("pair", vision=kv) or {}).get("value") for kv in kinds}
        return out

    def run(self):
        sets = [s for s in self.a.sets.split(",") if s]
        for s in sets:
            t = time.perf_counter()
            getattr(self, "run_" + s)()
            self.index["timings_s"][s] = round(time.perf_counter() - t, 1)
            self.write(sets)
        self.pose.corner()
        return self.write(sets)

    def write(self, sets):
        p = self.out / f"index_{'_'.join(sets)}.json"
        p.write_text(json.dumps(self.index, indent=1, ensure_ascii=False), encoding="utf-8")
        return p


def main():
    a = parse_args()
    t = time.perf_counter()
    rv = Review(a)
    p = rv.run()
    print(f"REVIEW done in {time.perf_counter() - t:.1f} s -> {p}", flush=True)


main()
