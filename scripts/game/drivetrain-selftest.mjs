/**
 * The automatic gearbox's downshifts (drivetrain.js; step 7 W7.5, owner
 * decisions D4 and W7-D9) and what the wheel shows of them:
 *
 * - braking steps down as soon as the lower gear turns at most 10,000 rpm:
 *   the gear at each speed, at 30, 60 and 120 fps;
 * - on the official ghosts (public/game-ghosts, 24 circuits), at the speeds
 *   live play and the TV replay feed the box: no two shifts within 0.12 s,
 *   no up-and-down pair within 0.3 s, the same gears at every frame rate;
 * - a replay seek lands in its gear in one update;
 * - BRAKING_DOWNSHIFT = 0 is the box before W7; the upshifts and the manual
 *   box are its own either way. Both boxes run from copies with the constant
 *   set, so this file holds whichever ships (cockpit-actions-selftest pins that);
 * - the shift lights of those laps, through the real cockpitActions.js and
 *   cockpitDisplay.js: braking lights no LED more than three times in any
 *   second and none with the flashes off; after an upshift they are the revs;
 * - no allocation per frame.
 *
 *   node scripts/game/drivetrain-selftest.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DISPLAY_LIGHTS, createCockpitDisplay, shiftLightCount } from '../../resources/js/game/cockpitDisplay.js';
import { LED_MODE, createCockpitEvents } from '../../resources/js/game/cockpitEvents.js';
import { DOWNSHIFT, GEAR_TOP, IDLE, SHIFT_RPM, UPSHIFT, shiftDown, shiftEta, shiftUp } from '../../resources/js/game/drivetrain.js';
import { FRAME_DT, FRAME_STRIDE, createReplayDriver, createReplayOut } from '../../resources/js/game/replayDriver.js';
import { createSimFromData, decodeFrames } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

/**
 * The game's box and its shift-light actions with BRAKING_DOWNSHIFT at `rpm`.
 *
 * @param {number} rpm
 * @returns {Promise<typeof import('../../resources/js/game/drivetrain.js') & typeof import('../../resources/js/game/cockpitActions.js')>}
 */
async function boxWith(rpm) {
    const folder = mkdtempSync(join(tmpdir(), 'padok-box-'));
    writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
    for (const name of ['drivetrain.js', 'cockpitActions.js', 'cockpitEvents.js', 'cockpitLayout.js']) {
        const source = readFileSync(new URL(`../../resources/js/game/${name}`, import.meta.url), 'utf8');
        const parts = source.split(/^export const BRAKING_DOWNSHIFT = \d+;$/m);
        assert.equal(parts.length, name === 'drivetrain.js' ? 2 : 1, `${name}: the constant stands once, in drivetrain.js`);
        writeFileSync(join(folder, name), parts.join(`export const BRAKING_DOWNSHIFT = ${rpm};`));
    }
    const load = (name) => import(pathToFileURL(join(folder, name)).href);
    const modules = { ...await load('drivetrain.js'), ...await load('cockpitActions.js') };
    rmSync(folder, { recursive: true, force: true });
    return modules;
}

/** The cap the owner is asked for (W7-D9), in rpm. */
const CAP = 10000;
const box = await boxWith(CAP);
const oldBox = await boxWith(0);
const { createDrivetrain, updateDrivetrain } = box;

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeBraking(process.argv[3] === 'leak'));
    process.exit(0);
}

const RATES = [30, 60, 120];
const KPH = 3.6;
/** The plan's acceptance (W7.5): seconds between any two shifts, and between an upshift and a downshift. */
const SHIFT_GAP = 0.12;
const PAIR_GAP = 0.3;
/** Shift lights: the longest second of one LED, and the rest of one that went dark after a downshift (s). */
const LED_FLASHES = 3;
const LED_REST = 0.35;
const EPS = 1e-9;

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

const rpmFor = (speed, gear) => IDLE + (speed / GEAR_TOP[gear - 1]) * (SHIFT_RPM - IDLE);
const speedAt = (rpm, gear) => (GEAR_TOP[gear - 1] * (rpm - IDLE)) / (SHIFT_RPM - IDLE);

// ── The ghosts' speeds ────────────────────────────────────────────────────
const publicFile = (path) => new URL(`../../public/${path}`, import.meta.url);

/**
 * Forward speeds of a recorded lap at `fps`, as live play reads them: the
 * 60 Hz positions' differences, linear in between.
 *
 * @param {Float32Array} frames
 * @param {number} fps
 * @returns {number[]}
 */
function liveSpeeds(frames, fps) {
    const pairs = Math.floor(frames.length / FRAME_STRIDE) - 1;
    const raw = new Float64Array(pairs);
    for (let i = 0; i < pairs; i++) {
        const a = i * FRAME_STRIDE;
        const b = a + FRAME_STRIDE;
        raw[i] = ((frames[b] - frames[a]) * Math.sin(frames[a + 2]) + (frames[b + 1] - frames[a + 1]) * Math.cos(frames[a + 2])) / FRAME_DT;
    }
    const speeds = [];
    for (let k = 0; k / fps <= (pairs - 1) * FRAME_DT; k++) {
        const at = k / fps / FRAME_DT;
        const i = Math.min(pairs - 2, Math.floor(at));
        speeds.push(raw[i] + (raw[i + 1] - raw[i]) * (at - i));
    }
    return speeds;
}

/** The same lap as the TV replay reads it: replayDriver.js's smoothed speed. */
function replaySpeeds(track, frames, fps) {
    const driver = createReplayDriver(track);
    const out = createReplayOut();
    const speeds = [];
    for (let t = 0; t < frames.length / FRAME_STRIDE - 1; t += 1 / fps / FRAME_DT) {
        driver.sample(frames, t, out);
        speeds.push(out.vForward);
    }
    return speeds;
}

const laps = readdirSync(publicFile('game-ghosts')).filter((name) => name.endsWith('.json')).sort().map((file) => {
    const slug = file.slice(0, -5);
    const frames = decodeFrames(JSON.parse(readFileSync(publicFile(`game-ghosts/${file}`), 'utf8')).frames);
    const { track } = createSimFromData(JSON.parse(readFileSync(publicFile(`game-tracks/${file}`), 'utf8')));
    const speeds = { live: {}, replay: {} };
    for (const fps of RATES) {
        speeds.live[fps] = liveSpeeds(frames, fps);
        speeds.replay[fps] = replaySpeeds(track, frames, fps);
    }
    return { slug, speeds };
});

/** The box over a lap: every shift after the first frame (which only catches up with the lap's speed). */
function shiftsOf(speeds, fps, module = box) {
    const train = module.createDrivetrain(false);
    const shifts = [];
    speeds.forEach((speed, k) => {
        const from = train.gear;
        module.updateDrivetrain(train, speed, k > 0 && speed > speeds[k - 1] ? 1 : 0, 1 / fps);
        if (k > 0 && train.gear !== from) {
            shifts.push({ t: k / fps, from, to: train.gear, speed, rpm: train.rpm, shifted: train.shifted });
        }
    });
    return shifts;
}
const gearsOf = (shifts) => shifts.map((shift) => shift.to).join('');

// ── The rule ──────────────────────────────────────────────────────────────
check('braking shows 7th below 205 km/h, 6th below 171, 5th below 140, 4th below 111, 3rd below 84, at every rate and however hard', () => {
    const points = [7, 6, 5, 4, 3, 2, 1].map((gear) => [gear, speedAt(CAP, gear)]);
    assert.deepEqual(points.map(([, speed]) => Math.round(speed * KPH)), [205, 171, 140, 111, 84, 61, 40]);
    for (const fps of RATES) {
        for (const decel of [3, 12, 25, 45]) {
            const speeds = [];
            for (let v = 90; v > 2.5; v -= decel / fps) speeds.push(v);
            const shifts = shiftsOf(speeds, fps);
            assert.equal(gearsOf(shifts), '7654321', `${fps} fps, ${decel} m/s²: one gear at a time`);
            for (const [i, [gear, point]] of points.entries()) {
                const late = point - shifts[i].speed;
                assert.ok(late >= 0 && late <= decel / fps + EPS, `${fps} fps, ${decel} m/s²: ${gear} comes ${late.toFixed(3)} m/s under its point`);
                assert.ok(shifts[i].rpm <= CAP + EPS, `into ${gear} at ${shifts[i].rpm.toFixed(0)} rpm`);
                assert.equal(shifts[i].shifted, -1, 'announced for the ear and the paddles');
            }
        }
    }
});

check('a caller without a frame time (the rivals with v2 off) steps down through the same gears', () => {
    for (const fps of RATES) {
        const train = createDrivetrain(false);
        updateDrivetrain(train, 90, 1);
        let gears = '';
        for (let v = 90; v > 2.5; v -= 25 / fps) {
            const from = train.gear;
            updateDrivetrain(train, v, 0);
            if (train.gear !== from) gears += train.gear;
        }
        assert.equal(gears, '7654321', `${fps} fps`);
    }
});

check('however hard the car stops, two steps are 0.12 s apart', () => {
    // 70 m/s² is more than brakes and drag make together (61 at top speed): below 140 km/h the gears come due faster than that.
    for (const fps of RATES) {
        const speeds = [];
        for (let v = 90; v > 17.5; v -= 70 / fps) speeds.push(v);
        const shifts = shiftsOf(speeds, fps);
        assert.equal(gearsOf(shifts), '76543', `${fps} fps`);
        const gaps = shifts.slice(1).map((shift, i) => shift.t - shifts[i].t);
        assert.ok(Math.min(...gaps) >= SHIFT_GAP - EPS && Math.min(...gaps) <= SHIFT_GAP + 1 / fps, `${fps} fps: ${gaps.map((gap) => gap.toFixed(3))} s`);
    }
});

check('a stab on the brake right after an upshift waits 0.3 s, and a car back on the throttle by then keeps its gear; two gears due at once (a wall) do not wait', () => {
    for (const fps of RATES) {
        const train = createDrivetrain(false);
        let speed = 25;
        let time = 0;
        const step = (accel) => {
            time += 1 / fps;
            speed += accel / fps;
            updateDrivetrain(train, speed, accel > 0 ? 1 : 0, 1 / fps);
        };
        while (train.gear < 4) step(12);
        const upshift = time;
        while (train.shifted >= 0) step(-40);
        assert.ok(time - upshift >= PAIR_GAP - EPS && time - upshift <= PAIR_GAP + 2 / fps, `${fps} fps: back in 3rd after ${(time - upshift).toFixed(3)} s`);
        assert.equal(train.gear, 3);

        const stabbed = createDrivetrain(false);
        for (const v of [28, 30, 31]) updateDrivetrain(stabbed, v, 1, 1 / fps);
        assert.equal(stabbed.gear, 4);
        for (let v = 31; v > 22; v -= 40 / fps) updateDrivetrain(stabbed, v, 0, 1 / fps);
        assert.ok(rpmFor(22, 3) <= CAP, '3rd is due');
        for (let v = 22; v < 35; v += 10 / fps) {
            updateDrivetrain(stabbed, v, 1, 1 / fps);
            assert.equal(stabbed.gear, 4, `${fps} fps: no step down while the speed rises (${v.toFixed(1)} m/s)`);
        }

        const crashed = createDrivetrain(false);
        for (const v of [60, 66, 66.5]) updateDrivetrain(crashed, v, 1, 1 / fps);
        assert.equal(crashed.gear, 7);
        updateDrivetrain(crashed, 12, 0, 1 / fps);
        assert.equal(crashed.gear, 2, '66 → 12 m/s in one frame: 2nd at once');
        assert.equal(crashed.shifted, -1, 'one shift for the ear');
    }
});

check('coasting on the throttle\'s edge, standing and reversing never hunt: a wavering speed stays in its gear', () => {
    for (const speed of [15, 24, 31, 39, 48, 58, 75]) {
        for (const from of [90, 3]) {
            const train = createDrivetrain(false);
            const way = Math.sign(speed - from);
            for (let v = from; way * (speed - v) > 0; v += way * 0.2) updateDrivetrain(train, v, 1, 1 / 60);
            updateDrivetrain(train, speed + 0.4, 0, 1 / 60);
            for (let i = 0; i < 40; i++) updateDrivetrain(train, speed - 0.4, 0, 1 / 60);
            const { gear } = train;
            for (let i = 0; i < 600; i++) {
                updateDrivetrain(train, speed + 0.4 * Math.sin(i * 2.4), i % 3 / 2, 1 / 60);
                assert.equal(train.gear, gear, `around ${speed} m/s from ${from}`);
            }
        }
    }
    const parked = createDrivetrain(false);
    for (const v of [30, 1.9, 0, -2, -5, -0.1, 0, 3]) updateDrivetrain(parked, v, 0, 1 / 60);
    assert.deepEqual([parked.gear, parked.reverse], [1, false], 'off reverse in 1st');
});

// ── The ghosts' laps ──────────────────────────────────────────────────────
check(`${laps.length} ghost laps, live and replayed, at 30, 60 and 120 fps: no two shifts within ${SHIFT_GAP} s, no up-and-down pair within ${PAIR_GAP} s, one gear a shift`, () => {
    assert.equal(laps.length, 24, 'every circuit has its ghost');
    let shortest = Infinity;
    let pair = Infinity;
    let downshifts = 0;
    let highest = 0;
    for (const { slug, speeds } of laps) {
        for (const [kind, byRate] of Object.entries(speeds)) {
            for (const fps of RATES) {
                const shifts = shiftsOf(byRate[fps], fps);
                shifts.forEach((shift, i) => {
                    const label = `${slug}, ${kind}, ${fps} fps at ${shift.t.toFixed(2)} s: ${shift.from} → ${shift.to}`;
                    assert.equal(Math.abs(shift.to - shift.from), 1, label);
                    if (shift.to < shift.from) {
                        downshifts++;
                        highest = Math.max(highest, shift.rpm);
                    }
                    if (i === 0) return;
                    const before = shifts[i - 1];
                    const gap = shift.t - before.t;
                    assert.ok(gap >= SHIFT_GAP - EPS, `${label}, ${gap.toFixed(3)} s after ${before.from} → ${before.to}`);
                    shortest = Math.min(shortest, gap);
                    if (shift.shifted !== before.shifted) {
                        assert.ok(gap >= PAIR_GAP - EPS, `${label}, ${gap.toFixed(3)} s after ${before.from} → ${before.to}`);
                        pair = Math.min(pair, gap);
                    }
                });
            }
        }
    }
    // carEffects.js's exhaust flame has to be gated above this share of SHIFT_RPM.
    assert.ok(highest <= CAP + EPS, `${highest.toFixed(0)} rpm after a downshift`);
    console.log(`  shortest gap ${shortest.toFixed(3)} s, shortest up-and-down pair ${pair.toFixed(3)} s, ${downshifts} downshifts, `
        + `at most ${highest.toFixed(0)} rpm after one (${(highest / SHIFT_RPM).toFixed(3)} of SHIFT_RPM)`);
});

check('the same gears at 30, 60 and 120 fps on every ghost lap, but for a speed that only grazes a shift point', () => {
    const grazes = [];
    for (const { slug, speeds } of laps) {
        for (const [kind, byRate] of Object.entries(speeds)) {
            const expected = gearsOf(shiftsOf(byRate[120], 120));
            for (const fps of [30, 60]) {
                if (gearsOf(shiftsOf(byRate[fps], fps)) === expected) continue;
                // Sampled at another rate, a lap's highest speed before a corner can differ by millimetres a second.
                const agrees = [-0.01, 0.01].some((offset) => gearsOf(shiftsOf(byRate[fps].map((v) => v + offset), fps)) === expected);
                assert.ok(agrees, `${slug}, ${kind}: other gears at ${fps} fps than at 120`);
                grazes.push(`${slug} ${kind} ${fps} fps`);
            }
        }
    }
    assert.ok(grazes.length <= 2, `too many laps need the 1 cm/s: ${grazes}`);
    console.log(`  equal on ${laps.length * 4 - grazes.length} of ${laps.length * 4} comparisons; within 1 cm/s of a shift point: ${grazes.join(', ') || 'none'}`);
});

check('a replay seek or loop wrap takes every due gear in one update, whenever the last shift was', () => {
    const playedTo = (speeds, index, module) => {
        const train = module.createDrivetrain(false);
        for (let k = Math.max(0, index - 1200); k <= index; k++) module.updateDrivetrain(train, speeds[k], 1, 1 / 60);
        return train;
    };
    // How many gears a seek lands from the one continuous play shows there: a
    // speed alone cannot say whether the car speeds up or slows down in it.
    const off = { now: [0, 0, 0, 0, 0, 0, 0, 0], before: [0, 0, 0, 0, 0, 0, 0, 0] };
    let jumps = 0;
    let settling = 0;
    for (const { slug, speeds } of laps) {
        const lap = speeds.replay[60];
        for (let from = 400; from < lap.length; from += 1013) {
            for (let to = 200; to < lap.length; to += 397) {
                for (const [name, module] of [['now', box], ['before', oldBox]]) {
                    const train = playedTo(lap, from, module);
                    const { gear, shiftTimer } = train;
                    module.updateDrivetrain(train, lap[to], 1, 1 / 60);
                    off[name][Math.abs(train.gear - playedTo(lap, to, module).gear)]++;
                    if (module === oldBox) continue;
                    const label = `${slug}: ${(lap[from] * KPH).toFixed(0)} → ${(lap[to] * KPH).toFixed(0)} km/h, ${gear} → ${train.gear}`;
                    assert.ok(train.rpm <= UPSHIFT, `${label}: a higher gear is due`);
                    if (lap[to] >= lap[from] || train.gear === 1) continue;
                    const due = rpmFor(lap[to], train.gear - 1) <= CAP;
                    if (Math.abs(train.gear - gear) > 1) {
                        jumps++;
                        if (shiftTimer < SHIFT_GAP) settling++;
                        assert.ok(!due, `${label}: a lower gear is due`);
                    } else if (due) {
                        // One gear is what braking itself asks for: it waits for the last shift, as always.
                        assert.ok(shiftTimer < PAIR_GAP, `${label}: a lower gear is due`);
                    }
                }
            }
        }
    }
    assert.ok(jumps > 100 && settling > 0, `${jumps} seeks over several gears down, ${settling} of them within ${SHIFT_GAP} s of a shift`);
    assert.ok(off.now.slice(3).every((count) => count === 0), 'never more than two gears from continuous play');
    const row = (counts) => counts.map((count, gears) => `${gears}: ${count}`).filter((_, gears) => counts[gears] > 0).join(', ');
    console.log(`  gears off continuous play after a seek: ${row(off.now)} (the box before W7: ${row(off.before)})`);
});

// ── What did not change ───────────────────────────────────────────────────
check('BRAKING_DOWNSHIFT = 0 is the box before W7: it steps down below 7,350 rpm only, all due gears at once', () => {
    assert.equal(DOWNSHIFT, 7350);
    let frames = 0;
    for (const { slug, speeds } of laps) {
        for (const lap of [speeds.live[60], speeds.replay[60]]) {
            const train = oldBox.createDrivetrain(false);
            let gear = 1;
            for (const speed of lap) {
                oldBox.updateDrivetrain(train, speed, 1, 1 / 60);
                while (gear < 8 && rpmFor(speed, gear) > 11900) gear++;
                while (gear > 1 && rpmFor(speed, gear) < 7350) gear--;
                assert.equal(train.gear, gear, `${slug} at ${(speed * KPH).toFixed(1)} km/h`);
                assert.equal(train.rpm, rpmFor(speed, gear));
                frames++;
            }
        }
    }
    const braking = [];
    for (let v = 90; v > 15; v -= 0.5) braking.push(v);
    assert.deepEqual(shiftsOf(braking, 60, oldBox).map(({ speed }) => Math.round(speed * KPH)), [139, 113, 95, 77, 61], '8th down to 140 km/h');
    console.log(`  ${frames} frames`);
});

check('upshifts, the needle and the note on the throttle are the old box\'s, and the manual box only shifts by hand', () => {
    for (const fps of RATES) {
        const now = createDrivetrain(false);
        const before = oldBox.createDrivetrain(false);
        for (let v = 0; v < 92; v += 10 / fps) {
            updateDrivetrain(now, v, 1, 1 / fps);
            oldBox.updateDrivetrain(before, v, 1, 1 / fps);
            assert.deepEqual(now, before, `${fps} fps at ${v.toFixed(2)} m/s`);
        }
        assert.equal(now.gear, 8);
        const manual = createDrivetrain(true);
        for (let i = 0; i < 5; i++) shiftUp(manual);
        for (let v = 60; v > 3; v -= 40 / fps) {
            updateDrivetrain(manual, v, 0, 1 / fps);
            assert.equal(manual.gear, 6, 'braking never moves the manual box');
        }
        shiftDown(manual);
        updateDrivetrain(manual, 3, 0, 1 / fps);
        assert.deepEqual([manual.gear, manual.shifted], [5, -1]);
    }
});

// ── The shift lights of those laps ────────────────────────────────────────
/**
 * A ghost's lap on the wheel's shift lights: the box, the driver's actions
 * and the display, as cockpit.js runs them. `see` gets every frame.
 */
function lampsOf(lap, fps, reducedMotion, see) {
    const dt = 1 / fps;
    const train = createDrivetrain(false);
    const events = createCockpitEvents();
    const actions = box.createCockpitActions();
    const display = createCockpitDisplay();
    const lights = display.object.getObjectByName('cockpit-display-lights').geometry.attributes;
    const { led } = DISPLAY_LIGHTS;
    const cores = Array.from({ length: led.count }, (_, index) => {
        const x = (index - (led.count - 1) / 2) * led.pitch;
        for (let i = 0; i < lights.position.count; i++) {
            if (Math.abs(lights.position.getX(i) - x) < 1e-7 && Math.abs(lights.position.getY(i) - led.y) < 1e-7
                && Math.abs(lights.position.getZ(i) - led.z) < 1e-7) return i * 4;
        }
        throw new Error(`no LED ${index}`);
    });
    const colors = lights.color.array;
    const lit = new Array(led.count).fill(false);
    const frame = {
        events, time: 0, rpm: IDLE, upshiftRpm: UPSHIFT, manual: false, limiter: false, gear: 1, throttle: 1, speedMs: 0, speedKph: 0, shiftEta: -1,
        launch: false, overtake: null, radio: 0, flagYellow: 0, flagBlue: 0, flagOnset: 0, replay: false, reducedMotion,
    };
    const back = Math.round(fps / 10);
    lap.forEach((speed, k) => {
        const accel = k >= back ? (speed - lap[k - back]) * fps / back : 0;
        const fromGear = train.gear;
        frame.throttle = accel > 0.5 ? 1 : 0;
        updateDrivetrain(train, speed, frame.throttle, dt);
        frame.time += dt;
        if (k > 0 && train.shifted !== 0) Object.assign(events.shift, { seq: events.shift.seq + 1, time: frame.time, dir: train.shifted, fromGear, load: frame.throttle });
        frame.rpm = train.visualRpm;
        frame.gear = train.gear;
        frame.speedMs = speed;
        frame.speedKph = speed * KPH;
        frame.shiftEta = shiftEta(train, speed, accel);
        const out = actions.update(frame, dt, null, 0);
        display.update(frame, dt, out);
        let count = 0;
        for (let i = 0; i < lit.length; i++) {
            const c = cores[i];
            lit[i] = Math.max(colors[c], colors[c + 1], colors[c + 2]) > 0.5;
            if (lit[i]) count++;
        }
        see({ t: k * dt, train, accel, lit, count, mode: out.led.mode });
    });
    display.dispose();
}

check(`the shift lights on the ghosts: braking lights no LED more than ${LED_FLASHES} times in any second (dark for ${LED_REST} s), none with the flashes off; after an upshift they are the revs`, () => {
    let flicks = 0;
    let worst = 0;
    let blips = 0;
    let held = 0;
    for (const { slug, speeds } of laps) {
        for (const fps of [30, 60]) {
            for (const reducedMotion of [false, true]) {
                const label = `${slug}, ${fps} fps${reducedMotion ? ', flashes off' : ''}`;
                const lit = new Array(DISPLAY_LIGHTS.led.count).fill(false);
                const darkAt = new Array(lit.length).fill(-1);
                const litAt = Array.from({ length: lit.length }, () => []);
                let sinceDown = Infinity;
                let steppedDown = false;
                let counting = true;
                lampsOf(speeds.live[fps], fps, reducedMotion, ({ t, train, accel, lit: now, count, mode }) => {
                    sinceDown += 1 / fps;
                    if (train.shifted !== 0) steppedDown = train.shifted < 0;
                    if (train.shifted < 0) sinceDown = 0;
                    // An upshift ends every rest, and so does the shift-point flash, which blinks by its own rule.
                    const counted = counting;
                    counting = mode === LED_MODE.REV;
                    if (!steppedDown || !counting) darkAt.fill(-1);
                    const braking = steppedDown && accel < -3;
                    if (!steppedDown && counting) {
                        assert.equal(count, shiftLightCount(train.visualRpm, UPSHIFT), `${label} at ${t.toFixed(2)} s: today's lights`);
                    }
                    if (braking && sinceDown < LED_REST) blips = Math.max(blips, count);
                    for (let i = 0; i < lit.length; i++) {
                        if (now[i] === lit[i]) continue;
                        lit[i] = now[i];
                        if (!lit[i]) {
                            darkAt[i] = steppedDown && counting && counted ? t : -1;
                            continue;
                        }
                        if (!steppedDown) continue;
                        if (counting && darkAt[i] >= 0) {
                            assert.ok(t - darkAt[i] >= LED_REST - EPS, `${label} at ${t.toFixed(2)} s: LED ${i} was dark for ${(t - darkAt[i]).toFixed(3)} s only`);
                        }
                        if (!braking) continue;
                        flicks++;
                        assert.equal(reducedMotion, false, `${label} at ${t.toFixed(2)} s: LED ${i} lights under braking`);
                        litAt[i].push(t);
                        while (litAt[i][0] <= t - 1) litAt[i].shift();
                        worst = Math.max(worst, litAt[i].length);
                        assert.ok(litAt[i].length <= LED_FLASHES, `${label} at ${t.toFixed(2)} s: LED ${i} lit ${litAt[i].length} times in a second`);
                    }
                    if (steppedDown && count < shiftLightCount(train.visualRpm, UPSHIFT)) held++;
                });
            }
        }
    }
    assert.ok(flicks > 0 && held > 0, 'the laps reach the rule');
    assert.ok(blips <= 5, `a blip at 10,000 rpm stays within the five green LEDs (${blips}): no red light under braking`);
    console.log(`  ${flicks} LED flicks, at most ${worst} of one LED in a second, at most ${blips} LEDs a blip`);
});

// ── Allocation ────────────────────────────────────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    check(`updateDrivetrain allocates nothing on TurboFan (median ${clean.toFixed(2)} B/frame; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `updateDrivetrain allocates ${clean.toFixed(1)} B/frame`);
    });
}

console.log(`Drivetrain: ${checks} checks pass.`);

/**
 * A frame loop of braking zones and restarts, 330 to 40 km/h and back.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeBraking(leak) {
    const train = createDrivetrain(false);
    // Speeds as already-boxed numbers, so the probe measures the box and not its caller.
    const speeds = Array.from({ length: 720 }, (_, i) => (i < 120 ? 92 - i * 0.67 : 12 + (i - 120) * 0.133));
    speeds.push('tagged');
    speeds.pop();
    const kept = new Array(64).fill(null);
    return (i) => {
        updateDrivetrain(train, speeds[i % 720], i % 720 < 120 ? 0 : 1, 1 / 60);
        if (leak) kept[i & 63] = { i };
    };
}
