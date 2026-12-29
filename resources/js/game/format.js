/**
 * Форматиране на времена. Отделено от Game.js нарочно: този модул няма
 * зависимост от three.js, така че страницата може да го импортва статично,
 * без да влачи 3D двигателя в основния бъндъл (и без да гърми при SSR).
 */

import { bgGap } from './bgFormat.js';

/**
 * Форматира време в м:сс.ххх — както изглежда в тайминга на Формула 1.
 *
 * @param {number|null|undefined} seconds
 * @returns {string}
 */
export function formatLapTime(seconds) {
    if (seconds === null || seconds === undefined) {
        return '--:--.---';
    }

    const minutes = Math.floor(seconds / 60);
    const rest = seconds - minutes * 60;

    return `${minutes}:${rest.toFixed(3).padStart(6, '0')}`;
}

/**
 * Разлика спрямо еталон, със знак: „−0,284" / „+1,902" (bgFormat.js).
 *
 * @param {number|null|undefined} seconds
 * @param {number|null|undefined} reference
 * @returns {string|null}
 */
export function formatDelta(seconds, reference) {
    if (seconds === null || seconds === undefined || reference === null || reference === undefined) {
        return null;
    }

    return bgGap((seconds - reference) * 1000, 3);
}

/**
 * Интервал/делта спрямо нулата, както в ТВ кулата: „+0,842". Три знака —
 * тайминга на Формула 1 показва хилядни навсякъде, не стотни.
 *
 * @param {number|null|undefined} seconds
 * @returns {string|null}
 */
export function formatGap(seconds) {
    return formatDelta(seconds, 0);
}

/**
 * Секунди с три знака (сектор/сплит), „—" при липса.
 *
 * @param {number|null|undefined} seconds
 * @returns {string}
 */
export function formatSeconds(seconds) {
    return seconds === null || seconds === undefined ? '—' : seconds.toFixed(3);
}

/**
 * Numeric codes of timingState(), the same numbers as cockpitEvents.js
 * LAP_STATE (NONE, PURPLE, GREEN, YELLOW): the wheel's display and the
 * presentation latches carry them as plain integers.
 */
export const TIMING_STATE_CODE = Object.freeze({ none: 0, purple: 1, green: 2, yellow: 3 });

const isTime = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * The timing colour of a lap or sector time, the rule of the HUD and the
 * wheel alike: purple when there is no record or the time beats it, green
 * when there is no personal best or the time equals or beats it, otherwise
 * yellow. Anything that is not a finite number counts as missing, so a time
 * without a value is 'none' and a missing reference never blocks a colour.
 *
 * @param {number|null|undefined} ms
 * @param {number|null|undefined} recordMs  The track record (fastest of anyone).
 * @param {number|null|undefined} personalMs  The driver's own best.
 * @returns {'purple'|'green'|'yellow'|'none'}
 */
export function timingState(ms, recordMs, personalMs) {
    if (!isTime(ms)) {
        return 'none';
    }
    if (!isTime(recordMs) || ms < recordMs) {
        return 'purple';
    }

    return !isTime(personalMs) || ms <= personalMs ? 'green' : 'yellow';
}

/**
 * timingState() as its integer code (TIMING_STATE_CODE), for per-frame
 * callers that keep numbers only.
 *
 * @param {number|null|undefined} ms
 * @param {number|null|undefined} recordMs
 * @param {number|null|undefined} personalMs
 * @returns {number} 0 none, 1 purple, 2 green, 3 yellow
 */
export function timingStateCode(ms, recordMs, personalMs) {
    if (!isTime(ms)) {
        return TIMING_STATE_CODE.none;
    }
    if (!isTime(recordMs) || ms < recordMs) {
        return TIMING_STATE_CODE.purple;
    }

    return !isTime(personalMs) || ms <= personalMs ? TIMING_STATE_CODE.green : TIMING_STATE_CODE.yellow;
}

/**
 * Кумулативни сплитове (време от старта до края на сектор i) → продължителност
 * на всеки сектор. Секторът е известен само когато е известен и предишният —
 * иначе разликата няма смисъл.
 *
 * @param {Array<number|null|undefined>} splits
 * @param {number} [count]
 * @returns {Array<number|null>}
 */
export function splitDurations(splits, count = 3) {
    const durations = new Array(count).fill(null);
    let previous = 0;

    for (let i = 0; i < count; i++) {
        const split = splits[i];
        if (typeof split !== 'number' || previous === null) {
            previous = null;
            continue;
        }
        durations[i] = Math.max(0, split - previous);
        previous = split;
    }

    return durations;
}
