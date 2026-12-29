/**
 * Step 7 W5.2: the desktop-only rendering code is a lazy chunk, the room
 * (roomDesktop.js: the composer with its passes and their per-frame feed, the
 * CSM runtime, the lightweight AA and the photographed sky with its decoded
 * cache), so phones never download it.
 * This module stays static in the Game chunk with what phones and a desktop
 * without its room still run:
 *
 * - createCascadedShadows, Game's one shadow call: the inert controller on
 *   lowPower or without a room, the room's CSM runtime otherwise;
 * - chassisVelocity and setGradeFlickerSafe (postfx.js re-exports both);
 * - the room loader: one import per page, started at Game.js's module scope
 *   and settled (never rejecting) before `new Game`, because the context's
 *   MSAA, the CSM controller and the composer are all decided in the
 *   constructor. A room that failed, timed out or was not awaited starts
 *   the session at tier L (clampRoomFallbackQuality);
 * - two chunk anchors (PassBase, createVisorDirtTexture).
 *
 * No top-level await here or anywhere in the Game chunk: the room chunk
 * imports from the Game chunk, so awaiting its import while the Game chunk
 * evaluates would wait on itself.
 */

import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { VISOR_DIRT_SIZE, visorDirtData } from './visorDirt.js';

/** How long `roomReady` waits for the room before a desktop starts at tier L (ms). */
export const ROOM_TIMEOUT_MS = 10000;

/**
 * The failure beacon's `detail` for each fallback (reason chunk_load_failed,
 * recovery none): Index.vue reports Game.roomFallback with these codes.
 */
export const ROOM_FALLBACK_DETAIL = Object.freeze({ load: 'room', timeout: 'room_timeout', pending: 'room_pending' });

/**
 * One room import per loader. `start` settles once the import does or after
 * `timeoutMs`, whichever comes first, and never rejects: with null when the
 * room is there (or not wanted, on lowPower), with 'load' when the import
 * failed and with 'timeout' while it is still on its way. A room that lands
 * after the timeout serves the next Game. A failed import stays failed for
 * the page: the browser keeps a failed import() (cockpitLoadPolicy.js).
 *
 * @param {object} options
 * @param {() => Promise<object>} options.importer The room's dynamic import
 * @param {number} [options.timeoutMs]
 * @param {(callback: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(timer: unknown) => void} [options.clearTimer]
 * @param {(message: string, cause?: unknown) => void} [options.warn]
 */
export function createRoomLoader({
    importer,
    timeoutMs = ROOM_TIMEOUT_MS,
    setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (timer) => clearTimeout(timer),
    warn = (message, cause) => (cause === undefined ? console.warn(message) : console.warn(message, cause)),
} = {}) {
    // 'idle' | 'skipped' (lowPower) | 'loading' | 'ready' | 'failed'
    let status = 'idle';
    let room = null;
    let timedOut = false;
    let loading = null;
    let settled = null;

    const load = () => {
        if (loading === null) {
            status = 'loading';
            let request;
            try {
                request = Promise.resolve(importer());
            } catch (error) {
                request = Promise.reject(error);
            }
            loading = request.then((module) => {
                room = module;
                status = 'ready';
                return module;
            }, (error) => {
                status = 'failed';
                warn('The desktop room failed to load; this page runs at tier L.', error);
                throw error;
            });
        }
        return loading;
    };

    const start = ({ lowPower = false } = {}) => {
        if (lowPower && loading === null) {
            status = 'skipped';
            return Promise.resolve(null);
        }
        settled ??= new Promise((resolve) => {
            const timer = setTimer(() => {
                if (status === 'loading') {
                    timedOut = true;
                    warn(`The desktop room took longer than ${timeoutMs} ms; this Game starts at tier L.`);
                }
                resolve(status === 'failed' ? 'load' : status === 'ready' ? null : 'timeout');
            }, timeoutMs);
            load().then(() => resolve(null), () => resolve('load')).finally(() => clearTimer(timer));
        });
        return settled;
    };

    /**
     * What a Game constructed now gets, synchronously: the room, or why not.
     * A desktop Game that finds no import started (its caller never called
     * start) starts one for the next Game.
     *
     * @param {{lowPower?: boolean}} [options]
     * @returns {{room: object|null, fallback: null|'load'|'timeout'|'pending'}}
     */
    const outcome = ({ lowPower = false } = {}) => {
        if (lowPower) {
            return { room: null, fallback: null };
        }
        if (status === 'ready') {
            return { room, fallback: null };
        }
        if (status === 'failed') {
            return { room: null, fallback: 'load' };
        }
        if (status === 'idle' || status === 'skipped') {
            start();
        }
        return { room: null, fallback: timedOut ? 'timeout' : 'pending' };
    };

    return {
        load,
        start,
        outcome,
        get status() {
            return status;
        },
    };
}

let pageRoomLoader = null;
const roomLoader = () => (pageRoomLoader ??= createRoomLoader({ importer: () => import('./roomDesktop.js') }));

/**
 * The room module (roomDesktop.js), imported once per page. Rejects when the
 * chunk cannot be loaded; Game reads the result through roomDesktopOutcome.
 *
 * @returns {Promise<object>}
 */
export function loadRoomDesktop() {
    return roomLoader().load();
}

/**
 * Starts the room's import (not on lowPower) and settles before `new Game`
 * may read it: Game.js exports the result as `roomReady`, which Index.vue
 * and the lab's kit await. Never rejects.
 *
 * @param {{lowPower?: boolean}} [options]
 * @returns {Promise<null|'load'|'timeout'>}
 */
export function startRoomDesktop(options) {
    return roomLoader().start(options);
}

/**
 * @param {{lowPower?: boolean}} [options]
 * @returns {{room: object|null, fallback: null|'load'|'timeout'|'pending'}}
 */
export function roomDesktopOutcome(options) {
    return roomLoader().outcome(options);
}

/**
 * A desktop session without its room runs at tier L, whatever its preset:
 * Game.js clampAdaptiveQuality's stage 2, applied to a manual choice too.
 * Game re-applies it in setQuality, so neither the menu nor the governor can
 * ask for the composer or the CSM runtime the page does not have.
 *
 * @param {object} quality Game.quality, changed in place
 */
export function clampRoomFallbackQuality(quality) {
    quality.motionBlur = false;
    quality.particles = Math.min(Number.isFinite(quality.particles) ? quality.particles : 1, 0.5);
    quality.postFx = false;
    quality.shadows = quality.shadows === 'off' ? 'off' : 'low';
    quality.csmQuality = 'low';
    quality.ao = false;
}

// csm.js QUALITY_PROFILES' names, looked up like csm.js does (an object, not
// a list), so normalizeShadowQuality answers exactly as normalizeQualityName.
const CSM_PROFILE_NAMES = Object.freeze({ low: true, medium: true, balanced: true, auto: true, high: true, ultra: true });
const EMPTY_LIGHTS = Object.freeze([]);

/**
 * csm.js normalizeQualityName, for the inert controller's `quality`. csm.js
 * keeps its own copy (render-tier-selftest reads it from csm.js's text); the
 * room-split selftest keeps the two equal.
 *
 * @param {string|object|false|undefined} quality
 * @returns {string}
 */
export function normalizeShadowQuality(quality) {
    if (quality === false) return 'low';
    if (typeof quality === 'string') {
        const name = quality.toLowerCase();
        return CSM_PROFILE_NAMES[name] ? name : 'auto';
    }
    if (!quality || typeof quality !== 'object') return 'auto';

    const candidate = quality.csmQuality
        ?? quality.preset
        ?? quality.level
        ?? quality.name
        ?? quality.shadows;
    if (typeof candidate !== 'string') return 'auto';
    const name = candidate.toLowerCase();
    return CSM_PROFILE_NAMES[name] ? name : 'auto';
}

/**
 * The cascaded-shadow controller of a device without the CSM runtime: no
 * lights, maps, patches or GPU work. csm.js returns it on lowPower too.
 *
 * @param {string} quality A normalized profile name
 * @returns {object} csm.js createCascadedShadows' controller shape, frozen
 */
export function createInertShadowController(quality) {
    const controller = {
        active: false,
        cascades: 0,
        lights: EMPTY_LIGHTS,
        primaryLight: null,
        quality,
        error: null,
        update() {},
        setQuality() { return controller; },
        // Unknown here: Game warms up as it did before W1.9.
        relinked: true,
        refreshMaterials() {},
        invalidate() {},
        describe() {
            return {
                racing: false, bias: 'legacy', stagger: false, cascades: 0, splits: [], maxFar: 0, mapSize: 0,
                mapSizes: [], boxes: [], texels: [], depthBias: [], depthBiasMetres: [], normalBias: [],
                sheetBiasMetres: [],
            };
        },
        dispose() {},
    };
    return Object.freeze(controller);
}

/**
 * Game's cascaded shadows: the room's CSM runtime (csm.js) on a desktop
 * whose room loaded, the inert controller on lowPower or without a room.
 * Same options as csm.js createCascadedShadows, plus `room`.
 *
 * @param {object} [options]
 * @param {object|null} [options.room] roomDesktop.js's module, or null
 * @param {boolean} [options.lowPower=false]
 * @param {string|object} [options.quality='auto']
 * @returns {object}
 */
export function createCascadedShadows({ room = null, lowPower = false, quality = 'auto', ...options } = {}) {
    if (lowPower || !room) {
        return createInertShadowController(normalizeShadowQuality(quality));
    }
    return room.createCascadedShadows({ ...options, lowPower, quality });
}

const _lateralAxis = new THREE.Vector3();

/**
 * World velocity of the car from its chassis axes: local +Z (forward) times
 * vForward plus local +X times vLateral (physics.js: + along (cos h, −sin h),
 * the rig's +X at heading h). Taking the axes from the rig's matrix rather
 * than from the heading alone keeps the flow centre on the road on gradients
 * and banking, where the camera pitches and rolls with the chassis.
 * Allocation-free.
 *
 * @param {THREE.Vector3} target Written in place
 * @param {THREE.Matrix4} matrixWorld The car rig root's world matrix, current
 *        for this frame (camera.js updates it before placing the onboard eye)
 * @param {number} vForward m/s
 * @param {number} [vLateral=0] m/s
 * @returns {THREE.Vector3} target
 */
export function chassisVelocity(target, matrixWorld, vForward, vLateral = 0) {
    // normalize(): the columns carry the rig's scale, if it ever gets one.
    _lateralAxis.setFromMatrixColumn(matrixWorld, 0).normalize();
    return target.setFromMatrixColumn(matrixWorld, 2).normalize().multiplyScalar(vForward)
        .addScaledVector(_lateralAxis, vLateral);
}

/**
 * „Без мигащи ефекти“ (ultra D10, O11) for the grade: no sun ghosts, in-grade
 * or TV, while it is on. The veil's cap is halved on the CPU (lensExposure
 * input.flickerSafe); this is the GPU side, idempotent with it. Uniform-only.
 *
 * @param {GradePass|null|undefined} pass
 * @param {boolean} on
 */
export function setGradeFlickerSafe(pass, on) {
    if (pass) {
        pass.flickerSafe = on === true;
    }
}

/**
 * Chunk anchor: postfx.js's own passes extend three's Pass through this
 * binding, a static use that keeps Pass.js in the Game chunk. Phones load it
 * with cockpitShadeProbe (visualsV2); with only lazy users Rollup would give
 * it a chunk of its own, one more request before `ready`.
 */
export const PassBase = Pass;

/**
 * The visor-dirt texture (visorDirt.js), owned by its grade pass: RGBA8
 * 256² (+192 KB over the old R8 one).
 *
 * Here rather than in postfx.js as a chunk anchor: it keeps visorDirt.js,
 * which the phone's cockpit chunk (visorOverlay.js) imports too, in the Game
 * chunk instead of a shared chunk of its own.
 *
 * @returns {THREE.DataTexture}
 */
export function createVisorDirtTexture() {
    const dirt = new THREE.DataTexture(
        visorDirtData(),
        VISOR_DIRT_SIZE,
        VISOR_DIRT_SIZE,
        THREE.RGBAFormat,
        THREE.UnsignedByteType
    );
    dirt.name = 'padok-visor-dirt';
    dirt.wrapS = THREE.RepeatWrapping;
    dirt.wrapT = THREE.RepeatWrapping;
    // ~7 screen px per texel: magnified only, mipmaps would be wasted memory.
    dirt.magFilter = THREE.LinearFilter;
    dirt.minFilter = THREE.LinearFilter;
    dirt.generateMipmaps = false;
    dirt.needsUpdate = true;

    return dirt;
}
