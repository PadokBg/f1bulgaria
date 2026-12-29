/**
 * A human-like driver for the benches (W3b INPUT): the repo autopilot is the
 * brain, and its intent reaches tick() the way a player's hands deliver it,
 * through exactly the aids the game gives a phone or a keyboard:
 *
 *   brain      driveAutopilot at `pace` (with `others` in a race), or the
 *              braking cue (brakeCue.js) as the brake: a player who brakes
 *              while „СПИРАЙ“ is lit
 *   hands      digital steering: sigma-delta key tapping with a minimum hold
 *              (a thumb cannot tap faster); analog steering passes through
 *   reaction   every channel `reactionTicks` late
 *   aids       steerShaping.js on the delayed key (the car's speed and
 *              sideways speed now: its slide rule, in the sim's own frame, on
 *              the touch buttons; Game.js gives a key press no sideways speed),
 *              and the automatic throttle: autoThrottle.js's policy (brake
 *              lifts, wall-reverse hold, lap-1 traffic lift, and with the
 *              steering shaped the plan and front lifts, as Game.js wires them)
 *              or the old 'raw' rule (throttle = brake ? 0 : 1)
 *
 * The tapping closes its loop on what the assist delivers (a model shaper
 * fed with the undelayed key), as a player who knows the assist holds a key
 * longer: with shaping off that is the key itself, so the 'raw' rows equal
 * the step-7 audit's input-proxy driver bit for bit (same queue, same order).
 *
 * Deterministic: the same sim and options give the same inputs on every run
 * and Node version (the aids use plain arithmetic). Used by
 * scripts/game/input-proxy.mjs, RACE's race-bench phone proxy and REGEN's
 * tier driver (build-ghosts).
 *
 *   const driver = createHumanDriver(sim, HUMAN_PRESETS.phone);
 *   sim.reset(false, spawn); driver.reset();
 *   for (;;) { driver.drive(input); sim.tick(input); }
 */

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../../resources/js/game/autopilot.js';
import { AUTO_THROTTLE, LIFT_PLAN_PACE, WALL_HOLD, createAutoThrottle, createWallClock, createWallHold, laneTrafficAhead, needsLift } from '../../../resources/js/game/autoThrottle.js';
import { createBrakeCue } from '../../../resources/js/game/brakeCue.js';
import { FIXED_DT } from '../../../resources/js/game/physics.js';
import { STEER_SHAPING, createSteerShaper } from '../../../resources/js/game/steerShaping.js';

/**
 * Options (ticks win over seconds when both are given):
 * - pace: the brain's autopilot pace
 * - digital: key steering (false = the brain's analog steer, a gamepad)
 * - minHoldTicks / minHoldS: shortest key press or release
 * - reactionTicks / reactionS: delay on every channel
 * - shaping: steerShaping.js on the digital steering
 * - slideRule: false = the keys' assist, no sideways speed for the shaper
 * - autoThrottle: false (the brain's throttle), 'raw' (brake ? 0 : 1) or 'policy'
 *   (the plan and front lifts only with shaping); lift: false = no lifts (A/B)
 * - brake: 'brain' or 'cue'; cue: brakeCue.js params; cueHz: cue updates a second
 * - others: the brain's traffic (sims), race: the race (lane traffic, lap, run over)
 * - shapingParams / throttleParams: tuning overrides for the two aids
 * - wallHold: add autoThrottle.js's wall-reverse hold (Game.js has none: the
 *   brake cannot reverse from rest in physics.js); wallHoldParams: its tuning
 */
export const HUMAN_DRIVER = Object.freeze({
    pace: 0.85,
    digital: true,
    minHoldS: 0.05,
    reactionS: 0,
    shaping: true,
    autoThrottle: 'policy',
    brake: 'brain',
    cueHz: 60,
});

/** The tapping's anti-windup bound (see drive()). */
const ACC_LIMIT = 1.5;

/**
 * The rows of the step-7 audit's input-proxy (ticks of 1/120 s), plus the
 * race-bench phone proxy of LB-12 (hold 0.12 s, reaction 0.15 s) and its
 * desktop twin of LB-A19 (the desk driver: a 0.05 s key press, the assist off
 * as desktop ships, the brain's pedals). `shaping` and `autoThrottle` are what
 * the game ships for each device; input-proxy also runs them with the aids off
 * ('raw', the audit's baseline).
 */
export const HUMAN_PRESETS = Object.freeze({
    pad: Object.freeze({ digital: false, minHoldTicks: 0, reactionTicks: 0, shaping: false, autoThrottle: false }),
    kbd: Object.freeze({ digital: true, minHoldTicks: 6, reactionTicks: 0, shaping: true, slideRule: false, autoThrottle: false }),
    phoneMan: Object.freeze({ digital: true, minHoldTicks: 10, reactionTicks: 0, shaping: true, autoThrottle: false }),
    phone: Object.freeze({ digital: true, minHoldTicks: 10, reactionTicks: 0, shaping: true, autoThrottle: 'policy' }),
    'pad+lag': Object.freeze({ digital: false, minHoldTicks: 0, reactionTicks: 24, shaping: false, autoThrottle: false }),
    'kbd+lag': Object.freeze({ digital: true, minHoldTicks: 6, reactionTicks: 24, shaping: true, slideRule: false, autoThrottle: false }),
    'phone+lag': Object.freeze({ digital: true, minHoldTicks: 10, reactionTicks: 30, shaping: true, autoThrottle: 'policy' }),
    racePhone: Object.freeze({ digital: true, minHoldS: 0.12, reactionS: 0.15, shaping: true, autoThrottle: 'policy' }),
    raceKbd: Object.freeze({ digital: true, minHoldS: 0.05, reactionS: 0.15, shaping: false, slideRule: false, autoThrottle: false }),
});

/**
 * @typedef {object} HumanDriver
 * @property {(input: {steer: number, throttle: number, brake: number}) => {steer: number, throttle: number, brake: number}} drive
 *           Once per sim tick, before sim.tick / stepRace; mutates and returns input
 * @property {() => void} reset  After sim.reset / gridRace: the brain, the hands and the aids start over
 * @property {{presses: number, holdTicks: number, liftTicks: number}} stats
 *           Key presses, ticks under the wall-reverse hold, ticks under the traffic lift
 */

/**
 * @param {import('../../../resources/js/game/sim.js').Simulation} sim
 * @param {Partial<typeof HUMAN_DRIVER> & object} [options]
 * @returns {HumanDriver}
 */
export function createHumanDriver(sim, options = {}) {
    const o = { ...HUMAN_DRIVER, ...options };
    const digital = o.digital === true;
    const minHoldTicks = ticksOf(o.minHoldTicks, o.minHoldS);
    const reactionTicks = ticksOf(o.reactionTicks, o.reactionS);
    const shaping = digital && o.shaping === true;
    const slideRule = o.slideRule !== false;
    const autoThrottle = o.autoThrottle === true ? 'policy' : o.autoThrottle || false;
    if (autoThrottle !== false && autoThrottle !== 'raw' && autoThrottle !== 'policy') {
        throw new RangeError(`autoThrottle: false, 'raw' or 'policy', not ${String(o.autoThrottle)}`);
    }
    const race = o.race ?? null;
    const brainOptions = { pace: o.pace };
    const others = o.others ?? (race ? race.opponents.map((opp) => opp.sim) : null);
    if (others) {
        brainOptions.others = others;
    }
    const cue = o.brake === 'cue' ? createBrakeCue(sim.track, o.cue) : null;
    const cueEvery = Math.max(1, Math.round(1 / (FIXED_DT * (o.cueHz > 0 ? o.cueHz : HUMAN_DRIVER.cueHz))));

    const shapingParams = o.shapingParams ?? STEER_SHAPING;
    const shaper = createSteerShaper(shapingParams);
    const model = createSteerShaper(shapingParams);
    const policy = createAutoThrottle({ ...(o.throttleParams ?? AUTO_THROTTLE), hold: o.wallHold === true ? createWallHold(o.wallHoldParams ?? WALL_HOLD) : null });
    const clock = createWallClock(o.wallHoldParams ?? WALL_HOLD);
    const inputs = { brake: 0, wallHitAgeS: Infinity, reversingS: 0, aheadGapM: Infinity, closingMs: 0, raceLap: 0, lift: false };
    const liftPlan = autoThrottle === 'policy' && shaping && o.lift !== false ? speedPlanFor(sim.track, LIFT_PLAN_PACE) : null;
    const raw = { steer: 0, throttle: 0, brake: 0 };
    const queue = [];
    const stats = { presses: 0, holdTicks: 0, liftTicks: 0 };

    let acc = 0;
    let held = 0;
    let holding = 0;
    let delivered = 0;
    let tick = 0;
    let cueState = 0;

    const reset = () => {
        resetAutopilotDriver(sim);
        shaper.reset();
        model.reset();
        policy.reset();
        clock.reset();
        cue?.reset();
        queue.length = 0;
        acc = 0;
        held = 0;
        holding = 0;
        delivered = 0;
        tick = 0;
        cueState = 0;
        stats.presses = 0;
        stats.holdTicks = 0;
        stats.liftTicks = 0;
    };

    return {
        stats,
        reset,

        drive(input) {
            driveAutopilot(sim, raw, brainOptions);
            const speed = sim.state.vForward;
            let brakeIntent = raw.brake;
            if (cue !== null) {
                if (tick % cueEvery === 0) {
                    cueState = sim.recovering ? 0 : cue.update(sim.trackIndexHint ?? 0, speed, cueEvery * FIXED_DT);
                }
                brakeIntent = cueState;
            }
            tick++;

            let steer = raw.steer;
            if (digital) {
                // The step-7 audit's tapping: the error accumulates only between
                // holds, and a press or release lasts at least minHoldTicks.
                // Clamped to ±1.5: unshaped the sum never leaves (−1.5, 1.5]
                // (so the audit's rows are unchanged), but when the assist
                // caps the delivered steer below the intent it would wind up
                // and hold the key long after the intent has turned.
                if (holding > 0) {
                    holding--;
                } else {
                    acc += raw.steer - delivered;
                    acc = acc > ACC_LIMIT ? ACC_LIMIT : acc < -ACC_LIMIT ? -ACC_LIMIT : acc;
                    const next = acc > 0.5 ? 1 : acc < -0.5 ? -1 : 0;
                    if (next !== held) {
                        if (next !== 0) {
                            stats.presses++;
                        }
                        held = next;
                        holding = minHoldTicks;
                    }
                }
                delivered = shaping ? model.shape(held, speed, FIXED_DT, slideRule ? sim.state.vLateral : 0) : held;
                steer = held;
            }

            queue.push(steer, raw.throttle, brakeIntent);
            if (queue.length > (reactionTicks + 1) * 3) {
                queue.splice(0, 3);
            }
            const lateSteer = queue[0];
            const lateThrottle = queue[1];
            const lateBrake = queue[2];

            // The sim's frame: a positive steer is the counter-steer of a
            // positive vLateral (physics.js's own assist), no sign flip here.
            input.steer = shaping ? shaper.shape(lateSteer, speed, FIXED_DT, slideRule ? sim.state.vLateral : 0) : lateSteer;
            input.brake = lateBrake;
            if (autoThrottle === 'raw') {
                input.throttle = lateBrake ? 0 : 1;
            } else if (autoThrottle === 'policy') {
                if (sim.recovering) {
                    clock.reset();
                    policy.reset();
                } else {
                    clock.update(sim.state, FIXED_DT);
                }
                inputs.brake = lateBrake;
                inputs.wallHitAgeS = clock.wallHitAgeS();
                inputs.reversingS = clock.reversingS();
                // The lifts are the aid's, not the thumb's: no reaction, the car as it is now.
                inputs.lift = needsLift(sim, liftPlan);
                if (race !== null && race.result === null) {
                    inputs.raceLap = Math.max(1, race.playerLaps.laps);
                    laneTrafficAhead(sim, race.opponents, inputs);
                } else {
                    inputs.raceLap = 0;
                    inputs.aheadGapM = Infinity;
                    inputs.closingMs = 0;
                }
                input.throttle = policy.throttle(inputs);
                if (policy.holding()) {
                    stats.holdTicks++;
                } else if (input.throttle === 0 && !lateBrake) {
                    stats.liftTicks++;
                }
            } else {
                input.throttle = lateThrottle;
            }

            // The run is decided: the car coasts, as Game.js lets it.
            if (race !== null ? race.result !== null : sim.phase === 'finished') {
                input.throttle = 0;
            }
            return input;
        },
    };
}

function ticksOf(ticks, seconds) {
    if (Number.isInteger(ticks) && ticks >= 0) {
        return ticks;
    }
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / FIXED_DT) : 0;
}
