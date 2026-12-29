/**
 * Step 7 W7, the car's contact with the road, its brake glow and its exhaust
 * flame (carEffects.js; behind visualsV2 and never on R, but for the flame):
 *   - the contact shadow, computed from what is drawn into its texture, its
 *     quad's height and its density: at most 0.60 of the road's brightness
 *     under a rear tyre and 0.80 half a tyre back, 0.70 and 0.85 on a kerb,
 *     by day and night, on phones (blended after the tone curve) and under the
 *     composer (before it); the quad under the lowest bodywork on the road and
 *     over the highest crest on a kerb, eased; at least 40 % of it however far
 *     the body lifts; four lamps' shadows at night; with the flag off, on R and
 *     under a phone's rivals the drawing, the density and the height of before;
 *     given the track, the quad on the road as drawn, over crests, dips and
 *     banked bends where the car's own plane leaves it;
 *   - no brake ring and no hub glow with the flag, all twelve as before without
 *     it and on R; and why nothing is lost: every wheel of the car file is one
 *     closed solid round its two rings;
 *   - no exhaust flame at an automatic downshift at 10,000 rpm, flag or not;
 *   - no exhaust flame and no light of it with „Без мигащи ефекти“, at a lift or a downshift;
 *   - no allocation a frame with the flag, on the flat, on a kerb or following the road.
 *
 * Step 7 W1.8, the phone car (carEffects.js, carPaint.js):
 *   - rivalBlobs (cars-05): every phone rival gets ONE plain contact blob
 *     under rig.root; all of them share one geometry and one 'car-blob'
 *     material built exactly as the player's (same program-relevant fields),
 *     day / night density as carEffects, no InstancedMesh / BatchedMesh, no
 *     shadow, and rig.dispose frees them without touching the player's blob;
 *   - grass dirt (cars-15): a lower gain, a cap grass alone cannot pass,
 *     dirt from gravel above the cap neither grows nor drops on grass, the
 *     asphalt still cleans, gravel still reaches 1, and the grass colour is
 *     a paler, desaturated dust (constants and JS only: the dirt GLSL is the
 *     same on every tier);
 *   - phone paint (cars-10): lowPower paint carries PHONE_SPECULAR
 *     (0.5–0.6), desktop 1, and three r180 treats specularIntensity as a
 *     uniform (no define reads it);
 *   - carEffects.update allocates nothing per frame held on grass (at the
 *     cap) or asphalt, and at most one boxed double while the dirt moves;
 *   - GPU: the rivals' blobs (day and night) draw with the player's blob
 *     program (no new program), darken the road under the car, and the
 *     phone paint at PHONE_SPECULAR draws with the program of the paint at 1
 *     while its highlight is dimmer.
 *
 *   node scripts/game/car-effects-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { CAPTURE_CHASE, CHASE_TUNING } from '../../resources/js/game/camera.js';
import { attachCarTemplate, buildCar, updateCarRig } from '../../resources/js/game/car.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import {
    BLOB_OPACITY_DAY, BLOB_OPACITY_NIGHT, DIRT_CAP, DIRT_COLORS, DIRT_GAIN, createCarEffects, rivalBlobs,
} from '../../resources/js/game/carEffects.js';
import { PHONE_SPECULAR, createPaintMaterial } from '../../resources/js/game/carPaint.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { SHIFT_RPM } from '../../resources/js/game/drivetrain.js';
import { KERB_PROFILE, buildTrackMeshes } from '../../resources/js/game/mesh.js';
import { bankAt, prepareTrack, projectOnTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
};

/** The pre-W1.8 grass dirt colour (linear), the khaki wash of cars-15. */
const OLD_GRASS_DIRT = new THREE.Color(0.3, 0.32, 0.18);

/** The fields of a MeshBasicMaterial that feed three's program key or its render state. */
const BLOB_FIELDS = [
    'type', 'name', 'transparent', 'depthWrite', 'depthTest', 'blending', 'side', 'fog', 'toneMapped', 'alphaTest',
    'vertexColors', 'premultipliedAlpha', 'alphaToCoverage', 'dithering', 'polygonOffset', 'polygonOffsetFactor',
    'polygonOffsetUnits', 'forceSinglePass', 'colorWrite', 'wireframe',
];

const STRAIGHT = { vForward: 30 };
const PEDALS = { brake: 0, throttle: 1 };

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]), { frames: 20000 });
    process.exit(0);
}

/**
 * A phone player rig with carEffects and a spy on setDirt (the amount and
 * colour it last received).
 *
 * @returns {{rig: object, effects: object, seen: {amount: number, color: THREE.Color}}}
 */
function phonePlayer() {
    const rig = buildCar();
    const seen = { amount: 0, color: new THREE.Color() };
    const setDirt = rig.setDirt;
    rig.setDirt = (amount, color = null) => {
        seen.amount = amount;
        if (color) {
            seen.color.copy(color);
        }
        setDirt(amount, color);
    };
    const effects = createCarEffects(rig, { lowPower: true });
    return { rig, effects, seen };
}

/**
 * @param {object} effects
 * @param {number} seconds
 * @param {string|null} surface
 * @param {number} [speed]
 */
function drive(effects, seconds, surface, speed = 30) {
    const dt = 1 / 60;
    const state = { vForward: speed };
    for (let t = 0; t < seconds - 1e-9; t += dt) {
        effects.update(dt, state, PEDALS, null, surface);
    }
}

/**
 * The probe frame through carEffects.update (no setDirt spy):
 *   'held'   on grass, held at the cap with the grass colour reached;
 *   'clean'  on asphalt at speed, clean;
 *   'moving' alternating 6 s of grass and 6 s of asphalt (the amount moves
 *            most frames: the uDirt store boxes one double, as before W1.8);
 *   'v2'     'clean' with visualsV2: on and off a kerb every 2 s (W7);
 *   'road'   'v2' given the track, the car driving a lap of it (W7);
 *   'leak'   'held' plus one small object per call (the control).
 *
 * @param {string} mode
 * @returns {(n: number) => void}
 */
function probeFrame(mode) {
    const rig = buildCar();
    const track = mode === 'road' ? trackOf('red_bull_ring') : undefined;
    const effects = createCarEffects(rig, { lowPower: true, visualsV2: mode === 'v2' || mode === 'road', track });
    const kept = new Array(64).fill(null);
    const dt = 1 / 60;
    if (mode === 'road') {
        const sim = { offSurface: null, onKerb: false, trackIndexHint: 0 };
        const { root } = rig;
        drive(effects, 1, sim);
        return (n) => {
            const row = n % track.count;
            sim.onKerb = n % 240 < 120;
            sim.trackIndexHint = row;
            root.position.set(track.xs[row] + 0.3, track.ys[row], track.zs[row] - 0.2);
            effects.update(dt, STRAIGHT, PEDALS, null, sim);
        };
    }
    if (mode === 'v2') {
        // The sim as Game passes it: the surface off the road and the kerb flag.
        const sim = { offSurface: null, onKerb: false };
        drive(effects, 60, null);
        return (n) => {
            sim.onKerb = n % 240 < 120;
            effects.update(dt, STRAIGHT, PEDALS, null, sim);
        };
    }
    const settle = mode === 'clean' ? null : 'grass';
    // 60 s: past the cap and until the colour lerp lands exactly on the grass dust.
    drive(effects, 60, settle);
    return (n) => {
        const surface = mode === 'moving' ? (n % 720 < 360 ? 'grass' : null) : settle;
        effects.update(dt, STRAIGHT, PEDALS, null, surface);
        if (mode === 'leak') {
            kept[n & 63] = { n };
        }
    };
}

/** A circuit's track as Game prepares it. */
function trackOf(slug) {
    return prepareTrack(JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8')), circuitFor(slug));
}

/**
 * HSL of a linear colour.
 *
 * @param {THREE.Color} color
 * @returns {{h: number, s: number, l: number}}
 */
function hsl(color) {
    const out = { h: 0, s: 0, l: 0 };
    return color.getHSL(out, THREE.LinearSRGBColorSpace);
}

// ── Rival blobs (cars-05) ──────────────────────────────────────────────────
check('rivalBlobs: one plain blob per rival under rig.root, sharing one geometry and one material', () => {
    const add = rivalBlobs(false);
    const rigs = Array.from({ length: 5 }, () => buildCar());
    for (const rig of rigs) {
        add(rig);
    }
    const blobs = rigs.map((rig) => rig.root.children.filter((child) => child.name === 'car-blob'));
    for (const [i, list] of blobs.entries()) {
        assert.equal(list.length, 1, `rival ${i} has ${list.length} blobs`);
        const blob = list[0];
        assert.equal(blob.parent, rigs[i].root, 'the blob hangs on rig.root (it does not tilt with the body)');
        assert.ok(blob.isMesh && !blob.isInstancedMesh && !blob.isBatchedMesh, 'a plain Mesh: no USE_INSTANCING / USE_BATCHING variant');
        assert.equal(blob.castShadow, false);
        assert.equal(blob.receiveShadow, false);
        assert.equal(blob.renderOrder, 1);
        assert.ok(Math.abs(blob.position.y - 0.012) < 1e-9, `blob height ${blob.position.y}`);
    }
    const geometries = new Set(blobs.map((list) => list[0].geometry));
    const materials = new Set(blobs.map((list) => list[0].material));
    assert.equal(geometries.size, 1, 'one geometry for every rival');
    assert.equal(materials.size, 1, 'one material for every rival');
});

check('rivalBlobs: the material is the player\'s blob in every program-relevant field; day / night density', () => {
    const { rig: player } = phonePlayer();
    const playerBlob = player.root.children.find((child) => child.name === 'car-blob');
    assert.ok(playerBlob, 'the phone player has its blob');
    for (const night of [false, true]) {
        const rig = buildCar();
        rivalBlobs(night)(rig);
        const material = rig.root.children.find((child) => child.name === 'car-blob').material;
        for (const field of BLOB_FIELDS) {
            assert.equal(material[field], playerBlob.material[field], `${field}: ${material[field]} vs the player's ${playerBlob.material[field]}`);
        }
        assert.equal(material.customProgramCacheKey(), playerBlob.material.customProgramCacheKey());
        assert.equal(Boolean(material.map), Boolean(playerBlob.material.map), 'map (USE_MAP) as the player\'s');
        assert.ok(material.color.equals(playerBlob.material.color), 'black');
        assert.equal(material.opacity, night ? BLOB_OPACITY_NIGHT : BLOB_OPACITY_DAY.lowPower);
        assert.notEqual(material, playerBlob.material, 'its own instance: the player\'s opacity fades with its body lift');
    }
});

check('rivalBlobs: rig.dispose frees the rivals\' pair and leaves the player\'s blob alone', () => {
    const { rig: player } = phonePlayer();
    const playerBlob = player.root.children.find((child) => child.name === 'car-blob');
    let playerDisposed = 0;
    playerBlob.material.addEventListener('dispose', () => playerDisposed++);
    playerBlob.geometry.addEventListener('dispose', () => playerDisposed++);
    const add = rivalBlobs(false);
    const rigs = Array.from({ length: 3 }, () => buildCar());
    rigs.forEach(add);
    const shared = rigs[0].root.children.find((child) => child.name === 'car-blob');
    let sharedDisposed = 0;
    shared.material.addEventListener('dispose', () => sharedDisposed++);
    for (const rig of rigs) {
        rig.dispose();
    }
    assert.ok(sharedDisposed >= 1, 'the shared blob material is freed with the rivals');
    assert.equal(playerDisposed, 0, 'the player\'s blob is untouched');
});

// ── Grass dirt (cars-15) ───────────────────────────────────────────────────
check('grass dirt: a lower gain (0.1/s) and a cap of 0.5 that grass alone cannot pass', () => {
    assert.ok(DIRT_GAIN.grass <= 0.1 + 1e-12, `grass gain ${DIRT_GAIN.grass}`);
    assert.ok(DIRT_CAP.grass >= 0.4 && DIRT_CAP.grass <= 0.6, `grass cap ${DIRT_CAP.grass}`);
    const { effects, seen } = phonePlayer();
    drive(effects, 3, 'grass');
    assert.ok(Math.abs(effects.dirt() - 3 * DIRT_GAIN.grass) < 1e-6, `3 s on grass: ${effects.dirt()}`);
    assert.equal(seen.amount, effects.dirt(), 'the rig gets the same amount');
    drive(effects, 20, 'grass');
    assert.equal(effects.dirt(), DIRT_CAP.grass, `20 s on grass: ${effects.dirt()}`);
    assert.equal(seen.amount, DIRT_CAP.grass);
});

check('grass dirt: dirt above the cap (gravel) neither grows nor drops on grass; asphalt cleans; gravel still reaches 1', () => {
    const { effects } = phonePlayer();
    drive(effects, 3.2, 'gravel');
    const fromGravel = effects.dirt();
    assert.ok(Math.abs(fromGravel - 0.8) < 1e-6, `3.2 s of gravel: ${fromGravel}`);
    drive(effects, 5, 'grass');
    assert.equal(effects.dirt(), fromGravel, `5 s of grass after gravel: ${effects.dirt()}`);
    drive(effects, 2, null);
    // Asphalt at speed: the idle film (0.003/s) against the cleaning (0.12/s).
    assert.ok(Math.abs(effects.dirt() - (fromGravel - 2 * (0.12 - 0.003))) < 1e-6, `2 s of asphalt at 30 m/s: ${effects.dirt()}`);
    drive(effects, 10, 'gravel');
    assert.equal(effects.dirt(), 1, 'gravel is uncapped');
});

check('grass dirt colour: paler and at most half as saturated as the old khaki, still green-grey', () => {
    const now = hsl(DIRT_COLORS.grass);
    const old = hsl(OLD_GRASS_DIRT);
    assert.ok(now.s <= old.s / 2, `saturation ${now.s.toFixed(3)} vs ${old.s.toFixed(3)}`);
    assert.ok(now.l >= old.l, `lightness ${now.l.toFixed(3)} vs ${old.l.toFixed(3)}`);
    const { r, g, b } = DIRT_COLORS.grass;
    assert.ok(g >= r && g > b, `green-grey (${r}, ${g}, ${b})`);
    const { effects, seen } = phonePlayer();
    drive(effects, 10, 'grass');
    assert.ok(seen.color.equals(DIRT_COLORS.grass) || seen.color.clone().sub(DIRT_COLORS.grass).getHSL({ h: 0, s: 0, l: 0 }).l < 1e-3,
        `10 s on grass ends on the grass colour (${seen.color.getHexString()})`);
});

check('dirt GLSL: the patch carries no new constant (cap and colours are JS and uniforms only)', () => {
    const source = readFileSync(new URL('../../resources/js/game/carEffects.js', import.meta.url), 'utf8');
    const start = source.indexOf('function installDirtPatch');
    const end = source.indexOf('rig.dirtUniforms = uniforms;', start);
    assert.ok(start > 0 && end > start, 'installDirtPatch found');
    const glsl = source.slice(start, end);
    assert.match(glsl, /carDirt = uDirt \* smoothstep\(0\.35, 0\.8, h \* 0\.7 \+ n \* 0\.5\);/, 'the mask is the pre-W1.8 one');
    assert.doesNotMatch(glsl, /DIRT_CAP|uDirtCap|isRescueTier|lowPower/, 'no tier branch, no cap uniform');
});

// ── Phone paint (cars-10) ──────────────────────────────────────────────────
check('phone paint: specularIntensity PHONE_SPECULAR (0.5–0.6) on lowPower, 1 on desktop; same program key', () => {
    assert.ok(PHONE_SPECULAR >= 0.5 && PHONE_SPECULAR <= 0.6, `PHONE_SPECULAR ${PHONE_SPECULAR}`);
    const template = { padok: PADOK_CAR_CONTRACT, atlas: null };
    const phone = createPaintMaterial(template, { paletteKey: 'padok', lowPower: true });
    const desktop = createPaintMaterial(template, { paletteKey: 'padok', lowPower: false });
    assert.equal(phone.specularIntensity, PHONE_SPECULAR);
    assert.equal(desktop.specularIntensity, 1);
    assert.equal(phone.clearcoat, 0, 'phones still compile no coat');
    const phoneAtOne = createPaintMaterial(template, { paletteKey: 'padok', lowPower: true });
    phoneAtOne.specularIntensity = 1;
    assert.equal(phone.customProgramCacheKey(), phoneAtOne.customProgramCacheKey(), 'the patch key does not see it');
});

check('three r180: specularIntensity is a uniform (no define or program parameter reads it)', () => {
    const three = new URL('../../node_modules/three/src/', import.meta.url);
    const programs = readFileSync(new URL('renderers/webgl/WebGLPrograms.js', three), 'utf8');
    assert.doesNotMatch(programs, /material\.specularIntensity\b(?!Map)/, 'WebGLPrograms reads only specularIntensityMap');
    const physical = readFileSync(new URL('renderers/shaders/ShaderLib/meshphysical.glsl.js', three), 'utf8');
    assert.match(physical, /#ifdef PHYSICAL\s+#define IOR\s+#define USE_SPECULAR/, 'USE_SPECULAR comes with PHYSICAL');
    const uniforms = readFileSync(new URL('renderers/webgl/WebGLMaterials.js', three), 'utf8');
    assert.match(uniforms, /uniforms\.specularIntensity\.value = material\.specularIntensity;/, 'refreshed as a uniform');
});

// ── W7: the exhaust flame ─────────────────────────────────────────────────
check('W7 flame gate: no exhaust flame at a downshift that lands at 10,000 rpm (0.82 of the shift point) nor anywhere under 0.84, visuals v2 on or off; above it the 8 % chance stands', () => {
    const brake = { brake: 1, throttle: 0 };
    const flames = (visualsV2, rpm) => {
        const rig = buildCar();
        const effects = createCarEffects(rig, { visualsV2, seed: 11 });
        const flame = rig.body.children.find((child) => child.name === 'exhaust-flame');
        let seen = 0;
        for (let i = 0; i < 1000; i++) {
            effects.update(1 / 60, STRAIGHT, brake, { gear: 5, rpm: 9000 }, null);
            effects.update(1 / 60, STRAIGHT, brake, { gear: 4, rpm }, null);
            seen += flame.visible ? 1 : 0;
            // It lasts 35 ms.
            effects.update(1 / 20, STRAIGHT, brake, { gear: 4, rpm }, null);
        }
        return seen;
    };
    for (const visualsV2 of [false, true]) {
        assert.equal(flames(visualsV2, 10000), 0, '10,000 rpm');
        assert.equal(flames(visualsV2, 0.8399 * SHIFT_RPM), 0, 'just under the gate');
        const above = flames(visualsV2, 0.86 * SHIFT_RPM);
        assert.ok(above > 50 && above < 115, `0.86 of the shift point: ${above} flames in 1000 downshifts`);
    }
});

check('„Без мигащи ефекти“ and reduced motion: neither a lift nor a downshift shows the exhaust flame or its light; without them both do', () => {
    const lit = (event, view) => {
        const rig = buildCar();
        const effects = createCarEffects(rig, { isPlayer: true, seed: 5 });
        const flame = rig.body.children.find((child) => child.name === 'exhaust-flame');
        const lamp = rig.body.children.find((child) => child.isPointLight);
        let frames = 0;
        for (let n = 0; n < 1000; n++) {
            if (event === 'lift') {
                effects.pops([0.05, 0.15, 0.25]);
            }
            for (let f = 0; f < 24; f++) {
                const gear = event === 'downshift' && f > 0 ? 4 : 5;
                effects.update(1 / 60, STRAIGHT, { brake: 0, throttle: 0 }, { gear, rpm: SHIFT_RPM * 0.9 }, null, view);
                frames += flame.visible || lamp.intensity > 0 ? 1 : 0;
            }
        }
        return frames;
    };
    for (const event of ['lift', 'downshift']) {
        assert.ok(lit(event, { cameraMode: 'chase', flickerSafe: false }) > 40, `${event}: lights without the switch`);
        assert.equal(lit(event, { cameraMode: 'chase', flickerSafe: true }), 0, `${event}: frames with a flame under the switch`);
    }
    const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');
    const calls = game.match(/(?:carEffects|opp\.effects)\?\.update\(dt,[^{]*\{[^}]*\}/g) ?? [];
    assert.equal(calls.length, 3, 'the player, the rivals and the replay');
    assert.ok(calls.every((call) => call.includes('flickerSafe: this.flickerSafe,')), 'Game.js hands the switch to every car');
});

// ── W7: the contact shadow ────────────────────────────────────────────────

/**
 * Runs `build` with a canvas that records the ellipses drawn into it (centre, radii in px, gradient stops).
 *
 * @template T
 * @param {() => T} build
 * @returns {T}
 */
function withRecordingCanvas(build) {
    const createElement = () => {
        const canvas = { width: 0, height: 0, ellipses: [] };
        let transform = { x: 0, y: 0, sx: 1, sy: 1 };
        const context = {
            save() {},
            restore() { transform = { x: 0, y: 0, sx: 1, sy: 1 }; },
            translate(x, y) { transform.x = x; transform.y = y; },
            scale(sx, sy) { transform.sx = sx; transform.sy = sy; },
            createRadialGradient: () => {
                const stops = [];
                return { stops, addColorStop: (at, css) => stops.push([at, Number(/([\d.e-]+)\)$/.exec(css)[1])]) };
            },
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            beginPath() {}, arc() {}, fillRect() {}, putImageData() {},
            fill() { canvas.ellipses.push({ ...transform, stops: this.fillStyle.stops }); },
        };
        canvas.getContext = () => context;
        return canvas;
    };
    globalThis.document = { createElement };
    try {
        return build();
    } finally {
        delete globalThis.document;
    }
}

/** The contact shadow's drawing in metres on the road: [x, z, rx, rz, alpha, the 0.7 stop]. */
function drawing(blob) {
    const { image } = blob.material.map;
    const { width, height } = blob.geometry.parameters;
    return image.ellipses.map(({ x, y, sx, sy, stops }) => [
        (x / image.width - 0.5) * width, (y / image.height - 0.5) * height,
        (sx / image.width) * width, (sy / image.height) * height, stops[0][1], stops[1][0],
    ].map((value) => Number(value.toFixed(6))));
}

/** The share of the light the shadow takes at a point of its quad (rig root frame), before its density. */
function alphaAt(blob, ellipses, x, z) {
    const { width, height } = blob.geometry.parameters;
    if (Math.abs(x) > width / 2 || Math.abs(z) > height / 2) {
        return 0;
    }
    let left = 1;
    for (const [cx, cz, rx, rz, alpha, mid] of ellipses) {
        const t = Math.hypot((x - cx) / rx, (z - cz) / rz);
        left *= 1 - alpha * (t >= 1 ? 0 : t < mid ? 1 - (0.3 * t) / mid : (0.7 * (1 - t)) / (1 - mid));
    }
    return 1 - left;
}

const toLinear = (value) => new THREE.Color().setRGB(value / 255, 0, 0, THREE.SRGBColorSpace).r;
const toScreen = (value) => 255 * new THREE.Color(value, 0, 0).convertLinearToSRGB().r;

/**
 * The road's screen brightness left by a shadow of this alpha. Phones blend on the canvas, after the tone curve; under the
 * composer the scene is linear and the curve (three r180 NeutralToneMapping, below its shoulder) comes after. The grade,
 * which lifts the darkest values a little, is left out.
 *
 * @param {number} alpha
 * @param {boolean} composer
 * @param {number} road  Screen value beside the car
 */
function roadLeft(alpha, composer, road) {
    if (!composer) {
        return 1 - alpha;
    }
    const y = toLinear(road);
    const lit = (y < 0.04 ? Math.sqrt(y / 6.25) : y + 0.04) * (1 - alpha);
    return toScreen(lit < 0.08 ? 6.25 * lit * lit : lit - 0.04) / road;
}

/**
 * Brightness right under a rear tyre and half a tyre further back, as a share of the road's: the mean over bands of 12 % of
 * the measured tyre width on screen, the first and the fourth under the tyre's lowest visible edge (the visual audit's
 * contact.py). Each camera ray crosses the quad at its height before it meets the ground.
 */
function contactShares({ blob, rig, up, back, composer, road = 65 }) {
    const ellipses = drawing(blob);
    const { x, z, radius } = rig.axles.rear;
    const tyre = 0.8 * rig.tyreWidth.rear;
    const angle = Math.atan2(up, back);
    const at = (band) => {
        let sum = 0;
        let count = 0;
        for (let i = -4; i <= 4; i++) {
            for (const k of [1, 3, 5]) {
                const behind = radius * Math.tan(angle / 2) + ((band + k / 6) * 0.12 * tyre) / Math.sin(angle);
                sum += alphaAt(blob, ellipses, x + (i / 8) * tyre, z - behind - blob.position.y / Math.tan(angle));
                count++;
            }
        }
        return roadLeft((blob.material.opacity * sum) / count, composer, road);
    };
    return [at(0), at(3)];
}

const template = await loadShippedCarTemplate();

/**
 * The P26 with carEffects drawn on the recording canvas.
 *
 * @param {object} options  createCarEffects'
 */
function shadowed(options) {
    const rig = buildCar();
    attachCarTemplate(rig, template, { lowPower: options.lowPower === true });
    const effects = withRecordingCanvas(() => createCarEffects(rig, options));
    const blob = rig.root.children.find((child) => child.name === 'car-blob');
    return { rig, effects, blob, close: () => { effects.dispose(); rig.dispose(); } };
}

/** The blob of before W7: one ellipse under the car, a small spot at each tyre. */
function oldDrawing(rig) {
    const spots = [];
    for (const axle of ['front', 'rear']) {
        for (const side of [-1, 1]) {
            spots.push([side * rig.axles[axle].x, rig.axles[axle].z, 0.34, 0.42, 0.75, 0.6]);
        }
    }
    return [[0, -0.15, 0.95, 2.35, 0.55, 0.6], ...spots].map((row) => row.map((value) => Number(value.toFixed(6))));
}

const SIM = { offSurface: null, onKerb: false };
const KERBED = { offSurface: null, onKerb: true };
/** The chase from standstill to 85 m/s (camera.js: it trails 30 % of the speed over its damping) and the 6 m capture camera, behind the rear axle. */
const CAMERAS = [
    ...[0, 30, 60, 85].map((v) => ({ up: CHASE_TUNING.height, back: CHASE_TUNING.distance + (v * (1 - CHASE_TUNING.followLead)) / CHASE_TUNING.followDamping + template.axles.rear.z })),
    { up: CAPTURE_CHASE.height, back: CAPTURE_CHASE.distance + template.axles.rear.z },
];

check('W7 contact shadow (computed from its drawing, density and height): ≤ 0.60 of the road under a rear tyre and ≤ 0.80 half a tyre back, ≤ 0.70 and ≤ 0.85 on a kerb (to 60 m/s), day and night, phone and composer', () => {
    const table = [];
    for (const lowPower of [true, false]) {
        for (const night of [false, true]) {
            const car = shadowed({ lowPower, night, visualsV2: true });
            const road = night ? 31 : 65;
            drive(car.effects, 1, SIM);
            const flat = CAMERAS.map((camera) => contactShares({ ...car, ...camera, composer: !lowPower, road }));
            drive(car.effects, 1, KERBED);
            const kerb = CAMERAS.map((camera) => contactShares({ ...car, ...camera, composer: !lowPower, road }));
            const worst = (rows, i) => Math.max(...rows.map((row) => row[i]));
            const slow = kerb.filter((_, i) => i !== 3);
            table.push(`${lowPower ? 'phone' : 'desktop'} ${night ? 'night' : 'day'}: flat ${worst(flat, 0).toFixed(2)} / ${worst(flat, 1).toFixed(2)}, kerb ${worst(slow, 0).toFixed(2)} / ${worst(slow, 1).toFixed(2)}`);
            assert.ok(worst(flat, 0) <= 0.6 && worst(flat, 1) <= 0.8, table.at(-1));
            assert.ok(worst(slow, 0) <= 0.7 && worst(slow, 1) <= 0.85, table.at(-1));
            // No hard line where the quad ends.
            const ellipses = drawing(car.blob);
            const { width, height } = car.blob.geometry.parameters;
            for (let i = -50; i <= 50; i++) {
                assert.ok(0.6 * alphaAt(car.blob, ellipses, width / 2 - 1e-6, (i / 100) * height * 0.99) < 0.04, 'the side of the quad');
                assert.ok(0.6 * alphaAt(car.blob, ellipses, (i / 100) * width * 0.99, (Math.sign(i) || 1) * (height / 2 - 1e-6)) < 0.04, 'the ends of the quad');
            }
            car.close();
        }
    }
    // The shadow of before fails the same measure on the flat, and on a kerb it is under the kerb altogether.
    const old = shadowed({ lowPower: false });
    drive(old.effects, 1, SIM);
    const [under] = contactShares({ ...old, ...CAMERAS[0], composer: true });
    assert.ok(under > 0.7, `the old one: ${under.toFixed(2)}`);
    old.close();
    console.log(`  at the tyre / half a tyre back, worst camera: ${table.join('; ')}`);
});

check('W7 contact shadow, the quad\'s height: 2.5 cm over the car\'s plane on the road, under the lowest bodywork; on a kerb over the highest crest (7 cm) with the sim\'s and the replay\'s onKerb, eased (90 % in 0.2 s), and back; at least 40 % of it stays however far the body lifts; day and night take one density', () => {
    const { rig, effects, blob, close } = shadowed({ visualsV2: true });
    const step = (surface) => effects.update(1 / 60, STRAIGHT, PEDALS, null, surface);
    drive(effects, 1, SIM);
    assert.ok(Math.abs(blob.position.y - 0.025) < 1e-6, `on the road ${blob.position.y}`);
    const { width, height } = blob.geometry.parameters;
    for (const lod of ['lod0', 'lod1']) {
        let lowest = Infinity;
        for (const geometry of Object.values(template.geometries[lod])) {
            const position = geometry.getAttribute('position');
            for (let i = 0; i < position.count; i++) {
                if (Math.abs(position.getX(i)) < width / 2 && Math.abs(position.getZ(i)) < height / 2) {
                    lowest = Math.min(lowest, position.getY(i));
                }
            }
        }
        assert.ok(lowest > blob.position.y + 0.01, `${lod}: the lowest bodywork over the quad is at ${lowest}`);
    }
    let last = blob.position.y;
    for (let i = 0; i < 12; i++) {
        step(KERBED);
        assert.ok(blob.position.y > last && blob.position.y - last < 0.02, 'rises, no jump');
        last = blob.position.y;
    }
    assert.ok(last > 0.025 + 0.9 * (0.075 - 0.025), `after 0.2 s: ${last}`);
    drive(effects, 1, KERBED);
    assert.ok(blob.position.y > KERB_PROFILE.height + 0.004, `clear of the crests: ${blob.position.y} over ${KERB_PROFILE.height}`);
    drive(effects, 1, SIM);
    assert.ok(blob.position.y < 0.0251, `settled: ${blob.position.y}`);
    assert.equal(blob.renderOrder, 1);
    assert.ok(blob.material.polygonOffset && blob.material.polygonOffsetFactor === -2 && blob.material.depthWrite === false, 'as before: over the road, no depth of its own');
    assert.equal(blob.material.opacity, 0.6);
    rig.body.position.y = -0.005;
    step(SIM);
    assert.ok(Math.abs(blob.material.opacity - 0.94 * 0.6) < 1e-9, `body 5 mm low, as at speed: ${blob.material.opacity}`);
    rig.body.position.y = 0.05;
    step(SIM);
    assert.ok(Math.abs(blob.material.opacity - 0.4 * 0.6) < 1e-9, `body up 5 cm: ${blob.material.opacity}`);
    rig.body.position.y = -0.4;
    step(SIM);
    assert.ok(Math.abs(blob.material.opacity - 0.4 * 0.6) < 1e-9);
    close();
    const dark = shadowed({ visualsV2: true, night: true });
    drive(dark.effects, 0.1, SIM);
    assert.equal(dark.blob.material.opacity, 0.6);
    dark.close();
});

/**
 * The road as it is drawn: the triangles of the asphalt and the kerbs (mesh.js: they carry aLateral), filed by 4 m cells.
 *
 * @returns {(x: number, z: number, near: number) => number} Its height at (x, z), leaving out a bridge 1.5 m over `near`
 */
function drawnRoad(track, circuit) {
    const pixels = (...size) => ({ data: new Uint8ClampedArray(4 * size.at(-2) * size.at(-1)) });
    const own = { getImageData: pixels, createImageData: pixels };
    const context = new Proxy(own, { get: (target, key) => target[key] ?? (() => ({ width: 1, addColorStop() {} })) });
    globalThis.document = { createElement: () => ({ width: 300, height: 150, getContext: () => context }) };
    let group;
    try {
        group = buildTrackMeshes(track, circuit, { lowPower: false, visualsV2: true });
    } finally {
        delete globalThis.document;
    }
    group.updateMatrixWorld(true);
    const cells = new Map();
    const cellOf = (x, z) => Math.floor(x / 4) * 100003 + Math.floor(z / 4);
    const point = new THREE.Vector3();
    for (const { geometry, matrixWorld } of group.children.filter((child) => child.isMesh && child.geometry.attributes.aLateral)) {
        const { position } = geometry.attributes;
        for (let i = 0; i < geometry.index.count; i += 3) {
            const corners = [0, 1, 2].flatMap((k) => point.fromBufferAttribute(position, geometry.index.getX(i + k)).applyMatrix4(matrixWorld).toArray());
            const [xs, zs] = [0, 2].map((axis) => [corners[axis], corners[axis + 3], corners[axis + 6]]);
            for (let x = Math.floor(Math.min(...xs) / 4) * 4; x <= Math.max(...xs); x += 4) {
                for (let z = Math.floor(Math.min(...zs) / 4) * 4; z <= Math.max(...zs); z += 4) {
                    cells.set(cellOf(x, z), [...(cells.get(cellOf(x, z)) ?? []), corners]);
                }
            }
        }
    }
    return (x, z, near) => {
        let highest = -Infinity;
        for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of cells.get(cellOf(x, z)) ?? []) {
            const area = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
            const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / area;
            const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / area;
            const y = u * ay + v * by + (1 - u - v) * cy;
            if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9 && y < near + 1.5) {
                highest = Math.max(highest, y);
            }
        }
        return highest;
    };
}

check('W7 contact shadow on the road: over a lap of Red Bull Ring (crests, dips) and of Zandvoort (banked bends) the road as drawn hides the shadow behind a rear tyre, or leaves it 12 cm in the air, in at most 3 % of the frames, and in half as many as in the car\'s own plane or fewer; from the first frame on the grid, before the sim knows its place; a car without the track keeps the plane', () => {
    const spot = {};
    const point = new THREE.Vector3();
    const dt = 1 / 30;
    for (const slug of ['red_bull_ring', 'zandvoort']) {
        const circuit = circuitFor(slug);
        const track = trackOf(slug);
        const road = drawnRoad(track, circuit);
        const cars = [track, undefined].map((own) => ({ ...shadowed({ visualsV2: true, track: own }), off: 0 }));
        let probes = 0;
        for (let frame = 0; 60 * dt * frame < track.length; frame++) {
            // 60 m/s, 3 m beside the middle, the car placed as sim.js and car.js place it.
            const row = Math.floor((60 * dt * frame) / track.spacing) % track.count;
            const along = (60 * dt * frame) % track.spacing;
            const x = track.xs[row] + track.tx[row] * along + track.nx[row] * 3;
            const z = track.zs[row] + track.tz[row] * along + track.nz[row] * 3;
            projectOnTrack(track, x, z, row, spot);
            const bank = bankAt(track, spot.index, spot.along);
            const surface = { height: spot.height - spot.lateral * bank, gradient: spot.gradient, bank };
            const state = { x, z, heading: Math.atan2(track.tx[row], track.tz[row]), vForward: 60, yawRate: 0, steer: 0, slip: 0 };
            for (const car of cars) {
                const { rig, effects, blob } = car;
                updateCarRig(rig, state, surface, frame === 0 ? 1 : dt);
                effects.update(frame === 0 ? 1 : dt, STRAIGHT, PEDALS, null, { ...SIM, trackIndexHint: frame === 0 ? null : spot.index });
                rig.root.updateMatrixWorld(true);
                for (const side of [rig.axles.rear.x, -rig.axles.rear.x]) {
                    // The quad lies in its own y = 0; past 9 mm its polygon offset no longer draws it over the road (review-car.md).
                    const over = [0.07, 0.2, 0.4].map((behind) => {
                        point.set(side, 0, rig.axles.rear.z - behind).applyMatrix4(blob.matrixWorld);
                        return point.y - road(point.x, point.z, point.y);
                    });
                    car.off += Math.min(...over) < -0.009 || Math.max(...over) > 0.12 ? 1 : 0;
                    if (frame === 0 && car === cars[0]) {
                        assert.ok(over.every((height) => Math.abs(height - 0.025) < 0.004), `${slug}, on the grid: ${over}`);
                    }
                }
            }
            probes += 2;
        }
        const [following, plane] = cars.map(({ off }) => off / probes);
        console.log(`  the shadow behind a rear tyre under the drawn road or 12 cm over it, a lap of ${slug}: ${(100 * following).toFixed(2)} % of the frames following the road, ${(100 * plane).toFixed(2)} % in the car's plane`);
        assert.ok(following <= 0.03 && following <= 0.5 * plane, `${slug}: ${following} and ${plane}`);
        const { rotation, position } = cars[1].blob;
        assert.ok(rotation.x === 0 && Math.abs(position.y - 0.025) < 1e-6, 'without the track: the car\'s plane');
        cars.forEach(({ close }) => close());
    }
});

check('W7 contact shadow at night: the car\'s outline four times, once per floodlight, round the four spots; by day one', () => {
    const outlines = (night) => {
        const car = shadowed({ visualsV2: true, night });
        const rows = drawing(car.blob);
        car.close();
        return { lamps: rows.filter(([, , , rz]) => rz > 1.5), spots: rows.filter(([, , , rz]) => rz < 1.5) };
    };
    const night = outlines(true);
    const day = outlines(false);
    assert.equal(night.lamps.length, 4);
    assert.deepEqual(new Set(night.lamps.map(([x, z]) => `${Math.sign(x)} ${Math.sign(z)}`)).size, 4, 'one to each quarter');
    assert.equal(day.lamps.length, 1);
    assert.deepEqual(night.spots, day.spots, 'the same four spots');
    assert.equal(night.spots.length, 4);
});

check('W7 contact shadow: with the flag off, on tier R and under a phone\'s rivals (by name) the drawing, the density, the fade and the height of before', () => {
    for (const [label, options] of [
        ['flag off, desktop', { lowPower: false }],
        ['flag off, phone', { lowPower: true }],
        ['flag off, night', { lowPower: false, night: true }],
        ['tier R', { visualsV2: true, renderTier: { tier: 'R' } }],
        ['the rescue look', { visualsV2: true, quality: { shadows: 'off' } }],
    ]) {
        const { rig, effects, blob, close } = shadowed(options);
        assert.deepEqual(drawing(blob), oldDrawing(rig), label);
        drive(effects, 1, KERBED);
        assert.equal(blob.position.y, 0.012, `${label}: never rises`);
        assert.equal(blob.material.opacity, options.night ? BLOB_OPACITY_NIGHT : options.lowPower ? BLOB_OPACITY_DAY.lowPower : BLOB_OPACITY_DAY.desktop, label);
        rig.body.position.y = 0.05;
        effects.update(1 / 60, STRAIGHT, PEDALS, null, SIM);
        assert.equal(blob.material.opacity, 0, `${label}: gone at 5 cm`);
        close();
    }
    for (const night of [false, true]) {
        const rig = buildCar();
        attachCarTemplate(rig, template, { lowPower: true });
        withRecordingCanvas(() => rivalBlobs(night)(rig));
        const blob = rig.root.children.find((child) => child.name === 'car-blob');
        assert.deepEqual(drawing(blob), oldDrawing(rig), 'a phone\'s rival');
        assert.equal(blob.position.y, 0.012);
        rig.dispose();
    }
});

// ── W7: the brake glow ────────────────────────────────────────────────────

check('W7 brake glow: with visuals v2 no brake ring and no hub glow is drawn, however hot the brakes; with the flag off and on R all twelve are, the glow 0.5 m wide, as before', () => {
    const hot = (options) => {
        const { rig, effects, close } = shadowed(options);
        for (let i = 0; i < 180; i++) {
            effects.update(1 / 60, STRAIGHT, { brake: 1, throttle: 0 }, null, SIM);
        }
        const glows = rig.wheels.flatMap((wheel) => wheel.steer.children.filter((child) => child.isSprite || child.material?.name === 'brake-glow'));
        const seen = {
            all: glows.length,
            drawn: glows.filter((object) => object.visible).length,
            widths: glows.filter((object) => object.isSprite).map((sprite) => sprite.scale.x),
        };
        close();
        return seen;
    };
    const widths = [0.5, 0.5, 0.5, 0.5];
    assert.deepEqual(hot({ visualsV2: true }), { all: 12, drawn: 0, widths });
    assert.deepEqual(hot({}), { all: 12, drawn: 12, widths }, 'the flag off');
    assert.deepEqual(hot({ visualsV2: true, renderTier: 'R' }), { all: 12, drawn: 12, widths }, 'tier R');
});

/** How many triangles of an indexed mesh a ray from `from` crosses (a point inside a closed solid: an odd number). */
function crossings(geometry, from, direction) {
    const position = geometry.getAttribute('position');
    const ray = new THREE.Ray(new THREE.Vector3(...from), new THREE.Vector3(...direction).normalize());
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const hit = new THREE.Vector3();
    let count = 0;
    for (let i = 0; i < geometry.index.count; i += 3) {
        corners.forEach((corner, k) => corner.fromBufferAttribute(position, geometry.index.getX(i + k)));
        count += ray.intersectTriangle(...corners, false, hit) ? 1 : 0;
    }
    return count;
}

check('W7 brake glow, why nothing is lost: every wheel of the car file (LOD0, LOD1) is one closed solid with both brake rings inside it, so no camera can see them; a car file with an open drum fails here and wants BRAKE_GLOW_V2', () => {
    const { rig, close } = shadowed({});
    for (const [lod, tyres] of Object.entries(template.geometries.tyres)) {
        for (const [i, key] of ['fl', 'fr', 'rl', 'rr'].entries()) {
            const geometry = tyres[key];
            const position = geometry.getAttribute('position');
            const name = (v) => [position.getX(v), position.getY(v), position.getZ(v)].map((value) => Math.round(value * 1e5)).join(' ');
            const edges = new Map();
            for (let t = 0; t < geometry.index.count; t += 3) {
                const corners = [0, 1, 2].map((k) => name(geometry.index.getX(t + k)));
                corners.forEach((corner, k) => {
                    const edge = [corner, corners[(k + 1) % 3]].sort().join('|');
                    edges.set(edge, (edges.get(edge) ?? 0) + 1);
                });
            }
            assert.ok([...edges.values()].every((sides) => sides === 2), `${lod} ${key}: an open or doubled edge`);
            const rings = rig.wheels[i].steer.children.filter((child) => child.material?.name === 'brake-glow');
            assert.equal(rings.length, 2);
            for (const ring of rings) {
                const { innerRadius, outerRadius } = ring.geometry.parameters;
                for (const radius of [innerRadius, outerRadius]) {
                    for (let a = 0; a < 8; a++) {
                        const point = [ring.position.x, radius * Math.cos((a * Math.PI) / 4), radius * Math.sin((a * Math.PI) / 4)];
                        assert.equal(crossings(geometry, point, [0.31, 0.83, 0.47]) % 2, 1, `${lod} ${key}: the ring at ${point.map((value) => value.toFixed(3))} is outside the wheel`);
                    }
                }
            }
        }
    }
    close();
});

// ── Per-frame allocation ───────────────────────────────────────────────────
check('carEffects.update allocates nothing per frame held on grass or asphalt, at most the boxed uDirt while dirt moves', () => {
    const self = fileURLToPath(import.meta.url);
    const held = probeAllocations(self, 'held', { atMost: 1 });
    const clean = probeAllocations(self, 'clean', { atMost: 1 });
    const moving = probeAllocations(self, 'moving', { atMost: 16.5 });
    const v2 = probeAllocations(self, 'v2', { atMost: 1 });
    const road = probeAllocations(self, 'road', { atMost: 1 });
    const leak = probeAllocations(self, 'leak');
    assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
    assert.ok(held < 1, `held at the grass cap: ${held.toFixed(2)} B/frame`);
    assert.ok(clean < 1, `clean on asphalt: ${clean.toFixed(2)} B/frame`);
    assert.ok(moving <= 16.5, `while the dirt moves: ${moving.toFixed(2)} B/frame (at most the one boxed uDirt)`);
    assert.ok(v2 < 1, `visuals v2, on and off a kerb: ${v2.toFixed(2)} B/frame`);
    assert.ok(road < 1, `visuals v2, following the road: ${road.toFixed(2)} B/frame`);
    console.log(`  allocation: held ${held.toFixed(2)}, clean ${clean.toFixed(2)}, moving ${moving.toFixed(2)}, v2 on and off a kerb ${v2.toFixed(2)}, following the road ${road.toFixed(2)}, leak control ${leak.toFixed(1)} B/frame`);
});

// ── GPU ────────────────────────────────────────────────────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { buildCar } from '/game/car.js';
import { PADOK_CAR_CONTRACT } from '/game/carContract.generated.js';
import { createCarEffects, rivalBlobs } from '/game/carEffects.js';
import { PHONE_SPECULAR, createPaintMaterial } from '/game/carPaint.js';

try {
    const size = 128;
    const renderer = new THREE.WebGLRenderer({ antialias: false });
    renderer.setSize(size, size, false);
    renderer.debug.checkShaderErrors = true;
    const gl = renderer.getContext();
    const target = new THREE.WebGLRenderTarget(size, size);
    const shot = (scene, camera) => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(size * size * 4);
        renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
        renderer.setRenderTarget(null);
        return pixels;
    };
    const luma = (pixels, x, y) => {
        const i = (y * size + x) * 4;
        return 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
    };

    // A grey road, the phone player's car with its effects, seen from above.
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x8899aa, 200, 900);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(2, 6, 3);
    scene.add(sun);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x9a9a9a, roughness: 0.9 }));
    scene.add(road);
    const player = buildCar();
    player.root.position.set(-12, 0, 0);
    scene.add(player.root);
    createCarEffects(player, { lowPower: true });
    const playerBlob = player.root.children.find((child) => child.name === 'car-blob');
    const camera = new THREE.OrthographicCamera(-20, 20, 20, -20, 1, 100);
    camera.position.set(0, 50, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);

    renderer.compile(scene, camera);
    shot(scene, camera);
    const before = renderer.info.programs.length;
    const playerProgram = renderer.properties.get(playerBlob.material).currentProgram;

    // Five day rivals and one night rival: bare rigs (root + axles), so only their blobs draw.
    const day = rivalBlobs(false);
    const night = rivalBlobs(true);
    const rivals = [];
    for (let i = 0; i < 6; i++) {
        const rig = { root: new THREE.Group(), axles: player.axles };
        rig.root.position.set(-6 + (i % 3) * 7, 0, i < 3 ? -8 : 8);
        (i === 5 ? night : day)(rig);
        scene.add(rig.root);
        rivals.push(rig);
    }
    const pixels = shot(scene, camera);
    const after = renderer.info.programs.length;
    const dayMaterial = rivals[0].root.children[0].material;
    const nightMaterial = rivals[5].root.children[0].material;
    record('the rivals\\' blobs (day and night) add no program', after === before, before + ' → ' + after + ' programs');
    record('they draw with the player\\'s blob program', playerProgram
        && renderer.properties.get(dayMaterial).currentProgram === playerProgram
        && renderer.properties.get(nightMaterial).currentProgram === playerProgram
        && gl.getProgramParameter(playerProgram.program, gl.LINK_STATUS));
    // Under rival 0 (world -6, -8) vs bare road beside it (world -6, -14): the ortho camera maps 40 m to
    // 128 px, screen right = +x, screen up = -z, and the read-back's row 0 is the bottom (z = +20).
    const px = (x) => Math.round((x + 20) / 40 * (size - 1));
    const py = (z) => Math.round((20 - z) / 40 * (size - 1));
    const under = luma(pixels, px(-6), py(-8));
    const bare = luma(pixels, px(-6), py(-14));
    record('a rival\\'s blob darkens the road under it', under < bare * 0.75, 'under ' + under.toFixed(1) + ' vs road ' + bare.toFixed(1));
    const underNight = luma(pixels, px(8), py(8));
    record('the night blob is lighter than the day blob', underNight > under, 'night ' + underNight.toFixed(1) + ' vs day ' + under.toFixed(1));

    // The phone paint: PHONE_SPECULAR and 1 share one program; the highlight is dimmer at PHONE_SPECULAR.
    const template = { padok: PADOK_CAR_CONTRACT, atlas: null };
    const padokAttribute = (geometry, a) => {
        const values = new Float32Array(geometry.getAttribute('position').count * 4);
        for (let i = 0; i < values.length; i += 4) {
            values[i] = 1;
            values[i + 3] = a / 8;
        }
        geometry.setAttribute('aPadok', new THREE.BufferAttribute(values, 4));
        return geometry;
    };
    const paintScene = new THREE.Scene();
    paintScene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 0.6));
    const grazing = new THREE.DirectionalLight(0xffffff, 3);
    grazing.position.set(0, 1.2, -6);
    paintScene.add(grazing);
    const phonePaint = createPaintMaterial(template, { paletteKey: 'padok', lowPower: true });
    const fullPaint = createPaintMaterial(template, { paletteKey: 'padok', lowPower: true });
    fullPaint.specularIntensity = 1;
    const panel = (material, x) => {
        const mesh = new THREE.Mesh(padokAttribute(new THREE.BoxGeometry(1.6, 0.2, 2.4), PADOK_CAR_CONTRACT.regions.ids.crown), material);
        mesh.position.set(x, 0, 0);
        paintScene.add(mesh);
        return mesh;
    };
    panel(phonePaint, -1);
    panel(fullPaint, 1);
    const paintCamera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    paintCamera.position.set(0, 1.4, 5.5);
    paintCamera.lookAt(0, 0, 0);
    const paintPixels = shot(paintScene, paintCamera);
    const phoneProgram = renderer.properties.get(phonePaint).currentProgram;
    record('phone paint at PHONE_SPECULAR shares the program of the paint at 1', phoneProgram
        && phoneProgram === renderer.properties.get(fullPaint).currentProgram
        && gl.getProgramParameter(phoneProgram.program, gl.LINK_STATUS), 'specularIntensity ' + PHONE_SPECULAR);
    let left = 0;
    let right = 0;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size / 2; x++) {
            left += luma(paintPixels, x, y);
            right += luma(paintPixels, size - 1 - x, y);
        }
    }
    record('the phone panel\\'s sheen is dimmer', left < right * 0.98, 'mean luma ' + (left / (size * size / 2)).toFixed(2) + ' vs ' + (right / (size * size / 2)).toFixed(2));
    record('no WebGL error', gl.getError() === gl.NO_ERROR, renderer.info.programs.length + ' programs');
    target.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'car effects (W1.8, W7)', module: GPU_MODULE, minChecks: 7 });
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`СЕЛФТЕСТ ОК: car effects (W1.8, W7), ${checks} checks.`);
