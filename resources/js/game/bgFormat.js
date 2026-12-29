/**
 * Numbers, units, ordinals and place names as the game writes them in
 * Bulgarian (step 7 W6.9): one place, for the page and for its lazy parts.
 *
 * What a clock shows, a lap, a sector or a race's total, keeps the timing
 * screens' dot (1:32.550, 28.100: format.js). Everything else takes the
 * decimal comma: a difference („−0,214“), an amount of time („0,412 с“), a
 * distance („5,788 км“).
 *
 * The lobby renders on the server first and the browser must print the same
 * text, so nothing here asks Intl: ICU's Bulgarian data is not the same in
 * every engine. Values come in thousandths (milliseconds, metres) and are
 * rounded as whole numbers: 0.15.toFixed(1) is „0.1“.
 *
 * Import-free, and in vite.config.js PAGE_SHARED_GAME_MODULES: the lazy
 * dialogs may take it too, because it is not in the page's own chunk.
 */

/** A thousandth's text with a decimal comma: 5788 → „5,788“, 412 at 2 digits → „0,41“. Halves round away from zero. */
function decimals(thousandths, digits) {
    const whole = String(Math.round(Math.abs(thousandths) / 10 ** (3 - digits))).padStart(digits + 1, '0');
    return `${whole.slice(0, -digits)},${whole.slice(-digits)}`;
}

/**
 * A distance in kilometres, to the metre: 5788 → „5,788“. The unit is the
 * caller's („км“ often stands in an element of its own).
 *
 * @param {number} metres
 * @returns {string}
 */
export const bgKilometres = (metres) => decimals(metres, 3);

/**
 * A difference with its sign: −214 → „−0,214“. The minus is U+2212, as in
 * format.js; what rounds to zero is „±0,0“.
 *
 * @param {number} ms
 * @param {1|2|3} digits
 * @returns {string}
 */
export function bgGap(ms, digits) {
    const text = decimals(ms, digits);
    return (/[1-9]/.test(text) ? (ms < 0 ? '−' : '+') : '±') + text;
}

/**
 * An amount of seconds, whichever sign `ms` has: 412 → „0,412 с“. The
 * Cyrillic „с“ hangs on a no-break space, so it never starts a line.
 *
 * @param {number} ms
 * @param {1|2|3} digits
 * @returns {string}
 */
export const bgSeconds = (ms, digits) => `${decimals(ms, digits)}\u00a0с`;

/**
 * A difference in seconds: −400 → „−0,4 с“.
 *
 * @param {number} ms
 * @param {1|2|3} digits
 * @returns {string}
 */
export const bgSignedSeconds = (ms, digits) => `${bgGap(ms, digits)}\u00a0с`;

/** The endings by the last digit: десето, първо, второ … девето. */
const ORDINAL_ENDINGS = ['о', 'во', 'ро', 'то', 'то', 'о', 'о', 'мо', 'мо', 'о'];

/**
 * A place or a time by its number, in the neuter: „1-во“, „2-ро“, „7-мо“,
 * „11-о“, „21-во“, „100-но“. The ending is the end of the last word („сто и
 * единадесето“), so 11 to 19 have one of their own. app/Support/Ordinal.php
 * writes the masculine.
 *
 * @param {number} number  A whole number from 1.
 * @returns {string}
 */
export function bgOrdinal(number) {
    const teen = Math.floor(number / 10) % 10 === 1;
    return `${number}-${number % 100 === 0 ? 'но' : ORDINAL_ENDINGS[teen ? 0 : number % 10]}`;
}

/**
 * Where the circuits are whose short name (config/game-track-names-bg.php)
 * does not say it. The other names are the town's own.
 */
const PLACES = {
    red_bull_ring: 'Шпилберг',
    interlagos: 'Сао Пауло',
    bahrain: 'Сахир',
    hungaroring: 'Будапеща',
    rodriguez: 'Мексико Сити',
    yas_marina: 'Яс Марина',
};

/**
 * The place to write beside a circuit's Bulgarian name, or null where the
 * name is the place („Монца“, Monza).
 *
 * @param {string} slug
 * @returns {string|null}
 */
export const bgPlace = (slug) => PLACES[slug] ?? null;
