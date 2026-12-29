/**
 * Стенд за СЪСТЕЗАНИЕТО: „играч" срещу полето на дадено ниво и формат.
 * Мери не само кой печели, а дали изобщо има състезание: изпреварвания, дял
 * от времето в близка битка, контакти, вини на първата обиколка и грешки на
 * ботовете.
 *
 *   node scripts/game/race-bench.mjs [--level=novak|pilot|champion] [--laps=1|3]
 *        [--driver=phone|pilot|desk|auto|pass] [--brain=<pace>] [--brains=1|3] [--seeds=<n>]
 *        [--shard=<i>-of-<n>] [--tracks=<slug>.<slug>…] [--reaction=<s>] [--hold=<s>]
 *        [--assist=on|off] [--rows=none]
 *
 * Flags only (no positional arguments; values [A-Za-z0-9._-]), so it runs on
 * the laptop and as a lab suite step alike. Drivers (LB-12, LB-A19):
 *   phone  the phone proxy: scripts/game/lib/human-driver.mjs `racePhone`
 *          (keys tapped with a 0.12 s minimum hold, 0.15 s late, steering
 *          shaping, the automatic throttle with its lap-1 traffic lift),
 *          brain = the autopilot at --brain (default 0.80, Новак's gate)
 *   pilot  the same proxy at brain 0.85 (the phone at Пилот, recorded; Пилот's
 *          gate is the analog autopilot at 0.85)
 *   desk   keys as desktop ships them: `raceKbd` (a 0.05 s minimum press,
 *          racePhone's reaction and jitter, no steering assist, the brain's
 *          throttle), brain 0.85: desktop's first race, Пилот · Спринт
 *   auto   the autopilot itself, analog (default 0.95, Шампион's gate)
 *   pass   an analog driver that attempts passes: behind a car in its lane
 *          and not slower, it pulls into the side with room and holds the
 *          move until it is past or the move is lost (default brain: the
 *          level's gate pace)
 * Seeds vary the human's hands, not the race (a race is a function of the
 * track and the input): seed 1 has the preset's reaction and hold (or
 * --reaction / --hold), every further seed draws them ±0.03 s / ±0.02 s
 * around those. --assist switches the human driver's steering assist
 * (steerShaping.js) on or off against its preset (desk ships it off: D7-3's
 * question reads the desk row with it on).
 * The analog drivers have one seed; a race is deterministic per tree, so one
 * brain gives a knife-edge median: --brains=3 runs each track at --brain − 0.01,
 * --brain and --brain + 0.01 (their summary then has perBrain and medianS, and
 * a compact row's seed is the brain's number, 1–3).
 *
 * Columns: the track and seed, start → flag → final position, lights to flag
 * in minutes, penalties (track limits / contact) on the player, the player's
 * on-track passes and lost places (1 Hz), field order changes, % of the race
 * with a car within 30 m, contacts (impulse > 1.5), contact faults (all /
 * lap 1 / by the player / on the player), faults the start rule and the
 * chain rule waived, overtake-mode grants (all / the player's), bot mistakes.
 * The summary also counts, while the player races: the bots' and the
 * player's stuck recoveries, the bots' kerb share (their ticks on a kerb,
 * not recovering), the bots' yellow-flag incidents (flagZones.js's bot rule:
 * a bot being recovered, or BOT_OFF_DEBOUNCE_S on gravel or grass, counted at
 * its onset wherever the player is) and the player's own lap-1 faults.
 * The last line is `BENCH {json}` (≤ 3.5 KB: the summary plus one compact
 * row per race, `track index:seed:final:lights-to-flag s:lap-1 faults:
 * player faults:passes:lost`).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { datan2, dcos, dsin } from '../../resources/js/game/dmath.js';
import { FLAG_TUNING } from '../../resources/js/game/flagZones.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    FAULT_ALIGNMENT,
    FAULT_IMPULSE,
    FAULT_IMPULSE_START,
    RACE_FORMAT_LAPS,
    RACE_LEVELS,
    RACE_OPPONENTS,
    createRace,
    stepRace,
} from '../../resources/js/game/race.js';
import { mulberry32 } from '../../resources/js/game/random.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MAX_TICKS = Math.round((25 * 60) / FIXED_DT);
const BENCH_LIMIT = 3500;

/** LB-12's gate pace per level: the pass driver's default brain. */
const GATE_PACE = { novak: 0.8, pilot: 0.85, champion: 0.95 };
const DRIVERS = {
    phone: { kind: 'human', preset: 'racePhone', brain: 0.8 },
    pilot: { kind: 'human', preset: 'racePhone', brain: 0.85 },
    desk: { kind: 'human', preset: 'raceKbd', brain: 0.85 },
    auto: { kind: 'auto', brain: 0.95 },
    pass: { kind: 'pass', brain: null },
};

const usage = (message) => {
    console.error(`race-bench: ${message}\n  node scripts/game/race-bench.mjs [--level=novak|pilot|champion] [--laps=1|3] [--driver=phone|pilot|desk|auto|pass] [--brain=<pace>] [--brains=1|3] [--seeds=<n>] [--shard=<i>-of-<n>] [--tracks=<slug>.<slug>] [--reaction=<s>] [--hold=<s>] [--assist=on|off] [--rows=none]`);
    process.exit(2);
};

const flags = {};
for (const arg of process.argv.slice(2)) {
    const match = /^--([a-z]+)=([A-Za-z0-9._-]+)$/.exec(arg);
    if (!match) {
        usage(`not a --flag=value argument: ${arg}`);
    }
    flags[match[1]] = match[2];
}
for (const key of Object.keys(flags)) {
    if (!['level', 'laps', 'driver', 'brain', 'brains', 'seeds', 'shard', 'tracks', 'rows', 'reaction', 'hold', 'assist'].includes(key)) {
        usage(`unknown flag --${key}`);
    }
}

const level = flags.level ?? 'champion';
const laps = Number(flags.laps ?? 3);
const driverName = flags.driver ?? 'auto';
if (!Object.keys(RACE_LEVELS).includes(level)) usage(`--level=${level}`);
if (!RACE_FORMAT_LAPS.includes(laps)) usage(`--laps=${flags.laps}`);
if (!Object.hasOwn(DRIVERS, driverName)) usage(`--driver=${driverName}`);
const driver = DRIVERS[driverName];
const brain = Number(flags.brain ?? driver.brain ?? GATE_PACE[level]);
if (!(brain > 0 && brain < 2)) usage(`--brain=${flags.brain}`);
if (driver.preset && !HUMAN_PRESETS[driver.preset]) usage(`--driver=${driverName} needs HUMAN_PRESETS.${driver.preset}, which scripts/game/lib/human-driver.mjs does not have in this tree`);
if (!['1', '3'].includes(flags.brains ?? '1')) usage(`--brains=${flags.brains}: 1 or 3`);
if (flags.brains === '3' && driver.kind === 'human') usage('--brains=3 is for the analog drivers (auto, pass): the human drivers spread over --seeds');
if (flags.assist !== undefined && (driver.kind !== 'human' || !['on', 'off'].includes(flags.assist))) usage(`--assist=${flags.assist}: on or off, for the human drivers`);
// toFixed: 0.94 is the very double of --brain=0.94, so a row equals that one-brain run.
const brains = flags.brains === '3' ? [-1, 0, 1].map((k) => Number((brain + k * 0.01).toFixed(3))) : [brain];
const seeds = driver.kind === 'human' ? Number(flags.seeds ?? 1) : 1;
if (!Number.isInteger(seeds) || seeds < 1 || seeds > 50) usage(`--seeds=${flags.seeds}`);
const shardMatch = /^(\d+)-of-(\d+)$/.exec(flags.shard ?? '1-of-1');
if (!shardMatch || Number(shardMatch[1]) < 1 || Number(shardMatch[1]) > Number(shardMatch[2])) usage(`--shard=${flags.shard}`);
const [shard, shards] = [Number(shardMatch[1]), Number(shardMatch[2])];

const index = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((track) => track.slug);
const requested = flags.tracks ? flags.tracks.split('.') : index;
for (const slug of requested) {
    if (!index.includes(slug)) usage(`unknown track ${slug}`);
}
// Shards take every n-th track, so the long and the short tracks spread out.
const slugs = requested.filter((_, k) => k % shards === shard - 1);

/** The preset's hands (or --reaction / --hold, seconds): seed 1 has them, the others are drawn ±0.03 / ±0.02 s around them. */
const preset = driver.kind === 'human'
    ? { ...HUMAN_PRESETS[driver.preset], ...(flags.assist !== undefined ? { shaping: flags.assist === 'on' } : {}) }
    : { reactionS: 0, minHoldS: 0 };
const REACTION_S = Number(flags.reaction ?? preset.reactionS ?? preset.reactionTicks * FIXED_DT);
const HOLD_S = Number(flags.hold ?? preset.minHoldS ?? preset.minHoldTicks * FIXED_DT);
if (!(REACTION_S >= 0 && REACTION_S <= 1) || !(HOLD_S >= 0 && HOLD_S <= 1)) usage('--reaction / --hold: seconds, 0–1');
function handsOf(seed) {
    const rand = seed === 1 ? () => 0.5 : mulberry32((seed * 2654435761) >>> 0);
    return {
        reactionTicks: Math.round(Math.max(0, REACTION_S - 0.03 + rand() * 0.06) / FIXED_DT),
        minHoldTicks: Math.round(Math.max(0, HOLD_S - 0.02 + rand() * 0.04) / FIXED_DT),
    };
}

// ── The pass driver ─────────────────────────────────────────────────────

const PASS_OFFSET = 2.6; // m beside the car it passes
const PASS_RANGE = 40; // m: a car this close ahead in the lane is a target
const PASS_LANE = 2.3; // m: the same lane
const PASS_MAX_TICKS = Math.round(8 / FIXED_DT);
const PASS_COOLDOWN_TICKS = Math.round(2 / FIXED_DT);

const wrapIndex = (i, n) => ((i % n) + n) % n;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lateralOf = (sim) => {
    const t = sim.track;
    const i = wrapIndex(sim.trackIndexHint ?? 0, t.count);
    return (sim.state.x - t.xs[i]) * t.nx[i] + (sim.state.z - t.zs[i]) * t.nz[i];
};
const gapAlong = (from, to) => {
    let along = to.lastProgress - from.lastProgress;
    if (along < -0.5) along += 1;
    if (along > 0.5) along -= 1;
    return along * from.track.length;
};
const laneLimit = (track, i) => Math.max(0.6, track.halfWidths[i] - 1.2);

function createPassDriver(race, pace) {
    const sim = race.player;
    const track = sim.track;
    const others = race.opponents.map((opp) => opp.sim);
    const brainOptions = { pace, others };
    let target = null;
    let side = 0;
    let ticks = 0;
    let cooldown = 0;
    const stats = { attempts: 0 };

    return {
        stats,
        reset() {
            resetAutopilotDriver(sim);
            target = null;
            cooldown = 0;
        },
        drive(input) {
            driveAutopilot(sim, input, brainOptions);
            if (cooldown > 0) cooldown--;
            if (sim.recovering || sim.offSurface || race.result !== null) {
                target = null;
                return input;
            }
            const hint = wrapIndex(sim.trackIndexHint ?? 0, track.count);
            const ownLateral = lateralOf(sim);
            const ownSpeed = Math.max(0, sim.state.vForward);

            if (target === null && cooldown === 0 && Math.abs(track.raceCurv[hint]) < 0.03) {
                let front = null;
                let frontGap = Infinity;
                for (const other of others) {
                    const gap = gapAlong(sim, other);
                    if (!other.recovering && gap > 0.5 && gap < PASS_RANGE && gap < frontGap && Math.abs(lateralOf(other) - ownLateral) < PASS_LANE) {
                        front = other;
                        frontGap = gap;
                    }
                }
                if (front !== null && (ownSpeed > front.state.vForward - 0.5 || frontGap < 12)) {
                    const frontLateral = lateralOf(front);
                    const limit = laneLimit(track, hint) - 0.3;
                    let best = 0;
                    let bestRoom = -Infinity;
                    for (const s of [-1, 1]) {
                        const lane = frontLateral + s * PASS_OFFSET;
                        if (Math.abs(lane) > limit) continue;
                        let room = limit - Math.abs(lane);
                        for (const other of others) {
                            if (other === front || other.recovering) continue;
                            const gap = gapAlong(sim, other);
                            if (gap > -6 && gap < 25 && Math.abs(lateralOf(other) - lane) < PASS_LANE) room -= 10;
                        }
                        if (room > bestRoom) {
                            bestRoom = room;
                            best = s;
                        }
                    }
                    if (best !== 0 && bestRoom > -5) {
                        target = front;
                        side = best;
                        ticks = 0;
                        stats.attempts++;
                    }
                }
            }

            if (target !== null) {
                const gap = gapAlong(sim, target);
                if (++ticks > PASS_MAX_TICKS || gap < -6 || gap > PASS_RANGE + 10 || target.recovering) {
                    target = null;
                    cooldown = PASS_COOLDOWN_TICKS;
                    return input;
                }
                const look = wrapIndex(hint + Math.round((8 + ownSpeed * 0.45) / track.spacing), track.count);
                const limit = laneLimit(track, look) - 0.3;
                const offset = clamp(lateralOf(target) + side * PASS_OFFSET, -limit, limit);
                const dx = track.xs[look] + track.nx[look] * offset - sim.state.x;
                const dz = track.zs[look] + track.nz[look] * offset - sim.state.z;
                let error = datan2(dx, dz) - sim.state.heading;
                while (error > Math.PI) error -= 2 * Math.PI;
                while (error < -Math.PI) error += 2 * Math.PI;
                input.steer = clamp(error * 2.8 - sim.state.yawRate * 0.12, -1, 1);
            }
            return input;
        },
    };
}

function createDriver(race, seed, pace) {
    if (driver.kind === 'human') {
        return createHumanDriver(race.player, { ...preset, ...handsOf(seed), pace, race });
    }
    if (driver.kind === 'pass') {
        return createPassDriver(race, pace);
    }
    const options = { pace, others: race.opponents.map((opp) => opp.sim) };
    return {
        stats: {},
        reset: () => resetAutopilotDriver(race.player),
        drive: (input) => driveAutopilot(race.player, input, options),
    };
}

// ── One race ─────────────────────────────────────────────────────────────

/**
 * Before a step: the hits race.js will judge in it are this tick's contacts,
 * judged against the culprits' state now (their cooldown, lap and progress
 * move only after judgeContacts). After the step: a hit the old rule blamed
 * (nose into tail at FAULT_IMPULSE, aligned, the culprit racing and out of
 * its cooldown) that got no penalty was waived: by the lap-1 rule when it
 * was under FAULT_IMPULSE_START in the start zone, else by the chain rule.
 */
function snapshotCulprits(race, out) {
    race.entries.forEach((entry, k) => {
        const was = (out[k] ??= {});
        was.entry = entry;
        was.cooldown = entry.faultCooldown;
        was.laps = entry.laps;
        was.progress = entry.lastProgress;
        was.racing = entry.finishTick === null && !(entry === race.playerLaps && race.playerDetached);
    });
    return out;
}
function countWaived(race, before, n) {
    const penalised = new Set(race.events.filter((e) => e.type === 'penalty' && e.reason === 'contact').map((e) => e.entry));
    for (const contact of race.contacts) {
        if (contact.impulse < FAULT_IMPULSE || contact.aFront === contact.bFront) continue;
        const culprit = contact.aFront ? contact.a : contact.b;
        const alignment = (contact.aFront ? 1 : -1) * (contact.nx * dsin(culprit.heading) + contact.nz * dcos(culprit.heading));
        if (alignment < FAULT_ALIGNMENT) continue;
        const entry = race.entryByState.get(culprit);
        const was = before.find((b) => b.entry === entry);
        if (!was || was.cooldown > 0 || !was.racing || penalised.has(entry)) continue;
        const start = contact.impulse < FAULT_IMPULSE_START && (was.laps === 0 || (was.laps === 1 && was.progress < race.startZoneEnd));
        if (start) n.startWaived++;
        else n.chainWaived++;
        // Counted once per culprit and tick.
        penalised.add(entry);
    }
}

const positionOf = (race) => {
    const me = race.playerLaps.laps + race.playerLaps.lastProgress;
    let ahead = 0;
    for (const opp of race.opponents) {
        if (opp.finishTick !== null || opp.laps + opp.lastProgress > me) ahead++;
    }
    return ahead + 1;
};

function runRace(slug, seed, pace) {
    const data = JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8'));
    const race = createRace(createSimFromData(data), RACE_OPPONENTS, { level, laps });
    const human = createDriver(race, seed, pace);
    human.reset();
    const input = { steer: 0, throttle: 0, brake: 0 };
    const length = race.player.track.length;
    const n = {
        overtakes: 0, battleTicks: 0, contacts: 0, mistakes: 0, grants: 0, playerGrants: 0, otTicks: 0,
        faults: 0, lap1Faults: 0, playerFaults: 0, faultsOnPlayer: 0, passes: 0, lost: 0, startWaived: 0, chainWaived: 0,
        playerLap1Faults: 0, botRecoveries: 0, playerRecoveries: 0, botTicks: 0, botKerbTicks: 0, botYellows: 0,
    };
    // Per bot: stuck-recovery and yellow-incident state (flagZones.js's bot rule, at the fixed tick).
    const bots = race.opponents;
    const botWasRecovering = new Uint8Array(bots.length);
    const botOffSeconds = new Float64Array(bots.length);
    const botInIncident = new Uint8Array(bots.length);
    let playerWasRecovering = false;
    const culprits = [];
    let contactCooldown = 0;
    let previousOrder = null;
    let lastPosition = race.playerLaps.gridIndex + 1;
    let ticks = 0;

    for (; ticks < MAX_TICKS && race.classification === null; ticks++) {
        human.drive(input);
        snapshotCulprits(race, culprits);
        stepRace(race, input);
        if (race.contacts.length > 0) countWaived(race, culprits, n);
        for (const event of race.events) {
            if (event.type === 'mistake') n.mistakes++;
            if (event.type === 'overtake') {
                n.grants++;
                if (event.entry === race.playerLaps) n.playerGrants++;
            }
            if (event.type === 'penalty' && event.reason === 'contact') {
                n.faults++;
                if (event.entry.laps <= 1) n.lap1Faults++;
                if (event.entry === race.playerLaps) n.playerFaults++;
                if (event.entry === race.playerLaps && event.entry.laps <= 1) n.playerLap1Faults++;
                if (event.victim === race.playerLaps) n.faultsOnPlayer++;
            }
        }
        for (const entry of race.entries) {
            if (entry.overtakeActive) n.otTicks++;
        }
        if (race.result !== null) {
            continue;
        }

        // While the player races: recoveries, the bots' kerb share and yellow incidents.
        if (race.player.recovering && !playerWasRecovering) n.playerRecoveries++;
        playerWasRecovering = race.player.recovering;
        for (let k = 0; k < bots.length; k++) {
            const sim = bots[k].sim;
            const recovering = sim.recovering === true;
            const racing = bots[k].finishTick === null;
            if (recovering && !botWasRecovering[k] && racing) n.botRecoveries++;
            botWasRecovering[k] = recovering ? 1 : 0;
            botOffSeconds[k] = sim.offSurface === 'gravel' || sim.offSurface === 'grass' ? botOffSeconds[k] + FIXED_DT : 0;
            const incident = recovering || botOffSeconds[k] >= FLAG_TUNING.BOT_OFF_DEBOUNCE_S - 1e-9;
            if (incident && !botInIncident[k] && racing) n.botYellows++;
            botInIncident[k] = incident ? 1 : 0;
            if (!recovering && racing) {
                n.botTicks++;
                if (sim.onKerb) n.botKerbTicks++;
            }
        }

        const playerCovered = race.playerLaps.laps + race.playerLaps.lastProgress;
        let closest = Infinity;
        for (const opp of race.opponents) {
            const gap = Math.abs(opp.laps + opp.lastProgress - playerCovered) * length;
            if (gap < closest) closest = gap;
        }
        if (closest <= 30) n.battleTicks++;

        if (contactCooldown > 0) {
            contactCooldown--;
        } else if (race.contacts.some((contact) => contact.impulse > 1.5)) {
            n.contacts++;
            contactCooldown = 60;
        }

        if (ticks % 120 === 0) {
            // The player's place once a second: a pass is a place won on track.
            const position = positionOf(race);
            if (position < lastPosition) n.passes += lastPosition - position;
            if (position > lastPosition) n.lost += position - lastPosition;
            lastPosition = position;
            // The field's order changes (after the start's first 10 s), as before.
            if (ticks > 120 * 10) {
                const order = [{ key: -1, covered: playerCovered }, ...race.opponents.map((opp, i) => ({ key: i, covered: opp.laps + opp.lastProgress }))]
                    .sort((a, b) => b.covered - a.covered)
                    .map((entry) => entry.key)
                    .join(',');
                if (previousOrder !== null && order !== previousOrder) n.overtakes++;
                previousOrder = order;
            }
        }
    }

    const result = race.result;
    return {
        slug,
        seed,
        brain: pace,
        start: race.playerLaps.gridIndex + 1,
        flag: result ? result.position : null,
        final: result ? result.finalPosition : null,
        flagS: result ? result.raceTicks * FIXED_DT : null,
        trackLimits: result ? result.trackLimits : null,
        contactFaults: result ? result.contactFaults : null,
        battle: n.battleTicks / Math.max(1, ticks),
        ...n,
    };
}

// ── The run ──────────────────────────────────────────────────────────────

// A human's hands over the seeds, an analog driver's one seed over the brains.
const runs = driver.kind === 'human'
    ? Array.from({ length: seeds }, (_, k) => ({ seed: k + 1, pace: brain }))
    : brains.map((pace, k) => ({ seed: k + 1, pace }));
const rows = [];
const t0 = Date.now();
for (const slug of slugs) {
    for (const { seed, pace } of runs) {
        rows.push(runRace(slug, seed, pace));
    }
}
const seconds = (Date.now() - t0) / 1000;

if (flags.rows !== 'none') {
    console.table(rows.map((r) => ({
        track: r.slug,
        ...(brains.length > 1 ? { brain: r.brain } : { seed: r.seed }),
        pos: r.final === null ? 'DNF' : `${r.start}→${r.flag}→${r.final}`,
        min: r.flagS === null ? '-' : (r.flagS / 60).toFixed(2),
        pen: r.final === null ? '-' : `${r.trackLimits}/${r.contactFaults}`,
        passes: r.passes,
        lost: r.lost,
        order: r.overtakes,
        battle: `${Math.round(r.battle * 100)}%`,
        contacts: r.contacts,
        faults: `${r.faults}/${r.lap1Faults}/${r.playerFaults}/${r.faultsOnPlayer}`,
        waived: `${r.startWaived}/${r.chainWaived}`,
        ot: `${r.grants}/${r.playerGrants}`,
        mistakes: r.mistakes,
    })));
}

const median = (xs) => {
    if (xs.length === 0) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const round = (x, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
const sum = (key) => rows.reduce((total, r) => total + r[key], 0);
const finished = rows.filter((r) => r.final !== null);
const finals = [0, 0, 0, 0, 0, 0];
for (const r of finished) finals[r.final - 1]++;
const minutes = finished.map((r) => r.flagS / 60);
const perRace = (key) => round(sum(key) / Math.max(1, rows.length));

const summary = {
    races: rows.length,
    dnf: rows.length - finished.length,
    medianFinal: median(finished.map((r) => r.final)),
    finals,
    medianMin: round(median(minutes)),
    minMin: round(minutes.length ? Math.min(...minutes) : null),
    maxMin: round(minutes.length ? Math.max(...minutes) : null),
    faults: sum('faults'),
    lap1Faults: sum('lap1Faults'),
    playerFaults: sum('playerFaults'),
    faultsOnPlayer: sum('faultsOnPlayer'),
    startWaived: sum('startWaived'),
    chainWaived: sum('chainWaived'),
    passesPerRace: perRace('passes'),
    lostPerRace: perRace('lost'),
    orderChangesPerRace: perRace('overtakes'),
    grantsPerRace: perRace('grants'),
    playerGrantsPerRace: perRace('playerGrants'),
    contactsPerRace: perRace('contacts'),
    trackLimitsOnPlayer: finished.reduce((total, r) => total + r.trackLimits, 0),
    battle: round(rows.reduce((total, r) => total + r.battle, 0) / Math.max(1, rows.length)),
    playerLap1Faults: sum('playerLap1Faults'),
    playerRecoveries: sum('playerRecoveries'),
    botRecoveries: sum('botRecoveries'),
    botKerbPct: round((100 * sum('botKerbTicks')) / Math.max(1, sum('botTicks')), 3),
    botYellowsPerRace: perRace('botYellows'),
    seconds: round(seconds, 1),
};
if (brains.length > 1) {
    summary.medianS = round(median(finished.map((r) => r.flagS)), 1);
    summary.perBrain = brains.map((pace) => {
        const own = finished.filter((r) => r.brain === pace);
        const places = [0, 0, 0, 0, 0, 0];
        for (const r of own) places[r.final - 1]++;
        return { brain: pace, dnf: rows.filter((r) => r.brain === pace).length - own.length, medianFinal: median(own.map((r) => r.final)), medianS: round(median(own.map((r) => r.flagS)), 1), finals: places.join('/') };
    });
}
console.log(
    `race-bench ${level} · ${laps} lap${laps > 1 ? 's' : ''} · ${driverName} ${brains.join('/')} · ${slugs.length} tracks × ${brains.length > 1 ? `${brains.length} brains` : `${seeds} seed${seeds > 1 ? 's' : ''}`}` +
    ` (shard ${shard}/${shards}): median P${summary.medianFinal}, finals ${finals.join('/')}, DNF ${summary.dnf}, lights to flag ${summary.minMin}–${summary.maxMin} min` +
    ` (median ${summary.medianMin}), lap-1 faults ${summary.lap1Faults}, passes/race ${summary.passesPerRace}` +
    `, recoveries ${summary.playerRecoveries} player / ${summary.botRecoveries} bots, bot kerb ${summary.botKerbPct} %, bot yellows/race ${summary.botYellowsPerRace}, ${summary.seconds} s`
);

const bench = {
    bench: 'race-bench',
    v: 1,
    level,
    laps,
    driver: driverName,
    brain,
    ...(brains.length > 1 ? { brains } : {}),
    hands: driver.kind === 'human' ? { reaction: REACTION_S, hold: HOLD_S } : null,
    ...(flags.assist !== undefined ? { assist: flags.assist } : {}),
    seeds,
    shard: `${shard}-of-${shards}`,
    summary,
    // track index (index.json order):seed:final (0 = DNF):lights to flag s:lap-1 faults:player faults:passes:lost
    races: rows
        .map((r) => [index.indexOf(r.slug), r.seed, r.final ?? 0, r.flagS === null ? 0 : round(r.flagS, 1), r.lap1Faults, r.playerFaults, r.passes, r.lost].join(':'))
        .join(','),
};
let line = `BENCH ${JSON.stringify(bench)}`;
if (line.length > BENCH_LIMIT) {
    bench.races = null;
    bench.truncated = true;
    line = `BENCH ${JSON.stringify(bench)}`;
}
console.log(line);
