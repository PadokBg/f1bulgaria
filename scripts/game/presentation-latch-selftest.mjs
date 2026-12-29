/**
 * The Game-side presentation latches (presentationLatches.js; living plan v2
 * §4.9 FEED, wheel spec F0.2, A, E/F, G, H, K), checked on laps and races
 * built in memory (createSimFromData + driveAutopilot, createRace; never the
 * fixture writers), with a Game-like frame loop at 30, 60 and 144 Hz:
 *
 * - the shift guard: a recovery release and a replay seek give no shift, a
 *   normal 1→2 gives exactly one, and each guard alone is pinned;
 * - race lap colours: a lap is never green against the best it set itself
 *   (race.js folds it in inside the tick), purple is the race's fastest;
 * - OT/BOOST: one lift during the deploy gives exactly one BOOST, the
 *   autopilot's top-speed throttle flicker none, the labels are the same at
 *   every frame rate and do not depend on which camera is on;
 * - splits: the live S1/S2 land mid-lap and agree with the lap's sectors,
 *   and their colours are the HUD chip's even at a one-ULP tick-exact tie;
 * - solo colours against Index.vue's references, the session fold, the
 *   radio level, the launch phases, seq numbers that never go back;
 * - purity: the latches run against write-trapping proxies of sim and race;
 * - allocation: none per frame (TurboFan, child process).
 *
 * v3 (W3, LB-A25): the S1/S2 splits are held to the finished lap tick-exact, the camera flip starts at the
 * race's own line into lap 2, and v2's race changes stand (lift on the fixed steps; OT once per arming).
 *
 *   node scripts/game/presentation-latch-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { LAP_STATE, LAUNCH_PHASE, OT_KIND, createCockpitEvents } from '../../resources/js/game/cockpitEvents.js';
import { createDrivetrain, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import { TIMING_STATE_CODE, splitDurations, timingState } from '../../resources/js/game/format.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { LATCH_TUNING, createPresentationFeed, fillSplits } from '../../resources/js/game/presentationLatches.js';
import { RACE_TOTAL_LAPS, createRace, stepRace } from '../../resources/js/game/race.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFeed(process.argv[3]));
    process.exit(0);
}

const MONZA = JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8'));
const RATES = [30, 60, 144];

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
};

const emptyRefs = () => ({ recordLapMs: null, recordSectorsMs: [null, null, null], personalLapMs: null, personalSectorsMs: [null, null, null] });
const ms = (ticks) => Math.round(ticks * FIXED_DT * 1000);
/** Exact tick time: race colours, and the HUD's S1 and S3 (its S2 subtracts two split seconds, see the tie check). */
const exact = (ticks) => ticks * FIXED_DT * 1000;
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ''} ${actual} vs ${expected}`);

/**
 * A deep write-trapping view: presentation code that assigns anything on
 * sim, race, an entry or their children throws. One cache per run keeps
 * identities (entry === race.playerLaps, entry.sim === sim) intact.
 */
function readOnly(target, cache) {
    if (target === null || typeof target !== 'object') {
        return target;
    }
    const known = cache.get(target);
    if (known) {
        return known;
    }
    const refuse = (key) => {
        throw new Error(`presentation code wrote ${String(key)}`);
    };
    const proxy = new Proxy(target, {
        get(object, key) {
            const value = Reflect.get(object, key, object);
            return typeof value === 'function' ? value : readOnly(value, cache);
        },
        set: (object, key) => refuse(key),
        defineProperty: (object, key) => refuse(key),
        deleteProperty: (object, key) => refuse(key),
    });
    cache.set(target, proxy);
    return proxy;
}

// ── Unit: the shift guard ────────────────────────────────────────────────

check('shift guard: each condition alone blocks, a clean shift writes the payload', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const clean = (overrides = {}) => {
        const a = { now: 1, dir: 1, gear: 3, gearBefore: 2, speed: 40, throttle: 1, was: false, rec: false, tele: false, ...overrides };
        return feed.shiftLatched(a.now, a.dir, a.gear, a.gearBefore, a.speed, a.throttle, a.was, a.rec, a.tele);
    };
    assert.equal(clean({ dir: 0 }), false, 'no shift');
    assert.equal(events.shift.seq, 0);
    assert.equal(clean({ tele: true }), false, 'teleport frame');
    assert.equal(clean({ was: true, rec: false }), false, 'recovery release');
    assert.equal(clean({ gear: 4, gearBefore: 2 }), false, '|Δgear| = 2');
    assert.equal(clean({ dir: -1, gear: 1, gearBefore: 4 }), false, '|Δgear| = 3');
    assert.equal(clean({ speed: 2 }), false, '|v| must exceed 2');
    assert.equal(clean({ speed: -1.5 }), false);
    assert.equal(events.shift.seq, 0, 'no guarded frame writes');

    assert.equal(clean({ was: true, rec: true }), true, 'still recovering is not a release');
    assert.equal(events.shift.seq, 1);
    assert.equal(clean({ now: 2, dir: -1, gear: 2, gearBefore: 3, throttle: 0.2, speed: -30 }), true);
    assert.deepEqual({ ...events.shift }, { seq: 2, time: 2, dir: -1, fromGear: 3, load: LATCH_TUNING.partLoad });
    clean({ now: 3, throttle: LATCH_TUNING.fullLoadThrottle });
    assert.deepEqual({ ...events.shift }, { seq: 3, time: 3, dir: 1, fromGear: 2, load: 1 });
    // Manual box: the key changed the gear before this frame's update.
    assert.equal(clean({ now: 4, gear: 4, gearBefore: 4 }), true);
    assert.equal(events.shift.fromGear, 3);
});

check('shift guard: onSnap marks the frame; the mark is consumed, and a stale one is cleared by the next sectorPoll', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const flat = { phase: 'formation', sectorTicks: [null, null, null] };
    feed.onSnap();
    assert.equal(feed.shiftLatched(1, 1, 2, 1, 20, 1, false, false, false), false, 'snapped frame');
    assert.equal(feed.shiftLatched(1.1, 1, 3, 2, 30, 1, false, false, false), true, 'the mark was consumed');
    feed.onSnap();
    // Game skipped the latch that frame (no gear change); the next frame starts with sectorPoll.
    feed.sectorPoll(1.2, flat, null, null);
    assert.equal(feed.shiftLatched(1.3, 1, 4, 3, 40, 1, false, false, false), true, 'a stale mark does not eat a real shift');
    assert.equal(events.shift.seq, 2);
});

// ── Solo, in memory: shifts, recovery release, splits ────────────────────

/**
 * A solo lap the way Game's #step runs it: fixed steps, the live latches
 * after them, the snap block, then the drivetrain and the shift latch.
 * `offAt` (ticks) steers the car off at full lock until it is being
 * recovered, so the sim's own recovery releases it.
 */
function driveSolo({ hz, offAt = null, maxSeconds = 260, frozen = false }) {
    const sim = createSimFromData(MONZA);
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const cache = new WeakMap();
    const view = (object) => (frozen ? readOnly(object, cache) : object);
    const train = createDrivetrain(false);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const refs = emptyRefs();
    const splits = [null, null, null];
    resetAutopilotDriver(sim);

    const log = { shifts: [], blocked: [], releaseFrames: [], sectors: [], lap: null, splitsSeen: [], firstUpshift: null };
    let forcing = false;
    let tick = 0;
    let now = 0;
    let accumulator = 0;
    let sectorSeq = 0;
    const dt = 1 / hz;
    for (let frame = 0; frame < maxSeconds * hz && log.lap === null; frame++) {
        const wasRecovering = sim.recovering;
        const gearBefore = train.gear;
        accumulator += dt;
        while (accumulator >= FIXED_DT) {
            if (offAt !== null && tick === offAt) {
                forcing = true;
            }
            if (forcing && sim.recovering) {
                forcing = false;
            }
            if (forcing) {
                input.steer = 1;
                input.throttle = 0.6;
                input.brake = 0;
            } else {
                driveAutopilot(sim, input);
            }
            const event = sim.tick(input);
            tick++;
            if (event?.type === 'finished') {
                feed.lapFinished(now, event, null, refs);
                log.lap = { event, state: events.lap.state, lap: { ...events.lap }, s3: { ...events.sector }, sectorTicks: [...sim.lastSectors] };
            }
            accumulator -= FIXED_DT;
        }
        feed.sectorPoll(now, view(sim), refs, null);
        if (events.sector.seq !== sectorSeq) {
            sectorSeq = events.sector.seq;
            if (log.lap === null) {
                log.sectors.push({ ...events.sector, splits: [...fillSplits(view(sim), splits)] });
            }
        }
        let teleport = false;
        if (sim.snapRender) {
            // Game's own snap block clears the flag (Game.js); not presentation code.
            sim.snapRender = false;
            teleport = true;
            feed.onSnap();
        }
        now += dt;
        updateDrivetrain(train, sim.state.vForward, input.throttle, dt);
        const dir = train.shifted;
        const naive = dir !== 0 && Math.abs(sim.state.vForward) > 2; // the old shift-sound guard
        const latched = feed.shiftLatched(now, dir, train.gear, gearBefore, Math.abs(sim.state.vForward),
            sim.state.throttlePedal ?? input.throttle, wasRecovering, sim.recovering, teleport);
        if (wasRecovering && !sim.recovering) {
            log.releaseFrames.push({ dir, naive, latched, gear: train.gear, gearBefore });
        }
        if (latched) {
            log.shifts.push({ ...events.shift });
            if (log.firstUpshift === null && dir === 1) {
                log.firstUpshift = { ...events.shift, count: log.shifts.length };
            }
        } else if (naive) {
            log.blocked.push({ dir, gear: train.gear, gearBefore, wasRecovering, recovering: sim.recovering, teleport });
        }
    }
    return log;
}

for (const hz of RATES) {
    const log = driveSolo({ hz });
    check(`solo ${hz} Hz: the first upshift 1→2 is exactly one shift at full load; no drive shift is blocked`, () => {
        assert.ok(log.firstUpshift, 'an upshift happened');
        assert.equal(log.firstUpshift.count, 1, 'it is the first latched shift');
        assert.equal(log.firstUpshift.fromGear, 1);
        assert.equal(log.firstUpshift.dir, 1);
        assert.equal(log.firstUpshift.load, 1, 'the autopilot launches at full throttle');
        assert.equal(log.blocked.length, 0, `no teleport or release on a clean lap, so nothing is blocked: ${JSON.stringify(log.blocked[0])}`);
        assert.ok(log.shifts.length > 20, `a lap and a half shifts often (${log.shifts.length})`);
    });
    check(`solo ${hz} Hz: S1 and S2 land mid-lap with the live splits, and agree with the finished lap`, () => {
        assert.ok(log.lap, 'the flying lap finished');
        const { event, lap, s3, sectorTicks } = log.lap;
        assert.equal(log.sectors.length, 2, 'two live splits before the line');
        const [first, second] = log.sectors;
        assert.equal(first.index, 0);
        assert.equal(first.ms, event.sectorsMs[0]);
        assert.ok(first.splits[0] > 0 && first.splits[1] === null && first.splits[2] === null, `splits after S1: ${first.splits}`);
        assert.equal(first.splits[0], sectorTicks[0] * FIXED_DT, 'the live S1 split is the lap\'s S1, tick-exact');
        assert.equal(Math.round(first.splits[0] * 1000), event.sectorsMs[0]);
        assert.equal(second.index, 1);
        assert.equal(second.ms, event.sectorsMs[1]);
        assert.ok(second.splits[1] > second.splits[0] && second.splits[2] === null);
        // W3: tick-exact against the lap's own S1 + S2. sim.js rounds each sector to ms, so the sum of the two
        // rounded sectors can be 1 ms off the rounded split (61,359 against 61,358 on the new line, every rate);
        // the HUD's S2 chip (splitDurations, as Index.vue shows it) is held to the lap's rounded S2 instead.
        assert.equal(second.splits[1], (sectorTicks[0] + sectorTicks[1]) * FIXED_DT, 'the live S2 split is the lap\'s S1 + S2, tick-exact');
        assert.equal(Math.round(second.splits[1] * 1000), ms(sectorTicks[0] + sectorTicks[1]));
        assert.equal(Math.round(splitDurations(second.splits)[1] * 1000), event.sectorsMs[1], 'the HUD\'s S2 chip shows the lap\'s S2');
        assert.ok(first.time < second.time, 'S1 before S2');
        // No references: every sector and the lap are purple, the delta absent.
        assert.equal(first.state, LAP_STATE.PURPLE);
        assert.ok(Number.isNaN(first.deltaMs), 'no reference: the display shows the absolute time');
        assert.equal(s3.index, 2);
        assert.equal(s3.ms, event.sectorsMs[2]);
        assert.deepEqual([lap.s1, lap.s2, lap.s3], event.sectorsMs);
        assert.equal(lap.ms, event.lapMs);
        assert.equal(lap.valid, 1);
        assert.equal(lap.untimed, 0);
        assert.equal(lap.lapNo, 1);
        assert.equal(lap.state, LAP_STATE.PURPLE);
    });
}

for (const hz of RATES) {
    // Off at tick 3000 the release jumps the auto box three gears (the |Δgear|
    // guard alone would stop it); off at tick 1500 it releases at about
    // 16 m/s and the box goes exactly 1→2, which only the release guard stops.
    const multi = driveSolo({ hz, offAt: 3000, maxSeconds: 60, frozen: hz === 60 });
    const single = driveSolo({ hz, offAt: 1500, maxSeconds: 60 });
    check(`solo ${hz} Hz: a recovery release gives no shift (the old sound guard fired there), a one-gear release included${hz === 60 ? '; the latches ran on write-trapping proxies' : ''}`, () => {
        for (const log of [multi, single]) {
            assert.ok(log.releaseFrames.length >= 1, 'the car was recovered and released');
            for (const release of log.releaseFrames) {
                assert.notEqual(release.dir, 0, 'the box caught up in the release frame');
                assert.equal(release.naive, true, 'the old guard would have played a shift');
                assert.equal(release.latched, false, `release frame latched a shift: ${JSON.stringify(release)}`);
            }
            for (const blocked of log.blocked) {
                const guarded = blocked.teleport || (blocked.wasRecovering && !blocked.recovering) || Math.abs(blocked.gear - blocked.gearBefore) >= 2;
                assert.ok(guarded, `a real shift was blocked: ${JSON.stringify(blocked)}`);
            }
        }
        const oneGear = single.releaseFrames.filter((release) => Math.abs(release.gear - release.gearBefore) === 1);
        assert.ok(oneGear.length >= 1,
            `a release the |Δgear| guard lets through, so the release guard alone is pinned: ${JSON.stringify(single.releaseFrames)}`);
    });
}

check('a replay seek or loop wrap gives no shift; the same jump without the cut would', () => {
    // The replay's own drivetrain (tvDirector) fed from recorded speeds.
    const sim = createSimFromData(MONZA);
    const input = { steer: 0, throttle: 0, brake: 0 };
    resetAutopilotDriver(sim);
    const speeds = [];
    for (let tick = 0; tick < 120 * 90; tick++) {
        driveAutopilot(sim, input);
        sim.tick(input);
        if (tick % 2 === 0) speeds.push(sim.state.vForward);
    }
    // The replay drivetrain at frame i (two seconds of history, as a
    // director that has been playing), and a seek from i to j that the box
    // answers with exactly one gear: only the cut guard can stop that one.
    const replayTo = (i) => {
        const train = createDrivetrain(false);
        for (let k = Math.max(0, i - 120); k <= i; k++) updateDrivetrain(train, speeds[k], 1, 1 / 60);
        return train;
    };
    let from = -1;
    let to = -1;
    for (let i = 600; i < speeds.length - 400 && from < 0; i += 37) {
        const base = replayTo(i);
        for (let j = i + 240; j < speeds.length - 60; j += 53) {
            const probe = { ...base };
            updateDrivetrain(probe, speeds[j], 1, 1 / 60);
            if (probe.shifted === 1 && probe.gear - base.gear === 1 && speeds[j] > 2) {
                from = i;
                to = j;
                break;
            }
        }
    }
    assert.ok(from >= 0, 'found a one-gear seek');

    for (const cut of [true, false]) {
        const events = createCockpitEvents();
        const feed = createPresentationFeed(events);
        const train = createDrivetrain(false);
        let cutSerial = 0;
        let lastCut = 0;
        let latchedAtSeek = null;
        const frames = [...speeds.slice(from - 120, from + 1), ...speeds.slice(to, to + 60)];
        frames.forEach((v, k) => {
            if (k === 121) cutSerial++; // tvDirector.seek: api.cutSerial++
            const gearBefore = train.gear;
            updateDrivetrain(train, v, 1, 1 / 60);
            const teleport = cut && cutSerial !== lastCut;
            lastCut = cutSerial;
            const latched = feed.shiftLatched(k / 60, train.shifted, train.gear, gearBefore, Math.abs(v), 1, false, false, teleport);
            if (k === 121) latchedAtSeek = { latched, shifted: train.shifted, jump: train.gear - gearBefore };
        });
        assert.equal(latchedAtSeek.shifted, 1, 'the box caught up by one gear at the seek');
        assert.equal(latchedAtSeek.jump, 1);
        assert.equal(latchedAtSeek.latched, !cut, cut ? 'the cut hides the seek' : 'without the cut guard the seek is a shift');
    }
});

// ── Solo timing colours (Index.vue's rule and references) ───────────────

check('solo colours: timingState against the references, the session fold, INVALID, the S3 split and its delta', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const refs = {
        recordLapMs: 80000,
        recordSectorsMs: [25000, 30000, 25000],
        personalLapMs: 82000,
        personalSectorsMs: [26000, 31000, 25500],
    };
    const lap = (lapMs, sectorsMs, valid = true) => ({ lapMs, lapTicks: Math.round(lapMs / 1000 / FIXED_DT), valid, sectorsMs });
    const code = (msValue, record, personal) => TIMING_STATE_CODE[timingState(msValue, record, personal)];

    feed.setTimingReferences(refs);
    feed.lapFinished(10, lap(79000, [24900, 29100, 25000]), null, null);
    assert.equal(events.lap.state, LAP_STATE.PURPLE, 'under the record');
    assert.equal(events.lap.state, code(79000, 80000, 82000));
    assert.equal(events.sector.index, 2);
    assert.equal(events.sector.state, code(25000, 25000, 25500), 'S3 equal to the record: not purple');
    assert.equal(events.sector.state, LAP_STATE.GREEN);
    near(events.sector.deltaMs, -500, 'against the personal best sector');
    assert.equal(events.lap.lapNo, 1);

    // The session fold (the HUD's sessionBest): 79.0 is now the personal best.
    feed.lapFinished(20, lap(81000, [25100, 30500, 25400]), null, refs);
    assert.equal(events.lap.state, LAP_STATE.YELLOW, '81.0 against this session\'s 79.0');
    assert.equal(events.lap.lapNo, 2);
    assert.equal(events.sector.state, LAP_STATE.YELLOW, 'S3 25.4 against the session\'s 25.0');
    near(events.sector.deltaMs, 400);

    feed.lapFinished(30, lap(78000, [24000, 29000, 25000], false), null, refs);
    assert.equal(events.lap.state, LAP_STATE.INVALID);
    assert.equal(events.lap.valid, 0);
    // An invalid lap is no personal best (the HUD follows bestLap).
    feed.lapFinished(40, lap(79500, [25000, 29500, 25000]), null, refs);
    assert.equal(events.lap.state, LAP_STATE.PURPLE, 'still under the record');
    feed.lapFinished(50, lap(80500, [25000, 30000, 25500]), null, refs);
    assert.equal(events.lap.state, LAP_STATE.YELLOW, 'the invalid 78.0 did not become the personal best; 79.0 did');

    // A live split without any reference, then with the references.
    const sim = { phase: 'flying', sectorTicks: [null, null, null] };
    feed.reset(false);
    feed.sectorPoll(60, sim, emptyRefs(), null);
    sim.sectorTicks = [3001, null, null];
    feed.sectorPoll(61, sim, emptyRefs(), null);
    assert.equal(events.sector.index, 0);
    assert.equal(events.sector.ms, ms(3001));
    assert.equal(events.sector.state, LAP_STATE.PURPLE);
    assert.ok(Number.isNaN(events.sector.deltaMs));
    sim.sectorTicks = [3001, 6700, null];
    feed.sectorPoll(62, sim, refs, null);
    assert.equal(events.sector.index, 1);
    assert.equal(events.sector.ms, ms(6700 - 3001));
    assert.equal(events.sector.state, code(ms(6700 - 3001), 30000, 31000));
    near(events.sector.deltaMs, exact(6700 - 3001) - 31000, 'exact, like the HUD');
    const seq = events.sector.seq;
    feed.sectorPoll(63, sim, refs, null);
    assert.equal(events.sector.seq, seq, 'a split is written once');
    // A new lap's array starts empty again: the next S1 is a new split.
    sim.sectorTicks = [null, null, null];
    feed.sectorPoll(64, sim, refs, null);
    sim.sectorTicks = [3100, null, null];
    sim.phase = 'formation';
    feed.sectorPoll(65, sim, refs, null);
    assert.equal(events.sector.seq, seq, 'no split outside a flying lap');
});

check('the wheel\'s S1 and S2 colours are the HUD chip\'s, tick-exact ties with a rounded record or personal best included', () => {
    // The HUD colours splitDurations(values.splits) × 1000 (Index.vue
    // syncFromTelemetry); references are whole ms (sim.js rounds). A tie in
    // ticks can read purple (or green) there when the reference rounded up,
    // and the HUD's S2 is (t1·dt − t0·dt)·1000, which can be one ULP off the
    // tick time: the wheel must say what the HUD says, both sectors.
    const tie = { 0: { purple: 0, green: 0 }, 1: { purple: 0, green: 0 } };
    let tickArithmeticWouldDisagree = 0;
    for (let t0 = 2900; t0 < 2960; t0++) {
        for (let d = 3000; d < 3060; d += 3) {
            const t1 = t0 + d;
            for (const index of [0, 1]) {
                if (index === 0 && d !== 3000) {
                    continue; // S1 does not depend on t1
                }
                const ticks = index === 0 ? t0 : d;
                for (const offset of [-1, 0, 1]) {
                    // A record tie, then a personal tie under an older, faster record.
                    for (const kind of ['record', 'personal']) {
                        const reference = ms(ticks) + offset;
                        const record = kind === 'record' ? reference : reference - 500;
                        const personal = kind === 'personal' ? reference : null;
                        const refs = emptyRefs();
                        refs.recordSectorsMs[index] = record;
                        refs.personalSectorsMs[index] = personal;
                        const events = createCockpitEvents();
                        const feed = createPresentationFeed(events);
                        const sim = { phase: 'flying', sectorTicks: [null, null, null] };
                        feed.sectorPoll(1, sim, refs, null);
                        sim.sectorTicks = [t0, null, null];
                        feed.sectorPoll(2, sim, refs, null);
                        if (index === 1) {
                            sim.sectorTicks = [t0, t1, null];
                            feed.sectorPoll(3, sim, refs, null);
                        }
                        assert.equal(events.sector.index, index);
                        const hudMs = splitDurations(fillSplits(sim, [null, null, null]))[index] * 1000;
                        const hud = TIMING_STATE_CODE[timingState(hudMs, record, personal)];
                        assert.equal(events.sector.state, hud,
                            `S${index + 1} t0 ${t0} t1 ${t1}, ${kind} ${reference}: wheel ${events.sector.state}, HUD ${hud}`);
                        if (offset === 0 && hud === (kind === 'record' ? TIMING_STATE_CODE.purple : TIMING_STATE_CODE.green)) {
                            tie[index][kind === 'record' ? 'purple' : 'green']++;
                        }
                        if (TIMING_STATE_CODE[timingState(exact(ticks), record, personal)] !== hud) {
                            tickArithmeticWouldDisagree++;
                        }
                    }
                }
            }
        }
    }
    for (const index of [0, 1]) {
        assert.ok(tie[index].purple > 0 && tie[index].green > 0,
            `S${index + 1}: the case exists, a tick-exact tie the HUD shows purple (record) or green (personal) (${JSON.stringify(tie[index])})`);
    }
    assert.ok(tickArithmeticWouldDisagree > 0, 'the S2 cases where exactMs(t1 − t0) and the HUD differ by one ULP are covered');
});

check('seq numbers never go back (reset included); reset(false) drops the session and the references', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    feed.shiftLatched(1, 1, 2, 1, 20, 1, false, false, false);
    feed.lapFinished(2, { lapMs: 80000, lapTicks: 9600, valid: true, sectorsMs: [25000, 30000, 25000] }, null, null);
    feed.outLap(3, 2, RACE_TOTAL_LAPS);
    feed.otArmed(4);
    feed.launchPhase(5, LAUNCH_PHASE.ARMED);
    const before = { shift: events.shift.seq, lap: events.lap.seq, sector: events.sector.seq, ot: events.ot.seq, launch: events.launch.seq };
    feed.reset();
    feed.reset(false);
    assert.deepEqual({ shift: events.shift.seq, lap: events.lap.seq, sector: events.sector.seq, ot: events.ot.seq, launch: events.launch.seq }, before);
    feed.lapFinished(6, { lapMs: 90000, lapTicks: 10800, valid: true, sectorsMs: [30000, 30000, 30000] }, null, null);
    assert.equal(events.lap.seq, before.lap + 1);
    assert.equal(events.lap.state, LAP_STATE.PURPLE, 'no record, no session: purple');
    assert.equal(events.lap.lapNo, 1, 'the solo lap count restarts');
});

check('out-lap, launch phases and the radio level (0.3 s linger) at 30, 60 and 144 Hz', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    feed.outLap(7, 2, RACE_TOTAL_LAPS);
    assert.deepEqual({ ...events.lap }, { seq: 1, time: 7, ms: -1, valid: 1, untimed: 1, lapNo: 2, state: LAP_STATE.NONE, s1: -1, s2: -1, s3: -1 });
    feed.launchPhase(1, LAUNCH_PHASE.ARMED);
    feed.launchPhase(2.7, LAUNCH_PHASE.BITE);
    feed.launchPhase(4, 7);
    assert.equal(events.launch.seq, 2, 'an unknown phase writes nothing');
    feed.launchPhase(4.4, LAUNCH_PHASE.GO);
    assert.deepEqual({ ...events.launch }, { seq: 3, time: 4.4, phase: LAUNCH_PHASE.GO });

    for (const hz of RATES) {
        const radio = createPresentationFeed(createCockpitEvents());
        const dt = 1 / hz;
        let lastOn = -1;
        let firstOn = -1;
        for (let frame = 0; frame < hz * 6; frame++) {
            const t = frame * dt;
            const speaking = t >= 1 && t < 2; // a voice clip
            const until = t >= 3 ? 4.5 : -1; // a text-only message: Game sets radioUntil at 3.0
            const level = radio.radioLevel(speaking, t, until);
            if (level === 1 && firstOn < 0) firstOn = t;
            if (level === 1 && t < 2.9) lastOn = t;
            if (t >= 2.4 && t < 2.9) assert.equal(level, 0, `off between the clip and the text at ${t}`);
            if (t >= 5 - 1e-9) assert.equal(level, 0, `off after the text window at ${t}`);
        }
        assert.ok(Math.abs(firstOn - 1) <= dt + 1e-9, `on with the voice (${firstOn})`);
        assert.ok(lastOn >= 2 + LATCH_TUNING.radioLinger - 2 * dt && lastOn < 2 + LATCH_TUNING.radioLinger, `lingers 0.3 s at ${hz} Hz (${lastOn})`);
    }
});

check('OT/BOOST, synthetic: arming, the first deploy, top-speed flicker, a re-deploy, the line, a deploy across the line', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const kinds = [];
    let seq = 0;
    const poll = (t, active, crossed = false) => {
        feed.otPoll(t, active, crossed);
        if (events.ot.seq !== seq) {
            seq = events.ot.seq;
            kinds.push(events.ot.kind);
        }
    };
    // Armed at the line in the same frame it was crossed, deploying at once.
    feed.otArmed(10);
    poll(10, true, true);
    assert.deepEqual(kinds, [OT_KIND.OT], 'armed and deploying in one frame: the ARMED write is overwritten in the same frame, OT is what is seen');
    for (let t = 10.1; t < 11; t += 0.1) poll(t, Math.round(t * 10) % 2 === 0); // flicker, gaps < 0.6 s
    poll(11.5, false);
    poll(11.9, true); // off 0.5 s: the same deploy
    assert.deepEqual(kinds, [OT_KIND.OT]);
    poll(12.2, false);
    poll(12.8, true); // off 0.6 s: a re-deploy
    assert.deepEqual(kinds, [OT_KIND.OT, OT_KIND.BOOST]);
    poll(13, false);
    poll(20, false, true); // the line: the energy burns
    poll(21, true); // no energy was granted, but an edge is labelled from scratch
    assert.deepEqual(kinds, [OT_KIND.OT, OT_KIND.BOOST, OT_KIND.OT]);
    // Deploying across the line on fresh energy: a new OT without a falling edge.
    feed.otArmed(30);
    poll(30, true, true);
    assert.deepEqual(kinds.slice(-1), [OT_KIND.OT]);
    assert.equal(kinds.length, 4);
});

// ── Races in memory ──────────────────────────────────────────────────────

/**
 * A full race the way Game runs it (beforeRaceStep before every stepRace,
 * otArmed from race.events, lapFinished on the player's event, the out-lap
 * block, then sectorPoll and otPoll after the fixed steps). `lift` lifts the
 * throttle `after` s after the first OT of lap 2, for `for` s. `slowLap`
 * lifts on every fourth tick of that lap (the sim's throttle is one bit). `camera(t)` is the onboard flag for the
 * consumer checks.
 */
function driveRace({ hz, lift = null, slowLap = 0, camera = null, frozen = false }) {
    const sim = createSimFromData(MONZA);
    const race = createRace(sim);
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const cache = new WeakMap();
    const view = (object) => (frozen ? readOnly(object, cache) : object);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const options = { pace: 1, others: race.opponents.map((opp) => opp.sim) };
    const refs = emptyRefs();
    const splits = [null, null, null];
    resetAutopilotDriver(sim);

    const log = { armings: 0, laps: [], sectors: [], ot: [], outLaps: [], liftStart: -1, liftEnd: -1, liftStartTick: -1, liftEndTick: -1, consumer: null, naive: [] };
    const dt = 1 / hz;
    let now = 0;
    let accumulator = 0;
    let outLapReported = false;
    let tick = 0;
    let otSeq = 0;
    let sectorSeq = 0;
    // The consumer (an onboard-only reader, like #updateCockpit) and the
    // design the latch replaces: edges polled only while onboard.
    const seen = { always: 0, onboard: 0, alwaysKind: 0, onboardKind: 0 };
    const naive = { fired: false, prev: false, inactiveSince: -Infinity };

    for (let frame = 0; frame < 420 * hz && race.result === null; frame++) {
        accumulator += dt;
        const lapsBefore = race.playerLaps.laps;
        let timedLapFinished = false;
        while (accumulator >= FIXED_DT) {
            driveAutopilot(sim, input, options);
            if (slowLap !== 0 && race.playerLaps.laps === slowLap && tick % 4 === 0) {
                input.throttle = 0;
            }
            tick++;
            // The lift runs on the fixed steps (from the deploy's first tick), so every
            // render rate drives the same race and only the latch can differ.
            if (log.liftStartTick >= 0 && tick >= log.liftStartTick && tick < log.liftEndTick) {
                input.throttle = 0;
            }
            const prevBest = race.playerLaps.bestLapTicks;
            feed.beforeRaceStep(view(race));
            const step = stepRace(race, input);
            if (lift && log.liftStartTick < 0 && race.playerLaps.laps === 2 && race.playerLaps.overtakeActive) {
                log.liftStartTick = tick + Math.round(lift.after / FIXED_DT);
                log.liftEndTick = log.liftStartTick + Math.round(lift.for / FIXED_DT);
                log.liftStart = log.liftStartTick * FIXED_DT;
                log.liftEnd = log.liftEndTick * FIXED_DT;
            }
            for (const event of race.events) {
                if (event.type === 'overtake' && event.entry === race.playerLaps) {
                    feed.otArmed(now);
                    log.armings++;
                    naive.fired = false;
                }
            }
            if (step.playerEvent) {
                timedLapFinished = true;
                feed.lapFinished(now, step.playerEvent, view(race), refs);
                let fastest = Infinity;
                for (const entry of race.entries) {
                    if (entry.bestLapTicks !== null) fastest = Math.min(fastest, entry.bestLapTicks);
                }
                log.laps.push({
                    lapNo: race.playerLaps.laps - 1, state: events.lap.state, valid: step.playerEvent.valid,
                    lapTicks: step.playerEvent.lapTicks, prevBest, bestAfter: race.playerLaps.bestLapTicks, fastest,
                    lap: { ...events.lap }, sectorsMs: [...step.playerEvent.sectorsMs], time: now,
                });
            }
            accumulator -= FIXED_DT;
        }
        const crossed = race.playerLaps.laps !== lapsBefore;
        if (!outLapReported && lapsBefore === 1 && race.playerLaps.laps === 2) {
            outLapReported = true;
            if (!timedLapFinished) {
                feed.outLap(now, race.playerLaps.laps, RACE_TOTAL_LAPS);
                log.outLaps.push({ ...events.lap });
            }
        }
        feed.sectorPoll(now, view(sim), refs, view(race));
        feed.otPoll(now, race.playerLaps.overtakeActive, crossed);
        if (events.sector.seq !== sectorSeq) {
            sectorSeq = events.sector.seq;
            // S3 lands with the lap, after this frame's crossing: it belongs to the lap before.
            const laps = race.playerLaps.laps;
            log.sectors.push({ ...events.sector, lapNo: events.sector.index === 2 ? laps - 1 : laps, splits: [...fillSplits(sim, splits)] });
        }
        if (events.ot.seq !== otSeq) {
            otSeq = events.ot.seq;
            log.ot.push({ kind: events.ot.kind, time: events.ot.time, laps: race.playerLaps.laps });
        }
        if (camera) {
            const onboard = camera(now, log);
            if (events.ot.seq !== seen.always) {
                seen.always = events.ot.seq;
                seen.alwaysKind = events.ot.kind;
            }
            if (onboard && events.ot.seq !== seen.onboard) {
                seen.onboard = events.ot.seq;
                seen.onboardKind = events.ot.kind;
            }
            if (onboard) {
                // The replaced design: the deploy edge read in #updateCockpit (onboard only).
                const active = race.playerLaps.overtakeActive;
                if (active && !naive.prev) {
                    if (!naive.fired) {
                        naive.fired = true;
                        log.naive.push({ kind: OT_KIND.OT, time: now });
                    } else if (now - naive.inactiveSince >= LATCH_TUNING.redeployGap) {
                        log.naive.push({ kind: OT_KIND.BOOST, time: now });
                    }
                }
                if (!active && naive.prev) naive.inactiveSince = now;
                naive.prev = active;
            }
            if (race.playerLaps.laps === 2 && log.liftEnd > 0 && now > log.liftEnd + 1.5 && log.consumer === null) {
                log.consumer = { always: seen.alwaysKind, onboard: seen.onboardKind };
            }
        }
        // Game's effectTime moves after the fixed steps and their latches.
        now += dt;
    }
    log.result = race.result;
    return log;
}

const kindsOf = (log) => log.ot.map((entry) => entry.kind);

{
    const runs = RATES.map((hz) => ({ hz, log: driveRace({ hz, lift: { after: 0.3, for: 0.75 } }) }));
    for (const { hz, log } of runs) {
        check(`race ${hz} Hz: one lift during the 1.43 s deploy gives exactly one BOOST; the top-speed flicker none`, () => {
            assert.ok(log.result, 'the race finished');
            assert.ok(log.liftStart > 0, 'the player got the overtake energy on lap 2');
            const boosts = log.ot.filter((entry) => entry.kind === OT_KIND.BOOST);
            assert.equal(boosts.length, 1, `BOOST events: ${JSON.stringify(log.ot)}`);
            assert.ok(boosts[0].time > log.liftEnd && boosts[0].time < log.liftEnd + 1, `the BOOST follows the lift (${boosts[0].time} vs ${log.liftEnd})`);
            assert.equal(boosts[0].laps, 2, 'in the lap the energy was granted');
            const ots = log.ot.filter((entry) => entry.kind === OT_KIND.OT);
            // W3.4: race.js arms at detection points from lap 1 (a car's first point arms nothing).
            assert.ok(ots.length >= 1 && ots.length <= log.armings, `OT once per arming at most (${ots.length} OT, ${log.armings} armings)`);
        });
    }
    check('race: the OT/BOOST labels are the same at 30, 60 and 144 Hz', () => {
        const reference = kindsOf(runs[1].log);
        for (const { hz, log } of runs) {
            assert.deepEqual(kindsOf(log), reference, `${hz} Hz`);
        }
    });

    const flip = driveRace({
        hz: 60,
        lift: { after: 0.3, for: 0.75 },
        // Chase from the line into lap 2 until a second after the lift, then onboard. W3: anchored to the race's
        // own line crossing; a fixed 110 s sat 0.2 s before lap 2's first deploy on the new line (lap 1 is faster).
        camera: (t, log) => !(log.outLaps.length > 0 && (log.liftEnd < 0 || t < log.liftEnd + 1)),
    });
    check('race: a mid-lap camera flip does not change the OT/BOOST labels (the onboard-only design would say OT)', () => {
        assert.deepEqual(kindsOf(flip), kindsOf(runs[1].log), 'the latch never sees the camera');
        // The chase runs from the line into lap 2 until a second after the lift. Precondition: lap 2's first deploy
        // falls inside it, and the onboard-only design saw nothing while it was on.
        const chaseFrom = flip.outLaps[0]?.time ?? Infinity;
        const back = flip.liftEnd + 1;
        const hidden = flip.ot.filter((entry) => entry.kind === OT_KIND.OT && entry.laps === 2 && entry.time >= chaseFrom && entry.time < flip.liftStart);
        assert.ok(hidden.length >= 1, `precondition: the chase hides lap 2's first deploy (chase from ${chaseFrom}, lift ${flip.liftStart}): ${JSON.stringify(flip.ot)}`);
        assert.ok(flip.naive.every((entry) => entry.time <= chaseFrom || entry.time >= back), `precondition: the onboard-only design saw nothing during the chase: ${JSON.stringify(flip.naive)}`);
        assert.ok(flip.consumer, 'the consumer got back onboard in lap 2');
        assert.equal(flip.consumer.onboard, OT_KIND.BOOST, 'onboard again, the wheel sees the BOOST');
        assert.equal(flip.consumer.onboard, flip.consumer.always);
        const naiveLap2 = flip.naive.filter((entry) => entry.time >= back && entry.time < flip.liftEnd + 3);
        assert.equal(naiveLap2[0]?.kind, OT_KIND.OT, `the replaced design labels the BOOST as OT: ${JSON.stringify(naiveLap2)}`);
    });
}

{
    const log = driveRace({ hz: 60, slowLap: 3, frozen: true });
    check('race: a lap is never green against the best it set itself; purple is the race\'s fastest (write-trapping proxies)', () => {
        assert.ok(log.result, 'the race finished');
        assert.equal(log.outLaps.length, 1, 'lap 1 is the untimed out-lap');
        assert.equal(log.outLaps[0].lapNo, 2);
        assert.equal(log.laps.length, RACE_TOTAL_LAPS - 1, 'laps 2 and 3 are timed');
        for (const lap of log.laps) {
            assert.equal(lap.lap.lapNo, lap.lapNo);
            if (!lap.valid) {
                assert.equal(lap.state, LAP_STATE.INVALID);
                continue;
            }
            const purple = lap.lapTicks <= lap.fastest;
            const green = lap.prevBest === null || lap.lapTicks <= lap.prevBest;
            assert.equal(lap.state, purple ? LAP_STATE.PURPLE : green ? LAP_STATE.GREEN : LAP_STATE.YELLOW, JSON.stringify(lap));
            if (lap.prevBest !== null && lap.lapTicks > lap.prevBest) {
                assert.notEqual(lap.state, LAP_STATE.GREEN, 'slower than the race best before it: never green');
            }
        }
        const [lap2, lap3] = log.laps;
        assert.equal(lap2.lapNo, 2);
        assert.ok(lap3.lapTicks > lap2.lapTicks, `the lifting lap 3 is slower (${lap3.lapTicks} vs ${lap2.lapTicks})`);
        assert.equal(lap3.state, LAP_STATE.YELLOW);
        // race.js folds a new best in inside the tick; the colour is judged
        // against the best from before it (with ≤ both readings agree, so the
        // snapshot is what keeps the rule honest if the comparison changes).
        assert.equal(lap2.bestAfter, lap2.lapTicks, 'race.js folded lap 2 in inside its tick');
        assert.ok(lap2.state === LAP_STATE.PURPLE || lap2.state === LAP_STATE.GREEN);
    });
    check('race: live splits on the flying laps, S3 with the lap; the sector purple is the race\'s running minimum', () => {
        const live = log.sectors.filter((sector) => sector.index < 2);
        assert.equal(live.length, 2 * (RACE_TOTAL_LAPS - 1), 'S1 and S2 of laps 2 and 3, none on the out-lap');
        assert.ok(live.every((sector) => sector.lapNo >= 2), 'never on lap 1');
        for (const lap of log.laps) {
            const mine = log.sectors.filter((sector) => sector.lapNo === lap.lapNo && sector.index < 2);
            assert.deepEqual(mine.map((sector) => sector.index), [0, 1], `lap ${lap.lapNo}'s live splits`);
            assert.deepEqual(mine.map((sector) => sector.ms), lap.sectorsMs.slice(0, 2));
            assert.ok(mine[0].splits[0] > 0 && mine[1].splits[1] > mine[1].splits[0], 'the HUD\'s splits fill mid-lap');
        }
        const s3 = log.sectors.filter((sector) => sector.index === 2);
        assert.deepEqual(s3.map((sector) => sector.ms), log.laps.map((lap) => lap.sectorsMs[2]));
        // Lap 3 lifted on every fourth tick: slower over the lap, but with the
        // W3.4 detection points one sector's overtake deploy can still beat
        // lap 2's. The delta is against the player's own race best: lap 2's.
        const lap3 = log.sectors.filter((sector) => sector.lapNo === 3);
        assert.equal(lap3.length, 3);
        const lap2Sectors = log.laps.find((lap) => lap.lapNo === 2).sectorsMs;
        lap3.forEach((sector, k) => {
            assert.ok(Math.abs(sector.deltaMs - (sector.ms - lap2Sectors[k])) <= 1, `the delta is against the player's own race best (${JSON.stringify(sector)}, lap 2 ${lap2Sectors[k]} ms)`);
            if (sector.state === LAP_STATE.PURPLE) {
                assert.ok(sector.deltaMs <= 0, 'purple only at or under the race\'s fastest');
            }
        });
    });
}

check('race rules, synthetic: ties are purple, green is between the race\'s fastest and the player\'s own best, the snapshot is before the tick, the first scan is only a baseline', () => {
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const player = { sim: { lastSectors: [3000, 3600, 3000] }, bestLapTicks: 9600, laps: 3 };
    const bot = { sim: { lastSectors: [2900, 3700, 3100] }, bestLapTicks: 9700, laps: 3 };
    const race = { entries: [player, bot], playerLaps: player, clock: 100 };
    const flying = { phase: 'flying', sectorTicks: [null, null, null] };
    feed.sectorPoll(1, flying, null, race); // baseline: the player's old solo sectors are not the race's
    flying.sectorTicks = [3000, null, null];
    feed.sectorPoll(2, flying, null, race);
    assert.equal(events.sector.state, LAP_STATE.PURPLE, 'the baseline laps do not count');
    race.clock = 200;
    bot.sim.lastSectors = [2950, 3650, 3050]; // the bot finished a lap
    flying.sectorTicks = [3000, 6650, null];
    feed.sectorPoll(3, flying, null, race);
    assert.equal(events.sector.index, 1);
    assert.equal(events.sector.ms, ms(3650));
    assert.equal(events.sector.state, LAP_STATE.PURPLE, 'equal to the bot\'s 3650: a tie is purple');
    // The lap: snapshot, then race.js folds it in inside the tick.
    feed.beforeRaceStep(race);
    player.bestLapTicks = 9500;
    player.sim.lastSectors = [3000, 3650, 2850];
    player.laps = 4;
    race.clock = 300;
    feed.lapFinished(4, { lapMs: ms(9500), lapTicks: 9500, valid: true, sectorsMs: [ms(3000), ms(3650), ms(2850)] }, race, null);
    assert.equal(events.lap.state, LAP_STATE.PURPLE);
    assert.equal(events.lap.lapNo, 3);
    assert.equal(events.sector.index, 2);
    assert.equal(events.sector.state, LAP_STATE.PURPLE);
    bot.bestLapTicks = 9400; // a faster bot
    feed.beforeRaceStep(race);
    player.laps = 5;
    feed.lapFinished(5, { lapMs: ms(9550), lapTicks: 9550, valid: true, sectorsMs: [ms(3050), ms(3650), ms(2850)] }, race, null);
    assert.equal(events.lap.state, LAP_STATE.YELLOW, 'slower than its own 9500 before the tick');
    feed.beforeRaceStep(race);
    player.bestLapTicks = 9450;
    player.laps = 6;
    player.sim.lastSectors = [3000, 3650, 2800]; // sim.js: a new array per finished lap
    feed.lapFinished(6, { lapMs: ms(9450), lapTicks: 9450, valid: true, sectorsMs: [ms(3000), ms(3650), ms(2800)] }, race, null);
    assert.equal(events.lap.state, LAP_STATE.GREEN, 'a personal best, not the race\'s fastest');
    // S3 2800 beats the player's 2850: its delta is against the best before
    // this lap, never against itself (the lap's own lastSectors are new too).
    assert.equal(events.sector.index, 2);
    assert.equal(events.sector.state, LAP_STATE.PURPLE);
    near(events.sector.deltaMs, exact(2800) - exact(2850));
    player.laps = 7;
    player.sim.lastSectors = [3000, 3650, 2900];
    feed.lapFinished(7, { lapMs: ms(9550), lapTicks: 9550, valid: true, sectorsMs: [ms(3000), ms(3650), ms(2900)] }, race, null);
    assert.equal(events.sector.state, LAP_STATE.YELLOW, 'S3 2900 against the player\'s 2800');
    near(events.sector.deltaMs, exact(2900) - exact(2800));

    // Race green: between the race's fastest and the player's own race best.
    // S1 so far: the bot's 2950 is the race's, the player's own is 3000.
    flying.sectorTicks = [null, null, null];
    feed.sectorPoll(8, flying, null, race); // the next lap's array starts empty
    flying.sectorTicks = [2980, null, null];
    feed.sectorPoll(9, flying, null, race);
    assert.equal(events.sector.index, 0);
    assert.equal(events.sector.state, LAP_STATE.GREEN, 'S1 2980: over the bot\'s 2950, under the player\'s own 3000');
    near(events.sector.deltaMs, exact(2980) - exact(3000), 'against the player\'s own race best, not the race\'s');
    flying.sectorTicks = [2980, 2980 + 3700, null];
    feed.sectorPoll(10, flying, null, race);
    assert.equal(events.sector.index, 1);
    assert.equal(events.sector.state, LAP_STATE.YELLOW, 'S2 3700 against the player\'s own 3650');
    near(events.sector.deltaMs, exact(3700) - exact(3650));
    // The green split is the player's own race best now: a hair slower is yellow.
    flying.sectorTicks = [null, null, null];
    feed.sectorPoll(11, flying, null, race);
    flying.sectorTicks = [2981, null, null];
    feed.sectorPoll(12, flying, null, race);
    assert.equal(events.sector.state, LAP_STATE.YELLOW, 'S1 2981 against the new own best 2980');
});

// ── Allocation ───────────────────────────────────────────────────────────

/**
 * The latches on stand-ins of the live objects, called the way Game calls
 * them every frame. Times come boxed from a tagged array (as Game's fields
 * hand them in), so the probe measures the latches, not the caller boxing a
 * fresh double.
 *
 * - 'rest': a race frame with nothing happening (sectorPoll scanning the
 *   field, otPoll, a shift latch without a shift, the radio). This is the
 *   per-frame cost and must be zero.
 * - 'events': every event path (splits, a lap with its S3 in a race, another
 *   car's lap folded in, OT arming and edges, shifts, snaps) every 36
 *   frames, often enough for TurboFan to compile the branches. In the game
 *   those branches run a few times a lap, in V8's lower tiers, which box
 *   doubles by themselves (about 100-400 B per event, not per frame).
 */
function probeFeed(mode) {
    const leak = mode === 'leak';
    const busy = mode !== 'rest';
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const refs = { recordLapMs: 80000, recordSectorsMs: [25000, 30000, 25000], personalLapMs: 82000, personalSectorsMs: [26000, 31000, 25500] };
    const player = { sim: { lastSectors: [3000, 3600, 3000] }, bestLapTicks: 9600, laps: 2, overtakeActive: false };
    const bot = { sim: { lastSectors: [2900, 3700, 3100] }, bestLapTicks: 9700, laps: 2 };
    const race = { entries: [player, bot], playerLaps: player, clock: 0 };
    const sim = { phase: 'flying', sectorTicks: [null, null, null] };
    const lapsA = [null, null, null];
    const lapsB = [3000, null, null];
    const lapsC = [3000, 6600, null];
    const botSectors = [[2900, 3700, 3100], [2950, 3650, 3050]];
    const event = { type: 'finished', lapMs: 80000, lapTicks: 9600, valid: true, sectorsMs: [25000, 30000, 25000] };
    const times = [];
    for (let i = 0; i < 4096; i++) times.push(i / 60 + 0.001);
    times.push('tagged');
    times.pop();
    const kept = new Array(64).fill(null);
    return (i) => {
        const now = times[i & 4095];
        const phase = (i % 36) * 10;
        race.clock = i;
        if (busy) {
            sim.sectorTicks = phase < 120 ? lapsA : phase < 240 ? lapsB : lapsC;
            if (phase === 300) bot.sim.lastSectors = botSectors[i & 1];
            if (phase === 0) {
                feed.beforeRaceStep(race);
                feed.lapFinished(now, event, race, refs);
            }
            if (phase === 50) feed.otArmed(now);
            if (i % 97 === 0) feed.onSnap();
        } else {
            sim.sectorTicks = lapsC;
        }
        feed.sectorPoll(now, sim, refs, busy && (i & 1024) !== 0 ? null : race);
        feed.otPoll(now, busy && (phase > 60 && phase < 150 && phase !== 100 || phase > 200 && phase < 250), busy && phase === 0);
        feed.shiftLatched(now, busy ? (i % 13 === 0 ? 1 : i % 17 === 0 ? -1 : 0) : 0, 3, 2, 40, 1, false, false, false);
        feed.radioLevel(busy && i % 500 < 100, now, -1);
        if (leak) kept[i & 63] = { i };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const rest = probeAllocations(self, 'rest');
    const busy = probeAllocations(self, 'events');
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${rest.toFixed(2)} B/frame at rest, ${busy.toFixed(2)} B/frame with an event every 36 frames (the leak control sees ${leak.toFixed(0)})`);
    check('the latches allocate nothing per frame on TurboFan, at rest and on the event paths', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(rest < 2, `a frame at rest allocates ${rest.toFixed(2)} B`);
        assert.ok(busy < 4, `the event paths allocate ${busy.toFixed(1)} B/frame`);
    });
}

console.log(`Presentation latches: ${checks} checks pass.`);
