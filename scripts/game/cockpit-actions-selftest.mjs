/**
 * The cockpit's driver actions (living cockpit, plan v2 §5.1 ACTIONS):
 * cockpitActions.js envelopes at 30, 60 and 144 Hz, the event rules (stale
 * drop, generation clear, gesture suppression), the LED decisions, and the
 * drivetrain exports they rely on (shiftEta, the downshift points).
 *
 *   node scripts/game/cockpit-actions-selftest.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    BUTTON_LIGHT, CLUTCH_BITE_SIDE, CLUTCH_FINGERS, DIGIT_FLEX_DEG, DOWNSHIFT_ECHO, FLAG_BLINK, INFO_WINDOW, LEFT_REGRIP,
    PULL_ENVELOPE, SHIFT_FLASH, THUMB_LEAN, createCockpitActions, litCount, pullEnvelope,
} from '../../resources/js/game/cockpitActions.js';
import {
    DIGIT, INFO_MODE, LAP_STATE, LAUNCH_PHASE, LED_MODE, OT_KIND, PADDLE, PILL, createActionOutputs, createCockpitEvents,
} from '../../resources/js/game/cockpitEvents.js';
import { COCKPIT_LAYOUT } from '../../resources/js/game/cockpitLayout.js';
import {
    BRAKING_DOWNSHIFT, CLUTCH_SPEED, DOWNSHIFT, GEAR_TOP, IDLE, SHIFT_RPM, UPSHIFT, createDrivetrain, shiftEta,
    shiftUp, updateDrivetrain,
} from '../../resources/js/game/drivetrain.js';
import { createGesture } from '../../resources/js/game/visorTimeline.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    const mode = process.argv[3];
    if (mode.startsWith('wheel-')) {
        const frame = await probeWheel(mode);
        reportAllocations(frame, { frames: 2000, warmup: 5, chunks: 7 });
    } else {
        reportAllocations(probeActions(mode === 'leak'));
    }
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const RATES = [30, 60, 144];
const near = (actual, expected, message, eps = 1e-6) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} ≠ ${expected}`);
const buttonIndex = role => COCKPIT_LAYOUT.buttons.findIndex(entry => entry.role === role);
const OT_BUTTON = buttonIndex('overtake');
const BOOST_BUTTON = buttonIndex('boost');
const RADIO_BUTTON = buttonIndex('radio');
const BITE = CLUTCH_BITE_SIDE === 'left' ? PADDLE.LEFT : PADDLE.RIGHT;
const OTHER = 1 - BITE;
const LEAN_TOTAL = THUMB_LEAN.lift + THUMB_LEAN.lean + THUMB_LEAN.hold + THUMB_LEAN.back;
/** The lean's rise (before its hold ends), for continuity checks. */
const leanCurve = t => {
    const k = Math.min(1, Math.max(0, (t - THUMB_LEAN.lift) / THUMB_LEAN.lean));
    return k * k * (3 - 2 * k);
};
const clutchDigits = side => (side === PADDLE.RIGHT ? [DIGIT.R_MIDDLE, DIGIT.R_RING] : [DIGIT.L_MIDDLE, DIGIT.L_RING]);

/**
 * The box and its actions with BRAKING_DOWNSHIFT at `rpm` (owner decision
 * W7-D9), from copies of the modules: 0 is the box before W7, so the way back
 * is proven whichever of the two ships.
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
    const load = name => import(pathToFileURL(join(folder, name)).href);
    const modules = { ...await load('drivetrain.js'), ...await load('cockpitActions.js') };
    rmSync(folder, { recursive: true, force: true });
    return modules;
}
const brakingBox = await boxWith(10000);
const oldBox = await boxWith(0);

/** A cockpit's-eye view: an actions instance, Game's event record and one reused telemetry object. */
function rig({ lowPower = false, create = createCockpitActions } = {}) {
    const events = createCockpitEvents();
    const frame = {
        events, time: 0, rpm: 9000, upshiftRpm: UPSHIFT, manual: false, gear: 3, throttle: 1, speedMs: 40, shiftEta: -1,
        launch: false, overtake: null, radio: 0, flagYellow: 0, flagBlue: 0, flagOnset: 0, replay: false, reducedMotion: false,
    };
    const actions = create({ lowPower });
    const gesture = createGesture();
    const api = {
        events, frame, actions, out: actions.outputs, gesture, angle: 0, dt: 1 / 60,
        at(time, patch = null) {
            frame.time = time;
            if (patch) Object.assign(frame, patch);
            return actions.update(frame, api.dt, gesture, api.angle);
        },
        shift(time, dir) {
            Object.assign(events.shift, { seq: events.shift.seq + 1, time, dir, fromGear: 3, load: 1 });
        },
        launch(time, phase) {
            Object.assign(events.launch, { seq: events.launch.seq + 1, time, phase });
        },
        ot(time, kind) {
            Object.assign(events.ot, { seq: events.ot.seq + 1, time, kind });
        },
        lap(time, { untimed = 0, state = LAP_STATE.GREEN } = {}) {
            Object.assign(events.lap, { seq: events.lap.seq + 1, time, ms: 81234, valid: 1, untimed, lapNo: 2, state, s1: 27000, s2: 28000, s3: 26234 });
        },
        sector(time, index, state) {
            Object.assign(events.sector, { seq: events.sector.seq + 1, time, index, ms: 27000, deltaMs: -123, state });
        },
    };
    return api;
}

/** Frames from `from` to `to` (inclusive) at `hz`, times computed (never accumulated). */
function frames(from, to, hz, visit) {
    const dt = 1 / hz;
    for (let k = 0; from + k * dt <= to + 1e-9; k++) visit(from + k * dt, k);
}

// ── A: paddle and index finger ─────────────────────────────────────────────
check('an upshift pulls the right paddle and index finger on one envelope: 0, 1, 1, 0 at 0/45/80/200 ms', () => {
    const r = rig();
    r.at(0.9);
    r.shift(1, 1);
    for (const [t, expected] of [[0, 0], [0.045, 1], [0.08, 1], [0.2, 0]]) {
        r.at(1 + t);
        near(r.out.paddle[PADDLE.RIGHT], expected, `paddle at ${t * 1000} ms`);
        assert.equal(r.out.digits[DIGIT.R_INDEX], r.out.paddle[PADDLE.RIGHT], 'the finger rides the paddle');
        assert.equal(r.out.paddle[PADDLE.LEFT], 0, 'only the right paddle');
    }
    assert.equal(PULL_ENVELOPE.attack + PULL_ENVELOPE.hold + PULL_ENVELOPE.release, 0.2, '200 ms a pull');
    assert.deepEqual([...DIGIT_FLEX_DEG], [16, 20, 20, 16, 20, 20], 'the index flexes 16°, the clutch fingers 20°');
});

for (const hz of RATES) {
    check(`${hz} Hz: every frame samples the analytic pull; peak held, back at rest by 200 ms`, () => {
        for (const [dir, side, digit] of [[1, PADDLE.RIGHT, DIGIT.R_INDEX], [-1, PADDLE.LEFT, DIGIT.L_INDEX]]) {
            const r = rig();
            r.dt = 1 / hz;
            r.at(2 - 1 / hz);
            r.shift(2, dir);
            let peak = 0;
            let previous = -1;
            let rising = true;
            frames(2, 2.3, hz, t => {
                r.at(t);
                const age = t - 2;
                const value = r.out.paddle[side];
                near(value, pullEnvelope(age, 0, PULL_ENVELOPE.attack), `${hz} Hz at ${(age * 1000).toFixed(1)} ms`);
                assert.equal(r.out.digits[digit], value);
                assert.equal(r.out.paddle[1 - side], 0);
                assert.ok(value >= 0 && value <= 1);
                if (value < previous - 1e-7) rising = false;
                else assert.ok(rising || value <= previous + 1e-7, `${hz} Hz: one rise, one fall`);
                previous = value;
                peak = Math.max(peak, value);
                if (age >= 0.2 - 1e-9) assert.ok(value <= 1e-6, `${hz} Hz: at rest by 200 ms (${value})`);
                if (age >= 0.045 && age <= 0.08) near(value, 1, `${hz} Hz: held between 45 and 80 ms`);
            });
            assert.equal(peak, 1, `${hz} Hz: the pull is seen at full travel`);
        }
    });
}

check('low power: the attack spans two 30 Hz frames (66 ms), the rest as on desktop', () => {
    const r = rig({ lowPower: true });
    r.at(0.9);
    r.shift(1, 1);
    r.at(1.045);
    assert.ok(r.out.paddle[PADDLE.RIGHT] < 0.99, 'still pulling at 45 ms');
    r.at(1 + PULL_ENVELOPE.attackLowPower);
    near(r.out.paddle[PADDLE.RIGHT], 1, 'full at 66 ms');
    r.at(1 + PULL_ENVELOPE.attackLowPower + 0.035 + 0.12);
    near(r.out.paddle[PADDLE.RIGHT], 0, 'at rest by 221 ms');
});

check('a retrigger starts from where the paddle is (no jump); one too soon waits for the 70 ms mark', () => {
    const r = rig();
    r.dt = 1 / 144;
    r.at(0.9);
    r.shift(1, 1);
    r.at(1);
    r.at(1.15);
    const before = r.out.paddle[PADDLE.RIGHT];
    near(before, pullEnvelope(0.15, 0, PULL_ENVELOPE.attack), 'releasing at 150 ms');
    r.shift(1.15, 1);
    r.at(1.15);
    near(r.out.paddle[PADDLE.RIGHT], before, 'the retrigger frame keeps the value');
    let previous = before;
    frames(1.15, 1.4, 144, t => {
        r.at(t);
        const value = r.out.paddle[PADDLE.RIGHT];
        assert.ok(Math.abs(value - previous) < 0.5, `continuous at ${t.toFixed(4)} (${previous} → ${value})`);
        previous = value;
        if (t >= 1.15 + 0.045 && t <= 1.15 + 0.08) near(value, 1, 'full again 45 ms after the retrigger');
    });
    near(previous, 0, 'and back at rest');

    // Two upshifts 30 ms apart: the second waits for 70 ms and holds the paddle in.
    const q = rig();
    q.at(0.9);
    q.shift(1, 1);
    q.at(1);
    q.shift(1.03, 1);
    q.at(1.03);
    q.at(1.149);
    near(q.out.paddle[PADDLE.RIGHT], 1, 'still held at 149 ms (a lone pull would be releasing)');
    assert.ok(pullEnvelope(0.149, 0, PULL_ENVELOPE.attack) < 0.9, 'the lone pull would have been releasing');
    q.at(1.07 + 0.2);
    near(q.out.paddle[PADDLE.RIGHT], 0, 'at rest 200 ms after the deferred pull');
});

// ── Stale events and generation ────────────────────────────────────────────
check('stale rule: an event older than its window when first seen is dropped; a younger one joins part-way', () => {
    const r = rig();
    r.at(4.9);
    r.shift(4.75, 1);
    r.at(5);
    assert.equal(r.out.paddle[PADDLE.RIGHT], 0, 'a 250 ms old shift never pulls (a camera switch)');
    r.at(5.1);
    assert.equal(r.out.paddle[PADDLE.RIGHT], 0);
    r.shift(5.07, -1);
    r.at(5.1);
    near(r.out.paddle[PADDLE.LEFT], pullEnvelope(0.03, 0, PULL_ENVELOPE.attack), 'a 30 ms old shift joins at 30 ms');
    r.lap(1.5);
    r.at(5.2);
    assert.equal(r.out.display.infoMode, INFO_MODE.DEFAULT, 'a 3.7 s old lap never shows its card');
    r.lap(4.2);
    r.at(5.2);
    assert.equal(r.out.display.infoMode, INFO_MODE.LAP, 'a 1 s old lap shows the rest of its card');
    r.at(7.25);
    assert.equal(r.out.display.infoMode, INFO_MODE.DEFAULT, 'which ends 3 s after the lap, not after first sight');
    r.ot(4, OT_KIND.OT);
    r.at(7.3);
    assert.deepEqual([...r.out.thumb], [0, 0, 0, 0], 'an old deployment never leans the thumb');
    // Events keep only seq numbers: re-reading the same record changes nothing.
    r.at(7.31);
    assert.equal(r.out.paddle[PADDLE.LEFT], 0);
});

check('stale rule, what it decides: a switch back onboard shows no phantom lean or pull tail from events it missed', () => {
    // An old event's own curve reads 0 anyway; the rule keeps it from queueing
    // behind, or being deferred by, the envelope that was running when the
    // view left. OT at 1.0 (seen, the lean runs), view off at 1.1, a second OT
    // at 1.2, view back at 1.8: that one is 0.6 s old, beyond its lean.
    const lean = rig();
    lean.at(0.99);
    lean.ot(1, OT_KIND.OT);
    lean.at(1);
    lean.at(1.1);
    assert.ok(lean.out.thumb[0] > 0, 'leaning when the view leaves');
    lean.ot(1.2, OT_KIND.OT);
    lean.at(1.8);
    assert.deepEqual([...lean.out.thumb, lean.out.thumbTarget[0]], [0, 0, 0, 0, -1], 'no lean queued behind the one that ended unseen');
    // Two downshifts 30 ms apart, the view off in between and back at 1.25:
    // the second (220 ms old) would have waited for the first's 70 ms mark
    // and still be releasing now.
    const pull = rig();
    pull.at(0.99);
    pull.shift(1, -1);
    pull.at(1);
    pull.shift(1.03, -1);
    pull.at(1.25);
    assert.ok(pullEnvelope(1.25 - 1.07, 1, PULL_ENVELOPE.attack) > 0.05, 'a deferred pull would still show');
    assert.equal(pull.out.paddle[PADDLE.LEFT], 0, 'no pull tail from a shift the view missed');
});

check('a generation change clears every envelope; the clutch fingers ease open', () => {
    const r = rig();
    r.at(0.9);
    r.launch(1, LAUNCH_PHASE.ARMED);
    r.shift(1.4, 1);
    r.sector(1.4, 0, LAP_STATE.PURPLE);
    r.at(1.45, { launch: true });
    assert.ok(r.out.paddle[PADDLE.RIGHT] > 0.5 && r.out.digits[DIGIT.R_MIDDLE] === 1);
    assert.equal(r.out.display.chips[0], LAP_STATE.PURPLE);
    r.events.generation++;
    r.at(1.46, { launch: false });
    assert.equal(r.out.paddle[PADDLE.RIGHT], 0, 'the pull ends at once');
    assert.deepEqual([...r.out.display.chips], [0, 0, 0], 'chips cleared');
    assert.equal(r.out.display.infoMode, INFO_MODE.DEFAULT, 'no card');
    near(r.out.digits[DIGIT.R_MIDDLE], 1, 'the clutch fingers do not snap open', 1e-3);
    let previous = 1;
    frames(1.46, 1.8, 144, t => {
        r.at(t);
        const value = r.out.digits[DIGIT.R_MIDDLE];
        assert.ok(value <= previous + 1e-7 && previous - value < 0.1, `a smooth release at ${t.toFixed(3)}`);
        previous = value;
    });
    assert.equal(previous, 0, 'open by 250 ms');
    assert.equal(r.out.display.launchRpm50, 0, 'no launch page after a reset');
    assert.equal(r.out.display.clutch20, 0);
});

// ── B: the downshift echo ──────────────────────────────────────────────────
check('B: the box before W7 echoes a downshift on 0/6/0/0 LEDs at 0/50/100/120 ms, never more than 6; none on upshifts', () => {
    assert.equal(oldBox.DOWNSHIFT_ECHO.enabled, true, 'the echo comes back with the old box');
    const create = oldBox.createCockpitActions;
    const r = rig({ create });
    r.at(0.9);
    r.shift(1, -1);
    for (const [t, expected] of [[0, 0], [0.05, 6], [0.1, 0], [0.12, 0]]) {
        r.at(1 + t);
        assert.equal(r.out.led.echo, expected, `echo at ${t * 1000} ms`);
    }
    for (const hz of RATES) {
        const q = rig({ create });
        q.at(0.9);
        q.shift(1, -1);
        let most = 0;
        frames(1, 1.3, hz, t => {
            q.at(t);
            assert.ok(q.out.led.echo <= DOWNSHIFT_ECHO.peak);
            most = Math.max(most, q.out.led.echo);
        });
        assert.ok(most >= 4, `${hz} Hz sees the echo (${most})`);
    }
    const up = rig({ create });
    up.at(0.9);
    up.shift(1, 1);
    up.at(1.05);
    assert.equal(up.out.led.echo, 0);
    // A new downshift restarts it.
    r.shift(1.2, -1);
    r.at(1.25);
    assert.equal(r.out.led.echo, 6);
});

check('B: no echo with the braking downshifts, whose own blips light the LEDs, nor in either box under reduced motion or „Без мигащи ефекти“', () => {
    assert.equal(brakingBox.DOWNSHIFT_ECHO.enabled, false);
    assert.equal(DOWNSHIFT_ECHO.enabled, BRAKING_DOWNSHIFT === 0, 'the shipping box decides by the same constant');
    for (const [label, create, reducedMotion] of [['braking box', brakingBox.createCockpitActions, false],
        ['braking box, flashes off', brakingBox.createCockpitActions, true], ['old box, flashes off', oldBox.createCockpitActions, true]]) {
        const r = rig({ create });
        r.at(0.9, { reducedMotion });
        // A braking zone: five downshifts, 0.15 s apart.
        for (let k = 0; k < 5; k++) {
            r.shift(1 + k * 0.15, -1);
            frames(1 + k * 0.15, 1.14 + k * 0.15, 144, t => {
                r.at(t);
                assert.equal(r.out.led.echo, 0, `${label}: no echo at ${t.toFixed(3)} s`);
            });
            assert.ok(r.out.paddle[PADDLE.LEFT] > 0, `${label}: the paddle still pulls`);
        }
    }
});

// ── D: the shift-point flash ───────────────────────────────────────────────
{
    const { shiftLightCount } = await import('../../resources/js/game/cockpitDisplay.js');
    check('litCount matches cockpitDisplay.shiftLightCount over the rev range, both boxes', () => {
        for (const upshift of [UPSHIFT, SHIFT_RPM, undefined, NaN]) {
            for (let rpm = 0; rpm <= 15200; rpm += 7) assert.equal(litCount(rpm, upshift), shiftLightCount(rpm, upshift), `${rpm} rpm, ${upshift}`);
        }
        assert.equal(litCount(11314.3, UPSHIFT), 13, '13 LEDs from ~11,314 rpm (spec D)');
        assert.equal(litCount(11313, UPSHIFT), 12);
    });
}

check('D: flash decisions (automatic box only; ≥13 lit and due within 0.12 s; lift cancels; steady under reduced motion)', () => {
    const r = rig();
    const decide = patch => r.at(r.frame.time + 1 / 60, patch).led.mode;
    r.at(1);
    assert.equal(decide({ rpm: 11400, shiftEta: 0.1 }), LED_MODE.FLASH, '13 lit, due in 0.1 s');
    assert.equal(decide({ rpm: 11400, shiftEta: 0.14 }), LED_MODE.FLASH, 'once on it holds to 0.16 s');
    assert.equal(decide({ rpm: 11400, shiftEta: 0.17 }), LED_MODE.REV, 'and drops beyond');
    assert.equal(decide({ rpm: 11400, shiftEta: 0.14 }), LED_MODE.REV, 'off, 0.14 s does not start it');
    assert.equal(decide({ rpm: 11290, shiftEta: 0.1 }), LED_MODE.REV, '12 lit does not start it');
    assert.equal(decide({ rpm: 11400, shiftEta: -1 }), LED_MODE.REV, 'no upshift coming');
    assert.equal(decide({ rpm: 11600, shiftEta: 0.05, throttle: 0.2 }), LED_MODE.REV, 'a lift at 14 lit cancels it');
    assert.equal(decide({ rpm: 11600, shiftEta: 0.05, throttle: 1, manual: true }), LED_MODE.REV, 'the manual box keeps the display\'s own flash');
    assert.equal(decide({ rpm: 11600, shiftEta: 0.05, manual: false, reducedMotion: true }), LED_MODE.STEADY, 'steady under reduced motion');
    assert.equal(decide({ rpm: 11600, shiftEta: 0.05, reducedMotion: false, launch: true }), LED_MODE.LAUNCH, 'the grid shows the launch fill');
    decide({ launch: false, rpm: 9000, shiftEta: -1 });
    // After an upshift that had ≥13 lit: 50 ms more, whatever the estimate.
    const t = r.frame.time + 1 / 60;
    r.shift(t, 1);
    assert.equal(r.at(t, { rpm: 11800, shiftEta: -1 }).led.mode, LED_MODE.FLASH, 'lit through the ignition cut');
    assert.equal(r.at(t + 0.049, { rpm: 9500 }).led.mode, LED_MODE.FLASH);
    assert.equal(r.at(t + 0.051).led.mode, LED_MODE.REV, 'and off 50 ms later');
    r.shift(t + 0.3, 1);
    assert.equal(r.at(t + 0.3, { rpm: 11000 }).led.mode, LED_MODE.REV, 'an upshift below 13 lit does not flash');
});

check('D in replay: an estimate left over from the race never flashes; the after-upshift flash follows the replay\'s shifts', () => {
    const r = rig();
    r.at(1, { replay: true, shiftEta: 0.05 });
    frames(1, 2, 60, (t, k) => {
        const mode = r.at(t, { rpm: 11400 + (k % 30) * 16 }).led.mode;
        assert.equal(mode, LED_MODE.REV, `replay at ${t.toFixed(3)}: 13+ lit and a frozen eta of 0.05 s`);
    });
    r.shift(2.1, 1);
    assert.equal(r.at(2.1, { rpm: 11800 }).led.mode, LED_MODE.FLASH, 'a replay upshift at 13+ lit flashes');
    assert.equal(r.at(2.149, { rpm: 9500 }).led.mode, LED_MODE.FLASH);
    assert.equal(r.at(2.151).led.mode, LED_MODE.REV, 'for 50 ms');
});

for (const hz of [30, 60]) {
    check(`${hz} Hz: on a full-throttle ramp the flash leads every upshift by a frame, first gear included, and never flickers`, () => {
        const dt = 1 / hz;
        const train = createDrivetrain(false);
        const r = rig();
        r.dt = dt;
        let speed = 3;
        let time = 0;
        let upshifts = 0;
        let previousMode = LED_MODE.REV;
        let previousGear = 1;
        // Within a gear the strip goes rev -> flash once and stays flashing to
        // the shift; after it the 50 ms hold, then rev. Never back and forth.
        let flashedInGear = false;
        let afterShift = false;
        const accel = 10;
        while (upshifts < 4 && time < 20) {
            time += dt;
            speed += accel * dt;
            updateDrivetrain(train, speed, 1, dt);
            if (train.shifted !== 0) r.shift(time, train.shifted);
            const out = r.at(time, { rpm: train.visualRpm, gear: train.gear, shiftEta: shiftEta(train, speed, accel), throttle: 1, speedMs: speed });
            if (train.gear !== previousGear) {
                assert.equal(previousMode, LED_MODE.FLASH, `${hz} Hz: the flash was on the frame before ${previousGear}→${train.gear}`);
                assert.equal(out.led.mode, LED_MODE.FLASH, `${hz} Hz: and through the shift frame`);
                upshifts++;
                flashedInGear = false;
                afterShift = true;
            } else if (out.led.mode === LED_MODE.FLASH) {
                if (!afterShift) flashedInGear = true;
            } else {
                afterShift = false;
                assert.ok(!flashedInGear, `${hz} Hz: the flash dropped before the shift in gear ${train.gear}`);
            }
            previousMode = out.led.mode;
            previousGear = train.gear;
        }
        assert.equal(upshifts, 4, `${hz} Hz: four upshifts seen`);
    });
}

// ── E/F: thumb lean ────────────────────────────────────────────────────────
for (const hz of RATES) {
    check(`${hz} Hz: the OT thumb lean lifts in 60 ms, leans by 170, holds to 310, is back by 510; BOOST is the left thumb`, () => {
        for (const [kind, hand, button] of [[OT_KIND.OT, 0, OT_BUTTON], [OT_KIND.BOOST, 1, BOOST_BUTTON]]) {
            const r = rig();
            r.dt = 1 / hz;
            r.at(1 - 1 / hz);
            r.ot(1, kind);
            frames(1, 1.6, hz, t => {
                r.at(t);
                const age = t - 1;
                const lean = r.out.thumb[hand * 2];
                const lift = r.out.thumb[hand * 2 + 1];
                assert.deepEqual([r.out.thumb[(1 - hand) * 2], r.out.thumb[(1 - hand) * 2 + 1]], [0, 0], 'the other thumb stays');
                assert.ok(lean >= 0 && lean <= 1 && lift >= 0 && lift <= 1);
                if (age < THUMB_LEAN.lift - 1e-9) assert.equal(lean, 0, 'no lean while lifting');
                if (age >= 0.06 - 1e-9 && age <= 0.31) near(lift, 1, `lifted at ${age.toFixed(3)}`);
                if (age >= 0.17 - 1e-9 && age <= 0.31) near(lean, 1, `leaning at ${age.toFixed(3)}`);
                if (age < 0.31) near(lean, leanCurve(age), `the lean curve at ${age.toFixed(3)}`);
                if (age > LEAN_TOTAL + 1e-6) assert.deepEqual([lean, lift], [0, 0], 'back');
                if (age < LEAN_TOTAL - 1e-6) assert.equal(r.out.thumbTarget[hand], button, 'the target is the cap while it runs');
                if (age > LEAN_TOTAL + 1e-6) assert.equal(r.out.thumbTarget[hand], -1, 'and none after');
            });
        }
    });
}

check('the lean cancels on a lift, never starts at lock, cancels past lock, and queues at most one per hand', () => {
    const r = rig();
    r.dt = 1 / 144;
    r.at(0.99);
    r.ot(1, OT_KIND.OT);
    r.at(1);
    r.at(1.1);
    const [lean, lift] = [r.out.thumb[0], r.out.thumb[1]];
    assert.ok(lean > 0.2 && lift === 1);
    r.at(1.1 + 1 / 144, { throttle: 0.3 });
    near(r.out.thumb[0], leanCurve(0.1 + 1 / 144), 'the return starts from where the thumb is');
    near(r.out.thumb[1], 1, 'lifted when the return starts');
    r.at(1.1 + 1 / 144 + 0.1);
    assert.ok(r.out.thumb[0] < leanCurve(0.1 + 1 / 144) && r.out.thumb[0] > 0, 'on its way back');
    r.at(1.1 + THUMB_LEAN.back + 0.01);
    assert.deepEqual([r.out.thumb[0], r.out.thumb[1]], [0, 0], 'back 200 ms after the lift');

    const locked = rig();
    locked.angle = 1.3;
    locked.at(0.99);
    locked.ot(1, OT_KIND.OT);
    locked.at(1.05);
    assert.deepEqual([...locked.out.thumb], [0, 0, 0, 0], 'no lean at 1.3 rad of lock');
    assert.equal(locked.out.buttons[OT_BUTTON], BUTTON_LIGHT.deployFlash, 'the cap light still works at lock');
    locked.at(1.1);
    assert.deepEqual([...locked.out.thumb], [0, 0, 0, 0]);

    const turning = rig();
    turning.at(0.99);
    turning.ot(1, OT_KIND.OT);
    turning.at(1.2);
    assert.equal(turning.out.thumb[0], 1);
    turning.angle = -1.25;
    turning.at(1.21);
    turning.at(1.42);
    assert.deepEqual([turning.out.thumb[0], turning.out.thumb[1]], [0, 0], 'lock mid-lean sends it back');

    const queued = rig();
    queued.at(0.99);
    queued.ot(1, OT_KIND.OT);
    queued.at(1.1);
    queued.ot(1.1, OT_KIND.OT);
    queued.at(1.2);
    queued.ot(1.2, OT_KIND.OT);
    queued.at(1.3);
    queued.at(1.52);
    assert.ok(queued.out.thumb[1] > 0, 'the queued lean starts as the first ends');
    queued.at(1.51 + 0.52);
    assert.deepEqual([...queued.out.thumb], [0, 0, 0, 0], 'only one was queued: done after two leans');
    assert.equal(queued.out.thumbTarget[0], -1);
});

// ── K and L: the launch ────────────────────────────────────────────────────
check('K: clutch fingers: both at 1.0 by 350 ms; bite 0.45 by 250 ms with the other at 1; other at 0 by 70 ms; bite 0.225 at 4 m/s, 0 at 8', () => {
    for (const hz of RATES) {
        const r = rig();
        r.dt = 1 / hz;
        r.at(0.99, { launch: true, speedMs: 0, rpm: 9000 });
        r.launch(1, LAUNCH_PHASE.ARMED);
        frames(1, 2.7, hz, t => {
            r.at(t);
            const [a, b] = clutchDigits(BITE);
            const [c, d] = clutchDigits(OTHER);
            if (t - 1 >= CLUTCH_FINGERS.hold - 1e-9) {
                for (const digit of [a, b, c, d]) near(r.out.digits[digit], 1, `${hz} Hz: flexed at ${(t - 1).toFixed(3)}`);
            }
            assert.equal(r.out.led.mode, LED_MODE.LAUNCH);
            assert.equal(r.out.display.infoMode, INFO_MODE.START);
            assert.ok(r.out.display.launchRpm50 > 0, 'the RPM page is up on the grid');
            assert.equal(r.out.flags.red, 1, 'the red row is the grid');
        });
        r.launch(2.7, LAUNCH_PHASE.BITE);
        frames(2.7, 4.5, hz, t => {
            r.at(t, { rpm: 10500 });
            if (t - 2.7 >= CLUTCH_FINGERS.biteTime - 1e-9) {
                for (const digit of clutchDigits(BITE)) near(r.out.digits[digit], CLUTCH_FINGERS.bite, `${hz} Hz: bite set`);
            }
            for (const digit of clutchDigits(OTHER)) near(r.out.digits[digit], 1, `${hz} Hz: the other holds`);
            assert.equal(r.out.display.clutch20, 20, 'the clutch follows the higher paddle');
        });
        near(r.out.led.launchFill, 0.75, 'the LED fill at 10,500 rpm');
        assert.equal(r.out.display.launchRpm50, 210);
        r.launch(4.5, LAUNCH_PHASE.GO);
        frames(4.5, 4.7, hz, t => {
            r.at(t, { launch: false, speedMs: 0 });
            if (t - 4.5 >= CLUTCH_FINGERS.drop - 1e-9) {
                for (const digit of clutchDigits(OTHER)) near(r.out.digits[digit], 0, `${hz} Hz: the other open by 70 ms`);
            }
            assert.equal(r.out.led.mode, LED_MODE.REV, 'lights out: rev mode at once');
            assert.equal(r.out.flags.red, 0);
        });
        assert.equal(r.out.display.clutch20, 9, 'the bite point on the clutch bar');
        assert.ok(r.out.display.launchRpm50 > 0, 'the page stays while the clutch is in');
        r.at(4.8, { speedMs: 4 });
        near(r.out.digits[clutchDigits(BITE)[0]], 0.225, `${hz} Hz: bite at 4 m/s`);
        r.at(4.9, { speedMs: CLUTCH_SPEED });
        assert.equal(r.out.digits[clutchDigits(BITE)[0]], 0, 'fully in at 8 m/s');
        assert.equal(r.out.display.launchRpm50, 0, 'the page goes when the clutch is out');
    }
    // The page also goes 1.5 s after lights out if the car creeps.
    const r = rig();
    r.at(0.99, { launch: true, speedMs: 0 });
    r.launch(1, LAUNCH_PHASE.ARMED);
    r.at(1.5);
    r.launch(3, LAUNCH_PHASE.BITE);
    r.at(3.5);
    r.launch(5, LAUNCH_PHASE.GO);
    r.at(5.1, { launch: false, speedMs: 1 });
    assert.ok(r.out.display.launchRpm50 > 0);
    r.at(6.51, { speedMs: 1 });
    assert.equal(r.out.display.launchRpm50, 0, 'no page after 1.5 s');
    assert.ok(r.out.digits[DIGIT.R_MIDDLE] > 0, 'though the finger still holds the bite');
});

check('K: a reset or a quit on the grid (no lights out) releases the fingers smoothly, with no start', () => {
    for (const reset of ['generation', 'grid over']) {
        const r = rig();
        r.at(0.99, { launch: true, speedMs: 0 });
        r.launch(1, LAUNCH_PHASE.ARMED);
        r.at(1.5);
        r.launch(2.7, LAUNCH_PHASE.BITE);
        r.at(3.2);
        if (reset === 'generation') r.events.generation++;
        let previous = r.out.digits[DIGIT.L_MIDDLE];
        near(previous, 1, 'the other hand held the clutch');
        frames(3.2 + 1 / 144, 3.6, 144, t => {
            r.at(t, { launch: false });
            const value = r.out.digits[DIGIT.L_MIDDLE];
            assert.ok(value <= previous + 1e-7 && previous - value < 0.05, `${reset}: smooth at ${t.toFixed(3)} (${previous} → ${value})`);
            previous = value;
            assert.equal(r.out.display.launchRpm50, 0, `${reset}: no RPM page`);
        });
        assert.equal(previous, 0, `${reset}: open`);
        assert.equal(r.out.digits[DIGIT.R_MIDDLE], 0);
        // A grid phase seen after the grid is over is history.
        r.launch(3.7, LAUNCH_PHASE.ARMED);
        r.at(3.8, { launch: false });
        assert.equal(r.out.digits[DIGIT.R_MIDDLE], 0, `${reset}: a stale arm does not flex`);
    }
});

// ── X10: the tear-off gesture ──────────────────────────────────────────────
check('X10: while the tear-off runs the left hand does nothing on the wheel; lights and pills still work', () => {
    const r = rig();
    r.at(0.99, { launch: true, speedMs: 0 });
    r.launch(1, LAUNCH_PHASE.ARMED);
    r.at(1.5);
    r.gesture.active = true;
    r.shift(1.5, -1);
    r.ot(1.5, OT_KIND.BOOST);
    r.at(1.55, { overtake: { available: true, active: true, charge: 0.6 } });
    assert.deepEqual([r.out.paddle[PADDLE.LEFT], r.out.digits[DIGIT.L_INDEX], r.out.digits[DIGIT.L_MIDDLE], r.out.digits[DIGIT.L_RING]], [0, 0, 0, 0]);
    assert.deepEqual([r.out.thumb[2], r.out.thumb[3], r.out.thumbTarget[1]], [0, 0, -1]);
    assert.equal(r.out.digits[DIGIT.R_MIDDLE], 1, 'the right hand still holds its clutch finger');
    assert.equal(r.out.display.pill, PILL.BOOST, 'the pill still shows');
    assert.equal(r.out.buttons[BOOST_BUTTON], BUTTON_LIGHT.deployFlash, 'the BOOST cap still lights');
    r.gesture.active = false;
    r.at(1.56);
    assert.equal(r.out.digits[DIGIT.L_MIDDLE], 0, 'back on the wheel it starts from rest');
    r.at(1.56 + LEFT_REGRIP);
    near(r.out.digits[DIGIT.L_MIDDLE], 1, `and holds the clutch again ${LEFT_REGRIP * 1000} ms later`);
});

for (const hz of RATES) {
    check(`${hz} Hz: X10 back on the wheel the left hand eases into its envelopes over ${LEFT_REGRIP * 1000} ms (no 20° snap)`, () => {
        const r = rig();
        r.dt = 1 / hz;
        r.at(0.99, { launch: true, speedMs: 0 });
        r.launch(1, LAUNCH_PHASE.ARMED);
        frames(1, 1.5, hz, t => r.at(t));
        near(r.out.digits[DIGIT.L_MIDDLE], 1, 'the grid: both hands hold the clutch');
        r.gesture.active = true;
        frames(1.5 + 1 / hz, 2, hz, t => {
            r.at(t);
            assert.deepEqual([r.out.digits[DIGIT.L_MIDDLE], r.out.digits[DIGIT.L_RING]], [0, 0], 'off the wheel from the first frame');
            near(r.out.digits[DIGIT.R_MIDDLE], 1, 'the right hand holds on');
        });
        r.gesture.active = false;
        const back = 2 + 1 / hz;
        let previous = 0;
        let largestStep = 0;
        frames(back, back + 0.2, hz, t => {
            r.at(t);
            const value = r.out.digits[DIGIT.L_MIDDLE];
            const k = Math.min(1, (t - back) / LEFT_REGRIP);
            near(value, k * k * (3 - 2 * k), `${hz} Hz at ${((t - back) * 1000).toFixed(1)} ms`);
            assert.equal(r.out.digits[DIGIT.L_RING], value);
            assert.ok(value >= previous - 1e-7, 'one rise');
            largestStep = Math.max(largestStep, value - previous);
            previous = value;
        });
        near(previous, 1, 'back on its envelope');
        assert.ok(largestStep <= 1.5 / (hz * LEFT_REGRIP) + 1e-6, `${hz} Hz: at most ${largestStep.toFixed(3)} of the flex in a frame`);
    });
}

check('X10: back from a tear-off the view did not see (a camera switch in between), the left hand shows as it is', () => {
    const r = rig();
    r.at(0.99, { launch: true, speedMs: 0 });
    r.launch(1, LAUNCH_PHASE.ARMED);
    r.at(1.5);
    r.gesture.active = true;
    r.at(1.6);
    r.gesture.active = false;
    r.at(2.4);
    near(r.out.digits[DIGIT.L_MIDDLE], 1, 'no ease-in after a gap');
});

// ── J: flags; the info row; pills and cap lights ───────────────────────────
check('J: a flag onset blinks 3 times at 2 Hz, then steady; off in replay; an onset seen after a gap does not blink', () => {
    assert.ok(1 / FLAG_BLINK.period < 3, 'under 3 Hz whatever the area');
    for (const hz of RATES) {
        const r = rig();
        r.dt = 1 / hz;
        r.at(1 - 1 / hz);
        r.at(1, { flagYellow: 1, flagOnset: 1 });
        let blinks = 0;
        let previous = 1;
        frames(1, 3, hz, t => {
            r.at(t);
            assert.equal(r.out.flags.yellow, 1);
            if (t === 1) assert.equal(r.out.flags.blinkOn, 1, 'the onset starts lit');
            if (r.out.flags.blinkOn === 0 && previous === 1) blinks++;
            previous = r.out.flags.blinkOn;
            if (t - 1 > FLAG_BLINK.blinks * FLAG_BLINK.period + 1e-6) assert.equal(r.out.flags.blinkOn, 1, 'steady after 1.5 s');
            if (t - 1 < INFO_WINDOW.flag - 1e-6) assert.equal(r.out.display.infoMode, INFO_MODE.FLAG_YELLOW);
            if (t - 1 > INFO_WINDOW.flag + 1e-6) assert.equal(r.out.display.infoMode, INFO_MODE.DEFAULT);
        });
        assert.equal(blinks, 3, `${hz} Hz: three blinks (lit first), then steady`);
    }
    const replay = rig();
    replay.at(1, { flagYellow: 1, flagBlue: 1, replay: true });
    assert.deepEqual([replay.out.flags.yellow, replay.out.flags.blue], [0, 0]);
    const late = rig();
    late.at(1);
    late.at(4, { flagBlue: 1, flagOnset: 3 });
    assert.equal(late.out.flags.blue, 1, 'the row is lit');
    assert.equal(late.out.flags.blinkOn, 1, 'but an old onset does not blink');
    assert.equal(late.out.display.infoMode, INFO_MODE.DEFAULT);
});

check('the info row: lap card 3.0 s (bright field for 0.25 s), out-lap 2.0 s, sector 2.5 s, priority lap > flag > sector > start; chips persist', () => {
    const r = rig();
    r.at(0.99);
    r.sector(1, 0, LAP_STATE.PURPLE);
    const keys = new Set();
    frames(1, 3.6, 60, t => {
        r.at(t);
        keys.add(`${r.out.display.infoMode}:${r.out.display.infoKey}`);
        if (t - 1 < INFO_WINDOW.sector - 1e-6) assert.equal(r.out.display.infoMode, INFO_MODE.SECTOR);
        if (t - 1 > INFO_WINDOW.sector + 1e-6) assert.equal(r.out.display.infoMode, INFO_MODE.DEFAULT);
    });
    assert.equal(keys.size, 2, 'one card, one change back');
    r.sector(3.6, 1, LAP_STATE.YELLOW);
    r.at(3.6);
    r.sector(3.7, 2, LAP_STATE.GREEN);
    r.lap(3.7);
    r.at(3.7, { flagYellow: 1, flagOnset: 1 });
    assert.deepEqual([...r.out.display.chips], [LAP_STATE.PURPLE, LAP_STATE.YELLOW, LAP_STATE.GREEN], 'the lap\'s chips');
    assert.equal(r.out.display.infoMode, INFO_MODE.LAP, 'the lap card beats the flag');
    const lapKeys = new Set();
    frames(3.7, 7, 60, t => {
        r.at(t);
        if (r.out.display.infoMode === INFO_MODE.LAP) lapKeys.add(r.out.display.infoKey);
        const age = t - 3.7;
        if (age < INFO_WINDOW.lap - 1e-6) {
            assert.equal(r.out.display.infoMode, INFO_MODE.LAP, `card at ${age.toFixed(3)}`);
            if (Math.abs(age - INFO_WINDOW.lapBright) > 1e-6) {
                assert.equal(r.out.display.infoKey % 2, age < INFO_WINDOW.lapBright ? 0 : 1, 'bright field first, then dark');
            }
        } else if (age > INFO_WINDOW.lap + 1e-6) {
            assert.deepEqual([...r.out.display.chips], [0, 0, 0], 'the chips clear with the card');
        }
    });
    assert.equal(lapKeys.size, 2, 'the card redraws twice (bright, dark)');
    r.lap(7.1, { untimed: 1 });
    r.at(7.1);
    assert.equal(r.out.display.infoMode, INFO_MODE.OUT_LAP);
    r.at(9.05);
    assert.equal(r.out.display.infoMode, INFO_MODE.OUT_LAP);
    r.at(9.11, { launch: true });
    assert.equal(r.out.display.infoMode, INFO_MODE.START, 'the grid shows START');
    // A new lap's S1 clears the old S2/S3.
    r.sector(9.2, 1, LAP_STATE.GREEN);
    r.at(9.2, { launch: false });
    r.sector(9.3, 0, LAP_STATE.YELLOW);
    r.at(9.3);
    assert.deepEqual([...r.out.display.chips], [LAP_STATE.YELLOW, 0, 0]);
});

check('chips after a camera switch that reveals a finished lap and a split of the next one together: the new split\'s chip stays', () => {
    // Onboard at 0; chase through the lap end (S3 and the lap at 80) and the
    // next S1 at 108; onboard again at 110.
    const r = rig();
    r.at(0);
    r.sector(80, 2, LAP_STATE.GREEN);
    r.lap(80);
    r.sector(108, 0, LAP_STATE.PURPLE);
    r.at(110);
    assert.deepEqual([...r.out.display.chips], [LAP_STATE.PURPLE, 0, 0], 'the next lap\'s S1');
    assert.equal(r.out.display.infoMode, INFO_MODE.SECTOR, 'and its card, 2 s into its 2.5');
    r.at(115);
    assert.deepEqual([...r.out.display.chips], [LAP_STATE.PURPLE, 0, 0], 'the chip is state: it stays');
    // Its S1 missed as well (the record holds the latest split only): S2
    // alone, the finished lap's S1 gone.
    const q = rig();
    q.at(10);
    q.sector(10, 0, LAP_STATE.YELLOW);
    q.at(10.1);
    q.sector(80, 2, LAP_STATE.GREEN);
    q.lap(80);
    q.sector(108, 0, LAP_STATE.PURPLE);
    q.sector(130, 1, LAP_STATE.YELLOW);
    q.at(131);
    assert.deepEqual([...q.out.display.chips], [0, LAP_STATE.YELLOW, 0]);
});

check('E/F/H: pills and cap lights: OT armed 0.35; deploy flash 1.0 for 80 ms then 0.7; BOOST pill and cap; RADIO 0.6', () => {
    const r = rig();
    const overtake = { available: true, active: false, charge: 1 };
    r.at(1, { overtake });
    assert.equal(r.out.display.pill, PILL.OT_ARMED);
    near(r.out.buttons[OT_BUTTON], BUTTON_LIGHT.ready, 'OT armed');
    assert.equal(r.out.display.otCharge5, 5);
    r.ot(1.1, OT_KIND.OT);
    overtake.active = true;
    r.at(1.1);
    assert.equal(r.out.buttons[OT_BUTTON], 1);
    assert.equal(r.out.display.pill, PILL.OT);
    r.at(1.19);
    near(r.out.buttons[OT_BUTTON], BUTTON_LIGHT.deploying, 'OT deploying');
    overtake.active = false;
    overtake.charge = 0.42;
    r.at(1.5, { radio: 1 });
    assert.equal(r.out.display.pill, PILL.RADIO, 'radio beats OT armed');
    near(r.out.buttons[RADIO_BUTTON], BUTTON_LIGHT.radio, 'RADIO');
    assert.equal(r.out.display.radio, 1);
    assert.equal(r.out.display.otCharge5, 2);
    r.ot(2.2, OT_KIND.BOOST);
    overtake.active = true;
    r.at(2.2);
    assert.equal(r.out.display.pill, PILL.BOOST, 'deploying beats radio');
    assert.equal(r.out.buttons[BOOST_BUTTON], 1);
    r.at(2.3, { radio: 0 });
    near(r.out.buttons[BOOST_BUTTON], BUTTON_LIGHT.deploying, 'BOOST deploying');
    near(r.out.buttons[OT_BUTTON], BUTTON_LIGHT.ready, 'OT shows the energy left');
    overtake.active = false;
    overtake.charge = 0;
    overtake.available = false;
    r.at(2.5);
    assert.equal(r.out.display.pill, PILL.NONE);
    assert.ok([...r.out.buttons].every(level => level === 0), 'every cap back to the night backlight');
    r.at(2.6, { overtake: null });
    assert.equal(r.out.display.otCharge5, 0, 'solo: no OT');
});

// ── Robustness and purity ──────────────────────────────────────────────────
check('garbage in, calm out: no telemetry, no events, NaN everywhere', () => {
    const actions = createCockpitActions();
    for (const frame of [undefined, null, {}, { events: null }, { events: 5 }, { time: NaN, rpm: NaN, shiftEta: NaN, events: {} }]) {
        const out = actions.update(frame, NaN, { active: 'yes' }, NaN);
        assert.deepEqual([...out.paddle, ...out.digits, ...out.thumb], new Array(12).fill(0));
        assert.equal(out.led.mode, LED_MODE.REV);
    }
    const custom = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    assert.equal(createCockpitActions({ outputs: custom }).outputs, custom, 'fills the outputs it is given');
});

check('pure: frozen telemetry and events are only read; no three.js, no DOM', () => {
    const r = rig();
    r.at(0.99);
    r.shift(1, 1);
    r.lap(1);
    r.ot(1, OT_KIND.OT);
    r.launch(1, LAUNCH_PHASE.ARMED);
    const freeze = value => {
        if (value && typeof value === 'object') {
            for (const key of Object.keys(value)) freeze(value[key]);
            Object.freeze(value);
        }
        return value;
    };
    freeze(r.events);
    const frame = freeze({ ...r.frame, time: 1.05, launch: true, overtake: { available: true, active: true, charge: 0.5 } });
    r.actions.update(frame, 1 / 60, freeze(createGesture()), 0.2);
    assert.ok(r.out.paddle[PADDLE.RIGHT] > 0);
    const source = readFileSync(new URL('../../resources/js/game/cockpitActions.js', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^import[\s\S]*?from '([^']+)';/gm)].map(match => match[1]);
    assert.deepEqual(imports.sort(), ['./cockpitEvents.js', './cockpitLayout.js', './drivetrain.js']);
    assert.ok(!/\b(document|window|THREE)\b/.test(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'no DOM, no three.js');
});

check('cost: an update takes a few microseconds', () => {
    const actions = createCockpitActions();
    const run = probeActions(false, actions);
    for (let i = 0; i < 20000; i++) run(i);
    const count = 200000;
    const start = process.hrtime.bigint();
    for (let i = 0; i < count; i++) run(i);
    const micros = Number(process.hrtime.bigint() - start) / 1000 / count;
    console.log(`  ${micros.toFixed(2)} µs per update (events every few frames)`);
    assert.ok(micros < 50, `${micros.toFixed(1)} µs per update`);
});

// ── drivetrain.js exports ──────────────────────────────────────────────────
check('drivetrain: exports, and shiftEta for the automatic box only', () => {
    assert.equal(IDLE, 4000);
    assert.equal(CLUTCH_SPEED, 8);
    assert.equal(BRAKING_DOWNSHIFT, 10000, 'owner decision W7-D9, the shipping value (the only pin of it): braking steps down at 10,000 rpm; 0 is the box before W7');
    assert.equal(DOWNSHIFT, 7350, 'below it the box steps down at once, whatever the speed does');
    assert.ok(Object.isFrozen(GEAR_TOP) && GEAR_TOP.length === 8);
    const train = createDrivetrain(false);
    const upshiftSpeed = GEAR_TOP[0] * (UPSHIFT - IDLE) / (SHIFT_RPM - IDLE);
    near(shiftEta(train, 5, 10), (upshiftSpeed - 5) / 10, 'first gear, 5 m/s, 10 m/s²', 1e-12);
    assert.equal(shiftEta(train, upshiftSpeed + 0.2, 10), 0, 'past the point it is due now');
    assert.equal(shiftEta(train, 5, 0.5), -1, 'not accelerating');
    assert.equal(shiftEta(train, 5, NaN), -1);
    assert.equal(shiftEta(train, NaN, 10), -1);
    assert.equal(shiftEta(null, 5, 10), -1);
    assert.equal(shiftEta(createDrivetrain(true), 5, 10), -1, 'the manual box shifts when the player does');
    const top = createDrivetrain(false);
    for (let i = 0; i < 7; i++) shiftUp(top);
    top.manual = false;
    assert.equal(top.gear, 8);
    assert.equal(shiftEta(top, 80, 3), -1, 'no upshift from top gear');
    const reverse = createDrivetrain(false);
    updateDrivetrain(reverse, -3, 1);
    assert.equal(shiftEta(reverse, -3, 3), -1, 'reverse');
    // Predicts the real shift: at constant acceleration the estimate and the box agree within a step.
    for (const accel of [3, 10]) {
        const box = createDrivetrain(false);
        let speed = 3;
        let time = 0;
        const dt = 1 / 240;
        updateDrivetrain(box, speed, 1, dt);
        const predicted = shiftEta(box, speed, accel);
        while (box.shifted === 0 && time < 10) {
            time += dt;
            speed += accel * dt;
            updateDrivetrain(box, speed, 1, dt);
        }
        assert.ok(Math.abs(time - predicted) <= dt + 1e-9, `${accel} m/s²: shifted at ${time.toFixed(4)} s, predicted ${predicted.toFixed(4)} s`);
    }
});

{
    for (const [label, module] of [['braking downshifts at 10,000 rpm', brakingBox], ['the box before W7', oldBox]]) {
        check(`drivetrain (${label}): no gear hunts in a 0 → max → 0 sweep, even with ±0.3 m/s of jitter`, () => {
            assert.equal(module.BRAKING_DOWNSHIFT, module === oldBox ? 0 : 10000);
            for (const jitter of [0, 0.3]) {
                const train = module.createDrivetrain(false);
                const top = GEAR_TOP[7] * (UPSHIFT - IDLE) / (SHIFT_RPM - IDLE) - 0.5;
                const shifts = { up: [0, 0], down: [0, 0] };
                let i = 0;
                for (const [phase, from, to] of [[0, 2.5, top], [1, top, 2.5]]) {
                    const steps = 20000;
                    for (let k = 0; k <= steps; k++) {
                        const noise = jitter * Math.sin(i++ * 2.39996);
                        module.updateDrivetrain(train, from + (to - from) * k / steps + noise, phase === 0 ? 1 : 0, 1 / 60);
                        if (train.shifted > 0) shifts.up[phase]++;
                        if (train.shifted < 0) shifts.down[phase]++;
                    }
                }
                assert.deepEqual(shifts, { up: [7, 0], down: [0, 7] }, `${label}, jitter ${jitter}: ${JSON.stringify(shifts)}`);
            }
        });
    }
}

// ── Allocation ─────────────────────────────────────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    check(`update() allocates nothing on TurboFan (median ${clean.toFixed(2)} B/frame; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `cockpitActions.update allocates ${clean.toFixed(1)} B/frame`);
    });
    const rest = probeAllocations(self, 'wheel-rest');
    const pull = probeAllocations(self, 'wheel-pull');
    const legacy = probeAllocations(self, 'wheel-legacy-pull');
    check(`the wheel on actions: ${rest.toFixed(2)} B/frame at rest; both paddles moving ${pull.toFixed(0)} B/frame `
        + `(one paddle on today's gear-diff path: ${legacy.toFixed(0)}), X21's documented addUpdateRange exception`, () => {
        assert.ok(rest < 4, `a wheel at rest allocates ${rest.toFixed(1)} B/frame`);
        // setSlide's update-range record (and the array it lives in, which
        // the renderer empties after each upload): no worse than today's
        // path, a paddle at a time, and only for the ≤200 ms of a pull.
        assert.ok(pull <= 2 * legacy + 32, `two moving paddles allocate ${pull.toFixed(1)} B/frame against ${legacy.toFixed(1)} for one today`);
    });
}

console.log(`Cockpit actions: ${checks} checks pass.`);

/**
 * A frame loop exercising every path: shifts both ways, laps, sectors,
 * launch phases, OT/BOOST, flags, the gesture, lock and lifts.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @param {ReturnType<typeof createCockpitActions>} [instance]
 * @returns {(i: number) => void}
 */
function probeActions(leak, instance = createCockpitActions()) {
    const events = createCockpitEvents();
    const overtake = { available: true, active: false, charge: 0.5 };
    const frame = {
        events, time: 0, rpm: 9000, upshiftRpm: UPSHIFT, manual: false, gear: 3, throttle: 1, speedMs: 40, shiftEta: -1,
        launch: false, overtake, radio: 0, flagYellow: 0, flagBlue: 0, flagOnset: 0, replay: false, reducedMotion: false,
    };
    const gesture = createGesture();
    const kept = new Array(64).fill(null);
    // Wheel angles as the caller hands them in: already-boxed numbers (a
    // tagged array), so the probe measures update(), not the caller boxing a
    // freshly computed double for the call.
    const angles = [0, 0.4, -0.9, 1.25, -1.5, 0.1, -0.3, 1.1];
    angles.push('tagged');
    angles.pop();
    const { shift, sector, lap, ot, launch } = events;
    return i => {
        frame.time = i / 60;
        // Field writes, as Game's latches do (an object literal per event would be the probe's own garbage).
        if (i % 7 === 0) {
            shift.seq++;
            shift.time = frame.time;
            shift.dir = i % 14 === 0 ? 1 : -1;
        }
        if (i % 31 === 0) {
            sector.seq++;
            sector.time = frame.time;
            sector.index = (i / 31) % 3;
            sector.state = i % 5;
        }
        if (i % 97 === 0) {
            lap.seq++;
            lap.time = frame.time;
            lap.untimed = i % 2;
        }
        if (i % 53 === 0) {
            ot.seq++;
            ot.time = frame.time;
            ot.kind = 1 + (i % 3);
        }
        if (i % 300 === 0) {
            launch.seq++;
            launch.time = frame.time;
            launch.phase = 1 + ((i / 300) % 3);
        }
        if (i % 1000 === 0) events.generation++;
        if (i % 211 === 0) frame.flagOnset++;
        frame.launch = i % 900 < 300;
        frame.flagYellow = i % 400 < 200 ? 1 : 0;
        frame.rpm = 9000 + (i % 50) * 60;
        frame.shiftEta = (i % 40) / 200 - 0.02;
        frame.throttle = i % 90 < 80 ? 1 : 0.2;
        frame.speedMs = (i % 120) * 0.1;
        frame.radio = i % 500 < 100 ? 1 : 0;
        overtake.active = i % 200 < 50;
        gesture.active = i % 700 < 70;
        instance.update(frame, 1 / 60, gesture, angles[(i >> 5) & 7]);
        if (leak) kept[i & 63] = { i };
    };
}

/**
 * The PDK-26 wheel: on actions at rest ('wheel-rest') or with both paddles
 * moving every frame ('wheel-pull'), or on today's gear-diff path with a
 * shift every 8 frames ('wheel-legacy-pull'). The renderer's upload clears
 * the update ranges every frame, and so does the probe.
 *
 * @param {string} mode
 * @returns {Promise<(i: number) => void>}
 */
async function probeWheel(mode) {
    const { createCockpitWheel } = await import('../../resources/js/game/cockpitWheel.js');
    const wheel = createCockpitWheel({ lowPower: false });
    const position = wheel.object.getObjectByName('cockpit-wheel-body').geometry.attributes.position;
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const frame = { gear: 3, manual: false };
    if (mode === 'wheel-legacy-pull') {
        return i => {
            frame.gear = 3 + ((i >> 3) & 1);
            wheel.update(frame, 1 / 60);
            position.clearUpdateRanges();
        };
    }
    const pulling = mode === 'wheel-pull';
    return i => {
        if (pulling) {
            actions.paddle[0] = (i % 12) / 12;
            actions.paddle[1] = ((i + 6) % 12) / 12;
        }
        wheel.update(frame, 1 / 60, actions);
        position.clearUpdateRanges();
    };
}
