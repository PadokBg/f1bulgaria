/**
 * Time-series regressions for sharpness, thermal pressure, transient stalls
 * and the cadence lock (a 30 Hz-capped or CPU-bound phone must not be parked
 * at the resolution floor for nothing).
 *
 * Step 7, W1.9 (no more freezes): Auto stage 1 is uniform-only and lands
 * mid-run (csm.js 'balanced' keeps every program: checked on the real CSM
 * controller with a fake renderer), stage 2 is learnt but never applied by a
 * running Game, and the per-device memory (a hand-bumped version since step 7
 * H10, GPU family + pixel bucket, a date per stage and per lock, broken
 * storage) builds the next Game at the stage and seeds the 30 Hz lock proven
 * on the same scene (track, race, rain), so a pinned second start opens at its
 * own track's scale; a seed the scene cannot hold is released without giving
 * up restores.
 *
 * Step 7 W5.5: the phone ladder at the floor (particles → skid marks →
 * overhead shadow → rival LOD), its climb back, its rate limits and its one
 * lite-look offer; a pinned 30 Hz moves no lever, and with the ladder already
 * down it still gets the pixels back, from every rung, and never the offer;
 * neither a thermal release nor a cadence reset freezes the ladder. H3: one
 * estimated jump in the race's first window, and one before it for this Game
 * alone (the attract demo); only the race's own window makes it one to
 * remember, per track and preset, and a stored one the run climbs past is
 * forgotten; a seeded lock wins. The
 * diagnostic force is driven through a copy of the module with its one line
 * edited, as EVIDENCE's diag builds do. The per-frame call allocates nothing
 * (allocation probe on TurboFan, with a leak control; two phones at the
 * ladder's bottom and a desktop with a jump pending included).
 * With --gpu (the test:game:gpu chain) the stage-1 CSM step also runs on a
 * real renderer.
 *
 *   node scripts/game/quality-governor-selftest.mjs [--gpu]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createCascadedShadows } from '../../resources/js/game/csm.js';
import {
    advanceQualityGovernor,
    createCadenceState,
    createLadderState,
    createQualityMemory,
    forceLadder,
    GOVERNOR,
    GOVERNOR_DIAG_FORCE,
    GOVERNOR_MEMORY_VERSION,
    qualityMemoryKey,
    qualityScene,
    resetCadenceForRun,
    restartCadenceWindow,
    seedCadenceLock,
    setLadderRung,
} from '../../resources/js/game/qualityGovernor.js';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '../../resources/js/game/random.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

const automatic = { adaptive: true, lowPower: false };
const manual = { adaptive: false, lowPower: false };
const mobile = { adaptive: true, lowPower: true };
/** The phone tier outside the rescue look as Game passes it (W5.5), offer on. */
const ladderPhone = { ...mobile, ladder: true, liteOffer: true };
/** A desktop's frames before „Карай“: the attract demo, a replay, so never racing (Game feeds them while a jump is pending, H3). */
const demo = { ...manual, racing: false };

const VSYNC = 1000 / 60;
const FLOOR = GOVERNOR.floor;
const near = (a, b, eps = 1e-8) => Math.abs(a - b) < eps;

// The per-frame allocation probe's child (see the check near the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeGovernorFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

/**
 * One presented frame of the steady states the governor spends its life in:
 * a desktop on Auto at 60 Hz, a phone held at a seeded 30 Hz lock (a cadence
 * decision every 64 frames), a phone at the ladder's bottom at 20–25 fps,
 * spread, judged every 64 frames (its offer timer, the offer once), one there
 * at a flat 30 Hz with its restores disabled (each window takes its time off
 * the way to the offer), and a desktop in its attract demo with a jump
 * pending (a decision every 64 frames). The intervals are constants on
 * purpose: a double computed by the caller is boxed at the call (16 B, the
 * caller's cost, Game's either way), which would hide the governor's own;
 * the bottom phone's spread is two calls with two constants.
 * `leak` keeps one small object per call, the control that proves the probe
 * would see garbage.
 *
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeGovernorFrame(leak) {
    const desktop = initial();
    const phone = initial();
    seedCadenceLock(phone, { ms: 1000 / 30, scale: 1, ref: 0.95 });
    const bottom = ladderDown(4);
    const pinned = ladderDown(4, { cadencePhase: 'idle', cadenceRestoresDisabled: true });
    const waiting = initial({ jumpPending: true });
    const sink = [null];
    return (i) => {
        advanceQualityGovernor(desktop, 1 / 60, automatic);
        advanceQualityGovernor(phone, 1 / 30, mobile);
        advanceQualityGovernor(bottom, 1 / 20, ladderPhone);
        advanceQualityGovernor(bottom, 1 / 25, ladderPhone);
        advanceQualityGovernor(pinned, 1 / 30, ladderPhone);
        advanceQualityGovernor(waiting, 1 / 50, demo);
        if (leak) {
            sink[0] = { i };
        }
    };
}

function initial(overrides = {}) {
    return {
        renderScale: 1, frameAvgMs: 0, scaleCooldown: 1,
        vsyncMs: VSYNC, prevFrameMs: VSYNC,
        outlierCount: 0, outlierTimer: 0,
        autoQualityStage: 0, autoQualityLearned: 0, autoQualitySlowSeconds: 0,
        ...createCadenceState(),
        ...createLadderState(),
        ...overrides,
    };
}

/** A phone at the floor with levers 1…`rung` down, as its last window there was judged spread; its next window starts now. */
function ladderDown(rung, overrides = {}) {
    const state = setLadderRung(initial({ renderScale: GOVERNOR.floor, scaleCooldown: 0, cadencePhase: 'descent', ladderGate: true, ...overrides }), rung);
    restartCadenceWindow(state);
    return state;
}

function frame(state, dt, options = automatic) {
    const scale = state.renderScale;
    const stage = state.autoQualityStage;
    const learned = state.autoQualityLearned;
    const rung = state.ladderRung;
    const offered = state.offerLite;
    const changed = advanceQualityGovernor(state, dt, options);
    assert.equal(changed.scaleChanged, state.renderScale !== scale);
    assert.equal(changed.stageChanged, state.autoQualityStage !== stage);
    assert.equal(changed.leversChanged === true, state.ladderRung !== rung, 'leversChanged is a rung change');
    assert.equal(changed.offerLite === true, state.offerLite !== offered, 'offerLite is the one offer');
    // A deferred stage is learnt, not applied: the programs stay as they are.
    assert.equal(changed.stageDeferred === true, state.autoQualityLearned !== learned && state.autoQualityStage === stage);
    assert.ok(state.autoQualityStage <= GOVERNOR.liveStage || state.autoQualityStage === stage, 'a relinking stage was applied mid-run');
    assert.ok(Object.isFrozen(changed), 'the result is a shared constant (no per-frame allocation)');
    return changed;
}

function drive(state, seconds, dt, options = automatic) {
    const changes = [];
    for (let i = 0; i < Math.round(seconds / dt); i++) {
        const result = frame(state, dt, options);
        if (result.scaleChanged || result.stageChanged || result.stageDeferred || result.leversChanged || result.offerLite) {
            changes.push({ time: (i + 1) * dt, scale: state.renderScale, stage: state.autoQualityStage, learned: state.autoQualityLearned, rung: state.ladderRung, ...result });
        }
    }
    return changes;
}

/**
 * Generator-driven run: `generate(state, t, rnd)` returns the next presented
 * interval in ms (it may depend on the current renderScale — a fill-bound
 * device gets faster as the governor sheds pixels). Time advances by each
 * interval, exactly like requestAnimationFrame timestamps.
 */
function simulate(state, seconds, generate, options = mobile, { seed = 1, from = 0, racing } = {}) {
    const rnd = mulberry32(seed);
    const changes = [];
    let t = from;
    while (t < from + seconds) {
        const ms = generate(state, t, rnd);
        t += ms / 1000;
        const result = frame(state, ms / 1000, racing === undefined ? options : { ...options, racing: racing(t) });
        if (result.scaleChanged || result.stageChanged || result.stageDeferred || result.leversChanged || result.offerLite) {
            changes.push({ time: t, scale: state.renderScale, stage: state.autoQualityStage, learned: state.autoQualityLearned, phase: state.cadencePhase, rung: state.ladderRung, ...result });
        }
    }
    return changes;
}

const flat = (ms, jitter = 0.3) => (state, t, rnd) => ms + (rnd() * 2 - 1) * jitter;
/** Vsync-quantised presentation: a frame shows at the next refresh after its work is done (iOS Safari). */
const quantised = (workMs) => (state) => Math.ceil(workMs(state.renderScale) / VSYNC - 1e-9) * VSYNC;
/** The same with the work spread by ±jitter ms: a load near a refresh mixes two of them. */
const quantisedSpread = (workMs, jitter) => (state, t, rnd) => Math.ceil((workMs(state.renderScale) + (rnd() * 2 - 1) * jitter) / VSYNC - 1e-9) * VSYNC;
/** Work back to back, at most two frames queued (Android): each frame shows at the refresh after it is done, so the average is the work. */
const pipelined = (workMs, jitter) => {
    let done = 0;
    let shown = 0;
    return (state, t, rnd) => {
        done = Math.max(done, shown - 2 * VSYNC) + workMs(state.renderScale) + (rnd() * 2 - 1) * jitter;
        const at = Math.max(shown + VSYNC, Math.ceil(done / VSYNC - 1e-9) * VSYNC);
        const ms = at - shown;
        shown = at;
        return ms;
    };
};
/** Bimodal mix: share `p` of the frames at `slowMs`, the rest at `fastMs`. */
const mix = (p, slowMs, fastMs) => (state, t, rnd) => (rnd() < p ? slowMs : fastMs);
const after = (seconds, before, then) => (state, t, rnd) => (t < seconds ? before(state, t, rnd) : then(state, t, rnd));
/** Genuinely GPU-bound Android: fixed cost + fill that scales with pixels, wide jitter. */
const gpuBound = (state, t, rnd) => 12 + 40 * state.renderScale ** 2 + (rnd() * 2 - 1) * 6;

const steps = (changes) => changes.filter((change) => change.scaleChanged);
const locked = (state) => state.lockedCadenceMs > 0;

function assertClassicDescent(changes, { floor = FLOOR, from = 1 } = {}) {
    let previous = from;
    for (const change of changes) {
        assert(change.scale >= floor - 1e-8, `scale ${change.scale} below floor`);
        assert(previous - change.scale <= GOVERNOR.step + 1e-8, `step larger than 0.05 (${previous} → ${change.scale})`);
        previous = change.scale;
    }
    for (let i = 1; i < changes.length; i++) {
        assert(changes[i].time - changes[i - 1].time >= GOVERNOR.downCooldown - 0.011, 'descent faster than the cooldown');
    }
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

// ── Classic governor ────────────────────────────────────────────────────────

for (const hz of [60, 120, 144]) {
    check(`a stable ${hz} Hz display retains full resolution and effects`, () => {
        const state = initial();
        const changes = drive(state, 30, 1 / hz);
        assert.equal(changes.length, 0);
        assert.equal(state.renderScale, 1);
        assert.equal(state.autoQualityStage, 0);
        assert.equal(state.cadencePhase, 'idle');
    });
}

check('sustained flat 30 fps sheds effects before deeper blur, then the unmoved cadence gives the pixels back', () => {
    const state = initial();
    const changes = drive(state, 25, 1 / 30);
    // Stage 1 lands mid-run (uniform-only); stage 2 relinks, so it is learnt
    // once and waits for a restart (W1.9: never relink during a run).
    assert.deepEqual(changes.filter((change) => change.stageChanged).map((change) => change.stage), [1]);
    assert.deepEqual(changes.filter((change) => change.stageDeferred).map((change) => change.learned), [2]);
    const deferredAt = changes.find((change) => change.stageDeferred).time;
    assert(changes.filter((change) => change.time <= deferredAt).every((change) => change.scale >= 0.8));
    const floorAt = changes.find((change) => near(change.scale, FLOOR));
    assert(floorAt, 'the floor is still reached first');
    // A synthetic stream that ignores the scale is by construction a device
    // whose frame the resolution cannot move: locked and sharp again.
    assert(locked(state));
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.autoQualityLearned, 2);
    assert.equal(state.renderScale, 1);
    assert(near(state.lockedCadenceMs, 1000 / 30, 0.01));
});

check('Auto waits three seconds at the clarity floor before reducing effects', () => {
    const state = initial({ renderScale: 0.8, frameAvgMs: 30, scaleCooldown: 0 });
    drive(state, 2.9, 1 / 30);
    assert.equal(state.autoQualityStage, 0);
    assert.equal(state.renderScale, 0.8);
    drive(state, 0.2, 1 / 30);
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.renderScale, 0.8);
});

check('isolated GC hitches do not lower clarity or contaminate the frame average', () => {
    const state = initial();
    drive(state, 4, 1 / 60);
    const average = state.frameAvgMs;
    for (const duration of [0.1, 0.2]) {
        frame(state, duration);
        assert.equal(state.frameAvgMs, average);
        assert.equal(state.renderScale, 1);
        drive(state, 2, 1 / 60);
    }
    assert.equal(state.autoQualityStage, 0);
});

check('a sustained flat 100 ms stream reaches the feature fallback, then the resolution is returned', () => {
    const state = initial();
    drive(state, 2, 1 / 60);
    const changes = drive(state, 40, 0.1);
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.autoQualityLearned, 2);
    assert(state.frameAvgMs > 90);
    assert(changes.filter((change) => change.learned < 2).every((change) => change.scale >= 0.8));
    assert(changes.some((change) => near(change.scale, FLOOR)));
    assert(locked(state));
    assert.equal(state.renderScale, 1);
});

check('tab pauses and invalid intervals cannot alter governor state', () => {
    for (const start of [
        initial({ renderScale: 0.85, frameAvgMs: 23, autoQualitySlowSeconds: 1.5 }),
        initial({ renderScale: 0.9, frameAvgMs: 33, cadencePhase: 'probing', lockedCadenceMs: 33.3, cadenceRefMs: 33.3, cadenceRefScale: 0.85 }),
    ]) {
        const state = start;
        const before = structuredClone(state);
        for (const dt of [0, -1, NaN, Infinity, 0.251, 30]) {
            frame(state, dt);
            assert.deepEqual(state, before);
        }
    }
});

check('a newly reduced effects tier has time to settle before raising resolution', () => {
    const state = initial({ renderScale: 0.8, frameAvgMs: 30, scaleCooldown: 0 });
    while (state.autoQualityStage === 0) frame(state, 1 / 30);
    drive(state, 2.8, 1 / 120);
    assert.equal(state.renderScale, 0.8);
    drive(state, 0.4, 1 / 120);
    assert(state.renderScale > 0.8);
    assert.equal(state.autoQualityStage, 1);
});

check('recovery restores resolution gradually without re-enabling heavy effects', () => {
    const state = initial({ renderScale: 0.65, autoQualityStage: 2, frameAvgMs: 100, scaleCooldown: 3 });
    const changes = drive(state, 35, 1 / 60);
    assert.equal(state.renderScale, 1);
    assert.equal(state.autoQualityStage, 2);
    assert(changes.every((change) => !change.stageChanged));
    const recoveries = steps(changes);
    for (let i = 1; i < recoveries.length; i++) {
        assert(recoveries[i].time - recoveries[i - 1].time >= 2.99);
        assert(recoveries[i].scale - recoveries[i - 1].scale <= 0.050001);
    }
    assert(!locked(state));
});

for (const [name, options] of [['manual', manual], ['mobile', mobile]]) {
    check(`${name} quality retains its chosen effects, protects its resolution floor and returns unbought pixels`, () => {
        const state = initial();
        const changes = drive(state, 25, 0.1, options);
        assert.equal(state.autoQualityStage, 0);
        assert.equal(state.autoQualitySlowSeconds, 0);
        assert(changes.every((change) => change.scale >= 0.65 && !change.stageChanged));
        const restoreIndex = changes.findIndex((change, i) => i > 0 && change.scale > changes[i - 1].scale);
        const descent = restoreIndex === -1 ? changes : changes.slice(0, restoreIndex);
        assertClassicDescent(descent);
        assert(near(descent.at(-1).scale, FLOOR));
        assert(locked(state));
        assert.equal(state.renderScale, 1);
    });
}

check('short overload bursts cannot accumulate a quality downgrade across long good stretches', () => {
    const state = initial({ renderScale: 0.8, frameAvgMs: 30, scaleCooldown: 0 });
    for (let i = 0; i < 5; i++) {
        drive(state, 1, 1 / 30);
        drive(state, 8, 1 / 60);
    }
    assert.equal(state.autoQualityStage, 0);
    assert(!locked(state));
    assert.equal(state.cadencePhase, 'idle');
    assert.equal(state.cadenceRefMs, 0);
});

// ── Cadence lock ────────────────────────────────────────────────────────────

// W5.5: the phone ladder runs the same scenario and moves no lever in it.
for (const [name, options] of [['mobile', mobile], ['Auto', automatic], ['phone ladder', ladderPhone]]) {
    check(`${name}: a phone pinned to 30 Hz descends, is judged at the floor, gets its pixels back and holds`, () => {
        const state = initial();
        const changes = simulate(state, 60, flat(1000 / 30), options);
        assert(changes.every((change) => !change.leversChanged && !change.offerLite), 'no lever moved');
        assert.equal(state.ladderRung, 0);
        const scaleChanges = steps(changes);
        const restore = scaleChanges.findIndex((change, i) => i > 0 && change.scale > scaleChanges[i - 1].scale);
        assert(restore > 0, 'a restore happened');
        const descent = scaleChanges.slice(0, restore);
        assertClassicDescent(descent, { floor: FLOOR });
        assert(near(descent.at(-1).scale, FLOOR), 'the floor was reached before judging');
        // Restore lands on the reference scale (the window after the first step),
        // then climbs one step per verified window, never more.
        assert(near(scaleChanges[restore].scale, 0.95), `restored to ${scaleChanges[restore].scale}`);
        for (let i = restore + 1; i < scaleChanges.length; i++) {
            assert(near(scaleChanges[i].scale - scaleChanges[i - 1].scale, GOVERNOR.step));
        }
        assert.equal(state.renderScale, 1);
        assert.equal(state.cadencePhase, 'held');
        assert(near(state.lockedCadenceMs, 1000 / 30, 0.5));
        assert(!state.cadenceRestoresDisabled);
        const lastChange = changes.at(-1).time;
        if (options.lowPower) {
            assert(near(scaleChanges[restore].time, 9.5, 0.3), `restore at ${scaleChanges[restore].time}`);
            assert(lastChange < 12.5, `sharp again by ${lastChange}`);
            assert.equal(state.autoQualityStage, 0);
        } else {
            assert.deepEqual(changes.filter((change) => change.stageChanged).map((change) => change.stage), [1]);
            assert.deepEqual(changes.filter((change) => change.stageDeferred).map((change) => change.learned), [2]);
            assert.equal(state.autoQualityStage, 1);
            assert(lastChange < 22, `sharp again by ${lastChange}`);
        }
        // Zero changes for the rest of the minute: no churn while locked.
        assert(lastChange < 25);
    });
}

check('a genuinely GPU-bound phone is never judged: on the ladder it walks particles → skid → overhead shadow → rival LOD and keeps the floor\'s pixels; off it, it stays at the floor', () => {
    const state = initial();
    const changes = simulate(state, 60, gpuBound, ladderPhone, { seed: 7 });
    const rungs = changes.filter((change) => change.leversChanged);
    assert.deepEqual(rungs.map((change) => change.rung), [1, 2, 3, 4]);
    // The classic descent first, all of it at or above the floor.
    const descent = steps(changes).filter((change) => change.time < rungs[0].time);
    assertClassicDescent(descent);
    assert(near(descent.at(-1).scale, FLOOR), 'the floor is reached before any lever');
    // One whole judged window at the floor, then featureDownDelay per rung.
    const floorAt = descent.at(-1).time;
    assert(rungs[0].time - floorAt >= GOVERNOR.featureDownDelay + GOVERNOR.cadenceWindow * 0.022, `first rung ${(rungs[0].time - floorAt).toFixed(2)} s after the floor`);
    for (let i = 1; i < rungs.length; i++) {
        assert(rungs[i].time - rungs[i - 1].time >= GOVERNOR.featureDownDelay - 0.05, `rung ${rungs[i].rung} after ${(rungs[i].time - rungs[i - 1].time).toFixed(2)} s`);
    }
    // The levers move alone: the pixels hold at the floor to the end.
    assert.deepEqual(changes.filter((change) => change.time > rungs[0].time && !change.leversChanged), []);
    assert(near(state.renderScale, FLOOR));
    assert.deepEqual(state.levers, { particleDensity: 0.5, skidDensity: 0.5, overheadShadow: false, rivalLodBias: 0.5 });
    assert(!locked(state));
    assert.equal(state.cadenceRefMs, 0);
    assert.equal(state.offerLite, false, '29 ms at the bottom is above 30 fps: no offer');

    // Off the ladder (R, old callers): W1.9's scenario, unchanged.
    const off = initial();
    const offChanges = simulate(off, 60, gpuBound, mobile, { seed: 7 });
    assertClassicDescent(steps(offChanges));
    assert(near(off.renderScale, FLOOR));
    assert(!locked(off));
    assert.equal(off.cadenceRefMs, 0);
    assert(steps(offChanges).every((change, i, all) => i === 0 || change.scale < all[i - 1].scale), 'scale never increased');
    assert(offChanges.every((change) => !change.leversChanged) && off.ladderRung === 0);
});

check('quantised fill-bound iPhone (8 + 16·s² ms): hunts between 0.70 and 0.75, never locked, every change one step', () => {
    const state = initial();
    const changes = simulate(state, 60, quantised((s) => 8 + 16 * s * s), mobile);
    const scales = steps(changes).map((change) => change.scale);
    assert(!locked(state));
    assert(scales.every((scale, i) => i === 0 || near(Math.abs(scale - scales[i - 1]), GOVERNOR.step)));
    assert(Math.min(...scales) >= 0.7 - 1e-8);
    assert(scales.slice(-4).every((scale) => scale <= 0.75 + 1e-8));
});

check('quantised fill-bound iPhone that crosses to 60 Hz exactly at the floor: normal up-steps, never locked', () => {
    const state = initial();
    const changes = simulate(state, 60, quantised((s) => 9.5 + 16 * s * s), mobile);
    assert(steps(changes).some((change) => near(change.scale, FLOOR)));
    assert(!locked(state));
    assert.equal(state.lockedCadenceMs, 0);
});

check('quantised CPU-heavy iPhone (14 + 8·s² ms): no scale crosses a vsync — restored and sharp again', () => {
    const state = initial();
    const changes = simulate(state, 60, quantised((s) => 14 + 8 * s * s), mobile);
    assert(steps(changes).some((change) => near(change.scale, FLOOR)));
    assert(locked(state));
    assert.equal(state.renderScale, 1);
    assert(near(state.lockedCadenceMs, 2 * VSYNC, 0.01));
});

check('capped phone that later throttles to 50 ms: lock released after two strikes, no further judged descents', () => {
    const state = initial();
    const changes = simulate(state, 60, after(30, flat(1000 / 30), flat(50)), mobile);
    const lockAt = steps(changes).find((change) => change.phase === 'probing');
    assert(lockAt && lockAt.time < 10);
    assert(!locked(state));
    assert(state.cadenceRestoresDisabled, 'a worse cadence disables restores');
    assert(near(state.renderScale, FLOOR));
    const afterThrottle = steps(changes).filter((change) => change.time > 30);
    assert(afterThrottle.length > 0);
    // The partial window (mixed 33/50: not flat) is the first strike, the
    // first whole 64-frame window at 50 ms the second: 30 + ~1 + 3.2 s. One
    // strike would release at ~31 s, three at ~38 s.
    assert(afterThrottle[0].time > 33.5 && afterThrottle[0].time < 37, `re-descent began at ${afterThrottle[0].time}`);
    assert(afterThrottle.every((change, i) => i === 0 || change.scale < afterThrottle[i - 1].scale), 'no re-lock');
});

check('Low Power Mode switched off mid-lock: released without penalty, governor idle at full resolution', () => {
    const state = initial();
    simulate(state, 60, after(30, flat(1000 / 30), flat(VSYNC, 0.1)), mobile);
    assert(!locked(state));
    assert(!state.cadenceRestoresDisabled);
    assert.equal(state.renderScale, 1);
    assert.equal(state.cadencePhase, 'idle');
});

check('lock followed by a noisy GPU-bound regime: released, descends to the floor, never re-locks', () => {
    const state = initial();
    const changes = simulate(state, 70, after(30, flat(1000 / 30), gpuBound), mobile, { seed: 3 });
    assert(!locked(state));
    assert(state.cadenceRestoresDisabled);
    assert(near(state.renderScale, FLOOR));
    assert(steps(changes).filter((change) => change.time > 30).every((change) => change.phase !== 'probing'));
});

check('Low Power Mode switched on mid-run: baseline is the new cadence, not the 60 Hz history', () => {
    const state = initial();
    const changes = simulate(state, 60, after(20, flat(VSYNC, 0.1), flat(1000 / 30)), mobile);
    const first = steps(changes)[0];
    assert(first.time > 20 && first.time < 20.3, `first step at ${first.time}`);
    assert(near(state.cadenceRefMs, 1000 / 30, 0.5), `reference at ${state.cadenceRefMs}`);
    assert(locked(state));
    assert.equal(state.renderScale, 1);
    const restore = steps(changes).find((change) => change.phase === 'probing');
    assert(restore.time > 27 && restore.time < 31, `restore at ${restore.time}`);
});

check('capped phone with 10 % hitches: still recognised, pixels returned', () => {
    const state = initial();
    simulate(state, 60, mix(0.1, 50, 1000 / 30), mobile, { seed: 11 });
    assert(locked(state));
    assert(state.renderScale >= 0.95 - 1e-8, `held at ${state.renderScale}`);
});

check('a hitchy stretch at the floor after the reference was taken only delays the jump; the first clean window locks', () => {
    const state = initial();
    simulate(state, 4, flat(1000 / 30), mobile, { seed: 5 });
    assert(near(state.cadenceRefMs, 1000 / 30, 0.5), 'reference captured before the hitches');
    const hitchy = (s, t, rnd) => (t < 16 ? mix(0.26, 50, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 56, hitchy, mobile, { seed: 5, from: 4 });
    const restore = steps(changes).find((change) => change.phase === 'probing');
    assert(restore, 'locked eventually');
    assert(restore.time > 16, `no lock while hitchy (locked at ${restore.time})`);
    assert(restore.time < 21, `first clean floor window locks (${restore.time})`);
    assert(near(restore.scale, 0.95), 'the reference was used for a direct jump');
    assert.equal(state.renderScale, 1);
});

check('a noisy start (no reference) is not terminal: a clean floor window probes upward from the floor', () => {
    const state = initial();
    // 30 % stalls of 100 ms for the first 7.5 s break every reference window.
    const noisyStart = (s, t, rnd) => (t < 7.5 ? mix(0.3, 100, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 60, noisyStart, mobile, { seed: 4 });
    assert.equal(state.cadenceRefMs, 0, 'no reference was available');
    const climb = steps(changes).filter((change) => change.phase === 'probing');
    assert(climb.length >= 7, `climbed from the floor in ${climb.length} steps`);
    assert(climb.every((change, i) => i === 0 ? near(change.scale, 0.7) : near(change.scale - climb[i - 1].scale, GOVERNOR.step)));
    // Lock at the floor after the first clean floor window (~9.5 s, no scale
    // change), first step up one settled window later.
    assert(climb[0].time > 11 && climb[0].time < 14, `probe began at ${climb[0].time}`);
    assert(locked(state));
    assert.equal(state.renderScale, 1);
    assert.equal(state.cadencePhase, 'held');
});

check('a permanently hitchy floor never locks and never changes anything else', () => {
    const state = initial();
    const changes = simulate(state, 60, after(4, flat(1000 / 30), mix(0.26, 50, 1000 / 30)), mobile, { seed: 5 });
    assert(!locked(state));
    assert(near(state.renderScale, FLOOR));
    assert(steps(changes).every((change) => change.time < 8));
});

check('a cadence knee between the top and the floor: the jump is refused, the probe climbs to the knee', () => {
    const state = initial();
    // CPU-bound with a small fill share: 36.6 ms at 0.95, flat 33.0 ms from 0.80 down.
    const knee = (s, t, rnd) => Math.max(33, 24 + 14 * s.renderScale ** 2) + (rnd() * 2 - 1) * 0.3;
    simulate(state, 90, knee, mobile, { seed: 2 });
    assert(state.cadenceRefMs > 35, `reference from the top: ${state.cadenceRefMs}`);
    assert(locked(state));
    assert.equal(state.cadencePhase, 'held');
    assert(near(state.renderScale, 0.85), `held at ${state.renderScale}`);
});

check('pipelined presenter that only holds 33 ms below 0.95: restored, ascent stops at 0.90, no churn', () => {
    const state = initial();
    const edge = (s, t, rnd) => (s.renderScale >= 0.95 - 1e-8 ? mix(0.62, 50, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 90, edge, mobile, { seed: 2 });
    assert(locked(state));
    assert.equal(state.cadencePhase, 'held');
    assert(near(state.renderScale, 0.9), `held at ${state.renderScale}`);
    const lastChange = changes.at(-1).time;
    assert(lastChange < 30, `no churn after ${lastChange}`);
    assert(steps(changes).filter((change) => change.time > 20).length <= 2);
});

check('regime change that keeps the median but overloads the mean releases the lock and disables restores', () => {
    const state = initial();
    // 30 % of frames at 65 ms: the median stays at 33.3 (P(move) ~ 2e-4 per
    // window), the mean is 42.8 > 33.3 x 1.22, and 65 < 4x target so the
    // outlier filter never hides it.
    simulate(state, 60, after(30, flat(1000 / 30), mix(0.3, 65, 1000 / 30)), mobile, { seed: 9 });
    assert(!locked(state));
    assert(state.cadenceRestoresDisabled);
});

check('late-onset partial drops while held (median and mean unchanged) still release the lock via flatness', () => {
    const state = initial();
    // 30 % of frames slip to 50 ms at scale >= 0.8, flat 33.3 below it:
    // median 33.3, mean 38.3 < 40.6 — only the flat share notices.
    const drops = (s, t, rnd) => (t > 30 && s.renderScale >= 0.8 - 1e-8 ? mix(0.3, 50, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 120, drops, mobile, { seed: 4 });
    assert(state.renderScale <= 0.75 + 1e-8, `settled at ${state.renderScale}`);
    assert(!state.cadenceRestoresDisabled, 'a release for flatness alone carries no penalty');
    const tail = steps(changes).filter((change) => change.time > 30);
    assert(tail.length > 0 && tail[0].time < 40, `reacted at ${tail[0]?.time}`);
});

check('isolated dirty windows separated by clean ones never add up to a release', () => {
    const state = initial();
    let dirty = false;
    let windows = 0;
    const sporadic = (s, t, rnd) => {
        if (t > 20 && s.cadenceFrames === 0) {
            windows++;
            dirty = windows % 4 === 1;
        }
        return dirty && t > 20 ? 50 : flat(1000 / 30)(s, t, rnd);
    };
    const changes = simulate(state, 80, sporadic, mobile, { seed: 3 });
    assert(windows >= 12);
    assert(locked(state));
    assert.equal(state.renderScale, 1);
    assert.equal(steps(changes).filter((change) => change.time > 20).length, 0);
});

check('sparse hitch pairs the outlier filter never confirms still enter the ring', () => {
    const state = initial();
    let n = 0;
    const hitchPairs = (s, t, rnd) => {
        if (t < 20) return flat(1000 / 30)(s, t, rnd);
        n++;
        return n % 30 < 2 ? 200 : flat(1000 / 30)(s, t, rnd);
    };
    simulate(state, 60, hitchPairs, mobile, { seed: 4 });
    assert(state.frameAvgMs < 35, 'hitches were filtered from the average');
    assert(!locked(state), 'but not from the cadence ring');
    assert(state.cadenceRestoresDisabled);
});

check('a failed jump drops straight back to the floor, where the probe takes over', () => {
    const state = initial();
    // Flat at every scale except 0.95, where 20 % of the frames slip: the
    // reference (taken at 0.95 in the first window) passes, the jump fails.
    const edge = (s, t, rnd) => (s.renderScale >= 0.95 - 1e-8 && t > 5 ? mix(0.2, 45, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 60, edge, mobile, { seed: 2 });
    const jump = steps(changes).find((change) => change.phase === 'probing');
    assert(jump && near(jump.scale, 0.95), `jumped to ${jump?.scale}`);
    const back = steps(changes).find((change) => change.time > jump.time);
    assert(back && near(back.scale, FLOOR) && back.phase === 'held', `failed jump went to ${back?.scale} (${back?.phase})`);
    assert(locked(state));
    // Held at the floor with clean windows: no strikes, no release, and the
    // held phase does not probe again on its own.
    assert(near(state.renderScale, FLOOR));
    assert.equal(state.cadencePhase, 'held');
});

check('a fill-bound phone whose steps are within the tolerance climbs at most 2 ms above the floor cadence', () => {
    const state = initial();
    // 25.9 ms at the floor, +1.0 ms per step: the band is anchored at the
    // floor, so the climb stops once the cadence is 2 ms slower.
    const linearFill = (s, t, rnd) => 20 + 14 * s.renderScale ** 2 + (rnd() * 2 - 1) * 0.3;
    simulate(state, 60, linearFill, mobile, { seed: 8 });
    assert(locked(state));
    assert(state.renderScale <= 0.75 + 1e-8, `held at ${state.renderScale}`);
    assert(20 + 14 * state.renderScale ** 2 - state.lockedCadenceMs <= GOVERNOR.cadenceToleranceMs + 0.3);
});

check('a reference found in the window that straddles the floor arrival still counts', () => {
    const state = initial();
    const hitchyAbove = (s, t, rnd) => (s.renderScale > 0.75 + 1e-8 ? mix(0.26, 50, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    simulate(state, 60, hitchyAbove, mobile, { seed: 5 });
    assert(locked(state));
    assert(near(state.cadenceRefScale, 0.75, 1e-6), `reference at ${state.cadenceRefScale}`);
    assert(near(state.renderScale, 0.75));
});

check('a transient descent that recovers leaves no stale reference for a later cap', () => {
    const state = initial();
    simulate(state, 60, after(3, flat(1000 / 30), after(15, flat(VSYNC, 0.1), flat(50))), mobile, { seed: 6 });
    assert(locked(state));
    assert(near(state.lockedCadenceMs, 50, 0.5), `locked at ${state.lockedCadenceMs}`);
    assert.equal(state.renderScale, 1);
});

check('start lights and replays may supply the reference but take no decisions; racing frames restart the window', () => {
    const state = initial();
    // A long replay: the floor is reached at ~7.2 s and two whole floor
    // windows (~9.3 s, ~11.5 s) pass while not racing — neither may lock.
    const changes = simulate(state, 60, flat(1000 / 30), mobile, { racing: (t) => t > 12 });
    const restore = steps(changes).find((change) => change.phase === 'probing');
    assert(restore, 'locked once racing');
    assert(restore.time > 14 && restore.time < 15, `locked at ${restore.time}`);
    assert(near(restore.scale, 0.95), 'the reference captured during the replay was used');
    assert(near(state.cadenceRefScale, 0.95, 1e-6), `reference at ${state.cadenceRefScale}`);
    assert(state.renderScale === 1 && locked(state));
});

check('a cadence that improves inside the verification window never sends the scale below the jump', () => {
    const state = initial();
    // Low Power Mode goes off 0.3 s after the jump to 0.95 (~9.3 s): the
    // window is flat at 16.7 — faster, not slower. A strike, no step back;
    // the second strike releases and the classic rule climbs from 0.95.
    const changes = simulate(state, 40, after(9.6, flat(1000 / 30), flat(VSYNC, 0.1)), mobile);
    const jump = steps(changes).find((change) => change.phase === 'probing');
    assert(jump && near(jump.scale, 0.95), `jumped to ${jump?.scale}`);
    const afterJump = steps(changes).filter((change) => change.time > jump.time);
    assert(afterJump.every((change) => change.scale >= 0.95 - 1e-8), `fell to ${Math.min(...afterJump.map((change) => change.scale))}`);
    assert(!locked(state));
    assert(!state.cadenceRestoresDisabled);
    assert.equal(state.renderScale, 1);
});

check('a faster cadence during the replay releases the lock so the classic rules can climb like before', () => {
    const state = initial();
    const knee = (s, t, rnd) => Math.max(33, 24 + 14 * s.renderScale ** 2) + (rnd() * 2 - 1) * 0.3;
    // Held at the knee (0.85); the lap ends at 40 s, the phone leaves Low
    // Power Mode while the replay runs (40–70 s), the next run races from 70.
    const changes = simulate(state, 90, after(40, knee, flat(VSYNC, 0.1)), mobile, { seed: 2, racing: (t) => t < 40 || t > 70 });
    assert(near(steps(changes).filter((change) => change.time < 40).at(-1).scale, 0.85));
    const replayClimb = steps(changes).filter((change) => change.time > 40 && change.time < 70);
    assert(replayClimb.length >= 3, `climbed during the replay: ${replayClimb.length} steps`);
    assert.equal(state.renderScale, 1);
    assert(!locked(state) && !state.cadenceRestoresDisabled);
});

check('a reallocation transient right after a cadence-driven scale change stays out of its window', () => {
    const state = initial();
    let lastScale = 1;
    let since = 99;
    // Every scale change costs eight 120 ms frames (buffer reallocation).
    const realloc = (s, t, rnd) => {
        if (s.renderScale !== lastScale) {
            lastScale = s.renderScale;
            since = 0;
        }
        since++;
        return since <= 8 ? 120 : flat(1000 / 30)(s, t, rnd);
    };
    simulate(state, 40, realloc, mobile, { seed: 3 });
    assert(locked(state));
    assert.equal(state.renderScale, 1);
    assert.equal(state.cadencePhase, 'held');
});

check('a slow window right after a floor lock holds at the floor without reporting a scale change', () => {
    const state = initial();
    // No reference (noisy start), floor lock at ~9.5 s, then the first probe
    // window is noisy again: back to the floor — which is no change at all.
    const stream = (s, t, rnd) => (t < 7.5 || (t > 9.7 && t < 12.3) ? mix(0.3, 100, 1000 / 30)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    const changes = simulate(state, 40, stream, mobile, { seed: 4 });
    assert.equal(state.cadenceRefMs, 0, 'no reference was available');
    assert(locked(state) && near(state.lockedCadenceMs, 1000 / 30, 0.5));
    assert.equal(state.cadencePhase, 'held');
    assert(near(state.renderScale, FLOOR));
    assert(steps(changes).every((change) => change.time < 8), 'the frame() invariant would flag a false scaleChanged');
});

check('a Game whose restores were disabled stays unjudged across a restart and a racing flip', () => {
    const state = initial();
    simulate(state, 45, after(30, flat(1000 / 30), flat(50)), mobile, { seed: 3 });
    assert(state.cadenceRestoresDisabled && !locked(state) && near(state.renderScale, FLOOR));
    resetCadenceForRun(state);
    const changes = simulate(state, 40, flat(50), mobile, { seed: 3, from: 45, racing: (t) => t < 50 || t > 55 });
    assert.equal(steps(changes).length, 0);
    assert(!locked(state) && near(state.renderScale, FLOOR));
});

check('a reference whose jump failed is forgotten on release: the next lock probes from the floor', () => {
    const state = initial();
    let failedAt = Infinity;
    const stream = (s, t, rnd) => {
        if (s.renderScale >= 0.95 - 1e-8 && t > 5) return mix(0.2, 45, 1000 / 30)(s, t, rnd);
        if (s.cadencePhase === 'held' && failedAt === Infinity) failedAt = t;
        if (t > failedAt + 3 && t < failedAt + 9) return mix(0.3, 50, 1000 / 30)(s, t, rnd);
        return flat(1000 / 30)(s, t, rnd);
    };
    const changes = simulate(state, 90, stream, mobile, { seed: 2 });
    assert(failedAt < 15, `the jump failed at ${failedAt}`);
    const secondLock = steps(changes).find((change) => change.time > failedAt + 9 && change.phase === 'probing');
    assert(secondLock && near(secondLock.scale, 0.7), `second lock probed from the floor (${secondLock?.scale})`);
    assert(locked(state) && near(state.renderScale, 0.9), `held at ${state.renderScale}`);
});

check('a descent driven by hitches over a fast median takes no reference and never jumps', () => {
    const state = initial();
    // 60 Hz with 12 % x 100 ms GC stalls: the average is overloaded (26.7 ms),
    // the median (16.7) is not.
    const changes = simulate(state, 60, mix(0.12, 100, VSYNC), mobile, { seed: 3 });
    assert(steps(changes).some((change) => near(change.scale, FLOOR)));
    assert.equal(state.cadenceRefMs, 0, 'a fast median is not a reference');
    assert(steps(changes).every((change) => change.phase !== 'probing'), 'no jump');
    assert(!state.cadenceRestoresDisabled);
});

check('a flat but unloaded floor window is not probed', () => {
    const state = initial();
    // The floor fixed it: 18.5 ms sits in the classic dead band (17.3–20.3),
    // flat, and differs from the 33.3 reference — nothing to lock.
    const fixedByFloor = (s, t, rnd) => (s.renderScale <= FLOOR + 1e-8 ? flat(18.5, 0.2)(s, t, rnd) : flat(1000 / 30)(s, t, rnd));
    simulate(state, 40, fixedByFloor, mobile, { seed: 6 });
    assert(near(state.cadenceRefMs, 1000 / 30, 0.5));
    assert(!locked(state));
    assert(near(state.renderScale, FLOOR));
});

check('a restart keeps an unfinished descent and a proven lock, but starts a fresh window', () => {
    const open = initial();
    simulate(open, 4, flat(1000 / 30), mobile);
    assert.equal(open.cadencePhase, 'descent');
    assert(open.cadenceRefMs > 0);
    resetCadenceForRun(open);
    assert.equal(open.cadencePhase, 'descent');
    assert(open.cadenceRefMs > 0);
    assert.equal(open.cadenceFrames, 0);

    const proven = initial();
    simulate(proven, 20, flat(1000 / 30), mobile);
    assert(locked(proven));
    resetCadenceForRun(proven);
    assert(locked(proven));
    assert.equal(proven.cadenceFrames, 0);
});

// ── Step 7, W1.9: stages never relink mid-run ───────────────────────────────

/** A GPU-bound desktop iGPU: fill scales with pixels, jitter keeps it unlockable. */
const desktopBound = (state, t, rnd) => 18 + 30 * state.renderScale ** 2 + (rnd() * 2 - 1) * 5;

check('Auto: stage 1 lands mid-run, stage 2 is learnt once and the run goes on down to the 0.65 floor', () => {
    const state = initial();
    const changes = simulate(state, 60, desktopBound, automatic, { seed: 11 });
    const live = changes.filter((change) => change.stageChanged);
    const deferred = changes.filter((change) => change.stageDeferred);
    assert.deepEqual(live.map((change) => change.stage), [1]);
    assert.deepEqual(deferred.map((change) => change.learned), [2]);
    assert(near(live[0].scale, GOVERNOR.clarityFloor) && near(deferred[0].scale, GOVERNOR.clarityFloor));
    assert(deferred[0].time - live[0].time >= GOVERNOR.featureDownDelay - 0.05, 'stage 2 waits its own three seconds');
    // After the deferral only the resolution moves, down to the true floor.
    const after = changes.filter((change) => change.time > deferred[0].time);
    assert(after.every((change) => change.scaleChanged && !change.stageChanged && !change.stageDeferred));
    assertClassicDescent(after, { from: GOVERNOR.clarityFloor });
    assert(near(state.renderScale, FLOOR));
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.autoQualityLearned, 2);
    assert.equal(state.autoQualitySlowSeconds, 0);
});

check('a Game constructed at the learnt stage 2 asks for nothing more and descends like before', () => {
    const state = initial({ autoQualityStage: 2, autoQualityLearned: 2 });
    const changes = simulate(state, 40, desktopBound, automatic, { seed: 12 });
    assert(changes.every((change) => !change.stageChanged && !change.stageDeferred));
    assertClassicDescent(steps(changes));
    assert(near(state.renderScale, FLOOR));
    assert.equal(state.autoQualityStage, 2);
});

check('a Game constructed at stage 1 learns stage 2 once, at the clarity floor', () => {
    const state = initial({ autoQualityStage: 1, autoQualityLearned: 1 });
    const changes = simulate(state, 40, desktopBound, automatic, { seed: 13 });
    assert.deepEqual(changes.filter((change) => change.stageChanged), []);
    assert.deepEqual(changes.filter((change) => change.stageDeferred).map((change) => change.scale), [GOVERNOR.clarityFloor]);
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.autoQualityLearned, 2);
});

check('a Game without the learnt field (older wiring) still runs the ladder', () => {
    const state = initial();
    delete state.autoQualityLearned;
    simulate(state, 30, desktopBound, automatic, { seed: 14 });
    assert.equal(state.autoQualityStage, 1);
    assert.equal(state.autoQualityLearned, 2);
});

for (const [name, options] of [['manual', manual], ['mobile', mobile]]) {
    check(`${name} quality never learns a stage and keeps the one it was given`, () => {
        const state = initial({ autoQualityLearned: 2 });
        simulate(state, 40, desktopBound, options, { seed: 15 });
        assert.equal(state.autoQualityStage, 0);
        assert.equal(state.autoQualityLearned, 2);
    });
}

check('the memory is marked dirty on a stage step, the deferral, a held lock and a release, never on a plain frame', () => {
    const marks = [];
    const watch = (state, seconds, generate, options, seed) => {
        const rnd = mulberry32(seed);
        let t = 0;
        while (t < seconds) {
            const ms = generate(state, t, rnd);
            t += ms / 1000;
            const before = { stage: state.autoQualityStage, learned: state.autoQualityLearned, lock: state.lockedCadenceMs, phase: state.cadencePhase };
            frame(state, ms / 1000, options);
            if (state.qualityMemoryDirty) {
                state.qualityMemoryDirty = false;
                marks.push(state.autoQualityStage !== before.stage ? 'stage'
                    : state.autoQualityLearned !== before.learned ? 'learned'
                        : state.lockedCadenceMs === 0 && before.lock > 0 ? 'release'
                            : state.cadencePhase === 'held' && before.phase !== 'held' ? 'held'
                                : 'other');
            }
        }
    };
    const desktop = initial();
    watch(desktop, 30, flat(1000 / 30), automatic, 1);
    assert.deepEqual(marks, ['stage', 'learned', 'held']);
    marks.length = 0;
    // Low Power Mode off: the faster cadence releases the lock.
    watch(desktop, 6, flat(VSYNC), automatic, 2);
    assert.deepEqual(marks, ['release']);
    marks.length = 0;
    watch(initial(), 30, flat(VSYNC), automatic, 3);
    assert.deepEqual(marks, []);
    // A desktop's climb may pass its stored jump (H3); a phone stores none.
    watch(initial({ renderScale: 0.9, scaleCooldown: 0 }), 8, flat(VSYNC), manual, 4);
    assert.deepEqual(marks, ['other', 'other'], 'one per step back to 1.0');
    marks.length = 0;
    watch(initial({ renderScale: 0.9, scaleCooldown: 0 }), 8, flat(VSYNC), mobile, 4);
    assert.deepEqual(marks, []);
});

// ── Step 7, W1.9: the device memory ─────────────────────────────────────────

/** An in-memory localStorage; `fail` makes the named method throw. */
function fakeStorage(fail = null) {
    const data = new Map();
    return {
        data,
        getItem(key) {
            if (fail === 'getItem') throw new Error('SecurityError');
            return data.has(key) ? data.get(key) : null;
        },
        setItem(key, value) {
            if (fail === 'setItem') throw new Error('QuotaExceededError');
            data.set(key, String(value));
        },
    };
}

const DAY = 864e5;
const clock = (days) => () => days * DAY + 3600e3;
const MONZA = { track: { slug: 'monza' }, renderTier: { tier: 'H' }, baseDpr: 1 };
/** A Game-like state on Monza that learnt stage 2 and holds a 30 Hz lock it proved this run, at full scale. */
const learntState = (overrides = {}) => initial({
    ...MONZA,
    autoQualityStage: 1, autoQualityLearned: 2,
    lockedCadenceMs: 1000 / 30, cadencePhase: 'held', renderScale: 1, cadenceRefScale: 0.95,
    ...overrides,
});
const device = { gpu: 'intel', width: 1366, height: 768, dpr: 1 };
/** The stored lock of a scene without its date, or null. */
const lockOf = (memory, scene = 'monza') => {
    const lock = memory.locks[scene];
    return lock ? { ms: lock.ms, scale: lock.scale, ref: lock.ref } : null;
};

/** A Game as Game.js runs it: the governor every frame, the memory saved when it is dirty. */
function playGame(memory, state, seconds, generate, options = mobile, seed = 1) {
    const rnd = mulberry32(seed);
    const changes = [];
    let t = 0;
    let minScale = state.renderScale;
    while (t < seconds) {
        const ms = generate(state, t, rnd);
        t += ms / 1000;
        const result = frame(state, ms / 1000, options);
        if (state.qualityMemoryDirty) {
            memory.save(state);
        }
        minScale = Math.min(minScale, state.renderScale);
        if (result.scaleChanged) {
            changes.push({ time: t, scale: state.renderScale, phase: state.cadencePhase });
        }
    }
    return { changes, minScale };
}

/** A 30 Hz-pinned phone: a frame shows at the next 33.3 ms slot after its work (base + fill·s² ms). */
const pinned30 = (base, fill) => (state, t, rnd) => Math.max(1000 / 30,
    Math.ceil((base + fill * state.renderScale ** 2 + (rnd() * 2 - 1) * 0.6) / (1000 / 30) - 1e-9) * (1000 / 30));
/** RBR-like: holds 33.3 ms at full scale. */
const lightTrack = pinned30(22, 10);
/** Monza-like: 44 ms of work at full scale (two slots), 33.3 ms only at ≤ 0.75. */
const heavyTrack = pinned30(18, 26);

check('the key is the GPU family plus a half-octave bucket of device pixels', () => {
    assert.equal(qualityMemoryKey('intel', 1920, 1080, 1), qualityMemoryKey('intel', 1536, 864, 1.25), 'same device pixels, same bucket');
    assert.equal(qualityMemoryKey('apple', 390, 844, 3), qualityMemoryKey('apple', 844, 390, 3), 'a rotated phone keeps its bucket');
    assert.notEqual(qualityMemoryKey('intel', 1366, 768, 1), qualityMemoryKey('intel', 1920, 1080, 1));
    assert.notEqual(qualityMemoryKey('intel', 1920, 1080, 1), qualityMemoryKey('nvidia', 1920, 1080, 1));
    // No probe family (the page did not pass one) and nonsense sizes still give one stable key.
    assert.equal(qualityMemoryKey(null, NaN, 0, -1), 'null:0');
    assert.equal(qualityMemoryKey(undefined, 1366, 768, 1), 'undefined:40');
});

check('the memory is tagged with GOVERNOR_MEMORY_VERSION, a number bumped by hand (H10), not the build', () => {
    assert(Number.isInteger(GOVERNOR_MEMORY_VERSION) && GOVERNOR_MEMORY_VERSION >= 2, String(GOVERNOR_MEMORY_VERSION));
    const storage = fakeStorage();
    createQualityMemory({ ...device, storage, now: clock(100) }).save(learntState());
    assert.deepEqual(Object.keys(JSON.parse(storage.data.get('padok-game-quality'))), ['v', 'e']);
    assert.equal(JSON.parse(storage.data.get('padok-game-quality')).v, GOVERNOR_MEMORY_VERSION);
});

check('a lock scene is the track, plus a race and rain', () => {
    assert.equal(qualityScene(MONZA), 'monza');
    assert.equal(qualityScene({ ...MONZA, race: {}, weather: 'wet' }), 'monza+race+wet');
    assert.equal(qualityScene({ track: { slug: 'rbr' }, race: null, weather: 'dry' }), 'rbr');
    assert.equal(qualityScene({}), 'undefined', 'no track: still one stable key');
});

check('a learnt stage and a held lock round-trip to the next Game on the same device and version', () => {
    const storage = fakeStorage();
    const first = createQualityMemory({ ...device, storage, now: clock(100) });
    assert.equal(first.stage, 0);
    assert.deepEqual(first.locks, {});
    const state = learntState({ qualityMemoryDirty: true });
    first.save(state);
    assert.equal(state.qualityMemoryDirty, false);
    assert.equal(first.stage, 2);
    const next = createQualityMemory({ ...device, storage, now: clock(102) });
    assert.equal(next.stage, 2);
    assert.deepEqual(lockOf(next), { ms: 1000 / 30, scale: 1, ref: 0.95 });
    // Another GPU or bucket on the same device learns apart; both are kept.
    const other = createQualityMemory({ ...device, gpu: 'nvidia', storage, now: clock(102) });
    assert.equal(other.stage, 0);
    other.save(learntState({ autoQualityLearned: 1, lockedCadenceMs: 0, cadencePhase: 'idle' }));
    assert.equal(createQualityMemory({ ...device, storage, now: clock(102) }).stage, 2);
    assert.equal(createQualityMemory({ ...device, gpu: 'nvidia', storage, now: clock(102) }).stage, 1);
});

check('locks are kept per scene: another track, a race or rain seeds nothing from Monza', () => {
    const storage = fakeStorage();
    createQualityMemory({ ...device, storage, now: clock(100) }).save(learntState());
    const memory = createQualityMemory({ ...device, storage, now: clock(101) });
    for (const scene of [{ track: { slug: 'rbr' } }, { ...MONZA, race: {} }, { ...MONZA, weather: 'wet' }]) {
        const state = initial(scene);
        assert.equal(memory.seed(state), false, qualityScene(scene));
        assert(!locked(state), qualityScene(scene));
    }
    const monza = initial(MONZA);
    assert.equal(memory.seed(monza), false, 'held at 1.0: no scale change to apply');
    assert(locked(monza) && monza.cadencePhase === 'held' && monza.cadenceSeeded);
    // A save on one scene touches that scene's lock only.
    memory.save(learntState({ track: { slug: 'rbr' }, renderScale: 0.8 }));
    memory.save(learntState({ lockedCadenceMs: 0, cadencePhase: 'idle' }));
    const after = createQualityMemory({ ...device, storage, now: clock(101) });
    assert.deepEqual(Object.keys(after.locks), ['rbr']);
    assert.deepEqual(lockOf(after, 'rbr'), { ms: 1000 / 30, scale: 0.8, ref: 0.95 });
});

check('pinned phone on two tracks: each second start opens at its own track\'s lock and never moves', () => {
    const storage = fakeStorage();
    const learnt = {};
    for (const [slug, work, seed] of [['rbr', lightTrack, 31], ['monza', heavyTrack, 32]]) {
        const game = initial({ track: { slug } });
        playGame(createQualityMemory({ ...device, storage, now: clock(100) }), game, 40, work, mobile, seed);
        assert.equal(game.cadencePhase, 'held', slug);
        learnt[slug] = game.renderScale;
    }
    assert(near(learnt.rbr, 1) && near(learnt.monza, 0.75), JSON.stringify(learnt));
    for (const [slug, work, seed] of [['rbr', lightTrack, 33], ['monza', heavyTrack, 34], ['rbr', lightTrack, 35]]) {
        const memory = createQualityMemory({ ...device, storage, now: clock(101) });
        const game = initial({ track: { slug } });
        assert.equal(memory.seed(game), slug === 'monza', `${slug}: the seed moves the scale only below 1.0`);
        resetCadenceForRun(game);
        const { changes, minScale } = playGame(memory, game, 60, work, mobile, seed);
        assert.deepEqual(changes, [], slug);
        assert(near(minScale, learnt[slug]) && near(game.renderScale, learnt[slug]), `${slug}: ${minScale} → ${game.renderScale}`);
        assert.equal(game.cadencePhase, 'held', slug);
        assert.equal(game.cadenceRestoresDisabled, false, slug);
    }
});

/** The lock a pinned phone proves on `work` from a cold start. */
function provenLock(work, seed) {
    const game = initial(MONZA);
    simulate(game, 40, work, mobile, { seed });
    assert.equal(game.cadencePhase, 'held');
    return { ms: game.lockedCadenceMs, scale: game.renderScale, ref: game.cadenceRefScale };
}

check('a seed its scene cannot hold (a cost the key does not see) is released without giving up restores: the run ends where an unseeded one does', () => {
    const fullScale = provenLock(lightTrack, 36);
    assert(near(fullScale.scale, 1));
    const control = initial(MONZA);
    simulate(control, 90, heavyTrack, mobile, { seed: 7 });
    const seeded = initial(MONZA);
    seedCadenceLock(seeded, fullScale);
    resetCadenceForRun(seeded);
    const changes = simulate(seeded, 90, heavyTrack, mobile, { seed: 7 });
    assert(steps(changes).length > 0, 'the stale seed was released');
    assert.equal(seeded.cadenceRestoresDisabled, false);
    assert.equal(seeded.cadenceSeeded, false);
    assert.equal(seeded.cadencePhase, 'held');
    assert(near(seeded.renderScale, control.renderScale) && near(control.renderScale, 0.75), `${seeded.renderScale} vs ${control.renderScale}`);
    // Once a clean window has confirmed the seed, a worse cadence is throttling again: restores stop.
    const confirmed = initial(MONZA);
    seedCadenceLock(confirmed, fullScale);
    simulate(confirmed, 30, after(8, lightTrack, flat(50)), mobile, { seed: 8 });
    assert(!locked(confirmed));
    assert.equal(confirmed.cadenceRestoresDisabled, true);
});

check('dates: a stage lives GOVERNOR.stageDays and a lock GOVERNOR.lockDays from when each was learnt; later saves never extend them', () => {
    assert(GOVERNOR.stageDays < GOVERNOR.lockDays);
    const storage = fakeStorage();
    createQualityMemory({ ...device, storage, now: clock(100) }).save(learntState());
    // Day 102: a Game built at the stage, seeded from the lock, saves for something else.
    const later = createQualityMemory({ ...device, storage, now: clock(102) });
    const game = initial({ ...MONZA, autoQualityStage: 2, autoQualityLearned: 2 });
    later.seed(game);
    later.save(game);
    const at = (day) => createQualityMemory({ ...device, storage, now: clock(day) });
    assert.equal(at(100 + GOVERNOR.stageDays).stage, 2);
    assert.equal(at(101 + GOVERNOR.stageDays).stage, 0, 'the stage expires from the day it was learnt');
    assert.notEqual(lockOf(at(100 + GOVERNOR.lockDays)), null);
    assert.equal(lockOf(at(101 + GOVERNOR.lockDays)), null, 'and the lock from the day it was proven');
    assert.equal(at(99).stage, 0, 'a save dated in the future is ignored');
    assert.equal(lockOf(at(99)), null);
    // Relearnt after expiry, or proven again in a run: dated anew.
    at(110).save(learntState());
    assert.equal(at(110 + GOVERNOR.stageDays).stage, 2);
    assert.notEqual(lockOf(at(110 + GOVERNOR.lockDays)), null);
    // A Game whose own stage is lower (a manual preset) keeps the stored one and its date.
    at(111).save(initial({ ...MONZA, autoQualityLearned: 2 }));
    assert.equal(at(110 + GOVERNOR.stageDays).stage, 2);
    assert.equal(at(111 + GOVERNOR.stageDays).stage, 0);
});

check('a lock still probing keeps the last proven one; no lock at all forgets it; an unconfirmed seed is no proof', () => {
    const storage = fakeStorage();
    const memory = createQualityMemory({ ...device, storage, now: clock(100) });
    memory.save(learntState());
    memory.save(learntState({ cadencePhase: 'probing', lockedCadenceMs: 40, renderScale: 0.7 }));
    assert.deepEqual(lockOf(createQualityMemory({ ...device, storage, now: clock(100) })), { ms: 1000 / 30, scale: 1, ref: 0.95 });
    memory.save(learntState({ cadenceSeeded: true, renderScale: 0.9 }));
    assert.deepEqual(lockOf(createQualityMemory({ ...device, storage, now: clock(100) })), { ms: 1000 / 30, scale: 1, ref: 0.95 });
    memory.save(learntState({ cadencePhase: 'idle', lockedCadenceMs: 0 }));
    const after = createQualityMemory({ ...device, storage, now: clock(100) });
    assert.equal(lockOf(after), null);
    assert.equal(after.stage, 2, 'the stage is kept');
});

check('broken, foreign or missing storage only means nothing is remembered', () => {
    for (const storage of [{}, fakeStorage('getItem'), fakeStorage('setItem')]) {
        const memory = createQualityMemory({ ...device, storage, now: clock(100) });
        assert.equal(memory.stage, 0);
        assert.deepEqual(memory.locks, {});
        assert.doesNotThrow(() => memory.save(learntState()));
        assert.equal(memory.stage, 2, 'this Game still knows what it learnt');
    }
    const key = qualityMemoryKey(device.gpu, device.width, device.height, device.dpr);
    const at = clock(100)();
    const lock = (overrides = {}) => ({ monza: { ms: 33.3, scale: 1, ref: 0.95, t: at, ...overrides } });
    for (const raw of [
        '{not json',
        'null',
        '"text"',
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: null }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: null } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 3, t: at, l: lock({ ms: 1000 }) } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 'x', t: at, l: lock({ scale: 0.5 }) } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 2, t: 'x', l: lock({ t: 'x' }) } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: -1, t: at, l: lock({ ms: 2, ref: 0.3 }) } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 2, l: lock({ t: undefined }) } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 0, t: at, l: [33.3, 1, 0.95] } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 0, t: at, l: { monza: [33.3, 1, 0.95, at] } } } }),
        JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 0, t: at, l: { monza: null } } } }),
    ]) {
        const storage = fakeStorage();
        storage.data.set('padok-game-quality', raw);
        const memory = createQualityMemory({ ...device, storage, now: clock(100) });
        assert.equal(memory.stage, 0, raw);
        assert.deepEqual(memory.locks, {}, raw);
        const state = initial(MONZA);
        assert.equal(memory.seed(state), false, raw);
        assert(!locked(state), raw);
        assert.doesNotThrow(() => memory.save(learntState()), raw);
    }
    const storage = fakeStorage();
    storage.data.set('padok-game-quality', JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 1, t: at, l: lock({ scale: 1.4 }) } } }));
    const partial = createQualityMemory({ ...device, storage, now: clock(100) });
    assert.equal(partial.stage, 1, 'a valid stage survives an invalid lock');
    assert.deepEqual(partial.locks, {});
    storage.data.set('padok-game-quality', JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 7, t: at, l: lock() } } }));
    const lockOnly = createQualityMemory({ ...device, storage, now: clock(100) });
    assert.equal(lockOnly.stage, 0, 'and a valid lock an invalid stage');
    assert.deepEqual(lockOf(lockOnly), { ms: 33.3, scale: 1, ref: 0.95 });
    // The default storage is the page's localStorage; reading it may throw
    // (blocked site data). Faked here: Node 25's own one warns when touched.
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const page = fakeStorage();
    try {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => page });
        createQualityMemory({ ...device, now: clock(100) }).save(learntState());
        assert.equal(createQualityMemory({ ...device, now: clock(100) }).stage, 2, 'the default storage is localStorage');
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError'); } });
        assert.doesNotThrow(() => createQualityMemory({ ...device, now: clock(100) }).save(learntState()));
    } finally {
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete globalThis.localStorage;
        }
    }
});

check('another version starts over and its first save drops the old memory entirely; a deploy without a bump keeps it', () => {
    const storage = fakeStorage();
    createQualityMemory({ ...device, storage, now: clock(100) }).save(learntState());
    createQualityMemory({ ...device, gpu: 'nvidia', storage, now: clock(100) }).save(learntState());
    // Same version (a deploy that did not bump): everything is still there.
    assert.equal(createQualityMemory({ ...device, storage, now: clock(101) }).stage, 2);
    const bumped = createQualityMemory({ ...device, version: GOVERNOR_MEMORY_VERSION + 1, storage, now: clock(101) });
    assert.equal(bumped.stage, 0);
    assert.deepEqual(bumped.locks, {});
    bumped.save(initial());
    const stored = JSON.parse(storage.data.get('padok-game-quality'));
    assert.equal(stored.v, GOVERNOR_MEMORY_VERSION + 1);
    assert.deepEqual(Object.keys(stored.e), [bumped.key]);
});

check('W1.9\'s build-tagged memory ({b: chunk URL}) reads as nothing, and the first save replaces it', () => {
    const storage = fakeStorage();
    const key = qualityMemoryKey(device.gpu, device.width, device.height, device.dpr);
    const at = clock(100)();
    storage.data.set('padok-game-quality', JSON.stringify({
        b: 'https://padok.bg/build/assets/Game-AAAA.js',
        e: { [key]: { s: 2, t: at, l: { monza: { ms: 1000 / 30, scale: 1, ref: 0.95, t: at } } } },
    }));
    const memory = createQualityMemory({ ...device, storage, now: clock(100) });
    assert.equal(memory.stage, 0);
    assert.deepEqual(memory.locks, {});
    memory.save(initial(MONZA));
    const stored = JSON.parse(storage.data.get('padok-game-quality'));
    assert.equal(stored.b, undefined);
    assert.equal(stored.v, GOVERNOR_MEMORY_VERSION);
});

// ── Step 7, W1.9: a pinned second start opens sharp ─────────────────────────

/** Game 1 learns the lock on Monza and saves it as Game does; Game 2 seeds it at start(). */
function secondStart(options, storage = fakeStorage()) {
    const firstGame = initial(MONZA);
    const firstMemory = createQualityMemory({ ...device, storage, now: clock(100) });
    simulate(firstGame, 20, flat(1000 / 30), options);
    assert.equal(firstGame.cadencePhase, 'held');
    assert(firstGame.qualityMemoryDirty);
    firstMemory.save(firstGame);
    const memory = createQualityMemory({ ...device, storage, now: clock(101) });
    const game = initial({ ...MONZA, autoQualityStage: memory.stage, autoQualityLearned: memory.stage });
    const scaleChanged = memory.seed(game);
    resetCadenceForRun(game);
    return { game, memory, scaleChanged };
}

for (const [name, options] of [['mobile', mobile], ['Auto', automatic]]) {
    check(`${name}: a pinned 30 Hz second start opens at scale 1.0 and never moves it`, () => {
        const { game, memory, scaleChanged } = secondStart(options);
        assert.equal(scaleChanged, false);
        assert.equal(game.renderScale, 1);
        // Held, not probing: a hitchy first window strikes, it never steps down.
        assert.equal(game.cadencePhase, 'held');
        assert(near(game.lockedCadenceMs, 1000 / 30, 0.5));
        let minScale = 1;
        const changes = simulate(game, 60, (state, t, rnd) => {
            minScale = Math.min(minScale, state.renderScale);
            return flat(1000 / 30)(state, t, rnd);
        }, options, { seed: 21 });
        assert.equal(minScale, 1, 'the run never dropped below full resolution');
        assert.deepEqual(changes, []);
        assert.equal(game.cadencePhase, 'held');
        assert.equal(game.cadenceSeeded, false, 'confirmed by its first clean window');
        assert.equal(game.autoQualityStage, memory.stage);
        // The unseeded control relearns: blurry within the first seconds.
        const control = initial({ autoQualityStage: memory.stage, autoQualityLearned: memory.stage });
        const controlChanges = simulate(control, 4, flat(1000 / 30), options, { seed: 21 });
        assert(steps(controlChanges).length > 0, 'without the seed the start descends');
    });
}

check('a seeded lock on a phone that is no longer pinned: released within two windows, scale stays 1, memory forgets it', () => {
    const { game, memory } = secondStart(mobile);
    const changes = simulate(game, 10, flat(VSYNC), mobile, { seed: 22 });
    assert(!locked(game));
    assert.deepEqual(steps(changes), []);
    assert.equal(game.renderScale, 1);
    assert(game.qualityMemoryDirty);
    memory.save(game);
    assert.equal(lockOf(memory), null);
});

check('a seeded lock on a phone that is now GPU-bound (heat): released after two windows, then the classic descent, restores kept', () => {
    const { game } = secondStart(mobile);
    const changes = simulate(game, 30, gpuBound, mobile, { seed: 23 });
    assert(!locked(game));
    const scaleChanges = steps(changes);
    assert(scaleChanges.length > 0);
    // The price of a stale seed: two windows at full scale (≤ 58 ms frames
    // here) before the descent, one window of slack against a hitchy start.
    const twoWindows = (2 * GOVERNOR.cadenceWindow * 58) / 1000;
    assert(scaleChanges[0].time < twoWindows + GOVERNOR.downCooldown, `released and descending by ${scaleChanges[0].time}`);
    assertClassicDescent(scaleChanges);
    assert.equal(game.cadenceRestoresDisabled, false, 'an unconfirmed seed is no proof of throttling');
});

check('seedCadenceLock: a floor-held lock reports the scale change; nothing to seed, a live lock or disabled restores are no-ops', () => {
    const floorHeld = initial();
    assert.equal(seedCadenceLock(floorHeld, { ms: 40, scale: FLOOR, ref: FLOOR }), true);
    assert(near(floorHeld.renderScale, FLOOR));
    assert.equal(floorHeld.cadenceWindowScale, floorHeld.renderScale);
    assert.equal(floorHeld.cadenceFrames, 0);
    assert.equal(floorHeld.cadenceSeeded, true);
    for (const [state, lock] of [
        [initial(), null],
        [initial(), undefined],
        [initial({ lockedCadenceMs: 20, cadencePhase: 'probing' }), { ms: 40, scale: FLOOR, ref: FLOOR }],
        [initial({ cadenceRestoresDisabled: true }), { ms: 40, scale: FLOOR, ref: FLOOR }],
    ]) {
        const before = structuredClone(state);
        assert.equal(seedCadenceLock(state, lock), false);
        assert.deepEqual(state, before);
    }
    // A manual quality or DPR change resets the cadence state, and the seed flag with it.
    assert.equal(createCadenceState().cadenceSeeded, false);
});

// ── Step 7 W5.5: the phone ladder ───────────────────────────────────────────

check('the rungs in order: particles, skid marks, overhead shadow, rival LOD; one levers object per Game, written in place', () => {
    const state = initial();
    const levers = state.levers;
    const table = [];
    for (let rung = 0; rung <= 4; rung++) {
        setLadderRung(state, rung);
        assert.equal(state.levers, levers, 'the same object');
        table.push([state.ladderRung, levers.particleDensity, levers.skidDensity, levers.overheadShadow, levers.rivalLodBias]);
    }
    assert.deepEqual(table, [
        [0, 1, 1, true, 1],
        [1, 0.5, 1, true, 1],
        [2, 0.5, 0.5, true, 1],
        [3, 0.5, 0.5, false, 1],
        [4, 0.5, 0.5, false, 0.5],
    ]);
    assert.notEqual(createLadderState().levers, createLadderState().levers, 'one per Game');
});

check('a phone that recovers climbs back in reverse: the levers, then the pixels above the floor, one change per upCooldown', () => {
    const state = ladderDown(4);
    const changes = drive(state, 60, 1 / 60, ladderPhone);
    assert.deepEqual(changes.map((change) => (change.leversChanged ? `rung ${change.rung}` : change.scale.toFixed(2))), [
        'rung 3', 'rung 2', 'rung 1', 'rung 0', '0.70', '0.75', '0.80', '0.85', '0.90', '0.95', '1.00',
    ]);
    for (let i = 1; i < changes.length; i++) {
        assert(changes[i].time - changes[i - 1].time >= GOVERNOR.upCooldown - 0.02, `${(changes[i].time - changes[i - 1].time).toFixed(3)} s`);
    }
    assert.deepEqual(state.levers, createLadderState().levers);
});

/** A phone whose levers save `savings(rung)` ms at the floor: fill 40·s², ±3 ms (spread, never flat). */
const leverBound = (savings) => (state, t, rnd) => 12 + 40 * state.renderScale ** 2 - savings(state.ladderRung) + (rnd() * 2 - 1) * 3;

check('no flapping: a ladder that settles holds its rung; a lever that swings the frame across the dead band is held to the rate limits', () => {
    const settles = initial();
    const changes = simulate(settles, 90, leverBound((rung) => (rung >= 2 ? 10.1 : rung >= 1 ? 4 : 0)), ladderPhone, { seed: 41 });
    assert.deepEqual(changes.filter((change) => change.leversChanged).map((change) => change.rung), [1, 2]);
    assert(near(settles.renderScale, FLOOR) && settles.ladderRung === 2);
    const swings = initial();
    const swinging = simulate(swings, 90, leverBound((rung) => (rung >= 1 ? 12 : 0)), ladderPhone, { seed: 42 }).filter((change) => change.leversChanged);
    assert(swinging.length > 2, `the swing is real (${swinging.length} rung changes)`);
    for (let i = 1; i < swinging.length; i++) {
        const gap = swinging[i].time - swinging[i - 1].time;
        const limit = swinging[i].rung > swinging[i - 1].rung ? GOVERNOR.featureDownDelay : GOVERNOR.upCooldown;
        assert(gap >= limit - 0.05, `rung ${swinging[i - 1].rung} → ${swinging[i].rung} after ${gap.toFixed(2)} s`);
    }
    assert(swinging.every((change) => change.rung <= 1), 'it never runs deeper than the lever that settles it');
    assert(near(swings.renderScale, FLOOR));
});

check('a phone just short of 60 fps at the floor does not hunt: its levers go down, then nothing moves; cooled, it climbs all the way back', () => {
    const state = initial();
    let cooled = 1;
    const generate = pipelined((s) => cooled * 53.25 * s * s, 1); // 22.5 ms at the floor
    const changes = simulate(state, 240, generate, ladderPhone, { seed: 17 });
    assert.deepEqual(changes.filter((change) => change.time > 60), [], 'nothing moves after the first minute');
    assert(state.ladderRung === 4 && near(state.renderScale, FLOOR), `rung ${state.ladderRung} at ${state.renderScale.toFixed(2)}`);
    cooled = 0.25; // 13.3 ms at full scale
    simulate(state, 120, generate, ladderPhone, { seed: 18, from: 240 });
    assert(state.renderScale === 1 && state.ladderRung === 0, `${state.renderScale.toFixed(2)}, rung ${state.ladderRung}`);
});

/** When the ladder came to its bottom. */
const bottomTime = (changes) => changes.find((change) => change.leversChanged && change.rung === 4).time;

check('a phone whose display rounds its frames is offered the lite look at the ladder\'s bottom while its average is under 30 fps', () => {
    for (const [name, generate] of [
        ['33 and 50 ms mixed', quantisedSpread((s) => 11.9 + 50 * s * s, 3)], // 33 ms of work at the floor
        ['50 and 67 ms mixed', quantisedSpread((s) => 20 + 70 * s * s, 3)], // 49.6 ms
        ['a queue of frames', pipelined((s) => 12 + 71 * s * s, 2)], // 42 ms
    ]) {
        const state = initial();
        const changes = simulate(state, 120, generate, ladderPhone, { seed: 5 });
        const offers = changes.filter((change) => change.offerLite);
        assert.equal(offers.length, 1, name);
        const after = offers[0].time - bottomTime(changes);
        assert(Math.abs(after - GOVERNOR.offerSeconds) <= 1, `${name}: offered ${after.toFixed(1)} s after the bottom`);
        assert(steps(changes).every((change) => change.scale >= FLOOR - 1e-8), `${name}: never under the floor`);
    }
});

check('leaving the ladder\'s tier (the rescue look) puts every lever back, from every rung, and moves no pixel', () => {
    for (const rung of [1, 2, 3, 4]) {
        const state = ladderDown(rung);
        const left = frame(state, 1 / 30, mobile);
        assert(left.leversChanged && !left.scaleChanged, `rung ${rung}`);
        assert.deepEqual(state.levers, createLadderState().levers);
        assert(state.ladderRung === 0 && near(state.renderScale, FLOOR));
    }
});

/** Heavier than the ladder can help: about 45 ms at the bottom (below 30 fps), spread. */
const tooHeavy = (state, t, rnd) => 28 + 40 * state.renderScale ** 2 + (rnd() * 2 - 1) * 6;

check('the offer: ≈ 20 s of racing below 30 fps at the ladder\'s bottom, once per Game; silent without liteOffer, and nothing else differs', () => {
    const state = initial();
    const changes = simulate(state, 120, tooHeavy, ladderPhone, { seed: 51 });
    const bottomAt = bottomTime(changes);
    assert(state.ladderRung === 4 && near(state.renderScale, FLOOR));
    const offers = changes.filter((change) => change.offerLite);
    assert.equal(offers.length, 1, 'once');
    const after = offers[0].time - bottomAt;
    assert(Math.abs(after - GOVERNOR.offerSeconds) <= 1, `offered ${after.toFixed(2)} s after the bottom`);
    assert.equal(state.offerLite, true);
    const silent = initial();
    const quiet = simulate(silent, 120, tooHeavy, { ...ladderPhone, liteOffer: false }, { seed: 51 });
    assert(quiet.every((change) => !change.offerLite) && silent.offerLite === false);
    const sequence = (list) => list.filter((change) => !change.offerLite).map((change) => `${change.time.toFixed(4)} ${change.scale.toFixed(2)} ${change.rung}`);
    assert.deepEqual(sequence(quiet), sequence(changes));
});

check('the offer counts racing time only: the start lights and a replay pause it', () => {
    const bottomAt = bottomTime(simulate(initial(), 120, tooHeavy, ladderPhone, { seed: 51 }));
    const paused = initial();
    const changes = simulate(paused, 120, tooHeavy, ladderPhone, { seed: 51, racing: (t) => !(t > bottomAt + 5 && t < bottomAt + 15) });
    const offer = changes.find((change) => change.offerLite);
    const after = offer.time - bottomAt;
    assert(Math.abs(after - GOVERNOR.offerSeconds - 10) <= 1, `offered ${after.toFixed(2)} s after the bottom, 10 s of it not racing`);
});

check('a phone pinned to 30 Hz while the ladder is down (Low Power Mode) gets its pixels back from every rung, keeps its levers and is not offered the lite look', () => {
    for (const rung of [1, 2, 3, 4]) {
        for (const [name, overrides, firstBy] of [
            ['no reference', {}, 4.6],
            ['a reference from higher up', { cadenceRefMs: 1000 / 30, cadenceRefScale: 0.95 }, 2.2],
            ['a reference of another cadence', { cadenceRefMs: 50, cadenceRefScale: 0.95 }, 4.6],
            ['a cadence reset before (a changed preset)', { cadencePhase: 'idle' }, 4.6],
        ]) {
            const label = `rung ${rung}, ${name}`;
            const state = ladderDown(rung, { frameAvgMs: 45, ...overrides });
            if (rung === 4) {
                state.ladderSeconds = GOVERNOR.offerSeconds - 1; // slow until now: the offer was a second away
            }
            const changes = simulate(state, 60, flat(1000 / 30), ladderPhone, { seed: 52 });
            assert(steps(changes)[0].time < firstBy, `${label}: the first pixels after ${steps(changes)[0].time.toFixed(2)} s`);
            assert(steps(changes).every((change, i, all) => change.scale > (i > 0 ? all[i - 1].scale : FLOOR)), `${label}: only upwards`);
            assert(state.renderScale === 1 && state.cadencePhase === 'held' && near(state.lockedCadenceMs, 1000 / 30, 0.5), `${label}: sharp and locked`);
            assert(changes.every((change) => !change.leversChanged && !change.offerLite) && state.ladderRung === rung && !state.offerLite, `${label}: the levers wait, no offer`);
        }
    }
});

/** A phone at the ladder's bottom that has lost its restores: a proven lock was released by a clearly worse cadence (heat), so none is taken again. */
const bottomAfterHeat = () => ladderDown(4, { cadencePhase: 'idle', cadenceRestoresDisabled: true, frameAvgMs: 45 });

check('pinned to 30 Hz with restores disabled, no lock holds the phone: the frames it drops now and then never add up to the offer', () => {
    for (const [share, slowMs] of [[0, 50], [0.05, 50], [0.1, 50], [0.05, 200 / 3]]) {
        for (const seed of [1, 2, 3]) {
            const changes = simulate(bottomAfterHeat(), 300, mix(share, slowMs, 1000 / 30), ladderPhone, { seed });
            assert.deepEqual(changes, [], `${share * 100} % of the frames at ${slowMs.toFixed(0)} ms, seed ${seed}`);
        }
    }
});

check('a steady 30 fps takes its own time off the way to the offer and no more; a steady 20 fps takes none', () => {
    /** Laps of 20 s: `slow` seconds at 45 ms, spread, the rest at a flat 30 Hz. */
    const lap = (slow) => (state, t, rnd) => (t % 20 < slow ? tooHeavy(state, t, rnd) : 1000 / 30);
    const offered = (generate) => simulate(bottomAfterHeat(), 300, generate, ladderPhone, { seed: 53 }).find((change) => change.offerLite)?.time ?? null;
    const mostlySlow = offered(lap(12));
    assert(mostlySlow > 40 && mostlySlow < 60, `under 30 fps for 12 s of 20: offered after ${mostlySlow} s`);
    assert.equal(offered(lap(8)), null, 'for 8 s of 20: never');
    const steady20 = offered(flat(50));
    assert(Math.abs(steady20 - GOVERNOR.offerSeconds) <= 1, `a flat 20 fps: offered after ${steady20} s`);
    const later = offered(after(60, flat(1000 / 30), flat(50))) - 60;
    assert(Math.abs(later - GOVERNOR.offerSeconds) <= 1, `a minute at 30 fps before it is no debt: offered after ${later} s`);
});

/** A phone that heats up: 50 ms at full scale, about 33 at the floor, spread. */
const hot = (state, t, rnd) => 20 + 30 * state.renderScale ** 2 + (rnd() * 2 - 1) * 6;
/** Fast again: 10–16 ms, spread (never a cadence). */
const cool = (state, t, rnd) => 13 + (rnd() * 2 - 1) * 3;

check('the ladder at its bottom, then Low Power Mode for 25 s, the old load again and at last a cooler phone: the lock gives the pixels back, its release walks down again, and fast frames climb all the way', () => {
    const state = initial();
    let pinnedFrom = -1;
    const stream = (s, t, rnd) => {
        if (pinnedFrom < 0 && s.ladderRung === 4) {
            pinnedFrom = t;
        }
        if (pinnedFrom < 0) {
            return gpuBound(s, t, rnd);
        }
        if (t < pinnedFrom + 25) {
            return flat(1000 / 30)(s, t, rnd);
        }
        return t < pinnedFrom + 55 ? gpuBound(s, t, rnd) : cool(s, t, rnd);
    };
    const changes = simulate(state, 160, stream, ladderPhone, { seed: 71 });
    const pinned = changes.filter((change) => change.time > pinnedFrom + 0.1 && change.time < pinnedFrom + 25);
    assert.equal(pinned.at(-1).scale, 1, 'sharp while it is pinned');
    assert(pinned.every((change) => !change.leversChanged), 'the levers wait while the lock holds');
    const again = changes.filter((change) => change.time > pinnedFrom + 25 && change.time < pinnedFrom + 55);
    assert(near(again.at(-1).scale, FLOOR) && again.every((change) => !change.leversChanged), 'back at the floor, every lever still down');
    assert(state.renderScale === 1 && state.ladderRung === 0, `${state.renderScale.toFixed(2)}, rung ${state.ladderRung}`);
    assert.deepEqual(state.levers, createLadderState().levers);
    assert(changes.every((change) => !change.offerLite), '29 ms and 30 Hz are no offer');
});

check('a thermal release (a proven 30 Hz lock, then a clearly worse cadence) still walks the ladder in the same run: the step onto the floor starts a judged window', () => {
    const state = initial();
    const changes = simulate(state, 90, after(30, flat(1000 / 30), hot), ladderPhone, { seed: 72 });
    assert(state.cadenceRestoresDisabled, 'a worse cadence released the lock');
    const rungs = changes.filter((change) => change.leversChanged);
    assert.deepEqual(rungs.map((change) => change.rung), [1, 2, 3, 4]);
    assert(rungs[0].time > 30, 'no lever while the lock held');
    assert(near(state.renderScale, FLOOR) && !locked(state));
});

check('a cadence reset at the floor (Game.setQuality), with the window restart Game makes after it, lets the ladder walk on in the same run', () => {
    const state = initial();
    let t = 0;
    while (state.ladderRung < 2 && t < 60) {
        simulate(state, 1, gpuBound, ladderPhone, { seed: 73 + t, from: t });
        t += 1;
    }
    assert(state.ladderRung === 2 && near(state.renderScale, FLOOR), `rung ${state.ladderRung} at ${state.renderScale}`);
    // A manual quality or a DPR change: a fresh cadence state, and its
    // window restarted at the scale the Game renders at (W5 INT's wiring).
    Object.assign(state, createCadenceState());
    restartCadenceWindow(state);
    const changes = simulate(state, 20, gpuBound, ladderPhone, { seed: 80, from: t });
    assert.deepEqual(changes.filter((change) => change.leversChanged).map((change) => change.rung), [3, 4]);
});

// ── Step 7 H3: one estimated jump in the first window ───────────────────────

/** H3's 1920 desktop in miniature: 8 + fill·s² ms (24 at full scale), spread by an alternating ±2.5 ms (never a cadence). */
const h3Desktop = (fill = 16) => {
    let i = 0;
    return (state) => 8 + fill * state.renderScale ** 2 + (i++ & 1 ? 2.5 : -2.5);
};
/** Game.start(): the cooldown and a fresh window. */
const start = (state) => {
    state.scaleCooldown = GOVERNOR.downCooldown;
    resetCadenceForRun(state);
};

for (const [name, options] of [['manual', manual], ['Auto', automatic]]) {
    check(`${name}: a fresh desktop takes one jump after its first window where the classic rules walk three steps`, () => {
        const walk = steps(simulate(initial(), 30, h3Desktop(), options));
        assert.deepEqual(walk.map((change) => change.scale.toFixed(2)), ['0.95', '0.90', '0.85']);
        const fresh = initial({ jumpPending: true });
        const changes = simulate(fresh, 30, h3Desktop(), options);
        assert.equal(changes.length, 1, changes.map((change) => change.scale).join(' → '));
        assert(near(changes[0].scale, 0.85, 1e-6), `jumped to ${changes[0].scale}`);
        assert(changes[0].time < GOVERNOR.cadenceWindow * 0.0265, `jumped at ${changes[0].time.toFixed(2)} s`);
        assert.equal(fresh.jumpPending, false);
        assert(fresh.jumpProven && fresh.qualityMemoryDirty, 'measured in the race: for the memory to keep');
    });
}

check('H3 before „Карай“: the demo\'s one jump is for this Game alone; the race\'s first whole window, which asks for no step at it, makes it the one to remember', () => {
    const generate = h3Desktop();
    const state = initial({ jumpPending: true });
    const warm = simulate(state, 10, generate, demo);
    assert.equal(warm.length, 1);
    assert(warm[0].scaleChanged && near(state.renderScale, 0.85, 1e-6));
    assert(state.jumpPending && !state.jumpProven && !state.qualityMemoryDirty, 'nothing to remember yet');
    start(state);
    for (let i = 1; i <= GOVERNOR.cadenceWindow; i++) {
        assert(!state.jumpProven, `proven after ${i - 1} racing frames`);
        const result = frame(state, generate(state) / 1000, manual);
        assert(!result.scaleChanged, 'the race holds it');
    }
    assert(state.jumpProven && state.qualityMemoryDirty && !state.jumpPending, 'proven by the race\'s first window');
    assert.deepEqual(simulate(state, 30, generate, manual, { from: 12 }), [], 'and nothing moves after it');
});

check('H3: a race lighter than the demo does not confirm its jump: nothing is stored and the classic climb gives the pixels back', () => {
    const state = initial({ jumpPending: true });
    simulate(state, 3, h3Desktop(), demo);
    assert(near(state.renderScale, 0.85, 1e-6));
    start(state);
    const changes = simulate(state, 30, h3Desktop(8), manual, { from: 3 });
    assert.deepEqual(changes.map((change) => change.scale.toFixed(2)), ['0.90', '0.95', '1.00']);
    assert(!state.jumpPending && !state.jumpProven);
});

check('H3: a race heavier than the demo takes its own jump in its first window, and that one is stored', () => {
    const state = initial({ jumpPending: true });
    simulate(state, 3, h3Desktop(), demo);
    start(state);
    const changes = simulate(state, 30, h3Desktop(21), manual, { from: 3 });
    assert.deepEqual(changes.map((change) => change.scale.toFixed(2)), ['0.75'], 'one jump, not a walk');
    assert(changes[0].time - 3 < GOVERNOR.cadenceWindow * 0.0265, `jumped ${(changes[0].time - 3).toFixed(2)} s into the race`);
    assert(state.jumpProven && !state.jumpPending);
});

check('H3: a demo its jump does not relieve (a fixed cost) takes no second one; the race decides the rest', () => {
    let i = 0;
    const fixedCost = (state) => 24 + 4 * state.renderScale ** 2 + (i++ & 1 ? 2.5 : -2.5);
    const state = initial({ jumpPending: true });
    assert.deepEqual(simulate(state, 20, fixedCost, demo).map((change) => change.scale.toFixed(2)), ['0.80']);
    start(state);
    assert.deepEqual(simulate(state, 30, fixedCost, manual, { from: 20 }).map((change) => change.scale.toFixed(2)), ['0.65']);
    assert(state.jumpProven);
});

check('H3: a warm-up that asks for no jump (a light attract demo) leaves the one decision to the race, whose first window jumps once', () => {
    const state = initial({ jumpPending: true });
    assert.deepEqual(simulate(state, 6, flat(15, 2.5), demo), []);
    assert.equal(state.jumpPending, true, 'still pending after several light warm-up windows');
    start(state);
    const changes = simulate(state, 30, h3Desktop(), manual, { from: 6 });
    assert.equal(changes.length, 1, changes.map((change) => change.scale).join(' → '));
    assert(near(changes[0].scale, 0.85, 1e-6), `jumped to ${changes[0].scale}`);
    assert(changes[0].time - 6 < GOVERNOR.cadenceWindow * 0.0265, `jumped ${(changes[0].time - 6).toFixed(2)} s into the race`);
    assert(!state.jumpPending && state.jumpProven);
});

check('H3: a burst of slow frames as the first window closes (a link, a decode) is not the load: no deep jump', () => {
    for (const [slowMs, count, lowest] of [[1000 / 30, 12, 0.95], [50, 10, 0.9], [50, 14, 0.85]]) {
        const state = initial({ jumpPending: true });
        start(state);
        let i = 0;
        const burst = () => (i++ < GOVERNOR.cadenceWindow && i > GOVERNOR.cadenceWindow - count ? slowMs : VSYNC);
        const scales = steps(simulate(state, 30, burst, manual)).map((change) => change.scale);
        assert(Math.min(1, ...scales) >= lowest - 1e-6, `${count} frames of ${slowMs.toFixed(0)} ms: ${scales.map((scale) => scale.toFixed(2)).join(' → ')}`);
        assert.equal(state.renderScale, 1);
    }
});

check('H3 never on a phone: the steps, the reference and the lock stay W1.9\'s', () => {
    for (const generate of [gpuBound, flat(1000 / 30)]) {
        const expected = simulate(initial(), 30, generate, ladderPhone, { seed: 63 });
        assert.deepEqual(simulate(initial({ jumpPending: true }), 30, generate, ladderPhone, { seed: 63 }), expected);
    }
});

check('H3 never on a flat cadence: a 30 Hz-pinned desktop waits one window, then takes W1.9\'s steps and lock; a demo\'s jump before it is not stored', () => {
    const state = initial({ jumpPending: true });
    const changes = steps(simulate(state, 40, flat(1000 / 30), automatic, { seed: 64 }));
    assert(!state.jumpPending && !state.jumpProven);
    assert(changes[0].time >= GOVERNOR.cadenceWindow * (1000 / 30 - 0.3) / 1000, `first step at ${changes[0].time.toFixed(2)} s`);
    assertClassicDescent(changes.slice(0, changes.findIndex((change, i) => i > 0 && change.scale > changes[i - 1].scale)));
    assert.equal(state.cadencePhase, 'held');
    assert.equal(state.renderScale, 1);
    const demoed = initial({ jumpPending: true });
    simulate(demoed, 3, h3Desktop(), demo);
    assert(near(demoed.renderScale, 0.85, 1e-6));
    start(demoed);
    simulate(demoed, 40, flat(1000 / 30), manual, { seed: 65, from: 3 });
    assert(!demoed.jumpPending && !demoed.jumpProven, 'a flat race confirms nothing');
    assert(locked(demoed) && demoed.renderScale === 1, 'and the lock gives the pixels back');
});

check('H3: a lock seeded at the start wins over a pending jump: the first window spends the decision without one, and the classic steps follow the lock\'s release', () => {
    const control = steps(simulate(initial({ jumpPending: true }), 10, h3Desktop(), manual));
    assert.deepEqual(control.map((change) => change.scale.toFixed(2)), ['0.85'], 'without the lock: the jump');
    const state = initial({ jumpPending: true });
    seedCadenceLock(state, { ms: 1000 / 30, scale: 1, ref: 0.95 });
    const changes = steps(simulate(state, 30, h3Desktop(), manual));
    assert(!state.jumpPending && !state.jumpProven, 'the decision is spent, nothing to store');
    assert.deepEqual(changes.map((change) => change.scale.toFixed(2)), ['0.95', '0.90', '0.85'], 'never a jump');
    assert(changes[0].time > 2 * GOVERNOR.cadenceWindow * 0.021, `first step at ${changes[0].time.toFixed(2)} s, after the lock's two windows`);
    assert(!locked(state) && !state.cadenceRestoresDisabled);
    // Nor is the scale of a seeded lock, held in the band after a faster cadence, taken for a jump.
    const below = initial({ jumpPending: true });
    seedCadenceLock(below, { ms: 1000 / 30, scale: 0.85, ref: 0.85 });
    simulate(below, 2, h3Desktop(), manual);
    assert(!below.jumpPending && !below.jumpProven);
});

/** The scale a new desktop Game on `track` opens at on `day`, or null when it has to measure one. */
const storedJump = (storage, day, track = 'monza') => {
    const game = initial({ ...MONZA, track: { slug: track } });
    createQualityMemory({ ...device, storage, now: clock(day) }).seedJump(game);
    assert.equal(game.jumpPending, game.renderScale === 1, 'a stored jump, or the decision is open');
    return game.jumpPending ? null : game.renderScale;
};

check('the H3 jump is kept per track for GOVERNOR.stageDays and seeded before the first allocation: a returning desktop makes no step at all', () => {
    const storage = fakeStorage();
    const first = createQualityMemory({ ...device, storage, now: clock(100) });
    const game = initial(MONZA);
    first.seedJump(game);
    assert(game.jumpPending && game.renderScale === 1, 'nothing stored: the first window measures');
    playGame(first, game, 10, h3Desktop(), manual);
    assert(near(game.renderScale, 0.85, 1e-6));
    assert.equal(game.jumpProven, false, 'saved');
    const next = createQualityMemory({ ...device, storage, now: clock(102) });
    const second = initial(MONZA);
    next.seedJump(second);
    assert(!second.jumpPending && near(second.renderScale, 0.85, 1e-6));
    assert.deepEqual(playGame(next, second, 30, h3Desktop(), manual).changes, [], 'no step');
    assert.equal(storedJump(storage, 102, 'rbr'), null, 'another track measures its own');
    // Kept from the day it was measured; later saves never extend it.
    next.save(second);
    assert.notEqual(storedJump(storage, 100 + GOVERNOR.stageDays), null);
    assert.equal(storedJump(storage, 101 + GOVERNOR.stageDays), null);
    // A lock proven at full scale on the track is past it: the jump goes.
    next.save(learntState());
    assert.equal(storedJump(storage, 102), null);
});

check('the H3 jump belongs to one preset, its render tier and its pixel ratio: what Ultra needed opens nothing lighter, a lighter run does not forget it, and the preset chosen before the start asks anew', () => {
    const storage = fakeStorage();
    const open = (tier, baseDpr) => {
        const game = initial({ ...MONZA, renderTier: { tier }, baseDpr });
        const memory = createQualityMemory({ ...device, storage, now: clock(100) });
        memory.seedJump(game);
        return [memory, game];
    };
    playGame(...open('U', 2), 10, h3Desktop(), manual);
    for (const [tier, dpr] of [['M', 2], ['U', 1.5]]) {
        const [memory, lighter] = open(tier, dpr);
        assert(lighter.jumpPending && lighter.renderScale === 1, `${tier} at DPR ${dpr} measures its own`);
        assert.deepEqual(playGame(memory, lighter, 30, flat(15, 2.5), manual).changes, [], 'no step');
        memory.save(lighter);
    }
    const [memory, game] = open('U', 2);
    assert(!game.jumpPending && near(game.renderScale, 0.85, 1e-6), 'Ultra\'s is still there');
    // Game.setQuality before the start: the same Game asks again, for the new preset and for the old one.
    Object.assign(game, { renderTier: { tier: 'M' }, baseDpr: 1.5 });
    memory.seedJump(game);
    assert(game.jumpPending && game.renderScale === 1, 'open again');
    Object.assign(game, { renderTier: { tier: 'U' }, baseDpr: 2 });
    memory.seedJump(game);
    assert(!game.jumpPending && near(game.renderScale, 0.85, 1e-6), 'and back');
});

check('a demo\'s jump reaches the memory through the race only: a Game left before the race\'s first whole window stores nothing', () => {
    const storage = fakeStorage();
    const generate = h3Desktop();
    const memory = createQualityMemory({ ...device, storage, now: clock(100) });
    const game = initial(MONZA);
    memory.seedJump(game);
    playGame(memory, game, 5, generate, demo);
    assert(near(game.renderScale, 0.85, 1e-6));
    start(game);
    playGame(memory, game, 1, generate, manual);
    assert.equal(storedJump(storage, 100), null, 'left after a second of racing');
    playGame(memory, game, 1, generate, manual);
    assert(near(storedJump(storage, 100), 0.85, 1e-6));
});

check('a stored jump that was too low is forgotten once the run climbs more than a step past it; one step (a device hunting across a refresh) keeps it', () => {
    for (const [scale, climbed, kept] of [[0.7, ['0.75', '0.80'], false], [0.75, ['0.80'], true]]) {
        const storage = fakeStorage();
        createQualityMemory({ ...device, storage, now: clock(100) }).save(initial({ ...MONZA, renderScale: scale, frameAvgMs: 19, jumpProven: true }));
        assert(near(storedJump(storage, 100), scale));
        const memory = createQualityMemory({ ...device, storage, now: clock(100) });
        const game = initial(MONZA);
        memory.seedJump(game);
        const { changes } = playGame(memory, game, 20, h3Desktop(), manual);
        assert.deepEqual(changes.map((change) => change.scale.toFixed(2)), climbed);
        assert.equal(storedJump(storage, 100) !== null, kept, `${scale} after a climb to ${climbed.at(-1)}`);
    }
});

check('a stored jump with a scale, a time or a date out of range, undated, from the future or malformed is ignored', () => {
    const key = qualityMemoryKey(device.gpu, device.width, device.height, device.dpr);
    const at = clock(100)();
    const whole = { ms: 24, scale: 0.85, ref: 1, t: at };
    const store = (jump) => {
        const storage = fakeStorage();
        storage.data.set('padok-game-quality', JSON.stringify({ v: GOVERNOR_MEMORY_VERSION, e: { [key]: { s: 1, t: at, l: {}, j: { 'monza@H1': jump } } } }));
        return storage;
    };
    assert.equal(storedJump(store(whole), 100), 0.85, 'a whole record reads');
    for (const jump of [
        { ...whole, scale: 0.5 }, { ...whole, scale: 1.2 }, { ...whole, scale: 'x' }, { ...whole, ms: 900 }, { ...whole, ref: 0.3 },
        { ...whole, t: undefined }, { ...whole, t: clock(101)() }, null, [24, 0.8, 1, at],
    ]) {
        assert.equal(storedJump(store(jump), 100), null, JSON.stringify(jump));
        assert.equal(createQualityMemory({ ...device, storage: store(jump), now: clock(100) }).stage, 1, 'the rest of the entry still reads');
    }
});

// ── Step 7 W5: the diagnostic force (EVIDENCE's one-line edit) ──────────────

const GOVERNOR_SOURCE = readFileSync(new URL('../../resources/js/game/qualityGovernor.js', import.meta.url), 'utf8');
const DIAG_LINE = 'export const GOVERNOR_DIAG_FORCE = null;';
/** The governor a diag build ships: this module with its one line edited. */
const forcedGovernor = (force) => import(`data:text/javascript,${encodeURIComponent(GOVERNOR_SOURCE.replace(DIAG_LINE, `export const GOVERNOR_DIAG_FORCE = '${force}';`))}`);
const forced = {};
for (const force of ['rung1', 'rung2', 'rung3', 'rung4', 'h3-steps', 'h3-jump']) {
    forced[force] = await forcedGovernor(force);
}

check('the diag force is off in the shipped module, on one line, and forceLadder then does nothing', () => {
    assert.equal(GOVERNOR_DIAG_FORCE, null);
    assert.equal(GOVERNOR_SOURCE.split(DIAG_LINE).length, 2);
    for (const ladder of [true, false]) {
        const state = initial();
        assert.equal(forceLadder(state, ladder), false);
        assert(state.ladderRung === 0 && state.renderScale === 1);
    }
});

check('a rung force puts the ladder\'s tier on its rung at construction and the governor then holds; elsewhere it is a no-op', () => {
    for (const [force, rung] of Object.entries({ rung1: 1, rung2: 2, rung3: 3, rung4: 4 })) {
        const governor = forced[force];
        assert.equal(governor.GOVERNOR_DIAG_FORCE, force);
        const state = initial();
        assert.equal(governor.forceLadder(state, true), true, force);
        const table = initial();
        setLadderRung(table, rung);
        assert.deepEqual([state.ladderRung, state.levers], [rung, table.levers], force);
        assert(near(state.renderScale, FLOOR), force);
        for (const ms of [60, 10]) {
            for (let i = 0; i < 3000; i++) {
                const result = governor.advanceQualityGovernor(state, ms / 1000, ladderPhone);
                assert(!result.scaleChanged && !result.stageChanged && !result.leversChanged && !result.offerLite, force);
            }
        }
        assert(state.ladderRung === rung && near(state.renderScale, FLOOR), `${force} held`);
        const desktop = initial();
        assert.equal(governor.forceLadder(desktop, false), false);
        assert(desktop.ladderRung === 0 && desktop.renderScale === 1);
    }
});

check('the H3 forces replay today\'s steps or the one jump at fixed frames from „Карай“ on a desktop; phones hold', () => {
    const schedule = (governor, options) => {
        const state = initial();
        const changes = [];
        for (let call = 1; call <= 600; call++) {
            const scale = state.renderScale;
            const result = governor.advanceQualityGovernor(state, 1 / 60, options);
            assert.equal(result.scaleChanged, state.renderScale !== scale);
            if (result.scaleChanged) {
                changes.push(`${call}:${state.renderScale}`);
            }
        }
        return changes;
    };
    assert.deepEqual(schedule(forced['h3-steps'], manual), ['120:0.95', '180:0.9', '240:0.85', '300:0.8']);
    assert.deepEqual(schedule(forced['h3-jump'], manual), ['120:0.8']);
    assert.deepEqual(schedule(forced['h3-jump'], automatic), ['120:0.8']);
    for (const force of ['h3-steps', 'h3-jump']) {
        assert.deepEqual(schedule(forced[force], ladderPhone), [], `${force} on a phone`);
        // A preset chosen before the start asks the memory (Game.setQuality): nothing opens, so the demo feeds no frame to the schedule.
        const game = initial(MONZA);
        forced[force].createQualityMemory({ ...device, storage: fakeStorage(), now: clock(100) }).seedJump(game);
        assert.deepEqual([game.jumpPending, game.renderScale], [false, 1], `${force}: no decision`);
    }
});

// ── Step 7, W1.9: Auto stage 1 keeps every CSM program ──────────────────────

const FAKE_RENDERER = Object.freeze({
    isWebGLRenderer: true,
    shadowMap: { enabled: false },
    capabilities: { maxTextureSize: 4096 },
});

/** A sun, lit meshes and the real CSM controller; counts what would relink. */
function csmRig(csmQuality) {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2200);
    camera.position.set(0, 2, 0);
    camera.updateMatrixWorld();
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(40, 60, 30);
    sun.castShadow = true;
    scene.add(sun, sun.target);
    const materials = [new THREE.MeshStandardMaterial(), new THREE.MeshLambertMaterial(), new THREE.MeshStandardMaterial()];
    for (const material of materials) {
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    }
    const csm = createCascadedShadows({ camera, scene, renderer: FAKE_RENDERER, lightDirection: new THREE.Vector3(-0.4, -0.6, -0.3), quality: { csmQuality } });
    assert.equal(csm.error, null);
    csm.update();
    const disposed = { count: 0 };
    for (const material of materials) {
        material.addEventListener('dispose', () => disposed.count++);
    }
    const keys = () => materials.map((material) => `${material.version}|${material.customProgramCacheKey()}`);
    return { csm, materials, disposed, keys };
}

check('csm.js: auto → balanced → auto changes map size, range and bias in place; no material relinks', () => {
    const { csm, disposed, keys } = csmRig('auto');
    const lights = [...csm.lights];
    const programKeys = keys();
    // The patch hash keys the program (defines included: CSM_FADE, CSM_CASCADES).
    assert.match(programKeys[0], /cascaded-shadows#/);
    const autoLayout = csm.describe();
    assert.deepEqual(autoLayout.mapSizes, [1536, 1536]);
    // Live shadow maps at the old size are dropped, so r180 reallocates them.
    const maps = lights.map((light) => {
        const map = { disposed: false, dispose() { this.disposed = true; } };
        light.shadow.map = map;
        return map;
    });
    // Game skips its warm-up on relinked === false (Game.setQuality).
    assert.equal(csm.setQuality({ csmQuality: 'balanced' }).relinked, false);
    csm.update();
    const balanced = csm.describe();
    assert.equal(disposed.count, 0, 'no material was disposed');
    assert.deepEqual(keys(), programKeys, 'program keys and versions unchanged');
    assert.deepEqual(csm.lights, lights, 'the same cascade lights');
    assert.equal(csm.quality, 'balanced');
    assert.deepEqual(balanced.mapSizes, [1024, 1024]);
    assert(balanced.maxFar <= 550 && balanced.maxFar < autoLayout.maxFar);
    assert.deepEqual(balanced.normalBias, [0.06, 0.06]);
    assert(maps.every((map) => map.disposed));
    assert(lights.every((light) => light.shadow.map === null));
    assert(lights.every((light) => light.shadow.camera.far === Math.max(900, balanced.maxFar * 2.4)));
    assert.equal(csm.setQuality({ csmQuality: 'auto' }).relinked, false);
    csm.update();
    assert.equal(disposed.count, 0);
    assert.deepEqual(keys(), programKeys);
    assert.deepEqual(csm.describe(), autoLayout, 'back to the exact Auto layout');
    csm.dispose();
});

check('csm.js: a profile with other shader keys still rebuilds (Medium drops CSM_FADE, Ultra adds a cascade)', () => {
    for (const next of ['medium', 'ultra']) {
        const { csm, disposed, keys } = csmRig('auto');
        const programKeys = keys();
        assert.equal(csm.setQuality({ csmQuality: next }).relinked, true, `${next}: reported`);
        assert(disposed.count > 0, `${next}: relinked`);
        assert.notDeepEqual(keys(), programKeys, next);
        csm.dispose();
    }
    const { csm, disposed } = csmRig('auto');
    assert.equal(csm.setQuality({ csmQuality: 'high' }).relinked, false, 'High is Auto: same profile');
    assert.equal(disposed.count, 0, 'High is Auto: same profile, nothing to do');
    // Off is a re-patch (the warm-up runs, as before W1.9), and so is on again.
    assert.equal(csm.setQuality({ csmQuality: 'low' }).relinked, true);
    assert.equal(csm.setQuality({ csmQuality: 'auto' }).relinked, true);
    csm.dispose();
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('advanceQualityGovernor allocates nothing per frame on TurboFan (desktop Auto at 60 Hz, a phone held at 30 Hz, two at the ladder\'s bottom, a desktop with a jump pending)', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the governor allocates ${clean.toFixed(1)} B/frame`);
    });
}

// ── Step 7, W1.9: on a real GPU (headless Chromium + SwiftShader), --gpu ────
//
// Auto → balanced → Auto on the real controller and renderer: every lit
// material keeps its linked program (the same WebGLProgram object), the
// cascade maps are re-made at the new size and the frame is still shadowed.
// Medium is the control: it drops CSM_FADE, so the same probe must see new
// programs. Opt-in (`--gpu`, test:game:gpu); test:game stays Node-only.

const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { createCascadedShadows } from '/game/csm.js';

try {
    const W = 128;
    const H = 80;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x202020);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(30, 60, 20);
    sun.castShadow = true;
    scene.add(sun, sun.target, new THREE.AmbientLight(0xffffff, 0.25));
    const lit = [];
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xcccccc }));
    ground.receiveShadow = true;
    scene.add(ground);
    lit.push(ground.material);
    for (let i = 0; i < 6; i++) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), i % 2 ? new THREE.MeshLambertMaterial({ color: 0x8899aa }) : new THREE.MeshStandardMaterial({ color: 0xaa8866 }));
        box.position.set(-12 + i * 5, 2, -6 - (i % 3) * 6);
        box.castShadow = true;
        box.receiveShadow = true;
        scene.add(box);
        lit.push(box.material);
    }
    const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 2200);
    camera.position.set(0, 8, 14);
    camera.lookAt(0, 0, -10);
    camera.updateMatrixWorld();

    const csm = createCascadedShadows({ camera, scene, renderer, lightDirection: new THREE.Vector3(-0.45, -0.75, -0.3), quality: { csmQuality: 'auto' } });
    const frame = () => {
        csm.update();
        renderer.render(scene, camera);
        const out = new Uint8Array(W * H * 4);
        const gl = renderer.getContext();
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return out;
    };
    const programs = () => lit.map((material) => renderer.properties.get(material).currentProgram);
    const shaded = (pixels) => {
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            // The ground (0xcc) in shadow reads clearly darker than in sun.
            if (pixels[i] > 25 && pixels[i] < 110 && Math.abs(pixels[i] - pixels[i + 2]) < 12) count++;
        }
        return count;
    };
    const mapSizes = () => csm.lights.map((light) => light.shadow.map?.width ?? 0).join(',');

    frame();
    const autoShaded = shaded(frame());
    const autoPrograms = programs();
    const autoCount = renderer.info.programs.length;
    record('Auto: the cascades render 1536² maps and shadow the ground', mapSizes() === '1536,1536' && autoShaded > 150, mapSizes() + ', ' + autoShaded + ' px in shade');

    const inPlace = csm.setQuality({ csmQuality: 'balanced' }).relinked === false;
    frame();
    const balancedShaded = shaded(frame());
    record('Auto → balanced (stage 1): every lit material keeps its linked program, and csm.js says so', inPlace && programs().every((program, i) => program === autoPrograms[i]));
    record('… and the renderer linked no new program', renderer.info.programs.length === autoCount, autoCount + ' → ' + renderer.info.programs.length);
    record('… the maps are re-made at 1024² and the ground is still shadowed', mapSizes() === '1024,1024' && balancedShaded > 150, mapSizes() + ', ' + balancedShaded + ' px in shade');

    csm.setQuality({ csmQuality: 'auto' });
    frame();
    record('balanced → Auto: still the same programs, 1536² maps again', programs().every((program, i) => program === autoPrograms[i]) && mapSizes() === '1536,1536', mapSizes());

    csm.setQuality({ csmQuality: 'medium' });
    frame();
    const changed = programs().filter((program, i) => program !== autoPrograms[i]).length;
    record('control: Medium (no CSM_FADE) relinks, and the probe sees it', changed === lit.length, changed + ' of ' + lit.length + ' programs changed');

    const broken = (renderer.info.programs ?? []).filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every program links', broken.length === 0, broken.map((p) => p.name).join(', '));
    csm.dispose();
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({
    name: 'quality governor',
    module: GPU_MODULE,
    minChecks: 7,
    args: process.argv.includes('--gpu') ? ['--gpu'] : ['--no-gpu'],
});
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`\nQuality governor: ${checks} scenarios passed.`);
