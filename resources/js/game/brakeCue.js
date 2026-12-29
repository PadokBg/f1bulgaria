/**
 * The braking cue („СПИРАЙ“ on the HUD, a short vibration on phones). It
 * tells the player to brake, and to keep braking, while the car is faster
 * than a comfortable speed plan allows, and goes out once letting go of the
 * brake is safe again.
 *
 * The plan is the autopilot's own (speedPlanFor at pace 0.8): the car
 * model's corner limits plus a backward braking pass, so every braking zone
 * of the track is already in it and nothing is hand-placed per circuit. It
 * is floored at `floorSpeed`: the planner's own floor (4.5 m/s) sits in the
 * tightest hairpins for tens of metres, and a player asked to hold the car
 * there stops dead in the braking zone.
 *
 * The cue is written for the worst case of the first run: a phone with
 * automatic throttle (full gas whenever the brake is up) and a player who
 * holds the brake exactly while the cue is lit, a human reaction time late
 * on both edges. So it predicts, from the car's own acceleration, where the
 * speed will be one reaction later:
 *
 * - it lights when the car, carrying on as it is (braking at its measured
 *   rate, or at constant speed), would be more than `onMargin` over a lower
 *   stretch of the plan within `leadSeconds`: a driver already braking hard
 *   enough never sees it;
 * - it also lights when the car is over the plan where it is by more than
 *   `cornerMargin`, counting the speed the throttle adds in `pressSeconds`
 *   (the flat bottom of a slow corner, where nothing lower lies ahead);
 * - it goes out when, released now and the brake lifted `releaseSeconds`
 *   later, the car would hold the plan over the look-ahead at constant
 *   speed, or when the plan opens up (the exit is the throttle's). Never
 *   while the car would still be more than `cornerMargin` over the plan
 *   where it is by then.
 *
 * buzzed() says when a phone should vibrate: on a rising edge for a braking
 * zone ahead, at most once per `buzzGapSeconds`, never for the pulses a
 * player on automatic throttle makes through a slow corner.
 *
 * Traffic (race lap 1; the caller decides when): update()'s fourth argument
 * {traffic: {gapM, closingMs}} (measureTraffic) also lights it while the car
 * ahead in the lane is closer than the player can stop for, a lead time
 * late: gapM − TRAFFIC_STANDOFF < closing·leadSeconds +
 * closing²/(2·TRAFFIC_DECEL). Once lit it holds until that has
 * TRAFFIC_RELEASE metres to spare (and minOnSeconds), and it never buzzes.
 * A reading that drops out still counts for TRAFFIC_HOLD_SECONDS. Never
 * given one (or TRAFFIC_HOLD_SECONDS after the last), the cue is the solo one.
 *
 * Evaluated once per rendered frame (Game.js), not per sim tick, so the
 * hysteresis is in m/s, the minimum on-time and the acceleration smoothing
 * in seconds of frame time: at 16–30 fps a single-threshold cue would
 * flicker on the pedal ramps. scripts/game/brake-cue-selftest.mjs drives
 * that player in the sim (16–144 fps, 0.3 s reaction) and holds the tuning.
 *
 * Game-only: it imports autopilot.js and physics.js, which the page must
 * never reach (see vite.config.js manualChunks). update() allocates nothing.
 */

import { speedPlanFor } from './autopilot.js';
import { CAR } from './physics.js';

/**
 * Defaults. `pace` scales the plan's grip and brake budget (1 = the bots'
 * limit). Speeds in m/s, times in seconds of frame time:
 *
 * - leadSeconds: how far ahead the braking warning looks at the current speed
 * - onMargin / offMargin: over the plan ahead to light / under it to go out
 * - cornerMargin: over the plan where the car is (a slow corner's bottom)
 * - floorSpeed: no planned speed counts as lower than this
 * - pressSeconds / releaseSeconds: the reaction the prediction allows for
 *   when the throttle is on / when the brake is on
 * - minOnSeconds: shortest lit period. The box is saturated red and may not
 *   flash faster than twice a second: with every lit spell at least 0.5 s it
 *   changes state at most 4 times in any second, at every frame rate
 *   (D-W2-RED, step 7 W3 LB-A7; brake-cue-selftest slides that window over
 *   every run). Longer spells than that are not lengthened
 * - buzzGapSeconds: shortest time between two vibrations (buzzed())
 */
export const BRAKE_CUE = Object.freeze({
    pace: 0.8,
    leadSeconds: 0.5,
    onMargin: 1.5,
    offMargin: 0.5,
    cornerMargin: 2,
    floorSpeed: 8,
    pressSeconds: 0.2,
    releaseSeconds: 0.15,
    minOnSeconds: 0.5,
    buzzGapSeconds: 2,
});

/**
 * m/s the plan must fall below the car's own sample to count as a lower
 * stretch ahead, or rise to count as the exit. The flat bottom of a corner
 * wiggles by up to ~0.9 m/s between samples (Suzuka, Villeneuve); a real
 * braking zone falls by several m/s per sample.
 */
const PLAN_STEP = 1;

/**
 * Smoothing time of the measured acceleration. The sim runs whole 120 Hz
 * ticks per frame, so frame-to-frame speed steps are lumpy (a 144 Hz frame
 * may hold no tick at all, the next one two). Short on purpose: the cue can
 * only let go once it sees the brake working, and every 10 ms of lag here
 * is ~0.3 m/s more the player takes off in a slow corner (a 0.3 s player
 * came to a standstill in a hairpin ~2.5 times a lap at 0.1 s; 0.2–0.5
 * times at 0.05 s, measured over 24 circuits at 16–60 fps).
 */
const ACCEL_SMOOTHING_SECONDS = 0.05;

/**
 * The measured acceleration is clamped to what the car can do (m/s²): full
 * brakes plus drag at top speed, and the engine's thrust at the current
 * speed (nothing at top speed) plus a downhill's worth of slack. A jump of
 * the centreline index, a teleport the caller did not reset() for or a
 * test profile that is not drivable must not read as a rocket launch.
 */
const MAX_DECEL = CAR.brakePower * 1.5;
const SLOPE_SLACK = 1.5;

/** m/s more over the plan the cue needs to light again on a corner's exit.
 *  It goes out there at cornerMargin over the plan (the speed it judges by),
 *  but lights from the speed one throttle reaction later, which on the exit
 *  is higher: without this it blinked on the exit of every slow corner. */
const EXIT_RELIGHT = 1.5;

/** Traffic: the centre-to-centre gap kept to the car ahead, m (two cars in
 *  line touch at 4.4 m, collisions.js); the relative deceleration a player braking for the car ahead
 *  is assumed to manage, m/s²; closing speeds below this are no hazard, m/s;
 *  the spare gap that puts a lit traffic cue out again, m. */
const TRAFFIC_STANDOFF = 6;
const TRAFFIC_DECEL = 15;
const TRAFFIC_MIN_CLOSING = 2;
const TRAFFIC_RELEASE = 3;
/** Smoothing time of the measured closing rate, s (two cars' speeds change
 *  smoothly; a 60 fps frame may carry no sim tick, the next two). */
const CLOSING_SMOOTHING_SECONDS = 0.15;
/** A lost traffic reading (no car in the lane, or none passed) still counts
 *  this long, s, at its last gap and closing: a car at the lane's edge flips
 *  in and out of the lane from frame to frame, and the saturated red box
 *  must not toggle with it (D-W2-RED: up to 4.4 on/off cycles a second
 *  without this, none with it, brake-cue-selftest). */
const TRAFFIC_HOLD_SECONDS = 0.5;

/** measureTraffic(): the lane (|lateral gap| below this, m) and how far
 *  ahead along the track a car counts, m. */
const TRAFFIC_LANE = 2.5;
const TRAFFIC_RANGE = 80;

// Slots of the per-cue state (a typed array, not closure `let`s: a captured
// `let` boxes every double stored into it, allocation-probe.mjs).
const LIT = 0;
const LIT_SECONDS = 1;
const LAST_SPEED = 2;
const ACCEL = 3;
const HAS_LAST = 4;
const SINCE_BUZZ = 5;
const BUZZED = 6;
const SPEED_IN = 7;
const DT_IN = 8;
const HAS_TRAFFIC = 9;
const TRAFFIC_GAP = 10;
const TRAFFIC_CLOSING = 11;
const HAS_LAST_TRAFFIC = 12;
const LAST_CLOSING = 13;
const CLOSING_RATE = 14;
const TRAFFIC_AGE = 15;

/**
 * @typedef {object} BrakeCue
 * @property {(index: number, speed: number, dt: number,
 *            options?: {traffic: ?{gapM: number, closingMs: number}}) => (0|1)} update
 *           index: the car's centreline sample (sim.trackIndexHint); speed:
 *           forward speed in m/s (state.vForward); dt: frame time in seconds;
 *           options.traffic: the car ahead (measureTraffic) or null
 * @property {() => boolean} buzzed  true when the last update() lit the cue
 *           for a braking zone ahead and no vibration went out in the
 *           buzzGapSeconds before it: one buzz per braking zone, however
 *           often the cue pulses through a slow corner
 * @property {() => void} reset  Off, no on-time, no acceleration history
 */

/**
 * @param {import('./track.js').Track} track  A prepared track (prepareTrack)
 * @param {Partial<typeof BRAKE_CUE>} [params]
 * @returns {BrakeCue}
 */
export function createBrakeCue(track, params = BRAKE_CUE) {
    const pace = finiteOr(params.pace, BRAKE_CUE.pace);
    const leadSeconds = Math.max(0, finiteOr(params.leadSeconds, BRAKE_CUE.leadSeconds));
    const onMargin = finiteOr(params.onMargin, BRAKE_CUE.onMargin);
    const offMargin = Math.min(onMargin, finiteOr(params.offMargin, BRAKE_CUE.offMargin));
    const cornerMargin = Math.max(0, finiteOr(params.cornerMargin, BRAKE_CUE.cornerMargin));
    const floorSpeed = Math.max(0, finiteOr(params.floorSpeed, BRAKE_CUE.floorSpeed));
    const pressSeconds = Math.max(0, finiteOr(params.pressSeconds, BRAKE_CUE.pressSeconds));
    const releaseSeconds = Math.max(0, finiteOr(params.releaseSeconds, BRAKE_CUE.releaseSeconds));
    const minOnSeconds = Math.max(0, finiteOr(params.minOnSeconds, BRAKE_CUE.minOnSeconds));
    const buzzGapSeconds = Math.max(0, finiteOr(params.buzzGapSeconds, BRAKE_CUE.buzzGapSeconds));

    const raw = speedPlanFor(track, pace);
    const count = raw.length;
    const plan = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        plan[i] = raw[i] > floorSpeed ? raw[i] : floorSpeed;
    }
    const spacing = track.spacing;
    const leadSamples = spacing > 0 ? leadSeconds / spacing : 0;
    const lastWindow = Math.max(0, count - 1);

    const state = new Float64Array(16);
    state[SINCE_BUZZ] = Infinity;
    state[TRAFFIC_AGE] = Infinity;

    /** One frame at centreline sample `here`; speed and dt are in state. */
    const advance = (here) => {
        const forward = state[SPEED_IN];
        const frame = state[DT_IN];
        state[SINCE_BUZZ] += frame;

        if (state[HAS_LAST] === 1 && frame > 0) {
            const step = (forward - state[LAST_SPEED]) / frame;
            const thrust = CAR.enginePower - CAR.drag * forward * forward - CAR.rollingResistance * forward;
            const ceiling = (thrust > 0 ? thrust : 0) + SLOPE_SLACK;
            const measured = step > ceiling ? ceiling : step < -MAX_DECEL ? -MAX_DECEL : step;
            const blend = frame < ACCEL_SMOOTHING_SECONDS ? frame / ACCEL_SMOOTHING_SECONDS : 1;
            state[ACCEL] += (measured - state[ACCEL]) * blend;
        }
        state[LAST_SPEED] = forward;
        state[HAS_LAST] = 1;
        const accel = state[ACCEL];
        const braking = accel < 0 ? accel : 0;

        const planHere = plan[here];
        const planNext = plan[here + 1 === count ? 0 : here + 1];
        const planNear = planHere > planNext ? planHere : planNext;

        // The warning: a lower stretch within the look-ahead that the car,
        // carrying on as it is (v² + 2·a·d, braking or at constant speed),
        // reaches more than onMargin too fast.
        const ahead = Math.min(lastWindow, Math.ceil(forward * leadSamples));
        let approaching = false;
        let lowestAhead = Infinity;
        let highestAhead = -Infinity;
        let sample = here;
        for (let step = 1; step <= ahead; step++) {
            sample = sample + 1 === count ? 0 : sample + 1;
            const planned = plan[sample];
            if (planned < lowestAhead) {
                lowestAhead = planned;
            }
            if (planned > highestAhead) {
                highestAhead = planned;
            }
            if (!approaching && planned < planHere - PLAN_STEP) {
                const squared = forward * forward + 2 * braking * step * spacing;
                approaching = squared > 0 && Math.sqrt(squared) > planned + onMargin;
            }
        }
        // At or past a corner's slowest point: nothing lower ahead and the
        // plan opening up. Braking no longer helps; the exit is the throttle's.
        const exiting =
            lowestAhead >= planHere - PLAN_STEP && (planNext > planHere + PLAN_STEP || highestAhead > planHere + PLAN_STEP);
        // The speed one reaction from now: with the throttle on, against the
        // plan where the car is by then (on an exit that is higher); under
        // braking, the same release reaction the going-out below allows for.
        const projected = Math.max(0, forward + accel * (accel > 0 ? pressSeconds : releaseSeconds));
        let planReached = planNear;
        if (accel > 0) {
            const reach = Math.min(lastWindow, Math.ceil((forward * pressSeconds) / spacing));
            sample = here;
            for (let step = 1; step <= reach; step++) {
                sample = sample + 1 === count ? 0 : sample + 1;
                if (plan[sample] > planReached) {
                    planReached = plan[sample];
                }
            }
        }

        // Traffic: how many metres the gap to the car ahead is short of what
        // stopping for it takes, a lead time late (≤ 0: enough room). The
        // closing speed's own rise counts (the player on automatic throttle
        // while the car ahead brakes closes at 15–20 m/s²), measured from
        // frame to frame and smoothed over CLOSING_SMOOTHING_SECONDS.
        let trafficShort = -Infinity;
        if (state[HAS_TRAFFIC] === 1) {
            const closing = state[TRAFFIC_CLOSING];
            if (state[HAS_LAST_TRAFFIC] === 1 && frame > 0) {
                const blend = frame < CLOSING_SMOOTHING_SECONDS ? frame / CLOSING_SMOOTHING_SECONDS : 1;
                state[CLOSING_RATE] += ((closing - state[LAST_CLOSING]) / frame - state[CLOSING_RATE]) * blend;
            }
            state[LAST_CLOSING] = closing;
            state[HAS_LAST_TRAFFIC] = 1;
            const rate = state[CLOSING_RATE] > 0 ? (state[CLOSING_RATE] < MAX_DECEL ? state[CLOSING_RATE] : MAX_DECEL) : 0;
            const later = closing + rate * leadSeconds;
            if (later > TRAFFIC_MIN_CLOSING) {
                trafficShort =
                    ((closing + later) / 2) * leadSeconds +
                    (later * later) / (2 * TRAFFIC_DECEL) -
                    (state[TRAFFIC_GAP] - TRAFFIC_STANDOFF);
            }
        } else {
            state[HAS_LAST_TRAFFIC] = 0;
            state[CLOSING_RATE] = 0;
        }

        if (state[LIT] === 1) {
            state[LIT_SECONDS] += frame;
            // Released now, the brake lifts a reaction later: judge the car
            // from there, at constant speed from then on. Still over the
            // plan where it is by then, it stays lit whatever lies ahead.
            const releaseSpeed = Math.max(0, forward + braking * releaseSeconds);
            if (
                state[LIT_SECONDS] >= minOnSeconds &&
                releaseSpeed <= planReached + cornerMargin &&
                trafficShort <= -TRAFFIC_RELEASE
            ) {
                let release = exiting;
                if (!release) {
                    // From the next sample (all the warning looked at) to a
                    // look-ahead past the point where the brake lifts.
                    const travelled = Math.max(0, (forward + releaseSpeed) * 0.5 * releaseSeconds);
                    const span = Math.min(lastWindow, Math.round(travelled / spacing) + Math.ceil(releaseSpeed * leadSamples));
                    release = true;
                    sample = here;
                    for (let step = 1; step <= span && release; step++) {
                        sample = sample + 1 === count ? 0 : sample + 1;
                        release = releaseSpeed < plan[sample] + offMargin;
                    }
                }
                if (release) {
                    state[LIT] = 0;
                    state[LIT_SECONDS] = 0;
                }
            }
        } else if (
            approaching ||
            projected > planReached + cornerMargin + (exiting ? EXIT_RELIGHT : 0) ||
            trafficShort > 0
        ) {
            state[LIT] = 1;
            state[LIT_SECONDS] = 0;
            // A vibration announces a braking zone ahead, not the pulses a
            // player on automatic throttle makes through a slow corner.
            if (approaching && state[SINCE_BUZZ] >= buzzGapSeconds) {
                state[BUZZED] = 1;
                state[SINCE_BUZZ] = 0;
            }
        }

        return state[LIT] === 1 ? 1 : 0;
    };

    return {
        update(index, speed, dt, options) {
            state[BUZZED] = 0;
            if (count === 0 || !Number.isFinite(index)) {
                return state[LIT] === 1 ? 1 : 0;
            }
            // Small enough to inline into the caller: the speed and dt reach
            // advance() through the typed array, not as boxed arguments.
            state[SPEED_IN] = speed > 0 ? speed : 0;
            state[DT_IN] = dt > 0 ? dt : 0;
            const traffic = options ? options.traffic : null;
            if (traffic && Number.isFinite(traffic.gapM) && Number.isFinite(traffic.closingMs)) {
                state[TRAFFIC_GAP] = traffic.gapM;
                state[TRAFFIC_CLOSING] = traffic.closingMs;
                state[TRAFFIC_AGE] = 0;
            } else {
                state[TRAFFIC_AGE] += state[DT_IN];
            }
            state[HAS_TRAFFIC] = state[TRAFFIC_AGE] <= TRAFFIC_HOLD_SECONDS ? 1 : 0;
            return advance(((Math.round(index) % count) + count) % count);
        },

        buzzed() {
            return state[BUZZED] === 1;
        },

        reset() {
            state[LIT] = 0;
            state[LIT_SECONDS] = 0;
            state[LAST_SPEED] = 0;
            state[ACCEL] = 0;
            state[HAS_LAST] = 0;
            state[BUZZED] = 0;
            state[SINCE_BUZZ] = Infinity;
            state[HAS_LAST_TRAFFIC] = 0;
            state[CLOSING_RATE] = 0;
            state[TRAFFIC_AGE] = Infinity;
        },
    };
}

/**
 * The nearest car ahead of `sim` in its lane (|lateral gap| < TRAFFIC_LANE,
 * up to TRAFFIC_RANGE m along the track, none in a recovery): out.gapM
 * (Infinity when there is none) and out.closingMs (the player's forward
 * speed minus that car's). The cue's traffic input, and the auto-throttle's
 * aheadGapM / closingMs. Allocates nothing.
 *
 * @param {import('./sim.js').Simulation} sim
 * @param {ArrayLike<import('./sim.js').Simulation>} others
 * @param {{gapM: number, closingMs: number}} out
 * @returns {{gapM: number, closingMs: number}}
 */
export function measureTraffic(sim, others, out) {
    out.gapM = Infinity;
    out.closingMs = 0;
    const track = sim.track;
    const own = sim.trackIndexHint;
    if (own === null || own === undefined) {
        return out;
    }
    const length = track.length;
    const ownLateral = (sim.state.x - track.xs[own]) * track.nx[own] + (sim.state.z - track.zs[own]) * track.nz[own];
    for (let i = 0; i < others.length; i++) {
        const other = others[i];
        const index = other.trackIndexHint;
        if (other === sim || other.recovering || index === null || index === undefined) {
            continue;
        }
        let gap = (other.lastProgress - sim.lastProgress) * length;
        gap -= gap > length / 2 ? length : gap < -length / 2 ? -length : 0;
        const lateral = (other.state.x - track.xs[index]) * track.nx[index] + (other.state.z - track.zs[index]) * track.nz[index];
        if (gap > 0 && gap < TRAFFIC_RANGE && gap < out.gapM && Math.abs(lateral - ownLateral) < TRAFFIC_LANE) {
            out.gapM = gap;
            out.closingMs = sim.state.vForward - other.state.vForward;
        }
    }

    return out;
}

function finiteOr(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
