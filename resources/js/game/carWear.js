import { POSE, SURFACE } from './surfaceRule.js';

/**
 * The player's car wear (living cockpit WEAR, car spec CL F5/F6): rubber
 * specks ("marbles") and dust on the nose, and per front tyre the pickup,
 * graining, dirt and flat spot, plus the tyre vibration they cause.
 *
 * Pure, no three.js. One Float64Array per car holds the inputs the caller
 * fills (WEAR.DT … WEAR.RADIUS), the accumulators and the outputs, so a step
 * allocates nothing and never boxes a double. It reads the wheel probe
 * (surfaceRule.js) and the track's racing line; it never writes the sim,
 * its state, the race or the track.
 *
 * Wheel order is surfaceRule WHEEL_ORDER: 0 fl, 1 fr (the fronts, slots
 * [0] and [1] of PICKUP/GRAIN/FLAT), 2 rl, 3 rr (DIRT holds all four).
 * The driver's left is +X, so `sig.inside` +1 means the front-left wheel is
 * on the inside of the turn and the front-right is the outer one.
 *
 * Every rate is CL F5/F6's (estimates, to tune on screen) except
 * flatSpot.grow, and the ρF graining term also reaches the inner front in a
 * straight line (CL F6 does not say which wheel): see their notes.
 */

export const WEAR = Object.freeze({
    // Inputs (the caller writes them before stepCarWear).
    DT: 0,
    /** |vForward|, m/s */
    SPEED: 1,
    /** Lateral acceleration, m/s² (state.out.ay) */
    GLAT: 2,
    /** race.playerDraft 0..1 */
    DRAFT: 3,
    /** WEAR_RATES.raceFactor: 0.4 on a race's first lap, 1 after, 0.7 solo */
    RACE_FACTOR: 4,
    /** 1 wet, 0 dry */
    WET: 5,
    /** 1 on a sand-terrain circuit: grass there is sand (particles.js terrainKind) */
    SAND: 6,
    /** particles emitter sig.understeer 0..1 */
    UNDERSTEER: 7,
    /** sig.inside: +1 the front-left wheel is inside, −1 the front-right */
    INSIDE: 8,
    /** state.out.rhoF */
    RHO_F: 9,
    /** state.out.lockF */
    LOCK_F: 10,
    /** rig.wheels[front, side ±1].lockBlend (car.js) */
    LOCK_BLEND_L: 11,
    LOCK_BLEND_R: 12,
    /** Front tyre radius (descriptor), m: the vibration's noise cell is one turn */
    RADIUS: 13,

    // State and outputs.
    /** Marbles exposure E */
    E: 14,
    /** 1 − e^−E */
    MARBLES: 15,
    NOSE_DUST: 16,
    /** max over the fronts of zone × clamp(offLine / 2), this step */
    OFFLINE_ZONE: 17,
    /** [fl, fr] */
    PICKUP: 18,
    GRAIN: 20,
    FLAT_SPOT: 22,
    /** [fl, fr, rl, rr] */
    DIRT: 24,
    /** The vibration's noise phase, in wheel turns */
    JITTER_PHASE: 28,
    /** Column rotation, rad (rig._dyn.tyreJitter before the motion scale) */
    JITTER: 29,
});

export const WEAR_SIZE = 30;

/** CL F5/F6 rates; per second unless noted. */
export const WEAR_RATES = Object.freeze({
    /** E += dt·(base·v/baseSpeed + draft·d^draftExp·v/draftSpeed + zone·offLineZone) */
    marbles: Object.freeze({ base: 0.0025, baseSpeed: 80, draft: 0.03, draftSpeed: 70, draftExp: 1.5, zone: 0.01 }),
    /** Grows per front wheel on gravel or sand / grass × smoothstep(speedFrom, speedTo, v); shrinks cleanPerSpeed·v/cleanSpeed + cleanWet·wet. */
    noseDust: Object.freeze({ gravel: 0.35, grass: 0.15, speedFrom: 5, speedTo: 25, cleanPerSpeed: 0.02, cleanSpeed: 60, cleanWet: 0.25 }),
    /**
     * Off the line (|wheel lateral − raceOffset| − offLine > 0) in a marble
     * zone (|raceCurv| > zoneCurv, outside the line): grow·clamp(offLine / span)·smoothstep(speedFrom, speedTo, v)·raceFactor.
     * On the line: −clean·(|gLat| / cleanG)².
     */
    pickup: Object.freeze({ grow: 0.1, offLine: 1.6, span: 2, speedFrom: 8, speedTo: 25, clean: 0.06, cleanG: 30, zoneCurv: 1 / 300 }),
    raceFactor: Object.freeze({ firstLap: 0.4, race: 1, solo: 0.7 }),
    /**
     * understeer·sig.understeer on the outer front; rho·clamp((ρF − rhoFrom) / rhoSpan)
     * on the outer front and, × (1 − smoothstep(splitFrom, splitTo, |gLat|)),
     * on the inner one: ρF is the axle's grip use, so braking at the limit in
     * a straight line grains both fronts, and cornering hands it to the loaded
     * outer one (sig.inside only follows turns above 2 m/s², so on a straight
     * it still names the last corner's outer wheel). Both fronts decay.
     */
    grain: Object.freeze({ understeer: 0.02, rho: 0.01, rhoFrom: 0.95, rhoSpan: 0.05, splitFrom: 2, splitTo: 6, decay: 0.002 }),
    /** +grow off the asphalt; −clean·min(1, v / cleanSpeed) on it (about clean in 3 s). */
    dirt: Object.freeze({ grow: 2.5, clean: 0.3, cleanSpeed: 30 }),
    /**
     * While lockF > lockMin: +grow·lockBlend·smoothstep(speedFrom, speedTo, v); never decays in a session.
     * CL F6 says 0.8/s and, as its check, "a 0.5 s lock-up at 60 m/s gives ≈ 0.4": with car.js's
     * lockBlend ramp (LOCK_RATE 25/s) 0.8 gives 0.31, so the rate is set to the check (1.0 → 0.39).
     */
    flatSpot: Object.freeze({ grow: 1.0, lockMin: 0.5, speedFrom: 30, speedTo: 70 }),
    /** Column vibration amplitude (degrees): pickupDeg·pickup + flatSpotDeg·flatSpot, × smoothstep(speedFrom, speedTo, v). */
    jitter: Object.freeze({ pickupDeg: 0.15, flatSpotDeg: 0.3, speedFrom: 20, speedTo: 60 }),
});

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;
/** The noise phase wraps here (wheel turns); a seam once every few hours of driving. */
const PHASE_WRAP = 1048576;

/**
 * @returns {Float64Array} WEAR_SIZE slots, all 0 (RACE_FACTOR solo, RADIUS 0.33)
 */
export function createCarWear() {
    const wear = new Float64Array(WEAR_SIZE);
    resetCarWear(wear);
    return wear;
}

/**
 * A new session or race: every accumulator and output to 0. The inputs keep
 * their last values except the defaults below.
 *
 * @param {Float64Array} wear
 */
export function resetCarWear(wear) {
    for (let i = WEAR.E; i < WEAR_SIZE; i++) {
        wear[i] = 0;
    }
    if (!(wear[WEAR.RACE_FACTOR] > 0)) {
        wear[WEAR.RACE_FACTOR] = WEAR_RATES.raceFactor.solo;
    }
    if (!(wear[WEAR.RADIUS] > 0)) {
        wear[WEAR.RADIUS] = 0.33;
    }
}

/**
 * One step of every accumulator from the inputs and this frame's wheel probe.
 *
 * @param {Float64Array} wear
 * @param {import('./surfaceRule.js').WheelProbe} probe  Probed this frame (probeWheels)
 * @param {{raceOffset: Float32Array, raceCurv: Float32Array}} track
 */
export function stepCarWear(wear, probe, track) {
    const dt = wear[WEAR.DT];
    if (!(dt > 0)) {
        return;
    }
    const speed = wear[WEAR.SPEED];
    const sand = wear[WEAR.SAND] > 0;
    const surface = probe.surface;

    // ── Pickup (fronts) and the marbles' off-line zone term ─────────────
    const P = WEAR_RATES.pickup;
    const pickupSpeed = smoothstep(P.speedFrom, P.speedTo, speed);
    const gLat = wear[WEAR.GLAT];
    const cleanG = gLat / P.cleanG;
    const onLineClean = P.clean * cleanG * cleanG;
    let offLineZone = 0;
    for (let w = 0; w < 2; w++) {
        const index = probe.index[w];
        const fromLine = probe.lateral[w] - track.raceOffset[index];
        const offLine = (fromLine < 0 ? -fromLine : fromLine) - P.offLine;
        const curv = track.raceCurv[index];
        const zone = (curv > P.zoneCurv || curv < -P.zoneCurv) && fromLine * curv < 0;
        const slot = WEAR.PICKUP + w;
        if (offLine > 0) {
            if (zone) {
                const amount = clamp01(offLine / P.span);
                wear[slot] = clamp01(wear[slot] + dt * P.grow * amount * pickupSpeed * wear[WEAR.RACE_FACTOR]);
                if (amount > offLineZone) {
                    offLineZone = amount;
                }
            }
        } else {
            wear[slot] = clamp01(wear[slot] - dt * onLineClean);
        }
    }
    wear[WEAR.OFFLINE_ZONE] = offLineZone;

    // ── Marbles (CL F5): exposure and 1 − e^−E ──────────────────────────
    const M = WEAR_RATES.marbles;
    const draft = wear[WEAR.DRAFT] > 0 ? wear[WEAR.DRAFT] : 0;
    wear[WEAR.E] += dt * (M.base * speed / M.baseSpeed + M.draft * Math.pow(draft, M.draftExp) * speed / M.draftSpeed + M.zone * offLineZone);
    wear[WEAR.MARBLES] = 1 - Math.exp(-wear[WEAR.E]);

    // ── Nose dust: the fronts on gravel, sand or grass ──────────────────
    const N = WEAR_RATES.noseDust;
    let dustRate = 0;
    for (let w = 0; w < 2; w++) {
        const code = surface[w];
        if (code === SURFACE.GRAVEL || (code === SURFACE.GRASS && sand)) {
            dustRate += N.gravel;
        } else if (code === SURFACE.GRASS) {
            dustRate += N.grass;
        }
    }
    const dustClean = N.cleanPerSpeed * speed / N.cleanSpeed + N.cleanWet * (wear[WEAR.WET] > 0 ? 1 : 0);
    wear[WEAR.NOSE_DUST] = clamp01(wear[WEAR.NOSE_DUST] + dt * (dustRate * smoothstep(N.speedFrom, N.speedTo, speed) - dustClean));

    // ── Grain: understeer on the outer front, ρF on both in a straight ──
    const G = WEAR_RATES.grain;
    const outer = wear[WEAR.INSIDE] > 0 ? 1 : 0;
    const rho = G.rho * clamp01((wear[WEAR.RHO_F] - G.rhoFrom) / G.rhoSpan);
    const absLat = gLat < 0 ? -gLat : gLat;
    const innerRho = rho * (1 - smoothstep(G.splitFrom, G.splitTo, absLat));
    const outerGrow = G.understeer * wear[WEAR.UNDERSTEER] + rho;
    for (let w = 0; w < 2; w++) {
        const slot = WEAR.GRAIN + w;
        wear[slot] = clamp01(wear[slot] + dt * ((w === outer ? outerGrow : innerRho) - G.decay));
    }

    // ── Tyre dirt, all four ─────────────────────────────────────────────
    stepTyreDirt(wear, WEAR.DIRT, probe);

    // ── Flat spot (fronts), from lock-ups ───────────────────────────────
    const F = WEAR_RATES.flatSpot;
    if (wear[WEAR.LOCK_F] > F.lockMin) {
        const rate = dt * F.grow * smoothstep(F.speedFrom, F.speedTo, speed);
        wear[WEAR.FLAT_SPOT] = clamp01(wear[WEAR.FLAT_SPOT] + rate * wear[WEAR.LOCK_BLEND_L]);
        wear[WEAR.FLAT_SPOT + 1] = clamp01(wear[WEAR.FLAT_SPOT + 1] + rate * wear[WEAR.LOCK_BLEND_R]);
    }

    // ── The column vibration: noise over wheel turns ────────────────────
    const J = WEAR_RATES.jitter;
    const radius = wear[WEAR.RADIUS] > 0.05 ? wear[WEAR.RADIUS] : 0.33;
    let phase = wear[WEAR.JITTER_PHASE] + dt * speed / (TWO_PI * radius);
    if (phase >= PHASE_WRAP) {
        phase -= PHASE_WRAP;
    }
    wear[WEAR.JITTER_PHASE] = phase;
    const pickup = wear[WEAR.PICKUP] > wear[WEAR.PICKUP + 1] ? wear[WEAR.PICKUP] : wear[WEAR.PICKUP + 1];
    const flat = wear[WEAR.FLAT_SPOT] > wear[WEAR.FLAT_SPOT + 1] ? wear[WEAR.FLAT_SPOT] : wear[WEAR.FLAT_SPOT + 1];
    const amplitude = (J.pickupDeg * pickup + J.flatSpotDeg * flat) * DEG * smoothstep(J.speedFrom, J.speedTo, speed);
    wear[WEAR.JITTER] = amplitude * valueNoise(phase);
}

/**
 * Tyre dirt for four wheels at `dirt[offset …]` (CL F6): up off the
 * asphalt, cleaned by rolling on it. The rivals' dust trail uses it alone.
 * Reads dt and speed from the probe's pose.
 *
 * @param {Float64Array} dirt
 * @param {number} offset
 * @param {import('./surfaceRule.js').WheelProbe} probe
 */
export function stepTyreDirt(dirt, offset, probe) {
    const D = WEAR_RATES.dirt;
    const dt = probe.pose[POSE.DT];
    const speedSigned = probe.pose[POSE.SPEED];
    const speed = speedSigned < 0 ? -speedSigned : speedSigned;
    const clean = dt * D.clean * (speed < D.cleanSpeed ? speed / D.cleanSpeed : 1);
    for (let w = 0; w < 4; w++) {
        const code = probe.surface[w];
        const slot = offset + w;
        dirt[slot] = clamp01(dirt[slot] + (code === SURFACE.GRAVEL || code === SURFACE.GRASS ? dt * D.grow : -clean));
    }
}

/**
 * Smooth value noise in [−1, 1] with a lattice cell of 1.
 *
 * @param {number} x
 * @returns {number}
 */
export function valueNoise(x) {
    const cell = Math.floor(x);
    const f = x - cell;
    const s = f * f * (3 - 2 * f);
    const a = hash01(cell);
    const b = hash01(cell + 1);
    return (a + (b - a) * s) * 2 - 1;
}

/**
 * @param {number} n  An integer
 * @returns {number} 0..1
 */
function hash01(n) {
    let h = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0, e1, x) {
    let t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
}
