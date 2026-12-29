import * as THREE from 'three';

import { LAMP_STATE } from './ersModel.js';

/**
 * 2026 rear lights (car spec CL F3, plan X28): the rain light (RIS) and the
 * two endplate lamps report the MGU-K state; amber mirror lights mark a car
 * that is stopped or slow.
 *
 * Two parts:
 * - a PURE pattern machine and flash limiter (stepLamp, stepAmber), one
 *   LAMP_STRIDE slice of a caller's Float64Array per car, exported and
 *   tested; the endplates copy the RIS pattern, so one machine drives all
 *   of a car's rear lamps;
 * - the RENDERER (createLampRenderer): one additive InstancedMesh for every
 *   lamp in the race. The ultra wave's U-RIG replaces only this part.
 *
 * Photosensitivity (plan §0 L7): a pulse may start only while its lamp has
 * had fewer than 3 onsets in the last LIMIT_WINDOW and its fall leaves no 4th
 * fall in one either (no closed 1 s window ever holds more than 3 flashes,
 * a flash being a pair of opposing changes: the WCAG 2.3.1 general flash
 * rule; car wave 5 fix: falls counted too). An onset is
 * dated where the core crosses half its range upwards (a pulse's crossing
 * trails its start by up to half an edge plus a frame), and a crossing that
 * no pulse makes (the wet core back from wetLow to the steady 1 when a
 * pattern ends, the wet base coming on after a reset) is an onset too: it
 * waits, the lamp held where it was, until the limiter has room. The flashing
 * halo is capped at 0.6% of the viewport width; in the wet the halo stays
 * steady (≤ 1.8% of the width) and only the core swings with the ERS
 * pattern (1 ↔ wetLow, the real rain light also shows the harvest in the
 * wet), under the same limiter: a pattern starts from the lit base with its
 * first pulse already up and ends where a pulse rises, so the base never
 * shows a dip of its own; with reduced motion nothing flashes.
 * The FAST period is 0.36 s (2.8 Hz, "3 Hz" nominally) so three periods clear
 * the 1 s window with a 30 Hz frame of slack and the limiter never has to
 * break its rhythm.
 */

/** Pattern per lamp state: period (s) and pulses [start, end] (s) within it. Timings are estimates (none are published). */
export const LAMP_PATTERNS = Object.freeze({
    [LAMP_STATE.SINGLE]: Object.freeze({ period: 1.2, pulses: Object.freeze([Object.freeze([0, 0.15])]) }),
    // 2 × 120 ms, 180 ms dark between them.
    [LAMP_STATE.DOUBLE]: Object.freeze({ period: 1.2, pulses: Object.freeze([Object.freeze([0, 0.12]), Object.freeze([0.3, 0.42])]) }),
    [LAMP_STATE.FAST]: Object.freeze({ period: 0.36, pulses: Object.freeze([Object.freeze([0, 0.18])]) }),
});

/** Timing and levels (CL F3). */
export const LAMP_TIMING = Object.freeze({
    /** LED rise and fall (s). */
    edge: 0.025,
    /** A requested state must hold this long before it is shown (s). */
    dwell: 0.4,
    /** Flash limiter: at most `maxOnsets` pulse starts in any window this long (s). */
    limitWindow: 1.0,
    maxOnsets: 3,
    /** The wet base fades in and out (s). */
    wetIn: 0.5,
    wetOut: 0.3,
    /** In the wet a pattern swings the core between this and 1. */
    wetLow: 0.15,
    /**
     * The wet halo's steady level: a glow round the lamp in the spray, not a
     * wash over the car (0.6 painted the whole rear red at 15 m; final
     * review, Q16).
     */
    wetHalo: 0.4,
    /** Reduced motion: any ERS state is a steady core at this level (1 in the wet), faded in and out over `steadyFade` (s). */
    steadyCore: 0.8,
    steadyFade: 0.2,
    /** Amber mirror lights: fade (s) and the shortest time between two changes (s). */
    amberFade: 0.2,
    amberHold: 1.0,
});

/**
 * Halo sizes: world radius (m) and cap as a share of the viewport width. The
 * wet cap is the rain light's alone: raceLife gives the endplates the dry
 * halo in the wet too, so one glow sits on the car's centreline.
 *
 * The rain light's radius (`rainRadius`, dry and wet) stays under its mount
 * height (≈ 0.32–0.35 m above the road, carDescriptors.js): the billboard
 * sits at the lamp's depth with the depth test on, so any of it below the
 * road plane was cut off by the tarmac along a ruler-straight line at the
 * car's ground line. The 0.9 m wet halo also covered the whole rear of the
 * car ahead, wing and tyres included, at 10–30 m (final review, Q16).
 */
export const LAMP_HALO = Object.freeze({
    // Three small LED points with a short bloom, as on 2026 broadcast footage: at 0.45 m / 1.2% the glow
    // was 1.75 car widths across in chase (77 px on a 44 px car at 8.8 m, 1080p) and hid the rear tyres
    // and wing (step 6 QA V1); the endplates carry it in the wet too, so the phone's wet rear went red.
    dryRadius: 0.2,
    dryCap: 0.006,
    rainRadius: 0.3,
    wetCap: 0.018,
    amberRadius: 0.3,
    amberCap: 0.012,
});

// Slots of one car's lamp machine. Nothing fractional crosses a call in
// this part (an uninlined call boxes every fractional argument and result):
// the frame time comes in through the DT slot and the helpers read and write
// the slots themselves (the headMotion.js pattern).
const SHOWN = 0;
const CANDIDATE = 1;
const DWELL = 2;
const STABLE = 3;
const PHASE = 4;
const CLOCK = 5;
const ALLOW0 = 6;
const ALLOW1 = 7;
const ONSET0 = 8;
const ONSET1 = 9;
const ONSET2 = 10;
const WET = 11;
const STEADY = 12;
const CORE = 13;
const HALO = 14;
const HALO_RADIUS = 15;
const HALO_CAP = 16;
const ONSETS = 17;
const AMBER = 18;
const AMBER_WANT = 19;
const AMBER_HOLD = 20;
const LEVEL = 21;
const PREV_PHASE = 22;
const DT = 23;
const FALL0 = 24;
const FALL1 = 25;
const FALL2 = 26;

/** Floats per car. */
export const LAMP_STRIDE = 27;

/** The level of a pulse's first lit frame, at the least. */
const FIRST_LIGHT = 0.04;

/** A flash is counted where the core crosses half its range upwards. */
const HALF_RANGE = 0.5;

/**
 * A held rise is released this long after the limiter's window has passed,
 * never on its closed edge (float clocks, timestamps rounded by a meter).
 */
const RISE_MARGIN = 0.01;

/**
 * Falls are dated where the pattern ends a pulse, but one shows anywhere from
 * its ramp's start (an edge early) to a frame late: dated falls keep this
 * much more than the window apart, so shown ones do at 20 fps and up.
 * FAST's falls are 1.08 s apart: the margin stays under its 0.08 s of slack.
 */
const FALL_MARGIN = LAMP_TIMING.edge + 0.05;

/** The input slot: this frame's time (s), written before stepLamp / stepAmber. */
export const LAMP_IN = Object.freeze({ DT });

/** Read-only outputs (tests, raceLife). */
export const LAMP_OUT = Object.freeze({
    SHOWN,
    CORE,
    HALO,
    HALO_RADIUS,
    HALO_CAP,
    /** Pulse onsets so far (counter). */
    ONSETS,
    /** The last onset's clock time (where its core crossed half range, once it has). */
    LAST_ONSET: ONSET0,
    /** The pattern level before wet and reduced motion, 0..1. */
    LEVEL,
    AMBER,
    CLOCK,
});

/**
 * @param {Float64Array} buf
 * @param {number} base
 */
export function resetLamp(buf, base) {
    for (let i = 0; i < LAMP_STRIDE; i++) {
        buf[base + i] = 0;
    }
    buf[base + ONSET0] = -1e9;
    buf[base + ONSET1] = -1e9;
    buf[base + ONSET2] = -1e9;
    buf[base + FALL0] = -1e9;
    buf[base + FALL1] = -1e9;
    buf[base + FALL2] = -1e9;
    buf[base + HALO_RADIUS] = LAMP_HALO.rainRadius;
    buf[base + HALO_CAP] = LAMP_HALO.dryCap;
}

/**
 * One frame of one car's rear-lamp pattern, over the LAMP_IN.DT slot.
 * Writes CORE (0..1), HALO (0..1), HALO_RADIUS (m, the rain light's) and
 * HALO_CAP (× viewport width).
 *
 * @param {Float64Array} buf
 * @param {number} base
 * @param {number} requested  LAMP_STATE from the ERS model
 * @param {boolean} reducedMotion
 * @param {boolean} wet  Rain light on (intermediate or wet tyres)
 */
export function stepLamp(buf, base, requested, reducedMotion, wet) {
    const dt = buf[base + DT];
    const step = dt > 0 ? dt : 0;
    buf[base + CLOCK] += step;

    // Dwell: a state is stable once it has been requested for LAMP_TIMING.dwell.
    if (requested !== buf[base + CANDIDATE]) {
        buf[base + CANDIDATE] = requested;
        buf[base + DWELL] = 0;
    } else {
        buf[base + DWELL] += step;
    }
    if (buf[base + DWELL] >= LAMP_TIMING.dwell) {
        buf[base + STABLE] = buf[base + CANDIDATE];
    }
    const stable = buf[base + STABLE];

    let shown = buf[base + SHOWN];
    const previousLevel = buf[base + LEVEL];
    buf[base + LEVEL] = 0;
    if (reducedMotion) {
        // No pattern at all: the shown state follows the stable one and the
        // core is steady; no pulse ever starts.
        shown = stable;
        buf[base + PHASE] = 0;
    } else {
        if (shown === LAMP_STATE.NONE && stable !== LAMP_STATE.NONE) {
            shown = stable;
            // With the wet base on, the core is already lit: the first pulse
            // opens with its rise complete. Ramping it up from FIRST_LIGHT
            // would black the core out for a frame first (1 → 0.18 → 1), an
            // extra flash the onset limiter never sees.
            buf[base + PHASE] = buf[base + WET] > 0 ? LAMP_TIMING.edge : 0;
            startCycle(buf, base, shown);
        } else if (shown !== LAMP_STATE.NONE) {
            const period = LAMP_PATTERNS[shown].period;
            buf[base + PREV_PHASE] = buf[base + PHASE];
            buf[base + PHASE] += step;
            if (buf[base + PHASE] >= period) {
                buf[base + PHASE] %= period;
                if (stable !== shown) {
                    shown = stable;
                }
                if (shown !== LAMP_STATE.NONE) {
                    startCycle(buf, base, shown);
                }
            } else {
                crossPulses(buf, base, shown);
            }
            // A switch to none ends after the current pulse, not at the cycle's
            // end. In the wet (the base lit) see below.
            if (shown !== LAMP_STATE.NONE && stable === LAMP_STATE.NONE && buf[base + WET] === 0 && !insidePulse(buf, base, shown)) {
                shown = LAMP_STATE.NONE;
            }
        }
        if (shown !== LAMP_STATE.NONE) {
            patternLevel(buf, base, shown);
            // In the wet a switch to none ends where a pulse rises: that pulse
            // then never falls (the steady base takes over). Ending in the dark
            // or on a fall would bring the base back at once, a dip of a frame
            // or two (1 → wetLow → 1) the onset limiter never sees.
            if (stable === LAMP_STATE.NONE && buf[base + WET] > 0 && buf[base + LEVEL] > previousLevel) {
                shown = LAMP_STATE.NONE;
            }
        }
    }
    buf[base + SHOWN] = shown;
    const level = buf[base + LEVEL];

    // Reduced motion's steady core, faded.
    const steadyRate = step / LAMP_TIMING.steadyFade;
    const steadyTarget = reducedMotion && stable !== LAMP_STATE.NONE ? 1 : 0;
    let steady = buf[base + STEADY];
    steady = steady < steadyTarget ? (steady + steadyRate < steadyTarget ? steady + steadyRate : steadyTarget)
        : (steady - steadyRate > steadyTarget ? steady - steadyRate : steadyTarget);
    buf[base + STEADY] = steady;

    // Wet base: in over LAMP_TIMING.wetIn, out over wetOut.
    let wetLevel = buf[base + WET];
    if (wet) {
        wetLevel = wetLevel + step / LAMP_TIMING.wetIn < 1 ? wetLevel + step / LAMP_TIMING.wetIn : 1;
    } else {
        wetLevel = wetLevel - step / LAMP_TIMING.wetOut > 0 ? wetLevel - step / LAMP_TIMING.wetOut : 0;
    }
    buf[base + WET] = wetLevel;

    let dryCore;
    let wetCore;
    if (reducedMotion) {
        dryCore = LAMP_TIMING.steadyCore * steady;
        wetCore = 1;
    } else {
        dryCore = level;
        wetCore = shown !== LAMP_STATE.NONE ? LAMP_TIMING.wetLow + (1 - LAMP_TIMING.wetLow) * level : 1;
    }
    let core = dryCore * (1 - wetLevel) + wetCore * wetLevel;
    let halo = dryCore * (1 - wetLevel) + LAMP_TIMING.wetHalo * wetLevel;
    if (core >= HALF_RANGE && buf[base + CORE] < HALF_RANGE) {
        if (level > 0) {
            // The allowed pulse shows its flash now: the limiter dates its onset here.
            buf[base + ONSET0] = buf[base + CLOCK];
        } else if (buf[base + CLOCK] - buf[base + ONSET2] > LAMP_TIMING.limitWindow + RISE_MARGIN) {
            // Written out, not a helper: one more call level changed V8's
            // inlining in raceLife.frame and boxed a double (+0.05 B a frame).
            buf[base + ONSET2] = buf[base + ONSET1];
            buf[base + ONSET1] = buf[base + ONSET0];
            buf[base + ONSET0] = buf[base + CLOCK];
        } else {
            core = buf[base + CORE];
            halo = buf[base + HALO];
        }
    }
    buf[base + CORE] = core;
    buf[base + HALO] = halo;
    buf[base + HALO_RADIUS] = LAMP_HALO.rainRadius;
    buf[base + HALO_CAP] = LAMP_HALO.dryCap + (LAMP_HALO.wetCap - LAMP_HALO.dryCap) * wetLevel;
}

/** Each pattern's lit share of its period (the 25 ms edges counted as half lit), by LAMP_STATE. */
const LAMP_DUTY = new Float64Array(4);
for (const [state, pattern] of Object.entries(LAMP_PATTERNS)) {
    LAMP_DUTY[Number(state)] = pattern.pulses.reduce((sum, [start, end]) => sum + end - start - LAMP_TIMING.edge, 0) / pattern.period;
}

/**
 * The core's mean over its pattern (ultra U2: what the wet streaks, the
 * mist's in-scatter and the spray glow light with, so no flash reaches
 * them): the shown pattern's duty on the wet base, the steady core under
 * reduced motion. Written to out[slot] (a returned double would be boxed).
 *
 * @param {Float64Array} buf  A car's lamp machine (stepLamp has run this frame)
 * @param {number} base
 * @param {Float64Array} out
 * @param {number} slot
 */
export function meanCoreInto(buf, base, out, slot) {
    const shown = buf[base + SHOWN];
    const duty = LAMP_DUTY[shown & 3];
    const steady = buf[base + STEADY];
    const wet = buf[base + WET];
    const dry = steady > 0 ? LAMP_TIMING.steadyCore * steady : duty;
    const wetCore = steady > 0 || shown === LAMP_STATE.NONE ? 1 : LAMP_TIMING.wetLow + (1 - LAMP_TIMING.wetLow) * duty;
    out[slot] = dry * (1 - wet) + wetCore * wet;
}

/**
 * One frame of a car's amber mirror lights over the LAMP_IN.DT slot:
 * steady, faded, never changed twice within LAMP_TIMING.amberHold. Writes
 * AMBER (0..1).
 *
 * @param {Float64Array} buf
 * @param {number} base
 * @param {boolean} want  Stopped or slow on track, recovering, or in neutral on the grid
 */
export function stepAmber(buf, base, want) {
    const dt = buf[base + DT];
    const step = dt > 0 ? dt : 0;
    const target = want ? 1 : 0;
    buf[base + AMBER_HOLD] = buf[base + AMBER_HOLD] > step ? buf[base + AMBER_HOLD] - step : 0;
    if (target !== buf[base + AMBER_WANT] && buf[base + AMBER_HOLD] === 0) {
        buf[base + AMBER_WANT] = target;
        buf[base + AMBER_HOLD] = LAMP_TIMING.amberHold;
    }
    const rate = step / LAMP_TIMING.amberFade;
    const amber = buf[base + AMBER];
    const goal = buf[base + AMBER_WANT];
    buf[base + AMBER] = amber < goal ? (amber + rate < goal ? amber + rate : goal) : (amber - rate > goal ? amber - rate : goal);
}

/**
 * Opens a pattern cycle at the current PHASE: every pulse that has already
 * started gets its limiter decision now (crossPulses from before phase 0).
 */
function startCycle(buf, base, state) {
    buf[base + ALLOW0] = 0;
    buf[base + ALLOW1] = 0;
    buf[base + PREV_PHASE] = -1;
    crossPulses(buf, base, state);
}

/**
 * The hard limiter, for the pulses whose start the phase crossed this frame
 * (PREV_PHASE → PHASE): a pulse starts only if the third-latest onset is more
 * than LAMP_TIMING.limitWindow ago and its own fall comes more than that
 * (+ FALL_MARGIN) after the third-latest fall; otherwise it stays dark this
 * cycle. WCAG counts a flash as a pair of opposing changes: with at most three
 * rises and three falls in any window no 1 s holds a 4th flash. Onsets alone
 * let a switch to a pattern with shorter pulses (FAST → DOUBLE) put four falls
 * and three rises in 0.97 s. A fall is dated where the pattern ends the pulse
 * (its end minus the phase now, from the clock): FAST's are exactly three
 * periods (1.08 s) apart, so the rule never breaks its rhythm.
 *
 * Written out in the loop, not a helper: a decision is rare, so a helper of its
 * own stayed in the interpreter and boxed every double it touched.
 */
function crossPulses(buf, base, state) {
    const pulses = LAMP_PATTERNS[state].pulses;
    for (let k = 0; k < pulses.length; k++) {
        const start = pulses[k][0];
        if (buf[base + PREV_PHASE] < start && buf[base + PHASE] >= start) {
            const clock = buf[base + CLOCK];
            const fall = clock + pulses[k][1] - buf[base + PHASE];
            const allowed = clock - buf[base + ONSET2] > LAMP_TIMING.limitWindow
                && fall - buf[base + FALL2] > LAMP_TIMING.limitWindow + FALL_MARGIN;
            buf[base + (k === 0 ? ALLOW0 : ALLOW1)] = allowed ? 1 : 0;
            if (allowed) {
                buf[base + ONSET2] = buf[base + ONSET1];
                buf[base + ONSET1] = buf[base + ONSET0];
                buf[base + ONSET0] = clock;
                buf[base + FALL2] = buf[base + FALL1];
                buf[base + FALL1] = buf[base + FALL0];
                buf[base + FALL0] = fall;
                buf[base + ONSETS] += 1;
            }
        }
    }
}

function insidePulse(buf, base, state) {
    const pulses = LAMP_PATTERNS[state].pulses;
    const phase = buf[base + PHASE];
    for (let k = 0; k < pulses.length; k++) {
        if (phase >= pulses[k][0] && phase < pulses[k][1] && buf[base + (k === 0 ? ALLOW0 : ALLOW1)] === 1) {
            return true;
        }
    }
    return false;
}

/** The core level at PHASE → LEVEL: allowed pulses with LAMP_TIMING.edge rise and fall. */
function patternLevel(buf, base, state) {
    const pulses = LAMP_PATTERNS[state].pulses;
    const edge = LAMP_TIMING.edge;
    const phase = buf[base + PHASE];
    for (let k = 0; k < pulses.length; k++) {
        const start = pulses[k][0];
        const end = pulses[k][1];
        if (phase >= start && phase < end && buf[base + (k === 0 ? ALLOW0 : ALLOW1)] === 1) {
            const rise = (phase - start) / edge;
            const fall = (end - phase) / edge;
            const ramp = rise < fall ? rise : fall;
            // Lit from the frame the limiter counted it (a pulse starting on
            // phase 0 exactly would otherwise show a frame after its onset).
            buf[base + LEVEL] = ramp < 1 ? (ramp > FIRST_LIGHT ? ramp : FIRST_LIGHT) : 1;
            return;
        }
    }
}

// ─── Renderer ─────────────────────────────────────────────────────────────

/** Instances one InstancedMesh draws: 6 cars × 5 lamps. */
export const MAX_LAMPS = 30;

/** Floats per lamp in the instance buffer update() takes. */
export const LAMP_FLOATS = 16;

/**
 * Offsets inside one lamp's LAMP_FLOATS (world frame): position (3), lens
 * axis (3), then kind (0 rain, 1 endplate, 2 amber), core, halo, halo
 * radius (m), halo cap (× viewport width), core half-width and half-height (m).
 */
export const LAMP_FIELD = Object.freeze({
    POSITION: 0,
    AXIS: 3,
    KIND: 6,
    CORE: 7,
    HALO: 8,
    HALO_RADIUS: 9,
    HALO_CAP: 10,
    HALF_WIDTH: 11,
    HALF_HEIGHT: 12,
});

/** Slots of the optional globals array update() takes: the wet veil, 0..1, dims far lamps. */
export const LAMP_GLOBALS = Object.freeze({ VEIL: 0 });

/** Lamp kinds in the instance data and the shape texture's rows. */
export const LAMP_KIND = Object.freeze({ RAIN: 0, ENDPLATE: 1, AMBER: 2 });

/** The smallest core the renderer draws (px); smaller cores grow and dim to match. */
export const MIN_CORE_PX = 1.3;

/** Linear colours: the red core blooms on desktop (CL F3). */
export const LAMP_COLOURS = Object.freeze({ red: Object.freeze([4.0, 0.25, 0.12]), amber: Object.freeze([3.0, 1.4, 0.15]) });

/**
 * Straight to the canvas (phones, desktop with the composer off: three tone
 * maps and encodes every fragment of a material on its own) the lamps write
 * display (sRGB) values: `core` and `halo` colours, each times 1 − e^(−gain ·
 * level). Tone mapping and encoding each lamp fragment apart and then ADDING
 * the encoded values (the blend) piles up the green and blue a bright red
 * keeps, lifted by the sRGB curve, where halos overlap: three wet halos
 * summed to orange-yellow around the car ahead (INT R4, Q16 phone). With a
 * few percent of green in display space the sum stays red, and the red
 * channel saturates at 1 however many overlap. Gain 11: a full core is
 * white-hot red, the steady wet halo's centre (level 0.18) reads 0.86 as it
 * did through the tone mapper.
 */
export const LAMP_DISPLAY = Object.freeze({
    red: Object.freeze({ core: Object.freeze([1.0, 0.2, 0.14]), halo: Object.freeze([1.0, 0.05, 0.03]) }),
    amber: Object.freeze({ core: Object.freeze([1.0, 0.66, 0.16]), halo: Object.freeze([1.0, 0.5, 0.06]) }),
    gain: 11,
});

/** Halo brightness against the core's. */
const HALO_GAIN = 0.3;

/** The share of a lamp shape's half-size that is solid (the shape texture's soft edges start there). */
const CORE_SOLID = 0.6;

/** Shape texture: one TILE × TILE tile per kind, stacked. */
const TILE = 32;

/**
 * A float uniform with a class of its own. The `{ value }` literals share
 * one map whose `value` field is tagged (texture and colour uniforms use
 * it), so every fractional store into one boxes a fresh heap number; this
 * field stays a double stored in place (postfx.js FloatUniform, same reason).
 */
class FloatUniform {
    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

const LAMP_VERTEX = /* glsl */ `
    attribute vec3 aLampPos;
    attribute vec3 aLampAxis;
    // kind, core, halo, halo radius (m)
    attribute vec4 aLampA;
    // halo cap (× viewport width), core half-width (m), core half-height (m), unused
    attribute vec4 aLampB;

    // projectionMatrix[5] · bufferHeight / 2: pixels per metre at a view depth of 1 m.
    uniform float uPixelScale;
    uniform float uViewportWidth;
    uniform float uMinCorePx;
    uniform float uVeil;

    varying vec2 vQuad;
    varying vec2 vCoreUv;
    varying float vCore;
    varying float vHalo;
    varying float vHaloR;
    varying float vKind;

    void main() {
        float kind = aLampA.x;
        vec3 toCamera = cameraPosition - aLampPos;
        float dist = length(toCamera);
        float facingDot = dot(aLampAxis, toCamera / max(dist, 1e-4));
        // Rear lenses face back (C14.3: within 5° of the car's axis); the
        // amber lights are seen from the side and the front.
        float facing = kind > 1.5 ? smoothstep(0.1, 0.5, facingDot) : smoothstep(-0.15, 0.3, facingDot);
        float fade = facing * (1.0 - smoothstep(250.0, 400.0, dist)) * exp(-dist * uVeil / 150.0);

        vec4 mv = viewMatrix * vec4(aLampPos, 1.0);
        vCore = 0.0;
        vHalo = 0.0;
        vQuad = position.xy;
        vCoreUv = vec2(2.0);
        vHaloR = 1.0;
        vKind = kind;
        if (fade <= 0.0 || mv.z > -0.05) {
            // Behind the camera, facing away or too far: no fragments.
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
        }
        float pxPerM = uPixelScale / -mv.z;
        vec2 coreHalfPx = aLampB.yz * pxPerM;
        // A far core never drops under uMinCorePx of solid light (the shapes
        // are solid to CORE_SOLID of their half-size): each axis grows on its
        // own, so a thin endplate strip becomes a small dot, never a bar
        // longer than the lamp. It dims by the geometric mean of the two
        // growths: particles.js's linear rule (alpha × true size / drawn
        // size) for an isotropic lamp, which keeps a far lamp readable.
        vec2 grow = max(vec2(1.0), 0.5 * uMinCorePx / (${CORE_SOLID.toFixed(2)} * max(coreHalfPx, vec2(1e-6))));
        coreHalfPx *= grow;
        float haloPx = min(aLampA.w * pxPerM, aLampB.x * uViewportWidth);
        float quadPx = max(haloPx, max(coreHalfPx.x, coreHalfPx.y));

        // Upright billboard: the quad's up is world up seen in the view, so
        // an endplate strip stays a vertical strip whatever the camera rolls.
        vec2 up = (mat3(viewMatrix) * vec3(0.0, 1.0, 0.0)).xy;
        up = dot(up, up) > 1e-6 ? normalize(up) : vec2(0.0, 1.0);
        vec2 right = vec2(up.y, -up.x);
        vec2 corner = position.xy;
        mv.xy += (right * corner.x + up * corner.y) * (quadPx / pxPerM);
        gl_Position = projectionMatrix * mv;

        vCoreUv = corner * quadPx / coreHalfPx;
        vCore = aLampA.y * fade * inversesqrt(grow.x * grow.y);
        vHalo = aLampA.z * fade;
        vHaloR = haloPx / quadPx;
    }
`;

const glslVec3 = (values) => `vec3(${values.map((v) => v.toFixed(3)).join(', ')})`;

const LAMP_FRAGMENT = /* glsl */ `
    uniform sampler2D uShapes;
    uniform vec3 uRed;
    uniform vec3 uAmber;

    const vec3 RED_CORE_DISPLAY = ${glslVec3(LAMP_DISPLAY.red.core)};
    const vec3 RED_HALO_DISPLAY = ${glslVec3(LAMP_DISPLAY.red.halo)};
    const vec3 AMBER_CORE_DISPLAY = ${glslVec3(LAMP_DISPLAY.amber.core)};
    const vec3 AMBER_HALO_DISPLAY = ${glslVec3(LAMP_DISPLAY.amber.halo)};
    const float DISPLAY_GAIN = ${LAMP_DISPLAY.gain.toFixed(3)};

    varying vec2 vQuad;
    varying vec2 vCoreUv;
    varying float vCore;
    varying float vHalo;
    varying float vHaloR;
    varying float vKind;

    void main() {
        float core = 0.0;
        if (abs(vCoreUv.x) < 1.0 && abs(vCoreUv.y) < 1.0) {
            float row = floor(vKind + 0.5);
            core = texture2D(uShapes, vec2(vCoreUv.x * 0.5 + 0.5, (row + vCoreUv.y * 0.5 + 0.5) / 3.0)).r;
        }
        float r = length(vQuad) / max(vHaloR, 1e-4);
        float halo = r < 1.0 ? (1.0 - r * r) * (1.0 - r * r) : 0.0;
        bool amber = vKind > 1.5;
        vec3 hue = amber ? uAmber : uRed;
        float coreLevel = core * vCore;
        float haloLevel = halo * vHalo * ${HALO_GAIN.toFixed(3)};
        vec3 rgb = hue * (coreLevel + haloLevel);
        if (rgb.r + rgb.g + rgb.b < 1e-4) discard;
        #ifdef TONE_MAPPING
        // Straight to the canvas: display values that stay red when the
        // blend adds overlapping lamps (LAMP_DISPLAY).
        vec3 coreDisplay = amber ? AMBER_CORE_DISPLAY : RED_CORE_DISPLAY;
        vec3 haloDisplay = amber ? AMBER_HALO_DISPLAY : RED_HALO_DISPLAY;
        gl_FragColor = vec4(coreDisplay * (1.0 - exp(-DISPLAY_GAIN * coreLevel)) + haloDisplay * (1.0 - exp(-DISPLAY_GAIN * haloLevel)), 1.0);
        #else
        // Into the linear HDR target: tone mapped once, with the scene.
        gl_FragColor = vec4(rgb, 1.0);
        #include <colorspace_fragment>
        #endif
    }
`;

/**
 * The lamp shapes: rain (the RIS oval), endplate (a tall strip) and amber
 * (a rounded bar), each filling its tile inside a one-texel dark border.
 *
 * @returns {THREE.DataTexture}
 */
function buildShapeTexture() {
    const data = new Uint8Array(TILE * TILE * 3);
    for (let kind = 0; kind < 3; kind++) {
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                const u = ((x + 0.5) / TILE) * 2 - 1;
                const v = ((y + 0.5) / TILE) * 2 - 1;
                const border = x === 0 || y === 0 || x === TILE - 1 || y === TILE - 1;
                let value;
                if (kind === LAMP_KIND.RAIN) {
                    value = 1 - smoothstepJs(0.72, 0.92, Math.hypot(u, v));
                } else if (kind === LAMP_KIND.ENDPLATE) {
                    value = (1 - smoothstepJs(0.6, 0.9, Math.abs(u))) * (1 - smoothstepJs(0.8, 0.94, Math.abs(v)));
                } else {
                    value = (1 - smoothstepJs(0.7, 0.92, Math.abs(u))) * (1 - smoothstepJs(0.55, 0.9, Math.abs(v)));
                }
                data[(kind * TILE + y) * TILE + x] = border ? 0 : Math.round(255 * value);
            }
        }
    }
    const texture = new THREE.DataTexture(data, TILE, TILE * 3, THREE.RedFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return texture;
}

/**
 * The lamp renderer: one InstancedMesh (≤ MAX_LAMPS instances), additive,
 * renderOrder 2 (before the particles at 3 and the cockpit at 98+), depth
 * test on, depth write off, no fog (its own distance and veil attenuation),
 * never frustum-culled. It is added to the scene at once, hidden, so the
 * warm-up's renderer.compile covers its program. Owns its GPU resources:
 * dispose() removes the mesh and frees them.
 *
 * @param {{scene: THREE.Object3D, lowPower?: boolean}} options
 * @returns {{mesh: THREE.InstancedMesh, update: (instances: Float32Array, count: number, globals?: Float64Array|null) => void, dispose: () => void}}
 */
export function createLampRenderer({ scene, lowPower = false }) {
    const geometry = new THREE.PlaneGeometry(2, 2);
    const array = new Float32Array(MAX_LAMPS * LAMP_FLOATS);
    const buffer = new THREE.InstancedInterleavedBuffer(array, LAMP_FLOATS, 1);
    buffer.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aLampPos', new THREE.InterleavedBufferAttribute(buffer, 3, LAMP_FIELD.POSITION));
    geometry.setAttribute('aLampAxis', new THREE.InterleavedBufferAttribute(buffer, 3, LAMP_FIELD.AXIS));
    geometry.setAttribute('aLampA', new THREE.InterleavedBufferAttribute(buffer, 4, LAMP_FIELD.KIND));
    geometry.setAttribute('aLampB', new THREE.InterleavedBufferAttribute(buffer, 4, LAMP_FIELD.HALO_CAP));

    const shapes = buildShapeTexture();
    const material = new THREE.ShaderMaterial({
        name: 'rear-lamps',
        vertexShader: LAMP_VERTEX,
        fragmentShader: LAMP_FRAGMENT,
        uniforms: {
            uShapes: { value: shapes },
            uRed: { value: new THREE.Color(...LAMP_COLOURS.red) },
            uAmber: { value: new THREE.Color(...LAMP_COLOURS.amber) },
            uPixelScale: new FloatUniform(500),
            uViewportWidth: new FloatUniform(1920),
            uMinCorePx: new FloatUniform(MIN_CORE_PX),
            uVeil: new FloatUniform(0),
        },
        transparent: true,
        depthTest: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
    });

    const mesh = new THREE.InstancedMesh(geometry, material, MAX_LAMPS);
    mesh.name = 'rear-lamps';
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.lowPower = lowPower;

    const size = new THREE.Vector2();
    const uniforms = material.uniforms;
    mesh.onBeforeRender = (renderer, _scene, camera) => {
        const target = renderer.getRenderTarget();
        let width;
        let height;
        if (target !== null) {
            width = target.width;
            height = target.height;
        } else {
            renderer.getDrawingBufferSize(size);
            width = size.x;
            height = size.y;
        }
        uniforms.uPixelScale.value = camera.projectionMatrix.elements[5] * height * 0.5;
        uniforms.uViewportWidth.value = width;
    };
    scene.add(mesh);

    return {
        mesh,
        /**
         * @param {Float32Array} instances  count × LAMP_FLOATS, laid out as LAMP_FIELD
         * @param {number} count
         * @param {Float64Array|null} [globals]  LAMP_GLOBALS slots (a typed array, so no fractional
         *   argument is boxed on the way in)
         */
        update(instances, count, globals = null) {
            const n = count < MAX_LAMPS ? (count > 0 ? count : 0) : MAX_LAMPS;
            if (n > 0) {
                const floats = n * LAMP_FLOATS;
                for (let i = 0; i < floats; i++) {
                    array[i] = instances[i];
                }
                buffer.needsUpdate = true;
            }
            mesh.count = n;
            mesh.visible = n > 0;
            const veil = globals !== null ? globals[LAMP_GLOBALS.VEIL] : 0;
            uniforms.uVeil.value = veil > 0 ? (veil < 1 ? veil : 1) : 0;
        },
        dispose() {
            mesh.removeFromParent();
            mesh.dispose();
            geometry.dispose();
            material.dispose();
            shapes.dispose();
        },
    };
}

function smoothstepJs(edge0, edge1, x) {
    const t = x <= edge0 ? 0 : x >= edge1 ? 1 : (x - edge0) / (edge1 - edge0);
    return t * t * (3 - 2 * t);
}
