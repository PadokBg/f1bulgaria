import * as THREE from 'three';

/**
 * The cockpit's shared leaf (step 7 W2.1): what code outside the cockpit
 * chunk reads from the cockpit, the visor and their lighting, so none of it
 * imports those modules statically. Game reads the wheel framings, the ERS
 * stand-in, the coverage mask and the visor's event bits every run, with or
 * without a cockpit; postfx.js reads the visor's reveal floor and carFinish.js
 * (its own lazy chunk) the twill. The cockpit (cockpit.js and its parts), the
 * visor and its overlay are cockpitChunk.js, which Game loads only for a
 * player who may open the onboard camera.
 *
 * A leaf: it imports three.js and nothing else, so it stays in the Game chunk
 * and the lazy chunks import it from there (cockpit-selftest pins the chunk
 * boundary). Every value here is the one the cockpit modules used before the
 * split, moved verbatim; they import it from here.
 */

/**
 * The two ways to frame the wheel (contract: telemetry.framing, the page's
 * "Волан" setting). 'close' is the instrument view: the display large, the
 * grips cut by the frame's bottom edge, as in helmet-cam footage; phones
 * default to it. 'full' shows the whole wheel, grips and all, on straights:
 * wider screens have the room, so laptops and desktops default to it and
 * camera.js widens their view (Hor+).
 *
 * @type {ReadonlyArray<'full'|'close'>}
 */
export const WHEEL_FRAMINGS = Object.freeze(['full', 'close']);

// --- The MGU-K stand-in on the wheel's display ------------------------------

/**
 * Stand-in for the 2026 MGU-K on the wheel's display (telemetry.ers) until
 * the simulation models ERS. A presentation-only estimate from the pedals and
 * the speed: it never feeds back into the car, the replay or the anti-cheat.
 * Every number is an estimate chosen to read plausibly on the MGU-K bar:
 * - deploy follows the throttle and fades out between deployFade of the top
 *   speed, as the 2026 power taper does near v-max; the overtake mode keeps
 *   it on to overtakeFade (FIA: full power to ~337 km/h instead of 290);
 * - flat out beyond clipFrom it "super-clips" instead: the end of a long
 *   straight harvests up to clipPower (not while overtaking);
 * - braking harvests with the pedal, a lift coastPower; both ramp in with the
 *   speed up to rampSpeed (m/s), which also holds deploy off on the grid;
 * - the state of charge integrates at deployRate / harvestRate per second of
 *   full power, is clamped to 0..1 and caps the power at its ends;
 * - like a real ERS controller it manages that charge: deploy is rationed
 *   as the charge falls through deployTaper and every harvest (clipping
 *   included) eases off through harvestTaper. Fixed rates alone cannot hold
 *   the charge in range: the lap's deploy/harvest balance differs per track
 *   (Monza drains, Monaco fills), and an unmanaged store sat empty for over
 *   half of an autopilot lap. Managed, it swings ~0.3..0.6 a lap on the
 *   power tracks and ~0.4..0.85 at Monaco, clear of the display's caution
 *   segments (cockpit-framing-selftest drives the laps).
 */
export const ERS_ESTIMATE = Object.freeze({
    deployFade: Object.freeze([0.85, 0.95]),
    overtakeFade: Object.freeze([0.97, 1]),
    clipFrom: 0.93,
    clipFull: 0.98,
    clipPower: 0.5,
    coastPower: 0.3,
    rampSpeed: 15,
    deployRate: 0.04,
    harvestRate: 0.12,
    /** State of charge over which deploy ramps from none to full. */
    deployTaper: Object.freeze([0.2, 0.55]),
    /** State of charge over which harvest ramps from full to none. */
    harvestTaper: Object.freeze([0.8, 0.97]),
    startSoc: 0.9,
    /** Power smoothing (s): binary replay pedals would otherwise step the bar. */
    smoothing: 0.1,
    /** Longest step integrated at once (s), so a hidden tab cannot drain the battery. */
    maxStep: 0.1,
});

/**
 * @typedef {object} ErsEstimate
 * @property {number} power -1..1: + deploy, − harvest (share of the MGU-K's maximum).
 * @property {number} soc State of charge, 0..1.
 */

/** @returns {ErsEstimate} A fresh estimate, as at the start of a run. */
export function createErsEstimate() {
    return { power: 0, soc: ERS_ESTIMATE.startSoc };
}

/**
 * Back to the start of a run (Game calls it on every restart and when a
 * replay or the attract demo starts).
 *
 * @param {ErsEstimate} ers
 * @returns {ErsEstimate}
 */
export function resetErsEstimate(ers) {
    ers.power = 0;
    ers.soc = ERS_ESTIMATE.startSoc;
    return ers;
}

/**
 * Advances the ERS stand-in by one frame, in place and allocation-free.
 * Garbage inputs count as released pedals at rest.
 *
 * @param {ErsEstimate} ers
 * @param {number} throttle Pedal 0..1.
 * @param {number} brake Pedal 0..1.
 * @param {number} speed Forward speed, m/s.
 * @param {number} topSpeed The car's top speed, m/s.
 * @param {number} dt Seconds.
 * @param {boolean} [overtakeActive] The race's overtake mode is running.
 * @returns {ErsEstimate}
 */
export function advanceErsEstimate(ers, throttle, brake, speed, topSpeed, dt, overtakeActive = false) {
    const E = ERS_ESTIMATE;
    const step = finiteClamp(dt, 0, E.maxStep, 0);
    const pedal = finiteClamp(throttle, 0, 1, 0);
    const brakePedal = finiteClamp(brake, 0, 1, 0);
    const velocity = Number.isFinite(speed) ? Math.max(0, speed) : 0;
    const share = topSpeed > 0 ? velocity / topSpeed : 0;
    const rolling = Math.min(velocity / E.rampSpeed, 1);
    const fade = overtakeActive === true ? E.overtakeFade : E.deployFade;
    const deployGate = THREE.MathUtils.smoothstep(ers.soc, E.deployTaper[0], E.deployTaper[1]);
    const harvestGate = 1 - THREE.MathUtils.smoothstep(ers.soc, E.harvestTaper[0], E.harvestTaper[1]);
    const deploy = deployGate * rolling * pedal * (1 - THREE.MathUtils.smoothstep(share, fade[0], fade[1]));
    const clip = overtakeActive === true ? 0 : pedal * E.clipPower * THREE.MathUtils.smoothstep(share, E.clipFrom, E.clipFull);
    const harvest = harvestGate * (clip + rolling * Math.max(brakePedal, E.coastPower * (1 - pedal)));
    let target = THREE.MathUtils.clamp(deploy - harvest, -1, 1);
    // An empty battery cannot deploy, a full one cannot store.
    if (ers.soc <= 0) target = Math.min(target, 0);
    if (ers.soc >= 1) target = Math.max(target, 0);
    ers.power += (target - ers.power) * (1 - Math.exp(-step / E.smoothing));
    const rate = ers.power > 0 ? E.deployRate : E.harvestRate;
    ers.soc = THREE.MathUtils.clamp(ers.soc - ers.power * rate * step, 0, 1);
    return ers;
}

function finiteClamp(value, min, max, fallback) {
    return Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, max) : fallback;
}

// --- The coverage mask (cockpitLighting's layers, Game's paths) -------------

/**
 * Blending every cockpit layer shares: colour composites exactly like
 * NormalBlending, while destination alpha is scaled by (1 - source alpha).
 * Scene alpha is the grade pass's cockpit coverage mask (postfx.js): the world
 * never lowers it, so an opaque layer writes 0 and marks a camera-space pixel
 * that speed blur, defocus and GTAO must leave alone, while a fading glow or
 * fringe marks only as much as it hides. Only the composer's scene target
 * consumes the mask. Every other path (phones, desktop Low with or without
 * lightweightAa, rescue) would hand it to the canvas, which three r180 always
 * creates with an alpha channel: the page would composite the cockpit at
 * alpha 0 and canvas.toBlob photos would show it black. Game switches it off
 * there with setCoverageMask.
 */
export const COVERAGE_BLENDING = Object.freeze({
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
});

/**
 * Whether a material blends as a cockpit layer (COVERAGE_BLENDING), with the
 * coverage mask on or off (setCoverageMask). Matched by its blend state, so
 * layers other modules build from COVERAGE_BLENDING count too (the display
 * screen in cockpitMaterials.js).
 *
 * @param {THREE.Material|null|undefined} material
 * @returns {boolean}
 */
export function isCoverageMaterial(material) {
    return Boolean(material)
        && material.blending === COVERAGE_BLENDING.blending
        && material.blendEquation === COVERAGE_BLENDING.blendEquation
        && material.blendSrc === COVERAGE_BLENDING.blendSrc
        && material.blendDst === COVERAGE_BLENDING.blendDst
        && material.blendEquationAlpha === COVERAGE_BLENDING.blendEquationAlpha
        && material.blendSrcAlpha === COVERAGE_BLENDING.blendSrcAlpha
        && (material.blendDstAlpha === COVERAGE_BLENDING.blendDstAlpha || material.blendDstAlpha === THREE.OneFactor);
}

/**
 * Turns the coverage mask on (the composer path) or off (every other path)
 * for each cockpit layer under `root`. Off keeps destination alpha (source
 * factor Zero, destination One): colour still composites like
 * NormalBlending, and the drawing buffer keeps the alpha the world left
 * there. Blend factors are render state, not program state, so nothing
 * recompiles. One traversal per call: call it when the path changes and
 * after building layers, not every frame.
 *
 * @param {THREE.Object3D|null|undefined} root
 * @param {boolean} enabled
 * @returns {number} How many materials changed
 */
export function setCoverageMask(root, enabled) {
    if (!root) return 0;
    const blendDstAlpha = enabled ? COVERAGE_BLENDING.blendDstAlpha : THREE.OneFactor;
    let changed = 0;
    const apply = material => {
        if (isCoverageMaterial(material) && material.blendDstAlpha !== blendDstAlpha) {
            material.blendDstAlpha = blendDstAlpha;
            changed++;
        }
    };
    root.traverse(object => {
        if (Array.isArray(object.material)) object.material.forEach(apply);
        else apply(object.material);
    });
    return changed;
}

// --- The visor (visor.js) as Game and postfx.js read it ---------------------

/** visor.js `output.events` bits, set during one update and cleared at the next. */
export const VISOR_EVENTS = Object.freeze({
    /** The film starts to peel off the screen (t = TEAR_OFF.peelStart): Game plays sound.tearOff(). */
    PEEL_START: 1,
    /** The tab is pulled: Game kicks the head (chaseCamera.nudgeHead('tearOff')). */
    TUG: 2,
    /** A manual request with no film left; fires once per visor. Game says „Фолиата на визьора свършиха“. */
    DENIED: 4,
});

/**
 * The dust on a fresh film after the visor's reset() (visor.js
 * DIRT_RATES.fresh) and the extra on a race grid (DIRT_RATES.freshGrid).
 */
export const VISOR_FRESH_FILM = Object.freeze({ dust: 0.05, gridDust: 0.05 });

/**
 * Dust + grime levels at or below this reveal no mark, so a fresh film
 * (0.05) and a race-grid film (0.10) look clean. The drawing paths reveal
 * against max(0, (level − floor) / (1 − floor)) instead of the raw level;
 * the gate and `output.dirt` keep the raw level. Bugs start at 0 on every
 * film and need no floor (their marks' ranks start above 0.08).
 */
export const DIRT_REVEAL_FLOOR = VISOR_FRESH_FILM.dust + VISOR_FRESH_FILM.gridDust;

// --- Twill (the cockpit's carbon, the P26's raw carbon in carFinish.js) -----

const TWILL_SIZE = 128;
const TOW = 8;
/** Mean of the twill albedo modulation, so the weave never shifts the average tone. */
export const TWILL_ALBEDO_MEAN = twillAlbedoMean();

/**
 * 2x2 twill carbon as data, not colour: R fibre orientation (0 warp along U,
 * 1 weft along V), G tow crown across its width, B resin gap between tows,
 * A per-tow brightness jitter. Mipmapped so distant carbon averages to satin.
 *
 * @param {{lowPower?: boolean}} [options]
 * @returns {THREE.DataTexture}
 */
export function createTwillTexture({ lowPower = false } = {}) {
    const data = new Uint8Array(TWILL_SIZE * TWILL_SIZE * 4);
    for (let y = 0; y < TWILL_SIZE; y++) {
        for (let x = 0; x < TWILL_SIZE; x++) {
            const [orientation, crown, gap, jitter] = twillTexel(x, y);
            data.set([orientation * 255, Math.round(crown * 255), Math.round(gap * 255), Math.round(jitter * 255)],
                (y * TWILL_SIZE + x) * 4);
        }
    }
    const texture = new THREE.DataTexture(data, TWILL_SIZE, TWILL_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = 'cockpit-twill';
    texture.colorSpace = THREE.NoColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    // three clamps to the device maximum; phones sample the plain trilinear.
    texture.anisotropy = lowPower ? 1 : 4;
    texture.needsUpdate = true;
    return texture;
}

/**
 * One texel of the 2x2 twill: 8-texel tows, each floating over two crossings
 * and stepping one tow per row, which draws the diagonal ribs.
 *
 * @returns {[number, number, number, number]} orientation, crown, gap, jitter (0..1)
 */
function twillTexel(x, y) {
    const column = Math.floor(x / TOW);
    const row = Math.floor(y / TOW);
    const warp = (((column - row) % 4) + 4) % 4 < 2;
    const across = warp ? y - row * TOW : x - column * TOW;
    const crown = Math.sin(Math.PI * (across + 0.5) / TOW);
    const gap = across === 0 ? 1 : across === TOW - 1 ? 0.5 : 0;
    return [warp ? 0 : 1, crown, gap, hash01(column, row)];
}

function twillAlbedoMean() {
    let sum = 0;
    for (let y = 0; y < TWILL_SIZE; y++) {
        for (let x = 0; x < TWILL_SIZE; x++) {
            const [, crown, gap, jitter] = twillTexel(x, y);
            // Same quantisation as the texture, same formula as the shader.
            const g = Math.round(crown * 255) / 255;
            const b = Math.round(gap * 255) / 255;
            const a = Math.round(jitter * 255) / 255;
            sum += (1 - 0.22 * b) * (0.95 + 0.1 * g) * (0.93 + 0.14 * a);
        }
    }
    return sum / (TWILL_SIZE * TWILL_SIZE);
}

function hash01(x, y) {
    let h = Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1442695041, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
}
