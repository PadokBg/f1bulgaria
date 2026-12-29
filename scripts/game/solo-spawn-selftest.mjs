/**
 * Self-test of the solo spawn (sim.js soloSpawnIndex and
 * reset(keepRecords, spawnIndex)): a solo run starts at rest on the final
 * straight, so the first minute is a short run to the line, not a full lap.
 *
 *   node scripts/game/solo-spawn-selftest.mjs
 *
 * Over all 24 tracks:
 *   - the spawn sits at progress in (0.9, 1), 150–320 m before the line and,
 *     where the track allows, at least 40 m past the last corner's exit;
 *   - never inside a tunnel (circuits.js);
 *   - after reset(false, i) the car, trackIndexHint, lastProgress, safeState
 *     and the surface (height, gradient, bank) all belong to point i;
 *   - from standstill the autopilot reaches the line in under 12 s and
 *     finishes a valid lap;
 *   - its trace runs from the spawn (start = {spawn}, run-up included) and
 *     replays identically in-process (replaySoloTrace, the server's path)
 *     and through a child validate-lap.mjs;
 *   - the validator refuses a rolling start (a client that skipped the
 *     spawn for a full out-lap: faster at the line) and a forged spawn;
 *   - a flying start built from the spawn itself (SOLO_RUNUP) is invalid
 *     ('runup') live and on the server, although faster: a U-turn at the
 *     spawn, a U-turn after crossing the line and coming back across it,
 *     and a walk backwards through repeated stuck recoveries; one honest
 *     stuck recovery on the way to the line keeps the lap valid.
 * Prints the spawn table. Exits 1 when a check fails.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { datan2 } from '../../resources/js/game/dmath.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    SOLO_RUNUP,
    SOLO_SPAWN,
    createSimFromData,
    curvatureRanges,
    decodeTrace,
    encodeFrames,
    encodeTrace,
    replaySoloTrace,
    soloSpawnIndex,
    steerClassOf,
} from '../../resources/js/game/sim.js';
import { createRecoveryWalkDriver, createUturnRunupDriver, driveToFinish } from './lib/runup-drivers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VALIDATOR = join(ROOT, 'scripts/game/validate-lap.mjs');
const TRACKS = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
const SCRATCH = mkdtempSync(join(tmpdir(), 'padok-spawn-'));

/** The first minute: from the spawn to the line, at most this long. */
const MAX_SECONDS_TO_LINE = 12;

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

const loadTrack = (slug) => {
    const file = join(ROOT, `public/game-tracks/${slug}.json`);
    return { file, data: JSON.parse(readFileSync(file, 'utf8')) };
};

check('the constants of the plan', () => {
    assert.deepEqual({ ...SOLO_SPAWN }, { targetMetres: 320, afterExitMetres: 40, minBeforeLineMetres: 150, exitCurvature: 0.008 });
    assert.ok(Object.isFrozen(SOLO_SPAWN));
    // Part of the rule: a change needs a SIM_VERSION bump.
    assert.deepEqual({ ...SOLO_RUNUP }, { backMetres: 15, behindMetres: 10 });
    assert.ok(Object.isFrozen(SOLO_RUNUP));
});

check('reset() without a spawn still starts on the line; a bad spawn index throws', () => {
    const { data } = loadTrack('monza');
    const sim = createSimFromData(data);
    sim.reset(false, soloSpawnIndex(sim.track));
    sim.reset(false);
    assert.equal(sim.state.x, sim.track.xs[0]);
    assert.equal(sim.state.z, sim.track.zs[0]);
    assert.equal(sim.lastProgress, 0);
    assert.equal(sim.trackIndexHint, null);
    assert.equal(sim.safeState.index, 0);
    for (const bad of [-1, sim.track.count, 1.5, Number.NaN]) {
        assert.throws(() => sim.reset(false, bad), RangeError, `spawn ${bad}`);
    }
});

check('reset(keepRecords, spawn) keeps or clears the records like reset(keepRecords)', () => {
    const { data } = loadTrack('red_bull_ring');
    const sim = createSimFromData(data);
    const spawnIndex = soloSpawnIndex(sim.track);
    sim.bestLapTicks = 10000;
    sim.reset(true, spawnIndex);
    assert.equal(sim.bestLapTicks, 10000);
    sim.reset(false, spawnIndex);
    assert.equal(sim.bestLapTicks, null);
});

const rows = [];
const jobs = [];

for (const slug of TRACKS) {
    check(`${slug}: spawn on the final straight, a valid lap within the first minute`, () => {
        const { file, data } = loadTrack(slug);
        const sim = createSimFromData(data);
        const t = sim.track;
        const n = t.count;
        const metres = (m) => Math.round(m / t.spacing);
        const i = soloSpawnIndex(t);

        assert.ok(Number.isInteger(i) && i > 0 && i < n, `index ${i}`);
        const progress = i / n;
        assert.ok(progress > 0.9 && progress < 1, `progress ${progress.toFixed(3)}`);
        const beforeLine = (n - i) * t.spacing;
        assert.ok(beforeLine >= SOLO_SPAWN.minBeforeLineMetres && beforeLine <= SOLO_SPAWN.targetMetres, `${beforeLine} m before the line`);

        // Independently: the last corner that ends before the line.
        let lastExit = -1;
        for (const corner of curvatureRanges(t, SOLO_SPAWN.exitCurvature, metres(10))) {
            if (corner.to < n - 1) {
                lastExit = Math.max(lastExit, corner.to);
            }
        }
        const room = (n - lastExit) * t.spacing;
        if (lastExit >= 0 && room - SOLO_SPAWN.afterExitMetres >= SOLO_SPAWN.minBeforeLineMetres) {
            assert.ok(i >= lastExit + metres(SOLO_SPAWN.afterExitMetres), `spawn ${i} inside the last corner (exit ${lastExit})`);
        }
        const rule = beforeLine === SOLO_SPAWN.targetMetres ? 'target' : i === n - metres(SOLO_SPAWN.minBeforeLineMetres) ? 'min run-up' : 'after the exit';

        const tunnel = circuitFor(slug).tunnel;
        if (tunnel) {
            const at = i * t.spacing;
            assert.ok(at < tunnel.from || at > tunnel.to, `spawn at ${at} m is in the tunnel ${tunnel.from}–${tunnel.to}`);
        }

        sim.reset(false, i);
        assert.equal(sim.state.x, t.xs[i]);
        assert.equal(sim.state.z, t.zs[i]);
        assert.equal(sim.state.heading, datan2(t.tx[i], t.tz[i]));
        assert.equal(sim.state.vForward, 0);
        assert.equal(sim.state.vLateral, 0);
        assert.equal(sim.trackIndexHint, i);
        assert.equal(sim.lastProgress, i / n);
        assert.deepEqual({ ...sim.safeState }, { index: i, x: t.xs[i], z: t.zs[i], heading: datan2(t.tx[i], t.tz[i]), speed: 0 });
        assert.equal(sim.surface.height, t.ys[i]);
        assert.equal(sim.surface.gradient, t.gradient[i]);
        assert.equal(sim.surface.bank, t.bankSlope[i]);
        assert.equal(sim.snapRender, true);
        assert.equal(sim.phase, 'formation');
        assert.equal(sim.lapValid, true);

        resetAutopilotDriver(sim);
        const input = { steer: 0, throttle: 0, brake: 0 };
        let lineTick = null;
        let lineSpeed = 0;
        let finished = null;
        let driven = 0;
        for (let tick = 0; tick < 600 * 120 && !finished; tick++) {
            driveAutopilot(sim, input, { pace: 1 });
            const event = sim.tick(input);
            driven = tick + 1;
            if (lineTick === null && sim.phase === 'flying') {
                lineTick = tick + 1;
                lineSpeed = sim.state.vForward;
            }
            if (event?.type === 'finished') {
                finished = event;
            }
        }
        assert.ok(lineTick !== null, 'never reached the line');
        const toLine = lineTick * FIXED_DT;
        assert.ok(toLine < MAX_SECONDS_TO_LINE, `${toLine.toFixed(1)} s to the line`);
        assert.ok(finished, 'no lap');
        assert.equal(finished.valid, true, `lap invalid (${JSON.stringify(finished.invalidation)})`);

        // The trace starts at rest on the spawn: the server derives the start.
        assert.deepEqual(finished.trace.start, { spawn: i });
        assert.equal(finished.trace.inputs.length / 2, driven, 'the trace holds every tick from the spawn to the finish');

        // In-process replay (the server's path) and the child validator.
        const trace = decodeTrace(encodeTrace(finished.trace));
        const replayed = replaySoloTrace(createSimFromData(data), trace);
        assert.ok(replayed, 'the replay did not finish');
        assert.equal(replayed.lapMs, finished.lapMs);
        assert.deepEqual(replayed.sectorsMs, finished.sectorsMs);
        assert.equal(replayed.valid, finished.valid);
        assert.equal(replayed.lapTicks, finished.lapTicks);
        assert.equal(encodeFrames(replayed.frames), encodeFrames(finished.frames));

        const payload = join(SCRATCH, `${slug}.json`);
        writeFileSync(payload, JSON.stringify({ trackFile: file, trace: encodeTrace(finished.trace) }));
        jobs.push({
            slug,
            payload,
            out: join(SCRATCH, `${slug}.out`),
            expected: JSON.stringify({
                status: 'finished',
                lapMs: finished.lapMs,
                sectorsMs: finished.sectorsMs,
                valid: finished.valid,
                lapTicks: finished.lapTicks,
                frames: encodeFrames(finished.frames),
                steerClass: steerClassOf(finished.trace.inputs),
            }),
        });

        rows.push({
            track: slug,
            'm before line': beforeLine,
            rule,
            progress: progress.toFixed(3),
            'to line s': toLine.toFixed(1),
            'at line km/h': Math.round(lineSpeed * 3.6),
            'lap s': (finished.lapMs / 1000).toFixed(3),
        });
    });
}

console.table(rows);

// A client that skips the spawn: a full out-lap from the line reaches it
// faster (0.2–0.7 s a lap), and a forged spawn index. Both must be refused
// before any replay, so no honest spawn lap is outranked by a rolling start.
const REFUSED = JSON.stringify({ status: 'bad_trace', lapMs: null, sectorsMs: null, valid: false, steerClass: null });
for (const slug of ['monza', 'rodriguez']) {
    const { file, data } = loadTrack(slug);
    const sim = createSimFromData(data);
    resetAutopilotDriver(sim);
    const input = { steer: 0, throttle: 0, brake: 0 };
    let rolling = null;
    for (let tick = 0; tick < 600 * 120 && !rolling; tick++) {
        driveAutopilot(sim, input, { pace: 1 });
        const event = sim.tick(input);
        if (event?.type === 'finished') {
            rolling = event;
        }
    }
    check(`${slug}: the rolling-start lap is valid live (the exploit is real)`, () => {
        assert.ok(rolling?.valid && rolling.trace?.start && !('spawn' in rolling.trace.start));
    });
    const forged = { ...rolling.trace, start: { spawn: soloSpawnIndex(sim.track) - 50 } };
    for (const [kind, lapTrace] of [['rolling', rolling.trace], ['forged-spawn', forged]]) {
        const payload = join(SCRATCH, `${slug}-${kind}.json`);
        writeFileSync(payload, JSON.stringify({ trackFile: file, trace: encodeTrace(lapTrace) }));
        jobs.push({ slug: `${slug} ${kind}`, payload, out: join(SCRATCH, `${slug}-${kind}.out`), expected: REFUSED });
    }
}

// A flying start built from the spawn itself (sim.js SOLO_RUNUP). Every
// exploit lap is faster than the honest spawn lap (so the exploit is real)
// and must be invalid with reason 'runup', live and through the validator.
// One honest stuck recovery on the way to the line keeps the lap valid.
const RUNUP_EXPLOITS = {
    'U-turn at the spawn, 250 m the wrong way': (sim, metres) =>
        createUturnRunupDriver(sim, { wrongWayIndex: sim.spawnIndex - metres(250) }).drive,
    'U-turn after the line, back across it to 500 m before it': (sim, metres) =>
        createUturnRunupDriver(sim, { wrongWayIndex: sim.track.count - metres(500), afterLinePoints: metres(80) }).drive,
    'stuck recoveries walking 300 m back from the spawn': (sim) =>
        createRecoveryWalkDriver(sim, { behindMetres: 300 }).drive,
};
for (const slug of ['monza', 'red_bull_ring']) {
    const { file, data } = loadTrack(slug);
    const spawnRun = (makeDrive) => {
        const sim = createSimFromData(data);
        sim.reset(false, soloSpawnIndex(sim.track));
        const metres = (m) => Math.round(m / sim.track.spacing);
        return driveToFinish(sim, makeDrive(sim, metres));
    };
    const honestRun = spawnRun((sim) => {
        resetAutopilotDriver(sim);
        return (input) => driveAutopilot(sim, input, { pace: 1 });
    });
    const honest = honestRun.finished;

    for (const [name, makeDrive] of Object.entries(RUNUP_EXPLOITS)) {
        const { finished, lineSpeed } = spawnRun(makeDrive);
        // The exploit is real when it crosses the line faster than the honest
        // run-up. Its whole lap usually is faster too (0.2–0.4 s), but that
        // gain is within the autopilot's lap-to-lap spread after a U-turn on
        // the minimum-curvature line, so the lap time is printed, not gated.
        check(`${slug}: ${name} is a flying start, invalid ('runup')`, () => {
            assert.ok(finished?.trace, 'no lap');
            assert.ok(
                lineSpeed > honestRun.lineSpeed + 5,
                `${(lineSpeed * 3.6).toFixed(0)} km/h at the line is no flying start (honest ${(honestRun.lineSpeed * 3.6).toFixed(0)} km/h)`
            );
            assert.equal(finished.valid, false);
            assert.deepEqual(finished.invalidation, { progress: 0, reason: 'runup' });
            console.log(
                `  ${finished.lapMs} ms vs ${honest.lapMs} ms honest, ${(lineSpeed * 3.6).toFixed(0)} vs ${(honestRun.lineSpeed * 3.6).toFixed(0)} km/h at the line`
            );
        });
        if (!finished?.trace) {
            continue;
        }
        const payload = join(SCRATCH, `${slug}-runup-${jobs.length}.json`);
        writeFileSync(payload, JSON.stringify({ trackFile: file, trace: encodeTrace(finished.trace) }));
        jobs.push({
            slug: `${slug} ${name}`,
            payload,
            out: join(SCRATCH, `${slug}-runup-${jobs.length}.out`),
            expected: JSON.stringify({
                status: 'finished',
                lapMs: finished.lapMs,
                sectorsMs: finished.sectorsMs,
                valid: false,
                lapTicks: finished.lapTicks,
                frames: null,
                steerClass: steerClassOf(finished.trace.inputs),
            }),
        });
    }

    const stuck = spawnRun((sim) => createRecoveryWalkDriver(sim, { aheadMetres: 60, cycles: 1 }).drive).finished;
    check(`${slug}: one honest stuck recovery on the way to the line keeps the lap valid`, () => {
        assert.ok(stuck, 'no lap');
        assert.equal(stuck.valid, true, JSON.stringify(stuck.invalidation));
        assert.ok(stuck.lapMs >= honest.lapMs, 'a recovery is never a gain');
    });
}

// Child validators, a few at a time (stdout to files: frames outgrow a pipe).
const results = [];
const queue = [...jobs];
await Promise.all(
    Array.from({ length: Math.max(2, Math.min(6, cpus().length - 2)) }, async () => {
        while (queue.length > 0) {
            const job = queue.shift();
            results.push(
                await new Promise((resolve) => {
                    const fd = openSync(job.out, 'w');
                    const child = spawn(process.execPath, [VALIDATOR, job.payload], { stdio: ['ignore', fd, 'inherit'] });
                    closeSync(fd);
                    child.on('close', (code) => resolve({ ...job, code, stdout: readFileSync(job.out, 'utf8').trim() }));
                })
            );
        }
    })
);

check(`every spawn lap replays byte-identically through validate-lap.mjs, the rest are refused (${results.length} runs)`, () => {
    assert.equal(results.length, jobs.length);
    const mismatches = results.filter((r) => r.code !== 0 || r.stdout !== r.expected);
    assert.deepEqual(mismatches.map((r) => `${r.slug}: ${r.stdout.slice(0, 200)}`), []);
});

rmSync(SCRATCH, { recursive: true, force: true });

if (failures.length > 0) {
    console.error(`СЕЛФТЕСТ: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`СЕЛФТЕСТ ОК: solo spawn, ${checks} checks.`);
