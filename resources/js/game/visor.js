/**
 * The helmet visor of the onboard camera (visor spec F1, F3, F5–F8, F10):
 * dirt building up on the outer tear-off film, the automatic tear-off on the
 * next calm stretch (and the manual one on T / gamepad Y), rain beads with
 * their airflow, mist, the tint and the inner-visor fog.
 *
 * Pure: no three.js and no DOM of its own (like headMotion.js; two constants
 * come from the cockpit's shared leaf, which imports three); loads in Node.
 * Game feeds one reused input object per frame (#updateVisor) and reads `output`:
 * postfx.js draws dirt and water in the onboard grade, visorOverlay.js draws
 * them as sprites where the grade cannot (lowPower, desktop Low, fallback),
 * cockpitTearOff.js animates the hand from `output.gesture`.
 *
 * Contract V1 (anti-cheat): the visor reads numbers only. It never writes
 * sim, sim.state, race, the input or the track, never imports sim.js,
 * physics.js or race.js, and draws from its own random stream
 * (mulberry32 of hashString('visor:' + slug), stepped in a typed array so it
 * allocates nothing; the sequence equals random.js's mulberry32). Game passes
 * the bots' speed plan (autopilot.js speedPlanFor(track, 1)); the visor never
 * imports autopilot.
 *
 * Clock: levels, the gesture, the gates and the beads run on a fixed 1/120 s
 * substep clock (dt clamped to 0.1 s), so 30, 60 and 144 Hz give the same
 * visor. dt = 0 (warm-up, photo) advances nothing. update() allocates
 * nothing: scalars live in a Float64Array, beads in typed arrays, kept in
 * birth order.
 *
 * Paths: with `gradePath` the grade rasterises up to 96 beads; without it
 * (the overlay) the caps are 48/32/16 and the beads' summed sprite area
 * stays under BEADS.overlayFill, so the overlay draws every bead it has.
 *
 * [E] marks estimates to tune on screen.
 */

// Step 7 W2.1: the event bits Game reads and the fresh film's dust (whose sum
// is the drawing paths' DIRT_REVEAL_FLOOR) live in the cockpit's shared leaf.
import { VISOR_EVENTS, VISOR_FRESH_FILM } from './cockpitShared.js';
import { hashString } from './random.js';
import { TEAR_OFF, TEAR_OFF_STACK, createGesture } from './visorTimeline.js';

/** Fixed substep (s). */
export const VISOR_STEP = 1 / 120;

/** The longest frame one update integrates (s). */
export const VISOR_MAX_DT = 0.1;

/**
 * Dirt rates (visor spec F1), per second unless stated. The gate and the
 * display read D = clamp(dust + bugWeight·bugs + grime).
 */
export const DIRT_RATES = Object.freeze({
    /** Off-track surfaces throw dirt only above this speed (m/s). */
    offSpeed: 5,
    gravel: 0.55,
    /** 'grass' reported on a sand circuit is sand (particles.js terrainKind). */
    sand: 0.4,
    grass: 0.18,
    asphaltRunoff: 0.02,
    /** Off-track rates scale by clamp(v / speedRef, speedMin, speedMax). */
    speedRef: 30,
    speedMin: 0.3,
    speedMax: 1.5,
    /**
     * [E] Wheels over the edge while the car's centre stays on track: per
     * wheel, this share of the rate of the surface under it (gravel, sand or
     * grass, asphalt run-off). Not in the spec; see wheelDustRate().
     */
    wheelOffShare: 0.25,
    /** Per strike: the rising edge of onKerb above kerbSpeed (m/s). */
    kerbStrike: 0.003,
    kerbSpeed: 20,
    /** Sand circuit, on track, dry, above sandTrackSpeed. */
    sandTrack: 0.003,
    sandTrackSpeed: 40,
    /** Dust from the car ahead in the dry, × draft. */
    follow: 0.008,
    /** Bugs: per metre above bugSpeed, × (v / bugRef)², × bugNight at night, none in the wet. */
    bugsPerMetre: 1.2e-5,
    bugSpeed: 25,
    bugRef: 70,
    bugNight: 1.6,
    /** Wet grime above grimeSpeed: (grimeBase + grimeSpray·spray) × rain. */
    grimeBase: 0.002,
    grimeSpray: 0.008,
    grimeSpeed: 15,
    bugWeight: 0.8,
    /**
     * A fresh film after reset(), and extra on a race grid (0.05 each,
     * cockpitShared.js VISOR_FRESH_FILM: their sum is DIRT_REVEAL_FLOOR, the
     * level the drawing paths reveal no mark at).
     */
    fresh: VISOR_FRESH_FILM.dust,
    freshGrid: VISOR_FRESH_FILM.gridDust,
});

/**
 * Surface codes of the per-wheel probe (surfaceRule.js SURFACE; mirrored so
 * the visor imports no race-side module, pinned by visor-selftest).
 */
export const WHEEL_SURFACE = Object.freeze({ TRACK: 0, KERB: 1, GRAVEL: 2, ASPHALT: 3, GRASS: 4 });

/** The automatic tear-off (visor spec F3): every gate must hold for `hold` seconds. */
export const AUTO_TEAR_OFF = Object.freeze({
    hold: 0.4,
    dirt: 0.45,
    /** Seconds since the last pull. */
    interval: 25,
    speed: 25,
    throttle: 0.9,
    brake: 0.02,
    gLat: 4,
    wheel: 0.1,
    draft: 0.3,
    /** Room: calmAhead ≥ v·roomTime + roomMargin (m). */
    roomTime: 1.3,
    roomMargin: 40,
    /** Aborts before the pull. */
    abortBrake: 0.2,
    abortWheel: 0.25,
    abortGLat: 6,
});

/** The manual tear-off (visor spec F6, plan X10). */
export const MANUAL_TEAR_OFF = Object.freeze({
    /** A request waits this long for its gates. */
    pending: 3,
    brake: 0.2,
    wheel: 0.35,
    /**
     * On the grid a request runs only if the gesture ends this long before
     * the clutch bite; one that cannot is dropped at once (the bite only
     * gets closer), and lights out drops any request still waiting.
     */
    launchMargin: 0.1,
});

/** The calm-stretch map (visor spec F3): a sample is busy in a braking zone or under lateral load. */
export const CALM = Object.freeze({ brakeDrop: 0.02, lateral: 4 });

/** Rain beads (visor spec F7). Radii and speeds in screen heights. */
export const BEADS = Object.freeze({
    /** Bead caps per drawing path. */
    capGrade: 96,
    capOverlay: 48,
    capLowPower: 32,
    capLowPowerScaled: 16,
    /** lowPower render scale below which the smallest cap applies. */
    scaledBelow: 0.85,
    /** Spawn rate: rain × (spawnBase + spawnSpeed·v) × (1 + spawnSpray·spray) per second. */
    spawnBase: 2.5,
    spawnSpeed: 0.35,
    spawnSpray: 2.5,
    /** r = radiusMin + radiusSpan·u³ (screen heights). */
    radiusMin: 0.012,
    radiusSpan: 0.03,
    /** Merged beads stop growing here (keeps the merge grid's cell valid). */
    radiusMax: 0.06,
    /** Critical speed v_c(r) = critK·√(critR / r) m/s. */
    critK: 32,
    critR: 0.02,
    /**
     * Slip speed 0.9·(v² − v_c²)/(slipDivisor·v_c) screen heights/s. [E] The
     * spec's 40 gives a median bead life of ~0.32 s at 60 m/s (the edge of its
     * own < 0.35 s check) and ~0.2 s at 250 km/h (it says 50–150 ms); 28 gives
     * ~0.23 s and ~0.13 s (measured with visor-selftest's single-bead run).
     */
    slipDivisor: 28,
    /** Below stickSlip·v_c the motion is stick-slip. */
    stickSlip: 1.3,
    slipMin: 0.04,
    slipMax: 0.12,
    stickMin: 0.06,
    stickMax: 0.25,
    /** A trail bead (thin film) every trailEvery of travel: trailRadius·r, trailVolume of the volume. */
    trailEvery: 0.04,
    trailRadius: 0.35,
    trailVolume: 0.04,
    /** [E] A thin-film trail breaks up and is blown off in this long. */
    trailLife: 0.4,
    /** Trails may fill the bead slots only up to this share of the cap (beads keep the rest). */
    trailShare: 0.75,
    /** Merge below mergeFactor·(r1 + r2). */
    mergeFactor: 0.8,
    /** Creep: below creepSpeed m/s, beads above creepRadius slide down at creepRate. */
    creepSpeed: 10,
    creepRadius: 0.03,
    creepRate: 0.03,
    /** A kerb strike kicks every bead above kerbShare·v_c into one slip burst. */
    kerbShare: 0.7,
    /** Resting beads evaporate over this long in the dry (s). */
    dryTime: 60,
    /** At the cap the oldest small bead fades out over this long (s). */
    capFade: 0.3,
    smallRadius: 0.02,
    /**
     * The overlay path (no grade: lowPower, desktop Low, composer off): the
     * beads' summed sprite area (visorOverlay's quads: R + margin, streaked
     * over streakMaxTime) stays under overlayFill of the screen, so the
     * overlay never has to drop a bead it drew last frame. Spawning stops at
     * overlayHeadroom of it (streaks lengthen and beads merge after a spawn).
     * The budget streaks over the longest drawn streak, not the frame, so
     * 30, 60 and 144 Hz give the same beads.
     */
    overlayFill: 0.05,
    overlayHeadroom: 0.9,
    /** Streaks are drawn over the frame time, at most this long (s): a 20 fps frame streaks like a 30 fps one. */
    streakMaxTime: 1 / 30,
    /** The stagnation point: the helmet centreline, ~37° left of the camera (tan = 0.75), and its height. */
    stagnationTan: 0.75,
    stagnationY: 0.42,
    /** Coverage soft edge (defocus margin), screen heights. */
    margin: 0.013,
    /** Mist: rain × (mistSpray·spray + mistSpeed·v/80), eased at mistRate per s, capped. */
    mistSpray: 0.8,
    mistSpeed: 0.1,
    mistRate: 1,
    mistMax: 0.25,
});

/** Floats per bead in `output.drops`: x, y (UV, y up), rx, ry (screen heights), dirX, dirY, trail, alpha. */
export const DROP_STRIDE = 8;

/** The most beads any path draws. */
export const MAX_DROPS = BEADS.capGrade;

/** Inner-visor fog (visor spec F10). */
export const FOG = Object.freeze({ stillSpeed: 3, stillTime: 8, rise: 0.02, max: 0.15, clearSpeed: 8, clear: 0.3 });

/** Visor tint (visor spec F8): seconds for a full change. */
export const TINT_EASE = 1.5;

/** The peel on the screen (visor spec F5): the old film slides by −slide·p² while its edge runs from edgeStart. */
export const PEEL = Object.freeze({ duration: TEAR_OFF.peelEnd - TEAR_OFF.peelStart, slide: 1.45, edgeStart: 1.25 });

// Scalar state slots (a Float64Array: a closure `let` would box every double).
const ACC = 0;
const CLOCK = 1;
const DUST = 2;
const BUGS = 3;
const GRIME = 4;
const GATE = 5;
const LAST_PULL = 6;
const STACK = 7;
const G_ACTIVE = 8;
const G_T = 9;
const G_ABORTING = 10;
const G_ABORT_T = 11;
const G_ABORT_DURATION = 12;
const G_PEELED = 13;
const G_AUTO = 14;
const PEEL_T = 15;
const PENDING = 16;
const REQUEST = 17;
const DENIED_FIRED = 18;
const PREV_KERB = 19;
const PREV_LAUNCH = 20;
const STILL = 21;
const MIST = 22;
const FOG_LEVEL = 23;
const TINT = 24;
const RAIN = 25;
const ENABLED = 26;
const TINT_CLEAR = 27;
const FILM = 28;
const BEAD_COUNT = 29;
const PREV_SLIDE = 30;
const FRAME_KERB = 31;
const LAUNCH_EDGE = 32;
// Values handed between the closures through the array: a double passed to
// or returned from a call TurboFan does not inline is boxed (garbage).
const DIRT = 33;
const RND = 34;
const FRAME_DT = 35;
const RAIN_NOW = 36;
const SPRAY_NOW = 37;
const NEW_X = 38;
const NEW_Y = 39;
const NEW_R = 40;
const ASPECT_NOW = 41;
/** The stagnation point's x for the last (fovV, aspect) seen. */
const STAG_X = 42;
const STAG_FOV = 43;
const STAG_ASPECT = 44;
/** The beads' summed overlay sprite area (screen shares), kept during a substep on the overlay path. */
const AREA_NOW = 45;
/** 1 while the overlay draws the water (the fill budget applies). */
const OVERLAY_PATH = 46;
/** The car speed of the current substep (m/s), for a new bead's expected streak. */
const SPEED_NOW = 47;
const SLOTS = 48;

/** The circuit's run-off, for wheels over the edge when Game hands no per-wheel surfaces. */
const RUNOFF_NONE = 0;
const RUNOFF_GRAVEL = 1;
const RUNOFF_ASPHALT = 2;

const SURFACE_GRAVEL = WHEEL_SURFACE.GRAVEL;
const SURFACE_ASPHALT = WHEEL_SURFACE.ASPHALT;
const SURFACE_GRASS = WHEEL_SURFACE.GRASS;

// Per-bead state (structure of arrays).
const B_X = 0;
const B_Y = 1;
const B_R = 2;
const B_VX = 3;
const B_VY = 4;
const B_PHASE = 5;
const B_SLIPPING = 6;
const B_TRAIL = 7;
const B_ALPHA = 8;
const B_AGE = 9;
const B_FADE = 10;
const B_TRAVEL = 11;
const B_DRY = 12;
const B_OLD = 13;
const B_BURST = 14;
const B_FIELDS = 15;

/** Merge grid: cells per screen height; columns cover aspects up to GRID_MAX_ASPECT. */
const GRID_PER_HEIGHT = 10;
const GRID_MAX_ASPECT = 4;
const GRID_COLS = GRID_PER_HEIGHT * GRID_MAX_ASPECT;
const GRID_ROWS = GRID_PER_HEIGHT;

const DEG = Math.PI / 180;


/**
 * @typedef {object} VisorInput One reused object Game fills per frame (visor spec §1).
 * @property {number} speed             |vForward| of the shown car, m/s (the replay car in replay)
 * @property {string|null} offSurface   sim.offSurface: 'gravel' | 'asphalt' | 'grass' | null
 * @property {boolean} sandTerrain      particles.terrainKind === 'sand'
 * @property {boolean} onKerb
 * @property {number} throttle          state.throttlePedal
 * @property {number} brake             state.brakePedal
 * @property {number} gLat              m/s²
 * @property {number} wheelAngle        steering wheel rotation, rad
 * @property {number|null} trackIndex   sim.trackIndexHint (null closes the auto gate)
 * @property {number} draft             race.playerDraft, 0..1
 * @property {number} [spray]           raceLife.veil (plan X12); falls back to draft
 * @property {number} [wheelsOff]       wheels over the edge while the centre is on track, 0..4
 * @property {ArrayLike<number>|null} [wheelSurface] the player's WHEEL_SURFACE code per wheel
 *                                      (raceWear.wheelSurface); preferred over wheelsOff, which
 *                                      then falls back to the circuit's run-off kind
 * @property {number} [rain]            0..1; falls back to setRain()
 * @property {boolean|number} tunnel  true, or a level > 0.5 (Game: cockpitTunnel)
 * @property {boolean|number} night   true, or a level > 0.5 (Game: cockpitLightRig.night)
 * @property {boolean} onboard          the onboard camera is up
 * @property {boolean} replay
 * @property {boolean} launch           the start procedure runs; the falling edge is lights out
 * @property {number} [launchBiteEta]   seconds to the clutch bite on the grid, else Infinity (plan X10)
 * @property {boolean} recovering
 * @property {boolean} finished
 * @property {number} aspect            camera.aspect
 * @property {number} fovV              camera.fov, degrees
 * @property {number} [renderScale]
 * @property {boolean} [gradePath]      the onboard grade draws the visor (else the overlay does)
 */

/**
 * @typedef {object} VisorOutput
 * @property {number} dust              0..1 on the current outer film
 * @property {number} bugs
 * @property {number} grime
 * @property {number} dirt              D = clamp(dust + 0.8·bugs + grime)
 * @property {Float32Array} filmOffset  the current film's tile offset
 * @property {number} film              film serial: +1 per pull and per reset
 * @property {number} peel              -1, or 0..1 (linear time) while the old film slides off
 * @property {{dust: number, bugs: number, grime: number, dirt: number, offset: Float32Array}} peelFilm
 * @property {import('./visorTimeline.js').TearOffGesture} gesture
 * @property {number} stack             films left
 * @property {number} events            VISOR_EVENTS bits of this update
 * @property {Float32Array} drops       MAX_DROPS × DROP_STRIDE
 * @property {number} dropCount
 * @property {boolean} dropsChanged
 * @property {number} dropCap           the bead cap in force
 * @property {number} mist
 * @property {number} fog
 * @property {number} tint              0 clear … 1 smoke
 * @property {boolean} enabled          visor effects on (setEnabled)
 * @property {number} time              live seconds on the visor's 1/120 s clock (frozen in replay)
 */

/**
 * v_c(r): the car speed at which the airflow starts to move a bead of
 * radius r (drag ∝ r² against adhesion ∝ r).
 *
 * @param {number} r Screen heights
 * @returns {number} m/s
 */
export function critSpeed(r) {
    return BEADS.critK * Math.sqrt(BEADS.critR / Math.max(r, 1e-4));
}

/**
 * @param {number} v  Car speed, m/s
 * @param {number} vc Critical speed, m/s
 * @returns {number} Screen heights per second (0 below v_c)
 */
export function slipSpeed(v, vc) {
    return v > vc ? (0.9 * (v * v - vc * vc)) / (BEADS.slipDivisor * vc) : 0;
}

/**
 * x of the airflow's stagnation point (the helmet centreline) in UV.
 *
 * @param {number} fovV   Vertical FOV, degrees
 * @param {number} aspect
 * @returns {number}
 */
export function stagnationX(fovV, aspect) {
    const tanH = Math.tan((fovV * DEG) / 2) * aspect;

    return 0.5 - 0.5 * (BEADS.stagnationTan / Math.max(tanH, 1e-3));
}

/**
 * The bead cap for a drawing path.
 *
 * @param {boolean} lowPower
 * @param {boolean} gradePath   The onboard grade draws the water
 * @param {number} renderScale
 * @returns {number}
 */
export function beadCap(lowPower, gradePath, renderScale) {
    if (lowPower) {
        return renderScale < BEADS.scaledBelow ? BEADS.capLowPowerScaled : BEADS.capLowPower;
    }

    return gradePath ? BEADS.capGrade : BEADS.capOverlay;
}

/**
 * Metres from each sample to the next busy one (visor spec F3): busy is a
 * braking zone in the bots' plan (plan[j] < plan[j−1] − 0.02) or lateral
 * load (plan[j]²·|raceCurv[j]| > 4 m/s²). Computed backwards over two laps
 * because the track is cyclic. O(n), once per track.
 *
 * @param {{count: number, spacing: number, raceCurv: ArrayLike<number>}} track
 * @param {ArrayLike<number>} planSpeeds speedPlanFor(track, 1)
 * @returns {Float32Array}
 */
export function buildCalmAhead(track, planSpeeds) {
    const count = track.count;
    const spacing = track.spacing;
    const calm = new Float32Array(count);
    if (!(count > 0) || !planSpeeds || planSpeeds.length < count) {
        return calm;
    }
    const busy = new Uint8Array(count);
    let anyBusy = false;
    for (let j = 0; j < count; j++) {
        const speed = planSpeeds[j];
        const previous = planSpeeds[(j - 1 + count) % count];
        const lateral = speed * speed * Math.abs(track.raceCurv[j]);
        if (speed < previous - CALM.brakeDrop || lateral > CALM.lateral) {
            busy[j] = 1;
            anyBusy = true;
        }
    }
    if (!anyBusy) {
        calm.fill(count * spacing);
        return calm;
    }
    let distance = Infinity;
    for (let pass = 0; pass < 2; pass++) {
        for (let i = count - 1; i >= 0; i--) {
            distance = busy[i] === 1 ? 0 : distance + spacing;
            calm[i] = distance;
        }
    }

    return calm;
}

/** Trails narrower than this (screen heights, about a texel at H = 90) are splatted bilinearly. */
const TRAIL_SPLAT_RADIUS = 0.012;

/** The clear texel [128, 128, 0, 0] (postfx WATER_TEXTURE.clear) as one 32-bit word, in this platform's byte order. */
const WATER_CLEAR_WORD = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4 ? 0x00008080 : 0x80800000;

/**
 * Per water buffer (kept only while the buffer lives): a 32-bit view for
 * clearing, and the rectangles the last call wrote (one per bead), so the
 * next call clears only those.
 *
 * @type {WeakMap<Uint8Array, {words: Uint32Array, rects: Int32Array, count: Int32Array}>}
 */
const waterState = new WeakMap();

/**
 * Rasterises the beads into the grade's water texture (visor spec F7):
 * R, G = the offset from the bead centre in bead radii (signed, 128 = 0,
 * linear inside the bead so bilinear filtering reproduces it; beyond the rim
 * clamped radially to |n| = 1, over the soft margin and 1.5 texels past it,
 * where B is 0, so a filtered lookup at the bead's edge never mixes in the
 * clear n = 0 and the lens never shows there); B = bead coverage, soft over
 * the defocus margin; A = thin-film trail coverage. Where beads overlap the
 * larger coverage wins. Streaks use the bead's stretched frame. Clears only
 * the previous call's rectangles (the whole buffer the first time it sees
 * it). Allocation-free after the first call per buffer.
 *
 * @param {Uint8Array} u8   W × H × 4, row 0 at the bottom (UV y up)
 * @param {number} W        postfx waterTextureWidth(aspect)
 * @param {number} H
 * @param {number} aspect
 * @param {VisorOutput} output
 * @returns {boolean} Whether any texel changed
 */
export function rasterizeWater(u8, W, H, aspect, output) {
    let state = waterState.get(u8);
    let changed = false;
    if (state === undefined) {
        state = {
            words: new Uint32Array(u8.buffer, u8.byteOffset, (u8.length / 4) | 0),
            rects: new Int32Array(MAX_DROPS * 4),
            count: new Int32Array(1),
        };
        waterState.set(u8, state);
        state.words.fill(WATER_CLEAR_WORD);
        changed = true;
    }
    const words = state.words;
    const rects = state.rects;
    for (let k = 0; k < state.count[0]; k++) {
        const x0 = rects[k * 4];
        const x1 = rects[k * 4 + 2];
        // Plain stores: the rectangles are a few texels wide, where fill()'s call costs more.
        for (let j = rects[k * 4 + 1]; j <= rects[k * 4 + 3]; j++) {
            const end = j * W + x1;
            for (let w = j * W + x0; w <= end; w++) {
                words[w] = WATER_CLEAR_WORD;
            }
        }
        changed = true;
    }
    state.count[0] = 0;

    const count = output ? Math.min(output.dropCount, MAX_DROPS) : 0;
    const drops = output ? output.drops : null;
    const a = aspect > 0 ? aspect : 16 / 9;
    for (let i = 0; i < count; i++) {
        const o = i * DROP_STRIDE;
        const alpha = drops[o + 7];
        if (!(alpha > 0)) {
            continue;
        }
        const x = drops[o];
        const y = drops[o + 1];
        const rx = drops[o + 2];
        const ry = drops[o + 3];
        const dirX = drops[o + 4];
        const dirY = drops[o + 5];
        const trail = drops[o + 6] > 0.5;
        if (trail && rx < TRAIL_SPLAT_RADIUS) {
            // A resting thin-film trail is under a texel across: a bilinear
            // 2×2 splat of its coverage into A is all it needs.
            const fx = x * W - 0.5;
            const fy = y * H - 0.5;
            const i0 = Math.floor(fx);
            const j0 = Math.floor(fy);
            const tx = fx - i0;
            const ty = fy - j0;
            if (i0 < -1 || i0 >= W || j0 < -1 || j0 >= H) {
                continue;
            }
            const r4 = state.count[0] * 4;
            rects[r4] = Math.max(0, i0);
            rects[r4 + 1] = Math.max(0, j0);
            rects[r4 + 2] = Math.min(W - 1, i0 + 1);
            rects[r4 + 3] = Math.min(H - 1, j0 + 1);
            state.count[0] += 1;
            for (let dj = 0; dj < 2; dj++) {
                const j = j0 + dj;
                if (j < 0 || j >= H) continue;
                const wy = dj === 0 ? 1 - ty : ty;
                for (let di = 0; di < 2; di++) {
                    const i = i0 + di;
                    if (i < 0 || i >= W) continue;
                    const byte = (alpha * wy * (di === 0 ? 1 - tx : tx) * 255 + 0.5) | 0;
                    const p = (j * W + i) * 4 + 3;
                    if (byte > u8[p]) {
                        u8[p] = byte;
                        changed = true;
                    }
                }
            }
            continue;
        }
        const m = Math.min(0.9, BEADS.margin / Math.max(ry, 1e-4));
        const lo = 1 - m;
        const hi = 1 + m;
        const hi2 = hi * hi;
        const lo2 = lo * lo;
        const invRx = 1 / rx;
        const invRy = 1 / ry;
        // A bead's n field reaches 1.5 texels past the coverage in every
        // direction (a bilinear lookup reads the diagonal neighbour too); a
        // trail writes coverage only.
        const outer = trail ? hi : hi + (1.5 * Math.max(1 / H, a / W)) / Math.min(rx, ry);
        const outer2 = outer * outer;
        // The rotated ellipse's bounding box, out to R + margin + pad (screen heights).
        const hx = Math.sqrt(rx * rx * dirX * dirX + ry * ry * dirY * dirY) * outer;
        const hy = Math.sqrt(rx * rx * dirY * dirY + ry * ry * dirX * dirX) * outer;
        const i0 = Math.max(0, Math.floor((x - hx / a) * W - 0.5));
        const i1 = Math.min(W - 1, Math.ceil((x + hx / a) * W - 0.5));
        const j0 = Math.max(0, Math.floor((y - hy) * H - 0.5));
        const j1 = Math.min(H - 1, Math.ceil((y + hy) * H - 0.5));
        if (i1 < i0 || j1 < j0) {
            continue;
        }
        const r4 = state.count[0] * 4;
        rects[r4] = i0;
        rects[r4 + 1] = j0;
        rects[r4 + 2] = i1;
        rects[r4 + 3] = j1;
        state.count[0] += 1;
        // Along a row, the bead-frame coordinates change linearly with the
        // texel; solving |n|² < outer² for the span skips the empty corners
        // of a slanted streak's box.
        const stepX = a / W;
        const stepAlong = stepX * dirX * invRx;
        const stepAcross = -stepX * dirY * invRy;
        const qa = stepAlong * stepAlong + stepAcross * stepAcross;
        const dx0 = ((i0 + 0.5) / W - x) * a;
        for (let j = j0; j <= j1; j++) {
            const dy = (j + 0.5) / H - y;
            const along0 = (dx0 * dirX + dy * dirY) * invRx;
            const across0 = (dy * dirX - dx0 * dirY) * invRy;
            const qb = 2 * (along0 * stepAlong + across0 * stepAcross);
            const qc = along0 * along0 + across0 * across0 - outer2;
            const disc = qb * qb - 4 * qa * qc;
            if (disc < 0) {
                continue;
            }
            const root = Math.sqrt(disc);
            const first = Math.max(i0, i0 + Math.ceil((-qb - root) / (2 * qa)));
            const last = Math.min(i1, i0 + Math.floor((-qb + root) / (2 * qa)));
            const row = j * W;
            let along = along0 + stepAlong * (first - i0);
            let across = across0 + stepAcross * (first - i0);
            for (let t = first; t <= last; t++, along += stepAlong, across += stepAcross) {
                const rho2 = along * along + across * across;
                if (rho2 >= outer2) {
                    continue;
                }
                // Back from the bead's frame into screen axes, |n| ≤ 1.
                const shrink = rho2 > 1 ? 1 / Math.sqrt(rho2) : 1;
                const nx = (along * dirX - across * dirY) * shrink;
                const ny = (along * dirY + across * dirX) * shrink;
                if (rho2 >= hi2) {
                    // The pad: n only, on a texel no bead covers or pads yet.
                    const p = (row + t) * 4;
                    if (u8[p + 2] === 0 && u8[p] === 128 && u8[p + 1] === 128) {
                        u8[p] = (127 * nx + 128.5) | 0;
                        u8[p + 1] = (127 * ny + 128.5) | 0;
                        changed = true;
                    }
                    continue;
                }
                let cover = alpha;
                if (rho2 > lo2) {
                    const f = (Math.sqrt(rho2) - lo) / (hi - lo);
                    cover *= 1 - f * f * (3 - 2 * f);
                }
                const byte = (cover * 255 + 0.5) | 0;
                const p = (row + t) * 4;
                if (byte === 0) {
                    if (!trail && u8[p + 2] === 0 && u8[p] === 128 && u8[p + 1] === 128) {
                        u8[p] = (127 * nx + 128.5) | 0;
                        u8[p + 1] = (127 * ny + 128.5) | 0;
                        changed = true;
                    }
                    continue;
                }
                if (trail) {
                    if (byte > u8[p + 3]) {
                        u8[p + 3] = byte;
                        changed = true;
                    }
                    continue;
                }
                if (byte <= u8[p + 2]) {
                    continue;
                }
                u8[p] = (127 * nx + 128.5) | 0;
                u8[p + 1] = (127 * ny + 128.5) | 0;
                u8[p + 2] = byte;
                changed = true;
            }
        }
    }

    return changed;
}

/**
 * The overlay's sprite area of one bead (visorOverlay.js: a quad of
 * R + margin across and R + streak + margin along), as a share of the screen.
 *
 * @param {number} r      Radius, screen heights
 * @param {number} speed  Slip speed, screen heights per second
 * @param {number} aspect
 * @returns {number}
 */
export function beadSpriteArea(r, speed, aspect) {
    const along = r + speed * BEADS.streakMaxTime * 0.5 + BEADS.margin;
    const across = r + BEADS.margin;

    return (4 * along * across) / (aspect > 0 ? aspect : 16 / 9);
}

/**
 * @param {{
 *   track?: {slug?: string, count: number, spacing: number, raceCurv: ArrayLike<number>}|null,
 *   circuit?: {slug?: string, runoff?: 'gravel'|'asphalt'|'none'}|null,
 *   lowPower?: boolean,
 *   planSpeeds?: ArrayLike<number>|null,
 *   seed?: number,
 * }} [options]
 */
export function createVisor({ track = null, circuit = null, lowPower = false, planSpeeds = null, seed } = {}) {
    const slug = track?.slug ?? circuit?.slug ?? '';
    const calmAhead = track && planSpeeds ? buildCalmAhead(track, planSpeeds) : new Float32Array(0);
    const trackCount = calmAhead.length;
    const runoff = circuit?.runoff === 'gravel' ? RUNOFF_GRAVEL : circuit?.runoff === 'asphalt' ? RUNOFF_ASPHALT : RUNOFF_NONE;

    const s = new Float64Array(SLOTS);
    // mulberry32, stepped in an Int32Array: the same sequence as random.js,
    // without a boxed closure variable. draw() leaves the number in s[RND].
    const rngState = new Int32Array(1);
    rngState[0] = (Number.isFinite(seed) ? seed : hashString(`visor:${slug}`)) | 0;
    const draw = () => {
        rngState[0] = (rngState[0] + 0x6d2b79f5) | 0;
        let t = rngState[0];
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        s[RND] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const beads = new Float64Array(MAX_DROPS * B_FIELDS);
    const emitted = new Float32Array(MAX_DROPS * DROP_STRIDE);
    const gridHead = new Int32Array(GRID_COLS * GRID_ROWS);
    const gridNext = new Int32Array(MAX_DROPS);

    // Fractional placeholders on purpose: V8 then keeps these fields as
    // in-place doubles from the first write (no boxing per frame); reset()
    // below writes the real values.
    /** @type {VisorOutput} */
    const output = {
        dust: 0.05,
        bugs: 0.5,
        grime: 0.5,
        dirt: 0.5,
        filmOffset: new Float32Array(2),
        film: 0,
        peel: -1,
        peelFilm: { dust: 0.5, bugs: 0.5, grime: 0.5, dirt: 0.5, offset: new Float32Array(2) },
        gesture: createGesture(),
        stack: TEAR_OFF_STACK,
        events: 0,
        drops: new Float32Array(MAX_DROPS * DROP_STRIDE),
        dropCount: 0,
        dropsChanged: false,
        dropCap: 0,
        mist: 0.5,
        fog: 0.5,
        tint: 0.5,
        enabled: true,
        time: 0.5,
    };
    const gesture = output.gesture;

    s[ENABLED] = 1;
    s[DENIED_FIRED] = 0;
    s[RAIN] = 0;
    s[TINT_CLEAR] = 0;
    s[TINT] = 0;

    // ── Beads ────────────────────────────────────────────────────────────
    const at = (i, field) => i * B_FIELDS + field;

    /**
     * Removes bead i keeping the others in birth order (the overlay draws
     * oldest first, so a bead it drew stays drawn). Callers that remove
     * while scanning scan backwards.
     */
    const removeBead = (i) => {
        const count = s[BEAD_COUNT];
        if (i < count - 1) {
            beads.copyWithin(i * B_FIELDS, (i + 1) * B_FIELDS, count * B_FIELDS);
        }
        s[BEAD_COUNT] = count - 1;
    };

    /**
     * Adds bead i's overlay sprite area at its current slip speed
     * (beadSpriteArea, inlined) to s[AREA_NOW]. Written through the array,
     * not returned: a returned double is boxed when the call is not inlined.
     */
    const addArea = (i) => {
        const o = i * B_FIELDS;
        const vx = beads[o + B_VX];
        const vy = beads[o + B_VY];
        const r = beads[o + B_R];
        const along = r + Math.sqrt(vx * vx + vy * vy) * BEADS.streakMaxTime * 0.5 + BEADS.margin;
        s[AREA_NOW] += (4 * along * (r + BEADS.margin)) / s[ASPECT_NOW];
    };

    /** The summed overlay area of every bead into s[AREA_NOW]. */
    const sumArea = () => {
        s[AREA_NOW] = 0;
        const count = s[BEAD_COUNT];
        for (let i = 0; i < count; i++) {
            addArea(i);
        }
    };

    /**
     * Whether a new bead of radius s[NEW_R] fits the overlay's fill budget
     * (always true on the grade path), counted with the streak it will have
     * at this speed: a drop that lands at 70 m/s slips at once. A trail rests.
     */
    const fitsArea = (trail) => {
        if (s[OVERLAY_PATH] !== 1) {
            return true;
        }
        const r = s[NEW_R];
        const v = s[SPEED_NOW];
        const vc = BEADS.critK * Math.sqrt(BEADS.critR / Math.max(r, 1e-4));
        const slip = !trail && v > vc ? (0.9 * (v * v - vc * vc)) / (BEADS.slipDivisor * vc) : 0;
        const along = r + slip * BEADS.streakMaxTime * 0.5 + BEADS.margin;
        const added = (4 * along * (r + BEADS.margin)) / s[ASPECT_NOW];

        return s[AREA_NOW] + added <= BEADS.overlayFill * BEADS.overlayHeadroom;
    };

    /** Adds a bead at (s[NEW_X], s[NEW_Y]) with radius s[NEW_R]; returns its index or -1. */
    const addBead = (trail) => {
        const i = s[BEAD_COUNT];
        if (i >= MAX_DROPS) {
            return -1;
        }
        const o = i * B_FIELDS;
        beads[o + B_X] = s[NEW_X];
        beads[o + B_Y] = s[NEW_Y];
        beads[o + B_R] = s[NEW_R];
        beads[o + B_VX] = 0;
        beads[o + B_VY] = 0;
        beads[o + B_PHASE] = 0;
        beads[o + B_SLIPPING] = 0;
        beads[o + B_TRAIL] = trail ? 1 : 0;
        beads[o + B_ALPHA] = 1;
        beads[o + B_AGE] = 0;
        beads[o + B_FADE] = -1;
        beads[o + B_TRAVEL] = 0;
        beads[o + B_DRY] = 0;
        beads[o + B_OLD] = 0;
        beads[o + B_BURST] = 0;
        s[BEAD_COUNT] = i + 1;
        if (s[OVERLAY_PATH] === 1) {
            addArea(i);
        }

        return i;
    };

    /** The oldest trail, or -1. */
    const oldestTrail = () => {
        let best = -1;
        let bestAge = -1;
        const count = s[BEAD_COUNT];
        for (let i = 0; i < count; i++) {
            const o = i * B_FIELDS;
            if (beads[o + B_TRAIL] === 1 && beads[o + B_AGE] > bestAge) {
                bestAge = beads[o + B_AGE];
                best = i;
            }
        }

        return best;
    };

    /** Whether a bead is already fading out to make room. */
    const anyFading = () => {
        const count = s[BEAD_COUNT];
        for (let i = 0; i < count; i++) {
            if (beads[i * B_FIELDS + B_FADE] >= 0) {
                return true;
            }
        }

        return false;
    };

    /** The oldest small bead that is not already fading (any bead if none is small), or -1. */
    const oldestSmall = () => {
        let best = -1;
        let bestAge = -1;
        let any = -1;
        let anyAge = -1;
        const count = s[BEAD_COUNT];
        for (let i = 0; i < count; i++) {
            const o = i * B_FIELDS;
            if (beads[o + B_FADE] >= 0) continue;
            const age = beads[o + B_AGE];
            if (age > anyAge) {
                anyAge = age;
                any = i;
            }
            if (beads[o + B_R] < BEADS.smallRadius && age > bestAge) {
                bestAge = age;
                best = i;
            }
        }

        return best >= 0 ? best : any;
    };

    /**
     * Cap in force: trims hard if the cap dropped. On the overlay path the
     * fill budget too (after a switch from the grade path): the youngest
     * beads go, the ones the overlay would not have drawn.
     */
    const enforceCap = (cap) => {
        while (s[BEAD_COUNT] > cap) {
            const i = oldestSmall();
            removeBead(i >= 0 ? i : s[BEAD_COUNT] - 1);
        }
        if (s[OVERLAY_PATH] === 1) {
            sumArea();
            while (s[AREA_NOW] > BEADS.overlayFill && s[BEAD_COUNT] > 0) {
                removeBead(s[BEAD_COUNT] - 1);
                sumArea();
            }
        }
    };

    const clearBeads = () => {
        s[BEAD_COUNT] = 0;
    };

    /** Merges touching beads (uniform grid over the screen, aspect in s[ASPECT_NOW]). */
    const mergeBeads = () => {
        const aspect = s[ASPECT_NOW];
        const count = s[BEAD_COUNT];
        if (count < 2) return;
        gridHead.fill(-1);
        const cols = Math.min(GRID_COLS, Math.max(1, Math.ceil(aspect * GRID_PER_HEIGHT)));
        for (let i = 0; i < count; i++) {
            const o = i * B_FIELDS;
            if (beads[o + B_TRAIL] === 1 || beads[o + B_FADE] >= 0) {
                gridNext[i] = -2;
                continue;
            }
            const cx = Math.min(cols - 1, Math.max(0, Math.floor(beads[o + B_X] * aspect * GRID_PER_HEIGHT)));
            const cy = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor(beads[o + B_Y] * GRID_PER_HEIGHT)));
            const cell = cy * GRID_COLS + cx;
            gridNext[i] = gridHead[cell];
            gridHead[cell] = i;
        }
        // Merge pairs into the lower index; the absorbed bead is marked (r = 0)
        // and removed after the sweep, so indices stay valid while scanning.
        for (let i = 0; i < count; i++) {
            const oi = i * B_FIELDS;
            if (gridNext[i] === -2 || beads[oi + B_R] <= 0) continue;
            const cx = Math.min(cols - 1, Math.max(0, Math.floor(beads[oi + B_X] * aspect * GRID_PER_HEIGHT)));
            const cy = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor(beads[oi + B_Y] * GRID_PER_HEIGHT)));
            for (let gy = cy - 1; gy <= cy + 1; gy++) {
                if (gy < 0 || gy >= GRID_ROWS) continue;
                for (let gx = cx - 1; gx <= cx + 1; gx++) {
                    if (gx < 0 || gx >= cols) continue;
                    let j = gridHead[gy * GRID_COLS + gx];
                    while (j >= 0) {
                        const next = gridNext[j];
                        if (j > i) {
                            const oj = j * B_FIELDS;
                            const rj = beads[oj + B_R];
                            const ri = beads[oi + B_R];
                            if (rj > 0 && ri > 0) {
                                const dx = (beads[oj + B_X] - beads[oi + B_X]) * aspect;
                                const dy = beads[oj + B_Y] - beads[oi + B_Y];
                                const reach = BEADS.mergeFactor * (ri + rj);
                                if (dx * dx + dy * dy < reach * reach) {
                                    const vi = ri * ri * ri;
                                    const vj = rj * rj * rj;
                                    const w = vj / (vi + vj);
                                    beads[oi + B_X] += (beads[oj + B_X] - beads[oi + B_X]) * w;
                                    beads[oi + B_Y] += (beads[oj + B_Y] - beads[oi + B_Y]) * w;
                                    beads[oi + B_R] = Math.min(BEADS.radiusMax, Math.cbrt(vi + vj));
                                    beads[oi + B_AGE] = Math.max(beads[oi + B_AGE], beads[oj + B_AGE]);
                                    beads[oi + B_DRY] = Math.min(beads[oi + B_DRY], beads[oj + B_DRY]);
                                    beads[oi + B_ALPHA] = Math.max(beads[oi + B_ALPHA], beads[oj + B_ALPHA]);
                                    beads[oj + B_R] = 0;
                                }
                            }
                        }
                        j = next;
                    }
                }
            }
        }
        for (let i = s[BEAD_COUNT] - 1; i >= 0; i--) {
            if (beads[i * B_FIELDS + B_R] <= 0) {
                removeBead(i);
            }
        }
    };

    /**
     * One substep of the beads (rain and spray in s[RAIN_NOW], s[SPRAY_NOW]).
     *
     * @param {VisorInput} input
     * @param {number} cap
     * @param {boolean} kerbStrike
     */
    const stepBeads = (input, cap, kerbStrike) => {
        const dt = VISOR_STEP;
        const rain = s[RAIN_NOW];
        const spray = s[SPRAY_NOW];
        const aspect = input.aspect > 0 ? input.aspect : 16 / 9;
        s[ASPECT_NOW] = aspect;
        const v = input.speed > 0 ? input.speed : 0;
        const sx = s[STAG_X];
        const sy = BEADS.stagnationY;
        const peeling = s[PEEL_T] >= 0;
        const overlayPath = s[OVERLAY_PATH] === 1;
        s[SPEED_NOW] = v;
        if (overlayPath) {
            sumArea();
        }

        // The old film slides left during the peel and takes its beads with it.
        if (peeling) {
            const p = Math.min(1, s[PEEL_T] / PEEL.duration);
            const slide = -PEEL.slide * p * p;
            const delta = slide - s[PREV_SLIDE];
            s[PREV_SLIDE] = slide;
            for (let i = s[BEAD_COUNT] - 1; i >= 0; i--) {
                const o = i * B_FIELDS;
                if (beads[o + B_OLD] === 1) {
                    beads[o + B_X] += delta;
                    if (beads[o + B_X] < 0) {
                        removeBead(i);
                    }
                }
            }
        }

        for (let i = s[BEAD_COUNT] - 1; i >= 0; i--) {
            const o = i * B_FIELDS;
            beads[o + B_AGE] += dt;
            if (beads[o + B_FADE] >= 0) {
                beads[o + B_FADE] -= dt;
                beads[o + B_ALPHA] = Math.max(0, beads[o + B_FADE] / BEADS.capFade);
                if (beads[o + B_FADE] <= 0) {
                    removeBead(i);
                }
                continue;
            }
            if (beads[o + B_TRAIL] === 1) {
                beads[o + B_ALPHA] = Math.max(0, 1 - beads[o + B_AGE] / BEADS.trailLife);
                if (beads[o + B_ALPHA] <= 0) {
                    removeBead(i);
                }
                continue;
            }
            const r = beads[o + B_R];
            // critSpeed() and slipSpeed(), inlined.
            const vc = BEADS.critK * Math.sqrt(BEADS.critR / Math.max(r, 1e-4));
            const slip = v > vc ? (0.9 * (v * v - vc * vc)) / (BEADS.slipDivisor * vc) : 0;
            let speed = 0;
            let creeping = false;
            if (v >= BEADS.stickSlip * vc) {
                speed = slip;
                beads[o + B_SLIPPING] = 1;
            } else if (v > vc) {
                // Stick-slip: short slips between sticks.
                beads[o + B_PHASE] -= dt;
                if (beads[o + B_PHASE] <= 0) {
                    const slipping = beads[o + B_SLIPPING] === 1 ? 0 : 1;
                    beads[o + B_SLIPPING] = slipping;
                    draw();
                    beads[o + B_PHASE] = slipping === 1
                        ? BEADS.slipMin + (BEADS.slipMax - BEADS.slipMin) * s[RND]
                        : BEADS.stickMin + (BEADS.stickMax - BEADS.stickMin) * s[RND];
                }
                speed = beads[o + B_SLIPPING] === 1 ? slip : 0;
            } else {
                beads[o + B_SLIPPING] = 0;
                beads[o + B_PHASE] = 0;
            }
            if (speed > 0) {
                beads[o + B_BURST] = 0;
            } else {
                // A kerb strike shakes loose every bead close to its critical speed.
                if (kerbStrike && v > BEADS.kerbShare * vc) {
                    draw();
                    beads[o + B_BURST] = BEADS.slipMin + (BEADS.slipMax - BEADS.slipMin) * s[RND];
                }
                if (beads[o + B_BURST] > 0) {
                    beads[o + B_BURST] -= dt;
                    // The slip speed at stickSlip·v_c.
                    const burst = BEADS.stickSlip * vc;
                    speed = (0.9 * (burst * burst - vc * vc)) / (BEADS.slipDivisor * vc);
                }
            }
            let dirX = 0;
            let dirY = 1;
            if (speed > 0) {
                // Airflow: away from the stagnation point, turned upwards.
                let fx = (beads[o + B_X] - sx) * aspect;
                let fy = beads[o + B_Y] - sy;
                const flen = Math.sqrt(fx * fx + fy * fy);
                if (flen > 1e-6) {
                    fx /= flen;
                    fy /= flen;
                } else {
                    fx = 0;
                    fy = 1;
                }
                dirX = 0.5 * fx;
                dirY = 0.5 * fy + 0.5;
                const dlen = Math.sqrt(dirX * dirX + dirY * dirY);
                if (dlen > 1e-6) {
                    dirX /= dlen;
                    dirY /= dlen;
                } else {
                    dirX = 0;
                    dirY = 1;
                }
            } else if (v < BEADS.creepSpeed && r > BEADS.creepRadius) {
                speed = BEADS.creepRate;
                dirX = 0;
                dirY = -1;
                creeping = true;
            }
            beads[o + B_VX] = dirX * speed;
            beads[o + B_VY] = dirY * speed;
            if (speed > 0) {
                beads[o + B_X] += (dirX * speed * dt) / aspect;
                beads[o + B_Y] += dirY * speed * dt;
                beads[o + B_DRY] = 0;
                beads[o + B_ALPHA] = 1;
                if (!creeping) {
                    beads[o + B_TRAVEL] += speed * dt;
                    if (beads[o + B_TRAVEL] >= BEADS.trailEvery) {
                        beads[o + B_TRAVEL] -= BEADS.trailEvery;
                        s[NEW_X] = beads[o + B_X];
                        s[NEW_Y] = beads[o + B_Y];
                        s[NEW_R] = r * BEADS.trailRadius;
                        if (s[BEAD_COUNT] < cap * BEADS.trailShare && fitsArea(true)) {
                            const ti = addBead(true);
                            if (ti >= 0) {
                                beads[at(ti, B_OLD)] = beads[o + B_OLD];
                            }
                            beads[o + B_R] = r * Math.cbrt(1 - BEADS.trailVolume);
                        }
                    }
                }
            } else if (rain <= 0) {
                // Resting beads evaporate in the dry.
                beads[o + B_DRY] += dt / BEADS.dryTime;
                beads[o + B_ALPHA] = Math.max(0, 1 - beads[o + B_DRY]);
                if (beads[o + B_DRY] >= 1) {
                    removeBead(i);
                    continue;
                }
            }
            const x = beads[o + B_X];
            const y = beads[o + B_Y];
            const rr = beads[o + B_R];
            if (x * aspect < -rr || x * aspect > aspect + rr || y < -rr || y > 1 + rr) {
                removeBead(i);
            }
        }

        // New beads: none in the tunnel, none while the film peels off.
        if (rain > 0 && !(input.tunnel === true || input.tunnel > 0.5) && !peeling) {
            if (overlayPath) {
                // The beads moved and streaked this substep.
                sumArea();
            }
            const rate = rain * (BEADS.spawnBase + BEADS.spawnSpeed * v) * (1 + BEADS.spawnSpray * spray);
            // Poisson(rate·dt) from the private stream (Knuth; the mean is ≤ ~1 per substep).
            const limit = Math.exp(-rate * dt);
            let n = 0;
            draw();
            let product = s[RND];
            while (product > limit && n < 16) {
                n++;
                draw();
                product *= s[RND];
            }
            for (let k = 0; k < n; k++) {
                draw();
                s[NEW_X] = s[RND];
                draw();
                s[NEW_Y] = s[RND];
                draw();
                const u = s[RND];
                s[NEW_R] = BEADS.radiusMin + BEADS.radiusSpan * u * u * u;
                let room = s[BEAD_COUNT] < cap;
                if (!room) {
                    // At the cap a (faint, nearly spent) trail gives way at once.
                    const trail = oldestTrail();
                    if (trail >= 0) {
                        removeBead(trail);
                        if (overlayPath) {
                            sumArea();
                        }
                        room = true;
                    }
                }
                if (room && fitsArea(false)) {
                    addBead(false);
                } else if (!anyFading()) {
                    // Full (the cap, or the overlay's fill budget): the oldest
                    // small bead fades out to make room, one at a time, and
                    // this drop is lost.
                    const i = oldestSmall();
                    if (i >= 0) {
                        beads[i * B_FIELDS + B_FADE] = BEADS.capFade;
                    }
                }
            }
        }

        mergeBeads();
    };

    /**
     * Packs the beads into output.drops, in birth order (streaks over
     * s[FRAME_DT], at most BEADS.streakMaxTime); flags dropsChanged when
     * anything visible moved.
     */
    const packDrops = () => {
        const frameDt = Math.min(s[FRAME_DT], BEADS.streakMaxTime);
        const count = s[BEAD_COUNT];
        const drops = output.drops;
        let changed = count !== output.dropCount;
        for (let i = 0; i < count; i++) {
            const b = i * B_FIELDS;
            const o = i * DROP_STRIDE;
            const vx = beads[b + B_VX];
            const vy = beads[b + B_VY];
            const speed = Math.sqrt(vx * vx + vy * vy);
            const r = beads[b + B_R];
            drops[o] = beads[b + B_X];
            drops[o + 1] = beads[b + B_Y];
            drops[o + 2] = r + speed * frameDt * 0.5;
            drops[o + 3] = r;
            drops[o + 4] = speed > 1e-6 ? vx / speed : 0;
            drops[o + 5] = speed > 1e-6 ? vy / speed : 1;
            drops[o + 6] = beads[b + B_TRAIL];
            drops[o + 7] = beads[b + B_ALPHA];
            if (!changed) {
                for (let f = 0; f < DROP_STRIDE; f++) {
                    // The smallest change that counts, against the last
                    // emitted values so slow drift adds up until it shows: a
                    // quarter water texel for positions and sizes (screen
                    // heights; the texture is 90 texels tall), 0.02 for the
                    // unit direction (a quarter texel along a long streak),
                    // 2/255 for the 8-bit alpha. At 1e-5 a parked, rained-on
                    // visor re-rasterised and re-uploaded its 56 KB water
                    // texture on every frame. Literals on purpose (see
                    // stagnationX above).
                    const threshold = f === 7 ? 2 / 255 : f === 4 || f === 5 ? 0.02 : 1 / 360;
                    if (Math.abs(drops[o + f] - emitted[o + f]) > threshold) {
                        changed = true;
                        break;
                    }
                }
            }
        }
        if (changed) {
            for (let k = 0; k < count * DROP_STRIDE; k++) {
                emitted[k] = drops[k];
            }
        }
        output.dropCount = count;
        output.dropsChanged = changed;
    };

    // ── Films and the gesture ────────────────────────────────────────────
    const newFilmOffset = () => {
        draw();
        output.filmOffset[0] = s[RND];
        draw();
        output.filmOffset[1] = s[RND];
        s[FILM] += 1;
    };

    /** D = clamp(dust + 0.8·bugs + grime), into s[DIRT]. */
    const updateDirt = () => {
        s[DIRT] = Math.min(1, Math.max(0, s[DUST] + DIRT_RATES.bugWeight * s[BUGS] + s[GRIME]));
    };

    const startGesture = (auto) => {
        s[G_ACTIVE] = 1;
        s[G_T] = 0;
        s[G_ABORTING] = 0;
        s[G_ABORT_T] = 0;
        s[G_PEELED] = 0;
        s[G_AUTO] = auto ? 1 : 0;
        s[GATE] = 0;
        s[PENDING] = 0;
    };

    const abortGesture = () => {
        if (s[G_ACTIVE] !== 1 || s[G_ABORTING] === 1) return;
        s[G_ABORTING] = 1;
        s[G_ABORT_T] = 0;
        s[G_ABORT_DURATION] = s[G_T] < TEAR_OFF.pull ? TEAR_OFF.abortRegrip : TEAR_OFF.lateAbortRegrip;
    };

    /** The pull: the old film goes to peelFilm and slides off; a clean film with a new offset. */
    const pull = () => {
        s[G_PEELED] = 1;
        output.events |= VISOR_EVENTS.PEEL_START | VISOR_EVENTS.TUG;
        const peelFilm = output.peelFilm;
        peelFilm.dust = s[DUST];
        peelFilm.bugs = s[BUGS];
        peelFilm.grime = s[GRIME];
        updateDirt();
        peelFilm.dirt = s[DIRT];
        peelFilm.offset[0] = output.filmOffset[0];
        peelFilm.offset[1] = output.filmOffset[1];
        gesture.filmDirt = peelFilm.dirt;
        s[DUST] = 0;
        s[BUGS] = 0;
        s[GRIME] = 0;
        s[STACK] = Math.max(0, s[STACK] - 1);
        s[LAST_PULL] = s[CLOCK];
        newFilmOffset();
        s[PEEL_T] = 0;
        s[PREV_SLIDE] = 0;
        for (let i = 0; i < s[BEAD_COUNT]; i++) {
            beads[i * B_FIELDS + B_OLD] = 1;
        }
    };

    const endPeel = () => {
        s[PEEL_T] = -1;
        s[PREV_SLIDE] = 0;
        for (let i = s[BEAD_COUNT] - 1; i >= 0; i--) {
            const o = i * B_FIELDS;
            if (beads[o + B_OLD] === 1) {
                removeBead(i);
            }
        }
    };

    const cancelGesture = () => {
        s[G_ACTIVE] = 0;
        s[G_T] = 0;
        s[G_ABORTING] = 0;
        s[G_ABORT_T] = 0;
        s[G_PEELED] = 0;
        s[PENDING] = 0;
        s[REQUEST] = 0;
        s[GATE] = 0;
        if (s[PEEL_T] >= 0) {
            endPeel();
        }
        writeGesture();
    };

    const writeGesture = () => {
        gesture.active = s[G_ACTIVE] === 1;
        gesture.t = s[G_T];
        gesture.aborting = s[G_ABORTING] === 1;
        gesture.abortT = s[G_ABORT_T];
    };

    const reset = (grid = false) => {
        s[ACC] = 0;
        s[DUST] = DIRT_RATES.fresh + (grid ? DIRT_RATES.freshGrid : 0);
        s[BUGS] = 0;
        s[GRIME] = 0;
        s[STACK] = TEAR_OFF_STACK;
        s[LAST_PULL] = -Infinity;
        s[PREV_KERB] = 0;
        s[PREV_LAUNCH] = 0;
        s[STILL] = 0;
        s[MIST] = 0;
        s[FOG_LEVEL] = 0;
        s[PEEL_T] = -1;
        s[PREV_SLIDE] = 0;
        clearBeads();
        cancelGesture();
        newFilmOffset();
        gesture.filmDirt = 0;
        output.events = 0;
        s[FRAME_DT] = 0;
        writeOutput();
    };

    // ── Gates ────────────────────────────────────────────────────────────

    /** Every automatic gate (visor spec F3) at this substep. */
    const autoGatesHold = (input) => {
        const v = input.speed;
        if (s[ENABLED] !== 1 || input.onboard !== true || input.replay === true || input.launch === true
            || input.recovering === true || input.finished === true) {
            return false;
        }
        updateDirt();
        if (s[G_ACTIVE] === 1 || s[PEEL_T] >= 0 || s[STACK] < 1 || s[DIRT] < AUTO_TEAR_OFF.dirt
            || s[CLOCK] - s[LAST_PULL] < AUTO_TEAR_OFF.interval) {
            return false;
        }
        if (!(v >= AUTO_TEAR_OFF.speed) || !(input.throttle >= AUTO_TEAR_OFF.throttle) || !(input.brake <= AUTO_TEAR_OFF.brake)
            || !(Math.abs(input.gLat) <= AUTO_TEAR_OFF.gLat) || !(Math.abs(input.wheelAngle) <= AUTO_TEAR_OFF.wheel)) {
            return false;
        }
        if (input.offSurface !== null && input.offSurface !== undefined) return false;
        if (input.onKerb === true) return false;
        if (!(input.draft <= AUTO_TEAR_OFF.draft)) return false;

        // Room ahead: the calm-stretch map (a null index keeps the gate closed).
        const index = input.trackIndex;
        if (index === null || index === undefined || !(index >= 0) || index >= trackCount) {
            return false;
        }

        return calmAhead[index | 0] >= v * AUTO_TEAR_OFF.roomTime + AUTO_TEAR_OFF.roomMargin;
    };

    /**
     * On the grid: whether a gesture started now would still hold the left
     * hand at the clutch bite (plan X10). The bite only gets closer, so a
     * request refused by this can never run before lights out.
     */
    const tooLateForGrid = (input) => {
        if (input.launch !== true) {
            return false;
        }
        const eta = Number.isFinite(input.launchBiteEta) ? input.launchBiteEta : 1e9;

        return eta < TEAR_OFF.total + MANUAL_TEAR_OFF.launchMargin;
    };

    /** The manual request's gates (visor spec F6, plan X10). */
    const manualGatesHold = (input) => {
        if (input.onboard !== true || input.replay === true || s[G_ACTIVE] === 1 || s[PEEL_T] >= 0 || s[STACK] < 1) {
            return false;
        }
        if (input.launch === true) {
            // Brake and wheel do not matter on the grid; the bite does.
            return !tooLateForGrid(input);
        }

        return input.brake <= MANUAL_TEAR_OFF.brake && Math.abs(input.wheelAngle) <= MANUAL_TEAR_OFF.wheel;
    };

    /** The driver needs the hand back (visor spec F3 aborts; the manual gates while it runs). */
    const shouldAbort = (input) => {
        if (input.offSurface !== null && input.offSurface !== undefined) return true;
        if (Math.abs(input.gLat) > AUTO_TEAR_OFF.abortGLat) return true;
        if (input.launch === true) return false;
        if (s[G_AUTO] === 1) {
            return input.brake > AUTO_TEAR_OFF.abortBrake || Math.abs(input.wheelAngle) > AUTO_TEAR_OFF.abortWheel;
        }
        return input.brake > MANUAL_TEAR_OFF.brake || Math.abs(input.wheelAngle) > MANUAL_TEAR_OFF.wheel;
    };

    // ── The substep ──────────────────────────────────────────────────────
    /** One 1/120 s step (rain and spray in s[RAIN_NOW], s[SPRAY_NOW]). */
    const substep = (input, cap) => {
        const dt = VISOR_STEP;
        const rain = s[RAIN_NOW];
        const spray = s[SPRAY_NOW];
        const v = input.speed > 0 ? input.speed : 0;
        // Flags may come as booleans or as 0..1 levels (the light rig's night, the tunnel ease).
        const tunnel = input.tunnel === true || input.tunnel > 0.5;
        const night = input.night === true || input.night > 0.5;
        const replay = input.replay === true;
        const live = !replay && input.recovering !== true && input.finished !== true;
        const kerbStrike = s[FRAME_KERB] === 1;
        s[FRAME_KERB] = 0;

        if (!replay) {
            s[CLOCK] += dt;
        }

        // F1: dirt, in any live view.
        if (live) {
            const offSpeed = Math.min(DIRT_RATES.speedMax, Math.max(DIRT_RATES.speedMin, v / DIRT_RATES.speedRef));
            const off = input.offSurface;
            let dust = 0;
            if (v > DIRT_RATES.offSpeed) {
                if (off === 'gravel') {
                    dust += DIRT_RATES.gravel * offSpeed;
                } else if (off === 'grass') {
                    dust += (input.sandTerrain === true ? DIRT_RATES.sand : DIRT_RATES.grass) * offSpeed;
                } else if (off === 'asphalt') {
                    dust += DIRT_RATES.asphaltRunoff;
                } else if (off === null || off === undefined) {
                    // Wheels over the edge with the centre on track: each at a
                    // share of the rate of the surface under it, so kerb-to-
                    // asphalt run-off costs what the run-off costs.
                    const grassRate = (input.sandTerrain === true ? DIRT_RATES.sand : DIRT_RATES.grass) * offSpeed;
                    const wheels = input.wheelSurface;
                    let wheelDust = 0;
                    if (wheels !== null && wheels !== undefined && wheels.length >= 4) {
                        for (let w = 0; w < 4; w++) {
                            const code = wheels[w];
                            if (code === SURFACE_GRAVEL) {
                                wheelDust += DIRT_RATES.gravel * offSpeed;
                            } else if (code === SURFACE_GRASS) {
                                wheelDust += grassRate;
                            } else if (code === SURFACE_ASPHALT) {
                                wheelDust += DIRT_RATES.asphaltRunoff;
                            }
                        }
                    } else if (input.wheelsOff > 0) {
                        // Only a count: the circuit's run-off is the best guess.
                        const perWheel = runoff === RUNOFF_GRAVEL
                            ? DIRT_RATES.gravel * offSpeed
                            : runoff === RUNOFF_ASPHALT ? DIRT_RATES.asphaltRunoff : grassRate;
                        wheelDust = perWheel * Math.min(4, input.wheelsOff);
                    }
                    dust += wheelDust * DIRT_RATES.wheelOffShare;
                }
            }
            const dry = !(rain > 0);
            const onTrack = off === null || off === undefined;
            if (dry && onTrack && input.sandTerrain === true && v > DIRT_RATES.sandTrackSpeed) {
                dust += DIRT_RATES.sandTrack;
            }
            if (dry && input.draft > 0) {
                dust += DIRT_RATES.follow * input.draft;
            }
            s[DUST] = Math.min(1, s[DUST] + dust * dt + (kerbStrike && v > DIRT_RATES.kerbSpeed ? DIRT_RATES.kerbStrike : 0));
            if (dry && v > DIRT_RATES.bugSpeed && !tunnel) {
                const ratio = v / DIRT_RATES.bugRef;
                const nightGain = night ? DIRT_RATES.bugNight : 1;
                s[BUGS] = Math.min(1, s[BUGS] + DIRT_RATES.bugsPerMetre * v * ratio * ratio * nightGain * dt);
            }
            if (!dry && v > DIRT_RATES.grimeSpeed) {
                s[GRIME] = Math.min(1, s[GRIME] + (DIRT_RATES.grimeBase + DIRT_RATES.grimeSpray * spray) * rain * dt);
            }
        }

        // F3 / F6: the gesture (frozen in replay).
        if (!replay) {
            if (s[G_ACTIVE] === 1) {
                if (s[G_ABORTING] === 1) {
                    s[G_ABORT_T] += dt;
                    if (s[G_ABORT_T] >= s[G_ABORT_DURATION] - 1e-9) {
                        s[G_ACTIVE] = 0;
                        s[G_ABORTING] = 0;
                        s[G_ABORT_T] = 0;
                        s[G_T] = 0;
                    }
                } else {
                    // Lights out, or the driver needs the hand: back to the grip
                    // (0.18 s before the pull; after it the peel finishes and
                    // the hand regrips in 0.2 s).
                    if (s[LAUNCH_EDGE] === 1 || shouldAbort(input)) {
                        abortGesture();
                    }
                    if (s[G_ABORTING] !== 1) {
                        s[G_T] += dt;
                        if (s[G_PEELED] === 0 && s[G_T] >= TEAR_OFF.peelStart - 1e-9) {
                            pull();
                        }
                        if (s[G_T] >= TEAR_OFF.total - 1e-9) {
                            s[G_ACTIVE] = 0;
                            s[G_T] = 0;
                        }
                    }
                }
            }
            s[LAUNCH_EDGE] = 0;

            // A manual request waits up to MANUAL_TEAR_OFF.pending for its
            // gates; on the grid one too close to the bite is dropped at once.
            if (s[PENDING] > 0) {
                if (s[STACK] < 1 || s[ENABLED] !== 1 || tooLateForGrid(input)) {
                    s[PENDING] = 0;
                } else if (manualGatesHold(input)) {
                    startGesture(false);
                } else {
                    s[PENDING] = Math.max(0, s[PENDING] - dt);
                }
            }

            // The automatic tear-off: every gate held for AUTO_TEAR_OFF.hold.
            if (autoGatesHold(input)) {
                s[GATE] += dt;
                if (s[GATE] >= AUTO_TEAR_OFF.hold - 1e-9) {
                    startGesture(true);
                }
            } else {
                s[GATE] = 0;
            }
        }

        // F5: the peel on the screen.
        if (s[PEEL_T] >= 0) {
            s[PEEL_T] += dt;
        }

        // F7: beads (they keep running in replay on the replay car's speed).
        stepBeads(input, cap, kerbStrike);
        if (s[PEEL_T] >= PEEL.duration - 1e-9) {
            endPeel();
        }

        // F7 mist: eased towards rain × (0.8·spray + 0.1·v/80).
        const mistTarget = tunnel ? 0 : Math.min(BEADS.mistMax, rain * (BEADS.mistSpray * spray + (BEADS.mistSpeed * v) / 80));
        s[MIST] += (mistTarget - s[MIST]) * (1 - Math.exp(-BEADS.mistRate * dt));

        // F10 inner fog: wet and standing for 8 s; vent air clears it. Desktop only.
        if (!lowPower && !replay) {
            s[STILL] = v < FOG.stillSpeed ? s[STILL] + dt : 0;
            if (rain > 0 && s[STILL] > FOG.stillTime) {
                s[FOG_LEVEL] = Math.min(FOG.max, s[FOG_LEVEL] + FOG.rise * dt);
            } else if (v > FOG.clearSpeed || !(rain > 0)) {
                s[FOG_LEVEL] = Math.max(0, s[FOG_LEVEL] - FOG.clear * dt);
            }
        }

        // F8 tint: smoke by day in the dry, clear at night, in the wet or when set so.
        const tintTarget = !lowPower && s[TINT_CLEAR] === 0 && !night && !(rain > 0) ? 1 : 0;
        const tintStep = dt / TINT_EASE;
        s[TINT] = s[TINT] < tintTarget ? Math.min(tintTarget, s[TINT] + tintStep) : Math.max(tintTarget, s[TINT] - tintStep);
    };

    /** Copies the state into `output` (streaks over s[FRAME_DT]). */
    const writeOutput = () => {
        updateDirt();
        output.dust = s[DUST];
        output.bugs = s[BUGS];
        output.grime = s[GRIME];
        output.dirt = s[DIRT];
        output.film = s[FILM];
        output.peel = s[PEEL_T] >= 0 ? Math.min(1, s[PEEL_T] / PEEL.duration) : -1;
        output.stack = s[STACK];
        output.mist = s[MIST];
        output.fog = s[FOG_LEVEL];
        output.tint = s[TINT];
        output.enabled = s[ENABLED] === 1;
        output.time = s[CLOCK];
        writeGesture();
        packDrops();
    };

    /**
     * @param {VisorInput} input
     * @param {number} dt Frame time, s
     */
    const update = (input, dt) => {
        output.events = 0;
        s[RAIN_NOW] = Number.isFinite(input.rain) ? Math.min(1, Math.max(0, input.rain)) : s[RAIN];
        s[SPRAY_NOW] = Math.min(1, Math.max(0, Number.isFinite(input.spray) ? input.spray : input.draft > 0 ? input.draft : 0));
        const cap = beadCap(lowPower, input.gradePath === true, Number.isFinite(input.renderScale) ? input.renderScale : 1);
        output.dropCap = cap;
        // The helmet centreline on screen (stagnationX), redone only when the view changes.
        // Without a FOV: 46.7° vertical = 75° horizontal at 16:9 (the broadcast
        // default). A literal on purpose: a module constant in a conditional with
        // a loaded double makes TurboFan box the double once two visors exist.
        const fovV = input.fovV > 0 ? input.fovV : 46.7;
        const aspect = input.aspect > 0 ? input.aspect : 16 / 9;
        if (fovV !== s[STAG_FOV] || aspect !== s[STAG_ASPECT]) {
            s[STAG_FOV] = fovV;
            s[STAG_ASPECT] = aspect;
            const tanH = Math.tan((fovV * DEG) / 2) * aspect;
            s[STAG_X] = 0.5 - 0.5 * (BEADS.stagnationTan / Math.max(tanH, 1e-3));
        }

        // A request is answered at once: dropped with the visor effects off
        // (the toggle covers the film change) or outside the live cockpit
        // view (a press in chase or a replay neither spends the one DENIED
        // notice nor waits to pull a film after a switch), DENIED with no
        // film left, else it waits.
        if (s[REQUEST] === 1) {
            s[REQUEST] = 0;
            if (s[ENABLED] !== 1 || input.onboard !== true || input.replay === true) {
                s[PENDING] = 0;
            } else if (s[STACK] < 1) {
                if (s[DENIED_FIRED] === 0) {
                    s[DENIED_FIRED] = 1;
                    output.events |= VISOR_EVENTS.DENIED;
                }
            } else {
                s[PENDING] = MANUAL_TEAR_OFF.pending;
            }
        }

        const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, VISOR_MAX_DT) : 0;
        if (step > 0) {
            // Edges are sampled once per frame and applied on its first substep.
            const kerb = input.onKerb === true ? 1 : 0;
            if (kerb === 1 && s[PREV_KERB] === 0) {
                s[FRAME_KERB] = 1;
            }
            s[PREV_KERB] = kerb;
            const launch = input.launch === true ? 1 : 0;
            if (launch === 0 && s[PREV_LAUNCH] === 1) {
                // Lights out: a running gesture regrips (substep), and a
                // request still waiting from the grid, or made this very
                // frame, is dropped — both hands stay on the wheel for the
                // start (plan X10, row 37).
                s[LAUNCH_EDGE] = 1;
                s[PENDING] = 0;
                s[REQUEST] = 0;
            }
            s[PREV_LAUNCH] = launch;

            s[OVERLAY_PATH] = input.gradePath === true ? 0 : 1;
            s[ASPECT_NOW] = aspect;
            enforceCap(cap);
            s[ACC] += step;
            while (s[ACC] >= VISOR_STEP - 1e-9) {
                s[ACC] -= VISOR_STEP;
                substep(input, cap);
            }
        }
        s[FRAME_DT] = step;
        writeOutput();

        return output;
    };

    reset(false);
    output.dropsChanged = false;

    return {
        output,
        update,
        /**
         * A full stack and a clean film (dust 0.05, +0.05 on a race grid); no
         * beads, mist or fog; any gesture cancelled.
         *
         * @param {boolean} [grid]
         */
        reset,
        /** @param {number} level 0..1, the weather's rain (used when the input carries none) */
        setRain(level) {
            s[RAIN] = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
        },
        /**
         * T, gamepad Y or Game.tearOff(): answered on the next update. It
         * waits up to MANUAL_TEAR_OFF.pending s for its gates; dropped with
         * the effects off, on the grid when it would still run at the clutch
         * bite, and at lights out; DENIED (once) with no film left.
         */
        requestTearOff() {
            s[REQUEST] = s[ENABLED] === 1 ? 1 : 0;
        },
        /**
         * Snaps the hand back to the grip (replay start, reset). A film whose
         * peel had started stays used.
         */
        cancelGesture,
        /**
         * false stops the visor on screen (Game: uVisorOn, the overlay), the
         * automatic trigger and manual requests (the toggle's subtitle names
         * the film change; a gesture already running finishes); dirt and
         * beads keep accumulating, so turning it back on shows the real state.
         *
         * @param {boolean} on
         */
        setEnabled(on) {
            s[ENABLED] = on === false ? 0 : 1;
            s[GATE] = 0;
            if (s[ENABLED] !== 1) {
                s[PENDING] = 0;
                s[REQUEST] = 0;
            }
            output.enabled = s[ENABLED] === 1;
        },
        /** @param {'auto'|'clear'} mode */
        setTint(mode) {
            s[TINT_CLEAR] = mode === 'clear' ? 1 : 0;
        },
        /**
         * DEV hooks and tests (?visor=dirty|rain|fog): force the current film's
         * levels. Presentation state only.
         *
         * @param {number} dust
         * @param {number} [bugs]
         * @param {number} [grime]
         */
        forceDirt(dust, bugs = 0, grime = 0) {
            s[DUST] = Math.min(1, Math.max(0, dust));
            s[BUGS] = Math.min(1, Math.max(0, bugs));
            s[GRIME] = Math.min(1, Math.max(0, grime));
            s[FRAME_DT] = 0;
            writeOutput();
        },
        /**
         * DEV hooks and tests: puts a bead on the visor (UV, y up; radius in screen heights).
         *
         * @param {number} x
         * @param {number} y
         * @param {number} r
         * @returns {boolean}
         */
        injectDrop(x, y, r) {
            s[NEW_X] = x;
            s[NEW_Y] = y;
            s[NEW_R] = Math.min(BEADS.radiusMax, Math.max(1e-3, r));
            return addBead(false) >= 0;
        },
        /**
         * DEV hooks and tests: force the inner fog level (0..FOG.max).
         *
         * @param {number} level
         */
        forceFog(level) {
            s[FOG_LEVEL] = Math.min(FOG.max, Math.max(0, level));
        },
        /** The calm-stretch map (metres to the next busy sample), for tests and DEV logging. */
        calmAhead,
    };
}
