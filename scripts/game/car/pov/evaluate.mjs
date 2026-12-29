// Composite POV rules (spec v1.2 §5.5 "Composite POV", lead decisions D1-D4 and D7) from a harness metrics.json.
//   node evaluate.mjs <metrics.json> [out.json]   -> writes {framing, summary, rules} (default: pov_metrics.json beside it)
// The rules use the validator's result shape (id, title, status, value, limit, unit, detail, soft), so
// `validate.py --pov <out.json>` merges them as the "Composite POV" group.
//
// Framing in effect (F): R0 = today's game constants from the snapshot (pitch 4.5, ONBOARD_EYE (-0.030, +0.040, 0),
// WHEEL_TOP_NDC -0.21 = rim line 7.474 deg, 'close' top 12 deg, FULL {0.48, 86, -0.94}); a run.mjs --variant run is a
// framing-study candidate (R1 once the lead adopts it). The bands that move with pitch (coaming front, the §1.4
// baseline) follow the candidate as §5.6 says: the coaming band moves by the analytic shift of the design coaming
// point, and the baseline drift is only gated at R0 (the adopting decision restates the baseline).
//
// Retired in v1.2 (no longer emitted): POV.SILHOUETTE, POV.RIM_CLEARANCE (-> POV.CAR_PRESENCE, D2), the "whole glass"
// POV.MIRROR_GLASS_15 (-> right >= 0.90 / left >= 0.60 of the whole glass, D3), POV.HALO_HOOP <= 28 (-> 33 hard / 30
// target, D1), POV.PREDICTIONS_1_4 (-> soft POV.BASELINE_DRIFT).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const src = process.argv[2];
const out = process.argv[3] ?? join(dirname(src), 'pov_metrics.json');
const M = JSON.parse(readFileSync(src, 'utf8'));
const legacy = M.model?.kind === 'car.glb';
const rules = [];
const add = (id, title, status, value, limit, unit = '', detail = '', soft = false) =>
    rules.push({ id, title, status, value, limit, unit, detail, soft });
const ok = (c, soft = false) => (c ? 'PASS' : soft ? 'WARN' : 'FAIL');
const cfg = (framing, aspect = '16:9', fov = 86, yaw = 0) =>
    M.configs.find((c) => !c.calibration && !c.laptop && !c.showcase && c.framing === framing && c.aspectName === aspect && c.fov === fov && c.yawDeg === yaw);
const refC = cfg('close');
const refF = cfg('full');
if (!refC || !refF) {
    console.error('reference configs (16:9, 86 deg, yaw 0, close + full) missing');
    process.exit(2);
}
const c = refC.metrics;
const f = refF.metrics;
const within = (v, [lo, hi]) => v != null && v >= lo && v <= hi;
const r2 = (v) => (v == null || !Number.isFinite(v) ? v : Math.round(v * 100) / 100);
const r3 = (v) => (v == null || !Number.isFinite(v) ? v : Math.round(v * 1000) / 1000);
const variant = M.variant ?? null;
const framingName = variant ? `candidate ${variant.key}` : 'R0 (game constants)';
const model = legacy ? 'car.glb (today, baseline)' : `P26 ${M.model?.url ?? ''}${variant ? ` [POV variant ${variant.key}]` : ''}`;
const matrix = M.configs.filter((x) => !x.calibration && !x.laptop && !x.showcase && (x.haloColumn ?? 'shown') === 'shown');
const laptops = M.configs.filter((x) => x.laptop);
const numDeg = (v) => (typeof v === 'number' ? v : v === 'unobstructed' ? Infinity : v === 'no nose' ? -Infinity : null);

// ---- analytic projection (spec/regs_check.py proj(): design eye + ONBOARD_EYE, pitch, 86 deg horizontal, 16:9)
const V0 = { sideMm: -30, liftMm: 40, forwardMm: 0, pitchDeg: 4.5 };
const VF = variant?.constants ?? V0;
const P = M.p26Profile;
function projector(V) {
    if (!P) return null;
    const eye = [P.eye[0] + V.sideMm / 1000, P.eye[1] + V.liftMm / 1000, P.eye[2] + V.forwardMm / 1000];
    const pitch = (V.pitchDeg * Math.PI) / 180;
    return (p, hfov = 86, aspect = 16 / 9) => {
        const d = p.map((v, i) => v - eye[i]);
        const y = d[1] * Math.cos(pitch) + d[2] * Math.sin(pitch);
        const z = -d[1] * Math.sin(pitch) + d[2] * Math.cos(pitch);
        const th = Math.tan((hfov / 2) * (Math.PI / 180));
        const tv = th / aspect;
        return [100 * (0.5 - (d[0] / z / th) * 0.5), 100 * (0.5 - (y / z / tv) * 0.5)];
    };
}
const projR0 = projector(V0);
const projF = projector(VF);
const coamingShift = projR0 && projF && c.coamingFront?.point ? projF(c.coamingFront.point)[1] - projR0(c.coamingFront.point)[1] : 0;

// ================================================================== hard criteria (§5.5, D1-D4, D7)
// D1: hoop band lowest point (visible tube, 'close', x 35-65 %): hard <= 33, target <= 30 (soft)
const low = c.halo.hoopBandPct?.[1];
const lapHoop = (fov) => laptops.find((x) => x.width === 1920 && x.height === 1080 && x.framing === 'close' && x.fov === fov)?.metrics?.halo?.hoopBandPct ?? null;
add('POV.HALO_HOOP', "Halo hoop band lowest point <= 33% at 16:9 / 86 deg / 'close' (visible tube, x 35-65%; lead decision D1)",
    ok(low != null && low <= 33), { bandPct: c.halo.hoopBandPct, lowestByColumnPct: c.halo.hoopLowestByColumnPct, bandAt75: lapHoop(75), bandAt90: lapHoop(90),
        full: f.halo.hoopBandPct }, 33, '%', legacy ? "car.glb's hoop is part of its body mesh: classified as body pixels above 0.70 m" : `framing ${framingName}; 75 / 90 deg bands from the 1920x1080 'close' laptop shots`);
add('POV.HALO_HOOP_TARGET', 'Halo hoop band lowest point <= 30% (D1 target, reached through the framing study)', ok(low != null && low <= 30, true),
    low ?? null, 30, '%', `framing ${framingName}`, true);

if (!legacy) {
    // D2: car presence over the central 20 % (x 40-60 %), reference view both framings + laptop set x {75, 90} x both framings
    const d2shots = [['ref_close', c], ['ref_full', f], ...laptops.map((x) => [x.name, x.metrics])];
    const per = d2shots.map(([name, m]) => ({ shot: name, minDeg: m.noseOverWheel?.central20?.minDeg ?? null, atXPct: m.noseOverWheel?.central20?.atXPct ?? null,
        runAtCentre05: m.noseOverWheel?.runAtCentre05 ?? null }));
    const worst = per.reduce((a, p) => (numDeg(p.minDeg) < numDeg(a.minDeg) ? p : a), per[0]);
    const missingLaptops = laptops.length < 16;
    const d2ok = per.every((p) => numDeg(p.minDeg) != null && numDeg(p.minDeg) >= 0.5) && !missingLaptops;
    add('POV.CAR_PRESENCE', 'Nose / chassis top visible >= 0.5 deg above the steering-wheel assembly in every column x 40-60% (lead decision D2)',
        ok(d2ok), { worst, perShot: per }, 0.5, 'deg',
        `framing ${framingName}; reference view both framings${missingLaptops ? ` - LAPTOP SET MISSING (${laptops.length}/16 shots): run.mjs --matrix full or --laptops` : ' + the laptop set (4 viewports x 75/90 deg x both framings)'}; `
        + "assembly = wheel + hands (cockpit-only pass); car = body pixels of the nose/chassis/cockpit-front pass");

    // D7 / owner rule: the whole wheel in 'full' on the laptop set at 75 and 90 deg
    const wheelRows = laptops.filter((x) => x.framing === 'full').map((x) => {
        const b = x.metrics.wheelBox;
        const [x0, y0, x1, y1] = b.vertexBoxPx;
        const W = x.width;
        const H = x.height;
        const tol = 0.25;  // px: the game places the heel floor exactly on NDC -0.94 (97 %)
        const okRow = y0 >= 0 && y1 <= 0.97 * H + tol && x0 >= 0.01 * W - tol && x1 <= 0.99 * W + tol;
        return { shot: x.name, whole: b.whole, ok: okRow, bottomPct: r2((y1 / H) * 100), leftPct: r2((x0 / W) * 100), rightPct: r2((x1 / W) * 100),
            topPct: r2((y0 / H) * 100), marginsPx: b.vertexMarginsPx, widthPct: b.widthPct, wheelScale: x.metrics.camera?.wheelScale ?? null };
    });
    const wheelOk = wheelRows.length === 8 && wheelRows.every((w) => w.ok);
    add('POV.WHEEL_FULL_LAPTOP', "Owner rule (D7): the whole steering wheel inside the frame in 'full' on the four laptops at 75 and 90 deg "
        + '(bottom <= 97%, left >= 1%, right <= 99%)', ok(wheelOk), wheelRows, { bottomPct: 97, leftPct: 1, rightPct: 99 }, '%',
    `framing ${framingName}; wheel assembly = every visible CK_WHEEL mesh vertex projected (hands allowed)${wheelRows.length === 8 ? '' : `; LAPTOP SET MISSING (${wheelRows.length}/8 'full' shots)`}`);

    // D3: mirror glass visible of its WHOLE projected area at +-15 deg head yaw, both framings
    const glass = [];
    for (const [yaw, side, lim] of [[-15, 'R', 0.9], [15, 'L', 0.6]]) {
        for (const framing of ['close', 'full']) {
            const g = cfg(framing, '16:9', 86, yaw)?.metrics?.mirrors?.glassBySide?.[side];
            glass.push({ yaw, framing, side, limit: lim, visibleOfWhole: g?.visibleOfWhole ?? null, inFrameFraction: g?.inFrameFraction ?? null,
                occludedBy: g?.occludedBy ?? null, ok: g?.visibleOfWhole != null && g.visibleOfWhole >= lim });
        }
    }
    add('POV.MIRROR_GLASS_15', 'Mirror glass at 15 deg head yaw: right >= 0.90, left >= 0.60 of the whole glass visible (16:9, 86 deg, both framings; D3)',
        ok(glass.length === 4 && glass.every((g) => g.ok)), glass, { right: 0.9, left: 0.6 }, '',
        `framing ${framingName}; visibleOfWhole = composite glass pixels / the glass's projected area on the unclipped image plane; inFrameFraction = the frame-cut share, occludedBy = the occluding pixels by class`);
}

// D4: nearest visible road at the reference view, both framings
add('POV.NEAREST_ROAD', 'Nearest visible road >= 3.0 m from the eye (reference view, both framings; D4)', ok(Math.min(c.depth.nearestRoad, f.depth.nearestRoad) >= 3.0),
    { close: c.depth.nearestRoad, closeAt: c.depth.nearestRoadAt, full: f.depth.nearestRoad, fullAt: f.depth.nearestRoadAt, centreColumn: c.depth.nearestRoadCentre,
        byStripClose: c.depth.nearestRoadByStrip ?? null, pixelsUnder3mClose: c.depth.roadPixelsUnder3m ?? null }, 3.0, 'm', `framing ${framingName}`);

add('POV.DECK_BAND_CLOSE', "'close' deck band (silhouette -> wheel top, centre column) >= 7.5%", ok(c.deckBandPct >= 7.5), c.deckBandPct, 7.5, '%',
    `'full': ${f.deckBandPct}%`);
const coamBand = [r2(61 + coamingShift), r2(64 + coamingShift)];
add('POV.COAMING_FRONT', `Coaming front ${coamBand[0]}-${coamBand[1]}% from the top${variant ? ' (R0 band 61-64 moved by the analytic shift of the design coaming point)' : ''}`,
    ok(within(c.coamingFront.y, coamBand)), c.coamingFront.y, coamBand, '%', variant ? `framing ${framingName}: shift ${r2(coamingShift)}% (restated band, proposed for the adopting decision)` : '');
for (const [name, m] of [['close', c], ['full', f]]) {
    const L = m.tyres.fl;
    const R = m.tyres.fr;
    const okL = L.pixels > 0 && within(L.topBandXPct?.[0], [15, 30]) && within(L.topBandXPct?.[1], [15, 30]);
    const okR = R.pixels > 0 && within(R.topBandXPct?.[0], [68, 85]) && within(R.topBandXPct?.[1], [68, 85]);
    add(`POV.TYRE_TOPS_${name.toUpperCase()}`, `Tyre tops visible, left x 15-30%, right 68-85% (${name})`, ok(okL && okR),
        { left: L.topBandXPct ?? null, right: R.topBandXPct ?? null, topYPct: [L.topPct ?? null, R.topPct ?? null] }, { left: [15, 30], right: [68, 85] }, '%',
        'x range of the visible tyre pixels within 1.5% of the frame height under each tyre\'s top');
}
if (!legacy) {
    const kc = c.knees;
    const k96 = cfg('close', '16:9', 96)?.metrics?.knees;
    const okR = kc.R.visible === true;
    const okL = (kc.L.clearPct ?? -1) >= 0.5 || k96?.L?.visible === true;
    add('POV.FW_KNEES', "FW endplate knees ('close'): right visible; left >= 0.5% clear of the shoulder or visible at 96 deg", ok(okR && okL),
        { right: kc.R, left: kc.L, left_at_96: k96?.L ?? null }, { right: 'visible', left: '>= 0.5% clear or visible at 96' }, '%',
        `'full' framing: right ${f.knees.R.visible ? 'visible' : 'hidden by the wheel'}, left ${f.knees.L.visible ? 'visible' : 'hidden by the wheel'}`);
} else {
    add('POV.FW_KNEES', 'FW endplate tops (car.glb baseline, detected)', 'SKIP', c.knees, null, '', 'car.glb has no design knee point; reported for reference');
}
add('POV.PILLAR_WIDTH', 'Halo pillar <= 2.5% of the frame width at 45% height', ok(c.halo.pillarWidthPctAt45 <= 2.5),
    { widthPct: c.halo.pillarWidthPctAt45, xPct: c.halo.pillarXPct, yPct: c.halo.pillarYPct }, 2.5, '%');
add('POV.FARTHEST_CAR', 'Farthest visible car pixel <= 2.35 m (both framings)', ok(Math.max(c.depth.farthestCar, f.depth.farthestCar) <= 2.35),
    { close: c.depth.farthestCar, closeAt: c.depth.farthestAt, full: f.depth.farthestCar }, 2.35, 'm', 'distance from the eye; drives postfx rigidDepth');
if (!legacy) {
    const bad = [];
    const badLap = [];
    let checked = 0;
    for (const x of [...matrix, ...laptops]) {
        const mm = x.metrics.mirrors;
        if (!mm) continue;
        const px = mm.highestInTyreColumnsPct;
        const v = mm.vertices;
        const vtx = v ? v.mirrorL.aboveMidInTyreCols + v.mirrorR.aboveMidInTyreCols : 0;
        const hit = (px != null && px < 50) || vtx > 0;
        if (x.laptop) {
            if (hit) badLap.push({ config: x.name, highestPixelPct: px, verticesAboveMid: vtx });
            continue;
        }
        checked++;
        if (hit) bad.push({ config: x.name, highestPixelPct: px, verticesAboveMid: vtx });
    }
    add('POV.MIRRORS_ABOVE_MID', 'No mirror housing / stay pixel or vertex above y 50% inside the tyre columns (whole matrix)', ok(bad.length === 0),
        { violations: bad.slice(0, 10), count: bad.length, configs: checked, laptopSet: { violations: badLap.slice(0, 10), count: badLap.length } }, 0, 'configs',
        'mirror zone = body in FIA X 990-1360, |Y| 350-720, Z 610-740; vertices also projected; the laptop set is reported, not gated');
}

// ================================================================== soft and report-only
if (!legacy) {
    add('POV.SILHOUETTE_PROFILE', 'Nose silhouette over the wheel top-edge columns and the centre column (report; replaces the retired POV.SILHOUETTE)', 'PASS',
        { ahead: c.silhouette.aheadDeg, aheadRowPct: c.silhouette.aheadRowPct, worst: c.silhouette.worstDeg, worstAtXPct: c.silhouette.worstXPct,
            columnsPct: c.silhouette.columnsPct, profileDeg: c.silhouette.profileDeg, rimLineDeg: c.silhouette.rimLineDeg }, null, 'deg', 'report only');
    // §1.4 W0-D baseline (spec v1.2): +-2 % drift warns unless a decision intended it. At R0 only; a candidate's own
    // run becomes its baseline when the lead adopts it.
    const base = [
        ['horizon', c.horizonPct, 42.59], ['silhouette row (centre)', c.silhouette.aheadRowPct, 54.63],
        ["wheel top 'close'", c.wheel.topRowPctCentre, 62.69], ["wheel top 'full'", f.wheel.topRowPctCentre, 55.0],
        ["deck band 'close'", c.deckBandPct, 8.06], ['coaming front', c.coamingFront.y, 63.05],
        ['tyre top y (L)', c.tyres.fl.topPct, 49.91], ['tyre top y (R)', c.tyres.fr.topPct, 49.91],
        ['tyre top x from (L)', c.tyres.fl.topBandXPct?.[0], 16.56], ['tyre top x to (L)', c.tyres.fl.topBandXPct?.[1], 28.18],
        ['tyre top x from (R)', c.tyres.fr.topBandXPct?.[0], 69.43], ['tyre top x to (R)', c.tyres.fr.topBandXPct?.[1], 80.94],
        ['knee L x', c.knees.L.x, 33.68], ['knee L y', c.knees.L.y, 59.88], ['knee R x', c.knees.R.x, 64.7], ['knee R y', c.knees.R.y, 59.88],
        ['hoop band from', c.halo.hoopBandPct?.[0], 17.22, false], ['hoop band to', c.halo.hoopBandPct?.[1], 31.94, false],
        ['pillar x from', c.halo.pillarXPct?.[0], 46.04, false], ['pillar x to', c.halo.pillarXPct?.[1], 47.86, false],
        ['pillar y from', c.halo.pillarYPct?.[0], 26.11, false], ['pillar y to', c.halo.pillarYPct?.[1], 55.37, false],
    ];
    const rows = base.map(([name, v, b, calibrated = true]) => ({ name, measured: v ?? null, baseline: b, delta: v == null ? null : r2(v - b), calibrated }));
    const off = rows.filter((r) => r.delta == null || Math.abs(r.delta) > 2);
    add('POV.BASELINE_DRIFT', '§1.4 rows within +-2% of the W0-D baseline (soft: a drift is intended by a decision or it is a finding)',
        variant ? 'SKIP' : ok(off.length === 0, true), rows, 2, '%',
        variant ? `framing ${framingName}: the W0-D baseline is an R0 baseline; the adopting decision restates it (these values)`
            : (off.length ? `off: ${off.map((r) => `${r.name} ${r.delta}`).join(', ')}` : ''), true);
}
const farMax = matrix.reduce((a, x) => (x.metrics.depth.farthestCar > a[0] ? [x.metrics.depth.farthestCar, x.name] : a), [0, null]);
const roadMin = matrix.reduce((a, x) => (x.metrics.depth.nearestRoad < a[0] ? [x.metrics.depth.nearestRoad, x.name] : a), [Infinity, null]);
add('POV.MATRIX_DEPTH', 'Over the matrix: farthest car pixel and nearest road (rigidDepth band for postfx)', ok(farMax[0] <= 2.35 && roadMin[0] >= 3.0, true),
    { farthestCar: farMax, nearestRoad: roadMin, configs: matrix.length }, { farthestCar: 2.35, nearestRoad: 3.0 }, 'm', 'soft: the spec gates the reference view; the matrix feeds postfx rigidDepth', true);
const noTyres = matrix.filter((x) => !(x.metrics.tyres.fl.pixels > 0 && x.metrics.tyres.fr.pixels > 0)).map((x) => x.name);
add('POV.MATRIX_TYRES', 'Over the matrix: both front tyres visible', ok(noTyres.length === 0, true), { hidden: noTyres.slice(0, 12), count: noTyres.length },
    0, 'configs', 'soft: yaw moves one tyre out of frame by design', true);
add('POV.WHEEL_FULL_SLIDER', "Whole wheel in 'full' over the FOV slider 70-105 deg on the laptop set (soft)", 'SKIP', null, null, '',
    'not in this run: the harness matrix covers 75 and 90 deg on the laptops (hard rule); the slider sweep is a wave-4 in-game check', true);
if (!legacy) {
    const vref = c.mirrors.vertices;
    add('POV.MIRROR_VERTICES', 'Mirror housings and stays, every vertex projected (reference view)', 'PASS', vref, null, '%', 'report only');
}
if (M.calibration) {
    const cal = M.calibration;
    const px = (s) => (s ? Math.hypot(s.dx, s.dy) : null);
    const rows = Object.fromEntries(Object.entries(cal).map(([framing, r]) => [framing, { car: { ...r.car, px: px(r.car) }, cockpit: { ...r.cockpit, px: px(r.cockpit) },
        halo: r.halo ? { ...r.halo, px: px(r.halo) } : null, pixels: { car: r.carPixels, cockpit: r.cockpitPixels, halo: r.haloPixels }, reference: r.reference }]));
    const okCal = Object.values(rows).every((r) => r.car.px <= 2 && r.cockpit.px <= 2);
    add('POV.CALIBRATION', 'Harness reproduces the in-game onboard view (edge registration, car and cockpit) within 2 px, per framing',
        ok(okCal), rows, 2, 'px', 'the halo is registered separately and reported only (camera.js draws the legacy onboard halo; the P26 halo is GLB geometry)');
} else if (!legacy) {
    add('POV.CALIBRATION', 'Harness calibration against in-game references (car and cockpit <= 2 px)', 'SKIP', null, 2, 'px',
        'not re-run in this P26 run: calibration is a car.glb run against in-game references (run.mjs --model carglb --refs ...); re-take it when the snapshot or the game camera changes', true);
}
if (legacy) {
    // Baseline run: the P26 screen-position criteria do not apply to car.glb; keep them as reported values.
    for (const r of rules) {
        if (/^POV\.(TYRE_TOPS|HALO_HOOP|PILLAR_WIDTH|DECK_BAND_CLOSE|COAMING_FRONT)/.test(r.id)) {
            r.detail = `baseline (car.glb): P26 criterion, reported for comparison; measured status would be ${r.status}. ${r.detail}`.trim();
            r.status = 'SKIP';
        }
    }
}
const summary = { model, profile: M.profile, framing: variant ? { key: variant.key, constants: variant.constants } : 'R0', PASS: 0, FAIL: 0, WARN: 0, SKIP: 0 };
for (const r of rules) summary[r.status]++;
writeFileSync(out, JSON.stringify({ summary, rules }, null, 1));
for (const r of rules) console.log(`${r.status.padEnd(4)} ${r.id}: ${JSON.stringify(r.value).slice(0, 220)}`);
console.log('SUMMARY', JSON.stringify(summary), '->', out);
