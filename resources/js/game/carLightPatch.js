import * as THREE from 'three';
import { HALO_MAX_FULL, HALO_MAX_LOW, HALO_SUN_SPREAD } from './haloOccluders.js';
import { applyPatch } from './materialPatch.js';
import { TUNNEL_LIGHT, tunnelOpenness } from './tunnelLight.js';

/**
 * The car in the same light as the world (ultra U2, U-SHADOW; cockpit
 * shadows spec S0, S7.3 made model-agnostic; plan v2 §5.3): one material
 * patch, 'car-light', at the start of lights_fragment_end, on the player's
 * paint and wheels (and optionally a rival's, without the halo).
 *
 *   - S0: uCarSunK, the road's cloud shadow at the car (surfaceController
 *     cloudShadowAt), dims the direct light, so cloud edges cross the nose,
 *     the cockpit and the road together. uCarSunSpec, the lighting
 *     snapshot's sunSpecular (1 dry and at night, 0.05 in full rain), scales
 *     the sun's specular lobes only, as it does the road's: under an
 *     overcast sky the wet coat (roughness 0.05) and the opened exposure
 *     clipped the sun into white glints on the sidepod (step 6 r2).
 *   - S7.3: onboard by day, the halo and the helmet (haloOccluders.js, from
 *     the car's descriptors, so the „Падок P26" car plugs in unchanged) shade
 *     the bodywork analytically, so the pillar's stripe runs from its foot
 *     over the chassis into the cockpit on every tier. uHaloOnBody =
 *     onboard·(1 − night); in chase the halo casts into the shadow map
 *     instead (car.js setOnboardView), so this stays off there.
 *   - P0: uCarTunnelK is the IBL openness in a tunnel (tunnelLight.js); the
 *     lamps' light comes back as uTunnelLight·(1 − k), as on the road. Deep
 *     inside, the sky that is left reaches the car and the road through the
 *     same portals, so the paint's own environment boost (its envMapIntensity
 *     over the scene's, uCarSceneEnv) fades out with the sky: a red car stays
 *     its albedo's worth brighter than the asphalt, not 1.7× more (step 5
 *     QA U6). With k = 1 that factor is exactly 1. k = 1
 *     until Game's tunnelLit switch; then the openness at each car's own lap
 *     metres (updateCarLightFrame), so a rival in the tunnel darkens with the
 *     road around it.
 *
 * Rivals (D7): createCarLightUniforms() per rival, installCarLightPatch with
 * halo: false on its paint and tyres. Every rival then compiles the same
 * programs (no CAR_LIGHT_HALO, no HALO_MAX: the key does not depend on the
 * tier), the player's stay their own, and each car feeds its own uniform
 * objects from one shared CarLightFrame.
 *
 * It scales the direct diffuse and specular terms (clear coat and sheen under
 * their #ifdefs), then the indirect inputs: irradiance, iblIrradiance,
 * radiance, clearcoatRadiance. No sampler. With k = 1 and the halo off every
 * factor is exactly 1: the pixels are those of the unpatched program. Order
 * (v1 M14): livery → dirt → marbles → car-light, so install it after
 * createCarEffects and raceLife.attachPlayer; it touches no chunk they touch.
 *
 * The halo uniforms are shared by reference with the cockpit
 * (createCarLightUniforms({cockpit})): the sun, the live helmet and the view
 * frame. Only uHaloA/B/C and uHaloCount are its own, which cockpitLighting
 * culls for the bodywork every onboard frame (rig.carLight).
 */

export const CAR_LIGHT_PATCH = 'car-light';

/**
 * Declarations and functions for any material that tests the halo (the
 * cockpit's key light, the car paint's onboard sun term). Include-guarded;
 * define HALO_MAX (11, 6 or 3) before it or it defaults to 11; uHaloCount
 * (createHaloOccluderSet: detail 'full' → 11, 'low' → 6, maxCount 3 → 3)
 * must not exceed it. It does not declare uPenumbra or uGroupFromView: the
 * cockpit already has them, and the paint patch declares its own.
 *
 * Cost: every piece first tests its bounding sphere against the sun ray, and
 * only the one or two near it run the flat test. Measured on an Intel Iris
 * Plus (ANGLE/D3D11) against the round S1 capsules, full-screen at 1440p,
 * 2026-09-23: 11 flat ≈ 0.8–1.0× of 10 round, 6 flat
 * ≈ 1.2–1.5× of 5 round, 3 flat ≈ 0.5× of 5 round. SwiftShader runs both
 * sides of the early out, so its timings overstate the flat test.
 *
 * cockpitHaloVisibility's l must be uSunDirGroup: uHelmetDir is computed
 * from it on the CPU. cockpitHaloSunFactor is what multiplies a key light
 * whose sun share is uSunShare (the rest, e.g. tunnel lamps, is unshadowed).
 */
export const HALO_OCCLUSION_GLSL = /* glsl */ `
#ifndef PADOK_HALO_OCCLUSION
#define PADOK_HALO_OCCLUSION
#ifndef HALO_MAX
#define HALO_MAX ${HALO_MAX_FULL}
#endif
uniform vec4 uHaloA[ HALO_MAX ];
uniform vec4 uHaloB[ HALO_MAX ];
uniform vec4 uHaloC[ HALO_MAX ];
uniform int uHaloCount;
uniform vec4 uHelmet;
uniform vec3 uHelmetRadii;
uniform vec3 uHelmetDir;
uniform vec3 uSunDirGroup;
uniform float uSunShare;
uniform float uSunSpread;

float cockpitCapsuleOcclusion( vec3 p, vec3 l, vec4 a, vec4 b, vec4 c, float pen ) {
	vec3 ba = b.xyz - a.xyz, pa = p - a.xyz;
	vec3 m = 0.5 * ba - pa;
	float tm = dot( m, l );
	float reach = c.w + max( 0.5 * uSunSpread * pen * ( tm + c.w ), 0.0008 );
	if ( tm + c.w < 2.0 * a.w || dot( m, m ) - tm * tm > reach * reach ) return 0.0;
	float pal = dot( pa, l ), bal = dot( ba, l ), cl = dot( c.xyz, l );
	vec3 q = pa - l * pal, U = ba - l * bal, V = c.xyz - l * cl;
	float uu = max( dot( U, U ), 1e-12 ), uv = dot( U, V ), vv = dot( V, V ), qu = dot( q, U ), qv = dot( q, V );
	float det = uu * vv - uv * uv;
	float s = clamp( det > 1e-4 * uu * vv ? ( qu * vv - qv * uv ) / det : qu / uu, 0.0, 1.0 );
	float u = vv > 1e-12 ? clamp( ( qv - s * uv ) / vv, - 1.0, 1.0 ) : 0.0;
	s = clamp( ( qu - u * uv ) / uu, 0.0, 1.0 );
	vec3 e = q - U * s - V * u;
	float dd = dot( e, e );
	float d = sqrt( dd );
	float t = bal * s + cl * u - pal;
	float w = max( 0.5 * uSunSpread * pen * t, 0.0008 );
	return ( 1.0 - smoothstep( a.w - w, a.w + w, d ) ) * step( 2.0 * a.w, t ) * b.w;
}

float cockpitHelmetOcclusion( vec3 p, float pen ) {
	vec3 o = ( p - uHelmet.xyz ) / uHelmetRadii;
	float along = - dot( o, uHelmetDir ), miss = sqrt( max( dot( o, o ) - along * along, 0.0 ) );
	float w = max( 0.5 * uSunSpread * pen * along, 0.006 );
	return uHelmet.w * ( 1.0 - smoothstep( 1.0 - w, 1.0 + w, miss ) ) * step( 0.0, along ) * step( 1.0, dot( o, o ) );
}

float cockpitHaloVisibility( vec3 p, vec3 l, float pen ) {
	float occ = 0.0;
	for ( int i = 0; i < HALO_MAX; i ++ ) {
		if ( i >= uHaloCount ) break;
		occ = max( occ, cockpitCapsuleOcclusion( p, l, uHaloA[ i ], uHaloB[ i ], uHaloC[ i ], pen ) );
	}
	occ = max( occ, cockpitHelmetOcclusion( p, pen ) );
	return 1.0 - occ;
}

float cockpitHaloSunFactor( vec3 p, float pen ) {
	if ( uSunShare < 0.01 ) return 1.0;
	return 1.0 - uSunShare * ( 1.0 - cockpitHaloVisibility( p, uSunDirGroup, pen ) );
}
#endif
`;

/**
 * A uniform whose number updateCarLight writes every frame, for every car.
 * Its own class so V8 keeps `value` a double field written in place: the
 * literal shape {value} is the one every three.js uniform shares (vectors,
 * textures, arrays), so a fractional number stored there is boxed on each
 * write (≈ 6 B per car per frame measured, 2026-10-09).
 */
class FloatUniform {
    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

/**
 * @param {{cockpit?: Record<string, {value: unknown}>|null}} [options] cockpit:
 *   the cockpit lighting's uniforms (cockpit.materials.uniforms), whose sun,
 *   helmet and view frame the patch reads by reference; null for a rival
 *   (one cheap object per car, created at rival build, never per frame)
 * @returns {Record<string, {value: unknown}>}
 */
export function createCarLightUniforms({ cockpit = null } = {}) {
    const shared = (name, value) => cockpit?.[name] ?? { value };
    return {
        uHaloA: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloB: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloC: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloCount: { value: 0 },
        uHelmet: shared('uHelmet', new THREE.Vector4()),
        uHelmetRadii: shared('uHelmetRadii', new THREE.Vector3(1, 1, 1)),
        uHelmetDir: shared('uHelmetDir', new THREE.Vector3(0, 1, 0)),
        uSunDirGroup: shared('uSunDirGroup', new THREE.Vector3(0, 1, 0)),
        uSunShare: shared('uSunShare', 0),
        uSunSpread: shared('uSunSpread', HALO_SUN_SPREAD),
        uGroupFromView: shared('uGroupFromView', new THREE.Matrix4()),
        uHaloOnBody: new FloatUniform(0),
        uCarSunK: new FloatUniform(1),
        uCarSunSpec: new FloatUniform(1),
        uCarTunnelK: new FloatUniform(1),
        uCarSceneEnv: new FloatUniform(1),
        uTunnelLight: { value: new THREE.Color().fromArray(TUNNEL_LIGHT.luminance) },
    };
}

/**
 * Per frame, every view (Game): the three scalars. Allocation-free.
 *
 * @param {Record<string, {value: unknown}>} uniforms
 * @param {boolean} onboard  The helmet camera is drawing (this.halo.visible)
 * @param {number} night  0..1
 * @param {number} cloudK  surfaceController.cloudShadowAt(car.x, car.z); 1 = none
 * @param {number} [tunnelK]  tunnelOpenness at the car, only with tunnelLit; 1 otherwise (carTunnelK)
 * @param {number} [sceneEnv] scene.environmentIntensity (what the road's IBL is drawn at); kept when not finite
 */
export function updateCarLight(uniforms, onboard, night, cloudK, tunnelK = 1, sceneEnv = Number.NaN) {
    uniforms.uHaloOnBody.value = onboard ? 1 - Math.min(Math.max(night, 0), 1) : 0;
    uniforms.uCarSunK.value = Number.isFinite(cloudK) ? Math.min(Math.max(cloudK, 0), 1) : 1;
    uniforms.uCarTunnelK.value = Number.isFinite(tunnelK) ? Math.min(Math.max(tunnelK, 0), 1) : 1;
    if (Number.isFinite(sceneEnv) && sceneEnv >= 0) {
        uniforms.uCarSceneEnv.value = sceneEnv;
    }
}

/**
 * The IBL openness at a car's lap metres while the tunnel is lit (D5), 1
 * otherwise: the reference updateCarLightFrame computes in place. Before the switch the car
 * keeps its open-sky light everywhere (the road and walls do too). An
 * unknown position (NaN: the grid, a car not placed yet) or no tunnel reads
 * open. Pure and allocation-free.
 *
 * @param {number} distanceM The car's lap metres
 * @param {{from: number, to: number}|null|undefined} tunnel circuit.tunnel
 * @param {boolean} tunnelLit Game's tunnelLit switch
 * @returns {number} 1 in the open … TUNNEL_LIGHT.kInside deep inside
 */
export function carTunnelK(distanceM, tunnel, tunnelLit) {
    return tunnelLit === true ? tunnelOpenness(distanceM, tunnel) : 1;
}

/**
 * The per-frame inputs of every car's light (D5/D7), one object Game owns
 * (createCarLightFrame) and fills in place: the switch, the circuit and the
 * platform when the tier changes, the player's numbers once a frame. Its
 * fields stay unboxed doubles, so the per-car calls pass objects and
 * booleans only: a number passed to a call that V8 does not inline is a new
 * HeapNumber (step 5 heap profile, 21 rivals: ~1 KB a frame with the numbers
 * passed as arguments).
 */
class CarLightFrame {
    constructor() {
        /** Game's tunnelLit switch. */
        this.lit = false;
        /** The low-power path: its bore casts no shadow, so the direct light goes with k. */
        this.phone = false;
        /** circuit.tunnel ({from, to} lap metres) or null. */
        this.tunnel = null;
        /** Lap metres per unit of sim progress (track.length). */
        this.trackLength = 1.5;
        /** 0..1 */
        this.night = 0.5;
        /** × the direct light: a night circuit's floodlight (nightFlood.js `car`); 1 by day. Game sets it when the tier changes, never per frame. */
        this.flood = 1;
        /** The road's cloud shadow at the player's car; 1 = none. */
        this.cloudK = 0.5;
        /** The followed car's lap metres (NaN: unknown, the grid). */
        this.distanceM = Number.NaN;
        /** scene.environmentIntensity: what the road's IBL is drawn at. */
        this.sceneEnv = 0.5;
        /** The lighting snapshot's sunSpecular: 1 dry and at night, 0.05 in full rain. */
        this.sunSpec = 0.5;
    }
}

/** @returns {CarLightFrame} */
export function createCarLightFrame() {
    return new CarLightFrame();
}

/** tunnelLight's ramp and floor as module numbers for the per-car hot path. */
const RAMP_M = Math.max(TUNNEL_LIGHT.rampM, 1e-3);
const K_INSIDE = TUNNEL_LIGHT.kInside;

/**
 * Per frame, per car (D5/D7), allocation-free: the car's tunnel openness k
 * at its own lap metres (carTunnelK's value, computed in place), the cloud
 * (the player only) and, on a phone, the direct light gated by k as
 * surfaceShader's uTunnelDirect gates the road. The player passes sim null
 * and reads frame.distanceM and frame.cloudK; a rival passes its sim (a read
 * of lastProgress, never a write) and keeps its sun unclouded, as before it
 * had the patch. Two small bodies with no helper returning a number: in the
 * real build one shared body still boxed a few numbers per call (step 5
 * heap profile, 21 rivals: ~0.4 KB a frame; split: at the sampling floor).
 *
 * @param {Record<string, {value: unknown}>} uniforms createCarLightUniforms()
 * @param {boolean} onboard The helmet camera is drawing (the player only)
 * @param {CarLightFrame} frame createCarLightFrame(), filled by Game
 * @param {{lastProgress: number}|null} [sim] A rival's sim; null: the player
 */
export function updateCarLightFrame(uniforms, onboard, frame, sim = null) {
    if (sim !== null) {
        updateRivalCarLight(uniforms, frame, sim);
        return;
    }
    const tunnel = frame.tunnel;
    let k = 1;
    if (frame.lit && tunnel !== null) {
        // tunnelOpenness, inline (NaN lap metres fail `depth > 0`: open).
        const d = frame.distanceM;
        const depth = Math.min(d - tunnel.from, tunnel.to - d);
        if (depth > 0 && tunnel.to > tunnel.from) {
            const t = depth >= RAMP_M ? 1 : depth / RAMP_M;
            k = 1 + (K_INSIDE - 1) * (t * t * (3 - 2 * t));
        }
    }
    const c = frame.cloudK;
    const cloud = c >= 0 ? (c < 1 ? c : 1) : 1;
    const n = frame.night;
    uniforms.uHaloOnBody.value = onboard ? 1 - (n > 0 ? (n < 1 ? n : 1) : 0) : 0;
    uniforms.uCarSunK.value = (frame.phone ? cloud * k : cloud) * frame.flood;
    uniforms.uCarSunSpec.value = frame.sunSpec;
    uniforms.uCarTunnelK.value = k;
    const env = frame.sceneEnv;
    if (env >= 0) {
        uniforms.uCarSceneEnv.value = env;
    }
}

/**
 * updateCarLightFrame's rival body.
 *
 * @param {Record<string, {value: unknown}>} uniforms
 * @param {CarLightFrame} frame
 * @param {{lastProgress: number}} sim
 */
function updateRivalCarLight(uniforms, frame, sim) {
    const tunnel = frame.tunnel;
    let k = 1;
    if (frame.lit && tunnel !== null) {
        const d = sim.lastProgress * frame.trackLength;
        const depth = Math.min(d - tunnel.from, tunnel.to - d);
        if (depth > 0 && tunnel.to > tunnel.from) {
            const t = depth >= RAMP_M ? 1 : depth / RAMP_M;
            k = 1 + (K_INSIDE - 1) * (t * t * (3 - 2 * t));
        }
    }
    uniforms.uCarSunK.value = (frame.phone ? k : 1) * frame.flood;
    uniforms.uCarSunSpec.value = frame.sunSpec;
    uniforms.uCarTunnelK.value = k;
    const env = frame.sceneEnv;
    if (env >= 0) {
        uniforms.uCarSceneEnv.value = env;
    }
}

const PATCH_GLSL = /* glsl */`{
	float carSun = uCarSunK;
	#ifdef CAR_LIGHT_HALO
		if ( uHaloOnBody > 0.0 ) {
			vec3 carGroup = ( uGroupFromView * vec4( - vViewPosition, 1.0 ) ).xyz;
			carSun *= mix( 1.0, cockpitHaloVisibility( carGroup, uSunDirGroup, 1.0 ), uHaloOnBody );
		}
	#endif
	float carSunSpec = carSun * uCarSunSpec;
	reflectedLight.directDiffuse *= carSun;
	reflectedLight.directSpecular *= carSunSpec;
	#ifdef USE_CLEARCOAT
		clearcoatSpecularDirect *= carSunSpec;
	#endif
	#ifdef USE_SHEEN
		sheenSpecularDirect *= carSunSpec;
	#endif
	float carOpen = 1.0 - uCarTunnelK;
	float carEnvK = uCarTunnelK;
	#ifdef USE_ENVMAP
		carEnvK *= mix( 1.0, min( uCarSceneEnv / max( envMapIntensity, 1e-4 ), 1.0 ), carOpen );
	#endif
	#if defined( RE_IndirectDiffuse )
		irradiance = irradiance * uCarTunnelK + uTunnelLight * carOpen;
		iblIrradiance *= carEnvK;
	#endif
	#if defined( RE_IndirectSpecular )
		radiance = radiance * carEnvK + uTunnelLight * ( RECIPROCAL_PI * carOpen );
		clearcoatRadiance = clearcoatRadiance * carEnvK + uTunnelLight * ( RECIPROCAL_PI * carOpen );
	#endif
}
#include <lights_fragment_end>`;

/**
 * Installs (or re-installs, by name) the patch. Call it at scene setup, never
 * per frame: applyPatch raises needsUpdate, and Game's warm-up compiles the
 * variant. Never on the rescue tier; on phones only with visualsV2 (Game).
 *
 * @param {THREE.MeshStandardMaterial|THREE.MeshPhysicalMaterial} material
 * @param {Record<string, {value: unknown}>} uniforms  createCarLightUniforms()
 * @param {{lowPower?: boolean, halo?: boolean}} [options] halo: the player's
 *   car (onboard halo shadow); false for a rival (cloud parity only)
 * @returns {THREE.Material}
 */
export function installCarLightPatch(material, uniforms, { lowPower = false, halo = true } = {}) {
    const defines = halo ? { CAR_LIGHT_HALO: '', HALO_MAX: String(lowPower ? HALO_MAX_LOW : HALO_MAX_FULL) } : {};
    return applyPatch(material, {
        name: CAR_LIGHT_PATCH,
        uniforms,
        defines,
        fragmentHead: /* glsl */`
uniform float uCarSunK;
uniform float uCarSunSpec;
uniform float uCarTunnelK;
uniform float uCarSceneEnv;
uniform vec3 uTunnelLight;
#ifdef CAR_LIGHT_HALO
uniform float uHaloOnBody;
uniform mat4 uGroupFromView;
${HALO_OCCLUSION_GLSL}
#endif`,
        replace: [['lights_fragment_end', PATCH_GLSL]],
    });
}
