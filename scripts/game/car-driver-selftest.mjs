/**
 * The player's driver (step 7 W7, item 12): carDriver.js on the shipped „Падок
 * P26", in Node.
 *
 * - The mesh: one, under the helmet, at most 900 triangles, every part's faces
 *   outwards, the right half the mirror of the left.
 * - What is drawn: as many meshes as before (his wheel in the place of the car
 *   file's); in the driver's view and on tier R exactly the car without him,
 *   through the real camera.js and tvDirector.js too.
 * - 0 new programs: three's own program key (WebGLPrograms, three r180) of his
 *   material is the helmet's on every desktop tier, by day and night, and with
 *   the real shadow cascades' patch from his first draw on; cloth without a
 *   coat, or without that patch, would be a program of its own.
 * - Colours: the cockpit's overalls, gloves and cuffs; dark grips; no colour
 *   that the flash meter could count as a saturated red.
 * - The gloves hold the grips where the car file has them, 14 mm higher.
 * - Steering: the hands and the wheel turn as one, to the side of the front
 *   wheels, 5.5 times as far in small corrections, never past 22°; the shoulders
 *   and the chest stay; no face turns over; the head's lean moves none of him.
 * - At every angle: no triangle of his crosses the tub, its rim or the halo, only
 *   the sleeves and the chest reach into the headrest's pads, and the arms never
 *   cross the wheel.
 * - Uploads only when the wheel turns, nothing while he is hidden; no allocation
 *   per frame (a TurboFan probe with a leak control); freed with the car.
 * - carFinish.js: once per Game on a desktop, nothing on a phone, no arms on a rival.
 *
 *   node scripts/game/car-driver-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { createChaseCamera } from '../../resources/js/game/camera.js';
import { attachCarTemplate, buildCar, buildOpponentRigFromTemplate, updateCarRig } from '../../resources/js/game/car.js';
import { attachDriver } from '../../resources/js/game/carDriver.js';
import * as carFinish from '../../resources/js/game/carFinish.js';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { GLOVE_COLOURWAY, GLOVE_COLOURWAYS } from '../../resources/js/game/cockpitHands.js';
import { PALETTE } from '../../resources/js/game/cockpitMaterials.js';
import { createCascadedShadows } from '../../resources/js/game/csm.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { createTvDirector } from '../../resources/js/game/tvDirector.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { FLASH_RULES } from './lib/flash-meter.mjs';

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

/** The steering of the outside car: the wheel's largest turn (rad) and the front wheels' angles the checks step through. */
const LOCK = 0.38;
const ANGLES = [0, 0.004, 0.01, 0.02, 0.035, 0.06, 0.1, 0.2, 0.67].flatMap((angle) => (angle ? [angle, -angle] : [0]));

const template = await loadShippedCarTemplate();
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]));
    process.exit(0);
}

// ── The car, with and without him ────────────────────────────────────────

/** The Game fields the module and its caller read, round a real rig in a real scene. */
function gameWith({ lowPower = false, rivals = [] } = {}) {
    const environment = new THREE.Texture();
    const environmentRotation = new THREE.Euler(0, 0.7, 0);
    const scene = new THREE.Scene();
    const carRig = buildCar();
    attachCarTemplate(carRig, template, { lowPower, environment, environmentRotation });
    const opponents = rivals.map((palette) => ({ rig: buildOpponentRigFromTemplate(template, palette, { lowPower, environment, environmentRotation }) }));
    scene.add(carRig.root, ...opponents.map((opp) => opp.rig.root));
    Object.assign(scene, { environment, environmentRotation });
    return {
        carRig, scene, opponents, lowPower, carTemplate: template, carEffects: {}, cascadedShadows: null, camera: new THREE.PerspectiveCamera(),
        renderTier: { tier: lowPower ? 'P' : 'H', paint: { detail: lowPower ? 'basic' : 'full' } }, atmosphere: { night: false }, disposed: false,
    };
}

/** A game whose car has its driver, after the renderer's first walk over the scene. */
function withDriver(options) {
    const game = gameWith(options);
    attachDriver(game);
    game.scene.updateMatrixWorld();
    return { game, rig: game.carRig, driver: game.carRig.helmet.children[0] };
}

/** Steers the front wheels (as updateCarRig leaves them) and lets the renderer walk the scene. */
function steer({ game, rig }, angle) {
    rig.frontWheels.forEach((wheel) => { wheel.rotation.y = angle; });
    game.scene.updateMatrixWorld();
}

/** Every mesh the renderer would draw: itself and all above it visible. */
function drawn(root) {
    const list = [];
    const walk = (object) => {
        if (object.visible) {
            if (object.isMesh) {
                list.push(object);
            }
            object.children.forEach(walk);
        }
    };
    walk(root);
    return list;
}
const names = (meshes) => meshes.map((mesh) => mesh.name).sort();

/** A vertex in the car's body frame. */
const inBody = (driver, i) => new THREE.Vector3().fromBufferAttribute(driver.geometry.attributes.position, i).applyMatrix4(driver.matrix);

/**
 * His parts (tubes that share no vertex): their vertices and triangles, named by colour and place.
 *
 * @returns {Array<{name: string, side: number, vertices: number[], triangles: number[][]}>}
 */
function partsOf(driver) {
    const { index, attributes: { color, position } } = driver.geometry;
    const root = Array.from({ length: position.count }, (_, i) => i);
    const find = (i) => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < index.count; i += 3) {
        root[find(index.getX(i))] = find(index.getX(i + 1));
        root[find(index.getX(i + 1))] = find(index.getX(i + 2));
    }
    const parts = new Map();
    root.forEach((_, i) => {
        const key = find(i);
        parts.set(key, parts.get(key) ?? { vertices: [], triangles: [] });
        parts.get(key).vertices.push(i);
    });
    for (let i = 0; i < index.count; i += 3) {
        parts.get(find(index.getX(i))).triangles.push([index.getX(i), index.getX(i + 1), index.getX(i + 2)]);
    }
    return [...parts.values()].map((part) => {
        const cloth = new Set(part.vertices.map((i) => wearing(color, i)));
        const name = cloth.has('cuff') ? 'arm' : cloth.has('suit') ? 'chest' : cloth.has('glove') ? (cloth.has('rubber') ? 'hand' : 'thumb')
            : Math.max(...part.vertices.map((i) => Math.abs(position.getX(i)))) > 0.05 ? 'wheel' : 'column';
        return { name, side: part.vertices[0] < position.count / 2 ? 1 : -1, ...part };
    });
}

/** The module's four colours, from its text. */
const source = readFileSync(new URL('../../resources/js/game/carDriver.js', import.meta.url), 'utf8');
const COLOURS = /const COLOURS = \[([^\]]+)\]/.exec(source)[1].split(',').map((hex) => new THREE.Color(Number(hex)));
const CLOTHS = ['suit', 'glove', 'cuff', 'rubber'];

/** Which of them a vertex wears: shading scales all three channels alike, so the hue tells. */
function wearing(color, i) {
    const [r, g, b] = [color.getX(i), color.getY(i), color.getZ(i)];
    const off = COLOURS.map((c) => Math.abs(b / r - c.b / c.r) + Math.abs(g / r - c.g / c.r));
    return CLOTHS[off.indexOf(Math.min(...off))];
}

// ── The mesh ─────────────────────────────────────────────────────────────

check('one mesh under the helmet, at most 900 triangles, position, normal and colour alone; twelve parts, every one with its faces outwards; the right half is the mirror of the left', () => {
    const { rig, driver } = withDriver();
    assert.equal(rig.helmet.children.length, 1);
    assert.ok(driver.isMesh && !driver.isSkinnedMesh && !driver.isInstancedMesh && driver.name === 'car-driver');
    assert.deepEqual([driver.castShadow, driver.receiveShadow, driver.frustumCulled], [false, true, false]);
    const { index, attributes, morphAttributes } = driver.geometry;
    const triangles = index.count / 3;
    assert.ok(triangles <= 900, `${triangles} triangles`);
    assert.deepEqual([Object.keys(attributes).sort(), Object.keys(morphAttributes)], [['color', 'normal', 'position'], []]);
    for (const attribute of Object.values(attributes)) {
        assert.ok(attribute.itemSize === 3 && attribute.array.every(Number.isFinite));
    }
    for (let i = 0; i < attributes.normal.count; i++) {
        assert.ok(Math.abs(new THREE.Vector3().fromBufferAttribute(attributes.normal, i).length() - 1) < 1e-3, `normal ${i}`);
    }
    const parts = partsOf(driver);
    assert.deepEqual(parts.map((part) => part.name).sort(), ['arm', 'chest', 'column', 'hand', 'thumb', 'wheel'].flatMap((name) => [name, name]));
    for (const { name, vertices, triangles: faces } of parts) {
        const centre = vertices.reduce((sum, i) => sum.add(inBody(driver, i)), new THREE.Vector3()).divideScalar(vertices.length);
        const volume = faces.reduce((sum, face) => {
            const [a, b, c] = face.map((i) => inBody(driver, i).sub(centre));
            return sum + a.dot(b.cross(c)) / 6;
        }, 0);
        assert.ok(volume > 2e-6, `${name}: ${(volume * 1e6).toFixed(1)} cm³ inside its faces`);
    }
    const half = attributes.position.count / 2;
    for (let i = 0; i < half; i++) {
        for (const [attribute, mirror] of [[attributes.position, -1], [attributes.normal, -1], [attributes.color, 1]]) {
            const [l, r] = [i, i + half].map((v) => [attribute.getX(v), attribute.getY(v), attribute.getZ(v)]);
            assert.ok(Math.abs(l[0] - mirror * r[0]) < 1e-6 && Math.abs(l[1] - r[1]) < 1e-6 && Math.abs(l[2] - r[2]) < 1e-6, `vertex ${i}`);
        }
    }
    console.log(`    ${triangles} triangles, ${attributes.position.count} vertices`);
    rig.dispose();
});

// ── What is drawn ────────────────────────────────────────────────────────

check('as many meshes as without him: his own wheel for the car file\'s; in the driver\'s view and on tier R exactly the car without him, and back; a change of the halo\'s view does not bring the file\'s wheel back', () => {
    const plain = gameWith();
    const state = withDriver();
    const { game, rig, driver } = state;
    const both = (act) => {
        for (const { carRig, scene } of [plain, game]) {
            act(carRig);
            scene.updateMatrixWorld();
        }
        return [plain, game].map(({ carRig }) => names(drawn(carRig.root)));
    };
    const [before, after] = both(() => {});
    assert.equal(after.length, before.length, 'no draw call more');
    assert.deepEqual(after, before.map((name) => (name === 'car-controls' ? 'car-driver' : name)).sort());
    // The driver's view (camera.js hides the helmet and tells the rig), on tier R too.
    const lookOut = (car) => { car.helmet.visible = false; car.setOnboardView(true); };
    for (const rescued of [false, true]) {
        const [onboard, withHim] = both((car) => { car.setRescue(rescued); lookOut(car); });
        assert.deepEqual(withHim, onboard, `the driver's view, tier R ${rescued}`);
        assert.ok(!onboard.includes('car-controls') && !onboard.includes('helmet'));
    }
    both((car) => car.setRescue(false));
    both((car) => { car.helmet.visible = true; car.setOnboardView(false, 'ghost'); });
    assert.ok(names(drawn(rig.root)).includes('car-driver') && !names(drawn(rig.root)).includes('car-controls'));
    const [rescue, rescued] = both((car) => car.setRescue(true));
    assert.deepEqual(rescued, rescue);
    const [own, his] = [plain, game].map(({ carRig }) => drawn(carRig.root).map((mesh) => [mesh.name, mesh.material.name, mesh.geometry.attributes.position.array.length]));
    assert.deepEqual(his, own, 'tier R: the very same car');
    steer(state, 0.2);
    assert.deepEqual(rig.model.getObjectByName('car-controls').matrixWorld.elements, rig.model.getObjectByName('car-body').matrixWorld.elements, 'whose wheel does not turn');
    both((car) => car.setRescue(false));
    assert.ok(driver.visible && names(drawn(rig.root)).includes('car-driver'));
    plain.carRig.dispose();
    rig.dispose();
});

check('through the real camera.js and tvDirector.js: in the chase view, on TV, from the T-camera, the pod and the helicopter he is there; in the driver\'s view, live and in a replay, he is not', () => {
    const radius = 300;
    const points = Array.from({ length: 472 }, (_, i) => [radius * Math.cos((2 * Math.PI * i) / 472), 0, radius * Math.sin((2 * Math.PI * i) / 472)]);
    const length = 2 * Math.PI * radius;
    const track = prepareTrack({ slug: 'driver-ring', name: 'Ring', points, spacing: length / 472, width: 12, length });
    const frames = Float32Array.from({ length: 1800 }, (_, i) => {
        const a = Math.floor(i / 3) / radius;
        return [radius * Math.cos(a), radius * Math.sin(a), Math.atan2(-Math.sin(a), Math.cos(a))][i % 3];
    });
    const { game, rig, driver } = withDriver();
    const halo = new THREE.Group();
    halo.visible = false;
    const chaseCamera = createChaseCamera(game.camera, track, { circuit: CIRCUITS.monza, rig, halo });
    const director = createTvDirector(game.camera, track, CIRCUITS.monza, { rig, chaseCamera, halo, loop: true });
    const seen = (view, wanted) => {
        game.scene.updateMatrixWorld();
        assert.equal(drawn(rig.root).includes(driver), wanted, view);
        assert.equal(drawn(rig.root).includes(rig.helmet), wanted, `${view}: as the helmet`);
        assert.ok(!names(drawn(rig.root)).includes('car-controls'), `${view}: never two wheels`);
    };
    seen('chase', true);
    chaseCamera.setMode('onboard');
    seen('onboard', false);
    chaseCamera.setMode('chase');
    seen('chase again', true);
    assert.equal(director.start(frames), true);
    for (const view of ['tv', 'onboard', 'tcam', 'pod', 'onboard', 'heli', 'chase']) {
        director.setCamera(view);
        director.update(1 / 60);
        seen(`replay: ${view}`, view !== 'onboard');
    }
    rig.dispose();
});

// ── The program ──────────────────────────────────────────────────────────

/**
 * three's own key for the program a mesh draws with (WebGLPrograms.getParameters and getProgramCacheKey, r180).
 *
 * @param {THREE.Mesh} mesh
 * @param {{composer: boolean, night?: boolean, shadows?: number}} state  shadows: the lights that cast (the cascades)
 */
function programKey(mesh, { composer, night = false, shadows = 1 }) {
    const renderer = {
        getRenderTarget: () => (composer ? { isXRRenderTarget: false } : null),
        toneMapping: THREE.NeutralToneMapping,
        outputColorSpace: THREE.SRGBColorSpace,
        shadowMap: { enabled: shadows > 0, type: THREE.PCFSoftShadowMap },
        state: { buffers: { depth: { getReversed: () => false } } },
    };
    // The scene's own sky, as PMREM: neither the helmet nor the driver has a map of its own.
    const sky = { mapping: THREE.CubeUVReflectionMapping, image: { height: 2048 } };
    const programs = new WebGLPrograms(renderer, { get: () => null }, { get: (map) => (map ? sky : null) }, { has: () => true },
        { precision: 'highp', vertexTextures: true, logarithmicDepthBuffer: false, getMaxPrecision: (precision) => precision }, null, { numPlanes: 0, numIntersection: 0 });
    const casting = Array.from({ length: shadows }, () => 1);
    // Monza by day and Las Vegas by night, as the lab's program lists have them: the sun or its cascades, the exhaust's lamp, the floodlights.
    const lights = {
        directional: [...(casting.length ? casting : [1]), ...(night ? [1] : [])], point: [1], spot: night ? [1, 1, 1, 1] : [], spotLightMap: [], rectArea: [], hemi: [1],
        directionalShadowMap: casting, pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0,
    };
    return programs.getProgramCacheKey(programs.getParameters(mesh.material, lights, casting, { fog: new THREE.Fog(0xffffff, 100, 1400), environment: new THREE.Texture() }, mesh));
}

/** The real cascades of csm.js over a game's scene, as Game builds them. */
function cascades(game, csmQuality) {
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(30, 60, 40);
    sun.castShadow = true;
    game.scene.add(sun, sun.target);
    game.camera.position.set(0, 3, -9);
    game.camera.updateMatrixWorld();
    const controller = createCascadedShadows({
        camera: game.camera, scene: game.scene, lightDirection: sun.position, quality: { csmQuality },
        renderer: { isWebGLRenderer: true, shadowMap: { enabled: true }, capabilities: { maxTextureSize: 4096 } },
    });
    assert.equal(controller.error, null);
    return controller;
}

check('0 new programs: three\'s own key of his material is the helmet\'s on L and with the cascades of M, H and U, by day and night, direct and composer, from his first draw; without the coat, or without the cascades\' patch, it would be another', () => {
    const { rig, driver } = withDriver();
    assert.notEqual(driver.material, rig.helmet.material);
    assert.deepEqual([driver.material.roughness, driver.material.metalness, driver.material.specularIntensity], [1, 0, 0], 'cloth');
    assert.ok(rig.helmet.material.clearcoat === 1 && driver.material.clearcoat > 0 && driver.material.clearcoat < 0.01);
    for (const night of [false, true]) {
        for (const shadows of [0, 1]) {
            assert.equal(programKey(driver, { composer: false, night, shadows }), programKey(rig.helmet, { composer: false, night, shadows }), `L, night ${night}, shadows ${shadows}`);
        }
    }
    const bare = new THREE.Mesh(driver.geometry, Object.assign(driver.material.clone(), { clearcoat: 0 }));
    assert.notEqual(programKey(bare, { composer: false }), programKey(rig.helmet, { composer: false }), 'the key sees the coat');
    rig.dispose();
    for (const [quality, tier] of [['medium', 'M'], ['high', 'H'], ['ultra', 'U']]) {
        const game = gameWith();
        game.cascadedShadows = cascades(game, quality);
        const { helmet } = game.carRig;
        assert.ok(hasPatch(helmet.material, 'cascaded-shadows'), `${tier}: the helmet has the cascades' patch`);
        attachDriver(game);
        const [his] = helmet.children;
        for (const night of [false, true]) {
            const state = { composer: true, night, shadows: game.cascadedShadows.cascades };
            assert.equal(programKey(his, state), programKey(helmet, state), `${tier}, night ${night}`);
        }
        const late = gameWith();
        attachDriver(late);
        assert.notEqual(programKey(late.carRig.helmet.children[0], { composer: true }), programKey(helmet, { composer: true }), `${tier}: the key sees the patch`);
        game.cascadedShadows.dispose();
        [game, late].forEach(({ carRig }) => carRig.dispose());
    }
});

// ── Colours ──────────────────────────────────────────────────────────────

check('colours: the overalls, gloves and cuffs of the cockpit (cockpitMaterials, cockpitHands), the grips darker than a third of the gloves; greys alone, far from the flash meter\'s saturated red', () => {
    const { fabric, cuff } = GLOVE_COLOURWAYS[GLOVE_COLOURWAY];
    assert.deepEqual(COLOURS.slice(0, 3).map((colour) => colour.getHex()), [PALETTE.sleeve.suit, fabric, cuff]);
    const { rig, driver } = withDriver();
    const { color } = driver.geometry.attributes;
    const brightest = {};
    for (let i = 0; i < color.count; i++) {
        const rgb = [color.getX(i), color.getY(i), color.getZ(i)];
        assert.ok(rgb[0] / (rgb[0] + rgb[1] + rgb[2]) < 0.45 * FLASH_RULES.redSaturation, `vertex ${i}: ${rgb}`);
        assert.ok(Math.max(...rgb) < 1.2 * Math.min(...rgb), `vertex ${i} is grey: ${rgb}`);
        brightest[wearing(color, i)] = Math.max(brightest[wearing(color, i)] ?? 0, rgb[1]);
    }
    assert.deepEqual(Object.keys(brightest).sort(), [...CLOTHS].sort());
    assert.ok(brightest.rubber < brightest.glove / 3, JSON.stringify(brightest));
    rig.dispose();
});

// ── The grips ────────────────────────────────────────────────────────────

const mean = (points) => points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);

/** A grip of the car file's wheel, one of the two prow-coloured capsules of `controls`: its middle, the way it runs, its length. */
function fileGrip(side) {
    const { position, aPadok } = template.geometries.lod0.controls.attributes;
    const { prow } = template.padok.regions.ids;
    const points = [];
    for (let i = 0; i < position.count; i++) {
        if (Math.round(aPadok.getComponent(i, 3) * 8) === prow && position.getX(i) * side > 0) {
            points.push(new THREE.Vector3().fromBufferAttribute(position, i));
        }
    }
    const middle = mean(points);
    const along = mean(points.filter((p) => p.y > middle.y)).sub(mean(points.filter((p) => p.y < middle.y))).normalize();
    const places = points.map((p) => p.clone().sub(middle).dot(along));
    return { middle, along, length: Math.max(...places) - Math.min(...places) };
}

check('the gloves hold the grips of the car file\'s wheel: on their line, 14 mm higher, the glove all round, the end of the grip in sight', () => {
    const { rig, driver } = withDriver();
    const { color } = driver.geometry.attributes;
    for (const { side, vertices } of partsOf(driver).filter((part) => part.name === 'hand')) {
        const grip = fileGrip(side);
        const worn = (cloth) => vertices.filter((i) => wearing(color, i) === cloth).map((i) => inBody(driver, i));
        const line = new THREE.Vector3(0, Math.cos(0.384), -Math.sin(0.384));
        assert.ok(grip.along.dot(line) > Math.cos(0.02), 'the file\'s grips lean 22°');
        // From the middle of the file's grip, 14 mm higher: how far along its line, how far beside it.
        const middle = grip.middle.clone().setY(grip.middle.y + 0.014);
        const along = (p) => p.clone().sub(middle).dot(line);
        const beside = (p) => p.clone().sub(middle).addScaledVector(line, -along(p)).length();
        assert.ok(beside(mean(worn('glove'))) < 0.003, `side ${side}: ${(beside(mean(worn('glove'))) * 1000).toFixed(1)} mm beside the grip`);
        assert.ok(worn('glove').every((p) => beside(p) > 0.0155), 'the glove is round the rubber (radius 16.1 mm)');
        const [glove, rubber] = ['glove', 'rubber'].map((cloth) => Math.max(...worn(cloth).map(along)));
        assert.ok(rubber - glove > 0.015 && Math.abs(rubber - grip.length / 2) < 0.003, `${((rubber - glove) * 1000).toFixed(0)} mm of the grip over the glove, up to where the file's ends`);
    }
    rig.dispose();
});

// ── Steering ─────────────────────────────────────────────────────────────

/** The turn of the wheel (rad, + to the left): the line across it, in its own frame. */
function turnOf(driver) {
    const { position } = driver.geometry.attributes;
    const [left, right] = [1, -1].map((side) => {
        const { vertices } = partsOf(driver).find((part) => part.name === 'hand' && part.side === side);
        return vertices.reduce((sum, i) => sum.add(new THREE.Vector3().fromBufferAttribute(position, i)), new THREE.Vector3()).divideScalar(vertices.length);
    });
    return Math.atan2(right.y - left.y, left.x - right.x);
}

check('steering: as updateCarRig steers the front wheels, left hand down in a left-hander; 5.5 times as far in small corrections, more for more, never past 22°, both sides alike', () => {
    const state = withDriver();
    const { game, rig, driver } = state;
    let last = 0;
    for (let angle = 0; angle < 0.7; angle += 0.01) {
        steer(state, angle);
        const turn = turnOf(driver);
        assert.ok(turn >= last - 1e-3 && turn <= LOCK + 1e-3, `${angle.toFixed(2)}: ${turn}`);
        steer(state, -angle);
        assert.ok(Math.abs(turnOf(driver) + turn) < 1.1e-3, 'both sides alike');
        last = turn;
    }
    assert.ok(last > LOCK - 1e-3, `all the way: ${last}`);
    steer(state, 0.008);
    assert.ok(Math.abs(turnOf(driver) / 0.008 - 5.5) < 0.1, `${(turnOf(driver) / 0.008).toFixed(2)} times`);
    // The real path: 2 s at 12 m/s with the wheel to the left, then to the right.
    const car = { x: 3, z: -8, heading: 0.4, vForward: 12, vLateral: 0, yawRate: 0, slip: 0, steer: 1 };
    for (const [input, sign] of [[1, 1], [-1, -1]]) {
        car.steer = input;
        for (let i = 0; i < 120; i++) {
            updateCarRig(rig, car, { height: 0.2, gradient: 0.01, bank: 0.02 }, 1 / 60);
            game.scene.updateMatrixWorld();
        }
        assert.ok(rig.frontWheels[0].rotation.y * sign > 0.3 && turnOf(driver) * sign > LOCK - 2e-3, `steer ${input}: the front wheels ${rig.frontWheels[0].rotation.y.toFixed(2)}, his ${turnOf(driver).toFixed(2)}`);
        const [left, right] = [1, -1].map((side) => mean(partsOf(driver).find((part) => part.name === 'hand' && part.side === side).vertices.map((i) => inBody(driver, i))));
        assert.ok(left.x > 0 && right.x < 0 && Math.sign(right.y - left.y) === sign, 'to the left the left hand (+x) goes down');
    }
    rig.dispose();
});

check('the wheel, the gloves and the grips turn as one piece about the wheel\'s axis, in the frame of that very walk; the chest and the roots of the arms stay to the bit, the column does not swing; no face turns over', () => {
    const state = withDriver();
    const { driver } = state;
    const { position, normal } = driver.geometry.attributes;
    const [restPosition, restNormal] = [position.array.slice(), normal.array.slice()];
    const parts = partsOf(driver);
    const vector = (array, i) => new THREE.Vector3().fromArray(array, i * 3);
    const faceNormal = (array, [a, b, c]) => vector(array, b).sub(vector(array, a)).cross(vector(array, c).sub(vector(array, a)));
    for (const angle of ANGLES) {
        steer(state, angle);
        const turn = turnOf(driver);
        assert.ok(Math.abs(turn - LOCK * Math.tanh((5.5 / LOCK) * angle)) < 1.1e-3, `${angle}: ${turn}`);
        const about = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -turn);
        for (const { name, vertices, triangles } of parts) {
            for (const i of vertices) {
                const [was, is] = [vector(restPosition, i), vector(position.array, i)];
                if (['hand', 'thumb', 'wheel'].includes(name)) {
                    assert.ok(was.clone().applyQuaternion(about).distanceTo(is) < 2e-6, `${name} ${i} turns with the wheel`);
                    assert.ok(vector(restNormal, i).applyQuaternion(about).distanceTo(vector(normal.array, i)) < 2e-5, `${name} ${i}: its normal too`);
                } else if (name === 'chest' || (name === 'arm' && was.applyMatrix4(driver.matrix).z < 0.12)) {
                    assert.ok(vector(restPosition, i).equals(is), `${name} ${i} stays`);
                } else if (name === 'column') {
                    assert.ok(vector(restPosition, i).distanceTo(is) < 0.006, `${name} ${i}: no swing`);
                }
            }
            for (const face of triangles) {
                const [before, after] = [faceNormal(restPosition, face), faceNormal(position.array, face)];
                assert.ok(before.length() < 1e-9 || before.normalize().dot(after.normalize()) > 0.5, `${name}: a face turns over at ${angle}`);
            }
        }
    }
    state.rig.dispose();
});

check('on the car, not on the head: the body carries him, the helmet\'s lean does not', () => {
    const { game, rig, driver } = withDriver();
    rig.root.position.set(40, 1, -70);
    rig.root.rotation.set(0.03, 1.2, -0.02);
    rig.body.position.y = -0.012;
    rig.body.rotation.set(0.02, 0, -0.03);
    rig.helmet.rotation.z = 0.12;
    game.scene.updateMatrixWorld();
    const wanted = new THREE.Matrix4().multiplyMatrices(rig.body.matrixWorld, driver.matrix);
    driver.matrixWorld.elements.forEach((value, i) => assert.ok(Math.abs(value - wanted.elements[i]) < 1e-9));
    assert.ok(new THREE.Vector3(0, 0, 0).applyMatrix4(driver.matrix).distanceTo(new THREE.Vector3(0, 0.5496, 0.2209)) < 1e-9);
    rig.dispose();
});

// ── Never through the car ────────────────────────────────────────────────

const CELL = 0.03;

/** A triangle with its box. */
function boxed(corners) {
    return { corners, box: new THREE.Box3().setFromPoints(corners) };
}

/** The triangles of a mesh of the car file near the cockpit, in cells of 3 cm. */
function cells(geometry) {
    const { index, attributes: { position } } = geometry;
    const grid = new Map();
    const zone = new THREE.Box3(new THREE.Vector3(-0.3, 0.4, -0.35), new THREE.Vector3(0.3, 0.85, 0.5));
    for (let i = 0; i < index.count; i += 3) {
        const triangle = boxed([0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, index.getX(i + k))));
        if (triangle.box.intersectsBox(zone)) {
            eachCell(triangle.box.clone().intersect(zone), (key) => {
                if (!grid.has(key)) {
                    grid.set(key, []);
                }
                grid.get(key).push(triangle);
            });
        }
    }
    return grid;
}

function eachCell(box, visit) {
    for (let x = Math.floor(box.min.x / CELL); x <= Math.floor(box.max.x / CELL); x++) {
        for (let y = Math.floor(box.min.y / CELL); y <= Math.floor(box.max.y / CELL); y++) {
            for (let z = Math.floor(box.min.z / CELL); z <= Math.floor(box.max.z / CELL); z++) {
                visit(`${x},${y},${z}`);
            }
        }
    }
}

const ray = new THREE.Ray();
const hit = new THREE.Vector3();

/** Where an edge of one triangle crosses the other's face, or null. */
function crossing(one, other) {
    if (!one.box.intersectsBox(other.box)) {
        return null;
    }
    for (const [edges, face] of [[one.corners, other.corners], [other.corners, one.corners]]) {
        for (let k = 0; k < 3; k++) {
            const [from, to] = [edges[k], edges[(k + 1) % 3]];
            const length = from.distanceTo(to);
            if (length > 1e-9) {
                ray.origin.copy(from);
                ray.direction.copy(to).sub(from).divideScalar(length);
                if (ray.intersectTriangle(face[0], face[1], face[2], false, hit) && hit.distanceTo(from) <= length) {
                    return hit.clone();
                }
            }
        }
    }
    return null;
}

const FILE = Object.fromEntries(['body', 'cockpit_bead', 'halo', 'halo_pillar', 'headrest'].map((node) => [node, cells(template.geometries.lod0[node])]));
const inMillimetres = (point) => point.toArray().map((value) => Math.round(value * 1000)).join(', ');

check('never through the car: at every steering angle no triangle of his crosses the tub, its rim or the halo; only the chest and the sleeves reach into the headrest\'s pads, from behind their front', () => {
    const state = withDriver();
    const { driver } = state;
    const { color } = driver.geometry.attributes;
    const parts = partsOf(driver);
    let pads = 0;
    for (const angle of ANGLES) {
        steer(state, angle);
        for (const { name, triangles } of parts) {
            for (const face of triangles) {
                const triangle = boxed(face.map((i) => inBody(driver, i)));
                const near = new Map();
                eachCell(triangle.box, (key) => Object.entries(FILE).forEach(([node, grid]) => grid.get(key)?.forEach((other) => near.set(other, node))));
                for (const [other, node] of near) {
                    const at = crossing(triangle, other);
                    if (at) {
                        assert.equal(node, 'headrest', `front wheels at ${angle}: ${name} through ${node} at ${inMillimetres(at)} mm`);
                        assert.ok(face.every((i) => wearing(color, i) === 'suit') && at.z < 0.0195, `${name} in the pads at ${inMillimetres(at)} mm`);
                        pads++;
                    }
                }
            }
        }
    }
    assert.ok(pads > 0, 'the check finds crossings: the shoulders in the pads');
    state.rig.dispose();
});

check('the arms never cross the wheel, a grip or the other arm; the gloves and thumbs touch the wheel within 45 mm of the grips\' line, never its middle', () => {
    const state = withDriver();
    const { driver } = state;
    const { color, position } = driver.geometry.attributes;
    const parts = partsOf(driver);
    const of = (...wanted) => parts.filter((part) => wanted.includes(part.name)).flatMap((part) => part.triangles.map((face) => (
        { face, name: part.name, side: part.side, triangle: boxed(face.map((i) => new THREE.Vector3().fromBufferAttribute(position, i))) })));
    let held = 0;
    for (const angle of ANGLES) {
        steer(state, angle);
        const back = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), turnOf(driver));
        const wheel = of('wheel', 'hand');
        for (const { face, name, side, triangle } of of('arm', 'thumb')) {
            assert.ok(side > 0 ? triangle.box.min.x > 0.05 : triangle.box.max.x < -0.05, `front wheels at ${angle}: each arm on its side`);
            for (const other of wheel) {
                const at = crossing(triangle, other.triangle);
                if (at) {
                    assert.ok(face.some((i) => wearing(color, i) === 'glove') && side === other.side, `front wheels at ${angle}: ${name} through the ${other.name} at ${inMillimetres(at)} mm`);
                    assert.ok(Math.abs(Math.abs(at.applyQuaternion(back).x) - 0.1085) < 0.045, `${name} on the wheel at ${inMillimetres(at)} mm`);
                    held++;
                }
            }
        }
    }
    assert.ok(held > 0, 'the check finds crossings: the hands on the grips');
    state.rig.dispose();
});

// ── Per frame ────────────────────────────────────────────────────────────

check('uploads only while the wheel turns, position and normal; nothing while he is hidden, and the right pose on the first frame that shows him again', () => {
    const state = withDriver();
    const { game, rig, driver } = state;
    const { color, normal, position } = driver.geometry.attributes;
    const versions = () => [position.version, normal.version, color.version];
    const first = versions();
    steer(state, 0);
    game.scene.updateMatrixWorld();
    assert.deepEqual(versions(), first, 'straight on');
    steer(state, 0.05);
    assert.deepEqual(versions(), [first[0] + 1, first[1] + 1, first[2]]);
    game.scene.updateMatrixWorld();
    steer(state, 0.05 + 1e-5);
    assert.deepEqual(versions(), [first[0] + 1, first[1] + 1, first[2]], 'held, and a hair\'s breadth');
    rig.helmet.visible = false;
    steer(state, -0.1);
    assert.deepEqual(versions(), [first[0] + 1, first[1] + 1, first[2]], 'hidden');
    rig.helmet.visible = true;
    game.scene.updateMatrixWorld();
    assert.ok(turnOf(driver) < -0.3, 'shown again: this frame\'s angle');
    rig.dispose();
});

/** The probe's frame: a drive through corners, or the same with one object leaked a frame. */
function probeFrame(mode) {
    const game = gameWith();
    attachDriver(game);
    const [driver] = game.carRig.helmet.children;
    const [wheel] = game.carRig.frontWheels;
    game.scene.updateMatrixWorld();
    const kept = [];
    return (i) => {
        wheel.rotation.y = 0.2 * Math.sin(i * 0.07);
        driver.updateMatrixWorld();
        if (mode === 'leak') {
            kept[i % 8] = { i };
        }
    };
}

check('no allocation per frame while he steers (TurboFan probe, with a leak control)', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean', { atMost: 0.5 });
    const leak = probeAllocations(file, 'leak');
    assert.ok(clean <= 0.5, `${clean.toFixed(2)} B a frame`);
    assert.ok(leak >= 8, `the control leaks: ${leak.toFixed(1)} B`);
    console.log(`    ${clean.toFixed(2)} B a frame; the control ${leak.toFixed(1)} B`);
});

check('freed with the car: rig.dispose reaches his geometry and material; the helmet\'s material and the car file\'s geometry are not his to free', () => {
    const { rig, driver } = withDriver();
    const freed = [];
    driver.geometry.addEventListener('dispose', () => freed.push('geometry'));
    driver.material.addEventListener('dispose', () => freed.push('material'));
    template.geometries.lod0.controls.addEventListener('dispose', () => freed.push('the file\'s wheel'));
    rig.dispose();
    assert.deepEqual(freed.sort(), ['geometry', 'material']);
    assert.ok(driver.geometry !== rig.helmet.geometry && !driver.geometry.userData.shared);
});

check('a car file without that wheel: he is not added and the caller is told (carFinish.js warns and keeps the car)', () => {
    const { carRig } = gameWith();
    carRig.model.getObjectByName('car-controls').removeFromParent();
    assert.throws(() => attachDriver({ carRig }), TypeError);
    assert.equal(carRig.helmet.children.length, 0);
    carRig.dispose();
});

// ── Through carFinish.js ─────────────────────────────────────────────────

{
    const desktop = gameWith({ rivals: ['lazur', 'pirin'] });
    const phone = gameWith({ lowPower: true });
    for (const game of [phone, desktop, desktop]) {
        carFinish.syncPlayerFinish(game, true);
        await carFinish.loading;
    }
    check('carFinish.js brings him once per Game on a desktop, never on a phone, and no arms to a rival; with the finish off (tier R) the car is as it was', () => {
        assert.equal(phone.carRig.helmet.children.length, 0);
        assert.deepEqual(desktop.carRig.helmet.children.map((child) => child.name), ['car-driver']);
        for (const { rig } of desktop.opponents) {
            assert.equal(rig.helmet.children.length, 0);
        }
        desktop.scene.updateMatrixWorld();
        assert.ok(names(drawn(desktop.opponents[0].rig.root)).includes('car-controls'), 'a rival keeps the file\'s wheel');
        carFinish.syncPlayerFinish(desktop, false);
        desktop.carRig.setRescue(true);
        desktop.scene.updateMatrixWorld();
        assert.ok(!names(drawn(desktop.carRig.root)).includes('car-driver') && names(drawn(desktop.carRig.root)).includes('car-controls'));
        [phone, desktop].forEach((game) => [game.carRig, ...game.opponents.map((opp) => opp.rig)].forEach((rig) => rig.dispose()));
    });
}

console.log(`СЕЛФТЕСТ ОК: car driver (W7), ${checks} checks.`);
