/**
 * Tunnel exposure and the wet veil (atmosphere.js; living plan v2 §5.1
 * ATMOS, camera spec CM T5/P5, car spec CL F4 veil):
 * - 'eye' is the pre-T5 function, frame for frame (a frozen golden sequence
 *   and a verbatim replica);
 * - 'camera' entry and exit extremes, settling and monotone recovery, at
 *   30, 60 and 144 Hz;
 * - switching the model never jumps, mid-tunnel or mid-transient;
 * - a chattering tunnel flag cannot flash the frame at 3–30 Hz;
 * - P5 ('eye-adaptive') is off by default, and meets its numbers when on;
 * - exposureSteady(), setVeil();
 * - a cut (snapExposure) opens adapted, respects the hold, and a scrubbed
 *   replay cannot flash the frame either;
 * - U2 (U-ATMOS): the metered AE with a 3-frame readback and at U-POST's
 *   real meter cadence (cameraExposure.js METER: a reading every interval-th
 *   frame, up to bands·interval − 1 frames old), P0, flicker-safe;
 * - update() allocates nothing on TurboFan and costs a few flops.
 *
 *   node scripts/game/atmosphere-exposure-selftest.mjs
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import {
    EXPOSURE_MODELS,
    EYE_TUNNEL_ADAPTATION,
    FOG_UNIFORMS,
    METERED_AE,
    TUNNEL_AE,
    VEIL_FOG_GAIN,
    createAtmosphere,
    createLightingSnapshot,
    integrateAdapt,
} from '../../resources/js/game/atmosphere.js';
import { METER } from '../../resources/js/game/cameraExposure.js';
import { AE_MIN_EV, cameraFrame } from '../../resources/js/game/cameraModel.js';
import { circuitFor, lookFor } from '../../resources/js/game/circuits.js';
import { exposureKeyFor, tunnelDarknessFor, tunnelDarknessLitFor } from '../../resources/js/game/exposureKeys.js';
import { TUNNEL_LIGHT, tunnelInside } from '../../resources/js/game/tunnelLight.js';
import { ONBOARD_STYLES } from '../../resources/js/game/onboardStyle.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** Monaco: the one circuit with a tunnel; a day preset (exposureScale 0.84). */
const MONACO = circuitFor('monaco');
const CAMERA_POSITION = new THREE.Vector3(0, 2, 0);
const RATES = [30, 60, 144];
/** A 10% change in luminance: WCAG 2.3.1's general-flash step. */
const FLASH_STOPS = Math.log2(1.1);

const near = (actual, expected, message, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} ≠ ${expected}`);

/**
 * @param {{lowPower?: boolean, eyeTunnelAdaptation?: boolean, circuit?: object}} [options]
 */
function makeAtmosphere({ lowPower = true, eyeTunnelAdaptation, circuit = MONACO } = {}) {
    const renderer = { toneMappingExposure: 1 };
    const scene = new THREE.Scene();
    const options = { renderer, scene, circuit, lowPower };
    if (eyeTunnelAdaptation !== undefined) {
        options.eyeTunnelAdaptation = eyeTunnelAdaptation;
    }
    const atmosphere = createAtmosphere(options);
    const base = renderer.toneMappingExposure;

    return { atmosphere, renderer, base };
}

/**
 * Drives one atmosphere through a list of [seconds, inTunnel, model] legs at
 * a fixed rate and returns every frame (time at the end of the frame).
 *
 * @returns {{t: number[], e: number[], steady: number[], legStart: number[]}}
 */
function drive({ atmosphere, renderer }, hz, legs) {
    const dt = 1 / hz;
    const out = { t: [], e: [], steady: [], legStart: [] };
    let frame = 0;
    for (const [seconds, inTunnel, model] of legs) {
        out.legStart.push(out.e.length);
        const frames = Math.round(seconds * hz);
        for (let i = 0; i < frames; i++) {
            atmosphere.update(dt, CAMERA_POSITION, inTunnel, model);
            frame++;
            out.t.push(frame * dt);
            out.e.push(renderer.toneMappingExposure);
            out.steady.push(atmosphere.exposureSteady());
        }
    }

    return out;
}

/** A settled pass through the tunnel: 3 s out, 4 s in, 3 s out. */
function tunnelPass(model, hz, options) {
    const rig = makeAtmosphere(options);
    const run = drive(rig, hz, [
        [3, false, model],
        [4, true, model],
        [3, false, model],
    ]);

    return { ...run, base: rig.base, entry: run.legStart[1], exit: run.legStart[2] };
}

/**
 * The extreme and the settling time of one event, times relative to the
 * event's first frame (so the first frame is at 1/hz).
 */
function eventStats(run, from, to, direction, settledAt) {
    let extreme = run.e[from];
    let extremeAt = from;
    for (let i = from; i < to; i++) {
        if ((direction < 0 && run.e[i] < extreme) || (direction > 0 && run.e[i] > extreme)) {
            extreme = run.e[i];
            extremeAt = i;
        }
    }
    let settle = null;
    for (let i = from; i < to; i++) {
        const inside = Math.abs(run.e[i] / settledAt - 1) <= 0.05;
        if (!inside) {
            settle = null;
        } else if (settle === null) {
            settle = i;
        }
    }
    const t0 = run.t[from - 1] ?? 0;

    return {
        stops: Math.log2(extreme / run.base),
        at: run.t[extremeAt] - t0,
        extremeAt,
        settle: settle === null ? Infinity : run.t[settle] - t0,
    };
}

// ─── 'eye': today's function, frame for frame ───────────────────────────────

/**
 * The golden scenario: out, in, out at 30 Hz, a 0.1 s blip at 144 Hz, then
 * jittered frames through another pass. Deterministic (an LCG).
 *
 * @returns {Array<[number, boolean]>}
 */
function goldenScenario() {
    const steps = [];
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
    const push = (duration, inTunnel, dtFn) => {
        let t = 0;
        while (t < duration - 1e-9) {
            const dt = dtFn();
            steps.push([dt, inTunnel]);
            t += dt;
        }
    };
    push(1, false, () => 1 / 60);
    push(4, true, () => 1 / 60);
    push(2, false, () => 1 / 30);
    push(0.1, true, () => 1 / 144);
    push(1, false, () => 0.004 + rnd() * 0.03);
    push(1.5, true, () => 0.004 + rnd() * 0.03);
    push(1.5, false, () => 1 / 60);

    return steps;
}

/**
 * toneMappingExposure every 25th frame (and the last) of goldenScenario on
 * Monaco with renderer exposure 1, recorded from atmosphere.js before T5
 * landed (3-argument update).
 */
const GOLDEN = [
    [0, 0.84], [25, 0.84], [50, 0.84], [75, 0.71831565866452], [100, 0.6140997907957302],
    [125, 0.5648717005496369], [150, 0.5416179972620663], [175, 0.5306337256016542],
    [200, 0.5254451230630544], [225, 0.522994200768353], [250, 0.5218364670529684],
    [275, 0.5212895923688403], [300, 0.5454833279795812], [325, 0.784030685061823],
    [350, 0.8275115577944466], [375, 0.7875544413913208], [400, 0.8378720567819057],
    [425, 0.8389326826751574], [450, 0.6548733192647564], [475, 0.5789260654320016],
    [500, 0.5448727251190281], [525, 0.703381158241155], [550, 0.7754658286789043],
    [575, 0.809516215959056], [596, 0.8237645865561283],
];

/** The pre-T5 exposure lines, verbatim, on a local state. */
function legacyEye(state, dt, inTunnel) {
    if (state.wasInTunnel && !inTunnel) {
        state.overshoot = 0.25;
    }
    state.wasInTunnel = inTunnel;
    state.overshoot = Math.max(0, state.overshoot - dt);
    const target = state.exposureBase * (inTunnel ? 0.62 : state.overshoot > 0 ? 1.12 : 1);
    state.exposure += (target - state.exposure) * (1 - Math.exp(-1.8 * dt));

    return state.exposure;
}

check('the model list and the P5 switch: eye, camera, eye-adaptive, metered; P5 off; every onboard style names a known model', () => {
    assert.deepEqual([...EXPOSURE_MODELS], ['eye', 'camera', 'eye-adaptive', 'metered'], "U2 adds 'metered'");
    assert.equal(EYE_TUNNEL_ADAPTATION, false, 'P5 ships off (plan D10)');
    // An unknown name silently runs 'eye', so a typo in a style table would
    // go unseen in the game: pin the names the styles hand to update().
    for (const [style, { exposure }] of Object.entries(ONBOARD_STYLES)) {
        assert.ok(EXPOSURE_MODELS.includes(exposure), `onboard style ${style}: unknown exposure model '${exposure}'`);
    }
    assert.deepEqual(Object.keys(TUNNEL_AE), ['camera', 'eyeAdaptive'], "one integrator table per integrator model ('eye' has none)");
    assert.ok(Object.isFrozen(TUNNEL_AE) && Object.isFrozen(TUNNEL_AE.camera) && Object.isFrozen(TUNNEL_AE.eyeAdaptive));
    assert.deepEqual({ ...TUNNEL_AE.camera }, { step: 1.8, open: 2.5, close: 6, openCap: 2, closeCap: 5 }, 'CM T5');
    assert.deepEqual({ ...TUNNEL_AE.eyeAdaptive }, { step: 1.5, open: 1.5, close: 10, openCap: 1, closeCap: 8 }, 'CM P5');
    assert.ok(TUNNEL_AE.camera.step + Math.log2(0.62) < -AE_MIN_EV, 'the settled compensation sits inside the AE range');
});

check("'eye' matches the pre-T5 golden sequence and the verbatim replica, frame for frame", () => {
    const steps = goldenScenario();
    assert.equal(steps.length, 597, 'the golden scenario changed: re-record GOLDEN from the pre-T5 code');
    // Default argument, explicit 'eye', P5 while it is off, and an unknown
    // model all take the 'eye' branch.
    for (const model of [undefined, 'eye', 'eye-adaptive', 'no-such-model']) {
        const { atmosphere, renderer, base } = makeAtmosphere();
        const replica = { exposureBase: base, exposure: base, wasInTunnel: false, overshoot: 0 };
        let golden = 0;
        for (let i = 0; i < steps.length; i++) {
            const [dt, inTunnel] = steps[i];
            if (model === undefined) {
                atmosphere.update(dt, CAMERA_POSITION, inTunnel);
            } else {
                atmosphere.update(dt, CAMERA_POSITION, inTunnel, model);
            }
            assert.equal(renderer.toneMappingExposure, legacyEye(replica, dt, inTunnel), `${model} frame ${i}`);
            assert.equal(atmosphere.exposureSteady(), renderer.toneMappingExposure, `${model}: steady is the exposure`);
            if (golden < GOLDEN.length && GOLDEN[golden][0] === i) {
                assert.equal(renderer.toneMappingExposure, GOLDEN[golden][1], `${model} golden frame ${i}`);
                golden++;
            }
        }
        assert.equal(golden, GOLDEN.length);
        atmosphere.dispose();
        assert.equal(renderer.toneMappingExposure, 1, 'dispose restores the renderer exposure');
        // A stale caller after dispose leaves the restored exposure alone.
        atmosphere.update(1 / 60, CAMERA_POSITION, true, 'camera');
        assert.equal(atmosphere.snapExposure(false, 'camera'), false, 'a disposed atmosphere does not snap');
        assert.equal(renderer.toneMappingExposure, 1, 'update/snapExposure after dispose keep the restored exposure');
    }
});

// ─── 'camera' (T5) ───────────────────────────────────────────────────────────

const passes = new Map(RATES.map((hz) => [hz, tunnelPass('camera', hz)]));

for (const hz of RATES) {
    const run = passes.get(hz);
    const entry = eventStats(run, run.entry, run.exit, -1, run.base * 0.62);
    const exit = eventStats(run, run.exit, run.e.length, +1, run.base);

    check(`camera entry at ${hz} Hz: ${entry.stops.toFixed(2)} st at ${entry.at.toFixed(2)} s, within 5% of ×0.62 from ${entry.settle.toFixed(2)} s`, () => {
        assert.ok(entry.stops <= -1.2, `a black hole of at least 1.2 stops (${entry.stops.toFixed(3)})`);
        assert.ok(entry.stops >= AE_MIN_EV - TUNNEL_AE.camera.step, 'no deeper than the scene step plus the AE floor');
        assert.ok(entry.at <= 0.35, `the darkest frame within 0.35 s (${entry.at.toFixed(3)})`);
        assert.ok(entry.settle <= 1.3, `within 5% of the adapted ×0.62 by 1.3 s (${entry.settle.toFixed(3)})`);
    });
    check(`camera exit at ${hz} Hz: +${exit.stops.toFixed(2)} st at ${exit.at.toFixed(2)} s, within 5% of base from ${exit.settle.toFixed(2)} s`, () => {
        assert.ok(exit.stops >= 0.3, `a blow-out of at least 0.3 stops (${exit.stops.toFixed(3)})`);
        assert.ok(exit.at <= 0.3, `the brightest frame within 0.3 s (${exit.at.toFixed(3)})`);
        assert.ok(exit.settle <= 0.7, `within 5% of base by 0.7 s (${exit.settle.toFixed(3)})`);
    });
    check(`camera recovery is monotone after both extremes at ${hz} Hz`, () => {
        for (let i = entry.extremeAt + 1; i < run.exit; i++) {
            assert.ok(run.e[i] >= run.e[i - 1] - 1e-12, `entry recovery reverses at ${run.t[i].toFixed(3)} s`);
        }
        for (let i = exit.extremeAt + 1; i < run.e.length; i++) {
            assert.ok(run.e[i] <= run.e[i - 1] + 1e-12, `exit recovery reverses at ${run.t[i].toFixed(3)} s`);
        }
        const settledIn = run.e[run.exit - 1] / (run.base * 0.62);
        const settledOut = run.e[run.e.length - 1] / run.base;
        assert.ok(Math.abs(settledIn - 1) < 1e-3 && Math.abs(settledOut - 1) < 1e-3, 'settles at ×0.62 and ×1');
    });
}

check('on screen: exposure = base·2^(−S·ease + adapt), the compensation inside +2 / −5 stops/s', () => {
    const { step, openCap, closeCap } = TUNNEL_AE.camera;
    const seen = [];
    for (const hz of RATES) {
        const run = passes.get(hz);
        const dt = 1 / hz;
        // The eased tunnel amount, as update() integrates it (the pass flips
        // the flag once each way, long after any hold).
        let ease = 0;
        let previous = 0;
        let fastestOpen = 0;
        let fastestClose = 0;
        let lowest = 0;
        for (let i = 0; i < run.e.length; i++) {
            const flag = i >= run.entry && i < run.exit ? 1 : 0;
            ease += (flag - ease) * (1 - Math.exp(-10 * dt));
            const adapt = Math.log2(run.e[i] / run.base) + step * ease;
            const rate = (adapt - previous) / dt;
            previous = adapt;
            fastestOpen = Math.max(fastestOpen, rate);
            fastestClose = Math.min(fastestClose, rate);
            lowest = Math.min(lowest, adapt);
            // The integrator approaches its target, it never crosses it.
            const target = (step + Math.log2(0.62)) * ease;
            assert.ok(flag === 1 ? adapt <= target + 1e-9 : adapt >= target - 1e-9, `${hz} Hz frame ${i}: adapt ${adapt} crossed ${target}`);
        }
        assert.ok(fastestOpen <= openCap + 1e-6 && fastestClose >= -closeCap - 1e-6, `${hz} Hz: ${fastestOpen} / ${fastestClose} stops/s`);
        assert.ok(lowest >= -1e-9, `the scripted pass never darkens the compensation (${lowest})`);
        seen.push(`${hz} Hz +${fastestOpen.toFixed(2)}/${fastestClose.toFixed(2)}`);
    }
    // The scripted target moves only as fast as the eased tunnel amount, so
    // the caps stay idle on a pass (they bound U-ATMOS's metered target).
    console.log(`    compensation rate on a pass, stops/s: ${seen.join(', ')} (caps +${openCap}/−${closeCap})`);
});

check('integrateAdapt: exponential below the caps, capped above them, floored at AE_MIN_EV, never overshoots', () => {
    for (const params of [TUNNEL_AE.camera, TUNNEL_AE.eyeAdaptive]) {
        for (const hz of [...RATES, 4]) {
            const dt = 1 / hz;
            // Small gaps: the plain exponential approach at the open/close gain.
            near(integrateAdapt(0, 0.1, dt, params), 0.1 * (1 - Math.exp(-params.open * dt)), `open ${hz} Hz`);
            near(integrateAdapt(0, -0.1, dt, params), -0.1 * (1 - Math.exp(-params.close * dt)), `close ${hz} Hz`);
            // A 4-stop step: the rate caps.
            const opening = integrateAdapt(0, 4, dt, params) / dt;
            const closing = (integrateAdapt(2, -4, dt, params) - 2) / dt;
            assert.ok(opening <= params.openCap + 1e-9, `open cap ${hz} Hz: ${opening}`);
            assert.ok(closing >= -params.closeCap - 1e-9, `close cap ${hz} Hz: ${closing}`);
            near(opening, params.openCap, `the open cap binds on a step at ${hz} Hz`);
            near(closing, -params.closeCap, `the close cap binds on a step at ${hz} Hz`);
            // Driven down for good: it rests on the floor, never below.
            let adapt = 0;
            for (let i = 0; i < hz * 3; i++) {
                adapt = integrateAdapt(adapt, -10, dt, params);
                assert.ok(adapt >= AE_MIN_EV, `below the floor at ${hz} Hz`);
            }
            assert.equal(adapt, AE_MIN_EV, `rests on the floor at ${hz} Hz`);
            // Never past the target, whatever the gap.
            for (const [from, to] of [[0, 1.11], [1.11, 0], [-1.4, 0.3], [0.3, -1.4]]) {
                let value = from;
                for (let i = 0; i < hz * 3; i++) {
                    value = integrateAdapt(value, to, dt, params);
                    assert.ok(to > from ? value <= to : value >= to, `${from} → ${to} overshoots at ${hz} Hz`);
                }
                assert.ok(Math.abs(value - to) < 0.05, `${from} → ${to} gets there in 3 s at ${hz} Hz`);
            }
        }
        near(integrateAdapt(0.5, 1, 0, params), 0.5, 'dt 0 holds');
    }
});

check('30 and 144 Hz follow the 60 Hz curve within 3% (linear exposure, shared frame times)', () => {
    const reference = passes.get(60);
    for (const hz of [30, 144]) {
        const run = passes.get(hz);
        let worst = 0;
        let worstAt = 0;
        for (let i = 0; i < run.e.length; i++) {
            // Frame i ends at (i + 1)/hz; compare where a 60 Hz frame ends too.
            const ticks = ((i + 1) * 60) / hz;
            const j = Math.round(ticks) - 1;
            if (Math.abs(ticks - Math.round(ticks)) > 1e-9 || j < 0) {
                continue;
            }
            const error = Math.abs(run.e[i] / reference.e[j] - 1);
            if (error > worst) {
                worst = error;
                worstAt = run.t[i];
            }
        }
        assert.ok(worst < 0.03, `${hz} Hz differs by ${(worst * 100).toFixed(2)}% at ${worstAt.toFixed(3)} s`);
        console.log(`    ${hz} vs 60 Hz: worst ${(worst * 100).toFixed(2)}% at ${worstAt.toFixed(2)} s`);
    }
});

check('exposureSteady: base·0.62^ease in the camera model, without the transient', () => {
    const run = passes.get(60);
    const ease = (frames) => 1 - Math.exp((-10 / 60) * frames);
    for (let i = 0; i < run.entry; i++) {
        assert.ok(Math.abs(run.steady[i] - run.base) < 1e-12, 'outside: base');
    }
    for (let n = 1; n <= run.exit - run.entry; n++) {
        const expected = run.base * 0.62 ** ease(n);
        assert.ok(Math.abs(run.steady[run.entry + n - 1] / expected - 1) < 1e-9, `entry frame ${n}`);
    }
    // The steady value never dips into the black hole or blows out.
    for (let i = 0; i < run.e.length; i++) {
        assert.ok(run.steady[i] >= run.base * 0.62 - 1e-12 && run.steady[i] <= run.base + 1e-12, `frame ${i}`);
    }
    const before = makeAtmosphere();
    assert.equal(before.atmosphere.exposureSteady(), before.base, 'before the first update: the exposure');
});

check('dt 0 holds the frame; a 0.25 s hitch stays finite and inside the AE range', () => {
    const rig = makeAtmosphere();
    drive(rig, 60, [[1, false, 'camera'], [0.2, true, 'camera']]);
    const held = rig.renderer.toneMappingExposure;
    rig.atmosphere.update(0, CAMERA_POSITION, true, 'camera');
    assert.equal(rig.renderer.toneMappingExposure, held, 'dt 0');
    for (let i = 0; i < 12; i++) {
        rig.atmosphere.update(0.25, CAMERA_POSITION, i % 4 < 2, 'camera');
        const stops = Math.log2(rig.renderer.toneMappingExposure / rig.base);
        assert.ok(Number.isFinite(stops) && stops >= AE_MIN_EV - TUNNEL_AE.camera.step && stops <= 2, `hitch ${i}: ${stops}`);
    }
});

// ─── Model switches ──────────────────────────────────────────────────────────

/** The largest frame-to-frame change in `run.e` around `index`, as a ratio. */
const jumpAt = (run, index) => Math.abs(run.e[index] / run.e[index - 1] - 1);

check('switching the model mid-tunnel jumps under 1% (eye ↔ camera, both ways, 30/60/144 Hz)', () => {
    for (const hz of RATES) {
        for (const [from, to] of [['eye', 'camera'], ['camera', 'eye']]) {
            const run = drive(makeAtmosphere(), hz, [
                [2, false, from],
                [6, true, from],
                [2, true, to],
            ]);
            const at = run.legStart[2];
            const jump = jumpAt(run, at);
            assert.ok(jump < 0.01, `${from} → ${to} at ${hz} Hz: ${(jump * 100).toFixed(3)}%`);
            // And the new model then settles where both agree (×0.62).
            assert.ok(Math.abs(run.e[run.e.length - 1] / (run.e[at - 1]) - 1) < 0.01, `${from} → ${to} drifts`);
        }
    }
});

check('switching mid-transient never jumps beyond one frame of the incoming model', () => {
    const cam = TUNNEL_AE.camera;
    for (const hz of RATES) {
        const dt = 1 / hz;
        for (const into of [true, false]) {
            for (const after of [0.05, 0.1, 0.2, 0.3, 0.5, 0.8]) {
                for (const [from, to] of [['eye', 'camera'], ['camera', 'eye']]) {
                    const run = drive(makeAtmosphere(), hz, [
                        [2, false, from],
                        [into ? 0 : 5, true, from],
                        [after, into, from],
                        [0.5, into, to],
                    ]);
                    const at = run.legStart[3];
                    const stops = Math.log2(run.e[at] / run.e[at - 1]);
                    if (to === 'camera') {
                        // Only the integrator's own capped step: the scene step
                        // is taken over from the frame on screen.
                        assert.ok(stops <= cam.openCap * dt + 1e-12 && stops >= -cam.closeCap * dt - 1e-12, `${from} → ${to} ${hz} Hz ${into ? 'in' : 'out'} +${after}s: ${stops}`);
                    } else {
                        // 'eye' moves at most (1 − e^(−1.8·dt)) of its largest gap (×0.62 ↔ ×1.12).
                        const bound = Math.log2(1.12 / 0.62) * (1 - Math.exp(-1.8 * dt)) * 1.5;
                        assert.ok(Math.abs(stops) <= bound, `${from} → ${to} ${hz} Hz ${into ? 'in' : 'out'} +${after}s: ${stops}`);
                    }
                }
            }
        }
    }
});

check("a camera-model exit leaves 'eye' no stale overshoot: eye in, camera in and out, then eye outside (30/60/144 Hz)", () => {
    // CM T5: wasInTunnel and the overshoot run in both branches. Were they
    // kept only in the 'eye' branch, 'eye' would still think the car is in
    // the tunnel and fire its ×1.12 exit glare seconds after the real exit.
    const peaks = [];
    for (const hz of RATES) {
        const rig = makeAtmosphere();
        drive(rig, hz, [
            [2, false, 'eye'],
            [3, true, 'eye'],
            [2, true, 'camera'],
            [5, false, 'camera'],
        ]);
        const run = drive(rig, hz, [[1.5, false, 'eye']]);
        const peak = Math.max(...run.e) / rig.base;
        assert.ok(peak <= 1.001, `${hz} Hz: back in 'eye' outside, the frame peaks at ×${peak.toFixed(4)}`);
        peaks.push(`${hz} Hz ×${peak.toFixed(4)}`);
    }
    console.log(`    peak after the switch back: ${peaks.join(', ')}`);
});

// ─── Photosensitivity: a chattering tunnel flag ──────────────────────────────

/**
 * Opposing luminance changes of at least 10% (a zigzag with a 10% retrace)
 * inside the busiest 1 s window. WCAG 2.3.1: a flash is a pair of them, and
 * fewer than 3 flashes per second is required.
 */
function maxSwingsPerSecond(run) {
    const ends = [];
    let pivot = Math.log2(run.e[0]);
    let extreme = pivot;
    let direction = 0;
    for (let i = 1; i < run.e.length; i++) {
        const x = Math.log2(run.e[i]);
        if (direction === 0) {
            if (Math.abs(x - pivot) >= FLASH_STOPS) {
                direction = Math.sign(x - pivot);
                extreme = x;
            }
            continue;
        }
        if ((direction > 0 && x > extreme) || (direction < 0 && x < extreme)) {
            extreme = x;
        } else if (Math.abs(extreme - x) >= FLASH_STOPS) {
            ends.push(run.t[i]);
            direction = -direction;
            extreme = x;
        }
    }
    let busiest = 0;
    for (let a = 0, b = 0; b < ends.length; b++) {
        while (ends[b] - ends[a] >= 1) {
            a++;
        }
        busiest = Math.max(busiest, b - a + 1);
    }

    return busiest;
}

check('a tunnel flag chattering at 3–30 Hz flashes the frame under 3 times a second (camera and P5)', () => {
    const report = [];
    for (const [model, eyeTunnelAdaptation] of [['camera', false], ['eye-adaptive', true], ['eye', false]]) {
        let worst = 0;
        for (const hz of RATES) {
            for (const chatter of [3, 4, 5, 7, 10, 15, 20, 30]) {
                const rig = makeAtmosphere({ eyeTunnelAdaptation });
                const half = 1 / (2 * chatter);
                const legs = [[1, false, model]];
                for (let t = 0; t < 4; t += 2 * half) {
                    legs.push([half, true, model], [half, false, model]);
                }
                const swings = maxSwingsPerSecond(drive(rig, hz, legs));
                worst = Math.max(worst, swings);
                assert.ok(swings < 6, `${model} at ${hz} Hz, flag chattering at ${chatter} Hz: ${swings} opposing ≥10% changes in 1 s`);
            }
        }
        report.push(`${model} ≤ ${worst}`);
    }
    console.log(`    busiest second, opposing ≥10% changes: ${report.join(', ')}`);
});

check('the flag hold stays short: a flip back 0.2 s after an entry is followed within 1/3–0.4 s, and the frame recovers (30/60/144 Hz)', () => {
    // The chatter check bounds the hold from below; this bounds it from
    // above, so a long hold cannot delay a real exit or a replay seek.
    const lines = [];
    for (const hz of RATES) {
        const rig = makeAtmosphere();
        const run = drive(rig, hz, [
            [2, false, 'camera'],
            [0.2, true, 'camera'],
            [2, false, 'camera'],
        ]);
        const from = run.legStart[1];
        const t0 = run.t[from - 1];
        // In the camera model exposureSteady() is base·0.62^ease: its lowest
        // frame is the last one before the held flag let go.
        let lowest = from;
        for (let i = from; i < run.e.length; i++) {
            if (run.steady[i] < run.steady[lowest]) {
                lowest = i;
            }
        }
        const letGo = run.t[lowest] - t0;
        assert.ok(letGo >= 1 / 3 - 1e-9, `${hz} Hz: the flag let go after ${letGo.toFixed(3)} s, so more than 3 flips a second could pass`);
        assert.ok(letGo <= 0.4, `${hz} Hz: the flag held ${letGo.toFixed(3)} s after the entry`);
        const settle = eventStats({ ...run, base: rig.base }, from, run.e.length, +1, rig.base).settle;
        assert.ok(settle <= 1.1, `${hz} Hz: within 5% of base only ${settle.toFixed(3)} s after the entry`);
        lines.push(`${hz} Hz let go ${letGo.toFixed(2)} s, settled ${settle.toFixed(2)} s`);
    }
    console.log(`    ${lines.join('; ')}`);
});

// ─── P5 ('eye-adaptive') ─────────────────────────────────────────────────────

for (const hz of RATES) {
    const run = tunnelPass('eye-adaptive', hz, { eyeTunnelAdaptation: true });
    const entry = eventStats(run, run.entry, run.exit, -1, run.base * 0.62);
    const exit = eventStats(run, run.exit, run.e.length, +1, run.base);
    check(`P5 when switched on, ${hz} Hz: entry ${entry.stops.toFixed(2)} st, exit +${exit.stops.toFixed(2)} st, settled by ${entry.settle.toFixed(2)} s`, () => {
        assert.ok(entry.stops <= -1.1, `entry dips at least 1.1 stops (${entry.stops.toFixed(3)})`);
        assert.ok(exit.stops <= 0.2, `the exit glare stays under 0.2 stops (${exit.stops.toFixed(3)})`);
        assert.ok(entry.settle <= 1.9, `dark adaptation settles within 5% by 1.9 s (${entry.settle.toFixed(3)})`);
        assert.ok(exit.settle <= 0.7, `light adaptation settles within 5% by 0.7 s (${exit.settle.toFixed(3)})`);
        for (let i = 0; i < run.e.length; i++) {
            assert.equal(run.steady[i], run.e[i], 'an eye has no steady/transient split');
        }
    });
}

check('P5 switches seamlessly with camera and eye mid-tunnel', () => {
    for (const [from, to] of [['eye', 'eye-adaptive'], ['eye-adaptive', 'camera'], ['camera', 'eye-adaptive'], ['eye-adaptive', 'eye']]) {
        const run = drive(makeAtmosphere({ eyeTunnelAdaptation: true }), 60, [
            [2, false, from],
            [6, true, from],
            [1, true, to],
        ]);
        const jump = jumpAt(run, run.legStart[2]);
        assert.ok(jump < 0.01, `${from} → ${to}: ${(jump * 100).toFixed(3)}%`);
    }
});

// ─── Cuts: snapExposure ──────────────────────────────────────────────────────

/** The integrator models (P5 switched on for 'eye-adaptive'): these snap. */
const SNAP_MODELS = [['camera', false], ['eye-adaptive', true]];
/** Every model as Game can run it. */
const ALL_MODELS = [...SNAP_MODELS, ['eye', false]];

/** Every frame of `run` sits at `level`·base (a flat, adapted view). */
function assertFlat(run, base, level, message) {
    for (let i = 0; i < run.e.length; i++) {
        assert.ok(Math.abs(run.e[i] / (base * level) - 1) < 1e-9, `${message}: frame ${i} at ×${(run.e[i] / base).toFixed(4)}`);
    }
}

check('snapExposure: a cut opens adapted, ×0.62 inside and ×1 outside, and stays flat (camera and P5, 30/60/144 Hz)', () => {
    for (const hz of RATES) {
        for (const [model, eyeTunnelAdaptation] of SNAP_MODELS) {
            const label = `${model} ${hz} Hz`;
            // A seek into the tunnel from a settled frame outside.
            {
                const rig = makeAtmosphere({ eyeTunnelAdaptation });
                drive(rig, hz, [[2, false, model]]);
                assert.equal(rig.atmosphere.snapExposure(true, model), true, `${label}: seek in snaps`);
                near(rig.renderer.toneMappingExposure, rig.base * 0.62, `${label}: seek in`, 1e-12);
                near(rig.atmosphere.exposureSteady(), rig.base * 0.62, `${label}: steady after a seek in`, 1e-12);
                assertFlat(drive(rig, hz, [[2, true, model]]), rig.base, 0.62, `${label} after a seek in`);
            }
            // A seek out (or a restart to the grid) mid-entry and settled.
            for (const inside of [0.5, 4]) {
                const rig = makeAtmosphere({ eyeTunnelAdaptation });
                drive(rig, hz, [[2, false, model], [inside, true, model]]);
                assert.equal(rig.atmosphere.snapExposure(false, model), true, `${label}: seek out after ${inside} s`);
                near(rig.renderer.toneMappingExposure, rig.base, `${label}: seek out after ${inside} s`, 1e-12);
                // No blow-out, and no 'eye' glare either: a cut is not an exit.
                assertFlat(drive(rig, hz, [[2, false, model]]), rig.base, 1, `${label} after a seek out at ${inside} s`);
            }
            // A seek inside the tunnel while the entry transient runs.
            {
                const rig = makeAtmosphere({ eyeTunnelAdaptation });
                drive(rig, hz, [[2, false, model], [0.2, true, model]]);
                assert.equal(rig.atmosphere.snapExposure(true, model), true, `${label}: a snap that keeps the flag is never held`);
                assertFlat(drive(rig, hz, [[1, true, model]]), rig.base, 0.62, `${label} after a seek inside`);
            }
        }
    }
});

check("snapExposure in 'eye' (and P5 off): no step, the crossfade runs on, and a cut out of the tunnel fires no exit glare", () => {
    for (const hz of RATES) {
        for (const model of ['eye', 'eye-adaptive']) {
            const label = `${model} ${hz} Hz`;
            // At 0.25 s after the cut the ×1.12 glare target, when it runs,
            // has pulled the frame up by a few percent.
            const probe = Math.round(0.25 * hz) - 1;
            // A restart to the grid (or a seek out): just inside the portal,
            // from a settled tunnel, and just after a real exit (the glare
            // already pending).
            for (const legs of [
                [[2, false, model], [0.1, true, model]],
                [[2, false, model], [4, true, model]],
                [[2, false, model], [4, true, model], [0.05, false, model]],
            ]) {
                const where = legs.map(([seconds, inTunnel]) => `${inTunnel ? 'in' : 'out'} ${seconds}`).join(', ');
                const rig = makeAtmosphere();
                drive(rig, hz, legs);
                const before = rig.renderer.toneMappingExposure;
                assert.equal(rig.atmosphere.snapExposure(false, model), false, `${label}: 'eye' never snaps`);
                assert.equal(rig.renderer.toneMappingExposure, before, `${label}: no step on the cut`);
                const run = drive(rig, hz, [[3, false, model]]);
                for (let i = 1; i < run.e.length; i++) {
                    assert.ok(run.e[i] >= run.e[i - 1] - 1e-12, `${label} (${where}): the fade back reverses at frame ${i}`);
                }
                assert.ok(Math.max(...run.e) <= rig.base * (1 + 1e-9), `${label} (${where}): the fade back passes base`);
                // The control: the same frames without the cut run the glare.
                const control = makeAtmosphere();
                drive(control, hz, legs);
                const glare = drive(control, hz, [[3, false, model]]).e[probe] / run.e[probe];
                assert.ok(glare > 1.02, `${label} (${where}): the cut cancels the exit glare (control ×${glare.toFixed(3)})`);
            }
            // A seek into the tunnel: the crossfade down, no step.
            const inward = makeAtmosphere();
            drive(inward, hz, [[2, false, model]]);
            assert.equal(inward.atmosphere.snapExposure(true, model), false);
            assert.equal(inward.renderer.toneMappingExposure, inward.base, `${label}: no step into the tunnel`);
        }
    }
});

check('snapExposure honours the flag hold: a snap across the portal within 0.34 s of a flip is refused, then eases across', () => {
    for (const hz of RATES) {
        const rig = makeAtmosphere();
        drive(rig, hz, [[2, false, 'camera'], [0.1, true, 'camera']]);
        const before = rig.renderer.toneMappingExposure;
        assert.equal(rig.atmosphere.snapExposure(false, 'camera'), false, `${hz} Hz: refused inside the hold`);
        assert.equal(rig.renderer.toneMappingExposure, before, `${hz} Hz: a refused snap leaves the frame alone`);
        const run = drive(rig, hz, [[2, false, 'camera']]);
        const settle = eventStats({ ...run, base: rig.base }, 0, run.e.length, +1, rig.base).settle;
        assert.ok(settle <= 1, `${hz} Hz: eases back to base by 1 s (${settle.toFixed(3)})`);
        assert.ok(Math.abs(run.e[run.e.length - 1] / rig.base - 1) < 1e-3, `${hz} Hz: settles at base`);
    }
});

check('a replay scrubbed across the portal, one snap per cut at 3–30 Hz, flashes under 3 times a second (every model)', () => {
    const report = [];
    for (const [model, eyeTunnelAdaptation] of ALL_MODELS) {
        let worst = 0;
        for (const hz of RATES) {
            for (const scrub of [3, 4, 5, 7, 10, 15, 20, 30]) {
                const { atmosphere, renderer } = makeAtmosphere({ eyeTunnelAdaptation });
                const dt = 1 / hz;
                const run = { t: [], e: [] };
                let previous = false;
                for (let frame = 0; frame < 5 * hz; frame++) {
                    const time = frame * dt;
                    const inTunnel = time >= 1 && Math.floor((time - 1) * 2 * scrub) % 2 === 0;
                    if (inTunnel !== previous) {
                        atmosphere.snapExposure(inTunnel, model);
                        previous = inTunnel;
                    }
                    atmosphere.update(dt, CAMERA_POSITION, inTunnel, model);
                    run.t.push((frame + 1) * dt);
                    run.e.push(renderer.toneMappingExposure);
                }
                const swings = maxSwingsPerSecond(run);
                worst = Math.max(worst, swings);
                assert.ok(swings < 6, `${model} at ${hz} Hz, scrubbed at ${scrub} Hz: ${swings} opposing ≥10% changes in 1 s`);
            }
        }
        report.push(`${model} ≤ ${worst}`);
    }
    console.log(`    busiest second, opposing ≥10% changes: ${report.join(', ')}`);
});

// ─── Veil (CL F4) ────────────────────────────────────────────────────────────

check('setVeil: density·(1 + 4.5·v), clamped, the only fog field it touches', () => {
    assert.equal(VEIL_FOG_GAIN, 4.5);
    const params = FOG_UNIFORMS.uFogParams.value;
    const params2 = FOG_UNIFORMS.uFogParams2.value;
    for (const slug of ['monaco', 'spa', 'bahrain', 'monza']) {
        const circuit = circuitFor(slug);
        const density = lookFor(circuit).fog.density;
        const { atmosphere } = makeAtmosphere({ circuit });
        assert.equal(params.z, density, `${slug}: a new atmosphere starts at the track's density`);
        const others = [params.x, params.y, params.w, params2.x, params2.y, params2.z, params2.w];
        const cases = [
            [0, 1],
            [0.5, 1 + 4.5 * 0.5],
            [1, 5.5],
            [0.2, 1.9],
            [2, 5.5],
            [-1, 1],
            [Number.NaN, 1],
            [Number.POSITIVE_INFINITY, 5.5],
        ];
        for (const [veil, scale] of cases) {
            atmosphere.setVeil(veil);
            assert.ok(Math.abs(params.z - density * scale) < 1e-12, `${slug} veil ${veil}: ${params.z}`);
            assert.deepEqual([params.x, params.y, params.w, params2.x, params2.y, params2.z, params2.w], others, 'only uFogParams.z');
        }
        atmosphere.setVeil(0.8);
        const veiled = params.z;
        atmosphere.update(1 / 60, CAMERA_POSITION, false, 'camera');
        assert.equal(params.z, veiled, 'update() leaves the veil alone');
        atmosphere.dispose();
        atmosphere.setVeil(0);
        assert.equal(params.z, veiled, 'a disposed atmosphere no longer writes the shared fog');
    }
    const next = makeAtmosphere();
    assert.equal(params.z, lookFor(MONACO).fog.density, 'the next game starts without the last veil');
    next.atmosphere.dispose();
});

// ─── U2: metered AE, the camera's own tunnel, P0, flicker-safe (U-ATMOS) ─────

/** Monaco onboard broadcast: the profile, keys and ceiling the metered model uses. */
const KEY = exposureKeyFor('monaco', 'onboard', 'day');
const D_TODAY = tunnelDarknessFor('monaco', 'onboard');
const D_LIT = tunnelDarknessLitFor('monaco', 'onboard') ?? TUNNEL_LIGHT.evBelowSun;
/**
 * The eye's compensation on top of the keys' ΔD, [desktop, phone] (tunnelLight.js): the pilot's frame
 * loses the near field the reference meter rejects, and a phone's bore is sunlit today.
 */
const EYE_EXTRA = TUNNEL_LIGHT.eyeExtraEV;
const C_MAX = cameraFrame('onboard-broadcast', { preset: 'day' }).cMax;

/** A U2 atmosphere on Monaco (keys looked up by slug), flag on. */
function makeU2({ lowPower = false, wet = false } = {}) {
    const renderer = { toneMappingExposure: 1 };
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: MONACO, lowPower, slug: 'monaco', visualsV2: true, wet });
    atmosphere.setCameraProfile('onboard-broadcast');

    return { atmosphere, renderer, base: renderer.toneMappingExposure };
}

/**
 * Drives 'metered' through meter readings that arrive `lag` frames after the
 * frame they measure (U-POST's readback ring), taken on every
 * `interval`-th frame (METER.interval; 1 = the brief's harness). `meterAt(t)`
 * is the scene EV at virtual time t, `tunnelAt(t)` the camera-in-tunnel flag.
 *
 * @returns {{t: number[], c: number[], e: number[]}} c: log2(exposure/base)
 */
function driveMetered(rig, hz, seconds, meterAt, tunnelAt = () => false, lag = 3, interval = 1) {
    const dt = 1 / hz;
    const queue = [];
    const out = { t: [], c: [], e: [] };
    for (let i = 0; i < Math.round(seconds * hz); i++) {
        const t = i * dt;
        queue.push(i % interval === 0 ? meterAt(t) : null);
        if (queue.length > lag) {
            const ev = queue.shift();
            if (ev !== null) {
                rig.atmosphere.setMeteredEV(ev, 0.8, true);
            }
        }
        rig.atmosphere.update(dt, CAMERA_POSITION, tunnelAt(t), 'metered');
        out.t.push(t + dt);
        out.e.push(rig.renderer.toneMappingExposure);
        out.c.push(Math.log2(rig.renderer.toneMappingExposure / rig.base));
    }

    return out;
}

/** Time from `t0` until c first comes within 10% of the step from c0 to c1. */
function t90(run, t0, c0, c1) {
    const goal = c0 + 0.9 * (c1 - c0);
    for (let i = 0; i < run.t.length; i++) {
        if (run.t[i] > t0 && (c1 > c0 ? run.c[i] >= goal : run.c[i] <= goal)) {
            return run.t[i] - t0;
        }
    }

    return Infinity;
}

check('U2 constants: METERED_AE (O1: s 0.5 open / 0.75 tunnel; EMA 0.08 s; dead zone 0.2/0.05; flicker-safe ×0.5 rates, ×0.75 ceiling), T5 gains kept', () => {
    assert.deepEqual({ ...METERED_AE }, {
        ema: 0.08, strengthOpen: 0.5, strengthTunnel: 0.75, deadZone: 0.2, deadZoneExit: 0.05, minWeight: 0.05, flickerSafeRate: 0.5, flickerSafeRange: 0.75,
    });
    assert.deepEqual({ ...TUNNEL_AE.camera }, { step: 1.8, open: 2.5, close: 6, openCap: 2, closeCap: 5 }, 'living T5 integrator (M1: living wins)');
    assert.equal(C_MAX, 4, 'the onboard camera table gives +4 EV by day');
    assert.ok(Number.isFinite(KEY) && Number.isFinite(D_TODAY) && Number.isFinite(D_LIT), 'exposure keys resolve');
});

const STEP_RATES = [30, 60, 144];
const stepLines = [];
for (const hz of STEP_RATES) {
    check(`metered steps with a 3-frame readback at ${hz} Hz: 2.5 EV entry ≤ 1.5 s, exit ≤ 0.7 s; a 4 EV scene step into the tunnel ≤ 1.9 s${hz === 30 ? ' (+1 frame: 3 frames of readback are 100 ms here)' : ''}`, () => {
        // A 2.5 EV compensation step (the scene 2.5/s darker at the tunnel
        // strength), then back: in the bore throughout, so s stays 0.75. The
        // cut opens on the calibrated tunnel guess; a second of readings at
        // the key settles it before the step.
        const scene = 2.5 / METERED_AE.strengthTunnel;
        const rig = makeU2();
        rig.atmosphere.snapExposure(true, 'metered');
        const run = driveMetered(rig, hz, 7, (t) => (t < 1 ? KEY : t < 4 ? KEY - scene : KEY), () => true);
        const entry = t90(run, 1, 0, 2.5);
        const exit = t90(run, 4, 2.5, 0);
        // The windows are stated at 60 Hz (camera spec §2.10); three frames of
        // readback last 100 ms at 30 Hz, so that rate gets one frame more.
        const slack = hz === 30 ? 1 / 30 + 1e-9 : 1e-9;
        assert.ok(entry <= 1.5 + slack, `entry ${entry.toFixed(3)} s`);
        assert.ok(exit <= 0.7 + slack, `exit ${exit.toFixed(3)} s`);
        assert.ok(Math.abs(run.c[Math.round(3.95 * hz)] - 2.5) < 0.06 && Math.abs(run.c[run.c.length - 1]) < 0.06, 'settles at the targets');
        // 4 EV of scene (the lit tunnel's order) at s = 0.75: a 3 EV compensation.
        const rig4 = makeU2();
        rig4.atmosphere.snapExposure(true, 'metered');
        const run4 = driveMetered(rig4, hz, 4, (t) => (t < 1 ? KEY : KEY - 4), () => true);
        const entry4 = t90(run4, 1, 0, 3);
        assert.ok(entry4 <= 1.9 + slack, `4 EV scene entry ${entry4.toFixed(3)} s`);
        // For the record: a pure 4 EV compensation step at T5's +2 EV/s cap.
        const rigPure = makeU2();
        rigPure.atmosphere.snapExposure(true, 'metered');
        const pure = driveMetered(rigPure, hz, 4.5, (t) => (t < 1 ? KEY : KEY - 4 / METERED_AE.strengthTunnel), () => true);
        stepLines.push(`${hz} Hz entry ${entry.toFixed(2)} s, exit ${exit.toFixed(2)} s, 4 EV scene ${entry4.toFixed(2)} s (a pure 4 EV compensation ${t90(pure, 1, 0, 4).toFixed(2)} s)`);
    });
}
console.log(`    ${stepLines.join('; ')}`);

check("metered: 1/30, 1/60 and 1/144 s agree within 3% (EMA, dead zone, integrator; one reading a frame, the median's one-sample delay aligned)", () => {
    // The median of three is a per-sample filter: it delays a step by one
    // frame, whatever the frame lasts (33 ms at 30 Hz, 7 ms at 144 Hz). The
    // time-based parts must agree across rates once that delay is aligned.
    const runs = new Map(STEP_RATES.map((hz) => {
        const rig = makeU2();
        rig.atmosphere.snapExposure(false, 'metered');
        return [hz, driveMetered(rig, hz, 6, (t) => (t < 1 ? KEY : t < 3.5 ? KEY - 3 : KEY + 1), () => true, 0)];
    }));
    const reference = runs.get(60);
    /** log2 exposure of the 60 Hz run at time t, linear between its frames. */
    const referenceAt = (t) => {
        const x = t * 60 - 1;
        const j = Math.min(Math.max(Math.floor(x), 0), reference.e.length - 2);
        const f = Math.min(Math.max(x - j, 0), 1);
        return Math.log2(reference.e[j]) * (1 - f) + Math.log2(reference.e[j + 1]) * f;
    };
    const lines = [];
    for (const hz of [30, 144]) {
        const run = runs.get(hz);
        const shift = 1 / hz - 1 / 60;
        let worst = 0;
        let unaligned = 0;
        for (let i = 0; i < run.e.length; i++) {
            const t = run.t[i];
            if (t - shift < 2 / 60 || t > 5.9) {
                continue;
            }
            worst = Math.max(worst, Math.abs(2 ** (Math.log2(run.e[i]) - referenceAt(t - shift)) - 1));
            unaligned = Math.max(unaligned, Math.abs(2 ** (Math.log2(run.e[i]) - referenceAt(t)) - 1));
        }
        assert.ok(worst < 0.03, `${hz} Hz differs by ${(worst * 100).toFixed(2)}%`);
        lines.push(`${hz} vs 60 Hz ${(worst * 100).toFixed(2)}% (${(unaligned * 100).toFixed(2)}% before aligning the median's frame)`);
    }
    console.log(`    ${lines.join(', ')}`);
});

// U-POST's meter: a reading on every METER.interval-th frame, its oldest band
// METER.bands·interval − 1 frames late (cameraExposure.js). The windows above
// are stated for a 3-frame readback with a reading every frame; the real
// cadence may only add its own latency: the extra readback frames, and the
// median's confirming reading arriving `interval` frames after the first
// instead of one. The steps below land on a meter frame (frame `hz` is even).
const METER_LAGS = [3, METER.bands * METER.interval - 1];
const cadenceLines = [];
for (const hz of STEP_RATES) {
    check(`metered at the meter's cadence at ${hz} Hz (a reading every ${METER.interval} frames, ${METER_LAGS.join(' or ')} frames late): the 3-frame response plus the meter's extra latency only (EMA weighted by the time since the last reading); the windows hold net of that latency`, () => {
        const scene = 2.5 / METERED_AE.strengthTunnel;
        const step = (t) => (t < 1 ? KEY : t < 4 ? KEY - scene : KEY);
        const reference = makeU2();
        reference.atmosphere.snapExposure(true, 'metered');
        const harness = driveMetered(reference, hz, 7, step, () => true);
        const harnessEntry = t90(harness, 1, 0, 2.5);
        const harnessExit = t90(harness, 4, 2.5, 0);
        const grant = hz === 30 ? 1 / 30 : 0;
        for (const lag of METER_LAGS) {
            const extra = (lag - 3 + METER.interval - 1) / hz;
            const rig = makeU2();
            rig.atmosphere.snapExposure(true, 'metered');
            const run = driveMetered(rig, hz, 7, step, () => true, lag, METER.interval);
            const entry = t90(run, 1, 0, 2.5);
            const exit = t90(run, 4, 2.5, 0);
            // One frame of tolerance: between readings the filter holds. An
            // EMA weighted by the frame's dt instead (twice the time constant
            // at interval 2) misses this by 2–6 frames on the exit.
            assert.ok(entry <= harnessEntry + extra + 1 / hz + 1e-9, `lag ${lag}: entry ${entry.toFixed(3)} s vs ${harnessEntry.toFixed(3)} + ${extra.toFixed(3)} s`);
            assert.ok(exit <= harnessExit + extra + 1 / hz + 1e-9, `lag ${lag}: exit ${exit.toFixed(3)} s vs ${harnessExit.toFixed(3)} + ${extra.toFixed(3)} s`);
            assert.ok(entry <= 1.5 + extra + grant + 1e-9, `lag ${lag}: entry ${entry.toFixed(3)} s over 1.5 s + the meter's ${extra.toFixed(3)} s`);
            assert.ok(exit <= 0.7 + extra + grant + 1e-9, `lag ${lag}: exit ${exit.toFixed(3)} s over 0.7 s + the meter's ${extra.toFixed(3)} s`);
            assert.ok(Math.abs(run.c[run.c.length - 1]) < 0.06, 'settles');
            const rig4 = makeU2();
            rig4.atmosphere.snapExposure(true, 'metered');
            const entry4 = t90(driveMetered(rig4, hz, 4, (t) => (t < 1 ? KEY : KEY - 4), () => true, lag, METER.interval), 1, 0, 3);
            assert.ok(entry4 <= 1.9 + extra + grant + 1e-9, `lag ${lag}: 4 EV scene entry ${entry4.toFixed(3)} s`);
            cadenceLines.push(`${hz} Hz lag ${lag}: entry ${entry.toFixed(2)} s, exit ${exit.toFixed(2)} s (+${(extra * 1000).toFixed(0)} ms meter latency), 4 EV ${entry4.toFixed(2)} s`);
        }
    });
}
console.log(`    ${cadenceLines.join('; ')}`);

check('metered: a meter on a fixed clock (a reading every 1/15 s: every 2nd, 4th or 9th–10th frame) gives the same AE at 30, 60 and 144 Hz within 3% (the EMA weighs a reading by the time since the last one)', () => {
    // At METER.interval the meter's period is in frames, so its sampling
    // differs by rate by design; on a fixed clock only the filter's time
    // weighting can make the rates differ. Weighted by the frame's dt
    // instead, the EMA's time constant would scale with the frames between
    // readings (2× at 30 Hz, 4× at 60 Hz, ~10× at 144 Hz).
    const scene = (t) => (t < 1 ? KEY : t < 3.5 ? KEY - 3 : KEY + 1);
    const runs = new Map(STEP_RATES.map((hz) => {
        const rig = makeU2();
        rig.atmosphere.snapExposure(false, 'metered');
        const run = { t: [], e: [] };
        let last = -1;
        for (let i = 0; i < 6 * hz; i++) {
            const t = i / hz;
            const tick = Math.floor(t * 15 + 1e-9);
            if (tick !== last) {
                last = tick;
                rig.atmosphere.setMeteredEV(scene(tick / 15), 0.8, true);
            }
            rig.atmosphere.update(1 / hz, CAMERA_POSITION, true, 'metered');
            run.t.push(t + 1 / hz);
            run.e.push(rig.renderer.toneMappingExposure);
        }
        return [hz, run];
    }));
    const reference = runs.get(60);
    const referenceAt = (t) => {
        const x = t * 60 - 1;
        const j = Math.min(Math.max(Math.floor(x), 0), reference.e.length - 2);
        const f = Math.min(Math.max(x - j, 0), 1);
        return Math.log2(reference.e[j]) * (1 - f) + Math.log2(reference.e[j + 1]) * f;
    };
    const lines = [];
    for (const hz of [30, 144]) {
        const run = runs.get(hz);
        // No frame-based delay to align: the median delays by one reading,
        // the same 1/15 s at every rate (144 Hz frames meet the clock up to
        // a frame late).
        let worst = 0;
        for (let i = 0; i < run.e.length; i++) {
            const t = run.t[i];
            if (t < 2 / 60 || t > 5.9) {
                continue;
            }
            worst = Math.max(worst, Math.abs(2 ** (Math.log2(run.e[i]) - referenceAt(t)) - 1));
        }
        assert.ok(worst < 0.03, `${hz} Hz differs by ${(worst * 100).toFixed(2)}%`);
        lines.push(`${hz} vs 60 Hz ${(worst * 100).toFixed(2)}%`);
    }
    console.log(`    ${lines.join(', ')}`);
});

check("metered: the filter runs in every model, so a switch into 'metered' meters the scene now, not the readings from before the last switch", () => {
    const rig = makeU2();
    rig.atmosphere.snapExposure(true, 'metered');
    driveMetered(rig, 60, 1, () => KEY, () => true, 3, METER.interval);
    // Two seconds in 'camera' while the scene darkens by 2 EV; the meter keeps reading.
    for (let i = 0; i < 120; i++) {
        if (i % METER.interval === 0) {
            rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
        }
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'camera');
    }
    rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'metered');
    const held = Math.log2(rig.atmosphere.exposureSteady() / rig.base);
    near(held, METERED_AE.strengthTunnel * 2, 'the first metered frame targets the current scene', 1e-6);
});

check("metered: dropMeterReadings (Game turns the meter off for the pilot's eye) moves nothing, and the first reading after it is the target, not out-voted by the old shot's", () => {
    const afterPilot = (drop) => {
        const rig = makeU2();
        rig.atmosphere.snapExposure(true, 'metered');
        driveMetered(rig, 60, 2, () => KEY, () => true, 3, METER.interval);
        // Two seconds of the pilot's eye: Game's meter is off, so no readings land.
        for (let i = 0; i < 120; i++) {
            rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye-adaptive');
        }
        const exposure = rig.renderer.toneMappingExposure;
        if (drop) {
            rig.atmosphere.dropMeterReadings();
        }
        assert.equal(rig.renderer.toneMappingExposure, exposure, 'the call itself leaves the picture alone');
        // Back to a metered view whose scene is 2 EV darker: its first reading.
        rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'metered');

        return Math.log2(rig.atmosphere.exposureSteady() / rig.base);
    };
    near(afterPilot(true), METERED_AE.strengthTunnel * 2, 'the first reading re-seeds the filter', 1e-6);
    // Control: without the drop, the median of three keeps the old shot for two more readings.
    assert.ok(Math.abs(afterPilot(false) - METERED_AE.strengthTunnel * 2) > 0.5, 'without the drop the old readings out-vote the new one');
});

check('metered: the dead zone holds under ±0.15 EV of meter noise, and a sustained 0.3 EV change moves and settles within 0.05 EV', () => {
    let seed = 7;
    const noise = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296 - 0.5) * 0.3;
    for (const hz of STEP_RATES) {
        const rig = makeU2();
        rig.atmosphere.snapExposure(false, 'metered');
        const run = driveMetered(rig, hz, 5, () => KEY + noise());
        assert.ok(run.c.every((c) => Math.abs(c) < 1e-12), `${hz} Hz: noise moved the exposure (${Math.max(...run.c.map(Math.abs))})`);
        // Scene 0.6 EV darker in the open (s = 0.5): target +0.3.
        const moved = driveMetered(rig, hz, 3, () => KEY - 0.6);
        const last = moved.c[moved.c.length - 1];
        assert.ok(last > 0.25 - 1e-9 && last <= 0.3 + 1e-9, `${hz} Hz: settled at ${last}`);
    }
});

check('metered: a one-frame +6 EV spike (a glint, the sun) is rejected outright by the median', () => {
    for (const hz of STEP_RATES) {
        const rig = makeU2();
        rig.atmosphere.snapExposure(false, 'metered');
        const spikeAt = Math.round(1.5 * hz);
        const run = driveMetered(rig, hz, 3, (t) => (Math.round(t * hz) === spikeAt ? KEY + 6 : KEY));
        assert.ok(run.c.every((c) => Math.abs(c) < 1e-12), `${hz} Hz: the spike moved the exposure`);
        // Two frames in a row are a change, not a spike: the median lets it through.
        const rig2 = makeU2();
        rig2.atmosphere.snapExposure(false, 'metered');
        const run2 = driveMetered(rig2, hz, 3, (t) => (Math.abs(Math.round(t * hz) - spikeAt) <= 1 ? KEY - 6 : KEY));
        assert.ok(Math.max(...run2.c) > 0.02, `${hz} Hz: a three-frame dip is followed (${Math.max(...run2.c)})`);
    }
});

check('metered: invalid, under-weighted or non-finite readings hold the view; no reading yet means the calibrated guess (0 in the open)', () => {
    const rig = makeU2();
    rig.atmosphere.snapExposure(false, 'metered');
    for (let i = 0; i < 120; i++) {
        rig.atmosphere.setMeteredEV(KEY - 3, 0.8, false);
        rig.atmosphere.setMeteredEV(KEY - 3, 0.01, true);
        rig.atmosphere.setMeteredEV(Number.NaN, 0.8, true);
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, false, 'metered');
    }
    near(rig.renderer.toneMappingExposure, rig.base, 'held at the key', 1e-12);
    near(rig.atmosphere.exposureSteady(), rig.base, 'steady too', 1e-12);
});

check('metered: exposureSteady is base·2^(held target): the LCD compensates where the AE is going, not the transient', () => {
    const rig = makeU2();
    rig.atmosphere.snapExposure(false, 'metered');
    const run = driveMetered(rig, 60, 1.2, (t) => (t < 0.2 ? KEY : KEY - 2 / METERED_AE.strengthTunnel), () => true);
    const steady = Math.log2(rig.atmosphere.exposureSteady() / rig.base);
    assert.ok(Math.abs(steady - 2) < 0.05, `steady ${steady}`);
    assert.ok(run.c[run.c.length - 1] < steady - 0.3, 'the view is still on its way');
});

check('metered: a cut snaps to the calibrated tunnel compensation, drops the filter, and the first reading after it re-seeds without the EMA lag', () => {
    const rig = makeU2();
    driveMetered(rig, 60, 2, () => KEY);
    assert.equal(rig.atmosphere.snapExposure(true, 'metered'), true);
    const expected = Math.min(METERED_AE.strengthTunnel * D_TODAY, C_MAX);
    near(Math.log2(rig.renderer.toneMappingExposure / rig.base), expected, 'snap inside', 1e-9);
    // Readings after the cut that agree with the guess keep the view still.
    const run = driveMetered(rig, 60, 1, () => KEY - expected / METERED_AE.strengthTunnel, () => true);
    assert.ok(run.c.every((c) => Math.abs(c - expected) < 0.2 + 1e-9), 'no step after the cut');
    // The hold: a snap back out within TUNNEL_FLAG_HOLD of the flip is refused.
    const held = makeU2();
    held.atmosphere.snapExposure(false, 'metered');
    held.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'metered');
    assert.equal(held.atmosphere.snapExposure(false, 'metered'), false, 'refused inside the hold');
});

check('metered: switching camera ↔ metered ↔ eye mid-tunnel never jumps more than one integrator step', () => {
    for (const hz of STEP_RATES) {
        const dt = 1 / hz;
        for (const [from, to] of [['camera', 'metered'], ['metered', 'camera'], ['eye', 'metered'], ['metered', 'eye']]) {
            const rig = makeU2();
            for (let i = 0; i < 4 * hz; i++) {
                rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
                rig.atmosphere.update(dt, CAMERA_POSITION, i > hz, from);
            }
            const before = rig.renderer.toneMappingExposure;
            rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
            rig.atmosphere.update(dt, CAMERA_POSITION, true, to);
            const stops = Math.abs(Math.log2(rig.renderer.toneMappingExposure / before));
            const bound = to === 'eye' ? 3 * (1 - Math.exp(-1.8 * dt)) : TUNNEL_AE.camera.closeCap * dt + 1e-9;
            assert.ok(stops <= bound, `${from} → ${to} at ${hz} Hz: ${stops}`);
        }
    }
});

check(`metered: under a frame-mean strobe of ±0.5 EV at 3–30 Hz (tree shadows, bridges) the AE adds less than a 10% flash step to the picture (a reading every frame, and every ${METER.interval})`, () => {
    // The picture is the scene times the exposure: the AE must not add a
    // flicker of its own on top of what the scene already does (WCAG 2.3.1).
    const lines = [];
    for (const hz of STEP_RATES) {
        let worst = 0;
        for (const [strobe, interval] of [3, 4, 5, 7, 10, 15, 20, 30].flatMap((f) => [[f, 1], [f, METER.interval]])) {
            const rig = makeU2();
            rig.atmosphere.snapExposure(false, 'metered');
            const sceneAt = (t) => (Math.floor(t * 2 * strobe) % 2 === 0 ? 0.5 : -0.5);
            const run = driveMetered(rig, hz, 5, (t) => KEY + sceneAt(t), () => false, 3, interval);
            let low = Infinity;
            let high = -Infinity;
            for (let i = 0; i < run.c.length; i++) {
                if (run.t[i] < 1) {
                    continue;
                }
                const picture = sceneAt(run.t[i] - 1 / hz) + run.c[i];
                low = Math.min(low, picture);
                high = Math.max(high, picture);
            }
            const added = high - low - 1;
            worst = Math.max(worst, added);
            assert.ok(added < FLASH_STOPS, `${hz} Hz strobe ${strobe} Hz, a reading every ${interval}: the AE adds ${added.toFixed(3)} EV to the picture's swing`);
        }
        lines.push(`${hz} Hz +${Math.max(0, worst).toFixed(3)} EV`);
    }
    console.log(`    the AE's share of a ±0.5 EV strobe's swing: ${lines.join(', ')}`);
});

check('flicker-safe: the camera AE runs at half its rates (+1 / −2.5 EV/s) and 0.75 of its ceiling', () => {
    for (const hz of STEP_RATES) {
        const dt = 1 / hz;
        const rig = makeU2();
        rig.atmosphere.setFlickerSafe(true);
        rig.atmosphere.snapExposure(false, 'metered');
        const run = driveMetered(rig, hz, 6, (t) => (t < 0.5 ? KEY : KEY - 12), () => true, 0);
        let fastest = 0;
        for (let i = 1; i < run.c.length; i++) {
            fastest = Math.max(fastest, (run.c[i] - run.c[i - 1]) / dt);
        }
        assert.ok(fastest <= 1 + 1e-6, `${hz} Hz: opens at ${fastest} EV/s`);
        near(run.c[run.c.length - 1], C_MAX * 0.75, `${hz} Hz ceiling`, METERED_AE.deadZoneExit);
        const back = driveMetered(rig, hz, 3, () => KEY + 12, () => true, 0);
        let fastestClose = 0;
        for (let i = 1; i < back.c.length; i++) {
            fastestClose = Math.min(fastestClose, (back.c[i] - back.c[i - 1]) / dt);
        }
        assert.ok(fastestClose >= -2.5 - 1e-6, `${hz} Hz: closes at ${fastestClose} EV/s`);
        // Off again: the full rates.
        rig.atmosphere.setFlickerSafe(false);
        const full = driveMetered(rig, hz, 6, () => KEY - 12, () => true, 0);
        near(full.c[full.c.length - 1], C_MAX, `${hz} Hz full ceiling`, METERED_AE.deadZoneExit);
    }
});

// ─── The camera's own tunnel (TV shots) ──────────────────────────────────────

check("camera progress: a TV post outside the portal (−1) never dims while the car is in the bore; in the bore it follows T5 exactly", () => {
    for (const hz of STEP_RATES) {
        const dt = 1 / hz;
        const tv = makeU2();
        const flagOnly = makeU2();
        const inBore = makeU2();
        for (let i = 0; i < 10 * hz; i++) {
            const carIn = i >= 3 * hz && i < 7 * hz;
            tv.atmosphere.update(dt, CAMERA_POSITION, carIn, 'camera', -1);
            flagOnly.atmosphere.update(dt, CAMERA_POSITION, carIn, 'camera');
            inBore.atmosphere.update(dt, CAMERA_POSITION, false, 'camera', carIn ? 1300 : 1000);
            near(tv.renderer.toneMappingExposure, tv.base, `${hz} Hz TV frame ${i}`, 1e-12);
            assert.equal(inBore.renderer.toneMappingExposure, flagOnly.renderer.toneMappingExposure, `${hz} Hz frame ${i}: the camera's bore is the car's flag`);
        }
    }
});

// ─── P0 (setTunnelLit, D5) ───────────────────────────────────────────────────

/**
 * A camera at `speed` m/s through Monaco's bore: the scene is D·inside(s)
 * darker (tunnelLight.js's ramp), D = D_LIT with P0 and D_TODAY without it
 * (today's bore already shades the sun: the calibrated darkness). Returns the
 * image EV (scene + exposure, relative to the open road at base) per frame.
 */
function litPass(model, hz, { speed = 72, lit = true, lag = 3, darknessLit = D_LIT } = {}) {
    const rig = makeU2();
    rig.atmosphere.setTunnelLit(lit);
    const dt = 1 / hz;
    const tunnel = MONACO.tunnel;
    const start = tunnel.from - 150;
    const frames = Math.round(((tunnel.to + 200 - start) / speed) * hz);
    const queue = [];
    const out = { t: [], image: [], inside: [] };
    for (let i = 0; i < frames; i++) {
        const s = start + speed * i * dt;
        const inside = tunnelInside(s, tunnel);
        const darkness = lit ? darknessLit : D_TODAY;
        queue.push(KEY - darkness * inside);
        if (queue.length > lag) {
            rig.atmosphere.setMeteredEV(queue.shift(), 0.8, true);
        }
        rig.atmosphere.update(dt, CAMERA_POSITION, false, model, s);
        out.t.push((i + 1) * dt);
        out.inside.push(inside);
        out.image.push(-darkness * inside + Math.log2(rig.renderer.toneMappingExposure / rig.base));
    }

    return out;
}

check(`P0 'eye' (the pilot): the lit tunnel looks as today (the compensation is P0's extra D_lit − D_today = ${(D_LIT - D_TODAY).toFixed(2)} EV plus the near field the meter rejects, ${EYE_EXTRA[0]} EV, which the pilot's frame also loses), ×0.62 settled, frame for frame within 0.1 EV, no transient`, () => {
    for (const hz of STEP_RATES) {
        const lit = litPass('eye', hz, { darknessLit: D_LIT + EYE_EXTRA[0] });
        const today = litPass('eye', hz, { lit: false });
        let worst = 0;
        for (let i = 0; i < lit.image.length; i++) {
            worst = Math.max(worst, Math.abs(lit.image[i] - today.image[i]));
        }
        assert.ok(worst < 0.1, `${hz} Hz: the pilot's tunnel differs from today by ${worst.toFixed(3)} EV`);
        const settled = lit.image[lit.inside.lastIndexOf(1)];
        assert.ok(Math.abs(settled - (Math.log2(0.62) - D_TODAY)) < 0.1, `${hz} Hz: settled at ${settled.toFixed(3)} EV (today: ×0.62 of today's bore)`);
    }
});

check("P0 'camera' (scripted, keyed on the camera's progress): no faked dip, the scene's own entry dip reaches ≥ 80% of D, recovery towards min(0.75·D, cMax)", () => {
    const lines = [];
    for (const hz of STEP_RATES) {
        const run = litPass('camera', hz);
        const dip = Math.min(...run.image);
        assert.ok(dip <= -0.8 * D_LIT, `${hz} Hz: the dip ${dip.toFixed(2)} EV is under 80% of D`);
        const settle = Math.min(METERED_AE.strengthTunnel * D_LIT, C_MAX) - D_LIT;
        const settled = run.image[run.inside.lastIndexOf(1)];
        assert.ok(Math.abs(settled - settle) < 0.1, `${hz} Hz: settles at ${settled.toFixed(2)}, not ${settle.toFixed(2)}`);
        lines.push(`${hz} Hz dip ${dip.toFixed(2)} (${((dip / -D_LIT) * 100).toFixed(0)}% of D), settled ${settled.toFixed(2)}`);
    }
    // Today (no P0) the script fakes T5's dip, 1.29 of its 1.8-stop step: living's Q9, unchanged.
    const today = drive(makeAtmosphere(), 60, [[3, false, 'camera'], [4, true, 'camera']]);
    lines.push(`today's T5 dip ${Math.log2(Math.min(...today.e) / today.e[0]).toFixed(2)} of 1.8`);
    console.log(`    ${lines.join('; ')}`);
});

check("P0 'metered': the meter sees the dark tunnel; the view recovers towards min(0.75·D, cMax) and the entry stays a black hole", () => {
    for (const hz of STEP_RATES) {
        const run = litPass('metered', hz);
        const settle = Math.min(METERED_AE.strengthTunnel * D_LIT, C_MAX) - D_LIT;
        const settled = run.image[run.inside.lastIndexOf(1)];
        assert.ok(Math.abs(settled - settle) < 0.15, `${hz} Hz: settles at ${settled.toFixed(2)}, not ${settle.toFixed(2)}`);
        assert.ok(Math.min(...run.image) <= -0.8 * D_LIT, `${hz} Hz: the black hole`);
    }
});

check("P0 'eye', settled deep in the bore: the compensation is exactly D_lit − D_today plus tunnelLight's eyeExtraEV, the phone's larger (its bore is sunlit today)", () => {
    const deep = 0.5 * (MONACO.tunnel.from + MONACO.tunnel.to);
    const stops = (lowPower) => {
        const lit = makeU2({ lowPower });
        const plain = makeU2({ lowPower });
        lit.atmosphere.setTunnelLit(true);
        // Long enough for the eye's crossfade (1.8/s) to forget the take-over at the switch.
        for (let i = 0; i < 900; i++) {
            lit.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye', deep);
            plain.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye', deep);
        }
        return Math.log2(lit.renderer.toneMappingExposure / plain.renderer.toneMappingExposure);
    };
    const desktop = stops(false);
    const phone = stops(true);
    assert.ok(Math.abs(desktop - (Math.max(0, D_LIT - D_TODAY) + EYE_EXTRA[0])) < 1e-3, `desktop: ${desktop}`);
    assert.ok(Math.abs(phone - (Math.max(0, D_LIT - D_TODAY) + EYE_EXTRA[1])) < 1e-3, `phone: ${phone}`);
});

check("P0 scaleGradeForTunnel: the grade's pre-exposure lift and black point come back by 2^−(ΔD + extra)·inside in a lit bore; untouched in the open and unlit (no write at all), the lift put back on the way out", () => {
    const base = new THREE.Vector3(0, 0.001, 0.003);
    // As Game keeps it: uLift is the grade's own lift (base is copied from it after every setGrade).
    const grade = { uLift: { value: base.clone() }, uContrast: { value: 1.02 } };
    const deep = 0.5 * (MONACO.tunnel.from + MONACO.tunnel.to);
    for (const lowPower of [false, true]) {
        const rig = makeU2({ lowPower });
        // Unlit: the lift is the grade's own, the contrast as written, at any depth; nothing is written
        // (a sentinel in uLift survives): no identity rewrite per frame.
        for (const s of [MONACO.tunnel.from - 100, deep]) {
            rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye', s);
            grade.uContrast.value = 1.02;
            rig.atmosphere.scaleGradeForTunnel(grade, base);
            assert.deepEqual(grade.uLift.value.toArray(), base.toArray());
            assert.equal(grade.uContrast.value, 1.02);
            grade.uLift.value.x = 42;
            rig.atmosphere.scaleGradeForTunnel(grade, base);
            assert.equal(grade.uLift.value.x, 42, 'unlit: no write');
            grade.uLift.value.copy(base);
        }
        rig.atmosphere.setTunnelLit(true);
        // Lit, in the open: still the grade's own.
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, false, 'eye', MONACO.tunnel.from - 100);
        grade.uContrast.value = 1.02;
        rig.atmosphere.scaleGradeForTunnel(grade, base);
        assert.deepEqual(grade.uLift.value.toArray(), base.toArray(), 'lit, open road');
        assert.equal(grade.uContrast.value, 1.02);
        // Lit, deep inside: both offsets by the eye's whole compensation.
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye', deep);
        grade.uContrast.value = 1.02;
        rig.atmosphere.scaleGradeForTunnel(grade, base);
        const scale = 2 ** -(Math.max(0, D_LIT - D_TODAY) + EYE_EXTRA[lowPower ? 1 : 0]);
        assert.ok(Math.abs(grade.uLift.value.z - 0.003 * scale) < 1e-12 && grade.uLift.value.x === 0, `lift ${grade.uLift.value.z}`);
        assert.ok(Math.abs(grade.uContrast.value - (1 + 0.02 * scale)) < 1e-12, `contrast ${grade.uContrast.value}`);
        // The black point it takes off a pixel, 0.18·(c − 1), times the exposure the bore gains: today's.
        assert.ok(Math.abs(0.18 * (grade.uContrast.value - 1) / scale - 0.18 * 0.02) < 1e-12);
        // Switched off mid-bore: the next call puts the grade's own lift back, then writes nothing again.
        rig.atmosphere.setTunnelLit(false);
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, 'eye', deep);
        grade.uContrast.value = 1.02;
        rig.atmosphere.scaleGradeForTunnel(grade, base);
        assert.deepEqual(grade.uLift.value.toArray(), base.toArray(), 'the restoring call');
        assert.equal(grade.uContrast.value, 1.02);
        grade.uLift.value.x = 42;
        rig.atmosphere.scaleGradeForTunnel(grade, base);
        assert.equal(grade.uLift.value.x, 42, 'then no write');
        grade.uLift.value.copy(base);
        rig.atmosphere.dispose();
    }
});

check('setTunnelLit flips without a jump, mid-tunnel, in every model', () => {
    for (const model of ['eye', 'camera', 'metered']) {
        const rig = makeU2();
        for (let i = 0; i < 300; i++) {
            rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
            rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, model, 1300);
        }
        const before = rig.renderer.toneMappingExposure;
        rig.atmosphere.setTunnelLit(true);
        rig.atmosphere.setMeteredEV(KEY - 2, 0.8, true);
        rig.atmosphere.update(1 / 60, CAMERA_POSITION, true, model, 1300);
        const step = Math.abs(Math.log2(rig.renderer.toneMappingExposure / before));
        // 'eye' adds its static compensation at once (it cancels the scene's
        // own drop, which flips with the same switch); the integrator models
        // take over from the screen.
        const bound = model === 'eye' ? (D_LIT - D_TODAY + EYE_EXTRA[0]) * tunnelInside(1300, MONACO.tunnel) + 0.01 : TUNNEL_AE.camera.openCap / 60 + 1e-9;
        assert.ok(step <= bound, `${model}: ${step}`);
    }
});

// ─── Cost ────────────────────────────────────────────────────────────────────

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    check(`update (every model, the weather ease, the camera's progress, P0) + setMeteredEV + snapExposure + exposureSteady + setVeil + lightingSnapshot + cloudTransmittanceInto allocate nothing on TurboFan (setMeteredReading; median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the atmosphere frame allocates ${clean.toFixed(1)} B/call`);
    });
}

check('the camera model costs a few flops over eye on both tiers', () => {
    const lines = [];
    for (const lowPower of [true, false]) {
        const perCall = {};
        for (const model of ['eye', 'camera']) {
            const { atmosphere } = makeAtmosphere({ lowPower });
            const frames = 20000;
            let best = Infinity;
            for (let round = 0; round < 8; round++) {
                const start = performance.now();
                for (let i = 0; i < frames; i++) {
                    atmosphere.update(1 / 60, CAMERA_POSITION, (i & 255) < 128, model);
                }
                best = Math.min(best, (performance.now() - start) / frames);
            }
            perCall[model] = best * 1e6;
            atmosphere.dispose();
        }
        const extra = perCall.camera - perCall.eye;
        lines.push(`${lowPower ? 'lowPower' : 'desktop'} eye ${perCall.eye.toFixed(0)} ns, camera ${perCall.camera.toFixed(0)} ns`);
        // Generous: the branch is ~20 flops and two transcendental calls; a
        // loaded machine (Blender builds) must not flake this.
        assert.ok(extra < 1000, `the camera branch adds ${extra.toFixed(0)} ns per frame`);
    }
    console.log(`    per update(): ${lines.join('; ')}`);
});

/**
 * The per-frame API as Game drives it, for the allocation probe: tunnel
 * passes, a model switch every few hundred frames, the steady readback and
 * a veil ramp.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const renderer = { toneMappingExposure: 1 };
    // U2: the flag on, so the weather ease, the metered filter, the camera's
    // progress, the snapshot and the cloud transmittance all run too.
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: circuitFor('monaco'), lowPower: false, slug: 'monaco', visualsV2: true });
    const position = new THREE.Vector3(0, 2, 0);
    const models = ['camera', 'eye', 'metered', 'eye-adaptive'];
    const sink = new Float64Array(2);
    const kept = new Array(64).fill(null);
    const snapshot = createLightingSnapshot();
    const sunDir = new THREE.Vector3(0.3, 0.6, 0.2).normalize();
    // U-POST's poll() record, refilled in place.
    const reading = { ev: 0.5, weightFrac: 0.6, valid: true, tag: 0 };
    // Game reaches the atmosphere from separate methods (#updateExposure,
    // #updateCockpitLightRig, the snapshot consumers, the lens model); the
    // stages below keep that shape, so one oversized probe closure does not
    // decide what TurboFan inlines.
    const exposureStage = (i, model, progress) => {
        if (i % 300 === 7) {
            // A cut now and then, across the portal or not.
            sink[0] += atmosphere.snapExposure((i % 600) < 250, model, progress) ? 1 : 0;
        }
        atmosphere.update(1 / 60, position, (i % 600) < 250, model, progress);
    };
    const rigStage = () => {
        sink[0] += atmosphere.exposureSteady();
    };
    const lightStage = () => {
        sink[0] += atmosphere.lightingSnapshot(snapshot).sunScale;
    };
    const lensStage = () => {
        atmosphere.cloudTransmittanceInto(sunDir, sink, 1);
    };
    const meterStage = (i) => {
        reading.ev = -2 + ((i * 7) % 13) * 0.1;
        atmosphere.setMeteredReading(reading);
    };

    return (i) => {
        position.x = (i % 1000) * 0.5;
        const model = models[(i >> 9) & 3];
        const progress = (i & 1) === 0 ? 1100 + (i % 600) : Number.NaN;
        if (i % 700 === 3) {
            // The weather flips now and then: its ease runs for 2 s of frames.
            atmosphere.setWeather((i / 700) % 2 < 1);
        }
        if (i % 1100 === 5) {
            atmosphere.setTunnelLit((i / 1100) % 2 < 1);
            atmosphere.setFlickerSafe((i / 1100) % 3 < 1);
        }
        meterStage(i);
        exposureStage(i, model, progress);
        rigStage();
        atmosphere.setVeil((i % 120) / 120);
        lightStage();
        lensStage();
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

console.log(`\nAtmosphere exposure: ${checks} checks passed.`);
