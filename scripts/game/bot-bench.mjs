/**
 * Стенд за ботовете: колко бързо и колко чисто кара автопилотът соло
 * обиколка на всяка писта. Мерилото при настройката на скоростния профил —
 * бърз бот, който излиза или удря стени, е по-лош от бавен.
 *
 *   node scripts/game/bot-bench.mjs [--pace=<p>] [--level=novak|pilot|champion]
 *        [--shard=<i>-of-<n>] [--tracks=<slug>.<slug>…] [--rows=none]
 *
 * Flags only (values [A-Za-z0-9._-]); the tracks come from the repo the script
 * lives in, whatever the cwd. --pace (default 1) drives one pace; --level
 * drives the two ends of that level's bot pace band (race.js RACE_LEVELS)
 * instead, the slowest and the fastest bot a race of that level can draw.
 *
 * Колони: чиста обиколка (първата летяща), валидна ли е, излизания, удари в
 * стена, максимална и средна скорост. The last line is `BENCH {json}` (≤ 3.5
 * KB): per pace the lap count, valid laps, DNFs and the lap times in
 * index.json order (seconds, 0 = DNF).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot } from '../../resources/js/game/autopilot.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { RACE_LEVELS } from '../../resources/js/game/race.js';
import { createSimFromData } from '../../resources/js/game/sim.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BENCH_LIMIT = 3500;

const usage = (message) => {
    console.error(`bot-bench: ${message}\n  node scripts/game/bot-bench.mjs [--pace=<p>] [--level=novak|pilot|champion] [--shard=<i>-of-<n>] [--tracks=<slug>.<slug>] [--rows=none]`);
    process.exit(2);
};

const flags = {};
for (const arg of process.argv.slice(2)) {
    const match = /^--([a-z]+)=([A-Za-z0-9._-]+)$/.exec(arg);
    if (!match || !['pace', 'level', 'shard', 'tracks', 'rows'].includes(match[1])) {
        usage(`not a known --flag=value argument: ${arg}`);
    }
    flags[match[1]] = match[2];
}
if (flags.level !== undefined && !Object.keys(RACE_LEVELS).includes(flags.level)) usage(`--level=${flags.level}`);
if (flags.level !== undefined && flags.pace !== undefined) usage('--pace or --level, not both');
const paces = flags.level ? [RACE_LEVELS[flags.level].paceMin, RACE_LEVELS[flags.level].paceMax] : [Number(flags.pace ?? 1)];
if (!paces.every((pace) => pace > 0 && pace < 2)) usage(`--pace=${flags.pace}`);
const shardMatch = /^(\d+)-of-(\d+)$/.exec(flags.shard ?? '1-of-1');
if (!shardMatch || Number(shardMatch[1]) < 1 || Number(shardMatch[1]) > Number(shardMatch[2])) usage(`--shard=${flags.shard}`);
const [shard, shards] = [Number(shardMatch[1]), Number(shardMatch[2])];

const index = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((track) => track.slug);
const requested = flags.tracks ? flags.tracks.split('.') : index;
for (const slug of requested) {
    if (!index.includes(slug)) usage(`unknown track ${slug}`);
}
const slugs = requested.filter((_, k) => k % shards === shard - 1);

function soloLap(slug, pace) {
    const sim = createSimFromData(JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8')));
    sim.recordEnabled = false;
    const input = { steer: 0, throttle: 0, brake: 0 };

    let finished = null;
    let wallHits = 0;
    let lastWallTick = -10;
    let maxSpeed = 0;
    let flyingTicks = 0;
    let flyingDistance = 0;
    let excursionsAtArm = null;

    for (let tick = 0; tick < 8 * 60 * 120 && finished === null; tick++) {
        driveAutopilot(sim, input, { pace });
        const event = sim.tick(input);

        if (sim.phase === 'flying') {
            excursionsAtArm ??= sim.excursions;
            flyingTicks++;
            flyingDistance += Math.max(0, sim.state.vForward) * FIXED_DT;
            maxSpeed = Math.max(maxSpeed, sim.state.vForward);

            const hit = sim.state.out.wallHit;
            if (hit !== null && hit.tick !== lastWallTick && hit.tick > lastWallTick + 4) {
                wallHits++;
                lastWallTick = hit.tick;
            }
        }

        if (event?.type === 'finished') {
            finished = event;
        }
    }

    return {
        slug,
        pace,
        lapS: finished ? finished.lapMs / 1000 : null,
        valid: finished ? finished.valid : null,
        excursions: excursionsAtArm === null ? null : sim.excursions - excursionsAtArm,
        walls: wallHits,
        maxKmh: Math.round(maxSpeed * 3.6),
        avgKmh: flyingTicks > 0 ? Math.round((flyingDistance / (flyingTicks * FIXED_DT)) * 3.6) : 0,
    };
}

const rows = [];
for (const slug of slugs) {
    for (const pace of paces) {
        rows.push(soloLap(slug, pace));
    }
}

if (flags.rows !== 'none') {
    console.table(rows.map((r) => ({
        slug: r.slug,
        pace: r.pace,
        lap: r.lapS === null ? 'DNF' : r.lapS.toFixed(3),
        valid: r.valid === null ? '-' : r.valid ? 'да' : 'НЕ',
        excursions: r.excursions ?? '-',
        walls: r.walls,
        maxKmh: r.maxKmh,
        avgKmh: r.avgKmh,
    })));
}

const bench = {
    bench: 'bot-bench',
    v: 1,
    level: flags.level ?? null,
    shard: `${shard}-of-${shards}`,
    tracks: slugs.map((slug) => index.indexOf(slug)).join('.'),
    paces: paces.map((pace) => {
        const mine = rows.filter((r) => r.pace === pace);
        return {
            pace,
            laps: mine.length,
            valid: mine.filter((r) => r.valid === true).length,
            dnf: mine.filter((r) => r.lapS === null).length,
            walls: mine.reduce((total, r) => total + r.walls, 0),
            lapS: mine.map((r) => (r.lapS === null ? 0 : Math.round(r.lapS * 1000) / 1000)).join(','),
        };
    }),
};
let line = `BENCH ${JSON.stringify(bench)}`;
if (line.length > BENCH_LIMIT) {
    for (const entry of bench.paces) entry.lapS = null;
    bench.truncated = true;
    line = `BENCH ${JSON.stringify(bench)}`;
}
console.log(line);
