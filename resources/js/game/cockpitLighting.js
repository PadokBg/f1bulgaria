import * as THREE from 'three';
import { COCKPIT_OPENING, DESIGN_EYE_BODY, ONBOARD_EYE } from './cockpitFraming.js';
// Step 7 W2.1: the coverage blending and the twill are in the shared leaf
// (Game switches the mask, carFinish.js prints the P26's carbon with the twill).
import { COVERAGE_BLENDING, TWILL_ALBEDO_MEAN, createTwillTexture } from './cockpitShared.js';
import { HALO_MAX_FULL, HALO_MAX_LOW, HALO_SUN_SPREAD, haloVisibility } from './haloOccluders.js';
import { TUNNEL_LIGHT } from './tunnelLight.js';

// Re-exported for scripts/game/car/pov/harness.js (the car pipeline's POV
// tool), which reads it from this module's namespace (LIGHTING.setCoverageMask);
// Game.js imports it from cockpitShared.js. Delete this line only once that
// harness does too: cockpit-selftest's transition note does not know it.
export { setCoverageMask } from './cockpitShared.js';

/**
 * Lit shading for the camera-space cockpit.
 *
 * The cockpit draws with depthTest off in painter's order, so three's lit
 * materials are the wrong tool: CSM would patch them with cascades that
 * contain the car's own shadow proxy, every fragment would pay for the scene's
 * spot pool, and the tub could never shadow the wheel. Instead one small
 * non-raw ShaderMaterial family reads a light rig that Game fills once per
 * frame (sun, hemisphere, night fill, floodlights, tunnel, wet) and shades:
 *
 *   - diffuse: albedo x (key + fill + floodlights + hemisphere/sky ambient) / pi,
 *     on three's radiance scale so the cockpit sits in the same light as the
 *     GLB around it. The key and floodlights pass the analytic tub-opening
 *     test (a moving sun patch); wheel parts also take the gloves' shadow;
 *   - specular: GGX key/floodlight lobes, a clear coat, Kajiya-Kay fibre
 *     highlights on twill carbon, capped Charlie sheen on fabric;
 *   - reflection: a sky gradient with tub and driver occlusion, so surfaces
 *     facing the eye reflect the dark suit and visor instead of turning milky.
 *
 * Every direction is transformed on the CPU once per frame (view space for
 * shading, cockpit-group space for the opening test, glove space for the hand
 * shadow), so the shaders do no per-pixel matrix work beyond one reflection.
 *
 * lowPower moves diffuse and the sky reflection into the vertex shader
 * (Gouraud) and keeps only the opening tests (the key; the floodlight at
 * night, skipped by a uniform branch by day), the twill albedo and the label
 * map per fragment; no direct specular and no derivatives.
 *
 * The wheel's printed panel can carry a material mask in its canvas alpha
 * (COCKPIT_PANEL_MASK): 1 is lacquered twill, 0.5 the matte printed switch
 * plate, which loses the clear coat, the weave and the fibre highlight and
 * takes a rough base reflection (PANEL_PLATE) on both tiers.
 *
 * Virtual parts (the camera-space wheel, gloves and sleeves) take their light
 * at the physical wheel's depth along their sight lines from the NOMINAL eye
 * (uEyeGroup), never the live camera: head motion must not move a shadow
 * across a wheel that is locked to the chassis.
 *
 * All lit materials are toneMapped: the composer and lightweightAa paths
 * ignore the flag (OutputPass tone-maps the target) and the direct lowPower
 * path tone-maps in the shader, so the cockpit sees the same exposure and
 * Neutral curve on every path.
 *
 * Living cockpit (HANDS, visor spec F4), two opt-ins for the tear-off's free
 * glove, both inert at rest:
 *   - COCKPIT_SMEAR (createSurfaceMaterial `smear`, only on
 *     materials.get('fabricFree')): the post blur skips cockpit layers
 *     (coverage alpha), so a hand sweeping to the visor smears in the vertex
 *     stage. Vertices whose normal faces away from the per-material uSmear
 *     (view space, half the hand's frame displacement) trail by its part
 *     across their sight line and fade by up to 65% alpha, in proportion to
 *     how far that moves them on screen (SMEAR_FADE). uSmear = 0 draws
 *     exactly the plain program's pixels.
 *   - uHandSides (shared, desktop hand shadow): per-glove multiplier of the
 *     shadow the gloves cast on the wheel, x left, y right; the tear-off
 *     fades the left one out while that hand is off the wheel.
 *
 * Cockpit shadows (ultra U2, U-SHADOW), all opt-in through setLowShading's
 * object form ({low, tier, visualsV2, glsl}; cockpitShadowFeatures). Their
 * GLSL is not in this module: Game loads it lazily (cockpitShadeProbe.js
 * COCKPIT_SHADOW_GLSL) and it is injected at fixed anchors (SHADOW_INJECTION),
 * so the boolean form, the rescue tier R and a phone without the flag compile
 * exactly the pre-wave source:
 *   - S0 (CPU, every tier with a rig.cloudK): the sun part of the key is
 *     dimmed by the road's cloud shadow at the car.
 *   - S1 COCKPIT_HALO (HALO_MAX 11 per pixel, 6 Gouraud): the halo and
 *     helmet (haloOccluders.js, from the car's descriptors) shade the sun
 *     part of the key along uSunDirGroup, the sun before the tunnel blend,
 *     weighted by uSunShare. The helmet follows the live head.
 *   - S3 COCKPIT_SHADE_PROBE (desktop): world shadows from cockpitShadeProbe
 *     (bridges, gantries, trees, the tunnel), flash-guarded, folded into the
 *     same sun visibility.
 *   - S4 COCKPIT_FILL: the key's bounce follows the ground ring's shade, the
 *     sky part dims under tagged overhead structures (CPU), and shade reads
 *     more saturated (bluer).
 *   - S5 COCKPIT_WORLD_LOW (phones, visualsV2): one 2×2 tap into the sun map
 *     past the car's own box, and a per-vertex ground ring.
 *   - P0 (rig.tunnelLit): the cockpit's tunnel light is today's scaled by
 *     the ratio the lit bore's world darkens by (TUNNEL_LIT), its lamps the LED's.
 *   - D6 (rig.weatherLit): the atmosphere dims the wet sun; no second loss.
 */

/**
 * Artistic constants, shared by the shaders (as uniforms), the per-frame rig
 * reduction and the CPU reference.
 */
export const LIGHT_TUNING = Object.freeze({
    /** Share of the open sky's irradiance that reaches into the tub opening. */
    skyOpenness: 1,
    /**
     * Irradiance floor: with the palette's lifted darks it keeps 90% of the
     * visible dark surface above ~0.07 before tone mapping by day (out of
     * Neutral's steep toe) and outlines alive in the darkest night corner.
     * Live-tunable: materials.setTuning({ ambientFloor }).
     */
    ambientFloor: 0.5,
    /**
     * Chroma kept in the ambient: the tub mostly sees light bounced off the
     * car, the driver and the asphalt.
     */
    ambientSaturation: 0.35,
    /** Key light bounced back up into the tub by asphalt, bodywork and suit. */
    bounce: 0.6,
    /**
     * Share of the floor's colour taken from the sky's hue: what the sun does
     * not reach is lit by the sky, so shade reads cool. Only a little: Neutral
     * subtracts the smallest channel, so in its toe a blue floor (0.6 until W7)
     * showed the darks as navy, red at a third of blue. Luminance is kept.
     */
    floorSkyTint: 0.15,
    /**
     * At night the towers light the track, not the cockpit well: the tub gets
     * this share of the stadium's ambient (hemisphere, sky, key bounce). With
     * the shielded key a Singapore cockpit sits ~2 stops under Monza by day on
     * screen (carbon; ~1 stop on the gloves), and cool. The world itself is
     * authored only ~half a stop darker at night, so a physical 5-6 stop drop
     * would turn the cockpit black against the lit track; the floor stays, so
     * the darks keep out of Neutral's toe instead of going navy.
     */
    nightAmbient: 0.4,
    /** Overall multiplier on incident light (1 = the world's own scale). */
    lightGain: 1,
    /**
     * Floodlights: the car's bodywork and the driver shield the cockpit from
     * most of a head's cone, and 440 cd straight overhead would clip.
     */
    spotShield: 0.35,
    /** Luminance cap of the aggregated floodlight key. */
    floodCap: 2.4,
    /** Seconds; eases floodlight pools in and out without popping. */
    floodSmoothing: 0.15,
    /** Seconds; eases light colours through tunnel portals and weather. */
    colourSmoothing: 0.12,
    /** Seconds; eases the tunnel hand-over, so a raw portal flag cannot snap the key. */
    tunnelSmoothing: 0.2,
    /**
     * Seconds without an update (the cockpit hidden in chase view) after which
     * the next frame snaps to the current light instead of easing from stale.
     */
    staleAfter: 0.5,
    /** Warm overhead tunnel lamp irradiance (linear RGB). No pulse: WCAG 2.3.1. */
    tunnelKey: Object.freeze([1.3, 1.16, 0.98]),
    /** Warm bounce inside the tunnel (linear RGB). */
    tunnelAmbient: Object.freeze([0.75, 0.68, 0.58]),
    /** Key light lost to rain cloud at full wet. */
    wetKeyLoss: 0.25,
    /**
     * At night the key is nightLights' aggregate of the floodlights (70% of the
     * day sun): the bodywork shields the tub from most of the towers, so the
     * interior takes less of it than the car's outside does.
     */
    nightKeyShield: 0.7,
    /** Dark suit and visor seen in reflections that point back at the driver. */
    driverAlbedo: 0.03,
    /** Carbon seen in reflections that point into the tub. */
    tubAlbedo: 0.1,
    /** Penumbra multiplier of the key at night (an aggregate of floodlights). */
    nightPenumbra: 3,
    /** Penumbra multiplier of the floodlight key. */
    floodPenumbra: 3,
    /** Penumbra multiplier of the reflection openness. */
    reflectionPenumbra: 4,
    /** Strength of the gloves' shadow on the wheel (desktop). */
    handShadow: 0.65,
    /**
     * The camera-space wheel, gloves and sleeves are drawn 0.62 m out and
     * scaled to their apparent size; the real wheel (the P26 `controls`
     * node, centre at FIA X 1190) sits 0.30 m ahead of the design eye, 0.18 m
     * behind the opening's front edge. Their light is tested along the same
     * sight lines with the wheel plane moved this far (m) behind the fitted
     * front edge, so they pass in and out of the coaming's shadow where the
     * real ones would, clear of the corner where the opening narrows.
     * Live-tunable: materials.setTuning({ wheelSetback }).
     */
    wheelSetback: 0.18,
    /** Share of the eye-to-wheel distance used before a wheel is known. */
    wheelPlacement: 0.4,
    /**
     * S4: share of the sky ambient lost under a tagged overhead structure
     * (gantry, footbridge, crossover); only the part above the car is hidden.
     * Live-tunable: materials.setTuning({ worldShadeSky }).
     */
    worldShadeSky: 0.3,
    /**
     * S4: chroma kept in the ambient where the sun is shaded (ambientSaturation
     * in the open): shade under a bridge is lit by a 15 000 K sky and reads
     * bluer. 0.65 until W7: with it even grey carbon read blue/red 1.66 on
     * screen under the trees of the Red Bull Ring (1.58 now).
     * Live-tunable: materials.setTuning({ worldShadeSaturation }).
     */
    worldShadeSaturation: 0.5,
});



/**
 * Which U2 shadow features one shading tier runs (the plan's tier matrix).
 * `shading` is setLowShading's argument: the boolean (the pre-wave call, which
 * adds nothing) or {low, tier, visualsV2, glsl}. The GLSL comes with the
 * bundle Game loads lazily (cockpitShadeProbe.js COCKPIT_SHADOW_GLSL); without
 * it nothing compiles differently. The rescue tier R adds nothing; phones get
 * the Gouraud halo, the sun-map tap and the per-vertex fill only with
 * visualsV2; every desktop tier gets the halo and the shade probe. S0 is
 * CPU-only: every tier but a phone without the flag. lowPower forces the
 * Gouraud variant, as before.
 *
 * @param {boolean|{low?: boolean, tier?: string|null, visualsV2?: boolean, glsl?: object|null}|null|undefined} shading
 * @param {boolean} [lowPower]
 * @returns {Readonly<{low: boolean, halo: number, probe: boolean, worldLow: boolean, fill: boolean, cloud: boolean, glsl: object|null}>}
 */
export function cockpitShadowFeatures(shading, lowPower = false) {
    const object = shading !== null && typeof shading === 'object';
    const low = lowPower || (object ? shading.low === true : shading === true);
    const tier = object ? shading.tier : null;
    const v2 = object && shading.visualsV2 === true;
    const glsl = object && shading.glsl && typeof shading.glsl === 'object' ? shading.glsl : null;
    const desktop = glsl !== null && !lowPower && (tier === 'L' || tier === 'M' || tier === 'H' || tier === 'U');
    const phone = glsl !== null && tier === 'P' && v2;
    return Object.freeze({
        low,
        halo: desktop ? (low ? HALO_MAX_LOW : HALO_MAX_FULL) : phone ? HALO_MAX_LOW : 0,
        probe: desktop,
        worldLow: phone,
        fill: desktop || phone,
        cloud: tier !== 'P' || v2,
        glsl: desktop || phone ? glsl : null,
    });
}


/**
 * Surface response per material kind. Numbers are uniforms, so every plain
 * solid kind shares one program per tier; the woven kinds (carbon, tub,
 * panel) add the twill defines and get their own.
 *
 * roughness/f0: GGX base lobe. coat/coatRoughness: clear coat (F0 0.04).
 * wrap: diffuse wrap (fabric scatters past the terminator). sheen/
 * sheenRoughness: Charlie sheen, capped. metalness: F0 from albedo.
 * fibre: Kajiya-Kay strength on twill carbon. handShadow: receives the
 * gloves' shadow. reflection: sky reflection strength. wetDarken: albedo loss
 * when soaked. virtual: drawn at the camera-space wheel's depth, so its light
 * is tested at the physical wheel's depth (uWheelPlacement of the way from
 * the eye, see LIGHT_TUNING.wheelSetback).
 */
export const SURFACES = Object.freeze({
    // Interior carbon is satin: a thin, rough lacquer (clear coat F0 0.04), not a mirror.
    // Woven like the panel (CARBON_TWILL_SCALE), with its fibre strength, so the
    // rolled edge and the paddles continue the face's weave.
    carbon: surface({ roughness: 0.34, f0: 0.04, coat: 0.5, coatRoughness: 0.22, fibre: 2.5, handShadow: 1, virtual: true }),
    rubber: surface({ roughness: 0.72, f0: 0.035, sheen: 0.1, sheenRoughness: 0.65, handShadow: 1, wetDarken: 0.12, virtual: true }),
    controls: surface({ roughness: 0.22, f0: 0.045, handShadow: 1, virtual: true }),
    fabric: surface({ roughness: 1, f0: 0, wrap: 0.4, sheen: 0.45, sheenRoughness: 0.55, reflection: 0, wetDarken: 0.2, virtual: true }),
    // The race suit's sleeves: heavier cloth than the glove's knit. Less wrap
    // and hardly any sheen, so its folds draw and a long arm in the sun does
    // not read as a plaster cast.
    suit: surface({ roughness: 1, f0: 0, wrap: 0.12, sheen: 0.15, sheenRoughness: 0.8, reflection: 0, wetDarken: 0.2, virtual: true }),
    padding: surface({ roughness: 1, f0: 0.02, wrap: 0.25, sheen: 0.3, sheenRoughness: 0.8, reflection: 0.4, wetDarken: 0.15 }),
    trim: surface({ roughness: 0.48, f0: 0.04 }),
    // Anodised aluminium: satin, with a dye-tinted metallic sheen where a
    // skirt or roller facet catches the sky. Face-on the wheel reflects the
    // dark suit, so a mostly metallic response would turn knobs and rollers
    // near-black and melt the bezels into the lifted carbon: enough diffuse
    // stays for their anodised colour to read.
    alloy: surface({ roughness: 0.36, f0: 0.04, metalness: 0.3, handShadow: 1, virtual: true }),
    tub: surface({ roughness: 0.45, f0: 0.04, coat: 0.3, coatRoughness: 0.28, fibre: 2.2 }),
    panel: surface({ roughness: 0.36, f0: 0.04, coat: 0.5, coatRoughness: 0.2, fibre: 2.5, handShadow: 1, virtual: true }),
});

/**
 * Repeats of the 128-texel twill tile (16 tows) per wheel-local metre: a tow
 * is 2.6 model mm, which reads as 3K 2x2 twill at the wheel's scale.
 */
export const TWILL_REPEATS_PER_METRE = 24.17;

/**
 * Twill repeats per panel UV unit on the 0.36 x 0.253 m face (cockpitWheel
 * PANEL_BOUNDS, 512:360): TWILL_REPEATS_PER_METRE on both axes.
 */
export const PANEL_TWILL_SCALE = Object.freeze([8.7, 6.12]);

/**
 * Twill repeats per UV unit on the woven 'carbon' kind (wheel shell rolled
 * edge, paddles), whose UVs are wheel-local metres: the same weave density as
 * the printed face it meets.
 */
export const CARBON_TWILL_SCALE = Object.freeze([TWILL_REPEATS_PER_METRE, TWILL_REPEATS_PER_METRE]);

/**
 * The matte printed switch plate on a masked panel (COCKPIT_PANEL_MASK, canvas
 * alpha 0.5): the base GGX roughness it takes instead of the lacquer's, and
 * the share of the Gouraud sky reflection it keeps on low power (which has no
 * per-pixel roughness). Both lose the clear coat entirely.
 */
export const PANEL_PLATE = Object.freeze({ roughness: 0.62, gouraudReflection: 0.45 });

/**
 * The cockpit opening the sun reaches the tub through, in cockpit-group
 * metres (design eye at the origin, looking down -Z), fitted to the P26 edge
 * (cockpitFraming COCKPIT_OPENING): a rim plane height + slope * z through
 * the coaming, a front edge rounded over `rounding` metres into the side
 * edges at ±halfWidth, and the rear end of the coaming beside the helmet
 * (5 cm ahead of the design eye on the P26), where the headrest's ramp, the
 * headrest and the driver take over as occluders. The shell may declare its
 * own with materials.setTubOpening().
 */
/** How far above the fitted rim plane an edge point may lie and still be coaming (m). */
const COAMING_TOLERANCE = 0.003;

export const TUB_OPENING = fitTubOpening(COCKPIT_OPENING, DESIGN_EYE_BODY);

/**
 * Default glove shadow proxy in steering-wheel-local metres, mirrored in x:
 * one ellipsoid a little inside each glove's bounds (cockpitHands, measured),
 * so the soft edge does not reach past the fingers.
 */
export const HAND_PROXY = Object.freeze({
    center: Object.freeze([0.228, -0.02, 0.058]),
    radii: Object.freeze([0.045, 0.08, 0.042]),
});

/**
 * COCKPIT_SMEAR (the tear-off's free glove). Only the part of uSmear across
 * each vertex's sight line blurs: motion along it (a hand reaching away from
 * the eye) moves no pixel. That screen-plane motion, as NDC of the half
 * frame height per half frame (projectionMatrix[1][1] times the angle), fades
 * the trailing side in over [from, to] (1080p: ~4 to ~43 px per frame; an
 * 812x375 phone: ~1.5 to ~15), by at most `alpha`. So a glove crawling onto
 * the grip stays solid and the fade follows its speed, never a switch.
 */
export const SMEAR_FADE = Object.freeze({ from: 0.004, to: 0.04, alpha: 0.65 });

const SHARED = /* glsl */`
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform vec3 uFillDir;
uniform vec3 uFillColor;
uniform vec3 uFloodDir;
uniform vec3 uFloodColor;
uniform vec3 uUpDir;
uniform vec3 uBackDir;
uniform vec3 uAmbientUp;
uniform vec3 uAmbientDown;
uniform vec3 uSkyRadiance;
uniform vec3 uHorizonRadiance;
uniform vec3 uGroundRadiance;
uniform vec3 uDriverRadiance;
uniform vec3 uTubRadiance;
uniform float uLightGain;
uniform float uWet;
uniform mat4 uGroupFromView;
uniform vec3 uKeyDirGroup;
uniform vec3 uFloodDirGroup;
uniform vec3 uEyeGroup;
uniform float uWheelPlacement;
uniform vec4 uTubRim;
uniform vec4 uTubWidth;
uniform vec3 uPenumbra;
uniform vec4 uSurfaceA;
uniform vec4 uSurfaceB;
uniform vec4 uSurfaceC;
uniform vec4 uSurfaceD;

float cockpitWrap( const in float nl, const in float wrap ) {
	return max( ( nl + wrap ) / ( 1.0 + wrap ), 0.0 );
}

// Hemisphere + sky irradiance (floor included) for a view-space normal.
vec3 cockpitAmbient( const in vec3 n ) {
	return mix( uAmbientDown, uAmbientUp, 0.5 + 0.5 * dot( n, uUpDir ) );
}

// Does a ray from p (cockpit-group space) towards l leave through the cockpit
// opening? The rim is the plane y = uTubRim.x + uTubRim.y * z, bounded by the
// front edge (uTubRim.z, straight across +-uTubWidth.w), rounded over
// uTubWidth.x metres into the side edges at +-uTubWidth.y, and the rear end
// beside the helmet (uTubRim.w). The penumbra grows with the distance to the
// rim; anything at or above the rim sees the light. uTubWidth.z = 0 turns the
// test off.
float cockpitOpening( const in vec3 p, const in vec3 l, const in float penumbra ) {
	float rim = uTubRim.x + uTubRim.y * p.z;
	float t = max( rim - p.y, 0.0 ) / max( l.y - uTubRim.y * l.z, 1e-3 );
	vec2 q = p.xz + l.xz * t;
	float corner = max( uTubRim.z + uTubWidth.x - q.y, 0.0 ) / uTubWidth.x;
	float halfWidth = uTubWidth.w + ( uTubWidth.y - uTubWidth.w ) * sqrt( max( 1.0 - corner * corner, 0.0 ) );
	float inside = min( min( halfWidth - abs( q.x ), q.y - uTubRim.z ), uTubRim.w - q.y );
	float width = penumbra * ( 0.006 + 0.02 * min( t, 2.0 ) );
	float lit = smoothstep( - width, width, inside );
	lit = mix( lit, 1.0, smoothstep( rim - 0.02, rim + 0.005, p.y ) );
	return mix( 1.0, lit, uTubWidth.z );
}

// Sky gradient seen along r: ground below the horizon, tub carbon where the
// opening does not reach, the driver's suit and visor behind the eye. A rough
// lobe spreads past the driver's silhouette, so its occlusion is partial.
vec3 cockpitSky( const in vec3 r, const in float open, const in float roughness ) {
	float up = dot( r, uUpDir );
	float blur = 0.06 + 0.6 * roughness;
	vec3 sky = mix( uHorizonRadiance, uSkyRadiance, smoothstep( 0.0, 0.8, up ) );
	vec3 env = mix( uGroundRadiance, sky, smoothstep( - blur, blur, up ) );
	env = mix( uTubRadiance, env, open );
	float driver = smoothstep( - 0.1, 0.5, dot( r, uBackDir ) ) * ( 1.0 - 0.5 * roughness );
	return mix( env, uDriverRadiance, driver );
}

// Split-sum environment BRDF (Karis' analytic fit, as three's DFGApprox).
vec2 cockpitEnvBrdf( const in float nv, const in float roughness ) {
	const vec4 c0 = vec4( - 1.0, - 0.0275, - 0.572, 0.022 );
	const vec4 c1 = vec4( 1.0, 0.0425, 1.04, - 0.04 );
	vec4 r = roughness * c0 + c1;
	float a004 = min( r.x * r.x, exp2( - 9.28 * nv ) ) * r.x + r.y;
	return vec2( - 1.04, 1.04 ) * a004 + r.zw;
}
`;

const VERTEX = /* glsl */`
#include <common>
#include <color_pars_vertex>
${SHARED}
varying vec3 vCockpitGroup;
#ifdef COCKPIT_UV
	varying vec2 vCockpitUv;
#endif
#ifdef COCKPIT_LOW
	// Radiance fits FP16: mediump halves the interpolated bandwidth of the
	// Gouraud terms, the phone tier's main per-fragment traffic.
	varying mediump vec3 vLitAmbient;
	varying mediump vec3 vLitKey;
	varying mediump vec3 vLitFlood;
	varying mediump vec3 vLitEnv;
	varying mediump vec3 vLitAdd;
	#ifdef COCKPIT_PANEL_MASK
		varying mediump vec3 vLitCoat;
	#endif
#else
	varying vec3 vCockpitNormal;
	varying vec3 vCockpitView;
	uniform mat4 uHandFromView;
	varying vec3 vCockpitHand;
#endif
#ifdef COCKPIT_SMEAR
	uniform vec3 uSmear;
	varying float vSmear;
#endif

void main() {
	#include <color_vertex>
	// The normal first: the smear below picks its trailing side by it.
	vec3 n = normalize( normalMatrix * normal );
	vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
	#ifdef COCKPIT_SMEAR
		// Motion smear of the free glove (visor spec F4): the side facing
		// away from the motion trails by uSmear (view space); the fragment
		// fades it, so coverage blending reads it as blur. SMEAR_FADE: only
		// the motion across this vertex's sight line counts, and the fade
		// grows with how far that moves it on screen. Zero at rest.
		vec3 smearRay = normalize( mvPosition.xyz );
		vec3 smearCross = uSmear - smearRay * dot( uSmear, smearRay );
		float smearLength = length( smearCross );
		float smearScreen = smearLength / max( length( mvPosition.xyz ), 1e-4 ) * projectionMatrix[ 1 ][ 1 ];
		float smear = smoothstep( ${SMEAR_FADE.from.toFixed(4)}, ${SMEAR_FADE.to.toFixed(4)}, smearScreen )
			* smoothstep( 0.0, 0.5, - dot( n, smearCross / max( smearLength, 1e-9 ) ) );
		mvPosition.xyz -= smearCross * smear;
		vSmear = smear;
	#endif
	gl_Position = projectionMatrix * mvPosition;
	#ifdef DOUBLE_SIDED
		// Tub panels are only ever seen from inside: light the face that
		// turns to the eye, whatever the fan's winding.
		n = faceforward( n, mvPosition.xyz, n );
	#endif
	// Virtual parts are tested where their physical counterparts sit along
	// the same sight line. The sight lines start at the nominal eye, not the
	// live camera: head motion must not drag the coaming's shadow across a
	// wheel that is locked to the chassis.
	vec3 eye = uEyeGroup;
	vCockpitGroup = eye + ( ( uGroupFromView * mvPosition ).xyz - eye ) * mix( 1.0, uWheelPlacement, uSurfaceD.x );
	#ifdef COCKPIT_UV
		vCockpitUv = uv;
	#endif
	#ifdef COCKPIT_LOW
		vec3 v = normalize( - mvPosition.xyz );
		float wrap = uSurfaceB.x;
		float nv = saturate( dot( n, v ) );
		float coatView = uSurfaceA.z * ( 0.04 + 0.96 * pow( 1.0 - nv, 5.0 ) );
		vLitAmbient = ( cockpitAmbient( n )
			+ uFillColor * cockpitWrap( dot( n, uFillDir ), wrap ) ) * ( 1.0 - coatView );
		// Keyed per fragment by the opening, like the desktop floodlight.
		vLitFlood = uFloodColor * cockpitWrap( dot( n, uFloodDir ), wrap ) * ( 1.0 - coatView );
		vLitKey = uKeyColor * cockpitWrap( dot( n, uKeyDir ), wrap ) * ( 1.0 - coatView );
		// Gouraud sky sheen: lacquer, caps and anodising keep their Fresnel
		// reflection without per-pixel specular. vLitEnv is scaled by F0 in the
		// fragment, where a metal's F0 is its albedo.
		vec3 r = reflect( - v, n );
		float open = cockpitOpening( vCockpitGroup, normalize( mat3( uGroupFromView ) * r ), uPenumbra.z );
		vec2 brdf = cockpitEnvBrdf( nv, uSurfaceA.x );
		vec3 sky = cockpitSky( r, open, uSurfaceA.x ) * uSurfaceC.z;
		vLitEnv = sky * brdf.x;
		vLitAdd = sky * brdf.y;
		vec2 coatBrdf = cockpitEnvBrdf( nv, uSurfaceA.w );
		vec3 coatSky = uSurfaceA.z * cockpitSky( r, open, uSurfaceA.w ) * ( 0.04 * coatBrdf.x + coatBrdf.y );
		#ifdef COCKPIT_PANEL_MASK
			// The mask is per fragment (the plate's edge crosses triangles):
			// the lacquer's reflection travels on its own.
			vLitCoat = coatSky;
		#else
			vLitAdd += coatSky;
		#endif
	#else
		vCockpitNormal = n;
		vCockpitView = mvPosition.xyz;
		vCockpitHand = ( uHandFromView * mvPosition ).xyz;
	#endif
}
`;

const FRAGMENT = /* glsl */`
#include <common>
#include <color_pars_fragment>
${SHARED}
varying vec3 vCockpitGroup;
#ifdef COCKPIT_UV
	varying vec2 vCockpitUv;
#endif
#ifdef COCKPIT_SMEAR
	varying float vSmear;
#endif
#ifdef COCKPIT_TWILL
	uniform sampler2D uTwill;
	uniform vec2 uTwillScale;
#endif
#ifdef COCKPIT_MAP
	uniform sampler2D uMap;
#endif
#ifdef COCKPIT_PANEL_MASK
	// PANEL_PLATE: the matte printed plate's base roughness (desktop) and
	// share of the sky reflection (Gouraud).
	const float PLATE_ROUGHNESS = ${glslFloat(PANEL_PLATE.roughness)};
	const float PLATE_REFLECTION = ${glslFloat(PANEL_PLATE.gouraudReflection)};
#endif
#ifdef COCKPIT_LOW
	varying mediump vec3 vLitAmbient;
	varying mediump vec3 vLitKey;
	varying mediump vec3 vLitFlood;
	varying mediump vec3 vLitEnv;
	varying mediump vec3 vLitAdd;
	#ifdef COCKPIT_PANEL_MASK
		varying mediump vec3 vLitCoat;
	#endif
#else
	varying vec3 vCockpitNormal;
	varying vec3 vCockpitView;
	varying vec3 vCockpitHand;
	uniform vec3 uKeyDirHand;
	uniform vec3 uHandCenter;
	uniform vec3 uHandRadii;
	uniform float uHandStrength;
	// Per glove (x left, y right): 0 while that hand is off the wheel.
	uniform vec2 uHandSides;

	float cockpitGgx( const in float nl, const in float nv, const in float nh, const in float roughness ) {
		float a2 = pow4( roughness );
		float denom = nh * nh * ( a2 - 1.0 ) + 1.0;
		float d = RECIPROCAL_PI * a2 / ( denom * denom );
		float gv = nl * sqrt( a2 + ( 1.0 - a2 ) * nv * nv );
		float gl = nv * sqrt( a2 + ( 1.0 - a2 ) * nl * nl );
		return d * 0.5 / max( gv + gl, EPSILON );
	}

	// Charlie sheen (Estevez & Kulla) with Neubelt visibility, as three's
	// BRDF_Sheen, capped so grazing sun never makes the gloves glow.
	float cockpitSheen( const in float nl, const in float nv, const in float nh, const in float roughness ) {
		float invAlpha = 1.0 / pow2( roughness );
		float sin2h = max( 1.0 - nh * nh, 0.0078125 );
		float d = ( 2.0 + invAlpha ) * pow( sin2h, invAlpha * 0.5 ) / ( 2.0 * PI );
		return min( d * saturate( 1.0 / ( 4.0 * ( nl + nv - nl * nv ) ) ), 0.6 );
	}

	// Soft shadow of the two glove ellipsoids along the key, in glove space.
	float cockpitHandShadow( const in vec3 p, const in vec3 l ) {
		float occlusion = 0.0;
		for ( int i = 0; i < 2; i ++ ) {
			vec3 center = vec3( i == 0 ? - uHandCenter.x : uHandCenter.x, uHandCenter.yz );
			vec3 o = ( p - center ) / uHandRadii;
			vec3 d = normalize( l / uHandRadii );
			float along = - dot( o, d );
			float miss = sqrt( max( dot( o, o ) - along * along, 0.0 ) );
			float present = i == 0 ? uHandSides.x : uHandSides.y;
			occlusion = max( occlusion, present * ( 1.0 - smoothstep( 0.5, 1.15, miss ) ) * smoothstep( 0.0, 0.3, along ) );
		}
		return 1.0 - occlusion * uHandStrength;
	}

	struct CockpitSurface {
		vec3 albedo;
		vec3 f0;
		float roughness;
		float coat;
		float coatRoughness;
		vec3 fibre;
		float aniso;
		float crown;
	};

	// Direct specular + clear coat + sheen for one light of the given irradiance.
	vec3 cockpitLobes( const in vec3 l, const in vec3 irradiance, const in CockpitSurface s, const in vec3 n, const in vec3 v ) {
		float nl = dot( n, l );
		if ( nl <= 0.0 || max3( irradiance ) <= 0.0 ) return vec3( 0.0 );
		vec3 h = normalize( l + v );
		// dot() of unit vectors can exceed 1 by an ulp; pow() of the negative
		// 1 - nv below is undefined (NaN on Metal, Mesa, many mobile drivers).
		float nv = clamp( dot( n, v ), 1e-4, 1.0 );
		float nh = saturate( dot( n, h ) );
		float fresnel = pow( 1.0 - saturate( dot( v, h ) ), 5.0 );
		float base = cockpitGgx( nl, nv, nh, s.roughness );
		#ifdef COCKPIT_TWILL
			// Kajiya-Kay along the tow's fibres: alternate tows flash as the
			// light moves, the signature of twill under lacquer.
			float fibre = pow( sqrt( max( 1.0 - pow2( dot( s.fibre, h ) ), 0.0 ) ), 48.0 ) * ( 0.3 + 0.7 * s.crown ) * uSurfaceC.x;
			base = mix( base, min( fibre, 12.0 ), s.aniso );
		#endif
		vec3 lobes = ( s.f0 + ( 1.0 - s.f0 ) * fresnel ) * base;
		lobes += s.coat * ( 0.04 + 0.96 * fresnel ) * cockpitGgx( nl, nv, nh, s.coatRoughness );
		lobes += uSurfaceB.y * mix( s.albedo, vec3( 1.0 ), 0.35 ) * cockpitSheen( nl, nv, nh, uSurfaceB.z );
		return min( lobes * nl * irradiance, vec3( 4.0 ) );
	}
#endif

void main() {
	vec3 albedo = vec3( 1.0 );
	#ifdef USE_COLOR
		albedo = vColor.rgb;
	#endif
	float paint = 0.0;
	// 1 = lacquered twill; 0 = the matte printed plate of a masked panel.
	float lacquer = 1.0;
	#ifdef COCKPIT_MAP
		vec4 label = texture2D( uMap, vCockpitUv );
		albedo *= label.rgb;
		// Labels and lacquer are painted over the weave, not woven into it.
		paint = smoothstep( 0.18, 0.45, max3( label.rgb ) );
		#ifdef COCKPIT_PANEL_MASK
			// Canvas alpha is the material: 1 lacquer, 0.5 plate (not 0: the
			// upload un-premultiplies, which costs at most 2/255 there).
			lacquer = saturate( label.a * 2.0 - 1.0 );
			// No weave and no fibre highlight through the plate.
			paint = max( paint, 1.0 - lacquer );
		#endif
	#endif
	#ifdef COCKPIT_TWILL
		vec2 twillUv = vCockpitUv * uTwillScale;
		vec4 twill = texture2D( uTwill, twillUv );
		float weave = ( 1.0 - 0.22 * twill.b ) * ( 0.95 + 0.1 * twill.g ) * mix( 0.93, 1.07, twill.a ) / TWILL_ALBEDO_MEAN;
		albedo *= mix( weave, 1.0, paint );
	#endif
	albedo *= 1.0 - uWet * uSurfaceC.w;
	float metal = uSurfaceB.w;
	float keyVisible = cockpitOpening( vCockpitGroup, uKeyDirGroup, uPenumbra.x );
	// Uniform branch: by day there is no floodlight and the test is skipped.
	float floodVisible = max3( uFloodColor ) > 0.0 ? cockpitOpening( vCockpitGroup, uFloodDirGroup, uPenumbra.y ) : 0.0;

	#ifdef COCKPIT_LOW
		float reflection = 1.0;
		#ifdef COCKPIT_PANEL_MASK
			reflection = mix( PLATE_REFLECTION, 1.0, lacquer );
		#endif
		vec3 color = albedo * ( 1.0 - metal ) * ( vLitAmbient + vLitKey * keyVisible + vLitFlood * floodVisible ) * RECIPROCAL_PI
			+ mix( vec3( uSurfaceA.y ), albedo, metal ) * vLitEnv * reflection + vLitAdd;
		#ifdef COCKPIT_PANEL_MASK
			color += vLitCoat * lacquer;
		#endif
	#else
		vec3 n = normalize( vCockpitNormal );
		vec3 v = normalize( - vCockpitView );
		// Clamped at 1 too: pow( 1.0 - nv, 5.0 ) below must never see a
		// negative base (see cockpitLobes).
		float nv = clamp( dot( n, v ), 1e-4, 1.0 );
		// Specular AA: curvature below a pixel widens the lobe instead of
		// sparkling (three's geometryRoughness).
		vec3 dxy = max( abs( dFdx( n ) ), abs( dFdy( n ) ) );
		float geometric = max3( dxy );
		float roughness = uSurfaceA.x;
		float coat = uSurfaceA.z;
		#ifdef COCKPIT_PANEL_MASK
			// The plate is rough and has no clear coat: coatView and the coat
			// lobes and sky term below all follow s.coat.
			roughness = mix( PLATE_ROUGHNESS, roughness, lacquer );
			coat *= lacquer;
		#endif
		CockpitSurface s;
		s.albedo = albedo;
		s.f0 = mix( vec3( uSurfaceA.y ), albedo, metal );
		s.roughness = min( max( roughness, 0.06 ) + geometric, 1.0 );
		s.coat = coat;
		s.coatRoughness = min( max( uSurfaceA.w, 0.05 ) + geometric, 1.0 );
		s.fibre = n;
		s.aniso = 0.0;
		s.crown = 0.0;
		#ifdef COCKPIT_TWILL
			// Tangent frame from screen derivatives (three's getTangentFrame):
			// no tangent attribute on the tub or the panel.
			vec3 q0 = dFdx( vCockpitView );
			vec3 q1 = dFdy( vCockpitView );
			vec2 st0 = dFdx( twillUv );
			vec2 st1 = dFdy( twillUv );
			vec3 q1perp = cross( q1, n );
			vec3 q0perp = cross( n, q0 );
			vec3 fibre = twill.r > 0.5 ? q1perp * st0.y + q0perp * st1.y : q1perp * st0.x + q0perp * st1.x;
			float fibreLength = length( fibre );
			s.fibre = fibreLength > 0.0 ? fibre / fibreLength : n;
			// Mips average the orientation towards 0.5, fading the lobe into
			// plain satin instead of a diagonal streak; tows under ~2 px fade too.
			float footprint = max( abs( st0.x ) + abs( st1.x ), abs( st0.y ) + abs( st1.y ) );
			s.aniso = abs( 2.0 * twill.r - 1.0 ) * ( 1.0 - smoothstep( 0.5, 1.0, footprint * 24.0 ) ) * ( 1.0 - paint ) * step( 1e-6, fibreLength );
			s.crown = twill.g;
		#endif

		if ( uSurfaceC.y > 0.5 ) keyVisible *= cockpitHandShadow( vCockpitHand, uKeyDirHand );
		float wrap = uSurfaceB.x;
		vec3 irradiance = cockpitAmbient( n )
			+ uFillColor * cockpitWrap( dot( n, uFillDir ), wrap )
			+ uKeyColor * ( cockpitWrap( dot( n, uKeyDir ), wrap ) * keyVisible )
			+ uFloodColor * ( cockpitWrap( dot( n, uFloodDir ), wrap ) * floodVisible );
		float coatView = s.coat * ( 0.04 + 0.96 * pow( 1.0 - nv, 5.0 ) );
		vec3 color = albedo * ( 1.0 - metal ) * irradiance * RECIPROCAL_PI * ( 1.0 - coatView );
		color += cockpitLobes( uKeyDir, uKeyColor * keyVisible, s, n, v );
		color += cockpitLobes( uFloodDir, uFloodColor * floodVisible, s, n, v );
		color += cockpitLobes( uFillDir, uFillColor, s, n, v );

		vec3 r = reflect( - v, n );
		float open = cockpitOpening( vCockpitGroup, normalize( mat3( uGroupFromView ) * r ), uPenumbra.z );
		vec2 brdf = cockpitEnvBrdf( nv, s.roughness );
		color += cockpitSky( r, open, s.roughness ) * ( s.f0 * brdf.x + brdf.y ) * uSurfaceC.z;
		vec2 coatBrdf = cockpitEnvBrdf( nv, s.coatRoughness );
		color += s.coat * cockpitSky( r, open, s.coatRoughness ) * ( 0.04 * coatBrdf.x + coatBrdf.y );
	#endif

	float alpha = 1.0;
	#ifdef COCKPIT_SMEAR
		alpha -= ${SMEAR_FADE.alpha.toFixed(2)} * vSmear;
	#endif
	gl_FragColor = vec4( color * uLightGain, alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * Where a U2 shadow GLSL bundle (cockpitShadeProbe.js COCKPIT_SHADOW_GLSL,
 * which Game loads lazily and hands over through setLowShading's object)
 * enters the lit programs: [stage, anchor in today's source, bundle key,
 * before/after]. Without a bundle the programs are today's, byte for byte,
 * which is what the rescue tier R and a phone without visualsV2 compile.
 * Anchors are code without indentation: the client build strips the
 * indentation of tagged GLSL (scripts/game/glsl-comment-strip.mjs).
 */
const SHADOW_INJECTION = Object.freeze([
    ['vertex', '\nvoid main() {', 'vertexHead', 'before'],
    ['vertex', '* mix( 1.0, uWheelPlacement, uSurfaceD.x );\n', 'vertexGroup', 'after'],
    ['vertex', '+ uFillColor * cockpitWrap( dot( n, uFillDir ), wrap ) ) * ( 1.0 - coatView );\n', 'vertexAmbient', 'after'],
    ['fragment', 'varying vec3 vCockpitGroup;', 'fragmentHead', 'before'],
    ['fragment', 'float keyVisible = cockpitOpening( vCockpitGroup, uKeyDirGroup, uPenumbra.x );\n', 'fragmentKey', 'after'],
    ['fragment', 'float coatView = s.coat * ( 0.04 + 0.96 * pow( 1.0 - nv, 5.0 ) );', 'fragmentIrradiance', 'before'],
]);

/** Injected sources per bundle, built once. */
const shadowSources = new WeakMap();

/**
 * @param {Record<string, string>|null} glsl  COCKPIT_SHADOW_GLSL or null
 * @returns {{vertex: string, fragment: string}}
 */
function litSources(glsl) {
    if (!glsl) return BASE_SOURCES;
    let sources = shadowSources.get(glsl);
    if (!sources) {
        sources = { vertex: VERTEX, fragment: FRAGMENT };
        for (const [stage, at, key, where] of SHADOW_INJECTION) {
            const code = glsl[key] ?? '';
            if (sources[stage].split(at).length !== 2) throw new Error(`cockpitLighting: shadow anchor ${key} not found once`);
            sources[stage] = sources[stage].replace(at, where === 'before' ? `${code}\n${at}` : `${at}${code}`);
        }
        shadowSources.set(glsl, sources);
    }
    return sources;
}

const BASE_SOURCES = Object.freeze({ vertex: VERTEX, fragment: FRAGMENT });

const EMISSIVE_VERTEX = /* glsl */`
#include <common>
#include <color_pars_vertex>
void main() {
	#include <color_vertex>
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const EMISSIVE_FRAGMENT = /* glsl */`
#include <common>
#include <color_pars_fragment>
uniform float uHdrClamp;
void main() {
	vec4 color = vec4( 1.0 );
	#if defined( USE_COLOR_ALPHA )
		color = vColor;
	#elif defined( USE_COLOR )
		color.rgb = vColor;
	#endif
	// Without a bloom pass (phones, and desktop with effects off) keep the hue
	// of an HDR LED instead of letting the framebuffer clip its channels one
	// by one. A uniform, not a define: quality changes switch it live.
	color.rgb /= mix( 1.0, max( 1.0, max3( color.rgb ) ), uHdrClamp );
	gl_FragColor = color;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/** Flags every cockpit overlay shares: late transparent queue, no depth, no fog. */
const OVERLAY = Object.freeze({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    fog: false,
    lights: false,
    ...COVERAGE_BLENDING,
});

/**
 * @typedef {object} CockpitLightRig One object, reused by Game every frame.
 * @property {THREE.Vector3} [sunDirection] World, towards the sun, normalized.
 * @property {THREE.Color} [sunColor] Linear, times intensity.
 * @property {THREE.Color} [hemisphereSky] Linear, times intensity.
 * @property {THREE.Color} [hemisphereGround] Linear, times intensity.
 * @property {THREE.Vector3|null} [fillDirection] World, towards the light.
 * @property {THREE.Color|null} [fillColor] Linear, times intensity.
 * @property {THREE.SpotLight[]} [spotLights] Live pool, may be empty.
 * @property {number} [environmentIntensity]
 * @property {number} [exposure] Informational, not read: the renderer's
 *   toneMappingExposure already reaches the cockpit through tone mapping.
 * @property {number} [tunnel] 0..1; a raw 0/1 flag is fine, it is eased here.
 * @property {number} [wet] 0..1.
 * @property {number} [night] 0..1.
 * @property {THREE.Color|null} [skyZenith] Optional linear sky radiance (atmosphere.zenith).
 * @property {THREE.Color|null} [skyHorizon] Optional linear sky radiance (atmosphere.horizon).
 * @property {number} [cloudK] S0: the road's cloud factor at the car
 *   (surfaceController.cloudShadowAt); 1 = no cloud. Scales the sun's part only.
 * @property {import('./haloOccluders.js').HaloOccluderSet|null} [halo] S1: the
 *   car's halo set (createHaloOccluderSet of haloSourceFor(descriptors)) for
 *   the current shading tier; read by reference every frame.
 * @property {{grid: THREE.Texture, lens: THREE.Texture, flickerSafe: boolean, ready: boolean}|null} [shadeProbe]
 *   S3: cockpitShadeProbe (desktop tiers); read only once `ready` (a lit
 *   texel until then).
 * @property {THREE.DirectionalLight|null} [shadowLight] S5: the sun whose map
 *   the phone tap reads.
 * @property {ReadonlyArray<object>|null} [overheadOccluders] S4: decor's
 *   OverheadFootprint list (trackGroup.userData.overheadOccluders).
 * @property {{min: ArrayLike<number>, max: ArrayLike<number>}|null} [carBounds]
 *   The car's body-frame box (descriptors.bounds); CAR_SHADOW_BOX by default.
 * @property {{x: number, y: number, z: number}|null} [designEye] Body frame;
 *   DESIGN_EYE_BODY by default (haloSourceFor().eye).
 * @property {object|null} [carLight] carLightPatch uniforms whose halo pieces
 *   this module culls for the bodywork each onboard frame.
 * @property {boolean} [tunnelLit] P0: the tunnel lit physically dark; the
 *   cockpit's light there scales with it (TUNNEL_LIT).
 * @property {boolean} [weatherLit] D6: the sun already carries the weather.
 */

/**
 * @typedef {object} TubOpening Shell-local metres, see TUB_OPENING.
 * @property {number} height Rim height at z = 0.
 * @property {number} slope Rim rise per metre of z.
 * @property {number} front Front edge z.
 * @property {number} rounding Length over which the front edge rounds into the sides.
 * @property {number} halfWidth
 * @property {number} [straight] Half-width of the front edge's straight middle (0: rounded across).
 * @property {number} rear Rear end z.
 */

/**
 * @typedef {object} CockpitLightTuning Live artistic knobs for in-game A/B.
 * @property {number} ambientFloor Irradiance floor added to the ambient.
 * @property {number} wheelSetback Metres behind the opening's front edge at
 *   which the virtual wheel, gloves and sleeves take their light.
 * @property {number} worldShadeSky S4 sky loss under an overhead structure.
 * @property {number} worldShadeSaturation S4 ambient chroma in shade.
 * @property {number} tunnelLitScale P0: TUNNEL_LIT.scale for this platform (not tunable).
 */

/** Names setTuning() accepts. */
const TUNABLE = Object.freeze(['ambientFloor', 'wheelSetback', 'worldShadeSky', 'worldShadeSaturation']);

/**
 * The rig uniforms the car-light patch reads by reference
 * (carLightPatch.js createCarLightUniforms({cockpit}): the sun, the live
 * helmet and the view frame); cockpit-load-selftest pins this list against it.
 */
export const CAR_LIGHT_SHARED = Object.freeze(['uHelmet', 'uHelmetRadii', 'uHelmetDir', 'uSunDirGroup', 'uSunShare', 'uSunSpread', 'uGroupFromView']);

/** Uniform objects the next createCockpitLighting takes over (withSharedUniforms), else null. */
let adoptedUniforms = null;

/**
 * Step 7 W3a D7-7: builds a cockpit whose lighting takes over these uniform
 * objects (CAR_LIGHT_SHARED) instead of creating its own. A lazily loaded
 * cockpit is built after the car's paint compiled its car-light patch
 * against the car light's own objects (createCarLightUniforms({cockpit:
 * null})), so the cockpit adopts them: the same sharing by reference as when
 * the cockpit comes first (the eager start), with the same initial values.
 * Only the first createCockpitLighting inside `build` adopts; null (or
 * missing names) builds as before. Synchronous.
 *
 * @template T
 * @param {Record<string, {value: unknown}>|null} source createCarLightUniforms()
 * @param {() => T} build
 * @returns {T}
 */
export function withSharedUniforms(source, build) {
    adoptedUniforms = source ?? null;
    try {
        return build();
    } finally {
        adoptedUniforms = null;
    }
}

/**
 * Shared uniforms, the twill and the material factory for one cockpit.
 *
 * @param {{lowPower?: boolean}} [options]
 */
export function createCockpitLighting({ lowPower = false } = {}) {
    const uniforms = createSharedUniforms();
    if (adoptedUniforms !== null) {
        for (const name of CAR_LIGHT_SHARED) {
            uniforms[name] = adoptedUniforms[name] ?? uniforms[name];
        }
        adoptedUniforms = null;
    }
    const state = createRigState();
    /** @type {CockpitLightTuning} */
    const tuning = {
        ambientFloor: LIGHT_TUNING.ambientFloor,
        wheelSetback: LIGHT_TUNING.wheelSetback,
        worldShadeSky: LIGHT_TUNING.worldShadeSky,
        worldShadeSaturation: LIGHT_TUNING.worldShadeSaturation,
        tunnelLitScale: TUNNEL_LIT.scale[lowPower ? 1 : 0],
    };
    /** 1 clamps HDR emitters to the displayable range (no bloom pass this frame). */
    const hdrClamp = { value: 1 };
    /** Lit materials by creation, for the live tier switch (setLowShading). */
    const surfaceMaterials = new Set();
    let features = cockpitShadowFeatures(lowPower, lowPower);
    let twill = null;
    let tubOpening = null;
    let tubFrame = null;
    let handProxy = null;
    let handFrame = null;
    let disposed = false;

    /** The procedural twill, created on first use and owned here. */
    function twillTexture() {
        twill ??= createTwillTexture({ lowPower });
        return twill;
    }

    /**
     * A lit cockpit material for one surface kind.
     *
     * twillScale is the weave's repeats per UV unit: PANEL_TWILL_SCALE by
     * default for a mapped surface, 1 otherwise (the tub's own UVs);
     * CARBON_TWILL_SCALE for UVs in wheel-local metres. mask reads the map's
     * alpha as the material (COCKPIT_PANEL_MASK: 1 lacquered twill, 0.5 the
     * matte plate) and needs a map.
     *
     * smear adds the vertex-stage motion smear (COCKPIT_SMEAR, the free
     * glove's own program); its uSmear is this material's alone, as is every
     * material's uSurfaceD.
     *
     * @param {keyof typeof SURFACES} kind
     * @param {{map?: THREE.Texture|null, twill?: boolean, twillScale?: ArrayLike<number>|null, mask?: boolean, vertexColors?: boolean, side?: THREE.Side, smear?: boolean}} [options]
     * @returns {THREE.ShaderMaterial}
     */
    function createSurfaceMaterial(kind, {
        map = null, twill: woven = false, twillScale = null, mask = false, vertexColors = true, side = THREE.FrontSide, smear = false,
    } = {}) {
        const response = SURFACES[kind];
        if (!response) throw new Error(`Unknown cockpit surface: ${kind}`);
        if (mask && !map) throw new Error(`Cockpit ${kind}: a material mask needs a map`);
        const defines = { TWILL_ALBEDO_MEAN: TWILL_ALBEDO_MEAN.toFixed(6) };
        applyShadowDefines(defines, features);
        if (map || woven) defines.COCKPIT_UV = '';
        if (map) defines.COCKPIT_MAP = '';
        if (mask) defines.COCKPIT_PANEL_MASK = '';
        if (woven) defines.COCKPIT_TWILL = '';
        if (smear) defines.COCKPIT_SMEAR = '';
        const material = new THREE.ShaderMaterial({
            name: `cockpit-${kind}`,
            vertexShader: litSources(features.glsl).vertex,
            fragmentShader: litSources(features.glsl).fragment,
            defines,
            uniforms: {
                ...uniforms,
                uSurfaceA: { value: new THREE.Vector4(...response.a) },
                uSurfaceB: { value: new THREE.Vector4(...response.b) },
                uSurfaceC: { value: new THREE.Vector4(...response.c) },
                uSurfaceD: { value: new THREE.Vector4(...response.d) },
                // Read only under COCKPIT_SMEAR; every lit material carries it
                // so the declared uniforms stay fed whatever the defines.
                uSmear: { value: new THREE.Vector3() },
                uTwill: { value: woven ? twillTexture() : null },
                uTwillScale: { value: new THREE.Vector2().fromArray(twillScale ?? (map ? PANEL_TWILL_SCALE : [1, 1])) },
                uMap: { value: map },
            },
            vertexColors,
            side,
            toneMapped: true,
            ...OVERLAY,
        });
        // Budgets and callers read the printed surface as `.map`, as on the
        // MeshBasic materials this replaces; three only derives a harmless
        // USE_MAP define from it for a ShaderMaterial.
        if (map) material.map = map;
        material.forceSinglePass = true;
        surfaceMaterials.add(material);
        material.addEventListener('dispose', () => surfaceMaterials.delete(material));
        return material;
    }

    /**
     * Switches every lit material between the per-pixel (desktop) and the
     * Gouraud (COCKPIT_LOW) variant, e.g. when adaptive quality sheds effects,
     * and (object form) the shadow features of the render tier
     * (cockpitShadowFeatures). Only defines change: uniforms, geometry and
     * textures are shared, so a switched variant is exactly that tier's
     * program. The boolean form toggles COCKPIT_LOW alone, as before, and the
     * rescue tier R adds no define. A low-power cockpit stays on Gouraud
     * whatever is asked.
     *
     * @param {boolean|{low?: boolean, tier?: string|null, visualsV2?: boolean}} shading
     * @returns {boolean} Whether a variant changed (programs need compiling)
     */
    function setLowShading(shading) {
        if (disposed) return false;
        const next = cockpitShadowFeatures(shading, lowPower);
        const same = sameShadowDefines(next, features);
        features = next;
        if (same) return false;
        const sources = litSources(features.glsl);
        for (const material of surfaceMaterials) {
            applyShadowDefines(material.defines, features);
            material.vertexShader = sources.vertex;
            material.fragmentShader = sources.fragment;
            material.needsUpdate = true;
        }
        return true;
    }

    /**
     * Unlit vertex-coloured emitters: LEDs, the overtake ring, backlight
     * glow. Colours are linear radiance; above 1 is allowed and blooms on the
     * composer path. Never dimmed by the rig. Frames without a bloom pass
     * (telemetry.bloom !== true, and always on lowPower) rescale any colour
     * above 1 by its largest channel, keeping the hue.
     *
     * @returns {THREE.ShaderMaterial}
     */
    function createEmissiveMaterial() {
        const material = new THREE.ShaderMaterial({
            name: 'cockpit-emissive',
            vertexShader: EMISSIVE_VERTEX,
            fragmentShader: EMISSIVE_FRAGMENT,
            uniforms: { uHdrClamp: hdrClamp },
            vertexColors: true,
            toneMapped: false,
            ...OVERLAY,
        });
        material.forceSinglePass = true;
        return material;
    }

    /**
     * The shell declares its opening (shell-local metres) and the object whose
     * position/scale place it in the cockpit group; null restores the default.
     *
     * @param {TubOpening|null} opening
     * @param {THREE.Object3D|null} [frame]
     */
    function setTubOpening(opening, frame = null) {
        tubOpening = opening ?? null;
        tubFrame = frame ?? null;
    }

    /**
     * The hands declare their shadow proxy in the local space of `frame`
     * (default: the steering wheel); null restores the default.
     *
     * @param {{center: ArrayLike<number>, radii: ArrayLike<number>}|null} proxy
     * @param {THREE.Object3D|null} [frame]
     */
    function setHandShadowProxy(proxy, frame = null) {
        handProxy = proxy ?? null;
        handFrame = frame ?? null;
    }

    /**
     * Live artistic knobs (see CockpitLightTuning) for A/B in the running
     * game, e.g. game.cockpit.materials.setTuning({ wheelSetback: 0.03 }).
     * Unknown names and non-finite values are ignored.
     *
     * @param {Partial<CockpitLightTuning>} values
     */
    function setTuning(values) {
        for (const name of TUNABLE) {
            if (Number.isFinite(values?.[name])) tuning[name] = values[name];
        }
    }

    /**
     * Reduces the rig to uniforms; allocates no objects.
     *
     * @param {CockpitLightRig|null} rig
     * @param {{group?: THREE.Object3D, steeringWheel?: THREE.Object3D, camera?: THREE.Camera|null, telemetry?: {bloom?: boolean}|null}|null} context
     * @param {number} dt
     */
    function update(rig, context, dt) {
        if (disposed) return;
        const now = globalThis.performance?.now?.() ?? 0;
        if (now - state.updatedAt > LIGHT_TUNING.staleAfter * 1000) state.primed = false;
        state.updatedAt = now;
        // Same switch as cockpitDisplay's HDR palette: only a frame with a
        // bloom pass may keep emitters above 1.
        hdrClamp.value = !lowPower && context?.telemetry?.bloom === true ? 0 : 1;
        updateFrames(uniforms, state, context, tubOpening, tubFrame, handProxy, handFrame, tuning);
        if (rig) {
            updateFromRig(uniforms, state, rig, dt, tuning, features);
        } else {
            updateFallback(uniforms, state);
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        twill?.dispose();
        twill = null;
        state.probeWhite?.dispose();
        state.probeWhite = null;
    }

    return {
        uniforms,
        twillTexture,
        createSurfaceMaterial,
        createEmissiveMaterial,
        setTubOpening,
        setHandShadowProxy,
        setTuning,
        setLowShading,
        /** Whether the lit materials run the Gouraud (COCKPIT_LOW) variant. */
        get lowShading() { return features.low; },
        /** The U2 shadow features the lit materials compile (cockpitShadowFeatures). */
        get shadowFeatures() { return features; },
        /** A copy of the live tuning. */
        get tuning() { return { ...tuning }; },
        update,
        dispose,
    };
}

/**
 * Neutral tone mapping exactly as three r180 (tonemapping_pars_fragment),
 * exposure included. Linear in, linear out.
 *
 * @param {ArrayLike<number>} color
 * @param {number} exposure
 * @returns {[number, number, number]}
 */
export function neutralToneMap(color, exposure) {
    let r = color[0] * exposure;
    let g = color[1] * exposure;
    let b = color[2] * exposure;
    const x = Math.min(r, g, b);
    const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    r -= offset;
    g -= offset;
    b -= offset;
    const peak = Math.max(r, g, b);
    const start = 0.8 - 0.04;
    if (peak < start) return [r, g, b];
    const d = 1 - start;
    const newPeak = 1 - d * d / (peak + d - start);
    const scale = newPeak / peak;
    const mixAmount = 1 - 1 / (0.15 * (peak - newPeak) + 1);
    return [r, g, b].map(value => value * scale + (newPeak - value * scale) * mixAmount);
}

/**
 * CPU mirror of cockpitOpening() in the shaders.
 *
 * @param {ArrayLike<number>} p Cockpit-group space.
 * @param {ArrayLike<number>} l Cockpit-group space, towards the light.
 * @param {number} penumbra
 * @param {{x: number, y: number, z: number, w: number}} rim uTubRim
 * @param {{x: number, y: number, z: number, w: number}} width uTubWidth
 * @returns {number}
 */
export function openingVisibility(p, l, penumbra, rim, width) {
    const rimY = rim.x + rim.y * p[2];
    const t = Math.max(rimY - p[1], 0) / Math.max(l[1] - rim.y * l[2], 1e-3);
    const qx = p[0] + l[0] * t;
    const qz = p[2] + l[2] * t;
    const corner = Math.max(rim.z + width.x - qz, 0) / width.x;
    const halfWidth = width.w + (width.y - width.w) * Math.sqrt(Math.max(1 - corner * corner, 0));
    const inside = Math.min(halfWidth - Math.abs(qx), qz - rim.z, rim.w - qz);
    const spread = penumbra * (0.006 + 0.02 * Math.min(t, 2));
    let lit = smoothstep(-spread, spread, inside);
    lit += (1 - lit) * smoothstep(rimY - 0.02, rimY + 0.005, p[1]);
    return 1 + (lit - 1) * width.z;
}

/**
 * Cockpit-group point whose light a surface takes: the shader's
 * vCockpitGroup. Virtual parts slide along their sight line from the nominal
 * eye (uEyeGroup) to the physical wheel's depth.
 *
 * @param {ReturnType<typeof createSharedUniforms>} u
 * @param {ArrayLike<number>} position View space.
 * @param {keyof typeof SURFACES} kind
 * @returns {[number, number, number]}
 */
export function lightTestPoint(u, position, kind) {
    const e = u.uGroupFromView.value.elements;
    const [x, y, z] = position;
    const eye = vec(u.uEyeGroup.value);
    const placement = 1 + (u.uWheelPlacement.value - 1) * SURFACES[kind].d[0];
    return [0, 1, 2].map(i => eye[i] + (e[i] * x + e[4 + i] * y + e[8 + i] * z + e[12 + i] - eye[i]) * placement);
}

/**
 * CPU reference of the shading, for tuning and selftests. Reads the live
 * uniform values, so it follows exactly what update() produced.
 *
 * lowPower mirrors the Gouraud variant evaluated at the sample (diffuse, the
 * opening tests, sky reflection). Desktop adds what its fragment shader adds:
 * GGX, clear-coat and capped sheen lobes for the key, floodlight and fill,
 * and the gloves' shadow on wheel parts. Not mirrored: the twill's fibre
 * highlight and albedo weave (a unit mean), and the geometric specular AA
 * term (screen derivatives are zero for a single sample).
 *
 * `lacquer` mirrors a masked panel (COCKPIT_PANEL_MASK) at that point: 1 the
 * lacquered twill (the default, and every unmasked surface), 0 the matte
 * printed plate.
 *
 * U2 (`features`, cockpitShadowFeatures; omitted = the pre-wave programs):
 * the halo and helmet on the sun's share of the key (the live culled pieces
 * in the uniforms), times `world` (the shade probe's guarded value, or the
 * phone's sun-map tap) where the tier reads one; and the S4 fill with the
 * ground ring's `groundLit`.
 *
 * @param {ReturnType<typeof createSharedUniforms>} u
 * @param {{albedo: ArrayLike<number>, normal: ArrayLike<number>, position: ArrayLike<number>, kind?: keyof typeof SURFACES, lacquer?: number}} sample
 *   normal and position in view space (the eye at the origin).
 * @param {{lowPower?: boolean, features?: ReturnType<typeof cockpitShadowFeatures>|null, world?: number, groundLit?: number}} [options]
 * @returns {[number, number, number]} Linear radiance before exposure.
 */
export function shadeReference(u, { albedo, normal, position, kind = 'carbon', lacquer: rawLacquer = 1 },
    { lowPower = true, features = null, world = 1, groundLit = 1 } = {}) {
    const [baseRoughness, f0, baseCoat, rawCoatRoughness] = SURFACES[kind].a;
    const [wrap, sheen, sheenRoughness, metal] = SURFACES[kind].b;
    const [, receivesHandShadow, reflection, wetDarken] = SURFACES[kind].c;
    const lacquer = clamp01(rawLacquer);
    const plate = 1 - lacquer;
    // Gouraud computes roughness and the coat's view term per vertex, so the
    // plate only scales its reflections per fragment; desktop re-rates both.
    const rawRoughness = lowPower || plate === 0 ? baseRoughness : baseRoughness + (PANEL_PLATE.roughness - baseRoughness) * plate;
    const coat = baseCoat * lacquer;
    const envScale = lowPower ? 1 - (1 - PANEL_PLATE.gouraudReflection) * plate : 1;
    const roughness = lowPower ? rawRoughness : Math.max(rawRoughness, 0.06);
    const coatRoughness = lowPower ? rawCoatRoughness : Math.max(rawCoatRoughness, 0.05);
    const group = lightTestPoint(u, position, kind);
    const n = normalized(normal);
    const v = normalized([-position[0], -position[1], -position[2]]);
    const nv = lowPower ? clamp01(dot(n, v)) : Math.min(Math.max(dot(n, v), 1e-4), 1);
    const coatView = (lowPower ? baseCoat : coat) * (0.04 + 0.96 * (1 - nv) ** 5);
    const up = 0.5 + 0.5 * dot(n, vec(u.uUpDir.value));
    let keyVisible = openingVisibility(group, vec(u.uKeyDirGroup.value), u.uPenumbra.value.x, u.uTubRim.value, u.uTubWidth.value);
    const share = u.uSunShare.value;
    if (features?.halo > 0 && share > 0.01 && keyVisible > 0) {
        const sunVis = haloVisibility(group, vec(u.uSunDirGroup.value), u.uPenumbra.value.x, haloSetOf(u))
            * (features.probe || features.worldLow ? world : 1);
        keyVisible *= 1 - share * (1 - sunVis);
    }
    if (!lowPower && receivesHandShadow > 0.5) keyVisible *= handShadowReference(u, position);
    const floodVisible = Math.max(...colorArray(u.uFloodColor.value)) > 0
        ? openingVisibility(group, vec(u.uFloodDirGroup.value), u.uPenumbra.value.y, u.uTubRim.value, u.uTubWidth.value)
        : 0;
    const wrapped = (light, color) => colorArray(color).map(value => value * Math.max((dot(n, vec(light)) + wrap) / (1 + wrap), 0));
    const ambientDown = colorArray(u.uAmbientDown.value);
    const ambientUp = colorArray(u.uAmbientUp.value);
    const fill = wrapped(u.uFillDir.value, u.uFillColor.value);
    const flood = wrapped(u.uFloodDir.value, u.uFloodColor.value);
    const key = wrapped(u.uKeyDir.value, u.uKeyColor.value);
    const r = reflectView(v, n);
    const rGroup = normalized(transformDirection3(r, u.uGroupFromView.value));
    const open = openingVisibility(group, rGroup, u.uPenumbra.value.z, u.uTubRim.value, u.uTubWidth.value);
    const sky = (rough) => skyReference(u, r, open, rough);
    const [scale, bias] = envBrdf(nv, roughness);
    const [coatScale, coatBias] = envBrdf(nv, coatRoughness);
    const base = sky(roughness);
    const coatSky = sky(coatRoughness);
    const wet = 1 - u.uWet.value * wetDarken;
    const surfaceAlbedo = [0, 1, 2].map(i => albedo[i] * wet);
    const fillDelta = features?.fill ? fillDeltaReference(u, up, groundLit) : [0, 0, 0];
    const color = [0, 1, 2].map(i => {
        const ambient = ambientDown[i] + (ambientUp[i] - ambientDown[i]) * up + fill[i] + fillDelta[i];
        const direct = ambient + key[i] * keyVisible + flood[i] * floodVisible;
        const diffuse = surfaceAlbedo[i] * (1 - metal) * direct * (1 - coatView) / Math.PI;
        const specular = f0 + (surfaceAlbedo[i] - f0) * metal;
        const add = base[i] * (specular * scale * envScale + bias) * reflection + coat * coatSky[i] * (0.04 * coatScale + coatBias);
        return diffuse + add;
    });
    if (!lowPower) {
        const surface = { albedo: surfaceAlbedo, f0: surfaceAlbedo.map(a => f0 + (a - f0) * metal), roughness, coat, coatRoughness, sheen, sheenRoughness };
        const lights = [
            [u.uKeyDir.value, colorArray(u.uKeyColor.value).map(c => c * keyVisible)],
            [u.uFloodDir.value, colorArray(u.uFloodColor.value).map(c => c * floodVisible)],
            [u.uFillDir.value, colorArray(u.uFillColor.value)],
        ];
        for (const [direction, irradiance] of lights) {
            const lobes = lobesReference(normalized(vec(direction)), irradiance, surface, n, v);
            for (let i = 0; i < 3; i++) color[i] += lobes[i];
        }
    }
    return color.map(value => value * u.uLightGain.value);
}

/**
 * Luminance-weighted irradiance of one SpotLight at a point, with three's
 * own cone and distance falloff (lights_pars_begin). Writes the direction
 * towards the light into `direction` and the irradiance into `color`.
 *
 * @param {THREE.SpotLight} light
 * @param {THREE.Vector3} point World.
 * @param {THREE.Vector3} direction Output, world, towards the light.
 * @param {THREE.Color} color Output, linear irradiance.
 * @returns {boolean} Whether the light reaches the point.
 */
export function spotIrradiance(light, point, direction, color) {
    color.setRGB(0, 0, 0);
    if (!light?.isSpotLight || light.visible === false || !(light.intensity > 0)) return false;
    light.getWorldPosition(spotPosition);
    light.target.getWorldPosition(spotTarget);
    direction.subVectors(spotPosition, point);
    const distance = direction.length();
    if (!(distance > 1e-4)) return false;
    direction.multiplyScalar(1 / distance);
    spotAxis.subVectors(spotPosition, spotTarget).normalize();
    const cone = smoothstep(Math.cos(light.angle), Math.cos(light.angle * (1 - light.penumbra)), direction.dot(spotAxis));
    if (!(cone > 0)) return false;
    let falloff = 1 / Math.max(distance ** light.decay, 0.01);
    if (light.distance > 0) falloff *= clamp01(1 - (distance / light.distance) ** 4) ** 2;
    color.copy(light.color).multiplyScalar(light.intensity * cone * falloff);
    return falloff > 0;
}

// ---------------------------------------------------------------------------

function surface({
    roughness = 0.5, f0 = 0.04, coat = 0, coatRoughness = 0.1,
    wrap = 0, sheen = 0, sheenRoughness = 0.5, metalness = 0,
    fibre = 0, handShadow = 0, reflection = 1, wetDarken = 0.05, virtual = false,
}) {
    return Object.freeze({
        a: Object.freeze([roughness, f0, coat, coatRoughness]),
        b: Object.freeze([wrap, sheen, sheenRoughness, metalness]),
        c: Object.freeze([fibre, handShadow, reflection, wetDarken]),
        // x: 1 = takes its light at the physical wheel's depth (uWheelPlacement).
        d: Object.freeze([virtual ? 1 : 0, 0, 0, 0]),
    });
}

/**
 * Fits TUB_OPENING to a measured opening edge: body-frame points of one side
 * (x >= 0) converted to the cockpit group, where x and z flip about the
 * design eye. The rim plane is a least-squares fit through the coaming:
 * points more than COAMING_TOLERANCE above the fit (the P26 edge climbs the
 * headrest's ramp aft of the eye) are dropped and the plane refitted until
 * none is left, and the rear end is the last coaming point. The front edge's
 * straight middle is its half-width within half a millimetre of the front;
 * from there a quarter ellipse rounds into the sides over the length that
 * fits the edge best (least squares over the points ahead of the sides).
 *
 * @param {ReadonlyArray<readonly [number, number, number]>} edge
 * @param {{x: number, y: number, z: number}} eye
 * @returns {Readonly<TubOpening>}
 */
function fitTubOpening(edge, eye) {
    const points = edge.map(([x, y, z]) => [Math.abs(x - eye.x), y - eye.y, eye.z - z]);
    let coaming = points;
    let rim = fitRimPlane(coaming);
    for (let round = 0; round < points.length; round++) {
        const below = points.filter(p => p[1] - (rim.height + rim.slope * p[2]) <= COAMING_TOLERANCE);
        if (below.length === coaming.length || below.length < 2) break;
        coaming = below;
        rim = fitRimPlane(coaming);
    }
    const front = Math.min(...points.map(p => p[2]));
    const halfWidth = Math.max(...points.map(p => p[0]));
    const straight = Math.max(0, ...points.filter(p => p[2] <= front + 0.0005).map(p => p[0]));
    const widthAt = (z, rounding) => {
        const corner = Math.max(front + rounding - z, 0) / rounding;
        return straight + (halfWidth - straight) * Math.sqrt(Math.max(1 - corner * corner, 0));
    };
    let rounding = 0.01;
    let bestError = Infinity;
    for (let candidate = 0.01; candidate <= 0.4; candidate += 0.0005) {
        let error = 0;
        for (const p of points) {
            if (p[0] < halfWidth - 1e-6) error += (widthAt(p[2], candidate) - p[0]) ** 2;
        }
        if (error < bestError) {
            bestError = error;
            rounding = candidate;
        }
    }
    return Object.freeze({
        height: rim.height,
        slope: rim.slope,
        front,
        rounding,
        halfWidth,
        straight,
        rear: Math.max(...coaming.map(p => p[2])),
    });
}

/**
 * Least-squares rim plane y = height + slope * z through cockpit-group points.
 *
 * @param {ReadonlyArray<readonly number[]>} points
 * @returns {{height: number, slope: number}}
 */
function fitRimPlane(points) {
    const meanZ = points.reduce((sum, p) => sum + p[2], 0) / points.length;
    const meanY = points.reduce((sum, p) => sum + p[1], 0) / points.length;
    const covariance = points.reduce((sum, p) => sum + (p[2] - meanZ) * (p[1] - meanY), 0);
    const variance = points.reduce((sum, p) => sum + (p[2] - meanZ) ** 2, 0);
    const slope = variance > 0 ? covariance / variance : 0;
    return { height: meanY - slope * meanZ, slope };
}

function createSharedUniforms() {
    const v3 = (x = 0, y = 0, z = 0) => ({ value: new THREE.Vector3(x, y, z) });
    const c3 = () => ({ value: new THREE.Color(0, 0, 0) });
    return {
        uKeyDir: v3(0, 0.5, 0.86),
        uKeyColor: c3(),
        uFillDir: v3(0, 1, 0),
        uFillColor: c3(),
        uFloodDir: v3(0, 1, 0),
        uFloodColor: c3(),
        uUpDir: v3(0, 1, 0),
        uBackDir: v3(0, 0, 1),
        uAmbientUp: c3(),
        uAmbientDown: c3(),
        uSkyRadiance: c3(),
        uHorizonRadiance: c3(),
        uGroundRadiance: c3(),
        uDriverRadiance: c3(),
        uTubRadiance: c3(),
        uLightGain: { value: LIGHT_TUNING.lightGain },
        uWet: { value: 0 },
        uGroupFromView: { value: new THREE.Matrix4() },
        uKeyDirGroup: v3(0, 1, 0),
        uFloodDirGroup: v3(0, 1, 0),
        // The nominal onboard eye in the chassis-locked group (cockpit.js EYE):
        // camera.js adds head motion on top, which light tests must ignore.
        uEyeGroup: v3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward),
        uWheelPlacement: { value: LIGHT_TUNING.wheelPlacement },
        uTubRim: { value: new THREE.Vector4(TUB_OPENING.height, TUB_OPENING.slope, TUB_OPENING.front, TUB_OPENING.rear) },
        uTubWidth: { value: new THREE.Vector4(TUB_OPENING.rounding, TUB_OPENING.halfWidth, 0, TUB_OPENING.straight) },
        uPenumbra: v3(1, LIGHT_TUNING.floodPenumbra, LIGHT_TUNING.reflectionPenumbra),
        uHandFromView: { value: new THREE.Matrix4() },
        uKeyDirHand: v3(0, 1, 0),
        uHandCenter: v3(...HAND_PROXY.center),
        uHandRadii: v3(...HAND_PROXY.radii),
        uHandStrength: { value: 0 },
        // Written by the tear-off (cockpitTearOff), never by the rig reduction.
        uHandSides: { value: new THREE.Vector2(1, 1) },
        // U2 shadows (read only by the programs whose defines declare them).
        uHaloA: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloB: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloC: { value: new Float32Array(4 * HALO_MAX_FULL) },
        uHaloCount: { value: 0 },
        uHelmet: { value: new THREE.Vector4() },
        uHelmetRadii: v3(1, 1, 1),
        uHelmetDir: v3(0, 1, 0),
        uSunDirGroup: v3(0, 1, 0),
        uSunDirGroupInv: v3(1e4, 1, 1e4),
        uSunShare: { value: 0 },
        uSunSpread: { value: HALO_SUN_SPREAD },
        uShadeGrid: { value: null },
        uFlickerSafe: { value: 0 },
        uBounceDown: c3(),
        uShadeChroma: { value: 1 },
        uWorldShadowMap: { value: null },
        uWorldShadowMatrix: { value: new THREE.Matrix4() },
        uWorldFromGroup: { value: new THREE.Matrix4() },
        uWorldShadow: { value: new THREE.Vector4(1 / 512, 1 / 899, 0, 0) },
        uGroundTaps: { value: new THREE.Vector2() },
        uCarBoxMin: v3(),
        uCarBoxMax: v3(),
    };
}

/** Scratch state for the per-frame reduction, allocated once per cockpit. */
function createRigState() {
    return {
        primed: false,
        updatedAt: -Infinity,
        wet: 0,
        tunnel: 0,
        worldFromView: new THREE.Matrix4(),
        viewFromWorld: new THREE.Matrix4(),
        worldFromGroup: new THREE.Matrix4(),
        groupFromWorld: new THREE.Matrix4(),
        handFromWorld: new THREE.Matrix4(),
        eye: new THREE.Vector3(),
        key: new THREE.Vector3(),
        back: new THREE.Vector3(),
        floodDir: new THREE.Vector3(0, 1, 0),
        floodSum: new THREE.Vector3(),
        spotDir: new THREE.Vector3(),
        spotColor: new THREE.Color(),
        keyColor: new THREE.Color(),
        fillColor: new THREE.Color(),
        floodColor: new THREE.Color(),
        floodAmbient: new THREE.Color(),
        floodTarget: new THREE.Color(),
        floodAmbientTarget: new THREE.Color(),
        ambientUp: new THREE.Color(),
        ambientDown: new THREE.Color(),
        sky: new THREE.Color(),
        horizon: new THREE.Color(),
        target: new THREE.Color(),
        scratch: new THREE.Color(),
        floor: new THREE.Color(),
        // U2: the sun's part of the key (S1 share), the bounce part of the
        // down ambient (S4), the eased overhead flag, and direction scratch.
        sunPart: new THREE.Color(),
        bounceDown: new THREE.Color(),
        overhead: 0,
        sunGroup: new Float64Array(3),
        helmetDir: new Float64Array(3),
        box: new Float64Array(6),
        // What the probe's samplers read before a probe exists (1×1 lit), made on first use.
        probeWhite: null,
    };
}

const WORLD_UP = Object.freeze(new THREE.Vector3(0, 1, 0));
/**
 * P0 (rig.tunnelLit): in a tunnel lit physically dark the cockpit's light is
 * today's (the lamp key and bounce, the sky the bore leaves, the floor)
 * scaled by the ratio the metered world darkens by (TUNNEL_LIGHT.cockpitScale),
 * eased in with the tunnel, and its lamps take the LED's colour at today's
 * luminance. The cockpit then keeps today's balance against the world, and
 * the exposure that lifts the dark bore gives it back at today's level.
 * (Step 5 QA U6: lamps in the road's own units left the leftover sky and the
 * floor at today's level, ~1.7 EV over the world once the eye lifted it, and
 * the cockpit read blue-grey.)
 */
const luma3 = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const TUNNEL_LIT = Object.freeze({
    key: Object.freeze(TUNNEL_LIGHT.color.map((c) => c * luma3(LIGHT_TUNING.tunnelKey))),
    ambient: Object.freeze(TUNNEL_LIGHT.color.map((c) => c * luma3(LIGHT_TUNING.tunnelAmbient))),
    /** [desktop, phone]: the eye's compensation differs on a phone, whose bore is sunlit today. */
    scale: TUNNEL_LIGHT.cockpitScale,
});
const GROUP_BACK = Object.freeze(new THREE.Vector3(0, 0, 1));
const EMPTY = Object.freeze([]);
const spotPosition = new THREE.Vector3();
const spotTarget = new THREE.Vector3();
const spotAxis = new THREE.Vector3();
const framePosition = new THREE.Vector3();
const frameScale = new THREE.Vector3();
const wheelPosition = new THREE.Vector3();
/** Cockpit group → its shell, found once instead of per frame. */
const shellCache = new WeakMap();

/** View, group and glove frames plus the occluder geometry, from the live scene graph. */
function updateFrames(u, s, context, opening, openingFrame, proxy, proxyFrame, tuning) {
    const camera = context?.camera ?? null;
    const group = context?.group ?? null;
    // Game places the camera and the chassis-locked group before rendering,
    // but their world matrices are only refreshed inside renderer.render.
    if (camera) {
        camera.updateWorldMatrix(true, false);
        s.worldFromView.copy(camera.matrixWorld);
    } else {
        s.worldFromView.identity();
    }
    s.viewFromWorld.copy(s.worldFromView).invert();
    if (group) {
        group.updateWorldMatrix(true, false);
        s.worldFromGroup.copy(group.matrixWorld);
    } else {
        s.worldFromGroup.copy(s.worldFromView);
    }
    s.groupFromWorld.copy(s.worldFromGroup).invert();
    u.uGroupFromView.value.multiplyMatrices(s.groupFromWorld, s.worldFromView);

    const hands = proxyFrame ?? context?.steeringWheel ?? null;
    if (hands) {
        hands.updateWorldMatrix(true, false);
        s.handFromWorld.copy(hands.matrixWorld).invert();
    } else {
        s.handFromWorld.copy(s.groupFromWorld);
    }
    u.uHandFromView.value.multiplyMatrices(s.handFromWorld, s.worldFromView);
    const handShape = proxy ?? HAND_PROXY;
    // By component, not three's Vector3.fromArray: it also reads Matrix4
    // elements, and a generic (PACKED_ELEMENTS) array here would make its
    // optimised code turn every matrix it reads generic (cockpitShadeProbe
    // setCarBox has the story).
    const center = handShape.center;
    const radii = handShape.radii;
    u.uHandCenter.value.set(center[0], center[1], center[2]);
    u.uHandRadii.value.set(radii[0], radii[1], radii[2]);

    // The opening is declared in the shell's local metres; the shell only
    // translates (and, in older layouts, scales) inside the cockpit group.
    const shell = openingFrame ?? findShell(group);
    const tub = opening ?? TUB_OPENING;
    framePosition.set(0, 0, 0);
    frameScale.set(1, 1, 1);
    if (shell && shell !== group) {
        framePosition.copy(shell.position);
        frameScale.copy(shell.scale);
    }
    const slope = tub.slope * frameScale.y / frameScale.z;
    u.uTubRim.value.set(
        framePosition.y + tub.height * frameScale.y - slope * framePosition.z,
        slope,
        framePosition.z + tub.front * frameScale.z,
        framePosition.z + tub.rear * frameScale.z,
    );
    // The shader divides by the rounding: a square-cornered opening must not NaN it.
    u.uTubWidth.value.x = Math.max(Math.abs(tub.rounding * frameScale.z), 1e-3);
    u.uTubWidth.value.y = Math.abs(tub.halfWidth * frameScale.x);
    u.uTubWidth.value.w = Math.abs((tub.straight ?? 0) * frameScale.x);

    // Virtual parts take their light with the wheel plane moved to
    // wheelSetback behind the front edge, along their sight lines from the
    // nominal eye; follows the wheel's live depth and a re-declared opening.
    const wheel = context?.steeringWheel ?? null;
    let placement = LIGHT_TUNING.wheelPlacement;
    if (wheel && group) {
        if (wheel !== hands) wheel.updateWorldMatrix(true, false);
        wheelPosition.setFromMatrixPosition(wheel.matrixWorld).applyMatrix4(s.groupFromWorld);
        const eyeZ = u.uEyeGroup.value.z;
        const depth = wheelPosition.z - eyeZ;
        if (depth < -1e-3) placement = (u.uTubRim.value.z + tuning.wheelSetback - eyeZ) / depth;
    }
    u.uWheelPlacement.value = Math.min(Math.max(placement, 0.2), 1);
}

function findShell(group) {
    if (!group) return null;
    let shell = shellCache.get(group);
    if (shell === undefined || (shell !== null && shell.parent !== group)) {
        shell = group.getObjectByName('cockpit-inner-shell') ?? null;
        shellCache.set(group, shell);
    }
    return shell;
}

/** Scene lights → shading uniforms: directions exact every frame, colours eased. */
function updateFromRig(u, s, rig, dt, tuning, features) {
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0;
    const colourEase = s.primed ? 1 - Math.exp(-step / LIGHT_TUNING.colourSmoothing) : 1;
    const floodEase = s.primed ? 1 - Math.exp(-step / LIGHT_TUNING.floodSmoothing) : 1;
    const tunnelEase = s.primed ? 1 - Math.exp(-step / LIGHT_TUNING.tunnelSmoothing) : 1;
    s.tunnel += (clamp01(finiteOr(rig.tunnel, 0)) - s.tunnel) * tunnelEase;
    const tunnel = s.tunnel;
    const tunnelLit = rig.tunnelLit === true;
    // P0: every cockpit light term follows the lit bore's darkening (1 outside, or unlit).
    const litScale = tunnelLit ? 1 + (tuning.tunnelLitScale - 1) * tunnel : 1;
    const night = clamp01(finiteOr(rig.night, 0));
    s.wet += (clamp01(finiteOr(rig.wet, 0)) - s.wet) * colourEase;
    u.uWet.value = s.wet;

    // Key: the sun, handing over to the tunnel's overhead lamps.
    if (rig.sunDirection && rig.sunDirection.lengthSq() > 1e-12) {
        s.key.copy(rig.sunDirection).normalize();
    } else {
        s.key.copy(WORLD_UP);
    }
    // The sun before the tunnel blend: the halo, helmet and world tests run
    // along it and weigh by the sun's share, so the tunnel hand-over cannot
    // sweep the pillar stripe across the wheel (spec R3).
    u.uSunDirGroup.value.copy(s.key).transformDirection(s.groupFromWorld);
    s.key.multiplyScalar(1 - tunnel).addScaledVector(WORLD_UP, tunnel);
    if (s.key.lengthSq() < 1e-8) s.key.copy(WORLD_UP);
    s.key.normalize();
    u.uKeyDir.value.copy(s.key).transformDirection(s.viewFromWorld);
    u.uKeyDirGroup.value.copy(s.key).transformDirection(s.groupFromWorld);
    u.uKeyDirHand.value.copy(s.key).transformDirection(s.handFromWorld);
    u.uUpDir.value.copy(WORLD_UP).transformDirection(s.viewFromWorld);
    // The driver sits at the group's +Z: the group looks down -Z, like a camera.
    s.back.copy(GROUP_BACK).transformDirection(s.worldFromGroup);
    u.uBackDir.value.copy(s.back).transformDirection(s.viewFromWorld);

    s.target.setRGB(0, 0, 0);
    if (rig.sunColor) s.target.copy(rig.sunColor);
    // D6: with weatherLit the atmosphere has already dimmed the wet sun. S0:
    // the road's cloud shadow at the car dims the sun's part only (1 = none).
    const wetLoss = rig.weatherLit === true ? 0 : LIGHT_TUNING.wetKeyLoss;
    const cloud = features.cloud ? clamp01(finiteOr(rig.cloudK, 1)) : 1;
    s.target.multiplyScalar((1 - tunnel) * (1 - wetLoss * s.wet) * (1 - (1 - LIGHT_TUNING.nightKeyShield) * night) * cloud * litScale);
    s.sunPart.lerp(s.target, colourEase);
    s.target.add(s.scratch.fromArray(tunnelLit ? TUNNEL_LIT.key : LIGHT_TUNING.tunnelKey).multiplyScalar(tunnel * litScale));
    s.keyColor.lerp(s.target, colourEase);
    u.uKeyColor.value.copy(s.keyColor);
    u.uPenumbra.value.set(1 + (LIGHT_TUNING.nightPenumbra - 1) * night, LIGHT_TUNING.floodPenumbra, LIGHT_TUNING.reflectionPenumbra);
    if (features.glsl) {
        // The U2 shadows' per-frame half rides in their lazy bundle
        // (cockpitShadeProbe.js): the sun share, the halo, the probe, the
        // phone's sun map, the overhead test (s.overhead, read below).
        features.glsl.update(u, s, rig, features, night, step);
    } else {
        u.uSunShare.value = 0;
    }

    // Night fill: directional and unshadowed, as nightLights builds it.
    s.target.setRGB(0, 0, 0);
    if (rig.fillDirection && rig.fillColor && rig.fillDirection.lengthSq() > 1e-12) {
        u.uFillDir.value.copy(rig.fillDirection).transformDirection(s.viewFromWorld);
        s.target.copy(rig.fillColor).multiplyScalar(1 - tunnel);
    }
    s.fillColor.lerp(s.target, colourEase);
    u.uFillColor.value.copy(s.fillColor);

    // Floodlights: every live pool light, reduced to one directional key plus
    // an ambient remainder, so a head re-assigned mid-sweep cannot pop the
    // key's direction. Off in the tunnel, whose lamps every ~10 m would
    // strobe the cockpit at 5-8 Hz.
    s.eye.setFromMatrixPosition(s.worldFromView);
    s.floodSum.set(0, 0, 0);
    s.floodTarget.setRGB(0, 0, 0);
    let total = 0;
    const spots = Array.isArray(rig.spotLights) ? rig.spotLights : EMPTY;
    for (let i = 0; i < spots.length; i++) {
        if (!spotIrradiance(spots[i], s.eye, s.spotDir, s.spotColor)) continue;
        s.spotColor.multiplyScalar(LIGHT_TUNING.spotShield * (1 - tunnel));
        const weight = luminance(s.spotColor);
        s.floodTarget.add(s.spotColor);
        s.floodSum.addScaledVector(s.spotDir, weight);
        total += weight;
    }
    const directional = total > 1e-6 ? Math.min(1, s.floodSum.length() / total) : 0;
    s.floodAmbientTarget.copy(s.floodTarget).multiplyScalar((1 - directional) * 0.5);
    s.floodTarget.multiplyScalar(directional);
    const floodLuminance = luminance(s.floodTarget);
    if (floodLuminance > LIGHT_TUNING.floodCap) s.floodTarget.multiplyScalar(LIGHT_TUNING.floodCap / floodLuminance);
    if (total > 1e-6 && s.floodSum.lengthSq() > 1e-12) {
        s.floodSum.normalize();
        s.floodDir.lerp(s.floodSum, floodEase);
        if (s.floodDir.lengthSq() < 1e-8) s.floodDir.copy(s.floodSum);
        s.floodDir.normalize();
    }
    s.floodColor.lerp(s.floodTarget, floodEase);
    s.floodAmbient.lerp(s.floodAmbientTarget, floodEase);
    u.uFloodDir.value.copy(s.floodDir).transformDirection(s.viewFromWorld);
    u.uFloodDirGroup.value.copy(s.floodDir).transformDirection(s.groupFromWorld);
    u.uFloodColor.value.copy(s.floodColor);

    // Sky radiance for reflections, and the environment's share of ambient.
    // atmosphere.zenith/horizon are the sampled sky; without them the
    // hemisphere colour stands in (sky x ~0.3 by day; stadium bounce, not
    // sky, at night).
    const environment = Math.max(0, finiteOr(rig.environmentIntensity, 0.5));
    if (rig.skyZenith && rig.skyHorizon) {
        s.sky.copy(rig.skyZenith);
        s.horizon.copy(rig.skyHorizon);
    } else {
        s.sky.setRGB(0, 0, 0);
        if (rig.hemisphereSky) s.sky.copy(rig.hemisphereSky).multiplyScalar(3.3 * (1 - night) + 0.04 * night);
        s.horizon.copy(s.sky);
    }
    const skyDim = (1 - 0.92 * tunnel) * (1 - 0.15 * s.wet);
    s.sky.multiplyScalar(skyDim);
    s.horizon.multiplyScalar(skyDim);
    u.uSkyRadiance.value.lerp(s.scratch.copy(s.sky).multiplyScalar(litScale), colourEase);
    u.uHorizonRadiance.value.lerp(s.scratch.copy(s.horizon).multiplyScalar(litScale), colourEase);
    s.target.setRGB(0, 0, 0);
    if (rig.hemisphereGround) s.target.copy(rig.hemisphereGround).multiplyScalar((1 - 0.8 * tunnel) * litScale * 0.5 / Math.PI);
    u.uGroundRadiance.value.lerp(s.target, colourEase);

    // Ambient irradiance: the hemisphere light plus what the environment map
    // gives the world (pi x radiance x intensity), limited to the opening,
    // and the key bounced back up from below. At night only nightAmbient of
    // it reaches down into the well.
    const open = LIGHT_TUNING.skyOpenness * (1 - (1 - LIGHT_TUNING.nightAmbient) * night);
    // The floor, sky-tinted by day. Night shade is stadium light (5 700 K),
    // not the black sky; the tunnel's lamps are warm.
    skyTint(s.floor, s.sky, s.horizon, LIGHT_TUNING.floorSkyTint * (1 - night) * (1 - tunnel))
        .multiplyScalar(tuning.ambientFloor);
    s.target.copy(s.sky).multiplyScalar(0.6).add(s.scratch.copy(s.horizon).multiplyScalar(0.4)).multiplyScalar(Math.PI * environment);
    if (rig.hemisphereSky) s.target.add(s.scratch.copy(rig.hemisphereSky).multiplyScalar(1 - 0.85 * tunnel));
    // S4: a gantry or bridge overhead hides part of the sky above the car.
    if (features.fill) s.target.multiplyScalar(1 - tuning.worldShadeSky * s.overhead);
    desaturate(s.target, LIGHT_TUNING.ambientSaturation).multiplyScalar(open).add(s.floodAmbient);
    const tunnelAmbient = tunnelLit ? TUNNEL_LIT.ambient : LIGHT_TUNING.tunnelAmbient;
    s.target.add(s.scratch.fromArray(tunnelAmbient).multiplyScalar(tunnel));
    s.target.add(s.floor);
    s.ambientUp.lerp(s.target.multiplyScalar(litScale), colourEase);
    s.target.copy(s.horizon).multiplyScalar(0.35 * 0.5 * Math.PI * environment);
    if (rig.hemisphereGround) s.target.add(s.scratch.copy(rig.hemisphereGround).multiplyScalar(1 - 0.85 * tunnel));
    // The key already carries litScale: its bounce is scaled once, below.
    s.target.add(s.scratch.copy(s.keyColor).multiplyScalar(LIGHT_TUNING.bounce / litScale));
    desaturate(s.target, LIGHT_TUNING.ambientSaturation).multiplyScalar(open).add(s.floodAmbient);
    s.target.add(s.scratch.fromArray(tunnelAmbient).multiplyScalar(0.5 * tunnel));
    s.target.add(s.floor);
    s.ambientDown.lerp(s.target.multiplyScalar(litScale), colourEase);
    u.uAmbientUp.value.copy(s.ambientUp);
    u.uAmbientDown.value.copy(s.ambientDown);
    if (features.fill) {
        // S4: the key's bounce inside uAmbientDown, eased the same way, so the
        // shader can scale it by the ground ring's shade.
        s.target.copy(s.keyColor).multiplyScalar(LIGHT_TUNING.bounce);
        desaturate(s.target, LIGHT_TUNING.ambientSaturation).multiplyScalar(open);
        s.bounceDown.lerp(s.target, colourEase);
        u.uBounceDown.value.copy(s.bounceDown);
        const chroma = tuning.worldShadeSaturation / LIGHT_TUNING.ambientSaturation;
        if (u.uShadeChroma.value !== chroma) u.uShadeChroma.value = chroma;
    }

    // What reflections see where the sky is blocked: suit/visor and tub carbon.
    const direct = luminance(s.keyColor) + luminance(s.floodColor);
    u.uDriverRadiance.value.setScalar(LIGHT_TUNING.driverAlbedo * (luminance(s.ambientUp) + 0.3 * direct) / Math.PI);
    u.uTubRadiance.value.copy(s.ambientDown).multiplyScalar(LIGHT_TUNING.tubAlbedo / Math.PI);
    u.uTubWidth.value.z = 1;
    u.uHandStrength.value = LIGHT_TUNING.handShadow;
    s.primed = true;
}

/**
 * Before Game wires a rig: a neutral studio light fixed to the view (above
 * and behind the eye) and no shadows, close to the old baked look.
 */
function updateFallback(u, s) {
    u.uKeyDir.value.set(0.12, 0.5, 0.86).normalize();
    u.uKeyDirGroup.value.copy(u.uKeyDir.value).transformDirection(u.uGroupFromView.value);
    u.uKeyDirHand.value.copy(u.uKeyDir.value).transformDirection(u.uHandFromView.value);
    u.uKeyColor.value.setScalar(2.1);
    u.uFillColor.value.setScalar(0);
    u.uFloodColor.value.setScalar(0);
    u.uUpDir.value.set(0, 1, 0);
    u.uBackDir.value.set(0, 0, 1);
    u.uAmbientUp.value.setScalar(1.7);
    u.uAmbientDown.value.setScalar(0.8);
    u.uSkyRadiance.value.setScalar(0.8);
    u.uHorizonRadiance.value.setScalar(0.9);
    u.uGroundRadiance.value.setScalar(0.05);
    u.uDriverRadiance.value.setScalar(0.02);
    u.uTubRadiance.value.setScalar(0.03);
    u.uWet.value = 0;
    u.uPenumbra.value.set(1, LIGHT_TUNING.floodPenumbra, LIGHT_TUNING.reflectionPenumbra);
    u.uTubWidth.value.z = 0;
    u.uHandStrength.value = 0;
    u.uSunShare.value = 0;
    u.uHaloCount.value = 0;
    u.uBounceDown.value.setScalar(0);
    s.primed = false;
}





/**
 * Brings a material's defines to the shadow features. COCKPIT_LOW keeps its
 * pre-wave position and toggling (the rescue tier's program keys depend on
 * the defines' order); the U2 defines follow it, only where a tier asks.
 *
 * @param {Record<string, string>} defines
 * @param {ReturnType<typeof cockpitShadowFeatures>} f
 */
function applyShadowDefines(defines, f) {
    setDefine(defines, 'COCKPIT_LOW', f.low ? '' : null);
    setDefine(defines, 'COCKPIT_HALO', f.halo > 0 ? '' : null);
    setDefine(defines, 'HALO_MAX', f.halo > 0 ? String(f.halo) : null);
    setDefine(defines, 'COCKPIT_SHADE_PROBE', f.probe ? '' : null);
    setDefine(defines, 'COCKPIT_WORLD_LOW', f.worldLow ? '' : null);
    setDefine(defines, 'COCKPIT_FILL', f.fill ? '' : null);
}

function setDefine(defines, name, value) {
    if (value === null) {
        delete defines[name];
    } else if (defines[name] !== value) {
        defines[name] = value;
    }
}

/** Whether two feature sets compile the same programs (S0 is CPU-only). */
function sameShadowDefines(a, b) {
    return a.low === b.low && a.halo === b.halo && a.probe === b.probe && a.worldLow === b.worldLow && a.fill === b.fill
        && a.glsl === b.glsl;
}


function luminance(color) {
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

/** Pulls a colour towards its own luminance, keeping `saturation` of its chroma. */
function desaturate(color, saturation) {
    const grey = luminance(color);
    color.r = grey + (color.r - grey) * saturation;
    color.g = grey + (color.g - grey) * saturation;
    color.b = grey + (color.b - grey) * saturation;
    return color;
}

/**
 * White pulled `amount` of the way to the sky's hue at unit luminance (the
 * zenith weighted like the ambient); white where there is no sky to speak of.
 * Channels are capped at 3x the luminance so a saturated sky cannot tint a
 * dark into navy.
 *
 * @param {THREE.Color} out
 * @param {THREE.Color} sky
 * @param {THREE.Color} horizon
 * @param {number} amount 0..1
 * @returns {THREE.Color} out
 */
function skyTint(out, sky, horizon, amount) {
    const r = 0.6 * sky.r + 0.4 * horizon.r;
    const g = 0.6 * sky.g + 0.4 * horizon.g;
    const b = 0.6 * sky.b + 0.4 * horizon.b;
    const level = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (!(level > 1e-6) || !(amount > 0)) return out.setRGB(1, 1, 1);
    const weight = Math.min(amount, 1);
    out.setRGB(
        1 + (Math.min(r / level, 3) - 1) * weight,
        1 + (Math.min(g / level, 3) - 1) * weight,
        1 + (Math.min(b / level, 3) - 1) * weight,
    );
    // Back to unit luminance after the caps.
    return out.multiplyScalar(1 / Math.max(luminance(out), 1e-6));
}

function finiteOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
}

/** A JS number as a GLSL float literal ("1.0", not "1"). */
function glslFloat(value) {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function clamp01(value) {
    return Math.min(1, Math.max(0, value));
}

function smoothstep(edge0, edge1, value) {
    const t = clamp01((value - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}

// --- CPU reference helpers (not per-frame) --------------------------------

function vec(v) {
    return [v.x, v.y, v.z];
}

function colorArray(c) {
    return [c.r, c.g, c.b];
}

function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalized(a) {
    const length = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / length, a[1] / length, a[2] / length];
}

/** GLSL reflect(-v, n). */
function reflectView(v, n) {
    const d = 2 * dot(n, v);
    return [n[0] * d - v[0], n[1] * d - v[1], n[2] * d - v[2]];
}

function transformDirection3(direction, matrix) {
    const e = matrix.elements;
    const [x, y, z] = direction;
    return [e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z];
}

function envBrdf(nv, roughness) {
    const r = [1 - roughness, 0.0425 - 0.0275 * roughness, 1.04 - 0.572 * roughness, 0.022 * roughness - 0.04];
    const a004 = Math.min(r[0] * r[0], 2 ** (-9.28 * nv)) * r[0] + r[1];
    return [-1.04 * a004 + r[2], 1.04 * a004 + r[3]];
}

/** CPU mirror of cockpitGgx(). */
function ggxReference(nl, nv, nh, roughness) {
    const a2 = roughness ** 4;
    const denom = nh * nh * (a2 - 1) + 1;
    const d = a2 / (Math.PI * denom * denom);
    const gv = nl * Math.sqrt(a2 + (1 - a2) * nv * nv);
    const gl = nv * Math.sqrt(a2 + (1 - a2) * nl * nl);
    return d * 0.5 / Math.max(gv + gl, 1e-6);
}

/** CPU mirror of cockpitSheen(). */
function sheenReference(nl, nv, nh, roughness) {
    const invAlpha = 1 / roughness ** 2;
    const sin2h = Math.max(1 - nh * nh, 0.0078125);
    const d = (2 + invAlpha) * sin2h ** (invAlpha * 0.5) / (2 * Math.PI);
    return Math.min(d * clamp01(1 / (4 * (nl + nv - nl * nv))), 0.6);
}

/** CPU mirror of cockpitLobes() without the twill fibre highlight. */
function lobesReference(l, irradiance, s, n, v) {
    const nl = dot(n, l);
    if (nl <= 0 || Math.max(...irradiance) <= 0) return [0, 0, 0];
    const h = normalized([l[0] + v[0], l[1] + v[1], l[2] + v[2]]);
    const nv = Math.min(Math.max(dot(n, v), 1e-4), 1);
    const nh = clamp01(dot(n, h));
    const fresnel = (1 - clamp01(dot(v, h))) ** 5;
    const base = ggxReference(nl, nv, nh, s.roughness);
    const coat = s.coat * (0.04 + 0.96 * fresnel) * ggxReference(nl, nv, nh, s.coatRoughness);
    const sheen = s.sheen * sheenReference(nl, nv, nh, s.sheenRoughness);
    return [0, 1, 2].map(i => Math.min(((s.f0[i] + (1 - s.f0[i]) * fresnel) * base + coat
        + sheen * (s.albedo[i] + (1 - s.albedo[i]) * 0.35)) * nl * irradiance[i], 4));
}

/** The live culled halo set in the uniforms, in haloVisibility's shape. */
function haloSetOf(u) {
    const h = u.uHelmet.value;
    return {
        a: u.uHaloA.value,
        b: u.uHaloB.value,
        c: u.uHaloC.value,
        count: u.uHaloCount.value,
        helmet: [h.x, h.y, h.z, h.w],
        helmetRadii: vec(u.uHelmetRadii.value),
        sunSpread: u.uSunSpread.value,
    };
}

/** CPU mirror of cockpitFillDelta() (S4); `up` = 0.5 + 0.5·dot(n, uUpDir). */
function fillDeltaReference(u, up, groundLit) {
    const down = colorArray(u.uAmbientDown.value);
    const upper = colorArray(u.uAmbientUp.value);
    const bounce = colorArray(u.uBounceDown.value);
    const shade = u.uSunShare.value * (1 - groundLit);
    const a = [0, 1, 2].map(i => down[i] + (upper[i] - down[i]) * up);
    const b = a.map((value, i) => value - (1 - up) * bounce[i] * shade);
    const g = 0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2];
    const chroma = 1 + (u.uShadeChroma.value - 1) * shade;
    return b.map((value, i) => g + (value - g) * chroma - a[i]);
}

/** CPU mirror of cockpitHandShadow() for a view-space point. */
function handShadowReference(u, position) {
    const e = u.uHandFromView.value.elements;
    const [x, y, z] = position;
    const p = [0, 1, 2].map(i => e[i] * x + e[4 + i] * y + e[8 + i] * z + e[12 + i]);
    const center = vec(u.uHandCenter.value);
    const radii = vec(u.uHandRadii.value);
    const l = vec(u.uKeyDirHand.value);
    const d = normalized([l[0] / radii[0], l[1] / radii[1], l[2] / radii[2]]);
    let occlusion = 0;
    for (const side of [-1, 1]) {
        const o = [(p[0] - side * center[0]) / radii[0], (p[1] - center[1]) / radii[1], (p[2] - center[2]) / radii[2]];
        const along = -dot(o, d);
        const miss = Math.sqrt(Math.max(dot(o, o) - along * along, 0));
        const present = side < 0 ? u.uHandSides.value.x : u.uHandSides.value.y;
        occlusion = Math.max(occlusion, present * (1 - smoothstep(0.5, 1.15, miss)) * smoothstep(0, 0.3, along));
    }
    return 1 - occlusion * u.uHandStrength.value;
}

/** CPU mirror of cockpitSky(). */
function skyReference(u, r, open, roughness) {
    const up = dot(r, vec(u.uUpDir.value));
    const blur = 0.06 + 0.6 * roughness;
    const skyMix = smoothstep(0, 0.8, up);
    const groundMix = smoothstep(-blur, blur, up);
    const driverMix = smoothstep(-0.1, 0.5, dot(r, vec(u.uBackDir.value))) * (1 - 0.5 * roughness);
    const sky = colorArray(u.uSkyRadiance.value);
    const horizon = colorArray(u.uHorizonRadiance.value);
    const ground = colorArray(u.uGroundRadiance.value);
    const tub = colorArray(u.uTubRadiance.value);
    const driver = colorArray(u.uDriverRadiance.value);
    return [0, 1, 2].map(i => {
        const skyColor = horizon[i] + (sky[i] - horizon[i]) * skyMix;
        let env = ground[i] + (skyColor - ground[i]) * groundMix;
        env = tub[i] + (env - tub[i]) * open;
        return env + (driver[i] - env) * driverMix;
    });
}
