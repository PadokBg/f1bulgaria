/**
 * The car rig on „Падок P26" (car wave 4, plan §3.2) against the shipped
 * padok-car.glb: every rig kind (player desktop and phone, rival desktop and
 * phone, ghost, the procedural stand-in) carries valid descriptors; the
 * wheel pivots stand on the extras' hubs (steer → camber → spin, each LOD
 * level's tyre under the one spin pivot); the presentation camber (front
 * 2.5°, rear 1.5°, the top inboard) never touches the state; the uprights'
 * corner matrices follow steer · camber up to the game's full lock, in the
 * same frame and through LOD and rescue-tier switches (none on a phone
 * rival, which never draws LOD0); the
 * suspension links (inboard on the body, outboard on the upright through
 * steer and heave, on the static upright on the rescue tier; 26 per LOD0
 * car, none past LOD0; each section oriented as LOD1 bakes it) as carLinks
 * draws them;
 * the onboard views (bead, headrest and controls hidden, the pillar shown /
 * ghosted / hidden); the rescue-tier swap and back; the shadow proxy = the
 * GLB's shadow_proxy in Game's mesh; the ghost = the LOD1 hologram; draw
 * counts per level; the active aero and the lamp-lens handle per rig kind
 * (car wave 5: every template car steps its own paint's uAero, the hologram
 * and the stand-in have none) and a desktop rival's links by its LOD
 * (W5-7); and no per-frame allocation in updateCarRig,
 * updatePlayerLod, updateRigLod and carLinks.update. Without dyn.life the
 * procedural rig is byte-identical to fixtures/car-rig-baseline.json
 * (recorded before the car-life refactor). The GPU part (headless
 * Chromium, SwiftShader) compiles and draws the player in every view and a
 * rival at each level; --evidence <dir> writes its renders.
 *   node scripts/game/car-rig-selftest.mjs [--no-gpu | --gpu] [--evidence <dir>]
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
    CAMBER_RAD,
    attachCarModel,
    attachCarTemplate,
    buildCar,
    buildCarShadowProxy,
    buildGhostRigFromTemplate,
    buildOpponentRigFromTemplate,
    resetCarAero,
    setCarShadowProxyGeometry,
    templateResources,
    updateCarRig,
    updatePlayerLod,
    updateRigLod,
} from '../../resources/js/game/car.js';
import { AERO_OUT } from '../../resources/js/game/carAero.js';
import { WHEEL_KEYS, validateDescriptors } from '../../resources/js/game/carDescriptors.js';
import { createLife } from '../../resources/js/game/carLife.js';
// From carLinks.js itself: car.js' re-export goes when the links become a lazy chunk (car wave 5, INT).
import { LINK_CARS, LINKS_PER_CAR, createCarLinks } from '../../resources/js/game/carLinks.js';
import { HALO_GHOST_ORDER, carMaterialState, loadCarTemplate } from '../../resources/js/game/carModel.js';
import { lightColours } from '../../resources/js/game/carPaint.js';
import { CAR } from '../../resources/js/game/physics.js';
import { RACE_OPPONENTS } from '../../resources/js/game/race.js';
import { baselineDrive } from './fixtures/car-rig-baseline-drive.mjs';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { CAR_GLB_URL, loadShippedCarTemplate, parseWithoutImages } from './lib/car-template.mjs';
import { encodePng, findChromium, runGpuHarness } from './lib/gpu-harness.mjs';

/** car.js's blur-disc range (not exported). */
const BLUR_OMEGA_MIN = 25;
const BLUR_OMEGA_MAX = 90;
/** car.js ACKERMANN_INNER */
const ACKERMANN_INNER = 1.15;
/** The rivals' palettes and driver codes the checks build (plan W4-10). */
const RIVAL = { key: 'lazur', code: 'ПЕТ' };
const PHONE_RIVAL = { key: 'dunav', code: 'КОЛ' };
/** The race-rival ghost tint candidate (any colour works here). */
const GHOST_TINT = 0xfc787c;
/** An inboard link pickup may sit this far from the body surface (m). */
const INBOARD_REACH = 0.012;
/** An outboard pickup may stand this far past the tyre's inner face (m): the push rod's ball joint is on it. */
const OUTBOARD_SLACK = 0.01;
/** An outboard pickup may sit this far from its upright's surface (m): the ball joints inside the rim. */
const UPRIGHT_REACH = 0.04;
/**
 * A LOD0 link section may roll this far (degrees) from the one LOD1 bakes.
 * The generator sweeps the chord along the FIA forward of its rake pose
 * (0.885° nose-down, not in the contract), the runtime along the body's own
 * forward; on a steep link that tilt rolls the section by up to 1.43°
 * (rr_lwb_f; with the rake every link agrees within 0.1°). A wrong
 * incidence sign (6°), no incidence (3°) or the body-up basis (22°) fail.
 */
const LOD1_SECTION_ROLL = 2;
/** GPU checks the harness must report. */
const GPU_CHECKS = 6;
/** A double boxed on the young heap (V8, pointer compression). */
const BOXED_DOUBLE = 16;

/** --evidence <dir>: write the GPU renders there as PNGs. */
const EVIDENCE_AT = process.argv.indexOf('--evidence');
const EVIDENCE = EVIDENCE_AT >= 0 ? process.argv[EVIDENCE_AT + 1] : null;

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(await allocationFrame(process.argv[3]));
    process.exit(0);
}

/**
 * Identity check that never prints its operands: a failing assert.equal on
 * two three.js objects makes Node inspect whole scene graphs (gigabytes).
 */
function same(actual, expected, message) {
    assert.ok(actual === expected, message);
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

/** parseWithoutImages' result as GLTFLoader's (scene + parser.json). */
function asGltf(parsed) {
    return parsed?.scene ? parsed : { scene: parsed, parser: { json: null } };
}

// ── The shipped GLB behind the stubbed loader ────────────────────────────
const gltf = asGltf(await parseWithoutImages(readFileSync(CAR_GLB_URL)));
const originalLoad = GLTFLoader.prototype.load;
GLTFLoader.prototype.load = (_url, onLoad) => queueMicrotask(() => onLoad(gltf));

const player = buildCar();
const proxy = buildCarShadowProxy();
const proceduralProxyGeometry = proxy.geometry;
let proxyDisposals = 0;
proceduralProxyGeometry.addEventListener('dispose', () => proxyDisposals++);
player.shadowProxy = proxy;
player.body.add(proxy);
// Requests before the model arrives are remembered (the camera, the weather).
player.setWet(1);
player.setOnboardView(true, 'hidden');
try {
    await attachCarModel(player, () => false);
} finally {
    GLTFLoader.prototype.load = originalLoad;
}
const template = await loadCarTemplate();
assert.ok(template, 'padok-car.glb must prepare as a CarTemplate in Node.');

const phone = buildCar();
attachCarTemplate(phone, template, { lowPower: true });
const rival = buildOpponentRigFromTemplate(template, RIVAL.key, { code: RIVAL.code });
const phoneRival = buildOpponentRigFromTemplate(template, PHONE_RIVAL.key, { lowPower: true, code: PHONE_RIVAL.code });
const ghost = buildGhostRigFromTemplate(template, GHOST_TINT);
const padok = template.padok;

const surface = { height: 0, gradient: 0, bank: 0 };
const stateAt = (vForward, steer = 0, out = undefined) => ({
    x: 0, z: 0, heading: 0, vForward, vLateral: 0, yawRate: 0, slip: 0, steer,
    ...(out ? { out } : {}),
});
/** Runs the rig for `seconds` of 60 Hz frames. */
function drive(rig, state, seconds = 2, dyn = { gLong: 0, gLat: 0 }, dt = 1 / 60) {
    for (let i = 0; i < Math.round(seconds / dt); i++) updateCarRig(rig, state, surface, dt, dyn);
}

/** Every LOD level's tyre mesh of wheel w (one level for a rig without rig.lod). */
function levelTyres(rig, w) {
    if (!rig.lod) return [rig.wheels[w].mesh];
    return rig.lod.levels.filter((level) => level.wheels !== null).map((level) => level.wheels[w].mesh);
}

// ── Pivots, camber, descriptors ──────────────────────────────────────────
check('P26 rigs: wheels in fl, fr, rl, rr order, steer pivots named wheel-<key> on the extras hubs, steer → camber → spin, every level\'s tyre hub-local under the one spin pivot', () => {
    for (const [name, rig] of [['player', player], ['phone player', phone], ['rival', rival], ['phone rival', phoneRival], ['ghost', ghost]]) {
        assert.deepEqual(rig.wheels.map((wheel) => wheel.key), [...WHEEL_KEYS], `${name}: order`);
        for (const [w, wheel] of rig.wheels.entries()) {
            const source = padok.wheels[wheel.key];
            assert.equal(wheel.steer.name, `wheel-${wheel.key}`, `${name}: pivot name`);
            assert.deepEqual(wheel.steer.position.toArray(), [source.hub[0], source.hub[1], source.hub[2]], `${name} ${wheel.key}: hub`);
            same(wheel.camber.parent, wheel.steer, `${name} ${wheel.key}: camber under steer`);
            same(wheel.spin.parent, wheel.camber, `${name} ${wheel.key}: spin under camber`);
            same(wheel.steer.parent, rig.unsprung, `${name} ${wheel.key}: on the unsprung group`);
            assert.equal(wheel.axle, wheel.key[0] === 'f' ? 'front' : 'rear');
            assert.equal(wheel.side, wheel.key[1] === 'l' ? 1 : -1, `${name} ${wheel.key}: +1 is the driver's left (+X)`);
            assert.ok(Math.abs(wheel.radius - source.radius) < 1e-12 && Math.abs(wheel.width - source.width) < 1e-12);
            for (const tyre of levelTyres(rig, w)) {
                same(tyre.parent, wheel.spin, `${name} ${wheel.key}: the tyre spins`);
                tyre.geometry.computeBoundingBox();
                const box = tyre.geometry.boundingBox;
                const centre = box.getCenter(new THREE.Vector3());
                assert.ok(Math.abs(centre.y) < 0.003 && Math.abs(centre.z) < 0.003, `${name} ${wheel.key}: hub-local tyre (centre ${centre.toArray().map((v) => v.toFixed(4))})`);
                assert.ok(Math.abs(box.max.y - source.radius) < 0.004, `${name} ${wheel.key}: tread at the radius (${box.max.y.toFixed(4)} vs ${source.radius})`);
            }
        }
    }
    let mislabel = 0;
    for (const rig of [player, phone, rival, phoneRival, ghost]) {
        rig.root.traverse((object) => {
            if (/^wheel-(front|rear)-/.test(object.name)) mislabel++;
        });
    }
    assert.equal(mislabel, 0, 'no wheel-front-l style labels left');
});

check('camber: front 2.5°, rear 1.5° (CAMBER_RAD), the top of every tyre tips inboard and its bottom outboard; presentation only', () => {
    assert.ok(Math.abs(CAMBER_RAD.front - (2.5 * Math.PI) / 180) < 1e-15 && Math.abs(CAMBER_RAD.rear - (1.5 * Math.PI) / 180) < 1e-15);
    for (const rig of [player, phone, rival, phoneRival, ghost]) {
        for (const wheel of rig.wheels) {
            assert.ok(Math.abs(wheel.camber.rotation.z - wheel.side * CAMBER_RAD[wheel.axle]) < 1e-15, `${wheel.key}: side × camber`);
            wheel.camber.updateMatrix();
            const top = new THREE.Vector3(0, wheel.radius, 0).applyMatrix4(wheel.camber.matrix).add(wheel.steer.position);
            const bottom = new THREE.Vector3(0, -wheel.radius, 0).applyMatrix4(wheel.camber.matrix).add(wheel.steer.position);
            const hubX = Math.abs(wheel.steer.position.x);
            assert.ok(Math.abs(top.x) < hubX - 0.9 * wheel.radius * Math.sin(CAMBER_RAD[wheel.axle]), `${wheel.key}: the top tips inboard`);
            assert.ok(Math.abs(bottom.x) > hubX + 0.9 * wheel.radius * Math.sin(CAMBER_RAD[wheel.axle]), `${wheel.key}: the bottom outboard`);
        }
    }
    // Camber turns the rigid tyre about its hub: the rounded inner shoulder dips this little into the road
    // (lifting the pivot to clear it would float the outer shoulder instead).
    const dips = [];
    for (const wheel of player.wheels) {
        const position = template.geometries.tyres.lod0[wheel.key].getAttribute('position');
        const camber = new THREE.Matrix4().makeRotationZ(wheel.side * CAMBER_RAD[wheel.axle]);
        const v = new THREE.Vector3();
        let lowest = Infinity;
        for (let i = 0; i < position.count; i++) lowest = Math.min(lowest, v.fromBufferAttribute(position, i).applyMatrix4(camber).y);
        dips.push(-(padok.wheels[wheel.key].hub[1] + lowest));
    }
    console.log(`  camber dip of the inner shoulder (LOD0 tyres): ${dips.map((dip) => `${(dip * 1000).toFixed(2)} mm`).join(', ')}`);
    assert.ok(Math.max(...dips) < 0.002, `a cambered tyre sinks ${(Math.max(...dips) * 1000).toFixed(2)} mm into the road`);
    // The rig reads the physics' state and never writes it (nor the surface or dyn).
    const out = { steerAngle: 0.3, lockF: 0.2, lockR: 0, spin: 0.1, kerbSide: 1 };
    const state = stateAt(45.5, 0.4, out);
    const dyn = { gLong: -12.5, gLat: 20.25, brake: 0.5, throttle: 0.1, rumble: 0.004, kerbSide: 1, lockF: 0.2, lockR: 0, spin: 0.1 };
    const before = JSON.stringify([state, surface, dyn]);
    drive(player, state, 1, dyn);
    assert.equal(JSON.stringify([state, surface, dyn]), before, 'state, surface and dyn untouched');
    drive(player, stateAt(0), 3);
});

check('descriptors on every rig kind (L3): padok on the template rigs (lods carry phoneSubject [15, 60]), procedural on the stand-in, each with its own tyre materials', () => {
    const procedural = buildCar();
    for (const [name, rig, source] of [
        ['procedural', procedural, 'procedural'],
        ['player', player, 'padok'],
        ['phone player', phone, 'padok'],
        ['rival', rival, 'padok'],
        ['phone rival', phoneRival, 'padok'],
        ['ghost', ghost, 'padok'],
    ]) {
        assert.equal(rig.descriptors?.source, source, `${name}: source`);
        assert.deepEqual(validateDescriptors(rig.descriptors), [], `${name}: valid`);
    }
    for (const rig of [player, phone, rival, phoneRival]) {
        same(rig.descriptors.tyreMaterials.front, rig.carMaterials.tyreFront, 'front: the rig\'s own front tyre material');
        same(rig.descriptors.tyreMaterials.rear, rig.carMaterials.tyreRear, 'rear: its rear one');
        assert.ok(rig.descriptors.tyreMaterials.front !== rig.descriptors.tyreMaterials.rear, 'one per axle (the tyre-wear patch is the front\'s)');
        assert.deepEqual(rig.descriptors.lods.phoneSubject, [15, 60]);
    }
    assert.ok(player.carMaterials.paint !== rival.carMaterials.paint, 'per car, not shared');
    assert.equal(ghost.descriptors.tyreMaterials.front, null, 'the hologram has no tyre material of its own');
    same(procedural.descriptors.tyreMaterials.front, procedural.wheelMaterials[0]);
    procedural.dispose();
});

check('identity (W4-10): the player is Падок 26; a rival carries its palette key, livery name, number and driver code; the ghost and the stand-in none', () => {
    assert.deepEqual(player.identity, { key: 'padok', name: padok.regions.liveries.padok.name, number: 26, code: null });
    assert.deepEqual(rival.identity, { key: RIVAL.key, name: padok.regions.liveries[RIVAL.key].name, number: padok.regions.liveries[RIVAL.key].number, code: RIVAL.code });
    assert.deepEqual(phoneRival.identity.code, PHONE_RIVAL.code);
    assert.equal(ghost.identity, null);
    assert.equal(buildCar().identity, null);
});

// ── Uprights: corner matrices ────────────────────────────────────────────
/** Largest absolute element difference of two matrices. */
function maxDifference(a, b) {
    let max = 0;
    for (let i = 0; i < 16; i++) max = Math.max(max, Math.abs(a.elements[i] - b.elements[i]));
    return max;
}

/** The corner slot of each wheel key (uprights.partIds − the first). */
const CORNER_SLOT = Object.fromEntries(Object.entries(padok.uprights.partIds).map(([key, part]) => [key, part - Math.min(...Object.values(padok.uprights.partIds))]));

check('uprights: the corner matrices are the static camber about each hub at rest (identity with the camber removed); every rig that can draw LOD0 carries them, a phone rival only the patch', () => {
    for (const rig of [player, phone, rival]) {
        assert.ok(rig.corners?.uCornerMatrix?.value?.length === 4, 'four corner matrices');
    }
    assert.equal(phoneRival.corners, null, 'a phone rival never draws LOD0: no matrices to write');
    assert.ok(carMaterialState(phoneRival.carMaterials.paint)?.corner, 'but its paint has the patch: one paint program per tier');
    assert.equal(ghost.corners, null, 'the hologram\'s LOD1 uprights are static');
    drive(player, stateAt(0), 3);
    assert.ok(Math.abs(player.body.rotation.x) < 1e-12 && Math.abs(player.body.position.y) < 1e-12, 'the body at rest');
    for (const wheel of player.wheels) {
        const hub = wheel.steer.position;
        const expected = new THREE.Matrix4().makeTranslation(hub.x, hub.y, hub.z)
            .multiply(new THREE.Matrix4().makeRotationZ(wheel.side * CAMBER_RAD[wheel.axle]))
            .multiply(new THREE.Matrix4().makeTranslation(-hub.x, -hub.y, -hub.z));
        const actual = player.corners.uCornerMatrix.value[CORNER_SLOT[wheel.key]];
        assert.ok(maxDifference(actual, expected) < 1e-9, `${wheel.key}: the static camber at rest`);
    }
    // Current from the build on, before any updateCarRig (a render may come first).
    const freshPlayer = buildCar();
    attachCarTemplate(freshPlayer, template, {});
    const freshRival = buildOpponentRigFromTemplate(template, RIVAL.key);
    for (const fresh of [freshPlayer, freshRival]) {
        for (const wheel of fresh.wheels) {
            const actual = fresh.corners.uCornerMatrix.value[CORNER_SLOT[wheel.key]];
            assert.ok(maxDifference(actual, player.corners.uCornerMatrix.value[CORNER_SLOT[wheel.key]]) < 1e-9, `${wheel.key}: the static camber at build`);
        }
        fresh.dispose();
    }
    for (const wheel of player.wheels) wheel.camber.rotation.z = 0;
    drive(player, stateAt(0), 0.1);
    for (const matrix of player.corners.uCornerMatrix.value) {
        assert.ok(maxDifference(matrix, new THREE.Matrix4()) < 1e-9, 'identity with the camber removed');
    }
    for (const wheel of player.wheels) wheel.camber.rotation.z = wheel.side * CAMBER_RAD[wheel.axle];
    drive(player, stateAt(0), 0.1);
});

/**
 * The outboard pickups of every link (body frame at rest: hub + outHub)
 * through the corner matrix and the sprung body, against the same point
 * carried by its wheel (steer · camber · outHub); the largest gap (m).
 */
function cornerGap(rig) {
    rig.body.updateMatrix();
    let worst = 0;
    for (const link of padok.suspension.links) {
        const wheel = rig.wheels[WHEEL_KEYS.indexOf(link.corner)];
        const hub = padok.wheels[link.corner].hub;
        const rest = new THREE.Vector3(hub[0] + link.outHub[0], hub[1] + link.outHub[1], hub[2] + link.outHub[2]);
        const shaded = rest.clone().applyMatrix4(rig.corners.uCornerMatrix.value[CORNER_SLOT[link.corner]]).applyMatrix4(rig.body.matrix);
        wheel.steer.updateMatrix();
        wheel.camber.updateMatrix();
        const carried = new THREE.Vector3(...link.outHub).applyMatrix4(wheel.camber.matrix).applyMatrix4(wheel.steer.matrix);
        worst = Math.max(worst, shaded.distanceTo(carried));
    }
    return worst;
}

check('uprights: up to the game\'s full lock, under dive, roll and heave, every upright vertex lands where its wheel carries it (the inner wheel ×1.15 reaches steerVisibleMax)', () => {
    const rows = [];
    for (const angle of [0.2, 0.45, CAR.maxSteerAngle]) {
        for (const sign of [-1, 1]) {
            drive(player, stateAt(0, 0, { steerAngle: sign * angle }), 3, { gLong: -35, gLat: 30 * sign, rumble: 0.01, kerbSide: 1 });
            assert.ok(Math.abs(player.body.rotation.x) > 0.005 && Math.abs(player.body.rotation.z) > 0.005, 'the body is pitched and rolled');
            const gap = cornerGap(player);
            rows.push(`${(sign * angle).toFixed(2)} rad: ${(gap * 1000).toFixed(4)} mm`);
            assert.ok(gap < 1e-6, `${(sign * angle).toFixed(2)} rad: ${gap} m`);
        }
    }
    // The last pose: +maxSteerAngle, so the left (+X) front wheel is the inner one.
    const fronts = player.wheels.filter((wheel) => wheel.axle === 'front');
    const inner = fronts.find((wheel) => wheel.side > 0);
    const outer = fronts.find((wheel) => wheel !== inner);
    assert.ok(Math.abs(inner.steer.rotation.y / outer.steer.rotation.y - ACKERMANN_INNER) < 1e-3, 'Ackermann');
    assert.ok(Math.abs(Math.abs(inner.steer.rotation.y) - padok.steerVisibleMax) < 2e-3,
        `full lock, inner wheel ${Math.abs(inner.steer.rotation.y).toFixed(4)} vs steerVisibleMax ${padok.steerVisibleMax}`);
    console.log(`  corner gap ${rows.join('; ')}`);
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 3);
});

check('uprights: the corner matrices follow the steering in the same frame, and are current the moment a LOD or rescue-tier switch draws them again; uprightsSteer drops on the rescue tier', () => {
    // From rest, ONE frame of full lock: the pivots move only part of the way (kSteer < 1),
    // and the uprights must already be where the wheels went, not a frame behind.
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 3);
    updateCarRig(player, stateAt(0, 0, { steerAngle: CAR.maxSteerAngle }), surface, 1 / 60, { gLong: -35, gLat: 30, rumble: 0.01, kerbSide: 1 });
    const step = Math.abs(player.wheels[0].steer.rotation.y);
    assert.ok(step > 0.01 && step < 0.5 * CAR.maxSteerAngle, `a partial step (${step.toFixed(4)} rad)`);
    assert.ok(cornerGap(player) < 1e-6, `the same frame: ${cornerGap(player)} m`);
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 3);

    for (const [name, rig, expected] of [['player', player, true], ['phone player', phone, true], ['rival', rival, true], ['phone rival', phoneRival, false], ['ghost', ghost, false]]) {
        assert.equal(rig.uprightsSteer, expected, `${name}: uprightsSteer`);
    }

    // A desktop rival steering at LOD1, then switched to LOD0 with no frame in between: the matrices are current.
    drive(rival, stateAt(0, 0, { steerAngle: 0 }), 3);
    rival.lod.setLevel(1);
    drive(rival, stateAt(0, 0, { steerAngle: 0.45 }), 1, { gLong: -20, gLat: 25 });
    rival.lod.setLevel(0);
    assert.ok(cornerGap(rival) < 1e-6, `current on the switch to LOD0: ${cornerGap(rival)} m`);
    assert.equal(rival.uprightsSteer, true, 'the level does not touch the flag (carLinks draws LOD0 only)');

    // The rescue tier draws car-rescue (no corner patch): uprightsSteer drops, the matrices stay current.
    assert.equal(rival.setRescue(true), true);
    assert.equal(rival.uprightsSteer, false, 'static uprights on the rescue tier');
    drive(rival, stateAt(0, 0, { steerAngle: -0.45 }), 1, { gLong: -20, gLat: -25 });
    assert.equal(rival.setRescue(false), true);
    assert.equal(rival.uprightsSteer, true);
    assert.ok(cornerGap(rival) < 1e-6, `current when the rescue tier ends: ${cornerGap(rival)} m`);
    drive(rival, stateAt(0, 0, { steerAngle: 0 }), 3);

    // A phone rival writes no matrices at all (its patch's uniforms stay at rest).
    const phoneUniforms = carMaterialState(phoneRival.carMaterials.paint).corner.uCornerMatrix.value;
    drive(phoneRival, stateAt(0, 0, { steerAngle: 0.45 }), 0.5);
    assert.ok(phoneUniforms.every((matrix) => maxDifference(matrix, new THREE.Matrix4()) === 0), 'a phone rival writes no corner matrix');
    drive(phoneRival, stateAt(0, 0, { steerAngle: 0 }), 3);
});

// ── Links ────────────────────────────────────────────────────────────────
/**
 * Where the link pickups sit on the LOD0 car: each inboard pickup's
 * distance to the body surface; each rest outboard pickup (hub + outHub)
 * inside its wheel (within the rim radius of the axle and the tyre's half
 * width, plus OUTBOARD_SLACK), and its distance to its corner's upright
 * surface (part id 4..7 in aPadok.b; the ball joints sit inside the rim,
 * hidden by the wheel).
 *
 * @returns {{inboard: number, upright: number, outsideWheel: string[]}} The largest distances (m)
 *   and the links whose outboard end is outside its wheel
 */
function pickupReach() {
    const body = template.geometries.lod0.body;
    const position = body.getAttribute('position');
    const data = body.getAttribute('aPadok');
    const index = body.index;
    const triangle = new THREE.Triangle();
    const closest = new THREE.Vector3();
    const partOf = (i) => Math.round(data.getComponent(i, 2) * 8);
    const nearest = (point, part) => {
        let best = Infinity;
        for (let t = 0; t < index.count; t += 3) {
            const a = index.getX(t);
            if (part !== null && partOf(a) !== part) continue;
            triangle.a.fromBufferAttribute(position, a);
            triangle.b.fromBufferAttribute(position, index.getX(t + 1));
            triangle.c.fromBufferAttribute(position, index.getX(t + 2));
            if (triangle.getArea() < 1e-12) continue;
            triangle.closestPointToPoint(point, closest);
            best = Math.min(best, closest.distanceToSquared(point));
        }
        return Math.sqrt(best);
    };
    let inboard = 0;
    let upright = 0;
    const outsideWheel = [];
    for (const link of padok.suspension.links) {
        const wheel = padok.wheels[link.corner];
        const hub = wheel.hub;
        inboard = Math.max(inboard, nearest(new THREE.Vector3(...link.in), null));
        upright = Math.max(upright, nearest(new THREE.Vector3(hub[0] + link.outHub[0], hub[1] + link.outHub[1], hub[2] + link.outHub[2]), padok.uprights.partIds[link.corner]));
        const radial = Math.hypot(link.outHub[1], link.outHub[2]);
        if (radial > wheel.rimRadius || Math.abs(link.outHub[0]) > wheel.width / 2 + OUTBOARD_SLACK) {
            outsideWheel.push(link.name);
        }
    }
    return { inboard, upright, outsideWheel };
}

check('links (car spec T3): one shared typed-array set per template (26: inboard pickups on the body, outboard on the uprights, wheel and section per link) on every LOD0-capable rig; none on the phone rival or the ghost', () => {
    const links = player.links;
    assert.ok(links, 'the player has links');
    assert.equal(links.count, padok.suspension.linkCount);
    assert.equal(links.count, 26);
    for (const rig of [phone, rival]) same(rig.links, links, 'shared per template');
    assert.equal(phoneRival.links, null, 'phone rivals never draw LOD0');
    assert.equal(ghost.links, null);
    assert.ok(links.inboard instanceof Float64Array && links.outboard instanceof Float64Array);
    assert.ok(links.corner instanceof Uint8Array && links.section instanceof Uint8Array && links.sections instanceof Float64Array);
    const names = Object.keys(padok.suspension.sections);
    assert.deepEqual(padok.suspension.incidenceDeg, { front: -3, rear: 0 }, 'the design incidence the sections pitch by');
    for (const [i, link] of padok.suspension.links.entries()) {
        assert.deepEqual(Array.from(links.inboard.subarray(i * 3, i * 3 + 3)), link.in);
        assert.deepEqual(Array.from(links.outboard.subarray(i * 3, i * 3 + 3)), link.outHub);
        const hub = padok.wheels[link.corner].hub;
        assert.deepEqual(Array.from(links.outRest.subarray(i * 3, i * 3 + 3)), [0, 1, 2].map((k) => hub[k] + link.outHub[k]), `${link.name}: the static upright's pickup`);
        const angle = (padok.suspension.incidenceDeg[link.corner[0] === 'f' ? 'front' : 'rear'] * Math.PI) / 180;
        const sigma = link.corner[1] === 'l' ? -1 : 1;
        assert.ok(Math.abs(links.twist[i * 2] - Math.cos(angle)) < 1e-15 && Math.abs(links.twist[i * 2 + 1] - sigma * Math.sin(angle)) < 1e-15, `${link.name}: twist`);
        assert.equal(WHEEL_KEYS[links.corner[i]], link.corner);
        assert.equal(links.section[i], names.indexOf(link.section));
        assert.deepEqual(Array.from(links.sections.subarray(links.section[i] * 2, links.section[i] * 2 + 2)), padok.suspension.sections[link.section]);
    }
    const reach = pickupReach();
    console.log(`  pickups: inboard ≤ ${(reach.inboard * 1000).toFixed(1)} mm from the body surface; outboard inside the wheel, ≤ ${(reach.upright * 1000).toFixed(1)} mm from their upright`);
    assert.ok(reach.inboard <= INBOARD_REACH, `inboard pickups ${(reach.inboard * 1000).toFixed(1)} mm from the body`);
    assert.deepEqual(reach.outsideWheel, [], 'every outboard pickup inside its wheel');
    assert.ok(reach.upright <= UPRIGHT_REACH, `outboard pickups ${(reach.upright * 1000).toFixed(1)} mm from their upright`);
});

/** A scene with the player and five desktop rivals 12 m apart, all at LOD0. */
function linkScene() {
    const scene = new THREE.Scene();
    const opponents = [];
    scene.add(player.root);
    for (let i = 0; i < 5; i++) {
        const rig = buildOpponentRigFromTemplate(template, padok.regions.rivals[i]);
        scene.add(rig.root);
        opponents.push({ rig });
    }
    return { scene, opponents };
}

/**
 * The generator's chord axis for a link along `d` (unit, world) on a body
 * whose forward is `forward` (unit): body-forward with its share along the
 * link removed, turned about the link by the design incidence (twist =
 * [cos, σ·sin]; parts/suspension.py sweeps it so, LOD1 bakes it).
 */
function generatorChord(d, forward, cosine, sine) {
    const r = forward.clone().addScaledVector(d, -forward.dot(d)).normalize();
    const s = new THREE.Vector3().crossVectors(d, r);
    return r.multiplyScalar(cosine).addScaledVector(s, sine);
}

/**
 * Checks every written instance against its link: x 0 → the inboard pickup
 * through the body's world matrix, x 1 → the outboard pickup on the upright
 * the car draws (the camber pivot's while rig.uprightsSteer, else the static
 * one through the body: outRest), a right-handed orthogonal basis with the
 * section's chord and thickness, the chord along the generator's axis.
 * World matrices are composed afresh here (carLinks must not lag a frame
 * behind updateCarRig).
 *
 * @returns {number} The largest endpoint error (m)
 */
function checkInstances(mesh, rigs) {
    let worst = 0;
    let n = 0;
    const m = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (const rig of rigs) {
        rig.root.updateMatrixWorld(true);
        const forward = new THREE.Vector3().setFromMatrixColumn(rig.body.matrixWorld, 2).normalize();
        const links = rig.links;
        for (let i = 0; i < links.count; i++, n++) {
            mesh.getMatrixAt(n, m);
            a.set(0, 0, 0).applyMatrix4(m);
            b.set(1, 0, 0).applyMatrix4(m);
            const inboard = new THREE.Vector3(links.inboard[i * 3], links.inboard[i * 3 + 1], links.inboard[i * 3 + 2]).applyMatrix4(rig.body.matrixWorld);
            const outboard = rig.uprightsSteer
                ? new THREE.Vector3(links.outboard[i * 3], links.outboard[i * 3 + 1], links.outboard[i * 3 + 2]).applyMatrix4(rig.wheels[links.corner[i]].camber.matrixWorld)
                : new THREE.Vector3(links.outRest[i * 3], links.outRest[i * 3 + 1], links.outRest[i * 3 + 2]).applyMatrix4(rig.body.matrixWorld);
            worst = Math.max(worst, a.distanceTo(inboard), b.distanceTo(outboard));
            const x = new THREE.Vector3().setFromMatrixColumn(m, 0).normalize();
            const yColumn = new THREE.Vector3().setFromMatrixColumn(m, 1);
            const zColumn = new THREE.Vector3().setFromMatrixColumn(m, 2);
            const s = links.section[i] * 2;
            assert.ok(Math.abs(yColumn.length() - links.sections[s + 1]) < 1e-5, 'thickness');
            assert.ok(Math.abs(zColumn.length() - links.sections[s]) < 1e-5, 'chord');
            const y = yColumn.normalize();
            const z = zColumn.normalize();
            assert.ok(Math.abs(y.dot(x)) < 1e-5 && Math.abs(z.dot(x)) < 1e-5 && Math.abs(z.dot(y)) < 1e-5, 'an orthogonal basis');
            assert.ok(new THREE.Vector3().crossVectors(x, y).dot(z) > 0.9999, 'right-handed (the prism keeps its winding)');
            const chord = generatorChord(x, forward, links.twist[i * 2], links.twist[i * 2 + 1]);
            assert.ok(Math.abs(Math.abs(z.dot(chord)) - 1) < 1e-6, `link ${i}: the chord along the generator's axis (${z.dot(chord).toFixed(7)})`);
        }
    }
    assert.equal(n, mesh.count, 'every written instance checked');
    return worst;
}

check('links: 26 instances per visible LOD0 car (player + 5 rivals = 156), none at LOD1+, hidden or detached cars, the phone player only at LOD0; aimed body → upright through steer, dive, roll and heave without a frame of lag', () => {
    const { scene, opponents } = linkScene();
    const links = createCarLinks();
    assert.equal(links.mesh.name, 'car-links');
    assert.equal(links.mesh.material.name, 'car-links');
    assert.equal(links.mesh.castShadow, false);
    assert.equal(links.mesh.frustumCulled, false);
    assert.equal(links.mesh.instanceMatrix.count, 26 * 6, 'capacity 26 × 6');
    assert.equal(links.capacity, 26 * 6);
    assert.equal(LINK_CARS, RACE_OPPONENTS + 1, 'carLinks\' copy of the grid: the player and every race rival');
    assert.equal(LINKS_PER_CAR, padok.suspension.linkCount, 'carLinks\' copy of the contract\'s link count');
    const rigs = [player, ...opponents.map(({ rig }) => rig)];
    rigs.forEach((rig, i) => {
        const state = { x: 3 * i, z: 12 * i, heading: 0.1 * i, vForward: 40, vLateral: 0, yawRate: 0.2, slip: 0.05, steer: 0.4, out: { steerAngle: 0.35 } };
        drive(rig, state, 1, { gLong: -30, gLat: 25, rumble: 0.008, kerbSide: 1 });
    });
    // No updateMatrixWorld since the rigs moved: carLinks composes the matrices itself.
    assert.equal(links.update(player, opponents), 156);
    assert.equal(links.mesh.count, 156);
    assert.ok(links.mesh.visible);
    const worst = checkInstances(links.mesh, rigs);
    console.log(`  156 instances, endpoint error ${(worst * 1e6).toFixed(2)} µm`);
    assert.ok(worst < 1e-5, `endpoints ${worst} m`);
    // Two rivals past LOD0, one hidden, one out of the scene.
    opponents[0].rig.lod.setLevel(1);
    opponents[1].rig.lod.setLevel(2);
    assert.equal(links.update(player, opponents), 26 * 4);
    opponents[2].rig.root.visible = false;
    assert.equal(links.update(player, opponents), 26 * 3);
    scene.remove(opponents[3].rig.root);
    assert.equal(links.update(player, opponents), 26 * 2);
    checkInstances(links.mesh, [player, opponents[4].rig]);
    assert.equal(links.update(null, [{ rig: ghost }, { rig: phoneRival }, { rig: null }]), 0, 'the ghost and phone rivals draw no links');
    assert.equal(links.mesh.visible, false, 'no instances: no draw');
    // The rescue tier: the uprights stay static (car-rescue has no corner patch), so do the links' outboard ends.
    assert.equal(player.setRescue(true), true);
    assert.equal(links.update(player, null), 26);
    const rescueWorst = checkInstances(links.mesh, [player]);
    assert.ok(rescueWorst < 1e-5, `rescue endpoints ${rescueWorst} m`);
    const steeredEnd = new THREE.Vector3(...player.links.outboard.subarray(0, 3)).applyMatrix4(player.wheels[player.links.corner[0]].camber.matrixWorld);
    const restEnd = new THREE.Vector3(...player.links.outRest.subarray(0, 3)).applyMatrix4(player.body.matrixWorld);
    assert.ok(steeredEnd.distanceTo(restEnd) > 0.02, 'steered, the two uprights part: the links follow the static one');
    console.log(`  rescue tier: outboard ends on the static uprights (${(rescueWorst * 1e6).toFixed(2)} µm), ${(steeredEnd.distanceTo(restEnd) * 1000).toFixed(0)} mm from the steered pickup of ${player.links.names[0]}`);
    assert.equal(player.setRescue(false), true);
    // The phone player: LOD0 only.
    scene.add(phone.root);
    phone.lod.setLevel(1);
    assert.equal(links.update(phone, null), 0);
    phone.lod.setLevel(0);
    assert.equal(links.update(phone, null), 26);
    scene.remove(phone.root);
    // A phone buffer holds one car.
    const phoneLinks = createCarLinks({ lowPower: true });
    assert.equal(phoneLinks.mesh.instanceMatrix.count, 26);
    for (const { rig } of opponents) rig.lod.setLevel(0);
    opponents[2].rig.root.visible = true;
    assert.equal(phoneLinks.update(player, opponents.slice(0, 2)), 26, 'a full buffer skips whole cars');
    assert.equal(phoneLinks.skipped, 2, 'and says how many');
    scene.add(opponents[3].rig.root);
    assert.equal(links.update(player, opponents), 156, 'the default desktop buffer holds the whole grid');
    assert.equal(links.skipped, 0);
    phoneLinks.dispose();
    links.dispose();
    links.dispose();
    for (const { rig } of opponents) rig.dispose();
    scene.remove(player.root);
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 3);
});

/**
 * The chord of each link as LOD1 bakes it, in the body frame: LOD1's body
 * cut by the plane through the link's midpoint normal to it (design pose:
 * rest hub + outHub, no camber), the points within the section's reach;
 * the leading and trailing edges are the farthest pair, each averaged over
 * its cluster (nose and tail are symmetric about the chord).
 *
 * @returns {Array<{dir: THREE.Vector3, span: number, chord: number}>} In suspension.links order
 */
function lod1Chords() {
    const body = template.geometries.lod1.body;
    const position = body.getAttribute('position');
    const index = body.index;
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const offsets = [0, 0, 0];
    return padok.suspension.links.map((link) => {
        const hub = padok.wheels[link.corner].hub;
        const inboard = new THREE.Vector3(...link.in);
        const outboard = new THREE.Vector3(hub[0] + link.outHub[0], hub[1] + link.outHub[1], hub[2] + link.outHub[2]);
        const axis = outboard.clone().sub(inboard).normalize();
        const middle = inboard.clone().add(outboard).multiplyScalar(0.5);
        const chord = padok.suspension.sections[link.section][0];
        const points = [];
        for (let t = 0; t < index.count; t += 3) {
            for (let k = 0; k < 3; k++) {
                corners[k].fromBufferAttribute(position, index.getX(t + k));
                offsets[k] = (corners[k].x - middle.x) * axis.x + (corners[k].y - middle.y) * axis.y + (corners[k].z - middle.z) * axis.z;
            }
            for (let k = 0; k < 3; k++) {
                const from = offsets[k];
                const to = offsets[(k + 1) % 3];
                if ((from < 0) === (to < 0)) continue;
                const point = corners[k].clone().lerp(corners[(k + 1) % 3], from / (from - to));
                if (point.distanceTo(middle) <= chord / 2 + 0.004) points.push(point);
            }
        }
        let pair = [0, 0];
        let span = -1;
        for (let i = 0; i < points.length; i++) {
            for (let j = i + 1; j < points.length; j++) {
                const distance = points[i].distanceTo(points[j]);
                if (distance > span) {
                    span = distance;
                    pair = [i, j];
                }
            }
        }
        const cluster = (anchor) => {
            const near = points.filter((point) => point.distanceTo(anchor) < 0.003);
            return near.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / near.length);
        };
        const dir = cluster(points[pair[1]]).sub(cluster(points[pair[0]])).normalize();
        return { dir, span, chord };
    });
}

check('links: each LOD0 section is oriented as LOD1 bakes it (the generator\'s sweep: the chord along body-forward normal to the link, pitched by the axle\'s incidence), so the LOD0 / LOD1 switch shows no roll pop', () => {
    const scene = new THREE.Scene();
    scene.add(player.root);
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 3);
    // LOD1 bakes the design pose: no presentation camber.
    for (const wheel of player.wheels) wheel.camber.rotation.z = 0;
    const links = createCarLinks();
    assert.equal(links.update(player, null), 26);
    const baked = lod1Chords();
    const m = new THREE.Matrix4();
    let worst = 0;
    let worstName = '';
    let worstUp = 0;
    for (const [i, cut] of baked.entries()) {
        assert.ok(Math.abs(cut.span - cut.chord) < 0.003, `${player.links.names[i]}: LOD1's section found (${(cut.span * 1000).toFixed(1)} vs ${(cut.chord * 1000).toFixed(1)} mm)`);
        links.mesh.getMatrixAt(i, m);
        const chord = new THREE.Vector3().setFromMatrixColumn(m, 2).normalize();
        const roll = (Math.acos(Math.min(1, Math.abs(chord.dot(cut.dir)))) * 180) / Math.PI;
        if (roll > worst) {
            worst = roll;
            worstName = player.links.names[i];
        }
        // What the plan's first basis (thickness toward body-up) would have shown, for the record.
        const d = new THREE.Vector3().setFromMatrixColumn(m, 0).normalize();
        const up = new THREE.Vector3(0, 1, 0).addScaledVector(d, -d.y).normalize();
        worstUp = Math.max(worstUp, (Math.acos(Math.min(1, Math.abs(new THREE.Vector3().crossVectors(d, up).dot(cut.dir)))) * 180) / Math.PI);
    }
    console.log(`  LOD0 vs LOD1 section roll ≤ ${worst.toFixed(2)}° (${worstName}; the body-up basis was ${worstUp.toFixed(1)}°)`);
    assert.ok(worst < LOD1_SECTION_ROLL, `${worstName} rolls ${worst.toFixed(2)}° from LOD1`);
    for (const wheel of player.wheels) wheel.camber.rotation.z = wheel.side * CAMBER_RAD[wheel.axle];
    drive(player, stateAt(0, 0, { steerAngle: 0 }), 0.1);
    links.dispose();
    scene.remove(player.root);
});

// ── Onboard views ────────────────────────────────────────────────────────
check('onboard views (E2, E35): onboard the cockpit bead, headrest and controls hide and the halo stays; the pillar is shown, its translucent shell twin (renderOrder 97, no depth write) over its opaque plinth twin, or nothing; the chase view restores all; asked before the model arrived, applied on attach', () => {
    const views = player.onboardParts;
    const hiddenNodes = padok.nodes.onboardHidden;
    assert.deepEqual(views.hidden.map((mesh) => mesh.userData.padokNode ?? mesh.geometry.userData.padokNode), hiddenNodes);
    assert.equal(hiddenNodes.length, 3);
    same(views.halo.geometry, template.geometries.lod0.halo, 'the hoop');
    same(views.pillar.geometry, template.geometries.lod0.halo_pillar, 'the pillar');
    same(player.haloGhost, views.ghost);
    same(player.haloPlinth, views.plinth);
    // E35 / E40: the translucent twin draws the node's pillar shell (its `halo`-region faces); the plinth boot and
    // the position-1 pod (chassis, any other region) draw opaque on their own twin. Index views on the node's buffers.
    const node = template.geometries.lod0.halo_pillar;
    const region = node.getAttribute('aPadok');
    const faces = (geometry) => {
        const out = [];
        for (let i = 0; i < geometry.index.count; i += 3) {
            out.push([geometry.index.getX(i), geometry.index.getX(i + 1), geometry.index.getX(i + 2)]);
        }
        return out;
    };
    const shellFaces = faces(views.ghost.geometry);
    const plinthFaces = faces(views.plinth.geometry);
    for (const geometry of [views.ghost.geometry, views.plinth.geometry]) {
        assert.notEqual(geometry, node, 'a view, not the node');
        for (const name of Object.keys(node.attributes)) {
            same(geometry.getAttribute(name), node.getAttribute(name), `${name}: the node's own buffer`);
        }
        assert.ok(geometry.userData.shared, 'kept with the template: a rig never disposes it');
    }
    assert.deepEqual([...shellFaces, ...plinthFaces].map(String).sort(), faces(node).map(String).sort(), 'shell + plinth = the node, each face once');
    const haloId = padok.regions.ids.halo;
    assert.ok(shellFaces.length > 0 && shellFaces.every((f) => Math.round(region.getComponent(f[0], 3) * 8) === haloId), 'the twin: halo-region faces only');
    assert.ok(plinthFaces.length > 0 && plinthFaces.every((f) => Math.round(region.getComponent(f[0], 3) * 8) !== haloId), 'the plinth: no halo face');
    console.log(`  halo_pillar: shell ${shellFaces.length} triangles (translucent in 'ghost'), plinth boot + pod ${plinthFaces.length} (opaque)`);
    same(views.plinth.material, player.carMaterials.paint, 'the plinth twin wears the paint itself');
    same(views.plinth.parent, views.pillar.parent);
    assert.equal(views.plinth.castShadow, false);
    assert.ok(player.rescueSwap.entries.some((entry) => entry.mesh === views.plinth), 'the plinth twin swaps on the rescue tier');
    assert.equal(views.ghost.material.name, 'car-halo-ghost');
    assert.ok(views.ghost.material.transparent && views.ghost.material.depthWrite === false);
    assert.equal(views.ghost.renderOrder, HALO_GHOST_ORDER);
    assert.equal(views.ghost.renderOrder, 97);
    assert.equal(views.ghost.castShadow, false);
    // Asked for 'hidden' onboard before the model arrived.
    assert.ok(views.hidden.every((mesh) => !mesh.visible) && !views.pillar.visible && !views.ghost.visible && !views.plinth.visible && views.halo.visible);
    const expected = {
        shown: { pillar: true, ghost: false },
        ghost: { pillar: false, ghost: true },
        hidden: { pillar: false, ghost: false },
    };
    for (const mode of Object.keys(expected)) {
        player.setOnboardView(true, mode);
        assert.ok(views.hidden.every((mesh) => !mesh.visible), `${mode}: bead, headrest and controls hidden`);
        assert.equal(views.halo.visible, true, `${mode}: the hoop`);
        assert.equal(views.pillar.visible, expected[mode].pillar, `${mode}: pillar`);
        assert.equal(views.ghost.visible, expected[mode].ghost, `${mode}: ghost twin`);
        assert.equal(views.plinth.visible, expected[mode].ghost, `${mode}: the opaque plinth twin with the ghost only`);
        same(views.pillar.material, player.carMaterials.paint, 'the paint itself, never a clone');
    }
    player.setOnboardView(true, 'nonsense');
    assert.ok(views.pillar.visible && !views.ghost.visible && !views.plinth.visible, 'unknown modes fall back to shown');
    player.setOnboardView(false, 'ghost');
    assert.ok(views.hidden.every((mesh) => mesh.visible) && views.pillar.visible && !views.ghost.visible && !views.plinth.visible && views.halo.visible, 'chase: everything back');
    assert.deepEqual(player.parts && Object.keys(player.parts).sort(), ['body', 'halo', 'haloPillar']);
    same(player.parts.body, player.glbBody);
    same(player.glbBody.geometry, template.geometries.lod0.body, 'glbBody is the LOD0 body');
    same(player.parts.halo, views.halo);
    same(player.parts.haloPillar, views.pillar);
    // Rivals and the ghost have no onboard view.
    rival.setOnboardView(true, 'ghost');
    ghost.setOnboardView(true, 'hidden');
    assert.equal(rival.onboardParts, null);
    // A player who can never open the cockpit: no twin, 'ghost' shows the pillar.
    const plain = buildCar();
    attachCarTemplate(plain, template, { onboardViews: false });
    assert.equal(plain.haloGhost, null);
    assert.equal(plain.haloPlinth, null);
    plain.setOnboardView(true, 'ghost');
    assert.ok(plain.onboardParts.pillar.visible);
    plain.dispose();
});

// ── Rescue tier ──────────────────────────────────────────────────────────
check('rescue tier (W4-6): every car mesh swaps to its car\'s stock car-rescue on a shared colour clone and back; the helmet, the pillar twin and the hologram stay; asked before the model arrived, applied on attach', () => {
    const swap = player.rescueSwap;
    const meshes = swap.entries.map((entry) => entry.mesh);
    assert.ok(meshes.length >= 12, `${meshes.length} car meshes (LOD0: 8 body nodes + 4 tyres)`);
    const helmetMaterial = player.helmet.material;
    const ghostMaterial = player.haloGhost.material;
    assert.equal(player.setRescue(true), true, 'a change');
    assert.equal(player.setRescue(true), false, 'no change the second time');
    const rescue = swap.material;
    assert.equal(rescue.name, 'car-rescue');
    assert.ok(rescue.isMeshStandardMaterial && !rescue.isMeshPhysicalMaterial && rescue.vertexColors === true, 'a stock vertex-colour material');
    for (const entry of swap.entries) {
        same(entry.mesh.material, rescue, 'one rescue material per car');
        assert.ok(entry.mesh.geometry.getAttribute('color'), 'its colour clone');
        same(entry.mesh.geometry.getAttribute('position'), entry.geometry.getAttribute('position'), 'positions shared with the template');
        assert.ok(entry.mesh.geometry.userData.shared, 'the clone is the template\'s (cached per geometry and palette)');
    }
    same(player.helmet.material, helmetMaterial, 'the helmet is stock');
    same(player.haloGhost.material, ghostMaterial, 'the pillar twin stays');
    same(player.haloPlinth.geometry.index, swap.entries.find((entry) => entry.mesh === player.haloPlinth).geometry.index, 'the plinth twin\'s clone keeps its own faces');
    assert.equal(player.setRescue(false), true);
    for (const entry of swap.entries) {
        same(entry.mesh.material, entry.material, 'the full material back');
        same(entry.mesh.geometry, entry.geometry, 'the template geometry back');
    }
    assert.equal(player.setRescue(false), false);
    // Rivals too; the hologram and the stand-in have nothing to swap.
    assert.equal(rival.setRescue(true), true);
    assert.ok(rival.rescueSwap.material !== rescue, 'per car');
    assert.equal(rival.setRescue(false), true);
    assert.equal(ghost.setRescue(true), false);
    same(ghost.body.children[0].children[0].material, ghost.hologram);
    const early = buildCar();
    assert.equal(early.setRescue(true), false, 'nothing to swap yet');
    attachCarTemplate(early, template, { rescue: false });
    assert.ok(early.rescueSwap.on, 'the remembered request wins over the option');
    for (const entry of early.rescueSwap.entries) same(entry.mesh.material, early.rescueSwap.material);
    early.dispose();
    const optioned = buildOpponentRigFromTemplate(template, RIVAL.key, { rescue: true });
    assert.ok(optioned.rescueSwap.on);
    optioned.dispose();
});

// ── Shadow proxy ─────────────────────────────────────────────────────────
/** Vertices of the procedural halo ring (torus r 0.32 round (0, 0.6, 0.16), tube 0.035). */
function onHaloRing(geometry) {
    const position = geometry.getAttribute('position');
    const v = new THREE.Vector3();
    let count = 0;
    for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i);
        if (v.y > 0.605 && v.y < 0.64 && Math.abs(Math.hypot(v.x, v.z - 0.16) - 0.32) < 0.04) count++;
    }
    return count;
}

check('shadow proxy (W4-11): Game\'s mesh carries the GLB\'s shadow_proxy (shared, ≤ 700 triangles); the procedural geometry freed once; rivals cast through their own, phones cast nothing', () => {
    same(player.shadowProxy, proxy, 'the same mesh: Game, CSM and configureCarShadowCasters keep their handle');
    same(proxy.parent, player.body);
    same(proxy.geometry, template.geometries.proxy, 'the shared shadow_proxy');
    assert.ok(proxy.geometry.userData.shared);
    assert.equal(proxyDisposals, 1, 'the procedural proxy geometry freed once');
    assert.ok(proxy.castShadow && proxy.userData.carLight && proxy.material.colorWrite === false);
    setCarShadowProxyGeometry(proxy, template);
    setCarShadowProxyGeometry(null, template);
    setCarShadowProxyGeometry(proxy, null);
    same(proxy.geometry, template.geometries.proxy, 'idempotent');
    assert.ok(proxy.geometry.index.count / 3 <= 700, `${proxy.geometry.index.count / 3} triangles`);
    same(rival.shadowProxy.geometry, template.geometries.proxy);
    assert.ok(rival.shadowProxy.castShadow);
    assert.equal(phoneRival.shadowProxy, null, 'phone rivals cast no shadow');
    assert.ok(phone.shadowProxy && phone.shadowProxy.castShadow, 'a phone player without one gets one');
    same(phone.shadowProxy.geometry, template.geometries.proxy);
    // The procedural proxy (until the model arrives) keeps its own wheels and has no halo ring.
    const procedural = buildCarShadowProxy();
    assert.equal(onHaloRing(procedural.geometry), 0);
    procedural.geometry.computeBoundingBox();
    assert.ok(procedural.geometry.boundingBox.max.z > 2.7, 'the stand-in keeps its own front wing');
    procedural.geometry.dispose();
    procedural.material.dispose();
    // No car mesh casts: the proxy does.
    for (const rig of [player, phone, rival, phoneRival]) {
        rig.root.traverse((object) => {
            if (object.isMesh && object.name !== 'car-shadow-proxy') assert.equal(object.castShadow, false, `${object.name} casts no shadow`);
        });
    }
});

// ── Ghost ────────────────────────────────────────────────────────────────
check('ghost: the LOD1 body and tyres (5 draws) in one hologram, no helmet, no shadows, renderOrder 10, setTint', () => {
    const meshes = [];
    ghost.root.traverse((object) => {
        if (object.isMesh) meshes.push(object);
    });
    assert.equal(meshes.length, 5);
    assert.ok(meshes.some((mesh) => mesh.geometry === template.geometries.lod1.body), 'the LOD1 body');
    for (const key of WHEEL_KEYS) {
        assert.ok(meshes.some((mesh) => mesh.geometry === template.geometries.tyres.lod1[key]), `the LOD1 ${key} tyre`);
    }
    for (const mesh of meshes) {
        same(mesh.material, ghost.hologram);
        assert.ok(!mesh.castShadow && !mesh.receiveShadow && mesh.renderOrder === 10);
    }
    assert.equal(ghost.helmet, null);
    assert.equal(ghost.lod, null);
    ghost.setTint(0x123456);
    assert.equal(ghost.hologram.uniforms.uTint.value.getHex(), new THREE.Color(0x123456).getHex());
    drive(ghost, stateAt(30), 0.5);
    assert.ok(ghost.hologram.uniforms.uTime.value > 0);
});

// ── Draw counts per level ────────────────────────────────────────────────
/** Meshes the renderer would draw (visible through their ancestors), without the shadow proxy. */
function draws(rig) {
    let count = 0;
    rig.root.traverseVisible((object) => {
        if (object.isMesh && object.name !== 'car-shadow-proxy') count++;
    });
    return count;
}

check('draw counts: LOD0 12 meshes + the helmet (≤ 14, E2), onboard 9 (\'ghost\' 10); LOD1 5 + the helmet; LOD2 1 (helmet hidden); phone rivals 6 / 1; the ghost 5', () => {
    drive(player, stateAt(0), 1);
    const rows = [];
    const lod0 = draws(player);
    player.setOnboardView(true, 'shown');
    player.helmet.visible = false; // camera.js hides the helmet onboard
    const onboard = draws(player);
    player.setOnboardView(true, 'ghost');
    const onboardGhost = draws(player);
    player.helmet.visible = true;
    player.setOnboardView(false);
    assert.equal(lod0, 13, 'player LOD0: body, halo, pillar, bead, headrest, glass, lights, controls, 4 tyres + helmet');
    assert.ok(lod0 <= 14);
    assert.equal(onboard, 9, 'onboard: no bead, headrest, controls or helmet');
    assert.equal(onboardGhost, 10, "onboard 'ghost': the translucent shell and the opaque plinth stand for the pillar (E35)");
    rows.push(`player desktop ${lod0} (onboard ${onboard}, 'ghost' ${onboardGhost})`);
    const phoneCounts = [0, 1, 2].map((level) => {
        phone.lod.setLevel(level);
        return draws(phone);
    });
    assert.deepEqual(phoneCounts, [13, 6, 1]);
    rows.push(`player phone ${phoneCounts.join(' / ')}`);
    const rivalCounts = [0, 1, 2].map((level) => {
        rival.lod.setLevel(level);
        return draws(rival);
    });
    assert.deepEqual(rivalCounts, [13, 6, 1]);
    rival.lod.setLevel(0);
    rows.push(`rival desktop ${rivalCounts.join(' / ')} (+1 shadow proxy)`);
    const phoneRivalCounts = [0, 1, 2].map((level) => {
        phoneRival.lod.setLevel(level);
        return draws(phoneRival);
    });
    assert.deepEqual(phoneRivalCounts, [6, 6, 1], 'level 0 is LOD1 again');
    phoneRival.lod.setLevel(1);
    rows.push(`rival phone ${phoneRivalCounts.join(' / ')}`);
    assert.equal(draws(ghost), 5);
    rows.push('ghost 5');
    console.log(`  ${rows.join('; ')}`);
    // At speed the LOD0 / player LOD1 tyres add their blur discs (none in Node: no canvas).
    phone.lod.setLevel(0);
});

check('phone rivals (W4-7): no LOD0 geometry at all, level 0 aliases LOD1, one pivot set over LOD1 / LOD2, the helmet hides at LOD2', () => {
    let lod0 = 0;
    phoneRival.root.traverse((object) => {
        if (object.isMesh && Object.values(template.geometries.lod0).includes(object.geometry)) lod0++;
        if (object.isMesh && Object.values(template.geometries.tyres.lod0).includes(object.geometry)) lod0++;
    });
    assert.equal(lod0, 0);
    const levels = phoneRival.lod.levels;
    same(levels[0].body, levels[1].body);
    assert.equal(levels[2].wheels, null);
    assert.equal(phoneRival.wheels.length, 4);
    phoneRival.lod.setLevel(2);
    assert.ok(phoneRival.wheels.every((wheel) => !wheel.steer.visible), 'LOD2: wheels baked into the body');
    assert.equal(phoneRival.helmet.parent.visible, false, 'LOD2: no helmet');
    phoneRival.lod.setLevel(1);
    assert.ok(phoneRival.wheels.every((wheel) => wheel.steer.visible) && phoneRival.helmet.parent.visible);
    assert.equal(phoneRival.helmet.castShadow, false);
});

// ── Environment ──────────────────────────────────────────────────────────
check('setEnvironment: the materials that carry their own map (paint with the lenses, tyres, trim, glass, the pillar twin, the rescue material, built later) take it; the helmet keeps the scene’s', () => {
    const texture = new THREE.Texture();
    const rotation = new THREE.Euler(0, 1.25, 0);
    player.setEnvironment(texture, rotation);
    const { paint, tyreFront, tyreRear, trim, glass } = player.carMaterials;
    for (const material of [paint, tyreFront, tyreRear, trim, glass, player.haloGhost.material]) {
        same(material.envMap, texture, `${material.name}: the map`);
        assert.equal(material.envMapRotation.y, 1.25, `${material.name}: its rotation`);
    }
    assert.equal(player.carMaterials.lights, undefined, 'the lenses are paint (W5-4): no lights material');
    assert.equal(player.helmet.material.envMap, null, 'the helmet keeps the scene’s');
    const late = buildCar();
    attachCarTemplate(late, template, {});
    late.setEnvironment(texture, rotation);
    late.setRescue(true);
    same(late.rescueSwap.material.envMap, texture, 'the rescue material built after setEnvironment takes it');
    late.setEnvironment(null);
    assert.equal(paint.envMap, texture, 'per rig');
    assert.equal(late.carMaterials.paint.envMap, null);
    late.dispose();
    player.setEnvironment(null);
    assert.equal(paint.envMap, null);
});

/** Game.js, for the wiring pins below (Game needs WebGL; its rules are pinned on the source). */
const GAME_SOURCE = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');

/**
 * The body of one Game method, by its declaration line (4-space indent),
 * up to the next method declaration.
 *
 * @param {string} declaration  e.g. '#uploadedResources() {'
 * @returns {string}
 */
function gameMethod(declaration) {
    const start = GAME_SOURCE.indexOf(`\n    ${declaration}\n`);
    assert.ok(start >= 0, `Game.js: ${declaration}`);
    const rest = GAME_SOURCE.slice(start + declaration.length + 6);
    const next = rest.search(/\n {4}(?:async |static |get |set )?#?[A-Za-z_$][\w$]*\([^)]*\) \{\n/);
    return rest.slice(0, next < 0 ? rest.length : next);
}

check('a late IBL swap (the HDRI after the 6 s timeout, a weather sky): every material that carries its own map follows, on the player and on every rival kind; Game re-points all of them wherever scene.environment changes', () => {
    /** Every material reachable from the rig that carries its own envMap (carPaint userData.ownEnv). */
    const ownEnvMaterials = (rig) => {
        const found = new Set();
        rig.root.traverse((object) => {
            for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
                if (material?.userData?.ownEnv === true) {
                    found.add(material);
                }
            }
        });
        if (rig.rescueSwap?.material?.userData?.ownEnv === true) {
            found.add(rig.rescueSwap.material);
        }
        return found;
    };
    const first = new THREE.Texture();
    const later = new THREE.Texture();
    const rotation = new THREE.Euler(0, 0.75, 0);
    const rigs = [['player', player], ['phone player', phone], ['rival', rival], ['phone rival', phoneRival]];
    for (const [, rig] of rigs) {
        rig.setEnvironment(first, rotation);
    }
    // The HDR callback disposes the old PMREM before the swap.
    first.dispose();
    for (const [, rig] of rigs) {
        rig.setEnvironment(later, rotation);
    }
    for (const [name, rig] of rigs) {
        const materials = ownEnvMaterials(rig);
        // What the rig draws (a phone rival's LOD1 / LOD2 have no separate trim or glass) and its whole set.
        assert.ok(materials.size >= 3, `${name}: the paint and both tyres at least (${materials.size})`);
        for (const material of rig.carMaterials.all) {
            if (material.userData.ownEnv === true) {
                materials.add(material);
            }
        }
        for (const material of materials) {
            same(material.envMap, later, `${name} ${material.name}: on the new IBL, not the disposed one`);
            assert.equal(material.envMapRotation.y, 0.75, `${name} ${material.name}: its rotation`);
        }
    }
    for (const [, rig] of rigs) {
        rig.setEnvironment(null);
    }

    // Game: one helper re-points the player and every built rival ...
    const helper = gameMethod('#pointCarsAtEnvironment() {');
    assert.match(helper, /this\.carRig\?\.setEnvironment\(texture, rotation\)/, 'the player');
    assert.match(helper, /for \(const opp of this\.opponents \?\? \[\]\) \{\s*opp\.rig\?\.setEnvironment\?\.\(texture, rotation\);/, 'every rival');
    // ... after every write of scene.environment, in the same method (#setupEnvironment, #swapSky).
    const writes = [...GAME_SOURCE.matchAll(/this\.scene\.environment = /g)].map((match) => match.index);
    assert.ok(writes.length >= 2, `scene.environment is written in ${writes.length} places`);
    for (const at of writes) {
        const rest = GAME_SOURCE.slice(at);
        const end = rest.search(/\n {4}(?:async |static |get |set )?#?[A-Za-z_$][\w$]*\([^)]*\) \{\n/);
        assert.ok(/this\.#pointCarsAtEnvironment\(\)/.test(rest.slice(0, end)), `Game.js:${GAME_SOURCE.slice(0, at).split('\n').length}: re-points the cars after it`);
    }
    // Step 7 W5.2: the photograph's swap is the desktop room's (roomDesktop.js setupHdri), with Game's helper handed over.
    // It re-points after its write and before done(): envReady and carReady may both have settled long before.
    assert.match(GAME_SOURCE, /return this\.room\.setupHdri\([^;]*\(\) => this\.#pointCarsAtEnvironment\(\)\s*\);/, 'Game hands the room its helper');
    const room = readFileSync(new URL('../../resources/js/game/roomDesktop.js', import.meta.url), 'utf8');
    const hdr = room.slice(room.indexOf('const envRT = pmrem.fromEquirectangular(hdr);'));
    const order = ['scene.environment = envRT.texture;', 'pointCars();', 'done();'].map((step) => hdr.indexOf(step));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'the HDR callback re-points before it resolves');
    assert.equal(GAME_SOURCE.match(/this\.carRig\??\.setEnvironment\(/g)?.length, 1, 'no call site re-points the player alone (only the helper)');
});

check('templateResources: every shared resource any template rig can draw (each LOD, tyres, proxy, the tier-R colour clones of every palette built), so Game.dispose detaches them even after the rivals left the scene', () => {
    const rescueRival = buildOpponentRigFromTemplate(template, padok.regions.rivals[2], { code: 'ТЕС', rescue: true });
    const rescuePhoneRival = buildOpponentRigFromTemplate(template, padok.regions.rivals[3], { lowPower: true, code: 'ТЕС', rescue: true });
    const rescuePlayer = buildCar();
    attachCarTemplate(rescuePlayer, template, { rescue: true });
    const rigs = [player, phone, rival, phoneRival, ghost, rescueRival, rescuePhoneRival, rescuePlayer];
    for (const rig of rigs) {
        rig.lod?.levels.forEach((_, index) => rig.lod.setLevel(index));
    }
    const resources = new Set(templateResources(template));
    assert.equal(templateResources(null).length, 0, 'no template, nothing');
    let shared = 0;
    for (const rig of rigs) {
        rig.root.traverse((object) => {
            const geometry = object.geometry;
            if (geometry?.userData?.shared === true) {
                shared++;
                assert.ok(resources.has(geometry), `${geometry.userData.padokNode ?? object.name}${geometry.userData.rescueOf ? ' (rescue colours)' : ''}: in templateResources`);
            }
        });
        for (const entry of rig.rescueSwap?.entries ?? []) {
            if (entry.rescueGeometry) {
                assert.ok(resources.has(entry.rescueGeometry), 'a rescue clone not yet in the scene graph');
            }
        }
    }
    assert.ok(shared > 0);
    for (const geometry of [template.geometries.lod2.body, template.geometries.lod1.body, template.geometries.proxy, ...Object.values(template.geometries.tyres.lod1)]) {
        assert.ok(resources.has(geometry), geometry.userData.padokNode);
    }
    assert.ok([...template.rescueColours.values()].every((byPalette) => [...byPalette.values()].every((clone) => resources.has(clone))), 'every rescue clone built so far');

    // The review's leak (race → solo → dispose): a renderer listens on what it drew. The rivals were
    // the only cars that drew LOD2 and their rescue colours; they leave the scene before the dispose.
    const scene = new THREE.Scene();
    for (const rig of rigs) {
        scene.add(rig.root);
    }
    const listening = new Set();
    const onDispose = (event) => {
        event.target.removeEventListener('dispose', onDispose);
        listening.delete(event.target);
    };
    scene.traverse((object) => {
        if (object.isMesh) {
            object.geometry.addEventListener('dispose', onDispose);
            listening.add(object.geometry);
        }
    });
    for (const rig of [rival, phoneRival, rescueRival, rescuePhoneRival]) {
        scene.remove(rig.root);
    }
    const reachable = new Set();
    scene.traverse((object) => {
        if (object.geometry) {
            reachable.add(object.geometry);
        }
    });
    const lod2OnlyRivals = template.geometries.lod2.body;
    assert.ok(listening.has(lod2OnlyRivals), 'the renderer had uploaded LOD2 (the rivals drew it)');
    for (const resource of new Set([...reachable, ...templateResources(template)])) {
        resource.dispatchEvent({ type: 'dispose' });
    }
    const leftShared = [...listening].filter((geometry) => geometry.userData?.shared === true);
    assert.deepEqual(leftShared.map((geometry) => geometry.userData.padokNode), [], 'no shared resource keeps the old renderer');
    // Game gathers them in #uploadedResources, reachable or not.
    assert.match(gameMethod('#uploadedResources() {'), /for \(const resource of templateResources\(this\.carTemplate\)\) \{\s*resources\.add\(resource\);/);
    for (const rig of [rescueRival, rescuePhoneRival, rescuePlayer]) {
        rig.dispose();
    }
    for (const rig of [player, phone, rival, phoneRival, ghost]) {
        scene.remove(rig.root);
        rig.lod?.setLevel(rig === phoneRival ? 1 : 0);
    }
});

check('a P26 file that validates but cannot be built never fails the game (Game.js wiring): the rivals and the ghost follow the player\'s car, each build is guarded, the page reports the fallback', () => {
    assert.match(GAME_SOURCE, /\)\.then\(\(result\) => \{[\s\S]{0,600}?if \(!result\.attached\) \{\s*this\.carTemplate = null;\s*\}\s*this\.carModelFallback = result\.failure;/, 'carReady drops a template the player could not use');
    assert.match(GAME_SOURCE, /this\.#upgradeGhostRig\(this\.carTemplate\);/, 'the ghost reads the surviving template');
    assert.match(GAME_SOURCE, /try \{\s*\/\/[^\n]*\n\s*rig = buildOpponentRigFromTemplate\(/, 'each rival build is guarded');
    assert.match(gameMethod('#upgradeGhostRig(template) {'), /try \{\s*next = buildGhostRigFromTemplate\(template, tint\);\s*\} catch/, 'the ghost build is guarded');
    const page = readFileSync(new URL('../../resources/js/Pages/Game/Index.vue', import.meta.url), 'utf8');
    assert.match(page, /setLoadStage\(loadRun, null\);\s*markLoad\('ready'\);\s*loadNumbersDue = true;\s*reportCarModelFallback\(instance\);/, 'Index.vue reports the fallback once the game is ready (after W4.18\'s ready mark)');
    assert.match(page, /reason: 'car_model_fallback',\s*recovery: 'none',\s*detail: `glb_\$\{failure\}`/);
});

// ── Wet ──────────────────────────────────────────────────────────────────
check('wet: a request before the model arrives applies on attach; paint and tyres follow setWet; NaN dries', () => {
    const wetOf = (material) => carMaterialState(material)?.uWet?.value;
    assert.equal(player.wet, 1);
    assert.equal(wetOf(player.carMaterials.paint), 1);
    assert.equal(wetOf(player.carMaterials.tyreFront), 1);
    player.setWet(0);
    assert.equal(wetOf(player.carMaterials.paint), 0);
    assert.equal(wetOf(player.carMaterials.tyreRear), 0);
    player.setWet(0.5);
    assert.equal(wetOf(player.carMaterials.paint), 0.5);
    player.setWet(Number.NaN);
    assert.equal(player.wet, 0);
    rival.setWet(1);
    assert.equal(wetOf(rival.carMaterials.paint), 1, 'rivals too');
    rival.setWet(0);
    ghost.setWet(1);
    buildCar().setWet(1);
});

// ── CHASSIS: the rig without car life ────────────────────────────────────
check('CHASSIS: without dyn.life updateCarRig is byte-identical to the rig before car life (car-rig-baseline.json, 1e-9); the P26 rigs ride the same body numbers through LOD switches; wheel.blur is the disc weight', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/car-rig-baseline.json', import.meta.url), 'utf8'));
    const tolerance = 1e-9;
    const rig = buildCar();
    let worst = 0;
    let blurred = 0;
    const frames = baselineDrive(rig, updateCarRig, (frame) => {
        const body = [rig.body.position.y, rig.body.rotation.x, rig.body.rotation.z];
        for (let k = 0; k < 3; k++) {
            worst = Math.max(worst, Math.abs(body[k] - fixture.body[frame * 3 + k] * fixture.quantum));
        }
        if (frame % fixture.wheelEvery === 0) {
            const at = (frame / fixture.wheelEvery) * 2;
            worst = Math.max(worst, Math.abs(rig.wheels[0].steer.rotation.y - fixture.wheels[at] * fixture.quantum));
            worst = Math.max(worst, Math.abs(rig.wheels[2].spin.rotation.x - fixture.wheels[at + 1] * fixture.quantum));
        }
        for (const wheel of rig.wheels) {
            assert.ok(wheel.blur >= 0 && wheel.blur <= 1, 'wheel.blur is a weight');
            blurred = Math.max(blurred, wheel.blur);
        }
    });
    assert.equal(frames, fixture.frames, 'the whole scripted drive');
    assert.ok(worst <= tolerance, `worst difference ${worst}`);
    assert.ok(blurred === 1, 'the drive reaches full blur');
    for (const speed of [5, 12, 20, 40]) {
        drive(rig, stateAt(speed), 1);
        for (const wheel of rig.wheels) {
            const t = Math.min(1, Math.max(0, (speed / wheel.radius - BLUR_OMEGA_MIN) / (BLUR_OMEGA_MAX - BLUR_OMEGA_MIN)));
            assert.ok(Math.abs(wheel.blur - t * t * (3 - 2 * t)) < 1e-9, `${speed} m/s: blur ${wheel.blur} vs ${t * t * (3 - 2 * t)}`);
        }
    }
    assert.equal(rig._dyn.lifeState, null, 'no life state without dyn.life');
    // The body's pose does not depend on the model or the level.
    for (const [name, p26, switches] of [
        ['phone player', buildCar(), [[400, 1], [1200, 2], [2000, 0]]],
        ['desktop rival', buildOpponentRigFromTemplate(template, RIVAL.key), [[400, 1], [1600, 2], [2400, 0]]],
        ['phone rival', buildOpponentRigFromTemplate(template, PHONE_RIVAL.key, { lowPower: true }), [[400, 2], [1600, 1]]],
    ]) {
        if (name === 'phone player') attachCarTemplate(p26, template, { lowPower: true });
        let p26Worst = 0;
        baselineDrive(p26, updateCarRig, (frame) => {
            for (const [at, level] of switches) {
                if (frame === at) p26.lod.setLevel(level);
            }
            const body = [p26.body.position.y, p26.body.rotation.x, p26.body.rotation.z];
            for (let k = 0; k < 3; k++) {
                p26Worst = Math.max(p26Worst, Math.abs(body[k] - fixture.body[frame * 3 + k] * fixture.quantum));
            }
        });
        assert.ok(p26Worst <= tolerance, `${name}: worst difference ${p26Worst}`);
        assert.equal(p26.wheels.length, 4, `${name}: one wheel pivot set`);
        p26.dispose();
    }
    rig.dispose();
});

check('CHASSIS: with dyn.life at motionScale 0 the rig still matches the baseline; at 1 it moves and reports its buzz on _dyn', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/car-rig-baseline.json', import.meta.url), 'utf8'));
    const still = buildCar();
    let worst = 0;
    baselineDrive(still, updateCarRig, (frame) => {
        const body = [still.body.position.y, still.body.rotation.x, still.body.rotation.z];
        for (let k = 0; k < 3; k++) {
            worst = Math.max(worst, Math.abs(body[k] - fixture.body[frame * 3 + k] * fixture.quantum));
        }
    }, Object.assign(createLife(2), { motionScale: 0, rpm: 11000 }));
    assert.ok(worst <= 1e-9, `scale 0: worst difference ${worst}`);
    assert.ok(still._dyn.lifeState instanceof Float64Array, 'a life state was made');
    const alive = buildCar();
    let moved = 0;
    let buzz = 0;
    baselineDrive(alive, updateCarRig, (frame) => {
        moved = Math.max(moved, Math.abs(alive.body.rotation.x - fixture.body[frame * 3 + 1] * fixture.quantum));
        buzz = Math.max(buzz, Math.abs(alive._dyn.buzzPitch));
    }, Object.assign(createLife(2), { rpm: 11000 }));
    assert.ok(moved > 1e-5 && buzz > 0, `car life moves the body (${moved} rad) and reports its buzz`);
    still.dispose();
    alive.dispose();
});

check('the tyre-wear inputs stay on _dyn: each axle\'s ω after lock and wheelspin, and the low-passed frame time', () => {
    drive(player, stateAt(30), 2);
    assert.ok(Math.abs(player._dyn.axleOmega[0] - 30 / padok.wheels.fl.radius) < 1e-9);
    assert.ok(Math.abs(player._dyn.axleOmega[1] - 30 / padok.wheels.rl.radius) < 1e-9);
    drive(player, stateAt(30), 3, { gLong: 0, gLat: 0 }, 1 / 30);
    assert.ok(Math.abs(player._dyn.frameDt - 1 / 30) < 1e-3, `frameDt ${player._dyn.frameDt}`);
    drive(player, stateAt(0), 2);
});

// ── Active aero and the lens handle (car wave 5, W5-1 / W5-2 / W5-4 / W5-7) ──
check('aero and lens per rig kind: every template car (player desktop / phone, rival desktop / phone) steps its own paint\'s uAero from its own inputs and holds its paint\'s live uLightColour; the hologram ghost and the stand-in have neither', () => {
    const procedural = buildCar();
    const lensColours = new Float32Array(18);
    lightColours(padok).forEach((hex, id) => {
        const colour = new THREE.Color(hex);
        lensColours.set([colour.r, colour.g, colour.b], id * 3);
    });
    const uniforms = [];
    for (const [name, rig] of [['player', player], ['phone player', phone], ['rival', rival], ['phone rival', phoneRival]]) {
        const state = carMaterialState(rig.carMaterials.paint);
        assert.ok(rig.aero, `${name}: aero`);
        same(rig.aero.uAero, state.corner.uAero, `${name}: the uniform is its paint's (applyCornerPatch)`);
        assert.ok(Math.abs(rig.aero.rate - 1 / padok.aero.transitionS) < 1e-12, `${name}: rate`);
        same(rig.lens.colours, state.uniforms.uLightColour.value, `${name}: colours IS the paint's live uLightColour`);
        assert.ok(rig.lens.full instanceof Float32Array && rig.lens.full.length === 18 && rig.lens.full !== rig.lens.colours, `${name}: full is its own copy`);
        assert.deepEqual(Array.from(rig.lens.full), Array.from(lensColours), `${name}: full = lights.<kind>.colour by id (linear)`);
        uniforms.push(rig.aero.uAero);
        // Straight Mode on a straight at full throttle (open after 0.25 s + 0.35 s), Corner Mode on the brake.
        resetCarAero(rig);
        assert.equal(rig.aero.uAero.value, 0);
        drive(rig, stateAt(70), 1, { gLong: 0, gLat: 0, throttle: 1, brake: 0 });
        assert.equal(rig.aero.buf[AERO_OUT.MODE], 1, `${name}: Straight Mode`);
        assert.equal(rig.aero.uAero.value, 1, `${name}: open on the straight`);
        drive(rig, stateAt(70), 0.5, { gLong: -30, gLat: 0, throttle: 0, brake: 1 });
        assert.equal(rig.aero.uAero.value, 0, `${name}: closed on the brake`);
        // Without dyn (the grid, the snap: dt 1, clamped to 0.1) the pedals read 0: never Straight Mode.
        updateCarRig(rig, stateAt(70), surface, 1);
        assert.equal(rig.aero.buf[AERO_OUT.MODE], 0, `${name}: no dyn, no throttle`);
        drive(rig, stateAt(0), 1);
    }
    assert.equal(new Set(uniforms).size, 4, 'one uAero per car');
    assert.equal(phoneRival.corners, null, 'the phone rival keeps no corner handle, yet its flaps move (LOD1 keeps parts 1..3, LOD2 part 3)');
    for (const [name, rig] of [['ghost', ghost], ['procedural', procedural]]) {
        assert.equal(rig.aero, null, `${name}: no aero (static Corner-Mode flaps)`);
        assert.equal(rig.lens, null, `${name}: no lens handle`);
        resetCarAero(rig);
        drive(rig, stateAt(70), 0.2, { gLong: 0, gLat: 0, throttle: 1, brake: 0 });
    }
    procedural.dispose();
});

check('links (W5-7): a desktop rival under 15 m effective is LOD0 by updateRigLod and adds its 26 instances; at LOD1 and LOD2 it adds none', () => {
    const scene = new THREE.Scene();
    const opponent = buildOpponentRigFromTemplate(template, padok.regions.rivals[1]);
    scene.add(player.root, opponent.root);
    drive(player, stateAt(0), 0.1);
    // A 57.1° vertical FOV (lods.refFovV): the effective distance is the distance in metres.
    const camera = new THREE.PerspectiveCamera(padok.lods.refFovV, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.6, -8.8);
    camera.lookAt(0, 0.5, 0);
    camera.updateMatrixWorld();
    const links = createCarLinks();
    const rows = [];
    for (const [z, level, written] of [[4, 0, 52], [40, 1, 26], [120, 2, 26], [4, 0, 52]]) {
        opponent.root.position.set(0, 0, z);
        updateRigLod(opponent, camera);
        assert.equal(opponent.lod.level, level, `rival ${z + 8.8} m away: LOD${level}`);
        assert.equal(links.update(player, [{ rig: opponent }]), written, `rival at LOD${level}: ${written - 26} of its links`);
        rows.push(`${(z + 8.8).toFixed(1)} m LOD${level} ${written}`);
    }
    console.log(`  player + one desktop rival: ${rows.join(', ')}`);
    links.dispose();
    opponent.dispose();
    scene.remove(player.root);
});

// ── No per-frame allocation ──────────────────────────────────────────────
{
    // 'bare': the procedural rig. 'clean': the P26 player (corner matrices),
    // 'life' with dyn.life, 'leak' the control. 'desktop' / 'phone': the
    // per-frame presentation step of a race on that device (updatePlayerLod,
    // updateRigLod on five rivals, carLinks.update), 'present-leak' its control.
    const self = fileURLToPath(import.meta.url);
    const bare = probeAllocations(self, 'bare', { atMost: 0.5 });
    const clean = probeAllocations(self, 'clean', { atMost: bare + 0.5 });
    const withLife = probeAllocations(self, 'life', { atMost: clean + 0.5 });
    const leak = probeAllocations(self, 'leak');
    const desktop = probeAllocations(self, 'desktop', { atMost: 0.5 });
    const phoneFrame = probeAllocations(self, 'phone', { atMost: 0.5 });
    const presentLeak = probeAllocations(self, 'present-leak');
    check(`updateCarRig allocates nothing per frame; the corners add ${(clean - bare).toFixed(1)} B, car life ${(withLife - clean).toFixed(1)} B; updatePlayerLod + updateRigLod + carLinks.update ${desktop.toFixed(1)} B on desktop, ${phoneFrame.toFixed(1)} B on a phone (${bare.toFixed(1)} / ${clean.toFixed(1)} / ${withLife.toFixed(1)}; controls ${leak.toFixed(1)}, ${presentLeak.toFixed(1)})`, () => {
        assert.ok(leak - clean >= BOXED_DOUBLE, 'The control must allocate, or the probe proves nothing.');
        assert.ok(presentLeak - phoneFrame >= BOXED_DOUBLE, 'The presentation control must allocate.');
        assert.ok(bare <= 0.5, `updateCarRig itself allocates ${bare.toFixed(1)} B per frame.`);
        assert.ok(clean - bare <= 0.5, `The corner matrices add ${(clean - bare).toFixed(1)} B per frame.`);
        assert.ok(withLife - clean <= 0.5, `dyn.life adds ${(withLife - clean).toFixed(1)} B per frame.`);
        assert.ok(desktop <= 0.5 && phoneFrame <= 0.5, `The presentation step allocates ${desktop.toFixed(1)} / ${phoneFrame.toFixed(1)} B per frame.`);
    });
}

check('dispose frees each own material and geometry once and no shared geometry, from any view or tier', () => {
    player.setOnboardView(true, 'ghost');
    player.setRescue(true);
    const counts = new Map();
    const spy = (resource) => {
        if (counts.has(resource)) return;
        counts.set(resource, 0);
        const own = resource.dispose.bind(resource);
        resource.dispose = () => {
            counts.set(resource, counts.get(resource) + 1);
            own();
        };
    };
    const owned = [...player.carMaterials.all, player.helmet.material, player.haloGhost.material, player.rescueSwap.material, player.helmet.geometry, proxy.material];
    const shared = [...Object.values(template.geometries.lod0), ...Object.values(template.geometries.tyres.lod0), template.geometries.proxy,
        ...player.rescueSwap.entries.map((entry) => entry.rescueGeometry)];
    owned.forEach(spy);
    shared.forEach(spy);
    player.dispose();
    for (const resource of owned) {
        assert.equal(counts.get(resource), 1, `${resource.name || resource.type} freed once`);
    }
    for (const resource of shared) {
        assert.equal(counts.get(resource), 0, `${resource.name || resource.userData?.padokNode || 'geometry'} is shared and survives`);
    }
    assert.equal(player.haloGhost, null, 'no handle on a disposed twin');
});

for (const rig of [phone, rival, phoneRival, ghost]) rig.dispose();

// ── GPU: the rigs on WebGL (headless Chromium, SwiftShader) ──────────────
const gpuRuns = !process.argv.includes('--no-gpu') && findChromium() !== null;
const gpu = await runGpuHarness({
    name: 'car rig',
    module: GPU_MODULE(),
    minChecks: GPU_CHECKS,
    memory: gpuRuns ? templatePayload(await loadShippedCarTemplate()) : new Map(),
    timeoutMs: 600_000,
});
if (EVIDENCE && gpu.passed) {
    mkdirSync(EVIDENCE, { recursive: true });
    for (const [key, bytes] of Object.entries(gpu.attachments)) {
        const [size, name] = key.split(':');
        const [width, height] = size.split('x').map(Number);
        const rows = Buffer.alloc(bytes.length);
        // GL rows run bottom-up; PNG rows top-down.
        for (let row = 0; row < height; row++) {
            bytes.copy(rows, row * width * 4, (height - 1 - row) * width * 4, (height - row) * width * 4);
        }
        writeFileSync(join(EVIDENCE, `${name}.png`), encodePng(width, height, rows));
    }
    console.log(`Renders: ${EVIDENCE}`);
}

console.log(`\ncar rig: ${checks} checks passed${gpu.skipped ? ' (GPU skipped)' : `, ${gpu.passed} on the GPU`}.`);

/**
 * The probe child's frame (see the allocation check above).
 *
 * @param {'bare'|'clean'|'life'|'leak'|'desktop'|'phone'|'present-leak'} mode
 * @returns {Promise<(i: number) => void>}
 */
async function allocationFrame(mode) {
    const shipped = await loadShippedCarTemplate();
    const probeSurface = { height: 0, gradient: 0, bank: 0 };
    const out = { steerAngle: 0, lockF: 0, lockR: 0, spin: 0 };
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0, out };
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0, lockF: 0, lockR: 0, spin: 0, life: null };
    const sink = [];
    const fill = (i) => {
        const phase = (i % 600) / 600;
        state.vForward = phase < 0.5 ? 12 + 6 * phase : 80 * phase;
        state.x = 3 * Math.sin(i * 0.01);
        state.z = i * 0.7;
        out.steerAngle = 0.55 * Math.sin(i * 0.01);
        out.lockF = phase > 0.8 ? 0.63 : 0;
        out.spin = 0.2 * phase;
        dyn.lockF = out.lockF;
        dyn.lockR = 0.1 * phase;
        dyn.spin = out.spin;
        dyn.gLong = -37.3 * Math.sin(i * 0.02);
        dyn.gLat = 20 * Math.sin(i * 0.013);
        dyn.brake = 0.5 + 0.5 * Math.sin(i * 0.03);
        dyn.throttle = 0.5 - 0.5 * Math.sin(i * 0.03);
        dyn.rumble = 0.004 * Math.sin(i * 0.3);
        dyn.kerbSide = phase > 0.6 && phase < 0.7 ? 1 : 0;
    };

    if (mode === 'desktop' || mode === 'phone' || mode === 'present-leak') {
        // A race on one device (a game is either): the player (desktop: LOD0 only), five rivals, the links.
        const lowPower = mode !== 'desktop';
        const scene = new THREE.Scene();
        const racer = buildCar();
        attachCarTemplate(racer, shipped, { lowPower });
        scene.add(racer.root);
        const opponents = [];
        for (let k = 0; k < 5; k++) {
            const rig = buildOpponentRigFromTemplate(shipped, shipped.padok.regions.rivals[k], { lowPower });
            scene.add(rig.root);
            opponents.push({ rig });
        }
        const links = createCarLinks({ lowPower });
        scene.add(links.mesh);
        const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.05, 2000);
        const view = { onboard: false, subject: false };
        return (i) => {
            fill(i);
            updateCarRig(racer, state, probeSurface, 1 / 60, dyn);
            camera.position.set(state.x, 1.6, state.z - 8.8 - 30 * ((i % 300) / 300));
            view.onboard = (i & 255) < 32;
            view.subject = (i & 512) !== 0;
            updatePlayerLod(racer, camera, view);
            for (let k = 0; k < 5; k++) {
                const rig = opponents[k].rig;
                rig.root.position.set(state.x + 2 * k, 0, state.z + 6 + 18 * k * (1 + 0.5 * Math.sin(i * 0.01)));
                rig.wheels[0].steer.rotation.y = 0.3 * Math.sin(i * 0.02 + k);
                updateRigLod(rig, camera, (k & 1) * 0.7, (i & 256) !== 0);
            }
            links.update(racer, opponents);
            if (mode === 'present-leak') sink[i & 1] = { i };
        };
    }

    const rig = buildCar();
    if (mode !== 'bare') {
        attachCarTemplate(rig, shipped, {});
        assert.ok(rig.corners, 'the probe must drive the corner matrices');
    }
    const life = mode === 'life' ? createLife(1) : null;
    dyn.life = life;
    return (i) => {
        if (life) {
            life.rpm = 8800 + 3000 * ((i % 600) / 600) + 17 * Math.sin(i * 0.7);
            life.shifted = i % 120 === 0 ? 1 : 0;
            life.gear = 2 + (((i / 120) | 0) % 6);
            life.snap = i % 1000 === 500;
        }
        fill(i);
        updateCarRig(rig, state, probeSurface, 1 / 60, dyn);
        if (mode === 'leak') sink[i & 1] = { i };
    };
}

/**
 * The prepared template for the browser harness without its async loader
 * (the module must finish in the first microtask checkpoint): every
 * geometry's attributes and index in one binary blob, the rest as JSON.
 *
 * @param {object} prepared  A CarTemplate (Node)
 * @returns {Map<string, [string, string|Buffer]>}
 */
function templatePayload(prepared) {
    const chunks = [];
    let offset = 0;
    const push = (typed) => {
        const at = offset;
        const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
        chunks.push(bytes);
        offset += bytes.length;
        const pad = (4 - (offset % 4)) % 4;
        if (pad) {
            chunks.push(Buffer.alloc(pad));
            offset += pad;
        }
        return at;
    };
    const geometry = (source) => ({
        attributes: Object.fromEntries(Object.entries(source.attributes).map(([name, attribute]) => [name, {
            offset: push(attribute.array),
            length: attribute.array.length,
            itemSize: attribute.itemSize,
            normalized: attribute.normalized,
            type: attribute.array.constructor.name,
        }])),
        index: source.index ? { offset: push(source.index.array), length: source.index.array.length, type: source.index.array.constructor.name } : null,
        userData: { shared: true, padokNode: source.userData.padokNode, padokKind: source.userData.padokKind },
    });
    const { geometries } = prepared;
    const header = {
        padok: prepared.padok,
        wheels: prepared.wheels,
        axles: prepared.axles,
        tyreWidth: prepared.tyreWidth,
        bounds: { min: prepared.bounds.min.toArray(), max: prepared.bounds.max.toArray() },
        lightCentroids: [...prepared.lightCentroids],
        uvTransform: prepared.uvTransform,
        geometries: {
            lod0: Object.fromEntries(Object.entries(geometries.lod0).map(([key, value]) => [key, geometry(value)])),
            lod1: { body: geometry(geometries.lod1.body) },
            lod2: { body: geometry(geometries.lod2.body) },
            tyres: {
                lod0: Object.fromEntries(Object.entries(geometries.tyres.lod0).map(([key, value]) => [key, geometry(value)])),
                lod1: Object.fromEntries(Object.entries(geometries.tyres.lod1).map(([key, value]) => [key, geometry(value)])),
            },
            proxy: geometry(geometries.proxy),
        },
    };
    return new Map([
        ['/template.json', ['application/json', JSON.stringify(header)]],
        ['/template.bin', ['application/octet-stream', Buffer.concat(chunks)]],
    ]);
}

/**
 * Browser side. It must finish in the first microtask checkpoint after its
 * evaluation (--dump-dom): the template comes as a payload through
 * synchronous XHR and every render is synchronous.
 *
 * @returns {string}
 */
function GPU_MODULE() {
    return `
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { record, finish, fail, attach } from '/padok-harness.js';
import { attachCarTemplate, buildCar, buildCarShadowProxy, buildGhostRigFromTemplate, buildOpponentRigFromTemplate, setCarShadowProxyGeometry, updateCarRig } from '/game/car.js';
import { createCarLinks } from '/game/carLinks.js';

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

const TYPES = { Float32Array, Uint32Array, Uint16Array, Int16Array, Uint8Array, Int8Array };
function loadTemplate() {
    const header = fetchSync('/template.json', false);
    const blob = fetchSync('/template.bin', true);
    const geometry = (entry) => {
        const g = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(entry.attributes)) {
            const Type = TYPES[a.type];
            g.setAttribute(name, new THREE.BufferAttribute(new Type(blob, a.offset, a.length), a.itemSize, a.normalized));
        }
        if (entry.index) g.setIndex(new THREE.BufferAttribute(new TYPES[entry.index.type](blob, entry.index.offset, entry.index.length), 1));
        Object.assign(g.userData, entry.userData);
        g.computeBoundingBox();
        g.computeBoundingSphere();
        return g;
    };
    const map = (object) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, geometry(value)]));
    const g = header.geometries;
    return {
        contract: 1,
        padok: header.padok,
        wheels: header.wheels,
        axles: header.axles,
        tyreWidth: header.tyreWidth,
        bounds: new THREE.Box3(new THREE.Vector3(...header.bounds.min), new THREE.Vector3(...header.bounds.max)),
        lightCentroids: new Map(header.lightCentroids),
        atlas: null,
        uvTransform: header.uvTransform,
        rescueColours: new Map(),
        geometries: {
            lod0: map(g.lod0),
            lod1: { body: geometry(g.lod1.body) },
            lod2: { body: geometry(g.lod2.body) },
            tyres: { lod0: map(g.tyres.lod0), lod1: map(g.tyres.lod1) },
            proxy: geometry(g.proxy),
        },
    };
}

const canvas = document.createElement('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.debug.checkShaderErrors = true;
const gl = renderer.getContext();
const W = 480;
const H = 270;

function shot(scene, camera, width = W, height = H) {
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
}
/** Pixels whose colour differs from b by more than the threshold (sum over RGB). */
function changed(a, b, threshold = 24) {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > threshold) n++;
    }
    return n;
}
function keep(name, pixels, width = W, height = H) {
    attach(width + 'x' + height + ':' + name, pixels);
}

const surface = { height: 0, gradient: 0, bank: 0 };
/** Shows one LOD level and keeps it: the render-time driver would pick its own by distance. */
function holdLevel(rig, level) {
    rig.lod.auto = false;
    if (rig.lod.driver) rig.lod.driver.autoUpdate = false;
    rig.lod.setLevel(level);
}
function pose(rig, steerAngle, vForward = 0, frames = 120) {
    const state = { x: 0, z: 0, heading: 0, vForward, vLateral: 0, yawRate: 0, slip: 0, steer: 0, out: { steerAngle } };
    for (let i = 0; i < frames; i++) updateCarRig(rig, state, surface, 1 / 60, { gLong: 0, gLat: 0 });
    rig.root.updateMatrixWorld(true);
}

try {
    const template = loadTemplate();
    const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    const stage = new THREE.Scene();
    stage.background = new THREE.Color(1, 0, 1);
    stage.environment = environment;
    stage.add(new THREE.HemisphereLight(0xcfe0ff, 0x3a352f, 1.2));
    const sun = new THREE.DirectionalLight(0xfff1dc, 3.0);
    sun.position.set(-4, 5, 3);
    sun.castShadow = true;
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 30 });
    stage.add(sun);
    const chase = new THREE.PerspectiveCamera(40, W / H, 0.1, 200);
    chase.position.set(3.4, 1.8, 6.2);
    chase.lookAt(0, 0.45, 0);
    // The empty stage: a rig's coverage is what it changes.
    const empty = shot(stage, chase);
    const coverage = (pixels, threshold = 24) => changed(pixels, empty, threshold);

    // 1. The player in every view and tier compiles and draws.
    const player = buildCar();
    const shadowProxy = buildCarShadowProxy();
    player.shadowProxy = shadowProxy;
    player.body.add(shadowProxy);
    attachCarTemplate(player, template, { environment });
    setCarShadowProxyGeometry(shadowProxy, template);
    player.setEnvironment(environment);
    const links = createCarLinks();
    stage.add(player.root, links.mesh);
    pose(player, 0.3, 30);
    links.update(player, null);
    const chaseShot = shot(stage, chase);
    keep('player-chase', chaseShot);
    const playerCoverage = coverage(chaseShot);
    player.setRescue(true);
    const rescueShot = shot(stage, chase);
    keep('player-rescue', rescueShot);
    player.setRescue(false);
    record('the player compiles and draws in the chase view and on the rescue tier', playerCoverage > 2000 && coverage(rescueShot) > 2000 && gl.getError() === gl.NO_ERROR,
        playerCoverage + ' / ' + coverage(rescueShot) + ' px, ' + renderer.info.programs.length + ' programs');

    // 2. Onboard from the design eye, pitched 7°: the pillar's three modes.
    const eye = template.padok.eye.design;
    const onboard = new THREE.PerspectiveCamera(55, W / H, 0.03, 500);
    onboard.position.set(eye[0] - 0.03, eye[1] + 0.04, eye[2] - 0.02);
    onboard.lookAt(eye[0] - 0.03, eye[1] + 0.04 - Math.tan(7 * Math.PI / 180), eye[2] + 1);
    player.helmet.visible = false;
    const views = {};
    for (const mode of ['shown', 'ghost', 'hidden']) {
        player.setOnboardView(true, mode);
        links.update(player, null);
        views[mode] = shot(stage, onboard);
        keep('onboard-' + mode, views[mode]);
    }
    player.setOnboardView(false);
    player.helmet.visible = true;
    const pillar = changed(views.shown, views.hidden);
    const ghosted = changed(views.ghost, views.hidden);
    record('onboard: the pillar draws shown, translucent in ghost mode, not at all when hidden', pillar > 200 && ghosted > 50 && changed(views.ghost, views.shown) > 50 && gl.getError() === gl.NO_ERROR,
        pillar + ' px pillar, ' + ghosted + ' px ghost');

    // 3. The links: the front corner from above, with and without the instanced draw.
    const corner = new THREE.PerspectiveCamera(35, W / H, 0.05, 50);
    const fl = template.wheels.fl.hub;
    corner.up.set(0, 0, 1);
    corner.position.set(fl[0] * 0.6, 2.5, fl[2]);
    corner.lookAt(fl[0] * 0.6, 0, fl[2]);
    pose(player, 0.4, 0);
    links.update(player, null);
    const withLinks = shot(stage, corner);
    links.mesh.visible = false;
    const withoutLinks = shot(stage, corner);
    keep('links-front-left', withLinks);
    record('the suspension links draw between the body and the upright', changed(withLinks, withoutLinks) > 150 && gl.getError() === gl.NO_ERROR,
        changed(withLinks, withoutLinks) + ' px of links');
    // Evidence only: on the rescue tier at full lock the links meet the static uprights.
    links.mesh.visible = true;
    pose(player, 0.58, 0);
    player.setRescue(true);
    links.update(player, null);
    keep('links-front-left-rescue-lock', shot(stage, corner));
    player.setRescue(false);
    pose(player, 0.58, 0);
    links.update(player, null);
    keep('links-front-left-lock', shot(stage, corner));
    stage.remove(player.root);
    links.update(null, null);

    // 4. A desktop rival at each level.
    const rival = buildOpponentRigFromTemplate(template, 'lazur', { environment, code: 'ПЕТ' });
    rival.setEnvironment(environment);
    stage.add(rival.root);
    pose(rival, 0.2, 0);
    const rivalShots = [0, 1, 2].map((level) => {
        holdLevel(rival, level);
        const pixels = shot(stage, chase);
        keep('rival-lod' + level, pixels);
        return pixels;
    });
    const levels = rivalShots.map((pixels) => coverage(pixels));
    const steps = [changed(rivalShots[0], rivalShots[1]), changed(rivalShots[1], rivalShots[2])];
    record('a rival compiles and draws at LOD0, LOD1 and LOD2, each level its own meshes', levels.every((n) => n > 2000) && steps.every((n) => n > 20) && gl.getError() === gl.NO_ERROR,
        levels.join(' / ') + ' px, ' + steps.join(' / ') + ' px change per step');
    stage.remove(rival.root);

    // 5. The phone tier: the player at its three levels, a rival at LOD1 / LOD2.
    const phone = buildCar();
    attachCarTemplate(phone, template, { lowPower: true, environment });
    stage.add(phone.root);
    pose(phone, 0, 0);
    const phoneShots = [0, 1, 2].map((level) => {
        holdLevel(phone, level);
        return shot(stage, chase);
    });
    const phoneLevels = phoneShots.map((pixels) => coverage(pixels));
    const phoneSteps = [changed(phoneShots[0], phoneShots[1]), changed(phoneShots[1], phoneShots[2])];
    stage.remove(phone.root);
    const phoneRival = buildOpponentRigFromTemplate(template, 'dunav', { lowPower: true, environment });
    stage.add(phoneRival.root);
    pose(phoneRival, 0, 0);
    const phoneRivalLevels = [1, 2].map((level) => {
        holdLevel(phoneRival, level);
        return coverage(shot(stage, chase));
    });
    stage.remove(phoneRival.root);
    record('the phone tier: the player at LOD0 / LOD1 / LOD2 and a rival at LOD1 / LOD2 draw', [...phoneLevels, ...phoneRivalLevels].every((n) => n > 2000) && phoneSteps.every((n) => n > 20) && gl.getError() === gl.NO_ERROR,
        phoneLevels.join(' / ') + ' and ' + phoneRivalLevels.join(' / ') + ' px, ' + phoneSteps.join(' / ') + ' px change per player step');

    // 6. The ghost hologram.
    const ghost = buildGhostRigFromTemplate(template, 0xfc787c);
    stage.add(ghost.root);
    pose(ghost, 0, 0);
    const ghostShot = shot(stage, chase);
    keep('ghost', ghostShot);
    stage.remove(ghost.root);
    record('the ghost hologram draws', coverage(ghostShot, 6) > 1000 && gl.getError() === gl.NO_ERROR, coverage(ghostShot, 6) + ' px');

    for (const rig of [player, rival, phone, phoneRival, ghost]) rig.dispose();
    links.dispose();
} catch (error) {
    fail(error);
}
finish();
`;
}
