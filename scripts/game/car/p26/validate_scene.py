# SPDX-License-Identifier: GPL-3.0-or-later
"""Scene access for the P26 validator: evaluated meshes by node name (spec §3.2), the frame (Blender ->
FIA mm), per-triangle livery data from the `padok` colour attribute, and the part resolver.

Part resolution (the validator needs sub-parts that the export merges into `body`), in this order:
  1. an object whose custom property `padok_part` equals the key or one of its aliases;
  2. an object named like the key or an alias (Blender's `.001` suffixes ignored), optionally with a side
     suffix `_l`/`_r`/`_left`/`_right` (both sides are merged);
  3. a FACE-domain INT attribute `padok_part` on any node mesh, with the string table in the object's (or
     its mesh's) custom property `padok_part_names`: faces whose name matches the key/alias.
A key whose parts are all absent resolves to None and every rule that needs it reports SKIP.
"""
import json
import math
import re

import bpy
import numpy as np
from mathutils import Vector, bvhtree

import validate_geom as G

# ------------------------------------------------------------------------------------------------ contract

NODE_ROOT = 'padok_car'
NODES_LOD0 = ['body', 'halo', 'halo_pillar', 'cockpit_bead', 'headrest', 'controls', 'mirror_glass', 'lights',
              'wheel_fl_tyre', 'wheel_fr_tyre', 'wheel_rl_tyre', 'wheel_rr_tyre']
NODES_LOD1 = ['body__lod1', 'wheel_fl_tyre__lod1', 'wheel_fr_tyre__lod1', 'wheel_rl_tyre__lod1', 'wheel_rr_tyre__lod1']
NODES_LOD2 = ['body__lod2']
NODE_PROXY = 'shadow_proxy'
WHEELS = ['fl', 'fr', 'rl', 'rr']
MATERIALS = {'body': 'padok_paint', 'halo': 'padok_paint', 'halo_pillar': 'padok_paint',
             'cockpit_bead': 'padok_trim', 'headrest': 'padok_trim', 'controls': 'padok_paint',
             'mirror_glass': 'padok_mirror_glass',
             'lights': 'padok_lights', 'shadow_proxy': 'padok_proxy'}
REGIONS = {0: 'carbon', 1: 'prow', 2: 'crown', 3: 'blade'}
try:  # the generator's registry extends the template (W0: ids 4-7 for direction B); read it, never edit it
    import registry as _REG
    REGIONS = {v: k for k, v in _REG.REGION.items()}
    TYRE_ZONES = {v: k for k, v in getattr(_REG, 'TYRE_ZONE', {}).items()}
    REGISTRY_PALETTES = getattr(_REG, 'PALETTES', {})
except Exception:  # registry absent or not importable: spec 4.1 ids only
    TYRE_ZONES = {}
    REGISTRY_PALETTES = {}
FLAGS = {0: 'default', 1: 'marks', 2: 'metal', 3: 'number', 4: 'satin'}  # D5-REVISED: flag 4 = satin (was 'matte')
PART_IDS = {0: 'body', 1: 'fw_flap_l', 2: 'fw_flap_r', 3: 'rw_flap', 4: 'upright_fl', 5: 'upright_fr',
            6: 'upright_rl', 7: 'upright_rr'}

PART_ALIASES = {
    'nose_chassis': ['nose_chassis', 'nose', 'chassis', 'monocoque', 'forward_chassis'],
    'cockpit': ['cockpit', 'cockpit_rim', 'cockpit_liner', 'cockpit_shell'],
    'cockpit_bead': ['cockpit_bead', 'bead'],
    'headrest': ['headrest'],
    'halo': ['halo'],
    'halo_pillar': ['halo_pillar', 'pillar'],
    'helmet': ['helmet'],
    'mirror_housing': ['mirror_housing', 'mirror_body', 'mirror_housings', 'housing'],
    'mirror_stay_inner': ['mirror_stay_inner', 'mirror_inner_stay', 'mirror_istay', 'stay', 'inner_stay'],
    'mirror_stay_rear': ['mirror_stay_rear', 'mirror_rear_stay', 'mirror_rstay', 'rear_stay'],
    'mirror_glass': ['mirror_glass', 'glass'],
    'mirrors': ['mirrors'],
    'inlet_cowl': ['inlet_cowl', 'inlet_cowls', 'sidepod_inlet'],
    'rear_body': ['rear_body', 'sidepods', 'sidepod', 'sidepod_body'],
    'louvres': ['louvres', 'louvre'],
    'cooling_exit': ['cooling_exit'],
    'engine_cover_airbox': ['engine_cover_airbox', 'engine_cover', 'airbox', 'roll_hoop', 'spine'],
    'fin': ['fin', 'shark_fin'],
    'floor': ['floor', 'floor_body'],
    'plank': ['plank'],
    'bib': ['bib'],
    'floor_le_device': ['floor_le_device', 'le_device'],
    'wake_boards': ['wake_boards', 'wake_board', 'floor_boards', 'floor_board', 'wake_vane'],
    'floor_foot': ['floor_foot'],
    'diffuser': ['diffuser'],
    'diffuser_fences': ['diffuser_fences', 'diffuser_fence', 'fences'],
    'floor_sidewall': ['floor_sidewall'],  # W1 G3: the diffuser's tunnel walls / Floor Sidewalls (Y 345-357)
    'floor_winglet': ['floor_winglet'],  # W1 G3: the Floor Winglets outboard of the sidewalls
    'front_wing': ['front_wing'],
    'fw_el1': ['fw_el1', 'fw_main', 'fw_mainplane', 'front_wing:el1'],
    'fw_el2': ['fw_el2', 'front_wing:el2'],
    'fw_el3': ['fw_el3', 'front_wing:el3'],
    'fw_flap': ['fw_flap', 'front_wing:flap'],
    'fw_endplate': ['fw_endplate', 'front_wing:endplate'],
    'fw_footplate_inner': ['fw_footplate_inner', 'fw_inner_footplate', 'front_wing:inner_footplate'],
    'fw_footplate_outer': ['fw_footplate_outer', 'fw_outer_footplate', 'front_wing:outer_footplate'],
    'fw_pylon': ['fw_pylon', 'fw_pylons', 'front_wing:pylons'],
    # W1 gate fix r1 (blended footplate): the C3.10.6 combination pieces - the seam between the two footplates and the
    # R10 fillets along the endplate foot; part of the front-wing aggregate, not of any component's own RV
    'fw_fillet': ['fw_fillet', 'front_wing:footplate_seam', 'front_wing:endplate_fillet'],
    'rear_wing': ['rear_wing'],
    'rw_el1': ['rw_el1', 'rw_main', 'rw_mainplane', 'rear_wing:el1'],
    'rw_el2': ['rw_el2', 'rear_wing:el2'],
    'rw_el3': ['rw_el3', 'rear_wing:el3'],
    'rw_flap': ['rw_flap', 'rear_wing:flap'],
    'rw_stub': ['rw_stub', 'rear_wing:stub'],
    'rw_endplate': ['rw_endplate', 'rw_endplates', 'rear_wing:endplate'],
    'rw_pylon': ['rw_pylon', 'rw_pylons', 'rear_wing:pylons'],
    'rw_brace': ['rw_brace', 'brace', 'rear_wing:brace'],
    'tail': ['tail', 'crash_structure', 'tail_lights:tail'],
    'rain_bezel': ['rain_bezel', 'tail_lights:rain_bezel'],
    'exhaust': ['exhaust', 'tailpipe'],
    'exhaust_bracket': ['exhaust_bracket', 'exhaust:bracket', 'tailpipe_bracket'],
    'cam_pos1': ['cam_pos1', 'camera_pos1', 'pos1_camera', 'camera:pos1'],
    'cam_pos2': ['cam_pos2', 'camera_pos2', 'nose_cameras', 'pos2_pods', 'camera:pos2'],
    'cam_pos3': ['cam_pos3', 'camera_pos3', 'pos3_pods', 'camera:pos3'],
    'tcam': ['tcam', 't_cam', 'camera:tcam'],
    'cam_pos6': ['cam_pos6', 'camera_pos6', 'rear_camera', 'camera:pos6'],
    'uprights': ['uprights', 'upright'],
    'suspension': ['suspension', 'links'],
    'body': ['body'],
}
# Aggregates: resolved as the union of their members when the aggregate itself is absent.
AGGREGATES = {
    'front_wing': ['fw_el1', 'fw_el2', 'fw_el3', 'fw_flap', 'fw_endplate', 'fw_footplate_inner', 'fw_footplate_outer', 'fw_pylon',
                   'fw_fillet'],
    'rear_wing': ['rw_el1', 'rw_el2', 'rw_el3', 'rw_flap', 'rw_stub', 'rw_endplate', 'rw_pylon', 'rw_brace'],
    'floor': ['floor', 'plank', 'bib', 'floor_le_device', 'wake_boards', 'floor_foot'],
}
SIDE_SUFFIX = re.compile(r'(_l|_r|_left|_right)$')
ALL_ALIASES = {a: k for k, v in PART_ALIASES.items() for a in v if ':' not in a}


def clean_name(name):
    return re.sub(r'\.\d{3}$', '', name).lower()


def name_matches(name, key):
    """Does a part tag (object name or face-table entry) belong to `key`? Tags may be 'part', 'part:sub' or
    'part__sub' (the generator's src names, e.g. 'floor:plank', 'mirrors:housing'), with an optional side suffix.
    'part:sub' belongs to the key its sub names when the sub is itself a known part (e.g. 'floor:plank' -> plank),
    otherwise to the key of its part (e.g. 'cockpit:tub' -> cockpit)."""
    aliases = set(PART_ALIASES.get(key, [key]))
    n = SIDE_SUFFIX.sub('', clean_name(name))
    if re.search(r'__lod\d$', n):
        return False  # LOD nodes are never part tags
    for prefix in ('part_', 'review_'):
        if n.startswith(prefix):
            n = n[len(prefix):]
    if n in aliases or n.replace('__', ':') in aliases:
        return True
    if n in ALL_ALIASES or ':' in n and any(n == a for v in PART_ALIASES.values() for a in v):
        return False  # the exact tag belongs to another key
    for sep in (':', '__'):
        if sep in n:
            head, sub = n.split(sep, 1)
            sub = SIDE_SUFFIX.sub('', sub)
            if sub in ALL_ALIASES:
                return sub in aliases
            return head in aliases
    return False

# ------------------------------------------------------------------------------------------------ mesh data


class MeshData:
    """A triangle mesh in FIA mm with optional per-triangle livery data."""

    def __init__(self, name, V, T, region=None, flag=None, part=None, uniform=None, uv=None, obj=None, polys=None, tri_poly=None):
        self.name = name
        self.V = np.asarray(V, float)
        self.T = np.asarray(T, np.int64).reshape(-1, 3)
        self.region = region
        self.flag = flag
        self.part = part
        self.uniform = uniform  # dict of per-triangle bool arrays (all 3 corners decode alike)
        self.uv = uv
        self.obj = obj
        self._bvh = None
        # W0-C: the source polygons (quads of the lofts) as vertex-index arrays, and per triangle its polygon. Plane
        # sections for the curvature rules use the polygons: a loft quad between two X-stations is a bilinear patch
        # whose X-plane section is the straight segment between its longitudinal edges, while its triangulation adds
        # a kink at the arbitrary diagonal (validate_geom.slice_polys).
        self.polys = polys
        self.tri_poly = None if tri_poly is None else np.asarray(tri_poly, np.int64)

    def __len__(self):
        return len(self.T)

    @property
    def empty(self):
        return len(self.T) == 0

    def subset(self, mask, name=None):
        mask = np.asarray(mask, bool)
        T = self.T[mask]
        used = np.unique(T)
        remap = -np.ones(len(self.V), np.int64)
        remap[used] = np.arange(len(used))

        def cut(a):
            return None if a is None else a[mask]
        polys, tri_poly = None, None
        if self.polys is not None and self.tri_poly is not None:
            keep, inv = np.unique(self.tri_poly[mask], return_inverse=True)
            cand = [remap[self.polys[k]] for k in keep]
            if all((c >= 0).all() for c in cand):  # a polygon is kept only whole (its triangles share one part tag)
                polys, tri_poly = cand, inv.reshape(-1)
        return MeshData(name or self.name, self.V[used], remap[T], cut(self.region), cut(self.flag), cut(self.part),
                        None if self.uniform is None else {k: v[mask] for k, v in self.uniform.items()},
                        cut(self.uv), self.obj, polys, tri_poly)

    def transformed(self, fn, name=None):
        m = MeshData(name or self.name, fn(self.V), self.T, self.region, self.flag, self.part, self.uniform, self.uv, self.obj,
                     self.polys, self.tri_poly)
        return m

    def slice(self, axis, value):
        """Plane section loops (validate_geom.slice_mesh format), through the source polygons when known."""
        if self.polys is not None:
            return G.slice_polys(self.V, self.polys, axis, value)
        return G.slice_mesh(self.V, self.T, axis, value)

    def bvh(self):
        if self._bvh is None:
            self._bvh = bvhtree.BVHTree.FromPolygons([Vector(v) for v in self.V], [tuple(int(i) for i in t) for t in self.T],
                                                     all_triangles=True)
        return self._bvh

    def bbox(self):
        return self.V.min(0), self.V.max(0)

    def labels(self):
        """Per-triangle connected-shell ids (cached)."""
        if getattr(self, '_labels', None) is None:
            self._labels = G.components(len(self.V), self.T)
        return self._labels

    def shells_at(self, axis, value):
        return G.section_shells(self.V, self.T, axis, value, self.labels())

    def tri_points(self):
        return self.V[self.T]


def merge(meshes, name='merged'):
    meshes = [m for m in meshes if m is not None and not m.empty]
    if not meshes:
        return None
    Vs, Ts, off = [], [], 0
    attrs = {'region': [], 'flag': [], 'part': []}
    with_polys = all(m.polys is not None and m.tri_poly is not None for m in meshes)
    polys, tri_poly, poff = [], [], 0
    for m in meshes:
        Vs.append(m.V)
        Ts.append(m.T + off)
        if with_polys:
            polys.extend(p + off for p in m.polys)
            tri_poly.append(m.tri_poly + poff)
            poff += len(m.polys)
        off += len(m.V)
        for k in attrs:
            a = getattr(m, k)
            attrs[k].append(a if a is not None else np.full(len(m.T), -1))
    return MeshData(name, np.concatenate(Vs), np.concatenate(Ts), *(np.concatenate(attrs[k]) for k in ('region', 'flag', 'part')),
                    polys=polys if with_polys else None, tri_poly=np.concatenate(tri_poly) if with_polys else None)

# ------------------------------------------------------------------------------------------------ frame

TH = math.atan(52.5 / 3400.0)
S_DESIGN = 0.000849136
XMID_DESIGN = (-1268.13 + 4149.14) / 2.0
HUBS_FIA = {'fl': (0.0, -770.0, 305.0), 'fr': (0.0, 770.0, 305.0), 'rl': (3400.0, -735.0, 255.0), 'rr': (3400.0, 735.0, 255.0)}


def fia_to_game(P, S=S_DESIGN, xmid=XMID_DESIGN):
    """spec/game_frame.py: FIA mm -> game metres (+Z forward, +Y up, +X driver's left)."""
    P = np.atleast_2d(np.asarray(P, float))
    X, Y, Z = P[:, 0], P[:, 1], P[:, 2]
    dz = Z + 47.5
    xr = X * math.cos(TH) - dz * math.sin(TH)
    zr = X * math.sin(TH) + dz * math.cos(TH)
    return np.stack([-Y * S, zr * S, (xmid - xr) * S], 1)


def game_to_fia(Pg, S=S_DESIGN, xmid=XMID_DESIGN):
    Pg = np.atleast_2d(np.asarray(Pg, float))
    Y = -Pg[:, 0] / S
    zr = Pg[:, 1] / S
    xr = xmid - Pg[:, 2] / S
    X = xr * math.cos(TH) + zr * math.sin(TH)
    dz = -xr * math.sin(TH) + zr * math.cos(TH)
    return np.stack([X, Y, dz - 47.5], 1)


def blender_to_game(P):
    """glTF export space: Blender (x, y, z) -> game (x, z, -y)."""
    P = np.atleast_2d(np.asarray(P, float))
    return np.stack([P[:, 0], P[:, 2], -P[:, 1]], 1)


def game_to_blender(Pg):
    Pg = np.atleast_2d(np.asarray(Pg, float))
    return np.stack([Pg[:, 0], -Pg[:, 2], Pg[:, 1]], 1)


class Frame:
    """Maps Blender world coordinates to FIA mm (and to the game frame for the §5.5 'Game frame' rules)."""

    def __init__(self, kind, s=1.0, R=None, t=None, note=''):
        self.kind = kind
        self.s, self.R, self.t = s, (np.eye(3) if R is None else R), (np.zeros(3) if t is None else t)
        self.note = note

    def to_fia(self, P):
        P = np.atleast_2d(np.asarray(P, float))
        return self.s * P @ self.R.T + self.t

    def from_fia(self, P):
        P = np.atleast_2d(np.asarray(P, float))
        return ((P - self.t) @ self.R) / self.s

    def describe(self):
        return {'kind': self.kind, 'scale_blender_to_mm': self.s, 'note': self.note}


def frame_from_kind(kind):
    if kind == 'fia':
        return Frame('fia', note='Blender coordinates are FIA mm')
    if kind == 'fia_m':
        return Frame('fia_m', s=1000.0, note='Blender coordinates are FIA metres')
    if kind == 'game':
        # Blender -> game -> FIA; linear, so express it as a similarity via three probe points.
        probes = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1.0]])
        dst = game_to_fia(blender_to_game(probes))
        s, R, t = G.umeyama(probes, dst)
        return Frame('game', s, R, t, note='glTF export space at game scale (design S and XMID)')
    raise ValueError(f'unknown frame kind {kind}')

# ------------------------------------------------------------------------------------------------ scene


def _decode_corners(me, tl, name):
    """Per-triangle decode of the FLOAT_COLOR CORNER attribute `name` -> region, flag, part, uniformity."""
    attr = me.attributes.get(name)
    if attr is None or attr.domain != 'CORNER' or attr.data_type not in ('FLOAT_COLOR', 'BYTE_COLOR'):
        return None
    col = np.empty(len(attr.data) * 4, np.float32)
    attr.data.foreach_get('color', col)
    col = col.reshape(-1, 4)[tl]  # (m, 3, 4)
    raw = {'flag': col[..., 1] * 4.0, 'part': col[..., 2] * 8.0, 'region': col[..., 3] * 8.0}
    out = {'data_type': attr.data_type}
    uniform = {}
    for key, v in raw.items():
        r = np.rint(v)
        out[key] = r[:, 0].astype(int)
        uniform[key] = (r[:, 0] == r[:, 1]) & (r[:, 1] == r[:, 2])
        uniform[key + '_exact'] = np.abs(v - r).max(axis=1) < 0.02
    out['uniform'] = uniform
    return out


def read_object_mesh(obj, depsgraph, frame, attr_name='padok'):
    """Evaluated mesh of `obj` in FIA mm, triangulated, with livery data. Returns (MeshData, info)."""
    info = {'evaluated': True}
    try:
        ev = obj.evaluated_get(depsgraph)
        me = ev.to_mesh()
        owner = ev
    except Exception:  # not in the view layer: fall back to the raw data
        me = obj.data
        owner = None
        info['evaluated'] = False
    try:
        me.calc_loop_triangles()
        n = len(me.vertices)
        co = np.empty(n * 3, np.float64)
        me.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        M = np.array(obj.matrix_world, float)
        world = co @ M[:3, :3].T + M[:3, 3]
        lt = me.loop_triangles
        tv = np.empty(len(lt) * 3, np.int64)
        lt.foreach_get('vertices', tv)
        tl = np.empty(len(lt) * 3, np.int64)
        lt.foreach_get('loops', tl)
        tp = np.empty(len(lt), np.int64)
        lt.foreach_get('polygon_index', tp)
        tv, tl = tv.reshape(-1, 3), tl.reshape(-1, 3)
        dec = _decode_corners(me, tl, attr_name)
        uv = None
        if me.uv_layers.active is not None:
            uvd = np.empty(len(me.loops) * 2, np.float32)
            me.uv_layers.active.data.foreach_get('uv', uvd)
            uv = uvd.reshape(-1, 2)[tl]
        part_attr = me.attributes.get('padok_part')
        face_part = None
        if part_attr is not None and part_attr.domain == 'FACE' and part_attr.data_type == 'INT':
            fp = np.empty(len(me.polygons), np.int64)
            part_attr.data.foreach_get('value', fp)
            face_part = fp[tp]
        info.update({'attr': None if dec is None else dec['data_type'], 'mat_slots': len(obj.material_slots),
                     'materials': [s.material.name if s.material else None for s in obj.material_slots]})
        lstart = np.empty(len(me.polygons), np.int64)
        me.polygons.foreach_get('loop_start', lstart)
        ltot = np.empty(len(me.polygons), np.int64)
        me.polygons.foreach_get('loop_total', ltot)
        lvert = np.empty(len(me.loops), np.int64)
        me.loops.foreach_get('vertex_index', lvert)
        polys = [lvert[a:a + n] for a, n in zip(lstart, ltot)]
        md = MeshData(clean_name(obj.name), frame.to_fia(world), tv,
                      None if dec is None else dec['region'], None if dec is None else dec['flag'],
                      None if dec is None else dec['part'], None if dec is None else dec['uniform'], uv, obj, polys, tp)
        md.face_part = face_part
        md.poly_index = tp
        md.n_polygons = len(me.polygons)
        md.world_blender = world
        return md, info
    finally:
        if owner is not None:
            owner.to_mesh_clear()


class Scene:
    def __init__(self, ctx=None):
        ctx = ctx or {}
        self.ctx = ctx
        self.bscene = ctx.get('scene') or bpy.context.scene
        self.depsgraph = bpy.context.evaluated_depsgraph_get()
        self.objects = {}
        for ob in sorted(self.bscene.objects, key=lambda o: o.name):
            self.objects.setdefault(clean_name(ob.name), ob)
        self.notes = []
        self.build = ctx.get('build')
        self.src_tags = self._src_tags(self.build)
        self.frame = self.detect_frame(ctx.get('frame'))
        self._mesh_cache = {}
        self._part_cache = {}

    @staticmethod
    def _src_tags(build):
        """{object name: per-polygon part tags} from the generator's BuildContext (LOD0 nodes, in polygon order:
        export.mesh_object builds each Blender mesh from MeshData.faces unchanged)."""
        out = {}
        nodes = getattr(build, 'nodes', None) or {}
        # LOD0 only: the lower LODs and the shadow proxy re-use the same tags on coarser stand-ins.
        for name, md in (nodes.get(0) or {}).items():
            src = getattr(md, 'src', None)
            if src is not None and len(src) and name in NODES_LOD0:
                out[name] = [str(t) for t in src]
        return out

    # -- frame
    def detect_frame(self, forced=None):
        root = self.objects.get(NODE_ROOT)
        prop = None
        for holder in (root, self.bscene):
            if holder is not None and 'padok_frame' in holder.keys():
                prop = str(holder['padok_frame'])
        kind = forced if forced and forced != 'auto' else prop
        if kind and kind != 'auto':
            return frame_from_kind(kind)
        # Wheel hubs: empties first, then the tyre meshes' bounding-box centres.
        hubs = {}
        for w in WHEELS:
            e = self.objects.get(f'wheel_{w}')
            if e is not None and e.type == 'EMPTY':
                hubs[w] = np.array(e.matrix_world.translation, float)
        if len(hubs) < 4:
            for w in WHEELS:
                t = self.objects.get(f'wheel_{w}_tyre')
                if t is not None and t.type == 'MESH':
                    M = np.array(t.matrix_world, float)
                    co = np.array([M[:3, :3] @ np.array(v.co) + M[:3, 3] for v in t.data.vertices])
                    hubs[w] = (co.min(0) + co.max(0)) / 2
        if len(hubs) == 4:
            src = np.array([hubs[w] for w in WHEELS])
            dst = np.array([HUBS_FIA[w] for w in WHEELS])
            s, R, t = G.umeyama(src, dst)
            resid = float(np.abs(s * src @ R.T + t - dst).max())
            fr = Frame('hubs', s, R, t, note=f'similarity fitted to the four wheel hubs (max residual {resid:.2f} mm)')
            fr.hub_residual = resid
            return fr
        # Bounding box heuristics.
        lo = np.full(3, np.inf)
        hi = np.full(3, -np.inf)
        for ob in self.objects.values():
            if ob.type == 'MESH' and len(ob.data.vertices):
                M = np.array(ob.matrix_world, float)
                co = np.empty(len(ob.data.vertices) * 3)
                ob.data.vertices.foreach_get('co', co)
                co = co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
                lo = np.minimum(lo, co.min(0))
                hi = np.maximum(hi, co.max(0))
        ext = hi - lo
        axis = int(np.argmax(ext))
        L = ext[axis]
        if axis == 1 and 3.5 < L < 6.0:
            return frame_from_kind('game')
        if axis == 0 and 3500 < L < 6500:
            return frame_from_kind('fia')
        if axis == 0 and 3.5 < L < 6.5:
            return frame_from_kind('fia_m')
        self.notes.append(f'frame not recognised (longest axis {axis}, length {L:.3f}); assuming FIA mm')
        return frame_from_kind('fia')

    # -- nodes
    def node(self, name):
        return self.objects.get(name)

    def mesh(self, name):
        """MeshData of a node/object by exact (cleaned) name, or None."""
        if name in self._mesh_cache:
            return self._mesh_cache[name]
        ob = self.objects.get(name)
        md = None
        if ob is not None and ob.type == 'MESH':
            md, info = read_object_mesh(ob, self.depsgraph, self.frame)
            md.info = info
        self._mesh_cache[name] = md
        return md

    def node_meshes(self, names):
        return {n: self.mesh(n) for n in names if self.mesh(n) is not None}

    # -- parts
    def _object_matches(self, key):
        aliases = set(PART_ALIASES.get(key, [key]))
        found = []
        node_names = set(NODES_LOD0 + NODES_LOD1 + NODES_LOD2 + [NODE_PROXY])
        for nm, ob in self.objects.items():
            if ob.type != 'MESH':
                continue
            tag = ob.get('padok_part') if hasattr(ob, 'get') else None
            if isinstance(tag, str) and name_matches(tag, key):
                found.append(nm)
                continue
            if name_matches(nm, key) and (nm not in node_names or key in node_names or nm == key):
                found.append(nm)
        return found

    def _face_table_matches(self, key, skip=()):
        out = []
        for nm, tags in self.src_tags.items():
            if nm in skip or nm not in self.objects or self.objects[nm].type != 'MESH' or re.search(r'__lod\d$', nm):
                continue
            md = self.mesh(nm)
            if md is None or getattr(md, 'poly_index', None) is None:
                continue
            uniq = sorted(set(tags))
            hit = {t for t in uniq if name_matches(t, key)}
            if not hit:
                continue
            poly_hit = np.array([t in hit for t in tags], bool)
            n_poly = int(getattr(md, 'n_polygons', md.poly_index.max() + 1))
            if len(poly_hit) != n_poly:
                note = f'{nm}: {len(tags)} src tags for {n_poly} polygons; tags ignored'
                if note not in self.notes:
                    self.notes.append(note)
                continue
            mask = poly_hit[md.poly_index]
            if mask.any():
                out.append(md.subset(mask, name=f'{nm}[{key}]'))
        if out:
            return out
        for nm, ob in self.objects.items():
            # LOD0 nodes only (as for the build's src tags): LOD1 / LOD2 / proxy re-use the tags on coarser stand-ins
            if ob.type != 'MESH' or nm in skip or re.search(r'__lod\d$', nm) or nm == NODE_PROXY:
                continue
            names = ob.get('padok_part_names') or (ob.data.get('padok_part_names') if ob.data is not None else None)
            if not names:
                continue
            names = [str(n).lower() for n in names]
            idx = [i for i, n in enumerate(names) if name_matches(n, key)]
            if not idx:
                continue
            md = self.mesh(nm)
            if md is None or getattr(md, 'face_part', None) is None:
                continue
            mask = np.isin(md.face_part, idx)
            if mask.any():
                out.append(md.subset(mask, name=f'{nm}[{key}]'))
        return out

    def part(self, key):
        """MeshData of a part (merged over objects/face groups), or None when absent."""
        if key in self._part_cache:
            return self._part_cache[key]
        whole = self._object_matches(key)
        pieces = [self.mesh(n) for n in whole]
        pieces += self._face_table_matches(key, skip=set(whole))
        md = merge(pieces, key)
        if md is None and key in AGGREGATES:
            md = merge([self.part(k) for k in AGGREGATES[key] if k != key], key)
        if md is not None:
            md.sources = [p.name for p in pieces if p is not None]
        self._part_cache[key] = md
        return md

    def parts(self, keys):
        return merge([self.part(k) for k in keys], '+'.join(keys))

    def node_faces(self, node, key):
        """The faces of the LOD0 node `node` whose part tag belongs to `key` (name_matches; the build's src tags, else
        the saved .blend's padok_part face attribute), or None when the node carries no tags or no such face. Car wave
        5 (errata E35): the LOD0 `halo_pillar` node also holds the plinth boot (halo:plinth) and the position-1 pod
        (camera:pos1) beside the pillar itself (halo:pillar), so a rule that means the pillar selects its faces."""
        found = self._face_table_matches(key, skip={n for n in self.objects if n != node})
        if not found:
            return None
        return found[0] if len(found) == 1 else merge(found, f'{node}[{key}]')

    def with_part_ids(self, ids, node='body'):
        md = self.mesh(node)
        if md is None or md.part is None:
            return None
        mask = np.isin(md.part, ids)
        return md.subset(mask, name=f'{node}[part {ids}]') if mask.any() else None

    def anchors(self):
        """The generator's FIA-frame anchors (BuildContext.anchors), else the JSON copy the exporter stores on the root
        empty (`padok_anchors`, for standalone runs on the saved .blend), else {}."""
        got = getattr(self.build, 'anchors', None)
        if got:
            return dict(got)
        root = self.objects.get(NODE_ROOT)
        if root is not None and 'padok_anchors' in root.keys():
            try:
                return dict(json.loads(str(root['padok_anchors'])))
            except ValueError:
                return {}
        return {}

    def hinge(self, which):
        """Hinge data {pivot, axis (FIA), straight} from the generator's anchors, an object property or the root's
        `padok` dict; None when absent (the rules then derive it from the design)."""
        an = self.anchors()
        if which in ('fw_l', 'fw_r') and an.get('fw_hinge_right_fia'):
            a, b = (np.array(p, float) for p in an['fw_hinge_right_fia'])
            if which == 'fw_l':
                a[1], b[1] = -a[1], -b[1]
            return {'pivot': a, 'axis': (b - a) / np.linalg.norm(b - a), 'A': a, 'B': b, 'straight': math.nan,
                    'source': 'generator anchors fw_hinge_right_fia'}
        if which == 'rw' and an.get('rw_hinge_fia'):
            return {'pivot': np.array(an['rw_hinge_fia'], float), 'axis': np.array([0, 1.0, 0]), 'straight': math.nan,
                    'source': 'generator anchors rw_hinge_fia'}
        names = {'fw_l': ['fw_flap_l', 'fwflapl'], 'fw_r': ['fw_flap_r', 'fwflapr'], 'rw': ['rw_flap', 'rwflap']}[which]
        for nm in names:
            ob = self.objects.get(nm)
            if ob is not None and 'hinge_pivot' in ob.keys():
                piv = np.array(ob['hinge_pivot'], float)
                ax = np.array(ob['hinge_axis'], float)
                kind = str(ob.get('hinge_frame', 'blender'))
                if kind == 'fia':
                    p_f, a_f = piv, ax
                else:
                    p_f = self.frame.to_fia(piv)[0]
                    a_f = self.frame.to_fia(piv + ax)[0] - p_f
                return {'pivot': p_f, 'axis': a_f / np.linalg.norm(a_f), 'straight': float(ob.get('straight_rad', math.nan)),
                        'source': f'object {nm}'}
        root = self.objects.get(NODE_ROOT)
        if root is not None and 'padok' in root.keys():
            try:
                pad = root['padok']
                pad = json.loads(pad) if isinstance(pad, str) else pad.to_dict()
                key = {'fw_l': 'fwFlapL', 'fw_r': 'fwFlapR', 'rw': 'rwFlap'}[which]
                a = pad['aero'][key]
                if 'pivot' in a:
                    p_g = np.array(a['pivot'], float)
                    ax_g = np.array(a['axis'], float)
                    p_f = game_to_fia(p_g)[0]
                    a_f = game_to_fia(p_g + ax_g * 0.1)[0] - p_f
                    return {'pivot': p_f, 'axis': a_f / np.linalg.norm(a_f), 'straight': float(a.get('straight', math.nan)),
                            'source': 'padok_car["padok"].aero'}
            except Exception:
                return None
        return None
