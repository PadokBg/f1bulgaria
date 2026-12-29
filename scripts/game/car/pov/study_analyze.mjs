// Ranks a framing study (study.mjs results.jsonl) against the lead decisions for the padok POV profile.
//
//   node study_analyze.mjs <results.jsonl> [out.json] [--top N] [--baseline <key>]
//
// Per variant (16:9 86 deg yaw 0 unless named):
//   D1  halo hoop lowest point over x 35-65% ('close')            hard <= 33 %, target <= 30 %
//   D2  nose/chassis top over the wheel assembly, central 20 %      >= 0.5 deg in 'close', 'full' and every laptop shot
//   D3  mirror glass visible of its WHOLE projected area            right (yaw -15) >= 0.90, left (yaw +15) >= 0.60
//   D4  nearest visible road ('close' and 'full')                   >= 3.0 m (form item: the mirror-stay gap)
//   D7  whole steering wheel on every laptop viewport in 'full'     vertex bbox inside the frame, margins in px
//   plus the other §5.5 POV numbers as reported values (coaming, horizon, tyre tops, knees, pillar, farthest car,
//   mirrors above mid).
// Hard = D1 (33), D7, pillar <= 2.5 %, farthest car <= 2.35 m, no mirror pixel above mid in the tyre columns, tyre tops
// in their x bands, right FW knee visible ('close'). D2 / D3 / D4 are reported as deficits: the POV profile alone
// cannot close them for every candidate, the form (G1) closes the rest.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const out = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
const argAt = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
};
const TOP = Number(argAt('top', 25));
const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const byKey = new Map(rows.map((r) => [r.key, r]));
const BASE = byKey.get(argAt('baseline', 'base'));

const num = (v) => (typeof v === 'number' ? v : v === 'unobstructed' ? Infinity : v === 'no nose' ? -Infinity : null);
const within = (v, [lo, hi]) => v != null && v >= lo && v <= hi;

export function summarise(r, base = BASE) {
    const s = r.shots;
    const c = s.ref_close;
    const f = s.ref_full;
    const laps = Object.entries(s).filter(([n]) => n.startsWith('lap'));
    const lapFull = laps.filter(([n]) => n.includes('_full_'));
    const d2 = { close: num(c.noseOverWheel.central20.minDeg), full: num(f.noseOverWheel.central20.minDeg) };
    for (const [n, m] of laps) d2[n] = num(m.noseOverWheel.central20.minDeg);
    const d2min = Math.min(...Object.values(d2));
    const d2worst = Object.entries(d2).reduce((a, [k, v]) => (v < a[1] ? [k, v] : a), [null, Infinity]);
    const glassR = [s.yawR_close, s.yawR_full].filter(Boolean).map((m) => m.mirrors.glassBySide.R);
    const glassL = [s.yawL_close, s.yawL_full].filter(Boolean).map((m) => m.mirrors.glassBySide.L);
    const minOf = (list, k) => Math.min(...list.map((g) => g[k] ?? 0));
    const tyreOk = (m) => {
        const L = m.tyres.fl;
        const R = m.tyres.fr;
        return L.pixels > 0 && R.pixels > 0 && within(L.topBandXPct?.[0], [15, 30]) && within(L.topBandXPct?.[1], [15, 30])
            && within(R.topBandXPct?.[0], [68, 85]) && within(R.topBandXPct?.[1], [68, 85]);
    };
    const wheel = lapFull.map(([n, m]) => {
        const mm = m.wheelBox.vertexMarginsPx;
        const b = base?.shots?.[n]?.wheelBox;
        return { shot: n, whole: m.wheelBox.whole, minMarginPx: Math.min(mm.left, mm.top, mm.right, mm.bottom), bottomPx: mm.bottom, topPx: mm.top,
            widthPct: m.wheelBox.widthPct, scale: m.camera.wheelScale, scaleVsBase: b ? +(m.camera.wheelScale / base.shots[n].camera.wheelScale).toFixed(4) : null };
    });
    const hoop = c.halo.hoopBandPct?.[1] ?? null;
    const road = Math.min(c.depth.nearestRoad, f.depth.nearestRoad);
    const hard = {
        D1_hoop33: hoop != null && hoop <= 33,
        D7_wheelWhole: wheel.length > 0 && wheel.every((w) => w.whole && w.minMarginPx >= 8),
        pillar: c.halo.pillarWidthPctAt45 <= 2.5,
        farthestCar: Math.max(c.depth.farthestCar, f.depth.farthestCar) <= 2.35,
        mirrorsAboveMid: !((c.mirrors.highestInTyreColumnsPct ?? 100) < 50)
            && (c.mirrors.vertices.mirrorL.aboveMidInTyreCols + c.mirrors.vertices.mirrorR.aboveMidInTyreCols) === 0,
        tyreTops: tyreOk(c) && tyreOk(f),
        kneeR: c.knees.R.visible === true,
    };
    return {
        key: r.key, constants: r.constants,
        D1: { hoopLowestPct: hoop, target30: hoop != null && hoop <= 30, hard33: hard.D1_hoop33 },
        D2: { minDeg: +d2min.toFixed(3), worst: d2worst[0], perShot: d2, pass: d2min >= 0.5, deficitDeg: +Math.max(0, 0.5 - d2min).toFixed(3),
            fullRunAtCentrePct: f.noseOverWheel.runAtCentre05?.[2] ?? 0, fullCentral10: num(f.noseOverWheel.central10.minDeg) },
        D3: { right: glassR.length ? minOf(glassR, 'visibleOfWhole') : null, left: glassL.length ? minOf(glassL, 'visibleOfWhole') : null,
            rightInFrame: glassR.length ? minOf(glassR, 'inFrameFraction') : null, leftInFrame: glassL.length ? minOf(glassL, 'inFrameFraction') : null,
            rightOccluders: glassR[0]?.occludedBy ?? null, leftOccluders: glassL[0]?.occludedBy ?? null },
        D4: { nearestRoad: road, pass: road >= 3.0, at: c.depth.nearestRoadAt, centre: c.depth.nearestRoadCentre, byStrip: c.depth.nearestRoadByStrip ?? null },
        D7: wheel,
        other: {
            horizonPct: c.horizonPct, coamingFrontPct: c.coamingFront.y, deckBandClosePct: c.deckBandPct, silAheadRowPct: c.silhouette.aheadRowPct,
            wheelTopClosePct: c.wheel.topRowPctCentre, wheelTopFullPct: f.wheel.topRowPctCentre,
            tyreTopYPct: [c.tyres.fl.topPct ?? null, c.tyres.fr.topPct ?? null], tyreTopXClose: [c.tyres.fl.topBandXPct ?? null, c.tyres.fr.topBandXPct ?? null],
            kneesClose: { L: c.knees.L, R: c.knees.R }, kneesFull: { L: f.knees.L.visible, R: f.knees.R.visible },
            // §5.5: left knee >= 0.5 % clear of the shoulder, or visible at 96 deg (only the final shot list has 96)
            kneeLRule: (c.knees.L.clearPct ?? -1) >= 0.5 || s.ref_close_96?.knees?.L?.visible === true,
            kneeL96: s.ref_close_96 ? s.ref_close_96.knees.L : null,
            pillarWidthPct: c.halo.pillarWidthPctAt45, pillarYPct: c.halo.pillarYPct, farthestCar: Math.max(c.depth.farthestCar, f.depth.farthestCar),
            hoopBandPct: c.halo.hoopBandPct, silhouetteProfileDeg: c.silhouette.profileDeg,
        },
        hard, hardPass: Object.values(hard).every(Boolean),
    };
}

// Distance from today's constants (the smaller the change, the better when everything else ties).
function change(k) {
    return Math.abs(k.pitchDeg - 4.5) / 3 + Math.abs(k.liftMm - 40) / 15 + Math.abs(k.forwardMm) / 20;
}

// Score (higher is better): D2 first (its deficit is what the form must make up), then D1, D3, D4, then change.
function score(sm) {
    const d2 = Math.min(sm.D2.minDeg, 1.5);
    const d1 = sm.D1.hoopLowestPct == null ? -10 : Math.min(33 - sm.D1.hoopLowestPct, 6);
    const d3 = Math.min(sm.D3.right ?? 0, 0.9) / 0.9 + Math.min(sm.D3.left ?? 0, 0.6) / 0.6;
    const d4 = Math.min(sm.D4.nearestRoad, 3.0);
    const horizon = -Math.max(0, 36 - sm.other.horizonPct);
    return +(3 * d2 + 0.6 * d1 + 1.5 * d3 + 1.0 * d4 + 0.5 * horizon - 0.5 * change(sm.constants)).toFixed(3);
}

// ------------------------------------------------------------------ G1 form targets (D2)
// For the D2 band of one shot: where the nose silhouette sits in each 1 % column (FIA mm), how far it must rise at that
// point so that it clears the wheel assembly by `clearDeg` (+ `marginDeg` build margin), and whether that is legal there:
// top <= arc - 7 (acceptance; the arc itself is RV-BODY-FRONT) ahead of X 955, <= 645 over X 955..1480 (C cockpit
// zone), plan |Y| <= planform_half_width_max. legalBoundDeg = the best silhouette the envelope allows in that column
// (a flat top AT the limit out to the planform max, knife-edged: an upper bound no real section reaches).
export function formTargets(result, shotName, regs, { clearDeg = 0.5, marginDeg = 0.25, band = [40, 60] } = {}) {
    const m = result.shots[shotName];
    const pts = m.noseOverWheel.silhouettePoints;
    if (!pts) return null;
    const { S, XMID, TH, G0 } = result.model.frame;
    const [ex, ey, ez] = m.camera.eye;
    const E = regs.nose_and_chassis;
    const XC = regs.planes_abs_X.XC;
    const arc = (X) => -4853 + Math.sqrt(Math.max(5500 ** 2 - (X - (XC - 1000)) ** 2, 0));
    const pm = E.planform_half_width_max;
    const lerp = (xs, ys, x) => {
        if (x <= xs[0]) return ys[0];
        for (let i = 0; i < xs.length - 1; i++) if (x <= xs[i + 1] && xs[i + 1] > xs[i]) return ys[i] + ((x - xs[i]) * (ys[i + 1] - ys[i])) / (xs[i + 1] - xs[i]);
        return ys[ys.length - 1];
    };
    const zEnv = (X) => (X <= XC - 875 ? arc(X) - 7 : X <= XC - 350 ? 645 : null);
    const toFia = ([x, y, z]) => {
        const Y = -x / S;
        const zr = y / S;
        const xr = XMID - z / S;
        return [xr * Math.cos(TH) + zr * Math.sin(TH), Y, -xr * Math.sin(TH) + zr * Math.cos(TH) + G0];
    };
    const toGame = ([X, Y, Z]) => {
        const dz = Z - G0;
        const xr = X * Math.cos(TH) - dz * Math.sin(TH);
        const zr = X * Math.sin(TH) + dz * Math.cos(TH);
        return [-Y * S, zr * S, (XMID - xr) * S];
    };
    const depression = ([x, y, z]) => (Math.atan2(ey - y, Math.hypot(x - ex, z - ez)) * 180) / Math.PI;
    const cols = [];
    for (let k = band[0]; k <= band[1]; k++) {
        const p = pts[k];
        if (!p) {
            cols.push({ xPct: k, note: 'no silhouette point' });
            continue;
        }
        const [gx, gy, gz, silDeg, wheelDeg] = p;
        const fia = toFia([gx, gy, gz]);
        const target = wheelDeg == null ? null : wheelDeg - clearDeg - marginDeg;
        // the sight line at `deg` below level passes this far above (+) / below (-) the silhouette point, in FIA mm
        const dh = Math.hypot(gx - ex, gz - ez);
        const lineAbove = (deg) => (ey - Math.tan((deg * Math.PI) / 180) * dh - gy) / S / Math.cos(TH);
        const raiseMm = target != null && silDeg > target ? lineAbove(target) : 0;
        // slack: how far the point may DROP before the column falls under the bare clearDeg (no build margin)
        const slackMm = wheelDeg == null ? null : -lineAbove(wheelDeg - clearDeg);
        const zMax = zEnv(fia[0]);
        const yMax = lerp(pm.X, pm.Y, fia[0]);
        // legal bound in this column: the vertical plane through the eye and the silhouette point
        const tanA = (gx - ex) / (gz - ez);
        let best = [Infinity, null];
        for (let X = -1000; X <= XC - 350; X += 5) {
            const gzA = (XMID - X) * S;
            const Y = -(ex + (gzA - ez) * tanA) / S;
            const Zl = zEnv(X);
            if (Zl == null || Math.abs(Y) > lerp(pm.X, pm.Y, X) || gzA <= ez) continue;
            const d = depression(toGame([X, Y, Zl]));
            if (d < best[0]) best = [d, X];
        }
        cols.push({ xPct: k, silDeg, wheelDeg, targetDeg: target == null ? null : +target.toFixed(3), pointFia: fia.map((v) => +v.toFixed(1)),
            raiseMm: +raiseMm.toFixed(1), slackMm: slackMm == null ? null : +slackMm.toFixed(1), zRequired: +(fia[2] + raiseMm).toFixed(1), zEnvelope: zMax == null ? null : +zMax.toFixed(1),
            yEnvelope: +yMax.toFixed(1), legalHere: zMax != null && fia[2] + raiseMm <= zMax + 1e-6 && Math.abs(fia[1]) <= yMax + 1e-6,
            legalBoundDeg: +best[0].toFixed(3), legalBoundAtX: best[1], feasibleInColumn: target == null || best[0] <= target });
    }
    const need = cols.filter((c) => c.raiseMm > 0);
    return { shot: shotName, clearDeg, marginDeg, band, columns: cols,
        summary: { columnsNeedingRaise: need.length, maxRaiseMm: need.length ? Math.max(...need.map((c) => c.raiseMm)) : 0,
            minSlack: cols.filter((c) => c.slackMm != null).reduce((a, c) => (c.slackMm < a.slackMm ? c : a), { slackMm: Infinity }),
            X: need.length ? [Math.min(...need.map((c) => c.pointFia[0])), Math.max(...need.map((c) => c.pointFia[0]))] : null,
            absY: need.length ? [Math.min(...need.map((c) => Math.abs(c.pointFia[1]))), Math.max(...need.map((c) => Math.abs(c.pointFia[1])))] : null,
            illegalAtCurrentPoint: need.filter((c) => !c.legalHere).map((c) => c.xPct),
            infeasibleColumns: cols.filter((c) => c.feasibleInColumn === false).map((c) => c.xPct) } };
}

const sums = rows.map((r) => summarise(r));
for (const sm of sums) sm.score = score(sm);
const ranked = [...sums].sort((a, b) => Number(b.hardPass) - Number(a.hardPass) || b.score - a.score);
const fmt = (v, d = 2) => (v == null ? '-' : typeof v === 'number' ? v.toFixed(d) : String(v));
console.log('rank key                          pitch lift fwd  rim   close | D1 hoop | D2 min (worst)        | D3 R/L      | D4 road | horizon coaming | hard | score');
ranked.slice(0, TOP).forEach((sm, i) => {
    const k = sm.constants;
    console.log(`${String(i + 1).padStart(4)} ${sm.key.padEnd(30)} ${fmt(k.pitchDeg, 1).padStart(5)} ${fmt(k.liftMm, 1).padStart(5)} ${fmt(k.forwardMm, 0).padStart(4)} `
        + `${fmt(k.rimDeg).padStart(5)} ${fmt(k.closeDeg).padStart(5)} | ${fmt(sm.D1.hoopLowestPct).padStart(7)} | ${fmt(sm.D2.minDeg, 3).padStart(7)} (${String(sm.D2.worst).slice(0, 14).padEnd(14)}) `
        + `| ${fmt(sm.D3.right, 3)}/${fmt(sm.D3.left, 3)} | ${fmt(sm.D4.nearestRoad, 3).padStart(7)} | ${fmt(sm.other.horizonPct).padStart(7)} ${fmt(sm.other.coamingFrontPct).padStart(7)} `
        + `| ${sm.hardPass ? 'ok  ' : Object.entries(sm.hard).filter(([, v]) => !v).map(([n]) => n).join(',')} | ${sm.score}`);
});
// --form <key> --regs <regs json>: G1 form targets for that variant (every 'full' shot at yaw 0 and 'close' reference)
let form = null;
if (argAt('form')) {
    const r = byKey.get(argAt('form'));
    if (!r) throw new Error(`--form: no variant ${argAt('form')} in ${file}`);
    const regs = JSON.parse(readFileSync(argAt('regs'), 'utf8'));
    form = {};
    for (const name of Object.keys(r.shots).filter((n) => n === 'ref_close' || n === 'ref_full' || /^lap.*_full_/.test(n))) {
        form[name] = formTargets(r, name, regs, { marginDeg: Number(argAt('margin', 0.25)) });
        const s = form[name]?.summary;
        if (s) console.log(`FORM ${r.key} ${name}: ${s.columnsNeedingRaise} columns need a raise, max ${s.maxRaiseMm} mm, X ${JSON.stringify(s.X)}, |Y| ${JSON.stringify(s.absY)}, `
            + `illegal at the current point: ${JSON.stringify(s.illegalAtCurrentPoint)}, infeasible columns: ${JSON.stringify(s.infeasibleColumns)}; `
            + `least slack ${s.minSlack.slackMm} mm at x ${s.minSlack.xPct}% (FIA ${JSON.stringify(s.minSlack.pointFia)})`);
    }
}
if (out) writeFileSync(out, JSON.stringify({ source: file, variants: sums.length, ranked, form }, null, 1));
