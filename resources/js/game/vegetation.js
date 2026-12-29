/**
 * Растителност: жива гора, банкет и птици.
 *
 * Дърветата идват от OSM (track.landmarks.trees: [x, z, scale]) и се сгъстяват
 * по circuit.treeDensity — същият път като стария buildTrees в mesh.js, но:
 *   - всяка инстанция има собствен цвят (HSL jitter през instanceColor),
 *     мащаб по писта (look.treeScale: Монца 20-25 m) и случаен yaw;
 *   - короните се люлеят от вятър във vertex шейдъра (кръпка през
 *     materialPatch — и в depth материала, за да се люлее и сянката);
 *   - LOD по разстояние от осевата линия, решено ПРИ СТРОЕЖА: до 140 m
 *     3D геометрия (камерата никога не е по-далеч от ~10 m от оста, така че
 *     нищо близко не е билборд), отвъд — кръстосани квадрати с процедурен
 *     атлас. Няма per-frame размяна на LOD и няма „попване";
 *   - близката гора е нарязана на парчета по ~700 m трасе, всяко със своя
 *     bounding sphere: frustum culling-ът реално маха работа, когато гората
 *     е зад камерата (една сфера за цялата писта не се изрязва никога);
 *   - тревни туфи и храсти по банкета (клирънс от асфалта както при
 *     дърветата), сухи храсти при пясъчен терен; ято птици денем.
 *
 * Всичко е детерминирано (hashNoise, seed от slug) — без Math.random —
 * и чисто визуално: симулацията никога не чете този модул. Модулът не пипа
 * document/window при зареждане; canvas текстурите се правят при строеж и
 * липсват тихо в Node (селфтестове).
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hashNoise } from './decor.js';
import { lightTrees, vergeTint } from './lightNature.js';
import { applyPatch } from './materialPatch.js';
import { runoffRanges } from './sim.js';
import { surfaceTierFor } from './surfaceShader.js';
import { nightGroundCurve, nightGroundFade, noise2 } from './terrain.js';
import { createCanopyTexture, createTreeGeometry, patchCanopyNormals } from './treeCanopy.js';

/**
 * Посоката на вятъра в XZ (единичен вектор). Една за цялата сцена — знамена,
 * дим и облаци четат същата, иначе гората се люлее срещу знамето.
 */
export const WIND_DIR = Object.freeze(new THREE.Vector2(0.8, 0.6));

/** Отвъд това разстояние от осевата линия дървото е билборд. */
const LOD_DISTANCE = 140;

/** Клирънс на дърво от осевата линия: полуширина + това (покрива run-off). */
export const TREE_CLEARANCE_EXTRA = 9;

/** Дължина трасе (m) на едно парче близка гора — компромис draw calls / culling. */
const NEAR_CHUNK_METRES = 700;

/** Парче с по-малко инстанции се слива с предишното — draw call за 10 дървета е загуба. */
const NEAR_CHUNK_MIN = 30;

/**
 * При такава плътност пистата е „гора" (Монца, Спа, Имола…), а OSM дава по
 * едно дърво на площ и спира на 400 m: запълваме по шум — 3D дървета до LOD
 * прага (тунелът от зеленина) и билборди до фона. Поляните остават там,
 * където шумът е под прага; ориентирите (трибуни, сгради) и стартовата права
 * се пропускат.
 */
const FOREST_FILL_MIN_DENSITY = 1.8;
const FOREST_FILL_NEAR = { from: 4, to: LOD_DISTANCE, spacing: 14, threshold: 0.42 };
const FOREST_FILL_FAR = { from: LOD_DISTANCE, to: 650, spacing: 24, threshold: 0.5 };
const FOREST_FILL_START_CLEAR = 80;

/**
 * Step 7 W6: whatever is planted beside the trees that were there stands this
 * far from the centreline, metres (config/game-landmarks.php `setback`).
 */
const PLANTED_FROM = 95;

/**
 * Step 7 W6 T2: parks filled like the forests above without being one of them:
 * their density stays under FOREST_FILL_MIN_DENSITY, so their own trees keep
 * their places. From PLANTED_FROM to 300 m out, cards alone on phones, nothing
 * on tier R.
 */
const PARK_FILL = ['rodriguez'];
const PARK_FILL_FAR = { ...FOREST_FILL_FAR, to: 300 };

/**
 * Step 7 W6 F6: no tree or bush as drawn stands in a house, within STAND_ROOM
 * metres of a stand (crowns grew out of the seats) or on these rows of the
 * track file (scenery.js, landmarks.scenery). Taken out after the pick, as the
 * foliage guard does, so every other tree stays where its flash was read.
 */
const STAND_ROOM = 6;
const TREELESS_ROWS = /^(road|houses|water|bowl|tents|trucks|crowd|lot|camp)$/;

/**
 * The land is drawn in triangles but read bilinearly, beside a slope metres
 * apart (terrain.js drawnHeightAt). A near tree that hangs higher than this
 * over what one sees comes down to it; no other tree moves.
 */
const HANG = 0.5;
/** The same for the far cards: only those that hang in plain sight (Spa, up to 15 m). */
const CARD_HANG = 2;

/**
 * RB-FLASH foliage guard (W3a FOL). On the strong PC with the fixed meter the
 * crowns of the forest rows nearest the road cross the chase view's top
 * corners against the sky and the stands 7–10 times a second (Red Bull Ring
 * T1–T2, Spa Les Combes, the Suzuka S-curves, Catalunya 3.0–3.5 km), and
 * their shadows sweep the red nose in the Red Bull Ring T-cam shot. Thinning
 * that row reads worse (sky gaps between the crowns that are left), so only
 * where the lab measured that source the near forest steps back. Levels are
 * metres beyond the tree clearance, per tier, as [default, band]: no near tree
 * stands closer than `default` (on for everyone), and „Без мигащи ефекти“
 * also hides the trees up to `band` (setFlickerSafeFoliage). A band of
 * LOD_DISTANCE lies past every near (3D) tree, so there the toggle draws no
 * near forest, only the billboards, as the phone toggle already does on the
 * three circuits: Spa on the desktop tiers, where the 60 m band moved the
 * next tree line into the right edge of the chase view (LD-A32).
 *   - `circuits`: the whole circuit. The near caps fill from beyond `setback`
 *     on every tier; a phone default above it then drops the capped trees
 *     inside it rather than re-fill the cap from farther out, so the phone
 *     keeps the 3D trees and billboards it had beyond that line (the band-less
 *     level the lab measured, LD-A21.2). `rescue`: tier R draws no near tree
 *     inside it, toggle or not, and never less than its tier's default
 *     (LD-A3 step 3; R does not take the toggle band: it hides only the band
 *     trees inside its own level, so a band beyond it changes R only under
 *     the toggle).
 *   - `segments`: only trees whose nearest centreline point lies `from`–`to`
 *     metres along the lap, after the caps, so the rest of the circuit keeps
 *     its W2 forest exactly; tier R inherits the levels (LD-A21.6). A segment
 *     binds the tiers it names; inside a whole circuit its levels take the
 *     place of the circuit's. Step 7 W6 T2 took in the two that W3 measured
 *     and left for the new trees: Montreal's long straight on phones (the
 *     reading fell from 7 to 2; a planted belt closes the view again) and Spa
 *     before Les Combes on the desktop tiers (5 to 2), run on from 2,550 to
 *     2,850 m for the conifers behind the TV cut there.
 *   - `refill`: what a phone default drops is made good with as many cards of
 *     the near forest, from PLANTED_FROM outwards, beside the ones it had.
 * Every other circuit keeps its W2 forest exactly: there a setback has no
 * measured flash to answer and would only cost trees. Placement and instance
 * counts only: no program and no shader text. The near chunks are re-cut from
 * the new placements, so a tier can gain or lose a forest chunk (one
 * instanced draw call each).
 */
const guardLevels = (phone) => Object.freeze({ desktop: Object.freeze([35, 60]), phone: Object.freeze(phone), rescue: 60 });
export const FOLIAGE_GUARD = Object.freeze({
    setback: 35,
    circuits: Object.freeze({
        red_bull_ring: guardLevels([90, 120]),
        spa: Object.freeze({ desktop: Object.freeze([35, LOD_DISTANCE]), phone: Object.freeze([60, 120]), rescue: 60, refill: true }),
        suzuka: guardLevels([60, 120]),
    }),
    segments: Object.freeze({
        monza: Object.freeze([Object.freeze({ from: 1230, to: 1420, phone: Object.freeze([35, 60]) })]),
        catalunya: Object.freeze([Object.freeze({ from: 2900, to: 3600, desktop: Object.freeze([35, 60]), phone: Object.freeze([35, 60]) })]),
        spa: Object.freeze([Object.freeze({ from: 2160, to: 2850, desktop: Object.freeze([60, LOD_DISTANCE]) })]),
        villeneuve: Object.freeze([Object.freeze({ from: 3400, to: 4100, phone: Object.freeze([60, 60]) })]),
    }),
});

/**
 * @param {{slug?: string}} track
 * @returns {boolean} Whether the foliage guard applies anywhere on this circuit
 */
export function foliageGuardApplies(track) {
    return track?.slug in { ...FOLIAGE_GUARD.circuits, ...FOLIAGE_GUARD.segments };
}

/**
 * This build's foliage guard: the circuit's levels for the tier, as spans along the lap.
 *
 * @param {{slug?: string}} track
 * @param {boolean} lowPower  The phone tiers' levels
 * @returns {{tier: 'phone'|'desktop', whole: object|undefined, spans: object[], reach: number}|null} `whole`: the circuit's entry
 */
function foliageGuardFor(track, lowPower) {
    const tier = lowPower ? 'phone' : 'desktop';
    const whole = FOLIAGE_GUARD.circuits[track?.slug];
    // A segment first: guardNearBand takes the first span that holds a tree.
    const spans = [...(FOLIAGE_GUARD.segments[track?.slug] ?? []), { from: -Infinity, to: Infinity, ...whole }].filter((span) => span[tier]);

    return spans.length === 0 ? null : { tier, whole, spans, reach: Math.max(...spans.map((span) => span[tier][1])) };
}

/**
 * Construction-time профили. Auto и High са старите стойности едно към едно.
 * Low/Medium режат самите инстанции, не само shader ефекти; Ultra добавя 23%
 * клонинги в съществуващите близки forest chunks и до 20% детайл по вержа.
 * Така броят InstancedMesh/material draw calls не расте. lowPower винаги печели
 * пред избраното качество и остава на стария мобилен таван.
 *
 * | profile  | near | total | tufts | bushes | retained/detail |
 * |----------|-----:|------:|------:|-------:|----------------:|
 * | low      | 1300 |  3000 |  2000 |     90 |             50% |
 * | medium   | 2000 |  4500 |  3000 |    135 |             75% |
 * | auto/high| 2600 |  6000 |  4000 |    180 |            100% |
 * | ultra    | 3200 |  7200 |  4800 |    216 |       123%/120% |
 * | lowPower | 1200 |  3200 |  1200 |     80 | old mobile caps |
 *
 * `bushes` counts groups of three to seven (BUSH_CLUSTER): bush by bush, a thinner tier would show single balls.
 *
 * `highNear` (FIX-FOL-MZM, RB-FLASH): per circuit, the lap spans where the
 * profile keeps High's near (3D) trees: only trees whose nearest centreline
 * point lies `from`–`to` metres along the lap, so the near forest there is
 * exactly High's (High's profile is the bound), and the rest of the circuit,
 * the far billboards and the verge keep the profile's own counts. Only Medium
 * has one, at Monza: its thinned crowns leave sunlit gaps in the shadow over
 * the wet road at about 700–750 m, and the sun glint blinks through them in
 * the chase view (7/3/0/0 at every start; 3/2/0/0 with High's vegetation).
 * 500–1000 m holds the measured 520–800 m and every tree whose crown shadow
 * can reach that road (636–976 m). Placement only: no program, no shader text.
 */
const VEGETATION_PROFILES = Object.freeze({
    low: Object.freeze({ name: 'low', near: 1300, total: 3000, tufts: 2000, bushes: 90, retain: 0.5, verge: 0.5 }),
    medium: Object.freeze({
        name: 'medium', near: 2000, total: 4500, tufts: 3000, bushes: 135, retain: 0.75, verge: 0.75,
        highNear: Object.freeze({ monza: Object.freeze([Object.freeze({ from: 500, to: 1000 })]) }),
    }),
    high: Object.freeze({ name: 'high', near: 2600, total: 6000, tufts: 4000, bushes: 180, retain: 1, verge: 1 }),
    ultra: Object.freeze({ name: 'ultra', near: 3200, total: 7200, tufts: 4800, bushes: 216, retain: 1, verge: 1.2 }),
    lowPower: Object.freeze({ name: 'lowPower', near: 1200, total: 3200, tufts: 1200, bushes: 80, retain: 1, verge: 1 }),
});

/**
 * @param {boolean} lowPower
 * @param {object|null|undefined} quality
 * @returns {object}
 */
function vegetationProfile(lowPower, quality) {
    if (lowPower) {
        return VEGETATION_PROFILES.lowPower;
    }
    if (quality?.csmQuality === 'ultra' || quality?.ao === true) {
        return VEGETATION_PROFILES.ultra;
    }
    if (quality?.csmQuality === 'low') {
        return VEGETATION_PROFILES.low;
    }
    if (quality?.csmQuality === 'medium') {
        return VEGETATION_PROFILES.medium;
    }

    // `auto`, `high` и липсващ профил пазят досегашната геометрия.
    return VEGETATION_PROFILES.high;
}

/** Пълна височина на геометрията по вид в локални единици (за билбордите). */
const TREE_HEIGHT = { deciduous: 8.9, conifer: 10.4, shrub: 1.8 };

const COLORS = {
    trunk: 0x4a3728,
    bird: 0x1c1b1f,
    dryBush: 0x8c7f52,
    /** The verge's own tone: mesh.js GRASS_TEXTURE_MEAN */
    tuft: 0x606c3c,
};

/**
 * Огледало на тревната лента в mesh.js (Y.grass, RUNOFF_DROP, RUNOFF_WIDTH):
 * туфите стъпват на нея, не на терена (той е ~0.35 m под лентата).
 */
const RIBBON = { y: -0.12, drop: 0.035, width: 8 };

/**
 * Verge bushes stand beyond the barrier line, never on the mown run-off
 * verge: at least `edge` metres from the asphalt edge, `wall` metres behind
 * the corridor's wall (track.wallLeft/wallRight, which the armco follows),
 * plus up to `spread` metres of jitter. `section` keeps them as far from
 * any other part of the track (hairpins, parallel straights).
 */
const BUSH_CLEARANCE = Object.freeze({ edge: 12, wall: 14.5, spread: 3, section: 12 });

/**
 * They grow three to seven together, low, `gap` metres and up to `more`
 * farther apart (step 7 W6, LD-A132 §10.8: single balls, one every 25 m, made
 * the lawn look emptier than none). At 85 m/s less than one group a second goes
 * by on either side, three and more bushes did before. BUSH_HEIGHT keeps them
 * under 1.2 m, so they may stand beside a full flash window (§9).
 */
const BUSH_CLUSTER = Object.freeze({ grass: [60, 100], sand: [100, 240] });
const BUSH_HEIGHT = 0.45;

/**
 * Профили на вятъра: от коя локална височина започва люлеенето, къде е
 * пълно и амплитудата (в локални единици — умножава се по мащаба на
 * инстанцията, така че голямото дърво се люлее повече в метри).
 */
const WIND_PROFILES = {
    tree: { y0: 1.5, y1: 7.0, amp: 0.45 },
    billboard: { y0: 0.15, y1: 0.85, amp: 0.05 },
    tuft: { y0: 0.0, y1: 0.5, amp: 0.25 },
};

const BIRD_COUNT = 16;

const UP = new THREE.Vector3(0, 1, 0);

/**
 * @typedef {object} VegetationOptions
 * @property {boolean} [lowPower]
 * @property {object} [quality]                 game.quality — избира construction-time профила
 * @property {object} [look]                    Замества circuit.look
 * @property {Array<Array<number>>} [trees]     Замества track.landmarks.trees
 * @property {{scenery?: Array<Array>, fill?: number[][], planted?: number[][]}|null} [landmarks]  The track file's landmarks as they came (track.js drops
 *           what it does not know): the rows no tree stands on, and the seeds that keep the forest (forestFill)
 * @property {Array<Array<Array<number>>>} [stands]  Plan rings of the procedural stands (mesh.js grandstandRings)
 * @property {boolean} [birds]                  Ято птици (default: денем)
 * @property {number} [maxAniso]
 * @property {{line: object, files?: import('./lightNature.js').LightFiles|null, settled?: Promise<import('./lightNature.js').LightFiles|null>, rest?: () => (Promise<void>|undefined)}|null} [nature]
 *           The photographed wood in place of the drawn one (phone, Low): its files, or their promise. null files: the drawn one.
 *           rest: awaited between its draws where the files came as a promise
 */

/**
 * @typedef {object} Vegetation
 * @property {THREE.Group} group
 * @property {(dt: number, camera?: THREE.Camera, windTime?: number) => void} update
 * @property {(flickerSafe: boolean) => number} setFlickerSafe  See setFlickerSafeFoliage
 * @property {() => void} dispose
 * @property {Promise<void>|null} landed  The wood waits for its picture until then (options.nature); null: it stands
 * @property {{uWindTime: {value: number}, uWindDir: {value: THREE.Vector2}}} uniforms  Споделени с всички кръпки
 * @property {{near: number, far: number, tufts: number, bushes: number, chunks: number}} stats
 */

/**
 * Flicker-safe switch („Без мигащи ефекти“, ultra-plan M17/S3): forest chunks
 * and bushes stop casting. At 300 km/h their wind-blown, cut-out shadows
 * flash 2–40 Hz over the gloves, the nose and the near road, which the
 * cockpit guard cannot reach. castShadow only, so nothing recompiles (the
 * shadow-light count is unchanged); switching back restores the build-time
 * value, so phones stay without. The near chunks also stop drawing their
 * guard band (FOLIAGE_GUARD: its trees are listed last, so `count` drops
 * them), on every tier. Works on any root holding the forest, such as
 * Game's trackGroup.
 *
 * @param {THREE.Object3D} root
 * @param {boolean} flickerSafe
 * @returns {number} How many foliage casters were switched
 */
export function setFlickerSafeFoliage(root, flickerSafe) {
    let count = 0;
    root.traverse((object) => {
        if (object.userData.flickerShadowCaster === true) {
            object.castShadow = flickerSafe !== true;
            count++;
        }
        const guard = object.userData.flickerGuard;
        if (guard) {
            guard.flickerSafe = flickerSafe === true;
            applyFoliageGuard(object);
        }
    });
    return count;
}

/**
 * The rescue tier's level of the foliage guard (LD-A3 step 3, the R-only
 * fallback): on R a circuit's near chunks draw no tree inside its `rescue`
 * level (FOLIAGE_GUARD.circuits), so on the desktop tiers R hides the band
 * trees inside it: the whole band where the band ends at that level (Red
 * Bull Ring, Suzuka), its nearer part where the band reaches farther (Spa);
 * a phone default already lies at or beyond it, and there R draws what the
 * phone draws. With the toggle on, R draws the toggle's level.
 * buildVegetation sets it for a build on R; Game calls this when the render
 * tier changes mid-session, so a drop to R gets it too and leaving R draws
 * the band again. Instance counts only: R compiles nothing new and its
 * shader text stays as it is.
 *
 * @param {THREE.Object3D} root
 * @param {boolean} rescue
 * @returns {number} How many near chunks changed what they draw
 */
export function setRescueFoliage(root, rescue) {
    let changed = 0;
    root.traverse((object) => {
        const guard = object.userData.flickerGuard;
        if (guard) {
            const before = object.count;
            guard.rescue = rescue === true;
            applyFoliageGuard(object);
            changed += object.count !== before ? 1 : 0;
        }
    });
    return changed;
}

/**
 * A guarded near chunk draws every tree it built, the first `safe` under the toggle (its band hidden), and on
 * tier R the first `rescueSafe` (the band trees inside R's own level hidden).
 *
 * @param {THREE.InstancedMesh} mesh
 */
function applyFoliageGuard(mesh) {
    const guard = mesh.userData.flickerGuard;
    const count = guard.flickerSafe ? guard.safe : guard.rescue ? guard.rescueSafe : guard.full;
    if (mesh.userData.shade) {
        mesh.userData.shade.count = count;
    } else {
        mesh.count = count;
    }
}

/**
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{heightAt: (x: number, z: number) => number, drawnHeightAt?: (x: number, z: number) => number}} sampler  terrain.js
 * @param {VegetationOptions} [options]
 * @returns {Vegetation}
 */
export function buildVegetation(track, circuit, sampler, options = {}) {
    const look = resolveLook(circuit, options);
    const profile = vegetationProfile(options.lowPower === true, options.quality);
    const { heightAt, drawnHeightAt = heightAt } = sampler;
    const surfaceTier = surfaceTierFor({ lowPower: options.lowPower === true, quality: options.quality ?? null });
    const rescue = surfaceTier === 'R';

    const { grandstands = [], buildings = [] } = track.landmarks ?? {};

    const ctx = {
        track,
        circuit,
        look,
        profile,
        /** FOLIAGE_GUARD's levels on this circuit and tier (foliageGuardFor), or null */
        guard: foliageGuardFor(track, options.lowPower === true),
        lowPower: options.lowPower === true,
        /** Tier P, never phone R: the far billboards and the verge tufts link one program (W5.1 M1) */
        phone: surfaceTier === 'P',
        /** The cards' picture is cut per instance: one program whether the photographs came or not (treeAtlasPatch) */
        cut: Boolean(options.nature),
        heightAt,
        drawnHeightAt,
        rescue,
        index: createCentrelineIndex(track),
        // track.js pitLaneLayout stops three rows short of either end of the start straight.
        startStraight: { back: 3 - (track.pitLane?.from ?? 3), forward: (track.pitLane?.to ?? -3) + 3 },
        rings: boundedRings([...grandstands, ...buildings]),
        stands: boundedRings([...grandstands, ...(options.stands ?? [])]),
        rows: boundedRings(treelessRows(track, [...(options.landmarks?.scenery ?? []), ...laneRows(track, options.landmarks)])),
        /** Seeds of the fill's points that an outline set free, and that one took, since the lab read the forest */
        fill: (options.landmarks?.fill ?? [[], []]).map((seeds) => new Set(seeds)),
        /** Planted points that stand in the list's old places, as runs [first, last] of their indexes */
        planted: options.landmarks?.planted ?? [],
        uniforms: {
            uWindTime: { value: 0 },
            uWindDir: { value: look.windDir },
        },
        maxAniso: options.maxAniso ?? 4,
        disposables: [],
        depthMaterials: new Map(),
        /** forestMaterials(ctx), made on first use */
        forest: null,
        /** terrain.js night curve (null by day): vegetation darkens with the ground away from the floodlit road */
        night: nightGroundCurve(circuit, options),
    };

    const group = new THREE.Group();
    group.name = 'vegetation';

    const trees = options.trees ?? track.landmarks?.trees ?? [];
    // A quarter of a phone's track build, and plain numbers: the next build on this circuit reads them again.
    const places = () => collectPlacements(ctx, trees);
    const { near, far } = options.kept ? options.kept('trees', places) : places();

    const stats = { near: near.length, far: far.length, tufts: 0, bushes: 0, chunks: 0 };

    // Runs once: now, or when the light nature's picture has come or has not. It yields where a phone may take a breath.
    const plant = function* (files) {
        const light = files ? { files, line: options.nature.line } : null;
        for (const mesh of light ? buildLightWood(ctx, near, far, light) : buildNearForest(ctx, near)) {
            if (mesh) {
                group.add(mesh);
                stats.chunks++;
            }
            if (light) {
                yield;
            }
        }
        if (light && !ctx.lowPower) {
            // A desktop's road keeps the shade it had: the drawn crowns cast it and stay out of the picture.
            for (const mesh of buildNearForest(ctx, near)) {
                group.add(shadeOnly(mesh));
            }
        }
        if (rescue) {
            // Built on R: the rescue level of the guard from the first frame (LD-A3 step 3).
            setRescueFoliage(group, true);
        }

        const billboards = light ? null : buildBillboards(ctx, far);
        if (billboards) {
            group.add(billboards);
        }

        // Градска писта: банкетът е мантинела и тротоар, туфи няма къде да растат.
        if (!circuit.streetWalls) {
            // Rescue keeps its programs: where no near forest compiled the canopy
            // material, it builds no bushes rather than link that material for them.
            // A guarded circuit had its forest there, so a phone default that leaves
            // no near tree keeps the bushes and the program.
            const verge = buildVergeDetail(ctx, !rescue || ctx.forest !== null || ctx.guard?.whole !== undefined, light);
            if (verge.tufts) {
                group.add(verge.tufts);
                stats.tufts = verge.tufts.count;
            }
            if (verge.bushes) {
                group.add(verge.bushes);
                stats.bushes = verge.bushes.count;
            }
        }
    };
    const landing = options.nature?.settled ?? null;
    if (!landing) {
        Array.from(plant(options.nature?.files ?? null));
    }

    const birds = (options.birds ?? !look.night) ? buildBirdFlock(ctx) : null;
    if (birds) {
        group.add(birds.mesh);
    }

    let ownTime = 0;
    let disposed = false;

    return {
        group,
        uniforms: ctx.uniforms,
        stats,
        /** Where the trees stand, after every rule above (realNature.js stands others there). Read only. */
        places: { near, far, free: freeTest(ctx) },
        landed: landing && landing.then(async (files) => {
            const steps = plant(files);
            while (!disposed && !steps.next().done) {
                await options.nature.rest?.();
            }
            if (birds && !disposed) {
                // Behind the wood, as where nothing waited: the scene does not depend on the network.
                group.add(birds.mesh);
            }
        }),
        update(dt, camera, windTime) {
            if (disposed) {
                return;
            }
            // Общ часовник на вятъра (атмосферата го подава, за да съвпада със
            // знамената); без него броим сами.
            if (typeof windTime === 'number') {
                ctx.uniforms.uWindTime.value = windTime;
            } else {
                ownTime += dt;
                ctx.uniforms.uWindTime.value = ownTime;
            }
            if (birds && camera) {
                birds.update(dt, camera, ctx.uniforms.uWindTime.value);
            }
        },
        setFlickerSafe(flickerSafe) {
            return setFlickerSafeFoliage(group, flickerSafe);
        },
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            group.traverse((object) => {
                if (object.isInstancedMesh) {
                    object.dispose();
                }
            });
            for (const resource of new Set(ctx.disposables)) {
                resource.dispose();
            }
            for (const material of ctx.depthMaterials.values()) {
                material.dispose();
            }
            ctx.disposables.length = 0;
            ctx.depthMaterials.clear();
            group.clear();
        },
    };
}

// ── Look ─────────────────────────────────────────────────────────────────

/**
 * circuit.look (circuits.js fills in every field) and the circuit's own tree fields.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {VegetationOptions} options
 */
function resolveLook(circuit, options) {
    const look = options.look ?? circuit.look;

    return {
        kind: circuit.trees,
        treeScale: look.treeScale,
        treeDensity: look.treeDensity,
        terrainKind: look.terrain.kind,
        night: circuit.atmosphere?.night === true,
        foliage: circuit.drawnFoliage ?? circuit.foliage,
        grassTint: circuit.grassTint ?? 0xffffff,
        windDir: new THREE.Vector2(look.wind.x, look.wind.z).normalize(),
    };
}

// ── Пространствен индекс на осевата линия ────────────────────────────────

/**
 * Решетка от клетки по 32 m върху осевата линия. Точна най-близка точка до
 * зададено разстояние: пръстени от клетки навън, спираме, щом долната граница
 * на пръстена надхвърли най-доброто. Старият clearOfTrack сканираше всяка
 * втора точка за всяко разположение (Спа: милиони итерации); тук са десетки.
 *
 * @param {import('./track.js').Track} track
 */
function createCentrelineIndex(track) {
    const { xs, zs, count } = track;
    const cell = 32;

    const { minX, maxX, minZ, maxZ } = boundsOf(xs, zs);
    const cols = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
    const rows = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
    const cellOf = (i) => {
        const cx = Math.min(cols - 1, Math.floor((xs[i] - minX) / cell));
        const cz = Math.min(rows - 1, Math.floor((zs[i] - minZ) / cell));
        return cz * cols + cx;
    };

    // CSR: start[c]..start[c+1] са индексите на точките в клетка c.
    const start = new Int32Array(cols * rows + 1);
    for (let i = 0; i < count; i++) {
        start[cellOf(i) + 1]++;
    }
    for (let c = 0; c < cols * rows; c++) {
        start[c + 1] += start[c];
    }
    const fill = start.slice(0, cols * rows);
    const items = new Int32Array(count);
    for (let i = 0; i < count; i++) {
        items[fill[cellOf(i)]++] = i;
    }

    const result = { index: -1, dist: Infinity };

    /**
     * @param {number} x
     * @param {number} z
     * @param {number} maxDist  Отвъд него връща index -1 (dist Infinity)
     * @returns {{index: number, dist: number}} Споделен обект — четете веднага
     */
    const nearest = (x, z, maxDist) => {
        const cx = Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / cell)));
        const cz = Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / cell)));
        const maxRings = Math.ceil(maxDist / cell) + 1;
        let best = -1;
        let bestSq = maxDist * maxDist;

        const scanCell = (col, row) => {
            if (col < 0 || row < 0 || col >= cols || row >= rows) {
                return;
            }
            const c = row * cols + col;
            for (let k = start[c]; k < start[c + 1]; k++) {
                const i = items[k];
                const dx = x - xs[i];
                const dz = z - zs[i];
                const d = dx * dx + dz * dz;
                if (d < bestSq) {
                    bestSq = d;
                    best = i;
                }
            }
        };

        for (let r = 0; r <= maxRings; r++) {
            // Точка от пръстен r е поне (r-1) клетки от клетката на заявката.
            const ringMin = (r - 1) * cell;
            if (r > 0 && ringMin * ringMin > bestSq) {
                break;
            }
            if (r === 0) {
                scanCell(cx, cz);
                continue;
            }
            for (let dx = -r; dx <= r; dx++) {
                scanCell(cx + dx, cz - r);
                scanCell(cx + dx, cz + r);
            }
            for (let dz = -r + 1; dz <= r - 1; dz++) {
                scanCell(cx - r, cz + dz);
                scanCell(cx + r, cz + dz);
            }
        }

        result.index = best;
        result.dist = best < 0 ? Infinity : Math.sqrt(bestSq);

        return result;
    };

    return { nearest, minX, maxX, minZ, maxZ };
}

// ── Разположения ─────────────────────────────────────────────────────────

/**
 * @typedef {object} Placement
 * @property {number} x
 * @property {number} z
 * @property {number} s     Мащаб от OSM (площ на короната) × jitter
 * @property {number} seed  Детерминиран seed за цвят/yaw
 * @property {'deciduous'|'conifer'|'shrub'} kind
 * @property {number} row   Най-близък индекс на осевата линия (-1 за запълването)
 * @property {number} dist  Разстояние до осевата линия
 * @property {boolean} [qualityClone] Ultra клонинг в същия kind/track chunk
 * @property {boolean} [guard] Kept in the foliage guard band; the flicker-safe level hides it
 * @property {boolean} [rescue] A band tree inside tier R's own level; R hides it too
 */

/**
 * OSM дървета + клонинги по плътност + (при гъста гора) запълване до фона,
 * разделени на близки (3D) и далечни (билборд). При препълване на близкия
 * таван най-далечните минават към билбордите — прагът просто се смъква;
 * далечните се разреждат равномерно (не се режат по ред на обхождане —
 * иначе едната страна на пистата остава гола).
 *
 * @param {object} ctx
 * @param {Array<Array<number>>} trees
 * @returns {{near: Placement[], far: Placement[]}}
 */
function collectPlacements(ctx, trees) {
    const { guard, rescue, track } = ctx;
    // The planted trees are picked by themselves: they cost the forest no cap, and one more of them moves none of its trees
    // on the tiers that thin it. They stand behind the list or in places of it.
    const { treesPlantedFrom = trees.length } = ctx.circuit;
    const isPlanted = (i) => i >= treesPlantedFrom || ctx.planted.some(([first, last]) => i >= first && i <= last);
    const { near, far, pool } = selectPlacements(ctx, trees, (i) => !isPlanted(i), 'forest');
    const kept = guard ? guardNearBand(ctx, near) : near;
    const cards = [...far];
    if (!rescue) {
        if (guard?.whole?.refill && ctx.lowPower) {
            // The near forest that the cap left over, nearest first: capPlacements sorted it so.
            const drawn = new Set(far);
            cards.push(...pool.filter((p) => p.dist >= PLANTED_FROM && p.dist < LOD_DISTANCE && !drawn.has(p)).slice(0, near.length - kept.length));
        }
        const own = selectPlacements(ctx, trees, isPlanted, PARK_FILL.includes(track.slug) ? 'park' : '');
        kept.push(...own.near);
        cards.push(...own.far);
    } else if (kept.length === 0 && trees.some((_, i) => isPlanted(i))) {
        // Old points that no tier drew as trees before the planted ones came: R would link the cards' program for them.
        cards.length = 0;
    }
    const free = (p) => mayStand(ctx, p.x, p.z);

    return { near: kept.filter(free), far: cards.filter(free) };
}

/**
 * The near and far sets before the foliage guard (collectPlacements).
 *
 * @param {object} ctx
 * @param {Array<Array<number>>} trees
 * @param {(i: number) => boolean} takes  Which points of the list
 * @param {'forest'|'park'|''} fill         What is filled in beside them: a dense forest's own fill, or PARK_FILL's
 * @returns {{near: Placement[], far: Placement[], pool?: Placement[]}} `pool`: all that `far` was thinned from (phones)
 */
function selectPlacements(ctx, trees, takes, fill) {
    const { track, look, profile, index } = ctx;
    const park = fill === 'park';
    const clearance = track.width / 2 + TREE_CLEARANCE_EXTRA;
    /** @type {Placement[]} */
    const candidates = [];

    // The foliage guard's setback (FOLIAGE_GUARD) applies before the caps on its whole circuits, so they fill
    // from beyond it. Shrubs stay: their crowns never reach the top corners. Elsewhere nothing is left out here.
    const setback = ctx.guard?.whole ? clearance + FOLIAGE_GUARD.setback : -Infinity;
    const push = (x, z, s, seed, row, dist) => {
        const kind = kindFor(look.kind, seed);
        if (dist >= setback || kind === 'shrub') {
            candidates.push({ x, z, s, seed, kind, row, dist });
        }
    };
    const consider = (x, z, s, seed) => {
        const hit = index.nearest(x, z, LOD_DISTANCE + 1);
        if (hit.dist < clearance) {
            return;
        }
        push(x, z, s, seed, hit.index, hit.dist);
    };

    for (let i = 0; i < trees.length; i++) {
        if (!takes(i)) {
            continue;
        }
        const [x, z, s] = trees[i];
        consider(x, z, s, i);

        // Сгъстяване: OSM дава по едно дърво на площ, а Монца и Спа са тунели
        // от зеленина — всяко дърво получава клонинги, разхвърляни около него.
        const extra = Math.floor(look.treeDensity - 1 + hashNoise(i * 13.7));
        for (let e = 0; e < extra; e++) {
            const angle = hashNoise(i * 17.3 + e * 7.1) * Math.PI * 2;
            const radius = 5 + hashNoise(i * 23.9 + e * 3.3) * 13;
            consider(
                x + Math.cos(angle) * radius,
                z + Math.sin(angle) * radius,
                s * (0.8 + hashNoise(i + e * 41.7) * 0.5),
                i * 31 + e + 1009
            );
        }
    }

    if (park || (fill && candidates.length > 0 && look.treeDensity >= FOREST_FILL_MIN_DENSITY && look.kind !== 'shrub')) {
        // Грубият растер отсява евтино (едно четене) преди точното търсене;
        // далечната лента го ползва и като окончателна стойност — билбордите
        // не ползват реда, а ±8 m грешка на 150-650 m не се вижда.
        const raster = distanceRaster(track, FOREST_FILL_FAR.to + FOREST_FILL_FAR.spacing);
        const nearFrom = park ? PLANTED_FROM : clearance + FOREST_FILL_NEAR.from;
        forestFill(ctx, FOREST_FILL_NEAR, raster, (x, z, s, seed) => {
            const hit = index.nearest(x, z, LOD_DISTANCE + 1);
            if (hit.index >= 0 && hit.dist >= nearFrom) {
                push(x, z, s, seed, hit.index, park && ctx.lowPower ? LOD_DISTANCE : hit.dist);
            }
        });
        forestFill(ctx, park ? PARK_FILL_FAR : FOREST_FILL_FAR, raster, (x, z, s, seed, dist) => push(x, z, s, seed, -1, dist));
    }

    // Първо отделяме естествения набор. Auto/High минава през старите тавани
    // без допълнително разреждане, което пази досегашната геометрия точно.
    const naturalNear = [];
    const naturalFar = [];
    for (const p of candidates) {
        if (p.dist < LOD_DISTANCE) {
            naturalNear.push(p);
        } else if (p.kind !== 'shrub') {
            naturalFar.push(p);
        }
    }

    if (profile.name === 'lowPower') {
        return capPlacements(naturalNear, naturalFar, profile);
    }

    const baseline = capPlacements(naturalNear, naturalFar, VEGETATION_PROFILES.high);
    if (profile.name === 'high') {
        return { near: baseline.near, far: baseline.far };
    }

    if (profile.name === 'ultra') {
        // +23% 3D дървета чрез детерминирани клонинги в същите kind/row
        // buckets. buildNearForest брои оригиналите при chunk merge, така че
        // повишението не създава допълнителни draw calls.
        const nearTarget = Math.min(profile.near, baseline.near.length + Math.floor(baseline.near.length * 0.23));
        const near = densifyNear(ctx, baseline.near, nearTarget);

        // Ultra може да запази и повече от вече съществуващия billboard pool;
        // това остава същият един InstancedMesh draw call.
        const baseSet = new Set(baseline.near);
        const farPool = [...naturalFar];
        for (const p of naturalNear) {
            if (!baseSet.has(p) && p.kind !== 'shrub') {
                farPool.push(p);
            }
        }
        const far = decimate(farPool, Math.max(0, profile.total - near.length));

        return { near, far };
    }

    // Low/Medium са процент от реално построявания досега High набор, затова
    // намаляват и на редки писти, където само по-нисък абсолютен cap не помага.
    const totalTarget = Math.min(profile.total, Math.floor((baseline.near.length + baseline.far.length) * profile.retain));
    const nearTarget = Math.min(profile.near, totalTarget, Math.floor(baseline.near.length * profile.retain));
    const near = decimate(baseline.near, nearTarget);
    const farTarget = Math.min(baseline.far.length, Math.max(0, totalTarget - near.length));
    const far = decimate(baseline.far, farTarget);

    return { near: withHighNear(ctx, profile, baseline.near, near), far };
}

/**
 * The profile's near set with High's trees inside its `highNear` spans on this
 * circuit (VEGETATION_PROFILES). Filtered from High's list, so the profile's own
 * trees keep their order and a chunk wholly outside the spans builds as before;
 * the far set was decimated from the profile's own near count, so it stays.
 *
 * @param {object} ctx
 * @param {object} profile
 * @param {Placement[]} high  High's near set (the baseline)
 * @param {Placement[]} own   The profile's near set, a subsequence of `high` (decimate keeps the order)
 * @returns {Placement[]}
 */
function withHighNear(ctx, profile, high, own) {
    const spans = profile.highNear?.[ctx.track.slug];
    if (!spans) {
        return own;
    }
    const kept = new Set(own);
    const inSpan = (p) => p.row >= 0 && spans.some((span) => p.row * ctx.track.spacing >= span.from && p.row * ctx.track.spacing <= span.to);

    return high.filter((p) => kept.has(p) || inSpan(p));
}

/**
 * The foliage guard (FOLIAGE_GUARD) on the final near set: a tree inside its
 * span's default level is dropped (an Ultra clone inside the setback, a phone
 * tree inside the phone default, a segment's tree), and the band beyond it is
 * marked `guard` for the flicker-safe level, its trees inside tier R's level
 * also `rescue`. Shrubs (the desert circuits' near "forest") are exempt.
 *
 * @param {object} ctx
 * @param {Placement[]} near
 * @returns {Placement[]}
 */
function guardNearBand(ctx, near) {
    const { guard, index, track } = ctx;
    const clearance = track.width / 2 + TREE_CLEARANCE_EXTRA;
    const kept = [];
    for (const p of near) {
        // Measured again: an Ultra clone carries its source's distance plus its offset, not its own.
        const hit = p.kind === 'shrub' ? null : index.nearest(p.x, p.z, clearance + guard.reach);
        const along = hit?.index * track.spacing;
        const span = hit?.index >= 0 ? guard.spans.find((s) => along >= s.from && along <= s.to) : undefined;
        if (span) {
            const [level, band] = span[guard.tier];
            if (hit.dist < clearance + level) {
                continue;
            }
            p.guard = hit.dist < clearance + band;
            // Tier R's own level: it hides the band trees inside it. A segment's R inherits its levels and hides none.
            p.rescue = p.guard && hit.dist < clearance + (guard.whole?.rescue ?? 0);
        }
        kept.push(p);
    }

    return kept;
}

/**
 * Старото правило за таваните: при near overflow най-далечните стават
 * billboard кандидати, а после целият далечен набор се разрежда равномерно.
 *
 * @param {Placement[]} naturalNear
 * @param {Placement[]} naturalFar
 * @param {{near: number, total: number}} caps
 * @returns {{near: Placement[], far: Placement[], pool: Placement[]}}
 */
function capPlacements(naturalNear, naturalFar, caps) {
    const near = [...naturalNear];
    const pool = [...naturalFar];
    if (near.length > caps.near) {
        near.sort((a, b) => a.dist - b.dist);
        for (const p of near.splice(caps.near)) {
            if (p.kind !== 'shrub') {
                pool.push(p);
            }
        }
    }

    return { near, far: decimate(pool, Math.max(0, caps.total - near.length)), pool };
}

/**
 * Добавя Ultra детайла навън от трасето и по тангентата. Клонингът запазва
 * row/kind на източника: влиза в същия InstancedMesh chunk и не добавя draw call.
 *
 * @param {object} ctx
 * @param {Placement[]} base
 * @param {number} target
 * @returns {Placement[]}
 */
function densifyNear(ctx, base, target) {
    if (base.length === 0 || target <= base.length) {
        return base;
    }
    const { track } = ctx;
    const out = [...base];
    const extras = target - base.length;

    for (let e = 0; e < extras; e++) {
        // Стъпката разпределя клонингите по цялата писта, вместо да сгъстява
        // началото на масива. При 23% всеки източник се ползва най-много веднъж.
        const source = base[Math.floor((e + 0.5) * base.length / extras) % base.length];
        const row = Math.max(0, source.row);
        const seed = 900001 + source.seed * 37 + e * 101;
        const along = (hashNoise(seed * 1.31) - 0.5) * 8;
        const outward = 1.5 + hashNoise(seed * 1.73) * 2.5;
        const side = sideOf(track, source);

        out.push({
            x: source.x + track.tx[row] * along + track.nx[row] * outward * side,
            z: source.z + track.tz[row] * along + track.nz[row] * outward * side,
            s: source.s * (0.9 + hashNoise(seed * 2.17) * 0.2),
            seed,
            kind: source.kind,
            row: source.row,
            dist: source.dist + outward,
            qualityClone: true,
        });
    }

    return out;
}

/**
 * Which side of the road a near tree stands on: 1 right, -1 left.
 *
 * @param {import('./track.js').Track} track
 * @param {Placement} p
 * @returns {1|-1}
 */
function sideOf({ xs, zs, nx, nz }, { x, z, row }) {
    const i = Math.max(0, row);

    return (x - xs[i]) * nx[i] + (z - zs[i]) * nz[i] >= 0 ? 1 : -1;
}

/**
 * Запълване на гората в лента около оста: трептяща решетка, маска от шум
 * (поляни остават), без ориентирите и без стартовата права (пит комплекс,
 * трибуни, решетка — там decor строи своето). Проверките са по цена:
 * растер → шум → старт/ориентири → accept (точното търсене е в него).
 *
 * @param {object} ctx
 * @param {{from: number, to: number, spacing: number, threshold: number}} band
 * @param {{at: (x: number, z: number) => number}} raster
 * @param {(x: number, z: number, s: number, seed: number, dist: number) => void} accept
 */
function forestFill(ctx, band, raster, accept) {
    const { index, track, startStraight, rings, fill: [freed, taken] } = ctx;
    const reach = band.to + band.spacing;
    const x0 = index.minX - reach;
    const x1 = index.maxX + reach;
    const z0 = index.minZ - reach;
    const z1 = index.maxZ + reach;
    // Растерът греши до ~8 %: пускаме малко по-широко, точното е в accept.
    const rasterFrom = band.from * 0.9;
    const rasterTo = band.to * 1.08;
    // Стартовата права е затворена за запълване до FOREST_FILL_START_CLEAR m.
    const startFrom = track.count - startStraight.back;
    const startTo = startStraight.forward;
    const nearStart = (x, z) => {
        const hit = index.nearest(x, z, FOREST_FILL_START_CLEAR);
        return hit.index >= 0 && (hit.index <= startTo || hit.index >= startFrom);
    };
    let n = 0;

    for (let z = z0; z <= z1; z += band.spacing) {
        for (let x = x0; x <= x1; x += band.spacing, n++) {
            const seed = 50000 + Math.round(band.spacing) * 100000 + n;
            const px = x + (hashNoise(seed * 1.7) - 0.5) * band.spacing * 0.8;
            const pz = z + (hashNoise(seed * 2.3) - 0.5) * band.spacing * 0.8;
            const dist = raster.at(px, pz);
            if (dist < rasterFrom || dist > rasterTo) {
                continue;
            }
            if (fbm2((px + 3000) / 180, (pz - 3000) / 180) < band.threshold) {
                continue;
            }
            // `decimate` counts: one point more or less here moves every card after it. So the pick sees the points it
            // had when the forest was read; `mayStand` then takes out the trees that a new outline covers.
            if ((dist < FOREST_FILL_START_CLEAR * 1.1 && nearStart(px, pz)) || freed.has(seed) || (insideAnyRing(rings, px, pz) && !taken.has(seed))) {
                continue;
            }
            accept(px, pz, 0.85 + hashNoise(seed * 3.1) * 0.4, seed, Math.min(band.to, Math.max(band.from, dist)));
        }
    }
}

/**
 * Груб растер на разстоянието до осевата линия (клетки по 16 m, chamfer
 * трансформация в два прохода, грешка ≤ ~8 %). За далечното запълване,
 * където точна стойност не трябва.
 *
 * @param {import('./track.js').Track} track
 * @param {number} margin Колко навън от bbox-а на трасето покрива
 * @returns {{at: (x: number, z: number) => number}}
 */
function distanceRaster(track, margin) {
    const { xs, zs, count } = track;
    const cell = 16;
    const { minX, maxX, minZ, maxZ } = boundsOf(xs, zs);
    const x0 = minX - margin;
    const z0 = minZ - margin;
    const cols = Math.ceil((maxX - minX + margin * 2) / cell) + 1;
    const rows = Math.ceil((maxZ - minZ + margin * 2) / cell) + 1;
    const dist = new Float32Array(cols * rows).fill(Infinity);

    for (let i = 0; i < count; i++) {
        const cx = Math.floor((xs[i] - x0) / cell);
        const cz = Math.floor((zs[i] - z0) / cell);
        dist[cz * cols + cx] = 0;
    }

    const DIAG = Math.SQRT2;
    const at = (cx, cz) => (cx < 0 || cz < 0 || cx >= cols || cz >= rows ? Infinity : dist[cz * cols + cx]);
    for (let cz = 0; cz < rows; cz++) {
        for (let cx = 0; cx < cols; cx++) {
            const k = cz * cols + cx;
            dist[k] = Math.min(
                dist[k],
                at(cx - 1, cz) + 1,
                at(cx, cz - 1) + 1,
                at(cx - 1, cz - 1) + DIAG,
                at(cx + 1, cz - 1) + DIAG
            );
        }
    }
    for (let cz = rows - 1; cz >= 0; cz--) {
        for (let cx = cols - 1; cx >= 0; cx--) {
            const k = cz * cols + cx;
            dist[k] = Math.min(
                dist[k],
                at(cx + 1, cz) + 1,
                at(cx, cz + 1) + 1,
                at(cx + 1, cz + 1) + DIAG,
                at(cx - 1, cz + 1) + DIAG
            );
        }
    }

    return {
        at(x, z) {
            return at(Math.floor((x - x0) / cell), Math.floor((z - z0) / cell)) * cell;
        },
    };
}

/**
 * Plan rings with their bounding boxes, for a cheap no.
 *
 * @param {Array<Array<Array<number>>>} rings
 * @returns {Array<{ring: Array<Array<number>>, minX: number, maxX: number, minZ: number, maxZ: number}>}
 */
function boundedRings(rings) {
    return rings.filter((ring) => ring.length >= 3).map((ring) => ({ ring, ...boundsOf(ring.map((p) => p[0]), ring.map((p) => p[1])) }));
}

/**
 * @param {ArrayLike<number>} xs
 * @param {ArrayLike<number>} zs
 */
function boundsOf(xs, zs) {
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/**
 * The ground of the service lane (nearGround.js) where a circuit has one: the strip its middle wanders in without the
 * `bare` stretches, and the `lane` rows, which put it elsewhere.
 *
 * @param {import('./track.js').Track} track
 * @param {{near?: {l?: Array<number>}, scenery?: Array<Array>}|null} [landmarks] near.l: the lane's paints
 * @returns {Array<Array>} rows for treelessRows
 */
function laneRows({ count, spacing }, landmarks) {
    if (!landmarks?.near?.l) {
        return [];
    }
    const { scenery = [] } = landmarks;
    const lap = count * spacing;
    const rows = scenery.filter(([kind]) => kind === 'lane').map(([, side, from, to, middle]) => ['road', side, from, to, middle - 1.5, middle + 1.5, 0]);
    for (const side of [-1, 1]) {
        let at = 0;
        for (const [, , from, to] of [...scenery.filter(([kind, on]) => kind === 'bare' && on === side).sort((a, b) => a[2] - b[2]), [, , lap, lap]]) {
            if (at < from) {
                rows.push(['road', side, at, from, 12, 18.5, 0]);
            }
            at = Math.max(at, to);
        }
    }

    return rows;
}

/**
 * The TREELESS_ROWS of the track file as plan rings, one for every ten lap rows: inside a bend the far edge of a long one
 * folds over the near one, and the fold would read as free ground.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<Array>} scenery  [kind, side, from, to, near, far, gap, tiers, seed, shape]: lap metres (over the start line where
 *           `from` is more than `to`) and metres from the road's edge, or a shore with z north
 * @returns {Array<Array<Array<number>>>}
 */
function treelessRows({ xs, zs, nx, nz, halfWidths, count, spacing }, scenery) {
    return scenery.filter(([kind]) => TREELESS_ROWS.test(kind)).flatMap(([kind, side, from, to, near, far, gap, , , shore]) => {
        if (shore) {
            return [shore.map(([x, z]) => [x, -z])];
        }
        // A road with a gap is 5 m wide on the near side of its strip. A metre more on either side.
        const back = kind === 'road' && gap > 0 ? near + 5 : far;
        const rings = [];
        const last = Math.ceil(to / spacing) + (from > to ? count : 0);
        for (let first = Math.floor(from / spacing); first < last; first += 10) {
            const ring = [];
            for (let row = first; row <= Math.min(first + 10, last); row++) {
                const i = row % count;
                const at = (edge) => [xs[i] + nx[i] * side * (halfWidths[i] + edge), zs[i] + nz[i] * side * (halfWidths[i] + edge)];
                ring.push(at(near - 1));
                ring.unshift(at(back + 1));
            }
            rings.push(ring);
        }

        return rings;
    });
}

/**
 * Whether a tree or a bush may stand there (STAND_ROOM, TREELESS_ROWS).
 *
 * @param {object} ctx
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
function mayStand(ctx, x, z) {
    return !insideAnyRing(ctx.rings, x, z) && !insideAnyRing(ctx.rows, x, z) && !insideAnyRing(ctx.stands, x, z, STAND_ROOM);
}

/**
 * mayStand for a hundred thousand questions (realNature.js). The service lane's outline has an edge every few metres
 * of the lap: here the edges lie in bands of z, and a point asks only those of its band. The same answers.
 *
 * @param {object} ctx
 * @returns {(x: number, z: number) => boolean}
 */
function freeTest(ctx) {
    const BAND = 8;
    let bands = null;
    const sort = () => {
        bands = new Map();
        [...ctx.rings, ...ctx.rows].forEach(({ ring }, id) => ring.forEach(([xi, zi], i) => {
            const [xj, zj] = ring[(i + ring.length - 1) % ring.length];
            for (let band = Math.floor(Math.min(zi, zj) / BAND); band <= Math.floor(Math.max(zi, zj) / BAND); band++) {
                const edges = bands.get(band);
                if (edges) {
                    edges.push({ id, xi, zi, xj, zj });
                } else {
                    bands.set(band, [{ id, xi, zi, xj, zj }]);
                }
            }
        }));
    };

    return (x, z) => {
        if (bands === null) {
            sort();
        }
        // Even-odd, ring by ring: a band lists the edges in the rings' order.
        let ring = -1;
        let inside = false;
        for (const { id, xi, zi, xj, zj } of bands.get(Math.floor(z / BAND)) ?? []) {
            if (id !== ring) {
                if (inside) {
                    return false;
                }
                ring = id;
            }
            if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
                inside = !inside;
            }
        }

        return !inside && !insideAnyRing(ctx.stands, x, z, STAND_ROOM);
    };
}

/**
 * Whether a plan point lies in one of the rings (even-odd), or nearer to one than `room`.
 *
 * @param {ReturnType<typeof boundedRings>} rings
 * @param {number} x
 * @param {number} z
 * @param {number} [room]
 * @returns {boolean}
 */
function insideAnyRing(rings, x, z, room = 0) {
    for (const entry of rings) {
        if (x < entry.minX - room || x > entry.maxX + room || z < entry.minZ - room || z > entry.maxZ + room) {
            continue;
        }
        const ring = entry.ring;
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, zi] = ring[i];
            const dx = ring[j][0] - xi;
            const dz = ring[j][1] - zi;
            if (room > 0) {
                const t = clamp01(((x - xi) * dx + (z - zi) * dz) / (dx * dx + dz * dz || 1));
                if ((xi + dx * t - x) ** 2 + (zi + dz * t - z) ** 2 < room * room) {
                    return true;
                }
            }
            if (zi > z !== ring[j][1] > z && x < (dx * (z - zi)) / dz + xi) {
                inside = !inside;
            }
        }
        if (inside) {
            return true;
        }
    }

    return false;
}

/**
 * @param {'deciduous'|'conifer'|'mixed'|'shrub'} kind
 * @param {number} seed
 * @returns {'deciduous'|'conifer'|'shrub'}
 */
function kindFor(kind, seed) {
    if (kind === 'mixed') {
        return hashNoise(seed * 7.91) > 0.45 ? 'deciduous' : 'conifer';
    }

    return kind;
}

// ── Близка гора (3D) ─────────────────────────────────────────────────────

/**
 * @param {object} ctx
 * @param {Placement[]} placements
 * @returns {THREE.InstancedMesh[]}
 */
function buildNearForest(ctx, placements) {
    if (placements.length === 0) {
        return [];
    }
    const { track, look, lowPower } = ctx;
    const rowsPerChunk = Math.max(1, Math.round(NEAR_CHUNK_METRES / track.spacing));

    // Парчета по вид и по участък от трасето; дребните се сливат с предишното.
    /** @type {Map<string, Map<number, Placement[]>>} */
    const byKind = new Map();
    for (const p of placements) {
        let chunks = byKind.get(p.kind);
        if (!chunks) {
            chunks = new Map();
            byKind.set(p.kind, chunks);
        }
        const id = Math.floor(p.row / rowsPerChunk);
        let list = chunks.get(id);
        if (!list) {
            list = [];
            chunks.set(id, list);
        }
        list.push(p);
    }

    const { material, depth } = forestMaterials(ctx);

    const meshes = [];
    const base = new THREE.Color(look.foliage);

    for (const [kind, chunks] of byKind) {
        const geometry = createTreeGeometry(kind, look.foliage, lowPower);
        ctx.disposables.push(geometry);

        const ordered = [...chunks.keys()].sort((a, b) => a - b);
        const merged = [];
        const originalCount = (list) => {
            let count = 0;
            for (const placement of list) {
                if (!placement.qualityClone) {
                    count++;
                }
            }
            return count;
        };
        for (const id of ordered) {
            const list = chunks.get(id);
            const previous = merged[merged.length - 1];
            // Ultra клонингите не променят решението за chunk merge: High и
            // Ultra имат еднакъв брой InstancedMesh draw calls.
            if (previous && (originalCount(list) < NEAR_CHUNK_MIN || originalCount(previous) < NEAR_CHUNK_MIN)) {
                previous.push(...list);
            } else {
                merged.push(list);
            }
        }

        for (const merge of merged) {
            const { ordered, guard } = guardOrder(merge);
            const mesh = instancedMesh(ctx, `forest-${kind}`, geometry, material, ordered, depth, (p, position, scale, tint) => {
                const s = p.s * look.treeScale;
                const land = ctx.heightAt(p.x, p.z);
                const drawn = ctx.drawnHeightAt(p.x, p.z);
                position.y = (land - drawn > HANG ? drawn : land) - 0.25;
                scale.set(s, s * (0.85 + hashNoise(p.seed * 3) * 0.4), s);
                jitterMultiplier(base, p.seed, tint);

                return hashNoise(p.seed) * Math.PI * 2;
            });
            if (guard) {
                mesh.userData.flickerGuard = guard;
            }
            meshes.push(mesh);
        }
    }

    return meshes;
}

/**
 * The near forest's material (canopy atlas, wind, rounded leaf normals) and
 * its shadow twin, made once per build: every near chunk and the verge bushes
 * draw with it, so they share one program (and one depth program).
 *
 * @param {object} ctx
 * @returns {{material: THREE.Material, depth: THREE.MeshDepthMaterial|null}}
 */
function forestMaterials(ctx) {
    if (ctx.forest) {
        return ctx.forest;
    }
    const { lowPower } = ctx;
    const canopy = createCanopyTexture(ctx.maxAniso);
    const material = litMaterial(lowPower, {
        map: canopy,
        vertexColors: true,
        roughness: 0.95,
        alphaTest: 0.4,
        side: THREE.DoubleSide,
    });
    material.alphaToCoverage = lowPower;
    windPatch(ctx, material, 'tree');
    patchCanopyNormals(material);
    ctx.disposables.push(material, canopy);

    // The shadow uses the same cutout and wind as the visible leaf clusters.
    // Keep one shared depth material, just as with the former solid crowns.
    const depth = lowPower ? null : depthMaterialFor(ctx, 'tree');
    if (depth) {
        depth.map = canopy;
        depth.alphaTest = material.alphaTest;
        depth.side = THREE.DoubleSide;
    }
    ctx.forest = { material, depth };

    return ctx.forest;
}

// ── Далечна гора (билборди) ──────────────────────────────────────────────

/**
 * Кръстосани квадрати с процедурен атлас (4 силуета × 2 вида); per-instance
 * избор на силует през атрибут aAtlas и кръпка на uv-то. Нормалата се
 * подменя във фрагмента с „нагоре + към камерата": иначе DoubleSide обръща
 * нормалата на задната плоскост и половината билборди са черни.
 *
 * @param {object} ctx
 * @param {Placement[]} placements
 * @returns {THREE.InstancedMesh|null}
 */
function buildBillboards(ctx, placements) {
    if (placements.length === 0) {
        return null;
    }
    const { look } = ctx;

    const atlas = makeTreeAtlas(look.foliage, ctx.maxAniso);
    const geometry = crossedQuads(1, 1);
    const cells = atlasCells(ctx, geometry, placements.length);
    ctx.disposables.push(geometry);
    const material = cardMaterial(ctx, atlas, 'billboard', [0.25, 0.5]);

    const base = new THREE.Color(look.foliage);
    const mesh = instancedMesh(ctx, 'forest-billboards', geometry, material, placements, null, (p, position, scale, tint, n) => {
        const land = ctx.heightAt(p.x, p.z);
        const drawn = ctx.drawnHeightAt(p.x, p.z);
        position.y = (land - drawn > CARD_HANG ? drawn : land) - 0.2;
        scale.setScalar(TREE_HEIGHT[p.kind] * p.s * look.treeScale * (0.85 + hashNoise(p.seed * 3) * 0.4));
        jitterMultiplier(base, p.seed, tint);
        cells(n, Math.floor(hashNoise(p.seed * 5.3) * 4) * 0.25, p.kind === 'conifer' ? 0.5 : 0, 0.25, 0.5);

        return hashNoise(p.seed) * Math.PI;
    });
    mesh.receiveShadow = false;

    return mesh;
}

/**
 * The material of cards that stand in the ground's light (far trees, verge tufts).
 *
 * @param {object} ctx
 * @param {THREE.Texture|null} map  null in Node
 * @param {keyof typeof WIND_PROFILES} profile
 * @param {number[]|null} cell      Size of a cell of the atlas (treeAtlasPatch); null: the card wears the whole map
 * @returns {THREE.Material}
 */
function cardMaterial(ctx, map, profile, cell) {
    const material = litMaterial(ctx.lowPower, {
        map,
        alphaTest: map ? 0.4 : 0,
        side: THREE.DoubleSide,
        roughness: 1,
    });
    // MSAA на телефона: alpha-to-coverage омекотява ръба на alphaTest.
    material.alphaToCoverage = ctx.lowPower;
    windPatch(ctx, material, profile, ctx.phone);
    if (cell) {
        treeAtlasPatch(ctx, material, ...cell);
    }
    upNormalPatch(ctx, material);
    ctx.disposables.push(material);
    if (map) {
        ctx.disposables.push(map);
    }

    return material;
}

/**
 * The attribute that says which part of the picture an instance wears, and its writer: (instance, left, foot, width,
 * rise). A phone's cards carry the whole rectangle, trimmed to each tree; elsewhere the size is the material's.
 *
 * @param {object} ctx
 * @param {THREE.BufferGeometry} geometry
 * @param {number} count
 * @returns {(n: number, ...rect: number[]) => void}
 */
function atlasCells(ctx, geometry, count) {
    const size = ctx.cut ? 4 : 2;
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
    geometry.setAttribute('aAtlas', attribute);

    return (n, ...rect) => attribute.set(rect.slice(0, size), n * size);
}

// ── The light nature's wood (lightNature.js) ─────────────────────────────

/** The wood closes between so many metres from the centreline (past every guard's level), with at most so many cards. */
const LIGHT_FILL = Object.freeze({ from: 98, to: 420, most: 2600 });

/**
 * Up to so many metres from the centreline a broadleaf's picture is at least `share` of its height wide, a conifer's
 * everywhere `conifer` of it (a wood of slim ones stood open where the drawn one was closed), stretched `most` times.
 */
const LIGHT_BROAD = Object.freeze({ within: 50, share: 0.84, conifer: 0.45, most: 1.8 });

/** Young growth for each tree there; a wood of conifers has more, its stems stand bare. */
const YOUNG = Object.freeze({ conifer: 0.8, other: 0.5 });

/** Trees whose picture is chosen in one task. */
const CHOSEN_AT_ONCE = 700;

/** Metres of the lap in one draw of the pictures. */
const LIGHT_CHUNK_METRES = 1800;

/**
 * The wood out of the pack's one picture, at the places of the drawn one: every
 * tree is two crossed pictures on the far cards' material. The one that a
 * driver sees stands across the road, the other along it, so most trees cover
 * the screen once.
 *
 * A phone's GPU draws what lies in front first only if it is told to: solid
 * things, then the plants by draw and, inside a draw, along the lap.
 *
 * @param {object} ctx
 * @param {Placement[]} near
 * @param {Placement[]} far
 * @param {{files: import('./lightNature.js').LightFiles, line: object}} light
 * @returns {Generator<THREE.InstancedMesh|null>}  A draw at a time; null: a breath between
 */
function* buildLightWood(ctx, near, far, { files, line }) {
    const { track, look } = ctx;
    const treeAt = lightTrees(line, files, ctx.circuit, ctx.lowPower);
    const trees = [];
    for (const p of [...near, ...far]) {
        if (trees.length % CHOSEN_AT_ONCE === CHOSEN_AT_ONCE - 1) {
            yield null;
        }
        const today = TREE_HEIGHT[p.kind] * p.s * look.treeScale * (0.85 + hashNoise(p.seed * 3) * 0.4);

        // The far fill comes without its row; here it says when the driver passes the tree, and how he sees it.
        const row = p.row < 0 ? ctx.index.nearest(p.x, p.z, 700).index : p.row;

        const tree = { ...p, ...treeAt(p, today), row: Math.max(0, row) };
        const [from, to, share] = line.short ?? [0, 0, 1];
        if (tree.row * track.spacing > from && tree.row * track.spacing < to) {
            tree.height *= share;
        }
        trees.push(tree);
    }
    yield null;
    trees.push(...closeWood(ctx, trees, line.fill ?? 0));
    yield null;

    if (trees.length === 0) {
        return;
    }

    const material = cardMaterial(ctx, files.map, 'billboard', [1, 1]);

    for (const chunk of lapChunks(track, trees, LIGHT_CHUNK_METRES)) {
        const { ordered, guard } = guardOrder(chunk);
        const geometry = crossedQuads(1, 1);
        const cells = atlasCells(ctx, geometry, ordered.length);
        ctx.disposables.push(geometry);
        const mesh = instancedMesh(ctx, 'forest-cards', geometry, material, ordered, null, (p, position, scale, tint, n) => {
            const { rect: [left, low, width, rise], size: [wide, high] } = p.card;
            const size = p.height / p.card.height;
            const land = ctx.heightAt(p.x, p.z);
            const drawn = ctx.drawnHeightAt(p.x, p.z);
            position.y = (land - drawn > HANG ? drawn : land) - 0.2;
            // Beside the road a crown is about as broad as the drawn one was (lightNature.js BROAD says why).
            const share = p.kind === 'conifer' ? LIGHT_BROAD.conifer : p.kind === 'deciduous' && p.dist < LIGHT_BROAD.within ? LIGHT_BROAD.share : 0;
            const broad = Math.min(LIGHT_BROAD.most, Math.max(1, (share * high) / wide));
            scale.set(wide * size * broad, high * size, wide * size * broad);
            tint.setRGB(...p.tint);
            const turned = hashNoise(p.seed * 7.3) < 0.5;
            cells(n, turned ? left + width : left, low, turned ? -width : width, rise);

            return Math.atan2(track.tx[p.row], track.tz[p.row]) + (hashNoise(p.seed) - 0.5) * 0.7;
        });
        mesh.renderOrder = 1;
        mesh.receiveShadow = false;
        if (guard) {
            mesh.userData.flickerGuard = guard;
        }

        yield mesh;
    }
}

/**
 * A chunk that is drawn into the shadow map alone.
 *
 * @param {THREE.InstancedMesh} mesh
 * @returns {THREE.InstancedMesh}
 */
function shadeOnly(mesh) {
    const shade = { count: mesh.count };
    mesh.userData.shade = shade;
    mesh.count = 0;
    mesh.onBeforeShadow = () => {
        mesh.count = shade.count;
    };
    mesh.onAfterShadow = () => {
        mesh.count = 0;
    };

    return mesh;
}

/**
 * What closes the wood behind its first rows, where the far cards stood alone and the sky showed under their crowns: young
 * growth between the trunks, and on the forest circuits another tree. Two thirds of a phone's leaf layers are free for it,
 * and a card so far away covers little.
 *
 * @param {object} ctx
 * @param {Array<Placement & {card: object, height: number, tint: number[]}>} trees
 * @param {number} grown  Grown trees more for each of them, 0 to 1
 * @returns {typeof trees}
 */
function closeWood(ctx, trees, grown) {
    const more = [];
    for (const tree of trees) {
        if (tree.dist < LIGHT_FILL.from || tree.dist > LIGHT_FILL.to || tree.kind === 'shrub') {
            continue;
        }
        for (let n = 0; n < 2; n++) {
            const seed = 700001 + tree.seed * 13 + n * 7;
            const angle = hashNoise(seed * 1.7) * Math.PI * 2;
            const away = 4 + hashNoise(seed * 2.3) * 6;
            const x = tree.x + Math.cos(angle) * away;
            const z = tree.z + Math.sin(angle) * away;
            if (hashNoise(seed * 3.1) >= (n === 1 ? grown : YOUNG[tree.kind] ?? YOUNG.other) || !mayStand(ctx, x, z)) {
                continue;
            }
            const size = n === 1 ? 0.8 + hashNoise(seed * 4.3) * 0.25 : 0.28 + hashNoise(seed * 4.3) * 0.17;
            more.push({ ...tree, x, z, seed, height: tree.height * size, tint: tree.tint.map((v) => v * (0.85 + hashNoise(seed * 5.9) * 0.2)) });
        }
    }

    return decimate(more, LIGHT_FILL.most);
}

/**
 * Trees in stretches of the lap, each in driving order; a stretch of a few joins the one before it.
 *
 * @template {{row: number}} T
 * @param {import('./track.js').Track} track
 * @param {T[]} list
 * @param {number} metres
 * @returns {T[][]}
 */
function lapChunks(track, list, metres) {
    const chunks = [];
    const rows = Math.max(1, Math.round(metres / track.spacing));
    let id = NaN;
    for (const item of [...list].sort((a, b) => a.row - b.row)) {
        const own = Math.floor(item.row / rows);
        if (chunks.length === 0 || (own !== id && chunks[chunks.length - 1].length >= NEAR_CHUNK_MIN)) {
            chunks.push([]);
        }
        id = own;
        chunks[chunks.length - 1].push(item);
    }
    if (chunks.length > 1 && chunks[chunks.length - 1].length < NEAR_CHUNK_MIN) {
        const few = chunks.pop();
        chunks[chunks.length - 1].push(...few);
    }

    return chunks;
}

/**
 * Guard-band trees last, those inside tier R's own level last of all: the flicker-safe level draws only the first
 * `safe` instances, tier R the first `rescueSafe` (applyFoliageGuard).
 *
 * @param {Placement[]} trees
 * @returns {{ordered: Placement[], guard: object|null}}
 */
function guardOrder(trees) {
    const ordered = [
        ...trees.filter((p) => p.guard !== true),
        ...trees.filter((p) => p.guard === true && p.rescue !== true),
        ...trees.filter((p) => p.rescue === true),
    ];
    const safe = trees.reduce((sum, p) => sum + (p.guard === true ? 0 : 1), 0);
    const rescueSafe = trees.reduce((sum, p) => sum + (p.rescue === true ? 0 : 1), 0);

    return { ordered, guard: safe < trees.length ? { full: trees.length, safe, rescueSafe, flickerSafe: false, rescue: false } : null };
}

/**
 * The far cards' atlas, 512×256: row 0 (below, v∈[0,0.5]) broadleaf, row 1
 * conifer, four cells of 128×128 a row, the trunk's foot on the lower edge. The
 * near tree itself (treeCanopy.js) seen from four sides, so that the change
 * from tree to card at LOD_DISTANCE does not show (step 7 W6 T3). Its leaf
 * sprays and the sides of its branches are flat quads: affine copies of a cell
 * of the canopy texture, and filled patches, painted from the back forward.
 * В Node (без document) връща null и билбордите са плътен цвят.
 *
 * @param {number} foliage
 * @param {number} maxAniso
 * @returns {THREE.CanvasTexture|null}
 */
function makeTreeAtlas(foliage, maxAniso) {
    if (typeof document === 'undefined') {
        return null;
    }
    const size = 128;
    const [atlas, leaves] = [size * 4, size * 2].map((width) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = width / 2;

        return canvas.getContext('2d');
    });
    // The leaves are greys of 190 to 250: tinted against 195, and with the shade below, the cards keep the brightness they had.
    const tint = [foliage >> 16, (foliage >> 8) & 255, foliage & 255, 195];
    const image = leaves.createImageData(size * 2, size);
    image.data.set(createCanopyTexture().image.data.map((v, i) => (v * tint[i % 4]) / 195));
    leaves.putImageData(image, 0, 0);

    atlas.fillStyle = `#${COLORS.trunk.toString(16)}`;
    ['deciduous', 'conifer'].forEach((kind, row) => {
        const geometry = createTreeGeometry(kind, foliage);
        const { position, aCanopy } = geometry.attributes;
        // A few pixels short of the cell: the topmost spray stands a little over TREE_HEIGHT.
        const unit = (size - 3) / TREE_HEIGHT[kind];
        for (let col = 0; col < 4; col++) {
            // Cards stand thinned: as slim as the near crowns they would let the sky through where the old ones did not.
            const broad = (kind === 'conifer' ? 2.3 : 1.1) + col * 0.1;
            // The trunk behind the leaves: a spray goes through it, half of it in front.
            const depth = (i) => (aCanopy.getX(i) - 1) * 99 + position.getZ(i) + position.getZ(i + 4);
            const quads = Array.from({ length: position.count / 6 }, (_, n) => n * 6).sort((a, b) => depth(a) - depth(b));
            quads.forEach((i) => {
                const leaf = aCanopy.getX(i) === 1;
                // Vertices 1, 4 and 0 of a quad: its lower left, lower right and upper left corner.
                const [[x, y], [rightX, rightY], [upX, upY]] = [1, 4, 0].map((k) => [(col + 0.5) * size + position.getX(i + k) * unit * (leaf ? broad : 1), (2 - row) * size - position.getY(i + k) * unit]);
                atlas.setTransform((rightX - x) / size, (rightY - y) / size, (upX - x) / 112, (upY - y) / 112, x, y);
                if (leaf) {
                    atlas.drawImage(leaves.canvas, row * size, 16, size, 112, 0, 0, size, 112);
                } else {
                    atlas.fillRect(0, 0, size, 112);
                }
            });
            geometry.rotateY(Math.PI / 4);
        }
        geometry.dispose();
    });
    // Lit from above, the foot of the crown and the trunk in its shade.
    const shade = atlas.createLinearGradient(0, 0, 0, size);
    shade.addColorStop(0, '#0000');
    shade.addColorStop(1, '#0006');
    atlas.globalCompositeOperation = 'source-atop';
    atlas.fillStyle = shade;
    for (const y of [0, size]) {
        atlas.setTransform(1, 0, 0, 1, 0, y);
        atlas.fillRect(0, 0, size * 4, size);
    }

    const texture = new THREE.CanvasTexture(atlas.canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = maxAniso;

    return texture;
}

/**
 * Две вертикални плоскости под 90°, основа в y=0, uv 0..1.
 *
 * @param {number} width
 * @param {number} height
 * @returns {THREE.BufferGeometry}
 */
function crossedQuads(width, height) {
    const a = new THREE.PlaneGeometry(width, height);
    a.translate(0, height / 2, 0);
    const b = a.clone();
    b.rotateY(Math.PI / 2);
    const merged = mergeGeometries([a, b], false);
    a.dispose();
    b.dispose();
    merged.computeBoundingSphere();

    return merged;
}

// ── Банкет: туфи и храсти ────────────────────────────────────────────────

/**
 * Туфи по 1 на 3 m от двете страни между half+1.5 и half+6, храсти на групи
 * (BUSH_CLUSTER) зад бариерата (BUSH_CLEARANCE). Пропускат се чакълените/асфалтовите
 * run-off зони (там трева няма) и пит комплексът. При пясък: без туфи, редки
 * сухи храсти.
 *
 * @param {object} ctx
 * @param {boolean} [withBushes]
 * @param {{files: import('./lightNature.js').LightFiles, line: object}|null} [light]
 * @returns {{tufts: THREE.InstancedMesh|null, bushes: THREE.InstancedMesh|null}}
 */
function buildVergeDetail(ctx, withBushes = true, light = null) {
    const { track, look, profile, lowPower } = ctx;
    const { xs, zs, tx, tz, nx, nz, count, spacing, halfWidths, wallLeft, wallRight } = track;
    const sand = look.terrainKind === 'sand';

    const blocked = blockedSides(ctx);

    /** @type {Array<{x: number, z: number, y: number, s: number, seed: number}>} */
    const tuftSpots = [];
    /** @type {Array<typeof tuftSpots>} */
    const bushGroups = [];

    const tuftsPerRow = spacing / 3;

    const place = (list, i, side, along, lateral, s, seed) => {
        const offset = side * lateral;
        const x = xs[i] + tx[i] * along + nx[i] * offset;
        const z = zs[i] + tz[i] * along + nz[i] * offset;
        let y = ribbonY(track, i, offset);
        if (list !== tuftSpots) {
            // Past the mown strip and its skirt: the land, as it is drawn.
            y = ctx.drawnHeightAt(x, z);
        } else if (lateral > RIBBON.width) {
            // Отвъд лентата стъпваме на по-ниското от лентата и терена.
            y = Math.min(y, ctx.heightAt(x, z));
        }
        list.push({ x, z, y, s, seed });
    };

    for (let i = 0; i < count; i++) {
        for (let side = -1; side <= 1; side += 2) {
            if (blocked[i] & (side > 0 ? 1 : 2)) {
                continue;
            }
            const half = halfWidths[i];
            const sideSeed = i * 2 + (side > 0 ? 1 : 0);

            if (!sand && (look.terrainKind !== 'mixed' || hashNoise(sideSeed * 0.91) < 0.5)) {
                const n = Math.floor(tuftsPerRow + hashNoise(sideSeed * 1.13));
                for (let k = 0; k < n; k++) {
                    const seed = sideSeed * 17 + k * 101;
                    place(
                        tuftSpots,
                        i,
                        side,
                        (hashNoise(seed * 1.7) - 0.5) * spacing,
                        half + 1.5 + hashNoise(seed * 2.9) * 4.5,
                        0.7 + hashNoise(seed * 3.7) * 0.6,
                        seed
                    );
                }
            }
        }
    }

    const [gap, more] = BUSH_CLUSTER[sand ? 'sand' : 'grass'];
    let seed = 7;
    for (let side = -1; side <= 1; side += 2) {
        for (let metres = hashNoise(seed * 1.7) * gap; metres < count * spacing; metres += gap + hashNoise(seed * 1.7) ** 2 * more) {
            const last = seed + 3 + Math.floor(hashNoise(seed * 4.3) * 5);
            const group = [];
            bushGroups.push(group);
            for (; seed < last; seed++, metres += 1.6 + hashNoise(seed * 1.3) * 1.6) {
                const row = Math.round(metres / spacing);
                const i = row % count;
                const wall = (side > 0 ? wallRight : wallLeft)?.[i] ?? 0;
                const lateral = Math.max(halfWidths[i] + BUSH_CLEARANCE.edge, wall + BUSH_CLEARANCE.wall) + hashNoise(seed * 2.1) * BUSH_CLEARANCE.spread;
                const along = metres - row * spacing;
                if (roomForBush(ctx, blocked, i, side, along, lateral)) {
                    place(group, i, side, along, lateral, 0.7 + hashNoise(seed * 3.3) * 0.7, seed);
                }
            }
        }
    }

    const tufts = profiledVergeSpots(tuftSpots, profile, 'tufts');
    const bushes = profiledVergeSpots(bushGroups, profile, 'bushes').flat();

    if (light) {
        return { tufts: buildLightVerge(ctx, tufts, withBushes ? bushes : [], light), bushes: null };
    }

    return {
        tufts: tufts.length > 0 ? buildTufts(ctx, tufts) : null,
        bushes: withBushes && bushes.length > 0 ? buildBushes(ctx, bushes, sand, lowPower) : null,
    };
}

/**
 * At night, vegetation darkens with the ground away from the floodlit road
 * (terrain.js NIGHT_GROUND), by the distance from the nearest asphalt edge;
 * 1 by day. Build time: instance colours only.
 *
 * @param {object} ctx
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
function nightTint(ctx, x, z) {
    if (ctx.night === null) {
        return 1;
    }
    // The curve reaches its floor ~67 m beyond the edge: a farther point needs no exact distance.
    const nearest = ctx.index.nearest(x, z, 120);

    return nearest.index < 0 ? ctx.night.floor : nightGroundFade(nearest.dist - ctx.track.halfWidths[nearest.index], ctx.night);
}

/**
 * Whether a verge bush at (row i, side, along, lateral) keeps its clearance
 * from every part of the track, its own row's inside of a hairpin included,
 * out of the pits and the run-off of the part it stands nearest to, and
 * stands where a tree may.
 *
 * @param {object} ctx
 * @param {Uint8Array} blocked  blockedSides(ctx)
 * @param {number} i
 * @param {number} side ±1
 * @param {number} along metres along the row's tangent
 * @param {number} lateral metres from the centreline
 * @returns {boolean}
 */
function roomForBush(ctx, blocked, i, side, along, lateral) {
    const { xs, zs, tx, tz, nx, nz, halfWidths } = ctx.track;
    const x = xs[i] + tx[i] * along + nx[i] * side * lateral;
    const z = zs[i] + tz[i] * along + nz[i] * side * lateral;
    const { index: row, dist } = ctx.index.nearest(x, z, lateral + 40);

    return dist >= halfWidths[row] + BUSH_CLEARANCE.section && !(blocked[row] & (sideOf(ctx.track, { x, z, row }) > 0 ? 1 : 2)) && mayStand(ctx, x, z);
}

/**
 * Low/Medium се изчисляват спрямо досегашния High набор, за да намаляват
 * детайла и когато абсолютният cap не е достигнат. Ultra използва до 20%
 * повече вече генерирани кандидати. lowPower пази старите си тавани.
 *
 * @template T
 * @param {T[]} spots
 * @param {object} profile
 * @param {'tufts'|'bushes'} key
 * @returns {T[]}
 */
function profiledVergeSpots(spots, profile, key) {
    if (profile.name === 'lowPower') {
        return decimate(spots, profile[key]);
    }

    const baseline = decimate(spots, VEGETATION_PROFILES.high[key]);
    if (profile.name === 'high') {
        return baseline;
    }
    if (profile.name === 'ultra') {
        const target = Math.min(profile[key], spots.length, Math.floor(baseline.length * profile.verge));
        return decimate(spots, target);
    }

    const target = Math.min(profile[key], Math.floor(baseline.length * profile.verge));
    return decimate(baseline, target);
}

/**
 * Битова маска по ред: 1 = дясната страна е заета (run-off/пит), 2 = лявата.
 * Run-off зоните са същите като decor.buildRunoffZones (sim.runoffRanges;
 * out = -side), пит комплексът — редовете на decor.buildPitComplex (track.pitLane).
 *
 * @param {object} ctx
 * @returns {Uint8Array}
 */
function blockedSides(ctx) {
    const { track, circuit } = ctx;
    const { count } = track;
    const blocked = new Uint8Array(count);
    const mark = (from, to, sign) => {
        const bit = sign > 0 ? 1 : 2;
        for (let r = from; r <= to; r++) {
            blocked[((r % count) + count) % count] |= bit;
        }
    };

    if (circuit.runoff !== 'none') {
        for (const range of runoffRanges(track)) {
            mark(range.from, range.to, -range.side);
        }
    }
    if (track.pitLane) {
        mark(track.pitLane.from, track.pitLane.to, track.pitLane.sign);
    }

    return blocked;
}

/**
 * Равномерно разреждане до таван (не отрязване — иначе краят на пистата
 * остава гол).
 *
 * @template T
 * @param {T[]} list
 * @param {number} cap
 * @returns {T[]}
 */
function decimate(list, cap) {
    if (list.length <= cap) {
        return list;
    }
    const keep = cap / list.length;
    const out = [];
    let acc = 0;
    for (const item of list) {
        acc += keep;
        if (acc >= 1) {
            acc -= 1;
            out.push(item);
        }
    }

    return out;
}

/**
 * @param {object} ctx
 * @param {Array<{x: number, z: number, y: number, s: number, seed: number}>} spots
 * @returns {THREE.InstancedMesh}
 */
function buildTufts(ctx, spots) {
    const { look } = ctx;
    const geometry = crossedQuads(0.6, 0.55);
    ctx.disposables.push(geometry);
    if (ctx.phone) {
        // The billboards' program: their atlas patch on the whole picture (`uv * 1.0 + 0.0` is exact). It needs
        // a real buffer: an attribute without one reads GL's current generic value.
        const cells = atlasCells(ctx, geometry, spots.length);
        spots.forEach((_, n) => cells(n, 0, 0, 1, 1));
    }
    const material = cardMaterial(ctx, makeTuftTexture(), 'tuft', ctx.phone ? [1, 1] : null);

    // Цветът е абсолютен (картата е бяла): банкетът е средното на тревната PBR
    // текстура × grassTint, туфата е в същия тон ± 10 %, иначе свети или чернее.
    const base = new THREE.Color(COLORS.tuft).multiply(new THREE.Color(look.grassTint));

    return instancedMesh(ctx, 'verge-tufts', geometry, material, spots, null, (p, position, scale, tint) => {
        // Леко потънала — основата на картата е мека и не бива да „виси".
        position.y = p.y - 0.06;
        scale.set(p.s, p.s * (0.8 + hashNoise(p.seed * 1.9) * 0.5), p.s);
        tint.copy(base).multiplyScalar(0.9 + hashNoise(p.seed * 3.07) * 0.2);

        return hashNoise(p.seed * 0.7) * Math.PI;
    });
}

/**
 * The light nature's verge: photographed tufts and bushes, two crossed cards each, in one draw on the cards' program.
 *
 * @param {object} ctx
 * @param {Array<{x: number, z: number, y: number, s: number, seed: number}>} tufts
 * @param {typeof tufts} bushes
 * @param {{files: import('./lightNature.js').LightFiles, line: object}} light
 * @returns {THREE.InstancedMesh|null}
 */
function buildLightVerge(ctx, tufts, bushes, { files, line: { low, graded } }) {
    const spots = [...tufts.map((p) => ({ ...p, plant: low.tuft })), ...bushes.map((p) => ({ ...p, plant: low.bush }))];
    if (spots.length === 0) {
        return null;
    }
    const geometry = crossedQuads(1, 1);
    const cells = atlasCells(ctx, geometry, spots.length);
    ctx.disposables.push(geometry);
    // The verge's own tone, as the drawn tufts have it: a brighter one would sparkle along the road.
    const verge = new THREE.Color(COLORS.tuft).multiply(new THREE.Color(ctx.look.grassTint)).toArray();
    const plants = new Map([low.tuft, low.bush].map((plant) => [plant, files.cards.get(plant[0])]));
    const tones = new Map([[low.tuft, vergeTint(plants.get(low.tuft), verge, ctx.circuit, ctx.lowPower, graded)],
        [low.bush, vergeTint(plants.get(low.bush), verge.map((v, i) => v * low.bush[2][i]), ctx.circuit, ctx.lowPower, graded)]]);

    const mesh = instancedMesh(ctx, 'verge-tufts', geometry, cardMaterial(ctx, files.map, 'tuft', [1, 1]), spots, null, (p, position, scale, tint, n) => {
        const { rect, size: [wide, high] } = plants.get(p.plant);
        const height = p.plant[1] * p.s * (0.8 + hashNoise(p.seed * 1.9) * 0.5);
        const width = (wide / high) * height;
        position.y = p.y - 0.12 * height;
        scale.set(width, height, width);
        tint.setRGB(...tones.get(p.plant)).multiplyScalar(0.9 + hashNoise(p.seed * 3.07) * 0.2);
        cells(n, ...rect);

        return hashNoise(p.seed * 0.7) * Math.PI;
    });
    mesh.renderOrder = 1;

    return mesh;
}

/**
 * Снопче стръкове върху прозрачен фон: сиво с вертикален градиент (по-тъмно в
 * основата), цветът идва от instanceColor. Стръковете са 5-7 px на 64 px —
 * по-тънки изчезват след два mip нива под alphaTest.
 *
 * @returns {THREE.CanvasTexture|null}
 */
function makeTuftTexture() {
    if (typeof document === 'undefined') {
        return null;
    }
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    // White at the least alpha: the empty canvas is black, and the far mip levels would mix it into the blades.
    ctx.fillStyle = '#ffffff01';
    ctx.fillRect(0, 0, size, size);
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#fff';

    const blades = 9;
    for (let b = 0; b < blades; b++) {
        const t = (b + 0.5) / blades;
        const x0 = size * (0.42 + (t - 0.5) * 0.3);
        const lean = (t - 0.5) * size * 0.9 + (hashNoise(b * 3.3) - 0.5) * 10;
        const top = size * (0.05 + hashNoise(b * 5.1) * 0.25);
        ctx.lineWidth = 5 + hashNoise(b * 7.7) * 2;
        ctx.beginPath();
        ctx.moveTo(x0, size);
        ctx.quadraticCurveTo(x0 + lean * 0.3, size * 0.55, x0 + lean, top);
        ctx.stroke();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;

    return texture;
}

/**
 * The verge bushes (W1.6): the forest's own shrub geometry (leaf cards on the
 * canopy atlas) on the near forest's material, so they share its program and
 * its shadow program instead of compiling their own. The canopy geometry is
 * painted in the circuit's foliage; on sand the instance colour carries the
 * dry tone (dryBush / foliage) and the bushes are flatter.
 *
 * @param {object} ctx
 * @param {Array<{x: number, z: number, y: number, s: number, seed: number}>} spots
 * @param {boolean} dry Сухи (пясъчен терен) — друг цвят, по-сплескани
 * @param {boolean} lowPower
 * @returns {THREE.InstancedMesh}
 */
function buildBushes(ctx, spots, dry, lowPower) {
    const { material, depth } = forestMaterials(ctx);
    const geometry = createTreeGeometry('shrub', ctx.look.foliage, lowPower);
    ctx.disposables.push(geometry);

    const foliage = new THREE.Color(ctx.look.foliage);
    const base = new THREE.Color(dry ? COLORS.dryBush : ctx.look.foliage);
    const tone = new THREE.Color(
        base.r / Math.max(foliage.r, 0.02),
        base.g / Math.max(foliage.g, 0.02),
        base.b / Math.max(foliage.b, 0.02)
    );

    return instancedMesh(ctx, 'verge-bushes', geometry, material, spots, depth, (p, position, scale, tint) => {
        position.y = p.y - 0.1;
        scale.set(p.s * (0.9 + hashNoise(p.seed * 1.1) * 0.4), p.s * BUSH_HEIGHT, p.s);
        jitterMultiplier(base, p.seed, tint).multiply(tone);

        return hashNoise(p.seed * 0.7) * Math.PI * 2;
    });
}

// ── Птици ────────────────────────────────────────────────────────────────

/**
 * Ято от 16 шеврона: махат с крила във vertex шейдъра (aWing × sin по
 * gl_InstanceID), летят по Лисажу около котва до трасето. Котвата се
 * пренася ~350 m пред колата, щом ятото остане далеч зад нея (извън мъглата,
 * невидимо) — иначе при Спа птици над центроида никой не вижда.
 *
 * @param {object} ctx
 * @returns {{mesh: THREE.InstancedMesh, update: (dt: number, camera: THREE.Camera, time: number) => void}}
 */
function buildBirdFlock(ctx) {
    const { track } = ctx;
    const { xs, zs, nx, nz, count, spacing } = track;

    const geometry = birdGeometry();
    ctx.disposables.push(geometry);
    const material = new THREE.MeshBasicMaterial({ color: COLORS.bird, side: THREE.DoubleSide });
    applyPatch(material, {
        name: 'bird-flap',
        uniforms: { uWindTime: ctx.uniforms.uWindTime },
        vertexHead: 'attribute float aWing;\nuniform float uWindTime;',
        replace: [
            [
                'begin_vertex',
                '#include <begin_vertex>\n\ttransformed.y += aWing * sin(uWindTime * 9.0 + float(gl_InstanceID) * 1.3) * 0.22;',
            ],
        ],
    });
    ctx.disposables.push(material);

    const mesh = new THREE.InstancedMesh(geometry, material, BIRD_COUNT);
    mesh.name = 'birds';
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 45);

    const identity = new THREE.Matrix4();
    for (let i = 0; i < BIRD_COUNT; i++) {
        mesh.setMatrixAt(i, identity);
    }

    const state = {
        t: hashNoise(count) * 100,
        anchored: false,
        anchorX: 0,
        anchorY: 0,
        anchorZ: 0,
        side: 1,
        scanTimer: 1,
        centre: new THREE.Vector3(),
        previous: new THREE.Vector3(),
        heading: 0,
    };
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const aheadRows = Math.round(350 / spacing);

    const reanchor = (camera) => {
        let best = 0;
        let bestSq = Infinity;
        for (let i = 0; i < count; i += 3) {
            const dx = camera.position.x - xs[i];
            const dz = camera.position.z - zs[i];
            const d = dx * dx + dz * dz;
            if (d < bestSq) {
                bestSq = d;
                best = i;
            }
        }
        const a = (best + aheadRows) % count;
        state.side = -state.side;
        const lateral = state.side * (90 + hashNoise(a * 0.37) * 50);
        state.anchorX = xs[a] + nx[a] * lateral;
        state.anchorZ = zs[a] + nz[a] * lateral;
        state.anchorY = ctx.heightAt(state.anchorX, state.anchorZ);
        state.anchored = true;
    };

    const update = (dt, camera, time) => {
        state.scanTimer += dt;
        if (!state.anchored || state.scanTimer > 0.5) {
            state.scanTimer = 0;
            const dx = camera.position.x - state.centre.x;
            const dz = camera.position.z - state.centre.z;
            if (!state.anchored || dx * dx + dz * dz > 650 * 650) {
                reanchor(camera);
            }
        }
        state.t += dt;
        const t = state.t;

        state.previous.copy(state.centre);
        state.centre.set(
            state.anchorX + Math.sin(t * 0.11) * 90,
            state.anchorY + 55 + Math.sin(t * 0.05) * 8,
            state.anchorZ + Math.sin(t * 0.07 + 1.3) * 70
        );
        const vx = state.centre.x - state.previous.x;
        const vz = state.centre.z - state.previous.z;
        if (vx * vx + vz * vz > 1e-6) {
            state.heading = Math.atan2(vx, vz);
        }
        const cosH = Math.cos(state.heading);
        const sinH = Math.sin(state.heading);

        for (let i = 0; i < BIRD_COUNT; i++) {
            // Хлабав клин зад водача: странично ±11 m, назад до 18 m, леко
            // дишане на формацията.
            const lateral = (hashNoise(i * 1.7) - 0.5) * 22 + Math.sin(time * 0.6 + i) * 1.5;
            const back = hashNoise(i * 2.9) * 18 + Math.sin(time * 0.4 + i * 0.7) * 2;
            const lift = (hashNoise(i * 3.7) - 0.5) * 8 + Math.sin(time * 0.9 + i) * 1.5;
            position.set(
                state.centre.x + cosH * lateral - sinH * back,
                state.centre.y + lift,
                state.centre.z - sinH * lateral - cosH * back
            );
            quaternion.setFromAxisAngle(UP, state.heading + (hashNoise(i * 4.1) - 0.5) * 0.3);
            matrix.compose(position, quaternion, scale);
            mesh.setMatrixAt(i, matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.boundingSphere.center.copy(state.centre);
    };

    return { mesh, update };
}

/**
 * Шеврон: две крила от по един триъгълник, aWing = 1 на върховете на
 * крилата (те махат), 0 на тялото. Размах 1.8 m — едра птица, видима от 100 m.
 *
 * @returns {THREE.BufferGeometry}
 */
function birdGeometry() {
    const positions = new Float32Array([
        // ляво крило: връх, предница на тялото, задница
        -0.9, 0, -0.25, 0, 0, 0.35, 0, 0, -0.15,
        // дясно крило
        0.9, 0, -0.25, 0, 0, -0.15, 0, 0, 0.35,
    ]);
    const wing = new Float32Array([1, 0, 0, 1, 0, 0]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aWing', new THREE.BufferAttribute(wing, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    return geometry;
}

// ── Материали и кръпки ───────────────────────────────────────────────────

/**
 * Standard на десктоп, Lambert на телефон (наполовина по-евтин фрагмент при
 * хиляди инстанции; разликата в блясъка на листа не се вижда).
 *
 * @param {boolean} lowPower
 * @param {object} params
 * @returns {THREE.MeshStandardMaterial|THREE.MeshLambertMaterial}
 */
function litMaterial(lowPower, params) {
    if (lowPower) {
        const { roughness, ...rest } = params;
        return new THREE.MeshLambertMaterial(rest);
    }

    return new THREE.MeshStandardMaterial({ metalness: 0, ...params });
}

/**
 * Вятър във vertex шейдъра. Фазата идва от световната позиция на
 * инстанцията (колона 3 на instanceMatrix), така че съседни дървета не
 * махат в такт. Посоката е световна; завъртаме я в локалното пространство
 * през транспонираната ротация (yaw + мащаб), иначе всяко дърво се люлее по
 * своя yaw. Делим на мащаба веднъж, за да остане отместването ∝ размера.
 *
 * @param {object} ctx
 * @param {THREE.Material} material
 * @param {keyof typeof WIND_PROFILES} profile
 * @param {boolean} [uniform] The macros read the profile from a uniform: one text for every profile (tier P, W5.1 M1)
 */
function windPatch(ctx, material, profile, uniform = false) {
    const { y0, y1, amp } = WIND_PROFILES[profile];
    applyPatch(material, {
        name: 'wind',
        uniforms: uniform ? { ...ctx.uniforms, uWindProfile: { value: new THREE.Vector3(y0, y1, amp) } } : ctx.uniforms,
        defines: {
            WIND_Y0: uniform ? 'uWindProfile.x' : y0.toFixed(3),
            WIND_Y1: uniform ? 'uWindProfile.y' : y1.toFixed(3),
            WIND_AMP: uniform ? 'uWindProfile.z' : amp.toFixed(3),
        },
        vertexHead: `uniform float uWindTime;\nuniform vec2 uWindDir;${uniform ? '\nuniform vec3 uWindProfile;' : ''}`,
        replace: [
            [
                'begin_vertex',
                [
                    '#include <begin_vertex>',
                    '{',
                    '#ifdef USE_INSTANCING',
                    '\tvec2 windAnchor = instanceMatrix[3].xz;',
                    '\tvec3 windLocal = transpose(mat3(instanceMatrix)) * vec3(uWindDir.x, 0.0, uWindDir.y);',
                    '\twindLocal *= inversesqrt(max(1e-6, dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz)));',
                    '#else',
                    '\tvec2 windAnchor = vec2(0.0);',
                    '\tvec3 windLocal = vec3(uWindDir.x, 0.0, uWindDir.y);',
                    '#endif',
                    '\tfloat windPhase = dot(windAnchor, vec2(0.37, 0.71));',
                    '\tfloat windSway = sin(uWindTime * 1.4 + windPhase) * 0.35 + sin(uWindTime * 2.9 + windPhase * 1.7) * 0.12;',
                    '\tfloat windWeight = smoothstep(float(WIND_Y0), float(WIND_Y1), position.y);',
                    '\ttransformed += windLocal * (windSway * windWeight * windWeight * float(WIND_AMP));',
                    '}',
                ].join('\n'),
            ],
        ],
    });
}

/**
 * Depth материал със същата вятърна кръпка — иначе сянката стои, а короната
 * се люлее. Един на профил (споделен между парчетата на гората).
 *
 * @param {object} ctx
 * @param {keyof typeof WIND_PROFILES} profile
 * @returns {THREE.MeshDepthMaterial}
 */
function depthMaterialFor(ctx, profile) {
    let material = ctx.depthMaterials.get(profile);
    if (!material) {
        material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
        windPatch(ctx, material, profile);
        ctx.depthMaterials.set(profile, material);
    }

    return material;
}

/**
 * The cards' atlas: a per-instance cell offset (aAtlas) and the size of a cell, in UV units. Where the light nature may
 * draw (ctx.cut) the size is the instance's too: its pictures are trimmed, each to its own tree.
 *
 * @param {object} ctx
 * @param {THREE.Material} material
 * @param {number} width   1 = the whole map
 * @param {number} height
 */
function treeAtlasPatch(ctx, material, width, height) {
    applyPatch(material, {
        name: 'tree-atlas',
        ...(ctx.cut ? {} : { uniforms: { uAtlasScale: { value: new THREE.Vector2(width, height) } } }),
        vertexHead: ctx.cut ? 'attribute vec4 aAtlas;' : 'attribute vec2 aAtlas;\nuniform vec2 uAtlasScale;',
        replace: [
            ['uv_vertex', `#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapUv = vMapUv * ${ctx.cut ? 'aAtlas.zw + aAtlas.xy' : 'uAtlasScale + aAtlas'};\n#endif`],
        ],
    });
}

/**
 * Билборд/туфа: нормала „нагоре + малко към камерата" (в view space), за да
 * се осветяват като земята под тях, без тъмна задна плоскост от DoubleSide.
 *
 * @param {object} ctx
 * @param {THREE.Material} material
 */
function upNormalPatch(ctx, material) {
    // A phone mixes the fog in after exposure and tone curve, in linear light: by day far trees came out brighter than
    // the sky behind them. The share of the fog's colour that goes again; an overcast sky is little darker than its fog.
    // With the light nature the fog itself has the drawn sky's tone (atmosphere.js drawnFog), and a crown leans less towards
    // the camera: against the sun it went under the foot of the tone curve, black and teal. Tier R keeps its text.
    const haze = ctx.phone && {
        uniforms: { uHaze: { value: ctx.cut ? 0 : ctx.circuit.look.preset === 'overcast' ? 0.08 : 0.18 } },
        fragmentHead: 'uniform float uHaze;',
        fragmentMain: '#ifdef USE_FOG\n\tgl_FragColor.rgb -= uHaze * fogFactor * fogSky;\n#endif',
    };
    applyPatch(material, {
        name: 'up-normal',
        ...haze,
        replace: [
            [
                'normal_fragment_begin',
                [
                    '#include <normal_fragment_begin>',
                    `\tnormal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz * 0.75 + normalize(vViewPosition) * ${ctx.cut ? '0.14' : '0.35'});`,
                    '\tnonPerturbedNormal = normal;',
                ].join('\n'),
            ],
        ],
    });
}

/**
 * One instanced draw of a list of placements. A caster is tagged for
 * setFlickerSafeFoliage: only a mesh that casts at build time, so switching
 * back never adds a shadow the build left out.
 *
 * @template {{x: number, z: number}} T
 * @param {object} ctx
 * @param {string} name
 * @param {THREE.BufferGeometry} geometry
 * @param {THREE.Material} material
 * @param {T[]} list
 * @param {THREE.Material|null} depth  The shadow's material; null casts none
 * @param {(item: T, position: THREE.Vector3, scale: THREE.Vector3, tint: THREE.Color, n: number) => number} place  Sets the height,
 *           the scale and the colour by day, returns the turn
 * @returns {THREE.InstancedMesh}
 */
function instancedMesh(ctx, name, geometry, material, list, depth, place) {
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const tint = new THREE.Color();
    mesh.name = name;
    list.forEach((item, n) => {
        const { x, z } = item;
        const turn = place(item, position, scale, tint, n);
        position.x = x;
        position.z = z;
        mesh.setMatrixAt(n, matrix.compose(position, quaternion.setFromAxisAngle(UP, turn), scale));
        mesh.setColorAt(n, tint.multiplyScalar(nightTint(ctx, x, z)));
    });
    mesh.computeBoundingSphere();
    mesh.receiveShadow = true;
    if (depth) {
        mesh.castShadow = true;
        mesh.customDepthMaterial = depth;
        mesh.userData.flickerShadowCaster = true;
    }

    return mesh;
}

// ── Цветове ──────────────────────────────────────────────────────────────

const _hsl = { h: 0, s: 0, l: 0 };
const _jittered = new THREE.Color();

/**
 * HSL jitter (h ±0.02, s ±0.10, l ±0.12) като МНОЖИТЕЛ спрямо базовия цвят:
 * вертексните цветове вече носят цвета на короната, instanceColor го умножава.
 *
 * @param {THREE.Color} base
 * @param {number} seed
 * @param {THREE.Color} out
 * @returns {THREE.Color} out
 */
function jitterMultiplier(base, seed, out) {
    jitterColor(base, seed, _jittered);
    out.setRGB(
        Math.min(1.8, Math.max(0.4, _jittered.r / Math.max(base.r, 0.02))),
        Math.min(1.8, Math.max(0.4, _jittered.g / Math.max(base.g, 0.02))),
        Math.min(1.8, Math.max(0.4, _jittered.b / Math.max(base.b, 0.02)))
    );

    return out;
}

/**
 * Абсолютен HSL jitter на цвят.
 *
 * @param {THREE.Color} base
 * @param {number} seed
 * @param {THREE.Color} out
 * @returns {THREE.Color} out
 */
function jitterColor(base, seed, out) {
    base.getHSL(_hsl);
    out.setHSL(
        (_hsl.h + (hashNoise(seed * 1.31) - 0.5) * 0.04 + 1) % 1,
        clamp01(_hsl.s + (hashNoise(seed * 2.17) - 0.5) * 0.2),
        clamp01(_hsl.l + (hashNoise(seed * 3.07) - 0.5) * 0.24)
    );

    return out;
}

// ── Помощни ──────────────────────────────────────────────────────────────

/**
 * Височина на тревната лента при ред i и странично отместване (метри,
 * знаково по нормалата) — огледало на ribbonMesh в mesh.js: спадът тръгва от
 * ръба на асфалта, банкингът накланя и банкета.
 *
 * @param {import('./track.js').Track} track
 * @param {number} i
 * @param {number} offset
 * @returns {number}
 */
function ribbonY(track, i, offset) {
    const half = track.halfWidths[i];

    return track.ys[i] + RIBBON.y - Math.max(0, Math.abs(offset) - half) * RIBBON.drop - offset * track.bankSlope[i];
}

/** Две октави — поляни и масиви в гората. */
function fbm2(x, z) {
    return noise2(x, z) * 0.65 + noise2(x * 2.7 + 11, z * 2.7 - 7) * 0.35;
}

/**
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
