/**
 * Wall-pin bench (not a test): does a car pinned nose-first against a street
 * circuit's wall get out, by itself or with a steering player, and does the
 * wall-stuck clock leave a car alone that is getting away?
 *
 *   node scripts/game/wall-pin-bench.mjs [--tracks=monaco,marina_bay,baku,vegas,jeddah]
 *        [--max=40] [--stride=7] [--seconds=12] [--moving=on|off] [--seeds=5]
 *
 * Every `stride` points, on each side whose wall stands within 3 m of the
 * edge (at most `max` placements per track), the car is put 3 m from the wall,
 * heading 60° into it at 8 m/s, and driven for `seconds`:
 *   auto     throttle 1, steer 0 (the phone's auto-throttle, nobody steering)
 *   steer    1 s into the wall, then full lock and throttle until the car is
 *            out (at STUCK_SPEED, off the wall for 0.25 s), then it drives on
 *            with the autopilot as a player would (the better sign)
 *   phone    the same with what a phone delivers: INPUT's automatic throttle
 *            policy as Game.js wires it (no wall hold) and the held key through
 *            the steering assist (the better sign); needs INPUT's files
 *   lock     steer without the driving on: full lock to the end. The car spins
 *            in circles, so physics alone frees 7 / 0 / 1 / 5 / 2 of these
 *            (lockFree, for the record: B0's pinned-human counts, 22 / 10 / 11
 *            / 15 / 19, are lockFree plus the off-track clock's recoveries)
 *   reverse  1 s in, 1.5 s on the brake with opposite lock, then full lock
 *            and throttle (the better sign); the brake does not reverse a
 *            car from rest (physics.js), so this mostly waits
 *   idle     the throttle cut at the first wall contact, nothing after (a
 *            hold that waits for the player, or a desktop player who stops)
 * A run is "rec" when the stuck recovery fires, "free" when the car drove
 * more than 30 points away, else "pinned"; steerFree / phoneFree / reverseFree
 * count the placements the driver got out of without a recovery.
 *
 * Gates (lead ruling LB-A17):
 *   A3.1  auto, steer, reverse, idle out (rec or free) at least 38 of 40 on each
 *         street circuit, none pinned
 *   A3.4  steerFree and phoneFree at least 11 / 5 / 6 / 8 / 10 on Monaco /
 *         Marina Bay / Baku / Vegas / Jeddah (half of B0's pinned-human counts)
 *   A3.5  (--moving) no wall-clock recovery of a car that moved 1.5 m or more in
 *         the 1.75 s before it, measured before the recovery moves it, for
 *         every car: solo racePhone 0.80 / 0.85, phone 0.85, phone+lag 0.85,
 *         novice 0.75 wobble 0.4; races Новак · Спринт with racePhone 0.80, 5
 *         hand seeds, lap-1 queues included; the five street circuits. Read two
 *         ways: `moved` from the position 1.75 s before, `movedMax` from the
 *         farthest position of those 1.75 s. Its race rows need RACE's and
 *         INPUT's files.
 *
 * Prints a table and, last, one `BENCH {json}` line (≤ 3.5 KB).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { mulberry32 } from '../../resources/js/game/random.js';
import { SIM_VERSION, createSimFromData, soloSpawnIndex } from '../../resources/js/game/sim.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FLAG_VALUE = /^[A-Za-z0-9._,-]*$/;
const FLAGS = new Set(['tracks', 'max', 'stride', 'seconds', 'moving', 'seeds']);
const flags = {};
for (const arg of process.argv.slice(2)) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match || !FLAGS.has(match[1]) || !FLAG_VALUE.test(match[2] ?? '')) {
        console.error(`wall-pin-bench: unknown argument ${arg}`);
        process.exit(2);
    }
    flags[match[1]] = match[2] ?? true;
}

const slugs = String(flags.tracks ?? 'monaco,marina_bay,baku,vegas,jeddah').split(',');
const MAX = Number(flags.max ?? 40);
const STRIDE = Number(flags.stride ?? 7);
const TICKS = Math.round(Number(flags.seconds ?? 12) * 120);
const SEEDS = Number(flags.seeds ?? 5);
const MOVING = String(flags.moving ?? 'on') === 'on';
const GATE = 38 / 40;
const STEER_FREE_MIN = { monaco: 11, marina_bay: 5, baku: 6, vegas: 8, jeddah: 10 };
/** sim.js STUCK_TICKS and WALL_SCRAPE_TICKS: the wall clocks fire on the tick after they hold this many. */
const WALL_CLOCK_TICKS = 210;
const WALL_SCRAPE_TICKS = 600;
const MOVED_METRES = 1.5;
const OUT_SPEED = 3.5;
const OUT_CLEAR_TICKS = 30;

// INPUT's and RACE's files join this mirror only at CORE's merge.
const shaping = await import('../../resources/js/game/steerShaping.js').catch(() => null);
const autoThrottle = await import('../../resources/js/game/autoThrottle.js').catch(() => null);
const human = await import('./lib/human-driver.mjs').catch(() => null);
const raceModule = await import('../../resources/js/game/race.js').catch(() => null);

function place(sim, t, i, side) {
    const wall = side > 0 ? t.wallRight[i] : t.wallLeft[i];
    sim.reset(false);
    const lateral = (wall - 3) * side;
    const heading = Math.atan2(t.tx[i], t.tz[i]);
    sim.state.x = t.xs[i] + t.nx[i] * lateral;
    sim.state.z = t.zs[i] + t.nz[i] * lateral;
    sim.state.heading = heading + (side > 0 ? -1 : 1) * 1.05;
    sim.state.vForward = 8;
    sim.trackIndexHint = i;
}

/** @returns {{outcome: 'rec'|'free'|'pinned', seconds: number}} */
function run(sim, t, i, policy) {
    for (let k = 0; k < TICKS; k++) {
        sim.tick(policy(k));
        if (sim.recovering) {
            return { outcome: 'rec', seconds: (k + 1) / 120 };
        }
    }
    const h = sim.trackIndexHint;
    const moved = Math.abs(h - i) > 30 && Math.abs(h - i) < t.count - 30;

    return { outcome: moved ? 'free' : 'pinned', seconds: TICKS / 120 };
}

const AUTO = () => ({ steer: 0, throttle: 1, brake: 0 });
const steerAway = (s) => (k) => (k < 120 ? AUTO() : { steer: s, throttle: 1, brake: 0 });

/** Out of the wall: up to the stuck speed and 0.25 s without a contact. */
const isOut = (sim) => Math.abs(sim.state.vForward) >= OUT_SPEED && sim.wallContactTicks >= OUT_CLEAR_TICKS;

/** A held key until the car is out, then the autopilot: `steerOf` is what the key delivers. */
function steerOut(sim, s, steerOf = (key) => key, throttleOf = () => 1) {
    const options = { pace: 0.8 };
    const input = { steer: 0, throttle: 0, brake: 0 };
    let out = false;
    return (k) => {
        if (!out && k >= 120 && isOut(sim)) {
            out = true;
            resetAutopilotDriver(sim);
        }
        if (out) {
            driveAutopilot(sim, input, options);
            return input;
        }
        input.steer = steerOf(k < 120 ? 0 : s);
        input.throttle = throttleOf();
        input.brake = 0;
        return input;
    };
}
const reverseOut = (s) => (k) =>
    k < 120 ? AUTO() : k < 300 ? { steer: -s, throttle: 0, brake: 1 } : { steer: s, throttle: 1, brake: 0 };

/** The phone's hands on the same manoeuvre: Game.js's policy and steering assist. */
function phoneAway(sim, s) {
    const policy = autoThrottle.createAutoThrottle();
    const shaper = shaping.createSteerShaper();
    const inputs = { brake: 0, aheadGapM: Infinity, closingMs: 0, raceLap: 0 };
    return steerOut(sim, s, (key) => shaper.shape(key, sim.state.vForward, FIXED_DT, sim.state.vLateral), () => policy.throttle(inputs));
}

/** Throttle until the first wall contact, then nothing. */
function idleAfterContact(sim) {
    let touched = false;
    return () => {
        touched ||= sim.wallContactTicks === 0;
        return touched ? { steer: 0, throttle: 0, brake: 0 } : AUTO();
    };
}

const rows = [];
const hasPhone = shaping !== null && autoThrottle !== null;
for (const slug of slugs) {
    const sim = createSimFromData(JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8')));
    const t = sim.track;
    const row = {
        slug, n: 0, auto: 0, autoRec: 0, steer: 0, steerFree: 0, phone: 0, phoneFree: 0, lockFree: 0, reverse: 0, reverseFree: 0, idle: 0, pinned: 0, autoSecondsMax: 0, autoSecondsSum: 0,
    };
    for (let i = 0; i < t.count && row.n < MAX; i += STRIDE) {
        for (const side of [1, -1]) {
            if (row.n >= MAX) {
                break;
            }
            const wall = side > 0 ? t.wallRight[i] : t.wallLeft[i];
            if (!Number.isFinite(wall) || wall > t.halfWidths[i] + 3) {
                continue;
            }
            row.n++;
            place(sim, t, i, side);
            const auto = run(sim, t, i, AUTO);
            if (auto.outcome !== 'pinned') {
                row.auto++;
            }
            if (auto.outcome === 'rec') {
                row.autoRec++;
                row.autoSecondsSum += auto.seconds;
                row.autoSecondsMax = Math.max(row.autoSecondsMax, auto.seconds);
            }
            // The better sign of each: free beats a recovery beats pinned.
            const rank = { free: 2, rec: 1, pinned: 0 };
            let steered = 'pinned';
            let reversed = 'pinned';
            let phoned = 'pinned';
            let locked = 'pinned';
            for (const s of [1, -1]) {
                place(sim, t, i, side);
                const a = run(sim, t, i, steerOut(sim, s)).outcome;
                steered = rank[a] > rank[steered] ? a : steered;
                place(sim, t, i, side);
                const d = run(sim, t, i, steerAway(s)).outcome;
                locked = rank[d] > rank[locked] ? d : locked;
                place(sim, t, i, side);
                const b = run(sim, t, i, reverseOut(s)).outcome;
                reversed = rank[b] > rank[reversed] ? b : reversed;
                if (hasPhone) {
                    place(sim, t, i, side);
                    const c = run(sim, t, i, phoneAway(sim, s)).outcome;
                    phoned = rank[c] > rank[phoned] ? c : phoned;
                }
            }
            place(sim, t, i, side);
            const idle = run(sim, t, i, idleAfterContact(sim)).outcome;
            row.idle += idle !== 'pinned' ? 1 : 0;
            row.steer += steered !== 'pinned' ? 1 : 0;
            row.steerFree += steered === 'free' ? 1 : 0;
            row.phone += phoned !== 'pinned' ? 1 : 0;
            row.phoneFree += phoned === 'free' ? 1 : 0;
            row.lockFree += locked === 'free' ? 1 : 0;
            row.reverse += reversed !== 'pinned' ? 1 : 0;
            row.reverseFree += reversed === 'free' ? 1 : 0;
            row.pinned += [auto.outcome, steered, reversed, idle].filter((o) => o === 'pinned').length;
        }
    }
    row.autoSecondsMean = row.autoRec > 0 ? +(row.autoSecondsSum / row.autoRec).toFixed(2) : null;
    row.autoSecondsMax = +row.autoSecondsMax.toFixed(2);
    delete row.autoSecondsSum;
    const need = row.n * GATE;
    row.a31 = row.n > 0 && row.auto >= need && row.steer >= need && row.reverse >= need && row.idle >= need && row.pinned === 0 ? 'ok' : 'FAIL';
    const floor = STEER_FREE_MIN[slug] ?? 0;
    row.a34 = !hasPhone ? 'no INPUT' : row.steerFree >= floor && row.phoneFree >= floor ? 'ok' : 'FAIL';
    rows.push(row);
}

console.table(rows);

// ── A3.5: the wall clock never takes a car that is getting away ──────────────

/**
 * Watches one sim: where it was on each of the last 1.75 s of ticks, and every
 * recovery's cause. Call before the tick; a recovery moves the car inside
 * tick(), so what this holds is the car before it.
 */
function createWatch(sim, stats) {
    const size = WALL_CLOCK_TICKS + 1;
    const xs = new Float64Array(size);
    const zs = new Float64Array(size);
    let k = 0;
    let wallBefore = 0;
    let offBefore = 0;
    let wasRecovering = false;
    return {
        before() {
            xs[k % size] = sim.state.x;
            zs[k % size] = sim.state.z;
            k++;
            wallBefore = Math.max(sim.wallStuckTicks, sim.wallScrapeTicks >= WALL_SCRAPE_TICKS ? WALL_CLOCK_TICKS : 0);
            offBefore = sim.offTrackTicks;
            wasRecovering = sim.recovering;
        },
        after() {
            if (!sim.recovering || wasRecovering) {
                return;
            }
            // The off-track clock runs first in tick(); the wall clock fires past WALL_CLOCK_TICKS.
            if (offBefore >= WALL_CLOCK_TICKS || wallBefore < WALL_CLOCK_TICKS) {
                stats.otherRecoveries++;
                return;
            }
            stats.wallRecoveries++;
            const last = (k - 1) % size;
            const first = k >= size ? k % size : 0;
            const net = Math.hypot(xs[last] - xs[first], zs[last] - zs[first]);
            let farthest = 0;
            for (let j = 0; j < Math.min(k, size); j++) {
                farthest = Math.max(farthest, Math.hypot(xs[last] - xs[j], zs[last] - zs[j]));
            }
            stats.netMax = Math.max(stats.netMax, +net.toFixed(2));
            stats.farthestMax = Math.max(stats.farthestMax, +farthest.toFixed(2));
            if (net >= MOVED_METRES) {
                stats.moved++;
            }
            if (farthest >= MOVED_METRES) {
                stats.movedMax++;
            }
        },
    };
}

const newStats = (name) => ({ d: name, runs: 0, unfinished: 0, wallRecoveries: 0, otherRecoveries: 0, moved: 0, movedMax: 0, netMax: 0, farthestMax: 0 });

function soloRow(name, makeDrive) {
    const stats = newStats(name);
    for (const slug of slugs) {
        const sim = createSimFromData(JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8')));
        sim.reset(false, soloSpawnIndex(sim.track));
        resetAutopilotDriver(sim);
        const drive = makeDrive(sim);
        const watch = createWatch(sim, stats);
        const input = { steer: 0, throttle: 0, brake: 0 };
        let finished = false;
        for (let tick = 0; tick < 600 * 120 && !finished; tick++) {
            drive(input, tick);
            watch.before();
            finished = sim.tick(input)?.type === 'finished';
            watch.after();
        }
        stats.runs++;
        stats.unfinished += finished ? 0 : 1;
    }
    return stats;
}

const humanDrive = (preset, pace) => (sim) => {
    const driver = human.createHumanDriver(sim, { ...human.HUMAN_PRESETS[preset], pace });
    driver.reset();
    return (input) => {
        driver.drive(input);
    };
};

const noviceDrive = (pace, wobble) => (sim) => {
    const options = { pace };
    return (input, tick) => {
        driveAutopilot(sim, input, options);
        input.steer = Math.max(-1, Math.min(1, input.steer + Math.sin(tick * 0.013) * wobble));
    };
};

/** race-bench's phone proxy hands (LB-12): seed 1 is the middle, the others are drawn around it. */
function handsOf(seed) {
    const rand = seed === 1 ? () => 0.5 : mulberry32((seed * 2654435761) >>> 0);
    return {
        reactionTicks: Math.round(Math.max(0, 0.15 - 0.03 + rand() * 0.06) / FIXED_DT),
        minHoldTicks: Math.round(Math.max(0, 0.12 - 0.02 + rand() * 0.04) / FIXED_DT),
    };
}

function raceRow(name) {
    const stats = newStats(name);
    for (const slug of slugs) {
        const data = JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8'));
        for (let seed = 1; seed <= SEEDS; seed++) {
            const race = raceModule.createRace(createSimFromData(data), raceModule.RACE_OPPONENTS, { level: 'novak', laps: 1 });
            const driver = human.createHumanDriver(race.player, { ...human.HUMAN_PRESETS.racePhone, ...handsOf(seed), pace: 0.8, race });
            driver.reset();
            const watches = [race.player, ...race.opponents.map((opp) => opp.sim)].map((sim) => createWatch(sim, stats));
            const input = { steer: 0, throttle: 0, brake: 0 };
            const maxTicks = Math.round((25 * 60) / FIXED_DT);
            let ticks = 0;
            for (; ticks < maxTicks && race.classification === null; ticks++) {
                driver.drive(input);
                for (const watch of watches) {
                    watch.before();
                }
                raceModule.stepRace(race, input);
                for (const watch of watches) {
                    watch.after();
                }
            }
            stats.runs++;
            stats.unfinished += race.classification === null ? 1 : 0;
        }
    }
    return stats;
}

const movingRows = [];
if (MOVING) {
    movingRows.push(soloRow('novice 0.75 w0.4', noviceDrive(0.75, 0.4)));
    if (human !== null) {
        movingRows.push(soloRow('racePhone 0.80', humanDrive('racePhone', 0.8)));
        movingRows.push(soloRow('racePhone 0.85', humanDrive('racePhone', 0.85)));
        movingRows.push(soloRow('phone 0.85', humanDrive('phone', 0.85)));
        movingRows.push(soloRow('phone+lag 0.85', humanDrive('phone+lag', 0.85)));
        movingRows.push(raceRow(`Новак · Спринт racePhone 0.80 ×${SEEDS}`));
    } else {
        movingRows.push({ d: 'human and race rows', unavailable: true });
    }
    console.table(movingRows);
}
const a35 = !MOVING ? null : movingRows.some((row) => row.unavailable) ? 'incomplete' : movingRows.every((row) => row.movedMax === 0) ? 'ok' : movingRows.every((row) => row.moved === 0) ? 'ok-net' : 'FAIL';
console.log(`A3.1 ${rows.every((row) => row.a31 === 'ok') ? 'ok' : 'FAIL'}; A3.4 ${!hasPhone ? 'incomplete' : rows.every((row) => row.a34 === 'ok') ? 'ok' : 'FAIL'}; A3.5 ${a35}`);

const compactMoving = (row) => (row.unavailable ? row : [row.d, row.runs, row.unfinished, row.wallRecoveries, row.otherRecoveries, row.moved, row.movedMax, row.netMax, row.farthestMax]);
console.log(
    `BENCH ${JSON.stringify({
        tool: 'wall-pin-bench',
        sim: SIM_VERSION,
        max: MAX,
        seconds: TICKS / 120,
        a35,
        rows,
        movingKeys: 'driver,runs,unfinished,wallRecoveries,otherRecoveries,moved,movedMax,netMax,farthestMax',
        moving: movingRows.map(compactMoving),
    })}`
);
