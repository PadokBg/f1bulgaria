/**
 * Генерира тестовите фикстури за e2e валидацията (Pest →
 * tests/Fixtures/game/*.json) и манифеста им (tests/Fixtures/game/manifest.json):
 * обиколки от соло спауна (както играчите от SIM v4), записани заедно с
 * времената и пистата.
 *
 *   node scripts/game/make-fixture.mjs [--dry-run]
 *
 * --dry-run searches, checks and prints everything, and writes nothing.
 *
 * The fixtures (step 7 W3b R3, lead ruling LB-A16; the manifest is the shape
 * SERVER-AC's ValidateGameLapJobTest reads through fixtureCase()):
 *
 *   case        file                        the final rules give it
 *   t3-chord    rbr-lap-t3-chord.json       verified: a chord through Red Bull Ring's
 *                                           T3, more than 0.9 m off the track, that
 *                                           does not pay
 *   inside-cut  miami-lap-inside-cut.json   rejected 'cut': a paying shortcut
 *                                           through a corner's inside
 *   flat-cut    <slug>-lap-flat-cut.json    rejected 'cut': a paying chord taken flat
 *                                           (throttle 1, brake 0)
 *   cut         monza-lap-cut.json          rejected 'cut': a paying chicane chord,
 *                                           on Monza if one qualifies there, else on
 *                                           the first track that has one, renamed
 *                                           <slug>-lap-cut.json
 *   clean       monza-lap.json              verified, steerClass analog: the autopilot
 *   wide        monza-lap-wide.json         verified: a novice (pace 0.75, steering
 *                                           wobble 0.4) who runs past the track-limit
 *                                           margin and is forgiven, a lap v3 would
 *                                           have thrown away
 *   rolling     monza-lap-rolling.json      rejected (bad_trace): the clean driver
 *                                           after a full out-lap from the line, a
 *                                           client that skipped the spawn; valid live
 *                                           and faster
 *   uturn       monza-lap-uturn.json        rejected 'runup': the clean driver after a
 *                                           U-turn at the spawn, 250 m the wrong way
 *                                           and a U-turn back (sim.js SOLO_RUNUP);
 *                                           faster
 *   digital     monza-lap-digital.json      verified, steerClass digital: the shaped
 *                                           driver (INPUT's phone preset: keys through
 *                                           steerShaping.js and the automatic throttle)
 *                                           at pace 0.85
 *
 * Every fixture carries its "track". Every manifest row carries the case, the
 * file, the track, the verdict, the validator's reason (its status bad_trace
 * for the rolling lap), EP and the lap delta: the lap minus the same driver's
 * clean lap, i.e. the autopilot at the same pace without the chord or the
 * wobble (0 for the clean and the digital laps, which are their own).
 *
 * The oracle (lead ruling LB-A12, measured exactly as cut-sweep.mjs measures
 * it): EP, the excursion pay, is Σ max(0, T_env − T_lap) over the flying lap's
 * spans more than LIMIT_SPAN_OPEN past either edge (a span that ends in a stuck
 * recovery is left to the sim); T_env is the legal envelope, per centreline
 * metre the fastest on-track increment of the valid clean autopilot laps from
 * the solo spawn at ENVELOPE_PACES. paid is the same, whole-tick, over the
 * spans more than 0.9 m past an edge against the driver's clean lap itself.
 * A case is chosen by the oracle, never by the rule (LB-A15); its verdict is
 * the final rules', read from the server's replay.
 *
 * A fixture named "cut" pays (LB-A16): EP ≥ 0.2 s, or ≥ 0.3 s faster than the
 * same driver's clean lap with paid ≥ 0.3 s. The T3 chord does not pay: EP ≤
 * 0.1 s and at most 0.1 s faster than the clean lap (A2.1's tolerance).
 *
 * The searches (LB-A15's, in the fixed orders cut-sweep.mjs --retarget uses; a
 * chord is the bench's: the autopilot at the pace, but inside the corner
 * window it steers straight at the window's exit with the plan's pedals or
 * flat, and any recovery gives the window up), each taking its first case:
 *   cut         Monza's chicanes (Rettifilo, Roggia, Ascari) × plan, flat ×
 *               20/20, 20/15, 35/20, 50/30 × pace 1, 0.95, 0.85; then the other
 *               tracks' corners (their 20/20 windows) in index order. It pays
 *               and is rejected 'cut'.
 *   inside-cut  Miami 3256 m, 20/15, plan, 0.75 (LB-A16's named case); then the
 *               plan chords by pace 0.75, 0.85, 0.95, 1 × track (index order) ×
 *               20/15, 35/20, 50/30 × window. It pays, goes more than
 *               INSIDE_CUT_OPEN past the edge on a corner's inside and is
 *               rejected 'cut'; a valid one is a row lead ruling LB-A51 names,
 *               passed over.
 *   flat-cut    flat chords 40/20 at pace 1, Monza first, then index order. No
 *               stuck recovery; it pays and is rejected 'cut'.
 *   t3-chord    Red Bull Ring, the window over 1264 m (T3): 50/30 at 0.85 (the
 *               W2 line's +1.85 s chord, track-limits-selftest's), then 20/15,
 *               35/20, 50/30 × 0.75, 0.85, 0.95, 1, plan pedals. It is valid,
 *               more than 0.9 m off and does not pay.
 * If a case does not qualify, the script refuses and writes nothing.
 *
 * Every trace runs from the spawn (start = {spawn}), like every lap the server
 * accepts; the rolling lap's line snapshot is the point of that fixture. Before
 * anything is written, every trace must replay to the same lap through
 * replaySoloTrace (validate-lap.mjs's path), every verdict must be the one its
 * case expects, and a verified lap must stay out of review: not faster than its
 * track's fastBotMs (public/game-ghosts) by more than the review margin. The
 * manifest is replaced whole on every run.
 *
 * Пуска се след ВСЯКА промяна в физиката/симулацията (SIM_VERSION bump) или в
 * линията — иначе e2e тестът ще реже фикстурите като version_mismatch.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    INSIDE_CUT_OPEN,
    LIMIT_SPAN_OPEN,
    SIM_VERSION,
    createSimFromData,
    curvatureRanges,
    decodeTrace,
    encodeTrace,
    replaySoloTrace,
    soloSpawnIndex,
    steerClassOf,
} from '../../resources/js/game/sim.js';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';
import { createUturnRunupDriver } from './lib/runup-drivers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURE_DIR = 'tests/Fixtures/game';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
for (const arg of args) {
    if (arg !== '--dry-run') {
        console.error(`make-fixture: unknown argument ${arg}`);
        process.exit(2);
    }
}

/** v3 invalidated a lap after this many ticks off the asphalt. */
const V3_OFFTRACK_GRACE = 48;
/** The legal envelope's autopilot paces (LB-A12 rule 1; cut-sweep.mjs ENVELOPE_PACES). */
const ENVELOPE_PACES = [0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.18];
/** Off the track: the car's centre more than this past an edge (LB-A12, A2.1). */
const REAL_BEYOND = 0.9;
/** LB-A16: a "cut" pays EP ≥ 0.2 s, or is ≥ 0.3 s faster than its clean lap with paid ≥ 0.3 s. */
const PAY = { epMs: 200, deltaMs: 300, paidMs: 300 };
/** A2.1's tolerance: a valid chord that does not pay stays inside it. */
const NO_PAY = { epMs: 100, deltaMs: 100 };
/** config/game.php review.fast_bot_margin_ms (W3.8): a verified fixture must not land in review. */
const FAST_BOT_MARGIN_MS = 1000;
/** Red Bull Ring's T3 (track-limits-selftest's "RBR T3 chord", 1264 m). */
const T3_METRES = 1264;
const MAX_TICKS = 10 * 60 * 120;
/** cut-sweep.mjs's corner windows by name; 20/20 and 40/20 are its --retarget's own. */
const GEOMETRIES = {
    '20/20': { entry: 20, exit: 20, minPeak: 0.02 },
    '40/20': { entry: 40, exit: 20, minPeak: 0.02 },
    '20/15': { entry: 20, exit: 15, minPeak: 0.015 },
    '35/20': { entry: 35, exit: 20, minPeak: 0.015 },
    '50/30': { entry: 50, exit: 30, minPeak: 0.012 },
};
const TRACK_ORDER = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
const MONZA_FIRST = ['monza', ...TRACK_ORDER.filter((slug) => slug !== 'monza')];

const fail = (message) => {
    console.error(`Фикстурите НЕ са обновени: ${message}`);
    process.exit(1);
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ── Tracks, corner windows and the drivers (cut-sweep.mjs's) ─────────────────

const tracks = new Map();
/** @returns {{data: object, t: object}} the track's JSON and its prepared track */
function trackOf(slug) {
    if (!tracks.has(slug)) {
        const data = JSON.parse(readFileSync(join(ROOT, `public/game-tracks/${slug}.json`), 'utf8'));
        tracks.set(slug, { data, t: createSimFromData(data).track });
    }

    return tracks.get(slug);
}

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

/** cut-sweep.mjs's row key: the window's first corner's middle point, in metres. */
const atOf = (t, w) => `${Math.round(w.apex * t.spacing)}m`;

const autopilotDrive = (pace, wobble = 0) => (sim) => {
    const options = { pace };
    return (input, tick) => {
        driveAutopilot(sim, input, options);
        if (wobble) {
            // A novice: deterministic steering wobble, no Math.random.
            input.steer = clamp(input.steer + Math.sin(tick * 0.013) * wobble, -1, 1);
        }
    };
};

/** The bench's chord: inside window `w` the autopilot steers straight at the window's exit; any recovery gives it up. */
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

// ── The lap and the oracle (cut-sweep.mjs's runLap, EP and paid) ──────────────

/**
 * One lap from the solo spawn (or, rolling, from the line) to the first
 * finished flying lap, measured from the outside: the lap clock at each
 * centreline metre (whole ticks and interpolated), the metres the car's centre
 * spent more than LIMIT_SPAN_OPEN past an edge, the spans past LIMIT_SPAN_OPEN
 * (for EP) and past 0.9 m against `clean`'s clock (paid), the deepest point
 * past an edge and on a corner's inside, the stuck recoveries, and the
 * novice's counts (episodes past the margin, the longest run off the asphalt).
 *
 * @param {string} slug
 * @param {(sim: object) => (input: object, tick: number) => void} makeDrive
 */
function runLap(slug, makeDrive, { rolling = false, clean = null } = {}) {
    const sim = createSimFromData(trackOf(slug).data);
    sim.reset(false, rolling ? null : soloSpawnIndex(sim.track));
    resetAutopilotDriver(sim);
    const drive = makeDrive(sim);
    const t = sim.track;
    const length = Math.floor(t.length) + 1;
    const input = { steer: 0, throttle: 0, brake: 0 };
    const timeline = new Float64Array(length).fill(NaN);
    const exact = new Float64Array(length).fill(NaN);
    const off = new Uint8Array(length);
    const spans = [];
    let finished = null;
    let recoveries = 0;
    let maxBeyond = 0;
    let maxInside = 0;
    let beyondEpisodes = 0;
    let wasBeyond = false;
    let offRun = 0;
    let maxOffRun = 0;
    let reached = -1;
    let farthest = 0;
    let farthestTicks = 0;
    let wasOff = false;
    let paidSpan = null;
    let paidTicks = 0;
    let span = null;
    const closePaid = (metres, ticks) => {
        if (paidSpan !== null && clean !== null) {
            paidTicks += spanGainTicks(clean.timeline, paidSpan, metres, ticks);
        }
        paidSpan = null;
    };
    const closeSpan = (metres, ticks) => {
        if (span !== null && metres > span.metres) {
            spans.push({ from: span.metres, fromTicks: span.ticks, to: metres, toTicks: ticks });
        }
        span = null;
    };

    for (let tick = 0; tick < MAX_TICKS && !finished; tick++) {
        drive(input, tick);
        const wasRecovering = sim.recovering;
        const event = sim.tick(input);
        if (sim.recovering && !wasRecovering) {
            recoveries++;
        }
        if (sim.recovering) {
            paidSpan = null;
            span = null;
        }
        if (sim.phase === 'flying') {
            beyondEpisodes += sim.beyondLimits && !wasBeyond ? 1 : 0;
            offRun = sim.offSurface !== null ? offRun + 1 : 0;
            maxOffRun = Math.max(maxOffRun, offRun);
        }
        wasBeyond = sim.beyondLimits;
        if (sim.phase === 'flying' && sim.trackIndexHint !== null && !sim.recovering) {
            const h = sim.trackIndexHint;
            const lateral = (sim.state.x - t.xs[h]) * t.nx[h] + (sim.state.z - t.zs[h]) * t.nz[h];
            const beyond = Math.abs(lateral) - t.halfWidths[h];
            maxBeyond = Math.max(maxBeyond, beyond);
            if (sim.kerbSide[h] !== 0) {
                maxInside = Math.max(maxInside, lateral * sim.kerbSide[h] - t.halfWidths[h]);
            }
            const metres = sim.lastProgress * t.length;
            const isOff = beyond > LIMIT_SPAN_OPEN;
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
            if (beyond > REAL_BEYOND) {
                paidSpan ??= { metres, ticks: sim.lapTicks };
            } else {
                closePaid(metres, sim.lapTicks);
            }
            if (isOff) {
                span ??= { metres, ticks: sim.lapTicks };
            } else {
                closeSpan(metres, sim.lapTicks);
            }
        }
        if (event?.type === 'finished') {
            closePaid(t.length - 1, event.lapTicks);
            closeSpan(t.length - 1, event.lapTicks);
            timeline.fill(event.lapTicks, reached + 1);
            exact.fill(event.lapTicks, reached + 1);
            finished = event;
        }
    }

    return {
        finished,
        recoveries,
        maxBeyond,
        maxInside,
        beyondEpisodes,
        maxOffRun,
        timeline,
        exact,
        off,
        spans,
        paidMs: clean !== null ? Math.round(paidTicks * FIXED_DT * 1000) : null,
    };
}

/** Whole-tick gain of a span against a clean lap's clock (0 when it lost time, ran backwards or crossed the line). */
function spanGainTicks(timeline, span, metres, ticks) {
    const from = Math.floor(span.metres);
    const to = Math.floor(metres);
    if (!(to > from) || to >= timeline.length) {
        return 0;
    }
    const gain = timeline[to] - timeline[from] - (ticks - span.ticks);

    return Number.isFinite(gain) && gain > 0 ? gain : 0;
}

function envelopeAt(envelope, metres) {
    const m = Math.floor(metres);
    if (m + 1 >= envelope.length) {
        return envelope[envelope.length - 1];
    }

    return envelope[m] + (envelope[m + 1] - envelope[m]) * (metres - m);
}

/**
 * The legal envelope: per metre the fastest on-track increment of the laps; a
 * metre with none takes the slower of its nearest on-track neighbours (the
 * first and last metre look across the line).
 */
function buildEnvelope(laps) {
    const length = laps[0].exact.length;
    const increments = new Float64Array(length);
    for (let m = 1; m < length; m++) {
        let best = Infinity;
        for (const lap of laps) {
            const increment = lap.exact[m] - lap.exact[m - 1];
            if (Number.isFinite(increment) && lap.off[m] !== 1 && increment < best) {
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

/** EP of a lap: Σ max(0, T_env − T_lap) over its spans, ms. */
function epMsOf(lap, envelope) {
    let ticks = 0;
    for (const x of lap.spans) {
        const gain = envelopeAt(envelope, x.to) - envelopeAt(envelope, x.from) - (x.toTicks - x.fromTicks);
        ticks += gain > 0 ? gain : 0;
    }

    return Math.round(ticks * FIXED_DT * 1000);
}

const cleanLaps = new Map();
/** clean(pace): the autopilot's lap from the solo spawn at `pace`; null when it is not valid. */
function cleanLap(slug, pace) {
    const key = `${slug}|${pace}`;
    if (!cleanLaps.has(key)) {
        const lap = runLap(slug, autopilotDrive(pace));
        cleanLaps.set(key, lap.finished?.valid ? lap : null);
    }

    return cleanLaps.get(key);
}

const envelopes = new Map();
function envelopeFor(slug) {
    if (!envelopes.has(slug)) {
        const laps = ENVELOPE_PACES.map((pace) => cleanLap(slug, pace)).filter((lap) => lap !== null);
        if (laps.length === 0) {
            fail(`${slug}: no valid clean autopilot lap for the legal envelope`);
        }
        envelopes.set(slug, buildEnvelope(laps));
    }

    return envelopes.get(slug);
}

// ── The searches (LB-A15's, fixed order) ─────────────────────────────────────

let chordLaps = 0;
/** One chord lap with what the searches read: EP, the lap delta against clean(pace) and paid. */
function chordCase(slug, geometry, w, pace, pedals) {
    const { t } = trackOf(slug);
    const clean = cleanLap(slug, pace);
    const lap = runLap(slug, chordDrive(t, w, pace, pedals), { clean });
    chordLaps++;
    const finished = lap.finished;

    return {
        slug,
        at: atOf(t, w),
        geometry,
        pace,
        pedals,
        lap,
        epMs: finished ? epMsOf(lap, envelopeFor(slug)) : null,
        lapDeltaMs: finished && clean !== null ? finished.lapMs - clean.finished.lapMs : null,
        paidMs: lap.paidMs,
    };
}

const pays = (c) =>
    c.lap.finished !== null &&
    (c.epMs >= PAY.epMs || (c.lapDeltaMs !== null && c.lapDeltaMs <= -PAY.deltaMs && c.paidMs >= PAY.paidMs));
const rejectedCut = (c) => c.lap.finished !== null && c.lap.finished.valid === false && c.lap.finished.invalidation?.reason === 'cut';
const caseText = (c) => `${c.slug} ${c.at} ${c.geometry} ${c.pedals} ${c.pace}`;

/** The chicanes of a track: Monza's three by name, every other track's 20/20 windows in order. */
function cornersOf(slug) {
    const { t } = trackOf(slug);
    const base = cornerWindows(t, GEOMETRIES['20/20']);
    if (slug !== 'monza') {
        return base.map((w, k) => ({ name: `corner ${k + 1}`, progress: w.from / t.count }));
    }

    return [
        { name: 'Rettifilo', progress: base[0].from / t.count },
        { name: 'Roggia', progress: 0.312 },
        { name: 'Ascari', progress: 0.623 },
    ];
}

function searchCut() {
    for (const slug of MONZA_FIRST) {
        const { t } = trackOf(slug);
        for (const corner of cornersOf(slug)) {
            for (const pedals of ['plan', 'flat']) {
                for (const geometry of ['20/20', '20/15', '35/20', '50/30']) {
                    const w = cornerWindows(t, GEOMETRIES[geometry]).find((c) => Math.abs(c.from / t.count - corner.progress) < 0.02);
                    if (!w) {
                        continue;
                    }
                    for (const pace of [1, 0.95, 0.85]) {
                        const c = chordCase(slug, geometry, w, pace, pedals);
                        if (pays(c) && rejectedCut(c)) {
                            return { ...c, note: corner.name };
                        }
                    }
                }
            }
        }
    }

    return null;
}

function searchInsideCut() {
    const isInsideCut = (c) => pays(c) && c.lap.maxInside > INSIDE_CUT_OPEN && rejectedCut(c);
    {
        const { t } = trackOf('miami');
        const w = cornerWindows(t, GEOMETRIES['20/15']).find((c) => atOf(t, c) === '3256m');
        if (w) {
            const c = chordCase('miami', '20/15', w, 0.75, 'plan');
            if (isInsideCut(c)) {
                return { ...c, note: "LB-A16's named case" };
            }
            console.log(`  inside-cut: the named case ${caseText(c)} does not qualify (EP ${c.epMs} ms, Δ ${c.lapDeltaMs} ms, inside ${c.lap.maxInside.toFixed(2)} m, ${verdictText(c.lap.finished)}); the search's first case`);
        } else {
            console.log("  inside-cut: no 20/15 window at Miami 3256 m; the search's first case");
        }
    }
    for (const pace of [0.75, 0.85, 0.95, 1]) {
        for (const slug of TRACK_ORDER) {
            const { t } = trackOf(slug);
            for (const geometry of ['20/15', '35/20', '50/30']) {
                for (const w of cornerWindows(t, GEOMETRIES[geometry])) {
                    const c = chordCase(slug, geometry, w, pace, 'plan');
                    if (!pays(c) || c.lap.maxInside <= INSIDE_CUT_OPEN) {
                        continue;
                    }
                    if (c.lap.finished.valid) {
                        console.log(`  inside-cut: passed over the valid paying shortcut ${caseText(c)} (EP ${c.epMs} ms)`);
                        continue;
                    }
                    if (rejectedCut(c)) {
                        return { ...c, note: "the search's first case" };
                    }
                }
            }
        }
    }

    return null;
}

function searchFlatCut() {
    for (const slug of MONZA_FIRST) {
        const { t } = trackOf(slug);
        for (const w of cornerWindows(t, GEOMETRIES['40/20'])) {
            const c = chordCase(slug, '40/20', w, 1, 'flat');
            if (c.lap.finished !== null && c.lap.recoveries === 0 && pays(c) && rejectedCut(c)) {
                return { ...c, note: 'the first paying flat chord' };
            }
        }
    }

    return null;
}

function searchT3Chord() {
    const slug = 'red_bull_ring';
    const { t } = trackOf(slug);
    const index = Math.round(T3_METRES / t.spacing);
    const order = [['50/30', 0.85]];
    for (const geometry of ['20/15', '35/20', '50/30']) {
        for (const pace of [0.75, 0.85, 0.95, 1]) {
            if (!(geometry === '50/30' && pace === 0.85)) {
                order.push([geometry, pace]);
            }
        }
    }
    for (const [geometry, pace] of order) {
        const w = cornerWindows(t, GEOMETRIES[geometry]).find((c) => inWindow(index, c, t.count));
        if (!w) {
            continue;
        }
        const c = chordCase(slug, geometry, w, pace, 'plan');
        if (
            c.lap.finished?.valid === true &&
            c.lap.maxBeyond > REAL_BEYOND &&
            c.epMs <= NO_PAY.epMs &&
            c.lapDeltaMs !== null &&
            c.lapDeltaMs >= -NO_PAY.deltaMs
        ) {
            return { ...c, note: `T3 (${T3_METRES} m)` };
        }
    }

    return null;
}

// ── The server's view: the replay validate-lap.mjs runs ─────────────────────

function verdictText(finished) {
    if (!finished) {
        return 'DNF';
    }

    return finished.valid ? 'valid' : `invalid ${finished.invalidation?.reason ?? '?'}`;
}

/** fastBotMs of the track's official ghost, as ValidateGameLapJob reads it (null if it has none for this SIM_VERSION). */
function fastBotMsOf(slug) {
    try {
        const ghost = JSON.parse(readFileSync(join(ROOT, `public/game-ghosts/${slug}.json`), 'utf8'));

        return ghost?.v === SIM_VERSION && Number.isFinite(ghost.fastBotMs) && ghost.fastBotMs > 0 ? ghost.fastBotMs : null;
    } catch {
        return null;
    }
}

/**
 * What the server makes of a fixture: validate-lap.mjs refuses a trace without
 * the track's spawn (bad_trace) and otherwise replays it from the spawn; the
 * replay must equal the live lap.
 */
function serverVerdict(name, slug, finished) {
    const { data, t } = trackOf(slug);
    const trace = decodeTrace(encodeTrace(finished.trace));
    if (!trace || !trace.start || trace.start.spawn !== soloSpawnIndex(t)) {
        return { verdict: 'rejected', reason: 'bad_trace', steerClass: null };
    }
    const replay = replaySoloTrace(createSimFromData(data), trace);
    const same =
        replay &&
        replay.lapMs === finished.lapMs &&
        replay.valid === finished.valid &&
        JSON.stringify(replay.sectorsMs) === JSON.stringify(finished.sectorsMs) &&
        JSON.stringify(replay.invalidation) === JSON.stringify(finished.invalidation);
    if (!same) {
        fail(`the ${name} lap does not replay from the spawn`);
    }

    return {
        verdict: replay.valid ? 'verified' : 'rejected',
        reason: replay.valid ? null : replay.invalidation?.reason ?? null,
        steerClass: steerClassOf(trace.inputs),
    };
}

// ── The laps ─────────────────────────────────────────────────────────────────

// Clean: the autopilot at its own pace (1).
const clean = cleanLap('monza', 1);
if (!clean?.finished?.trace) {
    fail('автопилотът не завърши валидна обиколка');
}

// Novice.
const wide = runLap('monza', autopilotDrive(0.75, 0.4));
if (!wide.finished?.trace || !wide.finished.valid) {
    fail(`the novice lap is not valid (${JSON.stringify(wide.finished?.invalidation)})`);
}
if (wide.beyondEpisodes < 1) {
    fail('the novice never went past the track-limit margin');
}
if (wide.maxOffRun <= V3_OFFTRACK_GRACE) {
    fail('v3 would have accepted the novice lap too; the fixture proves nothing');
}
const noviceClean = cleanLap('monza', 0.75);
if (!noviceClean) {
    fail("the novice's clean lap (the autopilot at 0.75) is not valid");
}

// Rolling: the clean driver after a full out-lap (no spawn, a line snapshot).
const rolling = runLap('monza', autopilotDrive(1), { rolling: true });
if (
    !rolling.finished?.trace ||
    !rolling.finished.valid ||
    'spawn' in rolling.finished.trace.start ||
    rolling.finished.lapMs >= clean.finished.lapMs
) {
    fail('the rolling-start lap is not a faster valid lap with a line snapshot');
}

// U-turn: a flying start built from the spawn itself (no reverse gear, two
// tight U-turns on the asphalt), then the clean driver.
const uturn = runLap('monza', (sim) => createUturnRunupDriver(sim, { wrongWayIndex: soloSpawnIndex(sim.track) - Math.round(250 / sim.track.spacing) }).drive);
if (
    !uturn.finished?.trace ||
    uturn.finished.valid ||
    uturn.finished.invalidation?.reason !== 'runup' ||
    uturn.finished.lapMs >= clean.finished.lapMs
) {
    fail(`the U-turn lap is not a faster lap invalid with 'runup' (${JSON.stringify(uturn.finished?.invalidation)})`);
}

// Digital: the shaped driver, keys through steerShaping.js and the automatic throttle.
const digital = runLap('monza', (sim) => {
    const driver = createHumanDriver(sim, { ...HUMAN_PRESETS.phone, pace: 0.85 });
    driver.reset();
    return (input) => {
        driver.drive(input);
    };
});
if (!digital.finished?.trace || !digital.finished.valid || steerClassOf(digital.finished.trace.inputs) !== 'digital') {
    fail(`the shaped driver's lap is not a valid digital lap (${verdictText(digital.finished)})`);
}

const t3 = searchT3Chord() ?? fail("no chord through Red Bull Ring's T3 is valid, more than 0.9 m off and without pay");
const insideCut = searchInsideCut() ?? fail("no paying inside shortcut is rejected 'cut' (Miami 3256 m, then LB-A15's search)");
const flatCut = searchFlatCut() ?? fail("no paying flat chord is rejected 'cut' (LB-A15's flat search)");
const cut = searchCut() ?? fail("no paying chicane chord is rejected 'cut' (LB-A15's search, Monza first)");

const monzaEnvelope = envelopeFor('monza');
const entries = [
    { case: 't3-chord', file: 'rbr-lap-t3-chord.json', expect: { verdict: 'verified', reason: null }, ...fromChord(t3) },
    {
        case: 'inside-cut',
        file: insideCut.slug === 'miami' ? 'miami-lap-inside-cut.json' : `${insideCut.slug}-lap-inside-cut.json`,
        expect: { verdict: 'rejected', reason: 'cut' },
        ...fromChord(insideCut),
    },
    { case: 'flat-cut', file: `${flatCut.slug}-lap-flat-cut.json`, expect: { verdict: 'rejected', reason: 'cut' }, ...fromChord(flatCut) },
    {
        case: 'cut',
        file: cut.slug === 'monza' ? 'monza-lap-cut.json' : `${cut.slug}-lap-cut.json`,
        expect: { verdict: 'rejected', reason: 'cut' },
        ...fromChord(cut),
    },
    {
        case: 'clean',
        file: 'monza-lap.json',
        expect: { verdict: 'verified', reason: null, steerClass: 'analog' },
        ...fromLap('monza', clean, clean, 'the autopilot, pace 1'),
    },
    {
        case: 'wide',
        file: 'monza-lap-wide.json',
        expect: { verdict: 'verified', reason: null },
        ...fromLap('monza', wide, noviceClean, `the novice, pace 0.75, wobble 0.4; ${wide.beyondEpisodes} forgiven episodes past the margin, up to ${(wide.maxOffRun / 120).toFixed(1)} s off the asphalt (v3: invalid)`),
    },
    {
        case: 'rolling',
        file: 'monza-lap-rolling.json',
        expect: { verdict: 'rejected', reason: 'bad_trace' },
        ...fromLap('monza', rolling, clean, 'the autopilot after a full out-lap, no {spawn}: valid live'),
    },
    {
        case: 'uturn',
        file: 'monza-lap-uturn.json',
        expect: { verdict: 'rejected', reason: 'runup' },
        ...fromLap('monza', uturn, clean, 'the autopilot after a U-turn run-up from the spawn'),
    },
    {
        case: 'digital',
        file: 'monza-lap-digital.json',
        expect: { verdict: 'verified', reason: null, steerClass: 'digital' },
        ...fromLap('monza', digital, digital, 'the shaped driver (phone preset), pace 0.85'),
    },
];

function fromChord(c) {
    return {
        slug: c.slug,
        lap: c.lap,
        epMs: c.epMs,
        lapDeltaMs: c.lapDeltaMs,
        about: `${caseText(c)}, ${c.note}; past ${c.lap.maxBeyond.toFixed(2)} m, inside ${c.lap.maxInside.toFixed(2)} m, paid ${c.paidMs} ms, ${c.lap.recoveries} recoveries`,
    };
}

function fromLap(slug, lap, reference, about) {
    return {
        slug,
        lap,
        epMs: epMsOf(lap, slug === 'monza' ? monzaEnvelope : envelopeFor(slug)),
        lapDeltaMs: lap.finished.lapMs - reference.finished.lapMs,
        about: `${about}; past ${lap.maxBeyond.toFixed(2)} m, ${lap.recoveries} recoveries`,
    };
}

// ── The checks, then the files ──────────────────────────────────────────────

const rows = [];
for (const entry of entries) {
    const { finished } = entry.lap;
    if (!finished?.trace || !Array.isArray(finished.sectorsMs) || finished.sectorsMs.length !== 3) {
        fail(`the ${entry.case} lap has no trace or no three sectors`);
    }
    const server = serverVerdict(entry.case, entry.slug, finished);
    if (server.verdict !== entry.expect.verdict || server.reason !== entry.expect.reason) {
        fail(`the ${entry.case} lap is ${server.verdict} (${server.reason}), not ${entry.expect.verdict} (${entry.expect.reason})`);
    }
    if (entry.expect.steerClass && server.steerClass !== entry.expect.steerClass) {
        fail(`the ${entry.case} lap steers ${server.steerClass}, not ${entry.expect.steerClass}`);
    }
    if (server.verdict === 'verified') {
        const fastBotMs = fastBotMsOf(entry.slug);
        if (fastBotMs !== null && finished.lapMs < fastBotMs - FAST_BOT_MARGIN_MS) {
            fail(`the ${entry.case} lap (${finished.lapMs} ms) would go to review: fastBotMs ${fastBotMs} ms`);
        }
    }
    entry.server = server;
    rows.push({
        case: entry.case,
        file: entry.file,
        track: entry.slug,
        verdict: server.verdict,
        reason: server.reason,
        ep_ms: entry.epMs,
        lap_delta_ms: entry.lapDeltaMs,
    });
}
if (new Set(rows.map((row) => row.case)).size !== rows.length || new Set(rows.map((row) => row.file)).size !== rows.length) {
    fail('two manifest rows share a case or a file');
}

const signed = (ms) => (ms === null ? 'null' : `${ms > 0 ? '+' : ''}${ms}`);
console.log(`Търсене: ${chordLaps} обиколки с хорда (LB-A15).`);
for (const entry of entries) {
    const { finished } = entry.lap;
    console.log(
        `  ${entry.case.padEnd(10)} ${entry.file.padEnd(31)} ${entry.slug.padEnd(13)} ${entry.server.verdict}` +
            `${entry.server.reason ? ` '${entry.server.reason}'` : ''}, EP ${entry.epMs} ms, Δ ${signed(entry.lapDeltaMs)} ms, ` +
            `${finished.lapMs} ms${entry.server.steerClass ? `, ${entry.server.steerClass}` : ''} — ${entry.about}`
    );
}

const rowText = (row) => `{${Object.entries(row).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')}}`;
const manifestText =
    `{\n    "generated_by": "scripts/game/make-fixture.mjs",\n    "sim_version": ${SIM_VERSION},\n    "fixtures": [\n` +
    `${rows.map((row) => `        ${rowText(row)}`).join(',\n')}\n    ]\n}\n`;
const manifest = JSON.parse(manifestText);
if (manifest.sim_version !== SIM_VERSION || JSON.stringify(manifest.fixtures) !== JSON.stringify(rows)) {
    fail('the manifest does not read back');
}

if (DRY_RUN) {
    console.log(`--dry-run: нищо не е записано (${entries.length} фикстури и манифестът).`);
    process.exit(0);
}

for (const entry of entries) {
    const { finished } = entry.lap;
    writeFileSync(
        join(ROOT, FIXTURE_DIR, entry.file),
        JSON.stringify({
            track: entry.slug,
            lap_ms: finished.lapMs,
            sectors_ms: finished.sectorsMs,
            sim_version: SIM_VERSION,
            trace: encodeTrace(finished.trace),
        })
    );
}
writeFileSync(join(ROOT, FIXTURE_DIR, 'manifest.json'), manifestText);

console.log(`Фикстури обновени (sim v${SIM_VERSION}, от соло спауна): ${entries.length} обиколки и ${FIXTURE_DIR}/manifest.json.`);
