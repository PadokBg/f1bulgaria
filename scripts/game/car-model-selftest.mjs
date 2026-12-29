/**
 * The car loader (car wave 4, LOADER; plan W4-2): a slow model download
 * never leaves the player on the stand-in car, a missing asset keeps it, a
 * started or released game gets no late swap (car.js attachCarModel); a GLB
 * whose contract does not validate resolves no template, so the procedural
 * car stays (no legacy path); a GLB that validates but cannot be built (no
 * helmet layout) puts the rig back as it was and leaves the page cache, so
 * the game starts on the stand-in instead of failing; every fallback says
 * why (carTemplateFailure, the beacon's car_model_fallback); the atlas comes
 * out as data with an identity transform; the model is „Падок P26" and the
 * ghost its LOD1 hologram.
 *
 *   node scripts/game/car-model-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { carTemplateFailure, discardCarTemplate, loadCarTemplate, prepareCarTemplate } from '../../resources/js/game/carModel.js';
import { CAR_GLB_URL, parseWithoutImages } from './lib/car-template.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const glb = readFileSync(CAR_GLB_URL);
/** A fresh glTF result per use: prepareCarTemplate consumes (disposes) the scene's quantized geometries. */
const fresh = () => parseWithoutImages(glb);

// ── Validation: anything off-contract resolves null (W4-2) ───────────────

/**
 * @param {string} label
 * @param {(gltf: object) => object|void} mutate  Breaks one thing in a fresh glTF, or returns a broken stand-in
 */
async function rejects(label, mutate) {
    const gltf = await fresh();
    const broken = mutate(gltf) ?? gltf;
    check(`invalid GLB → no template, the procedural car stays: ${label}`, () => {
        assert.equal(prepareCarTemplate(broken), null);
    });
}

const reference = prepareCarTemplate(await fresh());
assert.ok(reference, 'the shipped GLB prepares');

await rejects('no glTF scene', (gltf) => ({ scene: null, parser: gltf.parser }));
await rejects('no extras.padok on the padok_car root', (gltf) => {
    delete gltf.getObjectByName('padok_car').userData.padok;
});
await rejects('contract 2', (gltf) => {
    const padok = gltf.getObjectByName('padok_car').userData.padok;
    gltf.getObjectByName('padok_car').userData.padok = { ...padok, contract: 2 };
});
await rejects('a contract node is missing (controls)', (gltf) => {
    const node = gltf.getObjectByName('controls');
    node.parent.remove(node);
});
await rejects('a contract node has no mesh (halo_pillar emptied)', (gltf) => {
    const node = gltf.getObjectByName('halo_pillar');
    node.clear();
});
await rejects('a wheel empty is missing (wheel_rr)', (gltf) => {
    const node = gltf.getObjectByName('wheel_rr');
    node.parent.remove(node);
});
await rejects('the body is 5 % longer (4.6 m is asserted, never rescaled to)', (gltf) => {
    gltf.getObjectByName('body').scale.z = 1.05;
});
await rejects('the car floats 2 cm off the ground (y 0 is asserted; the extras hubs float with it)', (gltf) => {
    const root = gltf.getObjectByName('padok_car');
    for (const child of root.children) {
        child.position.y += 0.02;
    }
    const padok = root.userData.padok;
    const wheels = Object.fromEntries(Object.entries(padok.wheels).map(([key, wheel]) => [key, { ...wheel, hub: [wheel.hub[0], wheel.hub[1] + 0.02, wheel.hub[2]] }]));
    root.userData.padok = { ...padok, wheels };
});
await rejects('a wheel empty 1 cm off its extras.wheels hub', (gltf) => {
    gltf.getObjectByName('wheel_fl').position.x += 0.01;
});
await rejects('the descriptors fail validateDescriptors (the rain light id has no lens)', (gltf) => {
    const root = gltf.getObjectByName('padok_car');
    const padok = root.userData.padok;
    root.userData.padok = { ...padok, lights: { ...padok.lights, rain: { ...padok.lights.rain, id: 7 } } };
});
await rejects('the original JSON has no padok_paint material (no UV transform to bake)', (gltf) => ({ scene: gltf.scene, parser: { json: { materials: [] } } }));

check('the template: contract 1, the GLB\'s extras (not a copy), LOD1 / LOD2 bodies, hub-local tyres, a position-only proxy', () => {
    assert.equal(reference.contract, 1);
    assert.equal(reference.padok.name, 'Падок P26');
    assert.ok(reference.geometries.lod1.body.isBufferGeometry && reference.geometries.lod2.body.isBufferGeometry);
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
        const box = reference.geometries.tyres.lod0[key].boundingBox;
        const centre = box.getCenter(new THREE.Vector3());
        assert.ok(centre.length() < 0.01, `${key}: hub-local (centre ${centre.toArray().map((v) => v.toFixed(4))})`);
        assert.ok(Math.abs(box.max.y - reference.wheels[key].radius) < 0.002, `${key}: radius`);
    }
    assert.deepEqual(Object.keys(reference.geometries.proxy.attributes), ['position']);
    for (const geometry of [reference.geometries.lod0.body, reference.geometries.lod1.body, reference.geometries.tyres.lod0.fl]) {
        assert.equal(geometry.getAttribute('color'), undefined, 'COLOR_0 is renamed');
        const data = geometry.getAttribute('aPadok');
        assert.ok(data && data.itemSize === 4 && data.normalized, 'aPadok: the normalized COLOR_0 values, untouched');
        assert.ok(geometry.getAttribute('position').array instanceof Float32Array);
    }
    assert.deepEqual([...reference.lightCentroids.keys()], [1, 2, 3, 4, 5]);
    assert.equal(reference.lightCentroids.get(1).position[0], 0, 'the rain light on the centreline');
});

{
    const gltf = await fresh();
    const map = new THREE.Texture();
    map.colorSpace = THREE.SRGBColorSpace;
    map.offset.set(0, 0.02734375);
    map.repeat.set(3.57471919, 3.8908031);
    map.flipY = false;
    let paint = null;
    gltf.getObjectByName('body').traverse((object) => {
        if (object.isMesh) {
            paint = object.material;
        }
    });
    paint.map = map;
    const template = prepareCarTemplate(gltf);
    check('a decoded atlas (GLTFLoader gives it sRGB with the transform as offset / repeat) is reset to data', () => {
        assert.equal(template.atlas, map);
        assert.equal(map.colorSpace, THREE.NoColorSpace);
        assert.deepEqual([map.offset.x, map.offset.y, map.repeat.x, map.repeat.y, map.rotation], [0, 0, 1, 1, 0]);
        assert.ok(map.matrix.equals(new THREE.Matrix3()), 'texture.matrix identity');
        assert.equal(map.flipY, false);
    });
}

// ── The loader and the rig (car.js) ──────────────────────────────────────

const { attachCarModel, buildCar, buildCarShadowProxy, buildGhostRigFromTemplate, buildOpponentRigFromTemplate } = await import('../../resources/js/game/car.js');

const originalLoad = GLTFLoader.prototype.load;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const timers = new Map();
const rigs = [];
let clock = 0;
let timerId = 0;
let missingAsset = true;
const deliveries = [];

function createRig() {
    const rig = buildCar();
    rigs.push(rig);
    return rig;
}

async function advance(milliseconds) {
    clock += milliseconds;
    for (const [id, timer] of timers) {
        if (timer.at <= clock) {
            timers.delete(id);
            timer.callback();
        }
    }
    // The chains load → template → rig → Game.ready.
    for (let i = 0; i < 8; i++) {
        await Promise.resolve();
    }
}

try {
    deliveries.push(await fresh(), await fresh());
    globalThis.setTimeout = (callback, delay) => {
        timers.set(++timerId, { callback, at: clock + delay });
        return timerId;
    };
    globalThis.clearTimeout = (id) => timers.delete(id);
    GLTFLoader.prototype.load = (_url, onLoad, _onProgress, onError) => {
        setTimeout(() => (missingAsset ? onError(new Error('missing model')) : onLoad(deliveries.shift())), 16000);
    };

    const fallback = createRig();
    const failed = attachCarModel(fallback, () => false);
    await advance(16000);
    const failedResult = await failed;
    check('a missing asset keeps the procedural car (and is not cached: the next game tries again), and says so', () => {
        assert.equal(fallback.model, null);
        assert.ok(fallback.body.children.every((child) => child.visible));
        assert.deepEqual(failedResult, { attached: false, failure: 'load' });
        assert.equal(carTemplateFailure(), 'load');
    });

    missingAsset = false;
    const player = createRig();
    const oldBody = [...player.body.children];
    const oldWheels = [...player.wheels];
    const abandoned = createRig();
    let stale = false;
    let ready = false;
    const attached = attachCarModel(player, () => false).then((result) => {
        ready = true;
        return result;
    });
    const cancelled = attachCarModel(abandoned, () => stale);

    await advance(15000);
    check('readiness waits for the model, not a 15 s timeout', () => {
        assert.equal(ready, false);
    });
    stale = true;
    await advance(1000);
    const [attachedResult, cancelledResult] = await Promise.all([attached, cancelled]);
    check('the results: attached, and a game that moved on is no failure', () => {
        assert.deepEqual(attachedResult, { attached: true, failure: null });
        assert.deepEqual(cancelledResult, { attached: false, failure: null });
        assert.equal(carTemplateFailure(), null);
    });

    check('the P26 replaces the stand-in even after a download over 15 s: „car-padok", its wheels on the unsprung pivots', () => {
        assert.equal(player.model?.name, 'car-padok');
        assert.ok(oldBody.filter((child) => !child.userData.carLight).every((child) => !child.visible), 'the stand-in body is hidden');
        assert.ok(oldWheels.every((wheel) => !wheel.steer.visible), 'the stand-in wheels are hidden');
        assert.equal(player.wheels.length, 4);
        assert.ok(player.wheels.every((wheel) => wheel.steer.parent === player.unsprung));
        assert.equal(player.descriptors?.source, 'padok');
    });
    check('a started or released game gets no late swap', () => {
        assert.equal(abandoned.model, null);
        assert.ok(abandoned.body.children.every((child) => child.visible));
    });

    const template = await loadCarTemplate();
    check('the cached template serves every later caller (one download a page)', () => {
        assert.ok(template && template.contract === 1);
        assert.equal(deliveries.length, 1, 'one delivery for the two games after the failure: the success is cached');
    });
    const ghost = buildGhostRigFromTemplate(template, 0xfc787c);
    rigs.push(ghost);
    check('the ghost is the LOD1 hologram: body + 4 tyres, one additive material, no shadows', () => {
        const meshes = [];
        ghost.root.traverse((object) => {
            if (object.isMesh) {
                meshes.push(object);
            }
        });
        assert.equal(meshes.length, 5);
        assert.ok(meshes.every((mesh) => mesh.material.name === 'car-hologram' && mesh.material === meshes[0].material && !mesh.castShadow));
        assert.ok(meshes.some((mesh) => mesh.geometry === template.geometries.lod1.body));
        ghost.setTint(0x9fc8ff);
        assert.equal(meshes[0].material.uniforms.uTint.value.getHex(), 0x9fc8ff);
    });

    // ── A GLB that validates but cannot be built (car wave 4 review) ─────
    // extras.padok.helmet = null passes prepareCarTemplate; attachCarTemplate
    // throws in buildHelmet. Before the fix that rejected Game.ready
    // ('Графиката не тръгна', warmup_failed) on every retry of the page load.
    const withoutHelmet = async () => {
        const gltf = await fresh();
        const root = gltf.getObjectByName('padok_car');
        root.userData.padok = { ...root.userData.padok, helmet: null };
        return gltf;
    };
    const unbuildable = prepareCarTemplate(await withoutHelmet());
    check("the review's bad-helmet GLB passes validation (so only the build can catch it)", () => {
        assert.ok(unbuildable && unbuildable.contract === 1);
        assert.throws(() => buildOpponentRigFromTemplate(unbuildable, unbuildable.padok.regions.rivals[0], {}), 'its rivals cannot be built either (Game guards each)');
    });
    discardCarTemplate(template);
    check('discardCarTemplate drops the cached template (the next game loads again)', () => {
        assert.equal(carTemplateFailure(), 'build');
    });

    /** Everything attachCarTemplate may touch on a Game-like rig (a shadow proxy on the body). */
    const fingerprint = (rig) => ({
        fields: new Map(Object.entries(rig)),
        environment: { ...rig.environment },
        body: rig.body.children.map((child) => [child, child.visible]),
        unsprung: rig.unsprung.children.map((child) => [child, child.visible]),
        wheels: rig.wheels.map((wheel) => [wheel.steer, wheel.steer.visible]),
        proxy: rig.shadowProxy?.geometry ?? null,
    });
    const sameFingerprint = (before, after, label) => {
        assert.deepEqual([...after.fields.keys()].sort(), [...before.fields.keys()].sort(), `${label}: the rig's fields`);
        for (const [key, value] of before.fields) {
            assert.ok(after.fields.get(key) === value, `${label}: rig.${key} is the same object again`);
        }
        assert.ok(after.environment.texture === before.environment.texture && after.environment.rotation === before.environment.rotation, `${label}: environment`);
        for (const name of ['body', 'unsprung', 'wheels']) {
            assert.equal(after[name].length, before[name].length, `${label}: ${name} children`);
            after[name].forEach(([object, visible], i) => {
                assert.ok(object === before[name][i][0] && visible === before[name][i][1], `${label}: ${name}[${i}] and its visibility`);
            });
        }
        assert.ok(after.proxy === before.proxy, `${label}: the shadow proxy's geometry`);
    };

    const victim = createRig();
    const victimProxy = buildCarShadowProxy();
    victim.shadowProxy = victimProxy;
    victim.body.add(victimProxy);
    victim.setWet(1);
    victim.setOnboardView(true, 'hidden');
    const before = fingerprint(victim);
    // The spare good delivery from the start is never asked for (the success was cached).
    deliveries.length = 0;
    deliveries.push(await withoutHelmet());
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args);
    let buildResult;
    try {
        const pending = attachCarModel(victim, () => false, () => {}, { lowPower: false });
        await advance(16000);
        buildResult = await pending;
    } finally {
        console.error = originalError;
    }
    check("a GLB that validates but cannot be built: attachCarModel resolves (never rejects), says 'build', puts the rig back exactly as it was", () => {
        assert.deepEqual(buildResult, { attached: false, failure: 'build' });
        assert.equal(carTemplateFailure(), 'build');
        assert.equal(errors.length, 1, 'one console.error for the developer');
        sameFingerprint(before, fingerprint(victim), 'after the failed build');
        assert.equal(victim.model, null);
        assert.equal(victim.descriptors.source, 'procedural');
    });

    deliveries.push(await (async () => {
        const gltf = await fresh();
        const root = gltf.getObjectByName('padok_car');
        root.userData.padok = { ...root.userData.padok, contract: 2 };
        return gltf;
    })());
    const contractPending = attachCarModel(victim, () => false);
    await advance(16000);
    const contractResult = await contractPending;
    check("the unbuildable template left the page cache: the next game loads again (a contract-2 file now: 'contract')", () => {
        assert.deepEqual(contractResult, { attached: false, failure: 'contract' });
        sameFingerprint(before, fingerprint(victim), 'after the contract failure');
    });

    deliveries.push(await fresh());
    const retryPending = attachCarModel(victim, () => false);
    await advance(16000);
    const retryResult = await retryPending;
    check('the rolled-back rig is still a working stand-in: a good file puts the P26 on it (the wet request kept)', () => {
        assert.deepEqual(retryResult, { attached: true, failure: null });
        assert.equal(victim.model?.name, 'car-padok');
        assert.equal(victim.descriptors.source, 'padok');
        assert.equal(victim.wet, 1);
        assert.ok(victim.shadowProxy === victimProxy && victimProxy.geometry !== before.proxy, "the GLB's shadow proxy in the same mesh");
        assert.equal(deliveries.length, 0);
    });
} finally {
    GLTFLoader.prototype.load = originalLoad;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    for (const rig of rigs) {
        rig.dispose?.();
    }
}

console.log(`\ncar model: ${checks} checks passed.`);
