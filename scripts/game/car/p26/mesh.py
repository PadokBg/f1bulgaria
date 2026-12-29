"""MeshData: the generator's bpy-free mesh container (FIA millimetres), plus closed-shell primitives.

Faces are tuples of vertex indices (triangles and quads; caps may be triangulated n-gons). Per face it carries the
livery region id, the finish/panel flag, the part id and the source part name; per corner optional UVs.
Everything here is deterministic numpy / pure Python so it can be unit-tested outside Blender.
"""
import math

import numpy as np

# Right <-> left part ids for the mirror pass (spec 5.2): FW flap 2 <-> 1, uprights fr 5 <-> fl 4, rr 7 <-> rl 6.
MIRROR_PART_IDS = {1: 2, 2: 1, 4: 5, 5: 4, 6: 7, 7: 6}


class MeshData:
    def __init__(self, v=None, faces=None, region=0, flag=0, part=0, src=""):
        self.v = np.zeros((0, 3)) if v is None else np.asarray(v, dtype=np.float64).reshape(-1, 3)
        self.faces = [tuple(int(i) for i in f) for f in (faces or [])]
        n = len(self.faces)
        self.region = np.full(n, region, dtype=np.int16)
        self.flag = np.full(n, flag, dtype=np.int16)
        self.part = np.full(n, part, dtype=np.int16)
        self.src = [src] * n
        self.uv = None  # per-corner (C, 2) or None (= all zero)
        self.cn = None  # per-corner custom normals (C, 3); NaN rows (or None) = angle-based normals at export

    # ---------------------------------------------------------------- bookkeeping
    @property
    def n_faces(self):
        return len(self.faces)

    def copy(self):
        m = MeshData()
        m.v = self.v.copy()
        m.faces = list(self.faces)
        m.region, m.flag, m.part = self.region.copy(), self.flag.copy(), self.part.copy()
        m.src = list(self.src)
        m.uv = None if self.uv is None else self.uv.copy()
        m.cn = None if self.cn is None else self.cn.copy()
        return m

    def n_corners(self):
        return sum(len(f) for f in self.faces)

    def extend(self, other):
        if other is None or other.n_faces == 0:
            return self
        off = len(self.v)
        mine_c, other_c = self.n_corners(), other.n_corners()
        self.v = np.vstack([self.v, other.v]) if len(self.v) else other.v.copy()
        self.faces.extend(tuple(i + off for i in f) for f in other.faces)
        self.region = np.concatenate([self.region, other.region])
        self.flag = np.concatenate([self.flag, other.flag])
        self.part = np.concatenate([self.part, other.part])
        self.src.extend(other.src)
        if self.uv is not None or other.uv is not None:
            a = self.uv if self.uv is not None else np.zeros((mine_c, 2))
            b = other.uv if other.uv is not None else np.zeros((other_c, 2))
            self.uv = np.vstack([a, b])
        if self.cn is not None or other.cn is not None:
            a = self.cn if self.cn is not None else np.full((mine_c, 3), np.nan)
            b = other.cn if other.cn is not None else np.full((other_c, 3), np.nan)
            self.cn = np.vstack([a, b])
        return self

    @staticmethod
    def merge(meshes):
        out = MeshData()
        for m in meshes:
            out.extend(m)
        return out

    def set(self, mask=None, region=None, flag=None, part=None, src=None):
        mask = np.ones(self.n_faces, dtype=bool) if mask is None else np.asarray(mask, dtype=bool)
        if region is not None:
            self.region[mask] = region
        if flag is not None:
            self.flag[mask] = flag
        if part is not None:
            self.part[mask] = part
        if src is not None:
            for i in np.nonzero(mask)[0]:
                self.src[i] = src
        return self

    def keep_faces(self, mask):
        """Copy without the faces where mask is False (vertex array unchanged; per-corner data follows)."""
        mask = np.asarray(mask, dtype=bool)
        m = self.copy()
        starts = self._corner_starts()
        keep_c = np.concatenate([np.arange(starts[i], starts[i] + len(self.faces[i])) for i in np.nonzero(mask)[0]]) \
            if mask.any() else np.zeros(0, dtype=np.int64)
        m.faces = [f for f, k in zip(self.faces, mask) if k]
        m.region, m.flag, m.part = self.region[mask], self.flag[mask], self.part[mask]
        m.src = [s for s, k in zip(self.src, mask) if k]
        m.uv = None if self.uv is None else self.uv[keep_c]
        m.cn = None if self.cn is None else self.cn[keep_c]
        return m

    def add_faces(self, faces, region=0, flag=0, part=0, src=""):
        """Append faces on the EXISTING vertices (e.g. walls that close a cut); no UV, angle-based normals."""
        faces = [tuple(int(i) for i in f) for f in faces]
        n_c = sum(len(f) for f in faces)
        self.faces.extend(faces)
        self.region = np.concatenate([self.region, np.full(len(faces), region, dtype=np.int16)])
        self.flag = np.concatenate([self.flag, np.full(len(faces), flag, dtype=np.int16)])
        self.part = np.concatenate([self.part, np.full(len(faces), part, dtype=np.int16)])
        self.src.extend([src] * len(faces))
        if self.uv is not None:
            self.uv = np.vstack([self.uv, np.zeros((n_c, 2))])
        if self.cn is not None:
            self.cn = np.vstack([self.cn, np.full((n_c, 3), np.nan)])
        return self

    # ---------------------------------------------------------------- geometry transforms
    def transformed(self, fn, dir_fn=None):
        """Apply a point map; custom normals follow dir_fn (a linear map of directions) or fall back to auto."""
        m = self.copy()
        m.v = np.asarray(fn(m.v), dtype=np.float64)
        if m.cn is not None:
            if dir_fn is None:
                m.cn = None
            else:
                ok = ~np.isnan(m.cn[:, 0])
                t = np.asarray(dir_fn(np.nan_to_num(m.cn)), dtype=np.float64)
                t /= np.maximum(np.linalg.norm(t, axis=1), 1e-300)[:, None]
                m.cn = np.where(ok[:, None], t, np.nan)
        return m

    def translate(self, d):
        self.v = self.v + np.asarray(d, dtype=np.float64)
        return self

    def flip(self, mask=None, negate_cn=True):
        """Reverse winding (all faces, or the masked ones); per-corner UVs / normals follow their corners.

        negate_cn: an orientation fix turns the custom normals round too; a mirror (which already reflected them)
        passes False."""
        idx = range(self.n_faces) if mask is None else np.nonzero(mask)[0]
        starts = self._corner_starts() if (self.uv is not None or self.cn is not None) else None
        for i in idx:
            f = self.faces[i]
            self.faces[i] = tuple(reversed(f))
            if starts is not None:
                s = starts[i]
                if self.uv is not None:
                    self.uv[s:s + len(f)] = self.uv[s:s + len(f)][::-1]
                if self.cn is not None:
                    blk = self.cn[s:s + len(f)][::-1]
                    self.cn[s:s + len(f)] = -blk if negate_cn else blk
        return self

    def mirrored_y(self, swap_part_ids=True, flip_u=False):
        """FIA Y -> -Y (right half -> left half); winding reversed so normals stay outward."""
        m = self.copy()
        m.v[:, 1] *= -1.0
        if m.cn is not None:
            m.cn[:, 1] *= -1.0
        m.flip(negate_cn=False)
        if swap_part_ids:
            m.part = np.array([MIRROR_PART_IDS.get(int(p), int(p)) for p in m.part], dtype=np.int16)
        if flip_u and m.uv is not None:
            m.uv[:, 0] = 1.0 - m.uv[:, 0]
        return m

    def with_mirror(self, **kw):
        """This (right-side) mesh plus its mirror image."""
        return self.copy().extend(self.mirrored_y(**kw))

    # ---------------------------------------------------------------- analysis
    def _corner_starts(self):
        lens = np.fromiter((len(f) for f in self.faces), dtype=np.int64, count=self.n_faces)
        return np.concatenate([[0], np.cumsum(lens)[:-1]]) if self.n_faces else np.zeros(0, dtype=np.int64)

    def corner_arrays(self):
        lens = np.fromiter((len(f) for f in self.faces), dtype=np.int64, count=self.n_faces)
        cv = np.fromiter((i for f in self.faces for i in f), dtype=np.int64, count=int(lens.sum()))
        cf = np.repeat(np.arange(self.n_faces), lens)
        return cv, cf, lens

    def triangles(self):
        """Fan triangulation (faces are convex quads / tris or already-triangulated caps)."""
        tris = []
        owner = []
        for fi, f in enumerate(self.faces):
            for k in range(1, len(f) - 1):
                tris.append((f[0], f[k], f[k + 1]))
                owner.append(fi)
        return np.array(tris, dtype=np.int64).reshape(-1, 3), np.array(owner, dtype=np.int64)

    def tri_count(self):
        return sum(len(f) - 2 for f in self.faces)

    def face_normals(self):
        """Newell normals (unnormalised: |n| = 2 x area for planar faces) and centroids."""
        cv, cf, lens = self.corner_arrays()
        starts = np.concatenate([[0], np.cumsum(lens)[:-1]])
        nxt = np.arange(len(cv)) + 1
        ends = starts + lens
        wrap = nxt == np.repeat(ends, lens)
        nxt[wrap] = np.repeat(starts, lens)[wrap]
        a, b = self.v[cv], self.v[cv[nxt]]
        cr = np.cross(a, b)
        n = np.zeros((self.n_faces, 3))
        np.add.at(n, cf, cr)
        c = np.zeros((self.n_faces, 3))
        np.add.at(c, cf, a)
        c /= lens[:, None]
        return n, c

    def unit_normals(self):
        n, c = self.face_normals()
        ln = np.linalg.norm(n, axis=1)
        return n / np.maximum(ln, 1e-300)[:, None], c, ln * 0.5

    def signed_volume(self, faces_idx=None):
        tris, owner = self.triangles()
        if faces_idx is not None:
            keep = np.isin(owner, faces_idx)
            tris = tris[keep]
        if len(tris) == 0:
            return 0.0
        a, b, c = self.v[tris[:, 0]], self.v[tris[:, 1]], self.v[tris[:, 2]]
        return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)

    def shells(self):
        """Connected components (by shared vertices) as lists of face indices, in first-face order."""
        parent = np.arange(len(self.v))

        def find(x):
            root = x
            while parent[root] != root:
                root = parent[root]
            while parent[x] != root:
                parent[x], x = root, parent[x]
            return root

        for f in self.faces:
            r0 = find(f[0])
            for i in f[1:]:
                ri = find(i)
                if ri != r0:
                    parent[ri] = r0
        comp = {}
        order = []
        for fi, f in enumerate(self.faces):
            r = find(f[0])
            if r not in comp:
                comp[r] = []
                order.append(r)
            comp[r].append(fi)
        return [comp[r] for r in order]

    def edge_report(self, faces_idx=None):
        """Closed + consistently oriented <=> every directed edge appears once and its reverse once."""
        directed = {}
        idx = range(self.n_faces) if faces_idx is None else faces_idx
        for fi in idx:
            f = self.faces[fi]
            for k in range(len(f)):
                e = (f[k], f[(k + 1) % len(f)])
                directed[e] = directed.get(e, 0) + 1
        boundary = nonmanifold = flipped = 0
        for (a, b), cnt in directed.items():
            if cnt > 1:
                flipped += 1
            back = directed.get((b, a), 0)
            if back == 0:
                boundary += 1
            elif back > 1 or cnt > 1:
                nonmanifold += 1
        return {"edges": len(directed) // 2, "boundary": boundary, "nonmanifold": nonmanifold,
                "dup_directed": flipped, "closed": boundary == 0 and nonmanifold == 0 and flipped == 0}

    def orient_outward(self):
        """Flip every shell whose signed volume is negative (inside-out)."""
        for sh in self.shells():
            if self.signed_volume(sh) < 0:
                mask = np.zeros(self.n_faces, dtype=bool)
                mask[sh] = True
                self.flip(mask)
        return self

    def min_face_area(self):
        _, _, area = self.unit_normals()
        return float(area.min()) if len(area) else 0.0

    def bbox(self):
        if len(self.v) == 0:
            return None
        return [self.v.min(axis=0).tolist(), self.v.max(axis=0).tolist()]

    # ---------------------------------------------------------------- shading
    def lock_flat_normals(self, face_mask, cos_join=0.9):
        """Gate fix r2 (realism r2: flat plates shaded as two triangles split along a diagonal): the corners of the
        masked (flat) faces take their face's own normal, and the corners of the other faces that meet them at a
        tangent junction (face normal within acos(cos_join) of the flat's) take that flat normal too - the exact normal
        of a G1 surface along the tangent line. Loft central differences tilted the flat's edge normals by up to half
        an arc step, differently at each station, which the triangle split turned into diagonal bands. Returns self."""
        mask = np.asarray(face_mask, dtype=bool)
        if not mask.any():
            return self
        n, _ = self.face_normals()
        un = n / np.maximum(np.linalg.norm(n, axis=1), 1e-300)[:, None]
        cv, cf, _ = self.corner_arrays()
        acc = np.zeros((len(self.v), 3))
        m_c = mask[cf]
        np.add.at(acc, cv[m_c], n[cf[m_c]])
        ln = np.linalg.norm(acc, axis=1)
        touched = ln > 1e-300
        vn = acc / np.maximum(ln, 1e-300)[:, None]
        cn = self.cn.copy() if self.cn is not None else np.full((len(cv), 3), np.nan)
        cn[m_c] = un[cf[m_c]]
        join = (~m_c) & touched[cv] & (np.einsum("ij,ij->i", un[cf], vn[cv]) >= cos_join)
        cn[join] = vn[cv[join]]
        self.cn = cn
        return self

    def blend_seam_normals(self, src_a, src_b, x_seam, tol=0.05, max_deg=30.0):
        """W2 gate fix r1 (realism r1, major 'nose_chassis to cockpit tub'): two lofts that meet on the plane X = x_seam
        (the nose's last ring and the tub's first ring) each carry their own one-sided analytic normals there, so the
        shading broke along the junction in a hard crease across the chassis top. For every side-face corner of either
        part ON the seam, the normal becomes the normalised mean of its own and the other part's normal at the same
        (Y, Z) - interpolated along the other part's seam edge that covers it - whenever the two are within max_deg
        (real creases stay). Cap faces (all corners on the plane) are untouched. Returns the number of corners changed.
        """
        if self.n_faces == 0:
            return 0
        cv, cf, lens = self.corner_arrays()
        starts = np.concatenate([[0], np.cumsum(lens)[:-1]])
        src = np.asarray(self.src).astype(str)
        on = np.abs(self.v[:, 0] - x_seam) <= tol
        auto = self.corner_normals()
        cn = self.cn.copy() if self.cn is not None else np.full((len(cv), 3), np.nan)
        cur = np.where(np.isnan(cn[:, :1]), auto, cn)
        cos_max = math.cos(math.radians(max_deg))

        def seam_edges(name):
            """[(face, (c0, c1))]: side faces of `name` with exactly one edge on the seam, and that edge's two corners."""
            out = []
            for f in np.nonzero(src == name)[0]:
                fv = self.faces[f]
                flags = on[list(fv)]
                if flags.all() or flags.sum() != 2:
                    continue
                k = len(fv)
                for i in range(k):
                    if flags[i] and flags[(i + 1) % k]:
                        out.append((int(f), (int(starts[f] + i), int(starts[f] + (i + 1) % k))))
                        break
            return out

        ea, eb = seam_edges(src_a), seam_edges(src_b)
        if not ea or not eb:
            return 0

        def sampler(edges):
            A = np.array([self.v[cv[c0]][1:] for _f, (c0, _c1) in edges])
            B = np.array([self.v[cv[c1]][1:] for _f, (_c0, c1) in edges])
            NA = np.array([cur[c0] for _f, (c0, _c1) in edges])
            NB = np.array([cur[c1] for _f, (_c0, c1) in edges])

            def at(q):
                d = B - A
                t = np.clip(((q - A) * d).sum(1) / np.maximum((d * d).sum(1), 1e-12), 0.0, 1.0)
                dist = np.linalg.norm(A + d * t[:, None] - q, axis=1)
                i = int(np.argmin(dist))
                n = NA[i] * (1.0 - t[i]) + NB[i] * t[i]
                return n / max(float(np.linalg.norm(n)), 1e-12), float(dist[i])

            return at

        sa, sb = sampler(ea), sampler(eb)
        new = {}
        for edges, other in ((ea, sb), (eb, sa)):
            for _f, pair in edges:
                for c in pair:
                    n_o, dist = other(self.v[cv[c]][1:])
                    n_s = cur[c] / max(float(np.linalg.norm(cur[c])), 1e-12)
                    if dist > 2.0 or float(np.dot(n_s, n_o)) < cos_max:
                        continue
                    m = n_s + n_o
                    new[c] = m / max(float(np.linalg.norm(m)), 1e-12)
        if not new:
            return 0
        idx = np.array(sorted(new))
        cn[idx] = np.array([new[c] for c in idx])
        self.cn = cn
        return len(new)

    def corner_normals(self, angle_deg=40.0):
        """Per-corner normals, area-weighted over the faces around the vertex within `angle_deg` of the corner's face.

        Rounded bands (>= 3 segments) stay smooth, caps / trailing edges / box edges split. Deterministic.
        """
        n, _ = self.face_normals()
        area = np.linalg.norm(n, axis=1)
        un = n / np.maximum(area, 1e-300)[:, None]
        cv, cf, _ = self.corner_arrays()
        order = np.argsort(cv, kind="stable")
        sorted_v = cv[order]
        counts = np.bincount(cv, minlength=len(self.v))
        vstart = np.concatenate([[0], np.cumsum(counts)[:-1]])
        deg = counts[cv]
        pair_c = np.repeat(np.arange(len(cv)), deg)
        base = np.repeat(vstart[cv], deg)
        within = np.arange(len(pair_c)) - np.repeat(np.cumsum(deg) - deg, deg)
        pair_g = cf[order[base + within]]
        assert np.all(sorted_v[base + within] == cv[pair_c])
        cos_lim = math.cos(math.radians(angle_deg))
        ok = np.einsum("ij,ij->i", un[cf[pair_c]], un[pair_g]) >= cos_lim
        acc = np.zeros((len(cv), 3))
        np.add.at(acc, pair_c[ok], n[pair_g[ok]])
        ln = np.linalg.norm(acc, axis=1)
        bad = ln < 1e-300
        acc[bad] = un[cf[bad]]
        ln[bad] = 1.0
        return acc / ln[:, None]


# ==================================================================== 2D polygon helpers
def polygon_area2(P):
    P = np.asarray(P, dtype=np.float64)
    x, y = P[:, 0], P[:, 1]
    return float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))


def ear_clip(P):
    """Triangulate a simple polygon (M, 2). Triangles keep the input orientation. Deterministic O(M^3) worst case."""
    P = np.asarray(P, dtype=np.float64)
    m = len(P)
    if m < 3:
        return []
    ccw = polygon_area2(P) > 0
    idx = list(range(m)) if ccw else list(range(m - 1, -1, -1))

    def cross(o, a, b):
        return (P[a, 0] - P[o, 0]) * (P[b, 1] - P[o, 1]) - (P[a, 1] - P[o, 1]) * (P[b, 0] - P[o, 0])

    def inside(p, a, b, c):
        return cross(a, b, p) >= -1e-9 and cross(b, c, p) >= -1e-9 and cross(c, a, p) >= -1e-9

    tris = []
    guard = 0
    while len(idx) > 3 and guard < 10 * m * m:
        guard += 1
        n = len(idx)
        best = None
        for k in range(n):
            a, b, c = idx[k - 1], idx[k], idx[(k + 1) % n]
            if cross(a, b, c) <= 1e-9:
                continue
            if any(inside(q, a, b, c) for q in idx if q not in (a, b, c)
                   and not np.allclose(P[q], P[a]) and not np.allclose(P[q], P[b]) and not np.allclose(P[q], P[c])):
                continue
            best = k
            break
        if best is None:  # only degenerate ears left: take the least-bad one so we always terminate
            best = max(range(n), key=lambda k: cross(idx[k - 1], idx[k], idx[(k + 1) % n]))
        a, b, c = idx[best - 1], idx[best], idx[(best + 1) % len(idx)]
        tris.append((a, b, c))
        idx.pop(best)
    tris.append(tuple(idx))
    if not ccw:
        tris = [(a, c, b) for a, b, c in tris]  # back to the input orientation
    return tris


def plane_basis(normal):
    n = np.asarray(normal, dtype=np.float64)
    n = n / np.linalg.norm(n)
    helper = np.array([1.0, 0.0, 0.0]) if abs(n[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    u = np.cross(n, helper)
    u /= np.linalg.norm(u)
    w = np.cross(n, u)
    return u, w, n


def newell(P):
    P = np.asarray(P, dtype=np.float64)
    return np.cross(P, np.roll(P, -1, axis=0)).sum(axis=0)


def cap_faces(ring_idx, P3):
    """Ear-clip a planar-ish 3D ring (vertex indices + their points). Faces follow the ring order's orientation."""
    nrm = newell(P3)
    if np.linalg.norm(nrm) < 1e-12:
        return []
    u, w, _ = plane_basis(nrm)
    P2 = np.stack([P3 @ u, P3 @ w], axis=1)
    return [(ring_idx[a], ring_idx[b], ring_idx[c]) for a, b, c in ear_clip(P2)]


# ==================================================================== closed primitives
def extrude(poly2d, c0, c1, to3d, region=0, flag=0, part=0, src=""):
    """Prism: a simple 2D polygon (a, b) swept from c0 to c1; to3d(a, b, c) -> (N, 3) FIA points. Closed, outward."""
    P = np.asarray(poly2d, dtype=np.float64)
    m = len(P)
    a = np.concatenate([P[:, 0], P[:, 0]])
    b = np.concatenate([P[:, 1], P[:, 1]])
    c = np.concatenate([np.full(m, c0, dtype=np.float64), np.full(m, c1, dtype=np.float64)])
    V = np.asarray(to3d(a, b, c), dtype=np.float64)
    faces = []
    for i in range(m):
        j = (i + 1) % m
        faces.append((i, j, m + j, m + i))
    tri = ear_clip(P)
    faces.extend((m + x, m + y, m + z) for x, y, z in tri)
    faces.extend((z, y, x) for x, y, z in tri)
    out = MeshData(V, faces, region, flag, part, src)
    return out.orient_outward()


def grid_slab(front, back, **kw):
    """Closed shell between two (nu, nv, 3) grids with the same parametrisation (front face, back face, rims)."""
    F = np.asarray(front, dtype=np.float64)
    B = np.asarray(back, dtype=np.float64)
    nu, nv, _ = F.shape
    V = np.vstack([F.reshape(-1, 3), B.reshape(-1, 3)])
    off = nu * nv

    def idx(i, j):
        return i * nv + j

    faces = []
    for i in range(nu - 1):
        for j in range(nv - 1):
            faces.append((idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)))
            faces.append((off + idx(i, j + 1), off + idx(i + 1, j + 1), off + idx(i + 1, j), off + idx(i, j)))
    border = [(i, 0) for i in range(nu - 1)] + [(nu - 1, j) for j in range(nv - 1)] +              [(i, nv - 1) for i in range(nu - 1, 0, -1)] + [(0, j) for j in range(nv - 1, 0, -1)]
    for k in range(len(border)):
        a = idx(*border[k])
        b = idx(*border[(k + 1) % len(border)])
        faces.append((b, a, off + a, off + b))
    return MeshData(V, faces, **kw).orient_outward()


def box(x0, x1, y0, y1, z0, z1, **kw):
    poly = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    return extrude(poly, z0, z1, lambda a, b, c: np.stack([a, b, c], axis=1), **kw)


def plate_xz(poly_xz, y_of, thickness, **kw):
    """A plate whose side profile is poly (X, Z), centred on the surface Y = y_of(X, Z) (float or callable)."""
    fy = y_of if callable(y_of) else (lambda X, Z: np.full_like(X, float(y_of)))
    return extrude(poly_xz, -thickness / 2.0, thickness / 2.0,
                   lambda a, b, c: np.stack([a, fy(a, b) + c, b], axis=1), **kw)


def offset_polygon(poly, d):
    """Edge-line offset of a simple closed polygon by d (d > 0 moves every edge INTO the polygon). Works for
    non-convex polygons as long as no edge is shorter than the offset makes it vanish (the callers keep d small)."""
    P = np.asarray(poly, dtype=np.float64)
    n = len(P)
    if abs(d) < 1e-12:
        return P.copy()
    inward = 1.0 if polygon_area2(P) > 0 else -1.0  # CCW: the interior is on the left of each edge
    lines = []
    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        e = (b - a) / np.linalg.norm(b - a)
        nrm = np.array([-e[1], e[0]]) * inward
        lines.append((a + nrm * d, e))
    out = []
    for i in range(n):
        (p1, e1), (p2, e2) = lines[i - 1], lines[i]
        m = np.array([[e1[0], -e2[0]], [e1[1], -e2[1]]])
        if abs(np.linalg.det(m)) < 1e-9:  # collinear neighbours: the offset point is the shifted vertex
            out.append(p2)
            continue
        t, _ = np.linalg.solve(m, p2 - p1)
        out.append(p1 + e1 * t)
    return np.array(out)


def rounded_slab(poly_at, levels, to3d, edge_r, corner_r, corner_segs, **kw):
    """A closed slab whose every edge across its thickness is rounded with radius edge_r (a full round when edge_r is
    half the thickness), built as a loft of inset copies of its outline (no bevel operator, spec 5.1).

    poly_at(c) -> (M, 2) sharp outline (fixed M) at thickness coordinate c; levels = (c0, c1, segs): the thickness
    runs from c0 to c1, each rounded edge gets `segs` arc steps. corner_r rounds the outline's corners (radius
    corner_r - inset at each level, so the rounded corners stay concentric); to3d(a, b, c) -> (N, 3) FIA points.
    Every level has the same point count, so the loft is point-for-point; ends are flat ear-clipped caps."""
    from .loft import loft
    from .section import rounded_chain

    c0, c1, segs = levels
    r = min(float(edge_r), 0.5 * (c1 - c0))
    cs, ds = [], []
    for k in range(segs + 1):  # bottom edge arc: phi from -90 to 0 deg
        phi = -0.5 * math.pi + 0.5 * math.pi * k / max(segs, 1)
        cs.append(c0 + r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    if c1 - c0 - 2 * r > 1e-6:
        cs.append(c1 - r)
        ds.append(0.0)
    for k in range(1, segs + 1):  # top edge arc: phi from 0 to 90 deg
        phi = 0.5 * math.pi * k / max(segs, 1)
        cs.append(c1 - r + r * math.sin(phi))
        ds.append(r * (1.0 - math.cos(phi)))
    # only CONVEX outline corners are rounded: a concave corner (e.g. a polyline sampling the endplate's trailing edge
    # round the tyre cylinder) stays a plain vertex, so the outline keeps the large concave radius it samples
    base = np.asarray(poly_at(cs[len(cs) // 2]), dtype=np.float64)
    ccw = polygon_area2(base) > 0
    convex = []
    for i in range(len(base)):
        a, b, c = base[i - 1], base[i], base[(i + 1) % len(base)]
        cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        convex.append((cr > 0) == ccw)
    rings = []
    for c, d in zip(cs, ds):
        P = offset_polygon(poly_at(c), d)
        m = len(P)
        cr = max(float(corner_r) - d, 0.5)
        ring, _ = rounded_chain(P, [cr if convex[i] else 0.0 for i in range(m)],
                                [corner_segs if convex[i] else 0 for i in range(m)], closed=True)
        pts = np.asarray(to3d(ring[:, 0], ring[:, 1], np.full(len(ring), c)), dtype=np.float64)
        rings.append(pts)
    res = loft(np.array(rings), cap0="ear", cap1="ear", uv=False, **kw)
    return res.mesh


def plate_xy(poly_xy, z_of, thickness, **kw):
    fz = z_of if callable(z_of) else (lambda X, Y: np.full_like(X, float(z_of)))
    return extrude(poly_xy, -thickness / 2.0, thickness / 2.0,
                   lambda a, b, c: np.stack([a, b, fz(a, b) + c], axis=1), **kw)


def lathe(profile, segments, frame_fn, region_fn=None, phase=0.0, **kw):
    """Revolve a (axial a, radius r) profile around an axis; endpoints with r == 0 become poles (fans).

    frame_fn(a, r, ang) -> (N, 3) points. region_fn(k) -> (region, flag) for the band between profile k and k+1.
    Closed when both ends lie on the axis (tyre spin group); otherwise the open ends are left open.
    """
    prof = np.asarray(profile, dtype=np.float64)
    n = len(prof)
    ang = phase + 2.0 * math.pi * np.arange(segments) / segments
    verts = []
    ring_start = []
    for k in range(n):
        a, r = prof[k]
        ring_start.append(len(verts))
        if r <= 1e-9:
            verts.append(frame_fn(np.array([a]), np.array([0.0]), np.array([0.0]))[0])
        else:
            pts = frame_fn(np.full(segments, a), np.full(segments, r), ang)
            verts.extend(list(pts))
    faces, regions, flags = [], [], []
    for k in range(n - 1):
        pole0, pole1 = prof[k, 1] <= 1e-9, prof[k + 1, 1] <= 1e-9
        rg, fl = region_fn(k) if region_fn else (kw.get("region", 0), kw.get("flag", 0))
        for s in range(segments):
            t = (s + 1) % segments
            if pole0 and pole1:
                continue
            if pole0:
                faces.append((ring_start[k], ring_start[k + 1] + t, ring_start[k + 1] + s))
            elif pole1:
                faces.append((ring_start[k] + s, ring_start[k] + t, ring_start[k + 1]))
            else:
                faces.append((ring_start[k] + s, ring_start[k] + t, ring_start[k + 1] + t, ring_start[k + 1] + s))
            regions.append(rg)
            flags.append(fl)
    m = MeshData(np.array(verts), faces, part=kw.get("part", 0), src=kw.get("src", ""))
    m.region = np.array(regions, dtype=np.int16)
    m.flag = np.array(flags, dtype=np.int16)
    return m.orient_outward()


def cylinder(p0, p1, radius, segments=16, **kw):
    """Closed cylinder between two FIA points (grid-free end caps are ear-clipped n-gons)."""
    p0, p1 = np.asarray(p0, dtype=np.float64), np.asarray(p1, dtype=np.float64)
    axis = p1 - p0
    length = np.linalg.norm(axis)
    u, w, t = plane_basis(axis)
    ang = 2 * math.pi * np.arange(segments) / segments
    poly = np.stack([radius * np.cos(ang), radius * np.sin(ang)], axis=1)
    return extrude(poly, 0.0, length,
                   lambda a, b, c: p0[None, :] + a[:, None] * u + b[:, None] * w + c[:, None] * t, **kw)
