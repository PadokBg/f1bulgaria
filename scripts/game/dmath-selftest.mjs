/**
 * Self-test of the deterministic path's trigonometry (resources/js/game/
 * dmath.js) and of cross-engine replays.
 *
 *   node scripts/game/dmath-selftest.mjs [--gpu | --no-gpu]
 *
 * The browser part is opt-in: only --gpu starts headless Chromium (and fails
 * when none is found). A bare run and --no-gpu run the Node checks only and
 * never start a browser (step 7 W3b, LD-A11: nothing on the laptop starts a
 * browser by accident; the lab suite passes --gpu).
 *
 * Why it exists: the server replays every lap and race in Node and accepts
 * it only when the replay is bit-exact with the browser. Math.sin/cos/tan/
 * atan2/hypot/pow differ between Chrome, Firefox and Node versions (QA
 * 01.10.2026: Chrome 154 vs Node 25 on ~18 % of atan2 inputs), and one ulp
 * in a race turns into a different race: 13 of 24 honest races from Chrome
 * were rejected before dmath.js.
 *
 * Node checks (always):
 *   - dsin/dcos/datan2 within 2 ulp of this engine's Math (3 for dtan; on
 *     Node 25 they measure ≤ 1 and ≤ 2: the slack is for another engine's
 *     own error), signed zeros and quadrant boundaries right;
 *   - a digest of dmath over fixed inputs equals DIGEST: the outputs never
 *     change silently (a change needs a SIM_VERSION/RACE_VERSION bump);
 *   - the sources of the deterministic path (everything sim.js and race.js
 *     import) call no engine transcendental (Math.sin/cos/tan/atan2/hypot/
 *     pow/exp/log…), no `**`, no Math.random/Date/performance, and import
 *     nothing outside that list.
 * Browser checks (headless Chromium; only with --gpu):
 *   - the same digest in Chromium;
 *   - races driven live in Chromium (tracks that diverged before dmath, plus
 *     a Новак · Спринт and a Шампион · Пълно whose trace headers carry the
 *     level and the laps) and a wall-heavy solo lap replay in Node to the
 *     identical result and the identical ghost frames; each race's header
 *     decodes in Node to the level and laps it was driven with.
 * Exits 1 when a check fails.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { datan, datan2, dcos, dsin, dtan } from '../../resources/js/game/dmath.js';
import { RACE_TOTAL_LAPS, decodeRaceTrace, replayRace } from '../../resources/js/game/race.js';
import { createSimFromData, decodeTrace, encodeFrames, replaySoloTrace } from '../../resources/js/game/sim.js';
import { ROOT, runGpuHarness } from './lib/gpu-harness.mjs';

/** FNV-1a over the IEEE bits of every dmath output in digestInputs(). */
const DIGEST = 'a3694b38';

/**
 * The races driven live in the browser and replayed in Node. The first three
 * are the tracks whose honest Chrome 154 race diverged in Node before dmath
 * (the default format, Шампион · Пълно). The last two (step 7 W3b, W3.4)
 * name their format, so the trace header's level and laps cross engines:
 * a one-lap Новак race from P2 on Red Bull Ring and a full Шампион race from
 * P6 on Monaco.
 */
const RACES = Object.freeze([
    { slug: 'silverstone' },
    { slug: 'imola' },
    { slug: 'baku' },
    { slug: 'red_bull_ring', level: 'novak', laps: 1 },
    { slug: 'monaco', level: 'champion', laps: 3 },
]);
const RACE_TRACKS = [...new Set(RACES.map((race) => race.slug))];

/** The solo lap QA saw rejected: wall-heavy wobble on a street circuit. */
const SOLO_TRACK = 'jeddah';

/** Modules the deterministic path may import, relative to resources/js/game. */
const DETERMINISTIC_MODULES = [
    'autopilot.js',
    'circuits.js',
    'collisions.js',
    'dmath.js',
    'physics.js',
    'race.js',
    'random.js',
    'sim.js',
    'track.js',
];

const GAME_DIR = join(ROOT, 'resources', 'js', 'game');

let checks = 0;
const failures = [];
const check = (name, fn) => {
    try {
        fn();
        checks++;
        console.log(`✓ ${name}`);
    } catch (error) {
        failures.push(name);
        console.error(`✗ ${name}\n  ${error.message}`);
    }
};

// ── Shared with the browser module (serialised with Function#toString) ──

/**
 * The digest: every function over fixed pseudo-random inputs (integer PRNG,
 * the same in every engine), FNV-1a over the two 32-bit halves of each
 * result. Self-contained so it can run as source in the browser.
 *
 * @param {{dsin: Function, dcos: Function, dtan: Function, datan2: Function}} m
 * @returns {string}
 */
function dmathDigest(m) {
    let seed = 0x9e3779b9 >>> 0;
    const next = () => {
        seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        return seed / 4294967296;
    };
    const view = new DataView(new ArrayBuffer(8));
    let hash = 0x811c9dc5;
    const mix = (value) => {
        view.setFloat64(0, value);
        for (let b = 0; b < 8; b++) {
            hash = Math.imul(hash ^ view.getUint8(b), 0x01000193) >>> 0;
        }
    };
    for (let i = 0; i < 20000; i++) {
        const a = (next() * 2 - 1) * 60;
        mix(m.dsin(a));
        mix(m.dcos(a));
        mix(m.dtan((next() * 2 - 1) * 1.4));
        mix(m.datan2(next() * 200 - 100, next() * 200 - 100));
        const angle = (next() * 2 - 1) * 3.2;
        // Unit tangents as track.js stores them (Float32), the grid/spawn case.
        mix(m.datan2(Math.fround(m.dsin(angle)), Math.fround(m.dcos(angle))));
    }

    return hash.toString(16).padStart(8, '0');
}

// ── Node: accuracy ──────────────────────────────────────────────────────

const bits = new DataView(new ArrayBuffer(8));
const ordered = (value) => {
    bits.setFloat64(0, value);
    const raw = bits.getBigInt64(0);
    return raw < 0n ? -(raw & 0x7fffffffffffffffn) : raw;
};
const ulps = (a, b) => {
    const d = ordered(a) - ordered(b);
    return Number(d < 0n ? -d : d);
};

check('dsin, dcos and datan2 are within 2 ulp of Math, dtan within 3', () => {
    let seed = 12345;
    const next = () => {
        seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        return seed / 4294967296;
    };
    const worst = { sin: 0, cos: 0, tan: 0, atan: 0, atan2: 0 };
    for (let i = 0; i < 200000; i++) {
        const x = (next() * 2 - 1) * 60;
        worst.sin = Math.max(worst.sin, ulps(dsin(x), Math.sin(x)));
        worst.cos = Math.max(worst.cos, ulps(dcos(x), Math.cos(x)));
        const small = (next() * 2 - 1) * 1.4;
        worst.tan = Math.max(worst.tan, ulps(dtan(small), Math.tan(small)));
        const t = Math.tan((next() * 2 - 1) * 1.5707);
        worst.atan = Math.max(worst.atan, ulps(datan(t), Math.atan(t)));
        const y = next() * 200 - 100;
        const z = next() * 200 - 100;
        worst.atan2 = Math.max(worst.atan2, ulps(datan2(y, z), Math.atan2(y, z)));
    }
    assert.ok(worst.sin <= 2 && worst.cos <= 2 && worst.atan <= 2 && worst.atan2 <= 2 && worst.tan <= 3, JSON.stringify(worst));
    console.log(`  worst ulps vs this engine's Math: ${JSON.stringify(worst)}`);
});

check('signed zeros, axes and quadrant boundaries', () => {
    const cases = [
        [0, 1], [-0, 1], [0, -1], [-0, -1], [1, 0], [-1, 0], [1, -0], [-1, -0],
        [0, 0], [-0, 0], [0, -0], [-0, -0], [1, 1], [1, -1], [-1, 1], [-1, -1],
        [1e-300, -1], [-1e-300, -1], [1, 1e-300], [3, 4], [-4, 3],
    ];
    for (const [y, x] of cases) {
        assert.ok(Object.is(datan2(y, x), Math.atan2(y, x)), `atan2(${y}, ${x}) = ${datan2(y, x)}, Math ${Math.atan2(y, x)}`);
    }
    assert.ok(Object.is(dsin(-0), -0) && Object.is(dtan(-0), -0) && dcos(0) === 1);
    for (const k of [-7, -3, -2, -1, 1, 2, 3, 7, 101]) {
        const x = (k * Math.PI) / 2;
        assert.ok(Math.abs(dsin(x) - Math.sin(x)) < 1e-15 && Math.abs(dcos(x) - Math.cos(x)) < 1e-15, `k ${k}`);
    }
    assert.ok(Number.isNaN(datan2(Number.NaN, 1)) && Number.isNaN(datan(Number.NaN)));
});

check(`the digest is pinned (${DIGEST})`, () => {
    assert.equal(dmathDigest({ dsin, dcos, dtan, datan2 }), DIGEST, 'dmath output changed: bump SIM_VERSION and RACE_VERSION, then re-pin');
});

// ── Node: the deterministic path's sources ──────────────────────────────

const stripComments = (source) =>
    source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

const importsOf = (source) => [...source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)].map((m) => m[1]);

check('the deterministic path imports only the guarded modules', () => {
    const seen = new Set();
    const queue = ['sim.js', 'race.js'];
    while (queue.length > 0) {
        const file = queue.shift();
        if (seen.has(file)) {
            continue;
        }
        seen.add(file);
        const source = readFileSync(join(GAME_DIR, file), 'utf8');
        for (const specifier of importsOf(source)) {
            assert.ok(specifier.startsWith('./'), `${file} imports ${specifier}`);
            const target = resolve(dirname(join(GAME_DIR, file)), specifier).slice(GAME_DIR.length + 1).replaceAll('\\', '/');
            queue.push(target);
        }
    }
    assert.deepEqual([...seen].sort(), [...DETERMINISTIC_MODULES].sort());
});

check('no engine transcendental, `**`, Math.random, Date or performance in the deterministic path', () => {
    const forbidden = [
        /\bMath\.(?:sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|hypot|cbrt|random)\b/,
        /\*\*/,
        /\bDate\b/,
        /\bperformance\./,
    ];
    const offences = [];
    for (const file of DETERMINISTIC_MODULES) {
        const lines = stripComments(readFileSync(join(GAME_DIR, file), 'utf8')).split('\n');
        lines.forEach((line, index) => {
            for (const pattern of forbidden) {
                if (pattern.test(line)) {
                    offences.push(`${file}:${index + 1}: ${line.trim()}`);
                }
            }
        });
    }
    assert.deepEqual(offences, []);
});

// ── Browser: the same digest, and live runs replayed in Node ────────────

const trackSource = (slug) => `export default ${readFileSync(join(ROOT, 'public', 'game-tracks', `${slug}.json`), 'utf8')};`;
const memory = new Map();
for (const slug of [...RACE_TRACKS, SOLO_TRACK]) {
    memory.set(`/tracks/${slug}.js`, ['text/javascript', trackSource(slug)]);
}

const browserModule = `
import { record, finish, fail, attach } from '/padok-harness.js';
import * as dmath from '/game/dmath.js';
import { RACE_OPPONENTS, createRace, stepRace, encodeRaceTrace, decodeRaceTrace, replayRace } from '/game/race.js';
import { createSimFromData, soloSpawnIndex, encodeTrace, encodeFrames } from '/game/sim.js';
import { driveAutopilot, resetAutopilotDriver } from '/game/autopilot.js';
${[...RACE_TRACKS, SOLO_TRACK].map((slug) => `import track_${slug} from '/tracks/${slug}.js';`).join('\n')}
const tracks = { ${[...RACE_TRACKS, SOLO_TRACK].map((slug) => `${slug}: track_${slug}`).join(', ')} };
${dmathDigest.toString()}
const out = { ua: navigator.userAgent, digest: null, races: [], solo: null };
try {
    out.digest = dmathDigest(dmath);
    for (const { slug, level, laps } of ${JSON.stringify(RACES)}) {
        // The default format when the list names none (createRace's own defaults).
        const format = level === undefined ? {} : { level, laps };
        const race = createRace(createSimFromData(tracks[slug]), RACE_OPPONENTS, format);
        const options = { pace: 0.95, others: race.opponents.map((o) => o.sim) };
        const input = { steer: 0, throttle: 0, brake: 0 };
        for (let t = 0; t < 20 * 60 * 120 && race.result === null; t++) {
            driveAutopilot(race.player, input, options);
            stepRace(race, input);
        }
        const idle = { steer: 0, throttle: 0, brake: 0 };
        while (race.result !== null && race.classification === null) {
            stepRace(race, idle);
        }
        const trace = encodeRaceTrace(race);
        // The ghost frames as the server stores them: a replay with frames.
        const player = createSimFromData(tracks[slug]);
        player.recordEnabled = false;
        const again = trace ? replayRace(player, decodeRaceTrace(trace), { frames: true }) : null;
        const r = race.result;
        out.races.push({
            slug,
            level: race.level,
            laps: race.totalLaps,
            trace,
            result: r && { raceMs: r.raceMs, penalties: r.penalties, totalMs: r.totalMs, position: r.finalPosition, raceTicks: r.raceTicks },
            frames: again && again.frames ? encodeFrames(again.frames) : null,
        });
    }
    const sim = createSimFromData(tracks['${SOLO_TRACK}']);
    sim.reset(false, soloSpawnIndex(sim.track));
    resetAutopilotDriver(sim);
    const input = { steer: 0, throttle: 0, brake: 0 };
    let finished = null;
    for (let tick = 0; tick < 10 * 60 * 120 && !finished; tick++) {
        driveAutopilot(sim, input, { pace: 1.05 });
        // The input, not the sim: a recorded wobble, the same in every engine.
        input.steer = Math.max(-1, Math.min(1, input.steer + (((tick * 37) % 211) / 105.5 - 1) * 0.7));
        const event = sim.tick(input);
        if (event && event.type === 'finished') {
            finished = event;
        }
    }
    out.solo = finished && {
        trace: encodeTrace(finished.trace), lapMs: finished.lapMs, lapTicks: finished.lapTicks,
        sectorsMs: finished.sectorsMs, valid: finished.valid, frames: finished.frames ? encodeFrames(finished.frames) : null,
    };
    record('the browser runs finished', out.races.every((r) => r.trace) && out.solo !== null, out.ua);
} catch (error) {
    fail(error);
}
attach('runs', new TextEncoder().encode(JSON.stringify(out)));
finish();
`;

// Opt-in: without --gpu the harness is never called, so no browser starts
// (with both flags the harness's own --no-gpu skip wins).
const gpuRequested = process.argv.slice(2).includes('--gpu');
const browser = gpuRequested
    ? await runGpuHarness({ name: 'dmath cross-engine', module: browserModule, memory, minChecks: 1, timeoutMs: 600_000 })
    : { passed: 0, skipped: true, attachments: {} };
if (!gpuRequested) {
    console.log('dmath cross-engine: GPU checks skipped (opt-in: run with --gpu).');
}

if (!browser.skipped) {
    const runs = JSON.parse(browser.attachments.runs.toString('utf8'));
    const load = (slug) => JSON.parse(readFileSync(join(ROOT, 'public', 'game-tracks', `${slug}.json`), 'utf8'));
    console.log(`  browser: ${runs.ua}`);

    check(`Chromium computes the same dmath digest as Node (${runs.digest})`, () => {
        assert.equal(runs.digest, DIGEST);
    });

    for (const [k, run] of runs.races.entries()) {
        const expected = RACES[k] ?? {};
        // A race that names no format is createRace's default, Шампион · Пълно.
        const level = expected.level ?? 'champion';
        const laps = expected.laps ?? RACE_TOTAL_LAPS;
        check(`${run.slug} (${level} · ${laps}): a race driven in Chromium replays bit-exactly in Node (${run.result?.totalMs} ms, P${run.result?.position})`, () => {
            assert.equal(runs.races.length, RACES.length, 'the browser drove another list of races');
            assert.equal(run.slug, expected.slug, 'the browser drove the races in another order');
            assert.ok(run.trace && run.result, 'no live race');
            // The header Chromium wrote decodes in Node to the format the race was driven with.
            const decoded = decodeRaceTrace(run.trace);
            assert.ok(decoded, 'the trace does not decode in Node');
            assert.deepEqual(
                { level: decoded.level, laps: decoded.laps },
                { level, laps },
                'the header does not carry the format the race was driven with'
            );
            assert.deepEqual({ level: run.level, laps: run.laps }, { level: decoded.level, laps: decoded.laps }, 'the browser race and its header disagree');
            const player = createSimFromData(load(run.slug));
            player.recordEnabled = false;
            const replay = replayRace(player, decoded, { frames: true });
            assert.ok(replay.result, 'the replay did not finish (incomplete)');
            const r = replay.result;
            assert.deepEqual(
                { raceMs: r.raceMs, penalties: r.penalties, totalMs: r.totalMs, position: r.finalPosition, raceTicks: r.raceTicks },
                run.result
            );
            assert.equal(replay.frames ? encodeFrames(replay.frames) : null, run.frames, 'ghost frames differ');
        });
    }

    check(`${SOLO_TRACK}: a wall-heavy solo lap driven in Chromium replays bit-exactly in Node`, () => {
        const solo = runs.solo;
        assert.ok(solo?.trace, 'no live lap');
        const replay = replaySoloTrace(createSimFromData(load(SOLO_TRACK)), decodeTrace(solo.trace));
        assert.ok(replay, 'the replay did not finish (incomplete)');
        assert.deepEqual(
            { lapMs: replay.lapMs, lapTicks: replay.lapTicks, sectorsMs: replay.sectorsMs, valid: replay.valid },
            { lapMs: solo.lapMs, lapTicks: solo.lapTicks, sectorsMs: solo.sectorsMs, valid: solo.valid }
        );
        assert.equal(replay.frames ? encodeFrames(replay.frames) : null, solo.frames, 'ghost frames differ');
    });
}

if (failures.length > 0) {
    console.error(`СЕЛФТЕСТ: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`СЕЛФТЕСТ ОК: dmath, ${checks} checks${browser.skipped ? ' (browser part skipped)' : ''}.`);
