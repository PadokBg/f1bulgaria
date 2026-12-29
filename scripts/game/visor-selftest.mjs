/**
 * The helmet visor (visor.js, visorOverlay.js; visor spec §14, plan v2
 * VISOR):
 * - contract V1: no sim/physics/race import, no writes to state, sim, race
 *   or the input (static scan, including cockpitTearOff.js); the private
 *   random stream equals random.js's mulberry32;
 * - F1 dirt rates, the clean-lap budget, replay/recovery/finish freeze, and
 *   30/60/144 Hz agreement; wheels over the edge by the surface under each;
 * - F3 the calm-stretch map and the automatic gates on a synthetic track
 *   (900 m straight, hairpin, 200 m straight, S-bend) with the real
 *   speedPlanFor; aborts before and after the pull;
 * - F5 PEEL_START/TUG once per pull, beads gone by the end of the peel;
 * - F6 manual requests: expiry, DENIED once, the grid rule (plan X10), lights
 *   out dropping a waiting request, none with the effects off;
 * - F7 beads: standing, shedding at speed, flow, stick at 20 m/s, tunnel,
 *   caps, no NaN; rasterizeWater's encoding (16:9 and 21:9);
 * - F8 tint, F10 fog, setEnabled;
 * - gamepad Y (consumeTearOff, pollTearOffButton on the grid);
 * - the overlay: caps, fill budgets, every kind of mark on a dirty film,
 *   hidden on a fresh film, beads that stay drawn while they live and are
 *   soft blots that never lighten what is behind them (step 7 W7), dispose;
 *   and on the GPU (SwiftShader) that it compiles and only darkens, by dirt
 *   and by beads, also through the game's tone mapping on a night sky;
 * - update() allocates nothing on TurboFan and stays inside the CPU budget.
 *
 *   node scripts/game/visor-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { speedPlanFor } from '../../resources/js/game/autopilot.js';
import { consumeTearOff, pollTearOffButton, readGamepad } from '../../resources/js/game/gamepad.js';
import { hashString, mulberry32 } from '../../resources/js/game/random.js';
import { SURFACE } from '../../resources/js/game/surfaceRule.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import {
    AUTO_TEAR_OFF,
    BEADS,
    DIRT_RATES,
    DROP_STRIDE,
    FOG,
    MAX_DROPS,
    PEEL,
    VISOR_STEP,
    WHEEL_SURFACE,
    beadCap,
    beadSpriteArea,
    buildCalmAhead,
    createVisor,
    critSpeed,
    rasterizeWater,
    stagnationX,
} from '../../resources/js/game/visor.js';
import { VISOR_OVERLAY, createVisorOverlay } from '../../resources/js/game/visorOverlay.js';
import { TEAR_OFF, TEAR_OFF_STACK } from '../../resources/js/game/visorTimeline.js';
import { DIRT_REVEAL_FLOOR, VISOR_EVENTS } from '../../resources/js/game/cockpitShared.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 10000 });
    process.exit(0);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAME = join(ROOT, 'resources', 'js', 'game');

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const RATES = [30, 60, 144];
const near = (actual, expected, eps, message) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} vs ${expected} (±${eps})`);

/** One reused input with every field Game fills (visor spec §1). */
function makeInput(over = {}) {
    return {
        speed: 0,
        offSurface: null,
        sandTerrain: false,
        onKerb: false,
        throttle: 0,
        brake: 0,
        gLat: 0,
        wheelAngle: 0,
        trackIndex: null,
        draft: 0,
        spray: 0,
        wheelsOff: 0,
        wheelSurface: null,
        rain: 0,
        tunnel: false,
        night: false,
        onboard: true,
        replay: false,
        launch: false,
        launchBiteEta: Infinity,
        recovering: false,
        finished: false,
        aspect: 16 / 9,
        fovV: 46.7,
        renderScale: 1,
        gradePath: true,
        ...over,
    };
}

/**
 * Runs `seconds` at `hz`; `each(frame, timeAtEnd)` may change the input.
 *
 * @returns {number} Frames run
 */
function run(visor, input, seconds, hz, each = null) {
    const dt = 1 / hz;
    const frames = Math.round(seconds * hz);
    for (let i = 0; i < frames; i++) {
        each?.(i, i * dt, input);
        visor.update(input, dt);
    }
    return frames;
}

// ─── The synthetic track ────────────────────────────────────────────────────
/**
 * 900 m straight → 25 m hairpin → 200 m straight → S-bend (2 × 45°, 60 m)
 * → return straight → 42 m U-turn back onto the first straight. Resampled
 * at ~4 m. Returns the track and the first index of each straight.
 */
function syntheticTrack() {
    const pts = [];
    let x = 0;
    let z = 0;
    let heading = 0;
    const step = 0.25;
    const straight = (length) => {
        for (let d = 0; d < length; d += step) {
            x += Math.cos(heading) * step;
            z += Math.sin(heading) * step;
            pts.push([x, z]);
        }
    };
    const arc = (radius, angle) => {
        const n = Math.ceil((Math.abs(angle) * radius) / step);
        const turn = angle / n;
        const ds = Math.abs(turn) * radius;
        for (let i = 0; i < n; i++) {
            heading += turn / 2;
            x += Math.cos(heading) * ds;
            z += Math.sin(heading) * ds;
            heading += turn / 2;
            pts.push([x, z]);
        }
    };
    const marks = { long: 0 };
    straight(900);
    arc(25, Math.PI);
    marks.short = pts.length;
    straight(200);
    marks.shortEnd = pts.length;
    arc(60, -Math.PI / 4);
    arc(60, Math.PI / 4);
    straight(x);
    arc(z / 2, Math.PI);
    const along = [0];
    for (let i = 1; i < pts.length; i++) {
        along.push(along[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    const total = along[along.length - 1];
    const count = Math.round(total / 4);
    const spacing = total / count;
    const points = [];
    let k = 0;
    for (let i = 0; i < count; i++) {
        const s = i * spacing;
        while (k < along.length - 2 && along[k + 1] < s) k++;
        const t = (s - along[k]) / Math.max(1e-9, along[k + 1] - along[k]);
        points.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, 0, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]);
    }
    const track = prepareTrack({ slug: 'visor-synthetic', name: 'Synthetic', points, spacing, width: 12, length: total });

    return { track, shortStart: Math.round(along[marks.short] / spacing), shortEnd: Math.round(along[marks.shortEnd] / spacing) };
}

const SYNTH = syntheticTrack();
const PLAN = speedPlanFor(SYNTH.track, 1);

/**
 * Cruise from `startIndex` at constant `speed` with every driving gate open.
 *
 * @returns {{trigger: number, enter: number, triggerIndex: number, events: number[]}}
 */
function cruise(visor, { startIndex = 0, speed = 60, hz = 60, seconds = 3, over = {}, before = null, each = null } = {}) {
    const input = makeInput({ speed, throttle: 1, trackIndex: startIndex, ...over });
    const spacing = SYNTH.track.spacing;
    const count = SYNTH.track.count;
    const calm = visor.calmAhead;
    const dt = 1 / hz;
    let distance = 0;
    let trigger = -1;
    let enter = -1;
    let triggerIndex = -1;
    const events = [];
    before?.(visor, input);
    const frames = Math.round(seconds * hz);
    // Times on the visor's own 1/120 s clock (output.time): a frame's input
    // takes effect from the end of the previous frame's last substep.
    for (let i = 0; i < frames; i++) {
        const start = visor.output.time;
        if (over.trackIndex !== null) {
            input.trackIndex = (startIndex + Math.floor(distance / spacing)) % count;
            if (enter < 0 && calm[input.trackIndex] >= speed * AUTO_TEAR_OFF.roomTime + AUTO_TEAR_OFF.roomMargin) {
                enter = start;
            }
        }
        each?.(i, i * dt, input);
        visor.update(input, dt);
        distance += speed * dt;
        if (visor.output.events !== 0) events.push(visor.output.events);
        if (trigger < 0 && visor.output.gesture.active) {
            trigger = visor.output.time - visor.output.gesture.t;
            triggerIndex = input.trackIndex;
        }
    }

    return { trigger, enter, triggerIndex, events };
}

// ─── V1: purity ─────────────────────────────────────────────────────────────

check('V1: visor.js, visorOverlay.js and cockpitTearOff.js import no sim, physics, race or autopilot and write no sim state', () => {
    const files = ['visor.js', 'visorOverlay.js', 'cockpitTearOff.js'];
    for (const file of files) {
        const path = join(GAME, file);
        if (!existsSync(path)) {
            assert.notEqual(file, 'visor.js', 'visor.js exists');
            continue;
        }
        // Comments may quote anything; only code counts.
        const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        for (const module of ['sim.js', 'physics.js', 'race.js']) {
            assert.ok(!new RegExp(`from\\s+['"]\\./${module.replace('.', '\\.')}['"]`).test(code), `${file} imports ${module}`);
            assert.ok(!new RegExp(`import\\(\\s*['"]\\./${module.replace('.', '\\.')}['"]`).test(code), `${file} imports ${module} dynamically`);
        }
        if (file === 'visor.js') {
            assert.ok(!/from\s+['"]\.\/autopilot\.js['"]/.test(code), 'visor.js never imports autopilot (Game passes the plan)');
        }
        const write = /(?:\.state\.|\bsim\.|\brace\.|\binput\.)[\w$.[\]]*\s*(?:[-+*/%&|^]?=(?!=)|\+\+|--)/;
        const match = code.match(write);
        assert.equal(match, null, `${file} assigns ${match?.[0]}`);
    }
});

check('V1: the private random stream is mulberry32(hashString("visor:" + slug)), drawn from its own state', () => {
    const visor = createVisor({ track: { slug: 'monza', count: 0, spacing: 4, raceCurv: [] } });
    const reference = mulberry32(hashString('visor:monza'));
    near(visor.output.filmOffset[0], Math.fround(reference()), 0, 'first film offset x');
    near(visor.output.filmOffset[1], Math.fround(reference()), 0, 'first film offset y');
    const seeded = createVisor({ seed: 12345 });
    const second = mulberry32(12345);
    near(seeded.output.filmOffset[0], Math.fround(second()), 0, 'seeded offset');
});

check('V1: a frame never writes the input object', () => {
    const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 1 });
    const input = Object.freeze(makeInput({ speed: 60, throttle: 1, trackIndex: 20, rain: 1, onKerb: true }));
    visor.forceDirt(0.7);
    for (let i = 0; i < 240; i++) visor.update(input, 1 / 60);
});

// ─── F1: dirt ───────────────────────────────────────────────────────────────

check('F1: the drawing paths\' reveal floor (cockpitShared.js, step 7 W2.1) is a fresh race-grid film', () => {
    assert.equal(DIRT_RATES.fresh, 0.05);
    assert.equal(DIRT_RATES.freshGrid, 0.05);
    assert.equal(DIRT_REVEAL_FLOOR, DIRT_RATES.fresh + DIRT_RATES.freshGrid);
    const visor = createVisor({ seed: 7 });
    visor.reset(true);
    assert.equal(visor.output.dust, DIRT_REVEAL_FLOOR, 'a race grid\'s film sits exactly at the floor');
});

check('F1: 2 s of gravel at 30 m/s gives dust ≥ 0.5', () => {
    const visor = createVisor({ seed: 2 });
    visor.forceDirt(0);
    run(visor, makeInput({ speed: 30, offSurface: 'gravel' }), 2, 60);
    assert.ok(visor.output.dust >= 0.5, `dust ${visor.output.dust}`);
});

check('F1: 60 s at 80 m/s in the dry gives bugs within [0.04, 0.10]; ×1.6 at night', () => {
    const day = createVisor({ seed: 3 });
    day.forceDirt(0);
    run(day, makeInput({ speed: 80 }), 60, 60);
    assert.ok(day.output.bugs >= 0.04 && day.output.bugs <= 0.1, `bugs ${day.output.bugs}`);
    const night = createVisor({ seed: 3 });
    night.forceDirt(0);
    // The light rig's night is a 0..1 level; the visor takes that too.
    run(night, makeInput({ speed: 80, night: 1 }), 60, 60);
    near(night.output.bugs / day.output.bugs, 1.6, 1e-6, 'night bugs');
});

check('F1: the wet adds grime and no bugs; spray adds more', () => {
    const visor = createVisor({ seed: 4 });
    visor.forceDirt(0);
    run(visor, makeInput({ speed: 60, rain: 1 }), 20, 60);
    assert.equal(visor.output.bugs, 0);
    near(visor.output.grime, 0.002 * 20, 1e-3, 'grime without spray');
    const spray = createVisor({ seed: 4 });
    spray.forceDirt(0);
    run(spray, makeInput({ speed: 60, rain: 1, spray: 1 }), 20, 60);
    near(spray.output.grime, 0.01 * 20, 2e-3, 'grime in full spray');
});

check('F1: a scripted clean lap (5 km at 60 m/s, 15 kerb strikes) adds D within [0.06, 0.10]', () => {
    const visor = createVisor({ seed: 5 });
    visor.forceDirt(0);
    const seconds = 5000 / 60;
    run(visor, makeInput({ speed: 60 }), seconds, 60, (i, t, input) => {
        const phase = t % (seconds / 15);
        input.onKerb = phase < 0.15;
    });
    assert.ok(visor.output.dirt >= 0.06 && visor.output.dirt <= 0.1, `D ${visor.output.dirt}`);
});

check('F1: dirt at 30, 60 and 144 Hz agrees within 1e-3', () => {
    const levels = RATES.map((hz) => {
        const visor = createVisor({ seed: 6 });
        visor.forceDirt(0);
        // Input changes on a 1/6 s grid, a frame boundary at every rate (and of the 1/120 s clock).
        run(visor, makeInput({ speed: 75 }), 12, hz, (i, time, input) => {
            const t = Math.round(time * 720) / 720;
            input.offSurface = t >= 3 && t < 3.5 ? 'grass' : t >= 7 && t < 7.5 ? 'gravel' : null;
            input.onKerb = t % 1 < 1 / 6;
            input.draft = t >= 9 ? 0.8 : 0;
        });
        return [visor.output.dust, visor.output.bugs, visor.output.dirt];
    });
    for (const level of levels.slice(1)) {
        for (let k = 0; k < 3; k++) near(level[k], levels[0][k], 1e-3, `level ${k}`);
    }
});

check('F1: nothing accumulates in replay, while recovering or after the finish; it does in chase view', () => {
    for (const frozen of ['replay', 'recovering', 'finished']) {
        const visor = createVisor({ seed: 7 });
        visor.forceDirt(0.1);
        run(visor, makeInput({ speed: 60, offSurface: 'gravel', onKerb: true, [frozen]: true }), 3, 60);
        near(visor.output.dust, 0.1, 1e-9, frozen);
        near(visor.output.bugs, 0, 1e-12, frozen);
    }
    const chase = createVisor({ seed: 7 });
    chase.forceDirt(0.1);
    run(chase, makeInput({ speed: 60, offSurface: 'gravel', onboard: false }), 1, 60);
    assert.ok(chase.output.dust > 0.5, 'dirt builds in chase view');
});

check('F1: sand circuits: off-track "grass" is sand, and a fast dry lap picks up a little', () => {
    const grass = createVisor({ seed: 8 });
    grass.forceDirt(0);
    run(grass, makeInput({ speed: 30, offSurface: 'grass' }), 0.5, 60);
    const sand = createVisor({ seed: 8 });
    sand.forceDirt(0);
    run(sand, makeInput({ speed: 30, offSurface: 'grass', sandTerrain: true }), 0.5, 60);
    near(sand.output.dust / grass.output.dust, 0.4 / 0.18, 1e-6, 'sand vs grass');
    const track = createVisor({ seed: 8 });
    track.forceDirt(0);
    run(track, makeInput({ speed: 50, sandTerrain: true, tunnel: true }), 10, 60);
    near(track.output.dust, 0.03, 1e-4, 'sand on track at 50 m/s');
});

check('F1: wheels over the edge dirty by the surface under each; asphalt run-off stays cheap', () => {
    assert.deepEqual({ ...WHEEL_SURFACE }, { ...SURFACE }, 'WHEEL_SURFACE mirrors surfaceRule.js SURFACE');
    const { TRACK, KERB, GRAVEL, ASPHALT, GRASS } = WHEEL_SURFACE;
    const dustAfter = (over, circuit = null) => {
        const visor = createVisor({ seed: 9, circuit });
        visor.forceDirt(0);
        run(visor, makeInput({ speed: 60, ...over }), 1, 60);
        return visor.output.dust;
    };
    const asphaltWheels = dustAfter({ wheelsOff: 2, wheelSurface: Int8Array.of(ASPHALT, TRACK, ASPHALT, KERB) });
    const grassWheels = dustAfter({ wheelsOff: 2, wheelSurface: Int8Array.of(GRASS, TRACK, GRASS, TRACK) });
    const gravelWheels = dustAfter({ wheelsOff: 2, wheelSurface: Int8Array.of(GRAVEL, TRACK, GRAVEL, TRACK) });
    const wholeCarAsphalt = dustAfter({ offSurface: 'asphalt' });
    const wholeCarGrass = dustAfter({ offSurface: 'grass' });
    const perWheel = DIRT_RATES.wheelOffShare * 2;
    near(asphaltWheels, DIRT_RATES.asphaltRunoff * perWheel, 1e-6, '2 wheels on asphalt run-off');
    near(grassWheels, DIRT_RATES.grass * DIRT_RATES.speedMax * perWheel, 1e-6, '2 wheels on grass');
    near(gravelWheels, DIRT_RATES.gravel * DIRT_RATES.speedMax * perWheel, 1e-6, '2 wheels on gravel');
    assert.ok(asphaltWheels < wholeCarAsphalt, `2 wheels on asphalt (${asphaltWheels.toFixed(3)}) < the whole car on it (${wholeCarAsphalt.toFixed(3)})`);
    assert.ok(grassWheels < wholeCarGrass && gravelWheels > grassWheels);
    const sand = createVisor({ seed: 9 });
    sand.forceDirt(0);
    run(sand, makeInput({ speed: 60, sandTerrain: true, wheelSurface: Int8Array.of(GRASS, TRACK, TRACK, TRACK) }), 1, 60);
    near(sand.output.dust, DIRT_RATES.sand * DIRT_RATES.speedMax * DIRT_RATES.wheelOffShare + DIRT_RATES.sandTrack, 1e-6, 'a wheel on sand (+ the sand on track)');
    // A count only: the circuit's run-off decides.
    near(dustAfter({ wheelsOff: 2 }, { slug: 'silverstone', runoff: 'asphalt' }), asphaltWheels, 1e-6, 'count on an asphalt run-off circuit');
    near(dustAfter({ wheelsOff: 2 }, { slug: 'monza', runoff: 'gravel' }), gravelWheels, 1e-6, 'count on a gravel circuit');
    near(dustAfter({ wheelsOff: 2 }, { slug: 'monaco', runoff: 'none' }), grassWheels, 1e-6, 'count with no run-off');
    // The surfaces decide over the count, and nothing counts with the centre off track.
    near(dustAfter({ wheelsOff: 4, wheelSurface: Int8Array.of(TRACK, KERB, TRACK, TRACK) }), 0, 1e-12, 'all wheels on track or kerb');
    near(dustAfter({ offSurface: 'asphalt', wheelsOff: 4, wheelSurface: Int8Array.of(GRAVEL, GRAVEL, GRAVEL, GRAVEL) }), wholeCarAsphalt, 1e-12, 'the centre off: the whole-car rate only');
});

// ─── F3: the calm-stretch map and the automatic tear-off ────────────────────

check('F3: calmAhead on the synthetic track: long on the 900 m straight, short on the 200 m one', () => {
    const calm = buildCalmAhead(SYNTH.track, PLAN);
    assert.equal(calm.length, SYNTH.track.count);
    assert.ok(calm[20] > 600, `900 m straight: ${calm[20]} m of calm`);
    const room = 83 * AUTO_TEAR_OFF.roomTime + AUTO_TEAR_OFF.roomMargin;
    let widest = 0;
    for (let i = SYNTH.shortStart; i < SYNTH.shortEnd; i++) widest = Math.max(widest, calm[i]);
    assert.ok(widest < 250, `200 m straight: at most ${widest} m of calm`);
    // Busy samples are zero; the map counts down towards them.
    for (let i = 1; i < calm.length; i++) {
        if (calm[i - 1] > 0) near(calm[i - 1] - calm[i], SYNTH.track.spacing, 1e-3, `step at ${i}`);
    }
    void room;
});

check('F3: dirty, it triggers 0.4–0.5 s after entering the 900 m straight, alike at 30/60/144 Hz', () => {
    const delays = RATES.map((hz) => {
        const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 9 });
        visor.forceDirt(0.6);
        const { trigger, enter, triggerIndex } = cruise(visor, { hz, speed: 60, seconds: 3 });
        assert.ok(trigger >= 0 && enter >= 0, `triggered at ${hz} Hz`);
        assert.ok(triggerIndex < 225, 'on the 900 m straight');
        return trigger - enter;
    });
    for (const delay of delays) assert.ok(delay >= 0.4 - 1e-9 && delay <= 0.5, `delay ${delay.toFixed(4)} s`);
    assert.ok(Math.max(...delays) - Math.min(...delays) <= VISOR_STEP + 1e-9, `rates agree: ${delays.map((d) => d.toFixed(4))}`);
});

check('F3: it never triggers on the 200 m straight at 83 m/s', () => {
    for (const hz of RATES) {
        const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 10 });
        visor.forceDirt(0.9);
        const { trigger } = cruise(visor, { startIndex: SYNTH.shortStart, hz, speed: 83, seconds: 200 / 83 });
        assert.equal(trigger, -1, `${hz} Hz`);
    }
});

check('F3: each gate, violated alone, prevents the trigger', () => {
    const violations = {
        'dirt 0.40': { before: (v) => v.forceDirt(0.4) },
        'speed 24 m/s': { speed: 24 },
        'throttle 0.85': { over: { throttle: 0.85 } },
        'brake 0.03': { over: { brake: 0.03 } },
        'gLat 4.5': { over: { gLat: 4.5 } },
        'wheel 0.12 rad': { over: { wheelAngle: 0.12 } },
        'off track (asphalt run-off)': { over: { offSurface: 'asphalt' } },
        'on a kerb': { over: { onKerb: true } },
        'draft 0.35': { over: { draft: 0.35 } },
        'chase view': { over: { onboard: false } },
        replay: { over: { replay: true } },
        launch: { over: { launch: true } },
        recovering: { over: { recovering: true } },
        finished: { over: { finished: true } },
        'no track index yet': { over: { trackIndex: null } },
        'effects off': { before: (v) => v.setEnabled(false) },
    };
    for (const [name, violation] of Object.entries(violations)) {
        const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 11 });
        visor.forceDirt(violation.before ? 0.6 : 0.6);
        const result = cruise(visor, { speed: violation.speed ?? 60, seconds: 3, over: violation.over ?? {}, before: violation.before ?? null });
        assert.equal(result.trigger, -1, `${name} must close the gate`);
    }
    // The control: the same drive with no violation triggers.
    const control = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 11 });
    control.forceDirt(0.6);
    assert.ok(cruise(control, { speed: 60, seconds: 3 }).trigger >= 0, 'control triggers');
});

check('F3: an empty stack and the 25 s interval close the gate', () => {
    const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 12 });
    const input = makeInput();
    // One manual pull at a standstill.
    visor.requestTearOff();
    run(visor, input, TEAR_OFF.total + 0.1, 60);
    assert.equal(visor.output.stack, TEAR_OFF_STACK - 1);
    visor.forceDirt(0.6);
    assert.equal(cruise(visor, { speed: 60, seconds: 3 }).trigger, -1, 'within 25 s of a pull');
    run(visor, makeInput(), 25, 30);
    visor.forceDirt(0.6);
    assert.ok(cruise(visor, { speed: 60, seconds: 3 }).trigger >= 0, 'after 25 s');

    const empty = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 12 });
    for (let k = 0; k < TEAR_OFF_STACK; k++) {
        empty.requestTearOff();
        run(empty, makeInput(), TEAR_OFF.total + 0.05, 60);
    }
    assert.equal(empty.output.stack, 0);
    run(empty, makeInput(), 26, 30);
    empty.forceDirt(0.9);
    assert.equal(cruise(empty, { speed: 60, seconds: 3 }).trigger, -1, 'no films left');
});

check('F3: an abort before the pull keeps the film and the levels; after it, one film is used and the levels reset', () => {
    // Both drives start at index 0, the end of the U-turn. The W3 racing line still turns there, so the calm room
    // begins 36 m into the straight (8 m on the W2 line) and the gesture 1.02 s into the drive (0.55 s before): 2 s
    // keeps the late abort and both regrips inside the drive with the W2 margins (1.5 s never reached the late abort).
    const seconds = 2;
    const early = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 13 });
    early.forceDirt(0.6);
    let abortedAt = -1;
    let backAt = -1;
    cruise(early, {
        speed: 60,
        seconds,
        each: (i, t, input) => {
            if (early.output.gesture.active && early.output.gesture.t > 0.2 && abortedAt < 0) {
                input.brake = 0.5;
                abortedAt = t;
            }
            if (abortedAt >= 0 && backAt < 0 && !early.output.gesture.active) backAt = t;
        },
    });
    assert.ok(abortedAt > 0, 'the gesture ran');
    assert.equal(early.output.stack, TEAR_OFF_STACK, 'no film used');
    assert.ok(early.output.dust >= 0.6 - 1e-9, `levels kept (${early.output.dust})`);
    assert.ok(backAt > abortedAt, 'back on the grip within the drive');
    assert.ok(backAt - abortedAt <= TEAR_OFF.abortRegrip + 2 / 60, `back on the grip in ${(backAt - abortedAt).toFixed(3)} s`);

    const late = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 13 });
    late.forceDirt(0.6);
    let lateAt = -1;
    let lateBack = -1;
    cruise(late, {
        speed: 60,
        seconds,
        each: (i, t, input) => {
            if (late.output.gesture.active && late.output.gesture.t > 0.5 && lateAt < 0) {
                input.brake = 0.5;
                lateAt = t;
            }
            if (lateAt >= 0 && lateBack < 0 && !late.output.gesture.active) lateBack = t;
        },
    });
    assert.ok(lateAt > 0, 'the late abort ran');
    assert.equal(late.output.stack, TEAR_OFF_STACK - 1, 'one film used');
    assert.ok(late.output.dust < 0.01, `levels reset (${late.output.dust})`);
    assert.ok(lateBack > lateAt, 'the late regrip within the drive');
    assert.ok(lateBack - lateAt <= TEAR_OFF.lateAbortRegrip + 2 / 60, `regrip in ${(lateBack - lateAt).toFixed(3)} s`);
});

check('F3: a lap with the bots\' plan never starts a tear-off within 150 m of a braking zone', () => {
    const track = SYNTH.track;
    const visor = createVisor({ track, planSpeeds: PLAN, seed: 14 });
    const calm = visor.calmAhead;
    const input = makeInput({ onboard: true });
    const dt = 1 / 60;
    let distance = 0;
    let triggers = 0;
    let wasActive = false;
    for (let i = 0; i < 60 * 150; i++) {
        const index = Math.floor(distance / track.spacing) % track.count;
        const speed = Math.min(83, PLAN[index]);
        const next = Math.min(83, PLAN[(index + 1) % track.count]);
        input.speed = speed;
        input.trackIndex = index;
        input.throttle = next >= speed - 0.02 ? 1 : 0;
        input.brake = next < speed - 0.02 ? 1 : 0;
        input.gLat = speed * speed * track.raceCurv[index];
        input.wheelAngle = Math.max(-0.5, Math.min(0.5, track.raceCurv[index] * 20));
        if (visor.output.dirt < 0.5) visor.forceDirt(0.6);
        visor.update(input, dt);
        distance += speed * dt;
        const active = visor.output.gesture.active;
        if (active && !wasActive) {
            triggers++;
            assert.ok(calm[index] >= 150, `trigger ${calm[index].toFixed(0)} m before a braking zone`);
        }
        wasActive = active;
    }
    assert.ok(triggers >= 3, `${triggers} tear-offs in 150 s`);
});

// ─── F5 / F6: the pull, manual requests ─────────────────────────────────────

check('F5: PEEL_START and TUG fire once per pull, together, at t = 0.44 s', () => {
    const visor = createVisor({ seed: 15 });
    visor.forceDirt(0.5);
    visor.requestTearOff();
    const seen = [];
    let peelT = -1;
    run(visor, makeInput(), 1.5, 60, () => {
        if (visor.output.events !== 0) {
            seen.push(visor.output.events);
            if (visor.output.events & VISOR_EVENTS.PEEL_START) peelT = visor.output.gesture.t;
        }
    });
    visor.update(makeInput(), 1 / 60);
    assert.deepEqual(seen, [VISOR_EVENTS.PEEL_START | VISOR_EVENTS.TUG]);
    assert.ok(peelT >= TEAR_OFF.peelStart && peelT < TEAR_OFF.peelStart + 1 / 60 + VISOR_STEP, `peel at ${peelT}`);
    assert.equal(visor.output.stack, TEAR_OFF_STACK - 1);
    near(visor.output.peelFilm.dust, 0.5, 1e-9, 'the old film goes to peelFilm');
    near(visor.output.gesture.filmDirt, 0.5, 1e-9, 'the hand holds the dirty film');
    assert.notEqual(visor.output.filmOffset[0], visor.output.peelFilm.offset[0], 'a new tile offset');
    assert.equal(visor.output.peel, -1, 'the peel is over');
});

check('F5: all beads are gone by the end of the peel', () => {
    const visor = createVisor({ seed: 16 });
    const input = makeInput({ rain: 1 });
    run(visor, input, 10, 60);
    assert.ok(visor.output.dropCount > 10, `${visor.output.dropCount} beads before`);
    input.rain = 0;
    visor.requestTearOff();
    let peelSeen = false;
    let clearedAt = -1;
    run(visor, input, 1.2, 60, (i, t) => {
        if (visor.output.peel >= 0) peelSeen = true;
        if (peelSeen && visor.output.peel === -1 && clearedAt < 0) {
            clearedAt = t;
            assert.equal(visor.output.dropCount, 0, 'beads left after the peel');
        }
    });
    assert.ok(peelSeen && clearedAt > 0);
    near(PEEL.duration, 0.16, 1e-9, 'the peel lasts 0.16 s');
});

check('F6: a request waits at most 3 s for its gates, then expires', () => {
    const visor = createVisor({ seed: 17 });
    const input = makeInput({ brake: 1 });
    visor.requestTearOff();
    run(visor, input, 3.05, 60);
    assert.equal(visor.output.gesture.active, false, 'gated while braking');
    input.brake = 0;
    run(visor, input, 0.5, 60);
    assert.equal(visor.output.gesture.active, false, 'expired');
    visor.requestTearOff();
    visor.update(input, 1 / 60);
    assert.equal(visor.output.gesture.active, true, 'a fresh request runs at once');
});

check('F6: with the stack empty DENIED fires once per visor, and nothing else happens', () => {
    const visor = createVisor({ seed: 18 });
    const input = makeInput();
    for (let k = 0; k < TEAR_OFF_STACK; k++) {
        visor.requestTearOff();
        run(visor, input, TEAR_OFF.total + 0.05, 60);
    }
    assert.equal(visor.output.stack, 0);
    const events = [];
    for (let k = 0; k < 3; k++) {
        visor.requestTearOff();
        run(visor, input, 1, 60, () => events.push(visor.output.events));
        visor.update(input, 1 / 60);
        events.push(visor.output.events);
        assert.equal(visor.output.gesture.active, false);
    }
    assert.equal(events.filter((e) => e & VISOR_EVENTS.DENIED).length, 1, 'DENIED once');
    visor.reset();
    assert.equal(visor.output.stack, TEAR_OFF_STACK, 'reset restores the stack');
});

check('F6: outside the live cockpit view (chase, replay) a request is dropped: no DENIED spent, nothing left to pull after a switch', () => {
    for (const over of [{ onboard: false }, { replay: true }]) {
        const visor = createVisor({ seed: 21 });
        const input = makeInput(over);
        visor.requestTearOff();
        visor.update(input, 1 / 60);
        Object.assign(input, { onboard: true, replay: false });
        run(visor, input, 1, 60);
        assert.equal(visor.output.gesture.active, false, `${JSON.stringify(over)}: no pull after the switch to the cockpit`);
        assert.equal(visor.output.stack, TEAR_OFF_STACK, 'the film is kept');
    }
    const empty = createVisor({ seed: 22 });
    const input = makeInput();
    for (let k = 0; k < TEAR_OFF_STACK; k++) {
        empty.requestTearOff();
        run(empty, input, TEAR_OFF.total + 0.05, 60);
    }
    input.onboard = false;
    empty.requestTearOff();
    empty.update(input, 1 / 60);
    assert.equal(empty.output.events & VISOR_EVENTS.DENIED, 0, 'no DENIED from the chase camera');
    input.onboard = true;
    empty.requestTearOff();
    empty.update(input, 1 / 60);
    assert.ok(empty.output.events & VISOR_EVENTS.DENIED, 'the one notice is still there for the cockpit');
});

check('F6 / X10: on the grid a request runs only if it ends before the clutch bite; lights out aborts it', () => {
    const early = createVisor({ seed: 19 });
    const grid = makeInput({ launch: true, brake: 1, wheelAngle: 0.5, launchBiteEta: 5 });
    early.requestTearOff();
    early.update(grid, 1 / 60);
    assert.equal(early.output.gesture.active, true, 'brake and wheel are ignored on the grid');

    const late = createVisor({ seed: 19 });
    const tight = makeInput({ launch: true, launchBiteEta: TEAR_OFF.total + 0.05 });
    late.requestTearOff();
    let events = 0;
    run(late, tight, 3.2, 60, (i, t, input) => {
        input.launchBiteEta = TEAR_OFF.total + 0.05 - t;
        events |= late.output.events;
    });
    assert.equal(late.output.gesture.active, false, 'too close to the bite: silently expires');
    assert.equal(events, 0);
    assert.equal(late.output.stack, TEAR_OFF_STACK);

    const out = createVisor({ seed: 19 });
    out.requestTearOff();
    const lights = makeInput({ launch: true, launchBiteEta: 5 });
    run(out, lights, 0.3, 60);
    assert.equal(out.output.gesture.active, true);
    lights.launch = false;
    let back = -1;
    run(out, lights, 0.5, 60, (i, t) => {
        if (back < 0 && !out.output.gesture.active) back = t;
        if (i === 1) assert.equal(out.output.gesture.aborting, true, 'lights out aborts');
    });
    assert.ok(back >= 0 && back <= TEAR_OFF.lateAbortRegrip + 2 / 60, `regrip after lights out in ${back.toFixed(3)} s`);
    assert.equal(out.output.stack, TEAR_OFF_STACK, 'aborted before the pull: no film used');
});

check('F6 / X10: a grid request too close to the bite is dropped; lights out drops any request still waiting', () => {
    // Game's start: the bite at 2 lights (1.7 s), lights out at 4 lights + a
    // 0.6–1.5 s hold. A request that cannot end before the bite must never
    // run at the start, whenever it came and at any frame rate.
    const BITE = 2 * 0.85;
    for (const hz of RATES) {
        for (const [pressAt, outAt] of [[1.2, 4.0], [2.5, 4.3], [3.9, 4.9], [4.0 - 1 / hz, 4.0], [4.0, 4.0]]) {
            const visor = createVisor({ seed: 40 });
            const input = makeInput({ launch: true, throttle: 0.6 });
            let pressed = false;
            let started = -1;
            let events = 0;
            run(visor, input, 8, hz, (i, t) => {
                input.launch = t < outAt;
                input.launchBiteEta = input.launch ? BITE - t : Infinity;
                input.throttle = input.launch ? 0.6 : 1;
                input.speed = input.launch ? 0 : Math.min(80, (t - outAt) * 12);
                if (!pressed && t >= pressAt) {
                    visor.requestTearOff();
                    pressed = true;
                }
                if (started < 0 && visor.output.gesture.active) started = t;
                events |= visor.output.events;
            });
            assert.equal(started, -1, `${hz} Hz, T at ${pressAt.toFixed(3)} s, lights out at ${outAt} s: the hand left the wheel at ${started.toFixed(3)} s`);
            assert.equal(visor.output.stack, TEAR_OFF_STACK, 'no film used');
            assert.equal(events, 0, 'no event');
        }
    }

    // Waiting on the grid (another gesture still running), then lights out: dropped.
    const waiting = createVisor({ seed: 41 });
    const grid = makeInput({ launch: true, launchBiteEta: 5 });
    waiting.requestTearOff();
    waiting.update(grid, 1 / 60);
    assert.equal(waiting.output.gesture.active, true);
    waiting.requestTearOff();
    run(waiting, grid, 0.2, 60);
    grid.launch = false;
    grid.launchBiteEta = Infinity;
    grid.throttle = 1;
    run(waiting, grid, 2, 60);
    assert.equal(waiting.output.gesture.active, false);
    assert.equal(waiting.output.stack, TEAR_OFF_STACK, 'the running one regripped before the pull, the waiting one was dropped');

    // After lights out the driver may ask again, like anywhere on track.
    const racing = createVisor({ seed: 42 });
    const start = makeInput({ launch: true, launchBiteEta: 0.5 });
    racing.update(start, 1 / 60);
    start.launch = false;
    start.launchBiteEta = Infinity;
    racing.update(start, 1 / 60);
    racing.requestTearOff();
    racing.update(start, 1 / 60);
    assert.equal(racing.output.gesture.active, true, 'a request after lights out runs');
});

check('F6: cancelGesture snaps the hand back; a peel under way still counts the film', () => {
    const visor = createVisor({ seed: 20 });
    visor.requestTearOff();
    run(visor, makeInput(), 0.5, 60);
    assert.equal(visor.output.peel >= 0, true);
    visor.cancelGesture();
    assert.equal(visor.output.gesture.active, false);
    assert.equal(visor.output.stack, TEAR_OFF_STACK - 1);
    visor.update(makeInput(), 1 / 60);
    assert.equal(visor.output.peel, -1);
});

// ─── F7: beads ──────────────────────────────────────────────────────────────

check('F7: 20 s of rain at a standstill: between 20 beads and the cap, barely moving', () => {
    for (const hz of RATES) {
        const visor = createVisor({ seed: 21 });
        const input = makeInput({ rain: 1 });
        run(visor, input, 20, hz);
        const out = visor.output;
        assert.ok(out.dropCount >= 20 && out.dropCount <= out.dropCap, `${out.dropCount} beads (cap ${out.dropCap}) at ${hz} Hz`);
        let speed = 0;
        for (let i = 0; i < out.dropCount; i++) {
            const o = i * DROP_STRIDE;
            speed += (2 * (out.drops[o + 2] - out.drops[o + 3])) * hz;
        }
        assert.ok(speed / out.dropCount < 0.01, `mean speed ${(speed / out.dropCount).toFixed(4)} screen heights/s`);
    }
});

check('F7: the bead simulation agrees at 30, 60 and 144 Hz', () => {
    const states = RATES.map((hz) => {
        const visor = createVisor({ seed: 22 });
        run(visor, makeInput({ rain: 1, speed: 35 }), 6, hz, (i, time, input) => {
            const t = Math.round(time * 720) / 720;
            input.speed = t < 3 ? 12 : 45;
            input.onKerb = t % 1.5 < 1 / 6;
        });
        return { count: visor.output.dropCount, drops: Array.from(visor.output.drops.slice(0, visor.output.dropCount * DROP_STRIDE)) };
    });
    for (const state of states.slice(1)) {
        assert.equal(state.count, states[0].count, 'bead count');
        for (let k = 0; k < state.drops.length; k++) {
            if (k % DROP_STRIDE === 2) continue; // rx carries the frame's streak (dt)
            near(state.drops[k], states[0].drops[k], 1e-3, `drop field ${k}`);
        }
    }
});

check('F7: at 60 m/s the median bead lives < 0.35 s, and every moving bead follows the airflow', () => {
    const random = mulberry32(99);
    const lives = [];
    const visor = createVisor({ seed: 23 });
    const input = makeInput({ speed: 60 });
    const aspect = input.aspect;
    const sx = stagnationX(input.fovV, aspect);
    for (let k = 0; k < 200; k++) {
        visor.reset();
        const u = random();
        visor.injectDrop(random(), random(), BEADS.radiusMin + BEADS.radiusSpan * u * u * u);
        let t = 0;
        for (; t < 5; t += 1 / 120) {
            visor.update(input, 1 / 120);
            const out = visor.output;
            let beads = 0;
            for (let i = 0; i < out.dropCount; i++) {
                const o = i * DROP_STRIDE;
                if (out.drops[o + 6] > 0.5) continue;
                beads++;
                const moving = out.drops[o + 2] > out.drops[o + 3] + 1e-6;
                if (moving) {
                    let fx = (out.drops[o] - sx) * aspect;
                    let fy = out.drops[o + 1] - BEADS.stagnationY;
                    const f = Math.hypot(fx, fy);
                    fx = 0.5 * (fx / f);
                    fy = 0.5 * (fy / f) + 0.5;
                    const g = Math.hypot(fx, fy);
                    const dot = (out.drops[o + 4] * fx + out.drops[o + 5] * fy) / g;
                    assert.ok(dot > 0.9, `bead against the flow (${dot.toFixed(3)})`);
                }
            }
            if (beads === 0) break;
        }
        lives.push(t);
    }
    lives.sort((a, b) => a - b);
    const median = lives[lives.length >> 1];
    assert.ok(median < 0.35, `median life ${median.toFixed(3)} s`);
    console.log(`    median bead life at 60 m/s: ${(median * 1000).toFixed(0)} ms (p90 ${(lives[Math.floor(lives.length * 0.9)] * 1000).toFixed(0)} ms)`);
});

check('F7: the flow runs up and to the right, and left of the helmet centreline to the left', () => {
    // At 105° (the slider's end) the centreline is well inside the frame (x ≈ 0.21).
    const input = makeInput({ speed: 70, fovV: 72.5 });
    const sx = stagnationX(input.fovV, input.aspect);
    const right = createVisor({ seed: 24 });
    right.injectDrop(0.8, 0.5, 0.02);
    right.update(input, 1 / 60);
    assert.ok(right.output.drops[4] > 0 && right.output.drops[5] > 0, 'right of S: up-right');
    const left = createVisor({ seed: 24 });
    left.injectDrop(sx - 0.04, BEADS.stagnationY - 0.01, 0.02);
    left.update(input, 1 / 60);
    assert.ok(left.output.drops[4] < 0, 'left of S: to the left');
    assert.ok(sx > 0 && sx < 0.3, `S at x = ${sx.toFixed(3)}`);
    near(stagnationX(Math.atan(Math.tan(43 * Math.PI / 180) / (16 / 9)) * 360 / Math.PI, 16 / 9), 0.098, 0.005, 'S at 86°');
});

check('F7: at 20 m/s small beads hold and large ones move', () => {
    assert.ok(critSpeed(0.012) > 20 && critSpeed(0.06) < 20);
    const visor = createVisor({ seed: 25 });
    visor.injectDrop(0.3, 0.3, 0.012);
    visor.injectDrop(0.7, 0.3, 0.06);
    const input = makeInput({ speed: 20 });
    visor.update(input, 1 / 60);
    const find = (x) => {
        const out = visor.output;
        for (let i = 0; i < out.dropCount; i++) {
            if (out.drops[i * DROP_STRIDE + 6] < 0.5 && Math.abs(out.drops[i * DROP_STRIDE] - x) < 0.2) return i * DROP_STRIDE;
        }
        return -1;
    };
    const small = [visor.output.drops[find(0.3)], visor.output.drops[find(0.3) + 1]];
    const bigBefore = visor.output.drops[find(0.7) + 1];
    run(visor, input, 2, 60);
    const s = find(0.3);
    near(visor.output.drops[s], small[0], 1e-9, 'small bead x');
    near(visor.output.drops[s + 1], small[1], 1e-9, 'small bead y');
    const b = find(0.7);
    assert.ok(b < 0 || visor.output.drops[b + 1] > bigBefore + 0.01, 'the big bead slides (stick-slip)');
});

check('F7: no beads spawn in the tunnel; none in the dry', () => {
    const tunnel = createVisor({ seed: 26 });
    run(tunnel, makeInput({ rain: 1, tunnel: true, speed: 40 }), 10, 60);
    assert.equal(tunnel.output.dropCount, 0);
    assert.equal(tunnel.output.mist, 0, 'no spray mist in the tunnel');
    const dry = createVisor({ seed: 26 });
    run(dry, makeInput({ speed: 40 }), 10, 60);
    assert.equal(dry.output.dropCount, 0);
});

check('F7: the caps per path, never exceeded, never NaN, over 10k frames of everything', () => {
    assert.equal(beadCap(false, true, 1), 96);
    assert.equal(beadCap(false, false, 1), 48);
    assert.equal(beadCap(true, false, 1), 32);
    assert.equal(beadCap(true, false, 0.8), 16);
    for (const lowPower of [false, true]) {
        const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, lowPower, seed: 27 });
        const input = makeInput({ rain: 1 });
        for (let i = 0; i < 10000; i++) {
            const t = i / 60;
            input.speed = 45 + 45 * Math.sin(t * 0.3);
            input.spray = 0.5 + 0.5 * Math.sin(t * 0.11);
            input.onKerb = t % 2.3 < 0.1;
            input.gradePath = (i >> 9) % 2 === 0;
            input.renderScale = (i >> 10) % 3 === 0 ? 0.8 : 1;
            input.tunnel = t % 40 > 36;
            input.trackIndex = i % SYNTH.track.count;
            if (i % 700 === 0) visor.requestTearOff();
            visor.update(input, (i % 7 === 0 ? 1 / 30 : 1 / 60));
            const out = visor.output;
            assert.ok(out.dropCount <= out.dropCap, `frame ${i}: ${out.dropCount} > ${out.dropCap}`);
            for (let k = 0; k < out.dropCount * DROP_STRIDE; k++) {
                assert.ok(Number.isFinite(out.drops[k]), `frame ${i}: NaN in the drops`);
            }
            for (const key of ['dust', 'bugs', 'grime', 'dirt', 'mist', 'fog', 'tint']) {
                assert.ok(Number.isFinite(out[key]) && out[key] >= 0 && out[key] <= 1, `${key} ${out[key]}`);
            }
        }
    }
});

check('F7: mist eases towards rain × (0.8·spray + 0.1·v/80), at most 0.25', () => {
    const visor = createVisor({ seed: 28 });
    run(visor, makeInput({ rain: 1, speed: 80, spray: 1 }), 10, 60);
    near(visor.output.mist, BEADS.mistMax, 1e-3, 'capped');
    const light = createVisor({ seed: 28 });
    run(light, makeInput({ rain: 1, speed: 80 }), 1, 60);
    assert.ok(light.output.mist > 0.05 && light.output.mist < 0.1, `after 1 s: ${light.output.mist}`);
});

// ─── rasterizeWater ─────────────────────────────────────────────────────────

/** A visor output with one hand-placed drop. */
function oneDrop(x, y, r, { trail = 0, dirX = 0, dirY = 1, rx = r, alpha = 1 } = {}) {
    const drops = new Float32Array(MAX_DROPS * DROP_STRIDE);
    drops.set([x, y, rx, r, dirX, dirY, trail, alpha]);
    return { drops, dropCount: 1 };
}

check('rasterizeWater: one bead — linear offset field with |n| = 1 at R, coverage peaks at the centre and ends at R + margin', () => {
    const aspect = 16 / 9;
    const W = Math.min(192, Math.round(90 * aspect));
    const H = 90;
    const u8 = new Uint8Array(W * H * 4);
    const r = 0.04;
    assert.equal(rasterizeWater(u8, W, H, aspect, oneDrop(0.5, 0.5, r)), true);
    const texel = (i, j) => (j * W + i) * 4;
    const ci = Math.floor(0.5 * W);
    const cj = Math.floor(0.5 * H);
    let peak = 0;
    let peakAt = -1;
    for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
            const p = texel(i, j);
            const dx = ((i + 0.5) / W - 0.5) * aspect;
            const dy = (j + 0.5) / H - 0.5;
            const d = Math.hypot(dx, dy);
            if (u8[p + 2] > peak) {
                peak = u8[p + 2];
                peakAt = d;
            }
            const m = Math.min(0.9, BEADS.margin / r);
            if (d >= r * (1 + m) + 1e-6) {
                assert.equal(u8[p + 2], 0, `coverage outside R + margin at d = ${d.toFixed(4)}`);
            }
            if (d < r * 0.95) {
                const nx = (u8[p] - 128) / 127;
                const ny = (u8[p + 1] - 128) / 127;
                near(Math.hypot(nx, ny), d / r, 0.02, `|n| at d = ${d.toFixed(4)}`);
                if (d > 0.3 * r) {
                    assert.ok(nx * dx + ny * dy > 0, 'n points away from the centre');
                }
            }
        }
    }
    assert.equal(peak, 255);
    assert.equal(u8[texel(ci, cj) + 2], peak, 'coverage peaks at the centre');
    void peakAt;
    // |n| ≈ 1 at the rim along x.
    const rimI = Math.round(0.5 * W + (r / aspect) * W - 0.5);
    const nRim = (u8[texel(rimI, cj)] - 128) / 127;
    near(Math.abs(nRim), Math.min(1, Math.abs(((rimI + 0.5) / W - 0.5) * aspect) / r), 0.03, '|n| at the rim');
});

check('rasterizeWater: beyond the rim n is clamped radially (|n| = 1, no square), out to 1.5 texels past the coverage with B = 0 (INT R4)', () => {
    const aspect = 16 / 9;
    const W = Math.min(192, Math.round(90 * aspect));
    const H = 90;
    for (const r of [0.012, 0.03]) {
        const u8 = new Uint8Array(W * H * 4);
        rasterizeWater(u8, W, H, aspect, oneDrop(0.5, 0.5, r));
        let margin = 0;
        let pad = 0;
        let worstMargin = 0;
        for (let j = 0; j < H; j++) {
            for (let i = 0; i < W; i++) {
                const p = (j * W + i) * 4;
                const nx = (u8[p] - 128) / 127;
                const ny = (u8[p + 1] - 128) / 127;
                const d = Math.hypot(((i + 0.5) / W - 0.5) * aspect, (j + 0.5) / H - 0.5) / r;
                if (d > 1.02 && (u8[p + 2] > 0 || u8[p] !== 128 || u8[p + 1] !== 128)) {
                    // Radial, not a per-component square: |n| stays 1 on the diagonals too.
                    worstMargin = Math.max(worstMargin, Math.abs(Math.hypot(nx, ny) - 1));
                    margin++;
                    if (u8[p + 2] === 0) {
                        pad++;
                    }
                }
            }
        }
        assert.ok(worstMargin < 0.012, `r ${r}: |n| off 1 by ${worstMargin} beyond the rim`);
        assert.ok(pad > 0, `r ${r}: a pad of n with B = 0 around the coverage`);
        // Every covered texel's 8 neighbours carry the bead's n (a bilinear
        // lookup at the bead's edge never mixes in the clear n = 0).
        for (let j = 1; j < H - 1; j++) {
            for (let i = 1; i < W - 1; i++) {
                if (u8[(j * W + i) * 4 + 2] === 0) continue;
                for (let dj = -1; dj <= 1; dj++) {
                    for (let di = -1; di <= 1; di++) {
                        const q = ((j + dj) * W + i + di) * 4;
                        const clear = u8[q] === 128 && u8[q + 1] === 128;
                        const d = Math.hypot(((i + di + 0.5) / W - 0.5) * aspect, (j + dj + 0.5) / H - 0.5) / r;
                        assert.ok(!clear || d < 0.02, `r ${r}: clear n next to coverage at (${i + di}, ${j + dj})`);
                    }
                }
            }
        }
        void margin;
    }
});

check('rasterizeWater: round on screen at 21:9; trails write A only; the last write is cleared', () => {
    const aspect = 21 / 9;
    const W = Math.min(192, Math.round(90 * aspect));
    assert.equal(W, 192);
    const H = 90;
    const u8 = new Uint8Array(W * H * 4);
    rasterizeWater(u8, W, H, aspect, oneDrop(0.5, 0.5, 0.05));
    let minI = W;
    let maxI = -1;
    let minJ = H;
    let maxJ = -1;
    for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
            if (u8[(j * W + i) * 4 + 2] > 127) {
                minI = Math.min(minI, i);
                maxI = Math.max(maxI, i);
                minJ = Math.min(minJ, j);
                maxJ = Math.max(maxJ, j);
            }
        }
    }
    const width = ((maxI - minI + 1) * aspect) / W;
    const height = (maxJ - minJ + 1) / H;
    near(width, height, 1.5 / H, 'half-coverage extent, screen heights');

    // Moving it clears the old place back to the clear value.
    rasterizeWater(u8, W, H, aspect, oneDrop(0.2, 0.3, 0.02));
    const old = ((Math.floor(0.5 * H)) * W + Math.floor(0.5 * W)) * 4;
    assert.deepEqual(Array.from(u8.slice(old, old + 4)), [128, 128, 0, 0]);

    const trail = new Uint8Array(W * H * 4);
    rasterizeWater(trail, W, H, aspect, oneDrop(0.5, 0.5, 0.03, { trail: 1 }));
    const c = ((Math.floor(0.5 * H)) * W + Math.floor(0.5 * W)) * 4;
    assert.deepEqual(Array.from(trail.slice(c, c + 3)), [128, 128, 0], 'a trail leaves RG and B alone');
    assert.ok(trail[c + 3] > 200, 'a trail writes A');
    // A sub-texel trail takes the bilinear fast path: A around its centre only, and it is cleared next time.
    const tiny = new Uint8Array(W * H * 4);
    rasterizeWater(tiny, W, H, aspect, oneDrop(81.5 / W, 41.5 / H, 0.004, { trail: 1 }));
    let lit = 0;
    for (let i = 0; i < W * H; i++) {
        if (tiny[i * 4 + 3] > 0) {
            lit++;
            assert.deepEqual(Array.from(tiny.slice(i * 4, i * 4 + 3)), [128, 128, 0]);
        }
    }
    assert.ok(lit >= 1 && lit <= 4, `${lit} texels`);
    assert.equal(tiny[(41 * W + 81) * 4 + 3], 255, 'centred on a texel: that texel takes it all');
    rasterizeWater(tiny, W, H, aspect, oneDrop(0.2, 0.2, 0.004, { trail: 1 }));
    assert.equal(tiny[(41 * W + 81) * 4 + 3], 0, 'cleared on the next call');

    // A streak is stretched along its motion.
    const streak = new Uint8Array(W * H * 4);
    rasterizeWater(streak, W, H, aspect, oneDrop(0.5, 0.5, 0.02, { rx: 0.06, dirX: 0, dirY: 1 }));
    let rows = 0;
    let cols = 0;
    for (let j = 0; j < H; j++) if (streak[(j * W + Math.floor(0.5 * W)) * 4 + 2] > 127) rows++;
    for (let i = 0; i < W; i++) if (streak[(Math.floor(0.5 * H) * W + i) * 4 + 2] > 127) cols++;
    assert.ok(rows / H > 2 * ((cols * aspect) / W), 'stretched vertically');
});

check('drift: the peel and the water texture match postfx.js (read from its source, not imported)', () => {
    const post = readFileSync(join(GAME, 'postfx.js'), 'utf8');
    const number = (pattern, name) => {
        const match = post.match(pattern);
        assert.ok(match, `postfx.js ${name} not found`);
        return Number(match[1]);
    };
    near(number(/peelSlide:\s*([\d.]+)/, 'peelSlide'), PEEL.slide, 0, 'peel slide');
    near(number(/peelEdgeStart:\s*([\d.]+)/, 'peelEdgeStart'), PEEL.edgeStart, 0, 'peel edge start');
    const water = post.match(/WATER_TEXTURE = Object\.freeze\(\{ height: (\d+), maxWidth: (\d+), clear: Object\.freeze\(\[(\d+), (\d+), (\d+), (\d+)\]\)/);
    assert.ok(water, 'postfx.js WATER_TEXTURE not found');
    assert.deepEqual(water.slice(1).map(Number), [90, 192, 128, 128, 0, 0], 'the raster assumes H 90, W ≤ 192 and clears to [128, 128, 0, 0]');
    const u8 = new Uint8Array(4 * 4);
    rasterizeWater(u8, 2, 2, 1, { drops: new Float32Array(DROP_STRIDE), dropCount: 0 });
    assert.deepEqual(Array.from(u8.slice(0, 4)), [128, 128, 0, 0], 'a new buffer is cleared to the clear value');
});

// ─── F8, F10, setEnabled ────────────────────────────────────────────────────

check('F8: the tint eases in 1.5 s: smoke by day in the dry, clear at night, in the wet, when set so, and on phones', () => {
    const day = createVisor({ seed: 29 });
    run(day, makeInput(), 1, 60);
    near(day.output.tint, 1 / 1.5, 0.01, 'eases (1 s)');
    run(day, makeInput(), 0.51, 60);
    near(day.output.tint, 1, 1e-9, 'full by 1.5 s');
    for (const [name, over, act] of [
        ['night', { night: true }, null],
        ['wet', { rain: 1 }, null],
        ['clear', {}, (v) => v.setTint('clear')],
    ]) {
        const visor = createVisor({ seed: 29 });
        run(visor, makeInput(), 2, 60);
        act?.(visor);
        run(visor, makeInput(over), 1.51, 60);
        near(visor.output.tint, 0, 1e-9, `${name}: clear within 1.5 s`);
    }
    const phone = createVisor({ seed: 29, lowPower: true });
    run(phone, makeInput(), 3, 60);
    assert.equal(phone.output.tint, 0, 'off on lowPower');
});

check('F10: the inner fog: only wet and standing; 0.15 after ~15 s; clears in 1 s at 25 m/s; off on phones', () => {
    const dry = createVisor({ seed: 30 });
    run(dry, makeInput(), 20, 60);
    assert.equal(dry.output.fog, 0);
    const rolling = createVisor({ seed: 30 });
    run(rolling, makeInput({ rain: 1, speed: 5 }), 20, 60);
    assert.equal(rolling.output.fog, 0, 'not above 3 m/s');
    const standing = createVisor({ seed: 30 });
    run(standing, makeInput({ rain: 1 }), 10, 60);
    assert.ok(standing.output.fog < 0.05, `10 s: ${standing.output.fog}`);
    run(standing, makeInput({ rain: 1 }), 6, 60);
    near(standing.output.fog, FOG.max, 1e-3, '16 s');
    run(standing, makeInput({ rain: 1, speed: 25 }), 1, 60);
    assert.equal(standing.output.fog, 0, 'cleared in 1 s');
    // Q17 (INT R4): vent air starts clearing it early in a standing start
    // (FOG.clearSpeed 8 m/s, reached in ~0.8 s at 10 m/s²): gone ~1.3 s after
    // pulling away, not 2.2 s.
    const launch = createVisor({ seed: 30 });
    run(launch, makeInput({ rain: 1 }), 16, 60);
    near(launch.output.fog, FOG.max, 1e-3, 'fogged on the grid');
    const ramp = makeInput({ rain: 1 });
    run(launch, ramp, 1.35, 60, (frame, t) => {
        ramp.speed = 10 * t;
    });
    assert.equal(launch.output.fog, 0, 'cleared 1.35 s after pulling away at 10 m/s²');
    assert.ok(FOG.clearSpeed > FOG.stillSpeed, 'rolling between the two holds the level');
    const phone = createVisor({ seed: 30, lowPower: true });
    run(phone, makeInput({ rain: 1 }), 20, 60);
    assert.equal(phone.output.fog, 0);
});

check('setEnabled(false): no automatic tear-off, dirt keeps building, output.enabled follows', () => {
    const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, seed: 31 });
    visor.setEnabled(false);
    assert.equal(visor.output.enabled, false);
    visor.forceDirt(0.6);
    assert.equal(cruise(visor, { speed: 60, seconds: 3 }).trigger, -1);
    const before = visor.output.dust;
    run(visor, makeInput({ speed: 30, offSurface: 'gravel' }), 0.2, 60);
    assert.ok(visor.output.dust > before, 'accumulates while off');
    visor.setEnabled(true);
    visor.forceDirt(0.6);
    assert.ok(cruise(visor, { speed: 60, seconds: 3 }).trigger >= 0, 'back on');

    // The toggle covers the film change (its subtitle names it): T and Y do
    // nothing while it is off, and send no DENIED.
    const manual = createVisor({ seed: 31 });
    const input = makeInput();
    manual.setEnabled(false);
    let events = 0;
    manual.requestTearOff();
    run(manual, input, 1, 60, () => {
        events |= manual.output.events;
        assert.equal(manual.output.gesture.active, false, 'no gesture with the effects off');
    });
    assert.equal(events, 0);
    assert.equal(manual.output.stack, TEAR_OFF_STACK);
    manual.requestTearOff();
    manual.setEnabled(true);
    manual.update(input, 1 / 60);
    assert.equal(manual.output.gesture.active, false, 'a request made while off is not replayed');
    manual.requestTearOff();
    manual.update(input, 1 / 60);
    assert.equal(manual.output.gesture.active, true, 'back on: T works');
    manual.setEnabled(false);
    run(manual, input, TEAR_OFF.total, 60);
    assert.equal(manual.output.stack, TEAR_OFF_STACK - 1, 'a gesture already running finishes');
});

check('reset(): a full stack and a clean film (+0.05 on a race grid), no beads, mist or fog', () => {
    const visor = createVisor({ seed: 32 });
    run(visor, makeInput({ rain: 1, spray: 1, speed: 40 }), 5, 60);
    visor.forceFog(0.1);
    visor.requestTearOff();
    run(visor, makeInput(), 0.3, 60);
    const film = visor.output.film;
    visor.reset(true);
    const out = visor.output;
    assert.equal(out.stack, TEAR_OFF_STACK);
    near(out.dust, 0.1, 1e-12, 'grid dust');
    assert.equal(out.dropCount, 0);
    assert.equal(out.mist, 0);
    assert.equal(out.fog, 0);
    assert.equal(out.gesture.active, false);
    assert.equal(out.film, film + 1, 'a new film');
    visor.reset();
    near(visor.output.dust, 0.05, 1e-12, 'solo dust');
});

// ─── Gamepad Y ──────────────────────────────────────────────────────────────

check('gamepad: Y requests one tear-off per press (consumeTearOff), like the shift bumpers', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
    const pad = { connected: true, axes: [0, 0, 0, 0], buttons };
    Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [pad] }, configurable: true, writable: true });
    try {
        const input = { throttle: 0, brake: 0, steer: 0 };
        readGamepad(input);
        assert.equal(consumeTearOff(), false);
        buttons[3].pressed = true;
        buttons[3].value = 1;
        readGamepad(input);
        assert.equal(consumeTearOff(), true, 'the press edge');
        assert.equal(consumeTearOff(), false, 'consumed once');
        readGamepad(input);
        assert.equal(consumeTearOff(), false, 'held: no repeat');
        buttons[3].pressed = false;
        buttons[3].value = 0;
        readGamepad(input);
        buttons[3].pressed = true;
        buttons[3].value = 1;
        readGamepad(input);
        assert.equal(consumeTearOff(), true, 'pressed again');
        assert.equal(input.throttle, 0, 'Y drives nothing');

        // The grid: Game polls only the Y edge (pollTearOffButton), which
        // writes no input and leaves the bumpers alone.
        buttons[3].pressed = false;
        buttons[3].value = 0;
        readGamepad(input);
        consumeTearOff();
        buttons[3].pressed = true;
        buttons[3].value = 1;
        buttons[7].pressed = true;
        buttons[7].value = 1;
        const before = { ...input };
        assert.equal(pollTearOffButton(), true);
        assert.deepEqual(input, before, 'the poll writes no input');
        assert.equal(consumeTearOff(), true, 'a press on the grid');
        pollTearOffButton();
        assert.equal(consumeTearOff(), false, 'held on the grid: once');
        // Still held at lights out: the first driving frame sees no new press.
        readGamepad(input);
        assert.equal(consumeTearOff(), false, 'held through lights out: no second request');
        assert.equal(input.throttle, 1, 'the triggers drive again');
    } finally {
        if (saved) {
            Object.defineProperty(globalThis, 'navigator', saved);
        } else {
            delete globalThis.navigator;
        }
    }
});

// ─── The overlay (Node side) ────────────────────────────────────────────────

check('overlay: hidden on a fresh film and dry, off or null; dirt and beads within caps and fill budgets', () => {
    const overlay = createVisorOverlay({ lowPower: true });
    const rig = null;
    const visor = createVisor({ seed: 33, lowPower: true });
    // A fresh film (0.05), a race grid's (0.10), and the floor itself draw nothing.
    for (const grid of [false, true]) {
        visor.reset(grid);
        visor.update(makeInput({ gradePath: false }), 1 / 60);
        for (const aspect of [812 / 375, 16 / 9, 4 / 3, 21 / 9]) {
            assert.equal(overlay.update(visor.output, rig, aspect), 0, `fresh film (dust ${visor.output.dust}) at ${aspect.toFixed(2)}`);
        }
    }
    visor.forceDirt(DIRT_REVEAL_FLOOR, 0.02, 0);
    assert.equal(overlay.update(visor.output, rig, 812 / 375), 0, 'at the floor');
    visor.forceDirt(0);
    visor.update(makeInput(), 1 / 60);
    assert.equal(overlay.update(visor.output, rig, 812 / 375), 0);
    assert.equal(overlay.object3D.visible, false, 'clean: no draw');
    assert.equal(overlay.object3D.renderOrder, 120);
    assert.equal(overlay.object3D.frustumCulled, false);
    const material = overlay.object3D.material;
    assert.equal(material.depthTest, false);
    assert.equal(material.depthWrite, false);

    visor.forceDirt(1, 1, 0.2);
    for (const aspect of [812 / 375, 16 / 9, 4 / 3, 21 / 9]) {
        const n = overlay.update(visor.output, rig, aspect);
        assert.ok(n > 0 && overlay.object3D.visible, `dirty at ${aspect.toFixed(2)}`);
        assert.ok(n <= VISOR_OVERLAY.maxSplats + VISOR_OVERLAY.maxSpecks);
        assert.ok(overlay.stats.dirtFill <= VISOR_OVERLAY.dirtFill + 1e-9, `dirt fill ${(overlay.stats.dirtFill * 100).toFixed(2)}%`);
    }
    run(visor, makeInput({ rain: 1, speed: 45, spray: 1 }), 8, 60);
    const n = overlay.update(visor.output, rig, 812 / 375);
    assert.ok(visor.output.dropCount > 0 && n > 0);
    assert.ok(overlay.stats.beadFill <= VISOR_OVERLAY.beadFill + 1e-9, `bead fill ${(overlay.stats.beadFill * 100).toFixed(2)}%`);
    assert.ok(n <= VISOR_OVERLAY.maxSplats + VISOR_OVERLAY.maxSpecks + BEADS.capLowPower + 1);
    console.log(`    lowPower overlay: ${n} sprites, dirt fill ${(overlay.stats.dirtFill * 100).toFixed(2)}%, bead fill ${(overlay.stats.beadFill * 100).toFixed(2)}%`);

    visor.setEnabled(false);
    visor.update(makeInput(), 1 / 60);
    assert.equal(overlay.update(visor.output, rig, 16 / 9), 0, 'effects off');
    assert.equal(overlay.update(null), 0, 'null hides');
    assert.equal(overlay.object3D.visible, false);

    const freed = [];
    const { geometry, atlas } = overlay.resources;
    for (const resource of [geometry, material, atlas]) {
        resource.addEventListener('dispose', () => freed.push(resource));
    }
    overlay.dispose();
    assert.equal(freed.length, 3, 'dispose frees the geometry, the material and the atlas');
});

check('overlay: a bead is a soft blot, its edge at least 0.4 of its radius wide, and never makes the picture behind it lighter', () => {
    const overlay = createVisorOverlay({ lowPower: true });
    const { atlas, material } = overlay.resources;
    // Cell 1 of the 64 × 32 atlas, from the middle of the bead to its edge (a radius is 15.5 texels).
    const { data, width } = atlas.image;
    const profile = Array.from({ length: 16 }, (_, i) => data[(16 * width + 48 + i) * 4] / 255);
    assert.ok(profile.every((value, i) => i === 0 || value <= profile[i - 1]) && profile[0] > 0.98 && profile[15] < 0.02, `${profile}`);
    /** Where the blot falls through `level`, in radii. */
    const reach = (level) => {
        const i = profile.findIndex((value) => value < level);
        return (i - 0.5 + (profile[i - 1] - level) / (profile[i - 1] - profile[i])) / 15.5;
    };
    const edge = reach(0.1) - reach(0.9);
    console.log(`    a bead's edge, 0.9 to 0.1 of its middle: ${edge.toFixed(2)} of its radius`);
    assert.ok(edge >= 0.4, `the edge takes ${edge.toFixed(2)} of the radius (the hard disc's took 0.18)`);
    // What is behind × (1 − alpha · (1 − colour)), with no colour over 1 under any sky: never over what is behind.
    assert.deepEqual([material.blending, material.blendEquation, material.blendSrc, material.blendDst],
        [THREE.CustomBlending, THREE.AddEquation, THREE.DstColorFactor, THREE.OneMinusSrcAlphaFactor]);
    assert.ok(material.fragmentShader.includes('gl_FragColor.rgb *= gl_FragColor.a;'), 'the colour arrives times its alpha');
    const visor = createVisor({ seed: 33, lowPower: true });
    run(visor, makeInput({ rain: 1, speed: 30, gradePath: false }), 6, 60);
    for (const level of [0.05, 0.6, 3]) {
        assert.ok(overlay.update(visor.output, { hemisphereSky: { r: level, g: level * 0.9, b: level * 1.1 }, hemisphereGround: { r: 0.02, g: 0.05, b: 0.01 } }, 812 / 375) > 0);
        for (const uniform of [material.uniforms.uSky, material.uniforms.uGround]) {
            const { r, g, b } = uniform.value;
            assert.ok(Math.max(r, g, b) <= 1 && Math.min(r, g, b) >= 0, `${r}, ${g}, ${b} under a sky of ${level}`);
        }
    }
    overlay.dispose();
});

check('overlay: a dirty film shows smears, bug splats and specks on every circuit and aspect; each kind on its own level', () => {
    const kindsOf = (overlay, n) => {
        const size = overlay.resources.geometry.getAttribute('aSize').array;
        const kinds = [0, 0, 0];
        for (let i = 0; i < n; i++) {
            const kind = size[i * 4 + 2];
            if (kind <= 2) kinds[kind]++;
        }
        return kinds;
    };
    const overlay = createVisorOverlay({ lowPower: true });
    for (const slug of ['monza', 'spa', 'monaco', 'silverstone', 'suzuka']) {
        const visor = createVisor({ circuit: { slug }, lowPower: true });
        for (const aspect of [812 / 375, 16 / 9, 4 / 3, 21 / 9]) {
            visor.forceDirt(1, 1, 0);
            const kinds = kindsOf(overlay, overlay.update(visor.output, null, aspect));
            assert.ok(kinds[0] >= 1 && kinds[1] >= 2 && kinds[2] >= 3, `${slug} at ${aspect.toFixed(2)}, D = 1: smears/bugs/specks ${kinds.join('/')}`);
            assert.ok(overlay.stats.dirtFill <= VISOR_OVERLAY.dirtFill + 1e-9, `dirt fill ${(overlay.stats.dirtFill * 100).toFixed(2)}%`);
            // Bugs at speed on a fresh film: bug splats only.
            visor.forceDirt(0.05, 0.3, 0);
            const bugs = kindsOf(overlay, overlay.update(visor.output, null, aspect));
            assert.ok(bugs[1] >= 1 && bugs[0] === 0 && bugs[2] === 0, `${slug} at ${aspect.toFixed(2)}, bugs only: ${bugs.join('/')}`);
            // Gravel dust: smears and specks, no bugs.
            visor.forceDirt(0.6, 0, 0);
            const dust = kindsOf(overlay, overlay.update(visor.output, null, aspect));
            assert.ok(dust[2] >= 1 && dust[1] === 0, `${slug} at ${aspect.toFixed(2)}, dust only: ${dust.join('/')}`);
        }
    }
    overlay.dispose();
});

check('overlay: a bead drawn once stays drawn while it lives; the visor keeps the overlay path under its bead fill', () => {
    // The visor's budget counts exactly the overlay's quad.
    const single = createVisor({ seed: 8, lowPower: true });
    const singleOverlay = createVisorOverlay({ lowPower: true });
    const still = makeInput({ gradePath: false, aspect: 812 / 375 });
    single.update(still, 1 / 60);
    single.injectDrop(0.3, 0.5, 0.03);
    single.update(still, 1 / 30);
    singleOverlay.update(single.output, null, 812 / 375);
    near(singleOverlay.stats.beadFill, beadSpriteArea(0.03, 0, 812 / 375), 1e-6, 'one resting bead');
    singleOverlay.dispose();

    // Beads stay in birth order when one goes (the overlay draws oldest first).
    const order = createVisor({ seed: 8 });
    const dry = makeInput();
    order.update(dry, 1 / 60);
    for (const x of [0.1, 0.2, 1.5, 0.4, 0.5]) order.injectDrop(x, 0.5, 0.02);
    order.update(dry, 1 / 60);
    const xs = Array.from({ length: order.output.dropCount }, (_, i) => Math.round(order.output.drops[i * DROP_STRIDE] * 100) / 100);
    assert.deepEqual(xs, [0.1, 0.2, 0.4, 0.5], 'the off-screen bead went, the rest kept their order');

    const cases = [[30, 45, 1], [60, 45, 1], [30, 20, 1], [30, 70, 0.5], [60, 0, 0], [144, 45, 1]];
    for (const [hz, speed, spray] of cases) {
        const visor = createVisor({ seed: 7, lowPower: true });
        const overlay = createVisorOverlay({ lowPower: true });
        const aspect = 812 / 375;
        const input = makeInput({ rain: 1, speed, spray, aspect, fovV: 60, gradePath: false });
        run(visor, input, 10, hz);
        let previous = null;
        let drawnSum = 0;
        let beadSum = 0;
        let worstArea = 0;
        const frames = hz * 8;
        for (let f = 0; f < frames; f++) {
            visor.update(input, 1 / hz);
            const out = visor.output;
            const n = overlay.update(out, null, aspect);
            // The overlay's quads for every bead this frame (streaked over the frame).
            let area = 0;
            for (let i = 0; i < out.dropCount; i++) {
                const o = i * DROP_STRIDE;
                area += (4 * (out.drops[o + 2] + BEADS.margin) * (out.drops[o + 3] + BEADS.margin)) / aspect;
            }
            worstArea = Math.max(worstArea, area);
            assert.ok(overlay.stats.beadFill <= VISOR_OVERLAY.beadFill + 1e-9);
            // Beads by position (a bead that did not move this frame).
            const center = overlay.resources.geometry.getAttribute('aCenterDir').array;
            const size = overlay.resources.geometry.getAttribute('aSize').array;
            const drawn = new Set();
            for (let i = 0; i < n; i++) {
                if (size[i * 4 + 2] === 3) drawn.add(`${center[i * 4]},${center[i * 4 + 1]}`);
            }
            const alive = new Set();
            for (let i = 0; i < out.dropCount; i++) {
                const o = i * DROP_STRIDE;
                if (out.drops[o + 6] < 0.5 && out.drops[o + 7] * VISOR_OVERLAY.beadAlpha >= VISOR_OVERLAY.minAlpha) {
                    alive.add(`${Math.fround(out.drops[o] * 2 - 1)},${Math.fround(out.drops[o + 1] * 2 - 1)}`);
                }
            }
            if (previous !== null) {
                for (const key of previous) {
                    assert.ok(!alive.has(key) || drawn.has(key), `${hz} Hz, v ${speed}: a resting bead drawn last frame dropped out at frame ${f}`);
                }
            }
            previous = drawn;
            drawnSum += drawn.size;
            beadSum += alive.size;
        }
        console.log(`    overlay beads ${hz} Hz v ${speed} spray ${spray}: ${(beadSum / frames).toFixed(1)} alive, ${(drawnSum / frames).toFixed(1)} drawn, sprite area ≤ ${(worstArea * 100).toFixed(2)}%`);
        assert.ok(drawnSum >= beadSum * 0.99, `${hz} Hz v ${speed}: the overlay drew ${drawnSum} of ${beadSum} bead-frames`);
        assert.ok(worstArea <= BEADS.overlayFill * 1.02, `${hz} Hz v ${speed}: the beads' sprites reached ${(worstArea * 100).toFixed(2)}% of the screen`);
        overlay.dispose();
    }
});

check("overlay: during a peel the old film's dirt slides left; the edge strip sweeps across (desktop paths only)", () => {
    for (const lowPower of [false, true]) {
        const overlay = createVisorOverlay({ lowPower });
        const visor = createVisor({ seed: 34, lowPower });
        visor.forceDirt(1, 1, 0);
        visor.update(makeInput(), 1 / 60);
        overlay.update(visor.output, null, 16 / 9);
        const first = overlay.resources.geometry.getAttribute('aCenterDir').array[0];
        visor.requestTearOff();
        let during = null;
        let edges = 0;
        run(visor, makeInput(), 1, 60, () => {
            if (visor.output.peel >= 0) {
                const n = overlay.update(visor.output, null, 16 / 9);
                const kinds = overlay.resources.geometry.getAttribute('aSize').array;
                for (let i = 0; i < n; i++) if (kinds[i * 4 + 2] === 5) edges++;
                if (visor.output.peel > 0.5 && during === null) {
                    during = overlay.resources.geometry.getAttribute('aCenterDir').array[0];
                }
            }
        });
        assert.ok(during !== null && during < first, 'the marks slide left');
        assert.equal(edges > 0, !lowPower, `edge strip ${lowPower ? 'off on phones' : 'drawn'} (${edges} frames)`);
        visor.update(makeInput(), 1 / 60);
        overlay.update(visor.output, null, 16 / 9);
        assert.equal(overlay.stats.count, 0, 'the new film is clean');
        overlay.dispose();
    }
});

// ─── Cost ───────────────────────────────────────────────────────────────────

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    check(`update + rasterizeWater + overlay allocate nothing on TurboFan over 10k frames (median ${clean.toFixed(2)} B/frame; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the visor frame allocates ${clean.toFixed(1)} B/frame`);
    });
}

/** A fixed arithmetic loop timed next to each round: how busy the machine is right then. */
const referenceBuffer = new Float64Array(4096);
/**
 * referenceCost() on the machine the CPU budgets were set on, idle (ms;
 * 10.4–10.9 measured on 2026-09-25 with the desktop visor at 57–60 µs
 * load-scaled): a round's wall time over its reference's, times this, is the
 * round's cost on that machine.
 */
const REFERENCE_IDLE_MS = 10.6;

/**
 * Wall time (ms, performance.now: CPU time ticks at ~16 ms on Windows, too
 * coarse for ~10 ms) of a fixed loop of the visor's kind of work
 * (typed-array reads and writes, sqrt).
 *
 * @returns {number}
 */
function referenceCost() {
    const start = performance.now();
    let acc = 0;
    for (let pass = 0; pass < 1500; pass++) {
        for (let i = 0; i < referenceBuffer.length; i++) {
            const x = referenceBuffer[i] + i * 0.5;
            acc += Math.sqrt(x * x + 1);
            referenceBuffer[i] = acc * 1e-12;
        }
    }

    return performance.now() - start;
}

/**
 * CPU time per frame (ms) of the visor on its heaviest path: desktop update
 * plus the water raster, or lowPower update plus the overlay (its fill
 * budget in force). 8 rounds, each ≥ ~0.1 s since Windows counts CPU time
 * in ~16 ms ticks: the process CPU time per frame (other work on the machine
 * inflates wall time more than this), and the wall time per frame with the
 * reference loop's wall time just before it.
 *
 * @param {boolean} lowPower
 * @returns {{rounds: Array<{cost: number, wall: number, reference: number}>, beads: number}}
 */
function frameCost(lowPower) {
    const visor = createVisor({ track: SYNTH.track, planSpeeds: PLAN, lowPower, seed: 35 });
    const input = makeInput({ rain: 1, spray: 1, speed: 30, trackIndex: 10, gradePath: !lowPower });
    const W = 160;
    const u8 = new Uint8Array(W * 90 * 4);
    const overlay = lowPower ? createVisorOverlay({ lowPower }) : null;
    run(visor, input, 20, 60);
    const rounds = [];
    for (let round = 0; round < 8; round++) {
        const reference = referenceCost();
        const frames = lowPower ? 10000 : 3000;
        const wallStart = performance.now();
        const start = process.cpuUsage();
        for (let i = 0; i < frames; i++) {
            input.speed = 30 + 40 * ((i % 300) / 300);
            input.onKerb = i % 97 < 3;
            visor.update(input, 1 / 60);
            if (lowPower) {
                overlay.update(visor.output, null, 812 / 375);
            } else if (visor.output.dropsChanged) {
                rasterizeWater(u8, W, 90, 16 / 9, visor.output);
            }
        }
        const used = process.cpuUsage(start);
        const wall = (performance.now() - wallStart) / frames;
        rounds.push({ cost: (used.user + used.system) / 1000 / frames, wall, reference });
    }
    overlay?.dispose();

    return { rounds, beads: visor.output.dropCount };
}

check('CPU: update + water raster < 0.1 ms on desktop (wet, full spray); update + overlay < 0.05 ms on lowPower', () => {
    // A saturated machine (Blender builds, other agents) slows even CPU time
    // through shared cores; an idle one passes at once (≈ 45 and 8–12 µs).
    // A tier passes on its best round of CPU time, or on its best round of
    // wall time scaled by how much slower the reference loop ran just
    // before it than its quickest run in this process (a burst of load
    // during a round then does not fail it), or on its best round's wall
    // time as a share of the reference loop's in the same round, against
    // the share the budget is on the machine it was set on (sustained load
    // slows both loops alike, so the share holds where the in-process
    // quickest does not: 163 µs load-scaled with other agents busy, final
    // review 2026-09-25); up to 3 attempts. All three numbers are printed.
    const lines = [];
    const all = [];
    const tiers = [false, true].map((lowPower) => ({ lowPower, limit: lowPower ? 0.05 : 0.1, rounds: [], beads: 0 }));
    const verdict = (tier) => {
        const quickest = Math.min(...all.map((round) => round.reference));
        const raw = Math.min(...tier.rounds.map((round) => round.cost));
        const scaled = Math.min(...tier.rounds.map((round) => round.wall * (quickest / Math.max(round.reference, 1e-9))));
        const ratio = Math.min(...tier.rounds.map((round) => round.wall / Math.max(round.reference, 1e-9)));
        return { raw, scaled, ratio, pass: raw < tier.limit || scaled < tier.limit || ratio < tier.limit / REFERENCE_IDLE_MS };
    };
    for (const tier of tiers) {
        for (let attempt = 1; ; attempt++) {
            const { rounds, beads } = frameCost(tier.lowPower);
            tier.rounds.push(...rounds);
            tier.beads = beads;
            all.push(...rounds);
            if (verdict(tier).pass || attempt >= 3) break;
        }
    }
    for (const tier of tiers) {
        const { raw, scaled, ratio, pass } = verdict(tier);
        lines.push(`${tier.lowPower ? 'lowPower' : 'desktop'} ${(raw * 1000).toFixed(1)} µs raw, ${(scaled * 1000).toFixed(1)} µs load-scaled, ${(ratio * 1e6).toFixed(1)} ppm of the reference (${tier.beads} beads)`);
        assert.ok(pass, `over budget (${(tier.limit * 1000).toFixed(0)} µs): ${lines.join('; ')}`);
    }
    console.log(`    per frame: ${lines.join('; ')}`);
});

// ─── GPU: the overlay compiles and only darkens by dirt ─────────────────────

const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { createVisor } from '/game/visor.js';
import { createVisorOverlay, VISOR_OVERLAY } from '/game/visorOverlay.js';

try {
    const W = 160, H = 90;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0.5, 0.5, 0.5);
    const camera = new THREE.PerspectiveCamera(46.7, W / H, 0.1, 10);
    scene.add(camera);
    const overlay = createVisorOverlay({ lowPower: true });
    camera.add(overlay.object3D);
    const input = { speed: 0, offSurface: null, onKerb: false, throttle: 0, brake: 0, gLat: 0, wheelAngle: 0, trackIndex: null, draft: 0, rain: 0, tunnel: false, night: false, onboard: true, replay: false, launch: false, recovering: false, finished: false, aspect: W / H, fovV: 46.7, renderScale: 1, gradePath: false };
    const visor = createVisor({ seed: 5, lowPower: true });
    const read = () => { const gl = renderer.getContext(); const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };

    visor.forceDirt(0); visor.update(input, 1 / 60); overlay.update(visor.output, null, W / H);
    renderer.render(scene, camera);
    const clean = read();
    let flat = true;
    for (let i = 0; i < clean.length; i += 4) if (Math.abs(clean[i] - clean[0]) > 1) flat = false;
    record('clean visor: nothing drawn', flat && overlay.object3D.visible === false);

    visor.forceDirt(1, 1, 0); visor.update(input, 1 / 60);
    const count = overlay.update(visor.output, null, W / H);
    renderer.render(scene, camera);
    const dirty = read();
    let darker = 0, brighter = 0, maxDrop = 0;
    for (let i = 0; i < dirty.length; i += 4) {
        const d = clean[i] - dirty[i];
        if (d > 1) darker++;
        if (d < -1) brighter++;
        maxDrop = Math.max(maxDrop, d / clean[i]);
    }
    record('dirt darkens some pixels (' + count + ' sprites, ' + darker + ' px)', darker > 20, darker);
    record('dirt never brightens', brighter === 0, brighter);
    record('dirt darkens by at most dirtAlpha (' + maxDrop.toFixed(3) + ')', maxDrop <= VISOR_OVERLAY.dirtAlpha + 0.02, maxDrop);
    record('shader compiled', renderer.info.programs.length >= 1, renderer.info.programs.length);

    visor.forceDirt(0); visor.injectDrop(0.5, 0.5, 0.05); visor.update(input, 1 / 60);
    const rig = { hemisphereSky: new THREE.Color(1.0, 1.0, 1.0), hemisphereGround: new THREE.Color(0, 0, 0) };
    overlay.update(visor.output, rig, W / H);
    renderer.render(scene, camera);
    const bead = read();
    const at = (x, y) => bead[(y * W + x) * 4];
    const cx = W / 2, cy = H / 2;
    record('bead: the upper half shows the (dark) ground', at(cx, cy + 2) < clean[0] - 2, at(cx, cy + 2));
    record('bead: the lower half shows the (bright) sky, as light as what is behind it and no lighter', at(cx, cy - 2) > at(cx, cy + 2) + 2 && at(cx, cy - 2) <= clean[0] + 1, at(cx, cy - 2));
    let lightened = 0;
    for (let i = 0; i < bead.length; i++) if (bead[i] > clean[i] + 1) lightened++;
    record('bead: no pixel is lighter than without it', lightened === 0, lightened);
    record('bead: outside it nothing changes', Math.abs(at(4, 4) - clean[0]) <= 1, at(4, 4));

    // The game's output: NeutralToneMapping and sRGB, a night sky and a day
    // road. A visor with no bead on it (dt 0 frames: nothing else moves).
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 0.88;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const dry = createVisor({ seed: 6, lowPower: true });
    for (const [name, level] of [['night sky', 0.006], ['day road', 0.15], ['day sky', 0.8]]) {
        scene.background = new THREE.Color(level, level, level);
        dry.forceDirt(0); overlay.update(dry.output, null, W / H);
        renderer.render(scene, camera);
        const base = read();
        dry.forceDirt(1, 1, 0.2); overlay.update(dry.output, null, W / H);
        renderer.render(scene, camera);
        const dirty2 = read();
        let lifted = 0;
        let darkened = 0;
        for (let i = 0; i < dirty2.length; i += 4) {
            for (let c = 0; c < 3; c++) {
                if (dirty2[i + c] > base[i + c]) lifted++;
            }
            if (dirty2[i] < base[i]) darkened++;
        }
        record('tone-mapped ' + name + ' (' + base[0] + '/255): dirt never lifts a channel', lifted === 0, lifted);
        if (level > 0.1) record('tone-mapped ' + name + ': dirt darkens (' + darkened + ' px)', darkened > 20, darkened);
    }
    overlay.dispose();
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'visor overlay', module: GPU_MODULE, minChecks: 13 });
if (gpu.skipped) {
    console.log('  (GPU checks skipped)');
} else {
    checks += gpu.passed;
}

/**
 * The per-frame work as Game drives it on the heaviest path, for the
 * allocation probe: a wet desktop visor on the synthetic track at varying
 * speed with kerbs, tear-offs every 5 s, the water raster and the lowPower
 * overlay.
 *
 * @param {boolean} leak Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    // The probe child runs before the module's constants exist: build its own track.
    const synth = syntheticTrack();
    const plan = speedPlanFor(synth.track, 1);
    const visor = createVisor({ track: synth.track, planSpeeds: plan, seed: 36 });
    const phone = createVisor({ track: synth.track, planSpeeds: plan, lowPower: true, seed: 37 });
    const overlay = createVisorOverlay({ lowPower: true });
    const rig = { hemisphereSky: new THREE.Color(0.23, 0.24, 0.26), hemisphereGround: new THREE.Color(0.02, 0.05, 0.01) };
    const wheels = new Int8Array(4);
    const input = makeInput({ rain: 1, spray: 0.6, throttle: 1, speed: 40, wheelSurface: wheels });
    // The phone draws through the overlay: its fill budget is in force.
    const phoneInput = makeInput({ rain: 1, spray: 0.6, throttle: 1, speed: 40, aspect: 812 / 375, fovV: 60, gradePath: false, wheelsOff: 0 });
    const W = 160;
    const u8 = new Uint8Array(W * 90 * 4);
    const kept = new Array(64).fill(null);
    visor.forceDirt(0.6);

    return (i) => {
        input.speed = 20 + 50 * ((i % 600) / 600);
        input.onKerb = i % 150 < 4;
        input.trackIndex = i % synth.track.count;
        input.rain = (i >> 11) % 2 === 0 ? 1 : 0;
        // Wheels over the edge now and then, on every surface.
        wheels[0] = i % 97 < 6 ? (i >> 7) % 5 : 0;
        // A grid start every 4000 frames: requests on it, lights out.
        input.launch = i % 4000 < 200;
        input.launchBiteEta = input.launch ? 1.7 - (i % 4000) / 60 : Infinity;
        phoneInput.speed = input.speed;
        phoneInput.onKerb = input.onKerb;
        phoneInput.rain = input.rain;
        phoneInput.wheelsOff = wheels[0] > 1 ? 1 : 0;
        if (i % 300 === 0 || i % 4000 === 50) {
            visor.requestTearOff();
            phone.requestTearOff();
        }
        if (i % 2000 === 0) {
            visor.forceDirt(0.7, 0.2, 0.1);
            phone.forceDirt(0.6, 0.3, 0.05);
        }
        visor.update(input, 1 / 60);
        if (visor.output.dropsChanged) rasterizeWater(u8, W, 90, 16 / 9, visor.output);
        phone.update(phoneInput, 1 / 60);
        overlay.update(phone.output, rig, 812 / 375);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

console.log(`\nVisor: ${checks} checks passed.`);
