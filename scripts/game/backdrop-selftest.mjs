/**
 * The horizon ring (step 7 W6, H1; backdrop.js, circuits.js look.backdrop).
 *
 *   node scripts/game/backdrop-selftest.mjs
 *
 * On all 24 circuits:
 * - the ring is whole: from every 100 m of every lap, from the chase, the
 *   cockpit, the roadside and the helicopter, no part of it is farther than
 *   2,150 m (the camera's far plane is 2,200) or nearer than 900, and every
 *   direction meets every layer. Before W6 it stood round the lap and up to
 *   two thirds of it lay behind the far plane. It falls a little behind the
 *   camera, as hills some 20 km away would, and never runs ahead of it;
 * - nothing on it is brighter than the sky just above it: in every direction,
 *   under each sky the game draws (photograph, procedural, dome; dry and rain;
 *   desktop, phone, rescue; visuals v2 off), with the fog's horizon the game
 *   itself takes from that sky. The night windows count with their mean.
 *   The ring takes the sky's level when it is drawn, not when it was updated;
 * - on the misty circuits (look.backdrop.mist) what the scene's fog has turned
 *   white melts into the ring behind it: before dark hills and roofs the far
 *   trees and houses stood as white shapes, up to 80 square degrees a view;
 * - the night's glow ends in the sky's own colour, so its edge does not show;
 * - every layer is the one unlit program all circuits already link (no fog, no
 *   map, both sides), its faces look inwards, and the lit windows stay where
 *   they were: on the four night skylines;
 * - the ring is lit evenly in the rain and under clouds, what stands in an
 *   arc stands on the right side, hills, towns and dunes leave the sea free
 *   on the five circuits that have one, and the phone's windows are soft;
 * - budgets, the same geometry on every build, and a frame that allocates
 *   nothing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { FOG_UNIFORMS, PRESETS } from '../../resources/js/game/atmosphere.js';
import { buildBackdrop } from '../../resources/js/game/backdrop.js';
import { CIRCUITS, circuitFor } from '../../resources/js/game/circuits.js';
import { nightSkyAt } from '../../resources/js/game/nightFlood.js';
import { gridSlot } from '../../resources/js/game/race.js';
import { soloSpawnIndex } from '../../resources/js/game/sim.js';
import { groundLevel } from '../../resources/js/game/terrain.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { drawnSky, preethamRadiance } from './lib/drawn-sky.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

/** Plan §4.2 H1: no part of the ring outside these distances from the camera, metres. */
const NEAREST = 900;
const FARTHEST = 2150;

const RESCUE = { adaptive: false, postFx: false, shadows: 'off', csmQuality: 'low', ao: false, particles: 0.25, dpr: 1 };
const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false };
const SLUGS = Object.keys(CIRCUITS);
const NIGHT = SLUGS.filter((slug) => CIRCUITS[slug].atmosphere.night === true);
const LIT_SKYLINES = NIGHT.filter((slug) => CIRCUITS[slug].look.backdrop.type === 'skyline');
/** Open water on the ring: [azimuth, half width], degrees, 0 south, 90 east, as the map has it 0.6 to 2.4 km out (LD-A129). */
const SEAS = Object.freeze({ zandvoort: [270, 60], monaco: [45, 90], jeddah: [270, 80], baku: [40, 60], yas_marina: [270, 60] });
const MISTY = SLUGS.filter((slug) => CIRCUITS[slug].look.backdrop.mist > 0);

/** The mean light the window map adds to a facade, linear: 13 % of the cells, 4 of their 64 pixels, the map's colour, the material's. */
const WINDOW_MEAN = 0.13 * (4 / 64) * 0.8 * 1.15;

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Luminance on the screen (0..1): the exposure and three's Khronos Neutral.
 *
 * @param {number[]} rgb  Linear, as drawn
 * @param {number} exposure
 * @returns {number}
 */
function onScreen(rgb, exposure) {
    const [r, g, b] = rgb.map((value) => value * exposure);
    const low = Math.min(r, g, b);
    const colour = [r, g, b].map((value) => value - (low < 0.08 ? low - 6.25 * low * low : 0.04));
    const peak = Math.max(...colour);
    if (peak < 0.76) {
        return luma(colour);
    }
    const next = 1 - 0.0576 / (peak + 0.24 - 0.76);
    const white = 1 - 1 / (0.15 * (peak - next) + 1);

    return luma(colour.map((value) => ((value * next) / peak) * (1 - white) + next * white));
}

/** @type {Map<string, import('../../resources/js/game/track.js').Track>} */
const tracks = new Map();
function trackFor(slug) {
    if (!tracks.has(slug)) {
        tracks.set(slug, prepareTrack(JSON.parse(read(`public/game-tracks/${slug}.json`)), circuitFor(slug)));
    }

    return tracks.get(slug);
}

/**
 * @param {string} slug
 * @param {{lowPower?: boolean, rescue?: boolean, visualsV2?: boolean}} [options]
 */
function build(slug, { lowPower = false, rescue = false, visualsV2 = true } = {}) {
    const circuit = circuitFor(slug);

    return buildBackdrop(trackFor(slug), circuit, {
        lowPower,
        quality: rescue ? RESCUE : lowPower ? { adaptive: false } : HIGH,
        look: circuit.look,
        visualsV2,
    });
}

/** Metres over the ground up to which a misty circuit's layers stand in the fog. */
const mistLine = (slug) => CIRCUITS[slug].look.backdrop.mist + trackFor(slug).elevationRange * 0.8;

/**
 * Where the game's cameras stand at one row of the lap.
 *
 * @param {object} track
 * @param {number} i
 * @returns {Record<string, THREE.Vector3>}
 */
function camerasAt(track, i) {
    const at = (back, side, up) => new THREE.Vector3(
        track.xs[i] - track.tx[i] * back + track.nx[i] * side,
        track.ys[i] + up,
        track.zs[i] - track.tz[i] * back + track.nz[i] * side
    );

    return {
        chase: at(8.8, 0, 3.35),
        cockpit: at(0, 0, 1.05),
        'roadside right': at(0, 60, 6),
        'roadside left': at(0, -60, 6),
        helicopter: at(75, 40, 55),
    };
}

/** @returns {number[]} The rows nearest every `metres` of the lap */
function rowsEvery(track, metres) {
    return Array.from({ length: Math.ceil(track.length / metres) }, (_, k) => Math.round((k * metres) / track.spacing) % track.count);
}

/**
 * A layer's columns as built: the vertices grouped by place, in ring order.
 *
 * @param {THREE.Mesh} mesh
 * @returns {{rows: number, x: number[], z: number[], y: number[][], light: number[][][]}} y and light (rgb) per row, from the foot up
 */
function columnsOf(mesh) {
    const position = mesh.geometry.getAttribute('position');
    const colour = mesh.geometry.getAttribute('color');
    let rows = 1;
    while (rows < position.count && position.getX(rows) === position.getX(0) && position.getZ(rows) === position.getZ(0)) {
        rows++;
    }
    const x = [];
    const z = [];
    const y = [];
    const light = [];
    for (let v = 0; v < position.count; v += rows) {
        x.push(position.getX(v));
        z.push(position.getZ(v));
        y.push(Array.from({ length: rows }, (_, r) => position.getY(v + r)));
        light.push(Array.from({ length: rows }, (_, r) => [colour.getX(v + r), colour.getY(v + r), colour.getZ(v + r)]));
    }

    return { rows, x, z, y, light };
}

/**
 * What a level ray from the ring's inside meets on a layer.
 *
 * @param {{x: number[], z: number[], y: number[][]}} columns
 * @param {number} ox  The camera in the layer's own space
 * @param {number} oz
 * @param {number} turn  Direction, radians, 0 = +z
 * @returns {{distance: number, top: number, column: number}|null}
 */
function meet({ x, z, y }, ox, oz, turn) {
    const [ux, uz] = [Math.sin(turn), Math.cos(turn)];
    const n = x.length;
    // The columns go round by azimuth, nearly evenly: start at the one in that direction.
    const guess = Math.floor((THREE.MathUtils.euclideanModulo(turn, 2 * Math.PI) / (2 * Math.PI)) * n);
    for (let step = 0; step < n; step++) {
        const a = THREE.MathUtils.euclideanModulo(guess + (step % 2 === 0 ? step / 2 : -(step + 1) / 2), n);
        const b = (a + 1) % n;
        const [ax, az, bx, bz] = [x[a] - ox, z[a] - oz, x[b] - ox, z[b] - oz];
        const [ca, cb] = [ax * uz - az * ux, bx * uz - bz * ux];
        if (ca * cb > 0 || ax * ux + az * uz <= 0 || ca === cb) {
            continue;
        }
        const k = ca / (ca - cb);
        const top = (c) => y[c][y[c].length - 1];

        return { distance: (ax + (bx - ax) * k) * ux + (az + (bz - az) * k) * uz, top: top(a) + (top(b) - top(a)) * k, column: k < 0.5 ? a : b };
    }

    return null;
}

const isGlow = (mesh) => mesh.name === 'backdrop-glow';
const isWindows = (mesh) => mesh.material.map !== null;
/** The horizon's own colour: what the scene's fog makes of the ground in front of the ring. */
const isFog = (light) => light.every((value) => value === 1);
/** The horizon's hue at any brightness: the fog, or a mist's upper line. No layer's own colour is grey. */
const isMist = ([r, g, b]) => r === g && g === b;

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

// ─── A whole ring ───────────────────────────────────────────────────────────

check(`the ring is whole from every 100 m of all ${SLUGS.length} laps: ${NEAREST}–${FARTHEST} m in every direction, from every camera`, () => {
    const seen = { nearest: Infinity, farthest: 0 };
    for (const slug of SLUGS) {
        const track = trackFor(slug);
        const backdrop = build(slug);
        const layers = backdrop.group.children.map((mesh) => ({ mesh, columns: columnsOf(mesh), position: mesh.geometry.getAttribute('position') }));
        for (const i of rowsEvery(track, 100)) {
            for (const [name, position] of Object.entries(camerasAt(track, i))) {
                backdrop.update({ position });
                for (const layer of layers) {
                    const offset = backdrop.group.position.clone().add(layer.mesh.position).sub(position);
                    for (let v = 0; v < layer.position.count; v++) {
                        const distance = Math.hypot(layer.position.getX(v) + offset.x, layer.position.getY(v) + offset.y, layer.position.getZ(v) + offset.z);
                        assert.ok(distance >= NEAREST && distance <= FARTHEST, `${slug} ${i * track.spacing} m, ${name}: ${layer.mesh.name} at ${distance.toFixed(0)} m`);
                        seen.nearest = Math.min(seen.nearest, distance);
                        seen.farthest = Math.max(seen.farthest, distance);
                    }
                    if (name !== 'chase') {
                        continue;
                    }
                    for (let degrees = 0; degrees < 360; degrees += 2) {
                        const hit = meet(layer.columns, -offset.x, -offset.z, THREE.MathUtils.degToRad(degrees));
                        assert.ok(hit !== null && hit.distance >= NEAREST && hit.distance <= FARTHEST, `${slug} ${i * track.spacing} m: ${layer.mesh.name} is missing at ${degrees}°`);
                    }
                }
            }
        }
        backdrop.dispose();
    }
    console.log(`    from ${seen.nearest.toFixed(0)} to ${seen.farthest.toFixed(0)} m`);
});

check('before the first update the ring already stands round the car (the still frame behind „Карай“)', () => {
    for (const slug of SLUGS) {
        const track = trackFor(slug);
        const backdrop = build(slug);
        /** The farthest a layer lies from the chase camera at one row, all round or only ahead. */
        const farthest = (mesh, row, ahead) => {
            const eye = camerasAt(track, row).chase;
            const { x, z } = columnsOf(mesh);
            const far = x.map((value, c) => [value + backdrop.group.position.x - eye.x, z[c] + backdrop.group.position.z - eye.z])
                .filter(([dx, dz]) => !ahead || dx * track.tx[row] + dz * track.tz[row] > 0);

            return Math.max(...far.map(([dx, dz]) => Math.hypot(dx, dz)));
        };
        for (const mesh of backdrop.group.children) {
            // A race starts from the grid, up to 314 m further on: whole in front of the camera.
            for (const [where, row, ahead] of [['solo', soloSpawnIndex(track), false], ['first on the grid', gridSlot(track, 0).index, true], ['last on the grid', gridSlot(track, 21).index, true]]) {
                const far = farthest(mesh, row, ahead);
                assert.ok(far <= FARTHEST, `${slug}, ${where}: ${mesh.name} at ${far.toFixed(0)} m`);
            }
        }
        backdrop.dispose();
    }
});

check('mesh.js hands the ring the camera of every frame', () => {
    assert.match(read('resources/js/game/mesh.js'), /backdrop\.update\?\.\(camera\);/);
});

check('the ring falls a little behind the camera and never runs ahead of it: 4 to 12 m of every 100', () => {
    for (const slug of ['monaco', 'jeddah', 'spa']) {
        const track = trackFor(slug);
        const backdrop = build(slug);
        const lag = (x) => {
            backdrop.update({ position: new THREE.Vector3(x, track.ys[0], track.zs[0]) });

            return x - backdrop.group.position.x;
        };
        const behind = lag(track.xs[0] + 100) - lag(track.xs[0]);
        assert.ok(behind > 4 && behind < 12, `${slug}: 100 m on, the ring is ${behind.toFixed(1)} m behind`);
        backdrop.dispose();
    }
});

check('a draw without an update has the sky\'s level too: the photograph lands after the build, and the warm-up draws the still frame behind „Карай“', () => {
    const before = drawnSky('silverstone', { photo: false });
    const backdrop = build('silverstone');
    backdrop.update({ position: new THREE.Vector3() });
    const material = backdrop.group.children[0].material;
    const procedural = material.color.r;
    before.dispose();
    const after = drawnSky('silverstone');
    // three r180 WebGLRenderer renderObject: before every draw, so before the colour is uploaded.
    material.onBeforeRender();
    const { x, y, z } = FOG_UNIFORMS.uFogHorizon.value;
    assert.deepEqual(material.color.toArray(), [x, y, z]);
    assert.ok(procedural / material.color.r > 1.5, `the photograph's horizon is much darker (${procedural.toFixed(2)} to ${material.color.r.toFixed(2)}), or this proves nothing`);
    after.dispose();
    backdrop.dispose();
});

/**
 * The glow strip's colour in a direction, or null above its last row.
 *
 * @param {{rows: number, x: number[], z: number[], y: number[][], light: number[][][]}} columns
 * @param {number} turn
 * @param {number} slope  Tangent of the elevation
 * @returns {number[]|null}
 */
function glowAt({ rows, x, z, y, light }, turn, slope) {
    const c = Math.round((turn / (2 * Math.PI)) * x.length) % x.length;
    const height = slope * Math.hypot(x[c], z[c]);
    for (let r = 1; r < rows; r++) {
        if (height <= y[c][r]) {
            const k = THREE.MathUtils.clamp((height - y[c][r - 1]) / (y[c][r] - y[c][r - 1]), 0, 1);

            return light[c][r - 1].map((value, n) => value + (light[c][r][n] - value) * k);
        }
    }

    return null;
}

// ─── The night's glow ───────────────────────────────────────────────────────

check('the glow stands on the six night circuits only, and ends in the night sky\'s own colour: no edge', () => {
    for (const slug of SLUGS) {
        const backdrop = build(slug);
        const glow = backdrop.group.children.find(isGlow);
        assert.equal(Boolean(glow), NIGHT.includes(slug), slug);
        if (glow) {
            const track = trackFor(slug);
            // nightFlood.js's dome (weatherSky.js); without visuals v2 the Preetham sky, held below.
            const sky = ([, y]) => nightSkyAt(y);
            const columns = columnsOf(glow);
            for (const i of rowsEvery(track, 500)) {
                for (const position of Object.values(camerasAt(track, i))) {
                    backdrop.update({ position });
                    for (let c = 0; c < columns.x.length; c += 7) {
                        const top = new THREE.Vector3(columns.x[c], columns.y[c].at(-1), columns.z[c]).add(backdrop.group.position).add(glow.position).sub(position).normalize();
                        const drawn = luma(columns.light[c].at(-1));
                        const real = luma(sky(top.toArray()));
                        assert.ok(Math.abs(drawn / real - 1) <= 0.03, `${slug}: the glow's last row is ${(drawn / real).toFixed(3)}× the sky behind it`);
                    }
                }
            }
            for (const light of columns.light) {
                const rows = light.map(luma);
                assert.ok(rows.every((value, r) => r === 0 || value <= rows[r - 1]), `${slug}: the glow only fades upwards`);
            }
            const old = build(slug, { visualsV2: false });
            const last = columnsOf(old.group.children.find(isGlow)).light[0].at(-1);
            const night = PRESETS.night;
            const preetham = preethamRadiance(night.sky, night.skyElevation, circuitFor(slug).atmosphere.sunAzimuth)([Math.cos(Math.atan(0.2)), Math.sin(Math.atan(0.2)), 0]);
            assert.ok(Math.abs(luma(last) / luma(preetham) - 1) <= 0.03, `${slug}, visuals v2 off: the glow ends in the Preetham sky`);
            old.dispose();
        }
        backdrop.dispose();
    }
});

// ─── Programs, faces, budgets ───────────────────────────────────────────────

check('every layer is one unlit program (vertex colours, both sides, no fog, no map), the lit windows one more on the four night skylines', () => {
    assert.deepEqual(LIT_SKYLINES.sort(), ['jeddah', 'marina_bay', 'vegas', 'yas_marina']);
    withCanvas(() => {
        for (const slug of SLUGS) {
            for (const lowPower of [false, true]) {
                const backdrop = build(slug, { lowPower });
                const windows = backdrop.group.children.filter(isWindows);
                assert.equal(windows.length, LIT_SKYLINES.includes(slug) ? 2 : 0, `${slug}: lit window layers`);
                for (const mesh of backdrop.group.children) {
                    const material = mesh.material;
                    const what = `${slug}: ${mesh.name}`;
                    assert.equal(material.type, 'MeshBasicMaterial', what);
                    // W5's phone merges single out a fogged ring (mesh.js after buildBackdrop); there is none.
                    assert.equal(material.fog, false, `${what}: the scene's fog is complete out there`);
                    assert.equal(material.side, THREE.DoubleSide, what);
                    assert.equal(material.vertexColors, !isWindows(mesh), what);
                    assert.equal(material.transparent, isWindows(mesh), what);
                    assert.equal(material.alphaTest, 0, what);
                    assert.equal(mesh.isInstancedMesh === true || mesh.isBatchedMesh === true, false, what);
                    assert.equal(Object.hasOwn(material, 'onBeforeCompile') || Object.hasOwn(material, 'customProgramCacheKey'), false, `${what}: no patch`);
                    assert.equal(Boolean(mesh.geometry.getAttribute('uv')), LIT_SKYLINES.includes(slug) && mesh.name !== 'backdrop-glow', `${what}: map coordinates only where windows are lit`);
                }
                backdrop.dispose();
            }
        }
    });
});

check('woods and near hills rise out of the fogged ground: at the ground line they have a part of its colour (15 to 80 %), at the top none', () => {
    for (const slug of SLUGS.filter((circuit) => !MISTY.includes(circuit))) {
        const backdrop = build(slug);
        const ground = groundLevel(trackFor(slug), circuitFor(slug));
        for (const mesh of backdrop.group.children) {
            const { y, light } = columnsOf(mesh);
            const misty = mesh.name === 'backdrop-woods' || mesh.name === 'backdrop-ridge-0';
            light.forEach((rows, c) => {
                assert.equal(isFog(rows[0]), misty, `${slug}: ${mesh.name}`);
                // Hills under 18 m, at the edge of a sea alone, are lower than their own mist.
                if (misty && !(slug in SEAS && y[c].at(-1) - ground < 18)) {
                    const left = (y[c][1] - ground) / (y[c][1] - y[c][0]);
                    assert.ok(left >= 0.15 && left <= 0.8 && !isMist(rows[1]), `${slug}: ${mesh.name} keeps ${left.toFixed(2)} of the mist at the ground line`);
                }
            });
        }
        backdrop.dispose();
    }
});

check('on the misty circuits every layer stands in the fog up to one line, and what ends in it has no dark edge; what rises over it has its own colour', () => {
    assert.deepEqual([...MISTY].sort(), ['albert_park', 'rodriguez', 'shanghai', 'spa', 'suzuka']);
    for (const slug of MISTY) {
        const ground = groundLevel(trackFor(slug), circuitFor(slug));
        const line = mistLine(slug);
        const seen = { inside: 0, over: 0 };
        for (const lowPower of [false, true]) {
            const backdrop = build(slug, { lowPower });
            for (const mesh of backdrop.group.children) {
                assert.notEqual(mesh.name, 'backdrop-woods', `${slug}: the mist would swallow them`);
                const { rows, y, light } = columnsOf(mesh);
                assert.equal(rows, 3, `${slug}: ${mesh.name}`);
                light.forEach(([foot, upper, top], c) => {
                    const height = y[c][2] - ground;
                    const what = `${slug}: ${mesh.name}, ${height.toFixed(0)} m high`;
                    assert.ok(isFog(foot) && y[c][0] < ground, `${what}: the fog's own colour under the ground line`);
                    assert.ok(isMist(upper) && upper[0] < 1 && Math.abs(y[c][1] - ground - Math.min(line, height)) < 0.01, `${what}: the mist's line`);
                    if (height <= line) {
                        assert.ok(top.every((value, n) => Math.abs(value - upper[n]) < 1e-6), `${what}: a dark edge in the mist`);
                        seen.inside++;
                    } else if (height > line + 25) {
                        assert.ok(!isMist(top) && luma(top) < luma(upper), `${what}: its own colour`);
                        seen.over++;
                    }
                });
            }
            backdrop.dispose();
        }
        assert.ok(seen.over > 100, `${slug}: hills or towers rise out of the mist (${seen.over} columns, ${seen.inside} end in it)`);
    }
});

check('what the fog has turned white melts into the ring of the misty circuits: their tallest trees by any part of the lap 700 to 1,200 m away', () => {
    const lines = [];
    for (const slug of MISTY) {
        const track = trackFor(slug);
        // vegetation.js: 8.9 m, up to a quarter more, times the circuit's scale.
        const tree = 11 * CIRCUITS[slug].look.treeScale;
        // On desktop the fog's one brightness outshines the photograph's sky away from the sun, so a step stays there with any ring.
        for (const [tier, lowPower, limit, wanted] of [['phone', true, 0.15, 0.9], ['desktop', false, 0.2, 0.5]]) {
            const sky = drawnSky(slug, { lowPower });
            const backdrop = build(slug, { lowPower });
            const layers = backdrop.group.children.map(columnsOf);
            const zenith = Object.values(FOG_UNIFORMS.uFogZenith.value);
            const steps = [];
            for (const i of rowsEvery(track, track.length / 24)) {
                const eye = camerasAt(track, i).chase;
                backdrop.update({ position: eye });
                const horizon = backdrop.group.children[0].material.color.toArray();
                const centre = backdrop.group.position;
                for (const j of rowsEvery(track, 40)) {
                    const [dx, dz] = [track.xs[j] - eye.x, track.zs[j] - eye.z];
                    const distance = Math.hypot(dx, dz);
                    if (distance < 700 || distance > 1200) {
                        continue;
                    }
                    for (const share of [0.25, 0.5, 0.75, 1]) {
                        const slope = (track.ys[j] + share * tree - eye.y) / distance;
                        const behind = layerBehind(layers, eye, centre, Math.atan2(dx, dz), slope);
                        if (behind === null) {
                            continue;
                        }
                        // atmosphere.js FOG_FRAGMENT: the horizon low, the zenith upwards.
                        const high = THREE.MathUtils.clamp(3 * Math.sin(Math.atan(slope)), 0, 1);
                        const thing = onScreen(horizon.map((value, n) => value + (zenith[n] - value) * high), sky.exposure);
                        steps.push(thing - onScreen(behind.map((value, n) => value * horizon[n]), sky.exposure));
                    }
                }
            }
            const melted = steps.filter((step) => step < limit).length / steps.length;
            lines.push(`${slug} ${tier} ${(100 * melted).toFixed(0)} %`);
            assert.ok(steps.length > 500 && melted >= wanted, `white shapes before the ring: only ${lines.at(-1)} less than ${limit} brighter than it, ${100 * wanted} % wanted`);
            backdrop.dispose();
            sky.dispose();
        }
    }
    console.log(`    less than 0.15 (phone) and 0.2 (desktop) brighter on the screen than the ring behind: ${lines.join(', ')}`);
});

/**
 * The ring's colour in a direction (shares of the horizon): the nearest layer that stands there.
 *
 * @param {Array<{x: number[], z: number[], y: number[][], light: number[][][]}>} layers  From near to far
 * @param {THREE.Vector3} eye
 * @param {THREE.Vector3} centre  The ring's own position
 * @param {number} turn
 * @param {number} slope  Tangent of the elevation
 * @returns {number[]|null}
 */
function layerBehind(layers, eye, centre, turn, slope) {
    for (const columns of layers) {
        const hit = meet(columns, eye.x - centre.x, eye.z - centre.z, turn);
        const height = eye.y + slope * hit.distance;
        const [y, light] = [columns.y[hit.column], columns.light[hit.column]];
        const r = y.findIndex((value) => height <= value);
        if (r > 0) {
            const k = (height - y[r - 1]) / (y[r] - y[r - 1]);

            return light[r - 1].map((value, n) => value + (light[r][n] - value) * k);
        }
    }

    return null;
}

check('a start in the rain or under clouds lights the ring evenly; a clear one leaves it dark away from the sun; the rescue tier always, whose clouded sky keeps a bright sun', () => {
    /** The darkest direction of the far ridge's crest against the brightest, where it stands clear of any mist. */
    const evenness = (slug, sky, options = {}) => {
        drawnSky(slug, sky).dispose();
        const backdrop = build(slug, { lowPower: sky.lowPower, ...options });
        const clear = groundLevel(trackFor(slug), circuitFor(slug)) + (MISTY.includes(slug) ? mistLine(slug) + 25 : 0);
        const { y, light: rows } = columnsOf(backdrop.group.children.find((mesh) => mesh.name === 'backdrop-ridge-2'));
        const light = rows.filter((_, c) => y[c].at(-1) > clear).map((column) => luma(column.at(-1)));
        backdrop.dispose();

        return Math.min(...light) / Math.max(...light);
    };
    for (const lowPower of [false, true]) {
        const [dry, wet, clouds] = [evenness('red_bull_ring', { lowPower }), evenness('red_bull_ring', { lowPower, wet: true }), evenness('spa', { lowPower })];
        assert.ok(dry < 0.62 && wet > 0.75 && clouds > 0.75, `${lowPower ? 'phone' : 'desktop'}: clear ${dry.toFixed(2)}, rain ${wet.toFixed(2)}, clouds ${clouds.toFixed(2)}`);
        assert.ok(evenness('spa', { lowPower, rescue: true }, { rescue: true }) < 0.45, 'rescue');
    }
});

check('what stands in an arc stands there: the seas of five circuits, the town in the south of Zandvoort, a city glow over the south of Losail', () => {
    const shown = (mesh, ground) => {
        const { x, z, y } = columnsOf(mesh);

        return x.map((value, c) => ({ off: THREE.MathUtils.radToDeg(Math.atan2(value, z[c])), up: y[c].at(-1) - ground })).filter(({ up }) => up > 0.5);
    };
    const away = (degrees, azimuth) => Math.abs(((degrees - azimuth + 540) % 360) - 180);
    assert.deepEqual(SLUGS.filter((slug) => build(slug).group.children.some(({ name }) => name === 'backdrop-sea')).sort(), Object.keys(SEAS).sort(), 'the circuits with a sea on the ring');
    for (const [slug, name, azimuth, half] of [...Object.entries(SEAS).map(([slug, arc]) => [slug, 'backdrop-sea', ...arc]), ['zandvoort', 'backdrop-skyline-far', 0, 35], ['losail', 'backdrop-skyline-far', 10, 45]]) {
        const backdrop = build(slug);
        const mesh = backdrop.group.children.find((child) => child.name === name);
        const columns = shown(mesh, groundLevel(trackFor(slug), circuitFor(slug)));
        assert.ok(columns.length > 10 && columns.every(({ off }) => away(off, azimuth) <= half), `${slug}: ${name}`);
        backdrop.dispose();
    }
    for (const [slug, [azimuth, half]] of Object.entries(SEAS)) {
        const backdrop = build(slug);
        const beach = groundLevel(trackFor(slug), circuitFor(slug)) + 4.5;
        const land = backdrop.group.children.filter((mesh) => /-(dunes|ridge|skyline)-/.test(mesh.name));
        assert.ok(land.length >= 2 && land.some((mesh) => columnsOf(mesh).y.some((rows) => rows.at(-1) > beach + 20)), `${slug}: no land beside the sea`);
        for (const mesh of land) {
            const { x, z, y } = columnsOf(mesh);
            // In the inner half of the arc the sea is alone; a lot of a town may reach a degree over its edge.
            assert.ok(x.every((value, c) => away(THREE.MathUtils.radToDeg(Math.atan2(value, z[c])), azimuth) >= half / 2 - 1 || y[c].at(-1) <= beach), `${slug}: ${mesh.name} hides the sea`);
        }
        backdrop.dispose();
    }
    const glow = columnsOf(build('losail').group.children.find(isGlow));
    const foot = (azimuth) => luma(glow.light[Math.round((azimuth / 360) * glow.x.length) % glow.x.length][0]);
    assert.ok(foot(10) > 1.2 * foot(190), `losail: ${foot(10).toFixed(3)} in the south, ${foot(190).toFixed(3)} in the north`);
});

check('the faces look inwards, where every camera is', () => {
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (const slug of ['spa', 'baku', 'zandvoort', 'losail', 'monza']) {
        const backdrop = build(slug);
        for (const mesh of backdrop.group.children) {
            const position = mesh.geometry.getAttribute('position');
            const index = mesh.geometry.getIndex();
            for (let t = 0; t < index.count; t += 3) {
                a.fromBufferAttribute(position, index.getX(t));
                b.fromBufferAttribute(position, index.getX(t + 1)).sub(a);
                c.fromBufferAttribute(position, index.getX(t + 2)).sub(a);
                const normal = b.cross(c);
                if (normal.lengthSq() > 1e-3) {
                    assert.ok(normal.x * a.x + normal.z * a.z < 0, `${slug}: ${mesh.name}, triangle ${t / 3} looks outwards`);
                }
            }
        }
        backdrop.dispose();
    }
});

check('budgets: at most 7 draws and 7,500 triangles on any circuit', () => {
    const lines = [];
    withCanvas(() => {
        for (const slug of SLUGS) {
            const backdrop = build(slug);
            const triangles = backdrop.group.children.reduce((sum, mesh) => sum + mesh.geometry.getIndex().count / 3, 0);
            const draws = backdrop.group.children.length;
            assert.ok(draws <= 7, `${slug}: ${draws} draws`);
            assert.ok(triangles <= 7500, `${slug}: ${triangles} triangles`);
            assert.equal(backdrop.stats.layers, draws);
            lines.push(`${slug} ${draws}/${triangles}`);
            backdrop.dispose();
        }
    });
    console.log(`    ${lines.join(', ')}`);
});

check('the same ring on every build, another one on another circuit', () => {
    const shape = (slug) => build(slug).group.children.map((mesh) => Buffer.from(mesh.geometry.getAttribute('position').array.buffer).toString('base64')).join();
    for (const slug of ['spa', 'marina_bay', 'bahrain']) {
        assert.equal(shape(slug), shape(slug), slug);
    }
    assert.notEqual(shape('spa'), shape('suzuka'));
});

check('dispose frees every geometry, material and map once', () => {
    withCanvas(() => {
        const backdrop = build('vegas');
        const freed = new Map();
        for (const mesh of backdrop.group.children) {
            for (const resource of [mesh.geometry, mesh.material, mesh.material.map]) {
                if (resource && !freed.has(resource)) {
                    freed.set(resource, 0);
                    resource.addEventListener('dispose', () => freed.set(resource, freed.get(resource) + 1));
                }
            }
        }
        backdrop.dispose();
        backdrop.dispose();
        assert.ok(freed.size >= 5 && [...freed.values()].every((count) => count === 1), [...freed.values()].join());
        assert.equal(backdrop.group.children.length, 0);
    });
});

// ─── The night windows ──────────────────────────────────────────────────────

check('a lit town stands in the sky\'s own glow: grey or warm, never violet, darker than the night sky behind it', () => {
    for (const slug of LIT_SKYLINES) {
        const backdrop = build(slug);
        backdrop.update();
        const mesh = backdrop.group.children.find((one) => one.name === 'backdrop-skyline-far');
        const { r, g, b } = mesh.material.color;
        const color = mesh.geometry.getAttribute('color');
        for (let v = 0; v < color.count; v += 7) {
            const [red, green, blue] = [r * color.getX(v), g * color.getY(v), b * color.getZ(v)];
            assert.ok(red >= green && green >= blue * 0.95 && red < 0.0792, `${slug}: ${[red, green, blue].map((c) => c.toFixed(3)).join(', ')}`);
        }
        backdrop.dispose();
    }
});

check('the window map: sharp dots in 128 px on desktop, soft ones of about the same light in 64 px on phones', () => {
    withCanvas((maps) => {
        for (const [lowPower, size, filter] of [[false, 128, THREE.NearestFilter], [true, 64, THREE.LinearFilter]]) {
            maps.length = 0;
            const backdrop = build('marina_bay', { lowPower });
            const windows = backdrop.group.children.filter(isWindows);
            assert.equal(new Set(windows.map((mesh) => mesh.material.map)).size, 1, 'one map for both layers');
            const [map] = maps;
            assert.deepEqual([map.canvas.width, map.canvas.height], [size, size]);
            assert.equal(windows[0].material.map.magFilter, filter);
            const mean = map.light.reduce((sum, value) => sum + value, 0) / map.light.length;
            assert.ok(mean > 0.003 && mean < 0.013, `mean ${mean.toFixed(4)}: at 5 % the whole city glowed pale`);
            backdrop.dispose();
        }
    });
});

/**
 * Runs `test` with a document whose canvases keep the light of what is painted on them (relative, 0..1 a pixel).
 *
 * @param {(maps: Array<{canvas: object, light: Float64Array}>) => void} test
 */
function withCanvas(test) {
    const maps = [];
    const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    globalThis.document = {
        createElement() {
            const canvas = { width: 0, height: 0 };
            const entry = { canvas, light: null };
            const ctx = {
                fillStyle: '#000',
                globalAlpha: 1,
                fillRect(x, y, w, h) {
                    entry.light ??= new Float64Array(canvas.width * canvas.height);
                    const channels = ctx.fillStyle.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
                    const value = ctx.fillStyle.startsWith('rgb') ? (channels[0] + channels[1] + channels[2]) / 765 : 0;
                    for (let py = y; py < y + h; py++) {
                        for (let px = x; px < x + w; px++) {
                            const k = py * canvas.width + px;
                            // sRGB canvas, source-over: the blend is in encoded values.
                            const under = entry.light[k] <= 0.0031308 ? entry.light[k] * 12.92 : 1.055 * entry.light[k] ** (1 / 2.4) - 0.055;
                            entry.light[k] = linear(under + (value - under) * ctx.globalAlpha);
                        }
                    }
                },
            };
            canvas.getContext = () => ctx;
            maps.push(entry);

            return canvas;
        },
    };
    try {
        test(maps);
    } finally {
        delete globalThis.document;
    }
}

// ─── Nothing brighter than the sky just above it ────────────────────────────

check('no layer is brighter than the sky just above it: every direction, every sky the game draws', () => {
    const day = [
        { name: 'desktop', sky: {} },
        { name: 'desktop, rain', sky: { wet: true } },
        { name: 'desktop, no photograph', sky: { photo: false } },
        { name: 'desktop, the rain begins', sky: { wet: true, photo: false }, builtUnder: {} },
        { name: 'desktop, the rain ends', sky: { photo: false }, builtUnder: { wet: true } },
        { name: 'desktop, visuals v2 off', sky: { visualsV2: false } },
        { name: 'desktop rescue, no photograph', sky: { rescue: true, photo: false }, rescue: true },
        { name: 'desktop rescue, rain, no photograph', sky: { rescue: true, wet: true, photo: false }, rescue: true },
        { name: 'phone', sky: { lowPower: true } },
        { name: 'phone, rain', sky: { lowPower: true, wet: true } },
        { name: 'phone, the rain begins', sky: { lowPower: true, wet: true }, builtUnder: { lowPower: true } },
        { name: 'phone, the rain ends', sky: { lowPower: true }, builtUnder: { lowPower: true, wet: true } },
        { name: 'phone, visuals v2 off', sky: { lowPower: true, visualsV2: false } },
        { name: 'phone rescue', sky: { lowPower: true, rescue: true }, rescue: true },
        { name: 'phone rescue, rain', sky: { lowPower: true, rescue: true, wet: true }, rescue: true },
    ];
    const night = [{ name: 'desktop', sky: {} }, { name: 'phone, rain', sky: { lowPower: true, wet: true } }];
    /** The highest share of the sky's brightness, by circuit and sky. */
    const highest = new Map();
    for (const slug of SLUGS) {
        const track = trackFor(slug);
        for (const { name, sky: options, builtUnder = options, rescue = false } of NIGHT.includes(slug) ? night : day) {
            const found = { share: 0, where: '' };
            highest.set(`${slug}, ${name}`, found);
            // The ring is built once, under the sky of the start; the weather may change after that.
            drawnSky(slug, builtUnder).dispose();
            const backdrop = build(slug, { lowPower: options.lowPower, rescue, visualsV2: options.visualsV2 });
            const sky = drawnSky(slug, options);
            const layers = backdrop.group.children.filter((mesh) => !isWindows(mesh)).map((mesh) => ({ mesh, columns: columnsOf(mesh) }));
            const glow = layers.find(({ mesh }) => isGlow(mesh));
            for (const i of rowsEvery(track, track.length / 5)) {
                const position = camerasAt(track, i).chase;
                backdrop.update({ position });
                for (const { mesh, columns } of layers.filter((layer) => layer !== glow)) {
                    const { r, g, b } = mesh.material.color;
                    const [ox, oz] = [position.x - backdrop.group.position.x, position.z - backdrop.group.position.z];
                    for (let degrees = 0; degrees < 360; degrees += 5) {
                        const turn = THREE.MathUtils.degToRad(degrees);
                        const hit = meet(columns, ox, oz, turn);
                        const up = hit.top - position.y;
                        if (up <= 0) {
                            continue;
                        }
                        const above = Math.atan2(up, hit.distance) + THREE.MathUtils.degToRad(0.3);
                        const behind = glow && glowAt(glow.columns, turn, Math.tan(above));
                        const over = luma(behind ?? sky.radiance([Math.sin(turn) * Math.cos(above), Math.sin(above), Math.cos(turn) * Math.cos(above)]));
                        // Fog under a layer's top stands before the ground or before the same hill, not before the sky.
                        const heights = columns.y[hit.column];
                        const rows = columns.light[hit.column].filter((light, r) => !isMist(light) || heights[r] > heights.at(-1) - 2);
                        const own = Math.max(...rows.map((c) => luma([c[0] * r, c[1] * g, c[2] * b])))
                            + (LIT_SKYLINES.includes(slug) && mesh.name.includes('skyline') ? WINDOW_MEAN : 0);
                        if (own / over > found.share) {
                            found.share = own / over;
                            found.where = `${mesh.name} at ${degrees}°, ${THREE.MathUtils.radToDeg(above).toFixed(1)}° up, from ${i * track.spacing} m`;
                        }
                    }
                }
            }
            backdrop.dispose();
            sky.dispose();
        }
    }
    const sorted = [...highest].sort(([, a], [, b]) => b.share - a.share).map(([where, found]) => `${where}: ${found.share.toFixed(2)} of the sky (${found.where})`);
    const over = [...highest.values()].filter(({ share }) => share > 1).length;
    assert.equal(over, 0, `brighter than the sky under ${over} skies:\n${sorted.slice(0, over).join('\n')}`);
    console.log(`    the tightest of ${highest.size}: ${sorted.slice(0, 3).join('; ')}`);
});

// ─── The frame ──────────────────────────────────────────────────────────────

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    check(`a frame of the ring allocates nothing on TurboFan (median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the ring's frame allocates ${clean.toFixed(1)} B/call`);
    });
}

/**
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const track = trackFor('losail');
    const backdrop = build('losail');
    const ring = backdrop.group.children[0].material;
    const camera = { position: new THREE.Vector3() };
    const kept = new Array(64).fill(null);

    return (i) => {
        const row = i % track.count;
        camera.position.x = track.xs[row] + 0.25;
        camera.position.y = track.ys[row] + 3.35;
        camera.position.z = track.zs[row] + 0.25;
        backdrop.update(camera);
        ring.onBeforeRender();
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

console.log(`СЕЛФТЕСТ ОК: backdrop, ${checks} checks.`);
