/**
 * Program churn in three r180's renderer (step 5 perf root cause): no
 * material may make WebGLRenderer.setProgram re-select its program every
 * frame. Each re-selection runs getParameters + getProgramCacheKey and builds
 * a fresh uniform list (≈4 KB of garbage); at Monza on desktop High they were
 * 14 a frame (≈68 KB/frame of the renderer's ≈285 KB/frame), on the phone 2.
 *   - separateShadowDepthKinds (decor.js): every InstancedMesh / BatchedMesh
 *     caster gets the depth material of its kind (instanced, instance
 *     colours, batched…), the plain meshes keep three's shared one; a caster
 *     that needs three's own per-material variant (alpha cut-out,
 *     displacement, clip planes, alpha to coverage) and one that already
 *     has a customDepthMaterial are left alone; buildTrackMeshes runs it
 *     last and disposes what it handed out;
 *   - a mirror of WebGLShadowMap's draw order: over the game's caster order
 *     the shared depth material switched kind 7 times a cascade, after the
 *     split no depth material ever sees two kinds;
 *   - flat or additive transparent DoubleSide layers draw in one pass
 *     (forceSinglePass: cloud sheets, night skyline windows, the
 *     helicopter's rotor disc and searchlight, floodlight cones, the exhaust
 *     flame): three's back-then-front split bumped material.version twice a
 *     draw (2 re-selections a frame per sheet on the phone, 4 at Marina Bay);
 *   - the start gantry's struts (instanced) do not share the frame's
 *     material with the plain structure mesh;
 *   - GPU (real three in headless Chromium): with one depth material for
 *     every kind its uniform list is rebuilt every frame (the probe sees the
 *     churn), after the split every kind's list survives frame to frame,
 *     and the shadowed frame is pixel-identical.
 *
 *   node scripts/game/shadow-program-churn-selftest.mjs [--no-gpu|--gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { fixBatchColorTexture, separateShadowDepthKinds } from '../../resources/js/game/decor.js';
import { runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const box = () => new THREE.BoxGeometry(1, 1, 1);
const standard = (parameters = {}) => new THREE.MeshStandardMaterial(parameters);

function instanced({ colour = false, material = standard() } = {}) {
    const mesh = new THREE.InstancedMesh(box(), material, 2);
    if (colour) {
        mesh.setColorAt(0, new THREE.Color(0xff0000));
    }
    mesh.castShadow = true;
    return mesh;
}

function batched({ colour = false } = {}) {
    const mesh = fixBatchColorTexture(new THREE.BatchedMesh(2, 64, 128, standard()));
    mesh.addInstance(mesh.addGeometry(box()));
    if (colour) {
        mesh.setColorAt(0, new THREE.Color(0x00ff00));
    }
    mesh.castShadow = true;
    return mesh;
}

function plain() {
    const mesh = new THREE.Mesh(box(), standard());
    mesh.castShadow = true;
    return mesh;
}

/** The game's decor caster order at Monza (scratch diag, 09.10.2026), one entry per caster. */
function monzaOrder() {
    return [plain(), plain(), plain(), instanced(), plain(), plain(), plain(), instanced({ colour: true }), batched(), instanced(), instanced(), instanced(), instanced(), instanced(), batched(), plain()];
}

/**
 * WebGLShadowMap.getDepthMaterial + setProgram's kind tests, reduced to what
 * decides a re-selection: per depth material, how often consecutive draws
 * differ in kind (instancing, instance colour, batching, batch colour).
 *
 * @param {THREE.Object3D[]} casters  In draw order
 * @param {THREE.Material} shared     three's shared depth material stand-in
 * @returns {Map<THREE.Material, number>} switches per depth material
 */
function kindSwitches(casters, shared) {
    const last = new Map();
    const switches = new Map();
    for (const object of casters) {
        const depth = object.customDepthMaterial ?? shared;
        const kind = `${object.isInstancedMesh === true}|${object.instanceColor != null}|${object.isBatchedMesh === true}|${object.isBatchedMesh ? object.colorTexture != null : false}`;
        if (last.has(depth) && last.get(depth) !== kind) {
            switches.set(depth, (switches.get(depth) ?? 0) + 1);
        }
        last.set(depth, kind);
    }
    return switches;
}

check('separateShadowDepthKinds gives each InstancedMesh / BatchedMesh caster the depth material of its kind', () => {
    const root = new THREE.Group();
    const casters = { plain: plain(), instanced: instanced(), instanced2: instanced(), colour: instanced({ colour: true }), batched: batched(), batchedColour: batched({ colour: true }) };
    root.add(...Object.values(casters));
    const handed = separateShadowDepthKinds(root);
    assert.equal(casters.plain.customDepthMaterial, undefined, 'plain meshes keep three\'s shared depth material');
    assert.equal(casters.instanced.customDepthMaterial.name, 'shadow-depth-instanced');
    assert.equal(casters.instanced.customDepthMaterial, casters.instanced2.customDepthMaterial, 'one material per kind, shared by its casters');
    assert.equal(casters.colour.customDepthMaterial.name, 'shadow-depth-instanced-colour');
    assert.equal(casters.batched.customDepthMaterial.name, 'shadow-depth-batched');
    assert.equal(casters.batchedColour.customDepthMaterial.name, 'shadow-depth-batched-colour');
    assert.equal(handed.length, 4, 'the materials handed out, for dispose');
    for (const material of handed) {
        assert.ok(material.isMeshDepthMaterial);
        assert.equal(material.depthPacking, THREE.RGBADepthPacking, 'three\'s default depth packing: the shadow map does not change');
    }
});

check('casters that need three\'s own depth variant, or have one of their own, are left alone', () => {
    const texture = new THREE.Texture();
    const cutOut = instanced({ material: standard({ map: texture, alphaTest: 0.5 }) });
    const alphaMapped = instanced({ material: standard({ alphaMap: texture, alphaTest: 0.3 }) });
    const displaced = instanced({ material: standard({ displacementMap: texture, displacementScale: 0.2 }) });
    const coverage = instanced({ material: standard({ alphaToCoverage: true }) });
    const clipped = instanced({ material: standard({ clipShadows: true, clippingPlanes: [new THREE.Plane()] }) });
    const ownDepth = instanced();
    const own = new THREE.MeshDepthMaterial();
    ownDepth.customDepthMaterial = own;
    const textured = instanced({ material: standard({ map: texture }) });
    const root = new THREE.Group();
    root.add(cutOut, alphaMapped, displaced, coverage, clipped, ownDepth, textured);
    separateShadowDepthKinds(root);
    for (const [name, mesh] of Object.entries({ cutOut, alphaMapped, displaced, coverage, clipped })) {
        assert.equal(mesh.customDepthMaterial, undefined, `${name}: three's per-material variant stays`);
    }
    assert.equal(ownDepth.customDepthMaterial, own, 'an existing customDepthMaterial (vegetation\'s wind) stays');
    assert.equal(textured.customDepthMaterial?.name, 'shadow-depth-instanced', 'a map without alpha test is no variant');
});

check('over the Monza caster order the shared depth material switched kind 7 times a cascade; after the split nothing switches', () => {
    const shared = new THREE.MeshDepthMaterial();
    const before = monzaOrder();
    const beforeSwitches = kindSwitches(before, shared);
    assert.equal(beforeSwitches.get(shared), 7, 'the diag count (14 a frame over two cascades)');
    const after = monzaOrder();
    const root = new THREE.Group();
    root.add(...after);
    separateShadowDepthKinds(root);
    const afterSwitches = kindSwitches(after, shared);
    assert.equal([...afterSwitches.values()].reduce((sum, n) => sum + n, 0), 0, 'no depth material sees two kinds');
});

check('buildTrackMeshes splits the casters last, over the whole group, and disposes the materials with the track', () => {
    const mesh = readFileSync('resources/js/game/mesh.js', 'utf8');
    const call = mesh.indexOf('const shadowDepthMaterials = separateShadowDepthKinds(group);');
    assert.ok(call > 0, 'the call');
    assert.ok(call > mesh.indexOf('group.add(marshal.group);'), 'after the last group.add');
    assert.ok(call < mesh.indexOf('group.userData = {', call), 'before the track hands the group out');
    assert.match(mesh, /for \(const material of shadowDepthMaterials\) \{\s*material\.dispose\(\);\s*\}/, 'dispose');
});

check('flat or additive transparent DoubleSide layers draw in one pass (no material.version bump per draw)', () => {
    const source = (file) => readFileSync(`resources/js/game/${file}`, 'utf8');
    const between = (text, from, to) => {
        const start = text.indexOf(from);
        assert.ok(start >= 0, from);
        return text.slice(start, text.indexOf(to, start));
    };
    const sites = {
        'cloud sheets (flat)': between(source('atmosphere.js'), 'const sheets = layers.map(', 'const mesh = new THREE.Mesh(makeCloudSheetGeometry'),
        'night skyline windows (additive)': between(source('backdrop.js'), 'const windows = makeWindowTexture(', 'const lit = new THREE.Mesh('),
        'helicopter rotor disc (flat)': between(source('decor.js'), 'new THREE.CircleGeometry(4.5, 24),', 'disc.rotation.x'),
        'helicopter searchlight cone (additive)': between(source('decor.js'), 'const coneGeometry = new THREE.ConeGeometry(14, 1, 16, 1, true);', 'cone.frustumCulled'),
        'floodlight cones (additive)': between(source('nightLights.js'), 'fragmentShader: CONE_FRAGMENT,', "mesh.name = 'floodlightCones';"),
        'exhaust flame (additive)': between(source('carEffects.js'), 'map: getFlameTexture(),', "material.name = 'exhaust-flame';"),
    };
    for (const [name, text] of Object.entries(sites)) {
        assert.match(text, /transparent: true/, `${name}: transparent`);
        assert.match(text, /side: THREE\.DoubleSide/, `${name}: double-sided`);
        assert.match(text, /forceSinglePass: true/, `${name}: one pass`);
        if (name.includes('additive')) {
            assert.match(text, /blending: THREE\.AdditiveBlending/, `${name}: additive, so the pass order cannot matter`);
        }
    }
});

check('the start gantry\'s instanced struts have their own material (not the plain structure mesh\'s)', () => {
    const decor = readFileSync('resources/js/game/decor.js', 'utf8');
    assert.match(decor, /const structure = new THREE\.Mesh\(merged, frame\);/);
    assert.match(decor, /new THREE\.InstancedMesh\(strut, frame\.clone\(\), bays \* 4\)/);
});

// ── GPU: real three, one depth material for every kind vs the split ──────

const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { fixBatchColorTexture, separateShadowDepthKinds } from '/game/decor.js';

try {
    const W = 96;
    const H = 64;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const build = () => {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x202020);
        const sun = new THREE.DirectionalLight(0xffffff, 3);
        sun.position.set(4, 10, 3);
        sun.castShadow = true;
        sun.shadow.mapSize.set(256, 256);
        Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 30 });
        scene.add(sun, new THREE.AmbientLight(0xffffff, 0.3));
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xcccccc }));
        ground.receiveShadow = true;
        scene.add(ground);
        const geometry = new THREE.BoxGeometry(0.8, 2, 0.8);
        const casters = [];
        const place = (object, x, z) => {
            object.castShadow = true;
            object.position.set(x, 1, z);
            scene.add(object);
            casters.push(object);
        };
        const inst = (colour) => {
            const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial(), 2);
            mesh.setMatrixAt(0, new THREE.Matrix4());
            mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, 1.5));
            if (colour) {
                mesh.setColorAt(0, new THREE.Color(0xff0000));
                mesh.setColorAt(1, new THREE.Color(0x00ff00));
            }
            return mesh;
        };
        const batch = () => {
            const mesh = fixBatchColorTexture(new THREE.BatchedMesh(1, 64, 128, new THREE.MeshStandardMaterial()));
            mesh.addInstance(mesh.addGeometry(geometry));
            return mesh;
        };
        place(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()), -5, -2);
        place(inst(false), -3, -2);
        place(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()), -1, -2);
        place(inst(true), 1, -2);
        place(batch(), 3, -2);
        place(inst(false), -4, 2);
        place(batch(), 0, 2);
        place(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()), 4, 2);
        const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 100);
        camera.position.set(0, 12, 14);
        camera.lookAt(0, 0, 0);
        return { scene, camera, casters };
    };
    const pixels = (scene, camera) => {
        renderer.render(scene, camera);
        const gl = renderer.getContext();
        const out = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return out;
    };
    const listOf = (material) => renderer.properties.get(material).uniformsList;

    // Control: one depth material for every kind, as three's own shared one.
    const control = build();
    const shared = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    for (const object of control.casters) object.customDepthMaterial = shared;
    pixels(control.scene, control.camera);
    pixels(control.scene, control.camera);
    const sharedListA = listOf(shared);
    const controlFrame = pixels(control.scene, control.camera);
    const sharedListB = listOf(shared);
    record('control: one depth material for every kind is re-selected every frame (its uniform list is rebuilt)', sharedListA !== sharedListB && sharedListA !== undefined);

    // The split.
    const split = build();
    const handed = separateShadowDepthKinds(split.scene);
    record('the split hands out instanced, instanced-colour and batched depth materials', handed.map((m) => m.name).sort().join(',') === 'shadow-depth-batched,shadow-depth-instanced,shadow-depth-instanced-colour', handed.map((m) => m.name).join(','));
    pixels(split.scene, split.camera);
    pixels(split.scene, split.camera);
    const listsA = handed.map(listOf);
    const splitFrame = pixels(split.scene, split.camera);
    const listsB = handed.map(listOf);
    record('after the split every kind keeps its program frame to frame (uniform lists survive)', listsA.every((list, i) => list !== undefined && list === listsB[i]));

    let differing = 0;
    let shaded = 0;
    for (let i = 0; i < controlFrame.length; i += 4) {
        if (controlFrame[i] !== splitFrame[i] || controlFrame[i + 1] !== splitFrame[i + 1] || controlFrame[i + 2] !== splitFrame[i + 2]) differing++;
        if (controlFrame[i] < 120 && controlFrame[i] > 40) shaded++;
    }
    record('the shadowed frame is pixel-identical', differing === 0, differing + ' px differ, ' + shaded + ' px in shade');
    record('the frame has shadows to compare', shaded > 50, shaded + ' px');
    const broken = (renderer.info.programs ?? []).filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every program links', broken.length === 0, broken.map((p) => p.name).join(', '));
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({
    name: 'shadow program churn',
    module: GPU_MODULE,
    minChecks: 6,
    imports: { 'three/examples/jsm/': '/three/examples/jsm/' },
});

console.log(`shadow-program-churn-selftest: ${checks} Node checks passed${gpu.skipped ? '' : `, ${gpu.passed} GPU checks passed`}.`);
