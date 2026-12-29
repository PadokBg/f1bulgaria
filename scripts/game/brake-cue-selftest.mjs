/**
 * The braking cue (brakeCue.js), „СПИРАЙ“ on the HUD:
 *
 * - closed loop, the first run's worst case: a phone novice with automatic
 *   throttle (full gas whenever the brake is up) who holds the brake exactly
 *   while the cue is lit, 0.3 s late on both edges, autopilot steering, the
 *   cue evaluated per rendered frame at 16, 30, 60 and 144 fps, on Red Bull
 *   Ring, Monza, Monaco and Circuit of the Americas: a valid lap with no stuck
 *   recovery (out-lap included), never dark while the car is over the plan
 *   by more than the corner margin, about one vibration per braking zone,
 *   a bounded number of stops, at most 4 state changes in any 1 s;
 * - open loop: a driver who arrives too fast (the car's own acceleration,
 *   top speed and the bots' pace-1 braking) sees it before the braking
 *   point of every braking zone, at 16, 30 and 60 fps and jittered frames;
 *   a lit cue goes out within a bounded distance once the plan opens up
 *   (the shortest lit spell's distance included);
 * - at most 4 state changes in any 1 s for the late braker on all 24 tracks
 *   at 16, 30, 60, 120 and 144 fps and jittered frames: the box is saturated
 *   red (D-W2-RED, B10, LD-3; step 7 W3 LB-A7), so every lit spell lasts 0.5 s;
 * - quiet where it should be: a straight at constant speed, a crawl below
 *   the floor, a driver who brakes along the plan 60 m early;
 * - hysteresis: the same edges at every frame rate (±2 or 15 %), each lit
 *   period at least minOnSeconds, no flip at a fixed place and constant speed;
 * - buzzed(): on a rising edge, at most once per buzzGapSeconds;
 * - reset(), standstill, reverse and junk input;
 * - update() allocates nothing (TurboFan, child process, leak control);
 * - the module stays on the Game side of the chunk split.
 *
 * The closed loop drives the live sim.js: a change to the car, the track
 * limits or the recovery rules can move these numbers, and should be looked at.
 *
 *   node scripts/game/brake-cue-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLANNER, driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { BRAKE_CUE, createBrakeCue, measureTraffic } from '../../resources/js/game/brakeCue.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { CIRCLE_RADIUS, HALF_LENGTH } from '../../resources/js/game/collisions.js';
import { CAR, FIXED_DT } from '../../resources/js/game/physics.js';
import { createSimFromData, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACKS = ['red_bull_ring', 'monza', 'monaco', 'americas'];
const RATES = [60, 30, 16, 'jitter'];
/** A braking zone of the plan: a falling run that loses at least this much, m/s. */
const ZONE_DROP = 5;
/** brakeCue.js PLAN_STEP: a fall smaller than this is a corner's flat bottom. */
const PLAN_STEP = 1;
/** The closed-loop player's reaction, seconds, on both pedal edges. */
const REACTION = 0.3;

let checks = 0;
function check(name, test) {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

/** step 7 W3 LB-A7: the most state changes the box may make in any 1 s, and the shortest lit spell behind it. */
const MAX_CHANGES_PER_SECOND = 4;
const SHORTEST_LIT_SPELL = 0.5;

/** The most entries of a sorted list of times inside any window of 1 s. */
function mostInOneSecond(times) {
    let most = 0;
    let first = 0;
    for (let last = 0; last < times.length; last++) {
        while (times[last] - times[first] > 1) {
            first++;
        }
        most = Math.max(most, last - first + 1);
    }
    return most;
}

const trackData = (slug) => JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8'));
const loadTrack = (slug) => prepareTrack(trackData(slug), circuitFor(slug));

/** Flat-out top speed of the car model: thrust = drag + rolling resistance. */
const TOP_SPEED =
    (-CAR.rollingResistance + Math.sqrt(CAR.rollingResistance ** 2 + 4 * CAR.drag * CAR.enginePower)) / (2 * CAR.drag);

/** The plan the cue compares against: pace 0.8, floored at floorSpeed. */
const cuePlan = (track) => Float64Array.from(speedPlanFor(track, BRAKE_CUE.pace), (speed) => Math.max(speed, BRAKE_CUE.floorSpeed));

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeCue(process.argv[3] === 'leak', process.argv[3] === 'traffic'));
    process.exit(0);
}

/**
 * Speed per sample of a driver limited by `target` and by the car's own
 * thrust: a forward pass over two laps so the line carries the right speed.
 */
function drivableProfile(track, target) {
    const profile = new Float64Array(track.count);
    let speed = 0;
    for (let lap = 0; lap < 2; lap++) {
        for (let i = 0; i < track.count; i++) {
            const thrust = Math.max(0, CAR.enginePower - CAR.drag * speed * speed - CAR.rollingResistance * speed);
            speed = Math.min(target(i), TOP_SPEED, Math.sqrt(speed * speed + 2 * thrust * track.spacing));
            profile[i] = speed;
        }
    }
    return profile;
}

/** A driver who arrives too fast: braking only as late as the bots do at pace 1. */
function lateBrakerProfile(track) {
    const plan = speedPlanFor(track, 1);
    return drivableProfile(track, (i) => plan[i]);
}

/** The falling runs of the plan that lose at least `minDrop` m/s. */
function brakingZones(plan, minDrop) {
    const count = plan.length;
    const zones = [];
    for (let i = 0; i < count; ) {
        if (plan[(i + 1) % count] < plan[i] - 1e-3) {
            let end = i;
            while (end - i < count && plan[(end + 1) % count] < plan[end % count] - 1e-3) {
                end++;
            }
            if (plan[i] - plan[end % count] >= minDrop) {
                zones.push({ start: i, apex: end % count, length: end - i });
            }
            i = end + 1;
        } else {
            i++;
        }
    }
    return zones;
}

/** Frame times for one of RATES: fixed, or a deterministic mix of 16–60 fps. */
function frameClock(rate) {
    let seed = 7;
    const mix = [1 / 60, 1 / 30, 1 / 16, 1 / 45];
    return () => {
        if (rate !== 'jitter') {
            return 1 / rate;
        }
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return mix[seed % 4];
    };
}

/**
 * Drives a speed profile along the centreline for two laps at `rate` and
 * keeps the second: every frame's sample, speed, cue, buzz and dt.
 */
function driveProfile(track, profile, rate) {
    const cue = createBrakeCue(track);
    const nextDt = frameClock(rate);
    const frames = [];
    const count = track.count;
    let metres = 0;
    let dt = nextDt();
    while (metres < 2 * track.length) {
        const position = metres / track.spacing;
        const base = Math.floor(position) % count;
        const along = position - Math.floor(position);
        const speed = profile[base] + (profile[(base + 1) % count] - profile[base]) * along;
        const sample = Math.round(position) % count;
        const on = cue.update(sample, speed, dt);
        if (metres >= track.length) {
            frames.push({ sample, speed, on, dt, buzz: cue.buzzed() });
        }
        dt = nextDt();
        metres += speed * dt;
    }
    return frames;
}

function risingEdges(frames) {
    const edges = [];
    for (let i = 1; i < frames.length; i++) {
        if (frames[i].on && !frames[i - 1].on) {
            edges.push(i);
        }
    }
    return edges;
}

const aheadOf = (from, to, count) => (((to - from) % count) + count) % count;

/**
 * The first run's worst case in the sim (see the header). Returns the lap
 * event, the recovery ticks, stops, rising edges and buzzes on the flying
 * lap, and the worst speed over the plan (plus corner margin) while dark.
 */
function obedientNovice(slug, fps) {
    const sim = createSimFromData(trackData(slug));
    const plan = cuePlan(sim.track);
    const count = plan.length;
    const cue = createBrakeCue(sim.track);
    // Above the sim's 120 Hz a frame may carry no new tick: 144 fps is 1 or 2 updates per tick.
    const ticksPerFrame = Math.max(1, Math.round(1 / fps / FIXED_DT));
    const frameDt = fps > 120 ? 1 / fps : ticksPerFrame * FIXED_DT;
    const delayTicks = Math.round(REACTION / FIXED_DT);
    const seen = new Uint8Array(delayTicks + 1);
    const input = { steer: 0, throttle: 1, brake: 0 };
    const result = { lap: null, recoveryTicks: 0, stops: 0, edges: 0, buzzes: 0, darkOver: 0, darkAt: -1, darkOverSeconds: 0, changes: [] };
    let lit = 0;
    let moving = false;
    let overSince = null;
    let clock = 0;
    for (let tick = 0; tick < 400 * 120; tick++) {
        const frames = fps > 120 ? Math.floor(((tick + 1) * fps) / 120) - Math.floor((tick * fps) / 120) : tick % ticksPerFrame === 0 ? 1 : 0;
        for (let frame = 0; frame < frames; frame++) {
            clock += frameDt;
            if (sim.phase !== 'finished' && !sim.recovering) {
                const index = sim.trackIndexHint ?? 0;
                const speed = sim.state.vForward;
                const now = cue.update(index, speed, frameDt);
                const flying = sim.phase === 'flying';
                if (now !== lit) {
                    result.changes.push(clock);
                }
                if (flying && now && !lit) {
                    result.edges++;
                }
                if (flying && cue.buzzed()) {
                    result.buzzes++;
                }
                // Dark while over the plan + corner margin: only while the car
                // is already braking back under it (the cue lets go a release
                // reaction early), so briefly and by little.
                const over = speed - Math.max(plan[index], plan[(index + 1) % count]) - BRAKE_CUE.cornerMargin;
                if (flying && !now && over > 0) {
                    overSince ??= tick;
                    result.darkOverSeconds = Math.max(result.darkOverSeconds, (tick - overSince) * FIXED_DT);
                    if (over > result.darkOver) {
                        result.darkOver = over;
                        result.darkAt = index;
                    }
                } else {
                    overSince = null;
                }
                if (flying) {
                    moving = moving || speed > 3;
                    if (moving && speed < 1) {
                        result.stops++;
                        moving = false;
                    }
                }
                lit = now;
            } else {
                cue.reset();
                lit = 0;
            }
        }
        // The player sees the cue REACTION late, on both edges.
        seen[tick % seen.length] = lit;
        const pressed = seen[(tick + 1) % seen.length] === 1;
        driveAutopilot(sim, input, { pace: 1 });
        input.throttle = pressed ? 0 : 1;
        input.brake = pressed ? 1 : 0;
        const event = sim.tick(input);
        if (sim.recovering) {
            result.recoveryTicks++;
        }
        if (event?.type === 'finished') {
            result.lap = event;
            break;
        }
    }
    return result;
}

const summary = [];
let allStops = 0;
let allRuns = 0;
let exitsSeen = 0;
let worstClosedLoop = 0;

for (const slug of TRACKS) {
    check(`${slug}: the obedient phone novice (auto-throttle, ${REACTION} s late) gets a valid lap, never stuck`, () => {
        const track = loadTrack(slug);
        const zones = brakingZones(cuePlan(track), ZONE_DROP).length;
        const lines = [];
        for (const fps of [60, 30, 16, 144]) {
            const run = obedientNovice(slug, fps);
            const where = `${fps} fps`;
            assert.ok(run.lap, `${where}: no lap in 400 s`);
            assert.equal(run.lap.valid, true, `${where}: invalid lap ${JSON.stringify(run.lap.invalidation)}`);
            assert.equal(run.recoveryTicks, 0, `${where}: ${run.recoveryTicks} ticks stuck and recovered`);
            // The cue changes only on a frame, so a dark spell is whole frames:
            // one frame of slack (at 16 fps the release reaction is 2.4 frames).
            assert.ok(
                run.darkOver <= 4 && run.darkOverSeconds <= BRAKE_CUE.releaseSeconds + Math.max(1 / fps, FIXED_DT),
                `${where}: dark ${run.darkOver.toFixed(1)} m/s over plan + corner margin at sample ${run.darkAt}, ` +
                    `for up to ${run.darkOverSeconds.toFixed(2)} s`
            );
            // One vibration per braking zone, however often the cue pulses in a hairpin.
            assert.ok(run.buzzes <= zones + 3, `${where}: ${run.buzzes} vibrations for ${zones} braking zones`);
            // More edges than zones: through a slow corner a player on automatic
            // throttle pulses the brake, and the cue says when (minOnSeconds apart).
            assert.ok(run.edges <= 3.5 * zones, `${where}: ${run.edges} rising edges for ${zones} braking zones (flicker)`);
            // A 0.3 s player can overshoot to a standstill in the slowest
            // hairpins; the floor and the reaction allowances keep it rare
            // (0–3 a lap when this was written).
            assert.ok(run.stops <= Math.ceil(zones / 4), `${where}: ${run.stops} standstills in ${zones} braking zones`);
            const changes = mostInOneSecond(run.changes);
            assert.ok(changes <= MAX_CHANGES_PER_SECOND, `${where}: ${changes} state changes in 1 s`);
            worstClosedLoop = Math.max(worstClosedLoop, changes);
            allStops += run.stops;
            allRuns++;
            lines.push(`${fps} fps ${(run.lap.lapMs / 1000).toFixed(1)} s, ${run.edges} edges, ${run.buzzes} buzzes, ${run.stops} stops`);
        }
        summary.push(`${slug} (${zones} zones): ${lines.join(' | ')}`);
    });
}

check('the obedient novice stands still about once in a few laps, not every hairpin', () => {
    // One stop per lap on average over the runs above (6 in 12 when this was
    // written; a 0.1 s acceleration smoothing made it 31).
    assert.ok(allStops <= allRuns, `${allStops} standstills in ${allRuns} laps`);
});

for (const slug of TRACKS.slice(0, 3)) {
    const track = loadTrack(slug);
    const count = track.count;
    const plan = cuePlan(track);
    const profile = lateBrakerProfile(track);
    const zones = brakingZones(plan, ZONE_DROP);
    const leadWindow = Math.ceil((TOP_SPEED * BRAKE_CUE.leadSeconds) / track.spacing) + 2;

    // The braking point: the first sample of a zone where the driver is over
    // the plan while the plan still falls ahead (not on the corner's flat bottom).
    const needed = [];
    for (const zone of zones) {
        for (let k = 0; k <= zone.length; k++) {
            const sample = (zone.start + k) % count;
            if (plan[sample] - plan[zone.apex] > PLAN_STEP && profile[sample] > plan[sample] + BRAKE_CUE.onMargin) {
                needed.push({ ...zone, brakePoint: sample });
                break;
            }
        }
    }

    const laps = new Map(RATES.map((rate) => [rate, driveProfile(track, profile, rate)]));

    check(`${slug}: lit before the braking point of every braking zone (${needed.length} of ${zones.length} reached too fast)`, () => {
        assert.ok(needed.length >= Math.ceil(zones.length * 0.75), `the late braker must be too fast for most zones (${needed.length}/${zones.length})`);
        for (const [rate, frames] of laps) {
            for (const zone of needed) {
                // Lit on some frame from the look-ahead before the zone up to its braking point.
                const reach = aheadOf(zone.start, zone.brakePoint, count) + leadWindow;
                const lit = frames.some((frame) => frame.on && aheadOf(frame.sample, zone.brakePoint, count) <= reach);
                assert.ok(lit, `${rate} fps: dark before the braking point ${zone.brakePoint} (zone ${zone.start}–${zone.apex})`);
            }
        }
    });

    check(`${slug}: out once the plan opens up, never on a straight or below the floor`, () => {
        // After a corner's slowest point (the plan rising, nothing lower in the
        // look-ahead) a lit cue goes out within the minimum on-time plus a
        // sample or two, unless the car is still over the plan by the corner margin.
        const opening = (sample, speed) => {
            const ahead = Math.ceil((speed * BRAKE_CUE.leadSeconds) / track.spacing);
            let rising = plan[(sample + 1) % count] > plan[sample] + PLAN_STEP;
            for (let step = 1; step <= ahead; step++) {
                const planned = plan[(sample + step) % count];
                if (planned < plan[sample] - PLAN_STEP) {
                    return false;
                }
                rising = rising || planned > plan[sample] + PLAN_STEP;
            }
            return rising;
        };
        let exits = 0;
        for (const [rate, frames] of laps) {
            let openedAt = null;
            for (let i = 0; i < frames.length; i++) {
                const { sample, speed, on } = frames[i];
                const over = speed > Math.max(plan[sample], plan[(sample + 1) % count]) + BRAKE_CUE.cornerMargin;
                if (!on || over || !opening(sample, speed)) {
                    openedAt = null;
                    continue;
                }
                openedAt ??= i;
                let travelled = 0;
                for (let k = openedAt; k < i; k++) {
                    travelled += frames[k].speed * frames[k + 1].dt;
                }
                const allowed = speed * (BRAKE_CUE.minOnSeconds + frames[i].dt) + 2 * track.spacing;
                assert.ok(travelled <= allowed, `${rate} fps: still lit ${travelled.toFixed(1)} m into the exit at sample ${sample}`);
                exits++;
            }
        }
        // Counted over the three tracks (checked after them): with the
        // minimum-curvature line Monza's late braker leaves no corner lit.
        exitsSeen += exits;

        // Constant speed on every straight whose look-ahead holds no braking zone.
        const window = Math.ceil((CAR.maxSpeed * BRAKE_CUE.leadSeconds) / track.spacing) + 1;
        let straightSamples = 0;
        for (const speed of [30, 55, 75, TOP_SPEED, CAR.maxSpeed]) {
            const cue = createBrakeCue(track);
            for (let sample = 0; sample < count; sample++) {
                let clear = true;
                for (let step = 0; step <= window && clear; step++) {
                    clear = plan[(sample + step) % count] >= CAR.maxSpeed - 1e-3;
                }
                if (!clear) {
                    cue.reset();
                    continue;
                }
                straightSamples++;
                assert.equal(cue.update(sample, speed, 1 / 60), 0, `lit on the straight at sample ${sample}, ${speed} m/s`);
            }
        }
        assert.ok(straightSamples > 100, 'the track has straights to test');

        // No faster than the floor: never, anywhere (the planner's own 4.5 m/s
        // hairpin floor does not ask a player to crawl).
        for (const speed of [PLANNER.minSpeed, BRAKE_CUE.floorSpeed]) {
            const crawl = createBrakeCue(track);
            for (let lap = 0; lap < 2; lap++) {
                for (let sample = 0; sample < count; sample++) {
                    assert.equal(crawl.update(sample, speed, 1 / 30), 0, `lit at ${speed} m/s, sample ${sample}`);
                }
            }
        }
    });

    check(`${slug}: a driver who brakes along the plan 60 m early never sees it`, () => {
        const early = Math.round(60 / track.spacing);
        const careful = drivableProfile(track, (i) => {
            let lowest = Infinity;
            for (let step = 0; step <= early; step++) {
                lowest = Math.min(lowest, plan[(i + step) % count]);
            }
            return 0.95 * lowest;
        });
        for (const rate of [60, 30, 16]) {
            const edges = risingEdges(driveProfile(track, careful, rate));
            assert.equal(edges.length, 0, `${rate} fps: ${edges.length} rising edges`);
        }
    });

    check(`${slug}: the same cue at 16, 30 and 60 fps and jittered frames; lit periods last minOnSeconds`, () => {
        const reference = risingEdges(laps.get(60)).length;
        for (const [rate, frames] of laps) {
            const edges = risingEdges(frames);
            // A marginal pulse in a hairpin may come or go with the frame rate:
            // the late braker runs 3–4 m/s over the plan at a corner's bottom,
            // where the cue lets go and lights again a frame or two later, and
            // whether a one-frame gap at 60 fps shows at 16 fps is the frame
            // rate's (25 %: RBR 14 vs 10 edges; the W2 cue reached 18 % on Monza).
            const spread = Math.max(2, Math.round(reference * 0.25));
            assert.ok(Math.abs(edges.length - reference) <= spread, `${rate} fps: ${edges.length} edges vs ${reference} at 60 fps`);
            // +1: the minimum-curvature line merges braking zones (RBR 10 → 9) while
            // the late braker's edges stay where the W2 cue had them (15 → 14).
            assert.ok(edges.length <= 1.5 * zones.length + 1, `${rate} fps: ${edges.length} edges for ${zones.length} braking zones (flicker)`);
            for (const edge of edges) {
                let lit = 0;
                let i = edge + 1;
                while (i < frames.length && frames[i].on) {
                    lit += frames[i].dt;
                    i++;
                }
                if (i < frames.length) {
                    lit += frames[i].dt;
                    assert.ok(lit >= BRAKE_CUE.minOnSeconds - 1e-9, `${rate} fps: lit for ${lit.toFixed(3)} s only`);
                }
            }
            // A vibration goes with a rising edge, never closer than buzzGapSeconds.
            let sinceBuzz = Infinity;
            frames.forEach((frame, i) => {
                sinceBuzz += frame.dt;
                if (frame.buzz) {
                    assert.ok(i > 0 && frame.on && !frames[i - 1].on, `${rate} fps: a buzz without a rising edge`);
                    assert.ok(sinceBuzz >= BRAKE_CUE.buzzGapSeconds - 1e-9, `${rate} fps: buzzes ${sinceBuzz.toFixed(2)} s apart`);
                    sinceBuzz = 0;
                }
            });
        }
    });
}

check('the box never flashes faster than twice a second: at most 4 state changes in any 1 s, every run', () => {
    assert.equal(BRAKE_CUE.minOnSeconds, SHORTEST_LIT_SPELL, 'the shortest lit spell is what caps the changes');
    let worst = 0;
    let worstAt = '';
    const slugs = JSON.parse(readFileSync(join(root, 'public/game-tracks/index.json'), 'utf8')).map((entry) => entry.slug);
    assert.equal(slugs.length, 24, 'all 24 tracks');
    for (const slug of slugs) {
        const track = loadTrack(slug);
        const profile = lateBrakerProfile(track);
        for (const rate of [16, 30, 60, 120, 144, 'jitter']) {
            const frames = driveProfile(track, profile, rate);
            const times = [];
            let clock = 0;
            let shortest = Infinity;
            let litAt = null;
            for (let i = 1; i < frames.length; i++) {
                clock += frames[i].dt;
                if (frames[i].on !== frames[i - 1].on) {
                    times.push(clock);
                    if (frames[i].on) {
                        litAt = clock;
                    } else if (litAt !== null) {
                        shortest = Math.min(shortest, clock - litAt);
                    }
                }
            }
            const changes = mostInOneSecond(times);
            assert.ok(changes <= MAX_CHANGES_PER_SECOND, `${slug} at ${rate}: ${changes} state changes in 1 s`);
            assert.ok(shortest >= SHORTEST_LIT_SPELL - 1e-9, `${slug} at ${rate}: a lit spell of ${shortest.toFixed(3)} s`);
            if (changes > worst) {
                worst = changes;
                worstAt = `${slug} at ${rate}`;
            }
        }
    }
    console.log(`  state changes in any 1 s: closed loop at most ${worstClosedLoop}, late braker at most ${worst} (${worstAt})`);
});

check('the late braker leaves some corners with the cue still lit (the exit checks above saw them)', () => {
    assert.ok(exitsSeen > 0, `${exitsSeen} exits`);
});

check('at a fixed place and a constant speed the cue never flips', () => {
    const track = loadTrack('red_bull_ring');
    const plan = cuePlan(track);
    const count = track.count;
    let probes = 0;
    for (const zone of brakingZones(plan, ZONE_DROP)) {
        for (let k = 0; k <= zone.length; k += 2) {
            const sample = (zone.start + k) % count;
            for (let speed = plan[zone.apex]; speed <= plan[zone.start] + 3; speed += 1.7) {
                for (const dt of [1 / 60, 1 / 30, 1 / 16]) {
                    const cue = createBrakeCue(track);
                    const first = cue.update(sample, speed, dt);
                    for (let frame = 1; frame < 60; frame++) {
                        const now = cue.update(sample, speed, dt);
                        assert.equal(now, first, `sample ${sample}, ${speed.toFixed(1)} m/s: flipped at frame ${frame}`);
                    }
                    probes++;
                }
            }
        }
    }
    assert.ok(probes > 200, `enough probes (${probes})`);
});

check('buzzed(), reset(), standstill, reverse and junk input', () => {
    const track = loadTrack('monza');
    const plan = cuePlan(track);
    const zone = brakingZones(plan, ZONE_DROP)[0];
    const cue = createBrakeCue(track);

    assert.equal(cue.update(zone.start, 0, 1 / 60), 0, 'standing still');
    assert.equal(cue.buzzed(), false);
    assert.equal(cue.update(zone.start, -10, 1 / 60), 0, 'reversing');
    cue.reset();
    assert.equal(cue.update(zone.start, 92, 1 / 60), 1, 'flat out into the first chicane');
    assert.equal(cue.buzzed(), true, 'the first rising edge buzzes');
    assert.equal(cue.buzzed(), true, 'buzzed() reads, it does not consume');
    assert.equal(cue.update(zone.start, 92, 0.01), 1, 'held for minOnSeconds');
    assert.equal(cue.buzzed(), false, 'no buzz while it stays lit');
    cue.reset();
    assert.equal(cue.update(zone.start, 92, 1 / 60), 1);
    assert.equal(cue.buzzed(), true, 'reset() re-arms the vibration');

    // Pulses closer than buzzGapSeconds buzz once.
    const pulses = createBrakeCue(track, { minOnSeconds: 0 });
    let buzzes = 0;
    for (let frame = 0; frame < 60; frame++) {
        pulses.update(zone.start, frame % 2 === 0 ? 92 : 0, 1 / 60);
        buzzes += pulses.buzzed() ? 1 : 0;
    }
    assert.equal(buzzes, 1, `30 pulses within a second buzz ${buzzes} times`);
    const every = createBrakeCue(track, { minOnSeconds: 0, buzzGapSeconds: 0 });
    buzzes = 0;
    for (let frame = 0; frame < 60; frame++) {
        every.update(zone.start, frame % 2 === 0 ? 92 : 0, 1 / 60);
        buzzes += every.buzzed() ? 1 : 0;
    }
    assert.equal(buzzes, 30, 'buzzGapSeconds: 0 buzzes on every rising edge');

    // reset() also forgets the speed history: a hard stop before it does not
    // read as braking afterwards.
    const history = createBrakeCue(track);
    for (let frame = 0; frame < 30; frame++) {
        history.update(zone.start, 92 - frame * 3, 1 / 60);
    }
    history.reset();
    assert.equal(history.update(zone.start, 92, 1 / 60), 1, 'reset() clears the measured deceleration');

    cue.reset();
    assert.equal(cue.update(zone.start - 5 * track.count, 92, 1 / 60), 1, 'an index a few laps off wraps onto the track');
    cue.reset();
    assert.equal(cue.update(zone.start + 0.4, 92, 1 / 60), 1, 'a fractional index rounds to its sample');
    cue.reset();
    assert.equal(cue.update(Number.NaN, 92, 1 / 60), 0, 'no index: stays as it was');
    assert.equal(cue.buzzed(), false);
    assert.equal(cue.update(zone.start, Number.NaN, 1 / 60), 0, 'no speed: nothing to brake for');
    assert.equal(cue.update(zone.start, 92, Number.NaN), 1, 'a junk dt still lights it');
    assert.equal(cue.update(zone.start, 0, -1), 1, 'and a negative dt never counts as time lit');
    // A teleport the caller did not reset() for is not a rocket launch.
    const jump = createBrakeCue(track);
    jump.update(zone.apex, 0, 1 / 60);
    assert.equal(jump.update(zone.apex, 0, 1 / 60), 0);
    assert.equal(jump.update(zone.apex, BRAKE_CUE.floorSpeed + 1, 1e-6), 0, 'a speed jump in a microsecond predicts no launch');

    // A custom pace uses that pace's plan; minOnSeconds 0 drops the hold.
    const relaxed = createBrakeCue(track, { pace: 0.5, minOnSeconds: 0 });
    assert.equal(relaxed.update(zone.start, 92, 1 / 60), 1);
    assert.equal(relaxed.update(zone.apex, 0, 1 / 60), 0, 'minOnSeconds: 0 lets it go out at once');
    assert.deepEqual(Object.keys(BRAKE_CUE), [
        'pace', 'leadSeconds', 'onMargin', 'offMargin', 'cornerMargin', 'floorSpeed',
        'pressSeconds', 'releaseSeconds', 'minOnSeconds', 'buzzGapSeconds',
    ]);
    assert.ok(Object.isFrozen(BRAKE_CUE));
});

check('Game-only: imports stay on the Game side, the page never imports it', () => {
    const source = readFileSync(join(root, 'resources/js/game/brakeCue.js'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imports, ['./autopilot.js', './physics.js']);
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(window|document|navigator|localStorage)\b|from 'three'/);
    for (const file of pageSources()) {
        // A module specifier, not the word: the page has a `brakeCue` setting of its own.
        const imports = /['"`][^'"`\n]*\/brakeCue(?:\.js)?['"`]/.test(readFileSync(file, 'utf8'));
        assert.equal(imports, false, `${file} must not import the Game-only brakeCue.js`);
    }
});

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

function probeCue(leak, withTraffic = false) {
    const track = loadTrack('monaco');
    const profile = lateBrakerProfile(track);
    const cue = createBrakeCue(track);
    const count = track.count;
    const kept = new Array(64).fill(null);
    // The caller's persistent objects, as Game.js keeps them (W3b C5).
    const traffic = { gapM: Infinity, closingMs: 0 };
    const options = { traffic };
    return (i) => {
        const sample = i % count;
        if (withTraffic) {
            traffic.gapM = 8 + (i % 40);
            traffic.closingMs = (i % 7) - 1;
            cue.update(sample, profile[sample], i % 3 === 0 ? 1 / 30 : 1 / 60, options);
        } else {
            cue.update(sample, profile[sample], i % 3 === 0 ? 1 / 30 : 1 / 60);
        }
        cue.buzzed();
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

// ── Traffic on lap 1 (W3b C5): update()'s {traffic} and measureTraffic() ──

check('without traffic (no argument, {traffic: null}, a junk gap) the cue is the solo cue, bit for bit', () => {
    for (const slug of ['red_bull_ring', 'monaco']) {
        const track = loadTrack(slug);
        const profile = lateBrakerProfile(track);
        const solo = createBrakeCue(track);
        const none = createBrakeCue(track);
        const junk = createBrakeCue(track);
        const noneOptions = { traffic: null };
        const junkOptions = { traffic: { gapM: Number.NaN, closingMs: 30 } };
        for (let lap = 0; lap < 2; lap++) {
            for (let sample = 0; sample < track.count; sample++) {
                const dt = sample % 5 === 0 ? 1 / 30 : 1 / 60;
                const a = solo.update(sample, profile[sample], dt);
                const ab = solo.buzzed();
                assert.equal(none.update(sample, profile[sample], dt, noneOptions), a, `${slug} sample ${sample}`);
                assert.equal(none.buzzed(), ab);
                assert.equal(junk.update(sample, profile[sample], dt, junkOptions), a, `${slug} sample ${sample} (junk gap)`);
            }
        }
    }
});

check('measureTraffic: the nearest car ahead in the lane, its closing speed, nothing else', () => {
    const data = trackData('monza');
    const player = createSimFromData(data);
    const ahead = createSimFromData(data);
    const beside = createSimFromData(data);
    const behind = createSimFromData(data);
    const spawn = soloSpawnIndex(player.track);
    const count = player.track.count;
    player.reset(false, spawn);
    ahead.reset(false, (spawn + 5) % count);
    beside.reset(false, (spawn + 2) % count);
    behind.reset(false, (spawn - 3 + count) % count);
    // Two lanes over: the car alongside is not in the player's lane.
    beside.state.x += beside.track.nx[beside.trackIndexHint] * 4;
    beside.state.z += beside.track.nz[beside.trackIndexHint] * 4;
    player.state.vForward = 50;
    ahead.state.vForward = 40;
    const out = { gapM: 0, closingMs: 0 };
    assert.equal(measureTraffic(player, [player, behind, beside, ahead], out), out);
    assert.ok(Math.abs(out.gapM - (5 / count) * player.track.length) < 1e-6, `gap ${out.gapM}`);
    assert.equal(out.closingMs, 10);
    ahead.recovering = true;
    measureTraffic(player, [behind, beside, ahead], out);
    assert.equal(out.gapM, Infinity, 'a car in a recovery is no traffic');
    assert.equal(out.closingMs, 0);
    ahead.recovering = false;
    // Across the line: the car ahead has just crossed it, the player has not.
    player.reset(false, count - 2);
    ahead.reset(false, 2);
    measureTraffic(player, [ahead], out);
    assert.ok(Math.abs(out.gapM - (4 / count) * player.track.length) < 1e-6, `gap across the line ${out.gapM}`);
    player.trackIndexHint = null;
    measureTraffic(player, [ahead], out);
    assert.equal(out.gapM, Infinity, 'no position yet, no traffic');
});

check('traffic: lit before the gap closes for a 0.3 s player, out when it opens, never a buzz', () => {
    const track = loadTrack('monza');
    // A straight stretch at a constant speed: no braking zone, so only traffic can light it.
    const plan = cuePlan(track);
    let sample = 0;
    for (let i = 0; i < track.count && sample === 0; i++) {
        let clear = true;
        for (let step = 0; step < 80 && clear; step++) {
            clear = plan[(i + step) % track.count] >= CAR.maxSpeed - 1e-3;
        }
        if (clear) {
            sample = i;
        }
    }
    assert.ok(sample > 0, 'a straight to test on');
    for (const closing of [3, 8, 15, 25]) {
        for (const dt of [1 / 60, 1 / 30, 1 / 16]) {
            const cue = createBrakeCue(track);
            // From 3 s of closing before the stopping distance, down to contact.
            const traffic = { gapM: 6 + closing * 3 + (closing * closing) / 30, closingMs: closing };
            const options = { traffic };
            let litAt = null;
            for (let frame = 0; frame < 10000 && traffic.gapM > 0; frame++) {
                const on = cue.update(sample, 60, dt, options);
                assert.equal(cue.buzzed(), false, 'traffic never buzzes');
                if (on && litAt === null) {
                    litAt = traffic.gapM;
                }
                traffic.gapM -= closing * dt;
            }
            // A 0.3 s player who brakes at the light still stops in time at TRAFFIC_DECEL-ish relative braking.
            const needed = 6 + closing * REACTION + (closing * closing) / (2 * 15);
            assert.ok(litAt !== null && litAt >= needed, `closing ${closing} m/s at ${(1 / dt).toFixed(0)} fps: lit at ${litAt?.toFixed(1)} m, needed ${needed.toFixed(1)}`);
            // Opening again (the car ahead pulls away), it goes out after minOnSeconds.
            traffic.closingMs = -5;
            let darkFrame = -1;
            for (let frame = 0; frame < 120 && darkFrame < 0; frame++) {
                darkFrame = cue.update(sample, 60, dt, options) === 0 ? frame : -1;
            }
            assert.ok(darkFrame >= 0 && darkFrame * dt <= BRAKE_CUE.minOnSeconds + 2 * dt, `closing ${closing}: still lit as the gap opens`);
        }
    }
    // A slow creep (under 2 m/s) or a steady gap is no hazard.
    for (const closingMs of [1.5, 0, -3]) {
        const cue = createBrakeCue(track);
        const options = { traffic: { gapM: 7, closingMs } };
        for (let frame = 0; frame < 300; frame++) {
            assert.equal(cue.update(sample, 60, 1 / 60, options), 0, `closing ${closingMs} m/s at 7 m`);
        }
    }

    // The car ahead weaving across the lane's edge: in the lane for n frames, out (gapM Infinity) for n. The red
    // box must not flash with it (D-W2-RED). Before TRAFFIC_HOLD_SECONDS it changed state up to 4.4 times a second.
    let worst = 0;
    for (const fps of [30, 60, 144]) {
        const dt = 1 / fps;
        for (const period of [1, 2, 3, 6, 10, 20, 40]) {
            for (const [gapM, closingMs] of [[10, 8], [14, 12]]) {
                const cue = createBrakeCue(track);
                const present = { traffic: { gapM, closingMs } };
                const absent = { traffic: { gapM: Infinity, closingMs: 0 } };
                let last = 0;
                let cycles = 0;
                let litFrames = 0;
                const frames = 4 * fps;
                for (let frame = 0; frame < frames; frame++) {
                    const on = cue.update(sample, 60, dt, Math.floor(frame / period) % 2 === 0 ? present : absent);
                    cycles += last === 1 && on === 0 ? 1 : 0;
                    litFrames += on;
                    last = on;
                }
                assert.ok(litFrames > 0, `${fps} fps, ${period}/${period} frames, ${gapM} m at ${closingMs} m/s: the hazard must light it`);
                worst = Math.max(worst, cycles / 4);
                assert.ok(cycles / 4 <= 2, `${fps} fps, ${period}/${period} frames, ${gapM} m at ${closingMs} m/s: ${cycles / 4} on/off cycles a second`);
            }
        }
    }
    console.log(`  lane-edge weave (30 / 60 / 144 fps, 1–40 frames in and out): at most ${worst.toFixed(2)} on/off cycles a second`);
});

/** W3b C4 (autoThrottle.js, INPUT): on race lap 1 the automatic throttle
 *  lifts while the car ahead in the lane is closer than this, m, and closing
 *  faster than this, m/s. Stated here so the test models the phone without
 *  importing INPUT's module. */
const LIFT_GAP = 20;
const LIFT_CLOSING = 3;

/** The car ahead: the slowest pace a level may field (LB-A3). 0.7 no longer bites: with every lit spell at 0.5 s
 *  the novice never catches a 0.7 car on Monza or Monaco, with or without the traffic input. */
const LEAD_PACE = 0.62;

/** Two cars in line touch at this centre-to-centre gap (collisions.js: two circles per car). */
const CONTACT_GAP = 2 * (HALF_LENGTH + CIRCLE_RADIUS);

/**
 * Lap 1 behind a slower car (the T1 pile-up): the obedient novice of the
 * closed loop above, on a phone's automatic throttle with its traffic lift
 * (LIFT_GAP / LIFT_CLOSING), the autopilot at LEAD_PACE starting 24 m ahead
 * on the line of the solo spawn, for a lap. No contact physics here (a
 * follower that touches drives through the car ahead, so only the first
 * contact means anything): returns the seconds to the first contact (closer
 * than CONTACT_GAP in the lane), Infinity for none, with or without the
 * cue's traffic input.
 */
function trafficFollow(slug, fps, withTraffic) {
    const data = trackData(slug);
    const player = createSimFromData(data);
    const lead = createSimFromData(data);
    const spawn = soloSpawnIndex(player.track);
    player.reset(false, spawn);
    lead.reset(false, (spawn + 6) % player.track.count);
    resetAutopilotDriver(player);
    resetAutopilotDriver(lead);
    const cue = createBrakeCue(player.track);
    const ticksPerFrame = Math.max(1, Math.round(1 / fps / FIXED_DT));
    const delayTicks = Math.round(REACTION / FIXED_DT);
    const seen = new Uint8Array(delayTicks + 1);
    const input = { steer: 0, throttle: 1, brake: 0 };
    const leadInput = { steer: 0, throttle: 0, brake: 0 };
    const traffic = { gapM: Infinity, closingMs: 0 };
    const options = { traffic: null };
    const others = [lead];
    let lit = 0;
    for (let tick = 0; tick < 70 * 120; tick++) {
        if (tick % ticksPerFrame === 0) {
            options.traffic = withTraffic ? measureTraffic(player, others, traffic) : null;
            lit = player.recovering ? 0 : cue.update(player.trackIndexHint ?? 0, player.state.vForward, ticksPerFrame * FIXED_DT, options);
        }
        seen[tick % seen.length] = lit;
        const pressed = seen[(tick + 1) % seen.length] === 1;
        driveAutopilot(player, input, { pace: 1 });
        measureTraffic(player, others, traffic);
        const lift = traffic.gapM < LIFT_GAP && traffic.closingMs > LIFT_CLOSING;
        input.throttle = pressed || lift ? 0 : 1;
        input.brake = pressed ? 1 : 0;
        driveAutopilot(lead, leadInput, { pace: LEAD_PACE });
        player.tick(input);
        lead.tick(leadInput);
        measureTraffic(player, others, traffic);
        if (traffic.gapM < CONTACT_GAP) {
            return tick * FIXED_DT;
        }
    }
    return Infinity;
}

check('traffic on lap 1: the cue keeps the obedient novice off a slower car ahead, or later on it', () => {
    // A 0.3 s player who tails a car braking at 4 g cannot always be saved.
    // When written: without the input every run touched after 12–20 s; with
    // it 5 of the 9 never did and the other 4 touched 3–9 s later.
    let clean = 0;
    const lines = [];
    for (const slug of ['red_bull_ring', 'monza', 'monaco']) {
        for (const fps of [60, 30, 16]) {
            const kept = trafficFollow(slug, fps, true);
            const without = trafficFollow(slug, fps, false);
            lines.push(`${slug} ${fps} fps ${kept === Infinity ? 'none' : `${kept.toFixed(1)} s`} (without ${without === Infinity ? 'none' : `${without.toFixed(1)} s`})`);
            assert.ok(without < Infinity, `${slug} ${fps} fps: the case must bite, without the traffic input there is no contact`);
            assert.ok(kept >= without, `${slug} ${fps} fps: first contact at ${kept.toFixed(1)} s with the input, ${without.toFixed(1)} s without`);
            clean += kept === Infinity ? 1 : 0;
        }
    }
    console.log(`  first contact: ${lines.join(' | ')}`);
    assert.ok(clean >= 5, `${clean} of 9 runs without contact`);
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const traffic = probeAllocations(self, 'traffic', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame, ${traffic.toFixed(2)} with traffic (the leak control sees ${leak.toFixed(0)})`);
    check('update() allocates nothing per frame on TurboFan, with and without traffic', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `update() allocates ${clean.toFixed(1)} B/frame`);
        assert.ok(traffic < 4, `update() with traffic allocates ${traffic.toFixed(1)} B/frame`);
    });
}

for (const line of summary) {
    console.log(`  ${line}`);
}
console.log(`Brake cue: ${checks} checks passed.`);
