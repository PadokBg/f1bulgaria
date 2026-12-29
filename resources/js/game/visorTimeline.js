/**
 * The tear-off timeline (visor spec F4): one table every consumer reads, so
 * the visor sim (peel, events), the hands (keyframes, film) and the cockpit
 * actions (left-hand suppression, plan X10) never disagree about a phase.
 *
 * Pure: no imports, no three.js. Times are seconds from the gesture's start.
 *
 * | t (s)       | Phase                                                          |
 * |-------------|----------------------------------------------------------------|
 * | 0.00–0.14   | release: lifts 3.5 cm off the rim towards the eye              |
 * | 0.14–0.34   | reach: large, out of the left edge at about 0.28               |
 * | 0.34–0.44   | grab at the tab, off-screen                                    |
 * | 0.44–0.56   | pull, off-screen; PEEL_START and TUG fire at 0.44              |
 * | 0.44–0.60   | screen peel (F5), overlapping pull and return                  |
 * | 0.56–0.76   | return: re-enters lower-left at about 0.62 holding the film    |
 * | 0.76–0.88   | tuck below the frame (toss: the film is let go at 0.70)        |
 * | 0.88–1.12   | regrip, ease-out-back with about 3% overshoot                  |
 */

export const TEAR_OFF = Object.freeze({
    release: 0,
    reach: 0.14,
    grab: 0.34,
    pull: 0.44,
    /** The peel runs on the screen from here (PEEL_START and TUG fire at this time). */
    peelStart: 0.44,
    return: 0.56,
    peelEnd: 0.60,
    /** 'toss' exit only: the film leaves the glove here. */
    tossRelease: 0.70,
    tuck: 0.76,
    regrip: 0.88,
    total: 1.12,
    /** An abort before the pull: back on the grip in this long (ease-out cubic), no film used. */
    abortRegrip: 0.18,
    /** An abort after the pull started: the peel finishes, the hand regrips in this long. */
    lateAbortRegrip: 0.2,
});

/** The hand phases in order (the peel overlaps pull and return; it is not one of them). */
export const TEAR_OFF_PHASES = Object.freeze([
    Object.freeze({ name: 'release', start: TEAR_OFF.release, end: TEAR_OFF.reach }),
    Object.freeze({ name: 'reach', start: TEAR_OFF.reach, end: TEAR_OFF.grab }),
    Object.freeze({ name: 'grab', start: TEAR_OFF.grab, end: TEAR_OFF.pull }),
    Object.freeze({ name: 'pull', start: TEAR_OFF.pull, end: TEAR_OFF.return }),
    Object.freeze({ name: 'return', start: TEAR_OFF.return, end: TEAR_OFF.tuck }),
    Object.freeze({ name: 'tuck', start: TEAR_OFF.tuck, end: TEAR_OFF.regrip }),
    Object.freeze({ name: 'regrip', start: TEAR_OFF.regrip, end: TEAR_OFF.total }),
]);

/** The hand that pulls the tab (most drivers pull with the left; it varies per driver). */
export const TEAR_OFF_HAND = 'left';

/** Films on a fresh visor. */
export const TEAR_OFF_STACK = 6;

/** Where the used film goes: tucked beside the seat (owner D11) or tossed out of the cockpit. */
export const TEAR_OFF_EXIT = 'tuck';

/**
 * Index into TEAR_OFF_PHASES at gesture time `t`, or -1 outside the gesture.
 * Allocation-free.
 *
 * @param {number} t
 * @returns {number}
 */
export function tearOffPhase(t) {
    if (!(t >= 0) || t >= TEAR_OFF.total) return -1;
    for (let i = TEAR_OFF_PHASES.length - 1; i > 0; i--) {
        if (t >= TEAR_OFF_PHASES[i].start) return i;
    }
    return 0;
}

/**
 * @typedef {object} TearOffGesture
 * @property {boolean} active
 * @property {number} t         Seconds since the gesture started
 * @property {boolean} aborting
 * @property {number} abortT    Seconds since the abort started
 * @property {'tuck'|'toss'} exit
 * @property {number} filmDirt  Dirt of the film in the hand, 0..1
 * @property {'left'|'right'} hand
 */

/**
 * The gesture state the visor owns and writes, and the cockpit reads by
 * reference (cockpit.setTearOff): one object for the Game's life.
 *
 * @returns {TearOffGesture}
 */
export function createGesture() {
    return { active: false, t: 0, aborting: false, abortT: 0, exit: TEAR_OFF_EXIT, filmDirt: 0, hand: TEAR_OFF_HAND };
}
