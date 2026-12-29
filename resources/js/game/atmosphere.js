/**
 * Атмосферата на пистата: въздухът между камерата и хоризонта.
 *
 * Стълбът „Slow Roads": хоризонтът никога не е твърда линия. Далечният терен
 * се разтваря в цвета на НЕБЕТО ПРИ ХОРИЗОНТА (семплиран от показаното небе —
 * HDRI или процедурния куб, не ръчна константа), мъглата е по-гъста ниско и
 * по-топла към слънцето, слънцето е реален диск, който bloom-ът озарява, а
 * където няма HDRI (телефон, нощ, здрач) над сцената плуват облаци и луна.
 *
 * Модулът е чисто презентационен: чете circuit/look, никога sim state.
 *
 * ЕДИНСТВЕНИЯТ fog override в играта живее тук (installFogChunks). Никой
 * друг пакет не подменя fog_* chunk-овете; който иска обект без мъгла, слага
 * material.fog = false.
 *
 * Публично:
 *   installFogChunks()                    — глобален chunk override; изпълнява се при import
 *   FOG_UNIFORMS                          — споделените стойности на мъглата (виж коментара там)
 *   PRESETS, skyParamsFor(circuit)        — параметрите на Sky шейдъра по preset
 *   sunDirectionFor(circuit)              — единичен вектор КЪМ слънцето (формулата на Game.js)
 *   createAtmosphere({...})               — слънце/облаци/луна/мъгла/hemisphere за една игра
 *   EXPOSURE_MODELS, TUNNEL_AE, EYE_TUNNEL_ADAPTATION, integrateAdapt, VEIL_FOG_GAIN
 *                                         — tunnel exposure models (T5/P5) and the wet veil gain
 *   METERED_AE, WEATHER_WET, createLightingSnapshot
 *                                         — U2: the metered AE's constants, the rain look, the snapshot
 *   atmosphere.update / snapExposure / exposureSteady / setVeil
 *                                         — per frame, on a cut, the wheel LCD's exposure, the wet veil
 *   atmosphere.setWeather / lightingSnapshot / setMeteredEV / setTunnelLit / scaleGradeForTunnel / setCameraProfile /
 *   setFlickerSafe / cloudTransmittance   — U2 (ultra plan v2 §5.9); inert without visualsV2 where
 *                                           the brief says "flag"
 *   PHONE_SKY, atmosphere.setTerrainFill  — step 7 W1.7: the phone's drawn sky level by day and the
 *                                           phone terrain's sky fill (emissive)
 */

import * as THREE from 'three';
import { AE_MIN_EV, WET_EV, cameraFrame, createCameraFrame } from './cameraModel.js';
import { lookFor } from './circuits.js';
import { exposureKeyFor, tunnelDarknessFor, tunnelDarknessLitFor, wetKeyDropFor } from './exposureKeys.js';
import { nightFlood } from './nightFlood.js';
import { TUNNEL_LIGHT, cctToLinearSrgb } from './tunnelLight.js';

// ─── Мъгла: глобален override на fog chunk-овете ─────────────────────────────
//
// ЗАЩО глобален (ShaderChunk), а не applyPatch по материал: мъглата трябва да
// стигне до ВСЕКИ материал с fog:true — терен, дървета (InstancedMesh), OSM,
// клонираните материали на съперниците, Points на частиците, Sprite-ове —
// включително създадените от други пакети след нас. Подмяната на chunk-а е
// едно място, без обхождане на сцената, и three я резолвва при компилация.
//
// ЗАЩО uniform стойностите са ГОЛИ обекти {x,y,z}, а не Vector3/Color: при
// компилация three клонира uniforms-ите на ShaderLib за всеки материал
// (UniformsUtils.clone → cloneUniforms). Vector3/Color се клонират (.clone()),
// числата се копират по стойност — и промяна след това не стига до вече
// компилираните програми. Гол обект без .clone() обаче се копира ПО РЕФЕРЕНЦИЯ
// (cloneUniforms: `dst[u][p] = property`), а WebGLUniforms качва vec3/vec4 от
// всичко с поле .x (setValueV3f/V4f). Така ЕДИН обект захранва всички програми
// без hook по материал. Скаларите затова са опаковани във vec4.

const FOG_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogRay;
#endif
`;

const FOG_VERTEX = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	// Лъчът камера→връх в СВЕТОВНИ оси, от view-space позицията: viewMatrix е
	// твърдо движение, обратното на ротацията му е транспонираното. Не зависи
	// от modelMatrix/instanceMatrix/batchingMatrix — всеки вграден шейдър на
	// three има mvPosition в обхват при fog_vertex (спрайтове и точки също).
	vFogRay = transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif
`;

const FOG_PARS_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vFogRay;
	uniform vec3 uFogHorizon;
	uniform vec3 uFogZenith;
	uniform vec3 uFogSunDir;
	uniform vec3 uFogSunColor;
	// x: височинен спад (1/m), y: дял на височинната мъгла 0..1, z: плътност (мащаб на разстоянието), w: in-scatter към слънцето 0..1
	uniform vec4 uFogParams;
	// x: под на мъглата (световно y), y: скорост на прехода хоризонт→зенит по dir.y, z: свободно, w: 1 = атмосферата е задала хоризонта
	uniform vec4 uFogParams2;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;

const FOG_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	float fogDist = length( vFogRay );
	vec3 fogDir = vFogRay / max( fogDist, 1e-3 );
	// Експоненциална височинна мъгла (интегралът на Quilez): средна плътност
	// по лъча спрямо тази на височината на камерата. Ограничена отгоре, за да
	// не гърми, когато камерата слезе под пода (Спа: долината под Eau Rouge).
	float fogK = uFogParams.x * vFogRay.y;
	float fogInt = abs( fogK ) > 1e-3 ? ( 1.0 - exp( - fogK ) ) / fogK : 1.0 - 0.5 * fogK;
	float fogH = clamp( exp( - uFogParams.x * ( cameraPosition.y - uFogParams2.x ) ) * fogInt, 0.0, 2.0 );
	float fogEff = fogDist * uFogParams.z * mix( 1.0, fogH, uFogParams.y );
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * fogEff * fogEff );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, fogEff );
	#endif
	// Цветът е този на небето в посоката на лъча: хоризонтът ниско, зенитът
	// нагоре (короните на дърветата по билото се стапят в синьото, не в
	// сивото), плюс топло сияние към слънцето — широк лоб (^8) и ядро (^32).
	vec3 fogSky = mix( mix( fogColor, uFogHorizon, uFogParams2.w ), uFogZenith, clamp( fogDir.y * uFogParams2.y, 0.0, 1.0 ) );
	float fogSun = max( dot( fogDir, uFogSunDir ), 0.0 );
	fogSun *= fogSun;
	fogSun *= fogSun;
	fogSun *= fogSun;
	fogSky = mix( fogSky, uFogSunColor, uFogParams.w * ( 0.7 * fogSun + 0.3 * fogSun * fogSun * fogSun * fogSun ) );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogSky, fogFactor );
#endif
`;

/**
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} [w]
 * @returns {{x: number, y: number, z: number, w?: number}}
 */
function plainVec(x, y, z, w) {
    return w === undefined ? { x, y, z } : { x, y, z, w };
}

/**
 * Споделените стойности на мъглата. Стойностите по подразбиране възпроизвеждат
 * СТАНДАРТНАТА линейна мъгла на three (без височина, без слънце, fogColor),
 * докато createAtmosphere не ги презапише — сцена без атмосфера изглежда
 * както преди. Пиши в .value.x/.y/… — никога не подменяй самите обекти:
 * референциите вече седят във всяка компилирана програма.
 *
 * ShaderMaterial на друг пакет, който включва fog chunk-овете, ги получава
 * автоматично през UniformsUtils.merge([UniformsLib.fog, …]) (merge клонира по
 * същото правило) или ръчно: Object.assign(material.uniforms, FOG_UNIFORMS).
 */
export const FOG_UNIFORMS = Object.freeze({
    uFogHorizon: { value: plainVec(0.74, 0.8, 0.86) },
    uFogZenith: { value: plainVec(0.35, 0.5, 0.78) },
    uFogSunDir: { value: plainVec(0, 1, 0) },
    uFogSunColor: { value: plainVec(1, 0.92, 0.8) },
    uFogParams: { value: plainVec(0, 0, 1, 0) },
    uFogParams2: { value: plainVec(0, 3, 0, 0) },
});

let fogChunksInstalled = false;

/**
 * Подменя fog chunk-овете на three и регистрира uniforms-ите в UniformsLib.fog
 * И във всеки ShaderLib запис с мъгла (ShaderLib е събран от UniformsLib при
 * зареждането на three — късна добавка само в UniformsLib не би стигнала до
 * вградените материали). Идемпотентна; изпълнява се при import на модула,
 * т.е. преди първата компилация на какъвто и да е материал в играта.
 */
export function installFogChunks() {
    if (fogChunksInstalled || THREE.ShaderChunk.fog_fragment.includes('vFogRay')) {
        fogChunksInstalled = true;
        return;
    }
    THREE.ShaderChunk.fog_pars_vertex = FOG_PARS_VERTEX;
    THREE.ShaderChunk.fog_vertex = FOG_VERTEX;
    THREE.ShaderChunk.fog_pars_fragment = FOG_PARS_FRAGMENT;
    THREE.ShaderChunk.fog_fragment = FOG_FRAGMENT;

    Object.assign(THREE.UniformsLib.fog, FOG_UNIFORMS);
    for (const key of Object.keys(THREE.ShaderLib)) {
        const uniforms = THREE.ShaderLib[key]?.uniforms;
        if (uniforms?.fogColor) {
            Object.assign(uniforms, FOG_UNIFORMS);
        }
    }
    fogChunksInstalled = true;
}

installFogChunks();

// ─── Presets ──────────────────────────────────────────────────────────────────

/**
 * Светлинните preset-и. sky = uniforms на Sky (Preetham) за процедурния куб:
 * това е небето на телефона, на нощта и placeholder-ът преди HDRI-то, а от
 * него се семплира и хоризонтът на мъглата, така че overcast дава бледа,
 * млечна мъгла, а golden — топла. skyElevation: елевация на слънцето на
 * НЕБЕСНИЯ шейдър (null = тази на светлината); hdri: дали десктопът зарежда
 * снимано небе; hemisphere: сила на fill-а (overcast е по-силен: без пряко
 * слънце светлината идва отвсякъде); sunSprite: сила на слънчевия диск;
 * cloud*: облачните пелени за небе без HDRI; exposureScale омекотява
 * светлите части преди tone mapping-а, без да променя цветовия характер.
 */
export const PRESETS = Object.freeze({
    day: {
        sky: { turbidity: 6, rayleigh: 2.2, mieCoefficient: 0.005, mieDirectionalG: 0.8 },
        skyElevation: null,
        hdri: true,
        hemisphere: 0.3,
        sunSprite: 1,
        exposureScale: 0.84,
        cloudTint: 0xffffff,
        cloudOpacity: 0.55,
    },
    golden: {
        sky: { turbidity: 8, rayleigh: 2.6, mieCoefficient: 0.012, mieDirectionalG: 0.85 },
        skyElevation: null,
        hdri: true,
        hemisphere: 0.28,
        sunSprite: 1.05,
        exposureScale: 0.7,
        cloudTint: 0xfff0dc,
        cloudOpacity: 0.5,
    },
    overcast: {
        sky: { turbidity: 20, rayleigh: 0.8, mieCoefficient: 0.04, mieDirectionalG: 0.6 },
        skyElevation: null,
        hdri: true,
        hemisphere: 0.45,
        sunSprite: 0.25,
        exposureScale: 0.9,
        cloudTint: 0xe2e6ea,
        cloudOpacity: 0.7,
    },
    // Здрач: слънце на 5° над хоризонта, гъст Mie — оранжево небе, дълги
    // сенки. Няма HDRI (дневната снимка би го развалила). Авторът на пистата
    // сваля и atmosphere.sunElevation ниско, за да съвпаднат сенките.
    dusk: {
        sky: { turbidity: 10, rayleigh: 3, mieCoefficient: 0.02, mieDirectionalG: 0.9 },
        skyElevation: 5,
        hdri: false,
        hemisphere: 0.3,
        sunSprite: 1.1,
        exposureScale: 0.72,
        cloudTint: 0xffc9a0,
        cloudOpacity: 0.5,
    },
    // Нощ: небесното слънце на −12° дава тъмносиния здрач на Rayleigh модела;
    // directional-ът остава прожекторите. Без слънчев диск, с луна.
    night: {
        sky: { turbidity: 6, rayleigh: 2.2, mieCoefficient: 0.005, mieDirectionalG: 0.8 },
        skyElevation: -12,
        hdri: false,
        // Floodlit asphalt and grandstands bounce neutral light even under a
        // black sky. Keep this separate from sky/fog brightness so carbon and
        // tyre sidewalls retain shape without lifting the whole night image.
        hemisphere: 0.95,
        hemisphereSky: 0xc4c9d0,
        hemisphereGround: 0x898b8e,
        sunSprite: 0,
        exposureScale: 0.88,
        // Lit from below by the town and the masts: a shade over the blue black sky, not holes in it.
        cloudTint: 0x3a393c,
        cloudOpacity: 0.6,
    },
});

/**
 * Посока КЪМ слънцето от азимут/елевация — същата формула като Game.js, за
 * да сочат сянката, слънчевият диск и in-scatter-ът към една точка.
 *
 * @param {object} circuit
 * @returns {THREE.Vector3}
 */
export function sunDirectionFor(circuit) {
    const atmosphere = circuit.atmosphere;
    const phi = THREE.MathUtils.degToRad(90 - atmosphere.sunElevation);
    const theta = THREE.MathUtils.degToRad(atmosphere.sunAzimuth);

    return new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
}

/**
 * Параметрите на Sky шейдъра за пистата: Game.js ги слага върху
 * sky.material.uniforms преди рендера на куба. useHdri казва дали десктопът
 * изобщо да зарежда HDRI (нощ/здрач — не); lowPower го гейтва отделно.
 *
 * @param {object} circuit
 * @returns {{turbidity: number, rayleigh: number, mieCoefficient: number, mieDirectionalG: number, sunElevation: number, sunAzimuth: number, skySunDir: THREE.Vector3, useHdri: boolean, preset: string}}
 */
export function skyParamsFor(circuit) {
    const look = lookFor(circuit);
    const preset = PRESETS[look.preset] ?? PRESETS.day;
    const sunElevation = preset.skyElevation ?? circuit.atmosphere.sunElevation;
    const sunAzimuth = circuit.atmosphere.sunAzimuth;
    const skySunDir = new THREE.Vector3().setFromSphericalCoords(
        1,
        THREE.MathUtils.degToRad(90 - sunElevation),
        THREE.MathUtils.degToRad(sunAzimuth)
    );

    return {
        ...preset.sky,
        sunElevation,
        sunAzimuth,
        skySunDir,
        useHdri: preset.hdri,
        preset: look.preset,
    };
}

// ─── Tunnel exposure (Monaco) ─────────────────────────────────────────────────
//
// update() takes an exposure model every frame:
// - 'eye': today's slow crossfade to ×0.62 inside and a short ×1.12 after the
//   exit. Chase, and the pilot onboard view unless P5 is switched on.
// - 'camera' (CM T5): the broadcast onboard camera's auto-exposure. The game
//   lights the tunnel like the open road, so the scene's own drop of `step`
//   stops is put into toneMappingExposure; the AE compensation then opens
//   towards the adapted ×0.62 slowly and closes fast. A short black hole on
//   the way in, a short blow-out on the way out.
// - 'eye-adaptive' (CM P5): the same integrator with an eye's parameters. It
//   applies only while EYE_TUNNEL_ADAPTATION (or the createAtmosphere option)
//   is on and is 'eye' otherwise, so Game can pass it for pilot onboard now.
// - 'metered' (U2, ultra camera spec §2.3): the same integrator and gains as
//   'camera', with its target from the scene meter (setMeteredEV) instead of
//   the script: c* = clamp(s·(key − meterEV), cMin, cMax). Broadcast onboard,
//   TV and chase on M/H/U; Game selects it (the flag and the tier are Game's).
// Anything else is 'eye'. Switching models never jumps: an integrator model
// takes over from the exposure on screen, and 'eye' starts from it anyway.
// A cut is different: snapExposure() opens an integrator model's view already
// adapted, as a broadcast cut does, instead of replaying the transient.
//
// The tunnel input: the car's flag (inTunnel), or, when update() gets the
// camera's lap position (cameraProgress), whether the CAMERA is in the bore,
// so a TV post outside the portal no longer dims with the car.
//
// P0 (setTunnelLit, plan v2 D5): once the tunnel itself is dark, 'camera'
// drops its faked dip (the scene provides it) and recovers towards
// min(s·D, cMax); 'metered' needs nothing (it meters the dark scene); 'eye'
// adds a static compensation 2^(ΔD·inside) over the camera's position, the
// same ramp the lighting uses, so the pilot sees today's ×0.62 with no
// transient (living D10). ΔD is what P0 adds to today's tunnel, D_lit −
// D_today (both keyed per circuit and profile): today's tunnel is already
// D_today under the open road (the bore shades the sun), and the pilot looked
// at it through ×0.62. Compensating the whole D_lit lit the pilot's tunnel
// 2.6 EV brighter than today at Monaco (step 5 QA U6). On top of ΔD,
// tunnelLight's eyeExtraEV: what the metered keys miss (the near field the
// reference meter rejects; on a phone, a bore that is sunlit today).

/** The exposure models update() understands. */
export const EXPOSURE_MODELS = Object.freeze(['eye', 'camera', 'eye-adaptive', 'metered']);

/** P5 (owner's call, D10): off until A/B screenshots against 'eye' approve it. */
export const EYE_TUNNEL_ADAPTATION = false;

/**
 * Integrator parameters, in stops relative to the preset exposure.
 * step: the scene's black-hole step; open/close: the loop gain (1/s) while
 * the target lies above/below the compensation; openCap/closeCap: the
 * fastest the compensation may move (stops/s). Keyed by exposure model:
 * 'eye' has no entry (it is the legacy crossfade, not the integrator).
 */
export const TUNNEL_AE = Object.freeze({
    camera: Object.freeze({ step: 1.8, open: 2.5, close: 6, openCap: 2, closeCap: 5 }),
    eyeAdaptive: Object.freeze({ step: 1.5, open: 1.5, close: 10, openCap: 1, closeCap: 8 }),
});

/** Every model settles inside the tunnel at today's adapted ×0.62. */
const LOG2_TUNNEL_ADAPTED = Math.log2(0.62);

/** 1/s: the eased tunnel amount, the rate of Game's COCKPIT_TUNNEL_RATE. */
const TUNNEL_EASE_RATE = 10;

/**
 * Photosensitivity guard, s. After the eased tunnel input flips it holds for
 * this long before it may flip back. A real pass flips it twice, more than
 * 70 s apart; a flag chattering on the portal line (a car rocking on it, a
 * replay scrubbed across it) would otherwise pump the whole frame by stops
 * at the chatter rate. This allows at most 3 flips, so at most 1.5 flashes,
 * in any second (WCAG 2.3.1 wants fewer than 3). It must stay short (≤ 0.4 s)
 * so a real exit, or a seek back, still follows at once. snapExposure()
 * honours it too. 'eye' reads the raw flag, as it always has.
 *
 * This is the exposure's own safety net only: Game hands the same raw flag
 * to the cockpit light and to sound, so a debounce belongs at the flag's
 * source if the chatter is ever seen for real.
 */
const TUNNEL_FLAG_HOLD = 0.34;

/** CL F4: at veil 1 the fog is (1 + VEIL_FOG_GAIN)× the track's density. */
export const VEIL_FOG_GAIN = 4.5;

// Slots of the per-atmosphere AE state (a typed array: storing doubles into
// closure `let`s or plain fields may box them).
const AE_EASE = 0;
const AE_ADAPT = 1;
const AE_SCENE = 2;
const AE_TARGET = 3;
const AE_FLAG = 4;
const AE_HOLD = 5;
const AE_SLOTS = 6;

// Slots of the U2 exposure state (createAtmosphere's `mt`).
const MT_EYE = 0;
const MT_EYE_COMP = 1;
const MT_RING0 = 2;
const MT_RING1 = 3;
const MT_RING2 = 4;
const MT_COUNT = 5;
const MT_EMA = 6;
const MT_PENDING = 7;
const MT_PENDING_EV = 8;
const MT_MOVING = 9;
const MT_HELD = 10;
const MT_TARGET = 11;
const MT_TUNNEL = 12;
const MT_CMAX = 13;
const MT_TUNNEL_EASE = 14;
const MT_INSIDE01 = 15;
const MT_SINCE = 16;
const MT_SLOTS = 17;

// Slots of the fog and weather doubles (createAtmosphere's `wf`).
const WF_VEIL = 0;
const WF_FOG = 1;
const WF_WEATHER = 2;
const WF_SKY = 3;
const WF_CLOUD_T = 4;

/**
 * X27: the scripted AE target, stops over the preset exposure: the scene's
 * step less the adapted ×0.62, scaled by how far into the tunnel the camera
 * is. U-ATMOS adds a metered source beside this one; the integrator below
 * stays as it is.
 *
 * @param {number} tunnelEase  0..1
 * @param {{step: number}} params
 * @returns {number}
 */
function scriptedTarget(tunnelEase, params) {
    return (params.step + LOG2_TUNNEL_ADAPTED) * tunnelEase;
}

/**
 * One frame of the asymmetric AE integrator: an exponential approach at the
 * open or close gain, rate-capped, floored at the camera table's AE_MIN_EV.
 * The scripted target moves no faster than the eased tunnel amount, so the
 * caps and the floor stay idle today; they bound a metered target (U-ATMOS)
 * and are tested on this function directly.
 *
 * @param {number} adapt   Current compensation, stops
 * @param {number} target  stops
 * @param {number} dt      s
 * @param {{open: number, close: number, openCap: number, closeCap: number}} params
 * @returns {number} The new compensation
 */
export function integrateAdapt(adapt, target, dt, params) {
    const diff = target - adapt;
    const approach = diff * (1 - Math.exp(-(diff > 0 ? params.open : params.close) * dt));
    const capped = Math.min(params.openCap * dt, Math.max(-params.closeCap * dt, approach));

    return Math.max(AE_MIN_EV, adapt + capped);
}

/**
 * The metered AE (ultra camera spec §2.3, plan v2 O1; living T5's integrator
 * kept, M1). The meter's samples arrive late (U-POST's readback ring: 3 frames
 * and more, a band of the grid up to METER.bands·interval − 1 frames old) and
 * only on every METER.interval-th frame; they pass a median of the last
 * three, then an EMA of `ema` seconds weighted by the time since the previous
 * sample (not the frame's dt: a sample every 2nd frame would double the time
 * constant). The filter runs every frame in every model, so a model switch
 * takes over a current reading. The target c* = clamp(s·(key − meterEV),
 * cMin, cMax) with s `strengthTunnel` inside a tunnel and `strengthOpen` in the open; the
 * compensation holds while |c* − c| < `deadZone` and, once moving, runs until
 * it is within `deadZoneExit`. Samples under `minWeight` of the frame metered
 * are dropped (the view holds). Flicker-safe or reduced motion: the
 * integrator's gains and caps ×`flickerSafeRate`, cMax ×`flickerSafeRange`.
 */
export const METERED_AE = Object.freeze({
    ema: 0.08,
    strengthOpen: 0.5,
    strengthTunnel: 0.75,
    deadZone: 0.2,
    deadZoneExit: 0.05,
    minWeight: 0.05,
    flickerSafeRate: 0.5,
    flickerSafeRange: 0.75,
});

/** TUNNEL_AE.camera at the flicker-safe rates (plan v2 §5.11). */
const CAMERA_AE_SAFE = Object.freeze({
    step: TUNNEL_AE.camera.step,
    open: TUNNEL_AE.camera.open * METERED_AE.flickerSafeRate,
    close: TUNNEL_AE.camera.close * METERED_AE.flickerSafeRate,
    openCap: TUNNEL_AE.camera.openCap * METERED_AE.flickerSafeRate,
    closeCap: TUNNEL_AE.camera.closeCap * METERED_AE.flickerSafeRate,
});

/** atmosphere.js profile names → the exposure-key profiles (calibrate-exposure.mjs). */
const KEY_PROFILES = new Map([
    ['onboard-broadcast', 'onboard'],
    ['onboard-pilot', 'onboard'],
    ['tv', 'tv'],
    ['chase', 'chase'],
]);

/**
 * The rain look (plan v2 D6, realism-reference §6 Wet: 3–7 stops under the
 * sun, flat 6,500 K, no hard shadows), as the targets setWeather eases to
 * over `easeSeconds`. Scales apply to the dry preset's value; the exposure
 * moves to the overcast preset's scale and opens by `exposureEV` (the
 * cameraModel's wet stops, so the camera table and the picture agree).
 * snapshot: sunScale (Game's sun intensity), shadowStrength (its
 * shadow.intensity), colour temperature `cctK` for the residual direct light,
 * sunSpecular: the share of the sun's specular lobe a surface keeps (the
 * clouds turn the point sun into the whole deck: a near-mirror wet road
 * must not show a clipped sun streak; flat light, realism-reference §6).
 * Night keeps its floodlights: only the fog, the clouds and the moon change.
 */
export const WEATHER_WET = Object.freeze({
    easeSeconds: 2,
    sunScale: 0.2,
    shadowStrength: 0.25,
    sunSpecular: 0.05,
    cctK: 6500,
    sunSprite: 0.12,
    hemisphere: 0.45,
    envIntensity: 0.22,
    skyLevel: 0.45,
    fogDensity: 1.6,
    fogHueLoss: 0.7,
    sunScatter: 0.25,
    cloudShadow: 0.1,
    cloudOpacity: 0.88,
    cloudTint: 0x9aa2ab,
    exposureScale: 0.9,
    exposureEV: WET_EV,
    nightFogDensity: 1.4,
    deckShade: 0.8,
});

/**
 * The rain's grade (postfx GRADE keys): flat 6,500 K light has no golden
 * warmth, and a wet day reads desaturated and soft, like Spa's authored
 * overcast grade. weatherGrade() blends a circuit's grade towards it.
 */
export const WET_GRADE = Object.freeze({
    sat: 0.92,
    warm: Object.freeze([0.98, 1, 1.03]),
    lift: Object.freeze([0, 0.002, 0.005]),
    splitHigh: Object.freeze([0, 0, 0]),
    contrast: 0.97,
});

/**
 * A circuit's grade blended towards WET_GRADE by the eased rain (0..1), for
 * postfx setGrade. Keys the rain does not own (vignette, …) are kept; a key
 * the circuit leaves out stays out when dry. Not per frame: Game re-grades in
 * a few steps while the weather eases.
 *
 * @param {Record<string, number|number[]>} grade  postfx gradeFor(circuit)
 * @param {number} wet 0..1
 * @returns {Record<string, number|number[]>} A new object
 */
export function weatherGrade(grade, wet) {
    const w = Math.min(Math.max(Number(wet) || 0, 0), 1);
    const out = { ...grade };
    if (w === 0) {
        return out;
    }
    const defaults = { sat: 1, warm: [1, 1, 1], lift: [0, 0, 0], splitHigh: [0, 0, 0], contrast: 1 };
    for (const [key, target] of Object.entries(WET_GRADE)) {
        const from = grade[key] ?? defaults[key];
        out[key] = Array.isArray(target) ? target.map((value, i) => from[i] + (value - from[i]) * w) : from + (target - from) * w;
    }

    return out;
}

/** scene.environmentIntensity, as Game sets it (day, night). */
export const ENV_INTENSITY = Object.freeze({ day: 0.5, night: 0.25 });

/**
 * Phones by day (step 7 W1.7). They draw the procedural cube as the sky (no
 * HDRI) under a static exposure, and it read near-white: (194,228,248) at the
 * Red Bull Ring against the desktop photograph's (90,127,174). Their terrain
 * is Lambert, which three gives no IBL, and read at ~45 % of the desktop's
 * brightness on the same frame.
 * - skyLevel scales the drawn sky on lowPower by day: the background, the
 *   fog's colours and the cloud deck. The light the sky gives (the
 *   hemisphere fill, the terrain fill) keeps the sampled level. Not on the
 *   overcast preset (Spa, Shanghai), whose grey dome already reads under the
 *   desktop's, nor in the rain, which eases it back to 1.
 * - terrainFill calibrates the terrain's missing IBL, written as its
 *   emissive: the cosine-weighted sky (¼ the 2–7° band, ¾ the band above
 *   30°) × the environment intensity × the terrain's mean albedo × this.
 *   None at night: the floodlit track stays the brightest ground (C1.1).
 * Uniforms only: no tier compiles anything new.
 */
export const PHONE_SKY = Object.freeze({ skyLevel: 0.6, terrainFill: 1 });

/**
 * @typedef {object} LightingSnapshot
 * @property {THREE.Vector3} sunDir       Unit, towards the sun
 * @property {THREE.Color} sunColor       Linear, the direct light's hue (authored → 6,500 K in rain)
 * @property {number} sunScale            × the sun's authored intensity (1 dry, 0.2 in full rain)
 * @property {number} shadowStrength      The sun's shadow.intensity (1 dry, 0.25 in full rain)
 * @property {number} sunSpecular         × the sun's specular term on surfaces that read it (1 dry,
 *                                        0.05 in full rain; U-ROAD's road, the car paint)
 * @property {THREE.Color} hemiSky        Linear, × intensity
 * @property {THREE.Color} hemiGround     Linear, × intensity
 * @property {number} envIntensity        scene.environmentIntensity
 * @property {number} backgroundIntensity scene.backgroundIntensity (the rain's darker sky)
 * @property {THREE.Color} horizonColor
 * @property {THREE.Color} zenithColor
 * @property {THREE.Color} fogColor
 * @property {boolean} night
 * @property {number} cloudStrength       The cloud-shadow strength the surfaces should use
 * @property {string} preset
 * @property {number} overcast            0..1: the overcast preset, or the rain's eased amount
 * @property {number} wet                 0..1, eased
 */

/** @returns {LightingSnapshot} */
export function createLightingSnapshot() {
    // The number fields start non-integral, so V8 gives them a double
    // representation at once (a small integer first would migrate the
    // object's map on the first rainy frame); then the dry values.
    const out = {
        sunDir: new THREE.Vector3(0, 1, 0),
        sunColor: new THREE.Color(1, 1, 1),
        sunScale: 0.5,
        shadowStrength: 0.5,
        sunSpecular: 0.5,
        hemiSky: new THREE.Color(),
        hemiGround: new THREE.Color(),
        envIntensity: 0.5,
        backgroundIntensity: 0.5,
        horizonColor: new THREE.Color(),
        zenithColor: new THREE.Color(),
        fogColor: new THREE.Color(),
        night: false,
        cloudStrength: 0.5,
        preset: 'day',
        overcast: 0.5,
        wet: 0.5,
    };
    out.sunScale = 1;
    out.shadowStrength = 1;
    out.sunSpecular = 1;
    out.envIntensity = ENV_INTENSITY.day;
    out.backgroundIntensity = 1;
    out.cloudStrength = 0;
    out.overcast = 0;
    out.wet = 0;

    return out;
}

/**
 * The far-depth patch for the sun and moon sprites (camera spec §3.1 P1): the
 * disc draws at the far plane, so every ridge, stand or hill in front of it
 * hides it, not just those nearer than SUN_DISTANCE. Never on render tier R
 * (a new program key).
 *
 * @param {THREE.SpriteMaterial} material
 */
function farDepthSprite(material) {
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
            '#include <logdepthbuf_vertex>',
            'gl_Position.z = gl_Position.w * ( 1.0 - 1e-6 );\n#include <logdepthbuf_vertex>'
        );
    };
    material.customProgramCacheKey = () => 'padok-far-sprite';
}

// ─── Процедурни текстури ──────────────────────────────────────────────────────

const CLOUD_TEXTURE_SIZE = 256;
const CLOUD_TILE_METRES = 1000;
const CLOUD_SHEET_SIZE = 4000;
const CLOUD_LAYERS = [
    { height: 420, repeat: 4, driftScale: 1, uvBase: [0, 0] },
    { height: 480, repeat: 3, driftScale: 1.25, uvBase: [0.5, 0.37] },
];
const SUN_DISTANCE = 1500;
const MOON_DISTANCE = 1800;

/**
 * Детерминиран PRNG (mulberry32) — копие на този от Game.js; облаците са
 * едни и същи при всяко зареждане на една писта.
 *
 * @param {number} seed
 * @returns {() => number}
 */
function mulberry32(seed) {
    let a = seed >>> 0;

    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * @param {string} value
 * @returns {number}
 */
function hashString(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
}

/**
 * @param {number} t
 * @returns {number}
 */
function fade(t) {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
function lerp(a, b, t) {
    return a + (b - a) * t;
}

/**
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
function smoothstep(edge0, edge1, x) {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));

    return t * t * (3 - 2 * t);
}

/**
 * Тайлващ се fbm value noise (тороидална решетка, квинтична интерполация) в
 * [0, 1]. Първата октава е с baseCells клетки — за облаци 4 клетки на 1 km
 * дават 250-метрови купести маси, каквито се четат от чейс камерата;
 * шумът в noiseTex.js е за настилки (16+ клетки) и е твърде ситен тук.
 *
 * @param {number} size
 * @param {number} seed
 * @param {number} octaves
 * @param {number} baseCells
 * @returns {Float32Array}
 */
function tileableFbm(size, seed, octaves, baseCells) {
    const out = new Float32Array(size * size);
    let total = 0;
    for (let octave = 0; octave < octaves; octave++) {
        const cells = baseCells << octave;
        if (cells > size) {
            break;
        }
        const amplitude = 1 / (1 << octave);
        const rand = mulberry32(seed + octave * 7919);
        const lattice = new Float32Array(cells * cells);
        for (let i = 0; i < lattice.length; i++) {
            lattice[i] = rand();
        }
        const scale = cells / size;
        for (let y = 0; y < size; y++) {
            const fy = y * scale;
            const y0 = Math.floor(fy);
            const y1 = (y0 + 1) % cells;
            const ty = fade(fy - y0);
            for (let x = 0; x < size; x++) {
                const fx = x * scale;
                const x0 = Math.floor(fx);
                const x1 = (x0 + 1) % cells;
                const tx = fade(fx - x0);
                const top = lerp(lattice[y0 * cells + x0], lattice[y0 * cells + x1], tx);
                const bottom = lerp(lattice[y1 * cells + x0], lattice[y1 * cells + x1], tx);
                out[y * size + x] += amplitude * lerp(top, bottom, ty);
            }
        }
        total += amplitude;
    }
    for (let i = 0; i < out.length; i++) {
        out[i] /= total;
    }

    return out;
}

/**
 * Облачна карта: RGBA8 256², RepeatWrapping, mipmaps. Алфата е покритието
 * (0 = чисто небе) с праг по look.clouds.cover; RGB потъмнява дебелите ядра.
 * Същата текстура е и картата на облачните сенки (семплира се .a).
 *
 * @param {number} cover 0..1
 * @param {string} slug
 * @returns {THREE.DataTexture}
 */
function makeCloudTexture(cover, slug) {
    const size = CLOUD_TEXTURE_SIZE;
    const field = tileableFbm(size, hashString(`clouds:${slug}`), 5, 4);
    const data = new Uint8Array(size * size * 4);
    const threshold = 0.68 - 0.36 * cover;
    for (let i = 0; i < field.length; i++) {
        const alpha = smoothstep(threshold, threshold + 0.28, field[i]);
        // Осветени ръбове, сиви „кореми": плътното ядро е наполовина по-тъмно
        // от небето — това е, което прави облака четим и на бяло небе.
        const shade = 1 - 0.5 * alpha * Math.sqrt(alpha);
        data[i * 4] = Math.round(shade * 255);
        data[i * 4 + 1] = Math.round(shade * 255);
        data[i * 4 + 2] = Math.round(shade * 255);
        data[i * 4 + 3] = Math.round(alpha * 255);
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = `clouds-${slug}`;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;

    return texture;
}

/**
 * Радиален спрайт (слънце/луна): RGBA8, ClampToEdge. shape дава (rgb, alpha)
 * по r∈[0,1] от центъра.
 *
 * @param {number} size
 * @param {string} name
 * @param {(r: number) => [number, number]} shape
 * @returns {THREE.DataTexture}
 */
function makeRadialTexture(size, name, shape) {
    const data = new Uint8Array(size * size * 4);
    const half = size / 2;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const r = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
            const [value, alpha] = shape(r);
            const i = (y * size + x) * 4;
            data[i] = data[i + 1] = data[i + 2] = Math.round(Math.min(1, Math.max(0, value)) * 255);
            data[i + 3] = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
        }
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = name;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;

    return texture;
}

/**
 * Слънце: твърд диск + две гаусови сияния. Малкото сияние остава в алфата
 * (спрайтът е адитивен, HDR цветът му минава през bloom-а на десктопа).
 *
 * @returns {THREE.DataTexture}
 */
function makeSunTexture() {
    return makeRadialTexture(128, 'sun', (r) => {
        const disc = smoothstep(0.13, 0.1, r);
        const glow = 0.55 * Math.exp(-((r / 0.3) ** 2)) + 0.18 * Math.exp(-((r / 0.75) ** 2));

        return [1, disc + (1 - disc) * glow];
    });
}

/**
 * Луна: диск с мек ръб, лек limb darkening и бледо хало.
 *
 * @returns {THREE.DataTexture}
 */
function makeMoonTexture() {
    return makeRadialTexture(64, 'moon', (r) => {
        const disc = smoothstep(0.42, 0.36, r);
        const halo = 0.15 * Math.exp(-((r / 0.8) ** 2));
        const limb = 1 - 0.25 * Math.min(1, (r / 0.4) ** 2);

        return [disc > 0 ? limb : 1, disc + (1 - disc) * halo];
    });
}

/**
 * Облачна пелена: квадрат 4×4 km с RGBA vertex colours — алфата пада
 * радиално, за да не се вижда ръбът на пелената над хоризонта. Мащабът на
 * UV е метричен (repeat тайлове по 1 km), а world-anchoring-ът става през
 * map.offset в update() — пелената следва камерата, шарката стои в света.
 *
 * @param {number} segments
 * @returns {THREE.BufferGeometry}
 */
function makeCloudSheetGeometry(segments) {
    const geometry = new THREE.PlaneGeometry(CLOUD_SHEET_SIZE, CLOUD_SHEET_SIZE, segments, segments);
    const positions = geometry.attributes.position;
    const colors = new Float32Array(positions.count * 4);
    const radius = CLOUD_SHEET_SIZE / 2;
    for (let i = 0; i < positions.count; i++) {
        const r = Math.hypot(positions.getX(i), positions.getY(i)) / radius;
        colors[i * 4] = 1;
        colors[i * 4 + 1] = 1;
        colors[i * 4 + 2] = 1;
        colors[i * 4 + 3] = smoothstep(1, 0.35, r);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geometry.rotateX(-Math.PI / 2);

    return geometry;
}

/**
 * three's NeutralToneMapping (tonemapping_pars_fragment) of a linear colour under an exposure, on the CPU.
 *
 * @param {{x: number, y: number, z: number}} colour  Overwritten
 * @param {number} exposure
 */
function toneInPlace(colour, exposure) {
    const START = 0.8 - 0.04;
    const least = Math.min(colour.x, colour.y, colour.z) * exposure;
    const offset = least < 0.08 ? least - 6.25 * least * least : 0.04;
    const peak = Math.max(colour.x, colour.y, colour.z) * exposure - offset;
    let scale = 1;
    let grey = 0;
    if (peak >= START) {
        const d = 1 - START;
        const pressed = 1 - (d * d) / (peak + d - START);
        const share = 1 / (0.15 * (peak - pressed) + 1);
        scale = (pressed / peak) * share;
        grey = pressed * (1 - share);
    }
    colour.x = (colour.x * exposure - offset) * scale + grey;
    colour.y = (colour.y * exposure - offset) * scale + grey;
    colour.z = (colour.z * exposure - offset) * scale + grey;
}

/** The light nature's sky picture (wearClouds): the compass across, up to SKY_TOP upwards, finer towards the horizon. */
const SKY_TOP = THREE.MathUtils.degToRad(62);
/** Inside the camera's far plane (Game: 2200 m), beyond the backdrop. */
const SKY_RADIUS = 2050;

/**
 * The dome that carries a baked picture of the clouds: u = 0 at +z, turning to +x; elevation = SKY_TOP · v^1.5. Its rims
 * fade, so the horizon is the fog's and nothing ends overhead.
 *
 * @returns {THREE.BufferGeometry}
 */
function makeCloudDomeGeometry() {
    const geometry = new THREE.PlaneGeometry(1, 1, 40, 10);
    const { position, uv } = geometry.attributes;
    const colors = new Float32Array(position.count * 4).fill(1);
    for (let i = 0; i < position.count; i++) {
        const turn = uv.getX(i) * Math.PI * 2;
        const up = SKY_TOP * uv.getY(i) ** 1.5;
        position.setXYZ(i, Math.sin(turn) * Math.cos(up) * SKY_RADIUS, Math.sin(up) * SKY_RADIUS, Math.cos(turn) * Math.cos(up) * SKY_RADIUS);
        colors[i * 4 + 3] = smoothstep(0, 0.26, uv.getY(i)) * smoothstep(1, 0.8, uv.getY(i));
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));

    return geometry;
}

// ─── Семплиране на показаното небе ────────────────────────────────────────────

const HORIZON_ELEVATION = [2, 7];
const ZENITH_ELEVATION = [30, 40];

/**
 * @param {Float32Array|Uint16Array|Uint8Array} data
 * @returns {(v: number) => number}
 */
function channelReader(data) {
    if (data instanceof Uint16Array) {
        return (v) => THREE.DataUtils.fromHalfFloat(v);
    }
    if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
        return (v) => v / 255;
    }

    return (v) => v;
}

/**
 * Средният цвят на HDRI equirect-а в лента по елевация. Редовете на
 * DataTexture-а от HDRLoader са в реда на картината (ред 0 = зенит, среда =
 * хоризонт, последен = надир) — проверено върху двата файла в public/.
 *
 * @param {THREE.DataTexture} hdr
 * @param {number} fromElevation градуси
 * @param {number} toElevation градуси
 * @returns {THREE.Color|null}
 */
function averageEquirectBand(hdr, fromElevation, toElevation) {
    const { data, width, height } = hdr.image;
    const read = channelReader(data);
    const rowFrom = Math.floor(((90 - toElevation) / 180) * (height - 1));
    const rowTo = Math.floor(((90 - fromElevation) / 180) * (height - 1));
    const stride = 4;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let y = rowFrom; y <= rowTo; y++) {
        let i = y * width * 4;
        for (let x = 0; x < width; x += stride, i += 4 * stride) {
            r += read(data[i]);
            g += read(data[i + 1]);
            b += read(data[i + 2]);
            n++;
        }
    }

    return finiteColor(r, g, b, n);
}

/**
 * Средният цвят на процедурния куб в лента по елевация, от четирите странични
 * стени (пълните 360° на хоризонта). Стените на GL cube map са с начало
 * горе-ляво и three ги рендира обърнати по y; readPixels чете отдолу нагоре,
 * така че елевация e (fov 90°) е на ред (1 − tan e)/2 · size — проверено
 * емпирично: Mie сиянието на слънце на 24° пикира на ред ≈0.28·size. Кубът е
 * HalfFloat (Uint16) — един readback на ~2×45 реда × 4 стени при зареждане.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.WebGLCubeRenderTarget} cubeRT
 * @param {number} fromElevation
 * @param {number} toElevation
 * @returns {THREE.Color|null}
 */
function averageCubeBand(renderer, cubeRT, fromElevation, toElevation) {
    const size = cubeRT.width;
    const type = cubeRT.texture.type;
    if (renderer.capabilities.textureTypeReadable?.(type) === false) {
        return null;
    }
    const rowOf = (elevation) =>
        Math.min(size - 1, Math.max(0, Math.round(((1 - Math.tan(THREE.MathUtils.degToRad(elevation))) / 2) * size)));
    const y0 = rowOf(toElevation);
    const rows = Math.max(1, rowOf(fromElevation) - y0);
    const buffer =
        type === THREE.HalfFloatType
            ? new Uint16Array(size * rows * 4)
            : type === THREE.FloatType
              ? new Float32Array(size * rows * 4)
              : new Uint8Array(size * rows * 4);
    const read = channelReader(buffer);
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const face of [0, 1, 4, 5]) {
        buffer.fill(0);
        try {
            renderer.readRenderTargetPixels(cubeRT, 0, y0, size, rows, buffer, face);
        } catch {
            return null;
        }
        for (let i = 0; i < buffer.length; i += 16) {
            r += read(buffer[i]);
            g += read(buffer[i + 1]);
            b += read(buffer[i + 2]);
            n++;
        }
    }

    return finiteColor(r, g, b, n);
}

/**
 * Средният цвят или null при празен/повреден readback (нула навсякъде, NaN).
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} n
 * @returns {THREE.Color|null}
 */
function finiteColor(r, g, b, n) {
    if (n === 0 || !Number.isFinite(r + g + b) || r + g + b <= 1e-4) {
        return null;
    }

    return new THREE.Color(r / n, g / n, b / n);
}

/**
 * Изтегля ОТТЕНЪКА на семплирания цвят към авторския при ЗАПАЗЕНА яркост:
 * яркостта трябва да е точно тази на небето (иначе напълно замъгленият терен
 * е с друга светлота от фона и ръбът се връща като лента), а характерът —
 * хладна Спа, топла Монца — идва от авторската fogColor.
 *
 * @param {THREE.Color} out
 * @param {THREE.Color} sampled
 * @param {THREE.Color} authored
 * @param {number} weight Дял на авторския оттенък 0..1
 * @returns {THREE.Color}
 */
function blendTint(out, sampled, authored, weight) {
    const luma = (c) => Math.max(1e-5, c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722);
    const ls = luma(sampled);
    const la = luma(authored);
    const r = lerp(sampled.r / ls, authored.r / la, weight) * ls;
    const g = lerp(sampled.g / ls, authored.g / la, weight) * ls;
    const b = lerp(sampled.b / ls, authored.b / la, weight) * ls;

    return out.setRGB(r, g, b);
}

// ─── Атмосферата на една игра ─────────────────────────────────────────────────

/**
 * @typedef {object} CloudShadow
 * @property {THREE.DataTexture} texture   RGBA 256², RepeatWrapping; .a = покритие 0..1
 * @property {THREE.Vector2} offset        Отместване в тайлове (вятър + проекция по слънцето), обновява се всеки кадър
 * @property {number} strength             look.cloudShadow 0..1 (0 → консуматорът пропуска fetch-а)
 * @property {number} tileMetres           1000
 * @property {{tCloud: {value: THREE.Texture}, uCloudOffset: {value: THREE.Vector2}, uCloudStrength: {value: number}, uCloudTile: {value: number}}} uniforms
 *           Готови за applyPatch (споделени обекти). GLSL на консуматора:
 *           `float cover = texture2D(tCloud, vec2(wp.x, -wp.z) / uCloudTile + uCloudOffset).a;`
 *           `directLight.color *= 1.0 - uCloudStrength * cover;`
 */

/**
 * Създава атмосферата на пистата и я закача към сцената.
 *
 * Ред на извикване в Game.#setupEnvironment: след cubeCam.update (кубът е
 * нужен за семплиране на хоризонта и се чете ПРЕДИ Game да го dispose-не),
 * после atmosphere.sampleSky({hdr}) когато HDRI-то пристигне.
 *
 * @param {object} options
 * @param {THREE.WebGLRenderer} options.renderer
 * @param {THREE.Scene} options.scene
 * @param {object} options.circuit                circuitFor(slug)
 * @param {boolean} [options.lowPower]
 * @param {object|null} [options.quality]         game.quality (postFx решава HDR силата на диска)
 * @param {THREE.WebGLCubeRenderTarget|null} [options.cubeRT]  Процедурният куб — семплира се веднага
 * @param {THREE.HemisphereLight|null} [options.hemisphere]    Fill светлината, преоцветявана по небето
 * @param {THREE.Vector3|null} [options.sunDir]   Посока към слънцето (game.sunDir); по подразбиране от пистата
 * @param {{ys?: Float32Array}|null} [options.track]  За пода на мъглата (най-ниската точка на трасето)
 * @param {number} [options.groundLevel]          Под на мъглата, ако няма track
 * @param {string} [options.slug]                 Seed на облаците (по подразбиране от track/circuit)
 * @param {boolean} [options.eyeTunnelAdaptation] P5 for update()'s 'eye-adaptive' model; defaults to
 *                                                 EYE_TUNNEL_ADAPTATION (Game leaves it; tests turn it on)
 * @param {boolean} [options.visualsV2]           features.game_visuals_v2: the weather's lighting and the
 *                                                 far-depth sun. Off: exactly the pre-wave atmosphere
 * @param {boolean} [options.drawnFog]            The fog takes the sky's colour as the screen shows it (phones and Low: no composer)
 * @param {boolean} [options.rescue]              Render tier R: no new program (no far-depth sprites)
 * @param {boolean} [options.wet]                 The weather at setup (setWeather(wet, {immediate: true}))
 * @param {string|null} [options.skyKey]           sampleSky's cacheKey for the setup cube (weatherSky skyKey)
 */
export function createAtmosphere({
    renderer,
    scene,
    circuit,
    lowPower = false,
    quality = null,
    cubeRT = null,
    hemisphere = null,
    sunDir = null,
    track = null,
    groundLevel = 0,
    slug = '',
    eyeTunnelAdaptation = EYE_TUNNEL_ADAPTATION,
    visualsV2 = false,
    rescue = false,
    drawnFog = false,
    wet = false,
    skyKey = null,
}) {
    installFogChunks();
    const look = lookFor(circuit);
    const preset = PRESETS[look.preset] ?? PRESETS.day;
    const presetName = PRESETS[look.preset] ? look.preset : 'day';
    const night = look.preset === 'night';
    const bloom = !lowPower && quality?.postFx !== false;
    const atmosphere = circuit.atmosphere;
    const seed = slug || track?.slug || `${atmosphere.sunAzimuth}:${atmosphere.fogColor}`;
    const keySlug = slug || track?.slug || '';
    const tunnel = circuit.tunnel ?? null;
    const weatherLit = visualsV2 === true;
    const farDepth = weatherLit && rescue !== true;
    const floodEV = nightFlood(circuit, farDepth).keyEV;
    // The drawn sky's level (PHONE_SKY): phones by day, 1 elsewhere. The
    // overcast dome already reads at (or under) the desktop's level, so the
    // overcast preset keeps 1, and the correction eases back to 1 with the
    // rain. Written inline where it is read (applySky, lightingSnapshot): a
    // helper returning the double would box it on every weather frame.
    const phoneDaySky = lowPower && !night && presetName !== 'overcast';
    const skyRainLift = 1 - PHONE_SKY.skyLevel;
    /** @type {THREE.Material|null} The phone terrain whose emissive carries its sky fill (setTerrainFill). */
    let fillMaterial = null;
    /** The light nature's cards and their colour in rain (setPlants). */
    let plants = null;
    const fillAlbedo = new THREE.Color();

    const sun = sunDir ? sunDir.clone().normalize() : sunDirectionFor(circuit);
    const sunColor = new THREE.Color(atmosphere.sunColor);
    const authoredFog = new THREE.Color(atmosphere.fogColor);

    let floor = groundLevel;
    if (track?.ys?.length) {
        floor = Infinity;
        for (let i = 0; i < track.ys.length; i++) {
            if (track.ys[i] < floor) {
                floor = track.ys[i];
            }
        }
    }

    const exposureOriginal = renderer.toneMappingExposure;
    const exposureBase = exposureOriginal * (preset.exposureScale ?? 0.9);
    renderer.toneMappingExposure = exposureBase;
    // Phones by day draw a dimmer sky (PHONE_SKY; the session starts dry).
    // With visuals v2 Game writes the snapshot's backgroundIntensity, the same
    // product with the eased weather, every frame.
    if (phoneDaySky) {
        scene.backgroundIntensity = PHONE_SKY.skyLevel;
    }

    const state = {
        horizon: authoredFog.clone(),
        // Без семплирано небе: зенитът е хоризонтът, изтеглен към синьо
        // (нощем авторската мъгла е почти черна и остава такава).
        zenith: authoredFog.clone().multiply(new THREE.Color(0.5, 0.64, 0.92)),
        skyMode: 'procedural',
        exposureOriginal,
        exposureBase,
        exposure: exposureBase,
        wasInTunnel: false,
        overshoot: 0,
    };
    // Tunnel AE (see TUNNEL_AE): eased tunnel amount, compensation, the last
    // frame's scene step and target, the held input flag and its hold timer.
    const ae = new Float64Array(AE_SLOTS);
    /** The integrator parameters the last update() ran, null for 'eye'. */
    let lastAeParams = null;
    let disposed = false;

    // U2 exposure state (typed, like `ae`): the 'eye' crossfade's own value
    // (the on-screen exposure is it times the P0 compensation), the metered
    // filter (a 3-sample ring for the median, the EMA, the pending sample),
    // the dead zone's latch and the held target.
    const mt = new Float64Array(MT_SLOTS);
    mt[MT_EYE] = state.exposure;
    mt[MT_EYE_COMP] = 1;
    /**
     * The model the last update() ran (modelKey: 0 eye, 1 camera, 2 P5, 3
     * metered; −1 forces a take-over): a new model takes over from the screen.
     */
    let lastModelKey = 0;
    let tunnelLit = false;
    /** Whether scaleGradeForTunnel's last write scaled the grade (it skips identity rewrites). */
    let gradeScaled = false;
    let flickerSafe = false;
    /** cameraModel profile for cMin/cMax (setCameraProfile). */
    let cameraProfile = 'onboard-broadcast';
    const frame = createCameraFrame();
    // wet starts non-integral: a double field from the first frame (see createLightingSnapshot).
    const frameConditions = { compEV: 0, preset: presetName, wet: 0.5 };
    frameConditions.wet = 0;

    // Weather (setWeather): the eased amount and its target, 0 dry … 1 wet.
    const wx = new Float64Array(2);

    // ── Мъгла ────────────────────────────────────────────────────────────────
    const fog = look.fog;
    const u = FOG_UNIFORMS;
    /** The fog's horizon before the tone curve; null where the fog is not toned (drawnFog). */
    const fogLight = drawnFog ? { x: 0, y: 0, z: 0 } : null;
    u.uFogHorizon.value.light = fogLight;
    u.uFogSunDir.value.x = sun.x;
    u.uFogSunDir.value.y = sun.y;
    u.uFogSunDir.value.z = sun.z;
    u.uFogParams.value.x = fog.falloff;
    u.uFogParams.value.y = fog.height;
    u.uFogParams.value.z = fog.density;
    u.uFogParams.value.w = night ? 0 : fog.sunScatter;
    u.uFogParams2.value.x = floor + fog.floor;
    const fogDensity = fog.density;
    // The fog's two writers share one formula (writeFog): the weather's
    // density scale and CL F4's spray veil multiply. Doubles live in a typed
    // array: a closure `let` holding a double boxes it on every store (a heap
    // number a frame). [veil 0..1, weather density scale, eased weather, the
    // rain's sky level, the last cloud transmittance].
    const wf = new Float64Array(5);
    wf[WF_FOG] = 1;
    wf[WF_SKY] = 1;
    u.uFogParams2.value.y = 3;
    u.uFogParams2.value.w = 1;

    // ── Вятър и облачни сенки (споделени с surfaceShader, дървета, флагове) ──
    const wind = { x: look.wind.x, z: look.wind.z, speed: look.wind.speed };
    const windLength = Math.hypot(wind.x, wind.z) || 1;
    wind.x /= windLength;
    wind.z /= windLength;

    const cloudTexture = makeCloudTexture(look.clouds.cover, seed);
    const drift = new THREE.Vector2();
    // Сянката на облак на 420 m пада встрани по слънцето: 420/tan(elev) метра
    // срещу посоката му (константа в тайлове, за да съвпада с пелената горе).
    const sunShift = new THREE.Vector2(
        (-sun.x / Math.max(0.15, sun.y)) * (CLOUD_LAYERS[0].height / CLOUD_TILE_METRES),
        (sun.z / Math.max(0.15, sun.y)) * (CLOUD_LAYERS[0].height / CLOUD_TILE_METRES)
    );
    /** @type {CloudShadow} */
    const cloudShadow = {
        texture: cloudTexture,
        offset: new THREE.Vector2().copy(sunShift),
        strength: night ? 0 : look.cloudShadow,
        tileMetres: CLOUD_TILE_METRES,
        uniforms: {
            tCloud: { value: cloudTexture },
            uCloudOffset: { value: null },
            uCloudStrength: { value: night ? 0 : look.cloudShadow },
            uCloudTile: { value: CLOUD_TILE_METRES },
        },
    };
    cloudShadow.uniforms.uCloudOffset.value = cloudShadow.offset;

    // ── Обекти по небето ─────────────────────────────────────────────────────
    const group = new THREE.Group();
    group.name = 'atmosphere';
    scene.add(group);

    /** @type {THREE.Sprite|null} */
    let sunSprite = null;
    if (preset.sunSprite > 0) {
        // Умерен HDR цвят: дискът остава ярък, но не залива половината кадър
        // с bloom. Без composer текстурата сама носи мекото сияние.
        const material = new THREE.SpriteMaterial({
            map: makeSunTexture(),
            color: sunColor.clone().multiplyScalar((bloom ? 1.7 : 1.45) * preset.sunSprite),
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            fog: false,
            sizeAttenuation: false,
        });
        if (farDepth) {
            farDepthSprite(material);
        }
        sunSprite = new THREE.Sprite(material);
        sunSprite.name = 'sun';
        sunSprite.scale.set(0.14, 0.14, 1);
        sunSprite.frustumCulled = false;
        group.add(sunSprite);
    }

    /** @type {THREE.Sprite|null} */
    let moon = null;
    const moonDir = new THREE.Vector3();
    if (night) {
        // Срещу прожекторите (иначе би стояла в светлината им), 38° над хоризонта.
        const azimuth = Math.atan2(-sun.x, -sun.z) + THREE.MathUtils.degToRad(25);
        const elevation = THREE.MathUtils.degToRad(38);
        moonDir.set(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation));
        const material = new THREE.SpriteMaterial({
            map: makeMoonTexture(),
            color: new THREE.Color(0xd8e0ff).multiplyScalar(1.6),
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            fog: false,
            sizeAttenuation: false,
        });
        if (farDepth) {
            farDepthSprite(material);
        }
        moon = new THREE.Sprite(material);
        moon.name = 'moon';
        moon.scale.set(0.07, 0.07, 1);
        moon.frustumCulled = false;
        group.add(moon);
    }

    // Облаци: две пелени (паралакс) на десктоп, една на телефон — прозрачен
    // overdraw върху ~40% от екрана е това, което tile GPU-то не прощава.
    const layers = lowPower ? CLOUD_LAYERS.slice(0, 1) : CLOUD_LAYERS;
    let cloudOpacityDry = preset.cloudOpacity * (lowPower ? 1.2 : 1);
    /** The baked clouds' cover before the sun (wearClouds), null under the drawn sheets. */
    let sunCover = null;
    const sheets = layers.map((layer) => {
        // Клонинг = собствен offset/repeat, същият GPU upload (общ Source).
        const map = cloudTexture.clone();
        map.repeat.set(layer.repeat, layer.repeat);
        const material = new THREE.MeshBasicMaterial({
            map,
            color: preset.cloudTint,
            transparent: true,
            opacity: cloudOpacityDry,
            depthWrite: false,
            fog: false,
            vertexColors: true,
            side: THREE.DoubleSide,
            // A flat sheet never overlaps itself on screen, so three's
            // back-then-front split of transparent DoubleSide buys nothing:
            // it bumped material.version twice a draw, a program re-selection
            // (getParameters + cache key) per pass every frame.
            forceSinglePass: true,
        });
        const mesh = new THREE.Mesh(makeCloudSheetGeometry(20), material);
        mesh.name = `clouds-${layer.height}`;
        mesh.frustumCulled = false;
        // Прозрачните се сортират по дълбочина на обекта: звездите на Game.js
        // седят В камерата (дълбочина 0) и биха се рисували върху облаците.
        // renderOrder 1 праща пелените след всички обикновени прозрачни —
        // облаците закриват звезди, луна и слънчев диск, както трябва.
        mesh.renderOrder = 1;
        group.add(mesh);

        return { mesh, map, layer };
    });

    // ── Hemisphere ───────────────────────────────────────────────────────────
    const hemisphereColours = {
        sky: new THREE.Color(preset.hemisphereSky ?? 0xffffff),
        ground: new THREE.Color(preset.hemisphereGround ?? circuit.terrain.base),
        intensity: preset.hemisphere,
    };

    const sunFog = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    const cloudTint = new THREE.Color(preset.cloudTint);
    const wetCloudTint = new THREE.Color(WEATHER_WET.cloudTint);
    wetCloudTint.multiplyScalar(1 / (wetCloudTint.r * 0.2126 + wetCloudTint.g * 0.7152 + wetCloudTint.b * 0.0722));
    const wetCloud = new THREE.Color();
    // The sky as sampled (HDRI or cube), before the authored tint and the
    // rain's sky level: the weather re-blends from these (blendSampledSky).
    const sampledHorizon = new THREE.Color();
    const sampledZenith = new THREE.Color();
    /** @type {Map<string, THREE.Color[]>} sampleSky's cube readbacks by cacheKey */
    const skyCache = new Map();
    let hasSampledHorizon = false;
    let hasSampledZenith = false;

    /**
     * state.horizon/zenith from the samples, the authored fog's share of the
     * hue ((1 − horizonMix) dry, greyer in the rain) and the rain's sky level
     * (wf[WF_SKY], scene.backgroundIntensity: 1 dry and at night).
     */
    function blendSampledSky() {
        const level = wf[WF_SKY];
        if (hasSampledHorizon) {
            blendTint(state.horizon, sampledHorizon, authoredFog, (1 - fog.horizonMix) * (1 - WEATHER_WET.fogHueLoss * wf[WF_WEATHER]));
            if (level !== 1) {
                state.horizon.multiplyScalar(level);
            }
        }
        if (hasSampledZenith) {
            state.zenith.copy(sampledZenith);
            if (level !== 1) {
                state.zenith.multiplyScalar(level);
            }
        }
    }

    /**
     * Прилага текущите хоризонт/зенит към мъглата, fill-а и fog.color.
     */
    function applySky() {
        const h = state.horizon;
        const z = state.zenith;
        const skyView = phoneDaySky ? PHONE_SKY.skyLevel + skyRainLift * wf[WF_WEATHER] : 1;
        // The fog fades to the sky as drawn (skyView on phones by day).
        u.uFogHorizon.value.x = h.r * skyView;
        u.uFogHorizon.value.y = h.g * skyView;
        u.uFogHorizon.value.z = h.b * skyView;
        u.uFogZenith.value.x = z.r * skyView;
        u.uFogZenith.value.y = z.g * skyView;
        u.uFogZenith.value.z = z.b * skyView;
        // Сиянието: хоризонтът, изтеглен към цвета на слънцето и по-ярък —
        // мъглата срещу слънцето свети, не просто пожълтява.
        // Component-wise: skyView changes with the weather, and a double passed
        // to multiplyScalar is boxed whenever TurboFan does not inline the call.
        sunFog.copy(h).lerp(sunColor, 0.42);
        u.uFogSunColor.value.x = sunFog.r * 0.98 * skyView;
        u.uFogSunColor.value.y = sunFog.g * 0.98 * skyView;
        u.uFogSunColor.value.z = sunFog.b * 0.98 * skyView;
        if (drawnFog) {
            // The far rings (backdrop.js) go through the tone curve themselves: the horizon before it is kept for them.
            fogLight.x = u.uFogHorizon.value.x;
            fogLight.y = u.uFogHorizon.value.y;
            fogLight.z = u.uFogHorizon.value.z;
            // Without a composer the fog chunk comes after exposure and tone curve, and the sky goes through both: far
            // land and trees stood brighter than the sky behind them. A composer (Low left in the menu) tones the whole picture.
            if (lowPower || !quality?.postFx) {
                toneInPlace(u.uFogHorizon.value, state.exposureBase);
                toneInPlace(u.uFogZenith.value, state.exposureBase);
                toneInPlace(u.uFogSunColor.value, state.exposureBase);
            }
        }
        if (scene.fog) {
            const fogColor = scene.fog.color;
            fogColor.r = h.r * skyView;
            fogColor.g = h.g * skyView;
            fogColor.b = h.b * skyView;
        }
        if (preset.hemisphereSky === undefined) {
            hemisphereColours.sky.copy(h).lerp(z, 0.4).lerp(white, 0.15);
        }
        if (hemisphere) {
            hemisphere.color.copy(hemisphereColours.sky);
            hemisphere.groundColor.copy(hemisphereColours.ground);
            hemisphere.intensity = hemisphereColours.intensity;
        }
        // Облаците са осветени колкото небето (HDR): при небе с яркост 2.0
        // пелена с цвят 1.0 е само сив размазан отпечатък. Тонът на preset-а
        // остава, яркостта следва семплирания хоризонт; текстурата потъмнява
        // ядрата под това ниво.
        const clouds = state.skyMode !== 'hdri';
        const skyLuma = h.r * 0.2126 + h.g * 0.7152 + h.b * 0.0722;
        // Rain: the deck is lit like the sky around it, a shade under the
        // mean of the horizon and the zenith, whatever the sky's level (the
        // overcast dome's zenith is 3× its horizon).
        const w = wf[WF_WEATHER];
        const deckLuma = w > 0 ? WEATHER_WET.deckShade * 0.5 * (skyLuma + z.r * 0.2126 + z.g * 0.7152 + z.b * 0.0722) : 0;
        for (const sheet of sheets) {
            sheet.mesh.visible = clouds;
            const colour = sheet.mesh.material.color.copy(cloudTint).multiplyScalar(Math.max(1, skyLuma * 1.15));
            if (w > 0) {
                colour.lerp(wetCloud.copy(wetCloudTint).multiplyScalar(deckLuma), w);
                sheet.mesh.material.opacity = cloudOpacityDry + (WEATHER_WET.cloudOpacity - cloudOpacityDry) * w;
            } else {
                sheet.mesh.material.opacity = cloudOpacityDry;
            }
            colour.r *= skyView;
            colour.g *= skyView;
            colour.b *= skyView;
        }
        writeTerrainFill();
        writePlants();
    }

    /**
     * The light nature's cards in rain (setPlants). Runs with applySky, as the fill does.
     */
    function writePlants() {
        if (plants === null) {
            return;
        }
        const w = night ? 0 : wf[WF_WEATHER];
        const [r, g, b] = plants.rain;
        for (const { color } of plants.materials) {
            color.r = 1 + (r - 1) * w;
            color.g = 1 + (g - 1) * w;
            color.b = 1 + (b - 1) * w;
        }
    }

    /**
     * Hands over the materials of a phone's photographed plants. Rain takes the sun, which is most of their light, and the
     * foot of the tone curve took the red that was left: crowns went teal beside a pale verge.
     *
     * @param {THREE.Material[]} materials
     * @param {number[]} rain  What their colour is multiplied with in full rain
     */
    function setPlants(materials, rain) {
        plants = { materials, rain };
        writePlants();
    }

    /**
     * The phone terrain's sky fill (PHONE_SKY.terrainFill) into its emissive,
     * from the sky as sampled and the eased weather. Allocation-free; runs
     * with applySky (a new sky sample, the weather easing).
     */
    function writeTerrainFill() {
        if (fillMaterial === null) {
            return;
        }
        const emissive = fillMaterial.emissive;
        if (night) {
            emissive.setRGB(0, 0, 0);
            return;
        }
        const h = hasSampledHorizon ? sampledHorizon : state.horizon;
        const z = hasSampledZenith ? sampledZenith : state.zenith;
        const env = ENV_INTENSITY.day + (WEATHER_WET.envIntensity - ENV_INTENSITY.day) * wf[WF_WEATHER];
        const k = env * PHONE_SKY.terrainFill;
        emissive.setRGB(
            fillAlbedo.r * (0.25 * h.r + 0.75 * z.r) * k,
            fillAlbedo.g * (0.25 * h.g + 0.75 * z.g) * k,
            fillAlbedo.b * (0.25 * h.b + 0.75 * z.b) * k
        );
    }

    /**
     * Hands the phone terrain to the fill (W1.7): its emissive then follows
     * the sky and the weather. Only on lowPower, and only a material with an
     * emissive (terrain.js builds the phone terrain as Lambert); elsewhere a
     * no-op, so Game can call it on every device.
     *
     * @param {THREE.Material|null|undefined} material
     * @param {THREE.Color|null|undefined} albedo The terrain's mean colour, linear (terrain.js sampler.meanColor)
     */
    function setTerrainFill(material, albedo) {
        fillMaterial = lowPower && material?.emissive?.isColor === true && albedo?.isColor === true ? material : null;
        if (fillMaterial !== null) {
            fillAlbedo.copy(albedo);
            writeTerrainFill();
        }
    }

    /**
     * Семплира показаното небе: хоризонтът (2–7° елевация) и зенитната лента
     * (30–40°) — от HDRI данните (CPU) или от процедурния куб (GPU readback).
     * Авторската fogColor дава (1 − horizonMix) от оттенъка — тя носи характера
     * (Спа хладна, Монца топла); небето дава яркостта, така че ръбът на
     * терена изчезва в него.
     *
     * U2: `bands` hands in a procedural sky's bands computed on the CPU
     * (weatherSky.js domeBands: no GPU readback on a weather switch), and
     * `cacheKey` remembers a cube's readback under a name, so switching back
     * to a sky already sampled reads nothing back either.
     *
     * @param {{hdr?: THREE.DataTexture|null, cubeRT?: THREE.WebGLCubeRenderTarget|null,
     *          bands?: {horizon: THREE.Color, zenith: THREE.Color}|null, cacheKey?: string|null, photographed?: boolean}} source
     *          `photographed`: the bands belong to the volume clouds over a photograph (skyClouds.js), no drawn sheets
     * @returns {boolean} Дали е имало какво да се семплира
     */
    function sampleSky({ hdr = null, cubeRT: cube = null, bands = null, cacheKey = null, photographed = false } = {}) {
        let horizon = null;
        let zenith = null;
        if (hdr?.image?.data) {
            horizon = averageEquirectBand(hdr, HORIZON_ELEVATION[0], HORIZON_ELEVATION[1]);
            zenith = averageEquirectBand(hdr, ZENITH_ELEVATION[0], ZENITH_ELEVATION[1]);
            state.skyMode = 'hdri';
        } else if (bands !== null) {
            horizon = bands.horizon;
            zenith = bands.zenith;
            state.skyMode = photographed ? 'hdri' : 'procedural';
        } else if (cube?.isWebGLCubeRenderTarget) {
            const cached = cacheKey === null ? undefined : skyCache.get(cacheKey);
            horizon = cached ? cached[0] : averageCubeBand(renderer, cube, HORIZON_ELEVATION[0], HORIZON_ELEVATION[1]);
            zenith = cached ? cached[1] : averageCubeBand(renderer, cube, ZENITH_ELEVATION[0], ZENITH_ELEVATION[1]);
            if (cacheKey !== null && !cached && horizon && zenith) {
                skyCache.set(cacheKey, [horizon, zenith]);
            }
            state.skyMode = 'procedural';
        }
        if (horizon) {
            sampledHorizon.copy(horizon);
            hasSampledHorizon = true;
        }
        if (zenith) {
            sampledZenith.copy(zenith);
            hasSampledZenith = true;
        }
        blendSampledSky();
        applySky();

        return horizon !== null;
    }

    /**
     * Закача (или сменя) fill светлината, която следва небето — Game я строи
     * след куба, т.е. след createAtmosphere; при HDRI се преоцветява пак.
     *
     * @param {THREE.HemisphereLight|null} light
     */
    function setHemisphere(light) {
        hemisphere = light;
        applySky();
    }

    // ── Weather (U2, plan v2 D6) ─────────────────────────────────────────────
    const sunNeutral = new THREE.Color();
    {
        const cct = cctToLinearSrgb(WEATHER_WET.cctK, [0, 0, 0]);
        const luma = sunColor.r * 0.2126 + sunColor.g * 0.7152 + sunColor.b * 0.0722;
        sunNeutral.setRGB(cct[0] * luma, cct[1] * luma, cct[2] * luma);
    }
    const sunSpriteGain = bloom ? 1.7 : 1.45;
    const moonColour = moon ? moon.material.color.clone() : null;

    function writeFog() {
        u.uFogParams.value.z = fogDensity * wf[WF_FOG] * (1 + VEIL_FOG_GAIN * wf[WF_VEIL]);
    }

    /**
     * Applies the eased weather (wx[0]) to the fog, the fill, the cloud deck
     * and its shadows, the sun and moon sprites and the exposure base. Only
     * runs with visualsV2 (setWeather is inert without it).
     */
    function applyWeather() {
        const x = wx[0];
        wf[WF_WEATHER] = x * x * (3 - 2 * x);
        const w = wf[WF_WEATHER];
        // Floodlit nights keep their key and exposure: rain adds haze and cloud.
        const wd = night ? 0 : w;
        wf[WF_SKY] = 1 + (WEATHER_WET.skyLevel - 1) * wd;
        wf[WF_FOG] = 1 + ((night ? WEATHER_WET.nightFogDensity : WEATHER_WET.fogDensity) - 1) * w;
        writeFog();
        u.uFogParams.value.w = night ? 0 : fog.sunScatter * (1 + (WEATHER_WET.sunScatter - 1) * w);
        hemisphereColours.intensity = preset.hemisphere + (WEATHER_WET.hemisphere - preset.hemisphere) * wd;
        cloudShadow.strength = night ? 0 : look.cloudShadow + (WEATHER_WET.cloudShadow - look.cloudShadow) * w;
        // The shared {value} uniform stores a double boxed (three's uniform
        // objects share one tagged map): in 1/32 steps (a 2% brightness step in
        // cloud shade at most), not every eased frame; exact once settled.
        const shade = wx[0] === wx[1] ? cloudShadow.strength : Math.round(cloudShadow.strength * 32) / 32;
        if (shade !== cloudShadow.uniforms.uCloudStrength.value) {
            cloudShadow.uniforms.uCloudStrength.value = shade;
        }
        if (sunSprite) {
            const level = preset.sunSprite + (WEATHER_WET.sunSprite - preset.sunSprite) * wd;
            sunSprite.material.color.copy(sunColor).multiplyScalar(sunSpriteGain * level);
        }
        if (moon) {
            moon.material.color.copy(moonColour).multiplyScalar(1 - w);
        }
        const scale = preset.exposureScale ?? 0.9;
        state.exposureBase = wd > 0
            ? exposureOriginal * (scale + (WEATHER_WET.exposureScale - scale) * wd) * 2 ** (WEATHER_WET.exposureEV * wd)
            : exposureBase;
        blendSampledSky();
        applySky();
    }

    /**
     * The weather's look (plan v2 §5.9): eased over WEATHER_WET.easeSeconds on
     * frame paths (update), or at once. The sky cube is Game's (weatherSky.js
     * renderSkyCube, then sampleSky). Inert without visualsV2.
     *
     * @param {boolean|number} wetTarget  true/1 rain, false/0 dry (a number is clamped 0..1)
     * @param {{immediate?: boolean}} [options]
     * @returns {boolean} Whether the weather is lit (visualsV2) and the call took
     */
    function setWeather(wetTarget, { immediate = false } = {}) {
        if (disposed || !weatherLit) {
            return false;
        }
        const target = wetTarget === true ? 1 : Math.min(Math.max(Number(wetTarget) || 0, 0), 1);
        wx[1] = target;
        if (immediate === true) {
            // At setup (the loading screen): the view opens at the new
            // weather's exposure too, with no crossfade to play.
            wx[0] = target;
            applyWeather();
            state.exposure = state.exposureBase;
            mt[MT_EYE] = state.exposureBase;
            mt[MT_EYE_COMP] = 1;
            lastModelKey = -1;
            renderer.toneMappingExposure = state.exposure;
        }

        return true;
    }

    if (cubeRT) {
        sampleSky({ cubeRT, cacheKey: skyKey });
    } else {
        applySky();
    }
    if (wet) {
        setWeather(true, { immediate: true });
    }

    const camXZ = new THREE.Vector2();

    // The exposure keys for the camera profile (refreshKeys): key EV, the
    // tunnel darkness D before and after P0, the key's drop at full rain,
    // and what P0 adds to today's darkness (the eye's and the scripted
    // camera's compensation, ≥ 0), with tunnelLight's eyeExtraEV on top.
    const keys = new Float64Array(5);
    function refreshKeys() {
        const profile = KEY_PROFILES.get(cameraProfile) ?? 'onboard';
        // A look brighter than the one the keys were read on (realNature.js) says by how much, for all cameras or for each.
        keys[0] = exposureKeyFor(keySlug, profile, presetName) + floodEV[profile] + (circuit.keyShift?.[profile] ?? (Number(circuit.keyShift) || 0));
        keys[1] = tunnelDarknessFor(keySlug, profile);
        keys[2] = tunnelDarknessLitFor(keySlug, profile) ?? TUNNEL_LIGHT.evBelowSun;
        keys[3] = wetKeyDropFor(keySlug, profile);
        keys[4] = Math.max(0, keys[2] - keys[1]) + TUNNEL_LIGHT.eyeExtraEV[lowPower ? 1 : 0];
    }
    refreshKeys();

    /**
     * @param {number} progress  The camera's lap metres (−1: off the track)
     * @returns {boolean}
     */
    function inBore(progress) {
        return tunnel !== null && progress >= tunnel.from && progress <= tunnel.to;
    }

    /**
     * 0 eye (also P5 while it is off, and any unknown name), 1 camera,
     * 2 eye-adaptive (P5 on), 3 metered.
     *
     * @param {string} exposureModel
     * @returns {number}
     */
    function modelKey(exposureModel) {
        if (exposureModel === 'camera') {
            return 1;
        }
        if (exposureModel === 'metered') {
            return 3;
        }
        if (exposureModel === 'eye-adaptive' && eyeTunnelAdaptation) {
            return 2;
        }

        return 0;
    }

    /**
     * @param {number} key modelKey()
     * @returns {{step: number, open: number, close: number, openCap: number, closeCap: number}|null}
     */
    function paramsFor(key) {
        if (key === 0) {
            return null;
        }
        if (key === 2) {
            return TUNNEL_AE.eyeAdaptive;
        }

        return flickerSafe ? CAMERA_AE_SAFE : TUNNEL_AE.camera;
    }

    /**
     * mt[MT_CMAX]: the camera table's AE ceiling now (cameraModel), narrowed
     * when flicker-safe. (Results go to slots, not return values: a double
     * returned from a call TurboFan leaves out of line is boxed.)
     */
    function refreshCMax() {
        frameConditions.wet = wf[WF_WEATHER];
        cameraFrame(cameraProfile, frameConditions, frame);
        mt[MT_CMAX] = flickerSafe ? frame.cMax * METERED_AE.flickerSafeRange : frame.cMax;
    }

    /**
     * mt[MT_TUNNEL]: the compensation a camera settles at in the tunnel,
     * scaled by how far in it is (mt[MT_TUNNEL_EASE], 0..1): s·D capped by
     * the camera table. D is the calibrated darkness of today's tunnel, or of
     * the lit (P0) one.
     */
    function refreshTunnelTarget() {
        refreshCMax();
        mt[MT_TUNNEL] = Math.min(METERED_AE.strengthTunnel * (tunnelLit ? keys[2] : keys[1]), mt[MT_CMAX]) * mt[MT_TUNNEL_EASE];
    }

    /**
     * One step of living T5's integrator (integrateAdapt, the same formula;
     * the selftest pins them equal) from ae[AE_ADAPT] towards ae[AE_TARGET],
     * written back in place: the hot path passes no computed double to a
     * call and takes none back (either is boxed when the call is not inlined).
     *
     * @param {number} dt
     * @param {{open: number, close: number, openCap: number, closeCap: number}} params
     */
    function integrateStep(dt, params) {
        const diff = ae[AE_TARGET] - ae[AE_ADAPT];
        const approach = diff * (1 - Math.exp(-(diff > 0 ? params.open : params.close) * dt));
        const capped = Math.min(params.openCap * dt, Math.max(-params.closeCap * dt, approach));
        ae[AE_ADAPT] = Math.max(AE_MIN_EV, ae[AE_ADAPT] + capped);
    }

    /**
     * 'eye': today's crossfade on mt[MT_EYE], times P0's static compensation.
     *
     * @param {number} dt
     * @param {boolean} inside
     * @param {boolean} takeOver
     */
    function stepEye(dt, inside, takeOver) {
        const comp = tunnelLit ? 2 ** (keys[4] * mt[MT_INSIDE01]) : 1;
        if (takeOver) {
            mt[MT_EYE] = state.exposure / comp;
        }
        const target = state.exposureBase * (inside ? 0.62 : state.overshoot > 0 ? 1.12 : 1);
        mt[MT_EYE] += (target - mt[MT_EYE]) * (1 - Math.exp(-1.8 * dt));
        mt[MT_EYE_COMP] = comp;
        state.exposure = mt[MT_EYE] * comp;
    }

    /**
     * 'metered': the meter's target through T5's integrator.
     *
     * @param {number} dt
     * @param {object} aeParams
     * @param {boolean} takeOver
     */
    function stepMetered(dt, aeParams, takeOver) {
        if (takeOver) {
            const ratio = state.exposure / state.exposureBase;
            ae[AE_ADAPT] = Math.max(AE_MIN_EV, ratio > 0 ? Math.log2(ratio) : 0);
            mt[MT_MOVING] = 0;
        }
        refreshMeteredTarget();
        ae[AE_TARGET] = mt[MT_TARGET];
        integrateStep(dt, aeParams);
        ae[AE_SCENE] = 0;
        state.exposure = state.exposureBase * 2 ** ae[AE_ADAPT];
    }

    /**
     * 'camera' (T5's script) and P5: the scripted target through the
     * integrator; before P0 with the faked scene dip.
     *
     * @param {number} dt
     * @param {number} key 1 camera, 2 P5
     * @param {object} aeParams
     * @param {boolean} takeOver
     */
    function stepScripted(dt, key, aeParams, takeOver) {
        // P0: the scene itself provides the dip, so none is faked.
        const sceneStops = tunnelLit ? 0 : -aeParams.step * ae[AE_EASE];
        if (takeOver) {
            // Take over from the exposure on screen: no jump on a switch.
            const ratio = state.exposure / state.exposureBase;
            ae[AE_ADAPT] = Math.max(AE_MIN_EV, (ratio > 0 ? Math.log2(ratio) : 0) - sceneStops);
        }
        if (!tunnelLit) {
            // scriptedTarget(), inline (X27's seam: the metered source sits beside it).
            ae[AE_TARGET] = (aeParams.step + LOG2_TUNNEL_ADAPTED) * ae[AE_EASE];
        } else if (key === 1) {
            mt[MT_TUNNEL_EASE] = ae[AE_EASE];
            refreshTunnelTarget();
            ae[AE_TARGET] = mt[MT_TUNNEL];
        } else {
            // P5 adapts to P0's extra darkness only, as the plain eye compensates it.
            ae[AE_TARGET] = (keys[4] + LOG2_TUNNEL_ADAPTED) * ae[AE_EASE];
        }
        integrateStep(dt, aeParams);
        ae[AE_SCENE] = sceneStops;
        state.exposure = state.exposureBase * 2 ** (sceneStops + ae[AE_ADAPT]);
    }

    /**
     * One frame of the meter filter (every model): the newest sample, if
     * one landed, through the median of 3 and the EMA, weighted by the time
     * since the previous sample (mt[MT_SINCE], capped at 1 s).
     *
     * @param {number} dt
     */
    function filterReading(dt) {
        mt[MT_SINCE] = Math.min(mt[MT_SINCE] + dt, 1);
        if (mt[MT_PENDING] !== 1) {
            return;
        }
        mt[MT_PENDING] = 0;
        mt[MT_RING0] = mt[MT_RING1];
        mt[MT_RING1] = mt[MT_RING2];
        mt[MT_RING2] = mt[MT_PENDING_EV];
        const count = mt[MT_COUNT] < 3 ? ++mt[MT_COUNT] : 3;
        let median = mt[MT_RING2];
        if (count === 2) {
            median = 0.5 * (mt[MT_RING1] + mt[MT_RING2]);
        } else if (count === 3) {
            const a = mt[MT_RING0];
            const b = mt[MT_RING1];
            const c = mt[MT_RING2];
            median = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
        }
        mt[MT_EMA] = count === 1 ? median : mt[MT_EMA] + (median - mt[MT_EMA]) * (1 - Math.exp(-mt[MT_SINCE] / METERED_AE.ema));
        mt[MT_SINCE] = 0;
    }

    /**
     * mt[MT_TARGET] (and MT_HELD): one frame of the metered target: c* from
     * the filtered meter and the key, the dead zone.
     */
    function refreshMeteredTarget() {
        if (mt[MT_COUNT] === 0) {
            // No reading yet (start, or just after a cut): the calibrated guess.
            mt[MT_TUNNEL_EASE] = ae[AE_EASE];
            refreshTunnelTarget();
            mt[MT_TARGET] = mt[MT_TUNNEL];
        } else {
            refreshCMax();
            const s = METERED_AE.strengthOpen + (METERED_AE.strengthTunnel - METERED_AE.strengthOpen) * ae[AE_EASE];
            const key = keys[0] - keys[3] * wf[WF_WEATHER];
            mt[MT_TARGET] = Math.min(Math.max(s * (key - mt[MT_EMA]), AE_MIN_EV), mt[MT_CMAX]);
        }
        const gap = Math.abs(mt[MT_TARGET] - ae[AE_ADAPT]);
        if (mt[MT_MOVING] === 0) {
            if (gap < METERED_AE.deadZone) {
                mt[MT_TARGET] = ae[AE_ADAPT];
            } else {
                mt[MT_MOVING] = 1;
            }
        } else if (gap < METERED_AE.deadZoneExit) {
            mt[MT_MOVING] = 0;
        }
        mt[MT_HELD] = mt[MT_TARGET];
    }

    /**
     * @param {number} dt
     * @param {THREE.Vector3} cameraPosition
     * @param {boolean} [inTunnel] The car's tunnel flag (Monaco); used when cameraProgress is not given
     * @param {'eye'|'camera'|'eye-adaptive'|'metered'} [exposureModel] See EXPOSURE_MODELS; Game passes
     *        'camera' only onboard in a style whose exposure is 'camera' (and, with U2, 'metered' on M/H/U)
     * @param {number} [cameraProgress] The camera's lap metres when it is in the track's bore, −1 when
     *        it is off the track (a TV post, the helicopter); NaN/absent: follow inTunnel
     */
    function update(dt, cameraPosition, inTunnel = false, exposureModel = 'eye', cameraProgress = Number.NaN) {
        // A stale caller must not clobber the exposure dispose() restored.
        if (disposed) {
            return;
        }
        // The weather eases on frame paths only (D9), linearly in time.
        if (wx[0] !== wx[1]) {
            const ramp = dt > 0 ? dt / WEATHER_WET.easeSeconds : 0;
            wx[0] = wx[1] > wx[0] ? Math.min(wx[1], wx[0] + ramp) : Math.max(wx[1], wx[0] - ramp);
            applyWeather();
        }
        if (sunSprite) {
            sunSprite.position.copy(cameraPosition).addScaledVector(sun, SUN_DISTANCE);
        }
        if (moon) {
            moon.position.copy(cameraPosition).addScaledVector(moonDir, MOON_DISTANCE);
        }

        // Облаците се носят С вятъра: шарката, закотвена на uv = P/tile + drift,
        // се мести с +W метра, когато drift.x намалее с W/tile (v е с обърнат
        // знак заради ротацията на пелената: локалното y е световното −z).
        const step = (look.clouds.speed * dt) / CLOUD_TILE_METRES;
        drift.x -= wind.x * step;
        drift.y += wind.z * step;
        cloudShadow.offset.copy(drift).add(sunShift);

        camXZ.set(cameraPosition.x, cameraPosition.z);
        for (const { mesh, map, layer } of sheets) {
            if (sunCover !== null) {
                mesh.position.copy(cameraPosition);
                continue;
            }
            mesh.position.set(cameraPosition.x, cameraPosition.y + layer.height, cameraPosition.z);
            map.offset.set(
                (camXZ.x * layer.repeat) / CLOUD_SHEET_SIZE + drift.x * layer.driftScale + layer.uvBase[0],
                (-camXZ.y * layer.repeat) / CLOUD_SHEET_SIZE + drift.y * layer.driftScale + layer.uvBase[1]
            );
        }

        // The camera's own bore when Game knows where the camera is.
        const cameraKnown = Number.isFinite(cameraProgress);
        const inside = cameraKnown ? inBore(cameraProgress) : inTunnel;

        // Тунел: „окото" се стеснява вътре, при излизане прегаря за 0.4 s и
        // се успокоява — клишето на изхода от тунела на Монако.
        // The overshoot bookkeeping runs in every model, so a switch back to
        // 'eye' never fires a stale overshoot.
        if (state.wasInTunnel && !inside) {
            state.overshoot = 0.25;
        }
        state.wasInTunnel = inside;
        state.overshoot = Math.max(0, state.overshoot - dt);

        // The eased tunnel amount also runs in every model, so an integrator
        // model can take over mid-tunnel from the right scene step.
        ae[AE_HOLD] = Math.max(0, ae[AE_HOLD] - dt);
        const flag = inside ? 1 : 0;
        if (flag !== ae[AE_FLAG] && ae[AE_HOLD] === 0) {
            ae[AE_FLAG] = flag;
            ae[AE_HOLD] = TUNNEL_FLAG_HOLD;
        }
        ae[AE_EASE] += (ae[AE_FLAG] - ae[AE_EASE]) * (1 - Math.exp(-TUNNEL_EASE_RATE * dt));

        // P0's spatial tunnel depth at the camera (tunnelLight.js tunnelInside,
        // inline; the selftest pins the two equal), or the eased flag.
        mt[MT_INSIDE01] = ae[AE_EASE];
        if (cameraKnown) {
            const depth = tunnel === null ? 0 : Math.min(cameraProgress - tunnel.from, tunnel.to - cameraProgress);
            const k = Math.min(Math.max(depth / TUNNEL_LIGHT.rampM, 0), 1);
            mt[MT_INSIDE01] = k * k * (3 - 2 * k);
        }

        filterReading(dt);
        const key = modelKey(exposureModel);
        const aeParams = paramsFor(key);
        const takeOver = key !== lastModelKey || aeParams !== lastAeParams;
        if (aeParams === null) {
            stepEye(dt, inside, takeOver);
        } else if (key === 3) {
            stepMetered(dt, aeParams, takeOver);
        } else {
            stepScripted(dt, key, aeParams, takeOver);
        }
        lastAeParams = aeParams;
        lastModelKey = key;
        renderer.toneMappingExposure = state.exposure;
    }

    /**
     * A cut (replay start, seek or loop wrap; a restart to the grid; a
     * respawn). Call it on the cut frame, before that frame's update(), with
     * the same tunnel flag and model. Safe to call on every cut in every
     * model.
     *
     * Integrator models ('camera', 'metered', and 'eye-adaptive' while P5 is
     * on): the view opens already adapted to where the camera now is, as a
     * broadcast cut does, instead of playing the black hole or the blow-out
     * as if the car had driven through the portal: base·0.62 inside, base
     * outside ('camera'); the calibrated tunnel compensation ('metered').
     * Every model drops the meter filter: the next reading re-seeds it.
     * The photosensitivity hold applies: a snap that would flip the tunnel
     * flag within TUNNEL_FLAG_HOLD of the last flip is refused (a replay
     * scrubbed to and fro across the portal would otherwise step the whole
     * frame at the scrub rate), and update() eases across once the hold ends.
     *
     * 'eye' keeps its slow crossfade: it has no transient worth skipping, and
     * a step would flash when the raw flag it follows chatters after the cut.
     * The cut only cancels its ×1.12 exit glare, pending or about to fire:
     * a cut out of the tunnel is not an exit.
     *
     * @param {boolean} [inTunnel]
     * @param {'eye'|'camera'|'eye-adaptive'|'metered'} [exposureModel]
     * @param {number} [cameraProgress] As update()
     * @returns {boolean} Whether the exposure snapped (never for 'eye')
     */
    function snapExposure(inTunnel = false, exposureModel = 'eye', cameraProgress = Number.NaN) {
        if (disposed) {
            return false;
        }
        // Every model drops the meter filter: the readings in flight measured
        // the shot before the cut (Game resets the meter too).
        mt[MT_COUNT] = 0;
        mt[MT_PENDING] = 0;
        mt[MT_SINCE] = 0;
        const flag = (Number.isFinite(cameraProgress) ? inBore(cameraProgress) : inTunnel) ? 1 : 0;
        const key = modelKey(exposureModel);
        const aeParams = paramsFor(key);
        if (aeParams === null) {
            state.wasInTunnel = flag === 1;
            state.overshoot = 0;

            return false;
        }
        if (flag !== ae[AE_FLAG]) {
            if (ae[AE_HOLD] > 0) {
                return false;
            }
            ae[AE_FLAG] = flag;
            ae[AE_HOLD] = TUNNEL_FLAG_HOLD;
        }
        ae[AE_EASE] = flag;
        state.wasInTunnel = flag === 1;
        state.overshoot = 0;

        let sceneStops = 0;
        let target;
        if (key === 3 || (tunnelLit && key === 1)) {
            mt[MT_TUNNEL_EASE] = flag;
            refreshTunnelTarget();
        }
        if (key === 3) {
            mt[MT_MOVING] = 0;
            target = mt[MT_TUNNEL];
            mt[MT_HELD] = target;
        } else {
            sceneStops = tunnelLit ? 0 : -aeParams.step * flag;
            target = !tunnelLit
                ? scriptedTarget(flag, aeParams)
                : key === 1
                  ? mt[MT_TUNNEL]
                  : (keys[4] + LOG2_TUNNEL_ADAPTED) * flag;
        }
        ae[AE_ADAPT] = Math.max(AE_MIN_EV, target);
        ae[AE_SCENE] = sceneStops;
        ae[AE_TARGET] = target;
        state.exposure = state.exposureBase * 2 ** (sceneStops + ae[AE_ADAPT]);
        lastAeParams = aeParams;
        lastModelKey = key;
        renderer.toneMappingExposure = state.exposure;

        return true;
    }

    /**
     * The exposure the view settles at, without the AE's transient: the
     * wheel display compensates this in the broadcast style, so the LCD
     * washes out and darkens with the frame as one filmed through a
     * camera's AE does (CM T5). In the 'camera' model that is
     * base·2^(scene + target); in 'metered' base·2^(held target);
     * otherwise the exposure on screen.
     *
     * @returns {number}
     */
    function exposureSteady() {
        if (lastModelKey === 1) {
            return state.exposureBase * 2 ** (ae[AE_SCENE] + ae[AE_TARGET]);
        }
        if (lastModelKey === 3) {
            return state.exposureBase * 2 ** mt[MT_HELD];
        }

        return state.exposure;
    }

    /**
     * CL F4: the wet spray veil thickens the fog, `uFogParams.z` =
     * density·(1 + VEIL_FOG_GAIN·v) (times the weather's density scale).
     * The caller (raceLife) eases and rate-limits v and forces it to 0 on
     * reset and replay; this module stays the only writer of the fog
     * uniforms. A disposed atmosphere ignores it, so a stale caller cannot
     * reach the next game's shared fog.
     *
     * @param {number} v  0..1 (clamped; NaN counts as 0)
     */
    function setVeil(v) {
        if (disposed) {
            return;
        }
        wf[WF_VEIL] = v > 0 ? Math.min(v, 1) : 0;
        writeFog();
    }

    /**
     * A meter reading (U-POST's cameraExposure poll(), plan v2 §5.10): the
     * weighted log2 mean luminance of the scene before exposure, and the
     * share of the frame it metered. Invalid or under-weighted readings are
     * dropped, so the view holds. update() filters it (D9: frame paths only).
     *
     * @param {number} ev
     * @param {number} weightFrac 0..1
     * @param {boolean} valid
     */
    function setMeteredEV(ev, weightFrac, valid) {
        if (disposed || valid !== true || !Number.isFinite(ev) || !(weightFrac >= METERED_AE.minWeight)) {
            return;
        }
        mt[MT_PENDING] = 1;
        mt[MT_PENDING_EV] = ev;
    }

    /**
     * setMeteredEV for the per-frame path: the meter's poll() record as is
     * ({ev, weightFrac, valid}), so no computed double is passed to a call
     * (boxed when the call is not inlined).
     *
     * @param {{ev: number, weightFrac: number, valid: boolean}|null} reading
     */
    function setMeteredReading(reading) {
        if (disposed || reading === null || reading.valid !== true || !Number.isFinite(reading.ev) || !(reading.weightFrac >= METERED_AE.minWeight)) {
            return;
        }
        mt[MT_PENDING] = 1;
        mt[MT_PENDING_EV] = reading.ev;
    }

    /**
     * Drops the meter filter's history without touching the exposure: Game
     * calls it when the meter starts again after a stretch it was off (the
     * pilot's eye), so a reading from an old shot is never the median.
     */
    function dropMeterReadings() {
        mt[MT_COUNT] = 0;
        mt[MT_PENDING] = 0;
        mt[MT_SINCE] = 0;
    }

    /**
     * P0 (plan v2 D5): the tunnel is lit physically dark. One INT switch, off
     * by default; flipping it re-seats the exposure models without a jump.
     *
     * @param {boolean} lit
     */
    function setTunnelLit(lit) {
        const next = lit === true;
        if (next !== tunnelLit) {
            tunnelLit = next;
            lastModelKey = -1;
        }
    }

    /**
     * P0: the grade's absolute terms work on the scene before the exposure:
     * the shadow lift (postfx uLift, a blue offset) and the contrast's black
     * point (its pivot at 0.18 takes 0.18·(c − 1) off every pixel). In the lit
     * bore, which the exposure lifts by ΔD more than today's tunnel, both come
     * out 2^ΔD stronger: navy tyres and road, a crushed cockpit (step 5 QA U6).
     * Scales them back by the camera's depth in the bore: the lift from `base`,
     * the contrast as postfx's grade view wrote it this frame (call it after
     * updateGradeView). Outside a lit tunnel (and with the switch off) the
     * grade is left as written, and the call writes nothing: the caller keeps
     * uLift equal to `base` while it is not scaled (Game copies `base` from it
     * after every setGrade), and the first unscaled call after a scaled one
     * puts `base` back. Allocation-free (field stores: a set() call V8 does
     * not inline boxes its three double arguments).
     *
     * @param {{uLift: {value: {x: number, y: number, z: number}}, uContrast: {value: number}}} uniforms The grade pass's
     * @param {{x: number, y: number, z: number}} base The grade's own lift
     */
    function scaleGradeForTunnel(uniforms, base) {
        const scale = tunnelLit ? 2 ** -(keys[4] * mt[MT_INSIDE01]) : 1;
        if (scale === 1 && !gradeScaled) {
            return;
        }
        gradeScaled = scale !== 1;
        const lift = uniforms.uLift.value;
        lift.x = base.x * scale;
        lift.y = base.y * scale;
        lift.z = base.z * scale;
        if (scale !== 1) {
            uniforms.uContrast.value = 1 + (uniforms.uContrast.value - 1) * scale;
        }
    }

    /**
     * The cameraModel profile the AE ranges and the exposure keys follow:
     * 'onboard-broadcast', 'onboard-pilot', 'tv' or 'chase'. Unknown names
     * are ignored.
     *
     * @param {string} profile
     */
    function setCameraProfile(profile) {
        if (profile === cameraProfile || !KEY_PROFILES.has(profile)) {
            return;
        }
        cameraProfile = profile;
        refreshKeys();
    }

    /**
     * D10 / §5.11: flicker-safe (or reduced motion) halves the camera AE's
     * rates and narrows its ceiling to 0.75.
     *
     * @param {boolean} safe
     */
    function setFlickerSafe(safe) {
        flickerSafe = safe === true;
    }

    /**
     * One lighting state for every consumer (plan v2 §5.9). Allocation-free;
     * Game fills one object per frame.
     *
     * @param {LightingSnapshot} out createLightingSnapshot()
     * @returns {LightingSnapshot}
     */
    function lightingSnapshot(out) {
        const w = wf[WF_WEATHER];
        const wd = night ? 0 : w;
        out.sunDir.copy(sun);
        out.sunColor.copy(sunColor);
        if (wd > 0) {
            out.sunColor.lerp(sunNeutral, wd);
        }
        out.sunScale = 1 + (WEATHER_WET.sunScale - 1) * wd;
        out.shadowStrength = 1 + (WEATHER_WET.shadowStrength - 1) * wd;
        out.sunSpecular = 1 + (WEATHER_WET.sunSpecular - 1) * wd;
        out.hemiSky.copy(hemisphereColours.sky).multiplyScalar(hemisphereColours.intensity);
        out.hemiGround.copy(hemisphereColours.ground).multiplyScalar(hemisphereColours.intensity);
        out.envIntensity = night ? ENV_INTENSITY.night : ENV_INTENSITY.day + (WEATHER_WET.envIntensity - ENV_INTENSITY.day) * wd;
        const skyView = phoneDaySky ? PHONE_SKY.skyLevel + skyRainLift * w : 1;
        out.backgroundIntensity = wf[WF_SKY] * skyView;
        out.horizonColor.copy(state.horizon);
        out.zenithColor.copy(state.zenith);
        out.fogColor.r = state.horizon.r * skyView;
        out.fogColor.g = state.horizon.g * skyView;
        out.fogColor.b = state.horizon.b * skyView;
        out.night = night;
        out.cloudStrength = cloudShadow.strength;
        out.preset = presetName;
        out.overcast = presetName === 'overcast' ? 1 : w;
        out.wet = w;

        return out;
    }

    /**
     * How much of the sun's disc the procedural cloud deck lets through, on
     * the CPU (for U-POST's lens model): Π(1 − opacity·α) over the visible
     * sheets along the ray from the camera towards the sun, with the sheets'
     * own UV mapping, radial fade and opacity. 1 in 'hdri' mode (no sheets)
     * and at night. Allocation-free.
     *
     * @param {THREE.Vector3} sunDirection  Unit, towards the sun
     * @returns {number} 0..1
     */
    function cloudTransmittance(sunDirection) {
        cloudTransmittanceInto(sunDirection, wf, WF_CLOUD_T);

        return wf[WF_CLOUD_T];
    }

    /**
     * cloudTransmittance for per-frame callers: the result goes to
     * out[index] (a double returned from a call that is not inlined is
     * boxed: a heap number a frame).
     *
     * @param {THREE.Vector3} sunDirection  Unit, towards the sun
     * @param {Float64Array} out
     * @param {number} [index]
     */
    function cloudTransmittanceInto(sunDirection, out, index = 0) {
        out[index] = 1;
        if (disposed || night || state.skyMode === 'hdri' || !(sunDirection.y > 0.02)) {
            return;
        }
        if (sunCover !== null) {
            out[index] = 1 - sunCover * sheets[0].mesh.material.opacity;
            return;
        }
        const data = cloudTexture.image.data;
        const size = CLOUD_TEXTURE_SIZE;
        let transmittance = 1;
        for (let i = 0; i < sheets.length; i++) {
            const sheet = sheets[i];
            if (!sheet.mesh.visible) {
                continue;
            }
            const layer = sheet.layer;
            const t = layer.height / sunDirection.y;
            const lx = sunDirection.x * t;
            const lz = sunDirection.z * t;
            // The sheet's radial fade (makeCloudSheetGeometry): smoothstep(1, 0.35, r).
            const r = Math.sqrt(lx * lx + lz * lz) / (CLOUD_SHEET_SIZE / 2);
            const k = Math.min(1, Math.max(0, (r - 1) / (0.35 - 1)));
            const fade = k * k * (3 - 2 * k);
            if (fade <= 0) {
                continue;
            }
            // Its UV (PlaneGeometry, rotated: local y is world −z) through the map's
            // repeat and offset, bilinear on the texture's alpha (RepeatWrapping).
            const uu = (lx / CLOUD_SHEET_SIZE + 0.5) * layer.repeat + sheet.map.offset.x;
            const vv = (-lz / CLOUD_SHEET_SIZE + 0.5) * layer.repeat + sheet.map.offset.y;
            const x = (uu - Math.floor(uu)) * size - 0.5;
            const y = (vv - Math.floor(vv)) * size - 0.5;
            const x0 = Math.floor(x);
            const y0 = Math.floor(y);
            const fx = x - x0;
            const fy = y - y0;
            const xa = ((x0 % size) + size) % size;
            const xb = (xa + 1) % size;
            const ya = ((y0 % size) + size) % size;
            const yb = (ya + 1) % size;
            const top = data[(ya * size + xa) * 4 + 3] * (1 - fx) + data[(ya * size + xb) * 4 + 3] * fx;
            const bottom = data[(yb * size + xa) * 4 + 3] * (1 - fx) + data[(yb * size + xb) * 4 + 3] * fx;
            const alpha = ((top * (1 - fy) + bottom * fy) / 255) * sheet.mesh.material.opacity * fade;
            transmittance *= 1 - Math.min(alpha, 1);
        }
        out[index] = transmittance;
    }

    /**
     * Baked volume clouds in place of the phone's drawn sheet: the same mesh, material and program, one fetch as before.
     *
     * @param {THREE.Texture} picture  makeCloudDomeGeometry's layout, straight alpha; atmosphere frees it
     * @param {number} cover           Its alpha before the sun, 0..1
     */
    function wearClouds(picture, cover) {
        const [sheet] = sheets;
        sheet.mesh.geometry.dispose();
        sheet.mesh.geometry = makeCloudDomeGeometry();
        sheet.mesh.name = 'clouds-baked';
        sheet.map.dispose();
        sheet.map = picture;
        sheet.mesh.material.map = picture;
        sunCover = cover;
        cloudOpacityDry = 1;
        applySky();
    }

    function dispose() {
        disposed = true;
        scene.remove(group);
        for (const { mesh, map } of sheets) {
            mesh.geometry.dispose();
            mesh.material.dispose();
            map.dispose();
        }
        cloudTexture.dispose();
        if (sunSprite) {
            sunSprite.material.map.dispose();
            sunSprite.material.dispose();
        }
        if (moon) {
            moon.material.map.dispose();
            moon.material.dispose();
        }
        // Мъглата остава със стойностите на пистата до следващата игра — без
        // атмосфера сцена няма, а нулиране би трепнало кадъра при dispose.
        renderer.toneMappingExposure = state.exposureOriginal;
        fillMaterial = null;
        plants = null;
    }

    return {
        look,
        preset: look.preset,
        night,
        skyMode: () => state.skyMode,
        sunDir: sun,
        sunColor,
        sunIntensity: atmosphere.sunIntensity,
        moonDir: night ? moonDir : null,
        fogUniforms: FOG_UNIFORMS,
        horizon: state.horizon,
        zenith: state.zenith,
        hemisphere: hemisphereColours,
        wind,
        cloudShadow,
        cloudTexture,
        group,
        sunSprite,
        moon,
        /** visualsV2: the weather is lit here (the cockpit rig's weatherLit, plan v2 §5.2). */
        weatherLit,
        /** The eased weather, 0 dry … 1 wet (0 without visualsV2). */
        weather: () => wf[WF_WEATHER],
        sampleSky,
        setHemisphere,
        setTerrainFill,
        update,
        snapExposure,
        exposureSteady,
        setVeil,
        setWeather,
        lightingSnapshot,
        setMeteredEV,
        setMeteredReading,
        dropMeterReadings,
        setTunnelLit,
        scaleGradeForTunnel,
        setCameraProfile,
        setFlickerSafe,
        cloudTransmittance,
        cloudTransmittanceInto,
        wearClouds,
        setPlants,
        /** After a composer came or went: the fog's tone is its business (drawnFog). */
        refreshSky: applySky,
        dispose,
    };
}
