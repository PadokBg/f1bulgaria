/**
 * The „Падок P26" finish (car wave 4, LOADER; P26 spec 3.4, errata E8, E15,
 * E21, E31) on the shipped template, without a GPU:
 *
 * - the slot finish table the paint compiles in is regions.finish_slot, the
 *   satin and metal finishes are finish_flag's, the tyre zones tyre_finish's;
 * - a JS mirror of the paint shader's decode (part 8 first, then flag 2, then
 *   the region slot, flag 4 × satinMul; read from the material's uniforms)
 *   gives, for every vertex of every LOD body and tyre and every shipped
 *   palette, exactly the colour tier R bakes (rescueGeometry ÷ AO);
 * - the LOD1 lenses and the LOD0 `lights` mesh take lights.<kind>.colour by
 *   light id (rain / endplates #FF1A1A, mirror lights amber #FFA829), both
 *   through the paint's part-8 decode since car wave 5 (W5-4: the LOD0
 *   lights geometry is rewritten to part 8 / light id in A);
 * - the mirror glass (W5-6 A): metal, near-sharp, env-mapped, the livery's
 *   glass hue at linear luminance 0.42 with 35 % of the hue left;
 * - the corner patch carries the active aero (W5-1): uAero and the flap
 *   constants from extras.padok.aero, applied after the corners;
 * - a palette swap writes uniforms only (same program);
 * - region 8 (the halo, E40): 9 slots, no satin while its lacquer is off
 *   (D11; paint-finish-selftest covers the switch and the P7 film);
 * - the wet film (paint-wet: matte to 0.15, albedo × 0.85, coat 0.08 / 0.12;
 *   tyres: rubber × 0.9 / × 0.7, compound → intermediates) and its order
 *   after the finish; the dirt (stand-in with carEffects' hooks), marbles and
 *   car-light patches keep their chunks and order (… → dirt → marbles →
 *   lights → car-light → AO);
 * - phones: no clear coat, fixed-width SDF edges, no derivatives.
 *
 *   node scripts/game/car-finish-selftest.mjs
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCarLightUniforms, installCarLightPatch } from '../../resources/js/game/carLightPatch.js';
import {
    CORNER_PATCH,
    PAINT_PATCH,
    PAINT_WET_PATCH,
    TYRE_COMPOUNDS,
    TYRE_PATCH,
    applyCornerPatch,
    carMaterialState,
    createCarMaterials,
    rescueGeometry,
    setCarPalette,
    setCarWet,
    setTyreCompound,
} from '../../resources/js/game/carModel.js';
import { aeroFlaps } from '../../resources/js/game/carAero.js';
import { MIRROR } from '../../resources/js/game/carPaint.js';
import { applyMarblesPatch } from '../../resources/js/game/carWearPatches.js';
import { applyPatch } from '../../resources/js/game/materialPatch.js';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/**
 * A material's shader as WebGLRenderer compiles it: its onBeforeCompile over
 * THREE.ShaderLib text, includes resolved (WebGLProgram.resolveIncludes).
 *
 * @param {THREE.Material} material
 * @param {'physical'|'standard'} lib
 * @returns {{vertex: string, fragment: string}}
 */
function patched(material, lib = 'physical') {
    const source = THREE.ShaderLib[lib];
    const parameters = { uniforms: THREE.UniformsUtils.clone(source.uniforms), vertexShader: source.vertexShader, fragmentShader: source.fragmentShader, defines: {} };
    material.onBeforeCompile(parameters, null);
    const resolve = (text) => text.replace(/^[ \t]*#include +<([\w\d./]+)>/gm, (_match, name) => {
        assert.ok(THREE.ShaderChunk[name] !== undefined, `Unknown #include <${name}>`);
        return resolve(THREE.ShaderChunk[name]);
    });
    return { vertex: resolve(parameters.vertexShader), fragment: resolve(parameters.fragmentShader) };
}

const template = await loadShippedCarTemplate();
const padok = template.padok;
const regions = padok.regions;
const PALETTES = [regions.padok ?? 'padok', ...regions.rivals];
const linear = (hex) => new THREE.Color(hex);
const near = (a, b, label, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

const desktop = createCarMaterials(template, { paletteKey: 'padok', marks: true, numberTexture: template.atlas });
const phone = createCarMaterials(template, { paletteKey: 'padok', lowPower: true, marks: true, numberTexture: template.atlas });
const paint = desktop.paint;
const paintState = carMaterialState(paint);
const desktopShader = patched(paint);

check('every car material is FrontSide (P26 spec 3.4: doubleSided false; the back-face workarounds are gone)', () => {
    for (const material of [...desktop.all, ...phone.all]) {
        assert.equal(material.side, THREE.FrontSide, material.name);
    }
    assert.deepEqual(paint.userData.patches.map((patch) => patch.name), [PAINT_WET_PATCH, PAINT_PATCH]);
    assert.deepEqual(desktop.tyreFront.userData.patches.map((patch) => patch.name), [TYRE_PATCH]);
    for (const material of [desktop.trim, desktop.glass]) {
        assert.equal(material.userData.patches, undefined, `${material.name} is stock (W4-4)`);
    }
    assert.equal(desktop.lights, undefined, 'no lights material: the LOD0 lenses are paint (W5-4)');
    assert.deepEqual(desktop.all.map((material) => material.name), ['car-paint', 'car-wheel', 'car-wheel', 'car-trim', 'car-glass']);
});

/**
 * The vec4 rows of a `const vec4 NAME[n] = vec4[n](…)` table in GLSL.
 *
 * @param {string} glsl
 * @param {string} name
 * @param {number} [size]  9 region slots (ids 0..8: the halo's since E40), 8 tyre zones
 * @returns {number[][]}
 */
function glslTable(glsl, name, size = 9) {
    const match = new RegExp(`const vec4 ${name}\\[${size}\\] = vec4\\[${size}\\]\\((.*?)\\);`).exec(glsl);
    assert.ok(match, `${name} is in the shader`);
    return [...match[1].matchAll(/vec4\(([^)]*)\)/g)].map((row) => row[1].split(',').map(Number));
}

check('the slot finish table is regions.finish_slot by region id (crown coat 0.8 at 0.2, E8; carbon satin 0.52 / 0.25 at 0.35)', () => {
    const rows = glslTable(desktopShader.fragment, 'PADOK_FINISH');
    for (const [slot, id] of Object.entries(regions.ids)) {
        const finish = regions.finish_slot[slot];
        assert.deepEqual(rows[id], [finish.rough, finish.clearcoat ?? 0, finish.cc_rough ?? 0.1, finish.metalness ?? 0], slot);
    }
    assert.deepEqual(rows[regions.ids.crown], [0.25, 0.8, 0.2, 0]);
});

check('flag 4 is the satin deck (0.55, coat 0.2 at 0.35, albedo × satinMul); flag 2 the metal zone (metalness 1, rough 0.35)', () => {
    const satin = regions.finish_flag.satin;
    assert.ok(desktopShader.fragment.includes(`padokFinish.xyz = vec3(${satin.rough}, ${satin.clearcoat}, ${satin.cc_rough});`));
    assert.ok(desktopShader.fragment.includes('padokAlbedo *= uSatinMul;'));
    assert.equal(paintState.uniforms.uSatinMul.value, regions.liveries.padok.satinMul);
    assert.ok(desktopShader.fragment.includes(`padokFinish = vec4(${regions.finish_flag.metal.rough}, 0.0, 0.1, 1.0);`));
});

check('tyre zones finish as tyre_finish (rim satin metal, cover / ring / nut coats); the compound band is uCompound', () => {
    const rows = glslTable(patched(desktop.tyreFront).fragment, 'PADOK_TYRE_FINISH', 8);
    for (const [zone, id] of Object.entries(regions.tyre_zone_ids)) {
        const finish = regions.tyre_finish[zone];
        assert.deepEqual(rows[id], [finish.rough, finish.clearcoat ?? 0, finish.cc_rough ?? 0.1, finish.metalness ?? 0], zone);
    }
    assert.equal(rows[regions.tyre_zone_ids.rim][3], 1);
});

/**
 * The paint shader's decode in JS, from the material's uniforms: the visible
 * base colour (a lens's emission for part 8) before lighting, without ink.
 *
 * @param {object} uniforms  The padok-paint uniforms
 * @param {number} g
 * @param {number} b
 * @param {number} a
 * @returns {number[]}
 */
function mirrorPaint(uniforms, g, b, a) {
    const flag = Math.floor(g * 4 + 0.5);
    const part = Math.floor(b * 8 + 0.5);
    const id = Math.floor(a * 8 + 0.5);
    const at = (array, k, size) => {
        const i = Math.min(Math.max(k, 0), size - 1) * 3;
        return [array[i], array[i + 1], array[i + 2]];
    };
    if (part > padok.lights.lod1.partId - 0.5) {
        return at(uniforms.uLightColour.value, id, 6);
    }
    if (Math.abs(flag - padok.finishFlags.metal) < 0.5) {
        return at(uniforms.uMetal.value, id, 3);
    }
    const colour = at(uniforms.uSlot.value, id, 9);
    // Region 8 (the halo, E40) takes no satin while its lacquer is off (D11), as tier R never does.
    const haloWas = id === 8 && uniforms.uHaloLacquer.value < 0.5;
    return Math.abs(flag - padok.finishFlags.satin) < 0.5 && !haloWas ? colour.map((c) => c * uniforms.uSatinMul.value) : colour;
}

/**
 * @param {object} uniforms  The padok-tyre uniforms
 * @param {number} a
 * @returns {number[]}
 */
function mirrorTyre(uniforms, a) {
    const zone = Math.min(Math.max(Math.floor(a * 8 + 0.5), 0), 7);
    if (zone === regions.tyre_zone_ids.compound) {
        return [uniforms.uCompound.value.r, uniforms.uCompound.value.g, uniforms.uCompound.value.b];
    }
    return [uniforms.uZone.value[zone * 3], uniforms.uZone.value[zone * 3 + 1], uniforms.uZone.value[zone * 3 + 2]];
}

/**
 * Compares the shader mirror with tier R's colours on every vertex.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {string} key
 * @param {(g: number, b: number, a: number) => number[]} mirror
 * @returns {number} vertices compared
 */
function compareWithRescue(geometry, key, mirror) {
    const rescue = rescueGeometry(template, geometry, key);
    const colours = rescue.getAttribute('color').array;
    const data = geometry.getAttribute('aPadok');
    for (let v = 0; v < data.count; v++) {
        const ao = data.getComponent(v, 0);
        const expected = mirror(data.getComponent(v, 1), data.getComponent(v, 2), data.getComponent(v, 3));
        for (let c = 0; c < 3; c++) {
            near(colours[v * 3 + c], expected[c] * ao, `${geometry.userData.padokNode} ${key} vertex ${v}`, 1e-6);
        }
    }
    return data.count;
}

check(`the shader's decode (JS mirror on the uniforms) is tier R's colour on every body vertex, LOD0–2, for all ${PALETTES.length} palettes`, () => {
    let compared = 0;
    for (const key of PALETTES) {
        setCarPalette([paint, desktop.tyreFront], template, key);
        for (const geometry of [template.geometries.lod0.body, template.geometries.lod0.halo, template.geometries.lod0.halo_pillar,
            template.geometries.lod0.controls, template.geometries.lod0.lights, template.geometries.lod1.body, template.geometries.lod2.body]) {
            compared += compareWithRescue(geometry, key, (g, b, a) => mirrorPaint(paintState.uniforms, g, b, a));
        }
        const tyreUniforms = carMaterialState(desktop.tyreFront).uniforms;
        for (const geometry of [...Object.values(template.geometries.tyres.lod0), ...Object.values(template.geometries.tyres.lod1)]) {
            compared += compareWithRescue(geometry, key, (_g, _b, a) => mirrorTyre(tyreUniforms, a));
        }
    }
    setCarPalette([paint, desktop.tyreFront], template, 'padok');
    assert.ok(compared > 250000, `${compared} vertices`);
});

check('the paint uniforms are the palette (linear): every slot, the metal zones, the inks (marks.inks), satinMul', () => {
    for (const key of PALETTES) {
        setCarPalette([paint], template, key);
        for (const [slot, id] of Object.entries(regions.ids)) {
            const colour = linear(regions.palettes[key][slot]);
            near(paintState.uniforms.uSlot.value[id * 3], colour.r, `${key} ${slot}`);
            near(paintState.uniforms.uSlot.value[id * 3 + 2], colour.b, `${key} ${slot}`);
        }
        ['steel', 'heat', 'soot'].forEach((zone, k) => near(paintState.uniforms.uMetal.value[k * 3 + 1], linear(regions.metal[key][zone]).g, `${key} ${zone}`));
    }
    setCarPalette([paint], template, 'padok');
    const inks = padok.marks.inks.padok;
    ['r', 'g', 'b'].forEach((channel, k) => near(paintState.uniforms.uInk.value[k * 3], linear(inks[channel]).r, `ink ${channel}`));
});

check('LOD1 lenses (part 8, E21) and the LOD0 lights mesh (rewritten to part 8, W5-4): light ids 1–5 coloured by lights.<kind>.colour (E31)', () => {
    const lensIds = (geometry) => {
        const data = geometry.getAttribute('aPadok');
        const ids = new Set();
        for (let v = 0; v < data.count; v++) {
            if (Math.round(data.getComponent(v, 2) * 8) === padok.lights.lod1.partId) {
                ids.add(Math.round(data.getComponent(v, 3) * 8));
            }
        }
        return [...ids].sort();
    };
    assert.deepEqual(lensIds(template.geometries.lod1.body), [1, 2, 3, 4, 5]);
    const expected = { 1: '#FF1A1A', 2: '#FF1A1A', 3: '#FF1A1A', 4: '#FFA829', 5: '#FFA829' };
    for (const [id, hex] of Object.entries(expected)) {
        const colour = linear(hex);
        near(paintState.uniforms.uLightColour.value[id * 3 + 1], colour.g, `uLightColour[${id}]`);
    }
    // LOD0: every vertex is a lens now (flag 0, part 8, the light id in A), no CPU colours; the paint's part-8
    // decode of it is lightColours by id, and the light ids are exactly the measured lamps'.
    const lights = template.geometries.lod0.lights;
    assert.equal(lights.userData.padokKind, 'paint');
    assert.equal(lights.userData.padokNode, 'lights');
    assert.equal(lights.getAttribute('color'), undefined, 'no vertex colours: the lens colour is the uniform');
    const data = lights.getAttribute('aPadok');
    for (let v = 0; v < data.count; v++) {
        assert.equal(Math.round(data.getComponent(v, 1) * 4), 0, `lights vertex ${v}: flag 0`);
        assert.equal(Math.round(data.getComponent(v, 2) * 8), padok.lights.lod1.partId, `lights vertex ${v}: part 8`);
        const id = Math.round(data.getComponent(v, 3) * 8);
        const decoded = mirrorPaint(paintState.uniforms, data.getComponent(v, 1), data.getComponent(v, 2), data.getComponent(v, 3));
        near(decoded[0], linear(expected[id]).r, `lights vertex ${v} r`);
        near(decoded[1], linear(expected[id]).g, `lights vertex ${v} g`);
        near(decoded[2], linear(expected[id]).b, `lights vertex ${v} b`);
    }
    assert.deepEqual(lensIds(lights), [...template.lightCentroids.keys()].sort());
    assert.ok(desktopShader.fragment.includes('totalEmissiveRadiance += uLightColour['), 'a lens shows its colour as emission');
});

check('mirror glass (W5-6 A): metalness 1, roughness 0.05, envMapIntensity MIRROR.desktopEnv (0.2; phones 0.05: the horizon band of a sky read as pale cards, step 6 r2); the livery hue at linear luminance 0.42 with 35 % of it left', () => {
    assert.deepEqual([MIRROR.envIntensity, MIRROR.desktopEnv, MIRROR.phoneEnv], [1, 0.2, 0.05]);
    for (const key of PALETTES) {
        setCarPalette([desktop.glass], template, key);
        const glass = desktop.glass;
        assert.equal(glass.metalness, 1);
        assert.equal(glass.roughness, 0.05);
        assert.equal(glass.envMapIntensity, MIRROR.envIntensity * MIRROR.desktopEnv);
        const { r, g, b } = glass.color;
        near(0.2126 * r + 0.7152 * g + 0.0722 * b, 0.42, `${key} luminance`, 1e-6);
        // colour = grey 0.42 × 0.65 + hue × (0.42 × 0.35 / L(hue)): the hue's share has the hue's proportions.
        const hue = linear(regions.liveries[key].glass ?? regions.palettes[key].tcam);
        const share = (0.42 * 0.35) / (0.2126 * hue.r + 0.7152 * hue.g + 0.0722 * hue.b);
        near(r, 0.42 * 0.65 + hue.r * share, `${key} r`);
        near(g, 0.42 * 0.65 + hue.g * share, `${key} g`);
        near(b, 0.42 * 0.65 + hue.b * share, `${key} b`);
        assert.ok(b > r, `${key}: the blue-grey tint stays (${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)})`);
    }
    setCarPalette([desktop.glass], template, 'padok');
    assert.equal(phone.glass.type, 'MeshStandardMaterial');
    assert.equal(phone.glass.envMapIntensity, MIRROR.envIntensity * MIRROR.phoneEnv);
    assert.equal(phone.glass.customProgramCacheKey(), desktop.glass.customProgramCacheKey(), 'values only: the stock program');
});

check('a palette swap writes uniforms only: the program key stays (every car of a tier shares one program)', () => {
    const before = paint.customProgramCacheKey();
    const version = paint.version;
    setCarPalette([paint], template, 'dunav');
    assert.equal(paint.customProgramCacheKey(), before);
    assert.equal(paint.version, version, 'no needsUpdate');
    const rival = createCarMaterials(template, { paletteKey: 'lazur' });
    assert.equal(rival.paint.customProgramCacheKey(), before, 'a rival with marks off: the same program');
    assert.equal(carMaterialState(rival.paint).uniforms.uMarksOn.value, 0, 'rivals never carry Padok marks (uMarksOn 0)');
    assert.equal(rival.tyreFront.customProgramCacheKey(), desktop.tyreFront.customProgramCacheKey());
    setCarPalette([paint], template, 'padok');
    for (const material of rival.all) {
        material.dispose();
    }
});

check('wet: setCarWet reaches the paint and the tyres; the compound goes to intermediates and back to the palette\'s', () => {
    setCarWet(desktop.all, 1);
    assert.equal(paintState.uWet.value, 1);
    const tyre = carMaterialState(desktop.tyreRear);
    assert.equal(tyre.uWet.value, 1);
    assert.equal(tyre.uniforms.uCompound.value.getHex(), new THREE.Color(TYRE_COMPOUNDS.intermediate).getHex());
    setCarWet(desktop.all, 0);
    assert.equal(tyre.uniforms.uCompound.value.getHex(), linear(regions.tyre_palettes.padok.compound).getHex());
    setTyreCompound(desktop.wheels, TYRE_COMPOUNDS.soft);
    assert.equal(tyre.uniforms.uCompound.value.getHex(), new THREE.Color(TYRE_COMPOUNDS.soft).getHex());
    setCarPalette([desktop.tyreRear], template, 'pirin');
    assert.equal(tyre.uniforms.uCompound.value.getHex(), new THREE.Color(TYRE_COMPOUNDS.soft).getHex(), 'a palette swap keeps the chosen compound');
    setTyreCompound(desktop.wheels, null);
    setCarPalette([desktop.tyreRear], template, 'padok');
    assert.equal(tyre.uniforms.uCompound.value.getHex(), linear(regions.tyre_palettes.padok.compound).getHex());
});

const dirtStandIn = {
    name: 'dirt',
    replace: [
        ['metalnessmap_fragment', '#include <metalnessmap_fragment>\ndiffuseColor.rgb *= 0.9; // dirt stand-in\nroughnessFactor = mix(roughnessFactor, 0.85, 0.5); // dirt stand-in'],
        ['lights_physical_fragment', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 0.5; // dirt stand-in\n#endif'],
    ],
};

for (const [label, set] of [['desktop', desktop], ['phone', phone]]) {
    const player = set.paint;
    applyCornerPatch(player);
    applyPatch(player, dirtStandIn);
    applyMarblesPatch(player, { lowPower: label === 'phone', frontHubZ: padok.wheels.fl.hub[2] });
    installCarLightPatch(player, createCarLightUniforms(), { lowPower: label === 'phone' });
    const { vertex, fragment } = patched(player);
    check(`${label}: the finish, wet film, dirt, marbles, car-light and AO land in order (… → dirt → marbles → lights → car-light → AO)`, () => {
        const at = (text, what) => {
            const index = fragment.indexOf(text);
            assert.ok(index >= 0, `${label}: ${what}`);
            return index;
        };
        const decode = at('float padokFlag = floor(vPadok.g * 4.0 + 0.5);', 'the decode');
        const finish = at('roughnessFactor = padokRough;', 'the finish roughness');
        const wet = at('roughnessFactor = mix(roughnessFactor, 0.15, uWet * padokMatte);', 'the wet film');
        const metal = at('metalnessFactor = padokMetal;', 'the metalness');
        const dirt = at('diffuseColor.rgb *= 0.9; // dirt stand-in', 'the dirt');
        const marbles = at('// marbles:begin', 'the marbles');
        const setup = at('material.diffuseColor = diffuseColor.rgb', 'the lighting setup');
        const carLight = at('reflectedLight.directDiffuse *= carSun;', 'the car-light patch');
        const ao = at('reflectedLight.indirectDiffuse *= padokAo;', 'the AO');
        const total = at('vec3 totalDiffuse = ', 'the light sum');
        assert.ok(decode < finish && finish < wet && wet < dirt && dirt < marbles && marbles < setup && setup < carLight && carLight < ao && ao < total);
        assert.ok(metal > dirt, 'the metalness lands after the dirt (it only writes metalnessFactor)');
        assert.ok(player.roughnessMap === null && player.clearcoatMap === null && player.map === null, 'no finish maps: the finish is the vertex data');
        if (label === 'desktop') {
            const coat = at('material.clearcoat *= max(padokCoat, padokWetUp);', 'the slot coat (the P7 film as a scale)');
            const coatWet = at('material.clearcoatRoughness = mix(material.clearcoatRoughness, min(material.clearcoatRoughness, wetCoat', 'the wet coat');
            assert.ok(setup < coat && coat < coatWet, 'the wet coat tightens the finished coat');
            assert.ok(fragment.includes('fwidth(padokSdf)'), 'desktop SDF edges from derivatives');
        } else {
            assert.ok(fragment.includes('vec3 padokEdge = vec3(0.08);'), 'phones: fixed SDF width 0.08');
            assert.ok(!fragment.includes('fwidth(padokSdf)'));
        }
        assert.ok(vertex.indexOf('transformed = (padokCornerMatrix * vec4(transformed, 1.0)).xyz;') > vertex.indexOf('vec3 transformed = vec3( position );'), 'the corners move the transformed position');
        // Active aero (W5-1): one uniform, the flap constants of aeroFlaps, normal before position, after the corners.
        assert.ok(vertex.includes('uniform float uAero;'));
        const flaps = aeroFlaps(padok);
        const glslFloat = (x) => String(Number(x.toFixed(6))).replace(/^(-?\d+)$/, '$1.0');
        const vec = (v) => `vec3(${v.map(glslFloat)})`;
        assert.ok(vertex.includes(`const vec3 PADOK_AERO_PIVOT[3] = vec3[3](${flaps.map((flap) => vec(flap.pivot))});`), 'pivots');
        assert.ok(vertex.includes(`const vec3 PADOK_AERO_AXIS[3] = vec3[3](${flaps.map((flap) => vec(flap.axis))});`), 'axes');
        // From the contract like the pivots (step 7 W2.5 opened rwFlap to -0.42); car-contract-selftest pins the values.
        assert.ok(vertex.includes(`const float PADOK_AERO_ANGLE[3] = float[3](${flaps.map((flap) => glslFloat(flap.straight))});`), 'angles (fwFlapL, fwFlapR by its mirror rule, rwFlap)');
        const flapNormal = vertex.indexOf('objectNormal = padokFlapTurn(objectNormal, padokFlap);');
        const flapPosition = vertex.indexOf('transformed = padokFlapTurn(transformed - PADOK_AERO_PIVOT[padokFlap], padokFlap) + PADOK_AERO_PIVOT[padokFlap];');
        assert.ok(flapNormal > vertex.indexOf('vec3 objectNormal = vec3( normal );') && flapNormal < vertex.indexOf('vec3 transformedNormal = objectNormal;'), 'the flap turns the normal before the normal matrix');
        assert.ok(flapPosition > vertex.indexOf('transformed = (padokCornerMatrix * vec4(transformed, 1.0)).xyz;') && flapPosition < vertex.indexOf('vec4 mvPosition = vec4( transformed, 1.0 );'), 'the flap turns the position before the projection');
        // uint(): part 0 (and any id below 1) wraps to a huge value, so one compare keeps parts 1..3.
        assert.ok(vertex.includes('bool padokAero = uAero > 0.0 && uint(padokFlap) < 3u;'), 'only parts 1..3 and only when open');
        assert.ok(player.userData.patches.map((patch) => patch.name).join() === [PAINT_WET_PATCH, PAINT_PATCH, CORNER_PATCH, 'dirt', 'marbles', 'car-light'].join());
    });
}

check('phones: clearcoat 0 on the paint and a MeshStandard tyre (USE_CLEARCOAT off: the same program shape)', () => {
    assert.equal(phone.paint.clearcoat, 0);
    assert.equal(phone.paint.type, 'MeshPhysicalMaterial');
    assert.equal(phone.tyreFront.type, 'MeshStandardMaterial');
    assert.equal(desktop.paint.clearcoat, 1);
    assert.equal(desktop.tyreFront.type, 'MeshPhysicalMaterial');
});

check('wet tyres: rubber albedo × 0.9 and roughness × 0.7 on the rubber and compound zones only', () => {
    const { fragment } = patched(desktop.tyreFront);
    assert.ok(fragment.includes(`padokRubber = (padokZone == ${regions.tyre_zone_ids.rubber} || padokZone == ${regions.tyre_zone_ids.compound}) ? 1.0 : 0.0;`));
    assert.ok(fragment.includes('diffuseColor.rgb *= 1.0 - 0.1 * uWet * padokRubber;'));
    assert.ok(fragment.includes('roughnessFactor *= 1.0 - (0.3 + 0.05 * uWetFilm) * uWet * padokRubber;'), 'pre-P7 0.7; the P7 film 0.65');
    assert.ok(!/uBandBreaks|uArcRing|uInnerDisc/.test(fragment) && desktop.tyreFront.map === null, 'no arcs or bands (W4-8)');
});

for (const material of [...desktop.all, ...phone.all]) {
    material.dispose();
}

console.log(`\ncar finish: ${checks} checks passed.`);
