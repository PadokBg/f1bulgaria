/**
 * surfaceRule.js (living cockpit WEAR, car spec CL F7) against the sim:
 *   - drift: sim.js's inline surface thresholds (read from its source, not
 *     evaluated) equal surfaceRule's copies;
 *   - in-memory laps (createSimFromData + driveAutopilot, pushed off the
 *     road now and then; never make-fixture): surfaceAt at the car's centre
 *     equals sim.offSurface and sim.onKerb on 100% of ticks, on a gravel
 *     (Monza), an asphalt run-off (Silverstone) and a grass (Baku) circuit,
 *     and the probe's centre agrees too;
 *   - a scripted wide line on a straight: wheel-off rising edges while the
 *     centre stays on track, and the emitter's dust, stones and trail
 *     (CarEmitter.wheelSurface), the same at 30, 60 and 144 Hz;
 *   - a scripted excursion over Monza's longest kerbless gravel run-off:
 *     the outer wheels' rising edges flick stones, the same at 30/60/144 Hz;
 *   - applySimCentre: the probe's centre verdict becomes the sim's (the one
 *     emit()'s centre-off dust uses), so the two paths never both emit;
 *   - probeWheels + wheelSurface allocate nothing per frame (TurboFan).
 *
 *   node scripts/game/wheel-surface-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import { ParticleEffects, PRESET } from '../../resources/js/game/particles.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import {
    KERB_BAND,
    KERB_EXTENSION,
    POINT,
    POSE,
    PROJECTION_WINDOW,
    RUNOFF_WIDTH,
    SURFACE,
    SURFACE_NAMES,
    applySimCentre,
    createWheelProbe,
    probeWheels,
    projectPoint,
    surfaceAt,
} from '../../resources/js/game/surfaceRule.js';
import { projectOnTrack } from '../../resources/js/game/track.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { P26_BOUNDS, P26_LAMP_CENTROIDS } from './fixtures/p26-measured.mjs';

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
};

const loadTrack = (slug) => JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));

/**
 * The „Падок P26" car as a rig carries it: its descriptors from the shipped
 * contract (carContract.generated.js, the GLB's extras.padok) with the LOD0
 * lamp centroids and AABB carModel measures on padok-car.glb
 * (fixtures/p26-measured.mjs, held to the GLB by car-descriptors-selftest),
 * and its axles (|x| of the hubs) for the emitters' axle fallback.
 */
const P26 = padokDescriptors(PADOK_CAR_CONTRACT, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS });
const P26_AXLES = {
    front: { x: P26.wheels.fl.hub[0], y: P26.wheels.fl.hub[1], z: P26.wheels.fl.hub[2], radius: P26.wheels.fl.radius },
    rear: { x: P26.wheels.rl.hub[0], y: P26.wheels.rl.hub[1], z: P26.wheels.rl.hub[2], radius: P26.wheels.rl.radius },
};

const monza = createSimFromData(loadTrack('monza'));

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 4000 });
    process.exit(0);
}

// ── 1. Drift: sim.js's literals ───────────────────────────────────────────
check('sim.js surface thresholds equal surfaceRule\'s copies (source, not evaluated)', () => {
    const source = readFileSync(new URL('../../resources/js/game/sim.js', import.meta.url), 'utf8');
    const number = (pattern, what) => {
        const match = pattern.exec(source);
        assert.ok(match, `sim.js no longer has ${what}; update surfaceRule.js and this test`);
        return Number(match[1]);
    };
    assert.equal(number(/kerbHere && absLateral < half \+ ([\d.]+)\)/, 'the kerb extension'), KERB_EXTENSION);
    assert.equal(number(/onKerb = onTrack && kerbHere && absLateral > half - ([\d.]+);/, 'the kerb band'), KERB_BAND);
    assert.equal(number(/absLateral < half \+ ([\d.]+)\s*\)\s*\{\s*offRoad = this\.runoffPhysics;/, 'the run-off width'), RUNOFF_WIDTH);
    assert.match(source, /const strictlyOn = absLateral < half;/, 'strictly on: inside the half width');
    assert.match(source, /const lateralSide = projection\.lateral > 0 \? 1 : -1;/, 'the lateral side sign');
    assert.match(source, /const kerbHere = this\.kerbSide\[projection\.index\] === lateralSide;/, 'the kerb side test');
    assert.match(source, /const zoneBit = lateralSide > 0 \? 1 : 2;/, 'the run-off zone bits');
    assert.match(source, /circuit\.runoff === 'gravel'\s*\?\s*\{[^}]*\}\s*:\s*circuit\.runoff === 'asphalt'\s*\?\s*\{[^}]*\}\s*:\s*null/, 'run-off physics only for gravel and asphalt');
    assert.match(source, /this\.offSurface = this\.circuit\.runoff;/, 'a zone reports the circuit\'s run-off kind');
    assert.match(source, /this\.offSurface = 'grass';/, 'outside a zone it is grass');
});

check('projectPoint equals track.js projectOnTrack to the bit (hinted and global)', () => {
    const source = readFileSync(new URL('../../resources/js/game/track.js', import.meta.url), 'utf8');
    assert.equal(Number(/const window = (\d+);/.exec(source)?.[1]), PROJECTION_WINDOW, 'the search window');
    for (const slug of ['monza', 'monaco', 'spa']) {
        const track = createSimFromData(loadTrack(slug)).track;
        const out = {};
        const point = new Float64Array(4);
        let seed = 12345;
        const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
        for (let n = 0; n < 4000; n++) {
            const i = Math.floor(random() * track.count);
            const x = track.xs[i] + (random() - 0.5) * 30;
            const z = track.zs[i] + (random() - 0.5) * 30;
            const hint = n % 7 === 0 ? null : (i + Math.floor((random() - 0.5) * 12) + track.count) % track.count;
            projectOnTrack(track, x, z, hint, out);
            point[POINT.X] = x;
            point[POINT.Z] = z;
            const index = projectPoint(track, point, hint);
            assert.equal(index, out.index, `${slug}: the index`);
            assert.ok(Object.is(point[POINT.LATERAL], out.lateral), `${slug}: the lateral offset`);
            assert.ok(Object.is(point[POINT.ALONG], out.along), `${slug}: along`);
        }
    }
});

// ── 2. In-memory laps: the rule tick by tick ──────────────────────────────
/**
 * The bots-only kerb option (autopilot.js opts.apex, LB-A1; 2.5 m as LINE's
 * fix-2 accepted it for the race bots). The W3 racing line keeps 1.35 m off
 * a corner's inside edge, so the bare autopilot no longer touches the kerbs
 * on Monza or Baku; with the option the laps ride them again.
 */
const KERB_RIDER = Object.freeze({ apex: 2.5 });
/**
 * The shove's extra steer. Riding the kerbs, the car is shoved from a
 * tighter line: at 0.6 it never reaches Monza's gravel, at 0.8 it does (and
 * Silverstone's asphalt run-off and Baku's grass as before).
 */
const SHOVE_STEER = 0.8;

/**
 * Drives the autopilot (with KERB_RIDER) for `ticks`, shoving the car off
 * line for 0.6 s every 7 s (alternating sides), and compares every tick.
 */
function lapAgreement(slug, ticks) {
    const sim = createSimFromData(loadTrack(slug));
    resetAutopilotDriver(sim);
    const track = sim.track;
    const input = { steer: 0, throttle: 0, brake: 0 };
    const projection = { index: 0, lateral: 0, along: 0, distance: 0, height: 0, gradient: 0 };
    const probe = createWheelProbe();
    const seen = new Map();
    let compared = 0;
    let agree = 0;
    let probeCompared = 0;
    let probeAgree = 0;
    // Shoves start where there is run-off (corners), else every 7 s, 3 s apart at least.
    const shoveGap = Math.round(3 / FIXED_DT);
    const shoveFor = Math.round(0.6 / FIXED_DT);
    let shoveAt = -Infinity;
    let shoves = 0;
    for (let tick = 0; tick < ticks; tick++) {
        driveAutopilot(sim, input, KERB_RIDER);
        const at = sim.trackIndexHint ?? 0;
        if (!sim.recovering && tick - shoveAt > shoveGap && (sim.runoffSide[at] !== 0 || tick - shoveAt > 7 / FIXED_DT)) {
            shoveAt = tick;
            shoves++;
        }
        if (tick - shoveAt < shoveFor) {
            input.steer = Math.max(-1, Math.min(1, input.steer + (shoves % 2 === 0 ? SHOVE_STEER : -SHOVE_STEER)));
        }
        const wasRecovering = sim.recovering;
        const x = sim.state.x;
        const z = sim.state.z;
        const heading = sim.state.heading;
        const hint = sim.trackIndexHint;
        sim.tick(input);
        // A recovering tick never classifies; the tick that starts a recovery
        // classifies, then #placeCarAt clears offSurface for the teleport.
        if (wasRecovering || sim.recovering) {
            continue;
        }
        projectOnTrack(track, x, z, hint, projection);
        const code = surfaceAt(track, sim.kerbSide, sim.runoffSide, sim.circuit.runoff, projection.index, projection.lateral);
        compared++;
        if (SURFACE_NAMES[code] === sim.offSurface && (code === SURFACE.KERB) === sim.onKerb) {
            agree++;
        } else if (compared - agree < 5) {
            console.error(`  ${slug} tick ${tick}: rule ${code}, sim ${sim.offSurface}/${sim.onKerb}`);
        }
        seen.set(code, (seen.get(code) ?? 0) + 1);

        // The probe at the pre-step pose, with the sim's (post-tick) hint.
        probe.pose[POSE.X] = x;
        probe.pose[POSE.Z] = z;
        probe.pose[POSE.HEADING] = heading;
        probeWheels(probe, { track, kerbSide: sim.kerbSide, runoffSide: sim.runoffSide, circuit: sim.circuit, trackIndexHint: sim.trackIndexHint }, P26.wheels);
        probeCompared++;
        if (probe.counts[1] === code) {
            probeAgree++;
        }
    }
    return { compared, agree, seen, probeCompared, probeAgree, runoff: sim.circuit.runoff };
}

for (const [slug, expected] of [
    ['monza', SURFACE.GRAVEL],
    ['silverstone', SURFACE.ASPHALT],
    ['baku', SURFACE.GRASS],
]) {
    check(`${slug}: surfaceAt at the car's centre equals sim.offSurface / onKerb on 100% of ticks`, () => {
        const result = lapAgreement(slug, Math.round(150 / FIXED_DT));
        const kinds = [...result.seen.entries()].map(([code, count]) => `${SURFACE_NAMES[code] ?? (code === SURFACE.KERB ? 'kerb' : 'track')} ${count}`).join(', ');
        console.log(`  ${slug} (${result.runoff}): ${result.agree}/${result.compared} ticks agree; ${kinds}; probe centre ${result.probeAgree}/${result.probeCompared}`);
        assert.equal(result.agree, result.compared, 'every tick agrees');
        assert.ok(result.compared > 10000, 'a long in-memory run');
        assert.ok((result.seen.get(SURFACE.KERB) ?? 0) > 0, 'the laps ride kerbs');
        assert.ok((result.seen.get(expected) ?? 0) > 0, `the shoves reach the ${SURFACE_NAMES[expected]}`);
        assert.ok(result.probeAgree / result.probeCompared > 0.999, 'the probe\'s centre (its own hint) agrees too');
    });
}

// ── 3. A scripted wide line ───────────────────────────────────────────────

/** A straight without kerbs, 240 m long, with a gravel zone on one side if there is one. */
function findStraight(sim) {
    const track = sim.track;
    const span = Math.round(240 / track.spacing);
    let best = null;
    for (let start = 0; start < track.count; start += 5) {
        let ok = true;
        let gravel = 0;
        for (let k = 0; k < span && ok; k++) {
            const i = (start + k) % track.count;
            ok = Math.abs(track.curvature[i]) < 1 / 800 && sim.kerbSide[i] === 0;
            gravel += sim.runoffSide[i] !== 0 ? 1 : 0;
        }
        if (ok && (best === null || gravel > best.gravel)) {
            best = { start, span, gravel };
        }
    }
    assert.ok(best, 'Monza has a straight without kerbs');
    return best;
}

/**
 * Drives the scripted pose along the straight: the centre swings from the
 * middle to 0.3 m inside the edge and back, twice, at `speed` m/s.
 */
function scriptedWideLine(hz, emitterRun = null, side = 1) {
    const { start, span } = findStraight(monza);
    const track = monza.track;
    const probe = createWheelProbe();
    const simView = { track, kerbSide: monza.kerbSide, runoffSide: monza.runoffSide, circuit: monza.circuit, trackIndexHint: start };
    const dt = 1 / hz;
    const speed = 30;
    const length = span * track.spacing;
    const frames = Math.floor(length / speed / dt);
    const prev = new Int8Array(4).fill(SURFACE.TRACK);
    const edges = new Int32Array(4);
    let centreOffWhileWheelOff = 0;
    let wheelOffFrames = 0;
    for (let frame = 0; frame < frames; frame++) {
        const s = frame * speed * dt;
        const k = Math.min(span - 2, Math.floor(s / track.spacing));
        const i = (start + k) % track.count;
        const along = s - k * track.spacing;
        const half = track.halfWidths[i];
        const swing = 0.5 - 0.5 * Math.cos((4 * Math.PI * s) / length);
        const lateral = side * swing * (half - 0.3);
        const tx = track.tx[i];
        const tz = track.tz[i];
        probe.pose[POSE.X] = track.xs[i] + tx * along + track.nx[i] * lateral;
        probe.pose[POSE.Z] = track.zs[i] + tz * along + track.nz[i] * lateral;
        probe.pose[POSE.HEADING] = Math.atan2(tx, tz);
        probe.pose[POSE.SPEED] = speed;
        probe.pose[POSE.HEIGHT] = track.ys[i];
        probe.pose[POSE.DT] = dt;
        simView.trackIndexHint = i;
        const off = probeWheels(probe, simView, P26.wheels);
        if (off > 0) {
            wheelOffFrames++;
            if (probe.counts[1] > SURFACE.KERB) centreOffWhileWheelOff++;
        }
        for (let w = 0; w < 4; w++) {
            const code = probe.surface[w];
            if (code >= SURFACE.GRAVEL && prev[w] <= SURFACE.KERB) edges[w]++;
            prev[w] = code;
        }
        emitterRun?.(probe, frame);
    }
    return { edges, wheelOffFrames, centreOffWhileWheelOff, frames };
}

check('a scripted wide line: wheel-off rising edges while the centre stays on track', () => {
    for (const side of [1, -1]) {
        const run = scriptedWideLine(60, null, side);
        console.log(`  side ${side}: edges fl ${run.edges[0]} fr ${run.edges[1]} rl ${run.edges[2]} rr ${run.edges[3]}; ${run.wheelOffFrames}/${run.frames} frames with a wheel off`);
        assert.equal(run.centreOffWhileWheelOff, 0, 'the centre never leaves the track');
        assert.ok(run.wheelOffFrames > 0, 'wheels go off');
        // Two swings: each outer wheel (front and rear on that side) leaves twice.
        const outer = [0, 1, 2, 3].filter((w) => run.edges[w] > 0);
        assert.equal(outer.length, 2, 'only the two wheels on the outer side leave');
        const hubX = (w) => P26.wheels[['fl', 'fr', 'rl', 'rr'][w]].hub[0];
        assert.equal(Math.sign(hubX(outer[0])), Math.sign(hubX(outer[1])), 'both on one side of the car');
        assert.ok(outer.includes(0) || outer.includes(1), 'a front and a rear');
        for (const w of outer) {
            assert.equal(run.edges[w], 2, `wheel ${w} leaves once per swing`);
        }
    }
});

/** Runs the emitter along the wide line and counts what it spawned. */
function emitterCounts(hz) {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: true });
    const rig = { axles: P26_AXLES, descriptors: P26 };
    const emitter = effects.createEmitter(rig);
    const counts = { dust: 0, stone: 0, clump: 0, other: 0 };
    const spawnFrom = effects.smoke.spawnFrom.bind(effects.smoke);
    effects.smoke.spawnFrom = (s, preset) => {
        if (preset === PRESET.wheelDust) counts.dust++;
        else if (preset === PRESET.stone) counts.stone++;
        else if (preset === PRESET.clump) counts.clump++;
        else counts.other++;
        spawnFrom(s, preset);
    };
    // No camera: LOD 1. Dirt as carWear would have it: dirty after a wheel was off.
    const dirt = new Float64Array(4);
    const run = scriptedWideLine(hz, (probe) => {
        for (let w = 0; w < 4; w++) {
            dirt[w] = probe.surface[w] >= SURFACE.GRAVEL ? 1 : Math.max(0, dirt[w] - probe.pose[POSE.DT] * 0.3);
        }
        emitter.wheelSurface(probe, dirt, 0);
        effects.tick(probe.pose[POSE.DT]);
    });
    return { counts, run, effects };
}

check('wheelSurface: edge puffs, stones or clumps, the stream and the trail; 30/60/144 Hz agree', () => {
    const results = [30, 60, 144].map((hz) => ({ hz, ...emitterCounts(hz) }));
    for (const { hz, counts } of results) {
        console.log(`  ${hz} Hz: dust ${counts.dust}, stones ${counts.stone}, clumps ${counts.clump}`);
        assert.equal(counts.other, 0, 'only wheel dust and debris');
        assert.ok(counts.dust > 20, 'dust puffs');
        assert.ok(counts.stone + counts.clump > 0, 'debris on the rising edges');
    }
    const base = results[1].counts;
    for (const { hz, counts } of results) {
        assert.ok(Math.abs(counts.dust - base.dust) <= Math.max(3, base.dust * 0.1), `${hz} Hz dust within 10% of 60 Hz`);
        assert.equal(counts.stone + counts.clump, base.stone + base.clump, `${hz} Hz: the same edges`);
    }
});

check('wheelSurface: nothing while the centre is off, nothing with the flag off', () => {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: false });
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const probe = createWheelProbe();
    probe.pose[POSE.DT] = 1 / 60;
    probe.pose[POSE.SPEED] = 40;
    probe.surface.set([SURFACE.GRAVEL, SURFACE.GRAVEL, SURFACE.GRAVEL, SURFACE.GRAVEL]);
    probe.counts[1] = SURFACE.TRACK;
    emitter.wheelSurface(probe, null, 0);
    effects.tick(1 / 60);
    assert.equal(effects.smoke.alive, 0, 'visualsV2 off: no-op');
    effects.setVisualsV2(true);
    probe.counts[1] = SURFACE.GRAVEL;
    for (let i = 0; i < 30; i++) emitter.wheelSurface(probe, null, 0);
    effects.tick(1 / 60);
    assert.equal(effects.smoke.alive, 0, 'the centre-off path owns the dust');
    probe.counts[1] = SURFACE.TRACK;
    emitter.wheelSurface(probe, null, 0);
    effects.tick(1 / 60);
    const afterRejoin = effects.smoke.alive;
    assert.ok(afterRejoin < 10, `a wheel that stayed off is no new edge (${afterRejoin} particles: stream only)`);
});

check('wheelSurface: a rising edge onto gravel flicks stones; onto asphalt run-off only faint grit', () => {
    for (const [code, expectStones] of [[SURFACE.GRAVEL, true], [SURFACE.ASPHALT, false]]) {
        const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: true });
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
        const presets = [];
        const alphas = [];
        const spawnFrom = effects.smoke.spawnFrom.bind(effects.smoke);
        effects.smoke.spawnFrom = (s, preset) => {
            presets.push(preset);
            alphas.push(s[7]);
            spawnFrom(s, preset);
        };
        const probe = createWheelProbe();
        probe.pose[POSE.DT] = 1 / 60;
        probe.pose[POSE.SPEED] = 40;
        probe.counts[1] = SURFACE.TRACK;
        emitter.wheelSurface(probe, null, 0); // all on track: the edge detector learns it
        probe.surface[1] = code;
        emitter.wheelSurface(probe, null, 0);
        const stones = presets.filter((preset) => preset === PRESET.stone).length;
        if (expectStones) {
            assert.equal(stones, 8, 'eight stones at density 1');
            assert.ok(presets.filter((preset) => preset === PRESET.wheelDust).length >= 10, 'ten dust puffs and the stream');
        } else {
            assert.equal(stones, 0, 'no stones off asphalt');
            assert.ok(alphas.every((alpha) => Math.abs(alpha - 0.1) < 1e-9), 'grit at alpha 0.1');
        }
    }
});

/**
 * The longest stretch with a gravel run-off zone on one side, no kerb and
 * gentle curvature: its first index, length (points) and the lateral sign
 * of that side (+1 zone bit 1, −1 zone bit 2).
 */
function findGravelRun(sim) {
    const track = sim.track;
    let best = null;
    for (const [bit, sign] of [[1, 1], [2, -1]]) {
        let start = -1;
        for (let i = 0; i <= track.count; i++) {
            const k = i % track.count;
            const ok = i < track.count && (sim.runoffSide[k] & bit) !== 0 && sim.kerbSide[k] === 0 && Math.abs(track.curvature[k]) < 1 / 300;
            if (ok && start < 0) start = i;
            if (!ok && start >= 0) {
                if (best === null || i - start > best.length) best = { start, length: i - start, sign };
                start = -1;
            }
        }
    }
    assert.ok(best && best.length >= 8, 'Monza has a kerbless gravel run-off of 32 m or more');
    return best;
}

/**
 * The car eases out over the gravel run and back (one swing, peaking in its
 * middle, the centre 0.3 m inside the edge), at 30 m/s; `emitterRun` sees
 * each probed frame.
 */
function gravelExcursion(hz, emitterRun) {
    const { start, length, sign } = findGravelRun(monza);
    const track = monza.track;
    const probe = createWheelProbe();
    const simView = { track, kerbSide: monza.kerbSide, runoffSide: monza.runoffSide, circuit: monza.circuit, trackIndexHint: start };
    const lead = 20;
    const from = start - lead;
    const span = length + 2 * lead;
    const speed = 30;
    const dt = 1 / hz;
    const frames = Math.floor((span * track.spacing) / speed / dt);
    let centreOff = 0;
    let gravelFrames = 0;
    for (let frame = 0; frame < frames; frame++) {
        const s = frame * speed * dt;
        const k = Math.floor(s / track.spacing);
        const i = (((from + k) % track.count) + track.count) % track.count;
        const along = s - k * track.spacing;
        const inRun = (k - lead + along / track.spacing) / length;
        const swing = inRun > 0 && inRun < 1 ? Math.sin(Math.PI * inRun) ** 2 : 0;
        const lateral = sign * swing * (track.halfWidths[i] - 0.3);
        probe.pose[POSE.X] = track.xs[i] + track.tx[i] * along + track.nx[i] * lateral;
        probe.pose[POSE.Z] = track.zs[i] + track.tz[i] * along + track.nz[i] * lateral;
        probe.pose[POSE.HEADING] = Math.atan2(track.tx[i], track.tz[i]);
        probe.pose[POSE.SPEED] = speed;
        probe.pose[POSE.HEIGHT] = track.ys[i];
        probe.pose[POSE.DT] = dt;
        simView.trackIndexHint = i;
        probeWheels(probe, simView, P26.wheels);
        if (probe.counts[1] > SURFACE.KERB) centreOff++;
        if (probe.surface[0] === SURFACE.GRAVEL || probe.surface[1] === SURFACE.GRAVEL) gravelFrames++;
        emitterRun(probe);
    }
    return { centreOff, gravelFrames, length, start };
}

check('a gravel excursion (Monza\'s longest kerbless gravel run-off): the outer wheels\' rising edges flick stones; 30/60/144 Hz agree', () => {
    const results = [30, 60, 144].map((hz) => {
        const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: true });
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
        const counts = { dust: 0, stone: 0, clump: 0 };
        const spawnFrom = effects.smoke.spawnFrom.bind(effects.smoke);
        effects.smoke.spawnFrom = (s, preset) => {
            if (preset === PRESET.wheelDust) counts.dust++;
            else if (preset === PRESET.stone) counts.stone++;
            else if (preset === PRESET.clump) counts.clump++;
            spawnFrom(s, preset);
        };
        const run = gravelExcursion(hz, (probe) => {
            emitter.wheelSurface(probe, null, 0);
            effects.tick(probe.pose[POSE.DT]);
        });
        return { hz, counts, run };
    });
    for (const { hz, counts, run } of results) {
        console.log(`  ${hz} Hz: run of ${run.length} points from ${run.start}; ${run.gravelFrames} frames with a front on gravel; dust ${counts.dust}, stones ${counts.stone}, clumps ${counts.clump}`);
        assert.equal(run.centreOff, 0, 'the centre stays on track');
        assert.ok(run.gravelFrames > 0, 'a front wheel reaches the gravel');
        assert.ok(counts.stone >= 16, `stones on the rising edges (front and rear: ${counts.stone})`);
        assert.equal(counts.stone % 8, 0, 'eight per edge at density 1');
    }
    assert.ok(results.every(({ counts }) => counts.stone === results[1].counts.stone), 'the same edges at every rate');
});

check('applySimCentre: the probe\'s centre verdict becomes the sim\'s; a shim without offSurface keeps the probe\'s', () => {
    const probe = createWheelProbe();
    for (const [offSurface, onKerb, code] of [
        [null, false, SURFACE.TRACK],
        [null, true, SURFACE.KERB],
        ['gravel', false, SURFACE.GRAVEL],
        ['asphalt', false, SURFACE.ASPHALT],
        ['grass', false, SURFACE.GRASS],
    ]) {
        probe.counts[1] = code === SURFACE.TRACK ? SURFACE.GRAVEL : SURFACE.TRACK;
        applySimCentre(probe, { offSurface, onKerb });
        assert.equal(probe.counts[1], code, `${offSurface} / ${onKerb}`);
        assert.equal(SURFACE_NAMES[code], offSurface, 'the inverse of SURFACE_NAMES');
    }
    probe.counts[1] = SURFACE.KERB;
    applySimCentre(probe, {});
    assert.equal(probe.counts[1], SURFACE.KERB, 'a shim keeps the probe\'s verdict');

    // The rendered pose still on track while the tick has left it: the wheel path stays quiet.
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: true });
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    probe.pose[POSE.DT] = 1 / 60;
    probe.pose[POSE.SPEED] = 40;
    probe.surface.fill(SURFACE.TRACK);
    probe.counts[1] = SURFACE.TRACK;
    emitter.wheelSurface(probe, null, 0);
    probe.surface[0] = SURFACE.GRAVEL;
    applySimCentre(probe, { offSurface: 'gravel', onKerb: false });
    emitter.wheelSurface(probe, null, 0);
    effects.tick(1 / 60);
    assert.equal(effects.smoke.alive, 0, 'the sim says the centre is off: emit() owns the dust');
});

// ── 4. Allocation ─────────────────────────────────────────────────────────
function probeFrame(leak) {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, circuit: monza.circuit, visualsV2: true });
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const { start, span } = findStraight(monza);
    const track = monza.track;
    const probe = createWheelProbe();
    const simView = { track, kerbSide: monza.kerbSide, runoffSide: monza.runoffSide, circuit: monza.circuit, trackIndexHint: start };
    const dirt = new Float64Array(4).fill(0.5);
    const kept = new Array(64).fill(null);
    const dt = 1 / 60;
    // Headings up front: the probe measures the module, not Math.atan2's heap numbers.
    const headings = new Float64Array(track.count);
    for (let i = 0; i < track.count; i++) headings[i] = Math.atan2(track.tx[i], track.tz[i]);
    return (n) => {
        const k = n % (span - 2);
        const i = (start + k) % track.count;
        const lateral = (n % 240 < 120 ? 1 : 0.2) * (track.halfWidths[i] - 0.3);
        probe.pose[POSE.X] = track.xs[i] + track.nx[i] * lateral;
        probe.pose[POSE.Z] = track.zs[i] + track.nz[i] * lateral;
        probe.pose[POSE.HEADING] = headings[i];
        probe.pose[POSE.SPEED] = 40;
        probe.pose[POSE.HEIGHT] = track.ys[i];
        probe.pose[POSE.DT] = dt;
        simView.trackIndexHint = i;
        probeWheels(probe, simView, P26.wheels);
        emitter.wheelSurface(probe, dirt, 0);
        if (n % 4 === 0) effects.tick(dt);
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('probeWheels + wheelSurface allocate nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `probeWheels + wheelSurface allocate ${clean.toFixed(1)} B/frame`);
    });
}

console.log(`СЕЛФТЕСТ ОК: wheel surface, ${checks} checks.`);
