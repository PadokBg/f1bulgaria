/**
 * Track wear on the road surface.
 *
 *   - Skid marks in the wet (X2): the marks are an unlit alpha overlay, so at
 *     full strength they would also black out the wet road's reflections:
 *     every mark, old and new, fades to 20 % through the material opacity (a
 *     uniform — no recompile, no buffer rewrite), and laying is not
 *     attenuated a second time.
 *   - The S1 wear atlas (trackWear.js, near-track spec v2): deterministic,
 *     no seam at the start/finish line, rubber peaking at the racing line
 *     ± 0.8 m (the tyre lanes), marbles on corner exits, lock-up streaks in
 *     the braking zones, water at the low edges, neutral edge rows, the
 *     longest lap inside the memory budget.
 *   - P0: skid marks inside a lit tunnel darken with the road, the W4 wake
 *     ring with them; W4 wakes exist only where they can draw (H/U,
 *     FEATURE_GAME_VISUALS_V2) and show in the wet only.
 *   - W3 occluder light from U-ATMOS's lightingSnapshot (no sun intensity in
 *     it: the circuit's stands in) matches the scene-light form.
 *   - The phase-3 bakes in a Worker (trackWearWorker.js, run here on a
 *     worker_threads shim of the Web Worker API): byte-identical to the
 *     in-place bake, the main thread only posts the input, the road draws
 *     neutral stand-ins until they land, a disposed controller drops them.
 *   - Per frame (allocation probe, TurboFan): the skid writer, the phase-3
 *     road calls, and the flag-off road with its two-tap cloud mirror.
 *
 *   node scripts/game/surface-wear-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as ThreadWorker } from 'node:worker_threads';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { SkidMarks, WAKES } from '../../resources/js/game/skidmarks.js';
import { curvatureRanges } from '../../resources/js/game/sim.js';
import { WEAR_MARGIN, applySurfaceShaders, loadSurfacePhase3 } from '../../resources/js/game/surfaceShader.js';
import { surfaceLookFor } from '../../resources/js/game/surfaceLooks.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { WEAR, bakeHorizonRow, bakePhase3, bakeTrackWear, brakeEvents, canBakeOffThread, createAsphaltMicroTexture, createPhase3State, occluderRadiance, wearAt } from '../../resources/js/game/trackWear.js';
import { TUNNEL_LIGHT } from '../../resources/js/game/tunnelLight.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    if (process.argv[3].startsWith('road')) {
        await loadSurfacePhase3();
    }
    reportAllocations(probeFrame(process.argv[3]), { frames: 4000 });
    process.exit(0);
}

let checks = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    fn();
    checks++;
    console.log(`OK ${name}`);
}

/**
 * Lays a straight 3 m rear-tyre streak and returns the per-quad alpha.
 *
 * @param {boolean} wet
 * @returns {{marks: SkidMarks, alphas: number[]}}
 */
function layStreak(wet) {
    const marks = new SkidMarks(new THREE.Scene());
    marks.setWet(wet);
    const writer = marks.createWriter();
    const surface = { height: 0, gradient: 0, bank: 0 };
    for (let step = 0; step <= 30; step++) {
        writer.layLanes({ x: 0, z: step * 0.1, heading: 0 }, surface, false, 0.6, 0, 0, 1);
    }
    writer.end();
    const alphas = Array.from(marks.quadAlpha).filter((a) => a > 0);

    return { marks, alphas };
}

check('dry marks keep full opacity', () => {
    const { marks } = layStreak(false);
    assert.equal(marks.mesh.material.opacity, 1);
    marks.dispose();
});

check('wet: all marks fade to 20 % through the material opacity', () => {
    const marks = new SkidMarks(new THREE.Scene());
    const program = marks.mesh.material.version;
    marks.setWet(true);
    assert.ok(Math.abs(marks.mesh.material.opacity - 0.2) < 1e-9);
    assert.equal(marks.wet, true);
    assert.equal(marks.mesh.material.version, program, 'no material rebuild');
    marks.setWet(0.5);
    assert.ok(Math.abs(marks.mesh.material.opacity - 0.6) < 1e-9, 'wetness is continuous');
    marks.setWet(false);
    assert.equal(marks.mesh.material.opacity, 1, 'drying restores the marks');
    marks.setWet(Number.NaN);
    assert.equal(marks.mesh.material.opacity, 1, 'garbage → dry');
    marks.dispose();
});

check('wet laying is not attenuated twice (opacity alone carries the wet look)', () => {
    const dry = layStreak(false);
    const wet = layStreak(true);
    assert.ok(dry.alphas.length > 10, `streak laid ${dry.alphas.length} quads`);
    assert.deepEqual(wet.alphas, dry.alphas);
    dry.marks.dispose();
    wet.marks.dispose();
});

check('one draw a frame: DoubleSide in a single pass, no per-frame program rebuild', () => {
    const marks = new SkidMarks(new THREE.Scene());
    const material = marks.mesh.material;
    // Winding faces down when driving forward: both sides must draw.
    assert.equal(material.side, THREE.DoubleSide);
    assert.equal(material.transparent, true);
    // Without it three draws transparent DoubleSide as two passes and sets
    // needsUpdate before each, rebuilding the program parameters twice a frame.
    assert.equal(material.forceSinglePass, true);
    marks.dispose();
});

// ── P0: marks inside a lit tunnel ──

check('P0: marks inside the lit tunnel darken with the road (2^−evBelowSun), outside and unlit keep their tone', () => {
    const monaco = loadTrack('monaco');
    const marks = new SkidMarks(new THREE.Scene());
    marks.setTunnel(monaco.track, monaco.circuit.tunnel);
    const writer = marks.createWriter();
    const lay = (row) => {
        const before = marks.head;
        const sim = { trackIndexHint: row };
        for (let step = 0; step < 8; step++) {
            writer.write(1 / 60, { x: 0, z: step * 0.5, heading: 0, vForward: 40, out: { lockR: 1 } }, { height: 0 }, sim, { brake: 1 }, { lockR: 1 });
        }
        writer.end();
        return before;
    };
    // Force the rear lanes on: a hard lock-up signal.
    const inside = Math.round((monaco.circuit.tunnel.from + monaco.circuit.tunnel.to) / 2 / monaco.track.spacing);
    const outside = Math.round((monaco.circuit.tunnel.from - 200) / monaco.track.spacing);
    const tone = (from) => {
        for (let q = from; q < marks.head; q++) {
            if (marks.quadAlpha[q] > 0) {
                return marks.colors[q * 16];
            }
        }
        return null;
    };
    const q0 = lay(outside);
    const q1 = lay(inside);
    const open = tone(q0);
    const tunnelOff = tone(q1);
    assert.ok(open !== null && tunnelOff !== null, 'marks laid');
    assert.equal(tunnelOff, open, 'P0 off: the tunnel changes nothing');
    marks.setTunnelLit(true);
    const dark = 2 ** -TUNNEL_LIGHT.evBelowSun;
    assert.ok(Math.abs(tone(q1) - open * dark) < 1e-6, `inside: ${tone(q1)} vs ${open * dark}`);
    assert.equal(tone(q0), open, 'outside unchanged');
    marks.setTunnelLit(false);
    assert.equal(tone(q1), open, 'P0 off restores the tone');
    marks.dispose();
});

check('P0: the W4 wake ring darkens inside the lit tunnel with the marks', () => {
    const monaco = loadTrack('monaco');
    const marks = new SkidMarks(new THREE.Scene(), { visualsV2: true, quality: { shadows: 'high', postFx: true } });
    marks.setTunnel(monaco.track, monaco.circuit.tunnel);
    marks.setWet(true);
    assert.equal(marks.wakes.tunnel, marks.tunnel, 'setTunnel reaches the wake ring');
    const writer = marks.createWriter();
    const inside = Math.round((monaco.circuit.tunnel.from + monaco.circuit.tunnel.to) / 2 / monaco.track.spacing);
    for (let i = 0; i < 40; i++) {
        marks.update(1 / 60, null);
        writer.write(1 / 60, { x: 0, z: i * 1.2, heading: 0, vForward: 70, out: {} }, { height: 0 }, { trackIndexHint: inside }, null, {});
    }
    const wakes = marks.wakes;
    const laid = [];
    for (let q = 0; q < wakes.quadAlpha.length; q++) {
        if (wakes.quadAlpha[q] > 0) {
            laid.push(q);
        }
    }
    assert.ok(laid.length > 10, `wake quads laid (${laid.length})`);
    assert.ok(laid.every((q) => Number.isFinite(wakes.quadAlong[q])), 'each wake quad knows its lap metres');
    const open = wakes.colors[laid[0] * 16];
    marks.setTunnelLit(true);
    const dark = 2 ** -TUNNEL_LIGHT.evBelowSun;
    assert.equal(wakes.tunnelLit, true, 'setTunnelLit reaches the wake ring');
    assert.ok(Math.abs(wakes.colors[laid[0] * 16] - open * dark) < 1e-6, `inside: ${wakes.colors[laid[0] * 16]} vs ${open * dark}`);
    marks.setTunnelLit(false);
    assert.equal(wakes.colors[laid[0] * 16], open, 'P0 off restores the wake tone');
    marks.dispose();
});

check('W4 wakes: built only on H/U desktop with the flag, drawn only in the wet, faded by birth time', () => {
    const high = { shadows: 'high', postFx: true };
    const eligible = new SkidMarks(new THREE.Scene(), { visualsV2: true, quality: high });
    assert.ok(eligible.wakes, 'H + flag: wake ring built (hidden) for the warm-up');
    assert.equal(eligible.wakes.mesh.visible, false, 'dry: hidden');
    for (const [label, options] of [
        ['no flag', { quality: high }],
        ['phone', { visualsV2: true, lowPower: true, quality: {} }],
        ['rescue', { visualsV2: true, quality: { shadows: 'off' } }],
    ]) {
        const marks = new SkidMarks(new THREE.Scene(), options);
        assert.equal(marks.wakes, null, `${label}: no wake ring`);
        marks.dispose();
    }
    eligible.setWet(true);
    assert.equal(eligible.wakes.mesh.visible, true, 'wet: drawn');
    eligible.setTier('B');
    assert.equal(eligible.wakes.mesh.visible, false, 'B: hidden (H/U only)');
    eligible.setTier('H');
    const writer = eligible.createWriter();
    for (let i = 0; i < 90; i++) {
        eligible.update(1 / 60, null);
        writer.write(1 / 60, { x: 0, z: i * 1.2, heading: 0, vForward: 70, out: {} }, { height: 0 }, null, null, {});
    }
    const quads = Array.from(eligible.wakes.quadAlpha).filter((a) => a > 0).length;
    assert.ok(quads > 60, `wake quads laid (${quads})`);
    const births = eligible.wakes.birth.filter((b) => b > -1e3);
    assert.ok(births.length > 0 && Math.max(...births) <= eligible.time + 1e-6 && Math.min(...births) >= 0, 'births are the ring clock');
    assert.ok(eligible.wakes.mesh.material.userData.patches.some((p) => p.name === 'wake'), 'time-fade patch');
    const wet = eligible.wakes.mesh.material;
    const parameters = { vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader, uniforms: {}, defines: {} };
    wet.onBeforeCompile(parameters, null);
    assert.match(parameters.fragmentShader, new RegExp(`smoothstep\\(0\\.0, ${WAKES.fade.toFixed(1)}, vWakeAge\\)`), `fades over ${WAKES.fade} s`);
    eligible.setWet(false);
    assert.equal(eligible.wakes.mesh.visible, false, 'drying hides them');
    eligible.dispose();
});

// ── S1 wear atlas ──

/** @param {string} slug */
function loadTrack(slug) {
    const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
    const circuit = circuitFor(slug);

    return { circuit, track: prepareTrack(data, circuit) };
}

const monza = loadTrack('monza');
const bake = bakeTrackWear(monza.track);
const lap = monza.track.count * monza.track.spacing;

check(`atlas: ${bake.width} × ${bake.height} over the ${Math.round(lap)} m lap, deterministic`, () => {
    assert.equal(bake.height, WEAR.rows);
    assert.equal(WEAR.margin, WEAR_MARGIN, 'one lateral span for the bake and the shader');
    assert.ok(Math.abs(bake.width * bake.metresPerTexel - lap) < 1e-6, 'W texels cover exactly one lap (seamless repeat)');
    assert.ok(Math.abs(bake.metresPerTexel - 1) < 0.01, `≈ 1 m per texel (${bake.metresPerTexel})`);
    const again = bakeTrackWear(monza.track);
    assert.deepEqual(again.data, bake.data);
});

check('atlas: neutral edge rows (a clamped read beyond the span changes nothing)', () => {
    const { data, width, height } = bake;
    for (const row of [0, height - 1]) {
        for (let i = 0; i < width * 4; i++) {
            assert.equal(data[row * width * 4 + i], 0, `row ${row}`);
        }
    }
});

check('atlas: no seam at the start/finish line (column 0 against column W − 1)', () => {
    const { data, width, height } = bake;
    let seam = 0;
    let inner = 0;
    for (let j = 0; j < height; j++) {
        for (let c = 0; c < 4; c++) {
            const at = (i) => data[(j * width + i) * 4 + c];
            seam += Math.abs(at(0) - at(width - 1));
            inner += Math.abs(at(width >> 1) - at((width >> 1) - 1));
        }
    }
    assert.ok(seam <= inner * 2 + height, `seam ${seam} vs an ordinary column step ${inner}`);
});

/**
 * Picked apexes where the two tyre lanes do not resolve on the W3 racing line (LB-A25), each named for the art lens,
 * which judges it on rubber-line frames. Every other picked apex must resolve, and an entry that is no longer a picked
 * apex without lanes fails, so the list stays exactly what the art lens has to look at.
 */
const UNRESOLVED_APEXES = Object.freeze([
    {
        track: 'monza',
        metre: 3834,
        reason: "Ascari's last apex: the W3 line takes it almost straight (raceCurv −0.0092, −0.0199 on the W2 line), so the bake"
            + ' spreads its cars with nearly the straight-line wander (sigma 1.0 m, 0.25 m on the W2 line) and the two lanes merge'
            + ' into one saturated band (1.0 from x −5.5 to −2.0 m)',
    },
]);

check('rubber: the two tyre lanes at the racing line ± 0.8 m at the apexes', () => {
    const { track } = monza;
    // The apexes are the middle rows of the centreline corners: curvatureRanges reads track.curvature, which the
    // track contract pins, so the racing line cannot change which apexes or how many are checked.
    const apexes = [];
    const unresolved = [];
    for (const range of curvatureRanges(track, 0.02, 3)) {
        const row = Math.round((range.from + range.to) / 2);
        const next = (row + 1) % track.count;
        const s = (row + 0.5) * track.spacing;
        // The line and the half width where the atlas is read, between the rows as the bake lays them
        // (trackWearBake.js lerpRow). raceOffset[row] is the line 2 m earlier, and the W3 line crosses the
        // Rettifilo there (−1.73 m at 664 m, −1.05 m at 668 m).
        const half = 0.5 * (track.halfWidths[row] + track.halfWidths[next]);
        const line = 0.5 * (track.raceOffset[row] + track.raceOffset[next]);
        const at = (x) => wearAt(bake, s, x, half, 0);
        const lane = Math.max(at(line - 0.8), at(line + 0.8));
        apexes.push(Math.round(s));
        if (!(lane > at(line) && lane > at(line + 2.2) && lane > at(line - 2.2))) {
            unresolved.push(Math.round(s));
        }
    }
    const named = UNRESOLVED_APEXES.filter((apex) => apex.track === track.slug).map((apex) => apex.metre);
    console.log(`   ${track.slug}: ${apexes.length} centreline apexes, lanes resolve at ${apexes.length - unresolved.length};`
        + ` named for the art lens: ${named.map((metre) => `${metre} m`).join(', ') || 'none'}`);
    assert.ok(apexes.length >= 5, `${apexes.length} apexes`);
    const failing = unresolved.filter((metre) => !named.includes(metre));
    assert.deepEqual(failing, [], `the lanes do not resolve at ${track.slug} ${failing.join(', ')} m (${apexes.length - unresolved.length} of ${apexes.length} apexes)`);
    const stale = named.filter((metre) => !unresolved.includes(metre));
    assert.deepEqual(stale, [], `UNRESOLVED_APEXES names ${track.slug} ${stale.join(', ')} m, which is no picked apex without lanes: remove it`);
});

check('rubber: darker on the line than off it, and the line is saturated somewhere', () => {
    const { track } = monza;
    let onLine = 0;
    let offLine = 0;
    let n = 0;
    for (let row = 0; row < track.count; row += 7) {
        const s = (row + 0.5) * track.spacing;
        const half = track.halfWidths[row];
        const line = track.raceOffset[row];
        onLine += Math.max(wearAt(bake, s, line - 0.8, half, 0), wearAt(bake, s, line + 0.8, half, 0));
        const off = line > 0 ? line - 4 : line + 4;
        offLine += wearAt(bake, s, Math.max(-half + 0.5, Math.min(half - 0.5, off)), half, 0);
        n++;
    }
    assert.ok(onLine / n > 2 * (offLine / n), `on ${(onLine / n).toFixed(2)} vs off ${(offLine / n).toFixed(2)}`);
    let peak = 0;
    for (let i = 0; i < bake.data.length; i += 4) {
        peak = Math.max(peak, bake.data[i]);
    }
    assert.equal(peak, 255, 'normalised to the 95th percentile');
});

check('marbles: gathered past the apex (corner exits), not before it', () => {
    const { track } = monza;
    let exits = 0;
    let corners = 0;
    const band = (s, row) => {
        let sum = 0;
        const half = track.halfWidths[row];
        for (let x = -half - 1; x <= half + 1; x += 0.25) {
            sum += wearAt(bake, s, x, half, 1);
        }
        return sum;
    };
    for (const range of curvatureRanges(track, 0.02, 3)) {
        let apex = range.from;
        for (let r = range.from; r <= range.to; r++) {
            apex = Math.abs(track.raceCurv[r]) > Math.abs(track.raceCurv[apex]) ? r : apex;
        }
        let after = 0;
        let before = 0;
        for (let d = 8; d <= 60; d += 4) {
            const ra = (apex + Math.round(d / track.spacing)) % track.count;
            const rb = (apex - Math.round(d / track.spacing) + track.count) % track.count;
            after += band(ra * track.spacing, ra);
            before += band(rb * track.spacing, rb);
        }
        corners++;
        exits += after > before ? 1 : 0;
    }
    assert.ok(corners >= 5 && exits >= corners * 0.7, `exits heavier at ${exits} of ${corners} corners`);
});

check('lock-up streaks: in the braking zones (110 m before turn-in to 10 m past it)', () => {
    const { track } = monza;
    const events = brakeEvents(track).map((e) => e.from * track.spacing);
    let inZone = 0;
    let total = 0;
    const { data, width, height, metresPerTexel } = bake;
    for (let i = 0; i < width; i++) {
        let column = 0;
        for (let j = 0; j < height; j++) {
            column += data[(j * width + i) * 4 + 2];
        }
        if (column === 0) {
            continue;
        }
        total += column;
        const s = (i + 0.5) * metresPerTexel;
        if (events.some((e) => { const d = (((e - s + 12) % lap) + lap) % lap; return d <= 124; })) {
            inZone += column;
        }
    }
    assert.ok(total > 0, 'streaks baked');
    assert.ok(inZone / total > 0.95, `${((inZone / total) * 100).toFixed(1)} % inside braking zones`);
});

check('water potential: at the edges more than on the crown, less on the rubbered line', () => {
    const { track } = monza;
    let edge = 0;
    let centre = 0;
    for (let row = 0; row < track.count; row += 5) {
        const s = (row + 0.5) * track.spacing;
        const half = track.halfWidths[row];
        edge += Math.max(wearAt(bake, s, half - 0.4, half, 3), wearAt(bake, s, -half + 0.4, half, 3));
        centre += wearAt(bake, s, 0, half, 3);
    }
    assert.ok(edge > 1.5 * centre, `edge ${edge.toFixed(1)} vs centre ${centre.toFixed(1)}`);
});

check('memory: the longest lap (Spa) with mips stays under 4.8 MB', () => {
    const spa = bakeTrackWear(loadTrack('spa').track);
    const bytes = (spa.width * spa.height * 4 * 4) / 3;
    assert.ok(bytes <= 4.8e6, `${(bytes / 1e6).toFixed(2)} MB`);
    const tight = bakeTrackWear(loadTrack('spa').track, { maxWidth: 4096 });
    assert.ok(tight.width <= 4094 && Math.abs(tight.width * tight.metresPerTexel - spa.lap) < 1e-6, 'a 4096 GPU gets a coarser, still seamless atlas');
});

check('in-place bake time (informational: browsers bake in the worker; the machine is shared)', () => {
    const spa = loadTrack('spa');
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        bakeTrackWear(spa.track);
        bakeHorizonRow(spa.track, spa.circuit, null);
        createAsphaltMicroTexture().dispose();
        best = Math.min(best, performance.now() - t0);
    }
    console.log(`   Spa atlas + horizon + micro, in place: best of 3 = ${best.toFixed(1)} ms`);
});

check('W3: a stand beside the road is no wall across it (W7-D16): the road inside its bounding circle keeps the open horizon ahead', () => {
    const { track, circuit } = loadTrack('silverstone');
    const row = Math.round(3040 / track.spacing);
    // A 140 m stand 30 m off the centreline, 12 m high: its circle covers the road for over 100 m.
    const stand = { cx: track.xs[row] + track.nx[row] * 30, cz: track.zs[row] + track.nz[row] * 30, radius: 70, top: track.ys[row] + 12 };
    const horizon = bakeHorizonRow(track, circuit, [stand]);
    const open = bakeHorizonRow(track, circuit, null);
    const degrees = (value) => (value / 255) * 45;
    let covered = 0;
    let beside = 0;
    for (let i = row - 25; i <= row + 25; i++) {
        covered += Math.hypot(track.xs[i] - stand.cx, track.zs[i] - stand.cz) < stand.radius ? 1 : 0;
        for (const direction of [0, 1]) {
            const now = degrees(horizon[i * 4 + direction]);
            assert.ok(now - degrees(open[i * 4 + direction]) < 10, `row ${i}: ${now.toFixed(1)}° ${direction === 0 ? 'ahead' : 'behind'}`);
        }
        beside = Math.max(beside, degrees(horizon[i * 4 + 3]));
    }
    assert.ok(covered > 25, `${covered} rows inside the circle`);
    assert.ok(beside > 20, `and it still stands beside the road: ${beside.toFixed(1)}°`);
});

check('W3 occluder light: U-ATMOS\'s lightingSnapshot (no sun intensity) matches the scene-light form', () => {
    const { circuit, track } = loadTrack('spa');
    const look = surfaceLookFor(track.slug);
    const state = createPhase3State(track, circuit, look);
    const sun = circuit.atmosphere.sunIntensity;
    const sky = new THREE.Color(0.55, 0.62, 0.8);
    const ground = new THREE.Color(0.3, 0.27, 0.22);
    const hemi = 0.6;
    const sunColor = new THREE.Color(1, 0.94, 0.86);
    // Game's row G6: the scene lights by reference, with their intensities.
    state.setLighting({ hemiSky: sky, hemiGround: ground, hemiIntensity: hemi, sunColor, sunIntensity: sun, night: false });
    const scene = state.uniforms.uOccColor.value.clone();
    // U-ATMOS: hemisphere colours premultiplied, the sun as colour × sunScale only.
    const atmos = { hemiSky: sky.clone().multiplyScalar(hemi), hemiGround: ground.clone().multiplyScalar(hemi), sunColor, sunScale: 1, night: false };
    state.setLighting(atmos);
    const snapshot = state.uniforms.uOccColor.value.clone();
    for (const c of ['r', 'g', 'b']) {
        assert.ok(Math.abs(snapshot[c] - scene[c]) < 1e-6, `${c}: snapshot ${snapshot[c]} vs scene ${scene[c]}`);
    }
    const expected = new THREE.Color();
    occluderRadiance(expected, look.occluderAlbedo, (hemi * (sky.r + sky.g + sky.b)) / 3, (hemi * (ground.r + ground.g + ground.b)) / 3, sunColor, sun, false);
    assert.ok(Math.abs(snapshot.r - expected.r) < 1e-6, 'albedo × (hemisphere + ½ sun) / π with the circuit\'s sun');
    // The wet weather dims the sun through sunScale.
    state.setLighting({ ...atmos, sunScale: 0.4 });
    assert.ok(state.uniforms.uOccColor.value.r < snapshot.r, 'sunScale dims the occluders');
});

// ── The bakes in a Worker (a worker_threads shim of the Web Worker API) ──

/**
 * The Web Worker API on node:worker_threads, enough for trackWear.js: a
 * module worker whose `self.onmessage` / `self.postMessage` run the real
 * trackWearWorker.js.
 */
class WebWorkerShim {
    static created = 0;

    /** @param {URL} url */
    constructor(url) {
        WebWorkerShim.created++;
        const bootstrap = [
            "import { parentPort } from 'node:worker_threads';",
            'globalThis.self = globalThis;',
            'globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);',
            'const queue = [];',
            'let loaded = false;',
            "parentPort.on('message', (data) => (loaded ? globalThis.onmessage({ data }) : queue.push(data)));",
            `await import(${JSON.stringify(url.href)});`,
            'loaded = true;',
            'for (const data of queue) globalThis.onmessage({ data });',
        ].join('\n');
        this.onmessage = null;
        this.onerror = null;
        this.onmessageerror = null;
        this.thread = new ThreadWorker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`));
        this.thread.on('message', (data) => this.onmessage?.({ data }));
        this.thread.on('error', (error) => this.onerror?.({ error, preventDefault() {} }));
    }

    postMessage(data) {
        this.thread.postMessage(data);
    }

    terminate() {
        this.thread.terminate();
    }
}

{
    const spa = loadTrack('spa');
    const monaco = loadTrack('monaco');
    assert.equal(canBakeOffThread(), false, 'Node has no Worker: the bakes run in place');
    globalThis.Worker = WebWorkerShim;
    try {
        const t0 = performance.now();
        const pending = bakePhase3(spa.track, spa.circuit, { maxWidth: 8192 });
        const blocked = performance.now() - t0;
        const result = await pending;
        const wall = performance.now() - t0;
        check(`worker bake: byte-identical to the in-place bake; the main thread only posts the input (${blocked.toFixed(1)} ms of ${wall.toFixed(0)} ms)`, () => {
            assert.equal(WebWorkerShim.created, 1, 'one worker');
            const inPlace = bakeTrackWear(spa.track, { maxWidth: 8192 });
            assert.equal(result.wear.width, inPlace.width);
            assert.ok(Buffer.from(result.wear.data).equals(Buffer.from(inPlace.data)), 'the atlas');
            assert.ok(Buffer.from(result.horizon).equals(Buffer.from(bakeHorizonRow(spa.track, spa.circuit, null))), 'the horizon row');
            const micro = createAsphaltMicroTexture();
            assert.ok(Buffer.from(result.micro).equals(Buffer.from(micro.image.data)), 'the micro tile');
            micro.dispose();
            // Preparing and posting the input (plus the shim's synchronous
            // thread spawn) against the plan's 60 ms load budget; the 0.1–0.5 s
            // of baking is off the thread.
            assert.ok(blocked < 60, `main thread blocked ${blocked.toFixed(1)} ms`);
        });

        const materials = { asphalt: new THREE.MeshStandardMaterial(), grass: new THREE.MeshStandardMaterial() };
        const controller = applySurfaceShaders(materials, monaco.track, monaco.circuit, { tier: 'H', visualsV2: true, phase3: true });
        await loadSurfacePhase3();
        // The chunk is in: syncPatches ran in `ready`'s first step; the bake is in flight.
        await Promise.resolve();
        const standIn = controller.uniforms.tWear?.value;
        const key = materials.asphalt.customProgramCacheKey();
        await controller.ready;
        check('worker bake in the road: neutral stand-ins first, the real bakes swap in by uniform (no re-patch)', () => {
            assert.equal(standIn?.image.width, 1, 'a 1 × 1 neutral atlas while the worker bakes');
            assert.deepEqual(Array.from(standIn.image.data), [0, 0, 0, 0], 'neutral: no rubber, marbles, lock-ups or water');
            assert.ok(controller.uniforms.tWear.value.image.width > 1000, 'the atlas landed');
            assert.equal(controller.uniforms.tMicro.value.image.width, 256, 'the micro tile landed');
            assert.ok(controller.uniforms.tProfile.value.image.data.subarray(monaco.track.count * 4).some((v) => v > 0), 'the horizon row landed');
            assert.equal(materials.asphalt.customProgramCacheKey(), key, 'same program');
        });
        controller.dispose();

        // A worker that cannot start (a CSP without worker-src, say) or dies: the bakes still arrive, in place.
        globalThis.Worker = class {
            constructor() {
                throw new Error('blocked');
            }
        };
        const blockedBake = await bakePhase3(monaco.track, monaco.circuit, {});
        class DyingWorker extends WebWorkerShim {
            postMessage() {
                queueMicrotask(() => this.onerror?.({ error: new Error('died'), preventDefault() {} }));
            }
        }
        globalThis.Worker = DyingWorker;
        const diedBake = await bakePhase3(monaco.track, monaco.circuit, {});
        globalThis.Worker = WebWorkerShim;
        check('worker bake: a worker that cannot start or dies falls back to the in-place bake', () => {
            const inPlace = bakeTrackWear(monaco.track);
            assert.ok(Buffer.from(blockedBake.wear.data).equals(Buffer.from(inPlace.data)), 'blocked: the in-place atlas');
            assert.ok(Buffer.from(diedBake.wear.data).equals(Buffer.from(inPlace.data)), 'died: the in-place atlas');
            assert.equal(diedBake.micro.length, 256 * 256 * 4);
        });

        const early = applySurfaceShaders({ asphalt: new THREE.MeshStandardMaterial() }, monaco.track, monaco.circuit, { tier: 'H', visualsV2: true, phase3: true });
        await loadSurfacePhase3();
        await Promise.resolve();
        early.dispose();
        await early.ready;
        check('worker bake: a controller disposed mid-bake drops the result', () => {
            assert.equal(early.uniforms.tWear.value, null);
            assert.equal(early.uniforms.tMicro.value, null);
        });
    } finally {
        delete globalThis.Worker;
    }
}

// ── Per frame: the wake-laying writer allocates nothing new of its own ──
{
    const self = fileURLToPath(import.meta.url);
    const plain = probeAllocations(self, 'plain');
    const wakes = probeAllocations(self, 'wakes', { atMost: plain + 64 });
    const leak = probeAllocations(self, 'leak');
    check(`skid writer per frame: plain ${plain.toFixed(1)} B/call, wakes +${(wakes - plain).toFixed(1)} (the control adds ${(leak - wakes).toFixed(0)})`, () => {
        assert.ok(leak - wakes >= 16, 'the probe sees one small object per call');
        // Points go through a scratch array and one dirty window a frame
        // through reused ranges: no object per laid quad any more.
        assert.ok(plain < 16, `the plain writer allocates ${plain.toFixed(1)} B/call`);
        // The wake clock is a three.js uniform: one boxed double (16 B) a frame, plus V8 slack.
        assert.ok(wakes - plain < 64, `wakes allocate ${(wakes - plain).toFixed(1)} B/call`);
    });
}

// ── Per frame: the phase-3 road (setLighting, update with atmosphere's
// cloud source, cloudShadowAt) allocates no object ──
{
    const self = fileURLToPath(import.meta.url);
    const road = probeAllocations(self, 'road', { atMost: 48 });
    const leak = probeAllocations(self, 'road-leak');
    check(`phase-3 road per frame: ${road.toFixed(1)} B/call (the control adds ${(leak - road).toFixed(0)})`, () => {
        assert.ok(leak - road >= 16, 'the probe sees one small object per call');
        // Three uniform doubles a frame (uTime, the cloud strength, a Color
        // channel at worst) may box in V8, 16 B each; an object is more.
        assert.ok(road < 48, `the road frame allocates ${road.toFixed(1)} B/call`);
    });
    // Without the flag (every player today): update + the two-tap cloud
    // mirror U-SHADOW's S0 reads every frame. Two boxed doubles at most:
    // uTime and the mirror's own return value.
    const legacy = probeAllocations(self, 'road-legacy', { atMost: 40 });
    check(`flag-off road per frame (update + two-tap cloudShadowAt): ${legacy.toFixed(1)} B/call`, () => {
        assert.ok(legacy < 40, `the flag-off road frame allocates ${legacy.toFixed(1)} B/call`);
    });
}

/**
 * One car's skid writer in the wet, as the frame loop drives it: 'plain'
 * without the wake ring, 'wakes' with it (H + flag), 'leak' the control.
 *
 * @param {string} mode
 * @returns {(i: number) => void}
 */
function probeFrame(mode) {
    if (mode === 'road-legacy') {
        return probeLegacyRoad();
    }
    if (mode.startsWith('road')) {
        return probeRoad(mode === 'road-leak');
    }
    const marks = new SkidMarks(new THREE.Scene(), mode === 'plain' ? {} : { visualsV2: true, quality: { shadows: 'high', postFx: true } });
    marks.setWet(true);
    const writer = marks.createWriter();
    const state = { x: 0, z: 0, heading: 0, vForward: 70, out: {} };
    const surface = { height: 0 };
    const kept = new Array(64).fill(null);
    return (i) => {
        state.z = (i % 5000) * 1.2;
        marks.update(1 / 60, null);
        writer.write(1 / 60, state, surface, null, null, state.out);
        if (mode === 'leak') {
            kept[i & 63] = { i };
        }
    };
}

/**
 * The phase-3 road controller's per-frame calls as Game drives them (rows
 * G2 and G6): the lighting snapshot, update under atmosphere's moving cloud
 * sheet, and the CPU cloud mirror the cockpit reads.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeRoad(leak) {
    const monza = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
    const circuit = circuitFor(monza.slug);
    const track = prepareTrack(monza, circuit);
    const cloudTexture = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).fill(128), 64, 64);
    const source = { offset: new THREE.Vector2(), strength: 0.4, tileMetres: 1000 };
    const materials = { asphalt: new THREE.MeshStandardMaterial(), kerb: new THREE.MeshStandardMaterial(), grass: new THREE.MeshStandardMaterial() };
    const controller = applySurfaceShaders(materials, track, circuit, { tier: 'H', visualsV2: true, phase3: true, cloudTexture, cloudStrength: 0.4, cloudShadow: source });
    const snapshot = { hemiSky: new THREE.Color(0.6, 0.7, 0.9), hemiGround: new THREE.Color(0.3, 0.25, 0.2), hemiIntensity: 0.4, sunColor: new THREE.Color(1, 0.95, 0.9), sunIntensity: 2.3, night: false };
    const camera = new THREE.PerspectiveCamera();
    const sunDir = new THREE.Vector3(0.3, 0.6, 0.2).normalize();
    const sink = new Float64Array(1);
    const kept = new Array(64).fill(null);
    return (i) => {
        source.offset.set((i % 1000) * 1e-4, 0.2);
        snapshot.sunIntensity = 2.2 + (i % 10) * 0.01;
        controller.setLighting(snapshot);
        controller.update(1 / 60, camera, sunDir);
        sink[0] += controller.cloudShadowAt((i % 500) * 3, 40);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

/**
 * The flag-off road as every player runs it today: update and the CPU cloud
 * mirror on the two-tap (900 m + 390 m) program.
 *
 * @returns {(i: number) => void}
 */
function probeLegacyRoad() {
    const monza = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
    const circuit = circuitFor(monza.slug);
    const track = prepareTrack(monza, circuit);
    const cloudTexture = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).fill(128), 64, 64);
    const controller = applySurfaceShaders({ asphalt: new THREE.MeshStandardMaterial() }, track, circuit, { tier: 'H', cloudTexture, cloudStrength: 0.4 });
    const camera = new THREE.PerspectiveCamera();
    const sunDir = new THREE.Vector3(0.3, 0.6, 0.2).normalize();
    const sink = new Float64Array(1);
    // Small-integer coordinates, as in probeRoad: a caller's double arguments
    // box at the call boundary whatever the callee does.
    return (i) => {
        controller.update(1 / 60, camera, sunDir);
        sink[0] += controller.cloudShadowAt((i % 500) * 3, 40);
    };
}

console.log(`${checks} surface wear checks passed.`);
