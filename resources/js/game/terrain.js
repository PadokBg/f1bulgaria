/**
 * Теренът до хоризонта: една непрекъсната, леко вълнообразна, ТЕКСТУРИРАНА
 * повърхност, която тръгва от банкета и стига до мъглата без ръб и без
 * цветова стъпка — първият стълб на „Slow Roads" усещането.
 *
 * Три неща живеят тук и никъде другаде:
 *
 *   1. Семплерът (createTerrainSampler): височинна мрежа, ОБЩА за терена,
 *      дърветата, сградите и ориентирите. Всеки, който „стъпва на земята",
 *      чете нея — иначе обектите четат непрекъснатата функция, а мрежата само
 *      възлите ѝ, и дърво между два възела виси или потъва с метри.
 *   2. Теренният меш (buildTerrain): вътрешна равномерна мрежа върху възлите
 *      на семплера + външни „пръстени" с растящи клетки до ~3 km отвъд
 *      трасето. Пръстените заменят старата хоризонтна плоскост: тя стоеше на
 *      едно ниво под целия терен и на хълмисти писти (Спа, Шпилберг) теренът
 *      завършваше с десетки метри скала над нея, а цветът ѝ (base×0.72)
 *      правеше тъмен пръстен на ~700 m. Сега външният ръб слиза плавно към
 *      groundLevel на дължина 2.4 km (под 5° и на Спа) — един draw call, без
 *      шев и без втори материал.
 *   3. The ground's colour, in the vertex colours (step 7 W6; the terrain
 *      wears no map): the palette base/accent in large soft patches, by the
 *      road the verge's colour or, on a street circuit, the city's grey, a dark
 *      floor under the dense woods, at night the NIGHT_GROUND falloff. A phone
 *      takes the sky's light on it in one colour, meanColor.
 *
 * Семплерът НИКОГА не се чете от симулацията (sim.js смята повърхността от
 * track.ys) — всичко тук е презентация и не влияе на времената.
 */

import * as THREE from 'three';
import { surfaceTierFor } from './surfaceShader.js';

// Синхронизирани с mesh.js — теренът и банкетът трябва да се снаждат.
const RUNOFF_DROP = 0.035;
const RUNOFF_WIDTH = 8;
const SKIRT_WIDTH = 5;
const Y_GRASS = -0.12;

/** Колко навън от трасето (от bounding box-а му) стига вътрешната мрежа. */
const MARGIN = 700;

/**
 * Външните пръстени: отстояние на всеки ред върхове отвъд MARGIN. Клетките
 * растат геометрично — далечните са в пълна мъгла и не носят детайл, а
 * последният пръстен (2.8 km отвъд полето, ≥ 3.5 km от всяка точка на
 * трасето) е отвъд camera.far (2200 m) откъдето и да гледаш.
 */
const OUTER_RINGS = [45, 130, 300, 600, 1000, 1500, 2100, 2800];

/** Дължина на спускането от ръба на полето към groundLevel, метри. */
const OUTER_FADE = 2400;

/**
 * Целева клетка на вътрешната мрежа, метри. Сама по себе си резолюцията не
 * е еднаква за всички писти: Джеда е 2.8 km дълга и 0.6 km широка — при
 * фиксиран брой клетки на ос тя би получила 30 m × 14 m правоъгълници.
 */
/**
 * Construction-time целева клетка на вътрешната мрежа. Auto/High пазят
 * досегашните 20 m; Ultra 18 m е ~23% повече клетки/върхове по площ, докато
 * Low/Medium действително строят по-рядък меш. RES_MIN/RES_MAX продължават да
 * ограничават необичайно тесни или дълги писти. lowPower винаги остава на
 * старите 26 m независимо от ръчния quality избор.
 *
 * | profile   | cell target |
 * |-----------|------------:|
 * | low       |        30 m |
 * | medium    |        24 m |
 * | auto/high |        20 m |
 * | ultra     |        18 m |
 * | lowPower  |        26 m |
 */
const CELL_TARGET = Object.freeze({ low: 30, medium: 24, high: 20, ultra: 18, lowPower: 26 });
const RES_MIN = 60;
const RES_MAX = 200;

/**
 * @param {{lowPower?: boolean, quality?: object}} options
 * @returns {'low'|'medium'|'high'|'ultra'|'lowPower'}
 */
function terrainQualityProfile(options) {
    if (options.lowPower === true) {
        return 'lowPower';
    }
    if (options.quality?.csmQuality === 'ultra' || options.quality?.ao === true) {
        return 'ultra';
    }
    if (options.quality?.csmQuality === 'low') {
        return 'low';
    }
    if (options.quality?.csmQuality === 'medium') {
        return 'medium';
    }

    return 'high';
}

/**
 * Колко под нивото на банкета стои базата на терена. Клетките са ~20 m, а
 * вержът следва профила точно — билинейната грешка по гребени и в завои е
 * десетина сантиметра, а днешният верж (спад от осевата, не от ръба) е с
 * половин ширина × 0.035 по-ниско от метричния. 0.45 покрива и двете, без
 * теренът да пробива, и без видима стъпка на 8 m от асфалта.
 */
const TERRAIN_SINK = 0.45;

/**
 * Step 7 W6: how far under the road and the verge clearRoad keeps the
 * ground, metres. It checks every half row and metre; ten centimetres there
 * leave more than four everywhere between the checks (ground-road-selftest).
 */
const ROAD_CLEAR = 0.1;

/** The same where the land climbs beside the road (CLIMB_FROM): its steeper cells rise farther between two checks. */
const BANK_CLEAR = 0.14;

/** How easily clearRoad moves a node: half as easily this far from the centreline, metres, and hardly at all twice as far. */
const ROAD_EASE = 8;

/** The bank of a water bed that names none, metres. */
const BED_BANK = 40;

/** How far under its water a bed's bottom lies, metres. */
const BED_DEPTH = 2.5;

/**
 * Night ground (step 7 C1.1). The night preset lights the whole world evenly
 * (the hemisphere fill and the directional "floodlight"), so the sand glowed
 * from the asphalt to the horizon, 1.5–7× brighter than the floodlit road.
 * Floodlights light the road and the first metres beside it; the land beyond
 * is dark. The ground's vertex colour is multiplied by a falloff of the
 * distance from the asphalt edge: build-time data, so no tier compiles
 * anything new and R's shader text is unchanged. mesh.js applies the same
 * falloff to the verge's vertex colours, so verge and terrain meet without
 * a step.
 *
 * value(e) = clamp(at10 · exp(−(e − 10) / length), floor, 1), e in metres
 * beyond the asphalt edge. One curve for every session: the pre-wave road
 * reads at the visuals-v2 road's level at night (NIGHT_ROAD_GAIN).
 * Acceptance (W1 ENV-C, both flag states, desktop and phone): the track is
 * at least as bright as the ground 30 m out, and the ground 60 m out is at
 * most half the track's luma.
 */
export const NIGHT_GROUND = Object.freeze({ at10: 0.35, length: 23, floor: 0.03 });

/**
 * The same beside the visuals-v2 road (W7N): its floodlight (nightFlood.js) made the road three times as bright, and the
 * old curve left it alone in the dark. On television the light of the masts lies on 40 to 60 m of land beside the road and
 * falls off softly; only far behind it is dark. Photosensitivity: nothing beyond the verge comes to 0.09 in relative
 * luminance on the screen, so no dark post before it reaches the meter's step of 0.1. `street`: the paving behind the
 * walls of a street circuit, seen through the fence.
 */
export const NIGHT_GROUND_LIT = Object.freeze({
    open: Object.freeze({ at10: 0.64, length: 60, floor: 0.16 }),
    street: Object.freeze({ at10: 0.72, length: 50, floor: 0.16 }),
});

/**
 * Night, the pre-wave road (visuals v2 off, and the rescue tier R): mesh.js
 * multiplies the asphalt's flat colour (0x35353b, tuned for the sun) by this.
 * Under the night preset's even light that road read at luma 9–25, a few
 * levels over the grade's navy shadow lift on desktop, so road and ground
 * merged (W1 ENV-C: 8 of 18 desktop flag-off frames failed the acceptance,
 * with the darker ground curve this replaces). ×4 puts it at the v2 road's
 * floodlit level (desktop luma 48–64 against 45–63) and keeps the track the
 * brightest ground from 4 m out (×3 left the ground 15 m out brighter at
 * Losail and Yas Marina). Material colour only: no program on any tier.
 */
export const NIGHT_ROAD_GAIN = 4;

/**
 * Where the terrain starts to show beyond the verge, metres from the asphalt
 * edge: `verge` within mesh.js RUNOFF_WIDTH plus its buried skirt, `street`
 * where the short street verge (mesh.js STREET_VERGE, flat plus skirt) ends
 * behind the wall of a streetWalls circuit. Terrain vertices nearer the road
 * sit under the verge: they take this distance's value, so the 20–30 m cells
 * never interpolate the full brightness of a hidden vertex outwards, and the
 * verge's falloff meets the terrain's where the verge ends.
 */
export const NIGHT_GROUND_START = Object.freeze({ verge: 10, street: 4 });

/** W6.1 (pulled into W1 for the night street circuits): the city's grey by the road, sRGB. */
const URBAN_GREY = 0x6e6e69;

/**
 * The same by day (step 7 W6 G1): a darker paving, which on screen stays under
 * the luminance at which the street fence's wire flashes against it (0.12).
 */
const URBAN_PAVING = 0x62605a;

/** The urban grey gives way to the circuit's own ground by this distance from the asphalt edge, metres. */
export const URBAN_REACH = 60;

/** mesh.js GRASS_TEXTURE_MEAN (ground-road-selftest holds the two equal): × grassTint it is the verge's colour. */
export const GRASS_MEAN = 0x606c3c;

/**
 * Step 7 W6 G2, by day: the land wears the verge's colour this far beyond the
 * asphalt edge, metres, and only its own from VERGE_GONE on. The verge's skirt
 * dips under the ground at 8–13 m, and the ground's nodes stand 18–30 m apart:
 * a shorter blend would leave a step at that seam. At night the lit sand by
 * the road stays sand.
 */
export const VERGE_KEPT = 14;
export const VERGE_GONE = 45;

/**
 * The same seam on a phone. Its land takes the sky's light, more than half of
 * all it gets by day, in ONE colour (sampler.meanColor, atmosphere.js
 * setTerrainFill), so the vertices alone cannot close the seam: that colour
 * lies no farther than this from the verge's, in the green channel (in
 * luminance at most 0.03, whatever the sky's share is).
 */
const FILL_GAP = 0.025;

/** G2: the soft patches of the land, metres across, and their swing in linear luminance. */
const PATCH_METRES = 60;
const PATCH_SWING = 0.02;

/**
 * G2: the floor of the dense woods, sRGB: brown and dark under the crowns,
 * where vegetation.js fills the forest (its FOREST_FILL density, noise and
 * cleared start straight; ground-road-selftest holds the two together). The
 * woods begin where its trees do, metres beyond the asphalt edge: at WOOD_FROM,
 * or behind the setback of its FOLIAGE_GUARD, [desktop, phone]. WOOD_BAND is
 * the same for the guard's segments, a tier (0 desktop, 1 phone) and lap metres.
 */
const WOOD_FLOOR = 0x2f3121;
const WOOD_SHARE = 0.5;
const WOOD_MIN_DENSITY = 1.8;
const WOOD_FROM = 13;
const WOOD_SETBACK = { red_bull_ring: [44, 99], spa: [44, 69], suzuka: [44, 69] };
const WOOD_BAND = {
    monza: { tier: 1, from: 1230, to: 1420, setback: 44 },
    spa: { tier: 0, from: 2160, to: 2850, setback: 69 },
    villeneuve: { tier: 1, from: 3400, to: 4100, setback: 69 },
};
const WOOD_START_CLEAR = 80;

/**
 * Whether the session draws the visuals-v2 road (phase 3): the flag is on
 * and the surface tier is not rescue. Mirrors mesh.js `phase3`.
 *
 * @param {{lowPower?: boolean, quality?: object|null, visualsV2?: boolean}} options
 * @returns {boolean}
 */
export function v2Road(options) {
    return options.visualsV2 === true && surfaceTierFor({ lowPower: options.lowPower === true, quality: options.quality ?? null }) !== 'R';
}

/**
 * The night falloff of the ground's brightness (see NIGHT_GROUND).
 *
 * @param {number} edgeDistance Metres beyond the asphalt edge (negative on the road)
 * @param {{at10: number, length: number, floor: number}} curve NIGHT_GROUND
 * @returns {number} Multiplier 0..1 on the ground's colour
 */
export function nightGroundFade(edgeDistance, curve) {
    const value = curve.at10 * Math.exp(-(edgeDistance - 10) / curve.length);

    return value > 1 ? 1 : value < curve.floor ? curve.floor : value;
}

/**
 * The night falloff on the verge ribbon's vertex colours (mesh.js
 * buildVerge): per vertex e = |aLateral| − aHalfWidth, the neutral colour
 * × nightGroundFade(e). Build time, once; the verge then meets the terrain
 * (which starts where its skirt ends) at the same brightness. The floodlight
 * on its first metres (nightFlood.js `edge`) is gone 2 m before that.
 *
 * @param {THREE.BufferGeometry} geometry With color, aLateral and aHalfWidth (mesh.js ribbonGeometry)
 * @param {{at10: number, length: number, floor: number}} curve nightGroundCurve()
 * @param {number} [edge] nightFlood.js `edge`: × this at the asphalt's edge
 * @param {number} [reach] …and × 1 from here, metres from the edge
 */
export function fadeVergeForNight(geometry, curve, edge = 1, reach = NIGHT_GROUND_START.verge - 2) {
    const colors = geometry.getAttribute('color');
    const lateral = geometry.getAttribute('aLateral');
    const half = geometry.getAttribute('aHalfWidth');
    if (!colors || !lateral || !half) {
        return;
    }
    for (let v = 0; v < colors.count; v++) {
        const beyond = Math.abs(lateral.getX(v)) - half.getX(v);
        const k = nightGroundFade(beyond, curve) * (1 + (edge - 1) * Math.min(1, Math.max(0, 1 - beyond / reach)));
        colors.setXYZ(v, colors.getX(v) * k, colors.getY(v) * k, colors.getZ(v) * k);
    }
    colors.needsUpdate = true;
}

/**
 * The night curve of a circuit's ground, or null by day: NIGHT_GROUND_LIT
 * beside the visuals-v2 road on every tier, NIGHT_GROUND beside the pre-wave one.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{lowPower?: boolean, quality?: object|null, visualsV2?: boolean}} [options] The track meshes' shared options
 * @returns {{at10: number, length: number, floor: number}|null}
 */
export function nightGroundCurve(circuit, options = {}) {
    if (circuit.atmosphere?.night !== true) {
        return null;
    }

    return v2Road(options) ? NIGHT_GROUND_LIT[circuit.streetWalls === true ? 'street' : 'open'] : NIGHT_GROUND;
}

/**
 * The multiplier on the asphalt's flat colour (mesh.js buildTrackMeshes):
 * NIGHT_ROAD_GAIN at night on the pre-wave road, 1 otherwise (by day, and
 * on the visuals-v2 road, whose maps carry its own level).
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{lowPower?: boolean, quality?: object|null, visualsV2?: boolean}} options The track meshes' shared options
 * @returns {number}
 */
export function nightRoadGain(circuit, options = {}) {
    return circuit.atmosphere?.night === true && !v2Road(options) ? NIGHT_ROAD_GAIN : 1;
}

/**
 * Настройки на релефа по вид терен — това, което circuit.look.terrain
 * презаписва поле по поле. `scale` умножава дължините на вълните на шума
 * (340/110/34 m), `ridged` прави първата октава с остри гребени
 * (1 − |2n − 1|: алпийски ридове, дюни), `relief` умножава амплитудата на
 * пистата, `stretch` разтяга шума по X (дюни, успоредни на брега).
 *
 * @type {Readonly<Record<'grass'|'sand'|'mixed', {scale: number, ridged: boolean, relief: number, stretch: number}>>}
 */
export const TERRAIN_DEFAULTS = Object.freeze({
    grass: Object.freeze({ scale: 1, ridged: false, relief: 1, stretch: 1 }),
    // Пустинята е почти равна: рядка ниска дюна, дълги вълни.
    sand: Object.freeze({ scale: 1.4, ridged: false, relief: 0.6, stretch: 1 }),
    // Пясък с трева (Зандвоорт): къси остри дюни.
    mixed: Object.freeze({ scale: 0.6, ridged: true, relief: 1, stretch: 1.4 }),
});

/**
 * By slug, what circuit.look.terrain does not say (the look's own field wins).
 *
 * @type {Readonly<Record<string, Partial<{kind: 'grass'|'sand'|'mixed', scale: number, ridged: boolean, relief: number, stretch: number}>>>}
 */
const FALLBACK_BY_SLUG = Object.freeze({
    zandvoort: { stretch: 1.8 },
});

/**
 * @typedef {object} TerrainLook
 * @property {'grass'|'sand'|'mixed'} kind
 * @property {number} scale
 * @property {boolean} ridged
 * @property {number} relief
 * @property {number} stretch
 */

/**
 * Разрешава вида и релефа на терена: circuit.look.terrain → резерв по slug →
 * TERRAIN_DEFAULTS за вида. Всеки консуматор чете look през това, за да
 * получи едни и същи стойности (текстурен сет, тон, релеф).
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {TerrainLook}
 */
export function resolveTerrainLook(track, circuit) {
    const look = { kind: 'grass', ...FALLBACK_BY_SLUG[track.slug], ...circuit.look?.terrain };

    return { ...TERRAIN_DEFAULTS[look.kind], ...look };
}

/**
 * Нивото на далечното поле — същата формула като старата хоризонтна плоскост
 * (mesh.js buildGround): под най-ниската точка на трасето, спуснатия ръб на
 * банкета и най-ниските падини на релефа. Пази се като обща референция за
 * фона (backdrop) и подпорите извън мрежата.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {number}
 */
export function groundLevel(track, circuit) {
    const { ys, count } = track;
    let minY = Infinity;
    for (let i = 0; i < count; i++) {
        if (ys[i] < minY) {
            minY = ys[i];
        }
    }

    const amplitude = (circuit.terrain?.amplitude ?? 8) * resolveTerrainLook(track, circuit).relief;

    return minY - RUNOFF_WIDTH * RUNOFF_DROP - 1.4 - amplitude * 0.35;
}

/**
 * Височината на земята под подпора на ред i със странично отместване offset
 * (по нормалата): в обхвата на банкета — точната формула на вержа, отвъд него
 * — семплерът. Една функция за купчините гуми, стълбовете, маршалските
 * постове и табелите, за да не „висят" на хълмиста писта.
 *
 * @param {import('./track.js').Track} track
 * @param {TerrainSampler} sampler
 * @param {number} i Индекс на реда (wrap по модул)
 * @param {number} offset Метри по нормалата, със знак
 * @returns {number}
 */
export function groundY(track, sampler, i, offset) {
    const { xs, ys, zs, nx, nz, halfWidths, bankSlope, count } = track;
    const k = ((i % count) + count) % count;
    const half = halfWidths[k];
    const abs = Math.abs(offset);

    if (abs <= half + RUNOFF_WIDTH) {
        return ys[k] + Y_GRASS - Math.max(0, abs - half) * RUNOFF_DROP - offset * bankSlope[k];
    }

    return sampler.heightAt(xs[k] + nx[k] * offset, zs[k] + nz[k] * offset);
}

/**
 * @typedef {object} TerrainSampler
 * @property {(x: number, z: number) => number} heightAt   Билинейна височина (вкл. външното спускане)
 * @property {(x: number, z: number) => number} drawnHeightAt The land as buildTerrain draws it: for whatever has to touch what one sees (house corners, trunks)
 * @property {(x: number, z: number) => number} edgeDistAt  Разстояние до ръба на асфалта (dist − полуширина), метри
 * @property {(x: number, z: number) => number} woodAt     How dense a wood stands there, 0..1 (WOOD_FLOOR; 0 off the forest circuits)
 * @property {number} centerX
 * @property {number} centerZ
 * @property {number} sizeX   Ширина на вътрешната мрежа (bbox + 2·margin)
 * @property {number} sizeZ
 * @property {number} resX    Брой клетки по X
 * @property {number} resZ
 * @property {THREE.Color|null} vergeColor The verge's colour where the land meets it in the open by day, else null (linear)
 * @property {THREE.Color} meanColor The land's one colour for the phone's sky fill (linear): the palette's mean, held near vergeColor (FILL_GAP)
 * @property {TerrainLook} look
 */

/**
 * Прекомпютва мрежата на терена веднъж. Вътре в полето — билинейно по
 * възлите; извън него — ръбовата височина, спусната към groundLevel с
 * разстоянието (същата функция строи и външните пръстени на меша, така че
 * фонът и подпорите отвъд полето стъпват точно на повърхността).
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{lowPower?: boolean, quality?: object}} [options]
 * @returns {TerrainSampler}
 */
export function createTerrainSampler(track, circuit, options = {}) {
    const { xs, zs, count } = track;
    const look = resolveTerrainLook(track, circuit);

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
        minX = Math.min(minX, xs[i]);
        maxX = Math.max(maxX, xs[i]);
        minZ = Math.min(minZ, zs[i]);
        maxZ = Math.max(maxZ, zs[i]);
    }

    const margin = MARGIN;
    const sizeX = maxX - minX + margin * 2;
    const sizeZ = maxZ - minZ + margin * 2;
    const centerX = (minX + maxX) / 2;
    const centerZ = (minZ + maxZ) / 2;
    const cell = CELL_TARGET[terrainQualityProfile(options)];
    const resX = clampInt(Math.round(sizeX / cell), RES_MIN, RES_MAX);
    const resZ = clampInt(Math.round(sizeZ / cell), RES_MIN, RES_MAX);
    const nX = resX + 1;
    const nZ = resZ + 1;
    const x0 = centerX - sizeX / 2;
    const z0 = centerZ - sizeZ / 2;
    const x1 = x0 + sizeX;
    const z1 = z0 + sizeZ;
    const stepX = sizeX / resX;
    const stepZ = sizeZ / resZ;
    const halfExtentX = (maxX - minX) / 2;
    const halfExtentZ = (maxZ - minZ) / 2;
    const level = groundLevel(track, circuit);
    const amplitude = (circuit.terrain?.amplitude ?? 8) * look.relief;
    const climb = circuit.terrain?.climb ?? 0;
    const rampNear = circuit.terrain?.rampNear ?? 60;
    const rampFar = circuit.terrain?.rampFar ?? 220;

    const heights = new Float32Array(nX * nZ);
    const dists = new Float32Array(nX * nZ);
    const edges = new Float32Array(nX * nZ);
    const woods = circuit.look?.treeDensity >= WOOD_MIN_DENSITY ? new Float32Array(nX * nZ) : null;
    const woodTier = options.lowPower ? 1 : 0;
    const woodSetback = WOOD_SETBACK[track.slug]?.[woodTier] ?? WOOD_FROM;
    const woodBand = WOOD_BAND[track.slug]?.tier === woodTier ? WOOD_BAND[track.slug] : null;
    const pit = track.pitLane ?? {};
    const nearest = { dist: 0, half: 0, base: 0, row: 0 };
    const reachBuffer = new Int32Array((count >> 1) + 1);

    for (let iz = 0; iz < nZ; iz++) {
        for (let ix = 0; ix < nX; ix++) {
            const x = x0 + ix * stepX;
            const z = z0 + iz * stepZ;
            trackBaseAt(track, x, z, nearest, reachBuffer, climb);

            // Релефът гасне към ръба на полето, за да няма какво да „пада" в
            // спускането отвъд него (ръбът е равен на нивото на банкета).
            const edgeDist = Math.max(0, Math.abs(x - centerX) - halfExtentX, Math.abs(z - centerZ) - halfExtentZ);
            const edgeFade = 1 - smoothstep(margin - 260, margin - 60, edgeDist);
            const ramp = smoothstep(rampNear, rampFar, nearest.dist);
            const relief = (reliefNoise(x, z, look) - 0.3) * amplitude * ramp * edgeFade;

            const node = iz * nX + ix;
            heights[node] = nearest.base + relief;
            dists[node] = nearest.dist;
            edges[node] = nearest.dist - nearest.half;
            if (woods) {
                // The start straight runs three rows past either end of the pit lane.
                const byStart = nearest.dist < WOOD_START_CLEAR && (nearest.row - pit.from + count) % count < pit.to - pit.from;
                const u = (x + 3000) / 180;
                const v = (z - 3000) / 180;
                const forest = noise2(u, v) * 0.65 + noise2(u * 2.7 + 11, v * 2.7 - 7) * 0.35;
                const along = nearest.row * track.spacing;
                const woodFrom = woodBand && along >= woodBand.from && along <= woodBand.to ? woodBand.setback : woodSetback;
                woods[node] = byStart ? 0 : smoothstep(0.4, 0.64, forest) * smoothstep(woodFrom, woodFrom + 20, edges[node]);
            }
        }
    }

    // Both before anything reads the grid, so the terrain and all that stands
    // on it take the same ground.
    const grid = { x0, z0, stepX, stepZ, nX, heights, dists };
    const beds = [...(circuit.landmark?.type === 'harbor' ? [circuit.landmark] : []), ...(circuit.waterBeds ?? [])];
    if (beds.length > 0) {
        digBeds(track, beds, grid);
    }
    clearRoad(track, grid, climb > 0 ? BANK_CLEAR : ROAD_CLEAR);

    const bilinear = (grid, x, z) => {
        const u = Math.min(resX - 1e-6, Math.max(0, (x - x0) / stepX));
        const v = Math.min(resZ - 1e-6, Math.max(0, (z - z0) / stepZ));
        const ix = Math.floor(u);
        const iz = Math.floor(v);
        const fx = u - ix;
        const fz = v - iz;

        const h00 = grid[iz * nX + ix];
        const h10 = grid[iz * nX + ix + 1];
        const h01 = grid[(iz + 1) * nX + ix];
        const h11 = grid[(iz + 1) * nX + ix + 1];

        const a = h00 + (h10 - h00) * fx;
        const b = h01 + (h11 - h01) * fx;

        return a + (b - a) * fz;
    };

    // The full verge meets the land in the open; the short one of a street circuit (mesh.js STREET_VERGE; not with a
    // harbour) ends behind the wall, out of sight. At night the lit sand stays sand. On a phone Monaco's land keeps the
    // tone of its streets: with the verge's it was a dark pit there. On desktops the street fence's wire would flash
    // against so light a land (the flash windows 500, 2,500 and 3,000 of its lap).
    const meetsVerge = !nightGroundCurve(circuit) && (circuit.streetWalls !== true || (circuit.landmark?.type === 'harbor' && options.lowPower !== true));
    const vergeColor = meetsVerge ? new THREE.Color(GRASS_MEAN).multiply(new THREE.Color(circuit.grassTint ?? 0xffffff)) : null;
    // The two ends of the palette weigh the same over the whole field (macroTone).
    const meanColor = new THREE.Color(circuit.terrain?.base ?? 0x24402a).lerp(new THREE.Color(circuit.terrain?.accent ?? 0x315233), 0.5);
    if (vergeColor) {
        meanColor.lerp(vergeColor, clamp01(1 - FILL_GAP / Math.abs(meanColor.g - vergeColor.g)));
    }

    const heightAt = (x, z) => {
        const inner = bilinear(heights, x, z);
        const outside = Math.max(0, x0 - x, x - x1, z0 - z, z - z1);
        if (outside === 0) {
            return inner;
        }

        // Отвъд полето: ръбовата височина се спуска към нивото на далечното
        // поле по дълга S-крива — под 5° и при 100 m денивелация (Спа).
        return inner + (level - inner) * smoothstep(0, OUTER_FADE, outside);
    };

    // buildTerrain cuts every cell into two triangles, from h10 to h01. Beside
    // a slope they lie metres off the bilinear surface. Nothing stands on the
    // rings beyond the field, so there the two are one.
    const drawnHeightAt = (x, z) => {
        const u = (x - x0) / stepX;
        const v = (z - z0) / stepZ;
        const ix = Math.floor(u);
        const iz = Math.floor(v);
        if (ix < 0 || iz < 0 || ix >= resX || iz >= resZ) {
            return heightAt(x, z);
        }
        const fx = u - ix;
        const fz = v - iz;
        const node = iz * nX + ix;
        const h10 = heights[node + 1];
        const h01 = heights[node + nX];

        return fx + fz <= 1
            ? heights[node] * (1 - fx - fz) + h10 * fx + h01 * fz
            : heights[node + nX + 1] * (fx + fz - 1) + h10 * (1 - fz) + h01 * (1 - fx);
    };

    return {
        sizeX,
        sizeZ,
        centerX,
        centerZ,
        resX,
        resZ,
        vergeColor,
        meanColor,
        look,
        heightAt,
        drawnHeightAt,
        edgeDistAt: (x, z) => bilinear(edges, x, z),
        woodAt: (x, z) => (woods ? bilinear(woods, x, z) : 0),
    };
}

/**
 * @typedef {object} TerrainLayer
 * @property {THREE.Group} group
 * @property {THREE.Mesh} mesh
 * @property {{terrain: THREE.Material}} materials  Материалът за applySurfaceShaders
 * @property {(dt: number, camera: THREE.Camera) => void} update
 * @property {() => void} dispose
 */

/**
 * Строи теренния меш върху възлите на семплера + външните пръстени.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {TerrainSampler} sampler
 * @param {{lowPower?: boolean, quality?: object}} [options]
 * @returns {TerrainLayer}
 */
export function buildTerrain(track, circuit, sampler, options = {}) {
    // Координатни оси: вътрешните възли на семплера + пръстените навън.
    const x0 = sampler.centerX - sampler.sizeX / 2;
    const z0 = sampler.centerZ - sampler.sizeZ / 2;
    const coordsX = axisCoords(x0, sampler.sizeX, sampler.resX);
    const coordsZ = axisCoords(z0, sampler.sizeZ, sampler.resZ);
    const nX = coordsX.length;
    const nZ = coordsZ.length;
    const vertexCount = nX * nZ;

    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);

    const base = new THREE.Color(circuit.terrain?.base ?? 0x24402a);
    const accent = new THREE.Color(circuit.terrain?.accent ?? 0x315233);
    const mixed = new THREE.Color();
    // Night: the floodlit ribbon in a dark land (NIGHT_GROUND). A street
    // circuit's ground is the city's grey by the road (W6.1), day and night.
    const nightCurve = nightGroundCurve(circuit, options);
    const urban = circuit.streetWalls === true ? new THREE.Color(nightCurve ? URBAN_GREY : URBAN_PAVING) : null;
    const verge = sampler.vergeColor;
    const floor = new THREE.Color(WOOD_FLOOR);
    // The green channel stands for the luminance: the same swing on dark grass and on pale sand.
    const swing = PATCH_SWING / base.g;
    const nightStart = circuit.streetWalls === true ? NIGHT_GROUND_START.street : NIGHT_GROUND_START.verge;

    // The light nature's floor under the trees (lightNature.js patchLand).
    const woods = options.nature?.line.ground ? new Float32Array(nX * nZ) : null;

    let v = 0;
    for (let iz = 0; iz < nZ; iz++) {
        for (let ix = 0; ix < nX; ix++, v++) {
            const x = coordsX[ix];
            const z = coordsZ[iz];
            const p = v * 3;

            positions[p] = x;
            positions[p + 1] = sampler.heightAt(x, z);
            positions[p + 2] = z;

            const edge = sampler.edgeDistAt(x, z);
            mixed.copy(base).lerp(accent, macroTone(x, z));
            mixed.multiplyScalar(1 + (noise2(x / PATCH_METRES, z / PATCH_METRES) - 0.5) * swing);
            const wood = sampler.woodAt(x, z);
            mixed.lerp(floor, WOOD_SHARE * wood);
            if (woods) {
                woods[v] = wood;
            }
            if (urban) {
                mixed.lerp(urban, 1 - smoothstep(0, URBAN_REACH, edge));
            }
            if (verge) {
                mixed.lerp(verge, 1 - smoothstep(VERGE_KEPT, VERGE_GONE, edge));
            }
            if (nightCurve) {
                mixed.multiplyScalar(nightGroundFade(Math.max(edge, nightStart), nightCurve));
            }
            mixed.toArray(colors, p);
        }
    }

    const cellsX = nX - 1;
    const cellsZ = nZ - 1;
    const indices = new Uint32Array(cellsX * cellsZ * 6);
    let t = 0;
    for (let iz = 0; iz < cellsZ; iz++) {
        for (let ix = 0; ix < cellsX; ix++) {
            const a = iz * nX + ix;
            const b = a + 1;
            const c = a + nX;
            const d = c + 1;
            // Обход обратно на часовника, гледано отгоре (+Y нагоре, +Z към
            // зрителя): нормалите сочат нагоре.
            indices[t++] = a;
            indices[t++] = c;
            indices[t++] = b;
            indices[t++] = b;
            indices[t++] = c;
            indices[t++] = d;
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    if (woods) {
        geometry.setAttribute('aWood', new THREE.BufferAttribute(woods, 1));
    }
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    // Телефон: Lambert — матова далечна повърхност без специкуларен лоб,
    // около половината фрагментна цена на Standard върху най-големия меш в
    // сцената. dithering маха 8-битовите ивици на замъгления далечен терен.
    const material = options.lowPower === true
        ? new THREE.MeshLambertMaterial({ vertexColors: true, dithering: true })
        : new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 1, dithering: true });
    material.name = 'terrain';

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'terrain';
    // Мешът е ~6 km и винаги пресича фрустума — тестът е излишен; сянка не
    // хвърля (не се вижда, а струва цял pass), но приема тази на болида.
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;

    const group = new THREE.Group();
    group.name = 'terrain-layer';
    group.add(mesh);

    return {
        group,
        mesh,
        materials: { terrain: material },

        // Теренът е статичен; методът е част от общия договор на слоевете
        // (buildX → {group, update, dispose}), за да ги обхожда интеграторът
        // еднакво.
        update() {},

        dispose() {
            geometry.dispose();
            material.dispose();
        },
    };
}

// ── Геометрични помощници ────────────────────────────────────────────────

/**
 * Координатите на една ос: външните пръстени (обърнати), вътрешните възли на
 * семплера, външните пръстени.
 *
 * @param {number} start Начало на вътрешната мрежа
 * @param {number} size Дължина на вътрешната мрежа
 * @param {number} res Брой вътрешни клетки
 * @returns {Float64Array}
 */
function axisCoords(start, size, res) {
    const rings = OUTER_RINGS.length;
    const coords = new Float64Array(res + 1 + rings * 2);
    const step = size / res;

    for (let r = 0; r < rings; r++) {
        coords[r] = start - OUTER_RINGS[rings - 1 - r];
        coords[rings + res + 1 + r] = start + size + OUTER_RINGS[r];
    }
    for (let i = 0; i <= res; i++) {
        coords[rings + i] = start + i * step;
    }

    return coords;
}

/** Прозорец по трасето, в който две точки се броят за ЕДНА секция (индекси). */
const SAME_SECTION = 40;

/** Хоризонтален радиус, в който друга секция дърпа терена под себе си, метри. */
const SECTION_REACH = 60;

/**
 * Past the verge and its skirt of a lower part of the lap the land may climb
 * again (`terrain.climb` in circuits.js, metres a metre; absent, it stays
 * down as far as SECTION_REACH). Without it Suzuka's upper leg ran 450 m long
 * six metres over the land beside it.
 */
const CLIMB_FROM = 13;

/**
 * ±редове около най-близката точка, в които вдлъбнатина на профила сваля
 * базата (≈ една клетка на мрежата при 4 m стъпка).
 */
const VALLEY_WINDOW = 5;

/**
 * „Сгъвка": ред от същата секция се брои за съсед-конкурент само ако е
 * много по-близо по права, отколкото по трасето (d < FOLD_RATIO · along).
 * На права d ≈ along и нищо не минава; в остър завой или фиба двете рамена
 * са на 30-40 m по права и на 50-160 m по трасето. Без този филтър всяка
 * точка 36 m надолу по 3 % наклон би дърпала терена под собствения си път.
 */
const FOLD_RATIO = 0.75;

/**
 * Множител на наклона на банкинга отвъд ръба на банкета, от ниската страна
 * (петата на насипа е стръмна и гасне до 50 m). При 3 билинейната хорда на
 * 20 m мрежа остава под вътрешния ръб на 18° завой. What still stands over the
 * road or the verge, clearRoad takes down.
 */
const BANK_TAIL = 3;

/**
 * Базата на терена в точка (без релефа): нивото на банкета на най-близката
 * секция на трасето, спуснато навън от ръба на асфалта, плюс наклона на
 * банкинга — и НЕ по-високо от същото за която и да е друга секция наблизо.
 *
 * Защо минимум по секции: там, където две части на трасето са една до/над
 * друга (осмицата на Сузука, старият град на Баку, фибите на Интерлагос,
 * терасите на Монако), възел, чиято най-близка точка е горната секция,
 * влачеше терена ПРЕЗ асфалта на долната с метри. Долната печели: горната
 * стои на тераса/мост, което е и реалността.
 *
 * Защо прозорец по трасето: с клетки ~20 m мрежата не може да „влезе" в
 * остра падина на профила (дъното на О Руж). Възлите край нея слизат с
 * отклонението на профила под хордата в ±VALLEY_WINDOW реда, за да не
 * стърчи билинейният терен над платното.
 *
 * Най-близката точка се търси през 2 индекса с уточняване ±2 и проекция
 * върху съседните сегменти: старото търсене през 8 индекса вземаше y на
 * най-близкия ВЪЗЕЛ и на Raidillon (18 % наклон) съседни клетки правеха
 * стъпала до самия верж.
 *
 * @param {import('./track.js').Track} track
 * @param {number} x
 * @param {number} z
 * @param {{dist: number, half: number, base: number, row: number}} out
 * @param {Int32Array} reachBuffer Скреч за индексите в обсег (≥ count / 2 + 1)
 * @param {number} climb How steeply the land rises away from a lower part of the lap (CLIMB_FROM)
 */
function trackBaseAt(track, x, z, out, reachBuffer, climb) {
    const { xs, ys, zs, nx, nz, halfWidths, bankSlope, spacing, count } = track;
    const reachSq = SECTION_REACH * SECTION_REACH;

    // Един проход: най-близката точка + кандидатите в обсег за минимума по
    // секции (обикновено под 60 индекса), вместо втори пълен проход по-долу.
    let bestI = 0;
    let bestDistSq = Infinity;
    let reachCount = 0;
    for (let i = 0; i < count; i += 2) {
        const dx = x - xs[i];
        const dz = z - zs[i];
        const distSq = dx * dx + dz * dz;
        if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestI = i;
        }
        if (distSq <= reachSq) {
            reachBuffer[reachCount++] = i;
        }
    }
    for (let k = -2; k <= 2; k++) {
        const i = (((bestI + k) % count) + count) % count;
        const dx = x - xs[i];
        const dz = z - zs[i];
        const distSq = dx * dx + dz * dz;
        if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestI = i;
        }
    }

    // Проекция върху сегмента към предишната и към следващата точка; печели
    // по-близкият. Полуширината и банкингът се интерполират по проекцията,
    // така че между два възела няма скок.
    const prev = (bestI - 1 + count) % count;
    const next = (bestI + 1) % count;
    let bestT = 0;
    let bestFrom = bestI;
    let bestTo = bestI;
    let bestSegDistSq = bestDistSq;

    for (let side = 0; side < 2; side++) {
        const from = side === 0 ? prev : bestI;
        const to = side === 0 ? bestI : next;
        const ex = xs[to] - xs[from];
        const ez = zs[to] - zs[from];
        const lenSq = ex * ex + ez * ez;
        if (lenSq === 0) {
            continue;
        }
        const tt = clamp01(((x - xs[from]) * ex + (z - zs[from]) * ez) / lenSq);
        const dx = x - (xs[from] + ex * tt);
        const dz = z - (zs[from] + ez * tt);
        const distSq = dx * dx + dz * dz;
        if (distSq < bestSegDistSq) {
            bestSegDistSq = distSq;
            bestT = tt;
            bestFrom = from;
            bestTo = to;
        }
    }

    const px = xs[bestFrom] + (xs[bestTo] - xs[bestFrom]) * bestT;
    const pz = zs[bestFrom] + (zs[bestTo] - zs[bestFrom]) * bestT;
    const dist = Math.sqrt(bestSegDistSq);
    const half = halfWidths[bestFrom] + (halfWidths[bestTo] - halfWidths[bestFrom]) * bestT;
    const bank = bankSlope[bestFrom] + (bankSlope[bestTo] - bankSlope[bestFrom]) * bestT;

    // Вдлъбнатина на профила: билинейната повърхност между два възела е
    // хорда, а платното в падина минава ПОД хордата. Сваляме базата с
    // най-голямото отклонение на профила под хордата между ±W реда — на
    // равномерен наклон хордата съвпада с платното и нищо не се сваля
    // (обикновен минимум в прозореца би влачил терена с g·W под всеки склон).
    const yLo = ys[(((bestI - VALLEY_WINDOW) % count) + count) % count];
    const yHi = ys[(bestI + VALLEY_WINDOW) % count];
    let valley = 0;
    for (let k = -VALLEY_WINDOW + 1; k < VALLEY_WINDOW; k++) {
        const chord = yLo + (yHi - yLo) * ((k + VALLEY_WINDOW) / (2 * VALLEY_WINDOW));
        const excess = ys[(((bestI + k) % count) + count) % count] - chord;
        if (excess < valley) {
            valley = excess;
        }
    }

    const y = ys[bestFrom] + (ys[bestTo] - ys[bestFrom]) * bestT + valley;

    // Нормалата се мени бавно — тази на най-близкия възел стига за знака.
    const lateral = (x - px) * nx[bestI] + (z - pz) * nz[bestI];
    let base = sectionBase(y, dist, half, lateral, bank);

    // Другите секции в обсег (и сгънатите рамена на същата — остър завой,
    // фиба): същата формула спрямо всяка от тях, печели най-ниската. Точките
    // са през 2 индекса — на 4 m стъпка грешката по разстояние е под 2 m,
    // нищожна срещу спад 0.035 m/m.
    for (let r = 0; r < reachCount; r++) {
        const i = reachBuffer[r];
        const dx = x - xs[i];
        const dz = z - zs[i];
        const d = Math.sqrt(dx * dx + dz * dz);
        const gap = Math.abs(i - bestI);
        const along = Math.min(gap, count - gap) * spacing;
        if (along <= SAME_SECTION * spacing && d >= along * FOLD_RATIO) {
            continue;
        }
        const lat = dx * nx[i] + dz * nz[i];
        const candidate = sectionBase(ys[i], d, halfWidths[i], lat, bankSlope[i]) + Math.max(0, d - halfWidths[i] - CLIMB_FROM) * climb;
        if (candidate < base) {
            base = candidate;
        }
    }

    out.row = bestI;
    out.dist = dist;
    out.half = half;
    out.base = base;
}

/**
 * Нивото на банкета на една секция, видяно от точка на разстояние dist от
 * осевата ѝ линия: спадът тръгва от РЪБА на асфалта (не от осевата), за да
 * слизат банкетът и теренът по една права; банкингът накланя и банкета —
 * без този член теренът стоеше хоризонтално около наклоненото платно и
 * зариваше вътрешната му страна с ~1-4 m (гасне отвъд run-off зоната).
 *
 * @param {number} y Височина на осевата линия
 * @param {number} dist Разстояние до осевата линия
 * @param {number} half Полуширина на асфалта
 * @param {number} lateral Знаково странично отместване (по нормалата)
 * @param {number} bank tan(напречен наклон)
 * @returns {number}
 */
function sectionBase(y, dist, half, lateral, bank) {
    const drop = Math.min(Math.max(0, dist - half), 30) * RUNOFF_DROP;
    // От високата страна наклонът продължава само до ръба на банкета (насип
    // — отвъд него теренът не се катери нагоре: на 18° в Зандвоорт възел на
    // 25 m стоеше над самия верж). От ниската страна слиза ПО-СТРЪМНО отвъд
    // ръба: в завой изолиниите на страничното отместване са дъги и
    // билинейната хорда между възлите минава над правия наклон — по-стръмното
    // продължение я държи под ръба на вержа. Гасне с разстоянието.
    const edge = half + RUNOFF_WIDTH;
    const clamped = Math.max(-edge, Math.min(edge, lateral));
    const beyond = lateral - clamped;
    const raise = -(clamped + beyond * BANK_TAIL) * bank;
    const bankTerm = Math.min(raise, -clamped * bank) * (1 - smoothstep(18, 50, dist));

    return y - drop - TERRAIN_SINK + bankTerm;
}

/**
 * @typedef {object} TerrainGrid
 * @property {number} x0 The first node's place
 * @property {number} z0
 * @property {number} stepX
 * @property {number} stepZ
 * @property {number} nX Nodes in a row
 * @property {Float32Array} heights
 * @property {Float32Array} dists From the centreline, metres
 */

/**
 * Walks the lap every half row (the ribbons run straight from row to row) and
 * every metre or less across the road and `reach` metres beside it, and hands
 * over the drawn triangle under each point (buildTerrain cuts a cell along
 * b–c): its nodes, the point's weights in it, and the height of the asphalt
 * or, from its edge out, of the lowest verge (mesh.js grassLow).
 *
 * @param {import('./track.js').Track} track
 * @param {TerrainGrid} grid
 * @param {number} reach
 * @param {(nodes: number[], weights: number[], surface: number) => void} visit The two arrays are reused
 */
function walkRoad(track, grid, reach, visit) {
    const { xs, ys, zs, nx, nz, halfWidths, bankSlope, count } = track;
    const nodes = [0, 0, 0];
    const weights = [0, 0, 0];

    for (let r = 0; r < count * 2; r++) {
        const i = r >> 1;
        const j = (i + (r & 1)) % count;
        const half = (halfWidths[i] + halfWidths[j]) / 2;
        const across = Math.ceil(half);
        // Where the banking changes, a quad between two rows is twisted, and
        // drawn as two triangles its middle can lie this much lower.
        const twist = (Math.abs(bankSlope[i] - bankSlope[j]) * half) / 2;

        for (let q = -across - reach; q <= across + reach; q++) {
            const out = Math.abs(q) - across;
            const offset = Math.sign(q) * (half + (out < 0 ? (out * half) / across : out));
            const u = ((xs[i] + xs[j] + (nx[i] + nx[j]) * offset) / 2 - grid.x0) / grid.stepX;
            const v = ((zs[i] + zs[j] + (nz[i] + nz[j]) * offset) / 2 - grid.z0) / grid.stepZ;
            const fx = u - Math.floor(u);
            const fz = v - Math.floor(v);
            const a = Math.floor(v) * grid.nX + Math.floor(u);
            const near = fx + fz <= 1;

            nodes[0] = near ? a : a + grid.nX + 1;
            nodes[1] = a + 1;
            nodes[2] = a + grid.nX;
            weights[1] = near ? fx : 1 - fz;
            weights[2] = near ? fz : 1 - fx;
            weights[0] = 1 - weights[1] - weights[2];
            visit(nodes, weights, (ys[i] + ys[j] - (bankSlope[i] + bankSlope[j]) * offset) / 2 - twist + (out < 0 ? 0 : Y_GRASS - out * RUNOFF_DROP));
        }
    }
}

/**
 * The ground comes off the road (step 7 W6). Between two nodes 18–30 m
 * apart the ground is flat, so it cut through a banked road (Zandvoort) or
 * one that dips (Spa on phones), and lay over the verge. Wherever a triangle
 * comes nearer than ROAD_CLEAR to the road or the verge from below, its nodes
 * go down by the smallest step that clears the point, those by the
 * centreline first (ROAD_EASE), so the land beside the verge keeps its
 * height. Nodes only ever go down: one walk clears every point.
 *
 * @param {import('./track.js').Track} track
 * @param {TerrainGrid} grid
 * @param {number} clear Metres the ground stays under the surface
 */
function clearRoad(track, grid, clear) {
    const { heights, dists } = grid;
    walkRoad(track, grid, RUNOFF_WIDTH, (nodes, weights, surface) => {
        const over = heights[nodes[0]] * weights[0] + heights[nodes[1]] * weights[1] + heights[nodes[2]] * weights[2] - surface + clear;
        if (over > 0) {
            const ease = nodes.map((node, k) => weights[k] / (1 + (dists[node] / ROAD_EASE) ** 4));
            const step = over / (ease[0] * weights[0] + ease[1] * weights[1] + ease[2] * weights[2]);
            nodes.forEach((node, k) => {
                heights[node] -= ease[k] * step;
            });
        }
    });
}

/**
 * Sinks the ground under water: Monaco's harbour and every rectangle of the
 * circuit's `waterBeds` (circuits.js), to BED_DEPTH under the bed's waterY,
 * up a bank of the bed's own width (`bank`). In the grid, so the terrain and
 * what stands on it agree. A node of a triangle under the road, its verge or
 * the verge's skirt stays: one sunk node takes the ground down for a whole
 * cell round it, whatever the bank's width, and no bed may take it from under
 * the road.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<{along: number, side: number, dist: number, width: number, depth: number, waterY: number, bank?: number}>} beds
 * @param {TerrainGrid} grid
 */
function digBeds(track, beds, grid) {
    const { heights, nX } = grid;
    const kept = new Uint8Array(heights.length);
    walkRoad(track, grid, RUNOFF_WIDTH + SKIRT_WIDTH, (nodes) => {
        for (const node of nodes) {
            kept[node] = 1;
        }
    });
    for (const bed of beds) {
        const outsideOf = bedFrame(track, bed);
        const bank = bed.bank ?? BED_BANK;
        heights.forEach((height, node) => {
            const outside = outsideOf(grid.x0 + (node % nX) * grid.stepX, grid.z0 + Math.floor(node / nX) * grid.stepZ);
            if (outside < bank && !kept[node]) {
                const sink = 1 - clamp01(outside / bank);
                heights[node] = Math.min(height, height * (1 - sink) + (bed.waterY - BED_DEPTH) * sink);
            }
        });
    }
}

/**
 * A water bed's rectangle in the frame of trackDressing.js harborFrame, which
 * lays Monaco's water: width along the track's normal, depth along its tangent.
 *
 * @param {import('./track.js').Track} track
 * @param {{along: number, side: number, dist: number, width: number, depth: number}} cfg
 * @returns {(x: number, z: number) => number} Metres outside the rectangle, negative inside
 */
function bedFrame(track, cfg) {
    const { xs, zs, tx, tz, nx, nz, spacing, count } = track;
    const steps = cfg.along / spacing;
    const base = Math.floor(steps);
    const frac = steps - base;
    const i = ((base % count) + count) % count;
    const j = (i + 1) % count;
    const px = xs[i] + (xs[j] - xs[i]) * frac;
    const pz = zs[i] + (zs[j] - zs[i]) * frac;
    const cx = px + nx[i] * cfg.side * cfg.dist;
    const cz = pz + nz[i] * cfg.side * cfg.dist;

    return (x, z) => {
        const dx = x - cx;
        const dz = z - cz;

        return Math.max(Math.abs(dx * nx[i] + dz * nz[i]) - cfg.width / 2, Math.abs(dx * tx[i] + dz * tz[i]) - cfg.depth / 2);
    };
}

// ── Шум ──────────────────────────────────────────────────────────────────

/**
 * Релефният шум в [0, 1]: три октави value noise (340/110/34 m × scale),
 * първата с остри гребени при ridged, разтегната по X при stretch.
 *
 * @param {number} x
 * @param {number} z
 * @param {TerrainLook} look
 * @returns {number}
 */
function reliefNoise(x, z, look) {
    const sx = x / (look.scale * look.stretch);
    const sz = z / look.scale;
    let first = noise2(sx / 340, sz / 340);
    if (look.ridged) {
        first = 1 - Math.abs(2 * first - 1);
    }

    return first * 0.55 + noise2(sx / 110, sz / 110) * 0.3 + noise2(sx / 34, sz / 34) * 0.15;
}

/**
 * Макро-тонът на палитрата (base → accent) в [0, 1] — отместен от релефния
 * шум, за да не съвпадат петната с хълмовете.
 *
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
function macroTone(x, z) {
    const n =
        noise2((x + 4096) / 340, (z - 4096) / 340) * 0.4 +
        noise2((x + 4096) / 110, (z - 4096) / 110) * 0.25 +
        noise2((x + 4096) / PATCH_METRES, (z - 4096) / PATCH_METRES) * 0.35;

    return clamp01(n * 2 - 0.5);
}

/**
 * Детерминиран шум в [0,1) от число (същият като в mesh.js/decor.js).
 *
 * @param {number} n
 * @returns {number}
 */
function hashNoise(n) {
    const x = Math.sin(n * 12.9898) * 43758.5453;

    return x - Math.floor(x);
}

/** Двумерен value noise с билинейна интерполация, детерминиран. */
export function noise2(x, z) {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);

    const h = (a, b) => hashNoise(a * 157.31 + b * 313.97);
    const v00 = h(ix, iz);
    const v10 = h(ix + 1, iz);
    const v01 = h(ix, iz + 1);
    const v11 = h(ix + 1, iz + 1);

    const a = v00 + (v10 - v00) * sx;
    const b = v01 + (v11 - v01) * sx;

    return a + (b - a) * sz;
}

// ── Дребни числови помощници ─────────────────────────────────────────────

function smoothstep(edge0, edge1, v) {
    const t = clamp01((v - edge0) / (edge1 - edge0));

    return t * t * (3 - 2 * t);
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampInt(v, min, max) {
    return Math.max(min, Math.min(max, Math.round(v)));
}
