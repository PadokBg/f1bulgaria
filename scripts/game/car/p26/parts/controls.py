"""Steering wheel and column in the cockpit well (node `controls`, LOD0 only, paint material: the rim body, column and
display in the dark T-camera slot (tcam), the grips the car's lower band - so the wheel reads in the dark well by its
grips, not as a lit box).

Step 7 W2.5 (R7 prerequisites, onboard-tcam-pitch-r7): from the T-cam (TV, replays, the attract demo; W4.7 pitches it
down into the cockpit) and every top / 3/4 view the carbon wheel (#2B2E33, gloss 0.52 under a 0.25 coat) read as a
flat grey box and the dash binnacle ahead of it as a pale sunlit slab: its top faced the sky ~75 mm under the rim, and
`controls` keeps AO 1.0 (p26/bake.py OCCLUDERS), so the sky's reflection lit it like the open deck while the baked
well round it is near black. The wheel is tcam now (#16181D in every palette, rough 0.5, no coat), and the binnacle is
gone (design cockpit.controls.binnacle = None): a 2026 car carries its display on the wheel, and the column runs on
into the well's front wall (the nose end cap at X 980) instead.

W2 gate fix r2 (realism r2, major 'cockpit interior'): the GLB had no steering wheel or dash, so every cockpit close-up
and every top / 3/4 ad plate showed an empty dark tub ahead of the helmet - the most toy-like read on the car. The game
draws its own camera-space wheel in the driver's eye view (carModel.js), so this node is hidden onboard exactly like
`cockpit_bead` and `headrest` (spec 3.2; wave 4 adds 'controls' to the engine's onboard-hidden list) and dropped at
LOD1 / LOD2 (sub-pixel there). Design data: design cockpit.controls.

- wheel: a rectangular rim body (rounded outline, full-round edges) in a plane tilted `tilt_deg` top-back towards the
  driver, two capsule grips on its sides, a raised display bezel on its driver face; its top stays clearance_mm under
  the rim line (C12.5: the wheel stays below the coaming; the RV-COCKPIT entry template is tested with the wheel
  removed, as on the real car - the wheel is a quick-release part);
- column: a round tube from the wheel's hub forward and down into the well's front wall;
- binnacle (W2 gate fix r2 .. step 7 W2.5): a rounded block on the well floor against the front wall; built only when
  the design gives one.
"""
import math

import numpy as np

from .. import registry as reg
from ..mesh import MeshData, cylinder, lathe, rounded_slab

NAME = "controls"
NODE = "controls"
# the rim body, column and (if any) binnacle: the dark T-camera slot (step 7 W2.5; was carbon)
DARK = "tcam"


def _rect(w, h):
    """Sharp CCW outline of a w x h rectangle (centred); rounded_slab rounds its corners."""
    return np.array([(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)], dtype=np.float64)


def _capsule(p0, axis, length, radius, segments, src):
    """A closed capsule (hemispherical ends, `segments` around) from p0 along unit `axis`."""
    k = 3
    prof = [(0.0, 0.0)]
    prof += [(radius * (1.0 - math.cos(math.radians(90.0 * i / k))), radius * math.sin(math.radians(90.0 * i / k)))
             for i in range(1, k + 1)]
    prof += [(length - radius * (1.0 - math.cos(math.radians(90.0 * i / k))), radius * math.sin(math.radians(90.0 * i / k)))
             for i in range(k, 0, -1)]
    prof += [(length, 0.0)]
    axis = np.asarray(axis, dtype=np.float64)
    axis = axis / np.linalg.norm(axis)
    u = np.cross(axis, (0.0, 0.0, 1.0)) if abs(axis[2]) < 0.9 else np.cross(axis, (1.0, 0.0, 0.0))
    u /= np.linalg.norm(u)
    w = np.cross(axis, u)
    p0 = np.asarray(p0, dtype=np.float64)

    def frame(a, r, ang):
        return (p0[None, :] + a[:, None] * axis[None, :]
                + r[:, None] * (np.cos(ang)[:, None] * u[None, :] + np.sin(ang)[:, None] * w[None, :]))

    return lathe(prof, segments, frame, region=reg.REGION["prow"], phase=math.pi / segments, src=src)


def build(ctx, lod):
    if lod != 0:
        return []
    c = ctx.spec.d["cockpit"].get("controls")
    if not c:
        return []
    wh, col, bn = c["wheel"], c["column"], c.get("binnacle")
    t = math.radians(float(wh["tilt_deg"]))
    up = np.array([math.sin(t), 0.0, math.cos(t)])  # in the wheel plane, the top leaning back towards the driver
    lat = np.array([0.0, 1.0, 0.0])
    th = np.array([math.cos(t), 0.0, -math.sin(t)])  # through the rim, towards the driver's chest
    ctr = np.array(wh["centre"], dtype=np.float64)

    def wheel_frame(origin):
        def to3d(a, b, cc):
            return origin[None, :] + a[:, None] * lat[None, :] + b[:, None] * up[None, :] + cc[:, None] * th[None, :]
        return to3d

    parts = []
    # ---- the rim body: a rounded rectangle, full-round edges across its thickness
    W, H, T = float(wh["width_mm"]), float(wh["height_mm"]), float(wh["thick_mm"])
    outline = _rect(W, H)
    parts.append(rounded_slab(lambda cc: outline, (-0.5 * T, 0.5 * T, int(wh["edge_segs"])), wheel_frame(ctr),
                              float(wh["edge_r"]), float(wh["corner_r"]), int(wh["corner_segs"]),
                              region=reg.REGION[DARK], src=NAME + ":wheel"))
    # ---- display bezel on the driver face (a low rounded block, so the face is not one flat plate)
    dw, dh, dt = (float(v) for v in wh["display_mm"])
    d_out = _rect(dw, dh)
    d_org = ctr + up * float(wh["display_up_mm"])
    parts.append(rounded_slab(lambda cc: d_out, (0.5 * T - 1.0, 0.5 * T + dt, 1), wheel_frame(d_org), 0.5 * dt,
                              0.25 * dh, 1, region=reg.REGION["tcam"], src=NAME + ":wheel_display"))
    # ---- grips: capsules along the wheel's up axis on both sides (the rim body's outer edges run into them)
    gr = float(wh["grip_r"])
    gl = float(wh["grip_len_mm"])
    gy = 0.5 * W - float(wh["grip_inset_mm"])
    for s in (-1.0, 1.0):
        p0 = ctr + lat * (s * gy) - up * (0.5 * gl) + th * float(wh["grip_back_mm"])
        parts.append(_capsule(p0, up, gl, gr, int(wh["grip_segs"]), NAME + ":wheel_grip"))
    # ---- column: from the hub (inside the rim body) forward and down into the well's front wall (step 7 W2.5; it
    # ended on the binnacle's rear face)
    hub = ctr - th * (0.5 * T - 2.0)
    end = np.array(col["to"], dtype=np.float64)
    parts.append(cylinder(hub, end, float(col["r"]), int(col["segs"]), region=reg.REGION[DARK],
                          src=NAME + ":column"))
    # ---- binnacle: a rounded block in plan (X, Y) on the well floor, its thickness vertical (none since step 7 W2.5)
    if not bn:
        return [(NODE, MeshData.merge(parts))]
    (x0, x1), (yf, yr), (z0, z1) = bn["X"], bn["half_Y"], bn["Z"]
    plan = np.array([(x0, -yf), (x1, -yr), (x1, yr), (x0, yf)], dtype=np.float64)
    parts.append(rounded_slab(lambda cc: plan, (float(z0), float(z1), int(bn["edge_segs"])),
                              lambda a, b, cc: np.stack([a, b, cc], axis=1), float(bn["edge_r"]),
                              float(bn["corner_r"]), int(bn["corner_segs"]), region=reg.REGION[DARK],
                              src=NAME + ":binnacle"))
    return [(NODE, MeshData.merge(parts))]
