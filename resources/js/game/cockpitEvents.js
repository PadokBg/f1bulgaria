/**
 * The driver-actions contract (living cockpit W0, spec F0.2): the fixed-shape
 * event record the Game-side presentation latches write, and the outputs the
 * cockpit's actions module fills for the wheel, the display and the hands.
 *
 * Pure: no imports, no three.js. Both shapes are built once and reused every
 * frame, so reading and writing them allocates nothing. Every event field is
 * a number; -1 means "none". An event is new when its `seq` differs from the
 * last one a reader saw; readers keep seq numbers, never the objects.
 * `generation` changes (race reset, replay start and stop) clear every
 * running envelope.
 */

/** Lap and sector timing colours, decided when the event happens. */
export const LAP_STATE = Object.freeze({ NONE: 0, PURPLE: 1, GREEN: 2, YELLOW: 3, INVALID: 4 });

/** Launch phases: grid armed, bite point set (the lights' last phase), lights out. */
export const LAUNCH_PHASE = Object.freeze({ ARMED: 1, BITE: 2, GO: 3 });

/** Overtake events: the energy armed at the line, then an OT deployment, then a BOOST re-deployment. */
export const OT_KIND = Object.freeze({ ARMED: 1, OT: 2, BOOST: 3 });

/** Track flags shown on the wheel. */
export const FLAG = Object.freeze({ OFF: 0, YELLOW: 1, BLUE: 2 });

/** LED strip modes (`actions.led.mode`). */
export const LED_MODE = Object.freeze({ REV: 0, FLASH: 1, LAUNCH: 2, STEADY: 3 });

/** Hand digits in `actions.digits`: right index, middle, ring, then the left ones. */
export const DIGIT = Object.freeze({ R_INDEX: 0, R_MIDDLE: 1, R_RING: 2, L_INDEX: 3, L_MIDDLE: 4, L_RING: 5 });

/** Paddles in `actions.paddle`: [0] the left (downshift), [1] the right (upshift). */
export const PADDLE = Object.freeze({ LEFT: 0, RIGHT: 1 });

/**
 * What the display's info row shows (`actions.display.infoMode`), highest
 * priority first: the lap card (3.0 s; an out-lap label 2.0 s), a flag onset
 * (2.0 s), a sector split (2.5 s), the grid's START, else the delta or lap
 * label (DEFAULT). The card's data is in `frame.events` (lap, sector); the
 * flag kind is the mode itself.
 */
export const INFO_MODE = Object.freeze({ DEFAULT: 0, LAP: 1, OUT_LAP: 2, FLAG_YELLOW: 3, FLAG_BLUE: 4, SECTOR: 5, START: 6 });

/** The status band's pill (`actions.display.pill`): OT/BOOST deploying > team radio > OT armed. */
export const PILL = Object.freeze({ NONE: 0, OT_ARMED: 1, OT: 2, BOOST: 3, RADIO: 4 });

/**
 * @typedef {object} CockpitEvents
 * @property {number} generation
 * @property {{seq: number, time: number, dir: number, fromGear: number, load: number}} shift
 *   dir +1 up / -1 down; load 1 at full throttle, 0.35 otherwise
 * @property {{seq: number, time: number, ms: number, valid: number, untimed: number, lapNo: number,
 *   state: number, s1: number, s2: number, s3: number}} lap  state: LAP_STATE; valid/untimed 0|1
 * @property {{seq: number, time: number, index: number, ms: number, deltaMs: number, state: number}} sector
 * @property {{seq: number, time: number, phase: number}} launch  phase: LAUNCH_PHASE
 * @property {{seq: number, time: number, kind: number}} ot  kind: OT_KIND
 */

/**
 * The event record Game preallocates once (cockpitTelemetry.events). `time`
 * is Game's effectTime at the event.
 *
 * @returns {CockpitEvents}
 */
export function createCockpitEvents() {
    return {
        generation: 0,
        shift: { seq: 0, time: -1, dir: 0, fromGear: 0, load: 0 },
        lap: { seq: 0, time: -1, ms: -1, valid: 0, untimed: 0, lapNo: 0, state: 0, s1: -1, s2: -1, s3: -1 },
        sector: { seq: 0, time: -1, index: -1, ms: -1, deltaMs: 0, state: 0 },
        launch: { seq: 0, time: -1, phase: 0 },
        ot: { seq: 0, time: -1, kind: 0 },
    };
}

/**
 * @typedef {object} ActionOutputs
 * @property {Float32Array} paddle   PADDLE order, 0..1 of the pull
 * @property {Float32Array} digits   DIGIT order, 0..1 of each digit's full flex
 *   (cockpitActions.js DIGIT_FLEX_DEG: index 16°, middle and ring 20°)
 * @property {Float32Array} thumb    right lean, right lift, left lean, left lift (0..1 of
 *   THUMB_REACH leanMaxDeg / liftZ)
 * @property {Int8Array} thumbTarget  [right, left]: COCKPIT_LAYOUT.buttons index the thumb leans to, or -1
 * @property {Float32Array} buttons  Per COCKPIT_LAYOUT.buttons: the functional light level
 *   (0 = no function now; the display's night backlight applies there)
 * @property {{mode: number, echo: number, launchFill: number}} led  mode: LED_MODE; echo: LEDs
 *   the downshift echo lights (0..6, combined by max with the rev count); launchFill 0..1
 * @property {{red: number, yellow: number, blue: number, blinkOn: number}} flags
 *   Levels per lens row, both sides alike (plan X22); blinkOn 0|1
 * @property {{infoMode: number, infoKey: number, chips: Int8Array, pill: number, otCharge5: number,
 *   radio: number, launchRpm50: number, clutch20: number}} display
 *   infoMode: INFO_MODE, infoKey changes whenever the row's content does (redraw on a change);
 *   chips: LAP_STATE per sector; pill: PILL; otCharge5 0..5; radio 0|1; launchRpm50: the RPM
 *   page's rpm / 50 (0 = page off); clutch20: the clutch 0..20
 */

/**
 * The outputs the actions module fills each frame (cockpit.js builds them
 * once with COCKPIT_LAYOUT.buttons.length).
 *
 * @param {number} buttonCount
 * @returns {ActionOutputs}
 */
export function createActionOutputs(buttonCount) {
    const count = Number.isInteger(buttonCount) && buttonCount > 0 ? buttonCount : 0;
    const thumbTarget = new Int8Array(2);
    thumbTarget.fill(-1);
    return {
        paddle: new Float32Array(2),
        digits: new Float32Array(6),
        thumb: new Float32Array(4),
        thumbTarget,
        buttons: new Float32Array(count),
        led: { mode: 0, echo: 0, launchFill: 0 },
        flags: { red: 0, yellow: 0, blue: 0, blinkOn: 1 },
        display: { infoMode: 0, infoKey: 0, chips: new Int8Array(3), pill: 0, otCharge5: 0, radio: 0, launchRpm50: 0, clutch20: 0 },
    };
}
