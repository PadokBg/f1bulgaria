/**
 * Регресия: кръпките на настилките (surfaceShader.js) трябва да минават
 * през materialPatch за ВСЕКИ клас материал, който играта им подава — и на
 * десктоп, и на телефон. Теренът на телефон е MeshLambertMaterial
 * (terrain.js), който няма <roughnessmap_fragment>; подмяна на липсващ
 * chunk гърми в onBeforeCompile, т.е. вътре в renderer.render, и чупи
 * кадъра на всеки телефон (болидът не се рисува). Пада с код 1.
 *
 * Also pins the U-ROAD contracts that need no GPU:
 *   - every kind × class × surface tier (R rescue, P phone, B/H/U desktop)
 *     compiles, and rescue carries none of the new constructs (grid loop,
 *     motion gradients, specular AA);
 *   - per kind × tier texture-fetch budgets (phone asphalt no more than
 *     before; S2/S3 add none) and the 14-sampler cap per world material;
 *   - phones without FEATURE_GAME_VISUALS_V2 keep today's fetches (no
 *     asphalt map, run-off unpatched), rescue keeps the run-off unpatched;
 *   - no tier label in the GLSL, and setTier reports a change only when a
 *     program's GLSL changed (H ↔ U: none);
 *   - grid boxes painted exactly at race.js gridSlot() (≤ 0.05 m) on every
 *     start straight, and the shader's ±1 candidate pick always finds them;
 *   - cloud shadows read coverage (alpha) and the CPU mirror matches the
 *     sampling maths; tunnel openness is inert until switched on, and the
 *     walls share the road's direct-light gate;
 *   - near-track phase 3 (FEATURE_GAME_VISUALS_V2): every kind × tier links
 *     with the flag, B stays ≤ 14 fetches and P ≤ today's (ALU only), R's
 *     programs are byte-identical with and without the flag, the phase-3
 *     GLSL and the desktop bakes arrive in the lazy trackWear.js chunk
 *     (today's programs until then, one re-patch when `ready` resolves),
 *     clouds sit under atmosphere's sheet, the K1 kerb is never flat-shaded
 *     (step 6: its own normals, so R's and every tier's kerb program agree);
 *   - the player paint's patch chain (living cockpit WEAR, ultra plan M14;
 *     car wave 4): on the real „Падок P26" player rig, desktop and phone, the
 *     P26 paint carries dirt, then marbles, then car-light, and the final
 *     fragment runs them in that order; tyre-wear sits on the descriptor's
 *     front tyre only, car-light on both tyres; rivals as Game builds them
 *     carry carEffects' dirt on desktop (none on phones) and never marbles,
 *     tyre-wear or car-light: a P26 rival raced through raceWear stays
 *     without them, although createWearPatches itself would take it (the
 *     guard is raceWear's).
 *
 *   node scripts/game/shader-patch-selftest.mjs [public/game-tracks/monza.json]
 *
 * Без WebGL: кръпката се пуска върху текста от THREE.ShaderLib точно както
 * WebGLRenderer.getProgram вика material.onBeforeCompile(parameters), после
 * include-овете се резолвват като в WebGLProgram.resolveIncludes.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { RACE_OPPONENTS, gridSlot } from '../../resources/js/game/race.js';
import {
    GRID_BOX,
    GRID_SLOTS,
    PHONE_VISUALS_V2_DEFAULT,
    SURFACE_KINDS,
    TUNNEL_PATCH_NAME,
    applySurfaceShaders,
    applyTunnelOpenness,
    asphaltMapsFor,
    gridLayoutFor,
    loadSurfacePhase3,
    surfacePatched,
    surfaceTierFor,
} from '../../resources/js/game/surfaceShader.js';
import { TUNNEL_LIGHT, tunnelOpenness } from '../../resources/js/game/tunnelLight.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { attachCarTemplate, buildCar, buildOpponentRigFromTemplate } from '../../resources/js/game/car.js';
import { createCarEffects } from '../../resources/js/game/carEffects.js';
import { CAR_LIGHT_PATCH, createCarLightUniforms, installCarLightPatch } from '../../resources/js/game/carLightPatch.js';
import { PAINT_PATCH } from '../../resources/js/game/carPaint.js';
import { MARBLES_PATCH, TYRE_WEAR_PATCH, createWearPatches } from '../../resources/js/game/carWearPatches.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { ParticleEffects } from '../../resources/js/game/particles.js';
import { createRaceWear } from '../../resources/js/game/raceWear.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

const trackFile = process.argv[2] ?? 'public/game-tracks/monza.json';

/** @param {string} fileOrSlug */
function loadTrack(fileOrSlug) {
    const file = fileOrSlug.endsWith('.json') ? fileOrSlug : `public/game-tracks/${fileOrSlug}.json`;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const circuit = circuitFor(data.slug);

    return { circuit, track: prepareTrack(data, circuit) };
}

/** Същата таблица като WebGLPrograms.shaderIDs за класовете, които играта ползва за настилки. */
const SHADER_IDS = {
    MeshStandardMaterial: 'physical',
    MeshPhysicalMaterial: 'physical',
    MeshLambertMaterial: 'lambert',
};

/** Класовете, с които mesh.js / terrain.js създават настилки (Lambert = терен на телефон). */
const MATERIAL_FACTORIES = [
    () => new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 1 }),
    () => new THREE.MeshLambertMaterial({ vertexColors: true, dithering: true }),
];

const includePattern = /^[ \t]*#include +<([\w\d./]+)>/gm;

/**
 * Копие на WebGLProgram.resolveIncludes: непознат include е грешка при
 * компилация в three.
 *
 * @param {string} source
 * @returns {string}
 */
function resolveIncludes(source) {
    return source.replace(includePattern, (match, name) => {
        const chunk = THREE.ShaderChunk[name];
        if (chunk === undefined) {
            throw new Error(`непознат #include <${name}>`);
        }

        return resolveIncludes(chunk);
    });
}

/**
 * Символи от шейдъра на three, които кръпката ползва наготово. Ако кръпката
 * ги споменава, резолвнатият фрагмент трябва да ги декларира.
 */
const BORROWED_FRAGMENT_SYMBOLS = [
    ['vViewPosition', /varying\s+vec3\s+vViewPosition/],
    ['nonPerturbedNormal', /vec3\s+nonPerturbedNormal\s*=/],
    ['roughnessFactor', /float\s+roughnessFactor\s*=/],
    ['reflectedLight', /ReflectedLight\s+reflectedLight\s*=/],
    ['diffuseColor', /vec4\s+diffuseColor\s*=/],
    ['tbn', /mat3\s+tbn\s*=/],
    ['iblIrradiance', /vec3\s+iblIrradiance\s*=/],
    ['radiance', /vec3\s+radiance\s*=/],
];

let failures = 0;
let checked = 0;
let passed = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    try {
        fn();
        passed++;
    } catch (error) {
        failures++;
        console.error(`СЕЛФТЕСТ: ${name}: ${error.message}`);
    }
}

/**
 * Runs the patch like WebGLRenderer.getProgram does.
 *
 * @param {THREE.Material} material
 * @returns {{vertexShader: string, fragmentShader: string}}
 */
function compile(material) {
    const shaderId = SHADER_IDS[material.type];
    const parameters = {
        vertexShader: THREE.ShaderLib[shaderId].vertexShader,
        fragmentShader: THREE.ShaderLib[shaderId].fragmentShader,
        uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib[shaderId].uniforms),
        defines: {},
    };
    material.onBeforeCompile(parameters, null);

    return parameters;
}

// ── 0. Phase 3 arrives in a lazy chunk (trackWear.js) ──
// Only a Game wired to wait for `ready` asks for it (options.phase3, hand-off
// rows G2/G3). Until the chunk lands the flag changes nothing: the programs
// are today's. Then `ready` re-patches into the phase-3 programs and bakes
// (Game joins it to its ready, before the warm-up). Everything after this
// block runs with the chunk in, so the flag's programs are built
// synchronously (and, with no Worker in Node, so are the bakes).
{
    const { circuit, track } = loadTrack('monaco');
    const flaggedMaterials = {};
    const plainMaterials = {};
    for (const kind of SURFACE_KINDS) {
        flaggedMaterials[kind] = new THREE.MeshStandardMaterial();
        plainMaterials[kind] = new THREE.MeshStandardMaterial();
    }
    const flagged = applySurfaceShaders(flaggedMaterials, track, circuit, { tier: 'H', visualsV2: true, phase3: true, cloudStrength: 0.5 });
    const plain = applySurfaceShaders(plainMaterials, track, circuit, { tier: 'H', cloudStrength: 0.5 });
    const before = compile(flaggedMaterials.asphalt).fragmentShader;
    const version = flaggedMaterials.asphalt.version;
    check('phase 3: before its lazy chunk lands, the flag compiles exactly today\'s programs', () => {
        for (const kind of SURFACE_KINDS) {
            assert.equal(compile(flaggedMaterials[kind]).fragmentShader, compile(plainMaterials[kind]).fragmentShader, kind);
        }
        assert.equal(flagged.uniforms.tWear, undefined, 'no phase-3 uniforms or bakes yet');
        assert.equal(flagged.uniforms.tProfile.value.image.height, 1, 'the one-row profile');
    });
    await flagged.ready;
    check('phase 3: `ready` re-patches into the phase-3 programs and bakes', () => {
        const after = compile(flaggedMaterials.asphalt).fragmentShader;
        assert.notEqual(after, before);
        assert.match(after, /texture2D\(tWear/);
        assert.ok(flaggedMaterials.asphalt.version > version, 'needsUpdate: the program relinks');
        assert.ok(flagged.uniforms.tWear.value?.image.width > 1000, 'the S1 atlas');
        assert.equal(flagged.uniforms.tProfile.value.image.height, 2, 'the two-row profile (W3)');
        assert.equal(compile(plainMaterials.asphalt).fragmentShader, before, 'no flag: today\'s program');
    });
    const { SUN_DECK_ALPHA, sunDeckFactor, wetEnvFactor } = await import('../../resources/js/game/trackWear.js');
    check('phase 3: in the rain the wet road and kerb see the sun spread over the cloud deck (U-ATMOS sunSpecular, sunDeckFactor): no clipped sun disc on a mirror puddle; dry, night, the other kinds and the flag-off programs untouched', () => {
        const line = 'reflectedLight.directSpecular *= uSunSpecular * (sSa * sSa) / (sSw * sSw);';
        for (const kind of SURFACE_KINDS) {
            const fragment = compile(flaggedMaterials[kind]).fragmentShader;
            const wet2 = kind === 'asphalt' || kind === 'runoff' || kind === 'kerb';
            assert.equal(fragment.includes(line), wet2, `${kind}: the sun in the rain`);
            assert.equal(fragment.includes('uniform float uSunSpecular;'), wet2, `${kind}: its uniform`);
            if (wet2) {
                // After the direct sum, before the indirect (environment) light;
                // a share of 1 skips it (dry and night frames stay as they were).
                const at = fragment.indexOf(line);
                assert.ok(fragment.lastIndexOf('#include <lights_fragment_begin>', at) !== -1, `${kind}: after lights_fragment_begin`);
                assert.ok(fragment.indexOf('#include <lights_fragment_maps>') > at || !fragment.includes('#include <lights_fragment_maps>'), `${kind}: before the environment's light`);
                assert.ok(fragment.lastIndexOf('if (uSunSpecular < 1.0) {', at) > fragment.lastIndexOf('#include <lights_fragment_begin>', at), `${kind}: skipped at a share of 1`);
                assert.ok(fragment.includes(`float sSw = sSa + ${SUN_DECK_ALPHA.toFixed(1)} * (1.0 - uSunSpecular);`), `${kind}: the deck's width`);
            }
            assert.ok(!compile(plainMaterials[kind]).fragmentShader.includes('uSunSpecular'), `${kind}: no flag, no change`);
        }
        assert.equal(flagged.uniforms.uSunSpecular.value, 1, 'dry until the snapshot says otherwise');
        flagged.setLighting({ hemiSky: new THREE.Color(0.3, 0.3, 0.3), hemiGround: new THREE.Color(0.2, 0.2, 0.2), sunColor: new THREE.Color(1, 1, 1), sunScale: 0.2, sunSpecular: 0.05, night: false });
        assert.equal(flagged.uniforms.uSunSpecular.value, 0.05, 'U-ATMOS\'s snapshot in the rain');
        flagged.setLighting({ hemiSky: new THREE.Color(0.3, 0.3, 0.3), hemiGround: new THREE.Color(0.2, 0.2, 0.2), hemiIntensity: 1, sunColor: new THREE.Color(1, 1, 1), sunIntensity: 2, night: false });
        assert.equal(flagged.uniforms.uSunSpecular.value, 1, 'the scene-light form has no share: the whole lobe');
        // The model: three's GGX peak for a mirror lobe (H = N) is 1 / (π α²).
        // The Q18 case (phone, Spa in full rain, chase camera ~15° over the
        // road, sun 0.2 × 2.3, water Fresnel ~0.2 at that grazing angle) put
        // a share-only 5 % puddle at ~185 on screen: a clipped disc.
        const peak = (roughness) => {
            const alpha = Math.max(roughness, 0.0525) ** 2;
            return (0.2 * 2.3 * 0.2) / (Math.PI * alpha * alpha * 4 * Math.sin((15 * Math.PI) / 180));
        };
        const glint = (roughness, share) => peak(roughness) * sunDeckFactor(Math.max(roughness, 0.0525), share);
        assert.ok(peak(0.0525) * 0.05 > 100, `control: a plain 5 % share still clips the puddle (${(peak(0.0525) * 0.05).toFixed(0)})`);
        for (const roughness of [0.0525, 0.08, 0.12, 0.35, 0.65]) {
            assert.ok(glint(roughness, 0.05) < 0.25, `full rain, roughness ${roughness}: the sun's glint ${glint(roughness, 0.05).toFixed(3)} stays under the picture's mid-grey`);
            assert.equal(sunDeckFactor(roughness, 1), 1, `dry, roughness ${roughness}: the whole lobe`);
        }
        // Easing out of the rain the factor rises without a step.
        let last = 0;
        for (let share = 0.05; share <= 1 + 1e-9; share += 0.05) {
            const factor = sunDeckFactor(0.12, Math.min(share, 1));
            assert.ok(factor >= last, `monotonic at a share of ${share.toFixed(2)}`);
            last = factor;
        }
    });
    check('phase 3: the wet film mirrors the sky drawn (uWetEnv × the env radiance, before the occluders mix in): 1 dry and at night, backgroundIntensity ÷ envIntensity in full rain (the rain lowers the world\'s IBL to 0.22, the sky to 0.45: the road read dry)', () => {
        for (const kind of SURFACE_KINDS) {
            const fragment = compile(flaggedMaterials[kind]).fragmentShader;
            const wet2 = kind === 'asphalt' || kind === 'runoff' || kind === 'kerb';
            assert.equal(fragment.includes('radiance *= uWetEnv;'), wet2, `${kind}: the film's sky`);
            assert.equal(fragment.includes('uniform float uWetEnv;'), wet2, `${kind}: its uniform`);
            if (wet2) {
                const at = fragment.indexOf('radiance *= uWetEnv;');
                assert.ok(fragment.lastIndexOf('#include <lights_fragment_maps>', at) !== -1 || fragment.lastIndexOf('radiance += getIBLRadiance', at) !== -1, `${kind}: after the environment's radiance`);
                const occluder = fragment.indexOf('radiance = mix(radiance, uOccColor');
                assert.ok(occluder === -1 || occluder > at, `${kind}: before the occluders (their radiance is the frame's)`);
            }
            assert.ok(!compile(plainMaterials[kind]).fragmentShader.includes('uWetEnv'), `${kind}: no flag, no change`);
        }
        assert.equal(wetEnvFactor({ envIntensity: 0.5, backgroundIntensity: 1, wet: 0, night: false }), 1, 'dry');
        assert.ok(Math.abs(wetEnvFactor({ envIntensity: 0.22, backgroundIntensity: 0.45, wet: 1, night: false }) - 0.45 / 0.22) < 1e-12, 'full rain: the sky drawn');
        assert.equal(wetEnvFactor({ envIntensity: 0.25, backgroundIntensity: 1, wet: 1, night: true }), 1, 'night: its own environment');
        assert.ok(Math.abs(wetEnvFactor({ envIntensity: 0.36, backgroundIntensity: 0.725, wet: 0.5, night: false }) - (1 + (0.725 / 0.36 - 1) * 0.5)) < 1e-12, 'mid-ease');
        // Game computes it inline (a returned double would box per frame): the same formula, its excess
        // faded with the followed car's eased tunnel state (step 6 r2: no sky is drawn over a bore).
        const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8').replace(/\s+/g, ' ');
        assert.ok(game.includes('this.surfaceLighting.wetEnv = snap.night || !(snap.wet > 0) ? 1 : 1 + (snap.backgroundIntensity / snap.envIntensity - 1) * Math.min(snap.wet, 1) * (1 - this.cockpitTunnel);'), 'Game.js: wetEnvFactor inline, faded in a tunnel');
        assert.equal(flagged.uniforms.uWetEnv.value, 1, 'dry until the snapshot says otherwise');
        flagged.setLighting({ hemiSky: new THREE.Color(0.3, 0.3, 0.3), hemiGround: new THREE.Color(0.2, 0.2, 0.2), sunColor: new THREE.Color(1, 1, 1), sunScale: 0.2, sunSpecular: 0.05, wetEnv: 2.05, night: false });
        assert.equal(flagged.uniforms.uWetEnv.value, 2.05);
        flagged.setLighting({ hemiSky: new THREE.Color(0.3, 0.3, 0.3), hemiGround: new THREE.Color(0.2, 0.2, 0.2), hemiIntensity: 1, sunColor: new THREE.Color(1, 1, 1), sunIntensity: 2, night: false });
        assert.equal(flagged.uniforms.uWetEnv.value, 1, 'the scene-light form: no film sky');
    });
    flagged.dispose();
    plain.dispose();
}
assert.ok((await loadSurfacePhase3()) !== null, 'the phase-3 chunk loads');

// The flag alone (today's unwired Game passes visualsV2 and nothing more):
// even with the chunk in memory, no phase-3 program, uniform or bake.
{
    const { circuit, track } = loadTrack('monaco');
    const flaggedMaterials = {};
    const plainMaterials = {};
    for (const kind of SURFACE_KINDS) {
        flaggedMaterials[kind] = new THREE.MeshStandardMaterial();
        plainMaterials[kind] = new THREE.MeshStandardMaterial();
    }
    const flagged = applySurfaceShaders(flaggedMaterials, track, circuit, { tier: 'H', visualsV2: true, cloudStrength: 0.5 });
    const plain = applySurfaceShaders(plainMaterials, track, circuit, { tier: 'H', visualsV2: true, phase3: false, cloudStrength: 0.5 });
    await flagged.ready;
    check('phase 3: the flag without options.phase3 (an unwired Game) stays on today\'s programs and bakes nothing', () => {
        for (const kind of SURFACE_KINDS) {
            const fragment = compile(flaggedMaterials[kind]).fragmentShader;
            assert.equal(fragment, compile(plainMaterials[kind]).fragmentShader, kind);
            assert.ok(!/tWear|tMicro|uOccColor/.test(fragment), `${kind}: no phase-3 GLSL`);
        }
        assert.equal(flagged.uniforms.tWear, undefined, 'no phase-3 uniforms');
        assert.equal(flagged.uniforms.tProfile.value.image.height, 1, 'the one-row profile');
    });
    flagged.dispose();
    plain.dispose();
}

// ── 1. Every kind × class × tier compiles (with and without a tunnel) ──

/** Device + surface tier combinations the game can build. R exists on both. */
const TIER_CASES = [
    { device: 'desktop', lowPower: false, tier: 'B' },
    { device: 'desktop', lowPower: false, tier: 'H' },
    { device: 'desktop', lowPower: false, tier: 'U' },
    { device: 'desktop', lowPower: false, tier: 'R' },
    { device: 'phone', lowPower: true, tier: 'P' },
    // FEATURE_GAME_VISUALS_V2 on a phone: S2 gradients, kerb fade, painted run-off.
    { device: 'phone', lowPower: true, tier: 'P', visualsV2: true, key: 'P+' },
    { device: 'phone', lowPower: true, tier: 'R' },
    // Near-track phase 3 with the flag; R+ must equal R.
    { device: 'desktop', lowPower: false, tier: 'B', visualsV2: true, key: 'B+' },
    { device: 'desktop', lowPower: false, tier: 'H', visualsV2: true, key: 'H+' },
    { device: 'desktop', lowPower: false, tier: 'U', visualsV2: true, key: 'U+' },
    { device: 'desktop', lowPower: false, tier: 'R', visualsV2: true, key: 'R+' },
    { device: 'phone', lowPower: true, tier: 'R', visualsV2: true, key: 'R+' },
];

/** Patched fragment text per `${circuit}/${device}/${tier}/${kind}` (Standard class). */
const patchedFragments = new Map();

for (const source of [trackFile, 'monaco']) {
    const { circuit, track } = loadTrack(source);
    for (const { device, lowPower, tier, visualsV2 = false, key = tier } of TIER_CASES) {
        for (const factory of MATERIAL_FACTORIES) {
            const materials = {};
            for (const kind of SURFACE_KINDS) {
                materials[kind] = factory();
            }
            // mesh.js stamps the verge that carries aTangent (G1) with the flag.
            materials.grass.userData.surfaceTangent = visualsV2;
            const controller = applySurfaceShaders(materials, track, circuit, {
                lowPower,
                tier,
                visualsV2,
                phase3: visualsV2,
                cloudStrength: 0.5,
                wet: 0.3,
            });

            for (const kind of SURFACE_KINDS) {
                const material = materials[kind];
                const label = `${track.slug} / ${device} ${key} / ${kind} / ${material.type}`;
                checked++;

                let parameters;
                try {
                    parameters = compile(material);
                } catch (error) {
                    failures++;
                    console.error(`СЕЛФТЕСТ: ${label}: onBeforeCompile гръмна — ${error.message}`);
                    continue;
                }

                let fragment;
                try {
                    resolveIncludes(parameters.vertexShader);
                    fragment = resolveIncludes(parameters.fragmentShader);
                } catch (error) {
                    failures++;
                    console.error(`СЕЛФТЕСТ: ${label}: ${error.message}`);
                    continue;
                }

                // Кръпката е между „// surfaceShader:" и void main(); заетите
                // символи трябва да са декларирани от three в същия фрагмент.
                const patchStart = parameters.fragmentShader.indexOf('// surfaceShader:');
                const patchText = parameters.fragmentShader.slice(patchStart);
                for (const [symbol, declaration] of BORROWED_FRAGMENT_SYMBOLS) {
                    if (new RegExp(`\\b${symbol}\\b`).test(patchText) && !declaration.test(fragment)) {
                        failures++;
                        console.error(`СЕЛФТЕСТ: ${label}: кръпката ползва ${symbol}, а ${material.type} не го декларира`);
                    }
                }

                // Lambert няма roughness — кръпката не бива да го споменава.
                if (!material.isMeshStandardMaterial && /roughnessFactor/.test(patchText)) {
                    failures++;
                    console.error(`СЕЛФТЕСТ: ${label}: кръпката пише roughnessFactor върху материал без roughness`);
                }

                if (material.isMeshStandardMaterial) {
                    patchedFragments.set(`${track.slug}/${device}/${key}/${kind}`, parameters.fragmentShader);
                }
            }

            controller.dispose();
            for (const material of Object.values(materials)) {
                material.dispose();
            }
        }
    }
}

// ── 2. Fetch and sampler budgets ──

/**
 * A tiny #ifdef evaluator for the patch text: keeps the lines a GPU would
 * compile for the given defines.
 *
 * @param {string} source
 * @param {Set<string>} defines
 * @returns {string}
 */
function preprocess(source, defines) {
    const out = [];
    const stack = [];
    const active = () => stack.every((frame) => frame.on);
    const test = (expression) => {
        const ifdef = /^#ifdef\s+(\w+)/.exec(expression);
        if (ifdef) {
            return defines.has(ifdef[1]);
        }
        const ifndef = /^#ifndef\s+(\w+)/.exec(expression);
        if (ifndef) {
            return !defines.has(ifndef[1]);
        }
        const names = [...expression.matchAll(/defined\s*\(\s*(\w+)\s*\)/g)].map((m) => m[1]);
        if (names.length === 0) {
            throw new Error(`unsupported directive ${expression}`);
        }
        return expression.includes('||') ? names.some((n) => defines.has(n)) : names.every((n) => defines.has(n));
    };
    for (const raw of source.split('\n')) {
        const line = raw.trim();
        if (/^#if(def|ndef)?\b/.test(line)) {
            const on = test(line);
            stack.push({ on, taken: on });
        } else if (/^#elif\b/.test(line)) {
            const frame = stack[stack.length - 1];
            frame.on = !frame.taken && test(line.replace(/^#elif/, '#if'));
            frame.taken ||= frame.on;
        } else if (/^#else\b/.test(line)) {
            const frame = stack[stack.length - 1];
            frame.on = !frame.taken;
            frame.taken = true;
        } else if (/^#endif\b/.test(line)) {
            stack.pop();
        } else if (active()) {
            out.push(raw);
        }
    }

    return out.join('\n');
}

/**
 * Texture fetches the patch's main() code issues (surfNoTile = 2 taps).
 *
 * @param {string} fragment Patched, UNresolved fragment shader
 * @param {Set<string>} defines
 * @returns {number}
 */
function patchFetches(fragment, defines) {
    const main = fragment.slice(fragment.indexOf('void main()'));
    // Only the surface code: the chunks three would have had are still
    // `#include`s here, so every literal fetch in main() is ours.
    const code = preprocess(main, defines);
    const taps = (code.match(/\b(texture2D|texture2DGradEXT|texture2DLodEXT|texture|textureGrad|textureLod)\s*\(/g) ?? []).length;
    const noTile = (code.match(/\bsurfNoTile\s*\(/g) ?? []).length;

    return taps + noTile * 2;
}

/** Samplers the program binds: the patch's own plus the material's maps, env and shadows. */
function samplerCount(fragment, defines) {
    const patchSamplers = new Set([...fragment.matchAll(/uniform\s+sampler2D\s+(t\w+)\s*;/g)].map((m) => m[1]));
    const maps = ['USE_MAP', 'USE_ROUGHNESSMAP', 'USE_NORMALMAP_TANGENTSPACE'].filter((d) => defines.has(d)).length;
    // env + worst-case shadow maps: 4 CSM cascades (S6) + the phone/Low sun map never coexist.
    return patchSamplers.size + maps + 1 + 4;
}

const DESKTOP_MAPS = new Set(['USE_MAP', 'USE_ROUGHNESSMAP', 'USE_NORMALMAP_TANGENTSPACE', 'RE_IndirectDiffuse', 'RE_IndirectSpecular']);
const PHONE_MAPS = new Set(['USE_MAP', 'RE_IndirectDiffuse', 'RE_IndirectSpecular']);
const NO_MAPS = new Set(['RE_IndirectDiffuse', 'RE_IndirectSpecular']);

/**
 * Fetch budgets per kind and device (asphalt fully textured as Game assigns
 * it). These are the pre-U-ROAD counts: phase 1 paints the grid, lines and
 * marbles from uniforms and existing taps. Phone asphalt must never exceed 4
 * (map, noise, profile, cloud) — and ships at 3 until FEATURE_GAME_VISUALS_V2
 * lets Game put the map on it (asphaltMapsFor). The run-off's 3–4 on phones
 * (O1: a new surface, 2–5k px) exists only behind that flag (P+).
 */
const FETCH_BUDGET = {
    'desktop/asphalt': [DESKTOP_MAPS, 13],
    'phone/asphalt': [PHONE_MAPS, 4],
    'desktop/runoff': [DESKTOP_MAPS, 12],
    'phone/runoff': [NO_MAPS, 3],
    'phone/runoff-wired': [PHONE_MAPS, 4],
    'desktop/kerb': [DESKTOP_MAPS, 5],
    'phone/kerb': [PHONE_MAPS, 3],
};

for (const [key, [defines, budget]] of Object.entries(FETCH_BUDGET)) {
    const [device, kindKey] = key.split('/');
    const kind = kindKey.replace('-wired', '');
    for (const slug of [loadTrack(trackFile).track.slug, 'monaco']) {
        for (const { tier, key: tierKey = tier } of TIER_CASES.filter((c) => c.device === device)) {
            const fragment = patchedFragments.get(`${slug}/${device}/${tierKey}/${kind}`);
            check(`fetch budget ${slug} ${tierKey} ${key}`, () => {
                assert.ok(fragment, 'patched fragment missing');
                const fetches = patchFetches(fragment, defines);
                assert.ok(fetches <= budget, `${fetches} fetches > budget ${budget}`);
                const samplers = samplerCount(fragment, defines);
                assert.ok(samplers <= 14, `${samplers} samplers > 14 (M19 cap)`);
            });
        }
    }
}

check('rescue (R) carries none of the new constructs; the other tiers do', () => {
    for (const device of ['desktop', 'phone']) {
        for (const kind of SURFACE_KINDS) {
            for (const key of ['R', 'R+']) {
                const rescue = patchedFragments.get(`monaco/${device}/${key}/${kind}`);
                const main = rescue.slice(rescue.indexOf('// surfaceShader:'));
                assert.ok(!/\bfor \(|>>|surfMotionGrad|surfTapVar|surfSpecAA|uGridSlots|uKerbFade|uTunnel|\bsWear\b|surfMicro|sOcc|uCloudUv|vTan/.test(main), `${device} ${key} ${kind}`);
            }
        }
    }
    const high = patchedFragments.get('monaco/desktop/H/asphalt');
    assert.match(high, /surfMotionGrad/);
    assert.match(high, /surfSpecAA\(roughnessFactor, sAA\)/);
    assert.match(high, /dFdx\(normal\)/, 'H: normal kernel term');
    assert.ok(!/dFdx\(normal\)/.test(patchedFragments.get('monaco/desktop/B/asphalt')), 'B: no kernel term');
    assert.ok(!/surfSpecAA/.test(patchedFragments.get('monaco/phone/P/asphalt')), 'P: no specular AA (no normal map)');
    assert.ok(!/uKerbFade|surfMotionGrad/.test(patchedFragments.get('monaco/phone/P/kerb')), 'P (flag off): phone kerb program unchanged');
    assert.ok(!/surfTex|surfMotionGrad/.test(patchedFragments.get('monaco/phone/P/asphalt')), 'P (flag off): plain map tap');
    assert.match(patchedFragments.get('monaco/phone/P+/kerb'), /uKerbFade/, 'P+ kerb: Nyquist fade');
    assert.match(patchedFragments.get('monaco/phone/P+/asphalt'), /surfTex\(map, vMapUv\)/, 'P+ asphalt: motion-aware map tap');
    assert.ok(!/surfMotionGrad/.test(patchedFragments.get('monaco/desktop/U/terrain')), 'terrain is world-mapped: no motion');
});

check('phones without FEATURE_GAME_VISUALS_V2 keep today\'s fetches; rescue keeps the run-off unpatched', () => {
    assert.equal(PHONE_VISUALS_V2_DEFAULT, false, 'the flag defaults off');
    assert.equal(asphaltMapsFor({ lowPower: false }), true, 'desktop: asphalt maps');
    assert.equal(asphaltMapsFor({ lowPower: true }), false, 'phone: no map until the flag');
    assert.equal(asphaltMapsFor({ lowPower: true, visualsV2: true }), true, 'phone + flag: map');
    for (const lowPower of [false, true]) {
        assert.equal(asphaltMapsFor({ lowPower, quality: { shadows: 'off' }, visualsV2: true }), false, 'rescue: no maps (never ran before U1)');
    }
    for (const tier of ['P', 'R']) {
        assert.equal(surfacePatched('runoff', tier), false, `run-off unpatched on ${tier}`);
    }
    assert.equal(surfacePatched('runoff', 'P', true), true);
    assert.equal(surfacePatched('runoff', 'R', true), false, 'rescue never, flag or not');
    for (const key of ['monaco/phone/P', 'monaco/phone/R', 'monaco/desktop/R']) {
        assert.ok(!patchedFragments.get(`${key}/runoff`).includes('// surfaceShader:'), `${key}: run-off program as before U1`);
    }
    assert.ok(patchedFragments.get('monaco/phone/P+/runoff').includes('// surfaceShader: runoff'), 'P+: painted run-off');
    // What phones render today: the asphalt program without USE_MAP.
    const shipped = patchFetches(patchedFragments.get('monaco/phone/P/asphalt'), NO_MAPS);
    assert.ok(shipped <= 3, `phone asphalt without the map: ${shipped} fetches > 3`);
    assert.equal(patchFetches(patchedFragments.get('monaco/phone/P/asphalt'), PHONE_MAPS), shipped + 1, 'the map is exactly +1 fetch');
});

check('Game\'s flag-off options build exactly the programs of the options left out', () => {
    // FEATURE_GAME_VISUALS_V2 off: Game passes visualsV2 false, Auto stage
    // 0, flicker-safe off and (off rescue) no grid; none of it may reach a
    // program, on any tier or kind.
    const { circuit, track } = loadTrack('monaco');
    for (const { device, lowPower, tier } of TIER_CASES.filter((entry) => entry.visualsV2 !== true)) {
        const programs = (options) => {
            const materials = {};
            for (const kind of SURFACE_KINDS) {
                materials[kind] = new THREE.MeshStandardMaterial();
            }
            const controller = applySurfaceShaders(materials, track, circuit, { lowPower, tier, cloudStrength: 0.5, ...options });
            const text = SURFACE_KINDS.map((kind) => {
                const material = materials[kind];
                const parameters = compile(material);
                return [kind, material.customProgramCacheKey(), JSON.stringify(material.defines ?? {}),
                    parameters.vertexShader, parameters.fragmentShader].join('\n');
            });
            controller.dispose();
            return text;
        };
        assert.deepEqual(programs({ visualsV2: false, autoStage: 0, flickerSafe: false, rescueGrid: null }), programs({}), `${device} ${tier}`);
    }
});

check('programs carry no tier label: identical flags share one program', () => {
    for (const fragment of patchedFragments.values()) {
        assert.ok(!/\(tier [A-Z-]\)/.test(fragment), 'tier letter in GLSL');
    }
    for (const kind of ['grass', 'gravel', 'terrain', 'kerb']) {
        assert.equal(patchedFragments.get(`monaco/desktop/B/${kind}`), patchedFragments.get(`monaco/desktop/H/${kind}`), `${kind}: B = H`);
    }
    for (const kind of SURFACE_KINDS) {
        assert.equal(patchedFragments.get(`monaco/desktop/H/${kind}`), patchedFragments.get(`monaco/desktop/U/${kind}`), `${kind}: H = U`);
    }
});

check('tier resolution follows renderTier (Auto stage 1 keeps H since W1.9, stage 2 → B, never follows scale steps)', () => {
    assert.equal(surfaceTierFor({ lowPower: true, quality: {} }), 'P');
    assert.equal(surfaceTierFor({ quality: { shadows: 'off' } }), 'R');
    assert.equal(surfaceTierFor({ quality: { postFx: false, shadows: 'high' } }), 'B');
    assert.equal(surfaceTierFor({ quality: { shadows: 'high', postFx: true } }), 'H');
    // Stage 1 relinks nothing mid-run (step 7, W1.9): the road keeps its H program.
    assert.equal(surfaceTierFor({ quality: { shadows: 'high', postFx: true }, autoStage: 1 }), 'H');
    assert.equal(surfaceTierFor({ quality: { shadows: 'low', postFx: false }, autoStage: 2 }), 'B');
    assert.equal(surfaceTierFor({ quality: { shadows: 'high', postFx: true, ao: true } }), 'U');
});

check('setTier re-patches in place and reports true only when GLSL changes', () => {
    const { circuit, track } = loadTrack(trackFile);
    const asphalt = new THREE.MeshStandardMaterial();
    const kerb = new THREE.MeshStandardMaterial();
    const runoff = new THREE.MeshStandardMaterial();
    const rescueGrid = new THREE.Object3D();
    const controller = applySurfaceShaders({ asphalt, kerb, runoff }, track, circuit, { tier: 'B', rescueGrid });
    const keyB = asphalt.customProgramCacheKey();
    const kerbB = kerb.customProgramCacheKey();
    assert.equal(rescueGrid.visible, false, 'rescue grid hidden off R');
    assert.equal(controller.setTier('B'), false, 'same tier: nothing to do');
    assert.equal(controller.setTier('H'), true, 'B → H adds the kernel term');
    assert.notEqual(asphalt.customProgramCacheKey(), keyB);
    assert.equal(kerb.customProgramCacheKey(), kerbB, 'kerb: B and H share the program');
    assert.equal(asphalt.userData.patches.filter((patch) => patch.name === 'surface').length, 1, 'one surface patch');
    assert.equal(controller.getTier(), 'H');
    const keyH = asphalt.customProgramCacheKey();
    const version = asphalt.version;
    assert.equal(controller.setTier('U'), false, 'H → U: same GLSL, no warm-up');
    assert.equal(asphalt.customProgramCacheKey(), keyH);
    assert.equal(asphalt.version, version, 'unchanged flags: material not even marked for update');
    assert.equal(controller.setTier('B'), true);
    assert.equal(asphalt.customProgramCacheKey(), keyB, 'B again shares the B program');

    // Rescue: the run-off loses its patch (as before U1), the unlit grid shows.
    assert.equal(controller.setTier('R'), true);
    assert.ok(!runoff.userData.patches.some((patch) => patch.name === 'surface'), 'R: run-off unpatched');
    assert.equal(controller.features.runoff, undefined);
    assert.equal(rescueGrid.visible, true, 'R: rescue grid shown');
    assert.equal(controller.setTier('B'), true);
    assert.ok(runoff.userData.patches.some((patch) => patch.name === 'surface'), 'B: run-off patched again');
    assert.equal(rescueGrid.visible, false);
    controller.dispose();
    assert.ok(![asphalt, kerb, runoff].some((m) => m.userData.patches.some((patch) => patch.name === 'surface')), 'dispose removes every patch');

    // A controller whose kinds compile alike at B and H reports no change.
    const grass = new THREE.MeshStandardMaterial();
    const plain = applySurfaceShaders({ grass }, track, circuit, { tier: 'B' });
    assert.equal(plain.setTier('H'), false, 'grass: B → H changes nothing');
    plain.dispose();
});

// ── 3. Grid boxes at race.js gridSlot() ──

for (const slug of ['monza', 'spa', 'monaco', 'silverstone', 'suzuka', 'baku', 'marina_bay', 'interlagos']) {
    const { track } = loadTrack(slug);
    const layout = gridLayoutFor(track);
    check(`grid ${slug}: every box centre within 0.05 m of gridSlot()`, () => {
        assert.ok(layout.count >= RACE_OPPONENTS + 1, `${layout.count} boxes for ${RACE_OPPONENTS + 1} cars`);
        assert.ok(layout.count <= GRID_SLOTS);
        for (let i = 0; i < GRID_SLOTS; i++) {
            const slot = gridSlot(track, i);
            // Back to world through the SAME frame the ribbon uses (row point + normal).
            const row = ((Math.round(layout.along[i] / track.spacing) % track.count) + track.count) % track.count;
            const x = track.xs[row] + track.nx[row] * layout.lateral[i];
            const z = track.zs[row] + track.nz[row] * layout.lateral[i];
            const error = Math.hypot(x - slot.x, z - slot.z);
            assert.ok(error <= 0.05, `slot ${i}: ${error.toFixed(3)} m off`);
            assert.equal(row, slot.index, `slot ${i} row`);
        }
    });
    check(`grid ${slug}: the ±1 candidate pick reaches every painted box`, () => {
        const margin = GRID_BOX.line + 0.5;
        for (let i = 0; i < layout.count; i++) {
            for (let d = layout.along[i] + GRID_BOX.front - GRID_BOX.depth - margin + 0.01; d < layout.along[i] + GRID_BOX.front + margin; d += 0.05) {
                assert.ok(d > layout.rangeFrom && d < layout.rangeTo, `slot ${i} at ${d.toFixed(2)} m is outside the tested span`);
                const guess = Math.floor((d - layout.fitA) / layout.fitB + 0.5);
                const candidates = [-1, 0, 1].map((k) => Math.min(Math.max(guess + k, 0), layout.count - 1));
                assert.ok(candidates.includes(i), `slot ${i} missed at ${d.toFixed(2)} m (guess ${guess})`);
            }
        }
    });
}

check('grid uniforms pack two slots per vec4 in slot order', () => {
    const { circuit, track } = loadTrack(trackFile);
    const material = new THREE.MeshStandardMaterial();
    const controller = applySurfaceShaders({ asphalt: material }, track, circuit, {});
    const layout = gridLayoutFor(track);
    const slots = controller.uniforms.uGridSlots.value;
    assert.equal(slots.length, GRID_SLOTS / 2);
    for (let i = 0; i < GRID_SLOTS; i++) {
        const v = slots[i >> 1];
        assert.ok(Math.abs((i & 1 ? v.z : v.x) - layout.along[i]) < 1e-4);
        assert.ok(Math.abs((i & 1 ? v.w : v.y) - layout.lateral[i]) < 1e-4);
    }
    assert.equal(controller.uniforms.uGridFit.value.z, layout.count - 1);
    // Moving the start line moves the boxes with it.
    controller.setStartS(8);
    assert.ok(Math.abs(slots[0].x - (layout.along[0] - 8)) < 1e-4);
    const fragment = compile(material).fragmentShader;
    assert.match(fragment, /uniform vec4 uGridSlots\[11\];/);
    assert.match(fragment, /surfGridBox\(/);
    controller.dispose();
});

// ── 3b. Near-track phase 3 (FEATURE_GAME_VISUALS_V2) ──

check('phase 3: R with the flag compiles exactly the pre-wave R programs (every kind, both devices, both circuits)', () => {
    for (const slug of [loadTrack(trackFile).track.slug, 'monaco']) {
        for (const device of ['desktop', 'phone']) {
            for (const kind of SURFACE_KINDS) {
                assert.equal(patchedFragments.get(`${slug}/${device}/R+/${kind}`), patchedFragments.get(`${slug}/${device}/R/${kind}`), `${slug} ${device} ${kind}`);
            }
        }
    }
});

check('phase 3: B/H/U read the atlas, the micro tile and the horizon row; P is ALU only', () => {
    for (const key of ['B+', 'H+', 'U+']) {
        const asphalt = patchedFragments.get(`monaco/desktop/${key}/asphalt`);
        assert.match(asphalt, /texture2D\(tWear, vec2\(vSurf\.y \* uWearScale/, `${key}: S1 atlas`);
        assert.match(asphalt, /surfMicro\(vSurf\.xy \* 4\.0, sMicroK\)/, `${key}: A2 micro tile`);
        // The tile's detail fades out by the footprint the filter resolves
        // (0.6 → 1.6 cm): no lattice from its 0.25 m repeat down the road.
        assert.match(asphalt, /k = 1\.0 - smoothstep\(0\.024, 0\.064, max\(min\(a, b\), max\(a, b\) \* 0\.0625\)\);/, `${key}: A2 footprint fade`);
        assert.match(asphalt, /diffuseColor\.rgb \*= mix\(1\.0, sMicro\.a \* 4\.0, sMicroK\);/, `${key}: A2 albedo fades to 1`);
        assert.match(asphalt, /mapN\.xy \+= sN2\.xy \* \(sDetailK \* sMicroK\);/, `${key}: A2 relief fades with it`);
        assert.ok(!/sN2 = texture2D/.test(asphalt), `${key}: the micro tile replaces the second normal tap`);
        assert.match(asphalt, /texture2D\(tProfile, vec2\([^)]*, 0\.75\)\)/, `${key}: W3 horizon row`);
        assert.ok(!/, 0\.5\)\);/.test(asphalt.slice(asphalt.indexOf('void main'))), `${key}: no profile-row fetch (the atlas carries it)`);
        assert.match(asphalt, /float sOcc/, `${key}: W3`);
        assert.match(asphalt, /mix\(mix\(0\.12, 0\.0525, sPuddle\), 0\.05, sPaint\), uWet\)/, `${key}: W2`);
        assert.match(patchedFragments.get(`monaco/desktop/${key}/kerb`), /sWear/, `${key}: K4 rubber on kerbs`);
        assert.match(patchedFragments.get(`monaco/desktop/${key}/grass`), /sVw3/, `${key}: G3 verge wear`);
    }
    const phone = patchedFragments.get('monaco/phone/P+/asphalt');
    assert.ok(!/tWear|tMicro|0\.75\)\)/.test(phone), 'P+: no atlas, micro tile or horizon fetch');
    assert.match(phone, /exp\(-0\.413 \* sD \* sD\)/, 'P+: the analytic two-lane rubber (R1)');
    assert.match(phone, /float sOcc/, 'P+: W3 from the backdrop and the analytic street wall');
    assert.match(phone, /float sTw = /, 'P+ on a street circuit: the analytic wall');
    // Fetches: P+ keeps what it had before phase 3 (map, noise, profile, cloud).
    assert.ok(patchFetches(phone, PHONE_MAPS) <= 4, 'P+ asphalt ≤ 4 fetches');
    for (const kind of ['asphalt', 'runoff', 'kerb', 'grass']) {
        for (const key of ['B+', 'H+', 'U+']) {
            const fetches = patchFetches(patchedFragments.get(`monaco/desktop/${key}/${kind}`), DESKTOP_MAPS);
            assert.ok(fetches <= 14, `${key} ${kind}: ${fetches} fetches > 14`);
        }
    }
});

check('phase 3: every look item compiles where configured (Silverstone paint, Suzuka ribs, G1 stripes), and no verge has the astroturf band', () => {
    const cases = [['silverstone', 'runoff', /sRp = surfBand/], ['bahrain', 'grass', /^(?![\s\S]*sTurf = surfBand)/], ['suzuka', 'kerb', /sRibS/], ['silverstone', 'grass', /surfSq\(sMw/]];
    for (const [slug, kind, pattern] of cases) {
        const { circuit, track } = loadTrack(slug);
        const materials = {};
        for (const k of SURFACE_KINDS) {
            materials[k] = new THREE.MeshStandardMaterial();
        }
        materials.grass.userData.surfaceTangent = true;
        const controller = applySurfaceShaders(materials, track, circuit, { tier: 'H', visualsV2: true, phase3: true });
        const parameters = compile(materials[kind]);
        resolveIncludes(parameters.vertexShader);
        resolveIncludes(parameters.fragmentShader);
        assert.match(parameters.fragmentShader, pattern, `${slug} ${kind}`);
        const fetches = patchFetches(parameters.fragmentShader, DESKTOP_MAPS);
        assert.ok(fetches <= 14 && samplerCount(parameters.fragmentShader, DESKTOP_MAPS) <= 14, `${slug} ${kind}: ${fetches} fetches`);
        controller.dispose();
    }
});

{
    const { circuit, track } = loadTrack('monaco');
    const materials = { asphalt: new THREE.MeshStandardMaterial(), kerb: new THREE.MeshStandardMaterial() };
    const controller = applySurfaceShaders(materials, track, circuit, { tier: 'H', visualsV2: true, phase3: true });
    const key = materials.asphalt.customProgramCacheKey();
    const wear = controller.uniforms.tWear.value;
    await controller.ready;
    check('phase 3: with the chunk in, the desktop bakes are made at once and `ready` changes nothing more', () => {
        assert.ok(wear.image.width > 1000 && wear.image.height === 128 && wear.generateMipmaps, 'the S1 atlas');
        assert.equal(controller.uniforms.tMicro.value.image.width, 256, 'the A2 micro tile');
        assert.equal(controller.uniforms.tProfile.value.image.height, 2, 'the two-row profile');
        const row = controller.uniforms.tProfile.value.image.data.subarray(track.count * 4);
        assert.ok(row.some((v) => v > 0), 'the W3 horizon row is baked (street walls)');
        assert.equal(controller.uniforms.tWear.value, wear, 'baked once');
        assert.equal(materials.asphalt.customProgramCacheKey(), key, 'no re-patch');
    });
    check('phase 3: the K1 kerb is smooth-shaded on every tier (mesh.js gives it crease-aware normals; flat shading drew crumpled foil), R and back', () => {
        assert.equal(materials.kerb.flatShading, false);
        assert.equal(controller.setTier('R'), true);
        assert.equal(materials.kerb.flatShading, false, 'R: smooth, as before the wave');
        assert.equal(controller.uniforms.tProfile.value.image.height, 1, 'R: the one-row profile');
        controller.setTier('H');
        assert.equal(materials.kerb.flatShading, false, 'H: smooth too');
        const mesh = readFileSync(new URL('../../resources/js/game/mesh.js', import.meta.url), 'utf8');
        assert.ok(!mesh.includes('flatShading') && !mesh.includes('kerbFlat'), 'mesh.js asks for no flat shading');
    });
    check('phase 3: clouds under atmosphere\'s sheet: vec2(x, −z) / tile + offset, one tap, mirrored on the CPU', () => {
        const size = 8;
        const data = new Uint8Array(size * size * 4);
        for (let i = 0; i < size * size; i++) {
            data[i * 4 + 3] = (i * 53) % 256;
        }
        const cloudTexture = new THREE.DataTexture(data, size, size);
        const offset = new THREE.Vector2(0.21, -0.37);
        const asphalt = new THREE.MeshStandardMaterial();
        const aligned = applySurfaceShaders({ asphalt }, track, circuit, { tier: 'H', visualsV2: true, phase3: true, cloudTexture, cloudStrength: 0.6, cloudShadow: { offset, tileMetres: 1000 } });
        const fragment = compile(asphalt).fragmentShader;
        assert.match(fragment, /texture2D\(tCloud, vec2\(vSurfWorld\.x, -vSurfWorld\.z\) \/ uCloudTile \+ uCloudUv\)\.a/);
        assert.equal(aligned.uniforms.uCloudUv.value, offset, 'the shared offset, by reference');
        const ref = (u, v) => {
            const x = u * size - 0.5;
            const y = v * size - 0.5;
            const x0 = Math.floor(x);
            const y0 = Math.floor(y);
            const at = (i, j) => data[((((j % size) + size) % size) * size + (((i % size) + size) % size)) * 4 + 3] / 255;
            const fx = x - x0;
            const fy = y - y0;
            return at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
        };
        const smooth = (a, b, t) => {
            const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
            return k * k * (3 - 2 * k);
        };
        for (let n = 0; n < 100; n++) {
            const x = (n * 131.7) % 2000 - 1000;
            const z = (n * 71.3) % 1800 - 900;
            const expected = 1 - 0.55 * smooth(0.35, 0.75, ref(x / 1000 + offset.x, -z / 1000 + offset.y)) * 0.6;
            assert.ok(Math.abs(aligned.cloudShadowAt(x, z) - expected) < 1e-6, `(${x}, ${z})`);
        }
        offset.set(0.5, 0.5);
        assert.ok(Math.abs(aligned.cloudShadowAt(10, 10) - (1 - 0.55 * smooth(0.35, 0.75, ref(0.51, 0.49)) * 0.6)) < 1e-6, 'follows the moving sheet');
        aligned.dispose();
    });
    controller.dispose();
}

// ── 4. Cloud shadows: coverage channel + CPU mirror ──

check('cloud shadows sample coverage (alpha) and cloudShadowAt mirrors the maths', () => {
    const { circuit, track } = loadTrack(trackFile);
    const size = 8;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        data[i * 4] = 255; // shade: clear sky (would darken everything if sampled)
        data[i * 4 + 3] = (i * 37) % 256; // coverage
    }
    const cloud = new THREE.DataTexture(data, size, size);
    for (const lowPower of [false, true]) {
        const material = new THREE.MeshStandardMaterial();
        const controller = applySurfaceShaders({ asphalt: material }, track, circuit, { lowPower, cloudTexture: cloud, cloudStrength: 0.6 });
        const fragment = compile(material).fragmentShader;
        assert.match(fragment, /texture2D\(tCloud, vSurfWorld\.xz \* \(1\.0 \/ 900\.0\) \+ uCloudOffset\)\.a/);
        assert.ok(!/tCloud[^;]*\)\.r\b/.test(fragment), 'no red-channel cloud sample');
        assert.equal(/1\.0 \/ 390\.0/.test(fragment), !lowPower, 'detail tap only on desktop');
        controller.uniforms.uCloudOffset.value.set(0.013, -0.27);
        // Independent reference: GL bilinear, repeat, texel centres.
        const ref = (u, v) => {
            const x = u * size - 0.5;
            const y = v * size - 0.5;
            const x0 = Math.floor(x);
            const y0 = Math.floor(y);
            const at = (i, j) => data[((((j % size) + size) % size) * size + (((i % size) + size) % size)) * 4 + 3] / 255;
            const fx = x - x0;
            const fy = y - y0;
            return at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
        };
        const smooth = (a, b, t) => {
            const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
            return k * k * (3 - 2 * k);
        };
        const offset = controller.uniforms.uCloudOffset.value;
        for (let n = 0; n < 200; n++) {
            const x = (n * 97.3) % 1800 - 900;
            const z = (n * 53.9) % 1700 - 850;
            let c = ref(x / 900 + offset.x, z / 900 + offset.y);
            if (!lowPower) {
                c = c * 0.7 + ref(x / 390 - offset.x * 0.6, z / 390 - offset.y * 0.6) * 0.3;
            }
            const expected = 1 - 0.55 * smooth(0.35, 0.75, c) * 0.6;
            const got = controller.cloudShadowAt(x, z);
            assert.ok(Math.abs(got - expected) < 1e-6, `(${x}, ${z}): ${got} vs ${expected}`);
        }
        controller.setCloudStrength(0);
        assert.equal(controller.cloudShadowAt(10, 10), 1, 'no clouds → 1');
        controller.dispose();
    }
});

// ── 5. Tunnel openness: only tunnel circuits, inert by default ──

check('tunnel openness: Monaco only, inert until switched on', () => {
    const plain = loadTrack(trackFile);
    if (!plain.circuit.tunnel) {
        assert.ok(!/uTunnel\b/.test(patchedFragments.get(`${plain.track.slug}/desktop/B/asphalt`)), 'no tunnel code without a tunnel');
    }
    for (const key of ['monaco/desktop/R', 'monaco/phone/R']) {
        assert.ok(!/uTunnel\b/.test(patchedFragments.get(`${key}/asphalt`)), `${key}: rescue stays frozen`);
    }
    for (const key of ['desktop/B', 'desktop/H', 'phone/P']) {
        const fragment = patchedFragments.get(`monaco/${key}/asphalt`);
        assert.match(fragment, /uniform vec4 uTunnel;/);
        assert.match(fragment, /float sTunK = mix\(1\.0, padokTunnelOpenness\(vSurf\.y, uTunnel\), uTunnelOn\);/, 'tunnelLight.js openness, gated by uTunnelOn');
    }
    const { circuit, track } = loadTrack('monaco');
    const material = new THREE.MeshStandardMaterial();
    const controller = applySurfaceShaders({ asphalt: material }, track, circuit, {});
    const packed = controller.uniforms.uTunnel.value;
    assert.equal(controller.uniforms.uTunnelOn.value, 0, 'off by default');
    assert.deepEqual([packed.x, packed.y, packed.z, packed.w], [circuit.tunnel.from, circuit.tunnel.to, TUNNEL_LIGHT.rampM, TUNNEL_LIGHT.kInside], 'writeTunnelUniform packing');
    assert.deepEqual(controller.uniforms.uTunnelLuminance.value.toArray().map((v) => +v.toFixed(6)), TUNNEL_LIGHT.luminance.map((v) => +v.toFixed(6)));
    controller.setTunnelLighting({ on: true, kInside: 0.12, luminance: [0.02, 0.02, 0.02], direct: true });
    assert.equal(controller.uniforms.uTunnelOn.value, 1);
    assert.ok(Math.abs(packed.w - 0.12) < 1e-9);
    assert.equal(controller.uniforms.uTunnelDirect.value, 1);
    controller.setTunnelLighting({ on: false, kInside: TUNNEL_LIGHT.kInside });
    // The GLSL twin (tunnelLight.js) evaluated through our uniform, per the
    // CPU function the car and cockpit use: equal at every lap metre.
    const fragment = compile(material).fragmentShader;
    const inside = /float padokTunnelInside\( float s, vec4 tunnel \) \{\s*float depth = (.*);\s*return (.*);\s*\}/.exec(fragment);
    assert.ok(inside, 'openness GLSL present');
    const smoothstep = (a, b, x) => {
        const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
        return t * t * (3 - 2 * t);
    };
    const glslInside = (s, tunnel) => {
        const depth = Math.min(s - tunnel.x, tunnel.y - s);
        return tunnel.y > tunnel.x ? smoothstep(0, Math.max(tunnel.z, 1e-3), depth) : 0;
    };
    for (let s = circuit.tunnel.from - 30; s <= circuit.tunnel.to + 30; s += 2.5) {
        const k = 1 + (packed.w - 1) * glslInside(s, packed);
        assert.ok(Math.abs(k - tunnelOpenness(s, circuit.tunnel)) < 1e-9, `k at ${s} m`);
    }
    controller.dispose();

    // The wall/ceiling patch (decor.js) shares the same uniform objects.
    const wall = new THREE.MeshStandardMaterial({ vertexColors: true });
    applyTunnelOpenness(wall, track, circuit.tunnel);
    const parameters = compile(wall);
    resolveIncludes(parameters.fragmentShader);
    assert.ok(wall.userData.patches.some((p) => p.name === TUNNEL_PATCH_NAME));
    assert.equal(parameters.uniforms.uTunnel, controller.uniforms.uTunnel, 'shared by reference');
    assert.equal(parameters.uniforms.uTunnelOn, controller.uniforms.uTunnelOn, 'one switch for road and walls');
    assert.match(parameters.fragmentShader, /#include <lights_fragment_end>/);

    // Street barriers/fences run the whole lap: depth from aAlong, no planes.
    const barrier = new THREE.MeshStandardMaterial({ vertexColors: true });
    applyTunnelOpenness(barrier, track, circuit.tunnel, { space: 'along' });
    const along = compile(barrier);
    resolveIncludes(along.vertexShader);
    resolveIncludes(along.fragmentShader);
    assert.match(along.vertexShader, /attribute float aAlong;/);
    assert.ok(!/uTunnelPlaneA/.test(along.fragmentShader));

    // Walls gate direct light like the road: phones have no tunnel casters.
    for (const patched of [parameters, along]) {
        assert.equal(patched.uniforms.uTunnelDirect, controller.uniforms.uTunnelDirect, 'one direct gate for road and walls');
        assert.match(patched.fragmentShader, /float sTunDirect = mix\(1\.0, sTunK, uTunnelDirect\);\s*reflectedLight\.directDiffuse \*= sTunDirect;\s*reflectedLight\.directSpecular \*= sTunDirect;/);
    }
});

// ── Player paint patch chain (living cockpit WEAR; ultra plan M14 order; car wave 4) ──
// The real „Падок P26" player rig, desktop and phone, as Game builds it:
// attachCarTemplate (the P26 paint: 'paint-wet', 'padok-paint', the corner
// patch), then carEffects (dirt), then raceWear's patches (marbles on the
// paint, tyre-wear on the front tyres), then Game's #applyCarLight
// (car-light on the paint and both tyres). A later applyPatch on a chunk
// runs before an earlier one's code, so marbles is a PREFIX of
// <lights_physical_fragment>: in the final fragment it must come after dirt.
{
    const template = await loadShippedCarTemplate();
    const carLight = createCarLightUniforms();
    const players = [];
    for (const lowPower of [false, true]) {
        const rig = buildCar();
        attachCarTemplate(rig, template, { lowPower });
        createCarEffects(rig, { lowPower });
        createWearPatches(rig, { lowPower });
        for (const material of [...rig.paintMaterials, ...rig.wheelMaterials]) {
            installCarLightPatch(material, carLight, { lowPower, halo: true });
        }
        players.push({ device: lowPower ? 'phone' : 'desktop', lowPower, rig });
    }

    for (const { device, lowPower, rig } of players) {
        check(`player paint (${device}, P26): dirt, then marbles, then car-light on the P26 paint; every include resolves`, () => {
            assert.ok(rig.model, `${device}: the P26 car attached`);
            assert.equal(rig.descriptors.source, 'padok');
            assert.equal(rig.paintMaterials.length, 1, 'one paint per car (every level shares it)');
            const paint = rig.paintMaterials[0];
            const names = paint.userData.patches.map((patch) => patch.name);
            for (const name of [PAINT_PATCH, 'dirt', MARBLES_PATCH, CAR_LIGHT_PATCH]) {
                assert.ok(names.includes(name), `${device}: ${name} in ${names.join(', ')}`);
            }
            assert.ok(names.indexOf(PAINT_PATCH) < names.indexOf('dirt') && names.indexOf('dirt') < names.indexOf(MARBLES_PATCH)
                && names.indexOf(MARBLES_PATCH) < names.indexOf(CAR_LIGHT_PATCH), `installed in the M14 order: ${names.join(', ')}`);
            const parameters = compile(paint);
            const vertex = resolveIncludes(parameters.vertexShader);
            const fragment = resolveIncludes(parameters.fragmentShader);
            assert.match(vertex, /vMarblePos = position;\s*vMarbleNormal = normal;/);
            assert.match(vertex, /attribute vec4 aPadok;/, 'the P26 vertex data');
            const at = (text, what) => {
                const index = fragment.indexOf(text);
                assert.ok(index >= 0, `${device}: ${what} is in the final fragment`);
                return index;
            };
            const roughnessDeclared = at('float roughnessFactor = roughness;', 'roughnessFactor');
            const dirt = at('carDirt = uDirt * smoothstep', 'the dirt block');
            const marbles = at('// marbles:begin', 'the marbles block');
            const lights = at('material.diffuseColor = diffuseColor.rgb * ( 1.0 - metalnessFactor );', 'lights_physical_fragment');
            const coat = at('material.clearcoat *= (1.0 - 0.45 * marbleFilm)', 'the marbles clearcoat scale');
            const dirtCoat = at('material.clearcoat *= 1.0 - carDirt * 0.8;', 'the dirt clearcoat scale');
            const sun = at('float carSun = uCarSunK;', 'the car-light block');
            assert.ok(roughnessDeclared < dirt && dirt < marbles && marbles < lights && lights < coat, `dirt ${dirt} < marbles ${marbles} < lights ${lights} < marbles coat ${coat}`);
            assert.ok(dirtCoat > lights, 'both clearcoat scales act on the lit material');
            assert.ok(sun > coat && sun > dirtCoat, 'car-light scales the direct light after the material is final (lights_fragment_end)');
            assert.match(fragment, /float cockpitHaloVisibility\(/, 'the halo occlusion functions are in');
            assert.equal('MARBLES_LOW' in parameters.defines, lowPower, 'MARBLES_LOW exactly on phones');
            assert.ok('MARBLES_DIRT_TEX' in parameters.defines, 'the nose dust reads the dirt noise');
            assert.equal(parameters.defines.HALO_MAX, lowPower ? '6' : '11', 'the halo set per tier');

            const { front, rear } = rig.descriptors.tyreMaterials;
            assert.ok(front && rear && front !== rear, 'separate front and rear tyre materials (W4-8)');
            assert.ok(hasPatch(front, TYRE_WEAR_PATCH), 'tyre-wear on the descriptor\'s front tyre material');
            assert.ok(!hasPatch(rear, TYRE_WEAR_PATCH), 'not on the rears');
            assert.ok(hasPatch(front, CAR_LIGHT_PATCH) && hasPatch(rear, CAR_LIGHT_PATCH), 'car-light on both tyres');
            const tyreParameters = compile(front);
            resolveIncludes(tyreParameters.vertexShader);
            const tyreFragment = resolveIncludes(tyreParameters.fragmentShader);
            const finish = tyreFragment.indexOf('roughnessFactor = padokTyreFinish.x;');
            const wear = tyreFragment.indexOf('// tyre-wear:begin');
            assert.ok(finish > 0 && wear > finish && wear < tyreFragment.indexOf('material.diffuseColor = diffuseColor.rgb'), 'tyre-wear after the P26 tyre finish, before the lights read the material');
            assert.ok(tyreFragment.indexOf('float carSun = uCarSunK;') > wear, 'car-light last');
            assert.equal('TYRE_WEAR_LOW' in tyreParameters.defines, lowPower);
        });
    }

    check("rivals as Game builds them: a desktop P26 rival's paint carries carEffects' dirt, a phone rival's nothing; raced through raceWear, neither gets marbles, tyre-wear or car-light (the player's car only)", () => {
        const [firstPalette, secondPalette] = template.padok.regions.rivals;
        const rival = buildOpponentRigFromTemplate(template, firstPalette, {});
        const phoneRival = buildOpponentRigFromTemplate(template, secondPalette, { lowPower: true });
        assert.equal(rival.descriptors.source, 'padok');
        assert.equal(phoneRival.descriptors.source, 'padok');
        // Game (#buildOpponents): desktop rivals get carEffects (isPlayer false), phone rivals none.
        const effects = createCarEffects(rival, { lowPower: false, isPlayer: false, seed: 1 });
        const monzaData = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
        const playerSim = createSimFromData(monzaData);
        const rivalSim = createSimFromData(monzaData);
        const phoneRivalSim = createSimFromData(monzaData);
        const track = playerSim.track;
        const wear = createRaceWear({ track, particles: new ParticleEffects(new THREE.Scene(), {}), atmosphere: null, visualsV2: true });
        // A procedural player (no patches of its own), the rivals 20 m and 30 m up the road.
        const player = buildCar();
        wear.attachPlayer(player, null);
        const place = (rig, sim, index) => {
            rig.root.position.set(track.xs[index], track.ys[index], track.zs[index]);
            rig.root.rotation.y = Math.atan2(track.tx[index], track.tz[index]);
            sim.trackIndexHint = index;
            sim.state.vForward = 60;
        };
        place(player, playerSim, 100);
        place(rival, rivalSim, 100 + Math.round(20 / track.spacing));
        place(phoneRival, phoneRivalSim, 100 + Math.round(30 / track.spacing));
        wear.attachRival({ rig: rival, sim: rivalSim, emitter: null });
        wear.attachRival({ rig: phoneRival, sim: phoneRivalSim, emitter: null });
        wear.setWet(true);
        for (let i = 0; i < 30; i++) {
            wear.frame(1 / 60, { race: null, sim: playerSim, state: playerSim.state, camera: null, motionScale: 1 });
        }
        for (const [device, rig, dirt] of [['desktop', rival, true], ['phone', phoneRival, false]]) {
            assert.ok(rig.paintMaterials.length > 0 && rig.wheelMaterials.length > 0, `${device}: the rival owns its materials`);
            for (const material of rig.paintMaterials) {
                const names = material.userData.patches?.map((patch) => patch.name) ?? [];
                assert.equal(hasPatch(material, 'dirt'), dirt, `${device}: dirt ${dirt ? 'from carEffects' : 'absent (no carEffects on phone rivals)'}: ${names.join(', ')}`);
                assert.ok(!hasPatch(material, MARBLES_PATCH), `${device}: no marbles on the rival`);
                assert.ok(!hasPatch(material, CAR_LIGHT_PATCH), `${device}: no car-light on the rival`);
            }
            for (const material of rig.wheelMaterials) {
                assert.ok(!hasPatch(material, TYRE_WEAR_PATCH) && !hasPatch(material, CAR_LIGHT_PATCH), `${device}: no tyre-wear or car-light on the rival's tyres`);
            }
        }
        // The desktop rival's paint links with the dirt alone: the dirt block in, no marbles block.
        const fragment = resolveIncludes(compile(rival.paintMaterials[0]).fragmentShader);
        assert.ok(fragment.includes('carDirt = uDirt * smoothstep') && !fragment.includes('// marbles:begin'), "dirt without marbles in the rival's final fragment");
        // The control: createWearPatches itself would take these rigs, so the checks above can fail.
        for (const rig of [rival, phoneRival]) {
            const control = createWearPatches(rig, { lowPower: rig === phoneRival });
            assert.ok(control.marbles !== null && control.tyre !== null, `a P26 rival is eligible (${rig.descriptors?.source})`);
            control.dispose();
        }
        effects.dispose();
        wear.dispose();
        rival.dispose();
        phoneRival.dispose();
    });
}

const combos = `${checked} комбинации (вид × клас × устройство × писта)`;
if (failures > 0) {
    console.error(`СЕЛФТЕСТ: ${failures} проблем(а); ${combos}, ${passed} договорни проверки минаха`);
    process.exit(1);
}

console.log(`Кръпките на настилките компилират за ${combos}; ${passed} договорни проверки (бюджети, решетка, облаци, тунел) — OK.`);
