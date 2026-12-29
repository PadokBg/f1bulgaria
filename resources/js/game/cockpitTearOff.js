import * as THREE from 'three';
import { CHASE_TUNING } from './camera.js';
import { ONBOARD_EYE } from './cockpitFraming.js';
import { GLOVE_SHADOW } from './cockpitHands.js';
import { TEAR_OFF, TEAR_OFF_EXIT } from './visorTimeline.js';

/**
 * The tear-off gesture on the driver's rig (visor spec F4, plan v2 HANDS R3):
 * the left hand lets go of the wheel, reaches past the left edge of the view
 * to the tab on the helmet, pulls the used film off the visor, brings it back
 * through the lower left, tucks it beside the seat and takes the wheel again.
 *
 * Presentation only (visor contract V1): it reads the visor's gesture object
 * (visorTimeline.js createGesture: active, t, aborting, abortT, exit,
 * filmDirt) and the cockpit's own transforms, and writes nothing but the
 * hands' left override, their drawn ranges, the free fist's visibility, its
 * film and three uniforms: the free glove's uSmear and uSurfaceD (fabricFree)
 * and the shared uHandSides.
 * No sim, race or input is touched; update() allocates nothing.
 *
 * Frames. Keys P0–P8 (TEAR_OFF_KEYS) place the hand's pinch (thumb and index,
 * TEAR_OFF_FILM.pinch), so at the tab the rest of the hand trails behind it,
 * out of view. They are chassis-locked (move with the car, like the wheel: an
 * NDC of the nominal onboard view at a real distance, or a real cockpit
 * point) or head-locked (points on the helmet, in the live camera's space).
 * Real metres become cockpit metres times the wheel's scale, about the eye.
 * Every key is turned into the hands' `forearms` frame each frame, so a
 * turning wheel, a moving head and a re-framed wheel all stay exact. P0 and
 * P8 are the live pinch on the grip: the release and the regrip blend against
 * it, so the hand leaves and finds the wheel where it is drawn.
 *
 * Paths. A centripetal Catmull-Rom through P1–P7 at the phase times of
 * visorTimeline TEAR_OFF (0.14 … 0.76 s; the return eased out, so the hand is
 * back in the lower left by ~0.62 s), then down the left side into the tuck
 * (eased out, there by TEAR_OFF_KEYS.tuckAt, held until the regrip at
 * 0.88 s); the glove turns from its grip through TEAR_OFF_POSES.reach and
 * .return and back; the regrip eases out with a ~3% overshoot, its move
 * across and down done early (REGRIP_ASIDE), so over the grip it only pushes
 * along the car. At t = 0 and t = TEAR_OFF.total the override is the attached
 * matrix, so the hand-over to the wheel's glove is exact.
 *
 * Light (TEAR_OFF_LIGHT). The free glove's light placement (uSurfaceD.x)
 * changes only while the glove and film are out of view: to its real place
 * at the helmet, back to the wheel's while tucked. Wherever the glove can be
 * seen near the grip it is lit exactly like the wheel's glove, so neither
 * the release nor the regrip pulses (review r3). Its shadow on the wheel
 * (uHandSides.x) follows the hand's distance from the grip.
 *
 * Measured by cockpit-hands-selftest at FOV 70/75/90/105 × 16:9, 21:9, 4:3
 * and 812×375 in 'full' and 'close': off screen from 0.36 to 0.54 s and over
 * the tuck's hold, on screen at 0.20 and 0.66 s, tucked inside the drawn tub
 * clear of the side pads, never behind a side pad on the way down, the
 * sleeve on the fist within 1 mm, the light placement never changing on a
 * frame the glove is in view, the regrip level with the grip wherever it
 * covers a quarter of its resting picture, and so is an abort from P2 on
 * that fires with the fist off it.
 *
 * View culling: with the view camera (the cockpit hanging from it, as in
 * Game) the free fist, and the film it holds, are not drawn while a
 * conservative bound (their bounding spheres) is outside the frustum.
 *
 * Abort (gesture.aborting): from wherever the hand is, back on the grip in
 * TEAR_OFF.abortRegrip (before the pull) or lateAbortRegrip (after it),
 * ABORT_EASE; the film is dropped. Up to P2 the hand comes straight back,
 * from P2 on level with the grip first, like the regrip.
 *
 * Known: a left thumb lean or left finger pull still running when a gesture
 * starts snaps to rest on its first frame (the free fist is the unleaned
 * authored glove). It needs the visor to start while the left actions rest.
 * The free fist's digits close round nothing (buildLegacyGlove `fist`): on
 * the first frames of the release their run-ons, which the grip hid, paint
 * over it, 14 mm each, while the hand lifts off.
 */

const TUCK_ARRIVAL = 0.84;

/** Keyframes (visor spec F4), for the left hand. */
export const TEAR_OFF_KEYS = deepFreeze({
    /** P1 − P0, cockpit-group metres: off the rim, up and towards the eye. */
    lift: [0, 0.035, 0.06],
    /** P2, chassis-locked: nominal-view NDC and real distance (m). */
    reach: { ndc: [-0.80, -0.20], distance: 0.30 },
    /** P3, head-locked camera-space real metres (about 63° left). */
    visor: [-0.20, 0.02, -0.10],
    /** P4, the tab on the helmet's left temple (about 76° left). */
    tab: [-0.14, 0.00, -0.035],
    /** P5, head-locked: the film pulled away. */
    pull: [-0.22, -0.04, -0.12],
    /**
     * P6, chassis-locked: back in the lower left with the film, at the spec's
     * NDC. On the P26 (the rim 5.5 cm under the design eye, the pads out of
     * every view) nothing hides the glove on its way down; nearer the middle,
     * at the slider's narrow end in 'close' the glove came back over the
     * left grip's picture (cockpit-hands-selftest).
     */
    back: { ndc: [-0.90, -0.55], distance: 0.32 },
    /**
     * P7, chassis-locked: the tuck down into the cockpit, in real
     * cockpit-group metres (design eye at the origin, −z forward). On screen
     * the hand leaves P6 down and to the left, towards the corner (review r3:
     * not towards the bottom centre). The glove and the film end inside the
     * drawn tub (inboard of its wall, above its floor, behind its bulkhead,
     * below the rim), clear of the side pads and out of view at every FOV
     * (the P26 view is pitched 7° and its eye sits 2 cm back, so the tuck is
     * 1.5 cm nearer the driver and 5 mm lower than on the old car). The fist
     * reaches ~10 cm outboard and ~15 cm below the pinch, so the tub leaves no
     * room further out or lower. The spec's NDC (−0.95, −1.35) at 0.45 m lies
     * 0.2–0.5 m outboard of the tub. cockpit-hands-selftest checks this
     * against the shell's tub and pad meshes.
     */
    tuck: { cockpit: [-0.05, -0.105, -0.075] },
    /**
     * Times of P1–P7 (s): the ends of release, mid-reach, reach, grab, pull,
     * return, and the tuck's arrival; the hand holds P7 until TEAR_OFF.regrip.
     */
    times: [TEAR_OFF.reach, 0.24, TEAR_OFF.grab, TEAR_OFF.pull, TEAR_OFF.return, TEAR_OFF.tuck, TUCK_ARRIVAL],
    /** The tuck's arrival (s): the hand lets go of the film there and holds P7, out of view, until the regrip. */
    tuckAt: TUCK_ARRIVAL,
});

/**
 * The free glove's light (review r3). uSurfaceD.x eases from fabric's (lit
 * at the physical wheel) to its real place (visor spec A1.8) over `away` and
 * back over `home` (s): both windows lie where cockpit-hands-selftest proves
 * the glove and film out of view at every framing (the tab, the tuck's
 * hold), so the placement never slides while the glove is seen. An abort
 * takes it back over the first `abortShare` of its regrip. The glove's shadow
 * on the wheel (uHandSides.x, desktop) is 1 on the grip and 0 once the pinch
 * is `shadowReach` glove metres off it (smoothstep).
 */
export const TEAR_OFF_LIGHT = deepFreeze({ away: [0.38, 0.52], home: [0.85, 0.87], abortShare: 0.2, shadowReach: 0.05 });

/**
 * Glove orientations (rad, applied in the glove's own axes after the grip's):
 * R_reach = R0·Rx(x)·Ry(y) from the release to the pull, R_return = R0·Rx(x)
 * for the return and the tuck (visor spec F4; tuned by eye).
 */
export const TEAR_OFF_POSES = deepFreeze({ reach: { x: -0.9, y: 0.5 }, return: { x: -0.4 } });

/** The regrip's ease-out-back constant: ~3% overshoot of the way back. */
export const REGRIP_OVERSHOOT = 0.9;

/**
 * Share of the regrip by which its move across and down (cockpit x and y) is
 * done, ease-out cubic; the way along the car (cockpit z) takes the whole
 * regrip with REGRIP_OVERSHOOT. The tuck is inboard and low, in the lap's
 * light; the grip sits by the tub's wall, whose shadow on a low side sun
 * leaves it in shade (cockpitLighting's opening test). A straight regrip
 * crossed that edge while the glove already covered its resting picture: on
 * phones ('close' 90°) it lost ~30% of its light over four frames, 14% in
 * one 60 Hz frame (cockpit-lighting-selftest allows 10%). Level with the
 * grip first, it comes up into its picture in the grip's own light
 * (cockpit-hands-selftest: wherever the fist covers a quarter of its resting
 * picture it is level with the grip, at every FOV and screen). A fifth, not
 * a quarter, since the P26's 7° view: at the slider's narrow end in 'close'
 * an abort from the return still had ~4 mm to go across when its way along
 * the car brought it over a quarter of its resting picture.
 */
export const REGRIP_ASIDE = 0.2;

/**
 * An abort's way back eases out exponentially at this rate, normalised to
 * land on the grip (at 5% of its first speed). Its speed falls by the same
 * share every frame, so the glove's smear fades over several frames; an
 * ease-out cubic dropped it in one, a 0.11-0.2 coverage pop on phones
 * (cockpit-lighting-selftest's tear-off measure with aborts). Up to P2
 * (TEAR_OFF_KEYS.times[1]) the hand is in view above the grip and comes
 * straight back; from P2 on (the helmet, the return, the tuck) it is level
 * with the grip first (REGRIP_ASIDE of the abort), so it never crosses the
 * tub wall's shadow edge over its resting picture.
 */
const ABORT_EASE = 3;

/**
 * The glove's motion smear (COCKPIT_SMEAR): the palm's displacement in the
 * cockpit group since the last frame, times `shutter` (half a frame: a 180°
 * shutter), at most `max` metres; none when a frame is longer than `maxDt`.
 */
export const TEAR_OFF_SMEAR = Object.freeze({ shutter: 0.5, max: 0.06, maxDt: 0.05 });

/**
 * The used film in the hand. A `size` strip in glove-local metres,
 * `segments` quads (40 triangles), pinched at `pinch` between thumb and index
 * and hanging along `hang` from `start` metres past it (the edge of the
 * thumb's pad, so the strip does not cross the thumb that holds it). It flutters `amplitude`·u^1.5·sin(2π(waves·u − f·t))
 * with f = min(baseHz + speedHz·v/speedRef, alias/dtAvg) Hz (below the
 * aliasing limit at 30 Hz), plus a twist. Colour: sky reflection × Fresnel ×
 * `reflect` (`reflect` + `edge` on its two long edges, where the cut film
 * catches the light) plus `dirt` × the film's dirt; alpha 0.10 + 0.55·F +
 * `edgeAlpha` on the edges + 0.35·dirt·noise.
 * The flutter moves its Fresnel at most `flicker` either way (photosensitivity:
 * ±20% of its own luminance over <2% of the screen).
 *
 * It hangs from the thumb's pad down and in (about 30° below the strip's
 * line across, where the wind and its weight take it), towards the middle
 * of the view, and paints over the free fist (`order` above FREE_FIST_ORDER): back in the
 * lower left with the film (P6) the fist fills the corner, and under it the
 * strip, its edge highlights and its dirt would not show (final review 2,
 * issue 7).
 */
export const TEAR_OFF_FILM = deepFreeze({
    size: [0.16, 0.045],
    segments: [10, 2],
    pinch: [-0.20, 0.036, 0.088],
    hang: [1, -0.55, 0.3],
    start: 0.016,
    order: 106.2,
    amplitude: 0.012,
    waves: 1.3,
    baseHz: 6,
    speedHz: 8,
    speedRef: 90,
    alias: 0.4,
    twist: 0.25,
    reflect: 0.8,
    edge: 2.4,
    edgeAlpha: 0.22,
    dirt: [0.16, 0.14, 0.11],
    flicker: 0.2,
});

/**
 * The 'toss' exit (owner switch, visorTimeline TEAR_OFF_EXIT; 'tuck' ships):
 * at TEAR_OFF.tossRelease the film leaves the hand upwards at `up` m/s,
 * blown rearwards at `drag`·v² m/s², spinning at `spin` rad/s, and is gone
 * `hideAfter` s later.
 */
export const TEAR_OFF_TOSS = Object.freeze({ up: 3, drag: 0.02, gravity: 9.81, spin: 8, hideAfter: 0.4 });

const FILM_COLUMNS = TEAR_OFF_FILM.segments[0] + 1;
const FILM_ROWS = TEAR_OFF_FILM.segments[1] + 1;
const FILM_VERTICES = FILM_COLUMNS * FILM_ROWS;
const TWO_PI = Math.PI * 2;
/** The camera eye in the cockpit group (cockpit.js EYE: group = body x Ry(π)). */
const EYE = Object.freeze(new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward));
/** Nominal onboard view in the group: camera.js pitches it this far down. */
const NOMINAL_VIEW = Object.freeze(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -CHASE_TUNING.onboardPitch));
/** Before a camera is known: the broadcast default at 16:9. */
const DEFAULT_TAN_H = Math.tan(THREE.MathUtils.degToRad(CHASE_TUNING.onboardFovH) / 2);
const DEFAULT_TAN_V = DEFAULT_TAN_H * 9 / 16;
const UNIT = Object.freeze(new THREE.Vector3(1, 1, 1));

// Key slots (3 doubles each): P0 captured, P1 … P7, and a ghost past P7.
const KEY_P7 = 7;
const KEY_GHOST = 8;
const KEY_COUNT = 9;
/** The P5 → P6 segment of the path (the return with the film). */
const RETURN_SEGMENT = 4;
/** The P6 → P7 segment (down into the tuck). */
const TUCK_SEGMENT = 5;

// Scalar state slots (0 is spare).
const S_LAST_T = 1;
const S_HAS_LAST = 2;
const S_ABORTING = 3;
const S_ABORT_DURATION = 4;
const S_ABORT_D = 5;
const S_VIEW_SCALE = 6;
const S_HAS_PALM = 7;
const S_DT_AVG = 8;
const S_PHASE = 9;
const S_TOSSED = 10;
const S_SURFACE_D = 11;
const S_HAND_SIDE = 12;
const S_FILM_FRESNEL = 13;
const S_T = 14;
const S_STEP = 15;
const S_SCALE = 16;
const S_TAN_H = 17;
const S_TAN_V = 18;
const S_SEGMENT = 19;
const S_WEIGHT = 20;
const S_SPEED = 21;
const S_FLUTTER = 22;
const S_PLACEMENT = 23;
const S_TARGET_D = 24;
const STATE_SIZE = 25;

// Vector slots (3 doubles) and quaternion slots (4, x y z w) in one array.
const V_LIVE = 0;
const V_HAND = 3;
const V_LAST = 6;
const V_ABORT = 9;
const V_PALM = 12;
const V_LAST_PALM = 15;
const V_SMEAR = 18;
const V_SCALE = 21;
const V_TMP = 24;
const V_TOSS_POSITION = 27;
const V_TOSS_VELOCITY = 30;
const V_TOSS_SCALE = 33;
const Q_ATTACHED = 36;
const Q_START = 40;
const Q_REACH = 44;
const Q_RETURN = 48;
const Q_HAND = 52;
const Q_ABORT = 56;
const Q_LAST = 60;
const Q_VIEW = 64;
const Q_TOSS = 68;
const Q_TMP = 72;
const V_SIZE = 76;

/**
 * @param {{
 *   hands: ReturnType<typeof import('./cockpitHands.js').createCockpitHands>,
 *   materials?: import('./cockpitMaterials.js').CockpitMaterials|null,
 *   lowPower?: boolean,
 * }} options
 * @returns {{
 *   film: THREE.Mesh,
 *   update: (gesture: import('./visorTimeline.js').TearOffGesture|null,
 *     frame?: {speedMs?: number, speedKph?: number}|null, dt?: number, camera?: THREE.Camera|null) => void,
 *   dispose: () => void,
 *   readonly flutterHz: number,
 * }}
 */
export function createTearOff({ hands, materials = null, lowPower = false } = {}) {
    if (!hands?.freeFist || typeof hands.setLeftOverride !== 'function') {
        throw new Error('createTearOff needs the cockpit hands (createCockpitHands)');
    }
    const fist = hands.freeFist;
    const fistUniforms = fist.material?.uniforms ?? null;
    const smearUniform = fistUniforms?.uSmear?.value?.isVector3 ? fistUniforms.uSmear.value : null;
    const surfaceUniform = fistUniforms?.uSurfaceD?.value?.isVector4 ? fistUniforms.uSurfaceD.value : null;
    const restSurfaceD = surfaceUniform ? surfaceUniform.x : 1;
    const handSides = !lowPower && materials?.uniforms?.uHandSides?.value?.isVector2 ? materials.uniforms.uHandSides.value : null;
    const placement = materials?.uniforms?.uWheelPlacement ?? null;
    const sky = materials?.uniforms?.uSkyRadiance?.value ?? null;

    // The film strip, hanging from the pinch along `hang` (its length is local +x).
    const privateFilmMaterial = materials ? null : new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    const filmGeometry = new THREE.PlaneGeometry(TEAR_OFF_FILM.size[0], TEAR_OFF_FILM.size[1],
        TEAR_OFF_FILM.segments[0], TEAR_OFF_FILM.segments[1]).translate(TEAR_OFF_FILM.size[0] / 2, 0, 0);
    filmGeometry.deleteAttribute('uv');
    filmGeometry.deleteAttribute('normal');
    const filmPosition = filmGeometry.attributes.position;
    filmPosition.setUsage(THREE.DynamicDrawUsage);
    const filmRest = Float32Array.from(filmPosition.array);
    const filmColor = new THREE.Float32BufferAttribute(new Float32Array(FILM_VERTICES * 4), 4);
    filmColor.setUsage(THREE.DynamicDrawUsage);
    filmGeometry.setAttribute('color', filmColor);
    // Fixed per-vertex grain of the dirt, 0..1.
    const filmNoise = new Float32Array(FILM_VERTICES);
    for (let i = 0; i < FILM_VERTICES; i++) filmNoise[i] = hash01(i * 7919 + 17);
    filmGeometry.computeBoundingSphere();
    const film = new THREE.Mesh(filmGeometry, materials ? materials.get('film') : privateFilmMaterial);
    film.name = 'driver-tear-off-film';
    film.renderOrder = TEAR_OFF_FILM.order;
    film.frustumCulled = false;
    film.visible = false;
    film.matrixAutoUpdate = false;
    fist.add(film);
    const filmHeld = new THREE.Matrix4();
    {
        const along = new THREE.Vector3(...TEAR_OFF_FILM.hang).normalize();
        const face = new THREE.Vector3(0, 0, 1).addScaledVector(along, -along.z).normalize();
        const up = new THREE.Vector3().crossVectors(face, along);
        filmHeld.makeBasis(along, up, face).setPosition(new THREE.Vector3(...TEAR_OFF_FILM.pinch).addScaledVector(along, TEAR_OFF_FILM.start));
        film.matrix.copy(filmHeld);
    }

    // Every per-frame scalar lives in these arrays (the headMotion.js
    // pattern): a double stored into a three.js vector's field, or handed to a
    // method the optimiser leaves out of line, is boxed on the heap. Matrices
    // keep their plain `elements` arrays.
    const state = new Float64Array(STATE_SIZE);
    state[S_DT_AVG] = 1 / 60;
    state[S_SURFACE_D] = restSurfaceD;
    state[S_HAND_SIDE] = 1;
    const keys = new Float64Array(KEY_COUNT * 3);
    const v = new Float64Array(V_SIZE);
    // The keys place the pinch (thumb and index, where the film is held), so
    // at the tab the rest of the hand trails behind it, out of view.
    const anchor = Float64Array.from(TEAR_OFF_FILM.pinch);
    const palmLocal = Float64Array.of(-GLOVE_SHADOW.center[0], GLOVE_SHADOW.center[1], GLOVE_SHADOW.center[2]);
    const lift = Float64Array.from(TEAR_OFF_KEYS.lift);
    const nominal = Float64Array.of(NOMINAL_VIEW.x, NOMINAL_VIEW.y, NOMINAL_VIEW.z, NOMINAL_VIEW.w);
    const eye = Float64Array.of(EYE.x, EYE.y, EYE.z);
    const reachTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(TEAR_OFF_POSES.reach.x, TEAR_OFF_POSES.reach.y, 0, 'XYZ'));
    const returnTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), TEAR_OFF_POSES.return.x);
    const turns = Float64Array.of(reachTurn.x, reachTurn.y, reachTurn.z, reachTurn.w, returnTurn.x, returnTurn.y, returnTurn.z, returnTurn.w);
    const attached = new THREE.Matrix4();
    const override = new THREE.Matrix4();
    const frameMatrix = new THREE.Matrix4();
    const frameInverse = new THREE.Matrix4();
    const groupFromView = new THREE.Matrix4();
    const viewFromGroup = new THREE.Matrix4();
    const viewFromFilm = new THREE.Matrix4();
    const filmGroup = new THREE.Matrix4();
    const scratchMatrix = new THREE.Matrix4();
    // View culling (cullFist): glove-local bounding spheres [x, y, z, r] of
    // the fist and of the held film (its strip plus the flutter and twist).
    const cullBounds = new Float64Array(8);
    {
        const sphere = new THREE.Box3().setFromBufferAttribute(fist.geometry.attributes.position).getBoundingSphere(new THREE.Sphere());
        cullBounds.set([sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius], 0);
        const middle = new THREE.Vector3(TEAR_OFF_FILM.size[0] / 2, 0, 0).applyMatrix4(filmHeld);
        const strip = Math.hypot(TEAR_OFF_FILM.size[0] / 2, TEAR_OFF_FILM.size[1] / 2);
        const flutter = TEAR_OFF_FILM.amplitude + TEAR_OFF_FILM.size[1] / 2 * Math.sin(TEAR_OFF_FILM.twist);
        cullBounds.set([middle.x, middle.y, middle.z, strip + flutter + 0.002], 4);
    }
    const frustum = new THREE.Frustum();
    const viewFromGlove = new THREE.Matrix4();
    let disposed = false;
    // A gesture is being drawn (the hand is off the wheel, or the film shown).
    let running = false;

    /**
     * Scalars travel through `state` and `v`, never as call arguments or
     * return values (they would be boxed).
     *
     * The grip is read from the live wheel transform (the camera owns its
     * rotation), so no wheel angle is passed.
     *
     * @param {import('./visorTimeline.js').TearOffGesture|null} gesture
     * @param {{speedMs?: number, speedKph?: number}|null} [frame]
     * @param {number} [dt]
     * @param {THREE.Camera|null} [camera] The view camera the cockpit hangs from.
     */
    function update(gesture, frame = null, dt = 0, camera = null) {
        if (disposed) return;
        // At rest: booleans only. No double is read, computed or stored, so
        // even before the optimiser has this function nothing is boxed (the
        // cockpit's rest probe runs it cold).
        if (gesture === null || gesture === undefined || gesture.active !== true) {
            if (running) release();
            return;
        }
        state[S_T] = Number.isFinite(gesture.t) ? (gesture.t > 0 ? gesture.t : 0) : -1;
        const t = state[S_T];
        if (t < 0 || t >= TEAR_OFF.total) {
            release();
            return;
        }
        state[S_STEP] = Number.isFinite(dt) && dt > 0 ? dt : 0;
        const step = state[S_STEP];
        if (step > 0) {
            // A gesture starts from its first frame's length, then averages over ~0.25 s.
            if (!running) state[S_DT_AVG] = step < 0.25 ? step : 0.25;
            else state[S_DT_AVG] += ((step < 0.25 ? step : 0.25) - state[S_DT_AVG]) * (step < 0.25 ? step / 0.25 : 1);
        }
        // The view camera: the one passed, else the one the cockpit hangs from.
        const viewCamera = camera?.isCamera ? camera : (hands.forearms.parent?.parent?.isCamera ? hands.forearms.parent.parent : null);
        prepareFrames();
        readAttached();
        if (!running || t < state[S_LAST_T]) begin();
        running = true;
        state[S_LAST_T] = t;
        updateKeys(viewCamera);

        if (gesture.aborting === true) {
            if (state[S_ABORTING] === 0) {
                state[S_ABORTING] = 1;
                state[S_ABORT_DURATION] = t < TEAR_OFF.pull ? TEAR_OFF.abortRegrip : TEAR_OFF.lateAbortRegrip;
                state[S_ABORT_D] = state[S_SURFACE_D];
                const from = state[S_HAS_LAST] === 1 ? V_LAST : V_LIVE;
                const turned = state[S_HAS_LAST] === 1 ? Q_LAST : Q_ATTACHED;
                for (let i = 0; i < 3; i++) v[V_ABORT + i] = v[from + i];
                for (let i = 0; i < 4; i++) v[Q_ABORT + i] = v[turned + i];
            }
            // NaN or a missing abortT reads 0; an infinite one is over.
            state[S_WEIGHT] = gesture.abortT > 0 ? gesture.abortT / state[S_ABORT_DURATION] : 0;
            if (state[S_WEIGHT] >= 1) {
                release();
                return;
            }
            // abortT is 0 on the frame the abort fires: lead it by this
            // frame, so the hand never stands still for a frame (an unsmeared
            // frame between smeared ones) and lands on the last one.
            const done = Math.min(1, state[S_WEIGHT] + state[S_STEP] / state[S_ABORT_DURATION]);
            state[S_SEGMENT] = done;
            state[S_WEIGHT] = (1 - Math.exp(-ABORT_EASE * done)) / (1 - Math.exp(-ABORT_EASE));
            toGrip(v, V_ABORT, t < TEAR_OFF_KEYS.times[1]);
            slerp(Q_ABORT, Q_ATTACHED, Q_HAND);
            // Back to the wheel's light early in the regrip, while the hand
            // is still far from the grip (off screen when it was).
            let back = done / TEAR_OFF_LIGHT.abortShare;
            back = back < 1 ? back * back * (3 - 2 * back) : 1;
            state[S_SURFACE_D] = state[S_ABORT_D] + (restSurfaceD - state[S_ABORT_D]) * back;
        } else {
            state[S_ABORTING] = 0;
            handPath();
            handOrientation();
            // Lit where it really is along the sight line (visor spec A1.8):
            // the wheel's placement at rest, 1/scale of the way once off it.
            state[S_PLACEMENT] = placement ? placement.value : 1;
            const wheelPlacement = state[S_PLACEMENT];
            state[S_TARGET_D] = wheelPlacement < 1 ? (1 - 1 / state[S_SCALE]) / (1 - wheelPlacement) : restSurfaceD;
            const target = state[S_TARGET_D] > 0 ? (state[S_TARGET_D] < 1 ? state[S_TARGET_D] : 1) : 0;
            // Only while out of view (TEAR_OFF_LIGHT): to the real place at the
            // helmet, back to the wheel's in the tuck.
            const away = TEAR_OFF_LIGHT.away;
            let out = (t - away[0]) / (away[1] - away[0]);
            out = out > 0 ? (out < 1 ? out * out * (3 - 2 * out) : 1) : 0;
            const home = TEAR_OFF_LIGHT.home;
            let back = (t - home[0]) / (home[1] - home[0]);
            back = back > 0 ? (back < 1 ? back * back * (3 - 2 * back) : 1) : 0;
            state[S_SURFACE_D] = restSurfaceD + (target - restSurfaceD) * out * (1 - back);
        }
        // The glove's shadow on the wheel: there while the pinch is on the
        // grip, gone once it is shadowReach glove metres off it.
        let off = 0;
        for (let i = 0; i < 3; i++) off += (v[V_HAND + i] - v[V_LIVE + i]) * (v[V_HAND + i] - v[V_LIVE + i]);
        off = Math.sqrt(off) / ((v[V_SCALE] > 1e-9 ? v[V_SCALE] : 1) * TEAR_OFF_LIGHT.shadowReach);
        state[S_HAND_SIDE] = off < 1 ? 1 - off * off * (3 - 2 * off) : 0;

        writeOverride();
        hands.setLeftOverride(override);
        hands.setLeftAttached(false);
        for (let i = 0; i < 3; i++) v[V_LAST + i] = v[V_HAND + i];
        for (let i = 0; i < 4; i++) v[Q_LAST + i] = v[Q_HAND + i];
        state[S_HAS_LAST] = 1;

        if (surfaceUniform) surfaceUniform.x = state[S_SURFACE_D];
        if (handSides) handSides.x = state[S_HAND_SIDE];
        updateSmear();
        state[S_SPEED] = 0;
        if (frame) state[S_SPEED] = Number.isFinite(frame.speedMs) ? frame.speedMs : (Number.isFinite(frame.speedKph) ? frame.speedKph / 3.6 : 0);
        if (state[S_SPEED] < 0) state[S_SPEED] = -state[S_SPEED];
        updateFilm(gesture);
        cullFist(viewCamera);
    }

    /** A new gesture: the grip it starts from and the orientations it turns through. */
    function begin() {
        for (let i = 0; i < 3; i++) keys[i] = v[V_LIVE + i];
        for (let i = 0; i < 4; i++) v[Q_START + i] = v[Q_ATTACHED + i];
        multiplyQuaternions(v, Q_START, turns, 0, Q_REACH);
        multiplyQuaternions(v, Q_START, turns, 4, Q_RETURN);
        state[S_HAS_LAST] = 0;
        state[S_HAS_PALM] = 0;
        state[S_ABORTING] = 0;
        state[S_TOSSED] = 0;
        state[S_PHASE] = 0;
    }

    /** Back on the wheel: no override, both gloves drawn by the wheel, nothing smeared. */
    function release() {
        if (!running && !film.visible) return;
        running = false;
        state[S_LAST_T] = 0;
        state[S_ABORTING] = 0;
        state[S_HAS_LAST] = 0;
        state[S_HAS_PALM] = 0;
        hands.setLeftOverride(null);
        hands.setLeftAttached(true);
        film.visible = false;
        state[S_SURFACE_D] = restSurfaceD;
        state[S_HAND_SIDE] = 1;
        if (smearUniform) smearUniform.set(0, 0, 0);
        if (surfaceUniform) surfaceUniform.x = restSurfaceD;
        if (handSides) handSides.x = 1;
    }

    /**
     * The arms frame and the view: `groupFromView` maps the live camera's
     * space into the cockpit group (the group hangs from it in Game); without
     * one, the nominal onboard eye stands in. Q_VIEW turns group directions
     * into view space.
     */
    function prepareFrames() {
        const forearms = hands.forearms;
        frameMatrix.compose(forearms.position, forearms.quaternion, forearms.scale);
        frameInverse.copy(frameMatrix).invert();
        const group = forearms.parent;
        if (group?.parent?.isCamera) {
            viewFromGroup.compose(group.position, group.quaternion, group.scale);
            v[Q_VIEW] = group.quaternion.x;
            v[Q_VIEW + 1] = group.quaternion.y;
            v[Q_VIEW + 2] = group.quaternion.z;
            v[Q_VIEW + 3] = group.quaternion.w;
        } else {
            groupFromView.compose(EYE, NOMINAL_VIEW, UNIT);
            viewFromGroup.copy(groupFromView).invert();
            v[Q_VIEW] = -nominal[0];
            v[Q_VIEW + 1] = -nominal[1];
            v[Q_VIEW + 2] = -nominal[2];
            v[Q_VIEW + 3] = nominal[3];
        }
        groupFromView.copy(viewFromGroup).invert();
    }

    /**
     * Where the wheel holds the left glove (hands-local to the arms frame):
     * its rotation (Q_ATTACHED), per-axis scale (V_SCALE) and the pinch on
     * the grip (V_LIVE).
     */
    function readAttached() {
        hands.getAttachedMatrix('left', attached);
        const m = attached.elements;
        v[V_SCALE] = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        v[V_SCALE + 1] = Math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
        v[V_SCALE + 2] = Math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);
        rotationToQuaternion(m, Q_ATTACHED);
        transformPoint(m, anchor, 0, v, V_LIVE);
    }

    /** P1–P7 and the ghost past P7, in the arms frame. */
    function updateKeys(camera) {
        const wheel = hands.hands.parent;
        state[S_SCALE] = wheel ? wheel.scale.x : 1;
        if (camera?.isPerspectiveCamera) {
            state[S_TAN_H] = 1 / camera.projectionMatrix.elements[0];
            state[S_TAN_V] = 1 / camera.projectionMatrix.elements[5];
        } else {
            state[S_TAN_H] = DEFAULT_TAN_H;
            state[S_TAN_V] = DEFAULT_TAN_V;
        }
        // P1: off the rim from where the hand started, in group metres.
        transformPoint(frameMatrix.elements, keys, 0, v, V_TMP);
        for (let i = 0; i < 3; i++) v[V_TMP + i] += lift[i];
        transformPoint(frameInverse.elements, v, V_TMP, keys, 3);
        chassisKey(2, TEAR_OFF_KEYS.reach);
        headKey(3, TEAR_OFF_KEYS.visor);
        headKey(4, TEAR_OFF_KEYS.tab);
        headKey(5, TEAR_OFF_KEYS.pull);
        chassisKey(6, TEAR_OFF_KEYS.back);
        cockpitKey(7, TEAR_OFF_KEYS.tuck.cockpit);
        for (let i = 0; i < 3; i++) keys[KEY_GHOST * 3 + i] = 2 * keys[KEY_P7 * 3 + i] - keys[(KEY_P7 - 1) * 3 + i];
    }

    /** A point of the nominal view (NDC) at a real distance, fixed to the chassis. */
    function chassisKey(slot, key) {
        const x = key.ndc[0] * state[S_TAN_H];
        const y = key.ndc[1] * state[S_TAN_V];
        const reach = key.distance * state[S_SCALE] / Math.sqrt(x * x + y * y + 1);
        v[V_TMP] = x * reach;
        v[V_TMP + 1] = y * reach;
        v[V_TMP + 2] = -reach;
        rotate(nominal, 0, V_TMP);
        for (let i = 0; i < 3; i++) v[V_TMP + i] += eye[i];
        transformPoint(frameInverse.elements, v, V_TMP, keys, slot * 3);
    }

    /** A real point fixed to the chassis (cockpit-group metres), scaled about the eye like the rest. */
    function cockpitKey(slot, key) {
        for (let i = 0; i < 3; i++) v[V_TMP + i] = eye[i] + (key[i] - eye[i]) * state[S_SCALE];
        transformPoint(frameInverse.elements, v, V_TMP, keys, slot * 3);
    }

    /** A point on the helmet: live camera space, real metres. */
    function headKey(slot, key) {
        for (let i = 0; i < 3; i++) v[V_TMP + i] = key[i] * state[S_SCALE];
        transformPoint(groupFromView.elements, v, V_TMP, v, V_TMP);
        transformPoint(frameInverse.elements, v, V_TMP, keys, slot * 3);
    }

    /** The pinch at time state[S_T] (arms frame), into V_HAND. */
    function handPath() {
        const t = state[S_T];
        const times = TEAR_OFF_KEYS.times;
        if (t < times[0]) {
            // Release: eases in from the live grip to P1.
            const e = (t / times[0]) * (t / times[0]);
            for (let i = 0; i < 3; i++) v[V_HAND + i] = v[V_LIVE + i] + (keys[3 + i] - v[V_LIVE + i]) * e;
            return;
        }
        const last = times.length - 1;
        if (t >= TEAR_OFF.regrip) {
            // Regrip: from P7 onto the live grip. The way across and down
            // eases out (cubic) by REGRIP_ASIDE; its share along the car
            // (cockpit z, mapped back into the arms frame) eases out-back.
            state[S_SEGMENT] = (t - TEAR_OFF.regrip) / (TEAR_OFF.total - TEAR_OFF.regrip);
            const x = Math.min(state[S_SEGMENT], 1) - 1;
            state[S_WEIGHT] = 1 + (REGRIP_OVERSHOOT + 1) * x * x * x + REGRIP_OVERSHOOT * x * x;
            toGrip(keys, KEY_P7 * 3, false);
            return;
        }
        if (t >= times[last]) {
            // Tucked: the film let go beside the seat, the hand waits out of view.
            for (let i = 0; i < 3; i++) v[V_HAND + i] = keys[KEY_P7 * 3 + i];
            return;
        }
        let segment = 0;
        while (segment < last - 1 && t >= times[segment + 1]) segment++;
        state[S_SEGMENT] = (t - times[segment]) / (times[segment + 1] - times[segment]);
        // The return swings back into view fast and slows to show the film
        // (visor spec F4: back in the lower left from about 0.62 s); the tuck
        // slows into its hold.
        if (segment === RETURN_SEGMENT || segment === TUCK_SEGMENT) {
            state[S_SEGMENT] = 1 - (1 - state[S_SEGMENT]) * (1 - state[S_SEGMENT]);
        }
        // Keys P(segment+1) → P(segment+2), with their neighbours.
        centripetal(segment, segment + 1, segment + 2, segment + 3);
    }

    /**
     * Onto the live grip from `from[at]` (the regrip from P7, an abort from
     * wherever the hand was), into V_HAND: the move across and down (cockpit
     * x and y) eases out (cubic) by REGRIP_ASIDE of state[S_SEGMENT], the way
     * along the car (cockpit z, mapped back into the arms frame) follows
     * state[S_WEIGHT]; `straight` moves all of it at state[S_WEIGHT].
     */
    function toGrip(from, at, straight) {
        let across = 1 - state[S_SEGMENT] / REGRIP_ASIDE;
        across = straight ? state[S_WEIGHT] : across > 0 ? 1 - across * across * across : 1;
        let along = 0;
        for (let i = 0; i < 3; i++) along += frameMatrix.elements[2 + 4 * i] * (v[V_LIVE + i] - from[at + i]);
        for (let i = 0; i < 3; i++) {
            v[V_HAND + i] = from[at + i] + (v[V_LIVE + i] - from[at + i]) * across
                + along * frameInverse.elements[8 + i] * (state[S_WEIGHT] - across);
        }
    }

    /**
     * Centripetal Catmull-Rom (Barry-Goldman) between keys b and c at
     * state[S_SEGMENT] ∈ [0, 1], into V_HAND.
     */
    function centripetal(a, b, c, d) {
        let dx = keys[b * 3] - keys[a * 3];
        let dy = keys[b * 3 + 1] - keys[a * 3 + 1];
        let dz = keys[b * 3 + 2] - keys[a * 3 + 2];
        // Knots: the square root of each chord's length, never 0.
        const k1 = Math.max(Math.sqrt(Math.sqrt(dx * dx + dy * dy + dz * dz)), 1e-4);
        dx = keys[c * 3] - keys[b * 3];
        dy = keys[c * 3 + 1] - keys[b * 3 + 1];
        dz = keys[c * 3 + 2] - keys[b * 3 + 2];
        const k2 = Math.max(Math.sqrt(Math.sqrt(dx * dx + dy * dy + dz * dz)), 1e-4);
        dx = keys[d * 3] - keys[c * 3];
        dy = keys[d * 3 + 1] - keys[c * 3 + 1];
        dz = keys[d * 3 + 2] - keys[c * 3 + 2];
        const k3 = Math.max(Math.sqrt(Math.sqrt(dx * dx + dy * dy + dz * dz)), 1e-4);
        const t1 = k1;
        const t2 = t1 + k2;
        const t3 = t2 + k3;
        const t = t1 + (t2 - t1) * state[S_SEGMENT];
        for (let i = 0; i < 3; i++) {
            const p0 = keys[a * 3 + i];
            const p1 = keys[b * 3 + i];
            const p2 = keys[c * 3 + i];
            const p3 = keys[d * 3 + i];
            const a1 = ((t1 - t) * p0 + t * p1) / t1;
            const a2 = ((t2 - t) * p1 + (t - t1) * p2) / (t2 - t1);
            const a3 = ((t3 - t) * p2 + (t - t2) * p3) / (t3 - t2);
            const b1 = ((t2 - t) * a1 + t * a2) / t2;
            const b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1);
            v[V_HAND + i] = ((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1);
        }
    }

    /** The glove's turn at time state[S_T] into Q_HAND: grip → reach → return → grip. */
    function handOrientation() {
        const t = state[S_T];
        if (t < TEAR_OFF.grab) {
            const s = t / TEAR_OFF.grab;
            state[S_WEIGHT] = s * s * (3 - 2 * s);
            slerp(Q_ATTACHED, Q_REACH, Q_HAND);
        } else if (t < TEAR_OFF.return) {
            for (let i = 0; i < 4; i++) v[Q_HAND + i] = v[Q_REACH + i];
        } else if (t < TEAR_OFF.tuck) {
            const s = (t - TEAR_OFF.return) / (TEAR_OFF.tuck - TEAR_OFF.return);
            state[S_WEIGHT] = s * s * (3 - 2 * s);
            slerp(Q_REACH, Q_RETURN, Q_HAND);
        } else if (t < TEAR_OFF.regrip) {
            for (let i = 0; i < 4; i++) v[Q_HAND + i] = v[Q_RETURN + i];
        } else {
            let s = (t - TEAR_OFF.regrip) / (TEAR_OFF.total - TEAR_OFF.regrip);
            s = s < 1 ? s : 1;
            state[S_WEIGHT] = 1 - (1 - s) * (1 - s) * (1 - s);
            slerp(Q_RETURN, Q_ATTACHED, Q_HAND);
        }
    }

    /**
     * v[out] = slerp(v[a], v[b], state[S_WEIGHT]) as three's Quaternion.slerp:
     * exactly a at 0 and b at 1.
     */
    function slerp(a, b, out) {
        const s = state[S_WEIGHT];
        if (s <= 0 || s >= 1) {
            const from = s <= 0 ? a : b;
            for (let i = 0; i < 4; i++) v[out + i] = v[from + i];
            return;
        }
        // The shorter arc: flip b's sign when the two point apart.
        const flip = v[a] * v[b] + v[a + 1] * v[b + 1] + v[a + 2] * v[b + 2] + v[a + 3] * v[b + 3] < 0 ? -1 : 1;
        const cos = flip * (v[a] * v[b] + v[a + 1] * v[b + 1] + v[a + 2] * v[b + 2] + v[a + 3] * v[b + 3]);
        state[S_WEIGHT] = 1 - s;
        if (cos < 0.9995) {
            const theta = Math.acos(cos);
            const sin = Math.sin(theta);
            state[S_WEIGHT] = Math.sin((1 - s) * theta) / sin;
            v[Q_TMP] = Math.sin(s * theta) / sin;
        } else {
            v[Q_TMP] = s;
        }
        const wa = state[S_WEIGHT];
        const wb = flip * v[Q_TMP];
        let length = 0;
        for (let i = 0; i < 4; i++) {
            v[out + i] = wa * v[a + i] + wb * v[b + i];
            length += v[out + i] * v[out + i];
        }
        length = Math.sqrt(length);
        for (let i = 0; i < 4; i++) v[out + i] /= length;
    }

    /** The override: the glove turned to Q_HAND at V_SCALE, its pinch at V_HAND (Matrix4.compose, by hand). */
    function writeOverride() {
        const e = override.elements;
        const x = v[Q_HAND];
        const y = v[Q_HAND + 1];
        const z = v[Q_HAND + 2];
        const w = v[Q_HAND + 3];
        const x2 = x + x;
        const y2 = y + y;
        const z2 = z + z;
        const xx = x * x2;
        const xy = x * y2;
        const xz = x * z2;
        const yy = y * y2;
        const yz = y * z2;
        const zz = z * z2;
        const wx = w * x2;
        const wy = w * y2;
        const wz = w * z2;
        const sx = v[V_SCALE];
        const sy = v[V_SCALE + 1];
        const sz = v[V_SCALE + 2];
        e[0] = (1 - (yy + zz)) * sx;
        e[1] = (xy + wz) * sx;
        e[2] = (xz - wy) * sx;
        e[3] = 0;
        e[4] = (xy - wz) * sy;
        e[5] = (1 - (xx + zz)) * sy;
        e[6] = (yz + wx) * sy;
        e[7] = 0;
        e[8] = (xz + wy) * sz;
        e[9] = (yz - wx) * sz;
        e[10] = (1 - (xx + yy)) * sz;
        e[11] = 0;
        // The pinch lands on V_HAND.
        e[12] = v[V_HAND] - (e[0] * anchor[0] + e[4] * anchor[1] + e[8] * anchor[2]);
        e[13] = v[V_HAND + 1] - (e[1] * anchor[0] + e[5] * anchor[1] + e[9] * anchor[2]);
        e[14] = v[V_HAND + 2] - (e[2] * anchor[0] + e[6] * anchor[1] + e[10] * anchor[2]);
        e[15] = 1;
    }

    /**
     * uSmear: half the palm's move since the last frame, measured in the
     * cockpit group (hand motion only, not head shake), in view space.
     */
    function updateSmear() {
        transformPoint(override.elements, palmLocal, 0, v, V_TMP);
        transformPoint(frameMatrix.elements, v, V_TMP, v, V_PALM);
        if (!smearUniform) return;
        const step = state[S_STEP];
        if (state[S_HAS_PALM] === 1 && step > 0 && step <= TEAR_OFF_SMEAR.maxDt) {
            for (let i = 0; i < 3; i++) v[V_SMEAR + i] = (v[V_PALM + i] - v[V_LAST_PALM + i]) * TEAR_OFF_SMEAR.shutter;
            rotate(v, Q_VIEW, V_SMEAR);
            const lengthSq = v[V_SMEAR] * v[V_SMEAR] + v[V_SMEAR + 1] * v[V_SMEAR + 1] + v[V_SMEAR + 2] * v[V_SMEAR + 2];
            if (lengthSq > TEAR_OFF_SMEAR.max * TEAR_OFF_SMEAR.max) {
                const cut = TEAR_OFF_SMEAR.max / Math.sqrt(lengthSq);
                for (let i = 0; i < 3; i++) v[V_SMEAR + i] *= cut;
            }
            smearUniform.fromArray(v, V_SMEAR);
        } else {
            smearUniform.set(0, 0, 0);
        }
        for (let i = 0; i < 3; i++) v[V_LAST_PALM + i] = v[V_PALM + i];
        state[S_HAS_PALM] = 1;
    }

    /**
     * The film: in the hand from the return to the tuck (or tossed),
     * fluttering while shown. From the pull to the return the visor draws
     * the peel and the hand is at the helmet; the strip, hanging towards the
     * middle of the view, would show there at the wide end of the slider
     * while the glove's light placement moves (TEAR_OFF_LIGHT).
     */
    function updateFilm(gesture) {
        const t = state[S_T];
        const step = state[S_STEP];
        const toss = (gesture.exit ?? TEAR_OFF_EXIT) === 'toss';
        const shown = state[S_ABORTING] === 0 && t >= TEAR_OFF.return
            && t < (toss ? TEAR_OFF.tossRelease + TEAR_OFF_TOSS.hideAfter : TEAR_OFF.regrip);
        if (!shown) {
            film.visible = false;
            return;
        }
        const speed = state[S_SPEED];
        if (toss && t >= TEAR_OFF.tossRelease) {
            if (state[S_TOSSED] === 0) {
                // Let go: the film carries on from where the hand held it.
                state[S_TOSSED] = 1;
                filmGroup.multiplyMatrices(frameMatrix, override).multiply(filmHeld);
                const m = filmGroup.elements;
                v[V_TOSS_SCALE] = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
                v[V_TOSS_SCALE + 1] = Math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
                v[V_TOSS_SCALE + 2] = Math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);
                for (let i = 0; i < 3; i++) {
                    v[V_TOSS_POSITION + i] = m[12 + i];
                    v[V_TOSS_VELOCITY + i] = 0;
                }
                v[V_TOSS_VELOCITY + 1] = TEAR_OFF_TOSS.up;
                rotationToQuaternion(m, Q_TOSS);
            }
            v[V_TOSS_VELOCITY + 2] += TEAR_OFF_TOSS.drag * speed * speed * step;
            v[V_TOSS_VELOCITY + 1] -= TEAR_OFF_TOSS.gravity * step;
            for (let i = 0; i < 3; i++) v[V_TOSS_POSITION + i] += v[V_TOSS_VELOCITY + i] * step;
            // Spin about the film's own y.
            const half = TEAR_OFF_TOSS.spin * step * 0.5;
            v[Q_TMP] = 0;
            v[Q_TMP + 1] = Math.sin(half);
            v[Q_TMP + 2] = 0;
            v[Q_TMP + 3] = Math.cos(half);
            multiplyQuaternions(v, Q_TOSS, v, Q_TMP, Q_TOSS);
            composeToss();
            film.matrix.multiplyMatrices(scratchMatrix.multiplyMatrices(frameMatrix, override).invert(), filmGroup);
        } else {
            film.matrix.copy(filmHeld);
        }
        film.matrixWorldNeedsUpdate = true;
        film.visible = true;

        // filmFlutterHz, inline: faster with speed, never above `alias` of the frame rate.
        const dtAvg = state[S_DT_AVG] > 1e-3 ? state[S_DT_AVG] : 1e-3;
        const rate = TEAR_OFF_FILM.baseHz + TEAR_OFF_FILM.speedHz * speed / TEAR_OFF_FILM.speedRef;
        const limit = TEAR_OFF_FILM.alias / dtAvg;
        state[S_FLUTTER] = rate < limit ? rate : limit;
        state[S_PHASE] = (state[S_PHASE] + TWO_PI * state[S_FLUTTER] * step) % TWO_PI;
        writeFilm(gesture);
    }

    /**
     * Draws the free fist (and the film it holds) only while its bounding
     * sphere, or the held film's, may be in view: both wholly outside one
     * plane of the frustum (view space) hides them. Only with the camera the
     * cockpit hangs from (as in Game), whose local transforms are this
     * frame's; a tossed film flies free of the hand, so then nothing is culled.
     *
     * @param {THREE.Camera|null} camera
     */
    function cullFist(camera) {
        let visible = true;
        if (camera?.isCamera && hands.forearms.parent?.parent === camera && state[S_TOSSED] === 0) {
            frustum.setFromProjectionMatrix(camera.projectionMatrix, camera.coordinateSystem, camera.reversedDepth);
            viewFromGlove.multiplyMatrices(viewFromGroup, frameMatrix).multiply(override);
            const e = viewFromGlove.elements;
            const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
            const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
            const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
            state[S_VIEW_SCALE] = Math.sqrt(sx > sy ? (sx > sz ? sx : sz) : (sy > sz ? sy : sz));
            visible = sphereInView(0) || (film.visible && sphereInView(4));
        }
        fist.visible = visible;
    }

    /** False when the sphere cullBounds[offset..] (glove-local) is wholly outside a frustum plane. */
    function sphereInView(offset) {
        transformPoint(viewFromGlove.elements, cullBounds, offset, v, V_TMP);
        const radius = cullBounds[offset + 3] * state[S_VIEW_SCALE];
        const planes = frustum.planes;
        for (let i = 0; i < planes.length; i++) {
            const normal = planes[i].normal;
            if (normal.x * v[V_TMP] + normal.y * v[V_TMP + 1] + normal.z * v[V_TMP + 2] + planes[i].constant < -radius) return false;
        }
        return true;
    }

    /** filmGroup from the tossed film's position, turn and scale. */
    function composeToss() {
        const e = filmGroup.elements;
        const x = v[Q_TOSS];
        const y = v[Q_TOSS + 1];
        const z = v[Q_TOSS + 2];
        const w = v[Q_TOSS + 3];
        const sx = v[V_TOSS_SCALE];
        const sy = v[V_TOSS_SCALE + 1];
        const sz = v[V_TOSS_SCALE + 2];
        e[0] = (1 - 2 * (y * y + z * z)) * sx;
        e[1] = 2 * (x * y + w * z) * sx;
        e[2] = 2 * (x * z - w * y) * sx;
        e[3] = 0;
        e[4] = 2 * (x * y - w * z) * sy;
        e[5] = (1 - 2 * (x * x + z * z)) * sy;
        e[6] = 2 * (y * z + w * x) * sy;
        e[7] = 0;
        e[8] = 2 * (x * z + w * y) * sz;
        e[9] = 2 * (y * z - w * x) * sz;
        e[10] = (1 - 2 * (x * x + y * y)) * sz;
        e[11] = 0;
        e[12] = v[V_TOSS_POSITION];
        e[13] = v[V_TOSS_POSITION + 1];
        e[14] = v[V_TOSS_POSITION + 2];
        e[15] = 1;
    }

    function writeFilm(gesture) {
        const phase = state[S_PHASE];
        const positions = filmPosition.array;
        const colors = filmColor.array;
        const width = TEAR_OFF_FILM.size[0];
        let dirt = Number.isFinite(gesture.filmDirt) ? gesture.filmDirt : 0;
        dirt = dirt > 0 ? (dirt < 1 ? dirt : 1) : 0;
        // The film in view space: its facing and the sight line to each vertex.
        viewFromFilm.multiplyMatrices(viewFromGroup, frameMatrix).multiply(override).multiply(film.matrix);
        const e = viewFromFilm.elements;
        // Schlick's Fresnel (F0 0.04) of the unfluttered strip at its middle:
        // the flutter moves each vertex's at most TEAR_OFF_FILM.flicker either way.
        let facing = (e[8] * e[12] + e[9] * e[13] + e[10] * e[14])
            / (Math.sqrt(e[8] * e[8] + e[9] * e[9] + e[10] * e[10]) * Math.sqrt(e[12] * e[12] + e[13] * e[13] + e[14] * e[14]) || 1);
        facing = 1 - (facing < 0 ? (facing > -1 ? -facing : 1) : (facing < 1 ? facing : 1));
        const base = 0.04 + 0.96 * facing * facing * facing * facing * facing;
        const low = base * (1 - TEAR_OFF_FILM.flicker);
        const high = base * (1 + TEAR_OFF_FILM.flicker);
        state[S_FILM_FRESNEL] = base;
        const skyR = sky ? sky.r : 1;
        const skyG = sky ? sky.g : 1;
        const skyB = sky ? sky.b : 1;
        const twistPhase = Math.sin(phase + 1.3);
        for (let i = 0; i < FILM_VERTICES; i++) {
            const k = i * 3;
            const x = filmRest[k];
            const y = filmRest[k + 1];
            const u = x / width;
            const rootU = Math.sqrt(u);
            const wave = TWO_PI * TEAR_OFF_FILM.waves * u - phase;
            const rise = TEAR_OFF_FILM.amplitude * u * rootU;
            const twist = TEAR_OFF_FILM.twist * u * twistPhase;
            const sinTwist = Math.sin(twist);
            positions[k] = x;
            positions[k + 1] = y * Math.cos(twist);
            positions[k + 2] = rise * Math.sin(wave) + y * sinTwist;
            // Slope of the flutter along the strip and across it (the twist).
            const slopeX = TEAR_OFF_FILM.amplitude * (1.5 * rootU * Math.sin(wave)
                + u * rootU * TWO_PI * TEAR_OFF_FILM.waves * Math.cos(wave)) / width;
            // Its normal and position in view space (the matrix is affine).
            const nx = -slopeX * e[0] - sinTwist * e[4] + e[8];
            const ny = -slopeX * e[1] - sinTwist * e[5] + e[9];
            const nz = -slopeX * e[2] - sinTwist * e[6] + e[10];
            const px = positions[k] * e[0] + positions[k + 1] * e[4] + positions[k + 2] * e[8] + e[12];
            const py = positions[k] * e[1] + positions[k + 1] * e[5] + positions[k + 2] * e[9] + e[13];
            const pz = positions[k] * e[2] + positions[k + 1] * e[6] + positions[k + 2] * e[10] + e[14];
            facing = (nx * px + ny * py + nz * pz) / (Math.sqrt(nx * nx + ny * ny + nz * nz) * Math.sqrt(px * px + py * py + pz * pz) || 1);
            facing = 1 - (facing < 0 ? (facing > -1 ? -facing : 1) : (facing < 1 ? facing : 1));
            let f = 0.04 + 0.96 * facing * facing * facing * facing * facing;
            f = f < low ? low : (f > high ? high : f);
            const c = i * 4;
            // The strip's two long edges (the first and last rows) catch the light.
            const edge = i < FILM_COLUMNS || i >= FILM_VERTICES - FILM_COLUMNS ? 1 : 0;
            const reflect = TEAR_OFF_FILM.reflect + edge * TEAR_OFF_FILM.edge;
            colors[c] = skyR * f * reflect + TEAR_OFF_FILM.dirt[0] * dirt;
            colors[c + 1] = skyG * f * reflect + TEAR_OFF_FILM.dirt[1] * dirt;
            colors[c + 2] = skyB * f * reflect + TEAR_OFF_FILM.dirt[2] * dirt;
            const alpha = 0.1 + 0.55 * f + edge * TEAR_OFF_FILM.edgeAlpha + 0.35 * dirt * filmNoise[i];
            colors[c + 3] = alpha < 1 ? alpha : 1;
        }
        filmPosition.needsUpdate = true;
        filmColor.needsUpdate = true;
    }

    // ── Array math (offsets are integers; every double stays in an array) ──

    /** dst[do..] = m · src[so..] (an affine point transform; m = Matrix4.elements). */
    function transformPoint(m, src, so, dst, dOffset) {
        const x = src[so];
        const y = src[so + 1];
        const z = src[so + 2];
        dst[dOffset] = m[0] * x + m[4] * y + m[8] * z + m[12];
        dst[dOffset + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        dst[dOffset + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }

    /** v[at..] turned by the quaternion q[qo..] (three's Vector3.applyQuaternion). */
    function rotate(q, qo, at) {
        const vx = v[at];
        const vy = v[at + 1];
        const vz = v[at + 2];
        const qx = q[qo];
        const qy = q[qo + 1];
        const qz = q[qo + 2];
        const qw = q[qo + 3];
        const tx = 2 * (qy * vz - qz * vy);
        const ty = 2 * (qz * vx - qx * vz);
        const tz = 2 * (qx * vy - qy * vx);
        v[at] = vx + qw * tx + qy * tz - qz * ty;
        v[at + 1] = vy + qw * ty + qz * tx - qx * tz;
        v[at + 2] = vz + qw * tz + qx * ty - qy * tx;
    }

    /** v[out..] = a[ao..] ⊗ b[bo..] (three's multiplyQuaternions); out may alias a or b. */
    function multiplyQuaternions(a, ao, b, bo, out) {
        const ax = a[ao];
        const ay = a[ao + 1];
        const az = a[ao + 2];
        const aw = a[ao + 3];
        const bx = b[bo];
        const by = b[bo + 1];
        const bz = b[bo + 2];
        const bw = b[bo + 3];
        v[out] = ax * bw + aw * bx + ay * bz - az * by;
        v[out + 1] = ay * bw + aw * by + az * bx - ax * bz;
        v[out + 2] = az * bw + aw * bz + ax * by - ay * bx;
        v[out + 3] = aw * bw - ax * bx - ay * by - az * bz;
    }

    /** The rotation of a scaled affine matrix m (columns normalised) as a quaternion into v[out..] (three's setFromRotationMatrix). */
    function rotationToQuaternion(m, out) {
        const lx = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) || 1;
        const ly = Math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]) || 1;
        const lz = Math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]) || 1;
        const m11 = m[0] / lx;
        const m21 = m[1] / lx;
        const m31 = m[2] / lx;
        const m12 = m[4] / ly;
        const m22 = m[5] / ly;
        const m32 = m[6] / ly;
        const m13 = m[8] / lz;
        const m23 = m[9] / lz;
        const m33 = m[10] / lz;
        const trace = m11 + m22 + m33;
        if (trace > 0) {
            const s = 0.5 / Math.sqrt(trace + 1);
            v[out + 3] = 0.25 / s;
            v[out] = (m32 - m23) * s;
            v[out + 1] = (m13 - m31) * s;
            v[out + 2] = (m21 - m12) * s;
        } else if (m11 > m22 && m11 > m33) {
            const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
            v[out + 3] = (m32 - m23) / s;
            v[out] = 0.25 * s;
            v[out + 1] = (m12 + m21) / s;
            v[out + 2] = (m13 + m31) / s;
        } else if (m22 > m33) {
            const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
            v[out + 3] = (m13 - m31) / s;
            v[out] = (m12 + m21) / s;
            v[out + 1] = 0.25 * s;
            v[out + 2] = (m23 + m32) / s;
        } else {
            const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
            v[out + 3] = (m21 - m12) / s;
            v[out] = (m13 + m31) / s;
            v[out + 1] = (m23 + m32) / s;
            v[out + 2] = 0.25 * s;
        }
    }

    function dispose() {
        if (disposed) return;
        release();
        disposed = true;
        film.removeFromParent();
        filmGeometry.dispose();
        privateFilmMaterial?.dispose();
    }

    return {
        film,
        update,
        dispose,
        /** The film's flutter rate (Hz) last frame (tests, tuning). */
        get flutterHz() { return state[S_FLUTTER]; },
    };
}

/**
 * The film's flutter rate (Hz) at a car speed (m/s) and a mean frame time
 * (s): faster with speed, never above `alias` of the frame rate, so a 30 Hz
 * frame never samples it backwards (visor spec F4).
 *
 * @param {number} speed
 * @param {number} dtAvg
 * @returns {number}
 */
export function filmFlutterHz(speed, dtAvg) {
    const rate = TEAR_OFF_FILM.baseHz + TEAR_OFF_FILM.speedHz * Math.abs(speed) / TEAR_OFF_FILM.speedRef;
    return Math.min(rate, TEAR_OFF_FILM.alias / Math.max(dtAvg, 1e-3));
}

function hash01(seed) {
    let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
}

function deepFreeze(value) {
    for (const child of Object.values(value)) {
        if (child !== null && typeof child === 'object') deepFreeze(child);
    }
    return Object.freeze(value);
}
