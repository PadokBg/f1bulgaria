# The cup that the result dialog shows for the first place of a circuit
# (public/game-textures/trophy/cup.webp). Our own model, made whole by this script:
# no picture, no foreign model, no font. Blender 5.2, on the processor, 15 seconds:
#   blender -b --factory-startup --python scripts/game/cup/make_cup.py -- <out.png> 480 96
# Then cut to the cup with 14 pixels around it, 420 pixels high, WebP 90.
import math
import sys

import bpy
from mathutils import Matrix, Vector

out, height, samples = sys.argv[sys.argv.index("--") + 1:][:3]
height, samples = int(height), int(samples)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def linear(hex_colour):
    channels = [int(hex_colour[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels] + [1.0]


def material(name, colour, metallic, roughness, coat=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    shader = m.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = linear(colour)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = 0.05
    return m


GOLD = material("gold", "f2b63c", 1.0, 0.17)
GOLD_IN = material("gold inside", "c98a22", 1.0, 0.34)
STONE = material("stone", "24262c", 0.0, 0.26, 0.6)
ENAMEL = material("enamel", "d40f16", 0.0, 0.18, 1.0)


def lathe(name, profile, mat, steps=160, smooth_angle=35):
    """profile: list of (radius, height), from the bottom to the top."""
    vertices, faces = [], []
    n = len(profile)
    for s in range(steps):
        a = 2 * math.pi * s / steps
        vertices += [(r * math.cos(a), r * math.sin(a), z) for r, z in profile]
    for s in range(steps):
        t = (s + 1) % steps
        faces += [(s * n + i, t * n + i, t * n + i + 1, s * n + i + 1) for i in range(n - 1)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(mat)
    mesh.validate()
    ob = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(smooth_angle))
    ob.select_set(False)
    return ob


def bezier(points, steps=14):
    """Smooth line through (r, z) points: Catmull-Rom."""
    pts = [points[0]] + points + [points[-1]]
    line = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = (Vector((*pts[i + k], 0)) for k in (-1, 0, 1, 2))
        for k in range(steps):
            t = k / steps
            q = 0.5 * ((2 * p1) + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                       + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3)
            line.append((max(q.x, 0.001), q.y))
    return line + [points[-1]]


# --- the bowl: outside up, over the lip, inside down -------------------------------------------
OUTER = [(0.17, 1.86), (0.40, 1.98), (0.70, 2.26), (0.90, 2.70), (0.99, 3.20), (1.06, 3.66)]
outside = bezier(OUTER)
lip = [(1.10, 3.70), (1.125, 3.74), (1.12, 3.785), (1.085, 3.80), (1.045, 3.785)]
inside = [(r - 0.07, z + 0.05) for r, z in reversed(outside) if r > 0.12]
lathe("bowl", outside + lip, GOLD)
lathe("bowl inside", [lip[-1]] + inside + [(0.001, inside[-1][1])], GOLD_IN)

# --- foot and stem ------------------------------------------------------------------------------
foot = bezier([(0.84, 0.98), (0.80, 1.05), (0.55, 1.17), (0.30, 1.32), (0.19, 1.46)])
knop = [(0.19, 1.47), (0.27, 1.50), (0.325, 1.56), (0.335, 1.61), (0.325, 1.66), (0.27, 1.72), (0.19, 1.75), (0.165, 1.80), (0.17, 1.87)]
lathe("foot", [(0.001, 0.94), (0.86, 0.94), (0.875, 0.95), (0.875, 0.975)] + foot + knop, GOLD)

# --- the stand: two steps of dark stone, a gold line between them --------------------------------
def step(name, r, z0, z1, mat, bevel=0.03):
    lathe(name, [(0.001, z0), (r - bevel, z0), (r, z0 + bevel), (r, z1 - bevel), (r - bevel * 0.3, z1 - bevel * 0.3),
                 (r - bevel, z1), (0.001, z1)], mat, smooth_angle=50)


step("stand low", 1.16, 0.0, 0.50, STONE, 0.045)
step("stand line", 1.09, 0.50, 0.56, GOLD, 0.015)
step("stand high", 1.00, 0.56, 0.94, STONE, 0.045)


def outer_radius(z):
    for (r0, z0), (r1, z1) in zip(outside, outside[1:]):
        if z0 <= z <= z1:
            return r0 + (r1 - r0) * (z - z0) / max(z1 - z0, 1e-6)
    raise ValueError(z)


# --- two handles --------------------------------------------------------------------------------
for side in (-1, 1):
    curve = bpy.data.curves.new("handle", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.062
    curve.bevel_resolution = 8
    curve.resolution_u = 24
    path = [(outer_radius(3.50) - 0.02, 3.50), (1.32, 3.60), (1.56, 3.42), (1.55, 3.06), (1.33, 2.74), (1.05, 2.56), (outer_radius(2.42) - 0.02, 2.42)]
    line = curve.splines.new("BEZIER")
    line.bezier_points.add(len(path) - 1)
    for point, (r, z) in zip(line.bezier_points, path):
        point.co = (side * r, 0, z)
        point.handle_left_type = point.handle_right_type = "AUTO"
    for i, radius in enumerate((0.95, 1.0, 1.05, 1.05, 1.0, 0.95, 0.9)):
        line.bezier_points[i].radius = radius
    curve.materials.append(GOLD)
    scene.collection.objects.link(bpy.data.objects.new("handle", curve))

# --- the red dot of our logo, enamel in a gold ring, on the front of the bowl ---------------------
z = 2.98
r = outer_radius(z)
slope = (outer_radius(z + 0.05) - outer_radius(z - 0.05)) / 0.10
normal = Vector((0, -1, -slope)).normalized()
centre = Vector((0, -r, z))
turn = normal.to_track_quat("Z", "Y").to_matrix().to_4x4()
for name, profile, mat in (
    ("dot", [(0.001, 0.075), (0.10, 0.072), (0.20, 0.060), (0.262, 0.042), (0.275, 0.02), (0.275, -0.12)], ENAMEL),
    ("ring", [(0.265, -0.12), (0.265, 0.045), (0.280, 0.068), (0.305, 0.075), (0.330, 0.066), (0.342, 0.045), (0.342, -0.12)], GOLD),
):
    ob = lathe(name, list(reversed(profile)) if name == "dot" else profile, mat, 96, 60)
    ob.matrix_world = Matrix.Translation(centre) @ turn

# --- light: soft boxes, a dark room, so that the gold has something to mirror ---------------------
world = bpy.data.worlds.new("room")
scene.world = world
world.use_nodes = True
tree = world.node_tree
background = tree.nodes["Background"]
coordinates, mapping, ramp = (tree.nodes.new(k) for k in ("ShaderNodeTexCoord", "ShaderNodeSeparateXYZ", "ShaderNodeValToRGB"))
tree.links.new(coordinates.outputs["Generated"], mapping.inputs[0])
tree.links.new(mapping.outputs["Z"], ramp.inputs[0])
tree.links.new(ramp.outputs[0], background.inputs[0])
ramp.color_ramp.elements[0].color = (0.050, 0.046, 0.044, 1)
ramp.color_ramp.elements[1].color = (0.42, 0.45, 0.52, 1)
ramp.color_ramp.elements[0].position = 0.30
background.inputs[1].default_value = 1.0


def box(name, place, size, power, colour=(1, 1, 1)):
    lamp = bpy.data.lights.new(name, "AREA")
    lamp.shape = "RECTANGLE"
    lamp.size, lamp.size_y = size
    lamp.energy = power
    lamp.color = colour
    ob = bpy.data.objects.new(name, lamp)
    ob.location = place
    ob.rotation_euler = (Vector((0, 0, 2.2)) - Vector(place)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(ob)


box("key", (-4.6, -4.2, 5.4), (2.2, 5.0), 720, (1.0, 0.95, 0.86))
box("side", (5.4, -2.2, 3.4), (0.9, 6.0), 430, (0.86, 0.92, 1.0))
box("back", (0.5, 5.5, 5.8), (5.0, 1.6), 520, (1.0, 0.98, 0.95))
box("front", (0.9, -8.5, 3.0), (5.0, 3.2), 330, (1.0, 0.93, 0.82))
box("low left", (-5.2, -1.0, 0.5), (0.7, 2.0), 150, (0.9, 0.95, 1.0))
box("low right", (5.2, -0.6, 0.4), (0.7, 2.0), 150, (1.0, 0.95, 0.88))

# --- camera and picture ---------------------------------------------------------------------------
camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
camera.data.lens = 85
camera.location = (0, -10.9, 3.5)
camera.rotation_euler = (Vector((0, 0, 1.90)) - camera.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(camera)
scene.camera = camera

render = scene.render
render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = samples
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8
render.threads_mode = "FIXED"
render.threads = 3
render.film_transparent = True
render.resolution_y = height
render.resolution_x = round(height * 0.90)
render.resolution_percentage = 100
render.image_settings.file_format = "PNG"
render.image_settings.color_mode = "RGBA"
render.use_stamp = False
for stamp in ("date", "time", "render_time", "frame", "camera", "scene", "filename"):
    setattr(render, f"use_stamp_{stamp}", False)
scene.view_settings.view_transform = "Standard"
render.filepath = out
bpy.ops.render.render(write_still=True)
print("DONE", out)
