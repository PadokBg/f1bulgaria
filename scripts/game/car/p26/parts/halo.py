"""Halo hoop + fairing (`halo`), centre pillar (`halo_pillar`), front plinth (LOD0: `halo_pillar`, LOD1 / LOD2: `body`;
part tag halo:plinth) and the rear-mount blocks (body, CHASSIS: part tag cockpit:halo_mount).

Car wave 5 (errata E35): the LOD0 plinth boot is emitted into `halo_pillar` with the pillar it grows out of, so the
game's 'hidden' halo column (it hides the whole node) leaves bare nose skin instead of a 3 cm stump; the nose skin
under it is the nose_chassis loft, whole (the boot was always a separate closed shell sitting on it). LOD1 / LOD2 merge
`halo_pillar` into their body anyway, so their plinth stays in `body`.

Estimated from the FIA 8869 drawing (+-5%); design A (lead decision D1): tube centreline top Z 853, outer top 879.
The hoop centreline (JSON, left side) plus the rear leg (a bend of radius rear_leg.bend_r down to rear_leg.end_pitch_deg,
sampled into the control polygon) is mirrored into one path from the right leg round the front to the left leg,
PCHIP-smoothed and swept (rotation-minimising frames seeded with +Z).

Rear mounts (D1, C12.4.3: the rearward mounting faces lie on Z = 695): past the bend the tube runs straight along its
end tangent and is CUT by the plane Z = rear_mount_face_Z - the last ring is the previous one moved along the tangent
onto the plane, so the leg ends on one flat face at Z 695 (a ladder cap), inside the tub rim. The block below that
face is chassis, not halo: a rounded pad tagged cockpit:halo_mount (node body, prow region), wholly ahead of XC (the
Mid Chassis must stay under Z 680 aft of XC). LOD0 section: the faceted fairing (flat crown, two 20 deg chamfers,
R4 / R6 / R18 corners: convex R >= 2, C3.13 fairing b); LOD1 / LOD2: the W0 rounded rectangle / box.
The pillar is a 22 x 48 streamwise teardrop from the front fixing to the junction.

Step 5 (errata E40, plan D2): the LOD0 hoop (+ fairing, feet) and the pillar carry region `halo` (registry: the lower
band's colour in every livery, a gloss lacquer finish); the faces that look down (body-frame normal y < -0.3) or into
the cockpit (towards the design eye within 60 deg, from ahead of the eye: E40 fix) take the satin flag, as real halos
keep their inner faces dark. The plinth boot and the position-1 pod stay chassis (prow), and LOD1 / LOD2 keep the whole
halo in prow.
"""
import math

import numpy as np

from .. import registry as reg
from ..loft import loft
from ..mesh import MeshData, box, extrude, rounded_slab
from ..section import ellipse, rounded_chain, rounded_rect, symmetric_airfoil, teardrop_ring
from ..sweep import resample_path, rmf, straight_path, sweep

NAME = "halo"

# Halo lacquer (E40): satin where the body-frame normal looks down past this y, or at the design eye within this cosine
LACQUER_SATIN_DOWN_Y = -0.3
LACQUER_SATIN_EYE_COS = 0.5


def leg_points(d):
    """The rear leg's control points (left side, Y < 0) after the last hoop centreline point: an arc of radius bend_r in
    the leg's vertical plane from the incoming pitch down to end_pitch_deg; Y eases from the last point's Y to foot_Y."""
    hc = d["hoop_centreline"]
    leg = d.get("rear_leg")
    if not leg:
        return []
    (xa, ya, za), (xb, yb, zb) = hc[-2], hc[-1]
    phi0 = math.atan2(za - zb, xb - xa)  # incoming descent angle (positive = going down rearward)
    phi1 = math.radians(leg["end_pitch_deg"])
    R = float(leg["bend_r"])
    n = int(leg["arc_samples"])
    cx, cz = xb - R * math.sin(phi0), zb - R * math.cos(phi0)  # bend centre (below-behind the start)
    pts = []
    for k in range(1, n + 1):
        phi = phi0 + (phi1 - phi0) * k / n
        t = k / n
        pts.append((cx + R * math.sin(phi), yb + (float(leg["foot_Y"]) - yb) * t, cz + R * math.cos(phi)))
    return pts


def centreline_half(d, n_path):
    """Front centre -> left rear leg (FIA, Y <= 0), resampled to n_path // 2 + 1 points."""
    left = [tuple(p) for p in d["hoop_centreline"]] + leg_points(d)
    right = [(x, -y, z) for (x, y, z) in reversed(left[1:])]
    ctrl = np.array(right + left, dtype=np.float64)
    h = n_path // 2
    full = resample_path(ctrl, 2 * h + 1)  # symmetric; sample h is the front centre (PCHIP slope 0 there)
    return full[h:]


def end_tangent(d):
    """The leg's end tangent from a dense resample of the same control polygon: every LOD cuts its foot along the same
    direction (a coarse LOD's last segment is far flatter than the leg's end, which stretched its foot past XC)."""
    dense = centreline_half(d, 800)
    t = dense[-1] - dense[-2]
    return t / np.linalg.norm(t)


def tube_section(d, lod, seg):
    """(K, 2) section in (a = RMF normal ~ up, b = binormal ~ lateral)."""
    ts = d["tube_section"]
    fs = d.get("fairing_section_lod0")
    if lod == 0 and fs:
        h, w = float(ts["h"]), float(ts["w"])
        c = float(fs["crown_w"]) / 2.0
        a_s = h / 2.0 - (w / 2.0 - c) * math.tan(math.radians(fs["chamfer_deg"]))
        pts = [(-h / 2, -w / 2), (-h / 2, w / 2), (a_s, w / 2), (h / 2, c), (h / 2, -c), (a_s, -w / 2)]
        rb, rs, rc = float(fs["r_bottom"]), float(fs["r_side"]), float(fs["r_crown"])
        sb, ss, sc = fs["segs"]
        ring, _ = rounded_chain(np.array(pts), [rb, rb, rs, rc, rc, rs], [sb, sb, ss, sc, sc, ss], closed=True)
        return ring
    return rounded_rect(ts["h"], ts["w"], 18.0 if seg > 0 else 0.0, seg)


def build(ctx, lod):
    d = ctx.spec.d["halo"]
    r = reg.res(NAME, lod)
    out = []
    n_path = int(d.get("path_lod0", r["path"])) if lod == 0 else r["path"]
    half = centreline_half(d, n_path)
    sec = tube_section(d, lod, r["sec_seg"])
    mz = float(d["rear_mount_face_Z"])
    hoop, foot = swept_tube(half, sec, mz, append_cut=(lod == 0), t_end=end_tangent(d))
    foot["tangent"] = [float(v) for v in end_tangent(d)]
    if lod == 0:
        lacquer(ctx, hoop)
    out.append(("halo", hoop))

    # pillar: teardrop 22 wide x 48 deep, streamwise, from the front fixing to the junction
    pl = d["pillar"]
    p0, p1 = np.array(pl["from"], dtype=np.float64), np.array(pl["to"], dtype=np.float64)
    if lod == 0:
        # W0-D (C3.13 fairing b: no convex radius under 2 mm): a two-circle teardrop, R11 nose and R3 tail (the NACA
        # teardrop's 1.5 mm open trailing edge had two sharp corners). W2 gate fix r1 (realism r1, major: the pillar read
        # as a plain round tube): design pillar.section_lod0 - a longer, flatter aerofoil teardrop (chord 62, 20 wide,
        # R2.5 tail: still >= 2 mm everywhere)
        tear = pillar_section_lod0(pl)
    else:
        tear = symmetric_airfoil(48.0, 22.0, 8)  # (chordwise, lateral); LE at -24
    apex = int(np.argmin(tear[:, 0]))  # the leading-edge point (ladder-cap apex)
    # RMF normal seeded with -X: the chordwise axis points forward-down, perpendicular to the pillar
    pillar_path = straight_path(p0 - (p1 - p0) * 0.12, p1, 6 if lod == 0 else 2)
    pillar = sweep(pillar_path, np.stack([-tear[:, 0], tear[:, 1]], axis=1), up=(-1.0, 0.0, 0.0),
                   apex=apex, region=reg.REGION["prow"], src=NAME + ":pillar")
    if lod == 0 and pl.get("section_lod0"):
        # W2 gate fix r1: REG.HALO wants the pillar's Z-plane cut at the fixing height centred on the fixing axis (+-1 mm):
        # the mean of the cut's points (the validator's measure: one per crossed triangle edge, quads split 0-2 as
        # Blender does) - measured here and the section shifted once along its chord to put it on X = front_fixing
        fx_, _, fz_ = (float(v) for v in d["front_fixing"])
        mean_x = _cut_mean_x(pillar, fz_)
        if mean_x is not None and abs(mean_x - fx_) > 0.05:
            ax_z = abs(float((p1 - p0)[2] / np.linalg.norm(p1 - p0)))
            tear = tear + np.array([(fx_ - mean_x) * ax_z, 0.0])
            pillar = sweep(pillar_path, np.stack([-tear[:, 0], tear[:, 1]], axis=1), up=(-1.0, 0.0, 0.0),
                           apex=apex, region=reg.REGION["prow"], src=NAME + ":pillar")
    if lod == 0:
        lacquer(ctx, pillar)
    out.append(("halo_pillar", pillar))

    if lod < 2:
        # 22 mm faceted plinth under the front fixing (chassis top is 638 there)
        fx, _, fz = d["front_fixing"]
        pb = d.get("plinth_boot") if lod == 0 else None
        if pb:
            plinth = plinth_boot(d, pb, tear)
        else:
            octo = ellipse(34.0, 26.0, 8, phase=np.pi / 8)
            plinth = extrude(octo, 620.0, fz, lambda a, b, c: np.stack([fx + a, b, c], axis=1),
                             region=reg.REGION["prow"], src=NAME + ":plinth")
        if lod == 0:
            # wave 5 (E35): the plinth goes with the pillar (one node the 'hidden' halo column takes away whole), the
            # rear mount blocks stay chassis in `body`
            out.append(("halo_pillar", plinth))
            out.append(("body", mount_block(d, foot, lod).with_mirror()))
        else:
            out.append(("body", MeshData.merge([plinth, mount_block(d, foot, lod).with_mirror()])))
    if lod == 0:  # the LOD0 foot is the one the extras describe (the LODs are built after it and would overwrite it)
        ctx.anchors["halo"] = {"foot": list(map(float, d["front_fixing"])), "junction": list(map(float, pl["to"])),
                               "rear_mount": [round(float(v), 3) for v in foot["centre"]],
                               "rear_mount_face_Z": mz, "rear_foot_X": [round(foot["x0"], 3), round(foot["x1"], 3)]}
    return out


def lacquer(ctx, md):
    """Step 5 (errata E40, plan D2): region `halo` on every face of `md` (the LOD0 hoop or pillar; it replaces the
    lower band they carried, so the colour stays), and the satin flag on the faces whose body-frame normal points down
    (y < LACQUER_SATIN_DOWN_Y; the rake turns FIA Z into body y) or into the cockpit: the face looks at the design eye
    within acos(LACQUER_SATIN_EYE_COS) from AHEAD of it (its centroid forward of the eye in the body frame, rake-pose x
    smaller). The anti-glare rule is for what the driver looks at; the rear hoop above and behind the head also faces
    the eye but only TV and chase cameras see it, so it stays gloss (step 5 review of E40). In place; returns the satin
    mask."""
    n, c, _ = md.unit_normals()
    body_y = ctx.frame.rake_dir(n)[:, 2]
    eye = np.asarray(ctx.spec.d["cockpit"]["helmet"]["eye"], dtype=np.float64)
    to_eye = eye[None, :] - c
    to_eye /= np.maximum(np.linalg.norm(to_eye, axis=1), 1e-9)[:, None]
    ahead = ctx.frame.rake(c)[:, 0] < ctx.frame.rake(eye[None, :])[0, 0]
    satin = (body_y < LACQUER_SATIN_DOWN_Y) | (ahead & ((n * to_eye).sum(axis=1) > LACQUER_SATIN_EYE_COS))
    md.set(None, region=reg.REGION["halo"])
    md.set(satin, flag=reg.FLAG["satin"])
    return satin


def swept_tube(half_path, sec, cut_z, append_cut=True, t_end=None):
    """sweep_mirrored with the rear-mount cut: rings along the half path (front centre -> left leg), then the cut ring
    (the last ring moved along the end tangent onto Z = cut_z) appended (LOD0) or replacing the last ring (LOD1/2, so
    the triangle count does not grow); mirrored for the right leg. Returns (mesh, left foot footprint info)."""
    X = np.asarray(half_path, dtype=np.float64).copy()
    X[0, 1] = 0.0
    T, R, S = rmf(X, (0.0, 0.0, 1.0), t0=(0.0, -1.0, 0.0))
    sec = np.asarray(sec, dtype=np.float64)
    rings = [X[i] + sec[:, :1] * R[i] + sec[:, 1:2] * S[i] for i in range(len(X))]
    rings[0][:, 1] = 0.0
    if t_end is None:
        t_end = X[-1] - X[-2]
    t_end = np.asarray(t_end, dtype=np.float64) / np.linalg.norm(t_end)
    if t_end[2] >= -0.2:
        raise ValueError(f"halo: the leg's end tangent {t_end.round(3)} is too flat for a clean cut at Z {cut_z}")
    base = rings[-1]
    t = (base[:, 2] - cut_z) / (-t_end[2])
    if t.min() < 0.0:
        if append_cut:
            raise ValueError(f"halo: the last ring dips {-t.min() * -t_end[2]:.1f} mm below Z {cut_z}: raise the leg")
        base = rings[-2]
        t = (base[:, 2] - cut_z) / (-t_end[2])
    cut = base + t[:, None] * t_end[None, :]
    cut[:, 2] = cut_z
    if append_cut:
        rings.append(cut)
    else:
        rings[-1] = cut
    mirrored = []
    for ring in reversed(rings[1:]):
        m = ring.copy()
        m[:, 1] *= -1.0
        mirrored.append(m)
    mesh = loft(np.array(mirrored + rings), cap0="ladder", cap1="ladder", apex=0, region=reg.REGION["prow"],
                src=NAME + ":hoop").mesh
    foot = {"centre": cut.mean(axis=0).tolist(), "x0": float(cut[:, 0].min()), "x1": float(cut[:, 0].max()),
            "y0": float(cut[:, 1].min()), "y1": float(cut[:, 1].max()), "ring": cut}
    return mesh, foot


def _offset_outline(P, o):
    """Offset the closed, convex (X, Y) outline P outward by o (miter at each vertex, capped at 2 o)."""
    P = np.asarray(P, dtype=np.float64)
    ccw = float(np.sum(P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1])) > 0.0
    e_in = P - np.roll(P, 1, axis=0)
    e_out = np.roll(P, -1, axis=0) - P
    def nrm(e):
        e = e / np.maximum(np.linalg.norm(e, axis=1), 1e-12)[:, None]
        n = np.stack([e[:, 1], -e[:, 0]], axis=1)
        return n if ccw else -n
    n1, n2 = nrm(e_in), nrm(e_out)
    b = n1 + n2
    b /= np.maximum(np.linalg.norm(b, axis=1), 1e-12)[:, None]
    k = 1.0 / np.maximum((b * n1).sum(1), 0.5)
    return P + b * (o * k)[:, None], b


def _sleeve_boss(mb, bs, foot, mz):
    """W2 (P-polish, realism r3 minor 'halo rear mounts': a faceted block on the shoulder): the chassis boss as a
    SLEEVE of the leg - every ring is the leg's own cut outline at Z = rear_mount_face_Z (the foot the halo ends on,
    D1) offset outward: top_margin at the Z 695 face, a draft down to draft_Z, then a concave boot arc of radius
    boot.r into the chassis shoulder (the boss stands 20-70 mm proud of it), buried to bottom_Z. The aft side also
    stretches aft (rear_stretch per mm of depth under draft_Z: the leg reads as flowing back into the chassis; above
    Z 680 the boss stays ahead of max_X, C3.7.3 a, below it ahead of max_X_low, the end of RV-BODY-FRONT's 400 mm
    plan) and the outboard side stays flush with the tub's wall (|Y| <=
    outer_Y_max). Region prow, tag cockpit:halo_mount (chassis, D1)."""
    base = np.asarray(foot["ring"], dtype=np.float64)[:, :2]
    m0 = float(bs["top_margin"])
    zd, od = float(bs["draft"]["Z"]), float(bs["draft"]["offset"])
    bt = bs["boot"]
    rb, zt, nb = float(bt["r"]), float(bt["z_top"]), int(bt["segs"])
    z0 = float(mb["bottom_Z"])
    st = float(bs["rear_stretch"])
    ymax = float(mb["outer_Y_max"])
    xmax = float(mb["max_X"])
    fl = bs.get("follow_leg")
    if fl:
        # W2 gate fix r2 (realism r2, major 'halo rear feet': a round tube into an angular collar with a hard crease
        # ring): the sleeve starts ON the leg's own cut outline (top_margin 0) and its offset grows on a smoothstep over
        # the draft, with extra levels, so the section changes continuously instead of stepping out
        n_d = int(fl.get("draft_levels", 4))
        levels = [(mz - (mz - zd) * k / n_d, m0 + (od - m0) * (lambda u: u * u * (3.0 - 2.0 * u))(k / n_d))
                  for k in range(n_d + 1)]
        levels.append((zt, od + (zd - zt) * (od - m0) / (mz - zd) if mz > zd else od))
    else:
        levels = [(mz, m0), (0.5 * (mz + zd), m0 + 0.5 * (od - m0)), (zd, od),
                  (zt, od + (zd - zt) * (od - m0) / (mz - zd))]
    o_t = levels[-1][1]
    for k in range(1, nb + 1):
        phi = 0.5 * math.pi * k / nb
        levels.append((zt - rb * math.sin(phi), o_t + rb * (1.0 - math.cos(phi))))
    for z in bs.get("levels_after_boot", []):
        levels.append((float(z), o_t + rb))
    levels.append((z0, o_t + rb))
    rings = []
    t_leg = foot.get("tangent")  # build() stores the leg's end tangent on the foot
    depth_f = float(fl.get("depth_mm", 0.0)) if fl else 0.0
    r_soft = float(bs.get("soft_clip_r", 0.0))
    for z, o in levels[::-1]:  # bottom -> top
        P, b = _offset_outline(base, o)
        aft = max(zd - z, 0.0) * st
        P[:, 0] += np.maximum(b[:, 0], 0.0) * aft
        if t_leg is not None and depth_f > 0.0 and z > mz - depth_f:
            # the top of the sleeve carries on along the leg (its horizontal run per mm of depth), easing to the
            # vertical sleeve by mz - depth_f: a knee, not a ring crease, where the leg enters the chassis boss
            u = (mz - z) / depth_f
            w = 1.0 - u * u * (3.0 - 2.0 * u)
            run = np.array(t_leg[:2], dtype=np.float64) / max(abs(float(t_leg[2])), 1e-6)
            P[:, :2] += run[None, :] * (mz - z) * w
        lim = xmax if z > 680.0 + 1e-6 else float(bs["max_X_low"])
        if r_soft > 0.0:
            # a soft minimum (radius r_soft, never past the limit) rounds the clip at max_X instead of cutting a flat
            # face with sharp corners
            P[:, 0] = -r_soft * np.logaddexp(-P[:, 0] / r_soft, -lim / r_soft)
        else:
            P[:, 0] = np.minimum(P[:, 0], lim)
        P[:, 1] = np.maximum(P[:, 1], -ymax)  # the left side: outboard is -Y
        rings.append(np.column_stack([P, np.full(len(P), z)]))
    return loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["prow"], src=str(mb["src"])).mesh


def mount_block(d, foot, lod):
    """The chassis boss under one (the left) rear mounting face: its top IS the Z 695 plane, its plan the foot's
    footprint grown by `margin`, clipped to |Y| <= outer_Y_max (the tub's outer wall) and X <= max_X. Tagged
    cockpit:halo_mount - chassis, not halo (lead decision D1). Mirrored by the caller.

    W1 gate fix (realism r1, XC): the tub's rear corners now fold down to the engine cover (cockpit.form.rear_shoulder),
    so the boss stands 20-70 mm proud of the shoulder under the rear of the foot instead of being buried in the rim. On
    LOD0 (rear_mount_block.boss) it is a faired pedestal, not a box: the top edge is rounded (edge_r), the forward and
    inboard faces draft outward by draft_deg, the rear face runs down aft at rear_ramp_deg (the halo leg reads as
    flowing into the chassis; aft of XC the boss stays under Z 680, C3.7.3 a), the outboard face is flush with the tub's
    side, and the plan corners are rounded; its foot is buried in the tub down to bottom_Z."""
    mb = d["rear_mount_block"]
    mz = float(d["rear_mount_face_Z"])
    m = float(mb["margin"])
    x0, x1 = foot["x0"] - m, min(foot["x1"] + m, float(mb["max_X"]))
    ya, yb = -min(-foot["y0"] + m, float(mb["outer_Y_max"])), foot["y1"] + m  # left side: y0 < y1 < 0
    z0 = float(mb["bottom_Z"])
    bs = mb.get("boss")
    if lod == 0 and bs and bs.get("style") == "sleeve":
        return _sleeve_boss(mb, bs, foot, mz)
    if lod == 0 and bs:
        r = float(bs["edge_r"])
        n_r = int(bs["edge_segs"])
        t_d = math.tan(math.radians(float(bs["draft_deg"])))
        t_r = 1.0 / math.tan(math.radians(float(bs["rear_ramp_deg"])))
        cr = float(mb["corner_r"])
        z_band = mz - r
        levels = []
        for k in range(n_r + 1):  # top edge round: inset r (1 - cos phi) at z = z_band + r sin phi
            phi = 0.5 * math.pi * k / n_r
            levels.append((z_band + r * math.sin(phi), r * (1.0 - math.cos(phi))))
        levels = levels[::-1]
        for z in bs["levels_below"]:
            levels.append((float(z), 0.0))
        boot = bs.get("boot")
        if boot:
            # gate fix r3 (realism r3: the boss read as a faceted CAD block on the shoulder): a fairing boot - below
            # z_top every face flares outward on a concave arc of radius r (negative inset), into the chassis shoulder
            rb, zt = float(boot["r"]), float(boot["z_top"])
            nb = int(boot.get("segs", 3))
            for k in range(1, nb + 1):
                phi = 0.5 * math.pi * k / nb
                levels.append((zt - rb * math.sin(phi), -rb * (1.0 - math.cos(phi))))
            for z in bs.get("levels_after_boot", []):
                levels.append((float(z), -rb))
            levels.append((z0, -rb))
        else:
            levels.append((z0, 0.0))
        rings = []
        for z, ins in levels[::-1]:  # bottom -> top
            h = max(z_band - z, 0.0)
            ex0, ex1, ey = x0 - h * t_d + ins, x1 + h * t_r - ins, yb + h * t_d - ins
            ya_ = ya + max(ins, 0.0)  # the outboard face stays flush with the tub side (the boot flares fwd / aft / in)
            rect = np.array([(ex0, ya_), (ex1, ya_), (ex1, ey), (ex0, ey)])
            ring, _ = rounded_chain(rect, [max(cr - ins, 1.0)] * 4, [int(mb["corner_segs"])] * 4, closed=True)
            rings.append(np.column_stack([ring, np.full(len(ring), z)]))
        return loft(np.array(rings), cap0="ear", cap1="ear", uv=False, region=reg.REGION["prow"], src=str(mb["src"])).mesh
    rect = np.array([(x0, ya), (x1, ya), (x1, yb), (x0, yb)])
    if lod == 0:
        return rounded_slab(lambda c: rect, (z0, mz, int(mb["edge_segs"])), lambda a, b, c: np.stack([a, b, c], axis=1),
                            float(mb["edge_r"]), float(mb["corner_r"]), int(mb["corner_segs"]),
                            region=reg.REGION["prow"], src=str(mb["src"]))
    return box(x0, x1, ya, yb, z0, mz, region=reg.REGION["prow"], src=str(mb["src"]))


def pillar_section_lod0(pl):
    """The LOD0 pillar section (chordwise, lateral), LE at -chord/2 before centring: design pillar.section_lod0 (else
    the W0-D 48 x 22 teardrop). W2 gate fix r1: with section_lod0 the section is shifted so the MEAN of its ring
    points lies on the sweep path - the pillar must pass through the front fixing axis within 1 mm, and REG.HALO
    front_fixing_axis measures the mean of the section loop's points in the Z plane of the axis (one point per ring
    index, so the ring's own point mean, stretched); the long teardrop's points crowd its nose circle."""
    ps = pl.get("section_lod0")
    if not ps:
        return teardrop_ring(48.0, 22.0, 3.0, 9, 3, 5)
    tear = teardrop_ring(float(ps["chord"]), float(ps["width"]), float(ps["r_te"]), int(ps["n_le"]), int(ps["n_line"]),
                         int(ps["n_te"]))
    return tear - np.array([float(tear[:, 0].mean()), 0.0])


def _cut_mean_x(md, z):
    """Mean X of the points where the plane Z = z crosses md's triangle edges (each edge once)."""
    tri, _ = md.triangles()
    seen, pts = set(), []
    for t in tri:
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            e = (min(a, b), max(a, b))
            if e in seen:
                continue
            seen.add(e)
            za, zb = md.v[a][2], md.v[b][2]
            if (za - z) * (zb - z) < 0:
                u = (z - za) / (zb - za)
                pts.append(md.v[a] + u * (md.v[b] - md.v[a]))
    return float(np.mean([q[0] for q in pts])) if pts else None


def plinth_boot(d, pb, tear=None):
    """W2 gate fix r1 (realism r1, major 'halo front foot': a blocky faceted shoe with a separate triangular block - the
    position-1 camera pod - beside it). LOD0: a faired boot that grows out of the pillar: a loft of Z-level rings, each
    the pillar's own horizontal cut (its streamwise teardrop, chord stretched by 1 / sin of the pillar's slope, nose
    forward) offset outward by a concave flare - 0 at z_top, where the ring lies ON the pillar and the boot's top cap is
    buried in it (no ledge), up to flare_mm at the deck - and stretched aft by up to tail_mm so the position-1 pod sits
    on its tail instead of beside a shoe. The lowest ring is buried in the chassis. Region prow, src halo:plinth."""
    from ..mesh import offset_polygon
    p0, p1 = np.array(d["pillar"]["from"], dtype=np.float64), np.array(d["pillar"]["to"], dtype=np.float64)
    ax = (p1 - p0) / np.linalg.norm(p1 - p0)
    tear = pillar_section_lod0(d["pillar"]) if tear is None else tear
    # the sweep puts the section's leading edge (chordwise -chord/2) along the RMF normal, forward-up: in a horizontal
    # cut it lies FORWARD of the axis and the chord is stretched by 1 / sin(slope) = 1 / |ax_z| (chord perpendicular to
    # the axis, the axis in the XZ plane)
    cut = np.column_stack([tear[:, 0] / max(abs(float(ax[2])), 1e-6), tear[:, 1]])
    area2 = float(np.sum(cut[:, 0] * np.roll(cut[:, 1], -1) - np.roll(cut[:, 0], -1) * cut[:, 1]))
    if area2 < 0:
        cut = cut[::-1]
    z_bot, z_deck, z_top = (float(pb[k]) for k in ("z_bottom", "z_deck", "z_top"))
    flare, tail, ex = float(pb["flare_mm"]), float(pb["tail_mm"]), float(pb["flare_exp"])
    x_mid = 0.5 * (cut[:, 0].min() + cut[:, 0].max())
    half_len = 0.5 * (cut[:, 0].max() - cut[:, 0].min())
    levels = [z_bot] + [z_deck + (z_top - z_deck) * t for t in np.linspace(0.0, 1.0, int(pb["levels"]))]
    rings = []
    for z in levels:
        t = min(max((z - z_deck) / (z_top - z_deck), 0.0), 1.0)
        k = (1.0 - t) ** ex
        Q = offset_polygon(cut, -flare * k) if k > 0 else cut.copy()  # grow outward (offset_polygon: + = inward)
        aft = np.clip((Q[:, 0] - x_mid) / max(half_len, 1e-6), 0.0, None)
        Q = Q.copy()
        Q[:, 0] += tail * k * aft * aft
        xc = float(p0[0] + (z - p0[2]) * ax[0] / ax[2])  # the pillar axis at this height
        rings.append(np.column_stack([xc + Q[:, 0], Q[:, 1], np.full(len(Q), z)]))
    res = loft(np.array(rings), cap0="ear", cap1="ear", region=reg.REGION["prow"], src=NAME + ":plinth")
    return res.mesh
