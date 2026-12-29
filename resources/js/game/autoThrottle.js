/**
 * The phone's automatic throttle (W3.4 traffic aid, W3.3 client half). The
 * player steers and brakes; the throttle is on unless one of these says off:
 *
 * - the brake lifts it (the rule since the first phone release);
 * - the traffic lift, on lap 1 of a race only (the bunched field into T1):
 *   off while the nearest car ahead in the lane (laneTrafficAhead) is closer
 *   than `trafficGapM` and closing faster than `trafficClosingMs`;
 * - the lifts for stepped steering, only when the caller reads them (needsLift,
 *   inputs.lift; Game.js does while the steering assist is on, never for tilt:
 *   analog hands gain nothing from them and would lose 2–4 % a lap). Stepped
 *   steering cannot hold a line at the limit, and on full throttle every late
 *   press met a car faster than the corner: it left the road, was put back,
 *   and floored it into the same corner (Monza 1920 m 82 times in one lap,
 *   Suzuka 2080 m 18 times; W3b INPUT r1):
 *   - the plan lift: off while the car is at or over the speed plan of the
 *     next 0.22 s, less 0.5 m/s (the bots' own throttle rule, autopilot.js, on
 *     one fixed comfortable plan);
 *   - the front lift: off while the front tyres are past 0.9 of their peak
 *     slip, on the road above 15 m/s. Full throttle takes load off the front,
 *     and a car at its front limit under power runs wide at the very speed the
 *     plan allows; a lift tucks the nose in. Off the road or at a crawl it
 *     would only stop a car that is turning at full lock;
 * - the wall-reverse hold, only when one is passed in (`hold`:
 *   createWallHold); Game.js passes none. After the car stops against a wall
 *   nose first it keeps the throttle off until the car has reversed for
 *   `reverseHoldSeconds`, so a released brake does not drive it straight back
 *   into the wall. Why not wired: physics.js clamps a braked car below
 *   0.3 m/s to a standstill (step(): the brake must not push the car backward
 *   within one step), so the brake never reverses a car from rest, and a hold
 *   that waits for reversing would keep a player who follows the "hold the
 *   brake" hint against the wall, until sim.js's own wall-stuck rule (W3.3,
 *   SIM) recovers the car. It goes in with a ruling that lets the brake
 *   reverse from rest (auto-throttle-selftest pins the two together).
 *
 * What comes out is recorded as played (the trace holds the throttle bit), so
 * none of this is part of the replay and SIM_VERSION does not move.
 *
 * The caller measures the car (laneTrafficAhead; createWallClock with a hold)
 * and passes the numbers: Game.js once per rendered frame,
 * scripts/game/lib/human-driver.mjs once per sim tick. throttle(),
 * laneTrafficAhead(), needsLift() and the hold's pieces allocate nothing
 * (auto-throttle-selftest's TurboFan probe). Game-only: it imports dmath.js
 * (the wall clock only, which Game does not reach) and physics.js.
 */

import { dcos, dsin } from './dmath.js';
import { CAR } from './physics.js';

/**
 * The policy's defaults:
 * - trafficLap: the race lap of the traffic lift (1 = the start's lap)
 * - trafficGapM / trafficClosingMs: the car ahead in the lane closer than (m) /
 *   closing faster than (m/s) this lifts the throttle
 * - laneHalfWidthM: a car whose centre is within this of ours, across the
 *   track, is in our lane (two car widths touch at 1.9 m)
 */
export const AUTO_THROTTLE = Object.freeze({
    trafficLap: 1,
    trafficGapM: 20,
    trafficClosingMs: 3,
    laneHalfWidthM: 2,
});

/**
 * The lifts' tuning, plain constants so that the minifier folds them:
 * - LIFT_PLAN_PACE: the plan's speedPlanFor pace (the W3b sweep: 0.80 keeps a
 *   phone driver +4.6 % behind the pad on Monaco, 0.90 brings the loops back)
 * - LIFT_PLAN_LEAD_S: seconds of track ahead the plan lift obeys (PLANNER.reactionTime)
 * - LIFT_PLAN_MARGIN_MS: it starts this far under the plan (the bots' 0.5 m/s)
 * - LIFT_FRONT_USE: front slip angle / its peak where the front lift starts
 *   (the W3b sweep: 1.0 keeps a third more recoveries, 0.8 costs Monza 1 % more)
 * - LIFT_FRONT_MIN_MS: the front lift only above this speed, m/s
 */
export const LIFT_PLAN_PACE = 0.85;
const LIFT_PLAN_LEAD_S = 0.22;
const LIFT_PLAN_MARGIN_MS = 0.5;
const LIFT_FRONT_USE = 0.9;
const LIFT_FRONT_MIN_MS = 15;

/** The same numbers for auto-throttle-selftest's pin; not in the Game chunk. */
export const LIFT_TUNING = /* @__PURE__ */ Object.freeze({
    planPace: LIFT_PLAN_PACE,
    planLeadS: LIFT_PLAN_LEAD_S,
    planMarginMs: LIFT_PLAN_MARGIN_MS,
    frontUse: LIFT_FRONT_USE,
    frontMinMs: LIFT_FRONT_MIN_MS,
});

/**
 * @typedef {object} AutoThrottleInputs
 * @property {number} brake        The player's brake (0 or 1): any brake lifts the throttle
 * @property {number} [wallHitAgeS] Seconds since the car last stopped against a wall
 *                                 nose first (createWallClock); Infinity for none.
 *                                 Read by a hold only: Game.js, with none, omits it
 * @property {number} [reversingS] Seconds reversed since that contact (createWallClock);
 *                                 a hold's input too
 * @property {number} aheadGapM    Along-track gap to the nearest car ahead in the
 *                                 lane, centre to centre (laneTrafficAhead); Infinity for none
 * @property {number} closingMs    How fast that gap shrinks, m/s (> 0 closing)
 * @property {number} raceLap      The player's race lap, 1-based (race entry laps,
 *                                 at least 1 once racing); 0 outside a race
 * @property {boolean} [lift]      The lifts for stepped steering want it off (needsLift);
 *                                 omitted = no lift
 */

/**
 * @typedef {object} AutoThrottle
 * @property {(inputs: AutoThrottleInputs) => (0|1)} throttle
 * @property {() => boolean} holding  A wall hold is keeping the throttle off
 * @property {() => void} reset  No hold; call on a reset or a recovery
 */

/**
 * @param {Partial<typeof AUTO_THROTTLE> & {hold?: WallHold}} [params]
 * @returns {AutoThrottle}
 */
export function createAutoThrottle(params = AUTO_THROTTLE) {
    const { trafficLap, trafficGapM, trafficClosingMs } = { ...AUTO_THROTTLE, ...params };
    const hold = params.hold ?? null;

    return {
        throttle(inputs) {
            // The hold sees every frame, braking or not (it times the player's activity).
            if ((hold !== null && hold.update(inputs)) || inputs.brake > 0 || inputs.lift) {
                return 0;
            }
            return inputs.raceLap === trafficLap && inputs.aheadGapM < trafficGapM && inputs.closingMs > trafficClosingMs ? 0 : 1;
        },

        holding() {
            return hold !== null && hold.holding();
        },

        reset() {
            hold?.reset();
        },
    };
}

/**
 * The nearest car ahead in the player's lane, written into the
 * AutoThrottleInputs it feeds: aheadGapM, the along-track gap (progress, as
 * the autopilot measures it, centre to centre; Infinity for none) and
 * closingMs, own forward speed minus theirs (> 0 closing). A recovering car,
 * or one more than `laneHalfWidthM` across the track, is not in the lane.
 * Every sim of a race has a finite lastProgress and an in-range
 * trackIndexHint (null only before its first tick: then index 0).
 *
 * @param {import('./sim.js').Simulation} player
 * @param {ArrayLike<{sim: import('./sim.js').Simulation}>} others race.opponents
 * @param {{aheadGapM: number, closingMs: number}} out  An AutoThrottleInputs: written and returned
 * @param {number} [laneHalfWidthM]
 * @returns {{aheadGapM: number, closingMs: number}}
 */
export function laneTrafficAhead(player, others, out, laneHalfWidthM = AUTO_THROTTLE.laneHalfWidthM) {
    out.aheadGapM = Infinity;
    out.closingMs = 0;
    if (player.recovering) {
        return out;
    }
    // Inline on purpose: a helper returning a double boxes it when V8 does not inline it.
    const { length, xs, zs, nx, nz } = player.track;
    const own = player.trackIndexHint ?? 0;
    const ownLateral = (player.state.x - xs[own]) * nx[own] + (player.state.z - zs[own]) * nz[own];
    const ownSpeed = player.state.vForward > 0 ? player.state.vForward : 0;
    for (let i = 0; i < others.length; i++) {
        const other = others[i].sim;
        if (other.recovering) {
            continue;
        }
        const index = other.trackIndexHint ?? 0;
        let gap = (other.lastProgress - player.lastProgress) * length;
        gap -= gap > length / 2 ? length : gap < -length / 2 ? -length : 0;
        const across = (other.state.x - xs[index]) * nx[index] + (other.state.z - zs[index]) * nz[index] - ownLateral;
        if (gap > 0 && gap < out.aheadGapM && across < laneHalfWidthM && across > -laneHalfWidthM) {
            out.aheadGapM = gap;
            out.closingMs = ownSpeed - (other.state.vForward > 0 ? other.state.vForward : 0);
        }
    }
    return out;
}

/**
 * Whether the lifts for stepped steering want the throttle off now: the plan
 * lift (the car at or over the lowest planned speed from where it is to
 * LIFT_PLAN_LEAD_S of its speed ahead, less LIFT_PLAN_MARGIN_MS) or the front
 * lift (the front slip angle past LIFT_FRONT_USE of its peak, on the road above
 * LIFT_FRONT_MIN_MS). Without a plan, never.
 *
 * @param {import('./sim.js').Simulation} sim
 * @param {ArrayLike<number> | null} plan  speedPlanFor(track, LIFT_PLAN_PACE), or null
 * @returns {boolean}
 */
export function needsLift(sim, plan) {
    if (plan === null) {
        return false;
    }
    const speed = sim.state.vForward;
    const { count, spacing } = sim.track;
    const hint = sim.trackIndexHint ?? 0;
    const reach = speed * LIFT_PLAN_LEAD_S + spacing;
    let planned = Infinity;
    for (let k = 0; k * spacing <= reach; k++) {
        const ahead = plan[(hint + k) % count];
        if (ahead < planned) {
            planned = ahead;
        }
    }
    if (speed >= planned - LIFT_PLAN_MARGIN_MS) {
        return true;
    }
    const slip = sim.state.out.slipAngF;
    return sim.offSurface === null && speed > LIFT_FRONT_MIN_MS && (slip < 0 ? -slip : slip) >= LIFT_FRONT_USE * CAR.gripPeakSlipFront;
}

/**
 * The wall-reverse hold's tuning (speeds m/s, times s):
 * - wallPinSpeed: a wall contact below this forward speed pins the car (the
 *   sim's own STUCK_SPEED)
 * - wallFacing: the contact pins only with the wall ahead: the wall's push
 *   normal against the car's heading below −wallFacing (more than ~15° in)
 * - reverseSpeed: rolling back faster than this counts as reversing
 * - reverseHoldSeconds: reversing needed after a pinning contact
 * - idleReleaseSeconds: no brake and no reversing for this long lets go
 * - freeClearSeconds: off the wall this long re-arms the hold after an idle release
 */
export const WALL_HOLD = /* @__PURE__ */ Object.freeze({
    wallPinSpeed: 3.5,
    wallFacing: 0.25,
    reverseSpeed: 0.5,
    reverseHoldSeconds: 1,
    idleReleaseSeconds: 2.5,
    freeClearSeconds: 1,
});

// Slots of the hold's and the clock's state (typed arrays: a closure-captured
// `let` boxes every double stored into it).
const HOLDING = 0;
const DISARMED = 1;
const ACTIVE_AGE = 2;
const ANCHOR = 3;
const LAST_AGE = 4;

const AGE = 0;
const REVERSING = 1;
const LAST_TICK = 2;

/**
 * @typedef {object} WallHold
 * @property {(inputs: AutoThrottleInputs) => boolean} update  Once per throttle(); true = hold the throttle off
 * @property {() => boolean} holding
 * @property {() => void} reset
 */

/**
 * The wall-reverse hold for createAutoThrottle({hold}). A pinning contact
 * (wallHitAgeS back to 0) starts it, or starts its idle window over; it lets
 * go after `reverseHoldSeconds` of reversing (across brake presses), or after
 * `idleReleaseSeconds` with no brake and no reversing, and then stays
 * disarmed until the car has had no pinning contact for `freeClearSeconds`.
 *
 * @param {Partial<typeof WALL_HOLD>} [params]
 * @returns {WallHold}
 */
export function createWallHold(params = WALL_HOLD) {
    const reverseHoldSeconds = numberOr(params.reverseHoldSeconds, WALL_HOLD.reverseHoldSeconds);
    const idleReleaseSeconds = numberOr(params.idleReleaseSeconds, WALL_HOLD.idleReleaseSeconds);
    const freeClearSeconds = numberOr(params.freeClearSeconds, WALL_HOLD.freeClearSeconds);
    const state = new Float64Array(5);

    return {
        update(inputs) {
            const age = inputs.wallHitAgeS;
            const reversing = inputs.reversingS;
            // A pinning contact since the last call (the clock sets the age to 0 on one).
            const contact = age <= 0 || age < state[LAST_AGE];
            state[LAST_AGE] = age;
            if (state[DISARMED] === 1) {
                // Still pushing into the wall: count from its last contact.
                if (contact) {
                    state[ANCHOR] = 0;
                }
                if (age - state[ANCHOR] >= freeClearSeconds) {
                    state[DISARMED] = 0;
                }
                return false;
            }
            if (contact) {
                state[HOLDING] = 1;
                state[ACTIVE_AGE] = age;
            }
            if (state[HOLDING] === 1) {
                if (inputs.brake > 0 || reversing > 0) {
                    state[ACTIVE_AGE] = age;
                }
                if (reversing >= reverseHoldSeconds) {
                    state[HOLDING] = 0;
                } else if (age - state[ACTIVE_AGE] >= idleReleaseSeconds) {
                    // Not reversing out: the car pushes and the stuck rule has it.
                    state[HOLDING] = 0;
                    state[DISARMED] = 1;
                    state[ANCHOR] = age;
                }
            }
            return state[HOLDING] === 1;
        },

        holding() {
            return state[HOLDING] === 1;
        },

        reset() {
            state.fill(0);
        },
    };
}

/**
 * @typedef {object} WallClock
 * @property {(state: import('./physics.js').CarState, dtS: number) => void} update
 *           Once per frame (or tick), after the sim stepped: reads
 *           state.out.wallHit, vForward and heading
 * @property {() => number} wallHitAgeS  Seconds since the last pinning contact; Infinity for none
 * @property {() => number} reversingS   Seconds reversed since that contact
 * @property {() => void} reset  No contact; call on a reset or a recovery
 */

/**
 * The wall and reverse clocks of AutoThrottleInputs. A contact pins when the
 * car is slower than `wallPinSpeed` and the wall is ahead of it (a car
 * scraping along a wall, or one that reverses into the wall behind it, is
 * not pinned). sim.js keeps state.out.wallHit for four ticks, so a caller at
 * a frame rate above 30 fps sees every contact; a car pushing into a wall
 * makes a new one every tick.
 *
 * @param {Partial<typeof WALL_HOLD>} [params]
 * @returns {WallClock}
 */
export function createWallClock(params = WALL_HOLD) {
    const wallPinSpeed = numberOr(params.wallPinSpeed, WALL_HOLD.wallPinSpeed);
    const wallFacing = numberOr(params.wallFacing, WALL_HOLD.wallFacing);
    const reverseSpeed = numberOr(params.reverseSpeed, WALL_HOLD.reverseSpeed);
    const clock = new Float64Array(3);
    const reset = () => {
        clock[AGE] = Infinity;
        clock[REVERSING] = 0;
        clock[LAST_TICK] = -1;
    };
    reset();

    return {
        update(state, dtS) {
            const dt = dtS > 0 && dtS < Infinity ? dtS : 0;
            const hit = state.out?.wallHit ?? null;
            let pinned = false;
            if (hit !== null && hit.tick !== clock[LAST_TICK]) {
                clock[LAST_TICK] = hit.tick;
                const speed = state.vForward;
                if (speed < wallPinSpeed && speed > -wallPinSpeed) {
                    // The push normal points out of the wall; forward = (sin h, cos h).
                    pinned = hit.nx * dsin(state.heading) + hit.nz * dcos(state.heading) < -wallFacing;
                }
            }
            if (pinned) {
                clock[AGE] = 0;
                clock[REVERSING] = 0;
                return;
            }
            clock[AGE] += dt;
            if (state.vForward < -reverseSpeed) {
                clock[REVERSING] += dt;
            }
        },

        wallHitAgeS() {
            return clock[AGE];
        },

        reversingS() {
            return clock[REVERSING];
        },

        reset,
    };
}

function numberOr(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
