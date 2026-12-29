import * as THREE from 'three';

import { LIFE_OUT, LIFE_REDLINE_RPM, gridRevsInto } from './carLife.js';
import { SPRAY_TAU, createRaceWear } from './raceWear.js';
import { isRescueTier } from './renderTier.js';
import { ERS_IN, ERS_OUT, ERS_STRIDE, LAMP_STATE, resetErs, stepErs } from './ersModel.js';
import {
    LAMP_FIELD,
    LAMP_FLOATS,
    LAMP_GLOBALS,
    LAMP_HALO,
    LAMP_IN,
    LAMP_KIND,
    LAMP_OUT,
    LAMP_STRIDE,
    MAX_LAMPS,
    createLampRenderer,
    meanCoreInto,
    resetLamp,
    stepAmber,
    stepLamp,
} from './rearLights.js';

/**
 * Race life (living cockpit CHASSIS, car spec CL F3/F8): the orchestrator of
 * the car-life effects the race shows around the player.
 *
 * - The 2026 rear lights of every car (ersModel → rearLights pattern →
 *   one lamp InstancedMesh), positioned from each rig's descriptors (L3);
 *   amber mirror lights only where a car has 'mirror' lamps (the P26 car;
 *   the procedural stand-in has none).
 * - The lamp lenses of every P26 car (car wave 5, W5-4): the paint's
 *   per-car lens colours (`rig.lens`) follow the same limited core and
 *   amber level the glows draw (LENS), so a lens never disagrees with its
 *   glow, and the flash limiter, the wet base and reduced motion's steady
 *   core hold for the lens too (W5-5).
 * - F8: the target of the heat haze ahead (the nearest visible rival whose
 *   descriptor haze point is 3.5–70 m ahead and on screen), written into
 *   `hazeAhead` for the grade pass (POST, onboard only).
 * - raceWear (WEAR package: the wet veil and its fog, wheel dust, car
 *   wear), composed one line per method; it owns the atmosphere's
 *   veil (raceLife only mirrors its value).
 * - The falling rain (step 7 W7, fallingRain.js): fetched at the first wet
 *   weather, fed from the grid, live and replay frames.
 *
 * Presentation only: it reads sim, race and entries, never writes them.
 * With `visualsV2` false (lead decision L4) nothing is created and every
 * method returns at once: no mesh, veil 0, hazeAhead inactive. On the rescue
 * tier (renderTier 'R', frozen to the pre-wave programs) the lamps get an
 * inert renderer: no mesh joins the scene, so the warm-up links no lamp
 * program on a driver that already failed once; the ERS, the haze and the
 * wear's CPU paths still run (raceWear skips its own patches there).
 *
 * Per-car scalars live in one Float64Array (a stride per car), the
 * per-rival records in a Map for lookup plus a dense array for the frame
 * loop, so a frame allocates nothing.
 */

/** Cars with lamps: the player plus seven rivals. */
const MAX_CARS = 8;

// Per-car layout in the shared Float64Array.
const ERS_AT = 0;
const LAMP_AT = ERS_STRIDE;
const MISC_AT = ERS_STRIDE + LAMP_STRIDE;
const HAZE_VALID = 0;
const HAZE_U = 1;
const HAZE_V = 2;
const HAZE_RX = 3;
const HAZE_RY = 4;
const HAZE_DEPTH = 5;
const HAZE_AMP = 6;
/** Distance from the camera while a hero candidate (m), else -1. */
const HERO_DIST = 7;
/** The rear lamps' mean core (eased over LAMP_MEAN_TAU): what the wet streaks, the mist and the glow read. */
const LAMP_MEAN = 8;
/** The core and amber levels last written into the car's lens colours (LENS_UNWRITTEN after a reset). */
const LENS_CORE = 9;
const LENS_AMBER = 10;
const CAR_STRIDE = MISC_AT + 11;
/** A level no lamp reaches: the first lens write after a reset always runs. */
const LENS_UNWRITTEN = -1;

// Scalars that change every frame, in a typed array: a closure `let` boxes
// every double stored into it.
const SINCE_START = 0;
const HAZE_GATE = 1;
const HAZE_EASED = 2;
/** This frame's dt, read by the helpers (never passed: an uninlined call boxes a fractional argument). */
const FRAME_DT = 3;
/** gridRevsInto's in/out slot. */
const GRID_RPM = 4;
/** Seconds each hero seat has held its rival, and since the seats last swapped ranks. */
const HELD0 = 5;
const HELD1 = 6;
const HELD_ORDER = 7;
/** writePlume's inputs (radius at the start and end, growth per metre, deflection, the car's speed). */
const P_R0 = 8;
const P_R1 = 9;
const P_GROW = 10;
const P_THETA = 11;
const P_SPEED = 12;
/** tauInto's in/out slot. */
const TAU_AT = 13;
/** meanCoreInto's out slot. */
const MEAN_CORE = 14;
const VARS = 15;

/** Table steps per unit of ln(distance): SPRAY_TAU.count points from near to far. */
const SPRAY_TAU_STEP = (SPRAY_TAU.count - 1) / Math.log(SPRAY_TAU.far / SPRAY_TAU.near);

/** F8 heat haze behind the car ahead (CL F8). */
export const HAZE = Object.freeze({
    near: 3.5,
    far: 70,
    ndc: 1.1,
    fadeInFrom: 3.5,
    fadeInTo: 7,
    fadeOutFrom: 40,
    fadeOutTo: 70,
    /** The plume stretches out with the car's speed: × mix(1, slowDown, smoothstep(from, to, v)). */
    slowFrom: 20,
    slowTo: 80,
    slowDown: 0.55,
    wet: 0.25,
    night: 0.8,
    reducedMotion: 0.5,
    /** Heat: base + throttle share × pedal; on the grid the revs / redline. */
    heatBase: 0.35,
    heatThrottle: 0.65,
    /** Ellipse half-size (m) at the target's depth. */
    halfWidth: 0.8,
    halfHeight: 0.45,
    /** Below riseSpeed (m/s) the plume rises: centre up, taller ellipse (blended over riseBlend m/s). */
    riseSpeed: 15,
    riseBlend: 5,
    rise: 0.25,
    riseHalfHeight: 0.7,
    /** Switching target: down over switchDown s, up over switchUp s, eased with tau s. */
    switchDown: 0.12,
    switchUp: 0.2,
    tau: 0.15,
});

/**
 * Amber mirror lights (CL F3): slow on track, a while after the start; on
 * the grid while fewer than gridLitBelow start lights are on. Game's
 * #launchFrame lights the first lamp on the very first grid frame (lit =
 * floor(elapsed / interval) + 1, so 1 at arm), so the "armed, in neutral"
 * window is the first light's interval: amber until the second light (first
 * gear), then its hold and fade. The rear-lights selftest drives this through
 * Game's own lit formula, read from Game.js.
 */
export const AMBER = Object.freeze({ slowSpeed: 5.6, afterStart: 3, gridLitBelow: 2 });

/**
 * Lamp lenses (car wave 5, W5-4): a light id's lens colour is its full
 * colour × (off + (1 − off) × level), the level being the car's limited
 * core (rain light, endplates) or its amber level (mirror lights). `off`:
 * the unlit lens, a dark red / dark amber that still reads as a lamp.
 */
export const LENS = Object.freeze({ off: 0.12 });

/** Rear lamps a car may have: 1 rain, 2 endplates, 2 mirrors. */
const LAMPS_PER_CAR = 5;

/** The rain light's halo radius stays under this share of the lamp's height above the road. */
const RAIN_HALO_MOUNT_SHARE = 0.92;

/** The rescue tier's lamp renderer: no mesh, no program, nothing to free. */
const INERT_LAMPS = Object.freeze({ mesh: null, update() {}, dispose() {} });

/**
 * Heroes (ultra M11, car-ahead 0b): the nearest rivals ahead of the camera
 * and on screen (|x/z| < screen · tan(hFOV/2)) within `range` m get the
 * most detail. A newcomer takes a seat only `closer` × the incumbent's
 * distance and after the incumbent has held it `hold` s; weights ease in
 * over easeIn s and out over easeOut s, so density, haze and LOD cross-fade.
 */
export const HEROES = Object.freeze({ seats: 2, range: 150, screen: 1.1, closer: 0.85, hold: 1.0, easeIn: 0.3, easeOut: 0.5 });

/**
 * Rigid car boxes (ultra D2, §5.4): the rival's AABB (descriptors.bounds),
 * its floor raised to `floor` m and every other face pushed out by `inflate`.
 */
export const RIGID_BOX = Object.freeze({ floor: 0.01, inflate: 0.03, minEyeSpeed: 10 });

/**
 * Heat-haze plumes of the heroes (ultra M7, car-ahead §2), two per car:
 * the exhaust and the engine cover's cooling air. θ in rad before HAZE_GAIN
 * (a ×2.5 stylisation of the physical 0.3–1 mrad, owner decision O10).
 */
export const HAZE_PLUMES = Object.freeze({
    gain: 2.5,
    exhaustTheta: 1.0e-3,
    coolingTheta: 0.36e-3,
    maxDistance: 45,
    /** Noise cells: 0.08 m, never under 4 px; scrolling ≤ 20 cells/s. */
    cell: 0.08,
    cellPx: 4,
    maxScroll: 20,
    wet: 0.25,
    reducedMotion: 0.5,
});

/** Grade-view haze slots: 4 × {p0.xy, p1.xy | r0, r1, amp, dist0 | cellsAlong, cellsAcross, scroll, dist1} (§5.5). */
export const HAZE_SLOT_FLOATS = 12;
export const HAZE_SLOTS = 4;

/** Wet streak and in-scatter source record (§5.8): x, y, z, r, g, b, intensity, kind. */
export const EMITTER_FLOATS = 8;

/** Emitter kinds: 0 the rain light, 1 a floodlight, 2 a gantry light (U-ROAD), 3 an endplate (side) lamp. */
export const EMITTER_KIND = Object.freeze({ RAIN: 0, FLOOD: 1, GANTRY: 2, SIDE: 3 });

/**
 * The lamps' mean: the pattern's mean core (rearLights meanCoreInto),
 * eased over this (s) when the pattern or the wet base changes. The streaks,
 * the mist and the glow get it alone (photosensitivity: nothing large
 * flashes).
 */
export const LAMP_MEAN_TAU = 0.3;

/**
 * The red the lit rear lamps lay on the wet road (linear; step 7 W7): about
 * as bright as the lamps' own (4, 0.25, 0.12), but with more green and blue
 * in it. On a road darker than about 75 of 255 that one can be over 0.8 red
 * of the sum, which the flash meter reads as saturated red; this one stays
 * under it on every road of 20 of 255 or more, in the composer and straight
 * to the canvas.
 */
export const SMEAR_RED = Object.freeze([2.9, 0.72, 0.48]);

/** The spray veil's plume top H_p (m), for the grade's height cap (ultra 6.3, O10). */
export const SPRAY_TOP = 3;

/** The red glow in spray (ultra 6.3): its radius at the lamp (m), grown by the optical depth. */
export const SPRAY_GLOW = Object.freeze({ radius: 0.35, growth: 3, lights: 2 });

/**
 * @typedef {object} RaceLifeContext  One reused object Game fills (plan §4.9)
 * @property {object|null} race
 * @property {object} sim  The player's sim (read only)
 * @property {object} state  sim.state
 * @property {THREE.Camera} camera
 * @property {number} lit  Start lights on (grid)
 * @property {number} elapsed  Launch time (grid, s)
 * @property {boolean} racing  The player drives a live session (race after lights-out, or a solo lap)
 * @property {boolean} reducedMotion
 * @property {number} motionScale
 * @property {boolean} onboard  The cockpit view is up (Game's halo visible): the player's lamps are skipped
 * @property {boolean} night
 * @property {boolean} wet
 * @property {number} cutSerial  Changes on every replay cut or seek
 * @property {number} [viewportHeight]  The drawing buffer's height in pixels (renderScale and DPR
 *   included; Game: renderer.domElement.height): the haze plumes' 4 px noise-cell floor. 1080 when unset.
 */

/**
 * @param {{scene: THREE.Object3D, track?: object, circuit?: object, particles?: object, atmosphere?: object|null,
 *   lowPower?: boolean, quality?: object, renderTier?: object|string|null, visualsV2?: boolean,
 *   createRaceWear?: ((options: object) => object)|null}} options
 *   The same options go to raceWear. renderTier / quality: the tier at
 *   creation ('R' gets no lamp mesh). createRaceWear: tests only (a stub, or
 *   null to run without wear); Game leaves it out.
 */
export function createRaceLife(options) {
    const hazeAhead = { active: false, uv: new Float32Array(2), radii: new Float32Array(2), amp: 0, depth: 0 };
    const playerErs = { state: LAMP_STATE.NONE, powerKw: 0, soc: 0 };
    // Ultra U2 outputs (§5.4, 5.5, 5.8), by the opponent index attachRival got.
    const heroes = { rank: new Int8Array(MAX_CARS).fill(-1), weight: new Float32Array(MAX_CARS) };
    const rigidCars = { count: 0, boxFromWorld: new Float32Array(MAX_CARS * 16), rigidity: new Float32Array(MAX_CARS), rect: new Float32Array(MAX_CARS * 4) };
    const hazeSlots = new Float32Array(HAZE_SLOTS * HAZE_SLOT_FLOATS);
    const hazeBox = new Float32Array(4);
    const sprayGlow = new Float32Array(SPRAY_GLOW.lights * 4);
    const noop = () => {};
    if (options.visualsV2 !== true) {
        return {
            enabled: false,
            hazeAhead,
            playerErs,
            heroes,
            rigidCars,
            hazeSlots,
            hazeBox,
            sprayGlow,
            sprayTau: new Float32Array(16),
            sprayTop: SPRAY_TOP,
            sinceLaunch: -1,
            veil: 0,
            playerWheelsOff: 0,
            playerWheelSurface: null,
            forcedLampState: -1,
            attachPlayer: noop,
            attachPlayerEffects: noop,
            attachRival: noop,
            detachRival: noop,
            setWet: noop,
            setFlickerSafe: noop,
            reset: noop,
            enterReplay: noop,
            gridFrame: noop,
            frame: noop,
            replayFrame: noop,
            lampEmitters: () => 0,
            dispose: noop,
        };
    }

    const lowPower = options.lowPower === true;
    const makeWear = options.createRaceWear === undefined ? createRaceWear : options.createRaceWear;
    const wear = typeof makeWear === 'function' ? makeWear(options) : null;
    const renderer = isRescueTier(options) ? INERT_LAMPS : createLampRenderer({ scene: options.scene, lowPower });
    const buf = new Float64Array(MAX_CARS * CAR_STRIDE);
    const instances = new Float32Array(MAX_LAMPS * LAMP_FLOATS);
    const lampGlobals = new Float64Array(1);
    const scratch = new THREE.Vector3();
    const scratchAxis = new THREE.Vector3();
    const particles = options.particles ?? null;
    const sprayTau = wear && wear.sprayTau ? wear.sprayTau : new Float32Array(16);
    /** The four nearest rain lights ahead (xyz, mean core) for the mist's in-scatter (particles.setRearLights). */
    const rearLights = new Float32Array(16);
    /** Scratch for the ultra outputs: a box corner, a plume end, the camera's view-projection. */
    const corner = new THREE.Vector3();
    const plumeEnd = new THREE.Vector3();
    const viewProjection = new THREE.Matrix4();
    const boxToWorld = new THREE.Matrix4();
    /** The hero seats: race records (object refs), and a record per rank. */
    const seats = [null, null];
    let flickerSafe = false;

    // `lens`: the rig.lens last written (a rig that gains or swaps its lens is written at once).
    /** @type {{rig: object|null, base: number, lens: object|null}} */
    const player = { rig: null, base: 0, lens: null };
    /** @type {Map<object, {opp: object, rig: object, base: number, seed: number, hero: number, lens: object|null}>} */
    const byOpp = new Map();
    /** @type {Array<{opp: object, rig: object, base: number, seed: number, hero: number, lens: object|null}>} */
    const rivals = [];
    const freeSlots = [];
    for (let slot = MAX_CARS - 1; slot >= 1; slot--) {
        freeSlots.push(slot * CAR_STRIDE);
    }
    resetCar(0);

    const vars = new Float64Array(VARS);
    let wet = false;
    let replay = false;
    let lastCut = 0;
    /** The last frame's view: the player's lamps are not the streaks' onboard. */
    let lastOnboard = false;
    /** The last frame's eye: a rear lamp lights the wet road only for one behind it. */
    let lastEye = new THREE.Vector3();
    let disposed = false;
    // F8 target: a rival index (the gate and the eased amplitude are in vars).
    let hazeCurrent = -1;

    const api = {
        enabled: true,
        hazeAhead,
        playerErs,
        /**
         * Ultra M11: rank (0, 1, or -1) and eased weight (0..1) per opponent
         * index (attachRival's `index`). Filled on live and grid frames;
         * all -1 / 0 in replay.
         */
        heroes,
        /**
         * Ultra D2 (§5.4): the on-screen rivals' body boxes, onboard only:
         * `boxFromWorld` (column-major, world → the unit box [-1, 1]³),
         * `rigidity` 1 − |Δv| / max(v_eye, 10), `rect` the box's UV rect
         * (u0, v0, u1, v1). count 0 elsewhere.
         */
        rigidCars,
        /** Ultra M7 (§5.5): the heroes' exhaust and cooling plumes, onboard only; amp 0 = unused. */
        hazeSlots,
        /** The plumes' union in UV (u0, v0, u1, v1); all 0 without a plume. */
        hazeBox,
        /** Ultra 6.3: τ at 16 log-spaced distances 1.5–150 m (raceWear), 0 when dry. */
        sprayTau,
        sprayTop: SPRAY_TOP,
        /** Ultra 6.3: 2 × {u, v, intensity, width} (width in UV-y), the heroes' rain lights in the spray. */
        sprayGlow,
        /**
         * Seconds since the player's last launch edge (carLife), -1 before
         * any (plan §4.9's `launchEdge`: an elapsed time, so a consumer such
         * as a clutch-paddle release needs no clock of its own).
         */
        sinceLaunch: -1,
        veil: 0,
        playerWheelsOff: 0,
        /**
         * The player's surface code per wheel (fl, fr, rl, rr; surfaceRule
         * SURFACE = visor.js WHEEL_SURFACE), read-only: the visor's per-wheel
         * dust. Null without raceWear.
         */
        playerWheelSurface: wear ? wear.wheelSurface : null,
        /**
         * DEV only (devFx.js ?fx=ers-single|ers-double|ers-fast): a LAMP_STATE
         * every car's rear lamps show instead of their ERS model's, or -1
         * (always in production). The ERS model still steps.
         */
        forcedLampState: -1,
        /** The lamp mesh (tests, warm-up); null on the rescue tier. */
        lampMesh: renderer.mesh,
        /** The falling rain (fallingRain.js) once its chunk is here, else null. */
        rain: null,
        /** Settles once the first wet weather's rain is built, or its download failed (never rejects); null before. */
        rainReady: null,

        /**
         * The player's lamps and ERS (Game row 4, as soon as the rig exists,
         * GLB or not). The rig object persists through attachCarModel and
         * its descriptors are read every frame, so the lamps follow the GLB
         * when it lands. Attaching the same rig again keeps its state.
         * The rig's lens (once it has one) takes its lamps' level at once,
         * before any frame draws it.
         *
         * @param {object} rig  The player's CarRig
         */
        attachPlayer(rig) {
            if (player.rig !== rig) {
                player.rig = rig;
                resetCar(player.base);
            }
            writeLens(player);
        },

        /**
         * raceWear for the player (Game row 5, in the GLB .then after
         * createCarEffects: its patches go after the dirt patch). Attaches
         * the player too when attachPlayer has not run.
         *
         * @param {object} rig  The player's CarRig
         * @param {object|null} [carEffects]
         */
        attachPlayerEffects(rig, carEffects = null) {
            api.attachPlayer(rig);
            wear?.attachPlayer(rig, carEffects);
        },

        /**
         * @param {object} opp  A race entry with its rig (Game's opponents)
         * @param {number} index  The opponent's index: the seed of its grid revs (carLife gridRevs, as Game uses it)
         */
        attachRival(opp, index) {
            if (!byOpp.has(opp) && freeSlots.length > 0) {
                // hero: the index into `heroes` (-1: out of its range, never a hero).
                const hero = (index | 0) >= 0 && (index | 0) < MAX_CARS ? index | 0 : -1;
                const record = { opp, rig: opp.rig, base: freeSlots.pop(), seed: index | 0, hero, lens: null };
                resetCar(record.base);
                byOpp.set(opp, record);
                rivals.push(record);
            }
            const attached = byOpp.get(opp);
            if (attached !== undefined) {
                writeLens(attached);
            }
            wear?.attachRival(opp, index);
        },

        /** @param {object} opp */
        detachRival(opp) {
            const record = byOpp.get(opp);
            if (record) {
                byOpp.delete(opp);
                rivals.splice(rivals.indexOf(record), 1);
                freeSlots.push(record.base);
                hazeCurrent = -1;
                vars[HAZE_GATE] = 0;
                for (let s = 0; s < HEROES.seats; s++) {
                    if (seats[s] === record) {
                        seats[s] = null;
                    }
                }
                if (record.hero >= 0) {
                    heroes.rank[record.hero] = -1;
                    heroes.weight[record.hero] = 0;
                }
            }
            wear?.detachRival(opp);
        },

        /** @param {boolean} value  Rain lights on; the first time, the falling rain is fetched (never on the rescue tier) */
        setWet(value) {
            wet = value === true || value > 0;
            wear?.setWet(value);
            if (wet && api.rainReady === null && renderer.mesh !== null) {
                api.rainReady = import('./fallingRain.js').then(({ createFallingRain }) => {
                    if (!disposed) {
                        api.rain = createFallingRain(options);
                    }
                }).catch(noop);
            }
        },

        /**
         * „Без мигащи ефекти" (D10): the ERS lamps (core, halo, lenses) hold
         * reduced motion's steady level, and no rain falls. The toggle promises
         * no flashing: the pulsing lamps were the most visible flashing left
         * with it on (step 6).
         *
         * @param {boolean} value
         */
        setFlickerSafe(value) {
            flickerSafe = value === true;
        },

        /**
         * The wet streak sources of the cars' lit rear lamps (§5.8), one
         * EMITTER_FLOATS record each: the ground under the lamp, SMEAR_RED,
         * the lamp's intensity (its mean core, never the pattern) and its kind
         * (RAIN or SIDE).
         * Only in the wet, visible cars only, the player's skipped onboard,
         * and only for an eye the lamp shines at.
         *
         * @param {Float32Array} out  EMITTER_FLOATS per record
         * @param {number} [max]  Records that fit (default: out's length)
         * @returns {number} Records written
         */
        lampEmitters(out, max = (out.length / EMITTER_FLOATS) | 0) {
            if (!wet) {
                return 0;
            }
            let count = 0;
            if (player.rig !== null && !lastOnboard) {
                count = emitterRecords(player.rig, player.base, out, count, max);
            }
            // In replay only the player's lamps run (replayFrame).
            for (let i = 0; i < rivals.length && count < max && !replay; i++) {
                count = emitterRecords(rivals[i].rig, rivals[i].base, out, count, max);
            }
            return count;
        },

        /** A new session: full batteries, dark lamps and lenses, no haze, no veil. */
        reset() {
            resetCar(player.base);
            writeLens(player);
            for (let i = 0; i < rivals.length; i++) {
                resetCar(rivals[i].base);
                writeLens(rivals[i]);
            }
            clearHaze();
            clearUltra(true);
            vars[SINCE_START] = 0;
            replay = false;
            api.veil = 0;
            api.sinceLaunch = -1;
            lampGlobals[LAMP_GLOBALS.VEIL] = 0;
            renderer.update(instances, 0, lampGlobals);
            wear?.reset();
        },

        /** Replay: the veil (raceWear clears the fog) and the haze go to 0 at once; only the player's lamps run (replayFrame). */
        enterReplay() {
            replay = true;
            clearHaze();
            clearUltra(true);
            api.veil = 0;
            wear?.enterReplay();
        },

        /**
         * The start procedure (Game #launchFrame, after the rigs' updateCarRig
         * and chaseCamera.holdParked, so the haze projects with this frame's
         * camera): not racing yet, the amber lights on through the first start
         * light's interval (AMBER.gridLitBelow), the rivals' haze from their revs.
         *
         * @param {number} dt
         * @param {RaceLifeContext} ctx
         */
        gridFrame(dt, ctx) {
            replay = false;
            vars[SINCE_START] = 0;
            vars[FRAME_DT] = dt;
            const amber = ctx.lit < AMBER.gridLitBelow;
            const reducedMotion = ctx.reducedMotion === true;
            if (player.rig !== null) {
                parked(player.base);
                stepCar(player.base, amber, reducedMotion);
                writeLens(player);
            }
            for (let i = 0; i < rivals.length; i++) {
                parked(rivals[i].base);
                stepCar(rivals[i].base, amber, reducedMotion);
                writeLens(rivals[i]);
            }
            updateHaze(ctx, true);
            updateUltra(ctx, true);
            drawLamps(ctx, false);
            stepRain(ctx, null);
        },

        /**
         * A live frame (Game #step, after the rigs and particles).
         *
         * @param {number} dt
         * @param {RaceLifeContext} ctx
         */
        frame(dt, ctx) {
            replay = false;
            wear?.frame(dt, ctx);
            api.veil = wear ? wear.veil : 0;
            api.playerWheelsOff = wear ? wear.wheelsOff : 0;
            const racing = ctx.racing === true;
            vars[FRAME_DT] = dt;
            vars[SINCE_START] = racing ? vars[SINCE_START] + dt : 0;
            const started = vars[SINCE_START] >= AMBER.afterStart;
            const reducedMotion = ctx.reducedMotion === true;
            if (player.rig !== null) {
                const base = player.base;
                const state = ctx.state;
                const sim = ctx.sim;
                const recovering = sim.recovering === true;
                buf[base + ERS_IN.DT] = dt;
                buf[base + ERS_IN.SPEED] = state.vForward;
                buf[base + ERS_IN.THROTTLE] = state.throttlePedal ?? 0;
                buf[base + ERS_IN.BRAKE] = state.brakePedal ?? 0;
                buf[base + ERS_IN.OVERRIDE] = ctx.race && ctx.race.playerLaps.overtakeActive === true ? 1 : 0;
                buf[base + ERS_IN.RECOVERING] = recovering ? 1 : 0;
                buf[base + ERS_IN.PROGRESS] = sim.lastProgress ?? -1;
                buf[base + ERS_IN.RACING] = racing ? 1 : 0;
                const slow = state.vForward < AMBER.slowSpeed && state.vForward > -AMBER.slowSpeed;
                stepCar(base, recovering || (racing && started && slow), reducedMotion);
                writeLens(player);
                publishPlayer();
            }
            for (let i = 0; i < rivals.length; i++) {
                const record = rivals[i];
                const base = record.base;
                const opp = record.opp;
                const state = opp.sim.state;
                const recovering = opp.sim.recovering === true;
                const live = racing && (opp.finishTick === null || opp.finishTick === undefined);
                buf[base + ERS_IN.DT] = dt;
                buf[base + ERS_IN.SPEED] = state.vForward;
                buf[base + ERS_IN.THROTTLE] = state.throttlePedal ?? 0;
                buf[base + ERS_IN.BRAKE] = state.brakePedal ?? 0;
                buf[base + ERS_IN.OVERRIDE] = opp.overtakeActive === true ? 1 : 0;
                buf[base + ERS_IN.RECOVERING] = recovering ? 1 : 0;
                buf[base + ERS_IN.PROGRESS] = opp.sim.lastProgress ?? -1;
                buf[base + ERS_IN.RACING] = live ? 1 : 0;
                const slow = state.vForward < AMBER.slowSpeed && state.vForward > -AMBER.slowSpeed;
                stepCar(base, recovering || (live && started && slow), reducedMotion);
                writeLens(record);
            }
            updateHaze(ctx, false);
            updateUltra(ctx, false);
            drawLamps(ctx, false);
            stepRain(ctx, null);
        },

        /**
         * A replay frame (Game #replayFrame): the player's lamps and lens
         * from the replay car; its ERS restarts on a cut or seek. The lamps
         * run on through a cut (car wave 5, photosensitivity): a reset there
         * forgot the flashes just before it and faded the wet base in from
         * dark, a 4th flash within 1 s. The rivals are hidden in replay:
         * their lenses keep their last live level.
         *
         * @param {number} dt
         * @param {object} car  tvDirector's car (ReplayOut)
         * @param {RaceLifeContext} ctx
         */
        replayFrame(dt, car, ctx) {
            replay = true;
            // The lamps' mean eases on it: without it a replay from a fresh load kept the mean at 0, and
            // the wet road under the rain light stayed grey.
            vars[FRAME_DT] = dt;
            stepRain(ctx, car);
            if (player.rig === null) {
                return;
            }
            const cut = ctx.cutSerial | 0;
            if (cut !== lastCut || dt >= 0.25) {
                lastCut = cut;
                resetErs(buf, player.base + ERS_AT);
            }
            const base = player.base;
            buf[base + ERS_IN.DT] = dt;
            buf[base + ERS_IN.SPEED] = car.vForward;
            buf[base + ERS_IN.THROTTLE] = car.throttle;
            buf[base + ERS_IN.BRAKE] = car.brake;
            buf[base + ERS_IN.OVERRIDE] = 0;
            buf[base + ERS_IN.RECOVERING] = 0;
            buf[base + ERS_IN.PROGRESS] = car.lastProgress ?? -1;
            buf[base + ERS_IN.RACING] = 1;
            stepCar(base, false, ctx.reducedMotion === true);
            writeLens(player);
            publishPlayer();
            lastOnboard = ctx.onboard === true;
            lastEye = ctx.camera.position;
            // The replay emits the player's particles too: its plank chips and droplets
            // show from the TV cameras (a stale onboard flag from the race hid them).
            particles?.setOnboard?.(lastOnboard);
            easeLampMean(base);
            clearUltra(false);
            drawLamps(ctx, true);
        },

        dispose() {
            disposed = true;
            renderer.dispose();
            wear?.dispose();
            api.rain?.dispose();
            api.rain = null;
            byOpp.clear();
            rivals.length = 0;
            player.rig = null;
        },
    };

    return api;

    function resetCar(base) {
        resetErs(buf, base + ERS_AT);
        resetLamp(buf, base + LAMP_AT);
        for (let i = 0; i < CAR_STRIDE - MISC_AT; i++) {
            buf[base + MISC_AT + i] = 0;
        }
        buf[base + MISC_AT + LENS_CORE] = LENS_UNWRITTEN;
        buf[base + MISC_AT + LENS_AMBER] = LENS_UNWRITTEN;
    }

    /** A car standing on the grid: not racing, no pedals. */
    function parked(base) {
        buf[base + ERS_IN.DT] = vars[FRAME_DT];
        buf[base + ERS_IN.SPEED] = 0;
        buf[base + ERS_IN.THROTTLE] = 0;
        buf[base + ERS_IN.BRAKE] = 0;
        buf[base + ERS_IN.OVERRIDE] = 0;
        buf[base + ERS_IN.RECOVERING] = 0;
        buf[base + ERS_IN.PROGRESS] = -1;
        buf[base + ERS_IN.RACING] = 0;
    }

    /** The falling rain, over vars[FRAME_DT]: hidden when dry, under flicker-safe and with reduced motion. */
    function stepRain(ctx, car) {
        const rain = api.rain;
        if (rain !== null) {
            rain.state[0] = vars[FRAME_DT];
            rain.update(ctx, wet && !flickerSafe && ctx.reducedMotion !== true, car);
        }
    }

    /** One car's ERS, lamp pattern and amber lights from its ERS_IN slots (ERS_AT is 0); flicker-safe steadies the lamps as reduced motion does. */
    function stepCar(base, amber, reducedMotion) {
        const modelled = stepErs(buf, base + ERS_AT);
        const state = api.forcedLampState >= 0 ? api.forcedLampState : modelled;
        buf[base + LAMP_AT + LAMP_IN.DT] = buf[base + ERS_AT + ERS_IN.DT];
        stepLamp(buf, base + LAMP_AT, state, reducedMotion || flickerSafe, wet);
        stepAmber(buf, base + LAMP_AT, amber);
    }

    /**
     * W5-4: a car's lens colours from its lamp machine (after stepCar):
     * each of its descriptors' lamps (index = the lamp's light id) gets
     * full × (LENS.off + (1 − LENS.off) × level), level = the limited CORE
     * for the rain light and the endplates, AMBER for the mirror lights.
     * Nothing for a car without a rig (attachPlayer(null)) or a rig without a
     * lens (the procedural car, older rigs), and nothing while the lens and
     * both levels are the ones last written. The car record is the only
     * argument (an object: nothing boxes on the way in).
     *
     * @param {{rig: object|null, base: number, lens: object|null}} car  `player` or a rival record
     */
    function writeLens(car) {
        const rig = car.rig;
        if (rig === null) {
            return;
        }
        const lens = rig.lens;
        const descriptors = rig.descriptors;
        if (lens === null || lens === undefined || !descriptors) {
            return;
        }
        const lampBase = car.base + LAMP_AT;
        const misc = car.base + MISC_AT;
        const core = buf[lampBase + LAMP_OUT.CORE];
        const amber = buf[lampBase + LAMP_OUT.AMBER];
        if (lens === car.lens && core === buf[misc + LENS_CORE] && amber === buf[misc + LENS_AMBER]) {
            return;
        }
        car.lens = lens;
        buf[misc + LENS_CORE] = core;
        buf[misc + LENS_AMBER] = amber;
        const colours = lens.colours;
        const full = lens.full;
        const lamps = descriptors.lamps;
        for (let k = 0; k < lamps.length; k++) {
            const lamp = lamps[k];
            const at = lamp.id * 3;
            if (at < 0 || at + 2 >= colours.length) {
                continue;
            }
            const level = lamp.kind === 'mirror' ? amber : core;
            const gain = LENS.off + (1 - LENS.off) * level;
            colours[at] = full[at] * gain;
            colours[at + 1] = full[at + 1] * gain;
            colours[at + 2] = full[at + 2] * gain;
        }
    }

    function publishPlayer() {
        playerErs.state = buf[player.base + ERS_AT + ERS_OUT.STATE];
        playerErs.powerKw = buf[player.base + ERS_AT + ERS_OUT.POWER];
        playerErs.soc = buf[player.base + ERS_AT + ERS_OUT.SOC];
        const lifeState = player.rig._dyn ? player.rig._dyn.lifeState : null;
        api.sinceLaunch = lifeState ? lifeState[LIFE_OUT.SINCE_LAUNCH] : -1;
    }

    function clearHaze() {
        hazeCurrent = -1;
        vars[HAZE_GATE] = 0;
        vars[HAZE_EASED] = 0;
        hazeAhead.active = false;
        hazeAhead.amp = 0;
    }

    /**
     * F8: projects every visible rival's haze point, picks the nearest in
     * range and on screen, and eases the amplitude through target switches.
     */
    function updateHaze(ctx, grid) {
        const dt = vars[FRAME_DT];
        const camera = ctx.camera;
        if (lowPower || ctx.onboard !== true || !camera || replay) {
            clearHaze();
            return;
        }
        camera.updateWorldMatrix(true, false);
        const projection = camera.projectionMatrix.elements;
        let candidate = -1;
        let nearest = Infinity;
        for (let i = 0; i < rivals.length; i++) {
            const record = rivals[i];
            const base = record.base + MISC_AT;
            buf[base + HAZE_VALID] = 0;
            const rig = record.rig;
            const descriptors = rig.descriptors;
            if (!rig.root.visible || !descriptors || record.opp.sim.recovering === true) {
                continue;
            }
            const state = record.opp.sim.state;
            const speed = state.vForward < 0 ? -state.vForward : state.vForward;
            // Below riseSpeed the plume rises (smoothstep, inlined: see FRAME_DT).
            let rise = (speed - HAZE.riseSpeed + HAZE.riseBlend) / HAZE.riseBlend;
            rise = rise < 0 ? 0 : rise > 1 ? 1 : rise;
            rise = 1 - rise * rise * (3 - 2 * rise);
            rig.body.updateWorldMatrix(true, false);
            pointInto(scratch, descriptors.hazePoint).applyMatrix4(rig.body.matrixWorld);
            scratch.y += HAZE.rise * rise;
            scratch.applyMatrix4(camera.matrixWorldInverse);
            const depth = -scratch.z;
            if (depth < HAZE.near || depth > HAZE.far) {
                continue;
            }
            scratch.applyMatrix4(camera.projectionMatrix);
            if (scratch.x < -HAZE.ndc || scratch.x > HAZE.ndc || scratch.y < -HAZE.ndc || scratch.y > HAZE.ndc) {
                continue;
            }
            let heat;
            if (grid) {
                vars[GRID_RPM] = ctx.elapsed;
                gridRevsInto(vars, GRID_RPM, record.seed, ctx.lit);
                heat = vars[GRID_RPM] / LIFE_REDLINE_RPM;
            } else {
                heat = HAZE.heatBase + HAZE.heatThrottle * (state.throttlePedal ?? 0);
            }
            let fadeIn = (depth - HAZE.fadeInFrom) / (HAZE.fadeInTo - HAZE.fadeInFrom);
            fadeIn = fadeIn < 0 ? 0 : fadeIn > 1 ? 1 : fadeIn;
            let fadeOut = (depth - HAZE.fadeOutFrom) / (HAZE.fadeOutTo - HAZE.fadeOutFrom);
            fadeOut = fadeOut < 0 ? 0 : fadeOut > 1 ? 1 : fadeOut;
            let slow = (speed - HAZE.slowFrom) / (HAZE.slowTo - HAZE.slowFrom);
            slow = slow < 0 ? 0 : slow > 1 ? 1 : slow;
            let amp = heat * fadeIn * fadeIn * (3 - 2 * fadeIn) * (1 - fadeOut * fadeOut * (3 - 2 * fadeOut))
                * (1 + (HAZE.slowDown - 1) * slow * slow * (3 - 2 * slow));
            if (ctx.wet === true || wet) {
                amp *= HAZE.wet;
            }
            if (ctx.night === true) {
                amp *= HAZE.night;
            }
            if (ctx.reducedMotion === true) {
                amp *= HAZE.reducedMotion;
            }
            const halfHeight = HAZE.halfHeight + (HAZE.riseHalfHeight - HAZE.halfHeight) * rise;
            buf[base + HAZE_VALID] = 1;
            buf[base + HAZE_U] = scratch.x * 0.5 + 0.5;
            buf[base + HAZE_V] = scratch.y * 0.5 + 0.5;
            buf[base + HAZE_RX] = (HAZE.halfWidth * projection[0]) / (2 * depth);
            buf[base + HAZE_RY] = (halfHeight * projection[5]) / (2 * depth);
            buf[base + HAZE_DEPTH] = depth;
            buf[base + HAZE_AMP] = amp;
            if (depth < nearest) {
                nearest = depth;
                candidate = i;
            }
        }

        const valid = hazeCurrent >= 0 && hazeCurrent < rivals.length && buf[rivals[hazeCurrent].base + MISC_AT + HAZE_VALID] === 1;
        if (candidate !== hazeCurrent || !valid) {
            vars[HAZE_GATE] -= dt / HAZE.switchDown;
            if (vars[HAZE_GATE] <= 0) {
                vars[HAZE_GATE] = 0;
                hazeCurrent = candidate;
            }
        } else {
            vars[HAZE_GATE] = vars[HAZE_GATE] + dt / HAZE.switchUp < 1 ? vars[HAZE_GATE] + dt / HAZE.switchUp : 1;
        }
        const live = hazeCurrent >= 0 && hazeCurrent < rivals.length && buf[rivals[hazeCurrent].base + MISC_AT + HAZE_VALID] === 1;
        const target = live ? vars[HAZE_GATE] * buf[rivals[hazeCurrent].base + MISC_AT + HAZE_AMP] : 0;
        vars[HAZE_EASED] += (target - vars[HAZE_EASED]) * (1 - Math.exp(-dt / HAZE.tau));
        const hazeAmp = vars[HAZE_EASED];
        if (live) {
            const base = rivals[hazeCurrent].base + MISC_AT;
            hazeAhead.uv[0] = buf[base + HAZE_U];
            hazeAhead.uv[1] = buf[base + HAZE_V];
            hazeAhead.radii[0] = buf[base + HAZE_RX];
            hazeAhead.radii[1] = buf[base + HAZE_RY];
            hazeAhead.depth = buf[base + HAZE_DEPTH];
        }
        hazeAhead.amp = hazeAmp;
        hazeAhead.active = live && hazeAmp > 1e-3;
    }

    /** Every ultra output to rest: no heroes (their weights too when `weights`), no boxes, plumes or glow. */
    function clearUltra(weights) {
        seats[0] = null;
        seats[1] = null;
        heroes.rank.fill(-1);
        if (weights) {
            heroes.weight.fill(0);
        }
        rigidCars.count = 0;
        hazeSlots.fill(0);
        hazeBox.fill(0);
        sprayGlow.fill(0);
    }

    /**
     * The lamps' mean core: its pattern's mean (rearLights meanCoreInto, so
     * a flashing pattern gives a steady mean), eased over LAMP_MEAN_TAU
     * through state changes (step-once: frame paths only).
     */
    function easeLampMean(base) {
        const k = 1 - Math.exp(-vars[FRAME_DT] / LAMP_MEAN_TAU);
        meanCoreInto(buf, base + LAMP_AT, vars, MEAN_CORE);
        buf[base + MISC_AT + LAMP_MEAN] += (vars[MEAN_CORE] - buf[base + MISC_AT + LAMP_MEAN]) * k;
    }

    /**
     * The ultra outputs of a live or grid frame: heroes (and the emitters'
     * hero fields), the lamps' means, the mist's lights, and onboard on
     * desktop the rigid boxes, the haze plumes and the spray glow.
     */
    function updateUltra(ctx, grid) {
        const camera = ctx.camera;
        lastOnboard = ctx.onboard === true;
        particles?.setOnboard?.(lastOnboard);
        if (player.rig !== null) {
            easeLampMean(player.base);
        }
        for (let i = 0; i < rivals.length; i++) {
            easeLampMean(rivals[i].base);
        }
        if (!camera || replay) {
            clearUltra(true);
            return;
        }
        lastEye = camera.position;
        camera.updateWorldMatrix(true, false);
        updateHeroes(camera);
        updateRearLights(camera);
        rigidCars.count = 0;
        hazeSlots.fill(0);
        hazeBox.fill(0);
        sprayGlow.fill(0);
        if (lastOnboard && !lowPower) {
            viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            updateRigidCars(ctx);
            updateHazeSlots(ctx, grid);
            updateSprayGlow(camera);
        }
    }

    /**
     * M11: the heroes' seats with their hysteresis, then the ranks (the
     * nearer seat is rank 0, swapped with the same hysteresis) and the eased
     * weights. Every rival's emitter learns its rank and weight. Brings the
     * visible rivals' body matrices up to date for the rest of the frame.
     */
    function updateHeroes(camera) {
        const dt = vars[FRAME_DT];
        const across = HEROES.screen / camera.projectionMatrix.elements[0];
        for (let i = 0; i < rivals.length; i++) {
            const record = rivals[i];
            const base = record.base + MISC_AT;
            buf[base + HERO_DIST] = -1;
            const rig = record.rig;
            if (!rig.root.visible) {
                continue;
            }
            rig.body.updateWorldMatrix(true, false);
            if (record.opp.sim.recovering === true || record.hero < 0) {
                continue;
            }
            scratch.copy(rig.root.position).applyMatrix4(camera.matrixWorldInverse);
            const depth = -scratch.z;
            const x = scratch.x < 0 ? -scratch.x : scratch.x;
            if (depth > 0.5 && x < across * depth) {
                const distance = Math.sqrt(scratch.x * scratch.x + scratch.y * scratch.y + scratch.z * scratch.z);
                if (distance <= HEROES.range) {
                    buf[base + HERO_DIST] = distance;
                }
            }
        }
        // Seats: a rival that left the candidates frees its seat at once
        // (its weight still eases out); an empty seat takes the nearest free
        // candidate; a taken one gives way to a candidate `closer` × its
        // distance once it has held for `hold` s.
        for (let s = 0; s < HEROES.seats; s++) {
            const held = HELD0 + s;
            vars[held] += dt;
            const seated = seats[s];
            if (seated !== null && buf[seated.base + MISC_AT + HERO_DIST] < 0) {
                seats[s] = null;
            }
            let best = -1;
            for (let i = 0; i < rivals.length; i++) {
                const record = rivals[i];
                const distance = buf[record.base + MISC_AT + HERO_DIST];
                if (distance >= 0 && record !== seats[0] && record !== seats[1]
                    && (best < 0 || distance < buf[rivals[best].base + MISC_AT + HERO_DIST])) {
                    best = i;
                }
            }
            if (best >= 0 && (seats[s] === null || (vars[held] >= HEROES.hold
                && buf[rivals[best].base + MISC_AT + HERO_DIST] < HEROES.closer * buf[seats[s].base + MISC_AT + HERO_DIST]))) {
                seats[s] = rivals[best];
                vars[held] = 0;
            }
        }
        // Rank 0 is the nearer seat, swapped with the same hysteresis.
        vars[HELD_ORDER] += dt;
        if (seats[1] !== null && (seats[0] === null || (vars[HELD_ORDER] >= HEROES.hold
            && buf[seats[1].base + MISC_AT + HERO_DIST] < HEROES.closer * buf[seats[0].base + MISC_AT + HERO_DIST]))) {
            const first = seats[0];
            seats[0] = seats[1];
            seats[1] = first;
            vars[HELD1] = vars[HELD0];
            vars[HELD0] = 0;
            vars[HELD_ORDER] = 0;
        }
        for (let i = 0; i < rivals.length; i++) {
            const record = rivals[i];
            const index = record.hero;
            if (index < 0) {
                continue;
            }
            const rank = record === seats[0] ? 0 : record === seats[1] ? 1 : -1;
            heroes.rank[index] = rank;
            let weight = heroes.weight[index];
            weight = rank >= 0
                ? (weight + dt / HEROES.easeIn < 1 ? weight + dt / HEROES.easeIn : 1)
                : (weight - dt / HEROES.easeOut > 0 ? weight - dt / HEROES.easeOut : 0);
            heroes.weight[index] = weight;
            const emitter = record.opp.emitter;
            if (emitter !== null && emitter !== undefined && emitter.hero !== undefined) {
                emitter.hero[0] = weight;
                emitter.hero[1] = rank;
            }
        }
    }

    /**
     * The mist's in-scatter lights (ultra 6.2): the four rain lights nearest
     * the camera, xyz and mean core, handed to the particles; zeros when dry.
     */
    function updateRearLights(camera) {
        rearLights.fill(0);
        if (wet && particles !== null) {
            const cx = camera.position.x;
            const cz = camera.position.z;
            for (let i = 0; i < rivals.length; i++) {
                const record = rivals[i];
                const mean = buf[record.base + MISC_AT + LAMP_MEAN];
                if (!record.rig.root.visible || !(mean > 0.01)) {
                    continue;
                }
                rainLampWorld(record.rig);
                const d2 = (scratch.x - cx) * (scratch.x - cx) + (scratch.z - cz) * (scratch.z - cz);
                // Insertion by distance into four slots (w 0: empty); the farthest drops out.
                let slot = 4;
                for (let k = 3; k >= 0; k--) {
                    const at = k * 4;
                    const kx = rearLights[at] - cx;
                    const kz = rearLights[at + 2] - cz;
                    if (rearLights[at + 3] <= 0 || kx * kx + kz * kz > d2) {
                        slot = k;
                    }
                }
                if (slot < 4) {
                    for (let k = 15; k >= slot * 4 + 4; k--) {
                        rearLights[k] = rearLights[k - 4];
                    }
                    rearLights[slot * 4] = scratch.x;
                    rearLights[slot * 4 + 1] = scratch.y;
                    rearLights[slot * 4 + 2] = scratch.z;
                    rearLights[slot * 4 + 3] = mean;
                }
            }
        }
        particles?.setRearLights?.(rearLights);
    }

    /** The rig's rain light (its first 'rain' lamp, else its first) in world space → scratch; the body matrix is current. */
    function rainLampWorld(rig) {
        const lamps = lampsOf(rig);
        let position = lamps[0].position;
        for (let k = 0; k < lamps.length; k++) {
            if (lamps[k].kind === 'rain') {
                position = lamps[k].position;
                break;
            }
        }
        pointInto(scratch, position).applyMatrix4(rig.body.matrixWorld);
    }

    /** The lamps a rig shows: its descriptors' (every P26 LOD level shares the lamp positions). */
    function lampsOf(rig) {
        return rig.descriptors.lamps;
    }

    /**
     * D2 (§5.4): each visible rival's body box on screen. The body's world
     * matrix is rigid (R, t), so world → box is S⁻¹·T(−c)·[Rᵀ | −Rᵀt],
     * written out; the rect is its eight corners' UV bounds (the whole frame
     * when a corner is behind the eye).
     */
    function updateRigidCars(ctx) {
        const state = ctx.state;
        const eyeSpeed = state.vForward;
        const eyeX = eyeSpeed * Math.sin(state.heading);
        const eyeZ = eyeSpeed * Math.cos(state.heading);
        const eyeAbs = eyeSpeed < 0 ? -eyeSpeed : eyeSpeed;
        const scale = eyeAbs > RIGID_BOX.minEyeSpeed ? eyeAbs : RIGID_BOX.minEyeSpeed;
        const vp = viewProjection.elements;
        let count = 0;
        for (let i = 0; i < rivals.length && count < MAX_CARS; i++) {
            const record = rivals[i];
            const rig = record.rig;
            const bounds = rig.descriptors ? rig.descriptors.bounds : null;
            if (!rig.root.visible || !bounds) {
                continue;
            }
            const e = rig.body.matrixWorld.elements;
            // Centre and half extents in the body frame: the floor raised, the rest inflated.
            const x0 = bounds.min[0] - RIGID_BOX.inflate;
            const x1 = bounds.max[0] + RIGID_BOX.inflate;
            const y1 = bounds.max[1] + RIGID_BOX.inflate;
            const z0 = bounds.min[2] - RIGID_BOX.inflate;
            const z1 = bounds.max[2] + RIGID_BOX.inflate;
            const cx = (x0 + x1) * 0.5;
            const cy = (RIGID_BOX.floor + y1) * 0.5;
            const cz = (z0 + z1) * 0.5;
            const hx = (x1 - x0) * 0.5;
            const hy = (y1 - RIGID_BOX.floor) * 0.5;
            const hz = (z1 - z0) * 0.5;
            let u0 = 1;
            let v0 = 1;
            let u1 = 0;
            let v1 = 0;
            let front = 0;
            let behind = 0;
            for (let c = 0; c < 8; c++) {
                const bx = cx + (c & 1 ? hx : -hx);
                const by = cy + (c & 2 ? hy : -hy);
                const bz = cz + (c & 4 ? hz : -hz);
                const wx = e[0] * bx + e[4] * by + e[8] * bz + e[12];
                const wy = e[1] * bx + e[5] * by + e[9] * bz + e[13];
                const wz = e[2] * bx + e[6] * by + e[10] * bz + e[14];
                const w = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
                if (w <= 0.05) {
                    behind++;
                    continue;
                }
                const u = ((vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12]) / w) * 0.5 + 0.5;
                const v = ((vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13]) / w) * 0.5 + 0.5;
                if (front === 0) {
                    u0 = u;
                    u1 = u;
                    v0 = v;
                    v1 = v;
                }
                front++;
                u0 = u < u0 ? u : u0;
                u1 = u > u1 ? u : u1;
                v0 = v < v0 ? v : v0;
                v1 = v > v1 ? v : v1;
            }
            if (front === 0) {
                continue;
            }
            if (behind > 0) {
                u0 = 0;
                v0 = 0;
                u1 = 1;
                v1 = 1;
            }
            u0 = u0 < 0 ? 0 : u0;
            v0 = v0 < 0 ? 0 : v0;
            u1 = u1 > 1 ? 1 : u1;
            v1 = v1 > 1 ? 1 : v1;
            if (u1 <= u0 || v1 <= v0) {
                continue;
            }
            const rival = record.opp.sim.state;
            const dx = eyeX - rival.vForward * Math.sin(rival.heading);
            const dz = eyeZ - rival.vForward * Math.cos(rival.heading);
            const relative = Math.sqrt(dx * dx + dz * dz) / scale;
            rigidCars.rigidity[count] = 1 - (relative < 1 ? relative : 1);
            const m = rigidCars.boxFromWorld;
            const at = count * 16;
            const tx = e[12];
            const ty = e[13];
            const tz = e[14];
            // Row i of the rotation part is body axis i (column i of R) over its half extent.
            for (let axis = 0; axis < 3; axis++) {
                const h = axis === 0 ? hx : axis === 1 ? hy : hz;
                const c0 = axis === 0 ? cx : axis === 1 ? cy : cz;
                const rx = e[axis * 4];
                const ry = e[axis * 4 + 1];
                const rz = e[axis * 4 + 2];
                m[at + axis] = rx / h;
                m[at + 4 + axis] = ry / h;
                m[at + 8 + axis] = rz / h;
                m[at + 12 + axis] = (-(rx * tx + ry * ty + rz * tz) - c0) / h;
            }
            m[at + 3] = 0;
            m[at + 7] = 0;
            m[at + 11] = 0;
            m[at + 15] = 1;
            rigidCars.rect[count * 4] = u0;
            rigidCars.rect[count * 4 + 1] = v0;
            rigidCars.rect[count * 4 + 2] = u1;
            rigidCars.rect[count * 4 + 3] = v1;
            count++;
        }
        rigidCars.count = count;
    }

    /**
     * M7: the exhaust and cooling plumes of the two most-weighted heroes
     * (an outgoing one fades out in place), projected for the grade (§5.5),
     * and their union.
     */
    function updateHazeSlots(ctx, grid) {
        let first = null;
        let second = null;
        const weight = heroes.weight;
        for (let i = 0; i < rivals.length; i++) {
            const record = rivals[i];
            if (record.hero < 0 || !(weight[record.hero] > 0) || !record.rig.root.visible || record.opp.sim.recovering === true) {
                continue;
            }
            if (first === null || weight[record.hero] > weight[first.hero]) {
                second = first;
                first = record;
            } else if (second === null || weight[record.hero] > weight[second.hero]) {
                second = record;
            }
        }
        if (first !== null) {
            carPlumes(first, 0, ctx, grid);
        }
        if (second !== null) {
            carPlumes(second, 2, ctx, grid);
        }
        const projection = ctx.camera.projectionMatrix.elements;
        const toU = projection[0] / projection[5];
        let u0 = 1;
        let v0 = 1;
        let u1 = 0;
        let v1 = 0;
        for (let s = 0; s < HAZE_SLOTS; s++) {
            const at = s * HAZE_SLOT_FLOATS;
            if (!(hazeSlots[at + 6] > 0)) {
                continue;
            }
            const r = hazeSlots[at + 4] > hazeSlots[at + 5] ? hazeSlots[at + 4] : hazeSlots[at + 5];
            const rx = r * toU;
            for (let end = 0; end < 4; end += 2) {
                const u = hazeSlots[at + end];
                const v = hazeSlots[at + end + 1];
                u0 = u - rx < u0 ? u - rx : u0;
                u1 = u + rx > u1 ? u + rx : u1;
                v0 = v - r < v0 ? v - r : v0;
                v1 = v + r > v1 ? v + r : v1;
            }
        }
        if (u1 > u0) {
            hazeBox[0] = u0 < 0 ? 0 : u0;
            hazeBox[1] = v0 < 0 ? 0 : v0;
            hazeBox[2] = u1 > 1 ? 1 : u1;
            hazeBox[3] = v1 > 1 ? 1 : v1;
        }
    }

    /**
     * One hero's two plumes into slots `slot` and `slot + 1` (car-ahead §2):
     * s = smoothstep(0, 30, v); the exhaust from descriptors.exhaust, back
     * mix(0.35, 2.2, s) and up mix(0.9, 0.12, s), radius 0.06 → 0.06 + 0.22·L,
     * θ = gain·1 mrad·(0.45 + 0.55·throttle)·clamp(14/(v+14), 0.12, 1)·√(rpm/redline);
     * the cooling air from descriptors.coolingPoint, back mix(0.2, 1.5, s),
     * up mix(0.6, 0.1, s), radius 0.2 → 0.45, θ = gain·0.36 mrad·clamp(20/(v+20), 0.1, 1).
     * On the grid the revs are carLife's gridRevs and the pedal 0.55.
     */
    function carPlumes(record, slot, ctx, grid) {
        const rig = record.rig;
        const d = rig.descriptors;
        const state = record.opp.sim.state;
        const speed = state.vForward < 0 ? -state.vForward : state.vForward;
        let rpm = LIFE_REDLINE_RPM * 0.5;
        let throttle = 0.55;
        if (grid) {
            vars[GRID_RPM] = ctx.elapsed;
            gridRevsInto(vars, GRID_RPM, record.seed, ctx.lit);
            rpm = vars[GRID_RPM];
        } else {
            const train = record.opp.drivetrain;
            rpm = train ? train.visualRpm : rpm;
            throttle = state.throttlePedal ?? 0;
        }
        let s = speed / 30;
        s = s > 1 ? 1 : s;
        s = s * s * (3 - 2 * s);
        let gain = HAZE_PLUMES.gain * heroes.weight[record.hero];
        if (wet || ctx.wet === true) {
            gain *= HAZE_PLUMES.wet;
        }
        if (ctx.reducedMotion === true) {
            gain *= HAZE_PLUMES.reducedMotion;
        }
        let slow = 14 / (speed + 14);
        slow = slow < 0.12 ? 0.12 : slow;
        let cool = 20 / (speed + 20);
        cool = cool < 0.1 ? 0.1 : cool;
        const e = rig.body.matrixWorld.elements;
        // The car's rearward direction (body −Z) in the world.
        const bx = -e[8];
        const by = -e[9];
        const bz = -e[10];
        vars[P_SPEED] = speed;
        pointInto(scratch, d.exhaust.position).applyMatrix4(rig.body.matrixWorld);
        let back = 0.35 + (2.2 - 0.35) * s;
        let up = 0.9 + (0.12 - 0.9) * s;
        // Field stores, not set(…): an uninlined call boxes its double arguments.
        plumeEnd.x = scratch.x + bx * back;
        plumeEnd.y = scratch.y + by * back + up;
        plumeEnd.z = scratch.z + bz * back;
        vars[P_R0] = 0.06;
        vars[P_GROW] = 0.22;
        vars[P_R1] = 0;
        vars[P_THETA] = gain * HAZE_PLUMES.exhaustTheta * (0.45 + 0.55 * throttle) * slow * (rpm > 0 ? Math.sqrt(rpm / LIFE_REDLINE_RPM) : 0);
        writePlume(slot, ctx);
        pointInto(scratch, d.coolingPoint).applyMatrix4(rig.body.matrixWorld);
        back = 0.2 + (1.5 - 0.2) * s;
        up = 0.6 + (0.1 - 0.6) * s;
        plumeEnd.x = scratch.x + bx * back;
        plumeEnd.y = scratch.y + by * back + up;
        plumeEnd.z = scratch.z + bz * back;
        vars[P_R0] = 0.2;
        vars[P_GROW] = 0;
        vars[P_R1] = 0.45;
        vars[P_THETA] = gain * HAZE_PLUMES.coolingTheta * cool;
        writePlume(slot + 1, ctx);
    }

    /**
     * One plume from scratch (start) to plumeEnd into a slot, its shape in
     * the P_* vars: radius P_R0 at the start, P_R1 (or P_R0 + P_GROW·length)
     * at the end, deflection P_THETA (rad). Culled behind the eye, past
     * HAZE_PLUMES.maxDistance and off screen.
     */
    function writePlume(slot, ctx) {
        const at = slot * HAZE_SLOT_FLOATS;
        const camera = ctx.camera;
        const focalY = camera.projectionMatrix.elements[5];
        const dx = plumeEnd.x - scratch.x;
        const dy = plumeEnd.y - scratch.y;
        const dz = plumeEnd.z - scratch.z;
        const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const r0 = vars[P_R0];
        const r1 = vars[P_R1] > 0 ? vars[P_R1] : r0 + vars[P_GROW] * length;
        const theta = vars[P_THETA];
        scratch.applyMatrix4(camera.matrixWorldInverse);
        plumeEnd.applyMatrix4(camera.matrixWorldInverse);
        const dist0 = -scratch.z;
        const dist1 = -plumeEnd.z;
        if (!(theta > 0) || dist0 < 0.5 || dist1 < 0.5 || dist0 > HAZE_PLUMES.maxDistance) {
            return;
        }
        scratch.applyMatrix4(camera.projectionMatrix);
        plumeEnd.applyMatrix4(camera.projectionMatrix);
        const u0 = scratch.x * 0.5 + 0.5;
        const v0 = scratch.y * 0.5 + 0.5;
        const u1 = plumeEnd.x * 0.5 + 0.5;
        const v1 = plumeEnd.y * 0.5 + 0.5;
        const rv0 = (r0 * focalY * 0.5) / dist0;
        const rv1 = (r1 * focalY * 0.5) / dist1;
        const reach = (rv0 > rv1 ? rv0 : rv1) * 2;
        if ((u0 < -reach && u1 < -reach) || (u0 > 1 + reach && u1 > 1 + reach) || (v0 < -reach && v1 < -reach) || (v0 > 1 + reach && v1 > 1 + reach)) {
            return;
        }
        const height = ctx.viewportHeight > 0 ? ctx.viewportHeight : 1080;
        const pxCell = (HAZE_PLUMES.cellPx * (dist0 + dist1) * 0.5) / (focalY * 0.5 * height);
        const cell = pxCell > HAZE_PLUMES.cell ? pxCell : HAZE_PLUMES.cell;
        const scroll = (1 + vars[P_SPEED]) / cell;
        hazeSlots[at] = u0;
        hazeSlots[at + 1] = v0;
        hazeSlots[at + 2] = u1;
        hazeSlots[at + 3] = v1;
        hazeSlots[at + 4] = rv0;
        hazeSlots[at + 5] = rv1;
        hazeSlots[at + 6] = theta * focalY * 0.5;
        hazeSlots[at + 7] = dist0;
        hazeSlots[at + 8] = length / cell;
        hazeSlots[at + 9] = (r0 + r1) / cell;
        hazeSlots[at + 10] = scroll < HAZE_PLUMES.maxScroll ? scroll : HAZE_PLUMES.maxScroll;
        hazeSlots[at + 11] = dist1;
    }

    /**
     * Ultra 6.3: each hero's rain light seen through the spray: its UV, mean
     * core × (1 − e^(−τ(d))) × its hero weight, and a radius (UV-y) that
     * grows with τ. Steady: the mean, never the pattern.
     */
    function updateSprayGlow(camera) {
        if (!wet) {
            return;
        }
        const focalY = camera.projectionMatrix.elements[5];
        for (let s = 0; s < SPRAY_GLOW.lights; s++) {
            const record = seats[s];
            if (record === null || !record.rig.root.visible) {
                continue;
            }
            const mean = buf[record.base + MISC_AT + LAMP_MEAN];
            rainLampWorld(record.rig);
            const cx = scratch.x - camera.position.x;
            const cy = scratch.y - camera.position.y;
            const cz = scratch.z - camera.position.z;
            const distance = Math.sqrt(cx * cx + cy * cy + cz * cz);
            scratch.applyMatrix4(camera.matrixWorldInverse);
            if (-scratch.z < 0.5 || !(mean > 0)) {
                continue;
            }
            scratch.applyMatrix4(camera.projectionMatrix);
            vars[TAU_AT] = distance;
            tauInto();
            const tau = vars[TAU_AT];
            const at = s * 4;
            sprayGlow[at] = scratch.x * 0.5 + 0.5;
            sprayGlow[at + 1] = scratch.y * 0.5 + 0.5;
            sprayGlow[at + 2] = mean * (1 - Math.exp(-tau)) * heroes.weight[record.hero];
            sprayGlow[at + 3] = (SPRAY_GLOW.radius * (1 + SPRAY_GLOW.growth * tau) * focalY * 0.5) / distance;
        }
    }

    /** vars[TAU_AT]: a distance in, τ out (the table, linear in log distance, held at its ends). */
    function tauInto() {
        const position = Math.log(vars[TAU_AT] / SPRAY_TAU.near) * SPRAY_TAU_STEP;
        if (!(position > 0)) {
            vars[TAU_AT] = sprayTau[0];
        } else if (position >= SPRAY_TAU.count - 1) {
            vars[TAU_AT] = sprayTau[SPRAY_TAU.count - 1];
        } else {
            const k = position | 0;
            vars[TAU_AT] = sprayTau[k] + (sprayTau[k + 1] - sprayTau[k]) * (position - k);
        }
    }

    /**
     * One car's lit lamps as wet-streak records (the rain light RAIN, the
     * endplates SIDE), anchored on the ground under each lamp (the car's
     * road height). The lamps face back: their red on the road goes out where
     * their glow does (rearLights.js, `facing`). Without that a TV shot of an
     * approaching car had red columns on the road in front of it.
     */
    function emitterRecords(rig, base, out, count, max) {
        if (!rig.root.visible || !rig.descriptors) {
            return count;
        }
        rig.body.updateWorldMatrix(true, false);
        const e = rig.body.matrixWorld.elements;
        const lamps = lampsOf(rig);
        for (let k = 0; k < lamps.length && count < max; k++) {
            const lamp = lamps[k];
            if (lamp.kind === 'mirror') {
                continue;
            }
            pointInto(scratch, lamp.position).applyMatrix4(rig.body.matrixWorld);
            // 1 for an eye straight ahead of the lamp, -1 for one straight behind it. The red fades between
            // the glow's own edges: all of it up to -0.3, none from 0.15.
            const x = lastEye.x - scratch.x;
            const z = lastEye.z - scratch.z;
            const ahead = (e[8] * x + e[10] * z) / Math.sqrt(x * x + z * z);
            const level = buf[base + MISC_AT + LAMP_MEAN] * Math.min(1, (0.15 - ahead) / 0.45);
            if (!(level > 0.01)) {
                continue;
            }
            const at = count * EMITTER_FLOATS;
            out[at] = scratch.x;
            out[at + 1] = rig.root.position.y;
            out[at + 2] = scratch.z;
            out[at + 3] = SMEAR_RED[0];
            out[at + 4] = SMEAR_RED[1];
            out[at + 5] = SMEAR_RED[2];
            out[at + 6] = level;
            out[at + 7] = lamp.kind === 'rain' ? EMITTER_KIND.RAIN : EMITTER_KIND.SIDE;
            count++;
        }
        return count;
    }

    /** Fills the lamp instances (visible rigs only; the player's skipped onboard) and hands them to the renderer. */
    function drawLamps(ctx, playerOnly) {
        let count = 0;
        if (player.rig !== null && ctx.onboard !== true) {
            count = writeCar(player.rig, player.base, count);
        }
        if (!playerOnly) {
            for (let i = 0; i < rivals.length && count <= MAX_LAMPS - LAMPS_PER_CAR; i++) {
                count = writeCar(rivals[i].rig, rivals[i].base, count);
            }
        }
        lampGlobals[LAMP_GLOBALS.VEIL] = api.veil;
        renderer.update(instances, count, lampGlobals);
    }

    function writeCar(rig, base, count) {
        const descriptors = rig.descriptors;
        if (!rig.root.visible || !descriptors) {
            return count;
        }
        const lampBase = base + LAMP_AT;
        const core = buf[lampBase + LAMP_OUT.CORE];
        const halo = buf[lampBase + LAMP_OUT.HALO];
        const amber = buf[lampBase + LAMP_OUT.AMBER];
        if (core <= 0 && halo <= 0 && amber <= 0) {
            return count;
        }
        rig.body.updateWorldMatrix(true, false);
        const matrix = rig.body.matrixWorld;
        const lamps = lampsOf(rig);
        for (let i = 0; i < lamps.length && count < MAX_LAMPS; i++) {
            const lamp = lamps[i];
            const mirror = lamp.kind === 'mirror';
            if (mirror ? amber <= 0 : core <= 0 && halo <= 0) {
                continue;
            }
            const at = count * LAMP_FLOATS;
            pointInto(scratch, lamp.position).applyMatrix4(matrix);
            // The lens axis through the body's rotation, normalised by hand
            // (Vector3.transformDirection hands its length on as a double).
            const axis = lamp.axis;
            const e = matrix.elements;
            const ax = e[0] * axis[0] + e[4] * axis[1] + e[8] * axis[2];
            const ay = e[1] * axis[0] + e[5] * axis[1] + e[9] * axis[2];
            const az = e[2] * axis[0] + e[6] * axis[1] + e[10] * axis[2];
            const length = Math.sqrt(ax * ax + ay * ay + az * az);
            const inverse = length > 0 ? 1 / length : 0;
            scratchAxis.x = ax * inverse;
            scratchAxis.y = ay * inverse;
            scratchAxis.z = az * inverse;
            instances[at + LAMP_FIELD.POSITION] = scratch.x;
            instances[at + LAMP_FIELD.POSITION + 1] = scratch.y;
            instances[at + LAMP_FIELD.POSITION + 2] = scratch.z;
            instances[at + LAMP_FIELD.AXIS] = scratchAxis.x;
            instances[at + LAMP_FIELD.AXIS + 1] = scratchAxis.y;
            instances[at + LAMP_FIELD.AXIS + 2] = scratchAxis.z;
            instances[at + LAMP_FIELD.HALF_WIDTH] = lamp.halfSize[0];
            instances[at + LAMP_FIELD.HALF_HEIGHT] = lamp.halfSize[1];
            if (mirror) {
                instances[at + LAMP_FIELD.KIND] = LAMP_KIND.AMBER;
                instances[at + LAMP_FIELD.CORE] = amber;
                instances[at + LAMP_FIELD.HALO] = amber * 0.5;
                instances[at + LAMP_FIELD.HALO_RADIUS] = LAMP_HALO.amberRadius;
                instances[at + LAMP_FIELD.HALO_CAP] = LAMP_HALO.amberCap;
            } else {
                const rain = lamp.kind === 'rain';
                instances[at + LAMP_FIELD.KIND] = rain ? LAMP_KIND.RAIN : LAMP_KIND.ENDPLATE;
                instances[at + LAMP_FIELD.CORE] = core;
                instances[at + LAMP_FIELD.HALO] = halo;
                // Only the rain light carries the wet glow (the spray it
                // lights sits on the car's centreline); the endplates keep
                // the dry halo, so three wet halos never stack into one red
                // wash over the whole car (INT R4, Q16). The rain light's
                // halo never reaches below the road: the billboard is
                // depth-tested at the lamp's depth, so the tarmac would cut
                // it along the car's ground line (the lamp's body-space
                // height is its height above the road).
                const mount = lamp.position[1] * RAIN_HALO_MOUNT_SHARE;
                const rainRadius = buf[lampBase + LAMP_OUT.HALO_RADIUS];
                instances[at + LAMP_FIELD.HALO_RADIUS] = rain ? (mount > 0 && mount < rainRadius ? mount : rainRadius) : LAMP_HALO.dryRadius;
                instances[at + LAMP_FIELD.HALO_CAP] = rain ? buf[lampBase + LAMP_OUT.HALO_CAP] : LAMP_HALO.dryCap;
            }
            count++;
        }
        return count;
    }
}

/**
 * A descriptor point (carDescriptors Vec3) into `target` by component, never
 * three's Vector3.fromArray (F-1): fromArray also reads every Matrix4's
 * elements (setFromMatrixColumn), and once its optimised code has seen a
 * generic array V8 turns every Matrix4 in the game generic, so each double
 * store boxes. Object arguments only: nothing here boxes.
 *
 * @param {THREE.Vector3} target
 * @param {ArrayLike<number>} point
 * @returns {THREE.Vector3} target
 */
function pointInto(target, point) {
    target.x = point[0];
    target.y = point[1];
    target.z = point[2];
    return target;
}
