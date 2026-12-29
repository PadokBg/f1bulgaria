/**
 * Shift feel (living cockpit QA, plan v2 §8, conflict X3): the chassis' own
 * upshift dip (carLife F2, through car.js updateCarRig) and the head's shift
 * kick (camera.js shiftKick → headMotion) land on the same frames, and the
 * view is what the player feels. Their sum must stay inside one budget.
 *
 * A standing start on Monza's grid through the real pipeline, as Game's
 * #step runs it: the sim at 120 Hz on full throttle (read only), the
 * presentation drivetrain and the guarded shift latch, the player's rig with
 * its life (the latched shift one frame late, as Game feeds it), and the
 * onboard chase camera in each style. The same drive runs in variants that
 * drop the chassis kick (life.shifted held at 0), the head kick (no
 * shiftKick) or the whole life (dyn.life null); the sim path is identical in
 * all of them, so the differences between the camera's world pitch traces
 * are exactly the shift's (or the life's) share of the view.
 *
 * - X3 joint budget: on the full-load 1→2 upshift the view's world pitch
 *   moves at most 0.20° from where it would be without either kick, at 30,
 *   60 and 144 Hz, in both styles.
 * - Q2 numbers (printed, for the lead): the launch's nose-up (the chassis
 *   spring alone, and the view with and without the life), the head's squat
 *   pitch (headMotion `squatPitch`), and when each peaks after the throttle.
 * - W7.5: braking now steps down through every gear, two or three shifts
 *   within half a second. Their kicks add up on the head; all of them together
 *   stay far inside one upshift's.
 *
 *   node scripts/game/shift-feel-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createChaseCamera } from '../../resources/js/game/camera.js';
import { buildCar, updateCarRig } from '../../resources/js/game/car.js';
import { LIFE_OUT, createLife } from '../../resources/js/game/carLife.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { createCockpitEvents } from '../../resources/js/game/cockpitEvents.js';
import { createDrivetrain, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import { HEAD_MOTION_TUNING } from '../../resources/js/game/headMotion.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { createPresentationFeed } from '../../resources/js/game/presentationLatches.js';
import { createRace } from '../../resources/js/game/race.js';
import { createSimFromData } from '../../resources/js/game/sim.js';

const DEG = 180 / Math.PI;
const RATES = [30, 60, 144];
const STYLES = ['broadcast', 'pilot'];
/** X3: the world-pitch peak of a full-load 1→2 upshift, degrees. */
const JOINT_BUDGET_DEG = 0.2;
/** The window after the latched 1→2 shift in which its kicks play out (both decay under 5% by 0.6 s). */
const SHIFT_WINDOW = 0.6;
/** Parked on the grid first (s), so the life's launch edge is armed (it needs 0.5 s at rest). */
const GRID_SECONDS = 1;
/** Driven after the throttle goes down (s): the 1→2 comes at about 1.2 s, 2→3 well after the window. */
const DRIVE_SECONDS = 2.4;
/** W7.5: flat out into 6th, then full braking to a crawl (s); what its downshifts may move the view, degrees. */
const BRAKE_AT = 5;
const BRAKE_SECONDS = 2.2;
const DOWNSHIFT_BUDGET_DEG = 0.02;

const MONZA = JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8'));
const CIRCUIT = circuitFor(MONZA.slug);

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
};

/**
 * One standing start. Variant flags: `life` (dyn.life at all), `chassisKick`
 * (the life sees the latched shift), `headKick` (camera.shiftKick).
 *
 * @param {number} hz
 * @param {'broadcast'|'pilot'} style
 * @param {{life: boolean, chassisKick: boolean, headKick: boolean}} variant
 * @param {number} [seconds]  Driven after the throttle goes down
 * @param {number} [brakeAt]  Full brakes from here on (s)
 */
function drive(hz, style, variant, seconds = DRIVE_SECONDS, brakeAt = Infinity) {
    const race = createRace(createSimFromData(MONZA));
    const sim = race.player;
    const rig = buildCar();
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2200);
    const halo = new THREE.Group();
    camera.add(halo);
    const chase = createChaseCamera(camera, sim.track, { circuit: CIRCUIT, rig, halo, steeringWheel: new THREE.Group() });
    chase.setOnboardStyle(style);
    chase.setMode('onboard');
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const train = createDrivetrain(false);
    const life = createLife(0);
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, lockF: 0, lockR: 0, spin: 0, kerbSide: 0, rumble: 0, life: variant.life ? life : null };
    const input = { steer: 0, throttle: 0, brake: 0 };
    const render = {};
    const forward = new THREE.Vector3();
    const dt = 1 / hz;

    // Game #gridPlayer: the rig and the camera stuck to the slot.
    updateCarRig(rig, sim.state, sim.surface, 1);
    chase.snap(sim.state, sim.surface);

    // The start procedure (#launchFrame): parked, revving, the eye holding.
    for (let i = 0; i < Math.round(GRID_SECONDS * hz); i++) {
        life.rpm = 9500;
        life.snap = i === 0;
        life.shifted = 0;
        life.gear = 1;
        updateCarRig(rig, sim.state, sim.surface, dt, dyn);
        chase.holdParked(dt);
    }
    // Lights out: the grid revs carry into the drive (Game copies launchRpm).
    train.visualRpm = 9500;
    input.throttle = 1;

    const rows = [];
    const downshifts = [];
    let simTime = 0;
    let lastGuardedShift = 0;
    let shiftAt = null;
    for (let i = 0; i < Math.round(seconds * hz); i++) {
        const t = (i + 1) * dt;
        if (t > brakeAt) {
            input.throttle = 0;
            input.brake = 1;
        }
        const wasRecovering = sim.recovering;
        while (simTime + FIXED_DT <= t + 1e-9) {
            sim.tick(input);
            simTime += FIXED_DT;
        }
        const state = sim.state;
        Object.assign(render, state);
        dyn.gLong = state.out?.ax ?? 0;
        dyn.gLat = state.out?.ay ?? state.yawRate * state.vForward;
        dyn.brake = state.brakePedal ?? 0;
        dyn.throttle = state.throttlePedal ?? input.throttle;
        dyn.lockF = state.out?.lockF ?? 0;
        dyn.lockR = state.out?.lockR ?? 0;
        dyn.spin = state.out?.spin ?? 0;
        dyn.kerbSide = state.out?.kerbSide ?? (sim.onKerb ? 1 : 0);
        dyn.rumble = chase.rumble;
        life.rpm = train.visualRpm;
        life.shifted = variant.chassisKick ? lastGuardedShift : 0;
        life.gear = train.gear;
        life.snap = false;
        life.recovering = sim.recovering === true;
        updateCarRig(rig, render, sim.surface, dt, dyn);
        chase.update(dt, render, sim, state.out);

        const gearBefore = train.gear;
        updateDrivetrain(train, state.vForward, input.throttle, dt);
        const dir = train.shifted;
        const latched = feed.shiftLatched(t, dir, train.gear, gearBefore, Math.abs(state.vForward),
            state.throttlePedal ?? input.throttle, wasRecovering, sim.recovering, false);
        if (latched) {
            if (variant.headKick) {
                chase.shiftKick(dir, train.gear - dir, events.shift.load);
            }
            if (shiftAt === null && dir > 0 && train.gear === 2) {
                shiftAt = t;
                assert.equal(events.shift.load, 1, 'the 1→2 on full throttle is a full-load shift');
            }
            if (dir < 0) {
                downshifts.push(t);
            }
        }
        lastGuardedShift = latched ? dir : 0;

        camera.getWorldDirection(forward);
        const lifeState = rig._dyn.lifeState;
        rows.push({
            t,
            view: Math.asin(forward.y) * DEG,
            spring: lifeState ? -lifeState[LIFE_OUT.SPRING_PITCH] * DEG : 0,
            head: chase.head.pitch * DEG,
            speed: state.vForward,
        });
    }
    chase.dispose();
    return { rows, shiftAt, downshifts, launches: rig._dyn.lifeState ? rig._dyn.lifeState[LIFE_OUT.LAUNCHES] : 0 };
}

/** The largest |a − b| over [from, from + span] (s), and when. */
function peakDifference(a, b, from, span) {
    let peak = 0;
    let at = from;
    for (let i = 0; i < a.rows.length; i++) {
        const t = a.rows[i].t;
        if (t < from || t > from + span) {
            continue;
        }
        const d = a.rows[i].view - b.rows[i].view;
        if (Math.abs(d) > Math.abs(peak)) {
            peak = d;
            at = t;
        }
    }
    return { peak, after: at - from };
}

/** The highest value of `key` (relative to its value at t = 0) over [0, span], and when. */
function peakRise(run, key, span, sign = 1) {
    const base = run.rows[0][key];
    let peak = 0;
    let at = 0;
    for (const row of run.rows) {
        if (row.t > span) {
            break;
        }
        const d = sign * (row[key] - base);
        if (d > peak) {
            peak = d;
            at = row.t;
        }
    }
    return { peak, at };
}

const FULL = { life: true, chassisKick: true, headKick: true };
const NO_KICKS = { life: true, chassisKick: false, headKick: false };
const CHASSIS_ONLY = { life: true, chassisKick: true, headKick: false };
const NO_LIFE = { life: false, chassisKick: false, headKick: true };
const NO_LIFE_NO_KICK = { life: false, chassisKick: false, headKick: false };

const started = performance.now();
const results = [];
for (const style of STYLES) {
    for (const hz of RATES) {
        const full = drive(hz, style, FULL);
        const noKicks = drive(hz, style, NO_KICKS);
        const chassisOnly = drive(hz, style, CHASSIS_ONLY);
        const noLife = drive(hz, style, NO_LIFE);
        const noLifeNoKick = drive(hz, style, NO_LIFE_NO_KICK);
        results.push({ style, hz, full, noKicks, chassisOnly, noLife, noLifeNoKick });
    }
}

check('the drive is a real standing start: one launch edge and a full-load 1→2 in every run', () => {
    for (const { style, hz, full, noKicks, chassisOnly } of results) {
        for (const run of [full, noKicks, chassisOnly]) {
            assert.equal(run.launches, 1, `${style} ${hz} Hz: one launch edge`);
            assert.ok(run.shiftAt !== null && run.shiftAt > 0.6 && run.shiftAt < 2, `${style} ${hz} Hz: the 1→2 at ${run.shiftAt} s`);
        }
        assert.equal(full.shiftAt, noKicks.shiftAt, 'the variants drive the same path');
    }
});

const table = [];
check(`X3: the full-load 1→2 upshift moves the view's world pitch at most ${JOINT_BUDGET_DEG}° (chassis dip + head kick), 30/60/144 Hz, both styles`, () => {
    for (const { style, hz, full, noKicks, chassisOnly } of results) {
        const joint = peakDifference(full, noKicks, full.shiftAt, SHIFT_WINDOW);
        const chassis = peakDifference(chassisOnly, noKicks, full.shiftAt, SHIFT_WINDOW);
        const head = peakDifference(full, chassisOnly, full.shiftAt, SHIFT_WINDOW);
        table.push({ style, hz, joint, chassis, head });
        assert.ok(Math.abs(joint.peak) <= JOINT_BUDGET_DEG, `${style} ${hz} Hz: ${joint.peak.toFixed(3)}° joint`);
        assert.ok(chassis.peak < 0 && head.peak < 0, `${style} ${hz} Hz: both kicks dip the view (nose down, head forward)`);
    }
    const byStyle = (style) => table.filter((row) => row.style === style).map((row) => Math.abs(row.joint.peak));
    for (const style of STYLES) {
        const peaks = byStyle(style);
        assert.ok(Math.max(...peaks) / Math.min(...peaks) < 1.15, `${style}: 30/60/144 Hz agree within 15% (${peaks.map((p) => p.toFixed(3)).join('/')})`);
    }
});

const braking = [];
check(`W7.5: the downshifts of a full braking zone together move the view's world pitch at most ${DOWNSHIFT_BUDGET_DEG}°, 30/60/144 Hz, both styles`, () => {
    for (const style of STYLES) {
        for (const hz of RATES) {
            const full = drive(hz, style, FULL, BRAKE_AT + BRAKE_SECONDS, BRAKE_AT);
            const still = drive(hz, style, CHASSIS_ONLY, BRAKE_AT + BRAKE_SECONDS, BRAKE_AT);
            const { downshifts } = full;
            const kicks = peakDifference(full, still, BRAKE_AT, BRAKE_SECONDS);
            braking.push({ style, hz, downshifts, kicks });
            assert.ok(downshifts.length >= 4, `${style} ${hz} Hz: ${downshifts.length} downshifts`);
            assert.ok(kicks.peak !== 0 && Math.abs(kicks.peak) <= DOWNSHIFT_BUDGET_DEG, `${style} ${hz} Hz: ${kicks.peak.toFixed(4)}°`);
        }
    }
});

const launch = [];
check('Q2 launch: the chassis nose-up peaks first, the head squat after it; both in the view', () => {
    for (const { style, hz, full, noLifeNoKick } of results) {
        // Up to the 1→2 (its kicks are the check above).
        const span = full.shiftAt - 0.02;
        const spring = peakRise(full, 'spring', span);
        // The head's squat looks up (+pitch): relative to the parked head.
        const head = peakRise(full, 'head', span);
        const view = peakRise(full, 'view', span);
        const viewNoLife = peakRise(noLifeNoKick, 'view', span);
        // At the chassis peak: the view with and without the life (the nose-up's own share of the view).
        const at = full.rows.findIndex((row) => row.t === spring.at);
        const atSpring = full.rows[at].view - full.rows[0].view;
        const atSpringNoLife = noLifeNoKick.rows[at].view - noLifeNoKick.rows[0].view;
        launch.push({ style, hz, spring, head, view, viewNoLife, span, atSpring, atSpringNoLife });
        assert.ok(spring.peak > 0.3, `${style} ${hz} Hz: the chassis nose-up (${spring.peak.toFixed(3)}°)`);
        assert.ok(spring.at < head.at, `${style} ${hz} Hz: the chassis peaks (${spring.at.toFixed(3)} s) before the head (${head.at.toFixed(3)} s)`);
        assert.ok(view.peak > viewNoLife.peak, `${style} ${hz} Hz: the life adds to the view's launch pitch`);
    }
});

const seconds = ((performance.now() - started) / 1000).toFixed(1);
const fmt = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(3)}°`;
console.log('  X3 1→2 upshift, the view\'s world pitch vs no kicks (peak within 0.6 s of the latch):');
for (const row of table) {
    console.log(`    ${row.style.padEnd(9)} ${String(row.hz).padStart(3)} Hz: joint ${fmt(row.joint.peak)} at +${Math.round(row.joint.after * 1000)} ms `
        + `(chassis ${fmt(row.chassis.peak)} at +${Math.round(row.chassis.after * 1000)} ms, head ${fmt(row.head.peak)} at +${Math.round(row.head.after * 1000)} ms)`);
}
console.log('  W7.5 braking to a crawl: the downshift kicks in the view\'s world pitch:');
for (const row of braking) {
    const gaps = row.downshifts.slice(1).map((at, i) => at - row.downshifts[i]);
    console.log(`    ${row.style.padEnd(9)} ${String(row.hz).padStart(3)} Hz: ${row.downshifts.length} downshifts, the closest ${Math.min(...gaps).toFixed(3)} s apart, together ${row.kicks.peak >= 0 ? '+' : ''}${row.kicks.peak.toFixed(4)}°`);
}
console.log(`  Q2 launch (squatPitch ${HEAD_MOTION_TUNING.squatPitch}; peaks from the throttle to the 1→2 at ${launch[0].span.toFixed(2)} s):`);
for (const row of launch) {
    console.log(`    ${row.style.padEnd(9)} ${String(row.hz).padStart(3)} Hz: chassis spring ${fmt(row.spring.peak)} at ${Math.round(row.spring.at * 1000)} ms, `
        + `head squat ${fmt(row.head.peak)} at ${Math.round(row.head.at * 1000)} ms; view at the chassis peak ${fmt(row.atSpring)} `
        + `(without the life ${fmt(row.atSpringNoLife)}), view peak ${fmt(row.view.peak)} at ${Math.round(row.view.at * 1000)} ms `
        + `(without the life ${fmt(row.viewNoLife.peak)} at ${Math.round(row.viewNoLife.at * 1000)} ms)`);
}
console.log(`shift-feel-selftest: ${checks} checks passed (${results.length * 5} drives, ${seconds} s)`);
