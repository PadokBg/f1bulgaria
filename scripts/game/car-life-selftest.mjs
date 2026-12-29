/**
 * Car life (living cockpit CHASSIS, car spec CL F1/F2): carLife.js on its
 * own and through car.js updateCarRig.
 *
 * - Buzz: the world horizon's RMS at 1080p / 55.3° vertical (after the head
 *   takes BUZZ_HEAD_ISOLATION back out) is 0.2–0.45 px at 11 000 rpm
 *   parked and ≤ 0.12 px at 60 m/s; 30 and 60 Hz agree within 10%.
 * - Torque roll: a 0.15 s blip 8800 → 11 000 rpm peaks at 0.06–0.12° and is
 *   under 5% of its peak 1.2 s after the blip, at 30/60/144 Hz; rising revs
 *   roll the car to the driver's left.
 * - Launch, on the real sim's pedal ramp (an in-memory race on Monza's grid,
 *   read only): nose-up peak 0.42–0.55° 30–90 ms after the gLong edge, the
 *   30/60/144 Hz peaks within 5%, settled at the edge + 0.6 s; a ~3 mm
 *   heave dip on the edge.
 * - Upshift kicks into 2nd–6th only, never into 7th/8th, never within 0.4 s
 *   of a snap or a recovery release; a snap and dt ≥ 0.25 zero the springs.
 * - motionScale 0 gives exact zeros; car.js with dyn.life at scale 0 and
 *   without dyn.life reproduce scripts/game/fixtures/car-rig-baseline.json
 *   (its recipe: fixtures/car-rig-baseline-drive.mjs).
 * - advanceLife, gridRevsInto and updateCarRig with dyn.life allocate
 *   nothing per frame.
 * - Ultra U2 raceLife outputs: heroes (the two nearest rivals ahead and on
 *   screen within 150 m; a newcomer needs to be 15% nearer and the seat
 *   held 1 s; weights ease 0.3 s in, 0.5 s out, the same at 30/60/144 Hz;
 *   the emitters learn them), rigid car boxes (world → unit box from the
 *   descriptors' bounds, floor +1 cm, 3 cm inflation, the UV rect, rigidity
 *   1 − |Δv|/max(v_eye, 10); onboard only), the heroes' haze plumes (on the
 *   grid from carLife's revs, culled past 45 m and outside the cockpit
 *   view), the wet lamp emitters (the mean alone, never the pattern; from the
 *   first frames of a replay too; step 7 W7: a red the flash meter does not
 *   count as saturated, and only for an eye the lamp shines at) and the spray
 *   glow; all inert without visualsV2; raceLife.frame with every output on
 *   allocates nothing.
 * - F-1, V8 element kinds (a child with --allow-natives-syntax): every
 *   vector of the procedural and the P26 descriptors is a packed double (or
 *   small-integer) array, and raceLife reads descriptor points by
 *   component, never through three's Vector3.fromArray, so three's Matrix4
 *   elements stay PACKED_DOUBLE through every raceLife output, even on
 *   descriptors whose points are generic arrays.
 *
 *   node scripts/game/car-life-selftest.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { buildCar, updateCarRig } from '../../resources/js/game/car.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import {
    EMITTER_FLOATS, EMITTER_KIND, HAZE_PLUMES, HAZE_SLOT_FLOATS, HEROES, RIGID_BOX, SMEAR_RED, SPRAY_TOP, createRaceLife,
} from '../../resources/js/game/raceLife.js';
import {
    BUZZ_HEAD_ISOLATION,
    LIFE,
    LIFE_IN,
    LIFE_OUT,
    LIFE_REDLINE_RPM,
    advanceLife,
    createLife,
    createLifeState,
    gridRevs,
    gridRevsInto,
    resetLife,
} from '../../resources/js/game/carLife.js';
import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { createRace } from '../../resources/js/game/race.js';
import { createRaceWear } from '../../resources/js/game/raceWear.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { baselineDrive } from './fixtures/car-rig-baseline-drive.mjs';
import { P26_BOUNDS, P26_LAMP_CENTROIDS, P26_LAMP_HALF_SIZES } from './fixtures/p26-measured.mjs';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { FLASH_RULES } from './lib/flash-meter.mjs';

const DEG = 180 / Math.PI;
/** 1080p at 55.3° vertical (86° horizontal at 16:9): pixels per radian at the centre. */
const PX_PER_RAD = 540 / Math.tan((55.3 / 2) * (Math.PI / 180));
/** RMS of x over a 1920 px row (for the roll's share of the horizon's motion). */
const ROW_RMS_PX = Math.sqrt((960 * 960) / 3);
/** Share of the body buzz the world keeps once the head takes its part out. */
const WORLD_SHARE = 1 - BUZZ_HEAD_ISOLATION;
/** A double boxed on the young heap (V8, pointer compression). */
const BOXED_DOUBLE = 16;
const RATES = [30, 60, 144];

/**
 * The P26 car's descriptors (the shipped contract, with the LOD0 centroids
 * and box of fixtures/p26-measured.mjs), to put on a procedural
 * rig: raceLife reads only the descriptors. `asTemplate`: the centroids
 * and the box in the forms carModel's template hands car.js (Maps of
 * {position, halfSize}, a THREE.Box3), so the element-kind check sees every
 * input form padokDescriptors copies.
 */
function p26Descriptors(asTemplate = false) {
    if (!asTemplate) {
        return { ...padokDescriptors(PADOK_CAR_CONTRACT, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS }), tyreMaterials: null };
    }
    const centroids = new Map(Object.entries(P26_LAMP_CENTROIDS).map(([id, position]) => [Number(id), { position: Float64Array.from(position), halfSize: P26_LAMP_HALF_SIZES[id] }]));
    const bounds = new THREE.Box3(new THREE.Vector3(...P26_BOUNDS.min), new THREE.Vector3(...P26_BOUNDS.max));
    return { ...padokDescriptors(PADOK_CAR_CONTRACT, centroids, { bounds }), tyreMaterials: null };
}

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(allocationFrame(process.argv[3]));
    process.exit(0);
}

// The element-kind probe's child process (node --allow-natives-syntax).
const ELEMENTS_KIND_FLAG = '--elements-kind-probe';
if (process.argv[2] === ELEMENTS_KIND_FLAG) {
    console.log(JSON.stringify(elementsKindProbe(process.argv[3])));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** One frame of a bare life state (its inputs in the LIFE_IN slots). */
function advance(s, life, dt, speed = 0, gLong = 0, throttle = 0, spin = 0) {
    s[LIFE_IN.DT] = dt;
    s[LIFE_IN.SPEED] = speed;
    s[LIFE_IN.G_LONG] = gLong;
    s[LIFE_IN.THROTTLE] = throttle;
    s[LIFE_IN.SPIN] = spin;
    advanceLife(s, life);
}

// ── F1: buzz ─────────────────────────────────────────────────────────────
/** RMS of the world horizon's vertical motion (px): pitch at the centre plus roll across the row. */
function horizonRms(hz, speed, rpm, seconds = 60, seed = 11) {
    const s = createLifeState(seed);
    const life = createLife(seed);
    life.rpm = rpm;
    let pitch = 0;
    let roll = 0;
    const frames = Math.round(seconds * hz);
    for (let i = 0; i < frames; i++) {
        advance(s, life, 1 / hz, speed);
        pitch += s[LIFE_OUT.BUZZ_PITCH] ** 2;
        roll += s[LIFE_OUT.BUZZ_ROLL] ** 2;
    }
    const pitchPx = Math.sqrt(pitch / frames) * PX_PER_RAD * WORLD_SHARE;
    const rollPx = Math.sqrt(roll / frames) * ROW_RMS_PX * WORLD_SHARE;
    return Math.hypot(pitchPx, rollPx);
}

check('F1 buzz: the horizon RMS at 1080p is 0.2–0.45 px parked at 11 000 rpm and ≤ 0.12 px at 60 m/s; 30 and 60 Hz within 10%', () => {
    const parked60 = horizonRms(60, 0, 11000);
    const parked30 = horizonRms(30, 0, 11000);
    const moving60 = horizonRms(60, 60, 11000);
    const moving30 = horizonRms(30, 60, 11000);
    console.log(`  parked ${parked60.toFixed(3)} px (30 Hz ${parked30.toFixed(3)}), 60 m/s ${moving60.toFixed(3)} px (30 Hz ${moving30.toFixed(3)})`);
    assert.ok(parked60 >= 0.2 && parked60 <= 0.45, `parked ${parked60.toFixed(3)} px`);
    assert.ok(moving60 <= 0.12, `60 m/s ${moving60.toFixed(3)} px`);
    assert.ok(Math.abs(parked30 / parked60 - 1) < 0.1, `30 vs 60 Hz parked: ${parked30.toFixed(3)} vs ${parked60.toFixed(3)}`);
    assert.ok(Math.abs(moving30 / moving60 - 1) < 0.1, `30 vs 60 Hz at speed: ${moving30.toFixed(3)} vs ${moving60.toFixed(3)}`);
});

check('F1 buzz: RMS 0.030° pitch, 0.035° roll, 0.35 mm lift at amplitude 1; the column 0.12°; the seeds decorrelate', () => {
    const s = createLifeState(5);
    const life = createLife(5);
    life.rpm = LIFE_REDLINE_RPM; // amplitude 1 parked
    const sum = { pitch: 0, roll: 0, lift: 0, column: 0 };
    const frames = 60 * 120;
    const other = createLifeState(6);
    let cross = 0;
    for (let i = 0; i < frames; i++) {
        advance(s, life, 1 / 60);
        advance(other, life, 1 / 60);
        sum.pitch += s[LIFE_OUT.BUZZ_PITCH] ** 2;
        sum.roll += s[LIFE_OUT.BUZZ_ROLL] ** 2;
        sum.lift += s[LIFE_OUT.BUZZ_LIFT] ** 2;
        sum.column += s[LIFE_OUT.COLUMN] ** 2;
        cross += s[LIFE_OUT.BUZZ_PITCH] * other[LIFE_OUT.BUZZ_PITCH];
    }
    const rms = key => Math.sqrt(sum[key] / frames);
    const near = (value, target, what) => assert.ok(Math.abs(value / target - 1) < 0.08, `${what}: ${value} vs ${target}`);
    near(rms('pitch'), LIFE.buzz.pitch, 'pitch');
    near(rms('roll'), LIFE.buzz.roll, 'roll');
    near(rms('lift'), LIFE.buzz.lift, 'lift');
    near(rms('column'), LIFE.column.rms, 'column');
    const correlation = cross / frames / (rms('pitch') ** 2);
    assert.ok(Math.abs(correlation) < 0.1, `two rigs buzz independently (correlation ${correlation.toFixed(3)})`);
});

// ── F1: torque roll ──────────────────────────────────────────────────────
/** A blip 8800 → 11 000 rpm over riseS, held: the peak |roll| and the largest |roll| from 1.2 s on. */
function blip(hz, riseS = 0.15) {
    const s = createLifeState(7);
    const life = createLife(7);
    life.rpm = 8800;
    for (let i = 0; i < hz; i++) advance(s, life, 1 / hz);
    let peak = 0;
    let peakSigned = 0;
    let after = 0;
    for (let t = 0, i = 0; t < 2.5; i++) {
        t = (i + 1) / hz;
        life.rpm = t < riseS ? 8800 + (2200 * t) / riseS : 11000;
        advance(s, life, 1 / hz);
        const roll = s[LIFE_OUT.TORQUE_ROLL];
        if (t < 1.2) {
            if (Math.abs(roll) > peak) {
                peak = Math.abs(roll);
                peakSigned = roll;
            }
        } else {
            after = Math.max(after, Math.abs(roll));
        }
    }
    return { peak: peak * DEG, sign: Math.sign(peakSigned), after: after / peak };
}

check('F1 torque roll: a 0.15 s blip 8800 → 11 000 rpm peaks at 0.06–0.12° and is under 5% of it after 1.2 s, at 30/60/144 Hz', () => {
    const runs = RATES.map(hz => blip(hz));
    console.log(`  ${runs.map((run, i) => `${RATES[i]} Hz ${run.peak.toFixed(4)}° (${(run.after * 100).toFixed(2)}% after 1.2 s)`).join(', ')}`);
    for (const run of runs) {
        assert.ok(run.peak >= 0.06 && run.peak <= 0.12, `peak ${run.peak}°`);
        assert.ok(run.after < 0.05, `${(run.after * 100).toFixed(2)}% of the peak after 1.2 s`);
        assert.equal(run.sign, -1, 'rising revs roll the car to the driver\'s left (rotation.z < 0)');
    }
    assert.ok(Math.max(...runs.map(run => run.peak)) / Math.min(...runs.map(run => run.peak)) < 1.05, 'the frame rates agree');
});

check('F1 torque roll: a start light (+350 rpm) twitches 0.05–0.07°; the cap holds; it fades out by 12 m/s', () => {
    const s = createLifeState(7);
    const life = createLife(7);
    life.rpm = 9150;
    for (let i = 0; i < 60; i++) advance(s, life, 1 / 60);
    life.rpm = 9500;
    let peak = 0;
    for (let i = 0; i < 60; i++) {
        advance(s, life, 1 / 60);
        peak = Math.max(peak, Math.abs(s[LIFE_OUT.TORQUE_ROLL]));
    }
    console.log(`  one light: ${(peak * DEG).toFixed(4)}°`);
    assert.ok(peak * DEG >= 0.05 && peak * DEG <= 0.07, `${peak * DEG}°`);
    // A violent rev storm stays under the cap; at 12 m/s nothing is left.
    let worst = 0;
    for (let i = 0; i < 600; i++) {
        life.rpm = 6000 + 6000 * (i % 20 < 10 ? 1 : 0);
        advance(s, life, 1 / 60);
        worst = Math.max(worst, Math.abs(s[LIFE_OUT.TORQUE_ROLL]));
    }
    assert.ok(worst <= LIFE.torqueRoll.cap + 1e-12, `${worst * DEG}°`);
    for (let i = 0; i < 60; i++) {
        life.rpm = 6000 + 6000 * (i % 20 < 10 ? 1 : 0);
        advance(s, life, 1 / 60, 12);
        assert.ok(s[LIFE_OUT.TORQUE_ROLL] === 0, 'no torque roll at 12 m/s');
    }
});

// ── F2: launch on the real sim's pedal ramp ──────────────────────────────
const monza = JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8'));

/**
 * The player's launch from the grid through updateCarRig at a frame rate:
 * the sim steps at 120 Hz (full throttle), each frame reads its latest state
 * as Game does (out.ax, the ramped pedal). Returns the nose-up pose without
 * the noise (the quasi-static pitch plus the spring), in degrees.
 */
function launch(hz) {
    const race = createRace(createSimFromData(monza));
    const sim = race.player;
    const rig = buildCar();
    const life = createLife(3);
    const surface = { height: 0, gradient: 0, bank: 0 };
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0, lockF: 0, lockR: 0, spin: 0, life };
    const input = { steer: 0, throttle: 0, brake: 0 };
    life.rpm = 10500;
    const frame = () => {
        const state = sim.state;
        dyn.gLong = state.out?.ax ?? 0;
        dyn.throttle = state.throttlePedal;
        dyn.brake = state.brakePedal;
        updateCarRig(rig, state, surface, 1 / hz, dyn);
    };
    // Parked on the grid for a second (armed), then full throttle.
    for (let i = 0; i < hz; i++) frame();
    input.throttle = 1;
    let simTime = 0;
    let t = 0;
    const trace = [];
    let edgeAt = null;
    let dip = 0;
    for (let i = 0; t < 1.5; i++) {
        t = (i + 1) / hz;
        while (simTime + FIXED_DT <= t + 1e-9) {
            sim.tick(input);
            simTime += FIXED_DT;
        }
        const launches = rig._dyn.lifeState ? rig._dyn.lifeState[LIFE_OUT.LAUNCHES] : 0;
        frame();
        const state = rig._dyn.lifeState;
        if (edgeAt === null && state[LIFE_OUT.LAUNCHES] > launches) {
            edgeAt = t - state[LIFE_OUT.SINCE_LAUNCH];
        }
        const noseUp = -(rig._dyn.pitch + state[LIFE_OUT.SPRING_PITCH]) * DEG;
        trace.push([t, noseUp, -rig._dyn.pitch * DEG]);
        dip = Math.min(dip, state[LIFE_OUT.HEAVE]);
    }
    assert.ok(edgeAt !== null, `${hz} Hz: the launch edge fired`);
    let peak = -Infinity;
    let peakAt = 0;
    for (const [time, noseUp] of trace) {
        if (noseUp > peak) {
            peak = noseUp;
            peakAt = time - edgeAt;
        }
    }
    const at = time => trace.reduce((best, row) => (Math.abs(row[0] - time) < Math.abs(best[0] - time) ? row : best));
    const settled = at(edgeAt + 0.6);
    return { hz, edgeAt, peak, peakAt, settled: settled[1], steady: trace.at(-1)[2], dip };
}

check('F2 launch (sim pedal ramp): nose-up 0.42–0.55° 30–90 ms after the edge, 30/60/144 Hz within 5%, settled by +0.6 s, a ~3 mm heave dip', () => {
    const runs = RATES.map(launch);
    console.log(`  ${runs.map(run => `${run.hz} Hz: ${run.peak.toFixed(3)}° at +${Math.round(run.peakAt * 1000)} ms (edge ${run.edgeAt.toFixed(3)} s), +0.6 s ${run.settled.toFixed(3)}° vs ${run.steady.toFixed(3)}°, dip ${(run.dip * 1000).toFixed(2)} mm`).join('; ')}`);
    for (const run of runs) {
        assert.ok(run.peak >= 0.42 && run.peak <= 0.55, `${run.hz} Hz peak ${run.peak}°`);
        assert.ok(run.peakAt >= 0.03 && run.peakAt <= 0.09, `${run.hz} Hz peak ${run.peakAt * 1000} ms after the edge`);
        assert.ok(Math.abs(run.settled / run.steady - 1) < 0.05, `${run.hz} Hz: ${run.settled}° at +0.6 s vs ${run.steady}°`);
        assert.ok(run.dip <= -0.0027 && run.dip >= -0.0033, `${run.hz} Hz heave dip ${run.dip * 1000} mm`);
    }
    const peaks = runs.map(run => run.peak);
    assert.ok(Math.max(...peaks) / Math.min(...peaks) < 1.05, `peaks ${peaks.map(p => p.toFixed(3)).join('/')}`);
});

check('F2 launch: once per standing start; it re-arms after 0.5 s at rest', () => {
    const s = createLifeState(1);
    const life = createLife(1);
    for (let i = 0; i < 60; i++) advance(s, life, 1 / 60);
    advance(s, life, 1 / 60, 0.5, 8, 1);
    assert.equal(s[LIFE_OUT.LAUNCHES], 1);
    advance(s, life, 1 / 60, 1, 5, 1);
    advance(s, life, 1 / 60, 1.5, 9, 1);
    assert.equal(s[LIFE_OUT.LAUNCHES], 1, 'no second edge while rolling');
    for (let i = 0; i < 20; i++) advance(s, life, 1 / 60, 0.2, 0, 0);
    advance(s, life, 1 / 60, 0.2, 8, 1);
    assert.equal(s[LIFE_OUT.LAUNCHES], 1, 'not re-armed after 0.33 s');
    for (let i = 0; i < 40; i++) advance(s, life, 1 / 60, 0.2, 0, 0);
    advance(s, life, 1 / 60, 0.2, 8, 1);
    assert.equal(s[LIFE_OUT.LAUNCHES], 2, 're-armed after 0.5 s');
    for (let i = 0; i < 60; i++) advance(s, life, 1 / 60, 3, 8, 1);
    for (let i = 0; i < 60; i++) advance(s, life, 1 / 60, 0.2, 0, 0);
    advance(s, life, 1 / 60, 5, 8, 1);
    assert.equal(s[LIFE_OUT.LAUNCHES], 2, 'not above 4 m/s');
});

// ── F2: shift kicks ──────────────────────────────────────────────────────
/** The largest nose-down spring pitch (rad) within 0.6 s after one shift into `gear`, `after` s after a snap (or none). */
function kick(gear, { snapBefore = null, releaseBefore = null } = {}) {
    const s = createLifeState(2);
    const life = createLife(2);
    life.rpm = 11500;
    for (let i = 0; i < 60; i++) advance(s, life, 1 / 60, 40, 8, 1);
    const wait = snapBefore ?? releaseBefore;
    if (wait !== null) {
        if (snapBefore !== null) {
            life.snap = true;
        } else {
            life.recovering = true;
            advance(s, life, 1 / 60, 0, 0, 0);
            life.recovering = false;
        }
        advance(s, life, 1 / 60, 40, 8, 1);
        life.snap = false;
        for (let t = 1 / 60; t < wait - 1e-9; t += 1 / 60) advance(s, life, 1 / 60, 40, 8, 1);
    }
    const kicks = s[LIFE_OUT.KICKS];
    life.shifted = 1;
    life.gear = gear;
    advance(s, life, 1 / 60, 40, 8, 1);
    life.shifted = 0;
    let peak = s[LIFE_OUT.SPRING_PITCH];
    for (let i = 0; i < 36; i++) {
        advance(s, life, 1 / 60, 40, 8, 1);
        peak = Math.max(peak, s[LIFE_OUT.SPRING_PITCH]);
    }
    return { peak: peak * DEG, kicked: s[LIFE_OUT.KICKS] - kicks };
}

check('F2 upshift kicks: 2nd 0.12°, down to 6th 0.02°; none into 7th or 8th, none within 0.4 s of a snap or a recovery release', () => {
    const expected = { 2: 0.12, 3: 0.09, 4: 0.06, 5: 0.04, 6: 0.02 };
    const measured = [];
    for (const [gear, target] of Object.entries(expected)) {
        const { peak, kicked } = kick(Number(gear));
        measured.push(`${gear}: ${peak.toFixed(3)}°`);
        assert.equal(kicked, 1);
        assert.ok(Math.abs(peak - target) < 0.012, `into ${gear}: ${peak}° (spec ${target}°)`);
    }
    console.log(`  nose-down dips into ${measured.join(', ')}`);
    for (const gear of [7, 8]) {
        const { peak, kicked } = kick(gear);
        assert.equal(kicked, 0, `no kick into ${gear}`);
        assert.equal(peak, 0);
    }
    assert.equal(kick(2, { snapBefore: 0.3 }).kicked, 0, '0.3 s after a snap');
    assert.equal(kick(2, { snapBefore: 0.45 }).kicked, 1, '0.45 s after a snap');
    assert.equal(kick(2, { releaseBefore: 0.3 }).kicked, 0, '0.3 s after a recovery release');
    assert.equal(kick(2, { releaseBefore: 0.45 }).kicked, 1, '0.45 s after a recovery release');
});

check('F2 upshift kicks need load: no kick coasting or off the throttle', () => {
    for (const [throttle, gLong] of [[0.5, 8], [1, 2]]) {
        const s = createLifeState(2);
        const life = createLife(2);
        for (let i = 0; i < 30; i++) advance(s, life, 1 / 60, 40, gLong, throttle);
        life.shifted = 1;
        life.gear = 3;
        advance(s, life, 1 / 60, 40, gLong, throttle);
        assert.equal(s[LIFE_OUT.KICKS], 0, `throttle ${throttle}, gLong ${gLong}`);
    }
});

check('F2 clutch judder below 8 m/s under throttle, the spin extra, and nothing otherwise', () => {
    const rms = (speed, throttle, spin) => {
        const s = createLifeState(9);
        const life = createLife(9);
        life.rpm = 9000;
        let sum = 0;
        for (let i = 0; i < 600; i++) {
            advance(s, life, 1 / 60, speed, 0, throttle, spin);
            sum += (s[LIFE_OUT.PITCH] - s[LIFE_OUT.SPRING_PITCH]) ** 2;
        }
        return Math.sqrt(sum / 600) * DEG;
    };
    const slip = rms(2, 1, 0);
    assert.ok(slip > 0.015 && slip < 0.03, `judder at 2 m/s ${slip}°`);
    assert.equal(rms(9, 1, 0), 0, 'no judder above 8 m/s');
    assert.equal(rms(2, 0.4, 0), 0, 'nor under half throttle');
    assert.ok(rms(20, 0, 0.6) > 0.01, 'the spin extra off the throttle');
    assert.equal(rms(35, 0, 0.6), 0, 'no spin extra above 30 m/s');
});

// ── Resets and scale ─────────────────────────────────────────────────────
check('Resets: a snap, dt ≥ 0.25 and resetLife zero every spring; motionScale 0 gives exact zeros', () => {
    const excite = (s, life) => {
        for (let i = 0; i < 30; i++) advance(s, life, 1 / 60);
        advance(s, life, 1 / 60, 0.5, 8, 1);
        for (let i = 0; i < 3; i++) advance(s, life, 1 / 60, 1, 10, 1);
        life.rpm = 12000;
        advance(s, life, 1 / 60, 1, 10, 1);
        assert.ok(Math.abs(s[LIFE_OUT.SPRING_PITCH]) > 1e-4 && Math.abs(s[LIFE_OUT.TORQUE_ROLL]) > 1e-5, 'excited');
    };
    for (const how of ['snap', 'dt', 'reset']) {
        const s = createLifeState(4);
        const life = createLife(4);
        life.rpm = 9000;
        excite(s, life);
        if (how === 'snap') {
            life.snap = true;
            advance(s, life, 1 / 60, 20, 0, 0);
        } else if (how === 'dt') {
            advance(s, life, 1, 20, 0, 0);
        } else {
            resetLife(s);
            advance(s, life, 1 / 60, 20, 0, 0);
        }
        assert.ok(s[LIFE_OUT.SPRING_PITCH] === 0, `${how}: pitch spring`);
        assert.ok(s[LIFE_OUT.TORQUE_ROLL] === 0, `${how}: torque roll`);
        assert.ok(s[LIFE_OUT.HEAVE] === 0, `${how}: no dip`);
    }
    const s = createLifeState(8);
    const life = createLife(8);
    life.motionScale = 0;
    let t = 0;
    for (let i = 0; i < 2000; i++) {
        t += 1 / 60;
        life.rpm = 9000 + 3000 * Math.sin(t * 3.1);
        life.shifted = i % 97 === 0 ? 1 : 0;
        life.gear = 2 + (i % 5);
        life.snap = i % 500 === 250;
        advance(s, life, 1 / 60, Math.max(0, 8 * Math.sin(t * 0.4)), 12 * Math.sin(t * 1.7), Math.abs(Math.sin(t)), 0.3 * Math.abs(Math.sin(t * 0.7)));
        for (const key of ['PITCH', 'ROLL', 'BUZZ_PITCH', 'BUZZ_ROLL', 'BUZZ_LIFT', 'COLUMN', 'HEAVE', 'SPRING_PITCH', 'TORQUE_ROLL']) {
            assert.ok(s[LIFE_OUT[key]] === 0, `${key} at scale 0: ${s[LIFE_OUT[key]]}`);
        }
    }
});

check('gridRevs: 8800 + lit·350 ± 1100, a different tempo per seed; gridRevsInto matches it', () => {
    const out = new Float64Array(1);
    for (const seed of [0, 1, 2, 3, 4]) {
        for (let t = 0; t < 5; t += 0.05) {
            const lit = Math.min(5, Math.floor(t / 0.85) + 1);
            const rpm = gridRevs(seed, t, lit);
            assert.ok(rpm >= 8800 + lit * 350 - 1100 && rpm <= 8800 + lit * 350 + 1100, `${rpm}`);
            out[0] = t;
            gridRevsInto(out, 0, seed, lit);
            assert.equal(out[0], rpm);
        }
    }
    assert.notEqual(gridRevs(0, 1.3, 2), gridRevs(1, 1.3, 2), 'the grid does not rev in unison');
});

// ── car.js: the baseline fixture ─────────────────────────────────────────
check('car.js: without dyn.life, and with dyn.life at motionScale 0, the rig reproduces car-rig-baseline.json to 1e-9', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/car-rig-baseline.json', import.meta.url), 'utf8'));
    for (const [label, life] of [['no life', null], ['life at scale 0', Object.assign(createLife(3), { motionScale: 0, rpm: 11000 })]]) {
        const rig = buildCar();
        let worst = 0;
        const frames = baselineDrive(rig, updateCarRig, (frame) => {
            const body = [rig.body.position.y, rig.body.rotation.x, rig.body.rotation.z];
            for (let k = 0; k < 3; k++) {
                worst = Math.max(worst, Math.abs(body[k] - fixture.body[frame * 3 + k] * fixture.quantum));
            }
        }, life);
        assert.equal(frames, fixture.frames);
        assert.ok(worst <= 1e-9, `${label}: ${worst}`);
        assert.equal(rig._dyn.lifeState !== null, life !== null, `${label}: a life state only with dyn.life`);
    }
});

check('car.js: with dyn.life the body carries the buzz on top of the damped pose, and hands it to the camera through _dyn', () => {
    const rig = buildCar();
    const life = createLife(2);
    life.rpm = 11000;
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0, lockF: 0, lockR: 0, spin: 0, life };
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0 };
    const surface = { height: 0, gradient: 0, bank: 0 };
    let moved = 0;
    for (let i = 0; i < 120; i++) {
        updateCarRig(rig, state, surface, 1 / 60, dyn);
        const d = rig._dyn;
        const lifeState = d.lifeState;
        assert.ok(Math.abs(rig.body.rotation.x - (d.pitch + lifeState[LIFE_OUT.PITCH] + d.buzzPitch)) < 1e-15);
        assert.ok(Math.abs(rig.body.rotation.z - (d.roll + lifeState[LIFE_OUT.ROLL] + d.buzzRoll)) < 1e-15);
        assert.ok(Math.abs(rig.body.position.y - (d.heave + d.buzzLift + lifeState[LIFE_OUT.HEAVE])) < 1e-15);
        assert.equal(d.columnBuzz, lifeState[LIFE_OUT.COLUMN]);
        moved = Math.max(moved, Math.abs(d.buzzPitch));
    }
    assert.ok(moved > 0, 'it buzzes');
    updateCarRig(rig, state, surface, 1 / 60, { gLong: 0, gLat: 0 });
    for (const key of ['buzzPitch', 'buzzRoll', 'buzzLift', 'columnBuzz']) {
        assert.equal(rig._dyn[key], 0, `${key} is 0 without life`);
    }
    assert.equal(rig._dyn.tyreJitter, 0, 'tyreJitter is raceWear\'s to write');
});

// ── Ultra U2: heroes, rigid boxes, haze plumes, lamp emitters, spray glow ──
/** A rival on the procedural car at (x, z), heading down +Z, and its sim. */
function rival(x, z, speed = 60) {
    const state = { x, z, heading: 0, vForward: speed, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: 1, brakePedal: 0 };
    const rig = buildCar();
    updateCarRig(rig, state, { height: 0, gradient: 0, bank: 0 }, 1 / 60, { gLong: 0, gLat: 0 });
    return { sim: { state, recovering: false, lastProgress: 0.4 }, overtakeActive: false, finishTick: null, rig, drivetrain: { visualRpm: 11000 }, emitter: { hero: new Float64Array([0, -1]) } };
}

function place(opp) {
    updateCarRig(opp.rig, opp.sim.state, { height: 0, gradient: 0, bank: 0 }, 1 / 60, { gLong: 0, gLat: 0 });
}

function eye() {
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.0, 0);
    camera.lookAt(0, 0.9, 100);
    camera.updateMatrixWorld(true);
    return camera;
}

function lifeContext(camera, overrides = {}) {
    const state = { x: 0, z: 0, heading: 0, vForward: 60, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: 1, brakePedal: 0 };
    return Object.assign({ race: null, sim: { recovering: false, lastProgress: 0.4 }, state, camera, lit: 0, elapsed: 0, racing: true,
        reducedMotion: false, motionScale: 1, onboard: true, night: false, wet: false, cutSerial: 0 }, overrides);
}

check('heroes: the two nearest rivals ahead and on screen within 150 m; 15% / 1 s hysteresis; weights ease 0.3 s in, 0.5 s out (30/60/144 Hz); emitters learn them', () => {
    for (const hz of RATES) {
        const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
        const camera = eye();
        // Ahead at 20, 30, 45 and 160 m; one behind the eye; one far off screen to the side.
        const opps = [rival(1, 20), rival(-1, 30), rival(0.5, 45), rival(0, 160), rival(0, -10), rival(60, 25)];
        opps.forEach((opp, i) => life.attachRival(opp, i));
        const ctx = lifeContext(camera);
        const dt = 1 / hz;
        let halfWeight = -1;
        for (let frame = 0; frame < hz; frame++) {
            life.frame(dt, ctx);
            if (halfWeight < 0 && life.heroes.weight[0] >= 0.5) halfWeight = (frame + 1) * dt;
        }
        assert.deepEqual([...life.heroes.rank.slice(0, 6)], [0, 1, -1, -1, -1, -1], `${hz} Hz: ranks`);
        assert.ok(Math.abs(halfWeight - HEROES.easeIn / 2) < 1.5 * dt, `${hz} Hz: half weight at ${halfWeight.toFixed(3)} s (0.15 s)`);
        assert.equal(life.heroes.weight[0], 1);
        assert.equal(opps[0].emitter.hero[0], 1, 'the emitter learns its weight');
        assert.equal(opps[0].emitter.hero[1], 0, 'and its rank');
        assert.equal(opps[2].emitter.hero[1], -1);
        // A newcomer 10% nearer than the rank-1 hero (30 m) does not take its seat; 20% nearer does, once it has held 1 s.
        opps[2].sim.state.z = 27.5;
        place(opps[2]);
        for (let frame = 0; frame < hz / 2; frame++) life.frame(dt, ctx);
        assert.equal(life.heroes.rank[2], -1, '10% nearer: no');
        opps[2].sim.state.z = 23.5;
        place(opps[2]);
        life.frame(dt, ctx);
        assert.equal(life.heroes.rank[2], 1, '22% nearer after the hold: it takes the seat');
        // The outgoing hero eases out over 0.5 s.
        let out = 0;
        while (life.heroes.weight[1] > 0 && out < 2 * hz) {
            life.frame(dt, ctx);
            out++;
        }
        assert.ok(Math.abs(out * dt - HEROES.easeOut) < 2 * dt, `${hz} Hz: eased out in ${(out * dt).toFixed(3)} s`);
        // Replay: no heroes, no weights.
        life.enterReplay();
        assert.ok(life.heroes.rank.every((rank) => rank === -1) && life.heroes.weight.every((weight) => weight === 0));
        life.dispose();
    }
    const inert = createRaceLife({ scene: new THREE.Scene(), visualsV2: false });
    assert.ok(inert.heroes.rank.every((rank) => rank === -1) && inert.rigidCars.count === 0 && inert.hazeSlots.every((v) => v === 0), 'inert without visualsV2');
    assert.equal(inert.lampEmitters(new Float32Array(80)), 0);
});

check('the particles learn the view on live and replay frames (a replay after an onboard race still shows the player\'s chips)', () => {
    const views = [];
    const particles = { setOnboard: (onboard) => views.push(onboard), setRearLights() {}, setVisualsV2() {} };
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null, particles });
    const player = rival(0, 0);
    life.attachPlayer(player.rig);
    const camera = eye();
    life.frame(1 / 60, lifeContext(camera, { onboard: true }));
    assert.equal(views.at(-1), true, 'live onboard');
    life.enterReplay();
    life.replayFrame(1 / 60, { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.4 }, lifeContext(camera, { onboard: false }));
    assert.equal(views.at(-1), false, 'a TV shot in the replay');
    life.replayFrame(1 / 60, { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.4 }, lifeContext(camera, { onboard: true }));
    assert.equal(views.at(-1), true, 'an onboard shot in the replay');
    life.dispose();
});

check('rigid car boxes (D2, §5.4): world → unit box from the bounds (floor +1 cm, 3 cm out), the UV rect, rigidity 1 − |Δv|/max(v_eye, 10); onboard only', () => {
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
    const camera = eye();
    const opp = rival(1.5, 15, 60);
    // The P26 car's descriptors on the procedural rig (the descriptors are what the box reads).
    opp.rig.descriptors = p26Descriptors();
    life.attachRival(opp, 0);
    const ctx = lifeContext(camera);
    life.frame(1 / 60, ctx);
    const cars = life.rigidCars;
    assert.equal(cars.count, 1);
    const m = new THREE.Matrix4().fromArray(cars.boxFromWorld, 0);
    const toBox = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(opp.rig.body.matrixWorld).applyMatrix4(m);
    const b = P26_BOUNDS;
    const corner = toBox(b.max[0] + RIGID_BOX.inflate, b.max[1] + RIGID_BOX.inflate, b.min[2] - RIGID_BOX.inflate);
    assert.ok(Math.abs(corner.x - 1) < 1e-4 && Math.abs(corner.y - 1) < 1e-4 && Math.abs(corner.z + 1) < 1e-4, `a corner → (1, 1, −1): ${corner.toArray()}`);
    assert.ok(Math.abs(toBox(0, RIGID_BOX.floor, 0).y + 1) < 1e-4, 'the floor is 1 cm up');
    const centre = toBox(0, 0.5, 0);
    assert.ok(Math.max(Math.abs(centre.x), Math.abs(centre.y), Math.abs(centre.z)) < 1, 'inside');
    const road = new THREE.Vector3(1.5, 0, 15).applyMatrix4(m);
    assert.ok(road.y < -1, 'the road under the car is outside');
    // The rect covers the projected car.
    const [u0, v0, u1, v1] = cars.rect;
    const centreUv = new THREE.Vector3(1.5, 0.5, 15).project(camera);
    assert.ok(u0 < centreUv.x * 0.5 + 0.5 && centreUv.x * 0.5 + 0.5 < u1 && v0 < centreUv.y * 0.5 + 0.5 && centreUv.y * 0.5 + 0.5 < v1, 'the rect holds the car');
    assert.ok(u1 - u0 < 0.5, 'and is not the whole frame');
    // Rigidity: the same velocity → 1; standing → 0; half the eye's speed → 0.5; a slow eye scales by 10.
    for (const [eyeSpeed, rivalSpeed, expected] of [[60, 60, 1], [60, 0, 0], [60, 30, 0.5], [5, 0, 0.5], [0, 20, 0]]) {
        ctx.state.vForward = eyeSpeed;
        opp.sim.state.vForward = rivalSpeed;
        life.frame(1 / 60, ctx);
        assert.ok(Math.abs(cars.rigidity[0] - expected) < 1e-9, `eye ${eyeSpeed}, rival ${rivalSpeed}: ${cars.rigidity[0]} (${expected})`);
    }
    life.frame(1 / 60, lifeContext(camera, { onboard: false }));
    assert.equal(cars.count, 0, 'chase: none');
    opp.sim.state.z = -20;
    place(opp);
    life.frame(1 / 60, ctx);
    assert.equal(cars.count, 0, 'behind the eye: none');
    life.dispose();
});

check('haze plumes (M7): two per hero (exhaust, cooling air) on the grid from carLife\'s revs; UV ends, radii, depths; culled past 45 m and outside the cockpit view', () => {
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
    const camera = eye();
    const opps = [rival(0.5, 12, 0), rival(-1.5, 20, 0), rival(0, 60, 0)];
    opps.forEach((opp, i) => life.attachRival(opp, i));
    const ctx = lifeContext(camera, { lit: 3, elapsed: 1.4, racing: false });
    for (let frame = 0; frame < 30; frame++) life.gridFrame(1 / 60, ctx);
    const slots = life.hazeSlots;
    for (let s = 0; s < 4; s++) {
        const at = s * HAZE_SLOT_FLOATS;
        assert.ok(slots[at + 6] > 0, `slot ${s}: a plume on the grid (amp ${slots[at + 6]})`);
        for (const k of [0, 1, 2, 3]) assert.ok(slots[at + k] > -0.2 && slots[at + k] < 1.2, `slot ${s}: on screen`);
        assert.ok(slots[at + 4] > 0 && slots[at + 5] >= slots[at + 4] * 0.5, 'radii');
        assert.ok(slots[at + 7] > 5 && slots[at + 7] < 25 && slots[at + 11] > 5, `depths ${slots[at + 7]}, ${slots[at + 11]}`);
        assert.ok(slots[at + 8] > 0 && slots[at + 9] > 0 && slots[at + 10] > 0 && slots[at + 10] <= HAZE_PLUMES.maxScroll, 'noise cells and scroll');
    }
    // The exhaust plume is the thin one: 0.06 m at the pipe.
    assert.ok(slots[4] < slots[HAZE_SLOT_FLOATS + 4], 'exhaust thinner than the cooling plume');
    assert.ok(life.hazeBox[2] > life.hazeBox[0] && life.hazeBox[3] > life.hazeBox[1], 'the union box');
    // Revs matter: the grid's revs ≈ 10 000 against the redline give √(rpm/redline) of the full plume.
    const gridAmp = slots[6];
    // The 4 px cell floor reads the drawing buffer's height (Game: renderer.domElement.height, the
    // renderScale included): at 540 lines the cells grow so none drops under 4 px; unset, 1080.
    const focalHalf = camera.projectionMatrix.elements[5] * 0.5;
    const cellPixels = (s, height) => {
        const at = s * HAZE_SLOT_FLOATS;
        const radii = (slots[at + 4] * slots[at + 7] + slots[at + 5] * slots[at + 11]) / focalHalf;
        return ((radii / slots[at + 9]) * focalHalf * height) / ((slots[at + 7] + slots[at + 11]) * 0.5);
    };
    const across1080 = [0, 1, 2, 3].map((s) => slots[s * HAZE_SLOT_FLOATS + 9]);
    for (let s = 0; s < 4; s++) assert.ok(cellPixels(s, 1080) >= HAZE_PLUMES.cellPx - 0.01, `1080 lines, slot ${s}: ${cellPixels(s, 1080).toFixed(2)} px`);
    for (const height of [720, 540]) {
        life.gridFrame(1 / 60, { ...ctx, viewportHeight: height });
        for (let s = 0; s < 4; s++) assert.ok(cellPixels(s, height) >= HAZE_PLUMES.cellPx - 0.01, `${height} lines, slot ${s}: ${cellPixels(s, height).toFixed(2)} px`);
    }
    assert.ok([0, 1, 2, 3].some((s) => slots[s * HAZE_SLOT_FLOATS + 9] < across1080[s] * 0.95), 'at 540 lines the cells are coarser than at 1080');
    life.gridFrame(1 / 60, ctx);
    // Past 45 m: gone. Chase: gone.
    opps[0].sim.state.z = 50;
    opps[1].sim.state.z = 55;
    opps.forEach(place);
    for (let frame = 0; frame < 60; frame++) life.gridFrame(1 / 60, ctx);
    assert.ok(slots.every((v) => v === 0), 'past 45 m: no plumes');
    opps[0].sim.state.z = 12;
    opps.forEach(place);
    life.gridFrame(1 / 60, lifeContext(camera, { onboard: false }));
    assert.ok(slots.every((v) => v === 0) && life.hazeBox.every((v) => v === 0), 'outside the cockpit view: none');
    console.log(`  grid plume amplitude ${gridAmp.toFixed(5)} UV (θ·focalY/2), HAZE_GAIN ${HAZE_PLUMES.gain}`);
    life.dispose();
});

check('wet lamp emitters (§5.8): rain and endplate records under each lit car, at its mean and never the pattern; none dry; the player\'s none onboard', () => {
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
    const camera = eye();
    camera.position.z = -8;
    const player = buildCar();
    life.attachPlayer(player);
    const opps = [rival(0, 20, 88), rival(2, 35, 88)];
    opps.forEach((opp, i) => life.attachRival(opp, i));
    // Force a flashing ERS pattern (DEV hook): SINGLE pulses on the wet base.
    life.forcedLampState = 1;
    const out = new Float32Array(20 * EMITTER_FLOATS);
    assert.equal(life.lampEmitters(out), 0, 'dry: none');
    life.setWet(true);
    const levels = { normal: [], safe: [] };
    for (const mode of ['normal', 'safe']) {
        life.setFlickerSafe(mode === 'safe');
        for (let frame = 0; frame < 600; frame++) {
            life.frame(1 / 60, lifeContext(camera, { onboard: false, wet: true }));
            if (frame < 300) continue;
            const count = life.lampEmitters(out);
            assert.equal(count, 9, 'three lamps × three cars');
            levels[mode].push(out[6]);
            for (let at = 0; at < count * EMITTER_FLOATS; at += EMITTER_FLOATS) {
                assert.deepEqual([...out.subarray(at + 3, at + 6)], [...Float32Array.from(SMEAR_RED)]);
            }
            assert.equal(out[7], EMITTER_KIND.RAIN);
            assert.equal(out[EMITTER_FLOATS + 7], EMITTER_KIND.SIDE);
        }
    }
    const spread = (list) => Math.max(...list) - Math.min(...list);
    console.log(`  the player's rain light on the road: ${Math.min(...levels.normal).toFixed(3)}–${Math.max(...levels.normal).toFixed(3)}, flicker-safe ${Math.min(...levels.safe).toFixed(3)}–${Math.max(...levels.safe).toFixed(3)}`);
    // SINGLE on the wet base: the pattern's mean, 0.15 + 0.85 × 0.125 − the edges.
    const mean = 0.15 + 0.85 * (0.15 - 0.025) / 1.2;
    assert.ok(spread(levels.normal) < 1e-6 && Math.abs(levels.normal[0] - mean) < 1e-6, `the pattern flashes, the road holds its mean ${mean.toFixed(3)}: ${levels.normal[0]} ± ${spread(levels.normal)}`);
    // „Без мигащи ефекти" holds the lamps as reduced motion does (step 6): the wet base, lit and steady.
    assert.ok(spread(levels.safe) < 1e-6, `flicker-safe: steady (${spread(levels.safe)})`);
    assert.ok(Math.abs(levels.safe[0] - 1) < 1e-6, `flicker-safe: the reduced-motion lamp, the wet base lit (${levels.safe[0]})`);
    life.frame(1 / 60, lifeContext(camera, { onboard: true, wet: true }));
    assert.equal(life.lampEmitters(out), 6, 'onboard: the player\'s own lamps are not on the road ahead');
    life.dispose();
    player.dispose();
});

check('a replay from a fresh load lights the wet road under the rain light too: its mean eases on the replay\'s own frames (30/60/144 Hz)', () => {
    for (const hz of RATES) {
        const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
        const player = buildCar();
        life.attachPlayer(player);
        life.setWet(true);
        life.enterReplay();
        const out = new Float32Array(3 * EMITTER_FLOATS);
        const camera = eye();
        camera.position.z = -8;
        const context = lifeContext(camera, { onboard: false, wet: true });
        const car = { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.4 };
        // Half lit within a second (the wet base takes 0.5 s, the mean's ease 0.3 s), and it stays lit.
        let halfLit = -1;
        for (let frame = 0; frame < 3 * hz; frame++) {
            life.replayFrame(1 / hz, car, context);
            if (halfLit < 0 && life.lampEmitters(out) === 3 && out[6] >= 0.5) halfLit = (frame + 1) / hz;
        }
        assert.ok(halfLit > 0 && halfLit <= 1, `${hz} Hz: half lit after ${halfLit} s (never: -1)`);
        assert.equal(life.lampEmitters(out), 3);
        assert.ok(out[6] >= 0.5, `${hz} Hz: ${out[6]} after 3 s`);
        life.dispose();
        player.dispose();
    }
});

check('a lamp reddens the wet road only for an eye its glow shines at: all of its mean behind it, nothing in front of it (a TV shot of the approach, the T-cam), live and in a replay', () => {
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: null });
    const player = buildCar();
    player.descriptors = p26Descriptors();
    player.root.position.set(40, 3, -25);
    player.root.rotation.y = 0.7;
    life.attachPlayer(player);
    life.setWet(true);
    // No ERS pattern: the wet lamps hold 1.
    life.forcedLampState = 0;
    // The glow's own edges, read from its shader: dark up to the first, full from the second.
    const [dark, full] = life.lampMesh.material.vertexShader.match(/: smoothstep\((-?[\d.]+), ([\d.]+), facingDot\)/).slice(1).map(Number);
    const camera = eye();
    const context = lifeContext(camera, { onboard: false, wet: true });
    const car = { vForward: 60, throttle: 1, brake: 0, lastProgress: 0.4 };
    const lamps = player.descriptors.lamps.filter((lamp) => lamp.kind !== 'mirror');
    const out = new Float32Array(3 * EMITTER_FLOATS);
    const lampAt = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const toEye = new THREE.Vector3();
    /** Each lamp's level on the road, 0 without a record. */
    const levels = () => {
        const count = life.lampEmitters(out);
        return lamps.map((lamp) => {
            lampAt.fromArray(lamp.position).applyMatrix4(player.body.matrixWorld);
            for (let at = 0; at < count * EMITTER_FLOATS; at += EMITTER_FLOATS) {
                if (Math.hypot(out[at] - lampAt.x, out[at + 2] - lampAt.z) < 1e-3) return out[at + 6];
            }
            return 0;
        });
    };
    for (const [name, frame] of [['live', () => life.frame(1 / 60, context)], ['replay', () => life.replayFrame(1 / 60, car, context)]]) {
        const seen = { none: 0, all: 0 };
        for (let i = 0; i < 180; i++) frame();
        for (const distance of [0.7, 3, 12, 80]) {
            for (const height of [0.4, 4, 40]) {
                for (let turn = 0; turn < 360; turn += 5) {
                    camera.position.set(Math.sin(turn / DEG) * distance, height, Math.cos(turn / DEG) * distance - 2.3).applyMatrix4(player.root.matrixWorld);
                    frame();
                    levels().forEach((level, k) => {
                        lampAt.fromArray(lamps[k].position).applyMatrix4(player.body.matrixWorld);
                        axis.fromArray(lamps[k].axis).transformDirection(player.body.matrixWorld);
                        const facing = axis.dot(toEye.copy(camera.position).sub(lampAt).normalize());
                        const where = `${name}, ${lamps[k].kind}: an eye ${distance} m away, ${height} m up at ${turn}°`;
                        if (facing <= dark) {
                            seen.none++;
                            assert.equal(level, 0, `${where} sees no glow, but ${level} on the road`);
                        } else if (facing >= full) {
                            seen.all++;
                            assert.ok(Math.abs(level - 1) < 1e-3, `${where} sees the whole glow, but ${level} on the road`);
                        }
                    });
                }
            }
        }
        assert.ok(seen.none > 500 && seen.all > 500, `${seen.none} and ${seen.all} of ${4 * 3 * 72 * 3}`);
        // The car's own camera stands ahead of the lamps, though behind the middle of the car.
        camera.position.fromArray(player.descriptors.cams.tcam.position).applyMatrix4(player.body.matrixWorld);
        frame();
        assert.deepEqual(levels(), [0, 0, 0], `${name}: the T-cam`);
    }
    life.dispose();
    player.dispose();
});

check('the red on the wet road (SMEAR_RED) stays under the flash meter\'s saturated red on every road of 20 of 255 or more, in the composer and straight to the canvas', () => {
    const linear = (byte) => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
    const encode = (value) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
    const clamp = (value) => Math.min(1, Math.max(0, value));
    // The value a displayed grey had before Khronos Neutral's toe.
    const beforeToe = (value) => (value < 0.04 ? Math.sqrt(value / 6.25) : value + 0.04);
    let worst = 0;
    const share = (colour, road, gain, composer) => {
        const add = colour.map((value) => value * gain);
        const shown = composer
            ? neutralToneMap(add.map((value) => value + beforeToe(linear(road))), 1).map(clamp)
            : neutralToneMap(add, 1).map((value) => linear(Math.min(255, road + encode(clamp(value)))));
        // The meter's red rule needs a step of redStep as well.
        return (shown[0] - shown[1] - shown[2]) * FLASH_RULES.redScale >= FLASH_RULES.redStep ? shown[0] / (shown[0] + shown[1] + shown[2]) : 0;
    };
    let lamps = 0;
    for (const composer of [true, false]) {
        for (let road = 20; road <= 200; road += 5) {
            for (let gain = 0.002; gain < 0.6; gain *= 1.1) {
                worst = Math.max(worst, share(SMEAR_RED, road, gain, composer));
                lamps = Math.max(lamps, share([4, 0.25, 0.12], road, gain, composer));
            }
        }
    }
    console.log(`  the smear's red share at most ${worst.toFixed(3)}; the lamps' own red ${lamps.toFixed(3)} (the meter counts from ${FLASH_RULES.redSaturation})`);
    assert.ok(worst < FLASH_RULES.redSaturation, `${worst}`);
    assert.ok(lamps > FLASH_RULES.redSaturation, 'the control: the lamps\' own red would be counted');
});

check('spray glow (6.3): each hero\'s rain light through the spray: its UV, mean × (1 − e^(−τ)), a radius growing with τ; the plume top is H_p', () => {
    const tau = new Float32Array(16).map((_, k) => 0.05 * (k + 1));
    const stub = () => ({ veil: 0.5, wheelsOff: 0, wheelSurface: null, sprayTau: tau, attachPlayer() {}, attachRival() {}, detachRival() {}, setWet() {}, reset() {}, enterReplay() {}, frame() {}, dispose() {} });
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: stub });
    assert.equal(life.sprayTau, tau, 'the wear\'s table');
    assert.equal(life.sprayTop, SPRAY_TOP);
    const camera = eye();
    const opps = [rival(0, 18, 80), rival(2.5, 40, 80)];
    opps.forEach((opp, i) => life.attachRival(opp, i));
    life.setWet(true);
    for (let frame = 0; frame < 120; frame++) life.frame(1 / 60, lifeContext(camera, { wet: true }));
    const glow = life.sprayGlow;
    for (const s of [0, 1]) {
        assert.ok(glow[s * 4 + 2] > 0, `light ${s}: intensity ${glow[s * 4 + 2]}`);
        assert.ok(glow[s * 4] > 0.3 && glow[s * 4] < 0.8 && glow[s * 4 + 1] > 0.2 && glow[s * 4 + 1] < 0.6, 'on screen, below the horizon');
    }
    assert.ok(glow[3] > glow[7], 'the nearer light is the bigger glow');
    life.setWet(false);
    life.frame(1 / 60, lifeContext(camera));
    assert.ok(glow.every((v) => v === 0), 'dry: none');
    life.dispose();
});

check('phone rivals\' sparks-only emitters (visualsV2, hand-off R5) skip the wheel-dust probe; a desktop emitter in range still gets it', () => {
    const sim = createSimFromData(structuredClone(monza));
    const track = sim.track;
    const at = 400;
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    camera.position.set(track.xs[at], track.ys[at] + 1, track.zs[at]);
    camera.updateMatrixWorld();
    const wear = createRaceWear({ scene: new THREE.Scene(), track, circuit: sim.circuit, particles: null, atmosphere: { setVeil() {} }, lowPower: true, visualsV2: true });
    const calls = { sparksOnly: 0, desktop: 0 };
    const emitterFor = (kind) => ({ sparksOnly: kind === 'sparksOnly', wheelSurface() { calls[kind]++; }, resetWheelSurface() {} });
    for (const [k, kind] of [[0, 'sparksOnly'], [1, 'desktop']]) {
        const rig = buildCar();
        const oppSim = createSimFromData(structuredClone(monza));
        const index = at + 8 + 4 * k;
        rig.root.position.set(track.xs[index], track.ys[index], track.zs[index]);
        oppSim.trackIndexHint = index;
        oppSim.state.x = rig.root.position.x;
        oppSim.state.z = rig.root.position.z;
        oppSim.state.vForward = 60;
        wear.attachRival({ rig, sim: oppSim, emitter: emitterFor(kind) }, k);
    }
    const ctx = { race: null, sim, state: sim.state, camera, motionScale: 1, wet: false, onboard: false };
    for (let frame = 0; frame < 30; frame++) wear.frame(1 / 60, ctx);
    assert.equal(calls.sparksOnly, 0, 'no probe for an emitter that makes sparks only');
    assert.equal(calls.desktop, 30, 'the desktop rival, in range, every frame');
    wear.dispose();
});

// ── Allocation ───────────────────────────────────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    const bare = probeAllocations(self, 'bare');
    const life = probeAllocations(self, 'life');
    const rig = probeAllocations(self, 'rig');
    const ultra = probeAllocations(self, 'ultra', { atMost: 0.5 });
    const leak = probeAllocations(self, 'leak');
    check(`advanceLife, gridRevsInto and updateCarRig with dyn.life allocate nothing (${life.toFixed(1)} and ${rig.toFixed(1)} against ${bare.toFixed(1)} B a frame; control ${leak.toFixed(1)})`, () => {
        assert.ok(leak - bare >= BOXED_DOUBLE, 'The control must allocate, or the probe proves nothing.');
        assert.ok(life - bare <= 0.5, `advanceLife + gridRevsInto: ${(life - bare).toFixed(1)} B a frame`);
        assert.ok(rig - bare <= 0.5, `updateCarRig with dyn.life: ${(rig - bare).toFixed(1)} B a frame`);
    });
    check(`raceLife.frame and gridFrame with every ultra output on (heroes, boxes, plumes, lamps, glow, emitters; onboard and chase, wet, flicker-safe toggling) allocate nothing (${ultra.toFixed(2)} B a frame)`, () => {
        assert.ok(ultra <= 0.5, `${ultra.toFixed(2)} B a frame`);
    });
}

// ── F-1: V8 element kinds ───────────────────────────────────────────────
check('F-1: raceLife reads descriptor points by component (no Vector3.fromArray in its code)', () => {
    const code = readFileSync(new URL('../../resources/js/game/raceLife.js', import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
    assert.ok(!/\.fromArray\(/.test(code), 'raceLife.js calls fromArray');
});

check('F-1, V8 element kinds: every descriptor vector is packed double / small integer, and every raceLife output keeps three\'s Matrix4 elements PACKED_DOUBLE, even on generic descriptor points', () => {
    const self = fileURLToPath(import.meta.url);
    const run = (mode) => {
        const child = spawnSync(process.execPath, ['--allow-natives-syntax', self, ELEMENTS_KIND_FLAG, mode], { encoding: 'utf8' });
        assert.equal(child.status, 0, child.stderr);
        return JSON.parse(child.stdout.trim().split('\n').pop());
    };
    const ours = run('package');
    const hostile = run('hostile');
    const control = run('control');
    assert.deepEqual(ours.generic, [], `descriptor vectors that are not packed numbers: ${ours.generic.slice(0, 8).join(', ')}`);
    assert.ok(ours.vectors > 100, `${ours.vectors} vectors scanned`);
    assert.equal(ours.kinds.D, ours.total, `matrices after raceLife on the real descriptors: ${JSON.stringify(ours.kinds)}`);
    assert.equal(hostile.points, 'O', 'the hostile fixture\'s points are generic, as carDescriptors built them before F-1 (spreads of frozen arrays)');
    assert.equal(hostile.kinds.D, hostile.total, `matrices after raceLife on generic descriptor points: ${JSON.stringify(hostile.kinds)}`);
    // Without the control biting, 'package' and 'hostile' would pass on any code: a V8 that no longer turns
    // Matrix4 elements generic this way empties the guard, so it fails here until the probe is re-thought.
    assert.ok(control.kinds.O > 0, `the control (fromArray on a generic point) leaves no Matrix4 generic on this V8 (${process.version}): the element-kind guard tests nothing, re-check the mechanism`);
    console.log(`  ${ours.vectors} descriptor vectors packed; ${ours.total} matrices stay PACKED_DOUBLE (real and generic descriptors); `
        + `the control (fromArray on a generic point) leaves ${control.kinds.O} of ${control.total} generic`);
});

console.log(`\ncar life: ${checks} checks passed.`);

/**
 * The child of the element-kind check. Three's matrix math reads Matrix4
 * elements through Vector3.fromArray (setFromMatrixColumn) as a frame does,
 * while raceLife runs every output (heroes, rigid boxes, haze target, haze
 * plumes, lamps, wet emitters, spray glow; chase, onboard and the grid) on
 * five rivals and the player, whose descriptors come from the real
 * builders: car.js's procedural car and the P26 contract through
 * padokDescriptors. 'hostile': every descriptor point is a generic array (a
 * spread of a frozen array, as carDescriptors built them before F-1), so
 * raceLife itself must never hand one to fromArray. 'control': fromArray
 * takes such an array directly (the mechanism this guards against).
 *
 * @param {'package'|'hostile'|'control'} mode
 * @returns {{kinds: {D: number, O: number, other: number}, total: number, generic: string[], vectors: number, points: string}}
 */
function elementsKindProbe(mode) {
    const kindOf = new Function('e', 'return %HasDoubleElements(e) || %HasSmiElements(e) ? (%HasHoleyElements(e) ? "H" : "D") : %HasObjectElements(e) ? "O" : "other";');
    const generic = (list) => [...Object.freeze([...list])];
    const hostile = (value) => {
        if (Array.isArray(value)) {
            return value.every((entry) => typeof entry === 'number') ? generic(value) : value.map(hostile);
        }
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, hostile(entry)]));
        }
        return value;
    };
    // Every array of numbers in a descriptor set, by path.
    const vectorsOf = (value, path, out) => {
        if (Array.isArray(value) && value.every((entry) => typeof entry === 'number')) {
            out.push([path, value]);
        } else if (Array.isArray(value)) {
            value.forEach((entry, index) => vectorsOf(entry, `${path}[${index}]`, out));
        } else if (value && typeof value === 'object' && path !== 'tyreMaterials') {
            for (const [key, entry] of Object.entries(value)) vectorsOf(entry, path ? `${path}.${key}` : key, out);
        }
        return out;
    };

    const tau = new Float32Array(16).fill(0.4);
    const wear = () => ({ veil: 0.4, wheelsOff: 0, wheelSurface: null, sprayTau: tau, attachPlayer() {}, attachRival() {}, detachRival() {}, setWet() {}, reset() {}, enterReplay() {}, frame() {}, dispose() {} });
    const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: wear });
    const camera = eye();
    const opps = [rival(1, 20), rival(-1.5, 12, 0), rival(0.5, 30), rival(-2, 45), rival(0, 60)];
    const player = buildCar();
    opps[1].rig.descriptors = p26Descriptors();
    opps[3].rig.descriptors = p26Descriptors(true);
    const sets = [player.descriptors, opps[0].rig.descriptors, opps[1].rig.descriptors, opps[3].rig.descriptors];
    const vectors = sets.flatMap((d) => vectorsOf({ ...d, tyreMaterials: null }, '', []));
    const notPacked = vectors.filter(([, list]) => kindOf(list) !== 'D').map(([path, list]) => `${path} (${kindOf(list)})`);
    if (mode === 'hostile') {
        player.descriptors = hostile({ ...player.descriptors, tyreMaterials: null });
        for (const opp of opps) opp.rig.descriptors = hostile({ ...opp.rig.descriptors, tyreMaterials: null });
    }
    const points = kindOf(opps[1].rig.descriptors.lamps[0].position);
    opps.forEach((opp, i) => life.attachRival(opp, i));
    life.attachPlayer(player);
    life.setWet(true);
    life.forcedLampState = 2;
    const records = new Float32Array(24 * EMITTER_FLOATS);
    const contexts = [
        lifeContext(camera, { onboard: false, wet: true }),
        lifeContext(camera, { onboard: true, wet: true }),
        lifeContext(camera, { onboard: true, wet: true, lit: 3, elapsed: 1.4, racing: false }),
    ];
    const probe = generic([0.1, 0.2, 0.3]);
    const matrices = Array.from({ length: 32 }, (_, i) => new THREE.Matrix4().makeRotationY(i * 0.1).setPosition(i, 0.5, 2));
    const column = new THREE.Vector3();
    const product = new THREE.Matrix4();
    for (let r = 0; r < 20000; r++) {
        const matrix = matrices[r % 32];
        column.setFromMatrixColumn(matrix, r & 3);
        product.multiplyMatrices(matrix, matrices[(r + 1) % 32]);
        if (mode === 'control' && r % 100 === 0) column.fromArray(probe);
        if (r % 50 === 0) {
            const k = (r / 50) % 3;
            if (k === 2) {
                life.gridFrame(1 / 60, contexts[2]);
            } else {
                life.frame(1 / 60, contexts[k]);
            }
            life.lampEmitters(records);
        }
    }
    const kinds = { D: 0, O: 0, other: 0 };
    for (const m of [...matrices, product, ...opps.map((opp) => opp.rig.body.matrixWorld), camera.matrixWorld]) {
        const k = kindOf(m.elements);
        kinds[k === 'D' ? 'D' : k === 'O' ? 'O' : 'other']++;
    }
    life.dispose();
    return { kinds, total: matrices.length + 2 + opps.length, generic: notPacked, vectors: vectors.length, points };
}

/**
 * The probe child's frame. 'bare': updateCarRig without life (the
 * baseline); 'life': that plus a bare life state and gridRevsInto; 'rig':
 * updateCarRig with dyn.life (launch edges, shift kicks, snaps); 'leak': the
 * baseline plus one small object a call (the control). Every input is
 * fractional, as the game's are.
 *
 * @param {'bare'|'life'|'rig'|'leak'} mode
 * @returns {(i: number) => void}
 */
function allocationFrame(mode) {
    const rig = buildCar();
    const lifeRig = createLife(1);
    const lifeBare = createLife(2);
    const bareState = createLifeState(2);
    const grid = new Float64Array(1);
    const surface = { height: 0, gradient: 0, bank: 0 };
    const out = { steerAngle: 0, lockF: 0, lockR: 0, spin: 0, ax: 0 };
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0, out };
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0, lockF: 0, lockR: 0, spin: 0, life: null };
    if (mode === 'rig') {
        dyn.life = lifeRig;
    }
    // 'ultra': raceLife's U2 outputs, onboard and wet, five rivals and the player.
    if (mode === 'ultra') {
        const tau = new Float32Array(16).fill(0.3);
        const stub = () => ({ veil: 0.3, wheelsOff: 0, wheelSurface: null, sprayTau: tau, attachPlayer() {}, attachRival() {}, detachRival() {}, setWet() {}, reset() {}, enterReplay() {}, frame() {}, dispose() {} });
        const life = createRaceLife({ scene: new THREE.Scene(), visualsV2: true, createRaceWear: stub });
        const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
        camera.position.set(0, 1, 0);
        camera.lookAt(0, 0.9, 100);
        const opps = [];
        for (let k = 0; k < 5; k++) {
            const oppState = { x: (k - 2) * 1.8, z: 12 + 11 * k, heading: 0, vForward: 70, vLateral: 0, yawRate: 0, slip: 0, steer: 0, throttlePedal: 0.8, brakePedal: 0 };
            const oppRig = buildCar();
            const opp = { sim: { state: oppState, recovering: false, lastProgress: 0.3 }, overtakeActive: false, finishTick: null, rig: oppRig, drivetrain: { visualRpm: 10500 }, emitter: { hero: new Float64Array(2) } };
            life.attachRival(opp, k);
            opps.push(opp);
        }
        life.attachPlayer(rig);
        life.setWet(true);
        life.forcedLampState = 2;
        const records = new Float32Array(24 * EMITTER_FLOATS);
        const ctx = { race: null, sim: { recovering: false, lastProgress: 0.3 }, state, camera, lit: 2, elapsed: 0.7, racing: true, reducedMotion: false, motionScale: 1, onboard: true, night: false, wet: true, cutSerial: 0 };
        const oppSurface = { height: 0, gradient: 0, bank: 0 };
        const oppDyn = { gLong: 0, gLat: 0 };
        // The whole probe frame: five rivals' rigs and raceLife (no bare rig of its own).
        return (i) => {
            camera.position.z = i * 0.02;
            camera.updateMatrixWorld();
            for (let k = 0; k < 5; k++) {
                const s = opps[k].sim.state;
                s.z = camera.position.z + 12 + 11 * k + 6 * Math.sin(i * 0.01 + k);
                updateCarRig(opps[k].rig, s, oppSurface, 1 / 60, oppDyn);
            }
            ctx.onboard = (i & 511) < 400;
            life.setFlickerSafe((i & 1023) < 100);
            if (i % 300 < 60) {
                life.gridFrame(1 / 60, ctx);
            } else {
                life.frame(1 / 60, ctx);
            }
            life.lampEmitters(records);
        };
    }
    const sink = [];
    return (i) => {
        const phase = (i % 600) / 600;
        state.vForward = phase < 0.2 ? 3 * phase : 12 + 70 * phase;
        state.yawRate = 0.2 * Math.sin(i * 0.01);
        out.steerAngle = 0.3 * Math.sin(i * 0.01);
        dyn.gLong = phase < 0.1 ? 11.3 * phase * 10 + 0.5 : 6 * Math.sin(i * 0.02);
        dyn.gLat = 18 * Math.sin(i * 0.013);
        dyn.throttle = 0.5 + 0.5 * Math.sin(i * 0.03);
        dyn.brake = 0.25 - 0.25 * Math.sin(i * 0.03);
        dyn.spin = 0.2 * phase;
        dyn.rumble = 0.003 * Math.sin(i * 0.3);
        lifeRig.rpm = 8800 + 3000 * phase + 17 * Math.sin(i * 0.7);
        lifeRig.shifted = i % 120 === 0 ? 1 : 0;
        lifeRig.gear = 2 + ((i / 120) | 0) % 6;
        lifeRig.snap = i % 1000 === 500;
        updateCarRig(rig, state, surface, 1 / 60 + 1e-4 * Math.sin(i), dyn);
        if (mode === 'life') {
            lifeBare.rpm = lifeRig.rpm;
            bareState[LIFE_IN.DT] = 1 / 60 + 1e-4 * Math.sin(i);
            bareState[LIFE_IN.SPEED] = state.vForward;
            bareState[LIFE_IN.G_LONG] = dyn.gLong;
            bareState[LIFE_IN.THROTTLE] = dyn.throttle;
            bareState[LIFE_IN.SPIN] = dyn.spin;
            advanceLife(bareState, lifeBare);
            grid[0] = i / 60 + 0.013;
            gridRevsInto(grid, 0, i & 3, 3);
        }
        if (mode === 'leak') {
            sink[i & 1] = { i };
        }
    };
}
