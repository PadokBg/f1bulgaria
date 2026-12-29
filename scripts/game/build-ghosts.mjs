/**
 * Генерира официалните духове на Падок („Чичо Падок“): за всяка писта
 * еталонният шофьор кара от соло старта три обиколки — Бронз, Сребро и
 * Злато — и кадрите на Сребро се записват в public/game-ghosts/{slug}.json.
 * Играта ги показва (златисти) на играчи без собствен рекорд — и първият на
 * пистата има срещу кого да кара.
 *
 *   node scripts/game/build-ghosts.mjs --fastbot=<fastbot.json> [--fast-out=<dir>]
 *
 * Пуска се след промяна на физиката/линията (заедно с make-fixture.mjs) —
 * духовете носят SIM_VERSION и стари версии тихо отпадат в клиента.
 *
 * The file (CONTRACTS C3): {v, lapMs, lapTicks, sectorsMs, frames, tiers:
 * {bronze, silver, gold: {lapMs, sectorsMs}}, fastBotMs, fastBotPace}.
 * lapMs, lapTicks, sectorsMs and frames are Silver's: Silver is the „Цел"
 * players chase (the promo, the mails, Telegram and the badge read lapMs),
 * so a reader that knows nothing of tiers keeps working.
 *
 * The tiers are a product decision (owner decision D1, 25.09.2026: beatable
 * by a committed player; LB-A47, ruled at R2 on 03.12.2026). The tier driver
 * is human-driver.mjs's `pad` preset as is (analog hands, the brain's own
 * throttle and brakes) from the solo spawn at TIER_PACES, chosen so that
 * Bronze → Silver and Silver → Gold are each ≥ 2 % faster on ≥ 22 of 24
 * tracks and the phone proxy at brain 0.85 beats Silver on ≥ 18 of 24. Every
 * tier keeps one clean lap: valid, three sector times, no stuck recovery.
 *
 * fastBotMs is the server's bot line: a lap more than fast_bot_margin_ms
 * under it goes to review (ValidateGameLapJob). It is measured outside this
 * script (LB-A6: the fastest valid lap with no stuck recovery of the bare
 * analog autopilot from the solo spawn over paces 0.95…1.10, to 1.20 when
 * 1.15 or 1.20 is faster, joined by every other bot variant built, such as
 * the W2 symmetric-bounds line) and handed in with --fastbot as
 * {slug: {fastBotMs, fastBotPace, driver, trace}}. Each trace is replayed the
 * way the server replays a solo lap (validate-lap.mjs) and must give that very
 * lap, valid and with no stuck recovery. Gold stays at or above
 * fastBotMs × 1.02, so an honest lap that beats Gold stays out of review.
 *
 * --fast-out=<dir> also writes the non-shipping test layer (ghosts-w3b-fast):
 * per track the fastBotMs lap itself as a ghost, for the lab's reads. Never
 * public/game-ghosts: that layer does not ship.
 *
 * All or nothing: nothing is written unless every track builds and passes.
 * Prints old → new lapMs and bytes per track.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { SIM_VERSION, createSimFromData, decodeTrace, encodeFrames, readTraceInput, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';

/** The brain's pace per tier (LB-A47 as the lead ruled it at R2, 03.12.2026); never above 1.00. */
const TIER_PACES = Object.freeze({ bronze: 0.72, silver: 0.77, gold: 0.83 });

/** Gold's floor against the fastest bot (A6.1): an honest lap that beats Gold stays out of review. */
const GOLD_OVER_FAST_BOT = 1.02;

/** A lap that has not finished in 10 minutes of sim time never will. */
const MAX_TICKS = 10 * 60 * 120;

const GHOST_DIR = 'public/game-ghosts';

const seconds = (ms) => (ms / 1000).toFixed(3);

const options = parseArguments(process.argv.slice(2));
const tracks = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const fastBots = JSON.parse(readFileSync(options.fastBotFile, 'utf8'));

const problems = [];
const builds = [];

for (const meta of tracks) {
    const trackData = JSON.parse(readFileSync(`public/game-tracks/${meta.slug}.json`, 'utf8'));
    const problemsBefore = problems.length;

    const tiers = {};
    for (const [tier, pace] of Object.entries(TIER_PACES)) {
        const lap = driveTierLap(trackData, pace);
        const problem = lapProblem(lap.event, lap.recoveries);
        if (problem === null) {
            tiers[tier] = lap.event;
        } else {
            problems.push(`${meta.slug}: ${tier} (pace ${pace}) — ${problem}`);
        }
    }

    const fastBot = fastBotLap(trackData, fastBots[meta.slug], options.fastOut !== null);
    if (typeof fastBot === 'string') {
        problems.push(`${meta.slug}: fastBot — ${fastBot}`);
    }

    if (problems.length > problemsBefore) {
        continue;
    }

    const { bronze, silver, gold } = tiers;
    if (!(bronze.lapMs > silver.lapMs && silver.lapMs > gold.lapMs)) {
        // lapTiers.js drops a tier that does not bracket Silver.
        problems.push(`${meta.slug}: Бронз / Сребро / Злато не са подредени (${[bronze, silver, gold].map((lap) => seconds(lap.lapMs)).join(' / ')} s)`);
        continue;
    }
    if (gold.lapMs < fastBot.lapMs * GOLD_OVER_FAST_BOT) {
        problems.push(`${meta.slug}: Злато ${seconds(gold.lapMs)} s е под fastBotMs ${seconds(fastBot.lapMs)} s × ${GOLD_OVER_FAST_BOT}`);
        continue;
    }

    builds.push({
        slug: meta.slug,
        silver: { lapMs: silver.lapMs, lapTicks: silver.lapTicks, sectorsMs: silver.sectorsMs, frames: silver.frames },
        bronze: { lapMs: bronze.lapMs, sectorsMs: bronze.sectorsMs },
        gold: { lapMs: gold.lapMs, sectorsMs: gold.sectorsMs },
        fastBot,
    });
}

if (problems.length > 0) {
    for (const problem of problems) {
        console.error(problem);
    }
    console.error(`Духовете НЕ са обновени: ${problems.length} проблема.`);
    process.exit(1);
}

mkdirSync(GHOST_DIR, { recursive: true });
if (options.fastOut !== null) {
    mkdirSync(options.fastOut, { recursive: true });
}

console.log(
    `Чичо Падок (pad): Бронз ${TIER_PACES.bronze} / Сребро ${TIER_PACES.silver} / Злато ${TIER_PACES.gold}; ` +
    `fastBot от ${options.fastBotFile}`
);

let bytesBefore = 0;
let bytesAfter = 0;
let stepsBronzeSilver = 0;
let stepsSilverGold = 0;

for (const { slug, silver, bronze, gold, fastBot } of builds) {
    const path = `${GHOST_DIR}/${slug}.json`;
    const previous = previousGhost(path);
    const body = JSON.stringify({
        v: SIM_VERSION,
        lapMs: silver.lapMs,
        lapTicks: silver.lapTicks,
        sectorsMs: silver.sectorsMs,
        frames: encodeFrames(silver.frames),
        tiers: {
            bronze: { lapMs: bronze.lapMs, sectorsMs: bronze.sectorsMs },
            silver: { lapMs: silver.lapMs, sectorsMs: silver.sectorsMs },
            gold: { lapMs: gold.lapMs, sectorsMs: gold.sectorsMs },
        },
        fastBotMs: fastBot.lapMs,
        fastBotPace: fastBot.pace,
    });
    writeFileSync(path, body);

    if (options.fastOut !== null) {
        writeFileSync(
            `${options.fastOut}/${slug}.json`,
            JSON.stringify({
                v: SIM_VERSION,
                lapMs: fastBot.lapMs,
                lapTicks: fastBot.lapTicks,
                sectorsMs: fastBot.sectorsMs,
                frames: encodeFrames(fastBot.frames),
                fastBotMs: fastBot.lapMs,
                fastBotPace: fastBot.pace,
            })
        );
    }

    const bytes = Buffer.byteLength(body);
    bytesAfter += bytes;
    bytesBefore += previous?.bytes ?? 0;
    stepsBronzeSilver += silver.lapMs <= bronze.lapMs * 0.98 ? 1 : 0;
    stepsSilverGold += gold.lapMs <= silver.lapMs * 0.98 ? 1 : 0;

    const before = previous?.lapMs ? `v${previous.v} ${seconds(previous.lapMs)} s → ` : '';
    console.log(
        `${slug}: ${before}v${SIM_VERSION} ${seconds(silver.lapMs)} s ` +
        `(Бронз ${seconds(bronze.lapMs)} s, Злато ${seconds(gold.lapMs)} s; ` +
        `fastBot ${seconds(fastBot.lapMs)} s @${fastBot.pace} ${fastBot.driver}, Злато ×${(gold.lapMs / fastBot.lapMs).toFixed(3)}; ` +
        `сектори ${silver.sectorsMs.map(seconds).join(' / ')}; ${previous ? `${previous.bytes} → ` : ''}${bytes} B)`
    );
}

console.log(
    `${builds.length} духа: Бронз → Сребро ≥ 2 % на ${stepsBronzeSilver}/${builds.length}, ` +
    `Сребро → Злато ≥ 2 % на ${stepsSilverGold}/${builds.length}; ${bytesBefore} → ${bytesAfter} B` +
    `${options.fastOut !== null ? `; бързият слой в ${options.fastOut}` : ''}`
);

/**
 * @param {string[]} args
 * @returns {{fastBotFile: string, fastOut: string|null}}
 */
function parseArguments(args) {
    const parsed = { fastBotFile: null, fastOut: null };
    for (const arg of args) {
        const eq = arg.indexOf('=');
        const name = eq < 0 ? arg : arg.slice(0, eq);
        const value = eq < 0 ? '' : arg.slice(eq + 1);
        if (name === '--fastbot' && value !== '') {
            parsed.fastBotFile = value;
        } else if (name === '--fast-out' && value !== '') {
            parsed.fastOut = value;
        } else {
            refuse(`непознат аргумент „${arg}“`);
        }
    }
    if (parsed.fastBotFile === null) {
        refuse('липсва --fastbot=<файл>: fastBotMs, fastBotPace и трасето на бота за всяка писта (LB-A6)');
    }
    if (parsed.fastOut !== null && resolve(parsed.fastOut).toLowerCase() === resolve(GHOST_DIR).toLowerCase()) {
        refuse('--fast-out не може да е public/game-ghosts: бързият слой не се пуска');
    }
    return parsed;
}

/** @param {string} message */
function refuse(message) {
    console.error(`Духовете НЕ са обновени: ${message}`);
    process.exit(1);
}

/**
 * One tier lap from the solo spawn: the pad preset as is at the brain's pace,
 * with the stuck recoveries counted from the spawn to the flag.
 *
 * @param {object} trackData
 * @param {number} pace
 * @returns {{event: object|null, recoveries: number}}
 */
function driveTierLap(trackData, pace) {
    const sim = createSimFromData(trackData);
    sim.reset(false, soloSpawnIndex(sim.track));
    const driver = createHumanDriver(sim, { ...HUMAN_PRESETS.pad, pace });
    driver.reset();
    const input = { steer: 0, throttle: 0, brake: 0 };
    let recoveries = 0;
    let wasRecovering = false;

    for (let tick = 0; tick < MAX_TICKS; tick++) {
        driver.drive(input);
        const event = sim.tick(input);
        if (sim.recovering && !wasRecovering) {
            recoveries++;
        }
        wasRecovering = sim.recovering;
        if (event?.type === 'finished') {
            return { event, recoveries };
        }
    }

    return { event: null, recoveries };
}

/**
 * Why a lap cannot be a ghost, or null for a clean one.
 *
 * @param {object|null} event the 'finished' event
 * @param {number} recoveries
 * @returns {string|null}
 */
function lapProblem(event, recoveries) {
    if (event === null) {
        return 'не завърши обиколка';
    }
    if (!event.valid) {
        return `невалидна обиколка (${event.invalidation?.reason ?? '?'})`;
    }
    if (recoveries > 0) {
        return `${recoveries} засядания`;
    }
    if (!event.frames || !event.sectorsMs.every((ms) => ms !== null)) {
        return 'без кадри или сектори';
    }
    return null;
}

/**
 * The fastest bot's lap, replayed the way the server replays a solo lap
 * (validate-lap.mjs: the version, the spawn, then every input from rest on
 * the spawn), with the stuck recoveries counted. A string says why it is
 * refused.
 *
 * @param {object} trackData
 * @param {{fastBotMs: number, fastBotPace: number, driver?: string, trace: string}|undefined} entry
 * @param {boolean} needsGhost the lap is also written as a ghost (--fast-out)
 * @returns {{lapMs: number, lapTicks: number, sectorsMs: number[], frames: Float32Array|null, pace: number, driver: string}|string}
 */
function fastBotLap(trackData, entry, needsGhost) {
    if (!entry || !Number.isInteger(entry.fastBotMs) || entry.fastBotMs <= 0 || !(entry.fastBotPace > 0) || typeof entry.trace !== 'string') {
        return 'няма го в --fastbot';
    }
    const sim = createSimFromData(trackData);
    const spawn = soloSpawnIndex(sim.track);
    const trace = decodeTrace(entry.trace);
    if (trace === null || trace.v !== SIM_VERSION) {
        return `трасето не е за sim v${SIM_VERSION}`;
    }
    if (trace.start?.spawn !== spawn) {
        return 'трасето не тръгва от соло старта';
    }

    sim.reset(false, spawn);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const ticks = Math.floor(trace.inputs.length / 2);
    let recoveries = 0;
    let wasRecovering = false;
    let finished = null;
    for (let i = 0; i < ticks && finished === null; i++) {
        const event = sim.tick(readTraceInput(trace.inputs, i, input));
        if (sim.recovering && !wasRecovering) {
            recoveries++;
        }
        wasRecovering = sim.recovering;
        if (event?.type === 'finished') {
            finished = event;
        }
    }

    if (finished === null) {
        return 'повторението не завършва обиколка';
    }
    if (!finished.valid) {
        return `невалидна обиколка (${finished.invalidation?.reason ?? '?'})`;
    }
    if (recoveries > 0) {
        return `${recoveries} засядания`;
    }
    if (finished.lapMs !== entry.fastBotMs) {
        return `повторението дава ${finished.lapMs} ms, не ${entry.fastBotMs} ms`;
    }
    if (needsGhost && (!finished.frames || !finished.sectorsMs.every((ms) => ms !== null))) {
        return 'без кадри или сектори за бързия слой';
    }
    return {
        lapMs: finished.lapMs,
        lapTicks: finished.lapTicks,
        sectorsMs: finished.sectorsMs,
        frames: finished.frames,
        pace: entry.fastBotPace,
        driver: String(entry.driver ?? '?'),
    };
}

/**
 * @param {string} path
 * @returns {{v: number|null, lapMs: number|null, bytes: number}|null}
 */
function previousGhost(path) {
    if (!existsSync(path)) {
        return null;
    }
    const bytes = statSync(path).size;
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        return { v: parsed?.v ?? null, lapMs: parsed?.lapMs ?? null, bytes };
    } catch {
        return { v: null, lapMs: null, bytes };
    }
}
