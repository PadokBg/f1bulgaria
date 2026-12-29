/**
 * Cascaded shadows: the legacy layout (shipping default) and the racing
 * layout (ultra-plan S6, behind quality.csmRacing), plus the flicker-safe
 * foliage switch.
 *
 *   node scripts/game/csm-bias-selftest.mjs [--gpu | --no-gpu]
 *
 * CPU part (always):
 * - legacy: bit-for-bit today's controller (stock CSM, practical splits,
 *   −0.0002 bias, profile normal bias, stock shader chunk, no stagger), and
 *   every racing field (csmRacing, csmSplits, csmBias, csmMapSizes,
 *   csmStagger) ignored on Medium and Low;
 * - racing: metre splits on the shader seams, fog clamp, texel sizes over the
 *   FOV × aspect matrix, texel bias capped in metres with the double-sided
 *   remainder in the sheet uniform (legacy kept in metres), per-cascade map
 *   sizes, the patched chunks (inert without their defines) and their
 *   restore, a failing chunk that leaves no light behind, the three.js
 *   sources RacingCSM derives from (pinned), box coverage of every lookup the
 *   seam-widened shader makes, FOV drift under the rebuild threshold included
 *   (naive-layout and unpadded controls must fail), the staggered last
 *   cascade, in-place bias/stagger changes and allocation-free update();
 * - vegetation: setFlickerSafeFoliage switches only the build-time casters.
 *
 * GPU part (when a Chromium is installed; PADOK_CHROME=path overrides the
 * search): renders through the real controller in headless Chromium +
 * SwiftShader — no lit fringe at any racing seam (the naive layout must show
 * one), contact shadows within 2 texels in c0 and 1 texel in c1, the 0.19 m
 * floor shadowing in c0 and c1, a 0.95 m rival shadowing the ground in every
 * cascade (the uncapped bias must lose it), no acne on double-sided casters
 * in any cascade (without the sheet bias there must be), thin single-sided
 * boards no worse than today, and a skipped staggered frame matching a fresh
 * render (a matrix-without-map control must not). About two minutes; --gpu
 * fails without a browser, --no-gpu skips the part.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';

import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { CSMFrustum } from 'three/addons/csm/CSMFrustum.js';
import { CSMShader } from 'three/addons/csm/CSMShader.js';

import {
    CASCADE_BIAS,
    CSM_SEAM_LINEAR,
    RACING_CSM_DEFAULT,
    RACING_CSM_SPLITS,
    RacingCSM,
    cascadeBiasFor,
    createCascadedShadows,
    createRacingCsmFragment,
    createRacingCsmPars,
    csmSeamMargin,
} from '../../resources/js/game/csm.js';
import { CHASE_TUNING, chaseVerticalFov } from '../../resources/js/game/camera.js';
import { buildVegetation, setFlickerSafeFoliage } from '../../resources/js/game/vegetation.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { prepareTrack } from '../../resources/js/game/track.js';

// The allocation check re-runs this file in a child process (dispatched
// below, once the helpers it needs are initialised).
const ALLOCATION_PROBE = '--allocation-probe';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = new Set(process.argv.slice(2));
let checks = 0;
const check = (name, fn) => {
    fn();
    checks++;
};

const FAKE_RENDERER = Object.freeze({
    isWebGLRenderer: true,
    shadowMap: { enabled: false },
    capabilities: { maxTextureSize: 4096 },
});
/** Profiles as csm.js QUALITY_PROFILES ships them (normal bias, cascades). */
const LEGACY = Object.freeze({
    medium: { cascades: 2, mapSize: 1024, maxFar: 550, lightMargin: 90, normalBias: 0.06, fade: false },
    auto: { cascades: 2, mapSize: 1536, maxFar: 850, lightMargin: 120, normalBias: 0.045, fade: true },
    high: { cascades: 2, mapSize: 1536, maxFar: 850, lightMargin: 120, normalBias: 0.045, fade: true },
    ultra: { cascades: 3, mapSize: 1536, maxFar: 1100, lightMargin: 150, normalBias: 0.04, fade: true },
});
/** Whitespace-free FNV-1a of the three r180 methods RacingCSM builds on. */
const PINNED_THREE_SOURCES = Object.freeze({
    '_updateShadowBounds': '4b69a87b',
    update: '4e0890e8',
    '_initCascades': 'ac2e9c0a',
    '_getBreaks': 'db9e2516',
    split: '41641f71',
    setFromProjectionMatrix: '39c05370',
});
const FOVS = [70, 75, 86, 90, 105];
const ASPECTS = [['16:9', 16 / 9], ['21:9', 21 / 9], ['4:3', 4 / 3], ['812x375', 812 / 375]];

/** Onboard vertical FOV as camera.js derives it (horizontal setting, 73° cap). */
function onboardFovV(fovH, aspect) {
    const tanV = Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / aspect;
    return Math.min(73, THREE.MathUtils.radToDeg(2 * Math.atan(tanV)));
}

function sunVector(elevation, azimuth) {
    const e = THREE.MathUtils.degToRad(elevation);
    const a = THREE.MathUtils.degToRad(azimuth);
    return new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
}

/**
 * A scene with a primary sun, a lit mesh and a camera, plus a controller.
 *
 * @returns {{scene: THREE.Scene, camera: THREE.PerspectiveCamera, csm: ReturnType<typeof createCascadedShadows>, material: THREE.Material, sunDir: THREE.Vector3}}
 */
function rig({ quality, fovV = onboardFovV(86, 16 / 9), aspect = 16 / 9, near = 0.045, elevation = 40, azimuth = 30, fogFar = 1400, yaw = 0 }) {
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0xffffff, 100, fogFar);
    const camera = new THREE.PerspectiveCamera(fovV, aspect, near, 2200);
    camera.position.set(0, 1, 0);
    camera.rotation.set(-0.08, yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    const sunDir = sunVector(elevation, azimuth);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.copy(sunDir).multiplyScalar(100);
    sun.castShadow = true;
    scene.add(sun, sun.target);
    const material = new THREE.MeshStandardMaterial();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    const csm = createCascadedShadows({ camera, scene, renderer: FAKE_RENDERER, lightDirection: sunDir, quality });
    assert.equal(csm.error, null, `controller failed: ${csm.error}`);
    csm.update();
    renderShadows(scene, csm);
    return { scene, camera, csm, material, sunDir };
}

/** What WebGLShadowMap does per light: matrices only for the lights it renders. */
function renderShadows(scene, csm) {
    scene.updateMatrixWorld(true);
    let rendered = 0;
    for (const light of csm.lights) {
        const shadow = light.shadow;
        if (shadow.autoUpdate === false && shadow.needsUpdate === false) continue;
        shadow.updateMatrices(light);
        shadow.needsUpdate = false;
        rendered |= 1 << csm.lights.indexOf(light);
    }
    return rendered;
}

function cascadedDefines(material) {
    return material.userData.patches.find((patch) => patch.name === 'cascaded-shadows')?.defines ?? null;
}

/** FNV-1a of whitespace-free source: pins three code RacingCSM derives from. */
function sourceHash(source) {
    let hash = 0x811c9dc5;
    for (const char of source.replace(/\s+/g, '')) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

if (process.argv[2] === ALLOCATION_PROBE) {
    allocationProbe(process.argv[3]);
    process.exit(0);
}

// ---------------------------------------------------------------- legacy (shipping default)

check('racing layout is off by default', () => {
    assert.equal(RACING_CSM_DEFAULT, false);
});

const pristineFragment = THREE.ShaderChunk.lights_fragment_begin;

check('legacy: today\'s controller, parameter for parameter', () => {
    for (const [name, profile] of Object.entries(LEGACY)) {
        const { scene, camera, csm, material, sunDir } = rig({ quality: { csmQuality: name } });
        const layout = csm.describe();
        assert.equal(layout.racing, false, name);
        assert.equal(layout.bias, 'legacy', name);
        assert.equal(layout.stagger, false, name);
        assert.equal(layout.cascades, profile.cascades, name);
        assert.equal(THREE.ShaderChunk.lights_fragment_begin, CSMShader.lights_fragment_begin, 'stock CSM chunk');

        // A stock CSM with the old constructor arguments must agree exactly.
        const stockParent = new THREE.Scene();
        const stock = new CSM({
            camera, parent: stockParent, cascades: profile.cascades, maxFar: profile.maxFar, mode: 'practical',
            // The controller's direction: sunDir flipped to travel with the primary light.
            shadowMapSize: profile.mapSize, shadowBias: -0.0002, lightDirection: sunDir.clone().normalize().negate().normalize(),
            lightIntensity: 3, lightNear: 1, lightFar: Math.max(900, profile.maxFar * 2.4), lightMargin: profile.lightMargin,
        });
        stock.fade = profile.fade;
        stock.updateFrustums();
        stock.update();
        const liveBreaks = layout.splits.map((split) => split / (layout.maxFar - camera.near));
        liveBreaks.forEach((value, index) => assert.ok(Math.abs(value - stock.breaks[index]) < 1e-12, `${name} break ${index}`));
        csm.lights.forEach((light, index) => {
            const mine = light.shadow;
            const theirs = stock.lights[index].shadow;
            assert.equal(mine.bias, -0.0002, `${name} bias`);
            assert.equal(mine.normalBias, profile.normalBias, `${name} normal bias`);
            assert.equal(mine.autoUpdate, true, `${name} every cascade renders every frame`);
            for (const key of ['left', 'right', 'top', 'bottom', 'near', 'far']) {
                assert.equal(mine.camera[key], theirs.camera[key], `${name} c${index} ${key}`);
            }
            // Bit for bit: the allocation-free update() is stock arithmetic.
            assert.ok(light.position.equals(stock.lights[index].position), `${name} c${index} position`);
            assert.ok(light.target.position.equals(stock.lights[index].target.position), `${name} c${index} target`);
        });
        stock.remove();

        const defines = cascadedDefines(material);
        assert.deepEqual(Object.keys(defines), ['USE_CSM', 'CSM_CASCADES', ...(profile.fade ? ['CSM_FADE'] : [])]);
        csm.dispose();
        void scene;
    }
    assert.equal(THREE.ShaderChunk.lights_fragment_begin, pristineFragment, 'dispose restores the pristine chunk');
});

check('legacy: every racing field is ignored on Medium and Low; texel bias only with racing', () => {
    // A generic tier wiring may pass the racing fields to every tier.
    const racingFields = { csmRacing: true, csmSplits: [18, 550], csmBias: 'texel', csmMapSizes: [512, 1024], csmStagger: true };
    const medium = rig({ quality: { csmQuality: 'medium', ...racingFields } });
    const layout = medium.csm.describe();
    assert.equal(layout.racing, false);
    assert.equal(layout.bias, 'legacy');
    assert.equal(layout.stagger, false);
    assert.equal(layout.cascades, 2);
    assert.deepEqual(layout.mapSizes, [1024, 1024]);
    layout.depthBias.forEach((bias) => assert.equal(bias, -0.0002));
    layout.normalBias.forEach((bias) => assert.equal(bias, LEGACY.medium.normalBias));
    medium.csm.lights.forEach((light) => assert.equal(light.shadow.autoUpdate, true));
    assert.equal(cascadedDefines(medium.material).CSM_SEAM_LINEAR, undefined);
    assert.equal(THREE.ShaderChunk.lights_fragment_begin, CSMShader.lights_fragment_begin);
    medium.csm.dispose();
    const low = rig({ quality: { csmQuality: 'low', ...racingFields } });
    assert.equal(low.csm.active, false);
    low.csm.dispose();
    // High without racing: csmBias 'texel' alone must not reach the shipping layout.
    const high = rig({ quality: { csmQuality: 'high', csmBias: 'texel', csmMapSizes: [512, 512] } });
    assert.equal(high.csm.describe().bias, 'legacy');
    assert.deepEqual(high.csm.describe().mapSizes, [1536, 1536]);
    high.csm.lights.forEach((light) => assert.equal(light.shadow.bias, -0.0002));
    high.csm.dispose();
});

// ---------------------------------------------------------------- racing layout

check('racing: metre splits land on the shader seams, fog clamps the last', () => {
    for (const [name, splits] of Object.entries(RACING_CSM_SPLITS)) {
        const { camera, csm, material } = rig({ quality: { csmQuality: name, csmRacing: true } });
        const layout = csm.describe();
        assert.equal(layout.racing, true);
        assert.equal(layout.cascades, splits.length);
        // Inner seams exactly on the metres; the last break is the far end.
        layout.splits.slice(0, -1).forEach((split, index) => assert.ok(Math.abs(split - splits[index]) < 1e-9, `${name} seam ${index}: ${split}`));
        assert.equal(layout.maxFar, splits[splits.length - 1]);
        const defines = cascadedDefines(material);
        assert.equal(defines.CSM_CASCADES, splits.length);
        assert.equal(defines.CSM_SEAM_LINEAR, String(CSM_SEAM_LINEAR));
        assert.equal(THREE.ShaderChunk.lights_fragment_begin, createRacingCsmFragment());
        void camera;
        csm.dispose();
    }
    // Measurement override: [18, 850] prices the tight c0 without a third cascade.
    const two = rig({ quality: { csmQuality: 'high', csmRacing: true, csmSplits: [18, 850] } });
    assert.equal(two.csm.describe().cascades, 2);
    assert.ok(Math.abs(two.csm.describe().splits[0] - 18) < 1e-9);
    two.csm.dispose();
    for (const bad of [[], [170, 18], [18, -1], [1, 2, 3, 4, 5], 'x', [18, NaN]]) {
        const ignored = rig({ quality: { csmQuality: 'high', csmRacing: true, csmSplits: bad } });
        assert.equal(ignored.csm.describe().cascades, 3, `csmSplits ${JSON.stringify(bad)} falls back to the table`);
        ignored.csm.dispose();
    }
    const foggy = rig({ quality: { csmQuality: 'ultra', csmRacing: true }, fogFar: 900 });
    assert.deepEqual(foggy.csm.describe().splits.slice(0, -1).map((s) => Math.round(s * 1e6) / 1e6), [16, 70, 280]);
    assert.equal(foggy.csm.describe().maxFar, 900);
    foggy.csm.dispose();
    assert.equal(THREE.ShaderChunk.lights_fragment_begin, pristineFragment, 'dispose restores the pristine chunk');
});

check('racing: the racing chunks are the stock chunks behind CSM_SEAM_LINEAR / CSM_SHEET_BIAS', () => {
    const racing = createRacingCsmFragment();
    const stock = CSMShader.lights_fragment_begin;
    assert.equal(racing.split('#ifdef CSM_SEAM_LINEAR').length - 1, 1);
    assert.ok(racing.includes('max( 0.25 * pow( closestEdge, 2.0 ), CSM_SEAM_LINEAR * closestEdge )'));
    // The sheet bias: one face/secant block, one bias line per directional shadow read.
    assert.equal(racing.split('#ifdef CSM_SHEET_BIAS').length - 1, 4);
    assert.equal(racing.split('CSM_sheetBias[ i ].x * csmSheetSecant + CSM_sheetBias[ i ].y').length - 1, 3);
    assert.ok(racing.includes(`, ${CASCADE_BIAS.sheetMinCos} );`), 'the secant is floored at sheetMinCos');
    // Without the defines the preprocessor leaves exactly the stock text.
    const withoutDefines = racing
        .replace(/#ifdef CSM_SEAM_LINEAR[\s\S]*?#else\s*\n([\s\S]*?)\n\s*#endif/, '$1')
        .replace(/#ifdef CSM_SHEET_BIAS[\s\S]*?#endif/g, '');
    assert.equal(withoutDefines.replace(/\s+/g, ''), stock.replace(/\s+/g, ''));
    // The pars: stock plus a block that needs all of its defines.
    const pars = createRacingCsmPars();
    assert.ok(pars.startsWith(CSMShader.lights_pars_begin));
    const tail = pars.slice(CSMShader.lights_pars_begin.length);
    for (const define of ['USE_CSM', 'CSM_CASCADES', 'CSM_SEAM_LINEAR', 'DOUBLE_SIDED', 'USE_SHADOWMAP']) {
        assert.ok(tail.includes(`defined( ${define} )`), define);
    }
    assert.ok(tail.includes('uniform vec2 CSM_sheetBias[ CSM_CASCADES ];'));
    // A three upgrade that moves any patched line throws instead of guessing.
    assert.throws(() => createRacingCsmFragment(stock.replace('0.25 * pow( closestEdge, 2.0 )', '0.2 * closestEdge')), /seam margin changed/);
    assert.throws(() => createRacingCsmFragment(`${stock}\nmargin = 0.25 * pow( closestEdge, 2.0 );`), /seam margin changed/);
    assert.throws(() => createRacingCsmFragment(stock.replace('(shadowFar - cameraNear)', '( shadowFar - cameraNear )')), /cascade depth line changed/);
    assert.throws(() => createRacingCsmFragment(stock.replace('directionalLightShadow = directionalLightShadows[ i ];', '')), /shadow reads changed/);
    assert.equal(csmSeamMargin(0.02), 0.15 * 0.02);
    assert.equal(csmSeamMargin(1), 0.25);
    assert.equal(csmSeamMargin(0.02, 0), 0.25 * 0.02 * 0.02);
});

check('racing: a chunk failure after CSM made its lights leaves none behind', () => {
    const saved = RacingCSM.prototype._injectInclude;
    RacingCSM.prototype._injectInclude = function failingInclude() {
        throw new Error('csm.js: CSMShader seam margin changed (simulated)');
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
        const scene = new THREE.Scene();
        const sun = new THREE.DirectionalLight(0xffffff, 3);
        sun.position.set(40, 60, 20);
        sun.castShadow = true;
        scene.add(sun, sun.target, new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
        const childrenBefore = scene.children.slice();
        const camera = new THREE.PerspectiveCamera(onboardFovV(86, 16 / 9), 16 / 9, 0.045, 2200);
        const csm = createCascadedShadows({ camera, scene, renderer: FAKE_RENDERER, lightDirection: sunVector(40, 30), quality: { csmQuality: 'high', csmRacing: true } });
        assert.match(String(csm.error), /simulated/);
        assert.equal(csm.active, false);
        assert.deepEqual(scene.children, childrenBefore, 'no orphan cascade light or target');
        assert.equal(sun.visible, true);
        assert.equal(sun.castShadow, true);
        assert.equal(THREE.ShaderChunk.lights_fragment_begin, pristineFragment);
        csm.dispose();
    } finally {
        RacingCSM.prototype._injectInclude = saved;
        console.warn = warn;
    }
});

// A fresh module instance has not derived its racing chunks yet: the first
// racing controller validates CSMShader before CSM creates a single light.
const upgradedCsm = await import(`${pathToFileURL(join(ROOT, 'resources', 'js', 'game', 'csm.js')).href}?three-upgrade`);
check('racing: a three upgrade that moves a patched line falls back to the sun before any light exists', () => {
    const stock = CSMShader.lights_fragment_begin;
    const warn = console.warn;
    console.warn = () => {};
    CSMShader.lights_fragment_begin = stock.replace('0.25 * pow( closestEdge, 2.0 )', '0.3 * pow( closestEdge, 2.0 )');
    try {
        const scene = new THREE.Scene();
        const sun = new THREE.DirectionalLight(0xffffff, 3);
        sun.castShadow = true;
        scene.add(sun, sun.target);
        const childrenBefore = scene.children.slice();
        const camera = new THREE.PerspectiveCamera(onboardFovV(86, 16 / 9), 16 / 9, 0.045, 2200);
        const csm = upgradedCsm.createCascadedShadows({ camera, scene, renderer: FAKE_RENDERER, lightDirection: sunVector(40, 30), quality: { csmQuality: 'ultra', csmRacing: true } });
        assert.match(String(csm.error), /seam margin changed/);
        assert.deepEqual(scene.children, childrenBefore);
        assert.equal(sun.visible, true);
        assert.equal(THREE.ShaderChunk.lights_fragment_begin, pristineFragment);
        csm.dispose();
    } finally {
        CSMShader.lights_fragment_begin = stock;
        console.warn = warn;
    }
});

check('racing: the three.js sources RacingCSM derives from are unchanged (r180)', () => {
    // A three upgrade that touches these must fail here, loudly: RacingCSM
    // overrides _updateShadowBounds/update and extends the split frustums.
    const pinned = {
        '_updateShadowBounds': sourceHash(CSM.prototype._updateShadowBounds.toString()),
        update: sourceHash(CSM.prototype.update.toString()),
        '_initCascades': sourceHash(CSM.prototype._initCascades.toString()),
        '_getBreaks': sourceHash(CSM.prototype._getBreaks.toString()),
        split: sourceHash(CSMFrustum.prototype.split.toString()),
        setFromProjectionMatrix: sourceHash(CSMFrustum.prototype.setFromProjectionMatrix.toString()),
    };
    assert.deepEqual(pinned, PINNED_THREE_SOURCES, `three CSM sources changed: ${JSON.stringify(pinned)}`);
});

check('racing: texel sizes over the FOV × aspect matrix (onboard and chase)', () => {
    const table = [];
    // Limits at FOV ≤ 86° (4:3 has the tallest frustum, hence its own c1 cap).
    // The spec's "c1 ≤ 25 cm" predates its own seam widening: 392 m / 1536.
    for (const [name, limits] of [['high', { c0: 3.0, c1: 26, c1Tall: 28.5 }], ['ultra', { c0: 2.7, c1: 11, c1Tall: 12 }]]) {
        for (const fov of FOVS) {
            for (const [label, aspect] of ASPECTS) {
                const racing = rig({ quality: { csmQuality: name, csmRacing: true }, fovV: onboardFovV(fov, aspect), aspect });
                const legacy = rig({ quality: { csmQuality: name }, fovV: onboardFovV(fov, aspect), aspect });
                const texels = racing.csm.describe().texels.map((t) => t * 100);
                const legacyC0 = legacy.csm.describe().texels[0] * 100;
                table.push(`${name} ${fov}° ${label}: ${texels.map((t) => t.toFixed(2)).join('/')} cm (legacy c0 ${legacyC0.toFixed(1)})`);
                assert.ok(texels[0] < legacyC0 / 8, `${name} ${fov}° ${label}: c0 ${texels[0].toFixed(2)} cm vs legacy ${legacyC0.toFixed(1)}`);
                assert.ok(texels[0] <= 4.0, `${name} ${fov}° ${label}: c0 ${texels[0].toFixed(2)} cm`);
                if (fov <= 86) {
                    assert.ok(texels[0] <= limits.c0, `${name} ${fov}° ${label}: c0 ${texels[0].toFixed(2)} cm > ${limits.c0}`);
                    const c1Limit = aspect < 16 / 9 ? limits.c1Tall : limits.c1;
                    assert.ok(texels[1] <= c1Limit, `${name} ${fov}° ${label}: c1 ${texels[1].toFixed(2)} cm > ${c1Limit}`);
                }
                racing.csm.dispose();
                legacy.csm.dispose();
            }
        }
        // Chase (near 0.5) over its real vertical range (camera.js chaseVerticalFov): idle and top speed
        // at 16:9 and on a phone, and the 73° cap a 4:3 tablet reaches at speed. Same cascade count and
        // splits (texel sizes in --verbose).
        for (const [label, aspect, fovH] of [['16:9 idle', 16 / 9, CHASE_TUNING.fovHIdle], ['16:9 fast', 16 / 9, CHASE_TUNING.fovHFast], ['812x375 fast', 812 / 375, CHASE_TUNING.fovHFast], ['4:3 fast', 4 / 3, CHASE_TUNING.fovHFast]]) {
            const fovV = chaseVerticalFov(fovH, aspect);
            const chase = rig({ quality: { csmQuality: name, csmRacing: true }, fovV, aspect, near: 0.5 });
            const texels = chase.csm.describe().texels.map((t) => t * 100);
            assert.equal(chase.csm.describe().cascades, RACING_CSM_SPLITS[name].length);
            table.push(`${name} chase ${label} (${fovV.toFixed(1)}° V): ${texels.map((t) => t.toFixed(2)).join('/')} cm`);
            chase.csm.dispose();
        }
    }
    if (args.has('--verbose')) console.log(table.join('\n'));
});

check('racing: texel bias is 1.5 texels, capped in metres; the capped-off part goes to double-sided sheets', () => {
    const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);
    // The caps stay under the 0.19 m car floor, and cover the legacy normal offsets the boxes pad for.
    assert.ok(CASCADE_BIAS.maxNormalMetres < 0.19 && CASCADE_BIAS.maxDepthMetres < 0.19);
    for (const name of ['high', 'ultra']) {
        const { csm } = rig({ quality: { csmQuality: name, csmRacing: true } });
        const layout = csm.describe();
        layout.texels.forEach((texel, index) => {
            const depth = CASCADE_BIAS.depthTexels * texel;
            const normal = CASCADE_BIAS.normalTexels * texel;
            near(layout.depthBiasMetres[index], Math.min(depth, CASCADE_BIAS.maxDepthMetres), `${name} c${index} depth`);
            near(layout.normalBias[index], Math.min(normal, CASCADE_BIAS.maxNormalMetres), `${name} c${index} normal`);
            // Sheet = capped-off remainder: a double-sided receiver still gets 1.5 texels.
            near(layout.sheetBiasMetres[index][0], normal - layout.normalBias[index], `${name} c${index} sheet normal`);
            near(layout.sheetBiasMetres[index][1], depth - layout.depthBiasMetres[index], `${name} c${index} sheet depth`);
        });
        // c0 stays uncapped (High: 1.5 × 2.7 cm ≈ 4 cm instead of 41 cm along the light) ...
        assert.ok(layout.depthBiasMetres[0] < 0.05, `${name} c0 depth bias ${layout.depthBiasMetres[0]} m`);
        assert.deepEqual(layout.sheetBiasMetres[0], [0, 0]);
        // ... and no single-sided receiver is lifted over a 0.95 m rival in the far cascade.
        const last = layout.cascades - 1;
        assert.ok(layout.depthBiasMetres[last] <= CASCADE_BIAS.maxDepthMetres && layout.normalBias[last] <= CASCADE_BIAS.maxNormalMetres);
        assert.ok(layout.sheetBiasMetres[last][0] > 1, `${name} last sheet ${layout.sheetBiasMetres[last]}`);
        csm.dispose();
    }
    const out = cascadeBiasFor(0.02, 160);
    near(out.bias, -1.5 * 0.02 / 160, 'bias');
    near(out.normalBias, 0.03, 'normal');
    assert.equal(out.sheetNormal, 0);
    assert.equal(out.sheetDepth, 0);
    const capped = cascadeBiasFor(1, 100, { depthTexels: 1, normalTexels: 1, maxDepthMetres: 0.2, maxNormalMetres: 0.3 });
    near(capped.bias, -0.2 / 100, 'capped bias');
    assert.equal(capped.normalBias, 0.3);
    near(capped.sheetNormal, 0.7 / 100, 'sheet normal');
    near(capped.sheetDepth, 0.8 / 100, 'sheet depth');
    // Without caps the constants behave as the uncapped texel bias.
    assert.equal(cascadeBiasFor(1, 100, { depthTexels: 1, normalTexels: 1 }).normalBias, 1);
});

check('racing: csmMapSizes sizes each cascade (measurement), a mismatched length is ignored', () => {
    const { csm } = rig({ quality: { csmQuality: 'high', csmRacing: true, csmMapSizes: [1024, 1536, 1536] } });
    const layout = csm.describe();
    assert.deepEqual(layout.mapSizes, [1024, 1536, 1536]);
    layout.boxes.forEach((box, index) => assert.ok(Math.abs(layout.texels[index] - box / layout.mapSizes[index]) < 1e-12));
    // Bias follows each cascade's own texel.
    assert.ok(Math.abs(layout.depthBiasMetres[0] - 1.5 * layout.texels[0]) < 1e-9);
    const reference = rig({ quality: { csmQuality: 'high', csmRacing: true } });
    assert.ok(layout.texels[0] > reference.csm.describe().texels[0] * 1.45, 'c0 at 1024² is 1.5× coarser');
    assert.ok(Math.abs(layout.texels[1] - reference.csm.describe().texels[1]) < 1e-3, 'c1 unchanged');
    reference.csm.dispose();
    // A change rebuilds (new lights); a wrong length falls back to csmMapSize.
    const lights = csm.lights;
    csm.setQuality({ csmQuality: 'high', csmRacing: true, csmMapSizes: [1536, 1536] });
    assert.notEqual(csm.lights, lights);
    assert.deepEqual(csm.describe().mapSizes, [1536, 1536, 1536]);
    csm.dispose();
});

check('racing: legacy bias keeps today\'s metres; bias follows every box resize', () => {
    const { camera, csm } = rig({ quality: { csmQuality: 'high', csmRacing: true, csmBias: 'legacy' } });
    const layout = csm.describe();
    const todayMetres = 0.0002 * (Math.max(900, 850 * 2.4) - 1);
    layout.depthBiasMetres.forEach((metres) => assert.ok(Math.abs(metres - todayMetres) < 1e-9, `legacy metres ${metres}`));
    layout.normalBias.forEach((bias) => assert.equal(bias, 0.045));
    // In place: bias mode flips without a new instance (uniforms only).
    const lights = csm.lights;
    csm.setQuality({ csmQuality: 'high', csmRacing: true, csmBias: 'texel' });
    assert.equal(csm.lights, lights, 'bias change reuses the instance');
    const before = csm.describe();
    camera.fov = onboardFovV(105, 16 / 9);
    camera.updateProjectionMatrix();
    csm.update();
    const after = csm.describe();
    assert.ok(after.texels[0] > before.texels[0] * 1.2, 'wider FOV, larger c0 texel');
    assert.ok(Math.abs(after.depthBiasMetres[0] / after.texels[0] - 1.5) < 1e-9, 'bias re-derived after the resize');
    csm.dispose();
});

check('racing: every lookup of the seam-widened shader lands inside its box', () => {
    const naiveMisses = coverageSweep({ naive: true });
    const racingMisses = coverageSweep({ naive: false });
    // Control: stock bounds under the metre splits leave lit fringes (R10).
    assert.ok(naiveMisses.inner > 0, 'the naive layout must show seam misses (the probe can see the bug)');
    assert.equal(racingMisses.inner, 0, `RacingCSM seam misses: ${JSON.stringify(racingMisses)}`);
    assert.equal(racingMisses.last, 0, `RacingCSM far-cascade misses: ${JSON.stringify(racingMisses)}`);
});

check('racing: a FOV drifting under the rebuild threshold (speed FOV, TV zoom) still samples inside', () => {
    // 0.49° never rebuilds the cascades (threshold 0.5°); the frame edges move out.
    const drifted = coverageSweep({ naive: false, drift: 0.49, edgesOnly: true });
    const unpadded = coverageSweep({ naive: false, drift: 0.49, edgesOnly: true, fovPad: 0 });
    assert.ok(unpadded.inner + unpadded.last > 0, `boxes fitted to the exact FOV must miss at the drifted edges: ${JSON.stringify(unpadded)}`);
    assert.equal(drifted.inner + drifted.last, 0, `drifted misses: ${JSON.stringify(drifted)}`);
    if (args.has('--verbose')) console.log(`FOV drift 0.49°: unpadded ${JSON.stringify(unpadded)}, padded ${JSON.stringify(drifted)}`);
});

check('racing: the last cascade renders on alternate frames unless its stale map stops covering', () => {
    const { scene, camera, csm } = rig({ quality: { csmQuality: 'ultra', csmRacing: true }, azimuth: 70 });
    const last = csm.lights.length - 1;
    assert.equal(csm.lights[last].shadow.autoUpdate, false);
    csm.lights.slice(0, last).forEach((light) => assert.equal(light.shadow.autoUpdate, true));
    const frame = (move) => {
        move?.();
        camera.updateMatrixWorld();
        csm.update();
        return (renderShadows(scene, csm) >> last) & 1;
    };
    // Parked, then cruising at 83 m/s (300 km/h, 60 Hz): every other frame.
    let renders = 0;
    for (let i = 0; i < 60; i++) renders += frame();
    assert.ok(renders >= 29 && renders <= 31, `parked: ${renders}/60`);
    renders = 0;
    for (let i = 0; i < 60; i++) renders += frame(() => camera.translateZ(-83 / 60));
    assert.ok(renders >= 29 && renders <= 33, `cruising: ${renders}/60`);
    // A pending refresh (cut) or a projection change re-renders at once.
    frame();
    csm.invalidate();
    assert.equal(frame(), 1, 'invalidate() renders the staggered cascade on the next frame');
    frame();
    camera.fov += 2;
    camera.updateProjectionMatrix();
    assert.equal(frame(), 1, 'projection change');
    // A teleport on a frame the parity skips leaves the stale box behind.
    while (frame() !== 1);
    assert.equal(frame(), 0, 'a parked odd frame keeps the stale map');
    frame();
    assert.equal(frame(() => {
        camera.position.x += 400;
    }), 1, 'teleport on an odd frame');
    // Fast yaw (1 rad/s at 60 Hz) sweeps the far corners ~15 m per frame.
    renders = 0;
    for (let i = 0; i < 60; i++) {
        renders += frame(() => {
            camera.rotation.y += 1 / 60;
        });
    }
    assert.ok(renders >= 30, `yawing: ${renders}/60`);
    if (args.has('--verbose')) console.log(`staggered cascade renders while yawing at 1 rad/s: ${renders}/60`);
    csm.setQuality({ csmQuality: 'ultra', csmRacing: true, csmStagger: false });
    assert.equal(csm.lights[last].shadow.autoUpdate, true, 'csmStagger:false renders every frame');
    csm.dispose();
});

check('racing ⇄ legacy: structure switch rebuilds, restores the chunk and the sun', () => {
    const { scene, csm, material } = rig({ quality: { csmQuality: 'high' } });
    const sun = scene.children.find((object) => object.isDirectionalLight && !object.userData.racingCsmCascade);
    const uniformBefore = material.userData.patches.find((patch) => patch.name === 'cascaded-shadows').uniforms.CSM_cascades;
    csm.setQuality({ csmQuality: 'ultra', csmRacing: true });
    assert.equal(csm.lights.length, 4);
    assert.equal(uniformBefore.value.length >= 4, true, 'CSM_cascades grows in place');
    assert.equal(sun.visible, false);
    csm.setQuality({ csmQuality: 'high' });
    assert.equal(csm.lights.length, 2);
    assert.equal(THREE.ShaderChunk.lights_fragment_begin, CSMShader.lights_fragment_begin);
    assert.equal(cascadedDefines(material).CSM_SEAM_LINEAR, undefined);
    csm.dispose();
    assert.equal(sun.visible, true);
    assert.equal(sun.castShadow, true);
    assert.equal(THREE.ShaderChunk.lights_fragment_begin, pristineFragment);
});

check('update() allocates nothing, racing and legacy (TurboFan, with a leak control)', () => {
    const probe = (mode) => {
        const child = spawnSync(process.execPath,
            ['--no-maglev', '--expose-gc', fileURLToPath(import.meta.url), ALLOCATION_PROBE, mode],
            { encoding: 'utf8' });
        assert.equal(child.status, 0, `allocation probe (${mode}) failed:\n${child.stderr}`);
        return JSON.parse(child.stdout);
    };
    const clean = probe('clean');
    const leak = probe('leak');
    assert.ok(leak.median >= 24, `the probe sees one small object per frame (${leak.median.toFixed(1)} B/frame)`);
    assert.ok(clean.median < 8, `racing update() allocates ${clean.median.toFixed(1)} B/frame (median of 12 chunks)`);
    // Stock CSM.update() built a Vector3 per frame (~100 B/frame measured).
    const legacy = probe('legacy');
    assert.ok(legacy.median < 8, `legacy update() allocates ${legacy.median.toFixed(1)} B/frame (median of 12 chunks)`);
});

// ---------------------------------------------------------------- shadow intensity (U2 D6)

check('shadow.intensity: every cascade takes the primary sun\'s, and follows a live change (uniform only, legacy and racing)', () => {
    for (const quality of [{ csmQuality: 'high' }, { csmQuality: 'ultra', csmRacing: true }, { csmQuality: 'medium' }]) {
        const { scene, csm, material } = rig({ quality });
        const sun = csm.primaryLight;
        assert.ok(sun, 'the primary sun is adopted');
        assert.ok(csm.lights.every((light) => light.shadow.intensity === 1), 'default 1');
        const versions = material.version;
        // The weather (U-ATMOS, D6) softens the sun's shadows on the primary light only.
        sun.shadow.intensity = 0.55;
        csm.update();
        assert.ok(csm.lights.every((light) => light.shadow.intensity === 0.55), `${quality.csmQuality}: cascades follow`);
        sun.shadow.intensity = 1;
        csm.update();
        assert.ok(csm.lights.every((light) => light.shadow.intensity === 1), `${quality.csmQuality}: and back`);
        assert.equal(material.version, versions, `${quality.csmQuality}: no recompile`);
        csm.dispose();
        assert.equal(sun.shadow.intensity, 1, 'the primary keeps its own');
        void scene;
    }
    // r180 reads LightShadow.intensity only as a uniform: CSMShader and the
    // racing chunk pass it to getShadow in every directional read.
    for (const [label, source] of [['CSMShader', CSMShader.lights_fragment_begin], ['racing', createRacingCsmFragment()]]) {
        const reads = source.split('getShadow( directionalShadowMap[ i ]').length - 1;
        const withIntensity = source.split('directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity,').length - 1;
        assert.ok(reads >= 3 && withIntensity >= reads, `${label}: ${withIntensity} of ${reads} directional reads pass shadowIntensity`);
    }
});

// ---------------------------------------------------------------- flicker-safe foliage

check('vegetation: flicker-safe switches only the build-time foliage casters', () => {
    const data = JSON.parse(readFileSync(join(ROOT, 'public', 'game-tracks', 'monza.json'), 'utf8'));
    const circuit = circuitFor(data.slug);
    const track = prepareTrack(data, circuit);
    for (const lowPower of [false, true]) {
        const vegetation = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower, birds: false });
        const meshes = [];
        vegetation.group.traverse((object) => object.isMesh && meshes.push(object));
        const built = new Map(meshes.map((mesh) => [mesh, mesh.castShadow]));
        const versions = new Map(meshes.map((mesh) => [mesh, mesh.material.version]));
        const tagged = meshes.filter((mesh) => mesh.userData.flickerShadowCaster === true);
        const foliage = meshes.filter((mesh) => (mesh.name.startsWith('forest-') && mesh.name !== 'forest-billboards')
            || mesh.name === 'verge-bushes');
        if (lowPower) {
            assert.equal(tagged.length, 0, 'phones build no foliage casters, so nothing is tagged');
        } else {
            assert.ok(tagged.length > 0);
            assert.deepEqual(new Set(tagged), new Set(foliage), 'exactly the forest chunks and the bushes');
            tagged.forEach((mesh) => assert.equal(mesh.castShadow, true));
        }
        assert.equal(setFlickerSafeFoliage(vegetation.group, true), tagged.length);
        for (const mesh of meshes) {
            assert.equal(mesh.castShadow, tagged.includes(mesh) ? false : built.get(mesh), mesh.name);
        }
        assert.equal(vegetation.setFlickerSafe(false), tagged.length);
        for (const mesh of meshes) {
            assert.equal(mesh.castShadow, built.get(mesh), `${mesh.name} restored`);
            assert.equal(mesh.material.version, versions.get(mesh), `${mesh.name}: no recompile`);
        }
        // Works on any root holding the forest (Game passes trackGroup).
        const root = new THREE.Group();
        root.add(vegetation.group);
        assert.equal(setFlickerSafeFoliage(root, true), tagged.length);
        setFlickerSafeFoliage(root, false);
        vegetation.dispose();
    }
});

// ---------------------------------------------------------------- helpers (CPU)

/**
 * Samples every depth each cascade is read at by the fading shader (seam
 * bands included, for the racing layout the widened band), over the whole
 * view cross-section, offset by the normal bias in any direction, and counts
 * light-space UVs within 2 texels (PCF-soft reach) of the box edge or past
 * its far plane. `drift` widens the camera FOV (degrees) after the build,
 * below the rebuild threshold; `edgesOnly` samples the frame border only;
 * `fovPad` overrides RacingCSM's FOV margin.
 */
function coverageSweep({ naive, drift = 0, edgesOnly = false, fovPad = null }) {
    const saved = [RacingCSM.prototype._updateShadowBounds, RacingCSM.prototype._initCascades, RacingCSM.prototype.fovPadDegrees];
    if (naive) {
        RacingCSM.prototype._updateShadowBounds = CSM.prototype._updateShadowBounds;
        RacingCSM.prototype._initCascades = CSM.prototype._initCascades;
    }
    if (fovPad !== null) {
        RacingCSM.prototype.fovPadDegrees = fovPad;
    }
    const misses = { inner: 0, last: 0, samples: 0 };
    let seed = 7;
    const random = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
    };
    const point = new THREE.Vector3();
    try {
        for (const name of ['high', 'ultra']) {
            for (const [fov, aspect, near] of [[86, 16 / 9, 0.045], [105, 16 / 9, 0.045], [75, 21 / 9, 0.045], [86, 4 / 3, 0.045], [0, 16 / 9, 0.5]]) {
                for (const elevation of [24, 40, 58]) {
                    for (const azimuth of [0, 60, 90, 135, 200, 270]) {
                        const fovV = fov === 0 ? 62 : onboardFovV(fov, aspect);
                        const { scene, csm, camera } = rig({ quality: { csmQuality: name, csmRacing: true }, fovV, aspect, near, elevation, azimuth, yaw: random() * 6 });
                        if (drift !== 0) {
                            const boxes = csm.describe().boxes.join();
                            camera.fov += drift;
                            camera.updateProjectionMatrix();
                            csm.update();
                            renderShadows(scene, csm);
                            assert.equal(csm.describe().boxes.join(), boxes, 'the drift stays under the rebuild threshold');
                        }
                        const layout = csm.describe();
                        const range = layout.maxFar - camera.near;
                        const breaks = layout.splits.map((split) => split / range);
                        const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
                        const tanH = tanV * camera.aspect;
                        csm.lights.forEach((light, index) => {
                            const last = index === csm.lights.length - 1;
                            const from = index ? breaks[index - 1] - csmSeamMargin(breaks[index - 1]) / 2 : camera.near / range;
                            const to = last ? layout.maxFar / range : breaks[index] + csmSeamMargin(breaks[index]) / 2;
                            const shadow = light.shadow;
                            const kernel = 2 / layout.mapSize;
                            for (let sample = 0; sample < 400; sample++) {
                                const depth = Math.max(camera.near, (from + (to - from) * (sample % 3 === 0 ? sample / 400 : random())) * range);
                                // edgesOnly: frame corners on even samples, edges on odd ones.
                                const edge = edgesOnly && sample % 2 === 0 ? 2 : sample % 4;
                                const u = edge === 0 || edge === 2 ? Math.sign(random() - 0.5) : random() * 2 - 1;
                                const v = edge === 1 || edge === 2 ? Math.sign(random() - 0.5) : random() * 2 - 1;
                                point.set(u * tanH * depth, v * tanV * depth, -depth).applyMatrix4(camera.matrixWorld);
                                const theta = random() * Math.PI * 2;
                                const phi = Math.acos(random() * 2 - 1);
                                point.x += shadow.normalBias * Math.sin(phi) * Math.cos(theta);
                                point.y += shadow.normalBias * Math.cos(phi);
                                point.z += shadow.normalBias * Math.sin(phi) * Math.sin(theta);
                                point.applyMatrix4(shadow.matrix);
                                misses.samples++;
                                const inside = point.x >= kernel && point.x <= 1 - kernel
                                    && point.y >= kernel && point.y <= 1 - kernel && point.z <= 1;
                                if (!inside) misses[last ? 'last' : 'inner']++;
                            }
                        });
                        csm.dispose();
                    }
                }
            }
        }
    } finally {
        [RacingCSM.prototype._updateShadowBounds, RacingCSM.prototype._initCascades, RacingCSM.prototype.fovPadDegrees] = saved;
    }
    return misses;
}

/**
 * Child side of the allocation check: a racing (or, for 'legacy', a legacy)
 * controller on a moving, yawing camera (stagger coverage test included),
 * young-generation growth per update() in chunks too short for a scavenge to
 * hide garbage. 'leak' adds one small object per frame as the control.
 *
 * @param {'clean'|'leak'|'legacy'} mode
 */
function allocationProbe(mode) {
    const leak = mode === 'leak';
    const young = () => v8.getHeapSpaceStatistics().find((space) => space.space_name === 'new_space').space_used_size;
    const { scene, camera, csm } = rig({ quality: { csmQuality: 'ultra', csmRacing: mode !== 'legacy' } });
    const sink = [null];
    let frameIndex = 0;
    const run = (frames) => {
        for (let frame = 0; frame < frames; frame++) {
            frameIndex++;
            camera.position.z -= 1.4;
            camera.rotation.y = Math.sin(frameIndex * 0.01) * 0.6;
            camera.updateMatrixWorld();
            if (leak) sink[0] = { frame };
            csm.update();
            // What the renderer does to the staggered light between frames.
            const staggered = csm.lights[csm.lights.length - 1];
            if (staggered.shadow.needsUpdate) {
                staggered.shadow.needsUpdate = false;
            }
        }
    };
    run(20000);
    const chunk = (frames) => {
        globalThis.gc();
        const before = young();
        run(frames);
        return young() - before;
    };
    const overhead = chunk(0);
    const perFrame = Array.from({ length: 12 }, () => (chunk(3000) - overhead) / 3000).sort((a, b) => a - b);
    csm.dispose();
    void scene;
    process.stdout.write(JSON.stringify({ median: perFrame[6], min: perFrame[0], max: perFrame[11] }));
}

// ---------------------------------------------------------------- GPU part

/** @returns {string|null} */
function findChromium() {
    const candidates = [
        process.env.PADOK_CHROME,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ];
    return candidates.find((path) => path && existsSync(path)) ?? null;
}

/**
 * Runs in the browser, synchronously (--dump-dom serialises at the load
 * event). Float targets, no tone mapping: ratios are exact shadow factors.
 */
const HARNESS_MODULE = `
import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { RacingCSM, cascadeBiasFor, createCascadedShadows } from '/game/csm.js';

const results = { checks: [], errors: [] };
const record = (name, ok, detail = '') => results.checks.push({ name, ok: Boolean(ok), detail: String(detail) });
const report = document.getElementById('result');
const W = 480;
const H = 270;
try {
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
    const vfov = (fovH) => Math.min(73, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / (W / H))));
    const sunVector = (e, a) => new THREE.Vector3(Math.cos(e * Math.PI / 180) * Math.sin(a * Math.PI / 180), Math.sin(e * Math.PI / 180), Math.cos(e * Math.PI / 180) * Math.cos(a * Math.PI / 180));

    function world({ elevation, azimuth, fovH = 86, groundSegments = 1, groundSize = 8000, ground: withGround = true }) {
        const scene = new THREE.Scene();
        const sunDir = sunVector(elevation, azimuth);
        const sun = new THREE.DirectionalLight(0xffffff, 1);
        sun.position.copy(sunDir).multiplyScalar(100);
        sun.castShadow = true;
        scene.add(sun, sun.target);
        // Tessellated: a single huge quad interpolates the shadow coordinate
        // over kilometres and loses centimetres.
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize, groundSegments, groundSegments).rotateX(-Math.PI / 2),
            new THREE.MeshStandardMaterial({ color: 0x00ff00, roughness: 1, metalness: 0 }));
        ground.receiveShadow = true;
        ground.visible = withGround;
        scene.add(ground);
        const camera = new THREE.PerspectiveCamera(vfov(fovH), W / H, 0.045, 2200);
        return { scene, sunDir, ground, camera };
    }
    /** A finely tessellated ground patch around a far point. */
    function groundPatch(w, centre, size, segments = 120) {
        const patch = new THREE.Mesh(new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2),
            new THREE.MeshStandardMaterial({ color: 0x00ff00, roughness: 1, metalness: 0 }));
        patch.position.set(centre.x, 0, centre.z);
        patch.receiveShadow = true;
        w.scene.add(patch);
    }
    function controller(w, quality, naive = false, stagger = false) {
        const saved = [RacingCSM.prototype._updateShadowBounds, RacingCSM.prototype._initCascades];
        if (naive) {
            RacingCSM.prototype._updateShadowBounds = CSM.prototype._updateShadowBounds;
            RacingCSM.prototype._initCascades = CSM.prototype._initCascades;
        }
        try {
            w.camera.updateMatrixWorld();
            return createCascadedShadows({ camera: w.camera, scene: w.scene, renderer, lightDirection: w.sunDir, quality: stagger ? quality : { ...quality, csmStagger: false } });
        } finally {
            [RacingCSM.prototype._updateShadowBounds, RacingCSM.prototype._initCascades] = saved;
        }
    }
    function render(w, csm) {
        w.camera.updateMatrixWorld();
        csm.update();
        return draw(w);
    }
    function draw(w) {
        renderer.setRenderTarget(target);
        renderer.render(w.scene, w.camera);
        const pixels = new Float32Array(W * H * 4);
        renderer.readRenderTargetPixels(target, 0, 0, W, H, pixels);
        renderer.setRenderTarget(null);
        return pixels;
    }
    const probe = new THREE.Vector3();
    function at(pixels, camera, point, channel) {
        probe.copy(point).project(camera);
        const x = Math.floor((probe.x + 1) / 2 * W);
        const y = Math.floor((probe.y + 1) / 2 * H);
        if (x < 0 || y < 0 || x >= W || y >= H) return NaN;
        return pixels[(y * W + x) * 4 + channel];
    }
    /**
     * Magnifies a far point with a view offset. fov and aspect stay, so the
     * controller keeps the cascades of the full 86° frustum.
     */
    function zoomOn(camera, point, metresAcross) {
        camera.clearViewOffset();
        camera.updateMatrixWorld();
        const p = point.clone().project(camera);
        const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect;
        const zoom = Math.max(1, 2 * tanH * point.distanceTo(camera.position) / metresAcross);
        camera.setViewOffset(W * zoom, H * zoom, (p.x + 1) / 2 * W * zoom - W / 2, (1 - p.y) / 2 * H * zoom - H / 2, W, H);
    }
    function release(w, csm) {
        csm.dispose();
        w.scene.traverse((object) => { object.geometry?.dispose?.(); object.material?.dispose?.(); });
    }
    function sheetUniform(scene) {
        let uniform = null;
        scene.traverse((object) => {
            uniform ??= object.material?.userData?.patches?.find((patch) => patch.name === 'cascaded-shadows')?.uniforms.CSM_sheetBias ?? null;
        });
        return uniform;
    }
    /** Control: the pre-review bias, 1.5 texels uncapped on every receiver. */
    function uncapped(csm) {
        const bias = { bias: 0, normalBias: 0, sheetNormal: 0, sheetDepth: 0 };
        for (const light of csm.lights) {
            const box = light.shadow.camera;
            cascadeBiasFor((box.right - box.left) / light.shadow.mapSize.x, box.far - box.near, { depthTexels: 1.5, normalTexels: 1.5 }, bias);
            light.shadow.bias = bias.bias;
            light.shadow.normalBias = bias.normalBias;
        }
    }

    // Seams: a receiver screen square to the view axis at depths through each
    // blend band, under a sun-facing occluder 6 m sunward of it. A lit pixel
    // is a lookup outside its cascade's box.
    function seamFringe(quality, naive, pose) {
        const w = world(pose);
        w.ground.visible = false;
        const occluder = new THREE.Mesh(new THREE.PlaneGeometry(20000, 20000), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
        occluder.castShadow = true;
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 8, 8), new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 1, metalness: 0 }));
        screen.receiveShadow = true;
        w.scene.add(occluder, screen);
        w.camera.position.set(0, 1, 0);
        w.camera.rotation.set(-0.0785, 0, 0, 'YXZ');
        const csm = controller(w, quality, naive);
        const layout = csm.describe();
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(w.camera.quaternion);
        const tanV = Math.tan(THREE.MathUtils.degToRad(w.camera.fov) / 2);
        const range = layout.maxFar - w.camera.near;
        let worst = 0;
        let where = 0;
        for (const split of layout.splits.slice(0, -1)) {
            const e = split / range;
            const band = Math.max(0.25 * e * e, 0.15 * e) * range;
            for (const k of [-0.3, 0, 0.15, 0.3]) {
                const depth = split + k * band;
                screen.position.copy(w.camera.position).addScaledVector(forward, depth);
                screen.quaternion.copy(w.camera.quaternion);
                const half = depth * tanV * 1.05;
                screen.scale.set(half * 2 * w.camera.aspect, half * 2, 1);
                screen.updateMatrixWorld();
                let sunward = -Infinity;
                for (const [cx, cy] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
                    sunward = Math.max(sunward, new THREE.Vector3(cx, cy, 0).applyMatrix4(screen.matrixWorld).dot(w.sunDir));
                }
                occluder.position.copy(w.sunDir).multiplyScalar(sunward + 6);
                occluder.lookAt(occluder.position.clone().add(w.sunDir));
                occluder.castShadow = false;
                const lit = render(w, csm);
                occluder.castShadow = true;
                const shaded = render(w, csm);
                for (let i = 0; i < W * H; i += 1) {
                    const reference = lit[i * 4];
                    if (reference > 1e-4 && shaded[i * 4] / reference > worst) {
                        worst = shaded[i * 4] / reference;
                        where = depth;
                    }
                }
            }
        }
        release(w, csm);
        return { worst, where };
    }
    for (const pose of [{ elevation: 58, azimuth: 90, fovH: 86 }, { elevation: 58, azimuth: 270, fovH: 105 }]) {
        for (const csmQuality of ['high', 'ultra']) {
            const racing = seamFringe({ csmQuality, csmRacing: true }, false, pose);
            record(\`\${csmQuality} racing: no lit fringe at any seam (e\${pose.elevation} az\${pose.azimuth} \${pose.fovH}°)\`, racing.worst <= 0.02, JSON.stringify(racing));
        }
    }
    const naive = seamFringe({ csmQuality: 'high', csmRacing: true }, true, { elevation: 58, azimuth: 90, fovH: 86 });
    record('control: stock bounds under metre splits show the seam fringe', naive.worst >= 0.2, JSON.stringify(naive));

    // Contact: a box on the ground and a 0.1 m slab with its floor 0.19 m up;
    // sun from +x, shadows run to −x.
    function contact(quality, elevation) {
        const w = world({ elevation, azimuth: 90, groundSize: 40, groundSegments: 80 });
        const box = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
        box.castShadow = true;
        const slab = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 2).translate(0, 0.24, -6), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
        slab.castShadow = true;
        w.scene.add(box, slab);
        w.camera.position.set(-3.4, 1.3, 3.6);
        w.camera.lookAt(-1.9, 0, -2.2);
        const csm = controller(w, quality);
        box.castShadow = slab.castShadow = false;
        const lit = render(w, csm);
        box.castShadow = slab.castShadow = true;
        const shaded = render(w, csm);
        const gap = contactGap(w, lit, shaded, 0, 0.8);
        const strip = 0.19 / Math.tan(elevation * Math.PI / 180);
        let floor = 0;
        let n = 0;
        for (const t of [0.3, 0.5, 0.7]) {
            for (const z of [-6.4, -6, -5.6]) {
                const p = new THREE.Vector3(-2 - strip * t, 0, z);
                floor += at(shaded, w.camera, p, 1) / at(lit, w.camera, p, 1);
                n += 1;
            }
        }
        const texel = csm.describe().texels[0];
        release(w, csm);
        return { gapTexels: gap === null ? Infinity : gap / texel, gapCm: gap === null ? null : +(gap * 100).toFixed(1), floorLit: floor / n };
    }
    /** First distance from the box's anti-sun face (x = −1) where the ground reads shadowed. */
    function contactGap(w, lit, shaded, z0, limit) {
        for (let d = 0.002; d < limit; d += 0.004) {
            const ratios = [-0.4, 0, 0.4].map((z) => {
                const p = new THREE.Vector3(-1 - d, 0, z0 + z);
                return at(shaded, w.camera, p, 1) / at(lit, w.camera, p, 1);
            }).sort((a, b) => a - b);
            if (ratios[1] < 0.5) return d;
        }
        return null;
    }
    for (const elevation of [24, 40, 58]) {
        const racing = contact({ csmQuality: 'high', csmRacing: true }, elevation);
        record(\`racing \${elevation}°: contact shadow within 2 texels, the 0.19 m floor shadows\`, racing.gapTexels <= 2 && racing.floorLit <= 0.1, JSON.stringify(racing));
    }
    const legacyBias = contact({ csmQuality: 'high', csmRacing: true, csmBias: 'legacy' }, 58);
    record('control: today\\'s 0.41 m bias loses the floor shadow at 58°', legacyBias.floorLit >= 0.5, JSON.stringify(legacyBias));

    // Contact in c1 (the car ahead): the same box 40 m out, magnified.
    function contactFar(quality, elevation, distance) {
        const w = world({ elevation, azimuth: 90, ground: false });
        groundPatch(w, new THREE.Vector3(0, 0, -distance), 40, 200);
        const box = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2).translate(0, 0.5, -distance), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
        box.castShadow = true;
        w.scene.add(box);
        const look = new THREE.Vector3(-1.6, 0, -distance);
        w.camera.position.set(-3.4, distance * 0.1, 0);
        w.camera.lookAt(look);
        const csm = controller(w, quality);
        const layout = csm.describe();
        zoomOn(w.camera, look, 6);
        box.castShadow = false;
        const lit = render(w, csm);
        box.castShadow = true;
        const shaded = render(w, csm);
        const gap = contactGap(w, lit, shaded, -distance, 2.5);
        const cascade = layout.splits.findIndex((split) => w.camera.position.distanceTo(look) < split);
        release(w, csm);
        return { cascade, gapCm: gap === null ? null : +(gap * 100).toFixed(1), gapTexels: gap === null ? Infinity : +(gap / layout.texels[cascade]).toFixed(2), texelCm: +(layout.texels[cascade] * 100).toFixed(1) };
    }
    for (const [csmQuality, elevation] of [['high', 24], ['high', 40], ['high', 58], ['ultra', 40]]) {
        const far = contactFar({ csmQuality, csmRacing: true }, elevation, 40);
        record(\`\${csmQuality} racing \${elevation}°: contact shadow in c1 within 1 texel\`, far.cascade === 1 && far.gapTexels <= 1 && far.gapCm <= 25, JSON.stringify(far));
    }

    // A rival: casting only (invisible in the main pass), floor 0.19 m, roof
    // 0.95 m, 2 × 5 m, sun from +x. Mean shadow factor where the sun ray leaves
    // through the floor (under the car) and through the anti-sun side (beside it).
    function rival(quality, elevation, distance, override = null) {
        const w = world({ elevation, azimuth: 90, ground: false });
        const cot = 1 / Math.tan(elevation * Math.PI / 180);
        const xc = 4;
        const footprint = new THREE.Vector3(xc - 0.57 * cot, 0, -distance);
        groundPatch(w, footprint, Math.max(40, distance * 0.2));
        const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.76, 5).translate(xc, 0.57, -distance), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
        body.castShadow = true;
        w.scene.add(body);
        w.camera.position.set(0, Math.max(1, distance * 0.1), 0);
        w.camera.lookAt(footprint);
        const csm = controller(w, quality);
        override?.(csm);
        const layout = csm.describe();
        zoomOn(w.camera, footprint, 12);
        body.castShadow = false;
        const lit = render(w, csm);
        body.castShadow = true;
        const shaded = render(w, csm);
        const mean = (x0, x1) => {
            let sum = 0;
            let n = 0;
            for (let i = 0; i < 7; i++) {
                for (let j = 0; j < 7; j++) {
                    const p = new THREE.Vector3(x0 + (x1 - x0) * (i + 0.5) / 7, 0, -distance - 2.5 + 5 * (j + 0.5) / 7);
                    const ratio = at(shaded, w.camera, p, 1) / at(lit, w.camera, p, 1);
                    if (Number.isFinite(ratio)) {
                        sum += ratio;
                        n += 1;
                    }
                }
            }
            return n ? sum / n : NaN;
        };
        const floor = mean(xc - 1 - 0.19 * cot, xc + 1 - 0.19 * cot);
        const side = mean(xc - 1 - 0.95 * cot, xc - 1 - 0.19 * cot);
        const cascade = layout.splits.findIndex((split) => w.camera.position.distanceTo(footprint) < split);
        release(w, csm);
        return { cascade, texelCm: +(layout.texels[cascade] * 100).toFixed(1), floor: +floor.toFixed(3), side: +side.toFixed(3), shadow: +Math.min(floor, side).toFixed(3) };
    }
    const RIVALS = { high: [[10, 0], [90, 1], [400, 2]], ultra: [[8, 0], [40, 1], [150, 2], [500, 3]] };
    for (const [csmQuality, places] of Object.entries(RIVALS)) {
        for (const elevation of csmQuality === 'high' ? [24, 40, 58] : [24, 58]) {
            for (const [distance, cascade] of places) {
                const r = rival({ csmQuality, csmRacing: true }, elevation, distance);
                // c1 is where the car ahead drives: its floor must ground it too.
                const floorOk = cascade !== 1 || r.floor <= 0.85;
                record(\`\${csmQuality} racing: a 0.95 m rival shadows the ground in c\${cascade} (e\${elevation}, \${distance} m)\`, r.cascade === cascade && r.shadow <= 0.85 && floorOk, JSON.stringify(r));
            }
        }
    }
    const lostFar = rival({ csmQuality: 'high', csmRacing: true }, 40, 400, uncapped);
    record('control: the uncapped texel bias (1.8 m in c2) loses the far rival', lostFar.shadow >= 0.95, JSON.stringify(lostFar));
    const lostFloor = rival({ csmQuality: 'high', csmRacing: true }, 58, 90, uncapped);
    record('control: the uncapped texel bias (0.39 m in c1) loses the floor', lostFloor.floor >= 0.95, JSON.stringify(lostFloor));

    // Acne: a plane facing θ off the sun, receiving its own shadow: 'sheet'
    // double-sided (foliage, flags, DoubleSide concrete), 'board' a closed
    // single-sided 10 cm box.
    function acne(quality, distance, size, theta, { kind = 'sheet', sheetOff = false } = {}) {
        const w = world({ elevation: 40, azimuth: 0 });
        const t = new THREE.Vector3(1, 0, 0);
        const normal = w.sunDir.clone().multiplyScalar(Math.cos(theta * Math.PI / 180)).addScaledVector(t, Math.sin(theta * Math.PI / 180)).normalize();
        const centre = new THREE.Vector3(0, size * 1.2, 0);
        const plane = kind === 'sheet'
            ? new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ color: 0xff0000, side: THREE.DoubleSide }))
            : new THREE.Mesh(new THREE.BoxGeometry(size, size, 0.1), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
        plane.position.copy(centre);
        plane.lookAt(centre.clone().add(normal));
        plane.receiveShadow = true;
        w.scene.add(plane);
        w.camera.position.copy(centre).addScaledVector(normal.clone().add(w.sunDir).normalize(), distance);
        w.camera.lookAt(centre);
        const csm = controller(w, quality);
        if (sheetOff) sheetUniform(w.scene)?.value.forEach((value) => value.set(0, 0));
        if (distance > 30) zoomOn(w.camera, centre, size * 1.3);
        plane.castShadow = false;
        const lit = render(w, csm);
        plane.castShadow = true;
        const shaded = render(w, csm);
        let brightest = 0;
        for (let i = 0; i < W * H; i += 1) brightest = Math.max(brightest, lit[i * 4]);
        let count = 0;
        let dark = 0;
        for (let i = 0; i < W * H; i += 1) {
            const r = lit[i * 4];
            if (r > 0.3 * brightest && r > lit[i * 4 + 1] * 2) {
                count += 1;
                if (shaded[i * 4] / r < 0.8) dark += 1;
            }
        }
        release(w, csm);
        return { pixels: count, acnePct: +(100 * dark / Math.max(1, count)).toFixed(2) };
    }
    for (const [label, distance, size] of [['c0', 6, 3], ['c1', 60, 20], ['last cascade', 400, 200]]) {
        for (const theta of [0, 60, 85]) {
            const racing = acne({ csmQuality: 'high', csmRacing: true }, distance, size, theta);
            record(\`racing texel bias: no acne on a double-sided caster (\${label}, θ \${theta}°)\`, racing.pixels > 1000 && racing.acnePct <= 0.5, JSON.stringify(racing));
        }
    }
    const withoutSheet = acne({ csmQuality: 'high', csmRacing: true }, 400, 200, 60, { sheetOff: true });
    record('control: without the sheet bias the capped bias speckles a double-sided caster (last cascade, θ 60°)', withoutSheet.acnePct >= 50, JSON.stringify(withoutSheet));
    for (const theta of [45, 60, 75]) {
        const racing = acne({ csmQuality: 'high', csmRacing: true }, 60, 4, theta, { kind: 'board' });
        const today = acne({ csmQuality: 'high' }, 60, 4, theta, { kind: 'board' });
        record(\`racing c1: a 10 cm single-sided board is no worse than today (θ \${theta}°)\`, racing.pixels > 1000 && racing.acnePct <= today.acnePct + 3, JSON.stringify({ racing, today }));
    }

    // Stagger: the skipped frame samples the last cascade's stale map through
    // its stale matrix. Against a fresh no-stagger render at the same pose, a
    // static caster's shadow edges must agree; updating the matrix without the
    // map (the control) must move them.
    function staggerShift(csmQuality, cameraZ, move) {
        const elevation = 40;
        const cot = 1 / Math.tan(elevation * Math.PI / 180);
        const focus = new THREE.Vector3(-12, 0, -400);
        const build = () => {
            const w = world({ elevation, azimuth: 90, ground: false });
            groundPatch(w, focus, 80, 160);
            const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10).translate(0, 5, -400), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
            box.castShadow = true;
            w.scene.add(box);
            return { w, box };
        };
        // The controller is built on the full frustum; the zoom comes after.
        const pose = (w, offset) => {
            w.camera.clearViewOffset();
            w.camera.position.set(-12, cameraZ < 0 ? 25 : 40, cameraZ + offset);
            w.camera.lookAt(focus);
            w.camera.updateMatrixWorld();
        };
        // Reference and the caster-free lit render at the second pose.
        let scene = build();
        pose(scene.w, move);
        let csm = controller(scene.w, { csmQuality, csmRacing: true });
        zoomOn(scene.w.camera, focus, 50);
        const reference = render(scene.w, csm);
        scene.box.castShadow = false;
        const lit = render(scene.w, csm);
        const texel = csm.describe().texels.at(-1);
        const cascade = csm.describe().splits.findIndex((split) => scene.w.camera.position.distanceTo(focus) < split);
        const camera = scene.w.camera.clone();
        release(scene.w, csm);
        const second = {};
        for (const [name, matrixOnly] of [['stagger', false], ['control', true]]) {
            scene = build();
            pose(scene.w, 0);
            csm = controller(scene.w, { csmQuality, csmRacing: true }, false, true);
            zoomOn(scene.w.camera, focus, 50);
            render(scene.w, csm);
            pose(scene.w, move);
            zoomOn(scene.w.camera, focus, 50);
            csm.update();
            const last = csm.lights.at(-1);
            const skipped = last.shadow.autoUpdate === false && last.shadow.needsUpdate === false;
            if (matrixOnly) {
                last.updateMatrixWorld();
                last.target.updateMatrixWorld();
                last.shadow.updateMatrices(last);
            }
            second[name] = { skipped, pixels: draw(scene.w) };
            release(scene.w, csm);
        }
        const ratio = (pixels, p) => at(pixels, camera, p, 1) / at(lit, camera, p, 1);
        const edges = (pixels) => {
            const tip = [-403, -400, -397].map((z) => {
                for (let x = -5.2; x > -11 - 10 * cot; x -= 0.05) {
                    if (ratio(pixels, new THREE.Vector3(x, 0, z)) >= 0.5) return x;
                }
                return NaN;
            });
            const side = [-7, -9, -11].map((x) => {
                for (let z = -400; z < -385; z += 0.05) {
                    if (ratio(pixels, new THREE.Vector3(x, 0, z)) >= 0.5) return z;
                }
                return NaN;
            });
            return [...tip, ...side];
        };
        const expected = edges(reference);
        const shift = (pixels) => Math.max(...edges(pixels).map((value, index) => Math.abs(value - expected[index]))) / texel;
        return {
            cascade,
            skipped: second.stagger.skipped,
            shiftTexels: +shift(second.stagger.pixels).toFixed(2),
            controlShiftTexels: +shift(second.control.pixels).toFixed(2),
        };
    }
    for (const [csmQuality, cameraZ, cascade] of [['high', -150, 2], ['ultra', 100, 3]]) {
        const r = staggerShift(csmQuality, cameraZ, -8);
        record(\`\${csmQuality} racing: a skipped staggered frame matches a fresh render within 1 texel (c\${cascade})\`, r.cascade === cascade && r.skipped && r.shiftTexels <= 1, JSON.stringify(r));
        record(\`control: a matrix updated without its map moves the \${csmQuality} far shadow\`, r.controlShiftTexels >= 3, JSON.stringify(r));
    }

    const programs = renderer.info.programs ?? [];
    const broken = programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every program compiled and linked', broken.length === 0, broken.map((p) => p.name).join(', '));
} catch (error) {
    results.errors.push(String(error && error.stack || error));
}
report.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
`;

const HARNESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
</head><body><pre id="result">pending</pre><script type="module" src="/harness.js"></script></body></html>`;

const MOUNTS = [
    ['/three/', join(ROOT, 'node_modules', 'three')],
    ['/game/', join(ROOT, 'resources', 'js', 'game')],
];
const MEMORY = new Map([
    ['/harness.html', ['text/html', HARNESS_HTML]],
    ['/harness.js', ['text/javascript', HARNESS_MODULE]],
]);

/** Read-only static server for the harness: two mounted folders plus the generated files. */
function startServer() {
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        if (MEMORY.has(path)) {
            const [type, body] = MEMORY.get(path);
            response.writeHead(200, { 'content-type': type });
            response.end(body);
            return;
        }
        for (const [prefix, folder] of MOUNTS) {
            if (!path.startsWith(prefix)) {
                continue;
            }
            const file = normalize(join(folder, path.slice(prefix.length)));
            if (!file.startsWith(folder + sep) || !existsSync(file)) {
                break;
            }
            const type = extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream';
            response.writeHead(200, { 'content-type': type });
            response.end(readFileSync(file));
            return;
        }
        response.writeHead(404);
        response.end();
    });

    return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)));
}

/**
 * @param {string} browser
 * @param {string} url
 * @returns {Promise<string>} The DOM Chromium dumped
 */
function dumpDom(browser, url) {
    const profile = mkdtempSync(join(tmpdir(), 'padok-csm-'));
    const child = spawn(browser, [
        '--headless=new',
        '--disable-gpu',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        `--user-data-dir=${profile}`,
        '--dump-dom',
        url,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', (chunk) => {
        output += chunk;
    });

    return new Promise((done, fail) => {
        const timer = setTimeout(() => {
            child.kill();
            fail(new Error('headless Chromium timed out after 240 s'));
        }, 240_000);
        child.on('error', fail);
        child.on('close', () => {
            clearTimeout(timer);
            rmSync(profile, { recursive: true, force: true });
            done(output);
        });
    });
}

async function gpuChecks() {
    if (args.has('--no-gpu')) {
        console.log('GPU checks skipped (--no-gpu).');
        return 0;
    }
    const browser = findChromium();
    if (!browser) {
        assert.ok(!args.has('--gpu'), 'no Chromium found for --gpu (set PADOK_CHROME)');
        console.log('GPU checks skipped: no Chromium found (set PADOK_CHROME).');
        return 0;
    }
    const server = await startServer();
    try {
        const { port } = server.address();
        const dom = await dumpDom(browser, `http://127.0.0.1:${port}/harness.html`);
        const match = /<pre id="result">([^<]*)<\/pre>/.exec(dom);
        assert.ok(match && match[1] !== 'pending', 'the GPU harness did not report (module failed to load?)');
        const results = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        let passed = 0;
        for (const { name, ok, detail } of results.checks) {
            if (ok) {
                passed++;
                console.log(`OK gpu: ${name}${args.has('--verbose') ? ` ${detail}` : ''}`);
            } else {
                console.error(`FAIL gpu: ${name} ${detail}`);
            }
        }
        for (const error of results.errors) {
            console.error(`GPU error: ${error}`);
        }
        assert.equal(results.errors.length, 0, 'the GPU harness logged errors');
        assert.ok(results.checks.length >= 50, `only ${results.checks.length} GPU checks ran`);
        assert.equal(passed, results.checks.length, 'GPU checks failed');
        return passed;
    } finally {
        server.close();
    }
}

const gpuPassed = await gpuChecks();
console.log(`${checks} cascaded-shadow checks passed${gpuPassed ? ` + ${gpuPassed} on the GPU (SwiftShader)` : ''}.`);
