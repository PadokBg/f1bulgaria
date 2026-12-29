# SPDX-License-Identifier: GPL-3.0-or-later
"""Padok marks (wave 2): mark panels on the merged body (finish flags 1 / 3), their UVs, and the SDF marks atlas.

Every mark is DATA in design livery.padok_marks; this module measures the real glyphs from the font at build time
(p26/marks_atlas.py: Exo 2 Black, vendored under scripts/game/car/fonts with its OFL), fits them inside the creases
of the built LOD0 surface with the design margin, picks the faces the ink lands on, gives those faces UVs into the
mark's atlas island and renders the atlas. Glyph edges come from the signed distance field, never from the
tessellation: a panel is just "the faces under the ink" and carries no field of its own (W2: no blank white fields).

Two ways to place a mark (livery.padok_marks[*].kind):
- "crease": the sidepod flank. s = arc length along the rear body's shoulder crease (the red | navy boundary, an edge
  loop of its loft), d = distance from it (+ on the red canvas, - on the navy band). Two islands:
  the PINSTRIPE is the band |d| <= width / 2 between two square ends, on every outer-skin face it crosses; its U runs
  along s through a piecewise-linear map with true scale around both ends and one compressed run between them (the
  band is uniform along s there), the right side's map the reflection of the left's.
  The WORDMARK sits in (s, d) with its baseline parallel to the crease, on the navy faces the stripe does not use
  (a face carries one mark), centred in the room left between them and the undercut crease (sidepods.undercut) with
  the margin; its island is u = s - text centre (the right side reflected, reading rear -> front), v = d.
- "planar": a planar projection in a frame (u right, v up, n = u x v outward) at the mark's anchor. sides "both":
  the canonical layout is the LEFT side (FIA -Y, text reads front -> rear); right-side faces are mirrored into it
  and U is reflected about the text centre (they read rear -> front), so the island is symmetric about its centre.
  "centre" (nose tip, nose top) and "left" marks are single panels.

Fit: the "available" surface of a mark (its candidate faces, projected; for the wordmark minus the stripe's faces; for
the fin minus the part buried under the engine cover) is rasterised at 2 px / mm and every ink pixel must lie at least
margin_mm inside it - for a both-sides mark also the ink's mirror image. The design size is shrunk in 2 % steps
down to its minimum when the margin fails (reported); a placement search (search_mm) may shift the text first.
Flags: "marks" = finish flag 1 (sampled only with uMarksOn = 1, Padok only); "number" = flag 3, the car's NUMBER
TEXTURE: for Padok the marks atlas itself (its number islands hold 26 and the driver code), for a rival a runtime
canvas that draws its own number into the same normalised island rectangles (wave 4). Faces that already carry a
finish flag (metal, satin) are never re-flagged.
LODs: every mark on LOD0. A row that lists LOD 1 also gets its own LOD1 island at lod1_density_px_per_mm, with the
LOD1 body's faces under the same ink (crease: the LOD0 crease frame; planar: the LOD0 frame, lod1_normal_min_cos for
the coarser facets). W2 gate fix r1 had dropped all LOD1 ink: the flank word, drawn at the LOD0-like 0.7 px per mm, was
a 3-4 px white fleck on the phone player car (LOD1 in chase) that flickered, because the phone paint's SDF edge has a
fixed width and an island 25-35x denser than the screen leaves it far under a pixel. Step 7 (W2.5, cars-02 / P4)
brings the two Padok wordmarks back on LOD1 at a phone-safe density instead (design livery.marks_atlas lod1_rule):
LOD1 is drawn only on phones, at most ~0.07 device px per real mm, so a ~0.1 px per mm island keeps the fixed edge
about a pixel wide and never magnifies. LOD2 carries no ink. A planar row may name `exclude_marks` (ids of rows planned
before it, e.g. the pinstripe): their faces are never its candidates (a face carries one mark).

Outputs (apply at LOD0, when the build has an --out path): <out dir>/marks_atlas.png (2048 x 512, RGB, linear SDF,
encoding in marks_atlas.py) and <out dir>/marks_atlas.json (font sha256, islands, inks, per-mark fit report).
"""
import hashlib
import json
import math
from pathlib import Path

import numpy as np

from .. import marks_atlas as MA
from .. import registry as reg
from ..section import Pchip

NAME = "marks"
M, N3 = reg.FLAG["marks"], reg.FLAG["number"]
FLAGS = {"marks": M, "number": N3}
FONT_DEFAULT = Path(__file__).resolve().parents[2] / "fonts" / "Exo2-Black.ttf"
FIT_PX_PER_MM = 2.0
ISLAND_PAD_PX = 2
RED = (reg.REGION["crown"], reg.REGION["accent_line"])
NAVY = (reg.REGION["prow"],)


class MarksError(ValueError):
    """A mark cannot be placed (missing geometry, no fit even at its minimum size, island overflow)."""


# ============================================================================== small geometry helpers
def _unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / max(float(np.linalg.norm(v)), 1e-12)


def _src_mask(mesh, names):
    s = np.asarray(mesh.src).astype(str)
    m = np.zeros(len(s), dtype=bool)
    for n in names:
        m |= s == n
    return m


def _corner_index(mesh):
    cv, cf, lens = mesh.corner_arrays()
    starts = np.concatenate([[0], np.cumsum(lens)[:-1]]) if len(lens) else np.zeros(0, dtype=np.int64)
    return cv, cf, starts, lens


def _poly_ccw(P):
    x, y = P[:, 0], P[:, 1]
    a = 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))
    return P if a >= 0 else P[::-1]


class Grid:
    """A raster window over a mark's 2D frame (mm), y up in mm, rows top-down."""

    def __init__(self, lo, hi, px_per_mm=FIT_PX_PER_MM):
        self.k = float(px_per_mm)
        self.lo = np.asarray(lo, dtype=np.float64)
        self.hi = np.asarray(hi, dtype=np.float64)
        self.w = int(math.ceil((self.hi[0] - self.lo[0]) * self.k)) + 1
        self.h = int(math.ceil((self.hi[1] - self.lo[1]) * self.k)) + 1

    def px(self, P):
        P = np.asarray(P, dtype=np.float64)
        return np.column_stack([(P[:, 0] - self.lo[0]) * self.k, (self.hi[1] - P[:, 1]) * self.k])

    def fill(self, polys_mm):
        return MA.coverage([self.px(_poly_ccw(p)) for p in polys_mm if len(p) >= 3], self.w, self.h, 1)

    def centres(self):
        xs = self.lo[0] + (np.arange(self.w) + 0.5) / self.k
        ys = self.hi[1] - (np.arange(self.h) + 0.5) / self.k
        return xs, ys


# ============================================================================== text
def _text(font, mk, size_mm):
    """Glyph list + metrics of a mark's text at `size_mm` (cap height, or digit height for numbers), plus the ink split
    into atlas channels: {"R": [...], "G": [...]} (text coordinates, mm, origin at the ink box centre)."""
    basis = mk.get("size_basis", "cap")
    cap = size_mm if basis == "cap" else size_mm * font.cap_height / MA.glyph_ink_height(font, "2")
    text = mk["text"]
    dot = mk.get("dot")
    full = text + ("." if dot else "")
    glyphs, met = MA.text_outline(font, full, cap, float(mk.get("tracking_em", 0.0)))
    ch_text = mk.get("channel", "R")
    ink = {}
    for i, g in enumerate(glyphs):
        polys = g["polys"]
        if dot and i == len(glyphs) - 1:
            # the dot: a true circle on the period's ink box (brand rule: a round dot on the baseline, as on the site)
            x0, y0, x1, y1 = g["box"]
            r = 0.25 * ((x1 - x0) + (y1 - y0))
            polys = [MA.circle(0.5 * (x0 + x1), 0.5 * (y0 + y1), r)]
            ink.setdefault(dot.get("channel", ch_text), []).extend(polys)
        else:
            ink.setdefault(ch_text, []).extend(polys)
    allp = np.vstack([p for ps in ink.values() for p in ps])
    lo, hi = allp.min(0), allp.max(0)
    c = 0.5 * (lo + hi)
    ink = {ch: [p - c for p in ps] for ch, ps in ink.items()}
    met = dict(met)
    met["cap_mm"] = cap
    met["size_mm"] = size_mm
    met["ink_w_mm"], met["ink_h_mm"] = float(hi[0] - lo[0]), float(hi[1] - lo[1])
    met["baseline_below_centre_mm"] = float(c[1])  # baseline y = -c[1] in centred text coordinates
    met["glyph_boxes"] = [{"char": g["char"], "box": [round(v, 2) for v in g["box"]] if g["box"] else None} for g in glyphs]
    return ink, met


def _all_polys(ink):
    return [p for ps in ink.values() for p in ps]


# ============================================================================== planar marks
class Planar:
    """A mark's projection frame: u = text right, v = text up, n = u x v the outward normal, origin at the text
    centre."""

    def __init__(self, anchor, n_ref, up):
        self.n = _unit(n_ref)
        v = np.asarray(up, dtype=np.float64)
        v = _unit(v - np.dot(v, self.n) * self.n)
        self.v = v
        self.u = np.cross(v, self.n)
        self.o = np.asarray(anchor, dtype=np.float64)

    def uv(self, P):
        D = np.asarray(P, dtype=np.float64) - self.o
        return np.column_stack([D @ self.u, D @ self.v])


def _candidates(mesh, nrm, cen, mk, side, exclude=None):
    """Candidate faces of a planar mark on one side ('left' = FIA -Y, 'right', 'all'), minus `exclude` (faces other
    marks already use)."""
    m = _src_mask(mesh, mk["parts"]) & (mesh.flag == reg.FLAG["default"])
    if exclude:
        m[np.fromiter(exclude, dtype=np.int64)] = False
    if mk.get("regions"):
        m &= np.isin(mesh.region, [reg.REGION[r] for r in mk["regions"]])
    box = mk.get("box")
    if box:
        # the box is given for the canonical (left, FIA -Y) layout: a right-side face is tested as its mirror image
        # (W2 gate fix r1: a box with a one-sided Y range dropped every right-side face of the engine-cover lockup)
        cb = cen * np.array([1.0, -1.0, 1.0]) if side == "right" else cen
        for ax in range(3):
            m &= (cb[:, ax] >= box[ax][0]) & (cb[:, ax] <= box[ax][1])
    n_ref = _unit(mk["normal"])
    if side == "left":
        m &= cen[:, 1] < 0
        m &= nrm @ n_ref >= mk["normal_min_cos"]
    elif side == "right":
        m &= cen[:, 1] > 0
        m &= (nrm * np.array([1.0, -1.0, 1.0])) @ n_ref >= mk["normal_min_cos"]
    else:
        m &= nrm @ n_ref >= mk["normal_min_cos"]
    return np.nonzero(m)[0]


def _face_polys(mesh, faces, fn):
    """[(k, 2) polygon per face] in a 2D frame fn(P3) -> (k, 2)."""
    return [fn(mesh.v[list(mesh.faces[f])]) for f in faces]


def _plan_planar(ctx, font, mk, meshes, exclude=None):
    mesh, nrm, cen = meshes[0]
    sides = mk.get("sides", "centre")
    fit_side = "left" if sides in ("both", "left") else "all"
    cand = _candidates(mesh, nrm, cen, mk, fit_side, exclude)
    if len(cand) == 0:
        return None, {"status": "skipped", "why": "no candidate faces in this build"}
    anchor = np.array(mk["anchor"], dtype=np.float64)
    fr = Planar(anchor, mk["normal"], mk["up"])
    margin = float(mk.get("margin_mm", 10.0))
    clamp = max(60.0, 3.0 * margin)  # distances are exact up to here (and reported as >= clamp beyond)
    size = float(mk["size_mm"])
    size_min = float(mk.get("size_min_mm", size))
    su, sv = (float(v) for v in mk.get("search_mm", [0, 0]))
    # the fit window: the design-size ink, the search range and the distance clamp around the anchor
    ink0, _ = _text(font, mk, size)
    e0 = np.vstack(_all_polys(ink0))
    reach = np.abs(e0).max(0) + np.array([su, sv]) + clamp + 5.0
    polys = [q for q in _face_polys(mesh, cand, fr.uv)
             if (q[:, 0].max() >= -reach[0]) and (q[:, 0].min() <= reach[0]) and (q[:, 1].max() >= -reach[1])
             and (q[:, 1].min() <= reach[1])]
    if not polys:
        return None, {"status": "skipped", "why": "no candidate faces near the anchor"}
    grid = Grid(-reach, reach)
    avail = grid.fill(polys)
    if mk.get("keep_above") == "spine":  # the fin: the part under the engine cover is not visible
        sp = ctx.spec.d["engine_cover"]["spine"]
        spine = Pchip(sp["X"], sp["Z"])
        xs, ys = grid.centres()
        X = anchor[0] + xs[None, :] * fr.u[0] + ys[:, None] * fr.v[0]
        Z = anchor[2] + xs[None, :] * fr.u[2] + ys[:, None] * fr.v[2]
        avail &= Z >= spine(X.ravel()).reshape(X.shape)
    din = np.minimum(MA.edt(~avail, clamp * grid.k + 2.0) / grid.k, clamp)
    mirror = sides == "both"
    best = None
    while True:
        ink, met = _text(font, mk, size)
        ys_, xs_ = _edge_px(grid.fill(_all_polys(ink)))  # ink centred at the anchor (frame origin)
        if mirror:
            ym, xm = _edge_px(grid.fill([p * np.array([-1.0, 1.0]) for p in _all_polys(ink)]))
        pix = [(ys_, xs_)] + ([(ym, xm)] if mirror else [])

        def score(du, dv, pix=pix, din=din):
            # whole-pixel shift of the text (1 / FIT_PX_PER_MM mm); the right side's text in the canonical frame is
            # the left text reflected about ITS centre, so it moves the same way
            ix, iy = int(round(du * grid.k)), int(round(-dv * grid.k))
            worst = math.inf
            for yy, xx in pix:
                x2, y2 = xx + ix, yy + iy
                if (x2.min() < 0) or (x2.max() >= grid.w) or (y2.min() < 0) or (y2.max() >= grid.h):
                    return -math.inf
                if not avail[y2, x2].all():
                    return -1.0
                worst = min(worst, float(din[y2, x2].min()))
            return worst

        def lattice(c, r, step):
            return np.unique(np.concatenate([[c], np.arange(c - r, c + r + 1e-6, step)]))

        best = None
        for step, cu, cv, ru, rv in ((4.0, 0.0, 0.0, su, sv), (1.0, None, None, 3.0, 3.0)):
            if cu is None:
                cu, cv = best[1], best[2]
                ru, rv = min(ru, su), min(rv, sv)
            for du in lattice(cu, ru, step):
                for dv in lattice(cv, rv, step):
                    if abs(du) > su + 1e-6 or abs(dv) > sv + 1e-6:
                        continue
                    key = (score(du, dv), -(abs(du) + abs(dv)), -abs(du))
                    if best is None or key > best[3]:
                        best = (key[0], float(du), float(dv), key)
        best = best[:3]
        if best[0] >= margin or size <= size_min + 1e-9:
            break
        size = max(size_min, round(size * 0.98, 2))
    worst, du, dv = best
    centre = anchor + du * fr.u + dv * fr.v
    fr = Planar(centre, mk["normal"], mk["up"])
    fit = {"status": "ok" if worst >= margin else "margin_short", "size_mm": size, "size_design_mm": float(mk["size_mm"]),
           "margin_mm": round(worst, 2), "margin_rule_mm": margin, "shift_mm": [du, dv],
           "centre_fia": [round(float(v), 2) for v in centre], **{k: v for k, v in met.items() if k != "glyph_boxes"}}
    fit["glyph_boxes"] = met["glyph_boxes"]
    if mk.get("stroke_min_mm"):
        fit["stroke"] = MA.stroke_metrics_mm(_all_polys(ink), float(mk["stroke_min_mm"]))
    if exclude:
        fit["excluded_faces"] = len(exclude)
    return {"kind": "planar", "mk": mk, "frame": fr, "ink": ink, "sides": sides, "fit": fit,
            "exclude": set(exclude or ())}, fit


def _assign_planar(lay, mesh, nrm, cen, dens):
    """Faces under a planar mark's ink on one LOD mesh + their island-local coordinates (mm, u right / v up)."""
    mk, fr = lay["mk"], lay["frame"]
    spread_mm = MA.SPREAD_PX / dens + 1.0
    allp = np.vstack(_all_polys(lay["ink"]))
    ilo, ihi = allp.min(0) - spread_mm, allp.max(0) + spread_mm
    out = []
    sides = ("left", "right") if lay["sides"] == "both" else (("left",) if lay["sides"] == "left" else ("all",))
    for side in sides:
        cand = _candidates(mesh, nrm, cen, mk, side, lay.get("exclude") if mesh.n_faces == lay.get("n_faces0") else None)
        for f in cand:
            P = mesh.v[list(mesh.faces[f])]
            if side == "right":
                P = P * np.array([1.0, -1.0, 1.0])
            q = fr.uv(P)
            if side == "right":
                q[:, 0] = -q[:, 0]
            if (q[:, 0].max() < ilo[0]) or (q[:, 0].min() > ihi[0]) or (q[:, 1].max() < ilo[1]) or (q[:, 1].min() > ihi[1]):
                continue
            out.append((int(f), q))
    return out


def _planar_island(lay, mesh_ctx, dens):
    """A planar mark's island on one LOD mesh at `dens` px per mm: its faces under the ink (_assign_planar) with
    their island-local px, the island size and the ink in island px; a both-sides island is symmetric about the text
    centre. None when no face lies under the ink."""
    mesh = mesh_ctx[0]
    faces_q = _assign_planar(lay, *mesh_ctx, dens)
    if not faces_q:
        return None
    allq = np.vstack([q for _, q in faces_q])
    pad = ISLAND_PAD_PX
    if lay["sides"] == "both":
        hu = float(np.abs(allq[:, 0]).max())
        ulo, uhi = -hu, hu
    else:
        ulo, uhi = float(allq[:, 0].min()), float(allq[:, 0].max())
    vlo, vhi = float(allq[:, 1].min()), float(allq[:, 1].max())
    wpx = int(math.ceil((uhi - ulo) * dens)) + 2 * pad
    hpx = int(math.ceil((vhi - vlo) * dens)) + 2 * pad

    def to_px(q):
        return np.column_stack([(q[:, 0] - ulo) * dens + pad, (vhi - q[:, 1]) * dens + pad])

    out = {"w": wpx, "h": hpx, "ink": {ch: [to_px(p) for p in ps] for ch, ps in lay["ink"].items()},
           "faces": [(f, to_px(q)) for f, q in faces_q]}
    if lay["sides"] == "both":
        ys = np.array([mesh.v[list(mesh.faces[f])][:, 1].mean() for f, _q in faces_q])
        out["faces_left_right"] = [int((ys < 0).sum()), int((ys > 0).sum())]
    return out


# ============================================================================== the flank: crease frame
def crease_polyline(mesh, nrm, cen, parts):
    """The sidepod shoulder crease on the RIGHT side (FIA mm, front -> rear): the red | navy boundary edges of
    `parts` that run along X (|dx| >= 0.3 x length, side-view slope <= 45 deg), joined into chains (shared vertices,
    and vertex gaps < 5 mm between parts); the chain with the largest X extent. Where two parts overlap (the inlet cowl
    runs into the rear body) the later part in `parts` wins."""
    src = np.asarray(mesh.src).astype(str)
    right = cen[:, 1] > 0
    red = np.isin(mesh.region, RED)
    navy = np.isin(mesh.region, NAVY)
    key_owner = {}
    pts = {}
    edges = []
    for pi, part in enumerate(parts):
        sel = np.nonzero((src == part) & right & (red | navy))[0]
        uses = {}
        for f in sel:
            fv = mesh.faces[f]
            for a, b in zip(fv, fv[1:] + fv[:1]):
                ka = tuple(np.round(mesh.v[a] * 100).astype(np.int64))
                kb = tuple(np.round(mesh.v[b] * 100).astype(np.int64))
                e = (ka, kb) if ka <= kb else (kb, ka)
                uses.setdefault(e, set()).add("r" if red[f] else "n")
                pts[ka], pts[kb] = mesh.v[a], mesh.v[b]
        for e, u in uses.items():
            if u == {"r", "n"}:
                A, B = pts[e[0]], pts[e[1]]
                d = B - A
                ln = float(np.linalg.norm(d))
                if ln > 0 and abs(d[0]) >= 0.3 * ln and abs(d[2]) <= abs(d[0]):
                    edges.append((e[0], e[1], pi))
                    key_owner.setdefault(e[0], set()).add(pi)
                    key_owner.setdefault(e[1], set()).add(pi)
    if not edges:
        raise MarksError("no shoulder-crease edges (red | navy boundary) on the rear body / inlet cowl")
    keys = sorted(key_owner)
    idx = {k: i for i, k in enumerate(keys)}
    par = list(range(len(keys)))

    def find(i):
        while par[i] != i:
            par[i] = par[par[i]]
            i = par[i]
        return i

    for a, b, _ in edges:
        par[find(idx[a])] = find(idx[b])
    P = np.array([pts[k] for k in keys])
    for i in range(len(keys)):  # gaps between parts
        d = np.linalg.norm(P - P[i], axis=1)
        for j in np.nonzero((d < 5.0) & (d > 0))[0]:
            par[find(i)] = find(int(j))
    comp = {}
    for i in range(len(keys)):
        comp.setdefault(find(i), []).append(i)
    best = max(comp.values(), key=lambda c: (float(P[c, 0].max() - P[c, 0].min()), len(c)))
    owner = np.array([max(key_owner[keys[i]]) for i in best])
    Q = P[best]
    # priority: the last part owns X >= its first vertex
    keep = np.ones(len(best), dtype=bool)
    for pi in range(len(parts) - 1, 0, -1):
        mine = owner == pi
        if mine.any():
            x0 = Q[mine, 0].min()
            keep &= ~((owner < pi) & (Q[:, 0] >= x0))
    Q = Q[keep]
    Q = Q[np.lexsort((Q[:, 2], Q[:, 1], Q[:, 0]))]
    out = [Q[0]]
    for q in Q[1:]:
        if np.linalg.norm(q - out[-1]) > 1.0:
            out.append(q)
    return np.array(out)


def nearest_on_polyline(C, P, with_point=False):
    """(s, dist) of points P on polyline C: arc length at the nearest point and the distance to it (and the nearest
    points themselves with with_point)."""
    A, B = C[:-1], C[1:]
    AB = B - A
    L = np.linalg.norm(AB, axis=1)
    s0 = np.concatenate([[0.0], np.cumsum(L)])
    best_d = np.full(len(P), np.inf)
    best_s = np.zeros(len(P))
    best_q = np.zeros((len(P), 3))
    for i in range(len(A)):
        t = np.clip(((P - A[i]) @ AB[i]) / max(L[i] ** 2, 1e-12), 0.0, 1.0)
        Q = A[i] + t[:, None] * AB[i]
        d = np.linalg.norm(P - Q, axis=1)
        m = d < best_d
        best_d[m] = d[m]
        best_s[m] = s0[i] + t[m] * L[i]
        best_q[m] = Q[m]
    return (best_s, best_d, best_q) if with_point else (best_s, best_d)


def _s_at_x(C, x):
    L = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))])
    return float(np.interp(x, C[:, 0], L))


def _crease_corners(mesh, faces, C):
    """Per face: (s, d) of its corners in the crease frame (the right side's crease; the left side is its mirror). d is
    + above the crease (the red canvas side) and - below it (the navy band): the sign of the corner's height over its
    nearest crease point, and the face's region where that height is under 0.5 mm (corners on the crease). LOD0's
    region boundary IS the crease; a coarser LOD's boundary sits a few mm off it, so its sign comes from the height."""
    if len(faces) == 0:
        return []
    lens = [len(mesh.faces[f]) for f in faces]
    idx = np.array([v for f in faces for v in mesh.faces[f]], dtype=np.int64)
    P = mesh.v[idx].copy()
    P[:, 1] = np.abs(P[:, 1])
    s, d, Q = nearest_on_polyline(C, P, with_point=True)
    dz = P[:, 2] - Q[:, 2]
    reg_sign = np.repeat(np.where(np.isin(mesh.region[np.asarray(faces)], RED), 1.0, -1.0), lens)
    sign = np.where(np.abs(dz) >= 0.5, np.sign(dz), reg_sign)
    q = np.column_stack([s, sign * d])
    out, k = [], 0
    for n in lens:
        out.append(q[k:k + n])
        k += n
    return out


def _edge_px(mask):
    """Row / column indices of the mask's boundary pixels (a 4-neighbour touches the outside): the minimum of a
    distance-to-outside field over a region is reached on its boundary."""
    pad = np.pad(mask, 1)
    inner = pad[1:-1, 1:-1] & pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:]
    return np.nonzero(mask & ~inner)


def _stripe_faces(mesh, nrm, cen, C, parts, s0, s1, w2):
    """{face: (k, 2) corner (s, d)} of the outer-skin faces the pinstripe band |d| <= w2 crosses between s0 and s1: the
    faces facing sideways out of the car or up (the canvas side of the crease) - never the inlet duct's walls or the
    rear face of the cowl, which face in / along X."""
    src_ok = _src_mask(mesh, parts) & (mesh.flag == reg.FLAG["default"])
    outward = ((np.sign(cen[:, 1]) * nrm[:, 1]) > 0.2) | (nrm[:, 2] > 0.5)
    cand = np.nonzero(src_ok & outward & np.isin(mesh.region, RED + NAVY))[0]
    out = {}
    for f, q in zip(cand, _crease_corners(mesh, cand, C)):
        ad = np.abs(q[:, 1])
        if ad.min() <= w2 + 0.5 and ad.max() > 0.01 and q[:, 0].max() >= s0 - 1.0 and q[:, 0].min() <= s1 + 1.0:
            out[int(f)] = q
    return out


def _text_candidates(mesh, nrm, cen, C, parts, exclude=(), right_only=False, min_side=0.5, regions=NAVY):
    """{face: corner (s, d)} of the flank faces the letters may use (outer skin facing sideways: the side component
    of the normal > min_side; navy by default), minus `exclude` (the stripe's faces: a face carries one mark). The
    LOD0 fit uses the navy flank proper (0.5); flagging uses 0.2, and at LOD1 also the red crease facet, whose coarse
    boundary can sit a few mm under LOD0's - every face under the ink is flagged, the fit is LOD0's."""
    src_ok = _src_mask(mesh, parts) & (mesh.flag == reg.FLAG["default"])
    m = src_ok & np.isin(mesh.region, regions) & ((np.sign(cen[:, 1]) * nrm[:, 1]) > min_side)
    if right_only:
        m &= cen[:, 1] > 0
    cand = [int(f) for f in np.nonzero(m)[0] if int(f) not in exclude]
    return dict(zip(cand, _crease_corners(mesh, cand, C)))


def _undercut_z(d):
    """Z(X) of the sidepod undercut crease (design sidepods.undercut: crease_Z, then its station tops)."""
    uc = d["sidepods"]["undercut"]
    xs = [float(x) for x in uc["stations"]["X"]]
    zs = [float(t[1]) for t in uc["stations"]["top"]]
    z0 = float(uc.get("crease_Z", zs[0]))
    return lambda x: np.interp(x, [xs[0] - 1000.0] + xs, [z0] + zs)


def _clip_z_above(P, z):
    """Sutherland-Hodgman: the part of polygon P (k, 3) with Z >= z."""
    out = []
    n = len(P)
    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        ia, ib = a[2] >= z, b[2] >= z
        if ia:
            out.append(a)
        if ia != ib:
            t = (z - a[2]) / (b[2] - a[2])
            out.append(a + t * (b - a))
    return np.array(out) if len(out) >= 3 else None


def _clipped_sd(mesh, faces, C, zfloor):
    """(s, d) polygons of faces clipped to Z >= zfloor(X of the face centroid) (right side; navy: d <= 0)."""
    out = []
    for f in faces:
        P = mesh.v[list(mesh.faces[f])].copy()
        P[:, 1] = np.abs(P[:, 1])
        Q = _clip_z_above(P, float(zfloor(P[:, 0].mean())))
        if Q is None:
            continue
        s_, d_ = nearest_on_polyline(C, Q)
        out.append(np.column_stack([s_, (1.0 if mesh.region[f] in RED else -1.0) * d_]))
    return out


def _plan_crease(ctx, font, mk, meshes):
    """The flank: the crease frame, the pinstripe's faces, and the wordmark placed in (s, d) on the navy faces the
    stripe does not use, centred in the feasible range between the stripe and the undercut crease (margins for the
    left text and its right-side mirror)."""
    mesh, nrm, cen = meshes[0]
    parts = mk["parts"]
    C = crease_polyline(mesh, nrm, cen, mk.get("crease_parts", parts))
    st = next((m for m in ctx.spec.d["livery"]["padok_marks"] if m.get("id") == mk["stripe"]), None)
    if st is None:
        raise MarksError(f"{mk['id']}: stripe row {mk['stripe']!r} missing from livery.padok_marks")
    w2 = 0.5 * float(st["width_mm"])
    s0, s1 = _s_at_x(C, st["from_X"]), _s_at_x(C, st["to_X"])
    if s1 - s0 < 100.0:
        raise MarksError(f"pinstripe from_X / to_X {st['from_X']} / {st['to_X']} leave no stripe on the crease")
    sf = _stripe_faces(mesh, nrm, cen, C, st.get("parts", parts), s0, s1, w2)
    margin = float(mk.get("margin_mm", 10.0))
    # two masks in (s, d), right side (the left is its mirror):
    # - band: every navy flank face above the undercut crease (sidepods.undercut, the fold where the flank turns under;
    #   the navy region runs on round it) and below the stripe's lower edge - the letters keep margin_mm inside it;
    # - free: the navy faces the stripe does not use - the letters must lie on them (a face carries one mark)
    allnavy = _text_candidates(mesh, nrm, cen, C, parts, right_only=True)
    if not allnavy:
        raise MarksError("no navy flank faces for the wordmark")
    zu = _undercut_z(ctx.spec.d)
    band_polys = _clipped_sd(mesh, list(allnavy), C, zu)
    free_polys = [q for f, q in allnavy.items() if f not in sf]
    allp = np.vstack(list(allnavy.values()))
    grid = Grid([allp[:, 0].min() - 5, allp[:, 1].min() - 5], [allp[:, 0].max() + 5, w2 + 5])
    xs, ys = grid.centres()
    band = grid.fill(band_polys) & (ys <= -w2)[:, None]
    free = grid.fill(free_polys)
    avail = band & free
    clamp = max(60.0, 3.0 * margin)
    din = np.minimum(MA.edt(~band, clamp * grid.k + 2.0) / grid.k, clamp)  # exact up to the clamp
    g_s0 = _s_at_x(C, mk["start_X"])
    size = float(mk["size_mm"])
    size_min = float(mk.get("size_min_mm", size))
    while True:
        ink, met = _text(font, mk, size)
        # text coordinates are centred on the ink box: its left edge goes to g_s0; d is searched downward from the
        # stripe in whole grid pixels, the right side's mirror image checked with it
        half_w = 0.5 * met["ink_w_mm"]
        sc = g_s0 + half_w
        dv0 = -w2 - 0.5 * met["ink_h_mm"]
        pp = [p + np.array([sc, dv0]) for p in _all_polys(ink)]
        mirror = [p * np.array([-1.0, 1.0]) + np.array([2 * sc, 0.0]) for p in pp]
        pix = [_edge_px(grid.fill(q)) for q in (pp, mirror)]
        scores = []
        for j in range(0, int(250 * grid.k)):
            worst = math.inf
            for yy, xx in pix:
                y2 = yy + j
                if len(yy) == 0 or y2.max() >= grid.h or not avail[y2, xx].all():
                    worst = -1.0
                    break
                worst = min(worst, float(din[y2, xx].min()))
            scores.append(worst)
            if worst < 0 < max(scores):
                break
        scores = np.array(scores)
        ok = scores >= margin
        if ok.any():
            # the middle of the longest feasible run: the letters centred between the stripe's faces and the undercut
            runs, j0 = [], None
            for j, v in enumerate(ok.tolist() + [False]):
                if v and j0 is None:
                    j0 = j
                elif not v and j0 is not None:
                    runs.append((j - j0, -j0, j0, j - 1))
                    j0 = None
            _, _, a0, a1 = max(runs)
            jb = (a0 + a1) // 2
        else:
            jb = int(np.argmax(scores))
        best = (float(scores[jb]), dv0 - jb / grid.k)
        if best[0] >= margin or size <= size_min + 1e-9:
            break
        size = max(size_min, round(size * 0.98, 2))
    worst, dv = best
    fit = {"status": "ok" if worst >= margin else "margin_short", "size_mm": size, "size_design_mm": float(mk["size_mm"]),
           "margin_mm": round(worst, 2), "margin_rule_mm": margin,
           "margin_note": "from the pinstripe's lower edge, the undercut crease (sidepods.undercut) and the band's "
                          "ends, for the left text and its right-side mirror; the letters also stay off the stripe's "
                          "faces",
           "text_s_mm": [round(sc - half_w, 1), round(sc + half_w, 1)],
           "baseline_d_mm": round(dv - met["baseline_below_centre_mm"], 1),
           "crease_points": len(C), "crease_X": [round(float(C[0, 0]), 1), round(float(C[-1, 0]), 1)],
           "stripe_s_mm": [round(s0, 1), round(s1, 1)], "stripe_faces_lod0": len(sf),
           **{k: v for k, v in met.items() if k != "glyph_boxes"}, "glyph_boxes": met["glyph_boxes"]}
    Ls = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))])
    for key, sv in (("ink_start", sc - half_w), ("ink_end", sc + half_w)):
        i = int(np.clip(np.searchsorted(Ls, sv), 1, len(C) - 1))
        t = (sv - Ls[i - 1]) / max(Ls[i] - Ls[i - 1], 1e-9)
        q = C[i - 1] + t * (C[i] - C[i - 1])
        fit[f"{key}_crease_XZ"] = [round(float(q[0]), 1), round(float(q[2]), 1)]
    fit["baseline_Z_at_ink_start"] = round(fit["ink_start_crease_XZ"][1] + fit["baseline_d_mm"], 1)
    fit["baseline_Z_at_ink_end"] = round(fit["ink_end_crease_XZ"][1] + fit["baseline_d_mm"], 1)
    text_ink = {ch: [q + np.array([sc, dv]) for q in ps] for ch, ps in ink.items()}
    lay = {"kind": "crease", "mk": mk, "st": st, "C": C, "ink_sd": text_ink, "text_c": sc, "s0": s0, "s1": s1,
           "w2": w2, "stripe_faces": sf, "fit": fit}
    return lay, fit


def _text_island(lay, mesh, nrm, cen, dens, exclude, regions=NAVY):
    """The letters' faces on one LOD and the island-local px of their corners: u = s - text centre on the left, its
    reflection on the right (the right side reads rear -> front), v = d; the island is symmetric about its centre."""
    mk, C = lay["mk"], lay["C"]
    spread_mm = MA.SPREAD_PX / dens + 1.0
    allp = np.vstack(_all_polys(lay["ink_sd"]))
    lo, hi = allp.min(0) - spread_mm, allp.max(0) + spread_mm
    tc = _text_candidates(mesh, nrm, cen, C, mk["parts"], exclude=exclude, min_side=0.2, regions=regions)
    tf = {f: q for f, q in tc.items() if q[:, 0].max() >= lo[0] and q[:, 0].min() <= hi[0] and q[:, 1].max() >= lo[1]
          and q[:, 1].min() <= hi[1]}
    if not tf:
        return None
    g_c = lay["text_c"]
    Q = np.vstack(list(tf.values()))
    H = max(g_c - Q[:, 0].min(), Q[:, 0].max() - g_c)
    d_top, d_bot = float(Q[:, 1].max()), float(Q[:, 1].min())
    pad = ISLAND_PAD_PX

    def to_px(q, side):
        u = (q[:, 0] - g_c) if side == "left" else (g_c - q[:, 0])
        return np.column_stack([(u + H) * dens + pad, (d_top - q[:, 1]) * dens + pad])

    faces = [(f, to_px(q, "left" if mesh.v[mesh.faces[f][0]][1] < 0 else "right")) for f, q in tf.items()]
    ink = {ch: [to_px(p, "left") for p in ps] for ch, ps in lay["ink_sd"].items()}
    w = int(math.ceil(2 * H * dens)) + 2 * pad
    h = int(math.ceil((d_top - d_bot) * dens)) + 2 * pad
    return {"w": w, "h": h, "ink": ink, "faces": faces, "d_range_mm": [round(d_bot, 1), round(d_top, 1)],
            "s_range_mm": [round(g_c - H, 1), round(g_c + H, 1)]}


def _stripe_island(lay, mesh, dens, gap_px=32):
    """The pinstripe's island: per-side piecewise-linear s -> x maps with TRUE scale at both ends (square ends) and one
    compressed run between them (uniform along s, so any scale draws it right). Zone A holds the left side's front end
    and the right side's rear end, zone B the other two: the right side's map is the reflection of the left's."""
    k = dens
    s0, s1, w2 = lay["s0"], lay["s1"], lay["w2"]
    sf = lay["stripe_faces"]

    def ext(s_end):
        near = [q for q in sf.values() if q[:, 0].min() <= s_end <= q[:, 0].max()]
        if not near:
            return 0.0, 0.0
        Q = np.vstack(near)
        return max(0.0, s_end - Q[:, 0].min()), max(0.0, Q[:, 0].max() - s_end)

    a_b, a_a = ext(s0)
    b_b, b_a = ext(s1)
    if s0 + a_a >= s1 - b_b:
        raise MarksError("pinstripe too short: its two end faces overlap")
    pad = ISLAND_PAD_PX
    e_in = max(a_a, b_b)
    xA = pad + max(a_b, b_a) * k
    xB = xA + 2 * e_in * k + gap_px
    left = ([s0 - a_b, s0, s0 + a_a, s1 - b_b, s1, s1 + b_a],
            [xA - a_b * k, xA, xA + a_a * k, xB - b_b * k, xB, xB + b_a * k])
    right = ([s0 - a_b, s0, s0 + a_a, s1 - b_b, s1, s1 + b_a],
             [xB + a_b * k, xB, xB - a_a * k, xA + b_b * k, xA, xA - b_a * k])
    Q = np.vstack(list(sf.values()))
    d_top, d_bot = float(Q[:, 1].max()), float(Q[:, 1].min())
    w = int(math.ceil(xB + max(b_a, a_b) * k)) + pad
    h = int(math.ceil((d_top - d_bot) * k)) + 2 * pad

    def to_px(q, side):
        ss, xx = left if side == "left" else right
        return np.column_stack([np.interp(q[:, 0], ss, xx), (d_top - q[:, 1]) * k + pad])

    faces = [(f, to_px(q, "left" if mesh.v[mesh.faces[f][0]][1] < 0 else "right")) for f, q in sf.items()]
    yA, yB = (d_top - w2) * k + pad, (d_top + w2) * k + pad
    ink = {lay["st"].get("channel", "R"): [np.array([[xA, yB], [xB, yB], [xB, yA], [xA, yA]])]}
    return {"w": w, "h": h, "ink": ink, "faces": faces, "d_range_mm": [round(d_bot, 1), round(d_top, 1)],
            "end_faces_mm": [round(v, 1) for v in (a_b, a_a, b_b, b_a)]}


# ============================================================================== plan
def _mesh_ctx(mesh):
    nrm, cen, _ = mesh.unit_normals()
    return mesh, nrm, cen


def build_plan(ctx):
    d = ctx.spec.d
    marks = d["livery"]["padok_marks"]
    atlas_d = d["livery"]["marks_atlas"]
    W, H = atlas_d["size"]
    font_path = Path(getattr(ctx.args, "font", None) or FONT_DEFAULT)
    font = MA.Font(font_path)
    body0 = ctx.nodes.get(0, {}).get("body")
    body1 = ctx.nodes.get(1, {}).get("body__lod1")
    m0 = _mesh_ctx(body0) if body0 is not None and body0.n_faces else None
    m1 = _mesh_ctx(body1) if body1 is not None and body1.n_faces else None
    game_mm = float(d["scale"]["game_scale"]) / 1000.0  # game metres per real mm
    fits, layouts = {}, {}
    claimed = {}  # mark id -> LOD0 faces it uses (for later rows' exclude_marks)
    for mk in marks:
        if mk.get("kind") not in ("crease", "planar"):  # 'stripe' rows are drawn by their crease mark
            continue
        if m0 is None:
            fits[mk["id"]] = {"status": "skipped", "why": "no LOD0 body"}
            continue
        try:
            if mk["kind"] == "crease":
                lay, fit = _plan_crease(ctx, font, mk, [m0])
                claimed[mk["stripe"]] = set(lay["stripe_faces"])
            else:
                ex = set()
                for other in mk.get("exclude_marks", []):
                    ex |= claimed.get(other, set())
                lay, fit = _plan_planar(ctx, font, mk, [m0], exclude=ex)
                if lay is not None:
                    lay["n_faces0"] = m0[0].n_faces
        except MarksError as exc:
            lay, fit = None, {"status": "skipped", "why": str(exc)}
        fits[mk["id"]] = fit
        if lay is not None:
            layouts[mk["id"]] = lay
    # ---------------------------------------------------------------- faces + island-local coordinates per LOD
    islands = {}  # name -> {"w", "h", "ink": {ch: polys px}, "faces": {lod: [(face, (k, 2) px)]}, "flag", "lod"}
    for mid, lay in layouts.items():
        mk = lay["mk"]
        dens = float(mk["density_px_per_mm"])
        flag = FLAGS[mk["flag"]]
        if lay["kind"] == "crease":
            sf = lay["stripe_faces"]
            isl = _text_island(lay, *m0, dens, exclude=sf)
            if isl is None:
                fits[mid].update({"status": "skipped", "why": "no faces under the letters"})
                continue
            islands[mid] = {"w": isl["w"], "h": isl["h"], "ink": isl["ink"], "faces": {0: isl["faces"]}, "flag": flag,
                            "lod": 0, "dens": dens, "mark": mid}
            fits[mid].update({"island_px": [isl["w"], isl["h"]], "text_faces": len(isl["faces"]),
                              "d_range_mm": isl["d_range_mm"], "s_range_mm": isl["s_range_mm"],
                              "density_px_per_mm": dens, "density_px_per_m_game": round(dens / game_mm)})
            st = lay["st"]
            ds = float(st.get("density_px_per_mm", dens))
            si = _stripe_island(lay, m0[0], ds)
            islands[st["id"]] = {"w": si["w"], "h": si["h"], "ink": si["ink"], "faces": {0: si["faces"]},
                                 "flag": FLAGS[st.get("flag", "marks")], "lod": 0, "dens": ds, "mark": st["id"]}
            fits[st["id"]] = {"status": "ok", "width_mm": float(st["width_mm"]), "s_mm": fits[mid]["stripe_s_mm"],
                              "X": [st["from_X"], st["to_X"]], "faces": len(si["faces"]), "island_px": [si["w"], si["h"]],
                              "d_range_mm": si["d_range_mm"], "end_faces_mm": si["end_faces_mm"],
                              "density_px_per_mm": ds, "density_px_per_m_game": round(ds / game_mm)}
            # LOD1: the letters only (no stripe: 11 mm is under a pixel wherever LOD1 is drawn), own island
            if m1 is not None and 1 in mk.get("lods", [0]):
                d1 = float(mk.get("lod1_density_px_per_mm", dens))
                i1 = _text_island(lay, *m1, d1, exclude={}, regions=RED + NAVY)
                if i1 is not None:
                    islands[mid + "_lod1"] = {"w": i1["w"], "h": i1["h"], "ink": i1["ink"], "faces": {1: i1["faces"]},
                                              "flag": flag, "lod": 1, "dens": d1, "mark": mid}
                    fits[mid]["lod1"] = {"island_px": [i1["w"], i1["h"]], "faces": len(i1["faces"]),
                                         "density_px_per_mm": d1, "density_px_per_m_game": round(d1 / game_mm)}
            continue
        # planar
        isl = _planar_island(lay, m0, dens)
        if isl is None:
            fits[mid]["status"] = "skipped"
            fits[mid]["why"] = "no faces under the ink"
            continue
        islands[mid] = {"w": isl["w"], "h": isl["h"], "ink": isl["ink"], "faces": {0: isl["faces"]}, "flag": flag,
                        "lod": 0, "dens": dens, "mark": mid}
        fits[mid].update({"island_px": [isl["w"], isl["h"]], "faces": len(isl["faces"]), "density_px_per_mm": dens,
                          "density_px_per_m_game": round(dens / game_mm)})
        if isl.get("faces_left_right"):
            fits[mid]["faces_left_right"] = isl["faces_left_right"]
        # LOD1 (step 7 W2.5, cars-02 / P4): the phone player car is LOD1 in chase, so a row that lists LOD 1 gets its
        # own low-density island on the LOD1 body (lod1_density_px_per_mm, the phone-safe density: the phone paint's
        # fixed-width SDF edge stays about a pixel soft at the sizes LOD1 is drawn at, design livery.marks_atlas
        # lod1_rule). Same ink, same placement (the LOD0 fit); LOD1's own faces under it, with lod1_normal_min_cos
        # for its coarser facets
        if m1 is not None and 1 in mk.get("lods", [0]):
            d1 = float(mk["lod1_density_px_per_mm"])
            mk1 = {**mk, "normal_min_cos": float(mk.get("lod1_normal_min_cos", mk["normal_min_cos"]))}
            i1 = _planar_island({**lay, "mk": mk1}, m1, d1)
            if i1 is None:
                fits[mid]["lod1"] = {"status": "skipped", "why": "no LOD1 faces under the ink"}
            else:
                islands[mid + "_lod1"] = {"w": i1["w"], "h": i1["h"], "ink": i1["ink"], "faces": {1: i1["faces"]},
                                          "flag": flag, "lod": 1, "dens": d1, "mark": mid}
                fits[mid]["lod1"] = {"island_px": [i1["w"], i1["h"]], "faces": len(i1["faces"]),
                                     "normal_min_cos": mk1["normal_min_cos"], "density_px_per_mm": d1,
                                     "density_px_per_m_game": round(d1 / game_mm)}
                if i1.get("faces_left_right"):
                    fits[mid]["lod1"]["faces_left_right"] = i1["faces_left_right"]
    # ---------------------------------------------------------------- pack: LOD0 islands first, LOD1 appended
    sizes = {n: (i["w"], i["h"]) for n, i in islands.items()}
    lod0 = sorted([n for n in islands if islands[n]["lod"] == 0], key=lambda n: (-sizes[n][1], -sizes[n][0], n))
    lod1 = sorted([n for n in islands if islands[n]["lod"] == 1], key=lambda n: (-sizes[n][1], -sizes[n][0], n))
    try:
        rects = MA.pack(sizes, order=lod0 + lod1, size=(W, H), gap=2 * int(atlas_d["island_padding_px"]),
                        margin=int(atlas_d["island_padding_px"]))
    except ValueError as exc:
        raise MarksError(f"{exc}; island sizes (px) {sizes}: lower a mark's density_px_per_mm") from exc
    # ---------------------------------------------------------------- UVs, atlas
    uv = {0: {}, 1: {}}
    for n, isl in islands.items():
        x0, y0, _, _ = rects[n]
        for lod, fl in isl["faces"].items():
            for f, q in fl:
                uv[lod][f] = (isl["flag"], np.column_stack([(x0 + q[:, 0]) / W, 1.0 - (y0 + q[:, 1]) / H]), n)
    spec = [{"name": n, "rect": rects[n], "ink": isl["ink"]} for n, isl in sorted(islands.items())]
    img, stats = MA.render_atlas(spec, (W, H), MA.SPREAD_PX, MA.SUPERSAMPLE)
    checks = _checks(islands, rects, img, (W, H))
    return {"font": font, "font_path": str(font_path), "img": img, "rects": rects, "islands": islands, "uv": uv,
            "fits": fits, "stats": stats, "checks": checks, "size": (W, H)}


def _checks(islands, rects, img, size):
    """Per island: every ink pixel (SDF > -0.5 px) lies on the island's face footprint (so no glyph is clipped by the
    panel edge), and no footprint leaves its island rectangle."""
    W, H = size
    out = {}
    thr = int(math.floor(255 * (0.5 - 0.5 / (2 * MA.SPREAD_PX))))
    for n, isl in islands.items():
        x0, y0, w, h = rects[n]
        polys = []
        outside = 0
        for fl in isl["faces"].values():
            for _f, q in fl:
                polys.append(_poly_ccw(q))
                outside += int(((q[:, 0] < -1e-6) | (q[:, 0] > w + 1e-6) | (q[:, 1] < -1e-6) | (q[:, 1] > h + 1e-6)).any())
        foot = MA.coverage(polys, w, h, 1)  # every polygon counter-clockwise: nonzero winding = their union
        sub = img[y0:y0 + h, x0:x0 + w].max(axis=2)
        ink = sub > thr
        off = ink & ~foot
        out[n] = {"ink_px": int(ink.sum()), "ink_px_off_panel": int(off.sum()), "faces_leaving_island": outside,
                  "footprint_px": int(foot.sum())}
        if off.any():
            ys, xs = np.nonzero(off)
            out[n]["off_panel_box_px"] = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]
    return out


# ============================================================================== apply
def apply(ctx, lod, mesh):
    """Flag the mark faces of one LOD's merged body and give them their atlas UVs. The first call (LOD0) builds the
    plan for every LOD, renders the atlas and writes marks_atlas.png / .json next to --out. Returns {panel: faces}
    plus, at LOD0, "_atlas": the atlas summary (font sha256, islands, fit report)."""
    if mesh is None or mesh.n_faces == 0:
        return {}
    plan = ctx.cache.get("marks_plan")
    if plan is None:
        plan = build_plan(ctx)
        ctx.cache["marks_plan"] = plan
        _write(ctx, plan)
    if mesh.uv is None:
        mesh.uv = np.zeros((mesh.n_corners(), 2))
    _cv, _cf, starts, lens = _corner_index(mesh)
    counts = {}
    for f, (flag, uvs, isl) in sorted(plan["uv"].get(lod, {}).items()):
        if f >= mesh.n_faces or len(uvs) != lens[f]:
            raise MarksError(f"marks plan does not match the LOD{lod} body (face {f})")
        mesh.flag[f] = flag
        mesh.uv[starts[f]:starts[f] + lens[f]] = uvs
        counts[isl] = counts.get(isl, 0) + 1
    if lod == 0:
        counts["_atlas"] = plan.get("summary", {})
    return counts


def _summary(plan):
    img = plan["img"]
    png = MA.png_bytes(img)
    font = plan["font"]
    return png, {
        "font": {"file": Path(plan["font_path"]).name, "sha256": font.sha256, "upem": font.upem,
                 "cap_height": font.cap_height, "x_height": font.x_height, "licence": "SIL OFL 1.1 (fonts/OFL.txt)"},
        "atlas": {"size": list(plan["size"]), "png_sha256": hashlib.sha256(png).hexdigest(), "bytes": len(png),
                  "encoding": f"byte = round(255 * clamp(0.5 + d / (2 * {MA.SPREAD_PX}), 0, 1)), d = signed distance in "
                              f"atlas px (+ inside the ink); edge at 127.5; linear data (NoColorSpace)",
                  "spread_px": MA.SPREAD_PX, "supersample": MA.SUPERSAMPLE,
                  "channels": {"R": "light ink", "G": "red ink", "B": "dark ink"}},
        "islands": {n: {"rect": plan["rects"][n], "flag": int(i["flag"]), "lod": i["lod"], "mark": i["mark"],
                        "density_px_per_mm": i["dens"]} for n, i in sorted(plan["islands"].items())},
        "inks_livery_C": {"R": reg.PALETTES["C"]["ink"], "G": reg.PALETTES["C"]["slots"]["crown"],
                          "B": reg.PALETTES["C"]["slots"]["tcam"]},
        "number_texture": {
            "rule": "finish flag 3 samples the car's number texture through the same UVs: Padok = this atlas; a rival "
                    "= a canvas of any size that draws its number / code into these normalised rectangles (u0, v0, "
                    "u1, v1; v from the top), same channel meaning (R light, G red, B dark ink)",
            "islands": {n: [round(r[0] / plan["size"][0], 6), round(r[1] / plan["size"][1], 6),
                            round((r[0] + r[2]) / plan["size"][0], 6), round((r[1] + r[3]) / plan["size"][1], 6)]
                        for n, r in sorted(plan["rects"].items()) if plan["islands"][n]["flag"] == N3}},
        "fits": plan["fits"], "raster": plan["stats"], "checks": plan["checks"]}


def _write(ctx, plan):
    png, summary = _summary(plan)
    plan["summary"] = summary
    out = getattr(ctx.args, "out", None)
    if not out:
        return
    base = Path(out).with_name("marks_atlas")
    base.parent.mkdir(parents=True, exist_ok=True)
    Path(str(base) + ".png").write_bytes(png)
    Path(str(base) + ".json").write_text(json.dumps(_jsonable(summary), indent=1, ensure_ascii=False), encoding="utf-8")
    summary["files"] = {"png": str(base) + ".png", "json": str(base) + ".json"}


def _jsonable(o):
    if isinstance(o, dict):
        return {str(k): _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, np.ndarray):
        return _jsonable(o.tolist())
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, float) and not math.isfinite(o):
        return None
    return o
