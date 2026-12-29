/**
 * Onboard camera styles (camera-modes spec §0): one setting picks a preset,
 * and the per-player overrides (halo column, FOV) stay on top of it.
 *
 * - 'broadcast' („Като по телевизията“): the helmet/T-cam look of TV
 *   footage. The narrower FOV (CHASE_TUNING.onboardFovH), a solid pillar,
 *   a slightly livelier head, camera exposure and the broadcast post chain.
 * - 'pilot' („Като пилот“): the driver's eye. The wider FOV
 *   (CHASE_TUNING.onboardFovPilot), a ghosted pillar (perceived binocular),
 *   a calmer, more level head and no camera artefacts.
 *
 * The code name is 'broadcast', not 'tv': 'tv' is already a replay camera.
 * FOVs are not in this table: camera.js maps a style to its CHASE_TUNING
 * literal and Index.vue to its mirrored constant (the PHP drift test reads
 * those literals). `cameraMotion` is not part of a style either; it stays a
 * comfort multiplier on top. Post decisions per frame live in POST's
 * onboardPostView.js, which reads `post` below.
 *
 * Pure: no imports, no three.js, no side effects. Index.vue, camera.js and
 * Game.js import it.
 */

/** @typedef {'broadcast'|'pilot'} OnboardStyleMode */

export const ONBOARD_STYLE_MODES = Object.freeze(['broadcast', 'pilot']);

/** Head-motion gains that leave headMotion.js exactly as it is (the profile it starts with). */
export const NEUTRAL_HEAD_PROFILE = Object.freeze({ gMove: 1, gTilt: 1, buzzMove: 1, buzzTilt: 1, windMove: 1, windTilt: 1, wallow: 1 });

/**
 * @typedef {object} OnboardStyle
 * @property {'shown'|'ghost'|'hidden'} haloColumn  Default halo pillar (settings.haloColumn overrides)
 * @property {number} rigBlend   How far camera.js levels the onboard view towards the horizon against bank,
 *                               crest and body roll (0..1; the view keeps 1 − rigBlend of a bank)
 * @property {number} kick       Gain of the onboard collision kick (and its share of the camera jolt)
 * @property {Readonly<typeof NEUTRAL_HEAD_PROFILE>} head  headMotion.setProfile gains
 * @property {Readonly<{variant: 'broadcast'|'onboard', defocus: boolean, dirt: number, bloomDay: number,
 *   bloomNight: number, shutterDay: number, shutterDark: number, jello: boolean, flare: boolean}>} post
 *   Grade-pass decisions (onboardPostView.js); the shutter itself comes from cameraModel.js (plan X26)
 * @property {'camera'|'eye'} exposure  atmosphere.update's exposure model
 * @property {number} visor      lowPower visor-overlay opacity factor
 * @property {number} brow       Helmet brow edge strength (visor spec F9; owner D12)
 * @property {'onboard-broadcast'|'onboard-pilot'} cameraProfile  cameraModel.js profile of the surface shutter
 */

/** @type {Readonly<Record<OnboardStyleMode, Readonly<OnboardStyle>>>} */
export const ONBOARD_STYLES = Object.freeze({
    broadcast: Object.freeze({
        haloColumn: 'shown',
        rigBlend: 0.18,
        kick: 1.25,
        head: Object.freeze({ gMove: 1, gTilt: 1, buzzMove: 1.3, buzzTilt: 1.3, windMove: 1.25, windTilt: 1.25, wallow: 1.1 }),
        post: Object.freeze({
            variant: 'broadcast', defocus: false, dirt: 0.25, bloomDay: 1.35, bloomNight: 1.15,
            shutterDay: 1 / 400, shutterDark: 1 / 100, jello: true, flare: true,
        }),
        exposure: 'camera',
        visor: 0.67,
        brow: 0.2,
        cameraProfile: 'onboard-broadcast',
    }),
    pilot: Object.freeze({
        haloColumn: 'ghost',
        rigBlend: 0.30,
        kick: 0.7,
        head: Object.freeze({ gMove: 1, gTilt: 0.5, buzzMove: 0.85, buzzTilt: 0.35, windMove: 0.8, windTilt: 0.4, wallow: 0.8 }),
        post: Object.freeze({
            variant: 'onboard', defocus: true, dirt: 0.15, bloomDay: 1, bloomNight: 1,
            shutterDay: 0, shutterDark: 0, jello: false, flare: false,
        }),
        exposure: 'eye',
        visor: 0.45,
        brow: 0,
        cameraProfile: 'onboard-pilot',
    }),
});

/**
 * The device default (owner D7): phones and reduced motion get the pilot
 * view (without the composer broadcast loses its finish, and the calmer
 * head reads better at 30 Hz), desktops the broadcast one.
 *
 * @param {boolean} lowPower
 * @param {boolean} reducedMotion
 * @returns {OnboardStyleMode}
 */
export const defaultOnboardStyle = (lowPower, reducedMotion) =>
    (lowPower === true || reducedMotion === true ? 'pilot' : 'broadcast');

/**
 * @param {unknown} value
 * @returns {value is OnboardStyleMode}
 */
export const isOnboardStyle = value => value === 'broadcast' || value === 'pilot';

/**
 * The style in effect: the player's setting when it is a mode, else the
 * device default (null means "the game's default", as for the halo and FOV
 * overrides).
 *
 * @param {unknown} setting
 * @param {boolean} lowPower
 * @param {boolean} reducedMotion
 * @returns {OnboardStyleMode}
 */
export const effectiveOnboardStyle = (setting, lowPower, reducedMotion) =>
    (isOnboardStyle(setting) ? setting : defaultOnboardStyle(lowPower, reducedMotion));
