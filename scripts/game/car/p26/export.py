# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender scene assembly, glTF export (spec 5.3 step 5) and a GLB reader for the self-checks.

Objects live in two collections: EXPORT (root empty `padok_car`, the node meshes, the four wheel empties) and
REVIEW (render-only: suspension links at LOD0, a helmet stand-in). Mesh data is identity-transformed; only the
wheel empties carry a translation (hub, identity rotation) and their tyre meshes are hub-local.
COLOR_0 is the FLOAT_COLOR corner attribute `padok` (never BYTE_COLOR: sRGB-converted on export).
"""
import json
import struct

import bpy
import numpy as np

from . import registry as reg
from .frame import game_to_blender

EXPORT_COLLECTION = "EXPORT"
REVIEW_COLLECTION = "REVIEW"


# ==================================================================== scene
def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    return scene


def collection(name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def make_materials():
    mats = {}
    for name, spec in reg.MATERIALS.items():
        mat = bpy.data.materials.new(name)
        mat.use_backface_culling = True  # -> glTF doubleSided: false
        lin = reg.hex_to_linear(spec["base"])
        mat.diffuse_color = (*lin, 1.0)
        mat.roughness = float(spec.get("rough", 0.5))
        mat.metallic = float(spec.get("metal", 0.0))
        tree = getattr(mat, "node_tree", None)
        if tree is not None:
            bsdf = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf is not None:
                bsdf.inputs["Base Color"].default_value = (*lin, 1.0)
                bsdf.inputs["Roughness"].default_value = float(spec.get("rough", 0.5))
                bsdf.inputs["Metallic"].default_value = float(spec.get("metal", 0.0))
        mats[name] = mat
    return mats


def empty(name, col, parent=None, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.1
    obj.location = location
    col.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def contract_uvs(md, keep_all=False):
    """TEXCOORD_0 per spec 3.4: planar UVs on mark / number panels only, 0 everywhere else (glass keeps 0-1)."""
    C = md.n_corners()
    if md.uv is None:
        return np.zeros((C, 2))
    if keep_all:
        return md.uv
    _, cf, _ = md.corner_arrays()
    keep = np.isin(md.flag[cf], (reg.FLAG["marks"], reg.FLAG["number"]))
    uv = np.zeros((C, 2))
    uv[keep] = md.uv[keep]
    return uv


def colour_data(md, light_node=False):
    """COLOR_0 per corner: R AO (1.0 until the wave-2 bake), G flag / 4, B part (or light) id / 8, A region / 8."""
    _, cf, _ = md.corner_arrays()
    cols = np.empty((len(cf), 4), dtype=np.float32)
    cols[:, 0] = 1.0
    cols[:, 1] = md.flag[cf] / 4.0
    cols[:, 2] = md.part[cf] / 8.0
    cols[:, 3] = md.region[cf] / 8.0
    return cols


def mesh_object(name, md, frame, material, col, parent=None, hub_blender=None, keep_uv=False, angle=40.0, tags=True):
    """MeshData (FIA mm) -> Blender object in game metres (Blender axes). Returns the object."""
    V = frame.to_blender(md.v)
    if hub_blender is not None:
        V = V - np.asarray(hub_blender)[None, :]
    me = bpy.data.meshes.new(name)
    me.from_pydata(V.tolist(), [], [list(f) for f in md.faces])
    if len(me.polygons) != md.n_faces or len(me.loops) != md.n_corners():
        raise RuntimeError(f"{name}: from_pydata changed the topology ({len(me.polygons)} vs {md.n_faces} faces)")
    me.polygons.foreach_set("use_smooth", np.ones(md.n_faces, dtype=bool))
    ca = me.color_attributes.new("padok", "FLOAT_COLOR", "CORNER")
    ca.data.foreach_set("color", colour_data(md).ravel())
    me.color_attributes.active_color = ca
    uv = me.uv_layers.new(name="UVMap")
    uv.data.foreach_set("uv", contract_uvs(md, keep_all=keep_uv).astype(np.float32).ravel())
    # normals: analytic loft/sweep normals where present, angle-based elsewhere; FIA dirs -> game -> Blender
    auto = md.corner_normals(angle)
    if md.cn is not None:
        ok = ~np.isnan(md.cn[:, 0])
        auto[ok] = md.cn[ok]
    nb = game_to_blender(frame.dir_to_game(auto))
    nb /= np.maximum(np.linalg.norm(nb, axis=1), 1e-12)[:, None]
    me.normals_split_custom_set([tuple(v) for v in nb])
    me.materials.append(material)
    # Per-face part tags for the standalone validator (validate.py on the saved .blend): a FACE INT attribute
    # `padok_part` indexing the object's `padok_part_names`. The glTF export writes neither (export_attributes and
    # export_extras are off), so the GLB is unchanged.
    names = sorted(set(md.src)) if tags else []
    if tags:
        lookup = {n: i for i, n in enumerate(names)}
        tag = me.attributes.new("padok_part", "INT", "FACE")
        tag.data.foreach_set("value", np.array([lookup[t] for t in md.src], dtype=np.int32))
    me.update()
    obj = bpy.data.objects.new(name, me)
    if tags:
        obj["padok_part_names"] = names
    col.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def _plain(o):
    if isinstance(o, dict):
        return {str(k): _plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_plain(v) for v in o]
    if isinstance(o, np.ndarray):
        return _plain(o.tolist())
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    return o


def build_scene(ctx, mats):
    """EXPORT collection with every LOD's nodes; REVIEW collection with the review-only meshes."""
    frame = ctx.frame
    exp = collection(EXPORT_COLLECTION)
    rev = collection(REVIEW_COLLECTION)
    root = empty("padok_car", exp)
    # generator anchors (hinges, links, stations...) for the standalone validator; not exported (export_extras off)
    root["padok_anchors"] = json.dumps(_plain(ctx.anchors), sort_keys=True)
    # W0-D: the frame (fixed gameScale, bbox-centre x_mid) for the standalone validator and the POV harness
    root["padok_frame_fit"] = json.dumps(_plain(frame.fit_info or {}), sort_keys=True)
    objects = {"padok_car": root}
    from .parts.wheels import hubs as wheel_hubs
    hubs = wheel_hubs(ctx.spec.d)
    wheel_empties = {}
    for w in reg.WHEELS:
        hb = frame.to_blender(np.array([hubs[w]], dtype=np.float64))[0]
        wheel_empties[w] = empty(f"wheel_{w}", exp, root, tuple(hb))
        objects[f"wheel_{w}"] = wheel_empties[w]
    for lod, nodes in ctx.nodes.items():
        for name, md in nodes.items():
            if md is None or md.n_faces == 0:
                continue
            mat = mats[reg.NODE_MATERIAL[name]]
            if name in reg.HUB_LOCAL_NODES:
                w = reg.HUB_LOCAL_NODES[name]
                obj = mesh_object(name, md, frame, mat, exp, parent=wheel_empties[w], tags=(lod == 0),
                                  hub_blender=np.array(wheel_empties[w].location))
            else:
                obj = mesh_object(name, md, frame, mat, exp, parent=root, keep_uv=(name == "mirror_glass"),
                                  tags=(lod == 0))  # the validator checks LOD0; lower LODs re-use its tags
            objects[name] = obj
    for name, md in ctx.preview.items():
        objects["review_" + name] = mesh_object("review_" + name, md, frame, mats["padok_paint"], rev)
    bpy.context.view_layer.update()
    return objects


# ==================================================================== export
def export_glb(path):
    """glTF settings per spec 5.3 step 5: apply modifiers, COLOR_0 = `padok` by name, no cameras, no compression."""
    lc = next(c for c in bpy.context.view_layer.layer_collection.children if c.name == EXPORT_COLLECTION)
    bpy.context.view_layer.active_layer_collection = lc
    kw = dict(filepath=str(path), export_format="GLB", use_active_collection=True, use_active_collection_with_nested=True,
              use_selection=False, use_visible=False, use_renderable=False, export_yup=True, export_apply=True,
              export_extras=False, export_normals=True, export_texcoords=True, export_tangents=False,
              export_materials="EXPORT", export_vertex_color="NAME", export_vertex_color_name="padok",
              export_all_vertex_colors=False, export_active_vertex_color_when_no_material=False,
              export_attributes=False, export_cameras=False, export_lights=False, export_animations=False,
              export_skins=False, export_morph=False, export_draco_mesh_compression_enable=False,
              export_meshopt_compression_enable=False, export_use_gltfpack=False, use_mesh_edges=False,
              use_mesh_vertices=False, export_image_format="NONE", export_shared_accessors=False)
    props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    dropped = sorted(k for k in kw if k not in props)
    for k in dropped:
        kw.pop(k)
    res = bpy.ops.export_scene.gltf(**kw)
    return {"result": sorted(res), "dropped_options": dropped, "options": {k: v for k, v in kw.items() if k != "filepath"}}


# ==================================================================== GLB reader (self-check)
_CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    data = open(path, "rb").read()
    magic, version, length = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67:
        raise ValueError("not a GLB")
    off, js, binc = 12, None, b""
    while off < length:
        clen, ctype = struct.unpack_from("<II", data, off)
        chunk = data[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode("utf-8"))
        elif ctype == 0x004E4942:
            binc = chunk
        off += 8 + clen
    return js, binc, len(data)


def accessor(js, binc, idx):
    acc = js["accessors"][idx]
    bv = js["bufferViews"][acc["bufferView"]]
    dt = np.dtype(_CT[acc["componentType"]])
    nc = _NC[acc["type"]]
    start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", 0) or dt.itemsize * nc
    count = acc["count"]
    raw = np.frombuffer(binc, dtype=np.uint8, count=stride * (count - 1) + dt.itemsize * nc, offset=start)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(count, dt.itemsize * nc), strides=(stride, 1))
    arr = np.frombuffer(rows.copy().tobytes(), dtype=dt).reshape(count, nc)
    if acc.get("normalized"):
        arr = arr.astype(np.float64) / float(np.iinfo(dt).max)
    return arr, acc


def inspect_glb(path):
    """Per-node bbox in the game frame (= glTF frame), attribute formats, decoded COLOR_0 ids, materials."""
    js, binc, size = read_glb(path)
    nodes = js.get("nodes", [])
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i

    def world_t(i):
        t = np.zeros(3)
        while i is not None:
            n = nodes[i]
            if "rotation" in n or "scale" in n or "matrix" in n:
                rot = n.get("rotation", [0, 0, 0, 1])
                sc = n.get("scale", [1, 1, 1])
                if any(abs(a - b) > 1e-9 for a, b in zip(rot, [0, 0, 0, 1])) or any(abs(s - 1) > 1e-9 for s in sc) \
                        or "matrix" in n:
                    raise ValueError(f"node {n.get('name')} has a rotation/scale/matrix (contract: identity)")
            t = t + np.array(n.get("translation", [0, 0, 0]))
            i = parent.get(i)
        return t

    out = {"bytes": size, "generator": js.get("asset", {}).get("generator"), "nodes": {}, "materials": [],
           "issues": []}
    for m in js.get("materials", []):
        out["materials"].append({"name": m.get("name"), "doubleSided": bool(m.get("doubleSided", False))})
    for i, n in enumerate(nodes):
        name = n.get("name", f"node{i}")
        info = {"translation": [round(v, 6) for v in n.get("translation", [0, 0, 0])],
                "parent": nodes[parent[i]].get("name") if i in parent else None}
        try:
            wt = world_t(i)
        except ValueError as e:
            out["issues"].append(str(e))
            wt = np.zeros(3)
        if "mesh" in n:
            mesh = js["meshes"][n["mesh"]]
            lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
            tris = verts = 0
            attrs, regions, flags, parts = set(), set(), set(), set()
            col_fmt, mats = None, set()
            for prim in mesh["primitives"]:
                attrs |= set(prim["attributes"].keys())
                pos, acc = accessor(js, binc, prim["attributes"]["POSITION"])
                lo = np.minimum(lo, np.array(acc["min"]) + wt)
                hi = np.maximum(hi, np.array(acc["max"]) + wt)
                verts += acc["count"]
                if "indices" in prim:
                    tris += js["accessors"][prim["indices"]]["count"] // 3
                if "material" in prim:
                    mats.add(js["materials"][prim["material"]].get("name"))
                if "COLOR_0" in prim["attributes"]:
                    col, cacc = accessor(js, binc, prim["attributes"]["COLOR_0"])
                    col_fmt = {"type": cacc["type"], "componentType": cacc["componentType"],
                               "normalized": bool(cacc.get("normalized", False))}
                    c = col.astype(np.float64)
                    if c.shape[1] == 4:
                        regions |= set(np.unique(np.rint(c[:, 3] * 8).astype(int)).tolist())
                        flags |= set(np.unique(np.rint(c[:, 1] * 4).astype(int)).tolist())
                        parts |= set(np.unique(np.rint(c[:, 2] * 8).astype(int)).tolist())
                        off_grid = float(np.abs(c[:, 3] * 8 - np.rint(c[:, 3] * 8)).max())
                        if off_grid > 1e-3:
                            out["issues"].append(f"{name}: COLOR_0.A off the 1/8 grid by {off_grid:.4f}")
            info.update({"bbox_min": [round(float(v), 5) for v in lo], "bbox_max": [round(float(v), 5) for v in hi],
                         "tris": tris, "verts": verts, "attributes": sorted(attrs), "color_0": col_fmt,
                         "regions": sorted(regions), "flags": sorted(flags), "part_or_light_ids": sorted(parts),
                         "materials": sorted(m for m in mats if m)})
        out["nodes"][name] = info
    return out


def lod0_extent(glb, lod0_names):
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    for name in lod0_names:
        n = glb["nodes"].get(name)
        if n and "bbox_min" in n:
            lo = np.minimum(lo, n["bbox_min"])
            hi = np.maximum(hi, n["bbox_max"])
    return {"min": [round(float(v), 5) for v in lo], "max": [round(float(v), 5) for v in hi],
            "length_z": round(float(hi[2] - lo[2]), 5), "width_x": round(float(hi[0] - lo[0]), 5),
            "height_y": round(float(hi[1] - lo[1]), 5), "centre_z": round(float(0.5 * (hi[2] + lo[2])), 5),
            "ground_y": round(float(lo[1]), 6)}
