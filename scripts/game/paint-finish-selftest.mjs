/**
 * The player car's paint finish on the „Падок P26" (ultra U3, step-5 plan
 * §3.1–3.2, §6.2: P2, the halo lacquer, P6, P7; P5 is NO-GO) on the
 * shipped template.
 *
 * Node:
 * - carFinish.js's interface (FINISH_PATCH, the uniform set, the tier gloss,
 *   DRY_ENV_INTENSITY = atmosphere's dry day) and its variants: basic
 *   (desktop Medium), basic-raw (desktop Low: no carbon lacquer), full (High
 *   / Ultra: PADOK_FINISH_FULL, P2, the twill, RE_Direct_PadokFinish, one
 *   sampler more), low (phones: no clear coat, no carbon block, no sampler);
 *   P2 only in full (the lead's decision: desktop High / Ultra); no P5 peel
 *   and no USE_ANISOTROPY anywhere; install / switch / remove keep one patch;
 * - the patch is last on a game-like paint (… → dirt → marbles → car-light
 *   → padok-finish) and its code lands after every other patch's: the
 *   direct-light floor after the wet coat, the IBL roughness before
 *   lights_fragment_maps, P2 after it and before car-light, the clamp before
 *   opaque_fragment;
 * - P2's terms (full): the road and horizon at the paint's base environment
 *   strength (never the weather's), on the base layer and the coat alike;
 *   the wing hit through the box's top face only; the halo's tub term
 *   (region 8, only on a GLB that has it); the other variants: the tunnel
 *   scale on every IBL input and no vertex ray; no sky match anywhere;
 * - fitWingBox on the shipped LOD0 body: ahead of the front hubs + 0.45 m,
 *   below 0.35 m, a red wing top in the Padok livery;
 * - updateFinish: the ground's ambient and sun parts (three's /π), the wet
 *   road, the horizon, the wing, the tub, the tunnel scale (tunnelLit → 1),
 *   the tier gloss, the body frame and the sun in it; the Game adapter's
 *   stepPlayerFinish → updateFinish (and the weather factor on every car)
 *   allocation-free (a TurboFan probe with a leak control) and on this
 *   frame's body and eye even when nothing refreshed their world matrices;
 * - the weather: every P26 material's environment (the player's and the
 *   rivals' paints, tyres, trim, the ghost) × the scene's environment ÷ the
 *   dry day's (0.44 in full rain, in 1/32 steps; 1 at night), written only when it moves,
 *   back to the base with the switch off;
 * - the Game adapter: syncPlayerFinish installs (variant by render tier),
 *   switches and removes the finish on the player's paint and ghost, fits
 *   the wing box, and sets the halo lacquer (every car) and the P7 film
 *   (desktop: every car; phones: the player) with it; syncRivalPaints for
 *   rivals built later; no carEffects → no finish; the procedural stand-in
 *   (a GLB that did not load: carEffects on) → no finish and no throw;
 * - W7 item 1: every car's rubber, wheel cover (with its inlaid ring), compound
 *   ring and far-wheel slot under the switch, darker on phones (whose compound
 *   ring stays), nothing on R or on the procedural stand-in; values only; on
 *   screen the cover reads at least 1.15 × the rubber and the LOD2 wheel within
 *   10 % of the LOD1 one;
 * - W7 item 1, the desktop tread (carTyres.js): one patch per tyre, by three's
 *   own program key three programs before and after on L, M, H and U, and not a
 *   letter changed on P, on R and with the flag off; its text run on the CPU: no
 *   line drawn under 2.5 pixels a period, a mean of 1, grooves only in the wet;
 *   on the shipped meshes the same picture at every angle of the wheel, and
 *   nothing for the flash meter at 30, 60 and 120 fps; the light a tyre keeps
 *   in the shade, the cover ≥ 1.15 × the rubber there too, the same under every
 *   sky atmosphere.js can sample; the tunnel on the whole tyre; both gone before
 *   the LOD2 wheels;
 * - W7 item 4: the halo, its see-through pillar and the pillar's foot, the
 *   mirror housings, the raw carbon and the suspension links dark for the
 *   driver's eye only, through the real camera and TV director: chase,
 *   onboard, replay (TV, T-cam, pod, heli, onboard) and back, the sidepods and
 *   every other slot as they were; dark in the still before the start too when
 *   the saved view is the cockpit, and again after a rescue tier; the geometry
 *   for it made with the finish, behind the loading screen;
 * - W7's lazy parts: `loading` covers the download and the build, never
 *   rejects (a download that fails, a part that throws), nothing on a phone
 *   or by day (the night picture); the night picture on every car, again after
 *   Game re-points them, the scene's map while the switch is off;
 * - the twill stays in the finish's uniforms on every variant once it exists
 *   (Game.dispose's reach after High → Medium), and taking the finish off a
 *   paint releases it;
 * - carPaint.js: SLOTS 9 with the halo's row and PADOK_HALO_WAS (prow's),
 *   uHaloLacquer and setHaloLacquer (paint uniform; the base layer
 *   index-matched under the coat; the ghost a rough dielectric fading into
 *   its boot), the P7 film behind uWetFilm / setWetFilm (paint and tyres),
 *   tier R's decode of region 8 (no satin).
 * --gpu (headless Chromium, SwiftShader):
 * - the programs compile and link: the player (desktop basic and full,
 *   phone) with dirt, marbles, car-light and the finish under a PMREM env,
 *   its ghost pillar, a rival; one program per variant; ≤ 14 samplers;
 * - W7's tread: three desktop tyre programs with it, the phone's two without;
 *   the grooves show in the wet, turned wheels draw what still ones draw,
 *   rubber that no light reaches keeps a grey light of its own, and a tunnel
 *   dims it;
 * - D11 (a GLB with the halo region): with the flag off (no finish,
 *   uHaloLacquer 0), a halo carrying region 8 (and satin flags on its down
 *   faces) draws byte-identical to the same halo as prow, flag 0; with the
 *   flag on (the finish and the lacquer) only halo pixels change;
 * - P7: dry, uWetFilm changes nothing; wet, the film changes the paint;
 * - P2: uEnvScale 0.28 darkens the paint, a green road shows in the
 *   down-facing coat (full), the firefly clamp caps a glint (HalfFloat
 *   readback);
 *   from the driver's eye a green tub shows on the halo's underside and
 *   nowhere else;
 * - full: the twill shows on the carbon up close and fades far away; no
 *   speckle in motion at the 1080p / 75° footprint of 0.2 m (the twill
 *   bound, each frame's change within 1.5 × a 0.3 px shift of the weave's
 *   own gradient) and 1 m (faded: the plain carbon's change);
 * - the twill lets go of the renderer: High → Medium → Game.dispose's walk
 *   (patch uniforms) reaches it; High → R releases it when the finish
 *   comes off.
 *
 *   node scripts/game/paint-finish-selftest.mjs [--no-gpu|--gpu] [--baseline <dir with the pre-package carPaint.js>] [--glb <file>]
 *
 * --baseline: with uHaloLacquer 0 and uWetFilm 0, every pixel of the paint
 * (dry and wet) equals the same scene drawn with that directory's carPaint.js
 * (with --glb, on that GLB: a pre-E40 carPaint.js compiles 8 regions only).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';
import {
    ASPHALT_ALBEDO,
    DRY_ENV_INTENSITY,
    FINISH_GLOSS,
    FINISH_PATCH,
    FIREFLY_CAP,
    OVERCAST_COAT,
    createFinishUniforms,
    finishGhostPillar,
    fitWingBox,
    installPlayerFinish,
    finishSession,
    removePlayerFinish,
    stepPlayerFinish,
    syncPlayerFinish,
    syncRivalPaints,
    updateFinish,
} from '../../resources/js/game/carFinish.js';
import { createAtmosphere, createLightingSnapshot } from '../../resources/js/game/atmosphere.js';
import { createChaseCamera } from '../../resources/js/game/camera.js';
import { attachCarTemplate, buildCar, buildOpponentRigFromTemplate } from '../../resources/js/game/car.js';
import { createCarLightUniforms, installCarLightPatch } from '../../resources/js/game/carLightPatch.js';
import { createCarLinks } from '../../resources/js/game/carLinks.js';
import { createCarMaterials } from '../../resources/js/game/carModel.js';
import {
    PAINT_PATCH,
    PAINT_WET_PATCH,
    applyCornerPatch,
    carMaterialState,
    decodePaintAlbedo,
    makeHaloGhostMaterial,
    setHaloLacquer,
    setWetFilm,
    slotNames,
} from '../../resources/js/game/carPaint.js';
import { TREAD_PATCH, applyTread } from '../../resources/js/game/carTyres.js';
import { applyMarblesPatch, applyTyreWearPatch } from '../../resources/js/game/carWearPatches.js';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { applyPatch } from '../../resources/js/game/materialPatch.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { createTvDirector } from '../../resources/js/game/tvDirector.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { createFlashMeter } from './lib/flash-meter.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/**
 * A material's shader as WebGLRenderer compiles it: its onBeforeCompile over
 * THREE.ShaderLib text, includes resolved; the defines it adds prepended.
 *
 * @param {THREE.Material} material
 * @param {'physical'|'standard'} lib
 * @returns {{vertex: string, fragment: string, defines: Record<string, string>}}
 */
function patched(material, lib = 'physical') {
    const source = THREE.ShaderLib[lib];
    const parameters = { uniforms: THREE.UniformsUtils.clone(source.uniforms), vertexShader: source.vertexShader, fragmentShader: source.fragmentShader, defines: {} };
    material.onBeforeCompile(parameters, null);
    const resolveIncludes = (text) => text.replace(/^[ \t]*#include +<([\w\d./]+)>/gm, (_match, name) => {
        assert.ok(THREE.ShaderChunk[name] !== undefined, `Unknown #include <${name}>`);
        return resolveIncludes(THREE.ShaderChunk[name]);
    });
    return { vertex: resolveIncludes(parameters.vertexShader), fragment: resolveIncludes(parameters.fragmentShader), defines: parameters.defines ?? {} };
}

// --glb <file>: another P26 GLB (e.g. the pre-E40 one, for --baseline: its carPaint.js reads 8 regions).
const GLB_AT = process.argv.indexOf('--glb');
const template = await loadShippedCarTemplate(GLB_AT >= 0 ? resolve(process.argv[GLB_AT + 1]) : undefined);
const padok = template.padok;
const regions = padok.regions;
const hasHaloRegion = regions.ids.halo !== undefined;

// The allocation probe's child (after the template: its game stand-in carries P26 materials).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFinishFrame(process.argv[3]));
    process.exit(0);
}

/** The dirt patch's hooks (carEffects installDirtPatch), as car-finish-selftest stands it in. */
const dirtStandIn = {
    name: 'dirt',
    replace: [
        ['metalnessmap_fragment', '#include <metalnessmap_fragment>\ndiffuseColor.rgb *= 0.9; // dirt stand-in'],
        ['lights_physical_fragment', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 0.5; // dirt stand-in\n#endif'],
    ],
};

/**
 * The player's paint as Game builds it before the finish: corner, dirt, marbles, car-light.
 *
 * @param {boolean} lowPower
 * @returns {THREE.MeshPhysicalMaterial}
 */
function gamePaint(lowPower) {
    const paint = createCarMaterials(template, { paletteKey: 'padok', lowPower }).paint;
    applyCornerPatch(paint);
    applyPatch(paint, dirtStandIn);
    applyMarblesPatch(paint, { lowPower, frontHubZ: padok.wheels.fl.hub[2] });
    installCarLightPatch(paint, createCarLightUniforms(), { lowPower });
    return paint;
}

// ── carFinish.js: interface and variants ─────────────────────────────────

const uniforms = createFinishUniforms();

check('the interface: FINISH_PATCH \'padok-finish\', the uniform set (plan §3.1) with uFireflyCap 48 and an empty wing box', () => {
    assert.equal(FINISH_PATCH, 'padok-finish');
    for (const name of ['uGroundRadiance', 'uHorizonRadiance', 'uGroundY', 'uWingBox', 'uBodyFromView', 'uSunDirBody', 'uSunVisible',
        'uGlossRoughIbl', 'uGlossRoughDirect', 'uEnvScale', 'uFireflyCap', 'uTubRadiance']) {
        assert.ok(uniforms[name] && 'value' in uniforms[name], name);
    }
    assert.equal(uniforms.uSkyMatch, undefined, 'no sky match: the weather is every car\'s environment');
    // The weather factor's reference is atmosphere's dry day (its createLightingSnapshot default).
    const atmosphere = readFileSync(new URL('../../resources/js/game/atmosphere.js', import.meta.url), 'utf8');
    const day = /const ENV_INTENSITY = Object\.freeze\(\{ day: ([\d.]+), night: [\d.]+ \}\);/.exec(atmosphere);
    assert.ok(day, 'atmosphere.js ENV_INTENSITY');
    assert.equal(DRY_ENV_INTENSITY, Number(day[1]));
    assert.equal(uniforms.uFireflyCap.value, 48);
    assert.equal(FIREFLY_CAP, 48);
    const box = uniforms.uWingBox.value;
    assert.ok(box[0] > box[3] && box[1] > box[4] && box[2] > box[5], 'min > max: the slab test misses until fitWingBox');
    assert.deepEqual(FINISH_GLOSS.U, [0.1, 0.1]);
    assert.deepEqual(FINISH_GLOSS.H, [0.1, 0.1]);
    assert.deepEqual(FINISH_GLOSS.M, [0.12, 0.12]);
    assert.deepEqual(FINISH_GLOSS.P, [0.14, 0.14]);
});

const desktopBasic = gamePaint(false);
const desktopFull = gamePaint(false);
const phonePaint = gamePaint(true);
const before = { basic: patched(desktopBasic), phone: patched(phonePaint) };
assert.equal(installPlayerFinish(desktopBasic, uniforms, { detail: 'basic' }), true);
assert.equal(installPlayerFinish(desktopFull, uniforms, { detail: 'full' }), true);
assert.equal(installPlayerFinish(phonePaint, uniforms, { detail: 'full', lowPower: true }), true);
const shaders = { basic: patched(desktopBasic), full: patched(desktopFull), phone: patched(phonePaint) };

check('the finish is the last patch (… → dirt → marbles → car-light → padok-finish); a re-install of the same variant is a no-op', () => {
    for (const paint of [desktopBasic, desktopFull, phonePaint]) {
        assert.deepEqual(paint.userData.patches.map((patch) => patch.name), [PAINT_WET_PATCH, PAINT_PATCH, 'padok-corner', 'dirt', 'marbles', 'car-light', FINISH_PATCH]);
    }
    const key = desktopBasic.customProgramCacheKey();
    assert.equal(installPlayerFinish(desktopBasic, uniforms, { detail: 'basic' }), false);
    assert.equal(desktopBasic.customProgramCacheKey(), key);
    assert.equal(installPlayerFinish(desktopBasic, uniforms, { detail: 'full' }), true, 'basic → full is a new variant');
    assert.notEqual(desktopBasic.customProgramCacheKey(), key);
    assert.equal(installPlayerFinish(desktopBasic, uniforms, { detail: 'basic' }), true);
    assert.equal(desktopBasic.customProgramCacheKey(), key, 'back to basic: the same program key');
    assert.throws(() => installPlayerFinish(new THREE.MeshPhysicalMaterial(), uniforms), /not a P26 paint/);
});

check('variants: full defines PADOK_FINISH_FULL (twill, RE_Direct_PadokFinish, the rest-pose varyings); basic and phone do not; no P5 peel, no USE_ANISOTROPY anywhere', () => {
    assert.equal(shaders.full.defines.PADOK_FINISH_FULL, '');
    assert.equal(shaders.basic.defines.PADOK_FINISH_FULL, undefined);
    assert.equal(shaders.phone.defines.PADOK_FINISH_FULL, undefined);
    for (const [name, shader] of Object.entries(shaders)) {
        assert.ok(!shader.fragment.includes('USE_ANISOTROPY') || !/#define USE_ANISOTROPY/.test(shader.fragment), `${name}: no anisotropy define`);
        assert.equal(desktopFull.anisotropy, 0, 'the material never turns three\'s anisotropy on');
    }
    assert.ok(shaders.full.fragment.includes('#define RE_Direct RE_Direct_PadokFinish'));
    assert.ok(shaders.full.fragment.includes('textureGrad( tTwill'));
    for (const [name, shader] of Object.entries(shaders)) {
        // P5 is NO-GO (over its 0.18 ms budget, invisible): no noise tile, no coat-normal wiggle.
        assert.ok(!shader.fragment.includes('tPeel') && !shader.fragment.includes('clearcoatNormal = normalize( clearcoatNormal +'), `${name}: no peel`);
    }
    assert.ok(shaders.full.vertex.includes('vec3 a = abs( normal );') && shaders.full.vertex.includes('vec2 uv = onX * position.zy + onY * position.xz + onZ * position.xy;'), 'the patterns read the rest pose (position / normal), projected per vertex');
    assert.ok(!shaders.basic.vertex.includes('vFinishRest = vec4('), 'basic: no rest varyings');
    assert.ok(!shaders.phone.fragment.includes('padokRough = 0.45;'), 'phones: no carbon lacquer');
    assert.ok(shaders.basic.fragment.includes('padokRough = 0.45;') && shaders.basic.fragment.includes('padokCoatRough = 0.28;'), 'desktop: the carbon takes the tub\'s lacquer');
    // Desktop Low (carbon: false): the low cockpit's tub, so the raw carbon keeps its own finish; full always lacquers.
    const low = gamePaint(false);
    assert.equal(installPlayerFinish(low, uniforms, { detail: 'basic', carbon: false }), true);
    const raw = patched(low);
    assert.ok(!raw.fragment.includes('padokRough = 0.45;') && raw.fragment.includes('radiance *= uEnvScale;'), 'basic-raw: the tunnel scale without the carbon lacquer');
    assert.ok(!raw.vertex.includes('uWingBox'), 'basic-raw: no P2');
    assert.equal(installPlayerFinish(low, uniforms, { detail: 'basic', carbon: true }), true, 'basic-raw → basic is a new variant');
    assert.equal(installPlayerFinish(low, uniforms, { detail: 'full', carbon: false }), true);
    assert.ok(patched(low).fragment.includes('padokRough = 0.45;'), 'full detail always lacquers the carbon');
    low.dispose();
});

check('P2 only in full (desktop High / Ultra): the road and horizon at the paint\'s base environment on the base layer and the coat; wing hits through the box top only; the halo\'s tub term; the other variants scale every IBL input by the tunnel and trace no ray; no sky match anywhere', () => {
    const full = shaders.full;
    assert.ok(full.vertex.includes('uniform vec3 uWingBox[ 2 ];') && full.vertex.includes('vFinishEnv = vec4('), 'full: the vertex ray');
    assert.ok(/vFinishEnv = vec4\([^;]*\* 0\.85, \( 1\.0 - ground \) \* \( 1\.0 - band \) \) \* uEnvScale;/.test(full.vertex), 'full: the road and horizon at PAINT_ENV_INTENSITY, never envMapIntensity (the weather)');
    assert.ok(!full.vertex.includes('uniform float envMapIntensity;'), 'full: the vertex reads no envMapIntensity');
    assert.ok(full.fragment.includes('radiance = radiance * vFinishEnv.a + vFinishEnv.rgb;')
        && full.fragment.includes('clearcoatRadiance = clearcoatRadiance * vFinishEnv.a + vFinishEnv.rgb;'), 'full: the base layer and the coat see the same road');
    assert.ok(full.vertex.includes('float top = step( max( tl.x, tl.z ), tl.y );') && full.vertex.includes('colour = mix( colour, uWingRadiance, top * step( 0.01, tn )'), 'full: wing hits through the top face');
    const tub = full.vertex.includes('colour = mix( colour, uTubRadiance, ( 1.0 - step( 0.5, abs( floor( aPadok.a * 8.0 + 0.5 ) - 8.0 ) ) ) * smoothstep( - 0.05, - 0.35, d.y ) );');
    assert.equal(tub, hasHaloRegion, `full: the tub term ${hasHaloRegion ? 'on region 8' : 'absent (no halo region in this GLB)'}`);
    for (const name of ['basic', 'phone']) {
        const shader = shaders[name];
        assert.ok(!shader.vertex.includes('uWingBox') && !shader.vertex.includes('vFinishEnv'), `${name}: no P2 ray`);
        assert.ok(/#else\s+radiance \*= uEnvScale;\s+#ifdef USE_CLEARCOAT\s+clearcoatRadiance \*= uEnvScale;/.test(shader.fragment), `${name}: the tunnel scale on the base layer and the coat`);
    }
    for (const [name, shader] of Object.entries(shaders)) {
        assert.ok(shader.fragment.includes('iblIrradiance *= uEnvScale;'), `${name}: the diffuse IBL takes the tunnel scale`);
        assert.ok(!shader.fragment.includes('uSkyMatch') && !shader.vertex.includes('uSkyMatch'), `${name}: no sky match`);
    }
});

check('the finish\'s code lands after every other patch\'s: floor after the wet coat, IBL roughness before the maps, P2 before car-light, the clamp before opaque_fragment', () => {
    const fragment = shaders.full.fragment;
    const at = (text, what) => {
        const index = fragment.indexOf(text);
        assert.ok(index >= 0, what);
        return index;
    };
    const decode = at('float padokFlag = floor(vPadok.g * 4.0 + 0.5);', 'the decode');
    const carbon = at('padokRough = 0.45;', 'the carbon lacquer');
    const finishRoughness = at('roughnessFactor = padokRough;', 'padok-paint\'s roughness');
    const wetCoat = at('material.clearcoatRoughness = mix(material.clearcoatRoughness, min(material.clearcoatRoughness, wetCoat', 'the wet coat');
    const floor = at('float r = max( padokCoatIbl, uGlossRoughDirect );', 'the direct floor');
    const lightLoop = at('vec3 geometryPosition = - vViewPosition;', 'the light loop');
    const ibl = at('float r = padokCoatIbl * uGlossRoughIbl * 10.0;', 'the IBL roughness');
    const maps = at('iblIrradiance += getIBLIrradiance( geometryNormal );', 'lights_fragment_maps');
    const p2 = at('radiance = radiance * vFinishEnv.a + vFinishEnv.rgb;', 'P2 (the vertex ray\'s road and horizon, applied)');
    assert.ok(shaders.full.vertex.indexOf('vFinishEnv = vec4(') > shaders.full.vertex.indexOf('transformed = (padokCornerMatrix'), 'P2\'s ray from the posed vertex (after the corner / aero turn)');
    const carLight = at('reflectedLight.directDiffuse *= carSun;', 'car-light');
    const clamp = at('outgoingLight = min( outgoingLight, vec3( uFireflyCap ) + totalEmissiveRadiance );', 'the clamp');
    const opaque = at('gl_FragColor = vec4( outgoingLight, diffuseColor.a );', 'opaque_fragment');
    assert.ok(decode < carbon && carbon < finishRoughness, 'the carbon lacquer rewrites the decoded finish before padok-paint applies it');
    assert.ok(wetCoat < floor && floor < lightLoop, 'the floor sees the wet coat and runs before the lights');
    assert.ok(lightLoop < ibl && ibl < maps && maps < p2 && p2 < carLight, 'IBL roughness, then the maps, then P2, then car-light');
    assert.ok(clamp < opaque);
});

check('samplers: the twill is declared only under PADOK_FINISH_FULL (the GPU check counts the linked ones)', () => {
    const samplers = (text) => (text.match(/uniform sampler2D \w+;/g) ?? []).length;
    const head = /#ifdef PADOK_FINISH_FULL\s+uniform sampler2D tTwill;/;
    for (const [name, shader] of Object.entries(shaders)) {
        assert.ok(head.test(shader.fragment), name);
    }
    assert.equal(samplers(shaders.basic.fragment) - samplers(before.basic.fragment), 1, 'basic: the one declaration, compiled out');
    assert.equal(samplers(shaders.phone.fragment) - samplers(before.phone.fragment), 1, 'phone: the one declaration, compiled out');
});

check('removePlayerFinish restores the pre-finish shader; finishGhostPillar: the tunnel scale on the ghost\'s IBL (the weather is its environment)', () => {
    assert.equal(removePlayerFinish(desktopBasic), true);
    assert.equal(patched(desktopBasic).fragment, before.basic.fragment);
    assert.equal(removePlayerFinish(desktopBasic), false);
    const ghost = makeHaloGhostMaterial(desktopFull);
    assert.equal(finishGhostPillar(ghost, uniforms), true);
    assert.equal(finishGhostPillar(ghost, uniforms), false);
    const ghostShader = patched(ghost, 'standard').fragment;
    assert.ok(ghostShader.includes('radiance *= uEnvScale;') && ghostShader.includes('iblIrradiance *= uEnvScale;'));
    assert.ok(!ghostShader.includes('uSkyMatch'), 'no sky match on the ghost');
    assert.equal(removePlayerFinish(ghost), true);
    ghost.dispose();
});

// ── fitWingBox ────────────────────────────────────────────────────────────

const wingBox = fitWingBox(template, uniforms);

check(`fitWingBox: the front wing ahead of the front hubs + 0.45 m and below 0.35 m (${[...wingBox].map((v) => v.toFixed(3)).join(', ')}); a red top (Padok)`, () => {
    const hubZ = padok.wheels.fl.hub[2];
    assert.ok(wingBox instanceof Float32Array && wingBox.length === 6);
    assert.ok(wingBox[2] >= hubZ + 0.45 - 1e-6 && wingBox[4] <= 0.35 + 1e-6, 'inside the selection');
    assert.ok(wingBox[3] - wingBox[0] > 1.2, 'spans the wing (> 1.2 m)');
    assert.ok(wingBox[5] >= template.bounds.max.z - 1e-3, 'reaches the nose tip');
    assert.ok(wingBox[1] > 0.02 && wingBox[1] < 0.15, 'the wing floats above the road');
    assert.deepEqual([...uniforms.uWingBox.value], [...wingBox]);
    const albedo = uniforms.uWingAlbedo.value;
    assert.ok(albedo.r > 0.3 && albedo.r > 4 * albedo.g, `red-dominant: ${albedo.r.toFixed(3)} ${albedo.g.toFixed(3)} ${albedo.b.toFixed(3)}`);
});

// ── updateFinish ──────────────────────────────────────────────────────────

/**
 * A lighting snapshot as atmosphere.lightingSnapshot fills it.
 *
 * @returns {object}
 */
function snapshot() {
    return {
        sunDir: new THREE.Vector3(0.3, 0.5, -0.8).normalize(),
        sunColor: new THREE.Color(1, 0.9, 0.8),
        hemiSky: new THREE.Color(0.6, 0.7, 0.9),
        envIntensity: 0.5,
        backgroundIntensity: 1,
        horizonColor: new THREE.Color(0.9, 0.85, 0.8),
        zenithColor: new THREE.Color(0.3, 0.5, 0.9),
        overcast: 0,
        night: false,
    };
}

/**
 * @param {object} snap
 * @returns {object} A finish frame
 */
function frameOf(snap) {
    const body = new THREE.Object3D();
    body.position.set(12, 0.1, -40);
    body.rotation.set(0.02, 1.1, -0.03);
    body.updateMatrixWorld(true);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(14, 2.2, -45);
    camera.lookAt(12, 0.4, -40);
    camera.updateMatrixWorld(true);
    return { snapshot: snap, asphalt: null, tier: 'H', wet: 0, cockpitTunnel: 0, tunnelLit: false, bodyWorld: body.matrixWorld, cameraWorld: camera.matrixWorld, sunIntensity: 3, cloudK: 0.8 };
}

check('updateFinish: the road per three\'s lighting (ambient = hemisphere / π + env up radiance × intensity; sun = I · colour · sin e / π) × the asphalt, the wing top, the horizon', () => {
    const snap = snapshot();
    const frame = frameOf(snap);
    updateFinish(uniforms, frame);
    const a = ASPHALT_ALBEDO;
    const ground = uniforms.uGroundRadiance.value;
    const ambientR = snap.hemiSky.r / Math.PI + 0.5 * (snap.horizonColor.r + snap.zenithColor.r) * 0.5;
    const sunR = (3 * snap.sunColor.r * snap.sunDir.y) / Math.PI;
    assert.ok(Math.abs(ground[0] - a[0] * ambientR) < 1e-6, `ambient ${ground[0]}`);
    assert.ok(Math.abs(ground[3] - a[0] * sunR) < 1e-6, `sun ${ground[3]}`);
    assert.ok(Math.abs(uniforms.uSunVisible.value - 0.8) < 1e-9, 'the cloud shadow at the car');
    const wing = uniforms.uWingAlbedo.value;
    assert.ok(Math.abs(uniforms.uWingRadiance.value.r - wing.r * (ambientR + sunR * 0.8)) < 1e-5, 'the wing top: ambient + sun under the cloud');
    assert.ok(Math.abs(uniforms.uTubRadiance.value.r - 0.015 * ambientR) < 1e-7, 'the tub: dark carbon under half the sky, no sun');
    assert.equal(uniforms.uHorizonRadiance.value.getHex(), snap.horizonColor.getHex());
    assert.ok(a[0] > 0.09 && a[0] < 0.11, `the asphalt's albedo ${a[0]}`);
});

check('updateFinish: the wet road (0.5 dry + 0.3 horizon), the tunnel (× 0.28 inside; 1 once tunnelLit), the gloss by tier', () => {
    const snap = snapshot();
    const frame = frameOf(snap);
    updateFinish(uniforms, frame);
    const dry = [...uniforms.uGroundRadiance.value];
    frame.wet = 1;
    updateFinish(uniforms, frame);
    const wet = uniforms.uGroundRadiance.value;
    assert.ok(Math.abs(wet[1] - (0.5 * dry[1] + 0.3 * snap.horizonColor.g)) < 1e-6, 'ambient part');
    assert.ok(Math.abs(wet[4] - 0.5 * dry[4]) < 1e-6, 'sun part');
    frame.cockpitTunnel = 1;
    updateFinish(uniforms, frame);
    assert.ok(Math.abs(uniforms.uEnvScale.value - 0.28) < 1e-9);
    frame.cockpitTunnel = 0.5;
    updateFinish(uniforms, frame);
    assert.ok(Math.abs(uniforms.uEnvScale.value - 0.64) < 1e-9);
    frame.tunnelLit = true;
    updateFinish(uniforms, frame);
    assert.equal(uniforms.uEnvScale.value, 1, 'D5 on: car-light\'s uCarTunnelK does it, never both');
    for (const [tier, [ibl, direct]] of Object.entries(FINISH_GLOSS)) {
        frame.tier = tier;
        updateFinish(uniforms, frame);
        assert.equal(uniforms.uGlossRoughIbl.value, ibl, tier);
        assert.equal(uniforms.uGlossRoughDirect.value, direct, tier);
        // Step 6 r2: the overcast widens the direct lobe (the rain's 0.05 coat clipped the sun into glints).
        for (const [sunSpecular, expected] of [[1, direct], [0.05, OVERCAST_COAT], [0.525, (direct + OVERCAST_COAT) / 2]]) {
            snap.sunSpecular = sunSpecular;
            updateFinish(uniforms, frame);
            assert.ok(Math.abs(uniforms.uGlossRoughDirect.value - expected) < 1e-9, `${tier}, sunSpecular ${sunSpecular}: ${uniforms.uGlossRoughDirect.value}`);
        }
        snap.sunSpecular = 0.05;
        snap.night = true;
        updateFinish(uniforms, frame);
        assert.equal(uniforms.uGlossRoughDirect.value, direct, `${tier}: night keeps the floor`);
        snap.night = false;
        delete snap.sunSpecular;
    }
    snap.night = true;
    updateFinish(uniforms, frame);
    assert.equal(uniforms.uSunVisible.value, 0, 'night: no sun on the road');
});

check('updateFinish: uBodyFromView = body⁻¹ · camera; the sun in the body frame', () => {
    const snap = snapshot();
    const frame = frameOf(snap);
    updateFinish(uniforms, frame);
    const expected = new THREE.Matrix4().copy(frame.bodyWorld).invert().multiply(frame.cameraWorld);
    uniforms.uBodyFromView.value.elements.forEach((value, i) => assert.ok(Math.abs(value - expected.elements[i]) < 1e-9, `element ${i}`));
    const sun = snap.sunDir.clone().transformDirection(new THREE.Matrix4().copy(frame.bodyWorld).invert());
    assert.ok(uniforms.uSunDirBody.value.distanceTo(sun) < 1e-9);
    // Back to the world: the body's rotation applied to the body-frame sun gives the world sun.
    const world = uniforms.uSunDirBody.value.clone().transformDirection(frame.bodyWorld);
    assert.ok(world.distanceTo(snap.sunDir) < 1e-9);
});

check('stepPlayerFinish: this frame\'s body and eye even when nothing refreshed their world matrices (no CSM, no grade pass)', () => {
    const body = new THREE.Object3D();
    const root = new THREE.Group();
    root.add(body);
    const camera = new THREE.PerspectiveCamera();
    root.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const game = { lightingSnap: snapshot(), renderTier: { tier: 'H' }, cockpitTunnel: 0, tunnelLit: false, carRig: { body }, camera, sun: { intensity: 3 }, cockpitLightRig: { cloudK: 1 } };
    const session = finishSession(game);
    session.patched.push(new THREE.MeshPhysicalMaterial());
    // The car moved 2.6 m (280 km/h at 30 Hz) and the eye with it; neither world matrix is refreshed.
    root.position.set(0, 0, 2.6);
    camera.position.set(0.4, 1.1, 2.6 - 3);
    stepPlayerFinish(game);
    const eye = new THREE.Vector3().setFromMatrixPosition(session.uniforms.uBodyFromView.value);
    assert.ok(eye.distanceTo(new THREE.Vector3(0.4, 1.1, -3)) < 1e-9, `the eye in the body frame: ${eye.toArray()}`);
    assert.ok(Math.abs(camera.matrixWorldInverse.elements[14] - camera.matrixWorld.clone().invert().elements[14]) < 1e-9, 'the camera\'s inverse with it');
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 0.5 });
    const leak = probeAllocations(self, 'leak');
    // A weather step dresses every car again: garbage, but 18 times over the rain's 2 s ease and never while it holds.
    const weather = probeAllocations(self, 'weather', { atMost: 1000 });
    check(`stepPlayerFinish (→ updateFinish) allocates nothing per frame: ${clean.toFixed(2)} B per call (leak control ${leak.toFixed(1)} B); a weather step ${weather.toFixed(0)} B for two cars`, () => {
        assert.ok(leak - clean >= 8, `the control must allocate, or the probe proves nothing: ${leak} B a call against ${clean}`);
        assert.ok(clean <= 0.5, `${clean} B per call`);
        assert.ok(weather <= 1000, `${weather} B per weather step`);
    });
}

// ── The Game adapter (syncPlayerFinish / syncRivalPaints / stepPlayerFinish) ─

check('syncPlayerFinish: the finish on the player\'s paint (after car-light) and the ghost, the wing box, the lacquer and the film on every car (desktop); off takes it all off', () => {
    const paint = gamePaint(false);
    const ghost = makeHaloGhostMaterial(paint);
    const set = createCarMaterials(template, { paletteKey: 'padok' });
    const rival = createCarMaterials(template, { paletteKey: 'lazur' });
    const game = {
        carRig: { paintMaterials: [paint], wheelMaterials: set.wheels, haloGhost: { material: ghost }, body: new THREE.Object3D() },
        opponents: [{ rig: { paintMaterials: [rival.paint], wheelMaterials: rival.wheels } }],
        carEffects: {}, carTemplate: template, renderTier: { tier: 'H', paint: { detail: 'full' } }, lowPower: false,
    };
    assert.equal(syncPlayerFinish(game, true), true);
    assert.equal(paint.userData.patches.at(-1).name, FINISH_PATCH);
    assert.equal(patched(paint).defines.PADOK_FINISH_FULL, '', 'High: full detail');
    assert.equal(ghost.userData.patches.at(-1).name, FINISH_PATCH);
    const session = finishSession(game);
    assert.deepEqual(session.patched, [paint, ghost]);
    assert.ok(session.uniforms.uWingBox.value[0] < session.uniforms.uWingBox.value[3], 'the wing box is fitted');
    assert.equal(carMaterialState(paint).uniforms.uHaloLacquer.value, 1);
    assert.equal(carMaterialState(rival.paint).uniforms.uHaloLacquer.value, 1);
    assert.equal(ghost.roughness, 0.45);
    assert.equal(ghost.metalness, 0);
    assert.equal(carMaterialState(paint).uWetFilm.value, 1);
    assert.equal(carMaterialState(rival.tyreFront).uWetFilm.value, 1, 'desktop rivals take the film');
    assert.equal(syncPlayerFinish(game, true), false, 'no change: no program');
    game.renderTier = { tier: 'M', paint: { detail: 'basic' } };
    assert.equal(syncPlayerFinish(game, true), true, 'High → Medium: the basic variant');
    assert.equal(patched(paint).defines.PADOK_FINISH_FULL, undefined);
    assert.ok(patched(paint).fragment.includes('padokRough = 0.45;'), 'Medium: the carbon lacquer');
    game.renderTier = { tier: 'L', paint: { detail: 'basic' } };
    assert.equal(syncPlayerFinish(game, true), true, 'Medium → Low: no carbon lacquer');
    assert.ok(!patched(paint).fragment.includes('padokRough = 0.45;') && !patched(paint).vertex.includes('vFinishEnv'), 'Low: no lacquer, no P2');
    game.renderTier = { tier: 'M', paint: { detail: 'basic' } };
    assert.equal(syncPlayerFinish(game, true), true);
    const late = createCarMaterials(template, { paletteKey: 'pirin' });
    game.opponents.push({ rig: { paintMaterials: [late.paint], wheelMaterials: late.wheels } });
    syncRivalPaints(game);
    assert.equal(carMaterialState(late.paint).uniforms.uHaloLacquer.value, 1, 'a rival built later takes the switch');
    assert.equal(syncPlayerFinish(game, false), true);
    assert.ok(!paint.userData.patches.some((patch) => patch.name === FINISH_PATCH) && !ghost.userData.patches.some((patch) => patch.name === FINISH_PATCH));
    assert.equal(carMaterialState(paint).uniforms.uHaloLacquer.value, 0);
    assert.equal(carMaterialState(late.paint).uniforms.uHaloLacquer.value, 0);
    assert.equal(carMaterialState(rival.paint).uWetFilm.value, 0);
    assert.equal(ghost.roughness, 0.35);
    assert.equal(ghost.metalness, 0.2);
    for (const material of [paint, ghost, ...set.all, ...rival.all, ...late.all]) {
        material.dispose();
    }
});

check('syncPlayerFinish on a phone: the low variant on the player, the film on the player only; no carEffects (procedural car) → no finish', () => {
    const paint = gamePaint(true);
    const set = createCarMaterials(template, { paletteKey: 'padok', lowPower: true });
    const rival = createCarMaterials(template, { paletteKey: 'lazur', lowPower: true });
    const game = {
        carRig: { paintMaterials: [paint], wheelMaterials: set.wheels, haloGhost: null, body: new THREE.Object3D() },
        opponents: [{ rig: { paintMaterials: [rival.paint], wheelMaterials: rival.wheels } }],
        carEffects: {}, carTemplate: template, renderTier: { tier: 'P', paint: { detail: 'basic' } }, lowPower: true,
    };
    assert.equal(syncPlayerFinish(game, true), true);
    assert.ok(!patched(paint).fragment.includes('padokRough = 0.45;'), 'phones: no carbon lacquer');
    assert.equal(carMaterialState(paint).uWetFilm.value, 1);
    assert.equal(carMaterialState(rival.paint).uWetFilm.value, 0, 'phones: the film on the player only');
    assert.equal(carMaterialState(rival.paint).uniforms.uHaloLacquer.value, 1, 'the lacquer on every car');
    const bare = { ...game, carRig: { ...game.carRig, paintMaterials: [gamePaint(false)], wheelMaterials: [] }, opponents: [], carEffects: null, lowPower: false };
    assert.equal(syncPlayerFinish(bare, true), false, 'no carEffects: car-light is not on, so neither is the finish');
    for (const material of [paint, ...set.all, ...rival.all, ...bare.carRig.paintMaterials]) {
        material.dispose();
    }
});

check('syncPlayerFinish on the procedural stand-in (the GLB did not load: carEffects on, no template): no finish, no throw, nothing patched', () => {
    // Game after carReady with result.attached false: createCarEffects ran on the procedural rig.
    const rig = buildCar();
    const game = { carRig: rig, opponents: [], carEffects: {}, carTemplate: null, renderTier: { tier: 'H', paint: { detail: 'full' } }, lowPower: false };
    const paint = rig.paintMaterials[0];
    rig.setOnboardView(true);
    assert.equal(carMaterialState(paint), null, 'the stand-in paint is not a P26 paint');
    for (const tier of [{ tier: 'H', paint: { detail: 'full' } }, { tier: 'M', paint: { detail: 'basic' } }, { tier: 'P', paint: { detail: 'basic' } }]) {
        game.renderTier = tier;
        game.lowPower = tier.tier === 'P';
        assert.equal(syncPlayerFinish(game, true), false, `${tier.tier}: no program change`);
        assert.ok(!(paint.userData.patches ?? []).some((patch) => patch.name === FINISH_PATCH), `${tier.tier}: the stand-in keeps its own look`);
        assert.deepEqual(finishSession(game).patched, []);
        assert.equal(finishSession(game).driverView, false, 'onboard too: no car of ours to darken');
    }
    assert.equal(syncPlayerFinish(game, false), false);
    rig.dispose?.();
});

check('the weather: every P26 material\'s environment (player and rivals: paints, tyres, trim, the ghost) × envIntensity ÷ 0.5 by day (0.44 in full rain), 1 at night, written when it moves; off restores the base', () => {
    const player = createCarMaterials(template, { paletteKey: 'padok' });
    const rival = createCarMaterials(template, { paletteKey: 'lazur' });
    applyCornerPatch(player.paint);
    installCarLightPatch(player.paint, createCarLightUniforms());
    const ghost = makeHaloGhostMaterial(player.paint);
    const body = new THREE.Object3D();
    const camera = new THREE.PerspectiveCamera();
    const game = {
        carRig: { paintMaterials: [player.paint], wheelMaterials: player.wheels, carMaterials: player, haloGhost: { material: ghost }, body },
        opponents: [{ rig: { paintMaterials: [rival.paint], wheelMaterials: rival.wheels, carMaterials: rival } }],
        carEffects: {}, carTemplate: template, renderTier: { tier: 'H', paint: { detail: 'full' } }, lowPower: false,
        lightingSnap: snapshot(), cockpitTunnel: 0, tunnelLit: false, camera, sun: { intensity: 3 }, cockpitLightRig: { cloudK: 1 },
    };
    const bases = new Map([...player.all, ...rival.all, ghost].map((material) => [material, material.envMapIntensity]));
    assert.equal(bases.get(player.paint), 0.85);
    assert.equal(bases.get(player.tyreFront), 0.8);
    syncPlayerFinish(game, true);
    stepPlayerFinish(game);
    for (const [material, base] of bases) {
        assert.equal(material.envMapIntensity, base, `dry: ${material.name} at its base`);
    }
    game.lightingSnap.envIntensity = 0.22;
    stepPlayerFinish(game);
    const scaled = [player.paint, player.tyreFront, player.tyreRear, player.trim, ghost, rival.paint, rival.tyreFront, rival.trim];
    for (const material of scaled) {
        assert.ok(Math.abs(material.envMapIntensity - bases.get(material) * (14 / 32)) < 1e-9, `full rain: ${material.name} × 0.44, in 1/32 steps (${material.envMapIntensity})`);
    }
    assert.equal(player.glass.envMapIntensity, bases.get(player.glass), 'the mirror glass is Game\'s (it follows the tunnel per frame)');
    // Step 6 r2: Game's per-frame glass write reads the same factor (the glass mirrored the overcast sky at dry strength).
    assert.ok(Math.abs(game.carWeatherEnv - 14 / 32) < 1e-9, `game.carWeatherEnv carries the factor to the glass (${game.carWeatherEnv})`);
    const late = createCarMaterials(template, { paletteKey: 'pirin' });
    game.opponents.push({ rig: { paintMaterials: [late.paint], wheelMaterials: late.wheels, carMaterials: late } });
    syncRivalPaints(game);
    assert.ok(Math.abs(late.paint.envMapIntensity - 0.85 * (14 / 32)) < 1e-9, 'a rival built in the rain takes the factor at once');
    // The rain's 2 s ease back to dry at 60 Hz: a write (a heap number per material) only per 1/32 step.
    let writes = 0;
    let last = player.paint.envMapIntensity;
    for (let frame = 0; frame <= 120; frame++) {
        game.lightingSnap.envIntensity = 0.22 + (0.5 - 0.22) * (frame / 120);
        stepPlayerFinish(game);
        writes += player.paint.envMapIntensity !== last ? 1 : 0;
        last = player.paint.envMapIntensity;
    }
    assert.ok(writes <= 18, `${writes} writes over the 2 s ease`);
    assert.equal(player.paint.envMapIntensity, 0.85, 'dry again: the base');
    game.lightingSnap.envIntensity = 0.22;
    stepPlayerFinish(game);
    game.lightingSnap.night = true;
    stepPlayerFinish(game);
    assert.equal(player.paint.envMapIntensity, 0.85, 'night: the night\'s own look (its envIntensity is not the weather)');
    game.lightingSnap.night = false;
    stepPlayerFinish(game);
    syncPlayerFinish(game, false);
    for (const material of [player.paint, ghost, rival.paint, late.paint, rival.tyreRear]) {
        assert.equal(material.envMapIntensity, bases.get(material) ?? 0.85, `off (flag off, R): ${material.name} back at its base`);
    }
    for (const material of [...player.all, ...rival.all, ...late.all, ghost]) {
        material.dispose();
    }
});

// ── W7: tyres, the driver's halo, the lazy parts ──────────────────────────

/**
 * A stand-in Game around real P26 rigs, as Game holds them when the finish is synced.
 *
 * @param {{lowPower?: boolean, rivals?: string[], night?: boolean, tier?: string}} [options]
 * @returns {object}
 */
function gameWith({ lowPower = false, rivals = ['lazur'], night = false, tier = lowPower ? 'P' : 'H' } = {}) {
    const environment = new THREE.Texture();
    const environmentRotation = new THREE.Euler(0, 0.7, 0);
    const carRig = buildCar();
    attachCarTemplate(carRig, template, { lowPower, environment, environmentRotation });
    return {
        carRig,
        opponents: rivals.map((paletteKey) => ({ rig: buildOpponentRigFromTemplate(template, paletteKey, { lowPower, environment, environmentRotation }) })),
        carEffects: {}, carTemplate: template, renderTier: { tier, paint: { detail: tier === 'H' ? 'full' : 'basic' } }, lowPower,
        lightingSnap: { ...snapshot(), night, sunSpecular: 1, wet: 0 }, cockpitTunnel: 0, tunnelLit: false,
        camera: new THREE.PerspectiveCamera(), sun: { intensity: 3 }, cockpitLightRig: { cloudK: 1 },
        atmosphere: { night }, scene: { environment, environmentRotation }, disposed: false,
    };
}

/** @param {object} game */
function disposeGame(game) {
    game.carRig.dispose();
    game.opponents.forEach((opp) => opp.rig.dispose());
}

const linear = (hex) => new THREE.Color(hex).toArray();
const near = (actual, expected, what) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `${what}: ${actual} vs ${expected}`));
const slotOf = (paint, slot) => [...carMaterialState(paint).uniforms.uSlot.value.slice(regions.ids[slot] * 3, regions.ids[slot] * 3 + 3)];
const zoneOf = (tyre, zone) => [...carMaterialState(tyre).uniforms.uZone.value.slice(regions.tyre_zone_ids[zone] * 3, regions.tyre_zone_ids[zone] * 3 + 3)];

/** W7-D8's table (sRGB): desktop, and the phones' (which keep the livery's ring). */
const TYRE_LOOK = {
    desktop: { rubber: '#343433', cover: '#424140', ring: '#6A6B6C', far: '#3B3A38' },
    phone: { rubber: '#2F2E2D', cover: '#3C3B3A', ring: null, far: '#3A3938' },
};

/**
 * What a surface that sends back `albedo` of the diffuse light plus `reflection` of it looks like on screen (0..255),
 * through Khronos Neutral and sRGB at the lab frames' exposure (three r180 tonemapping_pars_fragment.glsl.js).
 *
 * @param {number[]} albedo  Linear
 * @param {number} reflection  In units of the diffuse light
 * @param {number} light
 * @returns {number} Mean of the three channels
 */
function onScreen(albedo, reflection, light) {
    const c = albedo.map((value) => (value + reflection) * light * 0.7);
    const x = Math.min(...c);
    const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    return c.reduce((sum, value) => sum + 255 * new THREE.Color(value - offset, 0, 0).convertLinearToSRGB().r, 0) / 3;
}

check('W7 tyres: rubber, wheel cover, ring and far-wheel slot on every car under the switch, a phone\'s darker with the livery\'s ring; uniforms only, but for the desktop tread; a wet track still shows intermediates; nothing before the switch, nothing else written', () => {
    for (const device of ['desktop', 'phone']) {
        const lowPower = device === 'phone';
        const look = TYRE_LOOK[device];
        const game = gameWith({ lowPower, rivals: ['lazur', 'dunav'] });
        const rigs = [game.carRig, ...game.opponents.map((opp) => opp.rig)];
        const before = rigs.map((rig) => ({
            slots: carMaterialState(rig.paintMaterials[0]).uniforms.uSlot.value.slice(),
            zones: carMaterialState(rig.wheelMaterials[0]).uniforms.uZone.value.slice(),
            keys: rig.wheelMaterials.map((material) => [material.customProgramCacheKey(), material.version]),
        }));
        syncPlayerFinish(game, false);
        rigs.forEach((rig, i) => {
            assert.deepEqual(carMaterialState(rig.wheelMaterials[0]).uniforms.uZone.value, before[i].zones, `${device}: switch off (v2 off, tier R): the livery's tyres`);
            assert.deepEqual(carMaterialState(rig.paintMaterials[0]).uniforms.uSlot.value, before[i].slots, `${device}: and its slots`);
        });
        syncPlayerFinish(game, true);
        for (const [i, rig] of rigs.entries()) {
            const palette = regions.tyre_palettes[rig.identity.key];
            assert.equal(rig.wheelMaterials.length, 2);
            for (const tyre of rig.wheelMaterials) {
                near(zoneOf(tyre, 'rubber'), linear(look.rubber), `${device} ${rig.identity.key} rubber`);
                near(zoneOf(tyre, 'cover'), linear(look.cover), `${device} cover`);
                assert.equal(palette.cover_ring, palette.cover, 'a livery paints the ring inlaid in the cover as the cover');
                near(zoneOf(tyre, 'cover_ring'), linear(look.cover), `${device} the ring in the cover`);
                for (const zone of ['rim', 'hole', 'nut', 'inner']) {
                    near(zoneOf(tyre, zone), linear(palette[zone]), `${device} ${zone} keeps the livery's`);
                }
                near(carMaterialState(tyre).uniforms.uCompound.value.toArray(), linear(look.ring ?? palette.compound), `${device} compound ring`);
            }
            near(slotOf(rig.paintMaterials[0], 'tcam'), linear(look.far), `${device} the LOD2 wheels' slot`);
            for (const slot of Object.keys(regions.ids).filter((name) => name !== 'tcam')) {
                near(slotOf(rig.paintMaterials[0], slot), linear(regions.palettes[rig.identity.key][slot]), `${device} slot ${slot} keeps the livery's`);
            }
            rig.wheelMaterials.forEach((material, k) => {
                const [key, version] = before[i].keys[k];
                const now = material.customProgramCacheKey();
                if (lowPower) {
                    assert.deepEqual([now, material.version], [key, version], 'a phone\'s tyre keeps its program');
                } else {
                    assert.match(now.slice(key.length), /^\|padok-tread#[0-9a-f]+$/, 'desktop: the tread, and nothing else, joins the program');
                    assert.ok(now.startsWith(key) && material.version === version + 1);
                }
            });
            rig.setWet(1);
            near(carMaterialState(rig.wheelMaterials[0]).uniforms.uCompound.value.toArray(), linear('#2FA84F'), 'wet: intermediates');
        }
        // Dressed again in the rain (a rival rebuild, a weather step), one rival without a rig: still intermediates, not the dry ring.
        game.opponents.push({ rig: null });
        syncRivalPaints(game);
        game.opponents.pop();
        near(carMaterialState(game.carRig.wheelMaterials[1]).uniforms.uCompound.value.toArray(), linear('#2FA84F'), 'dressed again while wet');
        const red = linear(look.ring ?? regions.tyre_palettes.padok.compound);
        assert.ok(Math.max(...red) / Math.min(...red) < 1.4, 'the ring is grey, never red (W7-D8)');
        // A car that joins an unchanged finish: on desktop its tread alone is a program for Game to warm up.
        game.opponents.push({ rig: buildOpponentRigFromTemplate(template, 'pirin', { lowPower }) });
        assert.equal(syncPlayerFinish(game, true), !lowPower, `${device}: a new car's tyres`);
        disposeGame(game);
    }
});

/** The desktop tyres' tread patch as shipped, and the car-wheel material it sits on. */
const treadMaterial = createCarMaterials(template).tyreFront;
const treadUniforms = { uTyreShade: { value: 1 }, uEnvScale: { value: 1 } };
assert.equal(applyTread(treadMaterial, treadUniforms), true);
const treadPatch = treadMaterial.userData.patches.find((patch) => patch.name === TREAD_PATCH);

/** The shipped tread text as JavaScript: GLSL's own functions, `before`, the patch's head and one of its three pieces, `after`; on rubber. */
const treadRun = (parameters, before, piece, after) => {
    const js = (glsl) => glsl.replace(/^#include.*$/m, '').replace(/(varying|uniform) .*;/g, '')
        .replace(/float (\w+)\( const in float (\w+) \)/g, 'function $1( $2 )').replace(/\bfloat\b/g, 'let');
    return new Function(...parameters, `
        const { cos, abs, sqrt, min } = Math;
        const vec2 = (x, y) => [x, y];
        const length = (v) => Math.hypot(...v);
        const mix = (a, b, t) => a + (b - a) * t;
        const smoothstep = (a, b, value) => { const t = Math.min(Math.max((value - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
        const vPadokZone = 0;
        ${before}
        ${js(treadPatch.fragmentHead)}
        ${js(treadPatch.replace[piece][1])}
        ${after}`);
};

/**
 * The factor on the rubber's colour at the rest pose's x and normal.x, for a pixel that is `footprint` m of x wide.
 *
 * @type {(x: number, normalX: number, footprint: number, uWet: number) => number}
 */
const treadFactor = treadRun(['x', 'normalX', 'footprint', 'uWet'],
    'const fwidth = () => footprint; const vTread = { x: x + 1, y: normalX }; const diffuseColor = { rgb: 1 };', 0, 'return diffuseColor.rgb;');

/**
 * The indirect diffuse light (radiance) the patch leaves on a part of this colour, `height` m of half the view's height away.
 *
 * @type {(direct: number, indirect: number, colour: number, uTyreShade: number, height: number, normalX?: number) => number}
 */
const treadLight = treadRun(['direct', 'indirect', 'colour', 'uTyreShade', 'height', 'normalX = 0'],
    `const vTread = { y: normalX, z: height }; const diffuseColor = { g: colour }; const fwidth = () => 0; let left = indirect;
        const reflectedLight = { directDiffuse: { g: direct }, get indirectDiffuse() { return { g: indirect, valueOf: () => indirect }; }, set indirectDiffuse(value) { left = value; } };`, 1, 'return left;');

/**
 * The share of everything the tyre sends out that the patch leaves in a tunnel (uEnvScale).
 *
 * @type {(uEnvScale: number, height: number) => number}
 */
const treadOut = treadRun(['uEnvScale', 'height'], 'const vTread = { z: height }; const fwidth = () => 0; let outgoingLight = 1;', 2, 'return outgoingLight;');

check('W7 tyres on screen (computed: Khronos Neutral and sRGB, light 0.4–2.4, the reflections read off the lab frames): the cover ≥ 1.15 × the rubber; an LOD2 wheel within 10 % of an LOD1 wheel, front and rear, side and tread, dry and with the wet tread', () => {
    // Reflection in units of the diffuse light (w7/car/work/ring.py, cover.py): rubber 0.016, cover 0.009, the paint's tcam finish as the cover's.
    const RUBBER = 0.016;
    const COVER = 0.009;
    /** An LOD1 wheel's mean colour on its outer side and on its tread, `colourOf(zone, the corners' normal.x)` for every triangle. */
    const facings = (geometry, colourOf) => {
        const [position, normals, data] = ['position', 'normal', 'aPadok'].map((name) => geometry.getAttribute(name));
        const sums = { side: [0, 0, 0, 0], tread: [0, 0, 0, 0] };
        const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        for (let i = 0; i < geometry.index.count; i += 3) {
            const v = [0, 1, 2].map((k) => geometry.index.getX(i + k));
            [a, b, c].forEach((point, k) => point.fromBufferAttribute(position, v[k]));
            const normal = b.sub(a).cross(c.sub(a));
            const area = normal.length() / 2;
            // A left wheel: its outer face looks to +X, its tread square to it.
            const out = normal.x / (2 * area);
            const sum = out > 0.5 ? sums.side : Math.abs(out) < 0.5 ? sums.tread : null;
            if (sum && area > 0) {
                const colour = colourOf(Math.round(data.getComponent(v[0], 3) * 8), v.map((k) => normals.getX(k)));
                [0, 1, 2].forEach((k) => { sum[k] += colour[k] * area; });
                sum[3] += area;
            }
        }
        return Object.fromEntries(Object.entries(sums).map(([facing, [r, g, blue, area]]) => [facing, [r / area, g / area, blue / area]]));
    };
    const zones = Object.fromEntries(Object.entries(regions.tyre_zone_ids).map(([zone, id]) => [id, zone]));
    for (const [device, wet] of [['desktop', 0], ['desktop', 1], ['phone', 0]]) {
        const look = TYRE_LOOK[device];
        // Seen from 80 m a pixel is far wider than any line: what is left of the tread is its side wall.
        const factorOf = (normalX) => (device === 'desktop' ? treadFactor(0, normalX, 0.05, wet) : 1);
        const colourOf = (id, normalX) => {
            const zone = zones[id];
            if (zone !== 'rubber') {
                return linear(zone === 'cover' || zone === 'cover_ring' ? look.cover : regions.tyre_palettes.padok[zone]).map((value) => value + COVER);
            }
            let factor = 0;
            for (let i = 0; i < 6; i++) {
                for (let j = 0; j < 6 - i; j++) {
                    const [u, w] = [(i + 1 / 3) / 6, (j + 1 / 3) / 6];
                    factor += factorOf(normalX[0] * (1 - u - w) + normalX[1] * u + normalX[2] * w) / 21;
                }
            }
            return linear(look.rubber).map((value) => value * factor + RUBBER);
        };
        for (const light of [0.4, 0.8, 1.2, 1.8, 2.4]) {
            const rubber = onScreen(linear(look.rubber), RUBBER, light);
            const cover = onScreen(linear(look.cover), COVER, light);
            assert.ok(cover >= 1.15 * rubber, `${device}, light ${light}: cover ${cover.toFixed(1)} vs rubber ${rubber.toFixed(1)}`);
            const lod2 = onScreen(linear(look.far), COVER, light);
            for (const key of ['fl', 'rl']) {
                for (const [facing, mean] of Object.entries(facings(template.geometries.tyres.lod1[key], colourOf))) {
                    const lod1 = onScreen(mean, 0, light);
                    // In the darkest light 10 % is under one step of 255: 1.5 steps there.
                    assert.ok(Math.abs(lod2 - lod1) <= Math.max(0.1 * lod1, 1.5), `${device} ${key} ${facing}, wet ${wet}, light ${light}: LOD2 ${lod2.toFixed(1)} vs LOD1 ${lod1.toFixed(1)}`);
                }
            }
        }
    }
});

check('W7 tread: rubber only; its colour before car wear\'s dirt, its light after every light, the tunnel after the coat; the pattern reads the rest pose\'s x and normal.x and nothing that goes round the wheel or runs with time; two of the finish\'s uniforms, every car\'s, and no texture', () => {
    assert.deepEqual(treadPatch.replace.map(([chunk]) => chunk), ['color_fragment', 'lights_fragment_end', 'opaque_fragment']);
    assert.deepEqual([...treadPatch.fragmentHead.matchAll(/uniform (\w+) (\w+);/g)].map(([, type, name]) => `${type} ${name}`), ['float uTyreShade', 'float uEnvScale']);
    assert.ok(Object.entries(treadUniforms).every(([name, uniform]) => treadPatch.uniforms[name] === uniform), 'the objects themselves: carFinish moves them');
    assert.equal(treadPatch.defines, null);
    assert.equal(treadPatch.vertexMain, 'vTread = vec3( position.x + 1.0, normal.x, - mvPosition.z / projectionMatrix[ 1 ].y );');
    const namesIn = (text) => [...new Set(text.replace(/#include <\w+>/, '').match(/[A-Za-z_]\w*(?:\.\w+)*/g))].sort();
    assert.deepEqual(namesIn(treadPatch.fragmentHead), ['const', 'cos', 'float', 'fwidth', 'in', 'k', 'return', 'smoothstep', 'treadLine', 'uEnvScale', 'uTyreShade', 'uniform', 'vTread', 'vTread.x', 'varying', 'vec3']);
    assert.deepEqual(namesIn(treadPatch.replace[0][1]), ['abs', 'diffuseColor.rgb', 'float', 'if', 'mix', 'smoothstep', 'tread', 'treadLine', 'uWet', 'vPadokZone', 'vTread.y']);
    assert.deepEqual(namesIn(treadPatch.replace[1][1]), ['abs', 'diffuseColor.g', 'float', 'length', 'lit', 'min', 'own', 'reflectedLight.directDiffuse.g', 'reflectedLight.indirectDiffuse', 'reflectedLight.indirectDiffuse.g', 'shade', 'smoothstep', 'sqrt', 'uTyreShade', 'vTread.y', 'vTread.z', 'vec2']);
    assert.deepEqual(namesIn(treadPatch.replace[2][1]), ['mix', 'outgoingLight', 'smoothstep', 'uEnvScale', 'vTread.z']);
    // vPadokZone carries id / 8: rubber is 0, the next zone 0.125.
    assert.equal(regions.tyre_zone_ids.rubber, 0);
    assert.ok(treadPatch.replace[0][1].includes('if ( vPadokZone < 0.06 ) {'));
    const { wheels } = createCarMaterials(template);
    applyTyreWearPatch(wheels[0], { wheel: template.wheels.fl });
    installCarLightPatch(wheels[0], createCarLightUniforms());
    applyTread(wheels[0], treadUniforms);
    const { fragment } = patched(wheels[0]);
    const places = ['diffuseColor.rgb *= padokZone ==', 'diffuseColor.rgb *= mix( tread, 0.5', 'roughnessFactor = padokTyreFinish.x;', '// tyre-wear:begin', 'PhysicalMaterial material;',
        'reflectedLight.directDiffuse *= carSun;', 'RE_IndirectDiffuse( irradiance, geometryPosition', 'float shade = uTyreShade', 'vec3 totalDiffuse = reflectedLight.directDiffuse',
        'outgoingLight = outgoingLight * ( 1.0 - material.clearcoat * Fcc )', 'outgoingLight *= mix( uEnvScale', 'gl_FragColor = vec4( outgoingLight'].map((text) => fragment.indexOf(text));
    assert.ok(places.every((at, i) => at > (places[i - 1] ?? 0)), `the zone's colour, the tread, the roughness, the wear, the lights, the car's own light on them, the sky, the shade, the sum, the coat, the tunnel, the pixel: ${places}`);
    wheels.forEach((material) => material.dispose());
});

/**
 * three's own key of the program a mesh draws with (WebGLPrograms.getParameters and getProgramCacheKey, r180).
 *
 * @param {THREE.Mesh} mesh
 * @param {{composer: boolean, night: boolean}} state
 * @returns {string}
 */
function programKey(mesh, { composer, night }) {
    const renderer = {
        getRenderTarget: () => (composer ? { isXRRenderTarget: false } : null), toneMapping: THREE.NeutralToneMapping, outputColorSpace: THREE.SRGBColorSpace,
        shadowMap: { enabled: true, type: THREE.PCFShadowMap }, state: { buffers: { depth: { getReversed: () => false } } },
    };
    const none = { get: () => null };
    const programs = new WebGLPrograms(renderer, none, none, { has: () => true },
        { precision: 'highp', vertexTextures: true, logarithmicDepthBuffer: false, getMaxPrecision: (precision) => precision }, null, { numPlanes: 0, numIntersection: 0 });
    const lights = {
        directional: night ? [1, 2] : [1], point: [1], spot: night ? [1, 2] : [], spotLightMap: [], rectArea: [], hemi: [1],
        directionalShadowMap: [1], pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0,
    };
    return programs.getProgramCacheKey(programs.getParameters(mesh.material, lights, [1], { fog: new THREE.FogExp2(0xffffff, 0.001), environment: null }, mesh));
}

check('W7 tread, by three\'s own program key on every tier: desktop Low to Ultra keep three tyre programs (player front, player rear, rivals), each with the tread added and none left without it; Phone, Rescue and visuals v2 off keep their keys and text to the letter', () => {
    const seen = [];
    for (const [tier, v2] of [['R', true], ['R', false], ['P', true], ['P', false], ...['L', 'M', 'H', 'U'].flatMap((letter) => [[letter, true], [letter, false]])]) {
        for (const night of [false, true]) {
            const lowPower = tier === 'P';
            const composer = tier === 'M' || tier === 'H' || tier === 'U';
            const on = v2 && tier !== 'R';
            const game = gameWith({ lowPower, tier, rivals: ['lazur', 'dunav', 'pirin'] });
            const rigs = [game.carRig, ...game.opponents.map((opp) => opp.rig)];
            // Game's own patches by then: the cascades on Medium and up, the player's front wear, the player's car light.
            const [front, rear] = game.carRig.wheelMaterials;
            for (const material of composer ? rigs.flatMap((rig) => rig.wheelMaterials) : []) {
                applyPatch(material, { name: 'cascaded-shadows', defines: { USE_CSM: 1, CSM_CASCADES: tier === 'M' ? 3 : 4 } });
            }
            if (on) {
                applyTyreWearPatch(front, { lowPower, wheel: template.wheels.fl });
                [front, rear].forEach((material) => installCarLightPatch(material, createCarLightUniforms(), { lowPower }));
            }
            if (tier === 'R') {
                rigs.forEach((rig) => rig.setRescue(true));
            }
            const tyres = rigs.flatMap((rig) => {
                const list = [];
                rig.root.traverse((object) => {
                    if (object.isMesh && /^car-tyre-/.test(object.name)) list.push(object);
                });
                return list;
            });
            assert.ok(tyres.length >= 4 * rigs.length, `${tier}: ${tyres.length} tyre meshes`);
            const keysOf = () => [...new Set(tyres.map((mesh) => programKey(mesh, { composer, night })))].sort();
            const textOf = () => [...new Set(tyres.map((mesh) => mesh.material))].map((material) => { const { vertex, fragment } = patched(material, material.isMeshPhysicalMaterial ? 'physical' : 'standard'); return vertex + fragment; });
            const [keys, text] = [keysOf(), textOf()];
            assert.equal(syncPlayerFinish(game, on), on, `${tier}: Game warms up`);
            assert.equal(syncPlayerFinish(game, on), false, `${tier}: once`);
            const after = keysOf();
            if (on && !lowPower) {
                assert.equal(keys.length, 3, `${tier}: player front, player rear, rivals`);
                // customProgramCacheKey is the key's last part.
                assert.deepEqual(after, keys.map((key) => `${key}|${treadPatch.key}`).sort(), `${tier}, night ${night}`);
            } else {
                assert.deepEqual([after, textOf()], [keys, text], `${tier}, v2 ${v2}, night ${night}: untouched`);
            }
            if (!night) seen.push(`${tier}${v2 ? '' : ' (v2 off)'} ${keys.length} → ${after.length}`);
            disposeGame(game);
        }
    }
    console.log(`    tyre programs: ${seen.join(', ')}`);
});

/** The shipped lines, [share, wave number]: three from the scrubbing, three that make the grooves. */
const treadLines = [...treadPatch.replace[0][1].matchAll(/([\d.]+) \* treadLine\( ([\d.]+) \)/g)].map(([, share, k]) => [Number(share), Number(k)]);

check('W7 tread: no line is drawn with a period under 2.5 pixels, so none can alias, at any size on screen (without the fade it would); the mean stays the rubber\'s, dry and wet, near and far; the grooves only in the wet, three of them; never under 0; the side wall half the rubber', () => {
    assert.equal(treadLines.length, 6);
    assert.ok(treadLines.reduce((sum, [share]) => sum + share, 0) <= 1 + 1e-9, 'all lines at their darkest together still leave a colour of 0 or more');
    /** The mean of a row of pixels `pitch` m apart over 0.9 m: a line that aliases leaves its share in it. */
    const rowMean = (pitch, footprint, start, wet) => {
        const n = Math.ceil(0.9 / pitch);
        let sum = 0;
        for (let i = 0; i < n; i++) sum += treadFactor(start + i * pitch, 0, footprint, wet);
        return sum / n;
    };
    let [worst, bare] = [0, 0];
    for (const wet of [0, 1]) {
        for (let pitch = 0.0004; pitch < 0.4; pitch *= 1.06) {
            for (let phase = 0; phase < 8; phase++) {
                const start = (phase / 8) * pitch;
                worst = Math.max(worst, Math.abs(rowMean(pitch, pitch, start, wet) - 1));
                bare = Math.max(bare, Math.abs(rowMean(pitch, 0, start, wet) - 1));
            }
        }
    }
    assert.ok(worst < 0.03, `a row of pixels at any distance averages to the rubber's colour within 3 %: ${worst}`);
    assert.ok(bare > 0.3, `the control: without the fade a line can freeze into a false tone (${bare})`);
    /** How much of one line a pixel `footprint` m wide still draws: the part of the scrubbing (or of the grooves) that runs with it, over 6 m of tread. */
    const partOf = (k, footprint, wet) => {
        let sum = 0;
        for (let i = 0; i < 24000; i++) sum += (treadFactor(i / 4000, 0, footprint, wet) - (wet ? treadFactor(i / 4000, 0, footprint, 0) : 1)) * Math.cos((i / 4000 + 1) * k);
        return Math.abs(sum) / 12000;
    };
    for (const [i, [share, k]] of treadLines.entries()) {
        const parts = [0.4, 1.75, 2.5].map((phase) => partOf(k, phase / k, i < 3 ? 0 : 1) / share);
        assert.ok(Math.abs(parts[0] - 1) < 0.02 && Math.abs(parts[1] - 0.5) < 0.02 && parts[2] < 0.02, `line ${k}: whole at 16 pixels a period, half at 3.6, gone at 2.5 (${parts.map((part) => part.toFixed(3))})`);
    }
    const across = (wet, half) => Array.from({ length: 1201 }, (_, i) => treadFactor(((i / 600) - 1) * half, 0, 0.0005, wet));
    for (const key of ['fl', 'rl']) {
        const half = template.wheels[key].tread / 2;
        for (const wet of [0, 1]) {
            const values = across(wet, half);
            const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
            assert.ok(Math.abs(mean - 1) < 0.04, `${key}, wet ${wet}: mean ${mean}`);
            assert.ok(Math.min(...values) >= 0 && Math.max(...values) <= 1.6, `${key}, wet ${wet}: ${Math.min(...values)} … ${Math.max(...values)}`);
            // A groove: under 0.6 of the rubber for more than 1 cm.
            const dark = values.map((value) => value < 0.6);
            const runs = [];
            for (let i = 0; i < dark.length; i++) {
                if (dark[i] && !dark[i - 1]) runs.push(0);
                if (dark[i]) runs[runs.length - 1] += (2 * half) / 1200;
            }
            assert.equal(runs.filter((width) => width > 0.01).length, wet ? 3 : 0, `${key}, wet ${wet}: grooves ${runs.map((width) => `${(width * 1000).toFixed(0)} mm`)}`);
        }
        // The side wall, whatever the lines do there.
        for (const x of [half + 0.02, half + 0.024]) assert.ok(Math.abs(treadFactor(x, 0.96, 0.0005, 1) - 0.5) < 1e-9);
    }
});

check('W7 shade: rubber that the sun does not reach keeps uTyreShade of light, grey, the side wall three quarters of the tread\'s; more light never draws it darker, and from three times that light on nothing is added; the cover at least 1.15 × the rubber in every light, the ring no darker, the dark parts dark; a tunnel dims the whole tyre; both are gone before a car wears its LOD2 body', () => {
    const colour = 0.0343;
    const shade = 1.4;
    /** What the patch adds to rubber under this much diffuse light (per unit of its colour), a third of it from the sky. */
    const total = (light, height = 5) => { const [direct, indirect] = [(2 / 3) * light * colour, light * colour / 3]; return (direct + treadLight(direct, indirect, colour, shade, height)) / colour; };
    assert.ok(Math.abs(total(0) - shade) < 1e-9, `no light at all: ${total(0)}`);
    assert.ok(total(0.3) < 1.01 * shade, 'in the shade the car\'s own sky hardly counts');
    for (let light = 0; light < 6; light += 0.01) {
        assert.ok(total(light + 0.01) > total(light) && total(light) >= Math.max(light, shade) - 1e-9 && total(light) <= 1.19 * Math.max(light, shade), `light ${light.toFixed(2)}: ${total(light)}`);
    }
    assert.ok(total(3 * shade) < 1.004 * 3 * shade, 'in the sun it is the sun\'s tyre');
    assert.equal(treadLight(0.02, 0.01, colour, 0, 5), 0.01, 'without the uniform (no finish yet) the light is as it was');
    for (const side of [1, -1]) {
        // Its colour is halved by the time the light is worked out.
        assert.ok(Math.abs(treadLight(0, 0, colour / 2, shade, 5, side) / colour - 0.75 * shade) < 1e-9, 'the side wall: three quarters of the tread');
    }
    // Plan §7 item 1, with this light in: the side wall's colour is halved by the time its light is worked out.
    const palette = regions.tyre_palettes.padok;
    const partOf = (hex, light) => treadLight(0, light * linear(hex)[1], linear(hex)[1], shade, 5, 1);
    const seen = (radiance) => onScreen([radiance, radiance, radiance], 0, 1);
    for (let light = 0; light < 3; light += 0.05) {
        const rubber = seen(Math.max(treadLight(0, (light * colour) / 2, colour / 2, shade, 5, 1), treadLight(0, light * colour, colour, shade, 5)));
        const [cover, ring] = [TYRE_LOOK.desktop.cover, TYRE_LOOK.desktop.ring].map((hex) => seen(partOf(hex, light)));
        assert.ok(cover >= 1.15 * rubber, `light ${light.toFixed(2)}: cover ${cover.toFixed(1)} vs rubber ${rubber.toFixed(1)}`);
        assert.ok(ring >= 0.99 * cover, `light ${light.toFixed(2)}: ring ${ring.toFixed(1)} vs cover ${cover.toFixed(1)}`);
    }
    assert.equal(partOf(TYRE_LOOK.desktop.ring, 0), partOf(TYRE_LOOK.desktop.cover, 0), 'in the deepest shade the light ring is no lamp');
    for (const zone of ['hole', 'inner']) {
        assert.ok(partOf(palette[zone], 0) < treadLight(0, 0, colour, shade, 5) / 3, `${zone}: dark in the shade`);
    }
    // carLod.js: LOD2 starts at 80 m of the reference view and, once there, stays down to 72 m; as half the view's height at the car.
    const lods = template.padok.lods;
    const [starts, stays] = [1, 0.9].map((share) => share * lods.desktop[1] * Math.tan(THREE.MathUtils.degToRad(lods.refFovV / 2)));
    assert.equal(lods.desktop.length, 2);
    assert.equal(treadLight(0.001, 0.002, colour, shade, starts), 0.002, 'nothing left where the paint takes the wheels over');
    assert.ok(total(0, stays) < 0.01 * shade, `at ${stays.toFixed(1)} m of half the view: ${total(0, stays)}`);
    assert.ok(total(0, 15) > 0.99 * shade, 'whole up to 27 m');
    // The tunnel: what the paint's sky keeps there, on the whole tyre, and as gone as the shade light where the paint takes the wheels over.
    for (const height of [0.5, 5, 15]) {
        assert.ok(Math.abs(treadOut(0.28, height) - 0.28) < 1e-9, `${height} m of half the view: ${treadOut(0.28, height)}`);
    }
    assert.equal(treadOut(0.28, starts), 1);
    assert.ok(treadOut(0.28, stays) > 0.99, `at ${stays.toFixed(1)} m of half the view: ${treadOut(0.28, stays)}`);
    assert.ok([0.5, 5, 25, stays, starts].every((height) => treadOut(1, height) === 1), 'in the open nothing');
});

check('W7 shade and the sky: by day 3.1 × the sky\'s intensity, half of it under an overcast one, the same number whatever sky atmosphere.js has sampled (either photograph, the procedural one), without a step while the weather and the sky change; by night 9 × the ambient light; a tunnel dims the tyre once', () => {
    // Green of the two bands sampleSky reads (2–7° and 30–40°): public/game-hdri's photographs, and the procedural day sky a desktop draws once the weather has changed.
    const skies = { sky_2k: [0.725, 0.488], sky_overcast_2k: [0.784, 1.402], procedural: [2.18, 1.53] };
    const sample = (atmosphere, name) => {
        const [horizon, zenith] = skies[name].map((level) => new THREE.Color().setScalar(level));
        atmosphere.sampleSky({ bands: { horizon, zenith } });
    };
    const snap = createLightingSnapshot();
    const frame = frameOf(snap);
    const skyOver = (slug, wet) => createAtmosphere({ renderer: { toneMappingExposure: 1 }, scene: new THREE.Scene(), circuit: CIRCUITS[slug], slug, visualsV2: true, wet });
    const shadeUnder = (atmosphere) => {
        updateFinish(uniforms, { ...frame, snapshot: atmosphere.lightingSnapshot(snap) });
        return uniforms.uTyreShade.value;
    };
    for (const [slug, wet, expected] of [['monaco', false, 1.55], ['monza', false, 1.55], ['spa', false, 0.775], ['shanghai', false, 0.775], ['monaco', true, 0.341], ['spa', true, 0.341]]) {
        const atmosphere = skyOver(slug, wet);
        const bands = [];
        for (const name of Object.keys(skies)) {
            sample(atmosphere, name);
            assert.ok(Math.abs(shadeUnder(atmosphere) - expected) < 1e-9, `${slug}, wet ${wet}, ${name}: ${uniforms.uTyreShade.value} for ${expected}`);
            bands.push(snap.horizonColor.g + snap.zenithColor.g);
        }
        assert.ok(Math.max(...bands) > 2.5 * Math.min(...bands), `the control: the bands do move with the sky (${bands.map((level) => level.toFixed(2))})`);
    }
    for (const wet of [false, true]) {
        assert.ok(Math.abs(shadeUnder(skyOver('bahrain', wet)) - (9 * snap.hemiSky.g) / Math.PI) < 1e-9 && snap.hemiSky.g > 0.4, `night, wet ${wet}: ${uniforms.uTyreShade.value}`);
    }
    // Rain comes on: Game swaps the sky in one frame somewhere in the two seconds.
    const atmosphere = skyOver('monaco', false);
    sample(atmosphere, 'sky_2k');
    let last = shadeUnder(atmosphere);
    atmosphere.setWeather(true);
    for (let i = 0; i < 130; i++) {
        atmosphere.update(1 / 60, new THREE.Vector3(0, 2, 0));
        if (i === 40) sample(atmosphere, 'sky_overcast_2k');
        const now = shadeUnder(atmosphere);
        assert.ok(now <= last && last - now < 0.02, `frame ${i}: ${last} → ${now}`);
        last = now;
    }
    assert.ok(Math.abs(last - 0.341) < 1e-9, `rain: ${last}`);
    // Deep in the tunnel: the factor stands on the whole tyre, so not on this light as well.
    updateFinish(uniforms, { ...frame, cockpitTunnel: 1 });
    assert.ok(uniforms.uTyreShade.value === last && Math.abs(uniforms.uEnvScale.value - 0.28) < 1e-9);
});

/**
 * A wheel as a camera sees it, turned by `turn`: per pixel the varyings of the nearest rubber triangle of the shipped
 * mesh and their fwidth, as a GPU takes them (one sample a pixel). NaN off the rubber.
 *
 * @returns {{x: Float32Array, normalX: Float32Array, footprint: Float32Array}}
 */
function wheelPicture({ geometry, matrix }, camera, [width, height], turn) {
    const [position, normals, data] = ['position', 'normal', 'aPadok'].map((name) => geometry.getAttribute(name));
    const view = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(matrix).multiply(new THREE.Matrix4().makeRotationX(turn));
    const point = new THREE.Vector4();
    // Per vertex: its place on the picture, its depth and 1 / w, with x and normal.x already over w.
    const [px, py, pz, pw, px0, pn] = Array.from({ length: 6 }, () => new Float64Array(position.count));
    for (let i = 0; i < position.count; i++) {
        point.set(position.getX(i), position.getY(i), position.getZ(i), 1).applyMatrix4(view);
        px[i] = (point.x / point.w * 0.5 + 0.5) * width;
        py[i] = (0.5 - point.y / point.w * 0.5) * height;
        pz[i] = point.z / point.w;
        pw[i] = 1 / point.w;
        px0[i] = position.getX(i) / point.w;
        pn[i] = normals.getX(i) / point.w;
    }
    const depth = new Float64Array(width * height).fill(Infinity);
    const [x, normalX, footprint] = Array.from({ length: 3 }, () => new Float32Array(width * height).fill(NaN));
    for (let i = 0; i < geometry.index.count; i += 3) {
        const a = geometry.index.getX(i);
        const b = geometry.index.getX(i + 1);
        const c = geometry.index.getX(i + 2);
        const area = (px[b] - px[a]) * (py[c] - py[a]) - (px[c] - px[a]) * (py[b] - py[a]);
        if (area >= 0) continue;
        const rubber = Math.round(data.getW(a) * 8) === regions.tyre_zone_ids.rubber;
        const across = (sx, sy) => {
            const u = ((px[b] - sx) * (py[c] - sy) - (px[c] - sx) * (py[b] - sy)) / area;
            const w = ((px[c] - sx) * (py[a] - sy) - (px[a] - sx) * (py[c] - sy)) / area;
            const v = 1 - u - w;
            return (u * px0[a] + w * px0[b] + v * px0[c]) / (u * pw[a] + w * pw[b] + v * pw[c]);
        };
        const last = [Math.min(width - 1, Math.floor(Math.max(px[a], px[b], px[c]) - 0.5)), Math.min(height - 1, Math.floor(Math.max(py[a], py[b], py[c]) - 0.5))];
        for (let row = Math.max(0, Math.ceil(Math.min(py[a], py[b], py[c]) - 0.5)); row <= last[1]; row++) {
            for (let column = Math.max(0, Math.ceil(Math.min(px[a], px[b], px[c]) - 0.5)); column <= last[0]; column++) {
                const [sx, sy, o] = [column + 0.5, row + 0.5, row * width + column];
                const u = ((px[b] - sx) * (py[c] - sy) - (px[c] - sx) * (py[b] - sy)) / area;
                const w = ((px[c] - sx) * (py[a] - sy) - (px[a] - sx) * (py[c] - sy)) / area;
                const v = 1 - u - w;
                const z = u * pz[a] + w * pz[b] + v * pz[c];
                if (u < 0 || w < 0 || v < 0 || z >= depth[o]) continue;
                depth[o] = z;
                x[o] = rubber ? across(sx, sy) : NaN;
                normalX[o] = (u * pn[a] + w * pn[b] + v * pn[c]) / (u * pw[a] + w * pw[b] + v * pw[c]);
                footprint[o] = Math.abs(across(sx + 1, sy) - x[o]) + Math.abs(across(sx, sy + 1) - x[o]);
            }
        }
    }
    return { x, normalX, footprint };
}

check('W7 tread on a turning wheel (the shipped meshes, LOD0 near and LOD1 far, from the chase, the T-camera and TV): the same picture at every angle, and nothing for the flash meter at 30, 60 and 120 fps; blocks round the tyre, the control, flash', () => {
    const cameraAt = ([x, y, z], [tx, ty, tz], fov, [width, height]) => {
        const camera = new THREE.PerspectiveCamera(fov, width / height, 0.1, 500);
        camera.position.set(x, y, z);
        camera.lookAt(tx, ty, tz);
        camera.updateMatrixWorld(true);
        return camera;
    };
    const at = (key, lod) => ({ geometry: template.geometries.tyres[lod][key], matrix: new THREE.Matrix4().setPosition(...template.wheels[key].hub) });
    const [, hubY, hubZ] = template.wheels.rl.hub;
    const [frontX, , frontZ] = template.wheels.fl.hub;
    // Round one wheel: the chase 5 m behind the rear axle, the T-camera over the driver, TV beside the track at 12 m and at 40 m (LOD1).
    // The limit: how far 99 % of the pixels' factors may move while the wheel turns. A facet of the 48-sided tyre stands up to 0.6 mm in (LOD1,
    // 24 sides: 2.6 mm), so close up, at 1.5 mm a pixel, the finest line wanders by a third of a pixel.
    const views = [
        ['chase', at('rl', 'lod0'), [0, 2.6, hubZ - 5], [0.62, hubY, hubZ], 12, [96, 96], 0.03],
        ['T-camera', at('fl', 'lod0'), [0, 1.05, -0.45], [frontX, 0.3, frontZ], 40, [160, 160], 0.1],
        ['TV, 12 m', at('rl', 'lod0'), [9, 1.6, hubZ - 8], [0.62, hubY, hubZ], 6, [96, 96], 0.05],
        ['TV, 40 m, LOD1', at('fl', 'lod1'), [30, 4, frontZ - 26], [frontX, 0.3, frontZ], 4, [96, 96], 0.05],
    ];
    /** Sun on rubber, as bright as V-1's brightest tread (1.4 × the road at Interlagos), in the screen's bytes. */
    const shade = (factor) => Math.round(onScreen([0.0343, 0.0343, 0.0343].map((value) => value * factor), 0.0155, 5));
    /** The control: 24 blocks round the wheel instead of lines, by the picture's row. */
    const block = (turn, height) => (Math.floor((turn + 3 * height) * 24 / (2 * Math.PI)) & 1 ? 0 : 2);
    const report = [];
    for (const [name, wheel, eye, target, fov, size, limit] of views) {
        const camera = cameraAt(eye, target, fov, size);
        const still = wheelPicture(wheel, camera, size, 0);
        const factors = ({ x, normalX, footprint }) => x.map((value, i) => (Number.isNaN(value) ? NaN : treadFactor(value, normalX[i], footprint[i], 1)));
        const before = factors(still);
        const shown = before.filter((value) => !Number.isNaN(value)).length;
        assert.ok(shown > 100, `${name}: ${shown} rubber pixels`);
        // On the tyre's outline a pixel shows whatever the facets leave there, whatever is painted on it: judged inside.
        const inside = (i) => [1, -1, size[0], -size[0]].every((step) => Math.abs(still.x[i + step] - still.x[i]) < 0.03);
        const moves = [];
        for (let k = 1; k < 12; k++) {
            factors(wheelPicture(wheel, camera, size, k * (2 * Math.PI) / (12 * 24))).forEach((value, i) => {
                if (inside(i) && !Number.isNaN(value)) moves.push(Math.abs(value - before[i]));
            });
        }
        moves.sort((a, b) => a - b);
        const [half, nearly, most] = [0.5, 0.99, 1].map((share) => moves[Math.ceil(moves.length * share) - 1]);
        report.push(`${name} ${half.toFixed(4)} / ${nearly.toFixed(3)} / ${most.toFixed(3)} (${moves.length})`);
        assert.ok(moves.length > 200 && half < 0.01 && nearly < limit, `as the wheel turns, a pixel's factor moves (half, 99 %, all): ${report.at(-1)}`);
        for (const fps of [30, 60, 120]) {
            const meters = [0, 1].map(() => createFlashMeter({ width: size[0], height: size[1], fps }));
            // Half a second: the meter looks for more than three flashes in any second, and the control finds them in it.
            for (let frame = 0; frame < fps / 2; frame++) {
                // 8 rad/s: car.js's drawn spin at speed (VISIBLE_SPIN.blurSpin).
                const turn = (frame * 8) / fps;
                const tread = factors(wheelPicture(wheel, camera, size, turn));
                const frames = meters.map(() => new Uint8ClampedArray(size[0] * size[1] * 4).fill(95));
                tread.forEach((value, i) => {
                    if (Number.isNaN(value)) return;
                    frames[0].fill(shade(value), i * 4, i * 4 + 3);
                    frames[1].fill(shade(block(turn, Math.floor(i / size[0]) / size[1])), i * 4, i * 4 + 3);
                });
                meters.forEach((meter, k) => meter.addFrame(frames[k]));
            }
            const [tread, blocks] = meters.map((meter) => meter.result());
            assert.deepEqual([tread.area.maxTransitionsPerSecond, tread.pixel.pixels], [0, 0], `${name}, ${fps} fps`);
            assert.ok(blocks.pixel.pixels > 0.5 * shown, `${name}, ${fps} fps: the control flashes (${blocks.pixel.pixels} of ${shown} pixels)`);
        }
    }
    console.log(`    a pixel's factor over a turn, wet (moves less in half, 99 % and all of the readings): ${report.join(', ')}`);
});

/** A 1.9 km ring road and a lap of it at 60 m/s, 60 Hz [x, z, heading] frames. */
function ringRoad() {
    const radius = 300;
    const count = 472;
    const points = Array.from({ length: count }, (_, i) => {
        const a = (2 * Math.PI * i) / count;
        return [radius * Math.cos(a), 0, radius * Math.sin(a)];
    });
    const length = 2 * Math.PI * radius;
    const track = prepareTrack({ slug: 'finish-ring', name: 'Ring', points, spacing: length / count, width: 12, length });
    const frames = new Float32Array(600 * 3);
    for (let i = 0; i < 600; i++) {
        const a = (i / 60) * (60 / radius);
        frames.set([radius * Math.cos(a), radius * Math.sin(a), Math.atan2(-Math.sin(a), Math.cos(a))], i * 3);
    }
    return { track, frames };
}

check('W7 driver\'s view: the hoop, the pillar with its foot, the mirror housings, the raw carbon and the suspension links dark grey for the driver\'s eye only (real camera.js and tvDirector.js: chase, onboard shown / ghost, replay TV, T-cam, pod, heli, onboard, live again), before the first frame and after a rescue tier too; the sidepods, every other slot, the rivals and every outside view as before', () => {
    for (const [key, palette] of Object.entries(regions.palettes)) {
        assert.equal(palette.halo, palette.prow, `${key}: a livery paints the hoop as the prow, whose colour both parts go back to`);
    }
    const { track, frames } = ringRoad();
    const game = gameWith({ rivals: ['lazur'] });
    const rig = game.carRig;
    const paint = rig.paintMaterials[0];
    const ghost = rig.haloGhost.material;
    const rival = game.opponents[0].rig.paintMaterials[0];
    // Game's halo group: hidden until the driver's view.
    const cockpit = new THREE.Group();
    cockpit.visible = false;
    const chase = createChaseCamera(game.camera, track, { circuit: CIRCUITS.monza, rig, halo: cockpit });
    const director = createTvDirector(game.camera, track, CIRCUITS.monza, { rig, chaseCamera: chase, halo: cockpit, loop: true });
    game.carLinks = createCarLinks();
    const links = game.carLinks.mesh.material.color;
    // The meshes with parts that go dark: the body (mirror housings), the pillar and, on its buffers, its foot (car.js haloPlinth).
    const meshes = [rig.parts.body, rig.parts.haloPillar, rig.haloPlinth];
    const own = meshes.map((mesh) => mesh.geometry);
    assert.equal(own[0], template.geometries.lod0.body, 'the body is the template\'s, which rivals draw too');
    /** The faces of a geometry by region: how many, and where (corners). */
    const facesOf = (geometry, region) => {
        const { position, aPadok } = geometry.attributes;
        const corners = Array.from(geometry.index.array).filter((i) => Math.round(aPadok.getW(i) * 8) === regions.ids[region] && Math.round(aPadok.getZ(i) * 8) !== 8);
        return corners.map((i) => [position.getX(i), position.getY(i), position.getZ(i)]);
    };
    const glass = new THREE.Box3().setFromBufferAttribute(template.geometries.lod0.mirror_glass.attributes.position);
    const drawsDark = (view) => meshes.forEach((mesh, i) => {
        const { geometry } = mesh;
        assert.notEqual(geometry, own[i], `${view}: ${mesh.name}`);
        for (const [name, attribute] of Object.entries(own[i].attributes)) {
            assert.equal(geometry.attributes[name] === attribute, name !== 'aPadok', `${view}: ${mesh.name} shares every buffer but the regions'`);
        }
        assert.ok(geometry.index === own[i].index && geometry.boundingSphere === own[i].boundingSphere && geometry.userData.shared === own[i].userData.shared);
        const [turned, left] = [facesOf(geometry, 'halo').length - facesOf(own[i], 'halo').length, facesOf(geometry, 'prow')];
        if (i > 0) {
            assert.ok(turned > 0 && left.length === 0, `${view}: ${mesh.name}: the whole foot`);
        } else {
            assert.equal(turned, 3 * 1252, `${view}: the two mirror housings, face for face`);
            assert.ok(left.length > 3 * 8000 && left.every(([x, y, z]) => !(Math.abs(x) > 0.37 && y > 0.6 && z > 0)), `${view}: the sidepods and the nose keep the livery's blue`);
        }
    });
    const housings = facesOf(own[0], 'prow').filter(([x, y, z]) => Math.abs(x) > 0.37 && y > 0.569 && z > 0);
    assert.ok(housings.length === 3 * 1252 && housings.every(([x, y, z]) => y > glass.min.y - 0.02 && y < glass.max.y + 0.02 && Math.abs(x) < glass.max.x + 0.02 && z > glass.min.z - 0.02 && z < glass.max.z + 0.05), 'what goes dark on the body is what holds the mirror glass');
    syncPlayerFinish(game, true);
    assert.equal(finishSession(game).twins.size, 3, 'his geometry is made with the finish, not at his first look');
    assert.ok(meshes.every((mesh, i) => mesh.geometry === own[i]), 'and the car wears its own until then');
    const step = () => {
        stepPlayerFinish(game);
        return { slots: [...carMaterialState(paint).uniforms.uSlot.value], ghost: ghost.color.toArray(), links: links.toArray() };
    };
    const livery = step();
    near(livery.slots.slice(regions.ids.halo * 3, regions.ids.halo * 3 + 3), linear(regions.palettes.padok.halo), 'chase: the livery\'s halo');
    const rivalSlots = [...carMaterialState(rival).uniforms.uSlot.value];
    const dark = linear('#393736');
    const seen = [];
    const expect = (view, driver) => {
        const now = step();
        assert.equal(rig.onboardView.onboard, driver, `${view}: the camera told the rig`);
        assert.equal(cockpit.visible, driver, `${view}: the cockpit shows with it`);
        if (driver) {
            near(slotOf(paint, 'halo'), dark, `${view}: the hoop`);
            near(now.ghost, dark, `${view}: the see-through pillar`);
            near(slotOf(paint, 'carbon'), dark, `${view}: the raw carbon`);
            near(now.links, dark, `${view}: the suspension links`);
            drawsDark(view);
            const others = (slots) => slots.filter((_, i) => ![regions.ids.halo, regions.ids.carbon].includes(Math.floor(i / 3)));
            assert.deepEqual(others(now.slots), others(livery.slots), `${view}: every other slot as it was`);
        } else {
            assert.deepEqual(now, livery, `${view}: bit for bit the colours from before the driver's view`);
            assert.ok(meshes.every((mesh, i) => mesh.geometry === own[i]), `${view}: and the car's own geometry`);
        }
        assert.deepEqual([...carMaterialState(rival).uniforms.uSlot.value], rivalSlots, `${view}: the rivals' colours never change`);
        assert.equal(game.opponents[0].rig.glbBody.geometry, own[0], `${view}: nor what they draw`);
        seen.push(view);
    };
    expect('chase', false);
    chase.setMode('onboard');
    expect('onboard', true);
    expect('onboard, a second frame', true);
    chase.setHaloColumn('ghost');
    assert.equal(rig.haloGhost.visible, true);
    expect('onboard, the pillar see-through', true);
    chase.setHaloColumn(null);
    chase.setMode('chase');
    expect('chase again', false);
    assert.equal(director.start(frames), true);
    for (const [view, driver] of [['tv', false], ['onboard', true], ['tcam', false], ['pod', false], ['onboard', true], ['heli', false], ['chase', false], ['onboard', true], ['tv', false]]) {
        director.setCamera(view);
        director.update(1 / 60);
        expect(`replay ${view}`, driver);
    }
    director.setCamera('onboard');
    director.update(1 / 60);
    expect('replay onboard, left running', true);
    // Game.stopReplay with the live camera onboard, then a drop to the rescue tier in that view.
    director.stop();
    chase.setMode('onboard');
    cockpit.visible = true;
    expect('live onboard after the replay', true);
    syncPlayerFinish(game, true);
    near(slotOf(paint, 'halo'), dark, 'a tier change in the driver\'s view shows no blue frame');
    drawsDark('after a tier change');
    // To R and back as Game.setQuality goes: the finish first, the stock material and the car's own geometry after it (car.js applyRescue).
    syncPlayerFinish(game, false);
    assert.deepEqual([[...carMaterialState(paint).uniforms.uSlot.value], ghost.color.toArray(), links.toArray()], [livery.slots, livery.ghost, livery.links], 'the finish off (tier R): the livery on the paint, the pillar and the links, which R still draws');
    assert.ok(meshes.every((mesh, i) => mesh.geometry === own[i]));
    rig.setRescue(true);
    syncPlayerFinish(game, true);
    near(slotOf(paint, 'halo'), dark, 'back from R in the driver\'s view: dark before a frame has stepped');
    rig.setRescue(false);
    assert.equal(rig.parts.body.geometry, own[0], 'car.js puts the car\'s own geometry back after that');
    expect('onboard, a frame later', true);
    // The links' chunk lands late: they take the view that is on.
    game.carLinks = createCarLinks();
    stepPlayerFinish(game);
    near(game.carLinks.mesh.material.color.toArray(), dark, 'links that land late');
    assert.equal(seen.length, 17);
    const seenByDriver = rig.parts.body.geometry;
    assert.notEqual(seenByDriver, own[0]);
    disposeGame(game);
    // Game's warm-up draws the still behind the start menu before any frame steps (stepPlayerFinish), in the player's saved view.
    for (const [saved, expected] of [['cockpit', dark], ['chase', linear(regions.palettes.padok.halo)]]) {
        const start = gameWith({ rivals: [] });
        start.carRig.setOnboardView(saved === 'cockpit');
        syncPlayerFinish(start, true);
        near(slotOf(start.carRig.paintMaterials[0], 'halo'), expected, `the still before the start, saved view ${saved}: the hoop`);
        near(start.carRig.haloGhost.material.color.toArray(), expected, `the still before the start, saved view ${saved}: the see-through pillar`);
        assert.equal(start.carRig.parts.body.geometry === own[0], saved === 'chase');
        assert.notEqual(start.carRig.parts.body.geometry, seenByDriver, 'a Game makes its own: one kept beside the template would keep the last Game\'s renderer');
        disposeGame(start);
    }
    // A car built without the onboard views (car.js onboardViews: no see-through pillar) never shows the driver's.
    const outside = gameWith({ rivals: [] });
    outside.carRig.haloGhost = null;
    syncPlayerFinish(outside, true);
    assert.equal(finishSession(outside).twins.size, 0, 'and makes no geometry for it');
    disposeGame(outside);
});

{
    // The lazy parts by name for one instance of carFinish.js (its query): what its import() of a part gets.
    const sources = new Map();
    const asked = [];
    registerHooks({
        resolve(specifier, context, nextResolve) {
            const name = /carFinish\.js\?parts=(\w+)$/.exec(context.parentURL ?? '')?.[1];
            const source = name ? sources.get(name)?.[specifier] : undefined;
            if (name && /nightCarEnv|carDriver/.test(specifier)) {
                asked.push(`${name} ${specifier}`);
            }
            return source === undefined ? nextResolve(specifier, context)
                : { url: `data:text/javascript,${encodeURIComponent(`${source} // ${name}`)}`, format: 'module', shortCircuit: true };
        },
    });
    const finishWith = (name, parts) => {
        sources.set(name, parts);
        return import(`../../resources/js/game/carFinish.js?parts=${name}`);
    };
    const night = { texture: new THREE.Texture(), rotation: new THREE.Euler(0, 1.2, 0), dispose() {} };
    globalThis.padokParts = { night, built: [], drivers: [] };
    const working = {
        './nightCarEnv.js': 'export function buildNightCarEnv(game) { globalThis.padokParts.built.push(game); return globalThis.padokParts.night; }',
        './carDriver.js': 'export function attachDriver(game) { globalThis.padokParts.drivers.push(game); }',
    };
    const wears = (rig, texture, rotation, what) => {
        for (const material of [...rig.paintMaterials, ...rig.wheelMaterials, rig.carMaterials.trim]) {
            assert.equal(material.envMap, texture, `${what}: ${material.name}`);
            assert.equal(material.envMapRotation.y, rotation.y, `${what}: ${material.name}'s rotation`);
        }
    };
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args);

    // The shipped stand-ins: nothing changes, and `loading` is a promise from the start.
    const shipped = await import('../../resources/js/game/carFinish.js');
    assert.ok(shipped.loading instanceof Promise);
    const plain = gameWith({ night: true });
    const parts = plain.carRig.model.children.length;
    shipped.syncPlayerFinish(plain, true);
    await shipped.loading;
    shipped.stepPlayerFinish(plain);
    wears(plain.carRig, plain.scene.environment, plain.scene.environmentRotation, 'the stand-in night picture');
    assert.equal(plain.carRig.model.children.length, parts, 'the stand-in driver adds nothing');
    assert.deepEqual(warnings, []);

    // A night picture and a driver, once per Game, on every car, kept there.
    const lit = await finishWith('lit', working);
    const game = gameWith({ night: true, rivals: ['lazur', 'pirin'] });
    const effects = game.carEffects;
    game.carEffects = null;
    lit.syncPlayerFinish(game, true);
    await lit.loading;
    assert.deepEqual(asked, [], 'nothing before the P26 car wears the finish');
    game.carEffects = effects;
    lit.syncPlayerFinish(game, true);
    lit.syncPlayerFinish(game, true);
    await lit.loading;
    assert.deepEqual(asked.sort(), ['lit ./carDriver.js', 'lit ./nightCarEnv.js'], 'once per Game');
    assert.deepEqual([globalThis.padokParts.built, globalThis.padokParts.drivers], [[game], [game]], 'built when `loading` settles');
    [game.carRig, ...game.opponents.map((opp) => opp.rig)].forEach((rig) => wears(rig, night.texture, night.rotation, 'the night picture'));
    // Game's #pointCarsAtEnvironment after a sky change; the next frame puts it back.
    for (const rig of [game.carRig, ...game.opponents.map((opp) => opp.rig)]) {
        rig.setEnvironment(game.scene.environment, game.scene.environmentRotation);
    }
    lit.stepPlayerFinish(game);
    [game.carRig, ...game.opponents.map((opp) => opp.rig)].forEach((rig) => wears(rig, night.texture, night.rotation, 'after Game re-pointed the cars'));
    game.opponents.push({ rig: buildOpponentRigFromTemplate(template, 'dunav', { environment: game.scene.environment, environmentRotation: game.scene.environmentRotation }) });
    lit.syncRivalPaints(game);
    wears(game.opponents[2].rig, night.texture, night.rotation, 'a rival built later');
    lit.syncPlayerFinish(game, false);
    [game.carRig, ...game.opponents.map((opp) => opp.rig)].forEach((rig) => wears(rig, game.scene.environment, game.scene.environmentRotation, 'the finish off: the scene\'s own map'));

    // By day only the driver; on a phone nothing.
    const day = await finishWith('day', working);
    const daylight = gameWith();
    const phone = gameWith({ lowPower: true, night: true });
    asked.length = 0;
    day.syncPlayerFinish(phone, true);
    day.syncPlayerFinish(daylight, true);
    await day.loading;
    assert.deepEqual(asked, ['day ./carDriver.js'], 'no night picture by day, nothing at all on a phone');

    // A download that fails and a builder that throws: `loading` settles, the cars keep the scene's map, two warnings.
    const broken = await finishWith('broken', {
        './nightCarEnv.js': 'export function buildNightCarEnv() { throw new Error("no picture"); }',
        './carDriver.js': 'throw new Error("no download");',
    });
    const unlucky = gameWith({ night: true });
    broken.syncPlayerFinish(unlucky, true);
    await broken.loading;
    broken.stepPlayerFinish(unlucky);
    wears(unlucky.carRig, unlucky.scene.environment, unlucky.scene.environmentRotation, 'no night picture: today\'s car');
    assert.equal(warnings.length, 2);

    // A Game torn down while its parts download builds nothing.
    const late = await finishWith('late', working);
    const gone = gameWith({ night: true });
    late.syncPlayerFinish(gone, true);
    gone.disposed = true;
    await late.loading;
    assert.ok(!globalThis.padokParts.built.includes(gone) && !globalThis.padokParts.drivers.includes(gone));
    console.warn = warn;
    [plain, game, daylight, phone, unlucky, gone].forEach(disposeGame);
    delete globalThis.padokParts;
    check('W7 lazy parts: the shipped stand-ins change nothing; the night picture and the driver come once per Game, on the P26 car, before `loading` settles; every car wears the picture, again after Game re-points them, the scene\'s map while the finish is off; by day only the driver, on a phone nothing; a failed download or a part that throws leaves today\'s car and one warning; a disposed Game builds nothing', () => {});
}

check('the twill stays in the finish uniforms on every variant once it exists (Game.dispose finds it there after High → Medium / Low); taking the finish off a paint releases it from the renderer', () => {
    const paint = gamePaint(false);
    const local = createFinishUniforms();
    installPlayerFinish(paint, local, { detail: 'full' });
    const twillOf = () => paint.userData.patches.find((patch) => patch.name === FINISH_PATCH).uniforms.tTwill.value;
    const twill = twillOf();
    assert.ok(twill?.isTexture, 'full: the twill');
    installPlayerFinish(paint, local, { detail: 'basic' });
    assert.equal(twillOf(), twill, 'High → Medium: still reachable (basic never samples it)');
    installPlayerFinish(paint, local, { detail: 'basic', carbon: false });
    assert.equal(twillOf(), twill, 'Medium → Low');
    let released = 0;
    const onDispose = () => released++;
    twill.addEventListener('dispose', onDispose);
    const ghost = makeHaloGhostMaterial(paint);
    finishGhostPillar(ghost, local);
    assert.equal(removePlayerFinish(ghost), true);
    assert.equal(released, 0, 'the ghost never carries the twill');
    assert.equal(removePlayerFinish(paint), true);
    assert.equal(released, 1, 'off the paint (High → R): the twill dispose fires');
    assert.equal(removePlayerFinish(paint), false);
    assert.equal(released, 1, 'nothing to take off: no second release');
    twill.removeEventListener('dispose', onDispose);
    installPlayerFinish(paint, local, { detail: 'full' });
    assert.equal(twillOf(), twill, 'R → High: the same texture again (three uploads it again)');
    removePlayerFinish(paint);
    paint.dispose();
    ghost.dispose();
});

// ── carPaint.js: the halo row, the lacquer switch, the P7 film ────────────

/**
 * The vec4 rows of a `const vec4 NAME[n] = vec4[n](…)` table.
 *
 * @param {string} glsl
 * @param {string} name
 * @param {number} size
 * @returns {number[][]}
 */
function glslTable(glsl, name, size) {
    const match = new RegExp(`const vec4 ${name}\\[${size}\\] = vec4\\[${size}\\]\\((.*?)\\);`).exec(glsl);
    assert.ok(match, `${name}[${size}] is in the shader`);
    return [...match[1].matchAll(/vec4\(([^)]*)\)/g)].map((row) => row[1].split(',').map(Number));
}

const rowOf = (finish) => [finish.rough ?? 0.5, finish.clearcoat ?? 0, finish.cc_rough ?? 0.1, finish.metalness ?? 0];

check(`SLOTS 9: PADOK_FINISH[9] with ${hasHaloRegion ? 'the halo\'s lacquer row (finish_slot.halo)' : 'a default row 8 (this GLB has no halo region yet)'}; PADOK_HALO_WAS = prow's row; the tyres keep 8 zones`, () => {
    const fragment = before.basic.fragment;
    const rows = glslTable(fragment, 'PADOK_FINISH', 9);
    for (const [slot, id] of Object.entries(regions.ids)) {
        assert.deepEqual(rows[id], rowOf(regions.finish_slot[slot]), slot);
    }
    if (hasHaloRegion) {
        assert.equal(regions.ids.halo, 8);
        assert.deepEqual(rows[8], [0.35, 1, 0.1, 0], 'D2: rough 0.35, coat 1.0 at 0.10');
    }
    const was = /const vec4 PADOK_HALO_WAS = vec4\(([^)]*)\);/.exec(fragment);
    assert.ok(was, 'PADOK_HALO_WAS');
    assert.deepEqual(was[1].split(',').map(Number), rowOf(regions.finish_slot.prow));
    assert.ok(fragment.includes('uniform vec3 uSlot[9];') && fragment.includes('int padokSlot = int(clamp(padokId, 0.0, 8.0));'));
    assert.ok(fragment.includes('bool padokHaloWas = padokSlot == 8 && uHaloLacquer < 0.5;'));
    assert.ok(fragment.includes('if (abs(padokFlag - 4.0) < 0.5 && !padokHaloWas) {'), 'no satin on the halo while the lacquer is off');
    const tyre = patched(createCarMaterials(template).tyreFront).fragment;
    assert.equal(glslTable(tyre, 'PADOK_TYRE_FINISH', 8).length, 8);
    assert.equal(slotNames(padok).length, 9);
});

check('setHaloLacquer: uHaloLacquer on every paint (player and rival) and the ghost at roughness 0.45, metalness 0, fading into its boot / back to 0.35, 0.2, no fade; uniforms only (no program change)', () => {
    const player = createCarMaterials(template, { paletteKey: 'padok' });
    const rival = createCarMaterials(template, { paletteKey: 'lazur' });
    const ghost = makeHaloGhostMaterial(player.paint, 0.42);
    const ghostKey = ghost.customProgramCacheKey();
    const key = player.paint.customProgramCacheKey();
    const version = player.paint.version;
    const foot = carMaterialState(ghost).uGhostFoot;
    assert.equal(carMaterialState(player.paint).uniforms.uHaloLacquer.value, 0, 'off by default (D11)');
    assert.equal(ghost.roughness, 0.35);
    assert.equal(ghost.metalness, 0.2);
    assert.ok(foot.value < -1e3, 'off: no fade (the smoothstep is 1 everywhere)');
    setHaloLacquer([player.paint, rival.paint, ghost, player.tyreFront], true);
    assert.equal(carMaterialState(player.paint).uniforms.uHaloLacquer.value, 1);
    assert.equal(carMaterialState(rival.paint).uniforms.uHaloLacquer.value, 1);
    assert.equal(ghost.roughness, 0.45);
    assert.equal(ghost.metalness, 0, 'a rough dielectric: a dark band, never a silver blade');
    assert.equal(foot.value, 0.42, 'the fade starts at the shell\'s foot');
    assert.equal(player.paint.customProgramCacheKey(), key);
    assert.equal(ghost.customProgramCacheKey(), ghostKey);
    assert.equal(player.paint.version, version, 'no needsUpdate');
    setHaloLacquer([player.paint, rival.paint, ghost], false);
    assert.equal(carMaterialState(player.paint).uniforms.uHaloLacquer.value, 0);
    assert.equal(ghost.roughness, 0.35);
    assert.equal(ghost.metalness, 0.2);
    assert.ok(foot.value < -1e3);
    const ghostShader = patched(ghost, 'standard');
    assert.ok(ghostShader.vertex.includes('vGhostY = position.y;'), 'the ghost\'s height in the pillar\'s frame');
    assert.ok(ghostShader.fragment.includes('diffuseColor.a = mix(1.0, diffuseColor.a, smoothstep(uGhostFoot, uGhostFoot + 0.05, vGhostY));'), 'opaque at the boot, the ghost\'s alpha 5 cm up');
    assert.equal(makeHaloGhostMaterial(player.paint).customProgramCacheKey(), ghostKey, 'a ghost without a foot: the same program');
    for (const material of [...player.all, ...rival.all, ghost]) {
        material.dispose();
    }
});

check('P7 (paint-wet, uWetFilm): albedo × mix(0.95, 0.75, roughness), base roughness → 0.15 at 0.5·wet·up, the coat max(coat, wet·up) → 0.05; the pre-P7 film kept for uWetFilm 0; the tread × (1 − (0.3 + 0.05 film)·wet)', () => {
    const fragment = before.basic.fragment;
    const vertex = patched(createCarMaterials(template).paint).vertex;
    assert.ok(vertex.includes('vPadokUp = objectNormal.y;'), 'the posed body-frame normal (after the corner / aero turn)');
    assert.ok(fragment.includes('padokWetUp = uWet * smoothstep(0.2, 0.8, vPadokUp);'));
    assert.ok(fragment.includes('diffuseColor.rgb *= mix(1.0, mix(0.95, 0.75, roughnessFactor), uWet);'));
    assert.ok(fragment.includes('roughnessFactor = mix(roughnessFactor, 0.15, 0.5 * padokWetUp);'));
    assert.ok(fragment.includes('material.clearcoat *= max(padokCoat, padokWetUp);'), 'a scale: dirt and marbles still scale the film');
    assert.ok(fragment.includes('material.clearcoatRoughness = mix(material.clearcoatRoughness, min(material.clearcoatRoughness, 0.0525 + geometryRoughness), padokWetUp);'));
    assert.ok(fragment.includes('roughnessFactor = mix(roughnessFactor, 0.15, uWet * padokMatte);') && fragment.includes('diffuseColor.rgb *= 1.0 - 0.15 * uWet;'), 'the pre-P7 film');
    const set = createCarMaterials(template);
    const tyre = patched(set.tyreFront).fragment;
    assert.ok(tyre.includes('roughnessFactor *= 1.0 - (0.3 + 0.05 * uWetFilm) * uWet * padokRubber;'));
    setWetFilm(set.all, true);
    assert.equal(carMaterialState(set.paint).uWetFilm.value, 1);
    assert.equal(carMaterialState(set.tyreFront).uWetFilm.value, 1);
    assert.equal(carMaterialState(set.tyreRear).uWetFilm.value, 1);
    setWetFilm(set.all, false);
    assert.equal(carMaterialState(set.paint).uWetFilm.value, 0);
    for (const material of set.all) {
        material.dispose();
    }
});

check('the index-matched base: under the coat the base layer\'s specular colour and F90 × (1 − uHaloLacquer · coat), after the coat is scaled, only with a coat (phones untouched)', () => {
    const fragment = before.basic.fragment;
    const coat = fragment.indexOf('material.clearcoat *= max(padokCoat, padokWetUp);');
    const colour = fragment.indexOf('material.specularColor *= 1.0 - uHaloLacquer * material.clearcoat;');
    const f90 = fragment.indexOf('material.specularF90 *= 1.0 - uHaloLacquer * material.clearcoat;');
    assert.ok(coat >= 0 && colour > coat && f90 > colour, 'after the coat\'s scale');
    const block = fragment.slice(fragment.lastIndexOf('#ifdef USE_CLEARCOAT', coat), fragment.indexOf('#endif', f90));
    assert.ok(block.includes('material.specularF90'), 'inside #ifdef USE_CLEARCOAT: phones (no coat) are untouched');
    const dirt = fragment.indexOf('material.clearcoat *= 0.5; // dirt stand-in');
    assert.ok(dirt < 0 || dirt < coat, 'dirt and marbles scale the coat first (a later patch\'s code runs first): the index match reads the coat that is there');
});

check('tier R decodes region 8 as the halo\'s palette colour (prow\'s) and never as satin', () => {
    const satin = padok.finishFlags.satin / 4;
    const out = [0, 0, 0];
    const prow = new THREE.Color(regions.palettes.padok.prow);
    decodePaintAlbedo(padok, 'padok', satin, 0, 8 / 8, out);
    const expected = hasHaloRegion ? new THREE.Color(regions.palettes.padok.halo) : null;
    if (expected) {
        assert.ok(Math.abs(out[0] - expected.r) < 1e-9 && Math.abs(out[2] - expected.b) < 1e-9, 'halo colour, no satinMul');
        for (const key of [regions.padok ?? 'padok', ...regions.rivals]) {
            assert.equal(regions.palettes[key].halo.toUpperCase(), regions.palettes[key].prow.toUpperCase(), `${key}: halo = prow (D2: no hue change)`);
        }
    } else {
        decodePaintAlbedo(padok, 'padok', 0, 0, 1 / 8, out);
        assert.ok(Math.abs(out[0] - prow.r) < 1e-9, 'the shipped halo is prow');
    }
});

for (const material of [desktopBasic, desktopFull, phonePaint]) {
    material.dispose();
}

// ── GPU ──────────────────────────────────────────────────────────────────

const BASELINE_AT = process.argv.indexOf('--baseline');
const BASELINE = BASELINE_AT >= 0 ? resolve(process.argv[BASELINE_AT + 1]) : null;
if (BASELINE !== null) {
    assert.ok(existsSync(resolve(BASELINE, 'carPaint.js')), `--baseline ${BASELINE}: no carPaint.js there`);
}

/**
 * The template's geometries as one binary payload plus a JSON header.
 *
 * @returns {Map<string, [string, string|Buffer]>}
 */
function payload() {
    const parts = [];
    let offset = 0;
    const add = (array) => {
        const pad = (4 - (offset % 4)) % 4;
        if (pad) {
            parts.push(Buffer.alloc(pad));
            offset += pad;
        }
        const at = offset;
        parts.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
        offset += array.byteLength;
        return at;
    };
    const entry = (geometry) => ({
        attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, attribute]) => [name, {
            offset: add(attribute.array),
            type: attribute.array.constructor.name,
            count: attribute.count,
            itemSize: attribute.itemSize,
            normalized: attribute.normalized,
        }])),
        index: geometry.index ? { offset: add(geometry.index.array), type: geometry.index.array.constructor.name, count: geometry.index.count } : null,
        userData: { padokNode: geometry.userData.padokNode, padokKind: geometry.userData.padokKind },
    });
    const map = (record) => Object.fromEntries(Object.entries(record).map(([key, geometry]) => [key, entry(geometry)]));
    const header = {
        padok,
        geometries: {
            lod0: map(template.geometries.lod0),
            lod1: map(template.geometries.lod1),
            lod2: map(template.geometries.lod2),
            tyres: { lod0: map(template.geometries.tyres.lod0), lod1: map(template.geometries.tyres.lod1) },
            proxy: entry(template.geometries.proxy),
        },
        wheels: template.wheels,
        axles: template.axles,
        tyreWidth: template.tyreWidth,
        bounds: [template.bounds.min.toArray(), template.bounds.max.toArray()],
        lightCentroids: [...template.lightCentroids],
        numberIslandSlots: template.numberIslandSlots,
        uvTransform: template.uvTransform,
    };
    return new Map([
        ['/finish-payload.json', ['application/json', JSON.stringify(header)]],
        ['/finish-payload.bin', ['application/octet-stream', Buffer.concat(parts)]],
    ]);
}

const GPU_MODULE = `
import * as THREE from 'three';
const HALO_REGION = ${JSON.stringify(hasHaloRegion)};
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { record, finish, fail, attach } from '/padok-harness.js';
const SHOTS = ${JSON.stringify(Boolean(process.env.PADOK_FINISH_SHOTS))};
import * as Car from '/game/car.js';
import * as Paint from '/game/carPaint.js';
import * as Finish from '/game/carFinish.js';
import { applyTread } from '/game/carTyres.js';
import { createCarEffects } from '/game/carEffects.js';
import { createCarLightUniforms, installCarLightPatch } from '/game/carLightPatch.js';
import { createWearPatches } from '/game/carWearPatches.js';
${BASELINE !== null ? "import * as Baseline from '/baseline/carPaint.js';" : 'const Baseline = null;'}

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

try {
    const header = fetchSync('/finish-payload.json', false);
    const blob = fetchSync('/finish-payload.bin', true);
    const TYPES = { Float32Array, Uint8Array, Uint16Array, Uint32Array, Int16Array, Int8Array };
    const geometryOf = (entry) => {
        const geometry = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(entry.attributes)) {
            // A private copy: the D11 check rewrites the halo's vertex data.
            const array = new TYPES[a.type](blob, a.offset, a.count * a.itemSize).slice();
            geometry.setAttribute(name, new THREE.BufferAttribute(array, a.itemSize, a.normalized));
        }
        if (entry.index) geometry.setIndex(new THREE.BufferAttribute(new TYPES[entry.index.type](blob, entry.index.offset, entry.index.count), 1));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        geometry.userData = { ...entry.userData, shared: true };
        return geometry;
    };
    const mapOf = (entries) => Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, geometryOf(entry)]));
    const template = {
        contract: 1,
        padok: header.padok,
        geometries: {
            lod0: mapOf(header.geometries.lod0),
            lod1: mapOf(header.geometries.lod1),
            lod2: mapOf(header.geometries.lod2),
            tyres: { lod0: mapOf(header.geometries.tyres.lod0), lod1: mapOf(header.geometries.tyres.lod1) },
            proxy: geometryOf(header.geometries.proxy),
        },
        wheels: header.wheels,
        axles: header.axles,
        tyreWidth: header.tyreWidth,
        bounds: new THREE.Box3(new THREE.Vector3(...header.bounds[0]), new THREE.Vector3(...header.bounds[1])),
        lightCentroids: new Map(header.lightCentroids),
        numberIslandSlots: Object.freeze(header.numberIslandSlots),
        atlas: null,
        uvTransform: header.uvTransform,
        rescueColours: new Map(),
    };
    const padok = template.padok;

    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const gl = renderer.getContext();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(4, 8, 3);
    function stage() {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x000000);
        scene.environment = env;
        scene.add(sun.clone(), new THREE.AmbientLight(0xffffff, 0.15));
        return scene;
    }
    const finishUniforms = Finish.createFinishUniforms();
    Finish.fitWingBox(template, finishUniforms);
    const carLight = createCarLightUniforms();

    /** The player as Game builds it, plus the finish (detail 'basic' | 'full'). */
    function player(lowPower, detail) {
        const rig = Car.buildCar();
        Car.attachCarTemplate(rig, template, { lowPower, environment: env });
        createCarEffects(rig, { lowPower });
        createWearPatches(rig, { lowPower });
        for (const material of [...rig.paintMaterials, ...rig.wheelMaterials]) {
            installCarLightPatch(material, carLight, { lowPower, halo: true });
        }
        if (detail) {
            for (const material of rig.paintMaterials) {
                Finish.installPlayerFinish(material, finishUniforms, { detail, lowPower });
            }
            if (rig.haloGhost) {
                rig.haloGhost.visible = true;
                Finish.finishGhostPillar(rig.haloGhost.material, finishUniforms);
            }
            if (!lowPower) rig.wheelMaterials.forEach((material) => applyTread(material, finishUniforms));
        }
        rig.root.updateMatrixWorld(true);
        return rig;
    }
    function frame(rig, camera) {
        camera.updateMatrixWorld(true);
        rig.root.updateMatrixWorld(true);
        const snap = {
            sunDir: sun.position.clone().normalize(), sunColor: new THREE.Color(1, 1, 1), hemiSky: new THREE.Color(0.3, 0.35, 0.4),
            envIntensity: 0.5, backgroundIntensity: 1, horizonColor: new THREE.Color(0.6, 0.6, 0.62), zenithColor: new THREE.Color(0.3, 0.4, 0.6), night: false,
        };
        Finish.updateFinish(finishUniforms, { snapshot: snap, asphalt: null, tier: 'H', wet: 0, cockpitTunnel: 0, tunnelLit: false,
            bodyWorld: rig.body.matrixWorld, cameraWorld: camera.matrixWorld, sunIntensity: 3, cloudK: 1 });
    }
    function shot(scene, camera, size, name = null) {
        renderer.setSize(size, size, false);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (name && SHOTS) attach(size + ':' + name, pixels);
        return pixels;
    }
    function diff(a, b) {
        let n = 0;
        let worst = 0;
        for (let i = 0; i < a.length; i++) {
            const d = Math.abs(a[i] - b[i]);
            if (d > 0) n++;
            worst = Math.max(worst, d);
        }
        return { n, worst };
    }
    const fragmentOf = (program) => {
        const shader = gl.getAttachedShaders(program.program).find((candidate) => gl.getShaderParameter(candidate, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER);
        return gl.getShaderSource(shader) ?? '';
    };
    const samplerCount = (program) => {
        let n = 0;
        const count = gl.getProgramParameter(program.program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < count; i++) {
            const info = gl.getActiveUniform(program.program, i);
            if ([gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_3D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_SHADOW].includes(info.type)) n += info.size;
        }
        return n;
    };

    // 1. Every program compiles and links: player desktop basic / full, phone, the ghost, a rival.
    {
        const scene = stage();
        const rigs = [player(false, 'basic'), player(false, 'full'), player(true, 'basic'),
            Car.buildOpponentRigFromTemplate(template, 'lazur', { environment: env, code: 'ЛАЗ' })];
        rigs[3].wheelMaterials.forEach((material) => applyTread(material, finishUniforms));
        rigs.forEach((rig, i) => { rig.root.position.set(i * 3, 0, 0); scene.add(rig.root); });
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
        camera.position.set(4.5, 5, 12);
        camera.lookAt(4.5, 0.4, 0);
        frame(rigs[0], camera);
        const known = new Set(renderer.info.programs);
        renderer.compile(scene, camera);
        const pixels = shot(scene, camera, 128);
        const programs = renderer.info.programs.filter((program) => !known.has(program));
        const broken = programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
        record('every finish program compiles and links (player desktop basic and full, phone, ghost, rival)', broken.length === 0 && programs.length > 0,
            broken.map((p) => p.name + ': ' + (p.diagnostics.fragmentShader.log || p.diagnostics.vertexShader.log || p.diagnostics.programLog)).join(' | ') || programs.length + ' programs');
        const paints = programs.filter((program) => program.name === 'car-paint');
        const finished = paints.filter((program) => fragmentOf(program).includes('vFinishEnv'));
        const full = finished.filter((program) => fragmentOf(program).includes('#define PADOK_FINISH_FULL'));
        record('car-paint: one program per variant (desktop basic, desktop full, phone with the finish; the rival without)', paints.length === 4 && finished.length === 3 && full.length === 1, paints.length + ' paint, ' + finished.length + ' finished, ' + full.length + ' full');
        const tyres = programs.filter((program) => program.name === 'car-wheel');
        const treaded = tyres.filter((program) => fragmentOf(program).includes('treadLine('));
        record('car-wheel: the tread in the three desktop programs (player front, player rear, rival), not in the phone\\'s two', tyres.length === 5 && treaded.length === 3, treaded.length + ' of ' + tyres.length);
        const samplers = paints.map(samplerCount);
        record('≤ 14 samplers per paint program (M19)', samplers.every((n) => n <= 14), samplers.join(', '));
        let lit = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 30) lit++;
        record('the cars draw, no GL error', lit > 400 && gl.getError() === gl.NO_ERROR, String(lit));
        for (const rig of rigs) { scene.remove(rig.root); rig.dispose?.(); }
    }

    // 1b. W7's tread on the rear wheels, seen from behind: the grooves show in the wet only, and wheels turned by
    //     any angle draw the still wheels' picture (as closely as the same wheels do without the tread).
    {
        const camera = new THREE.PerspectiveCamera(16, 1, 0.1, 50);
        camera.position.set(0, 2.4, -7);
        camera.lookAt(0, 0.3, -1.66);
        const seen = (treaded) => {
            const rig = player(false, null);
            for (const material of rig.wheelMaterials) {
                // carFinish's rubber (3.4 %): the livery's 1 % is too dark to show anything here.
                Paint.carMaterialState(material).uniforms.uZone.value.fill(0.0343, 0, 3);
                if (treaded) applyTread(material, { uTyreShade: { value: 0 }, uEnvScale: { value: 1 } });
            }
            const scene = stage();
            scene.add(rig.root);
            const draw = (wet, turn) => {
                rig.setWet(wet);
                for (const spin of rig.allWheels) spin.rotation.x = turn;
                frame(rig, camera);
                return shot(scene, camera, 256);
            };
            const still = draw(1, 0);
            let moved = 0;
            for (const turn of [0.02, 0.05, 1.3, 2.9]) {
                const turned = draw(1, turn);
                for (let i = 0; i < still.length; i += 4) if (Math.abs(turned[i + 1] - still[i + 1]) > 6) moved++;
            }
            const dry = draw(0, 0);
            scene.remove(rig.root);
            rig.dispose?.();
            return { still, dry, moved };
        };
        const plain = seen(false);
        const treaded = seen(true);
        const wet = diff(plain.still, treaded.still);
        record('W7 tread: the grooves darken the wet tyre by far more than the dry one\\'s lines do', wet.n > 300 && wet.worst > 1.5 * diff(plain.dry, treaded.dry).worst, 'wet: ' + wet.n + ' bytes, worst ' + wet.worst + '; dry: worst ' + diff(plain.dry, treaded.dry).worst);
        record('W7 tread: turned wheels draw what still ones draw', treaded.moved <= plain.moved + 40, 'pixels that move by more than 6 of 255 over four angles: ' + treaded.moved + ', without the tread ' + plain.moved);

        // The shade's own light: with no light on the car at all, rubber alone shows, grey, and as bright as the uniform says.
        const rig = player(false, null);
        const shade = { value: 0 };
        const tunnel = { value: 1 };
        for (const material of rig.wheelMaterials) {
            Paint.carMaterialState(material).uniforms.uZone.value.fill(0.0343, 0, 3);
            applyTread(material, { uTyreShade: shade, uEnvScale: tunnel });
        }
        const dark = new THREE.Scene();
        dark.background = new THREE.Color(0x000000);
        dark.add(rig.root);
        for (const material of [...rig.paintMaterials, ...rig.wheelMaterials]) material.envMapIntensity = 0;
        frame(rig, camera);
        const without = shot(dark, camera, 256);
        shade.value = 4;
        const lit = shot(dark, camera, 256);
        let shown = 0;
        let coloured = 0;
        let brightest = 0;
        for (let i = 0; i < lit.length; i += 4) {
            if (lit[i + 1] <= without[i + 1] + 4) continue;
            shown++;
            brightest = Math.max(brightest, lit[i + 1]);
            if (Math.abs(lit[i] - lit[i + 1]) > 6 || Math.abs(lit[i + 2] - lit[i + 1]) > 6) coloured++;
        }
        // 4 x 0.0343 x the brightest line (at most 1.22), as sRGB: 104 to 114 of 255.
        record('W7 shade: rubber out of every light keeps a grey light of its own', shown > 300 && coloured < 0.02 * shown && brightest > 95 && brightest < 122, shown + ' pixels, brightest ' + brightest + ', coloured ' + coloured);
        tunnel.value = 0.28;
        const bore = shot(dark, camera, 256);
        let deepest = 0;
        for (let i = 0; i < bore.length; i += 4) if (lit[i + 1] > without[i + 1] + 4) deepest = Math.max(deepest, bore[i + 1]);
        // 0.28 of that light, as sRGB: 55 to 61 of 255.
        record('W7 tunnel: the factor dims the whole tyre, its own light with it', deepest > 48 && deepest < 72, 'brightest ' + deepest);
        rig.dispose?.();
    }

    // 2. D11: the halo's region 8 with the flag off (no finish, lacquer off) is the halo as prow (flag 0), byte
    //    for byte; with the flag on (finish + lacquer) only halo pixels change. Only on a GLB with the halo
    //    region: an older GLB's palettes carry no halo colour, so its region 8 is not prow's (and never drawn).
    if (HALO_REGION) {
        const rig = player(false, null);
        const scene = stage();
        scene.add(rig.root);
        const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 50);
        camera.position.set(0.9, 1.3, 1.4);
        camera.lookAt(0, 0.7, 0.2);
        frame(rig, camera);
        const paint = rig.paintMaterials[0];
        const prow = padok.regions.ids.prow;
        const halos = [template.geometries.lod0.halo, template.geometries.lod0.halo_pillar];
        const ids = halos.map((geometry) => geometry.getAttribute('aPadok'));
        const original = ids.map((attribute) => attribute.array.slice());
        // The down faces as whole triangles: a flag interpolated across a triangle would decode as another flag.
        const satin = Math.round(padok.finishFlags.satin / 4 * 255);
        const downOf = halos.map((geometry) => {
            const normal = geometry.getAttribute('normal');
            const index = geometry.index;
            const down = new Uint8Array(normal.count);
            for (let v = 0; v < normal.count; v++) down[v] = normal.getY(v) < -0.3 ? 1 : 0;
            // Until every triangle is all satin or none (shared vertices).
            for (let changed = true; changed;) {
                changed = false;
                for (let i = 0; i < index.count; i += 3) {
                    const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
                    const marked = corners.filter((v) => down[v]).length;
                    if (marked > 0 && marked < 3) {
                        for (const v of corners) down[v] = 0;
                        changed = true;
                    }
                }
            }
            return down;
        });
        const ownSatin = original.some((array) => array.some((value, i) => i % 4 === 1 && value === satin));
        // lacquerData: region 8 with satin down faces (the GLB's own when it has them); else prow with flag 0.
        const setHalo = (lacquerData) => {
            halos.forEach((geometry, k) => {
                const data = ids[k];
                for (let v = 0; v < data.count; v++) {
                    const region = Math.round(original[k][v * 4 + 3] / 255 * 8);
                    if (region !== prow && region !== 8) continue;
                    const flag = original[k][v * 4 + 1];
                    data.array[v * 4 + 3] = Math.round((lacquerData ? 8 : prow) / 8 * 255);
                    data.array[v * 4 + 1] = lacquerData
                        ? (ownSatin ? flag : downOf[k][v] ? satin : flag)
                        : (flag === satin ? 0 : flag);
                }
                data.needsUpdate = true;
            });
        };
        setHalo(false);
        const asProw = shot(scene, camera, 160);
        setHalo(true);
        Paint.setHaloLacquer([paint], false);
        const off = shot(scene, camera, 160);
        const same = diff(asProw, off);
        record('D11: flag off, region 8 with satin-flagged down faces draws byte-identical to the halo as prow', same.n === 0, same.n + ' bytes differ, worst ' + same.worst);
        // The flag on: the finish and the lacquer switch on the player's paint (which index-matches every
        // coated panel's base too), the halo as prow (the finish's own look) vs region 8 lacquered.
        Finish.installPlayerFinish(paint, finishUniforms, { detail: 'basic' });
        Paint.setHaloLacquer([paint], true);
        setHalo(false);
        const asProwOn = shot(scene, camera, 160);
        setHalo(true);
        const on = shot(scene, camera, 160);
        Paint.setHaloLacquer([paint], false);
        const changed = diff(asProwOn, on);
        record('flag on: the halo changes (its own finish row, the tub below it)', changed.n > 30, changed.n + ' bytes differ, worst ' + changed.worst);
        // Only halo pixels may change: draw the halo alone as a mask.
        const maskScene = new THREE.Scene();
        maskScene.background = new THREE.Color(0x000000);
        const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const occluder = new THREE.MeshBasicMaterial({ color: 0x000000 });
        rig.root.traverse((object) => {
            if (!object.isMesh || !object.visible) return;
            const copy = new THREE.Mesh(object.geometry, halos.includes(object.geometry) ? white : occluder);
            copy.matrixAutoUpdate = false;
            copy.matrix.copy(object.matrixWorld);
            maskScene.add(copy);
        });
        const mask = shot(maskScene, camera, 160);
        let outside = 0;
        for (let i = 0; i < on.length; i += 4) {
            if (mask[i] > 0) continue;
            if (on[i] !== asProwOn[i] || on[i + 1] !== asProwOn[i + 1] || on[i + 2] !== asProwOn[i + 2]) outside++;
        }
        record('flag on: region 8 changes no pixel outside the halo', outside === 0, outside + ' pixels');
        halos.forEach((geometry, k) => { ids[k].array.set(original[k]); ids[k].needsUpdate = true; });
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 2a. The index-matched base (step 6): a sky-facing red panel seen from a chase-like eye keeps its red with
    // the lacquer switch on (the base layer's grey sky sheen under the coat leaves): more chroma, fewer pastel
    // pixels (the panel's metric: S < 0.55 and V > 0.55 among the red ones).
    {
        const rig = player(false, null);
        const scene = stage();
        scene.add(rig.root);
        const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
        camera.position.set(0.4, 3.6, -9);
        camera.lookAt(0, 0.6, 0.4);
        const red = (pixels) => {
            let n = 0;
            let sum = 0;
            let pastel = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                const r = pixels[i] / 255;
                const g = pixels[i + 1] / 255;
                const b = pixels[i + 2] / 255;
                const v = Math.max(r, g, b);
                const sat = v > 0 ? (v - Math.min(r, g, b)) / v : 0;
                if (r === v && r > 50 / 255 && sat > 0.15 && Math.abs(g - b) < 0.35 * (r - Math.min(g, b))) {
                    n++;
                    sum += sat;
                    pastel += sat < 0.55 && v > 0.55 ? 1 : 0;
                }
            }
            return { n, s: n ? sum / n : 0, pastel: n ? pastel / n : 0 };
        };
        Paint.setHaloLacquer(rig.paintMaterials, false);
        const plain = shot(scene, camera, 192, 'index-match-off');
        Paint.setHaloLacquer(rig.paintMaterials, true);
        const matched = shot(scene, camera, 192, 'index-match-on');
        Paint.setHaloLacquer(rig.paintMaterials, false);
        const a = red(plain);
        const b = red(matched);
        let brighter = 0;
        for (let i = 0; i < plain.length; i += 4) {
            if (matched[i] + matched[i + 1] + matched[i + 2] > plain[i] + plain[i + 1] + plain[i + 2] + 6) brighter++;
        }
        // A few pixels may brighten a little: the diffuse takes back the energy the base specular no longer reflects.
        record('the index-matched base: a sky-facing red panel keeps its red (mean S up, fewer pastel pixels), at most 2% of it brighter',
            a.n > 200 && b.s > a.s + 0.02 && b.pastel <= a.pastel && brighter <= 0.02 * a.n,
            'S ' + a.s.toFixed(3) + ' → ' + b.s.toFixed(3) + ', pastel ' + (a.pastel * 100).toFixed(1) + '% → ' + (b.pastel * 100).toFixed(1) + '% of ' + a.n + ' red pixels, ' + brighter + ' brighter');
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 2b. The tub (region 8): from the driver's eye the halo's underside reflects the tub, not the road (P2: full).
    if (HALO_REGION) {
        const rig = player(false, 'full');
        const scene = stage();
        scene.add(rig.root);
        rig.root.traverse((object) => { if (object.isMesh && !rig.paintMaterials.includes(object.material)) object.visible = false; });
        const camera = new THREE.PerspectiveCamera(90, 1, 0.02, 50);
        const eye = padok.eye.design;
        camera.position.set(eye[0] + 0.12, eye[1], eye[2]);
        camera.lookAt(eye[0] + 0.05, eye[1] + 0.12, eye[2] + 0.3);
        frame(rig, camera);
        const tub = finishUniforms.uTubRadiance.value;
        const savedTub = tub.clone();
        tub.setRGB(0, 0, 0);
        const dark = shot(scene, camera, 160);
        tub.setRGB(0, 3, 0);
        const green = shot(scene, camera, 160);
        tub.copy(savedTub);
        const maskScene = new THREE.Scene();
        maskScene.background = new THREE.Color(0x000000);
        const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const occluder = new THREE.MeshBasicMaterial({ color: 0x000000 });
        const halos = [template.geometries.lod0.halo, template.geometries.lod0.halo_pillar];
        rig.root.traverse((object) => {
            if (!object.isMesh || !object.visible) return;
            const copy = new THREE.Mesh(object.geometry, halos.includes(object.geometry) ? white : occluder);
            copy.matrixAutoUpdate = false;
            copy.matrix.copy(object.matrixWorld);
            maskScene.add(copy);
        });
        const mask = shot(maskScene, camera, 160);
        let inside = 0;
        let outside = 0;
        for (let i = 0; i < green.length; i += 4) {
            if (green[i + 1] <= dark[i + 1] + 2) continue;
            if (mask[i] > 0) inside++;
            else outside++;
        }
        record('P2: from the driver eye a green tub shows on the halo underside, and nowhere else', inside > 40 && outside === 0, inside + ' halo pixels, ' + outside + ' elsewhere');
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 3. P7: dry, the film switch changes nothing; wet, it changes the paint.
    {
        const rig = player(false, null);
        const scene = stage();
        scene.add(rig.root);
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
        camera.position.set(3.2, 2.6, 4.2);
        camera.lookAt(0, 0.4, 0);
        const materials = [...rig.paintMaterials, ...rig.wheelMaterials];
        const take = (wet, film) => { rig.setWet(wet); Paint.setWetFilm(materials, film); return shot(scene, camera, 128); };
        const dryOff = take(0, false);
        const dryOn = take(0, true);
        const wetOff = take(1, false);
        const wetOn = take(1, true);
        record('P7: dry, uWetFilm changes nothing', diff(dryOff, dryOn).n === 0, diff(dryOff, dryOn).n + ' bytes');
        record('P7: wet, the film changes the paint', diff(wetOff, wetOn).n > 200, diff(wetOff, wetOn).n + ' bytes');
        Paint.setWetFilm(materials, false);
        rig.setWet(0);
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 3b. --baseline: the paint and tyres with the switches off draw what the pre-package carPaint.js drew, dry and wet.
    if (Baseline) {
        const build = (module) => {
            const group = new THREE.Group();
            const paint = module.createPaintMaterial(template, { paletteKey: 'padok', environment: env });
            module.applyCornerPatch(paint);
            const front = module.createTyreMaterial(template, { paletteKey: 'padok', environment: env, axle: 'front' });
            const rear = module.createTyreMaterial(template, { paletteKey: 'padok', environment: env, axle: 'rear' });
            for (const geometry of Object.values(template.geometries.lod0)) {
                if (geometry.userData.padokKind === 'paint') group.add(new THREE.Mesh(geometry, paint));
            }
            for (const [key, geometry] of Object.entries(template.geometries.tyres.lod0)) {
                const mesh = new THREE.Mesh(geometry, template.wheels[key].axle === 'rear' ? rear : front);
                mesh.position.fromArray(template.wheels[key].hub);
                group.add(mesh);
            }
            return { group, materials: [paint, front, rear], module };
        };
        const scene = stage();
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
        camera.position.set(3.2, 2.6, 4.2);
        camera.lookAt(0, 0.4, 0);
        const take = (car, wet) => {
            scene.add(car.group);
            car.module.setCarWet(car.materials, wet);
            const pixels = shot(scene, camera, 160);
            scene.remove(car.group);
            return pixels;
        };
        const now = build(Paint);
        const then = build(Baseline);
        for (const wet of [0, 1]) {
            const d = diff(take(now, wet), take(then, wet));
            record('--baseline: switches off, ' + (wet ? 'wet' : 'dry') + ': every pixel as the pre-package carPaint.js drew it', d.n === 0, d.n + ' bytes differ, worst ' + d.worst);
        }
    }

    // 4. P2 (full): the tunnel scale, the road in the down-facing coat, the firefly clamp.
    {
        const rig = player(false, 'full');
        const scene = stage();
        scene.add(rig.root);
        const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
        camera.position.set(3.4, 0.55, 0.6);
        camera.lookAt(0, 0.35, 0.2);
        frame(rig, camera);
        const mean = (pixels) => { let s = 0; for (let i = 0; i < pixels.length; i += 4) s += pixels[i] + pixels[i + 1] + pixels[i + 2]; return s / (pixels.length / 4); };
        const open = shot(scene, camera, 128);
        finishUniforms.uEnvScale.value = 0.28;
        const tunnel = shot(scene, camera, 128);
        finishUniforms.uEnvScale.value = 1;
        record('P2: uEnvScale 0.28 darkens the paint (the open sky leaves it in a tunnel)', mean(tunnel) < mean(open) * 0.95, mean(open).toFixed(1) + ' → ' + mean(tunnel).toFixed(1));
        const ground = finishUniforms.uGroundRadiance.value;
        const saved = ground.slice();
        ground.set([0, 3, 0, 0, 0, 0]);
        finishUniforms.uWingRadiance.value.setRGB(0, 3, 0);
        const green = shot(scene, camera, 128);
        ground.set(saved);
        let greener = 0;
        for (let i = 0; i < green.length; i += 4) if (green[i + 1] > open[i + 1] + 12 && green[i + 1] > green[i]) greener++;
        record('P2: a green road shows in the coat that faces down (and nowhere else gains green)', greener > 40, greener + ' pixels');

        // The clamp: a sun at 1e4 into a HalfFloat target; the brightest paint pixel stays ≤ 48 (+ lens emission).
        const target = new THREE.WebGLRenderTarget(96, 96, { type: THREE.HalfFloatType });
        const brightSun = scene.children.find((object) => object.isDirectionalLight);
        const level = brightSun.intensity;
        brightSun.intensity = 1e4;
        // Paint only: the tyres, trim and helmet have no clamp.
        const hidden = [];
        rig.root.traverse((object) => {
            if (object.isMesh && object.visible && !rig.paintMaterials.includes(object.material)) {
                object.visible = false;
                hidden.push(object);
            }
        });
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const halves = new Uint16Array(96 * 96 * 4);
        renderer.readRenderTargetPixels(target, 0, 0, 96, 96, halves);
        renderer.setRenderTarget(null);
        brightSun.intensity = level;
        for (const object of hidden) object.visible = true;
        let peak = 0;
        for (let i = 0; i < halves.length; i += 4) peak = Math.max(peak, THREE.DataUtils.fromHalfFloat(halves[i]), THREE.DataUtils.fromHalfFloat(halves[i + 1]), THREE.DataUtils.fromHalfFloat(halves[i + 2]));
        record('P2: the firefly clamp holds a 10⁴ sun\\'s glint at ≤ 48 (linear, before tone mapping)', peak > 40 && peak <= 48.5, 'peak ' + peak.toFixed(1));
        target.dispose();
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 5. Full detail: the twill on the raw carbon close up (the floor's top beside the sidepod), faded far away.
    {
        const rig = player(false, 'full');
        const scene = stage();
        scene.add(rig.root);
        const body = template.geometries.lod0.body;
        const data = body.getAttribute('aPadok');
        const position = body.getAttribute('position');
        const index = body.index;
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        const n = new THREE.Vector3();
        let best = 0;
        const target = new THREE.Vector3();
        const normal = new THREE.Vector3();
        for (let i = 0; i < index.count; i += 3) {
            const v = index.getX(i);
            if (data.array[v * 4 + 3] !== 0 || data.array[v * 4 + 1] !== 0) continue;
            a.fromBufferAttribute(position, v);
            b.fromBufferAttribute(position, index.getX(i + 1));
            c.fromBufferAttribute(position, index.getX(i + 2));
            n.subVectors(b, a).cross(c.clone().sub(a));
            const area = n.length() / 2;
            n.normalize();
            if (n.y < 0.9 || Math.abs(a.z) > 0.6 || a.x < 0.2 || area <= best) continue;
            best = area;
            target.copy(a).add(b).add(c).divideScalar(3);
            normal.copy(n);
        }
        const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
        const spread = (pixels) => {
            let s = 0; let s2 = 0; let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                const l = pixels[i] + pixels[i + 1] + pixels[i + 2];
                s += l; s2 += l * l; count++;
            }
            return Math.sqrt(Math.max(s2 / count - (s / count) ** 2, 0));
        };
        const at = (distance, detail, name) => {
            for (const material of rig.paintMaterials) Finish.installPlayerFinish(material, finishUniforms, { detail });
            camera.position.copy(target).addScaledVector(normal, distance).add(new THREE.Vector3(0.02, 0, 0.03).multiplyScalar(distance));
            camera.lookAt(target);
            frame(rig, camera);
            return spread(shot(scene, camera, 128, name));
        };
        const closeFull = at(0.12, 'full', 'twill-close-full');
        const closeBasic = at(0.12, 'basic', 'twill-close-basic');
        const farFull = at(6, 'full', 'twill-far-full');
        const farBasic = at(6, 'basic', 'twill-far-basic');
        record('full: the twill shows on the raw carbon up close (luminance spread basic → full)', closeFull > closeBasic * 1.3 + 1, closeBasic.toFixed(2) + ' → ' + closeFull.toFixed(2) + ' (area ' + best.toFixed(4) + ' m², at ' + target.toArray().map((v) => v.toFixed(2)) + ')');
        record('full: far away the weave has faded (spread within 15 % of basic)', Math.abs(farFull - farBasic) <= 0.15 * farBasic + 0.5, farBasic.toFixed(2) + ' vs ' + farFull.toFixed(2));
        // In motion: the camera slides 0.3 px a frame along the surface. A filtered weave changes a pixel by
        // about 0.3 px of its own gradient (T ≈ 0.3·G, G = |∂x| + |∂y| per pixel, RGB summed); one that
        // aliases flips pixels by their whole contrast (T → G). Each record says what it measured.
        const motion = (distance, detail) => {
            for (const material of rig.paintMaterials) Finish.installPlayerFinish(material, finishUniforms, { detail });
            const pixelM = (2 * distance * Math.tan(THREE.MathUtils.degToRad(15))) / 128;
            let previous = null;
            let change = 0;
            let gradient = 0;
            for (let k = 0; k < 12; k++) {
                camera.position.copy(target).addScaledVector(normal, distance).add(new THREE.Vector3(k * 0.3 * pixelM, 0, 0));
                camera.lookAt(target.clone().add(new THREE.Vector3(k * 0.3 * pixelM, 0, 0)));
                frame(rig, camera);
                const pixels = shot(scene, camera, 128);
                if (previous) {
                    let sum = 0;
                    let grad = 0;
                    for (let y = 0; y < 127; y++) {
                        for (let x = 0; x < 127; x++) {
                            const i = (y * 128 + x) * 4;
                            for (let c = 0; c < 3; c++) {
                                sum += Math.abs(pixels[i + c] - previous[i + c]);
                                grad += Math.abs(previous[i + 4 + c] - previous[i + c]) + Math.abs(previous[i + 512 + c] - previous[i + c]);
                            }
                        }
                    }
                    change += sum / (127 * 127);
                    gradient += grad / (127 * 127);
                }
                previous = pixels;
            }
            return { change: change / 11, gradient: gradient / 11 };
        };
        const show = (m) => 'T ' + m.change.toFixed(2) + ', G ' + m.gradient.toFixed(2);
        // A 128 px, 30° frame at 0.34 d has the pixel footprint of a 1080 px, 75° frame at d.
        const near = { full: motion(0.34 * 0.2, 'full'), basic: motion(0.34 * 0.2, 'basic') };
        record('full: the weave is drawn while it moves at 0.2 m (its gradient well above the plain carbon: the twill is bound)', near.full.gradient > 2 * near.basic.gradient + 1, 'basic ' + show(near.basic) + ' | full ' + show(near.full));
        record('full: no speckle in motion at 0.2 m (1080p, 75°: frame-to-frame change ≤ 1.5 × a 0.3 px shift of its own gradient)', near.full.change <= 1.5 * 0.3 * near.full.gradient + 0.05,
            'T / (0.3 G) = ' + (near.full.change / Math.max(0.3 * near.full.gradient, 1e-6)).toFixed(2));
        const far = { full: motion(0.34 * 1, 'full'), basic: motion(0.34 * 1, 'basic') };
        record('full: no speckle in motion at 1 m (the weave has faded: frame-to-frame change within 2.5× that of the plain carbon + 1)', far.full.change <= 2.5 * far.basic.change + 1, 'basic ' + show(far.basic) + ' | full ' + show(far.full));
        record('no GL error', gl.getError() === gl.NO_ERROR);
        scene.remove(rig.root);
        rig.dispose?.();
    }

    // 6. The twill and Game.dispose (it finds textures through material slots and patch uniforms; the
    //    renderer holds an uploaded texture through one 'dispose' listener): after High → Medium the twill
    //    is still in that reach and lets go; High → R takes the finish off and releases it at once.
    {
        const listeners = (texture) => texture?._listeners?.dispose?.length ?? 0;
        const reach = (materials) => {
            const found = new Set();
            for (const material of materials) {
                for (const key in material) if (material[key]?.isTexture) found.add(material[key]);
                for (const patch of material.userData?.patches ?? []) {
                    for (const name in patch.uniforms ?? {}) if (patch.uniforms[name]?.value?.isTexture) found.add(patch.uniforms[name].value);
                }
            }
            return found;
        };
        const twillOf = (material) => material.userData.patches.find((patch) => patch.name === Finish.FINISH_PATCH)?.uniforms.tTwill.value ?? null;
        const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
        camera.position.set(3, 2, 4);
        camera.lookAt(0, 0.4, 0);
        const draw = (rig) => {
            const scene = stage();
            scene.add(rig.root);
            frame(rig, camera);
            shot(scene, camera, 64);
            scene.remove(rig.root);
        };

        const rig = player(false, 'full');
        draw(rig);
        const twill = twillOf(rig.paintMaterials[0]);
        const held = listeners(twill);
        for (const material of rig.paintMaterials) Finish.installPlayerFinish(material, finishUniforms, { detail: 'basic' });
        draw(rig);
        const reached = reach(rig.paintMaterials).has(twill);
        if (reached) twill.dispose();
        record('High → Medium → dispose: the twill is in the reach of Game.dispose and lets go of the renderer', twill !== null && held === 1 && reached && listeners(twill) === 0,
            'reached ' + reached + ', listeners ' + held + ' → ' + listeners(twill));
        rig.dispose?.();

        const second = player(false, 'full');
        draw(second);
        const heldAgain = listeners(twill);
        for (const material of second.paintMaterials) Finish.removePlayerFinish(material);
        record('High → R: taking the finish off releases the twill at once (an R session never reaches it again)', twillOf(second.paintMaterials[0]) === null && heldAgain === 1 && listeners(twill) === 0,
            'listeners ' + heldAgain + ' → ' + listeners(twill));
        record('no GL error after the release', gl.getError() === gl.NO_ERROR);
        second.dispose?.();
    }
    env.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpuMounts = BASELINE === null ? undefined : [
    ['/three/', resolve(fileURLToPath(new URL('../../node_modules/three', import.meta.url)))],
    ['/game/', resolve(fileURLToPath(new URL('../../resources/js/game', import.meta.url)))],
    ['/baseline/', BASELINE],
];
const gpu = await runGpuHarness({
    name: 'paint finish',
    module: GPU_MODULE,
    minChecks: 17,
    memory: payload(),
    ...(gpuMounts ? { mounts: gpuMounts } : {}),
    timeoutMs: 300_000,
});
checks += gpu.passed;
if (!hasHaloRegion && gpu.passed > 0) {
    console.log('paint finish: D11 and the tub skipped on the GPU (this GLB has no halo region: its palettes carry no halo colour).');
}
if (process.env.PADOK_FINISH_SHOTS) {
    // Evidence only (scratch): the shots as PNGs, top row first.
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { encodePng } = await import('./lib/gpu-harness.mjs');
    mkdirSync(process.env.PADOK_FINISH_SHOTS, { recursive: true });
    for (const [key, bytes] of Object.entries(gpu.attachments)) {
        const [size, name] = key.split(':');
        const side = Number(size);
        const flipped = Buffer.alloc(bytes.length);
        for (let y = 0; y < side; y++) {
            bytes.copy(flipped, (side - 1 - y) * side * 4, y * side * 4, (y + 1) * side * 4);
        }
        writeFileSync(`${process.env.PADOK_FINISH_SHOTS}/${name}.png`, encodePng(side, side, flipped));
    }
}

console.log(`\npaint finish: ${checks} checks passed.`);

/**
 * The allocation probe's frame: updateFinish on a moving body and camera.
 *
 * @param {'clean'|'weather'|'leak'} mode  weather: a weather step every call; leak: one small object per call (the control)
 * @returns {(i: number) => void}
 */
function probeFinishFrame(mode) {
    const body = new THREE.Object3D();
    const camera = new THREE.PerspectiveCamera();
    const snap = snapshot();
    // The Game adapter's per-frame path on a stand-in Game: stepPlayerFinish → updateFinish.
    const player = createCarMaterials(template, { paletteKey: 'padok' });
    const rival = createCarMaterials(template, { paletteKey: 'lazur' });
    const game = {
        lightingSnap: snap, renderTier: { tier: 'H' }, cockpitTunnel: 0, tunnelLit: false, camera, sun: { intensity: 3 }, cockpitLightRig: { cloudK: 1 },
        carRig: { body, paintMaterials: [player.paint], wheelMaterials: player.wheels, carMaterials: player, haloGhost: null, parts: { body: new THREE.Mesh(template.geometries.lod0.body) }, onboardView: { onboard: true } },
        carLinks: { mesh: { material: new THREE.MeshStandardMaterial() } },
        opponents: [{ rig: { paintMaterials: [rival.paint], wheelMaterials: rival.wheels, carMaterials: rival } }],
    };
    const session = finishSession(game);
    session.patched.push(player.paint);
    session.enabled = true;
    const sink = [];
    return (i) => {
        body.position.set(i * 0.01, 0.1, 0);
        body.rotation.y = i * 0.001;
        body.updateMatrixWorld(true);
        camera.position.set(i * 0.01 - 6, 2, 1);
        camera.updateMatrixWorld(true);
        game.cockpitTunnel = (i % 100) / 100;
        snap.wet = (i % 37) / 37;
        snap.overcast = snap.wet;
        snap.envIntensity = mode === 'weather' && i & 1 ? 0.22 : 0.5;
        game.cockpitLightRig.cloudK = 0.5 + (i % 13) / 26;
        stepPlayerFinish(game);
        if (mode === 'leak') {
            // Garbage at once: from a longer ring V8 may learn that they live long and allocate them in old space, unseen by the probe.
            sink[i & 1] = { i };
        }
    };
}
