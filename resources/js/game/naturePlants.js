/**
 * The one material and the draws of the real wood (realNature.js): every
 * plant is an instance whose shape the vertex shader reads from one table
 * (plants.bin), so spruces, birches, ferns and stones share one program and
 * any mix of them one draw. Every shape of a level holds the same number of
 * quads; the rest of a smaller one are empty and draw nothing.
 */

import * as THREE from 'three';
import { applyPatch } from './materialPatch.js';

/**
 * Low plants sink into the ground between these distances, metres as a chase
 * camera sees them (a longer lens moves them out): there they are a pixel or
 * two high, and past the farther one their draws can stay away (nearPlants).
 */
export const LOW_FADE = Object.freeze({ from: 230, to: 300, lens: 1.66 });

/**
 * Shows the draws of low plants that have one within reach of the camera.
 *
 * @param {THREE.InstancedMesh[]} meshes
 * @param {THREE.PerspectiveCamera} camera
 */
export function nearPlants(meshes, camera) {
    const reach = (LOW_FADE.to * camera.projectionMatrix.elements[5]) / LOW_FADE.lens;
    const { elements } = camera.matrixWorld;
    for (const mesh of meshes) {
        const { center, radius } = mesh.boundingSphere;
        mesh.visible = Math.hypot(center.x - elements[12], center.y - elements[13], center.z - elements[14]) < reach + radius;
    }
}

/** Texels in a row of the table, two a vertex. */
const TABLE_WIDTH = 1024;

/**
 * plants.bin (16 bytes a vertex, little endian: position 3 × u16, sway, matter,
 * normal 3 × u8, depth, uv 2 × u16; offset and scale in plants.json) as the
 * table the vertex shader reads.
 *
 * @param {{levels: Record<string, number>, barkV: number, shapes: Array<object>}} plants
 * @param {ArrayBuffer} data
 * @returns {{texture: THREE.DataTexture, first: number[]}} `first`: the vertex each shape starts at
 */
export function shapeTable({ levels, barkV, shapes }, data) {
    const bytes = new DataView(data);
    const vertices = shapes.reduce((sum, shape) => sum + levels[shape.level] * 4, 0);
    const rows = Math.ceil((vertices * 2) / TABLE_WIDTH);
    const table = new Float32Array(TABLE_WIDTH * rows * 4);
    const first = [];
    let vertex = 0;
    let at = 0;
    for (const { level, quads, height, offset, scale } of shapes) {
        first.push(vertex);
        for (let i = 0; i < quads * 4; i++, at += 16) {
            const o = (vertex + i) * 8;
            const y = offset[1] + (bytes.getUint16(at + 2, true) / 65535) * scale;
            const matter = bytes.getUint8(at + 7);
            table[o] = offset[0] + (bytes.getUint16(at, true) / 65535) * scale;
            table[o + 1] = y;
            table[o + 2] = offset[2] + (bytes.getUint16(at + 4, true) / 65535) * scale;
            table[o + 3] = bytes.getUint8(at + 11) + 256 * bytes.getUint8(at + 6) + 65536 * matter;
            table[o + 4] = bytes.getUint16(at + 12, true) / 65535;
            table[o + 5] = (bytes.getUint16(at + 14, true) / 65535) * (matter === 1 ? barkV : 1);
            table[o + 6] = bytes.getUint8(at + 8) + 256 * bytes.getUint8(at + 9) + 65536 * bytes.getUint8(at + 10);
            table[o + 7] = Math.max(0, y / height);
        }
        vertex += levels[level] * 4;
    }
    const texture = new THREE.DataTexture(table, TABLE_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;

    return { texture, first };
}


/** The index and the vertex numbers of every level's quads, shared by its draws. */
export function quadSets(levels) {
    const sets = {};
    for (const [level, quads] of Object.entries(levels)) {
        const indexes = new Uint16Array(quads * 6);
        const numbers = new Float32Array(quads * 12);
        for (let q = 0; q < quads; q++) {
            indexes.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 2, q * 4 + 1, q * 4 + 3], q * 6);
            for (let v = 0; v < 4; v++) {
                numbers[(q * 4 + v) * 3] = q * 4 + v;
            }
        }
        sets[level] = { index: new THREE.BufferAttribute(indexes, 1), numbers: new THREE.BufferAttribute(numbers, 3) };
    }

    return sets;
}

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * One draw of plants of one level.
 *
 * @param {object} kit      realNature.js: quads, first, shapes, material, group, disposables
 * @param {string} name
 * @param {string} level  A level of plants.json: road, near, mid, far, card, low, clump, solid, hedge
 * @param {Array<object>} list  x, y, z, scale (height), girth, turn, shape, color, guard, rescue, closed (less light through its leaves)
 * @param {{flutter: number, sway: number, fades?: boolean}} wind  Metres: the twigs' own, the top's; fades: LOW_FADE
 * @returns {THREE.InstancedMesh}
 */
export function drawPlants({ quads, first, shapes, material, group, disposables }, name, level, list, { flutter, sway, fades = false }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(quads[level].index);
    geometry.setAttribute('position', quads[level].numbers);
    const plant = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 4), 4);
    geometry.setAttribute('aPlant', plant);
    disposables.push(geometry);
    // The foliage guard's order, as buildNearForest keeps it: the band last, tier R's own trees last of all.
    const ordered = [...list.filter((p) => !p.guard), ...list.filter((p) => p.guard && !p.rescue), ...list.filter((p) => p.rescue)];
    const mesh = new THREE.InstancedMesh(geometry, material, ordered.length);
    mesh.name = name;
    const box = new THREE.Box3();
    let reach = 0;
    ordered.forEach((p, n) => {
        _matrix.compose(_position.set(p.x, p.y, p.z), _turn.setFromAxisAngle(_up, p.turn), _scale.set(p.girth, p.scale, p.girth));
        mesh.setMatrixAt(n, _matrix);
        mesh.setColorAt(n, _color.setRGB(p.color[0], p.color[1], p.color[2]));
        const phase = Math.abs((p.x * 0.37 + p.z * 0.71) % 6.283);
        plant.setXYZW(n, first[p.shape], p.closed ? -10 - phase : phase + (fades ? 10 : 0), flutter, sway);
        box.expandByPoint(_position);
        reach = Math.max(reach, shapes[p.shape].height * p.scale * 1.1);
    });
    // The shapes live in a texture: three cannot measure them.
    mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    mesh.boundingSphere.radius += reach + 2;
    geometry.boundingSphere = mesh.boundingSphere.clone();
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    const safe = ordered.reduce((sum, p) => sum + (p.guard ? 0 : 1), 0);
    if (safe < ordered.length) {
        mesh.userData.flickerGuard = {
            full: ordered.length,
            safe,
            rescueSafe: ordered.reduce((sum, p) => sum + (p.rescue ? 0 : 1), 0),
            flickerSafe: false,
            rescue: false,
        };
    }
    group.add(mesh);

    return mesh;
}

/**
 * Photographed leaves: cut out with coverage over the multisampled target
 * (whose alpha stays 1: the grade reads it), normals bent out of the crown,
 * dark inside it, light through the leaves from behind.
 *
 * @param {{foliage: THREE.Texture, bark: THREE.Texture, far: THREE.Texture}} maps
 * @param {THREE.DataTexture} shapeTexture
 * @param {number} atlas  Side of the foliage atlas, pixels
 * @param {{uWindTime: object, uWindDir: object}} wind  vegetation.js uniforms
 * @param {{light: number[], beside: {light: number}, mist: number[], stem: number, night?: object}} settings  The circuit's line
 * @returns {THREE.MeshStandardMaterial}
 */
export function plantMaterial(maps, shapeTexture, atlas, wind, settings) {
    const material = new THREE.MeshStandardMaterial({
        map: maps.foliage,
        roughness: 0.92,
        metalness: 0,
        alphaTest: 0.5,
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.ZeroFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    material.alphaToCoverage = true;
    material.name = 'real-nature';

    return applyPatch(material, {
        name: 'real-nature',
        uniforms: {
            tShape: { value: shapeTexture },
            tBark: { value: maps.bark },
            tFar: { value: maps.far },
            uWindTime: wind.uWindTime,
            uWindDir: wind.uWindDir,
            uAtlas: { value: atlas },
            uMist: { value: mist(settings) },
            uHills: { value: hills(settings) },
            uPlantStem: { value: settings.stem },
            /** Inside of a crown, foot of a tree, light through the leaves, what is left of the sky's gloss */
            uPlantLight: { value: new THREE.Vector4(...settings.light) },
            /** Light through the leaves of a tree that stands beside the road; 1 at night, when stems too are dark away from it */
            uPlantRoad: { value: new THREE.Vector2(Math.min(settings.beside.light, settings.light[2]), settings.night ? 1 : 0) },
        },
        vertexHead: VERTEX_HEAD,
        fragmentHead: FRAGMENT_HEAD,
        fragmentMain: MIST,
        replace: [
            ['uv_vertex', UV_VERTEX],
            ['beginnormal_vertex', '\tvec3 objectNormal = plantNormal;'],
            ['begin_vertex', BEGIN_VERTEX],
            ['map_fragment', MAP_FRAGMENT],
            ['color_fragment', COLOR_FRAGMENT],
            ['normal_fragment_begin', NORMAL_FRAGMENT],
            ['lights_fragment_end', LIGHTS_FRAGMENT],
        ],
    });
}

/** settings.mist: its greatest share, where it begins, how fast it grows (metres). */
export const mist = (settings) => new THREE.Vector3(...settings.mist);

/** What the farthest rows and the land under them are multiplied with (the line's `hills`). */
export const hills = (settings) => new THREE.Vector3(...(settings.hills ?? [1, 1, 1]));

/**
 * Air between the trunks: every row a little paler than the one before it, in the fog's own colour. The farthest end
 * in the tone of the hills behind them (backdrop.js MIST_LIGHT): in the horizon's own they stood white before those.
 */
export const MIST = `#ifdef USE_FOG
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogSky, ( 1.0 - fogFactor ) * uMist.x * ( 1.0 - exp( - max( fogDist - uMist.y, 0.0 ) / uMist.z ) ) );
	gl_FragColor.rgb *= mix( vec3( 1.0 ), uHills, smoothstep( 260.0, 760.0, fogDist ) );
#endif`;

// ── GLSL ─────────────────────────────────────────────────────────────────

const VERTEX_HEAD = `
uniform highp sampler2D tShape;
uniform float uWindTime;
uniform vec2 uWindDir;
attribute vec4 aPlant;
varying vec4 vPlant;
varying float vPlantLow;`;

/** plantA: x, y, z, depth + 256 flex + 65536 matter (0 leaf, 1 bark, 2 stone, 4 a tree's own picture). plantB: u, v, normal in three bytes, share of the height. */
const UV_VERTEX = `#include <uv_vertex>
	int plantAt = int( aPlant.x + position.x + 0.5 ) * 2;
	vec4 plantA = texelFetch( tShape, ivec2( plantAt % ${TABLE_WIDTH}, plantAt / ${TABLE_WIDTH} ), 0 );
	vec4 plantB = texelFetch( tShape, ivec2( ( plantAt + 1 ) % ${TABLE_WIDTH}, plantAt / ${TABLE_WIDTH} ), 0 );
	float plantSolid = floor( plantA.w / 65536.0 );
	float plantRest = plantA.w - plantSolid * 65536.0;
	float plantFlex = floor( plantRest / 256.0 );
	float plantDepth = ( plantRest - plantFlex * 256.0 ) / 255.0;
	float plantNz = floor( plantB.z / 65536.0 );
	float plantNy = floor( ( plantB.z - plantNz * 65536.0 ) / 256.0 );
	vec3 plantNormal = vec3( plantB.z - plantNz * 65536.0 - plantNy * 256.0, plantNy, plantNz ) / 127.5 - 1.0;
	vMapUv = plantB.xy;
	vPlant = vec4( plantDepth, plantSolid, plantB.w, step( aPlant.y, - 9.0 ) );
	vPlantLow = step( 9.0, aPlant.y );`;

const BEGIN_VERTEX = `	vec3 transformed = plantA.xyz;
	#ifdef USE_INSTANCING
	{
		vec3 windLocal = transpose( mat3( instanceMatrix ) ) * vec3( uWindDir.x, 0.0, uWindDir.y ) / dot( instanceMatrix[ 0 ].xyz, instanceMatrix[ 0 ].xyz );
		float windSway = sin( uWindTime * 1.4 + aPlant.y ) * 0.7 + sin( uWindTime * 2.9 + aPlant.y * 1.7 ) * 0.3;
		float windTwig = sin( uWindTime * 3.7 + aPlant.y * 5.0 + transformed.x * 1.3 + transformed.y * 0.9 );
		transformed += windLocal * ( windSway * plantB.w * plantB.w * aPlant.w + windTwig * plantFlex / 255.0 * aPlant.z );
		if ( aPlant.y > 9.0 ) {
			float plantFar = length( ( modelViewMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 ) ).xyz ) * ${LOW_FADE.lens} / projectionMatrix[ 1 ][ 1 ];
			transformed.y *= 1.0 - smoothstep( ${LOW_FADE.from.toFixed(1)}, ${LOW_FADE.to.toFixed(1)}, plantFar );
		}
	}
	#endif`;

const FRAGMENT_HEAD = `
uniform sampler2D tBark;
uniform sampler2D tFar;
uniform float uAtlas;
uniform vec4 uPlantLight;
uniform vec3 uMist;
uniform vec3 uHills;
uniform float uPlantStem;
uniform vec2 uPlantRoad;
varying vec4 vPlant;
varying float vPlantLow;
float plantWood;
float plantOpen;`;

const MAP_FRAGMENT = `	bool plantPicture = vPlant.y > 3.5;
	plantWood = plantPicture ? 0.0 : step( 0.5, vPlant.y );
	vec2 plantDx = dFdx( vMapUv );
	vec2 plantDy = dFdy( vMapUv );
	vec4 plantLeaf;
	if ( plantWood > 0.5 ) {
		plantLeaf = vec4( textureGrad( tBark, vMapUv, plantDx, plantDy ).rgb, 1.0 );
		if ( vPlant.y > 1.5 ) {
			// Stone, with moss on its back.
			float plantGrain = dot( plantLeaf.rgb, vec3( 0.333 ) );
			float plantUp = dot( normalize( vNormal ), viewMatrix[ 1 ].xyz );
			plantLeaf.rgb = mix( vec3( 0.13, 0.125, 0.115 ), vec3( 0.045, 0.06, 0.02 ), smoothstep( 0.45, 0.85, plantUp + plantGrain - 0.25 ) ) * ( 0.65 + plantGrain * 1.6 );
		}
	} else {
		if ( plantPicture ) {
			plantLeaf = textureGrad( tFar, vMapUv, plantDx, plantDy );
		} else {
			plantLeaf = textureGrad( map, vMapUv, plantDx, plantDy );
		}
		// Mip levels thin a twig out until nothing passes the test: give back what they lose.
		float plantLod = clamp( 0.5 * log2( max( max( dot( plantDx, plantDx ), dot( plantDy, plantDy ) ) * uAtlas * uAtlas, 1.0 ) ), 0.0, 6.0 );
		plantLeaf.a = min( 1.0, plantLeaf.a * ( 1.0 + plantLod * ( plantPicture ? mix( 0.02, 0.18, smoothstep( 0.7, 0.95, vPlant.z ) ) : 0.08 ) ) );
		// A card seen along its edge is a strip, not a tree: its neighbour shows the crown then.
		float plantFace = abs( dot( normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) ), normalize( vViewPosition ) ) );
		plantLeaf.a *= plantPicture ? smoothstep( 0.2, 0.42, plantFace ) : smoothstep( 0.04, 0.2, plantFace );
		// A tuft comes out of the ground in uneven bunches, not along the straight edge of its card.
		if ( vPlantLow > 0.5 ) {
			float plantBunch = abs( fract( vMapUv.x * 61.0 ) - 0.5 ) + abs( fract( vMapUv.x * 23.0 + 0.3 ) - 0.5 );
			plantLeaf.a *= smoothstep( 0.0, 0.14, vPlant.z - 0.16 * plantBunch );
		}
	}
	diffuseColor *= plantLeaf;`;

const COLOR_FRAGMENT = `	#ifdef USE_COLOR
	diffuseColor.rgb *= mix( vColor, vec3( mix( 1.0, dot( vColor, vec3( 0.2126, 0.7152, 0.0722 ) ), uPlantRoad.y ) ), plantWood );
	#endif
	plantOpen = 1.0 - vPlant.x;
	// Beech and birch stand pale before the wood: the two right columns of the bark.
	diffuseColor.rgb *= mix( 1.0, uPlantStem, plantWood * step( vPlant.y, 1.5 ) * step( 0.334, vMapUv.x ) );
	diffuseColor.rgb = mix( vec3( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), diffuseColor.rgb, 0.92 );
	diffuseColor.rgb *= mix( uPlantLight.x, 1.0, plantOpen * plantOpen ) * mix( uPlantLight.y, 1.0, smoothstep( 0.0, 0.3, vPlant.z ) );`;

const NORMAL_FRAGMENT = `#include <normal_fragment_begin>
	// A card has no back: both faces take the crown's light. A little towards the eye, or the rim goes black.
	normal = normalize( normalize( vNormal ) + normalize( vViewPosition ) * 0.25 * ( 1.0 - plantWood ) );
	nonPerturbedNormal = normal;`;

const LIGHTS_FRAGMENT = `#include <lights_fragment_end>
	reflectedLight.indirectSpecular *= uPlantLight.w * plantOpen;
	reflectedLight.directSpecular *= uPlantLight.w * plantOpen;
	#if NUM_DIR_LIGHTS > 0
	{
		float plantBack = pow( saturate( dot( - geometryViewDir, directionalLights[ 0 ].direction ) ), 3.0 );
		reflectedLight.directDiffuse += diffuseColor.rgb * vec3( 1.15, 1.1, 0.5 ) * directionalLights[ 0 ].color * ( plantBack * plantOpen * ( 1.0 - plantWood ) * mix( uPlantLight.z, uPlantRoad.x, vPlant.w ) * RECIPROCAL_PI );
	}
	#endif`;
