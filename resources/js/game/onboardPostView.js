/**
 * The onboard grade's per-frame decisions (camera-modes spec T2, T4, T6, T7,
 * P4; plan v2 X26), pulled out of Game.#updatePostFx so they can be tested:
 * which program finish, how much defocus, visor glint, shutter, jello,
 * flare, bloom boost, helmet brow and haze ahead a style gets under the
 * current quality, motion and weather settings.
 *
 * | Decision   | broadcast („Като по телевизията“)          | pilot („Като пилот“)               |
 * |------------|--------------------------------------------|------------------------------------|
 * | variant    | 'broadcast'                                | 'onboard'                          |
 * | defocusPx  | 0 (the helmet cam's micro-lens is sharp)   | 6 iff highShadows && autoStage 0   |
 * | dirt       | 0.25                                       | 0.15                               |
 * | shutter    | cameraModel 'onboard-broadcast' (1/400 s   | 0                                  |
 * |            | by day … 1/100 s), ×0.25 reduced motion,   |                                    |
 * |            | 0 without motion blur                      |                                    |
 * | jello      | 1 unless reduced motion                    | 0                                  |
 * | flare      | 1, ×0.5 wet, 0 at night                    | 0                                  |
 * | bloomScale | 1.35 by day, 1.15 at night                 | 1                                  |
 * | brow       | 0.2                                        | 0                                  |
 * | haze       | 1, 0 at governor stage ≥ 2                 | same                               |
 * | lensTaps   | 4, 1 on the lite tier (not High or stage > 0), both styles    |
 *
 * The shutter is cameraModel.js's (the one shutter source, ultra M3), with
 * the AE compensation at 0: the tunnel does not lengthen it. `tunnel` is
 * accepted for the signature Game fills and changes nothing here.
 *
 * `shutter` is the style's REQUEST (view.shutter). What the grade really
 * applies in a frame is postfx.js's gradePass.postShutter: 0 on a camera cut
 * or projection change, on a depth-fallback frame (the chase program draws)
 * and while the broadcast program still links in the background. That, not
 * this, is the post blur residualShutter subtracts from the road's own.
 *
 * Pure: no three.js, no DOM. Allocation-free with a caller-owned `out`
 * (createOnboardPostView) and a caller-owned jello Float32Array(4).
 */

import { cameraFrame, createCameraFrame } from './cameraModel.js';
import { ONBOARD_STYLES } from './onboardStyle.js';

/**
 * Near-field defocus radius at 1080 lines for the pilot on High at governor
 * stage 0. Mirrors postfx.js GRADE_ONBOARD.defocusPx (the selftest pins the
 * two together; this module stays free of three.js).
 */
export const ONBOARD_DEFOCUS_PX = 6;

/** The broadcast shutter's share with prefers-reduced-motion (T7). */
export const REDUCED_MOTION_SHUTTER = 0.25;

/** Flare strength in the wet (T6): the sun is dimmed by cloud and spray. */
export const WET_FLARE = 0.5;

/** The haze ahead is off from this Auto governor stage ("safe") on (car spec F8). */
export const HAZE_OFF_STAGE = 2;

/**
 * Rolling-shutter jello (T4): UV amplitude per unit jolt (x across, y down:
 * ≤ 4.2 px and ≈ 1 px at 1080p), the kerb ripple's period along the lap
 * (m, the rumble's and the audio's KERB_PERIOD) and the sensor's readout
 * time (s).
 */
export const JELLO = Object.freeze({ ampX: 0.0022, ampY: 0.001, kerbPeriod: 0.9, readout: 0.012 });

const TAU = 2 * Math.PI;

/**
 * @typedef {object} OnboardPostView
 * @property {'broadcast'|'onboard'} variant  Grade program finish (updateGradeView view.variant)
 * @property {number} defocusPx   Near-field defocus at 1080 lines
 * @property {number} dirt        Visor glint strength (view.dirt)
 * @property {number} shutter     Broadcast shutter τ (s) requested, 0 = none (view.shutter; the
 *                                applied one is gradePass.postShutter)
 * @property {number} jello       Jello gate 0/1 (jelloUniform's gate)
 * @property {number} flare       Flare and veil strength 0..1 (view.flare.strength and .veil)
 * @property {number} bloomScale  Multiplier on the bloom strength
 * @property {number} brow        Helmet brow strength (view.brow)
 * @property {number} haze        Gate on the haze ahead (view.haze)
 * @property {number} lensTaps    4 or 1 (view.lensTaps)
 */

/** @returns {OnboardPostView} */
export function createOnboardPostView() {
    return {
        variant: 'onboard',
        defocusPx: 0,
        dirt: 0,
        shutter: 0,
        jello: 0,
        flare: 0,
        bloomScale: 1,
        brow: 0,
        haze: 1,
        lensTaps: 4,
    };
}

// Reused cameraFrame arguments (allocation-free per call).
const conditions = { compEV: 0, preset: 'day', wet: 0 };
const frame = createCameraFrame();

/**
 * The style's post decisions for this frame.
 *
 * @param {'broadcast'|'pilot'} style  The effective onboard style; anything else counts as pilot
 * @param {{highShadows: boolean, autoStage: number, reducedMotion: boolean, motionBlur: boolean,
 *          night: boolean, tunnel?: boolean|number, wet: boolean|number, preset?: string}} settings
 *        highShadows: quality.shadows === 'high'; autoStage: the quality
 *        governor's stage (0 = full); motionBlur: quality.motionBlur (the
 *        governor's stage 1 turns it off); night: atmosphere.night; wet:
 *        weather (true/false or an eased 0..1); preset: the lighting preset
 *        (atmosphere look preset: day, golden, overcast, dusk, night)
 * @param {OnboardPostView} [out]
 * @returns {OnboardPostView} out
 */
export function onboardPostView(
    style,
    { highShadows, autoStage, reducedMotion, motionBlur, night, wet, preset },
    out = createOnboardPostView()
) {
    const broadcast = style === 'broadcast';
    const table = broadcast ? ONBOARD_STYLES.broadcast : ONBOARD_STYLES.pilot;
    const post = table.post;
    const full = highShadows === true && autoStage === 0;
    const reduced = reducedMotion === true;
    const dark = night === true;
    const wetAmount = wet === true ? 1 : Math.min(Math.max(Number(wet) || 0, 0), 1);

    out.variant = post.variant;
    // P4: the pilot keeps today's rule exactly, whatever the halo mode.
    out.defocusPx = post.defocus && full ? ONBOARD_DEFOCUS_PX : 0;
    out.dirt = post.dirt;
    out.jello = post.jello && !reduced ? 1 : 0;
    out.flare = post.flare && !dark ? 1 - (1 - WET_FLARE) * wetAmount : 0;
    out.bloomScale = dark ? post.bloomNight : post.bloomDay;
    out.brow = table.brow;
    out.haze = autoStage >= HAZE_OFF_STAGE ? 0 : 1;
    out.lensTaps = full ? 4 : 1;

    if (broadcast && motionBlur === true) {
        conditions.preset = typeof preset === 'string' ? preset : 'day';
        conditions.wet = wetAmount;
        cameraFrame(table.cameraProfile, conditions, frame);
        out.shutter = reduced ? frame.shutter * REDUCED_MOTION_SHUTTER : frame.shutter;
    } else {
        out.shutter = 0;
    }

    return out;
}

/**
 * The jello uniform (T4) from the head's jolt: uJello = (ampX, ampY, phase0,
 * span). amp = jolt × gate (onboardPostView out.jello; 0 in pilot and with
 * reduced motion), scaled by JELLO.ampX/ampY. phase0 = 2π·distance/0.9 m,
 * wrapped here in float64 so the float32 uniform keeps its precision; span =
 * min(3π, 2π·speed·readout/0.9 m): 0.67 waves per frame at 180 km/h, 1.07 at
 * 288. All zero when the amplitude is.
 *
 * The head's numbers come in one object (chaseCamera's read-only jolt,
 * distance and speed fields), not as arguments: a double passed to a call
 * TurboFan does not inline is boxed into a fresh heap number every frame.
 *
 * @param {Float32Array|number[]} target Length 4, written in place
 * @param {{jolt: number, distance: number, speed: number}} head chaseCamera:
 *        jolt 0..1, distance m along the lap, speed m/s
 * @param {number} gate onboardPostView out.jello (0 or 1)
 * @returns {Float32Array|number[]} target
 */
export function jelloUniform(target, head, gate) {
    const jolt = head.jolt;
    const strength = jolt > 0 ? (jolt < 1 ? jolt : 1) : 0;
    const amp = gate > 0 ? strength * (gate < 1 ? gate : 1) : 0;
    if (amp === 0) {
        target[0] = 0;
        target[1] = 0;
        target[2] = 0;
        target[3] = 0;
        return target;
    }
    const distance = head.distance;
    let phase = distance > -1e9 && distance < 1e9 ? (TAU * distance / JELLO.kerbPeriod) % TAU : 0;
    if (phase < 0) {
        phase += TAU;
    }
    const speed = head.speed;
    const v = speed > 0 ? speed : speed < 0 ? -speed : 0;
    const span = TAU * v * JELLO.readout / JELLO.kerbPeriod;
    target[0] = amp * JELLO.ampX;
    target[1] = amp * JELLO.ampY;
    target[2] = phase;
    target[3] = span < 3 * Math.PI ? span : 3 * Math.PI;

    return target;
}
