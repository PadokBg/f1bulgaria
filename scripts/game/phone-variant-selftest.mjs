/**
 * Step 7 W5.1 (PERF-PROGRAMS): the phone tier's program merges, on the CPU,
 * against the programs the tree linked before them.
 *
 *   node scripts/game/phone-variant-selftest.mjs [--track=<slug>] [--write-fixture]
 *
 * Builds the track group as Game does (mesh.js buildTrackMeshes, castShadow as
 * Game's constructor leaves it) for the five pin circuits × visuals v2 off/on
 * × desktop R (SAFE_GRAPHICS), phone R (SAFE_GRAPHICS on lowPower), P
 * (Index.vue's automatic phone quality through Game.js clampLowPowerQuality)
 * and Index.vue's Low, Medium, High and Ultra presets, and every other circuit
 * on P. For every drawable (one material of one object) it takes the program
 * key from three's own WebGLPrograms
 * (three/src/renderers/webgl/WebGLPrograms.js, r180), the SHA-1s of the patched
 * GLSL (onBeforeCompile on the ShaderLib text, includes resolved and the
 * defines prepended, as WebGLRenderer.getProgram feeds WebGLProgram), the same
 * for the shadow pass of a caster, the names of the geometry's attributes and
 * the material's place in the draw order.
 * fixtures/phone-variant-base.json holds all that from the tree before W5.1.
 * The checks:
 *   (a) every tier but P equals the fixture, drawable for drawable: R, phone R,
 *       Low, Medium, High and Ultra compile what they did, in the same draw
 *       order, from geometry with the same attributes;
 *   (b) on P every object no merge names equals the fixture too. The objects of
 *       a merge (MERGES) draw one program on every circuit, the one of the
 *       object they join where there is one, and P builds no rescue grid;
 *   (c) a merged material is its base material plus the merge and nothing
 *       else. The base is the phone R build of the same circuit: the settings,
 *       the fields of the program key and the GLSL lines that differ are the
 *       ones MERGES lists; every uniform and every vertex attribute the base
 *       has is equal, value for value, and the object stands where it did;
 *   (d) none of it can change the picture: white is exactly 1, the ripple and
 *       the roof weigh exactly 0, no camera is behind a face P culls, and the
 *       uniform wind profile holds the floats its constants were;
 *   (e) the phone's programs on all circuits (the track with trackside.js,
 *       trackDressing.js and the player's car) fall by what the merges take off
 *       that circuit, and never rise;
 *   (f) nothing takes a drawing P Game to R: P keeps the merged materials for
 *       its life, so a live path would have to swap them back to R's;
 *   (g) Not re-tested, the r180 premise the merges rest on: equal keys share
 *       one program (WebGLPrograms.acquireProgram l.593-615), while
 *       WebGLRenderer.getProgram (l.2034-2091) runs onBeforeCompile per
 *       material and keeps each material's own uniforms object (l.2091), and
 *       setProgram uploads them whenever the material changes under the same
 *       program (l.2370-2374, l.2536-2542). So the merged materials keep their
 *       own maps, colours, wind profile and atlas scale.
 * The stub context reads the same for every configuration: one directional
 * light with a PCF shadow, one hemisphere light, linear fog, sRGB output,
 * Neutral tone mapping and a 1024 PMREM environment (the pins dumps' phone
 * context); the depth pass has a render target, no fog and no tone mapping.
 * The digests prove identity on the CPU; the lab's pins read the real keys and
 * GLSL on the devices.
 *
 * After a deliberate change of a track material on any tier, --write-fixture
 * records the fixture again from the tree as it is: P's merged objects from
 * the phone R build, so the fixture keeps describing P without its merges.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { lightFiles, patchLand } from '../../resources/js/game/lightNature.js';
import { LIGHT_NATURE } from '../../resources/js/game/lightNatureData.js';

// ── A 2D canvas that draws nothing (the atlases, the tuft card, the boards) ──

const gradient = () => ({ addColorStop() {} });
const context2d = new Proxy(
    {
        measureText: (text) => ({ width: String(text).length * 10 }),
        createLinearGradient: gradient,
        createRadialGradient: gradient,
        createPattern: () => ({}),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
    },
    {
        get: (target, key) => (key in target ? target[key] : () => {}),
        set: (target, key, value) => {
            target[key] = value;
            return true;
        },
    }
);
// Without a document the tree atlas and the tuft card are null: alphaTest 0 and no map, other programs than a phone links.
globalThis.document ??= { createElement: () => ({ width: 300, height: 150, style: {}, getContext: () => context2d }) };

const { CIRCUITS, circuitFor } = await import('../../resources/js/game/circuits.js');
const { FLAG_UNIFORMS, wallMaterialsOf } = await import('../../resources/js/game/decor.js');
const { buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { resolveRenderTier } = await import('../../resources/js/game/renderTier.js');

const ROOT = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const sha1 = (text) => createHash('sha1').update(text).digest('hex');

export const PIN_TRACKS = Object.freeze(['monza', 'vegas', 'monaco', 'losail', 'suzuka']);
export const ALL_TRACKS = Object.freeze(Object.keys(CIRCUITS));
export const FIXTURE_PATH = 'scripts/game/fixtures/phone-variant-base.json';

// ── The qualities, read from their owners (as render-tier-selftest does) ──

/** Index of the brace closing the one at `open` (no strings or comments with braces in the code read here). */
function matchingBrace(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') {
            depth++;
        } else if (source[i] === '}' && --depth === 0) {
            return i;
        }
    }
    throw new Error('unbalanced braces');
}

function block(source, header, file) {
    const start = source.indexOf(header);
    assert.ok(start >= 0, `${file}: "${header}" not found`);
    const open = source.indexOf('{', start + header.length - 1);
    return source.slice(start, matchingBrace(source, open) + 1);
}

const objectLiteral = (text) => JSON.parse(text.replace(/(\w+):/g, '"$1":').replace(/'/g, '"'));

const GAME = read('resources/js/game/Game.js');
const INDEX = read('resources/js/Pages/Game/Index.vue');
const clampLowPowerQuality = new Function(
    `${block(GAME, 'function clamp(v, min, max)', 'Game.js')}\n${block(GAME, 'function clampLowPowerQuality(quality)', 'Game.js')}\nreturn clampLowPowerQuality;`
)();
const PRESETS = Object.fromEntries(
    [...block(INDEX, 'const QUALITY_PRESETS = {', 'Index.vue').matchAll(/^\s{4}(\w+): (\{[^}]*\}),/gm)].map((m) => [m[1], objectLiteral(m[2])])
);
const safeMatch = /const SAFE_GRAPHICS = (\{[^}]*\});/.exec(INDEX);
assert.ok(safeMatch, 'Index.vue: SAFE_GRAPHICS not found');
const SAFE_GRAPHICS = objectLiteral(safeMatch[1]);
const automaticBlock = block(INDEX, 'const automatic = {', 'Index.vue');
for (const line of [/adaptive: true/, /postFx: !instance\.lowPower/, /shadows: instance\.lowPower \? 'low' : 'high'/, /csmQuality: instance\.lowPower \? 'low' : 'auto'/, /ao: false/]) {
    assert.match(automaticBlock, line, `Index.vue automatic quality changed (${line}); update PHONE_AUTO`);
}
/** Index.vue's automatic quality on a phone. */
const PHONE_AUTO = { adaptive: true, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1.5 };

/** Game's constructor quality (Game.js `this.quality = {…}`) for options.quality, low-power clamped as Game does. */
function deviceQuality(patch, lowPower) {
    const quality = {
        adaptive: true,
        postFx: !lowPower,
        motionBlur: !lowPower,
        shadows: lowPower ? 'low' : 'high',
        csmQuality: lowPower ? 'low' : 'auto',
        ao: false,
        particles: lowPower ? 0.5 : 1,
        dpr: 1,
        ...patch,
    };
    if (lowPower) {
        clampLowPowerQuality(quality);
    }
    return quality;
}

/** Phone R stands before P: its build is the base (c) reads P's merged materials against. */
const TIERS = Object.freeze([
    ['R', false, SAFE_GRAPHICS],
    ['phone-R', true, SAFE_GRAPHICS],
    ['P', true, PHONE_AUTO],
    ['L', false, PRESETS.low],
    ['M', false, PRESETS.medium],
    ['H', false, PRESETS.high],
    ['U', false, PRESETS.ultra],
]);

/**
 * @param {readonly string[]} [tracks]
 * @param {readonly string[]} [labels] TIERS' labels to build; all of them by default
 * @returns {Array<{id: string, slug: string, v2: boolean, label: string, lowPower: boolean, quality: object, tier: string}>}
 */
export function configurations(tracks = PIN_TRACKS, labels = TIERS.map(([label]) => label)) {
    const list = [];
    for (const slug of tracks) {
        for (const v2 of [false, true]) {
            for (const [label, lowPower, patch] of TIERS.filter(([label]) => labels.includes(label))) {
                const quality = deviceQuality(patch, lowPower);
                const tier = resolveRenderTier({ lowPower, quality }).tier;
                list.push({ id: `${slug}|v2 ${v2 ? 'on' : 'off'}|${label}`, slug, v2, label, lowPower, quality, tier });
            }
        }
    }
    return list;
}

// ── three's own program key, with a stub renderer ─────────────────────────

const stub = { target: null };
const renderer = {
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NeutralToneMapping,
    shadowMap: { enabled: true, type: THREE.PCFShadowMap },
    state: { buffers: { depth: { getReversed: () => false } } },
    getRenderTarget: () => stub.target,
};
const PMREM = { mapping: THREE.CubeUVReflectionMapping, image: { height: 1024 } };
const PROGRAMS = new WebGLPrograms(
    renderer,
    { get: (texture) => texture ?? null },
    { get: (texture) => (texture ? PMREM : null) },
    { has: () => false },
    { precision: 'highp', logarithmicDepthBuffer: false, vertexTextures: true, getMaxPrecision: (precision) => precision },
    null,
    { numPlanes: 0, numIntersection: 0 }
);
const LIGHTS = {
    directional: [{}],
    point: [],
    spot: [],
    spotLightMap: [],
    rectArea: [],
    hemi: [{}],
    directionalShadowMap: [{}],
    pointShadowMap: [],
    spotShadowMap: [],
    numSpotLightShadowsWithMaps: 0,
    numLightProbes: 0,
};
const SHADOWS = [{}];
const MAIN_PASS = { target: null, scene: { isScene: true, fog: new THREE.Fog(0xffffff, 1, 1000), environment: new THREE.Texture() } };
const DEPTH_PASS = { target: { isXRRenderTarget: false, texture: {} }, scene: { isScene: true, fog: null, environment: null } };

const includePattern = /^[ \t]*#include +<([\w\d./]+)>/gm;
function resolveIncludes(source) {
    return source.replace(includePattern, (match, name) => {
        const chunk = THREE.ShaderChunk[name];
        if (chunk === undefined) {
            throw new Error(`unknown #include <${name}>`);
        }
        return resolveIncludes(chunk);
    });
}

/**
 * What a material gives three for an object in a pass: the program cache key,
 * the defines and both texts after onBeforeCompile (their includes as they are).
 *
 * @returns {{key: string, defines: Record<string, string|number>, vertex: string, fragment: string}}
 */
function shaderOf(material, object, pass) {
    stub.target = pass.target;
    const parameters = PROGRAMS.getParameters(material, LIGHTS, SHADOWS, pass.scene, object);
    const key = PROGRAMS.getProgramCacheKey(parameters);
    parameters.uniforms = PROGRAMS.getUniforms(material);
    material.onBeforeCompile(parameters, renderer);
    stub.target = null;
    return {
        key,
        defines: Object.fromEntries(Object.entries(parameters.defines ?? {}).filter(([, value]) => value !== false)),
        vertex: parameters.vertexShader,
        fragment: parameters.fragmentShader,
    };
}

/** SHA-1s of a text with its includes resolved, by the text before that: a track draws few different ones. */
const digests = new Map();
function digestText(head, source) {
    const text = `${head}\n${source}`;
    if (!digests.has(text)) {
        digests.set(text, sha1(resolveIncludes(text)));
    }
    return digests.get(text);
}

/** @returns {{key: string, v: string, f: string}} the key and the SHA-1s of the two texts, the defines prepended */
function digestOf({ key, defines, vertex, fragment }) {
    const head = Object.entries(defines).map(([name, value]) => `#define ${name} ${value}`).join('\n');
    return { key, v: digestText(head, vertex), f: digestText(head, fragment) };
}

const programOf = (material, object, pass) => digestOf(shaderOf(material, object, pass));

const SHADOW_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };
const DEFAULT_DEPTH = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });

/** WebGLShadowMap.getDepthMaterial (l.253-340) for the sun: a directional light, PCF, no local clipping. */
function shadowDepthMaterial(object, material) {
    let result = object.customDepthMaterial;
    if (result === undefined) {
        const variant = Boolean(material.displacementMap && material.displacementScale !== 0)
            || Boolean(material.alphaMap && material.alphaTest > 0)
            || Boolean(material.map && material.alphaTest > 0)
            || material.alphaToCoverage === true;
        result = variant ? DEFAULT_DEPTH.clone() : DEFAULT_DEPTH;
    }
    result.visible = material.visible;
    result.wireframe = material.wireframe;
    result.side = material.shadowSide !== null ? material.shadowSide : SHADOW_SIDE[material.side];
    result.alphaMap = material.alphaMap;
    result.alphaTest = material.alphaToCoverage === true ? 0.5 : material.alphaTest;
    result.map = material.map;
    result.clipShadows = material.clipShadows;
    result.clippingPlanes = material.clippingPlanes;
    result.clipIntersection = material.clipIntersection;
    result.displacementMap = material.displacementMap;
    result.displacementScale = material.displacementScale;
    result.displacementBias = material.displacementBias;
    return result;
}

/**
 * The programs of one material of an object: its visible pass and, when the object casts, its depth pass.
 *
 * @param {THREE.Object3D} object
 * @param {THREE.Material} [material]
 * @returns {{main: {key: string, v: string, f: string}, shadow: {key: string, v: string, f: string}|null}}
 */
export function programsOf(object, material = object.material) {
    return {
        main: programOf(material, object, MAIN_PASS),
        shadow: object.castShadow ? programOf(shadowDepthMaterial(object, material), object, DEPTH_PASS) : null,
    };
}

// ── The drawables of a track group ────────────────────────────────────────

const patchOf = (material, name) => material.userData.patches?.find((patch) => patch.name === name);

/**
 * What a merge calls a material of an object: the object's own name or, for
 * the ones the builders leave unnamed, a name read from what no merge changes
 * (the parent, the kind, the finish), so it means the same object on every
 * tier. '' for the rest.
 *
 * @param {THREE.Object3D} object
 * @param {THREE.Material} material
 * @param {THREE.Object3D} group
 * @param {THREE.Material} pitWall
 * @returns {string}
 */
function roleOf(object, material, group, pitWall) {
    if (object.name.startsWith('backdrop-') && material.fog) {
        return material.vertexColors ? 'fogged-ring' : 'fogged-windows';
    }
    if (object.name !== '') {
        return object.name;
    }
    if (patchOf(material, 'clothRipple') && object.parent !== group.userData.marshalFlag) {
        if (group.userData.marshalPosts.some(({ pivot }) => pivot === object.parent)) {
            return 'marshal-flag';
        }
        return material.map && !material.map.isDataTexture ? 'tricolour-flag' : 'plain-flag';
    }
    if (object.parent === group.userData.marshalFlag && material.map) {
        return 'chequered-flag';
    }
    if (material.isMeshBasicMaterial && material.vertexColors) {
        return 'pit-paint';
    }
    if (object.userData.sight) {
        return 'buildings';
    }
    if (Array.isArray(object.material) && !object.isInstancedMesh && material === object.material[1]) {
        return 'painted-crowd';
    }
    if (object.isBatchedMesh && material.vertexColors && material.side === THREE.FrontSide) {
        return 'tyre-belts';
    }
    if (material.emissiveIntensity === 2.5 && material.side === THREE.DoubleSide) {
        return 'tunnel-strip';
    }
    return material === pitWall ? 'pit-wall' : '';
}

/** A geometry's attributes: name and item size, 'i' for one that advances per instance. */
const attributeNames = (geometry) => Object.entries(geometry.attributes)
    .map(([name, attribute]) => `${name}${attribute.itemSize}${attribute.isInstancedBufferAttribute ? 'i' : ''}`)
    .sort();

/**
 * @typedef {object} Drawable One material of one object, as three links it
 * @property {THREE.Object3D} object
 * @property {THREE.Material} material
 * @property {string} role
 * @property {{key: string, v: string, f: string}} main
 * @property {{key: string, v: string, f: string}|null} shadow The depth pass of a caster
 * @property {string[]} attributes
 * @property {number} order The material's place among the group's, oldest first: three sorts opaque objects by material.id
 *                          before anything the camera changes (WebGLRenderLists.js painterSortStable), so this is the draw order
 */

/**
 * What three links under a root, in traversal order, hidden objects included (renderer.compile walks them too).
 *
 * @param {THREE.Object3D} root
 * @returns {Array<Pick<Drawable, 'object'|'material'|'main'|'shadow'>>}
 */
function linkedUnder(root) {
    const linked = [];
    root.traverse((object) => {
        if (object.material && (object.isMesh || object.isSprite || object.isPoints || object.isLine)) {
            for (const material of new Set([object.material].flat())) {
                linked.push({ object, material, ...programsOf(object, material) });
            }
        }
    });
    return linked;
}

/**
 * @param {THREE.Object3D} group A built track group
 * @returns {Drawable[]}
 */
export function drawablesOf(group) {
    const pitWall = wallMaterialsOf(group)?.concrete ?? null;
    return ranked(linkedUnder(group).map((linked) => ({
        ...linked,
        role: roleOf(linked.object, linked.material, group, pitWall),
        attributes: attributeNames(linked.object.geometry),
        order: linked.material.id,
    })));
}

/** The same list with `order` counted from 0 without gaps. */
function ranked(drawables) {
    const orders = [...new Set(drawables.map(({ order }) => order))].sort((a, b) => a - b);
    return drawables.map((drawable) => ({ ...drawable, order: orders.indexOf(drawable.order) }));
}

const tracks = new Map();
function trackFor(slug) {
    if (!tracks.has(slug)) {
        const circuit = circuitFor(slug);
        tracks.set(slug, { circuit, track: prepareTrack(JSON.parse(read(`public/game-tracks/${slug}.json`)), circuit) });
    }
    return tracks.get(slug);
}

/** Game's constructor on a phone: the decor casts nothing but the structures a car drives under, and those with visuals v2. */
const PHONE_CASTERS = 'o.castShadow = this.visualsV2 && o.userData.overheadOccluder === true;';

/**
 * @param {{slug: string, v2: boolean, lowPower: boolean, quality: object}} config
 * @param {{line: object, files: object}|null} [nature]  The light nature (lightNature.js), as Game hands it over with visuals v2
 * @returns {THREE.Group} buildTrackMeshes' group as Game builds it (circuit look, default anisotropy) and leaves its casters
 */
export function buildConfiguration(config, nature = null) {
    const { circuit, track } = trackFor(config.slug);
    const group = buildTrackMeshes(track, circuit, { lowPower: config.lowPower, quality: config.quality, visualsV2: config.v2, nature });
    if (nature?.line.ground) {
        patchLand(group.userData.surfaces.terrain);
    }
    if (config.lowPower) {
        group.traverse((object) => {
            if (object.isMesh) {
                object.castShadow = config.v2 && object.userData.overheadOccluder === true;
            }
        });
    }
    return group;
}

// ── The merges ────────────────────────────────────────────────────────────

const WIND_LINES = ['uniform vec3 uWindProfile;'];
const ATLAS_LINES = ['attribute vec2 aAtlas;', 'uniform vec2 uAtlasScale;', '#ifdef USE_MAP', '\tvMapUv = vMapUv * uAtlasScale + aAtlas;', '#endif'];
/** Step 7 W6, LD-A132 §10.10: the haze of far cards and tufts (vegetation.js upNormalPatch), P's alone. */
const HAZE_LINES = ['uniform float uHaze;', '#ifdef USE_FOG', '\tgl_FragColor.rgb -= uHaze * fogFactor * fogSky;', '#endif'];
/** Every displacement is weighed by w: exactly 0 where position.x / uFlagWidth is not above 0. */
const RIPPLE_LINES = [
    'uniform float uTime;',
    'uniform float uPhase;',
    'uniform float uFlagWidth;',
    '\t{',
    '\t\tfloat w = clamp(position.x / uFlagWidth, 0.0, 1.0);',
    '\t\tfloat ph = uPhase + (modelMatrix[3].x + modelMatrix[3].z) * 0.7;',
    '\t\ttransformed.z += sin(position.x * 5.0 - uTime * 7.0 + ph) * 0.10 * w;',
    '\t\ttransformed.y += sin(position.x * 3.0 - uTime * 5.0 + ph * 1.3) * 0.03 * w;',
    '\t}',
];
/** Both uses of vRoof leave the fragment as it is where the normal's y is under 0.85: mix(…, 0.0) and × (1.0 − 0.0). */
const ROOF_VERTEX_LINES = ['varying float vRoof;', 'vRoof = step(0.85, normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz).y);'];
const ROOF_FRAGMENT_LINES = [
    'varying float vRoof;',
    'uniform vec3 uRoofColor;',
    '\tdiffuseColor.rgb = mix(diffuseColor.rgb, uRoofColor, vRoof);',
    '\ttotalEmissiveRadiance *= 1.0 - vRoof;',
];
/** A value a material or a uniform holds, as data: a texture by its kind, size and sampler. */
const plain = (value) => {
    if (!value?.isTexture) {
        return value?.toArray?.() ?? value;
    }
    const { image, colorSpace, wrapS, wrapT, magFilter, minFilter, anisotropy, flipY, channel } = value;
    return { texture: value.constructor.name, size: [image?.width, image?.height], repeat: value.repeat.toArray(), colorSpace, wrapS, wrapT, magFilter, minFilter, anisotropy, flipY, channel };
};
const WHITE_COLOURS = Object.freeze({ settings: { vertexColors: [false, true] }, key: { vertexColors: true }, exact: ['whiteColours'] });
const INNER_SIDE = Object.freeze({ settings: { side: [THREE.DoubleSide, THREE.FrontSide] }, key: { doubleSided: false }, exact: ['facesIn'] });
const WHITE_TEXEL = Object.freeze({
    settings: { map: [null, plain(new THREE.DataTexture(new Uint8Array(4), 1, 1))] },
    key: { map: true },
    exact: ['whiteTexel'],
});

/**
 * Tier P's merges. The objects of a merge draw one program; `joins` is the
 * object whose program that was before (`joinsCar`: one of the player's car).
 * Each role had a program of its own; this is everything the merge changes
 * against its base material:
 *   settings: the material's own, [base, P];
 *   key: the fields of the program key that move (keyWith);
 *   vertex, fragment: the lines a patch adds to the texts;
 *   attribute: the vertex attribute P's geometry gets;
 *   exact: why none of it changes the picture (EXACT).
 */
const MERGES = Object.freeze({
    'the verge tufts and the far billboards': {
        roles: {
            'forest-billboards': { key: { patches: true }, vertex: WIND_LINES, fragment: HAZE_LINES },
            'verge-tufts': { key: { patches: true }, vertex: [...WIND_LINES, ...ATLAS_LINES], fragment: HAZE_LINES, attribute: 'aAtlas2i' },
        },
    },
    'the backdrop\'s fogged rings': {
        joins: ({ role }) => role === 'pit-paint',
        roles: { 'fogged-ring': INNER_SIDE },
    },
    'the lit windows of a fogged ring': {
        joinsCar: true,
        roles: { 'fogged-windows': INNER_SIDE },
    },
    'the cloths': {
        roles: {
            'tricolour-flag': { ...WHITE_COLOURS, attribute: 'color3' },
            'plain-flag': {
                settings: { ...WHITE_TEXEL.settings, ...WHITE_COLOURS.settings },
                key: { ...WHITE_TEXEL.key, ...WHITE_COLOURS.key },
                attribute: 'color3',
                exact: ['whiteTexel', 'whiteColours'],
            },
            'marshal-flag': WHITE_TEXEL,
            'chequered-flag': {
                ...WHITE_COLOURS,
                key: { ...WHITE_COLOURS.key, patches: true },
                vertex: RIPPLE_LINES,
                attribute: 'color3',
                exact: ['whiteColours', 'noRipple'],
            },
        },
    },
    'the tunnel\'s light strip': {
        joins: ({ role }) => role === 'pit-wall',
        roles: { 'tunnel-strip': WHITE_COLOURS },
    },
    'the hoardings and the tyre belts': {
        roles: { hoardings: WHITE_COLOURS, 'tyre-belts': WHITE_TEXEL },
    },
    'the painted crowd of the OSM stands': {
        // By night the buildings have lit windows, and the crowd takes their map with a black colour of its own (step 7 W6).
        joins: ({ role }) => role === 'buildings',
        roles: { 'painted-crowd': { key: { patches: true }, vertex: ROOF_VERTEX_LINES, fragment: ROOF_FRAGMENT_LINES, exact: ['noRoof'] } },
    },
});
const RESCUE_GRID = 'rescue-grid';
const ROLES = Object.freeze(Object.assign({}, ...Object.values(MERGES).map(({ roles }) => roles)));

/**
 * What a merge changes on a role in this build: the boards read their colours only where tyre belts are built
 * (LD-A127 §4), and the crowd wears the buildings' window map where they have one.
 */
const changeOf = (role, drawables) => {
    if (role === 'hoardings' && !drawables.some((drawable) => drawable.role === 'tyre-belts')) {
        return undefined;
    }
    const lit = role === 'painted-crowd' && drawables.find((drawable) => drawable.role === 'buildings')?.material.emissiveMap;
    return lit ? { ...ROLES[role], key: { ...ROLES[role].key, emissiveMap: true }, settings: { emissiveMap: [plain(null), plain(lit)] } } : ROLES[role];
};

/** The objects a merge draws with one program in a P build, the one it joins last. */
const membersOf = (merge, drawables) => {
    const own = drawables.filter(({ role }) => merge.roles[role] && changeOf(role, drawables));
    return own.length > 0 && merge.joins ? [...own, ...drawables.filter(merge.joins)] : own;
};
/** By role, the merged object of the last phone R build that had one (withoutMerges). */
const lastOfRole = new Map();

/**
 * A P build's drawables without its merges: every merged object as the phone R build of the same circuit has it, and
 * that build's rescue grid. On a tree without the merges it changes nothing. Step 7 W6 T2: R draws no planted tree, so
 * on some circuits P alone has the far billboards; their program is the same on every circuit.
 *
 * @param {Drawable[]} drawables
 * @param {Drawable[]} base The phone R build's
 * @returns {Drawable[]}
 */
export function withoutMerges(drawables, base) {
    const queues = new Map();
    const next = (role) => {
        const queue = queues.get(role) ?? base.filter((drawable) => drawable.role === role);
        queues.set(role, queue);
        const own = queue.shift() ?? lastOfRole.get(role);
        lastOfRole.set(role, own);
        return own;
    };
    const list = drawables.map((drawable) => {
        if (!ROLES[drawable.role]) {
            return drawable;
        }
        const { main, shadow, attributes } = next(drawable.role);
        return { ...drawable, main, shadow, attributes };
    });
    if (list.some(({ role }) => role === RESCUE_GRID)) {
        return list;
    }
    const at = base.findIndex(({ role }) => role === RESCUE_GRID);
    return list.map((drawable) => (drawable.order < base[at].order ? drawable : { ...drawable, order: drawable.order + 1 })).toSpliced(at, 0, base[at]);
}

// ── The fixture ───────────────────────────────────────────────────────────

/** The files whose text the fixture depends on: their SHA-1s say which tree it was recorded from. */
const RECORDED_FROM = [
    ...['backdrop', 'decor', 'facades', 'Game', 'hoardings', 'materialPatch', 'mesh', 'renderTier', 'surfaceShader', 'terrain', 'trackDressing', 'trackside', 'treeCanopy', 'tunnelLight', 'vegetation']
        .map((name) => `resources/js/game/${name}.js`),
    'resources/js/Pages/Game/Index.vue',
];

/**
 * The fixture of a set of built configurations. A drawable is written `role:program+shadow/attributes/order`: the
 * programs and the attribute sets by their place in the tables, the role and the shadow only where there is one.
 *
 * @param {Map<string, Drawable[]>} lists By configuration id
 * @param {Record<string, number[]>} counts The phone's programs by circuit, visuals v2 off and on
 * @returns {object}
 */
export function encodeFixture(lists, counts) {
    const drawables = [...lists.values()].flat();
    const table = (rows) => [...new Set(rows)].sort();
    const programs = table(drawables.flatMap(({ main, shadow }) => (shadow ? [main, shadow] : [main])).map((program) => JSON.stringify(program)));
    const attributes = table(drawables.map((drawable) => drawable.attributes.join(' ')));
    const program = (value) => programs.indexOf(JSON.stringify(value));
    const line = ({ role, main, shadow, attributes: names, order }) => `${role && `${role}:`}${program(main)}${shadow ? `+${program(shadow)}` : ''}/${attributes.indexOf(names.join(' '))}/${order}`;
    const configs = Object.fromEntries([...lists].map(([id, list]) => [id, list.map(line).join(' ')]));
    const texts = table(Object.values(configs));

    return {
        about: 'W5.1 (PERF-PROGRAMS): what every drawable of the track group linked before the phone tier\'s merges, through phone-variant-selftest.mjs '
            + '(its encodeFixture says how a list reads). `counts`: the phone\'s programs on every circuit (track, trackside, landmark, car), visuals v2 off and on.',
        recorded: new Date().toISOString().slice(0, 10),
        three: THREE.REVISION,
        base: Object.fromEntries(RECORDED_FROM.map((path) => [path.split('/').pop(), sha1(read(path))])),
        counts,
        attributes,
        programs: programs.map((text) => JSON.parse(text)),
        lists: texts,
        configs: Object.fromEntries(Object.entries(configs).map(([id, text]) => [id, texts.indexOf(text)])),
    };
}

/**
 * @param {object} fixture
 * @param {string} id
 * @returns {Array<Omit<Drawable, 'object'|'material'>>}
 */
export function decodeConfiguration(fixture, id) {
    const text = fixture.lists[fixture.configs[id]];
    assert.ok(text, `${id}: not in ${FIXTURE_PATH}`);
    return text.split(' ').map((line) => {
        const [, role = '', main, shadow, attributes, order] = /^(?:(.+):)?(\d+)(?:\+(\d+))?\/(\d+)\/(\d+)$/.exec(line);
        return {
            role,
            main: fixture.programs[main],
            shadow: shadow === undefined ? null : fixture.programs[shadow],
            attributes: fixture.attributes[attributes].split(' '),
            order: Number(order),
        };
    });
}

// ── The phone's programs on a circuit ─────────────────────────────────────

/** The player's car on a phone: the programs it links whatever the track does. */
async function carKeys() {
    const { attachCarTemplate, buildCar } = await import('../../resources/js/game/car.js');
    const { createCarLinks } = await import('../../resources/js/game/carLinks.js');
    const { loadShippedCarTemplate } = await import('./lib/car-template.mjs');
    const rig = buildCar();
    attachCarTemplate(rig, await loadShippedCarTemplate(), { lowPower: true });
    const root = new THREE.Group().add(rig.root, createCarLinks({ lowPower: true }).mesh);
    root.traverse((object) => {
        object.castShadow = false;
    });
    return new Set(linkedUnder(root).map(({ main }) => main.key));
}

/**
 * The chunks a phone adds to the track (Game.js: attachTrackside, attachDressing on lowPower), attached to a P build.
 *
 * @returns {Promise<Array<Pick<Drawable, 'object'|'material'|'main'|'shadow'>>>} What they link
 */
async function attachChunks(group, slug) {
    const { attachTrackside } = await import('../../resources/js/game/trackside.js');
    const { attachDressing } = await import('../../resources/js/game/trackDressing.js');
    const { circuit, track } = trackFor(slug);
    const roots = [attachTrackside(group, track, circuit, true, true), circuit.landmark ? attachDressing(group, track, circuit, true) : null];
    return roots.flatMap((root) => (root ? linkedUnder(root) : []));
}

/**
 * How many programs a phone links for the track and the car. The road surfaces' keys are the unpatched ones here; Game's
 * surface controller gives each its own program, so none counts as shared with an object of the decor.
 *
 * @param {Array<Pick<Drawable, 'material'|'main'|'shadow'>>} drawables
 * @param {THREE.Object3D} group
 * @param {Set<string>} car
 * @returns {number}
 */
function countPrograms(drawables, group, car) {
    const surfaces = new Set(Object.values(group.userData.surfaces));
    return new Set([
        ...car,
        ...drawables.map(({ material, main }) => (surfaces.has(material) ? `surface ${main.key}` : main.key)),
        ...drawables.flatMap(({ shadow }) => (shadow ? [shadow.key] : [])),
    ]).size;
}

// ── The checks ────────────────────────────────────────────────────────────

const PLANTS = /^(forest-|verge-)/;
/** The light nature's cards carry the whole rectangle an instance wears; the drawn ones its corner (vegetation.js treeAtlasPatch). */
const CUT_ATLAS = [
    ['attribute vec4 aAtlas;', 'attribute vec2 aAtlas;\nuniform vec2 uAtlasScale;'],
    ['vMapUv * aAtlas.zw + aAtlas.xy', 'vMapUv * uAtlasScale + aAtlas'],
];
/** vegetation.js upNormalPatch: a photographed crown leans less towards the camera. */
const CARD_LEAN = ['normalize(vViewPosition) * 0.14', 'normalize(vViewPosition) * 0.35'];
/** lightNature.js patchLand: two photographs on the land's own colours. */
const LAND_LINES = {
    vertex: ['attribute float aWood;', 'varying float vWood;', 'vWood = aWood;'],
    fragment: /^(uniform sampler2D tLand(Open|Wood);|uniform vec4 uLand(Open|Wood);|varying float vWood;|\tvec3 landPhoto = mix\( .*\);|\tdiffuseColor\.rgb \*= (mix|max)\( .*\);)$/,
};

/**
 * The phone's list with the light nature against its drawn one (its program count is this one's, or lower).
 *
 * @param {Drawable[]} now
 * @param {Drawable[]} drawn
 * @param {string} id
 */
function assertLightNature(now, drawn, id) {
    const isPlant = ({ object }) => PLANTS.test(object.name);
    const isLand = ({ object }) => object.name === 'terrain';
    const rest = (list) => list.filter((drawable) => !isPlant(drawable) && !isLand(drawable)).map(({ role, main, shadow, attributes }) => ({ role, main, shadow, attributes }));
    assert.deepEqual(rest(now), rest(drawn), `${id}: everything else is as it was`);
    const keys = (list) => new Set(list.map(({ main }) => main.key));
    assert.ok(keys(now).size <= keys(drawn).size, `${id}: ${keys(now).size} programs for ${keys(drawn).size}`);
    const plants = now.filter(isPlant);
    assert.ok(keys(plants).size <= 1, `${id}: every plant draws one program`);
    const cards = drawn.find(({ object }) => ['forest-billboards', 'verge-tufts'].includes(object.name));
    const textsOf = ({ object, material }) => shaderOf(material, object, MAIN_PASS);
    if (plants.length > 0 && cards) {
        const [own, was] = [plants[0], cards].map(textsOf);
        assert.equal(CUT_ATLAS.reduce((text, [cut, whole]) => text.replace(cut, whole), own.vertex), was.vertex, `${id}: the cards' vertex text but for the cut`);
        assert.equal(own.fragment.replace(CARD_LEAN[0], CARD_LEAN[1]), was.fragment, `${id}: the cards' fragment text but for how far a crown leans`);
    }
    const [land, was] = [now, drawn].map((list) => textsOf(list.find(isLand)));
    if (LIGHT_NATURE[id.split('|')[0]].ground) {
        assert.deepEqual(addedLines(land.vertex, was.vertex, id), LAND_LINES.vertex);
        for (const added of addedLines(land.fragment, was.fragment, id)) {
            assert.match(added, LAND_LINES.fragment, id);
        }
    } else {
        assert.deepEqual(land, was, `${id}: no photograph, no other text`);
    }
}

/** The two lists link the same programs from the same attributes in the same draw order. */
function assertDrawables(now, expected, id) {
    for (let i = 0; i < Math.max(now.length, expected.length); i++) {
        const [own, want] = [now[i], expected[i]];
        const where = `${id}, drawable ${i} (${own?.role || want?.role || own?.object.type || 'unnamed'})`;
        assert.ok(own, `${where}: gone`);
        assert.ok(want, `${where}: new`);
        assert.equal(own.role, want.role, where);
        assert.deepEqual(own.main, want.main, `${where}: the program (key, vertex and fragment text)`);
        assert.deepEqual(own.shadow, want.shadow, `${where}: the shadow pass's program`);
        assert.deepEqual(own.attributes, want.attributes, `${where}: the geometry's attributes`);
        assert.equal(own.order, want.order, `${where}: the material's place in the draw order`);
    }
}

/** The lines `text` has beyond `base`, in order; throws when a base line is missing or moved. */
function addedLines(text, base, label) {
    const lines = base.split('\n');
    const added = [];
    let at = 0;
    for (const line of text.split('\n')) {
        if (line === lines[at]) {
            at++;
        } else {
            added.push(line);
        }
    }
    assert.equal(at, lines.length, `${label}: base line ${at + 1} ("${lines[at]}") is missing or moved`);
    return added;
}

/** A material's own settings: every primitive, colour, vector and map. */
const settingsOf = (material) => Object.fromEntries(Object.entries(material)
    .filter(([name, value]) => !['uuid', 'version', 'userData'].includes(name) && typeof value !== 'function')
    .map(([name, value]) => [name, plain(value)]));

/** Its patches' uniforms by name, as data. */
const uniformsOf = (material) => Object.fromEntries((material.userData.patches ?? [])
    .flatMap(({ uniforms }) => Object.entries(uniforms ?? {}))
    .map(([name, { value }]) => [name, plain(value)]));

/** Where and how an object is drawn. */
const placeOf = (object) => {
    object.updateWorldMatrix(true, false);
    const { visible, renderOrder, frustumCulled, castShadow, receiveShadow, count = null } = object;
    return { matrix: object.matrixWorld.toArray(), visible, renderOrder, frustumCulled, castShadow, receiveShadow, count };
};

/**
 * A program key with some fields moved, where getProgramCacheKeyParameters (the map's UV channel, fourth from the
 * precision, and the emissive map's, eleventh) and getProgramCacheKeyBooleans (bit 11 of either mask) put them in r180.
 *
 * @param {string} key
 * @param {{map?: true, emissiveMap?: true, vertexColors?: true, doubleSided?: false, patches?: string|null}} moved patches: the new custom cache key
 * @returns {string}
 */
function keyWith(key, { map, emissiveMap, vertexColors, doubleSided, patches = null }) {
    const fields = key.split(',');
    const precision = fields.indexOf('highp');
    const [mapUv, emissiveMapUv, mask1, mask2, custom] = [4, 11, 48, 49, 51].map((offset) => precision + offset);
    if (map) {
        fields[mapUv] = 'uv';
    }
    if (emissiveMap) {
        fields[emissiveMapUv] = 'uv';
    }
    if (vertexColors) {
        fields[mask1] |= 1 << 11;
    }
    if (doubleSided === false) {
        fields[mask2] &= ~(1 << 11);
    }
    return (patches === null ? fields : [...fields.slice(0, custom), patches]).join(',');
}

const sameValues = (a, b) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/** (c) One merged object of a P build against the same object of the phone R build. */
function assertBasePlusMerge(own, base, change, where) {
    const settings = settingsOf(own.material);
    const from = settingsOf(base.material);
    const changed = Object.fromEntries(Object.keys({ ...from, ...settings })
        .filter((name) => JSON.stringify(settings[name]) !== JSON.stringify(from[name]))
        .map((name) => [name, [from[name], settings[name]]]));
    assert.deepEqual(changed, change.settings ?? {}, `${where}: the settings the merge changes`);
    const uniforms = uniformsOf(own.material);
    for (const [name, value] of Object.entries(uniformsOf(base.material))) {
        assert.deepEqual(uniforms[name], value, `${where}: the patches' ${name}`);
    }
    assert.deepEqual(placeOf(own.object), placeOf(base.object), `${where}: where and how it is drawn`);

    const [ownShader, baseShader] = [own, base].map(({ object, material }) => shaderOf(material, object, MAIN_PASS));
    const patches = change.key.patches ? own.material.customProgramCacheKey() : null;
    assert.equal(ownShader.key, keyWith(baseShader.key, { ...change.key, patches }), `${where}: the program key's fields the merge moves`);
    assert.deepEqual(addedLines(ownShader.vertex, baseShader.vertex, where), change.vertex ?? [], `${where}: the lines the merge adds to the vertex text`);
    assert.deepEqual(addedLines(ownShader.fragment, baseShader.fragment, where), change.fragment ?? [], `${where}: the lines the merge adds to the fragment text`);
    assert.deepEqual(Object.keys(ownShader.defines), Object.keys(baseShader.defines), `${where}: the same defines`);

    const [ownGeometry, baseGeometry] = [own.object.geometry, base.object.geometry];
    for (const [name, attribute] of Object.entries(baseGeometry.attributes)) {
        assert.ok(sameValues(ownGeometry.attributes[name].array, attribute.array), `${where}: the geometry's ${name} values`);
    }
    assert.equal(ownGeometry.index === null, baseGeometry.index === null, `${where}: the index`);
    assert.ok(baseGeometry.index === null || sameValues(ownGeometry.index.array, baseGeometry.index.array), `${where}: the index values`);
}

/** M1's own numbers: the wind profile the macros read from a uniform, and the tufts' atlas of one cell. */
function assertWindProfiles(own, base, where) {
    const patches = own.material.userData.patches;
    assert.deepEqual(patches.map(({ name }) => name), ['wind', 'tree-atlas', 'up-normal'], `${where}: the billboards' patch order`);
    const [ownShader, baseShader] = [own, base].map(({ object, material }) => shaderOf(material, object, MAIN_PASS));
    const profile = patchOf(own.material, 'wind').uniforms.uWindProfile.value;
    for (const [define, axis] of Object.entries({ WIND_Y0: 'x', WIND_Y1: 'y', WIND_AMP: 'z' })) {
        assert.equal(ownShader.defines[define], `uWindProfile.${axis}`, `${where}: ${define} reads the uniform`);
        assert.equal(Math.fround(profile[axis]), Math.fround(Number(baseShader.defines[define])), `${where}: uWindProfile.${axis} is the base ${define}`);
    }
    const tufts = own.role === 'verge-tufts';
    assert.deepEqual(patchOf(own.material, 'tree-atlas').uniforms.uAtlasScale.value.toArray(), tufts ? [1, 1] : [0.25, 0.5], `${where}: atlas scale`);
    if (tufts) {
        const offsets = own.object.geometry.getAttribute('aAtlas');
        assert.ok(offsets?.isInstancedBufferAttribute && offsets.itemSize === 2, 'the tufts have a per-instance atlas offset');
        assert.equal(offsets.count, own.object.instanceMatrix.count, 'one offset for every instance');
        assert.ok(offsets.array.every((value) => value === 0), 'the tufts\' atlas offset is a real zero');
    }
}

/** The vegetation's wind clocks and wind directions: one shared uniform object each. */
function assertOneWind(drawables, id) {
    for (const name of ['uWindTime', 'uWindDir']) {
        const uniforms = new Set(drawables.flatMap(({ material }) => (material.userData.patches ?? []).map((patch) => patch.uniforms?.[name]).filter(Boolean)));
        assert.ok(uniforms.size <= 1, `${id}: the vegetation shares one ${name}, the merged materials included`);
    }
}

const allEqual = (array, value) => array.every((entry) => entry === value);

/** The object stands where its geometry says: local normals are world normals. */
function assertUnmoved(object, where) {
    object.updateWorldMatrix(true, false);
    assert.ok(object.matrixWorld.equals(new THREE.Matrix4()), `${where}: the object is moved or turned`);
}

/** A geometry's triangles as planes, normals to their front, degenerate ones left out. */
function* facePlanes({ index, attributes: { position } }) {
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < (index ?? position).count; i += 3) {
        corners.forEach((corner, k) => corner.fromBufferAttribute(position, index ? index.getX(i + k) : i + k));
        const plane = new THREE.Plane().setFromCoplanarPoints(...corners);
        if (plane.normal.lengthSq() > 0) {
            yield plane;
        }
    }
}

/** How far from the track's bounding box a camera may be, metres: the TV director's posts and helis stay much closer. */
const CAMERA_REACH = 300;

/** (d): what a merge adds is exactly × 1 or + 0, or never seen. Every number here is a float the GPU gets as it is. */
const EXACT = Object.freeze({
    whiteColours({ object }, where) {
        const { color } = object.geometry.attributes;
        assert.ok(color?.itemSize === 3 && allEqual(color.array, 1), `${where}: its vertex colours are exactly white`);
    },
    whiteTexel({ material }, where) {
        const { data, width, height } = material.map.image;
        assert.ok(material.map.isDataTexture && width === 1 && height === 1 && data.length === 4 && allEqual(data, 255), `${where}: its map is one white texel`);
        assert.ok(material.map.version > 0, `${where}: the texel is never uploaded (needsUpdate): three binds its empty, black texture`);
    },
    facesIn({ object }, where, { xs, zs }) {
        assertUnmoved(object, where);
        const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
        const corners = [x0 - CAMERA_REACH, x1 + CAMERA_REACH].flatMap((x) => [z0 - CAMERA_REACH, z1 + CAMERA_REACH].map((z) => new THREE.Vector3(x, 0, z)));
        for (const plane of facePlanes(object.geometry)) {
            assert.ok(Math.abs(plane.normal.y) < 1e-6, `${where}: an upright ring, the same from every height`);
            assert.ok(corners.every((corner) => plane.distanceToPoint(corner) > 0), `${where}: a face whose back a camera near the track could see`);
        }
    },
    noRipple({ object, material }, where) {
        const { position } = object.geometry.attributes;
        assert.ok(patchOf(material, 'clothRipple').uniforms.uFlagWidth.value < 0, `${where}: a width under 0`);
        assert.ok(Array.from({ length: position.count }, (_, i) => position.getX(i)).every((x) => x >= 0), `${where}: x ≥ 0 at every vertex, so the ripple weighs 0`);
    },
    noRoof({ object, material }, where) {
        assertUnmoved(object, where);
        assert.equal(material.emissive.getHex(), 0, `${where}: a window map under a colour that is not black would light the people`);
        const { index, groups, attributes: { normal } } = object.geometry;
        for (const { start, count } of groups.filter(({ materialIndex }) => object.material[materialIndex] === material)) {
            for (let i = start; i < start + count; i++) {
                const y = normal.getY(index ? index.getX(i) : i);
                assert.ok(y < 0.84, `${where}: a bank as flat as a roof (normal y ${y.toFixed(3)}, the roof patch's step is at 0.85) would take the roof's colour`);
            }
        }
    },
});

/** (b) and (d) on one P build: each merge links one program, no rescue grid is built and the merges add nothing. */
function assertMerged(drawables, group, track, car, id) {
    assert.ok(!drawables.some(({ role }) => role === RESCUE_GRID), `${id}: compile() links a hidden mesh too, so P builds no rescue grid`);
    assert.equal(group.userData.rescueGrid, null, `${id}: userData.rescueGrid`);
    for (const [name, merge] of Object.entries(MERGES)) {
        const members = membersOf(merge, drawables);
        for (const { role, main } of members) {
            assert.deepEqual(main, members[0].main, `${id}, ${name}: ${role} links ${members[0].role}'s program (key, vertex and fragment text)`);
            assert.ok(!merge.joinsCar || car.has(main.key), `${id}, ${name}: ${role} links a program of the car`);
        }
    }
    for (const drawable of drawables) {
        const ripple = patchOf(drawable.material, 'clothRipple');
        assert.ok(!ripple || ripple.uniforms.uTime === FLAG_UNIFORMS.uTime, `${id}, ${drawable.role}: a cloth waves on the clock Game ticks`);
        const change = changeOf(drawable.role, drawables);
        assert.ok(change || !ROLES[drawable.role] || !drawable.material.vertexColors, `${id}, ${drawable.role}: no tyre belts here, so the boards keep the program they had`);
        for (const proof of change?.exact ?? []) {
            EXACT[proof](drawable, `${id}, ${drawable.role}`, track);
        }
    }
}

/**
 * What the merges take off a circuit's programs: the rescue grid's, and per merge one for each role the circuit
 * builds but the first, or for each role where it joins an object that is there.
 */
function savedBy(drawables) {
    const built = new Set(drawables.map(({ role }) => role));
    return Object.values(MERGES).reduce((saved, { roles, joins, joinsCar }) => {
        const own = Object.keys(roles).filter((role) => built.has(role)).length;
        return saved + Math.max(0, joinsCar || (joins && drawables.some(joins)) ? own : own - 1);
    }, 1);
}

async function writeFixture() {
    const car = await carKeys();
    const lists = new Map();
    const counts = {};
    let base = null;
    for (const config of ALL_TRACKS.flatMap((slug) => configurations([slug], PIN_TRACKS.includes(slug) ? undefined : ['phone-R', 'P']))) {
        const group = buildConfiguration(config);
        const drawables = drawablesOf(group);
        const list = config.tier === 'P' ? withoutMerges(drawables, base) : drawables;
        if (PIN_TRACKS.includes(config.slug)) {
            lists.set(config.id, list);
        }
        if (config.tier === 'P') {
            (counts[config.slug] ??= []).push(countPrograms([...list, ...await attachChunks(group, config.slug)], group, car));
        }
        base = config.label === 'phone-R' ? drawables : base;
        group.userData.dispose?.();
    }
    writeFileSync(new URL(FIXTURE_PATH, ROOT), `${JSON.stringify(encodeFixture(lists, counts), null, 1)}\n`);
    console.log(`${lists.size} configurations and the phone's programs on ${Object.keys(counts).length} circuits → ${FIXTURE_PATH}`);
}

async function main() {
    const only = process.argv.find((arg) => arg.startsWith('--track='))?.slice('--track='.length);
    assert.ok(!only || ALL_TRACKS.includes(only), `--track must be one of ${ALL_TRACKS.join(', ')}`);
    if (process.argv.includes('--write-fixture')) {
        assert.ok(!only, '--write-fixture records every circuit');
        return writeFixture();
    }
    const { isPhoneTier } = await import('../../resources/js/game/renderTier.js');
    const fixture = JSON.parse(read(FIXTURE_PATH));
    const car = await carKeys();

    let checks = 0;
    const check = async (name, test) => {
        await test();
        checks++;
        console.log(`✓ ${name}`);
    };

    await check('the configurations resolve to the tiers they stand for; isPhoneTier holds for P alone; Game leaves a phone\'s casters as here', () => {
        for (const config of configurations()) {
            const want = config.label === 'phone-R' ? 'R' : config.label;
            assert.equal(config.tier, want, config.id);
            assert.equal(isPhoneTier({ lowPower: config.lowPower, quality: config.quality }), config.tier === 'P', config.id);
        }
        assert.ok(GAME.includes(PHONE_CASTERS), 'Game.js: a phone\'s casters changed; update buildConfiguration');
    });

    await check('no drawing P Game moves to R: only SAFE_GRAPHICS has shadows off, and whoever asks for it starts a new Game', () => {
        const rule = 'a live P → R path must also swap P\'s merged materials back to R\'s and build the rescue grid, or start a new Game';
        for (const [name, preset] of Object.entries(PRESETS)) {
            assert.ok(['low', 'high'].includes(preset.shadows), `QUALITY_PRESETS.${name}.shadows is '${preset.shadows}': ${rule}`);
        }
        assert.equal(SAFE_GRAPHICS.shadows, 'off');
        assert.equal(INDEX.match(/shadows: 'off'/g).length, 1, `Index.vue: shadows 'off' outside SAFE_GRAPHICS: ${rule}`);
        /** The page's top-level `const name = … };` around an index. */
        const functionAt = (index) => INDEX.slice(INDEX.lastIndexOf('\nconst ', index) + 1, INDEX.indexOf('\n};', index));
        const turnsOn = [...INDEX.matchAll(/safeGraphics\.value = true/g)].map(({ index }) => functionAt(index));
        assert.equal(turnsOn.length, 1, `Index.vue: safeGraphics turns on in one place: ${rule}`);
        assert.match(turnsOn[0], /^const useSafeGraphics\b/, `Index.vue: safeGraphics turns on outside useSafeGraphics: ${rule}`);
        const callers = [...INDEX.matchAll(/\buseSafeGraphics\(/g)].map(({ index }) => functionAt(index));
        assert.ok(callers.length > 0, 'Index.vue: useSafeGraphics has callers');
        for (const caller of callers) {
            assert.match(caller, /\bstart(?:Game|Again)\(/, `Index.vue: ${/^const (\w+)/.exec(caller)?.[1]} calls useSafeGraphics without a new Game: ${rule}`);
        }
        const writes = [...GAME.matchAll(/quality\.shadows = ([^;]+);/g)].map((match) => match[1]);
        assert.ok(writes.length > 0, 'Game.js: the quality clamps');
        for (const write of writes) {
            assert.equal(write, 'quality.shadows === \'off\' ? \'off\' : \'low\'', `Game.js writes quality.shadows: ${rule}`);
        }
    });

    /** Per merge that joins no other object's program: its program on every P build. */
    const shared = new Map();
    /** By circuit, for the table at the end. */
    const rows = new Map();
    /** The last phone R build: the base materials of the P build after it. */
    let base = null;
    const slugs = only ? [only] : ALL_TRACKS;
    for (const config of slugs.flatMap((slug) => configurations([slug], PIN_TRACKS.includes(slug) ? undefined : ['P']))) {
        const { id, slug, v2 } = config;
        const group = buildConfiguration(config);
        const drawables = drawablesOf(group);
        if (config.tier !== 'P') {
            await check(`${id}: every drawable equals the fixture (${drawables.length}: key, GLSL, attributes, draw order)`, () => {
                assertDrawables(drawables, decodeConfiguration(fixture, id), id);
            });
        }
        if (config.tier === 'P' && PIN_TRACKS.includes(slug)) {
            const before = decodeConfiguration(fixture, id);
            await check(`${id}: every drawable no merge names equals the fixture; the merged ones keep their place and gain only their attribute`, () => {
                const members = new Map(drawables.filter(({ role }) => ROLES[role]).map(({ role, main }) => [role, main]));
                const expected = ranked(before.filter(({ role }) => role !== RESCUE_GRID)).map((drawable) => {
                    const change = changeOf(drawable.role, drawables);
                    return change
                        ? { ...drawable, main: members.get(drawable.role), attributes: [...drawable.attributes, ...(change.attribute ? [change.attribute] : [])].sort() }
                        : drawable;
                });
                assertDrawables(drawables, expected, id);
            });
            await check(`${id}: a merged material is its base material plus the merge, on the same vertices`, () => {
                assert.equal(base.id, id.replace(/P$/, 'phone-R'));
                assert.ok(base.drawables.some(({ role }) => role === RESCUE_GRID), 'phone R keeps the rescue grid');
                const from = base.drawables.filter(({ role }) => ROLES[role]);
                const was = before.filter(({ role }) => ROLES[role]);
                const own = drawables.filter(({ role }) => ROLES[role]);
                assert.deepEqual(from.map(({ role }) => role), own.map(({ role }) => role), 'phone R builds the same objects');
                own.forEach((drawable, i) => {
                    const where = `${id}, ${drawable.role}`;
                    assert.deepEqual(from[i].main, was[i].main, `${where}: phone R's program is the fixture's P program`);
                    assertBasePlusMerge(drawable, from[i], changeOf(drawable.role, drawables) ?? { key: {} }, where);
                    if (patchOf(drawable.material, 'wind')) {
                        assertWindProfiles(drawable, from[i], where);
                    }
                });
                assertOneWind(drawables, id);
            });
        }
        if (config.tier === 'P') {
            const count = countPrograms([...drawables, ...await attachChunks(group, slug)], group, car);
            const before = fixture.counts[slug][Number(v2)];
            await check(`${id}: every merge links one program and adds exactly nothing; the phone's programs ${before} → ${count}`, () => {
                assertMerged(drawables, group, trackFor(slug).track, car, id);
                assert.ok(count <= before, `${id}: the phone's program count rises, ${before} → ${count}`);
                assert.equal(count, before - savedBy(drawables), `${id}: the merges take off ${savedBy(drawables)} programs`);
            });
            for (const [name, merge] of Object.entries(MERGES)) {
                const member = merge.joins || merge.joinsCar ? null : membersOf(merge, drawables)[0];
                if (member) {
                    shared.set(name, [...(shared.get(name) ?? []), member.main]);
                }
            }
            rows.set(slug, [...(rows.get(slug) ?? []), `${before} → ${count}`]);
        }
        if (config.tier === 'P' && v2) {
            await check(`${id} with the light nature: the wood, the verge's plants and the land change, nothing else; no program more`, () => {
                const line = LIGHT_NATURE[slug];
                const natured = buildConfiguration(config, { line, files: lightFiles(JSON.parse(read(`public/game-textures/real/${line.pack}/light.json`)), null) });
                assertLightNature(drawablesOf(natured), drawables, id);
                natured.userData.dispose();
            });
        }
        if (config.label === 'phone-R') {
            base = { id, drawables };
        }
        group.userData.dispose?.();
    }

    await check('a merge that joins no other object links the same program on every circuit, visuals v2 off and on', () => {
        for (const [name, programs] of shared) {
            for (const program of programs) {
                assert.deepEqual(program, programs[0], name);
            }
        }
        assert.ok(only || shared.size === Object.values(MERGES).filter(({ joins, joinsCar }) => !joins && !joinsCar).length, 'every such merge is on some circuit');
    });

    console.log(`\n${'Phone programs on the CPU'.padEnd(26)}v2 off    v2 on`);
    for (const [slug, cells] of rows) {
        console.log(`${slug.padEnd(26)}${cells.map((cell) => cell.padEnd(10)).join('')}`);
    }
    console.log(`\nPhone variants: ${checks} checks passed.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await main();
}
