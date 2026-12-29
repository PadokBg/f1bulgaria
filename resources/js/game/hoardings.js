/**
 * Информационни бордове: 6 m панели от външната страна на завоите, зад
 * зоната за сигурност — рамка за ТВ кадъра без търговски послания.
 *
 * Панелите са ПЛОСКИ квадове (така изглеждат реалните бордове), не лента със
 * споделени върхове: споделен връх между два панела би размазал атласа през
 * границата им. Всички панели на пистата са в ЕДИН BatchedMesh на парчета по
 * ~120 m с per-object frustum culling — един draw call, а сенчестият pass и
 * камерата назад режат невидимите парчета.
 *
 * Атласът е процедурен canvas 4096×192 (8×2 панела по 512×96): само нашите
 * собствени думи (BRAND_WORDS), географски имена, трикольор и две
 * състезателни фрази. Конфигурирани „марки" не се визуализират, така че тук
 * не може да попадне чужд продукт или търговска марка. Имената на пистите са
 * географски (Монца, Спа…).
 *
 * Every board faces the track and reads left to right from there (u runs
 * along the viewer's right hand); the footbridge band joins the same batch.
 *
 * No board stands inside the drivable corridor. On a permanent circuit every
 * board stands on the barrier the car meets (track.js wallLeft/wallRight:
 * trackside.js's armco or pit-straight concrete, decor's Tecpro or tyre
 * wall), its face BARRIER_SETBACK behind the wall line and its bottom on the
 * barrier's top (options.barrierTop). The old line, half + 8.15 on the
 * ground, stood up to 1.85 m inside a run-off's wall (the car drove through
 * the boards) and behind a grass verge's armco, which hid it. On a street
 * circuit the boards stand on the wall itself.
 */

import * as THREE from 'three';

/** Дължина на панел, метри. */
export const PANEL_METRES = 6;

/** A street circuit's boards: on its wall (track.js WALL_STREET 1.45), metres beyond the track edge. */
const STREET_REACH = 1.53;

/** A board on a barrier: its face behind the wall line, clear of trackside.js's armco posts (0.275 m deep). */
const BARRIER_SETBACK = 0.3;

/** Панели в един chunk на BatchedMesh (20 × 6 m = 120 m). */
const PANELS_PER_CHUNK = 20;

/** Атлас: колони × редове панели, размер на панел в пиксели. */
const ATLAS_COLS = 8;
const ATLAS_ROWS = 2;
const PANEL_PX_W = 512;
const PANEL_PX_H = 96;

/** Inset of a board's UVs from its atlas cell, so mipmaps never bleed the neighbour in. */
const PAD_U = 6 / (ATLAS_COLS * PANEL_PX_W);
const PAD_V = 4 / (ATLAS_ROWS * PANEL_PX_H);

/** Акцентът на интерфейса и кербовете. */
const ACCENT_RED = '#d42a26';

/**
 * The words of our own „sponsor" boards: the brand (with the logo's red dot),
 * the site and its prediction league. Exported so other boards (the stand
 * boards in mesh.js) can say the same thing. Never "F1", never a real sponsor
 * or trademark.
 */
export const BRAND_WORDS = ['Падок', 'padok.bg', 'ПРОГНОЗИ'];

/** Atlas panels the footbridge band cycles through (brand, site, the circuit's name). */
const BAND_PANELS = [0, 1, 3, 5, 6];

/** The plain grey panel (atlas cell 15, the boards' back): no pattern, no text. */
const PLAIN_PANEL = ATLAS_COLS * ATLAS_ROWS - 1;

/**
 * FIX-HRD-MCF (step 7 W3a, STR's from INT-a, INT-a S4; LD-A37.3 item 3, LD-A53
 * item 2): the boards a street wall puts in the chase camera's near band where
 * the flash lab named them, per circuit: the side (as `segments`: +1 along the
 * normal, -1 the left wall) and the lap metres a board's 6 m overlaps
 * (from < its end, its start < to). They show PLAIN_PANEL on every tier, so no
 * periodic or high-contrast panel passes the camera there.
 *
 * Monaco 1,090-1,120 m, behind the left wall at the tunnel's mouth: the
 * black/white chevrons with the „БЪРЗА ОБИКОЛКА" and „padok.bg" boards beside
 * them (STR-2's str-dsign and frame f0730, C-10 and C-11) read 7 on 30 and
 * 60 fps phones and on tier R (w17, w33, w34) and 7-11 on gp2 (w17-w19,
 * w33-w36). The boards stay: Monaco with no boards at all (STR-2's str-6xd)
 * read WCAG 7 on gp2 in another window.
 */
export const NEAR_BAND_BOARDS = Object.freeze({
    monaco: Object.freeze([Object.freeze({ side: -1, from: 1090, to: 1120 })]),
});

/**
 * FIX-HRD-MCF widened by name to L4's row (LD-A60 item 2 (e), LD-A62 item 1;
 * INT-a S4, STR's second iteration): boards that show PLAIN_PANEL on every
 * tier, per circuit, in NEAR_BAND_BOARDS' form (side, lap metres a board's
 * 6 m overlaps). Only their panel changes: they stay in their runs and are
 * drawn on tier R, since L4's row reads no R spot (the R-only hiding is
 * NEAR_BAND_BOARDS' alone).
 *
 * Monaco 1,800-1,824 m, on the left barrier: the „ПРОГНОЗИ" hoarding, three
 * red panels and the white one after them. L4 (Monaco 1500-2000 desktop High
 * chase) read red 2 against `now`'s 1 in w137: the red panel's entry (f713)
 * and its red-to-white junction (f730), at g 1,818-1,826 m.
 *
 * Monaco 2,700-2,712 m, on the left barrier: the last two boards before the
 * gap, red and white stripes over a pale kerb and dark ground (step 7 W6): 4 to
 * 6 and WCAG 5 there on desktops, on 30 fps phones 6.
 *
 * Monaco 2,214-2,232 m, on the right barrier: three white „ПРОГНОЗИ" boards behind the wire. Medium read 4 there with a
 * second pair of crossings a hair under the limit; with light on the shaded houses (lightNature.js lightWalls) the eye's
 * adaptation moves the picture by one step of 255 and it read 6.
 */
export const PLAIN_PANEL_BOARDS = Object.freeze({
    monaco: Object.freeze([Object.freeze({ side: -1, from: 1800, to: 1824 }), Object.freeze({ side: -1, from: 2700, to: 2712 }), Object.freeze({ side: 1, from: 2214, to: 2232 })]),
});

/**
 * Boards that show PLAIN_PANEL only under „Без мигащи ефекти“ (step 7 W6 D1),
 * in NEAR_BAND_BOARDS' form. Monaco 972-1,008 m, on the left barrier: the dark
 * „Падок" boards giving way to the white „ПРОГНОЗИ" ones read 4 to 6 there on
 * 30 fps phones, and the toggle allows 4.
 */
export const TOGGLE_PANEL_BOARDS = Object.freeze({
    monaco: Object.freeze([Object.freeze({ side: -1, from: 972, to: 1008 })]),
});

/** Географските имена на пистите (кирилица) — IP-чисти. */
const CIRCUIT_NAMES_BG = {
    monza: 'МОНЦА',
    spa: 'СПА',
    silverstone: 'СИЛВЪРСТОУН',
    monaco: 'МОНАКО',
    suzuka: 'СУЗУКА',
    red_bull_ring: 'ШПИЛБЕРГ',
    zandvoort: 'ЗАНДВОРТ',
    interlagos: 'ИНТЕРЛАГОС',
    bahrain: 'САХИР',
    jeddah: 'ДЖЕДА',
    albert_park: 'МЕЛБЪРН',
    shanghai: 'ШАНХАЙ',
    miami: 'МАЯМИ',
    imola: 'ИМОЛА',
    catalunya: 'БАРСЕЛОНА',
    villeneuve: 'МОНРЕАЛ',
    hungaroring: 'МОДЬОРОД',
    baku: 'БАКУ',
    marina_bay: 'СИНГАПУР',
    americas: 'ОСТИН',
    rodriguez: 'МЕКСИКО СИТИ',
    vegas: 'ЛАС ВЕГАС',
    losail: 'ЛУСАИЛ',
    yas_marina: 'АБУ ДАБИ',
};

/**
 * The circuit's place name in Cyrillic, for every board that names it (the
 * hoardings, the start gantry): never the official name, which carries
 * sponsors and trademarks. Unknown circuits get the site.
 *
 * @param {string} [slug]
 * @returns {string}
 */
export function circuitNameBg(slug) {
    return CIRCUIT_NAMES_BG[slug] ?? BRAND_WORDS[1];
}

/**
 * Строи бордовете на пистата.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number, sign: number}} pit Пит комплексът в редове спрямо ред 0
 * @param {object} options
 * @param {Array<{from: number, to: number, side: number}>} options.segments Диапазони в РЕДОВЕ (могат да са отрицателни/над count) и страна (+1 = по нормалата)
 * @param {(meters: number, offset: number) => number} options.ground Височина на земята на дадено място
 * @param {(i: number, side: number) => number} [options.barrierTop] A board's bottom at row i's sim wall: the barrier's top (permanent circuits)
 * @param {(geometries: THREE.BufferGeometry[], material: THREE.Material, flags: {castShadow: boolean}) => THREE.BatchedMesh} options.batch
 * @param {{sign: number, fromMeters: number, toMeters: number}|null} [options.grandstand] Стартовите трибуни (mesh.js държи своите бордове там)
 * @param {{rowFrom: number, rowTo: number}|null} [options.tunnel] Тунелът (стените му са на същото място)
 * @param {boolean} [options.streetWalls] Градска писта: панелите стъпват върху мантинелата
 * @param {string} [options.slug] За името на пистата и семето
 * @param {object} [options.look] circuit.look; текстовете му умишлено не се визуализират
 * @param {number} [options.maxAniso]
 * @param {boolean} [options.castShadow]
 * @param {Banner[]} [options.banners] Extra bands of panels (the footbridge deck), in the same batch
 * @returns {{mesh: THREE.BatchedMesh, material: THREE.MeshStandardMaterial, texture: THREE.CanvasTexture, panels: number}|null}
 *   mesh.userData.boards: {near?, toggle?, twin?}, the instances of the circuit's NEAR_BAND_BOARDS runs, of its
 *   TOGGLE_PANEL_BOARDS runs and of their plain twins, for decor.js to show and hide (the twins are hidden there)
 */
export function buildHoardings(track, pit, options) {
    const { count, spacing } = track;
    const lapMetres = count * spacing;
    const slots = Math.max(1, Math.floor(lapMetres / PANEL_METRES));
    const seed = hashString(options.slug ?? track.slug ?? '') % 1000;

    const skip = makeSkipTest(track, pit, options);
    const nearBand = makeNearBandTest(options.slug ?? track.slug);
    const plainPanel = makeNearBandTest(options.slug ?? track.slug, PLAIN_PANEL_BOARDS);
    const togglePanel = makeNearBandTest(options.slug ?? track.slug, TOGGLE_PANEL_BOARDS);

    // Заетите слотове по страна — правите и завоите се припокриват, а един
    // слот трябва да носи точно един панел.
    const placed = new Map();
    for (const segment of options.segments) {
        const fromM = segment.from * spacing;
        const toM = segment.to * spacing;
        for (let m = Math.floor(fromM / PANEL_METRES) * PANEL_METRES; m + PANEL_METRES <= toM + 1e-6; m += PANEL_METRES) {
            const slot = (((Math.round(m / PANEL_METRES) % slots) + slots) % slots);
            const key = segment.side > 0 ? slot : slot + slots;
            if (placed.has(key)) {
                continue;
            }
            const row = (m + PANEL_METRES / 2) / spacing;
            if (skip(row, segment.side)) {
                continue;
            }
            const meters = slot * PANEL_METRES;
            const near = nearBand(meters, segment.side);
            placed.set(key, { slot, side: segment.side, meters, plain: near || plainPanel(meters, segment.side), mark: near ? 'near' : togglePanel(meters, segment.side) && 'toggle' });
        }
    }

    const banners = options.banners ?? [];
    if (placed.size === 0 && banners.length === 0) {
        return null;
    }

    // Последователни слотове на една страна → един run; run-овете се режат
    // на chunk-ове, всеки chunk е една геометрия (един culling обект). A run
    // also ends where NEAR_BAND_BOARDS or TOGGLE_PANEL_BOARDS starts or ends:
    // those are culling objects of their own, for decor.js's two switches.
    const runs = [];
    for (const side of [1, -1]) {
        const ordered = [...placed.values()].filter((p) => p.side === side).sort((a, b) => a.slot - b.slot);
        let run = null;
        for (const panel of ordered) {
            if (run && panel.slot === run[run.length - 1].slot + 1 && run.length < PANELS_PER_CHUNK && panel.mark === run[0].mark) {
                run.push(panel);
            } else {
                run = [panel];
                runs.push(run);
            }
        }
    }

    const texture = makeAtlas(options);
    const material = new THREE.MeshStandardMaterial({
        map: texture,
        metalness: 0,
        roughness: 0.55,
        side: THREE.FrontSide,
    });

    const picker = makePanelPicker(seed);
    // The toggle's runs stand twice in the batch, as they are and plain; one of the two is drawn.
    runs.push(...runs.filter(([panel]) => panel.mark === 'toggle').map((run) => run.map((panel) => ({ ...panel, plain: true, mark: 'twin' }))));
    const geometries = runs.map((run) => panelRunGeometry(track, run, picker, options));
    // Same attributes and material as the boards: one more culling object in
    // the batch, no new draw call or program.
    for (const banner of banners) {
        geometries.push(bannerGeometry(banner));
    }
    const mesh = options.batch(geometries, material, { castShadow: options.castShadow === true });
    mesh.name = 'hoardings';
    mesh.receiveShadow = true;
    // The instances of the marked runs (options.batch adds one instance per geometry, in order). decor.js hides the
    // near-band ones on tier R (LD-A3 step 3: R-only hiding of near-camera geometry, a mid-session drop to R included).
    mesh.userData.boards = {};
    geometries.forEach((_, id) => {
        const mark = runs[mesh.getGeometryIdAt(id)]?.[0].mark;
        if (mark) {
            (mesh.userData.boards[mark] ??= []).push(id);
        }
    });

    return { mesh, material, texture, panels: placed.size };
}

/**
 * Which rows and sides get NO board: the pits on their own side, the start
 * stand (mesh.js has its own boards in front of it), the tunnel and the
 * inside of a chicane where the board line folds.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number, sign: number}} pit
 * @param {object} options
 * @returns {(row: number, side: number) => boolean}
 */
function makeSkipTest(track, pit, options) {
    const { count, spacing } = track;
    const grandstand = options.grandstand ?? null;
    const tunnel = options.tunnel ?? null;
    const street = options.streetWalls === true;

    return (row, side) => {
        const i = ((Math.round(row) % count) + count) % count;
        const wrapped = i > count / 2 ? i - count : i;

        if (side === pit.sign && wrapped > pit.from - 2 && wrapped < pit.to + 2) {
            return true;
        }
        if (grandstand && side === grandstand.sign) {
            const meters = wrapped * spacing;
            if (meters > grandstand.fromMeters && meters < grandstand.toMeters) {
                return true;
            }
        }
        if (tunnel && i >= tunnel.rowFrom - 1 && i <= tunnel.rowTo + 1) {
            return true;
        }
        // Along the board (rows i ± 1): where the board line runs less than a
        // fifth of a row forward per row, it folds (the inside of a tight
        // chicane, side·k·line > 0.8, or a kink in the centreline's normals)
        // and the board would turn its back to the track (Monza, Imola,
        // Miami, Hungaroring).
        for (let k = -1, x = 0, z = 0; k <= 1; k++) {
            const j = (i + k + count) % count;
            const line = side * (street ? track.halfWidths[j] + STREET_REACH : wallOf(track, side)[j] + BARRIER_SETBACK);
            const dx = track.xs[j] + track.nx[j] * line - x;
            const dz = track.zs[j] + track.nz[j] * line - z;
            if (k > -1 && dx * track.tx[j] + dz * track.tz[j] < 0.2 * spacing) {
                return true;
            }
            x += dx;
            z += dz;
        }

        return false;
    };
}

/**
 * Whether a board (its slot's lap metres and its side) stands in one of the
 * circuit's spans in `table` (NEAR_BAND_BOARDS unless given): its 6 m overlaps
 * the span.
 *
 * @param {string} slug
 * @param {Record<string, ReadonlyArray<{side: number, from: number, to: number}>>} [table]
 * @returns {(meters: number, side: number) => boolean}
 */
function makeNearBandTest(slug, table = NEAR_BAND_BOARDS) {
    const spans = table[slug] ?? [];

    return (meters, side) => spans.some((span) => span.side === side && meters < span.to && meters + PANEL_METRES > span.from);
}

/**
 * Избор на панел от атласа по слот: марките вървят на групи по 3 панела (както
 * реалните спонсорски редове), мотивите са по-редки.
 *
 * @param {number} seed
 * @returns {(slot: number, side: number) => number}
 */
function makePanelPicker(seed) {
    return (slot, side) => {
        const group = Math.floor(slot / 3);
        const roll = hashNoise(group * 1.71 + side * 13.1 + seed * 0.37);
        if (roll < 0.8) {
            // 12 информационни панела (0..11): марката, името на мястото, трикольор, фрази.
            return Math.floor(hashNoise(group * 3.3 + side * 7.7 + seed) * 12);
        }

        // Мотиви 12..14 (15 е гърбът на панелите).
        return 12 + Math.floor(hashNoise(group * 5.9 + side * 2.3 + seed) * 3);
    };
}

/**
 * Геометрията на един run панели по трасето (виж boardsGeometry).
 *
 * @param {import('./track.js').Track} track
 * @param {Array<{slot: number, side: number, meters: number, plain: boolean}>} run A `plain` board shows PLAIN_PANEL
 * @param {(slot: number, side: number) => number} pick
 * @param {object} options
 * @returns {THREE.BufferGeometry}
 */
function panelRunGeometry(track, run, pick, options) {
    const { xs, ys, zs, nx, nz, halfWidths, spacing, count } = track;
    const street = options.streetWalls === true;

    // A board corner m metres round the lap: on a street circuit on top of
    // the wall, on a permanent circuit on the barrier at the sim's wall (see
    // the header), at the barrier's top at the board's centre row, risen with
    // the track, so a board never hangs askew where the barrier changes under
    // it (a tyre wall's end).
    const at = (meters, side, centre) => {
        const steps = meters / spacing;
        const base = Math.floor(steps);
        const frac = steps - base;
        const i = ((base % count) + count) % count;
        const j = (i + 1) % count;
        const lerp = (fn) => fn(i) + (fn(j) - fn(i)) * frac;
        const half = lerp((r) => halfWidths[r]);
        const offset = side * (street ? half + STREET_REACH : lerp((r) => wallOf(track, side)[r]) + BARRIER_SETBACK);

        return {
            x: xs[i] + (xs[j] - xs[i]) * frac + (nx[i] + (nx[j] - nx[i]) * frac) * offset,
            y: street ? options.ground(meters, offset) + 1.02 : options.barrierTop(centre, side) + lerp((r) => ys[r]) - ys[centre],
            z: zs[i] + (zs[j] - zs[i]) * frac + (nz[i] + (nz[j] - nz[i]) * frac) * offset,
            offset,
            meters,
            half,
        };
    };

    const boards = run.map(({ meters, side, slot, plain }) => {
        const centre = ((Math.round((meters + PANEL_METRES / 2) / spacing) % count) + count) % count;

        return { a: at(meters, side, centre), b: at(meters + PANEL_METRES, side, centre), side, index: plain ? PLAIN_PANEL : pick(slot, side) };
    });

    return boardsGeometry(boards, street ? 0.9 : 1.0);
}

/**
 * The sim's wall on one side (track.js: +1 is along the normal, wallRight).
 *
 * @param {import('./track.js').Track} track
 * @param {number} side
 * @returns {Float32Array}
 */
function wallOf(track, side) {
    return side > 0 ? track.wallRight : track.wallLeft;
}

/**
 * Flat boards from a to b (bottom corners, lap order for track boards), `height`
 * tall: the face towards −side·n (the track; for a footbridge band side −1
 * with a → b running to its viewer's right) and a plain back (atlas panel 15).
 * Атрибутите съвпадат с wallGeometry/stripGeometry в decor.js, за да може
 * всичко да живее в общи BatchedMesh-ове.
 *
 * @param {Array<{a: BoardCorner, b: BoardCorner, side: number, index: number}>} boards
 * @param {number} height
 * @returns {THREE.BufferGeometry}
 */
function boardsGeometry(boards, height) {
    const n = boards.length;
    const positions = new Float32Array(n * 8 * 3);
    const normals = new Float32Array(n * 8 * 3);
    const uvs = new Float32Array(n * 8 * 2);
    const lateral = new Float32Array(n * 8);
    const along = new Float32Array(n * 8);
    const halfW = new Float32Array(n * 8);
    const indices = new Uint16Array(n * 12);

    // Гърбът: панел 15 (плътно сиво).
    const bu0 = (ATLAS_COLS - 1) / ATLAS_COLS + PAD_U;
    const bu1 = 1 - PAD_U;
    const bv1 = 1 - (ATLAS_ROWS - 1) / ATLAS_ROWS - PAD_V;
    const bv0 = PAD_V;

    boards.forEach(({ a, b, side, index }, p) => {
        // Нормалата на лицето: към трасето (−side·n); гърбът — обратно. Taken
        // from the board's own chord, so a board on a tight corner is lit as
        // it stands, not as the nearest centreline row would have it.
        const chord = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const fnx = (side * (b.z - a.z)) / chord;
        const fnz = (-side * (b.x - a.x)) / chord;

        const col = index % ATLAS_COLS;
        const rowA = Math.floor(index / ATLAS_COLS);
        // The viewer looks at the face along side·n, so their right hand points
        // along −side·t (n = t × up): on side > 0 a → b runs to their left and
        // u has to run against it, or the text reads mirrored.
        const left = col / ATLAS_COLS + PAD_U;
        const right = (col + 1) / ATLAS_COLS - PAD_U;
        const u0 = side > 0 ? right : left;
        const u1 = side > 0 ? left : right;
        const v1 = 1 - rowA / ATLAS_ROWS - PAD_V;
        const v0 = 1 - (rowA + 1) / ATLAS_ROWS + PAD_V;

        const base = p * 8;
        const corners = [
            [a, 0, u0, v0],
            [b, 0, u1, v0],
            [b, height, u1, v1],
            [a, height, u0, v1],
        ];
        for (let k = 0; k < 4; k++) {
            const [c, lift, u, v] = corners[k];
            for (const [slotIndex, uu, vv, sign] of [
                [base + k, u, v, 1],
                [base + 4 + k, k === 0 || k === 3 ? bu0 : bu1, k < 2 ? bv0 : bv1, -1],
            ]) {
                positions[slotIndex * 3] = c.x;
                positions[slotIndex * 3 + 1] = c.y + lift;
                positions[slotIndex * 3 + 2] = c.z;
                normals[slotIndex * 3] = fnx * sign;
                normals[slotIndex * 3 + 2] = fnz * sign;
                uvs[slotIndex * 2] = uu;
                uvs[slotIndex * 2 + 1] = vv;
                lateral[slotIndex] = c.offset ?? 0;
                along[slotIndex] = c.meters ?? 0;
                halfW[slotIndex] = c.half ?? 0;
            }
        }

        // Навивка: (v1−v0)×(v3−v0) = (b−a)×up = +n; лицето е −side·n, затова
        // при side>0 редът се обръща. Гърбът — обратно.
        const t = p * 12;
        const front = side > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
        for (let k = 0; k < 6; k++) {
            indices[t + k] = base + front[k];
            indices[t + 6 + k] = base + 4 + front[(6 - k) % 6];
        }
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 8 * 3).fill(1), 3));
    geometry.setAttribute('aLateral', new THREE.BufferAttribute(lateral, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(halfW, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();

    return geometry;
}

/**
 * @typedef {{x: number, y: number, z: number, offset?: number, meters?: number, half?: number}} BoardCorner
 */

/**
 * @typedef {[number[], number[]]} Banner A band of boards on a structure: the [x, y, z] of its
 *   bottom-left and bottom-right ends, left and right as its viewer sees them
 */

/**
 * A footbridge band: about 5 m boards (the atlas aspect) from `a` to `b`,
 * the bottom edge as its viewer sees it, left to right; brand panels only.
 *
 * @param {Banner} banner
 * @returns {THREE.BufferGeometry}
 */
function bannerGeometry([a, b]) {
    const boards = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[2] - a[2]) / 5));
    const corner = (t) => ({ x: a[0] + (b[0] - a[0]) * t, y: a[1], z: a[2] + (b[2] - a[2]) * t });

    return boardsGeometry(
        Array.from({ length: boards }, (_, k) => ({ a: corner(k / boards), b: corner((k + 1) / boards), side: -1, index: BAND_PANELS[k % BAND_PANELS.length] })),
        0.9
    );
}

// ── Атласът ──────────────────────────────────────────────────────────────

/**
 * 16-те панела на атласа (8×2). Индекси 0..11 марки, 12..14 мотиви, 15 гръб.
 *
 * @param {object} options
 * @returns {THREE.CanvasTexture}
 */
function makeAtlas(options) {
    const w = ATLAS_COLS * PANEL_PX_W;
    const h = ATLAS_ROWS * PANEL_PX_H;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const specs = panelSpecs(options);
    for (let index = 0; index < ATLAS_COLS * ATLAS_ROWS; index++) {
        const x = (index % ATLAS_COLS) * PANEL_PX_W;
        const y = Math.floor(index / ATLAS_COLS) * PANEL_PX_H;
        drawPanel(ctx, x, y, specs[index] ?? specs[specs.length - 1]);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.anisotropy = Math.max(1, options.maxAniso ?? 1);

    return texture;
}

/**
 * Описанията на 16-те панела: нашите „спонсорски" бордове (Падок• с
 * червената точка от логото, padok.bg, ПРОГНОЗИ), географското име на
 * пистата, български трикольор, две състезателни фрази, мотиви и гръб.
 * The dot never sits on a red background.
 *
 * @param {object} options
 * @returns {Array<object>}
 */
function panelSpecs(options) {
    const name = circuitNameBg(options.slug);
    const [brand, site, league] = BRAND_WORDS;
    const text = (words, bg, fg, dot = false) => ({ kind: 'text', text: words, bg, fg, dot });

    const specs = [
        text(brand, '#141518', '#f2f2f2', true),
        text(site, ACCENT_RED, '#ffffff'),
        text(league, '#f2f2f2', '#141518'),
        text(name, '#14213d', '#ffffff'),
        { kind: 'tricolour' },
        text(brand, '#f2f2f2', '#141518', true),
        text(site, '#141518', '#f2f2f2'),
        text(league, ACCENT_RED, '#ffffff'),
        text(name, '#ffffff', ACCENT_RED),
        text(brand, '#14213d', '#ffffff', true),
        text('БЪРЗА ОБИКОЛКА', '#2470b8', '#ffffff'),
        text('ЧИСТА ЛИНИЯ', '#e0a83a', '#141518'),
    ];
    specs.push({ kind: 'stripes', bg: '#f2f2f2', fg: ACCENT_RED });
    specs.push({ kind: 'chevrons', bg: '#141518', fg: '#f2f2f2' });
    specs.push({ kind: 'checker', bg: '#f2f2f2', fg: '#141518' });
    specs.push({ kind: 'plain', bg: '#5a5d63' });

    return specs;
}

/**
 * Рисува един панел 512×96 на дадено място в атласа.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {object} spec
 */
function drawPanel(ctx, x, y, spec) {
    const w = PANEL_PX_W;
    const h = PANEL_PX_H;

    if (spec.kind === 'tricolour') {
        // Bulgaria: white, green, red in equal horizontal bands.
        ['#ffffff', '#00966e', '#d62612'].forEach((colour, band) => {
            ctx.fillStyle = colour;
            ctx.fillRect(x, y + (band * h) / 3, w, h / 3);
        });
        return;
    }

    ctx.fillStyle = spec.bg;
    ctx.fillRect(x, y, w, h);

    if (spec.kind === 'plain') {
        return;
    }

    if (spec.kind === 'stripes') {
        ctx.fillStyle = spec.fg;
        for (let s = -h; s < w + h; s += 64) {
            ctx.beginPath();
            ctx.moveTo(x + s, y + h);
            ctx.lineTo(x + s + 32, y + h);
            ctx.lineTo(x + s + 32 + h, y);
            ctx.lineTo(x + s + h, y);
            ctx.closePath();
            ctx.fill();
        }
        return;
    }

    if (spec.kind === 'chevrons') {
        ctx.strokeStyle = spec.fg;
        ctx.lineWidth = 10;
        for (let s = 0; s < w + h; s += 56) {
            ctx.beginPath();
            ctx.moveTo(x + s - h / 2, y + 8);
            ctx.lineTo(x + s, y + h / 2);
            ctx.lineTo(x + s - h / 2, y + h - 8);
            ctx.stroke();
        }
        return;
    }

    if (spec.kind === 'checker') {
        ctx.fillStyle = spec.fg;
        const cell = h / 2;
        for (let cx = 0; cx < w / cell; cx++) {
            for (let cy = 0; cy < 2; cy++) {
                if ((cx + cy) % 2 === 0) {
                    ctx.fillRect(x + cx * cell, y + cy * cell, cell, cell);
                }
            }
        }
        return;
    }

    // Текст: побира се в 86 % от ширината, максимум 64 px височина.
    ctx.fillStyle = spec.fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let fontSize = 64;
    ctx.font = `bold ${fontSize}px sans-serif`;
    const measured = ctx.measureText(spec.text).width || 1;
    const maxWidth = w * (spec.dot ? 0.78 : 0.86);
    if (measured > maxWidth) {
        fontSize = Math.max(28, Math.floor((fontSize * maxWidth) / measured));
        ctx.font = `bold ${fontSize}px sans-serif`;
    }
    const textWidth = ctx.measureText(spec.text).width || 1;
    const cx = x + w / 2 - (spec.dot ? 10 : 0);
    ctx.fillText(spec.text, cx, y + h / 2 + 2);

    if (spec.dot) {
        // Червената точка от логото, след името.
        ctx.fillStyle = ACCENT_RED;
        ctx.beginPath();
        ctx.arc(cx + textWidth / 2 + 18, y + h / 2 + fontSize * 0.28, fontSize * 0.14, 0, Math.PI * 2);
        ctx.fill();
    }
}

// ── Дребни помощници ─────────────────────────────────────────────────────

/**
 * Детерминиран шум в [0,1) от число (същият като в decor.js/mesh.js).
 *
 * @param {number} n
 * @returns {number}
 */
function hashNoise(n) {
    const x = Math.sin(n * 12.9898) * 43758.5453;

    return x - Math.floor(x);
}

/**
 * FNV-1a хеш на низ — семе от slug-а, за да е разпределението на марките
 * различно на всяка писта, но еднакво при всяко зареждане.
 *
 * @param {string} value
 * @returns {number}
 */
function hashString(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
}
