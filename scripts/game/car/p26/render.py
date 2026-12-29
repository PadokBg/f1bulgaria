# SPDX-License-Identifier: GPL-3.0-or-later
"""Review renders: the build's Workbench sheets (spec 5.4 step 3) and the wave-2 EEVEE review toolkit.

Workbench (render_all, run by build_car.py): front 3/4, side (ortho), top (ortho), rear 3/4, front (ortho), underside
(ortho), the chase camera (game (0, 3.35, -8.8) looking at (0, 0.9, 12), 88 deg HORIZONTAL - camera.js
CHASE_TUNING.fovHIdle is horizontal and the vertical follows the aspect: 57.0 deg at 16:9) and a TV side shot from
20 m. Colours are flat palette colours per region (livery C, the D5-REVISED default, beside the neutral data mapping A)
from render-only colour attributes; the exported `padok` attribute is untouched. A data row shows finish flags and
part / light ids. Every review render uses the Khronos PBR Neutral view transform (the game tone-maps with Neutral).

EEVEE review (wave 2; driven by tools/review/review_eevee.py on a FULL build's blockout.blend, never saved back):
- review_material(): ONE node material for every car mesh that does what the engine's padok_paint will do - base colour
  from the palette (per-corner `rv_base`, decoded from COLOR_0 on the CPU), the marks atlas SDF sampled through
  `UVMap` only where COLOR_0.G decodes to finish flag 1 and uMarksOn = 1 (three ink channels: R light, G red, B dark)
  and, on flag-3 faces, the car's number texture (Padok: the same atlas, its number islands; a rival: none until the
  wave-4 runtime canvas),
  and the albedo multiplied by COLOR_0.R (the baked AO; 1.0 until the bake lands). The AO and the flag are read from
  the exported `padok` attribute itself, not from a copy. A 'flat' switch turns the car into unlit emission of the
  same marked albedo (x AO unless uAO = 0): masks and exact pixel tests.
- set_review_colours(): the palette decode (region slots, tyre zones, finish flags: satin, metal, LOD1 part-8 lights),
  roughness from registry FINISH_SLOT / FINISH_FLAG, coat weight from the slot's clearcoat (0 on the phone path).
- AeroPose: Corner / Straight Mode from the extras_draft aero pivots and axes (FW flaps part 1 / 2, RW flap part 3).
- studio_world() / phone_world(), look_camera(), autoframe() (fits the whole car into a safe rectangle),
  render_png(), load_png() (numpy, bottom-up rows).
"""
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

from . import registry as reg
from .frame import game_to_blender

W, H = 960, 540
BG = (0.33, 0.34, 0.36)

# name: (type, game eye, game target, hfov deg | ortho scale, up hint in game frame)
VIEWS = [
    ("front34", "PERSP", (3.3, 1.35, 4.7), (0.0, 0.42, 0.35), 38.0, (0, 1, 0)),
    ("side", "ORTHO", (9.0, 0.55, 0.0), (0.0, 0.55, 0.0), 5.0, (0, 1, 0)),
    ("top", "ORTHO", (0.0, 9.0, 0.0), (0.0, 0.0, 0.0), 5.0, (1, 0, 0)),
    ("rear34", "PERSP", (-3.3, 1.55, -4.7), (0.0, 0.45, -0.3), 38.0, (0, 1, 0)),
    ("front", "ORTHO", (0.0, 0.55, 9.0), (0.0, 0.55, 0.0), 2.3, (0, 1, 0)),
    ("underside", "ORTHO", (0.0, -9.0, 0.0), (0.0, 0.0, 0.0), 5.0, (1, 0, 0)),
    ("chase", "PERSP", (0.0, 3.35, -8.8), (0.0, 0.9, 12.0), 88.0, (0, 1, 0)),
    ("tv_side_20m", "PERSP", (20.0, 1.1, 0.0), (0.0, 0.5, 0.0), 16.0, (0, 1, 0)),
]


def _scene_setup(scene):
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x, scene.render.resolution_y = W, H
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    set_neutral_view(scene)
    sh = scene.display.shading
    sh.light = "STUDIO"
    sh.color_type = "VERTEX"
    sh.show_backface_culling = True
    sh.show_cavity = True
    sh.cavity_type = "WORLD"
    sh.show_shadows = False
    sh.show_object_outline = False
    scene.display.render_aa = "8"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("review")
    scene.world.color = BG


def set_neutral_view(scene):
    """D5-REVISED: review renders use Blender's Khronos PBR Neutral view transform, like the game's Neutral tone mapping
    (the W0-W1 sheets used Standard in Workbench and AgX in EEVEE)."""
    vs = scene.view_settings
    vs.view_transform = "Khronos PBR Neutral"
    vs.look = "None"
    vs.exposure = 0.0
    vs.gamma = 1.0
    scene.display_settings.display_device = "sRGB"


def _camera(scene, name, kind, eye_g, target_g, lens_or_scale, up_g):
    cam_data = bpy.data.cameras.new(name)
    cam_data.type = kind
    cam_data.sensor_fit = "HORIZONTAL"
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.05
    cam_data.clip_end = 200.0
    if kind == "ORTHO":
        cam_data.ortho_scale = lens_or_scale
    else:
        cam_data.lens = 18.0 / math.tan(math.radians(lens_or_scale) / 2.0)
    obj = bpy.data.objects.new(name, cam_data)
    scene.collection.objects.link(obj)
    eye = Vector(game_to_blender(np.array(eye_g, dtype=np.float64)).tolist())
    tgt = Vector(game_to_blender(np.array(target_g, dtype=np.float64)).tolist())
    up = Vector(game_to_blender(np.array(up_g, dtype=np.float64)).tolist())
    fwd = (tgt - eye).normalized()
    right = fwd.cross(up).normalized()
    true_up = right.cross(fwd).normalized()
    rot = Matrix((right, true_up, -fwd)).transposed()  # camera looks down its local -Z, +Y up
    obj.matrix_world = Matrix.Translation(eye) @ rot.to_4x4()
    return obj


def face_colours(ctx, name, md, palette, mode):
    """Per-face linear RGB for a node in a palette ('C'/'A'/'B'), or the data views ('flags' / 'ids')."""
    pal = reg.PALETTES.get(palette, reg.PALETTES[reg.DEFAULT_PALETTE])
    n = md.n_faces
    out = np.zeros((n, 3))
    if mode == "flags":
        cmap = {0: "#8C9096", 1: "#E040FB", 2: "#D9DDE2", 3: "#18C8D8", 4: "#3A3530"}
        for k, hx in cmap.items():
            out[md.flag == k] = reg.hex_to_linear(hx)
        return out
    if mode == "ids":
        cmap = {0: "#8C9096", 1: "#FFB300", 2: "#FF6D00", 3: "#E53935", 4: "#43A047", 5: "#1E88E5", 6: "#8E24AA",
                7: "#00ACC1"}
        for k, hx in cmap.items():
            out[md.part == k] = reg.hex_to_linear(hx)
        if name == "lights":
            out[:] = reg.hex_to_linear("#FF1A1A")
        return out
    if name.startswith("wheel_") and "_tyre" in name:
        zones = {v: k for k, v in reg.TYRE_ZONE.items()}
        for zid, zname in zones.items():
            out[md.region == zid] = reg.hex_to_linear(pal["tyre"][zname])
        return out
    if name in ("headrest", "cockpit_bead"):
        out[:] = reg.hex_to_linear(pal["trim"])
        return out
    if name == "mirror_glass":
        out[:] = reg.hex_to_linear(pal["glass"])
        return out
    if name == "lights":
        out[:] = reg.hex_to_linear(pal["lights"])
        return out
    names = {v: k for k, v in reg.REGION.items()}
    for rid, rname in names.items():
        out[md.region == rid] = reg.hex_to_linear(pal["slots"][rname])
    metal = md.flag == reg.FLAG["metal"]
    out[metal] = reg.hex_to_linear(pal["metal"])
    satin = md.flag == reg.FLAG["satin"]
    out[satin] *= pal["satin_mul"]
    # number panels: a palette with a number_field (A, B) shows it; C has none since gate fix r3 (no white fields: the
    # engine draws the white ink straight on the canvas). The review helmet's visor band carries the number flag too
    # and always shows the palette's visor colour
    if name.startswith("review_helmet") or name == "helmet":
        out[md.flag == reg.FLAG["number"]] = reg.hex_to_linear(pal.get("visor") or "#EFEFEC")
    elif pal.get("number_field"):
        out[md.flag == reg.FLAG["number"]] = reg.hex_to_linear(pal["number_field"])
    if pal.get("fields") and name == "body":
        # per-panel fields (C: the driver-code tab only): number-flag faces inside the panel's X / Z rectangle
        _, cen, _ = md.unit_normals()
        num = md.flag == reg.FLAG["number"]
        for panel, hx in pal["fields"].items():
            pn = ctx.spec.d["numbers"]["panels"].get(panel, {})
            if "X" in pn and "Z" in pn:
                sel = (num & (cen[:, 0] >= pn["X"][0] - 8) & (cen[:, 0] <= pn["X"][1] + 8)
                       & (cen[:, 2] >= pn["Z"][0] - 8) & (cen[:, 2] <= pn["Z"][1] + 8))
                out[sel] = reg.hex_to_linear(hx)
    return out


def _set_review_colours(ctx, objects, key, mode_for):
    """Write/refresh the `review` corner attribute on every mesh object and make it the active colour."""
    for name, obj in objects.items():
        if obj.type != "MESH":
            continue
        md = ctx.lookup_md(name)
        if md is None:
            continue
        palette, mode = mode_for(name)
        fc = face_colours(ctx, name.replace("review_", ""), md, palette, mode)
        _, cf, _ = md.corner_arrays()
        cols = np.ones((len(cf), 4), dtype=np.float32)
        cols[:, :3] = fc[cf]
        me = obj.data
        attr = me.color_attributes.get("review")
        if attr is None:
            attr = me.color_attributes.new("review", "FLOAT_COLOR", "CORNER")
        attr.data.foreach_set("color", cols.ravel())
        me.color_attributes.active_color = attr
        idx = list(me.color_attributes).index(attr)
        me.color_attributes.render_color_index = idx


def _visible(objects, names):
    for name, obj in objects.items():
        if obj.type != "MESH":
            continue
        obj.hide_render = name not in names


def _render(scene, cam, path):
    scene.camera = cam
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    return str(path)


def _load(path):
    img = bpy.data.images.load(str(path), check_existing=False)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return px.reshape(h, w, 4)  # bottom-up rows


def _save(arr, path):
    h, w, _ = arr.shape
    img = bpy.data.images.new(Path(path).stem, w, h, alpha=False)
    img.pixels.foreach_set(arr.astype(np.float32).ravel())
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def _extent_pct(path):
    """Width of the rendered car as % of the frame (columns that differ from the flat background)."""
    px = _load(path)[..., :3]
    bg = px[0, 0]
    cols = np.nonzero((np.abs(px - bg).max(axis=2) > 0.02).any(axis=0))[0]
    return round(100.0 * (cols.max() - cols.min() + 1) / px.shape[1], 2) if len(cols) else 0.0


def contact_sheet(rows, path, gap=8):
    """rows: list of lists of image paths (top row first). Bottom-up pixel order is handled here."""
    tiles = [[_load(p) for p in row] for row in rows]
    th, tw = tiles[0][0].shape[:2]
    ncol = max(len(r) for r in tiles)
    Ht = len(tiles) * th + (len(tiles) + 1) * gap
    Wt = ncol * tw + (ncol + 1) * gap
    sheet = np.ones((Ht, Wt, 4), dtype=np.float32)
    sheet[..., :3] = 0.12
    for ri, row in enumerate(tiles):
        y0 = Ht - (ri + 1) * (th + gap)  # bottom-up
        for ci, t in enumerate(row):
            x0 = gap + ci * (tw + gap)
            sheet[y0:y0 + th, x0:x0 + tw] = t
    _save(sheet, path)
    return str(path)


def render_all(ctx, objects, out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    _scene_setup(scene)
    cams = {v[0]: _camera(scene, "cam_" + v[0], *v[1:]) for v in VIEWS}
    lod0 = set(ctx.nodes.get(0, {}).keys()) | {"review_" + k for k in ctx.preview}
    main, other = reg.DEFAULT_PALETTE, "A"
    files = {main: {}, other: {}, "data": {}, "lods": {}}
    for pal in (main, other):
        _set_review_colours(ctx, objects, pal, lambda n, p=pal: (p, "palette"))
        _visible(objects, lod0)
        for v in VIEWS:
            files[pal][v[0]] = _render(scene, cams[v[0]], out_dir / f"{v[0]}_{pal}.png")
    for mode in ("flags", "ids"):
        _set_review_colours(ctx, objects, mode, lambda n, m=mode: (main, m))
        _visible(objects, lod0)
        for view in ("front34", "rear34"):
            files["data"][f"{view}_{mode}"] = _render(scene, cams[view], out_dir / f"{view}_{mode}.png")
    _set_review_colours(ctx, objects, main, lambda n: (main, "palette"))
    for tag, names in (("lod1", set(ctx.nodes.get(1, {}).keys())), ("lod2", set(ctx.nodes.get(2, {}).keys())),
                       ("proxy", set(ctx.nodes.get("proxy", {}).keys()))):
        _visible(objects, names)
        files["lods"][tag + "_side"] = _render(scene, cams["side"], out_dir / f"{tag}_side.png")
        files["lods"][tag + "_front34"] = _render(scene, cams["front34"], out_dir / f"{tag}_front34.png")
    _visible(objects, lod0)
    metrics = {"chase_car_width_pct_A": _extent_pct(files["A"]["chase"]),
               "chase_car_width_pct": _extent_pct(files[main]["chase"]),
               "chase_car_width_spec_pct": [10.2, 12.2],
               "note": "horizontal extent of non-background pixels in the Corner-Mode chase render (spec 5.5 Chase)"}
    rows = [[files[main][v[0]], files[other][v[0]]] for v in VIEWS]
    sheet = contact_sheet(rows, out_dir / f"sheet_palettes_{main}{other}.png")
    data_sheet = contact_sheet([[files["data"]["front34_flags"], files["data"]["front34_ids"]],
                                [files["data"]["rear34_flags"], files["data"]["rear34_ids"]],
                                [files["lods"]["lod1_side"], files["lods"]["lod1_front34"]],
                                [files["lods"]["lod2_side"], files["lods"]["lod2_front34"]],
                                [files["lods"]["proxy_side"], files["lods"]["proxy_front34"]]],
                               out_dir / "sheet_data_lods.png")
    return {"sheets": {f"palettes_{main}{other}": sheet, "data_lods": data_sheet}, "metrics": metrics,
            "view_transform": scene.view_settings.view_transform,
            "sheet_layout": {f"palettes_{main}{other}": {"rows": [v[0] for v in VIEWS], "cols": [main, other]},
                             "data_lods": {"rows": ["front34", "rear34", "lod1", "lod2", "shadow_proxy"],
                                           "cols": ["flags | side", "part ids | front34"]}},
            "files": files, "size": [W, H],
            "cameras": {v[0]: {"type": v[1], "eye_game": v[2], "target_game": v[3],
                               ("hfov_deg" if v[1] == "PERSP" else "ortho_scale_m"): v[4]} for v in VIEWS}}


# ==================================================================== EEVEE review toolkit (wave 2)
RV_BASE = "rv_base"  # corner colour: RGB = palette colour (linear), A = roughness
RV_FX = "rv_fx"      # corner colour: R = coat weight, G = metallic, B = light face (1), A = review-only (no ink)
RV_COAT = "rv_coat"  # corner colour: R = coat roughness (registry cc_rough; W2 gate fix r1: satin carbon)
SLOT_BY_ID = {v: k for k, v in reg.REGION.items()}
ZONE_BY_ID = {v: k for k, v in reg.TYRE_ZONE.items()}
TYRE_ROUGH = {"rubber": 0.85, "compound": 0.8, "rim": 0.35, "cover": 0.45, "cover_ring": 0.45, "hole": 0.9,
              "nut": 0.5, "inner": 0.9}  # W4: the hub nut is satin, not a glossy hex


def lod_sets(objects):
    """Object-name sets per review LOD (names as build_car.py's scene writes them). The engine builds a helmet for every
    car rig (car.js buildHelmet), so the review helmet rides with LOD0 and LOD1; the POV set drops what the game hides
    in the driver's eye view (helmet, headrest, cockpit bead, controls)."""
    names = {n for n, o in objects.items() if o.type == "MESH"}
    lod0 = (set(reg.NODES_LOD0) | {n for n in names if n.startswith("review_")}) & names
    lod1 = (set(reg.NODES_LOD1) | {"review_helmet"}) & names
    lod2 = set(reg.NODES_LOD2) & names
    return {0: lod0, 1: lod1, 2: lod2, "pov": lod0 - {"review_helmet", "headrest", "cockpit_bead", "controls"},
            "pack": set()}  # the pack set renders placed copies only (review_eevee.run_pack)


def decode_padok(me):
    """COLOR_0 (`padok`, corner domain) -> (ao, flag, part, region) per corner."""
    n = len(me.loops)
    a = np.zeros(n * 4, dtype=np.float32)
    me.color_attributes["padok"].data.foreach_get("color", a)
    a = a.reshape(n, 4)
    return (a[:, 0].copy(), np.rint(a[:, 1] * 4).astype(int), np.rint(a[:, 2] * 8).astype(int),
            np.rint(a[:, 3] * 8).astype(int))


def _write_corner_attr(me, name, arr):
    attr = me.color_attributes.get(name)
    if attr is None:
        attr = me.color_attributes.new(name, "FLOAT_COLOR", "CORNER")
    attr.data.foreach_set("color", np.ascontiguousarray(arr, dtype=np.float32).ravel())


def review_corner_colours(base_name, me, pal, phone=False):
    """(rv_base, rv_fx) corner arrays for one mesh in one palette (the registry PALETTES entry shape)."""
    lin = reg.hex_to_linear
    ao, flag, part, region = decode_padok(me)
    n = len(ao)
    base = np.ones((n, 4), dtype=np.float32)
    fx = np.zeros((n, 4), dtype=np.float32)
    base[:, 3] = 0.4
    coat = np.zeros((n, 4), dtype=np.float32)
    coat[:, 0] = reg.COAT_ROUGH_DEFAULT
    coat_scale = 0.0 if phone else 1.0
    if "_tyre" in base_name:
        for zid, zname in ZONE_BY_ID.items():
            sel = region == zid
            base[sel, :3] = lin(pal["tyre"][zname])
            base[sel, 3] = TYRE_ROUGH[zname]
        fx[flag == reg.FLAG["metal"], 1] = 1.0
    elif base_name in ("headrest", "cockpit_bead"):
        base[:, :3] = lin(pal["trim"])
        base[:, 3] = 0.8
    elif base_name == "mirror_glass":
        base[:, :3] = lin(pal["glass"])
        base[:, 3] = 0.05
        fx[:, 1] = 1.0
    elif base_name == "lights":
        base[:, :3] = lin(pal["lights"])
        base[:, 3] = 0.3
        fx[:, 2] = 1.0
    else:
        for rid, sname in SLOT_BY_ID.items():
            sel = region == rid
            base[sel, :3] = lin(pal["slots"][sname])
            base[sel, 3] = float(reg.FINISH_SLOT.get(sname, {}).get("rough", 0.35))
            fx[sel, 0] = float(reg.FINISH_SLOT.get(sname, {}).get("clearcoat", 0.5)) * coat_scale
            coat[sel, 0] = float(reg.FINISH_SLOT.get(sname, {}).get("cc_rough", reg.COAT_ROUGH_DEFAULT))
        metal = flag == reg.FLAG["metal"]
        base[metal, :3] = lin(pal["metal"])
        mz = getattr(reg, "METAL_ZONE", None)  # W9: on flag-2 faces A is the metal zone (0 steel, 1 heat tint)
        if mz and pal.get("metal_heat"):
            base[metal & (region == mz["heat"]), :3] = lin(pal["metal_heat"])
        base[metal, 3] = float(reg.FINISH_FLAG["metal"]["rough"])
        fx[metal, 0] = 0.0
        fx[metal, 1] = float(reg.FINISH_FLAG["metal"].get("metalness", 1.0))
        satin = flag == reg.FLAG["satin"]
        base[satin, :3] *= float(pal.get("satin_mul", 0.9))
        base[satin, 3] = float(reg.FINISH_FLAG["satin"]["rough"])
        fx[satin, 0] = float(reg.FINISH_FLAG["satin"].get("clearcoat", 0.2)) * coat_scale
        coat[satin, 0] = float(reg.FINISH_FLAG["satin"].get("cc_rough", reg.COAT_ROUGH_DEFAULT))
        num = flag == reg.FLAG["number"]
        if base_name.startswith("review_helmet"):
            # W2 gate fix r3: flag 3 on the tcam region = the tinted visor aperture (dark, glossy, full coat); flag 3
            # elsewhere = its thin rim in the palette's visor colour
            tint = num & (region == reg.REGION["tcam"])
            rim = num & ~tint
            base[rim, :3] = lin(pal.get("visor") or "#EFEFEC")
            base[rim, 3] = 0.3
            base[tint, :3] = lin(reg.HELMET_VISOR_TINT)
            base[tint, 3] = 0.08
            fx[tint, 0] = 1.0 * coat_scale
            coat[tint, 0] = 0.03
        elif pal.get("number_field"):  # A / B data mappings only; C has no number fields (W2)
            base[num, :3] = lin(pal["number_field"])
        if base_name.endswith("__lod1"):
            lf = part == reg.LOD1_LIGHTS["part_id"]  # wave 3: LOD1 light faces carry part 8 (+ the light id in A)
            base[lf, :3] = lin(pal["lights"])
            base[lf, 3] = 0.3
            fx[lf, 0] = 0.0
            fx[lf, 2] = 1.0
    if base_name.startswith("review_"):
        fx[:, 3] = 1.0  # review-only geometry has no panel UVs: never sample a texture (see review_material)
    # no dark glossy face below roughness 0.22 (gate fix r2: sparkle on dark gloss at low sample counts)
    dark = base[:, :3].max(axis=1) < 0.03
    base[dark, 3] = np.maximum(base[dark, 3], 0.22)
    return base, fx, coat


def set_review_colours(objects, pal, phone=False):
    """Write rv_base / rv_fx on every car mesh (every object with a `padok` attribute) for palette `pal`."""
    stats = {}
    for name, obj in objects.items():
        if obj.type != "MESH" or "padok" not in obj.data.color_attributes:
            continue
        base_name = name.split(".")[0]
        b, f, c = review_corner_colours(base_name, obj.data, pal, phone=phone)
        _write_corner_attr(obj.data, RV_BASE, b)
        _write_corner_attr(obj.data, RV_FX, f)
        _write_corner_attr(obj.data, RV_COAT, c)
        stats[base_name] = int(len(b))
    return stats


def _node(nt, kind, name=None, **props):
    n = nt.nodes.new(kind)
    if name:
        n.name = n.label = name
    for k, v in props.items():
        setattr(n, k, v)
    return n


def _math(nt, op, a, b=None, c=None, clamp=False, name=None):
    n = _node(nt, "ShaderNodeMath", name, operation=op, use_clamp=clamp)
    for i, v in enumerate((a, b, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            n.inputs[i].default_value = float(v)
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs[0]


def _mix_rgb(nt, fac, a, b, name=None):
    n = _node(nt, "ShaderNodeMix", name, data_type="RGBA", blend_type="MIX")
    nt.links.new(fac, n.inputs["Factor"])
    nt.links.new(a, n.inputs[6])  # A_Color (Blender 5.2 ShaderNodeMix socket order)
    nt.links.new(b, n.inputs[7])  # B_Color
    return n.outputs[2]           # Result_Color


def review_material(name="p26_review"):
    """The review node material (see the module docstring). Tunables live in named nodes:
    uMarksOn / uAO / uCoat / uFlat (Value), ink_light / ink_red / ink_dark (RGB), atlas (Image Texture), sdf_gain /
    sdf_bias (Value: coverage = clamp(v * gain + bias), set by configure_review_material)."""
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    L = nt.links.new
    val = {}
    for k, v in (("uMarksOn", 0.0), ("uNumOn", 0.0), ("uAO", 1.0), ("uCoat", 1.0), ("uFlat", 0.0),
                 ("sdf_gain", 12.0), ("sdf_bias", -5.5)):
        n = _node(nt, "ShaderNodeValue", k)
        n.outputs[0].default_value = v
        val[k] = n.outputs[0]
    rgb = {}
    for k in ("ink_light", "ink_red", "ink_dark"):
        n = _node(nt, "ShaderNodeRGB", k)
        n.outputs[0].default_value = (1, 1, 1, 1)
        rgb[k] = n.outputs[0]
    a_base = _node(nt, "ShaderNodeAttribute", "attr_rv_base", attribute_name=RV_BASE, attribute_type="GEOMETRY")
    a_fx = _node(nt, "ShaderNodeAttribute", "attr_rv_fx", attribute_name=RV_FX, attribute_type="GEOMETRY")
    a_pk = _node(nt, "ShaderNodeAttribute", "attr_padok", attribute_name="padok", attribute_type="GEOMETRY")
    a_coat = _node(nt, "ShaderNodeAttribute", "attr_rv_coat", attribute_name=RV_COAT, attribute_type="GEOMETRY")
    s_coat = _node(nt, "ShaderNodeSeparateColor", "sep_coat")
    L(a_coat.outputs["Color"], s_coat.inputs[0])
    s_fx = _node(nt, "ShaderNodeSeparateColor", "sep_fx")
    L(a_fx.outputs["Color"], s_fx.inputs[0])
    s_pk = _node(nt, "ShaderNodeSeparateColor", "sep_padok")
    L(a_pk.outputs["Color"], s_pk.inputs[0])
    # finish flag 1 (marks) <=> round(G * 4) == 1, gated by uMarksOn; flag 3 (the car's NUMBER texture) gated by
    # uNumOn - for Padok the marks atlas itself (its number islands), for a rival a runtime canvas (wave 4). Review-only
    # geometry (the helmet: its visor band carries flag 3 but no panel UVs) is kept out by rv_fx.A = 1
    flag = _math(nt, "ROUND", _math(nt, "MULTIPLY", s_pk.outputs["Green"], 4.0))
    is_mark = _math(nt, "COMPARE", flag, 1.0, 0.25, name="is_mark")
    is_num = _math(nt, "COMPARE", flag, 3.0, 0.25, name="is_number")
    gate = _math(nt, "ADD", _math(nt, "MULTIPLY", is_mark, val["uMarksOn"]),
                 _math(nt, "MULTIPLY", is_num, val["uNumOn"]))
    s_fx_a = a_fx.outputs["Alpha"]
    mask = _math(nt, "MULTIPLY", gate, _math(nt, "SUBTRACT", 1.0, s_fx_a), name="ink_mask")
    uv = _node(nt, "ShaderNodeUVMap", "uv", uv_map="UVMap")
    tex = _node(nt, "ShaderNodeTexImage", "atlas", interpolation="Linear", extension="EXTEND")
    L(uv.outputs["UV"], tex.inputs["Vector"])
    ntex = _node(nt, "ShaderNodeTexImage", "numtex", interpolation="Linear", extension="EXTEND")
    L(uv.outputs["UV"], ntex.inputs["Vector"])
    smp = _mix_rgb(nt, is_num, tex.outputs["Color"], ntex.outputs["Color"], name="sample")
    s_tx = _node(nt, "ShaderNodeSeparateColor", "sep_atlas")
    L(smp, s_tx.inputs[0])
    col = a_base.outputs["Color"]
    for ch, ink in (("Blue", "ink_dark"), ("Green", "ink_red"), ("Red", "ink_light")):  # light ink on top
        cov = _math(nt, "MULTIPLY_ADD", s_tx.outputs[ch], val["sdf_gain"], val["sdf_bias"], clamp=True,
                    name=f"cov_{ink}")
        col = _mix_rgb(nt, _math(nt, "MULTIPLY", cov, mask), col, rgb[ink], name=f"mix_{ink}")
    # AO: albedo x COLOR_0.R (uAO = 0 switches it off: ao_eff = ao * uAO + 1 - uAO)
    ao_eff = _math(nt, "MULTIPLY_ADD", s_pk.outputs["Red"], val["uAO"], _math(nt, "SUBTRACT", 1.0, val["uAO"]),
                   name="ao_eff")
    scaled = _node(nt, "ShaderNodeVectorMath", "albedo_ao", operation="SCALE")
    L(col, scaled.inputs[0])
    L(ao_eff, scaled.inputs["Scale"])
    bsdf = _node(nt, "ShaderNodeBsdfPrincipled", "bsdf")
    L(scaled.outputs[0], bsdf.inputs["Base Color"])
    L(a_base.outputs["Alpha"], bsdf.inputs["Roughness"])
    L(s_fx.outputs["Green"], bsdf.inputs["Metallic"])
    L(_math(nt, "MULTIPLY", s_fx.outputs["Red"], val["uCoat"]), bsdf.inputs["Coat Weight"])
    L(s_coat.outputs["Red"], bsdf.inputs["Coat Roughness"])  # per-slot coat roughness (satin carbon, W2 gate fix r1)
    bsdf.inputs["Specular IOR Level"].default_value = 0.5
    emit = _node(nt, "ShaderNodeEmission", "flat")  # unlit: the marked albedo (x AO when uAO = 1)
    L(scaled.outputs[0], emit.inputs["Color"])
    emit.inputs["Strength"].default_value = 1.0
    mix = _node(nt, "ShaderNodeMixShader", "flat_switch")
    L(val["uFlat"], mix.inputs[0])
    L(bsdf.outputs[0], mix.inputs[1])
    L(emit.outputs[0], mix.inputs[2])
    out = _node(nt, "ShaderNodeOutputMaterial", "out")
    L(mix.outputs[0], out.inputs["Surface"])
    return mat


def configure_review_material(mat, pal, atlas_image=None, sdf=None, ao=True, coat=True, flat=False, number_image=None):
    """Per-car settings: inks, uMarksOn (palette 'marks' AND an atlas), uNumOn (the flag-3 number texture: Padok's is
    the atlas; a rival's is `number_image` when one is given, else none), AO / coat / flat switches, the SDF decode.
    sdf = {"spread_px": 6, "edge": 0.5, "inside_high": True, "ramp_px": 1.0}: coverage rises over `ramp_px` atlas pixels
    centred on the edge (value = edge + d / (2 * spread), d the signed distance in atlas pixels)."""
    nt = mat.node_tree
    sdf = {"spread_px": 6.0, "edge": 0.5, "inside_high": True, "ramp_px": 1.0, **(sdf or {})}
    gain = 2.0 * float(sdf["spread_px"]) / float(sdf["ramp_px"])
    if not sdf["inside_high"]:
        gain = -gain
    nt.nodes["sdf_gain"].outputs[0].default_value = gain
    nt.nodes["sdf_bias"].outputs[0].default_value = 0.5 - float(sdf["edge"]) * gain
    for k in ("light", "red", "dark"):
        nt.nodes["ink_" + k].outputs[0].default_value = (*reg.hex_to_linear(pal["inks"][k]), 1.0)
    marks_on = bool(pal.get("marks")) and atlas_image is not None
    num_img = atlas_image if marks_on else number_image
    nt.nodes["atlas"].image = atlas_image
    nt.nodes["numtex"].image = num_img
    nt.nodes["uMarksOn"].outputs[0].default_value = 1.0 if marks_on else 0.0
    nt.nodes["uNumOn"].outputs[0].default_value = 1.0 if num_img is not None else 0.0
    nt.nodes["uAO"].outputs[0].default_value = 1.0 if ao else 0.0
    nt.nodes["uCoat"].outputs[0].default_value = 1.0 if coat else 0.0
    nt.nodes["uFlat"].outputs[0].default_value = 1.0 if flat else 0.0
    return {"marks_on": marks_on, "numbers_on": num_img is not None, "sdf_gain": gain, "ao": ao, "coat": coat,
            "flat": flat}


def load_atlas(path):
    img = bpy.data.images.load(str(path), check_existing=True)
    img.colorspace_settings.name = "Non-Color"  # linear data (design livery.marks_atlas.colour_space)
    img.alpha_mode = "NONE"
    return img


def assign_material(objects, mat):
    for obj in objects.values():
        if obj.type == "MESH" and "padok" in obj.data.color_attributes:
            obj.data.materials.clear()
            obj.data.materials.append(mat)


class AeroPose:
    """Corner / Straight Mode for the review, from report.json extras_draft.aero (game frame): the FW flaps (part 1 =
    fwFlapL about its pivot / axis; part 2 = its x-mirror) and the RW flap (part 3 about rwFlap.pivot, axis x), rotated
    by each element's `straight` angle (rad) with the right-hand rule about the axis - the precheck / validator
    convention (p26/precheck.rot, an FIA X-Z rotation, is a rotation about +X game). Mirroring a rotation needs the axis
    -M.a, so the right flap turns about (ax, -ay, -az) through (-px, py, pz). Vertices move in place; corner()
    restores them exactly."""

    def __init__(self, objects, aero, lod_names=("body", "body__lod1", "body__lod2")):
        self.jobs = []
        rots = {}
        fl, rw = aero.get("fwFlapL"), aero.get("rwFlap")
        if fl:
            ax = np.array(fl["axis"], dtype=np.float64)
            pv = np.array(fl["pivot"], dtype=np.float64)
            rots[reg.PART["fw_flap_l"]] = (pv, ax, float(fl["straight"]))
            rots[reg.PART["fw_flap_r"]] = (pv * np.array([-1.0, 1.0, 1.0]), ax * np.array([1.0, -1.0, -1.0]),
                                           float(fl["straight"]))
        if rw:
            rots[reg.PART["rw_flap"]] = (np.array(rw["pivot"], dtype=np.float64),
                                         np.array(rw.get("axis", [1, 0, 0]), dtype=np.float64), float(rw["straight"]))
        self.info = {int(k): {"pivot_game": [round(float(c), 4) for c in v[0]],
                              "axis_game": [round(float(c), 4) for c in v[1]], "angle_rad": v[2], "verts": {}}
                     for k, v in rots.items()}
        self._orig = {}
        for name in lod_names:
            obj = objects.get(name)
            if obj is None or obj.type != "MESH":
                continue
            me = obj.data
            _, _, part, _ = decode_padok(me)
            vidx = np.zeros(len(me.loops), dtype=np.int64)
            me.loops.foreach_get("vertex_index", vidx)
            mw = np.array(obj.matrix_world, dtype=np.float64)
            for pid, (pv, ax, ang) in rots.items():
                verts = np.unique(vidx[part == pid])
                if len(verts) == 0:
                    continue
                self.jobs.append((obj, verts, pv, ax, ang, mw))
                self.info[pid]["verts"][name] = int(len(verts))
                if obj.name not in self._orig:
                    co = np.zeros(len(me.vertices) * 3, dtype=np.float64)
                    me.vertices.foreach_get("co", co)
                    self._orig[obj.name] = (obj, co)

    def corner(self):
        for obj, co in self._orig.values():
            obj.data.vertices.foreach_set("co", co)
            obj.data.update()

    def straight(self):
        self.corner()
        for obj, verts, pv, ax, ang, mw in self.jobs:
            co = np.zeros(len(obj.data.vertices) * 3, dtype=np.float64)
            obj.data.vertices.foreach_get("co", co)
            co = co.reshape(-1, 3)
            piv_b = np.asarray(game_to_blender(pv), dtype=np.float64)
            ax_b = np.asarray(game_to_blender(ax), dtype=np.float64)
            ax_b = ax_b / np.linalg.norm(ax_b)
            R = np.array(Matrix.Rotation(ang, 3, Vector(ax_b.tolist())), dtype=np.float64)
            Pw = co[verts] @ mw[:3, :3].T + mw[:3, 3]
            Pw = (Pw - piv_b) @ R.T + piv_b
            inv = np.linalg.inv(mw)
            co[verts] = Pw @ inv[:3, :3].T + inv[:3, 3]
            obj.data.vertices.foreach_set("co", co.ravel())
            obj.data.update()


def _world_gradient(scene, lo, hi, lo_pos=0.45, hi_pos=0.75, coord="Generated", axis="Z"):
    if scene.world is None:
        scene.world = bpy.data.worlds.new("p26_review")
    w = scene.world
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*lo, 1)
    ramp.color_ramp.elements[1].color = (*hi, 1)
    ramp.color_ramp.elements[0].position = lo_pos
    ramp.color_ramp.elements[1].position = hi_pos
    nt.links.new(tc.outputs[coord], sep.inputs[0])
    nt.links.new(sep.outputs[axis], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0
    wo = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], wo.inputs["Surface"])


def _sun(scene, name, rot_deg, energy, angle_deg):
    ld = bpy.data.lights.get(name) or bpy.data.lights.new(name, "SUN")
    ld.energy = energy
    ld.angle = math.radians(angle_deg)
    lo = bpy.data.objects.get(name) or bpy.data.objects.new(name, ld)
    lo.rotation_euler = tuple(math.radians(a) for a in rot_deg)
    if lo.name not in scene.collection.objects:
        scene.collection.objects.link(lo)
    return lo


def _plane(scene, name, half, rgb_lin, rough, spec=0.0):
    ob = bpy.data.objects.get(name)
    if ob is not None:
        return ob
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-half, -half, 0), (half, -half, 0), (half, half, 0), (-half, half, 0)], [], [(0, 1, 2, 3)])
    ob = bpy.data.objects.new(name, me)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*rgb_lin, 1)
    p.inputs["Roughness"].default_value = rough
    p.inputs["Specular IOR Level"].default_value = spec
    me.materials.append(m)
    scene.collection.objects.link(ob)
    return ob


STUDIO = {  # the w1 review studio (build/w1-fyi render_fyi.py), so wave-2 renders compare 1:1 with the wave-1 sheets
    "light": {"sky": ((0.30, 0.31, 0.33), (0.80, 0.82, 0.86)), "ground": (0.28, 0.29, 0.30)},
    # a dark seamless for ad plates: the red canvas and the white marks carry the frame
    "dark": {"sky": ((0.018, 0.019, 0.022), (0.075, 0.078, 0.086)), "ground": (0.010, 0.0105, 0.012)},
}


def _area(scene, name, loc, target, size, energy):
    """A square area light at `loc` (Blender frame) aimed at `target`."""
    ld = bpy.data.lights.get(name) or bpy.data.lights.new(name, "AREA")
    ld.shape = "SQUARE"
    ld.size = float(size)
    ld.energy = float(energy)
    lo = bpy.data.objects.get(name) or bpy.data.objects.new(name, ld)
    lo.location = Vector(loc)
    lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    if lo.name not in scene.collection.objects:
        scene.collection.objects.link(lo)
    return lo


# Lights per backdrop (review_eevee.set_world shows exactly these). W2 gate fix r1 (brand-ads r1, minor 'dark ad
# plates'): on the dark seamless the two small suns left the navy band and the carbon floor sunk into the backdrop (navy
# vs backdrop ~2.0:1) and streaked the dark gloss surfaces white. The dark studio is now a large soft area key from the
# ad cameras' side (front-left, high) and a faint top fill as the ground bounce; the light studio keeps the w1 key + rim
# suns (the w1 sheets stay comparable). No low rear kicker: from the feed cameras its mirror image lands on the engine
# cover's rear flank and washed out the lockup's 'док' (light probe, W2 gate fix r1); the floor edge and the navy band
# still read against the backdrop without it.
STUDIO_LIGHTS = {"light": ("rv_key", "rv_rim"), "dark": ("rv_dk_key", "rv_dk_fill")}
# W2 gate fix r2 (brand-ads r2, minor): in a rear-3/4 dark plate the far RW endplate's inner face (navy gloss) mirrored
# the 4 m key into a near-white patch. Same power from a 9 m panel: the mirror image has ~1/5 the radiance (the patch
# no longer clips), the diffuse light on the car is unchanged in direction and total
DARK_KEY = {"loc": (3.6, -4.2, 4.6), "size": 9.0, "energy": 1100.0}
# W2 gate fix r2 (brand-ads r2, minor 'test-rig backdrop'): the ad plates (review_eevee ads set) stand on a seamless
# "infinity" studio - a 1 km ground (the 60 m plane's far edge cut a hard horizon behind the car) under a world whose
# horizon colour IS the lit ground's rendered tone (COVE_HORIZON, sampled from the ad plates), so floor and backdrop
# meet without a line and the backdrop only brightens / darkens well above the horizon. (A modelled bowl was tried
# first: its sun-lit floor and shaded cove wall read as a stage ring.) The other sets keep the w1 plane + sky, so their
# sheets stay comparable.
# Scene-linear values: the lit far ground renders (0.283, 0.296, 0.310) display-linear in the light ad plates, and PBR
# Neutral subtracts its 0.04 toe offset, so the horizon colour is that + 0.04; above it the backdrop darkens a little
# (a studio wall); the dark studio's far floor is near black
COVE_HORIZON = {"light": ((0.323, 0.336, 0.350), (0.26, 0.27, 0.285)), "dark": ((0.0008, 0.0012, 0.0022),
                                                                            (0.0, 0.0, 0.0005))}


def _cove(scene, name, rgb_lin, rough):
    """The infinity-studio ground: a 1 km plane in the ground's material."""
    ob = _plane(scene, name, 1000.0, rgb_lin, rough, 0.0)
    ob.data.materials[0].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*rgb_lin, 1)
    return ob


# W2 gate fix r3 (brand-ads r3: major 'the dark studio washes out the lockup', minors 'grey test rig, horizon step,
# knife-edged shadows'): the ad plates get their own product-shot rig, used by the cove studios only (the other sets
# keep the w1 studio so their sheets stay comparable).
# - Lights are placed by where the engine-cover lockup panels (normal FIA (0, -+0.771, 0.637)) MIRROR them into the ad
#   cameras: for the front-3/4 plates the 50 deg panels reflect the sky at azimuth 52-67 deg / elevation 29-37 deg on
#   the camera's side (rear-left for a left plate), for the follow plate at -68 / 24 deg (front-left); a key there
#   puts its specular lobe over the whole lockup. The key is therefore a large OVERHEAD scrim (centred at the zenith,
#   8 m at 5.5 m: >= 30 deg off every mirror direction, n.l = 0.64 on both lockup panels, so the two sides light
#   equally - an off-centre scrim left the far-side lockup at ~2.3:1 in the top story - and dim per unit area, so the
#   spine's highlight in the top view stays soft), with
#   two low front fills on the car's left and right well away from those directions and a faint high rear kicker for
#   the silhouette. Areas are soft (jittered shadows): no knife-edged shadows with light holes from the wing gaps.
#   The light and dark studios light the car IDENTICALLY (only the backdrop differs), so a plate reads the same on both.
# - Exposure: the r3 panel's salmon-pink cover was over-exposure as much as gloss - Khronos PBR Neutral desaturates a
#   colour pushed past its compression point, so the red canvas must stay under it; the energies below are
#   calibrated on the plates for that (build/w2-gate-fix-r3 rig runs).
# - What the camera sees and what the car reflects are separated: the backdrop is GEOMETRY (an emissive dome graded by
#   elevation + the cove floor, the dome's horizon colour plus what the lights add near the car, so there is no
#   horizon line), while the world - all the paint reflects with screen-space ray tracing off - is a dim neutral
#   environment ("env"). A white cove world mirrored into the clear coat at grazing angles was the other half of the
#   wash on the light plates.
# (name, azimuth deg [Blender: 0 = the car's left, -90 = ahead, 90 = behind, 180 = right], elevation deg, distance m,
#  size m, energy W) aimed at AD_TARGET
AD_TARGET = (0.0, 0.0, 0.40)
AD_LIGHTS = (("rv_ad_scrim", -90.0, 90.0, 5.5, 8.0, 470.0), ("rv_ad_fill_l", -15.0, 24.0, 7.0, 3.0, 135.0),
             ("rv_ad_fill_r", -165.0, 24.0, 7.0, 3.0, 135.0), ("rv_ad_kick", 90.0, 55.0, 7.0, 2.0, 70.0))
AD_RIG = {
    # light: floor ~L* 88 at the car, the dome L* ~84 at the horizon falling to ~L* 70 at the top
    "light": {"floor": (0.42, 0.42, 0.425), "horizon": (0.56, 0.565, 0.575), "top": (0.40, 0.405, 0.415),
              "env": (0.045, 0.047, 0.050), "lights": AD_LIGHTS},
    "dark": {"floor": (0.012, 0.0125, 0.014), "horizon": (0.0010, 0.0013, 0.0022), "top": (0.0, 0.0, 0.0006),
             "env": (0.012, 0.0125, 0.014), "lights": AD_LIGHTS},
}
AD_DOME_R = 400.0
STUDIO_LIGHTS.update({f"{b}_cove": tuple(ln[0] for ln in AD_RIG[b]["lights"]) for b in AD_RIG})
AD_BACKDROP = ("rv_ad_cove", "rv_ad_dome")  # the studio meshes the ad plates keep visible


def _ad_light(scene, name, az, el, dist, size, energy):
    a, e = math.radians(az), math.radians(el)
    t = Vector(AD_TARGET)
    loc = t + dist * Vector((math.cos(e) * math.cos(a), math.cos(e) * math.sin(a), math.sin(e)))
    lo = _area(scene, name, tuple(loc), tuple(t), size, energy)
    ld = lo.data
    ld.use_shadow = True
    if hasattr(ld, "use_shadow_jitter"):
        ld.use_shadow_jitter = True  # soft area shadows (accumulated over the render samples)
    if hasattr(ld, "shadow_maximum_resolution"):
        ld.shadow_maximum_resolution = 0.002
    return lo


def _ad_mesh(scene, name, verts, faces):
    ob = bpy.data.objects.get(name)
    if ob is None:
        me = bpy.data.meshes.new(name)
        me.from_pydata(verts, [], faces)
        ob = bpy.data.objects.new(name, me)
        me.materials.append(bpy.data.materials.new(name))
        scene.collection.objects.link(ob)
    if name == "rv_ad_dome" and hasattr(ob, "visible_shadow"):
        ob.visible_shadow = False  # the dome never shadows the car or the floor
    m = ob.data.materials[0]
    m.use_nodes = True
    m.node_tree.nodes.clear()
    return ob, m.node_tree


def _rgb(nt, c):
    n = nt.nodes.new("ShaderNodeRGB")
    n.outputs[0].default_value = (*c, 1)
    return n.outputs[0]


def _elev_colour(nt, rig):
    """horizon -> top colour by the elevation of the shaded point seen from the car (z / |p|, smoothstep 0.02..0.75)."""
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    vn = nt.nodes.new("ShaderNodeVectorMath")
    vn.operation = "NORMALIZE"
    nt.links.new(geo.outputs["Position"], vn.inputs[0])
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(vn.outputs["Vector"], sep.inputs[0])
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.interpolation_type = "SMOOTHSTEP"
    mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = 0.02, 0.75
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    return _mix_rgb(nt, mr.outputs["Result"], _rgb(nt, rig["horizon"]), _rgb(nt, rig["top"]))


def _ad_backdrop(scene, rig):
    """The emissive dome (an inward-facing sphere cap of AD_DOME_R) and the cove floor. The floor is the dome's
    horizon colour as Emission PLUS a Principled layer (albedo rig["floor"]) that only the studio lights reach: near the
    car it adds the bright lit floor and its soft contact shadow, far out it adds nothing, so the floor meets the dome
    at exactly its horizon colour - no line, no darker ring (a mix fade left one where the lights no longer reach)."""
    seg, ring = 48, 16
    verts, faces = [], []
    for j in range(ring + 1):  # from just below the horizon (-0.05 rad) to the zenith
        e = -0.05 + (math.pi / 2 + 0.05) * j / ring
        for i in range(seg):
            a = 2 * math.pi * i / seg
            verts.append((AD_DOME_R * math.cos(e) * math.cos(a), AD_DOME_R * math.cos(e) * math.sin(a),
                          AD_DOME_R * math.sin(e)))
    for j in range(ring):
        for i in range(seg):
            a, b = j * seg + i, j * seg + (i + 1) % seg
            faces.append((a, a + seg, b + seg, b))
    dome, nt = _ad_mesh(scene, "rv_ad_dome", verts, faces)
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(_elev_colour(nt, rig), em.inputs["Color"])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    h = AD_DOME_R * 1.2
    floor, nt = _ad_mesh(scene, "rv_ad_cove", [(-h, -h, 0), (h, -h, 0), (h, h, 0), (-h, h, 0)], [(0, 1, 2, 3)])
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (*rig["floor"], 1)
    bsdf.inputs["Roughness"].default_value = 0.85
    bsdf.inputs["Specular IOR Level"].default_value = 0.0
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*rig["horizon"], 1)
    add = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(em.outputs["Emission"], add.inputs[0])
    nt.links.new(bsdf.outputs["BSDF"], add.inputs[1])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(add.outputs["Shader"], out.inputs["Surface"])
    return floor


def studio_world(scene, backdrop="light", cove=False):
    """Gradient world, the backdrop's lights (STUDIO_LIGHTS), a 60 m shadow-catching ground (specular 0: a shadow
    catcher, not a mirror) - or, with cove=True, the ad plates' product studio (AD_RIG: overhead scrim + fills, the
    fading cove floor `rv_ad_cove`, a horizon-matched world; W2 gate fix r3). Returns the ground object (the one review
    renders keep visible)."""
    st = STUDIO[backdrop]
    if cove:
        rig = AD_RIG[backdrop]
        _world_gradient(scene, rig["env"], rig["env"], 0.0, 1.0)  # the reflected / ambient environment only
        for ln in rig["lights"]:
            _ad_light(scene, *ln)
        return _ad_backdrop(scene, rig)
    _world_gradient(scene, *st["sky"])
    if backdrop == "dark":
        _area(scene, "rv_dk_key", DARK_KEY["loc"], (0.0, 0.0, 0.45), DARK_KEY["size"], DARK_KEY["energy"])
        _area(scene, "rv_dk_fill", (0.0, 0.0, 6.0), (0.0, 0.0, 0.0), 3.0, 90.0)
    else:
        _sun(scene, "rv_key", (50, 0, 35), 3.2, 8)
        _sun(scene, "rv_rim", (60, 0, 200), 1.6, 8)
    if cove:
        return _cove(scene, "rv_cove", st["ground"], 0.8)
    g = _plane(scene, "rv_ground", 30.0, st["ground"], 0.8, 0.0)
    g.data.materials[0].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*st["ground"], 1)
    return g


def phone_world(scene):
    """The phone panels' world: sky gradient (window Y), one sun, a 2 km asphalt plane #3A3B3D (roughness 0.9)."""
    _world_gradient(scene, (0.42, 0.50, 0.58), (0.20, 0.34, 0.60), 0.0, 0.5, coord="Window", axis="Y")
    _sun(scene, "rv_phone_sun", (40, 0, 150), 3.0, 2)
    return _plane(scene, "rv_asphalt", 1000.0, reg.hex_to_linear("#3A3B3D"), 0.9, 0.5)


def eevee_setup(scene, samples, filter_px=1.5, dither=1.0):
    scene.render.engine = "BLENDER_EEVEE"
    ee = scene.eevee
    ee.taa_render_samples = int(samples)
    for attr, v in (("use_shadows", True), ("use_raytracing", False), ("shadow_ray_count", 2), ("use_fast_gi", True)):
        if hasattr(ee, attr):
            setattr(ee, attr, v)
    scene.render.filter_size = float(filter_px)
    scene.render.dither_intensity = float(dither)
    set_neutral_view(scene)


def look_camera(scene, name, eye_b, target_b, hfov=None, ortho=None, up_b=(0.0, 0.0, 1.0), clip=(0.05, 3000.0)):
    """A camera at `eye_b` looking at `target_b` (Blender frame); HORIZONTAL sensor fit, so hfov is the width's FOV at
    any aspect (portrait frames included)."""
    cd = bpy.data.cameras.new(name)
    cd.sensor_fit = "HORIZONTAL"
    cd.sensor_width = 36.0
    cd.clip_start, cd.clip_end = clip
    if ortho is not None:
        cd.type = "ORTHO"
        cd.ortho_scale = float(ortho)
    else:
        cd.type = "PERSP"
        cd.lens = 18.0 / math.tan(math.radians(hfov) / 2.0)
    obj = bpy.data.objects.new(name, cd)
    scene.collection.objects.link(obj)
    e, t, up = Vector(tuple(eye_b)), Vector(tuple(target_b)), Vector(tuple(up_b))
    fwd = (t - e).normalized()
    if abs(fwd.dot(up.normalized())) > 0.999:
        raise ValueError(f"camera {name}: the up hint is parallel to the view direction")
    right = fwd.cross(up).normalized()
    tu = right.cross(fwd).normalized()
    obj.matrix_world = Matrix.Translation(e) @ Matrix((right, tu, -fwd)).transposed().to_4x4()
    return obj


def project(cam, pts, w, h):
    """NDC x, y (y up) and depth of Blender-frame points for a camera (HORIZONTAL sensor fit, no shift)."""
    mw = np.array(cam.matrix_world, dtype=np.float64)
    R, C = mw[:3, :3], mw[:3, 3]
    rel = (pts - C) @ R  # camera-local: x right, y up, -z forward
    depth = -rel[:, 2]
    cd = cam.data
    if cd.type == "ORTHO":
        hw = cd.ortho_scale / 2.0
        return rel[:, 0] / hw, rel[:, 1] / (hw * h / w), depth
    tan_h = 18.0 / cd.lens
    return rel[:, 0] / (depth * tan_h), rel[:, 1] / (depth * tan_h * h / w), depth


def autoframe(cam, pts, w, h, safe_ndc, iters=80, tol=1e-4):
    """Move the camera along its own axes (and set the ortho scale) so the projected bounding box of `pts` (Blender
    frame, N x 3) fills the safe rectangle (NDC x0, x1, y0, y1; y up) - touching it on the limiting axis - and is centred
    in it. The view direction and the FOV never change. Returns the achieved box and the camera distance."""
    sx0, sx1, sy0, sy1 = safe_ndc
    scx, scy, shx, shy = (sx0 + sx1) / 2, (sy0 + sy1) / 2, (sx1 - sx0) / 2, (sy1 - sy0) / 2
    for _ in range(iters):
        x, y, z = project(cam, pts, w, h)
        if (z <= 0).any():
            raise ValueError(f"{cam.name}: car points behind the camera while framing")
        bx0, bx1, by0, by1 = x.min(), x.max(), y.min(), y.max()
        cx, cy = (bx0 + bx1) / 2, (by0 + by1) / 2
        fill = max((bx1 - bx0) / 2 / shx, (by1 - by0) / 2 / shy)
        mw = np.array(cam.matrix_world, dtype=np.float64)
        R, C = mw[:3, :3], mw[:3, 3].copy()
        right, up, back = R[:, 0], R[:, 1], R[:, 2]
        if cam.data.type == "ORTHO":
            hw = cam.data.ortho_scale / 2.0
            C += right * (cx - scx) * hw + up * (cy - scy) * hw * h / w
            cam.data.ortho_scale *= fill
        else:
            zc = float(np.median(z))
            tan_h = 18.0 / cam.data.lens
            C += right * (cx - scx) * zc * tan_h + up * (cy - scy) * zc * tan_h * h / w
            C += back * zc * (fill - 1.0)  # move so the median depth scales with the fill
        cam.matrix_world = Matrix.Translation(Vector(C.tolist())) @ Matrix(R.tolist()).to_4x4()
        if abs(fill - 1.0) < tol and abs(cx - scx) < tol and abs(cy - scy) < tol:
            break
    x, y, z = project(cam, pts, w, h)
    return {"ndc_box": [round(float(v), 4) for v in (x.min(), x.max(), y.min(), y.max())],
            "safe_ndc": [round(float(v), 4) for v in safe_ndc], "median_depth_m": round(float(np.median(z)), 3),
            "ortho_scale": round(float(cam.data.ortho_scale), 4) if cam.data.type == "ORTHO" else None}


def world_points(objects, names, step=3):
    """World-space vertices of the named mesh objects (every `step`-th vertex): the car for auto-framing."""
    out = []
    for n in sorted(names):
        o = objects.get(n)
        if o is None or o.type != "MESH":
            continue
        co = np.zeros(len(o.data.vertices) * 3, dtype=np.float64)
        o.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)[::step]
        mw = np.array(o.matrix_world, dtype=np.float64)
        out.append(co @ mw[:3, :3].T + mw[:3, 3])
    return np.concatenate(out) if out else np.zeros((0, 3))


WORLD_MESHES = ("rv_ground", "rv_cove", "rv_asphalt", "rv_ad_cove", "rv_ad_dome")


def show_only(objects, names, keep=()):
    """Render visibility: the named car meshes plus `keep` (ground, lights); every other mesh hidden. W2 gate fix r2
    (phone-rivals r2, minor): the world planes are looked up in bpy.data, not in `objects` - a caller's dict captured
    before a world was built missed them, so the phone aero gate rendered on the studio ground left over from an earlier
    set; every world mesh not in `keep` is hidden now."""
    for n, o in objects.items():
        if o.type == "MESH":
            o.hide_render = not (n in names or n in keep)
    for n in WORLD_MESHES:
        o = bpy.data.objects.get(n)
        if o is not None:
            o.hide_render = n not in keep


def render_png(scene, cam, path, w, h, transparent=False, view="Khronos PBR Neutral"):
    scene.render.resolution_x, scene.render.resolution_y = int(w), int(h)
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = bool(transparent)
    s = scene.render.image_settings
    s.file_format = "PNG"
    s.color_mode = "RGBA" if transparent else "RGB"
    s.color_depth = "8"
    scene.view_settings.view_transform = view
    scene.view_settings.look = "None"
    scene.camera = cam
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    return str(path)


def load_png(path):
    """RGBA float array (h, w, 4), TOP row first (flipped from Blender's bottom-up pixel order)."""
    return _load(path)[::-1]
