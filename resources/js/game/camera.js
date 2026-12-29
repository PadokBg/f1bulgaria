/**
 * Chase / бордова камера на играта — цялата логика на камерата в
 * играта живее тук (Game.js само вика update/snap/setMode).
 *
 * Принципи:
 *  - Камерата има СОБСТВЕНО изгладено състояние (smoothPos, look, roll, fovH).
 *    camera.position се ПРЕЗАПИСВА всеки кадър = изгладено + шейк, така че
 *    шейкът никога не влиза в интеграцията — амплитудата не зависи от
 *    кадровата честота (старият бъг на 240 Hz с наслагващия се офсет е
 *    структурно невъзможен, не „премахнат преди/добавен след").
 *  - Chase-ът се изравнява с ВЕКТОРА НА СКОРОСТТА, не с носа: при oversteer
 *    колата видимо се завърта в кадъра. Погледът води към апекса (средна
 *    кривина на линията 30 m напред) и с yaw-rate lead.
 *  - Зрителното поле е ХОРИЗОНТАЛНО и се конвертира по аспекта: 21:9 не
 *    става рибешко око. A portrait frame (a narrow window, a 9:16 or 4:5
 *    capture) is capped at 65° vertical instead of a 120° tunnel (W4.13).
 *  - Коридорна клампа: целта на камерата се проектира върху трасето и се
 *    дърпа към осевата, ако би излязла зад мантинелите (Монако), не потъва
 *    под асфалта и не пробива тавана на тунела.
 *
 * Onboard (Driver's Eye) camera:
 *  - The camera-space cockpit (options.halo) is CHASSIS-LOCKED: every frame
 *    its transform inside the camera is set so it sits rigidly at the design
 *    eye of rig.body. The head moves inside the car; tub, wheel, gloves, the
 *    GLB halo and nose all move together in the frame.
 *  - The eye is the design eye + ONBOARD_EYE (cockpitFraming.js) + the head
 *    motion model (headMotion.js: G lean/nod, surface vibration, wind).
 *  - Head yaw anticipates the apex; the FOV is constant (a speed zoom would
 *    slide the halo in the frame) with a vertical cap for narrow windows.
 *  - The steering wheel follows the front-wheel angle through a steering ratio.
 *  - An onboard style (onboardStyle.js: 'broadcast' by default, or 'pilot')
 *    sets the default FOV and halo column, the head's gains, its levelling
 *    and the impact kick; the player's halo and FOV settings override it.
 *  - Living cockpit hooks: a shift kick and a tear-off tug on the head, the
 *    chassis' idle buzz partly isolated from the head, the column jitter
 *    summed on the wheel, a parked hold for the start procedure, and
 *    read-only jolt / distance / speed / cut for the post passes.
 *
 * Чисто презентационно: чете sim state/surface, никога не пише в тях.
 */

import * as THREE from 'three';

import { BUZZ_HEAD_ISOLATION } from './carLife.js';
import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET, HALO_COLUMN_MODES, ONBOARD_EYE, ONBOARD_FRAMING } from './cockpitFraming.js';
import { HEAD_MOTION_TUNING, createHeadMotion } from './headMotion.js';
import { ONBOARD_STYLES, isOnboardStyle } from './onboardStyle.js';
import { CAR } from './physics.js';
import { heightAt, projectOnTrack } from './track.js';

/** Период на кербовата назъбеност — общ договор (mesh, sim, audio, камера). */
const KERB_PERIOD = 0.9;

/**
 * Настройки по подразбиране. Дистанция/височина са при покой; „s" е
 * smootherstep на скоростта (0..1). FOV стойностите са ХОРИЗОНТАЛНИ градуси.
 */
export const CHASE_TUNING = Object.freeze({
    distance: 8.8,
    distanceSpeed: 0.15,
    distanceBrake: 0.15,
    height: 3.35,
    heightSpeed: 0.15,
    lookAhead: 12,
    lookHeight: 0.9,
    followDamping: 6.5,
    lookDamping: 5.5,
    /**
     * Velocity feed-forward of the chase position and look smoothers (W1.1).
     * A first-order follow settles v/damping behind its target (17.7 m back
     * at 216 km/h instead of 8.9, so the car shrank to a speck on every
     * straight); each target leads by this share of that lag along its yaw,
     * so the camera settles (1 − followLead)·v/followDamping behind the
     * designed distance (3.8 m at 299 km/h) and still falls back under
     * throttle, closes in under braking and swings out in a slide.
     */
    followLead: 0.7,
    rollDamping: 3.5,
    fovHIdle: 88,
    /**
     * Speed is sold by the FOV now that the car holds its distance: fovHFast
     * at top speed. Only the part above fovHFastMin (the speed FOV before
     * W1.1) scales with the camera-motion setting, so a player who turns it
     * down, or prefers reduced motion, keeps the old 2° zoom at most.
     */
    fovHFast: 97,
    fovHFastMin: 90,
    fovBrake: 0.5,
    onboardLookAhead: 55,
    onboardLookHeight: 1.0,
    onboardLookDamping: 14,
    /**
     * Onboard horizontal FOV (°), constant: no speed zoom, no braking squeeze.
     * onboardFovH is the broadcast style's („Като по телевизията“, and the
     * camera's own default): Driver's Eye footage reads as ~70–80°, and at 75
     * the wheel's body spans ~44% of a 16:9 frame in cockpit.js 'close'.
     * onboardFovPilot is the pilot style's („Като пилот“), with more periphery.
     * 'full' fits the whole wheel, grips and all, in ~45% whatever the FOV
     * (the grips' floor binds): measured in frame at 70–105° on 1366x657,
     * 1536x730, 1440x900 and 1920x1080 (living plan v2 §12). The slider spans
     * onboardFovMin..onboardFovMax. Index.vue mirrors these literals
     * (GamePageTest checks the drift).
     */
    onboardFovH: 75,
    onboardFovPilot: 90,
    onboardFovMin: 70,
    onboardFovMax: 105,
    /**
     * Constant pitch of the onboard view below the chassis (rad): the adopted
     * framing's 7° (cockpitFraming ONBOARD_FRAMING, car spec §5.6 R1). The
     * horizon then sits ~38% from the top of a 16:9 frame at 86° (35.8% at
     * the broadcast style's 75°, 39.1% at the pilot's 90°), as a helmet
     * camera tilted towards the road ahead sees it; the P26 nose reads above
     * the wheel and the cockpit's 'full' framing (cockpit.js) fits the whole
     * wheel at x0.99 of its size at 86° (x0.79 at 75°) from 16:9 to 2.1:1.
     */
    onboardPitch: (ONBOARD_FRAMING.pitchDeg * Math.PI) / 180,
    /**
     * Vertical cap (°): Hor+ everywhere, but 4:3 tablets and narrow windows get
     * no fisheye. 73 lets the whole 70..105 range through at 16:9 (105° is
     * 72.5° vertical there), so no step of the slider is dead on a desktop.
     * The chase's speed zoom stops at it too (chaseVerticalFov).
     */
    onboardFovVMax: 73,
    /**
     * Widest horizontal FOV (°) the onboard Hor+ mode (setOnboardHorPlus) may
     * open. The slider means the horizontal FOV at 16:9; with Hor+ a wider
     * screen keeps the 16:9 vertical and sees more to the sides, up to this.
     * A 2.1:1 laptop at the 75° default then sees ~84.5° (~99.6° at the pilot's 90°).
     */
    onboardHorPlusMaxFovH: 100,
    // How far the head levels towards the horizon against bank, crest and
    // body roll is the style's rigBlend (onboardStyle.js: 0.18 broadcast,
    // 0.30 pilot), which replaced onboardRigBlend.
    /**
     * Head yaw limit (rad) below 20 m/s (15°: the halo and the side pads stop
     * the helmet there) and above 70 m/s; separate from the chase maxYawOffset.
     */
    onboardMaxYaw: 0.26,
    onboardMaxYawFast: 0.14,
    /** Head yaw damping (1/s, MathUtils.damp). */
    onboardYawDamping: 3.5,
    /**
     * Look-to-apex: a racing driver's head yaw follows the car's yaw rate
     * ~0.9 s ahead (r = 0.94). Yaw = lead × speed × mean racing-line
     * curvature over [from, to] seconds ahead, i.e. that future yaw rate.
     */
    onboardYawLead: 0.4,
    onboardApexFrom: 0.4,
    onboardApexTo: 1.4,
    /** Head yaw lead from the yaw rate (s) and towards the velocity vector in a slide. */
    onboardYawRateLead: 0.08,
    onboardSlipLook: 0.25,
    /** Steering ratio (wheel rad per front-wheel rad), lock (rad) and damping (1/s). */
    wheelRatio: 5.5,
    wheelLock: 1.9,
    wheelDamping: 18,
    corridorMargin: 5,
    corridorMarginStreet: 0.9,
    floorClearance: 1.4,
    tunnelClearance: 3.0,
    maxYawOffset: 0.2,
});

/**
 * Праг, над който проекционната матрица се преизчислява (градуси). По-широк
 * от 0.01: при почти постоянна скорост да не пресмятаме матрицата всеки кадър.
 */
const FOV_EPSILON = 0.05;

/** Праг за известяване на сенките (CSM updateFrustums) при промяна на FOV. */
const FOV_NOTIFY_EPSILON = 0.5;

/** Hor+ keeps the vertical FOV of this aspect on wider screens (onboard). */
const HOR_PLUS_ASPECT = 16 / 9;

/**
 * The onboard camera's vertical FOV for a horizontal setting. By default the
 * setting is the horizontal FOV at every aspect and the vertical follows,
 * capped at onboardFovVMax. With `horPlus` a screen wider than 16:9 keeps the
 * 16:9 vertical instead (it sees more to the sides, the cockpit keeps its
 * size) until the horizontal reaches onboardHorPlusMaxFovH; it never sees
 * less than without it.
 *
 * @param {number} fovH Horizontal FOV setting, degrees.
 * @param {number} aspect
 * @param {boolean} [horPlus]
 * @param {Pick<typeof CHASE_TUNING, 'onboardFovVMax'|'onboardHorPlusMaxFovH'>} [tuning]
 * @returns {number} Vertical FOV, degrees.
 */
export function onboardVerticalFov(fovH, aspect, horPlus = false, tuning = CHASE_TUNING) {
    const tanH = Math.tan(THREE.MathUtils.degToRad(fovH) / 2);
    let tanV = tanH / aspect;
    if (horPlus && aspect > HOR_PLUS_ASPECT) {
        const widest = Math.tan(THREE.MathUtils.degToRad(tuning.onboardHorPlusMaxFovH) / 2) / aspect;
        tanV = Math.max(tanV, Math.min(tanH / HOR_PLUS_ASPECT, widest));
    }
    return Math.min(tuning.onboardFovVMax, THREE.MathUtils.radToDeg(2 * Math.atan(tanV)));
}

/**
 * @param {number} fovH Horizontal FOV, degrees.
 * @param {number} aspect
 * @returns {number} The vertical FOV of that horizontal one, degrees.
 */
function verticalFov(fovH, aspect) {
    return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / aspect));
}

/**
 * The chase camera's vertical FOV for a horizontal one. The speed zoom stops
 * at onboardFovVMax (97° is 80.6° vertical on a 4:3 tablet), but never below
 * the idle FOV's vertical: a narrow window keeps the framing it always had
 * and only loses the zoom. Nothing changes from 16:10 to 21:9.
 *
 * Portrait (W4.13: a narrow window, a 9:16 or 4:5 capture) is capped at
 * PORTRAIT_FOV_V_MAX from 5:6 down; the cap rises linearly to fovHIdle at
 * 1:1, so a window crossing square sees no step. From 1:1 up the formula
 * above never exceeds fovHIdle (with onboardFovVMax under it), so the third
 * term never binds there: landscape is unchanged bit for bit.
 *
 * @param {number} fovH Horizontal FOV, degrees.
 * @param {number} aspect
 * @param {Pick<typeof CHASE_TUNING, 'onboardFovVMax'|'fovHIdle'>} [tuning]
 * @returns {number} Vertical FOV, degrees.
 */
export function chaseVerticalFov(fovH, aspect, tuning = CHASE_TUNING) {
    return Math.min(
        verticalFov(fovH, aspect),
        Math.max(tuning.onboardFovVMax, verticalFov(tuning.fovHIdle, aspect)),
        PORTRAIT_FOV_V_MAX + (tuning.fovHIdle - PORTRAIT_FOV_V_MAX) * Math.max(0, 6 * aspect - 5),
    );
}

/**
 * The chase's vertical cap on a portrait canvas, degrees (W4.13,
 * chaseVerticalFov): 9:16 was 119.6° at the idle 88°, a fisheye no phone
 * video has; close to the 57–65° a 16:9 frame spans between idle and top
 * speed. A module constant, not a CHASE_TUNING key: a key's name would ship
 * in the Game chunk three times.
 */
export const PORTRAIT_FOV_V_MAX = 65;

/**
 * The chase under 'story' (W4.13, setCaptureFraming): closer and lower than
 * the live chase, so a 9:16 capture holds the car 60–65 % down the frame like
 * a phone video. followLead 0.9 leaves a third of the live chase's speed
 * fall-back (the live 0.7 sits 3.7 m further back at 80 m/s): the car's centre
 * stays 61–64 % down from parked to top speed. Not for 'feed': 4:5 is wide
 * enough that from here a kerb beside the car flashed at Spielberg's first
 * corner, which the live chase leaves outside (LD-A131 §1 D).
 */
export const CAPTURE_CHASE = { distance: 6, height: 1.9, followLead: 0.9 };

/** Скок на болида между два кадъра, над който хинтовете се забравят (m). */
const JUMP_RESET = 20;

/** Look-to-apex never averages more than this many track points (~240 m). */
const MAX_APEX_POINTS = 60;

/** Distance of the flow (focus-of-expansion) point along the velocity (m). */
const FLOW_DISTANCE = 100;

/**
 * The head cancels BUZZ_HEAD_ISOLATION (carLife.js, living car F1) of the
 * chassis' idle buzz (rig._dyn.buzzPitch/buzzRoll): the neck and seat absorb
 * it, so the world shimmers at 0.55 of the buzz and the cockpit moves 0.45
 * of it in the frame. The levelling slerp (the style's rigBlend) cancels
 * rigBlend of whatever reaches it too, so while it runs the isolation before
 * it is the smaller levelledIsolation(rigBlend): the view keeps 0.55 either way.
 */
const BUZZ_WORLD_SHARE = 1 - BUZZ_HEAD_ISOLATION;

/**
 * Isolation applied before a levelling slerp of `rigBlend`, so that
 * (1 − rigBlend)(1 − isolation) = BUZZ_WORLD_SHARE; 0 once the levelling
 * alone takes that much out.
 *
 * @param {number} rigBlend 0..1
 * @returns {number}
 */
function levelledIsolation(rigBlend) {
    return rigBlend < 1 ? Math.max(0, 1 - BUZZ_WORLD_SHARE / (1 - rigBlend)) : 0;
}

/** Impact kick that starts to jolt the camera, and the one that jolts it fully (T4). */
const JOLT_KICK_FROM = 0.1;
const JOLT_KICK_TO = 0.5;

/**
 * Slots of the camera's per-frame scalars (createChaseCamera's `S`): the
 * smoothed roll and FOV, head yaw and wheel angle, the acceleration
 * estimate, the impact kick, the last car pose (LAST_X, LAST_Z, HEADING:
 * the last update's or snap's, which carProj projects), the effect clock
 * and the draft, plus the onboard frame's speed and slip, the targets the
 * helpers write (no double passed to or returned from a call that may not
 * be inlined: it would be boxed) and the buzz isolation with and without
 * the levelling (levelledIsolation; both slots, so the pick stays a double).
 */
const ROLL = 0;
const FOV_H = 1;
const NOTIFIED_FOV = 2;
const DRAFT = 3;
const HEAD_YAW = 4;
const WHEEL_ANGLE = 5;
const G_LONG = 6;
const G_LAT = 7;
const PREV_V = 8;
const ACCUM_DT = 9;
const RAW_LONG = 10;
const KICK = 11;
const LAST_X = 12;
const LAST_Z = 13;
const EFFECT_TIME = 14;
const SPEED = 15;
const SLIP = 16;
const YAW_TARGET = 17;
const STEER_TARGET = 18;
const HEADING = 19;
const LEVELLED_ISOLATION = 20;
const FREE_ISOLATION = 21;
const SCALAR_SIZE = 22;

/** Slots of the chassis-life sample read from rig._dyn each onboard frame. */
const LIFE_PITCH = 0;
const LIFE_ROLL = 1;
const LIFE_JITTER = 2;

const UP = new THREE.Vector3(0, 1, 0);
const TWO_PI = Math.PI * 2;
/** The camera looks down −Z, the car faces +Z: the chassis eye frame is body × Ry(π). */
const YAW_PI = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);

/**
 * @typedef {object} ChaseCameraOptions
 * @property {object} [circuit] Профил на пистата (streetWalls, tunnel) за коридорната клампа
 * @property {object} [rig] Ригът на болида (root/body/helmet, optional glbBody + setOnboardView)
 * @property {THREE.Object3D} [halo] The cockpit group — a CHILD OF THE CAMERA, visible only in
 *           'onboard'. Its position/quaternion are owned here (chassis lock); the camera itself
 *           must live in world space (a direct child of the scene, or parentless).
 * @property {THREE.Object3D} [steeringWheel] Воланът в кокпита — rotation.z се пише тук
 * @property {boolean} [lowPower] Телефон: шейкът наполовина
 * @property {(fovVertical: number) => void} [onFovChange] При |ΔFOV| > 0.5° (сенчестите фрустуми)
 * @property {Partial<typeof CHASE_TUNING>} [tuning]
 */

/**
 * @typedef {object} ChaseCamera
 * @property {'chase'|'onboard'} mode
 * @property {(dt: number, render: object, sim: object, out?: object, mode?: 'chase'|'onboard') => void} update
 * @property {(state: object, surface: {height: number}) => void} snap
 * @property {(mode: 'chase'|'onboard') => void} setMode
 * @property {(strength: number, dirX: number, dirZ: number) => void} kick
 * @property {(strength: number, sourceX: number, sourceZ: number) => void} kickFrom
 * @property {(mode: 'broadcast'|'pilot') => void} setOnboardStyle The onboard style (onboardStyle.js);
 *           invalid modes are ignored. The halo and FOV overrides survive a switch
 * @property {() => 'broadcast'|'pilot'} getOnboardStyle The style in use ('broadcast' by default)
 * @property {(mode: 'shown'|'ghost'|'hidden'|null) => void} setHaloColumn Halo pillar in onboard (forwarded
 *           to rig.setOnboardView); null follows the style
 * @property {() => 'shown'|'ghost'|'hidden'} getHaloColumn The halo column mode in effect
 * @property {(scale: number) => void} setMotionScale Camera-motion setting 0..1 (× reduced motion); 1 = default
 * @property {(hDeg: number|null) => void} setOnboardFov Onboard horizontal FOV, 70..105, null = the style's
 *           (CHASE_TUNING.onboardFovH broadcast, onboardFovPilot pilot); any non-number is null
 * @property {() => number} getOnboardFov The onboard horizontal FOV in effect (°)
 * @property {(on: boolean) => void} setOnboardHorPlus Onboard only: screens wider than 16:9 keep the
 *           16:9 vertical FOV (onboardVerticalFov). Off by default; the cockpit's 'full' framing turns it on
 * @property {(mode: 'story'|'feed'|null) => void} setCaptureFraming W4.13: 'story' (9:16) puts the chase on
 *           CAPTURE_CHASE; 'feed' (4:5), null, or anything else, is the live chase. A change in chase
 *           is a cut; the portrait FOV cap follows the canvas, not this
 * @property {boolean} framed A capture framing is on, 'story' or 'feed': the car drives through the low place
 *           of a clip's strip (E-4, LD-A131 §1 D)
 * @property {(amount: number) => void} setDraft Slipstream strength 0..1 for the onboard wind buffet
 * @property {(dir: number, fromGear: number, load?: number) => void} shiftKick Onboard only: the head's
 *           kick on a gear change (dir +1 up, −1 down; the gear being left; load 1 or 0.35)
 * @property {(kind: 'tearOff') => void} nudgeHead Onboard only: the tear-off pull on the head
 * @property {(dt: number) => void} holdParked Onboard only, for frames without update() (the start
 *           procedure): the head settles, the eye follows rig.body, the chassis buzz reaches the view,
 *           levelled as update() levels it (no step at lights out)
 * @property {number} jolt 0..1 how hard the onboard camera was just hit (0 in chase; post-pass jello)
 * @property {number} distance Lap distance of the car's projection, m (refreshed every update)
 * @property {number} speed |vForward| of the last update, m/s
 * @property {number} cut Integer, +1 on every discontinuity of the view: snap, a mode change, a
 *           teleport, an onboard style / FOV / halo / Hor+ change (post passes drop their history)
 * @property {() => number} fovVertical
 * @property {THREE.Vector3} lookTarget Точката на погледа (фокус на motion blur в бордовата)
 * @property {THREE.Vector3} flowTarget A world point 100 m out along the velocity (the focus of
 *           expansion). Refreshed only while mode === 'onboard'; stale in 'chase' — check the mode.
 * @property {import('./headMotion.js').HeadMotionOutput} head Last onboard head offsets (read-only)
 * @property {number} rumble Кербовият хийв на болида (m) за rig.body.position.y
 * @property {number} speedRatio smootherstep(|v| / maxSpeed) от последния update
 * @property {number} gLong Изгладено надлъжно ускорение (m/s²)
 * @property {number} gLat Изгладено странично ускорение (m/s²)
 * @property {() => void} dispose
 */

/**
 * @param {THREE.PerspectiveCamera} camera
 * @param {import('./track.js').Track} track
 * @param {ChaseCameraOptions} [options]
 * @returns {ChaseCamera}
 */
export function createChaseCamera(camera, track, options = {}) {
    const circuit = options.circuit ?? null;
    const rig = options.rig ?? null;
    const halo = options.halo ?? null;
    const steeringWheel = options.steeringWheel ?? null;
    const lowPower = options.lowPower === true;
    const onFovChange = typeof options.onFovChange === 'function' ? options.onFovChange : null;
    const T = { ...CHASE_TUNING, ...(options.tuning ?? {}) };
    const externalNear = camera.near;
    let hiddenHelmet = null;
    let helmetWasVisible = true;

    const streetWalls = circuit?.streetWalls === true;
    const tunnel = circuit?.tunnel ?? null;
    const shakeScale = lowPower ? 0.5 : 1;
    const lookAheadPoints = Math.max(1, Math.round(30 / track.spacing));

    // Per-frame scalars by the slots above (a closure `let` would box every
    // double written to it: ~0.2 KB of garbage per frame). Among them:
    //  - ROLL, FOV_H: the chase view's smoothed roll and FOV.
    //  - G_LONG, G_LAT, PREV_V, ACCUM_DT, RAW_LONG: ускорения (изгладени
    //    6/s). Надлъжното се акумулира между промени на vForward:
    //    state.vForward е от последния ТИК, на 240 Hz половината кадри го
    //    виждат непроменен → наивното Δv/dt редува 0 и 2a.
    //  - KICK, LAST_X, LAST_Z: удар (0..1, гасне exp(−9t)); последната
    //    позиция на болида дава посоката при kickFrom (контакт с друга кола).
    //  - HEAD_YAW, WHEEL_ANGLE: the onboard head yaw and wheel angle.
    const S = new Float64Array(SCALAR_SIZE);
    S[FOV_H] = T.fovHIdle;

    // Изгладено състояние на камерата (persistent) — нищо от него не се чете
    // обратно от camera.position.
    const smoothPos = new THREE.Vector3();
    const lookTarget = new THREE.Vector3();
    const flowTarget = new THREE.Vector3();
    let hasLook = false;
    // `look` holds the onboard look point of the last car pose (updateOnboard
    // or an onboard snap): holdParked levels towards it without recomputing.
    // carPosed: a snap or update has set the car pose (S[LAST_X…], carProj).
    let onboardLook = false;
    let carPosed = false;

    // Onboard style (onboardStyle.js) and the player's overrides on top of it
    // (null = follow the style). haloColumn and onboardFov are the values in
    // effect; kickGain and rigBlend are the style's.
    let onboardStyle = 'broadcast';
    let style = ONBOARD_STYLES[onboardStyle];
    let haloOverride = null;
    let fovOverride = null;
    let kickGain = style.kick;
    let rigBlend = style.rigBlend;
    S[LEVELLED_ISOLATION] = levelledIsolation(rigBlend);
    S[FREE_ISOLATION] = BUZZ_HEAD_ISOLATION;

    // Player settings: camera-motion scale (1 = default) and the onboard FOV.
    // headScale is the head model's scale (× the phone's halved shake), kept
    // as a value so no fresh product is boxed into the call every frame.
    let motionScale = 1;
    let headScale = shakeScale;
    let onboardFov = styleFov();
    let onboardHorPlus = false;

    // Halo column in effect and what the rig was last told (K5).
    let haloColumn = style.haloColumn;
    let viewApplied = false;
    let appliedOnboard = false;
    let appliedColumn = 'shown';
    let appliedBody = null;

    // Onboard head: look-to-apex yaw, steering-wheel angle, motion model. Both
    // angles start on target — snap() sets them (Game and the TV director snap
    // right after every mode change and cut), else the first onboard update.
    const headMotion = createHeadMotion(track, { circuit });
    headMotion.setProfile(style.head);
    // The chassis-life sample of this frame (rig._dyn): buzz pitch, buzz
    // roll and the column jitter; 0 without a living rig.
    const life = new Float64Array(3);
    const headInput = {
        speed: 0,
        distance: 0,
        trackIndex: 0,
        along: 0,
        gLong: 0,
        gLat: 0,
        onKerb: false,
        kerbSide: 0,
        surface: null,
        draft: 0,
    };
    let onboardPrimed = false;
    let cockpitLocked = false;

    // Посоката на удара в XZ (силата е S[KICK]).
    const kickDir = new THREE.Vector2(0, 1);

    // Хинтирани проекции: колата (височина на погледа, кривина напред, кербов
    // прогрес) и целта на камерата (коридорът). Отделни хинтове — целта е
    // ~10 m зад колата, но на стек хеърпин може да се падне на другия клон.
    let carHint = null;
    let camHint = null;
    const carProj = {};
    const camProj = {};

    // Scratch — нула алокации на кадър.
    const target = new THREE.Vector3();
    const look = new THREE.Vector3();
    const right = new THREE.Vector3();
    const origin = new THREE.Vector3();
    const eyeDesign = new THREE.Vector3();
    const eyeLocal = new THREE.Vector3();
    const designEyeWorld = new THREE.Vector3();
    const chassisQuat = new THREE.Quaternion();
    const yawQuat = new THREE.Quaternion();
    const lookQuat = new THREE.Quaternion();
    const headQuat = new THREE.Quaternion();
    // Rotation about the camera's own X: negative looks down.
    const pitchQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -T.onboardPitch);
    const invQuat = new THREE.Quaternion();
    const headEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const isolationEuler = new THREE.Euler(0, 0, 0, 'XYZ');
    const isolationQuat = new THREE.Quaternion();
    const lookMatrix = new THREE.Matrix4();
    const rotationMatrix = new THREE.Matrix4();
    // The chase's distance and height at rest and its followLead: T's, or
    // CAPTURE_CHASE's under 'story' (setCaptureFraming, the only writer).
    // Declared after every other local: declared early, it renamed every
    // minified local after it in the Game chunk (W4.13's byte line).
    let chasePreset = T;

    const api = {
        mode: 'chase',
        lookTarget,
        flowTarget,
        head: headMotion.output,
        rumble: 0,
        speedRatio: 0,
        gLong: 0,
        gLat: 0,
        jolt: 0,
        distance: 0,
        speed: 0,
        cut: 0,
        framed: false,
        update,
        snap,
        setMode,
        kick: applyKick,
        kickFrom,
        setOnboardStyle,
        getOnboardStyle: () => onboardStyle,
        setHaloColumn,
        getHaloColumn: () => haloColumn,
        setMotionScale,
        setOnboardFov,
        getOnboardFov: () => onboardFov,
        setOnboardHorPlus,
        setCaptureFraming,
        setDraft,
        shiftKick,
        nudgeHead,
        holdParked,
        fovVertical: () => camera.fov,
        refreshFov: applyFov,
        dispose,
    };

    /**
     * @param {'chase'|'onboard'} mode
     */
    function setMode(mode) {
        if (mode !== 'chase' && mode !== 'onboard') {
            return;
        }
        const changed = mode !== api.mode;
        api.mode = mode;
        syncCockpitVisibility();
        if (!changed) return;
        api.cut++;
        S[FOV_H] = mode === 'onboard' ? onboardFov : T.fovHIdle;
        applyFov();
        // Погледът да не замахне от старата точка.
        hasLook = false;
        onboardLook = false;
        // Nor the head from a pose it had in another session.
        headMotion.reset();
        onboardPrimed = false;
    }

    /**
     * The default onboard FOV of the current style (°).
     *
     * @returns {number}
     */
    function styleFov() {
        return clamp(onboardStyle === 'pilot' ? T.onboardFovPilot : T.onboardFovH, T.onboardFovMin, T.onboardFovMax);
    }

    /**
     * Resolves the halo column and FOV in effect (override ?? style) and
     * applies what changed: the rig's view at once, the FOV at once when
     * onboard (a settings change is feedback the player is waiting for).
     *
     * @returns {boolean} Whether the onboard view changed
     */
    function resolveOnboardView() {
        const nextHalo = haloOverride ?? style.haloColumn;
        const nextFov = fovOverride ?? styleFov();
        const changed = nextHalo !== haloColumn || nextFov !== onboardFov;
        haloColumn = nextHalo;
        onboardFov = nextFov;
        syncCockpitVisibility();
        if (changed && api.mode === 'onboard') {
            S[FOV_H] = onboardFov;
            applyFov();
        }
        return changed;
    }

    /**
     * The onboard style (camera-modes §0): its FOV and halo column unless
     * the player overrode them, its head gains, levelling and impact kick.
     * The overrides survive the switch (the page clears them when the player
     * picks another style). While onboard a switch is a cut: the view jumps.
     *
     * @param {'broadcast'|'pilot'} mode
     */
    function setOnboardStyle(mode) {
        if (!isOnboardStyle(mode) || mode === onboardStyle) {
            return;
        }
        onboardStyle = mode;
        style = ONBOARD_STYLES[mode];
        kickGain = style.kick;
        rigBlend = style.rigBlend;
        S[LEVELLED_ISOLATION] = levelledIsolation(rigBlend);
        headMotion.setProfile(style.head);
        resolveOnboardView();
        if (api.mode === 'onboard') {
            api.cut++;
        }
    }

    /**
     * Halo pillar in the onboard view. The GLB rig applies it (rig.setOnboardView);
     * the chase view and every other car are untouched.
     *
     * @param {'shown'|'ghost'|'hidden'|null} mode null follows the style; unknown modes are ignored
     */
    function setHaloColumn(mode) {
        if (mode === null || mode === undefined) {
            haloOverride = null;
        } else if (HALO_COLUMN_MODES.includes(mode)) {
            haloOverride = mode;
        } else {
            return;
        }
        if (resolveOnboardView() && api.mode === 'onboard') {
            api.cut++;
        }
    }

    /**
     * Camera-motion setting: scales the onboard head model (on top of the
     * phone's halved shake), look-to-apex and impacts, the chase shake and
     * the chase's speed zoom past fovHFastMin. Game folds
     * prefers-reduced-motion into it. 1 = the default behaviour.
     *
     * @param {number} scale 0..1
     */
    function setMotionScale(scale) {
        if (Number.isFinite(scale)) {
            motionScale = clamp(scale, 0, 1);
            headScale = motionScale * shakeScale;
        }
    }

    /**
     * @param {number|null} hDeg Horizontal onboard FOV in degrees, clamped to 70..105; null (or
     *        any non-number) = the style's, so a player who resets the slider follows retunes
     */
    function setOnboardFov(hDeg) {
        fovOverride = Number.isFinite(hDeg) ? clamp(hDeg, T.onboardFovMin, T.onboardFovMax) : null;
        if (resolveOnboardView() && api.mode === 'onboard') {
            api.cut++;
        }
    }

    /**
     * @param {boolean} on Hor+ for the onboard view (onboardVerticalFov); the chase view ignores it
     */
    function setOnboardHorPlus(on) {
        const next = on === true;
        if (next === onboardHorPlus) {
            return;
        }
        onboardHorPlus = next;
        if (api.mode === 'onboard') {
            // The cockpit re-frames from the live FOV: the change shows at once.
            const before = camera.fov;
            applyFov();
            if (camera.fov !== before) {
                api.cut++;
            }
        }
    }

    /**
     * W4.13's capture framing. A change in chase is a cut: the next update()
     * opens at the new framing at once (a paused replay updates with dt 0, so
     * a still gets it too) and the post passes drop their history. Onboard
     * keeps its view; the chase takes the framing at the next switch.
     *
     * @param {'story'|'feed'|null} mode 'story' (9:16) is CAPTURE_CHASE;
     *        'feed' (4:5), null, or anything else, is the live chase
     */
    function setCaptureFraming(mode) {
        const preset = mode === 'story' ? CAPTURE_CHASE : T;
        api.framed = mode === 'story' || mode === 'feed';
        if (preset !== chasePreset) {
            chasePreset = preset;
            if (api.mode === 'chase') {
                hasLook = false;
                api.cut++;
            }
        }
    }

    /**
     * @param {number} amount Slipstream strength 0..1 (race.playerDraft; 0 in replays)
     */
    function setDraft(amount) {
        S[DRAFT] = Number.isFinite(amount) ? clamp(amount, 0, 1) : 0;
    }

    function syncCockpitVisibility() {
        const onboard = api.mode === 'onboard';
        const helmet = onboard ? rig?.helmet ?? null : null;
        if (hiddenHelmet !== helmet) {
            if (hiddenHelmet) hiddenHelmet.visible = helmetWasVisible;
            hiddenHelmet = helmet;
            if (helmet) helmetWasVisible = helmet.visible;
        }
        if (hiddenHelmet) hiddenHelmet.visible = false;
        if (halo) {
            halo.visible = onboard;
        }
        const near = onboard ? 0.045 : externalNear;
        if (camera.near !== near) {
            camera.near = near;
            camera.updateProjectionMatrix();
        }
        syncOnboardView(onboard);
    }

    /**
     * Tells the GLB rig about the view (the cockpit's own bead, headrest and
     * controls hidden onboard, halo column mode)
     * only when something changed — including a model that finished loading
     * after the player picked the cockpit.
     *
     * @param {boolean} onboard
     */
    function syncOnboardView(onboard) {
        if (rig === null || typeof rig.setOnboardView !== 'function') {
            return;
        }
        const body = rig.glbBody ?? null;
        if (viewApplied && onboard === appliedOnboard && haloColumn === appliedColumn && body === appliedBody) {
            return;
        }
        viewApplied = true;
        appliedOnboard = onboard;
        appliedColumn = haloColumn;
        appliedBody = body;
        rig.setOnboardView(onboard, haloColumn);
    }

    /**
     * The eye the cockpit geometry is authored for, in the body frame: the
     * live helmet (a model can attach after the cockpit was chosen) plus
     * DESIGN_EYE_OFFSET; before any helmet exists, the P26 design eye
     * (DESIGN_EYE_BODY). The chassis-locked cockpit is anchored here.
     *
     * @param {THREE.Vector3} out
     * @returns {THREE.Vector3}
     */
    function designEye(out) {
        if (!rig?.helmet) {
            return out.set(DESIGN_EYE_BODY.x, DESIGN_EYE_BODY.y, DESIGN_EYE_BODY.z);
        }
        out.copy(rig.helmet.position);
        out.x += DESIGN_EYE_OFFSET.x;
        out.y += DESIGN_EYE_OFFSET.y;
        out.z += DESIGN_EYE_OFFSET.z;
        return out;
    }

    /**
     * Chassis eye frame for this frame: chassisQuat = body (or heading) × Ry(π),
     * designEyeWorld = the design eye, camera.position = design eye +
     * ONBOARD_EYE + the head offset (head-local: +x right, +z back).
     *
     * @param {object} state {x, z, heading}
     * @param {{height: number}} surface
     * @param {{x: number, y: number, z: number}|null} head
     */
    function placeOnboardEye(state, surface, head) {
        designEye(eyeDesign);
        // The head offset in a branch, not `head?.x ?? 0`: that boxed each
        // double every frame (same sums, same order).
        eyeLocal.set(eyeDesign.x + ONBOARD_EYE.side, eyeDesign.y + ONBOARD_EYE.lift, eyeDesign.z + ONBOARD_EYE.forward);
        if (head !== null) {
            eyeLocal.x -= head.x;
            eyeLocal.y += head.y;
            eyeLocal.z -= head.z;
        }
        if (rig !== null) {
            // updateCarRig е сложил root/body преди нас; световната матрица
            // обаче се смята чак при рендера — две матрици, евтино.
            rig.body.updateWorldMatrix(true, false);
            chassisRotation(rig.body.matrixWorld.elements);
            designEyeWorld.copy(eyeDesign).applyMatrix4(rig.body.matrixWorld);
            camera.position.copy(eyeLocal).applyMatrix4(rig.body.matrixWorld);
        } else {
            chassisQuat.setFromAxisAngle(UP, state.heading);
            origin.set(state.x, surface.height, state.z);
            designEyeWorld.copy(eyeDesign).applyQuaternion(chassisQuat).add(origin);
            camera.position.copy(eyeLocal).applyQuaternion(chassisQuat).add(origin);
        }
        chassisQuat.multiply(YAW_PI);
    }

    /**
     * chassisQuat = the rotation of a world matrix: Matrix4.decompose's
     * quaternion, the same arithmetic in the same order, but inline. decompose
     * returns its determinant and lengths through calls, which boxed ~11 B
     * a frame; only the determinant's sign is needed, and for the rig's
     * affine matrices that is the sign of the upper 3×3.
     *
     * @param {ArrayLike<number>} te Column-major elements (Matrix4.elements)
     */
    function chassisRotation(te) {
        const lengthX = Math.sqrt(te[0] * te[0] + te[1] * te[1] + te[2] * te[2]);
        const lengthY = Math.sqrt(te[4] * te[4] + te[5] * te[5] + te[6] * te[6]);
        const lengthZ = Math.sqrt(te[8] * te[8] + te[9] * te[9] + te[10] * te[10]);
        const det3 = te[0] * (te[5] * te[10] - te[9] * te[6])
            - te[4] * (te[1] * te[10] - te[9] * te[2])
            + te[8] * (te[1] * te[6] - te[5] * te[2]);
        const invX = 1 / (det3 < 0 ? -lengthX : lengthX);
        const invY = 1 / lengthY;
        const invZ = 1 / lengthZ;
        const re = rotationMatrix.elements;
        re[0] = te[0] * invX;
        re[1] = te[1] * invX;
        re[2] = te[2] * invX;
        re[4] = te[4] * invY;
        re[5] = te[5] * invY;
        re[6] = te[6] * invY;
        re[8] = te[8] * invZ;
        re[9] = te[9] * invZ;
        re[10] = te[10] * invZ;
        chassisQuat.setFromRotationMatrix(rotationMatrix);
    }

    /**
     * Chassis lock: the cockpit group's world pose becomes the unshaken design
     * eye of the chassis, whatever the head did. The group is a camera child,
     * so its local pose is camera⁻¹ × chassis. Without a rig there is no GLB
     * to stay in register with: the cockpit stays camera-fixed.
     */
    function lockCockpit() {
        if (halo === null) {
            return;
        }
        if (rig === null) {
            releaseCockpit();
            return;
        }
        invQuat.copy(camera.quaternion).invert();
        halo.quaternion.copy(invQuat).multiply(chassisQuat);
        halo.position.copy(designEyeWorld).sub(camera.position).applyQuaternion(invQuat);
        cockpitLocked = true;
    }

    function releaseCockpit() {
        if (halo === null || !cockpitLocked) {
            return;
        }
        halo.position.set(0, 0, 0);
        halo.quaternion.identity();
        cockpitLocked = false;
    }

    /**
     * Front-wheel angle (rad): sim out.steerAngle (includes the counter-steer
     * assist), else the replay's steer, which is ALREADY the kinematic angle
     * over maxSteerAngle — applying the speed falloff again would freeze the
     * wheel at speed.
     *
     * @param {object|undefined} out
     * @param {object} render
     * @returns {number}
     */
    function frontWheelAngle(out, render) {
        if (Number.isFinite(out?.steerAngle)) {
            return out.steerAngle;
        }
        const steer = render.steer;
        return Number.isFinite(steer) ? steer * CAR.maxSteerAngle : 0;
    }

    /**
     * The steering wheel's target angle → S[STEER_TARGET].
     *
     * @param {object|undefined} out
     * @param {object} render
     */
    function wheelTarget(out, render) {
        S[STEER_TARGET] = clamp(frontWheelAngle(out, render) * T.wheelRatio, -T.wheelLock, T.wheelLock);
    }

    /**
     * Head yaw target (rad, + = look left) for carProj's point: the yaw rate
     * the racing line asks for ~0.9 s ahead (speed × curvature; + curvature is
     * a right-hander = −X, + yaw looks towards +X, hence the minus), led by
     * the current yaw rate, and along the velocity in a slide (+β = moving
     * left of the nose = + yaw). Parked, there is no future yaw rate to follow.
     *
     * The curvature is read forward in track order, so the apex term fades
     * out as the nose turns across the track (after a spin those corners are
     * behind the car; full weight within 60°) and while reversing. The
     * reverse fade is continuous: a parked car's vForward dithers around 0.
     *
     * The frame's speed and slip angle are S[SPEED] and S[SLIP]; the target
     * goes to S[YAW_TARGET].
     *
     * @param {object} render {heading, vForward, yawRate}
     */
    function onboardYawTarget(render) {
        const speed = S[SPEED];
        const slipAngle = S[SLIP];
        const index = carProj.index;
        const heading = render.heading;
        const alongTrack = Math.sin(heading) * track.tx[index] + Math.cos(heading) * track.tz[index];
        const apexWeight =
            THREE.MathUtils.smoothstep(alongTrack, 0, 0.5) * THREE.MathUtils.smoothstep(render.vForward ?? 0, -2, 0);
        const apexCurv = apexWeight > 0
            ? apexWeight * meanCurvatureBetween(index, speed * T.onboardApexFrom, speed * T.onboardApexTo)
            : 0;
        const maxYaw = THREE.MathUtils.lerp(
            T.onboardMaxYaw,
            T.onboardMaxYawFast,
            THREE.MathUtils.smoothstep(speed, 20, 70)
        );
        S[YAW_TARGET] = clamp(
            (-T.onboardYawLead * speed * apexCurv + (render.yawRate ?? 0) * T.onboardYawRateLead + slipAngle * T.onboardSlipLook) *
                motionScale,
            -maxYaw,
            maxYaw
        );
    }

    /**
     * Залепя камерата зад болида веднага (старт, телепорт, край на реплей):
     * без изглаждане, без остатъчен шейк/удар/наклон.
     *
     * @param {object} state {x, z, heading, vForward}
     * @param {{height: number}} surface
     */
    function snap(state, surface) {
        const forwardX = Math.sin(state.heading);
        const forwardZ = Math.cos(state.heading);
        smoothPos.set(
            state.x - forwardX * chasePreset.distance,
            surface.height + chasePreset.height,
            state.z - forwardZ * chasePreset.distance
        );
        hasLook = false;
        S[ROLL] = 0;
        S[KICK] = 0;
        S[G_LONG] = 0;
        S[G_LAT] = 0;
        // The published G too: the start procedure renders without update(),
        // and the cockpit's shoulders would hold the pre-restart sway.
        api.gLong = 0;
        api.gLat = 0;
        S[RAW_LONG] = 0;
        S[ACCUM_DT] = 0;
        S[PREV_V] = state.vForward ?? 0;
        carHint = null;
        camHint = null;
        headMotion.reset();
        S[HEAD_YAW] = 0;
        wheelTarget(state.out, state);
        S[WHEEL_ANGLE] = S[STEER_TARGET];
        onboardPrimed = true;
        api.jolt = 0;
        api.speed = Math.abs(state.vForward ?? 0);
        api.cut++;
        // The car pose holdParked levels from (and kickFrom aims from) until
        // the next update. carHint stays null: the next update rescans anyway.
        S[LAST_X] = state.x;
        S[LAST_Z] = state.z;
        S[HEADING] = state.heading;
        const hint = Number.isInteger(state.trackIndexHint) ? state.trackIndexHint : null;
        projectOnTrack(track, state.x, state.z, hint, carProj);
        api.distance = carProj.distance;
        carPosed = true;
        onboardLook = false;

        // The mode's settled FOV, applied now (before the onboard eye, which
        // is framed for it). The grid's start procedure and the warm-up
        // render without update(), and a TV director (the attract demo, a
        // replay) writes camera.fov itself: without this its last zoom
        // (12°–50°) framed the first race's grid until lights out, then
        // popped to the chase FOV. G is zeroed above, so no brake term; the
        // speed FOV is update()'s, camera motion and all.
        S[FOV_H] = api.mode === 'onboard'
            ? onboardFov
            : T.fovHIdle + (T.fovHFastMin + (T.fovHFast - T.fovHFastMin) * motionScale - T.fovHIdle)
                * THREE.MathUtils.smootherstep(api.speed / CAR.maxSpeed, 0, 1);
        applyFov();

        // Кадърът преди първия update (warmup рендерите) да е смислен.
        camera.position.copy(smoothPos);
        camera.up.copy(UP);
        camera.lookAt(state.x, surface.height + 0.6, state.z);
        syncCockpitVisibility();
        if (api.mode === 'onboard') {
            // Every C press and replay cut ends here: start the head on its
            // apex yaw, or a cut in a corner swings the cockpit ~7° across the
            // frame over the next half second.
            S[SPEED] = api.speed;
            S[SLIP] = slipAngleOf(state.vLateral ?? 0, api.speed);
            onboardYawTarget(state);
            S[HEAD_YAW] = S[YAW_TARGET];
            placeOnboardEye(state, surface, null);
            readLife();
            // Levelled like the first driving frame (and the grid frames of
            // holdParked): no step in the view when the lights go out.
            aimOnboardLook();
            lookTarget.copy(look);
            hasLook = true;
            orientOnboard(null);
            steerWheel(null);
            // Not identity: the eye sits ONBOARD_EYE away from the design eye.
            lockCockpit();
        } else {
            releaseCockpit();
        }
    }

    /**
     * The onboard look point → `look`: 55 m down the head's line of sight
     * from the last car pose (S[LAST_X], S[LAST_Z], S[HEADING], carProj), at
     * the interpolated road height ahead (no 4 m steps).
     */
    function aimOnboardLook() {
        const lookYaw = S[HEADING] + S[HEAD_YAW];
        look.set(
            S[LAST_X] + Math.sin(lookYaw) * T.onboardLookAhead,
            heightAt(track, carProj.index, carProj.along + T.onboardLookAhead) + T.onboardLookHeight,
            S[LAST_Z] + Math.cos(lookYaw) * T.onboardLookAhead
        );
        onboardLook = true;
    }

    /**
     * Onboard only: the head's kick on a gear change (living wheel C). Game
     * calls it from the guarded shift latch; the kick lands on the head's
     * next substep and is gone within ~0.2 s. snap() and a mode change drop it.
     *
     * @param {number} dir +1 upshift, −1 downshift
     * @param {number} fromGear The gear being left
     * @param {number} [load] 1 at full throttle, 0.35 otherwise
     */
    function shiftKick(dir, fromGear, load = 1) {
        if (api.mode === 'onboard') {
            headMotion.impulseShift(dir, fromGear, load);
        }
    }

    /**
     * Onboard only: a nudge of the head from the driver's own action. The
     * one kind is 'tearOff' (visor spec F4: the left hand pulling a strip).
     * Scaled like the rest of the head (camera-motion setting).
     *
     * @param {'tearOff'} kind
     */
    function nudgeHead(kind) {
        if (api.mode === 'onboard' && kind === 'tearOff') {
            headMotion.impulseTug();
        }
    }

    /**
     * For frames rendered without update() (the start procedure): onboard,
     * the head settles with no input, the eye follows rig.body (updateCarRig
     * posed it this frame, idle buzz included), the head isolates part of
     * that buzz and the column jitter reaches the wheel. The view levels
     * towards the look point of the last car pose as update() does, so the
     * first driving frame continues the grid view without a step. The chase
     * view and a camera without a rig keep their last pose.
     *
     * @param {number} dt
     */
    function holdParked(dt) {
        if (api.mode !== 'onboard' || rig === null) {
            return;
        }
        // Parked, the look point stays put: computed once (the snap did, or
        // the first hold after a mode change), then only followed.
        if (!onboardLook && carPosed) {
            aimOnboardLook();
        }
        if (onboardLook) {
            if (!hasLook) {
                lookTarget.copy(look);
                hasLook = true;
            } else if (dt > 0) {
                lookTarget.lerp(look, 1 - Math.exp(-T.onboardLookDamping * dt));
            }
        }
        // Parked: no speed, no G, no surface; the lap distance stays put, so no road passes.
        headInput.speed = 0;
        headInput.gLong = 0;
        headInput.gLat = 0;
        headInput.onKerb = false;
        headInput.kerbSide = 0;
        headInput.surface = null;
        headInput.draft = 0;
        const head = headMotion.update(dt, headInput, headScale);
        placeOnboardEye(null, null, head);
        readLife();
        orientOnboard(head);
        steerWheel(head);
        api.speed = 0;
        refreshJolt(true);
        lockCockpit();
    }

    /**
     * api.jolt (T4): onboard, the head model's (a kerb strike) or the
     * impact kick's share, whichever is larger (light contacts never
     * wobble); 0 in chase. No arguments or return value in flight: nothing
     * to box on a per-frame call.
     *
     * @param {boolean} onboard
     */
    function refreshJolt(onboard) {
        if (!onboard) {
            api.jolt = 0;
            return;
        }
        const ramp = Math.min(1, Math.max(0, (S[KICK] - JOLT_KICK_FROM) / (JOLT_KICK_TO - JOLT_KICK_FROM)));
        const fromKick = Math.min(1, ramp * ramp * (3 - 2 * ramp) * kickGain) * motionScale;
        api.jolt = Math.max(headMotion.output.jolt, fromKick);
    }

    /**
     * Samples the chassis life car.js wrote on rig._dyn this frame (living
     * car F1/F6): 0 for a rig without it. Plain loads into a typed array.
     */
    function readLife() {
        const dyn = rig !== null ? rig._dyn : null;
        if (dyn === null || dyn === undefined) {
            life[LIFE_PITCH] = 0;
            life[LIFE_ROLL] = 0;
            life[LIFE_JITTER] = 0;
            return;
        }
        // `v - v === 0` holds for finite numbers only; garbage reads as 0.
        const pitch = dyn.buzzPitch;
        const roll = dyn.buzzRoll;
        const column = dyn.columnBuzz;
        const tyre = dyn.tyreJitter;
        life[LIFE_PITCH] = typeof pitch === 'number' && pitch - pitch === 0 ? pitch : 0;
        life[LIFE_ROLL] = typeof roll === 'number' && roll - roll === 0 ? roll : 0;
        life[LIFE_JITTER] = (typeof column === 'number' && column - column === 0 ? column : 0)
            + (typeof tyre === 'number' && tyre - tyre === 0 ? tyre : 0);
    }

    /**
     * The onboard orientation from placeOnboardEye's chassis frame: the head
     * isolation against the chassis buzz, the head yaw, the levelling towards
     * lookTarget (once there is one), the head model's rotations (none on a
     * snap) and the constant pitch last.
     *
     * @param {import('./headMotion.js').HeadMotionOutput|null} head
     */
    function orientOnboard(head) {
        camera.quaternion.copy(chassisQuat);
        const isolatePitch = life[LIFE_PITCH];
        const isolateRoll = life[LIFE_ROLL];
        if (isolatePitch !== 0 || isolateRoll !== 0) {
            // The body's buzz rotates it about its own +X (pitch) and +Z
            // (roll); the camera frame's X and Z are those axes reversed
            // (chassis × Ry(π)), so turning the camera by +k of each
            // takes k of the buzz back out of the view. The levelling below
            // takes rigBlend of the rest: k is smaller while it runs.
            const isolation = S[hasLook ? LEVELLED_ISOLATION : FREE_ISOLATION];
            isolationEuler.set(isolation * isolatePitch, 0, isolation * isolateRoll);
            camera.quaternion.multiply(isolationQuat.setFromEuler(isolationEuler));
        }
        yawQuat.setFromAxisAngle(UP, S[HEAD_YAW]);
        camera.quaternion.multiply(yawQuat);
        if (hasLook) {
            lookMatrix.lookAt(camera.position, lookTarget, UP);
            lookQuat.setFromRotationMatrix(lookMatrix);
            camera.quaternion.slerp(lookQuat, rigBlend);
        }
        // Head-model rotations after the levelling, so their budgets are exact;
        // the constant pitch last, so the levelling never pulls part of it back.
        if (head !== null) {
            headEuler.set(head.pitch, head.yaw, head.roll);
            headQuat.setFromEuler(headEuler);
            camera.quaternion.multiply(headQuat);
        }
        camera.quaternion.multiply(pitchQuat);
    }

    /**
     * The steering wheel: the damped angle plus the column jitter (the
     * head's road buzz, the chassis column buzz and tyre flat spots, summed
     * and capped at wheelJitterMax), inside ±wheelLock where the hands pose.
     *
     * @param {import('./headMotion.js').HeadMotionOutput|null} head null: no head motion (snap)
     */
    function steerWheel(head) {
        if (steeringWheel === null) {
            return;
        }
        const headJitter = head === null ? 0 : head.wheelJitter;
        const jitter = clamp(headJitter + life[LIFE_JITTER], -HEAD_MOTION_TUNING.wheelJitterMax, HEAD_MOTION_TUNING.wheelJitterMax);
        steeringWheel.rotation.z = clamp(S[WHEEL_ANGLE] + jitter, -T.wheelLock, T.wheelLock);
    }

    /**
     * Удар по посока (dirX, dirZ) — накъде да ритне камерата (от контакта
     * КЪМ колата). Нормалата на стената (sim out.wallHit.nx/nz) е точно това.
     *
     * @param {number} strength 0..1
     * @param {number} dirX
     * @param {number} dirZ
     */
    function applyKick(strength, dirX, dirZ) {
        const len = Math.hypot(dirX, dirZ);
        if (len > 1e-6) {
            kickDir.set(dirX / len, dirZ / len);
        }
        S[KICK] = Math.max(S[KICK], clamp01(strength));
    }

    /**
     * Удар от световна точка (контакт с друга кола): посоката е от контакта
     * към последната позиция на болида.
     *
     * @param {number} strength 0..1
     * @param {number} sourceX
     * @param {number} sourceZ
     */
    function kickFrom(strength, sourceX, sourceZ) {
        applyKick(strength, S[LAST_X] - sourceX, S[LAST_Z] - sourceZ);
    }

    /**
     * @param {number} dt Секунди
     * @param {object} render Интерполирано състояние {x, z, heading, vForward, vLateral, yawRate, steer}
     * @param {object} sim {surface: {height, gradient, bank}, trackIndexHint, onKerb, offSurface}
     * @param {object} [out] sim.state.out (ax, ay, steerAngle, kerbSide…) — по избор
     * @param {'chase'|'onboard'} [mode] Принудителен режим (реплей); иначе текущият
     */
    function update(dt, render, sim, out = undefined, mode = undefined) {
        if (mode !== undefined) {
            setMode(mode);
        }
        syncCockpitVisibility();

        const surface = sim.surface;
        const heading = render.heading;
        const vForward = render.vForward;
        const vLateral = render.vLateral ?? 0;
        const yawRate = render.yawRate ?? 0;
        const speed = Math.abs(vForward);
        const s = THREE.MathUtils.smootherstep(speed / CAR.maxSpeed, 0, 1);
        const forwardX = Math.sin(heading);
        const forwardZ = Math.cos(heading);
        // Дясната нормала на посоката (както track.nx/nz спрямо тангентата).
        const rightX = -forwardZ;
        const rightZ = forwardX;

        // Телепорт (recovery/сеек) без snap(): хинтовете биха останали на
        // стария клон — глобален скан за този кадър.
        const jumpX = render.x - S[LAST_X];
        const jumpZ = render.z - S[LAST_Z];
        // Squared: Math.hypot boxes its arguments on every call.
        if (carHint !== null && jumpX * jumpX + jumpZ * jumpZ > JUMP_RESET * JUMP_RESET) {
            carHint = null;
            camHint = null;
            api.cut++;
        }
        S[LAST_X] = render.x;
        S[LAST_Z] = render.z;
        S[HEADING] = heading;
        S[EFFECT_TIME] += dt;

        // ── Ускорения ─────────────────────────────────────────────────────
        S[ACCUM_DT] += dt;
        if (out !== undefined && Number.isFinite(out.ax)) {
            S[RAW_LONG] = out.ax;
            S[ACCUM_DT] = 0;
        } else if (vForward !== S[PREV_V] || S[ACCUM_DT] > 0.05) {
            S[RAW_LONG] = S[ACCUM_DT] > 0 ? clamp((vForward - S[PREV_V]) / S[ACCUM_DT], -50, 50) : 0;
            S[PREV_V] = vForward;
            S[ACCUM_DT] = 0;
        }
        const rawLat =
            out !== undefined && Number.isFinite(out.ay) ? out.ay : clamp(yawRate * vForward, -40, 40);
        const kg = 1 - Math.exp(-6 * dt);
        S[G_LONG] += (S[RAW_LONG] - S[G_LONG]) * kg;
        S[G_LAT] += (rawLat - S[G_LAT]) * kg;
        const brakeAmt = clamp01(-S[G_LONG] / 35);

        // ── Проекция на колата: поглед по височината на трасето НАПРЕД ──
        if (carHint === null && sim.trackIndexHint !== null && sim.trackIndexHint !== undefined) {
            carHint = sim.trackIndexHint;
        }
        projectOnTrack(track, render.x, render.z, carHint, carProj);
        carHint = carProj.index;
        carPosed = true;
        const progressMeters = carProj.distance;
        api.distance = progressMeters;
        api.speed = speed;

        // Вектор на скоростта: β > 0 = плъзгане наляво (физиката: +vLateral е
        // по (cos h, −sin h) = −дясно). Камерата стои зад ВЕКТОРА, не зад носа.
        S[SPEED] = speed;
        S[SLIP] = Math.atan2(vLateral, Math.max(2, speed)); // slipAngleOf, without a call
        const slipAngle = S[SLIP];

        const isOnboard = api.mode === 'onboard';
        const k = 1 - Math.exp(-T.followDamping * dt);

        if (isOnboard) {
            updateOnboard(dt, render, sim, out, surface);
        } else {
            // Апексът: средна кривина на СЪСТЕЗАТЕЛНАТА линия 30 m напред → погледът
            // се измества към вътрешната страна на идващия завой (+ = надясно).
            const curvAhead = meanCurvatureAhead(carProj.index);
            // The lateral lead (the look's yaw offset, the apex shift) is tuned
            // for the idle 88° horizontal view. A portrait frame under the cap
            // is narrower (39.4° at 9:16, 54° at 4:5: the half-angle tangent
            // ×0.37 and ×0.53) and the car wider in it, so the lead shrinks
            // with aspect⁴ (×0.10 at 9:16, ×0.41 at 4:5; W4.13): under that
            // tangent ratio at every portrait aspect, which alone left a tyre
            // out of a 9:16 capture in 3.9 % of a Monaco lap. Exactly 1 from
            // 1:1 up.
            const lead = camera.aspect < 1 ? camera.aspect ** 4 : 1;
            const apexLateral = clamp(curvAhead * 55, -1.5, 1.5) * lead;
            const behindYaw = heading + clamp(slipAngle * 0.25, -T.maxYawOffset, T.maxYawOffset);
            const lookYaw =
                heading + clamp(slipAngle * 0.3 + yawRate * 0.12, -T.maxYawOffset, T.maxYawOffset) * lead;

            // ── Chase: цел зад вектора на скоростта ───────────────────────
            // Feed-forward (followLead): the camera settles
            // vForward·(1 − followLead)/followDamping behind the designed
            // distance. The target leads by what this frame's lerp leaves
            // behind, dt·(1 − k)/k of the speed (→ 1/followDamping as dt → 0;
            // a 0 s frame moves nothing either way), so that holds exactly at
            // 30 Hz and 144 Hz alike and dt jitter moves nothing at a steady
            // speed. A cut (no smoothed state yet) opens there at once.
            // vForward is signed: reversing, it trails.
            const distance = chasePreset.distance + T.distanceSpeed * s - T.distanceBrake * brakeAmt
                + vForward * ((1 - chasePreset.followLead) / T.followDamping - (hasLook ? (dt * (1 - k)) / (k || 1) : 0));
            const height = chasePreset.height + T.heightSpeed * s;
            // Леко встрани от плъзгането: задницата се вижда как излиза.
            const sideOffset = -slipAngle * 0.45;
            target.set(
                render.x - Math.sin(behindYaw) * distance + rightX * sideOffset,
                surface.height + height,
                render.z - Math.cos(behindYaw) * distance + rightZ * sideOffset
            );
            clampToCorridor(target);

            if (!hasLook) {
                smoothPos.copy(target);
            } else {
                smoothPos.lerp(target, k);
                // И изгладената позиция: в хеърпин тя реже хордата между две
                // клампнати цели и излиза през вътрешния керб/мантинела.
                clampToCorridor(smoothPos);
            }

            // The look point leads the same way along lookYaw, settling
            // vForward·(1 − followLead)/lookDamping short of lookAhead; its
            // height is read where it aims.
            const kLook = 1 - Math.exp(-T.lookDamping * dt);
            const ahead = T.lookAhead - vForward * ((1 - chasePreset.followLead) / T.lookDamping - (hasLook ? (dt * (1 - kLook)) / (kLook || 1) : 0));
            look.set(
                render.x + Math.sin(lookYaw) * ahead,
                heightAt(track, carProj.index, carProj.along + ahead) + T.lookHeight,
                render.z + Math.cos(lookYaw) * ahead
            );
            const ai = (carProj.index + Math.round(T.lookAhead / track.spacing)) % track.count;
            look.x += track.nx[ai] * apexLateral;
            look.z += track.nz[ai] * apexLateral;
            onboardLook = false;

            if (!hasLook) {
                lookTarget.copy(look);
                hasLook = true;
            } else {
                lookTarget.lerp(look, kLook);
            }

            camera.position.copy(smoothPos);
            camera.up.copy(UP);
            camera.lookAt(lookTarget);

            // Хоризонтът ляга с банкинга (0.55 от ъгъла) и леко с G. Знак:
            // bank > 0 сваля дясната страна; rotateZ е около +Z на камерата
            // (гледа назад) → отрицателен ъгъл накланя дясното надолу.
            const rollTarget = -(Math.atan(surface.bank ?? 0) * 0.25 + clamp(S[G_LAT] / 40, -1, 1) * 0.008);
            S[ROLL] += (rollTarget - S[ROLL]) * (1 - Math.exp(-T.rollDamping * dt));
        }

        // ── Шейк: върху презаписаната позиция, никога в изгладената ──────
        const t = S[EFFECT_TIME];
        const kickAmp = S[KICK] * (isOnboard ? 0.12 * kickGain : 0.5) * motionScale;
        // The camera's jolt for the broadcast rolling shutter (T4): a kerb
        // strike from the head model, or an impact from this kick.
        refreshJolt(isOnboard);
        S[KICK] *= Math.exp(-9 * dt);

        // Кербът: по ПРОГРЕСА на колата с периода на назъбеността (0.9 m) —
        // същата фаза като кика в sim и дрънченето в audio. Хийвът на болида
        // се изнася през api.rumble (car.js); в бордовата окото и кокпитът са
        // на body-то и го наследяват заедно, а вибрацията е в headMotion.
        let rumble = 0;
        if (sim.onKerb && speed > 8) {
            rumble = Math.sin((progressMeters * TWO_PI) / KERB_PERIOD) * 0.006 * Math.min(1, speed / 45);
        }
        api.rumble = rumble;

        // Удар: ритник по нормалата на контакта + завъртане, гаснещи.
        const kickOff = 0.35 * kickAmp * Math.sin(t * 40);

        if (isOnboard) {
            // The head model owns vibration and G; only an impact still throws
            // the head (the chassis lock keeps the cockpit on the car).
            if (kickAmp > 1e-6) {
                camera.position.x += kickDir.x * kickOff;
                camera.position.z += kickDir.y * kickOff;
                camera.rotateZ(0.06 * kickAmp * Math.sin(t * 35));
            }
        } else {
            // Микро-трептенето е почти незабележимо в chase. Силното движение на
            // камерата спрямо твърдото окачване караше самия болид да изглежда
            // сякаш се клати.
            const motionShake = 0.08 * shakeScale * motionScale;
            const a = (0.002 + 0.008 * s * s * s) * motionShake;
            let sy = a * (Math.sin(t * 37) + 0.6 * Math.sin(t * 53));
            const sx = 0.5 * a * Math.sin(t * 29);
            let roll = 0.0025 * s * s * Math.sin(t * 23) * motionShake;

            // Чакълът тресе камерата (по време — по прогреса би алиасирало на
            // 60 fps при 40 m/s).
            if (sim.offSurface === 'gravel' && speed > 4) {
                const gravel = (Math.sin(t * 43) * 0.02 + Math.sin(t * 61) * 0.012) * shakeScale;
                sy += gravel * 0.18 * motionScale;
            }
            sy += rumble * 0.08 * motionScale;
            roll += 0.06 * kickAmp * Math.sin(t * 35);

            right.set(1, 0, 0).applyQuaternion(camera.quaternion);
            camera.position.x += right.x * sx + kickDir.x * kickOff;
            camera.position.y += sy;
            camera.position.z += right.z * sx + kickDir.y * kickOff;
            camera.rotateZ(S[ROLL] + roll);
        }

        // ── FOV: хоризонтален, по аспект ─────────────────────────────────
        if (isOnboard) {
            // Constant: the cockpit is sized from the FOV, a zoom would breathe it.
            S[FOV_H] = onboardFov;
        } else {
            // The zoom past fovHFastMin follows the camera-motion setting.
            const fovFast = T.fovHFastMin + (T.fovHFast - T.fovHFastMin) * motionScale;
            const fovTarget = T.fovHIdle + (fovFast - T.fovHIdle) * s - T.fovBrake * brakeAmt;
            S[FOV_H] += (fovTarget - S[FOV_H]) * k;
        }
        applyFov();

        // Last: the final camera pose (head, levelling, impact) is known.
        if (isOnboard) {
            lockCockpit();
        } else {
            releaseCockpit();
        }

        api.speedRatio = s;
        api.gLong = S[G_LONG];
        api.gLat = S[G_LAT];
    }

    /**
     * Driver's Eye: the chassis frame from the rig, the head yawed towards
     * the apex and moved by the head model, levelled a little towards the
     * horizon; the steering wheel from the front-wheel angle.
     *
     * @param {number} dt
     * @param {object} render
     * @param {object} sim
     * @param {object|undefined} out
     * @param {{height: number, gradient?: number}} surface
     */
    function updateOnboard(dt, render, sim, out, surface) {
        const speed = S[SPEED];
        onboardYawTarget(render);
        wheelTarget(out, render);
        if (!onboardPrimed) {
            S[HEAD_YAW] = S[YAW_TARGET];
            S[WHEEL_ANGLE] = S[STEER_TARGET];
            onboardPrimed = true;
        } else {
            S[HEAD_YAW] = THREE.MathUtils.damp(S[HEAD_YAW], S[YAW_TARGET], T.onboardYawDamping, dt);
            S[WHEEL_ANGLE] = THREE.MathUtils.damp(S[WHEEL_ANGLE], S[STEER_TARGET], T.wheelDamping, dt);
        }

        headInput.speed = render.vForward;
        headInput.distance = carProj.distance;
        headInput.trackIndex = carProj.index;
        headInput.along = carProj.along;
        headInput.gLong = S[G_LONG];
        headInput.gLat = S[G_LAT];
        headInput.onKerb = sim.onKerb === true;
        headInput.kerbSide = Number.isFinite(out?.kerbSide) ? out.kerbSide : 0;
        headInput.surface = sim.offSurface ?? null;
        headInput.draft = S[DRAFT];
        const head = headMotion.update(dt, headInput, headScale);

        placeOnboardEye(render, surface, head);
        readLife();

        // Orientation (orientOnboard): chassis × head yaw, levelled towards a
        // look point 55 m down the head's line of sight (aimOnboardLook).
        aimOnboardLook();
        if (!hasLook) {
            lookTarget.copy(look);
            hasLook = true;
        } else {
            lookTarget.lerp(look, 1 - Math.exp(-T.onboardLookDamping * dt));
        }
        orientOnboard(head);

        // The hands pose against ±wheelLock: the road buzz never pushes past it.
        steerWheel(head);

        // Focus of expansion for the radial blur: along the velocity, on the
        // road's slope — not the nose, which points elsewhere in a slide.
        const vForward = render.vForward;
        const vLateral = render.vLateral ?? 0;
        const sinH = Math.sin(render.heading);
        const cosH = Math.cos(render.heading);
        let vx = sinH;
        let vz = cosH;
        if (speed > 2) {
            vx = (vForward * sinH + vLateral * cosH) / speed;
            vz = (vForward * cosH - vLateral * sinH) / speed;
        }
        const climb = Number.isFinite(surface.gradient) ? surface.gradient : 0;
        flowTarget.set(vx, climb * Math.sqrt(vx * vx + vz * vz), vz).normalize().multiplyScalar(FLOW_DISTANCE).add(camera.position);
    }

    /**
     * Коридорът: целта не излиза отвъд halfWidth + марж (0.9 m при плътни
     * мантинели, 5 m иначе), не потъва под пътя и не пробива тавана на тунела.
     *
     * @param {THREE.Vector3} v Целта (мутира се)
     */
    function clampToCorridor(v) {
        projectOnTrack(track, v.x, v.z, camHint, camProj);
        camHint = camProj.index;
        const i = camProj.index;
        const lateral = camProj.lateral;
        const maxLat = track.halfWidths[i] + (streetWalls ? T.corridorMarginStreet : T.corridorMargin);

        if (Math.abs(lateral) > maxLat) {
            const pull = lateral - Math.sign(lateral) * maxLat;
            v.x -= track.nx[i] * pull;
            v.z -= track.nz[i] * pull;
        }

        const clampedLateral = clamp(lateral, -maxLat, maxLat);
        const groundY = camProj.height - clampedLateral * track.bankSlope[i];
        if (v.y < groundY + T.floorClearance) {
            v.y = groundY + T.floorClearance;
        }
        if (tunnel !== null) {
            const d = camProj.distance;
            if (d >= tunnel.from - 8 && d <= tunnel.to + 8 && v.y > groundY + T.tunnelClearance) {
                v.y = groundY + T.tunnelClearance;
            }
        }
    }

    /**
     * Средна кривина на състезателната линия за следващите 30 m (+ = дясно).
     *
     * @param {number} index
     * @returns {number}
     */
    function meanCurvatureAhead(index) {
        const curv = track.raceCurv ?? track.curvature;
        if (!curv) {
            return 0;
        }
        let sum = 0;
        for (let n = 1; n <= lookAheadPoints; n++) {
            sum += curv[(index + n) % track.count];
        }
        return sum / lookAheadPoints;
    }

    /**
     * Mean racing-line curvature between two distances ahead (+ = right).
     *
     * @param {number} index
     * @param {number} fromMeters
     * @param {number} toMeters
     * @returns {number}
     */
    function meanCurvatureBetween(index, fromMeters, toMeters) {
        const curv = track.raceCurv ?? track.curvature;
        if (!curv) {
            return 0;
        }
        const first = Math.max(1, Math.round(fromMeters / track.spacing));
        const last = Math.min(first + MAX_APEX_POINTS, Math.max(first, Math.round(toMeters / track.spacing)));
        let sum = 0;
        for (let n = first; n <= last; n++) {
            sum += curv[(index + n) % track.count];
        }
        return sum / (last - first + 1);
    }

    /**
     * Хоризонтален → вертикален FOV по текущия аспект; матрицата само при
     * нужда. Onboard caps the vertical angle (tablets, narrow windows) and may
     * keep the 16:9 vertical on wider screens (onboardVerticalFov); the chase
     * caps its speed zoom there, and a portrait frame at PORTRAIT_FOV_V_MAX
     * (chaseVerticalFov). Also the
     * api's refreshFov, for Game.resize: a new aspect needs a new vertical
     * angle at once, since the grid and a paused game draw without update()
     * (a phone's stage rotates to landscape right after the КАРАЙ tap that
     * snapped the camera, which left a 129° portrait angle on the grid).
     */
    function applyFov() {
        const aspect = camera.aspect || 16 / 9;
        const fovV = api.mode === 'onboard'
            ? onboardVerticalFov(S[FOV_H], aspect, onboardHorPlus, T)
            : chaseVerticalFov(S[FOV_H], aspect, T);
        if (Math.abs(camera.fov - fovV) > FOV_EPSILON) {
            camera.fov = fovV;
            camera.updateProjectionMatrix();
        }
        if (onFovChange !== null && Math.abs(fovV - S[NOTIFIED_FOV]) > FOV_NOTIFY_EPSILON) {
            S[NOTIFIED_FOV] = fovV;
            onFovChange(fovV);
        }
    }

    function dispose() {
        api.mode = 'chase';
        syncCockpitVisibility();
        releaseCockpit();
        headMotion.reset();
        hasLook = false;
        onboardLook = false;
        S[KICK] = 0;
        api.jolt = 0;
    }

    return api;
}

/**
 * Интерполация на рендер състоянието между два тика — освен x/z/heading
 * и vForward/yawRate, за да не редува G-оценката 0/2a на високи честоти.
 * `prev` се снима с snapshotRender ПРЕДИ стъпките от кадъра.
 *
 * @param {object} render Целеви обект (преизползван)
 * @param {{x: number, z: number, heading: number, vForward: number, yawRate: number}} prev
 * @param {object} state Текущото състояние на симулацията
 * @param {number} alpha Остатък от акумулатора, [0..1)
 * @returns {object} render
 */
export function interpolateRender(render, prev, state, alpha) {
    Object.assign(render, state);
    let dHeading = state.heading - prev.heading;
    if (dHeading > Math.PI) dHeading -= TWO_PI;
    else if (dHeading < -Math.PI) dHeading += TWO_PI;
    render.x = prev.x + (state.x - prev.x) * alpha;
    render.z = prev.z + (state.z - prev.z) * alpha;
    render.heading = prev.heading + dHeading * alpha;
    render.vForward = prev.vForward + (state.vForward - prev.vForward) * alpha;
    render.yawRate = prev.yawRate + (state.yawRate - prev.yawRate) * alpha;
    return render;
}

/**
 * @param {{x: number, z: number, heading: number, vForward: number, yawRate: number}} prev
 * @param {object} state
 */
export function snapshotRender(prev, state) {
    prev.x = state.x;
    prev.z = state.z;
    prev.heading = state.heading;
    prev.vForward = state.vForward;
    prev.yawRate = state.yawRate;
}

/**
 * Slip angle of the velocity vector (rad, + = sliding towards the car's left).
 *
 * @param {number} vLateral m/s, physics convention (+ = left)
 * @param {number} speed |vForward|, m/s
 * @returns {number}
 */
function slipAngleOf(vLateral, speed) {
    return Math.atan2(vLateral, Math.max(2, speed));
}

/**
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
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
