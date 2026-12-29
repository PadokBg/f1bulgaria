/**
 * Active aero, 2026 (car wave 5, plan W5-1 / W5-2; P26 spec §1.3 "Front wing,
 * active" / "Rear wing, active", contract `extras.padok.aero`): which mode a
 * car shows and how far its flaps have moved. Presentation only: the sim
 * never reads it, so no RACE_VERSION is involved.
 *
 * - Straight Mode (flaps open) when v >= 55 m/s, throttle >= 0.95,
 *   |steer| < 0.08 and brake <= 0.02 have all held for 0.25 s.
 * - Corner Mode at once on brake > 0.02 or v < 50 m/s (a coast-down, a spin
 *   or a recovery never leaves the flaps open), and on |steer| >= 0.12 held
 *   0.15 s: a real Straight Mode does not drop out on a lane change's flick.
 *   After a steer exit the entry needs 1 s of its conditions, not 0.25 s, so
 *   a car weaving down a straight never shuts and reopens its flaps within a
 *   second (a bot's lane change did, 0.75 s apart: car wave 5 review).
 * - Throttle is an entry condition only: a replay's throttle is binary
 *   (acceleration > 0.5 m/s²) and drops to 0 near top speed, which must not
 *   close the flaps on the straight.
 * - The flaps move linearly over `aero.transitionS` (0.35 s); the car's
 *   paint uniform `uAero` carries smoothstep of that progress (carPaint's
 *   corner patch rotates parts 1..3 by uAero × their straight angle).
 *
 * One AERO_STRIDE Float64Array per car. Nothing fractional crosses a call
 * (an uninlined call boxes every fractional argument and result): the caller
 * writes the AERO_IN slots, stepAero reads and writes the slots itself and
 * the only object write is `uAero.value`, when it changed (the rearLights.js
 * discipline). No three.js here: Node selftests and carPaint share it.
 */

/** The mode rule (m/s, pedal 0..1, steer −1..1, s). */
export const AERO_RULE = Object.freeze({
    enterSpeed: 55,
    exitSpeed: 50,
    throttle: 0.95,
    brake: 0.02,
    steerIn: 0.08,
    steerOut: 0.12,
    steerHold: 0.15,
    hold: 0.25,
    reentry: 1,
    dtMax: 0.1,
});

const MODE = 0;
const HOLD = 1;
const T = 2;
const DT = 3;
const SPEED = 4;
const THROTTLE = 5;
const BRAKE = 6;
const STEER = 7;
const STEERING = 8;

/** Slots the caller writes before stepAero: frame time (s), forward speed (m/s), pedals 0..1, steer −1..1. */
export const AERO_IN = Object.freeze({ DT, SPEED, THROTTLE, BRAKE, STEER });

/**
 * Outputs: MODE 0 Corner / 1 Straight, HOLD = how long the entry conditions have held (s; from
 * hold − reentry after a steer exit), T = linear progress 0..1, STEERING = how long |steer| has
 * stayed at or over steerOut (s).
 */
export const AERO_OUT = Object.freeze({ MODE, HOLD, T, STEERING });

/** Floats per car. */
export const AERO_STRIDE = 9;

/**
 * @typedef {object} CarAero
 * @property {Float64Array} buf  AERO_STRIDE slots (AERO_IN, AERO_OUT)
 * @property {{value: number}} uAero  The paint's uniform (carPaint CornerUniforms.uAero): 0 Corner … 1 Straight, eased
 * @property {number} rate  1 / aero.transitionS: progress per second
 */

/**
 * A car's machine in Corner Mode at rest, on its paint's uAero (a new
 * paint's starts at 0; resetAero closes a used one).
 *
 * @param {{aero: {transitionS: number}}} padok  template.padok
 * @param {{value: number}} uAero  The car paint's uAero (applyCornerPatch)
 * @returns {CarAero}
 */
export function createAero(padok, uAero) {
    return { buf: new Float64Array(AERO_STRIDE), uAero, rate: 1 / padok.aero.transitionS };
}

/**
 * One frame from the AERO_IN slots: the mode machine, the progress and
 * uAero.value = smoothstep(progress), written only when it changed.
 * Allocation-free.
 *
 * @param {CarAero} aero
 */
export function stepAero(aero) {
    const buf = aero.buf;
    const dt = Math.min(buf[DT], AERO_RULE.dtMax);
    const speed = buf[SPEED];
    const steer = Math.abs(buf[STEER]);
    buf[STEERING] = steer >= AERO_RULE.steerOut ? buf[STEERING] + dt : 0;
    if (buf[BRAKE] > AERO_RULE.brake || speed < AERO_RULE.exitSpeed) {
        buf[MODE] = 0;
        buf[HOLD] = 0;
    } else if (buf[STEERING] >= AERO_RULE.steerHold) {
        // A corner taken without braking: leaving Straight Mode here arms the longer re-entry.
        buf[HOLD] = buf[MODE] === 1 ? AERO_RULE.hold - AERO_RULE.reentry : Math.min(buf[HOLD], 0);
        buf[MODE] = 0;
    } else if (speed >= AERO_RULE.enterSpeed && buf[THROTTLE] >= AERO_RULE.throttle && steer < AERO_RULE.steerIn) {
        buf[HOLD] += dt;
        if (buf[HOLD] >= AERO_RULE.hold) {
            buf[MODE] = 1;
        }
    } else {
        // Between the steer thresholds (or under full throttle) Straight Mode holds; Corner Mode's count
        // starts over, a steer exit's longer re-entry kept.
        buf[HOLD] = Math.min(buf[HOLD], 0);
    }
    const t = buf[T];
    if (t !== buf[MODE]) {
        const next = Math.min(Math.max(t + (buf[MODE] ? dt : -dt) * aero.rate, 0), 1);
        buf[T] = next;
        aero.uAero.value = next * next * (3 - 2 * next);
    }
}

/**
 * Corner Mode at rest: the slots zeroed, uAero.value 0 (grid, replay start, reset).
 *
 * @param {CarAero} aero
 */
export function resetAero(aero) {
    aero.buf.fill(0);
    aero.uAero.value = 0;
}

/**
 * @typedef {object} AeroFlap One moving flap of `extras.padok.aero`
 * @property {number} partId  The aPadok part id (1 front left, 2 front right, 3 rear)
 * @property {number[]} pivot  Body frame (m)
 * @property {number[]} axis   Unit (the contract writes unit axes; car-aero-selftest checks); right-hand rule
 * @property {number} straight  The Straight-Mode angle (rad, signed)
 */

/**
 * The moving flaps of `extras.padok.aero`: every entry with an integer
 * partId, by ascending part id, which must be exactly 1, 2, 3 (or this
 * throws: the paint's GLSL indexes three flaps by part id − 1). An entry
 * without its own pivot (fwFlapR before contract wave 5 gave only its
 * mirror rule) is built from fwFlapL by that rule: pivot (−x, y, z), axis
 * (ax, −ay, −az), the same angle. The contract's own objects otherwise
 * (never mutated).
 *
 * @param {{aero: object}} padok
 * @returns {AeroFlap[]}
 */
export function aeroFlaps(padok) {
    const left = padok.aero.fwFlapL;
    // (x, y, z) · (sign, −1, −1): the mirror rule's pivot (sign −1) and axis (sign 1).
    const mirror = (v, sign) => [v[0] * sign, -v[1] * sign, -v[2] * sign];
    // transitionS and signRule are no objects: their partId reads undefined.
    return Object.values(padok.aero)
        .filter((entry) => Number.isInteger(entry.partId))
        .sort((a, b) => a.partId - b.partId)
        .map((entry, i, flaps) => {
            if (entry.partId !== i + 1 || flaps.length !== 3) {
                throw new Error('carAero: flap part ids');
            }
            return entry.pivot ? entry : { ...left, partId: entry.partId, pivot: mirror(left.pivot, -1), axis: mirror(left.axis, 1) };
        });
}

/**
 * Test-only CPU mirror of the paint's flap transform (tree-shaken from the
 * build): part `partId` at eased position t (uAero) as a column-major 4×4,
 * p' = R · (p − pivot) + pivot with R = cos·I + sin·[k]× + (1 − cos)·k kᵀ.
 *
 * @param {{aero: object}} padok
 * @param {number} partId
 * @param {number} t  0 Corner … 1 Straight (the uniform's value)
 * @param {{elements: number[]}|number[]} out  A THREE.Matrix4 or a 16-array
 * @returns {{elements: number[]}|number[]} out
 */
export function flapMatrix(padok, partId, t, out) {
    const flap = aeroFlaps(padok).find((entry) => entry.partId === partId);
    if (!flap) {
        throw new Error(`carAero: no flap with part id ${partId}`);
    }
    const [x, y, z] = flap.axis;
    const angle = t * flap.straight;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const k = 1 - c;
    // Rows of R.
    const r = [
        [c + k * x * x, k * x * y - s * z, k * x * z + s * y],
        [k * y * x + s * z, c + k * y * y, k * y * z - s * x],
        [k * z * x - s * y, k * z * y + s * x, c + k * z * z],
    ];
    const e = out.elements ?? out;
    const p = flap.pivot;
    for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
            e[col * 4 + row] = r[row][col];
        }
        e[12 + row] = p[row] - (r[row][0] * p[0] + r[row][1] * p[1] + r[row][2] * p[2]);
        e[row * 4 + 3] = 0;
    }
    e[15] = 1;
    return out;
}
