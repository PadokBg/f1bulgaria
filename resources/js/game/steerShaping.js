/**
 * Steering assist for digital steering (W3.5, „Помощ при завиване“): a key or
 * an on-screen steering button is either down or up, and a held one always
 * asks for full lock. At speed full lock drives the front tyres far past
 * their peak slip (1.2–1.4× at 100–250 km/h): the car turns in with a lurch,
 * the rear steps out, and a keyboard or phone driver can only slide or tap.
 * The shaper turns the press into a request the tyres can carry:
 *
 * - a grip-matched ceiling: the steer at which the front axle reaches its
 *   peak slip angle in steady cornering (frontPeakSteer, solved from the
 *   two-axle model of physics.js, read at run time from PEAK_STEER_TABLE):
 *   about 0.80 of full lock at 100 km/h, 0.63–0.70 from 140 to 260 km/h and
 *   0.78 at 300 km/h, full lock below ~80 km/h. Past it the car gains at most
 *   1.5 % of cornering (the tyre curve is flat at its peak) and loses the
 *   stability;
 * - a press ramp: a fresh press starts at 0.4 of the ceiling (0.4 of full
 *   lock below ~80 km/h) and reaches the ceiling after 0.25 s held, so a tap
 *   is a small correction at any speed and a held key a full turn;
 * - no ramp into the slide: while the car moves sideways the way the press
 *   steers (body slip past `slideSlip`, the direction of physics.js's own
 *   counter-steer assist), the press gets the ceiling at once. Catching a
 *   slide, damping a weave or the second half of a chicane must not wait
 *   0.25 s; at speed the body slip of a cornering car points out of the
 *   corner, so an opposite press there is such a correction, while a turn-in
 *   from straight still ramps. Below ~80 km/h the kinematic slip points into
 *   the corner, so a tightening press starts at full lock, which cannot
 *   over-slip the front there;
 * - the 1/8 ladder: every output is k/8 of full lock (k = 1 … 8, the nearest
 *   step), written so that the sim's quantiser records exactly the ladder
 *   byte 128 ± round(k·127/8). The server can then still tell a digital trace
 *   from an analog one (isLadderSteerByte).
 *
 * Measured on the W3b input-proxy bench (autopilot brain, five tracks): the
 * roadmap's first formula, min(1, 0.9·grip(v)·L / (v²·δmax(v))), counts only
 * the kinematic wheel angle; in this car model the front peaks at a kinematic
 * demand of 1.0–1.4 above 100 km/h (body slip and the aero yaw damping), so
 * that ceiling sat near 90 % of the front's peak force and the shaped
 * keyboard understeered off the fast corners (+7–18 % on RBR and Spa). A
 * fixed 0.4 start tapped the car off Spa's Kemmel straight at 300 km/h.
 * Without the slide rule a late thumb (0.25 s reaction, the bench's
 * phone+lag) weaved itself off RBR, Spa and Silverstone (47–64 recoveries a
 * lap against 8–14 unshaped) and the LB-12 phone proxy (0.15 s) was only
 * even with no assist; with it both beat the unshaped buttons on the
 * benches (INPUT-handover.md §2).
 *
 * It shapes the request only: what reaches sim.tick() is recorded as played,
 * so the replay needs no rule of its own and SIM_VERSION does not move. It is
 * meant for digital input; a gamepad stick or tilt steering is never shaped
 * (Game.js writes them after the shaper or turns it off).
 *
 * Plain arithmetic only (no Math.sin/tan/pow): the same inputs give the same
 * output bits in every engine, so the benches that drive with it
 * (scripts/game/lib/human-driver.mjs) are reproducible across Node versions.
 * shape() allocates nothing (steer-shaping-selftest's TurboFan probe). Game
 * reaches only createSteerShaper; the model and the byte test stay out of
 * its chunk. Game-only: it imports physics.js, which the page must never reach.
 */

import { CAR } from './physics.js';

/** Steps of the ladder between straight and full lock on either side. */
export const STEER_LADDER = 8;

/**
 * The shaper's tuning:
 * - peakShare: the ceiling as a share of the front-peak steer (1 = at the peak)
 * - pressStart: where a fresh press starts, as a share of the ceiling
 * - rampSeconds: how long a held press takes from there to the ceiling
 * - slideSlip: body slip (rad, lateral / forward speed) on the press's side
 *   past which the press skips the ramp. 0.02 is the knee of the W3b sweep:
 *   0.01–0.015 helped the phone rows a little more but left the keyboard's
 *   Spa laps 4–6 % slower with 4–5× its wall contacts; 0.025–0.03 gave back
 *   a third to a half of the phone proxy's gain
 */
export const STEER_SHAPING = Object.freeze({
    peakShare: 1,
    pressStart: 0.4,
    rampSeconds: 0.25,
    slideSlip: 0.02,
});

/**
 * |byte − 128| of the ladder's steps k = 0 … 8: k·127/8 rounded half up on
 * the magnitude, so both sides use the same offsets (Math.round(−63.5) would
 * give −63 on the left and 64 on the right).
 */
const LADDER = [0, 16, 32, 48, 64, 79, 95, 111, 127];

/** m/s between the entries of PEAK_STEER_TABLE. */
export const PEAK_STEP = 5;

/**
 * frontPeakSteer at 0, 5, 10 … 100 m/s, rounded to 3 decimals and capped at
 * 1.5 (full lock never reaches the front's peak there). Interpolated linearly
 * it stays within 0.011 of the model; steer-shaping-selftest pins it to the
 * model (and prints it again with --print-table after a car-model change).
 * A typed array, read only: a frozen array kept V8 from inlining
 * steerCeiling, and every call then boxed its result.
 */
export const PEAK_STEER_TABLE = Float64Array.of(
    1.5, 1.5, 1.5, 1.309, 1.052, 0.86, 0.764, 0.699, 0.658, 0.637, 0.633,
    0.644, 0.67, 0.673, 0.687, 0.712, 0.75, 0.801, 0.9, 1.01, 1.128,
);

/**
 * Whether a recorded steer byte (Math.round(steer · 127) + 128, sim.js
 * pushTraceInput) is a step of the 1/8 ladder. Today's unshaped keys and
 * buttons (1, 128, 255) are on it; any other value means analog steering.
 *
 * @param {number} byte
 * @returns {boolean}
 */
export function isLadderSteerByte(byte) {
    if (!Number.isInteger(byte) || byte < 1 || byte > 255) {
        return false;
    }
    const offset = byte < 128 ? 128 - byte : byte - 128;
    return LADDER[Math.round((offset * STEER_LADDER) / 127)] === offset;
}

/**
 * The ceiling of the shaped request at a speed: peakShare of the front-peak
 * steer (PEAK_STEER_TABLE, interpolated), at most 1. Not rounded to the ladder.
 *
 * @param {number} speedMs Forward speed, m/s (either sign)
 * @param {number} [peakShare]
 * @returns {number} In (0, 1]
 */
export function steerCeiling(speedMs, peakShare = STEER_SHAPING.peakShare) {
    const table = PEAK_STEER_TABLE;
    const last = table.length - 1;
    const x = (speedMs < 0 ? -speedMs : speedMs) / PEAK_STEP;
    let peak = table[last];
    // NaN and speeds past the table read its last entry.
    if (x < last) {
        const i = Math.floor(x);
        peak = table[i] + (table[i + 1] - table[i]) * (x - i);
    }
    const ceiling = peakShare * peak;
    return ceiling < 1 ? ceiling : 1;
}

// Slots of the per-shaper state (a typed array: a closure-captured `let`
// boxes every double stored into it).
const SIDE = 0;
const HELD = 1;

/**
 * @typedef {object} SteerShaper
 * @property {(raw: number, speedMs: number, dtS: number, lateralMs?: number) => number} shape
 *           raw: the digital request (≤ −0.5 one way, ≥ 0.5 the other, else
 *           straight); speedMs: forward speed (state.vForward); dtS: time
 *           since the previous call (a frame, or one sim tick); lateralMs:
 *           the car's sideways speed (state.vLateral) in raw's own sign, so
 *           that a positive raw steers toward positive lateralMs (the sim's
 *           frame as is; Game.js negates both, because it negates the
 *           steer). Omitted = 0: no slide, every press ramps. Returns the
 *           shaped request, a ladder step in [−1, 1] with raw's sign
 * @property {() => void} reset  No press in progress
 */

/**
 * @param {Partial<typeof STEER_SHAPING>} [params]
 * @returns {SteerShaper}
 */
export function createSteerShaper(params = STEER_SHAPING) {
    const { peakShare, pressStart, rampSeconds, slideSlip } = { ...STEER_SHAPING, ...params };
    const state = new Float64Array(2);

    return {
        shape(raw, speedMs, dtS, lateralMs = 0) {
            const side = raw >= 0.5 ? 1 : raw <= -0.5 ? -1 : 0;
            if (side === 0) {
                state[SIDE] = 0;
                state[HELD] = 0;
                return 0;
            }
            if (side !== state[SIDE]) {
                // A fresh press, or a flip to the other side: the ramp starts over.
                state[SIDE] = side;
                state[HELD] = 0;
            } else if (dtS > 0 && dtS < Infinity) {
                state[HELD] += dtS;
            }
            // Into the slide (body slip past slideSlip on the press's side, the
            // speed floored at 3 m/s as physics.js does): the ceiling at once.
            // Not latched: once the slide is caught the press carries on along
            // its ramp (a latch lost a fifth of the late thumb's valid laps).
            const speed = speedMs < 0 ? -speedMs : speedMs;
            const intoSlide = side * lateralMs > slideSlip * (speed > 3 ? speed : 3);
            // On the ladder: the ceiling's nearest step, a press starting on the
            // step at or under pressStart of it (a tap at 300 km/h is 2/8, not a
            // rounding coin flip between 2/8 and 3/8), whole steps in between.
            const ceiling = steerCeiling(speedMs, peakShare) * STEER_LADDER;
            const top = Math.round(ceiling);
            const start = Math.floor(pressStart * ceiling);
            const progress = intoSlide || state[HELD] >= rampSeconds ? 1 : state[HELD] / rampSeconds;
            const step = start + Math.floor((top - start) * progress);
            return (side * LADDER[step < 1 ? 1 : step > STEER_LADDER ? STEER_LADDER : step]) / 127;
        },

        reset() {
            state[SIDE] = 0;
            state[HELD] = 0;
        },
    };
}

/** physics.js's GRAVITY (not exported there). */
const GRAVITY = 9.81;

/**
 * The steering request (share of full lock, before the speed falloff of
 * physics.js) at which the front axle reaches its peak slip angle in steady
 * cornering on flat dry asphalt, coasting: physics.js step() solved for
 * yawAccel = 0 and latAccel = 0 with the front at gripPeakSlipFront. The
 * coasting load shift (drag, rolling resistance, engine braking) and the
 * counter-steer assist are in it; the rear's slip comes from its tyre curve
 * (six Newton steps). Above 1 at low speed: full lock never reaches the
 * front's peak there. The source of PEAK_STEER_TABLE (Game reads the table;
 * steer-shaping-selftest checks this model against a skidpad of physics.js).
 *
 * @param {number} speedMs Forward speed, m/s (either sign)
 * @returns {number} > 0; Infinity at a standstill
 */
export function frontPeakSteer(speedMs) {
    const speed = speedMs < 0 ? -speedMs : speedMs;
    if (!(speed > CAR.lowSpeedThreshold) || speed === Infinity) {
        // Kinematic steering below the threshold (and junk input): nothing to limit.
        return Infinity;
    }
    const length = CAR.wheelbase;
    const front = length * (1 - CAR.staticFrontLoad);
    const rear = length * CAR.staticFrontLoad;
    const downforce = CAR.downforceCoef * speed * speed;
    const grip = CAR.baseGrip + downforce;

    const coastAccel = -CAR.drag * speed * speed - CAR.rollingResistance * speed - CAR.engineBraking * (speed < CAR.engineBrakingSpeed ? speed / CAR.engineBrakingSpeed : 1);
    const shift = clamp((CAR.cgHeight / length) * (coastAccel / (GRAVITY + downforce)), -CAR.maxLoadTransfer, CAR.maxLoadTransfer);
    const loadF = clamp(CAR.staticFrontLoad - shift, 0.1, 0.9);

    const speedRatio = speed / CAR.maxSpeed;
    const damping = CAR.yawDamping + CAR.yawDampingAero * speedRatio * speedRatio * speedRatio;
    const inertia = front * rear * CAR.yawInertiaFactor;
    const frontAccel = grip * loadF;
    let yawRate = (length * frontAccel) / (rear * speed + inertia * damping);
    if (yawRate > CAR.maxYawRate) {
        yawRate = CAR.maxYawRate;
    }
    const rearUse = (yawRate * speed - frontAccel) / (grip * (1 - loadF));
    const lateral = rear * yawRate - inverseTyreCurve(rearUse, CAR.tyreFalloffRear) * CAR.gripPeakSlipRear * speed;

    const beta = lateral / (speed > 3 ? speed : 3);
    const assistBeta = beta - clamp(beta, -CAR.counterSteerDeadband, CAR.counterSteerDeadband);
    const assistFade = clamp((CAR.counterSteerFadeEnd - speed) / (CAR.counterSteerFadeEnd - CAR.counterSteerFadeStart), 0, 1);
    const wheel = CAR.gripPeakSlipFront + (lateral + front * yawRate) / speed - CAR.counterSteerGain * assistFade * assistBeta;
    return (wheel * (1 + CAR.steerSpeedFalloff * speed)) / CAR.maxSteerAngle;
}

/**
 * The tyre slip (share of the peak slip, signed) at which physics.js's tyre
 * curve, (1 − w)·min(|s|, 1) + w·2|s| / (1 + s²), gives `use` of the axle's
 * grip; ±1 at or past the peak. Six Newton steps from the linear guess: the
 * curve is concave and rising on [0, 1], so they converge without a test.
 *
 * @param {number} use
 * @param {number} falloff The axle's w (tyreFalloffFront / tyreFalloffRear)
 * @returns {number}
 */
function inverseTyreCurve(use, falloff) {
    const target = use < 0 ? -use : use;
    if (!(target < 1)) {
        return use < 0 ? -1 : 1;
    }
    let slip = target / (1 + falloff);
    for (let i = 0; i < 6; i++) {
        const q = 1 + slip * slip;
        const value = (1 - falloff) * slip + (2 * falloff * slip) / q - target;
        const slope = 1 - falloff + (2 * falloff * (1 - slip * slip)) / (q * q);
        slip = clamp(slip - value / slope, 0, 1);
    }
    return use < 0 ? -slip : slip;
}

function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
}
