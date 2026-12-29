import * as THREE from 'three';

import { ENV_INTENSITY, WEATHER_WET } from './atmosphere.js';
import { attachMirrors, stepMirrors } from './carMirrors.js';
import { PAINT_ENV_INTENSITY, carMaterialState, decodePaintAlbedo, setHaloLacquer, setWetFilm } from './carPaint.js';
import { applyTread } from './carTyres.js';
import { TWILL_ALBEDO_MEAN, createTwillTexture } from './cockpitShared.js';
import { applyPatch, removePatch } from './materialPatch.js';

/**
 * The player car's paint finish (ultra U3 on the „Падок P26"; step-5 plan
 * D5, §3.1; ultra-specs P2 §3, P5 §8, P6 §7): one material patch,
 * 'padok-finish', on the player's paint, in its own lazy chunk. Game loads
 * it with the shadow module (!R && (desktop || visualsV2)) and installs it
 * behind visualsV2, after car-light, so it is the last patch on the paint.
 *
 * Every tier it is on (basic, basic-raw, low and full):
 *   - uEnvScale (the tunnel): every IBL input × mix(1, TUNNEL_ENV, cockpitTunnel)
 *     until Game's tunnelLit switch (D5); then 1, because car-light's
 *     uCarTunnelK does it (never both).
 *   - The gloss split: the direct lights see the coat no smoother than
 *     uGlossRoughDirect (0.10 / 0.12 / 0.14: the sun disc, and no one-pixel
 *     glints; towards OVERCAST_COAT as the rain hides the sun), the IBL the
 *     authored coat roughness × uGlossRoughIbl / 0.10
 *     (High and Ultra keep the authored values: E8's crown 0.2 stays).
 *   - A firefly clamp on the paint's outgoing light (48, linear: bloom's
 *     threshold is 1.08, so glints still bloom), the lenses' emission excluded.
 *   - P6 lacquer on the raw carbon slot (desktop Medium and up; not Low,
 *     whose cockpit tub is the low cockpit's): the tub's finish (rough 0.45,
 *     coat 0.3 at 0.28), so the coaming meets the tub without a seam.
 * The weather (not a shader term): every P26 material's own environment
 * (paints, tyres, the ghost pillar; the player's and the rivals') follows the
 * world's, envMapIntensity = its base × the scene's environment intensity ÷
 * the dry day's (1 dry and at night, 0.44 in full rain; weatherEnvScale). The
 * paints' environment is their own map at a fixed 0.85, tuned against the
 * dry scene's 0.5: in the rain the world's dropped to 0.22 and the cars kept
 * a sunny day's IBL under a grey sky, the exposure opening on top (step 6).
 * One factor for the base layer, the coat and the diffuse IBL of every car;
 * it also stands in for the coat's old sky match (the rain's sky level 0.45),
 * which only the player had, so the rivals' coats read pinker in a wet race.
 * Full detail (High, Ultra: PADOK_FINISH_FULL; the lead's decision: desktop
 * High / Ultra only, ~0.18 ms on the Iris Plus) adds:
 *   - P2 reflections: below the car's ground plane the clear coat reflects the
 *     road it is over, not the photograph's lower half: the asphalt lit like
 *     the road (uGroundRadiance: ambient + sun), the sun dropped inside the
 *     car's own shadow footprint (the contract's bounds pushed down-sun), the
 *     far road fading to the horizon colour (1 − e^(−t/40 m)), and the front
 *     wing in front of it (a slab test against uWingBox, fitted from the LOD0
 *     body; a hit counts only through the box's top face, the face its albedo
 *     is fitted on: a ray that enters through a side or the back meets an
 *     upright, a tyre or the nose first). The halo (region 8) sees the dark
 *     tub below it, not the road (ultra-specs §3, self-occlusion 3).
 *     Within ±6° of the world horizon it reads the rendered horizon
 *     (uHorizonRadiance, the fog colour). Above it the mirror term reflects
 *     the env. The road and horizon are radiances of the frame, so they take
 *     the paint's base environment strength (PAINT_ENV_INTENSITY), not the
 *     weather-scaled envMapIntensity: the rain is already in them.
 *     The ray is traced per VERTEX (the posed vertex and normal in the body
 *     frame, the paint's object frame) into one varying, radiance' =
 *     radiance × a + rgb: per pixel it measured 0.4 ms on an Iris Plus at
 *     0.79 Mpx, and the P26 is tessellated finely enough that the road, the
 *     wing and the horizon interpolate smoothly (it also took a hard
 *     horizon line off the halo's underside). The base layer reuses the
 *     coat's ray: it is rough enough that the difference is under its blur.
 *     For the same reason the ground weight has fixed edges (0.04, −0.08):
 *     the spec's 0.02 + r², −0.06 − r² at the coat's r of 0.10–0.14.
 *   - P6 twill on the raw carbon (the cockpit's twill at its 31.25 tiles/m,
 *     one body-axis projection picked per vertex by the rest normal, faded
 *     where two axes compete and from 4 to 2 px per tow) and the tub's
 *     Kajiya-Kay fibre lobe through RE_Direct (no USE_ANISOTROPY: only
 *     carbon pixels pay; two floats live through the light loop).
 * P5 (orange peel) is NO-GO: on the Iris Plus it cost ~0.34 ms at 0.79 Mpx
 * against its 0.18 ms budget and moved no pixel by more than 4/255.
 * Surface patterns read the rest pose (position / normal: they move with
 * the flaps and the uprights); shading uses the posed normal.
 *
 * The Game adapter (syncPlayerFinish, syncRivalPaints, stepPlayerFinish, at
 * the end) keeps Game's side to three calls. Under the same visualsV2 && !R
 * gate it also drives
 *   - carPaint's halo lacquer and P7 film switches;
 *   - step 7 W7: every car's tyre colours (TYRES) and, on desktop, their
 *     tread and shade light (carTyres.js); the halo, the mirror housings and
 *     the raw carbon dark and neutral in the driver's view only
 *     (paintDriverView); the mirrors' picture (carMirrors.js) and, on desktop,
 *     the lazy parts (loadParts): the driver (carDriver.js) and what the cars
 *     reflect at night (nightCarEnv.js).
 * Colours go in through carPaint's uniforms (carMaterialState): no program
 * changes but the desktop tyres', and nothing of it in the Game chunk.
 *
 * Hook order (a later patch's code runs right after the include, before the
 * earlier patches' code on the same chunk): everything here sits on chunks
 * the other paint patches leave alone, or in a chunk's prefix, so it runs
 * after padok-paint, paint-wet, dirt, marbles and before car-light / AO.
 * The vertex part runs at the end of main (after the corner / aero turn).
 *
 * No per-frame allocation: updateFinish writes preallocated uniforms.
 */

/** The materialPatch name. */
export const FINISH_PATCH = 'padok-finish';

/** Firefly clamp on the paint's outgoing light (linear). */
export const FIREFLY_CAP = 48;

/**
 * Coat roughness by render tier: [IBL, direct floor]. The IBL value scales
 * the authored roughness relative to GLOSS_REFERENCE (Ultra goes to 0.07
 * only with the dynamic probe, which is not shipped).
 */
export const FINISH_GLOSS = Object.freeze({
    U: Object.freeze([0.1, 0.1]),
    H: Object.freeze([0.1, 0.1]),
    M: Object.freeze([0.12, 0.12]),
    L: Object.freeze([0.12, 0.12]),
    P: Object.freeze([0.14, 0.14]),
    R: Object.freeze([0.14, 0.14]),
});
const GLOSS_REFERENCE = 0.1;

/**
 * The direct coat floor under a full overcast (step 6 r2): the sun is a broad,
 * dim source there, not a disc, so the coat's direct lobe widens from the
 * tier's floor (FINISH_GLOSS[1]) to this as the snapshot's sunSpecular falls
 * from 1 to the rain's WEATHER_WET.sunSpecular. With the sun's lobe scaled to
 * 0.05 alone (car-light uCarSunSpec) the wet film's 0.05 coat at the tier's
 * 0.10 floor still clipped the sun into white glints on the sidepod and the
 * mirror stay under the opened wet exposure (Monza onboard: 170 and 87
 * clipped pixels; 0 and 1 with this). Dry and at night it is the tier's floor.
 */
export const OVERCAST_COAT = 0.3;

/**
 * In the tunnel the open sky leaves the coat: IBL × mix(1, this, cockpitTunnel)
 * (ultra-specs §3). 0.2 left the car below the road's luminance mid-bore
 * (paint / road 0.63, exit 0.80: dead, not lacquered under the lamps); 0.35
 * overshot to 1.0 / 1.34 (step 6 panel). Aimed at ≈ 0.8–0.9 mid-bore. The
 * desktop tyres take it on all of their light (carTyres.js): 0.34 to 0.58 of
 * the road from the driver's seat; without it they come out lighter than it.
 */
const TUNNEL_ENV = 0.28;

/** The dry day's scene.environmentIntensity (atmosphere's): the weather factor's reference. */
export const DRY_ENV_INTENSITY = ENV_INTENSITY.day;

/** The weather factor's steps (stepPlayerFinish): 3 % of the environment, under any visible step. */
const WEATHER_STEPS = 32;

/** The road's linear albedo when Game gives none: the asphalt tile's mean, sRGB (88, 89, 91). */
export const ASPHALT_ALBEDO = Object.freeze(new THREE.Color().setRGB(88 / 255, 89 / 255, 91 / 255, THREE.SRGBColorSpace).toArray());

/** The wet road: 0.5 of the dry radiance plus 0.3 of the horizon (a mirror film). */
const WET_GROUND = Object.freeze({ dry: 0.5, horizon: 0.3 });

/** The coat's mirror ray bends this far (r², r ≈ 0.14) towards the normal, as three's getIBLRadiance does. */
const REFLECT_BLUR = 0.02;

/** The car's mean height for its shadow's offset down-sun (m), and the shadow edge's softness (m). */
const FOOT_HEIGHT = 0.45;
const FOOT_SOFT = 0.3;

/**
 * The dark tub the halo's down rays meet, × the road's ambient irradiance:
 * the raw carbon's albedo (~0.03) under half the sky (the cockpit opening).
 */
const TUB_SHADE = 0.015;

/** The front wing's box (body frame): triangles below this height … */
const WING_TOP = 0.35;
/** … ahead of the front hubs by this much (m). */
const WING_AHEAD = 0.45;

/** P6: the raw carbon's lacquer (the tub's: cockpitLighting SURFACES.tub), twill tiles per metre (cockpitShell WEAVE_SCALE), fibre gain. */
const CARBON = Object.freeze({ rough: 0.45, coat: 0.3, coatRough: 0.28, weaveScale: 31.25, tows: 16, fibre: 2.2 });

/** The empty box: the slab test never hits before fitWingBox. */
const NO_BOX = Object.freeze([1, 1, 1, -1, -1, -1]);

/**
 * Step 7 W7 item 1: every car's tyres under the finish's switch (sRGB), over
 * the livery's: rubber, wheel cover (its inlaid ring too: every livery paints
 * the two alike), the 'tcam' slot, compound ring. 1.1 % rubber read as a
 * navy-black disc: the tone curve and the grade's black point swallow it. Per
 * tier: a phone draws without the grade, so the same rubber lands lighter
 * there; its compound ring stays the livery's. The 'tcam' slot is what the LOD2
 * body's wheels wear: the mean of a near wheel, so nothing steps at 80 m.
 */
const TYRES = Object.freeze([0x343433, 0x424140, 0x3b3a38, 0x6a6b6c]);
const TYRES_PHONE = Object.freeze([0x2f2e2d, 0x3c3b3a, 0x3a3938]);

/**
 * W7 item 4: what the driver sees of his own car round the tub, neutral and
 * dark (sRGB): the halo (hoop, see-through pillar, its foot), the mirror
 * housings and the raw carbon (mirror stalks, floor, winglets, brake ducts,
 * suspension: one mesh draws every car's links, so the rivals' turn with his);
 * every camera outside keeps the livery's colours. A satin grey and not darker,
 * because the tone curve turns black into navy.
 */
const DRIVER_HALO = 0x393736;

/**
 * The desktop tyre's own light in the shade (carTyres.js). By day × the scene's
 * environment intensity, which is the same number under every sky: the
 * snapshot's horizon and zenith are two narrow bands, and under the overcast
 * photograph or the procedural sky they run two to three times ahead of the
 * light on the road. Half of it under an overcast sky (rain, Spa, Shanghai),
 * which reaches a tyre from every side. By night × the ambient light on a level
 * road, the floodlights' fill. Read off the lab's frames, solved for the light on
 * every pixel: the middle of a shaded rear tread comes to 0.32 to 0.44 of the
 * road beside it by day (0.10 to 0.19 without). By night, against the floodlit road
 * (nightFlood.js), the tread comes to 0.3 and the side wall to 0.5 of it
 * (computed; 6 did that for the dark road before).
 */
const TYRE_SHADE = 3.1;
const TYRE_SHADE_NIGHT = 9;

/**
 * @param {number} value
 * @returns {string} A GLSL float literal
 */
function f(value) {
    const text = String(Number(value.toFixed(6)));
    return text.includes('.') || text.includes('e') ? text : `${text}.0`;
}

/**
 * @typedef {object} FinishUniforms  One object per Game, shared by every material the finish is on
 * @property {{value: Float32Array}} uGroundRadiance  vec3[2]: the road's radiance without the sun, and the sun's part
 * @property {{value: THREE.Color}} uHorizonRadiance  The rendered horizon (linear)
 * @property {{value: THREE.Color}} uWingRadiance     The front wing's top as lit now
 * @property {{value: THREE.Color}} uWingAlbedo       The wing top's mean albedo (fitWingBox; padok palette)
 * @property {{value: THREE.Color}} uTubRadiance      The cockpit tub as the halo's underside sees it
 * @property {{value: number}} uGroundY               The road plane's height in the body frame
 * @property {{value: Float32Array}} uWingBox         vec3[2]: min, max (body frame)
 * @property {{value: THREE.Matrix4}} uBodyFromView
 * @property {{value: THREE.Vector3}} uSunDirBody     Towards the sun, body frame
 * @property {{value: number}} uSunVisible            The sun's share at the car (cloud shadow, night)
 * @property {{value: number}} uGlossRoughIbl
 * @property {{value: number}} uGlossRoughDirect
 * @property {{value: number}} uEnvScale
 * @property {{value: number}} uFireflyCap
 * @property {{value: number}} uTyreShade             The least diffuse light on every desktop tyre (carTyres.js)
 */

/**
 * A float uniform of its own class: the `{ value }` literals share one map
 * whose `value` field is tagged (texture and matrix uniforms use it), so
 * every fractional store into one boxes a fresh heap number; this field
 * stays a double stored in place (carPaint AeroUniform, same reason).
 */
class FloatUniform {
    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

/**
 * The finish's uniforms (sane at rest: no ground light, nothing scaled).
 *
 * @returns {FinishUniforms}
 */
export function createFinishUniforms() {
    return {
        uGroundRadiance: { value: new Float32Array(6) },
        uHorizonRadiance: { value: new THREE.Color(0, 0, 0) },
        uWingRadiance: { value: new THREE.Color(0, 0, 0) },
        uWingAlbedo: { value: new THREE.Color(0.05, 0.05, 0.05) },
        uTubRadiance: { value: new THREE.Color(0, 0, 0) },
        uGroundY: new FloatUniform(0),
        uWingBox: { value: Float32Array.from(NO_BOX) },
        uBodyFromView: { value: new THREE.Matrix4() },
        uSunDirBody: { value: new THREE.Vector3(0, 1, 0) },
        uSunVisible: new FloatUniform(1),
        uGlossRoughIbl: new FloatUniform(FINISH_GLOSS.H[0]),
        uGlossRoughDirect: new FloatUniform(FINISH_GLOSS.H[1]),
        uEnvScale: new FloatUniform(1),
        uFireflyCap: new FloatUniform(FIREFLY_CAP),
        uTyreShade: new FloatUniform(1),
    };
}

/**
 * The front wing's box for the P2 slab test (ultra-specs §3: the paint's
 * median −17° ray reaches the wing before the road): the AABB of the LOD0
 * body triangles entirely below WING_TOP and ahead of the front hubs by
 * WING_AHEAD, body frame. Once, when the template is ready. With `uniforms`
 * it also writes uWingBox and uWingAlbedo (the area-weighted albedo of the
 * box's up-facing triangles in the Padok livery).
 *
 * @param {{geometries: {lod0: {body: THREE.BufferGeometry}}, wheels: object, padok: object}} template
 * @param {FinishUniforms} [uniforms]
 * @returns {Float32Array} min x, y, z, max x, y, z (the empty box when nothing qualifies)
 */
export function fitWingBox(template, uniforms) {
    const body = template.geometries.lod0.body;
    const position = body.getAttribute('position');
    const data = body.getAttribute('aPadok');
    const index = body.index;
    const zMin = Math.min(template.wheels.fl.hub[2], template.wheels.fr.hub[2]) + WING_AHEAD;
    const box = Float32Array.from([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const edgeA = new THREE.Vector3();
    const edgeB = new THREE.Vector3();
    const rgb = [0, 0, 0];
    const albedo = [0, 0, 0];
    let area = 0;
    const count = index ? index.count : position.count;
    for (let i = 0; i < count; i += 3) {
        let inside = true;
        for (let k = 0; k < 3; k++) {
            corners[k].fromBufferAttribute(position, index ? index.getX(i + k) : i + k);
            inside &&= corners[k].y < WING_TOP && corners[k].z > zMin;
        }
        if (!inside) {
            continue;
        }
        for (const corner of corners) {
            box[0] = Math.min(box[0], corner.x);
            box[1] = Math.min(box[1], corner.y);
            box[2] = Math.min(box[2], corner.z);
            box[3] = Math.max(box[3], corner.x);
            box[4] = Math.max(box[4], corner.y);
            box[5] = Math.max(box[5], corner.z);
        }
        edgeA.subVectors(corners[1], corners[0]);
        edgeB.subVectors(corners[2], corners[0]);
        edgeA.cross(edgeB);
        const twice = edgeA.length();
        if (data && twice > 0 && edgeA.y / twice > 0.3) {
            const v = index ? index.getX(i) : i;
            decodePaintAlbedo(template.padok, 'padok', data.getComponent(v, 1), data.getComponent(v, 2), data.getComponent(v, 3), rgb);
            for (let c = 0; c < 3; c++) {
                albedo[c] += rgb[c] * twice;
            }
            area += twice;
        }
    }
    if (!(box[0] <= box[3])) {
        box.set(NO_BOX);
    }
    if (uniforms) {
        uniforms.uWingBox.value.set(box);
        if (area > 0) {
            uniforms.uWingAlbedo.value.setRGB(albedo[0] / area, albedo[1] / area, albedo[2] / area);
        }
    }
    return box;
}

/**
 * The twill, one per page (the cockpit keeps its own); desktop High/Ultra
 * only. One uniform object in every install, holding it once it exists:
 * three keeps the uniforms of a material's LAST compile when it switches
 * back to a program it compiled before (High → Medium → High reuses full's
 * program with basic's uniforms), and Game.dispose finds textures through
 * patch uniforms, which must reach the twill after High → Medium too.
 */
let twill = null;
const twillUniform = { value: null };

/**
 * The paint patch's GLSL for one variant.
 *
 * @param {{full: boolean, carbon: boolean, foot: number[], haloId: number|undefined}} variant
 *        haloId: the contract's halo region (E40); undefined on a GLB without one (no tub term)
 * @returns {{vertexHead: string, vertexMain: string, fragmentHead: string, replace: Array<[string, string]>}}
 */
function finishGlsl({ full, carbon, foot, haloId }) {
    const fragmentHead = /* glsl */ `
uniform float uGlossRoughIbl;
uniform float uGlossRoughDirect;
uniform float uEnvScale;
uniform float uFireflyCap;
float padokCoatIbl = 0.0;
#ifdef PADOK_FINISH_FULL
uniform sampler2D tTwill;
uniform mat4 uBodyFromView;
// xy: the rest-pose position projected on the plane of the rest normal's dominant body axis (m);
// z: how far that axis leads the next (the weave fades where two compete); w: the axis (0 x, 1 y, 2 z).
varying vec4 vFinishRest;
// The fibre lobe's weight (anisotropy x crown, 0 off carbon) and its fibre's body axis (0 x, 1 y, 2 z).
float padokFibreW = 0.0;
float padokFibreAxis = 0.0;
// A body axis (0 x, 1 y, 2 z) in view space: a row of bodyFromView's rotation. Constant
// indices and a select: a dynamic index into a uniform matrix costs an indexed copy on D3D.
vec3 padokBodyAxis( const in float i ) {
	vec3 x = vec3( uBodyFromView[ 0 ].x, uBodyFromView[ 1 ].x, uBodyFromView[ 2 ].x );
	vec3 y = vec3( uBodyFromView[ 0 ].y, uBodyFromView[ 1 ].y, uBodyFromView[ 2 ].y );
	vec3 z = vec3( uBodyFromView[ 0 ].z, uBodyFromView[ 1 ].z, uBodyFromView[ 2 ].z );
	return i < 0.5 ? x : ( i < 1.5 ? y : z );
}
void RE_Direct_PadokFinish( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	if ( padokFibreW > 0.0 ) {
		vec3 axis = padokBodyAxis( padokFibreAxis );
		vec3 h = normalize( directLight.direction + geometryViewDir );
		vec3 fibre = normalize( axis - geometryNormal * dot( geometryNormal, axis ) );
		float lobe = pow( sqrt( max( 1.0 - pow2( dot( fibre, h ) ), 0.0 ) ), 48.0 ) * padokFibreW;
		float fresnel = 0.04 + 0.96 * pow( 1.0 - saturate( dot( geometryViewDir, h ) ), 5.0 );
		reflectedLight.directSpecular += directLight.color * ( saturate( dot( geometryNormal, directLight.direction ) ) * fresnel * min( lobe, 12.0 ) );
	}
}
#undef RE_Direct
#define RE_Direct RE_Direct_PadokFinish
varying vec4 vFinishEnv;
#endif`;

    // P6 lacquer (and, full, the twill and the fibre data) on the raw carbon, after padok-paint's decode.
    const colour = /* glsl */ `#include <color_fragment>
#ifdef PADOK_FINISH_FULL
vec2 padokTwillUv = vFinishRest.xy * ${f(CARBON.weaveScale)};
vec2 padokTwillDx = dFdx( padokTwillUv );
vec2 padokTwillDy = dFdy( padokTwillUv );
#endif
${carbon ? `if ( floor( vPadok.a * 8.0 + 0.5 ) < 0.5 && floor( vPadok.g * 4.0 + 0.5 ) < 0.5 && floor( vPadok.b * 8.0 + 0.5 ) < 7.5 ) {
	padokRough = ${f(CARBON.rough)};
	padokCoat = ${f(CARBON.coat)};
	padokCoatRough = ${f(CARBON.coatRough)};
	padokMatte = 0.0;
	#ifdef PADOK_FINISH_FULL
	{
		vec4 tw = textureGrad( tTwill, padokTwillUv, padokTwillDx, padokTwillDy );
		float towPx = 1.0 / max( ${f(CARBON.tows)} * max( abs( padokTwillDx.x ) + abs( padokTwillDy.x ), abs( padokTwillDx.y ) + abs( padokTwillDy.y ) ), 1e-4 );
		float k = smoothstep( 0.05, 0.2, vFinishRest.z ) * ( 1.0 - 0.5 * uWet );
		float gap = smoothstep( 3.0, 5.0, towPx ) * k;
		k *= smoothstep( 2.0, 4.0, towPx );
		float weave = ( 1.0 - 0.22 * tw.b * gap ) * ( 0.95 + 0.1 * tw.g ) * mix( 0.93, 1.07, tw.a ) / ${f(TWILL_ALBEDO_MEAN)};
		diffuseColor.rgb *= mix( 1.0, weave, k );
		padokFibreW = abs( 2.0 * tw.r - 1.0 ) * k * ( 0.3 + 0.7 * tw.g ) * ${f(CARBON.fibre)};
		// The tow's fibres run along the plane's U (weft, R < 0.5) or V axis (warp).
		float a = floor( vFinishRest.w + 0.5 );
		padokFibreAxis = tw.r > 0.5 ? ( abs( a - 1.0 ) < 0.5 ? 2.0 : 1.0 ) : ( a < 0.5 ? 2.0 : 0.0 );
	}
	#endif
}` : ''}`;

    // The light loop sees the coat no smoother than the tier's floor.
    const direct = /* glsl */ `#ifdef USE_CLEARCOAT
padokCoatIbl = max( material.clearcoatRoughness - geometryRoughness, 0.0525 );
{
	float r = max( padokCoatIbl, uGlossRoughDirect );
	material.clearcoatRoughness = min( r + geometryRoughness, 1.0 );
}
#endif
#include <lights_fragment_begin>`;

    // The IBL coat roughness, then the tunnel scale on the IBL inputs; full: P2's road, wing and
    // horizon (vFinishEnv.a carries the tunnel scale there).
    const maps = /* glsl */ `#ifdef USE_CLEARCOAT
{
	float r = padokCoatIbl * uGlossRoughIbl * ${f(1 / GLOSS_REFERENCE)};
	material.clearcoatRoughness = min( max( r, 0.0525 ) + geometryRoughness, 1.0 );
}
#endif
#include <lights_fragment_maps>
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
	#ifdef PADOK_FINISH_FULL
		radiance = radiance * vFinishEnv.a + vFinishEnv.rgb;
		#ifdef USE_CLEARCOAT
			clearcoatRadiance = clearcoatRadiance * vFinishEnv.a + vFinishEnv.rgb;
		#endif
	#else
		radiance *= uEnvScale;
		#ifdef USE_CLEARCOAT
			clearcoatRadiance *= uEnvScale;
		#endif
	#endif
#endif
#if defined( RE_IndirectDiffuse )
	iblIrradiance *= uEnvScale;
#endif`;

    const replace = [
        ['color_fragment', colour],
        ['lights_fragment_begin', direct],
        ['lights_fragment_maps', maps],
        ['opaque_fragment', 'outgoingLight = min( outgoingLight, vec3( uFireflyCap ) + totalEmissiveRadiance );\n#include <opaque_fragment>'],
    ];
    // P2 (full only): per vertex (the paint is finely tessellated; the road, the wing and the
    // horizon interpolate smoothly), the coat's mirror ray from the posed vertex in the body
    // frame (the paint's object frame), the eye at uBodyFromView's origin.
    return {
        vertexHead: full ? /* glsl */ `
uniform vec3 uGroundRadiance[ 2 ];
uniform vec3 uHorizonRadiance;
uniform vec3 uWingRadiance;
uniform vec3 uTubRadiance;
uniform float uGroundY;
uniform vec3 uWingBox[ 2 ];
uniform mat4 uBodyFromView;
uniform vec3 uSunDirBody;
uniform float uSunVisible;
uniform float uEnvScale;
varying vec4 vFinishEnv;
varying vec4 vFinishRest;` : '',
        vertexMain: full ? /* glsl */ `{
	vec3 p = transformed;
	vec3 n = normalize( objectNormal );
	vec3 d = normalize( mix( reflect( normalize( p - uBodyFromView[ 3 ].xyz ), n ), n, ${f(REFLECT_BLUR)} ) );
	float band = 1.0 - smoothstep( 0.06, 0.14, abs( ( modelMatrix * vec4( d, 0.0 ) ).y ) );
	float ground = smoothstep( 0.04, - 0.08, d.y );
	vec3 colour = uHorizonRadiance;
	if ( ground > 0.0 ) {
		float t = ( uGroundY - p.y ) / min( d.y, - 1e-3 );
		vec2 hit = abs( p.xz + d.xz * t + uSunDirBody.xz * ( ${f(FOOT_HEIGHT)} / max( uSunDirBody.y, 0.1 ) ) ) - vec2( ${f(foot[0])}, ${f(foot[1])} );
		float shade = 1.0 - smoothstep( 0.0, ${f(FOOT_SOFT)}, max( hit.x, hit.y ) );
		colour = mix( uGroundRadiance[ 0 ] + uGroundRadiance[ 1 ] * ( uSunVisible * ( 1.0 - shade ) ), uHorizonRadiance, 1.0 - exp( - 0.025 * t ) );
		vec3 inv = sign( d ) / max( abs( d ), vec3( 1e-5 ) );
		vec3 t0 = ( uWingBox[ 0 ] - p ) * inv;
		vec3 t1 = ( uWingBox[ 1 ] - p ) * inv;
		vec3 tl = min( t0, t1 );
		vec3 th = max( t0, t1 );
		float tn = max( max( tl.x, tl.y ), tl.z );
		// Through the top face only (the y slab is the entry): the face the wing's albedo is fitted on.
		float top = step( max( tl.x, tl.z ), tl.y );
		colour = mix( colour, uWingRadiance, top * step( 0.01, tn ) * step( tn, min( min( th.x, th.y ), th.z ) ) * step( tn, t ) );${haloId === undefined ? '' : `
		// The halo's down rays meet the cockpit (the tub, the driver), not the road.
		colour = mix( colour, uTubRadiance, ( 1.0 - step( 0.5, abs( floor( aPadok.a * 8.0 + 0.5 ) - ${f(haloId)} ) ) ) * smoothstep( - 0.05, - 0.35, d.y ) );`}
	}
	// radiance' = radiance × a + rgb: the env's sky, the horizon band, the road (the road and the
	// horizon are this frame's radiances: the paint's base environment strength, never the weather's).
	vFinishEnv = vec4( ( uHorizonRadiance * ( ( 1.0 - ground ) * band ) + colour * ground ) * ${f(PAINT_ENV_INTENSITY)}, ( 1.0 - ground ) * ( 1.0 - band ) ) * uEnvScale;
}
${REST_GLSL}` : '',
        fragmentHead,
        replace,
    };
}

/**
 * Full detail's rest-pose projection, per vertex (vFinishRest): the rest
 * position on the plane of the rest normal's dominant body axis, the lead of
 * that axis over the next one, and the axis. A triangle whose corners pick
 * different axes sits where two axes compete, where the margin fades the
 * weave out.
 */
const REST_GLSL = /* glsl */ `{
	vec3 a = abs( normal );
	float onX = step( max( a.y, a.z ), a.x );
	float onY = ( 1.0 - onX ) * step( a.z, a.y );
	float onZ = 1.0 - onX - onY;
	vec2 uv = onX * position.zy + onY * position.xz + onZ * position.xy;
	float lead = 2.0 * max( max( a.x, a.y ), a.z ) + min( min( a.x, a.y ), a.z ) - a.x - a.y - a.z;
	vFinishRest = vec4( uv, lead, onY + 2.0 * onZ );
}`;

/** The variant each material carries ('basic' | 'basic-raw' | 'full' | 'low' | 'ghost'), so a re-install is a no-op. */
const installed = new WeakMap();

/**
 * Installs (or switches the variant of) the finish on the player's paint.
 * At scene setup or on a tier change, never per frame: a variant change is a
 * new program (Game's warm-up compiles it).
 *
 * @param {THREE.MeshPhysicalMaterial} material  The player's createPaintMaterial
 * @param {FinishUniforms} uniforms
 * @param {{detail?: 'basic'|'full', lowPower?: boolean, carbon?: boolean}} [options]
 *        carbon: the P6 lacquer on the raw carbon (desktop Medium and up; full detail always has it)
 * @returns {boolean} Whether the program changed
 */
export function installPlayerFinish(material, uniforms, { detail = 'basic', lowPower = false, carbon = true } = {}) {
    const state = carMaterialState(material);
    if (state?.kind !== 'paint') {
        throw new Error('installPlayerFinish: not a P26 paint (createPaintMaterial)');
    }
    const full = detail === 'full' && !lowPower;
    const lacquered = !lowPower && (full || carbon);
    const variant = lowPower ? 'low' : full ? 'full' : lacquered ? 'basic' : 'basic-raw';
    if (installed.get(material) === variant) {
        return false;
    }
    const padok = state.padok;
    const wheels = Object.values(padok.wheels);
    // The contract's footprint: the outer tyre faces and the length (spec §3.1: 4.6 m at game scale).
    const foot = [
        Math.max(...wheels.map((wheel) => Math.abs(wheel.hub[0]) + wheel.width / 2)),
        (padok.real.lengthMm * padok.gameScale) / 2000,
    ];
    const glsl = finishGlsl({ full, carbon: lacquered, foot, haloId: padok.regions?.ids?.halo });
    if (full && twill === null) {
        twill = createTwillTexture();
        twillUniform.value = twill;
    }
    applyPatch(material, {
        name: FINISH_PATCH,
        // tTwill on every variant (only full samples it): see twillUniform.
        uniforms: { ...uniforms, tTwill: twillUniform },
        defines: full ? { PADOK_FINISH_FULL: '' } : null,
        ...glsl,
    });
    installed.set(material, variant);
    return true;
}

/**
 * Takes the finish off (a tier change to R, visualsV2 off, dispose). Off a
 * paint, the twill is out of Game.dispose's reach (it finds textures through
 * patch uniforms), so the renderer lets go of it here; it uploads again if
 * the full finish comes back.
 *
 * @param {THREE.Material} material
 * @returns {boolean} Whether it was there
 */
export function removePlayerFinish(material) {
    const variant = installed.get(material);
    installed.delete(material);
    const removed = removePatch(material, FINISH_PATCH);
    if (removed && variant !== 'ghost') {
        twill?.dispose();
    }
    return removed;
}

/**
 * The ghost pillar (car-halo-ghost) under the same tunnel scale as the paint
 * it stands for (its finish follows the halo lacquer: carPaint
 * setHaloLacquer; its environment the weather, as every P26 material's):
 * uEnvScale on every IBL input.
 *
 * @param {THREE.MeshStandardMaterial} ghostMaterial
 * @param {FinishUniforms} uniforms
 * @returns {boolean} Whether the program changed
 */
export function finishGhostPillar(ghostMaterial, uniforms) {
    if (installed.get(ghostMaterial) === 'ghost') {
        return false;
    }
    applyPatch(ghostMaterial, {
        name: FINISH_PATCH,
        uniforms: { uEnvScale: uniforms.uEnvScale },
        fragmentHead: 'uniform float uEnvScale;',
        replace: [
            [
                'lights_fragment_maps',
                /* glsl */ `#include <lights_fragment_maps>
#if defined( RE_IndirectSpecular )
	radiance *= uEnvScale;
#endif
#if defined( RE_IndirectDiffuse )
	iblIrradiance *= uEnvScale;
#endif`,
            ],
        ],
    });
    installed.set(ghostMaterial, 'ghost');
    return true;
}

/**
 * @typedef {object} FinishFrame  Game fills one object in place per frame
 * @property {{sunDir: THREE.Vector3, sunColor: THREE.Color, hemiSky: THREE.Color, envIntensity: number,
 *   backgroundIntensity: number, horizonColor: THREE.Color, zenithColor: THREE.Color, overcast: number, night: boolean}} snapshot
 *   atmosphere.lightingSnapshot (this frame's)
 * @property {ArrayLike<number>|null} [asphalt]  The road's linear albedo (default ASPHALT_ALBEDO)
 * @property {string} tier                        renderTier.tier
 * @property {number} wet                         The road's wetness 0..1 (snapshot.wet)
 * @property {number} cockpitTunnel               Game.cockpitTunnel 0..1
 * @property {boolean} tunnelLit                  Game's D5 switch
 * @property {THREE.Matrix4} bodyWorld            The player's rig.body.matrixWorld (a reference)
 * @property {THREE.Matrix4} cameraWorld          The drawing camera's matrixWorld (a reference)
 * @property {number} sunIntensity                The sun light's intensity now
 * @property {number} cloudK                      The cloud shadow at the car (1 = none)
 */

const bodyInverse = new THREE.Matrix4();
const scratch = new Float64Array(9);

/**
 * Per frame, every view (chase, onboard, TV): the lighting, the body frame
 * and the tier's gloss into the uniforms. Allocation-free.
 *
 * @param {FinishUniforms} u
 * @param {FinishFrame} frame
 */
export function updateFinish(u, frame) {
    const snap = frame.snapshot;
    bodyInverse.copy(frame.bodyWorld).invert();
    u.uBodyFromView.value.multiplyMatrices(bodyInverse, frame.cameraWorld);
    u.uSunDirBody.value.copy(snap.sunDir).transformDirection(bodyInverse);

    const night = snap.night === true;
    const gloss = FINISH_GLOSS[frame.tier] ?? FINISH_GLOSS.H;
    u.uGlossRoughIbl.value = gloss[0];
    const sunSpecular = snap.sunSpecular;
    const overcast = night || !(sunSpecular < 1) ? 0 : clamp01((1 - sunSpecular) / (1 - WEATHER_WET.sunSpecular));
    u.uGlossRoughDirect.value = gloss[1] + (OVERCAST_COAT - gloss[1]) * overcast;
    u.uEnvScale.value = frame.tunnelLit ? 1 : 1 - (1 - TUNNEL_ENV) * clamp01(frame.cockpitTunnel);
    u.uSunVisible.value = night ? 0 : Number.isFinite(frame.cloudK) ? clamp01(frame.cloudK) : 1;

    // Irradiance on a level road per unit albedo, three's convention (direct and hemisphere / π):
    // ambient = hemisphere sky / π + the env's up radiance (horizon / zenith mean) × env intensity;
    // sun = intensity × colour × max(sin elevation, 0) / π.
    const env = night ? 0 : snap.envIntensity;
    const sunLevel = ((Number.isFinite(frame.sunIntensity) ? frame.sunIntensity : 0) * Math.max(snap.sunDir.y, 0)) / Math.PI;
    const horizon = snap.horizonColor;
    const zenith = snap.zenithColor;
    scratch[0] = snap.hemiSky.r / Math.PI + 0.5 * (horizon.r + zenith.r) * env;
    scratch[1] = snap.hemiSky.g / Math.PI + 0.5 * (horizon.g + zenith.g) * env;
    scratch[2] = snap.hemiSky.b / Math.PI + 0.5 * (horizon.b + zenith.b) * env;
    // By night green stands for the light: the tyre takes it grey.
    u.uTyreShade.value = night ? TYRE_SHADE_NIGHT * scratch[1] : TYRE_SHADE * env * (1 - 0.5 * clamp01(snap.overcast));
    scratch[3] = snap.sunColor.r * sunLevel;
    scratch[4] = snap.sunColor.g * sunLevel;
    scratch[5] = snap.sunColor.b * sunLevel;
    const a = frame.asphalt ?? ASPHALT_ALBEDO;
    const wet = clamp01(frame.wet);
    const ground = u.uGroundRadiance.value;
    const sunVisible = u.uSunVisible.value;
    const wing = u.uWingAlbedo.value;
    for (let c = 0; c < 3; c++) {
        const h = c === 0 ? horizon.r : c === 1 ? horizon.g : horizon.b;
        const ambient = a[c] * scratch[c];
        const sun = a[c] * scratch[c + 3];
        ground[c] = ambient + (WET_GROUND.dry * ambient + WET_GROUND.horizon * h - ambient) * wet;
        ground[c + 3] = sun + (WET_GROUND.dry - 1) * sun * wet;
        scratch[c + 6] = (c === 0 ? wing.r : c === 1 ? wing.g : wing.b) * (scratch[c] + scratch[c + 3] * sunVisible);
    }
    // Field stores, not setRGB: a call that TurboFan does not inline boxes its three double arguments.
    const wingRadiance = u.uWingRadiance.value;
    wingRadiance.r = scratch[6];
    wingRadiance.g = scratch[7];
    wingRadiance.b = scratch[8];
    const tub = u.uTubRadiance.value;
    tub.r = TUB_SHADE * scratch[0];
    tub.g = TUB_SHADE * scratch[1];
    tub.b = TUB_SHADE * scratch[2];
    u.uHorizonRadiance.value.copy(horizon);
}

/**
 * @param {number} value
 * @returns {number} value in [0, 1] (0 for NaN)
 */
function clamp01(value) {
    return value > 0 ? (value < 1 ? value : 1) : 0;
}

// ── Game adapter ─────────────────────────────────────────────────────────
//
// Game's side of the wiring lives here, in the lazy chunk, so the Game chunk
// carries three calls: syncPlayerFinish from #applyShadowTier (and after a
// rival rebuild), stepPlayerFinish from #stepShadows. The adapter reads the
// Game's own fields; it never writes one (stepPlayerFinish refreshes the
// body's and the camera's world matrices, as the render would).

/**
 * @typedef {object} FinishSession  One per Game
 * @property {FinishUniforms} uniforms
 * @property {FinishFrame} frame
 * @property {THREE.Material[]} patched  The materials that carry the finish now
 * @property {boolean} enabled
 * @property {Float64Array} weather  [0]: the weather's environment factor now on every car (module header)
 * @property {boolean} loaded  loadParts has run
 * @property {import('./nightCarEnv.js').NightCarEnv|null} night  The picture every car reflects at a night track
 * @property {boolean} driverView  The player's car wears the driver's colours now (paintDriverView)
 * @property {object|null} [links]  Game's carLinks they were last given to
 * @property {THREE.BufferGeometry} [body]  What the player's body was last given to draw
 * @property {Map<THREE.BufferGeometry, THREE.BufferGeometry>} twins  darkTwin's
 */

/** @type {WeakMap<object, FinishSession>} */
const sessions = new WeakMap();

/**
 * Settles, and never rejects, once the car's lazy parts are downloaded and
 * built (loadParts; every Game's so far). A live binding: Game's warm-up reads
 * it when it waits, so the parts link behind the loading screen.
 */
export let loading = Promise.resolve();

/**
 * The desktop car's lazy parts, once per Game, on a car that wears the finish:
 * the driver (carDriver.js) and, at a night track, the picture the cars
 * reflect (nightCarEnv.js). One that fails to load or throws is left out with
 * a warning: today's car, never a failed game.
 *
 * @param {object} game
 * @param {FinishSession} session
 */
function loadParts(game, session) {
    session.loaded = true;
    const part = (download, build) => download.then((module) => game.disposed || build(module)).catch(console.warn);
    loading = Promise.all([
        loading,
        part(import('./carDriver.js'), (module) => module.attachDriver(game)),
        game.atmosphere?.night && part(import('./nightCarEnv.js'), (module) => {
            session.night = module.buildNightCarEnv(game);
            dressCars(game, session);
        }),
    ]);
}

/** A P26 material's own environment strength before the weather (its creation value), by material. */
const envBase = new WeakMap();

const colour = new THREE.Color();

/**
 * What the switch puts on every car, the player's and the rivals'. Value
 * writes only; the procedural stand-in keeps its own look.
 *   - The halo lacquer, and the P7 film (on phones the player's only).
 *   - The weather's environment factor k (module header) on the P26 paints,
 *     tyres, trim and ghost pillar: envMapIntensity = base × k, 1 while the
 *     switch is off. The base is read once, before the first write. Game
 *     rewrites the mirror glass's strength every frame (#followCockpitTunnel),
 *     so the glass takes k through game.carWeatherEnv.
 *   - The tyres (TYRES) and, on desktop, their tread (carTyres.js). Never taken
 *     back: the switch goes off only on tier R, whose stock material reads
 *     vertex colours.
 *   - The night picture, once there is one; the scene's own map again while
 *     the switch is off.
 *
 * @param {object} game
 * @param {FinishSession} session
 * @returns {boolean} Whether a program changed
 */
function dressCars(game, session) {
    let changed = false;
    const { enabled, night } = session;
    const { carRig, lowPower, scene } = game;
    const k = enabled ? session.weather[0] : 1;
    const [rubber, cover, far, ring] = lowPower ? TYRES_PHONE : TYRES;
    game.carWeatherEnv = k;
    for (const rig of [carRig, ...(game.opponents ?? []).map((opp) => opp.rig)].filter(Boolean)) {
        const paints = rig.paintMaterials ?? [];
        const coated = [...paints, ...(rig.wheelMaterials ?? [])];
        const ghost = rig.haloGhost?.material;
        setHaloLacquer([...paints, ghost], enabled);
        setWetFilm(lowPower && rig !== carRig ? [] : coated, enabled);
        for (const material of [...coated, rig.carMaterials?.trim, ghost]) {
            const state = carMaterialState(material);
            if (!state) {
                continue;
            }
            if (!envBase.has(material)) {
                envBase.set(material, material.envMapIntensity);
            }
            material.envMapIntensity = envBase.get(material) * k;
            const regions = state.padok.regions;
            if (enabled && state.kind === 'paint') {
                colour.set(far).toArray(state.uniforms.uSlot.value, regions.ids.tcam * 3);
            } else if (enabled && state.kind === 'tyre') {
                colour.set(rubber).toArray(state.uniforms.uZone.value, regions.tyre_zone_ids.rubber * 3);
                colour.set(cover).toArray(state.uniforms.uZone.value, regions.tyre_zone_ids.cover * 3);
                colour.toArray(state.uniforms.uZone.value, regions.tyre_zone_ids.cover_ring * 3);
                if (ring) {
                    state.dryCompound.set(ring);
                    changed = applyTread(material, session.uniforms) || changed;
                }
            }
        }
        // The ring again, under the weather that is on: a wet track shows intermediates.
        rig.setWet?.(rig.wet);
        if (night) {
            rig.setEnvironment(enabled ? night.texture : scene.environment, enabled ? night.rotation : scene.environmentRotation);
        }
    }
    return changed;
}

/**
 * The geometry the driver sees: the same buffers, with the mirror housings and
 * the pillar's foot in the halo's slot. In the car file they are `prow`, which
 * also paints the sidepods. Kept by the session, not beside the template: what
 * outlives a Game holds on to its renderer (carModel.js templateResources).
 *
 * @param {Map<THREE.BufferGeometry, THREE.BufferGeometry>} twins  The session's, by own geometry
 * @param {THREE.BufferGeometry} own  The body, the pillar or its foot (body frame)
 * @param {Record<string, number>} ids  Region ids by slot name
 * @returns {THREE.BufferGeometry}
 */
function darkTwin(twins, own, { prow, halo }) {
    let twin = twins.get(own);
    const { position, aPadok } = own.attributes;
    if (!twin && aPadok) {
        const data = aPadok.clone();
        for (let i = 0; i < data.count; i++) {
            // Over the sidepods and ahead of the seat: the foot within 3 cm of the middle, the mirrors past 37 cm; the nose is between.
            if (position.getY(i) > 0.569 && position.getZ(i) > 0 && Math.abs(Math.abs(position.getX(i)) - 0.2) > 0.17 && Math.round(data.getW(i) * 8) === prow) {
                data.setW(i, halo / 8);
            }
        }
        twin = Object.assign(new THREE.BufferGeometry(), {
            index: own.index,
            attributes: { ...own.attributes, aPadok: data },
            boundingSphere: own.boundingSphere,
            userData: { ...own.userData, own },
        });
        twins.set(own, twin);
    }
    // The rescue tier's body has no regions; car.js swaps it out after this.
    return twin ?? own;
}

/**
 * The player's car for the camera that is on (DRIVER_HALO). Written when that
 * changes, when the links' chunk has landed, and when the body is back in its
 * own geometry (a rescue tier left in the driver's view: car.js puts it on
 * after syncPlayerFinish). Allocation-free while nothing changes.
 *
 * @param {object} game  Game (carRig, carLinks)
 * @param {FinishSession} session
 * @param {boolean} driver  The driver's eye is the camera
 */
function paintDriverView({ carRig, carLinks }, session, driver) {
    const { parts } = carRig;
    if (driver === session.driverView && carLinks === session.links && parts?.body.geometry === session.body) {
        return;
    }
    session.driverView = driver;
    session.links = carLinks;
    for (const material of session.patched) {
        const { padok, paletteKey, uniforms } = carMaterialState(material);
        const { ids, palettes } = padok.regions;
        const { carbon, halo } = palettes[paletteKey];
        if (uniforms) {
            colour.set(driver ? DRIVER_HALO : carbon).toArray(uniforms.uSlot.value, ids.carbon * 3);
            carLinks?.mesh.material.color.copy(colour);
            colour.set(driver ? DRIVER_HALO : halo).toArray(uniforms.uSlot.value, ids.halo * 3);
            for (const mesh of [parts?.body, parts?.haloPillar, carRig.haloPlinth]) {
                if (mesh) {
                    const own = mesh.geometry.userData.own ?? mesh.geometry;
                    mesh.geometry = driver ? darkTwin(session.twins, own, ids) : own;
                }
            }
        } else {
            material.color.set(driver ? DRIVER_HALO : halo);
        }
    }
    session.body = parts?.body.geometry;
}

/**
 * The Game's finish session (created on first use).
 *
 * @param {object} game
 * @returns {FinishSession}
 */
export function finishSession(game) {
    let session = sessions.get(game);
    if (!session) {
        session = {
            uniforms: createFinishUniforms(),
            frame: {
                snapshot: null, asphalt: null, tier: 'H', wet: 0, cockpitTunnel: 0, tunnelLit: false,
                bodyWorld: null, cameraWorld: null, sunIntensity: 0, cloudK: 1,
            },
            patched: [],
            enabled: false,
            weather: Float64Array.of(1),
            loaded: false,
            night: null,
            driverView: false,
            twins: new Map(),
        };
        sessions.set(game, session);
    }
    return session;
}

/**
 * Brings the player's car and every rival's to the switch (visualsV2 &&
 * tier !== R): the finish on the player's paint after car-light (detail from
 * the render tier), the ghost pillar under the same IBL scale, the driver's
 * colours if his view is on, the wing box once the template is there; every car
 * dressed (dressCars); the player's mirrors and lazy parts. Scene setup and
 * tier changes only.
 *
 * @param {object} game  Game (reads carRig, opponents, carEffects, carTemplate, renderTier, lowPower, atmosphere, scene)
 * @param {boolean} enabled
 * @returns {boolean} Whether a program changed (warm up then)
 */
export function syncPlayerFinish(game, enabled) {
    const session = finishSession(game);
    session.enabled = enabled;
    const rig = game.carRig;
    const on = enabled && Boolean(game.carEffects);
    // The P26's paints only: the procedural stand-in (the GLB did not load) has carEffects too,
    // and its plain MeshPhysicalMaterial keeps its own look (installPlayerFinish would throw).
    const paints = on ? (rig.paintMaterials ?? []).filter((material) => carMaterialState(material)?.kind === 'paint') : [];
    const ghost = rig.haloGhost?.material ?? null;
    let changed = false;
    if (!on) {
        paintDriverView(game, session, false);
    }
    for (const material of session.patched) {
        if (!paints.includes(material) && !(on && material === ghost)) {
            changed = removePlayerFinish(material) || changed;
        }
    }
    const detail = game.renderTier?.paint?.detail ?? 'basic';
    // Desktop Low (no composer) has the low cockpit's tub: the raw carbon keeps its own finish there.
    const carbon = game.renderTier?.tier !== 'L';
    for (const material of paints) {
        changed = installPlayerFinish(material, session.uniforms, { detail, lowPower: game.lowPower === true, carbon }) || changed;
    }
    if (on && ghost) {
        changed = finishGhostPillar(ghost, session.uniforms) || changed;
    }
    session.patched = on && ghost ? [...paints, ghost] : paints;
    // The driver's geometry is made here, behind the loading screen: 36,000 vertices at his first look would be a hitch.
    paintDriverView(game, session, ghost !== null);
    // The still behind the start menu is drawn before the first frame steps, in the player's saved view.
    paintDriverView(game, session, paints.length > 0 && rig.onboardView?.onboard === true);
    const box = session.uniforms.uWingBox.value;
    if (on && game.carTemplate && box[0] > box[3]) {
        fitWingBox(game.carTemplate, session.uniforms);
    }
    changed = dressCars(game, session) || changed;
    if (paints.length > 0) {
        changed = attachMirrors(rig, { lowPower: game.lowPower === true }) || changed;
        if (!game.lowPower && !session.loaded) {
            loadParts(game, session);
        }
    }
    return changed;
}

/**
 * Every car as the session's switch has it, after every rival rebuild
 * (setOpponents): a rebuilt rig starts at its own values.
 *
 * @param {object} game
 */
export function syncRivalPaints(game) {
    dressCars(game, finishSession(game));
}

/**
 * Per live, launch or replay frame (Game #stepShadows), every view: fills the
 * session's frame from the Game and updates the uniforms. Allocation-free; a
 * no-op while nothing carries the finish. The cloud shadow at the car comes
 * from the Game's field (cockpitLightRig.cloudK, written just before), not
 * as an argument: a double passed to a call V8 does not inline is boxed.
 *
 * @param {object} game  Game (reads lightingSnap, renderTier, cockpitTunnel, tunnelLit, carRig, camera, sun,
 *        cockpitLightRig.cloudK; refreshes carRig.body's and camera's matrixWorld)
 */
export function stepPlayerFinish(game) {
    const session = sessions.get(game);
    const snap = game.lightingSnap;
    if (!session || session.patched.length === 0 || !snap) {
        return;
    }
    // This frame's body and eye: without an active CSM (phones; desktop with CSM off) one or the other
    // is still last frame's here, and a stale eye slides the reflections by v·dt (2.6 m at 280 km/h, 30 Hz).
    const body = game.carRig.body;
    body.updateWorldMatrix(true, false);
    game.camera.updateWorldMatrix(true, false);
    // The camera has told the rig its view by now (camera.js syncOnboardView: chase, onboard, every replay camera).
    paintDriverView(game, session, game.carRig.onboardView?.onboard === true);
    const frame = session.frame;
    frame.snapshot = snap;
    frame.tier = game.renderTier?.tier ?? 'H';
    frame.wet = snap.wet;
    frame.cockpitTunnel = game.cockpitTunnel;
    frame.tunnelLit = game.tunnelLit === true;
    frame.bodyWorld = body.matrixWorld;
    frame.cameraWorld = game.camera.matrixWorld;
    frame.sunIntensity = game.sun.intensity;
    frame.cloudK = game.cockpitLightRig.cloudK;
    updateFinish(session.uniforms, frame);
    // The weather's environment factor, in steps of 1/WEATHER_STEPS: written to the cars only when it
    // moves (the rain's 2 s ease: about 18 writes). A material's envMapIntensity is a boxed field, so a
    // write allocates a heap number per material; held weather writes nothing.
    const weather = snap.night === true ? 1 : Math.round(clamp01(snap.envIntensity / DRY_ENV_INTENSITY) * WEATHER_STEPS) / WEATHER_STEPS;
    // Game points every car back at the scene's map whenever that changes (#pointCarsAtEnvironment).
    if (weather !== session.weather[0] || (session.night && game.carRig.environment.texture !== session.night.texture)) {
        session.weather[0] = weather;
        dressCars(game, session);
    }
    stepMirrors(game);
}
