/**
 * Kerb strobe (near-track spec §0 / S2): the box-shutter model, the Nyquist
 * fade that removes the wagon wheel, and the surface controller's motion feed.
 *
 *   - kerbStrobe() reproduces the vetted residual-contrast table within ±3
 *     points (60/30 Hz, 180°/360° shutters, 1.5/1.8 m colour cycles);
 *   - with the fade, no kerb contrast survives past half the Nyquist speed on
 *     the phone tier (30 Hz), and nothing fades at slow speed;
 *   - setMotion writes the capped road travel and the fade by tier and the
 *     flicker-safe switch (P with the rollout flag; the desktop's own fade,
 *     KERB_DESKTOP, since step 7 W3a, with the v2 flag on or off; rescue
 *     never);
 *     phones ship without it by default;
 *   - step 7 W3a: the desktop fades to the block average's grey at its
 *     luminance (KERB_DESKTOP_TARGET: neither pink nor saturated red), P to
 *     the block average as before; tier R, which compiles no fade, takes the
 *     low-contrast kerb paint (mesh.js KERB_RESCUE_PAINT: a luminance step
 *     under the meter's 0.1, no saturated red) and gives it back on leaving R;
 *   - flicker-safe (photosensitivity, WCAG 2.3.1): the kerb is faded fully
 *     whenever its colour cycles pass at 3 Hz or more, at every speed and
 *     frame rate, on every tier that compiles the fade;
 *   - the emitted motion gradient uses each kind's UV-per-metre scale;
 *   - step 7 W2: the grass and the gravel take the S2 travel through uniform
 *     objects of their own (the same GLSL): without the v2 flag the desktop
 *     gravel alone (GRAVEL_MOTION), and scaled by their map's tiles
 *     (setMapTiles: the CC0 ground maps hold one set and repeat twice);
 *   - the flash meter (lib/flash-meter.mjs) on synthetic streams: a field
 *     flashing in step reads its true rate up to half the frame rate, at 30
 *     and 60 fps, on the general and the red rule; scrolling stripes stay a
 *     moving pattern (step 7 W2 fix 2: the old rule read under the rate,
 *     down to 1, above 7.5 Hz at 30 fps and above 15 Hz at 60 fps);
 *   - LD-A5 2a (step 7 W3a): a CPU probe of the Strip, Les Combes and
 *     Suzuka T1-T2 kerb cycles, from the reference ghost's speeds there up to
 *     the 92 m/s clamp, at 30/60/144 Hz: the in-step flip is faded on every
 *     tier that compiles the fade, flicker-safe leaves nothing from 3 Hz up;
 *     it prints the desktop band in colour-cycle Hz at 144/60/30 Hz, the
 *     desktop's frame rate taken up to 60 Hz only (FIX-KRB-HZ), and its
 *     negative controls (no fade; no flicker-safe on P's Nyquist band) must
 *     fail it;
 *   - KRB-M (step 7 W3a): the phone's kerb guard by circuit (KERB_PHONE). At
 *     Monaco, from the reference ghost's speeds through the fence path (mcf)
 *     up to the clamp, at 30 and 60 Hz: P with the flag runs the desktop band
 *     and its grey target and leaves no colour cycle of 3 Hz or more; P
 *     without the flag is built with R's low-contrast paint (mesh.js), a
 *     block step under the meter's 0.1, still or moving and with the toggle,
 *     its uniforms as before. Every other circuit keeps P's Nyquist fade and
 *     paint; Monza's P, the negative control, must fail both probes;
 *   - Game's order (KRB-2's fix round): built as Game builds it, before the
 *     phase-3 chunk loads (a fresh surfaceShader.js each), the kerb keeps its
 *     tier's target after `ready` re-patches it (the desktop's grey, KRB-M's
 *     grey on P at Monaco and the Red Bull Ring, P's block average at Monza)
 *     and after R and back;
 *   - FIX-KRB-HZ (INT-a S4): the desktop's kerb fade (B/H/U, and P on
 *     KERB_PHONE.band's circuits) never starts later, in colour cycles a
 *     second, than at 60 Hz: bit-equal uniforms at every fps <= 60 over a
 *     speed sweep, the 60 Hz curve above 60, P's Nyquist fade unclamped; the
 *     kit runs at 60 fps or less and cannot read above 60 Hz;
 *   - setMotion allocates no objects per frame in every state the frame loop
 *     runs it in (KRB-M's Monaco phone included), only the boxed uniform
 *     doubles it writes (the road's; the ground's travel and the kerb's fade
 *     are FloatUniforms since W3a).
 *
 * With --gpu (headless Chromium + SwiftShader, lib/gpu-harness.mjs), on the
 * real patched kerb program with the K1 block (1.8 m cycle):
 *   - the red/white fundamental the GPU leaves at 30, 55 and 83 m/s, 30 and
 *     60 Hz, 180° shutter, is the box-shutter model's within ±5 points
 *     (desktop B and the phone with the rollout flag, each with its Nyquist
 *     fade);
 *   - a WCAG flash counter (lib/flash-meter.mjs) on the road band of 60-frame
 *     dollies with a wheel on the kerb (no car occluding it: the worst case)
 *     finds no general or red area flash on the phone with the flag, nor on
 *     the desktop in flicker-safe mode at 30, 55 and 83 m/s, 30 and 60 Hz;
 *     the desktop default keeps the broadcast-like strobe under the Nyquist
 *     band by design (owner decision, plan D10) and is reported.
 *
 *   node scripts/game/strobe-model-selftest.mjs [--gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { COLORS, KERB_PAINT_V3, KERB_RESCUE_PAINT, KERB_V3, buildTrackMeshes, kerbRescuePaint } from '../../resources/js/game/mesh.js';
import { KERB_DESKTOP, KERB_FLICKER, KERB_PHONE, MOTION, PATCH_NAME, PHONE_MOTION_DEFAULT, applySurfaceShaders, kerbDesktopFade, kerbFadeTarget, kerbFlickerFade, kerbNyquistFade, kerbStrobe } from '../../resources/js/game/surfaceShader.js';
import { FRAME_EVERY, decodeFrames } from '../../resources/js/game/sim.js';
import { findKerbRanges, prepareTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { createFlashMeter } from './lib/flash-meter.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]));
    process.exit(0);
}

let checks = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    fn();
    checks++;
    console.log(`OK ${name}`);
}

/**
 * @param {string} name
 * @param {() => Promise<string>} fn Resolves to the details printed after the name
 */
async function checkAsync(name, fn) {
    const details = await fn();
    checks++;
    console.log(`OK ${name}${details}`);
}

const SPEEDS = [30, 45, 55, 70, 83];

/** Residual kerb contrast, % — ultra-specs near-track §0 (box shutter). */
const TABLE = [
    { fps: 60, angle: 180, cycle: 1.5, contrast: [95, 90, 85, 77, 69] },
    { fps: 60, angle: 180, cycle: 1.8, contrast: [97, 93, 90, 84, 77] },
    { fps: 30, angle: 180, cycle: 1.5, contrast: [83, 64, 49, 26, 8] },
    { fps: 30, angle: 180, cycle: 1.8, contrast: [88, 74, 62, 44, 28] },
    { fps: 30, angle: 360, cycle: 1.8, contrast: [56, 19, 2, 20, 21] },
];

check('box-shutter model reproduces the vetted table within ±3 points', () => {
    const out = { aliasHz: 0, contrast: 1 };
    for (const row of TABLE) {
        const shutter = row.angle / 360 / row.fps;
        SPEEDS.forEach((speed, i) => {
            kerbStrobe(speed, row.fps, shutter, row.cycle, out);
            const got = out.contrast * 100;
            assert.ok(Math.abs(got - row.contrast[i]) <= 3, `${row.fps} Hz ${row.angle}° P${row.cycle} ${speed} m/s: ${got.toFixed(1)} vs ${row.contrast[i]}`);
        });
    }
    // Alias frequencies from the finding: 83 m/s → 4.7 Hz (1.5 m) or 13.9 Hz (1.8 m) at 60 Hz.
    assert.ok(Math.abs(kerbStrobe(83, 60, 0, 1.5).aliasHz - 4.67) < 0.05);
    assert.ok(Math.abs(kerbStrobe(83, 60, 0, 1.8).aliasHz - 13.9) < 0.05);
    assert.equal(kerbStrobe(45, 30, 0, 1.5).aliasHz, 0, '45 m/s at 30 Hz freezes the 1.5 m cycle');
});

check('Nyquist fade: nothing survives past half the Nyquist speed at 30 Hz; slow kerbs keep their paint', () => {
    for (const cycle of [1.5, 1.8]) {
        for (let speed = 1; speed <= 90; speed += 0.5) {
            const ratio = speed / (cycle * 30);
            const fade = kerbNyquistFade(speed, 30, cycle);
            // Even the longest shutter the phone's camera model allows (1/100 s)
            // leaves most of the square wave; the fade must carry the rest.
            const residual = kerbStrobe(speed, 30, 1 / 100, cycle).contrast * (1 - fade);
            if (ratio > 0.5) {
                assert.ok(residual < 0.1, `${speed} m/s, P ${cycle}: residual ${(residual * 100).toFixed(1)} %`);
            }
            if (ratio < MOTION.nyquistFrom) {
                assert.equal(fade, 0, `${speed} m/s: no fade below 40 % of Nyquist`);
            }
        }
    }
    // Where it starts on real hardware: 18 → 22.5 m/s at 30 Hz, 36 → 45 m/s at 60 Hz (1.5 m).
    assert.equal(kerbNyquistFade(18, 30), 0);
    assert.equal(kerbNyquistFade(22.5, 30), 1);
    assert.equal(kerbNyquistFade(36, 60), 0);
    assert.equal(kerbNyquistFade(45, 60), 1);
    assert.equal(kerbNyquistFade(40, 0), 0, 'no frame rate yet → no fade');
});

const data = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
const circuit = circuitFor(data.slug);
const track = prepareTrack(data, circuit);

/**
 * @param {'R'|'P'|'B'|'H'|'U'} tier
 * @param {boolean} [flickerSafe]
 * @param {boolean|null} [phoneMotion] The rollout flag for S2 on phones; null = leave it out (default)
 */
function controllerFor(tier, flickerSafe = false, phoneMotion = true) {
    const kerb = new THREE.MeshStandardMaterial();
    kerb.userData.kerbPaint = { cycle: 1.5, mean: [0.4, 0.2, 0.2] };
    const asphalt = new THREE.MeshStandardMaterial();
    const terrain = new THREE.MeshStandardMaterial();
    const options = { tier, lowPower: tier === 'P', flickerSafe };
    if (phoneMotion !== null) {
        options.phoneMotion = phoneMotion;
    }
    const controller = applySurfaceShaders({ kerb, asphalt, terrain }, track, circuit, options);

    return { controller, kerb, asphalt, terrain };
}

check('phone S2 ships off (rollout flag); with the flag the phone kerb fades', () => {
    assert.equal(PHONE_MOTION_DEFAULT, false);
    const off = controllerFor('P', false, null);
    off.controller.setMotion(83, 30, 1 / 400);
    assert.equal(off.controller.uniforms.uKerbFade.value, 0, 'no fade without the program');
    const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
    off.kerb.onBeforeCompile(shader, null);
    assert.ok(!/uKerbFade|surfMotionGrad/.test(shader.fragmentShader), 'phone program unchanged by default');
    off.controller.dispose();
});

check('setMotion: capped road travel; the Nyquist fade on P (flag on), the desktop fade since W3a (KERB_DESKTOP) with the flag on or off; flicker-safe from 3 Hz; rescue never', () => {
    const phone = controllerFor('P');
    phone.controller.setMotion(83, 30, 1 / 400);
    assert.ok(Math.abs(phone.controller.uniforms.uSurfMotion.value - 83 / 400) < 1e-9);
    assert.equal(phone.controller.uniforms.uKerbFade.value, 1);
    phone.controller.setMotion(-83, 30, 1);
    assert.equal(phone.controller.uniforms.uSurfMotion.value, MOTION.capM, 'capped, sign-free');
    phone.controller.setMotion(10, 30, 1 / 400);
    assert.equal(phone.controller.uniforms.uKerbFade.value, 0, 'slow: paint intact');
    assert.deepEqual(phone.controller.uniforms.uKerbMean.value.toArray(), [0.4, 0.2, 0.2], 'block average from mesh.js');

    const desktop = controllerFor('H');
    desktop.controller.setMotion(83, 60, 1 / 400);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 1, 'desktop default (W3a, RB-FLASH): the in-step flip is faded');
    // Under KERB_DESKTOP.from colour cycles a frame the kerb moves as a pattern: D10's strobe stays.
    const under = 0.9 * KERB_DESKTOP.from * 1.5 * 60;
    desktop.controller.setMotion(under, 60, 1 / 400);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 0, `desktop default: the broadcast-like strobe at ${under.toFixed(1)} m/s, under the desktop band`);
    assert.ok(KERB_DESKTOP.from < KERB_DESKTOP.to && KERB_DESKTOP.to <= MOTION.nyquistTo, 'the desktop band ends at or before the phone\'s Nyquist band');
    // Visuals v2 off (Game feeds road = false): the road stays at rest, the kerb still fades.
    desktop.controller.setMotion(KERB_DESKTOP.to * 1.5 * 60, 60, 1 / 400, false);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 1, 'desktop, flag off: faded from KERB_DESKTOP.to colour cycles a frame');
    assert.ok(Math.abs(desktop.controller.uniforms.uSurfMotion.value - under / 400) < 1e-9, 'flag off: the road\'s travel is not written');
    assert.equal(kerbDesktopFade(40, 0), 0, 'no frame rate yet: no fade');
    desktop.controller.setFlickerSafe(true);
    desktop.controller.setMotion(83, 60, 1 / 400);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 1, 'flicker-safe: faded');
    // 30 m/s at 60 Hz is a real 20 Hz flicker (1.5 m cycle), far under Nyquist.
    desktop.controller.setMotion(30, 60, 1 / 400);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 1, 'flicker-safe: the 3–30 Hz band is faded too');
    desktop.controller.setMotion(2, 60, 1 / 400);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 0, 'flicker-safe: a crawling kerb (1.3 Hz) keeps its paint');
    desktop.controller.setFlickerSafe(false);
    assert.equal(desktop.controller.uniforms.uKerbFade.value, 0);
    // The phone in flicker-safe: the same rule on top of its Nyquist fade.
    phone.controller.setFlickerSafe(true);
    phone.controller.setMotion(10, 30, 1 / 400);
    assert.equal(phone.controller.uniforms.uKerbFade.value, 1, 'phone flicker-safe: 6.7 Hz faded');
    phone.controller.setFlickerSafe(false);
    phone.controller.setMotion(10, 30, 1 / 400);
    assert.equal(phone.controller.uniforms.uKerbFade.value, 0, 'phone default: only the Nyquist fade');

    const rescue = controllerFor('R', true);
    rescue.controller.setMotion(83, 30, 1 / 100);
    assert.equal(rescue.controller.uniforms.uKerbFade.value, 0, 'rescue: no new effects');
    for (const c of [phone, desktop, rescue]) {
        c.controller.dispose();
    }
});

check('the fade target (step 7 W3a, plan §4.7: neither pink nor saturated red): B/H/U fade to the block average\'s grey at its luminance, P keeps the block average (phone frames unchanged), setTier writes it both ways; tier R takes the low-contrast kerb paint (KERB_RESCUE_PAINT) and gives it back', () => {
    const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const linear = (hex) => new THREE.Color(hex).toArray();
    const paints = [
        ['classic', COLORS.kerbRed, COLORS.kerbWhite, false],
        ['K3', KERB_PAINT_V3.red, KERB_PAINT_V3.white, true],
    ];
    for (const [name, redHex, whiteHex, v3] of paints) {
        const red = linear(redHex);
        const white = linear(whiteHex);
        // mesh.js kerbPaintMean: the linear block average × 0.95 of dirt.
        const mean = [0, 1, 2].map((c) => ((red[c] + white[c]) / 2) * 0.95);
        const target = kerbFadeTarget(mean, 'H');
        assert.ok(Math.abs(luminance(target) - luminance(mean)) < 1e-9, `${name}: the desktop target keeps the block average's luminance`);
        assert.ok((Math.max(...target) - Math.min(...target)) / Math.max(...target) <= 0.1, `${name}: the desktop target is not pink (saturation ≤ 0.1): ${target.map((v) => v.toFixed(3))}`);
        assert.ok(target[0] / (target[0] + target[1] + target[2]) < 0.8, `${name}: nor a saturated red`);
        assert.deepEqual(kerbFadeTarget(mean, 'B'), target, `${name}: one target on B/H/U`);
        assert.deepEqual(kerbFadeTarget(mean, 'U'), target, `${name}: one target on B/H/U`);
        assert.deepEqual(kerbFadeTarget(mean, 'P'), mean, `${name}: P keeps the block average itself`);

        // R: no fade program, so its paint carries the guard. A luminance step under the meter's 0.1 with room for
        // the light (≤ 0.075 between the albedos), no saturated red, the paint's mean luminance kept.
        const [rescueRed, rescueWhite] = kerbRescuePaint(v3).map(linear);
        const step = luminance(rescueWhite) - luminance(rescueRed);
        assert.ok(step > 0 && step <= 0.075, `${name}: R's blocks differ by ${step.toFixed(3)} in luminance (contrast ${KERB_RESCUE_PAINT.contrast})`);
        assert.ok(rescueRed[0] / (rescueRed[0] + rescueRed[1] + rescueRed[2]) < 0.8, `${name}: R's red is not a saturated red`);
        assert.ok(Math.abs((luminance(rescueRed) + luminance(rescueWhite)) / 2 - (luminance(red) + luminance(white)) / 2) < 0.01, `${name}: R's paint keeps the mean luminance`);
    }

    // The controller: the uniform per tier, and R's paint switch, at build and on every tier change.
    const wired = (tier, lowPower) => {
        const calls = [];
        const kerb = new THREE.MeshStandardMaterial();
        kerb.userData.kerbPaint = { cycle: 1.5, mean: [0.4, 0.2, 0.2], setRescue: (on) => calls.push(on) };
        const controller = applySurfaceShaders({ kerb, asphalt: new THREE.MeshStandardMaterial(), terrain: new THREE.MeshStandardMaterial() }, track, circuit, { tier, lowPower });
        return { controller, calls, mean: () => controller.uniforms.uKerbMean.value.toArray() };
    };
    const grey = luminance([0.4, 0.2, 0.2]);
    const isGrey = (rgb, where) => assert.ok(rgb.every((v) => Math.abs(v - grey) < 1e-9), `${where}: the desktop's grey ${rgb}`);
    const desk = wired('H', false);
    isGrey(desk.mean(), 'built on H');
    desk.controller.setTier('B');
    isGrey(desk.mean(), 'H → B');
    desk.controller.setTier('R');
    desk.controller.setMotion(45, 60, 1 / 250, false);
    assert.equal(desk.controller.uniforms.uKerbFade.value, 0, 'R: no fade');
    desk.controller.setTier('U');
    isGrey(desk.mean(), 'R → U');
    assert.deepEqual(desk.calls, [false, false, true, false], 'R paint: off at build, on entering R, off on leaving it');
    desk.controller.dispose();
    const hand = wired('P', true);
    assert.deepEqual(hand.mean(), [0.4, 0.2, 0.2], 'built on P: the block average, as before W3a');
    hand.controller.setTier('R');
    hand.controller.setTier('P');
    assert.deepEqual(hand.mean(), [0.4, 0.2, 0.2], 'R → P: the block average again');
    assert.deepEqual(hand.calls, [false, true, false], 'the phone too: R paint on entering R only');
    hand.controller.dispose();
});

check('flicker-safe: no kerb flash rate of 3 Hz or more survives, at any speed, frame rate or tier (WCAG 2.3.1)', () => {
    assert.equal(KERB_FLICKER.toHz, 3, 'the WCAG general-flash limit');
    for (const cycle of [1.5, 1.8]) {
        for (let speed = 0; speed <= 95; speed += 0.25) {
            const hz = speed / cycle;
            const fade = kerbFlickerFade(speed, cycle);
            if (hz >= KERB_FLICKER.toHz) {
                assert.equal(fade, 1, `${speed} m/s on the ${cycle} m cycle (${hz.toFixed(1)} Hz)`);
            }
            if (hz <= KERB_FLICKER.fromHz) {
                assert.equal(fade, 0, `${speed} m/s: slow kerbs keep their paint`);
            }
        }
    }
    assert.equal(kerbFlickerFade(Number.NaN, 1.8), 0);
    assert.equal(kerbFlickerFade(40, 0), 0);
    // Through the controller, on every tier that compiles the fade, at 30/60/144 Hz.
    for (const tier of ['P', 'B', 'H', 'U']) {
        const { controller } = controllerFor(tier, true);
        for (const fps of [30, 60, 144]) {
            for (let speed = 3; speed <= 95; speed += 1) {
                controller.setMotion(speed, fps, 0.5 / fps);
                const residual = kerbStrobe(speed, fps, 0.5 / fps, 1.5).contrast * (1 - controller.uniforms.uKerbFade.value);
                if (speed / 1.5 >= KERB_FLICKER.toHz) {
                    assert.equal(residual, 0, `${tier} ${fps} Hz ${speed} m/s: no kerb contrast left`);
                }
            }
        }
        controller.dispose();
    }
});

// LD-A5 2a (step 7 W3a, KRB): a CPU probe of the three kerb sources RB-FLASH named, run in every branch of
// LD-A5 rule 3. GPU-free on purpose: the colour cycle passes a screen point over a kerb seen along its length at
// speed / cycle Hz whatever the distance, so where the frame rate samples it into an in-step flip is arithmetic,
// and what the shipped fade leaves of that flip holds on the Intel and phone GPUs the lab does not measure
// (LD-A5 rule 4). Speeds: from the slowest the reference ghost (public/game-ghosts, the lab's `base` layer, the
// kerb-riding reference of LD-A7) drives through the source up to physics.js's 92 m/s clamp, above every bot pace
// (fastBotPace of LB-A6 included).
const KERB_SOURCES = Object.freeze([
    { name: 'the Las Vegas Strip', slug: 'vegas', from: 3000, to: 5080 },
    { name: 'Les Combes', slug: 'spa', from: 2260, to: 2450 },
    { name: 'Suzuka T1-T2', slug: 'suzuka', from: 450, to: 800 },
]);
const SPEED_CAP = 92;

/**
 * The reference ghost's speeds through `source`, m/s: its [x, z, heading] frames (one every FRAME_EVERY sim ticks)
 * projected on the nearest centreline point, kept where that point's lap metre lies in the source.
 *
 * @param {import('../../resources/js/game/track.js').Track} sourceTrack
 * @param {{lapMs: number, lapTicks: number, frames: string}} ghost
 * @param {{from: number, to: number}} source
 * @returns {{slowest: number, fastest: number, mean: number, frames: number}}
 */
function ghostSpeedsAt(sourceTrack, ghost, source) {
    const frames = decodeFrames(ghost.frames);
    const dt = (ghost.lapMs / 1000 / ghost.lapTicks) * FRAME_EVERY;
    const { xs, zs, count, spacing } = sourceTrack;
    const nearest = (x, z, from, span) => {
        let best = Infinity;
        let at = from;
        for (let j = -span; j <= span; j++) {
            const i = (((from + j) % count) + count) % count;
            const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
            if (d < best) {
                best = d;
                at = i;
            }
        }
        return at;
    };
    let index = nearest(frames[0], frames[1], 0, count);
    let slowest = Infinity;
    let fastest = 0;
    let sum = 0;
    let inside = 0;
    for (let k = 1; k < Math.floor(frames.length / 3); k++) {
        index = nearest(frames[3 * k], frames[3 * k + 1], index, 40);
        const metre = index * spacing;
        if (metre >= source.from && metre <= source.to) {
            const speed = Math.hypot(frames[3 * k] - frames[3 * k - 3], frames[3 * k + 1] - frames[3 * k - 2]) / dt;
            slowest = Math.min(slowest, speed);
            fastest = Math.max(fastest, speed);
            sum += speed;
            inside++;
        }
    }
    return { slowest, fastest, mean: sum / inside, frames: inside };
}

/**
 * The band a tier's kerb fade runs on a circuit, in colour cycles a frame: the desktop's (KERB_DESKTOP) on B/H/U
 * and, by circuit, on P (KERB_PHONE.band, KRB-M); P's Nyquist band elsewhere. R compiles none.
 *
 * @param {'R'|'P'|'B'|'H'|'U'} tier
 * @param {string} slug
 * @returns {{from: number, to: number}|null}
 */
function kerbBandOf(tier, slug) {
    if (tier === 'R') {
        return null;
    }
    return tier === 'P' && !KERB_PHONE.band.includes(slug) ? { from: MOTION.nyquistFrom, to: MOTION.nyquistTo } : KERB_DESKTOP;
}

/**
 * Drives `controller` as the frame loop does (road = visualsV2; shutter 0, no pre-filter blur, the worst case) from
 * `slowest` up to SPEED_CAP at each frame rate, and checks what the fade leaves of the kerb's colour cycle. R
 * compiles no fade. From `band.to` colour cycles a frame up the in-step flip and the wagon wheel past it are faded;
 * the desktop's band (KERB_DESKTOP, also P's on KERB_PHONE.band's circuits) takes the frame rate up to 60 Hz only
 * (FIX-KRB-HZ); flicker-safe leaves no kerb flash from 3 Hz up; without it the strobe under `band.from` stays (D10);
 * with `noFlashRate` no colour cycle at 3 Hz or more is left at any speed of the sweep, toggle or not (KRB-M). Throws
 * on the first miss: the negative controls rely on it.
 *
 * @param {import('../../resources/js/game/surfaceShader.js').SurfaceController} controller
 * @param {{where: string, tier: string, visualsV2: boolean, cycle: number, flickerSafe: boolean, band: {from: number, to: number}|null, slowest: number, fpsList: number[], noFlashRate?: boolean}} probe
 */
function probeKerbCycle(controller, { where, tier, visualsV2, cycle, flickerSafe, band, slowest, fpsList, noFlashRate = false }) {
    for (const fps of fpsList) {
        const bandFps = band === KERB_DESKTOP ? Math.min(fps, 60) : fps;
        for (let speed = Math.floor(slowest); speed <= SPEED_CAP; speed += 0.25) {
            // Game feeds road = visualsV2; shutter 0 is the worst case (no pre-filter blur).
            controller.setMotion(speed, fps, 0, visualsV2);
            const fade = controller.uniforms.uKerbFade.value;
            const left = kerbStrobe(speed, fps, 0, cycle).contrast * (1 - fade);
            const at = `${where}, ${tier}, v2 ${visualsV2 ? 'on' : 'off'}${flickerSafe ? ', flicker-safe' : ''}, ${fps} Hz, ${speed} m/s on the ${cycle} m cycle`;
            if (tier === 'R') {
                assert.equal(fade, 0, `${at}: R compiles no fade`);
                continue;
            }
            if (speed / (cycle * bandFps) >= band.to) {
                assert.equal(left, 0, `${at}: the in-step flip and the wagon wheel past it are faded`);
            }
            if (flickerSafe && speed / cycle >= KERB_FLICKER.toHz) {
                assert.equal(left, 0, `${at}: no kerb flash from 3 Hz up`);
            }
            if (!flickerSafe && speed / (cycle * bandFps) <= band.from) {
                assert.equal(fade, 0, `${at}: the strobe under the band stays (D10)`);
            }
            if (noFlashRate && speed / cycle >= KERB_FLICKER.toHz) {
                assert.equal(left, 0, `${at}: no colour cycle at 3 Hz or more left, toggle or not`);
            }
        }
    }
}

{
    const sources = KERB_SOURCES.map((source) => {
        const data = JSON.parse(readFileSync(`public/game-tracks/${source.slug}.json`, 'utf8'));
        const sourceCircuit = circuitFor(source.slug);
        const sourceTrack = prepareTrack(data, sourceCircuit);
        const kerbs = findKerbRanges(sourceTrack).filter((r) => r.to * sourceTrack.spacing >= source.from && r.from * sourceTrack.spacing <= source.to);
        const ghost = ghostSpeedsAt(sourceTrack, JSON.parse(readFileSync(`public/game-ghosts/${source.slug}.json`, 'utf8')), source);
        return { ...source, sourceCircuit, sourceTrack, kerbs, ghost };
    });
    // The cycles as mesh.js builds them: 2 × 0.75 m without visuals v2 (no K1 profile), 2 × KERB_V3.block with them.
    const CYCLES = [[false, 1.5], [true, 2 * KERB_V3.block]];
    const flipAt = CYCLES.map(([v2, cycle]) => `v2 ${v2 ? 'on' : 'off'}: ${[30, 60, 144].map((fps) => `${fps} Hz ${(0.5 * cycle * fps).toFixed(1)}`).join(', ')} m/s`).join('; ');
    const speeds = sources.map((s) => `${s.name} ${s.ghost.slowest.toFixed(1)}–${s.ghost.fastest.toFixed(1)} m/s`).join(', ');
    const deskFull = CYCLES.map(([v2, cycle]) => `v2 ${v2 ? 'on' : 'off'} ${(KERB_DESKTOP.to * cycle * 60).toFixed(1)}`).join(', ');
    // The desktop's band takes the frame rate up to 60 Hz only (FIX-KRB-HZ): at 144 Hz it is 60 Hz's in colour-cycle Hz.
    const hzOf = (band) => [144, 60, 30].map((fps, i) => `${(band.from * Math.min(fps, 60)).toFixed(2)}–${(band.to * Math.min(fps, 60)).toFixed(2)}${i === 0 ? ' Hz of colour cycles' : ''} at ${fps} Hz`).join(', ');
    const deskHz = hzOf(KERB_DESKTOP);
    check(`LD-A5 2a kerb-cycle probe: ${speeds} (reference ghost) up to ${SPEED_CAP} m/s; the in-step flip (${flipAt}) is faded on every tier that compiles the fade, flag on or off (the desktop fully from ${KERB_DESKTOP.to} cycles a frame: at 60 Hz ${deskFull} m/s; its band ${KERB_DESKTOP.from}–${KERB_DESKTOP.to} cycles a frame is ${deskHz}, the frame rate taken up to 60 Hz (FIX-KRB-HZ)); flicker-safe leaves no kerb flash from 3 Hz up; R compiles no fade (its kerb takes the low-contrast paint, KERB_RESCUE_PAINT); negative controls fail it (no fade, no flicker-safe)`, () => {
        for (const source of sources) {
            assert.ok(source.kerbs.length > 0, `${source.name}: a kerb inside ${source.from}–${source.to} m (findKerbRanges)`);
            assert.ok(source.ghost.frames > 10 && source.ghost.slowest > 0 && source.ghost.fastest <= SPEED_CAP, `${source.name}: the ghost drives through it (${JSON.stringify(source.ghost)})`);
            for (const [visualsV2, cycle] of CYCLES) {
                for (const tier of ['P', 'B', 'H', 'U', 'R']) {
                    // The phone compiles no kerb fade without S2 (the flag): no program to drive.
                    if (tier === 'P' && !visualsV2) {
                        continue;
                    }
                    for (const flickerSafe of [false, true]) {
                        const kerb = new THREE.MeshStandardMaterial();
                        kerb.userData.kerbPaint = { cycle, mean: [0.4, 0.2, 0.2] };
                        const controller = applySurfaceShaders({ kerb }, source.sourceTrack, source.sourceCircuit, { tier, lowPower: tier === 'P', visualsV2, flickerSafe });
                        probeKerbCycle(controller, { where: source.name, tier, visualsV2, cycle, flickerSafe, band: kerbBandOf(tier, source.slug), slowest: source.ghost.slowest, fpsList: [30, 60, 144] });
                        controller.dispose();
                    }
                }
            }
        }
        // Negative controls: the same probe must fail where the piece it reads is missing.
        const strip = sources[0];
        const missing = (tier, flickerSafe, options) => {
            const kerb = new THREE.MeshStandardMaterial();
            kerb.userData.kerbPaint = { cycle: 1.5, mean: [0.4, 0.2, 0.2] };
            return applySurfaceShaders({ kerb }, strip.sourceTrack, strip.sourceCircuit, { tier, lowPower: tier === 'P' || tier === 'R', visualsV2: false, flickerSafe, ...options });
        };
        // No fade: R's controller read as if it compiled the desktop's.
        assert.throws(() => probeKerbCycle(missing('R', false), { where: `${strip.name} (control: no fade)`, tier: 'H', visualsV2: false, cycle: 1.5, flickerSafe: false, band: KERB_DESKTOP, slowest: strip.ghost.slowest, fpsList: [30, 60, 144] }), /the in-step flip and the wagon wheel past it are faded/, 'control: a tier without the fade fails the flip check');
        // No flicker-safe: P's Nyquist band (P with the flag on the Strip, off KERB_PHONE.band) read as if the toggle were on:
        // at 144 Hz it leaves the 3–57 Hz colour cycles under its band. (Since FIX-KRB-HZ the desktop's own band leaves none
        // from 3 Hz up at any rate, so the desktop default no longer serves as this control.)
        assert.throws(() => probeKerbCycle(missing('P', false, { visualsV2: true }), { where: `${strip.name} (control: no flicker-safe)`, tier: 'P', visualsV2: true, cycle: 1.5, flickerSafe: true, band: kerbBandOf('P', strip.slug), slowest: strip.ghost.slowest, fpsList: [144] }), /no kerb flash from 3 Hz up/, 'control: the toggle\'s 3 Hz rule fails without the toggle');
    });
}

// FIX-KRB-HZ (step 7 W3a, INT-a S4; LD-A40 item 7): the desktop's kerb fade (KERB_DESKTOP on B/H/U, and on P at
// KERB_PHONE.band's circuits) never starts later, in colour cycles a second, than at 60 Hz: kerbDesktopFade(speed,
// Math.min(fps, 60), cycle). Uniforms only: bit-equal to the unclamped fade at every frame rate up to 60 over a speed
// sweep (with the toggle too, whose desktop band takes the same rate), the 60 Hz curve above 60; P's Nyquist fade is not
// clamped. The kit runs at 60 fps or less, so no lab reading changes by construction; it cannot read above 60 Hz.
check('FIX-KRB-HZ: the desktop kerb fade (B/H/U, and P on KERB_PHONE.band\'s circuits) never starts later, in colour cycles a second, than at 60 Hz: bit-equal to the unclamped fade at every fps up to 60 over a speed sweep, toggle off and on, the 60 Hz curve above 60; P\'s Nyquist fade unclamped', () => {
    const monacoStyle = circuitFor('monaco');
    const monacoTrack = prepareTrack(JSON.parse(readFileSync('public/game-tracks/monaco.json', 'utf8')), monacoStyle);
    const build = (tier, where, style, cycle, visualsV2) => {
        const kerb = new THREE.MeshStandardMaterial();
        kerb.userData.kerbPaint = { cycle, mean: [0.4, 0.2, 0.2] };
        return applySurfaceShaders({ kerb }, where, style, { tier, lowPower: tier === 'P', visualsV2 });
    };
    const rates = [];
    for (let fps = 0.5; fps <= 60; fps += 0.5) {
        rates.push(fps);
    }
    rates.push(29.97, 59.94, 60 - 2 ** -47, 60 + 2 ** -47, 72, 90, 120, 144, 165, 240, 1000, Number.POSITIVE_INFINITY);
    // What the controller writes, at a given band rate: the desktop band and the toggle's 3 Hz rule.
    const fadeAt = (tier, flickerSafe, speed, rate, cycle) => {
        let fade = kerbDesktopFade(speed, rate, cycle);
        if (flickerSafe) {
            fade = Math.max(fade, kerbFlickerFade(speed, cycle));
        }
        return fade;
    };
    let compared = 0;
    let clamped = 0;
    for (const [tier, where, style, cycle, visualsV2] of [['B', track, circuit, 1.5, false], ['H', track, circuit, 1.8, true], ['U', track, circuit, 1.5, true], ['P', monacoTrack, monacoStyle, 1.8, true]]) {
        const controller = build(tier, where, style, cycle, visualsV2);
        for (const flickerSafe of [false, true]) {
            controller.setFlickerSafe(flickerSafe);
            for (const fps of rates) {
                for (let speed = 0; speed <= 92; speed += 0.25) {
                    controller.setMotion(speed, fps, 0.5 / fps, visualsV2);
                    const got = controller.uniforms.uKerbFade.value;
                    const want = fadeAt(tier, flickerSafe, speed, Math.min(fps, 60), cycle);
                    assert.ok(Object.is(got, want), `${tier}${flickerSafe ? ' toggle' : ''} ${fps} Hz ${speed} m/s: ${got}, not ${want}${fps <= 60 ? ' (the unclamped fade)' : ' (the 60 Hz curve)'}`);
                    compared++;
                    if (fps > 60 && !Object.is(got, fadeAt(tier, flickerSafe, speed, fps, cycle))) {
                        clamped++;
                    }
                }
            }
        }
        controller.dispose();
    }
    assert.ok(clamped > 0, 'the 60 Hz curve differs from the raw one above 60 somewhere: the clamp acts');
    // P off KERB_PHONE.band (Monza with the flag): its Nyquist fade keeps the presented rate.
    const phone = build('P', track, circuit, 1.8, true);
    let nyquistRaw = 0;
    for (const fps of [72, 120, 144, 240]) {
        for (let speed = 0; speed <= 92; speed += 0.25) {
            phone.setMotion(speed, fps, 0.5 / fps, true);
            assert.ok(Object.is(phone.uniforms.uKerbFade.value, kerbNyquistFade(speed, fps, 1.8)), `P off the band, ${fps} Hz ${speed} m/s: the unclamped Nyquist fade`);
            nyquistRaw += Object.is(kerbNyquistFade(speed, fps, 1.8), kerbNyquistFade(speed, 60, 1.8)) ? 0 : 1;
        }
    }
    assert.ok(nyquistRaw > 0, 'P\'s Nyquist fade at those rates differs from its 60 Hz curve: the clamp would have shown');
    phone.dispose();
    assert.ok(compared > 0);
});

// KRB-M (step 7 W3a; LD-A28.1 = LD-A29.6 items 4–5): the phone's kerb guard by circuit, KERB_PHONE. P's Nyquist band
// starts at 0.4 colour cycles a frame, but at the Monaco fence path (mcf, 950–1150 m) the reference ghost leaves Loews
// at about 12 m/s: 0.1–0.25 cycles a frame on the phone's 30 and 60 Hz, unfaded. So at Monaco P with the flag runs the
// desktop band and its grey target (uniform values), and P without the flag, which compiles no fade, is built with R's
// low-contrast paint (texture data, mesh.js), which is the toggle's level there too. Monza, outside KERB_PHONE, is the
// negative control: both probes must fail on it, and it keeps P's Nyquist fade and paint.
{
    const MCF = Object.freeze({ name: 'the Monaco fence path (mcf)', slug: 'monaco', from: 950, to: 1150 });
    const CONTROL = 'monza';
    const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const redShare = (c) => c[0] / (c[0] + c[1] + c[2]);
    const linear = (hex) => new THREE.Color(hex).toArray();
    const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
    // mesh.js paints canvases (kerbs, hoardings, crowd): a 2D context that keeps the solid fills and draws nothing.
    globalThis.document = {
        createElement: () => {
            const fills = [];
            let fillStyle = null;
            const gradient = () => ({ addColorStop() {} });
            const methods = {
                measureText: (text) => ({ width: String(text).length * 10 }),
                createLinearGradient: gradient,
                createRadialGradient: gradient,
                createPattern: () => ({}),
                getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
                createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
                fillRect: (...rect) => fills.push([fillStyle, ...rect]),
            };
            const context = new Proxy(methods, {
                get: (target, key) => (key === 'fillStyle' ? fillStyle : key in target ? target[key] : () => {}),
                set: (target, key, value) => {
                    if (key === 'fillStyle') {
                        fillStyle = value;
                    }
                    return true;
                },
            });
            return { width: 300, height: 150, getContext: () => context, fills };
        },
    };
    const trackOf = (slug) => {
        const style = circuitFor(slug);
        return { slug, circuit: style, track: prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), style) };
    };
    /** A phone session as Game builds it: buildTrackMeshes, then applySurfaceShaders on its surfaces. */
    const phone = (where, visualsV2) => {
        const group = buildTrackMeshes(where.track, where.circuit, { lowPower: true, visualsV2, quality: { adaptive: false } });
        const kerb = group.userData.surfaces.kerb;
        const controller = applySurfaceShaders(group.userData.surfaces, where.track, where.circuit, { lowPower: true, visualsV2 });
        // The kerb canvas's last paint: its two block fills (red, then white), each over the full width.
        const blocks = () => {
            const fills = kerb.map.image.fills;
            const at = fills.findLastIndex(([, x, y, w]) => x === 0 && y === 0 && w === kerb.map.image.width);
            return [fills[at][0], fills[at + 1][0]];
        };
        return { group, kerb, controller, paint: kerb.userData.kerbPaint, blocks };
    };
    const monaco = trackOf(MCF.slug);
    const ghost = ghostSpeedsAt(monaco.track, JSON.parse(readFileSync(`public/game-ghosts/${MCF.slug}.json`, 'utf8')), MCF);
    const control = trackOf(CONTROL);
    // The circuits by their track files (not index.json, which GamePageTest takes away while it runs).
    const slugs = readdirSync('public/game-tracks').filter((name) => name.endsWith('.json') && name !== 'index.json').map((name) => name.slice(0, -5));
    const xAt = (fps, cycle) => `${(ghost.mean / (cycle * fps)).toFixed(3)} (${(ghost.slowest / (cycle * fps)).toFixed(3)}–${(ghost.fastest / (cycle * fps)).toFixed(3)})`;
    const [lowRed, lowWhite] = kerbRescuePaint(false);
    const stepOf = ([red, white]) => luminance(linear(parseInt(white.slice(1), 16))) - luminance(linear(parseInt(red.slice(1), 16)));
    const lowStep = stepOf([lowRed, lowWhite].map(css));
    const fullStep = stepOf([COLORS.kerbRed, COLORS.kerbWhite].map(css));
    // R's paint as a guard: a luminance step between the blocks under the meter's 0.1 with room for the light (≤ 0.075
    // between the albedos, as R's own check), and no saturated red.
    const assertLowContrast = (blocks, where) => {
        const step = stepOf(blocks);
        assert.ok(step > 0 && step <= 0.075, `${where}: block step ${step.toFixed(3)} (${blocks.join(' / ')})`);
        for (const block of blocks) {
            assert.ok(redShare(linear(parseInt(block.slice(1), 16))) < 0.8, `${where}: ${block} is a saturated red`);
        }
    };
    check(`KRB-M P-Monaco probe (KERB_PHONE band ${KERB_PHONE.band.join(', ')}; paint ${KERB_PHONE.paint.join(', ')}): the reference ghost drives ${MCF.name} at ${ghost.mean.toFixed(1)} m/s on average (${ghost.slowest.toFixed(1)}–${ghost.fastest.toFixed(1)}), ${xAt(30, 2 * KERB_V3.block)} cycles a frame at 30 Hz and ${xAt(60, 2 * KERB_V3.block)} at 60 Hz on the 1.8 m kerb, under P's Nyquist band (from ${MOTION.nyquistFrom}); P with the flag runs KERB_DESKTOP (grey from ${(KERB_DESKTOP.to * 1.8 * 30).toFixed(1)} m/s at 30 Hz, ${(KERB_DESKTOP.to * 1.8 * 60).toFixed(1)} at 60 Hz) to its grey and leaves no colour cycle of 3 Hz or more at 30 or 60 Hz, toggle off or on (under the band the paint stays, at ${(KERB_DESKTOP.from * 30).toFixed(1)} and ${(KERB_DESKTOP.from * 60).toFixed(1)} Hz at most); P without the flag is built with R's paint ${css(lowRed)} / ${css(lowWhite)} (block step ${lowStep.toFixed(3)} against the full paint's ${fullStep.toFixed(3)}; the meter counts 0.1), still or moving, R and back; the other ${slugs.length - KERB_PHONE.band.length} circuits keep P's Nyquist fade and block average; Monza's P, the negative control, fails both probes`, () => {
        assert.deepEqual([...KERB_PHONE.band], ['monaco', 'red_bull_ring', 'silverstone'], 'the band circuits: Monaco and the two named kerb cells');
        assert.deepEqual([...KERB_PHONE.paint], ['monaco'], 'the paint: Monaco alone (both named cells are visuals v2 cells)');
        assert.ok(ghost.frames > 10 && ghost.slowest > 0 && ghost.fastest <= SPEED_CAP, `the ghost drives through mcf (${JSON.stringify(ghost)})`);
        assert.ok(ghost.mean / (2 * KERB_V3.block * 30) < MOTION.nyquistFrom, 'mcf sits under the Nyquist band at 30 Hz: the case the guard exists for');

        // Every circuit, P with the flag: the desktop band and grey on KERB_PHONE.band's circuits only, else as before.
        assert.equal(slugs.length, 24, 'the 24 circuits');
        // mesh.js kerbPaintMean with the K3 paint: the linear block average × 0.95 of dirt.
        const meanV3 = [0, 1, 2].map((c) => ((linear(KERB_PAINT_V3.red)[c] + linear(KERB_PAINT_V3.white)[c]) / 2) * 0.95);
        for (const slug of slugs) {
            const where = trackOf(slug);
            const kerb = new THREE.MeshStandardMaterial();
            kerb.userData.kerbPaint = { cycle: 1.8, mean: meanV3 };
            const controller = applySurfaceShaders({ kerb }, where.track, where.circuit, { lowPower: true, visualsV2: true });
            const guarded = KERB_PHONE.band.includes(slug);
            // 12 m/s at 30 Hz on the 1.8 m kerb is 0.22 cycles a frame: in the desktop's band, under the Nyquist band.
            controller.setMotion(12, 30, 0, true);
            assert.equal(controller.uniforms.uKerbFade.value, guarded ? 1 : 0, `${slug}: P's fade at 12 m/s, 30 Hz`);
            assert.deepEqual(controller.uniforms.uKerbMean.value.toArray(), kerbFadeTarget(meanV3, guarded ? 'B' : 'P'), `${slug}: P's target`);
            controller.dispose();
        }

        // Rung b: P with the flag at Monaco, at 30 and 60 Hz, from the ghost's slowest through mcf up to the clamp.
        const on = phone(monaco, true);
        assert.equal(on.controller.getTier(), 'P');
        assert.equal(on.paint.cycle, 1.8, 'the K1 kerb with the flag');
        for (const flickerSafe of [false, true]) {
            on.controller.setFlickerSafe(flickerSafe);
            probeKerbCycle(on.controller, { where: MCF.name, tier: 'P', visualsV2: true, cycle: on.paint.cycle, flickerSafe, band: KERB_DESKTOP, slowest: ghost.slowest, fpsList: [30, 60], noFlashRate: true });
        }
        on.controller.setFlickerSafe(false);
        const grey = on.controller.uniforms.uKerbMean.value.toArray();
        assert.ok(grey.every((v) => Math.abs(v - luminance(on.paint.mean)) < 1e-9), `the target is the block average's grey at its luminance: ${grey}`);
        assert.ok(redShare(grey) < 0.8 && (Math.max(...grey) - Math.min(...grey)) / Math.max(...grey) <= 0.1, 'neither pink nor saturated red');
        on.controller.setTier('R');
        on.controller.setMotion(12, 30, 0, true);
        assert.equal(on.controller.uniforms.uKerbFade.value, 0, 'R: no fade');
        assert.deepEqual(on.controller.uniforms.uKerbMean.value.toArray(), [...on.paint.mean], 'R: the block average, as before');
        assert.deepEqual(on.blocks(), kerbRescuePaint(true).map(css), 'R: the K3 kerb takes R\'s paint');
        on.controller.setTier('P');
        on.controller.setMotion(12, 30, 0, true);
        assert.equal(on.controller.uniforms.uKerbFade.value, 1, 'R → P: the desktop band again');
        assert.deepEqual(on.controller.uniforms.uKerbMean.value.toArray(), grey, 'R → P: grey again');
        assert.deepEqual(on.blocks(), [KERB_PAINT_V3.red, KERB_PAINT_V3.white].map(css), 'R → P: the K3 paint back');

        // Rung a: P without the flag at Monaco compiles no fade; R's paint carries the guard, still or moving, toggle on.
        const off = phone(monaco, false);
        assert.equal(off.paint.cycle, 1.5, 'the classic kerb without the flag');
        assert.deepEqual(off.blocks(), [lowRed, lowWhite].map(css), 'built with R\'s paint');
        assertLowContrast(off.blocks(), 'Monaco, P without the flag');
        const classicMean = [0, 1, 2].map((c) => ((linear(COLORS.kerbRed)[c] + linear(COLORS.kerbWhite)[c]) / 2) * 0.95);
        assert.ok(off.paint.mean.every((v, c) => Math.abs(v - classicMean[c]) < 1e-12), 'kerbPaint.mean stays the classic paint\'s: no program reads it here');
        const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
        off.kerb.onBeforeCompile(shader, null);
        assert.ok(!/uKerbFade/.test(shader.fragmentShader), 'P without the flag compiles no kerb fade');
        assert.deepEqual(off.controller.uniforms.uKerbMean.value.toArray(), [...off.paint.mean], 'P without the flag: its uniforms as before (the block average)');
        for (const flickerSafe of [false, true]) {
            off.controller.setFlickerSafe(flickerSafe);
            for (const fps of [30, 60]) {
                for (let speed = 0; speed <= SPEED_CAP; speed += 0.25) {
                    off.controller.setMotion(speed, fps, 0, false);
                    assert.equal(off.controller.uniforms.uKerbFade.value, 0, `no fade at ${speed} m/s, ${fps} Hz${flickerSafe ? ', toggle on' : ''}`);
                }
            }
        }
        off.controller.setFlickerSafe(false);
        assertLowContrast(off.blocks(), 'Monaco, P without the flag, after the sweeps');
        off.controller.setTier('R');
        assert.deepEqual(off.blocks(), [lowRed, lowWhite].map(css), 'R: R\'s paint, as on every circuit');
        off.controller.setTier('P');
        assert.deepEqual(off.blocks(), [lowRed, lowWhite].map(css), 'R → P: still R\'s paint, never the full one');

        // Negative controls: Monza's phone, outside KERB_PHONE, must fail both probes and keep P as it was.
        const ctlOn = phone(control, true);
        assert.throws(() => probeKerbCycle(ctlOn.controller, { where: `${CONTROL} (control)`, tier: 'P', visualsV2: true, cycle: ctlOn.paint.cycle, flickerSafe: false, band: KERB_DESKTOP, slowest: ghost.slowest, fpsList: [30, 60], noFlashRate: true }), /the in-step flip and the wagon wheel past it are faded|no colour cycle at 3 Hz or more left/, 'control: P\'s Nyquist band leaves mcf\'s speeds unfaded');
        assert.deepEqual(ctlOn.controller.uniforms.uKerbMean.value.toArray(), [...ctlOn.paint.mean], 'control: the block average');
        const ctlOff = phone(control, false);
        assert.deepEqual(ctlOff.blocks(), [COLORS.kerbRed, COLORS.kerbWhite].map(css), 'control: the full paint');
        assert.throws(() => assertLowContrast(ctlOff.blocks(), `${CONTROL} (control), P without the flag`), /block step/, 'control: the full paint fails the step check');
        for (const session of [on, off, ctlOn, ctlOff]) {
            session.controller.dispose();
            session.group.userData.dispose?.();
        }
    });
}

// Game's order (step 7 W3a, KRB-2's fix round, K6 F1). Game.js builds the track and the surface controller with
// phase3: visualsV2 and never loads the phase-3 chunk first, so on a page's first Game the controller is built before
// the chunk exists. Its `ready`, which Game joins, loads the chunk and re-patches the kerb (its features gain v3), and
// the patch writes the block average into uKerbMean. Each case builds in a fresh surfaceShader.js instance (an import
// query: the chunk is a module-level state), with Game's options: the kerb keeps its tier's target after ready, the
// desktop's grey and KRB-M's grey on P at KERB_PHONE.band's circuits, P's block average elsewhere.
await checkAsync('Game order (K6 F1): built as Game builds it, before the phase-3 chunk loads (a fresh surfaceShader.js each), the kerb keeps its tier\'s target after ready, which re-patches it, and after R and back: ', async () => {
    const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false, particles: 1, dpr: 2 };
    const PHONE = { adaptive: false, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1 };
    const saved = globalThis.document;
    globalThis.document = {
        createElement: () => {
            const gradient = () => ({ addColorStop() {} });
            const methods = {
                measureText: (text) => ({ width: String(text).length * 10 }),
                createLinearGradient: gradient,
                createRadialGradient: gradient,
                createPattern: () => ({}),
                getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
                createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
            };
            const context = new Proxy(methods, { get: (target, key) => (key in target ? target[key] : () => {}), set: () => true });
            return { width: 300, height: 150, getContext: () => context };
        },
    };
    // [circuit, phone, the target the kerb runs to]: KRB-M's rung b on two of its circuits, P outside them, the desktop.
    const cases = [
        ['monaco', true, 'grey'],
        ['red_bull_ring', true, 'grey'],
        ['monza', true, 'block average'],
        ['monaco', false, 'grey'],
        ['spa', false, 'grey'],
    ];
    const seen = [];
    let instance = 0;
    for (const [slug, phone, want] of cases) {
        const fresh = await import(`../../resources/js/game/surfaceShader.js?game-order=${++instance}`);
        const style = circuitFor(slug);
        const where = prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), style);
        const quality = phone ? PHONE : HIGH;
        const group = buildTrackMeshes(where, style, { lowPower: phone, quality, look: style.look, maxAniso: 4, visualsV2: true });
        const surfaces = group.userData.surfaces;
        const paint = surfaces.kerb.userData.kerbPaint;
        const controller = fresh.applySurfaceShaders(surfaces, where, style, {
            lowPower: phone,
            quality,
            autoStage: 0,
            flickerSafe: false,
            visualsV2: true,
            rescueGrid: group.userData.rescueGrid ?? null,
            cloudTexture: null,
            cloudStrength: 0,
            wet: 0,
            phase3: true,
            cloudShadow: null,
            maxAniso: 4,
            maxTextureSize: 4096,
            grandstands: group.userData.grandstandBounds ?? null,
        });
        const tier = controller.getTier();
        const label = `${slug} ${phone ? 'phone' : 'desktop'} ${tier}`;
        const target = want === 'grey' ? [0, 1, 2].map(() => luminance(paint.mean)) : [...paint.mean];
        const holds = (when) => {
            const got = controller.uniforms.uKerbMean.value.toArray();
            assert.ok(got.every((v, c) => Math.abs(v - target[c]) < 1e-9), `${label} ${when}: uKerbMean (${got.map((v) => v.toFixed(4)).join(', ')}) is not the ${want} (${target.map((v) => v.toFixed(4)).join(', ')})`);
        };
        assert.notEqual(surfaces.kerb.userData.surface?.features?.v3, true, `${label}: built before the phase-3 chunk, as Game builds it`);
        holds('at build');
        await controller.ready;
        assert.equal(surfaces.kerb.userData.surface?.features?.v3, true, `${label}: ready loaded the chunk and re-patched the kerb`);
        holds('after ready');
        controller.setMotion(12, 30, 0, true);
        assert.equal(controller.uniforms.uKerbFade.value, want === 'grey' ? 1 : 0, `${label}: the fade at 12 m/s, 30 Hz after ready`);
        controller.setTier('R');
        controller.setTier(tier);
        holds('after R and back');
        seen.push(`${label} ${want}`);
        controller.dispose();
        group.userData.dispose?.();
    }
    globalThis.document = saved;

    return seen.join('; ');
});

check('the motion gradient is emitted with each kind\'s UV-per-metre scale', () => {
    const { controller, kerb, asphalt, terrain } = controllerFor('B');
    const fragment = (material) => {
        const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
        material.onBeforeCompile(shader, null);
        return shader.fragmentShader;
    };
    assert.match(fragment(asphalt), /surfMotionGrad\(dx, dy, 0\.5\);/, 'asphalt: 2 m tile');
    assert.match(fragment(kerb), /surfMotionGrad\(dx, dy, 0\.6666666666666666\);/, 'kerb: 1.5 m cycle');
    assert.match(fragment(kerb), /uKerbFade \* smoothstep\(0\.06, 0\.1, vMapUv\.x\)/, 'kerb: fade on the paint only');
    assert.ok(!/surfMotionGrad/.test(fragment(terrain)), 'terrain: world-mapped, no motion');
    controller.dispose();
});

check('K1 block (0.9 m, joints on the ridges): the 1.8 m cycle drives the gradient and the fade', () => {
    assert.equal(2 * KERB_V3.block, 1.8);
    const kerb = new THREE.MeshStandardMaterial();
    kerb.userData.kerbPaint = { cycle: 2 * KERB_V3.block, mean: [0.35, 0.2, 0.19] };
    kerb.userData.kerbFlat = true;
    const phone = applySurfaceShaders({ kerb }, track, circuit, { tier: 'P', lowPower: true, visualsV2: true });
    const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
    kerb.onBeforeCompile(shader, null);
    assert.match(shader.fragmentShader, /surfMotionGrad\(dx, dy, 0\.5555555555555556\);/, 'kerb: 1.8 m cycle');
    // 30 Hz: the fade starts at 40 % of the 1.8 m cycle's Nyquist speed (21.6 m/s) and is full at 27.
    phone.setMotion(21.5, 30, 1 / 60);
    assert.equal(phone.uniforms.uKerbFade.value, 0);
    phone.setMotion(27, 30, 1 / 60);
    assert.equal(phone.uniforms.uKerbFade.value, 1);
    // The table row the new block lives on (30 Hz, 180°, 1.8 m) through the fade: no aliased contrast left.
    for (let speed = 27; speed <= 90; speed += 1) {
        phone.setMotion(speed, 30, 1 / 60);
        assert.ok(kerbStrobe(speed, 30, 1 / 60, 1.8).contrast * (1 - phone.uniforms.uKerbFade.value) < 0.1, `${speed} m/s`);
    }
    phone.dispose();
});

check('step 7 W2 GRAVEL_MOTION and the one-set ground maps: the grass and the gravel take their own S2 travel with unchanged GLSL; without the v2 flag only the desktop gravel; × their map tiles', () => {
    const shaderOf = (material) => {
        const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
        material.onBeforeCompile(shader, null);
        return shader;
    };
    const surfaceKey = (material) => material.userData.patches.find((patch) => patch.name === PATCH_NAME).key;
    const travel = 83 / 400;
    const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} vs ${expected}`);
    for (const tier of ['B', 'H', 'U']) {
        const materials = () => ({ gravel: new THREE.MeshStandardMaterial(), grass: new THREE.MeshStandardMaterial(), asphalt: new THREE.MeshStandardMaterial(), kerb: new THREE.MeshStandardMaterial() });
        const off = materials();
        const on = materials();
        const flagOff = applySurfaceShaders(off, track, circuit, { tier, visualsV2: false });
        const flagOn = applySurfaceShaders(on, track, circuit, { tier, visualsV2: true });
        const ground = {};
        for (const kind of ['gravel', 'grass']) {
            const own = { off: shaderOf(off[kind]), on: shaderOf(on[kind]) };
            // The own binding is a uniform object, not code: one program for both flag states.
            assert.equal(own.off.fragmentShader, own.on.fragmentShader, `${tier} ${kind}: the GLSL is the flag's`);
            assert.equal(surfaceKey(off[kind]), surfaceKey(on[kind]), `${tier} ${kind}: the same program key`);
            assert.ok(own.off.fragmentShader.includes('surfMotionGrad('), `${tier} ${kind}: the S2 gradient is in its program`);
            assert.notEqual(own.off.uniforms.uSurfMotion, flagOff.uniforms.uSurfMotion, `${tier} ${kind}: flag off, its own travel`);
            assert.notEqual(own.on.uniforms.uSurfMotion, flagOn.uniforms.uSurfMotion, `${tier} ${kind}: flag on, its own travel too`);
            ground[kind] = own;
        }
        assert.equal(shaderOf(off.asphalt).uniforms.uSurfMotion, flagOff.uniforms.uSurfMotion, `${tier}: the road keeps the shared one`);
        // Game feeds road = visualsV2: without the flag only the gravel moves.
        flagOff.setMotion(83, 60, 1 / 400, false);
        near(ground.gravel.off.uniforms.uSurfMotion.value, travel, `${tier}: the gravel takes the travel`);
        assert.equal(ground.grass.off.uniforms.uSurfMotion.value, 0, `${tier}: flag off, the grass stays at rest`);
        assert.equal(flagOff.uniforms.uSurfMotion.value, 0, `${tier}: the road and the kerb stay at rest`);
        // W3a (KRB, RB-FLASH): the kerb's desktop fade does not wait for the flag (83 m/s at 60 Hz on 1.5 m).
        assert.equal(flagOff.uniforms.uKerbFade.value, 1, `${tier}: the kerb's desktop fade without the flag too`);
        flagOff.setMotion(-200, 60, 1, false);
        assert.equal(ground.gravel.off.uniforms.uSurfMotion.value, MOTION.capM, `${tier}: capped, sign-free`);
        flagOn.setMotion(83, 60, 1 / 400, true);
        near(flagOn.uniforms.uSurfMotion.value, travel, `${tier}: flag on as before`);
        near(ground.gravel.on.uniforms.uSurfMotion.value, travel, `${tier}: flag on, the gravel takes the road's travel`);
        near(ground.grass.on.uniforms.uSurfMotion.value, travel, `${tier}: flag on, the grass too`);
        // One CC0 set per file, repeated twice per tile: the UV runs twice as fast per metre, so does the travel.
        for (const controller of [flagOff, flagOn]) {
            controller.setMapTiles('gravel', 2);
            controller.setMapTiles('grass', 2);
            controller.setMapTiles('asphalt', 2);
        }
        flagOn.setMotion(83, 60, 1 / 400, true);
        near(flagOn.uniforms.uSurfMotion.value, travel, `${tier}: the road keeps its travel`);
        near(ground.gravel.on.uniforms.uSurfMotion.value, 2 * travel, `${tier}: the gravel's map tiles twice`);
        near(ground.grass.on.uniforms.uSurfMotion.value, 2 * travel, `${tier}: the grass's too`);
        flagOff.setMotion(83, 60, 1 / 400, false);
        near(ground.gravel.off.uniforms.uSurfMotion.value, 2 * travel, `${tier}: flag off, the gravel's tiles too`);
        assert.equal(ground.grass.off.uniforms.uSurfMotion.value, 0, `${tier}: flag off, the grass still at rest`);
        flagOff.setMotion(-200, 60, 1, false);
        near(ground.gravel.off.uniforms.uSurfMotion.value, 2 * MOTION.capM, `${tier}: the cap is in metres, before the tiles`);
        flagOn.setMapTiles('gravel', Number.NaN);
        flagOn.setMotion(83, 60, 1 / 400, true);
        near(ground.gravel.on.uniforms.uSurfMotion.value, travel, `${tier}: a bad tile count is 1`);
        flagOff.setTier('R');
        assert.equal(ground.gravel.off.uniforms.uSurfMotion.value, 0, `${tier} → R: at rest`);
        flagOn.setTier('R');
        assert.equal(ground.grass.on.uniforms.uSurfMotion.value, 0, `${tier} → R: the grass too`);
        flagOff.dispose();
        flagOn.dispose();
    }
    // The phone without the flag compiles no S2 and is never fed; rescue never.
    for (const tier of ['P', 'R']) {
        const materials = { gravel: new THREE.MeshStandardMaterial(), asphalt: new THREE.MeshStandardMaterial() };
        const controller = applySurfaceShaders(materials, track, circuit, { tier, lowPower: tier === 'P', visualsV2: false });
        const gravel = shaderOf(materials.gravel);
        assert.ok(!gravel.fragmentShader.includes('surfMotionGrad('), `${tier}: no S2 in the gravel program`);
        controller.setMotion(83, 30, 1 / 400, false);
        assert.equal(gravel.uniforms.uSurfMotion?.value ?? 0, 0, `${tier}: never fed`);
        assert.equal(controller.uniforms.uSurfMotion.value, 0, `${tier}: the road neither`);
        controller.dispose();
    }
});

check('flash meter (lib/flash-meter.mjs): a field flashing in step reads its own rate up to half the frame rate at 30 and 60 fps, general and red; scrolling stripes stay a moving pattern', () => {
    // The phone flash runs' analysis frame. Before step 7 W2 fix 2 the rates
    // here above 7.5 Hz at 30 fps or 15 Hz at 60 fps read under their rate,
    // down to 1: a pixel that went both ways inside the concurrency frames
    // made the window a moving pattern.
    const W = 211;
    const H = 98;
    const grey = (v) => [v, v, v];
    const frameOf = (inside, outside, region) => {
        const rgba = new Uint8Array(W * H * 4);
        for (let y = 0, p = 0; y < H; y++) {
            for (let x = 0; x < W; x++, p += 4) {
                const c = region(x, y) ? inside : outside;
                rgba[p] = c[0];
                rgba[p + 1] = c[1];
                rgba[p + 2] = c[2];
                rgba[p + 3] = 255;
            }
        }
        return rgba;
    };
    /** Two seconds through a fresh meter; frameAt(f) is frame f's RGBA. */
    const read = (fps, frameAt) => {
        const meter = createFlashMeter({ width: W, height: H, fps });
        for (let f = 0; f < 2 * fps; f++) {
            meter.addFrame(frameAt(f));
        }
        return meter.result();
    };
    /** A square wave of `hz` sampled at `fps`: whether frame f is lit. */
    const square = (hz, fps) => (f) => Math.floor((2 * hz * f) / fps) % 2 === 1;
    /** The stream's own rate: the most changes of state within any `fps` frames. */
    const rateOf = (fps, lit) => {
        const changes = [];
        for (let f = 1; f < 2 * fps; f++) {
            if (lit(f) !== lit(f - 1)) {
                changes.push(f);
            }
        }
        let most = 0;
        for (let i = 0, k = 0; i < changes.length; i++) {
            while (changes[i] - changes[k] >= fps) {
                k++;
            }
            most = Math.max(most, i - k + 1);
        }
        return most;
    };
    const everywhere = () => true;
    const dark = frameOf(grey(15), grey(15), everywhere);
    const regions = { 'the whole frame': everywhere, 'one quarter': (x, y) => x < W / 2 && y < H / 2 };
    for (const [fps, rates] of [[30, [3, 4, 7.5, 8, 9, 10, 12, 15]], [60, [3, 4, 15, 16, 18, 20, 24, 30]]]) {
        for (const [name, region] of Object.entries(regions)) {
            const lit = frameOf(grey(230), grey(15), region);
            for (const hz of rates) {
                const on = square(hz, fps);
                const rate = rateOf(fps, on);
                const area = read(fps, (f) => (on(f) ? lit : dark)).area;
                assert.equal(area.maxTransitionsPerSecond, rate, `${hz} Hz in step over ${name} at ${fps} fps: the area reads ${area.maxTransitionsPerSecond}, the stream changes ${rate} times a second`);
                assert.equal(area.pass, rate <= 6, `${hz} Hz at ${fps} fps over ${name}: ${rate} transitions a second ${rate <= 6 ? 'pass' : 'fail'}`);
            }
        }
    }
    // A saturated red at 12 Hz, 30 fps, its luminance change under the general step: the red rule alone fails.
    const on = square(12, 30);
    const redLit = frameOf([200, 0, 0], [200, 0, 0], everywhere);
    const redDim = frameOf([140, 0, 0], [140, 0, 0], everywhere);
    const red = read(30, (f) => (on(f) ? redLit : redDim));
    assert.equal(red.redArea.maxTransitionsPerSecond, rateOf(30, on), 'red in step at 12 Hz, 30 fps');
    assert.equal(red.redArea.pass, false);
    assert.equal(red.area.pass, true, 'its luminance change is under 10 %');
    // Stripes 8 px apart scrolling 2 px a frame flash every pixel, not the field.
    const stripes = [0, 1, 2, 3].map((phase) => frameOf(grey(230), grey(20), (x) => Math.floor((x + 2 * phase) / 4) % 2 === 0));
    for (const fps of [30, 60]) {
        const scrolling = read(fps, (f) => stripes[f % 4]);
        assert.equal(scrolling.area.pass, true, `scrolling stripes at ${fps} fps: ${JSON.stringify(scrolling.area)}`);
        assert.equal(scrolling.pixel.pass, false, `scrolling stripes at ${fps} fps: the pixels flash`);
    }
});

// Measured in a child on TurboFan (lib/allocation-probe.mjs), as a 60 Hz loop
// runs it. The in-process measurement it replaces depended on which tier
// V8 had reached: ~20 B/call on one run, 64 B/call on another, against a
// 40 B bound (a flaky `npm run test:game`). What stays on TurboFan is one
// boxed double per uniform written, 16 B: every three.js uniform is a
// `{ value }` object of one shared shape, so its field is tagged and a double
// written to it is a new HeapNumber. An object, array or closure per call
// adds 16+ B on top, as the leak control shows. Each state the frame loop
// runs setMotion in is probed with its own budget (probeState). The grass's
// and the gravel's own travel uniforms (step 7 W2) are FloatUniforms since
// W3a (surfaceShader.js): their scaled copies of the road's travel are
// stored in place, so only the road's shared uniform boxes. KRB-M adds the
// phone at Monaco, where P runs the desktop's kerb fade (KERB_PHONE.band).
{
    const self = fileURLToPath(import.meta.url);
    const readings = ['phone-maps-pending', 'phone-v2on', 'phone-v2on-monaco', 'phone-v2off', 'desktop-v2on', 'desktop-v2off'].map((name) => {
        const budget = 16 * probeState(name).doubles + 8;
        return { name, budget, bytes: probeAllocations(self, name, { atMost: budget }) };
    });
    const clean = readings[0].bytes;
    const leak = probeAllocations(self, 'phone-maps-pending:leak');
    const summary = readings.map((r) => `${r.name} ${r.bytes.toFixed(1)} < ${r.budget}`).join(', ');
    check(`setMotion allocates no objects per frame on TurboFan, only its boxed uniform doubles (B/call: ${summary}; the leak control adds ${(leak - clean).toFixed(0)})`, () => {
        assert.ok(leak - clean >= 16, `the probe sees one small object per call (${(leak - clean).toFixed(1)} B)`);
        for (const r of readings) {
            assert.ok(r.bytes < r.budget, `${r.name}: setMotion allocates ${r.bytes.toFixed(1)} B/call, over its ${r.budget} B (${probeState(r.name).doubles} boxed uniform doubles of 16 B)`);
        }
    });
}

/**
 * The states the frame loop runs setMotion in (Game #feedSurfaceMotion:
 * road = visualsV2), with the uniform doubles each writes per call. Every
 * state but `phone-maps-pending` has the CC0 ground maps applied, as
 * players run it (Game GROUND_MAP_TILES).
 *
 * @param {string} name
 * @returns {{tier: 'P'|'H', visualsV2: boolean, tiles: number, doubles: number, slug?: string}}
 */
function probeState(name) {
    const states = {
        // Before the maps land: the road's travel (the ground's FloatUniforms store theirs in place).
        'phone-maps-pending': { tier: 'P', visualsV2: true, tiles: 1, doubles: 1 },
        // The road's travel; the grass's and the gravel's scaled copies go into their FloatUniforms.
        'phone-v2on': { tier: 'P', visualsV2: true, tiles: 2, doubles: 1 },
        // KRB-M: P at Monaco runs the desktop's kerb fade (KERB_PHONE.band); the same one double.
        'phone-v2on-monaco': { tier: 'P', visualsV2: true, tiles: 2, doubles: 1, slug: 'monaco' },
        'desktop-v2on': { tier: 'H', visualsV2: true, tiles: 2, doubles: 1 },
        // Without the flag only the desktop gravel moves (GRAVEL_MOTION, in its FloatUniform); the phone writes small-integer zeros.
        'phone-v2off': { tier: 'P', visualsV2: false, tiles: 2, doubles: 0 },
        'desktop-v2off': { tier: 'H', visualsV2: false, tiles: 2, doubles: 0 },
    };
    if (!states[name]) {
        throw new Error(`unknown setMotion probe state ${name}`);
    }
    return states[name];
}

/**
 * setMotion as the frame loop drives it, for the allocation probe. Builds
 * its own controller: the child exits before the module-level track above
 * is prepared.
 *
 * @param {string} mode  A probeState name; `<name>:leak` also keeps one object per call alive (the control)
 * @returns {(i: number) => void}
 */
function probeFrame(mode) {
    const [name, control] = mode.split(':');
    const state = probeState(name);
    // Monza, or the state's own circuit.
    const probeTrack = JSON.parse(readFileSync(`public/game-tracks/${state.slug ?? 'monza'}.json`, 'utf8'));
    const probeCircuit = circuitFor(probeTrack.slug);
    const kerb = new THREE.MeshStandardMaterial();
    kerb.userData.kerbPaint = { cycle: 1.5, mean: [0.4, 0.2, 0.2] };
    const materials = {
        kerb,
        asphalt: new THREE.MeshStandardMaterial(),
        terrain: new THREE.MeshStandardMaterial(),
        grass: new THREE.MeshStandardMaterial(),
        gravel: new THREE.MeshStandardMaterial(),
    };
    const controller = applySurfaceShaders(materials, prepareTrack(probeTrack, probeCircuit), probeCircuit, {
        tier: state.tier,
        lowPower: state.tier === 'P',
        flickerSafe: false,
        visualsV2: state.visualsV2,
    });
    controller.setMapTiles('grass', state.tiles);
    controller.setMapTiles('gravel', state.tiles);
    const fps = state.tier === 'P' ? 30 : 60;
    const leak = control === 'leak';
    const kept = new Array(64).fill(null);
    return (i) => {
        controller.setMotion(40 + (i % 50), fps, 1 / 250, state.visualsV2);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

// ── GPU (opt-in): the kerb program against the model, and a flash counter ──

const paintBytes = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
const paintMean = (() => {
    const red = new THREE.Color(KERB_PAINT_V3.red);
    const white = new THREE.Color(KERB_PAINT_V3.white);
    // mesh.js kerbPaintMean: the linear block average × 0.95 of dirt.
    return [((red.r + white.r) / 2) * 0.95, ((red.g + white.g) / 2) * 0.95, ((red.b + white.b) / 2) * 0.95];
})();

const GPU_MODULE = `
import * as THREE from 'three';
import { attach, record, finish, fail } from '/padok-harness.js';
import { applySurfaceShaders, kerbDesktopFade, kerbFlickerFade, kerbNyquistFade, kerbStrobe } from '/game/surfaceShader.js';
import { circuitFor } from '/game/circuits.js';
import { prepareTrack } from '/game/track.js';
import { createFlashMeter } from '/flash-meter.js';
import monza from '/monza-track.js';

const RED = ${JSON.stringify(paintBytes(KERB_PAINT_V3.red))};
const WHITE = ${JSON.stringify(paintBytes(KERB_PAINT_V3.white))};
const MEAN = ${JSON.stringify(paintMean)};
const CYCLE = ${2 * KERB_V3.block};
// flash: 'info' reports only (the desktop keeps the broadcast-like strobe
// under the Nyquist band by design, plan D10), 'all' asserts every speed and
// frame rate.
const TIERS = [
    { name: 'B (desktop)', options: { tier: 'B' }, flash: 'info' },
    { name: 'B + flicker-safe', options: { tier: 'B', flickerSafe: true }, flash: 'all' },
    { name: 'P + flag (phone)', options: { tier: 'P', lowPower: true, phoneMotion: true }, flash: 'all' },
];
// The controller's fade rule (setMotion): the Nyquist fade on P (with the
// flag), the desktop fade on B (step 7 W3a, RB-FLASH), the 3 Hz rule in
// flicker-safe.
const fadeFor = (options, speed, fps) => {
    const base = options.tier === 'P' ? kerbNyquistFade(speed, fps, CYCLE) : kerbDesktopFade(speed, fps, CYCLE);
    return options.flickerSafe === true ? Math.max(base, kerbFlickerFade(speed, CYCLE)) : base;
};
const info = [];

try {
    const circuit = circuitFor('monza');
    const track = prepareTrack(monza, circuit);
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    const gl = renderer.getContext();

    // The kerb paint as mesh.js lays it with K1-K3: one red and one white
    // 0.9 m block per cycle (v = s / cycle), sRGB, mipmapped, anisotropic.
    const ROWS = 256;
    const texels = new Uint8Array(4 * ROWS * 4);
    for (let y = 0; y < ROWS; y++) {
        const c = y < ROWS / 2 ? WHITE : RED;
        for (let x = 0; x < 4; x++) {
            texels.set([c[0], c[1], c[2], 255], (y * 4 + x) * 4);
        }
    }
    const map = new THREE.DataTexture(texels, 4, ROWS, THREE.RGBAFormat, THREE.UnsignedByteType);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    map.needsUpdate = true;

    // A straight kerb 1.1 m wide from x 0.85 to 1.95 m, 400 m along −z; u
    // across (0 at the road edge), v = s / cycle.
    const LENGTH = 400;
    const kerbGeometry = new THREE.PlaneGeometry(1.1, LENGTH, 1, 400);
    kerbGeometry.rotateX(-Math.PI / 2);
    const position = kerbGeometry.attributes.position;
    const uv = kerbGeometry.attributes.uv;
    for (let i = 0; i < position.count; i++) {
        uv.setXY(i, position.getX(i) / 1.1 + 0.5, (LENGTH / 2 - position.getZ(i)) / CYCLE);
    }
    const roadGeometry = new THREE.PlaneGeometry(7, LENGTH);
    roadGeometry.rotateX(-Math.PI / 2);
    const road = new THREE.Mesh(roadGeometry, new THREE.MeshStandardMaterial({ color: 0x3a3a3c, roughness: 0.9 }));
    road.position.set(-2.65, -0.001, -LENGTH / 2);

    const sceneFor = (material) => {
        const scene = new THREE.Scene();
        const kerb = new THREE.Mesh(kerbGeometry, material);
        kerb.position.set(1.4, 0, -LENGTH / 2);
        scene.add(kerb, road);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1));
        const sun = new THREE.DirectionalLight(0xffffff, 2);
        sun.position.set(0.3, 1, 0.2);
        scene.add(sun);
        return scene;
    };
    const fovFor = (w, h) => (2 * Math.atan(Math.tan((37.5 * Math.PI) / 180) * (h / w)) * 180) / Math.PI;

    for (const { name, options, flash } of TIERS) {
        const material = new THREE.MeshStandardMaterial({ map, roughness: 0.5, metalness: 0.05 });
        material.userData.kerbPaint = { cycle: CYCLE, mean: MEAN };
        const controller = applySurfaceShaders({ kerb: material }, track, circuit, options);
        const scene = sceneFor(material);
        const fading = options.tier !== 'R';

        // 1. The fundamental of the red/white cycle along the kerb centre,
        // 6 to 6 + 2 cycles ahead, in linear luminance (DFT at 1 / cycle),
        // averaged over six camera phases.
        {
            const W = 640;
            const H = 360;
            renderer.setSize(W, H, false);
            const camera = new THREE.PerspectiveCamera(fovFor(W, H), W / H, 0.05, 1000);
            const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
            const pixels = new Float32Array(W * H * 4);
            const point = new THREE.Vector3();
            const fundamental = (speed, fps, shutter) => {
                controller.setMotion(speed, fps, shutter);
                let sum = 0;
                for (let n = 0; n < 6; n++) {
                    const cz = -20 - n * 0.37;
                    camera.position.set(0, 0.66, cz);
                    camera.lookAt(0.35, 0.54, cz - 1);
                    camera.updateMatrixWorld();
                    renderer.setRenderTarget(target);
                    renderer.render(scene, camera);
                    renderer.readRenderTargetPixels(target, 0, 0, W, H, pixels);
                    let re = 0;
                    let im = 0;
                    const N = 96;
                    for (let k = 0; k < N; k++) {
                        const d = 6 + (2 * CYCLE * (k + 0.5)) / N;
                        point.set(1.4, 0, cz - d).project(camera);
                        const x = Math.round((point.x * 0.5 + 0.5) * W);
                        const y = Math.round((point.y * 0.5 + 0.5) * H);
                        const i = (y * W + x) * 4;
                        const l = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
                        const phase = (2 * Math.PI * (d - cz)) / CYCLE;
                        re += l * Math.cos(phase);
                        im += l * Math.sin(phase);
                    }
                    sum += (2 * Math.hypot(re, im)) / N;
                }
                return sum / 6;
            };
            const still = fundamental(0, 30, 0);
            record(name + ': the still kerb carries its paint contrast', still > 0.05, 'fundamental ' + still.toFixed(3));
            for (const fps of [30, 60]) {
                for (const speed of [30, 55, 83]) {
                    const shutter = 0.5 / fps;
                    const gpu = fundamental(speed, fps, shutter) / still;
                    const fade = fadeFor(options, speed, fps);
                    const model = kerbStrobe(speed, fps, shutter, CYCLE).contrast * (1 - fade);
                    record(
                        name + ': ' + speed + ' m/s at ' + fps + ' Hz (180°) leaves the modelled contrast ±5 points',
                        Math.abs(gpu - model) <= 0.05,
                        'GPU ' + (gpu * 100).toFixed(1) + ' %, model ' + (model * 100).toFixed(1) + ' %' + (fading ? ', fade ' + fade.toFixed(2) : '')
                    );
                }
            }
            renderer.setRenderTarget(null);
            target.dispose();
        }

        // 2. Photosensitivity: 60-frame dollies beside the kerb (0.55 m from
        // it, as with a wheel on the line), the road band (lower half) through
        // the WCAG meter. Moving patterns flash single pixels by nature; the
        // area readings (a quarter of a 10° field at once) are the rule.
        {
            const W = 320;
            const H = 180;
            renderer.setSize(W, H, false);
            const camera = new THREE.PerspectiveCamera(fovFor(W, H), W / H, 0.05, 1000);
            const frame = new Uint8Array(W * H * 4);
            const band = new Uint8Array(W * (H / 2) * 4);
            for (const fps of options.tier === 'P' ? [30] : [30, 60]) {
                for (const speed of [30, 55, 83]) {
                    controller.setMotion(speed, fps, 0.5 / fps);
                    const meter = createFlashMeter({ width: W, height: H / 2, fps });
                    for (let n = 0; n < 60; n++) {
                        const z = -10 - (speed / fps) * n;
                        camera.position.set(0.3, 0.66, z);
                        camera.lookAt(0.3, 0.6, z - 1);
                        camera.updateMatrixWorld();
                        renderer.setRenderTarget(null);
                        renderer.render(scene, camera);
                        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, frame);
                        // Bottom-up rows: the band is the lower half, fed top row first.
                        for (let row = 0; row < H / 2; row++) {
                            band.set(frame.subarray((H / 2 - 1 - row) * W * 4, (H / 2 - row) * W * 4), row * W * 4);
                        }
                        meter.addFrame(band);
                    }
                    const verdict = meter.result();
                    const reading = 'area ' + verdict.area.maxTransitionsPerSecond + '/s, red area ' + verdict.redArea.maxTransitionsPerSecond + '/s, pixel reading ' + (verdict.pixel.pass ? 'pass' : 'moving-pattern pixels');
                    if (flash === 'all') {
                        record(name + ': no area flash on the road band at ' + speed + ' m/s, ' + fps + ' Hz', verdict.area.pass && verdict.redArea.pass, reading);
                    } else {
                        info.push(name + ', ' + speed + ' m/s, ' + fps + ' Hz: ' + reading);
                    }
                }
            }
        }
        controller.dispose();
        material.dispose();
    }
    const broken = (renderer.info.programs ?? []).filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every kerb program compiles and links', broken.length === 0, broken.map((p) => p.name).join(', '));
    attach('flash-info', new TextEncoder().encode(JSON.stringify(info)));
    map.dispose();
    kerbGeometry.dispose();
    roadGeometry.dispose();
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = process.argv.includes('--gpu')
    ? await runGpuHarness({
        name: 'kerb strobe',
        module: GPU_MODULE,
        minChecks: 31,
        timeoutMs: 600_000,
        memory: new Map([
            ['/flash-meter.js', ['text/javascript', readFileSync('scripts/game/lib/flash-meter.mjs', 'utf8')]],
            ['/monza-track.js', ['text/javascript', `export default ${readFileSync('public/game-tracks/monza.json', 'utf8')};`]],
        ]),
    })
    : { passed: 0, attachments: {} };
for (const line of JSON.parse(gpu.attachments['flash-info']?.toString('utf8') ?? '[]')) {
    console.log(`  gpu (informational: the desktop's strobe under the Nyquist band, D10): ${line}`);
}

console.log(`${checks} kerb strobe checks passed${gpu.passed ? ` + ${gpu.passed} on the GPU (SwiftShader)` : ''}.`);
