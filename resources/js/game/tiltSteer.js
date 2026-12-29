/**
 * Tilt steering: the phone is the wheel (step 7, critic C1.3).
 *
 * The wheel angle is the screen's rotation about its own normal. The old page
 * code read it from a single Euler angle (`beta` in landscape), which is right
 * only with the screen upright. Full lock, designed at 28° of wheel, took 42°
 * at a 45° recline, 70° at 60° and never came at 65° or more. With the screen
 * facing down (lying on a sofa, the phone above the face) `beta` wraps at
 * ±180°, so the first small turn slammed the wheel to full lock the wrong way.
 *
 * Here the world's "up" is rebuilt from beta and gamma as a vector in device
 * coordinates. W3C DeviceOrientation is intrinsic Z-X'-Y'', and up is the
 * third row of Rz(alpha)·Rx(beta)·Ry(gamma), so alpha (the compass heading)
 * drops out. The direction of that vector in the screen plane, turned by the
 * screen orientation angle, is the wheel angle. It is exact for any recline
 * from 60° face-down to 85° face-up (tilt-steer-selftest pins it). Full lock
 * stays at 28° up to a 75° recline; nearer to flat the wheel gets heavier
 * (TILT_FULL_GAIN_DEG), and a phone lying flat steers straight.
 *
 * Steering is measured from the grip at calibration, so a constant offset
 * cancels: a browser that misreports the orientation angle (or a grip held a
 * little crooked) still steers right. The grip is taken only once it has
 * settled near the content's level (TILT_NEUTRAL_MAX_DEG, either way up):
 * „Карай“ is tapped with the phone still upright in portrait, which reads a
 * 90° turn against the landscape stage. Taken from the first reading, as it
 * was, that pose became the centre, and the level grip the pre-start asks for
 * steered full lock into the wall until „Центрирай“ (W1 lens). Until a grip
 * settles, the content's own level is the centre and a grip far from it
 * steers straight. Pure: the page feeds deviceorientation readings in and
 * sends the result through Game.setTouchInput. The sim gets the same analog
 * −1…1 steer the old tilt sent, which lap traces already carry, so boards and
 * the anti-cheat replays are unaffected.
 */

/** Wheel turn from the calibrated grip for full lock, degrees. */
export const TILT_MAX_DEG = 28;

/** Hand tremor around the centre that still steers straight, degrees. */
export const TILT_DEADZONE_DEG = 2.5;

/**
 * Turning the phone clockwise (as the player sees it) steers right, like a
 * wheel. The sign follows from the W3C axes, but no real phone has confirmed
 * it yet: flip this if the owner's phone check (W1.10 A/B) turns the other way.
 */
export const TILT_INVERT = false;

/**
 * Past this recline, face-up or face-down, the wheel gets heavier, down to no
 * steer at all at the flat cut (about 86°). Near flat, gravity hardly sees a
 * turn of the wheel but sees every sideways tip of the phone: 1° of tip reads
 * as tan(recline) degrees of wheel, 0.6° at 30°, 3.7° at 75°, 5.7° at 80° and
 * 11.3° at 85°. At full gain, hand tremor steered from about 80°, and a phone
 * being put down on a table swung to full lock on the way. The turn from the
 * grip is scaled by (m − m_flat) / (m_75 − m_flat), m being the in-screen
 * length of "up", which holds the tip gain at or below its value at this
 * recline. The wheel angle itself stays exact; full lock past here takes a
 * bigger turn (38° at 78°, 51° at 80°). W1.10 A/B: 90 keeps the full gain up
 * to the flat cut.
 */
export const TILT_FULL_GAIN_DEG = 75;

/**
 * A grip becomes the centre only this close to the content's level (or to
 * its mirror, 180° off: a browser that misreports the orientation angle by
 * half a turn). A phone held upright against the landscape stage reads ±90°.
 */
export const TILT_NEUTRAL_MAX_DEG = 30;

/**
 * Settled: this many readings within TILT_SETTLE_DEG of the first of them,
 * spanning at least TILT_SETTLE_MS. A phone streams about 60 readings a
 * second, so a held grip settles in about a fifth of a second, and a phone
 * on its way from portrait to landscape never does.
 */
export const TILT_SETTLE_READINGS = 4;
export const TILT_SETTLE_DEG = 2;
export const TILT_SETTLE_MS = 200;

const RAD = Math.PI / 180;

/**
 * Below this length of the in-screen part of "up" (the sine of the screen's
 * angle to flat: about 4°) the screen lies almost flat, and its rotation is
 * sensor noise: 0.1° of rounding in beta/gamma moves it by 1.4° here, more
 * nearer to flat.
 */
const MIN_IN_SCREEN_UP = 0.07;

/** The in-screen length of "up" at TILT_FULL_GAIN_DEG of recline. */
const FULL_GAIN_IN_SCREEN_UP = Math.cos(TILT_FULL_GAIN_DEG * RAD);

/**
 * Degrees wrapped into [−180, 180).
 *
 * @param {number} degrees
 * @returns {number}
 */
function wrapDegrees(degrees) {
    return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

/**
 * The screen's rotation about its normal, in degrees within [−180, 180): 0
 * with the screen's horizontal edge level, positive when the phone is turned
 * clockwise as the player sees it.
 *
 * @param {number|null|undefined} beta DeviceOrientationEvent.beta, degrees
 * @param {number|null|undefined} gamma DeviceOrientationEvent.gamma, degrees
 * @param {number} orientationAngle The screen orientation angle (0, 90, 180, 270): how far the content is turned against the device's natural frame
 * @returns {number|null} null when a reading is missing or the screen lies too flat to tell
 */
export function tiltWheelAngle(beta, gamma, orientationAngle) {
    if (!Number.isFinite(beta) || !Number.isFinite(gamma)) {
        return null;
    }
    const upX = screenUpX(beta, gamma);
    const upY = screenUpY(beta);
    if (Math.hypot(upX, upY) < MIN_IN_SCREEN_UP) {
        return null;
    }

    return wheelAngleOf(upX, upY, orientationAngle);
}

/**
 * World-up's device x. Up in device coordinates is the third row of
 * Rz(alpha)·Rx(beta)·Ry(gamma): (−cos β·sin γ, sin β, cos β·cos γ).
 *
 * @param {number} beta
 * @param {number} gamma
 * @returns {number}
 */
function screenUpX(beta, gamma) {
    return -Math.cos(beta * RAD) * Math.sin(gamma * RAD);
}

/**
 * World-up's device y.
 *
 * @param {number} beta
 * @returns {number}
 */
function screenUpY(beta) {
    return Math.sin(beta * RAD);
}

/**
 * Up's direction in the device frame, from +x towards +y, turned into the
 * content's frame. On a level screen up points along the content's own up
 * axis: device +y in portrait (angle 0), +x in landscape-primary (90), −y at
 * 180 and −x at 270.
 *
 * @param {number} upX
 * @param {number} upY
 * @param {number} orientationAngle
 * @returns {number}
 */
function wheelAngleOf(upX, upY, orientationAngle) {
    return wrapDegrees((Math.atan2(upY, upX) / RAD) + orientationAngle - 90);
}

/**
 * How much of the turn steers at this screen angle: 1 up to
 * TILT_FULL_GAIN_DEG of recline, falling linearly in the in-screen length of
 * "up" to 0 at the flat cut.
 *
 * @param {number} inScreenUp The in-screen length of "up", at least MIN_IN_SCREEN_UP
 * @returns {number} 0…1
 */
function nearFlatGain(inScreenUp) {
    if (inScreenUp >= FULL_GAIN_IN_SCREEN_UP) {
        return 1;
    }

    return Math.max(0, (inScreenUp - MIN_IN_SCREEN_UP) / (FULL_GAIN_IN_SCREEN_UP - MIN_IN_SCREEN_UP));
}

/**
 * Steer for a wheel angle, measured from the calibrated neutral.
 *
 * @param {number} angle From tiltWheelAngle
 * @param {number} neutral The wheel angle of the calibrated grip
 * @param {boolean} [invert]
 * @param {number} [gain] The share of the turn that steers (the near-flat fade), before the dead zone
 * @returns {number} −1…1
 */
export function tiltSteerFrom(angle, neutral, invert = TILT_INVERT, gain = 1) {
    const delta = wrapDegrees(angle - neutral) * gain;
    const beyondDeadZone = Math.abs(delta) - TILT_DEADZONE_DEG;
    if (!(beyondDeadZone > 0)) {
        return 0;
    }
    const steer = Math.sign(delta) * Math.min(1, beyondDeadZone / (TILT_MAX_DEG - TILT_DEADZONE_DEG));

    return invert ? -steer : steer;
}

/**
 * Per-session tilt state: the calibrated neutral, the grip that is settling
 * towards it, and whether the sensor has spoken at all.
 *
 * @param {{invert?: boolean}} [options]
 */
export function createTiltSteer({ invert = TILT_INVERT } = {}) {
    let neutral = null;
    let heard = false;
    // The settling grip: its first reading, when it came, how many readings
    // stayed within TILT_SETTLE_DEG of it and the sum of their offsets.
    let settleAnchor = 0;
    let settleSince = 0;
    let settleCount = 0;
    let settleSum = 0;

    /**
     * One reading towards the neutral grip: a level one (either way up) that
     * holds still starts or extends the window, anything else restarts it.
     *
     * @param {number} angle
     * @param {number} timeMs
     */
    const settle = (angle, timeMs) => {
        const level = Math.abs(angle) <= TILT_NEUTRAL_MAX_DEG || Math.abs(angle) >= 180 - TILT_NEUTRAL_MAX_DEG;
        const offset = wrapDegrees(angle - settleAnchor);
        if (!level) {
            settleCount = 0;
        } else if (settleCount === 0 || Math.abs(offset) > TILT_SETTLE_DEG) {
            settleAnchor = angle;
            settleSince = timeMs;
            settleCount = 1;
            settleSum = 0;
        } else {
            settleCount++;
            settleSum += offset;
            if (settleCount >= TILT_SETTLE_READINGS && timeMs - settleSince >= TILT_SETTLE_MS) {
                neutral = wrapDegrees(settleAnchor + settleSum / settleCount);
                settleCount = 0;
            }
        }
    };

    return {
        /**
         * Whether a reading arrived since reset(). Some webviews announce the
         * API and never measure: the page falls back to the steering zone.
         *
         * @returns {boolean}
         */
        get heard() {
            return heard;
        },

        /**
         * Whether a settled grip is the centre now (else the content's level is).
         *
         * @returns {boolean}
         */
        get calibrated() {
            return neutral !== null;
        },

        /**
         * One deviceorientation reading. After a (re)calibration the first
         * grip that settles near the content's level is the neutral one;
         * until then the level itself is the centre, and a grip far from it
         * (the phone still upright in portrait) steers straight.
         *
         * @param {number|null|undefined} beta
         * @param {number|null|undefined} gamma
         * @param {number} orientationAngle
         * @param {number} [timeMs] The reading's time (DeviceOrientationEvent.timeStamp)
         * @returns {number|null} The steer (0 while the screen lies flat), or null when the reading is missing: keep the last one
         */
        read(beta, gamma, orientationAngle, timeMs = performance.now()) {
            if (!Number.isFinite(beta) || !Number.isFinite(gamma)) {
                return null;
            }
            heard = true;
            const upX = screenUpX(beta, gamma);
            const upY = screenUpY(beta);
            const inScreenUp = Math.hypot(upX, upY);
            // A phone put down never holds a lock, and a flat screen's
            // rotation is noise: no grip to calibrate to either.
            if (inScreenUp < MIN_IN_SCREEN_UP) {
                settleCount = 0;
                return 0;
            }
            const angle = wheelAngleOf(upX, upY, orientationAngle);
            const gain = nearFlatGain(inScreenUp);
            if (neutral === null) {
                settle(angle, Number.isFinite(timeMs) ? timeMs : performance.now());
            }
            if (neutral !== null) {
                return tiltSteerFrom(angle, neutral, invert, gain);
            }

            return Math.abs(angle) <= TILT_NEUTRAL_MAX_DEG ? tiltSteerFrom(angle, 0, invert, gain) : 0;
        },

        /** The next settled grip becomes the centre: „Центрирай“, a turned screen, „Продължи“. */
        recenter() {
            neutral = null;
            settleCount = 0;
        },

        /** Tilt switched off, or on again: forget the grip and the sensor. */
        reset() {
            neutral = null;
            settleCount = 0;
            heard = false;
        },
    };
}
