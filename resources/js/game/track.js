/**
 * Превръща метричните данни на пистата (public/game-tracks/*.json) в структура,
 * годна за физика и за генериране на 3D мрежа.
 *
 * Точките идват равномерно разпределени (spacing метра по хоризонтала),
 * затворен цикъл, като последната НЕ повтаря първата — всички индекси се
 * wrap-ват по модул.
 *
 * Тангентите и нормалите са ХОРИЗОНТАЛНИ (в XZ равнината). Наклонът живее
 * отделно, в `gradient`. Това е нарочно: физиката работи в две измерения с
 * посока и скорост, а височината влиза само през гравитацията. Опростява
 * симулацията, без да отнема нищо от усещането — колата и без това не се
 * отделя от асфалта.
 *
 * ОРИЕНТАЦИЯ: данните идват в географски координати (x = изток, z = север).
 * three.js е дясноориентирана с y нагоре, така че северът трябва да е -z —
 * иначе светът се рендерира ОГЛЕДАЛНО и Parabolica става ляв завой. Затова
 * тук z се обръща веднъж при зареждане (точки И ориентири); всичко надолу по
 * веригата (тангенти, нормали, кривина, мешове) се извежда от обърнатите
 * координати и е коректно от само себе си.
 */

import { dtan } from './dmath.js';

/** Праг на кривина (1/m), над който завоят получава керб. */
const KERB_CURVATURE = 0.008;

/** Колко пъти да се изглади кривината. Второто производно на GPS данни е шумно. */
const CURVATURE_SMOOTHING_PASSES = 4;

/**
 * Изглаждане на ВЕРТИКАЛНАТА кривина (производната на наклона). Профилът
 * идва от 30 m DEM с клампнат наклон (max_slope) — суровата производна има
 * фалшиви „гърбици" на всеки 50–100 m дори на равната Монца. 48 паса
 * (σ ≈ 23 m) свалят шума на Монца/Силвърстоун/Бахрейн под мъртвата зона на
 * симулацията (sim.js), а Раидийон/Ео Руж (промяна на наклона 0.15–0.18 за
 * ~60 m) остават над нея. Измерено с всичките 24 писти преди избора.
 */
const VERT_CURV_SMOOTHING_PASSES = 48;

/** Таван на |вертикалната кривина|, 1/m — над него DEM-ът лъже, не релефът. */
const VERT_CURV_MAX = 0.006;

// ── Стени: разстояния от осевата линия, ТОЧНО както ги рисува decor.js ───
// Физиката (sim.js) блъска колата в тях; всяка стойност е огледало на
// офсета в декора, за да няма невидима стена преди видимата или обратно.

/** Мантинелата на градските писти: decor.js buildStreetWalls (half + 1.45). */
const WALL_STREET = 1.45;

/** Пит стената между трасето и лентата: decor.js buildPitComplex (half + 2.1). */
const WALL_PIT = 2.1;

/** Лентата (конвейерът) пред стековете гуми: decor.js buildTyreStacks
 *  (гумите са на half + 8.9, лентата — на half + 8.25 и е първото твърдо). */
const WALL_TYRE_STACK = 8.25;

/** Tecpro блокове (1 m дълбоки, центрирани на half + 8.9): лице на 8.4. */
const WALL_TECPRO = 8.4;

/** Run-off зона без бариера: зад 8-метровия капан (RUNOFF_WIDTH в mesh.js). */
const WALL_RUNOFF = 10;

/** Тревата: нищо нарисувано, но коридорът свършва — иначе колата преминава
 *  през трибуни и сгради и „сяда" в тях до принудителното връщане. */
const WALL_GRASS = 6;

/** Мантинелата на градската писта заобикаля питовете по външния ръб на
 *  лентата + този марж (decor.js buildStreetWalls pitFn). */
const PIT_LANE_OUTER_MARGIN = 0.9;

/** Максимална промяна на стената между два реда (4 m), м. Рязка стъпка
 *  (край на пит стена, край на стекове) би телепортирала колата странично —
 *  ограничителят я превръща във фуния под ~4°. */
const WALL_RAMP_PER_ROW = 0.3;

/**
 * @typedef {object} Track
 * @property {string} slug
 * @property {string} name
 * @property {number} length      Дължина на обиколката в метри
 * @property {number} width       Ширина на трасето в метри
 * @property {number} spacing     Хоризонтално разстояние между съседни точки
 * @property {Float32Array} xs
 * @property {Float32Array} ys    Височина в метри
 * @property {Float32Array} zs
 * @property {Float32Array} tx    Хоризонтална тангента X (единичен вектор)
 * @property {Float32Array} tz
 * @property {Float32Array} nx    Хоризонтална нормала X (надясно спрямо посоката)
 * @property {Float32Array} nz
 * @property {Float32Array} gradient   dy/ds по посоката на движение
 * @property {Float32Array} curvature  Знакова кривина, 1/m (+ = десен завой,
 *                                     т.е. завой към страната на нормалата)
 * @property {Float32Array} halfWidths Полуширина на трасето за всяка точка —
 *                                     базовата, наслоена с widthProfile от
 *                                     конфига на пистата (фунията на Монца Т1,
 *                                     тясната среда на Зандвоорт)
 * @property {Float32Array} bankSlope  Напречен наклон tan(ъгъл) със знак:
 *                                     y на повърхността = y - offset·bankSlope
 *                                     (вътрешният ръб на банкиран завой е
 *                                     по-ниско). Ненулев само в banking
 *                                     диапазоните от конфига.
 * @property {Float32Array} raceOffset Състезателната линия: страничен офсет
 *                                     от осевата линия (по нормалата) за
 *                                     всяка точка — широк вход, апекс, широк
 *                                     изход. Ползват я ботовете и декорът.
 * @property {Float32Array} raceCurv   Кривина НА линията (не на осевата) —
 *                                     по нея ботовете мерят колко бързо се
 *                                     минава завоят.
 * @property {Float32Array} vertCurv   Вертикална кривина d(gradient)/ds, 1/m,
 *                                     изгладена: + = компресия (дъно), − =
 *                                     било (връх). Физиката товари/олекотява
 *                                     колата с v²·vertCurv/g.
 * @property {Float32Array} wallRight  Разстояние от осевата до стената откъм
 *                                     нормалата (+, надясно), м — мантинела,
 *                                     пит стена, стекове гуми или краят на
 *                                     коридора в тревата. Огледало на decor.js.
 * @property {Float32Array} wallLeft   Същото откъм −нормалата (наляво).
 * @property {{sign: number, from: number, to: number, taper: number,
 *            wallFrom: number, wallTo: number, half: number,
 *            laneInner: number, laneOuter: number}|null} pitLane
 *                                     Разположението на пит комплекса по
 *                                     редове (същата логика като decor.js
 *                                     buildPitComplex); null = няма права.
 * @property {number} count
 * @property {number} elevationRange
 */

/**
 * @param {object} data Съдържанието на {slug}.json
 * @param {object} [style] Визуалната идентичност (circuits.js) — оттам идват
 *        widthProfile и banking. Детерминирани от конфига → бъдещият сървърен
 *        replay ги възпроизвежда 1:1.
 * @returns {Track}
 */
export function prepareTrack(data, style = null) {
    const count = data.points.length;
    const spacing = data.spacing;

    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const zs = new Float32Array(count);

    for (let i = 0; i < count; i++) {
        const p = data.points[i];
        xs[i] = p[0];
        // Търпим и стария двумерен формат [x, z] — тогава трасето е плоско.
        ys[i] = p.length > 2 ? p[1] : 0;
        // Север (z в данните) → -z в three.js — виж бележката за ориентацията.
        zs[i] = -(p.length > 2 ? p[2] : p[1]);
    }

    const tx = new Float32Array(count);
    const tz = new Float32Array(count);
    const nx = new Float32Array(count);
    const nz = new Float32Array(count);
    const gradient = new Float32Array(count);
    let curvature = new Float32Array(count);

    for (let i = 0; i < count; i++) {
        const prev = (i - 1 + count) % count;
        const next = (i + 1) % count;

        // Централна разлика — точките са равноотдалечени, така че знаменателят
        // е константа и се съкращава при нормализирането.
        let dx = xs[next] - xs[prev];
        let dz = zs[next] - zs[prev];
        // √(x² + y²), not Math.hypot: hypot is not correctly rounded and
        // differs between engines (the sim must be bit-exact, see sim.js).
        const len = Math.sqrt(dx * dx + dz * dz) || 1;
        dx /= len;
        dz /= len;

        tx[i] = dx;
        tz[i] = dz;

        // Нормала надясно спрямо посоката на движение (XZ равнина, Y нагоре,
        // z вече е обърнато). Формулата фиксира ориентацията на (t, n) рамката
        // независимо от данните — затова навивката на мешовете не зависи от нея.
        nx[i] = -dz;
        nz[i] = dx;

        gradient[i] = (ys[next] - ys[prev]) / (2 * spacing);

        // Знакова кривина от първо и второ производно, в хоризонталната равнина.
        const d1x = (xs[next] - xs[prev]) / (2 * spacing);
        const d1z = (zs[next] - zs[prev]) / (2 * spacing);
        const d2x = (xs[next] - 2 * xs[i] + xs[prev]) / (spacing * spacing);
        const d2z = (zs[next] - 2 * zs[i] + zs[prev]) / (spacing * spacing);
        const speedSq = d1x * d1x + d1z * d1z;
        const denom = speedSq * Math.sqrt(speedSq) || 1e-9; // |d1|³ without pow

        curvature[i] = (d1x * d2z - d1z * d2x) / denom;
    }

    for (let pass = 0; pass < CURVATURE_SMOOTHING_PASSES; pass++) {
        curvature = smoothCyclic(curvature);
    }

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i++) {
        if (ys[i] < minY) minY = ys[i];
        if (ys[i] > maxY) maxY = ys[i];
    }

    const halfWidths = buildHalfWidths(count, spacing, data.width / 2, style?.widthProfile ?? []);
    const bankSlope = buildBankSlope(count, spacing, curvature, style?.banking ?? []);

    // Състезателната линия: широк вход → апекс → широк изход. Смята се ТУК
    // (не офлайн), за да е една и съща за браузъра, ботовете и Node скриптовете
    // без допълнителна pipeline стъпка. 24–42 стъпки с лентова система.
    const raceOffset = buildRacingLineOffsets(count, spacing, xs, zs, nx, nz, halfWidths, curvature);
    const raceCurv = buildRaceCurvature(count, spacing, xs, zs, nx, nz, raceOffset);

    const vertCurv = buildVerticalCurvature(count, spacing, gradient);

    const pitLane = pitLaneLayout(count, curvature, halfWidths, style?.pitSide === 'left' ? -1 : 1);
    const walls = buildWallOffsets(count, curvature, halfWidths, pitLane, style);

    return {
        slug: data.slug,
        name: data.name,
        location: data.location,
        length: data.length,
        width: data.width,
        spacing,
        xs,
        ys,
        zs,
        tx,
        tz,
        nx,
        nz,
        gradient,
        curvature,
        halfWidths,
        bankSlope,
        raceOffset,
        raceCurv,
        vertCurv,
        wallRight: walls.right,
        wallLeft: walls.left,
        pitLane,
        count,
        elevationRange: maxY - minY,
        // Реални контури от OpenStreetMap (ODbL) — виж game:fetch-landmarks.
        landmarks: flipLandmarks(data.landmarks ?? null),
    };
}

/**
 * Вертикалната кривина: централна разлика на наклона, изгладена и клампната.
 * Знак: наклонът расте (дъно на долина, Ео Руж) → +, пада (било, върхът на
 * Раидийон) → −.
 *
 * @param {number} count
 * @param {number} spacing
 * @param {Float32Array} gradient
 * @returns {Float32Array}
 */
function buildVerticalCurvature(count, spacing, gradient) {
    let curv = new Float32Array(count);

    for (let i = 0; i < count; i++) {
        const prev = (i - 1 + count) % count;
        const next = (i + 1) % count;
        curv[i] = (gradient[next] - gradient[prev]) / (2 * spacing);
    }

    for (let pass = 0; pass < VERT_CURV_SMOOTHING_PASSES; pass++) {
        curv = smoothCyclic(curv);
    }

    for (let i = 0; i < count; i++) {
        curv[i] = curv[i] < -VERT_CURV_MAX ? -VERT_CURV_MAX : curv[i] > VERT_CURV_MAX ? VERT_CURV_MAX : curv[i];
    }

    return curv;
}

/**
 * Разположението на пит комплекса по редове — същата аритметика като
 * decor.js (findStartStraight + buildPitComplex), за да съвпадат стените на
 * физиката с нарисуваните. Промяна там = промяна тук.
 *
 * @param {number} count
 * @param {Float32Array} curvature
 * @param {Float32Array} halfWidths
 * @param {number} sign +1 = питовете са откъм нормалата (дясно), −1 = ляво
 * @returns {import('./track.js').Track['pitLane']}
 */
function pitLaneLayout(count, curvature, halfWidths, sign) {
    const limit = Math.min(180, Math.floor(count / 3));

    let back = 0;
    while (back < limit && Math.abs(curvature[(((-back - 1) % count) + count) % count]) < 0.006) {
        back++;
    }

    let forward = 0;
    while (forward < limit && Math.abs(curvature[(forward + 1) % count]) < 0.006) {
        forward++;
    }

    const from = -back + 3;
    const to = forward - 3;
    const span = to - from;

    if (span < 30) {
        return null;
    }

    let half = halfWidths[0];
    for (let r = from; r <= to; r++) {
        half = Math.max(half, halfWidths[((r % count) + count) % count]);
    }

    const taper = Math.min(14, Math.floor(span * 0.2));

    return {
        sign,
        from,
        to,
        taper,
        wallFrom: from + taper + 2,
        wallTo: to - taper - 2,
        half,
        laneInner: half + 4.2,
        laneOuter: half + 10.6,
    };
}

/**
 * Външният ръб на питлейна за даден ред (decor.js buildPitComplex
 * outerOffset, без знака): клин на входа/изхода, пълна ширина по средата.
 *
 * @param {NonNullable<import('./track.js').Track['pitLane']>} pit
 * @param {number} row Ред в координатите на комплекса (може да е отрицателен)
 * @returns {number}
 */
function pitLaneOuterOffset(pit, row) {
    if (row <= pit.from || row >= pit.to) {
        return pit.laneInner;
    }

    const open = Math.min(1, (row - pit.from) / pit.taper, (pit.to - row) / pit.taper);

    return pit.laneInner + (pit.laneOuter - pit.laneInner) * smooth01(open);
}

/**
 * Стените за всеки ред и страна: базата (мантинела на градска писта или
 * краят на тревния коридор), run-off зоните и бариерите им отвън на
 * завоите, пит стената и външният ръб на питлейна. Накрая ограничител на
 * наклона, за да няма стъпала.
 *
 * @param {number} count
 * @param {Float32Array} curvature
 * @param {Float32Array} halfWidths
 * @param {import('./track.js').Track['pitLane']} pitLane
 * @param {{streetWalls?: boolean, runoff?: string}|null} style
 * @returns {{left: Float32Array, right: Float32Array}}
 */
function buildWallOffsets(count, curvature, halfWidths, pitLane, style) {
    const right = new Float32Array(count);
    const left = new Float32Array(count);
    const base = style?.streetWalls === true ? WALL_STREET : WALL_GRASS;

    for (let i = 0; i < count; i++) {
        right[i] = halfWidths[i] + base;
        left[i] = halfWidths[i] + base;
    }

    const setRange = (from, to, side, extra) => {
        const target = side > 0 ? right : left;
        for (let r = from; r <= to; r++) {
            const i = ((r % count) + count) % count;
            target[i] = halfWidths[i] + extra;
        }
    };

    // Run-off зоните и бариерите са от ВЪНШНАТА страна на завоя (−side на
    // кривината) — същите диапазони като decor.js buildRunoffZones /
    // buildTyreStacks / buildTecproBarriers.
    const runoff = style?.runoff ?? 'gravel';
    if (style?.streetWalls !== true && runoff !== 'none') {
        for (const range of curvatureRangesOf(curvature, count, 0.014, 4)) {
            setRange(range.from - 14, range.to + 6, -range.side, WALL_RUNOFF);
        }
        const barrier = runoff === 'asphalt' ? WALL_TECPRO : WALL_TYRE_STACK;
        for (const range of curvatureRangesOf(curvature, count, 0.022, 4)) {
            setRange(range.from - 6, range.to + 6, -range.side, barrier);
        }
    }

    // Пит комплексът: стената между трасето и лентата, а в клиновете на
    // входа/изхода — външният ръб на лентата (там лентата е отворена към
    // трасето, както в реалността).
    if (pitLane !== null) {
        const target = pitLane.sign > 0 ? right : left;
        for (let r = pitLane.from + 1; r < pitLane.to; r++) {
            const i = ((r % count) + count) % count;
            target[i] =
                r >= pitLane.wallFrom && r <= pitLane.wallTo
                    ? pitLane.half + WALL_PIT
                    : pitLaneOuterOffset(pitLane, r) + PIT_LANE_OUTER_MARGIN;
        }
    }

    limitWallSlope(right, count);
    limitWallSlope(left, count);

    return { left, right };
}

/**
 * Ограничител на наклона (цикличен, в двете посоки): всеки ред е най-много
 * WALL_RAMP_PER_ROW по-далеч от съседите си — стъпалата стават фунии.
 *
 * @param {Float32Array} wall
 * @param {number} count
 */
function limitWallSlope(wall, count) {
    // Два пълни обхода стигат: след първия напред+назад всяка стойност е
    // ограничена от най-близкия минимум; вторият покрива wrap-а през 0.
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < count; i++) {
            const prev = (i - 1 + count) % count;
            if (wall[i] > wall[prev] + WALL_RAMP_PER_ROW) {
                wall[i] = wall[prev] + WALL_RAMP_PER_ROW;
            }
        }
        for (let i = count - 1; i >= 0; i--) {
            const next = (i + 1) % count;
            if (wall[i] > wall[next] + WALL_RAMP_PER_ROW) {
                wall[i] = wall[next] + WALL_RAMP_PER_ROW;
            }
        }
    }
}

/**
 * Обръща z на ориентирите — същата трансформация като на точките на трасето
 * (север → -z), за да останат на реалните си места спрямо него.
 *
 * @param {{grandstands?: Array, buildings?: Array, trees?: Array}|null} landmarks
 * @returns {object|null}
 */
function flipLandmarks(landmarks) {
    if (!landmarks) {
        return null;
    }

    const flipRing = (ring) => ring.map(([x, z]) => [x, -z]);

    return {
        grandstands: (landmarks.grandstands ?? []).map(flipRing),
        buildings: (landmarks.buildings ?? []).map(flipRing),
        trees: (landmarks.trees ?? []).map(([x, z, s]) => [x, -z, s]),
    };
}

/**
 * Полуширина за всяка точка: базовата, върху която widthProfile диапазоните
 * се наслагват с плавни ~60 m преходи (иначе трасето прави стъпало).
 *
 * @param {number} count
 * @param {number} spacing
 * @param {number} baseHalf
 * @param {Array<{from: number, to: number, width: number}>} profile Метри по обиколката
 * @returns {Float32Array}
 */
function buildHalfWidths(count, spacing, baseHalf, profile) {
    const halves = new Float32Array(count).fill(baseHalf);
    const ramp = Math.max(1, Math.round(60 / spacing));

    for (const zone of profile) {
        const from = Math.round(zone.from / spacing);
        const to = Math.round(zone.to / spacing);
        const target = zone.width / 2;

        for (let r = from; r <= to; r++) {
            const i = ((r % count) + count) % count;

            // Рампите са ВЪТРЕ в диапазона — рампа отвъд `to` преливаше
            // разширението на Монца във вече завиващия първи апекс на шикана
            // (клампата по радиуса режеше платното, а кербът оставаше на
            // старата ширина и увисваше). min() покрива и къси зони.
            const w = Math.min(smooth01((r - from) / ramp), smooth01((to - r) / ramp));

            halves[i] = halves[i] + (target - halves[i]) * w;
        }
    }

    return halves;
}

/**
 * Напречният наклон (банкинг) за всяка точка: tan(ъгъла), със знак от
 * кривината в диапазона — вътрешният ръб на завоя е ПО-НИСКО. Рампи ~45 m
 * в двата края, за да не се появява стена от асфалт.
 *
 * @param {number} count
 * @param {number} spacing
 * @param {Float32Array} curvature
 * @param {Array<{from: number, to: number, deg: number}>} banking Метри по обиколката
 * @returns {Float32Array}
 */
function buildBankSlope(count, spacing, curvature, banking) {
    const slope = new Float32Array(count);
    const ramp = Math.max(1, Math.round(45 / spacing));

    for (const zone of banking) {
        const from = Math.round(zone.from / spacing);
        const to = Math.round(zone.to / spacing);

        // Посоката на завоя определя кой ръб пада: усредняваме кривината в
        // сърцевината на диапазона, за да не зависим от локалния шум.
        let sum = 0;
        for (let r = from; r <= to; r++) {
            sum += curvature[((r % count) + count) % count];
        }
        const sign = sum >= 0 ? 1 : -1;
        const magnitude = dtan((zone.deg * Math.PI) / 180) * sign;

        for (let r = from; r <= to; r++) {
            const i = ((r % count) + count) % count;

            // Рампите са вътре в диапазона (виж buildHalfWidths).
            const w = Math.min(smooth01((r - from) / ramp), smooth01((to - r) / ramp));

            slope[i] = magnitude * w;
        }
    }

    return slope;
}

/** Racing line bounds, metres from the road edge: LINE_MARGIN on the inside
 *  of a corner (half a car plus the tracking error at the apex, the W2
 *  line's margin) and LINE_MARGIN_OUTSIDE on its outside and on the
 *  straights, where the wide entry and exit run. The cars arrive there at
 *  speed, braking or on full throttle, and a phone player's taps (the
 *  benches' human driver, scripts/game/lib/human-driver.mjs: 1/8-ladder
 *  keys, a minimum hold, a reaction time) leave the line by 2–3 m: at 1.7 m
 *  the phone drivers needed 20–240 stuck recoveries per 24 laps, nearly all
 *  on the outside; at 3 m they need about what they needed on the W2 line.
 *  "Inside" is the side the centreline turns to over ±LINE_TURN_WINDOW m,
 *  blended in over the first LINE_TURN_FULL rad of that turn. Both grow by
 *  up to LINE_MARGIN_GROWTH with the centreline's curvature ×
 *  LINE_MARGIN_PER_CURVATURE (hairpins); at least LINE_MIN_BOUND either side
 *  of the centreline. */
const LINE_MARGIN = 1.35;
const LINE_MARGIN_OUTSIDE = 3;
const LINE_TURN_WINDOW = 60;
const LINE_TURN_FULL = 0.3;
const LINE_MARGIN_PER_CURVATURE = 14;
const LINE_MARGIN_GROWTH = 1.1;
const LINE_MIN_BOUND = 0.3;

/** Curvature, 1/m, from which the line's weight climbs steeply. */
const LINE_TIGHT_CURVATURE = 0.03;

/** Interior-point steps that take the weights from the current line; the
 *  cap (the 24 circuits stop after 24–42); the stop on the duality gap. */
const LINE_REWEIGHT_STEPS = 12;
const LINE_MAX_STEPS = 80;
const LINE_STOP_GAP = 1e-10;

/** Half-length of the stencil raceCurv is measured over, metres. */
const LINE_CURVATURE_STENCIL = 8;

/**
 * The racing line as a lateral offset from the centreline (along the
 * normal) for every point: a minimum-curvature line inside the road. It
 * minimises Σ w_i·|P_i−1 − 2·P_i + P_i+1|² over the line's points
 * P_i = C_i + e_i·n_i subject to lo_i ≤ e_i ≤ hi_i: the classic wide entry,
 * apex and wide exit, with the largest radius the width allows. (The
 * midpoint relaxation it replaced found the shortest path, a taut string
 * that hugs the inside and turns tighter than the centreline: RBR T3 5.5 vs
 * 12.3 m, so the bots and the official ghost crawled through every hairpin.)
 *
 * The weights come from the line itself during the first
 * LINE_REWEIGHT_STEPS steps: (s/h)³, h = the line's own spacing, makes the
 * sum an integral of curvature along the line (unweighted, a point on the
 * inside of a hairpin, where the points bunch up, costs a fifth of one on
 * the outside and the line stays tight); (1 + (κ/LINE_TIGHT_CURVATURE)²)²
 * presses the peaks down, because a corner's speed is set by its tightest
 * point (the steering lock in autopilot.js cornerLimit), not its average.
 * The weights are then frozen, so the line is the exact minimum for them (a
 * reweighted least-squares point, not of ∫κ² itself): on a perfectly uniform
 * arc it still keeps to the inside bound, while every real corner gets the
 * wide line (raceline-selftest: never tighter than the centreline).
 *
 * Solved by a primal-dual interior-point method on the bounds; each step is
 * one Newton system: the cyclic pentadiagonal Hessian (H_jj, H_j,j±1,
 * H_j,j±2 from the weights and the normals) plus a diagonal. + − × / √ in a
 * fixed order and a fixed stop, so the line is identical in every engine
 * (the server's replay and the track-limits verdict read it).
 *
 * @param {number} count
 * @param {number} spacing
 * @param {Float32Array} xs
 * @param {Float32Array} zs
 * @param {Float32Array} nx
 * @param {Float32Array} nz
 * @param {Float32Array} halfWidths
 * @param {Float32Array} curvature Кривина на осевата — за маржа в острите завои
 * @returns {Float32Array}
 */
function buildRacingLineOffsets(count, spacing, xs, zs, nx, nz, halfWidths, curvature) {
    const n = count;
    const at = (i, k) => (i + k + n) % n;
    const lo = new Float64Array(n);
    const hi = new Float64Array(n);
    const ddx = new Float64Array(n);
    const ddz = new Float64Array(n);
    const w = new Float64Array(n).fill(1);
    const ha = new Float64Array(n);
    const hb = new Float64Array(n);
    const hc = new Float64Array(n);
    const grad = new Float64Array(n);
    const e = new Float64Array(n);
    const z = new Float64Array(n).fill(1);
    const y = new Float64Array(n).fill(1);
    const dz = new Float64Array(n);
    const dy = new Float64Array(n);
    const ma = new Float64Array(n);
    const rhs = new Float64Array(n);
    const de = new Float64Array(n);
    const work = new Float64Array(6 * n);
    // The turn over ±LINE_TURN_WINDOW: a running sum of the curvature.
    const reach = Math.max(1, Math.round(LINE_TURN_WINDOW / spacing));
    let turn = 0;
    for (let k = -reach; k <= reach; k++) {
        turn += curvature[at(0, k)];
    }
    for (let i = 0; i < n; i++) {
        if (i > 0) {
            turn += curvature[at(i, reach)] - curvature[at(i, -reach - 1)];
        }
        ddx[i] = xs[at(i, -1)] - 2 * xs[i] + xs[at(i, 1)];
        ddz[i] = zs[at(i, -1)] - 2 * zs[i] + zs[at(i, 1)];
        const inside =
            LINE_MARGIN_OUTSIDE - (LINE_MARGIN_OUTSIDE - LINE_MARGIN) * Math.min(1, (Math.abs(turn) * spacing) / LINE_TURN_FULL);
        const edge = halfWidths[i] - Math.min(LINE_MARGIN_GROWTH, Math.abs(curvature[i]) * LINE_MARGIN_PER_CURVATURE);
        hi[i] = Math.max(LINE_MIN_BOUND, edge - (turn > 0 ? inside : LINE_MARGIN_OUTSIDE));
        lo[i] = -Math.max(LINE_MIN_BOUND, edge - (turn > 0 ? LINE_MARGIN_OUTSIDE : inside));
    }

    for (let step = 0; step < LINE_MAX_STEPS; step++) {
        if (step <= LINE_REWEIGHT_STEPS) {
            for (let i = 0; i < n && step > 0; i++) {
                const p = at(i, -1);
                const q = at(i, 1);
                const hx = xs[q] + e[q] * nx[q] - xs[p] - e[p] * nx[p];
                const hz = zs[q] + e[q] * nz[q] - zs[p] - e[p] * nz[p];
                const kx = ddx[i] + e[p] * nx[p] - 2 * e[i] * nx[i] + e[q] * nx[q];
                const kz = ddz[i] + e[p] * nz[p] - 2 * e[i] * nz[i] + e[q] * nz[q];
                // h² = a quarter of the chord², κ = |second difference| / h².
                const h2 = (hx * hx + hz * hz) / 4;
                const tight = 1 + (kx * kx + kz * kz) / (h2 * h2 * LINE_TIGHT_CURVATURE * LINE_TIGHT_CURVATURE);
                const ratio = (spacing * spacing) / h2;
                w[i] = ratio * Math.sqrt(ratio) * tight * tight;
            }
            // The Hessian's bands and the gradient at e = 0 (the centreline's
            // own second differences, weighted, differenced again, seen along
            // the normal).
            for (let j = 0; j < n; j++) {
                const p = at(j, -1);
                const q = at(j, 1);
                const r = at(j, 2);
                ha[j] = (w[p] + 4 * w[j] + w[q]) * (nx[j] * nx[j] + nz[j] * nz[j]);
                hb[j] = -2 * (w[j] + w[q]) * (nx[j] * nx[q] + nz[j] * nz[q]);
                hc[j] = w[q] * (nx[j] * nx[r] + nz[j] * nz[r]);
                grad[j] =
                    nx[j] * (w[p] * ddx[p] - 2 * w[j] * ddx[j] + w[q] * ddx[q]) +
                    nz[j] * (w[p] * ddz[p] - 2 * w[j] * ddz[j] + w[q] * ddz[q]);
            }
        }

        // Slacks s = e − lo, t = hi − e with their duals z, y; the Newton
        // step towards a tenth of the current gap.
        let gap = 0;
        for (let j = 0; j < n; j++) {
            gap += (e[j] - lo[j]) * z[j] + (hi[j] - e[j]) * y[j];
        }
        gap /= 2 * n;
        if (gap < LINE_STOP_GAP) {
            break;
        }
        const target = gap / 10;
        for (let j = 0; j < n; j++) {
            const s = e[j] - lo[j];
            const t = hi[j] - e[j];
            const p = at(j, -1);
            const p2 = at(j, -2);
            const q = at(j, 1);
            const r = at(j, 2);
            ma[j] = ha[j] + z[j] / s + y[j] / t;
            rhs[j] =
                target / s -
                target / t -
                (ha[j] * e[j] + hb[j] * e[q] + hb[p] * e[p] + hc[j] * e[r] + hc[p2] * e[p2] + grad[j]);
        }
        solveCyclicPentadiagonal(n, ma, hb, hc, rhs, de, work);

        // The longest step that keeps every slack and dual positive (×0.995).
        // A non-finite step (never seen on the 24 circuits) keeps the last line.
        let alpha = 1;
        let sum = 0;
        for (let j = 0; j < n; j++) {
            const s = e[j] - lo[j];
            const t = hi[j] - e[j];
            dz[j] = target / s - z[j] - (z[j] * de[j]) / s;
            dy[j] = target / t - y[j] + (y[j] * de[j]) / t;
            sum += de[j] + dz[j] + dy[j];
            alpha = Math.min(
                alpha,
                de[j] < 0 ? (-0.995 * s) / de[j] : de[j] > 0 ? (0.995 * t) / de[j] : 1,
                dz[j] < 0 ? (-0.995 * z[j]) / dz[j] : 1,
                dy[j] < 0 ? (-0.995 * y[j]) / dy[j] : 1
            );
        }
        if (!(alpha > 0) || !Number.isFinite(sum)) {
            break;
        }
        for (let j = 0; j < n; j++) {
            e[j] += alpha * de[j];
            z[j] += alpha * dz[j];
            y[j] += alpha * dy[j];
        }
    }

    const offsets = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        offsets[i] = e[i] < lo[i] ? lo[i] : e[i] > hi[i] ? hi[i] : e[i];
    }

    return offsets;
}

/**
 * Solves M·x = rhs for a symmetric positive definite cyclic pentadiagonal
 * M: diagonal a, M_j,j+1 = b_j, M_j,j+2 = c_j (indices mod n). The points
 * 0…n−3 are a banded LDLᵀ; the last two close the cycle as a 2×2 border
 * (Schur complement), so the whole solve is O(n) with no pivoting.
 *
 * @param {number} n At least 6
 * @param {Float64Array} a
 * @param {Float64Array} b
 * @param {Float64Array} c
 * @param {Float64Array} rhs
 * @param {Float64Array} x Out
 * @param {Float64Array} work 6·n scratch
 */
function solveCyclicPentadiagonal(n, a, b, c, rhs, x, work) {
    const m = n - 2;
    const d = work.subarray(0, n);
    const l1 = work.subarray(n, 2 * n);
    const l2 = work.subarray(2 * n, 3 * n);
    const z = work.subarray(3 * n, 4 * n);
    const yu = work.subarray(4 * n, 5 * n);
    const yv = work.subarray(5 * n, 6 * n);

    for (let j = 0; j < m; j++) {
        let dj = a[j];
        let bj = b[j];
        if (j > 0) {
            dj -= l1[j - 1] * l1[j - 1] * d[j - 1];
            bj -= l2[j - 1] * l1[j - 1] * d[j - 1];
        }
        if (j > 1) {
            dj -= l2[j - 2] * l2[j - 2] * d[j - 2];
        }
        d[j] = dj;
        l1[j] = j < m - 1 ? bj / dj : 0;
        l2[j] = j < m - 2 ? c[j] / dj : 0;
    }

    // The border's columns in the interior rows: point n−2 couples to rows
    // n−4, n−3 and (through the wrap) 0; point n−1 to n−3, 0 and 1.
    z.fill(0);
    yu.fill(0);
    yv.fill(0);
    for (let j = 0; j < m; j++) {
        z[j] = rhs[j];
    }
    yu[m - 2] = c[n - 4];
    yu[m - 1] = b[n - 3];
    yu[0] += c[n - 2];
    yv[m - 1] = c[n - 3];
    yv[0] += b[n - 1];
    yv[1] += c[n - 1];
    const u0 = yu[0];
    const um2 = yu[m - 2];
    const um1 = yu[m - 1];
    const v0 = yv[0];
    const v1 = yv[1];
    const vm1 = yv[m - 1];
    for (const y of [z, yu, yv]) {
        for (let j = 1; j < m; j++) {
            y[j] -= l1[j - 1] * y[j - 1] + (j > 1 ? l2[j - 2] * y[j - 2] : 0);
        }
        for (let j = 0; j < m; j++) {
            y[j] /= d[j];
        }
        for (let j = m - 2; j >= 0; j--) {
            y[j] -= l1[j] * y[j + 1] + (j < m - 2 ? l2[j] * y[j + 2] : 0);
        }
    }

    const s00 = a[n - 2] - (u0 * yu[0] + um2 * yu[m - 2] + um1 * yu[m - 1]);
    const s01 = b[n - 2] - (u0 * yv[0] + um2 * yv[m - 2] + um1 * yv[m - 1]);
    const s10 = b[n - 2] - (v0 * yu[0] + v1 * yu[1] + vm1 * yu[m - 1]);
    const s11 = a[n - 1] - (v0 * yv[0] + v1 * yv[1] + vm1 * yv[m - 1]);
    const r0 = rhs[n - 2] - (u0 * z[0] + um2 * z[m - 2] + um1 * z[m - 1]);
    const r1 = rhs[n - 1] - (v0 * z[0] + v1 * z[1] + vm1 * z[m - 1]);
    const det = s00 * s11 - s01 * s10;
    const xu = (r0 * s11 - s01 * r1) / det;
    const xv = (s00 * r1 - s10 * r0) / det;

    for (let j = 0; j < m; j++) {
        x[j] = z[j] - yu[j] * xu - yv[j] * xv;
    }
    x[n - 2] = xu;
    x[n - 1] = xv;
}

/**
 * Знакова кривина на състезателната линия: описаната окръжност през точките
 * на ±LINE_CURVATURE_STENCIL m (устойчива на неравното разстояние по
 * офсетнатия път и на шума в GPS данните).
 *
 * @param {number} count
 * @param {number} spacing
 * @param {Float32Array} xs
 * @param {Float32Array} zs
 * @param {Float32Array} nx
 * @param {Float32Array} nz
 * @param {Float32Array} raceOffset
 * @returns {Float32Array}
 */
function buildRaceCurvature(count, spacing, xs, zs, nx, nz, raceOffset) {
    const k = Math.max(1, Math.round(LINE_CURVATURE_STENCIL / spacing));
    const qx = new Float64Array(count);
    const qz = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        qx[i] = xs[i] + raceOffset[i] * nx[i];
        qz[i] = zs[i] + raceOffset[i] * nz[i];
    }

    const curv = new Float32Array(count);
    for (let i = 0; i < count; i++) {
        const p = (i - k + count) % count;
        const n = (i + k) % count;

        const abx = qx[i] - qx[p];
        const abz = qz[i] - qz[p];
        const bcx = qx[n] - qx[i];
        const bcz = qz[n] - qz[i];
        const acx = qx[n] - qx[p];
        const acz = qz[n] - qz[p];

        const cross = abx * bcz - abz * bcx; // 2·площ със знак
        const denom =
            Math.sqrt(abx * abx + abz * abz) *
                Math.sqrt(bcx * bcx + bcz * bcz) *
                Math.sqrt(acx * acx + acz * acz) || 1e-9;

        curv[i] = (2 * cross) / denom;
    }

    return curv;
}

/** Плавна S-крива върху [0,1]. */
function smooth01(v) {
    const t = v < 0 ? 0 : v > 1 ? 1 : v;

    return t * t * (3 - 2 * t);
}

/**
 * Плъзгащо средно по 3 съседни стойности, с wrap в двата края.
 *
 * @param {Float32Array} values
 * @returns {Float32Array}
 */
function smoothCyclic(values) {
    const n = values.length;
    const out = new Float32Array(n);

    for (let i = 0; i < n; i++) {
        out[i] = (values[(i - 1 + n) % n] + values[i] + values[(i + 1) % n]) / 3;
    }

    return out;
}

/**
 * Проектира световна позиция върху осевата линия на пистата.
 *
 * Търси локално около `hint` — колата се движи непрекъснато, така че между
 * два кадъра индексът се мести с шепа позиции. Без hint (или при рестарт)
 * се минава глобално.
 *
 * @param {Track} track
 * @param {number} x
 * @param {number} z
 * @param {number|null} hint Последният известен индекс
 * @returns {{index: number, lateral: number, distance: number, height: number, gradient: number}}
 *          lateral: отместване от осевата линия в метри (+ = към нормалата, надясно)
 *          distance: изминато разстояние по обиколката в метри
 *          height: височина на асфалта под тази позиция
 */
export function projectOnTrack(track, x, z, hint = null, out = {}) {
    const { xs, zs, count } = track;

    let bestIndex = 0;
    let bestDistSq = Infinity;

    // Прозорецът трябва да покрива преместването за стъпка (~0.8 m при 92 m/s и
    // 1/120 s, т.е. под една точка), но да е ТЕСЕН: на стръмен хеърпин трасето
    // минава близо до себе си на различна височина. Широк прозорец (40) караше
    // проекцията да „прескача" на другата страна → колата взимаше грешната
    // височина и потъваше. 10 точки (40 m) е достатъчен резерв срещу лаг, без
    // да стига до отсрещния клон на завоя.
    const window = 10;
    const start = hint === null ? 0 : hint - window;
    const end = hint === null ? count : hint + window;

    // The row walks with k and wraps at the end of the lap: the same rows in
    // the same order as ((k % count) + count) % count, without two integer
    // divisions per row (three projections per car per sim tick).
    let i = ((start % count) + count) % count;
    for (let k = start; k < end; k++) {
        const dx = x - xs[i];
        const dz = z - zs[i];
        const distSq = dx * dx + dz * dz;

        if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIndex = i;
        }
        i = i === count - 1 ? 0 : i + 1;
    }

    // Отместването се мери спрямо нормалата в намерената точка.
    const dx = x - xs[bestIndex];
    const dz = z - zs[bestIndex];
    const lateral = dx * track.nx[bestIndex] + dz * track.nz[bestIndex];

    // Проекция върху тангентата — дава подпозиционна точност между две точки,
    // без която таймерът на сектор би скачал на стъпки от `spacing`.
    const along = dx * track.tx[bestIndex] + dz * track.tz[bestIndex];

    // Мутираме подадения обект (по подразбиране нов) — извикваме на всяка
    // физична стъпка, затова caller-ът подава постоянен обект без алокация/кадър.
    out.index = bestIndex;
    out.lateral = lateral;
    out.along = along;
    out.distance = bestIndex * track.spacing + along;
    out.height = heightAt(track, bestIndex, along);
    out.gradient = track.gradient[bestIndex];

    return out;
}

/**
 * Височина на асфалта на `along` метра след точка `index`.
 *
 * Интерполира между съседните точки — без това колата се качва на стъпала от
 * по 4 метра и на всеки праг подскача.
 *
 * @param {Track} track
 * @param {number} index
 * @param {number} along
 * @returns {number}
 */
export function heightAt(track, index, along) {
    const { ys, spacing, count } = track;

    // `along` може да е отрицателно, когато позицията е малко преди точката.
    const steps = along / spacing;
    const base = Math.floor(steps);
    const t = steps - base;

    const row = (((index + base) % count) + count) % count;
    const a = ys[row];
    const b = ys[row === count - 1 ? 0 : row + 1];

    return a + (b - a) * t;
}

/**
 * Напречният наклон на `along` метра след точка `index`, интерполиран между
 * съседните точки — по същата причина като heightAt: стъпаловидният bank по
 * рампите на банкинга местеше колата с ~26 cm на всяко прекосяване на ред.
 *
 * @param {Track} track
 * @param {number} index
 * @param {number} along
 * @returns {number}
 */
export function bankAt(track, index, along) {
    const { bankSlope, spacing, count } = track;

    const steps = along / spacing;
    const base = Math.floor(steps);
    const t = steps - base;

    const row = (((index + base) % count) + count) % count;
    const a = bankSlope[row];
    const b = bankSlope[row === count - 1 ? 0 : row + 1];

    return a + (b - a) * t;
}

/**
 * Диапазони с |кривина| над праг — суровината за чакъл/табели/гуми в decor,
 * за run-off физиката и за стените. Живее тук (най-долният слой), за да
 * няма three.js по веригата; sim.js я преизнася за decor/mesh.
 *
 * @param {Track} track
 * @param {number} minCurv
 * @param {number} minLen
 * @returns {Array<{from: number, to: number, side: number, peak: number}>}
 */
export function curvatureRanges(track, minCurv, minLen) {
    return curvatureRangesOf(track.curvature, track.count, minCurv, minLen);
}

/**
 * @param {Float32Array} curvature
 * @param {number} count
 * @param {number} minCurv
 * @param {number} minLen
 * @returns {Array<{from: number, to: number, side: number, peak: number}>}
 */
function curvatureRangesOf(curvature, count, minCurv, minLen) {
    const ranges = [];
    let current = null;

    for (let i = 0; i < count; i++) {
        const k = curvature[i];
        const side = k > minCurv ? 1 : k < -minCurv ? -1 : 0;

        if (side === 0) {
            if (current) {
                ranges.push(current);
                current = null;
            }
            continue;
        }

        if (current && current.side === side) {
            current.to = i;
            current.peak = Math.max(current.peak, Math.abs(k));
        } else {
            if (current) {
                ranges.push(current);
            }
            current = { from: i, to: i, side, peak: Math.abs(k) };
        }
    }

    if (current) {
        ranges.push(current);
    }

    return ranges.filter((r) => r.to - r.from >= minLen);
}

/**
 * Точките, в които трасето получава керб, като индексни интервали.
 *
 * Кербът е от ВЪТРЕШНАТА страна на завоя (там, където колата реже) —
 * знакът на кривината дава коя страна е това.
 *
 * @param {Track} track
 * @returns {Array<{from: number, to: number, side: number}>} side: +1 по нормалата
 *          (дясно), -1 срещу нея (ляво)
 */
export function findKerbRanges(track) {
    const { curvature, count } = track;
    const ranges = [];

    let current = null;

    for (let i = 0; i < count; i++) {
        const k = curvature[i];
        const side = k > KERB_CURVATURE ? 1 : k < -KERB_CURVATURE ? -1 : 0;

        if (side === 0) {
            if (current) {
                ranges.push(current);
                current = null;
            }
            continue;
        }

        if (current && current.side === side) {
            current.to = i;
        } else {
            if (current) {
                ranges.push(current);
            }
            current = { from: i, to: i, side };
        }
    }

    if (current) {
        ranges.push(current);
    }

    // Ако завоят пресича индекс 0, началото и краят са един и същи керб.
    if (ranges.length > 1) {
        const first = ranges[0];
        const last = ranges[ranges.length - 1];

        if (first.from === 0 && last.to === count - 1 && first.side === last.side) {
            last.to = first.to + count;
            ranges.shift();
        }
    }

    // Много късите отрязъци са шум в кривината, не истински завой.
    return ranges.filter((r) => r.to - r.from >= 3);
}
