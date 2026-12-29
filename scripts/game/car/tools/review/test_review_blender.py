# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender checks of the EEVEE review toolkit (p26/render.py), on synthetic data - no build, no font, no atlas file:

  BL -b --factory-startup --python REPO/scripts/game/car/tools/review/test_review_blender.py -- --tmp <ABSOLUTE dir>

1. review material, flat mode, Standard view, rendered pixels (8-bit sRGB, +-2 codes):
   - a flag-1 quad over a synthetic SDF bar (R channel, marks_atlas.py encoding: byte = 255 * (0.5 + d / (2 * 6)),
     positive inside) shows the LIGHT ink inside the bar and the region colour outside it;
   - the same quad with uMarksOn = 0 shows only the region colour; a flag-0 quad under the bar never shows ink;
   - the albedo is multiplied by COLOR_0.R (AO 0.5 on one quad), and uAO = 0 switches that off;
   - flag-3 faces take the number texture (Padok: the atlas; a rival: only a given canvas, never the marks), and
     review-only geometry (review_*) never takes ink;
   - G (red ink) and B (dark ink) channels land with their own inks;
2. AeroPose: Straight rotates part-3 vertices about the pivot by the angle (right-hand rule about +X game), the FW
   right flap (part 2) ends as the exact x-mirror of the left (part 1), part-0 vertices never move, corner() restores
   the coordinates bit for bit;
3. autoframe: a random point cloud ends inside the safe rectangle, touching it on the limiting axis, centred;
4. worlds (W2 gate fix r2 / r3): show_only hides every world mesh not kept, even with a stale object dict; the ad
   studio (p26/render.AD_RIG) is a floor reaching past an emissive dome whose horizon colour is the floor's far colour,
   under a dim reflection world, lit by soft area lights with the scrim at the zenith.
Exit code 1 on any failure.
"""
import argparse
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True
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
from p26.frame import game_to_blender  # noqa: E402

bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} {name}{(' - ' + str(detail)) if detail else ''}", flush=True)


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--tmp", required=True)
    a = ap.parse_args(argv)
    if not Path(a.tmp).is_absolute():
        raise SystemExit("--tmp must be absolute")
    return a


def quad_mesh(name, quads, padok, uvs):
    """quads: list of 4-vertex lists (Blender coords); padok: per-quad RGBA; uvs: per-quad 4 UVs."""
    verts, faces = [], []
    for q in quads:
        faces.append(tuple(range(len(verts), len(verts) + 4)))
        verts.extend(q)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    attr = me.color_attributes.new("padok", "FLOAT_COLOR", "CORNER")
    cols = np.array([padok[f] for f in range(len(faces)) for _ in range(4)], dtype=np.float32)
    attr.data.foreach_set("color", cols.ravel())
    uv = me.uv_layers.new(name="UVMap")
    uv.data.foreach_set("uv", np.array([u for f in uvs for u in f], dtype=np.float32).ravel())
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def synthetic_atlas(tmp):
    """64 x 16 atlas: R = a vertical bar |x - 20| < 6 px, G = a bar |x - 44| < 6, B = empty (0 = far outside)."""
    W, H = 64, 16
    x = np.arange(W) + 0.5
    img = np.zeros((H, W, 4), dtype=np.float32)
    for ch, cx in ((0, 20.0), (1, 44.0)):
        d = 6.0 - np.abs(x - cx)
        img[:, :, ch] = np.rint(255.0 * np.clip(0.5 + d / 12.0, 0.0, 1.0))[None, :] / 255.0
    img[..., 3] = 1.0
    im = bpy.data.images.new("synthetic_atlas", W, H, alpha=True, float_buffer=False)
    im.pixels.foreach_set(img[::-1].ravel())
    p = Path(tmp) / "synthetic_atlas.png"
    im.filepath_raw = str(p)
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    return p


def srgb8(lin):
    return np.array([round(255 * RL.lin_to_srgb(c)) for c in lin])


def test_material(tmp):
    scene = bpy.context.scene
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    crown = reg.REGION["crown"] / 8.0
    # five quads side by side along Blender X (each 1 x 1 m, z = 0), camera straight down (ortho 6 m wide); a sixth
    # quad (flag 1) belongs to a review-only object and must never take ink
    q = [[(x0, -0.5, 0), (x0 + 1, -0.5, 0), (x0 + 1, 0.5, 0), (x0, 0.5, 0)] for x0 in (-3.0, -2.0, -1.0, 0.0, 1.0)]
    full = [(0, 0), (1, 0), (1, 1), (0, 1)]
    padok = [(1.0, 1 / 4, 0, crown),   # flag 1, AO 1  -> ink where the SDF says so
             (0.5, 0 / 4, 0, crown),   # flag 0, AO .5 -> region colour x 0.5, never ink
             (1.0, 1 / 4, 0, crown),   # flag 1 (second copy; uMarksOn toggled in a later render)
             (0.5, 1 / 4, 0, crown),   # flag 1, AO .5 -> ink x 0.5 inside the bar
             (1.0, 3 / 4, 0, crown)]   # flag 3 (number texture) -> ink for Padok (atlas), none for a rival
    ob = quad_mesh("body", q, padok, [full] * 5)
    rv = quad_mesh("review_helmet", [[(2.0, -0.5, 0), (3.0, -0.5, 0), (3.0, 0.5, 0), (2.0, 0.5, 0)]],
                   [(1.0, 1 / 4, 0, crown)], [full])
    objects = {ob.name: ob, rv.name: rv}
    pal = RL.resolve_palettes({}, reg.PALETTES, keys=("padok",))["padok"]
    pal["slots"]["crown"] = "#1E5AA0"  # a mid blue: neither ink nor black, so every mix is visible
    pal["inks"] = {"light": "#EFEFEC", "red": "#E10600", "dark": "#16181D"}
    pal["marks"] = True
    R.set_review_colours(objects, pal)
    mat = R.review_material("t_review")
    R.assign_material(objects, mat)
    atlas = R.load_atlas(synthetic_atlas(tmp))
    cam = R.look_camera(scene, "t_cam", (0, 0, 5), (0, 0, 0), ortho=6.0, up_b=(0, 1, 0))
    R.eevee_setup(scene, 16, 1.5, 0.0)
    w, h = 384, 64  # 64 px per quad; atlas u 0..1 over 64 px -> 1 atlas px per image px

    def shot(tag, atlas_img=atlas, **kw):
        R.configure_review_material(mat, pal, atlas_img, {"spread_px": 6.0}, **kw)
        p = Path(tmp) / f"t_{tag}.png"
        R.render_png(scene, cam, p, w, h, transparent=True, view="Standard")
        return np.rint(R.load_png(p)[..., :3] * 255.0)

    crown_lin = np.array(reg.hex_to_linear(pal["slots"]["crown"]))
    ink_l = np.array(reg.hex_to_linear("#EFEFEC"))
    ink_r = np.array(reg.hex_to_linear("#E10600"))
    img = shot("on", ao=True, coat=True, flat=True)
    row = img[32]
    tol = 2.5

    def near(px, lin, name):
        want = srgb8(lin)
        ok = np.abs(px - want).max() <= tol
        check(name, ok, f"got {px.astype(int).tolist()} want {want.tolist()}")

    near(row[0 * 64 + 20], ink_l, "flag 1, inside the R bar -> light ink")
    near(row[0 * 64 + 44], ink_r, "flag 1, inside the G bar -> red ink")
    near(row[0 * 64 + 32], crown_lin, "flag 1, between the bars -> region colour")
    near(row[0 * 64 + 2], crown_lin, "flag 1, far outside (background 0) -> region colour")
    near(row[1 * 64 + 20], crown_lin * 0.5, "flag 0 under the bar -> region colour x AO 0.5, no ink")
    near(row[3 * 64 + 20], ink_l * 0.5, "flag 1, AO 0.5, inside the bar -> light ink x 0.5")
    # the bar edge (|x - 20| = 6 atlas px): a partial mix within 2 px of it, full ink / region colour beyond
    part = [c for c in range(23, 30) if np.abs(row[c] - srgb8(ink_l)).max() > 10
            and np.abs(row[c] - srgb8(crown_lin)).max() > 10]
    check("bar edge: partial coverage only next to the edge (24..28)", bool(part) and min(part) >= 24 and max(part) <= 28,
          part)
    near(row[4 * 64 + 20], ink_l, "flag 3 (Padok: the atlas is its number texture) -> light ink")
    near(row[5 * 64 + 20], crown_lin, "review-only object (rv_fx.A = 1), flag 1 -> no ink")
    img = shot("noao", ao=False, coat=True, flat=True)
    near(img[32][1 * 64 + 20], crown_lin, "uAO = 0 -> no AO factor")
    pal["marks"] = False
    img = shot("off", ao=True, coat=True, flat=True)
    near(img[32][0 * 64 + 20], crown_lin, "uMarksOn = 0 (rival) -> no ink on flag-1 faces")
    near(img[32][4 * 64 + 20], crown_lin, "rival without a number texture -> no ink on flag-3 faces")
    R.configure_review_material(mat, pal, None, {"spread_px": 6.0}, flat=True, number_image=atlas)
    p = Path(tmp) / "t_rival_num.png"
    R.render_png(scene, cam, p, w, h, transparent=True, view="Standard")
    img = np.rint(R.load_png(p)[..., :3] * 255.0)
    near(img[32][4 * 64 + 20], ink_l, "rival WITH a number texture -> its ink on flag-3 faces")
    near(img[32][0 * 64 + 20], crown_lin, "rival number texture never reaches flag-1 (marks) faces")
    pal["marks"] = True
    info = R.configure_review_material(mat, pal, None, {"spread_px": 6.0})
    check("no atlas -> uMarksOn 0", info["marks_on"] is False)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)


def test_pose():
    fl = {"pivot": [0.12, 0.13, 2.06], "axis": [0.9429, 0.0899, -0.3207], "straight": -0.21}
    rw = {"pivot": [0.0, 0.80, -2.09], "axis": [1, 0, 0], "straight": -0.31}
    # left flap = part 1 around the pivot, right flap = its x-mirror (part 2), RW flap part 3, a body quad part 0
    def g2b(p):
        return tuple(game_to_blender(np.array(p, dtype=np.float64)).tolist())
    L = [(0.2, 0.15, 2.0), (0.5, 0.15, 2.0), (0.5, 0.18, 1.9), (0.2, 0.18, 1.9)]
    Rq = [(-x, y, z) for x, y, z in L]
    RWq = [(-0.4, 0.85, -2.2), (0.4, 0.85, -2.2), (0.4, 0.90, -2.3), (-0.4, 0.90, -2.3)]
    B = [(-1, 0, 0), (1, 0, 0), (1, 0, 1), (-1, 0, 1)]
    quads = [[g2b(p) for p in q] for q in (L, Rq[::-1], RWq, B)]
    padok = [(1, 0, 1 / 8, 0), (1, 0, 2 / 8, 0), (1, 0, 3 / 8, 0), (1, 0, 0, 0)]
    ob = quad_mesh("body", quads, padok, [[(0, 0)] * 4] * 4)
    objects = {ob.name: ob}
    co0 = np.zeros(len(ob.data.vertices) * 3)
    ob.data.vertices.foreach_get("co", co0)
    co0 = co0.copy()
    pose = R.AeroPose(objects, {"fwFlapL": fl, "rwFlap": rw})
    pose.straight()
    co = np.zeros_like(co0)
    ob.data.vertices.foreach_get("co", co)
    co, c0 = co.reshape(-1, 3).copy(), co0.reshape(-1, 3)
    check("part 0 (body) vertices never move", np.array_equal(co[12:16], c0[12:16]))
    # RW: rotation about +X game through the pivot by -0.31 == rotation about +X Blender (game_to_blender keeps x)
    piv = np.array(g2b(rw["pivot"]))
    a = rw["straight"]
    Rx = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    want = (c0[8:12] - piv) @ Rx.T + piv
    check("RW flap: rotation about the pivot, right-hand rule about +X game", np.abs(co[8:12] - want).max() < 1e-6,
          np.abs(co[8:12] - want).max())
    # the FIA convention: straight_mode_rad < 0 moves a point aft of the pivot (FIA +X = game -Z) DOWN
    aft = np.array(g2b((0.0, 0.80, -2.30)))
    moved = (aft - piv) @ Rx.T + piv
    check("RW Straight lowers a point aft of the hinge (precheck.rot sign)", moved[2] < aft[2], moved[2] - aft[2])
    left, right = co[0:4], co[4:8][::-1]
    check("FW right flap is the exact x-mirror of the left", np.abs(right * [-1, 1, 1] - left).max() < 1e-6,
          np.abs(right * [-1, 1, 1] - left).max())
    check("FW left flap moved", np.abs(left - c0[0:4]).max() > 1e-3)
    pose.corner()
    co1 = np.zeros_like(co0)
    ob.data.vertices.foreach_get("co", co1)
    check("corner() restores the coordinates bit for bit", np.array_equal(co1, co0))
    bpy.data.objects.remove(ob)


def test_autoframe():
    scene = bpy.context.scene
    rng = np.random.default_rng(7)
    pts = rng.normal(size=(500, 3)) * np.array([2.5, 0.9, 0.5])
    for kind, w, h, safe in (("PERSP", 1080, 1920, RL.AD["ad_story_hero"]["safe"]),
                             ("PERSP", 1080, 1080, RL.AD["ad_feed11"]["safe"]),
                             ("ORTHO", 1080, 1920, RL.AD["ad_story_top"]["safe"])):
        if kind == "ORTHO":
            cam = R.look_camera(scene, "af_o", (0.3, 0.2, 20), (0.3, 0.2, 0), ortho=3.0, up_b=(0, -1, 0))
        else:
            cam = R.look_camera(scene, "af_p", (-6, -5, 3), (0.2, 0.1, 0.0), hfov=30.0)
        ndc = RL.safe_to_ndc(safe)
        fit = R.autoframe(cam, pts, w, h, ndc)
        x0, x1, y0, y1 = fit["ndc_box"]
        inside = x0 >= ndc[0] - 2e-3 and x1 <= ndc[1] + 2e-3 and y0 >= ndc[2] - 2e-3 and y1 <= ndc[3] + 2e-3
        touch = min(abs(x0 - ndc[0]) + abs(x1 - ndc[1]), abs(y0 - ndc[2]) + abs(y1 - ndc[3])) < 4e-3
        centred = abs((x0 + x1) - (ndc[0] + ndc[1])) < 2e-3 and abs((y0 + y1) - (ndc[2] + ndc[3])) < 2e-3
        check(f"autoframe {kind} {w}x{h}: inside, touching, centred", inside and touch and centred, fit)


def test_worlds():
    """W2 gate fix r2 (phone-rivals r2, minor): a caller's object dict captured BEFORE the worlds exist must still get
    every world mesh hidden that is not kept - the phone sets never render the studio ground or the cyclorama."""
    scene = bpy.context.scene
    before = {o.name: o for o in bpy.data.objects}  # (captured before any world is built, as review_eevee.Review does)
    R.studio_world(scene, "light")
    R.studio_world(scene, "dark", cove=True)
    ramp = next(n for n in scene.world.node_tree.nodes if n.type == "VALTORGB")
    lo = tuple(round(c, 4) for c in ramp.color_ramp.elements[0].color[:3])
    R.phone_world(scene)
    R.show_only(before, set(), keep=("rv_asphalt",))
    vis = {n: not bpy.data.objects[n].hide_render for n in R.WORLD_MESHES if n in bpy.data.objects}
    check("show_only hides every world mesh not kept (phone: asphalt only), even with a stale object dict",
          vis == {"rv_ground": False, "rv_asphalt": True, "rv_ad_cove": False, "rv_ad_dome": False}, vis)
    R.show_only(before, set(), keep=R.AD_BACKDROP)
    vis = {n: not bpy.data.objects[n].hide_render for n in R.WORLD_MESHES if n in bpy.data.objects}
    check("ads (W2 gate fix r3): the ad studio's floor and dome alone",
          vis == {"rv_ground": False, "rv_asphalt": False, "rv_ad_cove": True, "rv_ad_dome": True}, vis)
    rig = R.AD_RIG["dark"]
    fl = bpy.data.objects["rv_ad_cove"]
    xs = [abs(v.co.x) for v in fl.data.vertices]
    em = next(n for n in fl.data.materials[0].node_tree.nodes if n.type == "EMISSION")
    em_c = tuple(round(c, 4) for c in em.inputs["Color"].default_value[:3])
    dome = bpy.data.objects["rv_ad_dome"]
    rgbs = sorted(tuple(round(c, 4) for c in n.outputs[0].default_value[:3])
                  for n in dome.data.materials[0].node_tree.nodes if n.type == "RGB")
    check("ad studio: a floor reaching past the dome (no visible edge) whose far colour is the dome's horizon colour "
          "(no horizon line), the world the dim reflection environment",
          min(xs) >= R.AD_DOME_R and em_c == tuple(round(c, 4) for c in rig["horizon"])
          and tuple(round(c, 4) for c in rig["horizon"]) in rgbs and lo == tuple(round(c, 4) for c in rig["env"]),
          (min(xs), em_c, rgbs, lo))
    names = {ln[0] for ln in rig["lights"]}
    check("ad studio: the dark cove lights are the AD_RIG lights, soft (jittered) areas, the scrim at the zenith",
          set(R.STUDIO_LIGHTS["dark_cove"]) == names and all(bpy.data.objects[n].data.type == "AREA" for n in names)
          and all(getattr(bpy.data.objects[n].data, "use_shadow_jitter", True) for n in names)
          and next(ln for ln in rig["lights"] if ln[0] == "rv_ad_scrim")[2] == 90.0, sorted(names))

def main():
    a = args()
    Path(a.tmp).mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    test_material(a.tmp)
    test_pose()
    test_autoframe()
    test_worlds()
    print(f"RESULT {'OK' if not bad else f'{bad} FAILED'}", flush=True)
    sys.stdout.flush()
    if bad:
        sys.exit(1)


main()
