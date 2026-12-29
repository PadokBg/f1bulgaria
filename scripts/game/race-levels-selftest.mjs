/**
 * The race's level and format on the page (raceLevels.js), as truth tables,
 * and against the two tables it mirrors:
 *
 * - race.js (the sim): the level keys and grid boxes of RACE_LEVELS, the lap
 *   counts of RACE_FORMAT_LAPS, RACE_OPPONENTS and RACE_TOTAL_LAPS, a trace
 *   without level and laps replaying as the default race, and the chooser's
 *   hints against the bots' pace bands (C1 as calibrated, LB-A19: each
 *   level's bots are faster than the level before at both ends of the band);
 * - config/game.php (the server): the same level keys and names, the same
 *   lap counts, both hardest first, so the six board keys come in the order
 *   the server ranks them (LB-7);
 * - the first race of a device (LB-8, LB-A19 item 5): Новак · Спринт on a
 *   phone and on a desktop, then the player's last pick;
 * - the copy: the board label, the pre-start line, the goal, „1 обиколка“;
 * - the module stays page-only: no imports, never imported by the Game side
 *   (race.js above all).
 *
 *   node scripts/game/race-levels-selftest.mjs [--race=<path to race.js>]
 *
 * --race points at another race.js (a W3b mirror before its landing); by
 * default the repo's own, which is RACE's final race.js from R0 on (test:game
 * runs it without the flag).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    DEFAULT_RACE, FIRST_RACE, RACE_BOARD_KEYS, RACE_FORMAT_OPTIONS, RACE_LEVEL_OPTIONS, RACE_RIVALS,
    boardKeyOf, formatName, gridPosition, isRaceLaps, isRaceLevel, lapsPhrase, levelName, prestartRaceLine,
    raceBoardLabel, raceChoiceFor, raceGoalLine, readBoardKey,
} from '../../resources/js/game/raceLevels.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const raceFlag = process.argv.slice(2).find((arg) => arg.startsWith('--race='));
const racePath = raceFlag ? resolve(raceFlag.slice('--race='.length)) : join(root, 'resources/js/game/race.js');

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

check('the levels and formats: keys, names, grid boxes, lap counts', () => {
    assert.deepEqual(RACE_LEVEL_OPTIONS.map((o) => [o.v, o.l, o.slot]), [
        ['novak', 'Новак', 1],
        ['pilot', 'Пилот', 3],
        ['champion', 'Шампион', 5],
    ]);
    assert.deepEqual(RACE_FORMAT_OPTIONS.map((o) => [o.v, o.l, o.h]), [
        [1, 'Спринт', '1 обиколка'],
        [3, 'Пълно', '3 обиколки'],
    ]);
    assert.equal(RACE_RIVALS, 5);
    assert.deepEqual(DEFAULT_RACE, { level: 'champion', laps: 3 });
    assert.deepEqual(RACE_BOARD_KEYS, ['champion-3', 'champion-1', 'pilot-3', 'pilot-1', 'novak-3', 'novak-1']);
    for (const frozen of [RACE_LEVEL_OPTIONS, RACE_FORMAT_OPTIONS, DEFAULT_RACE, FIRST_RACE, FIRST_RACE.phone, RACE_BOARD_KEYS, ...RACE_LEVEL_OPTIONS]) {
        assert.ok(Object.isFrozen(frozen));
    }
    // The chooser's hints say the grid box the table gives.
    for (const option of RACE_LEVEL_OPTIONS) {
        assert.ok(option.h.startsWith(`От П${option.slot + 1}, `), option.h);
    }

    for (const level of ['novak', 'pilot', 'champion']) {
        assert.equal(isRaceLevel(level), true, level);
    }
    for (const junk of ['Novak', 'NOVAK', 'шампион', 'constructor', 'toString', '__proto__', '', null, undefined, 1, {}, ['novak']]) {
        assert.equal(isRaceLevel(junk), false, String(junk));
    }
    assert.equal(isRaceLaps(1), true);
    assert.equal(isRaceLaps(3), true);
    for (const junk of [0, 2, 4, -1, 1.5, '1', '3', null, undefined, NaN, Infinity, [1]]) {
        assert.equal(isRaceLaps(junk), false, String(junk));
    }
});

check('the first race (LB-8, LB-A19 item 5): Новак · Спринт on a phone and on a desktop, then the last pick', () => {
    assert.deepEqual(FIRST_RACE.phone, { level: 'novak', laps: 1 });
    assert.deepEqual(FIRST_RACE.desktop, { level: 'novak', laps: 1 });
    // Both devices start the same race, so no result below tells them apart:
    // these lines pin the outcome, not the device split (only `true` is a
    // phone). If the two first races part again, give each device a case.
    assert.deepEqual(raceChoiceFor({ isMobile: true }), { level: 'novak', laps: 1 });
    assert.deepEqual(raceChoiceFor({ isMobile: false }), { level: 'novak', laps: 1 });
    assert.deepEqual(raceChoiceFor(), { level: 'novak', laps: 1 }, 'no arguments: a desktop');
    assert.deepEqual(raceChoiceFor({ isMobile: 'yes' }), { level: 'novak', laps: 1 }, 'only true is a phone');
    assert.deepEqual(raceChoiceFor({ isMobile: true, remembered: { level: null, laps: null } }), { level: 'novak', laps: 1 }, 'never picked');

    // The player's last pick wins on every device, part by part.
    assert.deepEqual(raceChoiceFor({ isMobile: true, remembered: { level: 'champion', laps: 3 } }), { level: 'champion', laps: 3 });
    assert.deepEqual(raceChoiceFor({ isMobile: false, remembered: { level: 'pilot', laps: 3 } }), { level: 'pilot', laps: 3 });
    assert.deepEqual(raceChoiceFor({ isMobile: true, remembered: { level: 'pilot', laps: 7 } }), { level: 'pilot', laps: 1 }, 'junk laps: the device\'s');
    assert.deepEqual(raceChoiceFor({ isMobile: false, remembered: { level: 'legend', laps: 3 } }), { level: 'novak', laps: 3 }, 'junk level: the device\'s');
    assert.deepEqual(raceChoiceFor({ isMobile: true, remembered: { level: 'pilot', laps: '3' } }), { level: 'pilot', laps: 1 }, 'a string is not a lap count');
    assert.deepEqual(raceChoiceFor({ isMobile: true, remembered: 'novak-1' }), { level: 'novak', laps: 1 }, 'not an object');

    // A fresh object every time: the page may keep it in a ref.
    assert.notEqual(raceChoiceFor({ isMobile: true }), FIRST_RACE.phone);
});

check('board keys: `{level}-{laps}`, hardest first, a link\'s board= read strictly', () => {
    assert.equal(boardKeyOf({ level: 'novak', laps: 1 }), 'novak-1');
    assert.equal(boardKeyOf({ level: 'champion', laps: 3 }), 'champion-3');
    assert.equal(boardKeyOf(null), 'champion-3', 'the default board');
    assert.equal(boardKeyOf({ level: 'pilot' }), 'pilot-3');
    assert.equal(boardKeyOf({ laps: 1 }), 'champion-1');
    assert.equal(boardKeyOf({ level: 'x', laps: 2 }), 'champion-3');
    // Every level × format is a board, and the round trip holds.
    const all = [];
    for (const level of RACE_LEVEL_OPTIONS) {
        for (const format of RACE_FORMAT_OPTIONS) {
            const key = boardKeyOf({ level: level.v, laps: format.v });
            all.push(key);
            assert.deepEqual(readBoardKey(key), { level: level.v, laps: format.v }, key);
        }
    }
    assert.deepEqual([...all].sort(), [...RACE_BOARD_KEYS].sort());
    for (const junk of ['novak-2', 'Novak-1', 'novak-1 ', 'novak', '-1', 'champion-03', 'constructor-1', '', null, 3, { level: 'novak' }]) {
        assert.equal(readBoardKey(junk), null, String(junk));
    }
});

check('the copy: names, grid positions, „1 обиколка“, the board label, the pre-start line, the goal', () => {
    assert.equal(levelName('novak'), 'Новак');
    assert.equal(levelName('pilot'), 'Пилот');
    assert.equal(levelName('champion'), 'Шампион');
    assert.equal(levelName('nope'), 'Шампион', 'the default race\'s level');
    assert.equal(formatName(1), 'Спринт');
    assert.equal(formatName(3), 'Пълно');
    assert.equal(formatName(2), 'Пълно');
    assert.deepEqual(['novak', 'pilot', 'champion', 'x'].map(gridPosition), [2, 4, 6, 6]);
    assert.equal(lapsPhrase(1), '1 обиколка');
    assert.equal(lapsPhrase(3), '3 обиколки');
    assert.equal(lapsPhrase(2), '2 обиколки', 'any positive count (a running race)');
    assert.equal(lapsPhrase(0), '3 обиколки');
    assert.equal(lapsPhrase('1'), '3 обиколки');

    assert.equal(raceBoardLabel({ level: 'novak', laps: 1 }), 'Новак, 1 обиколка');
    assert.equal(raceBoardLabel({ level: 'pilot', laps: 3 }), 'Пилот, 3 обиколки');
    assert.equal(raceBoardLabel(null), 'Шампион, 3 обиколки');
    assert.equal(prestartRaceLine({ level: 'novak', laps: 1 }), 'Състезание: Новак, 1 обиколка · стартираш от П2');
    assert.equal(prestartRaceLine({ level: 'pilot', laps: 1 }), 'Състезание: Пилот, 1 обиколка · стартираш от П4');
    assert.equal(prestartRaceLine({ level: 'champion', laps: 3 }), 'Състезание: Шампион, 3 обиколки · стартираш от П6');
    assert.equal(raceGoalLine({ level: 'novak', laps: 1 }), 'завърши 1 обиколка. Потегли след изгасването на светлините.');
    assert.equal(raceGoalLine({ level: 'champion', laps: 3 }), 'завърши 3 обиколки. Потегли след изгасването на светлините.');

    // Brand rule and the product's name: the copy says neither "F1" nor an old name.
    const copy = [
        ...RACE_LEVEL_OPTIONS.flatMap((o) => [o.l, o.h]),
        ...RACE_FORMAT_OPTIONS.flatMap((o) => [o.l, o.h]),
        ...RACE_BOARD_KEYS.map((key) => prestartRaceLine(readBoardKey(key))),
        ...RACE_BOARD_KEYS.map((key) => raceGoalLine(readBoardKey(key))),
    ];
    for (const text of copy) {
        assert.doesNotMatch(text, /F1|Формула|Хронометър|Симулатор/, text);
    }
});

// The sim's table: race.js is the source of the grid boxes and the formats.
const race = await import(pathToFileURL(racePath).href);

check(`race.js agrees (${racePath === join(root, 'resources/js/game/race.js') ? 'the repo\'s' : racePath})`, () => {
    assert.ok(
        race.RACE_LEVELS && race.RACE_FORMAT_LAPS,
        'race.js exports no RACE_LEVELS / RACE_FORMAT_LAPS: the W3b race lands at R0 (run with --race=<the RACE mirror\'s race.js> before)',
    );
    assert.deepEqual(Object.keys(race.RACE_LEVELS).sort(), RACE_LEVEL_OPTIONS.map((o) => o.v).sort(), 'the level keys');
    for (const option of RACE_LEVEL_OPTIONS) {
        assert.equal(race.RACE_LEVELS[option.v].slot, option.slot, `${option.v}: the grid box`);
    }
    assert.deepEqual([...race.RACE_FORMAT_LAPS].sort(), RACE_FORMAT_OPTIONS.map((o) => o.v).sort(), 'the lap counts');
    assert.equal(race.RACE_OPPONENTS, RACE_RIVALS, 'the field');
    assert.equal(race.RACE_TOTAL_LAPS, DEFAULT_RACE.laps, 'Пълно');
    // The grid boxes stay distinct and on the grid (gridSlot k = 0 … RACE_OPPONENTS).
    const slots = RACE_LEVEL_OPTIONS.map((o) => o.slot);
    assert.equal(new Set(slots).size, slots.length);
    assert.ok(slots.every((slot) => slot >= 0 && slot <= race.RACE_OPPONENTS));

    // A trace without level and laps is the default race; one with them keeps them.
    const bare = race.decodeRaceTrace(JSON.stringify({ v: 4, rv: race.RACE_VERSION, opponents: race.RACE_OPPONENTS, inputs: '' }));
    assert.equal(bare?.level, DEFAULT_RACE.level, 'absent level');
    assert.equal(bare?.laps, DEFAULT_RACE.laps, 'absent laps');
    for (const key of RACE_BOARD_KEYS) {
        const { level, laps } = readBoardKey(key);
        const decoded = race.decodeRaceTrace(JSON.stringify({ v: 4, rv: race.RACE_VERSION, opponents: race.RACE_OPPONENTS, level, laps, inputs: '' }));
        assert.deepEqual([decoded?.level, decoded?.laps], [level, laps], key);
    }
    assert.equal(race.decodeRaceTrace(JSON.stringify({ v: 4, rv: race.RACE_VERSION, opponents: 5, level: 'legend', laps: 3, inputs: '' })), null, 'an unknown level');
    assert.equal(race.decodeRaceTrace(JSON.stringify({ v: 4, rv: race.RACE_VERSION, opponents: 5, level: 'novak', laps: 2, inputs: '' })), null, 'an unknown format');
});

check('the chooser\'s hints hold on race.js\'s pace bands (C1 as calibrated, LB-A19)', () => {
    // „по-бавни съперници“, „по-бързи съперници“, „най-бързите“ (pinned here,
    // so a new wording comes back to this check): each level's bots are
    // faster than the level before it at both ends of their band.
    assert.deepEqual(RACE_LEVEL_OPTIONS.map((o) => o.h), ['От П2, по-бавни съперници', 'От П4, по-бързи съперници', 'От П6, най-бързите']);
    const bands = RACE_LEVEL_OPTIONS.map((option) => ({ name: option.l, band: race.RACE_LEVELS[option.v] }));
    for (const { name, band } of bands) {
        assert.ok(Number.isFinite(band.paceMin) && Number.isFinite(band.paceMax) && band.paceMin < band.paceMax, `${name}: paceMin < paceMax`);
    }
    for (let i = 1; i < bands.length; i++) {
        const [slower, faster] = [bands[i - 1], bands[i]];
        assert.ok(
            faster.band.paceMin > slower.band.paceMin && faster.band.paceMax > slower.band.paceMax,
            `${faster.name} ${faster.band.paceMin}–${faster.band.paceMax} is not faster than ${slower.name} ${slower.band.paceMin}–${slower.band.paceMax}`,
        );
    }
    console.log(`  (${bands.map(({ name, band }) => `${name} ${band.paceMin}–${band.paceMax}`).join(' · ')})`);
});

check('config/game.php ranks the same six boards, hardest first, with the same names', () => {
    const configPath = join(root, 'config/game.php');
    if (!existsSync(configPath)) {
        // A lab suite snapshot carries scripts/ and resources/js/game only.
        console.log('  (config/game.php is not in this tree: skipped)');
        return;
    }
    const config = readFileSync(configPath, 'utf8');
    const block = config.match(/'levels'\s*=>\s*\[([^\]]*)\],\s*'formats'\s*=>\s*\[([^\]]*)\]/);
    assert.ok(block, "config/game.php: 'race' => ['levels' => [...], 'formats' => [...]]");
    const levels = [...block[1].matchAll(/'([a-z]+)'\s*=>\s*'([^']+)'/g)].map((match) => [match[1], match[2]]);
    const formats = block[2].split(',').map((part) => part.trim()).filter(Boolean).map(Number);
    assert.deepEqual(levels, [['champion', 'Шампион'], ['pilot', 'Пилот'], ['novak', 'Новак']], 'hardest first');
    for (const [key, name] of levels) {
        assert.equal(levelName(key), name, key);
    }
    assert.deepEqual(formats, [3, 1], 'Пълно, then Спринт');
    assert.deepEqual(levels.flatMap(([key]) => formats.map((laps) => `${key}-${laps}`)), RACE_BOARD_KEYS);
});

check('page-only: no imports, no DOM, never imported by the Game side', () => {
    const source = readFileSync(join(root, 'resources/js/game/raceLevels.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /^\s*(import|export\s+\*|export\s+\{[^}]*\}\s+from)\b/m, 'no imports');
    assert.doesNotMatch(code, /\b(window|document|navigator|localStorage|sessionStorage|setTimeout|fetch)\b/);
    const importsIt = (file) => /['"`][^'"`\n]*\/raceLevels(?:\.js)?['"`]/.test(readFileSync(file, 'utf8'));
    const dir = join(root, 'resources/js/game');
    for (const file of readdirSync(dir).filter((entry) => entry.endsWith('.js'))) {
        assert.equal(importsIt(join(dir, file)), false, `resources/js/game/${file} must not import the page-only raceLevels.js`);
    }
    // The race.js being checked (--race) must not import it either.
    assert.equal(importsIt(racePath), false, `${racePath} must not import the page-only raceLevels.js`);
});

console.log(`Race levels: ${checks} checks passed.`);
