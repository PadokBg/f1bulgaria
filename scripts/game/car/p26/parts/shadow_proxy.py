"""Shadow proxy: one closed mesh <= 700 triangles, cast-only (spec 3.2): coarse body lofts, wing slabs,
4 wheels of design wheels.segments.proxy sides (12 from W1). No halo (spec D8).
"""
import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, box, cylinder
from ..section import Pchip, linear
from .rear_body import RearBody

NAME = "shadow_proxy"


def _rect_loft(stations, src):
    """stations: [(x, half_w, z_bot, z_top)] -> closed loft of 4-point rectangles."""
    rings = [[(x, w, zb), (x, w, zt), (x, -w, zt), (x, -w, zb)] for x, w, zb, zt in stations]
    return loft(np.array(rings, dtype=np.float64), cap0="ear", cap1="ear", uv=False, src=src).mesh


def build(ctx, lod=0):
    sp = ctx.spec
    d = sp.d
    nc = d["nose_chassis"]
    tab = {c: [r[i] for r in nc["stations"]] for i, c in enumerate(nc["columns"])}
    w_ch, zb = Pchip(tab["X"], tab["w_ch"]), Pchip(tab["X"], tab["zb"])
    parts = []
    nose = [(x, float(w_ch(x)) * 0.95, float(zb(x)), sp.top_z(x) - 8.0) for x in (-1265.0, -900.0, -400.0, 300.0, 980.0)]
    parts.append(_rect_loft(nose, NAME + ":nose"))
    op = d["cockpit"]["opening_inner_edge"]
    rim = linear(op["rim_Z"]["X"], op["rim_Z"]["Z"])
    ro = d["cockpit"]["rim_outer_half_Y"]
    rw_out = linear(ro["X"], ro["Y"])
    parts.append(_rect_loft([(x, float(rw_out(x)), 198.0, float(rim(x)) - 10.0) for x in (975.0, 1400.0, 1830.0)],
                            NAME + ":tub"))
    tub = ctx.cache.get("tub")
    if tub is None:
        from .cockpit import Tub
        tub = Tub(sp)
    RB = RearBody(sp, tub)
    rings = []
    for x in (1150.0, 1300.0, 1900.0, 2400.0, 2780.0, 2900.0, 3350.0):
        W = float(RB.W(x))
        zsh = float(RB.Zsh(x))
        top = RB.top_z(x, 0.0) if x >= 1850 else zsh + 40.0
        hw = 120.0 if x >= 1850 else W * 0.5
        rings.append([(x, W, 55.0), (x, W, zsh), (x, hw, top), (x, -hw, top), (x, -W, zsh), (x, -W, 55.0)])
    parts.append(loft(np.array(rings, dtype=np.float64), cap0="ear", cap1="ear", uv=False, src=NAME).mesh)
    parts.append(box(1860.0, 2150.0, -150.0, 150.0, 690.0, 965.0, src=NAME))
    parts.append(box(650.0, 3065.0, -760.0, 760.0, 50.0, 62.0, src=NAME))
    parts.append(box(-1250.0, -380.0, -890.0, 890.0, 70.0, 200.0, src=NAME))
    parts.append(box(3565.0, 4140.0, -560.0, 560.0, 730.0, 870.0, src=NAME))
    parts.append(box(3290.0, 4150.0, -120.0, 120.0, 180.0, 470.0, src=NAME))
    n_seg = int((d["wheels"].get("segments") or {}).get("proxy", 8))
    for key in ("front", "rear"):
        w = d["wheels"][key]
        hub = w["hub"]
        rad = w["tyre_d"] / 2.0
        half = w["section_w_max"] / 2.0
        for sgn in (1, -1):
            y = sgn * hub[1]
            # polygon with a vertex at the contact patch (never below the ground plane); W1-G5: 12 sides (design
            # wheels.segments.proxy) - the octagon's low-sun shadow read as a polygon under the chase camera
            m = cylinder((hub[0], y - half, hub[2]), (hub[0], y + half, hub[2]), rad, segments=n_seg, src=NAME)
            parts.append(m)
    proxy = MeshData.merge(parts)
    proxy.region[:] = reg.REGION["carbon"]
    return [("shadow_proxy", proxy)]
