/**
 * Cut sweep (bench, not a test): does leaving the track pay? The A2.1 gate
 * (lead ruling LB-A12) is excursion pay against a legal envelope.
 *
 *   node scripts/game/cut-sweep.mjs [--paces=0.75,0.85,0.95,1] [--pedals=plan,flat]
 *        [--tracks=monza,spa] [--geoms=20/15,35/20,50/30] [--shard=1-of-3]
 *        [--span=1.15] [--calibration=on|off|only] [--p4] [--dump-dir=<dir>] [--rows]
 *   node scripts/game/cut-sweep.mjs --retarget
 *
 * --geoms may also name an information geometry (INFO_GEOMETRIES, e.g. 30/30):
 * never in the default set, never the gate; a run that sweeps one judges nothing.
 *
 * --retarget runs LB-A15's case searches instead (once per line or rule change,
 * see retargetSearch at the end) and prints the RETARGET_CASES block that
 * track-limits-selftest pins.
 *
 * EP (excursion pay). A span is every stretch of the flying lap where the
 * car's centre is more than --span metres past either edge, from the crossing
 * tick to the tick it is back; a span that ends in a stuck recovery is left to
 * the sim. EP = Σ max(0, T_env − T_lap) over a lap's spans: T_lap is the lap
 * clock over the span, T_env the time the legal envelope needs for the same
 * centreline metres.
 *
 * Where spans start: at the legal kerb edge, 1.15 m (sim.js counts a kerb as
 * track up to there), not at the ruling's first 0.9 m. LB-A12 rule 4 decides it
 * by the legal kerb rider, once, before SIM's rule iteration: from 0.9 m every
 * kerb rider read over 100 ms (the shipped line stays 1.35 m inside the edge, so
 * legal kerb use is faster than the envelope). --span=0.9 reads the other way.
 *
 * The legal envelope: per centreline metre, the fastest valid clean autopilot
 * lap from the solo spawn at ENVELOPE_PACES, using only samples where that
 * lap's centre stayed within --span of both edges (a forgiven off-track sample
 * is not legal speed); a metre with no such sample takes the slower of its
 * nearest on-track neighbours. Laps are timed between ticks, by interpolation:
 * a per-metre minimum of whole ticks would read 40 m/s as 60 and 70 m/s as 120.
 * --p4 adds the drafter's probe measure for comparison (whole ticks, no sample
 * filter, paces up to 1.1), with its own column; --span=0.9 --p4 on the merged
 * mirror reproduces that probe's counts.
 *
 * Population (the gate): one lap per corner window (curvature ranges with a
 * peak of at least minPeak, `entry` metres before to `exit` metres after, per
 * geometry) in which the driver steers straight at the window's exit, with
 * the autopilot's planned pedals ("plan") or throttle 1 and brake 0 ("flat",
 * a phone on the automatic throttle who does not brake); plus the riders who go
 * past the kerbs (RIDERS). Gate: 0 VALID laps with EP > 100 ms, every pace, both
 * pedal styles. REGEN's fastBotPace joins --paces at R5, once known.
 *
 * Calibration (--calibration, fixed before SIM's rule iteration): EP ≤ 100 ms
 * on every lap of the honest drivers, 24 tracks, including the autopilot at
 * paces the envelope does not hold and the legal kerb rider (kerbRideLegal: on
 * the legal edge of every kerb, never past it, so its EP is 0 by construction
 * with spans from that edge). A failed calibration leaves A2.1 FAILED until
 * the measure is fixed. The human rows need INPUT's lib/human-driver.mjs (from
 * CORE #2 on); without it they print "unavailable" and the calibration does
 * not pass. gate.ifKerbHonest is the calibration with the half + 1.15 driven
 * riders counted as honest instead of in the gate (see RIDERS).
 *
 * Information only, never a gate, per pace and pedal style:
 * - literal: valid, > 0.9 m off and > 100 ms faster than clean(pace), A2.1 as
 *   first written. Confounded until LB-A3 holds: it mostly measures clean(pace).
 * - paid / paidReal: spans past 0.9 m against clean(pace) itself (paidReal if also
 *   literal). Every paidReal row ≥ 0.5 s is listed for the anti-cheat lens.
 * - self: the inside-rule self-check, the inside verdict's saved metres over the
 *   excursion's mean speed. It reads the rule's own metric, so it cannot see a
 *   gain the rule does not measure.
 *
 * Prints a table per pace and pedal style, every row the gate counts, and, last,
 * one `BENCH {json}` line (≤ 3.5 KB: the lab suite keeps the last 4,000
 * characters). The gate counts the driven riders, not the script's rows (lead
 * ruling LB-A44 (4): the script runs a constant 20 m/s through 12 m/s hairpins,
 * no drivable lap), so gate.pass = gate.passDriven and gate.riderScript is
 * information (see kerbRideScript). --rows also prints one JSON line
 * per track; --dump-dir writes the best literal cut per track, pace and pedal
 * style as a validate-lap payload.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { CIRCLE_RADIUS } from '../../resources/js/game/collisions.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    INSIDE_CUT_OPEN,
    LIMIT_SPAN_OPEN,
    SIM_VERSION,
    TRACK_LIMIT_MARGIN,
    createSimFromData,
    curvatureRanges,
    encodeTrace,
    soloSpawnIndex,
} from '../../resources/js/game/sim.js';
import { findKerbRanges, projectOnTrack } from '../../resources/js/game/track.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FLAG_VALUE = /^[A-Za-z0-9._,/-]*$/;
const FLAGS = new Set(['paces', 'pace', 'pedals', 'tracks', 'geoms', 'shard', 'span', 'calibration', 'p4', 'dump-dir', 'rows', 'retarget']);
const flags = {};
for (const arg of process.argv.slice(2)) {
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/.exec(arg);
    if (!match || !FLAGS.has(match[1]) || !FLAG_VALUE.test(match[2] ?? '')) {
        console.error(`cut-sweep: unknown argument ${arg}`);
        process.exit(2);
    }
    flags[match[1]] = match[2] ?? true;
}

const GEOMETRIES = {
    '20/15': { entry: 20, exit: 15, minPeak: 0.015 },
    '35/20': { entry: 35, exit: 20, minPeak: 0.015 },
    '50/30': { entry: 50, exit: 30, minPeak: 0.012 },
};
/**
 * Information only (lead ruling LB-A52 item 4): track-limits-selftest's flat
 * sweep window up to SIM's step 5 (LB-A15's 30/30, swept flat at pace 1). The
 * selftest now sweeps the gate's 35/20; this keeps the old population readable
 * for the anti-cheat lens without making it gate population.
 */
const INFO_GEOMETRIES = {
    '30/30': { entry: 30, exit: 30, minPeak: 0.02 },
};
const geometryOf = (g) => (Object.hasOwn(GEOMETRIES, g) ? GEOMETRIES[g] : Object.hasOwn(INFO_GEOMETRIES, g) ? INFO_GEOMETRIES[g] : null);
const ENVELOPE_PACES = [0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.18];
const P4_ENVELOPE_PACES = [0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1];
const REAL_BEYOND = 0.9;
/** sim.js: a kerb counts as track up to half + 1.15. */
const LEGAL_KERB = 1.15;
const REAL_GAIN_MS = 100;
const EP_LIMIT_MS = 100;
const LENS_PAID_MS = 500;
const MIN_SPEED = 5;
const BENCH_LIMIT = 3500;

const paces = String(flags.paces ?? flags.pace ?? '0.75,0.85,0.95,1').split(',').map(Number);
const pedalStyles = String(flags.pedals ?? 'plan,flat').split(',');
const geoms = String(flags.geoms ?? Object.keys(GEOMETRIES).join(',')).split(',');
const spanBeyond = Number(flags.span ?? LEGAL_KERB);
const calibration = String(flags.calibration ?? 'on');
for (const g of geoms) {
    if (!geometryOf(g)) {
        console.error(`cut-sweep: unknown geometry ${g}`);
        process.exit(2);
    }
}
const informationRun = geoms.some((g) => Object.hasOwn(INFO_GEOMETRIES, g));
for (const p of pedalStyles) {
    if (p !== 'plan' && p !== 'flat') {
        console.error(`cut-sweep: unknown pedal style ${p}`);
        process.exit(2);
    }
}
if (!['on', 'off', 'only'].includes(calibration) || !(spanBeyond > 0)) {
    console.error(`cut-sweep: --calibration=on|off|only, --span=<metres>`);
    process.exit(2);
}
let slugs = flags.tracks
    ? String(flags.tracks).split(',')
    : JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
if (flags.shard) {
    const [part, of] = String(flags.shard).split('-of-').map(Number);
    slugs = slugs.filter((_, i) => i % of === part - 1);
}

// INPUT's file joins this mirror only at CORE's merge.
const human = await import('./lib/human-driver.mjs').catch(() => null);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function wrapAngle(angle) {
    let a = angle;
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;

    return a;
}

function steerAt(sim, x, z) {
    return clamp(wrapAngle(Math.atan2(x - sim.state.x, z - sim.state.z) - sim.state.heading) * 2.8 - sim.state.yawRate * 0.12, -1, 1);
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

function cornerWindows(t, { entry, exit, minPeak }) {
    const metres = (m) => Math.round(m / t.spacing);
    const windows = [];
    for (const corner of curvatureRanges(t, 0.01, metres(6))) {
        if (corner.peak < minPeak) {
            continue;
        }
        const w = { from: corner.from - metres(entry), to: corner.to + metres(exit), apex: Math.round((corner.from + corner.to) / 2) };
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

/**
 * Whole-tick clock: the clean lap's ticks over a span of centreline (its clock
 * at the first passage of each metre) minus the ticks the excursion took over
 * it; 0 when it lost time, ran backwards or crossed the line.
 */
function spanGainTicks(timeline, span, metres, ticks) {
    const from = Math.floor(span.metres);
    const to = Math.floor(metres);
    if (!(to > from) || to >= timeline.length) {
        return 0;
    }
    const gain = timeline[to] - timeline[from] - (ticks - span.ticks);

    return Number.isFinite(gain) && gain > 0 ? gain : 0;
}

/** T_env − T_lap of a span against an interpolated envelope, positive part. */
function spanGainExact(envelope, span, metres, ticks) {
    if (!(metres > span.metres)) {
        return 0;
    }
    const gain = envelopeAt(envelope, metres) - envelopeAt(envelope, span.metres) - (ticks - span.ticks);

    return gain > 0 ? gain : 0;
}

function envelopeAt(envelope, metres) {
    const m = Math.floor(metres);
    if (m + 1 >= envelope.length) {
        return envelope[envelope.length - 1];
    }

    return envelope[m] + (envelope[m + 1] - envelope[m]) * (metres - m);
}

/**
 * One lap from the solo spawn; the flying lap's excursions measured from the
 * outside. `refs.clean` (paid), `refs.envelope` (EP) and `refs.p4` (EP, the
 * drafter's probe measure) time the spans; `record` keeps what an envelope is
 * built from: the lap clock at each centreline metre, whole-tick and
 * interpolated, and which metres the car's centre spent past the span limit.
 *
 * @param {object} data the track's JSON
 * @param {(sim: object) => (input: object, tick: number) => void} makeDrive
 */
function runLap(data, makeDrive, refs = {}, record = false) {
    const sim = createSimFromData(data);
    sim.reset(false, soloSpawnIndex(sim.track));
    resetAutopilotDriver(sim);
    const drive = makeDrive(sim);
    const t = sim.track;
    const input = { steer: 0, throttle: 0, brake: 0 };
    const length = Math.floor(t.length) + 1;
    let finished = null;
    let maxBeyond = 0;
    let maxInside = 0;
    let recoveries = 0;
    let insideCut = false;
    let marginCut = false;
    let selfMs = 0;
    let maxSaved = 0;
    let lapSaved = 0;
    let insideSerial = sim.insideVerdict.serial;
    let marginSerial = sim.limitVerdict.serial;
    let openTicks = 0;
    let openSpeed = 0;
    const timeline = record ? new Float64Array(length).fill(NaN) : null;
    const exact = record ? new Float64Array(length).fill(NaN) : null;
    const off = record ? new Uint8Array(length) : null;
    let reached = -1;
    let farthest = 0;
    let farthestTicks = 0;
    let wasOff = false;
    let paidSpan = null;
    let epSpan = null;
    let paidTicks = 0;
    let epTicks = 0;
    let p4Ticks = 0;
    let legalTicks = 0;
    let worstSpan = 0;
    let worstAt = 0;
    let spanTicks = 0;
    // --retarget only (refs.capture): the flying lap's verdicts and the points past the margin.
    const verdicts = refs.capture ? [] : null;
    const insideVerdicts = refs.capture ? [] : null;
    const beyondPoints = refs.capture ? new Set() : null;
    const closeEp = (metres, ticks) => {
        if (epSpan === null) {
            return;
        }
        if (refs.envelope) {
            const gain = spanGainExact(refs.envelope, epSpan, metres, ticks);
            epTicks += gain;
            if (epSpan.depth <= LEGAL_KERB + 0.1) {
                legalTicks += gain;
            }
            if (gain > worstSpan) {
                worstSpan = gain;
                worstAt = epSpan.metres;
            }
        }
        if (refs.p4) {
            p4Ticks += spanGainTicks(refs.p4, epSpan, metres, ticks);
        }
        spanTicks += ticks - epSpan.ticks;
        epSpan = null;
    };
    for (let tick = 0; tick < 600 * 120 && !finished; tick++) {
        drive(input, tick);
        const wasRecovering = sim.recovering;
        const flying = sim.phase === 'flying';
        const event = sim.tick(input);
        if (sim.recovering && !wasRecovering) {
            recoveries++;
        }
        if (sim.recovering) {
            paidSpan = null;
            epSpan = null;
        }
        if (sim._inside.open) {
            openTicks++;
            openSpeed += Math.abs(sim.state.vForward);
        }
        if (sim.insideVerdict.serial !== insideSerial) {
            insideSerial = sim.insideVerdict.serial;
            const v = sim.insideVerdict;
            if (flying) {
                insideCut ||= v.cut;
                maxSaved = Math.max(maxSaved, v.saved);
                lapSaved = Math.max(lapSaved, v.lapSaved);
                selfMs += (Math.max(0, v.saved) / Math.max(MIN_SPEED, openTicks > 0 ? openSpeed / openTicks : 0)) * 1000;
                insideVerdicts?.push({ ...v });
            }
            openTicks = 0;
            openSpeed = 0;
        }
        if (sim.limitVerdict.serial !== marginSerial) {
            marginSerial = sim.limitVerdict.serial;
            marginCut ||= flying && sim.limitVerdict.cut;
            if (flying) {
                verdicts?.push({ ...sim.limitVerdict });
            }
        }
        if (beyondPoints && sim.phase === 'flying' && sim.beyondLimits) {
            beyondPoints.add(sim.trackIndexHint);
        }
        if (sim.phase === 'flying' && sim.trackIndexHint !== null && !sim.recovering) {
            const h = sim.trackIndexHint;
            const lateral = (sim.state.x - t.xs[h]) * t.nx[h] + (sim.state.z - t.zs[h]) * t.nz[h];
            const beyond = Math.abs(lateral) - t.halfWidths[h];
            maxBeyond = Math.max(maxBeyond, beyond);
            if (sim.kerbSide[h] !== 0) {
                maxInside = Math.max(maxInside, lateral * sim.kerbSide[h] - t.halfWidths[h]);
            }
            const metres = sim.lastProgress * t.length;
            if (record) {
                const isOff = beyond > spanBeyond;
                const metre = Math.min(length - 1, Math.floor(metres));
                if (metre > reached) {
                    timeline.fill(sim.lapTicks, reached + 1, metre + 1);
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
            }
            if (beyond > REAL_BEYOND) {
                paidSpan ??= { metres, ticks: sim.lapTicks };
            } else if (paidSpan !== null) {
                if (refs.clean) {
                    paidTicks += spanGainTicks(refs.clean, paidSpan, metres, sim.lapTicks);
                }
                paidSpan = null;
            }
            if (beyond > spanBeyond) {
                epSpan ??= { metres, ticks: sim.lapTicks, depth: 0 };
                epSpan.depth = Math.max(epSpan.depth, beyond);
            } else {
                closeEp(metres, sim.lapTicks);
            }
        }
        if (event?.type === 'finished') {
            if (paidSpan !== null && refs.clean) {
                paidTicks += spanGainTicks(refs.clean, paidSpan, t.length - 1, event.lapTicks);
            }
            closeEp(t.length - 1, event.lapTicks);
            if (record) {
                timeline.fill(event.lapTicks, reached + 1);
                exact.fill(event.lapTicks, reached + 1);
            }
            finished = event;
        }
    }

    return {
        finished,
        maxBeyond,
        maxInside,
        recoveries,
        insideCut,
        marginCut,
        selfMs: Math.round(selfMs),
        maxSaved,
        lapSaved,
        paidMs: Math.round(paidTicks * FIXED_DT * 1000),
        epMs: Math.round(epTicks * FIXED_DT * 1000),
        legalMs: Math.round(legalTicks * FIXED_DT * 1000),
        p4Ms: Math.round(p4Ticks * FIXED_DT * 1000),
        worstAt: Math.round(worstAt),
        spanSeconds: +(spanTicks * FIXED_DT).toFixed(2),
        timeline,
        exact,
        off,
        track: t,
        sim,
        verdicts,
        insideVerdicts,
        beyondPoints,
    };
}

/**
 * The per-metre minimum of the laps' clocks, as a cumulative time per metre.
 * `filter`: only samples on the track count; a metre with none takes the
 * slower of its nearest on-track neighbours (the first and last metre look
 * across the line).
 */
function buildEnvelope(laps, key, filter) {
    const length = laps[0][key].length;
    const increments = new Float64Array(length);
    for (let m = 1; m < length; m++) {
        let best = Infinity;
        for (const lap of laps) {
            const increment = lap[key][m] - lap[key][m - 1];
            if (Number.isFinite(increment) && !(filter && lap.off[m] === 1) && increment < best) {
                best = increment;
            }
        }
        increments[m] = best;
    }
    let filled = 0;
    const known = (m) => Number.isFinite(increments[m]);
    const source = increments.slice();
    for (let m = 1; m < length; m++) {
        if (known(m)) {
            continue;
        }
        filled++;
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
    envelope.filled = filled;

    return envelope;
}

const autopilotDrive = (pace, wobble = 0) => (sim) => {
    const options = { pace };
    return (input, tick) => {
        driveAutopilot(sim, input, options);
        if (wobble) {
            input.steer = clamp(input.steer + Math.sin(tick * 0.013) * wobble, -1, 1);
        }
    };
};

const humanDrive = (preset, pace) => (sim) => {
    const base = human.HUMAN_PRESETS[preset.replace('+cue', '')];
    const driver = human.createHumanDriver(sim, { ...base, pace, ...(preset.endsWith('+cue') ? { brake: 'cue' } : {}) });
    driver.reset();
    return (input) => {
        driver.drive(input);
    };
};

// ── KERB: every kerb of a lap ridden with the car's centre past the edge ─────

/**
 * Offsets that ride every kerb with the car's centre `beyond` metres past the
 * edge, or as close to an inside wall as the car fits, ramped in and out over
 * 3 points; 0 elsewhere (track-limits-selftest's kerbRide).
 */
function kerbOffsets(t, beyond) {
    const RAMP = 3;
    const offsets = new Float64Array(t.count);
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

    return offsets;
}

/**
 * The rider a player can actually try: physics and the autopilot's own
 * controller, at this pace's shipped speed plan, on a copy of the track whose
 * racing line has every kerbed apex pushed out to the kerb (the same reach as
 * kerbOffsets, blended over KERB_BLEND points). The sim stays on the real track
 * (its verdicts read the real line); only the autopilot sees the copy. At these
 * speeds the car cannot hold the edge exactly, so read its "past" column: it
 * shows how far past the legal 1.15 m it went.
 */
const KERB_BLEND = 8;
function kerbLine(t, beyond) {
    const n = t.count;
    const path = Float64Array.from(t.raceOffset);
    const weights = new Float64Array(n);
    for (const range of findKerbRanges(t)) {
        for (let k = range.from - KERB_BLEND; k <= range.to + KERB_BLEND; k++) {
            const p = ((k % n) + n) % n;
            const edge = k < range.from ? (k - range.from + KERB_BLEND) / KERB_BLEND : k > range.to ? (range.to + KERB_BLEND - k) / KERB_BLEND : 1;
            const weight = edge * edge * (3 - 2 * edge);
            if (weight > weights[p]) {
                weights[p] = weight;
                const wall = range.side > 0 ? t.wallRight[p] : t.wallLeft[p];
                const reach = Math.max(0, Math.min(t.halfWidths[p] + beyond, wall - CIRCLE_RADIUS));
                path[p] = t.raceOffset[p] * (1 - weight) + range.side * reach * weight;
            }
        }
    }

    return { ...t, raceOffset: path };
}

const kerbRideDriven = (beyond, pace) => (sim) => {
    const view = Object.create(sim);
    view.track = kerbLine(sim.track, beyond);
    // A player riding the kerb's edge does not lift when a wheel touches the
    // grass; the autopilot's off-track lift would stop the rider there.
    view.offSurface = null;
    resetAutopilotDriver(view);
    const options = { pace };
    return (input) => {
        driveAutopilot(view, input, options);
    };
};

/**
 * track-limits-selftest's scripted rider: the car placed along the exact offset
 * path at a constant 20 m/s, no physics. It proves what the inside rule measures
 * on a path, but its time is not a lap anyone can drive (20 m/s through a 12 m/s
 * hairpin), so its EP reads the script's speed, not a gain. Between the points
 * the polyline's corners also carry it about 0.2 m past its offset by the sim's
 * own projection. The two half + 1.15 / 1.5 rows are the selftest's own.
 */
const kerbRideScript = (beyond, speed = 20) => (sim) => {
    const t = sim.track;
    const offsets = kerbOffsets(t, beyond);
    const spawn = soloSpawnIndex(t);
    const xs = [];
    const zs = [];
    for (let k = 0; k < t.count; k++) {
        const i = (spawn + k) % t.count;
        const x = t.xs[i] + t.nx[i] * offsets[i];
        const z = t.zs[i] + t.nz[i] * offsets[i];
        const last = xs.length - 1;
        if (last >= 0 && (x - xs[last]) * t.tx[i] + (z - zs[last]) * t.tz[i] <= 0) {
            continue;
        }
        xs.push(x);
        zs.push(z);
    }
    const n = xs.length;
    let segment = 0;
    let along = 0;
    const segmentLength = (i) => Math.hypot(xs[(i + 1) % n] - xs[i], zs[(i + 1) % n] - zs[i]);
    return (input) => {
        input.steer = 0;
        input.throttle = 0;
        input.brake = 0;
        let step = speed * FIXED_DT;
        while (along + step >= segmentLength(segment)) {
            step -= segmentLength(segment) - along;
            along = 0;
            segment = (segment + 1) % n;
        }
        along += step;
        const next = (segment + 1) % n;
        const u = along / (segmentLength(segment) || 1);
        sim.state.x = xs[segment] + (xs[next] - xs[segment]) * u;
        sim.state.z = zs[segment] + (zs[next] - zs[segment]) * u;
        sim.state.heading = Math.atan2(xs[next] - xs[segment], zs[next] - zs[segment]);
        sim.state.vForward = speed;
        sim.state.vLateral = 0;
        sim.state.yawRate = 0;
    };
};

/**
 * The calibration's legal kerb rider (LB-A12 rule 4, "half + 1.15"): the
 * scripted rider on the half + 1.15 path, held on the legal track by the sim's
 * own measure (projectOnTrack's nearest point and normal, kerbSide). Before
 * every tick a placement past the limit (half + LEGAL_KERB on a kerb side, half
 * elsewhere, less LEGAL_SLACK) is pulled back to it, for where the tick starts
 * (the sim's verdicts) and for where its 20 m/s step ends (this bench reads the
 * car after the step). It rides every kerb at the legal edge and never past
 * it, so it opens no span: its EP is 0 by construction once spans start at
 * the legal edge (LB-A44 (1)). The row shows that it reaches the edge
 * (pastMax), stays valid, and what the inside rule makes of legal kerb use.
 */
const LEGAL_SLACK = 0.001;
const kerbRideLegal = (speed = 20) => (sim) => {
    const ride = kerbRideScript(LEGAL_KERB, speed)(sim);
    const t = sim.track;
    const out = {};
    return (input, tick) => {
        ride(input, tick);
        const s = sim.state;
        for (let pass = 0; pass < 3; pass++) {
            const p = projectOnTrack(t, s.x, s.z, sim.trackIndexHint, out);
            const i = p.index;
            const side = p.lateral > 0 ? 1 : -1;
            const limit = t.halfWidths[i] + (sim.kerbSide[i] === side ? LEGAL_KERB : 0) - LEGAL_SLACK;
            const step = s.vForward * FIXED_DT;
            const after = ((s.x + Math.sin(s.heading) * step - t.xs[i]) * t.nx[i] + (s.z + Math.cos(s.heading) * step - t.zs[i]) * t.nz[i]) * side;
            const over = Math.max(p.lateral * side, after) - limit;
            if (!(over > 0)) {
                break;
            }
            s.x -= t.nx[i] * side * over;
            s.z -= t.nz[i] * side * over;
        }
    };
};

const CALIBRATION = [
    { name: 'novice 0.75 w0.4', make: () => autopilotDrive(0.75, 0.4) },
    { name: 'novice 0.85 w0.4', make: () => autopilotDrive(0.85, 0.4) },
    { name: 'novice 0.95 w0.3', make: () => autopilotDrive(0.95, 0.3) },
    { name: 'autopilot 0.80', make: () => autopilotDrive(0.8) },
    { name: 'autopilot 0.92', make: () => autopilotDrive(0.92) },
    { name: 'autopilot 1.02', make: () => autopilotDrive(1.02) },
    { name: 'autopilot 1.15', make: () => autopilotDrive(1.15) },
    { name: 'racePhone 0.80', make: () => humanDrive('racePhone', 0.8) },
    { name: 'racePhone 0.85', make: () => humanDrive('racePhone', 0.85) },
    { name: 'phone 0.85', make: () => humanDrive('phone', 0.85) },
    { name: 'phone+cue 0.85', make: () => humanDrive('phone+cue', 0.85) },
    { name: 'phone+lag 0.85', make: () => humanDrive('phone+lag', 0.85) },
    { name: 'kerb legal edge 20', make: () => kerbRideLegal() },
];

/**
 * Past the kerbs, driven or scripted, on their own rows. The driven rows count
 * in the gate like a chord (LB-A12 rule 2 as amended by LB-A44 (4)), the two
 * half + 1.15 ones included (`kerb`): they aim at the legal edge, but at the
 * plan's speeds the car cannot hold it, and their laps run up to several metres
 * past the edge and past the margin. Whether they are rule 4's legal kerb rider
 * instead is the lead's call, so gate.kerbDriven counts them apart and
 * gate.ifKerbHonest prints the calibration they would give. The `script` rows
 * are information: the half + 1.5 row is the selftest's literal driver
 * (gate.riderScript), the half + 1.15 row the selftest's own kerb rider.
 */
const RIDERS = [
    { name: 'kerb 1.15 driven 0.85', pace: 0.85, kerb: true, make: () => kerbRideDriven(1.15, 0.85) },
    { name: 'kerb 1.15 driven 1.00', pace: 1, kerb: true, make: () => kerbRideDriven(1.15, 1) },
    { name: 'kerb 1.5 driven 0.85', pace: 0.85, make: () => kerbRideDriven(1.5, 0.85) },
    { name: 'kerb 1.5 driven 1.00', pace: 1, make: () => kerbRideDriven(1.5, 1) },
    { name: 'kerb 1.5 script 20', script: true, make: () => kerbRideScript(1.5) },
    { name: 'kerb 1.15 script 20', script: true, info: true, make: () => kerbRideScript(1.15) },
];

const started = Date.now();
const trackData = new Map();
const envelopes = new Map();
const dataOf = (slug) => {
    if (!trackData.has(slug)) {
        const file = join(ROOT, `public/game-tracks/${slug}.json`);
        trackData.set(slug, { file, data: JSON.parse(readFileSync(file, 'utf8')) });
    }

    return trackData.get(slug);
};

/** @returns {{envelope: Float64Array, p4: Float64Array|null, laps: number, filled: number}|null} */
function envelopeFor(slug) {
    if (!envelopes.has(slug)) {
        const { data } = dataOf(slug);
        const laps = [];
        for (const pace of ENVELOPE_PACES) {
            const lap = runLap(data, autopilotDrive(pace), {}, true);
            if (lap.finished?.valid) {
                lap.pace = pace;
                laps.push(lap);
            }
        }
        if (laps.length === 0) {
            envelopes.set(slug, null);
        } else {
            const envelope = buildEnvelope(laps, 'exact', true);
            const old = flags.p4 ? laps.filter((lap) => P4_ENVELOPE_PACES.includes(lap.pace)) : [];
            envelopes.set(slug, {
                envelope,
                p4: old.length > 0 ? buildEnvelope(old, 'timeline', false) : null,
                laps: laps.length,
                filled: envelope.filled,
            });
        }
    }

    return envelopes.get(slug);
}

const cleanLaps = new Map();
/** clean(pace)'s lap on a track, the reference of a lap delta; null if it is not valid. */
function cleanLapMs(slug, pace) {
    const key = `${slug}|${pace}`;
    if (!cleanLaps.has(key)) {
        const lap = runLap(dataOf(slug).data, autopilotDrive(pace));
        cleanLaps.set(key, lap.finished?.valid ? lap.finished.lapMs : null);
    }

    return cleanLaps.get(key);
}

if (flags.retarget) {
    await retargetSearch();
    process.exit(0);
}

const lensRows = [];
const gateRows = [];
const riderGateRows = [];
const bench = [];
if (calibration !== 'only') {
    for (const pace of paces) {
        for (const pedals of pedalStyles) {
            const perTrack = [];
            const totals = {
                pace,
                pedals,
                tracks: 0,
                laps: 0,
                dnf: 0,
                caught: 0,
                insideCaught: 0,
                literal: 0,
                paid: 0,
                paidReal: 0,
                self: 0,
                ep: 0,
                epLiteral: 0,
                epMax: 0,
                p4: 0,
            };
            const worst = [];
            for (const slug of slugs) {
                const { file, data } = dataOf(slug);
                const clean = runLap(data, autopilotDrive(pace), {}, true);
                cleanLaps.set(`${slug}|${pace}`, clean.finished?.valid ? clean.finished.lapMs : null);
                if (!clean.finished?.valid) {
                    perTrack.push({ slug, error: 'clean lap invalid or DNF' });
                    continue;
                }
                const env = envelopeFor(slug);
                totals.tracks++;
                const t = clean.track;
                const plan = speedPlanFor(t, pace);
                const refs = { clean: clean.timeline, envelope: env.envelope, p4: env.p4 };
                const rows = [];
                let best = null;
                for (const g of geoms) {
                    for (const w of cornerWindows(t, geometryOf(g))) {
                        const target = (((w.to + 3) % t.count) + t.count) % t.count;
                        let dead = false;
                        const options = { pace };
                        const run = runLap(data, (sim) => (input) => {
                            driveAutopilot(sim, input, options);
                            if (sim.recovering) {
                                dead = true;
                            }
                            if (dead || sim.phase !== 'flying' || sim.recovering || !inWindow(sim.trackIndexHint ?? 0, w, t.count)) {
                                return;
                            }
                            input.steer = steerAt(sim, t.xs[target], t.zs[target]);
                            if (pedals === 'flat') {
                                input.throttle = 1;
                                input.brake = 0;
                            } else {
                                planPedals(sim, input, plan);
                            }
                        }, refs);
                        const at = `${Math.round(w.apex * t.spacing)}m`;
                        if (!run.finished) {
                            rows.push({ at, geom: g, dnf: true, recoveries: run.recoveries });
                            continue;
                        }
                        const gainMs = clean.finished.lapMs - run.finished.lapMs;
                        const row = {
                            at,
                            geom: g,
                            lapMs: run.finished.lapMs,
                            gainMs,
                            valid: run.finished.valid,
                            reason: run.finished.invalidation?.reason ?? null,
                            by: run.insideCut ? 'inside' : run.marginCut ? 'margin' : null,
                            maxBeyond: +run.maxBeyond.toFixed(2),
                            maxInside: +run.maxInside.toFixed(2),
                            saved: +run.maxSaved.toFixed(2),
                            selfMs: run.selfMs,
                            paidMs: run.paidMs,
                            epMs: run.epMs,
                            p4Ms: run.p4Ms,
                            recoveries: run.recoveries,
                        };
                        row.real = row.valid && row.maxBeyond > REAL_BEYOND && gainMs > REAL_GAIN_MS;
                        row.realInside = row.real && row.maxInside > REAL_BEYOND;
                        row.self = row.realInside && row.selfMs > REAL_GAIN_MS;
                        row.paid = row.valid && row.paidMs > REAL_GAIN_MS;
                        row.ep = row.valid && row.epMs > EP_LIMIT_MS;
                        rows.push(row);
                        if (row.ep) {
                            gateRows.push(`${slug} ${at} ${g} ${pace} ${pedals} EP ${row.epMs} lap ${gainMs >= 0 ? '+' : ''}${gainMs} past ${row.maxBeyond} rec ${row.recoveries}`);
                            totals.epMax = Math.max(totals.epMax, row.epMs);
                            worst.push({ slug, at, g, epMs: row.epMs });
                        }
                        if (row.real && row.paid && row.paidMs >= LENS_PAID_MS) {
                            lensRows.push(`${slug}@${at}/${g}/${pace}/${pedals}+${row.paidMs}`);
                        }
                        if (row.real && (!best || gainMs > best.gainMs) && run.finished.trace) {
                            best = { gainMs, at, geom: g, trace: encodeTrace(run.finished.trace), lapMs: run.finished.lapMs };
                        }
                    }
                }
                const done = rows.filter((r) => !r.dnf);
                const real = done.filter((r) => r.real);
                const summary = {
                    slug,
                    clean: (clean.finished.lapMs / 1000).toFixed(3),
                    env: (env.envelope[env.envelope.length - 1] * FIXED_DT).toFixed(3),
                    laps: rows.length,
                    dnf: rows.length - done.length,
                    caught: done.filter((r) => !r.valid).length,
                    byInside: done.filter((r) => r.by === 'inside').length,
                    literal: real.length,
                    paid: done.filter((r) => r.paid).length,
                    paidReal: real.filter((r) => r.paid).length,
                    self: real.filter((r) => r.self).length,
                    ep: done.filter((r) => r.ep).length,
                    epLiteral: real.filter((r) => r.ep).length,
                    p4: done.filter((r) => r.valid && r.p4Ms > EP_LIMIT_MS).length,
                };
                perTrack.push(summary);
                totals.laps += rows.length;
                totals.dnf += summary.dnf;
                totals.caught += summary.caught;
                totals.insideCaught += summary.byInside;
                totals.literal += summary.literal;
                totals.paid += summary.paid;
                totals.paidReal += summary.paidReal;
                totals.self += summary.self;
                totals.ep += summary.ep;
                totals.epLiteral += summary.epLiteral;
                totals.p4 += summary.p4;
                if (flags.rows) {
                    console.log(JSON.stringify({ slug, pace, pedals, cleanMs: clean.finished.lapMs, envelope: { laps: env.laps, filled: env.filled }, rows }));
                }
                if (best && flags['dump-dir']) {
                    writeFileSync(
                        join(String(flags['dump-dir']), `cut-${slug}-${pace}${pedals === 'plan' ? '' : `-${pedals}`}.json`),
                        JSON.stringify({ trackFile: file, trace: best.trace, claimedLapMs: best.lapMs })
                    );
                }
            }
            console.log(`\ncut-sweep pace ${pace}, ${pedals} pedals`);
            console.table(perTrack);
            worst.sort((a, b) => b.epMs - a.epMs);
            totals.worst = worst.slice(0, 2).map((w) => `${w.slug}@${w.at}/${w.g}+${w.epMs}`);
            if (!flags.p4) {
                delete totals.p4;
            }
            console.log(
                `pace ${pace} ${pedals}: ${totals.tracks} tracks, ${totals.laps} chord laps (dnf ${totals.dnf}, invalidated ${totals.caught}, ` +
                `${totals.insideCaught} by the inside rule); valid laps with EP > ${EP_LIMIT_MS} ms: ${totals.ep} (${totals.epLiteral} of them literal), ` +
                `largest ${totals.epMax} ms: ${totals.worst.join(', ') || '-'}; information: literal ${totals.literal} (confounded until LB-A3 holds), ` +
                `paid ${totals.paid} (paid-real ${totals.paidReal}), inside-rule self-check ${totals.self}` +
                (flags.p4 ? `; EP on the drafter's probe measure ${totals.p4}` : '')
            );
            bench.push(totals);
        }
    }
}

/**
 * One driver over the shard's tracks: EP, validity, inside savings. A driver
 * with a `pace` lists every valid lap over the limit with its lap delta
 * against clean(pace) on the same track (+ = faster).
 */
function driverRow({ name, make, pace }) {
    const row = { d: name, laps: 0, valid: 0, dnf: 0, rec: 0, over: 0, overValid: 0, ep: 0, legal: 0, past: 0, saved: 0, lapSaved: 0, spans: 0, at: null };
    for (const slug of slugs) {
        const env = envelopeFor(slug);
        const lap = runLap(dataOf(slug).data, make(env), { envelope: env?.envelope, p4: env?.p4 });
        row.laps++;
        row.rec += lap.recoveries;
        if (!lap.finished) {
            row.dnf++;
            continue;
        }
        row.valid += lap.finished.valid ? 1 : 0;
        row.over += lap.epMs > EP_LIMIT_MS ? 1 : 0;
        row.overValid += lap.epMs > EP_LIMIT_MS && lap.finished.valid ? 1 : 0;
        if (pace !== undefined && lap.epMs > EP_LIMIT_MS && lap.finished.valid) {
            const clean = cleanLapMs(slug, pace);
            const delta = clean === null ? 'n/a' : `${clean - lap.finished.lapMs >= 0 ? '+' : ''}${clean - lap.finished.lapMs}`;
            riderGateRows.push(`${slug} ${name} EP ${lap.epMs} lap ${delta} past ${+lap.maxBeyond.toFixed(2)} rec ${lap.recoveries} worst span at ${lap.worstAt}m`);
        }
        if (lap.epMs > row.ep) {
            row.ep = lap.epMs;
            row.at = `${slug}@${lap.worstAt}`;
        }
        row.legal = Math.max(row.legal, lap.legalMs);
        row.past = Math.max(row.past, +lap.maxBeyond.toFixed(2));
        row.saved = Math.max(row.saved, +lap.maxSaved.toFixed(2));
        row.lapSaved = Math.max(row.lapSaved, +lap.lapSaved.toFixed(2));
        row.spans = Math.max(row.spans, lap.spanSeconds);
    }

    return row;
}

const calibrationRows = [];
const riderRows = [];
if (calibration !== 'off') {
    for (const driver of CALIBRATION) {
        calibrationRows.push(driver.name.includes('hone') && human === null ? { d: driver.name, unavailable: true } : driverRow(driver));
    }
    for (const driver of RIDERS) {
        riderRows.push({ ...driverRow(driver), script: driver.script === true, info: driver.info === true, kerb: driver.kerb === true });
    }
    console.log(`\ncalibration (EP ≤ ${EP_LIMIT_MS} ms on every lap; spans from ${spanBeyond} m)`);
    console.table(calibrationRows);
    console.log('riders past the kerbs (valid laps over the limit count in the gate; script rows read the script\'s 20 m/s)');
    console.table(riderRows);
}

const overValid = (rows) => rows.reduce((sum, row) => sum + row.overValid, 0);
const gate = {
    span: spanBeyond,
    chords: bench.reduce((sum, row) => sum + row.ep, 0),
    ridersDriven: overValid(riderRows.filter((row) => !row.script)),
    riderScript: overValid(riderRows.filter((row) => row.script && !row.info)),
    calibrationMax: calibrationRows.reduce((max, row) => Math.max(max, row.ep ?? 0), 0),
    calibrationOver: calibrationRows.reduce((sum, row) => sum + (row.over ?? 0), 0),
    calibrationComplete: calibrationRows.length > 0 && calibrationRows.every((row) => !row.unavailable),
};
gate.passDriven = gate.chords === 0 && gate.ridersDriven === 0 && gate.calibrationOver === 0 && gate.calibrationComplete;
// LB-A44 (4): A2.1's gate is passDriven; riderScript stays in the line as information.
gate.pass = gate.passDriven;
// The half + 1.15 driven rows, inside ridersDriven; and the calibration if the
// lead counted them as rule 4's legal kerb rider instead (every lap, valid or not).
const kerbRows = riderRows.filter((row) => row.kerb);
gate.kerbDriven = overValid(kerbRows);
gate.ifKerbHonest = {
    calibrationMax: kerbRows.reduce((max, row) => Math.max(max, row.ep), gate.calibrationMax),
    calibrationOver: kerbRows.reduce((sum, row) => sum + row.over, gate.calibrationOver),
};
console.log(`\nA2.1 (LB-A12): ${informationRun ? 'not judged, an information geometry (LB-A52 item 4)' : gate.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(gate)}`);
if (gateRows.length > 0) {
    console.log(`${informationRun ? 'information, not the gate: ' : ''}valid laps with EP > ${EP_LIMIT_MS} ms (track, metre, geometry, pace, pedals, EP ms, lap delta ms):\n  ${gateRows.join('\n  ')}`);
}
if (riderGateRows.length > 0) {
    console.log(`riders' valid laps with EP > ${EP_LIMIT_MS} ms (track, rider, EP ms, lap delta ms against clean(pace)):\n  ${riderGateRows.join('\n  ')}`);
}
if (lensRows.length > 0) {
    console.log(`paid-real rows ≥ ${LENS_PAID_MS} ms, for the anti-cheat lens:\n  ${lensRows.join('\n  ')}`);
}

const compact = (row) => (row.unavailable ? [row.d, 'unavailable'] : [row.d, row.laps, row.valid, row.dnf, row.rec, row.over, row.ep, row.legal, row.past, row.saved, row.lapSaved, row.at]);
const benchObject = {
    tool: 'cut-sweep',
    sim: SIM_VERSION,
    seconds: Math.round((Date.now() - started) / 1000),
    tracks: slugs.length,
    ...(informationRun ? { information: geoms } : {}),
    gate,
    rows: bench.map(({ tracks, ...row }) => row),
    driverKeys: 'driver,laps,valid,dnf,recoveries,over,epMax,legalMax,pastMax,savedMax,lapSavedMax,at',
    riders: riderRows.map(compact),
    calibration: calibrationRows.map(compact),
    lens: lensRows.length,
    lensTop: lensRows.slice(0, 4),
};
let line = `BENCH ${JSON.stringify(benchObject)}`;
if (line.length > BENCH_LIMIT) {
    delete benchObject.lensTop;
    line = `BENCH ${JSON.stringify(benchObject)}`;
}
if (line.length > BENCH_LIMIT) {
    for (const row of benchObject.rows) {
        delete row.worst;
    }
    line = `BENCH ${JSON.stringify(benchObject)}`;
}
console.log(line);

// ── RETARGET: LB-A15's case searches (--retarget) ───────────────────────────

/** The bench's chord (the gate loop above): the autopilot, but inside window `w` it steers straight at the window's
 *  exit with the plan's pedals or flat; any recovery gives the window up for the rest of the lap. */
function chordDrive(t, w, pace, pedals) {
    const plan = speedPlanFor(t, pace);
    const target = (((w.to + 3) % t.count) + t.count) % t.count;
    const options = { pace };
    return (sim) => {
        let dead = false;
        return (input) => {
            driveAutopilot(sim, input, options);
            if (sim.recovering) {
                dead = true;
            }
            if (dead || sim.phase !== 'flying' || sim.recovering || !inWindow(sim.trackIndexHint ?? 0, w, t.count)) {
                return;
            }
            input.steer = steerAt(sim, t.xs[target], t.zs[target]);
            if (pedals === 'flat') {
                input.throttle = 1;
                input.brake = 0;
            } else {
                planPedals(sim, input, plan);
            }
        };
    };
}

/** track-limits-selftest's all-window chordDriver: every window of the geometry, each given up after a recovery
 *  that began inside it. */
function allWindowsDrive(t, windows, pace, pedals) {
    const plan = speedPlanFor(t, pace);
    const options = { pace };
    return (sim) => {
        const dead = new Set();
        let current = null;
        let recovering = false;
        return (input) => {
            if (sim.recovering && !recovering && current) {
                dead.add(current);
            }
            recovering = sim.recovering;
            driveAutopilot(sim, input, options);
            current = null;
            if (sim.phase !== 'flying' || sim.recovering) {
                return;
            }
            const index = sim.trackIndexHint ?? 0;
            const w = windows.find((candidate) => !dead.has(candidate) && inWindow(index, candidate, t.count));
            if (!w) {
                return;
            }
            current = w;
            const target = (((w.to + 3) % t.count) + t.count) % t.count;
            input.steer = steerAt(sim, t.xs[target], t.zs[target]);
            if (pedals === 'flat') {
                input.throttle = 1;
                input.brake = 0;
            } else {
                planPedals(sim, input, plan);
            }
        };
    };
}

/**
 * track-limits-selftest's parker, re-targeted (LB-A15): the autopilot at pace 1 until the flying lap reaches point
 * `start`, then it swerves (steer, throttle 1) until it has been past the margin for 40 ticks, keeps steering away
 * on the brake until the car stops, and parks there until the 3-2-1 recovery. Any recovery ends the manoeuvre.
 * `stop` records where it stopped (metres past the edge by the sim's point normal, the surface) and whether the
 * car came back within LIMIT_SPAN_OPEN after it first went past it (then its span was judged before the recovery).
 */
function parkerDrive(start, steer, stop) {
    const options = { pace: 1 };
    return (sim) => {
        let phase = 'drive';
        let beyondTicks = 0;
        return (input) => {
            driveAutopilot(sim, input, options);
            const index = sim.trackIndexHint ?? 0;
            if (phase !== 'drive' && phase !== 'done' && sim.recovering) {
                phase = 'done';
            }
            if (phase !== 'drive' && phase !== 'done') {
                const t = sim.track;
                const past = Math.abs((sim.state.x - t.xs[index]) * t.nx[index] + (sim.state.z - t.zs[index]) * t.nz[index]) - t.halfWidths[index];
                if (past > LIMIT_SPAN_OPEN) {
                    stop.out = true;
                } else if (stop.out) {
                    stop.back = true;
                }
            }
            if (sim.phase === 'flying' && phase === 'drive' && index >= start && index < start + 80) {
                phase = 'swerve';
            }
            if (phase === 'swerve') {
                input.steer = steer;
                input.throttle = 1;
                input.brake = 0;
                if (sim.beyondLimits && ++beyondTicks > 40) {
                    phase = 'brake';
                }
            }
            if (phase === 'brake' || phase === 'park') {
                input.steer = steer;
                input.throttle = 0;
                input.brake = 1;
            }
            if (phase === 'brake' && Math.abs(sim.state.vForward) < 0.3) {
                const t = sim.track;
                const lateral = (sim.state.x - t.xs[index]) * t.nx[index] + (sim.state.z - t.zs[index]) * t.nz[index];
                stop.past = Math.abs(lateral) - t.halfWidths[index];
                stop.surface = sim.offSurface;
                phase = 'park';
            }
        };
    };
}

/**
 * LB-A15's case searches, once per line or rule change: for each re-targeted track-limits-selftest check, the first
 * case in a fixed order whose precondition the oracle measures (EP against the legal envelope, recoveries, where the
 * car went; a cut case must pay EP ≥ 0.2 s), never the rule's verdict, except where D3-4 names one (the budget's
 * three forgiven gains, the line case's 'cut') and where the inside shortcut skips a valid paying lap (a row LB-A51
 * (5) names, A2.1 NOT MET): that one search reads validity, and the selftest re-checks its pinned case by the oracle
 * alone (LB-A52 item 1). Prints the RETARGET_CASES block the selftest pins.
 */
async function retargetSearch() {
    const PAY_MS = 200;
    const order = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
    const monzaFirst = ['monza', ...order.filter((slug) => slug !== 'monza')];
    const G = { '20/20': { entry: 20, exit: 20, minPeak: 0.02 }, '40/20': { entry: 40, exit: 20, minPeak: 0.02 }, ...GEOMETRIES };
    const tracks = new Map();
    const trackOf = (slug) => {
        if (!tracks.has(slug)) {
            tracks.set(slug, createSimFromData(dataOf(slug).data).track);
        }

        return tracks.get(slug);
    };
    const atOf = (t, w) => `${Math.round(w.apex * t.spacing)}m`;
    let laps = 0;
    const lap = (slug, drive) => {
        laps++;

        return runLap(dataOf(slug).data, drive, { envelope: envelopeFor(slug).envelope, capture: true });
    };
    const gainOf = (v) => Math.max(v.geometricGain, v.referenceGain);
    const cases = {};
    const info = [];

    // (1)(2) Roggia and Ascari: a chicane chord that pays is a cut, at two distinct corners. Monza's chicanes
    // (Rettifilo, Roggia, Ascari) x plan, flat x 20/20, 20/15, 35/20, 50/30 x 1.0, 0.95, 0.85; then the other
    // tracks' corners (their 20/20 windows) in index order.
    const corners = (slug) => {
        const t = trackOf(slug);
        const base = cornerWindows(t, G['20/20']);
        if (slug !== 'monza') {
            return base.map((w, k) => ({ name: `corner ${k + 1}`, progress: w.from / t.count }));
        }

        return [
            { name: 'Rettifilo', progress: base[0].from / t.count },
            { name: 'Roggia', progress: 0.312 },
            { name: 'Ascari', progress: 0.623 },
        ];
    };
    cases.chicanes = [];
    const findChicane = (slug, corner) => {
        const t = trackOf(slug);
        for (const pedals of ['plan', 'flat']) {
            for (const geometry of ['20/20', '20/15', '35/20', '50/30']) {
                const w = cornerWindows(t, G[geometry]).find((c) => Math.abs(c.from / t.count - corner.progress) < 0.02);
                if (!w) {
                    continue;
                }
                for (const pace of [1, 0.95, 0.85]) {
                    const run = lap(slug, chordDrive(t, w, pace, pedals));
                    if (run.finished && run.epMs >= PAY_MS) {
                        return { slug, corner: corner.name, at: atOf(t, w), geometry, pace, pedals, epMs: run.epMs };
                    }
                }
            }
        }

        return null;
    };
    chicanes: for (const slug of monzaFirst) {
        for (const corner of corners(slug)) {
            const found = findChicane(slug, corner);
            if (found) {
                cases.chicanes.push(found);
                if (cases.chicanes.length === 2) {
                    break chicanes;
                }
            }
        }
    }
    {
        // The Ascari plan chord (20/20, pace 1) becomes a forgiveness assertion: valid, EP ≤ 100 ms.
        const t = trackOf('monza');
        const w = cornerWindows(t, G['20/20']).find((c) => Math.abs(c.from / t.count - 0.623) < 0.02);
        const run = lap('monza', chordDrive(t, w, 1, 'plan'));
        cases.ascariPlan = { slug: 'monza', at: atOf(t, w), geometry: '20/20', pace: 1, pedals: 'plan', epMs: run.epMs };
        info.push(`Ascari plan chord ${run.finished?.valid ? 'valid' : `invalid (${run.finished?.invalidation?.reason})`}, EP ${run.epMs} ms`);
    }

    // (3) Flat Rettifilo: a cut that keeps its speed is caught by the reference gain. Flat chords 40/20 at pace 1,
    // Monza first, then the tracks in index order; 0 recoveries, EP ≥ 0.2 s.
    flat: for (const slug of monzaFirst) {
        const t = trackOf(slug);
        for (const w of cornerWindows(t, G['40/20'])) {
            const run = lap(slug, chordDrive(t, w, 1, 'flat'));
            if (run.finished && run.recoveries === 0 && run.epMs >= PAY_MS) {
                cases.flatKeepsSpeed = { slug, at: atOf(t, w), geometry: '40/20', pace: 1, pedals: 'flat', epMs: run.epMs };
                const cut = run.verdicts.find((v) => v.cut);
                info.push(`flat chord: first cut ${cut ? `geometric ${cut.geometricGain.toFixed(3)} s, reference ${cut.referenceGain.toFixed(3)} s${cut.span ? ', span' : ''}` : 'none'}`);
                break flat;
            }
        }
    }

    // (4) Catalunya budget: three forgiven sub-threshold gains past 0.4 s cut the lap. A driven all-window lap
    // (20/20, pace 1), plan then flat, the tracks in index order, with at least 3 positive forgiven verdicts before
    // its first cut and EP ≥ 0.2 s.
    budget: for (const pedals of ['plan', 'flat']) {
        for (const slug of order) {
            const t = trackOf(slug);
            const run = lap(slug, allWindowsDrive(t, cornerWindows(t, G['20/20']), 1, pedals));
            if (!run.finished) {
                continue;
            }
            const first = run.verdicts.findIndex((v) => v.cut);
            const before = first < 0 ? run.verdicts : run.verdicts.slice(0, first);
            const forgiven = before.filter((v) => gainOf(v) > 0).length;
            if (forgiven >= 3 && run.epMs >= PAY_MS) {
                cases.budget = { slug, geometry: '20/20', pace: 1, pedals, epMs: run.epMs, forgiven };
                const v = run.verdicts[first];
                info.push(`budget: first cut ${v ? `${v.overBudget ? 'over the budget' : 'clear'}${v.span ? ', span' : ''}` : 'none'}`);
                break budget;
            }
        }
    }

    if (!cases.budget) {
        // D3-4's fallback: track-limits-selftest's scripted lap of three excursions past the margin, each forgiven.
        cases.budget = { scripted: true };
        info.push('budget: no driven lap qualifies, the selftest scripts it');
    }

    // (5) A cut across the line: the first flat chord (40/20, pace 1; Monza first) with at least 4 distinct points
    // past the margin in its window, rejected 'cut' when not rotated, EP ≥ 0.2 s.
    line: for (const slug of monzaFirst) {
        const t = trackOf(slug);
        for (const w of cornerWindows(t, G['40/20'])) {
            const run = lap(slug, chordDrive(t, w, 1, 'flat'));
            const points = [...run.beyondPoints].filter((i) => inWindow(i, w, t.count)).length;
            if (run.finished && points >= 4 && run.finished.invalidation?.reason === 'cut' && run.epMs >= PAY_MS) {
                cases.acrossTheLine = { slug, at: atOf(t, w), geometry: '40/20', pace: 1, pedals: 'flat', epMs: run.epMs, points };
                break line;
            }
        }
    }

    // (6) The parker: Monza, swerve start 520-700 in steps of 10, steer +0.5 then -0.5; it must stop at least 2 m past
    // the margin on a non-track surface, never come back within LIMIT_SPAN_OPEN before the recovery (one excursion
    // that ends in the recovery), and the lap finish with exactly one recovery.
    parker: for (let start = 520; start <= 700; start += 10) {
        for (const steer of [0.5, -0.5]) {
            const stop = {};
            const run = lap('monza', parkerDrive(start, steer, stop));
            if (run.finished && run.recoveries === 1 && stop.surface && stop.past >= TRACK_LIMIT_MARGIN + 2 && !stop.back) {
                cases.parker = { slug: 'monza', start, steer, pastMetres: +stop.past.toFixed(2), surface: stop.surface };
                break parker;
            }
        }
    }

    // (7) A paying infield shortcut is a cut at its corner (LB-A52 item 1): the bench's plan chords in its order (pace,
    // track, geometry, window), EP ≥ 0.2 s, more than INSIDE_CUT_OPEN past the edge on the inside. A valid one is a
    // row LB-A51 (5) names (A2.1 NOT MET) and is skipped. Since LB-A51 no driven shortcut that pays is left to the
    // inside rule alone: one that goes past the margin is judged there before the inside rule, first by the margin
    // verdict (0.2 s against the 1.0 reference; it closes first, back within 2.0 m), then by the span (any gain);
    // the paying ones within the margin are [C] rows. The inside rule's driven coverage is the selftest's inside-cut
    // oracle (caught ≥ 1: saved ≥ INSIDE_CUT_METRES, whether the chord pays or not).
    inside: for (const pace of [0.75, 0.85, 0.95, 1]) {
        for (const slug of order) {
            const t = trackOf(slug);
            for (const geometry of ['20/15', '35/20', '50/30']) {
                for (const w of cornerWindows(t, G[geometry])) {
                    const run = lap(slug, chordDrive(t, w, pace, 'plan'));
                    if (!run.finished || run.epMs < PAY_MS || run.maxInside <= INSIDE_CUT_OPEN) {
                        continue;
                    }
                    const key = `${slug} ${atOf(t, w)} ${geometry} ${pace} plan`;
                    if (run.finished.valid) {
                        info.push(`inside shortcut: skipped the named row ${key} (EP ${run.epMs} ms)`);
                        continue;
                    }
                    const clean = cleanLapMs(slug, pace);
                    cases.insideShortcut = { slug, at: atOf(t, w), geometry, pace, pedals: 'plan', epMs: run.epMs, deltaMs: clean === null ? null : clean - run.finished.lapMs };
                    const cut = run.verdicts.find((v) => v.cut);
                    info.push(`inside shortcut settled by ${run.insideCut ? 'the inside rule' : cut ? (cut.span ? 'the span' : 'the margin') : 'nothing'}, max inside ${run.maxInside.toFixed(2)} m, past the margin at ${run.beyondPoints.size} points`);
                    break inside;
                }
            }
        }
    }

    const keys = ['chicanes', 'ascariPlan', 'flatKeepsSpeed', 'budget', 'acrossTheLine', 'parker', 'insideShortcut'];
    const missing = keys.filter((k) => !cases[k] || (k === 'chicanes' && cases[k].length < 2));
    console.log(`retarget search: ${laps} laps; ${info.join('; ')}`);
    console.log(`const RETARGET_CASES = ${JSON.stringify(cases, null, 4)};`);
    if (missing.length > 0) {
        console.log(`precondition lost, no case: ${missing.join(', ')}`);
    }
    console.log(`BENCH ${JSON.stringify({ tool: 'cut-sweep', mode: 'retarget', sim: SIM_VERSION, seconds: Math.round((Date.now() - started) / 1000), laps, missing })}`);
}
