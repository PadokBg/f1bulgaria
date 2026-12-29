import * as THREE from 'three';

import { aeroFlaps } from './carAero.js';
import { applyPatch, hasPatch } from './materialPatch.js';

/**
 * The „Падок P26" car's materials (car wave 4, plan §2.4 / W4-3..W4-8; P26
 * spec §3.4, errata E21, E28, E31; car wave 5 W5-1, W5-4, W5-6): the paint
 * program that decodes the GLB's vertex data, the tyre program, the stock
 * trim / mirror glass / rescue materials and the onboard ghost pillar. No
 * loader code: carModel.js builds the CarTemplate these read
 * (`template.padok` = the GLB's `extras.padok`).
 *
 * Vertex data (attribute `aPadok`, the GLB's COLOR_0, normalized):
 *   R = baked AO, G = finish flag / 4, B = part id / 8, A = region id / 8
 *   (or, by the decode order below, a metal zone, a LOD1 light id, a tyre zone).
 *
 * Paint decode, per fragment, in this order (the order the generator writes):
 *   1. part 8: a lamp lens, light id in A: uLightColour[id] as emission over
 *      a dark lens, never the palette (E21, E31). The LOD1 body's lens faces
 *      and, since wave 5 (W5-4), the LOD0 `lights` mesh, whose aPadok
 *      carModel rewrites to the same convention: one per-car uniform array
 *      drives both levels (raceLife writes the lamp levels into it);
 *   2. flag 2: the tailpipe's metal zone in A (steel / heat / soot,
 *      regions.metal): metalness 1, roughness 0.35;
 *   3. else the region slot in A: uSlot[slot] with the slot's finish
 *      (regions.finish_slot, GLSL constants identical for every car); flag 4
 *      is the satin deck / ducts (rough 0.55, coat 0.2 at 0.35, albedo ×
 *      the livery's satinMul). Region 8 is the halo's lacquer (E40), drawn
 *      with the prow's row and no satin until setHaloLacquer turns it on (D11).
 *      The same switch (uHaloLacquer: visualsV2) index-matches the colour
 *      coat to its clear coat: under a coat of c the base layer's specular
 *      is × (1 − c), so the sheen is the coat's own Fresnel only. three keeps
 *      the full F0 0.04 base under the coat, a broad grey sky sheen that
 *      washed the sky-facing red panels salmon in chase (step 6). Phones
 *      have no coat: their base layer's specular is scaled instead
 *      (PHONE_SPECULAR, a uniform; W1.8).
 *   Then ink (SDF, edge 0.5; R light, G red, B dark ink, composited dark →
 *   red → light with uInk): flag 1 marks when uMarksOn (Padok only), flag 3
 *   numbers when uNumberOn. Both sample uNumberTex, the car's ink texture:
 *   the marks atlas for Padok (it carries the marks AND the number / code
 *   islands), a rival's number canvas, or nothing. One fetch, taken in
 *   uniform control flow so the desktop edge width can use fwidth (phones:
 *   a fixed 0.08). AO (R) scales the indirect diffuse and specular, as
 *   three's aomap rule does.
 *
 * Every car of one tier shares one paint program: palettes, inks and the ink
 * texture are uniforms, the finish table is constant. Patch order (a later
 * applyPatch on a chunk runs BEFORE an earlier one's code): 'paint-wet' first,
 * so the wet film lands after the finish; then 'padok-paint'; the corner
 * patch (applyCornerPatch) after; carEffects' dirt, carWearPatches' marbles
 * and carLightPatch's car-light later hook <metalnessmap_fragment>,
 * <lights_physical_fragment> and <lights_fragment_end>, which stay intact:
 * the finish writes roughnessFactor / metalnessFactor and SCALES
 * material.clearcoat, so their factors compose. The player's 'padok-finish'
 * (carFinish.js, a lazy chunk) goes on last and hooks only chunks after
 * those (color_fragment, the clear-coat normal, the light loop's prefix,
 * lights_fragment_maps, opaque_fragment).
 *
 * Active aero (W5-1) lives in the corner patch, on every P26 paint: one
 * float uAero per car (0 Corner … 1 Straight, eased; carAero.js steps it)
 * rotates the flap parts 1..3 about their contract pivot and axis by
 * uAero × their straight angle, position and normal, at every LOD (LOD2
 * keeps part 3). The pivots, axes and angles are GLSL constants from
 * `extras.padok.aero`, identical for every car: no new program, nothing to
 * upload while a car holds a mode, identity at 0 by construction. Car
 * meshes cast no shadow (the static shadow proxy does, spec v1.1 §6.2).
 *
 * Nothing here allocates per frame: updateCornerMatrices is the only
 * per-frame entry and writes preallocated Matrix4s.
 */

/** materialPatch names (selftests and the other packages look for them). */
export const PAINT_PATCH = 'padok-paint';
export const PAINT_WET_PATCH = 'paint-wet';
export const CORNER_PATCH = 'padok-corner';
export const TYRE_PATCH = 'padok-tyre';
export const HALO_GHOST_PATCH = 'halo-ghost';

/**
 * Opacity of the ghosted halo pillar ('ghost' halo column mode): drivers see
 * the pillar 50–70 % translucent, because each eye looks past it.
 */
export const HALO_GHOST_OPACITY = 0.55;

/** The ghost pillar's renderOrder: after world transparents, before the camera-space cockpit (98+). */
export const HALO_GHOST_ORDER = 97;

/**
 * Compound colours (sRGB hex) for setTyreCompound. Dry, a car shows its
 * palette's compound band (tyre_palettes[key].compound); a wet track turns
 * every compound to intermediates (setCarWet).
 */
export const TYRE_COMPOUNDS = Object.freeze({ soft: 0xd8242b, hard: 0xf0f0ec, intermediate: 0x2fa84f, wet: 0x1e6fd0 });

/**
 * Wet finish: the film darkens the paint (×0.85) and makes the matte and
 * satin surfaces (finish roughness ≥ MATTE_FROM: satin, carbon, T-camera)
 * read glossy (0.15); the clear coat tightens to 0.08 (0.12 beyond 1.5 m, so
 * a grazing nose does not shimmer). Rubber: albedo ×0.9, roughness ×0.7.
 */
const WET = Object.freeze({
    paintAlbedo: 0.85,
    matteRoughness: 0.15,
    coatRoughness: 0.08,
    coatRoughnessFar: 0.12,
    tyreAlbedo: 0.9,
    tyreRoughness: 0.7,
    /** P7 (uWetFilm): the tread's roughness × 0.65 under the film. */
    filmTyreRoughness: 0.65,
});

/** A finish this rough or rougher counts as matte / satin under the wet film. */
const MATTE_FROM = 0.49;

/** The clear coat's own roughness where finish_slot gives none (scripts/game/car/p26/registry.py COAT_ROUGH_DEFAULT). */
const COAT_ROUGH_DEFAULT = 0.1;

/** The SDF edge (byte 127.5) and the phones' fixed half-width around it (no derivatives). */
const SDF_EDGE = 0.5;
const SDF_PHONE_WIDTH = 0.08;

/** Desktop SDF half-width = this × fwidth: about 1.5 px of anti-aliasing at any distance. */
const SDF_FWIDTH_SCALE = 0.75;

/** A lamp lens (part 8, LOD0 and LOD1): a near-black lens, glossy, its colour as emission. */
const LENS = Object.freeze({ albedo: 0.02, roughness: 0.3 });

/**
 * Sizes of the uniform arrays (the contract's id ranges: 9 regions, ids 0..8
 * since the halo region (E40, id 8); 8 tyre zones; light ids 1..5; 3 metal zones).
 */
const SLOTS = 9;
const TYRE_ZONES = 8;
const LIGHT_IDS = 6;
const METAL_ZONES = 3;

/**
 * The halo region (E40): its region id, and the region the halo carried
 * before it (prow). uHaloLacquer 0 draws id 8 with that region's finish row
 * and no satin flag, so the flag-off frame is the pre-lacquer one (D11).
 */
const HALO_ID = 8;
const HALO_WAS = 'prow';

/**
 * The ghost pillar without and with the halo lacquer (D2): roughness and
 * metalness. The binocular ghost of a 2–3 cm pillar 60 cm from the eyes is a
 * dark, soft, translucent band, never a highlight: lacquered at 0.15 on
 * metalness 0.2 it mirrored the sky into a silver blade brighter than what it
 * covers (step 6), so with the lacquer it is a rough dielectric.
 */
const GHOST_ROUGHNESS = 0.35;
const GHOST_METALNESS = 0.2;
const GHOST_LACQUER_ROUGHNESS = 0.45;
const GHOST_LACQUER_METALNESS = 0;

/**
 * With the lacquer the column fades into its opaque boot over this height
 * (m, pillar frame) above the shell's foot: a wider occluder ghosts less, and
 * a hard step from 55 % to opaque read as a leftover part. Off: no ramp.
 */
const GHOST_FOOT_RAMP = 0.05;
const GHOST_NO_FOOT = -1e4;

/** Ink colours a rival's number canvas uses when its number ink is not that kind (P26 spec §4.5 ink candidates). */
const RIVAL_LIGHT_INK = '#F4F2EC';
const RIVAL_DARK_INK = '#16181D';

/** Paint IBL strength: the scenes' sun / sky balance was tuned with car paint at 0.85. */
export const PAINT_ENV_INTENSITY = 0.85;

/**
 * W1.8 (cars-10): the phones' paint specularIntensity (three scales the
 * dielectric F0 and F90 by it; metal keeps F90 1). Phones compile no clear
 * coat, so this layer is the whole sheen, and at 1 its grazing F90 mirrored
 * the bright sky over the up-facing panels: the engine cover read pale pink
 * from the chase (the step-6 R1 fix lives under USE_CLEARCOAT and never
 * reaches them). A uniform (MeshPhysicalMaterial always defines
 * USE_SPECULAR), so no program changes. Tuned on the live page, phone LOD0 /
 * LOD1 rear and chase views, flags on and off.
 */
export const PHONE_SPECULAR = 0.55;

/**
 * Mirror glass (W5-6 A): a dark-tinted mirror of the environment map.
 * Metalness 1, so the colour is the reflectance: the livery's glass hue at
 * linear luminance `reflectance`, mixed with neutral grey of the same
 * luminance so that only `tint` of the hue remains (a mirror, not a blue
 * panel); near-sharp (`roughness`). The environment map is a sky, not the
 * track behind the car: facing its bright horizon band in a corner the glass
 * read as a pale card, so desktop draws it at `desktopEnv` (step 6 r2:
 * Parabolica sRGB ≈ (136, 150, 167) against (34, 68, 101) on the straight
 * at 1; at 0.2 the corner glass is about the road's luminance and the
 * straight's a dark navy). Phones (`phoneEnv`): their environment map is
 * far brighter behind the car still; tuned on the live page to the
 * desktop's glass (0.35, tuned on the module harness, left a light-grey
 * card; step 6 r2 phone panel). Both with or without visualsV2: the glass
 * is new with the P26 car. Game scales it by the rain's environment factor
 * and the tunnel every frame.
 */
export const MIRROR = Object.freeze({ reflectance: 0.42, tint: 0.35, roughness: 0.05, envIntensity: 1, desktopEnv: 0.2, phoneEnv: 0.05 });

/**
 * Per material: its kind, palette and uniform objects. A WeakMap, not
 * userData: Material.copy serialises userData through JSON.
 *
 * @type {WeakMap<THREE.Material, object>}
 */
const states = new WeakMap();

/** Scratch colour for hex conversions (never read by a frame). */
const scratchColour = new THREE.Color();

// ── Contract data ────────────────────────────────────────────────────────

/**
 * @param {object} padok
 * @param {string} paletteKey
 * @returns {object} The livery's region palette (throws on an unknown key: a programming error)
 */
function paletteOf(padok, paletteKey) {
    const palette = padok.regions.palettes[paletteKey];
    if (!palette) {
        throw new Error(`carPaint: no palette '${paletteKey}' in extras.padok.regions.palettes`);
    }
    return palette;
}

/**
 * The slot names by region id (regions.ids: carbon 0 … lip 7).
 *
 * @param {object} padok
 * @returns {string[]}
 */
export function slotNames(padok) {
    const names = new Array(SLOTS);
    for (const [name, id] of Object.entries(padok.regions.ids)) {
        names[id] = name;
    }
    return names;
}

/**
 * The tyre zone names by zone id (regions.tyre_zone_ids: rubber 0 … inner 7).
 *
 * @param {object} padok
 * @returns {string[]}
 */
export function tyreZoneNames(padok) {
    const names = new Array(TYRE_ZONES);
    for (const [name, id] of Object.entries(padok.regions.tyre_zone_ids)) {
        names[id] = name;
    }
    return names;
}

/**
 * Lens colour (sRGB hex) per light id 0..5 (lights.<kind>.colour; id 0 unused).
 *
 * @param {object} padok
 * @returns {string[]}
 */
export function lightColours(padok) {
    const colours = new Array(LIGHT_IDS).fill('#000000');
    const lights = padok.lights;
    colours[lights.rain.id] = lights.rain.colour;
    for (const id of lights.endplate.ids) {
        colours[id] = lights.endplate.colour;
    }
    for (const id of lights.mirror.ids) {
        colours[id] = lights.mirror.colour;
    }
    return colours;
}

/**
 * The three inks of a car (sRGB hex): Padok's from marks.inks, a rival's
 * from its number ink (light → R, dark → B; the other channels unused).
 *
 * @param {object} padok
 * @param {string} paletteKey
 * @returns {{r: string, g: string, b: string}}
 */
export function inksOf(padok, paletteKey) {
    const own = padok.marks?.inks?.[paletteKey];
    if (own) {
        return own;
    }
    const livery = padok.regions.liveries[paletteKey];
    const palette = paletteOf(padok, paletteKey);
    const ink = livery?.numberInk ?? RIVAL_DARK_INK;
    const light = isLightInk(ink);
    return { r: light ? ink : RIVAL_LIGHT_INK, g: palette.crown, b: light ? RIVAL_DARK_INK : ink };
}

/**
 * Whether an ink reads as light (goes in the R channel) or dark (B).
 *
 * @param {string} hex sRGB
 * @returns {boolean}
 */
export function isLightInk(hex) {
    return relativeLuminance(hex) > 0.18;
}

/**
 * WCAG 2 relative luminance of an sRGB colour (THREE.Color.set linearises
 * it with the sRGB curve WCAG uses).
 *
 * @param {string|number} hex sRGB
 * @returns {number} 0 … 1
 */
export function relativeLuminance(hex) {
    scratchColour.set(hex);
    return 0.2126 * scratchColour.r + 0.7152 * scratchColour.g + 0.0722 * scratchColour.b;
}

/**
 * WCAG 2 contrast ratio of two sRGB colours.
 *
 * @param {string|number} a
 * @param {string|number} b
 * @returns {number} 1 … 21
 */
export function contrastRatio(a, b) {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The ink channel a rival's number canvas draws one island in (spec §4.5:
 * the highest-contrast ink on the surface under it): 'r' (the light ink of
 * inksOf) or 'b' (the dark one), whichever contrasts more with the palette
 * colour of `slot`. The number islands sit on the crown, the driver code on
 * the prow, so one livery ink cannot serve both. Without a slot: the
 * livery's number ink.
 *
 * @param {object} padok
 * @param {string} paletteKey
 * @param {string|null|undefined} slot  The region slot under the island (CarTemplate.numberIslandSlots)
 * @returns {'r'|'b'}
 */
export function rivalInkChannel(padok, paletteKey, slot) {
    const surface = slot ? padok.regions.palettes[paletteKey]?.[slot] : undefined;
    if (!surface) {
        return isLightInk(padok.regions.liveries[paletteKey]?.numberInk ?? RIVAL_DARK_INK) ? 'r' : 'b';
    }
    const inks = inksOf(padok, paletteKey);
    return contrastRatio(inks.r, surface) >= contrastRatio(inks.b, surface) ? 'r' : 'b';
}

/**
 * Writes a sRGB hex as linear RGB into `out` at `offset`.
 *
 * @param {string|number} hex
 * @param {Float32Array|number[]} out
 * @param {number} offset
 */
function writeLinear(hex, out, offset) {
    scratchColour.set(hex);
    out[offset] = scratchColour.r;
    out[offset + 1] = scratchColour.g;
    out[offset + 2] = scratchColour.b;
}

/**
 * @param {number} value
 * @returns {string} A GLSL float literal
 */
function glslFloat(value) {
    const text = String(Number(value.toFixed(6)));
    return text.includes('.') || text.includes('e') ? text : `${text}.0`;
}

/**
 * The slot finish table as GLSL constants: per region id (rough, clearcoat,
 * coat roughness, metalness), from regions.finish_slot. The same text for
 * every car of the template, so every car shares one program.
 *
 * @param {object} padok
 * @returns {string}
 */
function slotFinishGlsl(padok) {
    const slots = padok.regions.finish_slot;
    // Array.from, not map: a GLB without the halo region leaves id 8 a hole (its row is then never drawn).
    const rows = Array.from(slotNames(padok), (slot) => finishVec4(slots[slot] ?? {}));
    return `const vec4 PADOK_FINISH[${SLOTS}] = vec4[${SLOTS}](${rows.join(', ')});\nconst vec4 PADOK_HALO_WAS = ${finishVec4(slots[HALO_WAS] ?? {})};`;
}

/**
 * @param {object} padok
 * @returns {string} The tyre zone finish table (regions.tyre_finish by zone id)
 */
function tyreFinishGlsl(padok) {
    const rows = tyreZoneNames(padok).map((zone) => finishVec4(padok.regions.tyre_finish[zone] ?? {}));
    return `const vec4 PADOK_TYRE_FINISH[${TYRE_ZONES}] = vec4[${TYRE_ZONES}](${rows.join(', ')});`;
}

/**
 * @param {{rough?: number, clearcoat?: number, cc_rough?: number, metalness?: number}} finish
 * @returns {string}
 */
function finishVec4(finish) {
    return `vec4(${glslFloat(finish.rough ?? 0.5)}, ${glslFloat(finish.clearcoat ?? 0)}, ${glslFloat(finish.cc_rough ?? COAT_ROUGH_DEFAULT)}, ${glslFloat(finish.metalness ?? 0)})`;
}

/**
 * The contract's decode constants as GLSL: flag ids, the LOD1 light part,
 * the satin and metal finishes, the compound zone.
 *
 * @param {object} padok
 * @returns {{marks: string, metal: string, number: string, satin: string, lightPart: string, metalRough: string,
 *   satinRough: string, satinCoat: string, satinCoatRough: string}}
 */
function decodeConstants(padok) {
    const flags = padok.finishFlags;
    const satin = padok.regions.finish_flag.satin;
    const metal = padok.regions.finish_flag.metal;
    return {
        marks: glslFloat(flags.marks),
        metal: glslFloat(flags.metal),
        number: glslFloat(flags.number),
        satin: glslFloat(flags.satin),
        lightPart: glslFloat(padok.lights.lod1.partId),
        metalRough: glslFloat(metal.rough),
        metalness: glslFloat(metal.metalness ?? 1),
        satinRough: glslFloat(satin.rough),
        satinCoat: glslFloat(satin.clearcoat ?? 0),
        satinCoatRough: glslFloat(satin.cc_rough ?? COAT_ROUGH_DEFAULT),
    };
}

// ── CPU mirror of the decode (tier R, selftests) ─────────────────────────

/**
 * The paint decode on the CPU: what albedo (linear RGB, before AO) a vertex
 * with these aPadok components gets, without marks or numbers. Mirrors the
 * GLSL in createPaintMaterial (car-finish-selftest compares the two).
 *
 * @param {object} padok  template.padok
 * @param {string} paletteKey
 * @param {number} g  aPadok.g (flag / 4)
 * @param {number} b  aPadok.b (part / 8)
 * @param {number} a  aPadok.a (region / metal zone / light id, / 8)
 * @param {Float32Array|number[]} out  Receives r, g, b at 0..2
 * @returns {Float32Array|number[]} out
 */
export function decodePaintAlbedo(padok, paletteKey, g, b, a, out) {
    const flag = Math.round(g * 4);
    const part = Math.round(b * 8);
    const id = Math.round(a * 8);
    if (part === padok.lights.lod1.partId) {
        writeLinear(lightColours(padok)[Math.min(Math.max(id, 0), LIGHT_IDS - 1)], out, 0);
        return out;
    }
    if (flag === padok.finishFlags.metal) {
        const metal = padok.regions.metal[paletteKey];
        const zones = ['steel', 'heat', 'soot'];
        writeLinear(metal[zones[Math.min(Math.max(id, 0), METAL_ZONES - 1)]], out, 0);
        return out;
    }
    const slot = slotNames(padok)[Math.min(Math.max(id, 0), SLOTS - 1)];
    writeLinear(paletteOf(padok, paletteKey)[slot], out, 0);
    // Tier R never lacquers the halo: its satin faces keep the pre-lacquer look (D11).
    if (flag === padok.finishFlags.satin && id !== HALO_ID) {
        const satinMul = padok.regions.liveries[paletteKey]?.satinMul ?? 1;
        out[0] *= satinMul;
        out[1] *= satinMul;
        out[2] *= satinMul;
    }
    return out;
}

/**
 * A tyre zone's colour on the CPU (linear RGB): tyre_palettes[key][zone], the
 * compound band at the palette's dry compound.
 *
 * @param {object} padok
 * @param {string} paletteKey
 * @param {number} a  aPadok.a (zone / 8)
 * @param {Float32Array|number[]} out
 * @returns {Float32Array|number[]} out
 */
export function decodeTyreAlbedo(padok, paletteKey, a, out) {
    const zone = tyreZoneNames(padok)[Math.min(Math.max(Math.round(a * 8), 0), SLOTS - 1)];
    writeLinear(padok.regions.tyre_palettes[paletteKey][zone], out, 0);
    return out;
}

// ── Paint ────────────────────────────────────────────────────────────────

/**
 * @typedef {object} CarMaterialOptions
 * @property {string} [paletteKey]  A key of regions.palettes ('padok' or a rival's)
 * @property {boolean} [lowPower]   Phones: clearcoat 0 (USE_CLEARCOAT off), fixed-width SDF edges, specularIntensity PHONE_SPECULAR
 * @property {boolean} [marks]      Flag-1 marks from the template's atlas (the Padok car only)
 * @property {THREE.Texture|null} [numberTexture]  Flag-3 ink: Padok = template.atlas, a rival = its canvas
 * @property {THREE.Texture|null} [environment]    Explicit envMap (the scene's PMREM)
 * @property {THREE.Euler|null} [environmentRotation]
 * @property {number} [maxAniso]
 */

/**
 * The P26 paint: MeshPhysicalMaterial 'car-paint', FrontSide, explicit
 * envMap, the 'paint-wet' and 'padok-paint' patches (module header).
 *
 * @param {{padok: object, atlas?: THREE.Texture|null}} template  A CarTemplate (carModel.prepareCarTemplate)
 * @param {CarMaterialOptions} [options]
 * @returns {THREE.MeshPhysicalMaterial}
 */
export function createPaintMaterial(template, options = {}) {
    const padok = template.padok;
    const lowPower = options.lowPower === true;
    const material = new THREE.MeshPhysicalMaterial({
        name: 'car-paint',
        color: 0xffffff,
        side: THREE.FrontSide,
        roughness: 0.5,
        metalness: 0,
        // 1 = USE_CLEARCOAT: the finish scales it per fragment. Phones: 0 compiles the coat out.
        clearcoat: lowPower ? 0 : 1,
        clearcoatRoughness: COAT_ROUGH_DEFAULT,
    });
    material.ior = 1.5;
    material.specularIntensity = lowPower ? PHONE_SPECULAR : 1;
    applyEnvironment(material, options, PAINT_ENV_INTENSITY);

    // The ink texture: the atlas when marks are on (it carries the number islands too), else the given one.
    const atlas = template.atlas ?? null;
    const marksOn = options.marks === true && atlas !== null;
    const inkTexture = marksOn ? atlas : options.numberTexture ?? null;
    if (inkTexture && options.maxAniso) {
        inkTexture.anisotropy = Math.max(inkTexture.anisotropy, options.maxAniso);
    }

    const { uWet, uWetFilm } = applyPaintWetPatch(material);
    const uniforms = {
        uSlot: { value: new Float32Array(SLOTS * 3) },
        uInk: { value: new Float32Array(9) },
        uLightColour: { value: new Float32Array(LIGHT_IDS * 3) },
        uMetal: { value: new Float32Array(METAL_ZONES * 3) },
        uSatinMul: { value: 1 },
        uMarksOn: { value: marksOn ? 1 : 0 },
        uNumberOn: { value: inkTexture ? 1 : 0 },
        uNumberTex: { value: inkTexture },
        uHaloLacquer: { value: 0 },
    };
    const c = decodeConstants(padok);
    const edge = lowPower
        ? `vec3 padokEdge = vec3(${glslFloat(SDF_PHONE_WIDTH)});`
        : `vec3 padokEdge = clamp(fwidth(padokSdf) * ${glslFloat(SDF_FWIDTH_SCALE)}, vec3(0.002), vec3(0.5));`;
    applyPatch(material, {
        name: PAINT_PATCH,
        uniforms,
        vertexHead: 'attribute vec4 aPadok;\nvarying vec4 vPadok;\nvarying vec2 vPadokUv;',
        vertexMain: 'vPadok = aPadok;\nvPadokUv = uv;',
        fragmentHead: /* glsl */ `
uniform vec3 uSlot[${SLOTS}];
uniform vec3 uInk[3];
uniform vec3 uLightColour[${LIGHT_IDS}];
uniform vec3 uMetal[${METAL_ZONES}];
uniform float uSatinMul;
uniform float uMarksOn;
uniform float uNumberOn;
uniform sampler2D uNumberTex;
uniform float uHaloLacquer;
varying vec4 vPadok;
varying vec2 vPadokUv;
${slotFinishGlsl(padok)}
float padokRough = 0.5;
float padokCoat = 0.0;
float padokCoatRough = ${glslFloat(COAT_ROUGH_DEFAULT)};
float padokMetal = 0.0;
float padokMatte = 0.0;`,
        replace: [
            [
                'map_fragment',
                /* glsl */ `#include <map_fragment>
{
    float padokFlag = floor(vPadok.g * 4.0 + 0.5);
    float padokPart = floor(vPadok.b * 8.0 + 0.5);
    float padokId = floor(vPadok.a * 8.0 + 0.5);
    vec3 padokAlbedo;
    vec4 padokFinish;
    if (padokPart > ${c.lightPart} - 0.5) {
        padokAlbedo = vec3(${glslFloat(LENS.albedo)});
        padokFinish = vec4(${glslFloat(LENS.roughness)}, 0.0, ${glslFloat(COAT_ROUGH_DEFAULT)}, 0.0);
        totalEmissiveRadiance += uLightColour[int(clamp(padokId, 0.0, ${glslFloat(LIGHT_IDS - 1)}))];
    } else if (abs(padokFlag - ${c.metal}) < 0.5) {
        padokAlbedo = uMetal[int(clamp(padokId, 0.0, ${glslFloat(METAL_ZONES - 1)}))];
        padokFinish = vec4(${c.metalRough}, 0.0, ${glslFloat(COAT_ROUGH_DEFAULT)}, ${c.metalness});
    } else {
        int padokSlot = int(clamp(padokId, 0.0, ${glslFloat(SLOTS - 1)}));
        padokAlbedo = uSlot[padokSlot];
        padokFinish = PADOK_FINISH[padokSlot];
        bool padokHaloWas = padokSlot == ${HALO_ID} && uHaloLacquer < 0.5;
        if (padokHaloWas) {
            padokFinish = PADOK_HALO_WAS;
        }
        if (abs(padokFlag - ${c.satin}) < 0.5 && !padokHaloWas) {
            padokFinish.xyz = vec3(${c.satinRough}, ${c.satinCoat}, ${c.satinCoatRough});
            padokAlbedo *= uSatinMul;
        }
    }
    if (uMarksOn + uNumberOn > 0.5) {
        vec3 padokSdf = texture2D(uNumberTex, vPadokUv).rgb;
        ${edge}
        vec3 padokCover = smoothstep(vec3(${glslFloat(SDF_EDGE)}) - padokEdge, vec3(${glslFloat(SDF_EDGE)}) + padokEdge, padokSdf);
        float padokInked = uMarksOn * step(abs(padokFlag - ${c.marks}), 0.5) + uNumberOn * step(abs(padokFlag - ${c.number}), 0.5);
        padokCover *= min(padokInked, 1.0);
        padokAlbedo = mix(padokAlbedo, uInk[2], padokCover.b);
        padokAlbedo = mix(padokAlbedo, uInk[1], padokCover.g);
        padokAlbedo = mix(padokAlbedo, uInk[0], padokCover.r);
    }
    diffuseColor.rgb *= padokAlbedo;
    padokRough = padokFinish.x;
    padokCoat = padokFinish.y;
    padokCoatRough = padokFinish.z;
    padokMetal = padokFinish.w;
    padokMatte = step(${glslFloat(MATTE_FROM)}, padokFinish.x);
}`,
            ],
            ['roughnessmap_fragment', '#include <roughnessmap_fragment>\nroughnessFactor = padokRough;'],
            ['metalnessmap_fragment', '#include <metalnessmap_fragment>\nmetalnessFactor = padokMetal;'],
            [
                'lights_physical_fragment',
                /* glsl */ `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
    material.clearcoat *= max(padokCoat, padokWetUp);
    material.clearcoatRoughness = min(max(padokCoatRough, 0.0525) + geometryRoughness, 1.0);
    material.specularColor *= 1.0 - uHaloLacquer * material.clearcoat;
    material.specularF90 *= 1.0 - uHaloLacquer * material.clearcoat;
#endif`,
            ],
            ['aomap_fragment', aoGlsl('vPadok.r')],
        ],
    });
    states.set(material, { kind: 'paint', paletteKey: null, uWet, uWetFilm, uniforms, padok, corner: null });
    setCarPalette([material], template, options.paletteKey ?? padok.regions.padok ?? 'padok');
    return material;
}

/**
 * Baked AO on the indirect terms, three's aomap rule (aomap_fragment) with
 * the AO from a varying.
 *
 * @param {string} ao  GLSL expression
 * @returns {string}
 */
function aoGlsl(ao) {
    return /* glsl */ `{
    float padokAo = ${ao};
    reflectedLight.indirectDiffuse *= padokAo;
    #if defined( USE_CLEARCOAT )
        clearcoatSpecularIndirect *= padokAo;
    #endif
    #if defined( USE_ENVMAP ) && defined( STANDARD )
        float padokDotNV = saturate( dot( geometryNormal, geometryViewDir ) );
        reflectedLight.indirectSpecular *= computeSpecularOcclusion( padokDotNV, padokAo, material.roughness );
    #endif
}
#include <aomap_fragment>`;
}

/**
 * The wet film on the paint (module header WET). Behind a uniform branch on
 * uWet: a dry race pays one compare per block. It reads padokMatte, which
 * the 'padok-paint' patch (applied after it, so its code runs first) sets.
 *
 * uWetFilm 1 (setWetFilm, visualsV2; ultra-specs §5, P7) swaps in the film:
 * the albedo darkens with the finish's roughness (lacquer × 0.95 … raw ×
 * 0.75), and on faces turned up in the body frame (vPadokUp, the posed
 * normal: it follows the flaps) the film lays a clear coat (padokWetUp: the
 * 'padok-paint' patch scales the coat by max(finish coat, wet·up), so dirt
 * and marbles still scale it), smooths it towards 0.05 and the base
 * half-way to 0.15. 0 keeps the pre-P7 film, pixel for pixel.
 *
 * @param {THREE.MeshPhysicalMaterial} material
 * @returns {{uWet: {value: number}, uWetFilm: {value: number}}}
 */
function applyPaintWetPatch(material) {
    const uWet = { value: 0 };
    const uWetFilm = { value: 0 };
    applyPatch(material, {
        name: PAINT_WET_PATCH,
        uniforms: { uWet, uWetFilm },
        vertexHead: 'varying float vPadokUp;',
        vertexMain: 'vPadokUp = objectNormal.y;',
        fragmentHead: 'uniform float uWet;\nuniform float uWetFilm;\nvarying float vPadokUp;\nfloat padokWetUp = 0.0;',
        replace: [
            [
                'roughnessmap_fragment',
                /* glsl */ `#include <roughnessmap_fragment>
if (uWet > 0.0) {
    if (uWetFilm > 0.5) {
        padokWetUp = uWet * smoothstep(0.2, 0.8, vPadokUp);
        diffuseColor.rgb *= mix(1.0, mix(0.95, 0.75, roughnessFactor), uWet);
        roughnessFactor = mix(roughnessFactor, ${glslFloat(WET.matteRoughness)}, 0.5 * padokWetUp);
    } else {
        roughnessFactor = mix(roughnessFactor, ${glslFloat(WET.matteRoughness)}, uWet * padokMatte);
        diffuseColor.rgb *= 1.0 - ${glslFloat(1 - WET.paintAlbedo)} * uWet;
    }
}`,
            ],
            [
                'lights_physical_fragment',
                /* glsl */ `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
if (uWet > 0.0) {
    if (uWetFilm > 0.5) {
        material.clearcoatRoughness = mix(material.clearcoatRoughness, min(material.clearcoatRoughness, 0.0525 + geometryRoughness), padokWetUp);
    } else {
        float wetCoat = mix(${glslFloat(WET.coatRoughness)}, ${glslFloat(WET.coatRoughnessFar)}, smoothstep(1.2, 1.8, length(vViewPosition)));
        material.clearcoatRoughness = mix(material.clearcoatRoughness, min(material.clearcoatRoughness, wetCoat + geometryRoughness), uWet);
    }
}
#endif`,
            ],
        ],
    });
    return { uWet, uWetFilm };
}

/**
 * @param {THREE.MeshStandardMaterial} material
 * @param {CarMaterialOptions} options
 * @param {number} intensity
 */
function applyEnvironment(material, options, intensity) {
    material.envMap = options.environment ?? null;
    if (options.environmentRotation) {
        // With an explicit envMap three uses the MATERIAL's envMapRotation, not the scene's.
        material.envMapRotation.copy(options.environmentRotation);
    }
    material.envMapIntensity = intensity;
    material.userData.ownEnv = true;
}

// ── Corners (uprights, parts 4..7) ───────────────────────────────────────

/**
 * @typedef {object} CornerUniforms
 * @property {{value: THREE.Matrix4[]}} uCornerMatrix  Per corner, fl fr rl rr (part ids 4, 5, 6, 7)
 * @property {Float64Array} restHubs  The four rest hubs (body frame), xyz each, same order
 * @property {{value: number}} uAero  The flaps: 0 Corner Mode … 1 Straight Mode, eased (carAero.js writes it)
 */

/**
 * The upright and flap patch. Every vertex of part 4..7 (uprights, brake
 * ducts, their fairings) follows its wheel through uCornerMatrix[part − 4]
 * (written by updateCornerMatrices), so the corners steer, camber and move
 * with the wheel instead of the sprung body; LOD1 / LOD2 bake their
 * uprights static (no parts 4..7). Every vertex of a flap part (1..3,
 * aeroFlaps) turns about its pivot by uAero × its straight angle (W5-1), at
 * every LOD. Position and normal; identity at rest and at uAero 0. One
 * patch per paint (idempotent) and on every P26 paint, so the cars of a tier
 * still share one program.
 *
 * @param {THREE.MeshPhysicalMaterial} paint  A createPaintMaterial result
 * @returns {CornerUniforms}
 */
export function applyCornerPatch(paint) {
    const state = states.get(paint);
    if (state?.corner) {
        return state.corner;
    }
    if (!state || state.kind !== 'paint' || !hasPatch(paint, PAINT_PATCH)) {
        throw new Error('applyCornerPatch: not a P26 paint (createPaintMaterial)');
    }
    const padok = state.padok;
    const order = cornerOrder(padok);
    const restHubs = new Float64Array(12);
    for (let k = 0; k < 4; k++) {
        const hub = padok.wheels[order.keys[k]].hub;
        restHubs[k * 3] = hub[0];
        restHubs[k * 3 + 1] = hub[1];
        restHubs[k * 3 + 2] = hub[2];
    }
    const uCornerMatrix = { value: [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] };
    const uAero = new AeroUniform();
    const flaps = aeroFlaps(padok);
    const vec = (v) => `vec3(${v.map(glslFloat)})`;
    const first = glslFloat(order.firstPart);
    applyPatch(paint, {
        name: CORNER_PATCH,
        uniforms: { uCornerMatrix, uAero },
        vertexHead: /* glsl */ `uniform mat4 uCornerMatrix[4];
uniform float uAero;
const vec3 PADOK_AERO_PIVOT[3] = vec3[3](${flaps.map((flap) => vec(flap.pivot))});
const vec3 PADOK_AERO_AXIS[3] = vec3[3](${flaps.map((flap) => vec(flap.axis))});
const float PADOK_AERO_ANGLE[3] = float[3](${flaps.map((flap) => glslFloat(flap.straight))});
vec3 padokFlapTurn(vec3 v, int i) {
    vec3 k = PADOK_AERO_AXIS[i];
    float a = uAero * PADOK_AERO_ANGLE[i];
    return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a));
}`,
        replace: [
            [
                'beginnormal_vertex',
                /* glsl */ `#include <beginnormal_vertex>
float padokPartId = floor(aPadok.b * 8.0 + 0.5);
float padokCornerIndex = padokPartId - ${first};
bool padokCorner = padokCornerIndex > -0.5 && padokCornerIndex < 3.5;
mat4 padokCornerMatrix = uCornerMatrix[int(clamp(padokCornerIndex, 0.0, 3.0))];
if (padokCorner) {
    objectNormal = mat3(padokCornerMatrix) * objectNormal;
}
int padokFlap = int(padokPartId) - 1;
bool padokAero = uAero > 0.0 && uint(padokFlap) < 3u;
if (padokAero) {
    objectNormal = padokFlapTurn(objectNormal, padokFlap);
}`,
            ],
            [
                'begin_vertex',
                /* glsl */ `#include <begin_vertex>
if (padokCorner) {
    transformed = (padokCornerMatrix * vec4(transformed, 1.0)).xyz;
}
if (padokAero) {
    transformed = padokFlapTurn(transformed - PADOK_AERO_PIVOT[padokFlap], padokFlap) + PADOK_AERO_PIVOT[padokFlap];
}`,
            ],
        ],
    });
    state.corner = { uCornerMatrix, restHubs, uAero };
    return state.corner;
}

/**
 * The corners' wheel keys in uCornerMatrix order (ascending part id) and the
 * first part id. The contract maps fl fr rl rr to 4 5 6 7 (uprights.partIds).
 *
 * @param {object} padok
 * @returns {{keys: string[], firstPart: number}}
 */
function cornerOrder(padok) {
    const entries = Object.entries(padok.uprights.partIds).sort((a, b) => a[1] - b[1]);
    const firstPart = entries[0][1];
    entries.forEach(([key, part], k) => {
        if (part !== firstPart + k) {
            throw new Error(`applyCornerPatch: upright part ids are not consecutive at ${key}`);
        }
    });
    return { keys: entries.map(([key]) => key), firstPart };
}

/**
 * uAero's class (W5-1): the `{ value }` literals share one map whose `value`
 * field is tagged (texture and matrix uniforms use it), so every fractional
 * store into one boxes a fresh heap number; this field stays a double stored
 * in place while carAero eases it (rearLights.js FloatUniform, same reason).
 */
class AeroUniform {
    constructor() {
        this.value = 0;
    }
}

const cornerBodyInverse = new THREE.Matrix4();
const cornerHubOffset = new THREE.Matrix4();

/**
 * Per frame, after the steering / camber update: uCornerMatrix[k] =
 * body⁻¹ · steer · camber · T(−hub_rest). It maps an upright vertex from the
 * body frame at rest to where its wheel carries it, in the (heaving,
 * rolling) body's frame. The wheel pivots hang under rig.unsprung (identity
 * under the root), the paint's mesh under rig.body. Updates the objects'
 * local matrices; allocates nothing. A pivot without `camber` uses steer alone.
 *
 * @param {CornerUniforms} uniforms  applyCornerPatch's result
 * @param {THREE.Object3D} body  rig.body
 * @param {ReadonlyArray<{key?: string, axle?: string, side?: number, steer: THREE.Object3D, camber?: THREE.Object3D|null}>} wheelPivots  rig.wheels
 */
export function updateCornerMatrices(uniforms, body, wheelPivots) {
    body.updateMatrix();
    cornerBodyInverse.copy(body.matrix).invert();
    const matrices = uniforms.uCornerMatrix.value;
    const hubs = uniforms.restHubs;
    for (let i = 0; i < wheelPivots.length; i++) {
        const wheel = wheelPivots[i];
        const k = cornerIndex(wheel);
        if (k < 0) {
            continue;
        }
        const steer = wheel.steer;
        steer.updateMatrix();
        const target = matrices[k];
        target.multiplyMatrices(cornerBodyInverse, steer.matrix);
        const camber = wheel.camber;
        if (camber) {
            camber.updateMatrix();
            target.multiply(camber.matrix);
        }
        cornerHubOffset.makeTranslation(-hubs[k * 3], -hubs[k * 3 + 1], -hubs[k * 3 + 2]);
        target.multiply(cornerHubOffset);
    }
}

/**
 * A wheel pivot's corner slot: fl 0, fr 1, rl 2, rr 3 (the contract's part
 * order), from its key, else from axle and side (+1 = the driver's left, +X).
 *
 * @param {{key?: string, axle?: string, side?: number}} wheel
 * @returns {number} −1 for an unknown wheel
 */
function cornerIndex(wheel) {
    switch (wheel.key) {
        case 'fl':
            return 0;
        case 'fr':
            return 1;
        case 'rl':
            return 2;
        case 'rr':
            return 3;
        default:
            if (wheel.axle === 'front') {
                return wheel.side > 0 ? 0 : 1;
            }
            if (wheel.axle === 'rear') {
                return wheel.side > 0 ? 2 : 3;
            }
            return -1;
    }
}

// ── Tyres ────────────────────────────────────────────────────────────────

/**
 * The P26 tyre: 'car-wheel'. One closed mesh per wheel (tyre, rim flange,
 * cover, ring, nut, barrel), zoned by aPadok.a (tyre_zone_ids; never by
 * radius alone: the inboard face reuses the outboard radii), coloured from
 * tyre_palettes[key] with the compound band in uCompound (the palette's
 * compound dry, intermediate green when wet), finished per zone from
 * tyre_finish (the rim flange satin metal; cover, ring and nut with a thin
 * coat on desktop). Wet rubber: albedo ×0.9, roughness ×0.7. No arcs or
 * bands (W4-8). Desktop MeshPhysical (the coats), phones MeshStandard.
 * Build one per axle: carWearPatches' tyre-wear patch goes on the front one.
 *
 * @param {{padok: object}} template
 * @param {CarMaterialOptions & {axle?: 'front'|'rear'}} [options]
 * @returns {THREE.MeshStandardMaterial|THREE.MeshPhysicalMaterial}
 */
export function createTyreMaterial(template, options = {}) {
    const padok = template.padok;
    const lowPower = options.lowPower === true;
    const parameters = { name: 'car-wheel', color: 0xffffff, side: THREE.FrontSide, roughness: 0.9, metalness: 0 };
    const material = lowPower
        ? new THREE.MeshStandardMaterial(parameters)
        : new THREE.MeshPhysicalMaterial({ ...parameters, clearcoat: 1, clearcoatRoughness: COAT_ROUGH_DEFAULT });
    applyEnvironment(material, options, 0.8);
    material.userData.axle = options.axle === 'rear' ? 'rear' : 'front';

    const zoneIds = padok.regions.tyre_zone_ids;
    const uWet = { value: 0 };
    const uWetFilm = { value: 0 };
    const uniforms = {
        uZone: { value: new Float32Array(TYRE_ZONES * 3) },
        uCompound: { value: new THREE.Color() },
        uWet,
        uWetFilm,
    };
    applyPatch(material, {
        name: TYRE_PATCH,
        uniforms,
        vertexHead: 'attribute vec4 aPadok;\nvarying float vPadokZone;',
        vertexMain: 'vPadokZone = aPadok.a;',
        fragmentHead: /* glsl */ `
uniform vec3 uZone[${TYRE_ZONES}];
uniform vec3 uCompound;
uniform float uWet;
uniform float uWetFilm;
varying float vPadokZone;
${tyreFinishGlsl(padok)}
vec4 padokTyreFinish = vec4(0.9, 0.0, ${glslFloat(COAT_ROUGH_DEFAULT)}, 0.0);
float padokRubber = 0.0;`,
        replace: [
            [
                'map_fragment',
                /* glsl */ `#include <map_fragment>
{
    int padokZone = int(clamp(floor(vPadokZone * 8.0 + 0.5), 0.0, ${glslFloat(TYRE_ZONES - 1)}));
    padokTyreFinish = PADOK_TYRE_FINISH[padokZone];
    padokRubber = (padokZone == ${zoneIds.rubber} || padokZone == ${zoneIds.compound}) ? 1.0 : 0.0;
    diffuseColor.rgb *= padokZone == ${zoneIds.compound} ? uCompound : uZone[padokZone];
    if (uWet > 0.0) {
        diffuseColor.rgb *= 1.0 - ${glslFloat(1 - WET.tyreAlbedo)} * uWet * padokRubber;
    }
}`,
            ],
            [
                'roughnessmap_fragment',
                /* glsl */ `#include <roughnessmap_fragment>
roughnessFactor = padokTyreFinish.x;
if (uWet > 0.0) {
    roughnessFactor *= 1.0 - (${glslFloat(1 - WET.tyreRoughness)} + ${glslFloat(WET.tyreRoughness - WET.filmTyreRoughness)} * uWetFilm) * uWet * padokRubber;
}`,
            ],
            ['metalnessmap_fragment', '#include <metalnessmap_fragment>\nmetalnessFactor = padokTyreFinish.w;'],
            [
                'lights_physical_fragment',
                /* glsl */ `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
    material.clearcoat *= padokTyreFinish.y;
    material.clearcoatRoughness = min(max(padokTyreFinish.z, 0.0525) + geometryRoughness, 1.0);
#endif`,
            ],
        ],
    });
    states.set(material, {
        kind: 'tyre',
        paletteKey: null,
        uWet,
        uWetFilm,
        uniforms,
        padok,
        dryCompound: new THREE.Color(),
        compoundOverride: null,
    });
    setCarPalette([material], template, options.paletteKey ?? 'padok');
    return material;
}

// ── Stock materials ──────────────────────────────────────────────────────

/**
 * Cockpit bead and headrest: the livery's trim colour (#24262B), rough 0.8.
 *
 * @param {{padok: object}} template
 * @param {CarMaterialOptions} [options]
 * @returns {THREE.MeshStandardMaterial}
 */
export function createTrimMaterial(template, options = {}) {
    const material = new THREE.MeshStandardMaterial({ name: 'car-trim', side: THREE.FrontSide, roughness: 0.8, metalness: 0 });
    applyEnvironment(material, options, 1);
    states.set(material, { kind: 'trim', paletteKey: null, padok: template.padok });
    setCarPalette([material], template, options.paletteKey ?? 'padok');
    return material;
}

/**
 * Mirror glass (W5-6 A): a dark-tinted mirror of the scene's environment
 * map (MIRROR; the colour is set by setCarPalette). No render-to-texture
 * here; the UVs are already 0–1 per glass (E27) for one later.
 *
 * @param {{padok: object}} template
 * @param {CarMaterialOptions} [options]
 * @returns {THREE.MeshStandardMaterial}
 */
export function createGlassMaterial(template, options = {}) {
    const material = new THREE.MeshStandardMaterial({ name: 'car-glass', side: THREE.FrontSide, roughness: MIRROR.roughness, metalness: 1 });
    applyEnvironment(material, options, MIRROR.envIntensity * (options.lowPower === true ? MIRROR.phoneEnv : MIRROR.desktopEnv));
    states.set(material, { kind: 'glass', paletteKey: null, padok: template.padok });
    setCarPalette([material], template, options.paletteKey ?? 'padok');
    return material;
}

/**
 * Tier R (W4-6): one stock vertex-colour material for every mesh of a car,
 * on rescueGeometry clones that carry the decoded colours × AO. No custom
 * shader: the rescue tier exists because one failed.
 *
 * @param {CarMaterialOptions} [options]
 * @returns {THREE.MeshStandardMaterial}
 */
export function createRescueMaterial(options = {}) {
    const material = new THREE.MeshStandardMaterial({
        name: 'car-rescue',
        vertexColors: true,
        side: THREE.FrontSide,
        roughness: 0.45,
        metalness: 0,
    });
    applyEnvironment(material, options, PAINT_ENV_INTENSITY);
    states.set(material, { kind: 'rescue', paletteKey: null });
    return material;
}

/**
 * The onboard 'ghost' halo pillar: translucent, no depth write (the post
 * chain reads scene depth: the world behind stays sharp and the ghost
 * crisp), the paint's prow colour (the pillar is all prow), more opaque at
 * grazing angles. It shares the paint's uWet, so setCarWet on the paint wets
 * it too. Set its mesh's renderOrder to HALO_GHOST_ORDER. With the halo
 * lacquer (setHaloLacquer) the column fades into its boot above `footY`.
 *
 * @param {THREE.Material} paint  A createPaintMaterial result
 * @param {number} [footY]  The shell's lowest point (m, the pillar mesh's frame): where its boot ends
 * @returns {THREE.MeshStandardMaterial}
 */
export function makeHaloGhostMaterial(paint, footY = GHOST_NO_FOOT) {
    const paintState = states.get(paint);
    const material = new THREE.MeshStandardMaterial({
        name: 'car-halo-ghost',
        roughness: GHOST_ROUGHNESS,
        metalness: GHOST_METALNESS,
        transparent: true,
        opacity: HALO_GHOST_OPACITY,
        depthWrite: false,
        side: THREE.FrontSide,
    });
    material.envMap = paint.envMap ?? null;
    if (paint.envMapRotation) {
        material.envMapRotation.copy(paint.envMapRotation);
    }
    material.envMapIntensity = paint.envMapIntensity ?? 1;
    material.userData.ownEnv = true;
    const uWet = paintState?.uWet ?? { value: 0 };
    const uGhostFoot = { value: GHOST_NO_FOOT };
    applyPatch(material, {
        name: HALO_GHOST_PATCH,
        uniforms: { uWet, uGhostFoot },
        vertexHead: 'varying float vGhostY;',
        vertexMain: 'vGhostY = position.y;',
        fragmentHead: 'uniform float uWet;\nuniform float uGhostFoot;\nvarying float vGhostY;',
        replace: [
            [
                'opaque_fragment',
                /* glsl */ `diffuseColor.a = clamp(diffuseColor.a * mix(1.9, 0.8, abs(dot(normal, normalize(vViewPosition)))), 0.0, 1.0);
diffuseColor.a = mix(1.0, diffuseColor.a, smoothstep(uGhostFoot, uGhostFoot + ${glslFloat(GHOST_FOOT_RAMP)}, vGhostY));
#include <opaque_fragment>`,
            ],
            [
                'roughnessmap_fragment',
                /* glsl */ `#include <roughnessmap_fragment>
if (uWet > 0.0) {
    roughnessFactor = mix(roughnessFactor, ${glslFloat(WET.matteRoughness)}, uWet);
    diffuseColor.rgb *= 1.0 - ${glslFloat(1 - WET.paintAlbedo)} * uWet;
}`,
            ],
        ],
    });
    states.set(material, { kind: 'ghost', paletteKey: null, uWet, uGhostFoot, footY, padok: paintState?.padok ?? null });
    if (paintState?.padok && paintState.paletteKey) {
        setCarPalette([material], { padok: paintState.padok }, paintState.paletteKey);
    }
    return material;
}

// ── Setters (scene setup, never per frame) ───────────────────────────────

/**
 * Writes a livery into car materials made here: the paint's slots, inks,
 * metal and full lamp colours and satin factor; the tyres' zones and dry
 * compound; the trim, mirror glass and ghost colours. Uniform writes only:
 * the program does not change. Other materials are skipped.
 *
 * @param {Iterable<THREE.Material>} materials
 * @param {{padok: object}} template
 * @param {string} paletteKey
 */
export function setCarPalette(materials, template, paletteKey) {
    const padok = template.padok;
    const palette = paletteOf(padok, paletteKey);
    const livery = padok.regions.liveries[paletteKey] ?? {};
    for (const material of materials) {
        const state = states.get(material);
        if (!state) {
            continue;
        }
        state.paletteKey = paletteKey;
        switch (state.kind) {
            case 'paint': {
                const u = state.uniforms;
                slotNames(padok).forEach((slot, id) => writeLinear(palette[slot], u.uSlot.value, id * 3));
                const inks = inksOf(padok, paletteKey);
                writeLinear(inks.r, u.uInk.value, 0);
                writeLinear(inks.g, u.uInk.value, 3);
                writeLinear(inks.b, u.uInk.value, 6);
                lightColours(padok).forEach((hex, id) => writeLinear(hex, u.uLightColour.value, id * 3));
                const metal = padok.regions.metal[paletteKey];
                writeLinear(metal.steel, u.uMetal.value, 0);
                writeLinear(metal.heat, u.uMetal.value, 3);
                writeLinear(metal.soot, u.uMetal.value, 6);
                u.uSatinMul.value = livery.satinMul ?? 1;
                break;
            }
            case 'tyre': {
                const zones = padok.regions.tyre_palettes[paletteKey];
                tyreZoneNames(padok).forEach((zone, id) => writeLinear(zones[zone], state.uniforms.uZone.value, id * 3));
                if (state.compoundOverride === null) {
                    state.dryCompound.set(zones.compound);
                }
                updateCompound(state);
                break;
            }
            case 'trim':
                material.color.set(livery.trim ?? palette.carbon);
                break;
            case 'glass': {
                // MIRROR: the hue (linear) at luminance reflectance × tint, plus grey for the rest.
                const hue = livery.glass ?? palette.tcam;
                material.color
                    .set(hue)
                    .multiplyScalar((MIRROR.reflectance * MIRROR.tint) / relativeLuminance(hue))
                    .addScalar(MIRROR.reflectance * (1 - MIRROR.tint));
                break;
            }
            case 'ghost':
                material.color.set(palette.prow);
                break;
            default:
                break;
        }
    }
}

/**
 * Wets or dries every car material made here (paint, its ghost pillar,
 * tyres): uWet, and the tyres' compound eases to intermediates. Others
 * (procedural, hologram, stock) are skipped. On the weather switch, not per frame.
 *
 * @param {Iterable<THREE.Material>} materials
 * @param {number} amount  0 dry … 1 wet
 */
export function setCarWet(materials, amount) {
    const wet = Math.min(1, Math.max(0, amount));
    for (const material of materials) {
        const state = states.get(material);
        if (!state?.uWet) {
            continue;
        }
        state.uWet.value = wet;
        if (state.kind === 'tyre') {
            updateCompound(state);
        }
    }
}

/**
 * The halo lacquer (E40, D2/D11): on, region 8 draws with its own finish row
 * (regions.finish_slot.halo; satin on the faces flagged 4), the paint's
 * base layer index-matched under its coat, and the ghost pillar a rough
 * dielectric fading into its boot; off, all look as before the halo had a
 * region of its own. Uniform and material scalars only: no program change.
 * Game sets it from visualsV2 (never on tier R, which has no paint program).
 *
 * @param {Iterable<THREE.Material>} materials  Paints (player and rivals) and the ghost pillar; others are skipped
 * @param {boolean} on
 */
export function setHaloLacquer(materials, on) {
    for (const material of materials) {
        const state = states.get(material);
        if (state?.kind === 'paint') {
            state.uniforms.uHaloLacquer.value = on ? 1 : 0;
        } else if (state?.kind === 'ghost') {
            material.roughness = on ? GHOST_LACQUER_ROUGHNESS : GHOST_ROUGHNESS;
            material.metalness = on ? GHOST_LACQUER_METALNESS : GHOST_METALNESS;
            state.uGhostFoot.value = on ? state.footY : GHOST_NO_FOOT;
        }
    }
}

/**
 * The P7 wet film (ultra-specs §5; applyPaintWetPatch) on paints and tyres:
 * on, the film; off, the pre-P7 wet look. Uniform writes only. Game sets it
 * from visualsV2: the player and the rivals, on phones the player only.
 *
 * @param {Iterable<THREE.Material>} materials
 * @param {boolean} on
 */
export function setWetFilm(materials, on) {
    for (const material of materials) {
        const film = states.get(material)?.uWetFilm;
        if (film) {
            film.value = on ? 1 : 0;
        }
    }
}

/** Intermediate green, linear (the wet compound). */
const INTERMEDIATE_LINEAR = new THREE.Color(TYRE_COMPOUNDS.intermediate);

/**
 * The dry compound colour of these tyre materials (a TYRE_COMPOUNDS value),
 * or null for the palette's own compound band. A wet track still shows
 * intermediates.
 *
 * @param {Iterable<THREE.Material>} materials
 * @param {number|THREE.Color|null} colour
 */
export function setTyreCompound(materials, colour) {
    for (const material of materials) {
        const state = states.get(material);
        if (state?.kind !== 'tyre') {
            continue;
        }
        if (colour === null) {
            state.compoundOverride = null;
            state.dryCompound.set(state.padok.regions.tyre_palettes[state.paletteKey].compound);
        } else {
            state.compoundOverride = colour;
            state.dryCompound.set(colour);
        }
        updateCompound(state);
    }
}

/**
 * @param {{uniforms: {uCompound: {value: THREE.Color}}, dryCompound: THREE.Color, uWet: {value: number}}} state
 */
function updateCompound(state) {
    state.uniforms.uCompound.value.copy(state.dryCompound).lerp(INTERMEDIATE_LINEAR, state.uWet.value);
}

/**
 * The live uniforms of a car material made here (selftests, the rescue
 * swap): the kind, palette, uWet and the patch uniforms.
 *
 * @param {THREE.Material} material
 * @returns {{kind: string, paletteKey: string|null, uWet?: {value: number}, uniforms?: object, corner?: CornerUniforms|null}|null}
 */
export function carMaterialState(material) {
    return states.get(material) ?? null;
}
