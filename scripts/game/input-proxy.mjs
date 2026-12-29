/**
 * What the input device costs, holding the driver's brain constant (W3b A5.2;
 * the port of the step-7 audit's input-proxy and lateral-demand probes). The
 * brain is the repo autopilot at `--pace`; only the way its intent reaches
 * tick() changes (scripts/game/lib/human-driver.mjs):
 *
 *   pad        analog steer, the brain's pedals                  (gamepad)
 *   kbd        sigma-delta key tapping, 0.05 s minimum hold      (keyboard)
 *   phoneMan   tapping with a 0.083 s minimum hold (a thumb), the brain's pedals
 *   phone      phoneMan with the automatic throttle
 *   *+lag      the same with every channel 0.2 s (pad, kbd) or 0.25 s (phone) late
 *
 * Each digital row runs in two variants:
 *   base   the aids off: no steering assist, throttle = brake ? 0 : 1 (the audit's rows, bit for bit)
 *   w3     what the game ships: steerShaping.js on (the keys without its slide rule), autoThrottle.js's
 *          policy with the lifts for stepped steering on the phone rows
 *
 * Per row: lap, validity, off-track / slide / wheelspin shares of the flying
 * lap, walls, recoveries, key presses, and two readings of the steering's
 * lateral demand on every flying tick above 100 km/h with |steer| > 0.02:
 *   kinematic  v²·tan δ / L against baseGrip + downforceCoef·v² (the audit's
 *              number; the front peaks at 1.0–1.4 of it above 100 km/h)
 *   front      the front axle's slip angle against its peak slip
 *              (state.out.slipAngF / gripPeakSlipFront; past 1 is over the peak)
 * The static table holds a held key at constant speed: full lock and the
 * shaped ceiling, kinematic and front (a steady-state skidpad on physics.js).
 * Not a human model: an A/B of the input path; absolute laps are the bot's.
 *
 * One deterministic lap per row flips on small changes (a tap one step
 * harder at 300 km/h puts a lap in the grass), so `--spread=s` also runs the
 * brains at pace − s and pace + s and judges the median of the three laps.
 *
 *   node scripts/game/input-proxy.mjs [--pace=0.85] [--spread=0] [--tracks=red_bull_ring.monza.monaco.spa.silverstone]
 *        [--rows=pad.kbd.phoneMan.phone.pad-lag.kbd-lag.phone-lag] [--variants=base.w3]
 *        [--share=1] [--start=0.4] [--ramp=0.25] [--slip=0.02|off]   (tuning: STEER_SHAPING)
 *
 * Lists take '.' or ',' between items ('-lag' = '+lag'), so the flags fit the
 * lab suite's charset; `--slip=off` is the buttons' shaper without its slide rule. The
 * last line is `BENCH {json}` (≤ 3.5 KB) with the A5.2 verdicts on the w3
 * rows: kinematic p95 ≤ 1.0 (the plan's gate), front p95 ≤ 1.1 (the tyre
 * reading), kbd and phone within +4 % of pad on a valid lap, kbd+lag and
 * phone+lag valid with ≤ 3 walls (the plan's gate), and `lagNoWorse`: each
 * +lag w3 row valid wherever its base row is, with no more walls and a lap
 * within +4 % of it (the non-regression reading proposed for that gate).
 *
 * `--gate=a27` reads LB-A27 (A5.2-R) instead, its one estimator on the five
 * tracks: per row, the median over brains 0.80 … 0.88 in 0.01 steps of the
 * row's lap ÷ the reference's lap at the same pace, an invalid lap or a DNF
 * counting as slowest (recoveries and walls: the mean per lap over the nine).
 * Item 1: front p95 ≤ 1.10 for kbd~ and phone~ on all 5, the unshaped rows
 * above 1.10 on ≥ 4 of 5; item 2: kbd~ and phone~ within +4 % of pad; item 3:
 * kbd+lag~ and phone+lag~ valid at every pace, recoveries ≤ pad+lag + 1,
 * walls ≤ pad+lag + 3, lap ≤ pad+lag × 1.10. Also printed, never judged: the
 * paired wins against the same row unshaped (item 4's distribution) and
 * phone+lag~ against the same 0.25 s lag on analog hands (pad+lag is 0.2 s).
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAR, FIXED_DT, createCarState, step } from '../../resources/js/game/physics.js';
import { createSimFromData, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { STEER_LADDER, STEER_SHAPING, steerCeiling } from '../../resources/js/game/steerShaping.js';
import { HUMAN_PRESETS, createHumanDriver } from './lib/human-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fail = (message) => {
    console.error(`input-proxy: ${message}`);
    process.exit(2);
};
const flags = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
        const match = /^--([a-z]+)=([A-Za-z0-9._,+-]+)$/.exec(arg);
        if (!match) {
            fail(`unknown argument ${arg} (flags only: --pace= --spread= --tracks= --rows= --variants= --share= --start= --ramp= --slip= --gate=a27)`);
        }
        return [match[1], match[2]];
    }),
);
const list = (value, fallback) => (value ?? fallback).split(/[.,]/).filter(Boolean);
const pace = Number(flags.pace ?? 0.85);
const spread = Number(flags.spread ?? 0);
const paces = spread > 0 ? [pace - spread, pace, pace + spread] : [pace];
const slugs = list(flags.tracks, 'red_bull_ring.monza.monaco.spa.silverstone');
const ROWS = ['pad', 'kbd', 'phoneMan', 'phone', 'pad+lag', 'kbd+lag', 'phone+lag'];
const rows = list(flags.rows, ROWS.join('.')).map((row) => row.replace(/-lag$/, '+lag'));
const variants = list(flags.variants, 'base.w3');
const shapingParams = { ...STEER_SHAPING };
for (const [flag, key] of [['share', 'peakShare'], ['start', 'pressStart'], ['ramp', 'rampSeconds'], ['slip', 'slideSlip']]) {
    if (flags[flag] !== undefined) {
        shapingParams[key] = flag === 'slip' && flags[flag] === 'off' ? Infinity : Number(flags[flag]);
    }
}
if (!(shapingParams.slideSlip >= 0 && shapingParams.slideSlip <= 1) && shapingParams.slideSlip !== Infinity) {
    fail('--slip must be in [0, 1] or off');
}
for (const row of rows) {
    if (!ROWS.includes(row)) {
        fail(`unknown row ${row}`);
    }
}
for (const variant of variants) {
    if (variant !== 'base' && variant !== 'w3') {
        fail(`unknown variant ${variant} (base, w3)`);
    }
}
if (!(pace > 0 && pace < 2) || !(spread >= 0 && spread < 0.2)) {
    fail('--pace must be in (0, 2) and --spread in [0, 0.2)');
}
for (const key of ['peakShare', 'pressStart', 'rampSeconds']) {
    if (!(shapingParams[key] > 0 && shapingParams[key] <= (key === 'pressStart' ? 1 : 5))) {
        fail(`${key} out of range`);
    }
}

const ratioAt = (speed, steer) => {
    const delta = (CAR.maxSteerAngle * Math.abs(steer)) / (1 + CAR.steerSpeedFalloff * speed);
    return (speed * speed * Math.tan(delta)) / CAR.wheelbase / (CAR.baseGrip + CAR.downforceCoef * speed * speed);
};
/** Steady-state front slip / peak of a held steer at a constant speed (flat dry asphalt, coasting). */
const flatTrack = { xs: [0], zs: [0], ys: [0], tx: [0], tz: [1], count: 1 };
const flatOptions = { onKerb: false, kerbPhase: 0, loadFactor: 1, bankAccel: 0 };
const frontAt = (speed, steer) => {
    const state = createCarState(flatTrack);
    state.vForward = speed;
    state.steer = steer;
    const held = { steer, throttle: 0, brake: 0 };
    for (let i = 0; i < 480; i++) {
        state.vForward = speed;
        step(state, held, FIXED_DT, true, 0, null, 1, flatOptions);
    }
    return Math.abs(state.out.slipAngF) / CAR.gripPeakSlipFront;
};
const staticRows = [100, 150, 200, 250, 300, 330].map((kmh) => {
    const speed = kmh / 3.6;
    const ceiling = steerCeiling(speed, shapingParams.peakShare);
    const ladder = Math.min(STEER_LADDER, Math.max(1, Math.round(ceiling * STEER_LADDER))) / STEER_LADDER;
    return {
        kmh,
        ceiling: +ceiling.toFixed(3),
        ladder,
        kinFull: +ratioAt(speed, 1).toFixed(2),
        kinShaped: +ratioAt(speed, ladder).toFixed(2),
        frontFull: +frontAt(speed, 1).toFixed(2),
        frontShaped: +frontAt(speed, ladder).toFixed(2),
    };
});

function driverOptions(row, variant, brainPace) {
    const preset = HUMAN_PRESETS[row];
    if (variant === 'base' || !preset.digital) {
        return { ...preset, pace: brainPace, shaping: false, autoThrottle: preset.autoThrottle ? 'raw' : false };
    }
    return { ...preset, pace: brainPace, shapingParams };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
function lap(data, row, variant, brainPace, extra) {
    const sim = createSimFromData(data);
    sim.reset(false, soloSpawnIndex(sim.track));
    const driver = createHumanDriver(sim, { ...driverOptions(row, variant, brainPace), ...extra });
    driver.reset();
    const input = { steer: 0, throttle: 0, brake: 0 };
    let finished = null;
    let walls = 0;
    let lastWall = -100;
    let offTicks = 0;
    let flyingTicks = 0;
    let slideTicks = 0;
    let recoveries = 0;
    let spinRearTicks = 0;
    const kinematic = [];
    const front = [];
    for (let tick = 0; tick < 600 * 120 && !finished; tick++) {
        driver.drive(input);
        const wasRecovering = sim.recovering;
        const event = sim.tick(input);
        if (sim.recovering && !wasRecovering) {
            recoveries++;
        }
        if (sim.phase === 'flying') {
            flyingTicks++;
            if (sim.offSurface !== null) {
                offTicks++;
            }
            const speed = Math.abs(sim.state.vForward);
            if (speed > 5 && Math.abs(sim.state.vLateral) / speed > 0.12) {
                slideTicks++;
            }
            if (sim.state.out.spin > 0.3) {
                spinRearTicks++;
            }
            const hit = sim.state.out.wallHit;
            if (hit && hit.tick > lastWall + 4) {
                walls++;
                lastWall = hit.tick;
            }
            if (sim.state.vForward > 100 / 3.6 && Math.abs(sim.state.steer) > 0.02) {
                kinematic.push(ratioAt(sim.state.vForward, sim.state.steer));
                front.push(Math.abs(sim.state.out.slipAngF) / CAR.gripPeakSlipFront);
            }
        }
        if (event?.type === 'finished') {
            finished = event;
        }
    }
    kinematic.sort((a, b) => a - b);
    front.sort((a, b) => a - b);
    const share = (n) => (flyingTicks ? +((n / flyingTicks) * 100).toFixed(1) : null);
    const over = (sorted, limit) => (sorted.length ? +((100 * sorted.filter((r) => r > limit).length) / sorted.length).toFixed(1) : 0);
    return {
        lapS: finished ? finished.lapMs / 1000 : null,
        valid: finished ? finished.valid : false,
        reason: finished && !finished.valid ? finished.invalidation?.reason ?? '?' : null,
        offPct: share(offTicks),
        slidePct: share(slideTicks),
        spinPct: share(spinRearTicks),
        walls,
        recoveries,
        presses: driver.stats.presses,
        kinP95: +pct(kinematic, 0.95).toFixed(2),
        kinMax: +(kinematic.at(-1) ?? 0).toFixed(2),
        kinOver1: over(kinematic, 1),
        frontP95: +pct(front, 0.95).toFixed(2),
        frontOver: over(front, 1.1),
    };
}

/** The median run of a row over the paces: by lap time, a DNF or an invalid lap counting as the slowest. */
const median = (runs) => [...runs].sort((a, b) => (a.valid && a.lapS !== null ? a.lapS : Infinity) - (b.valid && b.lapS !== null ? b.lapS : Infinity))[runs.length >> 1];
if (flags.gate !== undefined) {
    if (flags.gate !== 'a27') {
        fail('--gate takes a27');
    }
    gateA27();
    process.exit(0);
}
const results = [];
for (const slug of slugs) {
    const data = JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8'));
    for (const row of rows) {
        for (const variant of variants) {
            if (variant === 'w3' && !HUMAN_PRESETS[row].digital) {
                continue;
            }
            const runs = paces.map((brainPace) => lap(data, row, variant, brainPace));
            const middle = median(runs);
            results.push({ slug, row, variant, ...middle, walls: [...runs].map((r) => r.walls).sort((a, b) => a - b)[runs.length >> 1], laps: runs.map((r) => (r.lapS === null ? null : +r.lapS.toFixed(3))) });
        }
    }
}

console.log(`input-proxy: autopilot brain at pace ${paces.map((p) => p.toFixed(3)).join(' / ')}${paces.length > 1 ? ' (medians)' : ''}, ${slugs.length} tracks, ${results.length} rows; w3 assist ${JSON.stringify(shapingParams)}`);
console.table(staticRows);
console.table(
    results.map((r) => ({
        slug: r.slug,
        driver: r.row,
        aids: r.variant,
        lap: r.lapS === null ? 'DNF' : r.lapS.toFixed(3),
        valid: r.lapS === null ? '-' : r.valid ? 'yes' : `NO ${r.reason}`,
        ...(paces.length > 1 ? { laps: r.laps.map((x) => (x === null ? 'DNF' : x.toFixed(1))).join(' ') } : {}),
        off: `${r.offPct}%`,
        slide: `${r.slidePct}%`,
        spin: `${r.spinPct}%`,
        walls: r.walls,
        rec: r.recoveries,
        presses: r.presses,
        kinP95: r.kinP95,
        kinMax: r.kinMax,
        'kin>1': `${r.kinOver1}%`,
        frontP95: r.frontP95,
        'front>1.1': `${r.frontOver}%`,
    })),
);

// A5.2 verdicts on the w3 rows that ran.
const find = (slug, row, variant) => results.find((r) => r.slug === slug && r.row === row && r.variant === variant) ?? null;
const pace4 = {};
const ok = { kinematic: true, front: true, pace: true, lag: true, lagNoWorse: true };
const judged = { pace: 0, lag: 0, lagNoWorse: 0 };
const validLap = (r) => r.valid && r.lapS !== null;
for (const slug of slugs) {
    const pad = find(slug, 'pad', 'base');
    for (const row of ['kbd', 'phone']) {
        const r = find(slug, row, 'w3');
        if (!r) {
            continue;
        }
        ok.kinematic &&= r.kinP95 <= 1;
        ok.front &&= r.frontP95 <= 1.1;
        if (pad?.lapS) {
            const delta = r.valid && r.lapS !== null ? +((r.lapS / pad.lapS - 1) * 100).toFixed(1) : null;
            pace4[`${slug}:${row}`] = delta;
            ok.pace &&= delta !== null && delta <= 4;
            judged.pace++;
        }
    }
    for (const row of ['kbd+lag', 'phone+lag']) {
        const r = find(slug, row, 'w3');
        if (r) {
            ok.lag &&= validLap(r) && r.walls <= 3;
            judged.lag++;
        }
        const base = find(slug, row, 'base');
        if (r && base) {
            // No worse than the same late hands without the aids.
            ok.lagNoWorse &&= (!validLap(base) || (validLap(r) && r.lapS <= base.lapS * 1.04)) && r.walls <= base.walls;
            judged.lagNoWorse++;
        }
    }
}
const word = (flag, n = 1) => (n === 0 ? 'n/a' : flag ? 'PASS' : 'FAIL');
console.log(
    `A5.2 (w3 rows): kinematic p95 ≤ 1.0 ${word(ok.kinematic)}; front slip p95 ≤ 1.1 × peak ${word(ok.front)}; `
        + `kbd/phone within +4 % of pad ${word(ok.pace, judged.pace)}; +lag valid with ≤ 3 walls ${word(ok.lag, judged.lag)}; `
        + `+lag no worse than base (valid where base is, walls ≤ base, lap ≤ base + 4 %) ${word(ok.lagNoWorse, judged.lagNoWorse)}`,
);

const laps = {};
for (const r of results) {
    laps[r.slug] ??= {};
    laps[r.slug][`${r.row}${r.variant === 'w3' ? '~' : ''}`] = [r.lapS === null ? null : +r.lapS.toFixed(3), r.valid ? 1 : 0, r.walls, r.kinP95, r.frontP95];
}
console.log(`BENCH ${JSON.stringify({ tool: 'input-proxy', paces, assist: shapingParams, static: staticRows.map((s) => [s.kmh, s.ladder, s.kinFull, s.kinShaped, s.frontFull, s.frontShaped]), laps, ok, pace4 })}`);

/** LB-A27's reading: see the header. */
function gateA27() {
    const NINE = [0.8, 0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.87, 0.88];
    const middle = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const timeOf = (r) => (r.valid && r.lapS !== null ? r.lapS : Infinity);
    const summary = (runs, ref) => ({
        ratio: middle(runs.map((r, i) => timeOf(r) / ref[i].lapS)),
        front: middle(runs.map((r) => r.frontP95)),
        rec: mean(runs.map((r) => r.recoveries)),
        walls: mean(runs.map((r) => r.walls)),
        invalid: runs.filter((r) => r.lapS !== null && !r.valid).length,
        dnf: runs.filter((r) => r.lapS === null).length,
    });
    const rows = [];
    const bench = {};
    const ok = { grip: true, unshaped: true, pace: true, late: true };
    const over = { kbd: 0, phone: 0 };
    const missed = [];
    const wins = (runs, base) => {
        let won = 0;
        let lost = 0;
        runs.forEach((r, i) => {
            won += timeOf(r) < timeOf(base[i]) ? 1 : 0;
            lost += timeOf(r) > timeOf(base[i]) ? 1 : 0;
        });
        return `${won}-${lost}`;
    };
    for (const slug of slugs) {
        const data = JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8'));
        const run = (row, variant, extra) => NINE.map((brain) => lap(data, row, variant, brain, extra));
        const pad = run('pad', 'base');
        const padLag = run('pad+lag', 'base');
        const padLag30 = run('pad+lag', 'base', { reactionTicks: HUMAN_PRESETS['phone+lag'].reactionTicks });
        const reference = summary(padLag, pad);
        bench[slug] = { lag: [+reference.ratio.toFixed(3), +reference.rec.toFixed(1), +reference.walls.toFixed(1)] };
        rows.push({ slug, row: 'pad+lag', ratio: +reference.ratio.toFixed(3), against: 'pad', frontP95: reference.front, rec: +reference.rec.toFixed(1), walls: +reference.walls.toFixed(1), bad: 0, wins: '' });
        for (const row of ['kbd', 'phone', 'kbd+lag', 'phone+lag']) {
            const late = row.endsWith('+lag');
            const ref = late ? padLag : pad;
            const shaped = run(row, 'w3');
            const unshaped = run(row, 'base');
            const s = summary(shaped, ref);
            const u = summary(unshaped, ref);
            const bad = s.invalid + s.dnf;
            rows.push({ slug, row: `${row}~`, ratio: +s.ratio.toFixed(3), against: late ? 'pad+lag' : 'pad', frontP95: s.front, rec: +s.rec.toFixed(1), walls: +s.walls.toFixed(1), bad, wins: wins(shaped, unshaped) });
            rows.push({ slug, row, ratio: +u.ratio.toFixed(3), against: late ? 'pad+lag' : 'pad', frontP95: u.front, rec: +u.rec.toFixed(1), walls: +u.walls.toFixed(1), bad: u.invalid + u.dnf, wins: '' });
            bench[slug][`${row}~`] = [+s.ratio.toFixed(3), s.front, +s.rec.toFixed(1), +s.walls.toFixed(1), bad];
            if (late) {
                const pass = bad === 0 && s.rec <= reference.rec + 1 && s.walls <= reference.walls + 3 && s.ratio <= 1.1;
                ok.late &&= pass;
                if (!pass) {
                    missed.push(`${slug} ${row}~`);
                }
                if (row === 'phone+lag') {
                    bench[slug].lag30 = +summary(shaped, padLag30).ratio.toFixed(3);
                }
            } else {
                ok.grip &&= s.front <= 1.1;
                ok.pace &&= s.ratio <= 1.04;
                over[row] += u.front > 1.1 ? 1 : 0;
                if (s.front > 1.1 || s.ratio > 1.04) {
                    missed.push(`${slug} ${row}~`);
                }
            }
        }
    }
    ok.unshaped = over.kbd >= 4 && over.phone >= 4;
    console.log(`input-proxy --gate=a27: ${slugs.length} tracks, brains 0.80-0.88; assist ${JSON.stringify(shapingParams)}`);
    console.table(rows);
    const word = (flag) => (flag ? 'PASS' : 'FAIL');
    console.log(`LB-A27 item 1: front p95 <= 1.10 on kbd~ and phone~ ${word(ok.grip)}; unshaped above 1.10 on >= 4 of 5 (kbd ${over.kbd}, phone ${over.phone}) ${word(ok.unshaped)}`);
    console.log(`LB-A27 item 2: kbd~ and phone~ within +4 % of pad ${word(ok.pace)}`);
    console.log(`LB-A27 item 3: late rows valid, rec <= pad+lag + 1, walls <= pad+lag + 3, lap <= pad+lag x 1.10 ${word(ok.late)}`);
    console.log(`missed: ${missed.join(', ') || 'none'}`);
    console.log(`BENCH ${JSON.stringify({ tool: 'input-proxy', gate: 'a27', ok, over, missed, tracks: bench })}`);
}
