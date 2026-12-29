/**
 * The ground of the real wood (realNature.js): photographed forest floor under
 * the crowns, meadow beside them, patches of colour at three sizes, shade at
 * the feet of the trees and plants; and the verge as short grass of the same photograph. Patches
 * over the surface shader's own (surfaceShader.js), which stay as they are.
 *
 * Which photographs lie where, and in what colours, is a circuit's line
 * (nature/*.js `ground`, `verge`). What the land's own vertex colours say
 * comes back through one attribute (landShares): the night's falloff as
 * brightness, a street circuit's paving and the join to the verge as shares.
 */

import * as THREE from 'three';
import { applyPatch, removePatch } from './materialPatch.js';
import { MIST, hills, mist } from './naturePlants.js';
import { getNoiseTexture } from './noiseTex.js';
import { NIGHT_GROUND_START, URBAN_REACH, VERGE_GONE, VERGE_KEPT, nightGroundFade } from './terrain.js';

const PATCH = 'nature-ground';

/** Linear colours: what a photograph's mean becomes. */
const PALETTE = {
    green: [0.12, 0.112, 0.055],
    straw: [0.225, 0.177, 0.102],
    rust: [0.165, 0.103, 0.062],
    needles: [0.078, 0.06, 0.038],
    moss: [0.062, 0.077, 0.03],
};

/** A photograph over its mean, at two scales turned against one another: no tile shows. */
const DETAIL = `vec2 natureDx;
vec2 natureDy;
float natureBank;
vec3 natureDetail( sampler2D photo, vec2 at, vec2 dx, vec2 dy, vec4 mean ) {
	const mat2 turned = mat2( 0.8, 0.6, - 0.6, 0.8 );
	vec3 a = textureGrad( photo, at * mean.w, dx * mean.w, dy * mean.w ).rgb;
	vec3 b = textureGrad( photo, turned * at * mean.w * 0.27, turned * dx * mean.w * 0.27, turned * dy * mean.w * 0.27 ).rgb;
	return mix( a, b, 0.4 ) / mean.rgb;
}`;

const VARYING = 'varying vec3 vNature;';
const VERTEX = 'vNature = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;';

/**
 * What today's land says beside its colour (terrain.js buildTerrain writes it into the vertex colours): the attribute
 * aNature, 0 where the photographs lie in full light. x: light lost to the night; y: share of today's own surface (the
 * paving of a street circuit); z: share of the verge's colours, which run out into the land.
 *
 * @param {THREE.BufferGeometry} geometry  The terrain's
 * @param {{edgeDistAt: (x: number, z: number) => number, vergeColor: THREE.Color|null}} sampler
 * @param {{night: object|null, street: boolean, join: boolean}} land  night: terrain.js nightGroundCurve
 * @returns {() => void} Takes it off again
 */
export function landShares(geometry, sampler, { night, street, join }) {
    const { position } = geometry.attributes;
    const shares = new Float32Array(position.count * 3);
    const start = street ? NIGHT_GROUND_START.street : NIGHT_GROUND_START.verge;
    for (let v = 0; v < position.count; v++) {
        const edge = sampler.edgeDistAt(position.getX(v), position.getZ(v));
        shares[v * 3] = night ? 1 - nightGroundFade(Math.max(edge, start), night) : 0;
        shares[v * 3 + 1] = street ? 1 - THREE.MathUtils.smoothstep(edge, 0, URBAN_REACH) : 0;
        shares[v * 3 + 2] = join && sampler.vergeColor ? 1 - THREE.MathUtils.smoothstep(edge, VERGE_KEPT, VERGE_GONE) : 0;
    }
    geometry.setAttribute('aNature', new THREE.BufferAttribute(shares, 3));

    return () => geometry.deleteAttribute('aNature');
}

/** The verge's two colours: the line's own, or the open land's green and straw at the light today's verge has. */
export function vergeColours(settings, mean) {
    if (settings.verge) {
        return settings.verge;
    }
    const { green, straw } = { ...PALETTE, ...settings.ground?.palette };
    const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // Straw's share over a whole lap: the middle of the noise, times what patchVerge takes of it.
    const scale = lum([mean.r, mean.g, mean.b]) / (0.57 * lum(green) + 0.43 * lum(straw));

    return [green, straw].map((colour) => colour.map((x) => x * scale));
}

/**
 * @param {THREE.Material} material  The terrain's
 * @param {Record<string, THREE.Texture>} maps  floor, floorN, meadow, meadowN
 * @param {{texture: THREE.Texture, field: THREE.Vector4, sun: {sunElevation: number, sunAzimuth: number}}} cover  realNature.js coverTexture
 * @param {{floor: {metres: number, mean: number[]}, meadow: {metres: number, mean: number[]}}} ground  The two surfaces: under the crowns, in the open
 * @param {object} settings  The circuit's line
 * @param {number[][]} verge  vergeColours()
 * @returns {() => void} Takes the patch off again
 */
export function patchGround(material, maps, cover, ground, settings, verge) {
    const palette = { ...PALETTE, ...settings.ground?.palette };
    const uniforms = {
        tNatureNoise: { value: getNoiseTexture() },
        // The plants' own: with less of it the land stood dark behind pale plants, and beat between them at speed.
        uMist: { value: mist(settings) },
        uHills: { value: hills(settings) },
        tNatureCover: { value: cover.texture },
        uNatureField: { value: cover.field },
        /** Metres over the land towards the sun for one metre up: where the crown stands whose shade falls here */
        uNatureSun: { value: towardsSun(cover.sun) },
        tFloor: { value: maps.floor },
        tFloorN: { value: maps.floorN },
        tMeadow: { value: maps.meadow },
        tMeadowN: { value: maps.meadowN },
        uFloorMean: { value: new THREE.Vector4(...ground.floor.mean, 1 / ground.floor.metres) },
        uMeadowMean: { value: new THREE.Vector4(...ground.meadow.mean, 1 / ground.meadow.metres) },
        /** 1: the wood's floor climbs a steep bank; 0: the open land's surface does */
        uBankWood: { value: settings.ground?.bank === settings.ground?.wood ? 1 : 0 },
        uVergeFresh: { value: new THREE.Vector3(...verge[0]) },
        uVergeDry: { value: new THREE.Vector3(...verge[1]) },
    };
    for (const [name, colour] of Object.entries(palette)) {
        uniforms[`uNature_${name}`] = { value: new THREE.Vector3(...colour) };
    }
    applyPatch(material, {
        name: PATCH,
        uniforms,
        vertexHead: `${VARYING}\nattribute vec3 aNature;\nvarying vec3 vLand;`,
        vertexMain: `${VERTEX}\n\tvLand = aNature;`,
        fragmentMain: MIST,
        fragmentHead: `${VARYING}
varying vec3 vLand;
uniform float uBankWood;
uniform vec3 uVergeFresh;
uniform vec3 uVergeDry;
uniform vec3 uMist;
uniform vec3 uHills;
uniform sampler2D tNatureNoise;
uniform sampler2D tNatureCover;
uniform sampler2D tFloor;
uniform sampler2D tFloorN;
uniform sampler2D tMeadow;
uniform sampler2D tMeadowN;
uniform vec4 uNatureField;
uniform vec2 uNatureSun;
uniform vec4 uFloorMean;
uniform vec4 uMeadowMean;
${Object.keys(palette).map((name) => `uniform vec3 uNature_${name};`).join('\n')}
float natureWood;
vec2 natureAt;
${DETAIL}`,
        replace: [
            // Before the vertex colours the diffuse holds the surface shader's own part: its broad noise and the rain.
            ['color_fragment', `	vec3 natureKept = diffuseColor.rgb;
	#include <color_fragment>
	{
		vec2 nAt = vNature.xz;
		vec4 nCover = texture2D( tNatureCover, ( nAt - uNatureField.xy ) * uNatureField.zw );
		vec3 nUp = normalize( vNormal ) * mat3( viewMatrix );
		// Patches at three sizes: some steps, some tens of steps, a field.
		vec4 nTiny = texture2D( tNatureNoise, nAt / 11.0 );
		vec4 nSmall = texture2D( tNatureNoise, nAt / 47.0 );
		vec4 nMiddle = texture2D( tNatureNoise, nAt / 210.0 + 0.37 );
		vec4 nLarge = texture2D( tNatureNoise, nAt / 1100.0 + 0.71 );
		// On a steep bank the photographs lie on its side, not under it: seen from above they ran down it in streaks.
		float nSteep = 1.0 - nUp.y + ( nTiny.b - 0.5 ) * 0.09;
		natureBank = step( 0.17, nSteep );
		bool nTurned = abs( nUp.x ) + ( nTiny.r - 0.5 ) * 0.3 > abs( nUp.z );
		vec3 nDx = dFdx( vNature );
		vec3 nDy = dFdy( vNature );
		natureAt = natureBank < 0.5 ? nAt : nTurned ? vNature.zy : vNature.xy;
		natureDx = natureBank < 0.5 ? nDx.xz : nTurned ? nDx.zy : nDx.xy;
		natureDy = natureBank < 0.5 ? nDy.xz : nTurned ? nDy.zy : nDy.xy;
		natureWood = smoothstep( 0.3, 0.62, nCover.g + ( nSmall.r - 0.5 ) * 0.5 + ( nMiddle.r - 0.5 ) * 0.4 );
		// A steep bank is no meadow: the wood's floor climbs it.
		natureWood = max( natureWood, uBankWood * smoothstep( 0.12, 0.3, 1.0 - nUp.y + ( nSmall.b - 0.5 ) * 0.12 ) );
		float nStraw = smoothstep( 0.24, 0.6, nSmall.g * 0.4 + nMiddle.g * 0.3 + nLarge.g * 0.15 + nTiny.g * 0.15 );
		float nRust = smoothstep( 0.5, 0.66, nSmall.b * 0.45 + nMiddle.b * 0.35 + nTiny.b * 0.2 );
		// Beside the verge the open land wears its colours: no seam behind the rail.
		vec3 nOpen = mix( mix( mix( uNature_green, uNature_straw, nStraw ), uNature_rust, nRust * 0.75 ), mix( uVergeFresh, uVergeDry, nStraw * 0.85 ), vLand.z );
		vec3 nMeadow = nOpen * natureDetail( tMeadow, natureAt, natureDx, natureDy, uMeadowMean );
		vec3 nNeedles = mix( uNature_needles, uNature_rust, 0.45 * nRust * natureBank );
		vec3 nFloor = mix( nNeedles, uNature_moss, smoothstep( 0.42, 0.66, nSmall.a * 0.6 + nMiddle.a * 0.4 ) ) * natureDetail( tFloor, natureAt, natureDx, natureDy, uFloorMean );
		// The crowns' own soft shade, on the land alone: read towards the sun at two heights, its edge broken by the noise.
		vec2 nLean = uNatureSun * ( 0.85 + 0.3 * nSmall.a );
		float nShade = texture2D( tNatureCover, ( nAt + nLean * 9.0 - uNatureField.xy ) * uNatureField.zw ).r * 0.5
			+ texture2D( tNatureCover, ( nAt + nLean * 16.0 - uNatureField.xy ) * uNatureField.zw ).r * 0.5;
		// Under a stem, in the wood's shade, in the wood at all, among low plants.
		vec3 nToday = diffuseColor.rgb;
		diffuseColor.rgb = mix( nMeadow, nFloor, natureWood ) * ( 1.0 - 0.55 * nCover.r ) * ( 1.0 - 0.38 * nShade ) * ( 1.0 - 0.25 * nCover.g ) * ( 1.0 - 0.45 * nCover.b );
		float nFine = natureBank < 0.5 ? nTiny.r : textureGrad( tNatureNoise, natureAt / 11.0, natureDx / 11.0, natureDy / 11.0 ).r;
		diffuseColor.rgb *= ( 0.74 + 0.52 * nFine ) * ( 0.86 + 0.28 * nSmall.a ) * natureKept * ( 1.0 - vLand.x );
		diffuseColor.rgb = mix( diffuseColor.rgb, nToday, vLand.y );
	}`],
            ['emissivemap_fragment', `#include <emissivemap_fragment>
	{
		vec2 nBump = mix( textureGrad( tMeadowN, natureAt * uMeadowMean.w, natureDx * uMeadowMean.w, natureDy * uMeadowMean.w ).xy,
			textureGrad( tFloorN, natureAt * uFloorMean.w, natureDx * uFloorMean.w, natureDy * uFloorMean.w ).xy, natureWood ) * 2.0 - 1.0;
		normal = normalize( normal + ( viewMatrix * vec4( nBump.x, 0.0, - nBump.y, 0.0 ) ).xyz * mix( 0.9, 0.6, natureBank ) * ( 1.0 - vLand.y ) );
	}`],
            ['lights_fragment_end', '#include <lights_fragment_end>\n\treflectedLight.indirectSpecular *= 0.35;\n\treflectedLight.directSpecular *= 0.35;'],
        ],
    });

    return () => removePatch(material, PATCH);
}

function towardsSun({ sunElevation, sunAzimuth }) {
    const sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - sunElevation), THREE.MathUtils.degToRad(sunAzimuth));

    return new THREE.Vector2(sun.x / sun.y, sun.z / sun.y);
}

/**
 * The verge as a photograph too: the meadow's picture in the short grass's colours, straw where it is dry. Of today's
 * own texture its light and dark stay (wear, wet, faint mowing stripes).
 *
 * @param {THREE.Material} material  surfaces.grass
 * @param {THREE.Texture} photo  Its surface: the open land's, or the one that `ground.verge` names
 * @param {{metres: number, mean: number[]}} surface  Of that photograph
 * @param {{verge: number[][], mown?: number, night?: object|null}} settings  verge: linear colours, fresh and dry; mown: the stripes' strength
 * @param {THREE.Color} mean  What the verge's texture averages to under its tint
 * @returns {() => void}
 */
export function patchVerge(material, photo, surface, { verge: [fresh, dry], mown = 0.04, sheen = 1, night = null }, mean) {
    applyPatch(material, {
        name: PATCH,
        uniforms: {
            tNatureNoise: { value: getNoiseTexture() },
            tMeadow: { value: photo },
            uMeadowMean: { value: new THREE.Vector4(...surface.mean, 1 / surface.metres) },
            uVergeFresh: { value: new THREE.Vector3(...fresh) },
            uVergeDry: { value: new THREE.Vector3(...dry) },
            /** 1 over the light of today's texture */
            uVergeOwn: { value: 1 / (0.2126 * mean.r + 0.7152 * mean.g + 0.0722 * mean.b) },
            /** How much of its light and dark stays: at night all of it, the light falls off with the distance */
            uVergeKept: { value: night ? 1 : 0.7 },
            /** How much of the mirrored light dry grass keeps: at a flat angle all of it lay over the verge as a pale film. */
            uVergeSheen: { value: sheen },
        },
        vertexHead: VARYING,
        vertexMain: VERTEX,
        fragmentHead: `${VARYING}
uniform sampler2D tNatureNoise;
uniform sampler2D tMeadow;
uniform vec4 uMeadowMean;
uniform vec3 uVergeFresh;
uniform vec3 uVergeDry;
uniform float uVergeOwn;
uniform float uVergeKept;
uniform float uVergeSheen;
${DETAIL}`,
        replace: [
            ['color_fragment', `#include <color_fragment>
	{
		vec2 nAt = vNature.xz;
		vec4 nTiny = texture2D( tNatureNoise, nAt / 11.0 );
		vec4 nSmall = texture2D( tNatureNoise, nAt / 47.0 );
		vec4 nMiddle = texture2D( tNatureNoise, nAt / 210.0 + 0.37 );
		float nDry = smoothstep( 0.3, 0.66, nSmall.g * 0.45 + nMiddle.g * 0.3 + nTiny.g * 0.25 );
		float nOwn = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) * uVergeOwn;
		vec3 nPhoto = natureDetail( tMeadow, nAt, dFdx( nAt ), dFdy( nAt ), uMeadowMean );
		diffuseColor.rgb = mix( uVergeFresh, uVergeDry, nDry * 0.85 ) * mix( vec3( dot( nPhoto, vec3( 0.333 ) ) ), nPhoto, 0.5 ) * mix( 1.0, nOwn, uVergeKept ) * ( 0.84 + 0.32 * nTiny.r );
	}`],
            ['lights_fragment_end', `#include <lights_fragment_end>
	{
		// Wet grass shines as before.
		float nSheen = mix( 1.0, uVergeSheen, smoothstep( 0.45, 0.7, roughnessFactor ) );
		reflectedLight.directSpecular *= nSheen;
		reflectedLight.indirectSpecular *= nSheen;
	}`],
        ],
    });
    // surfaceLooks.js mows Spa in stripes of a tenth: beside a photograph a trace of them is enough.
    const stripes = material.userData.patches?.map(({ uniforms }) => uniforms?.uMown?.value).find(Boolean);
    const strength = stripes?.y;
    if (stripes) {
        stripes.y = Math.min(mown, strength);
    }

    return () => {
        removePatch(material, PATCH);
        if (stripes) {
            stripes.y = strength;
        }
    };
}

/**
 * The dunes of scenery.js in the photograph of their sand: a skin of their own triangles on the drawn ones, a hair in
 * front, because the merged piece they lie in is drawn in one paint.
 *
 * @param {import('./scenery.js').PlantPiece[]} pieces
 * @param {THREE.Texture} photo
 * @param {{metres: number, mean: number[]}} surface
 * @param {number[][]} verge  vergeColours()
 * @param {Array<{dispose: () => void}>} disposables  Gets what has to be freed
 * @returns {THREE.Mesh[]} One for each piece of the scenery that holds dunes
 */
export function patchDunes(pieces, photo, surface, verge, disposables) {
    const byMesh = new Map();
    for (const piece of pieces) {
        byMesh.set(piece.mesh, [...(byMesh.get(piece.mesh) ?? []), piece]);
    }
    const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    material.name = 'nature-dune';
    patchVerge(material, photo, surface, { verge }, new THREE.Color(1, 1, 1));
    disposables.push(material);

    return [...byMesh].map(([mesh, own]) => {
        const { index, attributes } = mesh.geometry;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', attributes.position);
        geometry.setAttribute('normal', attributes.normal);
        const numbers = own.flatMap(({ start, count }) => Array.from(index.array.subarray(start, start + count)));
        geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(numbers), 1));
        geometry.boundingSphere = mesh.geometry.boundingSphere?.clone() ?? null;
        disposables.push(geometry);
        const skin = new THREE.Mesh(geometry, material);
        skin.name = 'nature-dune';
        skin.receiveShadow = true;

        return skin;
    });
}

/**
 * Weather on the map's houses: plaster in the wood's light, its stripes and windows half as hard, rain streaks and
 * damp from the noise. Fresh paint beside photographed trees reads as cardboard.
 *
 * @param {THREE.Material} material  facades.js buildingMaterial
 * @returns {() => void}
 */
export function patchWalls(material) {
    applyPatch(material, {
        name: PATCH,
        uniforms: { tNatureNoise: { value: getNoiseTexture() } },
        vertexHead: VARYING,
        vertexMain: VERTEX,
        fragmentHead: `${VARYING}\nuniform sampler2D tNatureNoise;`,
        replace: [
            ['color_fragment', `#include <color_fragment>
	{
		float nAlong = vNature.x + vNature.z;
		float nStreak = texture2D( tNatureNoise, vec2( nAlong / 7.0, vNature.y / 60.0 ) ).r;
		float nDamp = texture2D( tNatureNoise, vec2( nAlong / 41.0, vNature.y / 19.0 ) ).g;
		diffuseColor.rgb = mix( vec3( 0.24, 0.225, 0.19 ), diffuseColor.rgb, 0.62 ) * ( 0.5 + 0.34 * nStreak + 0.34 * nDamp );
	}`],
        ],
    });

    return () => removePatch(material, PATCH);
}

/**
 * The painted things beside the road (scenery.js: the service lane, pads, tents): what lies flat takes the grain and
 * the stains of the photographed floor, or a lane is a sheet of paper on it.
 *
 * @param {THREE.Material} material  The lit one of scenery.js
 * @param {THREE.Texture} photo  The floor under the crowns
 * @param {{metres: number, mean: number[]}} surface  Of that photograph
 * @returns {() => void}
 */
export function patchScenery(material, photo, surface) {
    applyPatch(material, {
        name: PATCH,
        uniforms: {
            tNatureNoise: { value: getNoiseTexture() },
            tFloor: { value: photo },
            uFloorMean: { value: new THREE.Vector4(...surface.mean, 1 / surface.metres) },
        },
        vertexHead: VARYING,
        vertexMain: VERTEX,
        fragmentHead: `${VARYING}\nuniform sampler2D tNatureNoise;\nuniform sampler2D tFloor;\nuniform vec4 uFloorMean;\n${DETAIL}`,
        replace: [
            ['color_fragment', `#include <color_fragment>
	{
		vec2 nAt = vNature.xz;
		float nFlat = smoothstep( 0.8, 0.95, abs( ( normalize( vNormal ) * mat3( viewMatrix ) ).y ) );
		float nGrain = dot( natureDetail( tFloor, nAt * 1.7, dFdx( nAt ) * 1.7, dFdy( nAt ) * 1.7, uFloorMean ), vec3( 0.333 ) );
		float nStain = 0.6 + 0.5 * texture2D( tNatureNoise, nAt / 9.0 ).r + 0.3 * texture2D( tNatureNoise, nAt / 37.0 ).g;
		diffuseColor.rgb *= mix( 1.0, mix( 1.0, nGrain, 0.6 ) * nStain, nFlat );
	}`],
        ],
    });

    return () => removePatch(material, PATCH);
}
