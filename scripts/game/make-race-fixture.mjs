/**
 * Генерира тестовите фикстури за e2e валидацията на състезание (Pest →
 * tests/Fixtures/game/race.json и race-novak-sprint.json): автопилотът кара по
 * едно честно състезание срещу пълната решетка и записът се дъмпва заедно с
 * резултата.
 *
 *   node scripts/game/make-race-fixture.mjs
 *
 * Two races on Red Bull Ring, the autopilot at pace 0.95 against the grid:
 *   race.json               Шампион · Пълно: the trace header champion · 3,
 *                           the player in RACE_LEVELS.champion's box (P6)
 *   race-novak-sprint.json  Новак · Спринт: the header novak · 1, the player in
 *                           RACE_LEVELS.novak's box (P2), the bots on that
 *                           level's band (step 7 W3b R3: plan §6.3, lead rulings
 *                           LB-A19 item 7 and LB-A53)
 * Each race must replay through replayRace (validate-race.mjs's path) to the
 * same result, level, laps and final position before anything is written.
 *
 * Пуска се след ВСЯКА промяна на SIM_VERSION или RACE_VERSION, на ботовете или
 * на нивата — иначе e2e тестът ще реже фикстурите като version_mismatch или ще
 * преиграе друго състезание. Ред Бул Ринг е най-късото състезание → най-малките
 * фикстури и най-бързите тестове.
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { driveAutopilot } from '../../resources/js/game/autopilot.js';
import {
    RACE_LEVELS,
    RACE_OPPONENTS,
    RACE_VERSION,
    createRace,
    decodeRaceTrace,
    encodeRaceTrace,
    replayRace,
    stepRace,
} from '../../resources/js/game/race.js';
import { SIM_VERSION, createSimFromData } from '../../resources/js/game/sim.js';

const slug = 'red_bull_ring';
const trackData = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));

const FIXTURES = [
    { file: 'race.json', name: 'Шампион · Пълно', level: 'champion', laps: 3 },
    { file: 'race-novak-sprint.json', name: 'Новак · Спринт', level: 'novak', laps: 1 },
];

const fail = (message) => {
    console.error(`Фикстурите НЕ са обновени: ${message}`);
    process.exit(1);
};

/** One honest race at `level` · `laps`: its trace at the flag and its final classification. */
function driveRace({ level, laps }) {
    const race = createRace(createSimFromData(trackData), RACE_OPPONENTS, { level, laps });
    const options = { pace: 0.95, others: race.opponents.map((opp) => opp.sim) };
    const input = { steer: 0, throttle: 0, brake: 0 };

    for (let tick = 0; tick < 20 * 60 * 120 && race.result === null; tick++) {
        driveAutopilot(race.player, input, options);
        stepRace(race, input);
    }

    const trace = race.result ? encodeRaceTrace(race) : null;
    if (!trace) {
        return null;
    }

    // Окончателното класиране: полето доизкарва след флага, играчът вече не влияе.
    while (race.classification === null) {
        stepRace(race, input);
    }

    return { race, trace };
}

const made = [];
for (const fixture of FIXTURES) {
    const driven = driveRace(fixture);
    if (!driven) {
        fail(`автопилотът не завърши състезанието ${fixture.name}`);
    }
    const { race, trace } = driven;
    const header = decodeRaceTrace(trace);
    if (header?.level !== fixture.level || header.laps !== fixture.laps) {
        fail(`${fixture.file}: the trace header is ${header?.level} · ${header?.laps}, not ${fixture.level} · ${fixture.laps}`);
    }
    const slot = RACE_LEVELS[fixture.level].slot;
    if (race.playerLaps.gridIndex !== slot) {
        fail(`${fixture.file}: the player starts from box ${race.playerLaps.gridIndex}, not ${fixture.level}'s ${slot}`);
    }

    const replay = replayRace(createSimFromData(trackData), header);
    const result = race.result;
    if (
        !replay.result ||
        replay.result.raceMs !== result.raceMs ||
        replay.result.raceTicks !== result.raceTicks ||
        replay.result.penalties !== result.penalties ||
        replay.result.totalMs !== result.totalMs ||
        replay.result.finalPosition !== result.finalPosition ||
        replay.consumedTicks !== Math.floor(header.inputs.length / 2)
    ) {
        fail(`${fixture.file}: the replay is not the same race`);
    }

    made.push({ fixture, race, trace, slot });
}

for (const { fixture, race, trace } of made) {
    const { raceMs, raceTicks, penalties, totalMs, position, finalPosition } = race.result;
    writeFileSync(
        `tests/Fixtures/game/${fixture.file}`,
        JSON.stringify({
            track: slug,
            race_ms: raceMs,
            penalties,
            total_ms: totalMs,
            position,
            final_position: finalPosition,
            race_ticks: raceTicks,
            sim_version: SIM_VERSION,
            race_version: RACE_VERSION,
            trace,
        })
    );
}

for (const { fixture, race, slot } of made) {
    const { totalMs, position, finalPosition } = race.result;
    const { paceMin, paceMax } = RACE_LEVELS[fixture.level];
    console.log(
        `Фикстура обновена: ${fixture.file}, ${slug}, ${fixture.name} (${fixture.level} · ${fixture.laps}, старт P${slot + 1}, ` +
            `ботове ${paceMin}–${paceMax}), ${totalMs} ms, позиция ${position}→${finalPosition}, sim v${SIM_VERSION}, race v${RACE_VERSION}.`
    );
}
