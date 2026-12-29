import * as THREE from 'three';

import { WEAR } from './carWear.js';
import { applyPatch, hasPatch, removePatch } from './materialPatch.js';

/**
 * The player's wear on screen (living cockpit WEAR, car spec CL F5/F6):
 * two material patches through materialPatch.js.
 *
 * - `marbles` on the player's paint: rubber specks, a film and nose dust in
 *   a zone relative to the front hub (descriptors, lead decision L3). It is
 *   a PREFIX of <lights_physical_fragment>, so it runs after the dirt patch
 *   (carEffects hooks <metalnessmap_fragment>, earlier in the shader), after
 *   every albedo/roughness chunk (ultra plan M14: … → dirt → marbles → …).
 *   A later applyPatch on a chunk runs before an earlier one's code, so a
 *   second hook on <metalnessmap_fragment> would have landed before dirt.
 *   The clearcoat multiply goes right after the include (a scale, so it
 *   composes with the other patches' clearcoat factors). MARBLES_LOW (phones)
 *   keeps the film and the dust, no specks.
 * - `tyre-wear` on `rig.descriptors.tyreMaterials.front`: pickup blobs,
 *   graining ridges and dirt on the tread (and dirt on the lower sidewall),
 *   masked by radius from the descriptor's radius / rimRadius / tread, with
 *   its own wheel-local position varying (it does not depend on carModel's
 *   wheel-finish). Also a prefix of <lights_physical_fragment>: carModel's
 *   wheel-finish assigns roughnessFactor in <roughnessmap_fragment>, which
 *   would overwrite anything hooked there later. Both fronts share one
 *   material (in r180 `uniformsNeedUpdate` only works on ShaderMaterial), so
 *   it shows the larger of the two wheels' values. Every pattern has a whole
 *   number of cells per turn (uTyreCounts), so it closes on itself with no
 *   seam where atan wraps; the detail fades to the band average with the
 *   spin blur and with how far the tread moves in one rendered frame
 *   (uTyreDetail, from car.js's visible spin and low-passed frame time), so
 *   it never boils between frames. TYRE_WEAR_LOW (phones) keeps the band
 *   tones only.
 *
 * Player rig only, never the procedural car (its parts have local frames):
 * createWearPatches returns null patches there. Uniforms are written only
 * when a value moves by more than UNIFORM_EPSILON. No GPU resources of its
 * own (the nose dust reads the dirt patch's noise texture); dispose removes
 * the patches.
 */

export const MARBLES_PATCH = 'marbles';
export const TYRE_WEAR_PATCH = 'tyre-wear';

/** The dirt patch's name (carEffects.js installDirtPatch). */
const DIRT_PATCH = 'dirt';

/** A uniform is rewritten only when its value moves by more than this. */
export const UNIFORM_EPSILON = 0.002;

/** CL F5 (object space, the rig body frame: +Z forward, +Y up). */
export const MARBLES = Object.freeze({
    /** Zone along z, relative to the front hub z: ramps in from [0] to [1], the leading edge weighs in from [2] to [3]. */
    zoneFromHub: Object.freeze([-0.8, -0.45, -0.2, 0.7]),
    /**
     * Only above about 0.12 m (the front wing's top counts), faded in from
     * [0] to [1] m: no crisp line on the parts that cross it.
     */
    minY: Object.freeze([0.1, 0.14]),
    /** Speck cells (m) in the stretched space p′ = (x, y, z / stretch). */
    cell: 0.007,
    stretch: 2.5,
    /** Speck centres stay this far inside their cell (m): no neighbour lookups. */
    inset: 0.0022,
    radius: Object.freeze([0.0009, 0.0022]),
    probability: 0.55,
    colour: 0.018,
    roughness: 0.62,
    clearcoat: 0.2,
    /** The speck coverage of one fully likely cell, for the far-away average. */
    coverage: 0.055,
    film: Object.freeze({ amount: 0.8, roughness: 0.18, clearcoat: 0.45, albedo: 0.12 }),
    dust: Object.freeze([0.36, 0.3, 0.22]),
    dustRoughness: 0.9,
    dustClearcoat: 0.7,
});

/** CL F6 (wheel-local metres: x across the tyre, yz the wheel plane). */
export const TYRE_WEAR = Object.freeze({
    treadFrom: 0.91,
    treadTo: 0.98,
    /** Pickup blobs: cells of `around` m × a sixth of the tread width; radius range (m). */
    around: 0.022,
    blobRadius: Object.freeze([0.005, 0.011]),
    pickupColour: Object.freeze([0.055, 0.05, 0.045]),
    pickupRoughness: 0.95,
    /** Graining ridges across the tread, one every `ridge` m around, on the central `grainWidth` of the tread. */
    ridge: 0.0045,
    grainWidth: 0.65,
    grainRoughness: 0.9,
    /** Torn rubber is lighter and matte: the ridges' colour. */
    grainColour: Object.freeze([0.05, 0.048, 0.046]),
    dirtColour: Object.freeze([0.2, 0.16, 0.11]),
    dirtRoughness: 1,
    /** Share of the lower sidewall the dirt covers. */
    sidewallDirt: 0.7,
    /** The dirt noise's two octaves: cell sizes (m) and weights. */
    dirtCell: Object.freeze([0.0303, 0.0112]),
    dirtWeight: Object.freeze([0.65, 0.35]),
    /**
     * A pattern's detail fades out while the tread moves from motionFrom to
     * motionTo of its cell in one rendered frame (a pattern finer than a
     * frame's travel only flickers).
     */
    motionFrom: 0.3,
    motionTo: 1,
});

/**
 * car.js's visible wheel spin (updateCarRig): the true ω is slowed toward
 * blurSpin rad/s as the blur disc takes over, over
 * smoothstep(spinSlowFrom, spinSlowTo, blur). The drift test
 * (car-wear-selftest) reads them back out of car.js's source.
 */
export const VISIBLE_SPIN = Object.freeze({ blurSpin: 8, spinSlowFrom: 0.35, spinSlowTo: 0.65 });

const TWO_PI = Math.PI * 2;

/**
 * Whole cells per turn for a tyre of this radius: pickup cells, graining
 * ridges and the dirt noise's two octaves (each about its nominal size).
 *
 * @param {number} radius
 * @returns {[number, number, number, number]}
 */
export function tyreCounts(radius) {
    const circumference = TWO_PI * radius;
    const count = (cell) => Math.max(1, Math.round(circumference / cell));
    return [count(TYRE_WEAR.around), count(TYRE_WEAR.ridge), count(TYRE_WEAR.dirtCell[0]), count(TYRE_WEAR.dirtCell[1])];
}

const f = (value) => {
    const text = String(value);
    return text.includes('.') || text.includes('e') ? text : `${text}.0`;
};

const MARBLES_HEAD = /* glsl */ `
varying vec3 vMarblePos;
varying vec3 vMarbleNormal;
// x marbles (1 − e^−E), y nose dust
uniform vec4 uMarbles;
// object z: the zone ramps in from x to y, its leading edge weighs in from z to w
uniform vec4 uMarbleZone;
#ifndef MARBLES_LOW
vec4 marbleHash(vec3 p) {
    vec4 p4 = fract(vec4(p.xyzx) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
    p4 += dot(p4, p4.wzxy + 33.33);
    return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}
#endif
`;

const MARBLES_PREFIX = /* glsl */ `
// marbles:begin
float marbleFilm = 0.0;
float marbleSpeck = 0.0;
float marbleDust = 0.0;
// A uniform branch: a clean car pays one compare. Marbles build up with
// speed, so after the first second every paint fragment enters it; out of
// the zone a fragment pays the zone maths and one fwidth.
if (uMarbles.x + uMarbles.y > 0.0) {
    float marbleNoise = 0.6;
    #ifdef MARBLES_DIRT_TEX
        // Only the nose dust reads the dirt noise: a uniform condition, so
        // the fetch stays in uniform control flow, and a car that has not
        // been off the road skips it.
        if (uMarbles.y > 0.0) {
            marbleNoise = texture2D(tDirt, vDirtPos.xz * 1.5).r;
        }
    #endif
    #ifndef MARBLES_LOW
        // Derivatives in uniform control flow, before the per-pixel zone
        // test: of the object position (the speck space scales it per axis).
        vec3 marbleFwP = fwidth(vMarblePos);
    #endif
    float marbleZone = smoothstep(uMarbleZone.x, uMarbleZone.y, vMarblePos.z)
        * (0.55 + 0.45 * smoothstep(uMarbleZone.z, uMarbleZone.w, vMarblePos.z))
        * smoothstep(${f(MARBLES.minY[0])}, ${f(MARBLES.minY[1])}, vMarblePos.y);
    if (marbleZone > 0.0) {
        vec3 marbleN = normalize(vMarbleNormal);
        float marbleFacing = min(0.6 * max(marbleN.y, 0.0) + max(marbleN.z, 0.0), 1.0);
        marbleFilm = uMarbles.x * marbleZone * ${f(MARBLES.film.amount)};
        #ifndef MARBLES_LOW
            vec3 marbleQ = vec3(vMarblePos.xy, vMarblePos.z * ${f(1 / MARBLES.stretch)}) * ${f(1 / MARBLES.cell)};
            float marbleFw = max(max(marbleFwP.x, marbleFwP.y), marbleFwP.z * ${f(1 / MARBLES.stretch)}) * ${f(1 / MARBLES.cell)};
            float marbleChance = uMarbles.x * marbleZone * marbleFacing * ${f(MARBLES.probability)};
            vec3 marbleCell = floor(marbleQ);
            vec4 marbleH = marbleHash(marbleCell);
            float marbleInset = ${f(MARBLES.inset / MARBLES.cell)};
            vec3 marbleCentre = marbleInset + (1.0 - 2.0 * marbleInset) * marbleH.xyz;
            float marbleRadius = mix(${f(MARBLES.radius[0] / MARBLES.cell)}, ${f(MARBLES.radius[1] / MARBLES.cell)}, fract(marbleH.w * 7.13));
            float marbleAa = max(marbleFw, 1e-4);
            float marbleHit = step(fract(marbleH.w * 31.7 + marbleH.x * 3.3), marbleChance)
                * (1.0 - smoothstep(marbleRadius - marbleAa, marbleRadius + marbleAa, length(marbleQ - marbleCell - marbleCentre)));
            // Far away a cell shrinks under a pixel: fade to the average (as the wheel scuff does).
            marbleSpeck = mix(marbleHit, marbleChance * ${f(MARBLES.coverage)}, smoothstep(0.25, 0.5, marbleFw));
        #endif
        marbleDust = uMarbles.y * marbleZone * (0.4 + 0.6 * marbleFacing) * smoothstep(0.2, 0.8, marbleNoise + 0.3 * uMarbles.y);
    }
    diffuseColor.rgb *= 1.0 - ${f(MARBLES.film.albedo)} * marbleFilm;
    roughnessFactor += ${f(MARBLES.film.roughness)} * marbleFilm;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${f(MARBLES.colour)}), marbleSpeck);
    roughnessFactor = mix(roughnessFactor, ${f(MARBLES.roughness)}, marbleSpeck);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${MARBLES.dust.map(f).join(', ')}), marbleDust);
    roughnessFactor = mix(roughnessFactor, ${f(MARBLES.dustRoughness)}, marbleDust);
}
// marbles:end
`;

const MARBLES_SUFFIX = /* glsl */ `
#ifdef USE_CLEARCOAT
    // marbles: a scale, composing with the other patches' clearcoat factors.
    material.clearcoat *= (1.0 - ${f(MARBLES.film.clearcoat)} * marbleFilm) * (1.0 - ${f(1 - MARBLES.clearcoat)} * marbleSpeck) * (1.0 - ${f(MARBLES.dustClearcoat)} * marbleDust);
#endif
`;

const TYRE_HEAD = /* glsl */ `
varying vec3 vTyreLocal;
// x pickup, y grain, z dirt (the larger front)
uniform vec4 uTyreWear;
// x radius, y rim radius, z tread half-width (m)
uniform vec4 uTyreGeom;
// Each pattern's detail weight (spin blur and frame motion folded in): x pickup, y grain ridges, z dirt noise
uniform vec4 uTyreDetail;
// Whole cells per turn: x pickup, y ridges, z and w the dirt noise's octaves
uniform vec4 uTyreCounts;
#ifndef TYRE_WEAR_LOW
float tyreHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
vec3 tyreHash3(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.xxy + p3.yzz) * p3.zyx);
}
// Value noise with count cells per turn along x, wrapped: the last cell blends into cell 0.
float tyreValueNoise(vec2 p, float count, float seed) {
    vec2 cell = floor(p);
    vec2 t = p - cell;
    t = t * t * (3.0 - 2.0 * t);
    float x0 = mod(cell.x, count);
    float x1 = mod(cell.x + 1.0, count);
    float a = tyreHash(vec2(x0, cell.y) + seed);
    float b = tyreHash(vec2(x1, cell.y) + seed);
    float c = tyreHash(vec2(x0, cell.y + 1.0) + seed);
    float d = tyreHash(vec2(x1, cell.y + 1.0) + seed);
    return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
#endif
`;

const TYRE_PREFIX = /* glsl */ `
// tyre-wear:begin
if (uTyreWear.x + uTyreWear.y + uTyreWear.z > 0.0) {
    // A uniform branch: a clean tyre pays one compare.
    float tyreR = length(vTyreLocal.yz);
    float tyreRadial = tyreR / uTyreGeom.x;
    float tyreAcross = abs(vTyreLocal.x) / max(uTyreGeom.z, 1e-3);
    float tyreTread = smoothstep(${f(TYRE_WEAR.treadFrom)}, ${f(TYRE_WEAR.treadTo)}, tyreRadial) * (1.0 - smoothstep(1.0, 1.12, tyreAcross));
    float tyreSide = smoothstep(uTyreGeom.y / uTyreGeom.x + 0.04, 0.9, tyreRadial) * (1.0 - tyreTread);
    #ifndef TYRE_WEAR_LOW
        // Around the tyre in turns, 0..1. Every pattern has a whole number
        // of cells per turn, so the wrap at ±π is a cell border, not a seam.
        float tyreTurn = atan(vTyreLocal.z, vTyreLocal.y) * ${f(1 / TWO_PI)} + 0.5;
        float tyreFoot = length(fwidth(vTyreLocal.yz)) + fwidth(vTyreLocal.x);
        // Detail fades with distance to the band average (uTyreDetail carries the spin blur and the frame's motion).
        float tyreNear = 1.0 - smoothstep(0.002, 0.005, tyreFoot);
        // Pickup: blobs in cells of about ${TYRE_WEAR.around * 1000} mm around × a sixth of the tread.
        vec2 tyreCellSize = vec2(${f(TWO_PI)} * uTyreGeom.x / uTyreCounts.x, uTyreGeom.z / 3.0);
        vec2 tyreP = vec2(tyreTurn * uTyreCounts.x, (vTyreLocal.x + uTyreGeom.z) / tyreCellSize.y);
        vec2 tyreCell = floor(tyreP);
        vec2 tyreKey = vec2(mod(tyreCell.x, uTyreCounts.x), tyreCell.y);
        vec3 tyreH = tyreHash3(tyreKey);
        float tyreBlobR = mix(${f(TYRE_WEAR.blobRadius[0])}, ${f(TYRE_WEAR.blobRadius[1])}, tyreH.z);
        vec2 tyreCentre = (0.5 + (tyreH.xy - 0.5) * max(1.0 - 2.0 * tyreBlobR / tyreCellSize, 0.0)) * tyreCellSize;
        float tyreBlob = step(tyreHash(tyreKey + 7.13), uTyreWear.x)
            * (1.0 - smoothstep(tyreBlobR - tyreFoot, tyreBlobR + tyreFoot, length((tyreP - tyreCell) * tyreCellSize - tyreCentre)));
        float tyrePickup = mix(uTyreWear.x * 0.18, tyreBlob, uTyreDetail.x * tyreNear) * tyreTread;
        // Grain: ridges across the tread (central share; both fronts share the material, so no side).
        float tyreRidge = smoothstep(0.55, 0.9, 0.5 + 0.5 * sin(tyreTurn * uTyreCounts.y * ${f(TWO_PI)}))
            * (1.0 - smoothstep(${f(TYRE_WEAR.grainWidth - 0.05)}, ${f(TYRE_WEAR.grainWidth + 0.05)}, tyreAcross));
        float tyreGrain = uTyreWear.y * tyreTread * mix(0.3, tyreRidge, uTyreDetail.y * tyreNear);
        // Dirt: two octaves of value noise (about 30 mm and 11 mm cells), soft, so no cell edges show.
        float tyreNoise = ${f(TYRE_WEAR.dirtWeight[0])} * tyreValueNoise(vec2(tyreTurn * uTyreCounts.z, vTyreLocal.x * ${f(1 / TYRE_WEAR.dirtCell[0])}), uTyreCounts.z, 0.0)
            + ${f(TYRE_WEAR.dirtWeight[1])} * tyreValueNoise(vec2(tyreTurn * uTyreCounts.w, vTyreLocal.x * ${f(1 / TYRE_WEAR.dirtCell[1])}), uTyreCounts.w, 17.0);
        float tyreDirt = uTyreWear.z * (tyreTread + ${f(TYRE_WEAR.sidewallDirt)} * tyreSide) * mix(0.6, 0.3 + 0.7 * tyreNoise, uTyreDetail.z * tyreNear);
    #else
        // Phones: the band tones only.
        float tyrePickup = uTyreWear.x * 0.18 * tyreTread;
        float tyreGrain = uTyreWear.y * 0.3 * tyreTread;
        float tyreDirt = uTyreWear.z * 0.6 * (tyreTread + ${f(TYRE_WEAR.sidewallDirt)} * tyreSide);
    #endif
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${TYRE_WEAR.pickupColour.map(f).join(', ')}), tyrePickup);
    roughnessFactor = mix(roughnessFactor, ${f(TYRE_WEAR.pickupRoughness)}, tyrePickup);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${TYRE_WEAR.grainColour.map(f).join(', ')}), tyreGrain);
    roughnessFactor = mix(roughnessFactor, ${f(TYRE_WEAR.grainRoughness)}, tyreGrain);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${TYRE_WEAR.dirtColour.map(f).join(', ')}), tyreDirt);
    roughnessFactor = mix(roughnessFactor, ${f(TYRE_WEAR.dirtRoughness)}, tyreDirt);
}
// tyre-wear:end
`;

/**
 * The marbles patch on one paint material.
 *
 * @param {THREE.Material} material  The player's paint (after the dirt patch)
 * @param {{lowPower?: boolean, frontHubZ: number, uniforms?: object|null}} options
 *   uniforms — another paint material's marbles uniforms, to share them
 * @returns {{uMarbles: {value: THREE.Vector4}, uMarbleZone: {value: THREE.Vector4}}}
 */
export function applyMarblesPatch(material, { lowPower = false, frontHubZ, uniforms = null }) {
    const zone = MARBLES.zoneFromHub;
    uniforms ??= {
        uMarbles: { value: new THREE.Vector4(0, 0, 0, 0) },
        uMarbleZone: { value: new THREE.Vector4(frontHubZ + zone[0], frontHubZ + zone[1], frontHubZ + zone[2], frontHubZ + zone[3]) },
    };
    const defines = {};
    if (lowPower) {
        defines.MARBLES_LOW = '';
    }
    if (hasPatch(material, DIRT_PATCH)) {
        defines.MARBLES_DIRT_TEX = '';
    }
    applyPatch(material, {
        name: MARBLES_PATCH,
        uniforms,
        defines,
        vertexHead: 'varying vec3 vMarblePos;\nvarying vec3 vMarbleNormal;',
        // The rest pose (car wave 5): the specks stay on the steered uprights and the aero flaps
        // instead of sliding through the pattern while they turn; the normal only feeds marbleFacing.
        vertexMain: 'vMarblePos = position;\nvMarbleNormal = normal;',
        fragmentHead: MARBLES_HEAD,
        replace: [['lights_physical_fragment', `${MARBLES_PREFIX}\n#include <lights_physical_fragment>\n${MARBLES_SUFFIX}`]],
    });

    return uniforms;
}

/**
 * The tyre-wear patch on the front tyres' material.
 *
 * @param {THREE.Material} material  descriptors.tyreMaterials.front
 * @param {{lowPower?: boolean, wheel: {radius: number, rimRadius: number, tread: number}}} options
 * @returns {{uTyreWear: {value: THREE.Vector4}, uTyreGeom: {value: THREE.Vector4}, uTyreDetail: {value: THREE.Vector4}, uTyreCounts: {value: THREE.Vector4}}}
 */
export function applyTyreWearPatch(material, { lowPower = false, wheel }) {
    const uniforms = {
        uTyreWear: { value: new THREE.Vector4(0, 0, 0, 0) },
        uTyreGeom: { value: new THREE.Vector4(wheel.radius, wheel.rimRadius, wheel.tread / 2, 0) },
        uTyreDetail: { value: new THREE.Vector4(0, 0, 0, 0) },
        uTyreCounts: { value: new THREE.Vector4(...tyreCounts(wheel.radius)) },
    };
    applyPatch(material, {
        name: TYRE_WEAR_PATCH,
        uniforms,
        defines: lowPower ? { TYRE_WEAR_LOW: '' } : {},
        vertexHead: 'varying vec3 vTyreLocal;',
        vertexMain: 'vTyreLocal = position;',
        fragmentHead: TYRE_HEAD,
        replace: [['lights_physical_fragment', `${TYRE_PREFIX}\n#include <lights_physical_fragment>`]],
    });

    return uniforms;
}

/**
 * @typedef {object} WearPatches
 * @property {object|null} marbles  The marbles uniforms, null when not installed
 * @property {object|null} tyre  The tyre-wear uniforms, null when not installed
 * @property {Float64Array} written  The values last written: marbles, dust, pickup, grain, dirt, and the pickup, ridge and dirt detail weights
 * @property {(wear: Float64Array) => void} update
 * @property {() => void} reset
 * @property {() => void} dispose
 */

/**
 * Installs both patches on the player's rig (after carEffects' dirt patch)
 * and returns their writer. The procedural car, a rig without a GLB model
 * or without descriptors gets none: every method is then a no-op.
 *
 * @param {import('./car.js').CarRig} rig
 * @param {{lowPower?: boolean}} [options]
 * @returns {WearPatches}
 */
export function createWearPatches(rig, { lowPower = false } = {}) {
    const descriptors = rig?.descriptors ?? null;
    const eligible = descriptors !== null && descriptors.source !== 'procedural' && rig.model !== null && rig.model !== undefined;
    const paints = eligible ? rig.paintMaterials ?? [] : [];
    const wheels = eligible ? descriptors.wheels : null;
    const tyreMaterial = eligible ? descriptors.tyreMaterials?.front ?? null : null;

    let marbles = null;
    for (const material of paints) {
        // One uniform set shared by every paint material of the rig.
        marbles = applyMarblesPatch(material, { lowPower, frontHubZ: (wheels.fl.hub[2] + wheels.fr.hub[2]) / 2, uniforms: marbles });
    }

    let tyre = null;
    // The patterns' cell lengths along the tread (m): pickup, ridge, fine dirt, for the frame-motion fade.
    const cells = new Float64Array(3);
    let tyreRadius = 0.33;
    if (tyreMaterial !== null) {
        const fl = wheels.fl;
        const fr = wheels.fr;
        const wheel = fl.radius >= fr.radius ? fl : fr;
        tyre = applyTyreWearPatch(tyreMaterial, { lowPower, wheel });
        tyreRadius = wheel.radius;
        const counts = tyre.uTyreCounts.value;
        cells[0] = (TWO_PI * tyreRadius) / counts.x;
        cells[1] = (TWO_PI * tyreRadius) / counts.y;
        cells[2] = (TWO_PI * tyreRadius) / counts.w;
    }

    const written = new Float64Array(8);
    const frontWheels = eligible ? rig.wheels.filter((wheel) => wheel.axle === 'front' && !wheel.far) : [];
    const dyn = rig?._dyn ?? null;

    return {
        marbles,
        tyre,
        written,

        /**
         * Writes this frame's wear (carWear) into the uniforms, each only
         * when it moved by more than UNIFORM_EPSILON (or reached 0).
         *
         * @param {Float64Array} wear
         */
        update(wear) {
            if (marbles !== null) {
                const value = marbles.uMarbles.value;
                if (moved(written, 0, wear[WEAR.MARBLES])) {
                    value.x = written[0];
                }
                if (moved(written, 1, wear[WEAR.NOSE_DUST])) {
                    value.y = written[1];
                }
            }
            if (tyre !== null) {
                const value = tyre.uTyreWear.value;
                if (moved(written, 2, larger(wear[WEAR.PICKUP], wear[WEAR.PICKUP + 1]))) {
                    value.x = written[2];
                }
                if (moved(written, 3, larger(wear[WEAR.GRAIN], wear[WEAR.GRAIN + 1]))) {
                    value.y = written[3];
                }
                if (moved(written, 4, larger(wear[WEAR.DIRT], wear[WEAR.DIRT + 1]))) {
                    value.z = written[4];
                }
                let blur = 0;
                for (let i = 0; i < frontWheels.length; i++) {
                    const wheelBlur = frontWheels[i].blur;
                    if (wheelBlur > blur) {
                        blur = wheelBlur;
                    }
                }
                // The tread's travel in one rendered frame: car.js's visible
                // spin (ω slowed toward 8 rad/s under the blur disc) × its
                // low-passed frame time × the radius.
                const omegaSigned = dyn !== null ? dyn.axleOmega[0] : 0;
                const omega = omegaSigned < 0 ? -omegaSigned : omegaSigned;
                const visible = omega + (VISIBLE_SPIN.blurSpin - omega) * smoothstep(VISIBLE_SPIN.spinSlowFrom, VISIBLE_SPIN.spinSlowTo, blur);
                const travel = visible * (dyn !== null ? dyn.frameDt : 1 / 60) * tyreRadius;
                const sharp = 1 - blur;
                const detail = tyre.uTyreDetail.value;
                if (moved(written, 5, sharp * (1 - smoothstep(TYRE_WEAR.motionFrom, TYRE_WEAR.motionTo, travel / cells[0])))) {
                    detail.x = written[5];
                }
                if (moved(written, 6, sharp * (1 - smoothstep(TYRE_WEAR.motionFrom, TYRE_WEAR.motionTo, travel / cells[1])))) {
                    detail.y = written[6];
                }
                if (moved(written, 7, sharp * (1 - smoothstep(TYRE_WEAR.motionFrom, TYRE_WEAR.motionTo, travel / cells[2])))) {
                    detail.z = written[7];
                }
            }
        },

        /** Clean paint and tyres at once. */
        reset() {
            written.fill(0);
            if (marbles !== null) {
                marbles.uMarbles.value.set(0, 0, 0, 0);
            }
            if (tyre !== null) {
                tyre.uTyreWear.value.set(0, 0, 0, 0);
                tyre.uTyreDetail.value.set(0, 0, 0, 0);
            }
        },

        /** Removes both patches (the rig may outlive the race's wear). */
        dispose() {
            for (const material of paints) {
                removePatch(material, MARBLES_PATCH);
            }
            if (tyreMaterial !== null) {
                removePatch(tyreMaterial, TYRE_WEAR_PATCH);
            }
            marbles = null;
            tyre = null;
        },
    };
}

/**
 * Stores `value` in `written[slot]` when it moved by more than
 * UNIFORM_EPSILON, or reached exactly 0 from something else.
 *
 * @returns {boolean} Whether the uniform must be written
 */
function moved(written, slot, value) {
    const last = written[slot];
    const delta = value - last;
    if (delta > UNIFORM_EPSILON || delta < -UNIFORM_EPSILON || (value === 0 && last !== 0)) {
        written[slot] = value;
        return true;
    }
    return false;
}

function larger(a, b) {
    return a > b ? a : b;
}

function smoothstep(e0, e1, x) {
    let t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
}
