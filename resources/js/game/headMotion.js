/**
 * The driver's head inside the car — the motion model of the onboard
 * (Driver's Eye) camera. Pure: no three.js, no DOM, never writes sim state.
 *
 * The cockpit is chassis-locked (camera.js), so everything here reads as the
 * head moving INSIDE a rigid car:
 *  - G spring: the head leans outward in corners, nods forward under braking,
 *    squats back on throttle and dips in compressions (Eau Rouge).
 *  - Surface vibration: resonant springs driven by road profiles that are
 *    fixed in space (same bumps every lap) and box-filtered over the distance
 *    travelled, so nothing aliases on a 30 Hz phone. Asphalt chatter scales per
 *    circuit, kerbs hammer, gravel bounces, grass wallows.
 *  - Wind buffet above ~250 km/h, stronger in a tow.
 *  - Event springs (living cockpit): a small forward kick on a gear shift
 *    (impulseShift) and the tug of the left hand pulling a visor tear-off
 *    (impulseTug). Both rest at exactly 0 between events.
 *  - A style profile (setProfile, onboardStyle.js): seven gains applied when
 *    the channels are composed. The neutral profile is today's model, bit
 *    for bit.
 *  - A jolt level 0..1 (output.jolt) for the broadcast camera's rolling
 *    shutter: a burst on a fast kerb strike, a floor on kerbs and gravel.
 *
 * Every spring runs on a FIXED 1/240 s substep clock and every forcing is
 * sampled on that clock, so a 30 Hz and a 60 Hz frame rate show the same
 * motion. Output is in the head-local frame of the camera at rest: +x the
 * driver's right, +y up, +z backwards (the camera looks down −z).
 */

import { hashString } from './random.js';

/** Fixed spring substep (s). */
const SUBSTEP = 1 / 240;

/** Frame time a single update may integrate (s): a tab-switch hitch is not replayed in full. */
const MAX_FRAME = 0.1;

/** A per-frame jump in lap distance above this is a teleport, not motion (m). */
const MAX_TRAVEL = 30;

/** Reference top speed for the speed-shaped gains (m/s, CAR.maxSpeed). */
const V_REF = 92;

/**
 * Slots of the per-instance scalar state (see createHeadMotion). They live in
 * a Float64Array rather than closure variables: V8 boxes every double written
 * to a closure slot into a fresh heap number, which at four substeps a frame
 * was ~0.4 KB of garbage per onboard frame.
 */
const NOW = 0;
const CLOCK = 1;
const PREV_SPEED = 2;
const PREV_LAT = 3;
const PREV_LONG = 4;
const PREV_LOAD = 5;
const PREV_DISTANCE = 6;
const SUB_DISTANCE = 7;
const BUZZ_LIMIT = 8;
const JOLT = 9;
/** verticalLoad's speed in and load out (see NOISE: no double passed through a call). */
const LOAD_SPEED = 10;
const LOAD = 11;
const STATE_SIZE = 12;

/**
 * Slots of the style profile (setProfile). Gains are written only by
 * setProfile, so per-frame reads allocate nothing.
 */
const G_MOVE = 0;
const G_TILT = 1;
const BUZZ_MOVE = 2;
const BUZZ_TILT = 3;
const WIND_MOVE = 4;
const WIND_TILT = 5;
const WALLOW = 6;
const PROFILE_SIZE = 7;

/** setProfile's field names, in slot order (onboardStyle.js NEUTRAL_HEAD_PROFILE). */
export const HEAD_PROFILE_KEYS = Object.freeze(['gMove', 'gTilt', 'buzzMove', 'buzzTilt', 'windMove', 'windTilt', 'wallow']);

/**
 * Arguments and results of the noise helpers, passed through one shared
 * typed array instead of as doubles: a double handed to (or returned from) a
 * call TurboFan does not inline is boxed into a fresh heap number, and
 * update() has more helper calls than its inlining budget covers (the road
 * noise alone is ten call sites a substep). Each helper reads its inputs and
 * writes its result here before it returns; nothing keeps a value across
 * calls, so the models may share it.
 */
const NOISE = new Float64Array(6);
/** noiseAverage's stretch [NOISE_FROM, NOISE_TO] and result. */
const NOISE_FROM = 0;
const NOISE_TO = 1;
const NOISE_AVERAGE = 2;
/** noiseAt's point and result. */
const NOISE_POINT = 3;
const NOISE_SAMPLE = 4;
/** roadProfile / roughProfile result. */
const NOISE_PROFILE = 5;

/** Velocity waiting for the next substep (m/s of the shift spring; unit spring for the tug). */
const SHIFT_PENDING = 0;
const TUG_PENDING = 1;
const PENDING_SIZE = 2;

/**
 * An event spring below both of these is put exactly at rest: it stops
 * integrating (no denormal tail) and the composition skips it.
 */
const REST_POSITION = 1e-9;
const REST_VELOCITY = 1e-7;
/** The same for the unit tug spring (×2 mm at the output: 2 nm). */
const UNIT_REST_POSITION = 1e-6;
const UNIT_REST_VELOCITY = 1e-4;

/**
 * Tuning. Gains are calibrated so the natural peaks at V_REF sit inside the
 * budgets below; the budgets are also hard clamps (a safety net that is
 * almost never reached). Every amplitude is at movement scale 1.
 */
export const HEAD_MOTION_TUNING = Object.freeze({
    // G spring (head on the neck): ω 9 rad/s, ζ 0.55 — one soft overshoot on a chicane flick.
    gOmega: 9,
    gZeta: 0.55,
    /** Lateral lean per m/s² of lateral G, saturating softly at leanMax. */
    leanPerG: 0.0006,
    leanMax: 0.022,
    /** Braking nod forward / throttle squat back (m per m/s²) and their limits. */
    nodPerG: 0.0005,
    nodMax: 0.02,
    squatMax: 0.006,
    /**
     * Head tilt that accompanies the lean / nod / squat (rad at full travel).
     * squatPitch was 0.0075: with the chassis' own launch squat (living car
     * F2) the two read as doubled, so the head keeps the smaller share.
     */
    leanRoll: 0.03,
    nodPitch: 0.025,
    squatPitch: 0.005,
    /** Vertical load v²·κ: dead zone, clamp (m/s²) and head drop per m/s². */
    loadDeadZone: 3,
    loadMax: 25,
    loadDrop: 0.0008,
    loadPitch: 0.2,

    // Vibration springs: the car/helmet resonance the road excites.
    buzzOmega: 2 * Math.PI * 7,
    buzzZeta: 0.3,
    /** Road forcing at V_REF on a roughness-1 circuit (m), shaped by (v/V_REF)^1.5. */
    roadGain: 0.00065,
    roadLateral: 0.55,
    kerbGain: 0.006,
    kerbLateral: 0.7,
    /** Velocity kick into the buzz spring on the rising edge of onKerb (m/s). */
    kerbImpulse: 0.3,
    gravelGain: 0.0146,
    gravelLateral: 0.8,
    /**
     * Soft ceiling of the buzz springs per surface (m of spring travel): the
     * budgets asphalt 0.15° (≈1.7 mm), kerbs 12 mm, gravel 25 mm of head
     * travel. It opens at once on a rougher surface (the kerb strike is not
     * clipped) and closes over ~0.1 s, so leaving the gravel does not pop.
     */
    buzzLimitAsphalt: 0.0026 / 1.2,
    buzzLimitKerb: 0.012 / 0.8,
    buzzLimitGravel: 0.025 / 0.8,
    buzzLimitRate: 10,
    /** Asphalt run-off is dirtier than the racing surface; grass keeps a soft buzz. */
    apronRoughness: 1.4,
    grassBuzz: 0.6,
    /** Buzz spring displacement → head motion. */
    buzzLift: 0.8,
    buzzPitch: 1.2,
    buzzSway: 0.5,
    buzzRoll: 1.0,
    buzzYaw: 0.25,

    // Grass wallow: a slow roll spring.
    wallowOmega: 2 * Math.PI * 2.2,
    wallowZeta: 0.3,
    wallowGain: 0.006,
    wallowRoll: 1.0,
    wallowLift: 0.6,
    wallowPitch: 0.4,

    // Wind buffet ∝ (v/V_REF)² × (draftBase + (1 − draftBase)·draft).
    draftBase: 0.3,
    windSway: 0.0016,
    windYaw: 0.0012,
    windRoll: 0.002,

    /**
     * Steering-wheel buzz (rad per m of buzz spring displacement).
     * wheelJitterMax also caps the whole column jitter camera.js sums on top
     * (chassis column buzz, tyre flat spots).
     */
    wheelJitterVertical: 2.0,
    wheelJitterLateral: 1.4,
    wheelJitterMax: 0.035,

    // Gear-shift kick (living wheel spec C): a stiff forward spring on the
    // 240 Hz clock (ω 2π·9, ζ 0.42) fed one velocity kick per shift. A
    // full-load shift out of first peaks at shiftKickPeak ~21 ms later,
    // overshoots slightly back and is gone by 200 ms.
    shiftKickOmega: 2 * Math.PI * 9,
    shiftKickZeta: 0.42,
    /**
     * Forward travel at the peak for a full-load shift out of first (m). The
     * kick velocity follows from it on the 240 Hz integrator (~0.16 m/s; the
     * spec's closed-form 0.134 m/s peaks ~17% lower there).
     */
    shiftKickPeak: 0.0014,
    /** View pitch per m of forward travel (rad/m, + = the nod follows the head down). */
    shiftKickPitch: 1.0,
    /** Scale by the gear being left, 1..7 (above 7 the last value). */
    shiftKickGear: Object.freeze([1, 0.8, 0.62, 0.48, 0.38, 0.30, 0.25]),
    /** Scale of a downshift (engine-braking spike). */
    shiftKickDown: 0.3,
    /** Clamps of the kick's own contribution: travel (m) and pitch (rad, 0.3°). */
    shiftKickMax: 0.002,
    shiftKickMaxPitch: (0.3 * Math.PI) / 180,

    // Tear-off tug (visor spec F4): the left hand leaving the wheel pulls
    // the helmet 2 mm left, left ear down and the face to the right. A unit
    // spring (ω 12, ζ 0.6) peaks ~0.1 s after the pull; these are its peak.
    tugOmega: 12,
    tugZeta: 0.6,
    tugX: -0.002,
    tugRoll: (0.4 * Math.PI) / 180,
    tugYaw: (-0.3 * Math.PI) / 180,

    // Jolt (camera-modes T4): a kerb strike at speed hits the camera hard
    // enough for its rolling shutter to wobble. smoothstep(joltFrom, joltTo)
    // of the speed on the strike, decaying with τ joltDecay; kerbs and
    // gravel hold a floor under it.
    joltFrom: 25,
    joltTo: 55,
    joltDecay: 0.15,
    joltKerbFloor: 0.3,
    joltGravelFloor: 0.45,
    joltGravelSpeed: 30,

    // Budgets (hard clamps). Surface budgets hold by calibration:
    // asphalt ≤ 4 mm / 0.15°, kerbs ≤ 12 mm, gravel ≤ 25 mm.
    maxOffset: 0.03,
    maxPitch: 0.05,
    maxRoll: 0.05,
    maxYaw: 0.02,
});

/**
 * Relative road roughness per circuit (asphalt chatter). Street circuits and
 * the famously bumpy permanent tracks shake more than the smooth modern ones.
 * Authorial values, like the rest of circuits.js.
 */
const ROAD_ROUGHNESS = Object.freeze({
    monaco: 1.6,
    marina_bay: 1.45,
    baku: 1.35,
    villeneuve: 1.3,
    americas: 1.3,
    jeddah: 1.25,
    vegas: 1.25,
    interlagos: 1.2,
    albert_park: 1.2,
    miami: 1.15,
    imola: 1.1,
    rodriguez: 1.1,
    silverstone: 1.0,
    spa: 1.0,
    zandvoort: 1.0,
    red_bull_ring: 1.0,
    hungaroring: 1.0,
    suzuka: 0.9,
    catalunya: 0.9,
    shanghai: 0.9,
    monza: 0.8,
    bahrain: 0.8,
    losail: 0.8,
    yas_marina: 0.8,
});

/** The roughest circuit: gains are calibrated so it stays inside the asphalt budget. */
export const MAX_ROAD_ROUGHNESS = 1.6;

/**
 * Road roughness for a circuit: the table above, else street walls → 1.4, else 1.
 *
 * @param {string|null|undefined} slug
 * @param {{streetWalls?: boolean}|null} [circuit]
 * @returns {number}
 */
export function roadRoughnessFor(slug, circuit = null) {
    const known = slug ? ROAD_ROUGHNESS[slug] : undefined;
    if (known !== undefined) {
        return known;
    }
    return circuit?.streetWalls === true ? 1.4 : 1;
}

/**
 * @typedef {object} HeadMotionInput Every field is optional; missing = neutral.
 * @property {number} [speed]      Forward speed, m/s (the sign is ignored)
 * @property {number} [distance]   Lap distance of the car, m (track projection)
 * @property {number} [trackIndex] Track point index under the car (for vertCurv)
 * @property {number} [along]      Metres past trackIndex (for vertCurv)
 * @property {number} [gLong]      Longitudinal acceleration, m/s² (+ = accelerating)
 * @property {number} [gLat]       Lateral acceleration, m/s², towards the car's +X —
 *                                 its LEFT, the axis of sim out.ay (+ = turning left)
 * @property {boolean} [onKerb]
 * @property {number} [kerbSide]   +1 kerb on the right (track normal side), −1 left, 0 unknown
 * @property {string|null} [surface] sim.offSurface: null on track, 'gravel' | 'grass' | 'asphalt'
 * @property {number} [draft]      Slipstream strength 0..1
 */

/**
 * @typedef {object} HeadMotionOutput Head-local, already multiplied by the movement scale.
 * @property {number} x      m, + = the driver's right
 * @property {number} y      m, + = up
 * @property {number} z      m, + = backwards
 * @property {number} pitch  rad, + = looks up (rotation about +x)
 * @property {number} yaw    rad, + = looks left (rotation about +y)
 * @property {number} roll   rad, + = the view's right side rises (rotation about +z)
 * @property {number} wheelJitter rad, steering-wheel buzz from the same springs
 * @property {number} jolt   0..1, how hard the camera was just hit (kerb strike at speed,
 *                           kerb/gravel floor); drives the broadcast rolling shutter
 */

/**
 * @typedef {object} HeadProfile Style gains (onboardStyle.js); 1 everywhere = neutral
 * @property {number} gMove    G spring travel
 * @property {number} gTilt    G tilt (lean roll, nod/squat pitch, load pitch) and the event springs' rotations
 * @property {number} buzzMove Surface vibration travel
 * @property {number} buzzTilt Surface vibration rotation
 * @property {number} windMove Wind buffet travel
 * @property {number} windTilt Wind buffet rotation
 * @property {number} wallow   Grass wallow
 */

/**
 * @typedef {object} HeadMotion
 * @property {HeadMotionOutput} output Reused every update — read, never keep
 * @property {number} roughness Road roughness in use for this track
 * @property {(dt: number, input: HeadMotionInput, scale?: number) => HeadMotionOutput} update
 * @property {() => void} reset Drops all motion (snap, teleport, mode change); keeps the profile
 * @property {(gains: Partial<HeadProfile>|null) => void} setProfile Missing or invalid gains are 1
 * @property {(dir: number, fromGear: number, load?: number) => void} impulseShift A gear change
 *           (dir +1 up, −1 down) out of `fromGear` at `load` 0..1; lands on the next substep
 * @property {() => void} impulseTug The tear-off pull; lands on the next substep
 */

/**
 * @param {{slug?: string, count?: number, spacing?: number, vertCurv?: Float32Array}|null} track
 * @param {{roughness?: number, circuit?: object|null, tuning?: Partial<typeof HEAD_MOTION_TUNING>}} [options]
 * @returns {HeadMotion}
 */
export function createHeadMotion(track, options = {}) {
    const T = { ...HEAD_MOTION_TUNING, ...(options.tuning ?? {}) };
    const roughness = Number.isFinite(options.roughness)
        ? Math.max(0, options.roughness)
        : roadRoughnessFor(track?.slug, options.circuit ?? null);
    const lapLength = track && track.count > 0 && track.spacing > 0 ? track.count * track.spacing : 0;
    const vertCurv = track?.vertCurv ?? null;

    // Independent, per-track seeds: the bumps of Monaco are not the bumps of Monza.
    const seed = hashString(`head:${track?.slug ?? 'track'}`);
    const SEED_ROAD_V = seed ^ 0x1b873593;
    const SEED_ROAD_L = seed ^ 0x2c1b3c6d;
    const SEED_ROUGH_V = seed ^ 0x297a2d39;
    const SEED_ROUGH_L = seed ^ 0x5bd1e995;
    const SEED_WALLOW_V = seed ^ 0x68e31da4;
    const SEED_WALLOW_L = seed ^ 0x3c6ef372;
    const SEED_WIND_X = seed ^ 0x7f4a7c15;
    const SEED_WIND_Y = seed ^ 0x165667b1;

    const gW2 = T.gOmega * T.gOmega;
    const gC = 2 * T.gZeta * T.gOmega;
    const bW2 = T.buzzOmega * T.buzzOmega;
    const bC = 2 * T.buzzZeta * T.buzzOmega;
    const wW2 = T.wallowOmega * T.wallowOmega;
    const wC = 2 * T.wallowZeta * T.wallowOmega;
    const kW2 = T.shiftKickOmega * T.shiftKickOmega;
    const kC = 2 * T.shiftKickZeta * T.shiftKickOmega;
    const tW2 = T.tugOmega * T.tugOmega;
    const tC = 2 * T.tugZeta * T.tugOmega;
    // Kick velocities that make the peaks the tuned ones on this integrator
    // (the tug spring is unit), and how long a shift kick takes to peak.
    const shiftResponse = impulseResponse(kW2, kC);
    const shiftVelocity = T.shiftKickPeak / shiftResponse[0];
    const shiftPeakDelay = shiftResponse[1];
    const tugVelocity = 1 / impulseResponse(tW2, tC)[0];
    const shiftGears = T.shiftKickGear;
    const nearMaxOffsetSquared = (0.99 * T.maxOffset) ** 2;

    /** @type {HeadMotionOutput} */
    const output = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, wheelJitter: 0, jolt: 0 };

    // Spring states: the G spring per head axis, buzz and wallow as vertical
    // (V) and lateral (L) channels.
    const gSpringX = createSpring();
    const gSpringY = createSpring();
    const gSpringZ = createSpring();
    const buzzSpringV = createSpring();
    const buzzSpringL = createSpring();
    const wallowSpringV = createSpring();
    const wallowSpringL = createSpring();
    // Event springs: forward travel of the shift kick (m, + = forward) and
    // the unit tear-off tug.
    const shiftSpring = createSpring();
    const tugSpring = createSpring();
    const springs = [gSpringX, gSpringY, gSpringZ, buzzSpringV, buzzSpringL, wallowSpringV, wallowSpringL, shiftSpring, tugSpring];

    // Scalar state by the slots above. Substep clock: CLOCK is the time of
    // the last substep, NOW the frame time.
    const state = new Float64Array(STATE_SIZE);
    state[BUZZ_LIMIT] = T.buzzLimitAsphalt;
    const pending = new Float64Array(PENDING_SIZE);
    const profile = new Float64Array(PROFILE_SIZE).fill(1);
    let started = false;
    let wasOnKerb = false;

    function reset() {
        for (const spring of springs) {
            spring.p = 0;
            spring.v = 0;
        }
        pending.fill(0);
        state[NOW] = 0;
        state[CLOCK] = 0;
        state[JOLT] = 0;
        started = false;
        wasOnKerb = false;
        state[BUZZ_LIMIT] = T.buzzLimitAsphalt;
        output.x = 0;
        output.y = 0;
        output.z = 0;
        output.pitch = 0;
        output.yaw = 0;
        output.roll = 0;
        output.wheelJitter = 0;
        output.jolt = 0;
    }

    /**
     * The style's gains (onboardStyle.js ONBOARD_STYLES[*].head). A missing,
     * negative or non-finite gain is 1; null restores the neutral profile.
     * reset() keeps the profile.
     *
     * @param {Partial<HeadProfile>|null} gains
     */
    function setProfile(gains) {
        for (let i = 0; i < PROFILE_SIZE; i++) {
            const gain = gains ? gains[HEAD_PROFILE_KEYS[i]] : 1;
            profile[i] = typeof gain === 'number' && Number.isFinite(gain) && gain >= 0 ? gain : 1;
        }
    }

    /**
     * A gear change: the head is thrown forward for ~0.1 s. Scaled by the
     * gear being left (a shift out of first kicks hardest), the load (the
     * caller passes 1 at full throttle, 0.35 otherwise) and 0.3 for a
     * downshift. Kicks add up; the output is clamped (shiftKickMax).
     *
     * @param {number} dir +1 upshift, −1 downshift; 0 or garbage is ignored
     * @param {number} fromGear The gear being left, 1..8
     * @param {number} [load] 0..1
     */
    function impulseShift(dir, fromGear, load = 1) {
        if (!(dir > 0 || dir < 0)) {
            return;
        }
        const gear = clamp(Math.round(finiteOr(fromGear, 1)), 1, shiftGears.length);
        const loadScale = clamp(finiteOr(load, 1), 0, 1);
        pending[SHIFT_PENDING] += shiftVelocity * shiftGears[gear - 1] * loadScale * (dir < 0 ? T.shiftKickDown : 1);
    }

    /** The tear-off pull (visor spec F4); a second pull before the first settles adds up. */
    function impulseTug() {
        pending[TUG_PENDING] += tugVelocity;
    }

    /**
     * @param {number} dt Frame time, s
     * @param {HeadMotionInput} input
     * @param {number} [scale] Movement scale 0..1 (setting × reduced motion × device)
     * @returns {HeadMotionOutput}
     */
    function update(dt, input, scale = 1) {
        const frame = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_FRAME) : 0;
        const speed = Math.abs(finiteOr(input.speed, 0));
        const gLat = finiteOr(input.gLat, 0);
        const gLong = finiteOr(input.gLong, 0);
        state[LOAD_SPEED] = speed;
        const load = verticalLoad(input) ? state[LOAD] : 0;
        const distance = finiteOr(input.distance, 0);
        const onKerb = input.onKerb === true;
        const surface = input.surface ?? null;
        const draft = clamp(finiteOr(input.draft, 0), 0, 1);

        if (!started) {
            started = true;
            state[PREV_SPEED] = speed;
            state[PREV_LAT] = gLat;
            state[PREV_LONG] = gLong;
            state[PREV_LOAD] = load;
            state[PREV_DISTANCE] = distance;
            state[SUB_DISTANCE] = distance;
            wasOnKerb = onKerb;
        }

        // Distance travelled this frame, unwrapped across the start line.
        let travel = distance - state[PREV_DISTANCE];
        if (lapLength > 0) {
            if (travel > lapLength / 2) travel -= lapLength;
            else if (travel < -lapLength / 2) travel += lapLength;
        }
        if (Math.abs(travel) > MAX_TRAVEL) {
            // Teleport (recovery, replay seek): no road between the two points.
            travel = 0;
            state[SUB_DISTANCE] = distance;
            state[PREV_DISTANCE] = distance;
        }

        // Jolt: exact exponential decay in time (frame-rate independent), a
        // burst on the strike below, floors on kerbs and gravel.
        const joltRamp = Math.min(1, Math.max(0, (speed - T.joltFrom) / (T.joltTo - T.joltFrom)));
        const joltStrike = joltRamp * joltRamp * (3 - 2 * joltRamp);
        let jolt = state[JOLT];
        if (jolt > 0) {
            jolt *= Math.exp(-frame / T.joltDecay);
        }

        // Kerb strike: one velocity kick on the rising edge, the hammering
        // afterwards comes from the kerb profile.
        if (onKerb && !wasOnKerb) {
            const strike = T.kerbImpulse * Math.min(1, speed / 45);
            buzzSpringV.v += strike;
            buzzSpringL.v += strike * T.kerbLateral * Math.sign(finiteOr(input.kerbSide, 0));
            jolt = Math.max(jolt, joltStrike);
        }
        wasOnKerb = onKerb;

        const onGravel = surface === 'gravel';
        if (onKerb) {
            jolt = Math.max(jolt, T.joltKerbFloor * joltStrike);
        }
        if (onGravel) {
            jolt = Math.max(jolt, T.joltGravelFloor * Math.min(1, speed / T.joltGravelSpeed));
        }
        state[JOLT] = jolt < 1e-6 ? 0 : jolt;
        const onGrass = surface === 'grass';
        let road = roughness * T.roadGain;
        if (surface === 'asphalt') road *= T.apronRoughness;
        else if (onGrass) road *= T.grassBuzz;
        else if (onGravel) road = 0;
        const kerb = onKerb ? T.kerbGain : 0;
        const gravel = onGravel ? T.gravelGain : 0;
        const wallow = onGrass ? T.wallowGain : 0;

        const frameStart = state[NOW];
        state[NOW] += frame;
        const now = state[NOW];
        const origin = state[PREV_DISTANCE];
        const prevSpeed = state[PREV_SPEED];
        const prevLat = state[PREV_LAT];
        const prevLong = state[PREV_LONG];
        const prevLoad = state[PREV_LOAD];
        while (frame > 0 && state[CLOCK] + SUBSTEP <= now + 1e-9) {
            state[CLOCK] += SUBSTEP;
            // Fraction of this frame elapsed at the substep: frame inputs are
            // interpolated so a 30 Hz frame feeds the same ramps as two 60 Hz ones.
            const f = clamp((state[CLOCK] - frameStart) / frame, 0, 1);
            const v = prevSpeed + (speed - prevSpeed) * f;
            const lat = prevLat + (gLat - prevLat) * f;
            const lon = prevLong + (gLong - prevLong) * f;
            const vload = prevLoad + (load - prevLoad) * f;

            // G spring targets (head-local): outward lean, forward nod, drop in compressions.
            const targetX = softLimit(lat * T.leanPerG, T.leanMax);
            const targetZ = lon < 0 ? -softLimit(-lon * T.nodPerG, T.nodMax) : softLimit(lon * T.nodPerG, T.squatMax);
            const targetY = -vload * T.loadDrop;
            stepSpring(gSpringX, targetX, gW2, gC);
            stepSpring(gSpringY, targetY, gW2, gC);
            stepSpring(gSpringZ, targetZ, gW2, gC);

            // Surface forcing: box-average of the profiles over this substep's
            // stretch of road — wavelengths shorter than the stretch cancel
            // instead of aliasing.
            const s1 = origin + travel * f;
            const s0 = state[SUB_DISTANCE];
            state[SUB_DISTANCE] = s1;
            NOISE[NOISE_FROM] = s0;
            NOISE[NOISE_TO] = s1;
            const vn = Math.pow(Math.min(v, V_REF * 1.2) / V_REF, 1.5);
            let forceV = 0;
            let forceL = 0;
            if (road > 0 && vn > 0) {
                const a = road * vn;
                roadProfile(SEED_ROAD_V);
                forceV += a * NOISE[NOISE_PROFILE];
                roadProfile(SEED_ROAD_L);
                forceL += a * T.roadLateral * NOISE[NOISE_PROFILE];
            }
            if (kerb > 0 || gravel > 0) {
                const a = kerb * Math.min(1, v / 45) + gravel * Math.min(1, v / 25);
                const lateral = kerb > 0 ? T.kerbLateral : T.gravelLateral;
                roughProfile(SEED_ROUGH_V);
                forceV += a * NOISE[NOISE_PROFILE];
                roughProfile(SEED_ROUGH_L);
                forceL += a * lateral * NOISE[NOISE_PROFILE];
            }
            stepSpring(buzzSpringV, forceV, bW2, bC);
            stepSpring(buzzSpringL, forceL, bW2, bC);

            let wallowV = 0;
            let wallowL = 0;
            if (wallow > 0) {
                const a = wallow * Math.min(1, v / 20);
                noiseAverage(5.5, SEED_WALLOW_V);
                wallowV = a * NOISE[NOISE_AVERAGE];
                noiseAverage(4.5, SEED_WALLOW_L);
                wallowL = a * NOISE[NOISE_AVERAGE];
            }
            stepSpring(wallowSpringV, wallowV, wW2, wC);
            stepSpring(wallowSpringL, wallowL, wW2, wC);

            // Event springs: a waiting kick lands on this substep; at rest
            // they cost two comparisons. The shift kick (peak ~21 ms after
            // it lands) waits inside a frame longer than that, so its peak
            // is on the frame a 30 Hz screen shows rather than between two.
            // Written out rather than through stepSpring (same arithmetic):
            // they take nothing from update's inlining budget, which the
            // road-noise helpers need to stay allocation-free.
            if (pending[SHIFT_PENDING] !== 0 && state[CLOCK] >= now - shiftPeakDelay - SUBSTEP / 2) {
                shiftSpring.v += pending[SHIFT_PENDING];
                pending[SHIFT_PENDING] = 0;
            }
            if (shiftSpring.p !== 0 || shiftSpring.v !== 0) {
                shiftSpring.v += (kW2 * (0 - shiftSpring.p) - kC * shiftSpring.v) * SUBSTEP;
                shiftSpring.p += shiftSpring.v * SUBSTEP;
            }
            if (pending[TUG_PENDING] !== 0) {
                tugSpring.v += pending[TUG_PENDING];
                pending[TUG_PENDING] = 0;
            }
            if (tugSpring.p !== 0 || tugSpring.v !== 0) {
                tugSpring.v += (tW2 * (0 - tugSpring.p) - tC * tugSpring.v) * SUBSTEP;
                tugSpring.p += tugSpring.v * SUBSTEP;
            }
        }
        // Below both thresholds an event spring is put exactly at rest.
        if ((shiftSpring.p !== 0 || shiftSpring.v !== 0)
            && Math.abs(shiftSpring.p) < REST_POSITION && Math.abs(shiftSpring.v) < REST_VELOCITY) {
            shiftSpring.p = 0;
            shiftSpring.v = 0;
        }
        if ((tugSpring.p !== 0 || tugSpring.v !== 0)
            && Math.abs(tugSpring.p) < UNIT_REST_POSITION && Math.abs(tugSpring.v) < UNIT_REST_VELOCITY) {
            tugSpring.p = 0;
            tugSpring.v = 0;
        }
        // Rebase the substep odometer onto the (wrapped) lap distance.
        state[SUB_DISTANCE] += distance - (origin + travel);
        state[PREV_DISTANCE] = distance;
        state[PREV_SPEED] = speed;
        state[PREV_LAT] = gLat;
        state[PREV_LONG] = gLong;
        state[PREV_LOAD] = load;

        // The frame time sits up to one substep past the last one: extrapolate
        // by the spring velocities instead of showing a 0-4 ms stale pose.
        const clock = state[CLOCK];
        const lead = now - clock;
        const hx = extrapolate(gSpringX, lead);
        const hy = extrapolate(gSpringY, lead);
        const hz = extrapolate(gSpringZ, lead);
        const limitTarget = onGravel ? T.buzzLimitGravel : onKerb ? T.buzzLimitKerb : T.buzzLimitAsphalt;
        const previousLimit = state[BUZZ_LIMIT];
        state[BUZZ_LIMIT] = limitTarget > previousLimit
            ? limitTarget
            : previousLimit + (limitTarget - previousLimit) * (1 - Math.exp(-T.buzzLimitRate * frame));
        const buzzLimit = state[BUZZ_LIMIT];
        const buzzV = softLimit(extrapolate(buzzSpringV, lead), buzzLimit);
        const buzzL = softLimit(extrapolate(buzzSpringL, lead), buzzLimit);
        const rollV = extrapolate(wallowSpringV, lead);
        const rollL = extrapolate(wallowSpringL, lead);

        // Wind buffet: time noise on the substep clock (2-4 Hz), ∝ v² and the tow.
        const windAmount = (Math.min(speed, V_REF) / V_REF) ** 2 * (T.draftBase + (1 - T.draftBase) * draft);
        let windX = 0;
        let windY = 0;
        if (windAmount > 0) {
            NOISE[NOISE_POINT] = clock;
            noiseAt(0.17, SEED_WIND_X);
            const slowX = NOISE[NOISE_SAMPLE];
            noiseAt(0.43, SEED_WIND_Y);
            windX = windAmount * (slowX + 0.5 * NOISE[NOISE_SAMPLE]);
            noiseAt(0.21, SEED_WIND_Y);
            const slowY = NOISE[NOISE_SAMPLE];
            noiseAt(0.53, SEED_WIND_X);
            windY = windAmount * (slowY + 0.5 * NOISE[NOISE_SAMPLE]);
        }

        // Head-local composition (camera-modes T3). A lateral road input
        // rolls the car about a low roll centre, so the head sways AGAINST
        // the roll direction. Each term is today's product times its style
        // gain, summed in today's order: with every gain 1 the result is the
        // neutral model bit for bit.
        const gMove = profile[G_MOVE];
        const gTilt = profile[G_TILT];
        const buzzMove = profile[BUZZ_MOVE];
        const buzzTilt = profile[BUZZ_TILT];
        const windMove = profile[WIND_MOVE];
        const windTilt = profile[WIND_TILT];
        const wallowGain = profile[WALLOW];
        let x = hx * gMove - buzzL * T.buzzSway * buzzMove + windX * T.windSway * windMove;
        let y = hy * gMove + buzzV * T.buzzLift * buzzMove + rollV * T.wallowLift * wallowGain;
        let z = hz * gMove;
        const leanRoll = (hx / T.leanMax) * T.leanRoll;
        const nodPitch = hz < 0 ? (hz / T.nodMax) * T.nodPitch : (hz / T.squatMax) * T.squatPitch;
        let pitchSum = (nodPitch + hy * T.loadPitch) * gTilt + buzzV * T.buzzPitch * buzzTilt + rollV * T.wallowPitch * wallowGain;
        let rollSum = -leanRoll * gTilt + buzzL * T.buzzRoll * buzzTilt + rollL * T.wallowRoll * wallowGain + windX * T.windRoll * windTilt;
        let yawSum = buzzL * T.buzzYaw * buzzTilt + windY * T.windYaw * windTilt;

        // Event springs, before the budgets and the output scale (so the
        // camera-motion setting, reduced motion and the phone's halved shake
        // apply). Only while one moves: at rest the sums above are untouched.
        if (shiftSpring.p !== 0 || shiftSpring.v !== 0 || tugSpring.p !== 0 || tugSpring.v !== 0) {
            // Forward travel is −z; the nod follows it down (rotations × gTilt, as the G tilt).
            const travel = shiftSpring.p + shiftSpring.v * lead;
            const shiftZ = -Math.min(T.shiftKickMax, Math.max(-T.shiftKickMax, travel));
            const tug = tugSpring.p + tugSpring.v * lead;
            x += T.tugX * tug;
            z += shiftZ * gMove;
            pitchSum += Math.min(T.shiftKickMaxPitch, Math.max(-T.shiftKickMaxPitch, shiftZ * T.shiftKickPitch)) * gTilt;
            rollSum += T.tugRoll * tug * gTilt;
            yawSum += T.tugYaw * tug * gTilt;
        }

        // Math.hypot boxes its arguments (a heap number every frame), so it
        // only runs near the ball's edge; inside 99% of it the plain sum of
        // squares decides, with exactly the same outcome.
        if (x * x + y * y + z * z > nearMaxOffsetSquared) {
            const length = Math.hypot(x, y, z);
            if (length > T.maxOffset) {
                const k = T.maxOffset / length;
                x *= k;
                y *= k;
                z *= k;
            }
        }
        const pitch = clamp(pitchSum, -T.maxPitch, T.maxPitch);
        const roll = clamp(rollSum, -T.maxRoll, T.maxRoll);
        const yaw = clamp(yawSum, -T.maxYaw, T.maxYaw);
        const jitter = clamp(buzzV * T.wheelJitterVertical + buzzL * T.wheelJitterLateral, -T.wheelJitterMax, T.wheelJitterMax);

        const s = Number.isFinite(scale) ? clamp(scale, 0, 1) : 1;
        output.x = x * s;
        output.y = y * s;
        output.z = z * s;
        output.pitch = pitch * s;
        output.yaw = yaw * s;
        output.roll = roll * s;
        output.wheelJitter = jitter * s;
        output.jolt = state[JOLT] * s;
        return output;
    }

    /**
     * Vertical acceleration v²·κ from the precomputed, smoothed track table
     * (track.vertCurv, the one physics loads the car with), with a dead zone:
     * GPS noise on "flat" circuits must not bob the head.
     *
     * @param {HeadMotionInput} input  The speed is state[LOAD_SPEED]
     * @returns {boolean} Whether state[LOAD] holds the load (m/s², + = compression); else it is 0
     */
    function verticalLoad(input) {
        if (vertCurv === null || !(track.count > 0) || !Number.isFinite(input.trackIndex)) {
            return false;
        }
        const steps = finiteOr(input.along, 0) / track.spacing;
        const base = Math.floor(steps);
        const t = steps - base;
        const count = track.count;
        const i0 = ((((input.trackIndex | 0) + base) % count) + count) % count;
        const i1 = (i0 + 1) % count;
        const kappa = vertCurv[i0] + (vertCurv[i1] - vertCurv[i0]) * t;
        const speed = state[LOAD_SPEED];
        const accel = speed * speed * kappa;
        const beyond = Math.abs(accel) - T.loadDeadZone;
        state[LOAD] = beyond > 0 ? Math.sign(accel) * Math.min(beyond, T.loadMax) : 0;
        return true;
    }

    return { output, roughness, update, reset, setProfile, impulseShift, impulseTug };
}

/**
 * First peak of a spring at rest kicked with unit velocity, on the substep
 * integrator itself (semi-implicit Euler damps a stiff spring more than the
 * closed form says: the shift spring peaks ~17% lower): [peak displacement,
 * seconds from the kicked substep to the peak]. Runs once per model.
 *
 * @param {number} omegaSquared
 * @param {number} damping
 * @returns {[number, number]}
 */
function impulseResponse(omegaSquared, damping) {
    const spring = createSpring();
    spring.v = 1;
    let peak = 0;
    let steps = 0;
    for (let step = 0; step < 2400; step++) {
        stepSpring(spring, 0, omegaSquared, damping);
        if (spring.p <= peak) {
            break;
        }
        peak = spring.p;
        steps = step;
    }
    return [peak, steps * SUBSTEP];
}


/**
 * @typedef {{p: number, v: number}} Spring Displacement and velocity of a damped spring
 */

/**
 * @returns {Spring}
 */
function createSpring() {
    return { p: 0, v: 0 };
}

/**
 * One fixed substep of a damped spring pulled towards `target`
 * (semi-implicit Euler: velocity first, then position with the new velocity).
 *
 * @param {Spring} spring Mutated
 * @param {number} target
 * @param {number} omegaSquared ω²
 * @param {number} damping 2ζω
 */
function stepSpring(spring, target, omegaSquared, damping) {
    spring.v += (omegaSquared * (target - spring.p) - damping * spring.v) * SUBSTEP;
    spring.p += spring.v * SUBSTEP;
}

/**
 * Spring displacement `lead` seconds past its last substep.
 *
 * @param {Spring} spring
 * @param {number} lead
 * @returns {number}
 */
function extrapolate(spring, lead) {
    return spring.p + spring.v * lead;
}

/**
 * Racing-surface profile (unit-ish RMS): fine chatter plus a longer
 * undulation, averaged over [NOISE_FROM, NOISE_TO] → NOISE[NOISE_PROFILE].
 *
 * @param {number} seed
 */
function roadProfile(seed) {
    noiseAverage(0.6, seed);
    const fine = NOISE[NOISE_AVERAGE];
    noiseAverage(2.4, seed ^ 0x61c88647);
    NOISE[NOISE_PROFILE] = 1.3 * fine + 0.9 * NOISE[NOISE_AVERAGE];
}

/**
 * Kerb / gravel profile: rougher and shorter than the asphalt, averaged over
 * [NOISE_FROM, NOISE_TO] → NOISE[NOISE_PROFILE].
 *
 * @param {number} seed
 */
function roughProfile(seed) {
    noiseAverage(0.3, seed);
    const fine = NOISE[NOISE_AVERAGE];
    noiseAverage(1.1, seed ^ 0x61c88647);
    NOISE[NOISE_PROFILE] = 1.3 * fine + 0.9 * NOISE[NOISE_AVERAGE];
}

/**
 * Knot value of the value noise, [-1, 1) — an integer hash (murmur3 fmix32).
 *
 * @param {number} index
 * @param {number} seed
 * @returns {number}
 */
function knot(index, seed) {
    let h = Math.imul(index | 0, 0x9e3779b1) ^ seed;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 2147483648 - 1;
}

/**
 * Value noise with smoothstep interpolation between knots every `cell`
 * units, at NOISE[NOISE_POINT] → NOISE[NOISE_SAMPLE].
 *
 * @param {number} cell
 * @param {number} seed
 */
function noiseAt(cell, seed) {
    const c = NOISE[NOISE_POINT] / cell;
    const k = Math.floor(c);
    const t = c - k;
    const a = knot(k, seed);
    NOISE[NOISE_SAMPLE] = a + (knot(k + 1, seed) - a) * t * t * (3 - 2 * t);
}

/**
 * Exact mean of the value noise over [NOISE_FROM, NOISE_TO] (a box filter)
 * → NOISE[NOISE_AVERAGE]: the integral of the smoothstep ramp is t³ − t⁴/2.
 * A zero-length stretch (standstill) samples.
 *
 * @param {number} cell
 * @param {number} seed
 */
function noiseAverage(cell, seed) {
    const s0 = NOISE[NOISE_FROM];
    const s1 = NOISE[NOISE_TO];
    const a = s0 < s1 ? s0 : s1;
    const b = s0 < s1 ? s1 : s0;
    const span = b - a;
    if (span < 1e-6) {
        NOISE[NOISE_POINT] = b;
        noiseAt(cell, seed);
        NOISE[NOISE_AVERAGE] = NOISE[NOISE_SAMPLE];
        return;
    }
    const c0 = a / cell;
    const c1 = b / cell;
    const first = Math.floor(c0);
    const last = Math.floor(c1);
    if (last - first > 64) {
        NOISE[NOISE_AVERAGE] = 0;
        return;
    }
    let sum = 0;
    for (let k = first; k <= last; k++) {
        const t0 = k === first ? c0 - k : 0;
        const t1 = k === last ? c1 - k : 1;
        if (t1 <= t0) continue;
        const ka = knot(k, seed);
        const kb = knot(k + 1, seed);
        sum += ka * (t1 - t0) + (kb - ka) * (rampIntegral(t1) - rampIntegral(t0));
    }
    NOISE[NOISE_AVERAGE] = (sum * cell) / span;
}

/**
 * ∫₀ᵗ (3u² − 2u³) du.
 *
 * @param {number} t
 * @returns {number}
 */
function rampIntegral(t) {
    const t3 = t * t * t;
    return t3 - 0.5 * t3 * t;
}

/**
 * Smooth saturation: ≈ v for small v, never beyond ±limit.
 *
 * @param {number} v
 * @param {number} limit
 * @returns {number}
 */
function softLimit(v, limit) {
    return limit * Math.tanh(v / limit);
}

/**
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}

/**
 * @param {unknown} v
 * @param {number} fallback
 * @returns {number}
 */
function finiteOr(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
