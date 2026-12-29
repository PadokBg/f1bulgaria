/**
 * Car life (living cockpit, car spec CL F1/F2): the small chassis motions a
 * parked or launching F1 car shows that the rigid rig does not. Pure: no
 * three.js, no side effects, never reads or writes sim state; car.js feeds
 * it plain numbers and adds its outputs on top of the quasi-static pose.
 *
 * - Engine buzz: value noise (38 ms cells plus 21 ms cells at half weight,
 *   normalised to RMS 1) on the sprung body's pitch, roll and lift, and on
 *   the steering column (30 ms cells). The camera (camera.js, CAM) takes
 *   BUZZ_HEAD_ISOLATION of it back out of the head.
 * - Torque roll: a 3.2 Hz, ζ 0.22 roll spring driven by the rate of the
 *   smoothed revs (blips on the grid, each start light), fading out by 12 m/s.
 * - Pitch transient: a 3.4 Hz, ζ 0.38 spring kicked nose-up on the launch
 *   edge (interpolated inside the frame) and nose-down on upshifts into
 *   2nd–6th; plus a ~3 mm heave dip on the launch edge, on its own
 *   substepped copy of car.js's heave spring (car.js integrates its heave
 *   once a frame, which would swallow an impulse at 30 Hz).
 * - Clutch judder below 8 m/s under throttle, and a spin extra.
 *
 * Every spring runs on a fixed 1/240 s substep, so 30, 60 and 144 Hz agree;
 * the noise is sampled at the frame's own clock. All scalar state lives in
 * one Float64Array per rig (closure doubles are boxed by V8), so a frame
 * allocates nothing.
 *
 * Signs follow three.js on the rig body (+Z forward): rotation.x > 0 is nose
 * down, rotation.z > 0 lifts the driver's left (+X) side.
 */

/** Spring substep (s). */
export const LIFE_SUBSTEP = 1 / 240;

/** Share of the body buzz the head cancels (camera.js subtracts it after head scaling, CL F1.2). */
export const BUZZ_HEAD_ISOLATION = 0.45;

/** The redline the buzz amplitude is normalised to (drivetrain SHIFT_RPM). */
export const LIFE_REDLINE_RPM = 12200;

const DEG = Math.PI / 180;

/** Tuning (CL F1/F2; estimates unless the spec says sourced). */
export const LIFE = Object.freeze({
    buzz: Object.freeze({
        cell: 0.038,
        fineCell: 0.021,
        fineWeight: 0.5,
        /** RMS at amplitude 1. */
        pitch: 0.030 * DEG,
        roll: 0.035 * DEG,
        lift: 0.00035,
        /** a = (idle + (1 - idle)(rpm/redline)²)(1 - speedCut·smoothstep(speedFrom, speedTo, v)). */
        idle: 0.35,
        speedCut: 0.7,
        speedFrom: 3,
        speedTo: 20,
    }),
    column: Object.freeze({ cell: 0.030, rms: 0.12 * DEG }),
    torqueRoll: Object.freeze({
        hz: 3.2,
        zeta: 0.22,
        /** Time constant of the smoothed revs (s). */
        tau: 0.06,
        /**
         * Steady roll per smoothed rev rate, and the rate the drive saturates
         * at (rpm/s). Calibrated on the selftest cases: a start light
         * (+350 rpm) twitches 0.060°, a 0.15 s blip 8800→11 000 peaks at
         * 0.089°, and any sustained rise above 3000 rpm/s holds 0.06°. The
         * spec's linear numbers (0.08° at 8000 rpm/s, ±0.035° on the grid
         * wave) cannot hold together with the twitch and the blip in a
         * linear spring; the saturation keeps the blip a twitch, not a slam.
         */
        perRate: (0.08 * DEG) / 4000,
        rateCap: 3000,
        cap: 0.25 * DEG,
        fadeFrom: 3,
        fadeTo: 12,
        /**
         * Rising revs roll the car to the driver's left, lowering the +X side
         * (rotation.z < 0). An estimate: no source gives the crank direction.
         */
        direction: -1,
    }),
    pitch: Object.freeze({ hz: 3.4, zeta: 0.38 }),
    launch: Object.freeze({
        /** gLong crossing (m/s²) below maxSpeed (m/s) while armed. */
        g: 6,
        maxSpeed: 4,
        /** Nose-up velocity impulse (rad/s): a 0.41° transient on its own. */
        impulse: 0.25,
        rearmSpeed: 1,
        rearmG: 2,
        rearmHold: 0.5,
        /** Depth of the heave dip on the edge (m), on car.js's heave spring (HEAVE_OMEGA 18 rad/s, HEAVE_ZETA 0.95). */
        heaveDip: 0.003,
        heaveOmega: 18,
        heaveZeta: 0.95,
    }),
    upshift: Object.freeze({
        /** Nose-down velocity impulse (rad/s) by the gear shifted INTO; none into 7th and 8th. */
        impulse: Object.freeze([0, 0, 0.073, 0.055, 0.036, 0.024, 0.012, 0, 0]),
        minThrottle: 0.8,
        minG: 4,
    }),
    judder: Object.freeze({
        cell: 0.09,
        pitch: 0.03 * DEG,
        roll: 0.05 * DEG,
        /** Clutch slip below this speed (m/s; drivetrain CLUTCH_SPEED, not exported there). */
        speed: 8,
        minThrottle: 0.5,
        spinMin: 0.15,
        spinMaxSpeed: 30,
    }),
    /** Upshift kicks are ignored this long after a snap or a recovery release (s). */
    guard: 0.4,
    /** A frame this long (s) or longer resets every transient. */
    resetDt: 0.25,
});

/** Output slots of a life state (read-only for car.js and the tests). */
export const LIFE_OUT = Object.freeze({
    /** Pitch transient + judder (rad), × motionScale. */
    PITCH: 0,
    /** Torque roll + judder (rad), × motionScale. */
    ROLL: 1,
    BUZZ_PITCH: 2,
    BUZZ_ROLL: 3,
    /** Body lift (m). */
    BUZZ_LIFT: 4,
    /** Steering-column rotation (rad). */
    COLUMN: 5,
    /** The launch heave dip (m, negative = down), × motionScale. */
    HEAVE: 6,
    /** The pitch spring alone (rad), × motionScale. */
    SPRING_PITCH: 7,
    /** The torque roll alone (rad), × motionScale. */
    TORQUE_ROLL: 8,
    /** Launch edges so far (counter). */
    LAUNCHES: 9,
    /** Upshift kicks so far (counter). */
    KICKS: 10,
    /** Seconds since the last launch edge (-1 before any). */
    SINCE_LAUNCH: 11,
});

/**
 * Input slots: the caller writes this frame's numbers here, then calls
 * advanceLife(state, life). Doubles handed to (or returned from) a call
 * TurboFan does not inline are boxed into fresh heap numbers, and
 * updateCarRig is far too big to inline advanceLife, so nothing fractional
 * crosses a call boundary in this module (the headMotion.js pattern).
 */
export const LIFE_IN = Object.freeze({
    /** Frame time (s). */
    DT: 12,
    /** vForward (m/s). */
    SPEED: 13,
    /** Longitudinal acceleration (m/s²), the sim's out.ax. */
    G_LONG: 14,
    /** The ramped pedal, 0..1. */
    THROTTLE: 15,
    /** Rear wheelspin, 0..1. */
    SPIN: 16,
});

// Internal slots, after the inputs.
const INIT = 17;
const SEED = 18;
const CLOCK = 19;
const LAG = 20;
const P_X = 21;
const P_V = 22;
const R_X = 23;
const R_V = 24;
const RPM_SMOOTH = 25;
const RPM_PREV = 26;
const G_PREV = 27;
const ARMED = 28;
const ARM_TIME = 29;
const GUARD = 30;
const PEND_J = 31;
const PEND_T = 32;
const REC_PREV = 33;
const RPM = 34;
/** Noise helper result. */
const NOISE_OUT = 35;
const H_X = 36;
const H_V = 37;
const PEND_H = 38;

/** Floats per life state. */
export const LIFE_STRIDE = 39;

const TWO_PI = Math.PI * 2;
const PITCH_OMEGA = TWO_PI * LIFE.pitch.hz;
const ROLL_OMEGA = TWO_PI * LIFE.torqueRoll.hz;
const RPM_BLEND = 1 - Math.exp(-LIFE_SUBSTEP / LIFE.torqueRoll.tau);
const ROLL_GAIN = LIFE.torqueRoll.perRate * ROLL_OMEGA * ROLL_OMEGA;
const HEAVE_OMEGA = LIFE.launch.heaveOmega;
const HEAVE_ZETA = LIFE.launch.heaveZeta;

/**
 * The velocity kick that makes the (underdamped) heave spring dip
 * LIFE.launch.heaveDip deep: its peak per unit velocity is
 * e^(-ζωt*)·sin(ω_d t*)/ω_d at t* = atan(ω_d/(ζω))/ω_d; the semi-implicit
 * substep damps the kick by 2ζω·h in its first step, which the kick makes up.
 */
const HEAVE_KICK = (() => {
    const damped = HEAVE_OMEGA * Math.sqrt(1 - HEAVE_ZETA * HEAVE_ZETA);
    const peakAt = Math.atan(damped / (HEAVE_ZETA * HEAVE_OMEGA)) / damped;
    const perVelocity = (Math.exp(-HEAVE_ZETA * HEAVE_OMEGA * peakAt) * Math.sin(damped * peakAt)) / damped;
    return LIFE.launch.heaveDip / perVelocity / (1 - 2 * HEAVE_ZETA * HEAVE_OMEGA * LIFE_SUBSTEP);
})();

/**
 * RMS of one octave of this value noise: lattice values uniform in [-1, 1]
 * (variance 1/3), smoothstep-blended, so E[v²] = (1/3)·∫(1 - 2w + 2w²)du
 * = (1/3)·(26/35).
 */
const OCTAVE_RMS = Math.sqrt(26 / 105);
const BUZZ_NORM = 1 / (OCTAVE_RMS * Math.sqrt(1 + LIFE.buzz.fineWeight * LIFE.buzz.fineWeight));
const OCTAVE_NORM = 1 / OCTAVE_RMS;

/** Noise cells by index (the helpers take the index, not the double). */
const CELLS = new Float64Array([LIFE.buzz.cell, LIFE.buzz.fineCell, LIFE.column.cell, LIFE.judder.cell]);
const CELL_BUZZ = 0;
const CELL_FINE = 1;
const CELL_COLUMN = 2;
const CELL_JUDDER = 3;

/** hash() spans [-HASH_SCALE, HASH_SCALE). */
const HASH_SCALE = 536870912;

/**
 * The per-frame input of the life model (`dyn.life`): Game fills one per rig
 * and passes it every frame. `shifted` is the previous frame's guarded
 * drivetrain shift (+1 up, -1 down, 0), `gear` the gear after it, `snap` true
 * on a teleport frame, `recovering` the sim's recovery flag (its falling edge
 * is the release). `seed` decorrelates this rig's noise from the others'
 * (Game: 0 for the player, the opponent's index + 1 for a rival); car.js
 * reads it once, when it creates the rig's life state.
 *
 * @param {number} [seed]
 * @returns {{rpm: number, motionScale: number, shifted: number, gear: number, snap: boolean, recovering: boolean, seed: number}}
 */
export function createLife(seed = 0) {
    return { rpm: 0, motionScale: 1, shifted: 0, gear: 0, snap: false, recovering: false, seed: seed | 0 };
}

/**
 * @param {number} [seed]  Any integer; decorrelates the rigs' noise
 * @returns {Float64Array}
 */
export function createLifeState(seed = 0) {
    const state = new Float64Array(LIFE_STRIDE);
    state[SEED] = seed | 0;
    state[LIFE_OUT.SINCE_LAUNCH] = -1;
    return state;
}

/**
 * Forgets every transient and edge detector (the next advanceLife starts
 * from rest); the noise clock and the counters stay.
 *
 * @param {Float64Array} state
 */
export function resetLife(state) {
    state[INIT] = 0;
}

/**
 * Advances one rig's life by a frame from the LIFE_IN slots and writes its
 * outputs (LIFE_OUT).
 *
 * @param {Float64Array} s  createLifeState, its LIFE_IN slots filled
 * @param {{rpm: number, motionScale: number, shifted: number, gear: number, snap: boolean, recovering?: boolean}} life
 */
export function advanceLife(s, life) {
    const dt = s[LIFE_IN.DT];
    const vForward = s[LIFE_IN.SPEED];
    const gLong = s[LIFE_IN.G_LONG];
    const throttle = s[LIFE_IN.THROTTLE];
    const spin = s[LIFE_IN.SPIN];
    s[RPM] = life.rpm > 0 ? life.rpm : 0;
    const rpm = s[RPM];
    const scale = life.motionScale > 0 ? life.motionScale : 0;
    const speed = vForward < 0 ? -vForward : vForward;
    const recovering = life.recovering === true ? 1 : 0;
    const released = s[REC_PREV] === 1 && recovering === 0;
    s[REC_PREV] = recovering;

    if (s[INIT] === 0) {
        restart(s);
        // A fresh rig stands still: the first standing start counts.
        s[ARMED] = 1;
    }
    if (dt >= LIFE.resetDt || life.snap === true || released) {
        restart(s);
        s[GUARD] = LIFE.guard;
    }
    const step = dt > 0 && dt < LIFE.resetDt ? dt : 0;
    s[CLOCK] += step;
    s[GUARD] = s[GUARD] > step ? s[GUARD] - step : 0;
    if (s[LIFE_OUT.SINCE_LAUNCH] >= 0) {
        s[LIFE_OUT.SINCE_LAUNCH] += step;
    }

    // Edges, timed from the spring clock (which trails the frame by LAG).
    const lagBefore = s[LAG];
    const launch = LIFE.launch;
    const gPrev = s[G_PREV];
    if (s[ARMED] === 1 && speed < launch.maxSpeed && gPrev <= launch.g && gLong > launch.g && step > 0) {
        const f = (launch.g - gPrev) / (gLong - gPrev);
        const at = lagBefore + f * step;
        if (s[PEND_J] === 0 || at < s[PEND_T]) {
            s[PEND_T] = at;
        }
        s[PEND_J] -= launch.impulse;
        s[PEND_H] -= HEAVE_KICK;
        s[ARMED] = 0;
        s[ARM_TIME] = 0;
        s[LIFE_OUT.LAUNCHES] += 1;
        s[LIFE_OUT.SINCE_LAUNCH] = (1 - f) * step;
    }
    s[G_PREV] = gLong;
    if (s[ARMED] === 0) {
        if (speed < launch.rearmSpeed && gLong < launch.rearmG) {
            s[ARM_TIME] += step;
            if (s[ARM_TIME] >= launch.rearmHold) {
                s[ARMED] = 1;
            }
        } else {
            s[ARM_TIME] = 0;
        }
    }
    const upshift = LIFE.upshift;
    const gear = life.gear | 0;
    if (life.shifted > 0 && s[GUARD] === 0 && throttle > upshift.minThrottle && gLong > upshift.minG
        && gear >= 2 && gear < upshift.impulse.length && upshift.impulse[gear] > 0) {
        if (s[PEND_J] === 0 || lagBefore < s[PEND_T]) {
            s[PEND_T] = lagBefore;
        }
        s[PEND_J] += upshift.impulse[gear];
        s[LIFE_OUT.KICKS] += 1;
    }

    // Springs on the fixed substep; the revs are interpolated across the frame.
    const roll = LIFE.torqueRoll;
    const rpmFrom = s[RPM_PREV];
    let lag = lagBefore + step;
    let sinceFrameStart = LIFE_SUBSTEP - lagBefore;
    let px = s[P_X];
    let pv = s[P_V];
    let rx = s[R_X];
    let rv = s[R_V];
    let rpmSmooth = s[RPM_SMOOTH];
    let hx = s[H_X];
    let hv = s[H_V];
    const heaveDamp = 2 * HEAVE_ZETA * HEAVE_OMEGA;
    const heaveStiff = HEAVE_OMEGA * HEAVE_OMEGA;
    const pitchDamp = 2 * LIFE.pitch.zeta * PITCH_OMEGA;
    const pitchStiff = PITCH_OMEGA * PITCH_OMEGA;
    const rollDamp = 2 * roll.zeta * ROLL_OMEGA;
    const rollStiff = ROLL_OMEGA * ROLL_OMEGA;
    const rateCap = roll.rateCap;
    const rollDrive = roll.direction * ROLL_GAIN;
    while (lag >= LIFE_SUBSTEP) {
        if (s[PEND_J] !== 0) {
            if (s[PEND_T] < LIFE_SUBSTEP) {
                pv += s[PEND_J];
                hv += s[PEND_H];
                s[PEND_J] = 0;
                s[PEND_H] = 0;
            } else {
                s[PEND_T] -= LIFE_SUBSTEP;
            }
        }
        const phase = step > 0 && sinceFrameStart < step ? sinceFrameStart / step : 1;
        const rpmNow = rpmFrom + (rpm - rpmFrom) * phase;
        rpmSmooth += (rpmNow - rpmSmooth) * RPM_BLEND;
        let rate = (rpmNow - rpmSmooth) / roll.tau;
        rate = rate > rateCap ? rateCap : rate < -rateCap ? -rateCap : rate;
        rv += (rollDrive * rate - rollStiff * rx - rollDamp * rv) * LIFE_SUBSTEP;
        rx += rv * LIFE_SUBSTEP;
        pv += (-pitchStiff * px - pitchDamp * pv) * LIFE_SUBSTEP;
        px += pv * LIFE_SUBSTEP;
        hv += (-heaveStiff * hx - heaveDamp * hv) * LIFE_SUBSTEP;
        hx += hv * LIFE_SUBSTEP;
        lag -= LIFE_SUBSTEP;
        sinceFrameStart += LIFE_SUBSTEP;
    }
    s[P_X] = px;
    s[P_V] = pv;
    s[R_X] = rx;
    s[R_V] = rv;
    s[RPM_SMOOTH] = rpmSmooth;
    s[RPM_PREV] = rpm;
    s[H_X] = hx;
    s[H_V] = hv;
    s[LAG] = lag;

    // Outputs at the frame's time (the springs extrapolated over the lag).
    const springPitch = (px + pv * lag) * scale;
    let torqueRoll = rx + rv * lag;
    torqueRoll = torqueRoll > roll.cap ? roll.cap : torqueRoll < -roll.cap ? -roll.cap : torqueRoll;
    let fade = (speed - roll.fadeFrom) / (roll.fadeTo - roll.fadeFrom);
    fade = fade < 0 ? 0 : fade > 1 ? 1 : fade;
    torqueRoll *= (1 - fade * fade * (3 - 2 * fade)) * scale;

    const judder = LIFE.judder;
    const channel = (s[SEED] | 0) * 8;
    let slip = speed < judder.speed && throttle > judder.minThrottle ? (1 - speed / judder.speed) * throttle : 0;
    const spinExtra = spin > judder.spinMin && speed < judder.spinMaxSpeed ? spin : 0;
    slip = (slip > spinExtra ? slip : spinExtra) * scale;
    let judderPitch = 0;
    let judderRoll = 0;
    if (slip > 0) {
        sample(s, channel + 4, CELL_JUDDER);
        judderPitch = s[NOISE_OUT] * OCTAVE_NORM * judder.pitch * slip;
        sample(s, channel + 5, CELL_JUDDER);
        judderRoll = s[NOISE_OUT] * OCTAVE_NORM * judder.roll * slip;
    }

    const buzz = LIFE.buzz;
    const revs = rpm / LIFE_REDLINE_RPM;
    let cut = (speed - buzz.speedFrom) / (buzz.speedTo - buzz.speedFrom);
    cut = cut < 0 ? 0 : cut > 1 ? 1 : cut;
    const amplitude = (buzz.idle + (1 - buzz.idle) * revs * revs) * (1 - buzz.speedCut * cut * cut * (3 - 2 * cut)) * scale;
    let buzzPitch = 0;
    let buzzRoll = 0;
    let buzzLift = 0;
    let column = 0;
    if (amplitude > 0) {
        twoOctaves(s, channel);
        buzzPitch = s[NOISE_OUT] * buzz.pitch * amplitude;
        twoOctaves(s, channel + 1);
        buzzRoll = s[NOISE_OUT] * buzz.roll * amplitude;
        twoOctaves(s, channel + 2);
        buzzLift = s[NOISE_OUT] * buzz.lift * amplitude;
        sample(s, channel + 3, CELL_COLUMN);
        column = s[NOISE_OUT] * OCTAVE_NORM * LIFE.column.rms * amplitude;
    }

    s[LIFE_OUT.SPRING_PITCH] = springPitch;
    s[LIFE_OUT.TORQUE_ROLL] = torqueRoll;
    s[LIFE_OUT.PITCH] = springPitch + judderPitch;
    s[LIFE_OUT.ROLL] = torqueRoll + judderRoll;
    s[LIFE_OUT.BUZZ_PITCH] = buzzPitch;
    s[LIFE_OUT.BUZZ_ROLL] = buzzRoll;
    s[LIFE_OUT.BUZZ_LIFT] = buzzLift;
    s[LIFE_OUT.COLUMN] = column;
    s[LIFE_OUT.HEAVE] = (hx + hv * lag) * scale;
}

/**
 * A rival's revs on the grid (F1): the formula Game uses for the player's
 * launchRpm (8800 + lit·350 + 1100·wave), with a seeded tempo and phase so
 * the grid does not rev in unison. Returns a double: call it from a small
 * function (or write the result straight into a field), not from a hot
 * loop TurboFan cannot inline it into.
 *
 * @param {number} seed  Any integer (Game: the opponent's index)
 * @param {number} elapsed  Launch time (s)
 * @param {number} lit  Start lights on, 0..5
 * @returns {number} rpm
 */
export function gridRevs(seed, elapsed, lit) {
    const base = (seed | 0) * 4 + 101;
    const fast = 4.5 + 1.7 * unit(base, 1);
    const slow = 1.5 + 0.8 * unit(base, 2);
    const wave = 0.6 * Math.sin(elapsed * fast + TWO_PI * unit(base, 3))
        + 0.4 * Math.sin(elapsed * slow + 1 + TWO_PI * unit(base, 4));
    return 8800 + lit * 350 + wave * 1100;
}

/**
 * gridRevs without a fractional argument or result (an uninlined call
 * boxes both): reads the launch time from out[slot] and writes the rpm back
 * into it.
 *
 * @param {Float64Array} out
 * @param {number} slot
 * @param {number} seed  Any integer (the opponent's index)
 * @param {number} lit  Start lights on, 0..5
 */
export function gridRevsInto(out, slot, seed, lit) {
    const elapsed = out[slot];
    const base = (seed | 0) * 4 + 101;
    const fast = 4.5 + (1.7 * (hash(base, 1) + HASH_SCALE)) / (2 * HASH_SCALE);
    const slow = 1.5 + (0.8 * (hash(base, 2) + HASH_SCALE)) / (2 * HASH_SCALE);
    const wave = 0.6 * Math.sin(elapsed * fast + (TWO_PI * (hash(base, 3) + HASH_SCALE)) / (2 * HASH_SCALE))
        + 0.4 * Math.sin(elapsed * slow + 1 + (TWO_PI * (hash(base, 4) + HASH_SCALE)) / (2 * HASH_SCALE));
    out[slot] = 8800 + lit * 350 + wave * 1100;
}

/**
 * Two octaves of value noise at the clock, RMS 1 → s[NOISE_OUT].
 *
 * @param {Float64Array} s
 * @param {number} channel
 */
function twoOctaves(s, channel) {
    sample(s, channel + 0x3a1, CELL_FINE);
    const fine = s[NOISE_OUT];
    sample(s, channel, CELL_BUZZ);
    s[NOISE_OUT] = (s[NOISE_OUT] + LIFE.buzz.fineWeight * fine) * BUZZ_NORM;
}

/**
 * Value noise in [-1, 1] at the clock → s[NOISE_OUT]: hashed lattice values
 * every CELLS[cell] seconds, smoothstep-blended.
 *
 * @param {Float64Array} s
 * @param {number} channel
 * @param {number} cell  Index into CELLS
 */
function sample(s, channel, cell) {
    const x = s[CLOCK] / CELLS[cell];
    const i = Math.floor(x);
    const f = x - i;
    const a = hash(channel, i);
    const b = hash(channel, i + 1);
    s[NOISE_OUT] = (a + (b - a) * f * f * (3 - 2 * f)) / HASH_SCALE;
}

/**
 * Integer hash (lowbias32 style) → a signed 30-bit integer: a Smi even under
 * pointer compression, so an uninlined call returns it unboxed.
 *
 * @param {number} channel
 * @param {number} i
 * @returns {number}
 */
function hash(channel, i) {
    let h = Math.imul(i | 0, 0x9e3779b1) ^ Math.imul(channel | 0, 0x85ebca77);
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d);
    h ^= h >>> 15;
    h = Math.imul(h, 0x846ca68b);
    h ^= h >>> 16;
    return h >> 2;
}

/**
 * Integer hash to [0, 1] (gridRevs's seeding only).
 *
 * @param {number} channel
 * @param {number} i
 * @returns {number}
 */
function unit(channel, i) {
    return (hash(channel, i) + HASH_SCALE) / (2 * HASH_SCALE);
}

/**
 * Restarts every transient from rest at the current revs and acceleration
 * (s[RPM] and the LIFE_IN slots); the clock and the counters stay.
 *
 * @param {Float64Array} s
 */
function restart(s) {
    s[INIT] = 1;
    s[LAG] = 0;
    s[P_X] = 0;
    s[P_V] = 0;
    s[R_X] = 0;
    s[R_V] = 0;
    s[RPM_SMOOTH] = s[RPM];
    s[RPM_PREV] = s[RPM];
    s[G_PREV] = s[LIFE_IN.G_LONG];
    s[ARMED] = 0;
    s[ARM_TIME] = 0;
    s[PEND_J] = 0;
    s[PEND_T] = 0;
    s[H_X] = 0;
    s[H_V] = 0;
    s[PEND_H] = 0;
    for (let i = 0; i < LIFE_IN.DT; i++) {
        if (i !== LIFE_OUT.LAUNCHES && i !== LIFE_OUT.KICKS && i !== LIFE_OUT.SINCE_LAUNCH) {
            s[i] = 0;
        }
    }
}
