# SPDX-License-Identifier: GPL-3.0-or-later
"""Padok marks atlas: TrueType outlines -> nonzero-winding coverage on a supersampled grid -> exact Euclidean distance
transform (numpy, truncated at the SDF spread) -> signed distance field -> 2048 x 512 lossless linear RGB PNG.

Pure Python + numpy (no bpy, no fontTools / PIL / scipy), so Blender's bundled Python runs it inside the build and
the unit tests run it standalone. Everything is deterministic: the same font bytes and the same plan give the same
atlas bytes (zlib level 9, no PNG time / text chunks).

Font. A minimal TrueType reader for exactly what the marks need: head / maxp / hhea / hmtx / loca / glyf (simple and
composite glyphs) / cmap (formats 4 and 12) / OS/2 (cap and x height) and GPOS pair kerning (lookup type 2, formats 1
and 2, extension type 9) from every lookup of the 'kern' feature. Exo 2 Black is a static instance of a variable font
and keeps OVERLAPPING contours (e.g. 'П' is three contours), so the fill rule must be nonzero winding and the distance
field must come from the filled mask, never from the raw outline segments (an overlap edge is not a boundary).

Layout. Advance widths + GPOS kerning + tracking (em units); no shaping beyond that (the mark strings are plain
Cyrillic / Latin / digits). Text metrics are reported in mm for a requested cap height: the ink box of the real
outlines (not the font's advance box), which is what the panels fit against.

Distance field. Coverage is sampled at SS x SS points per atlas pixel (pixel-centre samples, nonzero winding). The
distance from every sample to the nearest sample of the other class is exact (1D row scans, then a column pass over
|dy| <= spread + 1 atlas px): exact wherever the true distance is inside the spread, clamped beyond it - the
encoding clamps there anyway. d = +(distance to outside) - 0.5 inside, -(distance to inside) + 0.5 outside (sample
units), averaged over the SS x SS block of each atlas pixel (= the value at the pixel centre for a locally linear
field) and divided by SS. Encoding per channel: byte = round(255 * clamp(0.5 + d / (2 * spread), 0, 1)), d in atlas
pixels, positive inside the ink; the glyph edge is 0.5 (127.5). Background (no island) is 0 = far outside.
"""
import hashlib
import math
import struct
import zlib

import numpy as np

ATLAS_SIZE = (2048, 512)
SPREAD_PX = 6
SUPERSAMPLE = 4
CHANNELS = ("R", "G", "B")


class FontError(ValueError):
    """The font lacks a table or a glyph the marks need."""


# ============================================================================== TrueType reader
class Font:
    """Glyph outlines, advances, kerning and vertical metrics of one TrueType (glyf) font file."""

    def __init__(self, path):
        with open(path, "rb") as fh:
            self.data = fh.read()
        self.path = str(path)
        self.sha256 = hashlib.sha256(self.data).hexdigest()
        d = self.data
        if d[:4] not in (b"\x00\x01\x00\x00", b"true"):
            raise FontError(f"{path}: not a TrueType (glyf) font (sfnt version {d[:4]!r})")
        n = struct.unpack_from(">H", d, 4)[0]
        self.tables = {}
        for i in range(n):
            tag, _cs, off, ln = struct.unpack_from(">4sIII", d, 12 + 16 * i)
            self.tables[tag.decode("latin-1")] = (off, ln)
        for t in ("head", "maxp", "hhea", "hmtx", "loca", "glyf", "cmap"):
            if t not in self.tables:
                raise FontError(f"{path}: table {t} missing")
        head = self.tables["head"][0]
        self.upem = struct.unpack_from(">H", d, head + 18)[0]
        self.loca_long = struct.unpack_from(">h", d, head + 50)[0] == 1
        self.num_glyphs = struct.unpack_from(">H", d, self.tables["maxp"][0] + 4)[0]
        self.num_hmetrics = struct.unpack_from(">H", d, self.tables["hhea"][0] + 34)[0]
        self.ascender, self.descender = struct.unpack_from(">hh", d, self.tables["hhea"][0] + 4)
        self.cap_height = self.x_height = None
        if "OS/2" in self.tables:
            os2 = self.tables["OS/2"][0]
            if struct.unpack_from(">H", d, os2)[0] >= 2:
                self.x_height, self.cap_height = struct.unpack_from(">hh", d, os2 + 86)
        self._cmap = self._read_cmap()
        self._kern_lookups = self._read_gpos_kern()
        self._glyph_cache = {}

    # ---------------------------------------------------------------- cmap
    def _read_cmap(self):
        d = self.data
        base = self.tables["cmap"][0]
        n = struct.unpack_from(">H", d, base + 2)[0]
        recs = [struct.unpack_from(">HHI", d, base + 4 + 8 * i) for i in range(n)]
        best = None
        for pref in ((3, 10, 12), (0, 4, 12), (3, 1, 4), (0, 3, 4)):
            for pid, eid, off in recs:
                if (pid, eid) == pref[:2] and struct.unpack_from(">H", d, base + off)[0] == pref[2]:
                    best = (pref[2], base + off)
                    break
            if best:
                break
        if best is None:
            raise FontError("no Unicode cmap subtable of format 4 or 12")
        fmt, o = best
        cmap = {}
        if fmt == 12:
            ngroups = struct.unpack_from(">I", d, o + 12)[0]
            for g in range(ngroups):
                start, end, gid = struct.unpack_from(">III", d, o + 16 + 12 * g)
                for c in range(start, end + 1):
                    cmap[c] = gid + (c - start)
        else:
            segx2 = struct.unpack_from(">H", d, o + 6)[0]
            seg = segx2 // 2
            ends = struct.unpack_from(f">{seg}H", d, o + 14)
            starts = struct.unpack_from(f">{seg}H", d, o + 16 + segx2)
            deltas = struct.unpack_from(f">{seg}h", d, o + 16 + 2 * segx2)
            ro_base = o + 16 + 3 * segx2
            ros = struct.unpack_from(f">{seg}H", d, ro_base)
            for i in range(seg):
                for c in range(starts[i], ends[i] + 1):
                    if c == 0xFFFF:
                        continue
                    if ros[i] == 0:
                        gid = (c + deltas[i]) & 0xFFFF
                    else:
                        addr = ro_base + 2 * i + ros[i] + 2 * (c - starts[i])
                        gid = struct.unpack_from(">H", d, addr)[0]
                        if gid:
                            gid = (gid + deltas[i]) & 0xFFFF
                    if gid:
                        cmap[c] = gid
        return cmap

    def glyph_id(self, ch):
        gid = self._cmap.get(ord(ch))
        if not gid:
            raise FontError(f"no glyph for {ch!r} (U+{ord(ch):04X}) in {self.path}")
        return gid

    # ---------------------------------------------------------------- metrics
    def advance(self, gid):
        base = self.tables["hmtx"][0]
        i = min(gid, self.num_hmetrics - 1)
        return struct.unpack_from(">H", self.data, base + 4 * i)[0]

    # ---------------------------------------------------------------- GPOS pair kerning
    def _coverage(self, off):
        d = self.data
        fmt = struct.unpack_from(">H", d, off)[0]
        cov = {}
        if fmt == 1:
            n = struct.unpack_from(">H", d, off + 2)[0]
            for i, g in enumerate(struct.unpack_from(f">{n}H", d, off + 4)):
                cov[g] = i
        elif fmt == 2:
            n = struct.unpack_from(">H", d, off + 2)[0]
            for r in range(n):
                s, e, idx = struct.unpack_from(">HHH", d, off + 4 + 6 * r)
                for g in range(s, e + 1):
                    cov[g] = idx + g - s
        else:
            raise FontError(f"coverage format {fmt}")
        return cov

    def _classdef(self, off):
        d = self.data
        fmt = struct.unpack_from(">H", d, off)[0]
        cls = {}
        if fmt == 1:
            start, n = struct.unpack_from(">HH", d, off + 2)
            for i, c in enumerate(struct.unpack_from(f">{n}H", d, off + 6)):
                cls[start + i] = c
        elif fmt == 2:
            n = struct.unpack_from(">H", d, off + 2)[0]
            for r in range(n):
                s, e, c = struct.unpack_from(">HHH", d, off + 4 + 6 * r)
                for g in range(s, e + 1):
                    cls[g] = c
        else:
            raise FontError(f"class definition format {fmt}")
        return cls

    @staticmethod
    def _vr_size(fmt):
        return 2 * bin(fmt & 0xFF).count("1")

    @staticmethod
    def _xadv_at(fmt):
        """Byte offset of XAdvance inside a value record of this format (None when absent)."""
        if not fmt & 0x0004:
            return None
        return 2 * bin(fmt & 0x0003).count("1")

    def _read_gpos_kern(self):
        """[[subtable, ...] per lookup] of the 'kern' feature's lookups (lookup-list order). A subtable is
        ('pair', coverage, {first: {second: xadv}}) or ('class', coverage, classdef1, classdef2, matrix)."""
        if "GPOS" not in self.tables:
            return []
        d = self.data
        g = self.tables["GPOS"][0]
        feat_off, look_off = struct.unpack_from(">HH", d, g + 6)
        fl = g + feat_off
        ll = g + look_off
        lookups = set()
        for i in range(struct.unpack_from(">H", d, fl)[0]):
            tag, off = struct.unpack_from(">4sH", d, fl + 2 + 6 * i)
            if tag == b"kern":
                fo = fl + off
                n = struct.unpack_from(">H", d, fo + 2)[0]
                lookups.update(struct.unpack_from(f">{n}H", d, fo + 4))
        out = []
        for li in sorted(lookups):
            lo = ll + struct.unpack_from(">H", d, ll + 2 + 2 * li)[0]
            ltype, _flag, nsub = struct.unpack_from(">HHH", d, lo)
            subs = []
            for si in range(nsub):
                so = lo + struct.unpack_from(">H", d, lo + 6 + 2 * si)[0]
                t = ltype
                if t == 9:  # extension
                    t = struct.unpack_from(">H", d, so + 2)[0]
                    so = so + struct.unpack_from(">I", d, so + 4)[0]
                if t != 2:
                    continue
                fmt, cov_off, vf1, vf2 = struct.unpack_from(">HHHH", d, so)
                cov = self._coverage(so + cov_off)
                s1, s2 = self._vr_size(vf1), self._vr_size(vf2)
                xa = self._xadv_at(vf1)
                if fmt == 1:
                    nsets = struct.unpack_from(">H", d, so + 8)[0]
                    set_offs = struct.unpack_from(f">{nsets}H", d, so + 10)
                    pairs = {}
                    inv = {i: gid for gid, i in cov.items()}
                    for i, po in enumerate(set_offs):
                        if i not in inv:
                            continue
                        ps = so + po
                        nrec = struct.unpack_from(">H", d, ps)[0]
                        rec = {}
                        for r in range(nrec):
                            ro = ps + 2 + r * (2 + s1 + s2)
                            second = struct.unpack_from(">H", d, ro)[0]
                            rec[second] = struct.unpack_from(">h", d, ro + 2 + xa)[0] if xa is not None else 0
                        pairs[inv[i]] = rec
                    subs.append(("pair", cov, pairs))
                elif fmt == 2:
                    cd1_off, cd2_off, n1, n2 = struct.unpack_from(">HHHH", d, so + 8)
                    cd1, cd2 = self._classdef(so + cd1_off), self._classdef(so + cd2_off)
                    mat = np.zeros((n1, n2), dtype=np.int64)
                    rs = s1 + s2
                    for c1 in range(n1):
                        for c2 in range(n2):
                            ro = so + 16 + (c1 * n2 + c2) * rs
                            mat[c1, c2] = struct.unpack_from(">h", d, ro + xa)[0] if xa is not None else 0
                    subs.append(("class", cov, cd1, cd2, mat))
            out.append(subs)
        return out

    def kern(self, g1, g2):
        """Sum of the XAdvance adjustments of every 'kern' lookup for the pair (font units). In each lookup the first
        subtable that applies wins (a format-1 subtable applies only when it lists the pair)."""
        total = 0
        for subs in self._kern_lookups:
            for st in subs:
                if g1 not in st[1]:
                    continue
                if st[0] == "pair":
                    rec = st[2].get(g1, {})
                    if g2 in rec:
                        total += int(rec[g2])
                        break
                    continue
                _, _cov, cd1, cd2, mat = st
                total += int(mat[cd1.get(g1, 0), cd2.get(g2, 0)])
                break
        return total

    # ---------------------------------------------------------------- glyf
    def _glyph_range(self, gid):
        d = self.data
        lo = self.tables["loca"][0]
        if self.loca_long:
            a, b = struct.unpack_from(">II", d, lo + 4 * gid)
        else:
            a, b = (2 * v for v in struct.unpack_from(">HH", d, lo + 2 * gid))
        return self.tables["glyf"][0] + a, b - a

    def contours(self, gid, depth=0):
        """[[(x, y, on_curve), ...], ...] in font units (composites resolved, their transforms applied)."""
        if gid in self._glyph_cache:
            return self._glyph_cache[gid]
        if depth > 8:
            raise FontError("composite glyph nesting too deep")
        d = self.data
        off, ln = self._glyph_range(gid)
        if ln == 0:
            self._glyph_cache[gid] = []
            return []
        nc = struct.unpack_from(">h", d, off)[0]
        p = off + 10
        out = []
        if nc >= 0:
            ends = struct.unpack_from(f">{nc}H", d, p)
            p += 2 * nc
            ilen = struct.unpack_from(">H", d, p)[0]
            p += 2 + ilen
            npts = ends[-1] + 1 if nc else 0
            flags = []
            while len(flags) < npts:
                f = d[p]
                p += 1
                flags.append(f)
                if f & 8:
                    r = d[p]
                    p += 1
                    flags.extend([f] * r)
            xs, ys = [], []
            for arr, short, same in ((xs, 2, 16), (ys, 4, 32)):
                v = 0
                for f in flags:
                    if f & short:
                        dv = d[p]
                        p += 1
                        v += dv if f & same else -dv
                    elif not f & same:
                        v += struct.unpack_from(">h", d, p)[0]
                        p += 2
                    arr.append(v)
            s = 0
            for e in ends:
                out.append([(float(xs[i]), float(ys[i]), bool(flags[i] & 1)) for i in range(s, e + 1)])
                s = e + 1
        else:
            more = True
            while more:
                flags, child = struct.unpack_from(">HH", d, p)
                p += 4
                if flags & 1:
                    a1, a2 = struct.unpack_from(">hh", d, p)
                    p += 4
                else:
                    a1, a2 = struct.unpack_from(">bb", d, p)
                    p += 2
                if not flags & 2:
                    raise FontError("composite glyph with point-matched components is not supported")
                m = (1.0, 0.0, 0.0, 1.0)
                if flags & 8:
                    sc = struct.unpack_from(">h", d, p)[0] / 16384.0
                    p += 2
                    m = (sc, 0.0, 0.0, sc)
                elif flags & 0x40:
                    sx, sy = (v / 16384.0 for v in struct.unpack_from(">hh", d, p))
                    p += 4
                    m = (sx, 0.0, 0.0, sy)
                elif flags & 0x80:
                    m = tuple(v / 16384.0 for v in struct.unpack_from(">hhhh", d, p))
                    p += 8
                for c in self.contours(child, depth + 1):
                    out.append([(m[0] * x + m[2] * y + a1, m[1] * x + m[3] * y + a2, on) for x, y, on in c])
                more = bool(flags & 0x20)
        self._glyph_cache[gid] = out
        return out


# ============================================================================== outlines and layout
def flatten_contour(contour, tol=0.25):
    """TrueType quadratic contour -> closed polyline (font units). Implied on-curve points between consecutive
    off-curve points; each quadratic segment gets ceil(sqrt(dev / tol)) chords, dev = |p0 - 2 p1 + p2| / 4 (its
    maximum distance from the chord), so the polyline stays within `tol` font units of the curve."""
    pts = [(x, y, on) for x, y, on in contour]
    n = len(pts)
    if n == 0:
        return np.zeros((0, 2))
    if not any(on for _, _, on in pts):  # all off-curve: start at the implied midpoint
        x0, y0, _ = pts[0]
        x1, y1, _ = pts[1 % n]
        pts = [((x0 + x1) / 2, (y0 + y1) / 2, True)] + pts[1:] + [pts[0]]
        n = len(pts)
    start = next(i for i, (_, _, on) in enumerate(pts) if on)
    seq = pts[start:] + pts[:start]
    out = [np.array(seq[0][:2])]
    cur = np.array(seq[0][:2])
    i = 1
    m = len(seq)
    while i <= m:
        x, y, on = seq[i % m]
        p = np.array([x, y])
        if on:
            out.append(p)
            cur = p
            i += 1
            continue
        nx, ny, non = seq[(i + 1) % m]
        q = np.array([nx, ny])
        end = q if non else (p + q) / 2.0
        dev = float(np.linalg.norm(cur - 2 * p + end)) / 4.0
        k = max(1, int(math.ceil(math.sqrt(dev / tol)))) if dev > 0 else 1
        t = np.arange(1, k + 1)[:, None] / k
        seg = (1 - t) ** 2 * cur + 2 * (1 - t) * t * p + t ** 2 * end
        out.extend(seg)
        cur = end
        i += 2 if non else 1
    P = np.array(out)
    if len(P) > 1 and np.allclose(P[0], P[-1]):
        P = P[:-1]
    return P


def layout(font, text, tracking_em=0.0):
    """[(gid, pen_x)] in font units plus the pen position after the last glyph (advances + kerning + tracking;
    tracking is added between glyphs, never after the last one)."""
    gids = [font.glyph_id(c) for c in text]
    pen = 0.0
    out = []
    for i, g in enumerate(gids):
        out.append((g, pen))
        pen += font.advance(g)
        if i + 1 < len(gids):
            pen += font.kern(g, gids[i + 1]) + tracking_em * font.upem
    return out, pen


def glyph_ink_height(font, ch):
    """Ink height of one glyph in font units (e.g. the flat-based '2' sets a number's digit height)."""
    pts = [p for c in font.contours(font.glyph_id(ch)) for p in c]
    ys = [p[1] for p in pts]
    return max(ys) - min(ys)


def text_outline(font, text, cap_mm, tracking_em=0.0, tol_mm=0.02):
    """`text` as closed polylines in mm, grouped per glyph: origin = pen start on the baseline, +x along the text,
    +y up, scaled so the font's cap height is `cap_mm`. Returns (glyphs, metrics); glyphs = [{"char", "polys",
    "box" (ink box x0, y0, x1, y1)}], metrics = the ink box of the whole text (real outlines, not the advance box), the
    advance length, x height, scale and tracking."""
    if not font.cap_height:
        raise FontError("OS/2 cap height missing")
    s = cap_mm / float(font.cap_height)
    tol = max(tol_mm / s, 0.05)
    lay, pen = layout(font, text, tracking_em)
    glyphs = []
    for (g, x0), ch in zip(lay, text):
        gp = []
        for c in font.contours(g):
            P = flatten_contour(c, tol)
            if len(P) >= 3:
                gp.append(np.column_stack([(P[:, 0] + x0) * s, P[:, 1] * s]))
        box = None
        if gp:
            allp = np.vstack(gp)
            box = [float(v) for v in (*allp.min(0), *allp.max(0))]
        glyphs.append({"char": ch, "polys": gp, "box": box, "pen_mm": x0 * s})
    boxes = np.array([g["box"] for g in glyphs if g["box"]]) if any(g["box"] for g in glyphs) else np.zeros((1, 4))
    ink = [float(boxes[:, 0].min()), float(boxes[:, 1].min()), float(boxes[:, 2].max()), float(boxes[:, 3].max())]
    return glyphs, {"text": text, "cap_mm": cap_mm, "scale_mm_per_unit": s, "tracking_em": tracking_em,
                    "advance_mm": pen * s, "ink_box_mm": ink, "x_height_mm": (font.x_height or 0) * s}


def circle(cx, cy, r, seg=64):
    """Closed polyline of a circle (counter-clockwise), e.g. the wordmark's round dot."""
    t = np.arange(seg) * (2.0 * math.pi / seg)
    return np.column_stack([cx + r * np.cos(t), cy + r * np.sin(t)])


def flat_polys(glyphs):
    return [p for g in glyphs for p in g["polys"]]


# ============================================================================== raster + distance field
def coverage(polys_px, W, H, ss):
    """Nonzero-winding coverage of closed polylines (atlas px, y down) at ss x ss pixel-centre samples per pixel:
    bool (H * ss, W * ss)."""
    Ws, Hs = W * ss, H * ss
    acc = np.zeros((Hs, Ws + 1), dtype=np.int32)
    for P in polys_px:
        if len(P) < 3:
            continue
        A = np.asarray(P, dtype=np.float64) * ss
        B = np.roll(A, -1, axis=0)
        y0, y1 = A[:, 1], B[:, 1]
        up = y1 > y0
        lo = np.where(up, y0, y1)
        hi = np.where(up, y1, y0)
        r0 = np.clip(np.ceil(lo - 0.5), 0, Hs).astype(np.int64)
        r1 = np.clip(np.ceil(hi - 0.5), 0, Hs).astype(np.int64)  # rows r with lo <= r + 0.5 < hi
        cnt = r1 - r0
        keep = cnt > 0
        if not keep.any():
            continue
        e = np.repeat(np.nonzero(keep)[0], cnt[keep])
        rows = np.concatenate([np.arange(a, b) for a, b in zip(r0[keep], r1[keep])])
        yc = rows + 0.5
        t = (yc - y0[e]) / (y1[e] - y0[e])
        xc = A[e, 0] + t * (B[e, 0] - A[e, 0])
        col = np.clip(np.ceil(xc - 0.5), 0, Ws).astype(np.int64)
        w = np.where(up[e], 1, -1).astype(np.int32)
        np.add.at(acc, (rows, col), w)
    return np.cumsum(acc, axis=1)[:, :Ws] != 0


def _row_dist(feat):
    """Distance along each row to the nearest True sample (inf where the row has none)."""
    H, W = feat.shape
    idx = np.broadcast_to(np.arange(W, dtype=np.float64), (H, W))
    left = np.maximum.accumulate(np.where(feat, idx, -np.inf), axis=1)
    right = np.minimum.accumulate(np.where(feat, idx, np.inf)[:, ::-1], axis=1)[:, ::-1]
    return np.minimum(idx - left, right - idx)


def edt(feat, radius):
    """Exact Euclidean distance (samples) from every sample to the nearest True sample, wherever that distance is
    <= radius; > radius (or inf) elsewhere. Row scans, then the lower envelope over |dy| <= radius (float32, one
    scratch buffer: the column pass is the atlas build's hot loop)."""
    g2 = (_row_dist(feat) ** 2).astype(np.float32)
    H = feat.shape[0]
    R = int(math.ceil(radius))
    best = g2.copy()
    tmp = np.empty_like(g2)
    for dy in range(1, min(R, H - 1) + 1):
        dd = np.float32(dy * dy)
        t = tmp[:H - dy]
        np.add(g2[:-dy], dd, out=t)
        np.minimum(best[dy:], t, out=best[dy:])
        np.add(g2[dy:], dd, out=t)
        np.minimum(best[:-dy], t, out=best[:-dy])
    return np.sqrt(best, dtype=np.float64)


def sdf(mask, ss, spread_px):
    """Signed distance in atlas pixels (positive inside), block-averaged to the atlas grid."""
    rad = (spread_px + 1.0) * ss
    if not mask.any():
        return np.full((mask.shape[0] // ss, mask.shape[1] // ss), -float(spread_px + 1))
    d_in = edt(~mask, rad)   # inside samples: distance to the nearest outside sample
    d_out = edt(mask, rad)   # outside samples: distance to the nearest inside sample
    d = np.where(mask, np.minimum(d_in, rad) - 0.5, -(np.minimum(d_out, rad) - 0.5))
    H, W = mask.shape[0] // ss, mask.shape[1] // ss
    return d.reshape(H, ss, W, ss).mean(axis=(1, 3)) / ss


def encode(d, spread_px):
    return np.rint(255.0 * np.clip(0.5 + d / (2.0 * spread_px), 0.0, 1.0)).astype(np.uint8)


def decode(b, spread_px):
    """Byte -> signed distance in atlas px (inverse of encode inside the spread)."""
    return (b.astype(np.float64) / 255.0 - 0.5) * 2.0 * spread_px


# ============================================================================== PNG
def png_bytes(img):
    """8-bit greyscale / RGB / RGBA PNG, filter 0, zlib level 9, no ancillary chunks (deterministic bytes)."""
    img = np.ascontiguousarray(img, dtype=np.uint8)
    if img.ndim == 2:
        img = img[:, :, None]
    h, w, c = img.shape
    ct = {1: 0, 3: 2, 4: 6}[c]
    raw = b"".join(b"\x00" + img[y].tobytes() for y in range(h))

    def chunk(tag, body):
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, ct, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def read_png(data):
    """Inverse of png_bytes for its own output (filter 0 only): uint8 (H, W, C)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    p = 8
    idat = b""
    w = h = ct = None
    while p < len(data):
        ln, tag = struct.unpack_from(">I4s", data, p)
        body = data[p + 8:p + 8 + ln]
        if tag == b"IHDR":
            w, h, _bd, ct = struct.unpack_from(">IIBB", body)
        elif tag == b"IDAT":
            idat += body
        p += 12 + ln
    c = {0: 1, 2: 3, 6: 4}[ct]
    raw = np.frombuffer(zlib.decompress(idat), dtype=np.uint8).reshape(h, 1 + w * c)
    if raw[:, 0].any():
        raise ValueError("read_png only reads filter-0 rows")
    return raw[:, 1:].reshape(h, w, c)


# ============================================================================== atlas
def render_atlas(islands, size=ATLAS_SIZE, spread_px=SPREAD_PX, ss=SUPERSAMPLE):
    """islands: [{"name", "rect": [x, y, w, h] (atlas px, origin top-left), "ink": {channel: [polyline (island px,
    origin top-left, y down), ...]}}]. Returns the (H, W, 3) uint8 atlas and per-island stats."""
    W, H = size
    img = np.zeros((H, W, 3), dtype=np.uint8)
    stats = {}
    for isl in islands:
        x, y, w, h = (int(v) for v in isl["rect"])
        if x < 0 or y < 0 or x + w > W or y + h > H:
            raise ValueError(f"island {isl['name']} {isl['rect']} outside the {W} x {H} atlas")
        st = {}
        for ci, ch in enumerate(CHANNELS):
            polys = isl["ink"].get(ch) or []
            if not polys:
                continue
            # only the ink's box + the spread needs a field: everything farther out encodes to 0 (far outside)
            P = np.vstack(polys)
            bx0 = max(0, int(math.floor(P[:, 0].min())) - spread_px - 2)
            by0 = max(0, int(math.floor(P[:, 1].min())) - spread_px - 2)
            bx1 = min(w, int(math.ceil(P[:, 0].max())) + spread_px + 2)
            by1 = min(h, int(math.ceil(P[:, 1].max())) + spread_px + 2)
            sub = [p - np.array([bx0, by0]) for p in polys]
            m = coverage(sub, bx1 - bx0, by1 - by0, ss)
            d = np.full((h, w), -float(spread_px + 1))
            d[by0:by1, bx0:bx1] = sdf(m, ss, spread_px)
            img[y:y + h, x:x + w, ci] = np.maximum(img[y:y + h, x:x + w, ci], encode(d, spread_px))
            st[ch] = {"ink_px": int((d > 0).sum()), "max_depth_px": round(float(d.max()), 3),
                      "edge_clear_px": _edge_clearance(d)}
        stats[isl["name"]] = st
    return img, stats


def _edge_clearance(d):
    """Smallest distance (px) from any ink pixel to the island border: the ink must keep >= the spread inside."""
    ys, xs = np.nonzero(d > 0)
    if len(xs) == 0:
        return None
    h, w = d.shape
    return int(min(xs.min(), ys.min(), w - 1 - xs.max(), h - 1 - ys.max()))


def pack(sizes, order=None, size=ATLAS_SIZE, gap=24, margin=12):
    """Deterministic skyline (bottom-left) packing: {name: (w, h)} -> {name: [x, y, w, h]} (atlas px, origin top-left,
    y grows down).

    `order` (default: height descending, then width descending, then name) is the placement order. Each island goes
    where its bottom edge ends highest on the atlas (smallest y + h), then leftmost; islands are >= `gap` px apart
    (2 x the 12 px island padding) and `margin` px from the atlas border. Islands placed earlier never move when later
    ones are appended, so a caller can add optional islands (the LOD1 wordmark) without shifting the others. Raises
    ValueError when an island does not fit."""
    W, H = size
    order = list(order) if order is not None else sorted(sizes, key=lambda n: (-sizes[n][1], -sizes[n][0], n))
    sky = [[margin, margin, W - 2 * margin]]  # segments [x, y, width]: the lowest free y over [x, x + width)
    out = {}
    for n in order:
        w, h = (int(v) for v in sizes[n])
        best = None
        for i in range(len(sky)):
            x = sky[i][0]
            if x + w > W - margin:
                break
            # W2 gate fix r2: the island AND its right-hand gap must be free (an island placed earlier to the right
            # only raised the skyline over its own width + gap, so a later, shorter island could end < gap px from its
            # left edge: test_marks 'islands >= 24 px apart' failed with the r2 island sizes)
            need = min(w + gap, W - margin - x)
            y, j, span = 0, i, 0
            while span < need and j < len(sky):
                y = max(y, sky[j][1])
                span += sky[j][2]
                j += 1
            if span < need or y + h > H - margin:
                continue
            key = (y + h, x)
            if best is None or key < best[0]:
                best = (key, x, y)
        if best is None:
            raise ValueError(f"atlas full at island {n} ({w} x {h})")
        _, x, y = best
        out[n] = [int(x), int(y), w, h]
        # raise the skyline under [x, x + w + gap) to y + h + gap
        x1 = min(x + w + gap, W - margin)
        new = []
        for sx, sy, sw in sky:
            ex = sx + sw
            if ex <= x or sx >= x1:
                new.append([sx, sy, sw])
                continue
            if sx < x:
                new.append([sx, sy, x - sx])
            if ex > x1:
                new.append([x1, sy, ex - x1])
        new.append([x, y + h + gap, x1 - x])
        new.sort()
        merged = []
        for seg in new:
            if merged and merged[-1][1] == seg[1] and merged[-1][0] + merged[-1][2] == seg[0]:
                merged[-1][2] += seg[2]
            else:
                merged.append(seg)
        sky = merged
    return out


def stroke_metrics_mm(polys_mm, min_stroke_mm, px_per_mm=None, keep_min=0.95):
    """Stroke thickness of filled polylines (mm), by morphological OPENING with a disc (erode, then dilate by its
    radius): a disc of diameter t sweeps every stroke that is at least t thick, so the share of the ink area kept by
    the opening stays near 1.0 until t reaches the glyph's stroke; only the sharp outer corners (radius < t / 2) are
    lost, a few per cent on any glyph.

    keep_at_min: the share kept at t = min_stroke_mm (the regulation's minimum stroke); stroke_mm: the largest t
    (bisection to 0.25 mm) that still keeps >= keep_min of the ink - the glyph's effective stroke. Measured on a
    px_per_mm grid (one sample per pixel; default: 50 samples across the minimum stroke, 2-8 px/mm)."""
    if px_per_mm is None:
        px_per_mm = min(8.0, max(2.0, 50.0 / float(min_stroke_mm)))
    P = np.vstack(polys_mm)
    x0, y0 = P.min(0) - 2.0
    x1, y1 = P.max(0) + 2.0
    w, h = int(math.ceil((x1 - x0) * px_per_mm)), int(math.ceil((y1 - y0) * px_per_mm))
    polys = [np.column_stack([(p[:, 0] - x0) * px_per_mm, (y1 - p[:, 1]) * px_per_mm]) for p in polys_mm]
    m = coverage(polys, w, h, 1)
    area = max(1, int(m.sum()))
    t_hi = 2.5 * min_stroke_mm
    d = np.where(m, edt(~m, 0.5 * t_hi * px_per_mm + 2.0) - 0.5, 0.0)

    def keep(t_mm):
        r = 0.5 * t_mm * px_per_mm
        core = m & (d >= r)
        if not core.any():
            return 0.0
        return float(((edt(core, r + 1.0) <= r) & m).sum()) / area

    k_min = keep(min_stroke_mm)
    lo, hi = (min_stroke_mm, t_hi) if k_min >= keep_min else (0.0, min_stroke_mm)
    while hi - lo > 0.25:
        mid = 0.5 * (lo + hi)
        lo, hi = (mid, hi) if keep(mid) >= keep_min else (lo, mid)
    return {"min_stroke_mm": min_stroke_mm, "keep_at_min": round(k_min, 4), "stroke_mm": round(lo, 2),
            "keep_rule": keep_min}
