/**
 * Share links and texts (resources/js/game/shareLinks.js).
 *
 *   node scripts/game/share-links-selftest.mjs
 *
 * Exact strings on purpose: the URL's query order and the Bulgarian copy
 * are what people see and what game_visits attributes, so any change here
 * should be a deliberate edit of this file.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    OFFICIAL_NAME, RACE_LAPS_DEFAULT, RACE_LEVEL_NAMES, RACE_RIVALS_DEFAULT, SECTOR_EMOJI, SHARE_KINDS, SHARE_TITLE, TIER_SHARE_NAMES,
    formatShareLap, raceFormatPhrase, sectorLine, shareMode, sharePayload, shareText, shareUrl, shouldWarmStory,
    targetGapPhrase,
} from '../../resources/js/game/shareLinks.js';
import { storyCardLayout } from '../../resources/js/game/shareCard.js';
import { OFFICIAL_GHOST_NAME } from '../../resources/js/game/lapTargets.js';
import { TIER_NAMES } from '../../resources/js/game/lapTiers.js';
import { RACE_BOARD_KEYS, RACE_LEVEL_OPTIONS, levelName, readBoardKey } from '../../resources/js/game/raceLevels.js';
import { RACE_OPPONENTS, RACE_TOTAL_LAPS } from '../../resources/js/game/race.js';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const ORIGIN = 'https://padok.bg';
const UTM = 'utm_source=share&utm_medium=social';

/**
 * What the server keeps of a label: App\Support\AttributionLabel::PATTERN and
 * the per-field lengths of App\Models\GameVisit::ATTRIBUTION_LABELS, read from
 * the PHP source so a change there fails here instead of silently dropping
 * the share UTMs.
 */
function serverAttributionRules() {
    const label = readFileSync(new URL('../../app/Support/AttributionLabel.php', import.meta.url), 'utf8');
    const literal = /public const PATTERN = '([^']+)';/.exec(label)?.[1];
    assert.ok(literal, 'AttributionLabel::PATTERN found');
    const delimited = /^\/(.*)\/([a-z]*)$/s.exec(literal);
    assert.ok(delimited, `a /…/flags PHP pattern: ${literal}`);
    assert.doesNotMatch(delimited[2], /[^imsu]/, `flags JS can mirror: ${delimited[2]}`);

    const visit = readFileSync(new URL('../../app/Models/GameVisit.php', import.meta.url), 'utf8');
    const block = /ATTRIBUTION_LABELS = \[([^\]]*)\]/.exec(visit)?.[1] ?? '';
    const maxLength = Object.fromEntries([...block.matchAll(/'(\w+)'\s*=>\s*(\d+)/g)].map(([, field, length]) => [field, Number(length)]));
    for (const field of ['utm_source', 'utm_medium', 'utm_campaign']) {
        assert.ok(Number.isInteger(maxLength[field]), `GameVisit::ATTRIBUTION_LABELS has ${field}`);
    }

    return { pattern: new RegExp(delimited[1], delimited[2]), maxLength };
}

/** The page's own reading of a duel link (Game/Index.vue onMounted). */
function pageReads(url) {
    const params = new URL(url).searchParams;
    const id = (value) => (value && /^\d+$/.test(value) ? Number(value) : null);

    return { track: params.get('track'), rival: id(params.get('rival')), raceRival: id(params.get('raceRival')) };
}

// ---------------------------------------------------------------------------
// shareUrl
// ---------------------------------------------------------------------------

check('lap link: exact URL and query order', () => {
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'red_bull_ring', kind: 'lap', rivalUserId: 12 }),
        `https://padok.bg/game?track=red_bull_ring&rival=12&${UTM}&utm_campaign=lap`,
    );
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'baku', kind: 'lap' }),
        `https://padok.bg/game?track=baku&${UTM}&utm_campaign=lap`,
        'a guest or an unaccepted lap: no rival',
    );
});

check('race link: raceRival only', () => {
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'race', raceRivalUserId: 7 }),
        `https://padok.bg/game?track=monza&raceRival=7&${UTM}&utm_campaign=race`,
    );
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'race' }),
        `https://padok.bg/game?track=monza&${UTM}&utm_campaign=race`,
    );
});

check('race link: the board rides with the race rival (W3.4), only for a known level and format', () => {
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'race', raceRivalUserId: 7, level: 'novak', laps: 1 }),
        `https://padok.bg/game?track=monza&raceRival=7&board=novak-1&${UTM}&utm_campaign=race`,
    );
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'story', raceRivalUserId: 7, level: 'champion', laps: 3 }),
        `https://padok.bg/game?track=monza&raceRival=7&board=champion-3&${UTM}&utm_campaign=story`,
    );
    // Every board the page knows round-trips through the link.
    for (const key of RACE_BOARD_KEYS) {
        const { level, laps } = readBoardKey(key);
        const url = new URL(shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'race', raceRivalUserId: 7, level, laps }));
        assert.deepEqual(readBoardKey(url.searchParams.get('board')), { level, laps }, key);
    }
    // No rival, a duel, or an unknown race: no board.
    for (const options of [
        { kind: 'race', level: 'novak', laps: 1 },
        { kind: 'lap', rivalUserId: 3, raceRivalUserId: 7, level: 'novak', laps: 1 },
        { kind: 'story', rivalUserId: 3, raceRivalUserId: 7, level: 'novak', laps: 1 },
        { kind: 'race', raceRivalUserId: 7, level: 'legend', laps: 1 },
        { kind: 'race', raceRivalUserId: 7, level: 'novak', laps: 2 },
        { kind: 'race', raceRivalUserId: 7, level: 'novak', laps: '1' },
        { kind: 'race', raceRivalUserId: 7, level: 'constructor', laps: 3 },
        { kind: 'race', raceRivalUserId: 7 },
    ]) {
        assert.equal(new URL(shareUrl({ origin: ORIGIN, slug: 'monza', ...options })).searchParams.has('board'), false, JSON.stringify(options));
    }
});

check('story link: rival, else raceRival, else none', () => {
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'story', rivalUserId: 3 }),
        `https://padok.bg/game?track=monza&rival=3&${UTM}&utm_campaign=story`,
    );
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'story', raceRivalUserId: 4 }),
        `https://padok.bg/game?track=monza&raceRival=4&${UTM}&utm_campaign=story`,
    );
    assert.equal(
        shareUrl({ origin: ORIGIN, slug: 'monza', kind: 'story' }),
        `https://padok.bg/game?track=monza&${UTM}&utm_campaign=story`,
    );
});

check('rival and raceRival are exclusive', () => {
    const both = { origin: ORIGIN, slug: 'monza', rivalUserId: 3, raceRivalUserId: 4 };
    for (const kind of SHARE_KINDS) {
        const url = shareUrl({ ...both, kind });
        const params = new URL(url).searchParams;
        assert.ok(!(params.has('rival') && params.has('raceRival')), `${kind}: ${url}`);
        assert.equal(params.getAll('rival').length + params.getAll('raceRival').length, 1, `${kind}: exactly one duel`);
    }
    assert.equal(pageReads(shareUrl({ ...both, kind: 'lap' })).rival, 3);
    assert.equal(pageReads(shareUrl({ ...both, kind: 'race' })).raceRival, 4);
    assert.equal(pageReads(shareUrl({ ...both, kind: 'story' })).rival, 3);
    assert.equal(new URL(shareUrl({ ...both, kind: 'lap' })).searchParams.has('raceRival'), false, 'a lap never carries raceRival');
    assert.equal(new URL(shareUrl({ ...both, kind: 'race' })).searchParams.has('rival'), false, 'a race never carries rival');
});

check('only ids the page accepts are written', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Infinity, '12a', 'abc', '', ' ', '-3', '0', null, undefined, {}, 2 ** 60]) {
        const url = shareUrl({ origin: ORIGIN, slug: 'baku', kind: 'lap', rivalUserId: bad });
        assert.equal(new URL(url).searchParams.has('rival'), false, `rival ${String(bad)} dropped`);
    }
    assert.equal(pageReads(shareUrl({ origin: ORIGIN, slug: 'baku', kind: 'lap', rivalUserId: '42' })).rival, 42, 'a digit string');
    assert.equal(pageReads(shareUrl({ origin: ORIGIN, slug: 'baku', kind: 'lap', rivalUserId: ' 0042 ' })).rival, 42, 'trimmed, no leading zeros');
    assert.match(shareUrl({ origin: ORIGIN, slug: 'baku', kind: 'lap', rivalUserId: '0042' }), /&rival=42&/);
});

check('the slug is URL-encoded and survives a round trip', () => {
    const slug = 'a b/c?d&e=f#g';
    const url = shareUrl({ origin: ORIGIN, slug, kind: 'lap' });
    assert.equal(url, `https://padok.bg/game?track=a%20b%2Fc%3Fd%26e%3Df%23g&${UTM}&utm_campaign=lap`);
    assert.equal(pageReads(url).track, slug);
    assert.equal(pageReads(shareUrl({ origin: ORIGIN, slug: 'марина', kind: 'lap' })).track, 'марина');
});

check('no slug: the link opens the lobby', () => {
    assert.equal(shareUrl({ origin: ORIGIN, kind: 'lap' }), `https://padok.bg/game?${UTM}&utm_campaign=lap`);
    assert.equal(shareUrl({ origin: ORIGIN, slug: '  ', kind: 'lap', rivalUserId: 5 }), `https://padok.bg/game?rival=5&${UTM}&utm_campaign=lap`);
});

check('the origin is reduced to scheme, host and port: no path, query, fbclid or src leaks', () => {
    const dirty = 'https://padok.bg/game?track=monza&src=home&fbclid=IwAR0abc&utm_source=facebook#x';
    const url = shareUrl({ origin: dirty, slug: 'monza', kind: 'lap' });
    assert.equal(url, `https://padok.bg/game?track=monza&${UTM}&utm_campaign=lap`);
    assert.equal(shareUrl({ origin: 'https://padok.bg/', slug: 'monza', kind: 'lap' }), url, 'trailing slash');
    assert.equal(
        shareUrl({ origin: 'https://f1bulgaria.test:8443', slug: 'monza', kind: 'lap' }),
        `https://f1bulgaria.test:8443/game?track=monza&${UTM}&utm_campaign=lap`,
        'port kept',
    );
    assert.equal(shareUrl({ origin: '', slug: 'monza', kind: 'lap' }), `/game?track=monza&${UTM}&utm_campaign=lap`, 'no origin: relative');
});

check('never src, never fbclid/gclid, always the three UTMs', () => {
    for (const kind of SHARE_KINDS) {
        const url = shareUrl({ origin: ORIGIN, slug: 'monza', kind, rivalUserId: 1, raceRivalUserId: 2 });
        const params = new URL(url).searchParams;
        for (const banned of ['src', 'fbclid', 'gclid', 'landing', 'utm_content']) {
            assert.equal(params.has(banned), false, `${kind}: no ${banned}`);
        }
        assert.equal(params.get('utm_source'), 'share');
        assert.equal(params.get('utm_medium'), 'social');
        assert.equal(params.get('utm_campaign'), kind);
    }
});

check('the server keeps every UTM a share link carries (AttributionLabel::PATTERN, GameVisit lengths)', () => {
    const { pattern, maxLength } = serverAttributionRules();
    // Sanity: the parsed pattern is the strict one, not something that matches anything.
    for (const refused of ['Share', '-share', 'share link', 'share/1', 'споделяне', '']) {
        assert.doesNotMatch(refused, pattern, `„${refused}" is refused`);
    }
    for (const kind of SHARE_KINDS) {
        const params = new URL(shareUrl({ origin: ORIGIN, slug: 'monza', kind, rivalUserId: 1 })).searchParams;
        for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
            const value = params.get(key);
            assert.match(value, pattern, `${kind}: ${key}=${value} matches AttributionLabel::PATTERN`);
            assert.ok(value.length <= maxLength[key], `${kind}: ${key} fits max ${maxLength[key]}`);
        }
    }
});

check('an unknown kind is a programming error', () => {
    for (const kind of [undefined, null, '', 'duel', 'LAP']) {
        assert.throws(() => shareUrl({ origin: ORIGIN, slug: 'monza', kind }), RangeError);
        assert.throws(() => shareText({ kind, trackName: 'Монца', lapMs: 90000 }), RangeError);
    }
    assert.throws(() => shareUrl(), RangeError);
});

// ---------------------------------------------------------------------------
// shareText
// ---------------------------------------------------------------------------

check('lap text, official and unofficial', () => {
    assert.equal(
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418 }),
        'Карах Ред Бул Ринг за 1:32.418 в играта на Падок. Можеш ли по-бързо?',
    );
    assert.equal(
        shareText({ kind: 'lap', trackName: 'Баку', lapMs: 192480, unofficial: true }),
        'Карах Баку за 3:12.480 (неофициално) в играта на Падок. Можеш ли по-бързо?',
    );
});

check('lap text against Чичо Падок (W3.6): his targets and his lap, only for a lap on the board', () => {
    const lap = { kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418 };
    assert.equal(
        shareText({ ...lap, tier: 'gold' }),
        'Бих Чичо Падок и взех Злато на Ред Бул Ринг: 1:32.418 в играта на Падок. Можеш ли по-бързо?',
    );
    assert.equal(
        shareText({ ...lap, tier: 'silver' }),
        'Бих Чичо Падок и взех Сребро на Ред Бул Ринг: 1:32.418 в играта на Падок. Можеш ли по-бързо?',
    );
    assert.equal(
        shareText({ ...lap, tier: 'bronze' }),
        'Взех Бронз на Ред Бул Ринг: 1:32.418 в играта на Падок. Можеш ли по-бързо?',
        'Бронз is slower than his own lap: no „бих“',
    );
    assert.equal(
        shareText({ ...lap, beatOfficial: true }),
        'Бих Чичо Падок на Ред Бул Ринг: 1:32.418 в играта на Падок. Можеш ли по-бързо?',
        'a ghost without targets',
    );
    assert.equal(shareText({ ...lap, tier: 'gold', beatOfficial: true }), shareText({ ...lap, tier: 'gold' }), 'the target wins');
    // A guest's or an invalid lap claims nothing.
    assert.equal(shareText({ ...lap, tier: 'gold', unofficial: true }), shareText({ ...lap, unofficial: true }));
    assert.equal(shareText({ ...lap, beatOfficial: true, unofficial: true }), shareText({ ...lap, unofficial: true }));
    // Junk tiers claim nothing; missing parts read naturally.
    for (const tier of ['platinum', 'Gold', 'toString', 1, null]) {
        assert.equal(shareText({ ...lap, tier }), shareText(lap), String(tier));
    }
    assert.equal(shareText({ kind: 'lap', lapMs: 92418, tier: 'silver' }), 'Бих Чичо Падок и взех Сребро: 1:32.418 в играта на Падок. Можеш ли по-бързо?');
    assert.equal(shareText({ kind: 'lap', trackName: 'Баку', tier: 'bronze' }), 'Взех Бронз на Баку в играта на Падок. Можеш ли по-бързо?');
    assert.equal(shareText({ ...lap, kind: 'story', tier: 'gold' }), shareText({ ...lap, tier: 'gold' }), 'the Story text too');
    assert.equal(shareText({ kind: 'race', trackName: 'Монца', position: 2, tier: 'gold' }), shareText({ kind: 'race', trackName: 'Монца', position: 2 }), 'a race claims no lap target');
});

// The squares as code points, so this file reads the same in any editor.
const PURPLE = String.fromCodePoint(0x1F7EA);
const GREEN = String.fromCodePoint(0x1F7E9);
const YELLOW = String.fromCodePoint(0x1F7E8);
const WHITE = String.fromCodePoint(0x2B1C);

check('lap text after a won duel (W4.11): who, where, by how much; the link stays the sharer\'s', () => {
    const lap = { kind: 'lap', trackName: 'Монца', lapMs: 81234 };
    // The board's public name (User::publicName()), printed as given.
    const duel = { name: 'Иван П.', marginMs: 412 };
    assert.equal(shareText({ ...lap, duel }), 'Бих Иван П. на Монца с 0,412\u00a0с — твой ред');
    assert.equal(shareText({ ...lap, duel: { name: ' Иван П. ', marginMs: 1234.4 } }), 'Бих Иван П. на Монца с 1,234\u00a0с — твой ред');
    assert.equal(shareText({ ...lap, duel: { name: 'Мария', marginMs: 5 } }), 'Бих Мария на Монца с 0,005\u00a0с — твой ред');
    assert.equal(shareText({ kind: 'lap', lapMs: 81234, duel }), 'Бих Иван П. с 0,412\u00a0с — твой ред', 'no track');
    assert.equal(shareText({ ...lap, duel, tier: 'gold', beatOfficial: true }), 'Бих Иван П. на Монца с 0,412\u00a0с — твой ред', 'the duel before the target');
    assert.equal(shareText({ ...lap, kind: 'story', duel }), 'Бих Иван П. на Монца с 0,412\u00a0с — твой ред', 'the Story text too');
    assert.equal(
        shareText({ ...lap, duel, sectorStates: ['purple', 'green', 'yellow'], targetGap: { tier: 'gold', ms: -400 } }),
        `Бих Иван П. на Монца с 0,412\u00a0с — твой ред\n${PURPLE}${GREEN}${YELLOW} −0,4\u00a0с от Злато`,
        'the first line stays exact, the sectors and the gap under it',
    );

    for (const nobody of [null, {}, 'Иван', { name: '', marginMs: 412 }, { name: '   ', marginMs: 412 }, { name: 42, marginMs: 412 },
        { name: 'Иван', marginMs: 0 }, { name: 'Иван', marginMs: 0.4 }, { name: 'Иван', marginMs: -50 }, { name: 'Иван', marginMs: Number.NaN }, { name: 'Иван' }]) {
        assert.equal(shareText({ ...lap, duel: nobody }), shareText(lap), JSON.stringify(nobody));
    }
    assert.equal(shareText({ ...lap, duel, unofficial: true }), shareText({ ...lap, unofficial: true }), 'an unofficial lap beat nobody');
    assert.equal(shareText({ kind: 'race', trackName: 'Монца', position: 2, duel }), shareText({ kind: 'race', trackName: 'Монца', position: 2 }), 'a race has no ghost duel');

    // The friend races the sharer's ghost, whoever the sharer beat.
    const payload = sharePayload({ origin: ORIGIN, slug: 'monza', kind: 'lap', rivalUserId: 7, ...lap, duel });
    assert.equal(payload.url, `https://padok.bg/game?track=monza&rival=7&${UTM}&utm_campaign=lap`);
    assert.equal(payload.text, 'Бих Иван П. на Монца с 0,412\u00a0с — твой ред');
});

check('the sector squares and the gap to a target (W4.11): official laps only, never „Целта"', () => {
    assert.deepEqual(
        Object.fromEntries(Object.entries(SECTOR_EMOJI).map(([state, square]) => [state, square.codePointAt(0).toString(16)])),
        { purple: '1f7ea', green: '1f7e9', yellow: '1f7e8', none: '2b1c' },
    );
    assert.ok(Object.isFrozen(SECTOR_EMOJI));

    const lap = { kind: 'lap', trackName: 'Монца', lapMs: 81234 };
    const base = shareText(lap);
    assert.equal(shareText({ ...lap, sectorStates: ['purple', 'green', 'yellow'] }), `${base}\n${PURPLE}${GREEN}${YELLOW}`);
    assert.equal(shareText({ ...lap, sectorStates: ['none', 'green', 'none'] }), `${base}\n${WHITE}${GREEN}${WHITE}`);
    assert.equal(shareText({ ...lap, targetGap: { tier: 'silver', ms: 300 } }), `${base}\n+0,3\u00a0с от Сребро`);
    assert.equal(
        shareText({ ...lap, tier: 'gold', sectorStates: ['purple', 'purple', 'green'], targetGap: { tier: 'gold', ms: -1449 } }),
        `${shareText({ ...lap, tier: 'gold' })}\n${PURPLE}${PURPLE}${GREEN} −1,4\u00a0с от Злато`,
    );
    for (const sectorStates of [null, [], ['none', 'none', 'none'], ['purple', 'green', 'yellow', 'purple'], 'purple', [1, 2, 3], ['toString']]) {
        assert.equal(shareText({ ...lap, sectorStates }), base, JSON.stringify(sectorStates));
    }
    assert.equal(sectorLine(['purple', 'odd', 'green']), `${PURPLE}${WHITE}${GREEN}`, 'an unknown state is a white square');
    assert.equal(sectorLine(['green']), GREEN, 'a lap with one sector');

    const claims = { sectorStates: ['purple', 'green', 'yellow'], targetGap: { tier: 'gold', ms: -400 } };
    assert.equal(shareText({ ...lap, ...claims, unofficial: true }), shareText({ ...lap, unofficial: true }), 'an unofficial lap claims nothing');
    assert.equal(shareText({ kind: 'race', trackName: 'Монца', position: 2, ...claims }), shareText({ kind: 'race', trackName: 'Монца', position: 2 }));
    assert.doesNotMatch(shareText({ ...lap, ...claims }), /Цел/);
});

check('targetGapPhrase: tenths as bgFormat.js writes them, ± when even, named by the tier', () => {
    assert.deepEqual(targetGapPhrase({ tier: 'gold', ms: -400 }), { text: '−0,4\u00a0с от Злато', ahead: true });
    assert.deepEqual(targetGapPhrase({ tier: 'silver', ms: 300 }), { text: '+0,3\u00a0с от Сребро', ahead: false });
    assert.deepEqual(targetGapPhrase({ tier: 'bronze', ms: 49 }), { text: '±0,0\u00a0с от Бронз', ahead: null });
    assert.deepEqual(targetGapPhrase({ tier: 'bronze', ms: -49 }), { text: '±0,0\u00a0с от Бронз', ahead: null });
    assert.equal(targetGapPhrase({ tier: 'gold', ms: -12345 }).text, '−12,3\u00a0с от Злато');
    assert.equal(targetGapPhrase({ tier: 'gold', ms: 150 }).text, '+0,2\u00a0с от Злато', 'half a tenth rounds away from zero');
    assert.equal(targetGapPhrase({ tier: 'gold', ms: -150 }).text, '−0,2\u00a0с от Злато', 'the same either way');
    assert.equal(targetGapPhrase({ tier: 'gold', ms: -400 }).text.codePointAt(0), 0x2212, 'the split chip\'s minus');
    for (const gap of [null, undefined, {}, { tier: 'platinum', ms: 100 }, { tier: 'Gold', ms: 100 }, { tier: 'toString', ms: 1 },
        { tier: 'gold', ms: Number.NaN }, { tier: 'gold', ms: '400' }, { tier: 'gold' }]) {
        assert.equal(targetGapPhrase(gap), null, JSON.stringify(gap));
    }
});

check('race text with the level (W3.4): the server\'s board label before the format', () => {
    assert.equal(
        shareText({ kind: 'race', trackName: 'Ред Бул Ринг', position: 2, laps: 1, level: 'novak' }),
        'Финиширах П2 на Ред Бул Ринг в играта на Падок — Новак, 1 обиколка срещу 5 съперници. Ще ме биеш ли?',
    );
    assert.equal(
        shareText({ kind: 'story', trackName: 'Монако', position: 1, laps: 3, level: 'champion' }),
        'Финиширах П1 на Монако в играта на Падок — Шампион, 3 обиколки срещу 5 съперници. Ще ме биеш ли?',
    );
    assert.equal(raceFormatPhrase(1, 5, 'pilot'), 'Пилот, 1 обиколка срещу 5 съперници');
    for (const level of ['legend', 'Novak', 'toString', '', null, undefined, 3]) {
        assert.equal(raceFormatPhrase(3, 5, level), '3 обиколки срещу 5 съперници', String(level));
    }
});

check('the copies agree: level names (raceLevels.js), Чичо Падок (lapTargets.js) and his targets (lapTiers.js)', () => {
    assert.deepEqual(Object.keys(RACE_LEVEL_NAMES).sort(), RACE_LEVEL_OPTIONS.map((o) => o.v).sort());
    for (const option of RACE_LEVEL_OPTIONS) {
        assert.equal(RACE_LEVEL_NAMES[option.v], levelName(option.v), option.v);
    }
    assert.equal(OFFICIAL_NAME, OFFICIAL_GHOST_NAME);
    assert.deepEqual(TIER_SHARE_NAMES, TIER_NAMES);
    assert.ok(Object.isFrozen(RACE_LEVEL_NAMES) && Object.isFrozen(TIER_SHARE_NAMES));
});

check('race text with the Bulgarian ordinal П', () => {
    assert.equal(
        shareText({ kind: 'race', trackName: 'Ред Бул Ринг', position: 3 }),
        'Финиширах П3 на Ред Бул Ринг в играта на Падок — 3 обиколки срещу 5 съперници. Ще ме биеш ли?',
    );
    assert.equal(
        shareText({ kind: 'race', trackName: 'Монца', position: 1, laps: 3, rivals: 5, unofficial: true, lapMs: 1 }),
        'Финиширах П1 на Монца в играта на Падок — 3 обиколки срещу 5 съперници. Ще ме биеш ли?',
        'a race text carries no lap time and no „(неофициално)"',
    );
    assert.equal(
        shareText({ kind: 'race', trackName: 'Монако', position: 6, laps: 1, rivals: 1 }),
        'Финиширах П6 на Монако в играта на Падок — 1 обиколка срещу 1 съперник. Ще ме биеш ли?',
        'singular forms',
    );
});

check('story text follows the result: race with a position, lap without', () => {
    assert.equal(
        shareText({ kind: 'story', trackName: 'Баку', position: 2 }),
        shareText({ kind: 'race', trackName: 'Баку', position: 2 }),
    );
    assert.equal(
        shareText({ kind: 'story', trackName: 'Баку', lapMs: 125300 }),
        shareText({ kind: 'lap', trackName: 'Баку', lapMs: 125300 }),
    );
});

check('missing data degrades to natural Bulgarian, never „undefined" or „NaN"', () => {
    assert.equal(shareText({ kind: 'lap', trackName: 'Баку' }), 'Карах Баку в играта на Падок. Можеш ли по-бързо?');
    assert.equal(shareText({ kind: 'lap', trackName: 'Баку', lapMs: Number.NaN, unofficial: true }), 'Карах Баку в играта на Падок. Можеш ли по-бързо?');
    assert.equal(shareText({ kind: 'lap', lapMs: 92418 }), 'Карах обиколка за 1:32.418 в играта на Падок. Можеш ли по-бързо?');
    assert.equal(
        shareText({ kind: 'race', trackName: 'Монца', position: 0 }),
        'Карах състезание на Монца в играта на Падок — 3 обиколки срещу 5 съперници. Ще ме биеш ли?',
    );
    assert.equal(
        shareText({ kind: 'race', position: 4 }),
        'Финиширах П4 в играта на Падок — 3 обиколки срещу 5 съперници. Ще ме биеш ли?',
    );
    assert.equal(
        shareText({ kind: 'race', trackName: 'Монца', position: 2, laps: 0, rivals: -1 }),
        shareText({ kind: 'race', trackName: 'Монца', position: 2 }),
        'nonsense counts fall back to the real format',
    );
    for (const text of [shareText({ kind: 'lap' }), shareText({ kind: 'race' }), shareText({ kind: 'story' })]) {
        assert.doesNotMatch(text, /undefined|null|NaN/);
    }
});

check('lap times: exact integer maths, never „0:60.000"', () => {
    assert.equal(formatShareLap(92418), '1:32.418');
    assert.equal(formatShareLap(92418.4), '1:32.418');
    assert.equal(formatShareLap(59999.6), '1:00.000');
    assert.equal(formatShareLap(59999.4), '0:59.999');
    assert.equal(formatShareLap(5), '0:00.005');
    assert.equal(formatShareLap(725345), '12:05.345');
    assert.equal(formatShareLap(3600000), '60:00.000');
});

check('brand-safe copy: „Падок", never F1, Хронометър or Симулатор', () => {
    const samples = [
        SHARE_TITLE,
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418 }),
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418, unofficial: true }),
        shareText({ kind: 'race', trackName: 'Ред Бул Ринг', position: 3 }),
        shareText({ kind: 'race', trackName: 'Ред Бул Ринг', position: 3, laps: 1, level: 'novak' }),
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418, tier: 'gold' }),
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418, tier: 'bronze' }),
        shareText({ kind: 'lap', trackName: 'Ред Бул Ринг', lapMs: 92418, beatOfficial: true }),
    ];
    for (const text of samples) {
        assert.doesNotMatch(text, /F1|Ф1|Хронометър|Симулатор/i);
    }
    assert.equal(SHARE_TITLE, 'Играта на Падок');
});

// ---------------------------------------------------------------------------
// sharePayload, shareMode
// ---------------------------------------------------------------------------

check('sharePayload is title + text + url of the same options', () => {
    const options = { origin: ORIGIN, slug: 'red_bull_ring', kind: 'lap', rivalUserId: 12, trackName: 'Ред Бул Ринг', lapMs: 92418 };
    assert.deepEqual(sharePayload(options), {
        title: 'Играта на Падок',
        text: 'Карах Ред Бул Ринг за 1:32.418 в играта на Падок. Можеш ли по-бързо?',
        url: `https://padok.bg/game?track=red_bull_ring&rival=12&${UTM}&utm_campaign=lap`,
    });
    const race = sharePayload({ origin: ORIGIN, slug: 'monza', kind: 'race', raceRivalUserId: 9, trackName: 'Монца', position: 2 });
    assert.equal(race.text, 'Финиширах П2 на Монца в играта на Падок — 3 обиколки срещу 5 съперници. Ще ме биеш ли?');
    assert.equal(race.url, `https://padok.bg/game?track=monza&raceRival=9&${UTM}&utm_campaign=race`);
});

check('shareMode reads the browser without calling anything', () => {
    const none = { native: false, files: false, clipboard: false };
    assert.deepEqual(shareMode(undefined), none, 'SSR');
    assert.deepEqual(shareMode(null), none);
    assert.deepEqual(shareMode({}), none, 'an in-app browser without Web Share');
    assert.deepEqual(shareMode({ share: 'yes', canShare: 1, clipboard: {} }), none, 'only functions count');

    let called = 0;
    const nav = {
        share: () => called++,
        canShare: () => called++,
        clipboard: { writeText: () => called++ },
    };
    assert.deepEqual(shareMode(nav), { native: true, files: true, clipboard: true });
    assert.equal(called, 0);
    assert.deepEqual(shareMode({ share() {} }), { native: true, files: false, clipboard: false });
});

check('shouldWarmStory: the Story is drawn ahead only on WebKit, never under Data Saver', () => {
    const files = { share() {}, canShare() {} };
    const ua = {
        iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
        iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1',
        iphoneInstagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 389.0.0.29.88',
        ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
        macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
        macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
        androidChrome: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36',
        windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0',
    };
    for (const name of ['iphoneSafari', 'iphoneChrome', 'iphoneInstagram', 'macSafari']) {
        assert.equal(shouldWarmStory({ ...files, userAgent: ua[name], maxTouchPoints: 5 }), true, name);
    }
    assert.equal(shouldWarmStory({ ...files, userAgent: ua.ipadDesktopMode, maxTouchPoints: 5 }), true, 'iPadOS as a Mac');
    for (const name of ['macChrome', 'androidChrome', 'windowsEdge']) {
        assert.equal(shouldWarmStory({ ...files, userAgent: ua[name], maxTouchPoints: 5 }), false, `${name} (touch)`);
        assert.equal(shouldWarmStory({ ...files, userAgent: ua[name], maxTouchPoints: 0 }), false, name);
    }
    assert.equal(shouldWarmStory({ ...files, userAgent: ua.iphoneSafari, connection: { saveData: true } }), false, 'Data Saver');
    assert.equal(shouldWarmStory({ share() {}, userAgent: ua.iphoneSafari }), false, 'no file sharing: nothing to warm');
    assert.equal(shouldWarmStory(undefined), false, 'SSR');
    assert.equal(shouldWarmStory({ ...files }), false, 'no user agent');
});

// ---------------------------------------------------------------------------
// Consistency with the game and the Story card, and module hygiene
// ---------------------------------------------------------------------------

check('the race format mirrors race.js', () => {
    assert.equal(RACE_LAPS_DEFAULT, RACE_TOTAL_LAPS);
    assert.equal(RACE_RIVALS_DEFAULT, RACE_OPPONENTS);
    assert.equal(raceFormatPhrase(), `${RACE_TOTAL_LAPS} обиколки срещу ${RACE_OPPONENTS} съперници`);
});

check('the share text and the race Story print the same format phrase', () => {
    const storyLine = (laps, rivals, level) => storyCardLayout({ kind: 'race', trackName: 'Монца', position: 2, totalMs: 300000, laps, rivals, level })
        .ops.filter((op) => op.kind === 'text')
        .map((op) => op.runs.map(([text]) => text).join(''))
        .find((text) => /обиколк/.test(text));
    for (const [laps, rivals] of [[3, 5], [1, 1], [2, 5], [5, 2], [undefined, undefined], [0, -2]]) {
        assert.equal(storyLine(laps, rivals), raceFormatPhrase(laps, rivals), `${laps}/${rivals}`);
    }
    for (const level of ['novak', 'pilot', 'champion', 'legend', null]) {
        assert.equal(storyLine(1, 5, level), raceFormatPhrase(1, 5, level), String(level));
    }
});

check('page-only: bgFormat.js, a page-shared leaf, is its one import; Game.js never imports it', () => {
    const source = readFileSync(new URL('../../resources/js/game/shareLinks.js', import.meta.url), 'utf8');
    assert.deepEqual(source.match(/^[ \t]*import\s.*$/gm), ["import { bgSeconds, bgSignedSeconds } from './bgFormat.js';"]);
    assert.doesNotMatch(source, /\bimport\s*\(/, 'no dynamic import');
    assert.doesNotMatch(source, /^\s*(?:const|let|var)\s+\w+\s*=\s*(?:window|document|navigator)\b/m, 'no DOM at module top level');

    const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');
    assert.doesNotMatch(
        game,
        /(?:\bfrom|\bimport\s*\()\s*['"][^'"]*\/(?:shareLinks|creativeCapture|shareCard)(?:\.js)?['"]/,
        'Game.js stays free of the page-only share modules',
    );
});

console.log(`Share links: ${checks} checks passed.`);
