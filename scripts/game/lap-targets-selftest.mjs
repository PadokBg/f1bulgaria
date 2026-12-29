/**
 * The lap against its target, as copy (lapTargets.js):
 *
 * - formatTenths: cut (never rounded up) to tenths via whole milliseconds,
 *   minutes past an hour, junk;
 * - targetCumulative: S1, S1 + S2 and the lap from Game.getTarget();
 *   missing or partial sectors, a lap without lapMs;
 * - splitChip: the three target kinds („Цел“, „Личен“, the rival's short
 *   name), the ± sign (U+2212 for faster), an even split, the chip always
 *   adding up, no target (race mode), no live split;
 * - invalidReasonCopy („Срязан завой при 11% от обиколката.“), the limits
 *   and start reasons and the fallback; unofficialTimeLine for the close-out;
 * - W3.6: „Цел“ stays the label on the official ghost's number, whatever
 *   name Game gives him (roadmap W3.6, plan A6.2); his three targets
 *   (lapTiers.js) from the ghost JSON (Сребро = his own lap; a ghost without
 *   `tiers` is Сребро only; malformed tiers dropped), the standing and the
 *   targets a lap wins, the next unbeaten target on the chip (its own
 *   sectors and name) also from lap 2 on, when the car on the track is the
 *   personal best, the result's line, and Чичо Падок as the board sends him
 *   (officialFromBoard);
 * - W5's lobby text: the board's row 0 (W5-D13), the season chip and the
 *   lock time in Europe/Sofia from a fixed month table (the DST day, a
 *   midnight crossing, summer), the hotlap toast, the reaction readout and
 *   the steering labels;
 * - both modules stay page-only (the page-shared leaves only) and off the Game
 *   side;
 *   lapTiers.js stays out of the page chunk (only import() there).
 *
 *   node scripts/game/lap-targets-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    OFFICIAL_GHOST_NAME, STEER_LABELS, formatTenths, hotlapToastText, invalidReasonCopy, lockTimeText, officialBoardRow, reactionText,
    seasonChipText, splitChip, steerLabel, targetCumulative, targetLabel, unofficialTimeLine,
} from '../../resources/js/game/lapTargets.js';
import {
    TIER_KEYS, TIER_NAMES, chipTarget, officialFromBoard, officialTiers, tierResultLine, tierStanding, tiersEarned, topTier,
} from '../../resources/js/game/lapTiers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MINUS = '−';

let checks = 0;
function check(name, test) {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

const official = { kind: 'official', lapMs: 163075, sectorsMs: [58100, 60200, 44775], name: null };
const personal = { kind: 'personal', lapMs: 170000, sectorsMs: [61000, 62000, 47000], name: null };
const rival = { kind: 'rival', lapMs: 175000, sectorsMs: [60000, 61300, 53700], name: 'Иван П.' };

check('formatTenths: m:ss.t, cut to tenths through whole milliseconds', () => {
    const table = [
        [64.269, '1:04.2'],
        [58.1, '0:58.1'],
        [58.19999, '0:58.2'], // 58.19999 s is 58 200 ms: the sim's resolution is 1 ms
        [58.1994, '0:58.1'],
        [0, '0:00.0'],
        [0.05, '0:00.0'],
        [9.99, '0:09.9'],
        [59.99, '0:59.9'],
        [60, '1:00.0'],
        [119.95, '1:59.9'],
        [192.48, '3:12.4'],
        [3725.3, '62:05.3'],
    ];
    for (const [seconds, expected] of table) {
        assert.equal(formatTenths(seconds), expected, String(seconds));
    }
    for (const junk of [null, undefined, Number.NaN, Infinity, -1, '64.2']) {
        assert.equal(formatTenths(junk), '-:--.-', String(junk));
    }
});

check('targetCumulative: S1, S1 + S2 and the lap, in seconds', () => {
    assert.deepEqual(targetCumulative(official), [58.1, 118.3, 163.075]);
    assert.deepEqual(targetCumulative({ ...official, sectorsMs: null }), [null, null, 163.075], 'an old ghost without sectors');
    assert.deepEqual(targetCumulative({ ...official, sectorsMs: [58100, null, null] }), [58.1, null, 163.075]);
    assert.deepEqual(targetCumulative({ ...official, sectorsMs: [null, 60200, 44775] }), [null, null, 163.075], 'S2 alone means nothing');
    assert.deepEqual(targetCumulative({ ...official, lapMs: null }), [58.1, 118.3, 163.075], 'the lap from the three sectors');
    assert.deepEqual(targetCumulative({ ...official, lapMs: null, sectorsMs: [58100, 60200, null] }), [58.1, 118.3, null]);
    assert.deepEqual(targetCumulative({ ...official, sectorsMs: [58100, -5, 0] }), [58.1, null, 163.075], 'junk sectors');
    assert.deepEqual(targetCumulative(null), [null, null, null]);
    assert.deepEqual(targetCumulative(undefined), [null, null, null]);
});

check('targetLabel: „Цел“ on his number (A6.2), one of his targets by its name, „Личен“ or the rival\'s short name', () => {
    assert.equal(targetLabel(official), 'Цел', 'a Game that sends no name (before W3b\'s Game.js)');
    assert.equal(targetLabel({ ...official, name: OFFICIAL_GHOST_NAME }), 'Цел', 'W3b\'s Game names him; the number keeps „Цел“');
    assert.equal(targetLabel({ ...official, name: '  ' }), 'Цел');
    assert.equal(targetLabel(personal), 'Личен');
    assert.equal(targetLabel({ ...personal, name: 'Чичо Падок' }), 'Личен', 'only the official ghost takes a name');
    assert.equal(targetLabel(rival), 'Иван П.');
    assert.equal(targetLabel({ ...rival, name: '  ' }), 'Съперник');
    assert.equal(targetLabel({ ...rival, name: null }), 'Съперник');
    assert.equal(targetLabel({ kind: 'mystery' }), 'Цел');
    assert.equal(targetLabel({ kind: 'constructor' }), 'Цел', 'never a prototype member');
    assert.equal(targetLabel({ kind: 'official', tier: 'gold', name: 'Злато' }), 'Злато', 'one of his targets, by its name (chipTarget)');
    assert.equal(targetLabel({ kind: 'official', tier: 'gold', name: ' ' }), 'Цел');
    assert.equal(targetLabel(chipTarget({ kind: 'official', name: OFFICIAL_GHOST_NAME, lapMs: 2, tiers: { bronze: { lapMs: 3 } } }, null)), 'Бронз');
    assert.equal(targetLabel(null), null);
});

// The official ghost as W3b's Game.js gives it (C6): Сребро is its own lap.
const chicho = {
    kind: 'official',
    name: OFFICIAL_GHOST_NAME,
    lapMs: 163075,
    sectorsMs: [58100, 60200, 44775],
    tiers: {
        bronze: { lapMs: 170000, sectorsMs: [60500, 62800, 46700] },
        silver: { lapMs: 163075, sectorsMs: [58100, 60200, 44775] },
        gold: { lapMs: 158000, sectorsMs: [56300, 58300, 43400] },
    },
};

// Чичо Падок as GET /game/leaderboard/{track} sends him (`official`, W3.6;
// snake_case like the rest of the API).
const boardChicho = {
    lap_ms: 163075,
    sectors_ms: [58100, 60200, 44775],
    tiers: {
        bronze: { lap_ms: 170000, sectors_ms: [60500, 62800, 46700] },
        silver: { lap_ms: 163075, sectors_ms: [58100, 60200, 44775] },
        gold: { lap_ms: 158000, sectors_ms: [56300, 58300, 43400] },
    },
};

check('officialTiers: Бронз, Сребро (the ghost\'s own lap), Злато; Сребро only without tiers; junk dropped', () => {
    assert.equal(OFFICIAL_GHOST_NAME, 'Чичо Падок');
    assert.deepEqual(TIER_KEYS, ['bronze', 'silver', 'gold']);
    assert.deepEqual(TIER_NAMES, { bronze: 'Бронз', silver: 'Сребро', gold: 'Злато' });
    assert.ok(Object.isFrozen(TIER_KEYS) && Object.isFrozen(TIER_NAMES));

    assert.deepEqual(officialTiers(chicho), [
        { key: 'bronze', name: 'Бронз', lapMs: 170000, sectorsMs: [60500, 62800, 46700] },
        { key: 'silver', name: 'Сребро', lapMs: 163075, sectorsMs: [58100, 60200, 44775] },
        { key: 'gold', name: 'Злато', lapMs: 158000, sectorsMs: [56300, 58300, 43400] },
    ]);
    // Сребро is the car on the track: the target's own lap, whatever tiers.silver says.
    assert.equal(officialTiers({ ...chicho, tiers: { ...chicho.tiers, silver: { lapMs: 1 } } })[1].lapMs, 163075);
    // C3: a ghost without tiers is "Сребро only".
    assert.deepEqual(officialTiers({ ...chicho, tiers: undefined }), [
        { key: 'silver', name: 'Сребро', lapMs: 163075, sectorsMs: [58100, 60200, 44775] },
    ]);
    assert.deepEqual(officialTiers(official).map((t) => t.key), ['silver'], 'today\'s Game: no name, no tiers');
    // A target that does not bracket Сребро is dropped, the other kept.
    assert.deepEqual(officialTiers({ ...chicho, tiers: { ...chicho.tiers, bronze: { lapMs: 160000 } } }).map((t) => t.key), ['silver', 'gold']);
    assert.deepEqual(officialTiers({ ...chicho, tiers: { ...chicho.tiers, gold: { lapMs: 163075 } } }).map((t) => t.key), ['bronze', 'silver'], 'a draw is not faster');
    assert.deepEqual(officialTiers({ ...chicho, tiers: { bronze: { lapMs: '170000' }, gold: { lapMs: -1 } } }).map((t) => t.key), ['silver']);
    assert.deepEqual(officialTiers({ ...chicho, tiers: 'gold' }).map((t) => t.key), ['silver']);
    assert.deepEqual(officialTiers({ ...chicho, tiers: null }).map((t) => t.key), ['silver']);
    // Bad sectors: the lap stays, the sectors go (a chip without them shows the lap only).
    assert.equal(officialTiers({ ...chicho, tiers: { ...chicho.tiers, gold: { lapMs: 158000, sectorsMs: [56300, null, 43400] } } })[2].sectorsMs, null);
    assert.equal(officialTiers({ ...chicho, sectorsMs: null })[1].sectorsMs, null);
    // Not the official ghost, or no lap time: no targets.
    for (const target of [personal, rival, null, undefined, { ...chicho, lapMs: null }, { ...chicho, kind: 'personal' }]) {
        assert.deepEqual(officialTiers(target), [], JSON.stringify(target));
    }
    // The input is never touched.
    const copy = structuredClone(chicho);
    officialTiers(copy)[0].sectorsMs.push(1);
    assert.deepEqual(copy, chicho);
});

check('tierStanding, tiersEarned, topTier: strictly faster beats a target', () => {
    const tiers = officialTiers(chicho);
    assert.deepEqual(tierStanding(tiers, null).rows.map((r) => r.beaten), [false, false, false], 'no best yet');
    assert.equal(tierStanding(tiers, null).next.key, 'bronze');
    assert.deepEqual(tierStanding(tiers, 170000).rows.map((r) => r.beaten), [false, false, false], 'a draw is not a win');
    assert.deepEqual(tierStanding(tiers, 169999).rows.map((r) => r.beaten), [true, false, false]);
    assert.equal(tierStanding(tiers, 169999).next.key, 'silver');
    assert.equal(tierStanding(tiers, 160000).next.key, 'gold');
    assert.equal(tierStanding(tiers, 150000).next, null, 'all three');
    assert.deepEqual(tierStanding([], 150000), { rows: [], next: null });
    assert.deepEqual(tierStanding(null, 150000), { rows: [], next: null });
    assert.equal(tierStanding(tiers, -5).next.key, 'bronze', 'junk is no best');

    assert.deepEqual(tiersEarned(tiers, null, 165000), ['bronze']);
    assert.deepEqual(tiersEarned(tiers, 175000, 160000), ['bronze', 'silver']);
    assert.deepEqual(tiersEarned(tiers, 165000, 157000), ['silver', 'gold']);
    assert.deepEqual(tiersEarned(tiers, 160000, 160000), [], 'no improvement');
    assert.deepEqual(tiersEarned(tiers, 160000, 180000), [], 'a slower lap takes nothing back');
    assert.deepEqual(tiersEarned(officialTiers(official), null, 160000), ['silver'], 'a Сребро-only ghost: beating his lap');

    assert.equal(topTier(tiers, 171000), null);
    assert.equal(topTier(tiers, 169000), 'bronze');
    assert.equal(topTier(tiers, 163000), 'silver');
    assert.equal(topTier(tiers, 157999), 'gold');
    assert.equal(topTier([], 1), null);
});

check('chipTarget: the next unbeaten target with its own sectors and name; everything else is itself', () => {
    assert.deepEqual(chipTarget(chicho, null), { kind: 'official', tier: 'bronze', name: 'Бронз', lapMs: 170000, sectorsMs: [60500, 62800, 46700] });
    assert.equal(chipTarget(chicho, 169000).tier, 'silver');
    assert.deepEqual(chipTarget(chicho, 169000).sectorsMs, [58100, 60200, 44775]);
    assert.equal(chipTarget(chicho, 160000).tier, 'gold');
    assert.equal(chipTarget(chicho, 150000).tier, 'gold', 'all beaten: Злато stays the reference');
    // The chip says whose split it is.
    assert.equal(splitChip(0, 64.269, chipTarget(chicho, null)).text, 'С1 1:04.2 · Бронз 1:00.5 (+3,7)');
    assert.equal(splitChip(1, 115.04, chipTarget(chicho, 169000)).text, `С2 1:55.0 · Сребро 1:58.3 (${MINUS}3,3)`);
    assert.equal(splitChip(2, 157.9, chipTarget(chicho, 160000)).text, `Обиколка 2:37.9 · Злато 2:38.0 (${MINUS}0,1)`);
    // Сребро only (no tiers): the ghost itself, „Цел“ on its number.
    const silverOnly = { ...chicho, tiers: undefined };
    assert.equal(chipTarget(silverOnly, null), silverOnly);
    assert.equal(splitChip(0, 64.269, chipTarget(silverOnly, null)).text, 'С1 1:04.2 · Цел 0:58.1 (+6,1)');
    assert.equal(splitChip(0, 64.269, chipTarget(official, null)).text, 'С1 1:04.2 · Цел 0:58.1 (+6,1)', 'today\'s Game: unchanged');
    for (const target of [personal, rival]) {
        assert.equal(chipTarget(target, 1), target, 'nothing known about him: itself');
    }
    assert.equal(chipTarget(null, 1), null);
    assert.equal(chipTarget(undefined, 1), null);

    // From lap 2 on (Game's target is the personal best) or on a later visit
    // (the device's own ghost kept his from loading): his targets as the page
    // knows him on the track (`official`).
    assert.deepEqual(chipTarget(personal, 170000, chicho), { kind: 'official', tier: 'bronze', name: 'Бронз', lapMs: 170000, sectorsMs: [60500, 62800, 46700] }, 'a draw with Бронз is not a win');
    assert.equal(chipTarget(personal, 169999, chicho).tier, 'silver');
    assert.equal(chipTarget(personal, null, chicho).tier, 'bronze', 'no best known: the first target');
    assert.equal(splitChip(0, 64.269, chipTarget(personal, 165000, chicho)).text, 'С1 1:04.2 · Сребро 0:58.1 (+6,1)');
    assert.equal(chipTarget(personal, 150000, chicho), personal, 'all three beaten: the car on the track, faster than Злато');
    assert.equal(chipTarget(chicho, 150000, chicho).tier, 'gold', 'he is the car on the track: Злато stays');
    assert.equal(chipTarget(personal, 165000, silverOnly), personal, 'a ghost without targets adds nothing');
    assert.equal(chipTarget(personal, 165000, officialFromBoard(boardChicho)).tier, 'silver', 'the board\'s record of him works the same');
    // A duel compares with the rival, a race (no target) with nothing.
    assert.equal(chipTarget(rival, 1, chicho), rival);
    assert.equal(chipTarget(null, 1, chicho), null);
    assert.equal(splitChip(0, 64.2, chipTarget(null, 1, chicho)).targetTime, null, 'race mode: no chip target');
});

check('officialFromBoard: the board\'s `official` in Game.getTarget()\'s shape, junk dropped', () => {
    const him = officialFromBoard(boardChicho);
    assert.deepEqual(him, {
        kind: 'official',
        lapMs: 163075,
        sectorsMs: [58100, 60200, 44775],
        tiers: {
            bronze: { lapMs: 170000, sectorsMs: [60500, 62800, 46700] },
            silver: { lapMs: 163075, sectorsMs: [58100, 60200, 44775] },
            gold: { lapMs: 158000, sectorsMs: [56300, 58300, 43400] },
        },
    });
    // The same targets as Game's record of him.
    assert.deepEqual(officialTiers(him), officialTiers(chicho));
    // A ghost without tiers: Сребро only; without sectors: the lap alone.
    assert.deepEqual(officialTiers(officialFromBoard({ ...boardChicho, tiers: null })).map((t) => t.key), ['silver']);
    assert.deepEqual(officialFromBoard({ lap_ms: 1000 }), { kind: 'official', lapMs: 1000, sectorsMs: null, tiers: {} });
    const junkTiers = { bronze: { lap_ms: '170000' }, gold: { lap_ms: 0 }, platinum: { lap_ms: 1 } };
    assert.deepEqual(officialFromBoard({ ...boardChicho, tiers: junkTiers }).tiers, {});
    for (const junk of [null, undefined, {}, { lap_ms: null }, { lap_ms: -1 }, { lap_ms: '163075' }, 'official']) {
        assert.equal(officialFromBoard(junk), null, JSON.stringify(junk));
    }
    // The input is never touched.
    const copy = structuredClone(boardChicho);
    officialFromBoard(copy).sectorsMs.push(1);
    assert.deepEqual(copy, boardChicho);
});

check('tierResultLine: the targets won, else the next one and the gap, else all three', () => {
    const tiers = officialTiers(chicho);
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: null, bestAfterMs: 165000 }), { earned: ['bronze'], text: 'Взе Бронз!' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: 175000, bestAfterMs: 160000 }), { earned: ['bronze', 'silver'], text: 'Взе Бронз и Сребро!' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: null, bestAfterMs: 150000 }), { earned: ['bronze', 'silver', 'gold'], text: 'Взе Бронз, Сребро и Злато!' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: 165000, bestAfterMs: 165000 }), { earned: [], text: 'Следваща цел: Сребро 2:43.075 · още 1,925\u00a0с' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: 158684, bestAfterMs: 158684 }), { earned: [], text: 'Следваща цел: Злато 2:38.000 · още 0,684\u00a0с' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: null, bestAfterMs: null }), { earned: [], text: 'Следваща цел: Бронз 2:50.000' });
    assert.deepEqual(tierResultLine({ tiers, bestBeforeMs: 150000, bestAfterMs: 150000 }), { earned: [], text: 'Бронз, Сребро и Злато са твои.' });
    // Сребро only, or no ghost: no line (the result's target line names him).
    assert.equal(tierResultLine({ tiers: officialTiers(official), bestBeforeMs: null, bestAfterMs: 150000 }), null);
    assert.equal(tierResultLine({ tiers: [], bestAfterMs: 1 }), null);
    assert.equal(tierResultLine(), null);
    for (const text of ['Взе Бронз!', 'Следваща цел: Злато 2:38.000 · още 0,684\u00a0с', 'Бронз, Сребро и Злато са твои.']) {
        assert.doesNotMatch(text, /F1|Формула/);
    }
});

check('splitChip: the plan\'s three formats, sign and colour', () => {
    // „С1 1:04.2 · Цел 0:58.1 (+6,1)“
    assert.deepEqual(splitChip(0, 64.269, official), {
        label: 'С1',
        time: '1:04.2',
        targetLabel: 'Цел',
        targetTime: '0:58.1',
        delta: '+6,1',
        ahead: false,
        text: 'С1 1:04.2 · Цел 0:58.1 (+6,1)',
    });
    // „С1 1:04.2 · Личен 1:01.0 (+3,2)“
    assert.equal(splitChip(0, 64.2, personal).text, 'С1 1:04.2 · Личен 1:01.0 (+3,2)');
    // „С2 2:10.9 · Иван П. 2:01.3 (+9,6)“
    assert.equal(splitChip(1, 130.9, rival).text, 'С2 2:10.9 · Иван П. 2:01.3 (+9,6)');

    const faster = splitChip(1, 115.04, official);
    assert.equal(faster.delta, `${MINUS}3,3`, 'U+2212, as format.js formatDelta');
    assert.equal(faster.ahead, true, 'faster than the target: green');
    assert.equal(faster.text, `С2 1:55.0 · Цел 1:58.3 (${MINUS}3,3)`);

    const even = splitChip(0, 58.15, official);
    assert.equal(even.delta, '±0,0');
    assert.equal(even.ahead, false, 'an even split is not ahead');

    // The chip always adds up: the delta is the difference of the times shown.
    let seed = 11;
    for (let i = 0; i < 2000; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const live = 30 + (seed / 0x7fffffff) * 150;
        const chip = splitChip(1, live, official);
        const tenths = (text) => {
            const [minutes, rest] = text.split(':');
            return Number(minutes) * 600 + Math.round(Number(rest) * 10);
        };
        const sign = chip.delta.startsWith('+') ? 1 : chip.delta.startsWith(MINUS) ? -1 : 0;
        const magnitude = Math.round(Number(chip.delta.slice(1).replace(',', '.')) * 10);
        assert.equal(sign * magnitude, tenths(chip.time) - tenths(chip.targetTime), chip.text);
        assert.equal(chip.ahead, sign < 0, chip.text);
    }

    // Big deltas and the lap itself.
    assert.equal(splitChip(0, 125.3, official).delta, '+67,2');
    assert.equal(splitChip(2, 170.4, official).text, 'Обиколка 2:50.4 · Цел 2:43.0 (+7,4)');
});

check('splitChip without a target or a split', () => {
    assert.deepEqual(splitChip(0, 64.2, null), {
        label: 'С1', time: '1:04.2', targetLabel: null, targetTime: null, delta: null, ahead: null, text: 'С1 1:04.2',
    }, 'race mode: the time alone');
    assert.equal(splitChip(1, 130.9, { ...official, sectorsMs: null }).text, 'С2 2:10.9', 'a target without sectors');
    assert.equal(splitChip(2, 170.4, { ...official, sectorsMs: null }).text, 'Обиколка 2:50.4 · Цел 2:43.0 (+7,4)', 'but its lap still compares');
    assert.equal(splitChip(0, null, official), null, 'no split yet');
    assert.equal(splitChip(0, Number.NaN, official), null);
    assert.equal(splitChip(3, 64.2, official), null, 'no fourth sector');
    assert.equal(splitChip(-1, 64.2, official), null);
});

check('invalidReasonCopy and the close-out line', () => {
    assert.equal(invalidReasonCopy({ progress: 0.11, reason: 'cut' }), 'Срязан завой при 11% от обиколката.');
    assert.equal(invalidReasonCopy({ progress: 0.114, reason: 'cut' }), 'Срязан завой при 11% от обиколката.');
    assert.equal(invalidReasonCopy({ progress: 0.8749, reason: 'cut' }), 'Срязан завой при 87% от обиколката.');
    assert.equal(invalidReasonCopy({ progress: 0.001, reason: 'cut' }), 'Срязан завой при 1% от обиколката.', 'never „0%“');
    assert.equal(invalidReasonCopy({ progress: 0.999, reason: 'cut' }), 'Срязан завой при 99% от обиколката.', 'never „100%“');
    assert.equal(invalidReasonCopy({ reason: 'cut' }), 'Срязан завой.');
    assert.equal(invalidReasonCopy({ progress: Number.NaN, reason: 'cut' }), 'Срязан завой.');
    // Over the lap's gain budget: no single corner to blame, so no percentage.
    assert.equal(invalidReasonCopy({ progress: 0.42, reason: 'limits' }), 'Твърде много дребни срязвания в тази обиколка.');
    assert.equal(invalidReasonCopy({ progress: 0, reason: 'start' }), 'Невалидна от старта: последният завой преди линията е срязан.');
    // Solo: a U-turn before the line for a flying start (sim.js SOLO_RUNUP).
    assert.equal(invalidReasonCopy({ progress: 0, reason: 'runup' }), 'Невалидна от старта: преди линията обърна назад.');
    assert.equal(invalidReasonCopy(null), 'Невалидна обиколка.');
    assert.equal(invalidReasonCopy(undefined), 'Невалидна обиколка.');
    assert.equal(invalidReasonCopy({ reason: 'mystery' }), 'Невалидна обиколка.');

    assert.equal(unofficialTimeLine(192.48, official), 'Време 3:12.480 (неофициално) · Цел 2:43.075');
    assert.equal(unofficialTimeLine(192.48, rival), 'Време 3:12.480 (неофициално) · Иван П. 2:55.000');
    assert.equal(unofficialTimeLine(192.48, null), 'Време 3:12.480 (неофициално)', 'no target: no target part');
    assert.equal(unofficialTimeLine(192.48, { kind: 'official', lapMs: null, sectorsMs: null }), 'Време 3:12.480 (неофициално)');
    assert.equal(unofficialTimeLine(null, official), 'Време --:--.--- (неофициално) · Цел 2:43.075');
});

check('W5-D13: the board\'s row 0 is Чичо Падок with his target and „Цел“ in place of a rank', () => {
    assert.deepEqual(officialBoardRow(81046), { name: OFFICIAL_GHOST_NAME, tag: 'Цел', time: '1:21.046' });
    assert.equal(officialBoardRow(163075).time, '2:43.075', 'the board\'s own m:ss.xxx (formatMs)');
    for (const junk of [0, -1, null, undefined, Number.NaN, Number.POSITIVE_INFINITY, '81046']) {
        assert.equal(officialBoardRow(junk), null, String(junk));
    }
});

check('the season chip: the round and the race day in Europe/Sofia, months from a fixed table', () => {
    // 25.10.2026 is the day summer time ends: 19:00 UTC is 21:00 in Sofia.
    assert.equal(seasonChipText({ round: 18, dateUtc: '2026-10-25T19:00:00Z' }), 'Кръг 18 · 25 окт');
    assert.equal(seasonChipText({ slug: 'monza', round: 18, dateUtc: '2026-10-25T19:00:00+00:00', status: 'next' }), 'Кръг 18 · 25 окт', 'the server\'s toIso8601String()');
    assert.equal(seasonChipText({ round: 20, dateUtc: '2026-11-21T23:30:00Z' }), 'Кръг 20 · 22 ное', 'past midnight in Sofia (UTC+2)');
    assert.equal(seasonChipText({ round: 9, dateUtc: '2026-06-30T22:30:00Z' }), 'Кръг 9 · 1 юли', 'past midnight in summer (UTC+3)');
    assert.equal(seasonChipText({ round: 3, dateUtc: null }), 'Кръг 3', 'a round without a date');
    assert.equal(seasonChipText({ round: 3, dateUtc: 'скоро' }), 'Кръг 3', 'an unreadable date is left out');
    for (const season of [null, undefined, {}, { round: null, dateUtc: '2026-10-25T19:00:00Z' }, { round: 0 }, { round: -2 }, { round: 1.5 }, { round: '18' }]) {
        assert.equal(seasonChipText(season), null, JSON.stringify(season));
    }
    const months = Array.from({ length: 12 }, (_, index) => seasonChipText({ round: 1, dateUtc: `2026-${String(index + 1).padStart(2, '0')}-15T12:00:00Z` }).split(' · 15 ')[1]);
    assert.deepEqual(months, ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']);
});

check('the prediction\'s lock time: the home page\'s d.m, H:i in Europe/Sofia', () => {
    assert.equal(lockTimeText('2026-10-24T13:00:00Z'), '24.10, 16:00', 'summer time (UTC+3)');
    assert.equal(lockTimeText('2027-03-07T04:00:00+00:00'), '07.03, 06:00', 'winter time (UTC+2), two-digit day and month');
    assert.equal(lockTimeText('2026-11-21T22:05:00Z'), '22.11, 00:05', 'midnight is 00, never 24');
    for (const junk of [null, undefined, '', 'утре', 1797846307]) {
        assert.equal(lockTimeText(junk), null, String(junk));
    }
});

check('the hotlap toast and the reaction readout', () => {
    assert.deepEqual(hotlapToastText(81046, -214), { time: '1:21.046', delta: `${MINUS}0,214` });
    assert.equal(hotlapToastText(81046, -214).delta.codePointAt(0), 0x2212, 'U+2212, as format.js formatDelta');
    assert.deepEqual(hotlapToastText(81046, 1902), { time: '1:21.046', delta: '+1,902' });
    assert.deepEqual(hotlapToastText(81046, null), { time: '1:21.046', delta: null }, 'the first lap on the track has no delta');
    assert.equal(hotlapToastText(null, -214), null);
    assert.equal(hotlapToastText(0, null), null);
    assert.equal(hotlapToastText(Number.NaN, null), null);

    assert.equal(reactionText(210), 'Реакция 0,21\u00a0с');
    assert.equal(reactionText(1234), 'Реакция 1,23\u00a0с');
    assert.equal(reactionText(215), 'Реакция 0,22\u00a0с', 'rounded to hundredths through whole hundredths');
    assert.equal(reactionText(1000), 'Реакция 1,00\u00a0с');
    for (const junk of [0, -40, null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(reactionText(junk), null, String(junk));
    }
});

check('the steering labels: GameLapRecord::STEER_CLASS_LABELS, nothing for none or an unknown class', () => {
    assert.ok(Object.isFrozen(STEER_LABELS));
    assert.deepEqual(STEER_LABELS, { digital: 'Бутони или клавиши', analog: 'Аналогово (геймпад, наклон)' });
    assert.equal(steerLabel('digital'), 'Бутони или клавиши');
    assert.equal(steerLabel('analog'), 'Аналогово (геймпад, наклон)');
    for (const junk of [null, undefined, '', 'mixed', 'toString', '__proto__', 1]) {
        assert.equal(steerLabel(junk), null, String(junk));
    }
});

check('page-only: page-shared leaves are the only imports of both, never imported by the Game side', () => {
    const vite = readFileSync(join(root, 'vite.config.js'), 'utf8');
    const shared = /PAGE_SHARED_GAME_MODULES = \[([^\]]*)\]/.exec(vite)?.[1] ?? '';
    const leaves = [...shared.matchAll(/'([^']+)'/g)].map((match) => `./${match[1]}`);
    assert.ok(leaves.includes('./format.js') && leaves.includes('./bgFormat.js'), shared);
    const dir = join(root, 'resources/js/game');
    for (const name of ['lapTargets', 'lapTiers']) {
        const source = readFileSync(join(dir, `${name}.js`), 'utf8');
        const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
        assert.ok(imports.includes('./format.js'), name);
        assert.deepEqual(imports.filter((path) => !leaves.includes(path)), [], `${name}: only page-shared leaves`);
        assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(window|document|navigator|localStorage)\b/, name);
        const pattern = new RegExp(`['"\`][^'"\`\\n]*\\/${name}(?:\\.js)?['"\`]`);
        for (const file of readdirSync(dir).filter((entry) => entry.endsWith('.js'))) {
            assert.equal(pattern.test(readFileSync(join(dir, file), 'utf8')), false, `resources/js/game/${file} must not import the page-only ${name}.js`);
        }
    }
    // lapTiers.js is lazy: the page loads it with import() (the split chip),
    // never statically, or the lazy result dialog that imports it would fold
    // the page chunk (GamePageTest's rule for the lazy parts).
    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    assert.doesNotMatch(page, /^\s*import\b[^;]*?from\s*['"]@\/game\/lapTiers\.js['"]/m, 'Index.vue: no static import of lapTiers.js');
});

console.log(`Lap targets: ${checks} checks passed.`);
