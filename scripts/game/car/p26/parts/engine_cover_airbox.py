"""Roll hoop + airbox shell, position-3 camera pods, T-camera (spec 1.3 "Engine cover, airbox and fin").

The hoop is a closed "cup" like the inlet cowl: kite duct (airbox.duct_depth deep to a dark filter face) -> kite at
the inlet face -> the bezel (airbox.bezel_w, the lip band, `lip`) -> front ring (20 mm ahead of the face) -> mid ring
at X 1990 -> rear taper rings -> rear ring at X 2150, where it merges into the engine-cover spine. The inlet face
leans 8 deg forward. W0-D (C12.4.2 c, above Z 935: tangent continuous, no concave radius, convex R >= 20): the outer
rings are one outline family (hoop.section; since gate fix r2 a TAPERED section - superellipse cheeks below the
centre, a round crown narrowing above the pos-3 camera band) sampled on shared polar rays, each ray's station polyline
is filleted at the crown's front edge (R25), and the rear taper follows a smooth u^2 law, so the structure's surface
has no fold. The
structure point (1885, 0, 968) sits in the solid crown. The 60 x 30 strap hole (C12.4.2) is built by construction on
LOD0, no boolean (W0-C): the ray angles are snapped so every ring has vertices exactly at the slot's bottom and top Z
on both flanks, an extra station sits at the slot's front X (interpolated on the straight crown run, so the surface
is unchanged), and the flank quads between that station and the mid station are replaced by the four tunnel walls -
a closed genus-1 shell.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, box, cap_faces, extrude, lathe, rounded_slab
from ..section import rounded_chain
from ._util import one_sided_station_normals, polar_resample

NAME = "engine_cover_airbox"


def build(ctx, lod):
    d = ctx.spec.d
    ab = d["engine_cover"]["airbox"]
    r = reg.res(NAME, lod)
    n_arc = 3 if lod == 0 else (1 if lod == 1 else 0)
    k = ab["inlet_kite_YZ"]
    top, bot = k["top"][1], k["bottom"][1]
    sy, sz = k["side"]
    kite = np.array([(0.0, bot), (sy, sz), (0.0, top), (-sy, sz)])
    kite_r, _ = rounded_chain(kite, [k["vertex_r"]] * 4, [n_arc] * 4, closed=True)
    # bezel: every kite vertex moved out along its bisector by bezel_w / sin(half angle), same R24 corners -
    # the construction regs_check.py uses for the bezel top (931)
    zc = sz
    w = ab["bezel_w"]
    half_top = math.atan2(sy, top - sz)
    half_bot = math.atan2(sy, sz - bot)
    half_side = (math.pi - half_top - half_bot) / 2.0
    bez = np.array([(0.0, bot - w / math.sin(half_bot)), (sy + w / math.sin(half_side), sz),
                    (0.0, top + w / math.sin(half_top)), (-sy - w / math.sin(half_side), sz)])
    # W0-D: the bezel is the kite's 30 mm OFFSET, so its corners are R(vertex_r + bezel_w) (was R24 again: a peaked
    # bezel top made the rounded crown front edge above it twist between rays, C12.4.2 c)
    bez_r, _ = rounded_chain(bez, [float(ab.get("bezel_r", k["vertex_r"]))] * 4, [n_arc] * 4, closed=True)
    hoop = ab["hoop"]
    crown = float(hoop["crown_Z"])
    se = hoop["section"]
    zc = float(se.get("centre_Z", sz))
    rs = se["rings"]
    # W0-D (C12.4.2 c: above Z 935 the roll structure's surface is tangent continuous, no concave radius, convex
    # R >= 20): every outer ring is one outline family about the same centre, so a ray hits corresponding points. The
    # rear ring (X 2150) sits inside the engine-cover spine: buried; the taper rings interpolate towards it
    front = _hoop_outline(rs["front"], zc, se)
    mid = _hoop_outline(rs["mid"], zc, se)
    K = r["ring"]
    centre = (0.0, zc)
    strap = ab["strap_opening"]
    x_mid = float(hoop["crown_flat_X"][1])
    cut = lod == 0
    angles, slot = None, None
    if cut:
        # the slot's rear wall is the mid station (X 1990); its front wall gets its own station
        sx0 = x_mid - float(strap["w"])
        sz0, sz1 = float(strap["Z"]) - strap["h"] / 2.0, float(strap["Z"]) + strap["h"] / 2.0
        if abs(float(strap["X"]) + strap["w"] / 2.0 - x_mid) > 0.5:
            raise ValueError("strap_opening must end at the mid station (hoop.crown_flat_X[1])")
        angles, slot = _snapped_angles(mid, K, centre, sz0, sz1)
    # rear taper, mid (X 1990) -> rear ring (X 2150): superellipse parameters follow p_mid + (p_rear - p_mid) u^2, so
    # the side profile leaves the flat crown tangentially and the plan outline curves inward (convex) all the way
    tp = hoop.get("rear_taper", {})
    RB = ctx.cache.get("rear_body")
    arc_rb = 3 if lod == 0 else (1 if lod == 1 else 0)
    # W2 (P-polish, realism r3 major): on LOD0 the rear-body loft itself carries the rear taper (rear_body._merge_top):
    # the shell stops at hoop.rear_taper.lod0_merge.X_start on a handover ring just inside that station
    merge = lod == 0 and RB is not None and getattr(RB, "merge", None) is not None and tp.get("lod0_merge") is not None
    to_cover = tp.get("to") == "engine_cover" and RB is not None and not merge
    if to_cover:
        # gate fix r3 (realism r3, major: a neck 47 mm narrower than the hoop and a notch ahead of the fin): every
        # taper ring is the radial blend of the mid ring and the engine cover's own built section at its X, so the
        # hoop converges onto the cover (G1 at X_end: smoothstep weight) instead of a buried narrow ring
        n_t = int(tp.get("stations", 10)) if lod == 0 else (5 if lod == 1 else 2)
        x_end = float(tp["X_end"])
        taper_x = [round(x_mid + (x_end - x_mid) * i / n_t, 1) for i in range(1, n_t + 1)]
    else:
        n_t = int(tp.get("stations", 10)) if lod == 0 else (4 if lod == 1 else 1)
        taper_x = [x_mid + (2150.0 - x_mid) * i / n_t for i in range(1, n_t + 1)]
    taper = []
    k_mid, k_rear = _taper_k(se)
    if not to_cover and not merge:
        for i, xt in enumerate(taper_x, start=1):
            u = i / n_t
            ring = {k: rs["mid"][k] + (rs["rear"][k] - rs["mid"][k]) * u * u for k in ("half_w", "top", "bottom")}
            ring["k"] = k_mid + (k_rear - k_mid) * u * u
            taper.append((xt, _hoop_outline(ring, zc, se)))
    shapes = [kite_r, kite_r, bez_r, front, mid] + [s for _, s in taper]
    rings2 = [polar_resample(p, K, centre, angles=angles) for p in shapes]
    if to_cover:
        H = rings2[4] - np.array(centre)
        rH = np.linalg.norm(H, axis=1)
        dirs = H / np.maximum(rH, 1e-9)[:, None]
        inset = float(tp.get("inset", 1.5))
        clip = tp.get("clip", {})
        for xt in taper_x:
            u = (xt - x_mid) / (x_end - x_mid)
            wt = u * u * (3.0 - 2.0 * u)
            C = polar_resample(_cover_outline(RB, xt, arc_rb, float(clip.get("half_y", 260.0)),
                                              float(clip.get("z_min", 640.0))), K, centre, angles=angles)
            rC = np.linalg.norm(C - np.array(centre), axis=1) - inset
            r = rC + (1.0 - wt) * (rH - rC)
            ring2 = np.array(centre) + dirs * r[:, None]
            taper.append((xt, ring2))
            rings2.append(ring2)
    lean = math.tan(math.radians(ab["inlet_face_lean_fwd_deg"]))
    x_face0 = float(ab["inlet_plane_X"])

    def x_face(z):
        return x_face0 - (z - sz) * lean

    # W1 gate fix (realism r1): the bezel's bottom lobe hung below the hoop face and poked, crumpled, out of the engine
    # cover. It now ENDS on the engine-cover deck: every bezel point is held bezel_on_deck mm above the rear body's top
    # surface at its (X, Y) (the kite itself sits wholly above the deck, engine_cover.spine.front)
    deck = ab.get("bezel_on_deck")
    if deck is not None and RB is not None:
        P = rings2[2]
        for i in range(len(P)):
            zf = RB.top_z(x_face(float(P[i, 1])) - 3.0, abs(float(P[i, 0])), arc_rb) + float(deck)
            if P[i, 1] < zf:
                P[i, 1] = zf

    # gate fix r2: the duct depth is design data (was 120): the taller kite's duct must end ahead of the strap tunnel
    xs_off = [float(ab.get("duct_depth", 120.0)), 0.0, -3.0, -float(hoop.get("front_ring_ahead_of_face", 12.0))]
    x_fixed = [x_mid] + [x for x, _ in taper]
    # gate fix r2 (realism r2: a small inlet in a thick red face): below the kite's side vertices the surround RECEDES
    # behind the inlet plane (hoop.front_ring_lower_behind_face), so the lip is the forward-most element there and the
    # lower cheeks sweep back into the engine cover; the upper rays (the crown's front edge, the structure point) and
    # the pos-3 camera band keep the front ring ahead of the face. Smoothstep in the ray angle between the two.
    lower_off = hoop.get("front_ring_lower_behind_face")
    ring_off = np.full(K, xs_off[3])
    if lower_off is not None:
        a0, a1 = (math.radians(float(v)) for v in hoop.get("front_ring_blend_deg", [-25.0, 5.0]))
        th = np.arctan2(rings2[3][:, 1] - zc, np.abs(rings2[3][:, 0]))  # -90 bottom .. +90 crown, both flanks
        u = np.clip((th - a0) / (a1 - a0), 0.0, 1.0)
        w_up = u * u * (3.0 - 2.0 * u)
        ring_off = float(lower_off) + (xs_off[3] - float(lower_off)) * w_up
    rings = []
    for i, P in enumerate(rings2):
        if i < 4:
            X = np.array([x_face(z) for z in P[:, 1]]) + (ring_off if i == 3 else xs_off[i])
        else:
            X = np.full(len(P), x_fixed[i - 4])
            if to_cover and i == len(rings2) - 1:
                # gate fix r3: the taper's last ring lies 1.5 mm inside the cover and its end cap is buried, but a flat
                # X-plane cap aft of the roll-hoop RV reads as an X-plane-parallel engine-cover surface (C3.8.2 h,
                # REG.EC.COOLING_EXIT): its buried lower part leans forward (the cap tilts ~5 deg)
                X = X - float(tp.get("end_tilt", 0.08)) * (P[:, 1].max() - P[:, 1])
        rings.append(np.stack([X, P[:, 0], P[:, 1]], axis=1))
    # rounded crown front edge: every ray's station polyline (bezel -> front ring -> mid) is filleted at the front ring
    n_f = int(hoop.get("fillet_rings", 4)) if lod == 0 else (2 if lod == 1 else 0)
    if n_f:
        # the fillet's lower tangent follows a virtual face ring (the front ring pulled a constant 46 mm in towards the
        # centre, 3 mm ahead of the inlet face) on the upper rays: following the bezel's rounded-kite outline there
        # made the fillet dip at the centreline - a shallow plan concavity above Z 935 (C12.4.2 c). The ruled band from
        # the bezel to the fillet's tangent line lies under Z 935.
        A = rings[2].copy()
        yz = rings[3][:, 1:] - np.array(centre)
        rad = np.linalg.norm(yz, axis=1)
        top = rings[3][:, 2] > 900.0
        pull_mm = float(hoop.get("fillet_face_pull", 46.0))
        pull = (rad - pull_mm) / np.maximum(rad, 1e-9)
        A_yz = np.array(centre) + yz * pull[:, None]
        # gate fix r2 (thin bezel, taller kite): the virtual face ring must stay outside the bezel on every upper ray,
        # else the ruled band bezel -> fillet folds back over the lip
        rad_b = np.linalg.norm(A[:, 1:] - np.array(centre), axis=1)
        gap = (rad - pull_mm) - rad_b
        if top.any() and float(gap[top].min()) < 3.0:
            raise ValueError(f"hoop.fillet_face_pull {pull_mm} puts the fillet's face ring {gap[top].min():.1f} mm "
                             "outside the bezel (>= 3 needed)")
        A[top, 1:] = A_yz[top]
        A[top, 0] = np.array([x_face(z) for z in A_yz[top, 1]]) - 3.0
        front_fillet = _fillet_rings(A, rings[3], rings[4], float(hoop.get("front_edge_r", 22.0)), n_f, max_frac=0.98)
        rings = rings[:3] + front_fillet + rings[4:]
    i_mid = 3 + (n_f + 1 if n_f else 1)  # index of the mid ring (X 1990) after the fillet rings
    if cut:  # station at the slot's front X, on the straight fillet-end -> mid rulings (surface unchanged)
        f3, m4 = rings[i_mid - 1], rings[i_mid]
        t = (sx0 - f3[:, 0]) / (m4[:, 0] - f3[:, 0])
        bad = (t <= 0.02) | (t >= 0.98)
        slot_rays = np.zeros(K, bool)
        for lo_, hi_ in slot.values():
            slot_rays[min(lo_, hi_):max(lo_, hi_) + 1] = True
        if (bad & slot_rays).any():
            raise ValueError("the strap slot's front station falls outside the straight crown run")
        # gate fix r2: the receding lower surround puts the fillet's end past X sx0 on some LOWER rays (far from the
        # slot): there the extra station simply halves the fillet-end -> mid ruling (the surface is unchanged)
        t = np.where(bad, 0.5, t)[:, None]
        rings.insert(i_mid, f3 + (m4 - f3) * t)
        i_mid += 1
    if merge:
        rings += _handover_rings(RB, tp, K, centre, angles, arc_rb)
        ctx.anchors["hoop_merge_fia"] = {"X_start": float(tp["lod0_merge"]["X_start"]), "X_end": float(tp["X_end"]),
                                         "handover_inset_mm": float(tp["lod0_merge"]["handover_inset"])}
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["crown"], src=NAME + ":hoop")
    if merge:  # W2: the handover ring's normals from the previous station only (the next ring is the buried cap)
        one_sided_station_normals(res.mesh, rings, len(rings) - 2, -1)
    m = res.mesh
    m.set((res.fs == 0) | (res.fs == -1), region=reg.REGION["carbon"])  # duct + filter face
    m.set(res.fs == 1, region=reg.REGION["lip"])  # bezel / lip band
    if cut:
        m = _strap_tunnel(m, res, K, slot, i_mid - 1, i_mid)
        ctx.anchors["strap_opening_fia"] = {"X": [sx0, x_mid], "Z": [sz0, sz1]}
    if lod == 0:
        ctx.anchors.setdefault("stations_fia", {})["engine_cover_airbox:hoop_rings"] = len(rings)
    out = [("body", m)]
    if merge and tp["lod0_merge"].get("structure_block"):
        # the principal roll structure behind the strap tunnel, buried in the rear-body loft that now carries the
        # hoop's taper: C12.4.2 d's Z 910 section (a 70 mm square) is a section of the STRUCTURE, which the hoop part
        # stands for; the loft's hoop zone encloses this block (tests: every corner inside the rear body)
        sb = tp["lod0_merge"]["structure_block"]
        (bx0, bx1), bh, (bz0, bz1) = sb["X"], float(sb["half_w"]), sb["Z"]
        out.append(("body", box(float(bx0), float(bx1), -bh, bh, float(bz0), float(bz1), region=reg.REGION["carbon"],
                                src=NAME + ":structure")))
    jf = hoop.get("junction_fillet")
    if lod == 0 and jf and to_cover:
        # gate fix r3 (realism r3: 'make the junction G1 with a concave fillet of at least R50'): the hoop's walls meet
        # the engine cover's shoulders along a crease; a rolling-ball fillet per X-plane between the two BUILT meshes'
        # slices, lofted along the flank (a closed crown-region strip a hair proud of both, mirrored)
        cover_md = ctx.cache.get(f"rear_body_mesh_lod{lod}")
        fil, info = junction_fillet(m, cover_md, jf, NAME + ":fillet") if cover_md is not None else (None, {})
        if fil is not None:
            out.append(("body", fil))
        ctx.anchors["hoop_junction_fillet_fia"] = info

    if lod < 2:
        # position-3 camera pods. W1 gate fix (realism r1: they protruded as glued-on capsules): flush pods whose outer
        # face follows the hoop's own side surface `proud` mm out (<= 5), their inner face `depth` mm inside it; side
        # outline R15, edges rounded. LOD1 keeps a box in the same place. Gate fix r3 (realism r3: a light-grey pocket
        # over a black pill read as eyes / stickers): style 'blister' - a body-colour teardrop blister (sharp end aft)
        # rising from the hoop's side with a small dark round lens facing forward (pos3_blister)
        p3 = d["cameras"]["pos3_pods"]
        (x0, x1), (z0, z1) = p3["X"], p3["Z"]
        proud, depth = float(p3.get("proud", 4.0)), float(p3.get("depth", 20.0))
        ring_side = _hoop_outline(rs["front"], zc, se)
        right = ring_side[ring_side[:, 0] > 0.0]
        o = np.argsort(right[:, 1])

        def hoop_y(z):
            return np.interp(z, right[o, 1], right[o, 0])

        hs = ab.get("pos3_housing")
        if lod == 0 and hs:
            pod = pos3_housing(hs, hoop_y)
        elif lod == 0 and p3.get("style") == "blister":
            pod = pos3_blister(p3, hoop_y)
        elif lod == 0:
            def pod_outline(c, _x=(x0, x1), _z=(z0, z1)):
                return np.array([(_x[0], _z[0]), (_x[1], _z[0]), (_x[1], _z[1]), (_x[0], _z[1])])
            pod = rounded_slab(pod_outline, (-depth, proud, 2),
                               lambda a, b, c: np.stack([a, hoop_y(b) + c, b], axis=1),
                               min(3.0, 0.5 * (proud + depth)), 15.0, 2, region=reg.REGION["carbon"], src="camera:pos3")
        else:
            yo = float(hoop_y(0.5 * (z0 + z1)))
            pod = box(x0, x1, yo - depth, yo + proud, z0, z1, region=reg.REGION["carbon"], src="camera:pos3")
        out.append(("body", pod.with_mirror()))
        out.append(("body", tcam(d["cameras"]["tcam"], crown, lod)))
    return out


def _handover_rings(RB, tp, K, centre, angles, arc):
    """W2: the shell's last two rings in the LOD0 merge mode - the rear body's own station at X_start (its top part:
    the hoop taper's first section with the R fillet, clipped to |Y| <= clip.half_y and closed below by a buried base)
    resampled on the shell's rays and pulled handover_inset mm towards the section centre (0.8 covers the chords across
    the concave fillet), then a cap ring cap_inset mm in, 3 mm aft and tilted (the buried end cap must not face along
    X, C3.8.2 h)."""
    mg = tp["lod0_merge"]
    xh = float(mg["X_start"])
    half_y = float(tp.get("clip", {}).get("half_y", 260.0))
    half, _f = RB.half_section(xh, arc)
    top = half[_f["inner"][1]:]
    k = int(np.argmax(top[:, 0] <= half_y))
    if k == 0 or top[0, 0] <= half_y:
        raise ValueError(f"lod0_merge: the station at X {xh} does not reach |Y| {half_y} on its side")
    a, b = top[k - 1], top[k]
    p = a + (b - a) * (a[0] - half_y) / (a[0] - b[0])
    right = np.vstack([p, top[k:]])
    right[-1, 0] = 0.0
    zb = float(p[1]) - 5.0
    left = right[:-1][::-1] * np.array([-1.0, 1.0])
    outline = np.vstack([np.array([[0.0, zb], [half_y, zb]]), right, left, np.array([[-half_y, zb]])])
    P = polar_resample(outline, K, centre, angles=angles)
    d = P - np.asarray(centre)
    r = np.linalg.norm(d, axis=1)
    dirs = d / np.maximum(r, 1e-9)[:, None]
    ring_h = np.asarray(centre) + dirs * (r - float(mg["handover_inset"]))[:, None]
    ring_c = np.asarray(centre) + dirs * (r - float(mg["cap_inset"]))[:, None]
    xc = xh + 3.0 + float(mg["cap_tilt"]) * (ring_c[:, 1].max() - ring_c[:, 1])
    return [np.stack([np.full(K, xh), ring_h[:, 0], ring_h[:, 1]], axis=1),
            np.stack([xc, ring_c[:, 0], ring_c[:, 1]], axis=1)]


def _cover_outline(RB, x, arc, half_y, z_min, step=3.0):
    """Closed (Y, Z) outline of the engine cover's BUILT top surface at X (rear_body.loft_top_curve), clipped to
    |Y| <= half_y and Z >= z_min: the target a rear-taper ring converges onto (star-shaped about the hoop centre)."""
    ys = np.arange(0.0, half_y + 1e-9, step)
    zs = np.maximum(RB.loft_top_curve(x, ys, arc), z_min)
    right = np.stack([ys, zs], axis=1)
    left = right[1:][::-1] * np.array([-1.0, 1.0])
    base = np.array([(half_y, z_min - 5.0), (-half_y, z_min - 5.0)])
    # right roof (centre -> outboard) -> the clip base -> left roof (outboard -> centre)
    return np.vstack([right, base, left])


def _pt_seg_dist(P, A, B):
    """Distance from points P (N, 2) to segments A -> B (M, 2): (N, M) distances and the closest points."""
    AB = B - A
    L2 = np.maximum((AB ** 2).sum(1), 1e-12)
    t = np.clip(((P[:, None, :] - A[None, :, :]) * AB[None, :, :]).sum(2) / L2[None, :], 0.0, 1.0)
    C = A[None, :, :] + t[:, :, None] * AB[None, :, :]
    return np.linalg.norm(P[:, None, :] - C, axis=2), C


def _inside_poly(P, poly):
    """Even-odd point-in-polygon for points P (N, 2)."""
    x, y = P[:, 0][:, None], P[:, 1][:, None]
    a, b = poly, np.roll(poly, -1, axis=0)
    cond = (a[None, :, 1] > y) != (b[None, :, 1] > y)
    xi = a[None, :, 0] + (y - a[None, :, 1]) * (b[None, :, 0] - a[None, :, 0]) / np.where(
        np.abs(b[None, :, 1] - a[None, :, 1]) < 1e-12, 1e-12, b[None, :, 1] - a[None, :, 1])
    return (np.sum(cond & (x < xi), axis=1) % 2) == 1


def _slice_x(md, x):
    """Segments (M, 2, 2) of (Y, Z) where the plane X = x cuts the mesh's triangles (fan triangulation)."""
    T, _ = md.triangles()
    P = md.v[T]
    d = P[:, :, 0] - x
    s = np.sign(d)
    cut = ~((s > 0).all(1) | (s < 0).all(1))
    P, d = P[cut], d[cut]
    segs = []
    for tri, dd in zip(P, d):
        pts = []
        for i in range(3):
            a, b = tri[i], tri[(i + 1) % 3]
            da, db = dd[i], dd[(i + 1) % 3]
            if (da > 0) != (db > 0):
                t = da / (da - db)
                q = a + (b - a) * t
                pts.append((q[1], q[2]))
        if len(pts) == 2:
            segs.append(pts)
    return np.array(segs, dtype=np.float64).reshape(-1, 2, 2)


def _envelope(segs, samples, axis):
    """Upper envelope of the segments: for every sample of the coordinate `axis` (0 = Y, 1 = Z) the max of the other
    coordinate among the segments crossing it (NaN where none does)."""
    a0, a1 = segs[:, 0, axis], segs[:, 1, axis]
    b0, b1 = segs[:, 0, 1 - axis], segs[:, 1, 1 - axis]
    lo, hi = np.minimum(a0, a1), np.maximum(a0, a1)
    out = np.full(len(samples), np.nan)
    for k, v in enumerate(samples):
        m = (lo <= v) & (hi >= v) & (hi - lo > 1e-9)
        if m.any():
            t = (v - a0[m]) / (a1[m] - a0[m])
            out[k] = float(np.max(b0[m] + (b1[m] - b0[m]) * t))
    return out


def _fillet_station(sl, R, seg, lift, ext, min_def, z_max):
    """One X-plane of the junction fillet on the station's slices sl = (zH, yH, yT, zT): the ring (lip on the wall,
    lifted arc, lip on the cover, three buried points) and its data, or None when there is no usable crease."""
    zH, yH, yT, zT = sl
    # crease: walking the wall down from the top, the first Z where it meets the cover (zH ascending: f < 0 is the
    # buried wall, f > 0 the wall above the cover)
    f = zH - np.interp(yH, yT, zT)
    idx = np.nonzero((f[1:] > 0.0) & (f[:-1] <= 0.0))[0]
    if not len(idx):
        return None
    i = int(idx[-1])
    t = -f[i] / (f[i + 1] - f[i])
    Kp = np.array([yH[i] + (yH[i + 1] - yH[i]) * t, zH[i] + (zH[i + 1] - zH[i]) * t])
    if Kp[1] > z_max:
        return None
    # the wall's offset curve (outward normal of y = H(z)) above the crease and the cover's (upward normal) outboard of
    # it: their crossing is the ball's centre
    dH = np.gradient(yH, zH)
    nW = np.stack([np.ones_like(dH), -dH], axis=1) / np.sqrt(1.0 + dH * dH)[:, None]
    Wp = np.stack([yH, zH], axis=1)
    OW = Wp + R * nW
    dT = np.gradient(zT, yT)
    nC = np.stack([-dT, np.ones_like(dT)], axis=1) / np.sqrt(1.0 + dT * dT)[:, None]
    Cp = np.stack([yT, zT], axis=1)
    OC = Cp + R * nC
    ia = np.nonzero(zH >= Kp[1] - 2.0)[0]
    ib = np.nonzero(yT >= Kp[0] - 2.0)[0]
    A, B = OW[ia], OC[ib]
    O, jw, jc = None, None, None
    q = B[:-1]
    sv = B[1:] - B[:-1]
    for a in range(len(A) - 1):
        p, r_ = A[a], A[a + 1] - A[a]
        den = r_[0] * sv[:, 1] - r_[1] * sv[:, 0]
        ok = np.abs(den) > 1e-12
        if not ok.any():
            continue
        dd = np.where(ok, den, 1.0)
        tt = ((q[:, 0] - p[0]) * sv[:, 1] - (q[:, 1] - p[1]) * sv[:, 0]) / dd
        uu = ((q[:, 0] - p[0]) * r_[1] - (q[:, 1] - p[1]) * r_[0]) / dd
        hit = np.nonzero(ok & (tt >= 0.0) & (tt <= 1.0) & (uu >= 0.0) & (uu <= 1.0))[0]
        if len(hit):
            b = int(hit[0])
            O = p + r_ * tt[b]
            jw, jc = ia[a], ib[b]
            break
    if O is None:
        return None
    TH, TC = Wp[jw], Cp[jc]
    a0, a1 = math.atan2(TH[1] - O[1], TH[0] - O[0]), math.atan2(TC[1] - O[1], TC[0] - O[0])
    da = (a1 - a0 + math.pi) % (2.0 * math.pi) - math.pi
    if abs(da) < min_def or TH[1] > z_max:
        return None
    Rl = R - lift
    arc_pts = [O + Rl * np.array([math.cos(a0 + da * k / seg), math.sin(a0 + da * k / seg)]) for k in range(seg + 1)]
    # the lips: `ext` mm on along the wall (up) and along the cover (outboard), `lift` proud of each
    zw = TH[1] + ext
    wall_ext = np.array([np.interp(zw, zH, yH) + lift, zw])
    yc = TC[0] + ext
    cov_ext = np.array([yc, np.interp(yc, yT, zT) + lift])
    buried = [np.array([cov_ext[0], cov_ext[1] - lift - 3.0]), Kp - np.array([3.0, 3.0]),
              np.array([wall_ext[0] - lift - 3.0, wall_ext[1]])]
    return np.array([wall_ext] + arc_pts + [cov_ext] + buried), Kp, abs(da)


def junction_fillet(hoop_md, cover_md, fc, src):
    """Rolling-ball fillet between the hoop's flank and the engine cover (gate fix r3, realism r3 'G1, R >= 50').

    Per X station (fc['X'] range; fc['step'], fc['step_front'] ahead of fc['dense_to_X']) both BUILT meshes are sliced
    by the plane X = x: the hoop's right wall y = H(z) (outer envelope) and the cover's top z = T(y) (upper envelope),
    so the fillet lies on the meshes themselves, not on analytic sections. The crease K is where the wall, walked down,
    meets the cover; the ball's centre O is where the wall's and the cover's R-offset curves cross. The strip is lifted
    fc['lift'] mm off both surfaces (arc radius R - lift about O) and runs fc['ext'] mm on along each (still lifted), so
    its edges are hairline lips, never a tangent-grazing intersection; three points buried in the union close each
    ring. R ramps in from fc['r_front'] over fc['ramp_mm'] and fades out over the run's last fc['fade_n'] stations
    (to fc['r_end']), so neither end is a blunt cap; the run ends at the first station without a crease, with a
    deflection under fc['min_deflection_deg'] or above fc['max_Z']. Returns (mirrored mesh or None, info)."""
    x0, x1 = (float(v) for v in fc["X"])
    seg = int(fc["seg"])
    r_full, r0, ramp = float(fc["r"]), float(fc["r_front"]), float(fc["ramp_mm"])
    r_end, fade_n = float(fc.get("r_end", r0)), int(fc.get("fade_n", 0))
    lift, ext = float(fc.get("lift", 1.0)), float(fc.get("ext", 6.0))
    min_def = math.radians(float(fc["min_deflection_deg"]))
    z_max = float(fc["max_Z"])
    xs, x = [], x0
    while x <= x1 + 1e-6:
        xs.append(x)
        x += float(fc.get("step_front", fc["step"])) if x < float(fc.get("dense_to_X", x0)) else float(fc["step"])
    zs = np.arange(640.0, 900.0 + 1e-9, 1.0)
    ys = np.arange(0.0, 330.0 + 1e-9, 1.0)

    def r_front(x):
        u = min(max((x - x0) / ramp, 0.0), 1.0)
        return r0 + (r_full - r0) * u * u * (3.0 - 2.0 * u)

    # pass 1: slices and the valid run at the design radius
    run = []
    for x in xs:
        hs = _slice_x(hoop_md, x)
        cs = _slice_x(cover_md, x)
        if not len(hs) or not len(cs):
            break
        hs = hs[(hs[:, :, 0] > 0.0).all(1)]  # the right flank
        H = _envelope(hs, zs, 1)  # outer half-width of the hoop at each Z
        T = _envelope(cs[(cs[:, :, 0] >= 0.0).all(1)], ys, 0)  # cover top Z at each |Y|
        okH, okT = ~np.isnan(H), ~np.isnan(T)
        if okH.sum() < 10 or okT.sum() < 10:
            break
        sl = (zs[okH], H[okH], ys[okT], T[okT])
        if _fillet_station(sl, r_front(x), seg, lift, ext, min_def, z_max) is None:
            break
        run.append((x, sl))
    # pass 2: the rings, with the radius faded out over the run's last stations
    rings, info = [], {"X": [], "R": [], "deflection_deg": [], "crease_YZ": []}
    n = len(run)
    for k, (x, sl) in enumerate(run):
        R = r_front(x)
        if fade_n and n - 1 - k < fade_n:
            u = (n - 1 - k) / float(fade_n)
            R = r_end + (R - r_end) * u * u * (3.0 - 2.0 * u)
        got = _fillet_station(sl, R, seg, lift, ext, 0.0, z_max)
        if got is None:
            continue
        ring, Kp, dab = got
        rings.append(np.stack([np.full(len(ring), float(x)), ring[:, 0], ring[:, 1]], axis=1))
        info["X"].append(round(float(x), 1))
        info["R"].append(round(R, 1))
        info["deflection_deg"].append(round(math.degrees(dab), 1))
        info["crease_YZ"].append([round(float(Kp[0]), 1), round(float(Kp[1]), 1)])
    if len(rings) < 2:
        return None, info
    # the end caps must not be X-plane parallel (C3.8.2 h, REG.EC.COOLING_EXIT): the first / last ring's points step
    # progressively ahead / aft (0 -> 3 mm round the ring), so no cap triangle faces along X; the fillet there is tiny
    ramp_x = 3.0 * np.arange(len(rings[0])) / (len(rings[0]) - 1)
    rings[0][:, 0] -= ramp_x
    rings[-1][:, 0] += ramp_x
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["crown"], src=src)
    return res.mesh.with_mirror(), info


def pos3_housing(hs, hoop_y):
    """W2 (P-polish, realism r3 minor 'position-3 camera pods as housings'): a camera HOUSING standing proud of the
    hoop's right flank (mirrored by the caller) - a slab whose side outline is a rounded rectangle tapering to a
    shorter tail (corner_r), whose outer face follows the hoop's side `proud` mm out and whose inner face lies `depth`
    mm inside it (the C8.16 inner face), every outer edge rounded edge_r; body colour (crown), with a dark round lens
    (tcam, lens_r) standing lens_proud mm out of its flat front face. Unlike the r3 blister (a bump growing out of the
    surface) it reads as a mounted component with its own edges."""
    x0, L = float(hs["front_X"]), float(hs["len"])
    z0, z1 = (float(v) for v in hs["Z"])
    zc = 0.5 * (z0 + z1)
    th, tf = float(hs["tail_h"]), float(hs["tail_from"])
    x1, xt = x0 + L, x0 + L * tf
    outline = np.array([(x0, z0), (xt, z0), (x1, zc - 0.5 * th), (x1, zc + 0.5 * th), (xt, z1), (x0, z1)])
    proud, depth = float(hs["proud"]), float(hs["depth"])
    body = rounded_slab(lambda c: outline, (-depth, proud, int(hs["edge_segs"])),
                        lambda a, b, c: np.stack([a, hoop_y(b) + c, b], axis=1), float(hs["edge_r"]),
                        float(hs["corner_r"]), int(hs["corner_segs"]), region=reg.REGION["crown"], src="camera:pos3")
    lr = float(hs["lens_r"])
    y_l = float(hoop_y(zc)) + 0.5 * proud
    xl = x0 - float(hs["lens_proud"])
    lens = lathe([(0.0, 0.0), (0.0, lr), (14.0, lr), (14.0, 0.0)], int(hs.get("lens_seg", 10)),
                 lambda a, r, ang: np.stack([xl + a, y_l + r * np.cos(ang), zc + r * np.sin(ang)], axis=1),
                 region=reg.REGION["tcam"], src="camera:pos3")
    return MeshData.merge([body, lens])


def pos3_blister(p3, hoop_y):
    """Position-3 camera housing as a body-colour teardrop blister (gate fix r3, realism r3 minor) on the hoop's right
    flank, mirrored by the caller: side outline = a nose circle of radius (Z1 - Z0) / 2 at X0 and two tangents to the
    sharp tail at (X1, Zc); the dome rises bulge * sqrt(1 - s^2) above the hoop side (s = outline scale about a focus
    8 mm behind the nose circle's centre); its base lies `depth` inside the hoop (the C8.16 inner face). A dark round
    lens (region tcam, radius lens_r) faces forward from the dome's front slope."""
    (x0, x1), (z0, z1) = (float(v) for v in p3["X"]), (float(v) for v in p3["Z"])
    zc, rz = 0.5 * (z0 + z1), 0.5 * (z1 - z0)
    h, depth, n = float(p3["bulge"]), float(p3["depth"]), int(p3.get("outline_pts", 16))
    xn = x0 + rz
    L = x1 - xn
    beta = math.acos(rz / L)
    dense = [(x1, zc)]
    for k in range(1, 20):
        a = beta + (2.0 * math.pi - 2.0 * beta) * k / 20.0
        dense.append((xn + rz * math.cos(a), zc + rz * math.sin(a)))
    dense = np.array(dense + [(xn + rz * math.cos(-beta), zc + rz * math.sin(-beta))])
    # resample the closed outline to n points by arc length, the tail point first
    loop = np.vstack([dense, dense[:1]])
    seglen = np.linalg.norm(np.diff(loop, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seglen)])
    tt = np.linspace(0.0, cum[-1], n, endpoint=False)
    O2 = np.stack([np.interp(tt, cum, loop[:, 0]), np.interp(tt, cum, loop[:, 1])], axis=1)
    F = np.array([xn + 8.0, zc])
    rings = []
    y_base = np.array([hoop_y(z) for z in O2[:, 1]]) - depth
    rings.append(np.stack([O2[:, 0], y_base, O2[:, 1]], axis=1))
    for sc in (1.0, 0.8, 0.55, 0.3, 0.08):
        Q = F + (O2 - F) * sc
        lift = h * math.sqrt(max(1.0 - sc * sc, 0.0)) - (0.6 if sc >= 1.0 else 0.0)
        rings.append(np.stack([Q[:, 0], np.array([hoop_y(z) for z in Q[:, 1]]) + lift, Q[:, 1]], axis=1))
    body = loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["crown"], src="camera:pos3").mesh
    # the lens: its front face 2 mm ahead of the dome's front slope at 45 % of the bulge (s = 0.893 on the axis)
    lr = float(p3.get("lens_r", 6.5))
    y_l = float(hoop_y(zc)) + 0.45 * h
    x_l = F[0] - 0.893 * (F[0] - x0) - 2.0
    lens = lathe([(0.0, 0.0), (0.0, lr), (18.0, lr), (18.0, 0.0)], int(p3.get("lens_seg", 8)),
                 lambda a, r, ang: np.stack([x_l + a, y_l + r * np.cos(ang), zc + r * np.sin(ang)], axis=1),
                 region=reg.REGION["tcam"], src="camera:pos3")
    return MeshData.merge([body, lens])


def _aerofoil_xy(chord, thick, n):
    """Closed symmetric aerofoil outline (chordwise u from 0 at the LE to chord, thickness v), NACA-00xx half-thickness;
    the leading and trailing points lie exactly on v = 0 (the parts built from it are centred on Y 0 and must stay
    mirror-symmetric to 0.5 mm, MESH.body.SYMMETRY). CCW, starting at the LE."""
    t = thick / chord
    xs = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, n)))
    yt = 5.0 * t * (0.2969 * np.sqrt(xs) - 0.1260 * xs - 0.3516 * xs ** 2 + 0.2843 * xs ** 3 - 0.1036 * xs ** 4)
    inner = slice(1, n - 1)
    lower = np.stack([xs[inner] * chord, -yt[inner] * chord], axis=1)
    upper = np.stack([xs[inner][::-1] * chord, yt[inner][::-1] * chord], axis=1)
    return np.vstack([[(0.0, 0.0)], lower, [(chord, 0.0)], upper])


def tcam(tc, crown, lod):
    """Position-4 T-camera (W1 gate fix, realism r1: the wedge box with three identical vertical blades read as a comb):
    a low aerofoil T pod - a streamlined stem rising `stem_h` over the crown and a horizontal aerofoil bar of span `w`
    on it - plus ONE raked fin antenna behind the bar. LOD1: the bar and the stem as boxes, no antenna."""
    x0 = float(tc["X"][0])
    ch, span = float(tc["chord"]), float(tc["w"])
    sh, bar_t = float(tc["stem_h"]), float(tc["bar_thick"])
    z_bar = crown + sh
    parts = []
    if lod == 0:
        n = 7
        stem2 = _aerofoil_xy(ch * 0.85, float(tc["stem_thick"]), n)
        stem = extrude(stem2 + np.array([x0 + 0.1 * ch, 0.0]), crown - 20.0, z_bar,
                       lambda a, b, c: np.stack([a, b, c], axis=1), region=reg.REGION["tcam"], src="camera:tcam")
        parts.append(stem)
        bar2 = _aerofoil_xy(ch, bar_t, n)
        bar2 = bar2 + np.array([x0, z_bar + 0.5 * bar_t])
        # the bar in the (X, Z) plane, extruded across Y; its tips taper to rounded ends (three sections)
        rings = []
        for yy, sc in ((-0.5 * span, 0.6), (-0.5 * span + 10.0, 1.0), (0.5 * span - 10.0, 1.0), (0.5 * span, 0.6)):
            c2 = np.array([x0 + 0.5 * ch, z_bar + 0.5 * bar_t])
            P = c2 + (bar2 - c2) * np.array([sc, sc])
            rings.append(np.stack([P[:, 0], np.full(len(P), yy), P[:, 1]], axis=1))
        from ..loft import loft as _loft
        parts.append(_loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["tcam"],
                           src="camera:tcam").mesh)
        an = tc["antenna"]
        rake = math.radians(float(an["rake_deg"]))
        h, c_root, c_tip, th = float(an["h"]), float(an["chord_root"]), float(an["chord_tip"]), float(an["thick"])
        xa = x0 + float(an["root_X_from_front"])
        rings = []
        for k, (zz, cc) in enumerate(((z_bar - 5.0, c_root), (z_bar + bar_t + 0.5 * h, 0.5 * (c_root + c_tip)),
                                      (z_bar + bar_t + h, c_tip))):
            dz = zz - (z_bar + bar_t)
            P = _aerofoil_xy(cc, th, 7)
            rings.append(np.stack([P[:, 0] + xa + max(dz, 0.0) * math.tan(rake), P[:, 1], np.full(len(P), zz)], axis=1))
        parts.append(_loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["tcam"],
                           src="camera:tcam").mesh)
    else:
        parts.append(box(x0 + 0.1 * ch, x0 + 0.95 * ch, -0.5 * float(tc["stem_thick"]), 0.5 * float(tc["stem_thick"]),
                         crown - 20.0, z_bar, region=reg.REGION["tcam"], src="camera:tcam"))
        parts.append(box(x0, x0 + ch, -0.5 * span, 0.5 * span, z_bar, z_bar + bar_t, region=reg.REGION["tcam"],
                         src="camera:tcam"))
    return MeshData.merge(parts)


def _y_at(outline, z):
    """Largest Y where the closed (Y, Z) outline crosses the level Z = z (the right-hand flank)."""
    P = np.asarray(outline, dtype=np.float64)
    best = None
    for i in range(len(P)):
        a, b = P[i], P[(i + 1) % len(P)]
        if (a[1] - z) * (b[1] - z) <= 0.0 and a[1] != b[1]:
            y = a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            best = y if best is None else max(best, y)
    if best is None:
        raise ValueError(f"hoop outline does not reach Z {z}")
    return best


def _snapped_angles(outline, K, centre, z_lo, z_hi):
    """Even polar angles with the four rays nearest the slot's flank corners moved onto them: right flank at z_lo /
    z_hi, and the mirror angles on the left. Returns (angles, ring indices {R: (lo, hi), L: (hi, lo)})."""
    ang = [-math.pi / 2 + 2 * math.pi * i / K for i in range(K)]
    idx = {}
    for key, z in (("lo", z_lo), ("hi", z_hi)):
        th = math.atan2(z - centre[1], _y_at(outline, z) - centre[0])
        for side, a in (("R", th), ("L", math.pi - th)):
            i = int(round((a + math.pi / 2) * K / (2 * math.pi))) % K
            idx[side + key] = i
            ang[i] = a
    iR0, iR1, iL1, iL0 = idx["Rlo"], idx["Rhi"], idx["Lhi"], idx["Llo"]
    if not (iR0 < iR1 and iL1 < iL0 and len({iR0, iR1, iL1, iL0}) == 4):
        raise ValueError(f"strap slot rays collide at K={K}: {idx}")
    if any(ang[i] >= ang[i + 1] for i in range(K - 1)):
        raise ValueError("snapped strap rays are out of order; use a finer hoop ring")
    return ang, {"R": (iR0, iR1), "L": (iL1, iL0)}


def _superellipse(ring, zc, n, samples=720):
    """Closed (Y, Z) outline |y / a|^n + |(z - zc) / b|^n = 1 with b = top - zc above the centre and zc - bottom below
    (smooth: for n > 2 both halves meet at the sides with zero curvature), CCW from the bottom."""
    a = float(ring["half_w"])
    bt, bb = float(ring["top"]) - zc, zc - float(ring["bottom"])
    t = -0.5 * math.pi + 2.0 * math.pi * np.arange(samples) / samples
    c, s = np.cos(t), np.sin(t)
    y = a * np.sign(c) * np.abs(c) ** (2.0 / n)
    z = np.where(s >= 0.0, bt, bb) * np.sign(s) * np.abs(s) ** (2.0 / n)
    return np.stack([y, zc + z], axis=1)


def _taper_k(se):
    """(k at the front / mid rings, k at the rear ring) of a tapered hoop section; (0, 0) for a plain superellipse."""
    if se.get("type") != "tapered":
        return 0.0, 0.0
    tp = se["taper"]
    return float(tp["k"]), float(tp.get("k_rear", tp["k"]))


def _hoop_outline(ring, zc, se, samples=720):
    """Closed (Y, Z) hoop outline, CCW from the bottom. section.type 'superellipse': one superellipse of exponent n (W0-D
    .. W1 gate fix r1). 'tapered' (W1 gate fix r2, realism r2: the r1 hoop was as wide at the crown as at the middle - a
    mailbox): the same n-superellipse below the centre Z; above it y = half_w sqrt(1 - u^p) (1 - k u^m) with u = (z - zc) /
    (top - zc) - a vertical tangent at the side (G1 with the lower half), concave in u (a convex outline) and a round
    crown of radius half_w^2 p (1 - k)^2 / (2 (top - zc)). `ring` may carry its own k (the rear taper blends it)."""
    if se.get("type") != "tapered":
        return _superellipse(ring, zc, float(se["n"]), samples)
    # gate fix r3 (realism r3: the n 3 lower half undercut the hoop - 130 wide at Z 680 under 158 at Z 850): n_lower
    # (12) makes the lower half a vertical wall at the half-width running down into the engine cover
    n = float(se.get("n_lower", se["n"]))
    tp = se["taper"]
    p, m = float(tp["p"]), float(tp["m"])
    k = float(ring.get("k", tp["k"]))
    a = float(ring["half_w"])
    bt, bb = float(ring["top"]) - zc, zc - float(ring["bottom"])
    q = samples // 4
    # lower right quarter: bottom -> side (superellipse, t from -90 to 0 deg)
    t = -0.5 * math.pi + 0.5 * math.pi * np.arange(q) / q
    c, s = np.cos(t), np.sin(t)
    lower = np.stack([a * np.abs(c) ** (2.0 / n), zc - bb * np.abs(s) ** (2.0 / n)], axis=1)
    # upper right quarter: side -> crown; u = 1 - (1 - w)^2 spaces the points evenly round the sqrt-shaped crown
    w = np.arange(q) / q
    u = 1.0 - (1.0 - w) ** 2
    g = np.sqrt(np.clip(1.0 - u ** p, 0.0, None)) * (1.0 - k * u ** m)
    upper = np.stack([a * g, zc + bt * u], axis=1)
    right = np.vstack([lower, upper])  # bottom centre .. just before the crown point
    left = right[1:][::-1] * np.array([-1.0, 1.0])  # crown .. just after the bottom centre, mirrored
    return np.vstack([right, [(0.0, zc + bt)], left])


def _fillet_rings(A, B, C, radius, m, max_frac=0.9, t_min=3.0):
    """Per ray j, round the station polyline A[j] -> B[j] -> C[j] at B with a circular arc of `radius` (tangent length
    capped at max_frac of either edge, and at least t_min so nearly straight rays still get distinct rings). Returns
    m + 1 rings replacing B (from the tangent point on BA to the one on BC)."""
    K = len(B)
    out = np.zeros((m + 1, K, 3))
    for j in range(K):
        a, b, c = A[j], B[j], C[j]
        u1, u2 = a - b, c - b
        l1, l2 = float(np.linalg.norm(u1)), float(np.linalg.norm(u2))
        u1, u2 = u1 / l1, u2 / l2
        inner = math.acos(float(np.clip(np.dot(u1, u2), -1.0, 1.0)))  # interior angle at B
        cap = max_frac * min(l1, l2)
        t = radius / math.tan(0.5 * inner) if inner < math.radians(179.0) else 0.0
        t = min(max(t, min(t_min, cap)), cap)
        T1, T2 = b + u1 * t, b + u2 * t
        if inner > math.radians(179.0):
            for k in range(m + 1):
                out[k, j] = T1 + (T2 - T1) * (k / m)
            continue
        bis = (u1 + u2) / np.linalg.norm(u1 + u2)
        r = t * math.tan(0.5 * inner)
        ctr = b + bis * (r / math.sin(0.5 * inner))
        v1, v2 = T1 - ctr, T2 - ctr
        om = math.acos(float(np.clip(np.dot(v1, v2) / (np.linalg.norm(v1) * np.linalg.norm(v2)), -1.0, 1.0)))
        for k in range(m + 1):
            f = k / m
            if om < 1e-9:
                out[k, j] = T1 + (T2 - T1) * f
            else:
                out[k, j] = ctr + (math.sin((1 - f) * om) * v1 + math.sin(f * om) * v2) / math.sin(om)
    return list(out)


def _strap_tunnel(m, res, K, slot, s_front, s_rear):
    """Replace the flank quads between the slot's front station and the mid station (the slot's rear wall) by the
    tunnel."""
    (r0, r1), (l1, l0) = slot["R"], slot["L"]

    def v(s, j):
        return s * K + j

    hole = (res.fs == s_front) & (((res.fj >= r0) & (res.fj < r1)) | ((res.fj >= l1) & (res.fj < l0)))
    out = m.keep_faces(~hole)
    right = list(range(r0, r1 + 1))
    left = list(range(l1, l0 + 1))
    front_ring = [v(s_front, j) for j in right] + [v(s_front, j) for j in left]  # CCW in (Y, Z): normal +X
    rear_ring = [v(s_rear, j) for j in right] + [v(s_rear, j) for j in left]
    walls = [
        cap_faces(front_ring, out.v[front_ring]),
        [tuple(reversed(f)) for f in cap_faces(rear_ring, out.v[rear_ring])],
        [(v(s_front, r1), v(s_rear, r1), v(s_rear, l1), v(s_front, l1))],  # ceiling, normal -Z
        [(v(s_front, r0), v(s_front, l0), v(s_rear, l0), v(s_rear, r0))],  # floor, normal +Z
    ]
    # the loft may have been flipped to face outward: match every wall to the winding of the faces around the hole
    directed = {(f[k], f[(k + 1) % len(f)]) for f in out.faces for k in range(len(f))}
    faces = []
    for wall in walls:
        clash = any((f[k], f[(k + 1) % len(f)]) in directed for f in wall for k in range(len(f)))
        faces.extend([tuple(reversed(f)) for f in wall] if clash else wall)
    out.add_faces(faces, region=reg.REGION["carbon"], src=NAME + ":hoop")
    return out
