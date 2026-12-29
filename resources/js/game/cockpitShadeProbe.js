import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { DESIGN_EYE_BODY } from './cockpitFraming.js';
import { HALO_OCCLUSION_GLSL } from './carLightPatch.js';
import { cullHaloPieces, helmetDirection } from './haloOccluders.js';

/**
 * S3 shade probe (ultra U2, U-SHADOW; cockpit shadows spec S3, plan v2 §5.7):
 * the world's shadow at the cockpit, read from the shadow maps the frame has
 * just rendered (the CSM cascades 0/1, or the sun map on desktop Low), in two
 * tiny GPU passes after the frame. No readback: the cockpit and the lens veils
 * sample the result during the next frame, so every point is evaluated one
 * frame's travel ahead, where the car will be when it is read (the body and
 * the nose take the CSM in their own frame; the cockpit's world shade keeps
 * pace with them at bridge and gantry edges).
 *
 * Pass 1, samples (10×10: 100 fragments of 4 shadow tests each, no state):
 *   0–63   the look-ahead: interval j of the path ahead, the darkest of its
 *          4 taps (256 taps over the next second of travel)
 *   64–95  the 16 grid cells' shutters, two halves of 8 taps
 *   96–97  the ground ring: 4 taps at 1.5 m, 4 at 3 m round the car
 *   98–99  the lens's shutter, two halves
 *   R the taps' mean (outside every map counts lit), G the darkest tap inside
 *   a map, B 1 when a tap was inside a map.
 * Pass 2, state (4×5, ping-pong; what the cockpit and the veils read):
 *   (0, 0) the lens texel:
 *     R  guardAhead, eased 0.03 s on / 0.3 s off
 *     G  the lens's lit fraction, eased 0.15 s rising / 0.25 s falling
 *     B  the lens's raw lit fraction
 *     A  mix(B, G, guard): what a veil should use
 *   (1, 0) R: the ground ring's shade, EMA 0.25 s (what the cockpit's bounce
 *     loses under a bridge, R7)
 *   rows 1–4: the 4×4 grid over the cockpit rim (cockpit-group x ±0.3 m,
 *   z −0.65..0.15):
 *     R  EMA of the raw shade, τ = 0.2 + 0.15·guard s
 *     G  rate / 16: the raw shade's dips (a fall of 0.2 from its running
 *        peak), each 1, decaying with τ 1 s; the safety net for what the
 *        look-ahead cannot know (moving casters, the car off its line)
 *     B  the swing detector's state, private: 0.6 + 0.4·peak while rising,
 *        0.4·trough while falling (a dip is counted on the fall; a rise of
 *        0.2 from the trough re-arms it)
 *     A  the raw shade: 8 taps over the frame's travel, at least 1/60 s of it,
 *        so a thin bar at speed dims a frame and never blacks one out, and a
 *        144 Hz display sees no deeper flicker than a 60 Hz one
 *
 * The look-ahead guard (R4): casters are static and the sun is fixed, so the
 * shade the cockpit will see is known along the path. 64 intervals over the
 * next second of travel (capped at the maps' coverage) at the car's lateral
 * offset and rim height, each the darkest of 4 taps (a shadow wider than
 * 1/256 s of travel cannot fall between taps; a narrower one dims the 1/60 s
 * shutter by less than a fifth); a dip is lit > 0.8 → dark < 0.6, resolved up
 * to 32 a second at any speed; three dips engage the guard before the first
 * flash, which caps full-depth flashes at three a second by construction
 * (WCAG 2.3.1). A single or a double bridge stays unguarded: its shadow is
 * real and passes once.
 *
 * Self-reject: the player's own car is in the maps. Along a directional light
 * a point moved towards the sun keeps its texel, so each test compares the
 * depth where the sun ray leaves the car's box (plus 5 cm); the car never
 * shades its own cockpit, a bridge over it still does.
 *
 * D9 step-once: step() on frame paths only; render() does the GPU work only
 * after a step, so warm-up and photo renders (or a double render) never move
 * the filters. It never runs on the rescue (R) or phone (P) tiers. Its state
 * starts lit (cleared to 1 at creation and on every restart), and `ready`
 * stays false until a run after the restart has written it.
 *
 * This module is also the U2 shadows' lazy bundle: Game imports it on
 * desktop and on phones with visualsV2 (never on the rescue tier), so none of
 * it weighs on the main game chunk. Besides the probe it carries the
 * cockpit's injected GLSL and per-frame reducer (COCKPIT_SHADOW_GLSL, handed
 * to cockpit.setLowShading({..., glsl})), and re-exports the car-light patch
 * and the halo source for Game.
 */

const f = (value) => (Number.isInteger(value) ? value.toFixed(1) : String(value));

/** S3 shade probe grid: 4×4 cells over the cockpit rim in the cockpit group (design eye at the origin, −Z ahead). */
export const SHADE_GRID = Object.freeze({ x0: -0.3, x1: 0.3, z0: -0.65, z1: 0.15, rimY: -0.01, parallax: 0.3, cells: 4 });

/**
 * The probe's state target: 4×5 texels, row 0 [lens, ground, spare, spare],
 * rows 1–4 the grid. The cockpit samples it bilinearly at texel centres.
 */
export const SHADE_STATE = Object.freeze({ width: 4, height: 5, gridRow: 1 });

/** The probe grid's G channel is the dip rate over this. */
export const SHADE_RATE_SCALE = 16;

/** Filter constants (spec S3, R4, R6, R7), shared by the GLSL and the CPU twin. */
export const SHADE_PROBE_TUNING = Object.freeze({
    /** Look-ahead intervals over the next `lookAheadSeconds` of travel. */
    pathIntervals: 64,
    /** Taps per interval; the interval's sample is the darkest. */
    intervalTaps: 4,
    lookAheadSeconds: 1,
    minLookAheadSpeed: 5,
    litAbove: 0.8,
    darkBelow: 0.6,
    dips: 3,
    guardOn: 0.03,
    guardOff: 0.3,
    emaBase: 0.2,
    emaGuard: 0.15,
    /** The raw shade's dip for the rate: a fall of this from its running peak (a rise of it re-arms). */
    rateSwing: 0.2,
    /** The dip rate decays with this (s); each dip adds 1. */
    rateTau: 1,
    rateScale: SHADE_RATE_SCALE,
    /** The rate guard: smoothstep(from, to, rate). 2 dips 0.5 s apart stay under `from`; a 3 Hz series is guarded by its 4th. */
    rateGuardFrom: 2,
    rateGuardTo: 2.6,
    ringTau: 0.25,
    lensRise: 0.15,
    lensFall: 0.25,
    shutterTaps: 8,
    /** The shutter spans at least this much of the travel (s): 144 Hz is no harsher than 60 Hz. */
    minShutterSeconds: 1 / 60,
    maxShutter: 5,
    /** Metres every test starts towards the sun (against acne on the caster itself). */
    lift: 0.1,
    /** The ring: 4 taps at `radii[0]` (weight 0.15 each), 4 at `radii[1]` (0.1), at the ground + 2 cm. */
    ringRadii: Object.freeze([1.5, 3]),
    ringWeights: Object.freeze([0.15, 0.1]),
});

const T = SHADE_PROBE_TUNING;
const G = SHADE_GRID;
const S = SHADE_STATE;
/** Pass 1's layout (texel index = y·10 + x). */
const SAMPLE_SIDE = 10;
const SAMPLE_GRID = T.pathIntervals;
const SAMPLE_RING = SAMPLE_GRID + 32;
const SAMPLE_LENS = SAMPLE_RING + 2;
const PATH_POINTS = T.pathIntervals + 1;

/*
 * The cockpit's side (COCKPIT_SHADE_PROBE): the grid cell under a
 * cockpit-group point seen along the sun (parallax clamped to ±0.3 m),
 * bilinear over rows 1–4 of the state target (texel centres y 0.3 … 0.9);
 * the guarded world shade mix(A, R, guard) with guard = max(the lens texel's
 * look-ahead guard, flicker-safe, the dip rate); the ground ring's texel. A
 * 1×1 lit texture (no probe yet) reads lit everywhere.
 */
const SHADE_PROBE_GLSL = /* glsl */`
uniform sampler2D uShadeGrid;
uniform float uFlickerSafe;
vec4 cockpitShadeProbe( const in vec3 p, const in vec3 l ) {
	float t = clamp( ( ${f(G.rimY)} - p.y ) / max( l.y, 1e-3 ), 0.0, 16.0 );
	vec2 q = p.xz + clamp( l.xz * t, - ${f(G.parallax)}, ${f(G.parallax)} );
	vec2 uv = clamp( ( q - vec2( ${f(G.x0)}, ${f(G.z0)} ) ) / vec2( ${f(G.x1 - G.x0)}, ${f(G.z1 - G.z0)} ), 0.125, 0.875 );
	return texture2D( uShadeGrid, vec2( uv.x, ${f(S.gridRow / S.height)} + ${f(4 / S.height)} * uv.y ) );
}
float cockpitShadeWorld( const in vec4 probe ) {
	float lensGuard = texture2D( uShadeGrid, vec2( ${f(0.5 / S.width)}, ${f(0.5 / S.height)} ) ).r;
	float guard = max( max( lensGuard, uFlickerSafe ), smoothstep( ${f(T.rateGuardFrom)}, ${f(T.rateGuardTo)}, probe.g * ${f(SHADE_RATE_SCALE)} ) );
	return mix( probe.a, probe.r, guard );
}
float cockpitShadeGround() {
	return texture2D( uShadeGrid, vec2( ${f(1.5 / S.width)}, ${f(0.5 / S.height)} ) ).r;
}
`;

/*
 * S5 (COCKPIT_WORLD_LOW, phones with visualsV2): the sun map (512² over the
 * 60 m box that follows the car) at a cockpit point. The car's own caster is
 * in that map, so the test starts where the sun ray leaves the car's box
 * (cockpitCarExit, the self-reject): along a directional light that only
 * lowers the compared depth, the texel stays the same. uWorldShadow: x one
 * texel in UV, y depth per metre (1 / (far − near)), z the light's bias,
 * w the light's shadow.intensity while the map exists (three's
 * shadowIntensity, as the road gets it), else 0. uGroundTaps: x the ground's group y, y the ring
 * radius (the S4 ground shade, 4 taps at ±2.5 m, per vertex).
 */
const WORLD_LOW_GLSL = /* glsl */`
#ifdef COCKPIT_WORLD_LOW
#include <packing>
uniform sampler2D uWorldShadowMap;
uniform mat4 uWorldShadowMatrix;
uniform mat4 uWorldFromGroup;
uniform vec4 uWorldShadow;
uniform vec2 uGroundTaps;
uniform vec3 uCarBoxMin;
uniform vec3 uCarBoxMax;
uniform vec3 uSunDirGroupInv;
float cockpitCarExit( const in vec3 p ) {
	vec3 t0 = ( uCarBoxMin - p ) * uSunDirGroupInv;
	vec3 t1 = ( uCarBoxMax - p ) * uSunDirGroupInv;
	vec3 tn = min( t0, t1 );
	vec3 tf = max( t0, t1 );
	float exit = min( min( tf.x, tf.y ), tf.z );
	return ( exit > max( max( max( tn.x, tn.y ), tn.z ), 0.0 ) ? exit : 0.0 ) + 0.05;
}
float cockpitSunLit( const in vec3 c, const in vec2 uv, const in float z ) {
	return c == clamp( c, 0.0, 1.0 ) ? step( z, unpackRGBAToDepth( texture2D( uWorldShadowMap, uv ) ) ) : 1.0;
}
vec3 cockpitSunCoord( const in vec3 p ) {
	return ( uWorldShadowMatrix * ( uWorldFromGroup * vec4( p, 1.0 ) ) ).xyz;
}
#endif
`;

/*
 * S4 (COCKPIT_FILL): what the fill adds to cockpitAmbient(n). The key's
 * bounce (uBounceDown, part of uAmbientDown) follows the ground ring's shade
 * by the sun's share of the key, and the ambient keeps uShadeChroma times its
 * chroma where the ground is shaded (0.35 → worldShadeSaturation).
 */
const FILL_GLSL = /* glsl */`
#ifdef COCKPIT_FILL
#ifndef PADOK_HALO_OCCLUSION
uniform float uSunShare;
#endif
uniform vec3 uBounceDown;
uniform float uShadeChroma;
vec3 cockpitFillDelta( const in vec3 n, const in float groundLit ) {
	vec3 a = cockpitAmbient( n );
	float shade = uSunShare * ( 1.0 - groundLit );
	vec3 b = a - ( 0.5 - 0.5 * dot( n, uUpDir ) ) * uBounceDown * shade;
	float g = dot( b, vec3( 0.2126, 0.7152, 0.0722 ) );
	return g + ( b - g ) * mix( 1.0, uShadeChroma, shade ) - a;
}
#endif
`;

/**
 * The cockpit's U2 shadow GLSL (cockpitLighting SHADOW_INJECTION), handed to
 * cockpit.setLowShading({..., glsl}) once this module has loaded: the halo
 * and helmet (S1), the probe's world shade (S3), the fill (S4) and the
 * phone's sun-map tap and ground ring (S5), each under its own define; and
 * `update`, their per-frame uniform reducer (updateCockpitShadows).
 */
export const COCKPIT_SHADOW_GLSL = Object.freeze({
    update: updateCockpitShadows,
    vertexHead: /* glsl */`${WORLD_LOW_GLSL}
#ifdef COCKPIT_SHADE_PROBE
	${SHADE_PROBE_GLSL}
#endif
${FILL_GLSL}
#if defined( COCKPIT_WORLD_LOW )
	varying vec3 vWorldShadow;
	#ifdef COCKPIT_LOW
		float cockpitGroundLow() {
			float lit = 0.0;
			const vec2 taps[ 4 ] = vec2[ 4 ]( vec2( 1.0, 0.0 ), vec2( - 1.0, 0.0 ), vec2( 0.0, 1.0 ), vec2( 0.0, - 1.0 ) );
			for ( int i = 0; i < 4; i ++ ) {
				vec3 p = vec3( taps[ i ].x * uGroundTaps.y, uGroundTaps.x, taps[ i ].y * uGroundTaps.y );
				vec3 c = cockpitSunCoord( p );
				lit += cockpitSunLit( c, c.xy, c.z - cockpitCarExit( p ) * uWorldShadow.y + uWorldShadow.z );
			}
			return mix( 1.0, 0.25 * lit, uWorldShadow.w );
		}
	#endif
#endif
`,
    vertexGroup: /* glsl */`	#ifdef COCKPIT_WORLD_LOW
		vWorldShadow = cockpitSunCoord( vCockpitGroup );
	#endif
`,
    vertexAmbient: /* glsl */`		#ifdef COCKPIT_FILL
			#ifdef COCKPIT_WORLD_LOW
				float groundLit = cockpitGroundLow();
			#else
				float groundLit = cockpitShadeGround();
			#endif
			vLitAmbient += cockpitFillDelta( n, groundLit ) * ( 1.0 - coatView );
		#endif
`,
    fragmentHead: /* glsl */`#ifdef COCKPIT_HALO
	${HALO_OCCLUSION_GLSL}
#endif
${WORLD_LOW_GLSL}
#ifdef COCKPIT_SHADE_PROBE
	${SHADE_PROBE_GLSL}
#endif
${FILL_GLSL}
#ifdef COCKPIT_WORLD_LOW
	varying vec3 vWorldShadow;
	float cockpitWorldLow( const in vec3 p ) {
		vec3 c = vWorldShadow;
		float z = c.z - cockpitCarExit( p ) * uWorldShadow.y + uWorldShadow.z;
		vec2 texel = c.xy / uWorldShadow.x - 0.5;
		vec2 f = fract( texel );
		vec2 base = ( floor( texel ) + 0.5 ) * uWorldShadow.x;
		vec2 dx = vec2( uWorldShadow.x, 0.0 );
		vec2 dy = vec2( 0.0, uWorldShadow.x );
		float lit = mix( mix( cockpitSunLit( c, base, z ), cockpitSunLit( c, base + dx, z ), f.x ),
			mix( cockpitSunLit( c, base + dy, z ), cockpitSunLit( c, base + dx + dy, z ), f.x ), f.y );
		return mix( 1.0, lit, uWorldShadow.w );
	}
#endif
`,
    fragmentKey: /* glsl */`	#ifdef COCKPIT_SHADE_PROBE
		vec4 shadeProbe = cockpitShadeProbe( vCockpitGroup, uSunDirGroup );
	#endif
	#ifdef COCKPIT_HALO
		if ( uSunShare > 0.01 && keyVisible > 0.0 ) {
			float sunVis = cockpitHaloVisibility( vCockpitGroup, uSunDirGroup, uPenumbra.x );
			#ifdef COCKPIT_SHADE_PROBE
				sunVis *= cockpitShadeWorld( shadeProbe );
			#elif defined( COCKPIT_WORLD_LOW )
				sunVis *= cockpitWorldLow( vCockpitGroup );
			#endif
			keyVisible *= 1.0 - uSunShare * ( 1.0 - sunVis );
		}
	#endif
`,
    fragmentIrradiance: /* glsl */`		#ifdef COCKPIT_FILL
			irradiance += cockpitFillDelta( n, cockpitShadeGround() );
		#endif
`,
});


/**
 * The per-frame half of the cockpit's U2 shadows: cockpitLighting's rig
 * reduction calls it once the bundle is in (features.glsl.update). The sun's
 * share of the key, the halo pieces culled for the cockpit and the bodywork,
 * the helmet on the live head, the probe's state (a lit texel until the probe
 * has run since its last restart), the phone's sun map and car box, the eased
 * overhead flag. Allocation-free.
 *
 * @param {Record<string, {value: any}>} u  The cockpit's shared uniforms
 * @param {object} s  Its rig state (keyColor, sunPart, worldFromGroup, …)
 * @param {object} rig  The light rig (cockpitLighting CockpitLightRig)
 * @param {{halo: number, probe: boolean, worldLow: boolean, fill: boolean}} features
 * @param {number} night
 * @param {number} step  Seconds, clamped
 */
function updateCockpitShadows(u, s, rig, features, night, step) {
    const share = luminance(s.sunPart) / Math.max(luminance(s.keyColor), 1e-6);
    u.uSunShare.value = share < 0 ? 0 : share > 1 ? 1 : share;
    if (features.halo > 0) {
        updateSunOccluders(u, s, rig, night);
    }
    if (features.probe) {
        const probe = rig.shadeProbe ?? null;
        s.probeWhite ??= createProbeFallback();
        u.uShadeGrid.value = probe !== null && probe.ready === true ? probe.grid : s.probeWhite;
        u.uFlickerSafe.value = probe?.flickerSafe === true ? 1 : 0;
    }
    if (features.worldLow) {
        updateWorldLow(u, s, rig);
    }
    if (features.fill) {
        const ease = s.primed ? 1 - Math.exp(-step / OVERHEAD_SMOOTHING) : 1;
        const e = s.worldFromGroup.elements;
        s.overhead += ((underFootprints(rig.overheadOccluders, e[12], e[14]) ? 1 : 0) - s.overhead) * ease;
    }
}

function luminance(color) {
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

/** S4: the overhead test eases over this many seconds (no pop at a bridge edge). */
const OVERHEAD_SMOOTHING = 0.1;

/** S4 phone ground ring radius, metres (±0.042 UV on the 60 m sun map). */
const GROUND_TAP_METRES = 2.5;
/** S1: live head motion past this (metres) is not a head: the helmet stays put. */
const HEAD_REACH = 0.3;
/**
 * The player's car as one box in its body frame (+Z forward, y 0 the
 * ground), for the world shadow tests' self-reject: the union of the P26
 * car's bounds (±0.805, 0..0.982, ±2.30) and the procedural shadow proxy
 * (nose to z 2.76). rig.carBounds (descriptors.bounds, measured on the loaded
 * car) replaces it.
 */
export const CAR_SHADOW_BOX = Object.freeze({ min: Object.freeze([-0.9, 0, -2.35]), max: Object.freeze([0.9, 0.99, 2.8]) });


/**
 * Receivers the halo can shade, cockpit-group frame [min xyz, max xyz]: the
 * opening slab (everything the sun reaches in the tub passes through it, plus
 * the opening test's widest penumbra: the P26 opening runs from 0.48 m ahead
 * of the design eye to the headrest) for the cockpit; group z −2.2..0.1 of
 * the bodywork for the car-light patch (the nose, the coaming, the sidepods).
 */
export const HALO_RECEIVERS = Object.freeze({
    cockpit: Object.freeze([-0.3, -0.08, -0.64, 0.3, 0.03, 0.4]),
    body: Object.freeze([-0.95, -0.65, -2.2, 0.95, 0.2, 0.1]),
});


/**
 * S1: the halo pieces that can shade the cockpit (and, for the car-light
 * patch, the bodywork) this frame, and the helmet at the live head. At night
 * the key is the floodlights' aggregate, which a single hard halo shadow
 * would misrepresent (the body patch is off at night too): no pieces then.
 * Allocation-free.
 */
function updateSunOccluders(u, s, rig, night) {
    const set = rig.halo ?? null;
    const day = night < 0.5;
    const l = s.sunGroup;
    const sun = u.uSunDirGroup.value;
    l[0] = sun.x;
    l[1] = sun.y;
    l[2] = sun.z;
    if (!set) {
        u.uHaloCount.value = 0;
        u.uHelmet.value.w = 0;
        if (rig.carLight?.uHaloCount) rig.carLight.uHaloCount.value = 0;
        return;
    }
    const pen = u.uPenumbra.value.x;
    u.uHaloCount.value = day ? cullHaloPieces(set, l, HALO_RECEIVERS.cockpit, pen, u.uHaloA.value, u.uHaloB.value, u.uHaloC.value) : 0;
    const car = rig.carLight ?? null;
    if (car?.uHaloA) {
        car.uHaloCount.value = day ? cullHaloPieces(set, l, HALO_RECEIVERS.body, 1, car.uHaloA.value, car.uHaloB.value, car.uHaloC.value) : 0;
    }
    // The helmet moves with the head (vibration included), like a helmet
    // camera's own shadow: the live camera's offset from the nominal eye.
    const e = u.uGroupFromView.value.elements;
    const eye = u.uEyeGroup.value;
    let dx = e[12] - eye.x;
    let dy = e[13] - eye.y;
    let dz = e[14] - eye.z;
    if (dx * dx + dy * dy + dz * dz > HEAD_REACH * HEAD_REACH) {
        dx = 0;
        dy = 0;
        dz = 0;
    }
    u.uHelmet.value.set(set.helmet[0] + dx, set.helmet[1] + dy, set.helmet[2] + dz, day ? set.helmet[3] : 0);
    u.uHelmetRadii.value.set(set.helmetRadii[0], set.helmetRadii[1], set.helmetRadii[2]);
    helmetDirection(l, set.helmetRadii, s.helmetDir);
    u.uHelmetDir.value.set(s.helmetDir[0], s.helmetDir[1], s.helmetDir[2]);
    // Stored only on change: a double into a uniform's `value` boxes.
    if (u.uSunSpread.value !== set.sunSpread) u.uSunSpread.value = set.sunSpread;
}

/**
 * S5: the phone's sun map, the car's box and the ground ring in the cockpit
 * group. The shadow matrix is shared by reference: three refreshes it in the
 * shadow pass of the very render that draws the cockpit. Allocation-free.
 */
function updateWorldLow(u, s, rig) {
    const light = rig.shadowLight ?? null;
    const shadow = light?.shadow ?? null;
    const map = shadow?.map?.texture ?? null;
    u.uWorldShadowMap.value = map;
    if (shadow) {
        u.uWorldShadowMatrix.value = shadow.matrix;
        const depth = shadow.camera.far - shadow.camera.near;
        u.uWorldShadow.value.set(1 / shadow.mapSize.x, 1 / Math.max(depth, 1e-3), shadow.bias, map ? shadowIntensityOf(light) : 0);
    } else {
        u.uWorldShadow.value.w = 0;
    }
    u.uWorldFromGroup.value.copy(s.worldFromGroup);
    const eye = rig.designEye ?? DESIGN_EYE_BODY;
    const bounds = rig.carBounds ?? CAR_SHADOW_BOX;
    // Body → cockpit group: x and z turn about the design eye (BODY_TO_COCKPIT).
    u.uCarBoxMin.value.set(eye.x - bounds.max[0], bounds.min[1] - eye.y, eye.z - bounds.max[2]);
    u.uCarBoxMax.value.set(eye.x - bounds.min[0], bounds.max[1] - eye.y, eye.z - bounds.min[2]);
    u.uGroundTaps.value.set(0.02 - eye.y, GROUND_TAP_METRES);
    const l = u.uSunDirGroup.value;
    u.uSunDirGroupInv.value.set(inverseComponent(l.x), inverseComponent(l.y), inverseComponent(l.z));
}

/**
 * A light's shadow.intensity (three's shadowIntensity: shade = mix(1, shade,
 * intensity)), clamped to 0..1; 1 without one. U-ATMOS softens the sun's
 * shadows through it; the cockpit's world shade follows the road's.
 *
 * @param {THREE.Light|null} light
 * @returns {number}
 */
function shadowIntensityOf(light) {
    const intensity = light?.shadow?.intensity;
    return Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : 1;
}

/** 1/c with |c| held ≥ 1e-4, sign kept: the box exit's slab reciprocal. */
function inverseComponent(c) {
    return 1 / (c < 0 ? Math.min(c, -1e-4) : Math.max(c, 1e-4));
}

/**
 * Is world (x, z) under any OverheadFootprint (decor.js underOverhead's plan
 * test, mirrored here so this module stays free of decor's imports)?
 *
 * @param {ReadonlyArray<{x: number, z: number, dirX: number, dirZ: number, halfAlong: number, halfAcross: number}>|null|undefined} footprints
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
export function underFootprints(footprints, x, z) {
    if (!Array.isArray(footprints)) return false;
    for (let i = 0; i < footprints.length; i++) {
        const f = footprints[i];
        const dx = x - f.x;
        const dz = z - f.z;
        if (Math.abs(dx * f.dirX + dz * f.dirZ) <= f.halfAlong && Math.abs(dx * f.dirZ - dz * f.dirX) <= f.halfAcross) {
            return true;
        }
    }
    return false;
}

/** One lit texel (1×1 white): what the shade probe reads as before it exists or has run. */
function createProbeFallback() {
    const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    texture.name = 'cockpit-shade-probe-fallback';
    texture.needsUpdate = true;
    return texture;
}

/** One lazy module for every U2 shadow piece Game needs (the car-light patch, the halo source). */
export { CAR_LIGHT_PATCH, createCarLightFrame, createCarLightUniforms, installCarLightPatch, updateCarLight, updateCarLightFrame } from './carLightPatch.js';
export { createHaloOccluderSet, haloSourceFor } from './haloOccluders.js';

const PASS_VERTEX = /* glsl */`
void main() {
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

// uStep: x dt, y 1 = restart the filters, z flicker-safe, w the maps' shadow.intensity.
const PASS_STEP = /* glsl */`
uniform vec4 uStep;
float probeEase( const in float tau ) {
	return uStep.y > 0.5 ? 1.0 : 1.0 - exp( - uStep.x / tau );
}
`;

// probeShade: 1 lit, 0 shaded (lifted to 1 − shadow.intensity, as three's
// shadowIntensity lifts the road's), −1 outside every map. uMapInfo: x one
// texel in UV, y depth per metre, z the light's bias, w 1 with a map.
const SAMPLE_FRAGMENT = /* glsl */`
#include <packing>
${PASS_STEP}
uniform sampler2D uMap0;
uniform sampler2D uMap1;
uniform mat4 uShadow0;
uniform mat4 uShadow1;
uniform vec4 uMapInfo0;
uniform vec4 uMapInfo1;
uniform mat4 uBodyFromWorld;
uniform vec3 uSunBodyInv;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform vec3 uPath[ ${PATH_POINTS} ];
uniform int uPathCount;
uniform vec3 uGrid[ 16 ];
uniform vec3 uShutter;
uniform vec3 uRing[ 8 ];
uniform vec3 uLensPoint;
uniform vec3 uLensShutter;
float probeTap( sampler2D map, const in vec4 info, const in vec3 c ) {
	vec2 texel = c.xy / info.x - 0.5;
	vec2 w = fract( texel );
	vec2 base = ( floor( texel ) + 0.5 ) * info.x;
	float a = step( c.z, unpackRGBAToDepth( texture2D( map, base ) ) );
	float b = step( c.z, unpackRGBAToDepth( texture2D( map, base + vec2( info.x, 0.0 ) ) ) );
	float d = step( c.z, unpackRGBAToDepth( texture2D( map, base + vec2( 0.0, info.x ) ) ) );
	float e = step( c.z, unpackRGBAToDepth( texture2D( map, base + info.xx ) ) );
	return mix( mix( a, b, w.x ), mix( d, e, w.x ), w.y );
}
float probeShade( const in vec3 p ) {
	vec3 o = ( uBodyFromWorld * vec4( p, 1.0 ) ).xyz;
	vec3 t0 = ( uBoxMin - o ) * uSunBodyInv;
	vec3 t1 = ( uBoxMax - o ) * uSunBodyInv;
	vec3 tn = min( t0, t1 );
	vec3 tf = max( t0, t1 );
	float exit = min( min( tf.x, tf.y ), tf.z );
	float lift = ( exit > max( max( max( tn.x, tn.y ), tn.z ), 0.0 ) ? exit + 0.05 : 0.0 ) + ${f(T.lift)};
	float shade = - 1.0;
	vec3 c = ( uShadow0 * vec4( p, 1.0 ) ).xyz;
	if ( uMapInfo0.w > 0.5 && c == clamp( c, 0.0, 1.0 ) ) {
		c.z += uMapInfo0.z - lift * uMapInfo0.y;
		shade = mix( 1.0, probeTap( uMap0, uMapInfo0, c ), uStep.w );
	} else {
		c = ( uShadow1 * vec4( p, 1.0 ) ).xyz;
		if ( uMapInfo1.w > 0.5 && c == clamp( c, 0.0, 1.0 ) ) {
			c.z += uMapInfo1.z - lift * uMapInfo1.y;
			shade = mix( 1.0, probeTap( uMap1, uMapInfo1, c ), uStep.w );
		}
	}
	return shade;
}
void main() {
	ivec2 xy = ivec2( gl_FragCoord.xy );
	int i = xy.y * ${SAMPLE_SIDE} + xy.x;
	// Every fragment tests 4 points: on a segment a → b, or (the ring) 4 listed ones.
	vec3 a = uLensPoint;
	vec3 b = uLensPoint;
	int ring = - 1;
	bool inPath = true;
	if ( i < ${SAMPLE_GRID} ) {
		inPath = i + 1 < uPathCount;
		a = uPath[ i ];
		b = uPath[ min( i + 1, ${PATH_POINTS - 1} ) ];
	} else if ( i < ${SAMPLE_RING} ) {
		int k = ( i - ${SAMPLE_GRID} ) / 2;
		a = uGrid[ k ] + uShutter * ( 0.5 * float( i - ${SAMPLE_GRID} - 2 * k ) - 1.0 );
		b = a + 0.5 * uShutter;
	} else if ( i < ${SAMPLE_LENS} ) {
		ring = ( i - ${SAMPLE_RING} ) * 4;
	} else {
		a = uLensPoint + uLensShutter * ( 0.5 * float( i - ${SAMPLE_LENS} ) - 1.0 );
		b = a + 0.5 * uLensShutter;
	}
	float mean = 0.0;
	float darkest = 1.0;
	float known = 0.0;
	if ( inPath ) {
		for ( int q = 0; q < 4; q ++ ) {
			vec3 p = ring >= 0 ? uRing[ max( ring, 0 ) + q ] : mix( a, b, ( float( q ) + 0.5 ) * 0.25 );
			float s = probeShade( p );
			mean += s < 0.0 ? 1.0 : s;
			darkest = s < 0.0 ? darkest : min( darkest, s );
			known = s < 0.0 ? known : 1.0;
		}
	} else {
		mean = 4.0;
	}
	gl_FragColor = vec4( 0.25 * mean, darkest, known, 1.0 );
}
`;

const STATE_FRAGMENT = /* glsl */`
${PASS_STEP}
uniform sampler2D uSamples;
uniform sampler2D uPrevState;
vec4 probeSample( const in int i ) {
	return texelFetch( uSamples, ivec2( i - ( i / ${SAMPLE_SIDE} ) * ${SAMPLE_SIDE}, i / ${SAMPLE_SIDE} ), 0 );
}
void main() {
	ivec2 cell = ivec2( gl_FragCoord.xy );
	vec4 prev = texelFetch( uPrevState, cell, 0 );
	bool restart = uStep.y > 0.5;
	vec4 next = vec4( 1.0 );
	if ( cell.y == 0 && cell.x == 0 ) {
		// The lens texel: the look-ahead's dips, then the lens's own shutter.
		int dips = 0;
		int state = - 1;
		for ( int j = 0; j < ${T.pathIntervals}; j ++ ) {
			vec4 s = probeSample( j );
			if ( s.b < 0.5 ) continue;
			if ( state < 0 ) {
				state = s.g < ${f(T.darkBelow)} ? 1 : 0;
			} else if ( state == 0 && s.g < ${f(T.darkBelow)} ) {
				state = 1;
				dips ++;
			} else if ( state == 1 && s.g > ${f(T.litAbove)} ) {
				state = 0;
			}
		}
		float target = dips >= ${T.dips} ? 1.0 : 0.0;
		float guard = mix( prev.r, target, probeEase( target > prev.r ? ${f(T.guardOn)} : ${f(T.guardOff)} ) );
		float raw = 0.5 * ( probeSample( ${SAMPLE_LENS} ).r + probeSample( ${SAMPLE_LENS + 1} ).r );
		float eased = mix( prev.g, raw, probeEase( raw > prev.g ? ${f(T.lensRise)} : ${f(T.lensFall)} ) );
		next = vec4( guard, eased, raw, mix( raw, eased, max( guard, uStep.z ) ) );
	} else if ( cell.y == 0 && cell.x == 1 ) {
		// The ground ring, once for the whole car.
		float ground = ${f(4 * T.ringWeights[0])} * probeSample( ${SAMPLE_RING} ).r + ${f(4 * T.ringWeights[1])} * probeSample( ${SAMPLE_RING + 1} ).r;
		next = vec4( mix( prev.r, ground, probeEase( ${f(T.ringTau)} ) ), 0.0, 0.0, 1.0 );
	} else if ( cell.y >= ${S.gridRow} ) {
		int k = ( cell.y - ${S.gridRow} ) * 4 + cell.x;
		float raw = 0.5 * ( probeSample( ${SAMPLE_GRID} + 2 * k ).r + probeSample( ${SAMPLE_GRID + 1} + 2 * k ).r );
		// The raw shade's own dips: a fall of rateSwing from the running peak
		// counts one, a rise of it from the running trough re-arms. B packs the
		// direction and the extreme (0.6 + 0.4·peak rising, 0.4·trough falling).
		bool rising = prev.b > 0.5;
		float extreme = clamp( rising ? ( prev.b - 0.6 ) * 2.5 : prev.b * 2.5, 0.0, 1.0 );
		float rate = prev.g * ${f(T.rateScale)} * exp( - uStep.x / ${f(T.rateTau)} );
		if ( restart ) {
			rising = true;
			extreme = raw;
			rate = 0.0;
		} else if ( rising ) {
			extreme = max( extreme, raw );
			if ( extreme - raw > ${f(T.rateSwing)} ) {
				rising = false;
				extreme = raw;
				rate += 1.0;
			}
		} else {
			extreme = min( extreme, raw );
			if ( raw - extreme > ${f(T.rateSwing)} ) {
				rising = true;
				extreme = raw;
			}
		}
		// The EMA's own guard takes the look-ahead from the last run's lens texel.
		float lensGuard = texelFetch( uPrevState, ivec2( 0 ), 0 ).r;
		float guard = max( max( lensGuard, uStep.z ), smoothstep( ${f(T.rateGuardFrom)}, ${f(T.rateGuardTo)}, rate ) );
		float ema = mix( prev.r, raw, probeEase( ${f(T.emaBase)} + ${f(T.emaGuard)} * guard ) );
		next = vec4( ema, min( rate / ${f(T.rateScale)}, 1.0 ), rising ? 0.6 + 0.4 * extreme : 0.4 * extreme, raw );
	}
	gl_FragColor = next;
}
`;

/**
 * @typedef {object} ShadeProbeContext Read at render time, after the frame.
 * @property {THREE.Camera} camera  The active camera (the lens texel's point)
 * @property {THREE.Matrix4} carBodyMatrix  World from the car's body frame (rig.body.matrixWorld)
 * @property {THREE.Vector3|{x: number, y: number, z: number}} sunDir  World, towards the sun
 * @property {ReadonlyArray<THREE.DirectionalLight>} [shadowLights]  CSM lights[0], [1]; or [sun] on desktop Low
 * @property {THREE.DirectionalLight|null} [shadowLight]  One light instead of the list
 * @property {number} [speed]  m/s along the track (step)
 * @property {number} [cut]  A counter that changes on camera cuts (step): restarts the filters
 */

/**
 * @param {{renderer: THREE.WebGLRenderer, track: {xs: ArrayLike<number>, ys: ArrayLike<number>, zs: ArrayLike<number>,
 *   nx: ArrayLike<number>, nz: ArrayLike<number>, count: number, spacing: number}|null, lowPower?: boolean,
 *   eye?: {x: number, y: number, z: number}, carBox?: {min: ArrayLike<number>, max: ArrayLike<number>}}} options
 * @returns {object|null} null on lowPower (phones use the sun-map tap, S5)
 */
export function createShadeProbe({ renderer, track = null, lowPower = false, eye = DESIGN_EYE_BODY, carBox = null } = {}) {
    if (lowPower || !renderer) {
        return null;
    }
    const float = renderer.extensions?.has?.('EXT_color_buffer_float') === true
        || renderer.extensions?.has?.('EXT_color_buffer_half_float') === true;
    const type = float ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const target = (width, height, filter, name) => {
        const rt = new THREE.WebGLRenderTarget(width, height, {
            type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter, depthBuffer: false, generateMipmaps: false,
        });
        rt.texture.name = name;
        return rt;
    };
    const samples = target(SAMPLE_SIDE, SAMPLE_SIDE, THREE.NearestFilter, 'cockpit-shade-probe-samples');
    const states = [
        target(S.width, S.height, THREE.LinearFilter, 'cockpit-shade-probe'),
        target(S.width, S.height, THREE.LinearFilter, 'cockpit-shade-probe'),
    ];

    const path = new Float32Array(3 * PATH_POINTS);
    const grid = new Float32Array(3 * 16);
    const ring = new Float32Array(3 * 8);
    const stepUniform = { value: new THREE.Vector4(0, 1, 0, 1) };
    const sampleUniforms = {
        uStep: stepUniform,
        uMap0: { value: null },
        uMap1: { value: null },
        uShadow0: { value: new THREE.Matrix4() },
        uShadow1: { value: new THREE.Matrix4() },
        uMapInfo0: { value: new THREE.Vector4() },
        uMapInfo1: { value: new THREE.Vector4() },
        uBodyFromWorld: { value: new THREE.Matrix4() },
        uSunBodyInv: { value: new THREE.Vector3(1e4, 1, 1e4) },
        uBoxMin: { value: new THREE.Vector3() },
        uBoxMax: { value: new THREE.Vector3() },
        uPath: { value: path },
        uPathCount: { value: 0 },
        uGrid: { value: grid },
        uShutter: { value: new THREE.Vector3() },
        uRing: { value: ring },
        uLensPoint: { value: new THREE.Vector3() },
        uLensShutter: { value: new THREE.Vector3() },
    };
    const sampleMaterial = new THREE.ShaderMaterial({
        name: 'cockpit-shade-probe-samples',
        vertexShader: PASS_VERTEX,
        fragmentShader: SAMPLE_FRAGMENT,
        uniforms: sampleUniforms,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    const stateMaterial = new THREE.ShaderMaterial({
        name: 'cockpit-shade-probe-state',
        vertexShader: PASS_VERTEX,
        fragmentShader: STATE_FRAGMENT,
        uniforms: {
            uStep: stepUniform,
            uSamples: { value: samples.texture },
            uPrevState: { value: null },
        },
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    const quad = new FullScreenQuad(sampleMaterial);
    // For renderer.compile in the warm-up only: both programs, no lights.
    const compileScene = new THREE.Scene();
    compileScene.add(new THREE.Mesh(quad._mesh.geometry, sampleMaterial), new THREE.Mesh(quad._mesh.geometry, stateMaterial));
    const compileCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const box = { min: new THREE.Vector3(), max: new THREE.Vector3() };
    const designEye = new THREE.Vector3();
    const scratch = {
        car: new THREE.Vector3(),
        previousCar: new THREE.Vector3(),
        travel: new THREE.Vector3(),
        lens: new THREE.Vector3(),
        previousLens: new THREE.Vector3(),
        lensTravel: new THREE.Vector3(),
        sun: new THREE.Vector3(),
        bodyFromWorld: new THREE.Matrix4(),
        clearColor: new THREE.Color(),
    };
    const near = new Float64Array(1);
    // [heading x, heading z, coverage metres] for the path.
    const heading = new Float64Array(3);
    // The grid cells and the ring in the body frame (setEye), transformed per run.
    const gridBody = new Float64Array(3 * 16);
    const ringBody = new Float64Array(3 * 8);
    for (let j = 0; j < 8; j++) {
        const radius = T.ringRadii[j < 4 ? 0 : 1];
        const angle = (j < 4 ? j : j - 4 + 0.5) * (Math.PI / 2);
        ringBody[j * 3] = radius * Math.cos(angle);
        ringBody[j * 3 + 1] = 0.02;
        ringBody[j * 3 + 2] = radius * Math.sin(angle);
    }
    // [dt, speed]: doubles live in a typed array (a closure's `let` boxes each store).
    const frame = new Float64Array(2);
    let current = 0;
    let pending = false;
    let cut = null;
    let restart = true;
    let ready = false;
    let hasPrevious = false;
    let pathIndex = -1;
    let flickerSafe = false;
    let disposed = false;

    setCarBox(carBox);
    setEye(eye);
    // Lit until the first run: a read before it (the first onboard frame, the
    // warm-up's compile binding a target) sees no shade rather than black.
    clearState(0);
    clearState(1);

    /**
     * The car's body-frame box for the self-reject (descriptors.bounds); null
     * restores the default. Read by component, never through three's
     * Vector3.fromArray. carDescriptors has built every vector as a fresh
     * literal (packed doubles) since car wave 4 (F-1); reading by component is
     * defence in depth: fromArray also reads every Matrix4's elements
     * (setFromMatrixColumn), and once its optimised code has seen a generic
     * (PACKED_ELEMENTS) array, V8 turns each matrix it reads generic, and from
     * there every Matrix4 in the game boxes its doubles (+70 KB of garbage a
     * frame, measured 01.10).
     */
    function setCarBox(next) {
        const source = next ?? SHADE_CAR_BOX;
        const min = source.min;
        const max = source.max;
        box.min.set(min[0], min[1], min[2]);
        box.max.set(max[0], max[1], max[2]);
        sampleUniforms.uBoxMin.value.copy(box.min);
        sampleUniforms.uBoxMax.value.copy(box.max);
    }

    /** The design eye (body frame) the grid is laid out around; must match the cockpit group's. */
    function setEye(next) {
        designEye.set(next?.x ?? DESIGN_EYE_BODY.x, next?.y ?? DESIGN_EYE_BODY.y, next?.z ?? DESIGN_EYE_BODY.z);
        // Cockpit group → body: x and z turn about the design eye.
        for (let row = 0; row < 4; row++) {
            for (let col = 0; col < 4; col++) {
                const k = (row * 4 + col) * 3;
                gridBody[k] = designEye.x - (G.x0 + ((col + 0.5) / 4) * (G.x1 - G.x0));
                gridBody[k + 1] = designEye.y + G.rimY;
                gridBody[k + 2] = designEye.z - (G.z0 + ((row + 0.5) / 4) * (G.z1 - G.z0));
            }
        }
    }

    /** One state target to 1 (lit, no guard needed): creation and restarts. Not per frame. */
    function clearState(index) {
        const previousTarget = renderer.getRenderTarget();
        renderer.getClearColor(scratch.clearColor);
        const previousAlpha = renderer.getClearAlpha();
        renderer.setRenderTarget(states[index]);
        renderer.setClearColor(0xffffff, 1);
        renderer.clear(true, false, false);
        renderer.setClearColor(scratch.clearColor, previousAlpha);
        renderer.setRenderTarget(previousTarget);
    }

    /**
     * Frame paths only (D9): live, launch and replay frames, never the
     * warm-up or a photo. Arms the next render().
     *
     * @param {number} frameDt
     * @param {ShadeProbeContext} [ctx]
     */
    function step(frameDt, ctx) {
        if (disposed || !(frameDt > 0)) return;
        frame[0] = Math.min(frameDt, 0.25);
        frame[1] = Math.abs(finiteOr(ctx?.speed, 0));
        if (ctx?.cut !== undefined && ctx.cut !== cut) {
            if (cut !== null) invalidate();
            cut = ctx.cut;
        }
        pending = true;
    }

    /**
     * After composer.render() / lightweightAa.render(): the maps and their
     * matrices are this frame's. Two draws, into 10×10 and 4×5 targets, only
     * after a step().
     *
     * @param {ShadeProbeContext} ctx
     * @returns {boolean} Whether it ran
     */
    function render(ctx) {
        if (disposed || !pending || !ctx?.carBodyMatrix) return false;
        pending = false;
        let lights = ctx.shadowLights ?? NONE;
        if (!ctx.shadowLights && ctx.shadowLight) {
            SINGLE[0] = ctx.shadowLight;
            lights = SINGLE;
        }
        bindMap(lights[0] ?? null, sampleUniforms.uMap0, sampleUniforms.uShadow0, sampleUniforms.uMapInfo0);
        bindMap(lights[1] ?? null, sampleUniforms.uMap1, sampleUniforms.uShadow1, sampleUniforms.uMapInfo1);

        const body = ctx.carBodyMatrix;
        scratch.bodyFromWorld.copy(body).invert();
        sampleUniforms.uBodyFromWorld.value.copy(scratch.bodyFromWorld);
        sunToBody(ctx.sunDir, scratch.bodyFromWorld.elements, scratch.sun);
        setInverse(sampleUniforms.uSunBodyInv.value, scratch.sun);

        // The frame's travel, from the last run to this one: the shutter, and
        // the step ahead to where the next frame reads this run.
        const car = scratch.car.setFromMatrixPosition(body);
        travelFrom(scratch.travel, car, scratch.previousCar);
        const lens = ctx.camera ? scratch.lens.setFromMatrixPosition(ctx.camera.matrixWorld) : scratch.lens.copy(car);
        travelFrom(scratch.lensTravel, lens, scratch.previousLens);
        scratch.previousCar.copy(car);
        scratch.previousLens.copy(lens);
        hasPrevious = true;
        // The car's shutter spans its speed's 1/60 s (along its heading after a
        // restart); the lens's its own camera's (a trackside camera: none).
        shutterOf(sampleUniforms.uShutter.value, scratch.travel, frame[1] * T.minShutterSeconds, body.elements);
        shutterOf(sampleUniforms.uLensShutter.value, scratch.lensTravel, (scratch.lensTravel.length() / frame[0]) * T.minShutterSeconds, null);
        sampleUniforms.uLensPoint.value.copy(lens).add(scratch.lensTravel);

        // Grid cells and the ground ring, body frame → world, one travel on.
        transformPoints(body.elements, gridBody, grid, scratch.travel);
        transformPoints(body.elements, ringBody, ring, scratch.travel);
        sampleUniforms.uPathCount.value = fillPath(car, lights);
        const step4 = stepUniform.value;
        // The cascades carry the sun's shadow.intensity (csm.js syncs it).
        step4.w = shadowIntensityOf(lights[0] ?? lights[1] ?? null);
        SINGLE[0] = null;

        step4.x = frame[0];
        step4.y = restart ? 1 : 0;
        step4.z = flickerSafe ? 1 : 0;
        restart = false;

        const previousTarget = renderer.getRenderTarget();
        const next = 1 - current;
        quad.material = sampleMaterial;
        renderer.setRenderTarget(samples);
        quad.render(renderer);
        stateMaterial.uniforms.uPrevState.value = states[current].texture;
        quad.material = stateMaterial;
        renderer.setRenderTarget(states[next]);
        quad.render(renderer);
        renderer.setRenderTarget(previousTarget);
        current = next;
        ready = true;
        return true;
    }

    function bindMap(light, map, matrix, info) {
        const shadow = light?.shadow ?? null;
        const texture = shadow?.map?.texture ?? null;
        map.value = texture;
        if (!texture) {
            info.value.set(1, 1, 0, 0);
            return;
        }
        matrix.value = shadow.matrix;
        info.value.set(1 / shadow.mapSize.x, 1 / Math.max(shadow.camera.far - shadow.camera.near, 1e-3), shadow.bias, 1);
    }

    function travelFrom(out, now, before) {
        out.subVectors(now, before);
        if (!hasPrevious || out.lengthSq() > T.maxShutter * T.maxShutter) out.set(0, 0, 0);
    }

    /**
     * The next second of the path ahead, capped at the maps' coverage, at the
     * car's lateral offset and rim height: PATH_POINTS points bounding the
     * look-ahead intervals. Returns the point count (0 without a path).
     */
    function fillPath(car, lights) {
        if (!track || !(track.count > 1)) return 0;
        const index = nearestIndex(car);
        const lateral = (car.x - track.xs[index]) * track.nx[index] + (car.z - track.zs[index]) * track.nz[index];
        const next = (index + 1) % track.count;
        const dx = track.xs[next] - track.xs[index];
        const dz = track.zs[next] - track.zs[index];
        const length = Math.hypot(dx, dz) || 1;
        heading[0] = dx / length;
        heading[1] = dz / length;
        heading[2] = 0;
        for (let i = 0; i < lights.length; i++) coverage(lights[i], car, heading);
        const distance = Math.min(Math.max(frame[1], T.minLookAheadSpeed) * T.lookAheadSeconds, heading[2]);
        if (!(distance > 0.5)) return 0;
        const rim = designEye.y + G.rimY;
        for (let j = 0; j < PATH_POINTS; j++) {
            const along = index + ((j / T.pathIntervals) * distance) / track.spacing;
            const i0 = Math.floor(along) % track.count;
            const i1 = (i0 + 1) % track.count;
            const a = along - Math.floor(along);
            const nx = track.nx[i0] + (track.nx[i1] - track.nx[i0]) * a;
            const nz = track.nz[i0] + (track.nz[i1] - track.nz[i0]) * a;
            path[j * 3] = track.xs[i0] + (track.xs[i1] - track.xs[i0]) * a + nx * lateral;
            path[j * 3 + 1] = track.ys[i0] + (track.ys[i1] - track.ys[i0]) * a + rim;
            path[j * 3 + 2] = track.zs[i0] + (track.zs[i1] - track.zs[i0]) * a + nz * lateral;
        }
        return PATH_POINTS;
    }

    /** The track point nearest the car: a local search from the last one, a full scan when lost. */
    function nearestIndex(car) {
        let best = pathIndex >= 0 ? scanNearest(track, car, pathIndex - 64, 129, near) : -1;
        if (best < 0 || near[0] > 25 * 25) {
            best = scanNearest(track, car, 0, track.count, near);
        }
        pathIndex = best;
        return best;
    }

    /**
     * Compiles both passes (the warm-up), without stepping. Returns the
     * materials for the caller's parallel-compile wait.
     *
     * @returns {THREE.ShaderMaterial[]}
     */
    function compile() {
        if (disposed) return [];
        // Bound to one of its own targets: three keys the program by the
        // target's colour space, so this is the variant render() links. The
        // target holds its lit clear; compiling draws nothing into it.
        const previous = renderer.getRenderTarget();
        renderer.setRenderTarget(states[0]);
        renderer.compile(compileScene, compileCamera);
        renderer.setRenderTarget(previous);
        return [sampleMaterial, stateMaterial];
    }

    /**
     * Restarts every filter on the next run (cuts, teleports, a return from
     * idle) and makes the state lit until then: the frame drawn before that run
     * reads no shade rather than another place's. Not per frame.
     */
    function invalidate() {
        restart = true;
        hasPrevious = false;
        pathIndex = -1;
        if (ready && !disposed) {
            clearState(current);
        }
        ready = false;
    }

    /** Flicker-safe (D10): the guard is held at 1 (the cockpit, the lens). */
    function setFlickerSafe(enabled) {
        flickerSafe = enabled === true;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        samples.dispose();
        for (const rt of states) rt.dispose();
        sampleMaterial.dispose();
        stateMaterial.dispose();
        // Not quad.dispose(): three's FullScreenQuad geometry is one shared triangle.
    }

    return {
        /** The state after the last run (the grid in rows 1–4): the cockpit reads it the next frame. */
        get grid() { return states[current].texture; },
        /** The same texture: its texel (0, 0) is the lens texel (A: what a veil should use). */
        get lens() { return states[current].texture; },
        get flickerSafe() { return flickerSafe; },
        /** Whether a run since the last restart has written the state (until then it reads lit). */
        get ready() { return ready; },
        /** The current render targets, for readback in tests and DEV tools (not per frame). */
        get targets() { return { state: states[current], samples }; },
        /** The format the targets use ('half' or the RGBA8 fallback 'byte'). */
        format: float ? 'half' : 'byte',
        step,
        render,
        compile,
        invalidate,
        setFlickerSafe,
        setCarBox,
        setEye,
        dispose,
    };
}

/**
 * The player's car for the self-reject, body frame: cockpitLighting's
 * CAR_SHADOW_BOX (not imported: the lighting module imports this one).
 */
const SHADE_CAR_BOX = Object.freeze({ min: Object.freeze([-0.9, 0, -2.35]), max: Object.freeze([0.9, 0.99, 2.8]) });
const SINGLE = [null];
const NONE = Object.freeze([]);

/** The index nearest (x, z) among `span` points from `from` (wrapping); its squared distance in out[0]. */
function scanNearest(track, car, from, span, out) {
    const count = track.count;
    const x = car.x;
    const z = car.z;
    let best = -1;
    out[0] = Infinity;
    for (let k = 0; k < span; k++) {
        const i = (((from + k) % count) + count) % count;
        const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
        if (d < out[0]) {
            out[0] = d;
            best = i;
        }
    }
    return best;
}

/** out[i] = the affine matrix `e` (column-major) applied to points[i], plus `offset`, for every xyz triple. */
function transformPoints(e, points, out, offset) {
    for (let k = 0; k < points.length; k += 3) {
        const x = points[k];
        const y = points[k + 1];
        const z = points[k + 2];
        out[k] = e[0] * x + e[4] * y + e[8] * z + e[12] + offset.x;
        out[k + 1] = e[1] * x + e[5] * y + e[9] * z + e[13] + offset.y;
        out[k + 2] = e[2] * x + e[6] * y + e[10] * z + e[14] + offset.z;
    }
}

/**
 * out = the shutter: `travel`, at least `minLength` long; with no travel (a
 * restart, or parked) along the body's +Z (`e` = world from body), or none
 * without `e`.
 */
function shutterOf(out, travel, minLength, e) {
    const length = travel.length();
    if (length >= minLength) {
        out.copy(travel);
    } else if (length > 1e-4) {
        out.copy(travel).multiplyScalar(minLength / length);
    } else if (e === null) {
        out.set(0, 0, 0);
    } else {
        const fx = e[8];
        const fy = e[9];
        const fz = e[10];
        const scale = minLength / (Math.sqrt(fx * fx + fy * fy + fz * fz) || 1);
        out.set(fx * scale, fy * scale, fz * scale);
    }
}

/** out = the unit world direction `sun` (towards the sun) turned into the body frame by `e` (bodyFromWorld). */
function sunToBody(sun, e, out) {
    const sx = sun?.x ?? 0;
    const sy = sun?.y ?? 1;
    const sz = sun?.z ?? 0;
    const x = e[0] * sx + e[4] * sy + e[8] * sz;
    const y = e[1] * sx + e[5] * sy + e[9] * sz;
    const z = e[2] * sx + e[6] * sy + e[10] * sz;
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    out.x = x * scale;
    out.y = y * scale;
    out.z = z * scale;
}

/** out = 1 / v per component, |v| held ≥ 1e-4 with its sign (the slab reciprocal). */
function setInverse(out, v) {
    out.x = 1 / (v.x < 0 ? Math.min(v.x, -1e-4) : Math.max(v.x, 1e-4));
    out.y = 1 / (v.y < 0 ? Math.min(v.y, -1e-4) : Math.max(v.y, 1e-4));
    out.z = 1 / (v.z < 0 ? Math.min(v.z, -1e-4) : Math.max(v.z, 1e-4));
}

function inverse(c) {
    return 1 / (c < 0 ? Math.min(c, -1e-4) : Math.max(c, 1e-4));
}

function finiteOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
}

/**
 * Metres from `car` along the horizontal heading (io[0], io[1]) to the edge
 * of the light's shadow box, in light space (0 when the car is outside it);
 * raises io[2] to it. Doubles cross in the array (a double argument or return
 * boxes when the call is not inlined).
 */
function coverage(light, car, io) {
    const camera = light?.shadow?.camera;
    if (!camera || !light.shadow.map) return;
    const m = camera.matrixWorldInverse.elements;
    const x = m[0] * car.x + m[4] * car.y + m[8] * car.z + m[12];
    const y = m[1] * car.x + m[5] * car.y + m[9] * car.z + m[13];
    if (x < camera.left || x > camera.right || y < camera.bottom || y > camera.top) return;
    const vx = m[0] * io[0] + m[8] * io[1];
    const vy = m[1] * io[0] + m[9] * io[1];
    let t = Infinity;
    if (vx > 1e-6) t = Math.min(t, (camera.right - x) / vx);
    else if (vx < -1e-6) t = Math.min(t, (camera.left - x) / vx);
    if (vy > 1e-6) t = Math.min(t, (camera.top - y) / vy);
    else if (vy < -1e-6) t = Math.min(t, (camera.bottom - y) / vy);
    if (t > io[2]) io[2] = t;
}

// ── CPU twin (selftests, tuning) ───────────────────────────────────────────

/**
 * The look-ahead samples as the sample pass takes them: interval j of
 * `reach` metres from `from` is the darkest of its taps at
 * from + reach·(j + (q + 0.5)/taps)/intervals; a tap outside every map
 * (shadeAt < 0) is skipped, an interval with none is −1 (unknown).
 *
 * @param {(metres: number) => number} shadeAt  Lit fraction at a path metre, −1 outside every map
 * @param {number} from
 * @param {number} reach
 * @param {Float64Array|number[]} out  T.pathIntervals long
 * @returns {Float64Array|number[]} out
 */
export function lookAheadSamples(shadeAt, from, reach, out) {
    for (let j = 0; j < T.pathIntervals; j++) {
        let darkest = -1;
        for (let q = 0; q < T.intervalTaps; q++) {
            const s = shadeAt(from + (reach * (j + (q + 0.5) / T.intervalTaps)) / T.pathIntervals);
            if (s >= 0) darkest = darkest < 0 ? s : Math.min(darkest, s);
        }
        out[j] = darkest;
    }
    return out;
}

/**
 * The look-ahead count: dips (lit > litAbove → dark < darkBelow) along the
 * samples, the first sample setting the start state; negative = unknown.
 *
 * @param {ArrayLike<number>} samples
 * @returns {number}
 */
export function countDips(samples) {
    let state = -1;
    let dips = 0;
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        if (s < 0) continue;
        if (state < 0) {
            state = s < T.darkBelow ? 1 : 0;
        } else if (state === 0 && s < T.darkBelow) {
            state = 1;
            dips++;
        } else if (state === 1 && s > T.litAbove) {
            state = 0;
        }
    }
    return dips;
}

/** A grid cell's state as the cleared target holds it (lit, rising at 1). */
export function createProbeCell() {
    return { ema: 1, rate: 0, rising: true, extreme: 1, ground: 1 };
}

/** The dip-rate guard, as the GLSL computes it. */
export function rateGuard(rate) {
    return smoothstep(T.rateGuardFrom, T.rateGuardTo, rate);
}

/**
 * One grid cell and the lens texel for one run, as the state pass runs them.
 * `cell` = {ema, rate, rising, extreme, ground}; `lens` = {guard, eased};
 * mutated (createProbeCell() makes a fresh cell). The
 * cell's EMA takes the look-ahead guard the previous run wrote (the grid
 * texels read the lens texel of the last state); the cockpit's read takes
 * this run's.
 *
 * @returns {{world: number, guard: number, raw: number}}
 */
export function stepProbeReference(cell, lens, { raw, dips, dt, flickerSafe = false, restart = false, ground = 1, lensRaw = 1 }) {
    const ease = (tau) => (restart ? 1 : 1 - Math.exp(-dt / tau));
    const safe = flickerSafe ? 1 : 0;
    const previousGuard = lens.guard;
    const target = dips >= T.dips ? 1 : 0;
    lens.guard += (target - lens.guard) * ease(target > lens.guard ? T.guardOn : T.guardOff);
    lens.eased += (lensRaw - lens.eased) * ease(lensRaw > lens.eased ? T.lensRise : T.lensFall);
    let rate = Math.min(cell.rate, T.rateScale) * Math.exp(-dt / T.rateTau);
    let rising = cell.rising;
    let extreme = cell.extreme;
    if (restart) {
        rising = true;
        extreme = raw;
        rate = 0;
    } else if (rising) {
        extreme = Math.max(extreme, raw);
        if (extreme - raw > T.rateSwing) {
            rising = false;
            extreme = raw;
            rate += 1;
        }
    } else {
        extreme = Math.min(extreme, raw);
        if (raw - extreme > T.rateSwing) {
            rising = true;
            extreme = raw;
        }
    }
    rate = Math.min(rate, T.rateScale);
    const guard = Math.max(previousGuard, safe, rateGuard(rate));
    cell.ema += (raw - cell.ema) * ease(T.emaBase + T.emaGuard * guard);
    cell.ground += (ground - cell.ground) * ease(T.ringTau);
    cell.rate = rate;
    cell.rising = rising;
    cell.extreme = extreme;
    // The cockpit's read (cockpitShadeWorld): this run's lens guard over the new cell.
    const read = Math.max(lens.guard, safe, rateGuard(rate));
    return { world: raw + (cell.ema - raw) * read, guard: read, raw };
}

/**
 * The raw shade as the shutter takes it: `taps` points over `shutter` metres
 * ending at `at`, a point outside every map counted lit.
 *
 * @param {(metres: number) => number} shadeAt
 * @param {number} at
 * @param {number} shutter  max(the frame's travel, minShutterSeconds of it)
 * @returns {number}
 */
export function shutterShade(shadeAt, at, shutter) {
    let lit = 0;
    for (let k = 0; k < T.shutterTaps; k++) {
        const s = shadeAt(at + shutter * ((k + 0.5) / T.shutterTaps - 1));
        lit += s < 0 ? 1 : s;
    }
    return lit / T.shutterTaps;
}

/**
 * CPU twin of the self-reject: metres along `l` (body frame, towards the
 * sun) from body point `o` to where the ray leaves the box, 0 when it does
 * not cross it ahead.
 */
export function carBoxExit(o, l, min, max) {
    let near = -Infinity;
    let far = Infinity;
    for (let axis = 0; axis < 3; axis++) {
        const inv = inverse(l[axis]);
        const t0 = (min[axis] - o[axis]) * inv;
        const t1 = (max[axis] - o[axis]) * inv;
        near = Math.max(near, Math.min(t0, t1));
        far = Math.min(far, Math.max(t0, t1));
    }
    return far > Math.max(near, 0) ? far : 0;
}

function smoothstep(edge0, edge1, x) {
    const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
    return t * t * (3 - 2 * t);
}
