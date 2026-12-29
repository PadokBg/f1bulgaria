/**
 * Чистата симулация на СЪСТЕЗАНИЕТО: играч + AI съперници + контакти между
 * колите + обиколки, наказания, режим за изпреварване, грешки на ботовете
 * и класиране. Без
 * three.js/DOM — същият код тича в браузъра (Game.js) и в Node
 * (scripts/game/validate-race.mjs).
 *
 * Състезанието е чиста функция от пистата и входа на играча: решетката е
 * фиксирана, параметрите и грешките на ботовете идват от PRNG, засят с
 * пистата, автопилотът е детерминиран, а контактите се решават в същата
 * фиксирана стъпка. Затова записът на входа от гасенето на светлините до
 * карирания флаг стига на сървъра да преиграе ЦЯЛОТО състезание. След флага
 * на играча колата му спира да влияе на полето — ботовете доизкарват
 * детерминирано и без повече вход, и сървърът знае окончателното класиране.
 *
 * Класацията е по общо време + RACE_PENALTY_MS за всяко наказание: срязване,
 * което печели време (sim.js track limits), или вина за удар.
 *
 * Step 7 W3.4 (inside the unreleased RACE 3): a race has a level and a
 * format, both in the trace header, so the server replays the same race.
 * The level picks the player's grid box (it never moves a box: gridSlot is
 * the presentation contract), the bots' pace band and how often they defend
 * (the autopilot's `defence`); the format is 1 lap (Спринт) or 3 (Пълно).
 * The overtake mode is armed at 2–3 detection points before the longest
 * straights, from lap 1 on (a car's first point is a dry run only close to
 * the line, where the start still bunches the field). A contact is not
 * blamed on lap 1 below a higher impulse until the first braking zone is
 * cleared, nor when the car hit had just been in a contact with a third car
 * (a chain reaction).
 */

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from './autopilot.js';
import { resolveCarContacts } from './collisions.js';
import { datan2, dcos, dsin } from './dmath.js';
import { CAR, FIXED_DT } from './physics.js';
import { hashString, mulberry32 } from './random.js';
import {
    FRAME_EVERY,
    SIM_VERSION,
    base64ToBytes,
    bytesToBase64,
    createSim,
    pushTraceInput,
    quantizeInput,
    readTraceInput,
} from './sim.js';

/** Версия на правилата (решетка, ботове, контакти, наказания, режим за
 *  изпреварване, финал). Вдига се при всяка промяна, с която същият вход дава
 *  друг резултат — сървърът отхвърля трейсове със стара версия, вместо да ги
 *  преиграе грешно. v2: DRS е заменен с режима за изпреварване от 2026 г.
 *  v3: SIM v4 track limits — +5 s only for a cut that gained time, not for
 *  every trip off the track. Step 7 W3.4 changed v3 in place before its
 *  release: levels and formats in the header, detection points, the chain
 *  exemption and the lap-1 contact threshold. */
export const RACE_VERSION = 3;

/** Съперници на решетката. Влиза в трейса; сървърът приема само този брой. */
export const RACE_OPPONENTS = 5;

/** Дистанция на състезанието, обиколки (обиколка 1 тръгва от решетката): Пълно. */
export const RACE_TOTAL_LAPS = 3;

/** The formats a race may have, in laps: Спринт and Пълно (the trace's `laps`). */
export const RACE_FORMAT_LAPS = Object.freeze([1, RACE_TOTAL_LAPS]);

/**
 * The levels (the trace's `level`). slot: the player's grid box, 0 = pole
 * (Новак P2, Пилот P4, Шампион P6); the bots take the other boxes in order.
 * paceMin/paceMax: the bots' pace band (autopilot pace, drawn per bot from
 * the track's PRNG). defence: how readily the bots defend (the autopilot's
 * `defence` option, 1 = always as before). The page's own copy lives in
 * raceLevels.js and is checked against this table by race-levels-selftest.
 * Новак's band is calibrated (step 7 W3b, 13.11.2026, LB-A19): the fastest
 * of 0.78–0.86 … 0.62–0.70 at which the phone proxy (brain 0.80, 24 tracks ×
 * 5 hands) meets every Новак target; the faster bands lose Monza.
 */
export const RACE_LEVELS = Object.freeze({
    novak: { slot: 1, paceMin: 0.66, paceMax: 0.74, defence: 0.25 },
    pilot: { slot: 3, paceMin: 0.86, paceMax: 0.93, defence: 0.6 },
    champion: { slot: 5, paceMin: 0.9, paceMax: 0.98, defence: 1 },
});

/** The valid `level` values. A list, not `in`/hasOwn: only these exact
 *  strings pass, never a prototype key like "constructor" (Safari 15.0 has
 *  no Object.hasOwn). */
const LEVEL_NAMES = Object.keys(RACE_LEVELS);

/** Whether `level` and `laps` name a race this version can replay. */
function isRaceFormat(level, laps) {
    return LEVEL_NAMES.includes(level) && RACE_FORMAT_LAPS.includes(laps);
}

/** Едно наказание (срязване, което печели време, или вина за удар), ms. */
export const RACE_PENALTY_MS = 5000;

/** Таван на записа: 20 минути. Прелее ли, записът пада и резултатът не се
 *  праща — отрязан трейс не може да се преиграе до финала. */
export const MAX_RACE_TICKS = Math.round((20 * 60) / FIXED_DT);

/** След флага на играча полето доизкарва най-много толкова, после се
 *  класира по изминатото (закъсал бот не държи подиума вечно). */
const MAX_TICKS_AFTER_FLAG = Math.round((3 * 60) / FIXED_DT);

const PENALTY_TICKS = Math.round(RACE_PENALTY_MS / 1000 / FIXED_DT);

const GRID_ROW_GAP = 7; // m между редовете на решетката
const GRID_FIRST_ROW = 6; // m от стартовата линия до първия ред
const GRID_LATERAL = 1.6; // m шахматно отместване от осевата линия

/** Слипстрийм: колата точно зад друга губи до този дял от съпротивлението.
 *  Без него еднакво бързите на права коли никога не се изпреварват там. */
const DRAFT_MAX = 0.35;
const DRAFT_RANGE = 45; // m зад колата отпред, линейно отслабва
const DRAFT_WIDTH = 2.2; // m странично разминаване, отвъд — чист въздух
const DRAFT_MIN_SPEED = 25; // m/s — под това аеродинамиката не се усеща

/**
 * Режим за изпреварване — правилата от 2026 г. вместо DRS. Засичането е в
 * точките преди най-дългите прави (DETECT_*; от W3.4, вместо на линията от
 * обиколка 2): до 1 s зад кола → още 0.5 MJ електрическа енергия;
 * неизползваното изгаря на следващата точка. Колата я пуска сама на пълна
 * газ в горната част на правите — там MGU-K иначе намалява мощността.
 * Автоматично, защото бутон би сменил формата на записа за сървъра.
 * Активната аеродинамика (отворени крила на правите) е за всички и не дава
 * относително предимство — не е механизъм.
 */
const OVERTAKE_ENERGY = 0.5e6 / 800; // J/kg: 0.5 MJ върху ~800 kg кола с пилот
const OVERTAKE_POWER = 350e3 / 800; // W/kg: пълната мощност на MGU-K
const OVERTAKE_MIN_SPEED = 55; // m/s (~200 km/h) — горната част на правата
const OVERTAKE_THROTTLE = 0.95;
const OVERTAKE_WINDOW_TICKS = Math.round(1 / FIXED_DT);

/**
 * Detection points: the starts of the longest straights, where a straight is
 * a run of the pace-1 speed plan at or above DETECT_SPEED (geometry and the
 * car model only: no circuits.js field). The longest DETECT_MAX runs of at
 * least DETECT_MIN_LENGTH metres get one, and never fewer than DETECT_MIN.
 */
const DETECT_SPEED = 80; // m/s
const DETECT_MIN_LENGTH = 500; // m
const DETECT_MIN = 2;
const DETECT_MAX = 3;
/** A car's first detection point arms nothing when it lies within this many
 *  metres of the line, where the start still bunches the whole field; further
 *  out it arms like any later point, so a 1-lap race on Monaco or Mexico has
 *  a usable one. One rule for both formats. The first points lie at 280–741 m
 *  on 9 tracks and 981–3,403 m on 15: a small line change cannot flip a track. */
const DRY_RUN_RANGE = 900; // m

/** Точки за хронометраж по обиколката — интервали в секунди. */
const TIMING_SPACING = 20; // m

/** Вина за удар: нос в задница със сближаване над ~17 km/h. Exported (like
 *  the two below) for race-bench, which counts the hits the rules waived. */
export const FAULT_IMPULSE = 3;
/** On lap 1, until the first braking zone is cleared (the pack bunches for
 *  it): only a harder hit, closing at ~26 km/h or more, is blamed. Braking
 *  stretches less than START_ZONE_GAP apart are one zone (startZoneEnd). */
export const FAULT_IMPULSE_START = 4.5;
const START_ZONE_GAP = 100; // m
export const FAULT_ALIGNMENT = 0.7; // ударът е пред нападателя (cos на ъгъла)
const FAULT_COOLDOWN_TICKS = Math.round(3 / FIXED_DT);
/** Chain reaction: a car hit within this long of its own contact with a
 *  third car (any contact at or above CHAIN_IMPULSE) puts no blame on the
 *  car that hit it. */
const CHAIN_TICKS = Math.round(0.5 / FIXED_DT);
const CHAIN_IMPULSE = 1;

/** Грешки на ботовете: при влизане в спирачна зона — късно спиране. */
const MISTAKE_CHANCE = 0.02;
const MISTAKE_CHANCE_PRESSURE = 0.12;
const MISTAKE_PRESSURE_GAP = 15; // m до кола отпред или отзад
const MISTAKE_BRAKE_DROP = 8; // m/s планирано забавяне = спирачна зона
const MISTAKE_LOOKAHEAD = 0.6; // s напред по плана
const MISTAKE_MILD = 1.07; // изнася се, губи изхода
const MISTAKE_BIG = 1.14; // излиза от пистата
const MISTAKE_BIG_SHARE = 0.35;
const MISTAKE_TICKS = Math.round(2.5 / FIXED_DT);
const MISTAKE_START_GRACE = Math.round(5 / FIXED_DT); // хаосът на старта стига

/**
 * @typedef {object} RaceEntry Кола в състезанието (играчът или бот)
 * @property {import('./sim.js').Simulation} sim
 * @property {number|null} opponentIndex null = играчът
 * @property {number} laps
 * @property {number} lastProgress
 * @property {number|null} finishTick
 * @property {number} contactPenalties
 * @property {number|null} frozenPenalties Наказанията в момента на финала
 * @property {number|null} bestLapTicks Най-бърза валидна обиколка
 * @property {number} gridIndex The grid box it starts from (0 = pole)
 */

/**
 * @typedef {object} RaceResult Резултатът на играча при карирания флаг
 * @property {number} raceTicks  Стъпки от гасенето до флага
 * @property {number} raceMs     Чисто време
 * @property {number} penalties  Всички наказания
 * @property {number} trackLimits Срязвания, спечелили време (sim.excursions)
 * @property {number} contactFaults Вина за удар
 * @property {number} totalMs    raceMs + наказанията — по него е класацията
 * @property {number} position   Временна позиция при флага
 */

/**
 * @typedef {object} ClassificationRow
 * @property {number|null} opponentIndex null = играчът
 * @property {boolean} finished
 * @property {number|null} totalMs Време + наказания (финиширалите)
 * @property {number} penalties
 * @property {number|null} bestLapMs
 * @property {boolean} fastestLap
 * @property {number} lapsDown Обиколки назад от лидера (нефиниширалите)
 */

/**
 * Създава полето около симулацията на играча и нарежда решетката. Ботовете
 * делят повърхностните таблици на играча (същата писта).
 *
 * @param {import('./sim.js').Simulation} player
 * @param {number} [count]
 * @param {{level?: string, laps?: number}} [format] a RACE_LEVELS key and a
 *        RACE_FORMAT_LAPS count; anything else throws (the trace records both)
 */
export function createRace(player, count = RACE_OPPONENTS, { level = 'champion', laps = RACE_TOTAL_LAPS } = {}) {
    if (!isRaceFormat(level, laps)) {
        throw new RangeError('race format');
    }
    const spec = RACE_LEVELS[level];
    const track = player.track;
    // Детерминирано по пистата — една и съща решетка при всеки рестарт и на
    // сървъра. Редът на извикванията на rand() е част от RACE_VERSION.
    const rand = mulberry32(hashString(track.slug));
    const timingPoints = Math.max(8, Math.round(track.length / TIMING_SPACING));
    // The player's box; a smaller field (a test's) still starts it last on Шампион.
    const playerSlot = Math.min(spec.slot, count);

    const opponents = [];
    for (let i = 0; i < count; i++) {
        const sim = createSim(track, player.circuit, player);
        // Обиколките на ботовете не интересуват никого — без запис.
        sim.recordEnabled = false;

        const entry = createEntry(sim, i, timingPoints);
        // The boxes in order, the player's left out.
        entry.gridIndex = i < playerSlot ? i : i + 1;
        // Автопилотът чете темпото/линията/others директно от записа.
        // Темпото мащабира хватката на планировчика (PLANNER в autopilot.js):
        // 0.98 е на ръба на чистото каране, 0.90 е ~4% по-бавно на обиколка.
        entry.pace = spec.paceMin + rand() * (spec.paceMax - spec.paceMin);
        // Лична линия само на правите и само към средата (autopilot я гаси).
        entry.lineOffset = (rand() - 0.5) * 0.8;
        entry.defence = spec.defence;
        entry.input = { steer: 0, throttle: 0, brake: 0 };
        entry.mistakeFactor = 1;
        opponents.push(entry);
    }

    for (const opp of opponents) {
        opp.others = [player, ...opponents.filter((o) => o !== opp).map((o) => o.sim)];
    }

    const playerEntry = createEntry(player, null, timingPoints);
    playerEntry.gridIndex = playerSlot;
    const entries = [playerEntry, ...opponents];
    entries.forEach((entry, k) => {
        entry.fieldIndex = k;
    });

    const race = {
        player,
        opponents,
        level,
        totalLaps: laps,
        // Броячът на играча (Game.js го чете като playerRace).
        playerLaps: playerEntry,
        entries,
        entryByState: new Map(entries.map((entry) => [entry.sim.state, entry])),
        timingPoints,
        /** Timing points that are detection points (1), else 0. */
        detectAt: new Uint8Array(timingPoints),
        /** How many of a car's first detection points arm nothing (DRY_RUN_RANGE): 1 or 0. */
        dryDetections: 0,
        /** Lap progress where lap 1's first braking zone ends. */
        startZoneEnd: 0,
        /** The race clock of the last contact of every pair of cars (fieldIndex × n + fieldIndex). */
        touchClock: new Int32Array(entries.length * entries.length),
        seed: hashString(`${track.slug}:mistakes`),
        mistakeRand: null,
        /** Стъпки от гасенето; спира при флага на играча (времето му). */
        ticks: 0,
        /** Стъпки от гасенето; продължава след флага (ботовете доизкарват). */
        clock: 0,
        result: null,
        classification: null,
        playerDetached: false,
        recording: true,
        recInputs: [],
        recordFrames: false,
        frames: [],
        // Колко слипстрийм има играчът в последния тик, 0..1 (за HUD-а).
        playerDraft: 0,
        // Събитията от последния тик (наказания, грешки, режим за изпреварване, финали).
        events: [],
        // Преизползвани обекти — нула алокации на тик.
        contactCars: [],
        contacts: [],
        quantized: { steer: 0, throttle: 0, brake: 0 },
        step: { playerEvent: null, finished: false, classified: false },
    };

    // The pace-1 plan (the visor reads it too) gives both.
    planZones(race, speedPlanFor(track, 1));
    gridRace(race);

    return race;
}

function createEntry(sim, opponentIndex, timingPoints) {
    return {
        sim,
        opponentIndex,
        laps: 0,
        lastProgress: 0,
        finishTick: null,
        contactPenalties: 0,
        lastExcursions: 0,
        frozenPenalties: null,
        bestLapTicks: null,
        faultCooldown: 0,
        timingPoint: -1,
        passTicks: new Float64Array(timingPoints),
        // Detection points passed this race, and whether one was passed in this tick.
        detections: 0,
        detected: false,
        overtakeEnergy: 0,
        overtakeActive: false,
        brakingZone: false,
        mistakeTicks: 0,
    };
}

/**
 * Ново състезание: всички коли на решетката, неподвижни; играчът е в кутията
 * на нивото си (race.playerLaps.gridIndex).
 * Пилотите, обиколките, наказанията, грешките и записът тръгват от нула.
 *
 * @param {ReturnType<typeof createRace>} race
 */
export function gridRace(race) {
    const { player, opponents } = race;
    const track = player.track;

    for (const opp of opponents) {
        opp.sim.reset(false);
        placeOnSlot(opp.sim, gridSlot(track, opp.gridIndex));
        resetAutopilotDriver(opp.sim);
        opp.mistakeFactor = 1;
        opp.others = [player, ...opponents.filter((o) => o !== opp).map((o) => o.sim)];
    }

    // Записите (най-добра обиколка) не влияят на физиката — пазят се.
    player.reset(true);
    placeOnSlot(player, gridSlot(track, race.playerLaps.gridIndex));
    // Първото пресичане е потеглянето: обиколка 1 е бойна, хронометърът на
    // обиколките тръгва при следващото минаване на линията, на скорост.
    player.gridCrossingsToSkip = 1;
    player.snapRender = true;

    for (const entry of race.entries) {
        entry.laps = 0;
        entry.lastProgress = entry.sim.lastProgress;
        entry.finishTick = null;
        entry.contactPenalties = 0;
        entry.lastExcursions = 0;
        entry.frozenPenalties = null;
        entry.bestLapTicks = null;
        entry.faultCooldown = 0;
        entry.timingPoint = -1;
        entry.passTicks.fill(-1);
        entry.detections = 0;
        entry.detected = false;
        entry.overtakeEnergy = 0;
        entry.overtakeActive = false;
        entry.brakingZone = false;
        entry.mistakeTicks = 0;
    }

    // Long before the start: no pair has touched yet.
    race.touchClock.fill(-CHAIN_TICKS - 1);
    race.mistakeRand = mulberry32(race.seed);
    race.ticks = 0;
    race.clock = 0;
    race.result = null;
    race.classification = null;
    race.playerDetached = false;
    race.recording = true;
    race.recInputs = [];
    race.frames = [];
    race.playerDraft = 0;
    race.events.length = 0;
}

/**
 * Една фиксирана стъпка на цялото поле. Връща преизползван обект:
 * playerEvent = завършена хронометрирана обиколка на играча, finished =
 * карираният флаг на играча падна В ТАЗИ стъпка, classified = полето
 * доизкара и окончателното класиране е готово. race.events носи наказанията,
 * грешките, режима за изпреварване и финалите от стъпката.
 *
 * @param {ReturnType<typeof createRace>} race
 * @param {{steer: number, throttle: number, brake: number}} rawInput
 */
export function stepRace(race, rawInput) {
    const { player, opponents } = race;
    const step = race.step;
    const playerEntry = race.playerLaps;
    step.playerEvent = null;
    step.finished = false;
    step.classified = false;
    race.events.length = 0;
    race.clock++;

    const playerRacing = race.result === null;

    if (playerRacing && race.recording) {
        if (race.recInputs.length >= MAX_RACE_TICKS * 2) {
            race.recording = false;
            race.recInputs = [];
        } else {
            pushTraceInput(race.recInputs, quantizeInput(rawInput, race.quantized));
        }
    }

    const event = player.tick(rawInput);
    if (event?.type === 'finished') {
        // Веднага нова летяща обиколка — не през 'formation', иначе би се
        // хронометрирала само всяка втора.
        player.rearmFlyingLap();
        step.playerEvent = event;
        if (playerRacing) {
            noteLap(playerEntry, event);
        }
    }

    for (const opp of opponents) {
        updateMistake(race, opp);
        driveAutopilot(opp.sim, opp.input, opp);
        const oppEvent = opp.sim.tick(opp.input);
        if (oppEvent?.type === 'finished') {
            opp.sim.rearmFlyingLap();
            if (opp.finishTick === null) {
                noteLap(opp, oppEvent);
            }
        }
    }

    // Контактите: всички коли се блъскат. Кола в „Връщане на пистата" е
    // извадена, а играчът след флага вече не участва.
    const cars = race.contactCars;
    cars.length = 0;
    if (playerRacing && !player.recovering) {
        cars.push(player.state);
    }
    for (const opp of opponents) {
        if (!opp.sim.recovering) {
            cars.push(opp.sim.state);
        }
    }
    resolveCarContacts(cars, race.contacts);
    judgeContacts(race);

    for (const entry of race.entries) {
        if (entry.faultCooldown > 0) {
            entry.faultCooldown--;
        }
        trackWrap(entry, entry.sim.lastProgress);
        const before = entry.timingPoint;
        recordTiming(race, entry);
        // One timing point forward onto a detection point (20 m apart: a car
        // never skips one; a recovery that moves it back does not count).
        // (The grid's -1 never steps onto point 0: the grid is behind the line.)
        const point = entry.timingPoint;
        entry.detected = race.detectAt[point] === 1 && point === (before + 1) % race.timingPoints;
        noteExcursions(race, entry);
    }

    updateOvertake(race);
    applyAero(race);

    if (race.recordFrames && playerRacing && race.clock % FRAME_EVERY === 0) {
        race.frames.push(player.state.x, player.state.z, player.state.heading);
    }

    for (const opp of opponents) {
        if (opp.finishTick === null && opp.laps > race.totalLaps) {
            finishEntry(race, opp);
        }
    }

    if (playerRacing) {
        race.ticks++;

        // Пресичане № totalLaps+1 (първото е потеглянето) = флагът.
        if (playerEntry.laps > race.totalLaps) {
            finishEntry(race, playerEntry);
            race.result = buildResult(race);
            detachPlayer(race);
            step.finished = true;
        }
    } else if (race.classification === null) {
        const everyoneFinished = opponents.every((opp) => opp.finishTick !== null);
        if (everyoneFinished || race.clock - playerEntry.finishTick > MAX_TICKS_AFTER_FLAG) {
            race.classification = classifyRace(race);
            race.result.finalPosition = race.classification.findIndex((row) => row.opponentIndex === null) + 1;
            step.classified = true;
        }
    }

    return step;
}

/**
 * Наказанията на играча дотук — за HUD-а.
 *
 * @param {ReturnType<typeof createRace>} race
 */
export function racePenalties(race) {
    return penaltiesOf(race.playerLaps);
}

/**
 * Класиране: финиширалите по време + наказания, останалите по изминатото.
 * Вика се и преди края (временно класиране на подиума).
 *
 * @param {ReturnType<typeof createRace>} race
 * @returns {ClassificationRow[]}
 */
export function classifyRace(race) {
    const rows = race.entries.map((entry) => {
        const penalties = penaltiesOf(entry);
        const finished = entry.finishTick !== null;

        return {
            entry,
            opponentIndex: entry.opponentIndex,
            finished,
            totalTicks: finished ? entry.finishTick + penalties * PENALTY_TICKS : null,
            covered: entry.laps + entry.lastProgress,
            penalties,
            bestLapTicks: entry.bestLapTicks,
        };
    });

    // Стабилно сортиране: при равенство играчът (първи в списъка) е отпред.
    rows.sort((a, b) => {
        if (a.finished !== b.finished) {
            return a.finished ? -1 : 1;
        }
        return a.finished ? a.totalTicks - b.totalTicks : b.covered - a.covered;
    });

    // A sprint has no fastest lap: its one lap is the player's untimed lap 1.
    let fastest = null;
    for (const row of rows) {
        if (race.totalLaps > 1 && row.bestLapTicks !== null && (fastest === null || row.bestLapTicks < fastest)) {
            fastest = row.bestLapTicks;
        }
    }

    const toMs = (ticks) => Math.round(ticks * FIXED_DT * 1000);
    const leaderCovered = Math.max(...rows.map((row) => row.covered));

    return rows.map((row) => ({
        opponentIndex: row.opponentIndex,
        finished: row.finished,
        totalMs: row.totalTicks === null ? null : toMs(row.totalTicks),
        penalties: row.penalties,
        bestLapMs: row.bestLapTicks === null ? null : toMs(row.bestLapTicks),
        fastestLap: fastest !== null && row.bestLapTicks === fastest,
        lapsDown: row.finished ? 0 : Math.floor(leaderCovered - row.covered),
    }));
}

/**
 * Интервал между две коли в стъпки: колко по-късно `behind` е минала точката,
 * в която е сега, спрямо `ahead`. { lapped } ако е обиколка и повече назад.
 *
 * @param {ReturnType<typeof createRace>} race
 * @param {{laps: number, lastProgress: number, timingPoint: number}} behind
 * @param {{laps: number, lastProgress: number, passTicks: Float64Array}} ahead
 * @returns {{ticks: number|null, lapped: number}}
 */
export function raceGap(race, behind, ahead) {
    const lapped = Math.floor(ahead.laps + ahead.lastProgress - (behind.laps + behind.lastProgress));
    if (lapped >= 1) {
        return { ticks: null, lapped };
    }
    if (behind.timingPoint < 0) {
        return { ticks: null, lapped: 0 };
    }
    const passed = ahead.passTicks[behind.timingPoint];

    return { ticks: passed < 0 ? null : Math.max(0, race.clock - passed), lapped: 0 };
}

/**
 * Хронометражът за кола извън симулацията (задочният съперник в Game.js):
 * същите точки като полето, за да са интервалите сравними.
 *
 * @param {ReturnType<typeof createRace>} race
 * @param {{laps: number, lastProgress: number, timingPoint: number, passTicks: Float64Array}} entry
 * @param {number} tick
 */
export function recordTimingAt(race, entry, tick) {
    const point = Math.min(race.timingPoints - 1, Math.floor(entry.lastProgress * race.timingPoints));
    if (point !== entry.timingPoint) {
        entry.timingPoint = point;
        entry.passTicks[point] = tick;
    }
}

/**
 * Записът на състезанието за сървъра, или null, ако няма пълен запис
 * (не е финиширано или таванът е преливал).
 *
 * @param {ReturnType<typeof createRace>} race
 * @returns {string|null}
 */
export function encodeRaceTrace(race) {
    if (race.result === null || !race.recording || race.recInputs.length !== race.result.raceTicks * 2) {
        return null;
    }

    return JSON.stringify({
        v: SIM_VERSION,
        rv: RACE_VERSION,
        opponents: race.opponents.length,
        level: race.level,
        laps: race.totalLaps,
        inputs: bytesToBase64(Uint8Array.from(race.recInputs)),
    });
}

/**
 * The trace back, with its level and laps: absent = champion · 3 (the race
 * before levels, so leaving them out gains nothing); any other value → null.
 *
 * @param {string} encoded
 * @returns {{v: unknown, rv: unknown, opponents: unknown, level: string, laps: number, inputs: Uint8Array}|null}
 */
export function decodeRaceTrace(encoded) {
    try {
        // A null or a non-object trace throws here or has no inputs.
        const { v, rv, opponents, level = 'champion', laps = RACE_TOTAL_LAPS, inputs } = JSON.parse(encoded);
        if (typeof inputs !== 'string' || !isRaceFormat(level, laps)) {
            return null;
        }

        return { v, rv, opponents, level, laps, inputs: base64ToBytes(inputs) };
    } catch {
        return null;
    }
}

/**
 * Преиграва записан вход от решетката до флага, после оставя полето да
 * доизкара без вход (играчът вече не влияе) до окончателното класиране.
 *
 * @param {import('./sim.js').Simulation} player Прясна симулация на пистата
 * @param {{opponents: number, level?: string, laps?: number, inputs: Uint8Array}} trace
 *        level and laps as decodeRaceTrace gives them (absent = champion · 3)
 * @param {{frames?: boolean}} [options] frames: запиши кадрите на играча (дух)
 * @returns {{result: RaceResult|null, classification: ClassificationRow[]|null,
 *            consumedTicks: number, frames: Float32Array|null}}
 */
export function replayRace(player, trace, options = {}) {
    const race = createRace(player, trace.opponents, { level: trace.level, laps: trace.laps });
    race.recording = false;
    race.recordFrames = options.frames === true;

    const input = { steer: 0, throttle: 0, brake: 0 };
    const ticks = Math.floor(trace.inputs.length / 2);
    let consumedTicks = 0;

    while (consumedTicks < ticks && race.result === null) {
        readTraceInput(trace.inputs, consumedTicks, input);
        stepRace(race, input);
        consumedTicks++;
    }

    if (race.result !== null) {
        const idle = { steer: 0, throttle: 0, brake: 0 };
        while (race.classification === null) {
            stepRace(race, idle);
        }
    }

    return {
        result: race.result,
        classification: race.classification,
        consumedTicks,
        frames: race.recordFrames && race.frames.length > 0 ? Float32Array.from(race.frames) : null,
    };
}

/**
 * Слот i на решетката (0 = най-отпред, до линията), шахматно ляво/дясно.
 *
 * @param {import('./track.js').Track} track
 * @param {number} i
 */
export function gridSlot(track, i) {
    const backMeters = GRID_FIRST_ROW + i * GRID_ROW_GAP;
    const back = Math.round(backMeters / track.spacing) % track.count;
    const index = (track.count - back) % track.count;
    const lateral = (i % 2 === 0 ? 1 : -1) * GRID_LATERAL;

    return {
        index,
        x: track.xs[index] + track.nx[index] * lateral,
        z: track.zs[index] + track.nz[index] * lateral,
        heading: datan2(track.tx[index], track.tz[index]),
        progress: index / track.count,
        height: track.ys[index] - lateral * track.bankSlope[index],
    };
}

// ── Вътрешни ─────────────────────────────────────────────────────────────

function penaltiesOf(entry) {
    return entry.frozenPenalties ?? entry.sim.excursions + entry.contactPenalties;
}

function noteLap(entry, event) {
    if (event.valid && (entry.bestLapTicks === null || event.lapTicks < entry.bestLapTicks)) {
        entry.bestLapTicks = event.lapTicks;
    }
}

function finishEntry(race, entry) {
    entry.finishTick = race.clock;
    entry.frozenPenalties = entry.sim.excursions + entry.contactPenalties;
    entry.overtakeEnergy = 0;
    entry.overtakeActive = false;
    race.events.push({ type: 'finish', entry });
}

/** Играчът е финиширал: колата му спира да влияе на полето (ботове, аеро, удари). */
function detachPlayer(race) {
    race.playerDetached = true;
    for (const opp of race.opponents) {
        opp.others = opp.others.filter((sim) => sim !== race.player);
    }
}

function isRacing(race, entry) {
    return entry.finishTick === null && !(entry === race.playerLaps && race.playerDetached);
}

function noteExcursions(race, entry) {
    const excursions = entry.sim.excursions;
    if (excursions !== entry.lastExcursions) {
        entry.lastExcursions = excursions;
        if (isRacing(race, entry)) {
            race.events.push({ type: 'penalty', entry, reason: 'track' });
        }
    }
}

function recordTiming(race, entry) {
    recordTimingAt(race, entry, race.clock);
}

/**
 * Съдийство на ударите: нос в задница, пред нападателя, със сближаване над
 * прага → наказание за колата отзад. Страничните допири са състезание.
 * Not blamed: a hit below FAULT_IMPULSE_START while the car that hit is on
 * lap 1 before the end of its first braking zone, and a hit on a car that
 * had touched a third car in the last CHAIN_TICKS (this tick included: the
 * contacts are first all noted, so their order in the list never matters).
 * Exported for race-selftest's staged contacts; stepRace is its only caller.
 *
 * @param {ReturnType<typeof createRace>} race
 */
export function judgeContacts(race) {
    const n = race.entries.length;
    const touch = race.touchClock;
    for (const contact of race.contacts) {
        // Every car in a contact is an entry (stepRace collides only them).
        if (contact.impulse >= CHAIN_IMPULSE) {
            const a = race.entryByState.get(contact.a).fieldIndex;
            const b = race.entryByState.get(contact.b).fieldIndex;
            touch[a * n + b] = race.clock;
            touch[b * n + a] = race.clock;
        }
    }

    for (const contact of race.contacts) {
        if (contact.impulse < FAULT_IMPULSE || contact.aFront === contact.bFront) {
            continue;
        }

        // Нормалата сочи от A към B: ударът е пред A, ако е по посоката ѝ.
        const culprit = contact.aFront ? contact.a : contact.b;
        const towards = contact.aFront ? 1 : -1;
        const alignment =
            towards * (contact.nx * dsin(culprit.heading) + contact.nz * dcos(culprit.heading));
        if (alignment < FAULT_ALIGNMENT) {
            continue;
        }

        const entry = race.entryByState.get(culprit);
        if (!entry || entry.faultCooldown > 0 || !isRacing(race, entry)) {
            continue;
        }

        const victim = race.entryByState.get(contact.aFront ? contact.b : contact.a) ?? null;
        if (
            (contact.impulse < FAULT_IMPULSE_START && (entry.laps === 0 || (entry.laps === 1 && entry.lastProgress < race.startZoneEnd))) ||
            (victim && touchedThirdCar(race, victim, entry))
        ) {
            continue;
        }

        entry.contactPenalties++;
        entry.faultCooldown = FAULT_COOLDOWN_TICKS;
        race.events.push({ type: 'penalty', entry, reason: 'contact', victim });
    }
}

/** Whether `victim` touched a car other than `culprit` within CHAIN_TICKS. */
function touchedThirdCar(race, victim, culprit) {
    const n = race.entries.length;
    const row = victim.fieldIndex * n;
    for (let k = 0; k < n; k++) {
        if (k !== victim.fieldIndex && k !== culprit.fieldIndex && race.clock - race.touchClock[row + k] <= CHAIN_TICKS) {
            return true;
        }
    }
    return false;
}

/**
 * Бот влиза в спирачна зона → шанс за късно спиране (по-голям под натиск).
 * Случайността е засята по пистата и се тегли само на детерминирани
 * събития, затова сървърът я възпроизвежда.
 */
function updateMistake(race, opp) {
    if (opp.mistakeTicks > 0) {
        opp.mistakeTicks--;
        if (opp.mistakeTicks === 0) {
            opp.mistakeFactor = 1;
        }
        return;
    }

    const sim = opp.sim;
    if (opp.finishTick !== null || sim.recovering || sim.trackIndexHint === null) {
        opp.brakingZone = false;
        return;
    }

    const track = sim.track;
    const speed = sim.state.vForward;
    const plan = speedPlanFor(track, opp.pace);
    const ahead = (sim.trackIndexHint + Math.round((speed * MISTAKE_LOOKAHEAD) / track.spacing)) % track.count;
    const inBrakingZone = plan[ahead] < speed - MISTAKE_BRAKE_DROP;

    if (inBrakingZone && !opp.brakingZone && race.clock > MISTAKE_START_GRACE) {
        const chance = underPressure(race, opp) ? MISTAKE_CHANCE_PRESSURE : MISTAKE_CHANCE;
        if (race.mistakeRand() < chance) {
            const big = race.mistakeRand() < MISTAKE_BIG_SHARE;
            opp.mistakeFactor = big ? MISTAKE_BIG : MISTAKE_MILD;
            opp.mistakeTicks = MISTAKE_TICKS;
            race.events.push({ type: 'mistake', entry: opp, big });
        }
    }
    opp.brakingZone = inBrakingZone;
}

function underPressure(race, opp) {
    const length = opp.sim.track.length;
    for (const other of race.entries) {
        if (other === opp || !isRacing(race, other) || other.sim.recovering) {
            continue;
        }
        let along = other.sim.lastProgress - opp.sim.lastProgress;
        if (along < -0.5) along += 1;
        if (along > 0.5) along -= 1;
        if (Math.abs(along * length) < MISTAKE_PRESSURE_GAP) {
            return true;
        }
    }
    return false;
}

/**
 * Засичането: колите, минали точка за засичане в тази стъпка, получават
 * енергията за изпреварване, ако до 1 s преди тях я е минала кола отпред.
 * Неизползваното от предишната точка изгаря там. A car's first point of
 * the race arms nothing when it is close to the line (race.dryDetections);
 * every other point does, lap 1 included. The timing loop has already
 * recorded every car's passing in this tick, so a car ahead that passed the
 * point in the same tick counts whatever its place in the list.
 *
 * @param {ReturnType<typeof createRace>} race
 */
function updateOvertake(race) {
    for (const entry of race.entries) {
        if (!entry.detected) {
            continue;
        }
        entry.overtakeEnergy = 0;
        entry.detections++;
        if (entry.detections > race.dryDetections && isRacing(race, entry) && !entry.sim.recovering && carAheadWithinSecond(race, entry)) {
            entry.overtakeEnergy = OVERTAKE_ENERGY;
            race.events.push({ type: 'overtake', entry, state: 'available' });
        }
    }
}

function carAheadWithinSecond(race, entry) {
    const covered = entry.laps + entry.lastProgress;
    const point = entry.timingPoint;
    for (const other of race.entries) {
        const passed = other.passTicks[point];
        if (other === entry || !isRacing(race, other) || passed < 0) {
            continue;
        }
        if (other.laps + other.lastProgress > covered && race.clock - passed <= OVERTAKE_WINDOW_TICKS) {
            return true;
        }
    }
    return false;
}

/**
 * The straights of the pace-1 plan (its runs at or above DETECT_SPEED) give
 * both race zones:
 * - race.detectAt: the timing point at the start of each of the longest
 *   straights (DETECT_*), and race.dryDetections from the first of them;
 * - race.startZoneEnd: the start of the first straight past the line at
 *   least START_ZONE_GAP long, i.e. the end of lap 1's first braking zone
 *   (a T1–T2 complex with shorter fast gaps is one zone: the pack is still
 *   bunched through it).
 * The scan starts on the first slow sample past the line, so no straight is
 * cut by index 0 and the straights come in lap order.
 *
 * @param {ReturnType<typeof createRace>} race
 * @param {Float32Array} plan speedPlanFor(track, 1)
 */
function planZones(race, plan) {
    const track = race.player.track;
    const count = track.count;
    const straights = [];
    let slow = 0;
    while (slow < count && plan[slow] >= DETECT_SPEED) {
        slow++;
    }
    let from = -1;
    for (let k = 1; k <= count && slow < count; k++) {
        const i = (slow + k) % count;
        if (plan[i] >= DETECT_SPEED) {
            if (from < 0) {
                from = i;
            }
        } else if (from >= 0) {
            const length = ((i - from + count) % count) * track.spacing;
            if (race.startZoneEnd === 0 && from > slow && length >= START_ZONE_GAP) {
                race.startZoneEnd = from / count;
            }
            straights.push({ from, length });
            from = -1;
        }
    }
    // Longest first; ties in lap order (Array#sort is stable).
    straights.sort((x, y) => y.length - x.length || x.from - y.from);
    straights.forEach((straight, rank) => {
        if (rank < DETECT_MIN || (rank < DETECT_MAX && straight.length >= DETECT_MIN_LENGTH)) {
            race.detectAt[Math.floor((straight.from * race.timingPoints) / count)] = 1;
        }
    });
    // In lap order the first point is every car's first: all the boxes are behind the line.
    race.dryDetections = (race.detectAt.indexOf(1) / race.timingPoints) * track.length <= DRY_RUN_RANGE ? 1 : 0;
}

/**
 * Колко от енергията за изпреварване остава на колата, 0..1 (за HUD-а).
 *
 * @param {RaceEntry} entry
 * @returns {number}
 */
export function overtakeCharge(entry) {
    return entry.overtakeEnergy / OVERTAKE_ENERGY;
}

/**
 * Слипстрийм + режим за изпреварване. Слипстрийм: колата губи част от
 * съпротивлението плътно зад кола в същата лента (до нула на DRAFT_RANGE /
 * DRAFT_WIDTH). Режимът: допълнителна мощност P → ускорение P/v, докато
 * стигне енергията. И двете се прилагат след физиката на тика като
 * допълнително ускорение, таванът е максималната скорост на колата. Играчът
 * след флага не участва.
 *
 * @param {ReturnType<typeof createRace>} race
 */
function applyAero(race) {
    const entries = race.entries;
    const track = race.player.track;
    race.playerDraft = 0;

    for (let f = 0; f < entries.length; f++) {
        const followerEntry = entries[f];
        if (followerEntry === race.playerLaps && race.playerDetached) {
            continue;
        }

        const follower = followerEntry.sim;
        const speed = follower.state.vForward;
        followerEntry.overtakeActive = false;
        if (follower.recovering || speed < DRAFT_MIN_SPEED || follower.trackIndexHint === null) {
            continue;
        }

        const hint = follower.trackIndexHint;
        const nx = track.nx[hint];
        const nz = track.nz[hint];
        let strength = 0;

        for (let l = 0; l < entries.length; l++) {
            const leaderEntry = entries[l];
            const leader = leaderEntry.sim;
            if (l === f || leader.recovering || (leaderEntry === race.playerLaps && race.playerDetached)) {
                continue;
            }

            let along = leader.lastProgress - follower.lastProgress;
            if (along < -0.5) along += 1;
            if (along > 0.5) along -= 1;
            const gap = along * track.length;
            if (gap <= 1 || gap >= DRAFT_RANGE) {
                continue;
            }

            const lateral = Math.abs(
                (leader.state.x - follower.state.x) * nx + (leader.state.z - follower.state.z) * nz
            );
            if (lateral >= DRAFT_WIDTH) {
                continue;
            }

            const candidate = (1 - gap / DRAFT_RANGE) * (1 - lateral / DRAFT_WIDTH);
            if (candidate > strength) strength = candidate;
        }

        let boost = DRAFT_MAX * strength * CAR.drag * speed * speed * FIXED_DT;
        if (
            followerEntry.overtakeEnergy > 0 &&
            speed >= OVERTAKE_MIN_SPEED &&
            follower.state.throttlePedal >= OVERTAKE_THROTTLE
        ) {
            // Енергия на kg за тика: P·dt, а последната порция — колкото е останало.
            const energy = Math.min(OVERTAKE_POWER * FIXED_DT, followerEntry.overtakeEnergy);
            followerEntry.overtakeEnergy -= energy;
            followerEntry.overtakeActive = true;
            boost += energy / speed;
        }
        if (boost > 0) {
            const boosted = speed + boost;
            follower.state.vForward = boosted < CAR.maxSpeed ? boosted : CAR.maxSpeed;
        }
        if (followerEntry === race.playerLaps) {
            race.playerDraft = strength;
        }
    }
}

function placeOnSlot(sim, slot) {
    const track = sim.track;
    const state = sim.state;

    state.x = slot.x;
    state.z = slot.z;
    state.heading = slot.heading;
    state.vForward = 0; // стоящ старт — чака светлините
    sim.trackIndexHint = slot.index;
    sim.lastProgress = slot.progress;
    sim.surface.height = slot.height;
    sim.surface.gradient = track.gradient[slot.index];
    sim.surface.bank = track.bankSlope[slot.index];
}

/** @returns {RaceResult} */
function buildResult(race) {
    const entry = race.playerLaps;
    const raceMs = Math.round(race.ticks * FIXED_DT * 1000);
    const penalties = penaltiesOf(entry);

    return {
        raceTicks: race.ticks,
        raceMs,
        penalties,
        trackLimits: entry.sim.excursions,
        contactFaults: entry.contactPenalties,
        totalMs: raceMs + penalties * RACE_PENALTY_MS,
        position: classifyRace(race).findIndex((row) => row.opponentIndex === null) + 1,
        finalPosition: null,
    };
}

/**
 * Брои пресичанията на стартовата линия (в двете посоки) по прогреса.
 *
 * @param {{laps: number, lastProgress: number}} entry
 * @param {number} progress
 */
export function trackWrap(entry, progress) {
    if (entry.lastProgress > 0.85 && progress < 0.15) {
        entry.laps++;
    } else if (entry.lastProgress < 0.15 && progress > 0.85) {
        entry.laps--;
    }
    entry.lastProgress = progress;
}
