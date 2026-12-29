/**
 * Share links and share texts for the game's results.
 *
 * Page-only and lazy: the page fetches it when a board opens, and the lazy
 * share bar imports it. So it imports nothing but bgFormat.js, a page-shared
 * leaf (vite.config.js PAGE_SHARED_GAME_MODULES): with a module of the page's
 * own chunk Rollup would fold the page out of the Vite manifest. Game.js must
 * never import it.
 *
 * The URL is always built from scratch, never copied from location.href:
 * the page URL may carry the visitor's own src/utm_* labels or an fbclid,
 * and a forwarded link must be attributed to the share, not to the ad that
 * brought the sharer in.
 */

import { bgSeconds, bgSignedSeconds } from './bgFormat.js';

export const SHARE_TITLE = 'Играта на Падок';

/** utm_campaign values; each one passes App\Support\AttributionLabel::PATTERN. */
export const SHARE_KINDS = Object.freeze(['lap', 'race', 'story']);

export const SHARE_UTM_SOURCE = 'share';
export const SHARE_UTM_MEDIUM = 'social';

/**
 * The race format: race.js RACE_TOTAL_LAPS and RACE_OPPONENTS, copied rather
 * than imported (race.js pulls in the simulation). The selftest pins them.
 */
export const RACE_LAPS_DEFAULT = 3;
export const RACE_RIVALS_DEFAULT = 5;

/**
 * The race levels' names (raceLevels.js, step 7 W3.4), the official ghost's
 * name (lapTargets.js) and his targets (lapTiers.js, W3.6), copied as well:
 * the page's own chunk holds the first two (see above). The selftest pins
 * the copies.
 */
export const RACE_LEVEL_NAMES = Object.freeze({ novak: 'Новак', pilot: 'Пилот', champion: 'Шампион' });
export const OFFICIAL_NAME = 'Чичо Падок';
export const TIER_SHARE_NAMES = Object.freeze({ bronze: 'Бронз', silver: 'Сребро', gold: 'Злато' });

/**
 * A lap's sectors in the timing colours, one square each, under the text
 * (W4.11): the large purple, green, yellow and white squares. Escapes, so
 * the source stays readable in any editor.
 */
export const SECTOR_EMOJI = Object.freeze({ purple: '\u{1F7EA}', green: '\u{1F7E9}', yellow: '\u{1F7E8}', none: '\u{2B1C}' });

const RACE_LEVEL_KEYS = Object.keys(RACE_LEVEL_NAMES);
const RACE_FORMATS = Object.freeze([1, 3]);
const SECTOR_STATES = Object.keys(SECTOR_EMOJI);
const TIER_KEYS = Object.keys(TIER_SHARE_NAMES);

/**
 * The absolute link a share carries:
 * `${origin}/game?track=…[&rival=… | &raceRival=…[&board=…]]&utm_source=share&utm_medium=social&utm_campaign={kind}`.
 *
 * At most one duel parameter is written, because the page opens either a
 * ghost duel or a race rival, never both:
 * - kind 'lap' writes only `rival`,
 * - kind 'race' writes only `raceRival`,
 * - kind 'story' writes `rival` when it is valid, else `raceRival`.
 * An id is written only when it is a positive integer (or a string of
 * digits), exactly what the page's `/^\d+$/` parser accepts; anything else
 * is left out and the link opens a normal run.
 *
 * A race rival comes with its board (`board=novak-1`, W3.4) when the race's
 * level and laps are known: races are ranked, and their ghosts kept, per
 * level and format, so the friend must race the same one.
 *
 * @param {object} options
 * @param {string} options.origin e.g. window.location.origin; any path, query or hash is dropped
 * @param {string|null} [options.slug] The track slug; without one the link opens the lobby
 * @param {'lap'|'race'|'story'} options.kind
 * @param {number|string|null} [options.rivalUserId] Only for an accepted lap or an existing PB
 * @param {number|string|null} [options.raceRivalUserId] Only for a race the server accepted
 * @param {string|null} [options.level] The race's level (raceLevels.js key)
 * @param {number} [options.laps] The race's laps
 * @returns {string}
 */
export function shareUrl({ origin, slug = null, kind, rivalUserId = null, raceRivalUserId = null, level = null, laps = null } = {}) {
    assertKind(kind);

    const params = [];
    const track = typeof slug === 'string' ? slug.trim() : '';
    if (track !== '') {
        params.push(['track', track]);
    }

    const rival = userId(rivalUserId);
    const raceRival = userId(raceRivalUserId);
    const board = RACE_LEVEL_KEYS.includes(level) && RACE_FORMATS.includes(laps) ? `${level}-${laps}` : null;
    const pushRaceRival = () => {
        params.push(['raceRival', raceRival]);
        if (board !== null) {
            params.push(['board', board]);
        }
    };
    if (kind === 'lap' && rival !== null) {
        params.push(['rival', rival]);
    } else if (kind === 'race' && raceRival !== null) {
        pushRaceRival();
    } else if (kind === 'story') {
        if (rival !== null) {
            params.push(['rival', rival]);
        } else if (raceRival !== null) {
            pushRaceRival();
        }
    }

    params.push(['utm_source', SHARE_UTM_SOURCE], ['utm_medium', SHARE_UTM_MEDIUM], ['utm_campaign', kind]);

    const query = params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');

    return `${cleanOrigin(origin)}/game?${query}`;
}

/**
 * The text a share carries next to its link.
 *
 * - lap: „Карах Ред Бул Ринг за 1:32.418 в играта на Падок. Можеш ли по-бързо?“,
 *   with „ (неофициално)“ after the time for a guest or an invalid lap;
 *   a lap on the board that beat Чичо Падок or won one of his targets says
 *   so instead (W3.6): „Бих Чичо Падок и взех Злато на Ред Бул Ринг:
 *   1:32.418 в играта на Падок. Можеш ли по-бързо?“, „Взех Бронз на …“,
 *   „Бих Чичо Падок на …“ (a ghost without targets);
 * - race: „Финиширах П3 на Ред Бул Ринг в играта на Падок — Новак,
 *   1 обиколка срещу 5 съперници. Ще ме биеш ли?“ (no level: „3 обиколки
 *   срещу 5 съперници“);
 * - story: the race text when `position` is given, else the lap text.
 *
 * A lap that beat a duel rival says so first (W4.11): „Бих Иван П. на Монца
 * с 0,412 с — твой ред“ (the link is still the sharer's own ghost duel). An
 * official lap adds a second line: its sectors as squares (SECTOR_EMOJI) and
 * the gap to one of Чичо Падок's targets („−0,4 с от Злато“). A guest's or
 * an invalid lap claims none of it.
 *
 * @param {object} options
 * @param {'lap'|'race'|'story'} options.kind
 * @param {string|null} [options.trackName] The Bulgarian short name (trackNames[slug])
 * @param {number|null} [options.lapMs] Lap texts only
 * @param {number|null} [options.position] Race texts only: the finishing position
 * @param {number} [options.laps] Race length, 3 by default
 * @param {number} [options.rivals] Opponents, 5 by default
 * @param {string|null} [options.level] Race texts only: the level (raceLevels.js key)
 * @param {'bronze'|'silver'|'gold'|null} [options.tier] Lap texts only: the
 *        hardest of Чичо Падок's targets the lap beat
 * @param {boolean} [options.beatOfficial] Lap texts only: the lap beat Чичо
 *        Падок's own lap (a ghost without targets)
 * @param {boolean} [options.unofficial] Lap texts only: a guest or an invalid
 *        lap (it claims no target)
 * @param {{name: string, marginMs: number}|null} [options.duel] Lap texts only:
 *        the duel rival the lap beat and by how much. The name is printed as
 *        given: the board's public name (User::publicName(), „Иван П.“), the
 *        only form of another member's name the page ever holds
 * @param {Array<'purple'|'green'|'yellow'|'none'>|null} [options.sectorStates] Lap texts only
 * @param {{tier: 'bronze'|'silver'|'gold', ms: number}|null} [options.targetGap] Lap
 *        texts only: see targetGapPhrase()
 * @returns {string}
 */
export function shareText({
    kind,
    trackName = null,
    lapMs = null,
    position = null,
    laps = RACE_LAPS_DEFAULT,
    rivals = RACE_RIVALS_DEFAULT,
    level = null,
    tier = null,
    beatOfficial = false,
    unofficial = false,
    duel = null,
    sectorStates = null,
    targetGap = null,
} = {}) {
    assertKind(kind);

    const track = typeof trackName === 'string' ? trackName.trim() : '';
    const isRace = kind === 'race' || (kind === 'story' && isPosition(position));

    if (isRace) {
        const where = track === '' ? '' : ` на ${track}`;
        const finish = isPosition(position) ? `Финиширах П${position}${where}` : `Карах състезание${where}`;

        return `${finish} в играта на Падок — ${raceFormatPhrase(laps, rivals, level)}. Ще ме биеш ли?`;
    }

    const where = track === '' ? '' : ` на ${track}`;
    const official = unofficial !== true;
    const line = official ? [sectorLine(sectorStates), targetGapPhrase(targetGap)?.text].filter(Boolean).join(' ') : '';
    const withLine = (text) => (line === '' ? text : `${text}\n${line}`);

    const beaten = official ? duelMargin(duel) : null;
    if (beaten !== null) {
        return withLine(`Бих ${beaten.name}${where} с ${beaten.margin} — твой ред`);
    }

    const lapTime = Number.isFinite(lapMs) && lapMs > 0 ? formatShareLap(lapMs) : null;
    const claim = official ? officialClaim(tier, beatOfficial) : null;
    if (claim !== null) {
        return withLine(`${claim}${where}${lapTime === null ? '' : `: ${lapTime}`} в играта на Падок. Можеш ли по-бързо?`);
    }

    const time = lapTime === null ? '' : ` за ${lapTime}${unofficial ? ' (неофициално)' : ''}`;
    const drove = track === '' ? `Карах обиколка${time}` : `Карах ${track}${time}`;

    return withLine(`${drove} в играта на Падок. Можеш ли по-бързо?`);
}

/**
 * The sectors as squares (SECTOR_EMOJI), an unknown state as a white one,
 * or null when there is nothing to show: no states, more than three, or
 * none of them coloured.
 *
 * @param {Array<string>|null|undefined} states
 * @returns {string|null}
 */
export function sectorLine(states) {
    if (!Array.isArray(states) || states.length > 3 || !states.some((state) => state !== 'none' && SECTOR_STATES.includes(state))) {
        return null;
    }

    return states.map((state) => SECTOR_EMOJI[SECTOR_STATES.includes(state) ? state : 'none']).join('');
}

/**
 * „−0,4 с от Злато“: a lap against one of Чичо Падок's targets, named the way
 * W3 names them (W4-D12 b), never „Целта“. `ms` is the lap minus the target,
 * so a lap that beat it is negative. In tenths, ± for an even one, like the
 * split chip (lapTargets.js).
 * The chip cuts both times to tenths before it subtracts them; a caller that
 * passes that difference (× 100 ms) gets exactly the chip's figure, a raw
 * difference is rounded to the nearest tenth.
 *
 * @param {{tier: string, ms: number}|null|undefined} gap
 * @returns {{text: string, ahead: boolean|null}|null} ahead: faster, slower or null for even
 */
export function targetGapPhrase(gap) {
    if (!TIER_KEYS.includes(gap?.tier) || !Number.isFinite(gap.ms)) {
        return null;
    }
    const even = Math.round(Math.abs(gap.ms) / 100) === 0;

    return {
        text: `${bgSignedSeconds(gap.ms, 1)} от ${TIER_SHARE_NAMES[gap.tier]}`,
        ahead: even ? null : gap.ms < 0,
    };
}

/** The duel rival's name and the margin as „0,412 с“, or null when the lap beat nobody. */
function duelMargin(duel) {
    const name = typeof duel?.name === 'string' ? duel.name.trim() : '';
    const margin = Number.isFinite(duel?.marginMs) ? Math.round(duel.marginMs) : 0;
    if (name === '' || margin < 1) {
        return null;
    }

    return { name, margin: bgSeconds(margin, 3) };
}

/**
 * Everything navigator.share() needs, in one call.
 *
 * @param {Parameters<typeof shareUrl>[0] & Parameters<typeof shareText>[0]} options
 * @returns {{title: string, text: string, url: string}}
 */
export function sharePayload(options = {}) {
    return {
        title: SHARE_TITLE,
        text: shareText(options),
        url: shareUrl(options),
    };
}

/**
 * What this browser can do. The Facebook and Instagram in-app browsers often
 * lack Web Share or reject it, which is why „Копирай линка“ is always shown.
 *
 * @param {Navigator|object|null|undefined} nav
 * @returns {{native: boolean, files: boolean, clipboard: boolean}}
 */
export function shareMode(nav) {
    return {
        native: typeof nav?.share === 'function',
        files: typeof nav?.canShare === 'function',
        clipboard: typeof nav?.clipboard?.writeText === 'function',
    };
}

/**
 * Whether to draw the 1080×1920 Story before the tap (GameShareBar
 * warmStory). Only WebKit needs it: Safari, and every iOS/iPadOS browser
 * (CriOS, FxiOS and the in-app ones are WebKit there), takes
 * navigator.share() with files only while the tap's activation is fresh,
 * and drawing first used it up. Chromium keeps the activation through the
 * drawing, so everywhere else the card is drawn on the tap: a ~1 MB PNG per
 * result nobody shares is not free. Never under Data Saver.
 *
 * @param {Navigator|object|null|undefined} nav
 * @returns {boolean}
 */
export function shouldWarmStory(nav) {
    if (!shareMode(nav).files || nav?.connection?.saveData === true) {
        return false;
    }
    const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
    const blink = /Chrome|Chromium|Edg|OPR|Android/.test(ua);
    // iPadOS asks for the desktop site: a "Macintosh" with a touch screen.
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && !blink && Number(nav?.maxTouchPoints) > 1);
    const desktopSafari = /Version\/[\d.]+.*Safari\//.test(ua) && !blink;
    return ios || desktopSafari;
}

/**
 * „3 обиколки срещу 5 съперници“, with the Bulgarian singular for 1
 * („1 обиколка срещу 1 съперник“), after the level when it is known
 * („Новак, 1 обиколка срещу 5 съперници“: the server's board label). The
 * Story card prints the same phrase.
 *
 * @param {number} [laps]
 * @param {number} [rivals]
 * @param {string|null} [level] A raceLevels.js key; anything else prints no level
 * @returns {string}
 */
export function raceFormatPhrase(laps = RACE_LAPS_DEFAULT, rivals = RACE_RIVALS_DEFAULT, level = null) {
    const lapCount = positiveInteger(laps) ?? RACE_LAPS_DEFAULT;
    const rivalCount = positiveInteger(rivals) ?? RACE_RIVALS_DEFAULT;
    const lapWord = lapCount === 1 ? 'обиколка' : 'обиколки';
    const rivalWord = rivalCount === 1 ? 'съперник' : 'съперници';
    const levelPart = RACE_LEVEL_KEYS.includes(level) ? `${RACE_LEVEL_NAMES[level]}, ` : '';

    return `${levelPart}${lapCount} ${lapWord} срещу ${rivalCount} ${rivalWord}`;
}

/** What a lap on the board may claim against Чичо Падок, or null. */
function officialClaim(tier, beatOfficial) {
    if (tier === 'gold' || tier === 'silver') {
        return `Бих ${OFFICIAL_NAME} и взех ${TIER_SHARE_NAMES[tier]}`;
    }
    if (tier === 'bronze') {
        return `Взех ${TIER_SHARE_NAMES.bronze}`;
    }
    return beatOfficial === true ? `Бих ${OFFICIAL_NAME}` : null;
}

/**
 * m:ss.mmm from whole milliseconds. Integer maths, so 59 999.6 ms is
 * „1:00.000“ and never „0:60.000“.
 *
 * @param {number} ms
 * @returns {string}
 */
export function formatShareLap(ms) {
    const total = Math.max(0, Math.round(ms));
    const minutes = Math.floor(total / 60000);
    const seconds = Math.floor((total % 60000) / 1000);
    const millis = total % 1000;

    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function assertKind(kind) {
    if (!SHARE_KINDS.includes(kind)) {
        throw new RangeError(`Unknown share kind: ${String(kind)}`);
    }
}

function cleanOrigin(origin) {
    const raw = typeof origin === 'string' ? origin.trim() : '';
    if (raw === '') {
        return '';
    }
    try {
        const parsed = new URL(raw);
        if (parsed.origin !== 'null') {
            return parsed.origin;
        }
    } catch {
        // Not an absolute URL: fall through to the trimmed string.
    }

    return raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
}

function userId(value) {
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        const id = Number(value.trim());

        return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
    }

    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

function isPosition(value) {
    return Number.isInteger(value) && value > 0;
}

function positiveInteger(value) {
    return Number.isInteger(value) && value > 0 ? value : null;
}
