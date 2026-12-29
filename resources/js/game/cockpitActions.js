/**
 * The driver's actions on the wheel (living cockpit: spec WL F0.2 cockpit
 * side, A, B, D, E/F, K, L; plan v2 §5.1 ACTIONS). Game latches presentation
 * events (cockpitEvents.js) and telemetry; this module turns them into the
 * envelopes the wheel (paddles), the display (LED modes, info row, pills,
 * flags) and the hands (fingers, thumb lean) read, so every consumer moves on
 * one clock. It never writes anything but its own outputs.
 *
 * Pure: no three.js, no DOM. One preallocated state array and the fixed-shape
 * outputs of createActionOutputs(); update() allocates nothing.
 *
 * Time. Every envelope is a function of the time since its event
 * (frame.time − event.time, Game's effectTime), not of accumulated dt, so it
 * samples the same curve at 30, 60 and 144 Hz and an event first seen a few
 * frames late joins its envelope part-way. Without frame.time an internal
 * clock advanced by dt stands in and every new event starts at once.
 *
 * Events. frame.events is read fresh every frame; only seq numbers are kept.
 * An event older than its own window when first seen (the cockpit updates
 * only onboard, so a camera switch can reveal old events) is dropped: a
 * switch never replays an old finger pull or lap card. Launch phases are
 * states, not moments: the latest one applies whenever it is seen, at its age.
 * A `generation` change (race reset, replay start and stop) clears every
 * envelope; the clutch fingers ease open instead of snapping.
 *
 * Tear-off (plan X10). While the visor's gesture is active the left hand is
 * off the wheel: its digits, its thumb lean, its clutch fingers and the left
 * paddle (nothing else pulls it) read 0 from the gesture's first frame, as the
 * free fist the hands draw then is at rest. Back on the wheel they ease into
 * their running envelopes over LEFT_REGRIP instead of snapping (on the grid
 * that is the full clutch-finger flex). Lights and pills still work.
 */

import { BRAKING_DOWNSHIFT, CLUTCH_SPEED, REDLINE, SHIFT_RPM } from './drivetrain.js';
import { COCKPIT_LAYOUT } from './cockpitLayout.js';
import {
    DIGIT, INFO_MODE, LAP_STATE, LAUNCH_PHASE, LED_MODE, OT_KIND, PADDLE, PILL, createActionOutputs,
} from './cockpitEvents.js';

/**
 * Paddle and index-finger pull (A, X21): one envelope drives both, so the
 * blade and the finger never drift apart. Attack eases out (cubic), holds,
 * then eases back in and out; 200 ms in all (221 ms on low power, whose
 * attack spans two 30 Hz frames). A pull on the same paddle sooner than
 * minGap after the last one waits for that mark and starts from where the
 * paddle is.
 */
export const PULL_ENVELOPE = Object.freeze({ attack: 0.045, attackLowPower: 0.066, hold: 0.035, release: 0.12, minGap: 0.07 });

/** Full flex of each `actions.digits` entry (DIGIT order): the index pulls a paddle, middle and ring hold the clutch. */
export const DIGIT_FLEX_DEG = Object.freeze([16, 20, 20, 16, 20, 20]);

/**
 * The stylised downshift echo (B, owner D4): the LED count
 * round(peak · sin(π t / duration)), combined by max with the rev count.
 * Off with the braking downshifts, whose blips light the LEDs for real, and
 * under reduced motion or „Без мигащи ефекти“ (frame.reducedMotion): it is a
 * flick, several times a second in a braking zone.
 */
export const DOWNSHIFT_ECHO = Object.freeze({ enabled: !BRAKING_DOWNSHIFT, duration: 0.1, peak: 6 });

/**
 * The automatic box's shift-point flash (D): from `lit` LEDs with the upshift
 * due within `eta` seconds (drivetrain shiftEta), or for `afterUpshift` after
 * an upshift that had `lit` lit. Once on it holds while `holdLit` are lit and
 * the shift is due within `holdEta`, so a noisy estimate cannot flicker it. A
 * throttle below `liftThrottle` is a lift and cancels it. A replay has no live
 * estimate (a value left over from the race would freeze), so there only the
 * after-upshift flash runs, keyed off the replay's own shift events.
 */
export const SHIFT_FLASH = Object.freeze({ lit: 13, holdLit: 12, eta: 0.12, holdEta: 0.16, afterUpshift: 0.05, liftThrottle: 0.5 });

/**
 * The OT/BOOST thumb lean (E/F on PDK-26, plan X23): the caps are beyond the
 * thumb's reach, so the thumb lifts off the grip (`lift` s), turns towards the
 * cap (`lean` s), holds, and returns (`back` s). None at more than `maxSteer`
 * rad of lock; a throttle below `liftThrottle` (the deployment stops) or lock
 * beyond it sends a running lean back early. One more may queue per hand.
 */
export const THUMB_LEAN = Object.freeze({ lift: 0.06, lean: 0.11, hold: 0.14, back: 0.2, maxSteer: 1.2, liftThrottle: 0.95 });

/** The hand whose clutch finger sets the bite point on the grid (K); the other holds the clutch open. */
export const CLUTCH_BITE_SIDE = 'right';

/**
 * Launch clutch fingers (K; PDK-26 builds no clutch paddles, so it is middle
 * and ring fingers only). Armed: both hands flex over `hold` s. Bite: the
 * bite side eases to `bite` over `biteTime` while the other holds. Lights
 * out: the other opens in `drop` s and the bite side follows
 * bite · max(0, 1 − v / CLUTCH_SPEED), linear like the drivetrain's clutch
 * slip, so fingers, engine note and car agree. A reset eases both open over
 * `release` s.
 */
export const CLUTCH_FINGERS = Object.freeze({ hold: 0.35, bite: 0.45, biteTime: 0.25, drop: 0.07, release: 0.25 });

/**
 * Functional cap lights (`actions.buttons`): a deployment flashes its cap for
 * `deployFlashTime`, the cap then stays at `deploying`; OT shows `ready` while
 * overtake energy is left; RADIO glows at `radio` while team radio plays.
 */
export const BUTTON_LIGHT = Object.freeze({ deployFlash: 1, deployFlashTime: 0.08, deploying: 0.7, ready: 0.35, radio: 0.6 });

/** Flag LEDs at an onset (J): `blinks` blinks at 2 Hz (on for `on` of each `period`), then steady. */
export const FLAG_BLINK = Object.freeze({ blinks: 3, period: 0.5, on: 0.25 });

/** How long the info row shows each card (s); the lap card's first `lapBright` s is its bright field. */
export const INFO_WINDOW = Object.freeze({ lap: 3, lapBright: 0.25, outLap: 2, flag: 2, sector: 2.5 });

/**
 * The launch page (L): the LED fill runs from `fillFrom` rpm over `fillSpan`;
 * after lights out the RPM page stays while the clutch is still in, for at
 * most `after` s.
 */
export const LAUNCH_PAGE = Object.freeze({ after: 1.5, fillFrom: 9000, fillSpan: 2000 });

/**
 * After a tear-off (X10) the left hand's paddle, digits and thumb ease back
 * into their envelopes over this long (s, smoothstep), from rest.
 */
export const LEFT_REGRIP = 0.08;

// A gap this long between two updates means the cockpit was off screen: a
// flag onset seen after it is old news (it carries no time of its own).
const RESUME_GAP = 0.25;
// cockpitDisplay.js shiftLightCount(), repeated so this module stays free of
// three.js; cockpit-actions-selftest holds the two together.
const SHIFT_LIGHT_COUNT = COCKPIT_LAYOUT.shiftStrip.led.count;
const SHIFT_LIGHT_SPAN = 1700;
const SHIFT_LIGHT_LEAD = 400;
const LIGHTS_PER_RPM = (SHIFT_LIGHT_COUNT - 1) / (SHIFT_LIGHT_SPAN - SHIFT_LIGHT_LEAD);
const LEAN_HOLD_END = THUMB_LEAN.lift + THUMB_LEAN.lean + THUMB_LEAN.hold;
const LEAN_TOTAL = LEAN_HOLD_END + THUMB_LEAN.back;
const FLAG_BLINK_TIME = FLAG_BLINK.blinks * FLAG_BLINK.period;
const BITE = CLUTCH_BITE_SIDE === 'left' ? PADDLE.LEFT : PADDLE.RIGHT;
const OTHER = 1 - BITE;
const HAND_RIGHT = 0;
const HAND_LEFT = 1;
const RELEASE_PHASE = 4;
const NO_FRAME = Object.freeze({});


// State slots. Every double lives in one Float64Array, and the helpers below
// take only objects and small integers and return nothing or an integer:
// a double passed to, or returned from, a call TurboFan does not inline is
// boxed on the heap (12 bytes a time), and the big helpers here are not
// inlined. NaN = none.
const NOW = 0;
const PRIMED = 1;
const GENERATION = 2;
const SEQ_SHIFT = 3;
const SEQ_LAP = 4;
const SEQ_SECTOR = 5;
const SEQ_LAUNCH = 6;
const SEQ_OT = 7;
const SEQ_FLAG = 8;
const PULL_START = 9; // [2], by PADDLE
const PULL_FROM = 11; // [2]
const PULL_PENDING = 13; // [2]
const PULL_LAST = 15; // [2]
const ECHO_START = 17;
const FLASH_UNTIL = 18;
const FLASH_LATCH = 19;
const LEAN_START = 20; // [2], by hand: 0 right, 1 left
const LEAN_BACK = 22; // [2]
const LEAN_BACK_LEAN = 24; // [2]
const LEAN_BACK_LIFT = 26; // [2]
const LEAN_QUEUED = 28; // [2]
const CLUTCH_PHASE = 30;
const CLUTCH_START = 31;
const CLUTCH_FROM = 32; // [2], by PADDLE side
const CLUTCH_VALUE = 34; // [2]
const CLUTCH_GO = 36;
const OT_KIND_LAST = 37;
const OT_FLASH = 38; // [2]: the OT cap, the BOOST cap
const FLAG_START = 40;
const FLAG_KIND = 41;
const LAP_START = 42;
const LAP_MODE = 43;
const LAP_KEY = 44;
const SECTOR_START = 45;
const SECTOR_KEY = 46;
const CHIPS_CLEAR = 47;
const LEAN_OUT = 48; // [2]: lean, lift of the hand just evaluated
const LEAN_END = 50; // [2]: when the hand's last lean ended
const ANGLE = 52; // |wheel angle| this frame, rad
const TIME_ARG = 53; // a time handed to a helper
const VALUE_OUT = 54; // a value a helper hands back
const ATTACK = 55; // the pull's attack for this tier
const GRIP_OFF = 56; // 1 while the left hand is at the visor (X10)
const GRIP_BACK = 57; // when it took the wheel again (NaN: settled)
const STATE_SIZE = 58;

/**
 * How many shift lights the display lights at `rpm` (cockpitDisplay.js
 * shiftLightCount, the same rule and fallbacks). A convenience for callers;
 * the per-frame path uses the same rule on the telemetry object.
 *
 * @param {number} rpm  Visual rpm
 * @param {number} [upshiftRpm]  Shift point of the active box
 * @returns {number} 0..15
 */
export function litCount(rpm, upshiftRpm) {
    return litOf({ rpm, upshiftRpm });
}

/**
 * The paddle pull at `t` s after its start, from `from` (a retrigger starts
 * where the paddle is).
 *
 * @param {number} t
 * @param {number} from
 * @param {number} attack
 * @returns {number} 0..1
 */
export function pullEnvelope(t, from, attack) {
    if (!(t >= 0)) return from;
    if (t < attack) {
        const k = 1 - t / attack;
        return from + (1 - from) * (1 - k * k * k);
    }
    const holdEnd = attack + PULL_ENVELOPE.hold;
    if (t < holdEnd) return 1;
    const k = (t - holdEnd) / PULL_ENVELOPE.release;
    return k < 1 ? 1 - k * k * (3 - 2 * k) : 0;
}

/**
 * @typedef {object} CockpitActions
 * @property {import('./cockpitEvents.js').ActionOutputs} outputs
 * @property {(frame?: object|null, dt?: number, gesture?: {active: boolean}|null, wheelAngle?: number)
 *   => import('./cockpitEvents.js').ActionOutputs} update
 */

/**
 * @param {{lowPower?: boolean, layout?: typeof COCKPIT_LAYOUT,
 *   outputs?: import('./cockpitEvents.js').ActionOutputs|null}} [options]
 *   `outputs` defaults to createActionOutputs(layout.buttons.length).
 * @returns {CockpitActions}
 */
export function createCockpitActions({ lowPower = false, layout = COCKPIT_LAYOUT, outputs = null } = {}) {
    const buttons = Array.isArray(layout?.buttons) ? layout.buttons : [];
    const out = outputs ?? createActionOutputs(buttons.length);
    const buttonCount = Math.min(out.buttons.length, buttons.length);
    const roleIndex = role => {
        const index = buttons.findIndex(entry => entry?.role === role);
        return index < buttonCount ? index : -1;
    };
    const handOf = index => (index < 0 ? -1 : buttons[index].lean === 'right' ? HAND_RIGHT : buttons[index].lean === 'left' ? HAND_LEFT : -1);
    const otButton = roleIndex('overtake');
    const boostButton = roleIndex('boost');
    const radioButton = roleIndex('radio');
    const otHand = handOf(otButton);
    const boostHand = handOf(boostButton);
    const leanButton = Int8Array.of(
        otHand === HAND_RIGHT ? otButton : boostHand === HAND_RIGHT ? boostButton : -1,
        otHand === HAND_LEFT ? otButton : boostHand === HAND_LEFT ? boostButton : -1,
    );

    const s = new Float64Array(STATE_SIZE);
    s.fill(NaN);
    s[PRIMED] = 0;
    for (const slot of [SEQ_SHIFT, SEQ_LAP, SEQ_SECTOR, SEQ_LAUNCH, SEQ_OT, SEQ_FLAG]) s[slot] = 0;
    s[FLASH_LATCH] = 0;
    s[LEAN_QUEUED] = 0;
    s[LEAN_QUEUED + 1] = 0;
    s[CLUTCH_PHASE] = 0;
    s[CLUTCH_VALUE] = 0;
    s[CLUTCH_VALUE + 1] = 0;
    s[OT_KIND_LAST] = 0;
    s[FLAG_KIND] = INFO_MODE.DEFAULT;
    s[ANGLE] = 0;
    s[ATTACK] = lowPower === true ? PULL_ENVELOPE.attackLowPower : PULL_ENVELOPE.attack;
    s[GRIP_OFF] = 0;
    clearOutputs();

    /**
     * Once per frame (cockpit.update), before the wheel, the display and the
     * hands read the outputs. Garbage input reads as "nothing happening".
     *
     * @param {object|null} [telemetry]  cockpit.js CockpitTelemetry
     * @param {number} [dt]  Only used without telemetry.time
     * @param {{active: boolean}|null} [gesture]  The visor's tear-off gesture (visorTimeline.js)
     * @param {number} [wheelAngle]  Steering wheel rotation, rad
     * @returns {import('./cockpitEvents.js').ActionOutputs}
     */
    function update(telemetry, dt = 1 / 60, gesture = null, wheelAngle = 0) {
        const frame = telemetry ?? NO_FRAME;
        const hasTime = Number.isFinite(frame.time);
        const previous = s[NOW];
        const primed = s[PRIMED] === 1;
        let now = 0;
        if (hasTime) {
            now = frame.time;
        } else if (primed) {
            now = previous + (Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0);
        }
        const resumed = !primed || !(now - previous <= RESUME_GAP);
        s[NOW] = now;
        s[ANGLE] = Number.isFinite(wheelAngle) ? Math.abs(wheelAngle) : 0;
        // Game's effectTime only runs forwards; if a clock ever steps back,
        // every running envelope would be in its future: start over.
        if (primed && now < previous - 1e-6) clearEnvelopes();

        const events = frame.events;
        if (events !== null && typeof events === 'object') readEvents(events, frame, hasTime);
        readFlagOnset(frame, resumed);
        s[PRIMED] = 1;

        writePaddles();
        writeClutch(frame);
        writeLeans(frame);
        writeLights(frame);
        writeDisplay(frame);

        const digits = out.digits;
        digits[DIGIT.R_INDEX] = out.paddle[PADDLE.RIGHT];
        digits[DIGIT.L_INDEX] = out.paddle[PADDLE.LEFT];
        digits[DIGIT.R_MIDDLE] = s[CLUTCH_VALUE + PADDLE.RIGHT];
        digits[DIGIT.R_RING] = s[CLUTCH_VALUE + PADDLE.RIGHT];
        digits[DIGIT.L_MIDDLE] = s[CLUTCH_VALUE + PADDLE.LEFT];
        digits[DIGIT.L_RING] = s[CLUTCH_VALUE + PADDLE.LEFT];

        // X10: the left hand at the visor moves nothing on the wheel; back on
        // it, it eases in (a camera switch in between shows it as it is).
        const away = gesture !== null && typeof gesture === 'object' && gesture.active === true;
        if (away) {
            s[GRIP_OFF] = 1;
            s[GRIP_BACK] = NaN;
        } else if (s[GRIP_OFF] === 1) {
            s[GRIP_OFF] = 0;
            s[GRIP_BACK] = resumed ? NaN : now;
        }
        let grip = 1;
        if (away) {
            grip = 0;
        } else {
            const k = (now - s[GRIP_BACK]) / LEFT_REGRIP;
            if (k >= 0 && k < 1) {
                grip = k * k * (3 - 2 * k);
            } else {
                s[GRIP_BACK] = NaN;
            }
        }
        if (grip < 1) {
            out.paddle[PADDLE.LEFT] *= grip;
            digits[DIGIT.L_INDEX] = out.paddle[PADDLE.LEFT];
            digits[DIGIT.L_MIDDLE] *= grip;
            digits[DIGIT.L_RING] *= grip;
            out.thumb[2] *= grip;
            out.thumb[3] *= grip;
            if (grip === 0) out.thumbTarget[HAND_LEFT] = -1;
        }
        return out;
    }

    function readEvents(events, frame, hasTime) {
        const now = s[NOW];
        const generation = events.generation;
        if (Number.isFinite(generation) && generation !== s[GENERATION]) {
            if (Number.isFinite(s[GENERATION])) clearEnvelopes();
            s[GENERATION] = generation;
        }

        const shift = events.shift;
        if (shift !== null && typeof shift === 'object' && shift.seq !== s[SEQ_SHIFT]) {
            s[SEQ_SHIFT] = shift.seq;
            const time = shift.time;
            // Age at first sight: never negative, 0 without a clock or a time.
            const age = hasTime && time >= 0 && now > time ? now - time : 0;
            const dir = shift.dir;
            const attack = s[ATTACK];
            if (age <= attack + PULL_ENVELOPE.hold + PULL_ENVELOPE.release && (dir === 1 || dir === -1)) {
                s[TIME_ARG] = now - age;
                triggerPull(dir > 0 ? PADDLE.RIGHT : PADDLE.LEFT);
                if (dir < 0 && DOWNSHIFT_ECHO.enabled && age <= DOWNSHIFT_ECHO.duration) s[ECHO_START] = now - age;
                if (dir > 0 && frame.manual !== true && age < SHIFT_FLASH.afterUpshift && litOf(frame) >= SHIFT_FLASH.lit) {
                    s[FLASH_UNTIL] = now - age + SHIFT_FLASH.afterUpshift;
                }
            }
        }

        // Sectors before the lap: an S3 split and its lap land in one frame.
        const sector = events.sector;
        if (sector !== null && typeof sector === 'object' && sector.seq !== s[SEQ_SECTOR]) {
            s[SEQ_SECTOR] = sector.seq;
            const index = sector.index;
            if (index === 0 || index === 1 || index === 2) {
                const chips = out.display.chips;
                if (index === 0) {
                    // A new lap's first split: the last lap's chips go.
                    chips[1] = 0;
                    chips[2] = 0;
                    s[CHIPS_CLEAR] = NaN;
                }
                // Chips are state, so a late split still colours its chip.
                const state = sector.state;
                chips[index] = Number.isInteger(state) && state >= LAP_STATE.NONE && state <= LAP_STATE.INVALID ? state : LAP_STATE.NONE;
                const time = sector.time;
                const age = hasTime && time >= 0 && now > time ? now - time : 0;
                if (age < INFO_WINDOW.sector) {
                    s[SECTOR_START] = now - age;
                    s[SECTOR_KEY] = sector.seq;
                }
            }
        }

        const lap = events.lap;
        if (lap !== null && typeof lap === 'object' && lap.seq !== s[SEQ_LAP]) {
            s[SEQ_LAP] = lap.seq;
            const untimed = lap.untimed === 1;
            const cardTime = untimed ? INFO_WINDOW.outLap : INFO_WINDOW.lap;
            const time = lap.time;
            const age = hasTime && time >= 0 && now > time ? now - time : 0;
            if (age < cardTime) {
                s[LAP_START] = now - age;
                s[LAP_MODE] = untimed ? INFO_MODE.OUT_LAP : INFO_MODE.LAP;
                s[LAP_KEY] = lap.seq;
            }
            // A split newer than this lap (both first seen after a camera
            // switch) already belongs to the next lap: its chip stays, the
            // finished lap's chips and any split the view missed go now.
            // Otherwise the finished lap's chips stay with its card, then clear.
            const next = sector !== null && typeof sector === 'object' && sector.time > time
                && (sector.index === 0 || sector.index === 1 || sector.index === 2) ? sector.index : -1;
            if (next >= 0) {
                const chips = out.display.chips;
                for (let i = 0; i < 3; i++) {
                    if (i !== next) chips[i] = 0;
                }
                s[CHIPS_CLEAR] = NaN;
            } else {
                s[CHIPS_CLEAR] = age < cardTime ? now - age + cardTime : now;
            }
        }

        const launch = events.launch;
        if (launch !== null && typeof launch === 'object' && launch.seq !== s[SEQ_LAUNCH]) {
            s[SEQ_LAUNCH] = launch.seq;
            const phase = launch.phase;
            const time = launch.time;
            s[TIME_ARG] = hasTime && time >= 0 && now > time ? time : now;
            if (phase === LAUNCH_PHASE.GO) {
                setClutchPhase(LAUNCH_PHASE.GO);
                s[CLUTCH_GO] = s[TIME_ARG];
            } else if ((phase === LAUNCH_PHASE.ARMED || phase === LAUNCH_PHASE.BITE) && frame.launch !== false) {
                // A grid phase only while the grid is on: after a reset it is history.
                setClutchPhase(phase);
            }
        }

        const ot = events.ot;
        if (ot !== null && typeof ot === 'object' && ot.seq !== s[SEQ_OT]) {
            s[SEQ_OT] = ot.seq;
            const kind = ot.kind;
            if (kind === OT_KIND.ARMED) {
                s[OT_KIND_LAST] = 0;
            } else if (kind === OT_KIND.OT || kind === OT_KIND.BOOST) {
                s[OT_KIND_LAST] = kind;
                const time = ot.time;
                const age = hasTime && time >= 0 && now > time ? now - time : 0;
                const boost = kind === OT_KIND.BOOST;
                if ((boost ? boostButton : otButton) >= 0) s[OT_FLASH + (boost ? 1 : 0)] = now - age;
                const hand = boost ? boostHand : otHand;
                if (hand >= 0 && age < LEAN_TOTAL) {
                    s[TIME_ARG] = now - age;
                    triggerLean(hand);
                }
            }
        }
    }

    /** J: a flag onset (a seq in telemetry) starts the blink and the info card. */
    function readFlagOnset(frame, resumed) {
        const onset = frame.flagOnset;
        if (!Number.isFinite(onset) || onset === s[SEQ_FLAG]) return;
        s[SEQ_FLAG] = onset;
        if (resumed || frame.replay === true) return;
        const yellow = frame.flagYellow > 0;
        if (!yellow && !(frame.flagBlue > 0)) return;
        s[FLAG_START] = s[NOW];
        s[FLAG_KIND] = yellow ? INFO_MODE.FLAG_YELLOW : INFO_MODE.FLAG_BLUE;
    }

    /** A pull on `side` starting at TIME_ARG. */
    function triggerPull(side) {
        const start = s[TIME_ARG];
        // A pull still waiting for its mark goes first, if that mark has passed.
        const pending = s[PULL_PENDING + side];
        if (start >= pending) {
            s[TIME_ARG] = pending;
            startPull(side);
            s[TIME_ARG] = start;
        }
        const last = s[PULL_LAST + side];
        if (start - last < PULL_ENVELOPE.minGap) {
            // Too soon after the last pull on this paddle: it fires at the
            // minGap mark (one pending per paddle).
            s[PULL_PENDING + side] = last + PULL_ENVELOPE.minGap;
            return;
        }
        startPull(side);
    }

    /** Starts `side`'s pull at TIME_ARG, from where the paddle is then. */
    function startPull(side) {
        pullValue(side);
        s[PULL_FROM + side] = s[VALUE_OUT];
        s[PULL_START + side] = s[TIME_ARG];
        s[PULL_LAST + side] = s[TIME_ARG];
        s[PULL_PENDING + side] = NaN;
    }

    /** `side`'s pull at time TIME_ARG into VALUE_OUT (pullEnvelope, inline). */
    function pullValue(side) {
        const attack = s[ATTACK];
        const t = s[TIME_ARG] - s[PULL_START + side];
        let value = 0;
        if (t >= 0 && t < attack) {
            const from = s[PULL_FROM + side];
            const k = 1 - t / attack;
            value = from + (1 - from) * (1 - k * k * k);
        } else if (t >= attack && t < attack + PULL_ENVELOPE.hold) {
            value = 1;
        } else if (t >= attack + PULL_ENVELOPE.hold) {
            const k = (t - attack - PULL_ENVELOPE.hold) / PULL_ENVELOPE.release;
            value = k < 1 ? 1 - k * k * (3 - 2 * k) : 0;
        }
        s[VALUE_OUT] = value;
    }

    function writePaddles() {
        const now = s[NOW];
        const total = s[ATTACK] + PULL_ENVELOPE.hold + PULL_ENVELOPE.release;
        for (let side = 0; side < 2; side++) {
            if (now >= s[PULL_PENDING + side]) {
                s[TIME_ARG] = s[PULL_PENDING + side];
                startPull(side);
            }
            if (now - s[PULL_START + side] >= total) s[PULL_START + side] = NaN;
            s[TIME_ARG] = now;
            pullValue(side);
            out.paddle[side] = s[VALUE_OUT];
        }
    }

    /** Enters clutch `phase` at TIME_ARG, from the fingers' current values. */
    function setClutchPhase(phase) {
        s[CLUTCH_FROM + PADDLE.LEFT] = s[CLUTCH_VALUE + PADDLE.LEFT];
        s[CLUTCH_FROM + PADDLE.RIGHT] = s[CLUTCH_VALUE + PADDLE.RIGHT];
        s[CLUTCH_PHASE] = phase;
        s[CLUTCH_START] = s[TIME_ARG];
    }

    function writeClutch(frame) {
        const now = s[NOW];
        let phase = s[CLUTCH_PHASE];
        // The grid ended without lights out (a restart, a quit): let go.
        if ((phase === LAUNCH_PHASE.ARMED || phase === LAUNCH_PHASE.BITE) && frame.launch === false) {
            s[TIME_ARG] = now;
            setClutchPhase(RELEASE_PHASE);
            phase = RELEASE_PHASE;
        }
        if (phase === 0) {
            s[CLUTCH_VALUE] = 0;
            s[CLUTCH_VALUE + 1] = 0;
            return;
        }
        const t = Math.max(0, now - s[CLUTCH_START]);
        const fromBite = s[CLUTCH_FROM + BITE];
        const fromOther = s[CLUTCH_FROM + OTHER];
        let bite = 0;
        let other = 0;
        if (phase === LAUNCH_PHASE.ARMED) {
            const k = Math.min(1, t / CLUTCH_FINGERS.hold);
            const e = k * k * (3 - 2 * k);
            bite = fromBite + (1 - fromBite) * e;
            other = fromOther + (1 - fromOther) * e;
        } else if (phase === LAUNCH_PHASE.BITE) {
            const k = Math.min(1, t / CLUTCH_FINGERS.biteTime);
            const e = k * k * (3 - 2 * k);
            bite = fromBite + (CLUTCH_FINGERS.bite - fromBite) * e;
            other = fromOther + (1 - fromOther) * e;
        } else if (phase === LAUNCH_PHASE.GO) {
            const k = Math.min(1, t / CLUTCH_FINGERS.drop);
            other = fromOther * (1 - k * k * (3 - 2 * k));
            const rawSpeed = Number.isFinite(frame.speedMs) ? frame.speedMs : Number.isFinite(frame.speedKph) ? frame.speedKph / 3.6 : 0;
            const slip = Math.max(0, 1 - Math.max(0, rawSpeed) / CLUTCH_SPEED);
            bite = Math.min(fromBite, CLUTCH_FINGERS.bite) * slip;
            if (bite === 0 && other === 0) s[CLUTCH_PHASE] = 0;
        } else {
            const k = Math.min(1, t / CLUTCH_FINGERS.release);
            const e = 1 - k * k * (3 - 2 * k);
            bite = fromBite * e;
            other = fromOther * e;
            if (k >= 1) s[CLUTCH_PHASE] = 0;
        }
        s[CLUTCH_VALUE + BITE] = bite;
        s[CLUTCH_VALUE + OTHER] = other;
    }

    /** A lean of `hand` starting at TIME_ARG (none at lock; one queued behind a running one). */
    function triggerLean(hand) {
        if (s[ANGLE] > THUMB_LEAN.maxSteer) return;
        if (Number.isFinite(s[LEAN_START + hand])) {
            s[LEAN_QUEUED + hand] = 1;
            return;
        }
        s[LEAN_START + hand] = s[TIME_ARG];
        s[LEAN_BACK + hand] = NaN;
    }

    function writeLeans(frame) {
        const now = s[NOW];
        const lifted = Number.isFinite(frame.throttle) && frame.throttle < THUMB_LEAN.liftThrottle;
        const cancel = s[ANGLE] > THUMB_LEAN.maxSteer || lifted;
        for (let hand = 0; hand < 2; hand++) {
            leanAt(hand, cancel);
            if (!Number.isFinite(s[LEAN_START + hand]) && s[LEAN_QUEUED + hand] === 1) {
                // A queued lean starts where the last one ended; at lock or on
                // a lift it is dropped, like a new one would be.
                s[LEAN_QUEUED + hand] = 0;
                if (!cancel) {
                    const end = s[LEAN_END + hand];
                    s[LEAN_START + hand] = end <= now ? end : now;
                    s[LEAN_BACK + hand] = NaN;
                    leanAt(hand, cancel);
                }
            }
            const running = Number.isFinite(s[LEAN_START + hand]);
            out.thumb[hand * 2] = running ? s[LEAN_OUT] : 0;
            out.thumb[hand * 2 + 1] = running ? s[LEAN_OUT + 1] : 0;
            out.thumbTarget[hand] = running ? leanButton[hand] : -1;
        }
    }

    /**
     * One hand's lean at NOW into LEAN_OUT (lean, lift). When it ends, the
     * slot is freed and LEAN_END holds the time it ended.
     */
    function leanAt(hand, cancel) {
        const now = s[NOW];
        s[LEAN_OUT] = 0;
        s[LEAN_OUT + 1] = 0;
        const begin = s[LEAN_START + hand];
        if (!(now >= begin)) return;
        if (!(now >= s[LEAN_BACK + hand])) {
            const t = now - begin;
            if (t >= LEAN_HOLD_END) {
                s[LEAN_BACK + hand] = begin + LEAN_HOLD_END;
                s[LEAN_BACK_LEAN + hand] = 1;
                s[LEAN_BACK_LIFT + hand] = 1;
            } else {
                let lift = 1;
                let lean = 0;
                if (t < THUMB_LEAN.lift) {
                    const k = 1 - Math.max(0, t / THUMB_LEAN.lift);
                    lift = 1 - k * k * k;
                } else {
                    const k = Math.min(1, (t - THUMB_LEAN.lift) / THUMB_LEAN.lean);
                    lean = k * k * (3 - 2 * k);
                }
                if (!cancel) {
                    s[LEAN_OUT] = lean;
                    s[LEAN_OUT + 1] = lift;
                    return;
                }
                s[LEAN_BACK + hand] = now;
                s[LEAN_BACK_LEAN + hand] = lean;
                s[LEAN_BACK_LIFT + hand] = lift;
            }
        }
        const back = s[LEAN_BACK + hand];
        const k = (now - back) / THUMB_LEAN.back;
        if (k >= 1) {
            s[LEAN_START + hand] = NaN;
            s[LEAN_BACK + hand] = NaN;
            s[LEAN_END + hand] = back + THUMB_LEAN.back;
            return;
        }
        const f = 1 - k * k * (3 - 2 * k);
        s[LEAN_OUT] = s[LEAN_BACK_LEAN + hand] * f;
        s[LEAN_OUT + 1] = s[LEAN_BACK_LIFT + hand] * f;
    }

    function writeLights(frame) {
        const now = s[NOW];
        const rawRpm = frame.rpm;
        const rpm = Number.isFinite(rawRpm) ? Math.min(Math.max(rawRpm, 0), REDLINE) : 0;
        const launching = frame.launch === true;
        const led = out.led;

        // B: the downshift echo.
        let echo = 0;
        const echoT = now - s[ECHO_START];
        if (echoT >= 0 && echoT <= DOWNSHIFT_ECHO.duration) {
            echo = Math.max(0, Math.round(DOWNSHIFT_ECHO.peak * Math.sin(Math.PI * echoT / DOWNSHIFT_ECHO.duration)));
        } else if (echoT > DOWNSHIFT_ECHO.duration) {
            s[ECHO_START] = NaN;
        }
        led.echo = launching || frame.reducedMotion === true ? 0 : echo;

        // D: the automatic box's shift-point flash (the manual box and the
        // limiter keep the display's own flash).
        let flash = false;
        if (frame.manual !== true && !launching) {
            const eta = frame.shiftEta;
            const lifted = Number.isFinite(frame.throttle) && frame.throttle < SHIFT_FLASH.liftThrottle;
            if (!lifted && frame.replay !== true && Number.isFinite(eta) && eta >= 0) {
                const lit = litOf(frame);
                flash = s[FLASH_LATCH] === 1
                    ? eta <= SHIFT_FLASH.holdEta && lit >= SHIFT_FLASH.holdLit
                    : eta <= SHIFT_FLASH.eta && lit >= SHIFT_FLASH.lit;
            }
            s[FLASH_LATCH] = flash ? 1 : 0;
            if (now < s[FLASH_UNTIL]) flash = true;
        } else {
            s[FLASH_LATCH] = 0;
        }
        led.mode = launching ? LED_MODE.LAUNCH
            : flash ? (frame.reducedMotion === true ? LED_MODE.STEADY : LED_MODE.FLASH)
                : LED_MODE.REV;
        const fill = (rpm - LAUNCH_PAGE.fillFrom) / LAUNCH_PAGE.fillSpan;
        led.launchFill = launching ? Math.min(1, Math.max(0, fill)) : 0;

        // J: lens rows, both sides alike (X22). Red is the grid (as before).
        const replay = frame.replay === true;
        const flags = out.flags;
        flags.red = launching ? 1 : 0;
        flags.yellow = !replay && frame.flagYellow > 0 ? 1 : 0;
        flags.blue = !replay && frame.flagBlue > 0 ? 1 : 0;
        const blinkT = now - s[FLAG_START];
        flags.blinkOn = blinkT >= 0 && blinkT < FLAG_BLINK_TIME ? (blinkT % FLAG_BLINK.period < FLAG_BLINK.on ? 1 : 0) : 1;

        // E/F/H: functional cap lights; 0 leaves a cap to the night backlight.
        const levels = out.buttons;
        for (let i = 0; i < buttonCount; i++) levels[i] = 0;
        const overtake = frame.overtake;
        const hasOvertake = overtake !== null && typeof overtake === 'object';
        const active = hasOvertake && overtake.active === true;
        const rawCharge = hasOvertake ? overtake.charge : 0;
        const charged = Number.isFinite(rawCharge) && rawCharge > 0;
        const boosting = active && s[OT_KIND_LAST] === OT_KIND.BOOST;
        if (otButton >= 0) {
            const t = now - s[OT_FLASH];
            levels[otButton] = t >= 0 && t < BUTTON_LIGHT.deployFlashTime ? BUTTON_LIGHT.deployFlash
                : active && !boosting ? BUTTON_LIGHT.deploying
                    : charged ? BUTTON_LIGHT.ready : 0;
        }
        if (boostButton >= 0) {
            const t = now - s[OT_FLASH + 1];
            levels[boostButton] = t >= 0 && t < BUTTON_LIGHT.deployFlashTime ? BUTTON_LIGHT.deployFlash
                : boosting ? BUTTON_LIGHT.deploying : 0;
        }
        if (radioButton >= 0 && frame.radio > 0) levels[radioButton] = BUTTON_LIGHT.radio;
    }

    function writeDisplay(frame) {
        const now = s[NOW];
        const display = out.display;
        const rawRpm = frame.rpm;
        const rpm = Number.isFinite(rawRpm) ? Math.min(Math.max(rawRpm, 0), REDLINE) : 0;
        const launching = frame.launch === true;

        if (now >= s[CHIPS_CLEAR]) {
            display.chips.fill(0);
            s[CHIPS_CLEAR] = NaN;
        }

        let mode = INFO_MODE.DEFAULT;
        let key = 0;
        const lapT = now - s[LAP_START];
        const flagT = now - s[FLAG_START];
        const sectorT = now - s[SECTOR_START];
        if (lapT >= 0 && lapT < (s[LAP_MODE] === INFO_MODE.OUT_LAP ? INFO_WINDOW.outLap : INFO_WINDOW.lap)) {
            mode = s[LAP_MODE];
            // The card's bright field, then its dark one: one redraw each.
            key = mode === INFO_MODE.LAP ? s[LAP_KEY] * 2 + (lapT >= INFO_WINDOW.lapBright ? 1 : 0) : s[LAP_KEY];
        } else if (flagT >= 0 && flagT < INFO_WINDOW.flag && frame.replay !== true) {
            mode = s[FLAG_KIND];
            key = s[SEQ_FLAG];
        } else if (sectorT >= 0 && sectorT < INFO_WINDOW.sector) {
            mode = INFO_MODE.SECTOR;
            key = s[SECTOR_KEY];
        } else if (launching) {
            mode = INFO_MODE.START;
        }
        display.infoMode = mode;
        display.infoKey = key;

        const overtake = frame.overtake;
        const hasOvertake = overtake !== null && typeof overtake === 'object';
        const active = hasOvertake && overtake.active === true;
        const rawCharge = hasOvertake ? overtake.charge : 0;
        const charge = Number.isFinite(rawCharge) ? Math.min(1, Math.max(0, rawCharge)) : 0;
        const radio = frame.radio > 0;
        display.radio = radio ? 1 : 0;
        display.otCharge5 = hasOvertake ? Math.round(charge * 5) : 0;
        display.pill = active ? (s[OT_KIND_LAST] === OT_KIND.BOOST ? PILL.BOOST : PILL.OT)
            : radio ? PILL.RADIO
                : hasOvertake && charge > 0 ? PILL.OT_ARMED : PILL.NONE;

        const clutch = Math.max(s[CLUTCH_VALUE], s[CLUTCH_VALUE + 1]);
        display.clutch20 = Math.round(clutch * 20);
        const page = launching || (now - s[CLUTCH_GO] < LAUNCH_PAGE.after && clutch > 0);
        display.launchRpm50 = page ? Math.max(1, Math.round(rpm / 50)) : 0;
    }

    /** A generation change: every envelope ends; the clutch fingers ease open. */
    function clearEnvelopes() {
        for (let side = 0; side < 2; side++) {
            s[PULL_START + side] = NaN;
            s[PULL_FROM + side] = 0;
            s[PULL_PENDING + side] = NaN;
            s[PULL_LAST + side] = NaN;
            s[LEAN_START + side] = NaN;
            s[LEAN_BACK + side] = NaN;
            s[LEAN_QUEUED + side] = 0;
            s[OT_FLASH + side] = NaN;
        }
        s[ECHO_START] = NaN;
        s[FLASH_UNTIL] = NaN;
        s[FLASH_LATCH] = 0;
        s[OT_KIND_LAST] = 0;
        s[FLAG_START] = NaN;
        s[LAP_START] = NaN;
        s[SECTOR_START] = NaN;
        s[CHIPS_CLEAR] = NaN;
        s[CLUTCH_GO] = NaN;
        out.display.chips.fill(0);
        if (s[CLUTCH_VALUE] > 0 || s[CLUTCH_VALUE + 1] > 0) {
            s[TIME_ARG] = s[NOW];
            setClutchPhase(RELEASE_PHASE);
        } else {
            s[CLUTCH_PHASE] = 0;
        }
    }

    function clearOutputs() {
        out.paddle.fill(0);
        out.digits.fill(0);
        out.thumb.fill(0);
        out.thumbTarget.fill(-1);
        out.buttons.fill(0);
        out.led.mode = LED_MODE.REV;
        out.led.echo = 0;
        out.led.launchFill = 0;
        out.flags.red = 0;
        out.flags.yellow = 0;
        out.flags.blue = 0;
        out.flags.blinkOn = 1;
        const display = out.display;
        display.infoMode = INFO_MODE.DEFAULT;
        display.infoKey = 0;
        display.chips.fill(0);
        display.pill = PILL.NONE;
        display.otCharge5 = 0;
        display.radio = 0;
        display.launchRpm50 = 0;
        display.clutch20 = 0;
    }

    return { outputs: out, update };
}

/** litCount on the telemetry object: takes no double, returns a small integer. */
function litOf(frame) {
    const rawUpshift = frame.upshiftRpm;
    const upshift = Number.isFinite(rawUpshift) && rawUpshift > SHIFT_LIGHT_SPAN ? Math.min(rawUpshift, REDLINE) : SHIFT_RPM;
    const rawRpm = frame.rpm;
    const rpm = Number.isFinite(rawRpm) ? Math.min(Math.max(rawRpm, 0), REDLINE) : 0;
    const first = upshift - SHIFT_LIGHT_SPAN;
    return rpm >= first ? Math.min(SHIFT_LIGHT_COUNT, 1 + Math.floor((rpm - first) * LIGHTS_PER_RPM + 1e-9)) : 0;
}
