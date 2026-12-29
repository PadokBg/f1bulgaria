/**
 * Self-test of the racing line (track.js) and of the planner and controller that drive it (autopilot.js), step 7
 * W3.1 and the defence part of W3.4:
 *
 * - at every corner (sim.js curvatureRanges ≥ 0.014 1/m over 4 samples) the line turns no tighter than the
 *   centreline: its peak curvature within the corner (±3 samples) is at most the centreline's, both measured the same
 *   way, as the circle through the points ±8 m (the taut line it replaced turned tighter at every track's tightest
 *   corner: RBR 5.5 vs 12.3 m);
 * - raceCurv IS that ±8 m circle of the line (recomputed here in float64), and the line keeps its bounds: the half
 *   width less 1.35 m on the inside of a corner and 3 m on its outside and the straights (blended by the
 *   centreline's turn over ±60 m), less the curvature growth, never under 0.3 m;
 * - prepareTrack builds the same line twice, bit for bit, finite everywhere, on all 24 tracks;
 * - the line ends the crawl at every pace (the steering lock in cornerLimit does not scale below pace 1, LB-A4): the
 *   plans at 0.62–1 and the driven laps at BOT_PACES up to 1 spend under 2 % of the lap below 25 km/h on every track
 *   but Monaco; Monaco's driven laps under 7 % (its plans under 10 %), and only inside the Loews hairpin (880–980 m,
 *   narrower than any line that plans 25 km/h there: the 2027 physics reset's item);
 * - the plan is what the car can hold: on circles of 40–250 m the autopilot at pace 1 holds the planned speed
 *   within 3 km/h, on its line within 1.5 m, without leaving the road (the steady front-axle limit with the aero
 *   yaw damping, cornerLimit; the steering feed-forward, steadySteer);
 * - the bots on every track at BOT_PACES, the regression subset of the pace ladder (LB-A3: the full ladder 0.62–1.10
 *   in 0.01 steps is CORE's bench, not this test): a valid lap, no stuck recovery; up to pace 1 the car never leaves
 *   the surface and the lap never gets slower by more than 0.05 s from one pace to the next; at ±0.4 m of line offset
 *   (race.js) at 0.86 and 0.98 a valid lap, no stuck recovery, no excursion; the best of 0.95–1.1 beats 0.86;
 * - the phone players of the benches (scripts/game/lib/human-driver.mjs, INPUT: REGEN's tier driver and RACE's
 *   phone proxy) drive the line: HUMAN_RUNS (LB-A11's reduced set) finish a valid lap on every track in under 4
 *   minutes, need at most HUMAN_MAX_LAP_RECOVERIES stuck recoveries on any lap and in total no more than the caps
 *   below (a ratchet: CORE sets them once on the final merge), and are faster in total than on the W2 line;
 * - defence (opts.defence, race.js per level): 1 or absent defends a faster car's arrival, 0 lets it through, and a
 *   share below 1 lets the first one through (error diffusion from 0), all deterministic.
 *
 *   node scripts/game/raceline-selftest.mjs
 *
 * Exits 1 when a check fails.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { createSimFromData, curvatureRanges, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACKS = JSON.parse(readFileSync(join(root, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);

/** track.js's bounds (kept here on purpose: a change there must show up as a failure here). */
const LINE_MARGIN = 1.35;
const LINE_MARGIN_OUTSIDE = 3;
const LINE_TURN_WINDOW = 60;
const LINE_TURN_FULL = 0.3;
const LINE_MARGIN_PER_CURVATURE = 14;
const LINE_MARGIN_GROWTH = 1.1;
const LINE_MIN_BOUND = 0.3;
/** The stencil both radii are measured over, metres. */
const STENCIL_METRES = 8;
const CRAWL_SPEED = 25 / 3.6;

/** The pace ladder's regression subset and the line offsets of race.js (LB-A3); the ladder itself is CORE's bench. */
const BOT_PACES = [0.75, 0.78, 0.86, 0.93, 0.95, 0.98, 1, 1.05, 1.1];
const OFFSET_PACES = [0.86, 0.98];
const LINE_OFFSET = 0.4;
/** A step up the ladder may cost this much, seconds (LB-A3 (a), up to pace 1). */
const MAX_LAP_RISE = 0.05;
/** The paces the crawl is read on in the plan (0.62 is the slowest paceMin RACE may choose). */
const CRAWL_PACES = [0.62, 0.7, 0.78, 0.86, 0.93, 1];
/** Monaco's Loews hairpin, the only place a car may crawl (LB-A4), and the shares of the lap below 25 km/h. */
const LOEWS_FROM = 880;
const LOEWS_TO = 980;
const CRAWL_LIMIT = 2;
const CRAWL_LIMIT_MONACO = 7;
/** Monaco's plan alone (no pedal ramps, no hover under the plan): LB-A4's 7 % reads the driven lap. */
const CRAWL_LIMIT_MONACO_PLAN = 10;

/**
 * The human drivers (LB-A11's reduced set), and the most stuck recoveries each may need over the 24 tracks. Measured
 * 05.11 with INPUT's human-driver.mjs afa54aa0 (shaping b0dc811c, automatic throttle 4abc6f32), in HUMAN_RUNS' order:
 * the W2 line's three files need 3 / 4 / 1 / 23 / 13 / 14 / 16 in 2786 / 2767 / 2981 / 3384 / 3292 / 3301 / 3239 s; this
 * line needs 2 / 0 / 0 / 1 / 4 / 5 / 6 in 2323 / 2323 / 2654 / 2464 / 2458 / 2447 / 2450 s. Each cap was that count + 2
 * until CORE set the exact counts once on the final merge. CORE #3 (13.11.2026, LB-A11 / LB-A2 step 7) measured them on
 * the final merge with INPUT's final human-driver.mjs faa84854 (shaping b0dc811c, automatic throttle d9591dd7) and SIM's
 * final sim.js 11874e14: 0 / 0 / 0 / 0 / 3 / 0 / 0 in 2341 / 2326 / 2591 / 2473 / 2452 / 2404 / 2386 s (racePhone 0.83:
 * Spa, Imola and Hungaroring 1 each). The caps below are those counts: a ratchet from here on, so a cap only moves down,
 * or up by a lead ruling. A lap that needs one is chaotic: it moves with any change of the pace, the cue or the hands, so
 * REGEN's build-ghosts keeps a clean lap per tier. No lap may need more than 3 (LB-A11; the worst today needs 1). A lap
 * that loops (the same corner again and again) does not finish in 4 minutes.
 */
const HUMAN_RUNS = [
    { preset: 'phone', pace: 0.85, maxRecoveries: 0, w2Seconds: 2786 },
    { preset: 'phone', pace: 0.88, maxRecoveries: 0, w2Seconds: 2767 },
    { preset: 'phone+cue', pace: 0.85, maxRecoveries: 0, w2Seconds: 2981 },
    { preset: 'racePhone', pace: 0.8, maxRecoveries: 0, w2Seconds: 3384 },
    { preset: 'racePhone', pace: 0.83, maxRecoveries: 3, w2Seconds: 3292 },
    { preset: 'racePhone', pace: 0.85, maxRecoveries: 0, w2Seconds: 3301 },
    { preset: 'racePhone', pace: 0.88, maxRecoveries: 0, w2Seconds: 3239 },
];
const HUMAN_MAX_LAP_RECOVERIES = 3;
const HUMAN_LAP_LIMIT_TICKS = 4 * 60 * 120;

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

const trackData = (slug) => JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8'));
const loadTrack = (slug) => prepareTrack(trackData(slug), circuitFor(slug));

/** Signed curvature of the circle through the points ±k of the path C + e·n, float64. */
function circleCurvature(track, offsets, k) {
    const { xs, zs, nx, nz, count } = track;
    const out = new Float64Array(count);
    const px = (i) => xs[i] + (offsets ? offsets[i] * nx[i] : 0);
    const pz = (i) => zs[i] + (offsets ? offsets[i] * nz[i] : 0);
    for (let i = 0; i < count; i++) {
        const p = (i - k + count) % count;
        const q = (i + k) % count;
        const abx = px(i) - px(p);
        const abz = pz(i) - pz(p);
        const bcx = px(q) - px(i);
        const bcz = pz(q) - pz(i);
        const acx = px(q) - px(p);
        const acz = pz(q) - pz(p);
        const denom = Math.sqrt(abx * abx + abz * abz) * Math.sqrt(bcx * bcx + bcz * bcz) * Math.sqrt(acx * acx + acz * acz) || 1e-9;
        out[i] = (2 * (abx * bcz - abz * bcx)) / denom;
    }
    return out;
}

const rows = [];
let worstCrawl = { slug: '', share: 0 };
for (const slug of TRACKS) {
    check(`${slug}: the line turns no tighter than the centreline at any corner, keeps its bounds, raceCurv is its ±8 m circle`, () => {
        const track = loadTrack(slug);
        const again = loadTrack(slug);
        assert.deepEqual(Buffer.from(again.raceOffset.buffer), Buffer.from(track.raceOffset.buffer), 'raceOffset differs between two builds');
        assert.deepEqual(Buffer.from(again.raceCurv.buffer), Buffer.from(track.raceCurv.buffer), 'raceCurv differs between two builds');
        const { count, spacing } = track;
        const k = Math.max(1, Math.round(STENCIL_METRES / spacing));
        const line = circleCurvature(track, track.raceOffset, k);
        const centre = circleCurvature(track, null, k);
        const reach = Math.max(1, Math.round(LINE_TURN_WINDOW / spacing));
        for (let i = 0; i < count; i++) {
            assert.ok(Number.isFinite(track.raceOffset[i]) && Number.isFinite(track.raceCurv[i]), `not finite at sample ${i}`);
            let turn = 0;
            for (let n = -reach; n <= reach; n++) {
                turn += track.curvature[(i + n + count) % count] * spacing;
            }
            const inside = LINE_MARGIN_OUTSIDE - (LINE_MARGIN_OUTSIDE - LINE_MARGIN) * Math.min(1, Math.abs(turn) / LINE_TURN_FULL);
            const edge = track.halfWidths[i] - Math.min(LINE_MARGIN_GROWTH, Math.abs(track.curvature[i]) * LINE_MARGIN_PER_CURVATURE);
            const hi = Math.max(LINE_MIN_BOUND, edge - (turn > 0 ? inside : LINE_MARGIN_OUTSIDE));
            const lo = -Math.max(LINE_MIN_BOUND, edge - (turn > 0 ? LINE_MARGIN_OUTSIDE : inside));
            assert.ok(
                track.raceOffset[i] <= hi + 1e-5 && track.raceOffset[i] >= lo - 1e-5,
                `sample ${i}: offset ${track.raceOffset[i]} outside [${lo.toFixed(3)}, ${hi.toFixed(3)}]`
            );
            assert.ok(Math.abs(track.raceCurv[i] - line[i]) <= 1e-6 + 1e-4 * Math.abs(line[i]), `sample ${i}: raceCurv ${track.raceCurv[i]} vs ±8 m ${line[i]}`);
        }
        let corners = 0;
        let tightest = { line: Infinity, centre: Infinity, at: 0 };
        for (const range of curvatureRanges(track, 0.014, 4)) {
            let centrePeak = 0;
            let linePeak = 0;
            let apex = range.from;
            for (let i = range.from - 3; i <= range.to + 3; i++) {
                const j = ((i % count) + count) % count;
                if (range.side * centre[j] > centrePeak) {
                    centrePeak = range.side * centre[j];
                    apex = j;
                }
                linePeak = Math.max(linePeak, range.side * line[j]);
            }
            assert.ok(
                linePeak <= centrePeak * (1 + 1e-9),
                `corner ${range.from * spacing}–${range.to * spacing} m: line R ${(1 / linePeak).toFixed(1)} m < centreline R ${(1 / centrePeak).toFixed(1)} m at ${apex * spacing} m`
            );
            if (1 / centrePeak < tightest.centre) {
                tightest = { line: 1 / linePeak, centre: 1 / centrePeak, at: apex * spacing };
            }
            corners++;
        }
        assert.ok(corners > 0, 'no corner found');

        // The crawl: time below 25 km/h along the plan, at every pace (LB-A4).
        let share = 0;
        let lap = 0;
        for (const pace of CRAWL_PACES) {
            const plan = speedPlanFor(track, pace);
            let slow = 0;
            lap = 0;
            for (let i = 0; i < count; i++) {
                const dt = spacing / plan[i];
                lap += dt;
                if (plan[i] < CRAWL_SPEED) {
                    slow += dt;
                    assert.ok(slug !== 'monaco' || (i * spacing >= LOEWS_FROM && i * spacing <= LOEWS_TO), `the plan at ${pace} crawls at ${i * spacing} m, outside Loews`);
                }
            }
            const paceShare = (100 * slow) / lap;
            assert.ok(paceShare < (slug === 'monaco' ? CRAWL_LIMIT_MONACO_PLAN : CRAWL_LIMIT), `${paceShare.toFixed(1)} % of the plan at ${pace} below 25 km/h`);
            share = Math.max(share, paceShare);
        }
        if (slug !== 'monaco' && share > worstCrawl.share) {
            worstCrawl = { slug, share };
        }
        rows.push({
            track: slug,
            corners,
            'tightest centre R m': tightest.centre.toFixed(1),
            'line R there m': tightest.line.toFixed(1),
            'at m': tightest.at,
            'plan < 25 km/h %': share.toFixed(1),
            'plan lap s': lap.toFixed(1),
        });
    });
}
console.table(rows);
console.log(`  worst plan crawl but Monaco: ${worstCrawl.share.toFixed(1)} % (${worstCrawl.slug || '-'})`);

check('the plan is what the car holds: circles of 40–250 m at pace 1, on the line, on the road', () => {
    const lines = [];
    for (const radius of [40, 80, 120, 250]) {
        for (const direction of [1, -1]) {
            const n = Math.round((2 * Math.PI * radius) / 4);
            const points = [];
            for (let i = 0; i < n; i++) {
                const a = (2 * Math.PI * i) / n;
                points.push([radius * Math.cos(a), 0, direction * radius * Math.sin(a)]);
            }
            const data = { slug: `circle${radius}`, name: 'circle', location: '', length: 2 * Math.PI * radius, width: 14, spacing: (2 * Math.PI * radius) / n, points };
            const sim = createSimFromData(data);
            resetAutopilotDriver(sim);
            const track = sim.track;
            const plan = speedPlanFor(track, 1);
            let planned = 0;
            for (let i = 0; i < n; i++) {
                planned += plan[i] / n;
            }
            const input = { steer: 0, throttle: 0, brake: 0 };
            const ticks = Math.round(((4 * Math.PI * radius) / Math.max(10, 0.7 * planned)) * 120) + 1200;
            let held = 0;
            let samples = 0;
            let worst = 0;
            let off = 0;
            for (let tick = 0; tick < ticks; tick++) {
                driveAutopilot(sim, input, { pace: 1 });
                sim.tick(input);
                if (tick > ticks / 2) {
                    const i = sim.trackIndexHint ?? 0;
                    const lateral = (sim.state.x - track.xs[i]) * track.nx[i] + (sim.state.z - track.zs[i]) * track.nz[i];
                    worst = Math.max(worst, Math.abs(lateral - track.raceOffset[i]));
                    held += sim.state.vForward;
                    samples++;
                    off += sim.offSurface ? 1 : 0;
                }
            }
            held /= samples;
            // A plan above the car's top speed (≈ 88 m/s) is held at top speed.
            const target = Math.min(planned, 87.5);
            assert.ok(Math.abs(held - target) * 3.6 <= 3, `R ${radius} m: held ${(held * 3.6).toFixed(0)} km/h, planned ${(target * 3.6).toFixed(0)}`);
            assert.ok(worst <= 1.5, `R ${radius} m: ${worst.toFixed(2)} m off the line`);
            assert.equal(off, 0, `R ${radius} m: off the road`);
            lines.push(`R ${radius}${direction > 0 ? 'L' : 'R'} ${(held * 3.6).toFixed(0)} km/h ±${worst.toFixed(2)} m`);
        }
    }
    console.log(`  ${lines.join(' | ')}`);
});

/**
 * One solo lap from the solo spawn: the bare autopilot at `pace` (with `lineOffset`), or a human-driver preset ('+cue'
 * brakes on the brake cue). Returns the lap (null: no finish within the limit), the stuck recoveries it needed, its
 * excursions off the surface (the out-lap included), the % of the flying lap below 25 km/h and the ticks of that
 * outside Monaco's Loews hairpin.
 */
function soloLap(data, preset, pace, limitTicks, lineOffset = 0) {
    const sim = createSimFromData(data);
    sim.reset(false, soloSpawnIndex(sim.track));
    let driver = null;
    if (preset === 'auto') {
        resetAutopilotDriver(sim);
    } else {
        const base = HUMAN_PRESETS[preset.replace('+cue', '')];
        driver = createHumanDriver(sim, { ...base, pace, ...(preset.endsWith('+cue') ? { brake: 'cue' } : {}) });
        driver.reset();
    }
    const options = lineOffset === 0 ? { pace } : { pace, lineOffset };
    const input = { steer: 0, throttle: 0, brake: 0 };
    let recoveries = 0;
    let recovering = false;
    let excursions = 0;
    let wasOff = false;
    let flying = 0;
    let crawling = 0;
    let crawlingOutside = 0;
    for (let tick = 0; tick < limitTicks; tick++) {
        if (driver) {
            driver.drive(input);
        } else {
            driveAutopilot(sim, input, options);
        }
        const event = sim.tick(input);
        if (sim.recovering && !recovering) {
            recoveries++;
        }
        recovering = sim.recovering;
        const off = sim.offSurface !== null;
        excursions += off && !wasOff ? 1 : 0;
        wasOff = off;
        if (sim.phase === 'flying' && !recovering) {
            flying++;
            if (sim.state.vForward < CRAWL_SPEED) {
                crawling++;
                const metres = (sim.trackIndexHint ?? 0) * sim.track.spacing;
                crawlingOutside += metres < LOEWS_FROM || metres > LOEWS_TO ? 1 : 0;
            }
        }
        if (event?.type === 'finished') {
            return { lap: event, recoveries, excursions, crawlShare: (100 * crawling) / flying, crawlingOutside };
        }
    }
    return { lap: null, recoveries, excursions, crawlShare: 0, crawlingOutside: 0 };
}

check('the bots on the pace ladder\'s subset: valid laps, no stuck recovery; up to pace 1 no excursion, no crawl, no slower with pace', () => {
    const best = [];
    const rises = [];
    for (const slug of TRACKS) {
        const data = trackData(slug);
        const times = {};
        for (const pace of BOT_PACES) {
            const { lap, recoveries, excursions, crawlShare, crawlingOutside } = soloLap(data, 'auto', pace, 10 * 60 * 120);
            assert.ok(lap, `${slug} at ${pace}: no finish`);
            assert.ok(lap.valid, `${slug} at ${pace}: invalid (${lap.invalidation?.reason})`);
            assert.equal(recoveries, 0, `${slug} at ${pace}: ${recoveries} stuck recoveries`);
            times[pace] = lap.lapMs / 1000;
            if (pace <= 1) {
                assert.equal(excursions, 0, `${slug} at ${pace}: ${excursions} excursions off the surface`);
                assert.ok(crawlShare < (slug === 'monaco' ? CRAWL_LIMIT_MONACO : CRAWL_LIMIT), `${slug} at ${pace}: ${crawlShare.toFixed(1)} % of the lap below 25 km/h`);
                assert.ok(slug !== 'monaco' || crawlingOutside === 0, `monaco at ${pace}: ${crawlingOutside} ticks below 25 km/h outside Loews`);
            }
        }
        for (let n = 1; n < BOT_PACES.length; n++) {
            const rise = times[BOT_PACES[n]] - times[BOT_PACES[n - 1]];
            if (BOT_PACES[n] <= 1) {
                assert.ok(rise <= MAX_LAP_RISE, `${slug}: ${BOT_PACES[n - 1]} → ${BOT_PACES[n]} costs ${rise.toFixed(2)} s`);
            } else if (rise > 0) {
                rises.push(`${slug} ${BOT_PACES[n - 1]}→${BOT_PACES[n]} +${rise.toFixed(2)} s`);
            }
        }
        const fastest = Math.min(times[0.95], times[0.98], times[1], times[1.05], times[1.1]);
        assert.ok(fastest < times[0.86], `${slug}: the best of 0.95–1.1 ${fastest} s vs ${times[0.86]} s at 0.86`);
        best.push(`${slug} ${BOT_PACES.find((pace) => times[pace] === Math.min(...Object.values(times)))}`);
        for (const pace of OFFSET_PACES) {
            for (const lineOffset of [-LINE_OFFSET, LINE_OFFSET]) {
                const { lap, recoveries, excursions } = soloLap(data, 'auto', pace, 10 * 60 * 120, lineOffset);
                const where = `${slug} at ${pace}, line offset ${lineOffset}`;
                assert.ok(lap?.valid, `${where}: ${lap ? `invalid (${lap.invalidation?.reason})` : 'no finish'}`);
                assert.equal(recoveries, 0, `${where}: ${recoveries} stuck recoveries`);
                assert.equal(excursions, 0, `${where}: ${excursions} excursions off the surface`);
            }
        }
    }
    console.log(`  best pace per track: ${best.join(', ')}`);
    console.log(`  above pace 1, slower with pace (leaving the asphalt is allowed there): ${rises.join(', ') || 'none'}`);
});

check('the benches\' phone players drive the line: valid laps, no loops, recoveries and time under the caps', () => {
    const driverFile = join(root, 'scripts/game/lib/human-driver.mjs');
    const sha = createHash('sha1').update(readFileSync(driverFile)).digest('hex').slice(0, 8);
    const lines = [];
    for (const run of HUMAN_RUNS) {
        let recoveries = 0;
        let seconds = 0;
        const needed = [];
        for (const slug of TRACKS) {
            const { lap, recoveries: lapRecoveries } = soloLap(trackData(slug), run.preset, run.pace, HUMAN_LAP_LIMIT_TICKS);
            assert.ok(lap, `${run.preset} at ${run.pace} on ${slug}: no finish in 4 minutes (${lapRecoveries} recoveries)`);
            assert.ok(lap.valid, `${run.preset} at ${run.pace} on ${slug}: invalid (${lap.invalidation?.reason})`);
            assert.ok(
                lapRecoveries <= HUMAN_MAX_LAP_RECOVERIES,
                `${run.preset} at ${run.pace} on ${slug}: ${lapRecoveries} stuck recoveries on one lap`
            );
            recoveries += lapRecoveries;
            seconds += lap.lapMs / 1000;
            if (lapRecoveries > 0) {
                needed.push(`${slug} ${lapRecoveries}`);
            }
        }
        lines.push(`${run.preset} ${run.pace}: ${recoveries} recoveries (${needed.join(', ') || '-'}), ${seconds.toFixed(0)} s`);
        assert.ok(recoveries <= run.maxRecoveries, `${run.preset} at ${run.pace}: ${recoveries} stuck recoveries > ${run.maxRecoveries}`);
        assert.ok(seconds < run.w2Seconds, `${run.preset} at ${run.pace}: ${seconds.toFixed(0)} s, the W2 line ${run.w2Seconds} s`);
    }
    console.log(`  human-driver.mjs ${sha}: ${lines.join(' | ')}`);
});

/**
 * A faster car arriving from behind on Monza's main straight: the defender (autopilot, pace 0.9) at 50 m/s, the
 * attacker 25 m behind at 66 m/s. Returns the defender's largest move off its line in the next 2 s.
 */
function defenderMove(defence) {
    const data = trackData('monza');
    const defender = createSimFromData(data);
    const attacker = createSimFromData(data);
    const spawn = soloSpawnIndex(defender.track);
    const count = defender.track.count;
    const start = (spawn + 40) % count;
    defender.reset(false, start);
    attacker.reset(false, (start - 6 + count) % count);
    defender.state.vForward = 50;
    attacker.state.vForward = 66;
    resetAutopilotDriver(defender);
    resetAutopilotDriver(attacker);
    const defenderOptions = defence === undefined ? { pace: 0.9, others: [attacker] } : { pace: 0.9, defence, others: [attacker] };
    const attackerOptions = { pace: 1, others: [defender] };
    const a = { steer: 0, throttle: 0, brake: 0 };
    const b = { steer: 0, throttle: 0, brake: 0 };
    const track = defender.track;
    let moved = 0;
    for (let tick = 0; tick < 240; tick++) {
        driveAutopilot(defender, a, defenderOptions);
        driveAutopilot(attacker, b, attackerOptions);
        defender.tick(a);
        attacker.tick(b);
        const i = defender.trackIndexHint;
        const lateral = (defender.state.x - track.xs[i]) * track.nx[i] + (defender.state.z - track.zs[i]) * track.nz[i];
        moved = Math.max(moved, Math.abs(lateral - track.raceOffset[i]));
    }
    return moved;
}

check('defence: absent or 1 defends a faster arrival, 0 and a first threat at a share below 1 let it through', () => {
    const always = defenderMove(1);
    const absent = defenderMove(undefined);
    const never = defenderMove(0);
    const half = defenderMove(0.5);
    console.log(`  defender's move off its line: defence 1 ${always.toFixed(2)} m, absent ${absent.toFixed(2)}, 0 ${never.toFixed(2)}, 0.5 ${half.toFixed(2)}`);
    assert.ok(always >= 1, `defence 1 moved only ${always.toFixed(2)} m`);
    assert.equal(absent, always, 'absent must be exactly defence 1');
    assert.ok(never < always / 3, `defence 0 moved ${never.toFixed(2)} m`);
    assert.equal(half, never, 'at 0.5 the first threat goes through, exactly like 0');
    assert.equal(defenderMove(0.5), half, 'deterministic');
});

if (failures.length > 0) {
    console.error(`RACING LINE: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`Racing line: ${checks} checks passed.`);
