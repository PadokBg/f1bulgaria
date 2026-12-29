/**
 * 2026 rear lights and race life (living cockpit CHASSIS, car spec CL F3,
 * F8 target, plan X25/X28/X29, lead decision L4).
 *
 * Pure part (ersModel.js, rearLights.js pattern machine):
 * - patterns (SINGLE 150 ms / 1.2 s, DOUBLE 2 × 120 ms 180 ms apart,
 *   FAST 50%), 25 ms edges, the 0.4 s dwell, switches at a cycle boundary,
 *   a switch to none after the current pulse;
 * - the hard limiter over random state sequences at 30/60/144 Hz and
 *   jittered frames: no closed 1 s window ever holds more than 3 onsets,
 *   counted where the lamp first lights; the core's own upward crossings
 *   of half range over wet schedules (patterns ending, a reset in the wet,
 *   the wet dropping out), a KNOWN gap of rearLights.js while
 *   KNOWN_WET_CORE_GAP is set (reported, not failed; fails once closed);
 *   WCAG transitions (car wave 5 fix): every ≥ 0.1 swing of the lens gain
 *   counted, not only onsets, ≤ 6 (3 flashes) in any 1 s over wet and dry
 *   patterns from a lit base and random state sequences at 24–144 Hz with
 *   jitter; from the lit wet base the first pulse opens up (no dip);
 * - bot pedal chatter (0/1 commands at 120 Hz through the real pedal ramp)
 *   never leaves none; DERATE only above 80.6 m/s and never in override;
 *   FAST only at the reserve flat out, ending on a lift;
 * - reduced motion: no pulse at all, a steady core; wet: a steady halo and
 *   the core swinging 1.0↔0.15; the amber lights' hold and fade;
 * - the DEPLOY_SHARE calibration on headless bot races (Monza, Monaco).
 * Renderer and raceLife:
 * - one InstancedMesh (≤ 30), renderOrder 2, additive, depth test without
 *   depth write, no fog, never culled, in the scene before any frame,
 *   freed by dispose; nothing at all with visualsV2 false;
 * - lamps from rig.descriptors, following rig.root.visible, the player's
 *   skipped onboard, amber only where a car has 'mirror' lamps (the P26
 *   car's, from the shipped contract); a P26 rival shows the same lamps at
 *   every LOD level (no far table); the grid's
 *   amber lights until the first start light; the player's lamps and ERS
 *   from attachPlayer (before the GLB), raceWear only from
 *   attachPlayerEffects; sinceLaunch from the player's carLife state;
 * - F8: the nearest visible rival 3.5–70 m ahead and on screen, its
 *   ellipse, the amplitude rules and the switch easing;
 * - replay: the player's lamps from the replay car, the ERS restarted on a
 *   cut while the lamps run on through it (wet, FAST through cuts: never
 *   under wetLow, <= 3 crossings in any 1 s across the cut); enterReplay and
 *   reset zero the veil and the haze; raceWear composed;
 * - lenses (car wave 5, W5-4 / W5-5): every frame each lamp's lens colour
 *   (rig.lens, by the descriptors' light ids) is full × (0.12 + 0.88 × the
 *   level its glow draws) on the grid, live and in replay (the player only),
 *   written at attach and reset, rewritten when the lens is replaced,
 *   skipped while attachPlayer(null) has detached the player; a
 *   forced FAST pattern for 10 s at 30/60/144 Hz, dry and wet, keeps the
 *   lens bit-exact to the limited core with ≤ 3 upward crossings of half
 *   its range in any 1 s window; reduced motion: no pulse, ≤ 1/steadyFade
 *   per second; wet: never under wetLow; flicker-safe = reduced motion;
 *   visualsV2 false writes nothing; a rig without a lens is untouched; the
 *   rescue tier still writes from its CPU machine;
 * - raceLife.frame and the pure steps allocate nothing per frame, nor do
 *   raceLife's frame, grid and replay paths with every lens written;
 * - GPU (headless Chromium): the flashing halo of a lamp 1.5 m away stays
 *   ≤ 0.6% of the viewport width, the wet one ≤ 1.8%, a lamp 300 m away still
 *   lights a pixel, an endplate strip keeps its shape near and shrinks to a
 *   dot of at most 3 px far (each axis grows to the minimum on its own), a
 *   lamp facing away draws nothing.
 *
 *   node scripts/game/rear-lights-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { buildCar, createRigLod, updateCarRig, updateRigLod } from '../../resources/js/game/car.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { PROCEDURAL_LAMPS, padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import { LIFE_OUT, createLifeState } from '../../resources/js/game/carLife.js';
import {
    ERS,
    ERS_IN,
    ERS_OUT,
    ERS_STRIDE,
    LAMP_STATE,
    deployLimitKw,
    resetErs,
    setErsInput,
    stepErs,
} from '../../resources/js/game/ersModel.js';
import { CAR, FIXED_DT } from '../../resources/js/game/physics.js';
import { AMBER, HAZE, LENS, createRaceLife } from '../../resources/js/game/raceLife.js';
import {
    LAMP_FIELD,
    LAMP_FLOATS,
    LAMP_HALO,
    LAMP_IN,
    LAMP_KIND,
    LAMP_OUT,
    LAMP_PATTERNS,
    LAMP_STRIDE,
    LAMP_TIMING,
    MAX_LAMPS,
    createLampRenderer,
    resetLamp,
    stepAmber,
    stepLamp,
} from '../../resources/js/game/rearLights.js';
import { createRace, stepRace } from '../../resources/js/game/race.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { P26_BOUNDS, P26_LAMP_CENTROIDS } from './fixtures/p26-measured.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

/** A double boxed on the young heap (V8, pointer compression). */
const BOXED_DOUBLE = 16;
const RATES = [30, 60, 144];
/** A flat road (updateCarRig). Declared before the probe child runs. */
const surface = { height: 0, gradient: 0, bank: 0 };

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(allocationFrame(process.argv[3]));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** Deterministic PRNG (mulberry32). */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One car's lamp machine in its own buffer, stepped like raceLife does. */
function createLamp() {
    const buf = new Float64Array(LAMP_STRIDE);
    resetLamp(buf, 0);
    return {
        buf,
        step(dt, requested, reducedMotion = false, wet = false) {
            buf[LAMP_IN.DT] = dt;
            stepLamp(buf, 0, requested, reducedMotion, wet);
        },
        get core() { return buf[LAMP_OUT.CORE]; },
        get halo() { return buf[LAMP_OUT.HALO]; },
        get level() { return buf[LAMP_OUT.LEVEL]; },
        get shown() { return buf[LAMP_OUT.SHOWN]; },
        get clock() { return buf[LAMP_OUT.CLOCK]; },
        get onsets() { return buf[LAMP_OUT.ONSETS]; },
    };
}

/** Runs a lamp through a schedule [[seconds, state], …] at a frame rate; returns the level trace and the onset times. */
function runSchedule(schedule, hz, { reducedMotion = false, wet = false, jitter = 0, seed = 1 } = {}) {
    const lamp = createLamp();
    const rand = random(seed);
    const trace = [];
    const onsets = [];
    const lit = [];
    let previousLevel = 0;
    for (const [seconds, state] of schedule) {
        let t = 0;
        while (t < seconds - 1e-9) {
            const dt = (1 / hz) * (1 + jitter * (rand() * 2 - 1));
            t += dt;
            const before = lamp.onsets;
            lamp.step(dt, state, reducedMotion, typeof wet === 'function' ? wet(lamp.clock) : wet);
            if (lamp.onsets > before) onsets.push(lamp.clock);
            if (previousLevel === 0 && lamp.level > 0) lit.push(lamp.clock);
            previousLevel = lamp.level;
            trace.push({ t: lamp.clock, level: lamp.level, core: lamp.core, halo: lamp.halo, shown: lamp.shown });
        }
    }
    return { lamp, trace, onsets, lit };
}

/** The largest number of times in any closed window of `span` seconds. */
function densest(times, span = LAMP_TIMING.limitWindow) {
    let best = 0;
    for (let i = 0, j = 0; i < times.length; i++) {
        while (times[i] - times[j] > span) j++;
        best = Math.max(best, i - j + 1);
    }
    return best;
}

// ── Patterns ─────────────────────────────────────────────────────────────
check('Patterns: SINGLE 150 ms per 1.2 s, DOUBLE 2 × 120 ms 180 ms apart per 1.2 s, FAST 50% at 0.36 s, 25 ms edges', () => {
    const hz = 1000;
    for (const [state, onsetGaps, litMs] of [
        [LAMP_STATE.SINGLE, [1.2], [150]],
        [LAMP_STATE.DOUBLE, [0.3, 0.9], [120, 120]],
        [LAMP_STATE.FAST, [0.36], [180]],
    ]) {
        const { trace, onsets } = runSchedule([[6, state]], hz);
        const gaps = onsets.slice(1).map((t, i) => +(t - onsets[i]).toFixed(3));
        for (let i = 0; i < gaps.length; i++) {
            assert.ok(Math.abs(gaps[i] - onsetGaps[i % onsetGaps.length]) < 2.5 / hz, `state ${state}: gap ${gaps[i]} vs ${onsetGaps[i % onsetGaps.length]}`);
        }
        // Lit durations and edges, from the level trace.
        const pulses = [];
        let start = null;
        let full = null;
        for (const row of trace) {
            if (row.level > 0 && start === null) start = row.t;
            if (row.level >= 1 && start !== null && full === null) full = row.t;
            if (row.level === 0 && start !== null) {
                pulses.push({ lit: row.t - start, rise: full - start });
                start = null;
                full = null;
            }
        }
        for (const [i, pulse] of pulses.slice(1).entries()) {
            assert.ok(Math.abs(pulse.lit * 1000 - litMs[(i + 1) % litMs.length]) <= 2.5, `state ${state}: lit ${pulse.lit * 1000} ms`);
            assert.ok(Math.abs(pulse.rise * 1000 - LAMP_TIMING.edge * 1000) <= 2.5, `state ${state}: rise ${pulse.rise * 1000} ms`);
        }
    }
    assert.equal(LAMP_PATTERNS[LAMP_STATE.FAST].pulses[0][1] / LAMP_PATTERNS[LAMP_STATE.FAST].period, 0.5, 'FAST is 50% duty');
});

check('Dwell and switching: 0.4 s to show a state; a 0.3 s request never shows; a new pattern waits for the cycle; none ends after the pulse', () => {
    const blink = runSchedule([[0.3, LAMP_STATE.FAST], [2, LAMP_STATE.NONE]], 240);
    assert.equal(blink.onsets.length, 0, 'a 0.3 s request never shows');
    const late = runSchedule([[0.39, LAMP_STATE.SINGLE]], 240);
    assert.equal(late.onsets.length, 0, 'not before 0.4 s');
    const shown = runSchedule([[0.41, LAMP_STATE.SINGLE]], 240);
    assert.equal(shown.onsets.length, 1, 'shown at 0.4 s');
    // SINGLE shown; DOUBLE requested 0.5 s into the cycle: stable at 0.9 s, switches at the 1.2 s boundary.
    const cycle = runSchedule([[0.5 + LAMP_TIMING.dwell, LAMP_STATE.SINGLE], [2, LAMP_STATE.DOUBLE]], 1000);
    const secondDouble = cycle.onsets.find(t => t > LAMP_TIMING.dwell + 1.25);
    assert.ok(Math.abs(cycle.onsets[1] - (LAMP_TIMING.dwell + 1.2)) < 3e-3, `the switch waits for the cycle end: ${cycle.onsets[1]}`);
    assert.ok(Math.abs(secondDouble - (LAMP_TIMING.dwell + 1.5)) < 3e-3, `DOUBLE's second pulse 0.3 s later: ${secondDouble}`);
    // FAST shown; NONE requested inside a pulse: dark once that pulse ends.
    const stop = runSchedule([[LAMP_TIMING.dwell + 0.36 * 3 + 0.05, LAMP_STATE.FAST], [1, LAMP_STATE.NONE]], 1000);
    const stable = LAMP_TIMING.dwell + 0.36 * 3 + 0.05 + LAMP_TIMING.dwell;
    const darkFrom = stop.trace.find(row => row.t > stable && row.shown === LAMP_STATE.NONE).t;
    assert.ok(darkFrom - stable <= 0.18 + 2e-3, `dark ${((darkFrom - stable) * 1000).toFixed(0)} ms after none became stable`);
    assert.ok(stop.trace.filter(row => row.t > darkFrom).every(row => row.core === 0), 'and stays dark');
});

check('Limiter: over random state sequences at 30/60/144 Hz and jittered frames no closed 1 s window holds more than 3 onsets', () => {
    let sequences = 0;
    let total = 0;
    let worst = 0;
    for (const hz of [...RATES, 45]) {
        for (let seed = 1; seed <= 60; seed++) {
            const rand = random(seed * 7919 + hz);
            const schedule = [];
            for (let s = 0; s < 60;) {
                const hold = rand() < 0.3 ? 0.05 + rand() * 0.4 : 0.4 + rand() * 2.5;
                schedule.push([hold, Math.floor(rand() * 4)]);
                s += hold;
            }
            const wet = seed % 3 === 0 ? (clock) => Math.floor(clock / 7) % 2 === 1 : false;
            const { onsets, lit } = runSchedule(schedule, hz, { jitter: seed % 2 ? 0.5 : 0, seed, wet });
            assert.deepEqual(lit, onsets, 'every allowed pulse lights on the frame the limiter counts it');
            const density = densest(onsets);
            assert.ok(density <= LAMP_TIMING.maxOnsets, `${hz} Hz seed ${seed}: ${density} onsets in 1 s`);
            worst = Math.max(worst, density);
            total += onsets.length;
            sequences++;
        }
    }
    console.log(`  ${sequences} sequences, ${total} onsets, at most ${worst} in any 1 s`);
    // FAST held: the limiter never breaks its rhythm (three periods clear the window).
    for (const hz of [...RATES, 24]) {
        const { onsets } = runSchedule([[20, LAMP_STATE.FAST]], hz, { jitter: 0.3, seed: hz });
        const gaps = onsets.slice(1).map((t, i) => t - onsets[i]);
        assert.ok(Math.max(...gaps) < 0.36 + 2.1 / hz, `${hz} Hz: FAST keeps its rhythm (largest gap ${Math.max(...gaps).toFixed(3)} s)`);
    }
});

/**
 * KNOWN gap (car wave 5, LIGHTS review; the fix belongs in rearLights.js, not
 * in this suite): stepLamp's limiter counts pulse onsets only, so two wet
 * rises of the core pass uncounted: the core back from wetLow to the steady 1
 * when a pattern ends, and the wet base rising from dark (a session start in
 * the wet). Either can be a 4th upward crossing of half range within 1 s,
 * and the lenses copy the core. While this is true:
 * - 'Limiter (wet core)' prints the measured worst window as KNOWN instead of
 *   failing, and FAILS as soon as the core keeps <= 3 everywhere (the gap is
 *   closed: set this to false);
 * - the forced-FAST lens check lets the wet base settle first and never ends
 *   its pattern, and the replay-cut check leaves out its pattern-ending variant.
 * False makes all three hard checks over the full wet schedules.
 */
const KNOWN_WET_CORE_GAP = false;
/** Open KNOWN gaps, repeated in the summary line so they stay on screen. */
const knownGaps = [];

/** The times the core crosses half its range upwards in a runSchedule trace (from a dark lamp). */
function coreCrossings(trace) {
    const times = [];
    let previous = 0;
    for (const row of trace) {
        if (previous < 0.5 && row.core >= 0.5) times.push(row.t);
        previous = row.core;
    }
    return times;
}

check(`Limiter (wet core): the core's own upward crossings of half range keep <= 3 in every closed 1 s window over wet schedules (patterns ending, a reset in the wet, the wet dropping out mid-pattern) at 30/60/144 Hz and jittered frames${KNOWN_WET_CORE_GAP ? ' (KNOWN gap: measured, still open)' : ''}`, () => {
    let worst = 0;
    let where = '';
    const measure = (label, schedule, hz, options) => {
        const density = densest(coreCrossings(runSchedule(schedule, hz, options).trace), 1.0);
        if (density > worst) {
            worst = density;
            where = label;
        }
    };
    for (const hz of RATES) {
        // A pattern ending in the settled wet: the core goes back from wetLow to the steady 1.
        for (let x = 1.0; x <= 2.5 + 1e-9; x += 0.02) {
            for (const [name, state] of [['FAST', LAMP_STATE.FAST], ['DOUBLE', LAMP_STATE.DOUBLE]]) {
                measure(`${hz} Hz, ${name} for ${x.toFixed(2)} s then none`, [[2, LAMP_STATE.NONE], [x, state], [3, LAMP_STATE.NONE]], hz, { wet: true });
            }
        }
        // A reset in the wet: the base rises from dark while a pattern starts.
        for (const [name, state] of [['SINGLE', LAMP_STATE.SINGLE], ['DOUBLE', LAMP_STATE.DOUBLE], ['FAST', LAMP_STATE.FAST]]) {
            measure(`${hz} Hz, reset in the wet, ${name} from 0`, [[6, state]], hz, { wet: true });
        }
        // Random sequences in the wet, the wet dropping out for 0.6 s every few seconds.
        for (let seed = 1; seed <= 40; seed++) {
            const rand = random(seed * 104729 + hz);
            const schedule = [];
            for (let s = 0; s < 40;) {
                const hold = rand() < 0.3 ? 0.05 + rand() * 0.4 : 0.4 + rand() * 2.5;
                schedule.push([hold, Math.floor(rand() * 4)]);
                s += hold;
            }
            const period = 2 + (seed % 5);
            measure(`${hz} Hz, random seed ${seed}`, schedule, hz, { jitter: seed % 2 ? 0.5 : 0, seed, wet: clock => clock % period < period - 0.6 });
        }
    }
    if (KNOWN_WET_CORE_GAP) {
        assert.ok(worst > LAMP_TIMING.maxOnsets, `the wet core keeps <= ${LAMP_TIMING.maxOnsets} everywhere now (worst ${worst}): the gap is closed, set KNOWN_WET_CORE_GAP = false (that also drops the lens check's wet workaround)`);
        const line = `rearLights.js limiter: the wet core's worst 1 s window holds ${worst} upward half-range crossings (${where})`;
        knownGaps.push(line);
        console.log(`  KNOWN, ${line}`);
    } else {
        assert.ok(worst <= LAMP_TIMING.maxOnsets, `${worst} upward half-range crossings of the core in a 1 s window (${where})`);
        console.log(`  at most ${worst} in any 1 s`);
    }
});

/**
 * WCAG 2.3.1 counts a flash as a PAIR of opposing luminance changes, so the
 * limit is on transitions, not onsets: every swing of the lens gain
 * (LENS.off + (1 − LENS.off) × core, what the lenses and the core draw) of at
 * least 0.1 away from the last extreme, dated where it reaches 0.1. The
 * "darker side under 0.8" condition is not applied (stricter: the wet swing's
 * low end is 0.25 anyway). At most 6 (3 flashes) in any closed 1 s window.
 */
function wcagTransitions(trace) {
    const times = [];
    let extreme = null;
    let direction = 0;
    for (const row of trace) {
        const gain = LENS.off + (1 - LENS.off) * row.core;
        if (extreme === null) {
            extreme = gain;
            continue;
        }
        if (direction >= 0) {
            if (gain > extreme) {
                extreme = gain;
            } else if (extreme - gain >= 0.1) {
                times.push(row.t);
                direction = -1;
                extreme = gain;
                continue;
            }
        }
        if (direction <= 0) {
            if (gain < extreme) {
                extreme = gain;
            } else if (gain - extreme >= 0.1) {
                times.push(row.t);
                direction = 1;
                extreme = gain;
            }
        }
    }
    return times;
}

check('WCAG transitions (car wave 5 fix): from the lit wet base SINGLE, DOUBLE and FAST start with their first pulse already up (the core never drops at a pulse start) and end where a pulse rises; ≤ 6 transitions (3 flashes) in any 1 s, wet and dry, over the patterns and random state sequences at 24–144 Hz with jitter', () => {
    const MAX = 2 * LAMP_TIMING.maxOnsets;
    let worst = 0;
    let where = '';
    const measure = (label, trace) => {
        const density = densest(wcagTransitions(trace), 1.0);
        if (density > worst) {
            worst = density;
            where = label;
        }
    };
    for (const hz of RATES) {
        for (const [name, state] of [['SINGLE', LAMP_STATE.SINGLE], ['DOUBLE', LAMP_STATE.DOUBLE], ['FAST', LAMP_STATE.FAST]]) {
            for (const jitter of [0, 0.5]) {
                for (const lead of [2, 2.13]) {
                    const label = `${hz} Hz, ${name}, jitter ${jitter}`;
                    const { trace } = runSchedule([[lead, LAMP_STATE.NONE], [6, state], [2, LAMP_STATE.NONE]], hz, { wet: true, jitter, seed: hz + lead * 100 });
                    // The pulse start from the lit base: no frame of it under the base.
                    const start = trace.findIndex(row => row.shown !== LAMP_STATE.NONE);
                    assert.ok(start > 0 && trace[start - 1].core === 1, `${label}: the wet base is lit when the pattern starts`);
                    assert.ok(trace[start].core === 1 && trace[start].level === 1, `${label}: the first pulse opens up (core ${trace[start].core}, level ${trace[start].level})`);
                    for (let k = 1; k < trace.length; k++) {
                        if (trace[k].level > 0 && trace[k - 1].level === 0) {
                            assert.ok(trace[k].core >= trace[k - 1].core, `${label}: the core falls at a pulse start (t ${trace[k].t.toFixed(3)})`);
                        }
                    }
                    measure(label, trace);
                    measure(`${label}, dry`, runSchedule([[lead, LAMP_STATE.NONE], [6, state], [2, LAMP_STATE.NONE]], hz, { jitter, seed: hz }).trace);
                }
            }
        }
    }
    // Pattern switches and ends at any phase, the weather fixed (it is the session's): FAST → DOUBLE put four
    // falls and three rises in 0.97 s before the limiter counted falls too.
    for (const hz of [24, ...RATES]) {
        for (let seed = 1; seed <= 40; seed++) {
            const rand = random(seed * 7919 + hz);
            const schedule = [];
            for (let s = 0; s < 60;) {
                const hold = rand() < 0.3 ? 0.05 + rand() * 0.4 : 0.4 + rand() * 2.5;
                schedule.push([hold, Math.floor(rand() * 4)]);
                s += hold;
            }
            for (const wet of [false, true]) {
                measure(`${hz} Hz random seed ${seed} ${wet ? 'wet' : 'dry'}`, runSchedule(schedule, hz, { wet, jitter: seed % 2 ? 0.5 : 0, seed }).trace);
            }
        }
    }
    assert.ok(worst <= MAX, `${worst} transitions in a 1 s window (${where})`);
    console.log(`  at most ${worst} transitions (${worst / 2} flashes) in any 1 s`);
});

// ── ERS ──────────────────────────────────────────────────────────────────
function createErs(soc = ERS.socStart) {
    const buf = new Float64Array(ERS_STRIDE);
    resetErs(buf, 0);
    buf[ERS_OUT.SOC] = soc;
    return {
        buf,
        step(dt, speed, throttle, brake = 0, override = false, recovering = false, progress = 0.5, racing = true) {
            setErsInput(buf, 0, dt, speed, throttle, brake, override, recovering, progress, racing);
            return stepErs(buf, 0);
        },
    };
}

check('ERS: C5.2.8 power (350 kW to 290 km/h, override to 337.5 km/h), the 4 MJ window, the 8.5 MJ lap cap', () => {
    assert.equal(deployLimitKw(80, false), 350);
    assert.ok(Math.abs(deployLimitKw(300 / 3.6, false) - 300) < 1e-9);
    assert.equal(deployLimitKw(337 / 3.6, true), 350);
    assert.ok(deployLimitKw(340 / 3.6, true) < 350);
    const ers = createErs(ERS.socMax - 0.01);
    for (let i = 0; i < 600; i++) ers.step(1 / 60, 50, 0, 1);
    assert.ok(ers.buf[ERS_OUT.SOC] <= ERS.socMax + 1e-12, 'the SoC stays in its window');
    const lap = createErs(0.3);
    lap.buf[ERS_OUT.LAP_HARVEST] = ERS.lapCap - 0.05;
    for (let i = 0; i < 600; i++) lap.step(1 / 60, 50, 0, 1, false, false, 0.5);
    assert.ok(Math.abs(lap.buf[ERS_OUT.LAP_HARVEST] - ERS.lapCap) < 1e-9, 'harvest stops at the lap cap');
    lap.step(1 / 60, 50, 0, 1, false, false, 0.9);
    lap.step(1 / 60, 50, 0, 1, false, false, 0.05);
    assert.ok(lap.buf[ERS_OUT.LAP_HARVEST] < 0.01, 'a new lap starts a new budget');
});

check('ERS lamps: SINGLE (derate) only above 80.6 m/s and never in override; FAST only at the reserve flat out, ending on a lift', () => {
    for (let speed = 40; speed <= 92; speed += 0.4) {
        for (const override of [false, true]) {
            const ers = createErs(3);
            const state = ers.step(1 / 60, speed, 1, 0, override);
            assert.equal(state === LAMP_STATE.SINGLE, speed > ERS.derateSpeed && !override, `${speed} m/s, override ${override}: ${state}`);
        }
    }
    for (const soc of [ERS.reserve + 0.01, 1, 3.4]) {
        const ers = createErs(soc);
        assert.notEqual(ers.step(1 / 60, 70, 1), LAMP_STATE.FAST, `no clipping at ${soc} MJ`);
    }
    const ers = createErs(ERS.reserve);
    assert.equal(ers.step(1 / 60, 70, 0.9), LAMP_STATE.NONE, 'not below flat out');
    for (let i = 0; i < Math.floor(ERS.clipEntryFlat * 60) - 1; i++) {
        assert.equal(ers.step(1 / 60, 70, 1), LAMP_STATE.DOUBLE, 'flat out at the reserve, not yet clipping: neither deploying nor harvesting');
    }
    const entered = [ers.step(1 / 60, 70, 1), ers.step(1 / 60, 70, 1)];
    assert.equal(entered[1], LAMP_STATE.FAST, `flat out at the reserve for ${ERS.clipEntryFlat} s: super clipping`);
    for (let i = 0; i < 120; i++) assert.equal(ers.step(1 / 60, 75, 1), LAMP_STATE.FAST, 'it lasts to the end of the straight');
    assert.ok(ers.buf[ERS_OUT.SOC] > ERS.reserve && ers.buf[ERS_OUT.POWER] < 0, 'harvesting');
    assert.equal(ers.step(1 / 60, 75, 0.3), LAMP_STATE.NONE, 'a lift ends it');
    assert.equal(ers.buf[ERS_OUT.CLIPPING], 0);
    // Through the lamps: dark within the dwell plus one pulse of the lift.
    const lamp = createLamp();
    const clip = createErs(ERS.reserve);
    for (let i = 0; i < 180; i++) lamp.step(1 / 60, clip.step(1 / 60, 75, 1));
    assert.equal(lamp.shown, LAMP_STATE.FAST);
    let darkAfter = null;
    for (let i = 1; i <= 90 && darkAfter === null; i++) {
        lamp.step(1 / 60, clip.step(1 / 60, 60, 0));
        if (lamp.shown === LAMP_STATE.NONE) darkAfter = i / 60;
    }
    assert.ok(darkAfter !== null && darkAfter <= LAMP_TIMING.dwell + 0.18 + 2 / 60, `dark ${darkAfter} s after the lift`);
    assert.equal(createErs(ERS.reserve).step(1 / 60, 70, 1, 0, false, true), LAMP_STATE.NONE, 'recovering: none');
    assert.equal(createErs(ERS.reserve).step(1 / 60, 70, 1, 0, false, false, 0.5, false), LAMP_STATE.NONE, 'not racing: none');
});

check('ERS lamps: bot pedal chatter (0/1 at 120 Hz through the real pedal ramp) never leaves none', () => {
    let frames = 0;
    // Up to 70 m/s the bot's cruise control chatters around 0.2–0.65 of pedal.
    // At 80 m/s it needs 84% power just to hold speed and its bang-bang rides
    // the pedal at 1.0: that is flat out, where super clipping on an empty
    // battery is right, so that speed is checked with charge only (below
    // DERATE: none).
    for (const [target, socs] of [[25, [ERS.reserve, 3.4]], [40, [ERS.reserve, 3.4]], [55, [ERS.reserve, 3.4]], [70, [ERS.reserve, 3.4]], [80, [3.4]]]) {
        for (const soc of socs) {
            for (const hz of [30, 60]) {
                const ers = createErs(soc);
                const lamp = createLamp();
                let v = target;
                let pedal = 0.8;
                let simTime = 0;
                for (let frame = 1; frame <= 20 * hz; frame++) {
                    while (simTime + FIXED_DT <= frame / hz + 1e-9) {
                        // The bot's cruise control (autopilot.js): full throttle below the target, none above.
                        const command = v < target - 0.5 ? 1 : 0;
                        pedal += Math.max(-CAR.throttleRateDown * FIXED_DT, Math.min(CAR.throttleRateUp * FIXED_DT, command - pedal));
                        v += (CAR.enginePower * pedal - CAR.drag * v * v - CAR.rollingResistance * v) * FIXED_DT;
                        simTime += FIXED_DT;
                    }
                    lamp.step(1 / hz, ers.step(1 / hz, v, pedal));
                    assert.equal(lamp.shown, LAMP_STATE.NONE, `cruise at ${target} m/s, ${soc} MJ, ${hz} Hz: pedal ${pedal.toFixed(3)}`);
                    assert.equal(lamp.core, 0);
                    frames++;
                }
            }
        }
    }
    console.log(`  ${frames} frames of chatter at 25–80 m/s, dark throughout`);
});

check('Reduced motion: no pulse ever starts and the core holds steady (0.8 dry, 1.0 wet); wet: the halo is steady and the core swings 1.0↔0.15', () => {
    const rand = random(99);
    const schedule = [];
    for (let s = 0; s < 60;) {
        const hold = 0.1 + rand() * 3;
        schedule.push([hold, Math.floor(rand() * 4)]);
        s += hold;
    }
    const reduced = runSchedule(schedule, 60, { reducedMotion: true });
    assert.equal(reduced.onsets.length, 0, 'no pulses');
    const held = runSchedule([[0.5, LAMP_STATE.NONE], [10, LAMP_STATE.FAST]], 60, { reducedMotion: true });
    const settled = held.trace.filter(row => row.t > 0.5 + LAMP_TIMING.dwell + LAMP_TIMING.steadyFade + 0.02);
    assert.ok(settled.every(row => Math.abs(row.core - LAMP_TIMING.steadyCore) < 1e-12), 'steady 0.8 while FAST is held');
    const heldWet = runSchedule([[10, LAMP_STATE.DOUBLE]], 60, { reducedMotion: true, wet: true });
    assert.ok(heldWet.trace.filter(row => row.t > 1).every(row => row.core === 1), 'steady 1.0 in the wet');

    const wet = runSchedule([[1, LAMP_STATE.NONE], [10, LAMP_STATE.FAST]], 144, { wet: true });
    const after = wet.trace.filter(row => row.t > 1 + LAMP_TIMING.dwell);
    assert.ok(after.every(row => Math.abs(row.halo - LAMP_TIMING.wetHalo) < 1e-12), 'the wet halo is constant');
    const cores = after.map(row => row.core);
    assert.ok(Math.min(...cores) === LAMP_TIMING.wetLow && Math.max(...cores) === 1, `the core swings ${Math.min(...cores)}↔${Math.max(...cores)}`);
    const steady = runSchedule([[5, LAMP_STATE.NONE]], 60, { wet: true });
    assert.ok(steady.trace.filter(row => row.t > LAMP_TIMING.wetIn + 0.02).every(row => row.core === 1 && row.halo === LAMP_TIMING.wetHalo), 'rain light steady on');
    const fadeIn = steady.trace.find(row => row.core >= 1).t;
    assert.ok(Math.abs(fadeIn - LAMP_TIMING.wetIn) < 1 / 60 + 1e-9, `fades in over ${fadeIn} s`);
});

check('Amber: steady, 0.2 s fades, never changed twice within 1 s', () => {
    const buf = new Float64Array(LAMP_STRIDE);
    resetLamp(buf, 0);
    const trace = [];
    for (let i = 0; i < 600; i++) {
        buf[LAMP_IN.DT] = 1 / 60;
        stepAmber(buf, 0, Math.floor(i / 7) % 2 === 0);
        trace.push(buf[LAMP_OUT.AMBER]);
    }
    const changes = [];
    for (let i = 1; i < trace.length; i++) {
        if ((trace[i] > trace[i - 1]) !== (trace[i - 1] > (trace[i - 2] ?? 0)) && trace[i] !== trace[i - 1]) changes.push(i / 60);
    }
    for (let i = 1; i < changes.length; i++) {
        assert.ok(changes[i] - changes[i - 1] >= LAMP_TIMING.amberHold - 1 / 60 - 1e-9, `amber turned ${changes[i] - changes[i - 1]} s apart`);
    }
    const on = trace.indexOf(1);
    assert.ok(Math.abs(on / 60 - LAMP_TIMING.amberFade) <= 1 / 60 + 1e-9, 'fades in over 0.2 s');
});

// ── DEPLOY_SHARE on headless bot races ───────────────────────────────────
/** Super clipping as a share of flat-out time, every car of a headless bot race (race-bench's setup). */
function clipShare(slug) {
    const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
    const race = createRace(createSimFromData(data));
    const options = { pace: 0.95, others: race.opponents.map(opp => opp.sim) };
    const input = { steer: 0, throttle: 0, brake: 0 };
    resetAutopilotDriver(race.player);
    const entries = [{ sim: race.player, entry: race.playerLaps }, ...race.opponents.map(opp => ({ sim: opp.sim, entry: opp }))];
    const buf = new Float64Array(entries.length * ERS_STRIDE);
    entries.forEach((_, i) => resetErs(buf, i * ERS_STRIDE));
    let flat = 0;
    let clip = 0;
    for (let tick = 0; tick < 25 * 60 * 120 && race.classification === null; tick++) {
        driveAutopilot(race.player, input, options);
        stepRace(race, input);
        entries.forEach(({ sim, entry }, i) => {
            const s = sim.state;
            const racing = entry.finishTick === null && race.result === null;
            setErsInput(buf, i * ERS_STRIDE, FIXED_DT, s.vForward, s.throttlePedal, s.brakePedal, entry.overtakeActive === true, sim.recovering, sim.lastProgress, racing);
            const state = stepErs(buf, i * ERS_STRIDE);
            if (racing && !sim.recovering && s.throttlePedal >= ERS.flatThrottle) flat++;
            if (state === LAMP_STATE.FAST) clip++;
        });
    }
    return (100 * clip) / flat;
}

check('DEPLOY_SHARE: super clipping is 5–20% of flat-out time at Monza and ≤ 5% at Monaco (headless bot races)', () => {
    const monza = clipShare('monza');
    const monaco = clipShare('monaco');
    console.log(`  share ${ERS.deployShare}, ramp ${ERS.deployFrom}–${ERS.deployTo} m/s: Monza ${monza.toFixed(1)}%, Monaco ${monaco.toFixed(1)}%`);
    assert.ok(monza >= 5 && monza <= 20, `Monza ${monza}%`);
    assert.ok(monaco <= 5, `Monaco ${monaco}%`);
});

// ── Renderer and raceLife ────────────────────────────────────────────────
/** A race entry as Game holds one: a sim (read only here), its rig, the race.js fields raceLife reads. */
function createOpp(x, z, speed = 40, throttle = 1) {
    const state = { x, z, heading: 0, vForward: speed, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: throttle, brakePedal: 0 };
    return { sim: { state, recovering: false, lastProgress: 0.4 }, overtakeActive: false, finishTick: null, rig: buildCar() };
}

function placeRig(rig, state) {
    updateCarRig(rig, state, surface, 1 / 60, { gLong: 0, gLat: 0 });
    rig.root.updateMatrixWorld(true);
}

function createContext(camera, overrides = {}) {
    const state = { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: 1, brakePedal: 0 };
    return Object.assign({
        race: { playerLaps: { overtakeActive: false } },
        sim: { recovering: false, lastProgress: 0.4 },
        state,
        camera,
        lit: 0,
        elapsed: 0,
        racing: true,
        reducedMotion: false,
        motionScale: 1,
        onboard: false,
        night: false,
        wet: false,
        cutSerial: 0,
    }, overrides);
}

/** The eye behind the player's car, looking down +Z (the cars' forward). */
function chaseCamera() {
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.0, 0.3);
    camera.lookAt(0, 1.0, 50);
    camera.updateMatrixWorld(true);
    return camera;
}

/** A lamp's identity across frames (the test cars stand still). */
function lampKey(lamp) {
    return lamp.position.map(value => value.toFixed(3)).join(',');
}

/** Lamp instances the renderer holds now (its interleaved buffer). */
function drawnLamps(life) {
    const mesh = life.lampMesh;
    const array = mesh.geometry.getAttribute('aLampPos').data.array;
    const lamps = [];
    for (let i = 0; i < mesh.count; i++) {
        const at = i * LAMP_FLOATS;
        lamps.push({
            position: [array[at], array[at + 1], array[at + 2]],
            kind: array[at + LAMP_FIELD.KIND],
            core: array[at + LAMP_FIELD.CORE],
            halo: array[at + LAMP_FIELD.HALO],
            radius: array[at + LAMP_FIELD.HALO_RADIUS],
            cap: array[at + LAMP_FIELD.HALO_CAP],
        });
    }
    return lamps;
}

check('L4: with visualsV2 false raceLife creates nothing and every method is a no-op', () => {
    const scene = new THREE.Scene();
    let calls = 0;
    const life = createRaceLife({ scene, visualsV2: false, createRaceWear: () => { calls++; return {}; } });
    assert.equal(scene.children.length, 0, 'no mesh');
    assert.equal(calls, 0, 'no raceWear');
    const camera = chaseCamera();
    const ctx = createContext(camera, { onboard: true });
    life.attachPlayer(buildCar());
    life.attachPlayerEffects(buildCar(), null);
    life.attachRival(createOpp(0, 12), 0);
    life.setWet(true);
    life.gridFrame(1 / 60, ctx);
    life.frame(1 / 60, ctx);
    life.replayFrame(1 / 60, { vForward: 50, throttle: 1, brake: 0, lastProgress: 0.1 }, ctx);
    life.enterReplay();
    life.reset();
    life.dispose();
    assert.equal(life.veil, 0);
    assert.equal(life.hazeAhead.active, false);
    assert.equal(life.sinceLaunch, -1);
    assert.equal(life.enabled, false);
});

check('Rescue tier (renderTier R, frozen to the pre-wave programs): raceLife with visualsV2 adds no lamp mesh, so no lamp program is linked; the ERS still runs', () => {
    for (const options of [{ renderTier: 'R' }, { renderTier: { tier: 'R' } }, { quality: { shadows: 'off' } }, { lowPower: true, quality: { shadows: 'off' } }]) {
        const scene = new THREE.Scene();
        const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null, ...options });
        assert.equal(life.enabled, true, 'the life itself runs');
        assert.equal(life.lampMesh, null, `no lamp mesh (${JSON.stringify(options)})`);
        let materials = 0;
        scene.traverse((object) => { if (object.material) materials++; });
        assert.equal(materials, 0, 'nothing in the scene graph for renderer.compile() to link');
        const camera = chaseCamera();
        const player = buildCar();
        life.attachPlayer(player);
        const ctx = createContext(camera, { racing: true, onboard: false });
        ctx.state = { vForward: 85, throttlePedal: 1, brakePedal: 0 };
        ctx.sim = { recovering: false, lastProgress: 0.1, state: ctx.state };
        for (let i = 0; i < 60; i++) life.frame(1 / 60, ctx);
        assert.ok(Number.isFinite(life.playerErs.soc), 'the ERS model stepped');
        life.reset();
        life.dispose();
    }
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null, renderTier: 'P' });
    assert.ok(life.lampMesh?.isInstancedMesh && life.lampMesh.parent === scene, 'every other tier keeps its lamp mesh');
    life.dispose();
});

check('Renderer: one InstancedMesh (≤ 30), renderOrder 2, additive, depth test without depth write, no fog, never culled, in the scene at once, freed by dispose', () => {
    const scene = new THREE.Scene();
    const renderer = createLampRenderer({ scene });
    const mesh = renderer.mesh;
    assert.ok(mesh.isInstancedMesh && mesh.parent === scene, 'added before any frame (the warm-up compiles it)');
    assert.equal(mesh.visible, false, 'hidden until a lamp lights');
    assert.equal(MAX_LAMPS, 30);
    assert.equal(mesh.instanceMatrix.count, MAX_LAMPS);
    assert.equal(mesh.renderOrder, 2);
    assert.equal(mesh.frustumCulled, false);
    const material = mesh.material;
    assert.equal(material.blending, THREE.AdditiveBlending);
    assert.ok(material.transparent && material.depthTest && !material.depthWrite && !material.fog);
    const shapes = material.uniforms.uShapes.value;
    assert.ok(shapes.isDataTexture && shapes.image.width === 32 && shapes.image.height === 96, 'a small DataTexture of the three lamp kinds');
    assert.match(material.vertexShader, /min\(aLampA\.w \* pxPerM, aLampB\.x \* uViewportWidth\)/, 'the halo is capped in viewport units');
    const instances = new Float32Array(MAX_LAMPS * LAMP_FLOATS);
    renderer.update(instances, 40, null);
    assert.equal(mesh.count, MAX_LAMPS, 'never more than 30 instances');
    renderer.update(instances, 0, null);
    assert.equal(mesh.visible, false);
    const freed = [];
    for (const resource of [mesh.geometry, material, shapes]) resource.addEventListener('dispose', () => freed.push(resource));
    renderer.dispose();
    assert.equal(mesh.parent, null, 'removed from the scene');
    assert.equal(freed.length, 3, 'geometry, material and texture freed');
});

check('raceLife lamps: from rig.descriptors, following rig.root.visible, the player skipped onboard, amber only with mirror lamps', () => {
    const scene = new THREE.Scene();
    let wearCalls = [];
    const wear = new Proxy({ veil: 0.25, wheelsOff: 2 }, {
        get(target, key) {
            if (key in target) return target[key];
            return (...args) => { wearCalls.push(String(key)); return args.length; };
        },
    });
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: () => wear });
    const camera = chaseCamera();
    const player = buildCar();
    const near = createOpp(0.5, 15, 85, 1);
    const far = createOpp(-0.5, 40, 85, 1);
    placeRig(player, { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
    placeRig(near.rig, near.sim.state);
    placeRig(far.rig, far.sim.state);
    life.attachPlayer(player);
    assert.deepEqual(wearCalls, [], 'attachPlayer (Game row 4, before the GLB) leaves raceWear alone');
    life.attachPlayerEffects(player, 'effects');
    life.attachRival(near, 0);
    life.attachRival(far, 1);
    assert.deepEqual(wearCalls, ['attachPlayer', 'attachRival', 'attachRival'], 'raceWear composed');
    const ctx = createContext(camera);
    // Flat out above 290 km/h with charge: SINGLE (derate) on both rivals once the dwell passes.
    for (let i = 0; i < 120; i++) life.frame(1 / 60, ctx);
    assert.equal(life.veil, 0.25, 'the veil is raceWear\'s');
    assert.equal(life.playerWheelsOff, 2);
    const seen = new Set();
    for (let i = 0; i < 90; i++) {
        life.frame(1 / 60, ctx);
        for (const lamp of drawnLamps(life)) seen.add(lampKey(lamp));
    }
    assert.equal(seen.size, 6, 'the two rivals\' three rear lamps each (the player at 40 m/s shows none)');
    // The drawn positions are the descriptor lamps through each rig's body.
    const expected = [];
    for (const rig of [near.rig, far.rig]) {
        for (const lamp of rig.descriptors.lamps) expected.push(new THREE.Vector3(...lamp.position).applyMatrix4(rig.body.matrixWorld));
    }
    let lampsNow = [];
    for (let i = 0; i < 90 && lampsNow.length < 6; i++) {
        life.frame(1 / 60, ctx);
        lampsNow = drawnLamps(life);
    }
    for (const lamp of lampsNow) {
        assert.ok(expected.some(point => point.distanceTo(new THREE.Vector3(...lamp.position)) < 1e-5), 'a lamp at its descriptor position');
        assert.notEqual(lamp.kind, LAMP_KIND.AMBER, 'no amber on the procedural car');
    }
    // Hidden rigs draw nothing.
    near.rig.root.visible = false;
    far.rig.root.visible = false;
    for (let i = 0; i < 90; i++) {
        life.frame(1 / 60, ctx);
        assert.equal(drawnLamps(life).length, 0, 'lamps follow rig.root.visible');
    }
    near.rig.root.visible = true;
    far.rig.root.visible = true;
    // The player at 85 m/s: its lamps in chase, skipped onboard.
    ctx.state.vForward = 85;
    const chase = new Set();
    for (let i = 0; i < 90; i++) {
        life.frame(1 / 60, ctx);
        for (const lamp of drawnLamps(life)) chase.add(lampKey(lamp));
    }
    assert.equal(chase.size, 9, 'three cars in chase');
    ctx.onboard = true;
    const onboard = new Set();
    for (let i = 0; i < 90; i++) {
        life.frame(1 / 60, ctx);
        for (const lamp of drawnLamps(life)) onboard.add(lampKey(lamp));
    }
    assert.equal(onboard.size, 6, 'the player\'s own lamps are skipped onboard');
    // A P26 rival (mirror lamps 4/5) stopped on track after the start: amber.
    ctx.onboard = false;
    const p26 = createOpp(1, 25, 3, 0);
    p26.rig.descriptors = p26Descriptors();
    placeRig(p26.rig, p26.sim.state);
    life.attachRival(p26, 2);
    for (let i = 0; i < 60 * (AMBER.afterStart + 1.5); i++) life.frame(1 / 60, ctx);
    const amber = drawnLamps(life).filter(lamp => lamp.kind === LAMP_KIND.AMBER);
    assert.equal(amber.length, 2, 'the P26 car\'s two amber mirror lights');
    assert.ok(amber.every(lamp => lamp.core === 1), 'steady on');
    // detach, reset, dispose.
    wearCalls = [];
    life.detachRival(p26);
    life.setWet(true);
    life.reset();
    assert.equal(drawnLamps(life).length, 0, 'reset darkens every lamp');
    assert.equal(life.veil, 0);
    life.enterReplay();
    life.dispose();
    assert.deepEqual(wearCalls, ['detachRival', 'setWet', 'reset', 'enterReplay', 'dispose'], 'one line per method');
    assert.equal(scene.children.length, 0, 'dispose removes the lamp mesh');
});

check('raceLife replay: the player\'s lamps from the replay car; the ERS restarts on a cut; enterReplay zeroes the veil and the haze', () => {
    const scene = new THREE.Scene();
    let replays = 0;
    const wear = { veil: 0.8, wheelsOff: 0, attachPlayer() {}, attachRival() {}, detachRival() {}, setWet() {}, reset() {}, frame() {}, dispose() {}, enterReplay() { replays++; } };
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: () => wear });
    const camera = chaseCamera();
    const player = buildCar();
    placeRig(player, { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
    const rival = createOpp(0, 12, 85, 1);
    placeRig(rival.rig, rival.sim.state);
    life.attachPlayer(player);
    life.attachRival(rival, 0);
    life.frame(1 / 60, createContext(camera));
    assert.equal(life.veil, 0.8, 'live: raceWear\'s veil');
    life.enterReplay();
    assert.equal(replays, 1, 'raceWear clears the fog');
    assert.equal(life.veil, 0, 'the veil is 0 in replay');
    assert.equal(life.hazeAhead.active, false);
    const ctx = createContext(camera, { cutSerial: 1 });
    const car = { vForward: 85, throttle: 1, brake: 0, lastProgress: 0.3 };
    const lit = new Set();
    for (let i = 0; i < 120; i++) {
        life.replayFrame(1 / 60, car, ctx);
        for (const lamp of drawnLamps(life)) lit.add(lampKey(lamp));
    }
    assert.equal(lit.size, 3, 'only the player\'s three lamps (the replay car at 85 m/s flat out: derate)');
    assert.equal(life.playerErs.state, LAMP_STATE.SINGLE);
    const soc = life.playerErs.soc;
    assert.ok(soc < ERS.socStart, 'deploying');
    life.attachPlayer(player);
    life.replayFrame(1 / 60, car, ctx);
    assert.ok(life.playerErs.soc < soc, 'attaching the same rig again (the GLB landing) keeps its ERS');
    ctx.cutSerial = 2;
    life.replayFrame(1 / 60, car, ctx);
    assert.ok(life.playerErs.soc > soc, 'a cut restarts the ERS at 3.4 MJ');
});

check('raceLife: the player\'s lamps and ERS run from attachPlayer alone (no GLB, no raceWear); sinceLaunch is the player\'s carLife edge', () => {
    const scene = new THREE.Scene();
    let wearAttached = 0;
    const wear = { veil: 0, wheelsOff: 0, attachPlayer() { wearAttached++; }, attachRival() {}, detachRival() {}, setWet() {}, reset() {}, frame() {}, dispose() {}, enterReplay() {} };
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: () => wear });
    const camera = chaseCamera();
    const player = buildCar();
    placeRig(player, { x: 0, z: 0, heading: 0, vForward: 85, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
    life.attachPlayer(player);
    const ctx = createContext(camera);
    ctx.state.vForward = 85;
    const lit = new Set();
    for (let i = 0; i < 180; i++) {
        life.frame(1 / 60, ctx);
        for (const lamp of drawnLamps(life)) lit.add(lampKey(lamp));
    }
    assert.equal(wearAttached, 0, 'no raceWear before attachPlayerEffects');
    assert.equal(lit.size, 3, 'the procedural car\'s three lamps (the GLB never arrived)');
    assert.equal(life.playerErs.state, LAMP_STATE.SINGLE, 'the ERS runs');
    assert.equal(life.sinceLaunch, -1, 'no carLife state yet: -1');
    const state = createLifeState(0);
    state[LIFE_OUT.SINCE_LAUNCH] = 0.25;
    player._dyn.lifeState = state;
    life.frame(1 / 60, ctx);
    assert.equal(life.sinceLaunch, 0.25, 'seconds since the edge, from rig._dyn.lifeState');
    life.reset();
    assert.equal(life.sinceLaunch, -1, 'reset clears it');
    life.dispose();
});

check('raceLife: a P26 rival shows its descriptors\' lamps at every LOD level (the levels share the lamp positions: no far table)', () => {
    assert.ok(!/farLamps/.test(readFileSync(new URL('../../resources/js/game/raceLife.js', import.meta.url), 'utf8')), 'raceLife reads no far lamp table');
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const opp = createOpp(0, 30, 40, 0.3);
    opp.rig.descriptors = p26Descriptors();
    // car.js rig.lod (ultra D4) over three bare levels, on the P26 desktop table (15 / 80 m projected); LOD2 draws no wheels.
    opp.rig.lod = createRigLod(opp.rig, [
        { body: new THREE.Object3D(), wheels: null },
        { body: new THREE.Object3D(), wheels: null },
        { body: new THREE.Object3D(), wheels: null },
    ]);
    life.attachRival(opp, 0);
    life.setWet(true);
    const lampsAt = (z) => {
        opp.sim.state.z = z;
        placeRig(opp.rig, opp.sim.state);
        updateRigLod(opp.rig, camera);
        for (let i = 0; i < 60; i++) life.frame(1 / 60, createContext(camera, { wet: true }));
        return drawnLamps(life).map(lamp => new THREE.Vector3(...lamp.position).applyMatrix4(new THREE.Matrix4().copy(opp.rig.body.matrixWorld).invert()));
    };
    // Moving: the amber mirror lights are dark, the three rear lenses lit.
    const rear = opp.rig.descriptors.lamps.filter(lamp => lamp.kind !== 'mirror');
    const table = (lamps, drawn) => drawn.length === lamps.length && lamps.every(lamp => drawn.some(point => point.distanceTo(new THREE.Vector3(...lamp.position)) < 1e-4));
    const levels = [];
    for (const z of [12, 45, 130]) {
        const drawn = lampsAt(z);
        levels.push(opp.rig.lod.level);
        assert.ok(table(rear, drawn), `${z} m (level ${opp.rig.lod.level}): the descriptors' rear lamps`);
    }
    assert.deepEqual(levels, [0, 1, 2], 'LOD0, LOD1 and LOD2 visited');
    life.dispose();
});

check('raceLife wet: only the rain light takes the wet halo; the endplates keep the dry one, so three halos never stack (INT R4, Q16)', () => {
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const opp = createOpp(0, 30, 40, 0.3);
    life.attachRival(opp, 0);
    life.setWet(true);
    for (let i = 0; i < 90; i++) life.frame(1 / 60, createContext(camera, { wet: true }));
    const lamps = drawnLamps(life);
    const rain = lamps.filter((lamp) => lamp.kind === LAMP_KIND.RAIN);
    const endplates = lamps.filter((lamp) => lamp.kind === LAMP_KIND.ENDPLATE);
    assert.equal(rain.length, 1);
    assert.ok(endplates.length >= 2);
    const close = (a, b) => Math.abs(a - b) < 1e-6;
    assert.ok(rain[0].radius <= LAMP_HALO.rainRadius + 1e-6 && close(rain[0].cap, LAMP_HALO.wetCap), `rain: ${rain[0].radius} m, ${rain[0].cap}`);
    assert.ok(endplates.every((lamp) => close(lamp.radius, LAMP_HALO.dryRadius) && close(lamp.cap, LAMP_HALO.dryCap)), 'endplates: the dry halo');
    assert.ok(endplates.every((lamp) => close(lamp.halo, rain[0].halo)), 'at the same steady level');
    life.dispose();
});

check('The rain-light halo never reaches below the road (the tarmac cut it along a ruler-straight line, final review Q16), and stays small', () => {
    assert.ok(LAMP_HALO.rainRadius <= 0.35 && LAMP_HALO.wetCap <= 0.02 && LAMP_TIMING.wetHalo <= 0.45, 'a glow round the lamp, not a wash over the car');
    for (const [name, table] of [['P26', p26Descriptors().lamps], ['procedural', PROCEDURAL_LAMPS]]) {
        const rain = table.find((lamp) => lamp.kind === 'rain');
        assert.ok(LAMP_HALO.rainRadius < rain.position[1], `${name}: radius ${LAMP_HALO.rainRadius} under the mount height ${rain.position[1]}`);
    }
    // A lower-mounted rain light (a future car) gets a halo under its own height.
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const opp = createOpp(0, 30, 40, 0.3);
    const low = opp.rig.descriptors.lamps.map((lamp) => (lamp.kind === 'rain' ? { ...lamp, position: [lamp.position[0], 0.2, lamp.position[2]] } : lamp));
    opp.rig.descriptors = { ...opp.rig.descriptors, lamps: low };
    life.attachRival(opp, 0);
    life.setWet(true);
    for (let i = 0; i < 90; i++) life.frame(1 / 60, createContext(camera, { wet: true }));
    const rain = drawnLamps(life).find((lamp) => lamp.kind === LAMP_KIND.RAIN);
    assert.ok(rain && rain.radius < 0.2 && rain.radius > 0.15, `a 0.2 m mount: radius ${rain?.radius}`);
    life.dispose();
});

check('raceLife grid: through Game\'s own start-light formula a P26 rival\'s amber lights come on at arm and go off after the second light', () => {
    // Game.js #launchFrame's lit formula and interval, read from its source:
    // the window raceLife gets is the one Game produces (review:int:R2).
    const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');
    const interval = Number(game.match(/const LAUNCH_LIGHT_INTERVAL = ([\d.]+);/)?.[1]);
    assert.ok(interval > 0, 'LAUNCH_LIGHT_INTERVAL found in Game.js');
    assert.ok(game.includes('const lit = Math.min(5, Math.floor(launch.elapsed / LAUNCH_LIGHT_INTERVAL) + 1);'), 'Game.js still lights the first lamp at arm');
    assert.match(game, /lifeContext\.lit = lit;\s*lifeContext\.elapsed = launch\.elapsed;\s*this\.raceLife\?\.gridFrame\(dt, lifeContext\);/);
    const gameLit = (elapsed) => Math.min(5, Math.floor(elapsed / interval) + 1);
    for (const hz of [30, 60, 144]) {
        const scene = new THREE.Scene();
        const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
        const camera = chaseCamera();
        const p26 = createOpp(1, 25, 0, 0);
        p26.rig.descriptors = p26Descriptors();
        placeRig(p26.rig, p26.sim.state);
        life.attachRival(p26, 0);
        const amberCore = () => Math.max(0, ...drawnLamps(life).filter(lamp => lamp.kind === LAMP_KIND.AMBER).map(lamp => lamp.core));
        const grid = createContext(camera, { racing: false, lit: 0, elapsed: 0 });
        let peak = 0;
        let litAtPeak = 0;
        let afterThird = 0;
        // Game's clock: elapsed grows before lit is computed, like #launchFrame.
        for (let elapsed = 1 / hz; elapsed < 4 * interval; elapsed += 1 / hz) {
            grid.elapsed = elapsed;
            grid.lit = gameLit(elapsed);
            life.gridFrame(1 / hz, grid);
            if (amberCore() > peak) {
                peak = amberCore();
                litAtPeak = grid.lit;
            }
            if (grid.lit >= 3) afterThird = Math.max(afterThird, amberCore());
        }
        assert.ok(peak > 0.99 && litAtPeak === 1, `${hz} Hz: amber fully on during the first light (peak ${peak.toFixed(2)} at lit ${litAtPeak})`);
        assert.equal(afterThird, 0, `${hz} Hz: amber off once the third light is on`);
        life.dispose();
    }
    assert.equal(AMBER.gridLitBelow, 2);
});

check('raceLife composes the real raceWear on an in-memory race (Monza): lamps, veil and wear run, the race is only read', () => {
    const data = JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8'));
    const race = createRace(createSimFromData(data));
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, track: race.player.track, circuit: {}, particles: null, atmosphere: null, lowPower: false, quality: {}, visualsV2: true });
    const player = buildCar();
    life.attachPlayerEffects(player, null);
    const opps = race.opponents.map((entry, i) => {
        const opp = Object.assign(Object.create(null), { sim: entry.sim, overtakeActive: false, finishTick: null, laps: 0, rig: buildCar() });
        life.attachRival(opp, i);
        return opp;
    });
    const camera = chaseCamera();
    const ctx = createContext(camera, { race, sim: race.player, state: race.player.state, onboard: true });
    const options = { pace: 0.95, others: race.opponents.map(entry => entry.sim) };
    const input = { steer: 0, throttle: 0, brake: 0 };
    resetAutopilotDriver(race.player);
    // 30 s of racing, so the field is spread and at speed; then the race stands still while raceLife runs.
    for (let tick = 0; tick < 30 * 120; tick++) {
        driveAutopilot(race.player, input, options);
        stepRace(race, input);
    }
    const snapshot = () => JSON.stringify([race.player.state, ...race.opponents.map(entry => entry.sim.state)].map(state => [state.x, state.z, state.vForward, state.throttlePedal]));
    const before = snapshot();
    let drawn = 0;
    for (let frame = 0; frame < 30 * 60; frame++) {
        if (frame % 60 === 0) {
            assert.equal(snapshot(), before, 'raceLife never moves a car');
        }
        opps.forEach(opp => placeRig(opp.rig, opp.sim.state));
        placeRig(player, race.player.state);
        camera.position.set(race.player.state.x, 1.0, race.player.state.z);
        camera.lookAt(race.player.state.x + Math.sin(race.player.state.heading) * 50, 1.0, race.player.state.z + Math.cos(race.player.state.heading) * 50);
        camera.updateMatrixWorld(true);
        ctx.wet = frame > 15 * 60;
        life.setWet(ctx.wet);
        life.frame(1 / 60, ctx);
        drawn = Math.max(drawn, life.lampMesh.count);
        assert.ok(life.veil >= 0 && life.veil <= 1, 'raceWear\'s veil');
    }
    assert.ok(drawn > 0, 'rivals\' lamps drawn');
    life.dispose();
    assert.equal(scene.children.filter(child => child.name === 'rear-lamps').length, 0, 'dispose removes the lamps');
});

check('F8: the nearest visible rival 3.5–70 m ahead and on screen; its ellipse; the amplitude rules; the switch easing; off without the cockpit', () => {
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const player = buildCar();
    life.attachPlayer(player);
    const opps = {
        tooNear: createOpp(0, 3.5, 30, 1),
        near: createOpp(0.3, 16, 30, 1),
        mid: createOpp(-0.3, 35, 30, 0.2),
        wide: createOpp(40, 30, 30, 1),
        far: createOpp(0, 90, 30, 1),
    };
    Object.values(opps).forEach((opp, i) => {
        placeRig(opp.rig, opp.sim.state);
        life.attachRival(opp, i);
    });
    const ctx = createContext(camera, { onboard: true });
    for (let i = 0; i < 150; i++) life.frame(1 / 60, ctx);
    const haze = life.hazeAhead;
    assert.ok(haze.active, 'a target');
    const point = new THREE.Vector3(...opps.near.rig.descriptors.hazePoint).applyMatrix4(opps.near.rig.body.matrixWorld);
    const view = point.clone().applyMatrix4(camera.matrixWorldInverse);
    const ndc = point.clone().project(camera);
    assert.ok(Math.abs(haze.depth - -view.z) < 1e-4, `the nearest in range: depth ${haze.depth} vs ${-view.z}`);
    assert.ok(Math.abs(haze.uv[0] - (ndc.x * 0.5 + 0.5)) < 1e-4 && Math.abs(haze.uv[1] - (ndc.y * 0.5 + 0.5)) < 1e-4, 'its UV centre');
    assert.ok(Math.abs(haze.radii[0] - (HAZE.halfWidth * camera.projectionMatrix.elements[0]) / (2 * -view.z)) < 1e-5, 'the ellipse is ±0.8 m wide at its depth');
    const depth = -view.z;
    const ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const expected = (HAZE.heatBase + HAZE.heatThrottle) * ramp(3.5, 7, depth) * (1 - ramp(40, 70, depth)) * (1 + (HAZE.slowDown - 1) * ramp(20, 80, 30));
    assert.ok(Math.abs(haze.amp - expected) < 1e-3, `amplitude ${haze.amp} vs ${expected}`);
    // Rules: wet ×0.25, night ×0.8, reduced motion ×0.5.
    for (const [key, factor] of [['wet', HAZE.wet], ['night', HAZE.night], ['reducedMotion', HAZE.reducedMotion]]) {
        ctx[key] = true;
        for (let i = 0; i < 60; i++) life.frame(1 / 60, ctx);
        assert.ok(Math.abs(haze.amp / expected - factor) < 2e-3, `${key}: ×${(haze.amp / expected).toFixed(3)}`);
        ctx[key] = false;
        for (let i = 0; i < 60; i++) life.frame(1 / 60, ctx);
    }
    // The near car recovers: down over 0.12 s, then the next one (mid) up over 0.2 s.
    opps.near.sim.recovering = true;
    const trace = [];
    for (let i = 0; i < 90; i++) {
        life.frame(1 / 60, ctx);
        trace.push({ t: (i + 1) / 60, amp: haze.amp, depth: haze.depth });
    }
    const switched = trace.find(row => Math.abs(row.depth - depth) > 5);
    assert.ok(switched && switched.t >= HAZE.switchDown - 1 / 60 && switched.t <= HAZE.switchDown + 2 / 60, `switched after ${switched?.t} s`);
    assert.ok(trace.slice(0, Math.round(switched.t * 60) - 1).every((row, i, rows) => i === 0 || row.amp <= rows[i - 1].amp + 1e-9), 'the amplitude only falls before the switch');
    const midView = new THREE.Vector3(...opps.mid.rig.descriptors.hazePoint).applyMatrix4(opps.mid.rig.body.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    assert.ok(Math.abs(trace.at(-1).depth - -midView.z) < 1e-4, 'the mid car is the new target (the wide one is off screen, the far one out of range)');
    // Hidden, not onboard, lowPower: none.
    opps.mid.rig.root.visible = false;
    for (let i = 0; i < 60; i++) life.frame(1 / 60, ctx);
    assert.equal(haze.active, false, 'no visible target: none');
    ctx.onboard = false;
    life.frame(1 / 60, ctx);
    assert.equal(haze.active, false, 'chase view: none');
    const phone = createRaceLife({ scene, visualsV2: true, lowPower: true, createRaceWear: null });
    phone.attachRival(opps.far, 0);
    phone.frame(1 / 60, createContext(camera, { onboard: true }));
    assert.equal(phone.hazeAhead.active, false, 'phones: none (no post pass)');
    // The grid: heat from the rival's revs.
    opps.near.sim.recovering = false;
    opps.mid.rig.root.visible = true;
    const grid = createContext(camera, { onboard: true, racing: false, lit: 3, elapsed: 2.7 });
    for (let i = 0; i < 60; i++) life.gridFrame(1 / 60, grid);
    assert.ok(haze.active && haze.amp > 0, 'the grid heats the car ahead');
    life.reset();
    assert.equal(haze.active, false, 'reset clears the haze');
    life.dispose();
    phone.dispose();
});

// ── Lenses (car wave 5, W5-4 / W5-5) ─────────────────────────────────────
/**
 * A rig.lens as car.js gives a template rig one: `colours` (the paint's live
 * uLightColour, rgb per light id 0..5) and `full` (the full lens colours).
 * Distinct, non-zero values per channel, so a write to the wrong id shows.
 */
function createLens() {
    const full = new Float32Array(18);
    for (let i = 0; i < full.length; i++) full[i] = 0.3 + 0.17 * i;
    return { colours: Float32Array.from(full), full };
}

/** A P26 race entry (lamp ids 1 rain, 2 / 3 endplates, 4 / 5 mirrors) whose rig has a lens. */
function createLensOpp(x, z, speed = 40, throttle = 1, descriptors = p26Descriptors()) {
    const opp = createOpp(x, z, speed, throttle);
    opp.rig.descriptors = descriptors;
    opp.rig.lens = createLens();
    placeRig(opp.rig, opp.sim.state);
    return opp;
}

/** The lens colour W5-4 asks for, computed the way raceLife does (bit-exact against it). */
function lensColour(full, level) {
    return Math.fround(full * (LENS.off + (1 - LENS.off) * level));
}

/** Each lamp's lens level now, by light id: (colour / full − off) / (1 − off), the three channels agreeing. */
function lensLevels(rig) {
    const { colours, full } = rig.lens;
    const levels = new Map();
    for (const lamp of rig.descriptors.lamps) {
        const at = lamp.id * 3;
        const channels = [0, 1, 2].map(c => (colours[at + c] / full[at + c] - LENS.off) / (1 - LENS.off));
        assert.ok(Math.max(...channels) - Math.min(...channels) < 1e-5, `id ${lamp.id}: one level on all three channels (${channels})`);
        levels.set(lamp.id, channels[0]);
    }
    return levels;
}

const GLOW_KIND = { rain: LAMP_KIND.RAIN, endplate: LAMP_KIND.ENDPLATE, mirror: LAMP_KIND.AMBER };

/**
 * The lens never disagrees with the glow: for every lamp of each rig, the
 * lens colour is full × (off + (1 − off) × the level its glow instance draws
 * (the core for the rain light and the endplates, the amber level for the
 * mirror lights; 0 for a lamp the renderer skipped as dark)). Light ids
 * without a lamp keep their colour.
 */
function assertLensFollowsGlow(life, rigs, label) {
    const drawn = drawnLamps(life);
    for (const rig of rigs) {
        const { colours, full } = rig.lens;
        const ids = new Set();
        for (const lamp of rig.descriptors.lamps) {
            ids.add(lamp.id);
            const world = new THREE.Vector3(...lamp.position).applyMatrix4(rig.body.matrixWorld);
            const glow = drawn.find(d => d.kind === GLOW_KIND[lamp.kind] && world.distanceTo(new THREE.Vector3(...d.position)) < 1e-4);
            const level = glow ? glow.core : 0;
            for (let c = 0; c < 3; c++) {
                const at = lamp.id * 3 + c;
                const expected = full[at] * (LENS.off + (1 - LENS.off) * level);
                assert.ok(Math.abs(colours[at] - expected) <= 1e-6 * Math.max(1, expected),
                    `${label}: id ${lamp.id} (${lamp.kind}) lens ${colours[at]} vs ${expected} at glow level ${level}`);
            }
        }
        for (let id = 0; id * 3 < colours.length; id++) {
            if (!ids.has(id)) {
                for (let c = 0; c < 3; c++) assert.equal(colours[id * 3 + c], full[id * 3 + c], `${label}: id ${id} has no lamp, its lens is untouched`);
            }
        }
    }
}

/** A lamp machine stepped like raceLife's stepCar under a forced state (the reference for the lens). */
function createReferenceLamp() {
    const buf = new Float64Array(LAMP_STRIDE);
    resetLamp(buf, 0);
    return {
        step(dt, state, reducedMotion, wet, amber) {
            buf[LAMP_IN.DT] = dt;
            stepLamp(buf, 0, state, reducedMotion, wet);
            stepAmber(buf, 0, amber);
        },
        get core() { return buf[LAMP_OUT.CORE]; },
        get amber() { return buf[LAMP_OUT.AMBER]; },
    };
}

/** The lens colours equal the formula over the reference machine's levels, bit for bit. */
function assertLensIsReference(rig, reference, label) {
    const { colours, full } = rig.lens;
    for (const lamp of rig.descriptors.lamps) {
        const level = lamp.kind === 'mirror' ? reference.amber : reference.core;
        for (let c = 0; c < 3; c++) {
            const at = lamp.id * 3 + c;
            assert.equal(colours[at], lensColour(full[at], level), `${label}: id ${lamp.id} (${lamp.kind}) at level ${level}`);
        }
    }
}

/** The ids of the rig's red lamps (rain light, endplates): the ones the ERS pattern drives. */
const redIds = rig => rig.descriptors.lamps.filter(lamp => lamp.kind !== 'mirror').map(lamp => lamp.id);

check('Lenses (W5-4): every frame each lamp\'s lens is full × (0.12 + 0.88 × the level its glow draws), by the descriptors\' light ids — grid, live (dry, wet, ERS patterns, amber), replay (the player only)', () => {
    assert.equal(LENS.off, 0.12);
    assert.ok(Object.isFrozen(LENS));
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const player = buildCar();
    player.descriptors = p26Descriptors();
    player.lens = createLens();
    placeRig(player, { x: 0, z: 0, heading: 0, vForward: 85, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
    const fast = createLensOpp(0.5, 15, 85, 1);
    const slow = createLensOpp(-1, 25, 3, 0);
    // Light ids are the descriptors', never fixed: the same lamps on other ids.
    const remap = { 1: 5, 2: 0, 3: 4, 4: 1, 5: 2 };
    const shuffled = p26Descriptors();
    const shuffledOpp = createLensOpp(1.5, 35, 85, 1, { ...shuffled, lamps: shuffled.lamps.map(lamp => ({ ...lamp, id: remap[lamp.id] })) });
    // Rigs without a lens (the procedural car; P26 descriptors, so only the missing lens stops the writer).
    const noLens = createOpp(-1.5, 45, 85, 1);
    noLens.rig.descriptors = p26Descriptors();
    noLens.rig.lens = null;
    placeRig(noLens.rig, noLens.sim.state);
    const oldRig = createOpp(2, 55, 85, 1);
    oldRig.rig.descriptors = p26Descriptors();
    delete oldRig.rig.lens;
    placeRig(oldRig.rig, oldRig.sim.state);
    const lensRigs = [player, fast.rig, slow.rig, shuffledOpp.rig];
    life.attachPlayer(player);
    [fast, slow, shuffledOpp, noLens, oldRig].forEach((opp, i) => life.attachRival(opp, i));
    // Attached: every lamp's lens is dark (the lamps are, and no frame has run yet).
    for (const rig of lensRigs) {
        for (const [id, level] of lensLevels(rig)) assert.ok(Math.abs(level) < 1e-6, `attach: id ${id} dark (${level})`);
    }
    assertLensFollowsGlow(life, lensRigs, 'attach');

    // Grid, through Game's start-light formula: the amber mirror lights at arm, then off.
    const grid = createContext(camera, { racing: false, lit: 0, elapsed: 0 });
    let amberSeen = 0;
    for (let frame = 1; frame <= 150; frame++) {
        grid.elapsed = frame / 60;
        grid.lit = Math.min(5, Math.floor(grid.elapsed / 1.0) + 1);
        life.gridFrame(1 / 60, grid);
        assertLensFollowsGlow(life, lensRigs, `grid frame ${frame}`);
        amberSeen = Math.max(amberSeen, lensLevels(fast.rig).get(4));
    }
    assert.ok(amberSeen > 0.99, `the grid lit the mirror lenses (${amberSeen})`);

    // Live: flat out (ERS derate pattern), a car stopped after the start (amber), dry then wet.
    const ctx = createContext(camera);
    ctx.state.vForward = 85;
    let pulses = 0;
    let previous = 0;
    for (let frame = 1; frame <= 60 * 8; frame++) {
        if (frame === 60 * 5) life.setWet(true);
        ctx.wet = frame >= 60 * 5;
        life.frame(1 / 60, ctx);
        assertLensFollowsGlow(life, lensRigs, `live frame ${frame}`);
        const rain = lensLevels(fast.rig).get(1);
        if (previous < 0.5 && rain >= 0.5) pulses++;
        previous = rain;
    }
    assert.ok(pulses >= 3, `the ERS pattern pulsed the rain lens (${pulses} pulses)`);
    assert.ok(lensLevels(slow.rig).get(5) > 0.99, 'the stopped car\'s mirror lenses are lit (amber)');
    assert.equal(noLens.rig.lens, null, 'a rig with lens null keeps it');
    assert.ok(!('lens' in oldRig.rig), 'a rig without the field gets none');

    // A lens that appears or is replaced (the GLB landing on the same rig) is written on the next frame.
    life.setWet(false);
    ctx.wet = false;
    ctx.state.vForward = 40;
    life.forcedLampState = LAMP_STATE.NONE;
    for (let i = 0; i < 120; i++) life.frame(1 / 60, ctx);
    player.lens = createLens();
    life.frame(1 / 60, ctx);
    assertLensFollowsGlow(life, [player], 'a replaced lens');
    assert.ok(redIds(player).every(id => lensLevels(player).get(id) < 1e-6), 'the new lens is written dark at once (its levels did not change)');
    life.forcedLampState = -1;

    // Replay: only the player's lens runs; the rivals (hidden in replay) keep theirs.
    life.enterReplay();
    const frozen = [fast.rig, slow.rig, shuffledOpp.rig].map(rig => Float32Array.from(rig.lens.colours));
    const replayCtx = createContext(camera, { cutSerial: 1 });
    const car = { vForward: 85, throttle: 1, brake: 0, lastProgress: 0.3 };
    let replayPulses = 0;
    previous = 0;
    for (let frame = 1; frame <= 60 * 4; frame++) {
        life.replayFrame(1 / 60, car, replayCtx);
        assertLensFollowsGlow(life, [player], `replay frame ${frame}`);
        const rain = lensLevels(player).get(1);
        if (previous < 0.5 && rain >= 0.5) replayPulses++;
        previous = rain;
    }
    assert.ok(replayPulses >= 2, `the replay car's pattern pulsed the player's lens (${replayPulses})`);
    [fast.rig, slow.rig, shuffledOpp.rig].forEach((rig, i) => assert.deepEqual(rig.lens.colours, frozen[i], 'a rival\'s lens is not written in replay'));

    // reset: dark lamps and dark lenses at once.
    life.reset();
    for (const rig of lensRigs) {
        for (const lamp of rig.descriptors.lamps) assert.ok(Math.abs(lensLevels(rig).get(lamp.id)) < 1e-6, `reset: id ${lamp.id} dark`);
    }

    // attachPlayer(null) detaches the player: every path skips it and nothing throws;
    // attaching the rig again writes its (meanwhile replaced) lens at once.
    life.forcedLampState = LAMP_STATE.FAST;
    life.attachPlayer(null);
    const detached = Float32Array.from(player.lens.colours);
    for (let frame = 0; frame < 60; frame++) {
        life.gridFrame(1 / 60, grid);
        life.frame(1 / 60, ctx);
        life.replayFrame(1 / 60, car, replayCtx);
    }
    life.reset();
    assert.deepEqual(player.lens.colours, detached, 'a detached player\'s lens is not written');
    player.lens = createLens();
    life.attachPlayer(player);
    assert.ok(redIds(player).every(id => lensLevels(player).get(id) < 1e-6), 'the re-attached rig\'s lens is written dark at once');
    life.forcedLampState = -1;
    life.dispose();
});

check('Lenses (W5-5): a forced FAST pattern for 10 s at 30, 60 and 144 Hz, dry and wet: the lens is the limited core bit for bit, and its upward crossings of half its range are ≤ 3 in every 1 s window (live and replay)', () => {
    // The pattern starts at once and ends with 2 s of none, so the wet runs cover a
    // reset in the wet and a pattern ending. While KNOWN_WET_CORE_GAP is open (see
    // there) the lens, which is the core, shares the core's two uncounted wet rises:
    // the wet base then settles for 1 s of none first and the pattern holds to the end.
    for (const hz of [30, 60, 144]) {
        for (const wetTrack of [false, true]) {
            const settle = wetTrack && KNOWN_WET_CORE_GAP ? 1 : 0;
            const frames = (settle + 10 + (KNOWN_WET_CORE_GAP ? 0 : 2)) * hz;
            const stateAt = frame => (frame < settle * hz || frame >= (settle + 10) * hz ? LAMP_STATE.NONE : LAMP_STATE.FAST);
            const scene = new THREE.Scene();
            const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
            const camera = chaseCamera();
            const player = buildCar();
            player.descriptors = p26Descriptors();
            player.lens = createLens();
            placeRig(player, { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
            const rival = createLensOpp(0.5, 15, 40, 1);
            life.attachPlayer(player);
            life.attachRival(rival, 0);
            life.setWet(wetTrack);
            const ctx = createContext(camera, { wet: wetTrack });
            const references = { player: createReferenceLamp(), rival: createReferenceLamp() };
            const crossings = { player: new Map(), rival: new Map() };
            const previous = { player: new Map(), rival: new Map() };
            let clock = 0;
            const record = (name, rig) => {
                const levels = lensLevels(rig);
                for (const id of redIds(rig)) {
                    if (!crossings[name].has(id)) crossings[name].set(id, []);
                    if ((previous[name].get(id) ?? 0) < 0.5 && levels.get(id) >= 0.5) crossings[name].get(id).push(clock);
                    previous[name].set(id, levels.get(id));
                }
            };
            for (let frame = 0; frame < frames; frame++) {
                clock += 1 / hz;
                const state = stateAt(frame);
                life.forcedLampState = state;
                life.frame(1 / hz, ctx);
                references.player.step(1 / hz, state, false, wetTrack, false);
                references.rival.step(1 / hz, state, false, wetTrack, false);
                assertLensIsReference(player, references.player, `${hz} Hz live player`);
                assertLensIsReference(rival.rig, references.rival, `${hz} Hz live rival`);
                record('player', player);
                record('rival', rival.rig);
            }
            for (const name of ['player', 'rival']) {
                for (const [id, times] of crossings[name]) {
                    assert.ok(times.length >= 20, `${hz} Hz ${wetTrack ? 'wet' : 'dry'} ${name} id ${id}: the pattern flashes (${times.length} in 10 s)`);
                    assert.ok(densest(times, 1.0) <= 3, `${hz} Hz ${wetTrack ? 'wet' : 'dry'} ${name} id ${id}: ${densest(times, 1.0)} crossings in a 1 s window`);
                }
            }
            // The replay car through replayFrame: the same limiter on the player's lens. The
            // lamps run on into the replay (its first frame is a cut: only the ERS restarts),
            // so the reference, the clock and the crossings carry on from the live run and
            // the windows span the switch. The wet base is lit by then: no settle.
            life.enterReplay();
            const replayCtx = createContext(camera, { cutSerial: 1, wet: wetTrack });
            const car = { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.3 };
            const replayFrames = (10 + (KNOWN_WET_CORE_GAP ? 0 : 2)) * hz;
            const liveCrossings = new Map([...crossings.player].map(([id, times]) => [id, times.length]));
            for (let frame = 0; frame < replayFrames; frame++) {
                clock += 1 / hz;
                const state = frame < 10 * hz ? LAMP_STATE.FAST : LAMP_STATE.NONE;
                life.forcedLampState = state;
                life.replayFrame(1 / hz, car, replayCtx);
                references.player.step(1 / hz, state, false, wetTrack, false);
                assertLensIsReference(player, references.player, `${hz} Hz replay`);
                record('player', player);
            }
            for (const [id, times] of crossings.player) {
                const inReplay = times.length - liveCrossings.get(id);
                assert.ok(inReplay >= 20 && densest(times, 1.0) <= 3, `${hz} Hz replay id ${id}: ${inReplay} crossings, ${densest(times, 1.0)} in a 1 s window (live and replay)`);
            }
            life.dispose();
        }
    }
});

check('raceLife replay: the lamps run on through a cut (only the ERS restarts) — wet, FAST through two cuts at every phase of its cycle, 30/60/144 Hz: the red lenses never drop under wetLow at a cut and no 1 s window holds a 4th upward half-range crossing', () => {
    // A reset at the cut forgot the flashes just before it and faded the wet base in from
    // dark: a 4th crossing within 1 s. 'until' (the pattern ending at the cut, as when the
    // restarted ERS shows none) waits for KNOWN_WET_CORE_GAP: the pattern end is that gap.
    const variants = KNOWN_WET_CORE_GAP ? ['through'] : ['through', 'until'];
    for (const hz of RATES) {
        let worst = 0;
        let lowest = 1;
        for (const variant of variants) {
            for (let k = 0; k < 36; k++) {
                const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
                const player = buildCar();
                player.descriptors = p26Descriptors();
                player.lens = createLens();
                placeRig(player, { x: 0, z: 0, heading: 0, vForward: 60, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
                life.attachPlayer(player);
                life.setWet(true);
                life.enterReplay();
                const ctx = createContext(chaseCamera(), { cutSerial: 1, wet: true });
                const car = { vForward: 60, throttle: 0, brake: 0, lastProgress: 0.3 };
                const cuts = [3 + k * 0.01, 4.37 + k * 0.01];
                const crossings = new Map(redIds(player).map(id => [id, []]));
                const previous = new Map();
                let clock = 0;
                for (let frame = 0; frame < 7 * hz; frame++) {
                    clock += 1 / hz;
                    const cutsDone = cuts.filter(t => clock >= t).length;
                    ctx.cutSerial = 1 + cutsDone;
                    // The wet base settles first (1 s of none): a session start in the wet is KNOWN_WET_CORE_GAP's.
                    life.forcedLampState = clock <= 1 || (variant === 'until' && cutsDone > 0) ? LAMP_STATE.NONE : LAMP_STATE.FAST;
                    life.replayFrame(1 / hz, car, ctx);
                    const levels = lensLevels(player);
                    for (const id of redIds(player)) {
                        if ((previous.get(id) ?? 0) < 0.5 && levels.get(id) >= 0.5) crossings.get(id).push(clock);
                        previous.set(id, levels.get(id));
                        if (clock > 1) lowest = Math.min(lowest, levels.get(id));
                    }
                }
                for (const times of crossings.values()) worst = Math.max(worst, densest(times, 1.0));
                life.dispose();
            }
        }
        assert.ok(lowest >= LAMP_TIMING.wetLow - 1e-6, `${hz} Hz: a red lens dropped to ${lowest.toFixed(3)} at a cut`);
        assert.ok(worst <= LAMP_TIMING.maxOnsets, `${hz} Hz: ${worst} upward half-range crossings in a 1 s window across a cut`);
    }
});

check('Lenses (W5-5): reduced motion — no pulse, the level moves at most 1/steadyFade per second; wet — never below wetLow once the wet base is in; flicker-safe — the reduced-motion lamps (the toggle promises no flashing)', () => {
    const run = ({ hz = 60, reducedMotion = false, wetTrack = false, flickerSafe = false, schedule }) => {
        const scene = new THREE.Scene();
        const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
        const camera = chaseCamera();
        const rival = createLensOpp(0.5, 15, 40, 1);
        life.attachRival(rival, 0);
        life.setWet(wetTrack);
        life.setFlickerSafe(flickerSafe);
        const ctx = createContext(camera, { wet: wetTrack, reducedMotion });
        const trace = [];
        let clock = 0;
        for (const [seconds, state] of schedule) {
            life.forcedLampState = state;
            for (let frame = 0; frame < Math.round(seconds * hz); frame++) {
                clock += 1 / hz;
                life.frame(1 / hz, ctx);
                trace.push({ t: clock, levels: lensLevels(rival.rig), colours: Float32Array.from(rival.rig.lens.colours) });
            }
        }
        life.dispose();
        return { trace, ids: redIds(rival.rig) };
    };
    // Reduced motion: FAST, then none, then DOUBLE.
    const schedule = [[4, LAMP_STATE.FAST], [2, LAMP_STATE.NONE], [3, LAMP_STATE.DOUBLE]];
    for (const hz of [30, 60]) {
        const { trace, ids } = run({ hz, reducedMotion: true, schedule });
        const limit = 1 / LAMP_TIMING.steadyFade / hz + 1e-6;
        for (const id of ids) {
            let reversals = 0;
            let direction = 0;
            for (let i = 1; i < trace.length; i++) {
                const step = trace[i].levels.get(id) - trace[i - 1].levels.get(id);
                assert.ok(Math.abs(step) <= limit, `${hz} Hz id ${id}: ${step.toFixed(4)} in one frame (≤ ${limit.toFixed(4)})`);
                const sign = step > 1e-7 ? 1 : step < -1e-7 ? -1 : 0;
                if (sign !== 0 && direction !== 0 && sign !== direction) reversals++;
                if (sign !== 0) direction = sign;
            }
            // Up to the steady core, down to dark, up again: two turns, never a pulse.
            assert.ok(reversals <= 2, `${hz} Hz id ${id}: ${reversals} reversals`);
            const peak = Math.max(...trace.map(row => row.levels.get(id)));
            assert.ok(Math.abs(peak - LAMP_TIMING.steadyCore) < 1e-5, `${hz} Hz id ${id}: the steady core ${peak}`);
        }
    }
    // Wet: once the base is in (wetIn), the red lenses never drop below wetLow, whatever the pattern.
    for (const hz of [30, 60]) {
        const { trace, ids } = run({ hz, wetTrack: true, schedule: [[4, LAMP_STATE.FAST], [3, LAMP_STATE.DOUBLE], [3, LAMP_STATE.SINGLE]] });
        for (const id of ids) {
            const after = trace.filter(row => row.t >= LAMP_TIMING.wetIn + 1e-9);
            const lowest = Math.min(...after.map(row => row.levels.get(id)));
            assert.ok(lowest >= LAMP_TIMING.wetLow - 1e-5, `${hz} Hz wet id ${id}: lowest ${lowest} (wetLow ${LAMP_TIMING.wetLow})`);
            assert.ok(Math.max(...after.map(row => row.levels.get(id))) > 0.99, `${hz} Hz wet id ${id}: the pattern still swings up`);
        }
    }
    // „Без мигащи ефекти" draws the lenses exactly as reduced motion does: steady, never a pulse.
    for (const wetTrack of [false, true]) {
        const still = run({ wetTrack, reducedMotion: true, schedule: [[5, LAMP_STATE.FAST], [3, LAMP_STATE.SINGLE]] });
        const safe = run({ wetTrack, flickerSafe: true, schedule: [[5, LAMP_STATE.FAST], [3, LAMP_STATE.SINGLE]] });
        const plain = run({ wetTrack, schedule: [[5, LAMP_STATE.FAST], [3, LAMP_STATE.SINGLE]] });
        assert.equal(still.trace.length, safe.trace.length);
        still.trace.forEach((row, i) => assert.deepEqual(safe.trace[i].colours, row.colours, `flicker-safe = reduced motion, frame ${i}`));
        assert.ok(plain.trace.some((row, i) => row.colours.some((value, k) => value !== safe.trace[i].colours[k])), 'without it the pattern still pulses');
    }
});

check('Lenses: with visualsV2 false nothing writes (the lenses keep their full colour); the rescue tier still writes them from its CPU lamp machine', () => {
    const camera = chaseCamera();
    const off = createRaceLife({ scene: new THREE.Scene(), visualsV2: false });
    const player = buildCar();
    player.descriptors = p26Descriptors();
    player.lens = createLens();
    const rival = createLensOpp(0.5, 15, 3, 0);
    off.attachPlayer(player);
    off.attachPlayerEffects(player, null);
    off.attachRival(rival, 0);
    off.forcedLampState = LAMP_STATE.FAST;
    off.setWet(true);
    for (let i = 0; i < 60; i++) {
        off.gridFrame(1 / 60, createContext(camera, { racing: false }));
        off.frame(1 / 60, createContext(camera));
        off.replayFrame(1 / 60, { vForward: 85, throttle: 1, brake: 0, lastProgress: 0.1 }, createContext(camera));
    }
    off.reset();
    off.dispose();
    for (const rig of [player, rival.rig]) assert.deepEqual(rig.lens.colours, rig.lens.full, 'full colour (the wave-4 look)');
    // Rescue (renderTier R): no lamp mesh, the lens still follows the machine (harmless: car-rescue does not read it).
    const rescue = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null, renderTier: 'R' });
    const opp = createLensOpp(0.5, 15, 40, 1);
    rescue.attachRival(opp, 0);
    rescue.forcedLampState = LAMP_STATE.FAST;
    const reference = createReferenceLamp();
    for (let i = 0; i < 120; i++) {
        rescue.frame(1 / 60, createContext(camera));
        reference.step(1 / 60, LAMP_STATE.FAST, false, false, false);
        assertLensIsReference(opp.rig, reference, `rescue frame ${i}`);
    }
    assert.equal(rescue.lampMesh, null);
    rescue.dispose();
});

// ── Allocation ───────────────────────────────────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    const bare = probeAllocations(self, 'bare');
    const pure = probeAllocations(self, 'pure');
    const race = probeAllocations(self, 'race');
    const lens = probeAllocations(self, 'lens', { atMost: bare + 0.5 });
    const leak = probeAllocations(self, 'leak');
    check(`stepErs/stepLamp/stepAmber and raceLife.frame (6 cars, lamps, haze) allocate nothing (${pure.toFixed(1)} and ${race.toFixed(1)} against ${bare.toFixed(1)} B a frame; control ${leak.toFixed(1)})`, () => {
        assert.ok(leak - bare >= BOXED_DOUBLE, 'The control must allocate, or the probe proves nothing.');
        assert.ok(pure - bare <= 0.5, `pure steps: ${(pure - bare).toFixed(1)} B a frame`);
        assert.ok(race - bare <= 0.5, `raceLife.frame: ${(race - bare).toFixed(1)} B a frame`);
    });
    check(`Lenses: raceLife's frame, grid and replay paths writing four cars' lenses under cycling patterns allocate nothing (${lens.toFixed(1)} against ${bare.toFixed(1)} B a frame)`, () => {
        assert.ok(lens - bare <= 0.5, `lens writes: ${(lens - bare).toFixed(1)} B a frame`);
    });
}

// ── GPU: lamp sizes on WebGL ─────────────────────────────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { LAMP_FIELD, LAMP_FLOATS, LAMP_HALO, LAMP_KIND, LAMP_TIMING, MAX_LAMPS, createLampRenderer } from '/game/rearLights.js';

try {
    const W = 800;
    const H = 450;
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const gl = renderer.getContext();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0, 0, 0);
    const lamps = createLampRenderer({ scene });
    const camera = new THREE.PerspectiveCamera(55.3, W / H, 0.05, 2000);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateMatrixWorld(true);
    renderer.compile(scene, camera);
    const instances = new Float32Array(MAX_LAMPS * LAMP_FLOATS);

    /**
     * One lamp straight ahead at a distance, on a width × height canvas (the
     * camera's vertical FOV stays 55.3°): the lit pixels' largest distance
     * from the centre, their count, the brightest red and the lit extent
     * across (x) and up (y), in pixels.
     */
    function shoot(distance, { core, halo, radius, cap, facing = 1, kind = LAMP_KIND.RAIN, halfSize = [0.03, 0.02], width = W, height = H }) {
        if (width !== renderer.domElement.width || height !== renderer.domElement.height) {
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        }
        instances.fill(0);
        instances.set([0, 0, -distance], LAMP_FIELD.POSITION);
        instances.set([0, 0, facing], LAMP_FIELD.AXIS);
        instances[LAMP_FIELD.KIND] = kind;
        instances[LAMP_FIELD.CORE] = core;
        instances[LAMP_FIELD.HALO] = halo;
        instances[LAMP_FIELD.HALO_RADIUS] = radius;
        instances[LAMP_FIELD.HALO_CAP] = cap;
        instances[LAMP_FIELD.HALF_WIDTH] = halfSize[0];
        instances[LAMP_FIELD.HALF_HEIGHT] = halfSize[1];
        lamps.update(instances, 1, null);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let reach = 0;
        let lit = 0;
        let brightest = 0;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const red = pixels[(y * width + x) * 4];
                if (red > 1) {
                    lit++;
                    reach = Math.max(reach, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2));
                    brightest = Math.max(brightest, red);
                    minX = Math.min(minX, x);
                    maxX = Math.max(maxX, x);
                    minY = Math.min(minY, y);
                    maxY = Math.max(maxY, y);
                }
            }
        }
        return { reach, lit, brightest, across: lit > 0 ? maxX - minX + 1 : 0, up: lit > 0 ? maxY - minY + 1 : 0 };
    }

    // The lens itself (the core, no halo) at the same distance: since step 6 the 0.6% cap is smaller than a
    // lamp 1.5 m away, so the halo may reach no farther than the larger of the two.
    const lens = shoot(1.5, { core: 1, halo: 0, radius: 0, cap: 0 });
    const dry = shoot(1.5, { core: 1, halo: 1, radius: LAMP_HALO.dryRadius, cap: LAMP_HALO.dryCap });
    record('a flashing dry halo 1.5 m away stays within ' + (LAMP_HALO.dryCap * 100).toFixed(1) + '% of the viewport width (or the lens, where that is larger)',
        dry.lit > 0 && dry.reach <= Math.max(LAMP_HALO.dryCap * W, lens.reach) + 1.5,
        dry.reach.toFixed(1) + ' px vs ' + (LAMP_HALO.dryCap * W).toFixed(1) + ' px cap (lens ' + lens.reach.toFixed(1) + ' px), ' + dry.lit + ' px lit');
    const wet = shoot(1.5, { core: 1, halo: LAMP_TIMING.wetHalo, radius: LAMP_HALO.rainRadius, cap: LAMP_HALO.wetCap });
    record('the steady wet halo 1.5 m away stays within 1.8% of the viewport width', wet.lit > 0 && wet.reach <= LAMP_HALO.wetCap * W + 1.5,
        wet.reach.toFixed(1) + ' px vs ' + (LAMP_HALO.wetCap * W).toFixed(1) + ' px cap');
    const far = shoot(300, { core: 1, halo: 1, radius: LAMP_HALO.dryRadius, cap: LAMP_HALO.dryCap });
    record('a lamp 300 m away still lights a pixel (the 1.3 px core)', far.lit >= 1 && far.brightest > 8, far.lit + ' px, brightest ' + far.brightest);
    // The endplate strip (2 × 14 cm) at 1080p: each axis grows to the 1.3 px
    // minimum on its own, so a far strip is a small dot, never a bar taller
    // than the lamp (the core alone: the halo is a separate, capped disc).
    const FULL_W = 1920;
    const FULL_H = 1080;
    const pxPerMetre = FULL_H / 2 / Math.tan((55.3 / 2) * Math.PI / 180);
    const strip = [0.01, 0.07];
    const sizes = [];
    let stripOk = true;
    for (const distance of [5, 10, 25, 50, 100, 200, 300]) {
        const shot = shoot(distance, { core: 1, halo: 0, radius: 0, cap: 0, kind: LAMP_KIND.ENDPLATE, halfSize: strip, width: FULL_W, height: FULL_H });
        const tall = 2 * strip[1] * pxPerMetre / distance;
        const wide = 2 * strip[0] * pxPerMetre / distance;
        sizes.push(distance + ' m ' + shot.across + '×' + shot.up + ' px (lamp ' + wide.toFixed(2) + '×' + tall.toFixed(2) + ', red ' + shot.brightest + ')');
        stripOk = stripOk && shot.lit >= 1 && shot.brightest > 8 && shot.up <= tall + 3 && shot.across <= wide + 3;
        if (distance === 5) {
            stripOk = stripOk && shot.up >= 4 * shot.across;
        }
        if (distance >= 100) {
            stripOk = stripOk && shot.up <= 3 && shot.across <= 3;
        }
    }
    record('an endplate strip keeps its shape near and shrinks to a ≤ 3 px dot far (1080p), still lit at 300 m', stripOk, sizes.join('; '));
    const away = shoot(10, { core: 1, halo: 1, radius: LAMP_HALO.dryRadius, cap: LAMP_HALO.dryCap, facing: -1 });
    record('a lamp facing away draws nothing', away.lit === 0, away.lit + ' px');
    // INT R4 (Q16 phone): straight to the canvas (tone mapping on, sRGB out,
    // as on phones) three wet lamps side by side at full core, their halos
    // overlapping, still read red: the blend adds display values.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    instances.fill(0);
    for (let k = 0; k < 3; k++) {
        const at = k * LAMP_FLOATS;
        instances.set([(k - 1) * 0.12, 0, -6], at + LAMP_FIELD.POSITION);
        instances.set([0, 0, 1], at + LAMP_FIELD.AXIS);
        instances[at + LAMP_FIELD.KIND] = LAMP_KIND.RAIN;
        instances[at + LAMP_FIELD.CORE] = 1;
        instances[at + LAMP_FIELD.HALO] = LAMP_TIMING.wetHalo;
        instances[at + LAMP_FIELD.HALO_RADIUS] = LAMP_HALO.rainRadius;
        instances[at + LAMP_FIELD.HALO_CAP] = LAMP_HALO.wetCap;
        instances[at + LAMP_FIELD.HALF_WIDTH] = 0.03;
        instances[at + LAMP_FIELD.HALF_HEIGHT] = 0.02;
    }
    lamps.update(instances, 3, null);
    renderer.render(scene, camera);
    const direct = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, direct);
    let redSum = 0;
    let greenSum = 0;
    let worstGreen = 0;
    let saturated = 0;
    for (let i = 0; i < W * H; i++) {
        const red = direct[i * 4];
        const green = direct[i * 4 + 1];
        if (red > 40) {
            redSum += red;
            greenSum += green;
            worstGreen = Math.max(worstGreen, green / red);
            if (red === 255) saturated++;
        }
    }
    record('straight to the canvas, overlapping wet lamps stay red (no orange-yellow sum)', redSum > 0 && greenSum / redSum < 0.12 && worstGreen < 0.45 && saturated > 0,
        JSON.stringify({ meanGreenPerRed: +(greenSum / Math.max(redSum, 1)).toFixed(3), worstGreen: +worstGreen.toFixed(3), saturated }));
    record('no GL error', gl.getError() === gl.NO_ERROR, renderer.info.programs.length + ' programs');
    lamps.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'rear lights', module: GPU_MODULE, minChecks: 6 });

console.log(`\nrear lights: ${checks} checks passed${gpu.skipped ? ' (GPU skipped)' : `, ${gpu.passed} on the GPU`}.${knownGaps.length > 0 ? `\nKNOWN gaps still open (${knownGaps.length}): ${knownGaps.join('; ')}` : ''}`);

/**
 * The P26 car's descriptors from the shipped contract (carContract.generated.js),
 * with the LOD0 lamp centroids and AABB carModel measures on padok-car.glb
 * (fixtures/p26-measured.mjs, held to the GLB by car-descriptors-selftest).
 */
function p26Descriptors() {
    return Object.assign(padokDescriptors(PADOK_CAR_CONTRACT, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS }), { tyreMaterials: null });
}

/**
 * The probe child's frame. 'bare': the inputs only; 'pure': the ERS, lamp
 * and amber steps of six cars; 'race': raceLife.frame with a player and five
 * rivals (lamps drawn, the haze target picked onboard); 'lens': 'race' with
 * a lens on the player and the three P26 rivals, a forced pattern cycling
 * FAST / DOUBLE / the ERS model, and grid and replay frames between the
 * live ones (lens writes on most frames); 'leak': the baseline plus one
 * small object a call (the control).
 *
 * @param {'bare'|'pure'|'race'|'lens'|'leak'} mode
 * @returns {(i: number) => void}
 */
function allocationFrame(mode) {
    const buf = new Float64Array(6 * (ERS_STRIDE + LAMP_STRIDE));
    for (let car = 0; car < 6; car++) {
        resetErs(buf, car * (ERS_STRIDE + LAMP_STRIDE));
        resetLamp(buf, car * (ERS_STRIDE + LAMP_STRIDE) + ERS_STRIDE);
    }
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = chaseCamera();
    const player = buildCar();
    const lenses = mode === 'lens';
    if (lenses) {
        player.descriptors = p26Descriptors();
        player.lens = createLens();
    }
    placeRig(player, { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0 });
    life.attachPlayer(player);
    const opps = [];
    for (let i = 0; i < 5; i++) {
        const opp = createOpp((i - 2) * 1.5, 12 + 9 * i, 60, 1);
        if (i >= 2) {
            // Three P26 rivals (amber mirror lamps too), at LOD0, LOD1 and LOD2: the same lamp table on every level.
            const d = p26Descriptors();
            d.lods.desktop = i === 2 ? [40, 80] : i === 3 ? [15, 80] : [10, 20];
            opp.rig.descriptors = d;
            opp.rig.lod = createRigLod(opp.rig, [
                { body: new THREE.Object3D(), wheels: null },
                { body: new THREE.Object3D(), wheels: null },
                { body: new THREE.Object3D(), wheels: null },
            ]);
            if (lenses) {
                opp.rig.lens = createLens();
            }
        }
        placeRig(opp.rig, opp.sim.state);
        if (opp.rig.lod) updateRigLod(opp.rig, camera);
        life.attachRival(opp, i);
        opps.push(opp);
    }
    const ctx = createContext(camera, { onboard: true });
    const replayCar = { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.3 };
    const sink = [];
    return (i) => {
        const t = i / 60;
        const speed = 60 + 30 * Math.sin(t * 0.3);
        const throttle = 0.5 + 0.5 * Math.sin(t * 1.1);
        for (let k = 0; k < opps.length; k++) {
            const state = opps[k].sim.state;
            state.vForward = speed + k * 0.37;
            state.throttlePedal = throttle > 0.7 ? 1 : throttle;
            state.brakePedal = 1 - throttle;
            opps[k].sim.lastProgress = (t * 0.01 + k * 0.1) % 1;
        }
        ctx.state.vForward = speed;
        ctx.state.throttlePedal = throttle;
        ctx.wet = Math.floor(t / 20) % 2 === 1;
        if (mode === 'pure') {
            for (let car = 0; car < 6; car++) {
                const base = car * (ERS_STRIDE + LAMP_STRIDE);
                buf[base + ERS_IN.DT] = 1 / 60 + 1e-4 * Math.sin(i);
                buf[base + ERS_IN.SPEED] = speed + car * 0.37;
                buf[base + ERS_IN.THROTTLE] = throttle;
                buf[base + ERS_IN.BRAKE] = 1 - throttle;
                buf[base + ERS_IN.OVERRIDE] = 0;
                buf[base + ERS_IN.RECOVERING] = 0;
                buf[base + ERS_IN.PROGRESS] = (t * 0.01 + car * 0.1) % 1;
                buf[base + ERS_IN.RACING] = 1;
                const state = stepErs(buf, base);
                buf[base + ERS_STRIDE + LAMP_IN.DT] = buf[base + ERS_IN.DT];
                stepLamp(buf, base + ERS_STRIDE, (state + (i >> 8)) % 4, false, ctx.wet);
                stepAmber(buf, base + ERS_STRIDE, (i >> 9) % 2 === 1);
            }
        } else if (mode === 'race') {
            // A constant dt: a fractional one is boxed once at the call site,
            // which Game already pays for the same dt it hands its other
            // update(dt) calls; everything raceLife reads per frame varies.
            life.frame(1 / 60, ctx);
        } else if (mode === 'lens') {
            const pattern = (i >> 9) & 3;
            life.forcedLampState = pattern === 0 ? LAMP_STATE.FAST : pattern === 1 ? LAMP_STATE.DOUBLE : -1;
            const path = (i >> 11) % 3;
            if (path === 0) {
                life.frame(1 / 60, ctx);
            } else if (path === 1) {
                life.gridFrame(1 / 60, ctx);
            } else {
                life.replayFrame(1 / 60, replayCar, ctx);
            }
        }
        if (mode === 'leak') {
            sink[i & 1] = { i };
        }
    };
}
