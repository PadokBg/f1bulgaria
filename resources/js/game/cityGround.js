/**
 * The foot of the real city (realCity.js): paving round the houses, asphalt
 * between them, stone where the land is steep, and the strip between the road
 * and its wall as a gutter of concrete in place of soil. Patches over the
 * surface shader's own (surfaceShader.js), which stay as they are.
 *
 * How bright the land is still follows what lay there, by day and by night:
 * behind the wire fence it is what the wire is seen against (circuits.js
 * terrain).
 */

import * as THREE from 'three';
import { SURFACE } from './cityForms.js';
import { FAMILIES, PER_FAMILY } from './cityMaterial.js';
import { SHADE_HEAD } from './cityShade.js';
import { applyPatch, hasPatch, removePatch } from './materialPatch.js';
import { getNoiseTexture } from './noiseTex.js';

const PATCH = 'city-ground';
const VARYING = 'varying vec3 vCityLand;';
const VERTEX = 'vCityLand = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;';

/** The layers of the kit's photographs. */
const PHOTO = Object.fromEntries(Object.entries(SURFACE).map(([name, kind]) => [name, kind - 32 + FAMILIES * PER_FAMILY]));

/**
 * The street that runs beside the circuit's wall, metres from the edge of the
 * race's asphalt: a pavement, its kerb, the carriageway with a line for parked
 * cars, a kerb, a pavement. All of it runs along the road: lines, no beats.
 */
const STREET = Object.freeze({ kerb: 7.2, line: 9.7, far: 14.6, end: 19.5, reach: 60 });

/** Metres round a house that are paved. */
const PAVED = 5;

/**
 * @param {THREE.Material} material  The terrain's
 * @param {THREE.DataArrayTexture} photographs  cityMaterial.js kitTextures
 * @param {{texture: THREE.Texture, field: THREE.Vector4}} cover  coverTexture
 * @param {number} gain  How much brighter paving is than the soil that lay there: still under a tenth of white behind the wire
 * @param {{night: boolean, shade: object|null, bounce: number}} light  shade: cityShade.js; bounce: cityKits.js
 * @returns {() => void} Takes the patch off again
 */
export function patchLand(material, photographs, cover, gain, { night, shade, bounce, street }) {
    const nature = hasPatch(material, 'nature-ground');
    // The same picture as the surface shader's (noiseTex.js): of a graphics card's sixteen the ground needs every one.
    const shared = hasPatch(material, 'surface');
    applyPatch(material, {
        name: PATCH,
        defines: { ...(night && { CITY_NIGHT: '' }), ...(shade && { CITY_SHADE: '' }) },
        uniforms: {
            ...shade?.uniforms,
            tCityPhoto: { value: photographs },
            tCityCover: { value: cover.texture },
            uCityField: { value: cover.field },
            ...(!shared && { tCityNoise: { value: getNoiseTexture() } }),
            uCityLand: { value: gain },
            tCityAway: { value: cover.away },
            uCityAway: { value: cover.awayField },
            uCityBounce: { value: bounce },
        },
        vertexHead: VARYING,
        vertexMain: VERTEX,
        fragmentHead: `${VARYING}
uniform highp sampler2DArray tCityPhoto;
uniform highp sampler2D tCityAway;
uniform vec4 uCityAway;
uniform float uCityBounce;
uniform sampler2D tCityCover;
${shared ? '#define tCityNoise tNoise' : 'uniform sampler2D tCityNoise;'}
uniform vec4 uCityField;
uniform float uCityLand;
float landFour;
vec3 landSea;${shade ? SHADE_HEAD : ''}`,
        replace: [
            // After the land's own colours, and after the real nature's where that has its beds (natureGround.js), whoever came first.
            ['alphamap_fragment', `#include <alphamap_fragment>
	landSea = vec3( 0.0 );
	{
		vec3 landWas = diffuseColor.rgb;
		vec2 landAt = vCityLand.xz;
		float landLight = dot( ${nature ? 'vColor.rgb' : 'diffuseColor.rgb'}, vec3( 0.2126, 0.7152, 0.0722 ) );
		vec4 landCover = texture2D( tCityCover, ( landAt - uCityField.xy ) * uCityField.zw );
		vec4 landSmall = texture2D( tCityNoise, landAt / 37.0 );
		vec4 landLarge = texture2D( tCityNoise, landAt / 190.0 + 0.37 );
		vec3 landUp = normalize( vNormal ) * mat3( viewMatrix );
		// Slabs of 0.6 m, their joints lost with the distance.
		vec2 slab = abs( fract( landAt / 0.6 ) - 0.5 );
		vec2 slabWide = fwidth( landAt / 0.6 );
		float joint = ( 1.0 - smoothstep( 0.44, 0.47, max( slab.x, slab.y ) ) * 0.15 * ( 1.0 - smoothstep( 0.1, 0.5, max( slabWide.x, slabWide.y ) ) ) );
		float slabTone = 0.92 + 0.16 * fract( sin( dot( floor( landAt / 0.6 ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) * ( 1.0 - smoothstep( 0.1, 0.6, max( slabWide.x, slabWide.y ) ) );
		float grain = texture( tCityPhoto, vec3( landAt / 3.0, ${PHOTO.paving}.0 ) ).g / 0.33;
		float grain2 = texture( tCityPhoto, vec3( landAt / 7.3 + 0.4, ${PHOTO.concrete}.0 ) ).g / 0.46;
		float paved = smoothstep( 0.35, 0.6, landCover.r + ( landSmall.r - 0.5 ) * 0.2 );
		float garden = smoothstep( 0.35, 0.65, landCover.g + ( landSmall.g - 0.5 ) * 0.5 );
		vec3 street = vec3( 0.75, 0.80, 0.88 ) * mix( 1.0, grain, 0.5 );
		vec3 slabs = vec3( 1.21, 1.21, 1.18 ) * joint * slabTone * mix( 1.0, grain2, 0.6 );
		vec3 soil = vec3( 0.86, 0.98, 0.52 ) * ${nature || night ? '1.0' : '0.6'} * mix( 0.7, 1.25, landSmall.b ) * mix( 1.0, grain, 0.7 );
		// The street beside the circuit's wall: how far the race's asphalt is tells pavement, kerb and carriageway.
		float landAway = texture2D( tCityAway, ( landAt - uCityAway.xy ) * uCityAway.zw ).r;
		float awayWide = max( fwidth( landAway ), 0.01 );
		float beside = ${street ? '1.0' : '0.0'} * step( 0.5, landAway ) * ( 1.0 - smoothstep( ${STREET.end.toFixed(1)}, ${(STREET.end + 0.6).toFixed(1)}, landAway ) );
		float drive = smoothstep( ${STREET.kerb.toFixed(1)} - awayWide * 0.5, ${STREET.kerb.toFixed(1)} + awayWide * 0.5, landAway ) * ( 1.0 - smoothstep( ${STREET.far.toFixed(1)} - awayWide * 0.5, ${STREET.far.toFixed(1)} + awayWide * 0.5, landAway ) );
		paved = mix( paved, 1.0 - drive, beside );
		garden *= 1.0 - beside;
		vec3 landTone = mix( mix( street, slabs, paved ), soil, garden * ( 1.0 - paved * 0.6 ) ) * mix( 0.86, 1.14, landLarge.r );
		// A kerbstone is 0.3 m, a painted line 0.12 m: covered by a share of the pixel when they are narrower.
		vec2 kerbs = abs( landAway - vec2( ${(STREET.kerb - 0.15).toFixed(2)}, ${(STREET.far + 0.15).toFixed(2)} ) );
		float kerb = clamp( ( 0.15 + awayWide * 0.5 - min( kerbs.x, kerbs.y ) ) / awayWide, 0.0, 1.0 ) * min( 1.0, 0.3 / awayWide );
		float painted = clamp( ( 0.06 + awayWide * 0.5 - abs( landAway - ${STREET.line.toFixed(1)} ) ) / awayWide, 0.0, 1.0 ) * min( 1.0, 0.12 / awayWide );
		landTone = mix( landTone, vec3( 1.9, 1.86, 1.76 ), beside * max( kerb, painted * 0.8 ) );
		// A bank is a wall of stone in courses.
		float bank = smoothstep( 0.10, 0.2, 1.0 - landUp.y );
		vec2 bankAt = vec2( abs( landUp.x ) > abs( landUp.z ) ? landAt.y : landAt.x, - vCityLand.y ) / 2.4;
		vec3 stone = texture( tCityPhoto, vec3( bankAt, ${PHOTO.stone}.0 ) ).rgb / 0.45;
		landTone = mix( landTone, stone * vec3( 1.55, 1.48, 1.34 ) * mix( 0.8, 1.15, landSmall.a ), bank );
		diffuseColor.rgb = uCityLand * landLight * landTone * ( 1.0 - 0.45 * landCover.b );
		${nature ? `// Round trees and away from streets and houses the real nature's ground stays.
		float landTown = max( paved, 1.0 - smoothstep( 40.0, 52.0, landAway ) ) * ( 1.0 - 0.92 * garden * ( 1.0 - paved ) );
		diffuseColor.rgb = mix( landWas, diffuseColor.rgb, max( landTown, bank * 0.8 ) );` : ''}
		landFour = landCover.a;
		#if ! defined( CITY_NIGHT ) && defined( USE_FOG )
			// The sea where the map has a plain: the sky in it, more at a flat angle, broken by ripples and by gusts.
			landFour = smoothstep( 0.45, 0.55, landCover.a );
			if ( landFour > 0.0 ) {
				vec3 seaEye = vCityLand - cameraPosition;
				float seaFar = length( seaEye );
				float seaFine = 1.0 - smoothstep( 60.0, 700.0, seaFar );
				vec2 seaWave = ( texture2D( tCityNoise, landAt / 23.0 ).rg + texture2D( tCityNoise, landAt.yx / 9.0 + 0.3 ).ba - 1.0 ) * 0.1 * seaFine;
				vec3 seaBack = reflect( seaEye / seaFar, normalize( vec3( seaWave.x, 1.0, seaWave.y ) ) );
				float seaMirror = 0.03 + 0.97 * pow( 1.0 - clamp( - seaEye.y / seaFar, 0.0, 1.0 ), 5.0 );
				vec3 seaSky = mix( uFogHorizon, uFogZenith, clamp( seaBack.y * 1.6 + 0.12, 0.0, 1.0 ) );
				landSea = ( mix( vec3( 0.012, 0.06, 0.095 ) * ( 0.8 + 0.5 * landLarge.r ), seaSky * vec3( 0.72, 0.82, 0.92 ), min( 0.5, seaMirror ) ) ) * landFour;
				diffuseColor.rgb *= 1.0 - landFour;
			}
		#endif
	}`],
            ['emissivemap_fragment', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += landSea;'],
            ['lights_fragment_end', `#include <lights_fragment_end>
	reflectedLight.indirectSpecular *= 0.4;
	#if NUM_DIR_LIGHTS > 0
		// A bank in its own shade has the light of the street below it.
		reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color * ( uCityBounce * RECIPROCAL_PI * smoothstep( 0.04, 0.3, 1.0 - ( normal * mat3( viewMatrix ) ).y ) );
	#endif
	#ifdef CITY_SHADE
		reflectedLight.directDiffuse *= mix( 0.12, 1.0, cityLitAt( vCityLand ) );
	#endif
	#ifdef CITY_NIGHT
		// What the shops throw on the paving before them.
		reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3( 1.0, 0.7, 0.42 ) * ( landFour * 1.6 );
	#endif`],
        ],
    });

    return () => removePatch(material, PATCH);
}

/**
 * The strip between the asphalt and the wall: concrete, a little darker where water runs.
 *
 * @param {THREE.Material} material  surfaces.grass
 * @param {THREE.DataArrayTexture} photographs
 * @param {number} gain  How much brighter paving is than the soil that lay there: still under a tenth of white behind the wire
 * @param {object|null} shade  cityShade.js
 * @returns {() => void}
 */
export function patchGutter(material, photographs, gain, shade) {
    applyPatch(material, {
        name: PATCH,
        uniforms: { tCityPhoto: { value: photographs }, uCityLand: { value: gain }, ...shade?.uniforms },
        vertexHead: VARYING,
        vertexMain: VERTEX,
        fragmentHead: `${VARYING}\nuniform highp sampler2DArray tCityPhoto;\nuniform float uCityLand;${shade ? SHADE_HEAD : ''}`,
        replace: [
            ['color_fragment', `	{
		float landLight = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		float grain = texture( tCityPhoto, vec3( vCityLand.xz / 3.0, ${PHOTO.paving}.0 ) ).g / 0.33;
		float grain2 = texture( tCityPhoto, vec3( vCityLand.xz / 9.0, ${PHOTO.concrete}.0 ) ).g / 0.46;
		diffuseColor.rgb = vec3( 1.0, 0.985, 0.95 ) * uCityLand * mix( 0.045, landLight, 0.25 ) * mix( 1.0, grain, 0.45 ) * grain2;
	}
	#include <color_fragment>`],
            ...(shade ? [['lights_fragment_end', '#include <lights_fragment_end>\n\treflectedLight.directDiffuse *= mix( 0.12, 1.0, cityLitAt( vCityLand ) );']] : []),
        ],
    });

    return () => removePatch(material, PATCH);
}

/**
 * What scenery.js laid behind the wire in one plain tone, a pavement and a
 * lane: stone and asphalt to look at, as light as they were.
 *
 * @param {THREE.Material} material  The lit one of the scenery's pieces
 * @param {THREE.DataArrayTexture} photographs
 * @param {object|null} shade  cityShade.js
 * @param {number} bounce  cityKits.js: a wall in its own shade has the light of the street
 * @returns {() => void}
 */
export function patchBands(material, photographs, shade, bounce) {
    applyPatch(material, {
        name: PATCH,
        uniforms: { tCityPhoto: { value: photographs }, ...shade?.uniforms },
        vertexHead: `${VARYING}\nvarying float vCityUp;\nvarying vec2 vCityAlong;`,
        vertexMain: `${VERTEX}\n\tvCityUp = normal.y;\n\tvCityAlong = vec2( abs( normal.x ) > abs( normal.z ) ? vCityLand.z : vCityLand.x, - vCityLand.y );`,
        fragmentHead: `${VARYING}\nvarying float vCityUp;\nvarying vec2 vCityAlong;\nuniform highp sampler2DArray tCityPhoto;${shade ? SHADE_HEAD : ''}`,
        replace: [
            ['color_fragment', `#include <color_fragment>
	if ( vCityUp > 0.9 ) {
		float bandLight = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		float bandHigh = max( diffuseColor.r, max( diffuseColor.g, diffuseColor.b ) );
		// Beds are green: they stay what they are.
		float bandGrey = 1.0 - smoothstep( 0.32, 0.5, 1.0 - min( diffuseColor.r, min( diffuseColor.g, diffuseColor.b ) ) / max( bandHigh, 1e-3 ) );
		vec2 bandAt = vCityLand.xz;
		vec2 slab = abs( fract( bandAt / 0.6 ) - 0.5 );
		vec2 slabWide = fwidth( bandAt / 0.6 );
		float slabbed = smoothstep( 0.075, 0.095, bandLight );
		float joint = 1.0 - smoothstep( 0.44, 0.47, max( slab.x, slab.y ) ) * 0.15 * slabbed * ( 1.0 - smoothstep( 0.1, 0.5, max( slabWide.x, slabWide.y ) ) );
		float grain = texture( tCityPhoto, vec3( bandAt / 3.0, ${PHOTO.paving}.0 ) ).g / 0.33;
		float grain2 = texture( tCityPhoto, vec3( bandAt / 7.3 + 0.4, ${PHOTO.concrete}.0 ) ).g / 0.46;
		diffuseColor.rgb = mix( diffuseColor.rgb, bandLight * vec3( 0.99, 1.0, 1.02 ) * joint * mix( 1.0, grain, 0.5 ) * mix( 1.0, grain2, 0.6 ), bandGrey );
	} else if ( abs( vCityUp ) < 0.4 && diffuseColor.r > 1.7 * diffuseColor.b && diffuseColor.r > 1.15 * diffuseColor.g ) {
		// The harbour's wall, in the drawn game plain ochre: stone in courses.
		diffuseColor.rgb = texture( tCityPhoto, vec3( vCityAlong / 2.4, ${PHOTO.stone}.0 ) ).rgb * vec3( 0.78, 0.75, 0.7 );
	}`],
            ['lights_fragment_end', `#include <lights_fragment_end>
	${shade ? 'reflectedLight.directDiffuse *= mix( 0.12, 1.0, cityLitAt( vCityLand ) );' : ''}
	#if NUM_DIR_LIGHTS > 0
		reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color * ( ${bounce.toFixed(2)} * RECIPROCAL_PI * ( 1.0 - max( vCityUp, 0.0 ) ) );
	#endif`],
        ],
    });

    return () => removePatch(material, PATCH);
}

/**
 * Where the city is, over the whole field, in four channels: paved round a
 * house, a garden round trees, the dark at the foot of a wall; the fourth is
 * the shops' light by night and the sea by day.
 *
 * @param {{sizeX: number, sizeZ: number, centerX: number, centerZ: number}} sampler
 * @param {Array<Array<[number, number]>>} rings
 * @param {Array<[number, number]>} trees
 * @param {{night: boolean, sea?: Array<[number, number]>, quay?: Array<[number, number]>, town?: Array<[number, number]>}} more  sea: its outline, world metres; quay: land that is paved whole; town: streets and gardens in patches
 * @param {import('./track.js').Track} track
 * @returns {Generator<void, {texture: THREE.DataTexture, field: THREE.Vector4, away: THREE.DataTexture, awayField: THREE.Vector4}>}
 */
export function* coverTexture({ sizeX, sizeZ, centerX, centerZ }, rings, trees, { night, sea, quay, town }, track) {
    const size = 1024;
    const x0 = centerX - sizeX / 2;
    const z0 = centerZ - sizeZ / 2;
    const data = new Uint8Array(size * size * 4);
    const splat = (x, z, radius, channel, strength) => {
        const u = ((x - x0) / sizeX) * size - 0.5;
        const v = ((z - z0) / sizeZ) * size - 0.5;
        const ru = (radius / sizeX) * size;
        const rv = (radius / sizeZ) * size;
        for (let j = Math.max(0, Math.ceil(v - rv)); j <= Math.min(size - 1, v + rv); j++) {
            for (let i = Math.max(0, Math.ceil(u - ru)); i <= Math.min(size - 1, u + ru); i++) {
                const d = 1 - ((i - u) / ru) ** 2 - ((j - v) / rv) ** 2;
                if (d > 0) {
                    const at = (j * size + i) * 4 + channel;
                    data[at] = Math.max(data[at], Math.round(255 * Math.min(1, d * strength)));
                }
            }
        }
    };
    for (const [r, ring] of rings.entries()) {
        if (r % 120 === 119) {
            yield;
        }
        ring.forEach(([ax, az], j) => {
            const [bx, bz] = ring[(j + 1) % ring.length];
            const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 2.5));
            for (let k = 0; k < steps; k++) {
                const x = ax + ((bx - ax) * k) / steps;
                const z = az + ((bz - az) * k) / steps;
                splat(x, z, PAVED + 1.5, 0, 1.6);
                splat(x, z, 3.2, 2, 1);
                if (night) {
                    splat(x, z, 6.5, 3, 0.9);
                }
            }
        });
    }
    for (const [x, z] of trees) {
        splat(x, z, 7, 1, 1.4);
    }
    for (const [outline, channel, value] of [[night ? null : sea, 3, 255], [quay, 0, 180], [town, 0, 125]]) {
        if (!outline) {
            continue;
        }
        yield;
        for (let j = 0; j < size; j++) {
            const z = z0 + ((j + 0.5) / size) * sizeZ;
            // Where this row crosses the outline: inside between the first and the second, the third and the fourth.
            const cuts = outline.flatMap(([ax, az], k) => {
                const [bx, bz] = outline[(k + 1) % outline.length];

                return az > z !== bz > z ? [((bx - ax) * (z - az)) / (bz - az) + ax] : [];
            }).sort((a, b) => a - b);
            for (let k = 0; k + 1 < cuts.length; k += 2) {
                const last = Math.min(size - 1, Math.floor(((cuts[k + 1] - x0) / sizeX) * size - 0.5));
                for (let i = Math.max(0, Math.ceil(((cuts[k] - x0) / sizeX) * size - 0.5)); i <= last; i++) {
                    data[(j * size + i) * 4 + channel] = Math.max(value, data[(j * size + i) * 4 + channel]);
                }
            }
        }
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    yield;

    return { texture, field: new THREE.Vector4(x0, z0, 1 / sizeX, 1 / sizeZ), ...(yield* awayTexture(track)) };
}

/**
 * How far each place is from the edge of the race's asphalt, metres, up to
 * STREET.reach, and that where it is further. A distance lies on a plane between two
 * texels, so a kerb of 0.3 m stands sharp in a picture of two metres a texel.
 */
function* awayTexture({ xs, zs, tx, tz, halfWidths, count, spacing }) {
    const size = 1024;
    const round = STREET.reach + 12;
    const [x0, x1, z0, z1] = [Math.min(...xs) - round, Math.max(...xs) + round, Math.min(...zs) - round, Math.max(...zs) + round];
    const kx = (x1 - x0) / size;
    const kz = (z1 - z0) / size;
    const away = new Float32Array(size * size).fill(Infinity);
    for (let i = 0; i < count; i++) {
        if (i % 120 === 119) {
            yield;
        }
        const r = halfWidths[i] + 34;
        for (let v = Math.max(0, Math.floor((zs[i] - r - z0) / kz)); v <= Math.min(size - 1, (zs[i] + r - z0) / kz); v++) {
            const dz = z0 + (v + 0.5) * kz - zs[i];
            for (let u = Math.max(0, Math.floor((xs[i] - r - x0) / kx)); u <= Math.min(size - 1, (xs[i] + r - x0) / kx); u++) {
                const dx = x0 + (u + 0.5) * kx - xs[i];
                const along = Math.max(0, Math.abs(dx * tx[i] + dz * tz[i]) - spacing * 0.55);
                const d = Math.hypot(dx * tz[i] - dz * tx[i], along) - halfWidths[i];
                if (d < away[v * size + u]) {
                    away[v * size + u] = d;
                }
            }
        }
    }
    yield;
    const data = new Uint16Array(size * size);
    for (let k = 0; k < data.length; k++) {
        data[k] = away[k] < STREET.reach ? THREE.DataUtils.toHalfFloat(Math.max(0, away[k])) : FAR_AWAY;
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.HalfFloatType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    return { away: texture, awayField: new THREE.Vector4(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0)) };
}

/** STREET.reach as a half float: beyond every line. */
const FAR_AWAY = THREE.DataUtils.toHalfFloat(STREET.reach);
