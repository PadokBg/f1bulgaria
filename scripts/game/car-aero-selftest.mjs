/**
 * Active aero on „Падок P26" (car wave 5, plan W5-1 / W5-2 / W5-3; P26 spec
 * v1.1 §1.3 and §5.5 "Straight vs Corner Mode changes ≥ 25% of the rear
 * wing's pixels"; contract `extras.padok.aero`):
 *
 * - the mode rule, table-driven (carAero.stepAero): Straight Mode only when
 *   v ≥ 55 m/s, throttle ≥ 0.95, |steer| < 0.08 and brake ≤ 0.02 have all
 *   held 0.25 s; Corner Mode at once on brake > 0.02 or v < 50 m/s, on
 *   |steer| ≥ 0.12 once held 0.15 s (a lane change's flick keeps the flaps
 *   open), and after such a steer exit the entry needs 1 s (no close and
 *   reopen within a second: car wave 5 review); the steer hysteresis
 *   0.08–0.12; a replay's binary throttle
 *   that drops to 0 at top speed keeps Straight Mode; dt clamped to 0.1 s;
 *   resetAero;
 * - the flaps' progress: 0 → 1 in 0.35 s ± one frame, the uniform carries
 *   smoothstep(progress) and is written only while it changes;
 * - aeroFlaps / flapMatrix (the CPU mirror of the paint's GLSL) on the
 *   shipped template: parts 1, 2, 3, unit axes, identity at rest, every
 *   flap's trailing edge moves down, fwFlapR is fwFlapL mirrored in x, the
 *   open flaps stay inside the car's measured bounds + 0.05 m;
 * - updateCarRig with the aero toggling allocates nothing per frame
 *   (10,000 frames, TurboFan probe with a one-object-per-call control).
 *
 * --gpu (headless Chromium / SwiftShader): the shipped template's LOD0,
 * LOD1 and LOD2 bodies in the real paint program from the live chase
 * framing (and a front view for the front flaps): where camera.js settles
 * behind a car held at top speed (13.2 m back, 97°: the W1.1 feed-forward;
 * the fixed 8.8 m / 88° camera the checks used before is the parked car's
 * framing, never seen in Straight Mode), and at the Straight Mode entry
 * speed for the pixel-change rule, on a 1920x1080 frame (the wing is ~470
 * px there; at 960x540 it fell under the checks' pixel floors). uAero 0 vs 1
 * changes ≥ 25 % of the rear wing's pixels at LOD0 and LOD1 from both and
 * moves the LOD2 flap;
 * the GPU flap transform equals the CPU mirror (positions AND normals: the
 * open flap drawn by the shader against the CPU-turned geometry drawn at
 * uAero 0), judged inside the part's own mask (rear wing from the chase,
 * front flaps from ahead: ≤ 2 % of the mask off by more than 2/255 and
 * ≤ 0.25 % by more than 8/255, i.e. single edge-tie pixels) because a
 * frame-wide share is larger than the whole rear wing; the open flaps lit
 * like the closed ones (no NaN or zero normals); uAero back at 0 draws the
 * first frame exactly; one car-paint program; no GL error. With `--baseline <dir>` (a
 * copy of resources/js/game from before wave 5) the same scene at uAero 0
 * is drawn with that directory's carPaint.js too and no pixel may differ
 * by more than 1/255.
 *
 *   node scripts/game/car-aero-selftest.mjs [--no-gpu | --gpu] [--baseline <dir>]
 *   PADOK_AERO_SHOTS=<dir> also writes the GPU frames as PNGs (scratch evidence).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { attachCarTemplate, buildCar, resetCarAero, updateCarRig } from '../../resources/js/game/car.js';
import { AERO_IN, AERO_OUT, AERO_RULE, AERO_STRIDE, aeroFlaps, createAero, flapMatrix, resetAero, stepAero } from '../../resources/js/game/carAero.js';
import { applyCornerPatch, createPaintMaterial } from '../../resources/js/game/carPaint.js';
import { createChaseCamera } from '../../resources/js/game/camera.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { CAR } from '../../resources/js/game/physics.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { DEFAULT_MOUNTS, encodePng, runGpuHarness } from './lib/gpu-harness.mjs';

/** 60 Hz. */
const FRAME = 1 / 60;
/** A double boxed on the young heap (V8, pointer compression). */
const BOXED_DOUBLE = 16;
/** The rear wing assembly in the body frame: every vertex of a triangle at or behind this z and at or above this y. */
const REAR_WING = Object.freeze({ zMax: -1.9, yMin: 0.55 });
/** Spec v1.1 §5.5: Straight vs Corner Mode changes at least this share of the rear wing's pixels. */
const REAR_WING_CHANGE = 0.25;
/**
 * Shader vs CPU mirror, inside a flap mask: at most `share` of the mask's
 * pixels off by more than `off` (in 1/255), and at most `ties` of them (the
 * share floored to whole pixels) off by more than `worst`. From the chase
 * camera the rear wing is a few hundred pixels (472 at LOD0 from top speed
 * on the 1920x1080 frame), so a frame-wide limit (0.2 % of 1920x1080 =
 * 4,147 px) could not see a wrong rear flap. The ties are lone pixels on a
 * triangle edge where the rasteriser's edge rule picks the other side for
 * the GPU-turned and the CPU-turned float32 pose (the front view at LOD0
 * has 32 of 29,326, up to 157/255 where background meets flap); the chase
 * framing has none at any LOD, and a wrong flap is hundreds.
 */
const MIRROR_MATCH = Object.freeze({ share: 0.02, off: 2, ties: 0.0025, worst: 8 });

// After the constants: the probe child's frame reads FRAME.
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(await aeroFrame(process.argv[3]), { frames: 10000 });
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    try {
        test();
    } catch (error) {
        console.error(`✗ ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

const template = await loadShippedCarTemplate();
const padok = template.padok;

// ── The mode rule ────────────────────────────────────────────────────────

/** A fresh machine with a counting uniform (every write of uAero.value is counted). */
function machine() {
    let value = 0;
    const uniform = {
        writes: 0,
        get value() {
            return value;
        },
        set value(next) {
            uniform.writes++;
            value = next;
        },
    };
    return createAero(padok, uniform);
}

/** One frame of input; returns the mode after it. */
function step(aero, { v = 0, throttle = 0, brake = 0, steer = 0, dt = FRAME } = {}) {
    const buf = aero.buf;
    buf[AERO_IN.DT] = dt;
    buf[AERO_IN.SPEED] = v;
    buf[AERO_IN.THROTTLE] = throttle;
    buf[AERO_IN.BRAKE] = brake;
    buf[AERO_IN.STEER] = steer;
    stepAero(aero);
    return buf[AERO_OUT.MODE];
}

/** Runs `frames` frames of one input; returns the first frame (1-based) in Straight Mode, or 0. */
function hold(aero, input, frames) {
    for (let frame = 1; frame <= frames; frame++) {
        if (step(aero, input) === 1) {
            return frame;
        }
    }
    return 0;
}

const FLAT_OUT = Object.freeze({ v: 70, throttle: 1, brake: 0, steer: 0 });

check('AERO_RULE, slots and stride as the plan binds them (§2.1)', () => {
    assert.deepEqual({ ...AERO_RULE }, { enterSpeed: 55, exitSpeed: 50, throttle: 0.95, brake: 0.02, steerIn: 0.08, steerOut: 0.12, steerHold: 0.15, hold: 0.25, reentry: 1, dtMax: 0.1 });
    assert.deepEqual({ ...AERO_IN }, { DT: 3, SPEED: 4, THROTTLE: 5, BRAKE: 6, STEER: 7 });
    assert.deepEqual({ ...AERO_OUT }, { MODE: 0, HOLD: 1, T: 2, STEERING: 8 });
    assert.equal(AERO_STRIDE, 9);
    const aero = machine();
    assert.equal(aero.buf.length, AERO_STRIDE);
    assert.ok(aero.buf instanceof Float64Array);
    assert.ok(Math.abs(aero.rate - 1 / padok.aero.transitionS) < 1e-12 && padok.aero.transitionS === 0.35);
    assert.equal(aero.uAero.value, 0);
});

check('entry: Straight Mode once v ≥ 55, throttle ≥ 0.95, |steer| < 0.08 and brake ≤ 0.02 have held 0.25 s (15–16 frames at 60 Hz), never before', () => {
    const at = hold(machine(), FLAT_OUT, 120);
    assert.ok(at >= 15 && at <= 16, `Straight Mode at frame ${at}`);
    // Exactly at the thresholds still enters.
    const edge = hold(machine(), { v: 55, throttle: 0.95, brake: 0.02, steer: 0.0799 }, 120);
    assert.ok(edge >= 15 && edge <= 16, `at the thresholds: frame ${edge}`);
});

check('entry blocked: each of the four conditions alone keeps Corner Mode for good (2 s)', () => {
    const rows = [
        ['v 54.9 m/s', { ...FLAT_OUT, v: 54.9 }],
        ['throttle 0.94', { ...FLAT_OUT, throttle: 0.94 }],
        ['|steer| 0.08', { ...FLAT_OUT, steer: 0.08 }],
        ['steer −0.1', { ...FLAT_OUT, steer: -0.1 }],
        ['brake 0.021', { ...FLAT_OUT, brake: 0.021 }],
        ['reversing −70 m/s', { ...FLAT_OUT, v: -70 }],
    ];
    for (const [label, input] of rows) {
        const aero = machine();
        assert.equal(hold(aero, input, 120), 0, label);
        assert.equal(aero.uAero.value, 0, label);
    }
});

check('the hold starts over: 0.2 s of the conditions, one frame without them, then a full 0.25 s again', () => {
    const aero = machine();
    assert.equal(hold(aero, FLAT_OUT, 12), 0);
    assert.equal(step(aero, { ...FLAT_OUT, steer: 0.1 }), 0, 'between the steer thresholds in Corner Mode: no entry, the hold resets');
    assert.equal(aero.buf[AERO_OUT.HOLD], 0);
    const at = hold(aero, FLAT_OUT, 60);
    assert.ok(at >= 15 && at <= 16, `again after ${at} frames`);
});

check('exit at once (the same frame): brake > 0.02 or v < 50 m/s; on |steer| ≥ 0.12 once it has held 0.15 s (9–10 frames at 60 Hz), arming the 1 s re-entry', () => {
    for (const [label, input] of [
        ['brake 0.03', { ...FLAT_OUT, brake: 0.03 }],
        ['v 49.9', { ...FLAT_OUT, v: 49.9 }],
        ['a spin: v −5', { ...FLAT_OUT, v: -5 }],
    ]) {
        const aero = machine();
        assert.ok(hold(aero, FLAT_OUT, 30) > 0, label);
        assert.equal(step(aero, input), 0, `${label}: Corner Mode at once`);
        assert.equal(aero.buf[AERO_OUT.HOLD], 0, label);
    }
    for (const [label, input] of [
        ['steer 0.12', { ...FLAT_OUT, steer: 0.12 }],
        ['steer −0.2', { ...FLAT_OUT, steer: -0.2 }],
    ]) {
        const aero = machine();
        assert.ok(hold(aero, FLAT_OUT, 30) > 0, label);
        let frames = 0;
        while (step(aero, input) === 1) {
            frames++;
            assert.ok(frames < 60, `${label}: never closed`);
        }
        assert.ok(frames + 1 >= 9 && frames + 1 <= 10, `${label}: Corner Mode on frame ${frames + 1}`);
        assert.ok(Math.abs(aero.buf[AERO_OUT.HOLD] - (AERO_RULE.hold - AERO_RULE.reentry)) < 1e-12, `${label}: re-entry armed (${aero.buf[AERO_OUT.HOLD]})`);
    }
});

check('a lane change keeps Straight Mode: |steer| 0.2 for 0.13 s, then the other way; a steer exit reopens only after 1 s of the conditions; a brake clears that (0.25 s again)', () => {
    const aero = machine();
    assert.ok(hold(aero, FLAT_OUT, 30) > 0);
    for (const steer of [0.2, -0.2, 0.2]) {
        for (let frame = 0; frame < 8; frame++) {
            assert.equal(step(aero, { ...FLAT_OUT, steer }), 1, `flick ${steer}: still open`);
        }
        // Between the flicks the wheel passes the hysteresis band: the spell starts over.
        assert.equal(step(aero, { ...FLAT_OUT, steer: 0.1 }), 1);
    }
    // A real steer exit, then the conditions back at once: no reopening for 1 s.
    while (step(aero, { ...FLAT_OUT, steer: 0.3 }) === 1);
    for (let frame = 0; frame < 20; frame++) step(aero, { ...FLAT_OUT, steer: 0.3 });
    const back = hold(aero, FLAT_OUT, 120);
    assert.ok(back >= 60 && back <= 61, `reopened after ${back} frames (1 s at 60 Hz)`);
    // A brake after the steer exit: a corner; the next straight opens after the usual 0.25 s.
    while (step(aero, { ...FLAT_OUT, steer: -0.3 }) === 1);
    step(aero, { ...FLAT_OUT, brake: 0.5 });
    const usual = hold(aero, FLAT_OUT, 120);
    assert.ok(usual >= 15 && usual <= 16, `after a brake: ${usual} frames`);
});

check('hysteresis: Straight Mode holds with |steer| 0.08–0.12, v 50–55, the throttle lifted and brake ≤ 0.02; Corner Mode does not enter there', () => {
    const aero = machine();
    assert.ok(hold(aero, FLAT_OUT, 30) > 0);
    for (const input of [{ ...FLAT_OUT, steer: 0.1 }, { ...FLAT_OUT, steer: -0.119 }, { ...FLAT_OUT, v: 50 }, { ...FLAT_OUT, v: 54 }, { ...FLAT_OUT, throttle: 0 }, { ...FLAT_OUT, brake: 0.02 }]) {
        for (let i = 0; i < 60; i++) {
            assert.equal(step(aero, input), 1, JSON.stringify(input));
        }
    }
    const corner = machine();
    assert.equal(hold(corner, { ...FLAT_OUT, steer: 0.1 }, 120), 0, 'steer 0.1 never enters');
});

check('a replay lap (binary throttle 0|1 that drops to 0 near top speed, steer reconstructed with noise): Straight Mode down the straight, closed at the braking point', () => {
    // ReplayOut: throttle = accel > 0.5 m/s² (1 while accelerating, 0 once the car tops out), brake 0|1.
    const aero = machine();
    let v = 40;
    let opened = -1;
    let closedAt = -1;
    let flips = 0;
    let last = 0;
    for (let frame = 0; frame < 60 * 12; frame++) {
        const t = frame / 60;
        let throttle = 1;
        let brake = 0;
        if (t < 6) {
            v = Math.min(92, v + 9 * FRAME);
            throttle = v < 91.5 ? 1 : 0;
        } else if (t >= 9) {
            brake = 1;
            v = Math.max(20, v - 40 * FRAME);
        } else {
            throttle = 0;
        }
        const steer = 0.05 * Math.sin(frame * 0.9);
        const mode = step(aero, { v, throttle, brake, steer });
        if (mode !== last) {
            flips++;
            last = mode;
        }
        if (mode === 1 && opened < 0) opened = t;
        if (mode === 0 && opened >= 0 && closedAt < 0) closedAt = t;
    }
    assert.ok(opened > 0 && opened < 3, `opened at ${opened.toFixed(2)} s`);
    assert.ok(Math.abs(closedAt - 9) < FRAME / 2, `closed at the first braking frame (${closedAt.toFixed(3)} s)`);
    assert.equal(flips, 2, 'one opening, one closing: no flicker on the straight');
});

check('dt clamp: a 1 s frame counts as 0.1 s for the hold and the progress', () => {
    const aero = machine();
    step(aero, { ...FLAT_OUT, dt: 1 });
    assert.ok(Math.abs(aero.buf[AERO_OUT.HOLD] - 0.1) < 1e-12);
    step(aero, { ...FLAT_OUT, dt: 1 });
    step(aero, { ...FLAT_OUT, dt: 1 });
    assert.equal(aero.buf[AERO_OUT.MODE], 1, 'after 0.3 s of clamped hold');
    assert.ok(Math.abs(aero.buf[AERO_OUT.T] - 0.1 / 0.35) < 1e-12, `progress ${aero.buf[AERO_OUT.T]}`);
    step(aero, { v: 0, dt: 5 });
    assert.ok(Math.abs(aero.buf[AERO_OUT.T]) < 1e-12, 'closing by at most 0.1 s worth too');
});

check('progress: 0 → 1 in 0.35 s ± one frame and back, the uniform = smoothstep(progress), written only while it moves', () => {
    const aero = machine();
    assert.ok(hold(aero, FLAT_OUT, 30) > 0);
    // The entry frame already moved one frame's worth.
    let frames = 1;
    while (aero.buf[AERO_OUT.T] < 1 && frames < 100) {
        step(aero, FLAT_OUT);
        const t = aero.buf[AERO_OUT.T];
        assert.ok(Math.abs(aero.uAero.value - t * t * (3 - 2 * t)) < 1e-15, `smoothstep at ${t}`);
        frames++;
    }
    assert.ok(Math.abs(frames - 0.35 / FRAME) <= 1, `opened in ${frames} frames (${(frames * FRAME).toFixed(3)} s)`);
    assert.equal(aero.uAero.value, 1);
    const writes = aero.uAero.writes;
    for (let i = 0; i < 120; i++) step(aero, FLAT_OUT);
    assert.equal(aero.uAero.writes, writes, 'holding a mode writes nothing');
    let closing = 0;
    step(aero, { ...FLAT_OUT, brake: 1 });
    closing++;
    while (aero.buf[AERO_OUT.T] > 0 && closing < 100) {
        step(aero, { ...FLAT_OUT, brake: 1 });
        closing++;
    }
    assert.ok(Math.abs(closing - 0.35 / FRAME) <= 1, `closed in ${closing} frames`);
    assert.equal(aero.uAero.value, 0);
    // Mid-way values (the eased curve).
    const probe = machine();
    probe.buf[AERO_OUT.MODE] = 1;
    probe.buf[AERO_OUT.HOLD] = 1;
    step(probe, { ...FLAT_OUT, dt: 0.0875 });
    assert.ok(Math.abs(probe.buf[AERO_OUT.T] - 0.25) < 1e-12 && Math.abs(probe.uAero.value - 0.15625) < 1e-12, 'smoothstep(0.25) = 0.15625');
    step(probe, { ...FLAT_OUT, dt: 0.0875 });
    assert.ok(Math.abs(probe.uAero.value - 0.5) < 1e-12, 'smoothstep(0.5) = 0.5');
});

check('resetAero / resetCarAero: Corner Mode at rest (every slot 0, uAero 0); a new paint\'s uAero and a new machine start there; null-safe on a rig without aero', () => {
    const aero = machine();
    for (let i = 0; i < 60; i++) step(aero, FLAT_OUT);
    assert.equal(aero.uAero.value, 1);
    resetAero(aero);
    assert.deepEqual(Array.from(aero.buf), new Array(AERO_STRIDE).fill(0));
    assert.equal(aero.uAero.value, 0);
    const paint = createPaintMaterial(template, {});
    const fresh = createAero(padok, applyCornerPatch(paint).uAero);
    assert.equal(fresh.uAero.value, 0);
    assert.deepEqual(Array.from(fresh.buf), new Array(AERO_STRIDE).fill(0));
    paint.dispose();
    const procedural = buildCar();
    resetCarAero(procedural);
    assert.equal(procedural.aero, null);
    procedural.dispose();
});

// ── The flaps on the shipped template ────────────────────────────────────

const flaps = aeroFlaps(padok);
const TRAILING_SLACK = 0.01;

/** The body frame positions of one part's vertices on a level's body. */
function partVertices(geometry, part) {
    const position = geometry.getAttribute('position');
    const data = geometry.getAttribute('aPadok');
    const points = [];
    for (let i = 0; i < position.count; i++) {
        if (Math.round(data.getComponent(i, 2) * 8) === part) {
            points.push(new THREE.Vector3().fromBufferAttribute(position, i));
        }
    }
    return points;
}

check('aeroFlaps: parts 1, 2, 3 (fwFlapL, fwFlapR, rwFlap), unit axes, the right flap by its mirror rule when the contract gives only the rule; non-consecutive ids throw', () => {
    assert.deepEqual(flaps.map((flap) => flap.partId), [1, 2, 3]);
    for (const flap of flaps) {
        assert.ok(Math.abs(Math.hypot(...flap.axis) - 1) < 1e-4, `part ${flap.partId}: |axis| ${Math.hypot(...flap.axis)}`);
        assert.ok(flap.straight < 0, `part ${flap.partId}: a signed straight angle`);
    }
    const left = padok.aero.fwFlapL;
    const right = flaps[1];
    const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 1e-4);
    assert.ok(near(right.pivot, [-left.pivot[0], left.pivot[1], left.pivot[2]]), `fwFlapR pivot ${right.pivot}`);
    assert.ok(near(right.axis, [left.axis[0], -left.axis[1], -left.axis[2]]), `fwFlapR axis ${right.axis}`);
    assert.equal(right.straight, left.straight);
    console.log(`  fwFlapR: ${padok.aero.fwFlapR.pivot ? 'explicit in the contract' : 'by its mirror rule (the contract gives only the rule)'}`);
    assert.equal(flaps[2], padok.aero.rwFlap, 'an entry with its own pivot is the contract\'s object');
    // A contract that writes fwFlapR explicitly (contract wave 5) is taken as written.
    const explicit = { pivot: [-0.1, 0.2, 2], axis: [1, 0, 0], straight: -0.2, partId: 2 };
    assert.equal(aeroFlaps({ aero: { ...padok.aero, fwFlapR: explicit } })[1], explicit);
    assert.throws(() => aeroFlaps({ aero: { ...padok.aero, rwFlap: { ...padok.aero.rwFlap, partId: 4 } } }), /flap part ids/);
    assert.throws(() => aeroFlaps({ aero: { fwFlapL: left, rwFlap: padok.aero.rwFlap } }), /flap part ids/);
});

// The runtime uses the contract's axes as written (unit to 1e-4: four decimals), so the turn is a rotation to
// about 1e-5; the pivot and the axis stay fixed exactly.
const ROTATION_TOLERANCE = 2e-5;
check('flapMatrix (the CPU mirror of the GLSL): identity at rest, a rotation about the pivot at any t (det 1, pivot and axis fixed, = makeRotationAxis to 2e-5)', () => {
    const m = new THREE.Matrix4();
    for (const flap of flaps) {
        flapMatrix(padok, flap.partId, 0, m);
        assert.ok(m.elements.every((value, i) => Math.abs(value - (i % 5 === 0 ? 1 : 0)) < 1e-12), `part ${flap.partId}: identity at 0`);
        for (const t of [0.3, 1]) {
            flapMatrix(padok, flap.partId, t, m);
            assert.ok(Math.abs(m.determinant() - 1) < ROTATION_TOLERANCE, `part ${flap.partId}: det ${m.determinant()}`);
            const pivot = new THREE.Vector3(...flap.pivot).applyMatrix4(m);
            assert.ok(pivot.distanceTo(new THREE.Vector3(...flap.pivot)) < 1e-9, `part ${flap.partId}: the pivot stays`);
            const axis = new THREE.Vector3(...flap.axis).applyMatrix3(new THREE.Matrix3().setFromMatrix4(m));
            assert.ok(axis.distanceTo(new THREE.Vector3(...flap.axis)) < ROTATION_TOLERANCE, `part ${flap.partId}: the axis stays`);
            // Against three's own axis-angle rotation.
            const reference = new THREE.Matrix4().makeTranslation(...flap.pivot)
                .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...flap.axis).normalize(), t * flap.straight))
                .multiply(new THREE.Matrix4().makeTranslation(-flap.pivot[0], -flap.pivot[1], -flap.pivot[2]));
            assert.ok(m.elements.every((value, i) => Math.abs(value - reference.elements[i]) < ROTATION_TOLERANCE), `part ${flap.partId} t ${t}: = makeRotationAxis`);
        }
    }
    const plain = flapMatrix(padok, 3, 1, new Array(16));
    assert.ok(Array.isArray(plain) && plain.length === 16, 'a plain 16-array works too');
    assert.throws(() => flapMatrix(padok, 4, 1, m), /no flap/);
});

check('Straight Mode on the template: every flap\'s trailing edge moves down at LOD0, LOD1 and LOD2 (the rear flap) by the contract\'s sign rule', () => {
    const m = new THREE.Matrix4();
    const rows = [];
    for (const [level, geometry, parts] of [['LOD0', template.geometries.lod0.body, [1, 2, 3]], ['LOD1', template.geometries.lod1.body, [1, 2, 3]], ['LOD2', template.geometries.lod2.body, [3]]]) {
        for (const part of parts) {
            const points = partVertices(geometry, part);
            assert.ok(points.length > 50, `${level} part ${part}: ${points.length} vertices`);
            const minZ = Math.min(...points.map((p) => p.z));
            flapMatrix(padok, part, 1, m);
            const trailing = points.filter((p) => p.z <= minZ + TRAILING_SLACK);
            const dy = trailing.reduce((sum, p) => sum + (p.clone().applyMatrix4(m).y - p.y), 0) / trailing.length;
            assert.ok(dy < -0.005, `${level} part ${part}: trailing edge ${(dy * 1000).toFixed(1)} mm`);
            rows.push(`${level}/${part} ${(dy * 1000).toFixed(1)} mm`);
        }
    }
    console.log(`  trailing edges at t = 1: ${rows.join(', ')}`);
});

check('fwFlapR is fwFlapL mirrored in x: M_R = S · M_L · S (S = diag(−1, 1, 1)) at every t (1e-5); the flaps\' vertices are mirror twins', () => {
    const s = new THREE.Matrix4().makeScale(-1, 1, 1);
    const l = new THREE.Matrix4();
    const r = new THREE.Matrix4();
    for (const t of [0.25, 0.5, 1]) {
        flapMatrix(padok, 1, t, l);
        flapMatrix(padok, 2, t, r);
        const mirrored = new THREE.Matrix4().multiplyMatrices(s, l).multiply(s);
        assert.ok(r.elements.every((value, i) => Math.abs(value - mirrored.elements[i]) < 1e-5), `t ${t}`);
    }
    // The geometry: every right-flap vertex has a left twin at (−x, y, z), so the same transform opens both alike.
    const left = partVertices(template.geometries.lod0.body, 1);
    const right = partVertices(template.geometries.lod0.body, 2);
    assert.equal(left.length, right.length);
    let worst = 0;
    for (const p of right) {
        let best = Infinity;
        for (const q of left) best = Math.min(best, Math.hypot(p.x + q.x, p.y - q.y, p.z - q.z));
        worst = Math.max(worst, best);
    }
    assert.ok(worst < 1e-3, `mirror twins within ${(worst * 1000).toFixed(2)} mm`);
});

check('the open flaps stay inside the car\'s measured bounds + 0.05 m, and move by a visible amount (≥ 10 mm at the trailing edge)', () => {
    const bounds = template.bounds.clone().expandByScalar(0.05);
    const m = new THREE.Matrix4();
    for (const flap of flaps) {
        flapMatrix(padok, flap.partId, 1, m);
        let travel = 0;
        for (const p of partVertices(template.geometries.lod0.body, flap.partId)) {
            const moved = p.clone().applyMatrix4(m);
            assert.ok(bounds.containsPoint(moved), `part ${flap.partId}: ${moved.toArray().map((v) => v.toFixed(3))}`);
            travel = Math.max(travel, moved.distanceTo(p));
        }
        assert.ok(travel > 0.01, `part ${flap.partId}: ${(travel * 1000).toFixed(1)} mm`);
    }
});

check('the corner patch carries uAero (one per paint, the same object on a second call) and no pixel program changes: every car of a tier shares one paint program', () => {
    const a = createPaintMaterial(template, { paletteKey: 'padok' });
    const b = createPaintMaterial(template, { paletteKey: 'lazur' });
    const cornerA = applyCornerPatch(a);
    assert.equal(applyCornerPatch(a), cornerA);
    assert.equal(cornerA.uAero.value, 0);
    const cornerB = applyCornerPatch(b);
    assert.notEqual(cornerA.uAero, cornerB.uAero, 'one uniform per car');
    assert.equal(a.customProgramCacheKey(), b.customProgramCacheKey());
    cornerA.uAero.value = 1;
    assert.equal(a.customProgramCacheKey(), b.customProgramCacheKey(), 'the value is a uniform, not a define');
    a.dispose();
    b.dispose();
});

// ── updateCarRig: no allocation with the aero toggling ───────────────────

{
    const self = fileURLToPath(import.meta.url);
    // The probe's own frame, run here to prove it toggles the modes.
    const frame = await aeroFrame('count');
    let flips = 0;
    let last = 0;
    for (let i = 0; i < 10000; i++) {
        frame(i);
        const mode = frame.rig.aero.buf[AERO_OUT.MODE];
        if (mode !== last) {
            flips++;
            last = mode;
        }
    }
    frame.rig.dispose();
    const clean = probeAllocations(self, 'clean', { atMost: 0.5 });
    const leak = probeAllocations(self, 'leak');
    check(`updateCarRig with the flaps opening and closing allocates nothing per frame: ${clean.toFixed(1)} B over 10,000 frames, ${flips} mode changes (control ${leak.toFixed(1)} B)`, () => {
        assert.ok(flips >= 60, `the probe toggles the modes (${flips})`);
        assert.ok(leak - clean >= BOXED_DOUBLE, 'the control must allocate, or the probe proves nothing');
        assert.ok(clean <= 0.5, `${clean.toFixed(1)} B per frame`);
    });
}

// ── GPU ──────────────────────────────────────────────────────────────────

const BASELINE_AT = process.argv.indexOf('--baseline');
const BASELINE = BASELINE_AT >= 0 ? resolve(process.argv[BASELINE_AT + 1]) : null;
if (BASELINE !== null) {
    assert.ok(existsSync(resolve(BASELINE, 'carPaint.js')), `--baseline ${BASELINE}: no carPaint.js there`);
}

/**
 * The three bodies (position, normal, aPadok, index) as one binary payload
 * plus a JSON header.
 *
 * @returns {Map<string, [string, string|Buffer]>}
 */
function bodiesPayload() {
    const parts = [];
    let offset = 0;
    const add = (array) => {
        const pad = (4 - (offset % 4)) % 4;
        if (pad) {
            parts.push(Buffer.alloc(pad));
            offset += pad;
        }
        const at = offset;
        parts.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
        offset += array.byteLength;
        return at;
    };
    const entry = (geometry) => ({
        attributes: Object.fromEntries(['position', 'normal', 'aPadok'].map((name) => {
            const attribute = geometry.getAttribute(name);
            return [name, { offset: add(attribute.array), type: attribute.array.constructor.name, count: attribute.count, itemSize: attribute.itemSize, normalized: attribute.normalized }];
        })),
        index: { offset: add(geometry.index.array), type: geometry.index.array.constructor.name, count: geometry.index.count },
    });
    const header = {
        padok,
        bodies: [entry(template.geometries.lod0.body), entry(template.geometries.lod1.body), entry(template.geometries.lod2.body)],
    };
    return new Map([
        ['/aero-payload.json', ['application/json', JSON.stringify(header)]],
        ['/aero-payload.bin', ['application/octet-stream', Buffer.concat(parts)]],
    ]);
}

/**
 * Where the live chase camera (camera.js) settles behind a car held at
 * `speed` down Monza's main straight, in the car's frame (+z forward, +x the
 * car's left, y up from the road), and its horizontal FOV: the GPU checks
 * frame the rear wing from there, not from a hand-copied pose.
 *
 * @param {number} speed m/s
 * @returns {{speed: number, position: number[], look: number[], fovH: number}}
 */
function liveChaseView(speed) {
    const data = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
    const sim = createSimFromData(data);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    const rig = { root: new THREE.Group(), body: new THREE.Group(), helmet: new THREE.Group() };
    rig.root.add(rig.body);
    const chase = createChaseCamera(camera, sim.track, { circuit: circuitFor(data.slug), rig, halo: new THREE.Group() });
    const start = { ...sim.state, vForward: speed, vLateral: 0, yawRate: 0 };
    const render = { ...start };
    const forwardX = Math.sin(start.heading);
    const forwardZ = Math.cos(start.heading);
    chase.snap(render, sim.surface);
    for (let frame = 1; frame <= 60; frame++) {
        render.x = start.x + (forwardX * speed * frame) / 60;
        render.z = start.z + (forwardZ * speed * frame) / 60;
        chase.update(1 / 60, render, sim, { ax: 0, ay: 0 });
    }
    const local = (point) => {
        const dx = point.x - render.x;
        const dz = point.z - render.z;
        return [dx * forwardZ - dz * forwardX, point.y - sim.surface.height, dx * forwardX + dz * forwardZ].map((value) => +value.toFixed(4));
    };
    const view = {
        speed,
        position: local(camera.position),
        look: local(chase.lookTarget),
        fovH: +((2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) * 180) / Math.PI).toFixed(3),
    };
    chase.dispose();
    return view;
}

/** The Straight Mode entry speed's framing (the closest) and top speed's (the farthest). */
const CHASE_VIEWS = [liveChaseView(AERO_RULE.enterSpeed), liveChaseView(CAR.maxSpeed)];

const GPU_MODULE = `
const SHOTS = ${JSON.stringify(Boolean(process.env.PADOK_AERO_SHOTS))};
const CHASE_VIEWS = ${JSON.stringify(CHASE_VIEWS)};
const REAR_WING = ${JSON.stringify(REAR_WING)};
const REAR_WING_CHANGE = ${REAR_WING_CHANGE};
const MIRROR_MATCH = ${JSON.stringify(MIRROR_MATCH)};
import * as THREE from 'three';
import { record, finish, fail, attach } from '/padok-harness.js';
import { applyCornerPatch, createPaintMaterial } from '/game/carPaint.js';
import { flapMatrix } from '/game/carAero.js';
${BASELINE !== null ? "import * as Baseline from '/baseline/carPaint.js';" : 'const Baseline = null;'}

function fetchSync(url, binary) {
    const request = new XMLHttpRequest();
    request.open('GET', url, false);
    if (binary) request.overrideMimeType('text/plain; charset=x-user-defined');
    request.send();
    if (!binary) return JSON.parse(request.responseText);
    const text = request.responseText;
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes.buffer;
}

try {
    const header = fetchSync('/aero-payload.json', false);
    const blob = fetchSync('/aero-payload.bin', true);
    const TYPES = { Float32Array, Uint8Array, Uint16Array, Uint32Array };
    const bodies = header.bodies.map((entry) => {
        const geometry = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(entry.attributes)) {
            geometry.setAttribute(name, new THREE.BufferAttribute(new TYPES[a.type](blob, a.offset, a.count * a.itemSize), a.itemSize, a.normalized));
        }
        geometry.setIndex(new THREE.BufferAttribute(new TYPES[entry.index.type](blob, entry.index.offset, entry.index.count), 1));
        geometry.computeBoundingSphere();
        return geometry;
    });
    const padok = header.padok;
    const template = { padok, atlas: null };

    const W = 1920;
    const H = 1080;
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const gl = renderer.getContext();

    // The live chase framing (liveChaseView, measured in Node from camera.js): the Straight Mode entry
    // speed's and top speed's. Every check frames the rear wing from top speed, the farthest; the
    // pixel-change rule holds from the entry speed's too.
    const chaseViews = CHASE_VIEWS.map((view) => {
        const camera = new THREE.PerspectiveCamera(2 * Math.atan(Math.tan((view.fovH / 2) * Math.PI / 180) / (W / H)) * 180 / Math.PI, W / H, 0.1, 500);
        camera.position.set(view.position[0], view.position[1], view.position[2]);
        camera.lookAt(view.look[0], view.look[1], view.look[2]);
        return camera;
    });
    const entry = chaseViews[0];
    const chase = chaseViews[chaseViews.length - 1];
    const viewNames = CHASE_VIEWS.map((view) => view.speed + ' m/s: ' + (-view.position[2]).toFixed(2) + ' m back, ' + view.position[1].toFixed(2) + ' m up, ' + view.fovH.toFixed(1) + '°').join('; ');
    // The front flaps, from ahead and to the left.
    const front = new THREE.PerspectiveCamera(30, W / H, 0.1, 100);
    front.position.set(2.2, 1.4, 5.2);
    front.lookAt(0, 0.2, 1.95);

    function stage(background) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(background);
        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const sun = new THREE.DirectionalLight(0xffffff, 2.4);
        sun.position.set(-3, 8, -5);
        scene.add(sun);
        return scene;
    }
    function shot(scene, camera, name = null) {
        renderer.render(scene, camera);
        const pixels = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (name && SHOTS) attach(name, pixels);
        return pixels;
    }
    const diff = (a, b, i) => Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));

    /** The body with its flap parts turned on the CPU (flapMatrix: positions and normals), for drawing at uAero 0. */
    function turned(geometry, t) {
        const position = geometry.getAttribute('position').clone();
        const normal = geometry.getAttribute('normal').clone();
        const data = geometry.getAttribute('aPadok');
        const matrices = [1, 2, 3].map((part) => flapMatrix(padok, part, t, new THREE.Matrix4()));
        const rotations = matrices.map((m) => new THREE.Matrix3().setFromMatrix4(m));
        const v = new THREE.Vector3();
        for (let i = 0; i < position.count; i++) {
            const part = Math.round(data.getComponent(i, 2) * 8);
            if (part < 1 || part > 3) continue;
            v.fromBufferAttribute(position, i).applyMatrix4(matrices[part - 1]);
            position.setXYZ(i, v.x, v.y, v.z);
            v.fromBufferAttribute(normal, i).applyMatrix3(rotations[part - 1]);
            normal.setXYZ(i, v.x, v.y, v.z);
        }
        const out = new THREE.BufferGeometry();
        out.setAttribute('position', position);
        out.setAttribute('normal', normal);
        out.setAttribute('aPadok', data);
        out.setIndex(geometry.index);
        out.computeBoundingSphere();
        return out;
    }

    /** The triangles of a geometry whose every vertex passes \`keep\` (same attributes, own index). */
    function subset(geometry, keep) {
        const index = geometry.index.array;
        const position = geometry.getAttribute('position');
        const data = geometry.getAttribute('aPadok');
        const kept = [];
        for (let i = 0; i < index.length; i += 3) {
            let all = true;
            for (let k = 0; k < 3; k++) {
                const j = index[i + k];
                if (!keep(position.getX(j), position.getY(j), position.getZ(j), Math.round(data.getComponent(j, 2) * 8))) all = false;
            }
            if (all) kept.push(index[i], index[i + 1], index[i + 2]);
        }
        const out = new THREE.BufferGeometry();
        out.setAttribute('position', geometry.getAttribute('position'));
        out.setIndex(kept);
        return out;
    }
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    /** Pixels covered by any of the geometries (white on black, unlit). */
    function coverage(geometries, camera) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x000000);
        for (const geometry of geometries) scene.add(new THREE.Mesh(geometry, white));
        const pixels = shot(scene, camera);
        const mask = new Uint8Array(W * H);
        for (let i = 0, p = 0; i < pixels.length; i += 4, p++) mask[p] = pixels[i] > 127 ? 1 : 0;
        return mask;
    }
    const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
    /** Pixels where the part geometry is in front (the whole body drawn black first, the part white over it). */
    function visible(body, part, camera) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x000000);
        scene.add(new THREE.Mesh(body, black));
        const front = new THREE.Mesh(part, white);
        front.renderOrder = 1;
        scene.add(front);
        const pixels = shot(scene, camera);
        const mask = new Uint8Array(W * H);
        for (let i = 0, p = 0; i < pixels.length; i += 4, p++) mask[p] = pixels[i] > 127 ? 1 : 0;
        return mask;
    }
    const isFlap = (x, y, z, part) => part >= 1 && part <= 3;
    let paintProgramsSeen = 0;

    const paint = createPaintMaterial(template, { paletteKey: 'padok' });
    const corner = applyCornerPatch(paint);
    const rearWing = (x, y, z, part) => part === 3 || (z <= REAR_WING.zMax && y >= REAR_WING.yMin);
    const frontFlaps = (x, y, z, part) => part === 1 || part === 2;
    const levels = [];
    for (const [level, geometry] of bodies.entries()) {
        const scene = stage(0x3c4048);
        const mesh = new THREE.Mesh(geometry, paint);
        scene.add(mesh);
        corner.uAero.value = 0;
        const closed = shot(scene, chase, 'lod' + level + '-corner');
        corner.uAero.value = 1;
        const open = shot(scene, chase, 'lod' + level + '-straight');
        // The CPU mirror drawn by the same program at uAero 0.
        const cpuGeometry = turned(geometry, 1);
        mesh.geometry = cpuGeometry;
        corner.uAero.value = 0;
        const cpu = shot(scene, chase, 'lod' + level + '-cpu');
        mesh.geometry = geometry;
        // A round trip leaves no trace: closed again draws the first frame exactly.
        corner.uAero.value = 0.6;
        shot(scene, chase);
        corner.uAero.value = 0;
        const again = shot(scene, chase);
        let baselineWorst = -1;
        if (Baseline) {
            const pristine = Baseline.createPaintMaterial(template, { paletteKey: 'padok' });
            Baseline.applyCornerPatch(pristine);
            mesh.material = pristine;
            const reference = shot(scene, chase, 'lod' + level + '-baseline');
            paintProgramsSeen = Math.max(paintProgramsSeen, renderer.info.programs.filter((program) => program.name === 'car-paint').length);
            mesh.material = paint;
            baselineWorst = 0;
            for (let i = 0; i < closed.length; i += 4) baselineWorst = Math.max(baselineWorst, diff(closed, reference, i));
            pristine.dispose();
        }
        const wing = coverage([subset(geometry, rearWing), subset(cpuGeometry, rearWing)], chase);
        const flapOpen = visible(cpuGeometry, subset(cpuGeometry, isFlap), chase);
        const flapClosed = visible(geometry, subset(geometry, isFlap), chase);
        let wingPixels = 0;
        let changed = 0;
        let cpuOff = 0;
        let cpuWorst = 0;
        let wingOff = 0;
        let wingTies = 0;
        let wingWorst = 0;
        let blackOpen = 0;
        let blackClosed = 0;
        let flapPixels = 0;
        let closedPixels = 0;
        let lightOpen = 0;
        let lightClosed = 0;
        let roundTrip = 0;
        for (let i = 0, p = 0; i < closed.length; i += 4, p++) {
            const d = diff(closed, open, i);
            const mirror = diff(open, cpu, i);
            if (wing[p]) {
                wingPixels++;
                if (d > 3) changed++;
                if (mirror > MIRROR_MATCH.off) wingOff++;
                if (mirror > MIRROR_MATCH.worst) wingTies++;
                wingWorst = Math.max(wingWorst, mirror);
            }
            if (mirror > 2) cpuOff++;
            cpuWorst = Math.max(cpuWorst, mirror);
            if (flapOpen[p]) {
                flapPixels++;
                lightOpen += open[i] + open[i + 1] + open[i + 2];
                if (open[i] + open[i + 1] + open[i + 2] < 6) blackOpen++;
            }
            if (flapClosed[p]) {
                closedPixels++;
                lightClosed += closed[i] + closed[i + 1] + closed[i + 2];
                if (closed[i] + closed[i + 1] + closed[i + 2] < 6) blackClosed++;
            }
            roundTrip = Math.max(roundTrip, diff(closed, again, i));
        }
        const brightness = (lightOpen / Math.max(flapPixels, 1)) / Math.max(lightClosed / Math.max(closedPixels, 1), 1);
        // The same rule from the entry speed's (closer) framing.
        corner.uAero.value = 0;
        const entryClosed = shot(scene, entry, 'lod' + level + '-corner-entry');
        corner.uAero.value = 1;
        const entryOpen = shot(scene, entry, 'lod' + level + '-straight-entry');
        corner.uAero.value = 0;
        const entryWing = coverage([subset(geometry, rearWing), subset(cpuGeometry, rearWing)], entry);
        let entryPixels = 0;
        let entryChanged = 0;
        for (let i = 0, p = 0; i < entryClosed.length; i += 4, p++) {
            if (entryWing[p]) {
                entryPixels++;
                if (diff(entryClosed, entryOpen, i) > 3) entryChanged++;
            }
        }
        levels.push({ level, wingPixels, changed, share: changed / Math.max(wingPixels, 1), entryPixels, entryChanged, entryShare: entryChanged / Math.max(entryPixels, 1), cpuOff, cpuWorst, wingOff, wingTies, wingWorst, blackOpen, blackClosed, flapPixels, brightness, roundTrip, baselineWorst });
        cpuGeometry.dispose();
    }
    const describe = (row) => 'LOD' + row.level + ': ' + row.changed + ' of ' + row.wingPixels + ' rear-wing px (' + (row.share * 100).toFixed(1) + '%), from the entry speed ' + row.entryChanged + ' of ' + row.entryPixels + ' (' + (row.entryShare * 100).toFixed(1) + '%)';
    record('Straight vs Corner Mode from the live chase framing (' + viewNames + ') changes >= 25% of the rear wing\\'s pixels at LOD0 and LOD1 from both (spec v1.1 §5.5)', levels.slice(0, 2).every((row) => row.share >= REAR_WING_CHANGE && row.entryShare >= REAR_WING_CHANGE) && levels[0].wingPixels > 400, levels.slice(0, 2).map(describe).join(', '));
    record('LOD2 (part 3 only): the rear flap moves from the chase camera too', levels[2].changed >= 30, describe(levels[2]));
    // Judged inside the rear-wing mask (part 3 is the only flap at LOD2, and only the chase camera frames it whole);
    // the frame-wide count stays as a guard against anything else the patch might move.
    const mirrorOk = (off, ties, pixels) => pixels > 0 && off <= MIRROR_MATCH.share * pixels && ties <= Math.floor(MIRROR_MATCH.ties * pixels);
    const mirrorLimits = '<= ' + MIRROR_MATCH.share * 100 + '% of its pixels off by more than ' + MIRROR_MATCH.off + '/255 and <= ' + MIRROR_MATCH.ties * 100 + '% (edge ties) by more than ' + MIRROR_MATCH.worst + '/255';
    record('the shader\\'s flap transform is the CPU mirror\\'s (flapMatrix on positions and normals, drawn at uAero 0) inside the rear-wing mask at every LOD: ' + mirrorLimits + '; <= 0.2% of the whole frame off', levels.every((row) => mirrorOk(row.wingOff, row.wingTies, row.wingPixels) && row.cpuOff <= W * H * 0.002), levels.map((row) => 'LOD' + row.level + ' wing ' + row.wingOff + ' of ' + row.wingPixels + ' px off, ' + row.wingTies + ' over ' + MIRROR_MATCH.worst + '/255 (worst ' + row.wingWorst + '/255); frame ' + row.cpuOff + ' px').join('; '));
    // NaN or zero normals would blacken a whole open flap; the few near-black pixels are the AO-dark slots of
    // both poses, and from the live chase's flatter angle (15° down at top speed, 21° at 8.8 m) the open slot's
    // dark gap too (LOD2: 33 of 259 px open, 14 closed), so the budget counts what the open pose adds.
    record('the visible open flaps are lit like the closed ones: near-black beyond the closed pose <= 10% of their pixels, mean brightness >= 50% of the closed pose (no NaN or zero normals)', levels.every((row) => row.flapPixels > 100 && row.blackOpen - row.blackClosed <= 0.1 * row.flapPixels && row.brightness >= 0.5), levels.map((row) => 'LOD' + row.level + ' ' + row.blackOpen + ' of ' + row.flapPixels + ' px near-black (closed ' + row.blackClosed + '), brightness x' + row.brightness.toFixed(2)).join(', '));
    record('uAero back at 0 draws the Corner-Mode frame exactly (no state left in the program)', levels.every((row) => row.roundTrip === 0), levels.map((row) => row.roundTrip).join(' / '));
    if (Baseline) {
        record('at uAero 0 every pixel is within 1/255 of the same scene drawn with the pre-wave-5 carPaint.js (--baseline)', levels.every((row) => row.baselineWorst >= 0 && row.baselineWorst <= 1), levels.map((row) => 'LOD' + row.level + ' worst ' + row.baselineWorst + '/255').join(', '));
    }

    // The front flaps (parts 1 and 2) at LOD0 and LOD1 from ahead: they move, and the shader is the CPU mirror.
    const frontRows = [];
    for (const level of [0, 1]) {
        const geometry = bodies[level];
        const scene = stage(0x3c4048);
        const mesh = new THREE.Mesh(geometry, paint);
        scene.add(mesh);
        corner.uAero.value = 0;
        const closed = shot(scene, front, 'front-lod' + level + '-corner');
        corner.uAero.value = 1;
        const open = shot(scene, front, 'front-lod' + level + '-straight');
        const cpuGeometry = turned(geometry, 1);
        mesh.geometry = cpuGeometry;
        corner.uAero.value = 0;
        const cpu = shot(scene, front, 'front-lod' + level + '-cpu');
        const flapsMask = coverage([subset(geometry, frontFlaps), subset(cpuGeometry, frontFlaps)], front);
        let flapPixels = 0;
        let changed = 0;
        let cpuOff = 0;
        let flapOff = 0;
        let flapTies = 0;
        let flapWorst = 0;
        for (let i = 0, p = 0; i < closed.length; i += 4, p++) {
            const mirror = diff(open, cpu, i);
            if (flapsMask[p]) {
                flapPixels++;
                if (diff(closed, open, i) > 3) changed++;
                if (mirror > MIRROR_MATCH.off) flapOff++;
                if (mirror > MIRROR_MATCH.worst) flapTies++;
                flapWorst = Math.max(flapWorst, mirror);
            }
            if (mirror > 2) cpuOff++;
        }
        frontRows.push({ level, flapPixels, changed, cpuOff, flapOff, flapTies, flapWorst });
        cpuGeometry.dispose();
    }
    record('the front flaps open at LOD0 and LOD1 (>= 25% of their pixels change from ahead) and match the CPU mirror inside their mask (' + mirrorLimits + ') and over the frame (<= 0.2%)', frontRows.every((row) => row.flapPixels > 300 && row.changed >= 0.25 * row.flapPixels && mirrorOk(row.flapOff, row.flapTies, row.flapPixels) && row.cpuOff <= W * H * 0.002), frontRows.map((row) => 'LOD' + row.level + ' ' + row.changed + ' of ' + row.flapPixels + ' px change; CPU off in mask ' + row.flapOff + ', ' + row.flapTies + ' over ' + MIRROR_MATCH.worst + '/255 (worst ' + row.flapWorst + '/255); frame ' + row.cpuOff + ' px').join('; '));
    const paintPrograms = renderer.info.programs.filter((program) => program.name === 'car-paint').length;
    const broken = renderer.info.programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('the aero paint compiles and links: one car-paint program for every LOD and uAero' + (Baseline ? ' (plus the baseline one while it drew)' : '') + ', no GL error', broken.length === 0 && paintPrograms === 1 && (!Baseline || paintProgramsSeen === 2) && gl.getError() === gl.NO_ERROR, paintPrograms + ' car-paint' + (Baseline ? ', ' + paintProgramsSeen + ' with the baseline' : '') + '; ' + renderer.info.programs.map((program) => program.name).join(','));
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({
    name: 'car aero',
    module: GPU_MODULE,
    minChecks: 7,
    memory: bodiesPayload(),
    mounts: BASELINE === null ? DEFAULT_MOUNTS : [...DEFAULT_MOUNTS, ['/baseline/', BASELINE]],
    timeoutMs: 300_000,
});
checks += gpu.passed;
if (!gpu.skipped && BASELINE === null) {
    console.log('car aero: the pre-wave-5 pixel comparison needs --baseline <a copy of resources/js/game from before wave 5> (skipped).');
}
if (process.env.PADOK_AERO_SHOTS && !gpu.skipped) {
    // Evidence only (scratch): the frames as PNGs, top row first.
    const dir = process.env.PADOK_AERO_SHOTS;
    mkdirSync(dir, { recursive: true });
    const width = 1920;
    const height = 1080;
    for (const [name, bytes] of Object.entries(gpu.attachments)) {
        const flipped = Buffer.alloc(bytes.length);
        for (let y = 0; y < height; y++) {
            bytes.copy(flipped, (height - 1 - y) * width * 4, y * width * 4, (y + 1) * width * 4);
        }
        writeFileSync(`${dir}/${name}.png`, encodePng(width, height, flipped));
    }
}

console.log(`\ncar aero: ${checks} checks passed${gpu.skipped ? ' (GPU skipped)' : `, ${gpu.passed} on the GPU`}.`);

/**
 * The probe child's frame: a P26 player rig through updateCarRig with the
 * aero toggling (a 4 s cycle: 2.5 s flat out on a straight with a little
 * steering noise, then 1.5 s on the brakes), at 60 Hz.
 *
 * @param {'clean'|'leak'|'count'} mode
 * @returns {Promise<((i: number) => void) & {rig: object}>}
 */
async function aeroFrame(mode) {
    const shipped = await loadShippedCarTemplate();
    const rig = buildCar();
    attachCarTemplate(rig, shipped, {});
    assert.ok(rig.aero, 'the probe must drive the aero');
    const surface = { height: 0, gradient: 0, bank: 0 };
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0 };
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0 };
    const sink = [];
    const frame = (i) => {
        const phase = i % 240;
        const straight = phase < 150;
        state.vForward = straight ? 60 + phase * 0.15 : 82.5 - (phase - 150) * 0.3;
        state.steer = 0.03 * Math.sin(i * 0.05);
        state.z = i * 1.2;
        dyn.throttle = straight ? 1 : 0;
        dyn.brake = straight ? 0 : 0.9;
        dyn.gLong = straight ? 4 : -35;
        updateCarRig(rig, state, surface, FRAME, dyn);
        if (mode === 'leak') sink[i & 1] = { i };
    };
    frame.rig = rig;
    return frame;
}
