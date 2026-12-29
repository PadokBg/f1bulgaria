/**
 * Cockpit lighting (cockpitLighting.js + cockpitMaterials.js):
 *
 *   - every kind's material: flags, tone mapping, tier defines, one shared
 *     program for the plain solid kinds (the woven carbon has its own), shared
 *     rig uniforms, GLSL includes and uniform declarations that three will
 *     resolve, varyings that link for every define set, and GLSL guards (no
 *     NaN from pow() of a negative base, light tests from the nominal eye, the
 *     floodlight keyed by the opening on both tiers);
 *   - the panel's material mask (COCKPIT_PANEL_MASK) on both tiers, the
 *     twill's density on the printed face and the woven shell;
 *   - the twill texture's format and weave;
 *   - the tub opening fitted to the P26 edge's coaming;
 *   - the per-frame rig reduction: exact directions in every frame, eased
 *     colours, floodlight aggregation, tunnel/night/wet, the no-rig fallback,
 *     the live wheel placement and tuning, the emitters' HDR clamp, head
 *     motion that never moves a shadow, and no allocations per frame;
 *   - a CPU reference of both tiers' shading on the real cockpit geometry
 *     (what the eye sees in painter's order, weighted by screen area): lifted
 *     darks by day, night and the tunnel far darker but never crushed, gloves
 *     that never glow; grey carbon, neither navy nor brown, on the shaded
 *     tub of real circuits as the picture pass grades them, whose swing from
 *     sun to shade stays under the flash meter's step; the glove sets at
 *     night, over a turn of the car, and against the meter's red; glove, tub
 *     and sleeve as three tones at full lock; the matte
 *     plate against the lacquer, anodised parts that keep their colour;
 *   - the palette's colour discipline (one warm accent, coded caps);
 *   - the tear-off's kinds: fabricFree is fabric plus COCKPIT_SMEAR (own
 *     uSmear and uSurfaceD, the rig's uniforms shared), the film is unlit
 *     RGBA; uHandSides lifts one glove's shadow; the tear-off leaves no smear
 *     and the wheel's light placement at rest and at both ends of the gesture.
 *
 * GPU part (when a Chromium is installed; PADOK_CHROME=path overrides the
 * search): compiles, links and draws every lit program of both tiers in
 * headless Chromium/SwiftShader, and checks the mask on real pixels; the
 * free glove's smear on a test quad, and a whole tear-off on the real free
 * glove at 30/60/144 Hz (coverage and light at the release and regrip). Adds
 * 0.5-2 min, mostly browser start-up; --gpu fails when no browser is found,
 * --no-gpu skips the part.
 *
 *   node scripts/game/cockpit-lighting-selftest.mjs [--gpu | --no-gpu]
 *   COCKPIT_LIGHT_TABLE=1 node scripts/game/cockpit-lighting-selftest.mjs   # + sRGB p10/p50/p99 per mesh [pre-tone p10]
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';

import * as THREE from 'three';

import { CHASE_TUNING } from '../../resources/js/game/camera.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { createCockpit } from '../../resources/js/game/cockpit.js';
import { COCKPIT_OPENING, DESIGN_EYE_BODY, ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import { ARM_RIG, GLOVE_COLOURWAY, GLOVE_COLOURWAYS, createCockpitHands } from '../../resources/js/game/cockpitHands.js';
import {
    CARBON_TWILL_SCALE, HAND_PROXY, LIGHT_TUNING, PANEL_TWILL_SCALE, SMEAR_FADE, SURFACES, TUB_OPENING,
    TWILL_REPEATS_PER_METRE, cockpitShadowFeatures, createCockpitLighting, lightTestPoint,
    neutralToneMap, openingVisibility, shadeReference, spotIrradiance,
} from '../../resources/js/game/cockpitLighting.js';
import {
    COVERAGE_BLENDING, TWILL_ALBEDO_MEAN, createTwillTexture, isCoverageMaterial, setCoverageMask,
} from '../../resources/js/game/cockpitShared.js';
import { CARBON_HUE, PALETTE, createCockpitMaterials, shade, tubShade } from '../../resources/js/game/cockpitMaterials.js';
import { COCKPIT_SHADOW_GLSL } from '../../resources/js/game/cockpitShadeProbe.js';
import { createTearOff } from '../../resources/js/game/cockpitTearOff.js';
import { HEAD_MOTION_TUNING } from '../../resources/js/game/headMotion.js';
import { PANEL_BOUNDS } from '../../resources/js/game/cockpitWheel.js';
import { TEAR_OFF, createGesture } from '../../resources/js/game/visorTimeline.js';
import { FLASH_RULES } from './lib/flash-meter.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Set(process.argv.slice(2));

const SOLID_KINDS = ['carbon', 'rubber', 'controls', 'fabric', 'suit', 'padding', 'trim', 'alloy'];
/** Solid kinds woven with the twill (UVs in wheel-local metres); the rest share one program. */
const WOVEN_KINDS = new Set(['carbon']);
const VIRTUAL_KINDS = new Set(['carbon', 'rubber', 'controls', 'fabric', 'suit', 'alloy', 'panel']);
const close = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const closeVector = (a, b, tolerance, message) => assert.ok(a.distanceTo(b) <= tolerance,
    `${message}: (${a.toArray().map(v => v.toFixed(4))}) vs (${b.toArray().map(v => v.toFixed(4))})`);
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const srgbCode = value => 255 * Math.min(1, Math.max(0, value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
const srgb = value => Math.round(srgbCode(value));

// ── Materials: flags, tiers, one program for the solid kinds ────────────────

/** The GLSL three will build: includes resolved as WebGLProgram.resolveIncludes does. */
const includePattern = /^[ \t]*#include +<([\w\d./]+)>/gm;
function resolveIncludes(source) {
    return source.replace(includePattern, (match, name) => {
        const chunk = THREE.ShaderChunk[name];
        assert.ok(chunk !== undefined, `unknown #include <${name}>`);
        return resolveIncludes(chunk);
    });
}
/** Every uniform the cockpit's own GLSL declares must be fed by the material. */
function assertUniformsFed(material) {
    for (const stage of [material.vertexShader, material.fragmentShader]) {
        const source = resolveIncludes(stage);
        for (const [, name] of source.matchAll(/uniform\s+\w+\s+(u[A-Z]\w*)\s*;/g)) {
            assert.ok(name in material.uniforms, `${material.name}: uniform ${name} is declared but not fed`);
        }
    }
    const fragment = material.fragmentShader;
    const toneMapping = fragment.lastIndexOf('#include <tonemapping_fragment>');
    const colorSpace = fragment.lastIndexOf('#include <colorspace_fragment>');
    assert.ok(toneMapping > 0 && colorSpace > toneMapping, `${material.name}: tone mapping runs in linear, before encoding`);
    assert.ok(!/gl_FragColor[^;]*;\s*$/.test(fragment.slice(colorSpace).split('}')[0].replace('#include <colorspace_fragment>', '')),
        `${material.name}: nothing writes the colour after encoding`);
}

/**
 * The code a driver compiles for these defines: a minimal preprocessor
 * (#if/#ifdef/#ifndef/#elif/#else/#endif with defined() and integer
 * comparisons, #define/#undef), enough for the cockpit's GLSL and three's chunks.
 */
function preprocess(source, defines) {
    const macros = new Map(Object.entries(defines));
    const evaluate = expression => {
        const literal = expression
            .replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (match, a, b) => (macros.has(a ?? b) ? '1' : '0'))
            .replace(/\b[A-Za-z_]\w*\b/g, name => String(Number(macros.get(name)) || 0));
        assert.ok(/^[\d\s()!<>=&|+\-*/.]*$/.test(literal), `unsupported #if ${expression}`);
        return Boolean(Function(`return (${literal});`)());
    };
    const lines = [];
    const stack = [];
    let active = true;
    for (const line of source.split('\n')) {
        const directive = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
        if (!directive) {
            if (active) lines.push(line);
            continue;
        }
        const [, name, rest] = directive;
        const text = rest.replace(/\/\/.*$/, '').trim();
        if (name === 'if' || name === 'ifdef' || name === 'ifndef') {
            const condition = active && (name === 'if' ? evaluate(text) : macros.has(text.split(/\s/)[0]) === (name === 'ifdef'));
            stack.push({ parent: active, taken: condition });
            active = condition;
        } else if (name === 'elif' || name === 'else') {
            const frame = stack.at(-1);
            active = frame.parent && !frame.taken && (name === 'else' || evaluate(text));
            frame.taken ||= active;
        } else if (name === 'endif') {
            active = stack.pop().parent;
        } else if (active) {
            if (name === 'define') macros.set(/^\w+/.exec(text)[0], text.replace(/^\w+(\([^)]*\))?\s*/, ''));
            if (name === 'undef') macros.delete(text);
            lines.push(line);
        }
    }
    assert.equal(stack.length, 0, 'balanced #if/#endif');
    return lines.join('\n');
}

/**
 * What the linker checks, per define set: every varying the fragment stage
 * reads is written by the vertex stage with the same type and precision,
 * and the mask's identifiers are declared wherever they are used. Returns
 * the active vertex and fragment code.
 */
function assertLinks(material, label) {
    const defines = { ...material.defines, ...(material.vertexColors ? { USE_COLOR: '' } : {}) };
    const [vertex, fragment] = [material.vertexShader, material.fragmentShader]
        .map(stage => preprocess(resolveIncludes(stage), defines).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
    const varyings = code => new Map([...code.matchAll(/^\s*varying\s+(?:(lowp|mediump|highp)\s+)?(\w+)\s+(\w+)\s*;/gm)]
        .map(([, precision = '', type, name]) => [name, `${precision} ${type}`]));
    const written = varyings(vertex);
    for (const [name, type] of varyings(fragment)) {
        assert.equal(written.get(name), type, `${label}: varying ${name} is declared alike in the vertex stage`);
        assert.ok(new RegExp(`\\b${name}(\\.\\w+)?\\s*[+*]?=[^=]`).test(vertex), `${label}: the vertex stage writes ${name}`);
    }
    for (const [stage, code] of [['vertex', vertex], ['fragment', fragment]]) {
        for (const name of ['vLitCoat', 'coatSky', 'lacquer', 'PLATE_ROUGHNESS', 'PLATE_REFLECTION']) {
            if (!new RegExp(`\\b${name}\\b`).test(code)) continue;
            assert.ok(new RegExp(`\\b(?:float|vec3)\\s+${name}\\b`).test(code), `${label}: ${stage} uses ${name} without declaring it`);
        }
    }
    return { vertex, fragment };
}

for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const materials = createCockpitMaterials({ lowPower });
    const solid = SOLID_KINDS.map(kind => materials.get(kind));
    const plain = solid.filter((material, i) => !WOVEN_KINDS.has(SOLID_KINDS[i]));
    solid.forEach((material, i) => {
        const kind = SOLID_KINDS[i];
        assert.equal(material.isShaderMaterial, true, `${tier} ${kind}: a lit ShaderMaterial`);
        assert.equal(materials.get(kind), material, `${tier} ${kind}: one material per kind`);
        assert.equal(material.transparent, true, 'cockpit draws in the late transparent queue');
        assert.equal(material.depthTest, false);
        assert.equal(material.depthWrite, false);
        assert.equal(material.fog, false);
        assert.equal(material.lights, false, 'no scene lights: CSM and the spot pool never touch the cockpit');
        assert.equal(material.toneMapped, true, `${tier} ${kind}: same exposure and curve as the world on every path`);
        assert.equal(material.vertexColors, true);
        assert.equal('COCKPIT_LOW' in material.defines, lowPower, `${tier} ${kind}: Gouraud variant only on low power`);
        assert.ok(!('COCKPIT_MAP' in material.defines) && !('COCKPIT_PANEL_MASK' in material.defines));
        if (WOVEN_KINDS.has(kind)) {
            // The shell's rolled edge and the paddles continue the printed
            // face's weave; their UVs are wheel-local metres.
            assert.ok('COCKPIT_TWILL' in material.defines && 'COCKPIT_UV' in material.defines, `${tier} ${kind}: woven`);
            assert.deepEqual(material.uniforms.uTwillScale.value.toArray(), [...CARBON_TWILL_SCALE], `${tier} ${kind}: twill in metres`);
        } else {
            assert.ok(!('COCKPIT_TWILL' in material.defines));
            // Same GLSL and defines: three builds one program for the plain solid kinds.
            assert.equal(material.vertexShader, plain[0].vertexShader);
            assert.equal(material.fragmentShader, plain[0].fragmentShader);
            assert.deepEqual(material.defines, plain[0].defines, `${tier} ${kind}: shares the solid program`);
        }
        assert.deepEqual(material.uniforms.uSurfaceA.value.toArray(), [...SURFACES[kind].a], `${tier} ${kind}: own response`);
        assert.equal(material.uniforms.uSurfaceD.value.x, VIRTUAL_KINDS.has(kind) ? 1 : 0,
            `${tier} ${kind}: ${VIRTUAL_KINDS.has(kind) ? 'lit at the physical wheel' : 'lit where it is drawn'}`);
        assert.equal(material.uniforms.uKeyColor, materials.uniforms.uKeyColor, 'rig uniforms are shared objects');
        assert.equal(material.uniforms.uGroupFromView, materials.uniforms.uGroupFromView);
        assert.equal(material.uniforms.uWheelPlacement, materials.uniforms.uWheelPlacement);
        assertUniformsFed(material);
        assertLinks(material, `${tier} ${kind}`);
    });
    assert.throws(() => materials.get('chrome'), /Unknown cockpit material kind/);
    // Under the twill a tow's highlight replaces the GGX lobe (mix by
    // anisotropy): a woven surface without fibre strength would lose its sheen.
    for (const kind of [...WOVEN_KINDS, 'tub', 'panel']) assert.ok(SURFACES[kind].c[0] > 0, `${kind}: woven with a fibre highlight`);

    // GLSL guards. dot() of unit vectors can exceed 1 by an ulp and pow() of
    // a negative base is NaN on Metal, Mesa and many mobile drivers; one NaN
    // in the HalfFloat target spreads through UnrealBloom's blur chain.
    const { vertexShader, fragmentShader } = solid[0];
    assert.ok(!/max\(\s*dot\(\s*n,\s*v\s*\)/.test(fragmentShader), 'n·v is never clamped from below only');
    assert.equal(fragmentShader.match(/clamp\( dot\( n, v \), 1e-4, 1\.0 \)/g)?.length, 2, 'both desktop n·v are clamped to [1e-4, 1]');
    assert.ok(/float nv = saturate\( dot\( n, v \) \)/.test(vertexShader), 'the Gouraud n·v is saturated');
    // Light tests start at the nominal eye: the live camera carries head motion.
    assert.ok(!/uGroupFromView\s*\[\s*3\s*\]/.test(vertexShader), 'no light test reads the live camera position');
    assert.ok(/vec3 eye = uEyeGroup;/.test(vertexShader));
    // lowPower keys the floodlight by the opening per fragment, like desktop.
    assert.ok(!/vLitAmbient = [^;]*uFloodColor/.test(vertexShader), 'the floodlight is not folded into the unshadowed ambient');
    assert.ok(/vLitFlood \* floodVisible/.test(fragmentShader));
    closeVector(materials.uniforms.uEyeGroup.value, new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward), 0,
        'the nominal eye is cockpit.js EYE: the onboard eye in the chassis-locked group');

    const tub = materials.tub();
    assert.equal(materials.tub(), tub);
    assert.equal(tub.side, THREE.DoubleSide, 'the lining is seen from inside whatever its winding');
    assert.equal(tub.forceSinglePass, true, 'one pass for a double-sided transparent draw');
    assert.equal(tub.toneMapped, true);
    assert.ok('COCKPIT_TWILL' in tub.defines && !('COCKPIT_MAP' in tub.defines));
    assert.ok(tub.uniforms.uTwill.value?.isDataTexture, 'the tub samples the shared twill');
    assert.deepEqual(tub.uniforms.uTwillScale.value.toArray(), [1, 1], 'the tub weaves in its own UVs');
    assert.equal(materials.get('carbon').uniforms.uTwill.value, tub.uniforms.uTwill.value, 'the woven shell shares the twill');
    assertUniformsFed(tub);
    assertLinks(tub, `${tier} tub`);

    const labels = new THREE.Texture();
    const panel = materials.map('panel', labels);
    assert.equal(materials.map('panel', labels), panel);
    assert.throws(() => materials.map('panel', new THREE.Texture()), /already has a texture/);
    assert.equal(panel.map, labels, 'the printed surface stays reachable as .map');
    assert.equal(panel.uniforms.uMap.value, labels);
    assert.equal(panel.vertexColors, false);
    assert.equal(panel.toneMapped, true);
    assert.ok('COCKPIT_TWILL' in panel.defines && 'COCKPIT_MAP' in panel.defines);
    assert.deepEqual(panel.uniforms.uTwillScale.value.toArray(), [...PANEL_TWILL_SCALE]);
    assert.equal(panel.uniforms.uTwill.value, tub.uniforms.uTwill.value, 'one twill texture for tub and panel');
    assertUniformsFed(panel);
    // The mask is opt-in and fixed at creation: another would be another program.
    assert.ok(!('COCKPIT_PANEL_MASK' in panel.defines), 'without the option the canvas alpha means nothing');
    assert.ok(!/vLitCoat|PLATE_/.test(Object.values(assertLinks(panel, `${tier} panel`)).join('\n')), 'the unmasked panel keeps the lacquer path');
    assert.throws(() => materials.map('panel', labels, { mask: true }), /without a material mask/);
    assert.throws(() => materials.map('display', new THREE.Texture(), { mask: true }), /takes no material mask/);
    assert.throws(() => createCockpitLighting().createSurfaceMaterial('panel', { mask: true }), /needs a map/);

    // COCKPIT_PANEL_MASK: canvas alpha 1 is lacquered twill, 0.5 the matte
    // printed plate. Low power carries the coat's sky reflection in its own
    // varying, so the mask can take it away per fragment.
    const maskedSet = createCockpitMaterials({ lowPower });
    const printed = new THREE.Texture();
    const masked = maskedSet.map('panel', printed, { mask: true });
    assert.equal(maskedSet.map('panel', printed, { mask: true }), masked);
    assert.throws(() => maskedSet.map('panel', printed), /with a material mask/);
    assert.ok(['COCKPIT_PANEL_MASK', 'COCKPIT_MAP', 'COCKPIT_TWILL'].every(name => name in masked.defines));
    assert.equal('COCKPIT_LOW' in masked.defines, lowPower);
    assert.deepEqual(masked.uniforms.uTwillScale.value.toArray(), [...PANEL_TWILL_SCALE]);
    assertUniformsFed(masked);
    const maskedCode = assertLinks(masked, `${tier} masked panel`);
    for (const stage of ['vertex', 'fragment']) {
        assert.equal(/varying mediump vec3 vLitCoat;/.test(maskedCode[stage]), lowPower, `${tier}: the coat varying exists only on the Gouraud tier (${stage})`);
    }
    assert.equal(/vLitAdd \+= coatSky/.test(maskedCode.vertex), false, 'masked: the coat is not folded into the unmasked add');
    assert.ok(/lacquer = saturate\( label\.a \* 2\.0 - 1\.0 \)/.test(maskedCode.fragment), 'alpha 0.5 is the plate, 1 the lacquer');
    assert.ok(/paint = max\( paint, 1\.0 - lacquer \)/.test(maskedCode.fragment), 'no weave or fibre highlight on the plate');
    if (!lowPower) {
        assert.ok(/coat \*= lacquer/.test(maskedCode.fragment) && /s\.coat = coat;/.test(maskedCode.fragment), 'desktop: no clear coat on the plate');
    }
    const maskedDisposed = [];
    masked.addEventListener('dispose', () => maskedDisposed.push(masked));
    maskedSet.dispose();
    assert.equal(maskedDisposed.length, 1, 'the masked panel is disposed once');

    const screen = materials.map('display', new THREE.Texture());
    assert.equal(screen.isMeshBasicMaterial, true);
    assert.equal(screen.toneMapped, false, 'the self-lit screen keeps display values');
    const emissive = materials.get('emissive');
    assert.equal(emissive.toneMapped, false, 'emitters are unlit');
    // Colour blends like NormalBlending; alpha is written 0: the grade pass's
    // cockpit coverage mask (postfx.js), on every cockpit layer.
    for (const material of [...solid, tub, panel, screen, emissive]) {
        for (const [key, value] of Object.entries(COVERAGE_BLENDING)) {
            assert.equal(material[key], value, `${tier} ${material.name || material.type}: ${key}`);
        }
    }
    assert.equal(COVERAGE_BLENDING.blendSrc, THREE.SrcAlphaFactor);
    assert.equal(COVERAGE_BLENDING.blendDst, THREE.OneMinusSrcAlphaFactor);
    // postfx.js's coverage contract: an opaque layer writes alpha 0, a fading
    // glow lowers it only as much as it hides.
    assert.ok(COVERAGE_BLENDING.blendSrcAlpha === THREE.ZeroFactor && COVERAGE_BLENDING.blendDstAlpha === THREE.OneMinusSrcAlphaFactor,
        'ZeroFactor is truthy, so WebGLState keeps it instead of falling back to the colour factors');
    assert.equal(emissive.vertexColors, true);
    assert.deepEqual(Object.keys(emissive.uniforms), ['uHdrClamp'], 'emitters never read the light rig');
    assert.ok(!('COCKPIT_LOW' in emissive.defines), 'the HDR clamp is a uniform: one emissive program per tier');
    assertUniformsFed(emissive);
    assertLinks(emissive, `${tier} emissive`);

    const twill = tub.uniforms.uTwill.value;
    assert.equal(twill.image.width, 128);
    assert.equal(twill.image.height, 128);
    assert.equal(twill.format, THREE.RGBAFormat);
    assert.equal(twill.type, THREE.UnsignedByteType);
    assert.equal(twill.colorSpace, THREE.NoColorSpace, 'fibre data, not colour');
    assert.equal(twill.wrapS, THREE.RepeatWrapping);
    assert.equal(twill.wrapT, THREE.RepeatWrapping);
    assert.equal(twill.generateMipmaps, true, 'distant weave averages to satin');
    assert.equal(twill.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(twill.anisotropy, lowPower ? 1 : 4);

    const disposed = new Map();
    const resources = [...solid, tub, panel, screen, emissive, twill];
    for (const resource of resources) resource.addEventListener('dispose', () => disposed.set(resource, (disposed.get(resource) ?? 0) + 1));
    materials.dispose();
    materials.dispose();
    assert.ok(resources.every(resource => disposed.get(resource) === 1), `${tier}: every material and the twill disposed once`);
    assert.throws(() => materials.get('carbon'), /after dispose/);
    assert.throws(() => materials.tub(), /after dispose/);
    materials.setLightRig({});
    assert.equal(materials.lightRig, null);
    materials.setTuning({ ambientFloor: 1 });
    materials.update({}, 1 / 60);
}

// ── The coverage mask stays off the page on every path without a composer ───
{
    // Every cockpit layer lowers alpha (COVERAGE_BLENDING) and only the
    // composer's scene target decodes it. three r180 always gives the canvas
    // an alpha channel, so on the direct, lightweightAa and rescue paths Game
    // switches the mask off (setCoverageMask); otherwise the page, and
    // canvas.toBlob photos, get the cockpit at alpha 0.
    const COLOUR_KEYS = ['blending', 'blendEquation', 'blendSrc', 'blendDst', 'blendEquationAlpha', 'blendSrcAlpha'];
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const cockpit = createCockpit({ lowPower });
        const layers = new Set();
        cockpit.group.traverse(object => {
            for (const material of [object.material].flat()) {
                if (isCoverageMaterial(material)) layers.add(material);
            }
        });
        assert.ok(layers.size >= 5, `${tier}: the cockpit's layers are found by their blend state (${layers.size})`);
        assert.ok([...layers].some(material => material.isMeshBasicMaterial),
            `${tier}: the display screen, which cockpitMaterials builds from COVERAGE_BLENDING itself, switches too`);
        const versions = new Map([...layers].map(material => [material, material.version]));
        assert.equal(setCoverageMask(cockpit.group, false), layers.size, `${tier}: every layer switches off`);
        for (const material of layers) {
            assert.equal(material.blendDstAlpha, THREE.OneFactor, `${tier} ${material.name || material.type}: keeps destination alpha`);
            for (const key of COLOUR_KEYS) {
                assert.equal(material[key], COVERAGE_BLENDING[key], `${tier} ${material.name || material.type}: ${key} unchanged`);
            }
            assert.equal(material.version, versions.get(material), `${tier}: blend state only, no program rebuild`);
            assert.ok(isCoverageMaterial(material), 'still a cockpit layer, so the composer path can switch it back');
        }
        assert.equal(setCoverageMask(cockpit.group, false), 0, `${tier}: idempotent`);
        assert.equal(setCoverageMask(cockpit.group, true), layers.size, `${tier}: every layer switches back on`);
        assert.ok([...layers].every(material => material.blendDstAlpha === COVERAGE_BLENDING.blendDstAlpha));
        cockpit.dispose();
    }
    assert.equal(setCoverageMask(null, false), 0);
    // Other blending is never taken for a layer: bloom's composite (postfx.js
    // preserveSceneAlpha) keeps alpha with an additive colour add.
    const additive = new THREE.MeshBasicMaterial({
        blending: THREE.CustomBlending, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    assert.equal(isCoverageMaterial(additive), false);
    assert.equal(isCoverageMaterial(new THREE.MeshBasicMaterial({ transparent: true })), false);

    // Game: the mask follows the composer, set on both of #setupComposer's
    // branches (the direct/lightweightAa return and the composer build).
    const game = readFileSync(join(ROOT, 'resources/js/game/Game.js'), 'utf8');
    assert.match(game, /#applyCoverageMask\(\) \{\s*setCoverageMask\(this\.cockpit\?\.group, Boolean\(this\.composer\)\);\s*\}/,
        'Game.js: the mask must follow Boolean(this.composer)');
    const setup = game.match(/\n    #setupComposer\(\) \{[\s\S]*?\n    \}\n/);
    assert.ok(setup, 'Game.js: #setupComposer not found');
    assert.equal(setup[0].split('this.#applyCoverageMask();').length - 1, 2, 'Game.js: both #setupComposer branches set the mask');
    // Step 7 W2.1: once the cockpit comes from its lazy chunk, the constructor's
    // #setupComposer runs before there is a cockpit, so the first mask is
    // #attachCockpit's: after the build, its light rig, its shading tier and
    // the visor overlay, the last layers the halo gains. Without that call a
    // phone's, desktop Low's or rescue's cockpit draws with zero alpha (seen
    // through on the page, black in canvas.toBlob photos).
    if (/\bimport\(\s*'\.\/cockpitChunk\.js'\s*\)/.test(game)) {
        const attach = game.match(/\n    #attachCockpit\(module\) \{[\s\S]*?\n    \}\n/);
        assert.ok(attach, 'Game.js: #attachCockpit not found');
        let at = 0;
        for (const step of ['module.createCockpit(', 'this.cockpit.setLightRig(this.cockpitLightRig);', 'this.#applyCockpitShading();',
            'this.#ensureVisorOverlay();', 'this.#applyCoverageMask();']) {
            const next = attach[0].indexOf(step, at);
            assert.ok(next >= 0, `Game.js #attachCockpit: ${step} missing or out of order`);
            at = next + step.length;
        }
    }
    assert.doesNotMatch(game, /context: create\w*Context\(/, 'Game.js: three creates the context (alpha: true, its defaults)');
}

// ── Live shading tier: a desktop set drops to the Gouraud variant and back ──
{
    const desktop = createCockpitMaterials();
    const low = createCockpitMaterials({ lowPower: true });
    const lit = set => [...SOLID_KINDS.map(kind => set.get(kind)), set.tub(), set.map('panel', new THREE.Texture())];
    const before = lit(desktop);
    const lowTier = lit(low);
    const versions = before.map(material => material.version);
    assert.equal(desktop.lowShading, false);
    assert.equal(desktop.setLowShading(true), true, 'the switch reports a change');
    assert.equal(desktop.lowShading, true);
    assert.equal(desktop.setLowShading(true), false, 'asking again changes nothing');
    before.forEach((material, i) => {
        assert.ok(material.version > versions[i], `${material.name}: needsUpdate after the switch`);
        // The switched program is exactly the low-power tier's: same GLSL and defines.
        const twin = lowTier[i];
        assert.equal(material.vertexShader, twin.vertexShader);
        assert.equal(material.fragmentShader, twin.fragmentShader);
        assert.deepEqual({ ...material.defines }, { ...twin.defines }, `${material.name}: the low-power program`);
        assertUniformsFed(material);
    });
    // A kind first asked for after the switch is born on the current tier.
    const late = createCockpitMaterials();
    late.setLowShading(true);
    assert.ok('COCKPIT_LOW' in late.get('fabric').defines);
    late.dispose();
    const emissive = desktop.get('emissive');
    assert.ok(!('COCKPIT_LOW' in emissive.defines), 'emitters have one program on every tier');
    const settled = before.map(material => material.version);
    assert.equal(desktop.setLowShading(false), true);
    before.forEach((material, i) => {
        assert.ok(!('COCKPIT_LOW' in material.defines) && material.version > settled[i], `${material.name}: back to per-pixel`);
    });
    // The masked panel switches too, to exactly the low-power masked program.
    const maskedDesktop = createCockpitMaterials();
    const maskedLow = createCockpitMaterials({ lowPower: true });
    const switchedPlate = maskedDesktop.map('panel', new THREE.Texture(), { mask: true });
    const lowPlate = maskedLow.map('panel', new THREE.Texture(), { mask: true });
    maskedDesktop.setLowShading(true);
    assert.deepEqual({ ...switchedPlate.defines }, { ...lowPlate.defines }, 'the switched masked panel is the low-power masked program');
    assertLinks(switchedPlate, 'switched masked panel');
    maskedDesktop.setLowShading(false);
    assert.ok('COCKPIT_PANEL_MASK' in switchedPlate.defines && !('COCKPIT_LOW' in switchedPlate.defines), 'and back, keeping its mask');
    maskedDesktop.dispose();
    maskedLow.dispose();
    // Phones stay on Gouraud whatever is asked: their geometry is built for it.
    assert.equal(low.setLowShading(false), false);
    assert.equal(low.lowShading, true);
    assert.ok(lowTier.every(material => 'COCKPIT_LOW' in material.defines));
    // The Gouraud terms travel as mediump: radiance fits FP16.
    assert.ok(/varying mediump vec3 vLitKey;/.test(before[0].vertexShader) && /varying mediump vec3 vLitKey;/.test(before[0].fragmentShader));
    desktop.dispose();
    assert.equal(desktop.setLowShading(true), false, 'quiet after dispose');
    low.dispose();
}

// ── Rigs and the onboard mount shared by the sections below ───────────────

function sunDirection(elevation, azimuthFromBehind) {
    const e = THREE.MathUtils.degToRad(elevation);
    const a = THREE.MathUtils.degToRad(azimuthFromBehind);
    return new THREE.Vector3(-Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}
/** Representative rigs, built like the Game.js recipe (Monaco day, Bahrain night). */
const RIGS = {
    day: () => ({
        sunDirection: sunDirection(52, 20),
        sunColor: new THREE.Color(0xfff0d0).multiplyScalar(2.2),
        hemisphereSky: new THREE.Color(0xd6e0ea).multiplyScalar(0.39),
        hemisphereGround: new THREE.Color(0x6e7060).multiplyScalar(0.3),
        fillDirection: null, fillColor: null, spotLights: [],
        environmentIntensity: 0.5, exposure: 0.857, tunnel: 0, wet: 0, night: 0,
        skyZenith: new THREE.Color(0.42, 0.62, 1), skyHorizon: new THREE.Color(1.05, 1.12, 1.2),
    }),
    night: () => ({
        sunDirection: sunDirection(56, 60),
        sunColor: new THREE.Color(0xd8e6ff).lerp(new THREE.Color(0xf5f1e8), 0.42).multiplyScalar(1.89 * 0.7),
        hemisphereSky: new THREE.Color(0xc4c9d0).multiplyScalar(0.95),
        hemisphereGround: new THREE.Color(0x898b8e).multiplyScalar(0.95),
        fillDirection: new THREE.Vector3(0.3, 0.8, -0.5).normalize(), fillColor: new THREE.Color(0xe4e7e9).multiplyScalar(0.68),
        spotLights: [],
        environmentIntensity: 0.25, exposure: 0.774, tunnel: 0, wet: 0, night: 1,
        skyZenith: new THREE.Color(0.004, 0.006, 0.014), skyHorizon: new THREE.Color(0.01, 0.012, 0.02),
    }),
};
RIGS.dayAhead = () => ({ ...RIGS.day(), sunDirection: sunDirection(40, 170) });
RIGS.tunnel = () => ({ ...RIGS.day(), tunnel: 1, exposure: 0.857 * 0.62 });
/**
 * Three circuits as the game itself fills the rig with visuals v2 (numbers of
 * createAtmosphere on sky_2k.hdr, a phone's on its procedural sky, the night
 * key and fill of nightLights): Monza, where W7-D6 is read on the lab's Ultra
 * frame; the Red Bull Ring, the bluest day and the hardest sun; Jeddah, where
 * a glove stands out most against the tub.
 */
const circuitDay = (sunColor, elevation, hemisphereSky, zenith, horizon, exposure) => ({
    ...RIGS.day(),
    sunDirection: sunDirection(elevation, 20), sunColor: new THREE.Color(...sunColor),
    hemisphereSky: new THREE.Color(...hemisphereSky), hemisphereGround: new THREE.Color(0.0145, 0.03, 0.0075),
    skyZenith: new THREE.Color(...zenith), skyHorizon: new THREE.Color(...horizon), exposure, weatherLit: true,
});
RIGS.monza = () => circuitDay([1.782, 1.3553, 0.7737], 24, [0.1681, 0.1929, 0.2246], [0.3604, 0.4893, 0.7079], [0.6426, 0.7304, 0.8068], 0.686);
RIGS.redBullRing = () => circuitDay([2.128, 1.9611, 1.6509], 44, [0.1779, 0.2064, 0.2495], [0.3604, 0.4893, 0.7079], [0.6281, 0.7289, 0.8649], 0.84);
RIGS.redBullRingPhone = () => circuitDay([2.128, 1.9611, 1.6509], 44, [0.4123, 0.5159, 0.6034], [0.9952, 1.5072, 2.0603], [1.7368, 2.0732, 2.2758], 0.84);
RIGS.jeddah = () => ({
    ...RIGS.night(),
    sunDirection: sunDirection(58, 60), sunColor: new THREE.Color(1.1002, 1.1537, 1.2659),
    hemisphereSky: new THREE.Color(0.5244, 0.5549, 0.5992), hemisphereGround: new THREE.Color(0.2377, 0.2453, 0.257),
    fillDirection: sunDirection(58, 240), fillColor: new THREE.Color(0.5497, 0.5661, 0.5773),
    skyZenith: new THREE.Color(0.0915, 0.0855, 0.0765), skyHorizon: new THREE.Color(0.0484, 0.0421, 0.0568), exposure: 0.792,
});

/** 16:9 at the onboard default horizontal FOV (camera.js). */
const ASPECT = 16 / 9;
const verticalFov = fovH => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / ASPECT));
const PITCH = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
const UNPITCH = PITCH.clone().invert();
/** Chassis nose-up in the world: the attitude the rigs below were tuned in (0.02 rad plus the first 3° pitch). */
const CHASSIS_NOSE_UP = THREE.MathUtils.degToRad(3);

/**
 * The onboard pose (contract K4): group at the design eye, camera ONBOARD_EYE
 * away and pitched camera.js's onboardPitch below the chassis. The chassis
 * keeps its attitude in the world whatever the pitch, as in the game (the
 * car stands on the road, the head looks down): the sun, the opening's
 * shadow and the survey below do not move with a pitch retune. `headYaw`
 * (rad, + to the driver's left) turns the head inside the chassis-locked
 * cockpit, as camera.js's look-to-apex does.
 */
function mountCockpit(lowPower, yaw = 0, fovH = CHASE_TUNING.onboardFovH, options = {}) {
    const { headYaw = 0, ...cockpitOptions } = options;
    const cockpit = createCockpit({ lowPower, ...cockpitOptions });
    const fov = verticalFov(fovH);
    const camera = new THREE.PerspectiveCamera(fov, ASPECT, 0.045, 2000);
    camera.position.set(310, 4, -120);
    camera.rotation.order = 'YXZ';
    const head = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), headYaw);
    camera.quaternion.setFromEuler(new THREE.Euler(0.02 + CHASSIS_NOSE_UP, yaw, 0.01, 'YXZ')).multiply(head).multiply(UNPITCH);
    camera.add(cockpit.group);
    cockpit.group.quaternion.copy(PITCH).multiply(head.clone().invert());
    cockpit.group.position.set(ONBOARD_EYE.side, -ONBOARD_EYE.lift, ONBOARD_EYE.forward).applyQuaternion(cockpit.group.quaternion);
    const telemetry = { aspect: ASPECT, fov, hasModel: true, camera, speedKph: 180, gear: 5, rpm: 10500 };
    return { cockpit, camera, telemetry };
}
function settle(cockpit, telemetry, frames = 40) {
    for (let i = 0; i < frames; i++) cockpit.update(telemetry, 0.25);
}

// ── No per-frame allocations ─────────────────────────────────────────────────

/**
 * Counts three.js math objects constructed while `run` executes. Their
 * constructors assign a type flag (`Vector3.prototype.isVector3 = true`,
 * `this.isColor = true`); an accessor on the prototype turns that assignment
 * into a counter, so `new THREE.Vector3()` is caught, not only clone().
 */
function countConstructions(run) {
    const flags = [
        [THREE.Vector2, 'isVector2'], [THREE.Vector3, 'isVector3'], [THREE.Vector4, 'isVector4'], [THREE.Color, 'isColor'],
        [THREE.Matrix3, 'isMatrix3'], [THREE.Matrix4, 'isMatrix4'], [THREE.Quaternion, 'isQuaternion'], [THREE.Euler, 'isEuler'],
    ];
    const counts = {};
    const saved = flags.map(([type, flag]) => [type, flag, Object.getOwnPropertyDescriptor(type.prototype, flag)]);
    for (const [type, flag] of flags) {
        Object.defineProperty(type.prototype, flag, {
            configurable: true,
            get: () => true,
            set() { counts[type.name] = (counts[type.name] ?? 0) + 1; },
        });
    }
    try {
        run();
    } finally {
        // Instances built inside the window hold no own flag: keep it on the prototype.
        for (const [type, flag, descriptor] of saved) {
            Object.defineProperty(type.prototype, flag, descriptor ?? { value: true, writable: true, configurable: true });
        }
    }
    return counts;
}

{
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    const newSpace = () => v8.getHeapSpaceStatistics().find(space => space.space_name === 'new_space').space_used_size;
    const { cockpit, camera, telemetry } = mountCockpit(false);
    const scene = new THREE.Scene();
    scene.add(camera);
    const spots = [0, 1, 2, 3].map(i => {
        const light = new THREE.SpotLight(0xffffff, 300, 82, 0.55, 0.72, 1.5);
        light.position.set(300 + i * 20, 14, -120);
        scene.add(light, light.target);
        return light;
    });
    const rig = { ...RIGS.night(), spotLights: spots };
    cockpit.setLightRig(rig);
    const materials = cockpit.materials;
    const context = { group: cockpit.group, steeringWheel: cockpit.steeringWheel, camera, telemetry };
    const frame = i => {
        camera.rotation.y = i * 0.001;
        materials.update(context, 1 / 60);
    };
    // What remains is V8 boxing doubles once the update runs optimised
    // (Maglev boxes every double argument; TurboFan, which a game reaches
    // within seconds, keeps a few): no arrays, closures or objects per frame
    // or per floodlight. Warm until TurboFan takes over, as a real session does.
    const frames = 500;
    const churn = () => {
        gc();
        const before = newSpace();
        for (let i = 0; i < frames; i++) frame(i);
        return (newSpace() - before) / frames;
    };
    const steadyChurn = spotLights => {
        rig.spotLights = spotLights;
        let best = Infinity;
        for (let attempt = 0; attempt < 3 && best >= 400; attempt++) {
            for (let i = 0; i < 20000; i++) frame(i);
            best = Math.min(best, churn());
        }
        return best;
    };
    const withoutSpots = steadyChurn([]);
    const withSpots = steadyChurn(spots);
    assert.ok(withSpots < 800, `materials.update churns ${withSpots.toFixed(0)} bytes per frame`);
    assert.ok((withSpots - withoutSpots) / spots.length < 64,
        `each floodlight churns ${((withSpots - withoutSpots) / spots.length).toFixed(0)} bytes per frame (a Vector3 is ~70)`);

    // Counted last: the counting accessors reshape three's prototypes, which
    // deoptimises the math code and would inflate the churn measured above.
    const probe = countConstructions(() => [new THREE.Vector3(), new THREE.Color(), new THREE.Matrix4(), new THREE.Euler()]);
    assert.deepEqual(probe, { Vector3: 1, Color: 1, Matrix4: 1, Euler: 1 }, 'the construction counter sees every class');
    const built = countConstructions(() => { for (let i = 0; i < 200; i++) frame(i); });
    assert.deepEqual(built, {}, 'materials.update constructs no three.js object, with floodlights');
    const fallback = countConstructions(() => {
        cockpit.setLightRig(null);
        for (let i = 0; i < 20; i++) frame(i);
        cockpit.setLightRig(rig);
    });
    assert.deepEqual(fallback, {}, 'nor does the no-rig fallback');
    cockpit.dispose();
}

// ── The tear-off's kinds: the free glove (fabricFree) and the film ─────────
{
    const SHARED_FLAGS = ['transparent', 'depthTest', 'depthWrite', 'fog', 'lights', 'toneMapped', 'vertexColors', 'side',
        'forceSinglePass', ...Object.keys(COVERAGE_BLENDING)];
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const materials = createCockpitMaterials({ lowPower });
        const fabric = materials.get('fabric');
        const free = materials.get('fabricFree');
        assert.equal(materials.get('fabricFree'), free, `${tier}: one free-glove material`);
        assert.notEqual(free, fabric);
        assert.equal(free.isShaderMaterial, true);
        assert.equal(free.name, 'cockpit-fabric-free');
        // fabricFree is fabric with COCKPIT_SMEAR: same GLSL, one more define,
        // the same flags and the rig's shared uniforms.
        assert.equal(free.vertexShader, fabric.vertexShader, `${tier}: fabricFree runs fabric's GLSL`);
        assert.equal(free.fragmentShader, fabric.fragmentShader);
        const { COCKPIT_SMEAR: smearDefine, ...otherDefines } = free.defines;
        assert.equal(smearDefine, '', `${tier}: fabricFree adds COCKPIT_SMEAR`);
        assert.deepEqual(otherDefines, { ...fabric.defines }, `${tier}: and no other define`);
        for (const key of SHARED_FLAGS) assert.equal(free[key], fabric[key], `${tier} fabricFree.${key} as fabric`);
        assert.deepEqual(Object.keys(free.uniforms).sort(), Object.keys(fabric.uniforms).sort());
        for (const [name, uniform] of Object.entries(free.uniforms)) {
            if (name in materials.uniforms) {
                assert.equal(uniform, materials.uniforms[name], `${tier}: ${name} is the shared rig uniform`);
            } else if (uniform.value?.isVector4 || uniform.value?.isVector3) {
                // Its own surface response, uSurfaceD (light placement) and uSmear: equal to fabric's at rest.
                assert.notEqual(uniform, fabric.uniforms[name], `${tier}: ${name} is the free glove's own`);
                assert.deepEqual(uniform.value.toArray(), fabric.uniforms[name].value.toArray(), `${tier}: ${name} equals fabric's at rest`);
            }
        }
        assert.equal(free.uniforms.uSmear.value.lengthSq(), 0, `${tier}: no smear at rest`);
        assert.equal(free.uniforms.uSurfaceD.value.x, 1, `${tier}: at rest lit at the physical wheel, like fabric`);
        assertUniformsFed(free);
        const code = assertLinks(free, `${tier} fabricFree`);
        const plain = assertLinks(fabric, `${tier} fabric`);
        assert.ok(/mvPosition\.xyz -= smearCross \* smear;/.test(code.vertex) && /vSmear = smear;/.test(code.vertex), `${tier}: the smear displaces the trailing side`);
        // Only the motion across the sight line, faded in with its size on
        // screen (the review's ghost: a hand reaching away from the eye faded
        // 65% while it hardly moved on screen).
        assert.ok(/vec3 smearCross = uSmear - smearRay \* dot\( uSmear, smearRay \);/.test(code.vertex), `${tier}: the smear drops its part along the sight line`);
        assert.ok(code.vertex.includes(`smoothstep( ${SMEAR_FADE.from.toFixed(4)}, ${SMEAR_FADE.to.toFixed(4)}, smearScreen )`)
            && /projectionMatrix\[ 1 \]\[ 1 \]/.test(code.vertex) && !/step\( 1e-6/.test(code.vertex), `${tier}: the fade grows with the on-screen motion, no switch`);
        assert.ok(SMEAR_FADE.from > 0 && SMEAR_FADE.to > SMEAR_FADE.from && SMEAR_FADE.alpha === 0.65);
        assert.ok(/alpha -= 0\.65 \* vSmear;/.test(code.fragment), `${tier}: and fades it`);
        assert.ok(!/uSmear|vSmear/.test(plain.vertex + plain.fragment), `${tier}: without COCKPIT_SMEAR not a trace of it`);
        assert.ok(code.vertex.indexOf('vec3 n = normalize( normalMatrix * normal );') < code.vertex.indexOf('vec4 mvPosition'),
            `${tier}: the normal is known before the position it displaces`);
        assert.ok(code.vertex.indexOf('mvPosition.xyz -= smearCross') < code.vertex.indexOf('gl_Position = projectionMatrix * mvPosition'),
            `${tier}: the smear moves the drawn vertex`);

        const film = materials.get('film');
        assert.equal(materials.get('film'), film, `${tier}: one film material`);
        assert.equal(film.isMeshBasicMaterial, true, 'the film is unlit');
        assert.equal(film.name, 'cockpit-film');
        assert.equal(film.vertexColors, true, 'RGBA vertex colours');
        assert.equal(film.side, THREE.DoubleSide);
        assert.equal(film.toneMapped, true, 'tone-mapped with the world');
        assert.equal(film.transparent, true);
        assert.equal(film.depthTest, false);
        assert.equal(film.depthWrite, false);
        assert.equal(film.fog, false);
        assert.equal(film.forceSinglePass, true, 'one pass for a double-sided transparent draw');
        for (const [key, value] of Object.entries(COVERAGE_BLENDING)) assert.equal(film[key], value, `${tier} film: ${key}`);

        if (!lowPower) {
            // The live tier switch takes the free glove along.
            materials.setLowShading(true);
            assert.ok('COCKPIT_LOW' in free.defines && 'COCKPIT_SMEAR' in free.defines, 'the switched free glove keeps its smear');
            assertLinks(free, 'switched fabricFree');
            materials.setLowShading(false);
            assert.ok(!('COCKPIT_LOW' in free.defines) && 'COCKPIT_SMEAR' in free.defines);
        }
        const disposed = [];
        for (const material of [free, film]) material.addEventListener('dispose', () => disposed.push(material));
        materials.dispose();
        assert.equal(disposed.length, 2, `${tier}: fabricFree and film are disposed with the set`);
        assert.throws(() => materials.get('fabricFree'), /after dispose/);
    }

    // uHandSides (shared, x left, y right) scales each glove's shadow on the
    // wheel: a point in the left glove's shadow is lit once that hand is off.
    {
        const { cockpit, telemetry } = mountCockpit(false);
        cockpit.setLightRig(RIGS.day());
        settle(cockpit, telemetry, 4);
        const u = cockpit.materials.uniforms;
        assert.deepEqual(u.uHandSides.value.toArray(), [1, 1], 'both gloves cast at rest');
        for (const kind of SOLID_KINDS) assert.equal(cockpit.materials.get(kind).uniforms.uHandSides, u.uHandSides, `${kind}: shared uHandSides`);
        const key = u.uKeyDirHand.value.clone().normalize();
        const centre = new THREE.Vector3(-u.uHandCenter.value.x, u.uHandCenter.value.y, u.uHandCenter.value.z);
        const behind = centre.addScaledVector(key, -2 * Math.max(...u.uHandRadii.value.toArray()));
        const position = behind.applyMatrix4(u.uHandFromView.value.clone().invert());
        const sample = { albedo: [0.3, 0.3, 0.3], normal: u.uKeyDir.value.toArray(), position: position.toArray(), kind: 'rubber' };
        const shaded = luminance(shadeReference(u, sample, { lowPower: false }));
        u.uHandSides.value.set(0, 1);
        const left = luminance(shadeReference(u, sample, { lowPower: false }));
        u.uHandSides.value.set(1, 0);
        const right = luminance(shadeReference(u, sample, { lowPower: false }));
        u.uHandSides.value.set(1, 1);
        assert.ok(left > shaded * 1.05, `the left glove's shadow leaves the wheel with it (${shaded.toFixed(4)} → ${left.toFixed(4)})`);
        close(right, shaded, 1e-12, 'the right glove\'s side leaves the left shadow alone');
        cockpit.dispose();
    }

    // The tear-off drives the free glove's uniforms: no smear and the wheel's
    // light placement at rest and at t = 0 and TEAR_OFF.total.
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const { cockpit, telemetry } = mountCockpit(lowPower, 0, CHASE_TUNING.onboardFovH, { tearOffFactory: createTearOff });
        const gesture = createGesture();
        cockpit.setTearOff(gesture);
        cockpit.setLightRig(RIGS.day());
        const u = cockpit.materials.uniforms;
        const free = cockpit.materials.get('fabricFree').uniforms;
        const frame = t => {
            gesture.t = t;
            cockpit.update(telemetry, 1 / 60);
        };
        settle(cockpit, telemetry, 4);
        assert.equal(free.uSmear.value.lengthSq(), 0, `${tier}: uSmear is 0 at rest`);
        assert.equal(free.uSurfaceD.value.x, 1, `${tier}: uSurfaceD.x is 1 at rest`);
        gesture.active = true;
        frame(0);
        assert.equal(free.uSurfaceD.value.x, 1, `${tier}: uSurfaceD.x is 1 at t = 0`);
        assert.equal(free.uSmear.value.lengthSq(), 0, `${tier}: nothing to smear on the first frame`);
        frame(0.3);
        // In view on its way up it keeps the wheel's light (review r3: the
        // placement moves only while the glove is out of view).
        assert.equal(free.uSurfaceD.value.x, 1, `${tier}: a glove in view is lit like the wheel's`);
        assert.ok(free.uSmear.value.length() > 0 && free.uSmear.value.length() <= 0.06 + 1e-9, `${tier}: a moving glove smears, capped`);
        assert.equal(u.uHandSides.value.x, lowPower ? 1 : 0, `${tier}: its shadow leaves the wheel (desktop; low power has none)`);
        frame(0.46);
        assert.ok(free.uSurfaceD.value.x < 1, `${tier}: at the helmet the glove is lit where it is (${free.uSurfaceD.value.x.toFixed(3)})`);
        frame(TEAR_OFF.total - 1e-9);
        assert.ok(Math.abs(free.uSurfaceD.value.x - 1) < 1e-6, `${tier}: uSurfaceD.x is 1 at t = ${TEAR_OFF.total}`);
        frame(TEAR_OFF.total);
        assert.equal(free.uSurfaceD.value.x, 1);
        assert.equal(free.uSmear.value.lengthSq(), 0, `${tier}: back on the wheel, no smear`);
        assert.equal(u.uHandSides.value.x, 1);
        cockpit.dispose();
    }
}

// ── Twill weave ──────────────────────────────────────────────────────────────

{
    const twill = createTwillTexture();
    const data = twill.image.data;
    const texel = (x, y, channel) => data[(((y % 128) * 128) + (x % 128)) * 4 + channel];
    let sum = 0;
    for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 128; x++) {
            const orientation = texel(x, y, 0);
            assert.ok(orientation === 0 || orientation === 255, 'fibre orientation is binary at the base mip');
            assert.equal(orientation, texel(x - (x % 8), y - (y % 8), 0), 'one orientation per 8-texel tow');
            assert.equal(orientation, texel(x + 8, y + 8, 0), '2x2 twill: the rib steps one tow per row');
            const [g, b, a] = [1, 2, 3].map(channel => texel(x, y, channel) / 255);
            sum += (1 - 0.22 * b) * (0.95 + 0.1 * g) * (0.93 + 0.14 * a);
        }
    }
    close(sum / (128 * 128), TWILL_ALBEDO_MEAN, 1e-9, 'the weave keeps the average tone (shader divides by the mean)');
    const warp = [...Array(128 * 128).keys()].filter(i => data[i * 4] === 0).length / (128 * 128);
    close(warp, 0.5, 1e-9, 'warp and weft tows cover half the tile each');
    twill.dispose();
}

// ── Tub opening fitted to the P26 edge ───────────────────────────────────────

{
    const rimAt = z => TUB_OPENING.height + TUB_OPENING.slope * z;
    // The front edge runs straight across ±straight, then a quarter ellipse
    // rounds it into the sides (the P26's R150 front corners).
    const halfWidthAt = z => {
        const corner = Math.max(TUB_OPENING.front + TUB_OPENING.rounding - z, 0) / TUB_OPENING.rounding;
        return TUB_OPENING.straight + (TUB_OPENING.halfWidth - TUB_OPENING.straight) * Math.sqrt(Math.max(1 - corner * corner, 0));
    };
    // The rim plane runs through the coaming; aft of its rear end the edge
    // climbs the headrest's ramp, above the plane (the headrest and the
    // driver occlude there).
    let ramp = 0;
    for (const [x, y, z] of COCKPIT_OPENING) {
        const groupZ = DESIGN_EYE_BODY.z - z;
        if (groupZ > TUB_OPENING.rear + 1e-9) {
            assert.ok(y - DESIGN_EYE_BODY.y > rimAt(groupZ) + 0.003, `the headrest's ramp at z ${groupZ.toFixed(3)} rises over the rim plane`);
            ramp++;
        } else {
            close(rimAt(groupZ), y - DESIGN_EYE_BODY.y, 0.003, `rim height at z ${groupZ.toFixed(3)}`);
        }
        if (groupZ <= TUB_OPENING.front + 0.0005) {
            assert.ok(Math.abs(x - DESIGN_EYE_BODY.x) <= TUB_OPENING.straight + 1e-9, `the front edge at x ${x} is straight`);
        } else {
            close(halfWidthAt(groupZ), Math.abs(x - DESIGN_EYE_BODY.x), 0.004, `edge half-width at z ${groupZ.toFixed(3)}`);
        }
    }
    assert.ok(ramp > 0 && ramp < COCKPIT_OPENING.length / 3, `the ramp is the edge's rear end (${ramp} points)`);
    assert.ok(TUB_OPENING.front < -0.4 && TUB_OPENING.rear < 0 && TUB_OPENING.rear > TUB_OPENING.front + 0.3,
        'the opening runs from the bulkhead to the end of the coaming beside the helmet, ahead of the eye');
}

// ── Opening test (CPU mirror of cockpitOpening) ──────────────────────────────

{
    const rim = new THREE.Vector4(TUB_OPENING.height, TUB_OPENING.slope, TUB_OPENING.front, TUB_OPENING.rear);
    const width = new THREE.Vector4(TUB_OPENING.rounding, TUB_OPENING.halfWidth, 1, TUB_OPENING.straight);
    const rimAt = z => TUB_OPENING.height + TUB_OPENING.slope * z;
    const floor = [0, -0.24, -0.08];
    const up = [0, 1, 0];
    assert.ok(openingVisibility(floor, up, 1, rim, width) > 0.99, 'overhead sun reaches the floor under the opening');
    assert.equal(openingVisibility(floor, [0, -0.2, -0.98], 1, rim, width), 0, 'a sun below the rim plane never lights the tub');
    const lowAhead = new THREE.Vector3(0, 0.25, -1).normalize().toArray();
    assert.ok(openingVisibility(floor, lowAhead, 1, rim, width) < 0.01, 'a low sun ahead is blocked by the bulkhead');
    const lowBehind = new THREE.Vector3(0, 0.6, 1).normalize().toArray();
    // 3.3 cm ahead of the front edge, 3.5 cm under the rim.
    const underCoaming = [0, rimAt(TUB_OPENING.front - 0.033) - 0.035, TUB_OPENING.front - 0.033];
    assert.ok(openingVisibility(underCoaming, lowBehind, 1, rim, width) > 0.9, 'sun from behind reaches under the front edge');
    assert.ok(openingVisibility(underCoaming, [0, 0.8, -0.6], 1, rim, width) < 0.05, 'sun from ahead leaves it in the coaming shadow');
    assert.equal(openingVisibility([0.4, 0.05, -0.5], lowAhead, 1, rim, width), 1, 'at or above the rim everything is lit');
    const side = new THREE.Vector3(1, 0.7, 0).normalize().toArray();
    // 3 cm inboard of either side edge, 5.4 cm under the rim.
    const onEdge = x => openingVisibility([x, rimAt(-0.1) - 0.054, -0.1], side, 1, rim, width);
    const wall = TUB_OPENING.halfWidth - 0.03;
    assert.ok(onEdge(-wall) > 0.9 && onEdge(wall) < 0.1, 'a side sun lights the far wall, not the one under its own rim');
    // Tilt the sun forward until the floor point sits on the shadow edge, then
    // step just inside it: a wider penumbra (night) pulls it towards half-lit.
    const tilted = angle => [0, Math.cos(angle), -Math.sin(angle)];
    let [lit, dark] = [0, Math.PI / 2];
    for (let i = 0; i < 40; i++) {
        const middle = (lit + dark) / 2;
        if (openingVisibility(floor, tilted(middle), 1, rim, width) > 0.5) lit = middle; else dark = middle;
    }
    const nearEdge = tilted(lit - 0.02);
    const sharp = openingVisibility(floor, nearEdge, 1, rim, width);
    const soft = openingVisibility(floor, nearEdge, LIGHT_TUNING.nightPenumbra, rim, width);
    assert.ok(sharp > soft && soft > 0.5, `the night penumbra is wider (${sharp.toFixed(3)} vs ${soft.toFixed(3)})`);
    width.z = 0;
    assert.equal(openingVisibility(floor, [0, -1, 0], 1, rim, width), 1, 'strength 0 turns the test off');
}

// ── Rig reduction on the real cockpit ───────────────────────────────────────

{
    const { cockpit, camera, telemetry } = mountCockpit(false, 0.9);
    const u = cockpit.materials.uniforms;
    const rig = RIGS.day();
    cockpit.setLightRig(rig);
    cockpit.update(telemetry, 1 / 60);
    camera.updateMatrixWorld(true);
    const viewSun = rig.sunDirection.clone().transformDirection(camera.matrixWorldInverse);
    closeVector(u.uKeyDir.value, viewSun, 1e-6, 'key in view space, from the live camera');
    closeVector(u.uUpDir.value, new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse), 1e-6, 'world up in view space');
    const eye = new THREE.Vector3().applyMatrix4(u.uGroupFromView.value);
    closeVector(eye, u.uEyeGroup.value, 1e-6, 'unshaken, the view origin sits at the nominal eye in the chassis-locked group');
    const groupSun = rig.sunDirection.clone().transformDirection(cockpit.group.matrixWorld.clone().invert());
    closeVector(u.uKeyDirGroup.value, groupSun, 1e-6, 'key in cockpit-group space for the opening test');
    closeVector(u.uBackDir.value, new THREE.Vector3(0, 0, 1).transformDirection(cockpit.group.matrix), 1e-6,
        'reflections towards the driver point down the group +Z');
    assert.deepEqual(u.uTubRim.value.toArray(), [TUB_OPENING.height, TUB_OPENING.slope, TUB_OPENING.front, TUB_OPENING.rear],
        'the shell group is unscaled: the measured opening applies as is');
    assert.equal(u.uTubWidth.value.z, 1, 'shadows on once a rig is set');
    assert.equal(u.uHandStrength.value, LIGHT_TUNING.handShadow);
    const wheelFromView = cockpit.steeringWheel.matrixWorld.clone().invert().multiply(camera.matrixWorld);
    closeVector(u.uKeyDirHand.value, rig.sunDirection.clone().transformDirection(cockpit.steeringWheel.matrixWorld.clone().invert()), 1e-6,
        'key in steering-wheel space for the glove shadow');
    assert.ok(u.uHandFromView.value.equals(wheelFromView), 'glove shadow frame follows the wheel');

    // Virtual parts take their light with the wheel plane wheelSetback behind
    // the opening's front edge, along sight lines from the nominal eye.
    const wheelPlacement = setback => (TUB_OPENING.front + setback - u.uEyeGroup.value.z)
        / (cockpit.steeringWheel.position.z - u.uEyeGroup.value.z);
    close(u.uWheelPlacement.value, wheelPlacement(LIGHT_TUNING.wheelSetback), 1e-9, 'wheel placement from the fitted front edge');
    // P0's lit-tunnel scale is per platform, reported but not tunable.
    const tunnelLitScale = cockpit.materials.tuning.tunnelLitScale;
    assert.ok(tunnelLitScale > 0 && tunnelLitScale < 1, `the lit tunnel scales the cockpit down (${tunnelLitScale})`);
    cockpit.materials.setTuning({ wheelSetback: 0.02, ambientFloor: 2, bogus: 3, tunnelLitScale: 9 });
    assert.deepEqual(cockpit.materials.tuning, {
        ambientFloor: 2,
        wheelSetback: 0.02,
        worldShadeSky: LIGHT_TUNING.worldShadeSky,
        worldShadeSaturation: LIGHT_TUNING.worldShadeSaturation,
        tunnelLitScale,
    }, 'unknown and non-tunable knobs are ignored');
    const ambientBefore = u.uAmbientUp.value.r;
    cockpit.update(telemetry, 1 / 60);
    close(u.uWheelPlacement.value, wheelPlacement(0.02), 1e-9, 'setTuning moves the wheel plane live');
    assert.ok(u.uAmbientUp.value.r > ambientBefore, 'and lifts the ambient floor live');
    cockpit.materials.setTuning({ wheelSetback: LIGHT_TUNING.wheelSetback, ambientFloor: LIGHT_TUNING.ambientFloor });
    settle(cockpit, telemetry);

    // Emitters stay above 1 only on a frame with a bloom pass.
    const hdrClamp = cockpit.materials.get('emissive').uniforms.uHdrClamp;
    assert.equal(hdrClamp.value, 1, 'no bloom flag: HDR LEDs keep their hue instead of clipping');
    telemetry.bloom = true;
    cockpit.update(telemetry, 1 / 60);
    assert.equal(hdrClamp.value, 0, 'the composer blooms them');
    telemetry.bloom = false;
    cockpit.update(telemetry, 1 / 60);
    assert.equal(hdrClamp.value, 1, 'effects switched off live: clamped again, no recompile');
    delete telemetry.bloom;

    // Directions are exact every frame; colours ease.
    const keyColour = u.uKeyColor.value.clone();
    const keyObject = u.uKeyColor.value;
    camera.rotation.y += 0.6;
    cockpit.steeringWheel.rotation.z = 0.8;
    rig.sunColor.multiplyScalar(0.25);
    cockpit.update(telemetry, 1 / 60);
    camera.updateMatrixWorld(true);
    closeVector(u.uKeyDir.value, rig.sunDirection.clone().transformDirection(camera.matrixWorldInverse), 1e-6,
        'the sun stays fixed in the world while the car turns, with no lag');
    closeVector(u.uKeyDirHand.value, rig.sunDirection.clone().transformDirection(cockpit.steeringWheel.matrixWorld.clone().invert()), 1e-6,
        'the glove shadow turns with the wheel');
    assert.equal(u.uKeyColor.value, keyObject, 'uniform values are updated in place');
    assert.ok(u.uKeyColor.value.r < keyColour.r && u.uKeyColor.value.r > keyColour.r * 0.25 + 0.05,
        'a light change eases in instead of popping');
    settle(cockpit, telemetry);
    close(u.uKeyColor.value.r, rig.sunColor.r, 1e-3, 'and settles on the new light');

    // Tunnel: the key becomes a warm overhead lamp, the sky and ambient drop.
    const dayAmbient = luminance(u.uAmbientUp.value.toArray());
    rig.tunnel = 1;
    settle(cockpit, telemetry);
    camera.updateMatrixWorld(true);
    closeVector(u.uKeyDir.value, new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse), 1e-6,
        'tunnel lamps light from above');
    assert.ok(u.uKeyColor.value.r > u.uKeyColor.value.b * 1.2, 'tunnel light is warm');
    assert.ok(luminance(u.uAmbientUp.value.toArray()) < dayAmbient * 0.7, 'the sky share of the ambient is gone in the tunnel');
    assert.ok(luminance(u.uSkyRadiance.value.toArray()) < 0.1, 'reflections lose the sky too');
    rig.tunnel = 0;

    // Wet: flatter key, darker fabric via uWet.
    rig.sunColor.set(0xfff0d0).multiplyScalar(2.2);
    settle(cockpit, telemetry);
    const dryKey = u.uKeyColor.value.r;
    rig.wet = 1;
    settle(cockpit, telemetry);
    close(u.uWet.value, 1, 1e-6, 'wet reaches the shader');
    close(u.uKeyColor.value.r, dryKey * (1 - LIGHT_TUNING.wetKeyLoss), 1e-4, 'rain cloud takes some of the key');
    rig.wet = 0;

    // A raw tunnel flag eases the key over; a cockpit shown again after a
    // spell in chase view snaps to the current light instead of easing.
    let clock = performance.now();
    Object.defineProperty(performance, 'now', { value: () => clock, configurable: true, writable: true });
    const overhead = () => u.uKeyDir.value.dot(new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse));
    rig.tunnel = 1;
    cockpit.update(telemetry, 1 / 60);
    assert.ok(overhead() < 0.99, 'the portal hand-over is eased, not snapped');
    rig.tunnel = 0;
    settle(cockpit, telemetry);
    rig.tunnel = 1;
    clock += LIGHT_TUNING.staleAfter * 1000 + 1000;
    cockpit.update(telemetry, 1 / 60);
    close(overhead(), 1, 1e-6, 'after a long gap the light is current at once');
    delete performance.now;
    rig.tunnel = 0;
    settle(cockpit, telemetry);

    // Declared occluders reach the uniforms.
    cockpit.materials.setTubOpening({ height: -0.02, slope: 0, front: -0.3, rounding: 0.05, halfWidth: 0.2, rear: 0.1 });
    cockpit.materials.setHandShadowProxy({ center: [0.2, 0, 0.1], radii: [0.04, 0.06, 0.03] });
    cockpit.update(telemetry, 1 / 60);
    assert.deepEqual(u.uTubRim.value.toArray().map(v => +v.toFixed(6)), [-0.02, 0, -0.3, 0.1]);
    assert.deepEqual(u.uTubWidth.value.toArray().slice(0, 2).map(v => +v.toFixed(6)), [0.05, 0.2]);
    assert.deepEqual(u.uHandCenter.value.toArray(), [0.2, 0, 0.1]);
    close(u.uWheelPlacement.value, wheelPlacement(LIGHT_TUNING.wheelSetback - 0.3 - TUB_OPENING.front), 1e-9, 'the wheel plane follows a re-declared front edge');
    cockpit.materials.setTubOpening({ height: -0.02, slope: 0, front: -0.3, rounding: 0, halfWidth: 0.2, rear: 0.1 });
    cockpit.update(telemetry, 1 / 60);
    assert.ok(u.uTubWidth.value.x > 0, 'a square-cornered opening never divides by zero in the shader');
    assert.ok(Number.isFinite(openingVisibility([0, -0.1, -0.29], [0, 0.6, -0.8], 1, u.uTubRim.value, u.uTubWidth.value)));
    cockpit.materials.setTubOpening(null);
    cockpit.materials.setHandShadowProxy(null);
    cockpit.update(telemetry, 1 / 60);
    assert.deepEqual(u.uHandCenter.value.toArray(), [...HAND_PROXY.center], 'null restores the defaults');

    // No rig (before Game wires one, or a partial rig): a neutral view-fixed light.
    cockpit.setLightRig(null);
    cockpit.update(telemetry, 1 / 60);
    assert.equal(u.uTubWidth.value.z, 0, 'no shadows without a world light');
    assert.equal(u.uHandStrength.value, 0);
    closeVector(u.uKeyDir.value, new THREE.Vector3(0.12, 0.5, 0.86).normalize(), 1e-6, 'fallback key from above and behind the eye');
    cockpit.setLightRig({});
    cockpit.update(telemetry, 1 / 60);
    for (const [name, uniform] of Object.entries(u)) {
        const value = uniform.value;
        // Samplers (the U2 shade probe and sun map) are null or textures until wired.
        if (value === null || value?.isTexture) continue;
        const numbers = ArrayBuffer.isView(value) ? [...value] : value?.isColor ? value.toArray() : value?.toArray ? value.toArray() : [value];
        assert.ok(numbers.every(Number.isFinite), `an empty rig still yields finite uniforms (${name})`);
    }
    cockpit.dispose();
    cockpit.update(telemetry, 1 / 60);
}

// ── Head motion never moves a shadow ─────────────────────────────────────────

/** Visible wheel, glove and sleeve points (view space) per mesh, with their kind. */
function virtualSamples(cockpit, camera) {
    camera.updateMatrixWorld(true);
    const samples = [];
    const modelView = new THREE.Matrix4();
    const point = new THREE.Vector3();
    cockpit.group.traverse(mesh => {
        const kind = mesh.isMesh ? mesh.material.name?.replace('cockpit-', '') : null;
        // Drawn parts only: an arm culled off screen keeps its last written pose.
        if (!VIRTUAL_KINDS.has(kind) || !mesh.visible) return;
        modelView.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
        const positions = mesh.geometry.attributes.position;
        for (let i = 0; i < positions.count; i += Math.max(1, Math.floor(positions.count / 60))) {
            samples.push({ kind, key: `${mesh.name}#${i}`, position: point.fromBufferAttribute(positions, i).applyMatrix4(modelView).toArray() });
        }
    });
    return samples;
}

for (const lowPower of [false, true]) {
    const { cockpit, camera, telemetry } = mountCockpit(lowPower, 0.4);
    const u = cockpit.materials.uniforms;
    // The sun ahead puts the coaming's shadow edge across the wheel and hands:
    // on the P26 the wheel takes its light 0.18 m behind the opening's front
    // edge (LIGHT_TUNING.wheelSetback), crossed by the edge's shadow with the
    // sun 26° up (~two thirds lit).
    cockpit.setLightRig({ ...RIGS.day(), sunDirection: sunDirection(26, 175).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.4) });
    settle(cockpit, telemetry);
    const shadows = () => new Map(virtualSamples(cockpit, camera).map(({ kind, key, position }) => [key,
        openingVisibility(lightTestPoint(u, position, kind),
            u.uKeyDirGroup.value.toArray(), u.uPenumbra.value.x, u.uTubRim.value, u.uTubWidth.value)]));
    const still = shadows();
    const lit = [...still.values()].filter(value => value > 0.95).length / still.size;
    assert.ok(lit > 0.1 && lit < 0.9, `the test sun puts a shadow edge across the wheel parts (${(lit * 100).toFixed(0)}% lit)`);
    // camera.js moves the camera inside the chassis-locked group (K4): a 2 cm
    // braking nod plus kerb buzz, a little pitch and roll, while the group's
    // world pose is re-posed to stay where the chassis holds it.
    cockpit.group.updateWorldMatrix(true, false);
    const chassis = cockpit.group.matrixWorld.clone();
    camera.position.add(new THREE.Vector3(0.006, -0.02, -0.015).applyQuaternion(camera.quaternion));
    camera.rotation.x -= 0.03;
    camera.rotation.z += 0.02;
    camera.updateMatrixWorld(true);
    camera.matrixWorld.clone().invert().multiply(chassis)
        .decompose(cockpit.group.position, cockpit.group.quaternion, cockpit.group.scale);
    cockpit.update(telemetry, 1 / 60);
    cockpit.group.updateWorldMatrix(true, false);
    assert.ok(cockpit.group.matrixWorld.equals(chassis) || cockpit.group.matrixWorld.elements.every((v, i) => Math.abs(v - chassis.elements[i]) < 1e-9),
        'the group stays locked to the chassis');
    assert.ok(new THREE.Vector3().applyMatrix4(u.uGroupFromView.value).distanceTo(u.uEyeGroup.value) > 0.02,
        'the live camera really moved away from the nominal eye');
    const nodding = shadows();
    // Parts drawn in both frames (the head may move an arm into or out of view).
    const common = [...still.keys()].filter(key => nodding.has(key));
    assert.ok(common.length > 0.8 * still.size, 'the same wheel parts are drawn in both frames');
    const drift = Math.max(...common.map(key => Math.abs(still.get(key) - nodding.get(key))));
    assert.ok(drift < 1e-9, `${lowPower ? 'low power' : 'desktop'}: head motion moves no shadow on the wheel (max change ${drift})`);
    cockpit.dispose();
}

// ── Floodlights ──────────────────────────────────────────────────────────────

{
    const { cockpit, camera, telemetry } = mountCockpit(true);
    const u = cockpit.materials.uniforms;
    const scene = new THREE.Scene();
    scene.add(camera);
    camera.updateMatrixWorld(true);
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const spot = (offset) => {
        const light = new THREE.SpotLight(0xf1f3f5, 440, 82, 0.55, 0.72, 1.5);
        light.position.copy(eye).add(offset);
        light.target.position.copy(eye).add(new THREE.Vector3(offset.x * 0.2, 0, offset.z * 0.2));
        scene.add(light, light.target);
        return light;
    };
    const overhead = spot(new THREE.Vector3(0, 14, 0));

    // three's own falloff (lights_pars_begin): on axis, decay 1.5, cutoff 82 m.
    const direction = new THREE.Vector3();
    const irradiance = new THREE.Color();
    assert.ok(spotIrradiance(overhead, eye, direction, irradiance));
    const expected = 440 / 14 ** 1.5 * (1 - (14 / 82) ** 4) ** 2;
    close(irradiance.r, expected * new THREE.Color(0xf1f3f5).r, 1e-6, 'spot irradiance matches the shader');
    closeVector(direction, new THREE.Vector3(0, 1, 0), 1e-9, 'direction towards the lamp');
    overhead.intensity = 0;
    assert.equal(spotIrradiance(overhead, eye, direction, irradiance), false, 'an unassigned pool slot contributes nothing');
    overhead.intensity = 440;

    const rig = { ...RIGS.night(), spotLights: [overhead] };
    cockpit.setLightRig(rig);
    settle(cockpit, telemetry);
    const pooled = u.uFloodColor.value.clone();
    assert.ok(luminance(pooled.toArray()) > 0.5, 'a floodlight overhead pools light into the cockpit');
    assert.ok(luminance(pooled.toArray()) <= LIGHT_TUNING.floodCap + 1e-6, 'but never beyond the cap');
    closeVector(u.uFloodDir.value, new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse), 1e-3, 'from above');

    // Both tiers key the floodlight by the opening: a tower low off to the
    // side lights the far wall and leaves the floor under its own rim dark.
    const low = spot(new THREE.Vector3(-14, 6, 0));
    rig.spotLights = [low];
    settle(cockpit, telemetry);
    camera.updateMatrixWorld(true);
    const viewFromGroup = camera.matrixWorldInverse.clone().multiply(cockpit.group.matrixWorld);
    const underRim = new THREE.Vector3(-0.12, -0.2, -0.1).applyMatrix4(viewFromGroup).toArray();
    assert.ok(openingVisibility(lightTestPoint(u, underRim, 'padding'), u.uFloodDirGroup.value.toArray(), u.uPenumbra.value.y,
        u.uTubRim.value, u.uTubWidth.value) < 0.05, 'the floor under the tower-side rim is in the floodlight shadow');
    const facingTower = new THREE.Vector3(-1, 0.4, 0).normalize().transformDirection(viewFromGroup).toArray();
    const sample = { albedo: [0.2, 0.2, 0.2], normal: facingTower, position: underRim, kind: 'padding' };
    const flooded = luminance(shadeReference(u, sample, { lowPower: true }));
    const floodColor = u.uFloodColor.value.clone();
    u.uFloodColor.value.setRGB(0, 0, 0);
    close(flooded, luminance(shadeReference(u, sample, { lowPower: true })), 1e-9, 'low power: a shadowed floodlight adds nothing');
    u.uFloodColor.value.copy(floodColor);

    // Two opposite towers: less directional, more ambient; no direction pop.
    const left = spot(new THREE.Vector3(-9, 12, -4));
    const right = spot(new THREE.Vector3(9, 12, -4));
    rig.spotLights = [overhead];
    settle(cockpit, telemetry);
    const ambientBefore = luminance(u.uAmbientUp.value.toArray());
    rig.spotLights = [left, right];
    settle(cockpit, telemetry);
    assert.ok(luminance(u.uAmbientUp.value.toArray()) > ambientBefore, 'opposed floodlights fold into ambient');
    assert.ok(Math.abs(u.uFloodDir.value.dot(new THREE.Vector3(1, 0, 0).transformDirection(camera.matrixWorldInverse))) < 0.05,
        'the aggregate key points between symmetric towers');

    // Tunnel lamps would strobe the cockpit at 5-8 Hz: the pool is ignored there.
    rig.spotLights = [overhead, left, right];
    rig.tunnel = 1;
    settle(cockpit, telemetry);
    assert.ok(luminance(u.uFloodColor.value.toArray()) < 1e-3, 'no floodlight pools in the tunnel');
    cockpit.dispose();
}

// ── CPU reference on the real geometry ───────────────────────────────────────

/** Coverage grid of the survey: 16:9, ~0.3° a cell at 96°. */
const COVERAGE_GRID = Object.freeze({ width: 320, height: 180 });

/**
 * What the eye sees of each lit triangle: the cockpit draws without depth, in
 * painter's order (three's transparent sort: renderOrder, then far to near;
 * push order inside a merge), so the last triangle drawn over a cell of the
 * coverage grid owns it. Every drawn mesh occludes, lit or not (the screen,
 * the LEDs). Returns the lit kinds' front-facing triangles (view-space centre,
 * normal and albedo, and the y of their mean normal in the mesh's own frame)
 * with the cells they own.
 */
function paintCoverage(group, camera) {
    const { width, height } = COVERAGE_GRID;
    const owner = new Int32Array(width * height).fill(-1);
    const projectScreen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const meshes = [];
    group.traverse(mesh => {
        if (!mesh.isMesh) return;
        for (let node = mesh; node; node = node.parent) if (!node.visible) return;
        meshes.push({ mesh, z: new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).applyMatrix4(projectScreen).z });
    });
    meshes.sort((x, y) => x.mesh.renderOrder - y.mesh.renderOrder || y.z - x.z || x.mesh.id - y.mesh.id);
    const fallback = PALETTE.panel.fallback;
    const panelAlbedo = new THREE.Color().setRGB(fallback[0] / 255, fallback[1] / 255, fallback[2] / 255, THREE.SRGBColorSpace).toArray();
    const modelView = new THREE.Matrix4();
    const normalMatrix = new THREE.Matrix3();
    const [a, b, c, centre, normal, edge, other] = Array.from({ length: 7 }, () => new THREE.Vector3());
    const projected = Array.from({ length: 3 }, () => new THREE.Vector3());
    const triangles = [];
    for (const { mesh } of meshes) {
        const kind = mesh.material.name?.replace('cockpit-', '');
        const lit = kind in SURFACES;
        modelView.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
        normalMatrix.getNormalMatrix(modelView);
        const { position: positions, normal: normals, color } = mesh.geometry.attributes;
        const index = mesh.geometry.index;
        const vertex = k => (index ? index.getX(k) : k);
        const doubleSided = mesh.material.side === THREE.DoubleSide;
        for (let t = 0; t < (index ? index.count : positions.count) / 3; t++) {
            const ids = [vertex(3 * t), vertex(3 * t + 1), vertex(3 * t + 2)];
            a.fromBufferAttribute(positions, ids[0]).applyMatrix4(modelView);
            b.fromBufferAttribute(positions, ids[1]).applyMatrix4(modelView);
            c.fromBufferAttribute(positions, ids[2]).applyMatrix4(modelView);
            const facing = edge.subVectors(b, a).cross(other.subVectors(c, a)).dot(a) < 0;
            if (!facing && !doubleSided) continue;
            // Unclipped: a triangle crossing the near plane would project inside out.
            if (Math.max(a.z, b.z, c.z) > -camera.near) continue;
            [a, b, c].forEach((point, i) => projected[i].copy(point).applyMatrix4(camera.projectionMatrix));
            let id = -1;
            if (lit) {
                centre.addVectors(a, b).add(c).multiplyScalar(1 / 3);
                normal.set(0, 0, 0);
                for (const vertexId of ids) normal.add(edge.fromBufferAttribute(normals, vertexId));
                const modelNormalY = normal.y / 3;
                normal.applyMatrix3(normalMatrix).normalize();
                if (doubleSided && normal.dot(centre) > 0) normal.negate();
                const albedo = color ? [0, 1, 2].map(ch => ids.reduce((sum, vertexId) => sum + color.getComponent(vertexId, ch), 0) / 3) : panelAlbedo;
                id = triangles.push({ mesh: mesh.name, kind, albedo, centre: centre.toArray(), normal: normal.toArray(), modelNormalY, cells: 0 }) - 1;
            }
            rasterise(owner, projected, id);
        }
    }
    for (const id of owner) if (id >= 0) triangles[id].cells++;
    return triangles;
}

/** Writes `id` into every coverage cell whose centre the NDC triangle covers. */
function rasterise(owner, [p0, p1, p2], id) {
    const { width, height } = COVERAGE_GRID;
    const x0 = (p0.x + 1) * 0.5 * width, y0 = (1 - p0.y) * 0.5 * height;
    const x1 = (p1.x + 1) * 0.5 * width, y1 = (1 - p1.y) * 0.5 * height;
    const x2 = (p2.x + 1) * 0.5 * width, y2 = (1 - p2.y) * 0.5 * height;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
    for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5;
            const w0 = (x1 - px) * (y2 - py) - (x2 - px) * (y1 - py);
            const w1 = (x2 - px) * (y0 - py) - (x0 - px) * (y2 - py);
            const w2 = (x0 - px) * (y1 - py) - (x1 - px) * (y0 - py);
            if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) owner[y * width + x] = id;
        }
    }
}

/**
 * The side pads' contact-shaded underside, surveyed as its own entry:
 * cockpitShell's sidePad bakes every vertex whose cockpit-space normal.y is
 * below -0.3 at 0.55 occlusion, on top of its falloff towards the wall.
 */
const PAD_UNDERSIDE = 'cockpit-side-pads/underside';
/** Linear luminance of the pads' albedo before any baked occlusion (sidePad paints PALETTE.shell.rail). */
const PAD_ALBEDO_LUMINANCE = luminance(new THREE.Color(PALETTE.shell.rail).toArray());

/**
 * Brightness per mesh through each tier's shading and Neutral: every lit
 * triangle the eye sees (paintCoverage), shaded at its centre and weighted by
 * the screen area it owns. Percentiles are over screen coverage; `neutral`
 * percentiles only count near-neutral albedo (the darks the floor is about;
 * a saturated stripe is dark in luminance by design). The pads' underside
 * band is split off (PAD_UNDERSIDE) and also reports `unshadedLow`: its p10
 * with the baked occlusion divided back out, the light's own share. `code` is
 * the mean colour on screen, in sRGB code values.
 *
 * `tier` adds that render tier's shadow features with visuals v2 (`shade`:
 * what the world's shadows leave of the sun, shadeReference's world and
 * groundLit), `circuit` the picture pass's grade of a composer tier, `opening`
 * how far its meter has opened the exposure.
 */
function survey(lowPower, rigName, { fovH = 96, headYaw = 0, tier = null, shade: worldShade = {}, circuit = null, opening = 1 } = {}) {
    // Wider than the default: at 86° the sleeves sit below the frame, as in
    // Driver's Eye footage, and could not be surveyed; from 96° they show.
    const { cockpit, camera, telemetry } = mountCockpit(lowPower, 0, fovH, { headYaw });
    const features = tier === null ? null : shadeOf(cockpit, tier, lowPower);
    const grade = circuit === null ? null : circuitFor(circuit).look.grade;
    const rig = RIGS[rigName]();
    rig.exposure *= opening;
    cockpit.setLightRig(rig);
    settle(cockpit, telemetry);
    camera.updateMatrixWorld(true);
    const u = cockpit.materials.uniforms;
    const result = {};
    const byMesh = new Map();
    for (const { mesh, kind, albedo, centre, normal, modelNormalY, cells } of paintCoverage(cockpit.group, camera)) {
        if (cells === 0) continue;
        const name = mesh === 'cockpit-side-pads' && modelNormalY < -0.3 ? PAD_UNDERSIDE : mesh;
        const lit = shadeReference(u, { albedo, normal, position: centre, kind }, { lowPower, features, ...worldShade });
        const radiance = grade === null ? lit : graded(lit, grade);
        const neutral = Math.max(...albedo) <= 1.6 * Math.min(...albedo) + 1e-4;
        const pre = luminance(radiance) * rig.exposure;
        const unshaded = name === PAD_UNDERSIDE ? pre * PAD_ALBEDO_LUMINANCE / luminance(albedo) : pre;
        if (!byMesh.has(name)) byMesh.set(name, []);
        byMesh.get(name).push({ area: cells, neutral, pre, unshaded, display: neutralToneMap(radiance, rig.exposure) });
    }
    for (const [name, samples] of byMesh) {
        samples.sort((x, y) => luminance(x.display) - luminance(y.display));
        const quantile = (list, q) => {
            const total = list.reduce((sum, sample) => sum + sample.area, 0);
            let covered = 0;
            for (const sample of list) {
                covered += sample.area;
                if (covered >= q * total) return sample;
            }
            return list[list.length - 1];
        };
        const neutral = samples.filter(sample => sample.neutral);
        const area = samples.reduce((sum, sample) => sum + sample.area, 0);
        result[name] = {
            area,
            code: [0, 1, 2].map(c => samples.reduce((sum, sample) => sum + sample.area * srgbCode(sample.display[c]), 0) / area),
            low: quantile(samples, 0.1), median: quantile(samples, 0.5), upper: quantile(samples, 0.75), high: quantile(samples, 0.99),
            neutralLow: neutral.length ? quantile(neutral, 0.1) : null,
        };
        if (name === PAD_UNDERSIDE && neutral.length) {
            result[name].unshadedLow = quantile(neutral.toSorted((x, y) => x.unshaded - y.unshaded), 0.1);
        }
    }
    cockpit.dispose();
    return result;
}

/** Puts a cockpit on a render tier with visuals v2, as Game does; returns its shadow features. */
function shadeOf(cockpit, tier, lowPower) {
    const shading = { low: lowPower || tier === 'L', tier, visualsV2: true, glsl: COCKPIT_SHADOW_GLSL };
    cockpit.setLowShading(shading);
    return cockpitShadowFeatures(shading, lowPower);
}

/** postfx's grade of a dark pixel: contrast round 0.18, saturation, warmth, the shadows' lift. */
function graded(radiance, { sat, warm, lift, contrast }) {
    const colour = radiance.map(value => Math.max(0.18 + (value - 0.18) * contrast, 0));
    const grey = luminance(colour);
    return colour.map((value, i) => (grey + (value - grey) * sat) * warm[i] + lift[i] * Math.max(0, 1 - grey));
}

/** Dresses a cockpit's hands and arms in another glove set: the same geometry, other vertex colours. */
function wear(cockpit, colourway, lowPower) {
    const driver = createCockpitHands({ lowPower, materials: cockpit.materials, colourway });
    for (const root of [driver.hands, driver.forearms]) {
        root.traverse(mesh => {
            if (!mesh.isMesh) return;
            const { geometry } = cockpit.group.getObjectByName(mesh.name);
            assert.equal(geometry.attributes.color.count, mesh.geometry.attributes.color.count, `${colourway} ${mesh.name}: the same vertices`);
            geometry.setAttribute('color', mesh.geometry.attributes.color.clone());
        });
    }
    driver.dispose();
}

const FLOOR_MESHES = ['cockpit-carbon-tub', 'cockpit-wheel-body', 'cockpit-wheel-grips', 'cockpit-side-pads', 'driver-left-forearm', 'driver-right-forearm'];
/**
 * Under the P26's low rim the side pads stay out of the resting view at every
 * FOV; they show with the head turned towards one at the slider's wide end
 * (look-to-apex plus the head's own yaw), where they are surveyed.
 */
const PAD_VIEW = Object.freeze({ fovH: CHASE_TUNING.onboardFovMax, headYaw: -(CHASE_TUNING.onboardMaxYaw + HEAD_MOTION_TUNING.maxYaw) });
/** The main survey, its pad entries from PAD_VIEW. */
const surveyWithPads = (lowPower, rigName) => {
    const table = survey(lowPower, rigName);
    const pads = survey(lowPower, rigName, PAD_VIEW);
    for (const name of ['cockpit-side-pads', PAD_UNDERSIDE]) {
        if (pads[name]) table[name] = pads[name];
    }
    return table;
};
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const day = surveyWithPads(lowPower, 'day');
    const ahead = surveyWithPads(lowPower, 'dayAhead');
    const night = surveyWithPads(lowPower, 'night');
    const tunnel = surveyWithPads(lowPower, 'tunnel');
    const median = (table, name) => luminance(table[name].median.display);
    if (process.env.COCKPIT_LIGHT_TABLE) {
        for (const [scene, table] of Object.entries({ day, ahead, night, tunnel })) {
            console.log(`${tier.padEnd(9)} ${scene.padEnd(6)}`, Object.entries(table).map(([name, { low, median: mid, high, neutralLow }]) =>
                `${name.replace(/^(cockpit|driver)-/, '')} ${[low, mid, high].map(sample => srgb(luminance(sample.display))).join('/')}`
                + ` [${(neutralLow ?? low).pre.toFixed(3)}]`).join('  '));
        }
    }
    for (const name of FLOOR_MESHES) assert.ok(day[name] && ahead[name] && tunnel[name], `${tier}: ${name} is surveyed`);

    // Lifted darks: by day, sun behind or ahead, 90% of every dark part's
    // visible near-neutral surface sits above ~0.07 before tone mapping, out
    // of Neutral's steep toe (6.25x² below 0.08).
    const DAY_FLOOR = 0.06;
    const TUNNEL_FLOOR = 0.025;
    for (const [scene, table] of Object.entries({ day, ahead })) {
        for (const name of FLOOR_MESHES) {
            const floor = name.includes('carbon') || name.includes('wheel-body') ? 0.07 : DAY_FLOOR;
            const pre = table[name].neutralLow.pre;
            assert.ok(pre >= floor, `${tier} ${scene} ${name}: p10 pre-tone ${pre.toFixed(3)} sits in the crushed toe (< ${floor})`);
        }
    }
    // The tunnel is dim, never black.
    for (const name of FLOOR_MESHES) {
        const pre = tunnel[name].neutralLow.pre;
        assert.ok(pre >= TUNNEL_FLOOR, `${tier} tunnel ${name}: p10 pre-tone ${pre.toFixed(3)} is crushed`);
    }
    // The pads' contact-shaded underside covers ~11-14% of their visible
    // area, just over a decile, so a whole-pad p10 would measure the shell's
    // bake, not the light. Held apart instead of lowering the pads' floor: it
    // stays a band (at most a fifth of the pad), the light lifts it as far as
    // any other dark part once the bake is divided back out, and the bake
    // takes it to half the floor at most, never towards black. (A sidePad
    // underside occlusion of 0.75, up from 0.55, would clear the floor outright.)
    for (const [scene, table, floor] of [['day', day, DAY_FLOOR], ['ahead', ahead, DAY_FLOOR], ['tunnel', tunnel, TUNNEL_FLOOR]]) {
        const band = table[PAD_UNDERSIDE];
        if (!band?.neutralLow) continue;
        const share = band.area / (band.area + table['cockpit-side-pads'].area);
        assert.ok(share <= 0.2, `${tier} ${scene}: the pads' contact-shaded underside stays a band (${(100 * share).toFixed(1)}% of the pad)`);
        const { unshaded } = band.unshadedLow;
        assert.ok(unshaded >= floor, `${tier} ${scene} pad underside: its light alone lifts p10 only to ${unshaded.toFixed(3)} (< ${floor})`);
        const { pre } = band.neutralLow;
        assert.ok(pre >= 0.5 * floor, `${tier} ${scene} pad underside: p10 pre-tone ${pre.toFixed(3)} is crushed by its contact shade`);
    }
    for (const name of ['cockpit-carbon-tub', 'cockpit-carbon-panel', 'driver-racing-gloves', 'cockpit-wheel-grips']) {
        assert.ok(median(night, name) < 0.7 * median(day, name), `${tier} ${name}: night is well below day`);
        assert.ok(median(tunnel, name) < 0.6 * median(day, name), `${tier} ${name}: the tunnel is dim`);
    }

    // Carbon is grey: in the coaming's shade and at night the tub and the
    // panel read neither navy (blue/red up to 2 here until W7) nor brown, on
    // phones and Low. The night circuits' grade, not surveyed here, lifts blue
    // on the composer tiers: there the tub still reads blue/red 1.7 to 2.9.
    for (const name of ['cockpit-carbon-tub', 'cockpit-carbon-panel']) {
        for (const [scene, table] of Object.entries({ ahead, night, tunnel })) {
            const [red, , blue] = table[name].code;
            assert.ok(blue / red > 0.85 && blue / red < 1.35, `${tier} ${scene} ${name}: carbon reads grey (blue/red ${(blue / red).toFixed(2)} on screen)`);
        }
    }
    const glove = luminance(day['driver-racing-gloves'].high.display);
    assert.ok(glove < 0.9, `${tier}: sunlit gloves stay below the Neutral shoulder, specular and sheen included (${glove.toFixed(2)})`);
    // The hand's darker half is suede, gussets and seams since W7's second step: its knit is the upper quarter.
    const knit = luminance(day['driver-racing-gloves'].upper.display) / median(day, 'cockpit-carbon-tub');
    assert.ok(knit > 3, `${tier}: the ${GLOVE_COLOURWAY} gloves read against carbon (their knit ${knit.toFixed(2)}x the tub)`);
    assert.ok(median(day, 'cockpit-carbon-panel') > median(ahead, 'cockpit-carbon-panel'),
        `${tier}: the wheel falls into the coaming's shade when the sun is ahead`);
    const gloveShade = median(ahead, 'driver-racing-gloves') / median(day, 'driver-racing-gloves');
    // The hands hang ~12-20° under the eye (cockpit.js WHEEL_TOP_SLOPE), low
    // in the opening: a sun ahead leaves them mostly in the coaming's shade.
    assert.ok(gloveShade > 0.5,
        `${tier}: with the sun ahead the gloves are partly in shade, not blacked out (${gloveShade.toFixed(2)} of the day level)`);
}

// ── The shaded tub on real circuits (W7-D6): grey, and as bright as it was ──

{
    /** How far the meter opens under the trees: fitted on the lab's Ultra frame at Monza, whose tub read (17, 35, 54). */
    const opening = 1.071;
    /** The tub's mean brightness (sRGB code) here with the car's own blue carbon and the bluer shade, before W7: at Monza (17, 36, 55). */
    const BEFORE = Object.freeze({ monza: 33.6, redBullRing: 41.2 });
    const report = [];
    let cloth = 0;
    for (const [rigName, circuit] of [['monza', 'monza'], ['redBullRing', 'red_bull_ring']]) {
        // Under trees: no sun on the car, none on the road round it.
        const view = { fovH: 75, tier: 'U', circuit, opening };
        const { code } = survey(false, rigName, { ...view, shade: { world: 0, groundLit: 0 } })['cockpit-carbon-tub'];
        const change = luminance(code) / BEFORE[rigName] - 1;
        assert.ok(code[2] / code[0] <= 1.6, `${circuit}: the shaded tub reads (${code.map(Math.round)}), blue/red ${(code[2] / code[0]).toFixed(2)}`);
        assert.ok(Math.abs(change) <= 0.1, `${circuit}: the shaded tub's brightness moved by ${(100 * change).toFixed(1)}%`);
        // The dark cloth of the glove and the sleeves is hardly bluer there
        // than the tub (wider view: the arms come in from below). Blue-grey is
        // blue by design.
        const worn = survey(false, rigName, { ...view, fovH: 96, shade: { world: 0, groundLit: 0 } });
        for (const name of GLOVE_COLOURWAY === 'blueGrey' ? [] : ['driver-racing-gloves', 'driver-left-forearm', 'driver-right-forearm']) {
            const [red, , blue] = worn[name].code;
            assert.ok(blue / red <= 1.2 * code[2] / code[0], `${circuit}: in the shade ${name} reads (${worn[name].code.map(Math.round)}), blue/red ${(blue / red).toFixed(2)}`);
            cloth = Math.max(cloth, blue / red);
        }
        // In its own shade beside a sunlit road, golden light must not turn it brown.
        const own = survey(false, rigName, { ...view, shade: { world: 0, groundLit: 1 } })['cockpit-carbon-tub'].code;
        assert.ok(own[2] / own[0] >= 0.95, `${circuit}: the tub's own shade reads (${own.map(Math.round)}), blue/red ${(own[2] / own[0]).toFixed(2)}`);
        report.push(`${circuit} (${code.map(Math.round)}), blue/red ${(code[2] / code[0]).toFixed(2)}, brightness ${change < 0 ? '' : '+'}${(100 * change).toFixed(1)}%`);
    }

    // Trees switch the sun on the tub and the wheel's face on and off: large
    // areas. swings() returns, per heading, the largest swing of the carbon's
    // luminance and the share of the picture's width squared that swings by
    // the step the flash meter counts.
    const carbonOverATurn = (lowPower, tier, rigName, circuit = null) => {
        const { cockpit, camera, telemetry } = mountCockpit(lowPower, 0, 90);
        const features = shadeOf(cockpit, tier, lowPower);
        const grade = circuit === null ? null : circuitFor(circuit).look.grade;
        const rig = RIGS[rigName]();
        const sun = rig.sunDirection.clone();
        cockpit.setLightRig(rig);
        settle(cockpit, telemetry, 4);
        camera.updateMatrixWorld(true);
        const carbon = paintCoverage(cockpit.group, camera).filter(({ mesh, cells }) => cells > 0 && /carbon-(tub|panel)/.test(mesh));
        const turns = Array.from({ length: 8 }, (_, heading) => {
            rig.sunDirection.copy(sun).applyAxisAngle(new THREE.Vector3(0, 1, 0), heading * Math.PI / 4);
            settle(cockpit, telemetry);
            return carbon.map(({ albedo, normal, centre, kind, cells }) => ({ cells, ends: [1, 0].map(value => {
                const radiance = shadeReference(cockpit.materials.uniforms, { albedo, normal, position: centre, kind },
                    { lowPower: grade === null, features, world: value, groundLit: value });
                return grade === null ? radiance : graded(radiance, grade);
            }) }));
        });
        cockpit.dispose();
        return { turns, exposure: rig.exposure };
    };
    const swings = ({ turns, exposure }, opened = 1) => turns.map(pieces => pieces.reduce(([largest, area], { ends, cells }) => {
        const [lit, dark] = ends.map(radiance => luminance(neutralToneMap(radiance, exposure * opened)));
        return [Math.max(largest, lit - dark), area + (lit - dark >= FLASH_RULES.luminanceStep ? cells / COVERAGE_GRID.width ** 2 : 0)];
    }, [0, 0]));

    // Phones and Low have neither the shade probe's guard nor the grade: the
    // whole swing must stay under the step.
    const swing = Math.max(...[[true, 'P', 'redBullRingPhone'], [false, 'L', 'redBullRing']]
        .flatMap(scene => swings(carbonOverATurn(...scene)).map(([largest]) => largest)));
    assert.ok(swing < 0.97 * FLASH_RULES.luminanceStep, `from sun to shade the carbon's luminance swings by ${swing.toFixed(3)}, the meter counts ${FLASH_RULES.luminanceStep}`);

    // On the composer tiers slivers of gloss may pass the step, never the area
    // the meter fails, at the exposure the trees leave. The broadcast meter can
    // open further: from `countsFrom` on only the probe's guard holds the
    // swing, and it lets three dips a second through.
    const ultra = carbonOverATurn(false, 'U', 'redBullRing', 'red_bull_ring');
    const areaAt = opened => Math.max(...swings(ultra, opened).map(([, area]) => area));
    assert.ok(areaAt(opening) < FLASH_RULES.areaShare,
        `Ultra at x${opening}: ${(100 * areaAt(opening)).toFixed(2)}% of the width squared swings by the meter's step (it fails ${100 * FLASH_RULES.areaShare}%)`);
    let countsFrom = 1;
    while (countsFrom < 2 && areaAt(countsFrom) < FLASH_RULES.areaShare) countsFrom += 0.01;
    console.log(`  shaded tub on Ultra: ${report.join('; ')}; glove and sleeve there blue/red at most ${cloth.toFixed(2)}; largest sun-to-shade swing on phones and Low ${swing.toFixed(3)}; on Ultra the carbon counts from an exposure of x${countsFrom.toFixed(2)} (${Math.log2(countsFrom).toFixed(2)} EV)`);
}

// ── The glove sets: calm at night, no red the flash meter counts ─────────────

{
    // The night key stands still and the car turns under it. Read with the key
    // on one side the ratio is near its least; it peaks with the key behind the
    // driver, which lights the backs of the hands and leaves the well dark.
    const NIGHT_MEAN = 2.2;
    const NIGHT_WORST = 2.8;
    const TURNS = 12;
    const report = {};
    for (const [tier, lowPower, renderTier] of [['desktop', false, null], ['Low', false, 'L'], ['low power', true, null]]) {
        const { cockpit, camera, telemetry } = mountCockpit(lowPower, 0, 96);
        const shading = { lowPower: lowPower || renderTier === 'L', features: renderTier === null ? null : shadeOf(cockpit, renderTier, lowPower) };
        for (const colourway of Object.keys(GLOVE_COLOURWAYS)) {
            wear(cockpit, colourway, lowPower);
            settle(cockpit, telemetry, 4);
            camera.updateMatrixWorld(true);
            const seen = paintCoverage(cockpit.group, camera).filter(({ cells }) => cells > 0);
            let red = 0;
            const scenes = ['day', 'dayAhead', 'monza', 'tunnel', 'night', 'jeddah'].flatMap(rigName =>
                Array.from({ length: RIGS[rigName]().night ? TURNS : 1 }, (_, turn) => ({ rigName, turn })));
            const ratios = {};
            for (const { rigName, turn } of scenes) {
                const rig = RIGS[rigName]();
                for (const direction of [rig.sunDirection, rig.fillDirection]) {
                    direction?.applyAxisAngle(new THREE.Vector3(0, 1, 0), turn * 2 * Math.PI / TURNS);
                }
                cockpit.setLightRig(rig);
                settle(cockpit, telemetry);
                const brightness = { gloves: [0, 0], tub: [0, 0] };
                for (const { mesh, kind, albedo, centre, normal, cells } of seen) {
                    const part = /gloves|digits/.test(mesh) ? 'gloves' : mesh === 'cockpit-carbon-tub' ? 'tub' : null;
                    const worn = mesh.startsWith('driver-');
                    if (!worn && part === null) continue;
                    const display = neutralToneMap(shadeReference(cockpit.materials.uniforms, { albedo, normal, position: centre, kind }, shading), rig.exposure);
                    if (part) {
                        brightness[part][0] += luminance(display.map(srgbCode)) * cells;
                        brightness[part][1] += cells;
                    }
                    // The meter's saturated red: R / (R + G + B) in linear light.
                    if (worn && display[0] / (display[0] + display[1] + display[2]) >= FLASH_RULES.redSaturation) red += cells;
                }
                if (rig.night) {
                    (ratios[rigName] ??= []).push(brightness.gloves[0] / brightness.gloves[1] / (brightness.tub[0] / brightness.tub[1]));
                }
            }
            for (const [rigName, list] of Object.entries(ratios)) {
                const mean = list.reduce((sum, ratio) => sum + ratio, 0) / TURNS;
                const worst = Math.max(...list);
                report[colourway] = [mean, worst].map((ratio, i) => Math.max(report[colourway]?.[i] ?? 0, ratio));
                if (colourway !== 'ivory') {
                    assert.ok(mean <= NIGHT_MEAN && worst <= NIGHT_WORST,
                        `${colourway} ${tier} ${rigName}: over a turn of the car at night the gloves are ${mean.toFixed(2)}x as bright as the tub, ${worst.toFixed(2)}x at worst`);
                }
            }
            // Ivory keeps Padok's red trim, so the count is known to see red.
            assert.equal(red > 0, colourway === 'ivory', `${colourway} ${tier}: ${red} cells of saturated red on glove, gauntlet or sleeve`);
        }
        cockpit.dispose();
    }
    console.log(`  gloves against the tub at night, mean and worst over a turn of the car: ${Object.entries(report).map(([name, [mean, worst]]) => `${name} ${mean.toFixed(2)}x, ${worst.toFixed(2)}x`).join('; ')} (limits ${NIGHT_MEAN} and ${NIGHT_WORST}, ivory exempt)`);
}

// ── Glove, tub and sleeve: three tones at full lock ─────────────────────────

{
    // Where the arm fills the picture, over a turn of the car in the sun. Until
    // W7's second step the sleeve read 0.7 to 0.8x the glove there, and on
    // phones brighter than the tub behind it: one grey from the hand to the wall.
    const TURNS = 8;
    const TONE_STEP = 1.2;
    const SLEEVE_SHARE = 0.6;
    const cloth = luminance(new THREE.Color(PALETTE.sleeve.suit).toArray()) + 1e-4;
    const report = [];
    for (const lowPower of [false, true]) {
        const { cockpit, camera, telemetry } = mountCockpit(lowPower);
        cockpit.steeringWheel.rotation.z = ARM_RIG.lock;
        settle(cockpit, telemetry, 4);
        camera.updateMatrixWorld(true);
        const seen = paintCoverage(cockpit.group, camera).filter(({ cells }) => cells > 0);
        const tones = { glove: 0, tub: 0, sleeve: 0 };
        for (let turn = 0; turn < TURNS; turn++) {
            const rig = RIGS.day();
            rig.sunDirection.applyAxisAngle(new THREE.Vector3(0, 1, 0), turn * 2 * Math.PI / TURNS);
            cockpit.setLightRig(rig);
            settle(cockpit, telemetry);
            const sums = { glove: [0, 0], tub: [0, 0], sleeve: [0, 0] };
            for (const { mesh, kind, albedo, centre, normal, cells } of seen) {
                // The sleeve is the suit's cloth, without the gauntlet's lighter bands.
                const part = /gloves|digits/.test(mesh) ? 'glove' : mesh === 'cockpit-carbon-tub' ? 'tub'
                    : /forearm/.test(mesh) && luminance(albedo) <= cloth ? 'sleeve' : null;
                if (part === null) continue;
                const display = neutralToneMap(shadeReference(cockpit.materials.uniforms, { albedo, normal, position: centre, kind }, { lowPower, features: null }), rig.exposure);
                sums[part][0] += luminance(display.map(srgbCode)) * cells;
                sums[part][1] += cells;
            }
            for (const [part, [sum, cells]] of Object.entries(sums)) tones[part] += sum / cells / TURNS;
        }
        const said = `${lowPower ? 'low power' : 'desktop'}: glove ${tones.glove.toFixed(0)}, tub ${tones.tub.toFixed(0)}, sleeve ${tones.sleeve.toFixed(0)} of 255`;
        assert.ok(tones.sleeve <= SLEEVE_SHARE * tones.glove, `${said}: the sleeve reads ${(tones.sleeve / tones.glove).toFixed(2)}x the glove it runs into`);
        assert.ok(tones.glove >= TONE_STEP * tones.tub && tones.tub >= TONE_STEP * tones.sleeve, `${said}: three tones, each at least ${TONE_STEP}x the next`);
        report.push(said);
        cockpit.dispose();
    }
    console.log(`  at full lock in the sun, mean over a turn of the car: ${report.join('; ')}`);
}

// ── Twill density: the woven shell meets the printed face ───────────────────

{
    // One weave on the wheel: the panel per UV unit over PANEL_BOUNDS, the
    // shell per metre of its own UVs.
    const width = PANEL_BOUNDS.right - PANEL_BOUNDS.left;
    const height = PANEL_BOUNDS.top - PANEL_BOUNDS.bottom;
    close(PANEL_TWILL_SCALE[0] / width, TWILL_REPEATS_PER_METRE, 0.005 * TWILL_REPEATS_PER_METRE, 'panel twill across the face');
    close(PANEL_TWILL_SCALE[1] / height, TWILL_REPEATS_PER_METRE, 0.005 * TWILL_REPEATS_PER_METRE, 'panel twill up the face: square tows');
    assert.deepEqual([...CARBON_TWILL_SCALE], [TWILL_REPEATS_PER_METRE, TWILL_REPEATS_PER_METRE]);
    // The shell's UVs must be wheel-local metres (ExtrudeGeometry's world
    // UVs, offset per part as the builder likes), not a 0..1 unwrap, for that
    // scale to hold on the rolled edge and the paddles: no UV edge is longer
    // than the edge it maps, and typical edges keep most of their length.
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const cockpit = createCockpit({ lowPower });
        const body = cockpit.group.getObjectByName('cockpit-wheel-body');
        assert.equal(body.material, cockpit.materials.get('carbon'), 'the shell is the woven carbon kind');
        const { position, uv } = body.geometry.attributes;
        assert.ok(uv, 'the woven shell has UVs');
        const vertex = k => (body.geometry.index ? body.geometry.index.getX(k) : k);
        const count = body.geometry.index ? body.geometry.index.count : position.count;
        const ratios = [];
        const [p, q] = [new THREE.Vector3(), new THREE.Vector3()];
        for (let t = 0; t < count; t += 3) {
            for (let e = 0; e < 3; e++) {
                const [i, j] = [vertex(t + e), vertex(t + (e + 1) % 3)];
                const length = p.fromBufferAttribute(position, i).distanceTo(q.fromBufferAttribute(position, j));
                if (length > 1e-5) ratios.push(Math.hypot(uv.getX(i) - uv.getX(j), uv.getY(i) - uv.getY(j)) / length);
            }
        }
        ratios.sort((a, b) => a - b);
        assert.ok(ratios.at(-1) <= 1.01, `${tier}: shell UVs are metres, never stretched (worst ${ratios.at(-1).toFixed(2)}x)`);
        assert.ok(ratios[ratios.length >> 1] >= 0.5, `${tier}: shell UVs are metres, not collapsed (median ${ratios[ratios.length >> 1].toFixed(2)}x)`);
        cockpit.dispose();
    }
}

// ── Matte printed plate against the lacquered carbon (masked panel) ─────────

/** View-space point and normal on the printed face, from panel-local x, y (wheel-local metres). */
function panelPoint(cockpit, camera, x, y, normal = [0, 0, 1]) {
    const panel = cockpit.group.getObjectByName('cockpit-carbon-panel');
    const modelView = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, panel.matrixWorld);
    return {
        position: new THREE.Vector3(x, y, 0).applyMatrix4(modelView).toArray(),
        normal: new THREE.Vector3(...normal).normalize().applyMatrix3(new THREE.Matrix3().getNormalMatrix(modelView)).normalize().toArray(),
    };
}
const PANEL_CARBON = (() => {
    const [r, g, b] = PALETTE.panel.fallback;
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).toArray();
})();

for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const { cockpit, camera, telemetry } = mountCockpit(lowPower);
    const u = cockpit.materials.uniforms;
    const plate = new THREE.Color(PALETTE.panel.plate).toArray();
    for (const rigName of ['day', 'dayAhead']) {
        const rig = RIGS[rigName]();
        cockpit.setLightRig(rig);
        settle(cockpit, telemetry);
        camera.updateMatrixWorld(true);
        const shadePanel = (albedo, lacquer, point) => shadeReference(u, { albedo, ...point, kind: 'panel', lacquer }, { lowPower });
        // Under the rotaries, inside the plate (x ±0.101, y -0.1015..0).
        const onPlate = panelPoint(cockpit, camera, 0.03, -0.05);
        assert.deepEqual(shadePanel(plate, 1, onPlate), shadeReference(u, { albedo: plate, ...onPlate, kind: 'panel' }, { lowPower }),
            'lacquer 1 is exactly the unmasked panel');
        // With no albedo only reflections remain. Over the orientations a
        // turning wheel sweeps, the plate's brightest glint (the sun's lobe on
        // desktop, the sky's sheen on low power) keeps at most about half of
        // the lacquer's.
        let [gloss, matte] = [0, 0];
        for (let tiltX = -40; tiltX <= 40; tiltX += 5) {
            for (let tiltY = -40; tiltY <= 40; tiltY += 5) {
                const [nx, ny] = [Math.sin(THREE.MathUtils.degToRad(tiltX)), Math.sin(THREE.MathUtils.degToRad(tiltY))];
                const point = panelPoint(cockpit, camera, 0.03, -0.05, [nx, ny, Math.sqrt(1 - nx * nx - ny * ny)]);
                gloss = Math.max(gloss, luminance(shadePanel([0, 0, 0], 1, point)));
                matte = Math.max(matte, luminance(shadePanel([0, 0, 0], 0, point)));
            }
        }
        assert.ok(gloss > 0 && matte <= 0.55 * gloss,
            `${tier} ${rigName}: the plate is matte (peak reflection ${(matte / gloss).toFixed(2)} of the lacquer's)`);
        // And the two read as different materials in tone as well, either way
        // round: the palette's plate tones darker than the lifted carbon
        // (PALETTE.panel.plate), a lighter pod is the other valid choice.
        const plateTone = luminance(neutralToneMap(shadePanel(plate, 0, onPlate), rig.exposure));
        const carbonTone = luminance(neutralToneMap(shadePanel(PANEL_CARBON, 1, panelPoint(cockpit, camera, -0.13, -0.1)), rig.exposure));
        const plateToCarbon = plateTone / carbonTone;
        assert.ok(Math.max(plateToCarbon, 1 / plateToCarbon) >= 1.25,
            `${tier} ${rigName}: plate and carbon separate in tone (the plate tones ${plateToCarbon.toFixed(2)}x the carbon)`);
    }
    cockpit.dispose();
}

// ── Anodised alloy: its colour reads, its bezels separate from the carbon ────

{
    const ANODISED = ['buttonBezel', 'rotaryBezel', 'knobStrat', 'knobMulti', 'knobMode', 'rollerEntry', 'rollerMid', 'rollerExit', 'rollerHighSpeed'];
    const saturation = rgb => (Math.max(...rgb) - Math.min(...rgb)) / Math.max(...rgb);
    const dominant = rgb => rgb.indexOf(Math.max(...rgb));
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const { cockpit, camera, telemetry } = mountCockpit(lowPower);
        const u = cockpit.materials.uniforms;
        for (const rigName of ['day', 'dayAhead']) {
            const rig = RIGS[rigName]();
            cockpit.setLightRig(rig);
            settle(cockpit, telemetry);
            camera.updateMatrixWorld(true);
            const wheel = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, cockpit.steeringWheel.matrixWorld);
            const faceOn = (x, y, z) => ({
                position: new THREE.Vector3(x, y, z).applyMatrix4(wheel).toArray(),
                normal: new THREE.Vector3(0, 0, 1).applyMatrix3(new THREE.Matrix3().getNormalMatrix(wheel)).normalize().toArray(),
            });
            const tone = (kind, albedo, point) => neutralToneMap(shadeReference(u, { albedo, ...point, kind }, { lowPower }), rig.exposure);
            // The MULTI knob's top: face-on, it reflects the driver's dark suit.
            const knobTop = faceOn(0, -0.066, 0.047);
            for (const key of ANODISED) {
                const albedo = new THREE.Color(PALETTE.wheel[key]).toArray();
                const anodised = tone('alloy', albedo, knobTop);
                const moulded = tone('controls', albedo, knobTop);
                const share = luminance(anodised) / luminance(moulded);
                assert.ok(share >= 0.6, `${tier} ${rigName} ${key}: anodised reads as its colour, not near-black (${share.toFixed(2)} of a moulded cap)`);
                if (saturation(albedo) > 0.25) assert.equal(dominant(anodised), dominant(albedo), `${tier} ${rigName} ${key}: keeps its hue`);
            }
            const bezel = luminance(tone('alloy', new THREE.Color(PALETTE.wheel.buttonBezel).toArray(), faceOn(0.148, -0.004, 0.035)));
            const carbon = luminance(neutralToneMap(shadeReference(u, { albedo: PANEL_CARBON, ...panelPoint(cockpit, camera, -0.13, -0.1), kind: 'panel' },
                { lowPower }), rig.exposure));
            assert.ok(bezel >= 1.25 * carbon, `${tier} ${rigName}: bezels ring the caps against the lifted carbon (${(bezel / carbon).toFixed(2)}x)`);
        }
        cockpit.dispose();
    }
}

// ── Palette: one warm accent, coded caps ─────────────────────────────────────

{
    const rgb = value => (typeof value === 'number'
        ? [(value >> 16) & 255, (value >> 8) & 255, value & 255]
        : [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)));
    const hsv = value => {
        const [r, g, b] = rgb(value);
        const max = Math.max(r, g, b);
        const range = max - Math.min(r, g, b);
        const sector = !range ? 0 : max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
        return { hue: sector * 60, saturation: max ? range / max : 0 };
    };
    const colours = [];
    for (const [section, entries] of Object.entries({ wheel: PALETTE.wheel, panel: PALETTE.panel })) {
        for (const [key, value] of Object.entries(entries)) {
            if (key === 'fallback') continue;
            for (const [i, colour] of (Array.isArray(value) ? value : [value]).entries()) {
                if (typeof colour === 'string') assert.match(colour, /^#[0-9a-f]{6}$/i, `PALETTE.${section}.${key}: a plain canvas colour`);
                colours.push({ name: Array.isArray(value) ? `${key}[${i}]` : key, ...hsv(colour) });
            }
        }
    }
    // Padok red (a saturated red) only on the paddle tips, the MULTI dot and
    // the wordmark dot; PL's cap, the oxblood roller and MODE's red end stay
    // below it.
    const padokRed = colours.filter(({ hue, saturation }) => (hue <= 10 || hue >= 350) && saturation >= 0.8).map(({ name }) => name).sort();
    assert.deepEqual(padokRed, ['brandDot', 'multiDot', 'paddleTip'], 'a single warm accent');
    // Saturated caps only for the six coded functions; N, SM, DRINK and PC neutral.
    const caps = colours.filter(({ name }) => name.startsWith('cap'));
    const coded = caps.filter(({ saturation }) => saturation >= 0.4).map(({ name }) => name).sort();
    const neutral = caps.filter(({ saturation }) => saturation < 0.15).map(({ name }) => name).sort();
    assert.deepEqual(coded, ['capBoost', 'capMark', 'capOvertake', 'capPitLimiter', 'capRadio', 'capRain']);
    assert.deepEqual(neutral, ['capGraphite', 'capNeutral', 'capSteel']);
    assert.equal(caps.length, coded.length + neutral.length, 'every cap is either coded or neutral');
    // Keys the redesign retired: nothing may paint them.
    const retired = {
        wheel: ['buttonRadio', 'buttonOvertake', 'buttonNeutral', 'buttonPit', 'buttonLowerLeft', 'buttonLowerRight', 'rotaryBrakeBias',
            'rotaryDiff', 'screwHead', 'screwSlot', 'paddleInset', 'screenBacking', 'gripSeam', 'rotaryNotch'],
        panel: ['accent', 'accentHighlight', 'weaveWarp', 'satinHighlight'],
        sleeve: ['highlight'],
    };
    for (const [section, keys] of Object.entries(retired)) {
        for (const key of keys) assert.ok(!(key in PALETTE[section]), `PALETTE.${section}.${key} is retired`);
    }
    // The 1x1 fallback is opaque: a masked panel without a canvas reads as lacquer.
    assert.equal(PALETTE.panel.fallback[3], 255);
}

// ── Vertex colours are albedo x occlusion (contract K1); carbon hue ─────────

{
    const albedo = new THREE.Color(0x808080);
    const box = shade(new THREE.BoxGeometry(1, 1, 1), 0x808080, { profile: 'sleeve', occlusion: 0.5 });
    const colors = box.attributes.color.array;
    for (let i = 0; i < colors.length; i += 3) {
        close(colors[i], albedo.r * 0.5, 1e-6, 'no light is baked, whatever the normal or the profile');
    }
    assert.ok(box.attributes.normal, 'normals survive for the shader');
    box.dispose();
    const rim = tubShade(0, 1);
    const footwell = tubShade(-0.3, 0.4);
    assert.ok(rim[0] > footwell[0], 'the lining darkens into the footwell');

    const hueOf = ([r, g, b]) => [r / b, g / b];
    const carbons = {
        'wheel.body': new THREE.Color(PALETTE.wheel.body).toArray(),
        'wheel.paddle': new THREE.Color(PALETTE.wheel.paddle).toArray(),
        'shell.carbon': [...PALETTE.shell.carbon],
        'shell.rail': new THREE.Color(PALETTE.shell.rail).toArray(),
        'shell.frontLip': new THREE.Color(PALETTE.shell.frontLip).toArray(),
        'tubShade': rim,
    };
    const [redWeight, greenWeight] = hueOf(CARBON_HUE);
    for (const [name, color] of Object.entries(carbons)) {
        const [red, green] = hueOf(color);
        close(red, redWeight, 0.03, `${name}: one carbon hue (red weight)`);
        close(green, greenWeight, 0.03, `${name}: one carbon hue (green weight)`);
    }
    // Cooler than grey by a trace, never by the car carbon's 0.73: Neutral's
    // toe multiplies a dark's bias on screen.
    assert.ok(redWeight > 0.92 && redWeight < 1 && greenWeight >= redWeight && greenWeight < 1, `the carbon's hue ${CARBON_HUE.join(' : ')} is close to grey`);
}

// ── GPU: every lit program compiles, links and draws; the mask on pixels ────

/**
 * Runs in headless Chromium (SwiftShader), synchronous on purpose: --dump-dom
 * serialises the page at the load event, which module scripts delay until
 * they finish. Every kind of both tiers draws a frame-filling quad under the
 * no-rig light; the panel draws with an opaque print and with alpha 0.5
 * (128), plain and masked.
 */
const HARNESS_MODULE = `
import * as THREE from 'three';
import { CHASE_TUNING, onboardVerticalFov } from '/game/camera.js';
import { createCockpit } from '/game/cockpit.js';
import { ONBOARD_EYE } from '/game/cockpitFraming.js';
import { createCockpitMaterials, textureFromCanvas } from '/game/cockpitMaterials.js';
import { SMEAR_FADE } from '/game/cockpitLighting.js';
import { setCoverageMask } from '/game/cockpitShared.js';
import { createTearOff } from '/game/cockpitTearOff.js';
import { TEAR_OFF, createGesture } from '/game/visorTimeline.js';

const results = { checks: [], errors: [] };
const originalError = console.error;
console.error = (...parts) => {
    results.errors.push(parts.map(String).join(' ').slice(0, 4000));
    originalError(...parts);
};
// A non-empty program log (three warns with it) is a driver complaint too.
const originalWarn = console.warn;
console.warn = (...parts) => {
    const text = parts.map(String).join(' ');
    if (text.includes('WebGLProgram')) results.errors.push(text.slice(0, 4000));
    originalWarn(...parts);
};
const record = (name, ok, detail = '') => results.checks.push({ name, ok: Boolean(ok), detail: String(detail) });

try {
    const SIZE = 32;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(SIZE, SIZE, false);
    const target = new THREE.WebGLRenderTarget(SIZE, SIZE, { type: THREE.FloatType, depthBuffer: false });
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 10);
    camera.updateMatrixWorld();
    // A quad facing the eye that fills the frame; its UVs span a few tows,
    // so the weave resolves over the pixels.
    const geometry = new THREE.PlaneGeometry(1, 1).translate(0, 0, -0.5);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.02, uv.getY(i) * 0.02);
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(uv.count * 3).fill(0.4), 3));
    const mesh = new THREE.Mesh(geometry);
    mesh.frustumCulled = false;
    const rgbaGeometry = geometry.clone();
    rgbaGeometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(uv.count * 4).fill(0.4), 4));
    // The same quad turned 45° about y: its normal leans to +x (and the eye),
    // it still fills the frame, and its nearest point is 0.35 m away.
    const tilted = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 4).translate(0, 0, -0.5);
    tilted.setAttribute('color', new THREE.Float32BufferAttribute(new Array(tilted.attributes.position.count * 3).fill(0.4), 3));
    const scene = new THREE.Scene();
    scene.add(mesh);
    const pixels = new Float32Array(SIZE * SIZE * 4);
    const draw = material => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
        const luma = new Float32Array(SIZE * SIZE);
        for (let i = 0; i < luma.length; i++) luma[i] = 0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2];
        const program = renderer.properties.get(material).currentProgram;
        return { luma, program, linked: Boolean(program) && program.diagnostics?.runnable !== false };
    };
    const drawOverOpaque = material => {
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 1);
        renderer.clear();
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
        return Float32Array.from(pixels);
    };
    const mean = luma => luma.reduce((sum, value) => sum + value, 0) / luma.length;
    const drew = ({ luma, linked }) => linked && luma.every(Number.isFinite) && mean(luma) > 0;
    const maxDiff = (a, b) => a.reduce((worst, value, i) => Math.max(worst, Math.abs(value - b[i])), 0);
    // Neighbour-to-neighbour change: the weave's tows, not the smooth light gradient.
    const texture = luma => {
        let sum = 0;
        for (let y = 0; y < SIZE - 1; y++) {
            for (let x = 0; x < SIZE - 1; x++) {
                const i = y * SIZE + x;
                sum += Math.abs(luma[i + 1] - luma[i]) + Math.abs(luma[i + SIZE] - luma[i]);
            }
        }
        return sum / (2 * (SIZE - 1) ** 2);
    };
    const print = alpha => {
        const data = new Uint8Array(16);
        for (let i = 0; i < 16; i += 4) data.set([110, 115, 121, alpha], i);
        const map = new THREE.DataTexture(data, 2, 2);
        map.colorSpace = THREE.SRGBColorSpace;
        map.needsUpdate = true;
        return map;
    };
    const lacquerPrint = print(255);
    const platePrint = print(128);
    // The wheel's way to print the plate: paint, then destination-out 0.5.
    // The upload un-premultiplies that alpha (at most 2/255 on RGB).
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(110, 115, 121)';
    ctx.fillRect(0, 0, 4, 4);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(0, 0, 4, 4);
    const canvasPlate = textureFromCanvas(canvas, [0, 0, 0, 255], true);
    const context = { camera, group: null, steeringWheel: null, telemetry: null };
    const sets = [];
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const plain = createCockpitMaterials({ lowPower });
        const masked = createCockpitMaterials({ lowPower });
        sets.push(plain, masked);
        plain.update(context, 1 / 60);
        masked.update(context, 1 / 60);
        const kinds = ['carbon', 'rubber', 'controls', 'fabric', 'suit', 'padding', 'trim', 'alloy', 'emissive'].map(kind => [kind, plain.get(kind)]);
        for (const [name, material] of [...kinds, ['tub', plain.tub()], ['display', plain.map('display', lacquerPrint)]]) {
            const frame = draw(material);
            record(tier + ' ' + name + ': compiles, links and draws', drew(frame), mean(frame.luma));
        }
        // The tear-off's free glove: fabric's pixels at rest; a smear fades
        // the trailing side, so it covers only part of the pixel.
        const free = plain.get('fabricFree');
        const fabricFrame = draw(plain.get('fabric'));
        const freeFrame = draw(free);
        record(tier + ' fabricFree: compiles, links and draws', drew(freeFrame) && freeFrame.program !== fabricFrame.program, mean(freeFrame.luma));
        const freeDrift = maxDiff(freeFrame.luma, fabricFrame.luma);
        record(tier + ' fabricFree at rest draws exactly fabric', freeDrift <= 1e-6 * mean(fabricFrame.luma), freeDrift);
        // On the turned quad a smear to -x, across the sight lines, finds
        // every vertex on its trailing side: coverage fades to 1 - 0.65
        // (alpha left 0.65 over the opaque buffer). One that moves it less
        // than SMEAR_FADE.from on screen (0.4 mm at 0.35 m and more) changes
        // no pixel: no switch at the first sub-pixel of motion (review r3).
        mesh.geometry = tilted;
        const rested = drawOverOpaque(free);
        free.uniforms.uSmear.value.set(-0.05, 0, 0);
        const smeared = drawOverOpaque(free);
        free.uniforms.uSmear.value.set(-0.0004, 0, 0);
        const crawl = drawOverOpaque(free);
        free.uniforms.uSmear.value.set(0, 0, 0);
        mesh.geometry = geometry;
        let restAlpha = 0;
        let faded = 0;
        let drawn = 0;
        let smearLow = 1;
        let smearHigh = 0;
        for (let i = 3; i < rested.length; i += 4) {
            restAlpha = Math.max(restAlpha, rested[i]);
            if (smeared[i] >= 1 - 1e-6) continue;
            drawn++;
            smearLow = Math.min(smearLow, smeared[i]);
            smearHigh = Math.max(smearHigh, smeared[i]);
            if (smeared[i] > 0.5 && smeared[i] < 0.8) faded++;
        }
        record(tier + ' fabricFree: a smear across the sight lines fades the trailing side (coverage)',
            restAlpha <= 1e-6 && drawn > rested.length / 8 && faded === drawn,
            'rest a ' + restAlpha + ', smeared a ' + smearLow + '..' + smearHigh + ' on ' + faded + '/' + drawn + ' px');
        const crawlDrift = maxDiff(crawl, rested);
        record(tier + ' fabricFree: a smear under SMEAR_FADE.from draws the resting pixels', crawlDrift <= 1e-6, crawlDrift);
        // The film: unlit RGBA vertex colours, both sides.
        mesh.geometry = rgbaGeometry;
        const filmFrame = draw(plain.get('film'));
        mesh.geometry = geometry;
        record(tier + ' film: compiles, links and draws', drew(filmFrame), mean(filmFrame.luma));
        const panel = plain.map('panel', lacquerPrint);
        const maskedPanel = masked.map('panel', lacquerPrint, { mask: true });
        const plainLacquer = draw(panel);
        panel.uniforms.uMap.value = platePrint;
        const plainPlate = draw(panel);
        const maskedLacquer = draw(maskedPanel);
        maskedPanel.uniforms.uMap.value = platePrint;
        const maskedPlate = draw(maskedPanel);
        record(tier + ' panel, plain and masked: compile, link and draw as two programs',
            [plainLacquer, plainPlate, maskedLacquer, maskedPlate].every(drew) && maskedPlate.program !== plainPlate.program);
        const ignored = maxDiff(plainLacquer.luma, plainPlate.luma);
        record(tier + ': without the mask the panel ignores alpha', ignored === 0, ignored);
        const same = maxDiff(plainLacquer.luma, maskedLacquer.luma);
        record(tier + ': alpha 1 through the mask is the lacquered panel', same <= 1e-4 * mean(plainLacquer.luma), same);
        const [weave, flat] = [texture(maskedLacquer.luma), texture(maskedPlate.luma)];
        record(tier + ': alpha 0.5 prints a matte plate without the weave',
            maxDiff(maskedLacquer.luma, maskedPlate.luma) > 1e-3 * mean(maskedLacquer.luma) && flat < 0.25 * weave, weave + ' vs ' + flat);
        maskedPanel.uniforms.uMap.value = canvasPlate;
        const printedPlate = draw(maskedPanel);
        const drift = maxDiff(printedPlate.luma, maskedPlate.luma) / mean(maskedPlate.luma);
        record(tier + ': a canvas plate (destination-out 0.5) is that same matte plate', drew(printedPlate) && drift <= 0.03, drift);
        // The coverage mask on pixels, over a buffer at alpha 1: an opaque
        // layer leaves alpha 0 for the composer's grade; switched off
        // (setCoverageMask, every path without a composer) it keeps alpha 1
        // and draws exactly the same colour.
        for (const [name, material] of [['carbon', plain.get('carbon')], ['emissive', plain.get('emissive')], ['display', plain.map('display', lacquerPrint)]]) {
            const withMask = drawOverOpaque(material);
            const changed = setCoverageMask(scene, false);
            const withoutMask = drawOverOpaque(material);
            setCoverageMask(scene, true);
            let maskedAlpha = 0;
            let keptAlpha = 1;
            let colour = 0;
            for (let i = 0; i < withMask.length; i += 4) {
                maskedAlpha = Math.max(maskedAlpha, withMask[i + 3]);
                keptAlpha = Math.min(keptAlpha, withoutMask[i + 3]);
                for (let c = 0; c < 3; c++) colour = Math.max(colour, Math.abs(withMask[i + c] - withoutMask[i + c]));
            }
            record(tier + ' ' + name + ': the mask writes alpha 0, switched off it keeps alpha 1 with the same colour',
                changed === 1 && maskedAlpha <= 1e-6 && keptAlpha >= 1 - 1e-6 && colour <= 1e-6,
                'changed ' + changed + ', masked a ' + maskedAlpha + ', kept a ' + keptAlpha + ', colour ' + colour);
        }
    }
    for (const set of sets) set.dispose();
    tearOffOnPixels(renderer);
} catch (error) {
    results.errors.push(String(error && error.stack || error));
}

/**
 * The whole tear-off on the real free glove (review r3), at 30, 60 and 144
 * Hz, both tiers ('full' 75° 16:9 desktop, 'close' 90° 812x375 low power),
 * a high and a low side sun. Only the free fist draws, into a float target
 * at alpha 1: its coverage is 1 - alpha (COVERAGE_BLENDING), its linear
 * luminance colour / coverage, measured with the smear and without it.
 *   - Smear: a glove that hardly moves on screen stays solid (mean coverage
 *     >= 0.99 under 0.012 NDC per frame, ~6 px at 1080p; >= 0.9 under 0.03).
 *   - Release and regrip, where the glove overlaps its resting picture (25%
 *     or more of it, both frames): coverage changes by at most 0.1 a frame,
 *     luminance by at most 10% a frame (20% a 30 Hz frame: a low sun's
 *     shade edge is crossed in fewer, longer frames); at the grip (80% of it
 *     overlapping) it is within 15% of the resting glove. The light
 *     placement's slide (a dark pulse, then a 60% pop onto the grip) and the
 *     ghost (coverage 0.35 at a crawl) both fail this.
 */
function tearOffOnPixels(renderer) {
    const PITCH = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
    const sun = (elevation, azimuth) => {
        const e = THREE.MathUtils.degToRad(elevation);
        const a = THREE.MathUtils.degToRad(azimuth);
        return {
            sunDirection: new THREE.Vector3(-Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)),
            sunColor: new THREE.Color(0xfff0d0).multiplyScalar(2.2),
            hemisphereSky: new THREE.Color(0xd6e0ea).multiplyScalar(0.39), hemisphereGround: new THREE.Color(0x6e7060).multiplyScalar(0.3),
            fillDirection: null, fillColor: null, spotLights: [], environmentIntensity: 0.5, exposure: 0.857, tunnel: 0, wet: 0, night: 0,
            skyZenith: new THREE.Color(0.42, 0.62, 1), skyHorizon: new THREE.Color(1.05, 1.12, 1.2),
        };
    };
    const rigs = [['high sun', sun(52, 20)], ['low side sun', sun(18, 90)]];
    const tiers = [[false, 'full', 75, 320, 180], [true, 'close', 90, 406, 188]];
    for (const [lowPower, framing, fovH, W, H] of tiers) {
        const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
        const px = new Float32Array(W * H * 4);
        let driver = null;
        const cockpit = createCockpit({ lowPower, tearOffFactory: options => { driver = options.hands; return createTearOff(options); } });
        const view = new THREE.PerspectiveCamera(onboardVerticalFov(fovH, W / H, framing === 'full'), W / H, 0.045, 2000);
        const scene = new THREE.Scene();
        scene.add(view);
        view.add(cockpit.group);
        cockpit.group.quaternion.copy(PITCH);
        cockpit.group.position.set(ONBOARD_EYE.side, -ONBOARD_EYE.lift, ONBOARD_EYE.forward).applyQuaternion(PITCH);
        const gesture = createGesture();
        cockpit.setTearOff(gesture);
        const telemetry = { aspect: W / H, fov: view.fov, framing, hasModel: true, speedMs: 60 };
        const meshes = [];
        cockpit.group.traverse(object => { if (object.isMesh) meshes.push(object); });
        const fist = driver.freeFist;
        const smear = fist.material.uniforms.uSmear.value;
        const kept = new THREE.Vector3();
        const shot = () => {
            view.updateMatrixWorld(true);
            const saved = meshes.map(m => m.visible);
            for (const m of meshes) m.visible = m === fist && m.visible;
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 1);
            renderer.clear();
            renderer.render(scene, view);
            renderer.readRenderTargetPixels(target, 0, 0, W, H, px);
            meshes.forEach((m, i) => { m.visible = saved[i]; });
            return Float32Array.from(px);
        };
        const measure = () => {
            const smeared = shot();
            kept.copy(smear);
            smear.set(0, 0, 0);
            const still = shot();
            smear.copy(kept);
            const mask = new Uint8Array(W * H);
            let n = 0;
            let cx = 0;
            let cy = 0;
            let light = 0;
            let drawn = 0;
            let covered = 0;
            for (let i = 0; i < W * H; i++) {
                const c = 1 - still[i * 4 + 3];
                if (c > 0.5) {
                    mask[i] = 1;
                    n++;
                    cx += i % W;
                    cy += Math.floor(i / W);
                    light += (0.2126 * still[i * 4] + 0.7152 * still[i * 4 + 1] + 0.0722 * still[i * 4 + 2]) / c;
                }
                const s = 1 - smeared[i * 4 + 3];
                if (s > 0.004) {
                    drawn++;
                    covered += s;
                }
            }
            return { mask, n, cx: n ? cx / n : 0, cy: n ? cy / n : 0, light: n ? light / n : 0, alpha: drawn ? covered / drawn : 1 };
        };
        for (const [rigName, rig] of rigs) {
            cockpit.setLightRig(rig);
            for (const hz of [30, 60, 144]) {
                const label = (lowPower ? 'low power' : 'desktop') + ' ' + rigName + ' ' + hz + ' Hz tear-off';
                gesture.active = false;
                for (let i = 0; i < 4; i++) cockpit.update(telemetry, 1 / hz);
                gesture.active = true;
                gesture.t = 0;
                cockpit.update(telemetry, 1 / hz);
                const rest = measure();
                const worst = { slow: 1, crawl: 1, alphaStep: 0, lightStep: 0, lightOff: 0 };
                let last = rest;
                let lastOverlap = 1;
                let frames = 0;
                for (let k = 1; k / hz < TEAR_OFF.total; k++) {
                    gesture.t = k / hz;
                    cockpit.update(telemetry, 1 / hz);
                    const m = measure();
                    let overlap = 0;
                    for (let i = 0; i < W * H; i++) if (m.mask[i] && rest.mask[i]) overlap++;
                    overlap = m.n ? overlap / m.n : 0;
                    if (m.n >= 50 && last.n >= 50) {
                        frames++;
                        const motion = Math.hypot(m.cx - last.cx, m.cy - last.cy) / (H / 2);
                        if (motion < 0.012) worst.crawl = Math.min(worst.crawl, m.alpha);
                        if (motion < 0.03) worst.slow = Math.min(worst.slow, m.alpha);
                        const home = gesture.t < TEAR_OFF.reach || gesture.t >= TEAR_OFF.regrip;
                        if (home && overlap >= 0.25 && lastOverlap >= 0.25) {
                            worst.alphaStep = Math.max(worst.alphaStep, Math.abs(m.alpha - last.alpha));
                            worst.lightStep = Math.max(worst.lightStep, Math.abs(m.light / last.light - 1));
                        }
                        if (home && overlap >= 0.8) worst.lightOff = Math.max(worst.lightOff, Math.abs(m.light / rest.light - 1));
                    }
                    last = m;
                    lastOverlap = overlap;
                }
                gesture.active = false;
                cockpit.update(telemetry, 1 / hz);
                record(label + ': a slow glove stays solid, release and regrip neither pulse nor pop',
                    frames > 10 && worst.crawl >= 0.99 && worst.slow >= 0.9 && worst.alphaStep <= 0.1
                        && worst.lightStep <= 0.1 * Math.max(1, 60 / hz) && worst.lightOff <= 0.15,
                    JSON.stringify(worst) + ' over ' + frames + ' frames');
            }
        }
        cockpit.dispose();
        target.dispose();
    }
}
document.getElementById('result').textContent = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
`;

const HARNESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/","three/examples/jsm/":"/three/examples/jsm/"}}</script>
</head><body><pre id="result">pending</pre><script type="module" src="/harness.js"></script></body></html>`;

/** @returns {string|null} */
function findChromium() {
    return [
        process.env.PADOK_CHROME,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ].find(path => path && existsSync(path)) ?? null;
}

/** Read-only static server: three and the game modules plus the generated harness. */
function startServer() {
    const mounts = [['/three/', join(ROOT, 'node_modules', 'three')], ['/game/', join(ROOT, 'resources', 'js', 'game')]];
    const memory = new Map([['/harness.html', ['text/html', HARNESS_HTML]], ['/harness.js', ['text/javascript', HARNESS_MODULE]]]);
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        if (memory.has(path)) {
            const [type, body] = memory.get(path);
            response.writeHead(200, { 'content-type': type });
            response.end(body);
            return;
        }
        for (const [prefix, folder] of mounts) {
            if (!path.startsWith(prefix)) continue;
            const file = normalize(join(folder, path.slice(prefix.length)));
            if (!file.startsWith(folder + sep) || !existsSync(file)) break;
            response.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
            response.end(readFileSync(file));
            return;
        }
        response.writeHead(404);
        response.end();
    });
    return new Promise(ready => server.listen(0, '127.0.0.1', () => ready(server)));
}

/** @returns {Promise<string>} The DOM Chromium dumped at the load event. */
function dumpDom(browser, url) {
    const profile = mkdtempSync(join(tmpdir(), 'padok-lighting-'));
    const child = spawn(browser, [
        '--headless=new', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${profile}`, '--dump-dom', url,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    return new Promise((done, fail) => {
        const timer = setTimeout(() => {
            child.kill();
            fail(new Error('headless Chromium timed out after 180 s'));
        }, 180_000);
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
        const dom = await dumpDom(browser, `http://127.0.0.1:${server.address().port}/harness.html`);
        const match = /<pre id="result">([^<]*)<\/pre>/.exec(dom);
        assert.ok(match && match[1] !== 'pending', 'the GPU harness did not report (module failed to load?)');
        const results = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        for (const { name, ok, detail } of results.checks) {
            if (!ok) console.error(`FAIL gpu: ${name} ${detail}`);
        }
        for (const error of results.errors) console.error(`GPU error: ${error}`);
        assert.equal(results.errors.length, 0, 'the GPU harness logged errors (a shader failed to compile?)');
        assert.equal(results.checks.length, 58, `expected 58 GPU checks, ${results.checks.length} ran`);
        assert.ok(results.checks.every(check => check.ok), 'GPU checks failed');
        return results.checks.length;
    } finally {
        server.close();
    }
}

const gpuPassed = await gpuChecks();
console.log('Cockpit lighting: materials, GLSL guards and links, panel mask, twill, opening, rig reduction, head motion, floodlights,'
    + ` allocation-free update, CPU reference, matte plate, anodised alloy and palette pass${gpuPassed ? ` + ${gpuPassed} GPU checks (SwiftShader)` : ''}.`);
