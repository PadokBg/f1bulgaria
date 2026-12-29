/**
 * A race's level and format as the page shows them (step 7 W3.4): the names,
 * the player's grid box, the laps, the board the race is ranked on, and the
 * race a device starts with (LB-8).
 *
 * Page-only and import-free: Game/Index.vue imports it statically, and a
 * module shared with the lazy Game chunk would have to be listed in
 * vite.config.js PAGE_SHARED_GAME_MODULES. race.js keeps the sim's own table
 * (RACE_LEVELS: the grid box, the bots' pace band and how often they defend)
 * and never imports this one; scripts/game/race-levels-selftest.mjs checks
 * that the two agree, and that config/game.php ranks the same six boards.
 */

/**
 * The levels, easiest first (the chooser's order). slot: the player's grid
 * box, 0 = pole, as race.js RACE_LEVELS (Новак P2, Пилот P4, Шампион P6).
 * h: the chooser's hint; its slower / faster / fastest holds on race.js's
 * pace bands (race-levels-selftest checks it).
 */
export const RACE_LEVEL_OPTIONS = Object.freeze([
    Object.freeze({ v: 'novak', l: 'Новак', slot: 1, h: 'От П2, по-бавни съперници' }),
    Object.freeze({ v: 'pilot', l: 'Пилот', slot: 3, h: 'От П4, по-бързи съперници' }),
    Object.freeze({ v: 'champion', l: 'Шампион', slot: 5, h: 'От П6, най-бързите' }),
]);

/** The formats in laps (race.js RACE_FORMAT_LAPS): one lap from the grid, or three. */
export const RACE_FORMAT_OPTIONS = Object.freeze([
    Object.freeze({ v: 1, l: 'Спринт', h: '1 обиколка' }),
    Object.freeze({ v: 3, l: 'Пълно', h: '3 обиколки' }),
]);

/** Rivals on the grid (race.js RACE_OPPONENTS). */
export const RACE_RIVALS = 5;

/**
 * The race from before levels and formats: Шампион · Пълно. A trace without
 * them replays as this, and the server ranks a request that names no board
 * on it.
 */
export const DEFAULT_RACE = Object.freeze({ level: 'champion', laps: 3 });

/**
 * The race a device starts with until the player picks one (LB-8, the
 * lead's call inside "phones can race and finish"): a one-lap Новак race
 * from P2, on a phone and on a desktop. Desktop started at Пилот · Спринт
 * until RACE's keyboard row (LB-A19 item 5): keys finish P6 there, and P2
 * at Новак · Спринт with the steering assist. Йордан may change it; the
 * selftest pins it.
 */
export const FIRST_RACE = Object.freeze({
    phone: Object.freeze({ level: 'novak', laps: 1 }),
    desktop: Object.freeze({ level: 'novak', laps: 1 }),
});

/**
 * The six boards (`{level}-{laps}`), hardest first (LB-7): the order of the
 * server's `race_boards` and of GameWeekPromo's headline board.
 */
export const RACE_BOARD_KEYS = Object.freeze(['champion-3', 'champion-1', 'pilot-3', 'pilot-1', 'novak-3', 'novak-1']);

const LEVEL_KEYS = RACE_LEVEL_OPTIONS.map((option) => option.v);
const LAP_COUNTS = RACE_FORMAT_OPTIONS.map((option) => option.v);

/**
 * A level this release knows. Only these exact strings: never a prototype
 * key such as "constructor".
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRaceLevel(value) {
    return typeof value === 'string' && LEVEL_KEYS.includes(value);
}

/**
 * A format this release knows, in laps (the integer itself, never "1").
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRaceLaps(value) {
    return Number.isInteger(value) && LAP_COUNTS.includes(value);
}

/**
 * The race the next „Карай“ drives: the player's last pick (the settings
 * remember both parts), else the device's first race. A part that is
 * missing or unknown (an older save, junk) falls back on its own.
 *
 * @param {{isMobile?: boolean, remembered?: {level?: unknown, laps?: unknown}|null}} [options]
 * @returns {{level: string, laps: number}}
 */
export function raceChoiceFor({ isMobile = false, remembered = null } = {}) {
    const first = FIRST_RACE[isMobile === true ? 'phone' : 'desktop'];
    const level = isRaceLevel(remembered?.level) ? remembered.level : first.level;
    const laps = isRaceLaps(remembered?.laps) ? remembered.laps : first.laps;
    return { level, laps };
}

/**
 * The board key of a race („novak-1“); an unknown race is the default board.
 *
 * @param {{level?: unknown, laps?: unknown}|null} race
 * @returns {string}
 */
export function boardKeyOf(race) {
    const level = isRaceLevel(race?.level) ? race.level : DEFAULT_RACE.level;
    const laps = isRaceLaps(race?.laps) ? race.laps : DEFAULT_RACE.laps;
    return `${level}-${laps}`;
}

/**
 * A board key back to its race („pilot-3“ → {level: 'pilot', laps: 3}), or
 * null for anything else (a link's `board=` parameter is untrusted).
 *
 * @param {unknown} key
 * @returns {{level: string, laps: number}|null}
 */
export function readBoardKey(key) {
    if (typeof key !== 'string' || !RACE_BOARD_KEYS.includes(key)) {
        return null;
    }
    const cut = key.lastIndexOf('-');
    return { level: key.slice(0, cut), laps: Number(key.slice(cut + 1)) };
}

/**
 * „Новак“, „Пилот“, „Шампион“ (the default race's level for anything else).
 *
 * @param {unknown} level
 * @returns {string}
 */
export function levelName(level) {
    return optionFor(RACE_LEVEL_OPTIONS, level, DEFAULT_RACE.level).l;
}

/**
 * „Спринт“ or „Пълно“.
 *
 * @param {unknown} laps
 * @returns {string}
 */
export function formatName(laps) {
    return optionFor(RACE_FORMAT_OPTIONS, laps, DEFAULT_RACE.laps).l;
}

/**
 * The player's grid position at a level: 2, 4 or 6 (P2 / P4 / P6).
 *
 * @param {unknown} level
 * @returns {number}
 */
export function gridPosition(level) {
    return optionFor(RACE_LEVEL_OPTIONS, level, DEFAULT_RACE.level).slot + 1;
}

/**
 * „1 обиколка“, „3 обиколки“: the Bulgarian singular for one. Any positive
 * whole number (a running race's telemetry), the default race's for junk.
 *
 * @param {unknown} laps
 * @returns {string}
 */
export function lapsPhrase(laps) {
    const count = Number.isInteger(laps) && laps > 0 ? laps : DEFAULT_RACE.laps;
    return `${count} ${count === 1 ? 'обиколка' : 'обиколки'}`;
}

/**
 * The board's name, as the server's `board_label` says it (GameWeekPromo,
 * the home teaser, the Monday post): „Новак, 1 обиколка“.
 *
 * @param {{level?: unknown, laps?: unknown}|null} race
 * @returns {string}
 */
export function raceBoardLabel(race) {
    const { level, laps } = readBoardKey(boardKeyOf(race));
    return `${levelName(level)}, ${lapsPhrase(laps)}`;
}

/**
 * The pre-start's line under the track name in race mode:
 * „Състезание: Новак, 1 обиколка · стартираш от П2“.
 *
 * @param {{level?: unknown, laps?: unknown}|null} race
 * @returns {string}
 */
export function prestartRaceLine(race) {
    const { level } = readBoardKey(boardKeyOf(race));
    return `Състезание: ${raceBoardLabel(race)} · стартираш от П${gridPosition(level)}`;
}

/**
 * The goal beside „Карай“ in race mode, after „Цел:“:
 * „завърши 1 обиколка. Потегли след изгасването на светлините.“
 *
 * @param {{level?: unknown, laps?: unknown}|null} race
 * @returns {string}
 */
export function raceGoalLine(race) {
    const { laps } = readBoardKey(boardKeyOf(race));
    return `завърши ${lapsPhrase(laps)}. Потегли след изгасването на светлините.`;
}

function optionFor(options, value, fallback) {
    return options.find((option) => option.v === value) ?? options.find((option) => option.v === fallback);
}
