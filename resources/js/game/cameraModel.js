/**
 * One camera table for exposure range, shutter, blur and sensor gain, so the
 * auto-exposure, the shutter blur, the road's motion filter, particle streaks,
 * the tyre blur and the grain can never disagree about what the camera did.
 *
 * A camera covers a darker scene first with a longer shutter (up to its
 * maximum), then with gain (noise). `needEV` is how far the scene sits under
 * the daylight key: the lighting preset, rain, and the AE compensation `c`
 * the integrator has settled on.
 *
 *   shutter = clamp(dayShutter·2^needEV, dayShutter, maxShutter)
 *   gainEV  = clamp(needEV − log2(maxShutter/dayShutter), 0, maxGainEV)
 *   cMax    = log2(maxShutter/dayShutter) + maxGainEV − baseEV   (≥ 0)
 *
 * Pure and allocation-free with a caller-owned `out`; no imports.
 */

/**
 * Extra light the camera needs per lighting preset (atmosphere PRESETS keys),
 * in stops under the daylight key. Unknown presets count as day.
 */
export const PRESET_EV = Object.freeze({ day: 0, golden: 0.5, overcast: 1, dusk: 1.5, night: 3 });

/**
 * The per-frame lookup. A keyed load of a double-valued field with a varying
 * key copies the number into a fresh heap box on every call; a Map hands out
 * the stored one.
 */
const PRESET_STOPS = new Map(Object.entries(PRESET_EV));

/** Rain under a lit sky: the scene sits this far under the dry key at full wet. */
export const WET_EV = 0.7;

/** How far the AE may darken below the hand-tuned exposure (every camera profile). */
export const AE_MIN_EV = -1.5;

/**
 * Particle streaks read the shutter clamped to this range (s): shorter
 * collapses sparks to dots, longer smears them across the frame.
 */
export const PARTICLE_SHUTTER = Object.freeze({ min: 1 / 240, max: 1 / 30 });

/**
 * @typedef {object} CameraProfile
 * @property {number} dayShutter   s, at the daylight key
 * @property {number} maxShutter   s, longest before gain takes over
 * @property {number} maxGainEV    Sensor gain headroom in stops
 * @property {boolean} autoExposure  false: an eye, no camera AE range
 * @property {boolean} fixedBlur   Game camera: blurScale pinned to 1
 */

/**
 * - onboard-broadcast: the helmet/T-cam look, a small sensor, 1/400 s by day.
 * - onboard-pilot: the player's eye. It integrates longer in the dark like the
 *   camera, but has no gain (no grain) and no camera AE: atmosphere's 'eye'
 *   exposure model owns its adaptation.
 * - tv: long-lens broadcast cameras (tv, heli, low, parc shots), 1/250 s.
 * - chase: a game camera, so its blur stays as tuned (fixedBlur), but it
 *   exposes like the onboard camera.
 *
 * @type {Readonly<Record<'onboard-broadcast'|'onboard-pilot'|'tv'|'chase', Readonly<CameraProfile>>>}
 */
export const CAMERA_PROFILES = Object.freeze({
    'onboard-broadcast': Object.freeze({ dayShutter: 1 / 400, maxShutter: 1 / 100, maxGainEV: 2, autoExposure: true, fixedBlur: false }),
    'onboard-pilot': Object.freeze({ dayShutter: 1 / 400, maxShutter: 1 / 100, maxGainEV: 0, autoExposure: false, fixedBlur: false }),
    tv: Object.freeze({ dayShutter: 1 / 250, maxShutter: 1 / 100, maxGainEV: 1.5, autoExposure: true, fixedBlur: false }),
    chase: Object.freeze({ dayShutter: 1 / 400, maxShutter: 1 / 100, maxGainEV: 2, autoExposure: true, fixedBlur: true }),
});

/**
 * @typedef {object} CameraFrame
 * @property {number} shutter     Exposure time (s)
 * @property {number} gainEV      Sensor gain in stops (0 = base ISO)
 * @property {number} cMin        AE compensation range (stops) for the integrator
 * @property {number} cMax
 * @property {number} blurScale   shutter / dayShutter (1 for the chase camera)
 * @property {number} noiseGain   2^gainEV, the sensor-noise multiplier
 * @property {number} needEV      compEV + preset + wet: what the scene asked for
 */

/** @returns {CameraFrame} */
export function createCameraFrame() {
    return { shutter: 0, gainEV: 0, cMin: 0, cMax: 0, blurScale: 1, noiseGain: 1, needEV: 0 };
}

/**
 * The camera's settings for this frame.
 *
 * cMax subtracts the rain offset as well as the preset: a wet scene has
 * already used that much of the shutter/gain headroom, so AE at cMax lands
 * exactly on maximum gain. It never drops below 0: c = 0 is the hand-tuned
 * look, and a camera out of headroom (TV at night) may fail to brighten but
 * must not force a darker picture than today's.
 *
 * @param {keyof typeof CAMERA_PROFILES} profile
 * @param {{compEV?: number, preset?: string, wet?: boolean|number}} [conditions]
 *        compEV: the AE integrator's c; wet: true/false or an eased 0..1
 * @param {CameraFrame} [out]
 * @returns {CameraFrame} `out`
 */
export function cameraFrame(profile, { compEV = 0, preset = 'day', wet = false } = {}, out = createCameraFrame()) {
    const camera = CAMERA_PROFILES[profile];
    if (camera === undefined) {
        throw new TypeError(`cameraFrame: unknown camera profile "${profile}"`);
    }
    const presetEV = PRESET_STOPS.get(preset) ?? 0;
    const wetAmount = wet === true ? 1 : Math.min(Math.max(Number(wet) || 0, 0), 1);
    const baseEV = presetEV + WET_EV * wetAmount;
    const needEV = (Number.isFinite(compEV) ? compEV : 0) + baseEV;
    const shutterRange = Math.log2(camera.maxShutter / camera.dayShutter);
    const shutter = Math.min(Math.max(camera.dayShutter * 2 ** needEV, camera.dayShutter), camera.maxShutter);
    const gainEV = Math.min(Math.max(needEV - shutterRange, 0), camera.maxGainEV);

    out.shutter = shutter;
    out.gainEV = gainEV;
    out.cMin = camera.autoExposure ? AE_MIN_EV : 0;
    out.cMax = camera.autoExposure ? Math.max(0, shutterRange + camera.maxGainEV - baseEV) : 0;
    out.blurScale = camera.fixedBlur ? 1 : shutter / camera.dayShutter;
    out.noiseGain = 2 ** gainEV;
    out.needEV = needEV;

    return out;
}

/**
 * The shutter left for a pre-filter when a post blur already smears the
 * image by `postBlurShutter` (s): the road's motion filter uses this so the
 * road is not blurred twice.
 *
 * @param {number} cameraShutter
 * @param {number} postBlurShutter
 * @returns {number}
 */
export function residualShutter(cameraShutter, postBlurShutter) {
    return Math.max(0, cameraShutter - Math.max(0, postBlurShutter || 0));
}

/**
 * @param {number} shutter  s
 * @returns {number} The shutter particle streaks use (PARTICLE_SHUTTER range)
 */
export function particleShutter(shutter) {
    if (!Number.isFinite(shutter)) {
        return PARTICLE_SHUTTER.min;
    }
    return Math.min(Math.max(shutter, PARTICLE_SHUTTER.min), PARTICLE_SHUTTER.max);
}
