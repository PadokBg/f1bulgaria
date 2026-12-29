/**
 * The lobby's and the lap's text for the page: the live split chip
 * („С1 1:04.2 · Цел 0:58.1 (+6,1)“), the invalid-lap reason and the
 * unofficial time line of the close-out; in the lobby, the board's row of
 * Чичо Падок, the season chip („Кръг 18 · 25 окт“), the prediction's lock
 * time, the hotlap toast, the reaction readout and the steering labels.
 *
 * The target is what Game.getTarget() returns: {kind: 'official'|'personal'|
 * 'rival', lapMs, sectorsMs: [s1, s2, s3] | null, name}. The official ghost
 * is „Чичо Падок“ (step 7 W3.6, C6), and „Цел“ stays the label on his
 * number (roadmap W3.6, plan A6.2): the page says his name where it speaks
 * of him (the HUD's „срещу Чичо Падок“, the result's row of his targets, the
 * share). His three targets (Бронз, Сребро, Злато) are lapTiers.js, a lazy
 * module: its chipTarget hands the chip one of them as an official target
 * named by the target. The live splits are the telemetry's cumulative
 * seconds (Game `splits`).
 *
 * Page-only: it imports only the page-shared leaves format.js and
 * bgFormat.js (see vite.config.js) and never reaches Game.js.
 *
 * The lobby renders on the server first (SSR), and the browser must print
 * the same bytes when it hydrates. So dates are Europe/Sofia with the month
 * from a fixed table (ICU's Bulgarian short months differ between engines
 * and carry a dot), and nothing is relative to now („остават 3 дни“): the
 * two clocks differ.
 */

import { bgGap, bgSeconds } from './bgFormat.js';
import { formatLapTime } from './format.js';

/** The official ghost (owner answer D7-4): Game.getTarget() names it so. */
export const OFFICIAL_GHOST_NAME = 'Чичо Падок';

const SECTOR_LABELS = ['С1', 'С2', 'Обиколка'];
const TARGET_LABELS = Object.freeze({ official: 'Цел', personal: 'Личен' });
const RIVAL_FALLBACK = 'Съперник';
const NO_TIME = '-:--.-';

/**
 * How a lap was steered (validate-lap.mjs steerClass): a copy of
 * GameLapRecord::STEER_CLASS_LABELS, which GamePageTest compares with it.
 */
export const STEER_LABELS = Object.freeze({
    digital: 'Бутони или клавиши',
    analog: 'Аналогово (геймпад, наклон)',
});

const MONTHS_SHORT = Object.freeze(['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']);
let sofiaClock = null;

/**
 * Cumulative target seconds at the end of S1, S2 and the lap. A missing
 * part (no target, no sector times) is null.
 *
 * @param {{lapMs?: number|null, sectorsMs?: Array<number|null>|null}|null} target
 * @returns {[number|null, number|null, number|null]}
 */
export function targetCumulative(target) {
    if (!target) {
        return [null, null, null];
    }
    const sectors = Array.isArray(target.sectorsMs) ? target.sectorsMs : [];
    const s1 = isPositive(sectors[0]) ? sectors[0] : null;
    const s2 = isPositive(sectors[1]) ? sectors[1] : null;
    const s3 = isPositive(sectors[2]) ? sectors[2] : null;
    const lapMs = isPositive(target.lapMs) ? target.lapMs : s1 !== null && s2 !== null && s3 !== null ? s1 + s2 + s3 : null;

    return [
        s1 === null ? null : s1 / 1000,
        s1 === null || s2 === null ? null : (s1 + s2) / 1000,
        lapMs === null ? null : lapMs / 1000,
    ];
}

/**
 * The label on the target's number, on the chip and the result: „Цел“ for
 * the official ghost's own lap (whatever name Game gives him: „Чичо Падок“
 * is said where the page speaks of him, not on the number), one of his
 * targets by its own name („Бронз“: lapTiers.js chipTarget marks it with
 * `tier`), „Личен“ (your own best) or the rival's short name („Иван П.“).
 *
 * @param {{kind?: string, name?: string|null, tier?: string}|null} target
 * @returns {string|null}
 */
export function targetLabel(target) {
    if (!target) {
        return null;
    }
    if (target.kind === 'rival') {
        return nonEmptyName(target.name) ?? RIVAL_FALLBACK;
    }
    if (target.kind === 'personal') {
        return TARGET_LABELS.personal;
    }
    return (typeof target.tier === 'string' ? nonEmptyName(target.name) : null) ?? TARGET_LABELS.official;
}

/**
 * The chip shown for 4 s when a split appears. Both times are cut to
 * tenths the way timing screens cut them (never rounded up), and the delta
 * is the difference of the two shown times, so the chip always adds up.
 * Without a target (race mode, no ghost yet) the target fields are null.
 *
 * @param {number} sectorIndex  0 = S1, 1 = S2, 2 = the whole lap
 * @param {number|null} liveCumulativeSeconds  The player's split
 * @param {object|null} target  Game.getTarget()
 * @returns {{label: string, time: string, targetLabel: string|null,
 *           targetTime: string|null, delta: string|null, ahead: boolean|null,
 *           text: string}|null}  null without a live split
 */
export function splitChip(sectorIndex, liveCumulativeSeconds, target) {
    const label = SECTOR_LABELS[sectorIndex];
    const liveTenths = tenthsOf(liveCumulativeSeconds);
    if (label === undefined || liveTenths === null) {
        return null;
    }
    const time = formatTenths(liveCumulativeSeconds);
    const targetTenths = tenthsOf(targetCumulative(target)[sectorIndex]);
    if (targetTenths === null) {
        return { label, time, targetLabel: null, targetTime: null, delta: null, ahead: null, text: `${label} ${time}` };
    }

    const name = targetLabel(target);
    const targetTime = formatTenthsOf(targetTenths);
    const difference = liveTenths - targetTenths;
    const delta = bgGap(difference * 100, 1);

    return {
        label,
        time,
        targetLabel: name,
        targetTime,
        delta,
        // + is slower (red), − is faster (green); an even split is neither.
        ahead: difference < 0,
        text: `${label} ${time} · ${name} ${targetTime} (${delta})`,
    };
}

/**
 * Why a lap is invalid, from the sim's `invalidation` ({progress, reason}):
 * one cut that gained time ('cut'), small gains past the lap's budget
 * ('limits'), a cut before the line ('start') or, solo, a run-up that
 * turned back before the line for a flying start ('runup', sim.js
 * SOLO_RUNUP).
 *
 * @param {{reason?: 'cut'|'limits'|'start'|'runup', progress?: number}|null} invalidation
 * @returns {string}
 */
export function invalidReasonCopy(invalidation) {
    if (invalidation?.reason === 'cut') {
        const progress = invalidation.progress;
        if (typeof progress !== 'number' || !Number.isFinite(progress)) {
            return 'Срязан завой.';
        }
        // 0% and 100% read like the line itself: a cut is always somewhere in between.
        const percent = Math.min(99, Math.max(1, Math.round(progress * 100)));
        return `Срязан завой при ${percent}% от обиколката.`;
    }
    if (invalidation?.reason === 'limits') {
        // No single corner to name: small gains added up past the lap's budget.
        return 'Твърде много дребни срязвания в тази обиколка.';
    }
    if (invalidation?.reason === 'start') {
        return 'Невалидна от старта: последният завой преди линията е срязан.';
    }
    if (invalidation?.reason === 'runup') {
        return 'Невалидна от старта: преди линията обърна назад.';
    }
    return 'Невалидна обиколка.';
}

/**
 * The close-out line of an invalid lap: „Време 3:12.480 (неофициално) ·
 * Цел 2:43.075“, without the target part when there is no target.
 *
 * @param {number} lapSeconds
 * @param {object|null} target  Game.getTarget()
 * @returns {string}
 */
export function unofficialTimeLine(lapSeconds, target) {
    const line = `Време ${formatLapTime(isFiniteNumber(lapSeconds) ? lapSeconds : null)} (неофициално)`;
    const targetSeconds = targetCumulative(target)[2];
    return targetSeconds === null ? line : `${line} · ${targetLabel(target)} ${formatLapTime(targetSeconds)}`;
}

/**
 * Row 0 of a lap board (step 7 W5-D13): Чичо Падок with the track's official
 * target, tagged „Цел“ where the real rows have their rank, so they keep
 * their numbers from 1.
 *
 * @param {number|null|undefined} lapMs  The board's `official.lap_ms`.
 * @returns {{name: string, tag: string, time: string}|null}  null without a target
 */
export function officialBoardRow(lapMs) {
    if (!isPositive(lapMs)) {
        return null;
    }
    return { name: OFFICIAL_GHOST_NAME, tag: TARGET_LABELS.official, time: formatLapTime(lapMs / 1000) };
}

/**
 * The season chip of a lobby track: „Кръг 18 · 25 окт“, the race day in
 * Sofia; „Кръг 18“ without a date; null without a round (the classics and
 * the off-season rotation).
 *
 * @param {{round?: number|null, dateUtc?: string|null}|null} season  A seasonTracks entry.
 * @returns {string|null}
 */
export function seasonChipText(season) {
    const round = season?.round;
    if (!Number.isInteger(round) || round <= 0) {
        return null;
    }
    const day = sofiaTime(season.dateUtc);
    return day === null ? `Кръг ${round}` : `Кръг ${round} · ${day.day} ${MONTHS_SHORT[day.month - 1]}`;
}

/**
 * When a prediction locks, as the home page writes it ('d.m, H:i' in
 * Sofia): „24.10, 16:00“.
 *
 * @param {string|null|undefined} lockAtUtc  ISO 8601
 * @returns {string|null}  null without a valid time
 */
export function lockTimeText(lockAtUtc) {
    const time = sofiaTime(lockAtUtc);
    if (time === null) {
        return null;
    }
    return `${twoDigits(time.day)}.${twoDigits(time.month)}, ${twoDigits(time.hour)}:${twoDigits(time.minute)}`;
}

/**
 * The hotlap toast: the lap's time and its delta, minus (U+2212) when
 * faster, as bgFormat.js bgGap writes it.
 *
 * @param {number|null|undefined} lapMs
 * @param {number|null|undefined} deltaMs  Against the player's best on the track before this lap; null without one.
 * @returns {{time: string, delta: string|null}|null}  null without a lap
 */
export function hotlapToastText(lapMs, deltaMs) {
    if (!isPositive(lapMs)) {
        return null;
    }
    return {
        time: formatLapTime(lapMs / 1000),
        delta: isFiniteNumber(deltaMs) ? bgGap(deltaMs, 3) : null,
    };
}

/**
 * The race start's reaction time in hundredths, with a decimal comma:
 * „Реакция 0,21 с“.
 *
 * @param {number|null|undefined} reactionMs  From the lights going out to the first throttle.
 * @returns {string|null}  null without a positive time
 */
export function reactionText(reactionMs) {
    if (!isPositive(reactionMs)) {
        return null;
    }
    return `Реакция ${bgSeconds(reactionMs, 2)}`;
}

/**
 * The label of a lap's steering class (STEER_LABELS).
 *
 * @param {string|null|undefined} steerClass  'digital' | 'analog' | null
 * @returns {string|null}  null for none or an unknown class
 */
export function steerLabel(steerClass) {
    return steerClass === 'digital' || steerClass === 'analog' ? STEER_LABELS[steerClass] : null;
}

/**
 * m:ss.t, cut (not rounded) to tenths: 64.269 → „1:04.2“, 58.1 → „0:58.1“.
 *
 * @param {number|null|undefined} seconds
 * @returns {string}
 */
export function formatTenths(seconds) {
    const tenths = tenthsOf(seconds);
    return tenths === null ? NO_TIME : formatTenthsOf(tenths);
}

/** Whole tenths of a second, via whole milliseconds so 58.1 stays 581. */
function tenthsOf(seconds) {
    if (!isFiniteNumber(seconds) || seconds < 0) {
        return null;
    }
    return Math.floor(Math.round(seconds * 1000) / 100);
}

function formatTenthsOf(tenths) {
    const minutes = Math.floor(tenths / 600);
    const rest = tenths - minutes * 600;
    const secondsPart = Math.floor(rest / 10);
    return `${minutes}:${String(secondsPart).padStart(2, '0')}.${rest % 10}`;
}

/**
 * The calendar day and clock time of a UTC instant in Sofia, as numbers:
 * only the numbers come from Intl, never its names. null for anything that
 * is not a valid ISO 8601 time.
 *
 * @param {string|null|undefined} utc
 * @returns {{day: number, month: number, hour: number, minute: number}|null}
 */
function sofiaTime(utc) {
    const date = typeof utc === 'string' && utc !== '' ? new Date(utc) : null;
    if (date === null || Number.isNaN(date.getTime())) {
        return null;
    }
    sofiaClock ??= new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Sofia',
        day: 'numeric',
        month: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23',
    });
    const parts = Object.fromEntries(sofiaClock.formatToParts(date).map((part) => [part.type, Number(part.value)]));
    // Midnight stays 0: hour12: false once printed 24 in some engines.
    return { day: parts.day, month: parts.month, hour: parts.hour % 24, minute: parts.minute };
}

function twoDigits(value) {
    return String(value).padStart(2, '0');
}

function nonEmptyName(name) {
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function isPositive(value) {
    return isFiniteNumber(value) && value > 0;
}
