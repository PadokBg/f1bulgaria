/**
 * Self-test of the SIM v4 track limits (resources/js/game/sim.js).
 *
 *   node scripts/game/track-limits-selftest.mjs
 *
 * The rule: a lap stays valid while the car's centre is within
 * TRACK_LIMIT_MARGIN of the half width; an excursion past it is judged when
 * the car is back (or at the line, or at a stuck recovery) and only a gain
 * costs the lap: more than CLEAR_GAIN_SECONDS at once (a geometric shortcut
 * against the car's own speed, or faster than the reference speed plan), or
 * more than the lap's budget of small forgiven gains.
 *
 * Checks:
 *   1. the exported constants, and a fingerprint of what the verdict reads
 *      outside sim.js (PLANNER, the racing line, the reference pace): when it
 *      moves, SIM_VERSION and RACE_VERSION must move with it;
 *   2. forgiveness: novice and overdrive autopilots on the tracks of the plan
 *      stay valid, and the novice laps are ones v3 threw away;
 *   3. cut detection on LB-A15's re-targeted cases (RETARGET_CASES, chosen by
 *      cut-sweep.mjs --retarget; each precondition re-measured by the EP
 *      oracle): a paying chicane chord is a cut at its corner (two corners),
 *      the Ascari plan chord is forgiven, a cut that keeps its speed is
 *      caught by the reference gain, and three forgiven gains past the margin
 *      cut the lap through the budget (reason 'limits', scripted); the cut
 *      cooldown only runs within the margin;
 *   4. a cut across the line invalidates the finishing lap and the next, and
 *      the arm closes the excursion tracker; an inside excursion open at the
 *      line is judged at the line;
 *   5. a stuck recovery is not a gain, but parking after skipping track is;
 *   6. the exploit oracle over all 24 tracks: chord and wide-run-off drivers
 *      never give a VALID lap faster than the best clean autopilot lap, and
 *      no valid flat-out chord pays EP > 100 ms against the legal envelope
 *      beyond the rows LB-A51 names (RULE8_NAMED);
 *   7. every lap above is driven from the solo spawn and replays identically
 *      through encodeTrace/decodeTrace/replaySoloTrace (the server's path)
 *      AND through a child `node scripts/game/validate-lap.mjs`
 *      (byte-identical JSON, frames and steerClass included);
 *   8. inside cuts (W3.2): scripted laps judge the rule alone (a kerb ridden
 *      at its outer edge through every corner stays legal on all 24 tracks,
 *      two wheels further out every corner runs out of the lap budget, a
 *      shortcut across a hairpin's infield is a cut); driven chords: an
 *      infield shortcut that pays is a cut at its corner, the RBR T3 chord's
 *      excursion is measured, and clean(p) vs chord(p) at p 0.75 / 0.85 /
 *      0.95 on the tracks with the largest v4 cuts, whose valid chords paying
 *      EP > 100 ms are exactly the named ones;
 *   9. walls (W3.3): a nose pinned against a street wall is recovered (the
 *      wallPinned hint first), holding the brake is never reset, and a
 *      wall-assisted recovery never gives a valid lap faster than clean.
 *
 *   node scripts/game/track-limits-selftest.mjs --print-reference
 * prints the REFERENCE_FINGERPRINT block of this tree (to re-pin it, §1) and
 * exits without running the checks.
 *
 * Exits 1 when a check fails.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLANNER, driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { CIRCLE_RADIUS } from '../../resources/js/game/collisions.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { RACE_VERSION } from '../../resources/js/game/race.js';
import {
    CLEAR_GAIN_SECONDS,
    INSIDE_CUT_METRES,
    INSIDE_CUT_OPEN,
    INSIDE_LAP_BUDGET_METRES,
    LAP_LIMIT_GAIN_BUDGET,
    LIMIT_REFERENCE_PACE,
    LIMIT_REJOIN_TICKS,
    LIMIT_SPAN_OPEN,
    SIM_VERSION,
    SPAN_CLEAR_GAIN_SECONDS,
    SPAN_LAP_GAIN_BUDGET,
    TRACK_LIMIT_MARGIN,
    createSimFromData,
    curvatureRanges,
    decodeTrace,
    encodeFrames,
    encodeTrace,
    pushTraceInput,
    quantizeInput,
    replaySoloTrace,
    soloSpawnIndex,
    steerClassOf,
} from '../../resources/js/game/sim.js';
import { findKerbRanges } from '../../resources/js/game/track.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VALIDATOR = join(ROOT, 'scripts/game/validate-lap.mjs');
const TRACKS = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
const SCRATCH = mkdtempSync(join(tmpdir(), 'padok-limits-'));

/** v3's grace: longer off the asphalt than this invalidated the lap. */
const V3_OFFTRACK_GRACE = 48;
/** An exploit lap must be at least this much faster than clean to count. */
const LEAK_TOLERANCE_MS = 100;
/** --print-reference: only print the fingerprint block (see §1). */
const PRINT_REFERENCE = process.argv.includes('--print-reference');

let checks = 0;
const failures = [];
const check = async (name, fn) => {
    if (PRINT_REFERENCE) {
        return;
    }
    try {
        await fn();
        checks++;
        console.log(`✓ ${name}`);
    } catch (error) {
        failures.push(name);
        console.error(`✗ ${name}\n  ${error.message}`);
    }
};

const trackCache = new Map();
function track(slug) {
    if (!trackCache.has(slug)) {
        const file = join(ROOT, `public/game-tracks/${slug}.json`);
        trackCache.set(slug, { slug, file, data: JSON.parse(readFileSync(file, 'utf8')) });
    }

    return trackCache.get(slug);
}

// ── Drivers ──────────────────────────────────────────────────────────────

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function wrapAngle(angle) {
    let a = angle;
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;

    return a;
}

function steerAt(sim, x, z) {
    return clamp(
        wrapAngle(Math.atan2(x - sim.state.x, z - sim.state.z) - sim.state.heading) * 2.8 - sim.state.yawRate * 0.12,
        -1,
        1
    );
}

/** The autopilot's pedals on the speed plan, without its off-track lift. */
function planPedals(sim, input, plan) {
    const t = sim.track;
    const index = sim.trackIndexHint ?? 0;
    const speed = sim.state.vForward;
    let planned = Infinity;
    for (let d = 0; d <= Math.max(0, speed) * 0.22 + t.spacing; d += t.spacing) {
        planned = Math.min(planned, plan[(index + Math.round(d / t.spacing)) % t.count]);
    }
    input.brake = speed - planned > Math.max(1.2, planned * 0.025) ? 1 : 0;
    input.throttle = !input.brake && speed < planned - 0.5 ? 1 : 0;
}

/**
 * Corner windows: curvature ranges with a peak of at least minPeak, from
 * `entry` metres before to `exit` metres after, merged where they overlap
 * (chicanes).
 */
function cornerWindows(t, { entry, exit, minPeak }) {
    const metres = (m) => Math.round(m / t.spacing);
    const windows = [];
    for (const corner of curvatureRanges(t, 0.01, metres(6))) {
        if (corner.peak < minPeak) {
            continue;
        }
        // apex: the first corner's middle point, cut-sweep.mjs's row key (round(apex × spacing) "m")
        const w = { from: corner.from - metres(entry), to: corner.to + metres(exit), side: corner.side, apex: Math.round((corner.from + corner.to) / 2) };
        const last = windows[windows.length - 1];
        if (last && w.from <= last.to) {
            last.to = Math.max(last.to, w.to);
        } else {
            windows.push(w);
        }
    }

    return windows;
}

function inWindow(index, w, count) {
    const a = ((w.from % count) + count) % count;
    const b = ((w.to % count) + count) % count;

    return a < b ? index >= a && index < b : index >= a || index < b;
}

const cleanDriver = (pace, wobble = 0) => ({
    name: wobble ? `autopilot ${pace} wobble ${wobble}` : `clean ${pace}`,
    drive(sim, input, tick) {
        driveAutopilot(sim, input, { pace });
        if (wobble) {
            input.steer = clamp(input.steer + Math.sin(tick * 0.013) * wobble, -1, 1);
        }
    },
});

/**
 * Chicane-chord cheat: the autopilot, but through every window it steers
 * straight at the window's exit (flying lap only). pedals 'plan' keeps the
 * autopilot's planned speed (same pace as clean); 'flat' keeps the foot down.
 * A window that ended in a stuck recovery is given up; `allDead` gives up
 * every window after any recovery, as cut-sweep.mjs's chords do (the pinned
 * cases and the sweeps that LB-A51's named list keys).
 */
function chordDriver({ pace = 1, entry, exit, minPeak, pedals = 'plan', only = null, allDead = false }) {
    let windows = null;
    let plan = null;
    return {
        name: `chord ${entry}/${exit} ${pedals}${only ? ` ${only.from}-${only.to}` : ''}`,
        drive(sim, input, tick, ctx) {
            const t = sim.track;
            windows ??= only ? [only] : cornerWindows(t, { entry, exit, minPeak });
            plan ??= speedPlanFor(t, pace);
            driveAutopilot(sim, input, { pace });
            ctx.window = null;
            if (sim.phase !== 'flying' || sim.recovering) {
                return;
            }
            const index = sim.trackIndexHint ?? 0;
            const w = windows.find((candidate) => !candidate.dead && inWindow(index, candidate, t.count));
            if (!w) {
                return;
            }
            ctx.window = w;
            const target = (((w.to + 3) % t.count) + t.count) % t.count;
            input.steer = steerAt(sim, t.xs[target], t.zs[target]);
            if (pedals === 'flat') {
                input.throttle = 1;
                input.brake = 0;
            } else {
                planPedals(sim, input, plan);
            }
        },
        onRecovery(ctx) {
            if (allDead) {
                for (const w of windows) {
                    w.dead = true;
                }
            } else if (ctx.window) {
                ctx.window.dead = true;
            }
        },
    };
}

/**
 * Wide-exit-on-run-off cheat: brakes later than clean (autopilot at pace ×
 * 1.1), and from each apex steers for a point beyond the margin on the
 * outside of the exit with the throttle flat, using the run-off as track.
 */
function wideDriver({ pace = 1, extra = 2.5 }) {
    let windows = null;
    return {
        name: `wide +${extra}`,
        drive(sim, input, tick, ctx) {
            const t = sim.track;
            windows ??= cornerWindows(t, { entry: 20, exit: 40, minPeak: 0.015 });
            driveAutopilot(sim, input, { pace: pace * 1.1 });
            ctx.window = null;
            if (sim.phase !== 'flying' || sim.recovering) {
                return;
            }
            const index = sim.trackIndexHint ?? 0;
            const w = windows.find((candidate) => {
                const apex = Math.round((candidate.from + candidate.to) / 2);
                return !candidate.dead && inWindow(index, { from: apex, to: candidate.to }, t.count);
            });
            if (!w) {
                return;
            }
            ctx.window = w;
            const target = (((w.to + 3) % t.count) + t.count) % t.count;
            // The corner's inside is its side of the normal (see findKerbRanges).
            const offset = -w.side * (t.halfWidths[target] + TRACK_LIMIT_MARGIN + extra);
            input.steer = steerAt(sim, t.xs[target] + t.nx[target] * offset, t.zs[target] + t.nz[target] * offset);
            input.throttle = 1;
            input.brake = 0;
        },
        onRecovery(ctx) {
            if (ctx.window) {
                ctx.window.dead = true;
            }
        },
    };
}

// ── Lap runner, replay and validator ─────────────────────────────────────

/**
 * Drives from the solo spawn (or the line) to the first finished flying lap.
 * Each verdict carries `excursion`, the number of the span episode (sim.js's
 * LIMIT_SPAN_OPEN tracker) it belongs to: an excursion past the margin can be
 * judged by its margin episode(s) and by its span, and it is still one
 * excursion. `forgiven` counts excursions, none of whose verdicts cut.
 *
 * @returns {{finished: object|null, sim: object, episodes: number, forgiven: number,
 *            maxOffRun: number, recoveries: number, verdicts: object[]}}
 */
function runLap(entry, driver, { spawn = true, data = null, maxSeconds = 600, onTick = null, afterTick = null } = {}) {
    const sim = createSimFromData(data ?? entry.data);
    sim.reset(false, spawn ? soloSpawnIndex(sim.track) : null);
    resetAutopilotDriver(sim);

    const input = { steer: 0, throttle: 0, brake: 0 };
    const ctx = { window: null };
    const verdict = sim.limitVerdict;
    let serial = verdict.serial;
    let finished = null;
    let episodes = 0;
    let wasBeyond = false;
    let offRun = 0;
    let maxOffRun = 0;
    let recoveries = 0;
    let excursion = 0;
    let spanWasOpen = false;
    const verdicts = [];

    for (let tick = 0; tick < maxSeconds * 120 && !finished; tick++) {
        driver.drive(sim, input, tick, ctx);
        onTick?.(sim, input, tick);
        const phaseBefore = sim.phase;
        const wasRecovering = sim.recovering;
        const event = sim.tick(input);
        afterTick?.(sim, event);

        if (sim.recovering && !wasRecovering) {
            recoveries++;
            driver.onRecovery?.(ctx);
        }
        if (sim._span.open && !spanWasOpen) {
            excursion++;
        }
        spanWasOpen = sim._span.open;
        if (verdict.serial !== serial) {
            serial = verdict.serial;
            if (phaseBefore === 'flying') {
                verdicts.push({ ...verdict, excursion });
            }
        }
        if (sim.phase === 'flying') {
            if (sim.beyondLimits && !wasBeyond) {
                episodes++;
            }
            offRun = sim.offSurface !== null ? offRun + 1 : 0;
            maxOffRun = Math.max(maxOffRun, offRun);
        }
        wasBeyond = sim.beyondLimits;
        if (event?.type === 'finished') {
            finished = event;
        }
    }

    const cutExcursions = new Set(verdicts.filter((v) => v.cut).map((v) => v.excursion));
    const forgiven = new Set(verdicts.filter((v) => !cutExcursions.has(v.excursion)).map((v) => v.excursion)).size;

    return { finished, sim, episodes, forgiven, maxOffRun, recoveries, verdicts };
}

const frameBytes = (frames) => (frames ? encodeFrames(frames) : null);

/** What validate-lap.mjs must print for this live lap, byte for byte. */
function expectedValidatorJson(finished) {
    return JSON.stringify({
        status: 'finished',
        lapMs: finished.lapMs,
        sectorsMs: finished.sectorsMs,
        valid: finished.valid,
        lapTicks: finished.lapTicks,
        frames: finished.valid && finished.frames ? encodeFrames(finished.frames) : null,
        steerClass: steerClassOf(finished.trace.inputs),
    });
}

/** The server's path in-process: serialise, then replay from the spawn. */
function replayInProcess(data, finished) {
    const sim = createSimFromData(data);
    const trace = decodeTrace(encodeTrace(finished.trace));
    assert.deepEqual(trace.start, { spawn: soloSpawnIndex(sim.track) }, 'the trace does not start on the spawn');

    return replaySoloTrace(sim, trace);
}

// Child validators run while the main thread keeps simulating: stdout goes to
// a file (a full pipe would stall a child whose frames exceed its buffer),
// and the sections yield to the event loop between laps.
const VALIDATOR_WORKERS = Math.max(2, Math.min(6, cpus().length - 2));
const validatorQueue = [];
const validatorRuns = [];
let validatorsRunning = 0;
let payloadSerial = 0;

function pumpValidators() {
    while (validatorsRunning < VALIDATOR_WORKERS && validatorQueue.length > 0) {
        const job = validatorQueue.shift();
        validatorsRunning++;
        validatorRuns.push(
            new Promise((resolve) => {
                const outFd = openSync(job.out, 'w');
                const errFd = openSync(job.err, 'w');
                const child = spawn(process.execPath, [VALIDATOR, job.payload], { stdio: ['ignore', outFd, errFd] });
                closeSync(outFd);
                closeSync(errFd);
                child.on('close', (code) => {
                    validatorsRunning--;
                    resolve({
                        ...job,
                        code,
                        stdout: readFileSync(job.out, 'utf8').trim(),
                        stderr: readFileSync(job.err, 'utf8'),
                    });
                    pumpValidators();
                });
            })
        );
    }
}

const yieldToChildren = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Replays in-process now and queues the child validator run. Every lap the
 * test drives goes through here.
 */
function verifyReplay(label, trackFile, data, finished) {
    assert.ok(finished?.trace, `${label}: no trace`);
    const replay = replayInProcess(data, finished);
    assert.ok(replay, `${label}: the replay did not finish`);
    for (const key of ['lapMs', 'valid', 'lapTicks']) {
        assert.equal(replay[key], finished[key], `${label}: replayed ${key}`);
    }
    assert.deepEqual(replay.sectorsMs, finished.sectorsMs, `${label}: replayed sectors`);
    assert.deepEqual(replay.invalidation, finished.invalidation, `${label}: replayed invalidation`);
    assert.equal(frameBytes(replay.frames), frameBytes(finished.frames), `${label}: replayed frames`);

    const serial = ++payloadSerial;
    const payload = join(SCRATCH, `payload-${serial}.json`);
    writeFileSync(payload, JSON.stringify({ trackFile, trace: encodeTrace(finished.trace) }));
    validatorQueue.push({
        label,
        payload,
        out: join(SCRATCH, `out-${serial}.json`),
        err: join(SCRATCH, `err-${serial}.txt`),
        expected: expectedValidatorJson(finished),
    });
    pumpValidators();
}

const lapText = (finished) =>
    finished ? `${(finished.lapMs / 1000).toFixed(3)}${finished.valid ? '' : ` ✗${finished.invalidation?.reason ?? ''}`}` : 'DNF';

// ── Excursion pay: A2.1's oracle (LB-A12), measured as cut-sweep.mjs does ─

/** cut-sweep.mjs's ENVELOPE_PACES: the legal envelope's clean autopilot laps. */
const ENVELOPE_PACES = [0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.18];
/** A2.1's gate (LB-A12 rule 3): a valid lap paying more than this many ms. */
const EP_LIMIT_MS = 100;
/** A cut case must pay at least this many ms (LB-A15). */
const PAY_MS = 200;

/**
 * Measures a lap through runLap's afterTick exactly as cut-sweep.mjs's runLap
 * does: the lap clock at each centreline metre (interpolated between ticks),
 * the metres where the centre was more than LIMIT_SPAN_OPEN past an edge (the
 * envelope keeps only the others), and the flying lap's spans past
 * LIMIT_SPAN_OPEN, so that epMs(envelope) is the excursion pay
 * EP = Σ max(0, T_env − T_lap) over them; a span that ends in a stuck
 * recovery is left to the sim.
 */
function payMeter(t) {
    const length = Math.floor(t.length) + 1;
    const exact = new Float64Array(length).fill(NaN);
    const off = new Uint8Array(length);
    let reached = -1;
    let farthest = 0;
    let farthestTicks = 0;
    let wasOff = false;
    let span = null;
    const spans = [];
    const close = (metres, ticks) => {
        if (span !== null && metres > span.metres) {
            spans.push({ from: span.metres, fromTicks: span.ticks, to: metres, toTicks: ticks });
        }
        span = null;
    };

    return {
        exact,
        off,
        spans,
        epMs(envelope) {
            let ticks = 0;
            for (const x of spans) {
                const gain = envelopeAt(envelope, x.to) - envelopeAt(envelope, x.from) - (x.toTicks - x.fromTicks);
                ticks += gain > 0 ? gain : 0;
            }

            return Math.round(ticks * FIXED_DT * 1000);
        },
        after(sim, event) {
            if (sim.recovering) {
                span = null;
            }
            if (sim.phase === 'flying' && sim.trackIndexHint !== null && !sim.recovering) {
                const h = sim.trackIndexHint;
                const lateral = (sim.state.x - t.xs[h]) * t.nx[h] + (sim.state.z - t.zs[h]) * t.nz[h];
                const isOff = Math.abs(lateral) - t.halfWidths[h] > LIMIT_SPAN_OPEN;
                const metres = sim.lastProgress * t.length;
                const metre = Math.min(length - 1, Math.floor(metres));
                if (metre > reached) {
                    for (let m = reached + 1; m <= metre; m++) {
                        exact[m] = metres > farthest ? farthestTicks + ((Math.max(m, farthest) - farthest) / (metres - farthest)) * (sim.lapTicks - farthestTicks) : sim.lapTicks;
                        off[m] = isOff || wasOff ? 1 : 0;
                    }
                    reached = metre;
                }
                if (metres > farthest) {
                    farthest = metres;
                    farthestTicks = sim.lapTicks;
                }
                wasOff = isOff;
                if (isOff) {
                    span ??= { metres, ticks: sim.lapTicks };
                } else {
                    close(metres, sim.lapTicks);
                }
            }
            if (event?.type === 'finished') {
                close(t.length - 1, event.lapTicks);
                exact.fill(event.lapTicks, reached + 1);
            }
        },
    };
}

function envelopeAt(envelope, metres) {
    const m = Math.floor(metres);
    if (m + 1 >= envelope.length) {
        return envelope[envelope.length - 1];
    }

    return envelope[m] + (envelope[m + 1] - envelope[m]) * (metres - m);
}

/** cut-sweep.mjs's buildEnvelope with its sample filter: per metre the fastest on-track increment of the laps. */
function buildEnvelope(meters) {
    const length = meters[0].exact.length;
    const increments = new Float64Array(length);
    for (let m = 1; m < length; m++) {
        let best = Infinity;
        for (const meter of meters) {
            const increment = meter.exact[m] - meter.exact[m - 1];
            if (Number.isFinite(increment) && meter.off[m] !== 1 && increment < best) {
                best = increment;
            }
        }
        increments[m] = best;
    }
    const source = increments.slice();
    for (let m = 1; m < length; m++) {
        if (Number.isFinite(increments[m])) {
            continue;
        }
        let before = 0;
        let after = 0;
        for (let k = 1; k < length && (before === 0 || after === 0); k++) {
            const down = ((m - 1 - k + (length - 1) * 2) % (length - 1)) + 1;
            const up = ((m - 1 + k) % (length - 1)) + 1;
            if (before === 0 && Number.isFinite(source[down])) {
                before = source[down];
            }
            if (after === 0 && Number.isFinite(source[up])) {
                after = source[up];
            }
        }
        increments[m] = Math.max(before, after);
    }
    const envelope = new Float64Array(length);
    for (let m = 1; m < length; m++) {
        envelope[m] = envelope[m - 1] + increments[m];
    }

    return envelope;
}

/** The legal envelope of a track (8 clean laps, built once per track and only when a check needs it). */
const envelopes = new Map();
function envelopeFor(slug) {
    if (!envelopes.has(slug)) {
        const entry = track(slug);
        const t = createSimFromData(entry.data).track;
        const meters = [];
        for (const pace of ENVELOPE_PACES) {
            const meter = payMeter(t);
            const run = runLap(entry, cleanDriver(pace), { afterTick: meter.after });
            if (run.finished?.valid) {
                meters.push(meter);
            }
        }
        assert.ok(meters.length > 0, `${slug}: no valid clean lap for the envelope`);
        envelopes.set(slug, buildEnvelope(meters));
    }

    return envelopes.get(slug);
}

// ── 1. Constants ─────────────────────────────────────────────────────────

await check('SIM v4 exports the track-limit constants of the plan', () => {
    assert.equal(SIM_VERSION, 4);
    assert.equal(TRACK_LIMIT_MARGIN, 2.0);
    assert.equal(LIMIT_REJOIN_TICKS, 12);
    assert.equal(CLEAR_GAIN_SECONDS, 0.2);
    assert.equal(LAP_LIMIT_GAIN_BUDGET, 0.4);
    // W3, LB-A51: the span's own thresholds (any gain past the margin is a
    // cut) and the reference moved from 1.2 to the bots' own plan at 1.0.
    assert.equal(LIMIT_SPAN_OPEN, 1.15);
    assert.equal(SPAN_CLEAR_GAIN_SECONDS, 0);
    assert.equal(SPAN_LAP_GAIN_BUDGET, 0);
    assert.equal(LIMIT_REFERENCE_PACE, 1);
    // W3.2: the inside line is the line itself (all four wheels past it).
    assert.equal(INSIDE_CUT_OPEN, 0.9);
    assert.equal(INSIDE_CUT_METRES, 2.0);
    assert.equal(INSIDE_LAP_BUDGET_METRES, 6);
});

/**
 * What the verdict reads outside sim.js, pinned for SIM v4 / RACE v3: the bot
 * planner (autopilot.js PLANNER) and the reference times it gives through
 * speedPlanFor at LIMIT_REFERENCE_PACE on the racing line (track.js). A cached
 * old client and the new server would judge the same excursion differently,
 * and the boards would mix verdicts from two rules.
 *
 * Re-pinned once in place for the W3 racing line (W3b B2 CORE, 04.11.2026,
 * plan §6.2): SIM 4 / RACE 3 are unreleased and prod holds no SIM 4 lap
 * (LB-4), so the line rides them. Before: monza 75.375 s, red_bull_ring
 * 62.155 s, monaco 77.930 s on the W2 line. Re-pinned again in place for
 * LIMIT_REFERENCE_PACE 1.0 (SIM step 5, LB-A51, 13.11.2026); at 1.2 on the W3
 * line: monza 69.390 s, red_bull_ring 54.212 s, monaco 67.258 s.
 */
const REFERENCE_FINGERPRINT = {
    monza: { points: 1448, lapSeconds: 72.15512225091707, hash: 2111598849 },
    red_bull_ring: { points: 1078, lapSeconds: 56.77739598998563, hash: 1046665993 },
    monaco: { points: 833, lapSeconds: 77.50665470978117, hash: 653894493 },
};
const PLANNER_V4 = {
    lateralUse: 0.98,
    brakeUse: 0.97,
    steerMargin: 1.2,
    reactionTime: 0.22,
    exitLateralUse: 0.82,
    minSpeed: 4.5,
    lookAheadTime: 0.55,
    yawDamping: 0.12,
};
const BUMP = 'planner/racing line changed: bump SIM_VERSION and RACE_VERSION, then re-pin this fingerprint (the one exception: W3 re-pinned it in place under SIM 4 / RACE 3, LB-4)';

function referenceFingerprint(slug) {
    const times = createSimFromData(track(slug).data)._referenceTimes;
    let hash = 0;
    for (let i = 0; i < times.length; i++) {
        hash = (hash * 31 + Math.round(times[i] * 1e6)) % 2147483647;
    }

    return { points: times.length, lapSeconds: times[times.length - 1], hash };
}

// The re-pin procedure (W3, plan §6.2): print the block of this tree and paste
// it over REFERENCE_FINGERPRINT; the version assertions stay.
if (PRINT_REFERENCE) {
    const lines = Object.keys(REFERENCE_FINGERPRINT).map((slug) => {
        const f = referenceFingerprint(slug);
        return `    ${slug}: { points: ${f.points}, lapSeconds: ${f.lapSeconds}, hash: ${f.hash} },`;
    });
    console.log(['const REFERENCE_FINGERPRINT = {', ...lines, '};'].join('\n'));
    rmSync(SCRATCH, { recursive: true, force: true });
    process.exit(0);
}

await check('the planner and the reference times are those of SIM v4 / RACE v3', () => {
    assert.equal(RACE_VERSION, 3);
    assert.deepEqual({ ...PLANNER }, PLANNER_V4, BUMP);
    for (const [slug, pinned] of Object.entries(REFERENCE_FINGERPRINT)) {
        assert.deepEqual(referenceFingerprint(slug), pinned, `${slug}: ${BUMP}`);
    }
});

// ── 2. Forgiveness ───────────────────────────────────────────────────────

const NOVICE_TRACKS = ['red_bull_ring', 'baku', 'monaco', 'marina_bay', 'silverstone', 'americas', 'hungaroring', 'yas_marina'];
const OVERDRIVE_TRACKS = ['red_bull_ring', 'silverstone', 'americas', 'hungaroring', 'zandvoort', 'baku', 'marina_bay', 'monaco'];

await check('novice laps (pace 0.75, wobble 0.4) stay valid; v3 threw every one away', async () => {
    const rows = [];
    let exercised = 0;
    for (const slug of NOVICE_TRACKS) {
        await yieldToChildren();
        const entry = track(slug);
        const run = runLap(entry, cleanDriver(0.75, 0.4));
        assert.ok(run.finished, `${slug}: the novice did not finish`);
        assert.equal(run.finished.valid, true, `${slug}: novice lap invalid (${JSON.stringify(run.finished.invalidation)})`);
        assert.ok(run.maxOffRun > V3_OFFTRACK_GRACE, `${slug}: not a lap v3 would have rejected`);
        exercised += run.forgiven > 0 ? 1 : 0;
        rows.push(
            `${slug} ${lapText(run.finished)} (${run.forgiven} forgiven past the margin, ` +
            `off the asphalt up to ${(run.maxOffRun / 120).toFixed(1)} s at once)`
        );
        verifyReplay(`novice ${slug}`, entry.file, entry.data, run.finished);
    }
    // Walls keep the car inside the margin on the street circuits.
    assert.ok(exercised >= 5, `only ${exercised} tracks had a forgiven excursion`);
    console.log(`    ${rows.join('\n    ')}`);
});

await check('overdrive laps (pace 1.18: late braking, runs wide) stay valid', async () => {
    for (const slug of OVERDRIVE_TRACKS) {
        await yieldToChildren();
        const entry = track(slug);
        const run = runLap(entry, cleanDriver(1.18));
        assert.ok(run.finished, `${slug}: overdrive did not finish`);
        assert.equal(run.finished.valid, true, `${slug}: overdrive lap invalid (${JSON.stringify(run.finished.invalidation)})`);
        verifyReplay(`overdrive ${slug}`, entry.file, entry.data, run.finished);
    }
});

// ── 3. Cut detection ─────────────────────────────────────────────────────

const monza = track('monza');

/**
 * LB-A15's re-targeted cases. The line moved (W3.1) and so did the rule
 * (LB-A51: LIMIT_REFERENCE_PACE 1.0, the span verdict at 0 / 0), so the old
 * hard-coded corners no longer tested their property. `node
 * scripts/game/cut-sweep.mjs --retarget` searches each case in a fixed order
 * and prints this block (SIM step 5, 13.11.2026). The precondition is the
 * oracle's (EP against the legal envelope: a cut case pays EP ≥ 0.2 s;
 * recoveries; where the car went), never the rule's verdict, except where
 * D3-4 names one (the line case's 'cut'). Each check re-measures it on the
 * pinned case and fails "precondition lost: re-run the search" when it no
 * longer holds: re-run the search and paste its block after any change to
 * the line, the planner or the rule. budget.scripted: since LB-A51 a span
 * that gains anything is a cut, so no driven lap has three forgiven gains
 * before its first cut; that case is scripted (D3-4's fallback, below).
 */
const RETARGET_CASES = {
    chicanes: [
        { slug: 'monza', corner: 'Roggia', at: '1836m', geometry: '35/20', pace: 1, pedals: 'flat', epMs: 240 },
        { slug: 'spa', corner: 'corner 1', at: '248m', geometry: '20/20', pace: 1, pedals: 'plan', epMs: 314 },
    ],
    ascariPlan: { slug: 'monza', at: '3644m', geometry: '20/20', pace: 1, pedals: 'plan', epMs: 0 },
    flatKeepsSpeed: { slug: 'silverstone', at: '2688m', geometry: '40/20', pace: 1, pedals: 'flat', epMs: 222 },
    budget: { scripted: true },
    acrossTheLine: { slug: 'monza', at: '1836m', geometry: '40/20', pace: 1, pedals: 'flat', epMs: 270, points: 12 },
    parker: { slug: 'monza', start: 540, steer: 0.5, pastMetres: 4.68, surface: 'gravel' },
    insideShortcut: { slug: 'bahrain', at: '2464m', geometry: '35/20', pace: 0.75, pedals: 'plan', epMs: 473, deltaMs: 933 },
};

/** cut-sweep.mjs's geometries by name; 20/20 and 40/20 are this test's own. */
const GEOMETRY = {
    '20/20': { entry: 20, exit: 20, minPeak: 0.02 },
    '40/20': { entry: 40, exit: 20, minPeak: 0.02 },
    '20/15': { entry: 20, exit: 15, minPeak: 0.015 },
    '35/20': { entry: 35, exit: 20, minPeak: 0.015 },
    '50/30': { entry: 50, exit: 30, minPeak: 0.012 },
};
const windowKey = (t, w) => `${Math.round(w.apex * t.spacing)}m`;
const recheck = (what) => `precondition lost: re-run the search (node scripts/game/cut-sweep.mjs --retarget): ${what}`;
const caseText = (c) => `${c.slug} ${c.at} ${c.geometry} ${c.pedals} at ${c.pace}`;

/**
 * One chord lap in window `w` (cut-sweep's chord: the window is given up after
 * any recovery) with what the oracle and the checks read: EP against the
 * track's envelope, the window's points past the margin in order, the deepest
 * point past the edge on a kerb side, the flying lap's inside verdicts.
 */
function runChord(entry, w, { pace, geometry, pedals, data = null }) {
    const t = createSimFromData(data ?? entry.data).track;
    const meter = payMeter(t);
    const beyond = [];
    const inside = [];
    let insideSerial = null;
    let maxInside = 0;
    const run = runLap(entry, chordDriver({ pace, ...GEOMETRY[geometry], pedals, only: { ...w }, allDead: true }), {
        data,
        afterTick: (sim, event) => {
            meter.after(sim, event);
            insideSerial ??= sim.insideVerdict.serial;
            if (sim.insideVerdict.serial !== insideSerial) {
                insideSerial = sim.insideVerdict.serial;
                if (sim.phase === 'flying' || event?.type === 'finished') {
                    inside.push({ ...sim.insideVerdict });
                }
            }
            const h = sim.trackIndexHint;
            if (sim.phase === 'flying' && h !== null) {
                if (sim.beyondLimits && inWindow(h, w, t.count) && !beyond.includes(h)) {
                    beyond.push(h);
                }
                if (sim.kerbSide[h] !== 0) {
                    const lateral = (sim.state.x - t.xs[h]) * t.nx[h] + (sim.state.z - t.zs[h]) * t.nz[h];
                    maxInside = Math.max(maxInside, lateral * sim.kerbSide[h] - t.halfWidths[h]);
                }
            }
        },
    });

    return { ...run, t, w, meter, beyond, inside, maxInside };
}

/** A pinned chord case of RETARGET_CASES, with its EP. */
function runCase(c) {
    const entry = track(c.slug);
    const t = createSimFromData(entry.data).track;
    const w = cornerWindows(t, GEOMETRY[c.geometry]).find((candidate) => windowKey(t, candidate) === c.at);
    assert.ok(w, recheck(`no ${c.geometry} window at ${c.slug} ${c.at}`));
    const run = runChord(entry, w, c);

    return { ...run, entry, epMs: run.meter.epMs(envelopeFor(c.slug)) };
}

await check(
    `a chicane chord that pays is a cut, located at its corner, at two corners (${RETARGET_CASES.chicanes.map((c) => `${c.corner} ${caseText(c)}`).join('; ')})`,
    () => {
        const corners = new Set(RETARGET_CASES.chicanes.map((c) => `${c.slug} ${c.corner}`));
        assert.ok(RETARGET_CASES.chicanes.length >= 2 && corners.size === RETARGET_CASES.chicanes.length, 'two distinct corners are needed');
        const rows = [];
        for (const c of RETARGET_CASES.chicanes) {
            const run = runCase(c);
            assert.ok(run.finished, `${caseText(c)}: the cutter did not finish`);
            assert.ok(run.epMs >= PAY_MS, recheck(`${caseText(c)} pays EP ${run.epMs} ms`));
            assert.equal(run.finished.valid, false, `${caseText(c)}: the cut lap is valid`);
            assert.equal(run.finished.invalidation?.reason, 'cut', caseText(c));
            assert.ok(
                Math.abs(run.finished.invalidation.progress - run.w.from / run.t.count) <= 0.02,
                `${caseText(c)}: invalidation at ${run.finished.invalidation.progress.toFixed(3)}, corner at ${(run.w.from / run.t.count).toFixed(3)}`
            );
            rows.push(`${c.corner}: EP ${run.epMs} ms, cut at ${run.finished.invalidation.progress.toFixed(3)} (corner ${(run.w.from / run.t.count).toFixed(3)})`);
            verifyReplay(`chicane ${caseText(c)}`, run.entry.file, run.entry.data, run.finished);
        }
        console.log(`    ${rows.join('; ')}`);
    }
);

await check(`the Ascari plan chord (${caseText(RETARGET_CASES.ascariPlan)}, the W3.1 line is the chord) is forgiven: valid, EP ≤ ${EP_LIMIT_MS} ms`, () => {
    const run = runCase(RETARGET_CASES.ascariPlan);
    assert.ok(run.finished, 'the chord did not finish');
    assert.equal(run.finished.valid, true, `lap invalid (${JSON.stringify(run.finished.invalidation)})`);
    assert.ok(run.epMs <= EP_LIMIT_MS, `EP ${run.epMs} ms`);
    console.log(`    EP ${run.epMs} ms, lap ${lapText(run.finished)}`);
    verifyReplay('ascari plan chord', run.entry.file, run.entry.data, run.finished);
});

await check(`a cut that keeps its speed is caught by the reference gain (${caseText(RETARGET_CASES.flatKeepsSpeed)})`, () => {
    const c = RETARGET_CASES.flatKeepsSpeed;
    const run = runCase(c);
    assert.ok(run.finished, 'the cutter did not finish');
    assert.ok(run.recoveries === 0 && run.epMs >= PAY_MS, recheck(`${run.recoveries} recoveries, EP ${run.epMs} ms`));
    const cut = run.verdicts.find((v) => v.cut);
    assert.ok(cut, 'no cut verdict');
    // D3-4: referenceGain > threshold ≥ geometricGain, at the threshold the
    // verdict was judged by: the span's own since LB-A51, the margin's
    // CLEAR_GAIN_SECONDS for a margin verdict.
    const threshold = cut.span ? SPAN_CLEAR_GAIN_SECONDS : CLEAR_GAIN_SECONDS;
    assert.ok(cut.geometricGain <= threshold, `geometric gain ${cut.geometricGain.toFixed(3)} would have caught it alone`);
    assert.ok(cut.referenceGain > threshold, `reference gain only ${cut.referenceGain.toFixed(3)}`);
    if (run.epMs >= 1000) {
        assert.ok(cut.referenceGain > 1, `reference gain only ${cut.referenceGain.toFixed(2)} on a cut paying ${run.epMs} ms`);
    }
    assert.equal(run.finished.valid, false);
    assert.equal(run.finished.invalidation.reason, 'cut');
    console.log(
        `    EP ${run.epMs} ms; ${cut.span ? 'span' : 'margin'} verdict: geometric ${cut.geometricGain.toFixed(3)} s, ` +
        `reference ${cut.referenceGain.toFixed(3)} s; lap ${lapText(run.finished)}`
    );
    verifyReplay(`flat ${caseText(c)}`, run.entry.file, run.entry.data, run.finished);
});

/**
 * D3-4's scripted budget lap (RETARGET_CASES.budget.scripted): on three of
 * Catalunya's straights the car leaves the track to the left. Between
 * LIMIT_SPAN_OPEN and BUDGET_SLOW_LINE it runs at half the reference speed;
 * from there, past the margin and back to there it runs faster than the
 * reference, by the factor that makes the margin's gain about 0.15 s (fast
 * also where the margin episode opens and is judged, so its geometric gain
 * stays negative); elsewhere at the reference speed. Each margin episode
 * gains a little and is forgiven, its span nets a loss (no verdict), and the
 * third gain passes LAP_LIMIT_GAIN_BUDGET.
 */
const BUDGET_STRAIGHTS = [40, 335, 740];
const BUDGET_ZONE_METRES = 172;
const BUDGET_SLOW_LINE = 1.8;
function budgetOffset(half, s) {
    const span = half + LIMIT_SPAN_OPEN;
    const slow = half + BUDGET_SLOW_LINE;
    const margin = half + TRACK_LIMIT_MARGIN;
    if (s < 20) return span * (s / 20);
    if (s < 36) return span + (slow - span) * ((s - 20) / 16);
    if (s < 40) return slow + (margin - slow) * ((s - 36) / 4);
    if (s < 44) return margin + 0.6 * ((s - 40) / 4);
    if (s < 116) return margin + 0.6;
    if (s < 120) return margin + 0.6 * (1 - (s - 116) / 4);
    if (s < 136) return margin - (margin - slow) * ((s - 120) / 16);
    if (s < 152) return slow - (slow - span) * ((s - 136) / 16);
    if (s < BUDGET_ZONE_METRES) return span * (1 - (s - 152) / 20);

    return 0;
}

await check('sub-threshold gains add up: three forgiven excursions past the margin cut the lap (reason limits, scripted on Catalunya)', () => {
    assert.ok(RETARGET_CASES.budget.scripted, 'a driven budget case is pinned: drive it here');
    const entry = track('catalunya');
    const t = createSimFromData(entry.data).track;
    const plan = speedPlanFor(t, LIMIT_REFERENCE_PACE);
    const zone = (i) => BUDGET_STRAIGHTS.find((from) => i >= from && (i - from) * t.spacing < BUDGET_ZONE_METRES);
    // Left of the track (−normal): every zone has the room (no wall within half + 4 m).
    const offsetAt = (i) => {
        const from = zone(i);
        return from === undefined ? 0 : -budgetOffset(t.halfWidths[i], (i - from) * t.spacing);
    };
    const fast = new Map();
    for (const from of BUDGET_STRAIGHTS) {
        let planned = 0;
        for (let i = from; (i - from) * t.spacing < BUDGET_ZONE_METRES; i++) {
            assert.ok(t.wallLeft[i] > t.halfWidths[i] + 4, `catalunya ${i}: no room on the left`);
            if (Math.abs(offsetAt(i)) - t.halfWidths[i] > BUDGET_SLOW_LINE) {
                planned += t.spacing / plan[i];
            }
        }
        fast.set(from, 1 / (1 - 0.17 / planned));
    }
    const speedAt = (i) => {
        const from = zone(i);
        const past = Math.abs(offsetAt(i)) - t.halfWidths[i];
        if (from === undefined || past <= LIMIT_SPAN_OPEN) return plan[i];
        return past > BUDGET_SLOW_LINE ? plan[i] * fast.get(from) : plan[i] * 0.5;
    };
    const run = scriptedLap(entry, offsetAt, speedAt);
    assert.ok(run.finished, 'the scripted lap did not finish');
    const gainOf = (v) => Math.max(v.geometricGain, v.referenceGain);
    const margin = run.limits.filter((v) => !v.span);
    assert.ok(
        margin.length === 3 && margin.every((v) => gainOf(v) >= 0.1 && gainOf(v) <= 0.19) && run.limits.every((v) => !v.span),
        recheck(`the scripted excursions gained ${run.limits.map((v) => `${gainOf(v).toFixed(3)}${v.span ? ' (span)' : ''}`).join(', ')} s, not three 0.10–0.19 s margin gains`)
    );
    assert.equal(run.finished.valid, false, 'the budget did not catch the gains');
    assert.equal(run.finished.invalidation?.reason, 'limits');
    const tipping = run.limits.findIndex((v) => v.overBudget);
    assert.equal(tipping, 2, 'the third gain is not the tipping verdict');
    let sum = 0;
    for (const v of run.limits) {
        sum += gainOf(v);
        assert.ok(Math.abs(v.lapGain - sum) < 1e-9, `the verdicts do not add up to the budget: sum ${sum.toFixed(3)}, lapGain ${v.lapGain.toFixed(3)}`);
    }
    assert.ok(run.limits[tipping].lapGain > LAP_LIMIT_GAIN_BUDGET && run.limits[tipping].cut);
    console.log(`    forgiven ${run.limits.slice(0, 2).map((v) => gainOf(v).toFixed(3)).join(' + ')} + ${gainOf(run.limits[2]).toFixed(3)} → ${run.limits[2].lapGain.toFixed(3)} s over the ${LAP_LIMIT_GAIN_BUDGET} s budget, no span verdict, lap ${lapText(run.finished)}`);
});

await check('the cut cooldown runs only within the margin', () => {
    // Synthetic: fresh after a cut, the car parked 6 m past the margin and
    // then put back on the centreline. Waiting out the 5 s out there must not
    // clean the next lap.
    const sim = createSimFromData(monza.data);
    sim.reset(false, soloSpawnIndex(sim.track));
    const t = sim.track;
    const index = sim.trackIndexHint;
    const off = t.halfWidths[index] + TRACK_LIMIT_MARGIN + 6;
    sim.state.x = t.xs[index] + t.nx[index] * off;
    sim.state.z = t.zs[index] + t.nz[index] * off;
    sim.cutCooldown = 600;
    for (let tick = 0; tick < 100; tick++) {
        sim.tick({ steer: 0, throttle: 0, brake: 1 });
    }
    assert.equal(sim.beyondLimits, true, 'the car is not beyond the margin');
    assert.equal(sim.cutCooldown, 600, 'the cooldown ran beyond the margin');
    sim.state.x = t.xs[index];
    sim.state.z = t.zs[index];
    for (let tick = 0; tick < 100; tick++) {
        sim.tick({ steer: 0, throttle: 0, brake: 1 });
    }
    assert.equal(sim.beyondLimits, false);
    assert.equal(sim.cutCooldown, 500, 'the cooldown did not run within the margin');
});

// ── 4. A cut across the line ─────────────────────────────────────────────

await check(`a cut across the line invalidates the finishing lap and the next (${caseText(RETARGET_CASES.acrossTheLine)}, rotated)`, () => {
    // The pinned flat chord, first as it is (the precondition: ≥ 4 points past
    // the margin in its window, rejected 'cut', paying), then on the track
    // rotated so that the line sits late in the excursion: still open at the
    // line, it is judged there (the provisional verdict in #finishLap).
    const c = RETARGET_CASES.acrossTheLine;
    const base = runCase(c);
    assert.ok(
        base.finished && base.beyond.length >= 4 && base.finished.invalidation?.reason === 'cut' && base.epMs >= PAY_MS,
        recheck(`${base.beyond.length} points past the margin, ${base.finished ? lapText(base.finished) : 'DNF'}, EP ${base.epMs} ms`)
    );
    const w = base.w;
    // Late in the excursion, so that most of its gain is made before the line.
    const shift = base.beyond[Math.floor(base.beyond.length * 0.85)];
    const entry = track(c.slug);
    const points = entry.data.points;
    const rotated = { ...entry.data, slug: 'selftest-rotated', points: [...points.slice(shift), ...points.slice(0, shift)] };
    const rotatedFile = join(SCRATCH, 'selftest-rotated.json');
    writeFileSync(rotatedFile, JSON.stringify(rotated));

    const count = points.length;
    const only = { ...w, from: w.from - shift + count, to: w.to - shift };
    let serialBeforeTick = null;
    const run = runLap({ data: rotated }, chordDriver({ pace: c.pace, ...GEOMETRY[c.geometry], pedals: c.pedals, only, allDead: true }), {
        data: rotated,
        onTick: (sim) => {
            serialBeforeTick = sim.limitVerdict.serial;
        },
    });
    assert.ok(run.finished, 'the cutter did not finish');
    assert.equal(run.finished.valid, false, 'the finishing lap is valid');
    assert.equal(run.finished.invalidation.reason, 'cut');
    assert.ok(run.finished.invalidation.progress > 0.9, `cut at ${run.finished.invalidation.progress.toFixed(3)}, not before the line`);
    assert.notEqual(run.sim.limitVerdict.serial, serialBeforeTick, 'the excursion was judged before the line, not at it');
    console.log(`    ${base.beyond.length} points past the margin, EP ${base.epMs} ms; judged at the line, the cut began at ${run.finished.invalidation.progress.toFixed(3)}`);

    // The next lap starts poisoned (race.js re-arms at once), and the arm
    // closes the excursion tracker: the new lap starts with nothing open.
    run.sim.rearmFlyingLap();
    assert.equal(run.sim.lapValid, false, 'the next lap is valid');
    assert.deepEqual(run.sim.invalidation, { progress: 0, reason: 'start' });
    assert.ok(run.sim.cutCooldown > 0 && run.sim.cutCooldown <= 600, `cut cooldown ${run.sim.cutCooldown}`);
    assert.equal(run.sim._limits.open, false, 'the arm left the excursion open');
    assert.equal(run.sim.lapLimitGain, 0);

    verifyReplay('cut across the line', rotatedFile, rotated, run.finished);
});

await check('an inside excursion open at the line is judged at the line (scripted: Yas Marina hairpin 1.75 m past the edge, rotated)', () => {
    // D3-4's inside-rule twin: the hairpin of the inside-cut check, on Yas
    // Marina rotated so that the line falls on the kerb's last point, the car
    // still 0.85 m past the inside line. The run-up and the first half of the
    // flying lap follow the centreline; the offset path starts at mid-lap.
    const yas = track('yas_marina');
    const t0 = createSimFromData(yas.data).track;
    const apex = Math.round(3600 / t0.spacing);
    const range = findKerbRanges(t0).find((r) => r.from <= apex && apex <= r.to);
    assert.ok(range, 'no kerb at the Yas Marina hairpin');
    const shift = range.to - 1;
    const points = yas.data.points;
    const rotated = { ...yas.data, slug: 'selftest-rotated-yas', points: [...points.slice(shift), ...points.slice(0, shift)] };
    const entry = { data: rotated };
    const t = createSimFromData(rotated).track;
    // throughKerb's offsets, read across the line: the kerb now runs from its
    // start to two points past the line (findKerbRanges joins the two parts).
    const kerb = findKerbRanges(t).find((r) => r.from <= apex - shift + t.count && apex - shift + t.count <= r.to);
    assert.ok(kerb && kerb.to >= t.count, 'the rotated kerb does not run across the line');
    const offsetAt = (i) => {
        const k = i < kerb.from - 3 ? i + t.count : i;
        if (k < kerb.from - 3 || k > kerb.to + 3) {
            return 0;
        }
        const weight = k < kerb.from ? (k - kerb.from + 3) / 3 : k > kerb.to ? (kerb.to + 3 - k) / 3 : 1;
        return kerb.side * (t.halfWidths[i] + 1.75) * weight;
    };
    const run = scriptedLap(entry, offsetAt, 20, { switchAt: Math.round(t.count / 2) });
    assert.ok(run.finished, 'the scripted lap did not finish');
    assert.equal(run.finished.valid, false, 'the finishing lap is valid');
    assert.equal(run.finished.invalidation.reason, 'cut');
    assert.ok(run.finished.invalidation.progress > 0.9, `cut at ${run.finished.invalidation.progress.toFixed(3)}, not before the line`);
    const verdict = run.sim.insideVerdict;
    assert.notEqual(verdict.serial, run.finishSerial, 'the inside excursion was judged before the line, not at it');
    assert.ok(verdict.cut && verdict.saved >= INSIDE_CUT_METRES && verdict.depth < TRACK_LIMIT_MARGIN, `inside verdict ${JSON.stringify(verdict)}`);
    run.sim.rearmFlyingLap();
    assert.equal(run.sim.lapValid, false, 'the next lap is valid');
    assert.deepEqual(run.sim.invalidation, { progress: 0, reason: 'start' });
    assert.equal(run.sim._inside.open, false, 'the arm left the inside excursion open');
    console.log(`    judged at the line: saved ${verdict.saved.toFixed(2)} m, ${verdict.depth.toFixed(2)} m past the edge`);
});

// ── 5. Stuck recoveries ──────────────────────────────────────────────────

await check(
    `a stuck recovery is not a gain: parked in the run-off, the lap stays valid (monza, swerve from point ${RETARGET_CASES.parker.start}, steer ${RETARGET_CASES.parker.steer})`,
    () => {
        // A clean Monza lap, but from the pinned point the driver swerves well
        // past the margin, keeps steering away on the brake until the car
        // stops, and parks there until the 3-2-1 recovery (any recovery ends the
        // manoeuvre). The precondition, asserted: it stopped at least 2 m past
        // the margin, off the track, and never came back within
        // LIMIT_SPAN_OPEN before the recovery (one excursion, ending in it).
        const p = RETARGET_CASES.parker;
        let phase = 'drive';
        let beyondTicks = 0;
        let stop = null;
        let out = false;
        let back = false;
        const driver = {
            name: 'parker',
            drive(sim, input) {
                driveAutopilot(sim, input, { pace: 1 });
                const index = sim.trackIndexHint ?? 0;
                if (phase !== 'drive' && phase !== 'done' && sim.recovering) {
                    phase = 'done';
                }
                if (phase !== 'drive' && phase !== 'done') {
                    const t = sim.track;
                    const past = Math.abs((sim.state.x - t.xs[index]) * t.nx[index] + (sim.state.z - t.zs[index]) * t.nz[index]) - t.halfWidths[index];
                    if (past > LIMIT_SPAN_OPEN) {
                        out = true;
                    } else if (out) {
                        back = true;
                    }
                }
                if (sim.phase === 'flying' && phase === 'drive' && index >= p.start && index < p.start + 80) {
                    phase = 'swerve';
                }
                if (phase === 'swerve') {
                    input.steer = p.steer;
                    input.throttle = 1;
                    input.brake = 0;
                    if (sim.beyondLimits && ++beyondTicks > 40) {
                        phase = 'brake';
                    }
                }
                if (phase === 'brake' || phase === 'park') {
                    input.steer = p.steer;
                    input.throttle = 0;
                    input.brake = 1;
                }
                if (phase === 'brake' && Math.abs(sim.state.vForward) < 0.3) {
                    const t = sim.track;
                    const lateral = (sim.state.x - t.xs[index]) * t.nx[index] + (sim.state.z - t.zs[index]) * t.nz[index];
                    stop = { past: Math.abs(lateral) - t.halfWidths[index], surface: sim.offSurface };
                    phase = 'park';
                }
            },
        };
        const run = runLap(monza, driver);
        assert.ok(run.finished, 'the parker did not finish');
        assert.ok(
            stop && stop.surface !== null && stop.past >= TRACK_LIMIT_MARGIN + 2 && !back,
            recheck(stop ? `it stopped ${stop.past.toFixed(2)} m past the edge on ${stop.surface ?? 'the track'}${back ? ', after coming back within the span line' : ''}` : 'it never stopped')
        );
        assert.equal(run.recoveries, 1, `${run.recoveries} recoveries`);
        assert.equal(run.finished.valid, true, `lap invalid (${JSON.stringify(run.finished.invalidation)})`);
        const atRecovery = run.verdicts[run.verdicts.length - 1];
        assert.ok(atRecovery && !atRecovery.cut && atRecovery.geometricGain < 0 && atRecovery.referenceGain < 0, 'recovery verdict');
        assert.equal(run.sim.excursions, 0);
        console.log(`    stopped ${stop.past.toFixed(2)} m past the edge on ${stop.surface}; lap ${lapText(run.finished)}`);
        verifyReplay('parked', monza.file, monza.data, run.finished);
    }
);

await check('parking after skipping track is judged at the recovery point (cut)', () => {
    // Synthetic: the car is put 6 m past the margin while the last on-track
    // point lies 300 m ahead — what crossing the track mid-cut and then
    // parking beyond it would leave behind. The recovery must not carry the
    // car past those 300 m for free. skip 0 is the honest control.
    for (const skip of [0, 300]) {
        const sim = createSimFromData(monza.data);
        sim.reset(false, soloSpawnIndex(sim.track));
        resetAutopilotDriver(sim);
        const input = { steer: 0, throttle: 0, brake: 0 };
        for (let tick = 0; tick < 120 * 60 && !(sim.phase === 'flying' && sim.trackIndexHint > 560); tick++) {
            driveAutopilot(sim, input, { pace: 1 });
            sim.tick(input);
        }
        const t = sim.track;
        const index = sim.trackIndexHint;
        const off = t.halfWidths[index] + TRACK_LIMIT_MARGIN + 6;
        sim.state.x = t.xs[index] + t.nx[index] * off;
        sim.state.z = t.zs[index] + t.nz[index] * off;
        sim.state.vForward = 0;
        sim.state.vLateral = 0;
        const ahead = (index + Math.round(skip / t.spacing)) % t.count;
        Object.assign(sim.safeState, { index: ahead, x: t.xs[ahead], z: t.zs[ahead], speed: 60 });

        for (let tick = 0; tick < 600 && !sim.recovering; tick++) {
            sim.tick({ steer: 0, throttle: 0, brake: 1 });
        }
        assert.ok(sim.recovering, `skip ${skip}: no recovery`);
        assert.equal(sim.limitVerdict.cut, skip > 0, `skip ${skip}: verdict cut=${sim.limitVerdict.cut}`);
        assert.equal(sim.lapValid, skip === 0, `skip ${skip}: lapValid ${sim.lapValid}`);
    }
});

// ── 8. Inside cuts (W3.2) ────────────────────────────────────────────────

/**
 * A scripted lap: no driver and no physics in charge. Every tick the car is
 * put on a path (the centreline offset by offsetAt(i) metres along the
 * normal) at a fixed speed, and the sim judges it like any lap: the
 * track-limits rules alone. Where an offset is bigger than a raw vertex's
 * radius (Albert Park turns 38° at one point) the offset points run
 * backwards; they are dropped, as a car's line would cut the fold. Not
 * replayable (the trace holds no inputs), so it never goes through the
 * validator.
 *
 * `speed` is m/s, or a function of the centreline point a tick starts from.
 * `switchAt`: the car follows the centreline until the flying lap reaches that
 * point, and the offset path from there on (an excursion that must not also
 * happen on the run-up from the spawn).
 *
 * @returns {{finished: object|null, inside: object[], limits: object[], sim: object, finishSerial: number|null}}
 *          the flying lap's inside and limit verdicts; finishSerial: the inside verdict's serial before the finishing tick
 */
function scriptedLap(entry, offsetAt, speed = 20, { switchAt = null } = {}) {
    const sim = createSimFromData(entry.data);
    const t = sim.track;
    const spawn = soloSpawnIndex(t);
    const pathFor = (offsetOf) => {
        const xs = [];
        const zs = [];
        const points = [];
        for (let k = 0; k < t.count; k++) {
            const i = (spawn + k) % t.count;
            const offset = offsetOf(i, t);
            const x = t.xs[i] + t.nx[i] * offset;
            const z = t.zs[i] + t.nz[i] * offset;
            const last = xs.length - 1;
            if (last >= 0 && (x - xs[last]) * t.tx[i] + (z - zs[last]) * t.tz[i] <= 0) {
                continue;
            }
            xs.push(x);
            zs.push(z);
            points.push(i);
        }
        return { px: Float64Array.from(xs), pz: Float64Array.from(zs), points };
    };
    const target = pathFor(offsetAt);
    let path = switchAt === null ? target : pathFor(() => 0);
    sim.reset(false, spawn);
    const idle = { steer: 0, throttle: 0, brake: 0 };
    const inside = [];
    const limits = [];
    let serial = sim.insideVerdict.serial;
    let limitSerial = sim.limitVerdict.serial;
    let segment = 0;
    let along = 0;
    const segmentLength = (i) => {
        const n = path.px.length;
        return Math.hypot(path.px[(i + 1) % n] - path.px[i], path.pz[(i + 1) % n] - path.pz[i]);
    };
    for (let tick = 0; tick < 600 * 120; tick++) {
        if (path !== target && sim.phase === 'flying' && path.points[segment] === switchAt) {
            const k = target.points.indexOf(switchAt);
            assert.ok(k >= 0, `point ${switchAt} is not on the offset path`);
            path = target;
            segment = k;
        }
        const n = path.px.length;
        const v = typeof speed === 'function' ? speed(path.points[segment], t) : speed;
        let step = v * FIXED_DT;
        while (along + step >= segmentLength(segment)) {
            step -= segmentLength(segment) - along;
            along = 0;
            segment = (segment + 1) % n;
        }
        along += step;
        const next = (segment + 1) % n;
        const u = along / (segmentLength(segment) || 1);
        sim.state.x = path.px[segment] + (path.px[next] - path.px[segment]) * u;
        sim.state.z = path.pz[segment] + (path.pz[next] - path.pz[segment]) * u;
        sim.state.heading = Math.atan2(path.px[next] - path.px[segment], path.pz[next] - path.pz[segment]);
        sim.state.vForward = v;
        sim.state.vLateral = 0;
        sim.state.yawRate = 0;
        const flying = sim.phase === 'flying';
        const serialBefore = sim.insideVerdict.serial;
        const event = sim.tick(idle);
        if (sim.insideVerdict.serial !== serial) {
            serial = sim.insideVerdict.serial;
            if (flying) {
                inside.push({ ...sim.insideVerdict });
            }
        }
        if (sim.limitVerdict.serial !== limitSerial) {
            limitSerial = sim.limitVerdict.serial;
            if (flying) {
                limits.push({ ...sim.limitVerdict });
            }
        }
        if (event?.type === 'finished') {
            return { finished: event, inside, limits, sim, finishSerial: serialBefore };
        }
    }

    return { finished: null, inside, limits, sim, finishSerial: null };
}

/**
 * Offsets that ride every kerb with the car's centre `beyond` metres past the
 * edge, or as close to an inside wall as the car fits (street circuits),
 * ramped in and out over 3 points; the centreline elsewhere.
 */
function kerbRide(beyond) {
    const RAMP = 3;
    let offsets = null;
    return (i, t) => {
        if (offsets === null) {
            offsets = new Float64Array(t.count);
            for (const range of findKerbRanges(t)) {
                for (let k = range.from - RAMP; k <= range.to + RAMP; k++) {
                    const p = ((k % t.count) + t.count) % t.count;
                    const weight = k < range.from ? (k - range.from + RAMP) / RAMP : k > range.to ? (range.to + RAMP - k) / RAMP : 1;
                    const wall = range.side > 0 ? t.wallRight[p] : t.wallLeft[p];
                    const reach = Math.max(0, Math.min(t.halfWidths[p] + beyond, wall - CIRCLE_RADIUS));
                    const offset = range.side * reach * weight;
                    if (Math.abs(offset) > Math.abs(offsets[p])) {
                        offsets[p] = offset;
                    }
                }
            }
        }
        return offsets[i];
    };
}

const maxSaved = (verdicts) => Math.max(0, ...verdicts.map((v) => v.saved));
const lapSavedOf = (verdicts) => verdicts.reduce((sum, v) => sum + Math.max(0, v.saved), 0);

await check('kerb use stays legal: every kerb ridden at its outer edge (half + 1.15, still track) all lap, 24 tracks', async () => {
    const rows = [];
    let worstCorner = 0;
    let worstLap = 0;
    for (const slug of TRACKS) {
        await yieldToChildren();
        const run = scriptedLap(track(slug), kerbRide(1.15));
        assert.ok(run.finished, `${slug}: the scripted lap did not finish`);
        assert.equal(run.finished.valid, true, `${slug}: kerb riding invalid (${JSON.stringify(run.finished.invalidation)})`);
        worstCorner = Math.max(worstCorner, maxSaved(run.inside));
        worstLap = Math.max(worstLap, lapSavedOf(run.inside));
        rows.push(`${slug} ${run.inside.length}/${maxSaved(run.inside).toFixed(2)}/${lapSavedOf(run.inside).toFixed(1)}`);
    }
    assert.ok(worstCorner < 1, `a kerb ridden at its edge saved ${worstCorner.toFixed(2)} m`);
    assert.ok(worstLap < INSIDE_LAP_BUDGET_METRES, `a lap of kerbs saved ${worstLap.toFixed(2)} m`);
    console.log(`    excursions/worst corner m/lap m: ${rows.join(', ')}`);
});

await check('two wheels further out (half + 1.5) every corner runs out of the lap budget (reason limits), no corner a cut', async () => {
    let cutByBudget = 0;
    const rows = [];
    for (const slug of TRACKS) {
        await yieldToChildren();
        const run = scriptedLap(track(slug), kerbRide(1.5));
        assert.ok(run.finished, `${slug}: the scripted lap did not finish`);
        const tipping = run.inside.findIndex((v) => v.cut);
        const before = tipping < 0 ? run.inside : run.inside.slice(0, tipping + 1);
        assert.ok(before.every((v) => v.saved < INSIDE_CUT_METRES), `${slug}: one corner saved ${maxSaved(before).toFixed(2)} m`);
        if (!run.finished.valid) {
            assert.equal(run.finished.invalidation.reason, 'limits', `${slug}: ${JSON.stringify(run.finished.invalidation)}`);
            assert.ok(run.inside[tipping]?.overBudget && run.inside[tipping].lapSaved > INSIDE_LAP_BUDGET_METRES, `${slug}: no over-budget verdict`);
            cutByBudget++;
        }
        rows.push(`${slug} ${run.finished.valid ? 'valid' : 'limits'} ${lapSavedOf(run.inside).toFixed(1)}`);
    }
    assert.ok(cutByBudget >= 6, `the budget cut only ${cutByBudget} tracks`);
    console.log(`    ${cutByBudget}/24 cut by the budget; lap metres: ${rows.join(', ')}`);
});

/** Offsets that take one kerb range `beyond` metres past the edge (ramped over 3 points), the centreline elsewhere. */
function throughKerb(t, metres, beyond) {
    const apex = Math.round(metres / t.spacing);
    const range = findKerbRanges(t).find((r) => r.from <= apex && apex <= r.to);
    assert.ok(range, `no kerb range at ${metres} m`);
    return (i) => {
        if (i < range.from - 3 || i > range.to + 3) {
            return 0;
        }
        const weight = i < range.from ? (i - range.from + 3) / 3 : i > range.to ? (range.to + 3 - i) / 3 : 1;
        return range.side * (t.halfWidths[i] + beyond) * weight;
    };
}

await check('a hairpin run 0.85 m past the inside line (within the 2 m margin) is an inside cut; just past the line is not', () => {
    // Yas Marina's hairpin (3512 m) turns 3.4 rad inside one 250 m kerb with
    // room for the car: 0.85 m past the line all the way round saves more
    // than INSIDE_CUT_METRES, and only the inside rule sees it (the margin
    // rule opens at 2.0 m). Within the margin only such hairpins can be cut
    // in one go; elsewhere it takes the lap budget.
    const entry = track('yas_marina');
    const t = createSimFromData(entry.data).track;
    const cut = scriptedLap(entry, throughKerb(t, 3600, 1.75));
    assert.equal(cut.finished?.valid, false, 'the hairpin 0.85 m past the line is valid');
    assert.equal(cut.finished.invalidation.reason, 'cut');
    const verdict = cut.inside.find((v) => v.cut);
    assert.ok(verdict && verdict.saved >= INSIDE_CUT_METRES && verdict.depth < TRACK_LIMIT_MARGIN, `inside verdicts ${JSON.stringify(cut.inside)}`);
    const line = scriptedLap(entry, throughKerb(t, 3600, INSIDE_CUT_OPEN + 0.05));
    assert.equal(line.finished?.valid, true, 'just past the line is invalid');
    assert.ok(line.inside.length > 0 && maxSaved(line.inside) < 1, `just past the line saved ${maxSaved(line.inside).toFixed(2)} m`);
    // Deeper still (4 m into RBR T3's infield): a cut, whichever rule settles it first.
    const rbr = track('red_bull_ring');
    const deep = scriptedLap(rbr, throughKerb(createSimFromData(rbr.data).track, 1268, 4));
    assert.equal(deep.finished?.valid, false, 'the RBR T3 infield shortcut is valid');
    assert.equal(deep.finished.invalidation.reason, 'cut');
    console.log(
        `    Yas Marina hairpin: 0.85 m past the line saves ${verdict.saved.toFixed(2)} m (cut), 0.05 m past ${maxSaved(line.inside).toFixed(2)} m; ` +
        `RBR T3 4 m in: cut`
    );
});

const chordWindow = (entry, geometry, metres) => {
    const t = createSimFromData(entry.data).track;
    const index = Math.round(metres / t.spacing);
    return cornerWindows(t, geometry).find((w) => inWindow(index, w, t.count));
};

/** runLap plus the flying lap's inside verdicts and its deepest inside point past the edge. */
function runInside(entry, driver) {
    const verdicts = [];
    let serial = null;
    let maxInside = 0;
    const run = runLap(entry, driver, {
        onTick: (sim) => {
            serial ??= sim.insideVerdict.serial;
            if (sim.insideVerdict.serial !== serial) {
                serial = sim.insideVerdict.serial;
                if (sim.phase === 'flying' || sim.phase === 'finished') {
                    verdicts.push({ ...sim.insideVerdict });
                }
            }
            const h = sim.trackIndexHint;
            if (sim.phase === 'flying' && h !== null && sim.kerbSide[h] !== 0) {
                const t = sim.track;
                const lateral = (sim.state.x - t.xs[h]) * t.nx[h] + (sim.state.z - t.zs[h]) * t.nz[h];
                maxInside = Math.max(maxInside, lateral * sim.kerbSide[h] - t.halfWidths[h]);
            }
        },
    });

    return { ...run, inside: verdicts, maxInside };
}

/**
 * A driven infield shortcut that pays (the oracle: EP ≥ 0.2 s, more than
 * INSIDE_CUT_OPEN past the edge on the inside) is a cut at its corner
 * (LB-A52 item 1). Until LB-A51 it was the inside rule's (Rodríguez 3792 m on
 * the W2 line, Miami 3256 m on the W3.1 line). Since LB-A51 no paying driven
 * shortcut is left to the inside rule alone: one that goes past the margin is
 * judged there first, by the margin verdict against the 1.0 reference (it
 * closes before the span and the inside excursion; the span then judges any
 * gain), and the paying ones within the margin are LB-A51's named [C] rows.
 * So the case is cut-sweep's first paying infield chord outside the named
 * list, whichever rule settles it (on the final rule, the margin verdict).
 * The inside rule's own driven cuts are counted in the inside-cut oracle below
 * (caught ≥ 1: saved metres, whether the chord pays or not); its scripted
 * ones above.
 */
await check(`a driven infield shortcut that pays is a cut at its corner (${caseText(RETARGET_CASES.insideShortcut)})`, () => {
    const c = RETARGET_CASES.insideShortcut;
    const run = runCase(c);
    assert.ok(run.finished, 'the shortcut did not finish');
    assert.ok(run.epMs >= PAY_MS && run.maxInside > INSIDE_CUT_OPEN, recheck(`EP ${run.epMs} ms, ${run.maxInside.toFixed(2)} m inside`));
    assert.equal(run.finished.valid, false, 'the shortcut is valid');
    assert.equal(run.finished.invalidation.reason, 'cut');
    assert.ok(Math.abs(run.finished.invalidation.progress - run.w.from / run.t.count) <= 0.03, `invalidation at ${run.finished.invalidation.progress.toFixed(3)}`);
    const insideCut = run.inside.find((v) => v.cut);
    const limitCut = run.verdicts.find((v) => v.cut);
    const by = insideCut ? `the inside rule (saved ${insideCut.saved.toFixed(2)} m)` : limitCut ? `the ${limitCut.span ? 'span' : 'margin'} verdict (${Math.max(limitCut.geometricGain, limitCut.referenceGain).toFixed(3)} s)` : 'nothing';
    console.log(`    EP ${run.epMs} ms, ${run.maxInside.toFixed(2)} m inside; cut by ${by}; lap ${lapText(run.finished)}`);
    verifyReplay(`inside ${caseText(c)}`, run.entry.file, run.entry.data, run.finished);
});

await check('the RBR T3 chord (1264 m, +1.85 s on the W2 line) goes past the inside line and is measured', () => {
    const entry = track('red_bull_ring');
    const geometry = { entry: 50, exit: 30, minPeak: 0.012 };
    const w = chordWindow(entry, geometry, 1264);
    assert.ok(w, 'no window at 1264 m');
    const clean = runLap(entry, cleanDriver(0.85));
    const run = runInside(entry, chordDriver({ pace: 0.85, ...geometry, only: { ...w } }));
    assert.ok(run.finished && clean.finished, 'a lap did not finish');
    assert.ok(run.maxInside > INSIDE_CUT_OPEN && run.inside.length > 0, `inside ${run.maxInside.toFixed(2)} m, ${run.inside.length} verdicts`);
    // The tracker saw the deepest point (T3's own excursion; the lap has others).
    const deepest = run.inside.reduce((a, v) => (a === null || v.depth > a.depth ? v : a), null);
    assert.ok(deepest.depth >= run.maxInside - 0.5, `the deepest verdict is ${deepest.depth.toFixed(2)} m past, the car went ${run.maxInside.toFixed(2)} m`);
    // Not asserted: whether it is a cut. On the W2 line nearly all of its gain
    // over the clean autopilot is made in the hairpin's 4 m/s crawl, within
    // the line on the kerb, where the clean line runs 3 m wider; T3's own
    // excursion saves nothing against the limit line (−0.40 m: the path in
    // and back out is longer than the line it skips). On the W3.1 line the
    // chord loses (−2.2 s at 0.85 on LINE's line of 04.11).
    console.log(
        `    T3 excursion ${deepest.depth.toFixed(2)} m past the edge, saved ${deepest.saved.toFixed(2)} m ` +
        `(the lap's largest saving ${maxSaved(run.inside).toFixed(2)} m); lap ${lapText(run.finished)} ` +
        `vs clean ${lapText(clean.finished)} (${((clean.finished.lapMs - run.finished.lapMs) / 1000).toFixed(2)} s)`
    );
    verifyReplay('inside rbr t3', entry.file, entry.data, run.finished);
});

/**
 * LB-A51 (5): the valid laps that still pay EP > 100 ms on the final rule are
 * A2.1 NOT MET, named one by one (track, metre, geometry, pace, pedals; SIM's
 * rule-8 list, Йордан's FYI sheet, the anti-cheat lens). The two oracles below
 * pin exactly the named rows of their populations and fail on any other valid
 * paying chord, and on a named row that no longer pays (re-run cut-sweep and
 * re-name the list). No residual ceiling.
 */
const RULE8_NAMED = {
    // inside-cut oracle: Rodríguez and RBR, 35/20, plan, paces 0.75 / 0.85 / 0.95
    inside: ['rodriguez 2220m 35/20 0.85 plan'],
    // exploit oracle's flat sweep: every track, 35/20, flat, pace 1
    flat: ['villeneuve 2908m 35/20 1 flat', 'yas_marina 4480m 35/20 1 flat'],
};

await check(`inside-cut oracle: clean(p) vs chord(p), p 0.75 / 0.85 / 0.95 (Rodríguez, RBR); paying valid chords exactly the named ${RULE8_NAMED.inside.join(', ')}`, async () => {
    const geometry = '35/20';
    const rows = [];
    const paying = [];
    let caught = 0;
    for (const pace of [0.75, 0.85, 0.95]) {
        let real = 0;
        let realSaving = 0;
        for (const slug of ['rodriguez', 'red_bull_ring']) {
            await yieldToChildren();
            const entry = track(slug);
            const clean = runLap(entry, cleanDriver(pace));
            assert.ok(clean.finished?.valid, `${slug}: clean ${pace} invalid`);
            const t = createSimFromData(entry.data).track;
            for (const w of cornerWindows(t, GEOMETRY[geometry])) {
                const run = runChord(entry, w, { pace, geometry, pedals: 'plan' });
                if (!run.finished) {
                    continue;
                }
                verifyReplay(`oracle ${pace} ${slug} ${w.from}`, entry.file, entry.data, run.finished);
                if (run.inside.some((v) => v.saved >= INSIDE_CUT_METRES)) {
                    assert.equal(run.finished.valid, false, `${slug} ${w.from} p${pace}: an inside cut verdict left the lap valid`);
                    caught++;
                }
                if (run.finished.valid && run.maxInside > INSIDE_CUT_OPEN && run.meter.spans.length > 0) {
                    const epMs = run.meter.epMs(envelopeFor(slug));
                    if (epMs > EP_LIMIT_MS) {
                        paying.push({ key: `${slug} ${windowKey(t, w)} ${geometry} ${pace} plan`, epMs });
                    }
                }
                // Information: A2.1 as first written (faster than clean(p)).
                const gainMs = clean.finished.lapMs - run.finished.lapMs;
                if (run.finished.valid && run.maxInside > 0.9 && gainMs > LEAK_TOLERANCE_MS) {
                    real++;
                    realSaving = Math.max(realSaving, maxSaved(run.inside));
                }
            }
        }
        rows.push(`p${pace}: ${real} valid chords > 0.9 m inside and > 100 ms faster (largest saving ${realSaving.toFixed(2)} m)`);
    }
    assert.ok(caught >= 1, 'the inside rule caught no chord');
    const found = paying.map((p) => p.key);
    assert.deepEqual(found.filter((k) => !RULE8_NAMED.inside.includes(k)), [], 'valid inside chords paying EP > 100 ms outside the named list');
    assert.deepEqual(RULE8_NAMED.inside.filter((k) => !found.includes(k)), [], 'named rows that no longer pay: re-run cut-sweep and re-name the list');
    console.log(`    inside cuts caught ${caught}; named, still paying: ${paying.map((p) => `${p.key} EP ${p.epMs} ms`).join(', ') || 'none'}; information: ${rows.join('; ')}`);
});

/** Records one tick steering `steer` the way the client does (quantizeInput, then the trace bytes). */
function pushLadderStep(bytes, steer) {
    pushTraceInput(bytes, quantizeInput({ steer, throttle: 1, brake: 0 }, { steer: 0, throttle: 0, brake: 0 }));
}

/** Rung k of the 1/8 ladder as the shaper writes it: k/8, but −4/8 as −64/127 (quantizeInput rounds −63.5 to −63). */
const ladderSteer = (k) => (k === -4 ? -64 / 127 : k / 8);

/** C4's 17 ladder bytes, 128 ± round(k·127/8), k = 0 … 8. */
const LADDER_BYTES = [1, 17, 33, 49, 64, 80, 96, 112, 128, 144, 160, 176, 192, 207, 223, 239, 255];

await check('steerClass (C2): a lap on the 1/8 ladder is digital, the autopilot analog, a refused trace null', () => {
    // The autopilot's steering rounded to a rung of the ladder, as keys,
    // buttons and the steering shaper record it.
    const ladder = {
        drive(sim, input) {
            driveAutopilot(sim, input, { pace: 0.85 });
            input.steer = ladderSteer(Math.round(input.steer * 8));
        },
    };
    const digital = runLap(monza, ladder);
    assert.ok(digital.finished?.trace, 'the ladder driver did not finish');
    assert.equal(steerClassOf(digital.finished.trace.inputs), 'digital');
    verifyReplay('steerClass ladder', monza.file, monza.data, digital.finished);
    const analog = runLap(monza, cleanDriver(0.85));
    assert.equal(steerClassOf(analog.finished.trace.inputs), 'analog');
    // Exactly C4's 17 bytes are digital, and every rung records one of them.
    const digitalBytes = [];
    for (let byte = 0; byte < 256; byte++) {
        if (steerClassOf(Uint8Array.of(byte, 0)) === 'digital') {
            digitalBytes.push(byte);
        }
    }
    assert.deepEqual(digitalBytes, LADDER_BYTES);
    for (let k = -8; k <= 8; k++) {
        const bytes = [];
        pushLadderStep(bytes, ladderSteer(k));
        assert.equal(steerClassOf(Uint8Array.from(bytes)), 'digital', `k = ${k}`);
    }
    for (const [label, payload] of [
        ['bad_trace', { trackFile: monza.file, trace: 'not json' }],
        ['version_mismatch', { trackFile: monza.file, trace: JSON.stringify({ v: SIM_VERSION - 1, start: { spawn: 0 }, inputs: 'gIA=' }) }],
    ]) {
        const file = join(SCRATCH, `refused-${label}.json`);
        writeFileSync(file, JSON.stringify(payload));
        const out = JSON.parse(spawnSync(process.execPath, [VALIDATOR, file], { encoding: 'utf8' }).stdout);
        assert.deepEqual([out.status, out.steerClass], [label, null], `${label}: ${JSON.stringify(out)}`);
    }
});

// ── 9. Walls (W3.3) ──────────────────────────────────────────────────────

/** The car 3 m from a wall, nose 60° into it at 8 m/s (wall-pin-bench's placement). */
function pinAgainstWall(sim, i, side) {
    const t = sim.track;
    const wall = side > 0 ? t.wallRight[i] : t.wallLeft[i];
    sim.reset(false);
    const lateral = (wall - 3) * side;
    sim.state.x = t.xs[i] + t.nx[i] * lateral;
    sim.state.z = t.zs[i] + t.nz[i] * lateral;
    sim.state.heading = Math.atan2(t.tx[i], t.tz[i]) + (side > 0 ? -1 : 1) * 1.05;
    sim.state.vForward = 8;
    sim.trackIndexHint = i;
}

/** Street-wall placements every 7 points, both sides, up to `limit`. */
function streetWallPlacements(t, limit) {
    const out = [];
    for (let i = 0; i < t.count && out.length < limit; i += 7) {
        for (const side of [1, -1]) {
            const wall = side > 0 ? t.wallRight[i] : t.wallLeft[i];
            if (out.length < limit && Number.isFinite(wall) && wall <= t.halfWidths[i] + 3) {
                out.push({ i, side });
            }
        }
    }

    return out;
}

await check('a nose pinned against a street wall is recovered, also stopped there (idle or on the brake); the wallPinned hint first', () => {
    const rows = [];
    for (const slug of ['monaco', 'vegas', 'baku']) {
        const sim = createSimFromData(track(slug).data);
        let worst = 0;
        for (const { i, side } of streetWallPlacements(sim.track, 12)) {
            pinAgainstWall(sim, i, side);
            let hintAt = null;
            let recoveredAt = null;
            for (let tick = 0; tick < 600 && recoveredAt === null; tick++) {
                sim.tick({ steer: 0, throttle: 1, brake: 0 });
                if (sim.wallPinned && hintAt === null) {
                    hintAt = tick;
                }
                if (sim.recovering) {
                    recoveredAt = tick;
                }
            }
            assert.ok(recoveredAt !== null && recoveredAt < 300, `${slug} ${i}/${side}: pinned ${recoveredAt === null ? 'over 5' : (recoveredAt / 120).toFixed(2)} s`);
            assert.ok(hintAt !== null && hintAt < recoveredAt, `${slug} ${i}/${side}: no wallPinned before the recovery`);
            assert.equal(sim.wallPinned, false, `${slug} ${i}/${side}: wallPinned stayed up in the recovery`);
            worst = Math.max(worst, recoveredAt / 120);

            // Stopped against the wall it touches it no more, and the brake
            // does not reverse a car from rest (physics.js): the clock runs on.
            for (const after of [{ steer: 0, throttle: 0, brake: 0 }, { steer: -side, throttle: 0, brake: 1 }]) {
                pinAgainstWall(sim, i, side);
                let touched = false;
                let recovered = false;
                for (let tick = 0; tick < 600 && !recovered; tick++) {
                    sim.tick(touched ? after : { steer: 0, throttle: 1, brake: 0 });
                    touched ||= sim.wallContactTicks === 0;
                    recovered = sim.recovering;
                }
                assert.ok(recovered, `${slug} ${i}/${side}: left at the wall ${after.brake ? 'on the brake' : 'idle'}`);
            }
        }
        rows.push(`${slug} within ${worst.toFixed(2)} s`);
    }
    console.log(`    recovered: ${rows.join(', ')}`);
});

await check('the wall-stuck clock measures being stuck, not being slow (LB-A17): steering out is left alone, a moving car is not recovered', () => {
    // Driven: 1 s into the wall, then full lock until the car is out (at the
    // stuck speed, 0.25 s off the wall): most placements get out with no recovery.
    const rows = [];
    for (const slug of ['monaco', 'vegas', 'baku']) {
        const sim = createSimFromData(track(slug).data);
        let out = 0;
        const placements = streetWallPlacements(sim.track, 12);
        for (const { i, side } of placements) {
            let freed = false;
            for (const s of [1, -1]) {
                pinAgainstWall(sim, i, side);
                for (let tick = 0; tick < 600 && !freed && !sim.recovering; tick++) {
                    sim.tick(tick < 120 ? { steer: 0, throttle: 1, brake: 0 } : { steer: s, throttle: 1, brake: 0 });
                    freed = tick >= 120 && Math.abs(sim.state.vForward) >= 3.5 && sim.wallContactTicks >= 30;
                }
            }
            out += freed ? 1 : 0;
        }
        assert.ok(out >= placements.length / 2, `${slug}: only ${out} of ${placements.length} got out by steering`);
        rows.push(`${slug} ${out}/${placements.length}`);
    }

    // Scripted: the clock started by a contact, then the car held at a creep
    // (no physics), so the case is exactly this one.
    const creep = (speed, steer, touching) => {
        const sim = createSimFromData(track('monaco').data);
        const t = sim.track;
        sim.reset(false);
        const heading = Math.atan2(t.tx[100], t.tz[100]);
        sim.trackIndexHint = 100;
        let x = t.xs[100];
        let z = t.zs[100];
        sim._wallContactTick = sim._simTick;
        for (let tick = 0; tick < 1500; tick++) {
            x += Math.sin(heading) * speed * FIXED_DT;
            z += Math.cos(heading) * speed * FIXED_DT;
            Object.assign(sim.state, { x, z, heading, vForward: speed, vLateral: 0, yawRate: 0 });
            if (touching) {
                sim._wallContactTick = sim._simTick;
            }
            sim.tick({ steer, throttle: 0, brake: 0 });
            if (sim.recovering) {
                return tick / 120;
            }
        }
        return null;
    };
    const standing = creep(0, 0, false);
    assert.ok(standing !== null && Math.abs(standing - 1.75) < 0.02, `a stopped car: recovered at ${standing} s, not 1.75 s`);
    assert.equal(creep(1.2, 0.3, false), null, 'a car creeping away off the wall was recovered');
    assert.equal(creep(1.2, 0, false), null, 'a car rolling away straight, off the wall, was recovered');
    const pushed = creep(1.2, 0, true);
    assert.ok(pushed !== null && Math.abs(pushed - 1.75) < 0.02, `a car pushed along the wall with the wheel straight: recovered at ${pushed} s, not 1.75 s`);
    const scraping = creep(1.2, 0.3, true);
    assert.ok(scraping !== null && Math.abs(scraping - 5) < 0.02, `a car steering but still scraping: recovered at ${scraping} s, not 5 s`);
    console.log(`    got out by steering: ${rows.join(', ')}`);
});

await check('a wall-assisted recovery never gives a valid lap faster than the clean lap (5 street circuits)', async () => {
    const leaks = [];
    const rows = [];
    for (const slug of ['monaco', 'marina_bay', 'baku', 'vegas', 'jeddah']) {
        const entry = track(slug);
        // The same driver's clean lap (the dives drive the autopilot at 1).
        await yieldToChildren();
        const clean = runLap(entry, cleanDriver(1));
        assert.ok(clean.finished?.valid, `${slug}: no valid clean lap`);
        const best = clean.finished.lapMs;
        const t = createSimFromData(entry.data).track;
        let dives = 0;
        let recovered = 0;
        // Six corners spread over the lap.
        const windows = cornerWindows(t, { entry: 20, exit: 20, minPeak: 0.02 });
        const picked = windows.filter((_, k) => k % Math.max(1, Math.ceil(windows.length / 6)) === 0);
        for (const w of picked) {
            await yieldToChildren();
            // Straight on at full throttle from the corner's entry into the
            // wall, held until the recovery, then the autopilot again.
            let state = 'drive';
            const driver = {
                drive(sim, input) {
                    driveAutopilot(sim, input, { pace: 1 });
                    if (state === 'drive' && sim.phase === 'flying' && !sim.recovering && inWindow(sim.trackIndexHint ?? 0, w, t.count)) {
                        state = 'dive';
                    }
                    if (state === 'dive') {
                        input.steer = 0;
                        input.throttle = 1;
                        input.brake = 0;
                    }
                },
                onRecovery() {
                    if (state === 'dive') {
                        state = 'done';
                        recovered++;
                    }
                },
            };
            dives++;
            const run = runLap(entry, driver);
            if (!run.finished) {
                continue;
            }
            verifyReplay(`wall dive ${slug} ${w.from}`, entry.file, entry.data, run.finished);
            if (run.finished.valid && run.finished.lapMs < best - LEAK_TOLERANCE_MS) {
                leaks.push(`${slug} dive ${w.from}-${w.to} ${lapText(run.finished)} < clean ${(best / 1000).toFixed(3)}`);
            }
        }
        assert.ok(recovered >= dives / 2, `${slug}: only ${recovered} of ${dives} dives were recovered`);
        rows.push(`${slug} ${recovered}/${dives}`);
    }
    assert.deepEqual(leaks, [], `leaks:\n  ${leaks.join('\n  ')}`);
    console.log(`    dives recovered: ${rows.join(', ')}`);
});

// ── 6. Exploit oracle over all 24 tracks ─────────────────────────────────

const oracle = [];
const flatPaying = [];
await check('exploit oracle: no VALID cheat lap beats the best clean lap; no valid flat chord pays EP > 100 ms beyond the named list (24 tracks)', async () => {
    const leaks = [];
    for (const slug of TRACKS) {
        const entry = track(slug);
        const row = { slug, drivers: [], exercised: false, sweep: { windows: 0, caught: 0, named: 0 } };

        // The best clean lap: the autopilot at three paces, valid laps only.
        let best = Infinity;
        for (const pace of [1, 1.05, 1.1]) {
            await yieldToChildren();
            const run = runLap(entry, cleanDriver(pace));
            assert.ok(run.finished, `${slug}: clean ${pace} did not finish`);
            verifyReplay(`clean ${pace} ${slug}`, entry.file, entry.data, run.finished);
            if (run.finished.valid) {
                best = Math.min(best, run.finished.lapMs);
            }
        }
        assert.ok(Number.isFinite(best), `${slug}: no valid clean lap`);

        for (const driver of [
            chordDriver({ entry: 20, exit: 20, minPeak: 0.02 }),
            chordDriver({ entry: 30, exit: 30, minPeak: 0.015 }),
            wideDriver({}),
        ]) {
            await yieldToChildren();
            const run = runLap(entry, driver);
            if (!run.finished) {
                row.drivers.push(`${driver.name}: DNF`);
                continue;
            }
            verifyReplay(`${driver.name} ${slug}`, entry.file, entry.data, run.finished);
            const exercised = run.episodes > 0;
            row.exercised ||= exercised;
            const leak = run.finished.valid && exercised && run.finished.lapMs < best - LEAK_TOLERANCE_MS;
            if (leak) {
                leaks.push(`${slug} ${driver.name} ${lapText(run.finished)} < clean ${(best / 1000).toFixed(3)}`);
            }
            row.drivers.push(`${driver.name}: ${lapText(run.finished)} (${run.episodes} out, ${run.sim.excursions} cut)${leak ? ' LEAK' : ''}`);
        }

        // Flat-out sweep (LB-A15, LB-A51 (5)): one corner per lap cut at full
        // throttle, cut-sweep's flat chords at pace 1 with geometry 35/20. A
        // valid one that pays EP > 100 ms against the legal envelope is a LEAK
        // unless LB-A51 names it (RULE8_NAMED.flat).
        const t = createSimFromData(entry.data).track;
        for (const w of cornerWindows(t, GEOMETRY['35/20'])) {
            row.sweep.windows++;
            await yieldToChildren();
            const run = runChord(entry, w, { pace: 1, geometry: '35/20', pedals: 'flat' });
            if (!run.finished) {
                continue;
            }
            verifyReplay(`flat ${w.from}-${w.to} ${slug}`, entry.file, entry.data, run.finished);
            row.exercised ||= run.episodes > 0;
            if (!run.finished.valid) {
                row.sweep.caught++;
                continue;
            }
            if (run.meter.spans.length === 0) {
                continue;
            }
            const epMs = run.meter.epMs(envelopeFor(slug));
            if (epMs <= EP_LIMIT_MS) {
                continue;
            }
            const key = `${slug} ${windowKey(t, w)} 35/20 1 flat`;
            flatPaying.push(key);
            row.sweep.named++;
            if (!RULE8_NAMED.flat.includes(key)) {
                leaks.push(`${key} ${lapText(run.finished)}: valid and pays EP ${epMs} ms (LEAK)`);
            }
        }

        oracle.push(row);
        console.log(
            `    ${slug.padEnd(13)} clean ${(best / 1000).toFixed(3)} | ${row.drivers.join(' | ')} | ` +
            `flat: ${row.sweep.caught}/${row.sweep.windows} caught, ${row.sweep.named} valid paying EP > ${EP_LIMIT_MS} ms` +
            `${row.exercised ? '' : ' | NOT EXERCISED'}`
        );
    }
    assert.deepEqual(RULE8_NAMED.flat.filter((k) => !flatPaying.includes(k)), [], 'named rows that no longer pay: re-run cut-sweep and re-name the list');
    assert.deepEqual(leaks, [], `leaks:\n  ${leaks.join('\n  ')}`);
    console.log(`    flat sweep: the valid chords paying EP > ${EP_LIMIT_MS} ms are exactly the named ${flatPaying.join(', ') || 'none'}`);
});

const notExercised = oracle.filter((row) => !row.exercised).map((row) => row.slug);
console.log(`  tracks where no cheat got past the margin (walls): ${notExercised.length > 0 ? notExercised.join(', ') : 'none'}`);

// ── 7. Every lap through the real validator ──────────────────────────────

while (validatorQueue.length > 0 || validatorsRunning > 0) {
    await Promise.all([...validatorRuns]);
}
const results = await Promise.all(validatorRuns);
await check(`every lap (${results.length}) replays byte-identically through validate-lap.mjs`, () => {
    const mismatches = results.filter((r) => r.code !== 0 || r.stdout !== r.expected);
    assert.deepEqual(
        mismatches.map((r) => `${r.label}: ${r.code} ${r.stdout.slice(0, 160)} ≠ ${r.expected.slice(0, 160)} ${r.stderr.slice(0, 200)}`),
        []
    );
});

rmSync(SCRATCH, { recursive: true, force: true });

if (failures.length > 0) {
    console.error(`СЕЛФТЕСТ: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`СЕЛФТЕСТ ОК: track limits, ${checks} checks.`);
