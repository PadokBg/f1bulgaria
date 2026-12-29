"""Crowned section chains (spec 1.2 "Crown: every big panel bulges 2-3 % of its span"): rounded_chain with
circular-arc faces instead of straight ones.

`crowned_chain` returns exactly the points and feature indices `section.rounded_chain` returns for the same
(points, radii, segs, edge_div) - same count, same order - so a crowned loft station matches a plain one point for
point. Each face between two corners is an arc through both corner points whose sagitta is crown[e] x the chord
(positive = bulging to the RIGHT of the travel direction, i.e. outward for a counter-clockwise section such as a
mirrored half-chain running bottom centre -> top centre). Every corner fillet is tangent to both neighbouring arcs, so
the section stays tangent-continuous and each fillet keeps its design radius: the fillet centre is the intersection of
the two faces' offset curves (a line's parallel, an arc's concentric circle). Radii that do not fit their faces are
shrunk exactly as rounded_chain shrinks them (98 % of each face shared by need); a crowned face whose tangent points
would cross falls back to straight (reported in the features under "crown_dropped").

`sym_last` bulges the LAST face of an open chain as a symmetric crest about Y = 0: its end point (on the centreline)
moves up by crown[-1] x twice the face's width, and the arc is horizontal there, so the mirrored section is smooth
across the centreline.
Pure numpy; deterministic.
"""
import math

import numpy as np

from .section import rounded_chain


def _unit(v):
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else v


class _Face:
    """A section face from a to b: a straight line (R None) or a circular arc (centre O, radius R) through both."""

    def __init__(self, a, b, sag=0.0, centre=None, radius=None):
        self.a, self.b = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
        self.O, self.R = None, None
        L = float(np.linalg.norm(self.b - self.a))
        if centre is not None:
            self.O, self.R = np.asarray(centre, dtype=np.float64), float(radius)
        elif abs(sag) > 1e-9 and L > 1e-9:
            d = (self.b - self.a) / L
            right = np.array([d[1], -d[0]])
            h = sag * L
            R = (0.25 * L * L + h * h) / (2.0 * abs(h))
            mid = 0.5 * (self.a + self.b)
            self.O = mid - right * math.copysign(R - abs(h), h)
            self.R = R

    @property
    def straight(self):
        return self.O is None

    def ang(self, p):
        return math.atan2(p[1] - self.O[1], p[0] - self.O[0])

    def sweep(self):
        """Signed angle from a to b along the minor arc."""
        a0, a1 = self.ang(self.a), self.ang(self.b)
        return (a1 - a0 + math.pi) % (2.0 * math.pi) - math.pi

    def param(self, p):
        """0 at a, 1 at b (projection for a line, angle for an arc)."""
        if self.straight:
            e = self.b - self.a
            return float(np.dot(np.asarray(p) - self.a, e) / max(np.dot(e, e), 1e-12))
        sw = self.sweep()
        da = (self.ang(p) - self.ang(self.a) + math.pi) % (2.0 * math.pi) - math.pi
        return da / sw if abs(sw) > 1e-12 else 0.0

    def point(self, t):
        if self.straight:
            return self.a + (self.b - self.a) * t
        a = self.ang(self.a) + self.sweep() * t
        return self.O + self.R * np.array([math.cos(a), math.sin(a)])

    def tangent_at(self, t):
        """Unit travel direction (a -> b) at parameter t."""
        if self.straight:
            return _unit(self.b - self.a)
        p = self.point(t) - self.O
        tn = np.array([-p[1], p[0]]) / self.R
        return tn if self.sweep() > 0 else -tn

    def foot(self, c):
        """Closest point of the face's supporting line / circle to c."""
        if self.straight:
            e = _unit(self.b - self.a)
            return self.a + e * float(np.dot(c - self.a, e))
        return self.O + _unit(c - self.O) * self.R

    def length(self):
        if self.straight:
            return float(np.linalg.norm(self.b - self.a))
        return abs(self.sweep()) * self.R

    def at_distance(self, s, from_end):
        """Point at arc length s from a (from_end False) or from b (True)."""
        L = max(self.length(), 1e-12)
        return self.point(1.0 - s / L if from_end else s / L)


def _offset_hits(fa, fb, side_a, side_b, r, guess):
    """Centre of a radius-r circle tangent to faces fa and fb, on the given sides (+1 = left of travel, -1 = right),
    nearest to `guess`."""
    def line(f, side):
        d = _unit(f.b - f.a)
        left = np.array([-d[1], d[0]])
        return f.a + left * (side * r), d

    def circle(f, side):
        d_left_is_centre = np.dot(f.O - 0.5 * (f.a + f.b), np.array([-(f.b - f.a)[1], (f.b - f.a)[0]])) > 0
        towards_centre = (side > 0) == d_left_is_centre
        return f.O, (f.R - r) if towards_centre else (f.R + r)

    cands = []
    if fa.straight and fb.straight:
        p1, d1 = line(fa, side_a)
        p2, d2 = line(fb, side_b)
        m = np.array([[d1[0], -d2[0]], [d1[1], -d2[1]]])
        if abs(np.linalg.det(m)) < 1e-12:
            return None
        t, _ = np.linalg.solve(m, p2 - p1)
        return p1 + d1 * t
    if fa.straight or fb.straight:
        fl, sl, fc, sc = (fa, side_a, fb, side_b) if fa.straight else (fb, side_b, fa, side_a)
        p, d = line(fl, sl)
        O, R = circle(fc, sc)
        if R <= 0:
            return None
        w = p - O
        bq = float(np.dot(w, d))
        cq = float(np.dot(w, w)) - R * R
        disc = bq * bq - cq
        if disc < 0:
            return None
        for t in (-bq - math.sqrt(disc), -bq + math.sqrt(disc)):
            cands.append(p + d * t)
    else:
        O1, R1 = circle(fa, side_a)
        O2, R2 = circle(fb, side_b)
        if R1 <= 0 or R2 <= 0:
            return None
        dvec = O2 - O1
        dd = float(np.linalg.norm(dvec))
        if dd < 1e-9 or dd > R1 + R2 or dd < abs(R1 - R2):
            return None
        a = (R1 * R1 - R2 * R2 + dd * dd) / (2 * dd)
        h = math.sqrt(max(R1 * R1 - a * a, 0.0))
        base = O1 + dvec * (a / dd)
        perp = np.array([-dvec[1], dvec[0]]) / dd
        cands = [base + perp * h, base - perp * h]
    if not cands:
        return None
    return min(cands, key=lambda q: float(np.linalg.norm(q - guess)))


def crowned_chain(points, radii, segs, edge_div=0, crown=None, sym_last=False, max_turn_share=None):
    """Open-chain rounded_chain with arc faces (see the module docstring). crown: per face (M - 1 values), sagitta /
    chord; None or all zero returns rounded_chain's result unchanged.

    max_turn_share: a crowned face turns its end tangents INTO the neighbouring corners by ~4 x crown (rad each end),
    which takes that much of the corner's turning away (a 12 deg crease between two 2.5 % faces keeps ~0.5 deg). With a
    share s, the two crowns meeting at a rounded corner are scaled down together until they take at most s x the
    corner's turning (its chord polygon's angle), so small-angle creases stay creases. Radius-0 / near-straight corners
    are exempt (a split point on one continuous arc turns only by the arc's own curvature)."""
    P = np.asarray(points, dtype=np.float64).copy()
    m = len(P)
    crown = [0.0] * (m - 1) if crown is None else [float(c) for c in crown]
    if max_turn_share is not None and any(abs(c) > 1e-9 for c in crown):
        scale = [1.0] * (m - 1)
        for i in range(1, m - 1):
            if float(radii[i]) <= 0.0 or int(segs[i]) == 0:
                continue
            d1, d2 = _unit(P[i] - P[i - 1]), _unit(P[i + 1] - P[i])
            turn = math.acos(float(np.clip(np.dot(d1, d2), -1.0, 1.0)))
            if turn < math.radians(5.0):
                continue
            used = 4.0 * (abs(crown[i - 1]) + abs(crown[i]))
            if used > max_turn_share * turn:
                f = max_turn_share * turn / used
                scale[i - 1] = min(scale[i - 1], f)
                scale[i] = min(scale[i], f)
        crown = [c * k for c, k in zip(crown, scale)]
    if not any(abs(c) > 1e-9 for c in crown):
        return rounded_chain(P, radii, segs, edge_div=edge_div)
    divs = edge_div if isinstance(edge_div, (list, tuple, np.ndarray)) else [edge_div] * m
    # the straight chain fixes the (shrunk) radii and the corner handling; crowned faces reuse them
    _, feats_plain = rounded_chain(P, radii, segs, edge_div=edge_div)
    eff_r = _effective_radii(P, radii, segs)
    r0 = {i: v[1] for i, v in eff_r.items() if v[0] == "arc"}
    dropped = []
    for _ in range(8 * m):
        faces = []
        for e in range(m - 1):
            a, b = P[e], P[e + 1]
            if sym_last and e == m - 2 and abs(crown[e]) > 1e-9:
                y2, z2 = a
                h = crown[e] * 2.0 * abs(y2)
                top = np.array([0.0, b[1] + h])
                dz = z2 - top[1]
                R = (y2 * y2 + dz * dz) / (2.0 * abs(dz)) if abs(dz) > 1e-9 else 1e9
                faces.append(_Face(a, top, centre=(0.0, top[1] - R), radius=R))
            else:
                faces.append(_Face(a, b, sag=crown[e]))
        arcs, bad, tight = _corner_arcs(P, faces, eff_r, segs)
        if not bad and not tight:
            break
        for e in bad:
            crown[e] = 0.0
            dropped.append(e)
        for i in tight:  # a fillet next to a crowned face overran a straight face's run: shrink it a little
            eff_r[i] = ("arc", eff_r[i][1] * 0.97)
    else:
        return rounded_chain(P, radii, segs, edge_div=edge_div)
    out, feats = [], {}
    out.append(P[0])
    feats[0] = (0, 0)
    prev_t = 0.0
    for i in range(1, m - 1):
        f = faces[i - 1]
        t_end = f.param(arcs[i][0])
        for k in range(1, int(divs[i - 1]) + 1):
            out.append(f.point(prev_t + (t_end - prev_t) * k / (int(divs[i - 1]) + 1)))
        feats[i] = (len(out), len(out) + len(arcs[i]) - 1)
        out.extend(arcs[i])
        prev_t = faces[i].param(arcs[i][-1])
    f = faces[m - 2]
    for k in range(1, int(divs[m - 2]) + 1):
        out.append(f.point(prev_t + (1.0 - prev_t) * k / (int(divs[m - 2]) + 1)))
    feats[m - 1] = (len(out), len(out))
    out.append(f.b.copy())
    res = np.array(out)
    if feats != feats_plain:
        raise RuntimeError("crowned_chain feature indices differ from rounded_chain")
    feats["crown_dropped"] = sorted(set(dropped))
    feats["radius_scaled"] = {i: round(eff_r[i][1] / r0[i], 4) for i in r0 if eff_r[i][1] < r0[i] - 1e-9}
    return res, feats


def _effective_radii(P, radii, segs):
    """Per interior corner: ('arc', r after rounded_chain's 98 % sharing) | ('fixed', s) | ('sharp', 0)."""
    m = len(P)
    want, out = {}, {}
    for i in range(1, m - 1):
        A, C, B = P[i - 1], P[i], P[i + 1]
        u1, u2 = _unit(A - C), _unit(B - C)
        ang = math.acos(float(np.clip(np.dot(u1, u2), -1.0, 1.0)))
        n, r = int(segs[i]), float(radii[i])
        la, lb = float(np.linalg.norm(A - C)), float(np.linalg.norm(B - C))
        if n == 0:
            out[i] = ("sharp", 0.0)
        elif ang > math.radians(175.0) or r <= 0.0:
            out[i] = ("fixed", min(max(r, 1.0), 0.25 * min(la, lb)))
        else:
            want[i] = (r, r / math.tan(ang / 2.0))
    scale = {i: 1.0 for i in want}
    for e in range(m - 1):
        a, b = e, e + 1
        L = float(np.linalg.norm(P[b] - P[a]))
        budget = 0.98 * L - sum(out[k][1] for k in (a, b) if k in out and out[k][0] == "fixed")
        need = sum(want[k][1] for k in (a, b) if k in want)
        if need > 1e-9 and need > budget:
            s = max(budget, 0.0) / need
            for k in (a, b):
                if k in want:
                    scale[k] = min(scale[k], s)
    for i, (r, _) in want.items():
        out[i] = ("arc", r * scale[i])
    return out


def _corner_arcs(P, faces, eff, segs):
    """Fillet points per corner on the crowned faces; returns (arcs, faces whose tangent points cross)."""
    m = len(P)
    arcs, tpar = {}, {}
    for i in range(1, m - 1):
        fa, fb = faces[i - 1], faces[i]
        kind, val = eff[i]
        n = int(segs[i])
        C = P[i]
        if kind == "sharp":
            arcs[i] = [C.copy()]
            tpar[i] = (1.0, 0.0)
            continue
        if kind == "fixed":
            T1, T2 = fa.at_distance(val, True), fb.at_distance(val, False)
            arcs[i] = [T1 + (T2 - T1) * (k / n) for k in range(n + 1)]
            tpar[i] = (fa.param(T1), fb.param(T2))
            continue
        r = val
        d1, d2 = fa.tangent_at(1.0), fb.tangent_at(0.0)
        turn = d1[0] * d2[1] - d1[1] * d2[0]
        side = 1 if turn > 0 else -1  # left turn: the fillet centre is on the left of both faces
        u1, u2 = -d1, d2
        half = 0.5 * math.acos(float(np.clip(np.dot(u1, u2), -1.0, 1.0)))
        guess = C + _unit(u1 + u2) * (r / max(math.sin(half), 1e-9))
        Cc = _offset_hits(fa, fb, side, side, r, guess)
        if Cc is None:
            return None, [e for e in (i - 1, i) if not faces[e].straight], []
        T1, T2 = fa.foot(Cc), fb.foot(Cc)
        a1 = math.atan2(T1[1] - Cc[1], T1[0] - Cc[0])
        a2 = math.atan2(T2[1] - Cc[1], T2[0] - Cc[0])
        da = (a2 - a1 + math.pi) % (2 * math.pi) - math.pi
        arcs[i] = [Cc + r * np.array([math.cos(a1 + da * k / n), math.sin(a1 + da * k / n)]) for k in range(n + 1)]
        arcs[i][0], arcs[i][-1] = T1, T2
        tpar[i] = (fa.param(T1), fb.param(T2))
    bad, tight = [], []
    for e in range(m - 1):
        t0 = tpar[e][1] if e >= 1 else 0.0
        t1 = tpar[e + 1][0] if e + 1 <= m - 2 else 1.0
        if not (-1e-6 <= t0 <= t1 + 1e-9 <= 1.0 + 1e-6):
            if not faces[e].straight:
                bad.append(e)
                continue
            # a straight face overrun by a fillet whose other face is crowned: shrink that fillet (the plain chain's
            # 98 % sharing guaranteed the straight case); with no arc corner at either end drop the neighbours' crowns
            arc_corners = [i for i in (e, e + 1) if 1 <= i <= m - 2 and eff[i][0] == "arc"]
            if arc_corners:
                tight.extend(arc_corners)
            else:
                bad.extend(k for k in (e - 1, e + 1) if 0 <= k < m - 1 and not faces[k].straight)
    return arcs, bad, sorted(set(tight))
