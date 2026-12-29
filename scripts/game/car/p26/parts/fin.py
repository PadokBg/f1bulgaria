"""Engine-cover fin: a plain plate (fin.thickness, 10 mm since W0-C) on the spine crest, straight raked trailing edge
(spec 1.3).

Built as a loft along X of rectangular sections so the fin-number panel (both faces, X 2980-3220, from 20 mm above the
spine) and the trailing-edge band (slot `endplate` since D5-REVISED; it starts on the station ring 50 mm ahead of the
TE's top) fall on station / section loops.
Top edge: fin.top (polyline); TE from (3300, 819) down to (3356, 540); bottom buried 40 mm in the spine. Gate fix r3
(realism r3: the fin began as a separate plate behind a notch in the hoop's crown): the fin starts at X 2030 inside the
crown and grows out of its trailing slope; ahead of the spine its bottom is fin.front_bottom_Z (inside the hoop).
W1 (G2): on LOD0 the top edge is a full round (radius = half the thickness, 4 segments; the apex vertex stays on
fin.top, which RS-EC's side-view coverage needs) and the number panel's face has a mid line, so no face is taller than ~80 mm (AO, spec 5.2 E4); LOD1/LOD2 keep
the 8-point rectangle (their budgets have no headroom).
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..section import Pchip
from ..spec import interp
from ._util import stations

NAME = "fin"


def build(ctx, lod):
    d = ctx.spec.d
    fin = d["fin"]
    r = reg.res(NAME, lod)
    sp_ = d["engine_cover"]["spine"]
    spine = Pchip(sp_["X"], sp_["Z"])
    t = fin["thickness"] / 2.0
    (tx0, tz0), (tx1, tz1) = fin["trailing_edge"]["from"], fin["trailing_edge"]["to"]
    band = float(fin["te_band_w"])
    panel = d["numbers"]["panels"]["fin_number"]
    px0, px1 = panel["X"]
    above = panel["baseline_above_spine"]
    ph = panel["digit_h"] + 10.0

    def top(x):
        if x <= tx0:
            return interp(fin["top"]["X"], fin["top"]["Z"], x)
        return tz0 + (x - tx0) * (tz1 - tz0) / (tx1 - tx0)

    x_start = float(fin["top"]["X"][0])
    must = [px0, px1, tx0 - band, tx0] if lod < 2 else [tx0]
    xs = list(stations(x_start, tx0, r["st"], must=must)) + list(np.linspace(tx0, tx1, 4 if lod == 0 else 2)[1:])
    rings = []
    x_sp0 = float(sp_["X"][0])
    fb = fin.get("front_bottom_Z")
    for x in xs:
        # gate fix r3: ahead of the spine (X < 2150) the fin starts inside the roll hoop's crown (fin.top from X 2030),
        # its buried bottom at front_bottom_Z
        if x < x_sp0 and fb is not None:
            zb = float(fb)
            zs = zb + 40.0
        else:
            zs = float(spine(x))
            zb = zs - 40.0
        zt = top(x)
        z1 = min(zs + above, zt - 4.0)
        z2 = min(zs + above + ph, zt - 2.0)
        z1, z2 = max(z1, zb + 2.0), max(z2, zb + 3.0)
        if lod == 0:
            zr = zt - t  # the round's spring line
            z2 = min(z2, zr - 1.0)
            z1 = min(z1, z2 - 1.0)
            zm = 0.5 * (z1 + z2)
            arc = [(t * math.cos(a), zr + t * math.sin(a)) for a in np.linspace(0.0, math.pi, 5)]
            prof = [(t, zb), (t, z1), (t, zm), (t, z2)] + arc + [(-t, z2), (-t, zm), (-t, z1), (-t, zb)]
        else:
            prof = [(t, zb), (t, z1), (t, z2), (t, zt), (-t, zt), (-t, z2), (-t, z1), (-t, zb)]
        rings.append([(x, y, z) for y, z in prof])
    # Gate fix r3 (brand-ads r3): the fin is engine-cover bodywork and takes the engine cover's canvas slot (crown, red
    # in C), so one red top line runs from the nose to the RW; the navy fin with its white number field put a navy /
    # white block (livery B's logic) on the red cover. The trailing-edge band stays the endplate slot (red in C). Gate
    # fix r1 (the band's outline was stepped: faces were classified against the raked TE line): the band starts on the
    # station ring X = TE top - band_w (a vertical edge loop), so it is band_w wide at the top and widens down the raked
    # TE into the spine
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["crown"], src=NAME)
    m = res.mesh
    _, cen, _ = m.unit_normals()
    x_band = (tx0 - band) if lod < 2 else tx0
    m.set(cen[:, 0] >= x_band, region=reg.REGION["endplate"])
    return [("body", m)]
