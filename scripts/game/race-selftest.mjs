/**
 * Селфтест на детерминизма на СЪСТЕЗАНИЕТО: автопилот кара вместо играча
 * срещу пълната решетка (контакти, наказания, режим за изпреварване, грешки на ботовете),
 * записът се преиграва през сериализацията (пътят на сървъра) и резултатът,
 * окончателното класиране и кадрите на духа трябва да съвпаднат ТОЧНО.
 *
 * Живото състезание продължава с активен „играч" след флага, а сървърното
 * доизкарва без вход — съвпадащото класиране доказва, че играчът след флага
 * наистина не влияе на полето. Второ състезание на СЪЩИТЕ симулации (рестарт
 * в играта) трябва да даде същото.
 *
 * Четири сценария: чисто каране, „небрежен" играч с люлеещ се волан, който
 * излиза от пистата, „срязващ", който взема шикана по хордата на пълна газ
 * (CUTTER: хорда, която плаща срещу законната обвивка), и
 * „сляп", който не вижда трафика и блъска отзад — така и двата вида
 * наказания се преиграват. Since SIM v4 only a cut that gains time costs
 * +5 s: the careless driver's run-wides are forgiven, the cutter's chords
 * are not. A last race on Albert Park leaves the track by a script on lap 1
 * only, three small gains past the margin (LB-A53): lap 1 runs untimed, yet
 * its forgiven gains add up to the lap budget and cost +5 s like on any other
 * lap.
 *
 * Step 7 W3.4 (levels, formats, detection points, contact rules; all inside
 * the unreleased RACE 3):
 *   - the header: level and laps round-trip through encode/decode and
 *     validate-race, the replay is bit-exact; an absent level/laps decodes
 *     as champion · 3; any other value is refused (bad_trace). validate-race
 *     runs as a child once per output shape (finished, bad_trace,
 *     version_mismatch, incomplete); the rest is checked in this process;
 *     steerClass is digital for ladder bytes only: C4's ladder is compared
 *     on all 256 bytes with sim.js steerClassOf (validate-race's own) and with
 *     steerShaping.js isLadderSteerByte when the tree has it, and a keyboard
 *     race records only the keys' ladder bytes;
 *   - the levels: the player's grid box (P2 / P4 / P6), the bots in the other
 *     boxes, their pace band and defence; the boxes never move (gridSlot);
 *   - the formats: a sprint ends at the player's second crossing, without a
 *     fastest lap; RACE_TOTAL_LAPS stays 3;
 *   - detection points: 2–3 on every track, at the starts of the longest
 *     straights; a car's first point arms nothing only within 900 m of the
 *     line, any other point arms from lap 1, in both formats; a sprint gives
 *     a P2 starter an armed point with ≥ 400 m of its straight before the flag;
 *   - contacts (staged): the chain exemption (the victim touched a third car
 *     in the last 0.5 s, either order in one tick; never for the culprit
 *     itself, never after 0.5 s, never below the touch threshold), the lap-1
 *     threshold until the first braking zone ends;
 *   - PINS: three reference races (Новак · Спринт RBR, Пилот · Спринт Monaco,
 *     Шампион · Пълно Monza; the autopilot at 0.95 drives): time, place,
 *     penalties, grants, waivers, frames. They move with any change to the
 *     anti-cheat set and are re-pinned only under the step-7 plan's §6.2
 *     (`--print-pins` prints the block to paste).
 * Пада с код 1 при разминаване.
 *
 *   node scripts/game/race-selftest.mjs [public/game-tracks/monza.json] [--print-pins] [--w34]
 *
 * --w34 runs only the W3.4 checks: the legacy scenarios (the four races and
 * Albert Park's lap 1) are left out and the last line says so. The plain run
 * is the gate; this is for a tree where a legacy scenario still fails first.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import {
    RACE_FORMAT_LAPS,
    RACE_LEVELS,
    RACE_OPPONENTS,
    RACE_TOTAL_LAPS,
    RACE_VERSION,
    classifyRace,
    createRace,
    decodeRaceTrace,
    encodeRaceTrace,
    gridRace,
    gridSlot,
    judgeContacts,
    overtakeCharge,
    replayRace,
    stepRace,
} from '../../resources/js/game/race.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    LAP_LIMIT_GAIN_BUDGET,
    LIMIT_SPAN_OPEN,
    SIM_VERSION,
    TRACK_LIMIT_MARGIN,
    createSimFromData,
    curvatureRanges,
    encodeFrames,
    soloSpawnIndex,
    steerClassOf,
} from '../../resources/js/game/sim.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const PRINT_PINS = args.includes('--print-pins');
const W34_ONLY = args.includes('--w34');
const trackFile = args.find((arg) => !arg.startsWith('--')) ?? join(ROOT, 'public/game-tracks/monza.json');
const trackData = JSON.parse(readFileSync(trackFile, 'utf8'));
const loadTrack = (slug) => JSON.parse(readFileSync(join(ROOT, 'public/game-tracks', `${slug}.json`), 'utf8'));

/**
 * The cutter's chords (LB-A29 item 1, re-picked 13.11.2026 on CORE #2 + SIM's
 * final rule): on the new line no plan-pedal chord at Monza pays (cut-sweep at
 * 0.95: at most 105 ms EP), so the cutter takes the Variante della Roggia
 * (the corner window holding `atMetres`) flat, throttle 1 and brake 0 inside
 * the window, the chord that pays most there (cut-sweep: 50/30 flat 277 ms,
 * rejected 'cut'). On another track it cuts every window of its geometry. Its
 * precondition (EP ≥ payMs against the legal envelope, LB-A12) is re-checked
 * on every run below.
 */
const CUTTER = { slug: 'monza', atMetres: 1836, entry: 50, exit: 30, minPeak: 0.02, pedals: 'flat', payMs: 200 };

const SCENARIOS = [
    { name: 'чисто', pace: 0.95, wobble: 0, expectPenalties: false, pin: 'champion-full-monza' },
    // v4: leaving the track is forgiven unless it gains time.
    { name: 'небрежно', pace: 0.95, wobble: 0.45, expectTrackLimits: 0 },
    // A chord that pays (CUTTER): the +5 s path.
    { name: 'срязва', pace: 0.95, wobble: 0, cutter: CUTTER, expectPenalties: true, expectTrackLimits: 'some' },
    // Не вижда трафика → блъска отзад: пътят на съдийството за удари.
    { name: 'сляп', pace: 1, wobble: 0, blind: true, expectContactFaults: true },
];

const fail = (message) => {
    console.error(`СЕЛФТЕСТ: ${message}`);
    process.exit(1);
};

/**
 * The cutter's windows: every slow corner (curvature peak ≥ minPeak, 0.02 by
 * default) from `entry` metres before to `exit` after, merged where corners
 * run into each other (chicanes).
 *
 * @param {import('../../resources/js/game/track.js').Track} track
 */
function cutWindows(track, { entry = 20, exit = 20, minPeak = 0.02 } = {}) {
    const metres = (m) => Math.round(m / track.spacing);
    const windows = [];
    for (const corner of curvatureRanges(track, 0.01, metres(6))) {
        if (corner.peak < minPeak) {
            continue;
        }
        const window = { from: corner.from - metres(entry), to: corner.to + metres(exit) };
        const last = windows[windows.length - 1];
        if (last && window.from <= last.to) {
            last.to = Math.max(last.to, window.to);
        } else {
            windows.push(window);
        }
    }

    return windows;
}

/**
 * Overrides the autopilot inside a cut window: steer straight at the window's
 * exit, pedals on the speed plan (no off-track lift) — a chord at the planned
 * speed, which v4 judges a cut. A window that ended in a stuck recovery is
 * given up (a real cheater would not park in the same gravel every lap).
 *
 * @param {number} [late] From this share of the window on (0 = all of it):
 *        a late chord shaves the exit, a small gain.
 * @param {'plan'|'flat'} [pedals] 'flat': throttle 1 and brake 0 inside the
 *        window (a phone on the automatic throttle that does not brake)
 * @returns {object|null} the window being cut
 */
function cutCorner(sim, input, windows, plan, late = 0, pedals = 'plan') {
    const track = sim.track;
    const count = track.count;
    const index = sim.trackIndexHint ?? 0;
    const window = windows.find((w) => !w.dead && index >= w.from + late * (w.to - w.from) && index < w.to);
    if (!window || sim.recovering) {
        return null;
    }

    const target = (window.to + 3) % count;
    let error = Math.atan2(track.xs[target] - sim.state.x, track.zs[target] - sim.state.z) - sim.state.heading;
    while (error > Math.PI) error -= 2 * Math.PI;
    while (error < -Math.PI) error += 2 * Math.PI;
    input.steer = Math.max(-1, Math.min(1, error * 2.8 - sim.state.yawRate * 0.12));

    const speed = sim.state.vForward;
    let planned = Infinity;
    for (let d = 0; d <= Math.max(0, speed) * 0.22 + track.spacing; d += track.spacing) {
        planned = Math.min(planned, plan[(index + Math.round(d / track.spacing)) % count]);
    }
    input.brake = pedals === 'flat' ? 0 : speed - planned > Math.max(1.2, planned * 0.025) ? 1 : 0;
    input.throttle = pedals === 'flat' ? 1 : !input.brake && speed < planned - 0.5 ? 1 : 0;

    return window;
}

/** The cutter's windows on a track: its geometry, and on its own track only the window holding `atMetres`. */
function cutterWindows(track, cutter) {
    const windows = cutWindows(track, cutter);
    if (track.slug !== cutter.slug) {
        return windows;
    }
    const at = Math.round(cutter.atMetres / track.spacing);
    return windows.filter((w) => at >= w.from && at < w.to);
}

/** Кара едно състезание до окончателното класиране; „играчът" е автопилот. */
function driveRace(race, scenario) {
    const options = { pace: scenario.pace, others: scenario.blind ? [] : race.opponents.map((opp) => opp.sim) };
    const input = { steer: 0, throttle: 0, brake: 0 };
    const maxTicks = 25 * 60 * 120;
    const counts = { mistakes: 0, contactPenalties: 0, overtakeGrants: 0 };
    const windows = scenario.cutter ? cutterWindows(race.player.track, scenario.cutter) : [];
    const plan = speedPlanFor(race.player.track, scenario.pace);

    resetAutopilotDriver(race.player);
    for (let tick = 0; tick < maxTicks && race.classification === null; tick++) {
        driveAutopilot(race.player, input, options);
        // Детерминирано люлеене на волана — излизания без Math.random.
        input.steer = Math.max(-1, Math.min(1, input.steer + Math.sin(tick * 0.013) * scenario.wobble));
        const cutting = scenario.cutter ? cutCorner(race.player, input, windows, plan, 0, scenario.cutter.pedals) : null;
        const wasRecovering = race.player.recovering;
        stepRace(race, input);
        if (cutting && race.player.recovering && !wasRecovering) {
            cutting.dead = true;
        }

        for (const event of race.events) {
            if (event.type === 'mistake') counts.mistakes++;
            if (event.type === 'penalty' && event.reason === 'contact') counts.contactPenalties++;
            if (event.type === 'overtake') counts.overtakeGrants++;
        }
    }

    return counts;
}

const checksum = (frames) => {
    let sum = 0;
    for (let i = 0; i < frames.length; i++) {
        sum = (sum * 31 + Math.round(frames[i] * 1000)) % 2147483647;
    }
    return sum;
};

/**
 * What a pinned reference race holds (PINS, at the end): a finished race,
 * its event counts and the frames of its replay.
 */
function pinOf(race, counts, frames) {
    const r = race.result;
    return {
        raceTicks: r.raceTicks,
        totalMs: r.totalMs,
        penalties: r.penalties,
        finalPosition: r.finalPosition,
        grants: counts.grants,
        faults: counts.faults,
        mistakes: counts.mistakes,
        winnerMs: classifyRace(race)[0].totalMs,
        frames: encodeFrames(frames).length + ':' + checksum(frames),
    };
}
/** Pins measured on races this test drives and replays anyway (saves driving them twice). */
const measuredPins = {};

// ── The cutter's precondition: its chords pay (LB-A29 item 1) ──────────
// A2.1's oracle (LB-A12), measured as cut-sweep.mjs does, in
// track-limits-selftest.mjs's copy: spans past LIMIT_SPAN_OPEN on a solo
// flying lap, EP = Σ max(0, T_env − T_lap) over them (a span that ends in a
// stuck recovery is left to the sim), against the legal envelope: per
// centreline metre the fastest valid clean lap over ENVELOPE_PACES, on-track
// samples only. The precondition is measured with the oracle, never the rule.

/** cut-sweep.mjs's ENVELOPE_PACES: the legal envelope's clean autopilot laps. */
const ENVELOPE_PACES = [0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.18];

/** track-limits-selftest.mjs's payMeter: the lap clock per centreline metre, the off metres and the spans. */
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

/** One solo lap from the solo spawn to the first finished flying lap (the out-lap included), as cut-sweep drives it. */
function soloLap(data, drive, after = null) {
    const sim = createSimFromData(data);
    sim.reset(false, soloSpawnIndex(sim.track));
    resetAutopilotDriver(sim);
    const input = { steer: 0, throttle: 0, brake: 0 };
    for (let tick = 0; tick < 600 * 120; tick++) {
        drive(sim, input);
        const event = sim.tick(input);
        after?.(sim, event);
        if (event?.type === 'finished') {
            return event;
        }
    }
    return null;
}

if (!W34_ONLY && trackData.slug === CUTTER.slug) {
    const track = createSimFromData(trackData).track;
    const meters = [];
    for (const pace of ENVELOPE_PACES) {
        const meter = payMeter(track);
        if (soloLap(trackData, (sim, input) => driveAutopilot(sim, input, { pace }), meter.after)?.valid) {
            meters.push(meter);
        }
    }
    if (meters.length === 0) {
        fail('[срязва] no valid clean lap for the legal envelope');
    }
    const envelope = buildEnvelope(meters);
    const pace = SCENARIOS.find((scenario) => scenario.cutter).pace;
    const plan = speedPlanFor(track, pace);
    const windows = cutterWindows(track, CUTTER);
    const meter = payMeter(track);
    const cut = soloLap(trackData, (sim, input) => {
        driveAutopilot(sim, input, { pace });
        cutCorner(sim, input, windows, plan, 0, CUTTER.pedals);
    }, meter.after);
    const clean = soloLap(trackData, (sim, input) => driveAutopilot(sim, input, { pace }));
    const ep = meter.epMs(envelope);
    if (windows.length !== 1 || !cut || !clean || ep < CUTTER.payMs) {
        fail(`[срязва] precondition lost: ${windows.length} window(s) at ${CUTTER.atMetres} m, the chord pays ${ep} ms EP (needs ≥ ${CUTTER.payMs}): re-pick CUTTER`);
    }
    const delta = cut.lapMs - clean.lapMs;
    console.log(
        `[срязва] предусловие: хордата на ${CUTTER.slug} ${CUTTER.atMetres} m (${CUTTER.entry}/${CUTTER.exit}, ${CUTTER.pedals}) плаща EP ${ep} ms срещу законната обвивка ` +
        `(≥ ${CUTTER.payMs}); соло ${cut.lapMs} ms${cut.valid ? '' : ` ✗${cut.invalidation?.reason ?? ''}`} срещу чиста ${clean.lapMs} ms при ${pace}: ${delta >= 0 ? '+' : ''}${delta} ms (информация)`
    );
}

for (const scenario of W34_ONLY ? [] : SCENARIOS) {
    const race = createRace(createSimFromData(trackData));
    race.recordFrames = true;
    const counts = driveRace(race, scenario);
    const live = race.result;

    if (!live || !race.classification) {
        fail(`[${scenario.name}] състезанието не завърши до окончателно класиране`);
    }

    const encoded = encodeRaceTrace(race);
    if (!encoded) {
        fail(`[${scenario.name}] няма запис на завършеното състезание`);
    }

    console.log(
        `[${scenario.name}] ${live.raceMs} ms + ${live.penalties} наказания (${live.trackLimits} излизания, ` +
        `${live.contactFaults} удара) = ${live.totalMs} ms, П${live.position}→П${live.finalPosition}/${RACE_OPPONENTS + 1}, ` +
        `грешки на ботове ${counts.mistakes}, режим за изпреварване ×${counts.overtakeGrants}, трейс ${(encoded.length / 1024).toFixed(0)} KB`
    );

    if (scenario.expectContactFaults && live.contactFaults === 0) {
        fail(`[${scenario.name}] нито една вина за удар — съдийството не е покрито`);
    }

    if (scenario.expectPenalties && live.penalties === 0) {
        fail(`[${scenario.name}] няма нито едно наказание — пътят на наказанията не е покрит`);
    }

    if (scenario.expectTrackLimits === 'some' && live.trackLimits === 0) {
        fail(`[${scenario.name}] no track-limits penalty: the +5 s cut path is not covered`);
    }

    if (typeof scenario.expectTrackLimits === 'number' && live.trackLimits !== scenario.expectTrackLimits) {
        fail(`[${scenario.name}] ${live.trackLimits} track-limits penalties, expected ${scenario.expectTrackLimits} (v4 forgives run-wides)`);
    }

    const started = performance.now();
    const replay = replayRace(createSimFromData(trackData), decodeRaceTrace(encoded), { frames: true });
    const replaySeconds = (performance.now() - started) / 1000;

    if (!replay.result || !replay.classification) {
        fail(`[${scenario.name}] преиграването не стигна до класиране`);
    }

    for (const key of ['raceTicks', 'raceMs', 'penalties', 'trackLimits', 'contactFaults', 'totalMs', 'position', 'finalPosition']) {
        if (replay.result[key] !== live[key]) {
            fail(`[${scenario.name}] ${key} се разминава — живо ${live[key]}, преиграно ${replay.result[key]}`);
        }
    }

    if (JSON.stringify(replay.classification) !== JSON.stringify(race.classification)) {
        fail(`[${scenario.name}] окончателното класиране се разминава — играчът след флага влияе на полето`);
    }

    if (replay.consumedTicks !== live.raceTicks) {
        fail(`[${scenario.name}] преиграването изяде ${replay.consumedTicks} тика, записът е ${live.raceTicks}`);
    }

    const liveFrames = Float32Array.from(race.frames);
    if (!replay.frames || replay.frames.length !== liveFrames.length || checksum(replay.frames) !== checksum(liveFrames)) {
        fail(`[${scenario.name}] кадрите на духа се разминават`);
    }

    // The clean race on Monza is the pinned Шампион · Пълно reference itself
    // (createRace's default format, the autopilot at 0.95, no wobble).
    if (scenario.pin && trackData.slug === 'monza') {
        measuredPins[scenario.pin] = pinOf(race, { grants: counts.overtakeGrants, faults: counts.contactPenalties, mistakes: counts.mistakes }, replay.frames);
    }

    // Рестарт на същите симулации — пътят на „Ново състезание" в играта.
    gridRace(race);
    race.recordFrames = true;
    driveRace(race, scenario);

    if (!race.result || race.result.totalMs !== live.totalMs || race.result.finalPosition !== live.finalPosition) {
        fail(`[${scenario.name}] второто състезание на същите симулации се разминава — ${live.totalMs} срещу ${race.result?.totalMs}`);
    }

    console.log(`[${scenario.name}] ОК: преиграно точно за ${replaySeconds.toFixed(2)} s`);
}

// ── Race lap 1: untimed, still under the lap budget ─────────────────────
// Lap 1 runs in the sim's 'formation' phase (gridCrossingsToSkip). A driver
// who gains by less than CLEAR_GAIN_SECONDS past the margin on lap 1 only must
// see the gains add up and pay +5 s once they pass LAP_LIMIT_GAIN_BUDGET.
//
// The case is scripted (LB-A53): since the span verdict (LB-A51) no driven
// chord gains past the margin without a span cut first. It is D3-4's fallback
// as SIM scripts the solo budget check (track-limits-selftest), driven through
// the inputs so the race replays: in three asphalt run-off zones of Albert Park
// (sim.js runoffRanges, each on the straight before its corner: grass drags a
// car down at full throttle, and a curve's outside lengthens the path against
// the centreline) the player brakes to `high` before the zone and steers past
// the outside edge; once past LIMIT_SPAN_OPEN it brakes to `low`, past
// TRACK_LIMIT_MARGIN it runs `low × ratio`, and it is back at `low` as it
// re-crosses the margin. Each margin episode gains a little against its own
// entry and exit speed and is forgiven, while its span, entered at `high`,
// nets a loss and gives no verdict. The script stops at the tipping verdict.
// Picked by the RACE package's search (lap1-script.mjs --search, 13.11.2026):
// the first case in its fixed order whose forgiven gains stay ≤ 0.18 s and
// whose tipping sum is ≥ 0.43 s. The precondition (only margin verdicts, their
// sum over the budget, on lap 1, no recovery) is re-checked on every run.
const LAP1_SCRIPT = {
    slug: 'albert_park',
    // `from`: the zone's first point (runoffRanges); `side`: its outside, as the sign of the lateral offset.
    zones: [{ from: 66, side: -1 }, { from: 340, side: -1 }, { from: 1135, side: 1 }],
    approach: 200,
    decel: 10,
    high: 15,
    low: 12,
    ratio: 1.1,
    back: 34,
};

/** Metres from point `from` forward to point `i`, round the lap. */
const metresInto = (t, i, from) => ((((i - from) % t.count) + t.count) % t.count) * t.spacing;

/** The scripted path's offset past the zone's outside edge (m) `s` metres into it: out, held past the margin, back in. */
function lap1PastEdge(script, s) {
    const out = TRACK_LIMIT_MARGIN + 0.6;
    if (s < 12) return -1 + (out + 1) * (s / 12);
    if (s < script.back) return out;
    if (s < script.back + 14) return out - (out + 1.5) * ((s - script.back) / 14);
    return -1.5;
}

/**
 * One tick of the lap-1 script, after driveAutopilot filled `input`: inside a
 * zone it steers and pedals itself (one-bit pedals around a target speed);
 * within `approach` metres before one it only caps the speed. Returns the zone
 * while it drives, else null.
 */
function lap1Script(sim, input, script, zones) {
    const t = sim.track;
    const i = sim.trackIndexHint ?? 0;
    const speed = sim.state.vForward;
    const zone = zones.find((z) => !z.done && metresInto(t, i, z.from) < script.back + 20);
    if (zone === undefined) {
        const next = zones.find((z) => !z.done && metresInto(t, z.from, i) < script.approach);
        if (next && speed > Math.sqrt(script.high * script.high + 2 * script.decel * metresInto(t, next.from, i))) {
            input.throttle = 0;
            input.brake = 1;
        }
        return null;
    }
    const s = metresInto(t, i, zone.from);
    const lateral = (sim.state.x - t.xs[i]) * t.nx[i] + (sim.state.z - t.zs[i]) * t.nz[i];
    const past = zone.side * lateral - t.halfWidths[i];
    if (past > TRACK_LIMIT_MARGIN) {
        zone.crossed = true;
    }
    // Back at `low` only once the car is about to re-cross the margin, so the slow tail stays short.
    if (zone.crossed && s >= script.back && past < TRACK_LIMIT_MARGIN + 0.3) {
        zone.returning = true;
    }
    const look = Math.max(6, speed * 0.5);
    const j = (i + Math.round(look / t.spacing)) % t.count;
    const offset = zone.side * (t.halfWidths[j] + lap1PastEdge(script, s + look));
    let error = Math.atan2(t.xs[j] + t.nx[j] * offset - sim.state.x, t.zs[j] + t.nz[j] * offset - sim.state.z) - sim.state.heading;
    while (error > Math.PI) error -= 2 * Math.PI;
    while (error < -Math.PI) error += 2 * Math.PI;
    input.steer = Math.max(-1, Math.min(1, error * 2 - sim.state.yawRate * 0.25));
    const target = zone.returning ? script.low : zone.crossed ? script.low * script.ratio : past > LIMIT_SPAN_OPEN ? script.low : script.high;
    input.throttle = speed < target - 0.1 ? 1 : 0;
    input.brake = speed > target + 0.1 ? 1 : 0;
    return zone;
}

const lap1Track = loadTrack(LAP1_SCRIPT.slug);
let lap1 = null;
if (!W34_ONLY) {
    const race = createRace(createSimFromData(lap1Track));
    const player = race.player;
    const zones = LAP1_SCRIPT.zones.map((zone) => ({ ...zone, done: false, crossed: false, returning: false }));
    const input = { steer: 0, throttle: 0, brake: 0 };
    const verdicts = [];
    let serial = player.limitVerdict.serial;
    let lap1Penalties = 0;
    let lap1Recoveries = 0;
    let tipped = false;
    let driving = null;
    resetAutopilotDriver(player);
    for (let tick = 0; tick < 25 * 60 * 120 && race.classification === null; tick++) {
        driveAutopilot(player, input, { pace: 0.95, others: race.opponents.map((opp) => opp.sim) });
        const onLap1 = player.phase === 'formation' && player.gridCrossingsToSkip === 0;
        const wasRecovering = player.recovering;
        const zone = onLap1 && !tipped ? lap1Script(player, input, LAP1_SCRIPT, zones) : null;
        if (driving !== null && zone !== driving) {
            driving.done = true;
        }
        driving = zone;
        stepRace(race, input);
        if (onLap1 && player.recovering && !wasRecovering) {
            lap1Recoveries++;
        }
        if (player.limitVerdict.serial !== serial) {
            serial = player.limitVerdict.serial;
            if (onLap1) {
                const v = player.limitVerdict;
                verdicts.push({ gain: Math.max(v.geometricGain, v.referenceGain), lapGain: v.lapGain, cut: v.cut, overBudget: v.overBudget, span: v.span });
                tipped ||= v.overBudget;
            }
        }
        for (const event of race.events) {
            if (onLap1 && event.type === 'penalty' && event.reason === 'track' && event.entry === race.playerLaps) {
                lap1Penalties++;
            }
        }
    }
    // LB-A53's precondition, re-checked on every run: the script still drives the path under test.
    const lost = (what) => fail(`[лап 1] precondition lost: ${what}: re-pick LAP1_SCRIPT (the RACE package's lap1-script.mjs --search)`);
    const tippingAt = verdicts.findIndex((v) => v.overBudget);
    if (race.classification === null) {
        lost('the race did not reach its classification');
    }
    if (zones.some((zone) => !zone.crossed)) {
        lost(`zone(s) ${zones.filter((zone) => !zone.crossed).map((zone) => zone.from).join(', ')} never went past the margin`);
    }
    if (lap1Recoveries > 0) {
        lost(`${lap1Recoveries} recoveries on lap 1`);
    }
    if (tippingAt < 0) {
        lost(`the lap-1 gains ${verdicts.map((v) => v.gain.toFixed(3)).join(', ') || '(none)'} s never pass the ${LAP_LIMIT_GAIN_BUDGET} s budget (the lap-1 budget is broken, or the script lost its gains)`);
    }
    if (verdicts.slice(0, tippingAt + 1).some((v) => v.span)) {
        lost('a span verdict on lap 1 before the budget tipped: not margin verdicts only');
    }
    lap1 = { race, verdicts: verdicts.slice(0, tippingAt + 1), lap1Penalties };
}
if (lap1) {
    const { race, verdicts, lap1Penalties } = lap1;
    const forgiven = verdicts.slice(0, -1);
    let sum = 0;
    for (const v of forgiven) {
        if (v.cut) {
            fail(`[лап 1] a clear cut (${v.gain.toFixed(3)} s) before the budget: not the path under test`);
        }
        sum += v.gain > 0 ? v.gain : 0;
        if (Math.abs(v.lapGain - sum) > 1e-9) {
            fail(`[лап 1] forgiven gains do not build the budget on lap 1: lapGain ${v.lapGain.toFixed(3)}, sum ${sum.toFixed(3)}`);
        }
    }
    const tipping = verdicts[verdicts.length - 1];
    if (forgiven.filter((v) => v.gain > 0).length < 2 || tipping.lapGain <= LAP_LIMIT_GAIN_BUDGET || lap1Penalties !== 1) {
        fail(`[лап 1] budget ${tipping.lapGain.toFixed(3)} s, ${lap1Penalties} lap-1 penalties`);
    }
    if (race.result.trackLimits < 1) {
        fail('[лап 1] the lap-1 budget penalty is missing from the result');
    }
    const replay = replayRace(createSimFromData(lap1Track), decodeRaceTrace(encodeRaceTrace(race)));
    for (const key of ['raceMs', 'penalties', 'trackLimits', 'totalMs', 'finalPosition']) {
        if (replay.result?.[key] !== race.result[key]) {
            fail(`[лап 1] ${key} се разминава — живо ${race.result[key]}, преиграно ${replay.result?.[key]}`);
        }
    }
    console.log(
        `[лап 1] ${LAP1_SCRIPT.slug}, scripted: ${LAP1_SCRIPT.zones.length} run-off excursions past the margin, margin verdicts only: ` +
        `forgiven ${forgiven.filter((v) => v.gain > 0).map((v) => v.gain.toFixed(3)).join(' + ')} + ${tipping.gain.toFixed(3)} = ${tipping.lapGain.toFixed(3)} s ` +
        `> ${LAP_LIMIT_GAIN_BUDGET} s → +5 s on the untimed lap, ${race.result.trackLimits} track penalties in all; преиграно точно`
    );
}

// ── W3.4: levels, formats, the header, detection points, contacts ───────

const SLUGS = JSON.parse(readFileSync(join(ROOT, 'public/game-tracks/index.json'), 'utf8')).map((track) => track.slug);
const rbr = loadTrack('red_bull_ring');

/**
 * One race to its final classification with the autopilot as the player;
 * `steer` (optional) rewrites the steering before it reaches the race.
 * Counts what the pins hold.
 */
function autopilotRace(data, format, pace = 0.95, steer = null) {
    const race = createRace(createSimFromData(data), RACE_OPPONENTS, format);
    race.recordFrames = true;
    const options = { pace, others: race.opponents.map((opp) => opp.sim) };
    const input = { steer: 0, throttle: 0, brake: 0 };
    const counts = { grants: 0, faults: 0, mistakes: 0 };
    resetAutopilotDriver(race.player);
    for (let tick = 0; tick < 25 * 60 * 120 && race.classification === null; tick++) {
        driveAutopilot(race.player, input, options);
        if (steer) {
            input.steer = steer(input.steer);
        }
        stepRace(race, input);
        for (const event of race.events) {
            if (event.type === 'overtake') counts.grants++;
            if (event.type === 'penalty' && event.reason === 'contact') counts.faults++;
            if (event.type === 'mistake') counts.mistakes++;
        }
    }
    if (!race.result || !race.classification) {
        fail(`[${format.level} · ${format.laps}] ${data.slug}: no final classification`);
    }
    return { race, counts };
}

/** Runs validate-race.mjs on a trace string, the way ValidateGameRaceJob does. */
const scratch = mkdtempSync(join(tmpdir(), 'padok-race-selftest-'));
// Our own fresh temp folder (payload files only), gone on any exit.
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
let payloads = 0;
function validate(slug, trace) {
    const path = join(scratch, `payload-${payloads++}.json`);
    writeFileSync(path, JSON.stringify({ trackFile: join(ROOT, 'public/game-tracks', `${slug}.json`), trace }));
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/game/validate-race.mjs'), path], { encoding: 'utf8' });
    if (run.status !== 0) {
        fail(`validate-race exited ${run.status}: ${run.stderr}`);
    }
    return JSON.parse(run.stdout);
}
const NEW_KEYS = ['level', 'laps', 'steerClass'];

// Levels: the player's box, the bots in the others, the pace band, defence.
for (const [level, spec] of Object.entries(RACE_LEVELS)) {
    const race = createRace(createSimFromData(rbr), RACE_OPPONENTS, { level, laps: 1 });
    const track = race.player.track;
    const box = gridSlot(track, spec.slot);
    if (race.playerLaps.gridIndex !== spec.slot) {
        fail(`[${level}] the player starts from box ${race.playerLaps.gridIndex}, not ${spec.slot}`);
    }
    if (race.player.state.x !== box.x || race.player.state.z !== box.z || race.player.state.heading !== box.heading) {
        fail(`[${level}] the player is not on gridSlot(${spec.slot})`);
    }
    const boxes = race.opponents.map((opp) => opp.gridIndex).sort((a, b) => a - b);
    const expected = [0, 1, 2, 3, 4, 5].filter((k) => k !== spec.slot);
    if (JSON.stringify(boxes) !== JSON.stringify(expected)) {
        fail(`[${level}] the bots start from boxes ${boxes}, expected ${expected}`);
    }
    for (const opp of race.opponents) {
        const at = gridSlot(track, opp.gridIndex);
        if (opp.sim.state.x !== at.x || opp.sim.state.z !== at.z) {
            fail(`[${level}] bot ${opp.opponentIndex} is not on its box ${opp.gridIndex}`);
        }
        if (!(opp.pace >= spec.paceMin && opp.pace < spec.paceMax) || opp.defence !== spec.defence) {
            fail(`[${level}] bot ${opp.opponentIndex}: pace ${opp.pace}, defence ${opp.defence} (band ${spec.paceMin}–${spec.paceMax}, ${spec.defence})`);
        }
    }
    if (race.level !== level || race.totalLaps !== 1) {
        fail(`[${level}] race.level ${race.level}, race.totalLaps ${race.totalLaps}`);
    }
}
if (RACE_TOTAL_LAPS !== 3 || JSON.stringify(RACE_FORMAT_LAPS) !== '[1,3]') {
    fail(`the formats are ${RACE_FORMAT_LAPS} laps and RACE_TOTAL_LAPS is ${RACE_TOTAL_LAPS}: Спринт 1 and Пълно 3 are the contract`);
}
{
    const race = createRace(createSimFromData(rbr));
    if (race.level !== 'champion' || race.totalLaps !== 3 || race.playerLaps.gridIndex !== RACE_OPPONENTS) {
        fail('createRace without a format is not Шампион · Пълно from the last box');
    }
    for (const bad of [{ level: 'expert' }, { level: 'constructor' }, { level: '__proto__' }, { level: 'Novak' }, { laps: 2 }, { laps: '3' }, { level: 'novak', laps: 0 }]) {
        let threw = false;
        try {
            createRace(createSimFromData(rbr), RACE_OPPONENTS, bad);
        } catch (error) {
            threw = error instanceof RangeError;
        }
        if (!threw) {
            fail(`createRace accepted ${JSON.stringify(bad)}`);
        }
    }
    const small = createRace(createSimFromData(rbr), 3, { level: 'champion', laps: 3 });
    if (small.playerLaps.gridIndex !== 3 || small.opponents.map((opp) => opp.gridIndex).join() !== '0,1,2') {
        fail('a three-car field does not start the Шампион player last');
    }
}
console.log('[нива] Новак П2, Пилот П4, Шампион П6; ботовете в останалите кутии, темпо и защита по нивото; невалидни нива и формати се отказват');

// The header, the server's replay and the sprint.
{
    // The pinned Новак · Спринт reference on RBR (PINS) is this race.
    const { race: sprint, counts: sprintCounts } = autopilotRace(rbr, { level: 'novak', laps: 1 });
    const encoded = encodeRaceTrace(sprint);
    const header = JSON.parse(encoded);
    if (header.level !== 'novak' || header.laps !== 1 || header.v === undefined || header.rv === undefined || header.opponents !== RACE_OPPONENTS) {
        fail(`the sprint header is ${JSON.stringify({ ...header, inputs: undefined })}`);
    }
    const decoded = decodeRaceTrace(encoded);
    if (decoded.level !== 'novak' || decoded.laps !== 1) {
        fail('decodeRaceTrace lost the level or the laps');
    }
    if (sprint.playerLaps.laps !== 2 || sprint.classification.some((row) => row.fastestLap)) {
        fail(`the sprint flag fell at crossing ${sprint.playerLaps.laps} (expected 2) or a sprint row has a fastest lap`);
    }
    const replay = replayRace(createSimFromData(rbr), decoded, { frames: true });
    for (const key of ['raceTicks', 'raceMs', 'penalties', 'totalMs', 'finalPosition']) {
        if (replay.result?.[key] !== sprint.result[key]) {
            fail(`[спринт] ${key}: live ${sprint.result[key]}, replay ${replay.result?.[key]}`);
        }
    }
    if (JSON.stringify(replay.classification) !== JSON.stringify(sprint.classification) || checksum(replay.frames) !== checksum(Float32Array.from(sprint.frames))) {
        fail('[спринт] the replayed classification or frames differ');
    }
    measuredPins['novak-sprint-red_bull_ring'] = pinOf(sprint, sprintCounts, replay.frames);

    // The server's path, once per output shape: finished (here), bad_trace
    // and version_mismatch (every key null, below), incomplete (the
    // steerClass block). Everything else is checked in this process.
    const served = validate('red_bull_ring', encoded);
    if (served.status !== 'finished' || served.level !== 'novak' || served.laps !== 1 || served.steerClass !== 'analog'
        || served.position !== sprint.result.finalPosition || served.totalMs !== sprint.result.totalMs || served.trailingTicks !== 0) {
        fail(`[спринт] validate-race: ${JSON.stringify({ ...served, frames: undefined })}`);
    }

    // Forged or broken headers: decodeRaceTrace refuses every one (validate-race
    // answers bad_trace to a null decode); one of them goes through the server.
    const forge = (patch) => JSON.stringify({ ...header, ...patch });
    for (const patch of [{ level: 'expert' }, { level: 'constructor' }, { level: '__proto__' }, { level: null }, { level: ['novak'] }, { laps: 2 }, { laps: '1' }, { laps: null }, { laps: 1.5 }]) {
        if (decodeRaceTrace(forge(patch)) !== null) {
            fail(`decodeRaceTrace took ${JSON.stringify(patch)}`);
        }
    }
    const forged = validate('red_bull_ring', forge({ level: 'constructor' }));
    if (forged.status !== 'bad_trace' || NEW_KEYS.some((key) => forged[key] !== null)) {
        fail(`validate-race took a forged level: ${JSON.stringify({ ...forged, frames: undefined })}`);
    }
    const stale = validate('red_bull_ring', forge({ rv: header.rv - 1 }));
    if (stale.status !== 'version_mismatch' || NEW_KEYS.some((key) => stale[key] !== null)) {
        fail(`an old RACE version: ${JSON.stringify({ ...stale, frames: undefined })}`);
    }

    // Without level and laps a header decodes exactly like one that says
    // Шампион · Пълно, so it replays that race (replayRace reads nothing else
    // from the trace), never the claimed sprint: the server compares the two.
    const bare = { ...header };
    delete bare.level;
    delete bare.laps;
    const asChampion = decodeRaceTrace(JSON.stringify(bare));
    const sameTrace = (a, b) => ['v', 'rv', 'opponents', 'level', 'laps'].every((key) => a[key] === b[key]) && Buffer.compare(a.inputs, b.inputs) === 0;
    if (asChampion?.level !== 'champion' || asChampion.laps !== 3 || !sameTrace(asChampion, decodeRaceTrace(forge({ level: 'champion', laps: 3 })))
        || Buffer.compare(asChampion.inputs, decoded.inputs) !== 0) {
        fail(`a header without level/laps decodes as ${JSON.stringify({ ...asChampion, inputs: undefined })}, not as Шампион · Пълно over the same inputs`);
    }
    console.log(`[заглавие] Новак · Спринт RBR: ${sprint.result.totalMs} ms, П${sprint.result.finalPosition}, кръг ${sprint.result.raceTicks} тика; validate-race: ${served.status}, ${served.level} · ${served.laps}, ${served.steerClass}; фалшиви заглавия → bad_trace (${forged.status}), стара версия → ${stale.status}; без ниво → champion · 3`);
}

// steerClass: keys and touch buttons (the 1/8 ladder) are digital.
{
    // The ladder from its definition (C4): 128 ± round(k·127/8), k = 0…8.
    const ladder = new Set();
    for (let k = 0; k <= 8; k++) {
        ladder.add(128 + Math.round((k * 127) / 8));
        ladder.add(128 - Math.round((k * 127) / 8));
    }
    const steps = [...ladder].sort((a, b) => a - b);
    // The other copies of the ladder agree with it on all 256 bytes, checked in
    // this process: the server's (sim.js steerClassOf, which validate-lap and
    // validate-race use) and, where the tree has it, the client's
    // (steerShaping.js isLadderSteerByte).
    const copies = [];
    const shapingFile = join(ROOT, 'resources/js/game/steerShaping.js');
    if (existsSync(shapingFile)) {
        const { isLadderSteerByte, STEER_LADDER } = await import(pathToFileURL(shapingFile).href);
        const theirs = [];
        for (let byte = 0; byte < 256; byte++) if (isLadderSteerByte(byte)) theirs.push(byte);
        if (STEER_LADDER !== 8 || theirs.join() !== steps.join()) {
            fail(`steerShaping.js's ladder (${STEER_LADDER}: ${theirs}) is not C4's (${steps})`);
        }
        copies.push('steerShaping.js');
    }
    for (let byte = 0; byte < 256; byte++) {
        const want = ladder.has(byte) ? 'digital' : 'analog';
        // Alone and behind a ladder tick: every tick's steer byte is read.
        if (steerClassOf(Uint8Array.of(byte, 0)) !== want || steerClassOf(Uint8Array.of(128, 1, byte, 1)) !== want) {
            fail(`sim.js steerClassOf does not read byte ${byte} as ${want}`);
        }
    }
    copies.push('sim.js steerClassOf');

    // The server: a short trace of the 17 steps (an incomplete replay still
    // classifies its input) is digital and keeps its level and laps.
    const shortTrace = (bytes) => JSON.stringify({ v: SIM_VERSION, rv: RACE_VERSION, opponents: RACE_OPPONENTS, level: 'novak', laps: 1, inputs: Buffer.from(bytes.flatMap((b) => [b, 1])).toString('base64') });
    const digital = validate('red_bull_ring', shortTrace(steps));
    if (digital.status !== 'incomplete' || digital.steerClass !== 'digital' || digital.level !== 'novak' || digital.laps !== 1) {
        fail(`17 ladder bytes: ${JSON.stringify({ ...digital, frames: undefined })}`);
    }

    // A whole race on the keys records only the keys' ladder bytes: −1 / 0 / +1
    // and half lock. Half lock is ±64/127, the ladder's step 4 as steerShaping.js
    // emits it: ±0.5 itself would record −0.5 as byte 65 (Math.round(−63.5) is −63).
    const half = 64 / 127;
    const keys = (s) => (s > 0.75 ? 1 : s > 0.25 ? half : s < -0.75 ? -1 : s < -0.25 ? -half : 0);
    const { race: keyed } = autopilotRace(rbr, { level: 'novak', laps: 1 }, 0.85, keys);
    const keyedInputs = decodeRaceTrace(encodeRaceTrace(keyed)).inputs;
    const recorded = new Set();
    for (let i = 0; i < keyedInputs.length; i += 2) recorded.add(keyedInputs[i]);
    // Straight and half lock both ways always show; whether a race ever asks for
    // full lock depends on the line (the 17-step trace above covers it both ways).
    const KEY_BYTES = new Set([1, 64, 128, 192, 255]);
    if ([...recorded].some((byte) => !KEY_BYTES.has(byte)) || [64, 128, 192].some((byte) => !recorded.has(byte))) {
        fail(`a keyboard race recorded the steer bytes ${[...recorded].sort((a, b) => a - b)}, expected a subset of 1, 64, 128, 192, 255 with 64, 128 and 192`);
    }
    if (steerClassOf(keyedInputs) !== 'digital') {
        fail('sim.js steerClassOf reads a keyboard race as analog');
    }
    console.log(`[steerClass] стълбата на C4 = ${copies.length ? copies.join(' = ') : '(no other copy in this tree yet)'}; validate-race: 17 стъпала → digital, автопилот → analog; клавиши → само стъпала (${(keyed.result.totalMs / 1000).toFixed(1)} s, П${keyed.result.finalPosition})`);
}

// Detection points: 2–3 per track at the starts of the longest straights of
// the pace-1 plan, the dry run and a sprint's room (all re-derived here).
{
    const DRY_RUN_METRES = 900;
    const SPRINT_ROOM_METRES = 400;
    const counts = [];
    const firstAt = { dry: [], armed: [] };
    let tightest = { room: Infinity, slug: null };
    for (const slug of SLUGS) {
        const race = createRace(createSimFromData(loadTrack(slug)));
        const track = race.player.track;
        const plan = speedPlanFor(track, 1);
        const fast = (i) => plan[((i % track.count) + track.count) % track.count] >= 80;
        const straights = [];
        for (let i = 0; i < track.count; i++) {
            if (fast(i) && !fast(i - 1)) {
                let j = i;
                while (fast(j)) j++;
                straights.push({ from: i, length: (j - i) * track.spacing });
            }
        }
        straights.sort((a, b) => b.length - a.length || a.from - b.from);
        const picked = straights.filter((s, rank) => rank < 2 || (rank < 3 && s.length >= 500));
        const expected = picked.map((s) => Math.floor((s.from * race.timingPoints) / track.count)).sort((a, b) => a - b);
        const points = [...race.detectAt.keys()].filter((p) => race.detectAt[p] === 1);
        if (race.detectAt.length !== race.timingPoints || points.length < 2 || points.length > 3 || points.join() !== expected.join()) {
            fail(`[засичане] ${slug}: points ${points}, expected ${expected} (straights ${straights.slice(0, 4).map((s) => `${s.length} m @${s.from * track.spacing}`)})`);
        }
        // The end of lap 1's first braking zone: the first straight past the line of 100 m or more.
        const firstSlow = plan.findIndex((v) => v < 80);
        const zoneEnd = straights.filter((s) => s.from > firstSlow && s.length >= 100).sort((a, b) => a.from - b.from)[0];
        if (race.startZoneEnd !== (zoneEnd ? zoneEnd.from / track.count : 0) || !(race.startZoneEnd > 0)) {
            fail(`[засичане] ${slug}: the first braking zone ends at ${race.startZoneEnd}, expected ${zoneEnd?.from / track.count}`);
        }
        counts.push(points.length);

        // A car's first point is the first in lap order only if no point lies
        // between a grid box and the line: the last box starts on its own timing
        // point or past the last detection point (a start is no crossing).
        const lastBox = Math.floor(gridSlot(track, RACE_OPPONENTS).progress * race.timingPoints);
        if (points[points.length - 1] > lastBox) {
            fail(`[засичане] ${slug}: point ${points[points.length - 1]} lies between the grid (timing point ${lastBox}) and the line`);
        }
        // The dry run: only a first point within 900 m of the line arms nothing.
        const firstMetres = (points[0] * track.length) / race.timingPoints;
        const dry = firstMetres <= DRY_RUN_METRES;
        (dry ? firstAt.dry : firstAt.armed).push(Math.round(firstMetres));
        // A sprint gives a P2 starter an armed point with room: that point's
        // straight, up to the flag.
        const inLapOrder = [...picked].sort((a, b) => a.from - b.from);
        const room = Math.max(...inLapOrder.slice(dry ? 1 : 0).map((s) => Math.min(s.length, (track.count - s.from) * track.spacing)));
        if (!(room >= SPRINT_ROOM_METRES)) {
            fail(`[засичане] ${slug}: a sprint's best armed point has ${room} m of its straight before the flag, expected ≥ ${SPRINT_ROOM_METRES}`);
        }
        if (room < tightest.room) {
            tightest = { room, slug };
        }
        // One rule for both formats (the race above is Пълно).
        const sprint = createRace(race.player, RACE_OPPONENTS, { level: 'novak', laps: 1 });
        for (const format of [race, sprint]) {
            if (format.dryDetections !== (dry ? 1 : 0) || format.detectAt.join() !== race.detectAt.join()) {
                fail(`[засичане] ${slug}, ${format.totalLaps} laps: dry run ${format.dryDetections} at a first point ${Math.round(firstMetres)} m out, expected ${dry ? 1 : 0}`);
            }
        }
    }
    // Watch every car's crossings up to the player's first lap: first points
    // close to the line and far from it, a P2 starter on the two tracks whose
    // room comes from the far rule, and one Пълно.
    let lap1Grants = 0;
    let firstCrossings = 0;
    const WATCHED = [
        ['red_bull_ring', 'champion', 1],
        ['monza', 'champion', 1],
        ['silverstone', 'champion', 1],
        ['monaco', 'novak', 1],
        ['rodriguez', 'novak', 1],
        ['monaco', 'pilot', 3],
    ];
    for (const [slug, level, laps] of WATCHED) {
        const race = createRace(createSimFromData(loadTrack(slug)), RACE_OPPONENTS, { level, laps });
        const options = { pace: 0.95, others: race.opponents.map((opp) => opp.sim) };
        const input = { steer: 0, throttle: 0, brake: 0 };
        let firstGrants = 0;
        resetAutopilotDriver(race.player);
        for (let tick = 0; tick < 10 * 60 * 120 && race.playerLaps.laps < 2; tick++) {
            const before = race.entries.map((entry) => entry.detections);
            driveAutopilot(race.player, input, options);
            stepRace(race, input);
            race.entries.forEach((entry, k) => {
                if (entry.detections !== before[k] && (!entry.detected || entry.detections !== before[k] + 1)) {
                    fail(`[засичане] ${slug}: a crossing counted outside a detection point`);
                }
                if (entry.detected && entry.detections === 1) {
                    firstCrossings++;
                }
            });
            for (const event of race.events) {
                if (event.type !== 'overtake') continue;
                // The deploy may already have spent a tick's worth in this step.
                if (!event.entry.detected || event.entry.detections <= race.dryDetections || overtakeCharge(event.entry) < 0.95) {
                    fail(`[засичане] ${slug}: energy armed away from an armed detection point (crossing ${event.entry.detections}, dry run ${race.dryDetections})`);
                }
                if (event.entry.laps === 1) lap1Grants++;
                if (event.entry.detections === 1) firstGrants++;
            }
        }
        // A first point that may arm does: the field is still within a second of itself there.
        if (race.dryDetections === 0 && firstGrants === 0) {
            fail(`[засичане] ${slug}, ${level} · ${laps}: no car was armed at a first point that arms`);
        }
    }
    const firstRange = (metres) => `${Math.min(...metres)}–${Math.max(...metres)} m`;
    if (firstCrossings !== WATCHED.length * (RACE_OPPONENTS + 1) || lap1Grants === 0) {
        fail(`[засичане] ${firstCrossings} first crossings (expected ${WATCHED.length} races × 6 cars), ${lap1Grants} lap-1 grants (expected some)`);
    }
    console.log(`[засичане] 24 писти: ${counts.filter((c) => c === 2).length} × 2 и ${counts.filter((c) => c === 3).length} × 3 точки преди най-дългите прави; първата точка не дава енергия само близо до линията (${firstAt.dry.length} писти, ${firstRange(firstAt.dry)}), по-далеч дава (${firstAt.armed.length} писти, ${firstRange(firstAt.armed)}), следващите дават още в обиколка 1 (${lap1Grants} пъти в ${WATCHED.length} състезания); в спринт стартиралият втори има поне ${Math.round(tightest.room)} m права след въоръжена точка (най-малко: ${tightest.slug})`);
}

// Contacts, staged: judgeContacts on hand-made contacts at a chosen clock.
{
    const setUp = ({ laps = 2, progress = 0.5, clock = 5000 } = {}) => {
        const race = createRace(createSimFromData(rbr), RACE_OPPONENTS, { level: 'novak', laps: 3 });
        race.clock = clock;
        for (const entry of race.entries) {
            entry.laps = laps;
            entry.lastProgress = progress;
            entry.sim.state.heading = 0;
        }
        return race;
    };
    // Nose of A into the tail of B, straight ahead (heading 0 → +z).
    const hit = (race, a, b, impulse) => ({ a: race.entries[a].sim.state, b: race.entries[b].sim.state, impulse, aFront: true, bFront: false, nx: 0, nz: 1, x: 0, z: 0 });
    const side = (race, a, b, impulse) => ({ ...hit(race, a, b, impulse), aFront: false, bFront: false });
    const judge = (race, contacts) => {
        race.contacts.length = 0;
        race.contacts.push(...contacts);
        race.events.length = 0;
        judgeContacts(race);
        return race.events.filter((e) => e.type === 'penalty' && e.reason === 'contact').map((e) => `${e.entry.fieldIndex}>${e.victim?.fieldIndex}`);
    };
    const expect = (name, got, want) => {
        if (got.join() !== want.join()) fail(`[удари] ${name}: penalties ${got}, expected ${want}`);
    };

    let race = setUp();
    expect('a plain hit on lap 2', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    race = setUp();
    judge(race, [side(race, 3, 4, 1.5)]);
    race.clock += 30;
    expect('the car hit had touched a third car 0.25 s before', judge(race, [hit(race, 2, 3, 4)]), []);
    if (race.entries[2].contactPenalties !== 0 || race.entries[2].faultCooldown !== 0) fail('[удари] a waived hit left a penalty or a cooldown');
    race = setUp();
    judge(race, [side(race, 3, 4, 1.5)]);
    race.clock += 61;
    expect('the third-car touch was 0.51 s before', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    race = setUp();
    judge(race, [side(race, 3, 2, 1.5)]);
    race.clock += 30;
    expect('the earlier touch was with the culprit itself', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    race = setUp();
    judge(race, [side(race, 3, 4, 0.5)]);
    race.clock += 30;
    expect('the earlier touch was below the chain threshold', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    for (const order of [[0, 1], [1, 0]]) {
        race = setUp();
        const pair = [hit(race, 2, 3, 4), side(race, 3, 4, 2)];
        expect(`the same tick, order ${order}`, judge(race, order.map((k) => pair[k])), []);
    }
    race = setUp();
    const first = judge(race, [hit(race, 2, 3, 4)]);
    race.clock++;
    expect('the cooldown', [...first, ...judge(race, [hit(race, 2, 4, 4)])], ['2>3']);

    // Lap 1: below FAULT_IMPULSE_START until the first braking zone ends.
    race = setUp({ laps: 1, progress: 0 });
    const zone = race.startZoneEnd;
    if (!(zone > 0 && zone < 0.5)) fail(`[удари] RBR's first braking zone ends at ${zone}`);
    race = setUp({ laps: 1, progress: zone * 0.5 });
    expect('lap 1 in the first braking zone, impulse 4', judge(race, [hit(race, 2, 3, 4)]), []);
    race = setUp({ laps: 1, progress: zone * 0.5 });
    expect('lap 1 in the first braking zone, impulse 5', judge(race, [hit(race, 2, 3, 5)]), ['2>3']);
    race = setUp({ laps: 0, progress: 0.99 });
    expect('on the grid, impulse 4', judge(race, [hit(race, 2, 3, 4)]), []);
    race = setUp({ laps: 1, progress: zone + 0.01 });
    expect('lap 1 past the first braking zone, impulse 4', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    race = setUp({ laps: 2, progress: zone * 0.5 });
    expect('lap 2 in the same place, impulse 4', judge(race, [hit(race, 2, 3, 4)]), ['2>3']);
    race = setUp();
    expect('a side touch is racing', judge(race, [side(race, 2, 3, 5)]), []);
    console.log(`[удари] верижна реакция: без вина до 0.5 s след допир с трета кола (в един тик в двата реда), никога за самия виновник; обиколка 1 до края на първата спирачна зона (RBR ${Math.round(zone * 4308)} m) — вина едва от импулс 4.5`);
}

// PINS: reference races. They move with any change to race.js, autopilot.js,
// track.js, sim.js, physics.js or collisions.js; re-pin only under §6.2.
// Two of them were driven and replayed above (the clean Monza race, the
// header's sprint); the Monaco sprint is driven and replayed here.
const PINNED_RACES = [
    { name: 'novak-sprint-red_bull_ring', slug: 'red_bull_ring', level: 'novak', laps: 1 },
    { name: 'pilot-sprint-monaco', slug: 'monaco', level: 'pilot', laps: 1 },
    { name: 'champion-full-monza', slug: 'monza', level: 'champion', laps: 3 },
];
/**
 * Pinned 04.11.2026 (W3b RACE, B1) on the W2 snapshot's line and sim; re-pinned
 * the same day on the W3b CORE mirror (LINE + SIM + RACE + INPUT final, plan
 * §6.2) with --print-pins, and on 05.11 for DRY-RUN on RACE's mirror (CORE-1's
 * other files). Re-pinned once more on 13.11.2026 (W3b RACE step 6a, LB-A2
 * step 6) on CORE #2 + SIM's final sim.js with the calibrated Новак band
 * (0.66–0.74); CORE #3 confirms them. W2-line values: RBR 94117 ms P2, Monaco
 * 136717 ms P4, Monza 318367 ms P5. CORE-1, before DRY-RUN: RBR 79192 ms P1,
 * Monaco 107900 ms P4, Monza 271308 ms P2. CORE-1 with DRY-RUN: RBR 79192 ms
 * P1, Monaco 107567 ms P4, Monza 271308 ms P2.
 */
const PINS = {
    'novak-sprint-red_bull_ring': {
        raceTicks: 9366,
        totalMs: 78050,
        penalties: 0,
        finalPosition: 1,
        grants: 7,
        faults: 0,
        mistakes: 7,
        winnerMs: 78050,
        frames: '74928:766692498',
    },
    'pilot-sprint-monaco': {
        raceTicks: 12524,
        totalMs: 104367,
        penalties: 0,
        finalPosition: 3,
        grants: 4,
        faults: 0,
        mistakes: 3,
        winnerMs: 100417,
        frames: '100192:-2069153845',
    },
    'champion-full-monza': {
        raceTicks: 32446,
        totalMs: 270383,
        penalties: 0,
        finalPosition: 6,
        grants: 32,
        faults: 0,
        mistakes: 8,
        winnerMs: 266367,
        frames: '259568:-1277389628',
    },
};
{
    for (const pin of PINNED_RACES) {
        if (measuredPins[pin.name]) {
            continue;
        }
        const { race, counts } = autopilotRace(loadTrack(pin.slug), { level: pin.level, laps: pin.laps });
        const replay = replayRace(createSimFromData(loadTrack(pin.slug)), decodeRaceTrace(encodeRaceTrace(race)), { frames: true });
        if (replay.result?.totalMs !== race.result.totalMs || checksum(replay.frames) !== checksum(Float32Array.from(race.frames))) {
            fail(`[PINS] ${pin.name}: the replay differs from the live race`);
        }
        measuredPins[pin.name] = pinOf(race, counts, replay.frames);
    }
    const measured = Object.fromEntries(PINNED_RACES.map((pin) => [pin.name, measuredPins[pin.name]]));
    if (PRINT_PINS) {
        console.log(`const PINS = ${JSON.stringify(measured, null, 4).replace(/"([a-zA-Z]+)":/g, '$1:')};`);
    } else {
        for (const [name, pin] of Object.entries(PINS)) {
            if (JSON.stringify(measured[name]) !== JSON.stringify(pin)) {
                fail(`[PINS] ${name}: ${JSON.stringify(measured[name])}, pinned ${JSON.stringify(pin)}: a rule, the line or the sim changed. Re-pin only under the plan's §6.2 (--print-pins)`);
            }
        }
        console.log(`[PINS] ${PINNED_RACES.map((p) => `${p.name} ${measured[p.name].totalMs} ms П${measured[p.name].finalPosition}`).join(', ')}: като закованите`);
    }
}

console.log(W34_ONLY ? 'W3.4 ОК (--w34): старите сценарии не са пускани, истинската проверка е пълното пускане.' : 'СЕЛФТЕСТ ОК: състезанието се възпроизвежда детерминирано.');
