/**
 * The player's mirrors (step 7 W7, item 7): carMirrors.js on the shipped „Падок
 * P26", in Node. A painted picture of a rear view, never a live mirror.
 *
 * - The swap: attachMirrors changes nothing and warms nothing up, the first step
 *   puts the picture on the mesh and leaves rig.carMaterials.glass and the rescue
 *   entries as they were; a rig without the glass is left alone; through
 *   carFinish.js's own hooks too, and not on tier R.
 * - 0 new programs: three's own program key (WebGLPrograms, three r180) of the
 *   picture equals the contact shadow's on every tier, direct and composer, day,
 *   night and with shadows off; an opaque or fogless twin would differ.
 * - The quads: under the housing's raised frame, over its face, turned to the
 *   driver, each layer in front of the one before it; the car file's own mesh is
 *   not touched.
 * - The picture: sky over a tree line over the verge over the road, the car's own
 *   wing edge and tyre at the inboard end of both glasses; opaque where it has to
 *   be; on every circuit, dry or wet, no texel so bright that it could flash and
 *   none the flash meter would count as saturated red.
 * - On screen (computed: Khronos Neutral and sRGB, no grade): on a phone the glass
 *   is 0.35–0.90 as bright as what stands round it in 15 of the lab's 16 frames.
 * - The slide: at most 5 % of the glass a frame at 30, 60 and 120 fps and over a
 *   teleport, at most 12 % in all, to the driver's left in a left-hander on both
 *   glasses (the front wheels at low speed, the yaw at high speed), back on a
 *   straight; the car's own parts never move.
 * - The tunnel: dimmer over at least 0.3 s at every frame rate (Game's own ease),
 *   and back.
 * - Rivals: through the real cockpit camera (camera.js) a car 15 m behind is over
 *   6 px wide on a desktop and 3 px on a phone; nearer is larger; the three
 *   nearest of five; none beyond 60 m, ahead, alongside or hidden; nothing pops
 *   when one comes into range or a fourth overtakes the third; never outside the
 *   glass; dark, with no lamp.
 * - Painted once for the light: a drive, rivals, a tunnel, another view or a new
 *   race paint nothing again, the rain once when it has settled; a second Game
 *   paints its own.
 * - Tier R keeps today's glass, there and back; setEnvironment never reaches the
 *   picture; the quads, the material and the texture are where Game.dispose looks.
 * - No allocation per frame (a TurboFan probe with a leak control).
 *
 *   node scripts/game/car-mirrors-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { createLightingSnapshot } from '../../resources/js/game/atmosphere.js';
import { createChaseCamera } from '../../resources/js/game/camera.js';
import { attachCarTemplate, buildCar, buildOpponentRigFromTemplate, updateCarRig } from '../../resources/js/game/car.js';
import { createCarEffects } from '../../resources/js/game/carEffects.js';
import { ASPHALT_ALBEDO, stepPlayerFinish, syncPlayerFinish } from '../../resources/js/game/carFinish.js';
import { attachMirrors, stepMirrors } from '../../resources/js/game/carMirrors.js';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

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

/** The mesh: the road, five rivals and the car's own parts, each as a quad on the left mirror and one on the right. */
const LAYERS = 7;
const [ROAD, OWN] = [0, 6];
const quadIndex = (side, layer) => layer * 2 + (side > 0 ? 0 : 1);

const template = await loadShippedCarTemplate();
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]));
    process.exit(0);
}

/** A light as Game's lightingSnap has it; by default Monaco by day on a phone (the bands sampleSky averages, computed from three's Sky shader). */
function light({ sun = [1, 0.8714, 0.6308], up = 0.788, hemi = [0.18, 0.21, 0.25], horizon = [1.87, 2.19, 2.35], zenith = [0.99, 1.53, 2.13], wet = 0, night = false } = {}) {
    const snap = createLightingSnapshot();
    snap.sunDir.set(Math.sqrt(1 - up * up), up, 0);
    snap.sunColor.setRGB(...sun);
    snap.hemiSky.setRGB(...hemi);
    snap.horizonColor.setRGB(...horizon);
    snap.zenithColor.setRGB(...zenith);
    snap.wet = wet;
    snap.night = night;
    return snap;
}

/** The Game fields the module and its caller read, round a real rig. */
function gameWith({ lowPower = true, rivals = 0, snap = light(), sun = 2.204, circuit = CIRCUITS.monaco, tier = lowPower ? 'P' : 'H' } = {}) {
    const environment = new THREE.Texture();
    const environmentRotation = new THREE.Euler(0, 0.7, 0);
    const carRig = buildCar();
    attachCarTemplate(carRig, template, { lowPower, environment, environmentRotation });
    return {
        carRig, lowPower, circuit, lightingSnap: snap, sun: { intensity: sun }, cockpitTunnel: 0, tunnelLit: false,
        opponents: Array.from({ length: rivals }, () => ({ rig: buildOpponentRigFromTemplate(template, 'lazur', { lowPower, environment, environmentRotation }) })),
        carEffects: {}, carTemplate: template, renderTier: { tier, paint: { detail: tier === 'H' ? 'full' : 'basic' } },
        camera: new THREE.PerspectiveCamera(), cockpitLightRig: { cloudK: 1 }, atmosphere: { night: snap.night }, scene: { environment, environmentRotation }, disposed: false,
    };
}

/** A game that wears the picture already. */
function paintedGame(options) {
    const game = gameWith(options);
    putBehind(game, []);
    settle(game);
    return game;
}

/** Puts the rivals behind the player: [metres behind, metres to the left], centre to centre; the rest far away. */
function putBehind(game, places) {
    const { root } = game.carRig;
    root.updateMatrixWorld(true);
    game.opponents.forEach((opp, i) => {
        const [back, left] = places[i] ?? [500, 0];
        opp.rig.root.position.copy(root.localToWorld(new THREE.Vector3(left, 0, -back)));
    });
}

/** Two steps: the limit of three rivals comes from the frame before. */
function settle(game) {
    stepMirrors(game);
    stepMirrors(game);
}

const glassOf = (game) => game.carRig.model.getObjectByName('car-mirror-glass');
const wears = (glass) => glass.material.name === 'car-mirror' && glass.material.map.isDataTexture === true && glass.geometry.attributes.position.count === LAYERS * 12 && glass.geometry.index === null;

/** One quad of a side in shares of its glass (from the driver's left, from the bottom), and where it reads the texture. */
function quadOf(game, side, layer) {
    const { position, uv } = glassOf(game).geometry.attributes;
    const corner = (k) => {
        const v = quadIndex(side, layer) * 6 + k;
        const along = (side * position.getX(v) - 0.409) / 0.153;
        return { u: side > 0 ? 1 - along : along, v: (position.getY(v) - 0.611) / 0.043, s: uv.getX(v), t: uv.getY(v) };
    };
    const [a, d] = [corner(0), corner(5)];
    return { left: a.u, right: d.u, bottom: a.v, top: d.v, s: [a.s, d.s], t: [a.t, d.t] };
}

const drawn = (quad) => quad.right - quad.left > 1e-4 && quad.top - quad.bottom > 1e-4;
const rivalsOf = (game, side) => [1, 2, 3, 4, 5].map((layer) => quadOf(game, side, layer)).filter(drawn);

// ── The swap ─────────────────────────────────────────────────────────────

check('the swap: attach changes nothing and warms nothing up, the first step puts the picture on; the glass\'s own material and the rescue entries stay; a rig without the glass is left alone', () => {
    for (const lowPower of [true, false]) {
        const game = gameWith({ lowPower });
        const rig = game.carRig;
        const glass = glassOf(game);
        const own = rig.carMaterials.glass;
        const { geometry } = glass;
        const entry = rig.rescueSwap.entries.find(({ mesh }) => mesh === glass);
        assert.equal(attachMirrors(rig, { lowPower }), false);
        assert.equal(glass.material, own, 'nothing yet: a picture has no light before the first step');
        stepMirrors(game);
        assert.ok(wears(glass));
        assert.equal(rig.carMaterials.glass, own, 'Game writes this one\'s strength every frame');
        assert.deepEqual([entry.material, entry.geometry], [own, geometry]);
        const { material } = glass;
        assert.equal(attachMirrors(rig, { lowPower }), false);
        stepMirrors(game);
        assert.equal(glass.material, material, 'the same picture after a tier change');
        rig.dispose();
    }
    for (const stranger of [{}, { model: new THREE.Group() }]) {
        assert.equal(attachMirrors(stranger, { lowPower: true }), false);
        stepMirrors({ carRig: stranger });
    }
});

check('through carFinish.js: stepPlayerFinish puts the picture on under the switch, never with it off (visuals v2 off, tier R)', () => {
    const game = gameWith({ lowPower: false });
    const own = game.carRig.carMaterials.glass;
    syncPlayerFinish(game, false);
    stepPlayerFinish(game);
    assert.equal(glassOf(game).material, own);
    syncPlayerFinish(game, true);
    assert.equal(glassOf(game).material, own);
    stepPlayerFinish(game);
    assert.ok(wears(glassOf(game)));
    game.carRig.dispose();
});

// ── The program ──────────────────────────────────────────────────────────

/**
 * three's own key for the program a mesh draws with (WebGLPrograms.getParameters and getProgramCacheKey, r180).
 *
 * @param {THREE.Mesh} mesh
 * @param {{composer: boolean, night?: boolean, shadows?: boolean}} state
 * @returns {{key: string, set: string[]}} set: every parameter that is on
 */
function programOf(mesh, { composer, night = false, shadows = true }) {
    const renderer = {
        getRenderTarget: () => (composer ? { isXRRenderTarget: false } : null),
        toneMapping: THREE.NeutralToneMapping,
        outputColorSpace: THREE.SRGBColorSpace,
        shadowMap: { enabled: shadows, type: THREE.PCFShadowMap },
        state: { buffers: { depth: { getReversed: () => false } } },
    };
    const none = { get: () => null };
    const programs = new WebGLPrograms(renderer, none, none, { has: () => true },
        { precision: 'highp', vertexTextures: true, logarithmicDepthBuffer: false, getMaxPrecision: (precision) => precision }, null, { numPlanes: 0, numIntersection: 0 });
    const lights = {
        directional: night ? [1, 2] : [1], point: composer ? [1] : [], spot: night ? [1, 2] : [], spotLightMap: [], rectArea: [], hemi: [1],
        directionalShadowMap: shadows ? [1] : [], pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0,
    };
    const parameters = programs.getParameters(mesh.material, lights, shadows ? [1] : [], { fog: new THREE.FogExp2(0xffffff, 0.001), environment: new THREE.Texture() }, mesh);
    return {
        key: programs.getProgramCacheKey(parameters),
        set: Object.keys(parameters).filter((name) => parameters[name] === true).concat(`mapUv=${parameters.mapUv}`, `toneMapping=${parameters.toneMapping}`),
    };
}

/** The contact shadow under the player's car, as Game builds it (its texture needs a canvas: any will do). */
function contactShadow(rig, options) {
    const context = new Proxy({}, {
        get: (_target, name) => (name === 'createRadialGradient' ? () => ({ addColorStop() {} }) : name === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}),
        set: () => true,
    });
    globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => context }) };
    try {
        createCarEffects(rig, options);
    } finally {
        delete globalThis.document;
    }
    return rig.root.children.find((child) => child.name === 'car-blob');
}

check('0 new programs: three\'s own key of the picture is the contact shadow\'s on every tier (direct and composer, day, night, shadows off), with visuals v2 on or off; an opaque, a fogless or a mapless twin would be a new one', () => {
    for (const [tiers, composer, lowPower] of [['P', false, true], ['L', false, false], ['M, H, U', true, false]]) {
        const game = paintedGame({ lowPower });
        const glass = glassOf(game);
        for (const visualsV2 of [true, false]) {
            const blob = contactShadow(buildCar(), { lowPower, visualsV2 });
            for (const night of [false, true]) {
                for (const shadows of [true, false]) {
                    const state = { composer, night, shadows };
                    const mine = programOf(glass, state);
                    assert.equal(mine.key, programOf(blob, state).key, `${tiers}, night ${night}, shadows ${shadows}`);
                    if (visualsV2 && !night && shadows) {
                        console.log(`    ${tiers}: ${mine.set.join(', ')}\n        ${mine.key}`);
                    }
                }
            }
        }
        for (const change of [{ transparent: false }, { fog: false }, { map: null }, { side: THREE.DoubleSide }]) {
            const twin = new THREE.Mesh(glass.geometry, Object.assign(glass.material.clone(), change));
            assert.notEqual(programOf(twin, { composer }).key, programOf(glass, { composer }).key, `the key sees ${Object.keys(change)}`);
        }
        game.carRig.dispose();
    }
});

// ── The quads ────────────────────────────────────────────────────────────

/** The real glass's front face: its corners in the body frame, by side, driver's left | right and bottom | top. */
function realGlass() {
    const { position, normal, uv } = template.geometries.lod0.mirror_glass.attributes;
    const corners = {};
    for (let i = 0; i < position.count; i++) {
        const [u, v] = [uv.getX(i), uv.getY(i)];
        if (normal.getZ(i) < -0.5 && (u === 0 || u === 1) && (v === 0 || v === 1)) {
            // Its v runs down.
            corners[`${Math.sign(position.getX(i))}/${u}/${1 - v}`] = new THREE.Vector3().fromBufferAttribute(position, i);
        }
    }
    assert.equal(Object.keys(corners).length, 8);
    return corners;
}

check('the quads cover the real glass to a hair (its raised frame hides the rest), stand off it in their order, face the driver, and leave the car file\'s mesh alone', () => {
    const file = template.geometries.lod0.mirror_glass;
    const before = [file.attributes.position.array.slice(), file.index.count, file.drawRange.count];
    const game = paintedGame({ rivals: 5 });
    putBehind(game, [[30, 0], [12, 1], [20, -2]]);
    settle(game);
    const { position } = glassOf(game).geometry.attributes;
    const corners = realGlass();
    const at = (side, layer, k) => new THREE.Vector3().fromBufferAttribute(position, quadIndex(side, layer) * 6 + k);
    for (const side of [1, -1]) {
        const [a, b, c] = [corners[`${side}/0/0`], corners[`${side}/1/0`], corners[`${side}/0/1`]];
        const across = b.clone().sub(a).normalize();
        const up = c.clone().sub(a).normalize();
        const normal = across.clone().cross(up).normalize();
        assert.ok(normal.z < -0.85, 'the glass looks back at the driver');
        for (const [k, u, v] of [[0, 0, 0], [1, 1, 0], [2, 0, 1], [5, 1, 1]]) {
            const off = at(side, ROAD, k).sub(corners[`${side}/${u}/${v}`]);
            const lift = off.dot(normal);
            assert.ok(lift > 2e-4 && lift < 1.8e-3, `corner ${k}: ${(lift * 1000).toFixed(2)} mm off the glass's edge`);
            // The bezel is 3.4 mm wide, clears the glass by 0.4 mm and stands 3.4 mm over its edge.
            const over = [off.dot(across) * (u ? 1 : -1), off.dot(up) * (v ? 1 : -1)];
            assert.ok(over.every((value) => value > -5e-4 && value < 1.5e-3), `corner ${k}: over the edge by ${over.map((value) => (value * 1000).toFixed(2))} mm`);
        }
        const road = new THREE.Plane().setFromCoplanarPoints(at(side, ROAD, 0), at(side, ROAD, 1), at(side, ROAD, 2));
        for (let layer = 0; layer < LAYERS; layer++) {
            const [p, q, r, s, t, w] = [0, 1, 2, 3, 4, 5].map((k) => at(side, layer, k));
            const lift = p.clone().sub(a).dot(normal);
            assert.ok(road.distanceToPoint(p) > 2.5e-4 * layer - 1e-7 && lift < 0.0034, `layer ${layer}: ${(road.distanceToPoint(p) * 1000).toFixed(2)} mm before the road, ${(lift * 1000).toFixed(2)} mm off the glass's edge (the frame's top is 3.4)`);
            if (drawn(quadOf(game, side, layer))) {
                for (const [x, y, z] of [[p, q, r], [s, t, w]]) {
                    assert.ok(y.clone().sub(x).cross(z.clone().sub(x)).dot(normal) > 0, `side ${side}, layer ${layer} faces the driver`);
                }
            }
        }
    }
    assert.deepEqual([file.attributes.position.array, file.index.count, file.drawRange.count], before);
    game.carRig.dispose();
});

// ── The picture ──────────────────────────────────────────────────────────

const toScreen = (value) => 255 * new THREE.Color(Math.min(1, value), 0, 0).convertLinearToSRGB().r;

/** One texel: [r, g, b, a], 0..255 as stored (linear, under the material's tint). */
const texel = (map, column, row) => [...map.image.data.slice((row * map.image.width + column) * 4, (row * map.image.width + column) * 4 + 4)];

/** A bilinear sample, as the GPU filters it: [r, g, b, a], 0..1. */
function sample(map, s, t) {
    const { width, height } = map.image;
    const x = Math.min(width - 1, Math.max(0, s * width - 0.5));
    const y = Math.min(height - 1, Math.max(0, t * height - 0.5));
    const out = [0, 0, 0, 0];
    for (const [i, wx] of [[Math.floor(x), 1 - (x % 1)], [Math.min(width - 1, Math.floor(x) + 1), x % 1]]) {
        for (const [j, wy] of [[Math.floor(y), 1 - (y % 1)], [Math.min(height - 1, Math.floor(y) + 1), y % 1]]) {
            texel(map, i, j).forEach((value, c) => { out[c] += (wx * wy * value) / 255; });
        }
    }
    return out;
}

/** Khronos Neutral and sRGB (three r180 tonemapping_pars_fragment.glsl.js), below the shoulder: 0..255. */
function display(rgb, exposure) {
    const c = rgb.map((value) => value * exposure);
    const x = Math.min(...c);
    const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    return c.map((value) => toScreen(value - offset));
}

/**
 * The glass of one side at a point of it, on screen: the mesh's quads in their order, blended where the tier blends (phones and
 * Low on the canvas after the tone curve, the composer tiers before it; the grade is left out).
 */
function look(game, side, u, v, { exposure, composer }) {
    const { map, color } = glassOf(game).material;
    let out = [0, 0, 0];
    for (let layer = 0; layer < LAYERS; layer++) {
        const { left, right, bottom, top, s, t } = quadOf(game, side, layer);
        if (u >= left - 1e-6 && u <= right + 1e-6 && v >= bottom && v <= top && right - left > 1e-6) {
            const [r, g, b, a] = sample(map, s[0] + ((u - left) / (right - left)) * (s[1] - s[0]), t[0] + ((v - bottom) / (top - bottom)) * (t[1] - t[0]));
            const rgb = [r * color.r, g * color.g, b * color.b];
            const layered = composer ? rgb : display(rgb, exposure);
            out = out.map((value, c) => value + (layered[c] - value) * a);
        }
    }
    return composer ? display(out, exposure) : out;
}

const mean = (rgb) => rgb.reduce((a, b) => a + b, 0) / 3;

/** The mean brightness on screen of the inboard `seen` of a glass (what a frame's edge leaves of it). */
function brightness(game, side, seen, state) {
    let sum = 0;
    const [columns, rows] = [Math.max(6, Math.round(48 * seen)), 14];
    for (let i = 0; i < columns; i++) {
        for (let j = 0; j < rows; j++) {
            const inboard = ((i + 0.5) / columns) * seen;
            sum += mean(look(game, side, side > 0 ? 1 - inboard : inboard, (j + 0.5) / rows, state));
        }
    }
    return sum / columns / rows;
}

check('the picture: sky, tree line, verge and road from the top, the own wing edge and tyre at the inboard end of both glasses, mirrored', () => {
    const game = paintedGame({ lowPower: false, snap: light({ horizon: [0.67, 0.75, 0.82], zenith: [0.34, 0.48, 0.76] }), circuit: CIRCUITS.monza });
    const state = { exposure: 0.8568, composer: true };
    for (const side of [1, -1]) {
        const at = (inboard, v) => look(game, side, side > 0 ? 1 - inboard : inboard, v, state);
        const [sky, trees, verge, road, tyre, plate] = [at(0.7, 0.9), at(0.9, 0.56), at(0.97, 0.46), at(0.42, 0.2), at(0.1, 0.2), at(0.035, 0.6)];
        assert.ok(mean(sky) > 1.4 * mean(road) && mean(sky) < 4 * mean(road), `sky ${mean(sky).toFixed(0)}, road ${mean(road).toFixed(0)}`);
        assert.ok(sky[2] > sky[0], 'a blue sky');
        assert.ok(verge[1] > 1.2 * verge[0] && verge[1] > 1.2 * verge[2], `Monza's grass is green: ${verge.map(Math.round)}`);
        assert.ok(mean(trees) < 0.75 * mean(sky) && trees[1] > trees[2], `the trees stand dark against the sky: ${trees.map(Math.round)}`);
        assert.ok(mean(tyre) < 0.7 * mean(road), `the own tyre ${mean(tyre).toFixed(0)} against the road ${mean(road).toFixed(0)}`);
        assert.ok(mean(at(0.1, 0.75)) > 2 * mean(tyre) && mean(at(0.25, 0.2)) > 1.3 * mean(tyre), 'the sky over it and the road beside it');
        assert.ok(mean(plate) < 0.75 * mean(at(0.1, 0.65)), `the wing's end plate ${mean(plate).toFixed(0)} stands higher than the tyre`);
    }
    for (const [u, v] of [[0.03, 0.8], [0.1, 0.2], [0.4, 0.3], [0.95, 0.45]]) {
        look(game, 1, 1 - u, v, state).forEach((value, c) => assert.ok(Math.abs(value - look(game, -1, u, v, state)[c]) < 0.6, 'mirrored while the car runs straight'));
    }
    const { map } = glassOf(game).material;
    assert.equal(map.colorSpace, THREE.NoColorSpace, 'linear bytes: the tint takes the stretch back');
    for (let row = 0; row < 32; row++) {
        for (let column = 32; column < map.image.width; column++) {
            assert.equal(texel(map, column, row)[3], 255, 'the road\'s part is opaque');
        }
    }
    const grey = new THREE.Color(0x58595b).toArray();
    ASPHALT_ALBEDO.forEach((value, c) => assert.ok(Math.abs(value - grey[c]) < 1e-6, 'the road\'s grey is the one the paint reflects'));
    game.carRig.dispose();
});

check('a rival is a car from the front, the same from left and right: two tyres, the body highest in the middle, the rear wing on its end plates over a gap on each side; darker than the road, no lamp', () => {
    const game = paintedGame();
    const { map } = glassOf(game).material;
    const solid = Array.from({ length: 32 }, (_, column) => Array.from({ length: 32 }, (_, row) => texel(map, column, row)[3] > 127));
    solid.forEach((column, i) => assert.deepEqual(column, solid[31 - i], `column ${i}`));
    const top = (column) => solid[column].lastIndexOf(true) + 1;
    const [tyre, plate, gap, body] = [top(3), top(7), solid[10], top(15)];
    assert.ok(body > plate && plate > tyre && tyre > 18, `body ${body}, wing ${plate}, tyre ${tyre} of 32 rows`);
    assert.ok(gap[2] && !gap[15] && gap[26], 'the front wing, a gap, the rear wing');
    const road = texel(map, 80, 3);
    const colours = new Set(solid.flatMap((column, i) => column.map((_, row) => texel(map, i, row).slice(0, 3).join())));
    assert.equal(colours.size, 1, 'one colour, no lamp');
    const [dark] = [...colours].map((text) => text.split(',').map(Number));
    assert.ok(dark.every((value, c) => value < 0.65 * road[c]), `${dark} on a road of ${road.slice(0, 3)}`);
    game.carRig.dispose();
});

check('nothing on it can flash and nothing is red: on every circuit, dry, wet and under a sky three times as bright, no texel is brighter than a quarter of white, none a saturated red to the flash meter (red under 0.8 of the sum)', () => {
    let [brightest, reddest, count] = [0, 0, 0];
    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
        const night = circuit.look.preset === 'night';
        const fog = new THREE.Color(circuit.atmosphere.fogColor).toArray();
        const sun = new THREE.Color(circuit.atmosphere.sunColor).toArray();
        for (const [wet, bright] of [[0, 1], [0, 3], [1, 1]]) {
            const game = paintedGame({
                lowPower: false, circuit,
                snap: light({ sun, up: 0.7, night, wet, hemi: night ? [0.52, 0.55, 0.6] : fog.map((v) => 0.27 * v), horizon: fog.map((v) => v * bright), zenith: [0.5, 0.64, 0.92].map((v, c) => v * fog[c] * bright) }),
            });
            const { map, color } = glassOf(game).material;
            const { data } = map.image;
            let top = 0;
            for (let i = 0; i < data.length; i += 4) {
                const [r, g, b] = [0, 1, 2].map((c) => (data[i + c] / 255) * color.g);
                top = Math.max(top, r, g, b);
                reddest = Math.max(reddest, r + g + b > 0.002 ? r / (r + g + b) : 0);
            }
            assert.ok(top > 0.03 && top < 0.25, `${slug}, wet ${wet}, sky × ${bright}: the brightest texel is ${top.toFixed(3)} of white`);
            brightest = Math.max(brightest, top);
            game.carRig.dispose();
            count++;
        }
    }
    assert.ok(reddest < 0.6, `the reddest texel is ${reddest.toFixed(2)} red`);
    console.log(`    ${count} lights: brightest ${brightest.toFixed(3)}, reddest ${reddest.toFixed(2)}`);
});

// ── On screen ────────────────────────────────────────────────────────────

/** The light in the four places of the lab's phone frames: the frame's exposure, the circuit's sun and the sky as the game samples it. */
const MONACO = { exposure: 0.8568, circuit: 'monaco', snap: {} };
const MONZA_LOW_SUN = { exposure: 0.686, circuit: 'monza', snap: { sun: [1, 0.7605, 0.4342], up: 0.407, hemi: [0.16, 0.18, 0.19], horizon: [1.45, 1.6, 1.58], zenith: [1.31, 1.77, 2.12] } };
const SUZUKA = { exposure: 0.8064, circuit: 'suzuka', snap: { sun: [0.9823, 0.855, 0.6724], up: 0.588, hemi: [0.16, 0.19, 0.21], horizon: [1.67, 1.94, 2.01], zenith: [1.02, 1.5, 2] } };
const BAKU = { exposure: 0.8232, circuit: 'baku', snap: { sun: [0.9911, 0.855, 0.6105], up: 0.588, hemi: [0.18, 0.19, 0.18], horizon: [1.74, 1.92, 1.89], zenith: [1.01, 1.49, 1.99] } };
/** [frame, light, mean of 255 round the housing, the share of the glass in the picture, the tunnel flag]. */
const FRAMES = [
    ['hairpin f0015', MONACO, 122.8, 0.16, 0], ['f0053', MONACO, 127.1, 1, 0], ['f0091', MONACO, 124.4, 0.87, 0], ['f0129', MONACO, 128.6, 0.88, 0],
    ['f0167', MONACO, 146.2, 0.77, 0], ['f0205', MONACO, 145.5, 0.25, 0], ['f0243', MONACO, 153, 0.99, 0], ['f0281', MONACO, 159.9, 0.78, 0],
    ['f0319', MONACO, 94.5, 0.57, 0], ['f0395', MONACO, 137.5, 0.72, 0], ['f0433', MONACO, 135.1, 0.29, 0], ['f0471', MONACO, 129.4, 0.22, 1],
    ['Monza sun', MONZA_LOW_SUN, 106, 0.17, 0], ['Suzuka sun', SUZUKA, 137.5, 0.17, 0], ['Baku sun', BAKU, 118.6, 0.14, 0],
];

check('on a phone the glass is 0.35–0.90 as bright as what stands round it in 12 of the 13 frames of the Monaco hairpin and in the three sun poses (computed; the 13th, f0357, stands before shaded asphalt, about as dark as the glass)', () => {
    const shares = FRAMES.concat([['f0357', MONACO, 62.9, 0.84, 0]]).map(([name, place, around, seen, tunnel]) => {
        const game = paintedGame({ snap: light(place.snap), circuit: CIRCUITS[place.circuit] });
        game.cockpitTunnel = tunnel;
        stepMirrors(game);
        const share = brightness(game, -1, seen, { exposure: place.exposure, composer: false }) / around;
        game.carRig.dispose();
        return [name, share];
    });
    console.log(`    ${shares.map(([name, share]) => `${name} ${share.toFixed(2)}`).join(' · ')}`);
    for (const [name, share] of shares) {
        assert.ok(share >= 0.35 && share <= (name === 'f0357' ? 1.15 : 0.9), `${name}: ${share.toFixed(3)} of its surroundings`);
    }
});

// ── The slide ────────────────────────────────────────────────────────────

/** Where the road's quad of a glass starts in the texture, in glass widths. */
const roadAt = (game, side) => quadOf(game, side, ROAD).s[0] * 2;

check('the road slides as the car turns: at most 5 % of the glass a frame at 30, 60 and 120 fps and over a teleport, 12 % in all, towards the driver\'s left in a left-hander on both glasses, back on a straight; the own parts stand still', () => {
    for (const fps of [30, 60, 120]) {
        const game = paintedGame();
        const rig = game.carRig;
        const state = { x: 0, z: 0, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, steer: 0, slip: 0 };
        for (let i = 0; i < 2 * fps; i++) {
            updateCarRig(rig, state, { height: 0, gradient: 0 }, 1 / fps);
            stepMirrors(game);
        }
        const rest = [1, -1].map((side) => roadAt(game, side));
        const ownParts = () => JSON.stringify([1, -1].map((side) => quadOf(game, side, OWN)));
        const own = ownParts();
        let [last, widest, step] = [0, 0, 0];
        const follow = () => {
            stepMirrors(game);
            const slide = roadAt(game, 1) - rest[0];
            assert.ok(Math.abs(slide - (roadAt(game, -1) - rest[1])) < 1e-6, 'both glasses slide alike');
            step = Math.max(step, Math.abs(slide - last));
            widest = Math.max(widest, Math.abs(slide));
            last = slide;
        };
        const drive = (seconds, yawRate, steer, vForward = 40) => {
            for (let i = 0; i < Math.round(seconds * fps); i++) {
                Object.assign(state, { yawRate, steer, vForward });
                state.heading += yawRate / fps;
                updateCarRig(rig, state, { height: 0, gradient: 0 }, 1 / fps);
                follow();
            }
            return last;
        };
        // Heading grows to the left (car.js): the picture's window moves right, so what is in it moves left.
        const left = drive(1.5, 0.5, 0.4, 15);
        assert.ok(left > 0.06, `a slow left-hander: ${left.toFixed(3)}`);
        assert.ok(drive(1.5, -0.9, -1, 15) < -0.06, 'a slow right-hander');
        const yaw = drive(1.5, 0.45, 0, 80);
        assert.ok(yaw > 0.05, `the yaw alone, flat out: ${yaw.toFixed(3)}`);
        assert.ok(Math.abs(drive(3, 0, 0)) < 0.004, 'back on a straight');
        const lively = drive(0.4, 0.06, 0.05);
        assert.ok(lively > 0.002 && lively < 0.06, `a small correction shows: ${lively.toFixed(4)}`);
        // A respawn that turns the car round, and the worst any input can do: lock to lock between two frames.
        state.heading += 2.5;
        drive(0.3, 0, -1);
        for (const lock of [-0.6, 0.6, -0.6]) {
            rig.frontWheels[0].rotation.y = lock;
            for (let i = 0; i < 40; i++) {
                follow();
            }
        }
        assert.ok(step > 0.045, `the test reaches the limit: ${(step * 100).toFixed(1)} %`);
        assert.ok(step <= 0.05, `${fps} fps: ${(step * 100).toFixed(1)} % in one frame`);
        assert.ok(widest <= 0.1201, `${(widest * 100).toFixed(1)} % in all`);
        assert.equal(ownParts(), own, 'the own wing and tyre do not move');
        rig.dispose();
    }
});

// ── The tunnel ───────────────────────────────────────────────────────────

check('the tunnel dims the picture over at least 0.3 s at 30, 60 and 120 fps and gives it back the same way: a little on a phone (its exposure falls too), by half on a desktop (its exposure opens)', () => {
    // Game's own ease of the held portal flag (#followCockpitTunnel), read off its source.
    const rate = Number(/const COCKPIT_TUNNEL_RATE = (\d+);/.exec(readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8'))[1]);
    for (const [fps, lowPower] of [30, 60, 120].flatMap((hz) => [[hz, true], [hz, false]])) {
        const game = paintedGame({ lowPower });
        const { color } = glassOf(game).material;
        const day = color.g;
        const deep = day * (lowPower ? 0.33 / 0.37 : 0.19 / 0.37);
        for (const [inside, from, to] of [[1, day, deep], [0, deep, day]]) {
            let seconds = 0;
            let previous = color.g;
            while (Math.abs(color.g - from) < 0.95 * Math.abs(to - from)) {
                game.cockpitTunnel = THREE.MathUtils.damp(game.cockpitTunnel, inside, rate, 1 / fps);
                stepMirrors(game);
                seconds += 1 / fps;
                assert.ok(inside ? color.g < previous : color.g > previous, 'one way only');
                assert.ok(color.r === color.g && color.g === color.b, 'no tint');
                previous = color.g;
            }
            assert.ok(seconds > 0.299 && seconds < 0.5, `${fps} fps: ${seconds.toFixed(3)} s`);
            game.cockpitTunnel = inside;
            stepMirrors(game);
            assert.ok(Math.abs(color.g - to) < 1e-6);
        }
        game.carRig.dispose();
    }
});

// ── Rivals ───────────────────────────────────────────────────────────────

/** A ring road and the cockpit camera on it, its head turned into the corner: the mirror of that side is in the picture. */
function cockpitCamera(game, side, { width, height }) {
    const radius = 32;
    const count = 72;
    const points = Array.from({ length: count }, (_, i) => {
        // prepareTrack turns z round: this runs left for the left mirror.
        const a = (side * 2 * Math.PI * i) / count;
        return [radius * Math.cos(a), 0, radius * Math.sin(a)];
    });
    const track = prepareTrack({ slug: 'mirror-ring', name: 'Ring', points, spacing: (2 * Math.PI * radius) / count, width: 12, length: 2 * Math.PI * radius });
    const state = { x: track.xs[0], z: track.zs[0], heading: Math.atan2(track.tx[0], track.tz[0]), vForward: 22, vLateral: 0, yawRate: (side * 22) / radius, steer: 0, slip: 0, trackIndexHint: 0 };
    const surface = { height: 0, gradient: 0 };
    updateCarRig(game.carRig, state, surface, 1);
    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 2200);
    const cockpit = new THREE.Group();
    camera.add(cockpit);
    const chase = createChaseCamera(camera, track, { circuit: CIRCUITS.monza, rig: game.carRig, halo: cockpit });
    // The device's own view: a phone's default is the pilot's 90°, a desktop's the broadcast 75° (onboardStyle.js).
    chase.setOnboardStyle(game.lowPower ? 'pilot' : 'broadcast');
    chase.setMode('onboard');
    chase.snap(state, surface);
    camera.updateMatrixWorld(true);
    game.carRig.root.updateMatrixWorld(true);
    return camera;
}

/** The first opponent's quad on a mirror, in screen pixels. */
function onScreen(game, camera, side, { width, height }) {
    const glass = glassOf(game);
    const { position } = glass.geometry.attributes;
    const [a, b, c] = [0, 1, 2].map((k) => {
        const p = glass.localToWorld(new THREE.Vector3().fromBufferAttribute(position, quadIndex(side, 1) * 6 + k)).project(camera);
        return { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height };
    });
    return { width: Math.hypot(b.x - a.x, b.y - a.y), height: Math.hypot(c.x - a.x, c.y - a.y), left: a.x, right: b.x };
}

check('a rival on the glass through the real cockpit camera: 15 m behind (bumper to bumper) at least 6 px wide on a desktop and 3 px on a phone, in the picture; larger as it comes closer', () => {
    for (const [lowPower, size, least] of [[true, { width: 844, height: 390 }, 3], [false, { width: 1920, height: 1080 }, 6]]) {
        for (const side of [1, -1]) {
            const game = paintedGame({ lowPower, rivals: 1 });
            const camera = cockpitCamera(game, side, size);
            const seen = (gap, left) => {
                putBehind(game, [[gap + 4.6, left]]);
                settle(game);
                return onScreen(game, camera, side, size);
            };
            const widths = [52, 40, 25, 15, 8, 3].map((gap) => seen(gap, 0).width);
            assert.ok(widths.every((value, i) => i === 0 || value > widths[i - 1]), `grows: ${widths.map((v) => v.toFixed(1))}`);
            assert.ok(widths[3] >= least, `${widths[3].toFixed(1)} px`);
            // Two metres to the other side: the head turns 15° at most, so the outer half of the glass stays past the picture's edge.
            const rival = seen(15, -2 * side);
            assert.ok(rival.left > 0 && rival.right < size.width && rival.width >= least, `inside the picture: ${rival.left.toFixed(0)}..${rival.right.toFixed(0)}`);
            console.log(`    ${lowPower ? 'phone 844 × 390' : 'desktop 1920 × 1080'}, ${side > 0 ? 'left' : 'right'} mirror: ${rival.width.toFixed(0)} × ${rival.height.toFixed(0)} px at 15 m; 52 to 3 m: ${widths.map((v) => v.toFixed(0)).join(', ')} px`);
            game.carRig.dispose();
        }
    }
});

check('rivals: on the side they are on, the three nearest of five, none beyond 60 m, ahead, alongside or hidden, never outside the glass', () => {
    const game = paintedGame({ rivals: 5 });
    const middle = (side) => rivalsOf(game, side).map((quad) => (quad.left + quad.right) / 2);
    for (const left of [3, -3]) {
        putBehind(game, [[20, left]]);
        settle(game);
        for (const side of [1, -1]) {
            assert.equal(middle(side)[0] < (side > 0 ? 0.58 : 0.42), left > 0, `${left} m to the left, ${side > 0 ? 'left' : 'right'} mirror`);
        }
    }
    putBehind(game, [[30, 0], [12, 1], [45, -1], [20, -2], [55, 2]]);
    settle(game);
    for (const side of [1, -1]) {
        assert.deepEqual([1, 2, 3, 4, 5].map((layer) => drawn(quadOf(game, side, layer))), [true, true, false, true, false], '30, 12 and 20 m, not 45 and 55');
    }
    putBehind(game, [[61, 0], [-10, 0], [-1, 3], [1, 3], [300, 0]]);
    settle(game);
    assert.equal(rivalsOf(game, 1).length + rivalsOf(game, -1).length, 0, 'beyond 60 m, ahead, alongside');
    putBehind(game, [[15, 0]]);
    game.opponents[0].rig.root.visible = false;
    game.opponents.push({ rig: null });
    settle(game);
    assert.equal(rivalsOf(game, 1).length, 0, 'a replay hides the rivals');
    game.opponents.pop();
    game.opponents[0].rig.root.visible = true;
    for (let i = 0; i < 3000; i++) {
        putBehind(game, [[2 + (i % 50), ((i * 7) % 40) - 20], [3 + (i % 17), ((i * 3) % 13) - 6]]);
        stepMirrors(game);
        for (const side of [1, -1]) {
            for (let layer = 0; layer < LAYERS; layer++) {
                const { left, right, bottom, top, s } = quadOf(game, side, layer);
                assert.ok(left > -1e-4 && right < 1.0001 && bottom > -1e-4 && top < 1.0001, `on the glass: ${[left, right, bottom, top]}`);
                // The outline's own columns, clipped where the glass clips the car.
                assert.ok(layer === ROAD || (Math.min(...s) > 0.0039 && Math.max(...s) < 0.2461) || right - left < 1e-4, `layer ${layer} reads the outline: ${s}`);
            }
        }
    }
    game.carRig.dispose();
});

check('no rival pops in or out: coming into range, and when a fourth car takes the third one\'s place', () => {
    const game = paintedGame({ rivals: 5 });
    const run = (places, frames) => {
        let last = null;
        let worst = 0;
        for (let i = 0; i <= frames; i++) {
            putBehind(game, places(i / frames));
            if (i === 0) {
                settle(game);
            }
            stepMirrors(game);
            // The area each side's rivals cover: a car that jumps on or off would step it.
            const area = [1, -1].map((side) => rivalsOf(game, side).reduce((sum, quad) => sum + (quad.right - quad.left) * (quad.top - quad.bottom), 0));
            if (last) {
                worst = Math.max(worst, ...area.map((value, k) => Math.abs(value - last[k])));
            }
            last = area;
        }
        return worst;
    };
    // 20 m/s of closing speed at 60 fps; then two cars change places at 30 m, 5 m/s apart (the whole car there: 0.021).
    const range = run((t) => [[80 - 60 * t, 0]], 180);
    const places = run((t) => [[12, 1], [18, -1], [28 + 6 * t, 3], [34 - 6 * t, -3]], 144);
    assert.ok(range < 0.004 && places < 0.006, `${range.toFixed(4)} and ${places.toFixed(4)} of the glass a frame`);
    game.carRig.dispose();
});

// ── When it is painted ───────────────────────────────────────────────────

check('painted once for the light: a drive, rivals, a tunnel, another view or a new race paint nothing again; the rain once, when it has settled, and again when it has gone', () => {
    const game = paintedGame({ rivals: 2 });
    const { material, geometry } = glassOf(game);
    const { map } = material;
    const dry = map.image.data.slice();
    assert.equal(map.version, 1);
    for (let i = 0; i < 600; i++) {
        game.carRig.root.rotation.y = Math.sin(i / 40);
        game.cockpitTunnel = i > 300 ? 1 : 0;
        game.carRig.setOnboardView(i % 200 > 100);
        putBehind(game, [[70 - i / 10, 1], [20, -2]]);
        stepMirrors(game);
    }
    attachMirrors(game.carRig, { lowPower: true });
    game.opponents = [];
    stepMirrors(game);
    assert.equal(map.version, 1);
    const snap = game.lightingSnap;
    const [day, rain] = [light(), light({ sun: [0.92, 0.87, 0.91], hemi: [0.27, 0.31, 0.37], horizon: [0.33, 0.35, 0.4], zenith: [0.59, 0.63, 0.73] })];
    for (const [target, painted] of [[1, 2], [0, 3]]) {
        for (let i = 1; i <= 120; i++) {
            // atmosphere.setWeather's smoothstep over 2 s, exact at its end.
            const x = target ? i / 120 : 1 - i / 120;
            snap.wet = x * x * (3 - 2 * x);
            ['sunColor', 'hemiSky', 'horizonColor', 'zenithColor'].forEach((name) => snap[name].lerpColors(day[name], rain[name], snap.wet));
            stepMirrors(game);
            assert.equal(map.version, i === 120 ? painted : painted - 1, `the rain ${target ? 'comes' : 'goes'}, frame ${i}`);
        }
        stepMirrors(game);
        assert.equal(map.version, painted);
        const [r, g, b] = texel(map, 80, 30);
        assert.ok(target ? b < 1.3 * r : b > 1.3 * r, `${target ? 'a grey' : 'a blue'} sky: ${[r, g, b]}`);
    }
    assert.deepEqual(map.image.data, dry, 'the dry picture again');
    assert.deepEqual([glassOf(game).material, glassOf(game).geometry], [material, geometry]);
    game.carRig.dispose();
});

// ── Tier R, the environment, dispose ─────────────────────────────────────

check('tier R keeps today\'s glass, there and back; the scene\'s map never reaches the picture; no render target and no camera in the module', () => {
    const [game, plain] = [paintedGame({ lowPower: false }), gameWith({ lowPower: false })];
    const [glass, today] = [glassOf(game), glassOf(plain)];
    const picture = glass.material;
    game.carRig.setRescue(true);
    plain.carRig.setRescue(true);
    assert.equal(glass.material.name, 'car-rescue');
    assert.equal(glass.geometry, today.geometry, 'the very rescue geometry of a car without the picture');
    game.carRig.setRescue(false);
    stepMirrors(game);
    assert.equal(glass.material, picture, 'back on the first frame off R, the same picture');
    assert.equal(picture.map.version, 1, 'not painted again');
    assert.ok(wears(glass));
    game.carRig.setEnvironment(new THREE.Texture(), new THREE.Euler());
    assert.ok(!glass.material.envMap, 'an unlit material: scene.environment never reaches it either');
    const source = readFileSync(new URL('../../resources/js/game/carMirrors.js', import.meta.url), 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(source, /envMap|environment|RenderTarget|Camera|\.render\(/);
    game.carRig.dispose();
    plain.carRig.dispose();
});

check('dispose: the quads, the material and the texture are where Game.dispose looks (the car\'s meshes and their material slots); a second Game has its own and the first one\'s end does not touch it', () => {
    const [one, two] = [paintedGame(), paintedGame()];
    const [glass, other] = [glassOf(one), glassOf(two)];
    assert.ok(glass.material !== other.material && glass.material.map !== other.material.map && glass.geometry !== other.geometry);
    // Game #uploadedResources: every mesh's geometry and material, every texture in the material's slots.
    const held = new Set();
    one.carRig.root.traverse((object) => {
        if (object.isMesh) {
            held.add(object.geometry).add(object.material);
            Object.values(object.material).filter((value) => value?.isTexture).forEach((texture) => held.add(texture));
        }
    });
    assert.ok([glass.geometry, glass.material, glass.material.map].every((resource) => held.has(resource)));
    let freed = 0;
    other.material.addEventListener('dispose', () => { freed++; });
    one.carRig.dispose();
    stepMirrors(two);
    assert.ok(freed === 0 && wears(other));
    two.carRig.dispose();
    assert.equal(freed, 1);
});

// ── Allocation ───────────────────────────────────────────────────────────

/** Frames of a race: the car turns, five rivals come and go, the tunnel eases. */
function probeFrame(mode) {
    const game = paintedGame({ rivals: 5 });
    const { root, body, frontWheels } = game.carRig;
    const sink = [];
    return (i) => {
        root.rotation.y = Math.sin(i * 0.013) * 2;
        root.position.x = (i % 1000) * 0.31;
        body.rotation.z = Math.sin(i * 0.03) * 0.018;
        frontWheels[0].rotation.y = Math.sin(i * 0.02) * 0.4;
        game.cockpitTunnel = (i % 400) / 400;
        for (let k = 0; k < 5; k++) {
            const { position } = game.opponents[k].rig.root;
            position.x = root.position.x + (i % (37 + k)) * 0.21 - 4;
            position.z = -8 - ((i * (k + 1)) % 700) * 0.1;
        }
        stepMirrors(game);
        if (mode === 'leak') {
            sink[i & 63] = { i };
        }
    };
}

check('no allocation per frame (a leak control reads it)', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean', { atMost: 0.5 });
    // The control is asked again when it shows nothing: one process read 0.1 B for the very same leak.
    let leak = 0;
    for (let attempt = 0; attempt < 4 && leak <= 8; attempt++) {
        leak = probeAllocations(file, 'leak');
    }
    assert.ok(clean <= 0.5, `${clean.toFixed(2)} B a frame`);
    assert.ok(leak > 8, `the control reads ${leak.toFixed(1)} B`);
    console.log(`    ${clean.toFixed(2)} B a frame; the control ${leak.toFixed(1)} B`);
});

console.log(`СЕЛФТЕСТ ОК: car mirrors (W7), ${checks} checks.`);
