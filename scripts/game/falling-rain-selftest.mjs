/**
 * The falling rain (step 7 W7): fallingRain.js, and how raceLife.js loads and
 * feeds it.
 *
 * - No new program: its material and the contact shadow's (carEffects) and the
 *   wheel blur's (carModel) give one program key in three's own WebGLPrograms,
 *   in every state the tiers draw in; no patch, no vertex colours, no
 *   instancing. One draw: 120 streaks on a desktop, 48 on a phone.
 * - Every quad faces the eye (one-sided), in every direction of travel.
 * - Brightness: the grey follows the exposure of the frame that draws it; a
 *   streak lifts a wet road of 50 of 255 by 0.02 to 0.06 of the maximum
 *   luminance, in linear light and in sRGB bytes, and changes no grey behind
 *   it by the flash meter's step; no texel of its picture is over that.
 * - The same frames give the same streaks, a cut starts them over; no
 *   Math.random. 30, 60 and 144 Hz agree on an even way and stand less than a
 *   frame's way apart through the game's chase camera. Streaks fall straight
 *   down a standing camera's picture and point at the vanishing point of a
 *   moving one, lean with the wind, are 3 to 6 pixels wide and never pop. A
 *   held replay holds them, one at half speed gives them half the way.
 * - None when dry, under „Без мигащи ефекти", with reduced motion, on the
 *   rescue tier (also after a fall to it) and while the camera is in Monaco's
 *   tunnel (fading over 25 m outside it, at least 0.3 s with the official
 *   ghost; a TV post beside the gallery and the helicopter keep it).
 * - Through the game's own chase, cockpit and TV cameras on the official
 *   ghost, at 1440 × 900 and on a phone: at least 15 streaks long enough to
 *   count (12 px, 8 px) where the car leaves the picture open.
 * - raceLife: a dry session never loads it, the first wet weather does, once
 *   and never on the rescue tier; live, grid and replay frames feed it;
 *   rainReady settles whatever happens, a failed download included; a
 *   disposed raceLife builds none.
 * - update() allocates nothing and takes under 0.1 ms.
 *
 *   node scripts/game/falling-rain-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { createChaseCamera } from '../../resources/js/game/camera.js';
import { buildCar } from '../../resources/js/game/car.js';
import { rivalBlobs } from '../../resources/js/game/carEffects.js';
import { buildBlurDiscs } from '../../resources/js/game/carModel.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import { COLOUR, ENCODED, LINEAR, PHONE_STREAKS, STREAKS, STRENGTHS, createFallingRain } from '../../resources/js/game/fallingRain.js';
import { createRaceLife } from '../../resources/js/game/raceLife.js';
import { FRAME_DT, FRAME_STRIDE } from '../../resources/js/game/replayDriver.js';
import { createSimFromData, decodeFrames } from '../../resources/js/game/sim.js';
import { projectOnTrack } from '../../resources/js/game/track.js';
import { createTvDirector } from '../../resources/js/game/tvDirector.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { FLASH_RULES } from './lib/flash-meter.mjs';

/** The rain's file: its text is checked too. */
const SOURCE = new URL('../../resources/js/game/fallingRain.js', import.meta.url);
const HIGH = Object.freeze({ shadows: 'high' });
/** What onBeforeRender reads of the renderer. */
const PROBE_RENDERER = Object.freeze({ toneMappingExposure: 1.46, getRenderTarget: () => null });
/** Laps loaded so far, by circuit. */
const sims = new Map();

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(process.argv[3] === 'empty' ? () => {} : probeFrame(process.argv[3] === 'leak'), { frames: 5000 });
    process.exit(0);
}

let checks = 0;
async function check(name, test) {
    try {
        await test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

/** The circuit's sim and the official ghost's frames. */
function lapOf(slug) {
    if (!sims.has(slug)) {
        const read = (folder) => JSON.parse(readFileSync(new URL(`../../public/${folder}/${slug}.json`, import.meta.url), 'utf8'));
        sims.set(slug, { sim: createSimFromData(read('game-tracks')), frames: decodeFrames(read('game-ghosts').frames) });
    }
    return sims.get(slug);
}

function eye(aspect = 1.6, fov = 55) {
    return new THREE.PerspectiveCamera(fov, aspect, 0.5, 2200);
}

function context(camera, overrides = {}) {
    return { camera, onboard: false, viewportHeight: 900, cutSerial: 1, reducedMotion: false, ...overrides };
}

/** One frame of `seconds`. */
function step(rain, ctx, seconds, { wanted = true, car = null } = {}) {
    rain.state[0] = seconds;
    rain.update(ctx, wanted, car);
}

/** Each streak on the picture: its head and tail (NDC) and the sign of its quad's turn (> 0: counter-clockwise, facing the eye). */
function streaksOf(rain, camera) {
    const v = rain.mesh.geometry.getAttribute('position').array;
    const p = camera.projectionMatrix.elements;
    const out = [];
    for (let o = 0; o < v.length; o += 12) {
        const corner = [0, 3, 6, 9].map((k) => [(v[o + k] * p[0]) / -v[o + k + 2], (v[o + k + 1] * p[5]) / -v[o + k + 2]]);
        const middle = (a, b) => [(corner[a][0] + corner[b][0]) / 2, (corner[a][1] + corner[b][1]) / 2];
        out.push({
            head: middle(0, 1),
            tail: middle(2, 3),
            ahead: Math.max(v[o + 2], v[o + 8]) < 0,
            turn: (corner[1][0] - corner[0][0]) * (corner[2][1] - corner[0][1]) - (corner[2][0] - corner[0][0]) * (corner[1][1] - corner[0][1]),
        });
    }
    return out;
}

const plain = { track: {}, circuit: null, lowPower: false, quality: HIGH };

// ── The program ──────────────────────────────────────────────────────────
await check('no new program: one key with the contact shadow and the wheel blur in every state the tiers draw in; one draw of 120 streaks, 48 on a phone', () => {
    // The two materials paint their pictures on a canvas: a stub is enough for the key.
    const gradient = () => ({ addColorStop() {} });
    const draw = new Proxy({ createRadialGradient: gradient, createLinearGradient: gradient }, { get: (target, key) => target[key] ?? (() => {}), set: () => true });
    globalThis.document = { createElement: () => ({ width: 1, height: 1, getContext: () => draw }) };
    const root = new THREE.Group();
    const car = buildCar();
    rivalBlobs(false)({ root, axles: car.axles });
    const shadow = root.children[0];
    const [blur] = buildBlurDiscs({ rimRadius: 0.2, width: 0.3 }, 0xffffff);
    delete globalThis.document;
    assert.ok(shadow?.material.map && blur?.material.map, 'both carry a picture');

    for (const lowPower of [false, true]) {
        const rain = createFallingRain({ ...plain, lowPower });
        const count = lowPower ? PHONE_STREAKS : STREAKS;
        assert.ok(rain.mesh.isMesh && !rain.mesh.isInstancedMesh && rain.mesh.geometry.groups.length === 0, 'one plain draw');
        assert.equal(rain.mesh.geometry.index.count, count * 6);
        assert.ok(count <= (lowPower ? 48 : 120));
        const list = (length) => Array.from({ length });
        // Composer (Medium to Ultra), straight to the canvas (Low), the phone, the rescue tier: target, shadows, lights.
        for (const [name, target, shadows, shadowType, suns] of [['composer', { texture: {} }, true, 2, 2], ['Low', null, true, 2, 1], ['phone', null, true, 1, 1], ['rescue', null, false, 2, 1]]) {
            const renderer = { getRenderTarget: () => target, state: { buffers: { depth: { getReversed: () => false } } }, toneMapping: THREE.NeutralToneMapping, outputColorSpace: THREE.SRGBColorSpace, shadowMap: { enabled: shadows, type: shadowType } };
            const none = { get: () => null };
            const programs = new WebGLPrograms(renderer, none, none, { has: () => false }, { logarithmicDepthBuffer: false, vertexTextures: true, precision: 'highp', getMaxPrecision: (p) => p }, null, { numPlanes: 0, numIntersection: 0 });
            const lights = { directional: list(suns), point: list(1), spot: [], spotLightMap: [], rectArea: [], hemi: list(1), directionalShadowMap: shadows ? list(suns) : [], pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0 };
            const scene = { fog: new THREE.Fog(0xffffff, 1, 2), environment: null };
            const keyOf = (mesh) => programs.getProgramCacheKey(programs.getParameters(mesh.material, lights, lights.directionalShadowMap, scene, mesh));
            assert.equal(keyOf(rain.mesh), keyOf(shadow), `${name}: the contact shadow's program`);
            assert.equal(keyOf(rain.mesh), keyOf(blur), `${name}: the wheel blur's program`);
        }
        assert.equal(rain.mesh.material.onBeforeCompile, THREE.Material.prototype.onBeforeCompile, 'no patch');
        assert.ok(rain.mesh.material.transparent && !rain.mesh.material.depthWrite && rain.mesh.material.depthTest);
        assert.ok(rain.mesh.renderOrder > 3 && rain.mesh.renderOrder < 97, 'over the spray, under the cockpit');
        rain.dispose();
    }
});

// ── Brightness ───────────────────────────────────────────────────────────
const linear = (byte) => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
const encode = (value) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const luma = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
/** The value a displayed grey had before Khronos Neutral (its toe; its shoulder by bisection). */
function beforeCurve(value) {
    let low = 0;
    let high = 60;
    for (let i = 0; i < 60; i++) {
        const mid = (low + high) / 2;
        if (neutralToneMap([mid, mid, mid], 1)[0] < value) low = mid; else high = mid;
    }
    return (low + high) / 2;
}
/** The displayed luminance of a grey of `byte` under a streak of `opacity`, blended as the picture's path does. */
function under(byte, opacity, composer) {
    if (composer) {
        const behind = beforeCurve(Math.min(linear(byte), 0.9999));
        return luma(neutralToneMap(COLOUR.map((c) => behind * (1 - opacity) + c * opacity), 1));
    }
    return luma(neutralToneMap(COLOUR, 1).map((c) => linear(byte * (1 - opacity) + encode(c) * opacity)));
}

await check(`a streak lifts a wet road of 50 of 255 by 0.02 to 0.06 of the maximum luminance, and changes no grey behind it by the flash meter's ${FLASH_RULES.luminanceStep}`, () => {
    for (const [name, opacity, composer] of [['in linear light', LINEAR, true], ['in sRGB bytes', ENCODED, false]]) {
        const lifts = STRENGTHS.map((strength) => under(50, opacity * strength, composer) - linear(50));
        for (const lift of lifts) assert.ok(lift >= 0.02 && lift <= 0.06, `${name}: ${lift}`);
        let most = 0;
        for (let byte = 0; byte <= 255; byte++) {
            most = Math.max(most, Math.abs(under(byte, opacity, composer) - linear(byte)));
        }
        assert.ok(most < FLASH_RULES.luminanceStep, `${name}: ${most} over some grey`);
        console.log(`  ${name}: 50 of 255 becomes ${STRENGTHS.map((s) => encode(under(50, opacity * s, composer)).toFixed(0)).join(', ')} (+${lifts.map((v) => v.toFixed(3)).join(', ')}); at most ${most.toFixed(3)} over any grey; over a sky of 178 +${(under(178, opacity, composer) - linear(178)).toFixed(3)}`);
    }
});

await check('the streaks\' picture holds that promise: no texel over its streak\'s strength, a bell across and eased ends along', () => {
    const { data, width, height } = createFallingRain(plain).mesh.material.map.image;
    const across = width / STRENGTHS.length;
    STRENGTHS.forEach((strength, cell) => {
        const alpha = (x, y) => data[(y * width + cell * across + x) * 4 + 3] / 255;
        let most = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < across; x++) most = Math.max(most, alpha(x, y));
            assert.ok(alpha(0, y) < 0.05 && alpha(across - 1, y) < 0.05, `strength ${strength}: clear at its sides`);
        }
        assert.ok(most <= strength && most > 0.9 * strength, `strength ${strength}: at most ${most}`);
        assert.ok(alpha(across / 2, 0) < 0.4 * strength && alpha(across / 2, height - 1) < 0.4 * strength, `strength ${strength}: faint at its ends`);
    });
});

await check('the grey follows the exposure, the opacity the way the picture is blended and the way out of a tunnel', () => {
    const rain = createFallingRain(plain);
    step(rain, context(eye()), 1 / 60);
    const { material } = rain.mesh;
    for (const exposure of [0.75, 1.46, 2.2]) {
        for (const target of [null, {}]) {
            rain.mesh.onBeforeRender({ toneMappingExposure: exposure, getRenderTarget: () => target });
            material.color.toArray().forEach((value, k) => assert.ok(Math.abs(value * exposure - COLOUR[k]) < 1e-12));
            assert.equal(material.opacity, target === null ? ENCODED : LINEAR);
        }
    }
    rain.dispose();
});

// ── Motion ───────────────────────────────────────────────────────────────
/** The camera on a straight, level way at `speed` m/s: `seconds` of frames, then the vertices. */
function straight(hz, speed, seconds, { rain = createFallingRain(plain), camera = eye(), ctx = context(camera) } = {}) {
    for (let frame = 0; frame <= Math.round(seconds * hz); frame++) {
        camera.position.set(3, 1, -speed * (frame / hz));
        step(rain, ctx, 1 / hz);
    }
    return { rain, camera, ctx, vertices: rain.mesh.geometry.getAttribute('position').array.slice() };
}

await check('the same frames give the same streaks, a cut starts them over, and on an even way 30, 60 and 144 Hz agree; it writes nothing it is given', () => {
    const first = straight(60, 80, 2);
    assert.deepEqual(straight(60, 80, 2).vertices, first.vertices, 'twice the same');
    // The same rain after a cut: over from the start, whatever came before.
    first.ctx.cutSerial++;
    assert.deepEqual(straight(60, 80, 2, first).vertices, first.vertices, 'after a cut');
    // The camera's jump at a cut is no speed: on that frame the drops fall as for a standing camera.
    first.ctx.cutSerial++;
    first.camera.position.set(400, 1, 250);
    step(first.rain, first.ctx, 1 / 60);
    for (const { head, tail } of streaksOf(first.rain, first.camera)) {
        assert.ok(head[1] <= tail[1] && Math.abs(head[0] - tail[0]) < 1e-6, `the frame of a cut: ${head} under ${tail}`);
    }
    for (const hz of [30, 144]) {
        const other = straight(hz, 80, 2).vertices;
        const worst = other.reduce((most, value, i) => Math.max(most, Math.abs(value - first.vertices[i])), 0);
        assert.ok(worst < 1e-3, `${hz} Hz against 60: ${worst} m`);
    }
    // It only reads what it is given: a write to a frozen object throws.
    for (const car of [null, Object.freeze({ x: 1, z: 2, vForward: 50 })]) {
        step(first.rain, Object.freeze(context(first.camera)), 1 / 60, { car });
    }
    const code = readFileSync(SOURCE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/Math\.random|Date\.|performance\./.test(code), 'no random numbers and no clock of its own');
    assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['three', './surfaceRule.js'], 'its imports: nothing of the sim');
});

await check('streaks fall straight down a standing camera\'s picture and point out of the vanishing point of a moving one; every quad faces the eye', () => {
    const parked = straight(60, 0, 1);
    for (const { head, tail, ahead, turn } of streaksOf(parked.rain, parked.camera)) {
        assert.ok(ahead && turn >= 0);
        assert.ok(head[1] <= tail[1] && Math.abs(head[0] - tail[0]) < 1e-6, `${head} under ${tail}`);
    }
    for (const speed of [30, 90]) {
        const { rain, camera } = straight(60, speed, 1);
        // The drops come from ahead, and above by their fall over the camera's speed.
        const from = [0, (9 / speed) * camera.projectionMatrix.elements[5]];
        let long = 0;
        for (const { head, tail, ahead, turn } of streaksOf(rain, camera)) {
            assert.ok(ahead && turn >= 0);
            const a = [head[0] - from[0], head[1] - from[1]];
            const b = [tail[0] - from[0], tail[1] - from[1]];
            const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
            if (length < 0.02) continue;
            long++;
            assert.ok(Math.hypot(...a) > Math.hypot(...b), 'the head is farther out');
            assert.ok(Math.abs(a[0] * b[1] - a[1] * b[0]) / length < 1e-3, 'on a line through the vanishing point');
        }
        assert.ok(long > STREAKS / 2, `${long} streaks with a length at ${speed} m/s`);
    }
    // Backwards, sideways, up, and in a wind.
    const windy = { ...plain, circuit: { look: { wind: { x: 0.6, z: -0.8, speed: 8 } } } };
    for (const way of [[0, 0, 40], [35, 0, 0], [0, 12, 0], [-20, 0, -50]]) {
        const rain = createFallingRain(windy);
        const camera = eye(2.16, 20);
        const ctx = context(camera);
        for (let frame = 0; frame < 30; frame++) {
            camera.position.fromArray(way).multiplyScalar(frame / 60);
            step(rain, ctx, 1 / 60);
        }
        for (const { turn } of streaksOf(rain, camera)) assert.ok(turn >= 0, `${way}: every quad counter-clockwise`);
    }
});

await check('a streak is 3 to 6 pixels wide, grows and shrinks along its path without a jump, and leans with the wind', () => {
    for (const [lowPower, width, height] of [[false, 1440, 900], [true, 844, 390]]) {
        const rain = createFallingRain({ ...plain, lowPower });
        const camera = eye(width / height);
        const ctx = context(camera, { viewportHeight: height });
        const v = rain.mesh.geometry.getAttribute('position').array;
        const p = camera.projectionMatrix.elements;
        const lengths = new Float64Array(v.length / 12);
        let measured = 0;
        for (let frame = 0; frame < 1500; frame++) {
            step(rain, ctx, 1 / 1000);
            for (let i = 0, o = 0; o < v.length; i++, o += 12) {
                const was = lengths[i];
                // From the middle of the head's edge to the middle of the tail's (m).
                lengths[i] = Math.hypot(v[o] + v[o + 3] - v[o + 6] - v[o + 9], v[o + 1] + v[o + 4] - v[o + 7] - v[o + 10], 2 * (v[o + 2] - v[o + 8])) / 2;
                // The drops fall 9 mm a frame, and a streak ends three times as fast as it falls.
                assert.ok(frame < 2 || Math.abs(lengths[i] - was) < 0.03, `streak ${i}: ${was} to ${lengths[i]} m in a millisecond`);
                if (frame === 1000 && lengths[i] > 0.05) {
                    measured++;
                    const across = Math.hypot((v[o] / v[o + 2] - v[o + 3] / v[o + 5]) * p[0] * width, (v[o + 1] / v[o + 2] - v[o + 4] / v[o + 5]) * p[5] * height) / 2;
                    assert.ok(across > 2.9 && across < 6, `${across} px wide`);
                }
            }
        }
        assert.ok(measured > lengths.length / 2, `${measured} streaks measured`);
        rain.dispose();
    }
    const blown = createFallingRain({ ...plain, circuit: { look: { wind: { x: 1, z: 0, speed: 8 } } } });
    const { rain, camera } = straight(60, 0, 1, { rain: blown });
    assert.ok(streaksOf(rain, camera).every(({ head, tail }) => head[0] >= tail[0]), 'a wind to the right blows them to the right');
});

await check('a held replay holds the rain, one at half speed gives it half the way', () => {
    const wayOf = (rain) => rain.state[1];
    const run = (playback) => {
        const rain = createFallingRain(plain);
        const camera = eye();
        const ctx = context(camera);
        const car = { x: 0, z: 0, vForward: 60 };
        for (let frame = 0; frame <= 60; frame++) {
            car.z = -60 * playback * (frame / 60);
            camera.position.z = car.z + 10;
            step(rain, ctx, 1 / 60, { car });
        }
        return { rain, ctx, car };
    };
    const full = run(1);
    const half = run(0.5);
    assert.ok(Math.abs(wayOf(half.rain) / wayOf(full.rain) - 0.5) < 1e-6, `${wayOf(half.rain)} of ${wayOf(full.rain)} m`);
    const before = full.rain.mesh.geometry.getAttribute('position').array.slice();
    for (let frame = 0; frame < 30; frame++) step(full.rain, full.ctx, 1 / 60, { car: full.car });
    assert.deepEqual(full.rain.mesh.geometry.getAttribute('position').array, before, 'held: the picture stands still');
    assert.ok(full.rain.mesh.visible);
    // The car standing at the end of a lap is no held replay.
    full.car.vForward = 0;
    const stood = wayOf(full.rain);
    step(full.rain, full.ctx, 1 / 60, { car: full.car });
    assert.ok(wayOf(full.rain) > stood, 'parc fermé: it goes on falling');
});

// ── Where there is none ──────────────────────────────────────────────────
await check('none when it is not wanted, on the rescue tier (also after a fall to it) and in Monaco\'s tunnel; it fades over 25 m outside, at least 0.3 s with the official ghost, and a post beside the gallery keeps it', () => {
    const quality = { shadows: 'high' };
    const { sim, frames } = lapOf('monaco');
    const circuit = circuitFor('monaco');
    const { track } = sim;
    const rain = createFallingRain({ track, circuit, lowPower: false, quality });
    const camera = eye();
    const ctx = context(camera);
    const cover = () => {
        step(rain, ctx, 1 / 60);
        rain.mesh.onBeforeRender({ toneMappingExposure: 1, getRenderTarget: () => null });
        return rain.mesh.visible ? rain.mesh.material.opacity / ENCODED : 0;
    };
    const at = (metre, aside = 0, up = 1) => {
        const row = Math.round(metre / track.spacing) % track.count;
        camera.position.set(track.xs[row] + track.nx[row] * aside, track.ys[row] + up, track.zs[row] + track.nz[row] * aside);
        return cover();
    };
    const { from, to } = circuit.tunnel;
    for (let metre = from + track.spacing; metre < to; metre += track.spacing) {
        assert.equal(at(metre), 0, `${metre} m, inside`);
    }
    assert.equal(at(from - 60), 1);
    assert.equal(at(to + 60), 1);
    const nearIn = at(from - 8);
    const nearOut = at(to + 8);
    assert.ok(nearIn > 0.2 && nearIn < 0.7 && nearOut > 0.2 && nearOut < 0.7, `8 m outside: ${nearIn}, ${nearOut}`);
    // An eye that rides the ghost's lap: the time from none to all of it, and back.
    const fades = [];
    let hint = null;
    let previous = 1;
    let since = 0;
    for (let k = 0; k < frames.length; k += FRAME_STRIDE) {
        const road = projectOnTrack(track, frames[k], frames[k + 1], hint);
        hint = road.index;
        camera.position.set(frames[k], road.height + 1, frames[k + 1]);
        const now = cover();
        since += FRAME_DT;
        if (now === 0 || now === 1) {
            if (now !== previous) fades.push(since);
            previous = now;
            since = 0;
        }
    }
    assert.equal(fades.length, 2, `${fades}`);
    assert.ok(Math.min(...fades) >= 0.3, `faded in ${fades.map((seconds) => seconds.toFixed(3)).join(' and ')} s`);
    console.log(`  with the official ghost it is gone ${fades[0].toFixed(2)} s after it starts to fade, and back in ${fades[1].toFixed(2)} s`);
    assert.equal(at((from + to) / 2, 16, 7), 1, 'a TV post beside the gallery');
    assert.equal(at((from + to) / 2, 0, 55), 1, 'the helicopter over it');
    at(300);
    assert.equal(rain.mesh.visible, true);
    step(rain, ctx, 1 / 60, { wanted: false });
    assert.equal(rain.mesh.visible, false);
    step(rain, ctx, 1 / 60);
    assert.equal(rain.mesh.visible, true);
    quality.shadows = 'off';
    step(rain, ctx, 1 / 60);
    assert.equal(rain.mesh.visible, false, 'the rescue tier');
    assert.equal(rain.mesh.parent, camera);
    rain.dispose();
    assert.equal(rain.mesh.parent, null);
});

// ── What a player sees ───────────────────────────────────────────────────
/**
 * The open part of the cockpit's picture: between the halo's hoop and the
 * front tyres, at least nine tenths of every row there is the world, on the
 * phone and on a desktop, at every one of 13 places from 6 to 81 m/s
 * (measured on the real car and cockpit, 22.12.2026).
 */
const COCKPIT_OPEN = Object.freeze([0.1, 0.5]);

/** A wet replay of the official ghost from 60 m before `metre`, through the game's own camera; `run` takes one frame. */
function replayOf(slug, metre, view, lowPower) {
    const { sim, frames } = lapOf(slug);
    const circuit = circuitFor(slug);
    const [width, height] = lowPower ? [844, 390] : [1440, 900];
    const camera = eye(width / height, 62);
    const halo = new THREE.Group();
    const rig = buildCar();
    const chaseCamera = createChaseCamera(camera, sim.track, { circuit, rig, halo, lowPower });
    chaseCamera.setOnboardStyle(lowPower ? 'pilot' : 'broadcast');
    chaseCamera.setOnboardHorPlus(!lowPower);
    const director = createTvDirector(camera, sim.track, circuit, { rig, chaseCamera, halo, loop: true, lowPower, near: 0.5 });
    director.start(frames);
    director.setCamera(view);
    let low = 0;
    let high = 1;
    for (let i = 0; i < 18; i++) {
        const mid = (low + high) / 2;
        director.seek(mid);
        director.update(1 / 60);
        if (director.car.distance < metre - 60) low = mid; else high = mid;
    }
    director.seek(low);
    const rain = createFallingRain({ track: sim.track, circuit, lowPower, quality: HIGH });
    const ctx = context(camera, { onboard: view === 'onboard', viewportHeight: height });
    return {
        width, height, camera, director, rain,
        run(seconds) {
            director.update(seconds);
            ctx.cutSerial = director.cutSerial;
            step(rain, ctx, seconds, { car: director.car });
        },
        dispose() {
            director.dispose();
            chaseCamera.dispose();
            rain.dispose();
        },
    };
}

await check('through the game\'s chase camera 30, 60 and 144 Hz stand less than a frame\'s way apart', () => {
    const ways = [30, 60, 144].map((hz) => {
        const replay = replayOf('monza', 400, 'chase', false);
        for (let frame = 0; frame < 1.5 * hz; frame++) replay.run(1 / hz);
        const way = replay.rain.state[1];
        const speed = replay.director.car.vForward;
        replay.dispose();
        return { hz, way, speed };
    });
    for (const { hz, way, speed } of ways) {
        // The first frame after a cut counts no speed, and the rates' first frames differ in length.
        const apart = Math.abs(way - ways[1].way);
        assert.ok(apart <= 1.2 * speed * Math.abs(1 / hz - 1 / 60) + 0.05, `${hz} Hz against 60: ${apart} m at ${speed} m/s`);
    }
    console.log(`  the drops' way in 1.5 s: ${ways.map(({ hz, way }) => `${way.toFixed(1)} m at ${hz} Hz`).join(', ')}`);
});

await check('through the game\'s own cameras: at least 15 streaks long enough to count in every wet view, on a desktop and on a phone', () => {
    const lines = [];
    for (const [slug, metre] of [['silverstone', 3000], ['spa', 2500], ['monaco', 930]]) {
        for (const lowPower of [false, true]) {
            const least = lowPower ? 8 : 12;
            for (const view of ['chase', 'onboard', 'tv']) {
                const replay = replayOf(slug, metre, view, lowPower);
                const { width, height, camera, rain } = replay;
                const counts = [];
                const lengths = [];
                for (let frame = 0; frame < 150; frame++) {
                    replay.run(1 / 60);
                    if (frame < 20 || frame % 5 !== 0) continue;
                    let count = 0;
                    for (const { head, tail } of streaksOf(rain, camera)) {
                        // The part of the streak on the open picture, in pixels.
                        const [bottom, top] = view === 'onboard' ? COCKPIT_OPEN : [-1, 1];
                        let from = 0;
                        let until = 1;
                        for (const [a, b, min, max] of [[tail[0], head[0], -1, 1], [tail[1], head[1], bottom, top]]) {
                            const t0 = (min - a) / (b - a || 1e-9);
                            const t1 = (max - a) / (b - a || 1e-9);
                            from = Math.max(from, Math.min(t0, t1));
                            until = Math.min(until, Math.max(t0, t1));
                        }
                        const length = (until - from) * Math.hypot(((head[0] - tail[0]) * width) / 2, ((head[1] - tail[1]) * height) / 2);
                        if (length >= least) {
                            count++;
                            lengths.push(length);
                        }
                    }
                    counts.push(count);
                }
                counts.sort((a, b) => a - b);
                lengths.sort((a, b) => a - b);
                lines.push(`  ${slug} ${view} ${width}×${height}: ${counts[0]} to ${counts.at(-1)} streaks, ${lengths[lengths.length >> 1].toFixed(0)} px long in the middle`);
                assert.ok(counts[counts.length >> 1] >= 15, `${slug} ${view} ${width}×${height}: ${counts.join(' ')}`);
                replay.dispose();
            }
        }
    }
    console.log(lines.join('\n'));
});

// ── raceLife ─────────────────────────────────────────────────────────────
function raceLifeOf(overrides = {}) {
    return createRaceLife({ scene: new THREE.Scene(), track: {}, circuit: null, lowPower: false, quality: { shadows: 'high' }, visualsV2: true, createRaceWear: null, ...overrides });
}

function raceContext(camera, overrides = {}) {
    return context(camera, { race: null, sim: { recovering: false }, state: { vForward: 0 }, lit: 0, elapsed: 0, racing: true, night: false, wet: true, ...overrides });
}

await check('a failed download leaves the session without rain: rainReady settles and the frames go on', async () => {
    const hooks = registerHooks({
        resolve(specifier, about, next) {
            if (specifier === './fallingRain.js' && about.parentURL?.endsWith('/raceLife.js')) {
                throw new TypeError('Failed to fetch dynamically imported module');
            }
            return next(specifier, about);
        },
    });
    const life = raceLifeOf();
    try {
        life.setWet(true);
        await life.rainReady;
    } finally {
        hooks.deregister();
    }
    assert.equal(life.rain, null);
    life.frame(1 / 60, raceContext(eye()));
    life.dispose();
});

await check('raceLife loads the rain at the first wet weather, once; a dry session and the rescue tier never do; rainReady settles', async () => {
    const life = raceLifeOf();
    life.setWet(false);
    assert.equal(life.rain, null);
    assert.equal(life.rainReady, null, 'dry: nothing fetched');
    life.setWet(true);
    const ready = life.rainReady;
    assert.ok(ready instanceof Promise);
    life.setWet(false);
    life.setWet(true);
    assert.equal(life.rainReady, ready, 'once');
    await ready;
    assert.equal(life.rain.mesh.name, 'falling-rain');
    life.dispose();
    assert.equal(life.rain, null);

    for (const rescue of [{ quality: { shadows: 'off' } }, { renderTier: 'R' }]) {
        const plainLife = raceLifeOf(rescue);
        plainLife.setWet(true);
        assert.equal(plainLife.rainReady, null, 'the rescue tier fetches none');
        plainLife.dispose();
    }

    const gone = raceLifeOf();
    gone.setWet(true);
    gone.dispose();
    await gone.rainReady;
    assert.equal(gone.rain, null, 'disposed before the chunk came: none is built');

    const off = createRaceLife({ scene: new THREE.Scene(), visualsV2: false });
    off.setWet(true);
    assert.equal(off.rain ?? null, null, 'nothing without visualsV2');
});

await check('raceLife feeds it on live, grid and replay frames, and hides it when dry, under „Без мигащи ефекти" and with reduced motion', async () => {
    const life = raceLifeOf();
    life.setWet(true);
    await life.rainReady;
    const camera = eye();
    const { mesh, state } = life.rain;
    const car = { x: 0, z: 0, vForward: 50, throttle: 1, brake: 0, lastProgress: 0.2 };
    let serial = 1;
    const frames = {
        live: (ctx) => life.frame(1 / 60, ctx),
        grid: (ctx) => life.gridFrame(1 / 60, ctx),
        replay: (ctx) => {
            car.z -= 50 / 60;
            life.replayFrame(1 / 60, car, ctx);
        },
    };
    for (const [name, frame] of Object.entries(frames)) {
        serial++;
        const run = (overrides = {}) => {
            for (let i = 0; i < 5; i++) {
                camera.position.z -= 50 / 60;
                frame(raceContext(camera, { cutSerial: serial, ...overrides }));
            }
        };
        run();
        assert.ok(mesh.visible && camera.children.includes(mesh), `${name}: it rains`);
        assert.ok(state[1] > 3, `${name}: the drops have come ${state[1].toFixed(1)} m`);
        run({ reducedMotion: true });
        assert.equal(mesh.visible, false, `${name}: reduced motion`);
        run();
        assert.equal(mesh.visible, true);
        life.setFlickerSafe(true);
        run();
        assert.equal(mesh.visible, false, `${name}: no flashing effects`);
        life.setFlickerSafe(false);
        life.setWet(false);
        run({ wet: false });
        assert.equal(mesh.visible, false, `${name}: dry`);
        life.setWet(true);
    }
    // How a lab run, or anyone, can tell that the rain is there: by its name, from the camera or the scene it hangs in.
    const scene = new THREE.Scene();
    scene.add(camera);
    assert.equal(scene.getObjectByName('falling-rain'), mesh);
    life.dispose();
    assert.equal(scene.getObjectByName('falling-rain'), undefined);
});

// ── Cost ─────────────────────────────────────────────────────────────────
/** Monaco's lap past the camera, its tunnel included; leak: also keeps one object a call. */
function probeFrame(leak) {
    const { sim } = lapOf('monaco');
    const { track } = sim;
    const rain = createFallingRain({ track, circuit: circuitFor('monaco'), lowPower: false, quality: { shadows: 'high' } });
    const camera = eye();
    const ctx = context(camera);
    const car = { x: 0, z: 0, vForward: 0 };
    const kept = new Array(64).fill(null);
    return (i) => {
        const row = (i >> 2) % track.count;
        const next = (row + 1) % track.count;
        const t = (i & 3) / 4;
        camera.position.x = track.xs[row] + (track.xs[next] - track.xs[row]) * t;
        camera.position.y = track.ys[row] + 1;
        camera.position.z = track.zs[row] + (track.zs[next] - track.zs[row]) * t;
        car.x = camera.position.x;
        car.z = camera.position.z;
        car.vForward = 60.5;
        ctx.onboard = (i & 1023) < 500;
        ctx.cutSerial = i >> 9;
        rain.state[0] = 1 / 60 + 1e-5 * (i & 7);
        rain.update(ctx, true, (i & 2047) < 1500 ? car : null);
        rain.mesh.onBeforeRender(PROBE_RENDERER);
        if (leak) kept[i & 63] = { i };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    // An empty frame reads what the measuring itself leaves.
    const empty = probeAllocations(self, 'empty');
    const clean = probeAllocations(self, 'clean', { atMost: empty + 0.1 });
    const leak = probeAllocations(self, 'leak');
    await check(`update() allocates nothing (${clean.toFixed(2)} B a frame against an empty frame's ${empty.toFixed(2)}; the leak control sees ${leak.toFixed(0)}) and takes under 0.1 ms`, () => {
        assert.ok(leak - empty >= 24, 'the probe sees one small object a call');
        assert.ok(clean - empty < 0.2, `${clean - empty} B a frame`);
        const frame = probeFrame(false);
        let best = Infinity;
        for (let round = 0; round < 30; round++) {
            const start = performance.now();
            for (let i = 0; i < 200; i++) frame(round * 200 + i);
            best = Math.min(best, (performance.now() - start) / 200);
        }
        console.log(`  ${(best * 1000).toFixed(1)} µs a frame for ${STREAKS} streaks`);
        assert.ok(best < 0.1, `${best} ms a frame`);
    });
}

console.log(`СЕЛФТЕСТ ОК: falling rain, ${checks} checks.`);
