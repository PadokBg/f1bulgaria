import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CHASE_TUNING } from './camera.js';
import { createCockpitActions } from './cockpitActions.js';
import { createActionOutputs } from './cockpitEvents.js';
import { ONBOARD_EYE, ONBOARD_FRAMING } from './cockpitFraming.js';
import { COCKPIT_LAYOUT } from './cockpitLayout.js';
import { withSharedUniforms } from './cockpitLighting.js';
import { PALETTE, createCockpitMaterials, shade } from './cockpitMaterials.js';
import { WHEEL_BODY, createCockpitWheel } from './cockpitWheel.js';
import { createCockpitDisplay } from './cockpitDisplay.js';
import { createCockpitHands } from './cockpitHands.js';
import { createCockpitShell } from './cockpitShell.js';
import { createTearOff } from './cockpitTearOff.js';

/** Distance of the steering wheel's plane ahead of the design eye (m). */
const WHEEL_DEPTH = 0.62;

/**
 * 'close': the wheel's physical size. Its body spans this share of a 16:9
 * frame at WHEEL_SIZE_FOV_H, i.e. a real ~280 mm wheel ~0.41 m from the eye.
 * It is fixed to the chassis like the car around it, so the FOV zooms it:
 * ~36.5% of the width at 86° (the calibration FOV, as in Driver's Eye
 * footage), ~44.5% at the broadcast style's 75° default and ~34% at the
 * pilot style's 90° (camera.js onboardFovH / onboardFovPilot).
 */
const BODY_WIDTH_SHARE = 0.32;
const WHEEL_SIZE_FOV_H = 96;
/** tan(half FOV) of that sizing view (horizontal) and of the onboard vertical cap. */
const SIZE_TAN_H = Math.tan(THREE.MathUtils.degToRad(WHEEL_SIZE_FOV_H) / 2);
const CAPPED_TAN_V = Math.tan(THREE.MathUtils.degToRad(CHASE_TUNING.onboardFovVMax) / 2);
/** The onboard view looks this far below the chassis horizontal (rad, camera.js). */
const VIEW_PITCH = CHASE_TUNING.onboardPitch;
/**
 * 'close': lowest NDC the display housing may reach. Where the preferred
 * sight line would push the telemetry off the bottom of the frame (wide
 * phones, the narrow end of the FOV slider) the wheel first rises towards
 * the rim, and only shrinks once it is up against it.
 */
const INSTRUMENT_FLOOR_NDC = -0.97;
/**
 * 'full': the wheel with both grips spans widthShare of a 16:9 frame at
 * sizeFovH (a sizing reference, not the default FOV), and its lowest point
 * (the grips' heel, WHEEL_BODY.lowestY) stays above floorNdc. The floor
 * binds almost everywhere: the wheel rises to the rim line and shrinks
 * (x0.79 at 16:9 and the broadcast style's 75°, x0.99 at 86°; the pilot
 * style's 90° keeps the full size), so the heel sits ~97% down the frame.
 * floorNdc is the adopted framing's (ONBOARD_FRAMING.fullFloorNdc): it
 * encodes the owner's rule, the whole wheel in frame on every laptop.
 * Holds on straights only: a few degrees of lock swing the outer grip's heel
 * off the bottom edge.
 */
const FULL = Object.freeze({ widthShare: 0.48, sizeFovH: 86, floorNdc: ONBOARD_FRAMING.fullFloorNdc });
const FULL_SIZE_TAN_H = Math.tan(THREE.MathUtils.degToRad(FULL.sizeFovH) / 2);

/** tan of the half-height of the level 16:9 frame at 96° horizontal, the frame WHEEL_TOP_NDC is given in. */
const REFERENCE_TAN_V = Math.tan(THREE.MathUtils.degToRad(96) / 2) / (16 / 9);
/**
 * NDC height of the highest the wheel's top edge may hang, in the level
 * 16:9 frame at 96° horizontal: the adopted framing's rim sight line
 * (ONBOARD_FRAMING.rimDeg, 10.47° below the camera's eye), under the P26 nose,
 * whose silhouette is 7.1° below the eye straight ahead and 7.7–8.8° at the
 * edges of the frame's middle fifth (x 40% / 60% of a 16:9 frame at 75°).
 * So the nose reads above the wheel (the car-presence rule D2) and the front
 * tyres and the road stay clear.
 * The line holds for the camera's eye (ONBOARD_EYE) only: the wheel hangs
 * from that eye while the nose is fixed to the car, so moving the eye moves
 * one against the other. Both come from one framing run of the car contract
 * (ONBOARD_FRAMING), and the selftests measure every sight line from it.
 * cockpit-framing-selftest holds D2 (the nose ≥ 0.5° above the wheel and
 * gloves across the middle fifth of the frame) in both framings on the
 * laptop set and trips if the line stops clearing it.
 */
export const WHEEL_TOP_NDC = -Math.tan(THREE.MathUtils.degToRad(ONBOARD_FRAMING.rimDeg)) / REFERENCE_TAN_V;
/**
 * That limit as a fixed sight line: tan of its depression below the eye. The
 * rim is a fixed angle below the eye (the cockpit is locked to the chassis),
 * so the anchors are angles rather than screen heights.
 */
export const WHEEL_TOP_RIM_SLOPE = WHEEL_TOP_NDC * REFERENCE_TAN_V;
/**
 * Where the wheel's top edge hangs when the display fits below it:
 * ONBOARD_FRAMING.closeDeg (14.5°) under the eye, as in Driver's Eye
 * footage. With the view's 7° pitch the top edge then sits ~62.5% down a
 * 16:9 frame at 86° ('close') and the display fills the band below it; a
 * strip of the front bulkhead shows between rim and wheel. At the broadcast
 * style's 75° the display floor binds and lifts the top edge to ~61% down
 * (12.3° under the eye).
 */
export const WHEEL_TOP_SLOPE = -Math.tan(THREE.MathUtils.degToRad(ONBOARD_FRAMING.closeDeg));
const REFERENCE_FOV_V = THREE.MathUtils.radToDeg(2 * Math.atan(REFERENCE_TAN_V));
/**
 * The fallback halo is a stylised stand-in, not a measured part: wave 0 grew
 * it with the FOV (tan(fovV/2)·0.62/0.32 in x and y). It keeps that spread
 * for the default 16:9 view, fixed like the rest of the car.
 */
const FALLBACK_HALO_SPREAD = 1.21;
const NO_TELEMETRY = Object.freeze({});

/**
 * The camera eye in the cockpit group's frame. camera.js locks the group to
 * the chassis at the design eye (group = body x Ry(π), so body x and z flip)
 * and puts the camera ONBOARD_EYE away from it. Head motion is left out on
 * purpose: the wheel must move with the car, not with the head.
 */
const EYE = Object.freeze({ x: -ONBOARD_EYE.side, y: ONBOARD_EYE.lift, z: -ONBOARD_EYE.forward });

/**
 * @typedef {object} CockpitTelemetry
 *   Filled by Game each frame (contract K2). Every field is optional; the
 *   cockpit and each part fall back to safe defaults. The same object is
 *   passed on to the display, the driver and the materials: do not keep it.
 * @property {number} [speedKph]
 * @property {number} [gear] 0 is reverse (drivetrain).
 * @property {number} [rpm] Visual rpm.
 * @property {number} [upshiftRpm] Shift point of the active gearbox.
 * @property {boolean} [limiter]
 * @property {boolean} [manual]
 * @property {number} [aspect] View camera aspect.
 * @property {number} [fov] View camera vertical FOV, degrees.
 * @property {boolean} [hasModel] The car GLB (with its own halo) is loaded.
 * @property {number} [gLong] m/s², positive under acceleration.
 * @property {number} [gLat] m/s².
 * @property {THREE.Camera} [camera] Defaults to the camera the group hangs from.
 * @property {{available: boolean, active: boolean, charge: number}|null} [overtake]
 * @property {string|null} [lapLabel]
 * @property {number|null} [delta] Seconds; positive is slower.
 * @property {boolean} [launch]
 * @property {number} [night] 0..1, the light rig's own value (never a separate hard flag).
 * @property {boolean} [bloom] The frame has a bloom pass: the LEDs take the palette that blooms.
 * @property {boolean} [hdr] OutputPass tone-maps the frame (composer or lightweightAa).
 * @property {'full'|'close'} [framing] cockpitShared.js WHEEL_FRAMINGS; anything else frames 'close'.
 * @property {import('./cockpitShared.js').ErsEstimate|null} [ers] The MGU-K stand-in (cockpitShared.js
 *   advanceErsEstimate) for the display.
 *
 * The living cockpit's fields (plan v2 §6 row 2; read by cockpitActions.js):
 * @property {import('./cockpitEvents.js').CockpitEvents} [events] Game's presentation
 *   latches (one record for the Game's life). They switch the living cockpit
 *   on: without them the wheel, the display and the hands get no actions and
 *   run as before it (the wheel pulls its paddles from its own gear diff).
 * @property {number} [time] Game's effectTime, s: the clock the events are stamped with.
 * @property {number} [speedMs] Forward speed, m/s.
 * @property {number} [throttle] Pedal 0..1.
 * @property {number} [brake] Pedal 0..1.
 * @property {number} [shiftEta] s to the automatic box's next upshift (drivetrain shiftEta), -1 for none.
 * @property {number} [launchLit] Start lights lit on the grid, 0..5.
 * @property {number} [radio] Team radio playing (a level, > 0 = on).
 * @property {number} [flagYellow] Yellow zone ahead (> 0 = on).
 * @property {number} [flagBlue] Blue flag (> 0 = on).
 * @property {number} [flagOnset] A seq that changes at each flag onset.
 * @property {number} [attackBehind] A car within attack range behind (0|1).
 * @property {boolean} [replay]
 * @property {boolean} [reducedMotion] prefers-reduced-motion or „Без мигащи ефекти“: flashes turn steady.
 */

/**
 * The driver's cockpit. Game hangs `group` from the view camera and, in
 * onboard, camera.js poses it every frame so it sits at the design eye in the
 * chassis frame (contract K4): the tub, wheel, hands and fallback halo move
 * rigidly with the car while the head moves inside it. Every visible piece
 * is a transparent, depth-test-free draw painted in renderOrder (98 tub ..
 * 106.15 arms) after the world's transparent queue. The one exception is the
 * shell's early-Z mask (cockpitShell): an opaque, depth-only draw at
 * renderOrder -1000 that lets the GPU skip world fragments under the tub.
 *
 * Draw budget (meshes, asserted by cockpit-selftest.mjs): wheel 5, display
 * <= 4 (one of them a reserve), hands and arms <= 6 (the tear-off's free
 * fist and film hidden at rest), shell <= 4 with its depth mask, fallback
 * halo 1 (hidden whenever the GLB is loaded); at most 20 built and 18 drawn
 * at rest, 22 000 triangles on desktop and 12 000 on low power. No scene
 * lights, no external assets.
 *
 * Driver actions (living cockpit): cockpitActions.js turns telemetry.events
 * into one set of envelopes (paddles, fingers, thumb lean, LED modes, info
 * row, pills, flags) that the wheel, the display and the hands read in the
 * same frame; they get them only while Game feeds events. setTearOff()
 * hands in the visor's tear-off gesture: while it runs the left hand is off
 * the wheel.
 *
 * Assembly only: cockpitMaterials owns the palette and every material;
 * cockpitWheel, cockpitDisplay, cockpitHands and cockpitShell build the
 * parts. This module sizes and hangs the wheel as seen from the actual eye,
 * passes telemetry on, and owns the fallback halo. The shell is authored in
 * metres around the design eye and the wheel's size depends on the screen's
 * shape, so a FOV change zooms the wheel, tub, nose and halo together and
 * they stay in register with the GLB. The exceptions keep the chosen part
 * of the wheel on screen: in 'close', on wide phones and near the narrow end
 * of the slider, the wheel rises towards the rim, then shrinks, to keep the
 * display in frame; in 'full' it does the same for the grips' heel.
 *
 * The panel tier is fixed at creation: 'wide' (laptops, desktops) prints the
 * face at twice the texels with every legend and lays the screen out for a
 * small wheel; 'compact' (phones, whose 'close' framing crops the face's
 * lower third) keeps the essentials at phone resolution. It follows the
 * device class, never lowPower: a low-power laptop still gets 'wide'.
 *
 * `tearOffFactory` builds the hands' tear-off animation (living plan §4.9):
 * called once with {hands, materials, lowPower} and stepped after the
 * display, before the hands. It defaults to cockpitTearOff.js createTearOff,
 * so every cockpit ships the free fist and the film (both hidden at rest);
 * null leaves the tear-off out (tests, and Game on the rescue tier, which
 * links only the pre-wave programs): the free fist, then never shown, wears
 * the plain glove fabric, so the tear-off's smear program is not linked.
 *
 * `group` and `steeringWheel` (step 7 W2.1): empty groups to build into,
 * instead of new ones. Game builds the cockpit from its lazy chunk, after the
 * camera, the TV director and the grade already hold the halo group and the
 * wheel pivot they pose, so it hands both in; the result is the same scene
 * graph (the cockpit names them and hangs the wheel pivot first). dispose()
 * takes the group off its parent and empties it, as it does its own.
 *
 * `sharedUniforms` (step 7 W3a D7-7): the car light's uniforms
 * (createCarLightUniforms) when the cockpit is built after them, as a lazily
 * loaded cockpit is: its lighting adopts their sun, helmet and view frame
 * objects (cockpitLighting withSharedUniforms), so the car's paint keeps
 * reading the cockpit's values by reference. null, as for the eager start,
 * builds as before.
 *
 * @param {{lowPower?: boolean, panelTier?: 'wide'|'compact',
 *   tearOffFactory?: ((options: {hands: object, materials: object, lowPower: boolean}) =>
 *     {update: Function, dispose?: Function})|null,
 *   group?: THREE.Group, steeringWheel?: THREE.Group,
 *   sharedUniforms?: Record<string, {value: unknown}>|null}} [options]
 * @returns {{
 *   group: THREE.Group,
 *   steeringWheel: THREE.Group,
 *   update: (telemetry?: CockpitTelemetry|null, dt?: number) => void,
 *   setLightRig: (rig: object|null) => void,
 *   setLowShading: (low: boolean) => boolean,
 *   setTearOff: (gesture: import('./visorTimeline.js').TearOffGesture|null) => void,
 *   actions: import('./cockpitEvents.js').ActionOutputs,
 *   materials: import('./cockpitMaterials.js').CockpitMaterials,
 *   dispose: () => void,
 * }}
 */
export function createCockpit({
    lowPower = false,
    panelTier = 'wide',
    tearOffFactory = createTearOff,
    group = new THREE.Group(),
    steeringWheel = new THREE.Group(),
    sharedUniforms = null,
} = {}) {
    group.name = 'cockpit-interior';
    steeringWheel.name = 'cockpit-steering-wheel';
    group.add(steeringWheel);

    const materials = withSharedUniforms(sharedUniforms, () => createCockpitMaterials({ lowPower }));
    const resources = new Set();
    // One tier for the face and the screen: they are laid out for each other.
    const tier = panelTier === 'compact' ? 'compact' : 'wide';

    const wheel = createCockpitWheel({ lowPower, materials, panelTier: tier });
    steeringWheel.add(wheel.object);
    const display = createCockpitDisplay({ lowPower, materials, panelTier: tier });
    steeringWheel.add(display.object);

    const driver = createCockpitHands({ lowPower, materials });
    steeringWheel.add(driver.hands);
    group.add(driver.forearms);

    // One set of driver-action outputs for the Game's life, filled first
    // every frame and read by the wheel, the display and the hands.
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const driverActions = createCockpitActions({ lowPower, layout: COCKPIT_LAYOUT, outputs: actions });
    const tearOff = typeof tearOffFactory === 'function' ? tearOffFactory({ hands: driver, materials, lowPower }) : null;
    if (tearOff === null) {
        driver.freeFist.material = materials.get('fabric');
    }
    /** The visor's tear-off gesture (read by reference, never written here). */
    let gesture = null;

    const interior = createCockpitShell({ lowPower, materials });
    group.add(interior.group);

    const fallbackHalo = new THREE.Group();
    fallbackHalo.name = 'cockpit-fallback-halo';
    group.add(fallbackHalo);
    addMerged(fallbackHalo, 'cockpit-fallback-halo-frame', [
        shade(tube([[-0.79, 0.20, -1.12], [-0.48, 0.31, -1.38], [0, 0.34, -1.53],
            [0.48, 0.31, -1.38], [0.79, 0.20, -1.12]], 0.017, lowPower ? 16 : 24), PALETTE.halo.frame),
        shade(tube([[0, -0.19, -1.35], [0, 0.05, -1.44], [0, 0.34, -1.53]], 0.011, 8), PALETTE.halo.pillar),
    ], 98);
    fallbackHalo.scale.set(FALLBACK_HALO_SPREAD, FALLBACK_HALO_SPREAD, 1);

    // Reused every frame so the per-frame material hook allocates nothing.
    const materialContext = { group, steeringWheel, camera: null, telemetry: null };
    let disposed = false;

    /**
     * Camera owns steeringWheel.rotation.z (and, in onboard, the group's
     * pose); presentation never overwrites either.
     *
     * @param {CockpitTelemetry|null} [telemetry]
     * @param {number} [dt]
     */
    function update(telemetry, dt = 1 / 60) {
        if (disposed) return;
        const frame = telemetry ?? NO_TELEMETRY;
        const { aspect = 16 / 9, fov = REFERENCE_FOV_V, hasModel = false } = frame;
        frameWheel(finiteClamp(aspect, 0.3, 4, 16 / 9), finiteClamp(fov, 20, 120, REFERENCE_FOV_V), frame.framing);
        fallbackHalo.visible = !hasModel;
        // The shell (and its early-Z mask) is fitted to the P26 opening: the
        // procedural fallback body's cockpit has another shape.
        interior.group.visible = hasModel;

        // Game.js hangs the cockpit from the view camera instead of passing one.
        const camera = frame.camera ?? (group.parent?.isCamera ? group.parent : null);
        materialContext.camera = camera;
        const angle = steeringWheel.rotation.z;
        // 1. The driver's actions, before anything reads them this frame.
        driverActions.update(frame, dt, gesture, angle);
        // One rule for every reader: the actions reach them only once Game
        // feeds events. Until then the wheel keeps its own gear-diff paddle
        // trigger, the display its pre-living screen and the hands rest.
        const living = frame.events !== null && typeof frame.events === 'object' ? actions : null;
        // 2. The wheel animates its own parts; optional so a wheel without
        //    moving parts needs no stub.
        wheel.update?.(frame, dt, living);
        // 3. The screen, LEDs and cap lights.
        display.update(frame, dt, living);
        // 4. The tear-off's free hand and film. It reads the grip from the
        //    live hands and takes no wheel angle: passing one (a double into
        //    a call that is not always inlined) boxed a number on some frames
        //    at rest, which the rest-allocation gate caught.
        tearOff?.update(gesture, frame, dt, camera);
        // 5. The driver. The camera lets the arms skip drawing and
        //    re-uploading while off screen.
        driver.update(angle, frame, dt, camera, living, gesture);
        // 6. The lighting pass.
        materialContext.telemetry = frame;
        materials.update(materialContext, dt);
    }

    /**
     * The visor's tear-off gesture (visorTimeline.js createGesture), read by
     * reference every frame; null when there is no visor.
     *
     * @param {import('./visorTimeline.js').TearOffGesture|null} next
     */
    function setTearOff(next) {
        gesture = next !== null && typeof next === 'object' ? next : null;
    }

    /**
     * @param {number} aspect
     * @param {number} fovV Live vertical FOV, degrees.
     * @param {string} [framing] 'full' frames the whole wheel; anything else 'close'.
     */
    function frameWheel(aspect, fovV, framing) {
        if (framing === 'full') {
            frameFull(aspect, fovV);
        } else {
            frameClose(aspect, fovV);
        }
    }

    /**
     * 'close', the instrument view. Sizes the wheel physically
     * (BODY_WIDTH_SHARE at WHEEL_SIZE_FOV_H for this aspect) and hangs its
     * top edge on WHEEL_TOP_SLOPE, both measured from the actual eye. The
     * size depends on the aspect alone (it only changes where camera.js caps
     * the vertical FOV, below about 1.5:1): the FOV slider zooms the wheel
     * together with the car around it. The lower grips and rotaries may leave
     * the frame, as in helmet-cam footage; the display may not. Where it would
     * (the one bound taken at the live FOV, through the view's pitch), the
     * wheel rises towards the rim line first and shrinks only once it reaches
     * it.
     *
     * @param {number} aspect
     * @param {number} fovV
     */
    function frameClose(aspect, fovV) {
        const tanV = Math.tan(THREE.MathUtils.degToRad(fovV) / 2);
        const referenceTanH = Math.min(SIZE_TAN_H, CAPPED_TAN_V * aspect);
        const distance = WHEEL_DEPTH + EYE.z;
        const drop = WHEEL_BODY.top - WHEEL_BODY.instrumentBottom;
        // The widest outline sits widestZ·scale nearer the eye than the plane.
        const byWidth = BODY_WIDTH_SHARE * referenceTanH * distance
            / (WHEEL_BODY.halfWidth + BODY_WIDTH_SHARE * referenceTanH * WHEEL_BODY.widestZ);
        // The floor as a sight line below the eye: the view looks VIEW_PITCH
        // down, so the frame's bottom reaches that much further down too.
        const floorSlope = Math.tan(Math.atan(INSTRUMENT_FLOOR_NDC * tanV) - VIEW_PITCH);
        // Highest top edge that keeps the housing above the floor at full size.
        // The housing is nearer the eye than the top edge, so both depths enter.
        const neededSlope = (floorSlope * (distance - WHEEL_BODY.instrumentZ * byWidth) + drop * byWidth)
            / (distance - WHEEL_BODY.topZ * byWidth);
        const slope = THREE.MathUtils.clamp(neededSlope, WHEEL_TOP_SLOPE, WHEEL_TOP_RIM_SLOPE);
        const byInstruments = Math.max(0.05, slope - floorSlope) * distance
            / (drop + slope * WHEEL_BODY.topZ - floorSlope * WHEEL_BODY.instrumentZ);
        placeWheel(Math.min(byWidth, byInstruments), slope, distance);
    }

    /**
     * 'full', the whole wheel. The same rule as 'close' with other anchors:
     * the grips' outer span (gripHalfWidth at the grips' depth gripZ) sizes
     * it, and the lowest point of the lofted grips (lowestY; lowestZ is the
     * depth that bounds every loft vertex as seen from the eye) is the floor.
     * Sized for the whole wheel it no longer fits under the 12° sight line,
     * so it usually rises to the rim line and shrinks slightly there.
     *
     * @param {number} aspect
     * @param {number} fovV
     */
    function frameFull(aspect, fovV) {
        const tanV = Math.tan(THREE.MathUtils.degToRad(fovV) / 2);
        // Portrait windows keep 'close''s limit: the vertical cap sizes them.
        const referenceTanH = Math.min(FULL_SIZE_TAN_H, CAPPED_TAN_V * aspect);
        const distance = WHEEL_DEPTH + EYE.z;
        const drop = WHEEL_BODY.top - WHEEL_BODY.lowestY;
        const byWidth = FULL.widthShare * referenceTanH * distance
            / (WHEEL_BODY.gripHalfWidth + FULL.widthShare * referenceTanH * WHEEL_BODY.gripZ);
        const floorSlope = Math.tan(Math.atan(FULL.floorNdc * tanV) - VIEW_PITCH);
        const neededSlope = (floorSlope * (distance - WHEEL_BODY.lowestZ * byWidth) + drop * byWidth)
            / (distance - WHEEL_BODY.topZ * byWidth);
        const slope = THREE.MathUtils.clamp(neededSlope, WHEEL_TOP_SLOPE, WHEEL_TOP_RIM_SLOPE);
        const byFloor = Math.max(0.05, slope - floorSlope) * distance
            / (drop + slope * WHEEL_BODY.topZ - floorSlope * WHEEL_BODY.lowestZ);
        placeWheel(Math.min(byWidth, byFloor), slope, distance);
    }

    /**
     * Hangs the wheel's top edge on `slope` (tan below the eye) at `scale`.
     *
     * @param {number} scale
     * @param {number} slope
     * @param {number} distance Eye to wheel plane, m.
     */
    function placeWheel(scale, slope, distance) {
        steeringWheel.scale.setScalar(scale);
        steeringWheel.position.set(0,
            EYE.y + slope * (distance - WHEEL_BODY.topZ * scale) - WHEEL_BODY.top * scale,
            -WHEEL_DEPTH);
        // Fingers keep contact with the wheel while elbows stay down beside
        // the seat. Every frame, independently of the display throttle.
        driver.forearms.position.copy(steeringWheel.position);
        driver.forearms.scale.copy(steeringWheel.scale);
    }

    function addMerged(parent, name, parts, renderOrder) {
        const geometry = mergeGeometries(parts, false);
        for (const part of parts) part.dispose();
        if (!geometry) throw new Error(`Cockpit: ${name} parts do not share one vertex layout`);
        resources.add(geometry);
        geometry.computeBoundingSphere();
        const mesh = new THREE.Mesh(geometry, materials.get('trim'));
        mesh.name = name;
        mesh.renderOrder = renderOrder;
        mesh.frustumCulled = false;
        parent.add(mesh);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        group.removeFromParent();
        gesture = null;
        tearOff?.dispose?.();
        driver.dispose();
        interior.dispose();
        display.dispose();
        wheel.dispose();
        for (const resource of resources) resource.dispose();
        resources.clear();
        materials.dispose();
        group.clear();
    }

    frameWheel(16 / 9, REFERENCE_FOV_V);
    return {
        group,
        steeringWheel,
        update,
        setLightRig: rig => materials.setLightRig(rig),
        setLowShading: low => materials.setLowShading(low),
        setTearOff,
        /** Read-only for callers: this frame's driver-action outputs (tests, DEV hooks). */
        actions,
        materials,
        dispose,
    };
}

function tube(points, radius, segments) {
    const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    return new THREE.TubeGeometry(curve, segments, radius, 5, false);
}

function finiteClamp(value, min, max, fallback) {
    return Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, max) : fallback;
}
