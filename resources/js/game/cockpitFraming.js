import { PADOK_CAR_BOOT } from './carBoot.generated.js';

/**
 * Where the driver's eye sits in the car. Shared by the onboard camera
 * (camera.js) and the camera-space cockpit, so the eye and the geometry that
 * was authored around it cannot drift apart.
 *
 * All values are metres in the car rig's body frame: the car faces +Z, +Y is
 * up, and the driver's right-hand side is -X (forward × up).
 *
 * Every number comes from the „Падок P26" car contract (extras.padok of
 * public/game-models/padok-car.glb) through the generated boot module, so the
 * eye, the cockpit opening and the onboard framing follow the shipped car and
 * nothing here is measured by hand. Each value is copied by component into a
 * literal of its own: a frame never reads the boot module's frozen arrays.
 */

const { eye, cockpit, onboard } = PADOK_CAR_BOOT;
const framing = onboard.framing.constants;

/**
 * The adopted onboard framing (car spec §5.6, R1 = the POV harness run the
 * contract was packed with): the view's pitch below the chassis, the camera
 * eye's offset from the design eye (mm), the 'full' wheel's rim sight line,
 * the 'close' wheel's top-edge sight line (degrees below the eye) and the
 * 'full' grips' floor (NDC). camera.js and cockpit.js derive their onboard
 * constants from it.
 */
export const ONBOARD_FRAMING = Object.freeze({
    key: onboard.framing.key,
    pitchDeg: framing.pitchDeg,
    liftMm: framing.liftMm,
    forwardMm: framing.forwardMm,
    sideMm: framing.sideMm,
    rimDeg: framing.rimDeg,
    closeDeg: framing.closeDeg,
    fullFloorNdc: framing.fullFloorNdc,
});

/**
 * The eye the cockpit shell, wheel and hands are authored for, relative to the
 * helmet anchor (carModel cockpitPosition = extras.eye.helmetAnchor). The
 * chassis-locked cockpit group sits here, on the centreline and unshaken, so
 * it stays in register with the car's cockpit opening whatever the head does.
 */
export const DESIGN_EYE_OFFSET = Object.freeze({ x: eye.designEyeOffset[0], y: eye.designEyeOffset[1], z: eye.designEyeOffset[2] });

/**
 * Where the camera actually looks from, relative to the design eye: R1's
 * lift, forward and side offsets. The lift clears the cockpit lip so the
 * nose, both front tyres and the road ahead read as in helmet-cam footage;
 * the shift to the right eye moves the halo pillar off the vanishing point,
 * so the car directly ahead is not hidden behind it. R1 takes the eye 2 cm
 * back together with the 7° pitch. The framing study (POV harness,
 * scripts/game/car/pov) chose the set; cockpit-framing-selftest re-measures
 * it on the real car (owner rule and D2 on the laptop set).
 */
export const ONBOARD_EYE = Object.freeze({ side: framing.sideMm / 1000, lift: framing.liftMm / 1000, forward: framing.forwardMm / 1000 });

/**
 * Halo centre pillar in the onboard view (K5 rig.setOnboardView, camera.js
 * setHaloColumn): drawn as modelled, translucent, or left out. The first is
 * the default.
 *
 * @type {ReadonlyArray<'shown'|'ghost'|'hidden'>}
 */
export const HALO_COLUMN_MODES = Object.freeze(['shown', 'ghost', 'hidden']);

/**
 * The design eye in the body frame (extras.eye.design): the helmet anchor
 * plus DESIGN_EYE_OFFSET. camera.js designEye() falls back to this point
 * before any helmet exists. cockpitShell.js converts the opening into
 * cockpit space around it; the framing selftest pins it against
 * cockpitPosition() on the real GLB.
 */
export const DESIGN_EYE_BODY = Object.freeze({ x: eye.design[0], y: eye.design[1], z: eye.design[2] });

/**
 * Inner edge of the P26 cockpit opening in the body frame (extras.cockpit.
 * opening): the rim's inner edge from beside the headrest (FIA X 1650, aft of
 * the eye, where the rim rises to the headrest) along the side, round the
 * R150 front corner to the centreline. Left half (x ≥ 0); the right half
 * mirrors it. The framing selftest checks it against the car's body.
 *
 * The camera-space tub hangs from this edge as a convex well: seen from any
 * eye above the opening, the well projects inside the edge's own outline, so
 * the tub never paints over the nose, tyres or coaming.
 *
 * @type {ReadonlyArray<readonly [number, number, number]>}
 */
export const COCKPIT_OPENING = Object.freeze(cockpit.opening.map((point) => Object.freeze([point[0], point[1], point[2]])));

/** The tub's floor in the body frame (extras.cockpit.floorY): the seat pan's height. */
export const COCKPIT_FLOOR_Y = cockpit.floorY;
