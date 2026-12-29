"""Floor (carbon): the Main Floor plate (floor body + feet + the curled rear corners), the keel / stepped centre, the bib,
the plank, the in-wash floor boards with their vane, and the leading-edge device (spec 1.3 "Floor, edges and diffuser";
W1 G3). Every shape sits inside the regulation volume it names (design/g3_floor.py; p26/validate_floor.py checks them).

Construction (no bevel operator, no boolean, spec 5.2):
- plate: Coons patches in plan welded into one quad mesh (the floor body X 1102 -> the diffuser blend start over the
  full width, a foot per side ahead of it, a rear piece per side beside the tunnel), lifted to a bottom and a top
  surface: flat Z 50 underneath (RS-FLOOR-STEP), the outer edge curled up (rise * t^2), the leading edge's bullnose,
  the feet swept up towards their superellipse leading edge, the ridge behind the leading-edge device and the pads
  under the boards; R5 rims (square where they are buried in the tunnel walls / the roof).
- keel: a loft of rounded half-sections (mirrored), from a raked, plan-rounded nose on the bib up into the chassis
  bottom, then the step body under the plate (flat Z 0 bottom, 0.08 outboard trim, the step wall at the RV's width),
  narrowing into the reference strip inside the diffuser.
- bib, plank (round holes, RV-PLANK fillets and chamfers), boards, LED end plates: _plate shells; the vanes are lofts.
LOD1 / LOD2 are coarse versions of the same outlines (spec 3.5: they may not grow).
"""
import math

import numpy as np

from .. import floor_geom
from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, extrude
from ..section import mirror_half_ring, rotate2d, rounded_chain, teardrop_ring
from ._plate import Mesh2D, coons, plate, round_rim
from .diffuser import roof_fn

NAME = "floor"
C = reg.REGION["carbon"]
MATTE = reg.FLAG["satin"]


def smooth(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def smooth_int(t):
    """Integral of smooth() from 0 to t (t clipped to [0, 1]); 0.5 at t = 1."""
    t = np.clip(t, 0.0, 1.0)
    return t ** 3 - 0.5 * t ** 4


def softmax(a, b, k):
    m = np.maximum(a, b)
    return m + k * np.log(np.exp((a - m) / k) + np.exp((b - m) / k))


def softmin(a, b, k):
    return -softmax(-a, -b, k)


def lin(pts, x):
    P = np.asarray(pts, dtype=np.float64)
    return np.interp(x, P[:, 0], P[:, 1])


def stations(x0, x1, dx_max, must=(), min_gap=10.0):
    n = max(1, int(math.ceil((x1 - x0) / dx_max)))
    xs = sorted(list(np.linspace(x0, x1, n + 1)) + [float(m) for m in must if x0 < m < x1])
    out = [xs[0]]
    for x in xs[1:]:
        if x - out[-1] >= min_gap:
            out.append(x)
        elif x in must:
            out[-1] = x
    out[-1] = x1
    return np.array(out)


# ==================================================================== the floor's laws (plan, surfaces)
class Board:
    """Plan centreline of an in-wash floor board: from `front`, turning smoothly (smoothstep slope) to `deg` by
    turn_X, straight after (so every side-visible face aft of XF 825 has a +X normal at >= deg to X, C3.5)."""

    def __init__(self, b):
        self.x0, self.y0 = float(b["front"][0]), float(b["front"][1])
        self.xt = max(float(b.get("turn_X", self.x0)), self.x0 + 1.0)
        self.k = math.tan(math.radians(float(b["deg"])))
        self.X = [float(v) for v in b["X"]]
        self.t = float(b["thick"])
        self.form = b.get("form")

    def disp(self, x, z):
        """Gate fix r2 (realism r2: 'a flat 8 mm plate with a hole punched in it'): the board's offset along its outboard
        plan normal - a joggle of form.joggle mm across the slot's Z band (the part above the slot stands outboard of
        the part below, so the slot is a real gap between two offset sheets) plus a progressive outboard curl of
        form.curl mm towards the top edge (a cambered section with a curled cap). Both depend on Z only aft of the
        ramp, so every side-seen face keeps its plan angle (C3.5 in-wash, >= 15 deg); the ramp (ahead of XF 825, where
        the rule does not apply) keeps the front inside RV-FLOOR-BOARD's 890 line. 0 without a form."""
        f = self.form
        x, z = np.asarray(x, dtype=np.float64), np.asarray(z, dtype=np.float64)
        if not f:
            return np.zeros(np.broadcast(x, z).shape)
        (r0, r1), (j0, j1), (c0, c1) = f["ramp_X"], f["joggle_Z"], f["curl_Z"]
        ramp = smooth((x - r0) / (r1 - r0))
        # aft of the slot the two sheets rejoin: both offsets fade out (decreasing along X only adds in-wash), before
        # the rear block's rows start to fall with the top edge and cross the offsets' Z bands obliquely
        (jf0, jf1), (cf0, cf1) = f["joggle_fade_X"], f["curl_fade_X"]
        jw = 1.0 - smooth((x - jf0) / (jf1 - jf0))
        cw = 1.0 - smooth((x - cf0) / (cf1 - cf0))
        return ramp * (float(f["joggle"]) * jw * smooth((z - j0) / (j1 - j0))
                       + float(f["curl"]) * cw * smooth((z - c0) / (c1 - c0)))

    def y(self, x):
        x = np.asarray(x, dtype=np.float64)
        L = self.xt - self.x0
        return self.y0 - self.k * np.where(x < self.xt, L * smooth_int((x - self.x0) / L), 0.5 * L + (x - self.xt))

    def slope(self, x):
        x = np.asarray(x, dtype=np.float64)
        return -self.k * smooth((x - self.x0) / (self.xt - self.x0))

    def normal(self, x):
        """Outboard unit plan normal (nx, ny): nx > 0 where the board runs inboard going rearward."""
        s = self.slope(x)
        ln = np.sqrt(1.0 + s * s)
        return -s / ln, 1.0 / ln


class FloorLaw:
    def __init__(self, sp):
        d = sp.d
        fl = d["floor"]
        self.fl, self.pl, self.ft = fl, fl["plate"], fl["foot"]
        self.z0 = float(fl["outer_Z"])
        self.t = float(self.pl["thick"])
        eh = fl["edge_half_Y"]
        m = float(self.pl["edge_margin"])
        self.edge = ([float(eh["X"][0]), float(eh["X"][1])], [float(eh["Y"][0]) - m, float(eh["Y"][1]) - m])
        self.board_main = Board({**fl["boards"]["main"], "turn_X": fl["boards"]["main"]["turn_X"]})
        self.board_inner = Board({**fl["boards"]["inner"], "turn_X": fl["boards"]["main"]["turn_X"]})
        self.roof = roof_fn(d["diffuser"])
        self.xa = self.roof.start_x  # the plate's notch / the roof plate's front
        self.le_x = float(self.pl["le_X"])
        self.rear_x = float(self.pl["rear_X"])
        self.tunnel_y = float(self.pl["tunnel_inner_Y"])
        ch = self.pl["corner_chamfer"]
        self.ch_a, self.ch_b = np.array(ch["from"], float), np.array(ch["to"], float)
        self.ch_r = float(ch["plan_r"])
        # the foot's outer edge: under the main board (+ board_margin), inside RV-FLOOR-FOOT (- outer_margin)
        self.rv_foot_outer = [(650.0, 890.0), (825.0, 890.0), (1350.0, 760.0)]
        cu = self.pl["edge_curl"]
        self.curl = (cu["X"], cu["rise"], cu["width"])

    # ---------------- plan
    def yo(self, x):
        """Floor edge line (the RV line minus the margin)."""
        return np.interp(x, *self.edge)

    def y_foot_outer(self, x):
        rv = lin(self.rv_foot_outer, x) - float(self.ft["outer_margin"])
        return softmin(rv, self.board_main.y(x) + float(self.ft["board_margin"]), 6.0)

    def y_out(self, x):
        """Main-plate outer half-width: the edge line, bulged out over the feet's continuation under the main board
        (smooth max, so the foot's outer edge flows into the floor edge by X ~1250)."""
        x = np.asarray(x, dtype=np.float64)
        b = self.board_main.y(x) + float(self.ft["board_margin"])
        return np.where(x < 1400.0, softmax(self.yo(x), np.where(x < 1400.0, b, 0.0), 6.0), self.yo(x))

    def y_out_rear(self, x):
        """Outer half-width of the rear pieces: the edge line, then the 50 deg chamfer (rounded plan_r)."""
        x = np.asarray(x, dtype=np.float64)
        a, b = self.ch_a, self.ch_b
        cham = a[1] + (x - a[0]) * (b[1] - a[1]) / (b[0] - a[0])
        return softmin(self.yo(x), np.where(x > a[0] - 200.0, cham, 1e4), 0.18 * self.ch_r)

    def d_out(self, x, y):
        """Distance inside the outer outline (the curl's argument): aft of X 2700 the chamfer counts too."""
        y = np.abs(y)
        return np.where(x >= self.xa - 200.0, self.y_out_rear(x), self.y_out(x)) - y

    # ---------------- surfaces
    def zb(self, x, y):
        x, ya = np.asarray(x, dtype=np.float64), np.abs(np.asarray(y, dtype=np.float64))
        cx, cr, cw = self.curl
        rise, w = np.interp(x, cx, cr), np.interp(x, cx, cw)
        t = np.clip(1.0 - self.d_out(x, ya) / w, 0.0, 1.0)
        curl = np.where(x >= self.le_x - 0.5, rise * t * t, 0.0)
        le = self.pl["le_lift"]
        u = np.clip((x - le["X"][0]) / (le["X"][1] - le["X"][0]), 0.0, 1.0)
        gy = 1.0 - smooth((ya - le["Y_full"]) / (le["Y_zero"] - le["Y_full"]))
        lift_le = float(le["rise"]) * (1.0 - u) ** 2 * gy
        fx0, fx1 = self.ft["lift_X"]
        lift_ft = float(self.ft["lift"]) * smooth((fx1 - x) / (fx1 - fx0))
        return self.z0 + curl + lift_le + lift_ft

    def zt(self, x, y):
        x, ya = np.asarray(x, dtype=np.float64), np.abs(np.asarray(y, dtype=np.float64))
        base = self.zb(x, ya) + self.t
        r = self.pl["ridge"]
        rx, ry = r["X"], r["Y"]
        bx = np.where(x < rx[1], smooth((x - rx[0]) / (rx[1] - rx[0])),
                      np.where(x <= rx[2], 1.0, 1.0 - smooth((x - rx[2]) / (rx[3] - rx[2]))))
        by = np.where(ya < ry[1], smooth((ya - ry[0]) / (ry[1] - ry[0])),
                      np.where(ya <= ry[2], 1.0, 1.0 - smooth((ya - ry[2]) / (ry[3] - ry[2]))))
        h = float(r["top_Z"]) - (self.z0 + self.t)
        top = base + h * bx * by
        pd = self.pl["pad"]
        g = np.zeros_like(top)
        for b, x_end in ((self.board_main, self.board_main.X[1]), (self.board_inner, self.board_inner.X[1])):
            dy = np.abs(ya - b.y(x)) - float(pd["half_w"])
            gb = (1.0 - smooth(dy / float(pd["falloff"]))) * (1.0 - smooth((x - x_end - 2.0) / 40.0)) \
                * smooth((x - b.X[0] + 40.0) / 40.0)
            g = np.maximum(g, gb)
        return top + g * (softmax(top, float(pd["top_Z"]), float(pd["soft_k"])) - top)

    def surf(self, P, h):
        x, y = P[:, 0], P[:, 1]
        zb = self.zb(x, y)
        return np.stack([x, y, zb + h * (self.zt(x, y) - zb)], axis=1)


# ==================================================================== main floor plate
def plate_mesh2d(L, lod):
    """The plate's 2D mesh (both sides): the floor body patch M, a foot patch F and a rear patch R per side."""
    g = L.pl["grid"]
    xa = L.xa
    if lod == 0:
        xs = stations(1300.0, xa, float(g["dx_max"]), must=[m for m in g["must_X"] if m > 1300.0])
        xs = np.concatenate([[x for x in g["le_stations"] if x < 1300.0], xs])
        xs = np.array(sorted(set([float(v) for v in xs] + [m for m in g["must_X"] if m < 1300.0])))
    else:
        xs = np.array([L.le_x, 1300.0, 1700.0, 2200.0, 2575.0, xa] if lod == 1 else [L.le_x, 1800.0, xa])
    f_r = L.tunnel_y / float(L.y_out(xa))
    f_f = float(L.ft["inner"][1][1]) / float(L.y_out(L.le_x))
    if lod == 0:
        v = [0.0] + [float(f) * f_r / 0.494 for f in g["v_inner"]] + [f_r] + \
            list(np.linspace(f_r, f_f, int(g["v_mid_intervals"]) + 1)[1:]) + list(g["v_outer"])
    else:
        v = [0.0, f_r, f_f, 1.0] if lod == 1 else [0.0, f_r, f_f, 1.0]
    v = np.array(v)
    vs = np.concatenate([-v[:0:-1], v])
    yo = L.y_out(xs)
    M = np.stack([np.repeat(xs[:, None], len(vs), 1), vs[None, :] * yo[:, None]], axis=2)
    m2 = Mesh2D()
    m2.add_grid(M, "body")
    jf = int(np.argmin(np.abs(v - f_f)))
    jr = int(np.argmin(np.abs(v - f_r)))
    nv0 = len(v) - 1  # index of v = 0 in vs
    for side in (1.0, -1.0):
        # ---------------- foot (ahead of X 1102, outboard of Y 640): right side = M's front column
        col = M[0, nv0 + jf:] if side > 0 else M[0, nv0 - jf::-1][:len(v) - jf]
        R = col.copy()
        nv = len(R)
        nu = int(g["foot_u"]) + 1 if lod == 0 else 3
        fx0 = float(L.ft["inner"][0][0])
        xs_f = np.linspace(fx0, L.le_x, nu)
        inner = lin(L.ft["inner"], xs_f)
        outer = L.y_foot_outer(xs_f)
        B = np.stack([xs_f, side * inner], axis=1)
        T = np.stack([xs_f, side * outer], axis=1)
        B[-1], T[-1] = R[0], R[-1]
        # superellipse leading edge from the inner corner to the outer one, bulging to le_X
        n_se = float(L.ft["le_superellipse_n"])
        ya_, yb_ = inner[0], outer[0]
        cy, ry = 0.5 * (ya_ + yb_), 0.5 * (yb_ - ya_)
        rx = fx0 - float(L.ft["le_X"])
        th = np.linspace(-0.5 * math.pi, 0.5 * math.pi, nv)
        c, s = np.cos(th), np.sin(th)
        lx = fx0 - rx * np.sign(c) * np.abs(c) ** (2.0 / n_se)
        ly = cy + ry * np.sign(s) * np.abs(s) ** (2.0 / n_se)
        Lf = np.stack([lx, side * ly], axis=1)
        Lf[0], Lf[-1] = B[0], T[0]
        m2.add_grid(coons(B, T, Lf, R), "foot")
        # ---------------- rear piece (beside the tunnel, X xa -> 3065): left side = M's rear column
        colr = M[-1, nv0 + jr:] if side > 0 else M[-1, nv0 - jr::-1][:len(v) - jr]
        Lr = colr.copy()
        nvr = len(Lr)
        xs_r = stations(xa, L.rear_x, float(g["rear_dx"]), must=[float(L.ch_a[0])]) if lod == 0 else \
            np.array([xa, L.ch_a[0], L.rear_x])
        yout = L.y_out_rear(xs_r)
        Br = np.stack([xs_r, np.full(len(xs_r), side * L.tunnel_y)], axis=1)
        Tr = np.stack([xs_r, side * yout], axis=1)
        Br[0], Tr[0] = Lr[0], Lr[-1]
        Rr = np.stack([np.full(nvr, L.rear_x), side * np.linspace(L.tunnel_y, float(yout[-1]), nvr)], axis=1)
        Rr[0], Rr[-1] = Br[-1], Tr[-1]
        m2.add_grid(coons(Br, Tr, Lr, Rr), "rear")
    return m2


def plate_outline_lod2(L):
    """LOD2 (> 80 m): the plate's plan outline as one extruded polygon."""
    xa, ty = L.xa, L.tunnel_y
    fx0 = float(L.ft["inner"][0][0])
    yfo = float(L.y_foot_outer(fx0))
    right = [(L.le_x, float(L.ft["inner"][1][1])), (fx0, float(L.ft["inner"][0][1])),
             (float(L.ft["le_X"]), 0.5 * (float(L.ft["inner"][0][1]) + yfo)), (fx0, yfo),
             (L.le_x, float(L.y_out(L.le_x))), (1400.0, float(L.y_out(1400.0))),
             (float(L.ch_a[0]), float(L.y_out_rear(L.ch_a[0]))), (L.rear_x, float(L.y_out_rear(L.rear_x))),
             (L.rear_x, ty), (xa, ty)]
    poly = [(L.le_x, 0.0)] + right + [(xa, 0.0)] + [(x, -y) for x, y in reversed(right)]
    return extrude(poly, L.z0, L.z0 + L.t, lambda a, c, e: np.stack([a, c, e], axis=1), region=C, src=NAME + ":floor")


def main_plate(L, lod):
    if lod == 2:
        return plate_outline_lod2(L)
    m2 = plate_mesh2d(L, lod)
    xa, ty = L.xa, L.tunnel_y
    r = float(L.pl["rim_r"])

    def rim_r(P):
        buried = ((np.abs(P[:, 0] - xa) < 0.5) & (np.abs(P[:, 1]) <= ty + 0.5)) | \
                 ((np.abs(np.abs(P[:, 1]) - ty) < 0.5) & (P[:, 0] >= xa - 0.5))
        return np.where(buried, 0.0, r if lod < 2 else 0.0)

    foot_x = L.le_x - 0.5
    edge_line = [float(v) for v in L.pl.get("livery_edge_line_X", [L.le_x, float(L.ch_a[0])])]

    def face_attr(kind, c):
        # D5-REVISED template v3: the floor-edge line (the rim of the main plate's outer edge, 12 mm tall) is the lower
        # band (navy in C) over design plate.livery_edge_line_X (to where the floor corner's curl begins): the rim is its
        # own strip of quads, so the boundaries are the rim's top / bottom edge loops and one rim edge at each end
        if kind == "rim" and edge_line[0] <= c[0] <= edge_line[1] and abs(float(L.d_out(c[0], c[1]))) < 3.0:
            return reg.REGION["prow"], 0, NAME + ":floor"
        return C, 0, NAME + (":floor_foot" if c[0] < foot_x else ":floor")

    k = int(L.pl["rim_k"]) if lod == 0 else 1
    return plate(m2, L.surf, round_rim(rim_r, k), face_attr=face_attr, smooth_deg=70.0, src=NAME + ":floor",
                 region=C)


# ==================================================================== keel / stepped centre (Floor Body part 1)
class Keel:
    def __init__(self, sp, L):
        d = sp.d
        self.L = L
        self.k = d["floor"]["keel"]
        self.ref = d["floor"]["reference_Z0_half_Y"]
        nc = d["nose_chassis"]
        cols = nc["columns"]
        st = np.array(nc["stations"], dtype=np.float64)
        self.nx, self.nzb, self.nwb = st[:, cols.index("X")], st[:, cols.index("zb")], st[:, cols.index("w_bot")]
        from .cockpit import Tub
        self.tub = Tub(sp)
        self.rv1 = [(350.0, 25.0), (1250.0, 340.0), (1400.0, 390.0), (2350.0, 390.0), (2625.0, 350.0),
                    (2775.0, 300.0), (2925.0, 240.0), (3700.0, 75.0)]  # RV-FLOOR-BODY part 1 plan (half)

    def chassis(self, x):
        """(bottom Z, bottom half-width limit) of the chassis above the keel."""
        if x <= self.nx[-1]:
            return float(np.interp(x, self.nx, self.nzb)), float(np.interp(x, self.nx, self.nwb))
        return float(self.nzb[-1]), float(self.tub.w_out(min(x, self.tub.x1)))

    def w_ref(self, x):
        X, Y = self.ref["X"], self.ref["Y"]
        if x > X[-1]:
            return 0.0
        return float(np.interp(x, X, Y)) if x < 2855.0 else float(np.interp(x, [2855.0, 3055.0], [70.0, 50.0]))

    def section(self, x, arc):
        k = self.k
        m = float(k["margin"])
        rr = k["rear"]
        if x < rr["X"][0]:
            wb = float(lin(self.rv1, x)) - m
            zbot = float(k["bottom_in_bib_Z"]) if x < float(k["bib_end_X"]) else 0.0
        else:
            wb = float(np.interp(x, rr["X"], rr["Y"]))
            zbot = float(np.interp(x, rr["X"], rr["bottom_Z"]))
        zc, wc = self.chassis(x)
        if x <= float(k["tall_to_X"]):
            ztop = zc + float(k["bury"])
            wt = min(wb - 6.0, wc - float(k["chassis_clear"]))
        elif x < float(k["low_from_X"]):
            ztop = zc + float(k["bury"])
            wt = min(wb - 6.0, wc - float(k["chassis_clear"]))
        elif x < self.L.xa:
            ztop, wt = self.L.z0 + 6.0, wb - 6.0
        else:
            ztop, wt = float(self.L.roof(x)) + 6.0, wb - 6.0
        if x > float(k["tall_to_X"]) and x < float(k["low_from_X"]):
            ztop = self.L.z0 + 6.0 if x >= 0.5 * (float(k["tall_to_X"]) + float(k["low_from_X"])) else ztop
        zwall = min(float(k["wall_Z"]), zbot + 0.6 * (ztop - zbot))
        wref = self.w_ref(x)
        rbc = float(np.clip(wb - wref - 3.0, 4.0, 30.0))
        y0 = float(k["trim_Y0"])
        z_out = zbot + float(k["trim_k"]) * max(0.0, wb - y0)
        y1 = min(y0, wb - rbc - 8.0)
        wt = min(wt, wb - 4.0)
        zsh = min(zwall + (wb - wt), ztop - 3.0)
        corners = [(0.0, zbot), (max(y1, 0.3 * wb), zbot), (wb, z_out), (wb, zwall), (wt, zsh), (wt, ztop), (0.0, ztop)]
        if arc == 0:  # LOD1 / LOD2: a plain rectangle (the step wall at the RV width, the buried top)
            return np.array([(0.0, zbot), (wb, zbot), (wb, ztop), (0.0, ztop)])
        sr = float(k["shoulder_r"])
        radii = [0, float(k["trim_r"]), rbc, sr, sr, 0, 0]
        segs = [0, 1, max(arc - 1, 1), 1, 1, 0, 0]
        half, _ = rounded_chain(corners, radii, segs, edge_div=0)
        return half

    def stations(self, lod):
        k = self.k
        x0, x1 = k["X"]
        if lod > 0:
            return [x0, 480.0, 700.0, 1185.0, 1195.0, 1400.0, 2350.0, 2855.0, 2882.0, x1] if lod == 1 else \
                [x0, 700.0, 1185.0, 1195.0, 2855.0, x1]
        nose = [x0 + float(k["nose_len"]) * (1.0 - math.cos(0.5 * math.pi * i / 3.0)) for i in range(4)]
        dx = float(k["stations_dx"])
        must = [600.0, 700.0, 850.0, 980.0, 1100.0, 1185.0, 1195.0, 1205.0, 1250.0, 1400.0, 2350.0, 2625.0] +             list(k["rear"]["X"])
        body = stations(nose[-1], x1, dx, must=must, min_gap=5.0)
        return nose[:-1] + list(body)

    def build(self, lod):
        k = self.k
        arc = int(k["arc_lod0"]) if lod == 0 else 0
        xs = self.stations(lod)
        x0 = xs[0]
        nl = float(k["nose_len"])
        rings = []
        for x in xs:
            half = self.section(max(x, x0 + nl), arc)
            if x < x0 + nl and lod == 0:  # plan-rounded nose: the section's width scales with a quarter ellipse
                s = max(math.sin(0.5 * math.pi * (x - x0) / nl), 0.18)
                half = half.copy()
                half[:, 0] *= s
            ring = mirror_half_ring(half)
            P = np.stack([np.full(len(ring), x), ring[:, 0], ring[:, 1]], axis=1)
            ra, rb = k["rake_X"]
            sh = float(k["rake"]) * float(np.clip((rb - x) / (rb - ra), 0.0, 1.0))
            P[:, 0] -= sh * (P[:, 2] - P[:, 2].min())  # the raked front leans forward (RV front plane)
            if sh > 0:  # ... into a narrower stretch of the RV plan: scale Y to the plan width at each point's own X
                m = float(k["margin"])
                lim = np.interp(P[:, 0], *zip(*self.rv1)) - m
                here = float(np.interp(x, *zip(*self.rv1))) - m
                P[:, 1] *= np.minimum(1.0, lim / here)
            rings.append(P)
        return loft(np.array(rings), cap0="grid", cap1="grid", region=C, src=NAME + ":keel").mesh


# ==================================================================== bib
def bib(sp, lod):
    b = sp.d["floor"]["bib"]
    hw = b["half_w"]
    x0, x1 = b["X"]
    xle = x0 + float(b["le_chevron"])

    def w(x):
        return lin(hw, x)

    if lod > 0:
        poly = [(x0, 0.0), (xle, float(w(xle))), (hw[1][0], hw[1][1]), (x1, float(w(x1)))]
        poly = poly + [(x, -y) for x, y in reversed(poly[1:])]
        return extrude(poly, 0.0, float(b["edge_Z"]) + 6.0, lambda a, c, e: np.stack([a, c, e], axis=1), region=C,
                       src=NAME + ":bib")
    xs = stations(xle, x1, 130.0, must=[hw[1][0]])
    nv = 5
    B = np.stack([xs, -w(xs)], axis=1)
    T = np.stack([xs, w(xs)], axis=1)
    yl = np.linspace(-w(xle), w(xle), nv)
    Lb = np.stack([x0 + (xle - x0) * np.abs(yl) / w(xle), yl], axis=1)
    Lb[0], Lb[-1] = B[0], T[0]
    Rb = np.stack([np.full(nv, x1), np.linspace(-w(x1), w(x1), nv)], axis=1)
    Rb[0], Rb[-1] = B[-1], T[-1]
    m2 = Mesh2D()
    m2.add_grid(coons(B, T, Lb, Rb), "bib")
    ez, tz = float(b["edge_Z"]), float(b["top_Z"])

    def surf(P, h):
        x, y = P[:, 0], P[:, 1]
        c = smooth((x - x0) / 150.0)
        top = ez + (tz - ez) * c * np.clip(1.0 - (y / w(x)) ** 2, 0.0, 1.0)
        return np.stack([x, y, h * top], axis=1)

    return plate(m2, surf, round_rim(float(b["rim_r"]), 2), smooth_deg=70.0, src=NAME + ":bib", region=C)


# ==================================================================== plank
def plank_outline(pk):
    """Half-width w(x) of RV-PLANK's plan (with its R25 / R2000 fillets)."""
    poly = [tuple(p) for p in pk["plan"]]
    fil = floor_geom.fillet_polygon(poly, {int(k): float(v) for k, v in pk["fillets"].items()}, seg_deg=0.5)
    up = fil[fil[:, 1] > 1e-6]
    up = up[np.argsort(up[:, 0], kind="stable")]
    xs, ys = [], []
    for x, y in up:
        if xs and abs(x - xs[-1]) < 1e-9:
            ys[-1] = max(ys[-1], y)
        else:
            xs.append(x)
            ys.append(y)
    return np.array(xs), np.array(ys)


def plank(sp, lod):
    pk = sp.d["floor"]["plank"]
    x0, x1 = pk["X"]
    t = float(pk["thick"])
    wx, wy = plank_outline(pk)

    def w(x):
        return np.interp(x, wx, wy)

    if lod > 0:
        xs = [x0, 690.0, 2100.0, x1] if lod == 1 else [x0, x1]
        poly = [(x, float(w(x))) for x in xs] + [(x, -float(w(x))) for x in reversed(xs)]
        return extrude(poly, -t, 0.0, lambda a, c, e: np.stack([a, c, e], axis=1), region=C, flag=MATTE,
                       src=NAME + ":plank")
    holes = [float(v) for v in pk["holes"]["X"]]
    r = 0.5 * float(pk["holes"]["d"])
    nq = int(pk["holes"]["segments"]) // 4
    a = 38.0
    m2 = Mesh2D()

    def side_pts(x, n):
        return np.stack([np.full(n, x), np.linspace(-w(x), w(x), n)], axis=1)

    tiles = []
    for xh in holes:
        # four quadrant patches between the hole circle and the tile's sides
        right = side_pts(xh + a, nq + 1)
        left = side_pts(xh - a, nq + 1)[::-1]
        top_x = np.linspace(xh + a, xh - a, nq + 1)
        top = np.stack([top_x, w(top_x)], axis=1)
        bot_x = np.linspace(xh - a, xh + a, nq + 1)
        bot = np.stack([bot_x, -w(bot_x)], axis=1)
        for q, outer in enumerate((right, top, left, bot)):
            ang = np.radians(-45.0 + 90.0 * q + np.linspace(0.0, 90.0, nq + 1))
            inner = np.stack([xh + r * np.cos(ang), r * np.sin(ang)], axis=1)
            G = np.stack([inner, outer], axis=1)  # (nq + 1, 2, 2): radial direction = 2 points
            m2.add_grid(G, "tile")
        tiles.append((xh, left[::-1], right))
    # strips between the tiles (their sides are the tiles' side columns, bit-identical)
    segs = [(x0, None, holes[0] - a, tiles[0][1])]
    for i in range(len(tiles) - 1):
        segs.append((holes[i] + a, tiles[i][2], holes[i + 1] - a, tiles[i + 1][1]))
    segs.append((holes[-1] + a, tiles[-1][2], x1, None))
    for xs0, lcol, xe, rcol in segs:
        rear = xe >= x1 - 1e-6
        # dense where RV-PLANK's outline curves (the R25 corner, the two R2000 fillets): chord sag <= 0.4 mm
        fil_must = [438.0, 446.0] + list(np.arange(500.0, 885.0, 95.0)) + \
            list(np.arange(2020.0, 2185.0, 80.0))
        rw_ = float(pk["chamfer_rear"][1])
        xs = stations(xs0, xe, 420.0, must=([x1 - rw_] if rear else []) + fil_must, min_gap=5.0)
        if rear:
            xs = np.array([v for v in xs if v <= x1 - rw_ + 1e-6 or v >= x1 - 1e-6])
        n = nq + 1
        Lc = lcol if lcol is not None else side_pts(xs0, n)
        Rc = rcol if rcol is not None else side_pts(xe, n)
        B = np.stack([xs, -w(xs)], axis=1)
        T = np.stack([xs, w(xs)], axis=1)
        B[0], T[0], B[-1], T[-1] = Lc[0], Lc[-1], Rc[0], Rc[-1]
        m2.add_grid(coons(B, T, Lc, Rc), "strip")
    cl, crr = pk["chamfer_lower"], pk["chamfer_rear"]
    hz_l = float(cl[0]) / t  # the chamfer rises 6 mm (of 10) at the outline

    def rim(P, nrm, miter):
        ext = np.ptp(P, axis=0)
        if ext.max() < 3.0 * r:  # a hole: straight through
            return np.zeros((len(P), 2)), np.tile([0.0, 1.0], (len(P), 1))
        # the front and rear edges' bottoms are raised by the ramps (surf): no in-plane inset there
        inset = np.where(((P[:, 0] > x1 - 0.5) | (P[:, 0] < x0 + 0.5)) & (np.abs(P[:, 1]) < w(P[:, 0]) - 0.5), 0.0,
                         float(cl[1]))
        O = np.stack([-inset, np.zeros(len(P)), np.zeros(len(P))], axis=1)
        H = np.tile([0.0, hz_l, 1.0], (len(P), 1))
        return O, H

    rh, rw = float(crr[0]), float(crr[1])

    def surf(P, h):
        # RV-PLANK: 6 x 100 chamfer at the rear edge, 6 x 12 at the front edge (the side edges' 6 x 12 is the rim)
        zb = -t + rh * np.clip((P[:, 0] - (x1 - rw)) / rw, 0.0, 1.0) + \
            float(cl[0]) * np.clip((x0 + float(cl[1]) - P[:, 0]) / float(cl[1]), 0.0, 1.0)
        return np.stack([P[:, 0], P[:, 1], zb + h * (0.0 - zb)], axis=1)

    def face_attr(kind, c):
        return C, MATTE, NAME + ":plank"

    return plate(m2, surf, rim, face_attr=face_attr, smooth_deg=40.0, src=NAME + ":plank", region=C)


# ==================================================================== boards, vane
def board_plate(L, b, bb, bd, lod):
    """One in-wash board (right side): a plate in the (X, Z) plane on its curved plan centreline. bb = this board's
    design entry, bd = design floor.boards."""
    x0, x1 = b.X
    zmin = float(bd["bottom_min_Z"])
    top_pts = [tuple(p) for p in bb["top"]]
    cr = bb["corner_r"]

    def zbb(x):
        return np.maximum(zmin, L.zb(x, b.y(x)) + 4.0)

    ch, _ = rounded_chain(top_pts, [0.0] + [float(v) for v in cr[:len(top_pts) - 2]] + [0.0],
                          [0] + [4] * (len(top_pts) - 2) + [0])
    ch = ch[np.argsort(ch[:, 0], kind="stable")]

    def ztop(x):
        return np.interp(x, ch[:, 0], ch[:, 1])

    if lod > 0:
        xs = [x0, 0.5 * (x0 + x1), x1] if lod == 1 else [x0, x1]
        poly = [(x, float(zbb(x))) for x in xs] + [(x, float(ztop(x))) for x in reversed(xs)]
        xm = 0.5 * (x0 + x1)
        ym = 0.5 * float(b.y(x0) + b.y(x1))
        slope = float(b.y(x1) - b.y(x0)) / (x1 - x0)  # the chord of the curved centreline
        ln = math.sqrt(1.0 + slope * slope)
        nx, ny = -slope / ln, 1.0 / ln

        def to3d(a, e, c):
            return np.stack([a + c * nx, ym + slope * (a - xm) + c * ny, e], axis=1)

        return extrude(poly, -b.t / 2, b.t / 2, to3d, region=C, src=NAME + ":wake_board")
    nu, nv = int(bb["u"]) + 1, int(bb["v"]) + 1
    m2 = Mesh2D()
    if "slot" in bb:
        # four patches round the slot: front block, lower and upper strips, rear block (conforming columns). Gate fix
        # r2: the blocks carry form.rows_band extra rows across the slot's Z band (the joggle's S) and the upper strip
        # form.rows_hi points (the curl), so the displaced board shades smoothly
        (sx0, sx1), (sz0, sz1) = bb["slot"]["X"], bb["slot"]["Z"]
        fm = bb.get("form") or {}
        nl, nl_hi, nb = 3, int(fm.get("rows_hi", 3)), int(fm.get("rows_band", 0))

        def col(x):
            lo = np.linspace(float(zbb(x)), sz0, nl)
            band = np.linspace(sz0, sz1, nb + 2)[1:-1]
            hi = np.linspace(sz1, float(ztop(x)), nl_hi)
            z = np.concatenate([lo, band, hi])
            return np.stack([np.full(len(z), x), z], axis=1)

        def plain(x, ref):
            # the block's far column takes the slot column's row fractions, so the rows run level across the block
            zr = col(ref)[:, 1]
            f = (zr - zr[0]) / (zr[-1] - zr[0])
            z = float(zbb(x)) + f * (float(ztop(x)) - float(zbb(x)))
            return np.stack([np.full(len(z), x), z], axis=1)

        le_bulge = float(fm.get("le_bulge", 0.0))

        def block(xa_, xb_, n, slot_left, bulge=0.0):
            xs = np.linspace(xa_, xb_, n)
            B = np.stack([xs, zbb(xs)], axis=1)
            T = np.stack([xs, ztop(xs)], axis=1)
            Lc, Rc = (col(xa_), plain(xb_, xa_)) if slot_left else (plain(xa_, xb_), col(xb_))
            if bulge > 0.0:
                # W2 (P-polish, realism r3 minor 'floor board: a straight vertical leading edge with square corners'):
                # the leading edge bows FORWARD by `bulge` at mid-height (a sine along the column, 0 at the floor and at
                # the top corner), ahead of XF 825 where no in-wash applies and inside RV-FLOOR-BOARD (X >= 650); the
                # board still covers RS-FLOOR-BOARD (X >= 675) in side view
                f = (Lc[:, 1] - Lc[0, 1]) / max(Lc[-1, 1] - Lc[0, 1], 1e-9)
                Lc = Lc.copy()
                Lc[:, 0] -= bulge * np.sin(math.pi * f)
            B[0], T[0], B[-1], T[-1] = Lc[0], Lc[-1], Rc[0], Rc[-1]
            return coons(B, T, Lc, Rc)

        m2.add_grid(block(x0, sx0, int(fm.get("front_cols", 3)), False, le_bulge), "board")
        x_lvl = fm.get("level_to_X")
        if x_lvl is not None and sx1 < float(x_lvl) < x1:
            # gate fix r2: aft of the slot the rows stay LEVEL (every column is col(x)) until the offsets have faded
            # out; coons rows falling with the top edge crossed the joggle's Z band obliquely and the facets picked up
            # a false outboard turn (C3.5 in-wash)
            xl = float(x_lvl)
            m2.add_grid(np.stack([col(float(x)) for x in np.linspace(sx1, xl, int(fm.get("level_cols", 3)))]), "board")
            m2.add_grid(block(xl, x1, 3, True), "board")
        else:
            m2.add_grid(block(sx1, x1, 4, True), "board")
        xs = np.linspace(sx0, sx1, max(nu - 3, 3))
        for lo_hi in ("lo", "hi"):
            Lc, Rc = col(sx0), col(sx1)
            if lo_hi == "lo":
                Lc, Rc = Lc[:nl], Rc[:nl]
                B = np.stack([xs, zbb(xs)], axis=1)
                T = np.stack([xs, np.full(len(xs), sz0)], axis=1)
            else:
                Lc, Rc = Lc[-nl_hi:], Rc[-nl_hi:]
                B = np.stack([xs, np.full(len(xs), sz1)], axis=1)
                T = np.stack([xs, ztop(xs)], axis=1)
            B[0], T[0], B[-1], T[-1] = Lc[0], Lc[-1], Rc[0], Rc[-1]
            m2.add_grid(coons(B, T, Lc, Rc), "board")
    else:
        xs = np.linspace(x0, x1, nu)
        B = np.stack([xs, zbb(xs)], axis=1)
        T = np.stack([xs, ztop(xs)], axis=1)
        Lb = np.stack([np.full(nv, x0), np.linspace(B[0, 1], T[0, 1], nv)], axis=1)
        Rb = np.stack([np.full(nv, x1), np.linspace(B[-1, 1], T[-1, 1], nv)], axis=1)
        m2.add_grid(coons(B, T, Lb, Rb), "board")

    def surf(P, h):
        x = P[:, 0]
        nx, ny = b.normal(x)
        o = (h - 0.5) * b.t + b.disp(x, P[:, 1])
        return np.stack([x + o * nx, b.y(x) + o * ny, P[:, 1]], axis=1)

    return plate(m2, surf, round_rim(float(bd["rim_r"]), 2), smooth_deg=70.0, src=NAME + ":wake_board", region=C)


def board_vane(L, bd, lod):
    """A cambered horizontal vane spanning from the inner board to the main board (tips buried in both)."""
    vd = bd["vane"]
    x0, x1 = vd["X"]
    chord = x1 - x0
    sec = teardrop_ring(chord, float(vd["chord_thick"]), 2.0, 7 if lod == 0 else 3, 2 if lod == 0 else 1, 5 if lod == 0 else 3)
    s = sec[:, 0] / chord + 0.5
    sec = np.stack([sec[:, 0], sec[:, 1] - float(vd["camber"]) * chord * 4.0 * s * (1.0 - s)], axis=1)
    sec = rotate2d(sec, (0.0, 0.0), math.radians(-float(vd["aoa_deg"])))
    cx, cz = 0.5 * (x0 + x1), float(vd["Z"])
    X = cx + sec[:, 0]
    rings = []
    bi, bm = L.board_inner, L.board_main
    for u in np.linspace(0.0, 1.0, 3):
        yi = bi.y(X) - 1.0
        ym = bm.y(X) + bm.disp(X, cz + sec[:, 1]) * bm.normal(X)[1] + 1.0  # gate fix r2: the main board's joggle / curl
        rings.append(np.stack([X, yi + u * (ym - yi), cz + sec[:, 1]], axis=1))
    return loft(np.array(rings), cap0="ear", cap1="ear", region=C, src=NAME + ":wake_vane").mesh


# ==================================================================== leading-edge device
def le_device(L, sp, lod):
    le = sp.d["floor"]["le_device"]
    (x0, x1), (y0, y1) = le["X"], le["Y"]
    vd = le["vane"]
    chord = x1 - x0
    th = float(vd["thick"])
    n = (7, 2, 5) if lod == 0 else (3, 1, 3)
    sec = teardrop_ring(chord, th, float(vd["te_r"]), *n)
    s = sec[:, 0] / chord + 0.5
    sec = np.stack([sec[:, 0], sec[:, 1] - float(vd["camber"]) * chord * 4.0 * s * (1.0 - s)], axis=1)
    aoa = math.atan2(float(vd["le_Z"]) - float(vd["te_Z"]), chord)  # nose up: LE higher than the TE
    sec = rotate2d(sec, (0.0, 0.0), -aoa)
    cx, cz = 0.5 * (x0 + x1), 0.5 * (float(vd["le_Z"]) + float(vd["te_Z"]))
    ep = le["end_plates"]
    ya, yb = ep["Y"]
    ys = np.linspace(ya, yb, 3 if lod == 0 else 2)
    rings = [np.stack([cx + sec[:, 0], np.full(len(sec), y), cz + sec[:, 1]], axis=1) for y in ys]
    vane = loft(np.array(rings), cap0="ear", cap1="ear", region=C, src=NAME + ":le_device").mesh
    parts = [vane]
    vz_top = float(np.max(cz + sec[:, 1]))
    et = float(ep["thick"])
    for yc in (ya, yb):
        xs = np.linspace(x0 - 4.0, x1 + 4.0, 3 if lod == 0 else 2)
        zb_ = L.zt(xs, np.full(len(xs), yc)) - 4.0
        zt_ = np.full(len(xs), vz_top + 5.0)
        if lod > 0:
            poly = [(x, z) for x, z in zip(xs, zb_)] + [(x, z) for x, z in zip(xs[::-1], zt_[::-1])]
            parts.append(extrude(poly, yc - et / 2, yc + et / 2, lambda a, e, c: np.stack([a, c, e], axis=1),
                                 region=C, src=NAME + ":le_device"))
            continue
        nv = 3
        B = np.stack([xs, zb_], axis=1)
        T = np.stack([xs, zt_], axis=1)
        Lp = np.stack([np.full(nv, xs[0]), np.linspace(B[0, 1], T[0, 1], nv)], axis=1)
        Rp = np.stack([np.full(nv, xs[-1]), np.linspace(B[-1, 1], T[-1, 1], nv)], axis=1)
        m2 = Mesh2D()
        m2.add_grid(coons(B, T, Lp, Rp), "le_plate")

        def surf(P, h, yc=yc):
            return np.stack([P[:, 0], np.full(len(P), yc - et / 2 + h * et), P[:, 1]], axis=1)

        parts.append(plate(m2, surf, round_rim(float(ep["rim_r"]), 2), smooth_deg=70.0, src=NAME + ":le_device",
                           region=C))
    return MeshData.merge(parts)


# ==================================================================== build
def build(ctx, lod):
    sp = ctx.spec
    L = FloorLaw(sp)
    bd = sp.d["floor"]["boards"]
    parts = [main_plate(L, lod), Keel(sp, L).build(lod)]
    if lod < 2:
        parts.append(bib(sp, lod))
    if lod == 0:
        parts.append(plank(sp, lod))
    side = [board_plate(L, L.board_main, bd["main"], bd, lod)]
    if lod < 2:
        side.append(board_plate(L, L.board_inner, bd["inner"], bd, lod))
    if lod == 0:
        side.append(board_vane(L, bd, lod))
        side.append(le_device(L, sp, lod))
    parts.append(MeshData.merge(side).with_mirror())
    return [("body", MeshData.merge(parts))]
