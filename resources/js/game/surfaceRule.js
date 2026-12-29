/**
 * The sim's surface rule for presentation code (living cockpit WEAR, car
 * spec CL F7): which surface a point of the car stands on, computed exactly
 * as sim.js `tick` computes `offSurface` / `onKerb` for the car's centre,
 * plus a probe that runs it for the four wheels.
 *
 * Presentation only. It reads the sim's own tables (`sim.kerbSide`,
 * `sim.runoffSide`, `sim.circuit.runoff`, `sim.trackIndexHint`) and never
 * writes the sim, its state or the track. sim.js keeps its rule inline and
 * its thresholds as literals, so they are copied here; the drift test
 * (wheel-surface-selftest) reads them back out of sim.js's source and
 * checks the copy against the sim tick by tick over in-memory laps.
 *
 * The projection is track.js projectOnTrack's hinted search, written out
 * here so the probe reads its point from a Float64Array: a call that is not
 * inlined boxes every fractional argument, and projectOnTrack takes x and z
 * as arguments. The selftest holds the two equal, bit for bit.
 *
 * Pure: no three.js, no imports. The probe keeps every scalar in typed
 * arrays, so a frame allocates nothing.
 */

/**
 * sim.js thresholds (metres past the half width): a kerb counts as track up
 * to KERB_EXTENSION outside the edge; the kerb band starts KERB_BAND inside
 * it; a run-off zone reaches RUNOFF_WIDTH beyond the edge.
 */
export const KERB_EXTENSION = 1.15;
export const KERB_BAND = 0.45;
export const RUNOFF_WIDTH = 8;

/** track.js projectOnTrack's search window around the hint (points each way). */
export const PROJECTION_WINDOW = 10;

/** Surface codes. TRACK and KERB are on track (sim.offSurface === null). */
export const SURFACE = Object.freeze({ TRACK: 0, KERB: 1, GRAVEL: 2, ASPHALT: 3, GRASS: 4 });

/** sim.offSurface per code (null on track). */
export const SURFACE_NAMES = Object.freeze([null, null, 'gravel', 'asphalt', 'grass']);

/** Probe pose slots (`probe.pose`, a Float64Array the caller fills; DT rides along so no call boxes a double). */
export const POSE = Object.freeze({ X: 0, Z: 1, HEADING: 2, SPEED: 3, HEIGHT: 4, GRADIENT: 5, BANK: 6, DT: 7 });
const POSE_SIZE = 8;

/** A projection point's slots (`probe.point`): the input x, z and the output lateral, along. */
export const POINT = Object.freeze({ X: 0, Z: 1, LATERAL: 2, ALONG: 3 });
const POINT_SIZE = 4;

/** Wheel order in every probe array: descriptors.wheels fl, fr, rl, rr (the driver's left is +X). */
export const WHEEL_ORDER = Object.freeze(['fl', 'fr', 'rl', 'rr']);

/** surfaceAt's point: a module scratch of plain numbers (no GPU state, nothing that outlives a Game). */
const scratchPoint = new Float64Array(POINT_SIZE);

/**
 * @typedef {object} WheelProbe
 * @property {Float64Array} pose  POSE slots, filled by the caller before probeWheels
 * @property {Float64Array} point  POINT slots, the projection scratch
 * @property {Float64Array} x  World x of each hub
 * @property {Float64Array} z  World z of each hub
 * @property {Float64Array} lateral  Track-relative lateral offset of each hub (+ towards the normal)
 * @property {Int32Array} index  The track point each hub projects to
 * @property {Int8Array} surface  SURFACE code per wheel
 * @property {Int32Array} counts  [0] wheels off (code ≥ GRAVEL), [1] the centre's code (the sim's after applySimCentre), [2] the probe's own hint (-1: none)
 */

/**
 * @returns {WheelProbe}
 */
export function createWheelProbe() {
    const probe = {
        pose: new Float64Array(POSE_SIZE),
        point: new Float64Array(POINT_SIZE),
        x: new Float64Array(4),
        z: new Float64Array(4),
        lateral: new Float64Array(4),
        index: new Int32Array(4),
        surface: new Int8Array(4),
        counts: new Int32Array(3),
    };
    resetWheelProbe(probe);
    return probe;
}

/**
 * track.js projectOnTrack's hinted nearest-point search, for the point in
 * `point[POINT.X/Z]`: writes POINT.LATERAL and POINT.ALONG and returns the
 * index. The same arithmetic in the same order, so the results are equal to
 * the bit (wheel-surface-selftest).
 *
 * @param {{xs: Float32Array, zs: Float32Array, nx: Float32Array, nz: Float32Array, tx: Float32Array, tz: Float32Array, count: number}} track
 * @param {Float64Array} point
 * @param {number|null} hint  The last known index, null to scan the lap
 * @returns {number}
 */
export function projectPoint(track, point, hint) {
    const xs = track.xs;
    const zs = track.zs;
    const count = track.count;
    const x = point[POINT.X];
    const z = point[POINT.Z];
    let bestIndex = 0;
    let bestDistSq = Infinity;
    const start = hint === null ? 0 : hint - PROJECTION_WINDOW;
    const end = hint === null ? count : hint + PROJECTION_WINDOW;
    for (let k = start; k < end; k++) {
        const i = ((k % count) + count) % count;
        const dx = x - xs[i];
        const dz = z - zs[i];
        const distSq = dx * dx + dz * dz;
        if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIndex = i;
        }
    }
    const dx = x - xs[bestIndex];
    const dz = z - zs[bestIndex];
    point[POINT.LATERAL] = dx * track.nx[bestIndex] + dz * track.nz[bestIndex];
    point[POINT.ALONG] = dx * track.tx[bestIndex] + dz * track.tz[bestIndex];
    return bestIndex;
}

/**
 * The sim's rule for one projected point (sim.js tick: `strictlyOn`,
 * `kerbHere`, `onTrack`, the run-off zone bit and `onKerb`).
 *
 * @param {{halfWidths: Float32Array}} track
 * @param {Int8Array} kerbSide  sim.kerbSide
 * @param {Uint8Array} runoffSide  sim.runoffSide
 * @param {string} runoffKind  sim.circuit.runoff ('gravel'|'asphalt'|'none')
 * @param {number} index  Projected track index
 * @param {number} lateral  Projected lateral offset
 * @returns {number} A SURFACE code
 */
export function surfaceAt(track, kerbSide, runoffSide, runoffKind, index, lateral) {
    scratchPoint[POINT.LATERAL] = lateral;
    return surfaceOfPoint(track, kerbSide, runoffSide, runoffKind, index, scratchPoint);
}

/**
 * surfaceAt with the lateral offset in `point[POINT.LATERAL]` (no double argument).
 *
 * @param {{halfWidths: Float32Array}} track
 * @param {Int8Array} kerbSide
 * @param {Uint8Array} runoffSide
 * @param {string} runoffKind
 * @param {number} index
 * @param {Float64Array} point
 * @returns {number} A SURFACE code
 */
export function surfaceOfPoint(track, kerbSide, runoffSide, runoffKind, index, point) {
    const lateral = point[POINT.LATERAL];
    const half = track.halfWidths[index];
    const absLateral = lateral < 0 ? -lateral : lateral;
    const lateralSide = lateral > 0 ? 1 : -1;
    const kerbHere = kerbSide[index] === lateralSide;
    const onTrack = absLateral < half || (kerbHere && absLateral < half + KERB_EXTENSION);
    if (!onTrack) {
        const zoneBit = lateralSide > 0 ? 1 : 2;
        // sim.js: `this.runoffPhysics && …` — only gravel and asphalt run-off have physics.
        if ((runoffKind === 'gravel' || runoffKind === 'asphalt') && (runoffSide[index] & zoneBit) !== 0 && absLateral < half + RUNOFF_WIDTH) {
            return runoffKind === 'gravel' ? SURFACE.GRAVEL : SURFACE.ASPHALT;
        }
        return SURFACE.GRASS;
    }
    return kerbHere && absLateral > half - KERB_BAND ? SURFACE.KERB : SURFACE.TRACK;
}

/**
 * Projects the car's centre and its four hubs onto the track (one shared
 * hint: the sim's, else the probe's last index) and classifies each.
 *
 * The pose comes from `probe.pose` (the rig root's rendered position and
 * heading: rig frame +Z forward, +X the driver's left, so a hub (hx, hz)
 * lands at root + lat·hx + fwd·hz with fwd = (sin h, cos h), lat = (cos h, −sin h),
 * exactly as particles.js places its spawn points).
 *
 * @param {WheelProbe} probe
 * @param {{track: object, kerbSide: Int8Array, runoffSide: Uint8Array, circuit: {runoff: string}, trackIndexHint: number|null}} sim
 * @param {{fl: {hub: number[]}, fr: {hub: number[]}, rl: {hub: number[]}, rr: {hub: number[]}}} wheels  descriptors.wheels
 * @returns {number} Wheels off (code ≥ GRAVEL)
 */
export function probeWheels(probe, sim, wheels) {
    const track = sim.track;
    const kerbSide = sim.kerbSide;
    const runoffSide = sim.runoffSide;
    const runoffKind = sim.circuit.runoff;
    const pose = probe.pose;
    const point = probe.point;
    const cx = pose[POSE.X];
    const cz = pose[POSE.Z];
    const heading = pose[POSE.HEADING];
    const fwdX = Math.sin(heading);
    const fwdZ = Math.cos(heading);
    const latX = fwdZ;
    const latZ = -fwdX;

    const simHint = sim.trackIndexHint;
    let hint = simHint === null || simHint === undefined ? probe.counts[2] : simHint;
    if (hint < 0) {
        hint = null;
    }
    point[POINT.X] = cx;
    point[POINT.Z] = cz;
    const centreIndex = projectPoint(track, point, hint);
    probe.counts[1] = surfaceOfPoint(track, kerbSide, runoffSide, runoffKind, centreIndex, point);
    probe.counts[2] = centreIndex;

    let off = 0;
    for (let w = 0; w < 4; w++) {
        const hub = wheelHub(wheels, w);
        const hx = hub[0];
        const hz = hub[2];
        const x = cx + latX * hx + fwdX * hz;
        const z = cz + latZ * hx + fwdZ * hz;
        point[POINT.X] = x;
        point[POINT.Z] = z;
        const index = projectPoint(track, point, centreIndex);
        const code = surfaceOfPoint(track, kerbSide, runoffSide, runoffKind, index, point);
        probe.x[w] = x;
        probe.z[w] = z;
        probe.lateral[w] = point[POINT.LATERAL];
        probe.index[w] = index;
        probe.surface[w] = code;
        if (code >= SURFACE.GRAVEL) {
            off++;
        }
    }
    probe.counts[0] = off;

    return off;
}

/**
 * Replaces the probe's centre verdict (counts[1], classified from the
 * rendered pose) with the sim's for its last tick (sim.offSurface /
 * sim.onKerb), the one particles.js emit()'s centre-off dust keys on. The
 * rendered pose is interpolated between ticks, so at a transition the two
 * can disagree for a frame, and then the wheel-dust path and the centre-off
 * path would both emit, or neither. A sim without offSurface (a shim) keeps
 * the probe's own verdict.
 *
 * @param {WheelProbe} probe
 * @param {{offSurface?: string|null, onKerb?: boolean}} sim
 */
export function applySimCentre(probe, sim) {
    const off = sim.offSurface;
    if (off === undefined) {
        return;
    }
    let code = SURFACE.GRASS;
    if (off === null) {
        code = sim.onKerb === true ? SURFACE.KERB : SURFACE.TRACK;
    } else if (off === 'gravel') {
        code = SURFACE.GRAVEL;
    } else if (off === 'asphalt') {
        code = SURFACE.ASPHALT;
    }
    probe.counts[1] = code;
}

/**
 * Forgets the probe's own hint (a teleport: the next probe scans the whole
 * lap unless the sim has a hint) and marks every wheel on track.
 *
 * @param {WheelProbe} probe
 */
export function resetWheelProbe(probe) {
    probe.counts[0] = 0;
    probe.counts[1] = SURFACE.TRACK;
    probe.counts[2] = -1;
    probe.surface.fill(SURFACE.TRACK);
}

/**
 * The hub of wheel `w` in WHEEL_ORDER, without building a key string.
 *
 * @param {object} wheels
 * @param {number} w
 * @returns {number[]}
 */
export function wheelHub(wheels, w) {
    return (w === 0 ? wheels.fl : w === 1 ? wheels.fr : w === 2 ? wheels.rl : wheels.rr).hub;
}

/**
 * Wheel `w`'s descriptor (WHEEL_ORDER).
 *
 * @param {object} wheels
 * @param {number} w
 * @returns {{hub: number[], radius: number, width: number, tread: number, rimRadius: number}}
 */
export function wheelAt(wheels, w) {
    return w === 0 ? wheels.fl : w === 1 ? wheels.fr : w === 2 ? wheels.rl : wheels.rr;
}
