import assert from 'node:assert/strict';
import {
    TILT_DEADZONE_DEG, TILT_FULL_GAIN_DEG, TILT_INVERT, TILT_MAX_DEG, TILT_NEUTRAL_MAX_DEG, TILT_SETTLE_DEG, TILT_SETTLE_MS,
    TILT_SETTLE_READINGS, createTiltSteer, tiltSteerFrom, tiltWheelAngle,
} from '../../resources/js/game/tiltSteer.js';

// A phone held as a wheel. pitch: the screen tilted back from upright (0 =
// upright, 90 = flat face-up, negative = facing down, e.g. lying on a sofa
// with the phone above the face). turn: rotation about the screen normal,
// clockwise as the player sees it. orientation: the screen orientation angle
// (90 = landscape-primary, the top of the phone to the left; the page's
// forced landscape behaves as 90).
//
// World-up in device coordinates: on a level screen it lies along the
// content's up axis, at 90° − orientation from device +x; turning the phone
// clockwise turns it counter-clockwise in the device frame.
const RAD = Math.PI / 180;
const up = (pitch, turn, orientation) => {
    const direction = (90 - orientation + turn) * RAD;
    return [Math.cos(pitch * RAD) * Math.cos(direction), Math.cos(pitch * RAD) * Math.sin(direction), Math.sin(pitch * RAD)];
};

// W3C DeviceOrientation Euler angles for an up vector: up = (−cosβ·sinγ,
// sinβ, cosβ·cosγ), with beta in [−180, 180) and gamma in [−90, 90), the
// ranges browsers report. Upright landscape sits at the gamma = −90 edge.
const euler = ([x, y, z]) => {
    let beta;
    let gamma;
    if (Math.abs(z) < 1e-12) {
        gamma = -90;
        beta = Math.atan2(y, x) / RAD;
    } else {
        gamma = Math.atan(-x / z) / RAD;
        beta = Math.atan2(y, z / Math.cos(gamma * RAD)) / RAD;
    }
    if (beta >= 180) {
        beta -= 360;
    }

    return { beta, gamma };
};
const reading = (pitch, turn, orientation = 90) => euler(up(pitch, turn, orientation));
const angleAt = (pitch, turn, orientation = 90) => {
    const { beta, gamma } = reading(pitch, turn, orientation);

    return tiltWheelAngle(beta, gamma, orientation);
};
// The readings' clock (DeviceOrientationEvent.timeStamp): 50 ms apart unless
// a check says otherwise.
let clock = 0;
const tick = (ms = 50) => (clock += ms);
// One reading fed to a tilt state; `reported` is the orientation angle the
// browser claims (the phone is held at `orientation`).
const feed = (tilt, pitch, turn, orientation = 90, reported = orientation, timeMs = tick()) => {
    const { beta, gamma } = reading(pitch, turn, orientation);

    return tilt.read(beta, gamma, reported, timeMs);
};
// A grip held still long enough to settle: it is the centre afterwards.
const grip = (tilt, pitch, turn, orientation = 90, reported = orientation) => {
    let steer = null;
    for (let i = 0; i <= TILT_SETTLE_READINGS; i++) {
        steer = feed(tilt, pitch, turn, orientation, reported);
    }
    assert.ok(tilt.calibrated, `pitch ${pitch}° turn ${turn}°: the held grip settled`);

    return steer;
};
const angleGap = (a, b) => {
    const difference = a - b;

    return Math.abs(difference - 360 * Math.round(difference / 360));
};

// The grip at `pitch`, tipped sideways by `tip` degrees: turned about the
// content's up axis, one side edge towards the player. That is not a wheel
// turn, but near flat gravity reads it as a big one: 1° of tip is
// tan(pitch) degrees of wheel.
const tippedUp = (pitch, tip, orientation = 90) => {
    // In the content's frame: x right, y up, z out of the screen.
    const x = Math.sin(pitch * RAD) * Math.sin(tip * RAD);
    const y = Math.cos(pitch * RAD);
    const z = Math.sin(pitch * RAD) * Math.cos(tip * RAD);
    const upAxis = (90 - orientation) * RAD;
    const rightAxis = -orientation * RAD;

    return [x * Math.cos(rightAxis) + y * Math.cos(upAxis), x * Math.sin(rightAxis) + y * Math.sin(upAxis), z];
};
const feedTipped = (tilt, pitch, tip, orientation = 90) => {
    const { beta, gamma } = euler(tippedUp(pitch, tip, orientation));

    return tilt.read(beta, gamma, orientation, tick());
};

const PITCHES = [-60, -40, -10, 0, 5, 15, 30, 45, 60, 75, 85];
const TURNS = [-30, -10, -2, 0, 0.5, 10, 30];

// ── The wheel angle comes back exactly, at any recline and orientation ───
let worst = 0;
for (const orientation of [0, 90, 180, 270]) {
    for (const pitch of PITCHES) {
        for (const turn of TURNS) {
            const angle = angleAt(pitch, turn, orientation);
            assert.notEqual(angle, null, `pitch ${pitch}° turn ${turn}° orientation ${orientation} reads`);
            worst = Math.max(worst, angleGap(angle, turn));
        }
    }
}
assert.ok(worst < 1e-9, `wheel angle recovered within 1e-9° (worst ${worst})`);

// ── Full lock at 28° of wheel for every grip up to a 75° recline (was 42° at
//    a 45° recline, 70° at 60°, never at 65° or more) ────────────────────────
for (const pitch of PITCHES.filter((held) => Math.abs(held) <= TILT_FULL_GAIN_DEG)) {
    const tilt = createTiltSteer({ invert: false });
    assert.equal(feed(tilt, pitch, 0), 0, `pitch ${pitch}°: a level reading steers straight before any grip settles`);
    assert.equal(grip(tilt, pitch, 0), 0, `pitch ${pitch}°: the settled grip is the centre`);
    const at = (turn) => feed(tilt, pitch, turn);
    assert.ok(Math.abs(at(TILT_MAX_DEG) - 1) < 1e-9, `pitch ${pitch}°: full right lock at ${TILT_MAX_DEG}°`);
    assert.ok(Math.abs(at(-TILT_MAX_DEG) + 1) < 1e-9, `pitch ${pitch}°: full left lock at −${TILT_MAX_DEG}°`);
    assert.ok(at(TILT_MAX_DEG - 1) < 0.97, `pitch ${pitch}°: not yet full lock a degree before`);
    assert.equal(at(40), 1, 'clamped at full lock');
    assert.equal(at(-40), -1, 'clamped at full lock');
}

// ── Past 75° the wheel gets heavier, and a flat screen steers straight ─────
assert.equal(TILT_FULL_GAIN_DEG, 75, 'the fade starts at 75° until the owner\'s phone check says otherwise');
for (const side of [1, -1]) {
    let previous = 1;
    for (const recline of [76, 78, 80, 82, 84, 85, 85.9]) {
        const pitch = side * recline;
        const tilt = createTiltSteer({ invert: false });
        assert.equal(grip(tilt, pitch, 0), 0, `pitch ${pitch}°: the settled grip is the centre`);
        const right = feed(tilt, pitch, TILT_MAX_DEG);
        const left = feed(tilt, pitch, -TILT_MAX_DEG);
        assert.ok(right >= 0 && right < previous, `pitch ${pitch}°: a ${TILT_MAX_DEG}° turn steers less than nearer upright (${right})`);
        assert.ok(Math.abs(right + left) < 1e-12, `pitch ${pitch}°: symmetric`);
        previous = right;
    }
    assert.equal(previous, 0, 'nothing left to steer at the flat cut');

    // Full lock is still there, with a bigger turn (51° at 80°).
    const tilt = createTiltSteer({ invert: false });
    grip(tilt, side * 80, 0);
    assert.ok(feed(tilt, side * 80, 50) < 1, '80°: not yet full lock at 50°');
    assert.equal(feed(tilt, side * 80, 52), 1, '80°: full lock at 52°');
}

// ── A sideways tip near flat: at full gain 1° of tip read as 5.7° of wheel
//    at 80° and 11.3° at 85°, so hand tremor steered; the fade holds it at or
//    below its 75° value, tan(75°) = 3.7° ─────────────────────────────────────
{
    const cap = Math.tan(TILT_FULL_GAIN_DEG * RAD);
    for (const pitch of [60, 75, 78, 80, 82, 84, 85, -80]) {
        const tilt = createTiltSteer({ invert: false });
        feedTipped(tilt, pitch, 0);
        const steer = Math.abs(feedTipped(tilt, pitch, 1));
        // The wheel turn this steer stands for (at most the dead zone when 0).
        const wheel = TILT_DEADZONE_DEG + steer * (TILT_MAX_DEG - TILT_DEADZONE_DEG);
        assert.ok(wheel <= cap + 1e-9, `pitch ${pitch}°: 1° of tip steers as ${wheel.toFixed(2)}° of wheel, at most ${cap.toFixed(2)}°`);
    }
    for (let pitch = -85; pitch <= 85; pitch += 5) {
        const tilt = createTiltSteer({ invert: false });
        feedTipped(tilt, pitch, 0);
        for (const tip of [-0.5, 0.5]) {
            assert.equal(feedTipped(tilt, pitch, tip), 0, `pitch ${pitch}°: a ${tip}° tremor steers straight`);
        }
    }
}

// ── A phone being put down on a table, tipping a little on the way, ends
//    straight (it swung to full lock on the way and held it: flat was null,
//    and the page keeps the last steer) ─────────────────────────────────────
{
    const tilt = createTiltSteer({ invert: false });
    let held = 0;
    for (const [pitch, tip] of [[70, 0], [75, 1], [80, 2], [84, 3], [86, 3], [89, 3], [90, 0]]) {
        const steer = feedTipped(tilt, pitch, tip);
        if (steer !== null) {
            held = steer;
        }
        assert.ok(Math.abs(held) < 0.2, `putting it down, ${pitch}° with a ${tip}° tip: steer ${held}`);
    }
    assert.ok(Object.is(held, 0), 'a phone laid flat ends at 0');
}

// ── Screen facing down: no flip at the centre (the old beta wrapped at ±180°
//    and read −1 for a 0.3° turn either way) ────────────────────────────────
{
    const tilt = createTiltSteer({ invert: false });
    grip(tilt, -40, 0.2);
    let previous = -Infinity;
    for (let turn = -20; turn <= 20; turn += 0.1) {
        const steer = feed(tilt, -40, turn);
        assert.ok(steer >= previous - 1e-12, `face-down: steer never turns back (turn ${turn.toFixed(1)}°)`);
        if (Math.abs(turn - 0.2) > TILT_DEADZONE_DEG + 1e-9) {
            assert.equal(Math.sign(steer), Math.sign(turn - 0.2), `face-down: turning ${turn.toFixed(1)}° steers that way`);
        }
        previous = steer;
    }
    assert.equal(feed(tilt, -40, -0.3), 0, 'face-down: a 0.5° wobble steers straight');
    assert.equal(feed(tilt, -40, 0.3), 0);
}

// ── Upright landscape sits on the gamma = ±90 edge: beta jumps 0 ↔ ±180 and
//    gamma −90 ↔ +90 as the screen passes vertical, the steer does not ───────
{
    const tilt = createTiltSteer({ invert: false });
    grip(tilt, -5, 0);
    const steers = [];
    const betas = [];
    for (let pitch = -10; pitch <= 10; pitch += 0.5) {
        const { beta, gamma } = reading(pitch, 12);
        betas.push(beta);
        steers.push(tilt.read(beta, gamma, 90, tick()));
    }
    assert.ok(Math.max(...betas) - Math.min(...betas) > 120, 'the Euler pair does jump across vertical');
    assert.ok(Math.max(...steers) - Math.min(...steers) < 1e-9, 'the steer stays put across vertical');
}

// ── Dead zone, symmetry, linear ramp ───────────────────────────────────────
assert.equal(tiltSteerFrom(TILT_DEADZONE_DEG, 0, false), 0, 'inside the dead zone');
assert.equal(tiltSteerFrom(-TILT_DEADZONE_DEG, 0, false), 0);
assert.ok(Object.is(tiltSteerFrom(-1, 0, false), 0), 'straight is +0, never −0');
assert.ok(Math.abs(tiltSteerFrom((TILT_MAX_DEG + TILT_DEADZONE_DEG) / 2, 0, false) - 0.5) < 1e-12, 'halfway is half lock');
for (const turn of [3, 7.5, 15, 27]) {
    assert.equal(tiltSteerFrom(turn, 0, false), -tiltSteerFrom(-turn, 0, false), `symmetric at ${turn}°`);
}
assert.equal(tiltSteerFrom(5, 0, true), -tiltSteerFrom(5, 0, false), 'invert flips the sign');
assert.equal(TILT_INVERT, false, 'the sign follows the W3C axes until a real phone says otherwise');

// ── A crooked grip is the centre, once it has settled ──────────────────────
{
    const tilt = createTiltSteer({ invert: false });
    assert.ok(feed(tilt, 35, 7) > 0, 'before it settles the level is the centre');
    grip(tilt, 35, 7);
    assert.equal(feed(tilt, 35, 7), 0);
    assert.ok(Math.abs(feed(tilt, 35, 7 + TILT_MAX_DEG) - 1) < 1e-9);
    assert.ok(Math.abs(feed(tilt, 35, 7 - TILT_MAX_DEG) + 1) < 1e-9);
}

// ── A misreported orientation angle cancels out, across the ±180° wrap ─────
{
    const tilt = createTiltSteer({ invert: false });
    assert.equal(feed(tilt, 30, 20, 90, 270), 0, 'unsettled, a grip half a turn off the level steers straight');
    grip(tilt, 30, 0, 90, 270);
    const { beta, gamma } = reading(30, 0, 90);
    assert.ok(Math.abs(Math.abs(tiltWheelAngle(beta, gamma, 270)) - 180) < 1e-9, 'the absolute angle sits on the wrap');
    for (const turn of [-20, -5, 5, 20]) {
        const steer = feed(tilt, 30, turn, 90, 270);
        assert.ok(Math.abs(steer - tiltSteerFrom(turn, 0, false)) < 1e-9, `turn ${turn}° steers as with the right angle`);
    }
}

// ── Browser rounding (0.1°) costs well under the dead zone up to 75° ───────
{
    let worstRounded = 0;
    for (let pitch = -60; pitch <= 75; pitch += 5) {
        for (const turn of TURNS) {
            const { beta, gamma } = reading(pitch, turn);
            const angle = tiltWheelAngle(Math.round(beta * 10) / 10, Math.round(gamma * 10) / 10, 90);
            worstRounded = Math.max(worstRounded, angleGap(angle, turn));
        }
    }
    assert.ok(worstRounded < 0.5, `0.1° rounding moves the wheel by ${worstRounded.toFixed(3)}°`);
}

// ── Flat screen, missing readings, recenter, reset ─────────────────────────
{
    const tilt = createTiltSteer({ invert: false });
    assert.equal(tilt.heard, false);
    assert.equal(tilt.read(null, 10, 90), null, 'a webview reading without beta steers nothing');
    assert.equal(tilt.read(10, undefined, 90), null);
    assert.equal(tilt.read(Number.NaN, 0, 90), null);
    assert.equal(tilt.heard, false, 'empty readings are not the sensor speaking');

    assert.ok(Object.is(feed(tilt, 87, 20), 0), 'within 4° of flat the rotation is noise: straight');
    assert.equal(tilt.heard, true, 'but the sensor did speak');
    assert.ok(Object.is(tilt.read(0, 0, 90), 0), 'flat face-up steers straight');
    assert.notEqual(angleAt(85, 20), null, '85° still reads the wheel');

    // The flat readings set no neutral: the first settled grip does.
    assert.equal(tilt.calibrated, false);
    grip(tilt, 40, 10);
    assert.equal(feed(tilt, 40, 10), 0);
    assert.ok(feed(tilt, 40, 10 + TILT_MAX_DEG) === 1);
    // Laid flat and picked up again: the grip is kept.
    assert.equal(feed(tilt, 88, -30), 0);
    assert.ok(feed(tilt, 40, 10 + TILT_MAX_DEG) === 1, 'a flat reading keeps the grip');

    tilt.recenter();
    assert.equal(tilt.heard, true, 'recenter keeps the sensor');
    assert.equal(tilt.calibrated, false, 'recenter forgets the grip');
    grip(tilt, 40, 25);
    assert.equal(feed(tilt, 40, 25), 0, 'after recenter the next settled grip is the centre');
    tilt.reset();
    assert.equal(tilt.heard, false, 'reset forgets the sensor');
    assert.equal(tilt.calibrated, false, 'and the grip');
    assert.equal(feed(tilt, 40, 25), tiltSteerFrom(25, 0, false), 'until a grip settles the level is the centre again');
}

// ── The first run (W1 lens): „Карай“ is tapped with the phone upright in
//    portrait, the stage turns to landscape (CSS or the OS lock), and the
//    player turns the phone sideways. That portrait pose reads a 90° turn: it
//    became the centre, and the level grip then steered full left lock into
//    the wall. A real phone streams ~60 readings a second, tremor included ──
const tremor = (i) => (i % 2 ? 0.3 : -0.3);
for (const [label, reported] of [['forced landscape (CSS-turned stage)', 90], ['the OS lock, landscape-primary', 90], ['the OS lock, landscape-secondary', 270]]) {
    const tilt = createTiltSteer({ invert: false });
    // landscape-secondary: the phone's top goes right, so its up reads −90° against the stage.
    const portraitTurn = reported === 270 ? -90 : 90;
    for (let i = 0; i < 40; i++) {
        assert.equal(feed(tilt, 20, portraitTurn + tremor(i), reported, reported, tick(16)), 0, `${label}: upright in portrait steers straight`);
    }
    assert.equal(tilt.calibrated, false, `${label}: the portrait pose is never the centre`);
    // The turn to the side, about 0.6 s, reclining from 20° to 35° on the way.
    for (let turn = portraitTurn; Math.abs(turn) > 0.5; turn -= Math.sign(portraitTurn) * 2.5) {
        const steer = feed(tilt, 20 + 15 * (1 - Math.abs(turn) / 90), turn, reported, reported, tick(16));
        assert.ok(Math.abs(steer) <= 1, `${label}: the turn reads a steer in range`);
        if (Math.abs(turn) > TILT_NEUTRAL_MAX_DEG) {
            assert.equal(steer, 0, `${label}: still far from level at ${turn}°: straight`);
        }
    }
    // Held level, with tremor: straight at once, and the grip settles.
    const held = [];
    for (let i = 0; i < 30; i++) {
        held.push(feed(tilt, 35, tremor(i), reported, reported, tick(16)));
    }
    assert.ok(held.every((steer) => steer === 0), `${label}: the level grip steers straight (${held})`);
    assert.equal(tilt.calibrated, true, `${label}: the level grip settled`);
    assert.ok(Math.abs(feed(tilt, 35, TILT_MAX_DEG, reported, reported, tick(16)) - 1) < 0.03, `${label}: full right lock at ${TILT_MAX_DEG}°`);
    assert.ok(Math.abs(feed(tilt, 35, -TILT_MAX_DEG, reported, reported, tick(16)) + 1) < 0.03, `${label}: full left lock`);
    // „Продължи“ or a turned screen recentres while the phone is upright again.
    tilt.recenter();
    for (let i = 0; i < 20; i++) {
        assert.equal(feed(tilt, 20, portraitTurn + tremor(i), reported, reported, tick(16)), 0, `${label}: upright again after a recentre: straight`);
    }
    assert.equal(tilt.calibrated, false);
}

// ── Settling: TILT_SETTLE_READINGS readings over TILT_SETTLE_MS, all within
//    TILT_SETTLE_DEG of the first ─────────────────────────────────────────
{
    const quick = createTiltSteer({ invert: false });
    for (let i = 0; i < TILT_SETTLE_READINGS + 3; i++) {
        feed(quick, 30, 5, 90, 90, tick(10));
    }
    assert.equal(quick.calibrated, false, 'readings closer together than the window do not settle it');
    feed(quick, 30, 5, 90, 90, tick(TILT_SETTLE_MS));
    assert.equal(quick.calibrated, true, 'the window spanned: settled');

    const sparse = createTiltSteer({ invert: false });
    for (let i = 0; i < TILT_SETTLE_READINGS - 1; i++) {
        feed(sparse, 30, 5, 90, 90, tick(TILT_SETTLE_MS));
    }
    assert.equal(sparse.calibrated, false, `fewer than ${TILT_SETTLE_READINGS} readings do not settle it`);

    // A phone that keeps moving (steering through the turns after a
    // recentre) never settles: the level stays the centre.
    const moving = createTiltSteer({ invert: false });
    for (let i = 0; i < 120; i++) {
        const turn = 15 * Math.sin(i / 6);
        const steer = feed(moving, 35, turn, 90, 90, tick(16));
        assert.ok(Math.abs(steer - tiltSteerFrom(turn, 0, false)) < 0.02, `moving: steers from the level (${turn.toFixed(1)}°: ${steer})`);
    }
    assert.equal(moving.calibrated, false, 'a phone steering all the time does not settle');

    // A wobble past the tolerance restarts the window.
    const wobble = createTiltSteer({ invert: false });
    for (let i = 0; i < 12; i++) {
        feed(wobble, 35, i % 3 === 2 ? TILT_SETTLE_DEG + 0.5 : 0, 90, 90, tick(60));
    }
    assert.equal(wobble.calibrated, false, `a ${TILT_SETTLE_DEG + 0.5}° wobble every third reading keeps it unsettled`);

    // A grip held far from level, however still, is never the centre.
    const far = createTiltSteer({ invert: false });
    for (let i = 0; i < 40; i++) {
        assert.equal(feed(far, 35, TILT_NEUTRAL_MAX_DEG + 5, 90, 90, tick(16)), 0, 'far from level, unsettled: straight');
    }
    assert.equal(far.calibrated, false);
}

console.log(`Tilt steer: wheel angle exact from −60° to 85° (worst ${worst.toExponential(1)}°), full lock at ${TILT_MAX_DEG}° on every grip to ${TILT_FULL_GAIN_DEG}°, heavier past it, a 1° tip steers no more than at ${TILT_FULL_GAIN_DEG}°, a phone put down ends straight, no face-down flip, steady across vertical, orientation offsets cancel; the centre is a grip settled within ${TILT_NEUTRAL_MAX_DEG}° of level (${TILT_SETTLE_READINGS} readings, ${TILT_SETTLE_MS} ms, ±${TILT_SETTLE_DEG}°), never the portrait pose „Карай“ is tapped in.`);
