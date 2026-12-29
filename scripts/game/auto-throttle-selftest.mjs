/**
 * The phone's automatic throttle (autoThrottle.js, W3b A4.8 and the W3.3
 * client half):
 *
 * - the brake lifts it, in every state;
 * - the lap-1 traffic lift: off while the nearest car ahead in the lane is
 *   closer than 20 m and closing faster than 3 m/s, on lap 1 of a race only;
 * - laneTrafficAhead: the nearest car ahead within the lane, across the line,
 *   never one behind, beside or recovering;
 * - the lifts for stepped steering (needsLift): the plan lift, off at or over
 *   the plan of the next 0.22 s less 0.5 m/s; the front lift, off past 0.9 of
 *   the front's peak slip, on the road above 15 m/s; neither without a plan, so
 *   for tilt and without the assist; Game.js wires them to the assist;
 * - in the sim: the phone preset on Monza at the paces where the plain policy
 *   looped (82 recoveries in one lap at 0.89) stays under LB-A11's 3 a lap;
 * - the wall-reverse hold (createWallHold, passed in): after the car stops
 *   against a wall nose first the throttle stays off until it has reversed for
 *   1 s (across brake presses); a new pinning contact starts over; a player
 *   who does nothing for 2.5 s gets the throttle back, the hold disarmed until
 *   the car has been off the wall for 1 s. The wall clock: a contact pins only
 *   slow with the wall ahead; sim.js holds wallHit four ticks, counted once;
 * - the hold is wired in Game.js exactly when physics.js can reverse a car
 *   from rest: today it cannot (the brake clamps a car below 0.3 m/s to a
 *   standstill), so a hold would keep a player who holds the brake against the
 *   wall; shown in the sim on Monaco (the step-7 audit's pinned placement).
 *   The sim runs hold on the snapshot's sim.js and on SIM's W3.3 sim.js
 *   (from R0 on), whose wall-stuck rule recovers a car standing at the wall;
 * - throttle(), laneTrafficAhead and the hold's pieces allocate nothing
 *   (TurboFan, child process, leak control); Game-only (the page never
 *   imports it).
 *
 *   node scripts/game/auto-throttle-selftest.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { speedPlanFor } from '../../resources/js/game/autopilot.js';
import { AUTO_THROTTLE, LIFT_PLAN_PACE, LIFT_TUNING, WALL_HOLD, createAutoThrottle, createWallClock, createWallHold, laneTrafficAhead, needsLift } from '../../resources/js/game/autoThrottle.js';
import { CAR, FIXED_DT } from '../../resources/js/game/physics.js';
import { createSimFromData, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const loadSim = (slug) => createSimFromData(JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8')));

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probePolicy(process.argv[3] === 'leak'));
    process.exit(0);
}

let failures = 0;
function check(name, fn) {
    try {
        fn();
        console.log(`  ok  ${name}`);
    } catch (error) {
        failures++;
        console.error(`  FAIL ${name}\n       ${error.message}`);
    }
}

const inputs = (over = {}) => ({ brake: 0, wallHitAgeS: Infinity, reversingS: 0, aheadGapM: Infinity, closingMs: 0, raceLap: 0, ...over });
const withHold = () => createAutoThrottle({ ...AUTO_THROTTLE, hold: createWallHold() });

check('the tuning is frozen as documented (A4.8: 20 m, 3 m/s, lap 1; the lifts: plan 0.85, 0.22 s, 0.5 m/s, front 0.9 above 15 m/s; the hold: 1 s of reversing, 2.5 s idle, 1 s clear)', () => {
    assert.deepEqual({ ...AUTO_THROTTLE }, { trafficLap: 1, trafficGapM: 20, trafficClosingMs: 3, laneHalfWidthM: 2 });
    assert.deepEqual({ ...LIFT_TUNING }, { planPace: 0.85, planLeadS: 0.22, planMarginMs: 0.5, frontUse: 0.9, frontMinMs: 15 });
    assert.equal(LIFT_PLAN_PACE, LIFT_TUNING.planPace);
    assert.deepEqual({ ...WALL_HOLD }, { wallPinSpeed: 3.5, wallFacing: 0.25, reverseSpeed: 0.5, reverseHoldSeconds: 1, idleReleaseSeconds: 2.5, freeClearSeconds: 1 });
    assert.ok(Object.isFrozen(AUTO_THROTTLE) && Object.isFrozen(WALL_HOLD));
});

check('the brake lifts it in every state; otherwise full throttle; no hold unless one is passed in', () => {
    const policy = createAutoThrottle();
    assert.equal(policy.throttle(inputs()), 1);
    assert.equal(policy.throttle(inputs({ brake: 1 })), 0);
    assert.equal(policy.throttle(inputs({ brake: 1, raceLap: 1, aheadGapM: 5, closingMs: 9 })), 0);
    assert.equal(policy.throttle(inputs({ wallHitAgeS: 0 })), 1, 'a pinning contact does not hold without a hold');
    assert.equal(policy.holding(), false);
    policy.reset();
    assert.equal(withHold().throttle(inputs({ brake: 1, wallHitAgeS: 0 })), 0, 'and under a hold');
});

check('A4.8 traffic lift: lap 1, the car ahead in the lane < 20 m and closing > 3 m/s; never otherwise', () => {
    const policy = createAutoThrottle();
    const lift = (over) => policy.throttle(inputs(over)) === 0;
    assert.ok(lift({ raceLap: 1, aheadGapM: 19.9, closingMs: 3.1 }));
    assert.ok(lift({ raceLap: 1, aheadGapM: 5, closingMs: 12 }));
    assert.ok(!lift({ raceLap: 1, aheadGapM: 20, closingMs: 10 }), 'at 20 m');
    assert.ok(!lift({ raceLap: 1, aheadGapM: 10, closingMs: 3 }), 'at 3 m/s');
    assert.ok(!lift({ raceLap: 1, aheadGapM: 10, closingMs: -4 }), 'pulling away');
    assert.ok(!lift({ raceLap: 2, aheadGapM: 10, closingMs: 10 }), 'lap 2');
    assert.ok(!lift({ raceLap: 0, aheadGapM: 10, closingMs: 10 }), 'not a race');
    assert.ok(!lift({ raceLap: 1, aheadGapM: Infinity, closingMs: 0 }), 'nobody ahead');
});

/** Puts a sim on the centreline at `index`, `lateral` m to the side, at `speed` m/s (no tick). */
function place(sim, index, lateral, speed) {
    const t = sim.track;
    const i = ((index % t.count) + t.count) % t.count;
    sim.state.x = t.xs[i] + t.nx[i] * lateral;
    sim.state.z = t.zs[i] + t.nz[i] * lateral;
    sim.state.heading = Math.atan2(t.tx[i], t.tz[i]);
    sim.state.vForward = speed;
    sim.trackIndexHint = i;
    sim.lastProgress = i / t.count;
    sim.recovering = false;
}

check('inputs.lift lifts it; a caller that reads no lift gets none; the brake, the traffic lift and the hold branch untouched', () => {
    const policy = createAutoThrottle();
    const lift = (over) => policy.throttle(inputs(over)) === 0;
    assert.ok(lift({ lift: true }));
    assert.ok(!lift({ lift: false }));
    assert.ok(!lift({}), 'the wall-pin bench, C4 as first delivered');
    assert.ok(lift({ brake: 1, lift: false }), 'the brake still lifts');
    assert.ok(lift({ raceLap: 1, aheadGapM: 10, closingMs: 10, lift: false }), 'the traffic lift still lifts');
    assert.equal(withHold().throttle(inputs({ wallHitAgeS: 0, lift: false })), 0, 'the hold branch still holds');
});

check('needsLift: the plan lift over 0.22 s of the speed, across the line, 0.5 m/s under the plan; the front lift past 0.9 of the peak, on the road above 15 m/s; no plan, never', () => {
    const sim = loadSim('red_bull_ring');
    const { count, spacing } = sim.track;
    const hint = count - 3;
    const speed = 50;
    const plan = new Float64Array(count).fill(80);
    sim.trackIndexHint = hint;
    sim.state.vForward = speed;
    sim.offSurface = null;
    sim.state.out.slipAngF = 0;
    assert.equal(needsLift(sim, plan), false, 'under the plan, the front easy');
    // 50 m/s × 0.22 s + one sample of track ahead: the samples hint … hint + n, across the line.
    const n = Math.floor((speed * LIFT_TUNING.planLeadS + spacing) / spacing);
    plan[(hint + n + 1) % count] = 21;
    plan[(hint + count - 1) % count] = 11;
    assert.equal(needsLift(sim, plan), false, 'the sample past the far end and the one behind do not count');
    plan[(hint + n) % count] = speed + LIFT_TUNING.planMarginMs;
    assert.equal(needsLift(sim, plan), true, 'the far sample, at the speed plus the margin');
    plan[(hint + n) % count] = speed + LIFT_TUNING.planMarginMs + 0.01;
    assert.equal(needsLift(sim, plan), false, 'just above it');
    plan[(hint + n) % count] = 80;
    assert.equal(needsLift(sim, null), false, 'no plan');
    const peak = CAR.gripPeakSlipFront;
    sim.state.out.slipAngF = -peak * 0.95;
    assert.equal(needsLift(sim, plan), true, 'past 0.9 of the front peak, either sign');
    assert.equal(needsLift(sim, null), false, 'no plan (tilt, the assist off): no front lift either');
    sim.state.out.slipAngF = peak * 0.85;
    assert.equal(needsLift(sim, plan), false, 'under it');
    sim.state.out.slipAngF = peak * 2;
    sim.offSurface = 'gravel';
    assert.equal(needsLift(sim, plan), false, 'off the road: no front lift');
    sim.offSurface = null;
    sim.state.vForward = LIFT_TUNING.frontMinMs;
    assert.equal(needsLift(sim, plan), false, 'at a crawl: no front lift');
    sim.state.vForward = -3;
    assert.equal(needsLift(sim, plan), false, 'rolling back: nothing');
});

check('the lifts go with the steering assist in Game.js: tilt and the assist off have no plan', () => {
    const gameFile = join(root, 'resources/js/game/Game.js');
    const game = existsSync(gameFile) ? readFileSync(gameFile, 'utf8') : '';
    if (!/\bneedsLift\s*\(/.test(game)) {
        console.log('       Game.js does not read the lifts yet (before INT-b): checked once it does');
        return;
    }
    assert.match(game, /this\.autoThrottlePlan = this\.steerAssist \? speedPlanFor\(this\.track, LIFT_PLAN_PACE\) : null;/);
    assert.match(game, /inputs\.lift = needsLift\(this\.sim, this\.autoThrottlePlan\);/);
    assert.match(game, /autoThrottleInputs = \{[^}]*lift: false \}/, 'one fixed shape');
});

check('in the sim (Monza, the phone preset at the paces of the old loop): the lap finishes with at most 3 recoveries', () => {
    const data = JSON.parse(readFileSync(join(root, 'public/game-tracks/monza.json'), 'utf8'));
    for (const pace of [0.89, 0.9]) {
        const sim = createSimFromData(data);
        sim.reset(false, soloSpawnIndex(sim.track));
        const driver = createHumanDriver(sim, { ...HUMAN_PRESETS.phone, pace });
        driver.reset();
        const input = { steer: 0, throttle: 0, brake: 0 };
        let recoveries = 0;
        let lap = null;
        for (let tick = 0; tick < 240 * 120 && lap === null; tick++) {
            driver.drive(input);
            const was = sim.recovering;
            const event = sim.tick(input);
            recoveries += sim.recovering && !was ? 1 : 0;
            lap = event?.type === 'finished' ? event : null;
        }
        assert.ok(lap !== null, `phone at ${pace} finishes within 4 minutes`);
        assert.ok(recoveries <= 3, `phone at ${pace}: ${recoveries} recoveries`);
        console.log(`       phone ${pace}: lap ${(lap.lapMs / 1000).toFixed(3)} s, ${recoveries} recoveries`);
    }
});

check('laneTrafficAhead: the nearest car ahead in the lane, across the line; not behind, beside or recovering', () => {
    const player = loadSim('red_bull_ring');
    const [a, b, c] = [loadSim('red_bull_ring'), loadSim('red_bull_ring'), loadSim('red_bull_ring')];
    const spacing = player.track.spacing;
    const out = { aheadGapM: 0, closingMs: 0 };
    place(player, 100, 0, 40);
    place(a, 100 + Math.round(15 / spacing), 0.5, 30);
    place(b, 100 + Math.round(9 / spacing), 3, 20);
    place(c, 100 - Math.round(5 / spacing), 0, 60);
    laneTrafficAhead(player, [{ sim: a }, { sim: b }, { sim: c }], out);
    assert.ok(Math.abs(out.aheadGapM - Math.round(15 / spacing) * spacing) < 1e-6, `gap ${out.aheadGapM}`);
    assert.equal(out.closingMs, 10);
    // The car beside moves into the lane.
    place(b, 100 + Math.round(9 / spacing), 1.5, 20);
    laneTrafficAhead(player, [{ sim: a }, { sim: b }, { sim: c }], out);
    assert.equal(out.closingMs, 20, 'the nearer car in the lane');
    b.recovering = true;
    laneTrafficAhead(player, [{ sim: a }, { sim: b }, { sim: c }], out);
    assert.equal(out.closingMs, 10, 'a recovering car is not traffic');
    // Across the line: the player just before it, the other just after.
    const count = player.track.count;
    place(player, count - 2, 0, 40);
    place(a, 3, 0, 35);
    laneTrafficAhead(player, [{ sim: a }], out);
    assert.ok(out.aheadGapM > 0 && out.aheadGapM < 6 * spacing + 1e-6, `gap across the line ${out.aheadGapM}`);
    player.recovering = true;
    laneTrafficAhead(player, [{ sim: a }], out);
    assert.equal(out.aheadGapM, Infinity, 'a recovering player sees no traffic');
    laneTrafficAhead(loadSim('red_bull_ring'), [], out);
    assert.equal(out.aheadGapM, Infinity);
    assert.equal(out.closingMs, 0);
});

/** Drives a policy through [seconds, phase] steps at 120 Hz with a synthetic wall clock; the throttle per tick. */
function run(policy, phases) {
    const out = [];
    let age = Infinity;
    let reversing = 0;
    for (const [seconds, phase] of phases) {
        for (let t = 0; t < Math.round(seconds / FIXED_DT); t++) {
            if (phase.contact && t === 0) {
                age = 0;
                reversing = 0;
            } else {
                age += FIXED_DT;
            }
            if (phase.reversing) {
                reversing += FIXED_DT;
            }
            out.push(policy.throttle(inputs({ brake: phase.brake ? 1 : 0, wallHitAgeS: age, reversingS: reversing })));
        }
    }
    return out;
}

check('the hold: off from the contact until 1 s of reversing (across presses), then on; a new contact starts over', () => {
    const policy = withHold();
    const throttle = run(policy, [
        [0.3, { contact: true }],
        [0.6, { brake: true, reversing: true }],
        [0.5, {}],
        [0.39, { brake: true, reversing: true }],
        [0.5, {}],
        [0.02, { brake: true, reversing: true }],
        [0.5, {}],
    ]);
    const ticks = (s) => Math.round(s / FIXED_DT);
    assert.ok(throttle.slice(0, ticks(0.3 + 0.6 + 0.5 + 0.39 + 0.5)).every((x) => x === 0), 'held off while reversed < 1 s, brake released or not');
    assert.deepEqual(throttle.slice(-ticks(0.5)), new Array(ticks(0.5)).fill(1), 'on after 1 s of reversing in all');
    assert.ok(!policy.holding());
    const again = run(policy, [[0.1, { contact: true }]]);
    assert.ok(again.every((x) => x === 0) && policy.holding(), 'a new pinning contact holds again');
    policy.reset();
    assert.equal(policy.throttle(inputs({ wallHitAgeS: 0.5 })), 1, 'reset(): no hold');
});

check('the hold: nothing for 2.5 s gives the throttle back, disarmed until 1 s off the wall; braking keeps it', () => {
    const policy = withHold();
    const idle = run(policy, [[2.6, { contact: true }]]);
    const at = idle.indexOf(1);
    assert.ok(Math.abs(at * FIXED_DT - 2.5) <= FIXED_DT, `released after ${(at * FIXED_DT).toFixed(3)} s`);
    for (let i = 0; i < 300; i++) {
        assert.equal(policy.throttle(inputs({ wallHitAgeS: 0 })), 1, 'disarmed while it pushes into the wall');
    }
    for (let i = 0; i <= Math.round(1 / FIXED_DT); i++) {
        policy.throttle(inputs({ wallHitAgeS: i * FIXED_DT }));
    }
    assert.equal(policy.throttle(inputs({ wallHitAgeS: 0 })), 0, 're-armed after 1 s off the wall');
    // Released with no new contact at all: re-armed 1 s after the release.
    const quiet = withHold();
    run(quiet, [[2.6, { contact: true }], [1.05, {}]]);
    assert.equal(quiet.throttle(inputs({ wallHitAgeS: 0 })), 0);
    const busy = withHold();
    const kept = run(busy, [[0.1, { contact: true }], [2, { brake: true }], [2, {}]]);
    assert.ok(kept.slice(0, Math.round(4 / FIXED_DT)).every((x) => x === 0), 'a player who brakes keeps the hold past the idle window');
});

const ahead = { nx: 0, nz: -1 };
check('the wall clock: pins only slow and nose-in; counts a held wallHit once; reversing accumulates; reset()', () => {
    const clock = createWallClock();
    assert.equal(clock.wallHitAgeS(), Infinity);
    const state = (vForward, heading, hit) => ({ vForward, heading, out: { wallHit: hit } });
    // Heading 0 → forward (0, 1); a wall ahead pushes along (0, −1).
    clock.update(state(2, 0, { ...ahead, tick: 10 }), FIXED_DT);
    assert.equal(clock.wallHitAgeS(), 0, 'slow, nose-in: pinned');
    for (let i = 0; i < 3; i++) {
        clock.update(state(0, 0, { ...ahead, tick: 10 }), FIXED_DT);
    }
    assert.ok(Math.abs(clock.wallHitAgeS() - 3 * FIXED_DT) < 1e-12, 'the same held hit counts once');
    for (const [name, s] of [
        ['a scrape at speed', state(12, 0, { ...ahead, tick: 20 })],
        ['parallel to the wall', state(1, 0, { nx: 1, nz: 0, tick: 21 })],
        ['reversing into the wall behind', state(-2, 0, { nx: 0, nz: 1, tick: 22 })],
        ['15° in (not past the facing limit)', state(1, 0, { nx: 0.966, nz: -0.24, tick: 23 })],
    ]) {
        const before = clock.wallHitAgeS();
        clock.update(s, FIXED_DT);
        assert.ok(clock.wallHitAgeS() > before, name);
    }
    clock.reset();
    clock.update(state(-3, 0, null), 0.5);
    clock.update(state(-0.4, 0, null), 0.5);
    clock.update(state(-3, 0, null), 0.25);
    assert.equal(clock.reversingS(), 0.75, 'only rolling back faster than 0.5 m/s counts');
    clock.update(state(1, 0, { ...ahead, tick: 40 }), FIXED_DT);
    assert.equal(clock.reversingS(), 0, 'a new pinning contact restarts the reversing clock');
    clock.reset();
    assert.equal(clock.wallHitAgeS(), Infinity);
    clock.update(state(1, 0, { ...ahead, tick: 40 }), NaN);
    assert.equal(clock.wallHitAgeS(), 0, 'after reset() the same tick number is a new contact');
});

/**
 * Monaco, the car 3 m from a wall heading 60° into it at 8 m/s (the step-7
 * audit's pinned bench), driven by a policy with the wall clock; `player(k,
 * contactAt)` returns the player's {brake, steer}. Per tick: throttle,
 * vForward, the hold, whether a pinning contact came in, whether the sim is
 * recovering the car (SIM's W3.3 wall-stuck rule, from R0 on, lifts a car
 * that stays slow at a wall, whatever the pedals; the snapshot's sim.js only
 * one that keeps pushing).
 */
function pinnedRun(player, seconds, hold) {
    const sim = loadSim('monaco');
    const t = sim.track;
    let index = 0;
    for (let i = 0; i < t.count; i += 7) {
        if (Number.isFinite(t.wallLeft[i]) && t.wallLeft[i] <= t.halfWidths[i] + 3) {
            index = i;
            break;
        }
    }
    sim.reset(false);
    const lateral = -(t.wallLeft[index] - 3);
    sim.state.x = t.xs[index] + t.nx[index] * lateral;
    sim.state.z = t.zs[index] + t.nz[index] * lateral;
    sim.state.heading = Math.atan2(t.tx[index], t.tz[index]) + 1.05;
    sim.state.vForward = 8;
    sim.trackIndexHint = index;
    const policy = hold ? withHold() : createAutoThrottle();
    const clock = createWallClock();
    const input = { steer: 0, throttle: 0, brake: 0 };
    const rows = [];
    let contactAt = null;
    for (let k = 0; k < Math.round(seconds / FIXED_DT); k++) {
        clock.update(sim.state, FIXED_DT);
        const contact = clock.wallHitAgeS() === 0;
        if (contactAt === null && contact) {
            contactAt = k;
        }
        const hands = player(k, contactAt);
        input.brake = hands.brake;
        input.steer = hands.steer;
        input.throttle = policy.throttle(inputs({ brake: input.brake, wallHitAgeS: clock.wallHitAgeS(), reversingS: clock.reversingS() }));
        rows.push({ throttle: input.throttle, v: sim.state.vForward, holding: policy.holding(), contact, recovering: sim.recovering === true });
        sim.tick(input);
    }
    return { rows, contactAt };
}

check('the hold is wired in Game.js exactly when physics.js can reverse a car from rest (today: neither)', () => {
    // A car at rest on the RBR grid straight, the brake held for 2 s.
    const sim = loadSim('red_bull_ring');
    sim.reset(false);
    let slowest = 0;
    for (let k = 0; k < 240; k++) {
        sim.tick({ steer: 0, throttle: 0, brake: 1 });
        slowest = Math.min(slowest, sim.state.vForward);
    }
    const reversesFromRest = slowest < -0.5;
    const gameFile = join(root, 'resources/js/game/Game.js');
    const wired = existsSync(gameFile) && /\bcreateWallHold\s*\(/.test(readFileSync(gameFile, 'utf8'));
    assert.equal(wired, reversesFromRest, reversesFromRest
        ? 'the brake now reverses from rest: wire createWallHold and createWallClock into Game.js (W3.3) and the hint holds'
        : 'Game.js wires the wall hold, but the brake cannot reverse from rest: a player holding the brake would stay against the wall');
    console.log(`       brake held 2 s at rest: slowest ${slowest.toFixed(2)} m/s; the hold is ${wired ? '' : 'not '}wired`);
});

check('in the sim (Monaco, nose-in at a wall), the shipped policy: the brake lifts, cannot reverse; released, full throttle, and the car is not trapped', () => {
    // A player who reacts 0.3 s after the contact and holds „Спирачка“ for 2 s.
    const { rows, contactAt } = pinnedRun((k, contact) => {
        const braking = contact !== null && k >= contact + Math.round(0.3 / FIXED_DT) && k < contact + Math.round(2.3 / FIXED_DT);
        return { brake: braking ? 1 : 0, steer: braking ? 1 : 0 };
    }, 4, false);
    assert.ok(contactAt !== null && contactAt * FIXED_DT < 1, 'the car reaches the wall');
    const braking = rows.slice(contactAt + Math.round(0.4 / FIXED_DT), contactAt + Math.round(2.3 / FIXED_DT));
    assert.ok(braking.every((row) => row.throttle === 0 && row.v > -0.31), 'the brake lifts the throttle, and holding it never reverses the car');
    const after = rows.slice(contactAt + Math.round(2.4 / FIXED_DT));
    assert.ok(after.every((row) => row.throttle === 1 && !row.holding), 'released: full throttle, no hold');
    // Not trapped either way: the snapshot's sim.js sees the car push into the
    // wall again (its stuck rule takes it from there); SIM's W3.3 rule has
    // already recovered the car that stood braked at the wall.
    const recoveredAt = rows.findIndex((row) => row.recovering);
    assert.ok(recoveredAt >= 0 || after.some((row) => row.contact), 'the car pushes into the wall again, or sim.js recovers it');
    console.log(`       ${recoveredAt >= 0 ? `sim.js recovers the car ${((recoveredAt - contactAt) * FIXED_DT).toFixed(2)} s after the contact (the W3.3 wall-stuck rule)` : 'the car pushes into the wall again (no wall-stuck rule in this sim.js)'}`);
});

check('in the sim, with a hold: a player who does nothing gets the throttle back 2.5 s after the last contact', () => {
    const { rows, contactAt } = pinnedRun(() => ({ brake: 0, steer: 0 }), 6, true);
    const backAt = rows.findIndex((row, k) => k > contactAt && row.throttle === 1);
    let lastContact = contactAt;
    for (let k = contactAt; k < backAt; k++) {
        if (rows[k].contact) {
            lastContact = k;
        }
    }
    const waited = (backAt - lastContact) * FIXED_DT;
    assert.ok(Math.abs(waited - 2.5) <= 2 * FIXED_DT, `back ${waited.toFixed(3)} s after the last contact`);
    assert.ok(rows.slice(backAt).every((row) => row.throttle === 1), 'and stays on while the car pushes (disarmed)');
    console.log(`       contact at ${(contactAt * FIXED_DT).toFixed(2)} s, the last at ${(lastContact * FIXED_DT).toFixed(2)} s, throttle back at ${(backAt * FIXED_DT).toFixed(2)} s`);
});

check('in the sim, with a hold: a player who follows the hint and holds the brake never reverses out (why it is not wired)', () => {
    const { rows, contactAt } = pinnedRun((k, contact) => ({ brake: contact !== null && k >= contact + Math.round(0.3 / FIXED_DT) ? 1 : 0, steer: 0 }), 8, true);
    const held = rows.slice(contactAt + Math.round(0.4 / FIXED_DT));
    assert.ok(held.every((row) => row.throttle === 0 && Math.abs(row.v) < 0.31), '7+ s still: no reverse, no push');
    // Only sim.js's own wall-stuck rule (SIM, W3.3) gets this car away from the wall.
    const recovered = held.some((row) => row.recovering);
    console.log(`       ${recovered ? 'sim.js recovers it (the W3.3 wall-stuck rule); the hold itself never lets go' : 'it stays at the wall (no wall-stuck rule in this sim.js)'}`);
});

check('imports only dmath.js and physics.js; Game-only (the page never imports it)', () => {
    const source = readFileSync(join(root, 'resources/js/game/autoThrottle.js'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    assert.deepEqual(imports, ['./dmath.js', './physics.js']);
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(window|document|navigator|localStorage)\b|from 'three'/);
    for (const file of pageSources()) {
        assert.doesNotMatch(readFileSync(file, 'utf8'), /['"`][^'"`\n]*\/autoThrottle(?:\.js)?['"`]/, `${file} must not import the Game-only autoThrottle.js`);
    }
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('throttle(), laneTrafficAhead, needsLift, the hold and the wall clock allocate nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `a frame allocates ${clean.toFixed(1)} B`);
    });
}

/** The page and its components: they must never reach a Game-only module. */
function pageSources() {
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(path);
            } else if (/\.(vue|js)$/.test(entry.name)) {
                files.push(path);
            }
        }
    };
    walk(join(root, 'resources/js/Pages'));
    walk(join(root, 'resources/js/Components'));
    return files;
}

function probePolicy(leak) {
    const player = loadSim('red_bull_ring');
    const rivals = [loadSim('red_bull_ring'), loadSim('red_bull_ring'), loadSim('red_bull_ring')].map((sim) => ({ sim }));
    place(player, 200, 0, 50);
    rivals.forEach((rival, i) => place(rival.sim, 200 + 4 * (i + 1), i - 1, 45));
    const shipped = createAutoThrottle();
    // The probe runs before the module's consts are initialised: no withHold() here.
    const held = createAutoThrottle({ ...AUTO_THROTTLE, hold: createWallHold() });
    const clock = createWallClock();
    const plan = speedPlanFor(player.track, 0.85);
    const frame = { brake: 0, wallHitAgeS: Infinity, reversingS: 0, aheadGapM: Infinity, closingMs: 0, raceLap: 1, lift: false };
    const hit = { nx: 0, nz: -1, tick: 0 };
    const state = { vForward: 1, heading: 0, out: { wallHit: null } };
    const input = { steer: 0, throttle: 0, brake: 0 };
    const kept = new Array(64).fill(null);
    return (i) => {
        hit.tick = i;
        state.out.wallHit = i % 200 === 0 ? hit : null;
        state.vForward = i % 400 < 300 ? 1 : -2;
        clock.update(state, i % 3 === 0 ? 1 / 30 : 1 / 60);
        laneTrafficAhead(player, rivals, frame);
        player.state.vForward = 20 + (i % 40);
        frame.lift = needsLift(player, i % 7 === 0 ? null : plan);
        frame.brake = (i >> 4) & 1;
        frame.wallHitAgeS = clock.wallHitAgeS();
        frame.reversingS = clock.reversingS();
        input.throttle = shipped.throttle(frame);
        input.brake = held.throttle(frame);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

if (failures > 0) {
    console.error(`auto-throttle-selftest: ${failures} check(s) failed`);
    process.exit(1);
}
console.log('auto-throttle-selftest: the brake, the lap-1 traffic lift, the lane traffic, the lifts for stepped steering, the wall hold and its clock, the sim runs and the allocation probe passed.');
