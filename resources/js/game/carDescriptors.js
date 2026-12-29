import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET } from './cockpitFraming.js';
import { HALO_TUBES, HELMET_OCCLUDER } from './haloOccluders.js';

/**
 * Car geometry descriptors (living cockpit W0, lead decision L3): the only
 * way presentation code learns where a car's wheels, lamps, exhaust, halo
 * pillar and design eye are. Two sources feed the same shape:
 * - 'padok': the „Падок P26" GLB's `extras.padok` (P26 spec §3.3), with the
 *   lamp centroids and the AABB carModel measures on its LOD0 meshes;
 * - 'procedural': the procedural stand-in car.js builds before the GLB
 *   arrives (and keeps when it cannot load: plan W4-2), from the rig's
 *   axles; its eye and halo are the boot values cockpitFraming.js and
 *   haloOccluders.js export (the P26 car's).
 *
 * Frame: the rig's body frame in metres, +Z forward, +Y up, the driver's
 * right is -X (so the driver's left, and every `…l` wheel, is +X), ground at
 * y 0. The same frame as the P26 glTF and haloOccluders.js.
 *
 * Element kinds (F-1): every vector a descriptor set holds is a fresh array
 * literal of numbers, never a spread or a `map` of a (frozen) table. A
 * spread of a frozen array is a generic (PACKED_ELEMENTS) array; once the
 * optimised code of three's Vector3.fromArray, which also reads every
 * Matrix4's elements (setFromMatrixColumn), has seen one, V8 turns every
 * Matrix4 in the game generic and each double store boxes (about 55 KB a
 * frame in chase). Consumers read the points by component as well.
 *
 * Pure: no three.js, no side effects. The only imports are the leaf framing
 * constants (cockpitFraming.js, haloOccluders.js), both import-free of
 * three.js. car.js attaches the result as `rig.descriptors` and fills in
 * `tyreMaterials`, the one runtime (non-serialisable) field.
 */

/**
 * @typedef {[number, number, number]} Vec3
 * @typedef {{hub: Vec3, radius: number, width: number, tread: number, rimRadius: number}} WheelDescriptor
 * @typedef {{kind: 'rain'|'endplate'|'mirror', id: number, side: -1|0|1, position: Vec3, axis: Vec3,
 *   halfSize: [number, number]}} LampDescriptor
 *   side: the sign of position.x (+1 the driver's left); axis: the lens normal;
 *   halfSize: [half width, half height] of the lit area
 * @typedef {{foot: Vec3, top: Vec3, radius: number}} HaloPillarDescriptor
 *   foot: the pillar's lower end on the chassis; top: where it meets the hoop;
 *   radius: its half-width across the car (x) on the lower blade, which the
 *   eye's horizon row crosses
 * @typedef {{name: string, a: Vec3, b: Vec3, radius: number, across: Vec3, mirror: boolean}} HaloPieceDescriptor
 *   haloOccluders.js HaloPiece, as plain arrays (the body frame; mirror: also the x → −x twin)
 * @typedef {{tubes: {full: HaloPieceDescriptor[], low: HaloPieceDescriptor[]}|null,
 *   helmet: {anchor: Vec3, radii: Vec3, eyeOffset: Vec3}|null}} HaloDescriptor
 *   tubes: the halo as analytic occluders (desktop / phone sets); helmet: the
 *   helmet ellipsoid's centre and radii, and the design eye's offset from it.
 *   null where a P26 export lacks them
 * @typedef {{min: Vec3, max: Vec3}} BoundsDescriptor  The whole car's AABB (body and wheels) in the body frame
 * @typedef {{metric: 'projected'|'distance', refFovV: number, desktop: number[], phone: number[],
 *   phoneSubject: number[], hysteresis: number}} LodDescriptor
 *   The car's LOD switch distances (m), ascending, one per level after the
 *   first: level k is drawn from table[k − 1] on. 'projected' compares the
 *   effective distance d·tan(fovV/2)/tan(refFovV/2) (P26 spec §6.2),
 *   'distance' the plain distance. Empty: one level only. `phoneSubject`
 *   (errata E26): on a phone, the one car a TV / replay / attract shot is
 *   framed on (LOD0 under 15 m, LOD1 to 60 m); `phone` everywhere else.
 * @typedef {{position: Vec3, direction: Vec3, fovDeg: number}} CamDescriptor
 *   A car-mounted TV camera (car wave 5, W5-10; errata E33): position = the lens centre, direction = the
 *   optical axis (unit, body frame), fovDeg = the HORIZONTAL field of view in degrees
 * @typedef {object} CarDescriptors
 * @property {1} contract
 * @property {'procedural'|'padok'} source
 * @property {{fl: WheelDescriptor, fr: WheelDescriptor, rl: WheelDescriptor, rr: WheelDescriptor}} wheels
 * @property {LampDescriptor[]} lamps  The procedural car has no 'mirror' lamps (no amber); the P26 car has two
 * @property {{position: Vec3, direction: Vec3}} exhaust  direction is a unit vector
 * @property {Vec3} hazePoint  exhaust.position + HAZE_OFFSET.along * direction + (0, HAZE_OFFSET.up, 0)
 * @property {HaloPillarDescriptor|null} haloPillar  null where a P26 export lacks its halo tubes
 * @property {{design: Vec3}} eye  The design eye
 * @property {HaloDescriptor} halo  (ultra U2 §5.1)
 * @property {BoundsDescriptor} bounds  (ultra U2 §5.1) the rigid car box and the effects' extent
 * @property {Vec3} coolingPoint  (ultra U2 §5.1) where the engine cover's hot air leaves (the cooling haze plume)
 * @property {LodDescriptor} lods  (ultra U2 §5.1, D4)
 * @property {Record<string, CamDescriptor>|null} cams  (car wave 5) `anchors.cams` by name (tcam, pos1, noseL,
 *   noseR, rear on the P26 car); null on the procedural stand-in and a P26 export without them
 * @property {{front: object, rear: object}|null} tyreMaterials  Runtime handles car.js sets (the rig's
 *   front and rear wheel materials); null in the pure data
 */

export const DESCRIPTOR_CONTRACT = 1;

export const DESCRIPTOR_SOURCES = Object.freeze(['procedural', 'padok']);

export const WHEEL_KEYS = Object.freeze(['fl', 'fr', 'rl', 'rr']);

/** P26 light ids (COLOR_0.B · 8 of the `lights` mesh, spec §3.2). The procedural table uses the same ids. */
export const LAMP_ID = Object.freeze({ RAIN: 1, ENDPLATE_LEFT: 2, ENDPLATE_RIGHT: 3, MIRROR_LEFT: 4, MIRROR_RIGHT: 5 });

/**
 * Lit area per lamp kind, [half width, half height] in metres (CL F3: the RIS
 * oval core 6 × 4 cm, the endplate strip 2 × 14 cm; the amber mirror light
 * is an estimate). A centroid that carries its measured half size wins.
 */
export const LAMP_HALF_SIZE = Object.freeze({
    rain: Object.freeze([0.03, 0.02]),
    endplate: Object.freeze([0.01, 0.07]),
    mirror: Object.freeze([0.02, 0.008]),
});

/** Where the heat haze sits behind the exhaust: along its direction, then up. */
export const HAZE_OFFSET = Object.freeze({ along: 0.18, up: 0.05 });

/** Tread width over tyre width, and rim radius over tyre radius: the procedural car's wheels. */
export const TREAD_RATIO = 0.82;
export const RIM_RADIUS_RATIO = 0.74;

const lamp = (kind, id, position) => Object.freeze({
    kind,
    id,
    side: sideOf(position[0]),
    position: Object.freeze(position),
    axis: Object.freeze([0, 0, -1]),
    halfSize: LAMP_HALF_SIZE[kind],
});

/** The procedural car's lamps (rear lenses only: no amber mirror lights). */
export const PROCEDURAL_LAMPS = Object.freeze([
    lamp('rain', LAMP_ID.RAIN, [0, 0.32, -2.14]),
    lamp('endplate', LAMP_ID.ENDPLATE_LEFT, [0.42, 0.70, -2.14]),
    lamp('endplate', LAMP_ID.ENDPLATE_RIGHT, [-0.42, 0.70, -2.14]),
]);

/** The procedural car's AABB (car.js buildCar: front wing to rear wing, wheels included). */
export const PROCEDURAL_BOUNDS = Object.freeze({
    min: Object.freeze([-1.03, 0, -2.22]),
    max: Object.freeze([1.03, 0.94, 2.76]),
});

/** The procedural car's engine-cover hot-air exit behind the airbox [E] (ultra car-ahead §2). */
export const PROCEDURAL_COOLING_POINT = Object.freeze([0, 0.78, -1.3]);

/**
 * Where a P26 export without a cooling anchor (errata E29) puts it: at this
 * share of the car's height, this far behind the design eye [E].
 */
export const COOLING_FALLBACK = Object.freeze({ heightShare: 0.9, behindEye: 1.4 });

/** The reference vertical FOV of the projected LOD metric (P26 spec §6.2). */
export const LOD_REF_FOV_V = 57.1;

/** A one-level car (the procedural stand-in). */
export const SINGLE_LOD = Object.freeze({
    metric: 'distance',
    refFovV: LOD_REF_FOV_V,
    desktop: Object.freeze([]),
    phone: Object.freeze([]),
    phoneSubject: Object.freeze([]),
    hysteresis: 0.1,
});

/** P26 spec §3.3 `lods` with errata E26's `phoneSubject`, for an export that lacks them. */
export const PADOK_LODS_DEFAULT = Object.freeze({
    metric: 'projected',
    refFovV: LOD_REF_FOV_V,
    desktop: Object.freeze([15, 80]),
    phone: Object.freeze([0, 60]),
    phoneSubject: Object.freeze([15, 60]),
    hysteresis: 0.1,
});

/** A P26 export without measured bounds: this much car behind the rear and ahead of the front tyre (m) [E]. */
const PADOK_BOUNDS_FALLBACK = Object.freeze({ behindRear: 0.5, aheadFront: 0.75, aboveEye: 0.3 });

/**
 * Descriptors of the procedural stand-in car (no `extras.padok`), from the
 * rig's axles: its own wheels, lamps, exhaust (0.6 m behind the rear axle),
 * AABB and cooling point, one LOD level; the design eye, halo tubes, helmet
 * and pillar are the boot values (cockpitFraming DESIGN_EYE_BODY /
 * DESIGN_EYE_OFFSET, haloOccluders HALO_TUBES / HELMET_OCCLUDER: the P26
 * car's), which the camera-space cockpit is fitted to on either car.
 *
 * @param {{axles: {front: {x: number, y: number, z: number, radius: number}, rear: {x: number, y: number, z: number, radius: number}},
 *   tyreWidth: {front: number, rear: number}}} car  rig.axles and rig.tyreWidth
 * @returns {CarDescriptors}
 */
export function proceduralDescriptors({ axles, tyreWidth }) {
    const wheel = (axle, side) => ({
        hub: [side * axles[axle].x, axles[axle].y, axles[axle].z],
        radius: axles[axle].radius,
        width: tyreWidth[axle],
        tread: TREAD_RATIO * tyreWidth[axle],
        rimRadius: RIM_RADIUS_RATIO * axles[axle].radius,
    });
    const exhaust = { position: [0, 0.5, axles.rear.z - 0.6], direction: [0, 0, -1] };
    const lamps = [];
    for (let i = 0; i < PROCEDURAL_LAMPS.length; i++) {
        lamps.push(copyLamp(PROCEDURAL_LAMPS[i]));
    }
    return {
        contract: DESCRIPTOR_CONTRACT,
        source: 'procedural',
        wheels: { fl: wheel('front', 1), fr: wheel('front', -1), rl: wheel('rear', 1), rr: wheel('rear', -1) },
        lamps,
        exhaust,
        hazePoint: hazePointOf(exhaust),
        haloPillar: pillarFromTubes(HALO_TUBES.full),
        eye: { design: vec3(DESIGN_EYE_BODY) },
        halo: {
            tubes: { full: copyPieces(HALO_TUBES.full), low: copyPieces(HALO_TUBES.low) },
            helmet: {
                anchor: vec3(HELMET_OCCLUDER.centre),
                radii: vec3(HELMET_OCCLUDER.radii),
                eyeOffset: vec3(DESIGN_EYE_OFFSET),
            },
        },
        bounds: copyBounds(PROCEDURAL_BOUNDS),
        coolingPoint: vec3(PROCEDURAL_COOLING_POINT),
        lods: copyLods(SINGLE_LOD),
        cams: null,
        tyreMaterials: null,
    };
}

/**
 * Descriptors of a car that carries `extras.padok` contract 1 (P26 spec
 * §3.3): its wheels, light ids, exhaust anchor, halo tubes and design eye.
 * The lamp positions are the centroids carModel computes per light id from
 * the LOD0 `lights` mesh (and their measured half sizes, when given).
 *
 * The ultra U2 fields (§5.1): `halo` from `halo.tubes` and `eye.helmetAnchor`
 * / `helmetRadii` / `designEyeOffset` (v1.2 §3.3); `bounds` as carModel
 * measures them on LOD0 (`measured.bounds`), else from `real` × `gameScale`
 * and the wheels; `coolingPoint` from `anchors.cooling.pos` (errata E29),
 * else COOLING_FALLBACK; `lods` from `lods` (with `phoneSubject`, E26), else
 * PADOK_LODS_DEFAULT. Car wave 5: `cams` from `anchors.cams` (the TV
 * director's car-mounted shots), else null.
 *
 * @param {object} extras  The glTF root's `extras.padok`
 * @param {Map<number, Vec3|{position: Vec3, halfSize?: [number, number]}>
 *   |Record<number, Vec3|{position: Vec3, halfSize?: [number, number]}>} [lightCentroids]  Per light id;
 *   a lamp without a centroid is left out (validateDescriptors reports a missing rain or endplate lamp)
 * @param {{bounds?: {min: Vec3|{x: number, y: number, z: number}, max: Vec3|{x: number, y: number, z: number}}}} [measured]
 *   What the engine measured on the mesh (the LOD0 AABB, wheels included)
 * @returns {CarDescriptors|null} null unless `extras.contract` is 1 (plan W4-2: carModel's loader then
 *   resolves no template and the procedural car stays)
 */
export function padokDescriptors(extras, lightCentroids = {}, measured = {}) {
    if (!extras || extras.contract !== DESCRIPTOR_CONTRACT) return null;
    const wheels = {};
    for (const key of WHEEL_KEYS) {
        const source = extras.wheels?.[key] ?? {};
        wheels[key] = {
            hub: vec3(source.hub),
            radius: source.radius,
            width: source.width,
            tread: source.tread,
            rimRadius: source.rimRadius,
        };
    }
    const lamps = [];
    const lights = extras.lights ?? {};
    const addLamp = (kind, id) => {
        const entry = centroidEntry(lightCentroids, id);
        if (!entry) return;
        const plain = Array.isArray(entry) || ArrayBuffer.isView(entry);
        const position = vec3(plain ? entry : entry.position);
        const side = sideOf(position[0]);
        lamps.push({
            kind,
            id,
            side,
            position,
            // Rear lenses face backwards; the amber mirror lights face outboard.
            axis: kind === 'mirror' ? [side === 0 ? 1 : side, 0, 0] : [0, 0, -1],
            halfSize: pair(plain ? LAMP_HALF_SIZE[kind] : entry.halfSize ?? LAMP_HALF_SIZE[kind]),
        });
    };
    if (Number.isInteger(lights.rain?.id)) addLamp('rain', lights.rain.id);
    for (const id of lights.endplate?.ids ?? []) addLamp('endplate', id);
    for (const id of lights.mirror?.ids ?? []) addLamp('mirror', id);

    const anchors = extras.anchors ?? {};
    const anchor = anchors.exhaust ?? {};
    const exhaust = { position: vec3(anchor.pos), direction: unit(vec3(anchor.dir)) };
    const design = vec3(extras.eye?.design);
    const tubes = extras.halo?.tubes ?? null;
    const full = Array.isArray(tubes?.full) ? copyPieces(tubes.full) : null;
    const eye = extras.eye ?? {};
    let helmet = null;
    if (eye.helmetAnchor !== undefined) {
        const helmetAnchor = vec3(eye.helmetAnchor);
        helmet = {
            anchor: helmetAnchor,
            radii: vec3(eye.helmetRadii !== undefined ? eye.helmetRadii : HELMET_OCCLUDER.radii),
            eyeOffset: eye.designEyeOffset !== undefined
                ? vec3(eye.designEyeOffset)
                : [design[0] - helmetAnchor[0], design[1] - helmetAnchor[1], design[2] - helmetAnchor[2]],
        };
    }
    const bounds = measured?.bounds
        ? { min: vec3(measured.bounds.min), max: vec3(measured.bounds.max) }
        : padokBoundsFallback(extras, wheels, design, full);
    const cooling = anchors.cooling?.pos;
    return {
        contract: DESCRIPTOR_CONTRACT,
        source: 'padok',
        wheels,
        lamps,
        exhaust,
        hazePoint: hazePointOf(exhaust),
        haloPillar: pillarFromTubes(tubes?.full),
        eye: { design },
        halo: {
            // A set without its phone pieces lends the full set (the consumers cap the count).
            tubes: full === null ? null : { full, low: copyPieces(Array.isArray(tubes.low) ? tubes.low : tubes.full) },
            helmet,
        },
        bounds,
        coolingPoint: cooling !== undefined
            ? vec3(cooling)
            : [0, COOLING_FALLBACK.heightShare * bounds.max[1], design[2] - COOLING_FALLBACK.behindEye],
        lods: copyLods(extras.lods ? extras.lods : PADOK_LODS_DEFAULT),
        cams: copyCams(anchors.cams),
        tyreMaterials: null,
    };
}

/**
 * The car-mounted TV cameras (`anchors.cams`, car wave 5 W5-10) as plain
 * descriptors: every entry copied by component (F-1), the direction scaled
 * to unit length; a missing or malformed field stays NaN for
 * validateDescriptors to report.
 *
 * @param {Record<string, {pos: Vec3, dir: Vec3, fovDeg: number}>|undefined} cams
 * @returns {Record<string, CamDescriptor>|null} null when the export has none
 */
function copyCams(cams) {
    if (!cams || typeof cams !== 'object') return null;
    const out = {};
    for (const name of Object.keys(cams)) {
        const cam = cams[name] || {};
        out[name] = { position: vec3(cam.pos), direction: unit(vec3(cam.dir)), fovDeg: num(cam.fovDeg) };
    }
    return out;
}

/**
 * A P26 export's AABB when the engine has not measured it: the real length
 * and width at game scale (the glTF's bounding-box centre is at z 0, spec
 * §3.1), else the wheels plus PADOK_BOUNDS_FALLBACK; up to the halo or a bit
 * above the eye.
 *
 * @param {object} extras
 * @param {Record<string, WheelDescriptor>} wheels
 * @param {Vec3} design
 * @param {HaloPieceDescriptor[]|null} tubes
 * @returns {BoundsDescriptor}
 */
function padokBoundsFallback(extras, wheels, design, tubes) {
    let halfWidth = 0;
    let front = -Infinity;
    let rear = Infinity;
    for (const key of WHEEL_KEYS) {
        const wheel = wheels[key];
        halfWidth = Math.max(halfWidth, Math.abs(wheel.hub[0]) + wheel.width / 2);
        front = Math.max(front, wheel.hub[2] + wheel.radius + PADOK_BOUNDS_FALLBACK.aheadFront);
        rear = Math.min(rear, wheel.hub[2] - wheel.radius - PADOK_BOUNDS_FALLBACK.behindRear);
    }
    const scale = extras.gameScale;
    const real = extras.real ?? {};
    if (Number.isFinite(scale) && Number.isFinite(real.lengthMm)) {
        front = (real.lengthMm / 2000) * scale;
        rear = -front;
    }
    if (Number.isFinite(scale) && Number.isFinite(real.widthMm)) {
        halfWidth = Math.max(halfWidth, (real.widthMm / 2000) * scale);
    }
    let top = design[1] + PADOK_BOUNDS_FALLBACK.aboveEye;
    for (const piece of tubes ?? []) {
        top = Math.max(top, piece.a[1] + piece.radius, piece.b[1] + piece.radius);
    }
    return { min: [-halfWidth, 0, rear], max: [halfWidth, top, front] };
}

/**
 * The halo pillar from a haloOccluders-style piece list (HALO_TUBES.full, or
 * P26 `halo.tubes.full`): the lower blade ('pillarLower', or the low set's
 * 'pillar') gives the foot and the width, 'pillarUpper' (when present) the top.
 *
 * @param {ReadonlyArray<{name: string, a: Vec3, b: Vec3, radius: number, across?: Vec3}>|undefined} pieces
 * @returns {HaloPillarDescriptor|null}
 */
export function pillarFromTubes(pieces) {
    if (!Array.isArray(pieces)) return null;
    const lower = pieces.find(piece => piece?.name === 'pillarLower') ?? pieces.find(piece => piece?.name === 'pillar');
    if (!lower) return null;
    const upper = pieces.find(piece => piece?.name === 'pillarUpper');
    const [foot, lowerTop] = lower.a[1] <= lower.b[1] ? [lower.a, lower.b] : [lower.b, lower.a];
    const top = upper ? (upper.a[1] >= upper.b[1] ? upper.a : upper.b) : lowerTop;
    return { foot: vec3(foot), top: vec3(top), radius: lower.radius + Math.abs(lower.across?.[0] ?? 0) };
}

/**
 * Checks the shape and sanity of a descriptor set.
 *
 * @param {CarDescriptors} d
 * @returns {string[]} Problems; [] when valid.
 */
export function validateDescriptors(d) {
    const problems = [];
    if (!d || typeof d !== 'object') return ['descriptors: not an object'];
    if (d.contract !== DESCRIPTOR_CONTRACT) problems.push(`contract: ${d.contract} is not ${DESCRIPTOR_CONTRACT}`);
    if (!DESCRIPTOR_SOURCES.includes(d.source)) problems.push(`source: unknown '${d.source}'`);

    for (const key of WHEEL_KEYS) {
        const wheel = d.wheels?.[key];
        if (!wheel) {
            problems.push(`wheels.${key}: missing`);
            continue;
        }
        if (!isVec3(wheel.hub)) problems.push(`wheels.${key}.hub: not three finite numbers`);
        for (const field of ['radius', 'width', 'tread', 'rimRadius']) {
            if (!(Number.isFinite(wheel[field]) && wheel[field] > 0)) problems.push(`wheels.${key}.${field}: not a positive number`);
        }
        if (wheel.tread > wheel.width) problems.push(`wheels.${key}: tread wider than the tyre`);
        if (wheel.rimRadius >= wheel.radius) problems.push(`wheels.${key}: rim at or beyond the tyre radius`);
        if (isVec3(wheel.hub) && Math.sign(wheel.hub[0]) !== (key[1] === 'l' ? 1 : -1)) {
            problems.push(`wheels.${key}: hub x ${wheel.hub[0]} is on the wrong side (the driver's left is +X)`);
        }
    }
    if (isVec3(d.wheels?.fl?.hub) && isVec3(d.wheels?.rl?.hub) && !(d.wheels.fl.hub[2] > d.wheels.rl.hub[2])) {
        problems.push('wheels: the front axle is not ahead of the rear (+Z forward)');
    }

    const lamps = Array.isArray(d.lamps) ? d.lamps : [];
    if (!Array.isArray(d.lamps)) problems.push('lamps: not an array');
    const ids = new Set();
    for (const entry of lamps) {
        const name = `lamps[${entry?.id}]`;
        if (!['rain', 'endplate', 'mirror'].includes(entry?.kind)) problems.push(`${name}: unknown kind '${entry?.kind}'`);
        if (!Number.isInteger(entry?.id)) problems.push(`${name}: id is not an integer`);
        if (ids.has(entry?.id)) problems.push(`${name}: duplicate id`);
        ids.add(entry?.id);
        if (!isVec3(entry?.position)) {
            problems.push(`${name}: position is not three finite numbers`);
        } else if (entry.side !== sideOf(entry.position[0])) {
            problems.push(`${name}: side ${entry.side} does not match x ${entry.position[0]}`);
        }
        if (!isUnit(entry?.axis)) problems.push(`${name}: axis is not a unit vector`);
        if (!(Array.isArray(entry?.halfSize) && entry.halfSize.length === 2 && entry.halfSize.every(v => Number.isFinite(v) && v > 0))) {
            problems.push(`${name}: halfSize is not two positive numbers`);
        }
    }
    if (lamps.filter(entry => entry?.kind === 'rain').length < 1) problems.push('lamps: no rain light');
    if (lamps.filter(entry => entry?.kind === 'endplate').length < 2) problems.push('lamps: fewer than two endplate lights');

    if (!isVec3(d.exhaust?.position)) problems.push('exhaust.position: not three finite numbers');
    if (!isUnit(d.exhaust?.direction)) problems.push('exhaust.direction: not a unit vector');
    if (!isVec3(d.hazePoint)) {
        problems.push('hazePoint: not three finite numbers');
    } else if (isVec3(d.exhaust?.position) && isVec3(d.exhaust?.direction)) {
        const expected = hazePointOf(d.exhaust);
        if (expected.some((value, index) => Math.abs(value - d.hazePoint[index]) > 1e-9)) problems.push('hazePoint: does not follow the exhaust');
    }

    if (d.haloPillar !== null) {
        const pillar = d.haloPillar;
        if (!pillar || !isVec3(pillar.foot) || !isVec3(pillar.top)) {
            problems.push('haloPillar: foot and top are not three finite numbers each');
        } else if (!(pillar.top[1] > pillar.foot[1])) {
            problems.push('haloPillar: the top is not above the foot');
        }
        if (!(Number.isFinite(pillar?.radius) && pillar.radius > 0)) problems.push('haloPillar.radius: not a positive number');
    }
    if (!isVec3(d.eye?.design)) problems.push('eye.design: not three finite numbers');

    validateU2Fields(d, problems);
    validateCams(d.cams, problems);
    return problems;
}

/**
 * The car wave 5 `cams` field: null, or a record of {position, unit
 * direction, fovDeg (horizontal) in the open range (10, 150) degrees}.
 *
 * @param {Record<string, CamDescriptor>|null|undefined} cams
 * @param {string[]} problems  Appended to
 */
function validateCams(cams, problems) {
    if (cams === null) return;
    if (!cams || typeof cams !== 'object') {
        problems.push('cams: not null or a record');
        return;
    }
    for (const name of Object.keys(cams)) {
        const cam = cams[name];
        if (!(cam && isVec3(cam.position) && isUnit(cam.direction) && Number.isFinite(cam.fovDeg) && cam.fovDeg > 10 && cam.fovDeg < 150)) {
            problems.push(`cams.${name}: not {position, unit direction, fovDeg in (10, 150)}`);
        }
    }
}

/**
 * The ultra U2 fields (§5.1): halo pieces and helmet, bounds, cooling point, LOD table.
 *
 * @param {CarDescriptors} d
 * @param {string[]} problems  Appended to
 */
function validateU2Fields(d, problems) {
    const halo = d.halo;
    if (!halo || typeof halo !== 'object') {
        problems.push('halo: not an object');
    } else {
        if (halo.tubes !== null) {
            for (const set of ['full', 'low']) {
                const pieces = halo.tubes?.[set];
                if (!Array.isArray(pieces) || pieces.length === 0) {
                    problems.push(`halo.tubes.${set}: not a list of pieces`);
                    continue;
                }
                pieces.forEach((piece, index) => {
                    const name = `halo.tubes.${set}[${index}]`;
                    if (typeof piece?.name !== 'string') problems.push(`${name}: no name`);
                    if (!isVec3(piece?.a) || !isVec3(piece?.b)) problems.push(`${name}: a and b are not three finite numbers each`);
                    if (!(Number.isFinite(piece?.radius) && piece.radius > 0)) problems.push(`${name}: radius is not a positive number`);
                    if (!isVec3(piece?.across)) problems.push(`${name}: across is not three finite numbers`);
                    if (typeof piece?.mirror !== 'boolean') problems.push(`${name}: mirror is not a boolean`);
                });
            }
        }
        if (halo.helmet !== null) {
            const helmet = halo.helmet;
            if (!isVec3(helmet?.anchor) || !isVec3(helmet?.eyeOffset)) problems.push('halo.helmet: anchor and eyeOffset are not three finite numbers each');
            if (!(isVec3(helmet?.radii) && helmet.radii.every(value => value > 0))) problems.push('halo.helmet.radii: not three positive numbers');
        }
    }

    const bounds = d.bounds;
    if (!isVec3(bounds?.min) || !isVec3(bounds?.max)) {
        problems.push('bounds: min and max are not three finite numbers each');
    } else {
        if (!bounds.min.every((value, index) => value < bounds.max[index])) problems.push('bounds: min is not below max on every axis');
        for (const key of WHEEL_KEYS) {
            const hub = d.wheels?.[key]?.hub;
            if (isVec3(hub) && !hub.every((value, index) => value >= bounds.min[index] - 1e-6 && value <= bounds.max[index] + 1e-6)) {
                problems.push(`bounds: the ${key} hub is outside`);
            }
        }
    }
    if (!isVec3(d.coolingPoint)) problems.push('coolingPoint: not three finite numbers');

    const lods = d.lods;
    if (!lods || !['projected', 'distance'].includes(lods.metric)) problems.push(`lods.metric: unknown '${lods?.metric}'`);
    if (!(Number.isFinite(lods?.refFovV) && lods.refFovV > 0 && lods.refFovV < 180)) problems.push('lods.refFovV: not a field of view in degrees');
    if (!(Number.isFinite(lods?.hysteresis) && lods.hysteresis >= 0 && lods.hysteresis < 0.5)) problems.push('lods.hysteresis: not in [0, 0.5)');
    for (const table of ['desktop', 'phone', 'phoneSubject']) {
        const list = lods?.[table];
        if (!Array.isArray(list) || !list.every((value, index) => Number.isFinite(value) && value >= 0 && (index === 0 || value > list[index - 1]))) {
            problems.push(`lods.${table}: not ascending distances`);
        }
    }
}

/** @returns {HaloPieceDescriptor} A plain copy of a haloOccluders-shaped piece. */
function copyPiece(piece) {
    return {
        name: piece?.name,
        a: vec3(piece?.a),
        b: vec3(piece?.b),
        radius: piece?.radius,
        across: piece?.across === undefined ? [0, 0, 0] : vec3(piece.across),
        mirror: piece?.mirror === true,
    };
}

/** @returns {HaloPieceDescriptor[]} */
function copyPieces(pieces) {
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
        out.push(copyPiece(pieces[i]));
    }
    return out;
}

/** @returns {BoundsDescriptor} */
function copyBounds(bounds) {
    return { min: vec3(bounds.min), max: vec3(bounds.max) };
}

/**
 * A plain copy of a `lods` table. An export without `phoneSubject` (before
 * errata E26) frames its TV subject on the phone table, as it did then.
 *
 * @returns {LodDescriptor}
 */
function copyLods(lods) {
    return {
        metric: lods.metric,
        refFovV: lods.refFovV ?? LOD_REF_FOV_V,
        desktop: numberList(lods.desktop),
        phone: numberList(lods.phone),
        phoneSubject: numberList(Array.isArray(lods.phoneSubject) ? lods.phoneSubject : lods.phone),
        hysteresis: lods.hysteresis ?? 0.1,
    };
}

/** A fresh array of the list's entries (empty for a non-array): pushed one by one, never spread (F-1). */
function numberList(list) {
    const out = [];
    if (Array.isArray(list)) {
        for (let i = 0; i < list.length; i++) {
            out.push(list[i]);
        }
    }
    return out;
}

/**
 * @param {{position: Vec3, direction: Vec3}} exhaust
 * @returns {Vec3}
 */
function hazePointOf({ position, direction }) {
    return [
        position[0] + HAZE_OFFSET.along * direction[0],
        position[1] + HAZE_OFFSET.along * direction[1] + HAZE_OFFSET.up,
        position[2] + HAZE_OFFSET.along * direction[2],
    ];
}

/** @returns {LampDescriptor} A plain copy of a lamp table entry. */
function copyLamp(entry) {
    return {
        kind: entry.kind,
        id: entry.id,
        side: entry.side,
        position: vec3(entry.position),
        axis: vec3(entry.axis),
        halfSize: pair(entry.halfSize),
    };
}

/**
 * A lamp's side: +1 the driver's left (+X), -1 his right, 0 on the
 * centreline (within 1 mm: the packed GLB's quantization leaves the rain
 * light's measured centroid about 0.01 mm off x 0).
 */
function sideOf(x) {
    return Math.abs(x) < 1e-3 ? 0 : Math.sign(x);
}

function centroidEntry(centroids, id) {
    if (!centroids) return null;
    const entry = centroids instanceof Map ? centroids.get(id) : centroids[id];
    return entry ?? null;
}

/** A number, or NaN for anything else (validateDescriptors reports it). */
function num(value) {
    return typeof value === 'number' ? value : NaN;
}

/**
 * Three numbers from an array, a typed array or an {x, y, z} object, NaN
 * where missing, as a fresh array literal (F-1: never `map` or a spread).
 *
 * @returns {Vec3}
 */
function vec3(value) {
    if (value === null || typeof value !== 'object') {
        return [NaN, NaN, NaN];
    }
    if (typeof value.length !== 'number') {
        return [num(value.x), num(value.y), num(value.z)];
    }
    return [num(value[0]), num(value[1]), num(value[2])];
}

/** Two numbers from an array (a lamp's half size), as a fresh literal. */
function pair(value) {
    return value !== null && typeof value === 'object' ? [num(value[0]), num(value[1])] : [NaN, NaN];
}

/** @returns {Vec3} v scaled to unit length (v itself when it has none). */
function unit(v) {
    const length = Math.hypot(v[0], v[1], v[2]);
    return length > 0 ? [v[0] / length, v[1] / length, v[2] / length] : v;
}

function isVec3(value) {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function isUnit(value) {
    return isVec3(value) && Math.abs(Math.hypot(value[0], value[1], value[2]) - 1) < 1e-6;
}
