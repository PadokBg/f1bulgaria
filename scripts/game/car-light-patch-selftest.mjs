/**
 * The car-light patch (carLightPatch.js; ultra U2, U-SHADOW S0 + S7.3 + P0):
 *
 * CPU:
 *   - the patch: its name, one replace at the start of lights_fragment_end,
 *     no sampler, the halo defines only for the player (HALO_MAX 11 desktop,
 *     6 on phones), the direct terms (clear coat and sheen under their
 *     #ifdefs) and the indirect inputs it scales;
 *   - the uniforms: the sun, helmet and view frame shared by reference with
 *     the cockpit, its own culled halo arrays; updateCarLight's clamps and
 *     uHaloOnBody = onboard·(1 − night);
 *   - order: installed after 'dirt' and 'marbles', it is last and composes
 *     with a lights_fragment_end appender (the rivals' back-face carbon);
 *   - rivals (D7): their key is the player's patch without CAR_LIGHT_HALO and
 *     HALO_MAX, one key for every rival on every tier, each car its own
 *     uniform objects; carTunnelK (1 unless lit, NaN-safe, = tunnelOpenness
 *     when lit); updateCarLightFrame computes the same k in place from one
 *     shared CarLightFrame (the player's lap metres and cloud, a rival's sim),
 *     gates a phone's direct light by k, keeps a rival's sun unclouded; 22
 *     cars' updates pass no number to a call, allocate nothing and cost
 *     < 0.05 ms.
 *
 * GPU (headless Chromium/SwiftShader): the patched MeshPhysicalMaterial links
 * with and without clear coat and sheen; at k = 1 with the halo off its
 * pixels are bit-identical to the unpatched material's; uCarSunK scales the
 * direct light only, uCarSunSpec the direct specular only (step 6 r2: the
 * snapshot's sunSpecular), uCarTunnelK the indirect only; after dirt and marbles;
 * two rivals with their own uniforms share one program and each draws its
 * own k.
 *
 *   node scripts/game/car-light-patch-selftest.mjs [--gpu | --no-gpu]
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CAR_LIGHT_PATCH, carTunnelK, createCarLightFrame, createCarLightUniforms, installCarLightPatch, updateCarLight, updateCarLightFrame } from '../../resources/js/game/carLightPatch.js';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { createCockpitLighting } from '../../resources/js/game/cockpitLighting.js';
import { HALO_MAX_FULL, HALO_MAX_LOW } from '../../resources/js/game/haloOccluders.js';
import { applyPatch, hasPatch } from '../../resources/js/game/materialPatch.js';
import { TUNNEL_LIGHT, tunnelOpenness } from '../../resources/js/game/tunnelLight.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

const MONACO = CIRCUITS.monaco.tunnel;
const RIVALS = 21;

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

/**
 * One frame of D5's car light for the player and 21 rivals, as INT wires it
 * (Game #stepShadows / #updateOpponents): the frame's player fields written
 * in place, then updateCarLightFrame per car (rivals with their sim). The
 * sims are plain objects whose lastProgress moves every frame.
 *
 * @param {boolean} leak The control: one object per call
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const cars = Array.from({ length: RIVALS + 1 }, () => createCarLightUniforms());
    const sims = Array.from({ length: RIVALS }, () => ({ lastProgress: 0.25 }));
    const frame = createCarLightFrame();
    frame.lit = true;
    frame.tunnel = MONACO;
    frame.trackLength = 3337;
    const sink = new Float64Array(1);
    const kept = [];
    return (i) => {
        frame.night = (i % 7) * 0.1;
        frame.cloudK = 0.8 + (i % 5) * 0.03;
        frame.distanceM = MONACO.from - 40 + ((i * 1.7) % 440);
        frame.sceneEnv = 0.5;
        frame.sunSpec = 0.05 + (i % 3) * 0.3;
        frame.phone = (i & 1) === 1;
        updateCarLightFrame(cars[0], true, frame);
        for (let c = 0; c < RIVALS; c++) {
            sims[c].lastProgress = (MONACO.from - 40 + ((i * 1.7 + c * 23) % 440)) / 3337;
            updateCarLightFrame(cars[c + 1], false, frame, sims[c]);
        }
        for (let c = 0; c <= RIVALS; c++) {
            sink[0] += cars[c].uCarTunnelK.value;
        }
        if (leak) {
            kept.push({ i });
            if (kept.length > 64) {
                kept.length = 0;
            }
        }
    };
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** Runs the composed onBeforeCompile on a stand-in physical shader. */
function patched(material) {
    const shader = {
        uniforms: {},
        vertexShader: THREE.ShaderLib.physical.vertexShader,
        fragmentShader: THREE.ShaderLib.physical.fragmentShader,
        defines: {},
    };
    material.onBeforeCompile(shader, null);
    return shader;
}

check('the patch: one replace at the start of lights_fragment_end, no sampler; the halo only for the player (11 desktop / 6 phone)', () => {
    const uniforms = createCarLightUniforms();
    const player = installCarLightPatch(new THREE.MeshPhysicalMaterial(), uniforms, { halo: true });
    const phone = installCarLightPatch(new THREE.MeshPhysicalMaterial(), uniforms, { lowPower: true, halo: true });
    const rival = installCarLightPatch(new THREE.MeshStandardMaterial(), createCarLightUniforms(), { halo: false });
    const patch = (material) => material.userData.patches.find((p) => p.name === CAR_LIGHT_PATCH);
    assert.deepEqual(patch(player).defines, { CAR_LIGHT_HALO: '', HALO_MAX: String(HALO_MAX_FULL) });
    assert.deepEqual(patch(phone).defines, { CAR_LIGHT_HALO: '', HALO_MAX: String(HALO_MAX_LOW) });
    assert.deepEqual(patch(rival).defines, {}, 'a rival: cloud parity and the tunnel only');
    const shader = patched(player);
    const fragment = shader.fragmentShader;
    const block = fragment.indexOf('float carSun = uCarSunK;');
    assert.ok(block > 0 && block < fragment.indexOf('#include <lights_fragment_end>'), 'the block runs before the indirect terms are applied');
    assert.ok(fragment.indexOf('#include <lights_fragment_maps>') < block, 'after the IBL is gathered');
    for (const line of ['float carSunSpec = carSun * uCarSunSpec;', 'reflectedLight.directDiffuse *= carSun;', 'reflectedLight.directSpecular *= carSunSpec;',
        'clearcoatSpecularDirect *= carSunSpec;', 'sheenSpecularDirect *= carSunSpec;', 'irradiance = irradiance * uCarTunnelK + uTunnelLight * carOpen;', 'iblIrradiance *= carEnvK;',
        'radiance = radiance * carEnvK', 'clearcoatRadiance = clearcoatRadiance * carEnvK']) {
        assert.ok(fragment.includes(line), `scales: ${line}`);
    }
    // The environment match (step 5 U6): the paint's envMapIntensity boost over the scene's fades out with the sky.
    assert.ok(/float carEnvK = uCarTunnelK;\s*#ifdef USE_ENVMAP\s*carEnvK \*= mix\( 1\.0, min\( uCarSceneEnv \/ max\( envMapIntensity, 1e-4 \), 1\.0 \), carOpen \);\s*#endif/.test(fragment), 'the env match, under USE_ENVMAP');
    assert.equal(shader.uniforms.uCarSceneEnv, uniforms.uCarSceneEnv);
    assert.ok(/#ifdef USE_CLEARCOAT\s+clearcoatSpecularDirect/.test(fragment) && /#ifdef USE_SHEEN\s+sheenSpecularDirect/.test(fragment), 'clear coat and sheen under their #ifdefs');
    assert.ok(!/sampler2D/.test(patch(player).fragmentHead), 'no sampler');
    assert.ok(/cockpitHaloVisibility/.test(fragment) && /#ifdef CAR_LIGHT_HALO/.test(fragment), 'the halo under its define');
    for (const name of ['uCarSunK', 'uCarSunSpec', 'uCarTunnelK', 'uTunnelLight', 'uHaloOnBody', 'uGroupFromView', 'uHaloA', 'uHaloB', 'uHaloC', 'uHaloCount', 'uHelmet',
        'uHelmetRadii', 'uHelmetDir', 'uSunDirGroup', 'uSunShare', 'uSunSpread']) {
        assert.equal(shader.uniforms[name], uniforms[name], `${name} is fed by reference`);
    }
});

check('uniforms: the sun, the helmet and the view frame are the cockpit\'s own objects; the culled halo arrays are the car\'s', () => {
    const lighting = createCockpitLighting();
    const cockpit = lighting.uniforms;
    const car = createCarLightUniforms({ cockpit });
    for (const name of ['uHelmet', 'uHelmetRadii', 'uHelmetDir', 'uSunDirGroup', 'uSunShare', 'uSunSpread', 'uGroupFromView']) {
        assert.equal(car[name], cockpit[name], `${name} shared`);
    }
    for (const name of ['uHaloA', 'uHaloB', 'uHaloC', 'uHaloCount']) {
        assert.notEqual(car[name], cockpit[name], `${name} own (culled for the bodywork)`);
    }
    assert.equal(car.uHaloA.value.length, 4 * HALO_MAX_FULL);
    assert.deepEqual(car.uTunnelLight.value.toArray().map((v) => +v.toFixed(6)), TUNNEL_LIGHT.luminance.map((v) => +v.toFixed(6)));
    const alone = createCarLightUniforms();
    assert.ok(alone.uGroupFromView.value.isMatrix4 && alone.uHelmet.value.isVector4, 'without a cockpit: its own defaults (never onboard)');
    lighting.dispose();
});

check('updateCarLight: uHaloOnBody = onboard·(1 − night), the cloud and tunnel factors clamped to 0..1, non-finite = 1', () => {
    const u = createCarLightUniforms();
    updateCarLight(u, true, 0, 0.62, 1);
    assert.deepEqual([u.uHaloOnBody.value, u.uCarSunK.value, u.uCarTunnelK.value], [1, 0.62, 1]);
    updateCarLight(u, false, 0, 0.62, 1);
    assert.equal(u.uHaloOnBody.value, 0, 'chase: the halo casts into the shadow map instead');
    updateCarLight(u, true, 1, 1.4, -0.2);
    assert.deepEqual([u.uHaloOnBody.value, u.uCarSunK.value, u.uCarTunnelK.value], [0, 1, 0], 'night: no halo on the body; clamps');
    updateCarLight(u, true, 0.5, Number.NaN, Number.POSITIVE_INFINITY);
    assert.deepEqual([u.uHaloOnBody.value, u.uCarSunK.value, u.uCarTunnelK.value], [0.5, 1, 1]);
    // sceneEnv (scene.environmentIntensity): written when finite and ≥ 0, kept otherwise; 1 until fed.
    assert.equal(u.uCarSceneEnv.value, 1);
    updateCarLight(u, false, 0, 1, 0.1, 0.5);
    assert.equal(u.uCarSceneEnv.value, 0.5);
    updateCarLight(u, false, 0, 1, 0.1, Number.NaN);
    updateCarLight(u, false, 0, 1, 0.1, -1);
    updateCarLight(u, false, 0, 1, 0.1);
    assert.equal(u.uCarSceneEnv.value, 0.5);
});

check('order: after dirt and marbles it is last and composes; re-installing replaces it in place; a lights_fragment_end appender keeps working', () => {
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
    applyPatch(paint, { name: 'dirt', replace: [['metalnessmap_fragment', '#include <metalnessmap_fragment>\n diffuseColor.rgb *= 0.9;']] });
    applyPatch(paint, { name: 'marbles', replace: [['lights_physical_fragment', '#include <lights_physical_fragment>\n roughnessFactor *= 1.0;']] });
    const uniforms = createCarLightUniforms();
    installCarLightPatch(paint, uniforms);
    assert.deepEqual(paint.userData.patches.map((p) => p.name), ['dirt', 'marbles', CAR_LIGHT_PATCH]);
    installCarLightPatch(paint, uniforms, { lowPower: true });
    assert.deepEqual(paint.userData.patches.map((p) => p.name), ['dirt', 'marbles', CAR_LIGHT_PATCH], 'by name: replaced, not doubled');
    assert.ok(hasPatch(paint, CAR_LIGHT_PATCH));
    // The rivals' back-face carbon appends after lights_fragment_end; both orders compose.
    const appender = { name: 'backface', replace: [['lights_fragment_end', '#include <lights_fragment_end>\n reflectedLight.indirectDiffuse *= 1.0;']] };
    for (const first of ['car-light', 'backface']) {
        const material = new THREE.MeshPhysicalMaterial();
        if (first === 'backface') applyPatch(material, appender);
        installCarLightPatch(material, createCarLightUniforms(), { halo: false });
        if (first === 'car-light') applyPatch(material, appender);
        const fragment = patched(material).fragmentShader;
        const mine = fragment.indexOf('float carSun = uCarSunK;');
        const end = fragment.indexOf('#include <lights_fragment_end>');
        const theirs = fragment.indexOf('reflectedLight.indirectDiffuse *= 1.0;');
        assert.ok(mine > 0 && mine < end && end < theirs, `${first} first: car-light, the chunk, then the appender`);
    }
    const shader = patched(paint);
    assert.ok(shader.fragmentShader.indexOf('diffuseColor.rgb *= 0.9;') < shader.fragmentShader.indexOf('float carSun = uCarSunK;'));
});

check('rivals (D7): the player patch without CAR_LIGHT_HALO / HALO_MAX, one key for every rival on every tier, each car its own uniforms', () => {
    const paint = () => {
        const material = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
        applyPatch(material, { name: 'dirt', replace: [['metalnessmap_fragment', '#include <metalnessmap_fragment>']] });
        return material;
    };
    const player = installCarLightPatch(paint(), createCarLightUniforms(), { halo: true });
    const rivals = [];
    for (const lowPower of [false, true, false]) {
        const u = createCarLightUniforms({ cockpit: null });
        rivals.push({ u, material: installCarLightPatch(paint(), u, { lowPower, halo: false }) });
    }
    const key = (material) => material.customProgramCacheKey();
    const patchOf = (material) => material.userData.patches.find((p) => p.name === CAR_LIGHT_PATCH);
    assert.equal(new Set(rivals.map((r) => key(r.material))).size, 1, 'one rival program, desktop and phone alike');
    assert.notEqual(key(rivals[0].material), key(player), 'the player keeps its own');
    assert.deepEqual(patchOf(rivals[0].material).defines, {});
    assert.equal(patchOf(rivals[0].material).fragmentHead, patchOf(player).fragmentHead, 'the same declarations; the halo block sits under CAR_LIGHT_HALO');
    assert.deepEqual(patchOf(rivals[0].material).replace, patchOf(player).replace, 'the same body');
    const rivalShader = patched(rivals[0].material);
    const playerShader = patched(player);
    assert.ok(!('CAR_LIGHT_HALO' in rivalShader.defines) && !('HALO_MAX' in rivalShader.defines) && 'CAR_LIGHT_HALO' in playerShader.defines);
    const strip = (defines) => Object.fromEntries(Object.entries(defines).filter(([name]) => name !== 'CAR_LIGHT_HALO' && name !== 'HALO_MAX'));
    assert.deepEqual(rivalShader.defines, strip(playerShader.defines), 'the rival defines = the player defines minus the halo ones');
    assert.equal(rivalShader.fragmentShader, playerShader.fragmentShader, 'the source is the same text; only the defines differ');
    // Each car its own objects: k per car.
    const [a, b] = [patched(rivals[0].material), patched(rivals[2].material)];
    for (const name of ['uCarSunK', 'uCarSunSpec', 'uCarTunnelK', 'uTunnelLight', 'uHaloOnBody']) {
        assert.notEqual(a.uniforms[name], b.uniforms[name], `${name} is per car`);
    }
    updateCarLight(rivals[0].u, false, 0, 1, carTunnelK(MONACO.from + 200, MONACO, true));
    updateCarLight(rivals[2].u, false, 0, 1, carTunnelK(MONACO.from - 200, MONACO, true));
    assert.ok(Math.abs(a.uniforms.uCarTunnelK.value - TUNNEL_LIGHT.kInside) < 1e-12 && b.uniforms.uCarTunnelK.value === 1, "k per car");
    assert.equal(a.uniforms.uHaloOnBody.value, 0, 'a rival never takes the onboard halo');
});

check('carTunnelK: 1 until the switch, tunnelOpenness at the car when lit, NaN-safe', () => {
    const inside = MONACO.from + 0.5 * (MONACO.to - MONACO.from);
    for (const d of [MONACO.from - 300, MONACO.from, MONACO.from + 7, inside, MONACO.to - 3, MONACO.to + 1]) {
        assert.equal(carTunnelK(d, MONACO, false), 1, `unlit at ${d}`);
        assert.equal(carTunnelK(d, MONACO, true), tunnelOpenness(d, MONACO), `lit at ${d}`);
    }
    assert.ok(Math.abs(carTunnelK(inside, MONACO, true) - TUNNEL_LIGHT.kInside) < 1e-12, "kInside deep inside");
    assert.equal(carTunnelK(MONACO.from - 300, MONACO, true), 1, '300 m before the portal: open (the pilot view is unchanged there)');
    assert.equal(carTunnelK(MONACO.from, MONACO, true), 1, 'the ramp lies inside the portals');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined, null]) {
        assert.equal(carTunnelK(bad, MONACO, true), 1, `distance ${bad}`);
    }
    for (const tunnel of [null, undefined, { from: 10, to: 10 }, { from: 20, to: 5 }]) {
        assert.equal(carTunnelK(inside, tunnel, true), 1, `tunnel ${JSON.stringify(tunnel)}`);
    }
    assert.equal(carTunnelK(inside, MONACO, 1), 1, 'only a true switch lights it');
    let previous = 1;
    for (let d = MONACO.from; d <= MONACO.from + TUNNEL_LIGHT.rampM + 1; d += 0.5) {
        const k = carTunnelK(d, MONACO, true);
        assert.ok(k <= previous + 1e-15 && k >= TUNNEL_LIGHT.kInside - 1e-15, `monotone into the bore at ${d}`);
        previous = k;
    }
});

check('updateCarLightFrame: k from each car\'s own lap metres (= carTunnelK); the cloud on the player only; a phone gates the direct light by k too (its bore casts no shadow); unlit or unknown = open', () => {
    const u = createCarLightUniforms();
    const frame = createCarLightFrame();
    assert.deepEqual([frame.lit, frame.phone, frame.tunnel], [false, false, null], 'a new frame is unlit');
    assert.equal(frame.flood, 1, 'and gets the direct light as it is: Game raises it on the night circuits only');
    frame.tunnel = MONACO;
    frame.trackLength = 3337;
    frame.cloudK = 0.8;
    frame.night = 0;
    frame.sceneEnv = 0.5;
    const sim = { lastProgress: 0 };
    for (const lit of [false, true]) {
        frame.lit = lit;
        for (let d = MONACO.from - 30; d <= MONACO.to + 30; d += 0.37) {
            frame.distanceM = d;
            updateCarLightFrame(u, false, frame);
            assert.ok(Math.abs(u.uCarTunnelK.value - carTunnelK(d, MONACO, lit)) < 1e-12, `player at ${d.toFixed(2)} (lit ${lit})`);
            sim.lastProgress = d / 3337;
            updateCarLightFrame(u, false, frame, sim);
            assert.ok(Math.abs(u.uCarTunnelK.value - carTunnelK(sim.lastProgress * 3337, MONACO, lit)) < 1e-12, `rival at ${d.toFixed(2)} (lit ${lit})`);
        }
    }
    frame.lit = true;
    frame.distanceM = MONACO.from + 180;
    updateCarLightFrame(u, false, frame);
    assert.ok(Math.abs(u.uCarTunnelK.value - TUNNEL_LIGHT.kInside) < 1e-12 && u.uCarSunK.value === 0.8 && u.uCarSceneEnv.value === 0.5, 'desktop: the shadow map shades the sun');
    frame.phone = true;
    updateCarLightFrame(u, false, frame);
    assert.ok(Math.abs(u.uCarSunK.value - 0.8 * TUNNEL_LIGHT.kInside) < 1e-12, 'phone: the sun goes with k');
    sim.lastProgress = (MONACO.from + 180) / 3337;
    updateCarLightFrame(u, true, frame, sim);
    assert.ok(Math.abs(u.uCarSunK.value - TUNNEL_LIGHT.kInside) < 1e-12, 'a rival: no cloud, the phone gate only');
    frame.phone = false;
    updateCarLightFrame(u, false, frame, sim);
    assert.equal(u.uCarSunK.value, 1, 'a rival on desktop: its sun as before the patch');
    frame.flood = 1.6;
    updateCarLightFrame(u, false, frame, sim);
    assert.equal(u.uCarSunK.value, 1.6, 'a night circuit: the floodlight on a rival');
    updateCarLightFrame(u, true, frame);
    assert.ok(Math.abs(u.uCarSunK.value - 0.8 * 1.6) < 1e-12, 'and on the player');
    frame.flood = 1;
    frame.lit = false;
    updateCarLightFrame(u, true, frame);
    assert.deepEqual([u.uCarTunnelK.value, u.uCarSunK.value, u.uHaloOnBody.value], [1, 0.8, 1], 'unlit: open, the halo onboard');
    frame.lit = true;
    frame.phone = true;
    frame.distanceM = Number.NaN;
    updateCarLightFrame(u, false, frame);
    assert.deepEqual([u.uCarTunnelK.value, u.uCarSunK.value], [1, 0.8], 'unknown position: open');
    frame.distanceM = MONACO.from + 180;
    frame.tunnel = null;
    updateCarLightFrame(u, false, frame);
    assert.equal(u.uCarTunnelK.value, 1, 'no tunnel');
    frame.tunnel = MONACO;
    for (const [cloudK, expected] of [[Number.NaN, 1], [-0.2, 1], [1.4, 1], [0.3, 0.3]]) {
        frame.cloudK = cloudK;
        frame.lit = false;
        updateCarLightFrame(u, false, frame);
        assert.equal(u.uCarSunK.value, expected, `cloud ${cloudK}`);
    }
    frame.night = 0.25;
    updateCarLightFrame(u, true, frame);
    assert.equal(u.uHaloOnBody.value, 0.75, 'uHaloOnBody = onboard·(1 − night)');
    frame.sceneEnv = Number.NaN;
    updateCarLightFrame(u, false, frame);
    assert.equal(u.uCarSceneEnv.value, 0.5, 'a non-finite scene intensity keeps the last one');
    // Step 6 r2: the snapshot's sunSpecular reaches the player and every rival (a rival's own uniforms).
    const rivals = Array.from({ length: 3 }, () => createCarLightUniforms());
    assert.ok(rivals.every((r) => r.uCarSunSpec.value === 1) && createCarLightUniforms().uCarSunSpec !== u.uCarSunSpec, '1 until fed; each car its own uniform');
    for (const sunSpec of [0.05, 0.4, 1]) {
        frame.sunSpec = sunSpec;
        updateCarLightFrame(u, true, frame);
        rivals.forEach((r, n) => updateCarLightFrame(r, false, frame, { lastProgress: 0.1 * n }));
        assert.ok(u.uCarSunSpec.value === sunSpec && rivals.every((r) => r.uCarSunSpec.value === sunSpec), `sunSpecular ${sunSpec}: the player and every rival`);
    }
});

check(`22 cars (the player + ${RIVALS} rivals) per frame: allocation-free and well under 0.05 ms`, () => {
    const frame = probeFrame(false);
    for (let i = 0; i < 20000; i++) {
        frame(i);
    }
    const runs = 20000;
    const start = process.hrtime.bigint();
    for (let i = 0; i < runs; i++) {
        frame(i);
    }
    const ms = Number(process.hrtime.bigint() - start) / 1e6 / runs;
    assert.ok(ms < 0.05, `${ms.toFixed(4)} ms per frame`);
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 1 });
    const leak = probeAllocations(self, 'leak');
    console.log(`   ${(ms * 1000).toFixed(2)} µs per frame; allocation probe: ${clean.toFixed(2)} B/frame clean, ${leak.toFixed(1)} B/frame leak control`);
    assert.ok(leak > 8, 'the control must allocate (else the probe proves nothing)');
    assert.ok(clean < 1, `${clean} B per frame`);
});

const GPU_MODULE = `
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { record, finish, fail } from '/padok-harness.js';
import { CAR_LIGHT_PATCH, createCarLightUniforms, installCarLightPatch } from '/game/carLightPatch.js';
import { applyPatch } from '/game/materialPatch.js';

try {
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(32, 32, false);
    renderer.toneMapping = THREE.NoToneMapping;
    const runnable = (material) => {
        const program = renderer.properties.get(material).currentProgram;
        return Boolean(program) && program.diagnostics?.runnable !== false;
    };
    const size = 24;
    const target = new THREE.WebGLRenderTarget(size, size, { type: THREE.FloatType });
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    camera.position.set(0, 0.4, 2.2);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const geometry = new THREE.SphereGeometry(0.8, 48, 24);
    const shoot = (material, { direct = true, indirect = true } = {}) => {
        const scene = new THREE.Scene();
        if (indirect) scene.environment = environment;
        if (direct) {
            const light = new THREE.DirectionalLight(0xffffff, 2.5);
            light.position.set(1, 2, 1.5);
            scene.add(light);
        }
        scene.add(new THREE.Mesh(geometry, material));
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 1);
        renderer.clear();
        renderer.render(scene, camera);
        const pixels = new Float32Array(size * size * 4);
        renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
        renderer.setRenderTarget(null);
        return pixels;
    };
    const maxDiff = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
    const ratio = (a, b) => {
        let sum = 0;
        let n = 0;
        for (let i = 0; i < a.length; i += 4) {
            const lit = b[i] + b[i + 1] + b[i + 2];
            if (lit > 0.05) {
                sum += (a[i] + a[i + 1] + a[i + 2]) / lit;
                n++;
            }
        }
        return sum / Math.max(n, 1);
    };
    for (const [label, options] of [['plain', {}], ['clear coat + sheen', { clearcoat: 1, clearcoatRoughness: 0.1, sheen: 0.5, sheenColor: new THREE.Color(0.5, 0.5, 0.5) }]]) {
        for (const lowPower of [false, true]) {
            const tag = label + (lowPower ? ' (phone, 6 pieces)' : '');
            const base = new THREE.MeshPhysicalMaterial({ color: 0xb02020, roughness: 0.35, metalness: 0.1, ...options });
            const patched = base.clone();
            const uniforms = createCarLightUniforms();
            installCarLightPatch(patched, uniforms, { halo: true, lowPower });
            const plainPixels = shoot(base);
            const patchedPixels = shoot(patched);
            record(tag + ': k = 1 and the halo off draw bit-identical pixels', maxDiff(plainPixels, patchedPixels) === 0, 'max ' + maxDiff(plainPixels, patchedPixels));
            record(tag + ': the patched program links', runnable(patched));
            if (lowPower) continue;
            uniforms.uCarSunK.value = 0.62;
            const directBase = shoot(base, { indirect: false });
            const directDim = shoot(patched, { indirect: false });
            record(tag + ': uCarSunK scales the direct light', Math.abs(ratio(directDim, directBase) - 0.62) < 2e-3, ratio(directDim, directBase).toFixed(4));
            const indirectBase = shoot(base, { direct: false });
            const indirectSun = shoot(patched, { direct: false });
            record(tag + ': and leaves the indirect alone', maxDiff(indirectBase, indirectSun) === 0);
            uniforms.uCarSunK.value = 1;
            // Step 6 r2: uCarSunSpec (the snapshot's sunSpecular) scales the sun's specular lobes only.
            uniforms.uCarSunSpec.value = 0;
            const noSpec = ratio(shoot(patched, { indirect: false }), directBase);
            record(tag + ': uCarSunSpec 0 keeps the direct diffuse, drops the specular', noSpec > 0.2 && noSpec < 0.999, noSpec.toFixed(4));
            record(tag + ': uCarSunSpec leaves the indirect alone', maxDiff(shoot(patched, { direct: false }), indirectBase) === 0);
            const black = new THREE.MeshPhysicalMaterial({ color: 0x000000, roughness: 0.35, metalness: 0, ...options });
            const blackPatched = black.clone();
            const blackUniforms = createCarLightUniforms();
            installCarLightPatch(blackPatched, blackUniforms, { halo: true });
            blackUniforms.uCarSunSpec.value = 0.3;
            const specOnly = ratio(shoot(blackPatched, { indirect: false }), shoot(black, { indirect: false }));
            record(tag + ': a black albedo (specular only) scales by uCarSunSpec', Math.abs(specOnly - 0.3) < 2e-3, specOnly.toFixed(4));
            uniforms.uCarSunSpec.value = 1;
            uniforms.uCarTunnelK.value = 0.25;
            uniforms.uTunnelLight.value.setRGB(0, 0, 0);
            const tunnel = shoot(patched, { direct: false });
            record(tag + ': uCarTunnelK scales the IBL (lamps off)', Math.abs(ratio(tunnel, indirectBase) - 0.25) < 2e-3, ratio(tunnel, indirectBase).toFixed(4));
            record(tag + ': and leaves the direct light alone', maxDiff(shoot(patched, { indirect: false }), directBase) === 0);
            // With no sky and no sun, only the lamps' (1 − k) share lights the car.
            const dark = shoot(patched, { direct: false, indirect: false });
            uniforms.uTunnelLight.value.setRGB(0.5, 0.5, 0.5);
            const lamps = shoot(patched, { direct: false, indirect: false });
            const sum = (pixels) => pixels.reduce((total, v, i) => total + (i % 4 === 3 ? 0 : v), 0);
            record(tag + ': the lamps light a car deep in the tunnel', sum(dark) === 0 && sum(lamps) > 0.5, sum(lamps).toFixed(3));
        }
    }
    const rival = new THREE.MeshStandardMaterial({ color: 0x2040b0 });
    const rivalPatched = rival.clone();
    installCarLightPatch(rivalPatched, createCarLightUniforms(), { halo: false });
    record('a rival (MeshStandardMaterial, no halo): bit-identical at k = 1 and links', maxDiff(shoot(rival), shoot(rivalPatched)) === 0 && runnable(rivalPatched));
    // The environment match: an explicit envMap at 0.85 (the paint) in a scene at 0.5. At k = 1 nothing changes;
    // deep inside (k 0.1) the IBL is k · mix(1, 0.5 / 0.85, 1 − k) of the open sky; a scene brighter than the paint never raises it.
    {
        const paintEnv = (k, sceneEnv) => {
            const plainPaint = new THREE.MeshPhysicalMaterial({ color: 0xb02020, roughness: 0.4, clearcoat: 1, envMap: environment, envMapIntensity: 0.85 });
            const lit = plainPaint.clone();
            const u = createCarLightUniforms({ cockpit: null });
            installCarLightPatch(lit, u, { halo: false });
            u.uTunnelLight.value.setRGB(0, 0, 0);
            u.uCarTunnelK.value = k;
            u.uCarSceneEnv.value = sceneEnv;
            return { base: shoot(plainPaint, { direct: false }), lit: shoot(lit, { direct: false }) };
        };
        const open = paintEnv(1, 0.5);
        record('env match: at k = 1 the paint draws bit-identical pixels whatever the scene env', maxDiff(open.base, open.lit) === 0);
        const deep = paintEnv(0.1, 0.5);
        const want = 0.1 * (1 + (0.5 / 0.85 - 1) * 0.9);
        record('env match: deep inside the IBL is k · mix(1, scene / paint, 1 − k)', Math.abs(ratio(deep.lit, deep.base) - want) < 2e-3, ratio(deep.lit, deep.base).toFixed(4) + ' vs ' + want.toFixed(4));
        const bright = paintEnv(0.1, 2);
        record('env match: a scene brighter than the paint never raises it (k only)', Math.abs(ratio(bright.lit, bright.base) - 0.1) < 2e-3, ratio(bright.lit, bright.base).toFixed(4));
    }
    // D7: two rivals, each with its own uniforms, one program between them; each draws its own k.
    const rivalA = new THREE.MeshPhysicalMaterial({ color: 0x2040b0, roughness: 0.4, clearcoat: 1 });
    const rivalB = rivalA.clone();
    const uA = createCarLightUniforms({ cockpit: null });
    const uB = createCarLightUniforms({ cockpit: null });
    installCarLightPatch(rivalA, uA, { halo: false });
    installCarLightPatch(rivalB, uB, { halo: false, lowPower: true });
    uA.uCarTunnelK.value = 0.25;
    uA.uTunnelLight.value.setRGB(0, 0, 0);
    const rivalPlain = new THREE.MeshPhysicalMaterial({ color: 0x2040b0, roughness: 0.4, clearcoat: 1 });
    const programsBefore = renderer.info.programs.length;
    const darkA = shoot(rivalA, { direct: false });
    const programsA = renderer.info.programs.length;
    const openB = shoot(rivalB, { direct: false });
    record('two rivals (own uniforms, desktop and phone options) share one program', renderer.info.programs.length === programsA && programsA <= programsBefore + 1
        && renderer.properties.get(rivalA).currentProgram === renderer.properties.get(rivalB).currentProgram, programsBefore + ' -> ' + renderer.info.programs.length);
    const plainIndirect = shoot(rivalPlain, { direct: false });
    record('rival A at k = 0.25 draws a quarter of the sky, rival B at k = 1 draws it unchanged', Math.abs(ratio(darkA, plainIndirect) - 0.25) < 2e-3 && maxDiff(openB, plainIndirect) === 0,
        ratio(darkA, plainIndirect).toFixed(4) + ' / ' + maxDiff(openB, plainIndirect));
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
    applyPatch(paint, { name: 'dirt', replace: [['metalnessmap_fragment', '#include <metalnessmap_fragment>\\n diffuseColor.rgb *= 0.9;']] });
    applyPatch(paint, { name: 'marbles', replace: [['lights_physical_fragment', '#include <lights_physical_fragment>']] });
    installCarLightPatch(paint, createCarLightUniforms(), { halo: true });
    shoot(paint);
    const program = renderer.properties.get(paint).currentProgram;
    const fragment = program ? renderer.getContext().getShaderSource(program.fragmentShader) : '';
    const at = (text) => fragment.indexOf(text);
    record('after dirt and marbles: links, and the compiled program runs them in order', paint.userData.patches.map((p) => p.name).join(',') === 'dirt,marbles,' + CAR_LIGHT_PATCH
        && runnable(paint) && at('diffuseColor.rgb *= 0.9') > 0 && at('float carSun = uCarSunK') > at('diffuseColor.rgb *= 0.9')
        && at('float carSun = uCarSunK') < at('RE_IndirectDiffuse( irradiance'));
    pmrem.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'car-light patch', module: GPU_MODULE, minChecks: 23 });
console.log(`\nCar-light patch: ${checks} checks passed${gpu.skipped ? '' : ` + ${gpu.passed} GPU checks (SwiftShader)`}.`);
