import { PADOK_CAR_BOOT } from './carBoot.generated.js';
import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET } from './cockpitFraming.js';

/**
 * The halo and the driver's helmet as analytic sun occluders for the cockpit
 * and the car's own bodywork. Neither is in any shadow map, and their shadow
 * edges (3–5 mm on the wheel) are far below a shadow-map texel, so the
 * shaders test the shapes directly.
 *
 * The halo is not a round tube everywhere: the P26 pillar is a blade (62 ×
 * 20 mm real) and the hoop a near-round 48 × 52 mm section. Each piece is
 * therefore a flat tube: the points within `radius` of the rectangle
 * a + s·(b − a) + u·across (s ∈ [0, 1], u ∈ [−1, 1]). across = 0 is an
 * ordinary capsule. Across the sun ray that rectangle is a parallelogram, so
 * the test stays closed-form (haloFit.js scores the pieces against a ray cast
 * of the car's halo triangles).
 *
 * Data lives in the body frame (car faces +Z, +Y up, driver's right −X, as in
 * cockpitFraming.js). Shaders work in the cockpit-group frame: the design eye
 * at the origin looking down −Z, reached by BODY_TO_COCKPIT's 180° turn about
 * Y (cockpitShell.js). Several occluders shadow one point as a union, so
 * occlusion combines by max, never by product: a product darkens every joint
 * where two pieces' penumbrae overlap.
 *
 * `haloVisibility` is the CPU twin of `cockpitHaloVisibility` in
 * HALO_OCCLUSION_GLSL (carLightPatch.js): the same arithmetic, piece for
 * piece (the selftest holds them to 1e-4 on the GPU). Leaf module: imports only the car
 * contract's boot data and the framing constants, no three.js, no side effects.
 */

/** Full penumbra per metre of occluder distance: the sun disc's 0.53°. */
export const HALO_SUN_SPREAD = 0.00925;

/** Pieces on desktop tiers: the pillar in two, the junction, four per hoop side. */
export const HALO_MAX_FULL = 11;

/** Pieces on phone and desktop Low (HALO_TUBES.low, mirrors expanded). */
export const HALO_MAX_LOW = 6;

/**
 * The telemetry fallback if six cost too much on a phone: the first three of
 * the low set, the whole pillar and both front hoop pieces. A reserve: no
 * tier uses it today (Game.js builds 'full' or 'low'). On the P26 these three
 * leave out the pillar-hoop junction and agree with the real halo's shadow
 * at IoU 0.40 against 0.81 for 'low' (halo-occluders-selftest), so a tier
 * that needs it should take the junction in first.
 */
export const HALO_MAX_FALLBACK = 3;

/** @typedef {readonly [number, number, number]} Point3 */

/**
 * @typedef {object} HaloPiece Body frame.
 * @property {string} name
 * @property {Point3} a       One end of the core rectangle's axis
 * @property {Point3} b
 * @property {number} radius  Rounding: half the section's thickness
 * @property {Point3} across  Half-width of the flat core, ⟂ b − a ([0, 0, 0]: a round tube)
 * @property {boolean} mirror Also emits the x → −x twin (given for the driver's left, x ≥ 0)
 */

/**
 * @typedef {object} HaloTubes Body frame.
 * @property {ReadonlyArray<Readonly<HaloPiece>>} full
 * @property {ReadonlyArray<Readonly<HaloPiece>>} low  The first piece and the
 *   first mirrored piece make the HALO_MAX_FALLBACK set
 */

const piece = (name, a, b, radius, across, mirror = false) => Object.freeze({
    name,
    a: Object.freeze(a),
    b: Object.freeze(b),
    radius,
    across: Object.freeze(across),
    mirror,
});

/** A boot-data piece as a HaloPiece of fresh literals (a frame never reads the boot module's frozen arrays). */
const bootPiece = (p) => piece(p.name, [p.a[0], p.a[1], p.a[2]], [p.b[0], p.b[1], p.b[2]], p.radius, [p.across[0], p.across[1], p.across[2]], p.mirror === true);

const { tubes: BOOT_TUBES } = PADOK_CAR_BOOT.halo;
const { helmetAnchor: HELMET_ANCHOR, helmetRadii: HELMET_RADII } = PADOK_CAR_BOOT.eye;

/**
 * The P26 halo (extras.padok.halo.tubes, car errata E23): the generator's
 * own halo design, the hoop's centreline in four chords per side moved to the
 * middle of their arcs, the pillar in two pieces along its chord, and the
 * junction; the phone (`low`) set takes the hoop in two chords per side. The
 * packer scores them with haloFit.haloShadowAgreement against the exported
 * halo triangles (IoU full 0.89, low 0.83, extras.padok.halo.fit);
 * scripts/game/bake-halo-tubes.mjs re-checks the shipped GLB.
 *
 * @type {Readonly<HaloTubes>}
 */
export const HALO_TUBES = Object.freeze({
    full: Object.freeze(BOOT_TUBES.full.map(bootPiece)),
    low: Object.freeze(BOOT_TUBES.low.map(bootPiece)),
});

/**
 * The P26 helmet (carModel buildHelmet: an ellipsoid of extras.eye.helmetRadii
 * at extras.eye.helmetAnchor), which is the design eye minus
 * DESIGN_EYE_OFFSET in the body frame. camera.js designEye() is always
 * rig.helmet + DESIGN_EYE_OFFSET, so in the cockpit-group frame the helmet
 * sits at (x, −y, z) of DESIGN_EYE_OFFSET whatever the car.
 */
export const HELMET_OCCLUDER = Object.freeze({
    centre: Object.freeze([HELMET_ANCHOR[0], HELMET_ANCHOR[1], HELMET_ANCHOR[2]]),
    group: Object.freeze([DESIGN_EYE_OFFSET.x, -DESIGN_EYE_OFFSET.y, DESIGN_EYE_OFFSET.z]),
    radii: Object.freeze([HELMET_RADII[0], HELMET_RADII[1], HELMET_RADII[2]]),
    strength: 1,
});

/**
 * @typedef {object} HaloCapsule Cockpit-group frame.
 * @property {string} name     Mirrored pieces end in L (driver's left) / R
 * @property {Point3} a
 * @property {Point3} b
 * @property {number} radius
 * @property {Point3} across
 * @property {number} strength
 */

/**
 * The piece list the shaders get, in the cockpit-group frame, mirrors
 * expanded in place (left, then right).
 *
 * @param {Readonly<HaloTubes>} [tubes]
 * @param {{detail?: 'full'|'low', eye?: {x: number, y: number, z: number}}} [options]
 *        eye: the live design eye in the body frame (camera.js designEye)
 * @returns {ReadonlyArray<Readonly<HaloCapsule>>}
 */
export function haloCapsules(tubes = HALO_TUBES, { detail = 'full', eye = DESIGN_EYE_BODY } = {}) {
    const point = ([x, y, z], side) => Object.freeze([eye.x - side * x, y - eye.y, eye.z - z]);
    const vector = ([x, y, z], side) => Object.freeze([-side * x, y, -z]);
    const list = [];
    for (const { name, a, b, radius, across, mirror } of detail === 'low' ? tubes.low : tubes.full) {
        for (const side of mirror ? [1, -1] : [1]) {
            list.push(Object.freeze({
                name: mirror ? `${name}${side > 0 ? 'L' : 'R'}` : name,
                a: point(a, side),
                b: point(b, side),
                radius,
                across: vector(across, side),
                strength: 1,
            }));
        }
    }

    return Object.freeze(list);
}

/**
 * Writes pieces into the flat uHaloA/uHaloB/uHaloC arrays (vec4 each: a.xyz +
 * radius, b.xyz + strength, across.xyz + bounding radius). Allocation-free,
 * for per-frame culled lists.
 *
 * @param {ReadonlyArray<HaloCapsule>} capsules
 * @param {Float32Array} outA  length ≥ 4·maxCount
 * @param {Float32Array} outB
 * @param {Float32Array} outC
 * @param {number} [maxCount]
 * @returns {number} How many were written (uHaloCount)
 */
export function writeHaloCapsules(capsules, outA, outB, outC, maxCount = HALO_MAX_FULL) {
    const count = Math.min(capsules.length, maxCount, outA.length >> 2, outB.length >> 2, outC.length >> 2);
    for (let i = 0; i < count; i++) {
        const { a, b, radius, across, strength } = capsules[i];
        const o = i * 4;
        outA[o] = a[0];
        outA[o + 1] = a[1];
        outA[o + 2] = a[2];
        outA[o + 3] = radius;
        outB[o] = b[0];
        outB[o + 1] = b[1];
        outB[o + 2] = b[2];
        outB[o + 3] = strength;
        outC[o] = across[0];
        outC[o + 1] = across[1];
        outC[o + 2] = across[2];
        // Bounding sphere about the axis middle, for the shader's early out.
        const lx = b[0] - a[0];
        const ly = b[1] - a[1];
        const lz = b[2] - a[2];
        outC[o + 3] = 0.5 * Math.sqrt(lx * lx + ly * ly + lz * lz)
            + Math.sqrt(across[0] * across[0] + across[1] * across[1] + across[2] * across[2]) + radius;
    }

    return count;
}

/**
 * @typedef {object} HaloOccluderSet Uniform-shaped data (cockpit-group frame),
 *   shared by the GPU upload and the CPU mirror.
 * @property {Float32Array} a        uHaloA, 4·HALO_MAX_FULL floats whatever the detail, so
 *   one set binds to a program of any HALO_MAX (ANGLE uploads the first
 *   HALO_MAX vec4s and ignores the rest; checked on the GPU in the selftest)
 * @property {Float32Array} b        uHaloB
 * @property {Float32Array} c        uHaloC
 * @property {number} count          uHaloCount
 * @property {Float32Array} helmet   uHelmet: centre xyz, strength
 * @property {Float32Array} helmetRadii uHelmetRadii
 * @property {number} sunSpread      uSunSpread
 */

/**
 * @typedef {object} HelmetShape Cockpit-group frame.
 * @property {Point3} group   Centre relative to the design eye (the group origin)
 * @property {Point3} radii
 * @property {number} strength
 */

/**
 * @param {{detail?: 'full'|'low', tubes?: Readonly<HaloTubes>, eye?: {x: number, y: number, z: number},
 *   helmet?: Readonly<HelmetShape>, maxCount?: number}} [options]  helmet: haloSourceFor().helmet
 * @returns {HaloOccluderSet}
 */
export function createHaloOccluderSet({ detail = 'full', tubes = HALO_TUBES, eye = DESIGN_EYE_BODY, helmet = HELMET_OCCLUDER, maxCount } = {}) {
    const limit = maxCount ?? (detail === 'low' ? HALO_MAX_LOW : HALO_MAX_FULL);
    const a = new Float32Array(4 * HALO_MAX_FULL);
    const b = new Float32Array(4 * HALO_MAX_FULL);
    const c = new Float32Array(4 * HALO_MAX_FULL);
    const count = writeHaloCapsules(haloCapsules(tubes, { detail, eye }), a, b, c, limit);
    const centre = new Float32Array([...helmet.group, helmet.strength]);

    return { a, b, c, count, helmet: centre, helmetRadii: new Float32Array(helmet.radii), sunSpread: HALO_SUN_SPREAD };
}

/**
 * @typedef {object} HaloSource One car's occluders, for createHaloOccluderSet({...source, detail})
 * @property {Readonly<HaloTubes>} tubes   Body frame
 * @property {Readonly<HelmetShape>} helmet
 * @property {Readonly<{x: number, y: number, z: number}>} eye  The design eye, body frame
 * @property {Readonly<{tubes: 'descriptors'|'boot', helmet: 'descriptors'|'boot'}>} origin
 */

/**
 * The halo and helmet of a car from its geometry descriptors (carDescriptors
 * `halo` and `eye`, plan v2 §5.1). Each part falls back on its own to the
 * car contract's boot data (HALO_TUBES, HELMET_OCCLUDER, DESIGN_EYE_BODY:
 * the same P26 values the GLB carries) when the descriptors lack it or it
 * does not validate, as on the procedural stand-in car. The helmet centre is
 * DESIGN-eye relative: from `eyeOffset` (the helmet sits that far below the
 * eye, as camera.js places the eye), else from `anchor`.
 *
 * @param {object|null|undefined} descriptors  rig.descriptors
 * @returns {Readonly<HaloSource>}
 */
export function haloSourceFor(descriptors) {
    const design = point3(descriptors?.eye?.design);
    const eye = design ? Object.freeze({ x: design[0], y: design[1], z: design[2] }) : DESIGN_EYE_BODY;
    const halo = descriptors?.halo ?? null;
    const full = validPieces(halo?.tubes?.full, HALO_MAX_FULL);
    const tubes = full ? Object.freeze({ full, low: validPieces(halo.tubes.low, HALO_MAX_LOW) ?? full }) : null;
    const helmet = helmetShape(halo?.helmet, eye);

    return Object.freeze({
        tubes: tubes ?? HALO_TUBES,
        helmet: helmet ?? BOOT_HELMET,
        eye,
        origin: Object.freeze({ tubes: tubes ? 'descriptors' : 'boot', helmet: helmet ? 'descriptors' : 'boot' }),
    });
}

const BOOT_HELMET = Object.freeze({ group: HELMET_OCCLUDER.group, radii: HELMET_OCCLUDER.radii, strength: HELMET_OCCLUDER.strength });

function isPoint(v) {
    return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

/** [x, y, z] from a Vec3 array or an {x, y, z} object; null otherwise. */
function point3(v) {
    const p = Array.isArray(v) ? v : v && typeof v === 'object' ? [v.x, v.y, v.z] : null;
    return isPoint(p) ? p : null;
}

/** A HaloPiece list that expands to 1..max pieces, frozen; null when unusable. */
function validPieces(pieces, max) {
    if (!Array.isArray(pieces) || pieces.length === 0) {
        return null;
    }
    let expanded = 0;
    for (const p of pieces) {
        const across = p?.across ?? [0, 0, 0];
        if (!isPoint(p?.a) || !isPoint(p?.b) || !isPoint(across) || !(p.radius > 0 && p.radius < 0.1)) {
            return null;
        }
        expanded += p.mirror ? 2 : 1;
    }
    if (expanded > max) {
        return null;
    }
    // Copied by component: spreading a frozen array hands V8's generic element kind to whatever reads it (F-1).
    return Object.freeze(pieces.map((p) => {
        const across = p.across ?? [0, 0, 0];
        return piece(String(p.name ?? 'piece'), [p.a[0], p.a[1], p.a[2]], [p.b[0], p.b[1], p.b[2]], p.radius, [across[0], across[1], across[2]], p.mirror === true);
    }));
}

/** descriptors.halo.helmet → HelmetShape, or null. */
function helmetShape(helmet, eye) {
    const radii = point3(helmet?.radii);
    if (!radii || !radii.every((r) => r > 0.03 && r < 0.3)) {
        return null;
    }
    const offset = point3(helmet.eyeOffset);
    const anchor = point3(helmet.anchor);
    let group = null;
    if (offset) {
        group = [offset[0], -offset[1], offset[2]];
    } else if (anchor) {
        group = [eye.x - anchor[0], anchor[1] - eye.y, eye.z - anchor[2]];
    }
    return group && Object.freeze({ group: Object.freeze(group), radii: Object.freeze([radii[0], radii[1], radii[2]]), strength: 1 });
}

/**
 * Copies the pieces of `set` that can shade a receiver inside `box` (cockpit-
 * group frame, [minX, minY, minZ, maxX, maxY, maxZ]) into the out arrays, in
 * order, and returns their count (uHaloCount). Conservative: a piece stays
 * when its bounding sphere, grown by the widest penumbra within `reach`
 * metres, swept away from the sun (along −l) meets the box, so a receiver in
 * the box sees exactly what the whole set gives it (selftest). The helmet is
 * never culled. Allocation-free, per frame.
 *
 * @param {HaloOccluderSet} set
 * @param {ArrayLike<number>} l  Towards the sun, unit
 * @param {ArrayLike<number>} box
 * @param {number} pen  uPenumbra.x
 * @param {Float32Array} outA  4·HALO_MAX_FULL
 * @param {Float32Array} outB
 * @param {Float32Array} outC
 * @param {number} [reach]  Longest occluder-to-receiver distance, metres
 * @returns {number}
 */
export function cullHaloPieces(set, l, box, pen, outA, outB, outC, reach = 4) {
    const grow = 0.5 * set.sunSpread * pen * reach + 0.0008;
    let n = 0;
    for (let k = 0; k < set.count; k++) {
        const o = k * 4;
        const r = set.c[o + 3] + grow;
        let t0 = 0;
        let t1 = Infinity;
        for (let axis = 0; axis < 3 && t0 <= t1; axis++) {
            const origin = set.a[o + axis] + 0.5 * (set.b[o + axis] - set.a[o + axis]);
            const lo = box[axis] - r;
            const hi = box[axis + 3] + r;
            const d = -l[axis];
            if (Math.abs(d) < 1e-9) {
                if (origin < lo || origin > hi) {
                    t0 = Infinity;
                }
            } else {
                const ta = (lo - origin) / d;
                const tb = (hi - origin) / d;
                t0 = Math.max(t0, Math.min(ta, tb));
                t1 = Math.min(t1, Math.max(ta, tb));
            }
        }
        if (t0 <= t1) {
            const m = n * 4;
            for (let i = 0; i < 4; i++) {
                outA[m + i] = set.a[o + i];
                outB[m + i] = set.b[o + i];
                outC[m + i] = set.c[o + i];
            }
            n++;
        }
    }
    return n;
}

/**
 * uHelmetDir: the sun direction in the helmet's unit-sphere space.
 *
 * @param {ArrayLike<number>} l  Towards the sun, cockpit-group frame, unit
 * @param {ArrayLike<number>} radii
 * @param {number[]|Float32Array} out
 * @returns {number[]|Float32Array} `out`
 */
export function helmetDirection(l, radii, out) {
    const x = l[0] / radii[0];
    const y = l[1] / radii[1];
    const z = l[2] / radii[2];
    const inverse = 1 / Math.max(Math.sqrt(x * x + y * y + z * z), 1e-12);
    out[0] = x * inverse;
    out[1] = y * inverse;
    out[2] = z * inverse;

    return out;
}

/**
 * [pen, spread, occlusion]: what the CPU twin's internals read and raise.
 * Doubles cross them through this array because a call that takes or
 * returns a double boxes it, and these run per receiver in the selftests,
 * the bake and any CPU shading reference.
 */
const twin = new Float64Array(3);

/**
 * CPU twin of cockpitCapsuleOcclusion() for pieces [from, to) of the flat
 * arrays (piece k at offset 4k): raises io[2] to the largest occlusion.
 */
function occludePieces(p, l, A, B, C, from, to, io) {
    const pen = io[0];
    const spread = io[1];
    for (let k = from; k < to; k++) {
        const o = k * 4;
        const radius = A[o + 3];
        const bound = C[o + 3];
        const bax = B[o] - A[o];
        const bay = B[o + 1] - A[o + 1];
        const baz = B[o + 2] - A[o + 2];
        const pax = p[0] - A[o];
        const pay = p[1] - A[o + 1];
        const paz = p[2] - A[o + 2];
        // Bounding sphere first: most pieces are nowhere near the sun ray. Past
        // it every point of the piece is either out of reach of the penumbra or
        // closer than 2r along the ray (self-rejected below).
        const mx = 0.5 * bax - pax;
        const my = 0.5 * bay - pay;
        const mz = 0.5 * baz - paz;
        const tm = mx * l[0] + my * l[1] + mz * l[2];
        const reach = bound + Math.max(0.5 * spread * pen * (tm + bound), 0.0008);
        if (tm + bound < 2 * radius || mx * mx + my * my + mz * mz - tm * tm > reach * reach) {
            continue;
        }
        // Across the sun ray the core rectangle is the parallelogram s·U + u·V.
        const cx = C[o];
        const cy = C[o + 1];
        const cz = C[o + 2];
        const pal = pax * l[0] + pay * l[1] + paz * l[2];
        const bal = bax * l[0] + bay * l[1] + baz * l[2];
        const cl = cx * l[0] + cy * l[1] + cz * l[2];
        const qx = pax - l[0] * pal;
        const qy = pay - l[1] * pal;
        const qz = paz - l[2] * pal;
        const ux = bax - l[0] * bal;
        const uy = bay - l[1] * bal;
        const uz = baz - l[2] * bal;
        const vx = cx - l[0] * cl;
        const vy = cy - l[1] * cl;
        const vz = cz - l[2] * cl;
        const uu = Math.max(ux * ux + uy * uy + uz * uz, 1e-12);
        const uv = ux * vx + uy * vy + uz * vz;
        const vv = vx * vx + vy * vy + vz * vz;
        const qu = qx * ux + qy * uy + qz * uz;
        const qv = qx * vx + qy * vy + qz * vz;
        const det = uu * vv - uv * uv;
        // The parallelogram's point nearest q: the free optimum's s, clamped,
        // then u and s each re-solved for the other once. Exact for a round
        // tube and inside the parallelogram; elsewhere at most 0.5 mm too far
        // (selftest), a quarter of the four-edge search's cost. Below 1e-4 the
        // parallelogram is under 1 % as wide as long and s comes from U alone.
        let s = clamp01(det > 1e-4 * uu * vv ? (qu * vv - qv * uv) / det : qu / uu);
        const u = vv > 1e-12 ? Math.min(Math.max((qv - s * uv) / vv, -1), 1) : 0;
        s = clamp01((qu - u * uv) / uu);
        const dx = qx - ux * s - vx * u;
        const dy = qy - uy * s - vy * u;
        const dz = qz - uz * s - vz * u;
        const dd = dx * dx + dy * dy + dz * dz;
        const d = Math.sqrt(dd);
        const t = bal * s + cl * u - pal;
        const w = Math.max(0.5 * spread * pen * t, 0.0008);
        // t < 2r: p is on or against the piece itself, which never shadows itself.
        const occlusion = t >= 2 * radius ? (1 - smoothstep(radius - w, radius + w, d)) * B[o + 3] : 0;
        if (occlusion > io[2]) {
            io[2] = occlusion;
        }
    }
}

/**
 * CPU twin of cockpitCapsuleOcclusion(): how much of the sun one piece
 * hides from p. Piece k is read at offset 4k of the flat arrays.
 *
 * @param {ArrayLike<number>} p  Receiver, cockpit-group frame
 * @param {ArrayLike<number>} l  Towards the sun, unit
 * @param {ArrayLike<number>} A  uHaloA data (xyz + radius)
 * @param {ArrayLike<number>} B  uHaloB data (xyz + strength)
 * @param {ArrayLike<number>} C  uHaloC data (across xyz + bounding radius)
 * @param {number} pen   uPenumbra.x
 * @param {number} [spread]
 * @param {number} [k]   Piece index
 * @returns {number} 0..strength
 */
export function capsuleOcclusion(p, l, A, B, C, pen, spread = HALO_SUN_SPREAD, k = 0) {
    twin[0] = pen;
    twin[1] = spread;
    twin[2] = 0;
    occludePieces(p, l, A, B, C, k, k + 1, twin);

    return twin[2];
}

/**
 * CPU twin of cockpitHelmetOcclusion(). The shader reads uHelmetDir, which
 * the CPU computes from the same l (helmetDirection), so this takes l.
 *
 * @param {ArrayLike<number>} p
 * @param {ArrayLike<number>} l
 * @param {ArrayLike<number>} helmet  centre xyz + strength
 * @param {ArrayLike<number>} radii
 * @param {number} pen
 * @param {number} [spread]
 * @returns {number}
 */
export function helmetOcclusion(p, l, helmet, radii, pen, spread = HALO_SUN_SPREAD) {
    twin[0] = pen;
    twin[1] = spread;
    twin[2] = 0;
    occludeHelmet(p, l, helmet, radii, twin);

    return twin[2];
}

/** CPU twin of cockpitHelmetOcclusion(): raises io[2] (see occludePieces). */
function occludeHelmet(p, l, helmet, radii, io) {
    const pen = io[0];
    const spread = io[1];
    const ox = (p[0] - helmet[0]) / radii[0];
    const oy = (p[1] - helmet[1]) / radii[1];
    const oz = (p[2] - helmet[2]) / radii[2];
    const hx = l[0] / radii[0];
    const hy = l[1] / radii[1];
    const hz = l[2] / radii[2];
    const inverse = 1 / Math.max(Math.sqrt(hx * hx + hy * hy + hz * hz), 1e-12);
    const oo = ox * ox + oy * oy + oz * oz;
    const along = -(ox * hx + oy * hy + oz * hz) * inverse;
    const miss = Math.sqrt(Math.max(oo - along * along, 0));
    const w = Math.max(0.5 * spread * pen * along, 0.006);
    if (along < 0 || oo < 1) {
        return;
    }
    const occlusion = helmet[3] * (1 - smoothstep(1 - w, 1 + w, miss));
    if (occlusion > io[2]) {
        io[2] = occlusion;
    }
}

const DEFAULT_SET = createHaloOccluderSet();

/**
 * CPU twin of cockpitHaloVisibility(): the sun's visibility at p past the
 * halo and helmet, max-combined.
 *
 * @param {ArrayLike<number>} p  Cockpit-group frame
 * @param {ArrayLike<number>} l  Towards the sun, unit (uSunDirGroup)
 * @param {number} pen  uPenumbra.x (1 by day)
 * @param {HaloOccluderSet} [set]
 * @returns {number} 0..1
 */
export function haloVisibility(p, l, pen, set = DEFAULT_SET) {
    twin[0] = pen;
    twin[1] = set.sunSpread;
    twin[2] = 0;
    occludePieces(p, l, set.a, set.b, set.c, 0, set.count, twin);
    occludeHelmet(p, l, set.helmet, set.helmetRadii, twin);

    return 1 - twin[2];
}

/*
 * The GLSL twin of haloVisibility (HALO_OCCLUSION_GLSL) lives in
 * carLightPatch.js: only the lazily loaded U2 shadow module (the car-light
 * patch and the cockpit's injected GLSL) uses it, so it stays out of the main
 * game chunk.
 */

function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(edge0, edge1, x) {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}
