/**
 * Чичо Падок's three targets (step 7 W3.6): Бронз, Сребро, Злато, from the
 * official ghost's JSON (C3) as Game.getTarget() hands them over (C6). The
 * ghost on the track drives Сребро, its own lap; a ghost JSON without
 * `tiers` is "Сребро only".
 *
 * Page-side and lazy: GameResultDialog imports it, the page loads it with
 * import() for the split chip and the board's `official` (as it loads
 * shareLinks.js), so it never sits in the page chunk the lobby waits for. A
 * lazy part must not import a module the page chunk holds (GamePageTest), so
 * this imports only the page-shared leaves format.js and bgFormat.js (see
 * vite.config.js); lapTargets.js names a target from the `name` and `tier`
 * chipTarget gives it. Game.js never imports it.
 */

import { bgSeconds } from './bgFormat.js';
import { formatLapTime } from './format.js';

/** His targets, easiest first; his own lap is Сребро. */
export const TIER_KEYS = Object.freeze(['bronze', 'silver', 'gold']);
export const TIER_NAMES = Object.freeze({ bronze: 'Бронз', silver: 'Сребро', gold: 'Злато' });

/**
 * The official ghost's targets, easiest first, each {key, name, lapMs,
 * sectorsMs}. Сребро is the ghost's own lap (getTarget's lapMs and sectors:
 * the car on the track); Бронз and Злато come from its `tiers` when they
 * bracket it (Бронз slower, Злато faster). Without them, or with malformed
 * ones, the ghost is "Сребро only": [Сребро]. [] for anything that is not an
 * official target with a lap time (a personal best, a rival, a race).
 *
 * @param {{kind?: string, lapMs?: number, sectorsMs?: Array<number|null>|null,
 *          tiers?: {bronze?: {lapMs?: number, sectorsMs?: Array<number>|null},
 *                   gold?: {lapMs?: number, sectorsMs?: Array<number>|null}}|null}|null} target
 * @returns {Array<{key: 'bronze'|'silver'|'gold', name: string, lapMs: number, sectorsMs: number[]|null}>}
 */
export function officialTiers(target) {
    if (target?.kind !== 'official' || !isPositive(target.lapMs)) {
        return [];
    }
    const silver = tierOf('silver', target);
    const bronze = tierOf('bronze', target.tiers?.bronze);
    const gold = tierOf('gold', target.tiers?.gold);
    return [
        ...(bronze !== null && bronze.lapMs > silver.lapMs ? [bronze] : []),
        silver,
        ...(gold !== null && gold.lapMs < silver.lapMs ? [gold] : []),
    ];
}

/**
 * Each target beaten or not by the player's best lap (strictly faster: a
 * draw is not a win), and the next one still to beat (null once all are).
 *
 * @param {ReturnType<typeof officialTiers>} tiers
 * @param {number|null} bestMs
 * @returns {{rows: Array<{key: string, name: string, lapMs: number, sectorsMs: number[]|null, beaten: boolean}>,
 *            next: {key: string, name: string, lapMs: number, sectorsMs: number[]|null, beaten: boolean}|null}}
 */
export function tierStanding(tiers, bestMs) {
    const best = isPositive(bestMs) ? bestMs : null;
    const rows = (Array.isArray(tiers) ? tiers : []).map((tier) => ({ ...tier, beaten: best !== null && best < tier.lapMs }));
    return { rows, next: rows.find((row) => !row.beaten) ?? null };
}

/**
 * The targets a lap has just won: beaten by the best after it, not by the
 * best before it.
 *
 * @param {ReturnType<typeof officialTiers>} tiers
 * @param {number|null} bestBeforeMs
 * @param {number|null} bestAfterMs
 * @returns {Array<'bronze'|'silver'|'gold'>}
 */
export function tiersEarned(tiers, bestBeforeMs, bestAfterMs) {
    const before = tierStanding(tiers, bestBeforeMs).rows;
    return tierStanding(tiers, bestAfterMs).rows.filter((row, i) => row.beaten && !before[i].beaten).map((row) => row.key);
}

/**
 * The hardest target a time beats, or null.
 *
 * @param {ReturnType<typeof officialTiers>} tiers
 * @param {number|null} ms
 * @returns {'bronze'|'silver'|'gold'|null}
 */
export function topTier(tiers, ms) {
    const beaten = tierStanding(tiers, ms).rows.filter((row) => row.beaten);
    return beaten.length > 0 ? beaten[beaten.length - 1].key : null;
}

/**
 * What the split chip compares with: the next of Чичо Падок's targets the
 * player has not beaten, named by the target („Бронз 0:58.1“, marked with
 * `tier`), whichever ghost is on the track, his own Сребро or, from lap 2
 * on, the player's personal best. `official` is Чичо Падок as the page knows
 * him on this track (Game's target on a ghost-less first visit, or the
 * board's `official`, officialFromBoard); without it, the target itself when
 * it is him. Once all three are the player's, the chip compares with the
 * car on the track: the personal best, or Злато while Чичо Падок is the one
 * on the track. A rival (a duel), no target (a race, no ghost yet) and a
 * ghost without targets (Сребро only) are themselves.
 *
 * @param {object|null} target  Game.getTarget()
 * @param {number|null} bestMs  The player's best lap on the track, if known
 * @param {object|null} [official]  Чичо Падок on this track, if the page knows him
 * @returns {object|null}
 */
export function chipTarget(target, bestMs, official = null) {
    if (target?.kind !== 'official' && target?.kind !== 'personal') {
        return target ?? null;
    }
    const tiers = officialTiers(official ?? target);
    if (tiers.length < 2) {
        return target;
    }
    const next = tierStanding(tiers, bestMs).next;
    if (next === null && target.kind === 'personal') {
        return target;
    }
    const tier = next ?? tiers[tiers.length - 1];
    return { kind: 'official', tier: tier.key, name: tier.name, lapMs: tier.lapMs, sectorsMs: tier.sectorsMs };
}

/**
 * Чичо Падок as GET /game/leaderboard/{track} sends him (`official`:
 * {lap_ms, sectors_ms, tiers: {bronze: {lap_ms, sectors_ms}, …}|null}, from
 * the official ghost's JSON, W3.6), in the shape Game.getTarget() gives him,
 * so the page keeps one record of him per track from either source (both
 * read the same ghost file); null without a lap time. The board sends him
 * to every device, also one whose own ghost keeps his ghost from loading.
 * officialTiers validates the targets as it does Game's.
 *
 * @param {{lap_ms?: number, sectors_ms?: Array<number>|null,
 *          tiers?: Object<string, {lap_ms?: number, sectors_ms?: Array<number>|null}>|null}|null} official
 * @returns {{kind: 'official', lapMs: number, sectorsMs: number[]|null,
 *            tiers: Object<string, {lapMs: number, sectorsMs: number[]|null}>}|null}
 */
export function officialFromBoard(official) {
    const lap = boardLap(official);
    if (lap === null) {
        return null;
    }
    const tiers = {};
    for (const key of TIER_KEYS) {
        const tier = boardLap(official.tiers?.[key]);
        if (tier !== null) {
            tiers[key] = tier;
        }
    }
    return { kind: 'official', ...lap, tiers };
}

/** {lapMs, sectorsMs} from the board's {lap_ms, sectors_ms}, or null. */
function boardLap(source) {
    if (!isPositive(source?.lap_ms)) {
        return null;
    }
    return { lapMs: source.lap_ms, sectorsMs: Array.isArray(source.sectors_ms) ? [...source.sectors_ms] : null };
}

/**
 * The result's line about the targets (a valid lap, a ghost with targets):
 * the ones the lap has just won („Взе Бронз и Сребро!“), else the next one
 * and how far the player's best still is from it („Следваща цел: Злато
 * 1:26.912 · още 0,684 с“), else that all three are his. null for a ghost
 * without targets: the result's target line („Цел 1:29.583 −1.234“)
 * compares with his lap already.
 *
 * @param {{tiers?: ReturnType<typeof officialTiers>, bestBeforeMs?: number|null, bestAfterMs?: number|null}} [options]
 * @returns {{earned: Array<'bronze'|'silver'|'gold'>, text: string}|null}
 */
export function tierResultLine({ tiers = [], bestBeforeMs = null, bestAfterMs = null } = {}) {
    if (!Array.isArray(tiers) || tiers.length < 2) {
        return null;
    }
    const earned = tiersEarned(tiers, bestBeforeMs, bestAfterMs);
    if (earned.length > 0) {
        return { earned, text: `Взе ${listNames(earned.map((key) => TIER_NAMES[key]))}!` };
    }
    const { next } = tierStanding(tiers, bestAfterMs);
    if (next === null) {
        return { earned, text: `${listNames(tiers.map((tier) => tier.name))} са твои.` };
    }
    const target = `Следваща цел: ${next.name} ${formatLapTime(next.lapMs / 1000)}`;
    if (!isPositive(bestAfterMs)) {
        return { earned, text: target };
    }
    return { earned, text: `${target} · още ${bgSeconds(bestAfterMs - next.lapMs, 3)}` };
}

/** One target from a {lapMs, sectorsMs} source, or null without a lap time. */
function tierOf(key, source) {
    if (!isPositive(source?.lapMs)) {
        return null;
    }
    const sectors = Array.isArray(source.sectorsMs) && source.sectorsMs.length === 3 && source.sectorsMs.every(isPositive)
        ? [...source.sectorsMs]
        : null;
    return { key, name: TIER_NAMES[key], lapMs: source.lapMs, sectorsMs: sectors };
}

/** „Бронз“, „Бронз и Сребро“, „Бронз, Сребро и Злато“. */
function listNames(names) {
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

function isPositive(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
