/**
 * Процедурно генериране на 3D геометрията на пистата.
 *
 * Нищо не се зарежда като готов модел — всичко се извежда от осевата линия,
 * височинния профил и кривината. Така всяка нова писта е един JSON файл, не
 * часове моделиране.
 *
 * Версия 2 на геометрията (userData.geometryVersion): пътят ляга В пейзажа —
 * банкетът тръгва от ръба на асфалта и се спуска навън (верж + пола), кербовете
 * са истински rumble strip-ове с външна стена, UV-тата са метрични (4 m тайл,
 * без шев на старт/финала), а лентите носят per-vertex атрибутите, които
 * surfaceShader.js чете (aLateral / aAlong / aHalfWidth + спомагателните).
 * Теренът, растителността и хоризонтът живеят в terrain.js / vegetation.js /
 * backdrop.js — тук само се сглобяват в една група.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildBackdrop } from './backdrop.js';
import { circuitDecorPhases, fenceMesh, fixBatchColorTexture, makeFlagMaterial, paintGeometryFlat, separateShadowDepthKinds } from './decor.js';
import { buildingMaterial, crowdRepeat, makeCrowdTexture, outlineSpan, standHeight } from './facades.js';
import { BRAND_WORDS, circuitNameBg } from './hoardings.js';
import { applyPatch } from './materialPatch.js';
import { nightFlood } from './nightFlood.js';
import { curvatureRanges, runoffRanges } from './sim.js';
import { surfaceLookFor } from './surfaceLooks.js';
import { KERB_PHONE, surfaceTierFor } from './surfaceShader.js';
import { NIGHT_GROUND_START, buildTerrain, createTerrainSampler, fadeVergeForNight, nightGroundCurve, nightRoadGain } from './terrain.js';
import { findKerbRanges } from './track.js';
import { buildVegetation } from './vegetation.js';

export const COLORS = {
    asphalt: 0x35353b,
    kerbRed: 0xd42a26,
    kerbWhite: 0xf2f2f2,
    grass: 0x1e3a24,
    sky: 0x9fc4de,
    grandstand: 0x9aa0a8,
    // A stand's lower walls, a quarter darker: the step between the two stays under the flash meter's tenth.
    grandstandBase: 0x868c93,
    grandstandRoof: 0x4a5058,
};

/**
 * Linear mean of public/game-textures/grass/diff.jpg, written as sRGB (the
 * colour contract in README.txt there; ground-textures-selftest pins it).
 * The textured verge averages to this × circuit.grassTint, and circuits.js
 * authors terrain.base/accent on that product, so the verge shows the same
 * product before its maps arrive, or when they miss the 6 s cap.
 */
export const GRASS_TEXTURE_MEAN = 0x606c3c;

/**
 * K3 kerb paint (near-track spec): white ≈ 0.70 linear, red ≈ (0.50, 0.04,
 * 0.035) linear, as sRGB hex for the canvas (0xdadada, 0xbb3835).
 */
export const KERB_PAINT_V3 = Object.freeze({ white: 0xdadada, red: 0xbb3835 });

/**
 * Tier R's kerb paint (step 7 W3a KRB; LD-5: R gets data pieces only). R
 * compiles no kerb fade, so a kerb seen along its length at the in-step flip
 * flashed a field there (Les Combes, desktop rescue chase: 7). On R the red
 * and the white keep `contrast` of their difference around the paint's grey
 * (the two colours' mean relative luminance): a luminance step of 0.05 (K3)
 * to 0.07 (classic) between the blocks, under the meter's 0.1 (WCAG), and no
 * saturated red. The
 * scratches, chips, grime and the concrete lip stay. Texture data only
 * (surfaceShader setTier repaints the canvas): R's shader text and program
 * counts do not change. Art cost (LD-12, the FYI sheet): on R the kerbs are
 * grey with faint stripes. P without visuals v2, which compiles no fade
 * either, is built with this paint on surfaceShader's KERB_PHONE.paint
 * circuits (KRB-M, Monaco).
 */
export const KERB_RESCUE_PAINT = Object.freeze({ contrast: 0.1 });

/**
 * Метричен UV тайл на повърхностите, метри: u = aLateral / TILE, v = aAlong /
 * TILE. Game.#loadTrackTextures слага texture.repeat (1,1) — плътността е
 * еднаква при 9 m (Монако) и 18 m (фунията на Монца), а v е цяло число на
 * всеки ред (spacing 4 m), така че обиколката се затваря без шев.
 */
export const TILE = 4;

/** A house's height before its variation, metres, where the circuit names none (circuits.js buildingHeight). */
const HOUSE_HEIGHT = 7.5;

/** One storey of the facade's window tile, metres (facades.js FACADE_TILE_METRES). */
const STOREY = 4;

/** An OSM stand's people are painted on it up to this far from the road, metres; beyond it stand plain rows. */
const CROWD_REACH = 90;

/** Round a bridge (metres from the crossing) the verges stay whole: the upper road's lies over the lower one there. */
const BRIDGE_REACH = 60;

/** Ширина на кербовете, метри. */
const KERB_WIDTH = 1.1;

/** Височина на външния ръб на керба над платното (пикът на назъбването). */
const KERB_HEIGHT = 0.07;

/**
 * Период на назъбването (rumble strip), метри. ЕДНО число за целия проект:
 * симулацията го ползва за ритъма на удара, звукът за тракането, камерата за
 * треперенето — окото трябва да вижда същия ритъм, който тялото усеща.
 */
const KERB_PERIOD = 0.9;

/**
 * Стъпка на под-редовете на керба. Профилът е триъгълна вълна: семплирана
 * точно на връх и дъно (период/2), линейната интерполация между върховете я
 * възпроизвежда БЕЗ грешка. Старото семплиране на всеки 4 m ред алиасваше
 * 0.9 m вълна в произволна височина на ред — „трептене" вместо назъбване.
 */
const KERB_STEP = KERB_PERIOD / 2;

/** Дължина на едно червено/бяло блокче на керба, метри (FIA: 0.5–1 m). */
const KERB_BLOCK = 0.75;

/**
 * Ширина на вътрешната устна на керба (към асфалта), метри. 2 cm: exactly the
 * asphalt strip left outside the 12 cm edge line (surfaceShader EDGE_LINE), so
 * the lip no longer covers the paint.
 */
const KERB_LIP = 0.02;

/**
 * The kerb's profile constants, for the kerb-profile selftest and anything
 * that must agree with the geometry: lip, width, peak height, ridge period,
 * paint block.
 */
export const KERB_PROFILE = Object.freeze({
    lip: KERB_LIP,
    width: KERB_WIDTH,
    height: KERB_HEIGHT,
    period: KERB_PERIOD,
    block: KERB_BLOCK,
});

/**
 * Колко навън се простира банкетът (верж) от ръба на трасето, метри. Осем, не
 * шейсет: при компактни писти с денивелация (Монако — 55 m, Casino над
 * пристанището) широкият apron от по-високия сегмент увисваше над по-ниския.
 * Отвъд него е полата, а после теренът (terrain.js).
 */
export const RUNOFF_WIDTH = 8;

/**
 * Спад на банкета на метър НАВЪН ОТ РЪБА на асфалта. Спадът се брои само за
 * разстоянието извън платното — така вержът тръгва от ръба (никакво стъпало),
 * а не е плосък диск, спуснат ~0.6 m под цялата писта.
 */
export const RUNOFF_DROP = 0.035;

/**
 * Полата отвъд вержа: по-стръмен спад, който гарантирано слиза ПОД терена.
 * Каквото и да прави terrain.js на ръба, ръбът на тревата никога не виси във
 * въздуха — той е заровен.
 */
const SKIRT_WIDTH = 5;
const SKIRT_SLOPE = 0.15;

/**
 * Street circuits (step 7, W6.1): the walls stand at half + 1.45 (track.js
 * WALL_STREET), so the flat verge ends 0.6 m behind the wall's foot and a
 * short steep skirt buries its edge in the terrain; no grass strip runs
 * outside the walls. The pit side's lowered rows keep the full verge: the pit
 * lane lies on it. At a harbour too (Monaco): terrain.js digBeds leaves the
 * land beside the road, so no basin laps against the barrier.
 */
const STREET_VERGE = { flat: 2.05, skirt: 2, slope: 0.5 };

/** „Коляното" на вержа — прашната ивица утъпкана трева до асфалта, метри. */
const SHOULDER_WIDTH = 0.35;

/** Вертикално нареждане на слоевете — предпазва от z-fighting. */
const Y = {
    grass: -0.03,
    // В run-off зоните и пред питовете вержът остава на старото ниво, за да
    // не покрие чакъла (decor.js, Y −0.08) и питлейна — те лежат ВЪРХУ него.
    grassLow: -0.12,
    asphalt: 0.0,
    kerbLip: 0.005,
    kerbInner: 0.02,
    kerbOuterBottom: -0.1,
};

/**
 * Near-track K1–K3 (FEATURE_GAME_VISUALS_V2, never on R): the kerb profile
 * comes from surfaceLooks (ripple, sawtooth or ramp) and each paint block is
 * one ridge period, so every red/white joint sits on a crest (v = s / 1.8).
 * Heights over the road across the kerb (metres from the edge): the inner
 * ramp stays ≤ 4 cm within the first 0.5 m, the outer edge lies 5 cm up. The
 * ripple (±2 cm at full share) grows outwards and is gone at the outer edge:
 * run to the edge it cut the kerb's outline into a saw (step 7 W6). Each ridge
 * segment (between two crease rows) is a smooth sheet across the top and the
 * outer wall one of its own: no vertex is shared over a crease or the outer
 * edge, so the crests and the edge stay crisp. The twisted quads were drawn
 * flat-shaded first, each split into two differently lit triangles: the kerbs
 * read as crumpled foil (step 6).
 */
export const KERB_V3 = Object.freeze({
    block: KERB_PERIOD,
    /** Stations across: x (m from the edge), base height, ripple share, paint u. */
    stations: Object.freeze([
        Object.freeze([-KERB_LIP, Y.kerbLip, 0, 0]),
        Object.freeze([0, Y.kerbInner, 0, 0.06]),
        Object.freeze([0.4, 0.03, 0.25, 0.06 + 0.94 * (0.4 / KERB_WIDTH)]),
        Object.freeze([0.75, 0.04, 0.6, 0.06 + 0.94 * (0.75 / KERB_WIDTH)]),
        Object.freeze([KERB_WIDTH, 0.05, 0, 1]),
        Object.freeze([KERB_WIDTH, Y.kerbOuterBottom, 0, 1]),
    ]),
    ripple: 0.02,
    /** Ramp profile (street kerbs): no wave, 0.035 at 0.4 m, 0.04 at the edge. */
    ramp: Object.freeze([0.035, 0.038, 0.04]),
    /** Sawtooth: drop over 0.2 m after each crest, rise over 0.7 m. */
    drop: 0.2,
});

/**
 * The K1 wave at `s` metres from the kerb start: +1 on a crest (s = k·0.9),
 * −1 in a trough.
 *
 * @param {'ripple'|'sawtooth'|'ramp'} profile
 * @param {number} s
 * @returns {number}
 */
export function kerbWave(profile, s) {
    if (profile === 'ramp') {
        return 0;
    }
    const t = fract(s / KERB_PERIOD) * KERB_PERIOD;
    if (profile === 'sawtooth') {
        return t < KERB_V3.drop ? 1 - (2 * t) / KERB_V3.drop : -1 + (2 * (t - KERB_V3.drop)) / (KERB_PERIOD - KERB_V3.drop);
    }

    return 2 * Math.abs((t / KERB_PERIOD) * 2 - 1) - 1;
}

/**
 * Sub-row positions within one ridge period (the wave's creases).
 *
 * @param {'ripple'|'sawtooth'|'ramp'} profile
 * @returns {number[]}
 */
export function kerbCreases(profile) {
    return profile === 'ramp' ? [0] : profile === 'sawtooth' ? [0, KERB_V3.drop] : [0, KERB_PERIOD / 2];
}

/**
 * Височина на банкета при странично отместване `offset` от осевата линия на
 * ред `i`: платното (в рамките на halfWidths) е на нивото на профила, навън
 * спада с RUNOFF_DROP, отвъд RUNOFF_WIDTH — с полата; банкингът накланя
 * всичко напречно. ЕДНО правило за верж, кербове, стълбчета, маршали и
 * (по договор) decor.js stripGeometry — иначе слоевете се разминават.
 *
 * @param {import('./track.js').Track} track
 * @param {number} i Индекс на реда
 * @param {number} offset Метри по нормалата (+ надясно по посоката)
 * @param {number} [y0] Слой над повърхността (виж Y)
 * @returns {number}
 */
export function vergeHeight(track, i, offset, y0 = 0) {
    const outside = Math.max(0, Math.abs(offset) - track.halfWidths[i]);
    const skirt = Math.max(0, outside - RUNOFF_WIDTH);

    return track.ys[i] + y0 - outside * RUNOFF_DROP - skirt * SKIRT_SLOPE - offset * track.bankSlope[i];
}

/**
 * @typedef {object} TrackMeshOptions
 * @property {boolean} [lowPower]  Телефон/слаба машина — без десктопските карти
 * @property {object|null} [quality] game.quality (подава се нататък към пакетите)
 * @property {object|null} [look]   circuit.look (atmosphere пакета); липсва → подразбирания
 * @property {number} [maxAniso]    renderer.capabilities.getMaxAnisotropy()
 * @property {(name: string, compute: () => object) => object} [kept]  What an earlier build on the same circuit and
 *   options computed, or compute() (Game.js keptForTrack); absent, everything is computed. Read-only either way
 * @property {{storeys?: string, fill?: Array}|null} [landmarks]  The track file's landmarks as they came: track.js
 *   copies the three lists it knows and drops the rest
 */

/**
 * Генерира цялата статична геометрия на пистата.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit Визуалната идентичност
 * @param {TrackMeshOptions} [options]
 * @returns {THREE.Group}
 */
export function buildTrackMeshes(track, circuit, options) {
    const phases = trackMeshPhases(track, circuit, options);
    let phase;
    do {
        phase = phases.next();
    } while (!phase.done);

    return phase.value;
}

/**
 * buildTrackMeshes in phases (step 7 W5.3): each `yield` names the builder
 * that follows, and Game.js runs one a task. Same calls, same order.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {TrackMeshOptions} [options]
 * @returns {Generator<string, THREE.Group>}
 */
export function* trackMeshPhases(track, circuit, options = {}) {
    const lowPower = options.lowPower ?? false;
    const look = options.look ?? circuit.look ?? null;
    const night = circuit.atmosphere?.night === true;
    const surfaceTier = surfaceTierFor({ lowPower, quality: options.quality });
    const shared = {
        lowPower,
        quality: options.quality ?? null,
        look,
        maxAniso: options.maxAniso ?? 1,
        landmarks: options.landmarks ?? null,
        // vegetation.js: the photographed wood of the phone and the Low desktop (lightNature.js).
        nature: options.nature ?? null,
        // Tier P, never phone R: materials that can link one program do
        // (W5.1, here and in decor.js). No other tier changes.
        phone: surfaceTier === 'P',
        // decor.js: the O4 LED tunnel strip (a chase-visible colour).
        visualsV2: options.visualsV2 === true,
        kept: options.kept ?? ((name, compute) => compute()),
    };
    // Near-track phase 3 geometry (K1-K3 kerbs, G1 verge tangent): only with
    // FEATURE_GAME_VISUALS_V2 and never when the session starts in rescue.
    const surfaceLook = surfaceLookFor(track.slug);
    const phase3 = shared.visualsV2 && surfaceTier !== 'R';
    const flood = nightFlood(circuit, phase3);

    const group = new THREE.Group();

    yield 'ground';
    // Семплерът на терена е ОБЩ за terrain mesh-а, дърветата, сградите и
    // трибуните — една повърхност.
    const sampler = shared.kept('ground', () => createTerrainSampler(track, circuit, shared));

    yield 'pit';
    // Декорът ПЪРВИ: питлейнът и чакълът определят къде вержът остава нисък.
    const decor = yield* circuitDecorPhases(track, circuit, sampler, shared);
    group.add(decor.group);

    yield 'road';
    // Асфалтът и тревата тръгват с процедурен цвят (material.color) и
    // НЕУТРАЛНИ vertex цветове. Asphalt carries none: a per-row hash put a
    // ±3 % diagonal ramp on every 4 m quad, read as bands across the road; the
    // shader's macro noise already breaks the tiling. The start line is the
    // shader's band (wet, cloud and shadow aware) — no separate mesh.
    const asphalt = buildAsphalt(track);
    // Night: the pre-wave road (flag off, rescue) reads at the v2 road's floodlit level (terrain.js NIGHT_ROAD_GAIN).
    asphalt.material.color.multiplyScalar(nightRoadGain(circuit, shared));
    const verge = buildVerge(track, loweredVergeRows(track, circuit, decor.pitRange), vergeReach(track, decor.crossings), phase3 && surfaceLook.mown !== null, circuit.streetWalls === true);
    // Before the grass maps arrive (or when they miss the 6 s cap) the verge
    // shows what the textured verge averages to (Game.#loadTrackTextures then
    // sets color = grassTint under the map).
    verge.material.color.set(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(circuit.grassTint ?? 0xffffff));
    // Night: the verge darkens away from the asphalt like the terrain it meets (terrain.js NIGHT_GROUND).
    const nightCurve = nightGroundCurve(circuit, shared);
    if (nightCurve !== null) {
        fadeVergeForNight(verge.geometry, nightCurve, circuit.streetWalls === true ? flood.street : flood.edge, circuit.streetWalls === true ? NIGHT_GROUND_START.street : NIGHT_GROUND_START.verge - 2);
    }
    // KRB-M: P without visuals v2 compiles no kerb fade, so on
    // KERB_PHONE.paint's circuits its kerb is built with R's paint.
    const kerbLowContrast = lowPower && !shared.visualsV2 && KERB_PHONE.paint.includes(track.slug);
    const kerbs = buildKerbs(track, shared, phase3 ? surfaceLook.kerb.profile : null, kerbLowContrast);
    kerbs.material.color.multiplyScalar(flood.kerb);
    group.add(verge, asphalt, kerbs);

    const surfaces = { asphalt: asphalt.material, grass: verge.material, kerb: kerbs.material };
    if (decor.gravelMaterial) {
        surfaces.gravel = decor.gravelMaterial;
    }
    // Asphalt run-off is a real surface: wet, cloud shadows, macro tone.
    if (decor.runoffMaterial) {
        surfaces.runoff = decor.runoffMaterial;
    }

    yield 'terrain';
    // Теренът (с хоризонта), гората и фонът — собствени модули; тук само се
    // закачат и се събират техните per-frame/dispose куки.
    const terrain = buildTerrain(track, circuit, sampler, shared);
    group.add(terrain.group);
    surfaces.terrain = terrain.materials.terrain;

    yield 'trees';
    const vegetation = buildVegetation(track, circuit, sampler, { ...shared, stands: grandstandRings(track, circuit, decor.pitRange) });
    group.add(vegetation.group);

    yield 'backdrop';
    const backdrop = buildBackdrop(track, circuit, shared);
    group.add(backdrop.group);

    yield 'stands';
    // Публиката (facades.js, 512² canvas) е една за OSM трибуните и
    // процедурните; UV-тата им са в метри (crowdRepeat: 0.55 m място, 0.8 m ред).
    let crowdTexture = null;
    const crowd = () => {
        if (crowdTexture === null) {
            crowdTexture = makeCrowdTexture(circuit.crowdAccent, circuit.crowdVeil);
            crowdTexture.anisotropy = shared.maxAniso;
        }
        return crowdTexture;
    };

    for (const mesh of buildLandmarks(track, circuit, sampler, look, night, crowd, shared)) {
        group.add(mesh);
    }

    if (circuit.startGrandstands) {
        group.add(buildGrandstands(track, circuit, decor.pitRange, sampler.heightAt, look, crowd));
    }

    // Маршал с кариран флаг до старт/финала — flagPivot се вее от Game.#frame
    // на летящата (финална) обиколка.
    const marshal = buildMarshal(track, shared.phone);
    group.add(marshal.group);

    // Last, over everything above: no shadow-pass program churn (decor.js).
    const shadowDepthMaterials = separateShadowDepthKinds(group);

    group.userData = {
        geometryVersion: 2,
        surfaces,
        sampler,
        // Слоят на терена (mesh, materials, update/dispose): atmosphere.js
        // reads its material for the phone's sky fill.
        terrain,
        // The forest (uniforms, places): realNature.js stands its trees where these stand.
        vegetation,
        // null, or the promise of a wood that waits for its picture (vegetation.js landed).
        woodLanded: vegetation.landed,
        pitRange: decor.pitRange,
        floodlights: decor.floodlights,
        crossings: decor.crossings,
        grandstandBounds: decor.grandstandBounds,
        helicopter: decor.helicopter,
        tunnel: decor.tunnel,
        // Gantry, footbridge and crossover girders (decor.js OverheadFootprint).
        overheadOccluders: decor.overheadOccluders ?? [],
        // Unlit grid boxes for the rescue tier (applySurfaceShaders options.rescueGrid).
        rescueGrid: decor.rescueGrid ?? null,
        setGantryText: decor.setGantryText,
        startLights: decor.startLights,
        // The start-light columns as U-RIG's wet-streak sources (decor.js).
        gantryEmitters: decor.gantryEmitters,
        animations: decor.animations,
        // The same array dispose() walks: trackDressing.js adds the harbour's Water target to it.
        disposables: decor.disposables,
        marshalPosts: decor.marshalPosts,
        marshalFlag: marshal.flagPivot,
        /**
         * Per-frame кука за модулите с камера-зависимо поведение (LOD на
         * гората, фон, терен). Game я вика след decor animations.
         *
         * @param {number} dt
         * @param {THREE.Camera} camera
         * @param {number} windTime Общ часовник на вятъра (секунди)
         */
        update(dt, camera, windTime) {
            vegetation.update?.(dt, camera, windTime);
            backdrop.update?.(camera);
        },
        /** Ресурси извън scene.traverse (атласи, инстанс буфери) на модулите. */
        dispose() {
            terrain.dispose?.();
            vegetation.dispose?.();
            backdrop.dispose?.();
            for (const disposable of decor.disposables ?? []) {
                disposable.dispose?.();
            }
            for (const material of shadowDepthMaterials) {
                material.dispose();
            }
        },
    };

    return group;
}

// ── Платно и банкет ─────────────────────────────────────────────────────

/**
 * Асфалтовата лента: две станции (±halfWidths) + пълният набор атрибути за
 * шейдъра.
 *
 * @param {import('./track.js').Track} track
 * @returns {THREE.Mesh}
 */
function buildAsphalt(track) {
    const geometry = ribbonGeometry(
        track,
        [(i) => -track.halfWidths[i], (i) => track.halfWidths[i]],
        () => Y.asphalt,
        { variation: 0, surface: true }
    );

    const mesh = new THREE.Mesh(geometry, surfaceMaterial(COLORS.asphalt));
    mesh.frustumCulled = false; // цяла обиколка — сферата винаги пресича фрустума

    return mesh;
}

/**
 * Вержът: две странични ленти (никаква трева под асфалта — −45 % скрит
 * overdraw), всяка с 4 станции: ръб на асфалта (Y −0.03), коляно на 0.35 m
 * (прашният банкет — surfaceShader го тонира по aLateral), край на вержа и
 * заровен край на полата. Двете половини са един mesh (един draw call).
 *
 * @param {import('./track.js').Track} track
 * @param {[Uint8Array, Uint8Array]} lowered Редове с нисък верж по страна [−, +]
 * @param {Float32Array} reach vergeReach
 * @param {boolean} [tangent]
 * @param {boolean} [street] streetWalls: the short verge (STREET_VERGE) outside the pit rows
 * @returns {THREE.Mesh}
 */
function buildVerge(track, lowered, reach, tangent = false, street = false) {
    const half = (i) => track.halfWidths[i];
    const short = (side, i) => street && !lowered[side][i];
    // Past the street verge's flat part the skirt falls at STREET_VERGE.slope
    // (vergeHeight already takes RUNOFF_DROP off).
    const baseY = (i, offset) => {
        const side = offset < 0 ? 0 : 1;
        if (lowered[side][i]) {
            return Y.grassLow;
        }
        return short(side, i) ? Y.grass - (STREET_VERGE.slope - RUNOFF_DROP) * Math.max(0, Math.abs(offset) - half(i) - STREET_VERGE.flat) : Y.grass;
    };
    const outer = (side, i) => (short(side, i) ? STREET_VERGE.flat : RUNOFF_WIDTH);
    const skirt = (side, i) => (short(side, i) ? STREET_VERGE.flat + STREET_VERGE.skirt : RUNOFF_WIDTH + SKIRT_WIDTH);
    // 0.03, not 0.1: the per-row ramp banded the verge like the asphalt.
    // tangent: G1 mown stripes read the track direction (aTangent, xz).
    const options = { variation: 0.03, tangent, reach };

    const right = ribbonGeometry(
        track,
        [
            (i) => half(i),
            (i) => half(i) + SHOULDER_WIDTH,
            (i) => half(i) + outer(1, i),
            (i) => half(i) + skirt(1, i),
        ],
        baseY,
        options
    );
    const left = ribbonGeometry(
        track,
        [
            (i) => -(half(i) + skirt(0, i)),
            (i) => -(half(i) + outer(0, i)),
            (i) => -(half(i) + SHOULDER_WIDTH),
            (i) => -half(i),
        ],
        baseY,
        options
    );

    const merged = mergeGeometries([left, right], false);
    left.dispose();
    right.dispose();
    merged.computeBoundingSphere();

    const mesh = new THREE.Mesh(merged, surfaceMaterial(COLORS.grass));
    mesh.frustumCulled = false;
    if (tangent) {
        mesh.material.userData.surfaceTangent = true;
    }

    return mesh;
}

/**
 * How far a verge may reach from the centreline: to the first point beside the
 * row that is as near to another part of the lap, half the way to it where the
 * two run side by side (step 7 W6.2). Two verges lay on one another there, and
 * at Monaco's hairpin the upper one on the lower road. Round a bridge of the
 * lap's own nothing changes.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<{x: number, z: number}>} crossings decor.js: the lap's own bridges
 * @returns {Float32Array} Metres, [row · 2 + (side > 0)]
 */
function vergeReach(track, crossings) {
    const { xs, zs, nx, nz, count } = track;
    const reach = new Float32Array(count * 2).fill(Infinity);
    let stride = 0; // the longest step between two rows
    for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        stride = Math.max(stride, Math.hypot(xs[j] - xs[i], zs[j] - zs[i]));
    }
    for (let i = 0; i < count; i++) {
        if (crossings.some(({ x, z }) => Math.hypot(xs[i] - x, zs[i] - z) < BRIDGE_REACH)) {
            continue;
        }
        // The bend's own rows, ten either way, hold nothing back: inside it the verge ends by its radius (ribbonGeometry's
        // innerLimit), and the barrier, the gravel and the run-off count on that.
        for (let n = 11; n < count - 10; n++) {
            const j = (i + n) % count;
            const dx = xs[j] - xs[i];
            const dz = zs[j] - zs[i];
            const apart = dx * dx + dz * dz;
            if (apart > 3600) {
                // No row before that one can lie within 50 m.
                n += Math.max(0, Math.floor((Math.sqrt(apart) - 50.01) / stride) - 1);
                continue;
            }
            // A row 50 m off holds back nothing that ends within 25 m.
            if (apart < 2500) {
                const out = dx * nx[i] + dz * nz[i];
                const side = i * 2 + (out > 0);
                reach[side] = Math.min(reach[side], apart / Math.abs(out * 2));
            }
        }
    }

    return reach;
}

/**
 * Редовете, в които вержът остава на старото ниско ниво (Y.grassLow), по
 * страна: run-off зоните (чакълът на decor.js лежи на −0.08 и трябва да е
 * НАД тревата) и питлейнът (лентите на пит комплекса). Преходът е 9 cm за
 * един 4 m ред — невидим.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{from: number, to: number, sign: number}} pitRange
 * @returns {[Uint8Array, Uint8Array]} [отрицателна страна, положителна страна]
 */
function loweredVergeRows(track, circuit, pitRange) {
    const { count } = track;
    const lowered = [new Uint8Array(count), new Uint8Array(count)];
    const mark = (from, to, side) => {
        const table = lowered[side < 0 ? 0 : 1];
        for (let r = from; r <= to; r++) {
            table[((r % count) + count) % count] = 1;
        }
    };

    if (circuit.runoff !== 'none') {
        for (const range of runoffRanges(track)) {
            // Зоната е от ВЪНШНАТА страна на завоя — срещу знака на кривината.
            mark(range.from, range.to, -range.side);
        }
    }

    if (pitRange.from !== pitRange.to) {
        mark(pitRange.from, pitRange.to, pitRange.sign);
    }

    return lowered;
}

/**
 * Процедурният материал на повърхност: плътен цвят + неутрални vertex
 * цветове. Game.#loadTrackTextures подменя map/color и ПАЗИ vertexColors.
 *
 * @param {number} color
 * @returns {THREE.MeshStandardMaterial}
 */
function surfaceMaterial(color) {
    return new THREE.MeshStandardMaterial({ color, vertexColors: true, metalness: 0, roughness: 0.9 });
}

/**
 * Лента по осевата линия с произволен брой странични станции.
 *
 * Отместванията са в метри спрямо осевата линия, положително по нормалата
 * (надясно по посоката), в НАРАСТВАЩ ред — навивката на триъгълниците е
 * фиксирана към този ред. Височината идва от vergeHeight (профил + спад
 * извън платното + банкинг).
 *
 * Атрибути: uv (метрични, TILE), color (неутрални 1 ± variation), aLateral,
 * aAlong, aHalfWidth; при options.surface и aLine (състезателната линия),
 * aCurv (|кривина на линията|), aBrake (0..1 в спирачните зони), aBank,
 * aGrad — surfaceShader рисува гумата, спирачните следи и ръбовите линии
 * аналитично от тях.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<(i: number) => number>} stations Отмествания по ред, нарастващи
 * @param {(i: number, offset: number) => number} baseY Слой над повърхността
 * @param {{variation?: number, surface?: boolean, tangent?: boolean, reach?: Float32Array}} options
 *        reach: vergeReach, no station goes past it
 * @returns {THREE.BufferGeometry}
 */
function ribbonGeometry(track, stations, baseY, options = {}) {
    const { xs, zs, nx, nz, count, spacing, curvature, halfWidths, bankSlope, gradient, raceOffset, raceCurv } = track;

    // +1 ред върхове: последният дублира първия, за да се затвори цикълът с
    // непрекъснато v (aAlong = count·spacing е цял брой тайлове).
    const rows = count + 1;
    const n = stations.length;
    const total = rows * n;

    const positions = new Float32Array(total * 3);
    const uvs = new Float32Array(total * 2);
    const colors = new Float32Array(total * 3);
    const lateral = new Float32Array(total);
    const along = new Float32Array(total);
    const halfWidth = new Float32Array(total);
    const indices = new Uint32Array(count * (n - 1) * 6);

    const surface = options.surface === true;
    const tangent = options.tangent === true ? new Float32Array(total * 2) : null;
    const line = surface ? new Float32Array(total) : null;
    const curv = surface ? new Float32Array(total) : null;
    const brake = surface ? new Float32Array(total) : null;
    const bank = surface ? new Float32Array(total) : null;
    const grad = surface ? new Float32Array(total) : null;
    const brakeRows = surface ? brakeWeights(track) : null;

    const variation = options.variation ?? 0;

    for (let r = 0; r < rows; r++) {
        const i = r % count;
        const s = r * spacing;

        // Радиусът на завоя е 1/κ. Лента, по-широка от радиуса, се сгъва навътре
        // отвъд центъра на кривината и прави каша (Монако Fairmont ~16 m, тесните
        // завои на Спа). Ограничаваме отместването до 80% от радиуса, само от
        // ВЪТРЕШНАТА (вдлъбната) страна — външната не се сгъва.
        const k = curvature[i];
        const innerLimit = k !== 0 ? 0.8 / k : 0;

        for (let st = 0; st < n; st++) {
            let offset = stations[st](i);
            if (k > 0) {
                offset = Math.min(offset, innerLimit);
            } else if (k < 0) {
                offset = Math.max(offset, innerLimit);
            }
            if (options.reach) {
                offset = Math.min(options.reach[i * 2 + 1], Math.max(-options.reach[i * 2], offset));
            }

            const v = r * n + st;
            const vi = v * 3;

            positions[vi] = xs[i] + nx[i] * offset;
            positions[vi + 1] = vergeHeight(track, i, offset, baseY(i, offset));
            positions[vi + 2] = zs[i] + nz[i] * offset;

            uvs[v * 2] = offset / TILE;
            uvs[v * 2 + 1] = s / TILE;

            // Детерминиран псевдошум по индекс около 1: чупи повторението на
            // текстурата, без Math.random (би мъждукало при презареждане).
            const noise = variation > 0 ? (hashNoise(i * 2 + st) - 0.5) * variation : 0;
            // Step 7 W6 NEAR: the verge (the ribbon with a variation) has dry and lush stretches of some 70 m, closed at the start line, and is darker by the rail than by the road.
            const waves = Math.round((count * spacing) / 70);
            const u = (i / count) * waves;
            const wave = (n) => hashNoise((n % waves) * 1.7 + (offset < 0 ? 53 : 0));
            const drift = variation > 0 ? THREE.MathUtils.lerp(wave(Math.floor(u)), wave(Math.floor(u) + 1), THREE.MathUtils.smoothstep(u % 1, 0, 1)) - 0.5 : 0;
            const out = variation > 0 ? Math.min(1, Math.max(0, Math.abs(offset) - halfWidths[i]) / 8) : 0;
            colors[vi] = 1 + noise + 0.36 * drift - 0.04 * out;
            colors[vi + 1] = 1 + noise + 0.14 * drift - 0.14 * out;
            colors[vi + 2] = 1 + noise - 0.2 * drift - 0.14 * out;

            lateral[v] = offset;
            along[v] = s;
            halfWidth[v] = halfWidths[i];
            if (tangent) {
                tangent[v * 2] = track.tx[i];
                tangent[v * 2 + 1] = track.tz[i];
            }

            if (surface) {
                line[v] = raceOffset[i];
                curv[v] = Math.abs(raceCurv[i]);
                brake[v] = brakeRows[i];
                bank[v] = bankSlope[i];
                grad[v] = gradient[i];
            }
        }
    }

    let t = 0;
    for (let r = 0; r < count; r++) {
        for (let st = 0; st < n - 1; st++) {
            const a = r * n + st;
            const c = a + n;

            indices[t++] = a;
            indices[t++] = a + 1;
            indices[t++] = c;
            indices[t++] = a + 1;
            indices[t++] = c + 1;
            indices[t++] = c;
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aLateral', new THREE.BufferAttribute(lateral, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(halfWidth, 1));
    if (tangent) {
        geometry.setAttribute('aTangent', new THREE.BufferAttribute(tangent, 2));
    }
    if (surface) {
        geometry.setAttribute('aLine', new THREE.BufferAttribute(line, 1));
        geometry.setAttribute('aCurv', new THREE.BufferAttribute(curv, 1));
        geometry.setAttribute('aBrake', new THREE.BufferAttribute(brake, 1));
        geometry.setAttribute('aBank', new THREE.BufferAttribute(bank, 1));
        geometry.setAttribute('aGrad', new THREE.BufferAttribute(grad, 1));
    }
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    // Върху наклонено трасе нормалите вече не сочат нагоре — от тях зависи
    // дали склонът ще се вижда като склон, или като плоско петно.
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    return geometry;
}

/**
 * Тежест на спирачната зона по ред (0..1): избледнява от 110 m преди всеки
 * тесен завой до 1 на входа му и продължава 12 m след него — същата рецепта
 * като спирачните следи в decor.js, за да съвпадат с гумата на шейдъра.
 *
 * @param {import('./track.js').Track} track
 * @returns {Float32Array}
 */
function brakeWeights(track) {
    const { count, spacing } = track;
    const weights = new Float32Array(count);

    // Слети диапазони: два съседни завоя (шикан) са едно спирачно събитие.
    const events = [];
    for (const range of curvatureRanges(track, 0.014, 4)) {
        const last = events[events.length - 1];
        if (last && range.from - last.to < 12) {
            last.to = range.to;
        } else {
            events.push({ from: range.from, to: range.to });
        }
    }

    const lead = Math.round(110 / spacing);
    const tail = Math.round(12 / spacing);

    for (const event of events) {
        const rows = lead + tail + 1;
        for (let r = 0; r < rows; r++) {
            const i = (((event.from - lead + r) % count) + count) % count;
            weights[i] = Math.max(weights[i], smoothstep(0.15, 0.95, r / rows));
        }
    }

    return weights;
}

// ── Кербове ─────────────────────────────────────────────────────────────

/**
 * Кербове в завоите: FIA профил, по един „обект" на завой в BatchedMesh
 * (един draw call, но per-range frustum culling — предпоставка за евтини
 * shadow pass-ове).
 *
 * Профил на под-ред (от асфалта навън): устна на нивото на платното (за да
 * няма ръб между боята и асфалта), вътрешен връх на 2 cm, външен връх с
 * триъгълно назъбване (KERB_PERIOD) и външна стена до −10 cm — заровена във
 * вержа, така че кербът не е плаваща лента. Червено/бяло идва от картата
 * (2 блокчета на тайл, v = s / (2·KERB_BLOCK)) — резки граници, независими от
 * стъпката на под-редовете.
 *
 * Физиката чете кербовете САМО от track.js (findKerbRanges/halfWidths) —
 * геометрията тук е презентация и не влияе на времената.
 *
 * @param {import('./track.js').Track} track
 * @param {{lowPower: boolean, maxAniso: number}} options
 * @param {string|null} [profile] The K1 profile (visuals v2), or null for the classic kerb
 * @param {boolean} [lowContrast] Paint with tier R's paint from the start (KRB-M, makeKerbPaint)
 * @returns {THREE.BatchedMesh|THREE.Mesh}
 */
function buildKerbs(track, options, profile = null, lowContrast = false) {
    const paint = makeKerbPaint(options, profile !== null, lowContrast);
    const block = profile ? KERB_V3.block : KERB_BLOCK;
    const material = new THREE.MeshStandardMaterial({
        map: paint.map,
        roughnessMap: paint.roughnessMap,
        // С roughnessMap three УМНОЖАВА roughness по картата — базата е 1.
        roughness: paint.roughnessMap ? 1 : 0.5,
        metalness: 0.05,
    });
    // surfaceShader's Nyquist fade: the red + white cycle (metres, as the map's
    // v = s / (2·block)) and its block average in linear RGB; setRescue
    // switches tier R's paint (KERB_RESCUE_PAINT, surfaceShader setTier).
    // With lowContrast the mean stays the full paint's: no fade program reads
    // it there (P without visuals v2 and R compile none).
    material.userData.kerbPaint = { cycle: 2 * block, mean: kerbPaintMean(profile !== null), setRescue: paint.setRescue };

    const parts = [];
    for (const range of findKerbRanges(track)) {
        const part = kerbRangeGeometry(track, range, profile);
        if (part) {
            parts.push(part);
        }
    }

    if (parts.length === 0) {
        const empty = new THREE.Mesh(new THREE.BufferGeometry(), material);
        empty.visible = false;
        return empty;
    }

    let vertexCount = 0;
    let indexCount = 0;
    for (const part of parts) {
        vertexCount += part.attributes.position.count;
        indexCount += part.index.count;
    }

    const batch = fixBatchColorTexture(new THREE.BatchedMesh(parts.length, vertexCount, indexCount, material));
    for (const part of parts) {
        batch.addInstance(batch.addGeometry(part));
        part.dispose();
    }
    batch.computeBoundingSphere();

    return batch;
}

/**
 * Геометрията на един керб (диапазон от редове), интерполирана на KERB_STEP
 * по същия начин, по който track.heightAt/bankAt интерполират за физиката —
 * визуалната височина никога не се отдалечава от физическата с повече от
 * профила на керба.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number, side: number}} range
 * @returns {THREE.BufferGeometry|null}
 */
export function kerbRangeGeometry(track, range, profile = null) {
    const { spacing } = track;
    const side = range.side;
    const lengthM = (range.to - range.from) * spacing;
    if (lengthM <= 0) {
        return null;
    }
    if (profile) {
        return profiledKerbGeometry(track, range, profile, lengthM);
    }

    const steps = Math.ceil(lengthM / KERB_STEP);
    const subRows = steps + 1;

    // 6 върха на под-ред: устна→вътрешен връх, вътрешен връх→външен връх,
    // външен връх→дъно на стената. Дублираните върхове дават резки ръбове
    // (нормалите не се усредняват през ръба на стената).
    const STATIONS = 6;
    const total = subRows * STATIONS;
    const positions = new Float32Array(total * 3);
    const uvs = new Float32Array(total * 2);
    const lateral = new Float32Array(total);
    const along = new Float32Array(total);
    const halfWidth = new Float32Array(total);
    const indices = new Uint32Array(steps * 3 * 6);

    const row = { x: 0, y: 0, z: 0, nx: 0, nz: 0, half: 0, bank: 0 };

    for (let k = 0; k < subRows; k++) {
        const s = Math.min(k * KERB_STEP, lengthM);
        lerpRow(track, range.from + s / spacing, row);

        const serration = KERB_HEIGHT * (0.55 + 0.45 * Math.abs(fract(s / KERB_PERIOD) * 2 - 1));
        const edge = side * row.half;
        // [напречно от ръба навън, височина над платното, u в картата]
        const profile = [
            [-KERB_LIP, Y.kerbLip, 0],
            [0, Y.kerbInner, 0.06],
            [0, Y.kerbInner, 0.06],
            [KERB_WIDTH, serration, 1],
            [KERB_WIDTH, serration, 1],
            [KERB_WIDTH, Y.kerbOuterBottom, 1],
        ];

        for (let st = 0; st < STATIONS; st++) {
            const [across, height, u] = profile[st];
            const offset = edge + side * across;
            const v = k * STATIONS + st;
            const vi = v * 3;

            positions[vi] = row.x + row.nx * offset;
            positions[vi + 1] = row.y + height - offset * row.bank;
            positions[vi + 2] = row.z + row.nz * offset;

            uvs[v * 2] = u;
            uvs[v * 2 + 1] = s / (2 * KERB_BLOCK);

            lateral[v] = offset;
            along[v] = (range.from + s / spacing) * spacing;
            halfWidth[v] = row.half;
        }
    }

    // Навивката се обръща според страната: при side>0 отместванията растат
    // по нормалата (прав ред), при side<0 намаляват (огледален ред) — иначе
    // кербът гледа надолу и изчезва при backface culling.
    let t = 0;
    for (let k = 0; k < steps; k++) {
        for (const pair of [0, 2, 4]) {
            const a = k * STATIONS + pair;
            const b = a + 1;
            const c = a + STATIONS;
            const d = c + 1;

            if (side > 0) {
                indices[t++] = a; indices[t++] = b; indices[t++] = c;
                indices[t++] = b; indices[t++] = d; indices[t++] = c;
            } else {
                indices[t++] = a; indices[t++] = c; indices[t++] = b;
                indices[t++] = b; indices[t++] = c; indices[t++] = d;
            }
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aLateral', new THREE.BufferAttribute(lateral, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(halfWidth, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    return geometry;
}

/**
 * K1 kerb of one range: sub-rows on the profile's creases (plus the end), the
 * stations of KERB_V3 across; paint v runs one red + white pair per 2 × 0.9 m,
 * so the joints fall on the crests. Per segment between two rows, two quad
 * strips with vertices of their own (KERB_V3's header): the top (stations 0
 * to the outer crest) and the outer wall; computeVertexNormals then smooths
 * within a strip only. Vertex order: segment by segment, the top strip's two
 * rows, then the wall's.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number, side: number}} range
 * @param {'ripple'|'sawtooth'|'ramp'} profile
 * @param {number} lengthM
 * @returns {THREE.BufferGeometry}
 */
function profiledKerbGeometry(track, range, profile, lengthM) {
    const { spacing } = track;
    const side = range.side;
    const creases = kerbCreases(profile);
    const rowsS = [];
    for (let k = 0; k * KERB_PERIOD < lengthM; k++) {
        for (const c of creases) {
            const s = k * KERB_PERIOD + c;
            if (s < lengthM - 1e-3) {
                rowsS.push(s);
            }
        }
    }
    rowsS.push(lengthM);
    const stations = KERB_V3.stations;
    const n = stations.length;
    // The grid (row × station): position xyz, u, v, lateral, along, half width.
    const grid = new Float64Array(rowsS.length * n * 8);
    const row = { x: 0, y: 0, z: 0, nx: 0, nz: 0, half: 0, bank: 0 };
    const ramp = KERB_V3.ramp;

    for (let k = 0; k < rowsS.length; k++) {
        const s = rowsS[k];
        lerpRow(track, range.from + s / spacing, row);
        const wave = kerbWave(profile, s) * KERB_V3.ripple;
        const edge = side * row.half;
        for (let st = 0; st < n; st++) {
            const [across, base, share, u] = stations[st];
            const height = profile === 'ramp' && st >= 2 && st <= 4 ? ramp[st - 2] : base + share * wave;
            const offset = edge + side * across;
            grid.set([row.x + row.nx * offset, row.y + height - offset * row.bank, row.z + row.nz * offset, u, s / (2 * KERB_V3.block), offset, (range.from + s / spacing) * spacing, row.half], (k * n + st) * 8);
        }
    }

    // Two strips per segment: the top (stations 0 … n − 2) and the outer wall (n − 2 … n − 1).
    const strips = [[0, n - 2], [n - 2, n - 1]];
    const segments = rowsS.length - 1;
    const total = segments * 2 * (n + 1);
    const positions = new Float32Array(total * 3);
    const uvs = new Float32Array(total * 2);
    const lateral = new Float32Array(total);
    const along = new Float32Array(total);
    const halfWidth = new Float32Array(total);
    const indices = new Uint32Array(segments * (n - 1) * 6);
    let v = 0;
    let t = 0;
    for (let k = 0; k < segments; k++) {
        for (const [from, to] of strips) {
            const first = v;
            const width = to - from + 1;
            for (let r = 0; r < 2; r++) {
                for (let st = from; st <= to; st++) {
                    const g = ((k + r) * n + st) * 8;
                    positions.set([grid[g], grid[g + 1], grid[g + 2]], v * 3);
                    uvs[v * 2] = grid[g + 3];
                    uvs[v * 2 + 1] = grid[g + 4];
                    lateral[v] = grid[g + 5];
                    along[v] = grid[g + 6];
                    halfWidth[v] = grid[g + 7];
                    v++;
                }
            }
            for (let st = 0; st + 1 < width; st++) {
                const a = first + st;
                const b = a + 1;
                const c = a + width;
                const d = c + 1;
                if (side > 0) {
                    indices[t++] = a; indices[t++] = b; indices[t++] = c;
                    indices[t++] = b; indices[t++] = d; indices[t++] = c;
                } else {
                    indices[t++] = a; indices[t++] = c; indices[t++] = b;
                    indices[t++] = b; indices[t++] = c; indices[t++] = d;
                }
            }
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aLateral', new THREE.BufferAttribute(lateral, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(halfWidth, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    return geometry;
}

/**
 * Линейна интерполация на реда на дробна позиция `rowF` (в редове, може да
 * надхвърля count — wrap по модул), както heightAt/bankAt в track.js.
 *
 * @param {import('./track.js').Track} track
 * @param {number} rowF
 * @param {{x: number, y: number, z: number, nx: number, nz: number, half: number, bank: number}} out
 */
function lerpRow(track, rowF, out) {
    const { xs, ys, zs, nx, nz, count, halfWidths, bankSlope } = track;
    const base = Math.floor(rowF);
    const t = rowF - base;
    const i0 = ((base % count) + count) % count;
    const i1 = (i0 + 1) % count;

    out.x = xs[i0] + (xs[i1] - xs[i0]) * t;
    out.y = ys[i0] + (ys[i1] - ys[i0]) * t;
    out.z = zs[i0] + (zs[i1] - zs[i0]) * t;

    const mx = nx[i0] + (nx[i1] - nx[i0]) * t;
    const mz = nz[i0] + (nz[i1] - nz[i0]) * t;
    const len = Math.hypot(mx, mz) || 1;
    out.nx = mx / len;
    out.nz = mz / len;

    out.half = halfWidths[i0] + (halfWidths[i1] - halfWidths[i0]) * t;
    out.bank = bankSlope[i0] + (bankSlope[i1] - bankSlope[i0]) * t;
}

/**
 * Боята на керба: един тайл = червено + бяло блокче (v), u през ширината
 * (0 = устна към асфалта, 1 = външен ръб). Драскотини и начупени ръбове по
 * границите на блокчетата, сива бетонна устна, потъмняване към асфалта.
 * Десктоп: и roughness карта (боя 0.45, драскотини 0.7). Детерминирана
 * (hashNoise) — еднаква при всяко зареждане. setRescue(on) пребоядисва
 * цветната карта с боята на tier R (KERB_RESCUE_PAINT) и обратно: същите
 * драскотини, само други червено и бяло; roughness картата не се променя.
 * lowContrast (KRB-M): the paint is tier R's from the start, so both ways of
 * setRescue draw the same colours.
 *
 * @param {{lowPower: boolean, maxAniso: number}} options
 * @param {boolean} [v3] The K3 paint (KERB_PAINT_V3) instead of the classic one
 * @param {boolean} [lowContrast] Tier R's paint (kerbRescuePaint) as the paint itself
 * @returns {{map: THREE.CanvasTexture, roughnessMap: THREE.CanvasTexture|null, setRescue: (on: boolean) => void}}
 */
export function makeKerbPaint(options, v3 = false, lowContrast = false) {
    // K3 on desktop: 128 × 512 (the cross-track 17 mm/texel was the weak axis).
    const w = v3 && !options.lowPower ? 128 : 64;
    const h = v3 && !options.lowPower ? 512 : 256;
    const half = h / 2;

    const color = document.createElement('canvas');
    color.width = w;
    color.height = h;
    const cc = color.getContext('2d');

    const rough = options.lowPower ? null : document.createElement('canvas');
    const rc = rough ? rough.getContext('2d') : null;
    if (rough) {
        rough.width = w;
        rough.height = h;
    }

    // Both maps at build; tier R's repaint (setRescue) passes no roughness
    // context and redraws the colour map alone: the opaque blocks cover what
    // was there, and the same wear goes over them.
    const paint = (red, white, roughCtx) => {
        cc.fillStyle = cssColor(red);
        cc.fillRect(0, 0, w, half);
        cc.fillStyle = cssColor(white);
        cc.fillRect(0, half, w, half);

        if (roughCtx) {
            roughCtx.fillStyle = v3 ? 'rgb(128,128,128)' : 'rgb(115,115,115)'; // roughness 0.5 (K3) / 0.45 (зелен канал)
            roughCtx.fillRect(0, 0, w, h);
        }
        if (v3) {
            // K3 chips: tyres take the paint off the crests, i.e. at the block
            // joints (v 0, ½, 1); grey concrete shows through, rougher.
            for (let n = 0; n < 160; n++) {
                const anchor = [0, half, h][Math.floor(hashNoise(n * 3.7 + 1) * 3)];
                const y = anchor + (hashNoise(n * 5.3 + 2) - 0.5) * h * 0.05;
                const x = w * (0.08 + 0.9 * hashNoise(n * 7.9 + 3));
                const size = 1 + hashNoise(n * 9.1 + 4) * 3;
                cc.fillStyle = `rgba(143,141,136,${(0.5 + hashNoise(n * 11.3) * 0.4).toFixed(2)})`;
                cc.fillRect(x, y, size * 2, size);
                if (roughCtx) {
                    roughCtx.fillStyle = 'rgb(191,191,191)';
                    roughCtx.fillRect(x, y, size * 2, size);
                }
            }
        }

        // Драскотини: къси тъмни щрихи, гъсти около границите на блокчетата
        // (v = 0, половина, край — където гумите удрят ръба на боята).
        for (let n = 0; n < 90; n++) {
            const nearEdge = hashNoise(n * 3.1) < 0.7;
            const anchor = [0, half, h][Math.floor(hashNoise(n * 5.7) * 3)];
            const y = nearEdge
                ? anchor + (hashNoise(n * 7.3) - 0.5) * 18
                : hashNoise(n * 7.3) * h;
            const x = hashNoise(n * 2.9) * w;
            const len = 3 + hashNoise(n * 11.3) * 14;
            const thick = 1 + hashNoise(n * 13.1) * 1.5;

            cc.fillStyle = `rgba(30,28,26,${(0.18 + hashNoise(n * 17.9) * 0.3).toFixed(2)})`;
            cc.fillRect(x, y, len, thick);
            if (roughCtx) {
                roughCtx.fillStyle = 'rgb(178,178,178)'; // 0.7 — драскотината е матова
                roughCtx.fillRect(x, y, len, thick);
            }
        }

        // Пръски и прах — фина зърнистост, за да не е плоска боя.
        for (let n = 0; n < 500; n++) {
            cc.fillStyle = `rgba(20,20,22,${(0.05 + hashNoise(n * 1.7 + 3) * 0.1).toFixed(2)})`;
            cc.fillRect(hashNoise(n * 2.3 + 1) * w, hashNoise(n * 4.1 + 2) * h, 1.5, 1.5);
        }

        // Гумата потъмнява устната и първите сантиметри към асфалта.
        const grime = cc.createLinearGradient(0, 0, w * 0.25, 0);
        grime.addColorStop(0, 'rgba(40,38,36,0.55)');
        grime.addColorStop(1, 'rgba(40,38,36,0)');
        cc.fillStyle = grime;
        cc.fillRect(0, 0, w * 0.25, h);

        // Бетонната устна (u < 0.06).
        cc.fillStyle = '#8f8d88';
        cc.fillRect(0, 0, Math.round(w * 0.06), h);
        if (roughCtx) {
            roughCtx.fillStyle = 'rgb(210,210,210)';
            roughCtx.fillRect(0, 0, Math.round(w * 0.06), h);
        }
    };
    const [red, white] = lowContrast
        ? kerbRescuePaint(v3)
        : [v3 ? KERB_PAINT_V3.red : COLORS.kerbRed, v3 ? KERB_PAINT_V3.white : COLORS.kerbWhite];
    paint(red, white, rc);

    const map = new THREE.CanvasTexture(color);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = options.maxAniso;

    let roughnessMap = null;
    if (rough) {
        roughnessMap = new THREE.CanvasTexture(rough);
        roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
        roughnessMap.wrapT = THREE.RepeatWrapping;
        roughnessMap.anisotropy = options.maxAniso;
    }

    // Tier R's paint (KERB_RESCUE_PAINT): repainted only on a change, then
    // uploaded once (a texture upload, no program).
    let rescue = false;
    const setRescue = (on) => {
        if ((on === true) === rescue) {
            return;
        }
        rescue = on === true;
        const [paintRed, paintWhite] = rescue ? kerbRescuePaint(v3) : [red, white];
        paint(paintRed, paintWhite, null);
        map.needsUpdate = true;
    };

    return { map, roughnessMap, setRescue };
}

/**
 * Tier R's red and white (KERB_RESCUE_PAINT): each keeps `contrast` of its
 * distance from the paint's grey, the mean of the two colours' relative
 * luminance, in linear RGB; as sRGB hex for the canvas.
 *
 * @param {boolean} [v3] The K3 paint (KERB_PAINT_V3) instead of the classic one
 * @returns {[number, number]} [red, white]
 */
export function kerbRescuePaint(v3 = false) {
    const red = new THREE.Color(v3 ? KERB_PAINT_V3.red : COLORS.kerbRed);
    const white = new THREE.Color(v3 ? KERB_PAINT_V3.white : COLORS.kerbWhite);
    const luminance = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const grey = (luminance(red) + luminance(white)) / 2;
    const k = KERB_RESCUE_PAINT.contrast;
    const toward = (c) => new THREE.Color(grey + k * (c.r - grey), grey + k * (c.g - grey), grey + k * (c.b - grey)).getHex();

    return [toward(red), toward(white)];
}

/**
 * Block average of the kerb paint in linear RGB: half red, half white, a few
 * per cent under the flat colours for the scratches and grime in the canvas.
 *
 * @returns {[number, number, number]}
 */
function kerbPaintMean(v3 = false) {
    const red = new THREE.Color(v3 ? KERB_PAINT_V3.red : COLORS.kerbRed);
    const white = new THREE.Color(v3 ? KERB_PAINT_V3.white : COLORS.kerbWhite);
    const dirt = 0.95;

    return [((red.r + white.r) / 2) * dirt, ((red.g + white.g) / 2) * dirt, ((red.b + white.b) / 2) * dirt];
}

// ── Ориентири (OSM) ─────────────────────────────────────────────────────

/**
 * Реалните трибуни и сгради около пистата, от OpenStreetMap.
 *
 * Това е разликата между „някакво трасе с правилната форма" и разпознаваемо
 * място: стените от трибуни покрай стартовата права на Монца или каньонът на
 * Монако се четат от една снимка. (Дърветата от същия източник строи
 * vegetation.js.)
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {import('./terrain.js').TerrainSampler} sampler
 * @param {object|null} look
 * @param {boolean} night
 * @param {() => THREE.CanvasTexture} crowd Споделената текстура на публиката
 * @param {{lowPower: boolean, maxAniso: number, phone: boolean, landmarks: {storeys?: string}|null}} options
 * @returns {THREE.Object3D[]}
 */
function buildLandmarks(track, circuit, sampler, look, night, crowd, options) {
    const { grandstands = [], buildings = [] } = track.landmarks ?? {};

    // Изхвърляме сградите, които попадат върху/до трасето — в град като Монако
    // OSM има footprint-и точно на пистата (бежевите блокове през асфалта) —
    // и трибуните: колата минаваше през две от тях (Шанхай, Яс Марина).
    const clear = (ring) => !overlapsTrack(track, ring, track.width / 2 + 3);
    const stands = buildOsmGrandstands(track, grandstands, clear, sampler, crowd);
    // Височината е част от идентичността: жилищните блокове на Монако правят
    // каньона, а паддок постройките на Силвърстоун са ниски.
    const houses = buildFacades(track, buildings.filter(clear), circuit.buildingHeight ?? HOUSE_HEIGHT, sampler, circuit, look, night, options);
    const paintedCrowd = stands?.material[1];
    if (options.phone && paintedCrowd && houses[0]) {
        // Tier P: the buildings' program. The banks are too steep for its roof colour (facades.js vRoof is 0 on them).
        applyPatch(paintedCrowd, houses[0].material.userData.patches[0]);
        // With lit windows as well: the people's own emissive colour stays black.
        paintedCrowd.emissiveMap = houses[0].material.emissiveMap;
    }

    return stands ? [stands, ...houses] : houses;
}

/**
 * OSM сградите: слети в един mesh с материала от facades.js — фасадна плочка
 * върху метричните UV на ExtrudeGeometry, покрив по нормалата, нощем
 * разпръснати светещи прозорци според circuit.look.facade.
 *
 * Step 7 W6 B2. A house is so many whole storeys high as the map says
 * (landmarks.storeys), else by its footprint: half as high as it is wide among
 * the low houses of most circuits, as high as wide on the Strip, up to the
 * circuit's own height and a quarter. It goes down to the lowest land round
 * it, and its windows hang from the roof, so that cuts no row of them.
 * Long low blocks by the road wear the band of glass, in a mesh of their own, and so does every house within 26 m of the
 * centreline: single windows on a pale wall beat past the chase camera there 5 to 11 times a second.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<Array<[number, number]>>} rings
 * @param {number} baseHeight
 * @param {import('./terrain.js').TerrainSampler} sampler
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object|null} look
 * @param {boolean} night
 * @param {{lowPower: boolean, maxAniso: number, landmarks: {storeys?: string}|null}} options
 * @returns {THREE.Mesh[]}
 */
function buildFacades(track, rings, baseHeight, sampler, circuit, look, night, options) {
    return [false, true].flatMap((glass) => {
        const parts = [];
        const tops = [];
        const own = rings.filter((ring, r) => {
            const [length, depth] = outlineSpan(ring);
            const area = length * depth;
            if (glass !== (circuit.streetWalls !== true && (overlapsTrack(track, ring, 26) || (length > 90 && depth < 50 && overlapsTrack(track, ring, 50))))) {
                return false;
            }
            const [cx, cz] = ringCentroid(ring);
            const ground = sampler.heightAt(cx, cz) - 0.4;
            // The height before W6. Its seed is the house's place in the file, and the file keeps every old house there.
            const roll = 0.75 + hashNoise(r * 7 + 1) * 0.6;
            const before = baseHeight * roll;
            // The map's storeys, 0 where it knows none. Below 0 (+ 13) the house stands beside a window whose flash
            // reading has no room left: it may not grow, and in a city's street an unknown one keeps its roof (not a hut).
            const code = (options.landmarks?.storeys?.charCodeAt(r) || 48) - 48;
            const most = code < 0 ? before : Infinity;
            const byFootprint = code < 0 && circuit.streetWalls && area > 40 ? Infinity : Math.max(1, Math.round((roll * Math.min(baseHeight * 1.25, Math.sqrt((area * baseHeight) / 30))) / STOREY));
            const rise = Math.min(most, STOREY * ((code < 0 ? code + 13 : code) || byFootprint));
            const eaves = ground + rise;
            const walls = prism(ring, lowestLand(sampler, ring, ground), eaves);
            // The tile's top edge at the eaves and whole rows down to the ground: a height that may not change stretches them.
            const { position, uv } = walls.attributes;
            for (let v = 0; v < uv.count; v++) {
                uv.setY(v, ((position.getY(v) - eaves) * Math.max(1, Math.round(rise / STOREY)) * STOREY) / rise);
            }
            parts.push(walls);

            // Where the circuit names a roof colour, a small plain outline carries a tent roof, too shallow for the material
            // to paint its sides as walls (facades.js vRoof).
            const peak = [cx, eaves + depth / 4, cz];
            const tent = look?.facade?.roof && area < 500 && ring.length < 6 && peak[1] < ground + most;
            if (tent) {
                const roof = new QuadBuilder();
                ring.forEach(([ax, az], j) => {
                    const [bx, bz] = ring[(j + 1) % ring.length];
                    roof.quad([ax, eaves, az], [bx, eaves, bz], peak, peak, 0, 0, ax + bx - 2 * cx, az + bz - 2 * cz);
                });
                parts.push(roof.build());
            }
            tops.push(tent ? peak[1] : eaves);

            return true;
        });
        if (own.length === 0) {
            return [];
        }
        const material = buildingMaterial(circuit, { night, look, lowPower: options.lowPower, glass });
        material.map.anisotropy = options.maxAniso;
        const mesh = new THREE.Mesh(mergeAll(parts), material);
        // The TV director's line of sight (tvDirector SIGHT): no post inside or behind a building. `tops` are the roofs as
        // they are drawn, metres in the world.
        mesh.userData.sight = { rings: own, height: baseHeight, tops };

        return mesh;
    });
}

/**
 * OSM трибуните: цокъл, наклонена седалкова банка с публика по ръбовете,
 * които гледат към трасето, вертикални стени по останалите и покривна плоча.
 * Един mesh с две групи (конструкция / публика) → 2 draw call-а за всички.
 *
 * Step 7 W6 B3: a stand is as high as it is deep (standHeight); under 9 m it
 * is open and its walls follow the rows. Two tones, a dark gap under a roof,
 * and past CROWD_REACH plain rows instead of people, where a blank wall stood.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<Array<[number, number]>>} rings
 * @param {(ring: Array<[number, number]>) => boolean} clear Whether an outline keeps off the road
 * @param {import('./terrain.js').TerrainSampler} sampler
 * @param {() => THREE.CanvasTexture} crowd
 * @returns {THREE.Mesh|null}
 */
function buildOsmGrandstands(track, rings, clear, sampler, crowd) {
    const structureParts = [];
    const crowdParts = [];
    const add = (geometry, tone, parts = structureParts) => {
        if (geometry) {
            paintGeometryFlat(geometry, tone);
            parts.push(geometry);
        }
    };

    rings.forEach((ring, r) => {
        if (ring.length < 3 || !clear(ring)) {
            return;
        }

        const [, depth, area] = outlineSpan(ring);
        const height = standHeight(ring, r);
        const roofed = height > 9;
        const base = sampler.heightAt(...ringCentroid(ring)) - 0.4;
        const front = base + height * 0.3;
        const top = base + height;
        // Седалките се качват навътре: наклон ~28°, но не по-дълбоко от
        // половината контур (тесни трибуни).
        const run = Math.min((top - front) * 1.3, depth / 2);
        const outward = Math.sign(area);
        const walls = new QuadBuilder();
        const rows = new QuadBuilder();
        const seats = new QuadBuilder();
        // The upper corners of the walls and, without a roof, of the slab behind the rows. There they draw back over the
        // rows, so the sides with rows come first.
        const upper = [...ring];
        const facings = [];
        for (const facing of [true, false]) {
            ring.forEach(([ax, az], j) => {
                const k = (j + 1) % ring.length;
                const [bx, bz] = ring[k];
                const len = Math.hypot(bx - ax, bz - az);
                // Външна нормала на ръба според ориентацията на контура.
                const ox = (outward * (bz - az)) / len;
                const oz = (outward * (ax - bx)) / len;
                const road = len < 6 ? Infinity : roadAhead(track, (ax + bx) / 2, (az + bz) / 2, ox, oz);
                if (len < 1 || facing !== road < Infinity) {
                    return;
                }
                const a = facing ? [ax - ox * run, az - oz * run] : upper[j];
                const b = facing ? [bx - ox * run, bz - oz * run] : upper[k];
                if (facing && !roofed) {
                    for (const c of [j, k]) {
                        // Between two sides with rows: to where both banks end, not to the end of the one that came last.
                        const [px, pz] = (facings[c] ??= [ox, oz]);
                        const back = run / Math.max(0.5, 1 + px * ox + pz * oz);
                        upper[c] = [ring[c][0] - (px + ox) * back, ring[c][1] - (pz + oz) * back];
                    }
                }
                // Under a roof the walls end short of it: a dark gap, the roof's own edge.
                const high = facing || !roofed ? top : top - 1.6;
                (!facing ? walls : road < CROWD_REACH ? seats : rows).quad(
                    [ax, front, az],
                    [bx, front, bz],
                    [b[0], high, b[1]],
                    [a[0], high, a[1]],
                    ...crowdRepeat(len, Math.hypot(run, top - front)),
                    ox,
                    oz
                );
                if (high < top) {
                    rows.quad([ax, high, az], [bx, high, bz], [bx, top, bz], [ax, top, az], 0, 0, ox, oz);
                }
            });
        }

        add(prism(ring, lowestLand(sampler, ring, base), front), COLORS.grandstandBase);
        add(roofed ? prism(ring, top, top + 0.4) : prism(upper, top - 0.2, top), COLORS.grandstand);
        add(walls.build(), COLORS.grandstand);
        add(rows.build(), COLORS.grandstandRoof);
        add(seats.build(), 0xffffff, crowdParts);
    });

    const structure = mergeAll(structureParts);
    if (!structure) {
        return null;
    }

    const groups = [structure];
    const materials = [new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.75 })];
    const seating = mergeAll(crowdParts);
    if (seating) {
        groups.push(seating);
        materials.push(new THREE.MeshStandardMaterial({ map: crowd(), metalness: 0, roughness: 0.9 }));
    }

    const mesh = new THREE.Mesh(mergeGeometries(groups, true), materials);
    // Which outlines stand: realStands.js builds on them.
    mesh.userData.plainStands = 'map';
    mesh.userData.stood = rings.map((_, r) => r).filter((r) => rings[r].length > 2 && clear(rings[r]));

    return mesh;
}

/**
 * How far the road lies in front of a stand's side, from its middle (mx, mz)
 * with the outward normal (ox, oz): the distance to the nearest centreline
 * point when that is before the side (within about 70°), else Infinity.
 *
 * @param {import('./track.js').Track} track
 * @returns {number} Metres
 */
export function roadAhead(track, mx, mz, ox, oz) {
    const { xs, zs, count } = track;
    let dist = Infinity;
    let ahead = 0;

    for (let i = 0; i < count; i += 4) {
        const dx = xs[i] - mx;
        const dz = zs[i] - mz;
        const d = Math.hypot(dx, dz);
        if (d < dist) {
            dist = d;
            ahead = dx * ox + dz * oz;
        }
    }

    return ahead > 0.34 * dist ? dist : Infinity;
}

/**
 * Натрупва четириъгълници (несподелени върхове → плоски нормали) с UV в
 * метри/мащаб и навивка, обърната към зададената посока.
 */
class QuadBuilder {
    constructor() {
        this.positions = [];
        this.uvs = [];
        this.indices = [];
    }

    /**
     * @param {number[]} a Долу-ляво
     * @param {number[]} b Долу-дясно
     * @param {number[]} c Горе-дясно
     * @param {number[]} d Горе-ляво
     * @param {number} u Ширина в тайлове
     * @param {number} v Височина в тайлове
     * @param {number} faceX Посока (XZ), към която гледа лицето
     * @param {number} faceZ
     */
    quad(a, b, c, d, u, v, faceX, faceZ) {
        const start = this.positions.length / 3;
        this.positions.push(...a, ...b, ...c, ...d);
        this.uvs.push(0, 0, u, 0, u, v, 0, v);

        // Нормала на (a, b, c); обръщаме реда, ако сочи срещу лицето.
        const abx = b[0] - a[0];
        const aby = b[1] - a[1];
        const abz = b[2] - a[2];
        const acx = c[0] - a[0];
        const acy = c[1] - a[1];
        const acz = c[2] - a[2];
        const nx = aby * acz - abz * acy;
        const nz = abx * acy - aby * acx;
        const flip = nx * faceX + nz * faceZ < 0;

        if (flip) {
            this.indices.push(start, start + 2, start + 1, start, start + 3, start + 2);
        } else {
            this.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
        }
    }

    /**
     * Неиндексирана геометрия — ExtrudeGeometry също е такава, а
     * mergeGeometries отказва микс от индексирани и неиндексирани части.
     *
     * @returns {THREE.BufferGeometry|null}
     */
    build() {
        if (this.indices.length === 0) {
            return null;
        }
        const indexed = new THREE.BufferGeometry();
        indexed.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
        indexed.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
        indexed.setIndex(this.indices);

        const geometry = indexed.toNonIndexed();
        indexed.dispose();
        geometry.computeVertexNormals();

        return geometry;
    }
}

/**
 * Издига един контур в обем между две височини на света.
 *
 * @param {Array<[number, number]>} ring
 * @param {number} bottom Metres
 * @param {number} top
 * @returns {THREE.BufferGeometry}
 */
function prism(ring, bottom, top) {
    // Shape живее в XY; z се обръща, за да съвпадне с XZ след ротацията.
    const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: top - bottom, bevelEnabled: false, curveSegments: 1 });
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, bottom, 0);

    return geometry;
}

/**
 * A metre under the lowest land below an outline's sides, as it is drawn: what
 * stands on a slope goes down to it, so nothing hangs in the air.
 *
 * @param {import('./terrain.js').TerrainSampler} sampler
 * @param {Array<[number, number]>} ring
 * @param {number} lowest What the thing stands on in its middle, metres
 * @returns {number} Metres
 */
function lowestLand(sampler, ring, lowest) {
    ring.forEach(([ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];
        for (let t = 0; t < 1; t += 2 / Math.hypot(bx - ax, bz - az)) {
            lowest = Math.min(lowest, sampler.drawnHeightAt(ax + (bx - ax) * t, az + (bz - az) * t));
        }
    });

    return lowest - 1;
}

/**
 * Слива геометрии в една и освобождава частите. Сливането не е разкош: 160
 * отделни сгради са 160 draw call-а и сами по себе си свалят кадрите на
 * телефон под играбилното.
 *
 * @param {THREE.BufferGeometry[]} geometries
 * @returns {THREE.BufferGeometry|null}
 */
function mergeAll(geometries) {
    if (geometries.length === 0) {
        return null;
    }

    const merged = mergeGeometries(geometries, false);
    for (const geometry of geometries) {
        geometry.dispose();
    }
    if (!merged) {
        return null;
    }

    merged.computeVertexNormals();
    merged.computeBoundingSphere();

    return merged;
}

/**
 * Дали контур (сграда) попада на по-малко от `clearance` метра от осевата линия
 * — т.е. върху/до трасето. Проверката е по ръбове през всяка 2-ра осева точка;
 * еднократна е (при билд на mesh-а), не в кадъра.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<[number, number]>} ring
 * @param {number} clearance
 * @returns {boolean}
 */
function overlapsTrack(track, ring, clearance) {
    const { xs, zs, count } = track;
    const c2 = clearance * clearance;
    const n = ring.length;

    // Проверяваме РЪБОВЕТЕ, не само върховете: дълга стена (напр. по средата на
    // Монако) има върхове далеч от трасето, но ръбът ѝ го пресича — само по
    // върхове минаваше през филтъра и оставаше „сляпа" бежева стена на пистата.
    for (let j = 0; j < n; j++) {
        const [ax, az] = ring[j];
        const [bx, bz] = ring[(j + 1) % n];

        for (let i = 0; i < count; i += 2) {
            if (distToSegmentSq(xs[i], zs[i], ax, az, bx, bz) < c2) {
                return true;
            }
        }
    }

    return false;
}

/** Квадрат на разстоянието от точка (px,pz) до отсечка (ax,az)-(bx,bz). */
function distToSegmentSq(px, pz, ax, az, bx, bz) {
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;

    let t = lenSq > 0 ? ((px - ax) * dx + (pz - az) * dz) / lenSq : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;

    const ex = px - (ax + t * dx);
    const ez = pz - (az + t * dz);

    return ex * ex + ez * ez;
}

/**
 * @param {Array<Array<number>>} ring
 * @returns {[number, number]}
 */
function ringCentroid(ring) {
    let x = 0;
    let z = 0;

    for (const point of ring) {
        x += point[0];
        z += point[1];
    }

    return [x / ring.length, z / ring.length];
}

// ── Процедурни трибуни ──────────────────────────────────────────────────

export const GRANDSTAND = {
    depth: 18, // дълбочина навън, m
    height: 12, // височина, m
    section: 26, // дължина на секция по трасето, m
    span: 165, // колко от правата да покрием, m
    gapMain: 7, // отстъп от ръба на асфалта на правата, m
    gapCorner: 9, // в завоите — зад чакъла (decor.js: до half + 7.8), at least
    // A corner stand's front stays this far behind the sim's wall (track.js),
    // room for the armco and the stand's fence. At gap 9 alone Spa's wall ran
    // 1 m past one stand's front: the car drove through its fence and into
    // the crowd.
    clear: 1,
    // The bank's front edge sits height × (1 − drop) = 1.44 m up (step 7
    // W1.4): at 0.6 the stand showed 4.8 m of blank wall to the track.
    drop: 0.88,
};

/**
 * decor.js buildTyreStacks / buildTecproBarriers: the back of their catch
 * fence (half + 9.7) and its 12 cm poles, plus a hand's width.
 */
const DECOR_BARRIER_BACK = 10.05;

/** A stand's catch fence: this far behind the sim's wall, past the armco's posts. */
const STAND_FENCE = 0.65;

/**
 * Процедурни трибуни: главната срещу питовете на старт/финала (както на всяка
 * реална писта) плюс банки на външната страна на трите най-остри завоя.
 * Реалните OSM ориентири са малко — това добавя „стадион" атмосфера, без да
 * зависи от пълнотата на OSM.
 *
 * Инстанцирани (тяло/покрив/борд + фигури) и без сянка — леко за телефон.
 * Публиката е САМО на наклонената банка (материал по група).
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{from: number, to: number, sign: number}} pitRange
 * @param {(x: number, z: number) => number} terrainHeight
 * @param {object|null} look
 * @param {() => THREE.CanvasTexture} crowd Споделената текстура на публиката
 * @returns {THREE.Group}
 */
function buildGrandstands(track, circuit, pitRange, terrainHeight, look, crowd) {
    const { xs, ys, zs, nx, nz, tx, tz, count, spacing } = track;
    const { depth: DEPTH, height: HEIGHT, section: SECTION, drop: DROP } = GRANDSTAND;
    const group = new THREE.Group();
    const step = Math.max(1, Math.round(SECTION / spacing));
    // Sections stand step rows apart (28 m at 4 m rows): each is that long,
    // so a straight run has no gaps (SECTION × 0.9 left 4.6 m ones). The TV
    // rings (decor.js computeGrandstandBounds) keep SECTION; the director
    // grows them by 8 m anyway (tvDirector PLACE.standClear).
    const LENGTH = step * spacing;

    const placements = grandstandPlacements(track, circuit, pitRange);
    const totalSections = placements.reduce((sum, p) => sum + p.sections, 0);

    const concrete = new THREE.MeshStandardMaterial({ color: COLORS.grandstand, metalness: 0.0, roughness: 0.85 });
    const crowdMat = new THREE.MeshStandardMaterial({ map: crowd(), color: 0xffffff, metalness: 0.0, roughness: 0.9 });
    // Metalness 0.45 left the roof's underside, lit only by the sky, black.
    const roofMat = new THREE.MeshStandardMaterial({ color: COLORS.grandstandRoof, metalness: 0.1, roughness: 0.8 });

    // Падок бордовете пред главната трибуна (същите думи като hoardings.js).
    const hoarding = makeHoardingTexture(circuitNameBg(track.slug));
    hoarding.repeat.set(2, 1);
    // Softer than the boards on the walls: beside the people of the stand their black and white pieces beat past the start's chase camera.
    const wash = hoarding.image.getContext('2d');
    wash.fillStyle = 'rgba(80, 72, 76, 0.4)';
    wash.fillRect(0, 0, hoarding.image.width, hoarding.image.height);
    const hoardMat = new THREE.MeshStandardMaterial({ map: hoarding, metalness: 0.1, roughness: 0.6 });
    const hoardGeo = new THREE.BoxGeometry(0.3, 1.3, LENGTH * 0.96);

    // Наклонена седяща банка вместо блокче, вдига се навън, както истинска
    // трибуна. +X сочи към трасето след rotation.y. Само банката носи
    // публиката: its uv runs seats along the track (u, towards the viewer's
    // right from the track) and rows up the slope (v, heads towards the back).
    const [X, Y, Z] = [DEPTH / 2, HEIGHT / 2, LENGTH / 2];
    const lip = Y - HEIGHT * DROP;
    const [shell, frame, bank] = [new QuadBuilder(), new QuadBuilder(), new QuadBuilder()];
    bank.quad([X, lip, Z], [X, lip, -Z], [-X, Y, -Z], [-X, Y, Z], ...crowdRepeat(LENGTH, Math.hypot(DEPTH, HEIGHT * DROP)), 1, 0);
    shell.quad([X, -Y, Z], [X, -Y, -Z], [X, lip, -Z], [X, lip, Z], 0, 0, 1, 0);
    // The back and the frame under the seats' slab are a quarter darker (step 7 W6): no blank face the size of a house.
    frame.quad([-X, -Y, Z], [-X, -Y, -Z], [-X, Y, -Z], [-X, Y, Z], 0, 0, -1, 0);
    for (const z of [-Z, Z]) {
        frame.quad([-X, -Y, z], [X, -Y, z], [X, lip - 1, z], [-X, Y - 1, z], 0, 0, 0, z);
        shell.quad([-X, Y - 1, z], [X, lip - 1, z], [X, lip, z], [-X, Y, z], 0, 0, 0, z);
    }
    const bodyGeo = mergeGeometries([shell, frame, bank].map((quads) => quads.build()), true);
    const bodyMats = [concrete, new THREE.MeshStandardMaterial({ color: COLORS.grandstandBase, metalness: 0, roughness: 0.85 }), crowdMat];

    const roofGeo = new THREE.BoxGeometry(DEPTH * 0.92, 0.4, LENGTH);

    // Инстанцирани: 3 draw call-а (тяло/покрив/борд) вместо десетки меша — и
    // толкова по-малко в сенчестия pass.
    const bodies = new THREE.InstancedMesh(bodyGeo, bodyMats, totalSections);
    const roofs = new THREE.InstancedMesh(roofGeo, roofMat, totalSections);
    const hoards = new THREE.InstancedMesh(hoardGeo, hoardMat, totalSections);

    // 3D публика на предния ред: при близък поглед текстурата е плоска, а
    // няколко десетки low-poly фигури я „отлепят". Всички торсове, ръце и
    // крака остават ЕДИН инстанциран меш; главите са вторият. At 0.6 scale
    // and in the front row only they match the painted crowd (a full-size
    // figure spanned three painted rows: giants in a queue).
    const perRow = 10;
    const figureRows = 1;
    const FIGURE_SCALE = 0.6;
    const bodyParts = [];
    const addBodyPart = (geometry, shade) => {
        paintGeometryFlat(geometry, shade);
        bodyParts.push(geometry);
    };
    const torso = new THREE.CylinderGeometry(0.16, 0.22, 0.42, 6, 1);
    torso.scale(1, 1, 0.75);
    torso.translate(0, 0.36, 0);
    addBodyPart(torso, 0xffffff);
    for (const side of [-1, 1]) {
        const arm = new THREE.CylinderGeometry(0.042, 0.05, 0.34, 5, 1);
        arm.rotateZ(side * 0.18);
        arm.translate(side * 0.205, 0.34, 0);
        addBodyPart(arm, 0xf1f1f1);

        const leg = new THREE.CylinderGeometry(0.05, 0.06, 0.28, 5, 1);
        leg.rotateX(-0.38);
        leg.translate(side * 0.075, 0.11, 0.045);
        addBodyPart(leg, 0x8c8c8c);
    }
    const figureGeo = mergeGeometries(bodyParts, false);
    for (const part of bodyParts) {
        part.dispose();
    }
    const headGeo = new THREE.SphereGeometry(0.115, 8, 6);
    headGeo.scale(0.92, 1.08, 0.94);
    headGeo.translate(0, 0.67, 0);
    const figures = new THREE.InstancedMesh(
        figureGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.92 }),
        totalSections * perRow * figureRows
    );
    const heads = new THREE.InstancedMesh(
        headGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 }),
        totalSections * perRow * figureRows
    );
    const shirt = new THREE.Color();
    const skin = new THREE.Color();
    const shirts = [0xa93f45, 0xd8d4ca, 0x416b9a, 0xb89a3e, 0x447a5c, 0xa8693e, 0x41464d];
    const skins = [0xf0c9aa, 0xd9aa83, 0xbd825d, 0x925b3f, 0x70442f, 0xe7b995];

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const personQuaternion = new THREE.Quaternion();
    const jitterQuaternion = new THREE.Quaternion();
    const personScale = new THREE.Vector3();
    const local = new THREE.Vector3();
    let n = 0;
    let hoard = 0;
    let figure = 0;

    for (const placement of placements) {
        const { sign, gap } = placement;
        const wall = sign > 0 ? track.wallRight : track.wallLeft;

        for (let s = 0; s < placement.sections; s++) {
            const sectionRow = placement.startRow + s * step;
            const i = ((sectionRow % count) + count) % count;
            const half = track.halfWidths[i];
            // Наклонената банка гледа към +X в локални координати; от лявата
            // страна (sign<0) секцията се обръща на 180°, за да гледа трасето.
            quaternion.setFromAxisAngle(UP, Math.atan2(tx[i], tz[i]) + (sign < 0 ? Math.PI : 0));
            const off = sign * (half + gap + DEPTH / 2);
            const cx = xs[i] + nx[i] * off;
            const cz = zs[i] + nz[i] * off;
            // Стъпва на терена (семплера), леко вкопана — иначе виси над
            // спускащия се банкет.
            const groundY = Math.min(ys[i], terrainHeight(cx, cz)) - 0.3;

            position.set(cx, groundY + HEIGHT / 2, cz);
            bodies.setMatrixAt(n, matrix.compose(position, quaternion, scale));

            // Покрив над задната (високата) част, надвиснал над седалките.
            position.set(cx, groundY + HEIGHT + 0.4, cz);
            roofs.setMatrixAt(n, matrix.compose(position, quaternion, scale));

            // Рекламен борд пред трибуната (в завоите там е чакъл — без борд).
            // Never inside the drivable corridor: its face is on the wall line
            // (track.js), on top of the pit straight's 1 m concrete wall
            // (trackside.js), or past the straight behind the armco and over it.
            if (placement.hoardings) {
                const onWall = sectionRow >= pitRange.from && sectionRow <= pitRange.to && pitRange.from !== pitRange.to;
                const lateral = sign * wall[i];
                const hoardOff = sign * (wall[i] + (onWall ? 0.15 : 0.45));
                const base = onWall
                    ? ys[i] - lateral * track.bankSlope[i] + 1.0
                    : Math.max(vergeHeight(track, i, lateral, -0.12), terrainHeight(xs[i] + nx[i] * lateral, zs[i] + nz[i] * lateral)) + 1.03;
                position.set(xs[i] + nx[i] * hoardOff, base + 0.66, zs[i] + nz[i] * hoardOff);
                hoards.setMatrixAt(hoard++, matrix.compose(position, quaternion, scale));
            }

            for (let row = 0; row < figureRows; row++) {
                for (let p = 0; p < perRow; p++) {
                    const personSeed = n * perRow * figureRows + row * perRow + p + 1;
                    // Непълни редове и малко различна гъстота са по-убедителни
                    // от математическа решетка от еднакви хора.
                    if (hashNoise(personSeed * 8.17) > 0.88) {
                        continue;
                    }

                    // Локално в рамката на секцията: x към трасето, y върху
                    // наклонената банка (същата формула като смъкването на
                    // върховете ѝ).
                    const seatX = DEPTH / 2 - 0.4 - row * 0.7 + (hashNoise(personSeed * 2.31) - 0.5) * 0.1;
                    const seatFront = (seatX + DEPTH / 2) / DEPTH;
                    local.set(
                        seatX,
                        HEIGHT * (1 - DROP * seatFront) + 0.05,
                        (p / (perRow - 1) - 0.5) * LENGTH * 0.8 + (hashNoise(personSeed * 3.73) - 0.5) * 0.42
                    );
                    local.applyQuaternion(quaternion);

                    position.set(cx + local.x, groundY + local.y, cz + local.z);
                    const width = (0.9 + hashNoise(personSeed * 4.91) * 0.2) * FIGURE_SCALE;
                    const height = (0.88 + hashNoise(personSeed * 6.13) * 0.22) * FIGURE_SCALE;
                    personScale.set(width, height, width);
                    jitterQuaternion.setFromAxisAngle(UP, (hashNoise(personSeed * 7.19) - 0.5) * 0.36);
                    personQuaternion.copy(quaternion).multiply(jitterQuaternion);
                    matrix.compose(position, personQuaternion, personScale);
                    figures.setMatrixAt(figure, matrix);
                    heads.setMatrixAt(figure, matrix);

                    shirt.set(shirts[Math.floor(hashNoise(personSeed * 3.7) * shirts.length)]);
                    skin.set(skins[Math.floor(hashNoise(personSeed * 5.21) * skins.length)]);
                    figures.setColorAt(figure, shirt);
                    heads.setColorAt(figure, skin);
                    figure++;
                }
            }

            n++;
        }

        // Защитна ограда между трасето и трибуните — по целия им фронт. Долният
        // ръб слиза под банкета (иначе виси). It follows the sim's wall
        // behind the armco, the pit straight's wall and the boards (at half + 2
        // the start stand's stood inside the drivable corridor); a corner
        // stand leaves the rows where decor's tyre wall or Tecpro has its own.
        const fenceAt = (r, i) => sign * (wall[i] + STAND_FENCE);
        const start = placement.startRow - Math.floor(step / 2);
        for (const [from, to] of placement.fenceRuns ?? [[start, start + placement.sections * step]]) {
            group.add(fenceMesh(track, from, to, fenceAt, -0.8, placement.hoardings ? 4 : 3.2));
        }
    }

    hoards.count = hoard;
    figures.count = figure;
    heads.count = figure;
    for (const mesh of [bodies, roofs, hoards, figures, heads]) {
        mesh.computeBoundingSphere();
        group.add(mesh);
        if (mesh !== hoards) {
            // What realStands.js builds anew.
            mesh.userData.plainStands = 'start';
        }
    }

    return group;
}

/**
 * Къде застават процедурните трибуни: главната права срещу питовете и до три
 * банки на външната страна на най-острите завои — пропуснати, ако се удрят в
 * питовете, тунела, главната трибуна или OSM трибуна наблизо.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{from: number, to: number, sign: number}} pitRange
 * @returns {Array<{startRow: number, sections: number, sign: number, gap: number, fenceRuns?: Array<[number, number]>, hoardings: boolean}>}
 *          fenceRuns: a corner stand's catch-fence rows (none where decor draws its own)
 */
export function grandstandPlacements(track, circuit, pitRange) {
    const { xs, zs, nx, nz, count, spacing } = track;
    const { section: SECTION, span: SPAN } = GRANDSTAND;
    const step = Math.max(1, Math.round(SECTION / spacing));

    const placements = [
        {
            startRow: -Math.round(20 / spacing), // започва ~20 m преди старта
            sections: Math.max(3, Math.round(SPAN / SECTION)),
            sign: -pitRange.sign,
            gap: GRANDSTAND.gapMain,
            hoardings: true,
        },
    ];

    const inWrapped = (row, from, to) => {
        const d = (((row - from) % count) + count) % count;
        return d <= to - from;
    };
    const rowsOverlap = (a0, a1, b0, b1, margin) => {
        for (let r = a0; r <= a1; r++) {
            if (inWrapped(r, b0 - margin, b1 + margin)) {
                return true;
            }
        }
        return false;
    };

    const tunnel = circuit.tunnel
        ? [Math.round(circuit.tunnel.from / spacing), Math.round(circuit.tunnel.to / spacing)]
        : null;
    const osmStands = (track.landmarks?.grandstands ?? []).map(ringCentroid);
    // decor.js draws its tyre walls / Tecpro (and their catch fence) on these
    // rows, ± 6 (barrierRanges), as trackside.js barrierKinds reads them.
    const decorRanges = circuit.streetWalls !== true && circuit.runoff !== 'none' ? curvatureRanges(track, 0.022, 4) : [];
    const decorRow = (row, sign) => decorRanges.some((range) => -range.side === sign && inWrapped(row, range.from - 6, range.to + 6));

    const ranges = curvatureRanges(track, 0.02, 6).sort((a, b) => b.peak - a.peak);
    for (const range of ranges) {
        if (placements.length >= 4) {
            break;
        }

        const sections = Math.max(2, Math.min(4, Math.round(((range.to - range.from) * spacing) / SECTION)));
        const startRow = Math.round((range.from + range.to) / 2 - (sections * step) / 2);
        const endRow = startRow + sections * step;
        const sign = -range.side;

        const clashes =
            placements.some((p) => rowsOverlap(startRow, endRow, p.startRow, p.startRow + p.sections * step, 6)) ||
            (pitRange.from !== pitRange.to && rowsOverlap(startRow, endRow, pitRange.from, pitRange.to, 6)) ||
            (tunnel !== null && rowsOverlap(startRow, endRow, tunnel[0], tunnel[1], 4));
        if (clashes) {
            continue;
        }

        // Over the stand's rows: the farthest barrier it must clear (the sim's
        // wall, or decor's catch fence) against the narrowest road, so every
        // section's front (its own half + gap) is clear of it; and the runs of
        // rows where the stand's catch fence stands (not where decor's does).
        const wall = sign > 0 ? track.wallRight : track.wallLeft;
        const fenceRuns = [];
        let back = 0;
        let half = Infinity;
        for (let r = startRow - Math.ceil(step / 2); r <= endRow - Math.floor(step / 2); r++) {
            const i = ((r % count) + count) % count;
            const decor = decorRow(r, sign);
            const run = fenceRuns[fenceRuns.length - 1];
            half = Math.min(half, track.halfWidths[i]);
            back = Math.max(back, wall[i] + GRANDSTAND.clear, decor ? track.halfWidths[i] + DECOR_BARRIER_BACK : 0);
            if (decor) {
                continue;
            }
            if (run?.[1] === r - 1) {
                run[1] = r;
            } else {
                fenceRuns.push([r, r]);
            }
        }
        const gap = Math.max(GRANDSTAND.gapCorner, back - half);

        const mid = (((startRow + Math.round((sections * step) / 2)) % count) + count) % count;
        const off = sign * (track.halfWidths[mid] + gap + GRANDSTAND.depth / 2);
        const cx = xs[mid] + nx[mid] * off;
        const cz = zs[mid] + nz[mid] * off;
        if (osmStands.some(([sx, sz]) => Math.hypot(sx - cx, sz - cz) < 45)) {
            continue;
        }

        placements.push({ startRow, sections, sign, gap, fenceRuns: fenceRuns.filter(([from, to]) => to > from), hoardings: false });
    }

    // Outside a hairpin a stand can reach the road's other leg (Imola, 3,330 m): the chase camera flew through its rows.
    return placements.filter((placement) => !sectionRings(track, placement).some((ring) => overlapsTrack(track, ring, track.width / 2 - 1)));
}

/** The sections of one placement in plan. */
function sectionRings({ xs, zs, nx, nz, tx, tz, count, spacing, halfWidths }, { startRow, sections, sign, gap }) {
    const step = Math.max(1, Math.round(GRANDSTAND.section / spacing));
    const along = (step * spacing) / 2;

    return Array.from({ length: sections }, (_, s) => {
        const i = (((startRow + s * step) % count) + count) % count;
        const near = sign * (halfWidths[i] + gap);
        const far = near + sign * GRANDSTAND.depth;

        return [[-along, near], [along, near], [along, far], [-along, far]].map(([a, c]) => [xs[i] + tx[i] * a + nx[i] * c, zs[i] + tz[i] * a + nz[i] * c]);
    });
}

/**
 * The procedural stands in plan, one [x, z] ring a section: what trees and barriers keep out of.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{from: number, to: number, sign: number}} pitRange
 * @returns {Array<Array<[number, number]>>}
 */
export function grandstandRings(track, circuit, pitRange) {
    if (!circuit.startGrandstands) {
        return [];
    }

    return grandstandPlacements(track, circuit, pitRange).flatMap((placement) => sectionRings(track, placement));
}

// ── Маршал ──────────────────────────────────────────────────────────────

/**
 * Маршал на банкета до стартовата линия. Вее кариран флаг на финалната
 * (летящата) обиколка — анимира се от Game.#frame чрез върнатия `flagPivot`.
 *
 * Процедурен, low-poly — без външен модел. Един е, затова няколкото меша са
 * без значение (локален, frustum-culled).
 *
 * @param {import('./track.js').Track} track
 * @param {boolean} phone Tier P: the flag links decor.js's one cloth program
 * @returns {{group: THREE.Group, flagPivot: THREE.Group}}
 */
function buildMarshal(track, phone) {
    const group = new THREE.Group();

    const hiVis = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.6 }); // оранжев елек
    const skin = new THREE.MeshStandardMaterial({ color: 0xe0a884, roughness: 0.75 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x24272c, roughness: 0.8 });

    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.8, 0.26), dark);
    legs.position.y = 0.4;
    group.add(legs);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.6, 0.28), hiVis);
    torso.position.y = 1.05;
    group.add(torso);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skin);
    head.position.y = 1.5;
    group.add(head);

    // Вдигната ръка към флага.
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.52, 0.12), hiVis);
    arm.position.set(0.32, 1.28, 0);
    arm.rotation.z = -0.7;
    group.add(arm);

    // ── Флаг на прът — pivot при дланта, върти се за „веене" ──
    const flagPivot = new THREE.Group();
    flagPivot.position.set(0.52, 1.5, 0);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.9, 6), dark);
    pole.position.y = 0.35;
    flagPivot.add(pole);

    const flagGeo = new THREE.PlaneGeometry(0.7, 0.45);
    flagGeo.translate(0.35, 0, 0); // виси от пръта надясно
    const checks = makeCheckeredTexture(8, 8);
    if (phone) {
        paintGeometryFlat(flagGeo, 0xffffff);
    }
    const flag = new THREE.Mesh(
        flagGeo,
        // x ≥ 0 over a negative width: the cloths' ripple weighs exactly 0 here.
        phone ? makeFlagMaterial(checks, { width: -1, phone }) : new THREE.MeshStandardMaterial({ map: checks, side: THREE.DoubleSide, roughness: 0.9 })
    );
    flag.position.y = 0.62;
    flagPivot.add(flag);

    group.add(flagPivot);

    // Точно до ръба на трасето (пред рекламния борд), малко след старт/финалната
    // линия, с лице към трасето — да се вижда ясно от минаващия болид. Стъпва
    // на вержа, не на нивото на асфалта.
    const i = Math.round(12 / track.spacing) % track.count;
    const off = track.halfWidths[i] + 1.4;
    group.position.set(
        track.xs[i] + track.nx[i] * off,
        vergeHeight(track, i, off),
        track.zs[i] + track.nz[i] * off
    );
    group.rotation.y = Math.atan2(-track.nx[i], -track.nz[i]);

    return { group, flagPivot };
}

// ── Процедурни текстури ─────────────────────────────────────────────────

/**
 * Кариран флаг / стартова лента — черно/бяло каре с дадени клетки.
 *
 * @param {number} columns
 * @param {number} rowsCount
 * @returns {THREE.CanvasTexture}
 */
function makeCheckeredTexture(columns, rowsCount) {
    const cell = 16;
    const canvas = document.createElement('canvas');
    canvas.width = columns * cell;
    canvas.height = rowsCount * cell;
    const ctx = canvas.getContext('2d');

    for (let y = 0; y < rowsCount; y++) {
        for (let x = 0; x < columns; x++) {
            ctx.fillStyle = (x + y) % 2 === 0 ? '#0a0a0a' : '#f4f4f4';
            ctx.fillRect(x * cell, y * cell, cell, cell);
        }
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;

    return texture;
}

/**
 * Бордовете пред главната трибуна: думите на hoardings.js (Падок• с
 * червената точка от логото, padok.bg, ПРОГНОЗИ), името на пистата на
 * кирилица и български трикольор. Един повтор е 1024 × 100 px за ~13.4 m ×
 * 1.3 m борд (repeat 2), така че буквите не са сплескани. Никакви марки,
 * никакво „F1".
 *
 * @param {string} name The circuit's place name (hoardings.js circuitNameBg)
 * @returns {THREE.CanvasTexture}
 */
function makeHoardingTexture(name) {
    const w = 1024;
    const h = 100;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const [brand, site, league] = BRAND_WORDS;
    // [words, background, letters, width share]; the dot never sits on red.
    // The name gets the widest panel: МЕКСИКО СИТИ has twelve letters.
    const panels = [
        [brand, '#141518', '#f2f2f2', 0.19],
        [site, '#d42a26', '#ffffff', 0.2],
        [league, '#f2f2f2', '#141518', 0.2],
        [name, '#14213d', '#ffffff', 0.31],
        [null, '', '', 0.1],
    ];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let x = 0;
    for (const [words, bg, fg, share] of panels) {
        const bw = Math.round(share * w);
        if (words === null) {
            ['#ffffff', '#00966e', '#d62612'].forEach((colour, band) => {
                ctx.fillStyle = colour;
                ctx.fillRect(x, (band * h) / 3, bw, h / 3 + 1);
            });
        } else {
            ctx.fillStyle = bg;
            ctx.fillRect(x, 0, bw, h);
            const dot = words === brand;
            let size = 60;
            ctx.font = `bold ${size}px sans-serif`;
            const room = bw * (dot ? 0.74 : 0.86);
            size = Math.floor(Math.min(size, (size * room) / (ctx.measureText(words).width || 1)));
            ctx.font = `bold ${size}px sans-serif`;
            const centre = x + bw / 2 - (dot ? size * 0.2 : 0);
            ctx.fillStyle = fg;
            ctx.fillText(words, centre, h / 2 + 2);
            if (dot) {
                ctx.fillStyle = '#d42a26';
                ctx.beginPath();
                ctx.arc(centre + ctx.measureText(words).width / 2 + size * 0.3, h / 2 + size * 0.28, size * 0.14, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        x += bw;
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;

    return texture;
}

// ── Помощни ─────────────────────────────────────────────────────────────

const UP = new THREE.Vector3(0, 1, 0);

/** CSS запис на 0xRRGGBB. */
function cssColor(hex) {
    return '#' + hex.toString(16).padStart(6, '0');
}

/**
 * Детерминиран шум в [0,1) от цяло число.
 *
 * @param {number} n
 * @returns {number}
 */
function hashNoise(n) {
    const x = Math.sin(n * 12.9898) * 43758.5453;

    return x - Math.floor(x);
}

/** Дробна част. */
function fract(v) {
    return v - Math.floor(v);
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} x
 * @returns {number}
 */
function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));

    return t * t * (3 - 2 * t);
}
