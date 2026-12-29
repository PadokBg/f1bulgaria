/**
 * Car descriptors on every rig kind (living cockpit CHASSIS, lead decision
 * L3; car wave 4): car.js attaches `rig.descriptors` in buildCar (the
 * procedural stand-in), attachCarTemplate (the player; attachCarModel once
 * the GLB is in), buildOpponentRigFromTemplate and buildGhostRigFromTemplate,
 * from the „Падок P26" template's `extras.padok` and what carModel measures
 * on its LOD0 meshes.
 *
 * - The shipped padok-car.glb (lib/car-template.mjs): this test measures the
 *   LOD0 lamp centroids per light id (COLOR_0.B · 8 of the `lights` mesh)
 *   and the LOD0 AABB itself and holds carModel's template.lightCentroids
 *   and template.bounds to them; padokDescriptors on the template: the
 *   lamps are those centroids (the RIS on the centreline, the endplates
 *   L / R, the two amber mirror lights ahead of the eye facing outboard),
 *   the cooling plume starts at anchors.cooling on the engine cover's exit
 *   panel (errata E29), the bounds are the measured box, the LOD tables
 *   carry phoneSubject (E26).
 * - fixtures/p26-measured.mjs, the centroids, half sizes and box the other
 *   suites put on their rigs without loading the GLB, equals this
 *   measurement (≤ 0.1 mm): a regenerated car fails here, not silently.
 * - Every rig kind (procedural; player desktop and phone; rival desktop and
 *   phone; the hologram ghost) carries valid descriptors of the right
 *   source, one set per rig; the template rigs' lamps are the centroids.
 * - The procedural stand-in: its own axles, lamps and exhaust; the boot eye
 *   and halo; its rubber on both axles.
 * - The runtime tyre handles are the rig's own front and rear materials
 *   (null on the hologram); refreshTyreMaterials follows per-car clones and
 *   drops per-mesh ones.
 * - No far lamp table: every LOD level shares the descriptors' lamps, and
 *   raceLife draws a rival's at LOD0 and at LOD2 alike.
 * - An unusable extras.padok (another contract, a wheel without a hub, a
 *   lamp id the lights mesh lacks, no exhaust anchor, a TV camera without
 *   its field of view, a missing node) prepares no template (plan W4-2: the
 *   loader resolves null, the procedural car stays): there is no car.glb
 *   fallback any more.
 * - Car wave 5 (W5-10): `cams` on every P26 rig is the contract's
 *   anchors.cams (positions as exported, unit directions, the horizontal
 *   fovDeg); null on the procedural stand-in; validateDescriptors takes null
 *   or a record of valid cameras and rejects a malformed one. carEffects
 *   reads the exhaust anchor only through descriptors.exhaust (the flame) and
 *   hazePoint (the heat haze), raceLife the cooling anchor only through
 *   descriptors.coolingPoint.
 * The pure functions themselves are covered by living-contracts-selftest.
 *
 *   node scripts/game/car-descriptors-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
    attachCarTemplate,
    buildCar,
    buildGhostRigFromTemplate,
    buildOpponentRigFromTemplate,
    CAR_AXLES_DEFAULT,
    refreshTyreMaterials,
    updateCarRig,
    updateRigLod,
} from '../../resources/js/game/car.js';
import {
    HAZE_OFFSET,
    LAMP_ID,
    PROCEDURAL_LAMPS,
    WHEEL_KEYS,
    padokDescriptors,
    validateDescriptors,
} from '../../resources/js/game/carDescriptors.js';
import { loadCarTemplate, prepareCarTemplate } from '../../resources/js/game/carModel.js';
import { DESIGN_EYE_BODY } from '../../resources/js/game/cockpitFraming.js';
import { HALO_TUBES } from '../../resources/js/game/haloOccluders.js';
import { createCarEffects } from '../../resources/js/game/carEffects.js';
import { createRaceLife } from '../../resources/js/game/raceLife.js';
import { LAMP_FLOATS } from '../../resources/js/game/rearLights.js';
import { CAR_GLB_URL, parseWithoutImages } from './lib/car-template.mjs';
import { P26_BOUNDS, P26_LAMP_CENTROIDS, P26_LAMP_HALF_SIZES } from './fixtures/p26-measured.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** Identity check that never prints its operands (three.js objects are huge). */
function same(actual, expected, message) {
    assert.ok(actual === expected, message);
}

/** Every number anywhere inside a plain value is finite. */
function allFinite(value) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(allFinite);
    if (value && typeof value === 'object') return Object.values(value).every(allFinite);
    return true;
}

const near = (a, b, eps) => Math.abs(a - b) <= eps;
const xyz = v => (Array.isArray(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z]);

// ── The shipped GLB, measured here ───────────────────────────────────────
const buffer = readFileSync(CAR_GLB_URL);
const parse = () => parseWithoutImages(buffer);
const measuredScene = await parse();
measuredScene.updateMatrixWorld(true);
const extras = measuredScene.getObjectByName('padok_car').userData.padok;
assert.equal(extras?.contract, 1, 'padok-car.glb carries extras.padok contract 1');

/** The mesh under a contract node (the mesh is an unnamed child, hand-off 1). */
function meshOf(scene, name) {
    let mesh = null;
    scene.getObjectByName(name)?.traverse((object) => {
        if (object.isMesh && mesh === null) mesh = object;
    });
    assert.ok(mesh, `node ${name} has a mesh`);
    return mesh;
}

/** Per light id: the centroid of the LOD0 `lights` mesh's vertices (world = body frame) and their count. */
function measureLamps(scene) {
    const lights = meshOf(scene, 'lights');
    const position = lights.geometry.getAttribute('position');
    const colour = lights.geometry.getAttribute('color');
    const point = new THREE.Vector3();
    const sums = new Map();
    for (let i = 0; i < position.count; i++) {
        const id = Math.round(colour.getZ(i) * 8);
        point.fromBufferAttribute(position, i).applyMatrix4(lights.matrixWorld);
        const sum = sums.get(id) ?? [0, 0, 0, 0];
        sum[0] += point.x;
        sum[1] += point.y;
        sum[2] += point.z;
        sum[3]++;
        sums.set(id, sum);
    }
    return new Map([...sums].map(([id, s]) => [id, [s[0] / s[3], s[1] / s[3], s[2] / s[3]]]));
}

const measuredLamps = measureLamps(measuredScene);
const measuredBounds = new THREE.Box3();
for (const name of extras.nodes.lod0) measuredBounds.expandByObject(meshOf(measuredScene, name), true);

const template = prepareCarTemplate(await parse());
assert.ok(template, 'padok-car.glb prepares as a CarTemplate');

const procedural = buildCar();
const player = buildCar();
attachCarTemplate(player, template, {});
const phone = buildCar();
attachCarTemplate(phone, template, { lowPower: true });
const [firstRival, secondRival] = extras.regions.rivals;
const rival = buildOpponentRigFromTemplate(template, firstRival, { code: 'КОЛ' });
const phoneRival = buildOpponentRigFromTemplate(template, secondRival, { lowPower: true, code: 'ПЕТ' });
const ghost = buildGhostRigFromTemplate(template, 0x66ccff);
const templateRigs = [['player', player], ['player (phone)', phone], ['rival', rival], ['rival (phone)', phoneRival], ['ghost', ghost]];

check('carModel measures what this test measures: the LOD0 lamp centroids per light id (≤ 0.1 mm) and the LOD0 AABB, wheels included (≤ 0.1 mm)', () => {
    assert.deepEqual([...measuredLamps.keys()].sort(), [1, 2, 3, 4, 5], 'light ids 1..5 on the lights mesh');
    for (const [id, centroid] of measuredLamps) {
        const entry = template.lightCentroids.get(id);
        const position = Array.isArray(entry) ? entry : entry.position;
        centroid.forEach((value, axis) => assert.ok(near(position[axis], value, 1e-4), `light ${id}[${axis}]: template ${position[axis]} vs ${value}`));
    }
    const box = [...xyz(template.bounds.min), ...xyz(template.bounds.max)];
    [...measuredBounds.min.toArray(), ...measuredBounds.max.toArray()].forEach((value, index) => assert.ok(near(box[index], value, 1e-4), `bounds[${index}]: template ${box[index]} vs ${value}`));
    console.log(`  rain ${measuredLamps.get(1).map(v => v.toFixed(4))}, endplate L ${measuredLamps.get(2).map(v => v.toFixed(4))}, amber L ${measuredLamps.get(4).map(v => v.toFixed(4))}; `
        + `box ${measuredBounds.min.toArray().map(v => v.toFixed(3))} … ${measuredBounds.max.toArray().map(v => v.toFixed(3))}`);
});

check('fixtures/p26-measured.mjs (the P26 numbers the other suites put on their rigs) is what the GLB measures (≤ 0.1 mm): centroids, half sizes, LOD0 box', () => {
    assert.deepEqual(Object.keys(P26_LAMP_CENTROIDS).map(Number), [...measuredLamps.keys()].sort(), 'one centroid per light id');
    assert.deepEqual(Object.keys(P26_LAMP_HALF_SIZES).map(Number), [...template.lightCentroids.keys()].sort(), 'one half size per light id');
    for (const [id, centroid] of measuredLamps) {
        P26_LAMP_CENTROIDS[id].forEach((value, axis) => assert.ok(near(value, centroid[axis], 1e-4), `fixture light ${id}[${axis}] ${value} vs measured ${centroid[axis]}`));
        P26_LAMP_HALF_SIZES[id].forEach((value, axis) => assert.ok(near(value, template.lightCentroids.get(id).halfSize[axis], 1e-4), `fixture half size ${id}[${axis}] ${value} vs carModel ${template.lightCentroids.get(id).halfSize[axis]}`));
    }
    [...P26_BOUNDS.min, ...P26_BOUNDS.max].forEach((value, index) => {
        const measured = [...measuredBounds.min.toArray(), ...measuredBounds.max.toArray()][index];
        assert.ok(near(value, measured, 1e-4), `fixture bounds[${index}] ${value} vs measured ${measured}`);
    });
});

check('the P26 descriptors on the real template: lamps = the LOD0 centroids (RIS centred, endplates L / R, amber mirror lights ahead of the eye facing outboard), the GLB\'s exhaust, eye, halo and LOD tables', () => {
    const d = padokDescriptors(template.padok, template.lightCentroids, { bounds: template.bounds });
    assert.deepEqual(validateDescriptors(d), []);
    assert.equal(d.source, 'padok');
    assert.deepEqual(d.lamps.map(({ kind, id, side }) => [kind, id, side]),
        [['rain', LAMP_ID.RAIN, 0], ['endplate', LAMP_ID.ENDPLATE_LEFT, 1], ['endplate', LAMP_ID.ENDPLATE_RIGHT, -1], ['mirror', LAMP_ID.MIRROR_LEFT, 1], ['mirror', LAMP_ID.MIRROR_RIGHT, -1]]);
    for (const lamp of d.lamps) {
        lamp.position.forEach((value, axis) => assert.ok(near(value, measuredLamps.get(lamp.id)[axis], 1e-4), `${lamp.kind} ${lamp.id}: the measured centroid`));
        assert.ok(lamp.halfSize.every(v => v > 0 && v < 0.1), `${lamp.kind} ${lamp.id}: a lit area of ${lamp.halfSize} m`);
    }
    const mirrors = d.lamps.filter(lamp => lamp.kind === 'mirror');
    assert.deepEqual(mirrors.map(lamp => lamp.axis), [[1, 0, 0], [-1, 0, 0]], 'amber faces outboard');
    assert.ok(mirrors.every(lamp => lamp.position[2] > d.eye.design[2]), 'the mirror lights sit ahead of the eye');
    const rain = d.lamps[0];
    assert.ok(rain.position[2] < d.wheels.rl.hub[2] - 0.5 && Math.abs(rain.position[0]) < 1e-3, 'the RIS at the tail, on the centreline');
    assert.deepEqual(d.exhaust.position, [...extras.anchors.exhaust.pos]);
    for (let i = 0; i < 3; i++) {
        assert.ok(near(d.hazePoint[i], d.exhaust.position[i] + HAZE_OFFSET.along * d.exhaust.direction[i] + (i === 1 ? HAZE_OFFSET.up : 0), 1e-12), 'the haze point follows the exhaust');
    }
    assert.deepEqual(d.eye.design, [...extras.eye.design]);
    assert.equal(d.halo.tubes.full.length, extras.halo.tubes.full.length);
    assert.equal(d.halo.tubes.low.length, extras.halo.tubes.low.length);
    assert.deepEqual(d.halo.helmet.eyeOffset, [...extras.eye.designEyeOffset]);
    assert.ok(d.haloPillar && d.haloPillar.top[1] > d.haloPillar.foot[1], 'the pillar from halo.tubes');
    for (const key of WHEEL_KEYS) assert.deepEqual(d.wheels[key].hub, [...extras.wheels[key].hub], `${key}: the extras' hub`);
    assert.deepEqual(d.lods.phoneSubject, [15, 60], 'E26: the phone TV subject table');
    assert.deepEqual(d.lods.desktop, [...extras.lods.desktop]);
    assert.deepEqual(d.lods.phone, [...extras.lods.phone]);
});

check('E29 cooling anchor and the measured bounds: the plume starts at anchors.cooling.pos on the exit panel (≤ 4 cm from a body vertex), inside the measured LOD0 box', () => {
    const d = padokDescriptors(template.padok, template.lightCentroids, { bounds: template.bounds });
    assert.deepEqual(d.coolingPoint, [...extras.anchors.cooling.pos]);
    const body = meshOf(measuredScene, 'body');
    const position = body.geometry.getAttribute('position');
    const point = new THREE.Vector3();
    const cooling = new THREE.Vector3(...d.coolingPoint);
    let nearest = Infinity;
    for (let i = 0; i < position.count; i++) {
        nearest = Math.min(nearest, point.fromBufferAttribute(position, i).applyMatrix4(body.matrixWorld).distanceTo(cooling));
    }
    assert.ok(nearest < 0.04, `the cooling anchor is ${(nearest * 1000).toFixed(1)} mm from the body`);
    assert.ok(d.coolingPoint[2] < d.eye.design[2] && d.coolingPoint[2] > d.exhaust.position[2], 'behind the cockpit, ahead of the exhaust exit');
    assert.deepEqual(d.bounds, { min: xyz(template.bounds.min), max: xyz(template.bounds.max) }, 'the measured LOD0 box');
    assert.ok(d.coolingPoint.every((v, i) => v >= d.bounds.min[i] && v <= d.bounds.max[i]), 'inside the car box');
    console.log(`  cooling ${d.coolingPoint} (${(nearest * 1000).toFixed(1)} mm off the body); box length ${(d.bounds.max[2] - d.bounds.min[2]).toFixed(3)} m`);
});

check('every rig kind carries valid descriptors of the right source, one set per rig; the template rigs\' lamps are the measured centroids', () => {
    for (const [name, rig, source] of [['procedural', procedural, 'procedural'], ...templateRigs.map(([label, rig]) => [label, rig, 'padok'])]) {
        assert.ok(rig.descriptors, `${name}: rig.descriptors`);
        assert.equal(rig.descriptors.source, source, `${name}: source`);
        assert.deepEqual(validateDescriptors(rig.descriptors), [], `${name}: valid`);
        assert.ok(allFinite({ ...rig.descriptors, tyreMaterials: null }), `${name}: every number finite`);
    }
    for (const [name, rig] of templateRigs) {
        for (const lamp of rig.descriptors.lamps) {
            assert.ok(lamp.position.every((v, axis) => near(v, measuredLamps.get(lamp.id)[axis], 1e-4)), `${name}: ${lamp.kind} ${lamp.id} at its centroid`);
        }
        assert.equal(rig.descriptors.lamps.filter(lamp => lamp.kind === 'mirror').length, 2, `${name}: the two amber mirror lights`);
        assert.ok(!('farLamps' in rig) || rig.farLamps === null || rig.farLamps === undefined, `${name}: no far lamp table`);
    }
    const sets = new Set([procedural, ...templateRigs.map(([, rig]) => rig)].map(rig => rig.descriptors));
    assert.equal(sets.size, 1 + templateRigs.length, 'one set per rig (consumers may keep references)');
});

check('car wave 5: cams on every P26 rig are the contract\'s anchors.cams (positions as exported, unit directions, horizontal fovDeg); null on the procedural stand-in', () => {
    const exported = extras.anchors.cams;
    assert.deepEqual(Object.keys(exported).sort(), ['noseL', 'noseR', 'pos1', 'rear', 'tcam'], 'the five P26 cameras');
    const d = padokDescriptors(template.padok, template.lightCentroids, { bounds: template.bounds });
    for (const [name, rig] of [['descriptors', { descriptors: d }], ...templateRigs]) {
        const cams = rig.descriptors.cams;
        assert.deepEqual(Object.keys(cams).sort(), Object.keys(exported).sort(), `${name}: every camera`);
        for (const [camName, cam] of Object.entries(exported)) {
            const got = cams[camName];
            assert.deepEqual(got.position, [...cam.pos], `${name}: ${camName}.position`);
            const length = Math.hypot(cam.dir[0], cam.dir[1], cam.dir[2]);
            got.direction.forEach((value, axis) => assert.ok(near(value, cam.dir[axis] / length, 1e-12), `${name}: ${camName}.direction[${axis}]`));
            assert.ok(near(Math.hypot(...got.direction), 1, 1e-12), `${name}: ${camName}: a unit direction`);
            assert.equal(got.fovDeg, cam.fovDeg, `${name}: ${camName}.fovDeg`);
        }
    }
    assert.ok(d.cams.rear.direction[2] < -0.99 && d.cams.tcam.direction[2] > 0.99, 'the rear camera looks back, the T-cam forward');
    assert.ok(d.cams.noseL.position[0] > 0 && d.cams.noseR.position[0] < 0, 'noseL on the driver\'s left (+X)');
    const sets = new Set(templateRigs.map(([, rig]) => rig.descriptors.cams));
    assert.equal(sets.size, templateRigs.length, 'one record per rig');
    assert.equal(procedural.descriptors.cams, null, 'the procedural stand-in has no car cameras');
    console.log(`  ${Object.entries(d.cams).map(([camName, cam]) => `${camName} ${cam.position.map((v) => v.toFixed(3))}`).join('; ')}`);
});

check('car wave 5: validateDescriptors takes cams null or a record of valid cameras (an empty one too) and rejects a malformed camera', () => {
    const valid = padokDescriptors(template.padok, template.lightCentroids, { bounds: template.bounds });
    const withCams = (cams) => ({ ...valid, cams });
    const tcam = valid.cams.tcam;
    assert.deepEqual(validateDescriptors(withCams(null)), []);
    assert.deepEqual(validateDescriptors(withCams({})), []);
    const malformed = [
        ['a string', 'tcam'],
        ['a number', 7],
        ['a null camera', { tcam: null }],
        ['no position', { tcam: { direction: tcam.direction, fovDeg: 70 } }],
        ['a NaN position', { tcam: { ...tcam, position: [0, NaN, 0] } }],
        ['a two-component position', { tcam: { ...tcam, position: [0, 1] } }],
        ['a direction of length 2', { tcam: { ...tcam, direction: [0, 0, 2] } }],
        ['a zero direction', { tcam: { ...tcam, direction: [0, 0, 0] } }],
        ['fovDeg 10 (the open range\'s floor)', { tcam: { ...tcam, fovDeg: 10 } }],
        ['fovDeg 150 (its ceiling)', { tcam: { ...tcam, fovDeg: 150 } }],
        ['fovDeg as a string', { tcam: { ...tcam, fovDeg: '70' } }],
        ['no fovDeg', { tcam: { position: tcam.position, direction: tcam.direction } }],
    ];
    for (const [label, cams] of malformed) {
        const problems = validateDescriptors(withCams(cams));
        assert.ok(problems.length > 0 && problems.every((problem) => problem.startsWith('cams')), `${label}: ${problems}`);
    }
    assert.deepEqual(validateDescriptors(withCams({ tcam: { ...tcam, fovDeg: 10.5 } })), [], 'just inside the range');
    // From an export: a camera without its field of view, with a zero axis or null is reported; none at all is null.
    const exportWith = (cams) => padokDescriptors({ ...template.padok, anchors: { ...template.padok.anchors, cams } }, template.lightCentroids, { bounds: template.bounds });
    assert.equal(exportWith(undefined).cams, null, 'an export without anchors.cams');
    assert.deepEqual(validateDescriptors(exportWith(undefined)), []);
    assert.ok(validateDescriptors(exportWith({ tcam: { pos: [0, 1, 0], dir: [0, 0, 1] } })).some((problem) => problem.startsWith('cams.tcam')), 'no fovDeg');
    assert.ok(validateDescriptors(exportWith({ tcam: { pos: [0, 1, 0], dir: [0, 0, 0], fovDeg: 70 } })).some((problem) => problem.startsWith('cams.tcam')), 'a zero axis');
    assert.ok(validateDescriptors(exportWith({ tcam: null })).some((problem) => problem.startsWith('cams.tcam')), 'a null entry');
    console.log(`  ${malformed.length} malformed sets rejected, e.g. "${validateDescriptors(withCams(malformed[6][1]))[0]}"`);
});

check('carEffects reads the exhaust anchor only through descriptors.exhaust (the flame) and hazePoint (the heat haze); raceLife the cooling anchor only through descriptors.coolingPoint', () => {
    // The source: no consumer reads the contract's anchors itself.
    const effectsSource = readFileSync('resources/js/game/carEffects.js', 'utf8');
    const lifeSource = readFileSync('resources/js/game/raceLife.js', 'utf8');
    assert.match(effectsSource, /rig\.descriptors\.exhaust\.position/);
    assert.match(effectsSource, /rig\.descriptors\.hazePoint/);
    assert.match(lifeSource, /\.coolingPoint\b/);
    for (const [file, source] of [['carEffects.js', effectsSource], ['raceLife.js', lifeSource]]) {
        assert.doesNotMatch(source, /anchors\s*(\?\.|\.)\s*(exhaust|cooling)/, `${file} reads no anchors.exhaust / anchors.cooling`);
        assert.doesNotMatch(source, /userData\.padok|extras\.padok/, `${file} reads no extras.padok`);
    }
    // The behaviour, on the P26 player: the flame at the exhaust anchor, the haze at hazePoint through the body.
    const car = buildCar();
    attachCarTemplate(car, template, {});
    car.root.position.set(12, 0.3, -40);
    car.root.rotation.y = 0.7;
    car.root.updateMatrixWorld(true);
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 2200);
    camera.position.copy(car.root.localToWorld(new THREE.Vector3(0.4, 2.1, -8.8)));
    camera.lookAt(car.root.position);
    camera.updateMatrixWorld(true);
    const uHaze = { value: new THREE.Vector4() };
    const effects = createCarEffects(car, { camera, gradePass: { uniforms: { uHaze } } });
    const flame = car.body.children.find((child) => child.name === 'exhaust-flame');
    assert.ok(flame, 'the flame hangs on the body');
    assert.deepEqual(flame.position.toArray(), [...extras.anchors.exhaust.pos], 'the flame sits at anchors.exhaust.pos (descriptors.exhaust.position)');
    effects.update(1 / 60, { vForward: 30 }, { brake: 0, throttle: 1 }, { gear: 5, rpm: 10000 }, null, { cameraMode: 'chase' });
    const haze = car.descriptors.hazePoint;
    const expected = car.body.localToWorld(new THREE.Vector3(haze[0], haze[1], haze[2])).project(camera);
    assert.ok(near(uHaze.value.x, expected.x * 0.5 + 0.5, 1e-9) && near(uHaze.value.y, expected.y * 0.5 + 0.5, 1e-9), `the haze at hazePoint (${uHaze.value.x.toFixed(4)}, ${uHaze.value.y.toFixed(4)})`);
    assert.ok(uHaze.value.w > 0, 'and shimmering at speed on throttle');
    const viaAnchor = extras.anchors.exhaust;
    const length = Math.hypot(viaAnchor.dir[0], viaAnchor.dir[1], viaAnchor.dir[2]);
    haze.forEach((value, axis) => assert.ok(near(value, viaAnchor.pos[axis] + HAZE_OFFSET.along * (viaAnchor.dir[axis] / length) + (axis === 1 ? HAZE_OFFSET.up : 0), 1e-12), `hazePoint[${axis}] from anchors.exhaust`));
    assert.deepEqual(car.descriptors.coolingPoint, [...extras.anchors.cooling.pos], 'coolingPoint is anchors.cooling.pos');
    effects.dispose();
    car.dispose();
});

check('the procedural stand-in: its own axles, lamps and exhaust; the boot eye and halo; its rubber on both axles', () => {
    const d = procedural.descriptors;
    assert.deepEqual(d.wheels.fl.hub, [CAR_AXLES_DEFAULT.front.x, CAR_AXLES_DEFAULT.front.y, CAR_AXLES_DEFAULT.front.z], 'fl is the driver\'s left: +X');
    assert.deepEqual(d.wheels.rr.hub, [-CAR_AXLES_DEFAULT.rear.x, CAR_AXLES_DEFAULT.rear.y, CAR_AXLES_DEFAULT.rear.z]);
    for (const key of WHEEL_KEYS) {
        const axle = key[0] === 'f' ? 'front' : 'rear';
        const wheel = procedural.wheels.find(entry => entry.axle === axle && Math.sign(entry.steer.position.x) === (key[1] === 'l' ? 1 : -1));
        assert.ok(new THREE.Vector3(...d.wheels[key].hub).distanceTo(wheel.steer.position) < 1e-9, `${key}: the hub is the rig's wheel pivot`);
    }
    assert.deepEqual(d.lamps.map(lamp => lamp.position), PROCEDURAL_LAMPS.map(lamp => [...lamp.position]));
    assert.ok(d.lamps.every(lamp => lamp.kind !== 'mirror'), 'no amber on the stand-in');
    assert.ok(d.hazePoint[2] < -2.05, 'the haze point is behind the procedural wing');
    assert.deepEqual(d.eye.design, xyz(DESIGN_EYE_BODY), 'the boot design eye');
    assert.equal(d.halo.tubes.full.length, HALO_TUBES.full.length, 'the boot halo tubes');
    assert.ok(d.haloPillar !== null, 'the pillar from the boot tubes');
    assert.deepEqual(d.lods.desktop, [], 'one LOD level');
    const rubber = procedural.wheelMaterials[0];
    same(d.tyreMaterials.front, rubber, 'front: the rubber');
    same(d.tyreMaterials.rear, rubber, 'rear: the rubber');
});

check('tyre materials: the rig\'s own front and rear tyre materials; none on the hologram', () => {
    for (const [name, rig] of templateRigs.filter(([label]) => label !== 'ghost')) {
        const { front, rear } = rig.descriptors.tyreMaterials;
        assert.ok(front && rear && front !== rear, `${name}: one material per axle`);
        same(front, rig.wheels.find(wheel => wheel.axle === 'front').mesh.material, `${name}: front: the front wheels' material`);
        same(rear, rig.wheels.find(wheel => wheel.axle === 'rear').mesh.material, `${name}: rear: the rear wheels' material`);
        assert.ok(rig.wheelMaterials.includes(front) && rig.wheelMaterials.includes(rear), `${name}: owned by the rig (not shared)`);
    }
    assert.ok(player.descriptors.tyreMaterials.front !== rival.descriptors.tyreMaterials.front, 'per car');
    assert.equal(ghost.descriptors.tyreMaterials.front, null, 'the hologram shares its body material');
    assert.equal(ghost.descriptors.tyreMaterials.rear, null);
});

check('refreshTyreMaterials: per-car clones (one per original) become the handles; per-mesh clones leave none', () => {
    const phoneRivalRig = buildCar();
    const cloned = new Map();
    phoneRivalRig.root.traverse((object) => {
        if (!object.isMesh) return;
        let material = cloned.get(object.material);
        if (!material) {
            material = object.material.clone();
            cloned.set(object.material, material);
        }
        object.material = material;
    });
    const before = phoneRivalRig.descriptors.tyreMaterials.front;
    refreshTyreMaterials(phoneRivalRig, cloned);
    const worn = phoneRivalRig.wheels.find(wheel => wheel.axle === 'front').mesh.material;
    assert.ok(before !== worn, 'the clone replaced the original');
    same(phoneRivalRig.descriptors.tyreMaterials.front, worn, 'front: the clone the tyres wear');
    same(phoneRivalRig.descriptors.tyreMaterials.rear, phoneRivalRig.wheels.find(wheel => wheel.axle === 'rear').mesh.material, 'rear: the clone');
    const ghostRig = buildCar();
    ghostRig.root.traverse((object) => {
        if (object.isMesh) object.material = object.material.clone();
    });
    refreshTyreMaterials(ghostRig);
    assert.equal(ghostRig.descriptors.tyreMaterials.front, null);
    assert.equal(ghostRig.descriptors.tyreMaterials.rear, null);
    const plain = buildCar();
    const own = plain.descriptors.tyreMaterials.front;
    refreshTyreMaterials(plain);
    same(plain.descriptors.tyreMaterials.front, own, 'unchanged');
    for (const rig of [phoneRivalRig, ghostRig, plain]) rig.dispose();
});

check('no far lamp table: a P26 rival\'s LOD levels share the descriptors\' lamps, and raceLife draws them at LOD0 and at LOD2 alike', () => {
    const scene = new THREE.Scene();
    const life = createRaceLife({ scene, visualsV2: true, createRaceWear: null });
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1, 0.3);
    camera.lookAt(0, 1, 100);
    camera.updateMatrixWorld(true);
    const car = buildOpponentRigFromTemplate(template, firstRival, {});
    assert.ok(car.lod, 'a desktop rival has LOD levels');
    scene.add(car.root);
    const state = { x: 0, z: 30, heading: 0, vForward: 40, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: 0.3, brakePedal: 0 };
    const opp = { sim: { state, recovering: false, lastProgress: 0.4 }, overtakeActive: false, finishTick: null, rig: car };
    life.attachRival(opp, 0);
    life.setWet(true);
    const ctx = { race: null, sim: { recovering: false }, state: { vForward: 0 }, camera, lit: 0, elapsed: 0, racing: true, reducedMotion: false, motionScale: 1, onboard: false, night: false, wet: true, cutSerial: 0 };
    const drawnAt = (z) => {
        state.z = z;
        updateCarRig(car, state, { height: 0, gradient: 0, bank: 0 }, 1 / 60, { gLong: 0, gLat: 0 });
        car.root.updateMatrixWorld(true);
        updateRigLod(car, camera);
        for (let i = 0; i < 60; i++) life.frame(1 / 60, ctx);
        const inverse = car.body.matrixWorld.clone().invert();
        const array = life.lampMesh.geometry.getAttribute('aLampPos').data.array;
        const points = [];
        for (let i = 0; i < life.lampMesh.count; i++) {
            points.push(new THREE.Vector3(array[i * LAMP_FLOATS], array[i * LAMP_FLOATS + 1], array[i * LAMP_FLOATS + 2]).applyMatrix4(inverse));
        }
        return { points, level: car.lod.level };
    };
    // Moving at 40 m/s: the three rear lenses lit, the amber mirror lights dark.
    const rear = car.descriptors.lamps.filter(lamp => lamp.kind !== 'mirror');
    const matches = (points) => points.length === rear.length && rear.every(lamp => points.some(point => point.distanceTo(new THREE.Vector3(...lamp.position)) < 1e-4));
    const nearCar = drawnAt(10);
    const farCar = drawnAt(140);
    assert.equal(nearCar.level, 0, 'LOD0 at 10 m');
    assert.equal(farCar.level, car.lod.levels.length - 1, 'the last level (LOD2) at 140 m');
    assert.ok(matches(nearCar.points), 'LOD0: the descriptors\' lamps');
    assert.ok(matches(farCar.points), 'LOD2: the same lamps');
    life.dispose();
    car.dispose();
});

{
    // Through the loader itself (W4-2: loadCarTemplate resolves null, never rejects), each case on a fresh
    // parse (preparing disposes the scene's quantized geometry); sequential, as the page caches one promise.
    const loadVia = async (gltf) => {
        const original = GLTFLoader.prototype.load;
        GLTFLoader.prototype.load = (_url, onLoad) => queueMicrotask(() => onLoad(gltf));
        try {
            return await loadCarTemplate();
        } finally {
            GLTFLoader.prototype.load = original;
        }
    };
    const withPadok = (change) => (gltf) => {
        const root = gltf.getObjectByName('padok_car');
        root.userData.padok = change(structuredClone(root.userData.padok));
    };
    const mutations = [
        ['another contract', withPadok(padok => ({ ...padok, contract: 2 }))],
        ['a wheel without a hub', withPadok(padok => ({ ...padok, wheels: { ...padok.wheels, rr: { ...padok.wheels.rr, hub: undefined } } }))],
        ['no exhaust anchor', withPadok(padok => ({ ...padok, anchors: { ...padok.anchors, exhaust: undefined } }))],
        ['a TV camera without its field of view', withPadok(padok => ({ ...padok, anchors: { ...padok.anchors, cams: { ...padok.anchors.cams, tcam: { ...padok.anchors.cams.tcam, fovDeg: undefined } } } }))],
        ['a lamp id the lights mesh lacks', (gltf) => {
            // Light 3 (the right endplate) relabelled as light 2: no centroid for id 3.
            const colour = meshOf(gltf, 'lights').geometry.getAttribute('color');
            for (let i = 0; i < colour.count; i++) {
                if (Math.round(colour.getZ(i) * 8) === 3) colour.setZ(i, 2 / 8);
            }
        }],
        ['a missing node', (gltf) => {
            const controls = gltf.getObjectByName('controls');
            controls.parent.remove(controls);
        }],
    ];
    const cases = [];
    for (const [label, mutate] of mutations) {
        const gltf = await parse();
        mutate(gltf);
        gltf.updateMatrixWorld(true);
        const problems = validateDescriptors(padokDescriptors(gltf.getObjectByName('padok_car').userData.padok, measureLamps(gltf), {}));
        cases.push({ label, result: await loadVia(gltf), problems });
    }
    const control = await loadVia(await parse());
    check('an unusable extras.padok loads no template (plan W4-2: loadCarTemplate resolves null, the procedural car stays; no car.glb fallback)', () => {
        assert.ok(control && control.padok, 'the control: the untouched GLB loads');
        for (const { label, result, problems } of cases) {
            assert.equal(result, null, `${label}: no template`);
            if (label !== 'a missing node') {
                assert.ok(problems.length > 0, `${label}: the validator says why`);
            }
        }
        assert.ok(cases.find(({ label }) => label === 'a lamp id the lights mesh lacks').problems.some(problem => /endplate/.test(problem)), 'a missing endplate is reported');
        console.log(`  ${cases.map(({ label }) => label).join(', ')}: null`);
    });
}

check('plain data: a JSON round trip of every rig\'s descriptors stays valid (no typed arrays, no Infinity)', () => {
    for (const [name, rig] of [['procedural', procedural], ...templateRigs]) {
        const copy = JSON.parse(JSON.stringify({ ...rig.descriptors, tyreMaterials: null }));
        assert.deepEqual(validateDescriptors(copy), [], `${name}: JSON round trip`);
    }
});

for (const rig of [procedural, player, phone, rival, phoneRival, ghost]) rig.dispose();

console.log(`\ncar descriptors: ${checks} checks passed.`);
