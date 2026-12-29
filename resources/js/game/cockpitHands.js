import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DIGIT_FLEX_DEG } from './cockpitActions.js';
import { DIGIT } from './cockpitEvents.js';
import { COCKPIT_LAYOUT, THUMB_REACH } from './cockpitLayout.js';
import { PALETTE, createCockpitMaterials, shade } from './cockpitMaterials.js';
import { GRIP_ENVELOPE } from './cockpitWheel.js';

const GLOVE_ORDER = 106;
/**
 * The index, middle and ring fingers (driver-digits): over the wheel body
 * (100), under the grips (103) and the face (103.25). A digit flexing round
 * the grip then disappears behind it the way a real finger does, instead of
 * being painted over the rubber.
 */
export const DIGIT_ORDER = 102.5;
/**
 * The tear-off's free fist: just over the attached glove (106), which it
 * replaces while the left hand is off the wheel. Equal renderOrders would fall
 * back to object depth, undefined for a moving glove.
 */
export const FREE_FIST_ORDER = 106.1;
/**
 * The arms: over the gloves and the free fist, whose heel their gauntlets
 * cover, under the tear-off's film (106.2). They reach in from the driver, so
 * nothing they cross on screen is nearer to the eye, at any lock.
 */
const ARM_ORDER = 106.15;
const NO_TELEMETRY = Object.freeze({});
/** Baked contact/cavity darkening never takes more than this off a glove vertex (the gussets' own depth comes on top: GUSSET). */
const MIN_OCCLUSION = 0.65;
/**
 * What the footwell's shade leaves of the sleeve at the elbow; it is gone
 * short of the wrist. At full lock the dark half lies over the tub and the
 * wheel, and parts from them and from the glove. The light half crosses the
 * road: as dark as the elbow, it would make the flash meter's step there on
 * phones, twice a corner. Deeper than this the elbow nears Neutral's crushed
 * toe (cockpit-lighting-selftest COCKPIT_LIGHT_TABLE=1, forearm columns).
 */
const SLEEVE_MIN_OCCLUSION = 0.6;
/**
 * The upper arm's: it only shows at full lock, in the bottom corner under the
 * elbow, turned up to the light. Lit like the forearm it stood there as a pale
 * patch (1.2x the forearm on screen).
 */
const UPPER_ARM_OCCLUSION = 0.45;

/**
 * Glove colourways. Each names exactly the five albedos the driver wears:
 * `fabric` (the knit: back of the hand, fingers and thumb; its darker tones
 * paint the fingers' gussets, the seams and the folds), `palm` (suede: the
 * palm, the guard over the knuckles, the thumb's grip side, the gauntlet's
 * strap and binding), `cuff` (the gauntlet's knit), `chevron` (the piping
 * round the guard) and `trim` (the suit's cuff under the strap).
 *
 * Graphite is the default; blue-grey is its coloured sister; ivory, white
 * with Padok-red piping and trim, was the look until W7. The owner picks one
 * by GLOVE_COLOURWAY (or `colourway`). Two rules hold for the first two, both
 * from what ivory did on screen (asserted by the lighting selftest). At
 * night, over a full turn of the car under its fixed key, the glove averages
 * at most about 2.2x the tub's brightness, and reaches 2.8x with the key
 * behind the driver, which leaves the well dark (ivory: 4x and 5x, the
 * brightest thing in the cockpit). And nothing on them is a saturated red,
 * which the flash meter counts on its own.
 *
 * The cockpit is lit and tone-mapped with the world's exposure, so a glove
 * darker than the rubber it holds disappears into the wheel: every `fabric`
 * stays at least 1.5x and every `palm` 1.2x the grip's linear luminance
 * (asserted by the hands selftest; re-run cockpit-lighting-selftest with
 * COCKPIT_LIGHT_TABLE=1 after changing a colourway).
 */
export const GLOVE_COLOURWAYS = deepFreeze({
    graphite: { fabric: 0x8b8e93, palm: 0x6f7277, cuff: 0x86888d, chevron: 0x5c5e62, trim: 0x86888d },
    ivory: {
        fabric: PALETTE.glove.fabric,
        palm: PALETTE.glove.suedeLight,
        cuff: PALETTE.glove.cuff,
        chevron: PALETTE.glove.chevron,
        trim: PALETTE.sleeve.trim,
    },
    blueGrey: { fabric: 0x818d9d, palm: 0x6b7480, cuff: 0x838b97, chevron: 0x565e69, trim: 0x838b97 },
});

/** The colourway every cockpit wears unless `colourway` is passed: 'graphite', 'ivory' or 'blueGrey'. */
export const GLOVE_COLOURWAY = 'graphite';

/**
 * The right grip as the gloves see it, wheel-local metres (mirror x for the
 * left): cockpitWheel's GRIP_ENVELOPE (contract K3) narrowed to the box where
 * the grip is solid at hand height, used for contact shading and the pose
 * checks. The palm lies on the driver-facing front face and the thumb's pad
 * on the thumb rest's front (thumbRestFrontZ); past its static root no finger
 * crosses the front face (a digit there would paint under the grip).
 */
export const GRIP_PROXY = Object.freeze({
    innerX: GRIP_ENVELOPE.innerX[0],
    outerX: 0.24,
    backZ: GRIP_ENVELOPE.backZ,
    frontZ: GRIP_ENVELOPE.frontZ,
    bottomY: -0.104,
    topY: 0.091,
    thumbRest: GRIP_ENVELOPE.thumbRest,
    thumbRestFrontZ: GRIP_ENVELOPE.thumbRestFrontZ,
});

/**
 * The grip a flexing digit presses against (right hand; mirror x): GRIP_PROXY
 * shrunk by 1 mm, the fabric's give. No digit vertex goes deeper inside it
 * than it rests.
 */
export const GRIP_CONTACT = Object.freeze({
    innerX: GRIP_PROXY.innerX + 0.001,
    outerX: GRIP_PROXY.outerX - 0.001,
    bottomY: GRIP_PROXY.bottomY + 0.001,
    topY: GRIP_PROXY.topY - 0.001,
    backZ: GRIP_PROXY.backZ + 0.001,
    frontZ: GRIP_PROXY.frontZ - 0.001,
});

/**
 * Authored right glove (GLOVE_POSE v2) in wheel-local metres; the left
 * mirrors x. Real sizes carry over at ~1.36 wheel-local metres per metre, the
 * factor the first glove used (its knuckle row, 0.119, for an 87 mm hand):
 * the knuckle row 0.111 across (82 mm; plan v2's brief asks 85-90, an open
 * item), fingers 0.027-0.031 across (20-23 mm), the thumb 0.078 from its
 * lean pivot to its tip (57 mm, THUMB_REACH). cockpit-hands-selftest pins
 * the row and the fingers at that factor.
 *
 * The hand lies on the grip's driver-facing front with its palm against the
 * grip, and the fingers close round the outer flank towards the back, the
 * index across the top towards the paddle. Seen from the eye the back of the
 * hand turns out and towards the eye, its knuckle edge and the proximal
 * finger segments (with dark gaps between them) form the outer contour and
 * the fingers disappear behind the grip; the thumb comes out from under the
 * web and crosses the spoke with its pad on the thumb rest. Nothing of a
 * finger is drawn where it would pass behind the grip from any eye the
 * cockpit is framed for. At full lock (ARM_RIG.lock) the eye looks down on
 * the knuckles of the hand over the rim.
 *
 * Every surface is a sweep or a loft with shared normals; albedo changes
 * (knit back, suede palm and knuckle guard, the fingers' dark gussets, bands)
 * keep crisp edges, seams and folds are flat strips laid on them, and the
 * shade of contact, of the gaps between fingers and of the valleys between
 * knuckles is baked into the vertex colours.
 *
 * The cockpit draws without depth testing, so a later part covers an earlier
 * one: the fingers come first (the body's knuckle edge covers their roots),
 * then the thumb (the body's web end covers its root, the thenar) and the
 * body (back, palm and web as one lofted surface). The arm paints after the
 * glove: its gauntlet (ARM_RIG.gauntlet) covers the hand's heel.
 */
export const GLOVE_POSE = deepFreeze({
    /** Where the sleeve meets the glove (the forearm's distal end). */
    wrist: [0.232, -0.082, 0.072],
    /**
     * Centre and radius of the gauntlet's rim round the resting hand (the
     * last of ARM_RIG.gauntlet's rings): it shades the heel that goes into it.
     */
    cuffRim: { centre: [0.2128, -0.067, 0.0546], radius: 0.03 },
    /**
     * The hand's body, as horizontal slices from inside the gauntlet up to the
     * index knuckle: [y, web x, web z, knuckle x, knuckle z, back, front]. A
     * slice is a rounded slab from its web end (under the thumb) to its
     * knuckle end, `back` thick over that line and `front` under it (the palm
     * on the grip). The loft between them is one smooth surface, closed over
     * the top of the index knuckle and open inside the gauntlet.
     */
    body: [
        [-0.088, 0.229, 0.07, 0.231, 0.07, 0.022, 0.022],
        [-0.070, 0.21, 0.07, 0.232, 0.062, 0.019, 0.018],
        [-0.046, 0.204, 0.073, 0.235, 0.061, 0.018, 0.016],
        [-0.014, 0.207, 0.075, 0.234, 0.064, 0.0165, 0.0155],
        [0.014, 0.214, 0.074, 0.232, 0.066, 0.0155, 0.015],
        [0.034, 0.213, 0.072, 0.225, 0.069, 0.0135, 0.013],
    ],
    /** Slice squareness (superellipse exponent: 1 an ellipse, lower is boxier). */
    bodyShape: 0.82,
    /**
     * Knuckles on the body's knuckle edge at each finger's height: how far a
     * knuckle stands out along its finger and up [out, back], the share of
     * `out` the edge falls back by between two, and their width in height
     * (exp(-|d / spread| ^ round): round as the fingers they lie on). The
     * valleys take up to `valley` of shade.
     */
    knuckle: { out: 0.0085, recess: 0.3, back: 0.005, spread: 0.0105, round: 3.4, valley: 0.45 },
    /**
     * Where the knit of the back ends (`a` along the back, as in `seams`): in
     * the suede guard over the knuckles, and in the palm's suede, which comes
     * round the web and lies on the grip.
     */
    knit: { guard: 0.3, web: -0.82 },
    /**
     * Fingers, little to index: from the knuckle (under the body's knuckle
     * edge) round the grip's outer front corner and back along its flank.
     * They end where the eye loses them behind the grip.
     */
    fingers: [
        { points: [[0.237, -0.047, 0.06], [0.252, -0.048, 0.049], [0.258, -0.049, 0.03]], radius: [0.0136, 0.0123] },
        { points: [[0.238, -0.021, 0.064], [0.256, -0.022, 0.053], [0.263, -0.023, 0.032], [0.264, -0.024, 0.014]], radius: [0.0152, 0.0137] },
        { points: [[0.234, 0.008, 0.067], [0.255, 0.007, 0.057], [0.264, 0.005, 0.035], [0.265, 0.004, 0.015]], radius: [0.0156, 0.0141] },
        { points: [[0.224, 0.036, 0.07], [0.249, 0.037, 0.063], [0.263, 0.036, 0.042], [0.265, 0.035, 0.02]], radius: [0.0148, 0.0134] },
    ],
    /**
     * Thumb from its root inside the gauntlet (the thenar pad, under the
     * body's web end) over the grip's inner front and the spoke to its pad on
     * the thumb rest, bending in at its last joint; radius profile [u, r].
     * Its back is knit, its inner side and pad suede.
     */
    thumb: {
        points: [[0.222, -0.08, 0.068], [0.21, -0.048, 0.071], [0.204, -0.016, 0.075], [0.2, 0.017, 0.079], [0.186, 0.039, 0.0733]],
        radius: [[0, 0.019], [0.3, 0.0185], [0.52, 0.0165], [0.76, 0.0146], [1, 0.0122]],
    },
    /**
     * Seams and folds: strips `half` metres to either side of a line (3 mm
     * across in all, so they hold up on phones), painted right after the part
     * they lie on. On the body the line is a curve through [y, a] stations
     * (a: -1 web end … 1 knuckle end, on the back); the first two run along
     * the edges of `knit`. On a finger or the thumb it crosses the back at
     * `at` of the length, `reach` radians to either side of the middle, which
     * `turn` moves towards the palm's inner side. `tone` is a darker tone of
     * the knit; without it the strip is the piping, `chevron`. `groove` leans
     * the strip's edges, so the light draws a furrow. `lowPower` keeps a strip
     * on phones.
     */
    seams: [
        { on: 'body', path: [[-0.066, 0.3], [0.034, 0.3]], half: 0.0015, lowPower: true },
        { on: 'body', path: [[-0.066, -0.82], [0.034, -0.82]], half: 0.0014, tone: 0.45, lowPower: true },
        { on: 'body', path: [[-0.034, 0.24], [-0.048, 0.16], [-0.066, 0.1]], half: 0.0013, tone: 0.45, groove: 0.5 },
        { on: 'body', path: [[-0.0065, 0.26], [-0.026, 0.1], [-0.066, -0.08]], half: 0.0013, tone: 0.45, groove: 0.5, lowPower: true },
        { on: 'body', path: [[0.02, 0.14], [0, -0.06], [-0.028, -0.24], [-0.066, -0.34]], half: 0.0013, tone: 0.45, groove: 0.5 },
        { on: 'finger', at: 0.34, reach: 1.05, half: 0.0014, tone: 0.42, groove: 0.7, lowPower: true },
        { on: 'finger', at: 0.62, reach: 1.05, half: 0.0014, tone: 0.42, groove: 0.7 },
        { on: 'thumb', at: 0.87, reach: 1.5, turn: 0.4, half: 0.0014, tone: 0.42, groove: 0.7, lowPower: true },
    ],
    /**
     * The fingers that move (living cockpit A and K), by index into
     * `fingers`: ring, middle, index. They are drawn as driver-digits
     * (DIGIT_ORDER, under the grips) and run on `digitReach` metres behind the
     * grip, curling on at `digitCurl` times their own turn and tapering to
     * `digitTaper` of the tip radius, so a flexed digit never ends in a
     * visible stump: the grip paints over the run-on. Their first `digitRoot`
     * of the length stays with the glove (106, static): the index's crosses
     * the top of the grip's front on its way to the paddle, where a digit
     * would paint under the grip. Every build of a finger shares its rings,
     * so the stretches are one surface. The little finger stays with the glove. Measured
     * (cockpit-hands-selftest): at rest the gloves and digits draw the
     * authored glove within 1 px at every shipped framing.
     */
    digits: [1, 2, 3],
    digitReach: 0.014,
    digitTaper: 0.4,
    digitCurl: 1,
    digitRoot: 0.42,
});

/**
 * The digits' two-joint rig (living cockpit A, K). Both joints turn about +y
 * (the knuckle row): the base joint where the static root ends
 * (GLOVE_POSE.digitRoot of the authored length) takes 1 − `tipShare` of a
 * flex, the second joint `knuckle` of the length along takes the rest. Each
 * bone blends in over `blend` of the length past its joint, so the digit
 * under the glove's root never moves. Full flex per `actions.digits` entry is
 * cockpitActions' DIGIT_FLEX_DEG (the index pulls a paddle, middle and ring
 * hold the clutch). A slice is rewritten only when its flex moves by more
 * than `epsilon`, and snaps exactly to the authored pose at 0.
 */
export const DIGIT_RIG = deepFreeze({ knuckle: 0.55, blend: 0.1, tipShare: 0.4, epsilon: 1e-4 });

/**
 * The thumb's lean (plan X23): OT and BOOST sit beyond THUMB_REACH, so a
 * deployment turns the thumb towards its cap about the face normal through
 * THUMB_REACH's pivot (at most leanMaxDeg) and lifts it liftZ off the rest; it
 * never touches a cap. The thenar pad follows at `thenarWeight`, and the
 * thumb's weight rises from that at its root to 1 by `rootSpan` along it.
 */
export const THUMB_RIG = deepFreeze({ thenarWeight: 0.35, rootSpan: 0.4 });

/**
 * Bytes a lean frame may send ([desktop, low power]): the glove's position
 * and normal attributes whole, both hands, for the ~17 frames of a lean.
 * Plan v2 §7 accepts this worst case (55 / 27 KB) over the per-frame 25 /
 * 10 KB of other animation: an update range for the thumb slices alone
 * would allocate its range objects on every upload (three r180
 * addUpdateRange, and the renderer sorts them with a new closure).
 */
export const THUMB_LEAN_UPLOAD = Object.freeze([55 * 1024, 27 * 1024]);

/**
 * Shadow-casting ellipsoid of the right glove (mirrored for the left), in
 * the hands' local space: the body (back, palm and web) and the knuckles,
 * leaving out the gauntlet and the thumb. Declared to the lighting pass
 * through materials.setHandShadowProxy() so the gloves shade the wheel they
 * hold; the tear-off smears the free fist by its centre (the palm).
 */
export const GLOVE_SHADOW = deepFreeze({ center: [0.224, -0.016, 0.067], radii: [0.047, 0.075, 0.034] });

/**
 * Arm rig. Joints are solved every frame; the segment lengths only change
 * when the wheel is re-framed (resize or FOV).
 */
export const ARM_RIG = deepFreeze({
    /** Right shoulder joint in cockpit-group metres (+x is the driver's right, -z forward). */
    shoulder: [0.24, -0.36, -0.06],
    /** Right elbow pole: out, down and back towards the seat. */
    pole: [1, -0.7, 0.3],
    /**
     * Largest wheel angle (rad) the arms must reach, with the reach margin.
     * Mirrors camera.js CHASE_TUNING.wheelLock, which clamps
     * steeringWheel.rotation.z; the hands selftest fails if the camera's lock
     * outgrows this one. (Candidate for a shared cockpitFraming WHEEL_LOCK.)
     */
    lock: 1.9,
    reachMargin: 1.06,
    upperShare: 0.52,
    /** Shoulder sway: metres per m/s² of lateral and longitudinal G, cap and rate (1/s). */
    swayLateral: 0.0004,
    swayLongitudinal: 0.0003,
    swayLimit: 0.02,
    swayRate: 8,
    /**
     * Radius profiles [t, radius] in wheel-scaled metres, t from the proximal
     * joint. The upper arm is open at the elbow and ends at the radius of the
     * forearm's round end, which fills it from every side.
     */
    upperRadius: [[0, 0.06], [1, 0.048]],
    foreRadius: [[0, 0.048], [0.22, 0.051], [0.6, 0.043], [0.88, 0.036], [1, 0.034]],
    /**
     * The forearm's end as rings [metres past the wrist, radius], a colour
     * band between each two: the suit's cuff, then the glove's gauntlet over
     * the heel of the hand, its suede strap, its knit and its suede binding.
     * They are rings of the forearm and not of the hand, as in a real glove:
     * at full lock the wrist bends by 90° and more, and a strap fixed to the
     * hand stood across the sleeve there, open towards the eye. The suit's
     * cuff is only an edge: on the ivory set it is red, and the flash meter
     * counts red.
     */
    gauntlet: [[-0.0115, 0.0358], [-0.0055, 0.0357], [0.013, 0.034], [0.0243, 0.0318], [0.03, 0.03]],
    /**
     * Angles round the arm (rad): 0 outward, π/2 towards the driver on the
     * right arm; the left mirrors them. The eye looks at the forearm from
     * about 2.0, at rest and at full lock. The strap's pull tab: its middle,
     * half-width and tone.
     */
    strapTab: { at: 1.3, half: 0.36, tone: 0.55 },
    /** The sleeve's sewn seam, from the elbow to the cuff. */
    seam: { at: 1.05, half: 0.04, tone: 0.58 },
    /**
     * The sleeve's folds, elbow to wrist: creases with a puff of cloth between
     * each two. [t, how far t swings round the arm, the side it is deepest on,
     * its depth there (0 on the far side)]; fewer on low power.
     */
    folds: [
        [[0.09, 0.03, 1.9, 0.9], [0.19, -0.035, 2.3, 1], [0.34, 0.05, 1.5, 0.8],
            [0.56, -0.05, 2.4, 0.6], [0.76, 0.045, 1.7, 0.8], [0.9, -0.025, 2.2, 0.9]],
        [[0.12, 0.035, 1.9, 1], [0.32, -0.04, 2.2, 0.8], [0.66, 0.045, 1.6, 0.6], [0.89, -0.025, 2, 0.9]],
    ],
    /** A fold of depth 1: how far it sinks and a puff swells (shares of the radius), how far its sides lean, and what its shade leaves. */
    fold: { sink: 0.035, swell: 0.03, lean: 0.62, shade: 0.72 },
    /**
     * The wrist's turn about the forearm for a wheel angle s: -(k0 s + k1 s³)
     * at the wrist, none at the elbow. Fitted to the solved arms (the twist of
     * the hand against the forearm, swing taken out): both arms, both framings,
     * within 9° over the whole lock, 71° at its end.
     */
    wristTurn: [0.45, 0.055],
});

/**
 * @typedef {object} ArmPose One arm's joints in the `forearms` frame.
 * @property {THREE.Vector3} shoulder
 * @property {THREE.Vector3} elbow
 * @property {THREE.Vector3} wrist
 * @property {number} [upperLength] Filled in by getArmPose.
 * @property {number} [foreLength] Filled in by getArmPose.
 */

/**
 * Driver's hands and arms. Gloves grip the wheel in its local frame (one
 * merged draw). Each arm is one draw with two rigid segments: the forearm is
 * the mesh's own frame (elbow at the origin, wrist at +Y), the upper arm's
 * vertices are rewritten into that frame when the pose changes, and the
 * forearm's with the wrist's turn (ARM_RIG.wristTurn). A two-bone solve keeps
 * both lengths constant and bends the elbow towards a fixed pole. The forearm
 * ends in the glove's gauntlet, painted over the hand it holds.
 *
 * `hands` goes on the wheel (the group the camera turns) and `forearms` must
 * share the wheel's parent: the arms compare the two parent-space transforms,
 * so any local transform of `forearms` works (the cockpit gives it the wheel's
 * position and scale), but parented anywhere else the sleeves detach. Wheel
 * rotation is read from `hands.parent`, so the sleeve always meets the glove
 * that is drawn.
 *
 * The gloves wear materials.get('fabric'), the arms 'suit'; an explicit
 * `material` overrides both (selftests, custom rigs). With neither, the hands
 * own a private material set. A shared set also learns the gloves' shadow
 * ellipsoid (GLOVE_SHADOW), and forgets it on dispose.
 *
 * `hands` and `forearms` are THREE.Groups: keep their renderOrder 0. three.js
 * sorts a Group's whole subtree by the Group's renderOrder before each mesh's own.
 *
 * Living cockpit. The index, middle and ring fingers are their own draw,
 * `driver-digits` (DIGIT_ORDER, under the grips), rigged per DIGIT_RIG; the
 * thumbs lean per THUMB_RIG. update() reads `actions` (cockpitEvents
 * ActionOutputs: digits, thumb, thumbTarget) and rewrites a slice only when
 * its value moves, uploading the whole attribute (update ranges allocate);
 * at rest nothing is written or sent. While the visor's `gesture` is active
 * the left hand's digits and thumb stay at rest (plan X10).
 *
 * The tear-off (cockpitTearOff.js) takes the left hand off the wheel through
 * three calls: getAttachedMatrix() is where the glove is held (hands-local to
 * the `forearms` frame); setLeftAttached(false) stops drawing the left glove
 * and digits (drawRange: the left hand's indices come first) and shows
 * `freeFist`, a static copy of the whole left glove (buildLegacyGlove with
 * `fist`: finer, and its digits closed round nothing; fabricFree,
 * FREE_FIST_ORDER, a child of `forearms`, hidden at rest); setLeftOverride(m)
 * places that fist and the left arm's wrist with `m` instead of the wheel.
 *
 * @param {{
 *   lowPower?: boolean,
 *   material?: THREE.Material,
 *   materials?: import('./cockpitMaterials.js').CockpitMaterials,
 *   colourway?: keyof typeof GLOVE_COLOURWAYS,
 * }} [options]
 * @returns {{
 *   hands: THREE.Group,
 *   forearms: THREE.Group,
 *   freeFist: THREE.Mesh,
 *   leftIndexCount: number,
 *   leftDigitIndexCount: number,
 *   update: (angle?: number, telemetry?: {gLong?: number, gLat?: number}, dt?: number, camera?: THREE.Camera|null,
 *     actions?: import('./cockpitEvents.js').ActionOutputs|null,
 *     gesture?: import('./visorTimeline.js').TearOffGesture|null) => void,
 *   getArmPose: (side: 'left'|'right', target: ArmPose) => ArmPose,
 *   getAttachedMatrix: (side: 'left'|'right', target: THREE.Matrix4) => THREE.Matrix4,
 *   setLeftOverride: (matrix: THREE.Matrix4|null) => void,
 *   setLeftAttached: (attached: boolean) => void,
 *   dispose: () => void,
 * }}
 */
export function createCockpitHands({ lowPower = false, material, materials, colourway = GLOVE_COLOURWAY } = {}) {
    const colors = GLOVE_COLOURWAYS[colourway];
    if (!colors) throw new Error(`Unknown glove colourway: ${colourway}`);
    const hands = new THREE.Group();
    hands.name = 'cockpit-driver-hands';
    const forearms = new THREE.Group();
    forearms.name = 'cockpit-driver-forearms';
    const privateMaterials = material || materials ? null : createCockpitMaterials({ lowPower });
    const fabric = material ?? (materials ?? privateMaterials).get('fabric');
    const suit = material ?? (materials ?? privateMaterials).get('suit');
    const geometries = new Set();
    let disposed = false;

    const set = buildGloveSet(lowPower, colors);
    const gloves = new THREE.Mesh(own(set.gloves.geometry), fabric);
    gloves.name = 'driver-racing-gloves';
    gloves.renderOrder = GLOVE_ORDER;
    gloves.frustumCulled = false;
    hands.add(gloves);
    const digits = new THREE.Mesh(own(set.digits.geometry), fabric);
    digits.name = 'driver-digits';
    digits.renderOrder = DIGIT_ORDER;
    digits.frustumCulled = false;
    hands.add(digits);
    materials?.setHandShadowProxy?.(GLOVE_SHADOW, hands);

    // The tear-off's free left fist: posed by setLeftOverride, never by the wheel.
    const freeFist = new THREE.Mesh(own(set.fist), material ?? (materials ?? privateMaterials).get('fabricFree'));
    freeFist.name = 'driver-free-fist';
    freeFist.renderOrder = FREE_FIST_ORDER;
    freeFist.frustumCulled = false;
    freeFist.visible = false;
    freeFist.matrixAutoUpdate = false;
    forearms.add(freeFist);

    // Rig data: the authored (bind) pose, rewritten from on every change.
    const glovePosition = set.gloves.geometry.attributes.position;
    const gloveNormal = set.gloves.geometry.attributes.normal;
    const digitPosition = set.digits.geometry.attributes.position;
    const digitNormal = set.digits.geometry.attributes.normal;
    for (const attribute of [glovePosition, gloveNormal, digitPosition, digitNormal]) attribute.setUsage(THREE.DynamicDrawUsage);
    const gloveBind = { position: glovePosition.array.slice(), normal: gloveNormal.array.slice() };
    const digitBind = { position: digitPosition.array.slice(), normal: digitNormal.array.slice() };
    const digitSlices = set.digits.slices;
    const digitRestDepth = set.digits.restDepth;
    const thumbSlices = set.gloves.thumbs;
    // Last written values: flex per digit slice; lean, lift, target per thumb.
    const digitState = new Float64Array(digitSlices.length);
    const thumbState = new Float64Array(thumbSlices.length * 3);
    for (let i = 0; i < thumbSlices.length; i++) thumbState[i * 3 + 2] = -1;
    const leftIndexCount = set.gloves.leftIndexCount;
    const leftDigitIndexCount = set.digits.leftIndexCount;
    const leftOverride = new THREE.Matrix4();
    let hasLeftOverride = false;
    let leftAttached = true;

    // The wrists' turn (ARM_RIG.wristTurn): the wheel's now, then each arm's as last solved.
    const turns = new Float64Array(3);
    const arms = [-1, 1].map((side, i) => {
        const name = side < 0 ? 'left' : 'right';
        const wrist = new THREE.Object3D();
        wrist.name = `driver-${name}-wrist`;
        wrist.position.set(side * GLOVE_POSE.wrist[0], GLOVE_POSE.wrist[1], GLOVE_POSE.wrist[2]);
        hands.add(wrist);
        const build = buildArm(side, lowPower, colors);
        const mesh = new THREE.Mesh(own(build.geometry), suit);
        mesh.name = `driver-${name}-forearm`;
        mesh.renderOrder = ARM_ORDER;
        mesh.frustumCulled = false;
        forearms.add(mesh);
        // A few hundred vertices re-sent whole when the pose moves: update
        // ranges would allocate a range array on every upload.
        build.geometry.attributes.position.setUsage(THREE.DynamicDrawUsage);
        build.geometry.attributes.normal.setUsage(THREE.DynamicDrawUsage);
        return {
            side,
            name,
            wrist,
            mesh,
            bind: build.bind,
            upperStart: build.upperStart,
            turnSlot: i + 1,
            // Frustum bound (measureBounds): the rings' (along, radius) pairs,
            // forearm first; refreshed with the arm lengths.
            rings: new Float64Array(0),
            foreRings: 0,
            reframed: true,
            // A solved pose not yet written to the vertices (the arm was off screen).
            stale: true,
            shoulder: new THREE.Vector3(),
            elbow: new THREE.Vector3(),
            wristFrame: new THREE.Vector3(),
            lastShoulder: new THREE.Vector3(NaN, NaN, NaN),
            lastWrist: new THREE.Vector3(NaN, NaN, NaN),
        };
    });

    // Scratch state: update() allocates nothing.
    const wheelMatrix = new THREE.Matrix4();
    const handsMatrix = new THREE.Matrix4();
    const turnMatrix = new THREE.Matrix4();
    const frameMatrix = new THREE.Matrix4();
    const frameInverse = new THREE.Matrix4();
    const basis = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const axis = new THREE.Vector3();
    const pole = new THREE.Vector3();
    const foreX = new THREE.Vector3();
    const foreY = new THREE.Vector3();
    const foreZ = new THREE.Vector3();
    const upperX = new THREE.Vector3();
    const upperY = new THREE.Vector3();
    const upperZ = new THREE.Vector3();
    const localX = new THREE.Vector3();
    const localY = new THREE.Vector3();
    const localZ = new THREE.Vector3();
    const point = new THREE.Vector3();
    const restShoulder = new THREE.Vector3();
    const sway = new THREE.Vector3();
    const ORIGIN = new THREE.Vector3();
    const UNIT = new THREE.Vector3(1, 1, 1);
    const Z_AXIS = new THREE.Vector3(0, 0, 1);
    // View frustum test of the arms (armInView): the planes in the arms frame,
    // refreshed per update.
    const frustum = new THREE.Frustum();
    const armsFromView = new THREE.Matrix4();
    const foreDirection = new THREE.Vector3();
    const upperDirection = new THREE.Vector3();
    // getAttachedMatrix(): its own scratch, as update() may run between calls.
    const attachedWheel = new THREE.Matrix4();
    const attachedHands = new THREE.Matrix4();
    const attachedFrame = new THREE.Matrix4();
    let cullArms = false;
    // Wheel position and scale, then the arms frame: any change re-sizes the arms.
    const framing = new Float64Array(22).fill(NaN);
    let upperLength = 0;
    let foreLength = 0;
    let radiusScale = 1;

    /**
     * Poses both arms for the current wheel transform. `angle` only turns the
     * wrists while the hands are detached from a wheel; attached, the wheel's
     * own rotation is used so the sleeve meets the drawn glove. Telemetry
     * gLong/gLat (m/s², already smoothed by the camera) sway the shoulders.
     *
     * With the view `camera` (the cockpit hangs from it) an arm wholly outside
     * its frustum is hidden and its vertices are left alone: at rest both
     * arms are below the frame, and re-sending them every frame the shoulders
     * sway would upload ~10 KB for nothing.
     *
     * `actions` moves the digits and thumbs (null: they rest); during an
     * active `gesture` the left ones rest.
     *
     * @param {number} [angle]
     * @param {{gLong?: number, gLat?: number}} [telemetry]
     * @param {number} [dt]
     * @param {THREE.Camera|null} [camera] The view camera; without it every arm draws
     * @param {import('./cockpitEvents.js').ActionOutputs|null} [actions]
     * @param {import('./visorTimeline.js').TearOffGesture|null} [gesture]
     */
    function update(angle = 0, telemetry = NO_TELEMETRY, dt = 0, camera = null, actions = null, gesture = null) {
        if (disposed) return;
        // Known: a left lean or pull still running when a gesture starts
        // snaps to rest here, and the free fist is the unleaned glove, so it
        // pops for a frame (rare; see cockpitTearOff.js).
        const leftResting = !leftAttached || gesture?.active === true;
        poseDigits(actions?.digits ?? null, leftResting);
        poseThumbs(actions ?? null, leftResting);
        const wheel = hands.parent;
        handsMatrix.compose(hands.position, hands.quaternion, hands.scale);
        if (wheel) {
            wheelMatrix.compose(wheel.position, wheel.quaternion, wheel.scale);
        } else {
            wheelMatrix.makeRotationZ(Number.isFinite(angle) ? angle : 0);
        }
        const steer = Math.atan2(wheelMatrix.elements[1], wheelMatrix.elements[0]);
        turns[0] = -steer * (ARM_RIG.wristTurn[0] + ARM_RIG.wristTurn[1] * steer * steer);
        wheelMatrix.multiply(handsMatrix);
        frameMatrix.compose(forearms.position, forearms.quaternion, forearms.scale);
        if (reframed(wheel)) resizeArms(wheel);

        const { gLong, gLat } = telemetry ?? NO_TELEMETRY;
        const step = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.25) : 0;
        const limit = ARM_RIG.swayLimit;
        // Braking throws the shoulders forward (-z); a left turn (+gLat) throws them right (+x).
        sway.x = THREE.MathUtils.damp(sway.x,
            THREE.MathUtils.clamp(finite(gLat) * ARM_RIG.swayLateral, -limit, limit), ARM_RIG.swayRate, step);
        sway.z = THREE.MathUtils.damp(sway.z,
            THREE.MathUtils.clamp(finite(gLong) * ARM_RIG.swayLongitudinal, -limit, limit), ARM_RIG.swayRate, step);
        cullArms = prepareCulling(camera);
        for (let i = 0; i < arms.length; i++) poseArm(arms[i]);
    }

    /**
     * The view frustum's planes in the arms frame. Only when the arms frame
     * hangs directly from that camera (as in Game): the local transforms are
     * fresh, while world matrices would be a frame old until the render.
     */
    function prepareCulling(camera) {
        const frame = forearms.parent;
        if (!camera?.isCamera || frame === null || frame.parent !== camera) return false;
        frustum.setFromProjectionMatrix(camera.projectionMatrix, camera.coordinateSystem, camera.reversedDepth);
        armsFromView.compose(frame.position, frame.quaternion, frame.scale).multiply(frameMatrix).invert();
        for (let i = 0; i < frustum.planes.length; i++) frustum.planes[i].applyMatrix4(armsFromView);
        return true;
    }

    /**
     * Conservative and tight: a vertex `along` a bone at `radius` from it is
     * at most elbow + s·along + √(1 − s²)·radius from a plane, s being the
     * cosine between the bone and the plane's normal. The arm is culled only
     * when one frustum plane has that bound below zero for every ring of both
     * bones, so every vertex, and every triangle, is out of view. At rest the
     * cuffs sit only ~2 cm below the frame: a capsule per bone would be too
     * fat to ever cull them.
     */
    function armInView(arm) {
        const { rings, foreRings } = arm;
        foreDirection.subVectors(arm.lastWrist, arm.elbow).normalize();
        upperDirection.subVectors(arm.elbow, arm.lastShoulder).normalize();
        for (let i = 0; i < frustum.planes.length; i++) {
            const plane = frustum.planes[i];
            const elbow = plane.distanceToPoint(arm.elbow);
            const fore = plane.normal.dot(foreDirection);
            const foreRadial = Math.sqrt(Math.max(0, 1 - fore * fore));
            const upper = plane.normal.dot(upperDirection);
            const upperRadial = Math.sqrt(Math.max(0, 1 - upper * upper));
            let outside = true;
            for (let k = 0; k < rings.length && outside; k += 2) {
                const reach = k < foreRings * 2
                    ? fore * rings[k] + foreRadial * rings[k + 1]
                    : upper * rings[k] + upperRadial * rings[k + 1];
                // 10 µm spare for the vertices' float32 rounding.
                outside = elbow + reach < -1e-5;
            }
            if (outside) return false;
        }
        return true;
    }

    /**
     * The (along, radius) pair of every ring for the current lengths, from
     * the bind data: the forearm runs +along from the elbow to the wrist, the
     * upper arm -along towards the shoulder (the meshes' own frames). Runs on
     * a re-frame only; the vertices of a plain ring share one pair, a fold's
     * have one each.
     */
    function measureBounds(arm) {
        const { bind, upperStart } = arm;
        const fore = new Map();
        const upper = new Map();
        for (let i = 0, b = 0; b < bind.length; i++, b += 7) {
            const upperBone = i >= upperStart;
            const along = upperBone
                ? (bind[b] - 1) * upperLength + bind[b + 1] * radiusScale
                : bind[b] * foreLength + bind[b + 1] * radiusScale;
            const radius = Math.hypot(bind[b + 2], bind[b + 3]) * radiusScale;
            const rings = upperBone ? upper : fore;
            // Keyed a little coarser than float noise around a ring; the largest radius wins.
            const key = `${bind[b]}:${bind[b + 1]}:${Math.round(radius * 1e5)}`;
            const ring = rings.get(key);
            if (ring === undefined || ring[1] < radius) rings.set(key, [along, radius]);
        }
        arm.rings = Float64Array.from([...fore.values(), ...upper.values()].flat());
        arm.foreRings = fore.size;
    }

    /** True when the wheel's position/scale or the arms frame changed. */
    function reframed(wheel) {
        const position = wheel ? wheel.position : ORIGIN;
        const scale = wheel ? wheel.scale : UNIT;
        let changed = remember(0, position.x);
        changed = remember(1, position.y) || changed;
        changed = remember(2, position.z) || changed;
        changed = remember(3, scale.x) || changed;
        changed = remember(4, scale.y) || changed;
        changed = remember(5, scale.z) || changed;
        for (let i = 0; i < 16; i++) changed = remember(6 + i, frameMatrix.elements[i]) || changed;
        return changed;
    }

    function remember(index, value) {
        if (Math.abs(framing[index] - value) < 1e-9) return false;
        framing[index] = value;
        return true;
    }

    /**
     * Arm lengths follow the wheel framing: 1.06 x the longest reach from the
     * resting shoulder over the whole lock, and never less than that reach
     * plus the largest sway, so the wrist never leaves the grip. Measured
     * without the current sway, so a re-frame under load gives the same
     * lengths as one at rest.
     */
    function resizeArms(wheel) {
        frameInverse.copy(frameMatrix).invert();
        const frameScale = Math.cbrt(Math.abs(frameMatrix.determinant())) || 1;
        const wheelScale = wheel ? Math.cbrt(Math.abs(wheel.scale.x * wheel.scale.y * wheel.scale.z)) : 1;
        // Sleeves keep the gloves' proportions whatever scale the arms frame has.
        radiusScale = wheelScale / frameScale;
        let reach = 0;
        for (let a = 0; a < arms.length; a++) {
            const arm = arms[a];
            shoulderInFrame(arm.side, restShoulder, false);
            for (let i = 0; i <= 24; i++) {
                turn.setFromAxisAngle(Z_AXIS, ARM_RIG.lock * (i / 12 - 1));
                turnMatrix.compose(wheel ? wheel.position : ORIGIN, turn, wheel ? wheel.scale : UNIT)
                    .multiply(handsMatrix);
                point.copy(arm.wrist.position).applyMatrix4(turnMatrix).applyMatrix4(frameInverse);
                reach = Math.max(reach, point.distanceTo(restShoulder));
            }
        }
        // Sway moves the shoulder by at most swayLimit on x and on z (group
        // metres); the 6% margin covers that at the shipped framings, and the
        // max() keeps the guarantee if either number is retuned.
        const total = Math.max(reach * ARM_RIG.reachMargin, reach + ARM_RIG.swayLimit * Math.SQRT2 / frameScale);
        upperLength = total * ARM_RIG.upperShare;
        foreLength = total - upperLength;
        for (let a = 0; a < arms.length; a++) {
            arms[a].reframed = true;
            measureBounds(arms[a]);
        }
    }

    /** Shoulder joint in the arms frame, with the current sway unless `swayed` is false. */
    function shoulderInFrame(side, target, swayed = true) {
        const joint = ARM_RIG.shoulder;
        const dx = swayed ? sway.x : 0;
        const dz = swayed ? sway.z : 0;
        return target.set(side * joint[0] + dx, joint[1], joint[2] + dz).applyMatrix4(frameInverse);
    }

    function poseArm(arm) {
        const { side, mesh } = arm;
        let wrist;
        if (side < 0 && hasLeftOverride) {
            // The tear-off holds the left hand: its matrix maps the glove
            // straight into the arms frame.
            wrist = arm.wristFrame.copy(arm.wrist.position).applyMatrix4(leftOverride);
        } else {
            wrist = arm.wristFrame.copy(arm.wrist.position).applyMatrix4(wheelMatrix).applyMatrix4(frameInverse);
        }
        shoulderInFrame(side, arm.shoulder);
        // A still pose re-solves nothing; the frustum test runs regardless,
        // as the head moves inside the chassis-locked cockpit.
        const moved = arm.reframed || wrist.distanceToSquared(arm.lastWrist) >= 1e-14
            || arm.shoulder.distanceToSquared(arm.lastShoulder) >= 1e-14;
        if (moved) {
            arm.reframed = false;
            arm.lastWrist.copy(wrist);
            arm.lastShoulder.copy(arm.shoulder);
            solveArm(arm);
            arm.stale = true;
        }
        const visible = !cullArms || armInView(arm);
        mesh.visible = visible;
        if (visible && arm.stale) {
            // A pose solved while off screen: its bases are gone from the scratch.
            if (!moved) armBases(arm);
            writeArm(arm);
            arm.stale = false;
        }
    }

    /** Places the forearm mesh for the pose in lastWrist/lastShoulder; leaves the bases in the scratch. */
    function solveArm(arm) {
        const { side, mesh } = arm;
        const wrist = arm.lastWrist;
        turns[arm.turnSlot] = turns[0];
        // Two-bone solve anchored at the wrist: out of reach, the upper arm
        // falls short of the shoulder (off screen), never the sleeve of the glove.
        axis.subVectors(wrist, arm.lastShoulder);
        const distance = axis.length();
        if (distance > 1e-9) axis.divideScalar(distance);
        else axis.set(0, 0, -1);
        const reachable = THREE.MathUtils.clamp(distance,
            Math.abs(upperLength - foreLength) + 1e-6, upperLength + foreLength - 1e-6);
        const along = (upperLength * upperLength - foreLength * foreLength + reachable * reachable) / (2 * reachable);
        const height = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
        const bend = ARM_RIG.pole;
        pole.set(side * bend[0], bend[1], bend[2]);
        pole.addScaledVector(axis, -pole.dot(axis));
        if (pole.lengthSq() < 1e-12) pole.crossVectors(axis, Z_AXIS);
        pole.normalize();
        arm.elbow.copy(wrist).addScaledVector(axis, along - reachable).addScaledVector(pole, height);

        armBases(arm);
        mesh.position.copy(arm.elbow);
        mesh.quaternion.setFromRotationMatrix(basis.makeBasis(foreX, foreY, foreZ));
    }

    /**
     * Bone bases of the solved pose into the scratch vectors. Forearm: +Y from
     * the elbow to the wrist, +X the world +x made orthogonal to it; the
     * upper arm likewise.
     */
    function armBases(arm) {
        foreY.subVectors(arm.lastWrist, arm.elbow).normalize();
        orthogonalX(foreY, foreX);
        foreZ.crossVectors(foreX, foreY);
        upperY.subVectors(arm.elbow, arm.lastShoulder).normalize();
        orthogonalX(upperY, upperX);
        upperZ.crossVectors(upperX, upperY);
    }

    /**
     * The arm in the forearm's frame (elbow at the origin): the forearm's
     * rings turned with the wrist, from nothing at the elbow; the upper arm
     * through its bones' bases.
     */
    function writeArm(arm) {
        const { bind, mesh, upperStart } = arm;
        const position = mesh.geometry.attributes.position;
        const normal = mesh.geometry.attributes.normal;
        const positions = position.array;
        const normals = normal.array;
        const turn = turns[arm.turnSlot];
        for (let i = 0; i < upperStart; i++) {
            const b = i * 7;
            const cos = Math.cos(turn * bind[b]);
            const sin = Math.sin(turn * bind[b]);
            const x = bind[b + 2] * radiusScale;
            const z = bind[b + 3] * radiusScale;
            positions[i * 3] = x * cos + z * sin;
            positions[i * 3 + 1] = bind[b] * foreLength + bind[b + 1] * radiusScale;
            positions[i * 3 + 2] = z * cos - x * sin;
            const nx = bind[b + 4];
            const nz = bind[b + 6];
            normals[i * 3] = nx * cos + nz * sin;
            normals[i * 3 + 1] = bind[b + 5];
            normals[i * 3 + 2] = nz * cos - nx * sin;
        }
        // Upper-arm axes in forearm coordinates: transpose(forearm basis) · axis.
        localX.set(upperX.dot(foreX), upperX.dot(foreY), upperX.dot(foreZ));
        localY.set(upperY.dot(foreX), upperY.dot(foreY), upperY.dot(foreZ));
        localZ.set(upperZ.dot(foreX), upperZ.dot(foreY), upperZ.dot(foreZ));
        for (let i = upperStart; i < position.count; i++) {
            const b = i * 7;
            const x = bind[b + 2] * radiusScale;
            // t = 1 is the elbow, the origin of this frame.
            const y = (bind[b] - 1) * upperLength + bind[b + 1] * radiusScale;
            const z = bind[b + 3] * radiusScale;
            positions[i * 3] = localX.x * x + localY.x * y + localZ.x * z;
            positions[i * 3 + 1] = localX.y * x + localY.y * y + localZ.y * z;
            positions[i * 3 + 2] = localX.z * x + localY.z * y + localZ.z * z;
            const nx = bind[b + 4];
            const ny = bind[b + 5];
            const nz = bind[b + 6];
            normals[i * 3] = localX.x * nx + localY.x * ny + localZ.x * nz;
            normals[i * 3 + 1] = localX.y * nx + localY.y * ny + localZ.y * nz;
            normals[i * 3 + 2] = localX.z * nx + localY.z * ny + localZ.z * nz;
        }
        position.needsUpdate = true;
        normal.needsUpdate = true;
    }

    /** Copies one arm's current joints into `target` (tests, debug overlays). */
    function getArmPose(side, target) {
        const arm = arms[side === 'left' ? 0 : 1];
        target.shoulder.copy(arm.shoulder);
        target.elbow.copy(arm.elbow);
        target.wrist.copy(arm.wristFrame);
        target.upperLength = upperLength;
        target.foreLength = foreLength;
        return target;
    }

    /**
     * Flexes each digit slice to its `actions.digits` entry (DIGIT order).
     * A slice is rewritten only when its flex moves by more than
     * DIGIT_RIG.epsilon (exactly the authored pose at 0); any rewrite sends
     * the whole attribute.
     */
    function poseDigits(input, leftResting) {
        let changed = false;
        for (let k = 0; k < digitSlices.length; k++) {
            const slice = digitSlices[k];
            let flex = slice.side < 0 && leftResting || input === null ? 0 : input[slice.action];
            flex = flex > 0 ? (flex < 1 ? flex : 1) : 0;
            const last = digitState[k];
            if (flex === 0 ? last === 0 : Math.abs(flex - last) <= DIGIT_RIG.epsilon) continue;
            // Stored, then read back by index: a double passed to a call is boxed.
            digitState[k] = flex;
            writeDigit(k);
            changed = true;
        }
        if (changed) {
            digitPosition.needsUpdate = true;
            digitNormal.needsUpdate = true;
        }
    }

    /**
     * Two bones about +y: the whole digit about its base (1 - tipShare of
     * the flex), the part past the knuckle a further tipShare about it,
     * blended by the per-vertex weight. Mirrored hands turn the other way,
     * so both curl round their grip.
     */
    function writeDigit(k) {
        const slice = digitSlices[k];
        const flex = digitState[k];
        const positions = digitPosition.array;
        const normals = digitNormal.array;
        const bindPositions = digitBind.position;
        const bindNormals = digitBind.normal;
        const end = slice.start + slice.count;
        if (flex === 0) {
            for (let i = slice.start * 3; i < end * 3; i++) {
                positions[i] = bindPositions[i];
                normals[i] = bindNormals[i];
            }
            return;
        }
        const angle = flex * slice.maxAngle;
        const tip = angle * DIGIT_RIG.tipShare;
        const base = angle - tip;
        const cosBase = Math.cos(base);
        const sinBase = Math.sin(base);
        const cosTip = Math.cos(tip);
        const sinTip = Math.sin(tip);
        const weights = set.digits.weights;
        const { baseX, baseZ, jointX, jointZ } = slice;
        for (let i = slice.start; i < end; i++) {
            const k = i * 3;
            const wBase = weights[i * 2];
            const wTip = weights[i * 2 + 1];
            // The tip bone about the knuckle, then the base bone about the
            // root's end, each blended in by its weight (the tip's never
            // exceeds the base's: a chain).
            let x = bindPositions[k];
            let z = bindPositions[k + 2];
            const jx = x - jointX;
            const jz = z - jointZ;
            x += wTip * (jointX + jx * cosTip + jz * sinTip - x);
            z += wTip * (jointZ - jx * sinTip + jz * cosTip - z);
            const bx = x - baseX;
            const bz = z - baseZ;
            x += wBase * (baseX + bx * cosBase + bz * sinBase - x);
            z += wBase * (baseZ - bx * sinBase + bz * cosBase - z);
            let y = bindPositions[k + 1];
            // Contact: a digit curls round its grip but never sinks into it
            // deeper than it rests (the fabric gives, the grip does not).
            // Pushed out through the nearest face of GRIP_CONTACT; hidden
            // under the grip, so only its outline shows the squeeze.
            const ax = slice.side * x;
            const inX = ax - GRIP_CONTACT.innerX;
            const outX = GRIP_CONTACT.outerX - ax;
            const inY = y - GRIP_CONTACT.bottomY;
            const outY = GRIP_CONTACT.topY - y;
            const inZ = z - GRIP_CONTACT.backZ;
            const outZ = GRIP_CONTACT.frontZ - z;
            const depth = Math.min(inX, outX, inY, outY, inZ, outZ);
            const excess = depth - digitRestDepth[i];
            if (depth > 0 && excess > 0) {
                const push = excess + 1e-5;
                if (depth === outX) x += slice.side * push;
                else if (depth === inX) x -= slice.side * push;
                else if (depth === outZ) z += push;
                else if (depth === inZ) z -= push;
                else if (depth === outY) y += push;
                else y -= push;
            }
            positions[k] = x;
            positions[k + 1] = y;
            positions[k + 2] = z;
            let nx = bindNormals[k];
            const ny = bindNormals[k + 1];
            let nz = bindNormals[k + 2];
            const tx = nx * cosTip + nz * sinTip;
            const tz = -nx * sinTip + nz * cosTip;
            nx += wTip * (tx - nx);
            nz += wTip * (tz - nz);
            const rx = nx * cosBase + nz * sinBase;
            const rz = -nx * sinBase + nz * cosBase;
            nx += wBase * (rx - nx);
            nz += wBase * (rz - nz);
            const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            normals[k] = nx / length;
            normals[k + 1] = ny / length;
            normals[k + 2] = nz / length;
        }
    }

    /**
     * Leans each thumb towards its `actions.thumbTarget` cap (plan X23):
     * `thumb` holds [right lean, right lift, left lean, left lift]. Rewrites
     * the thumb and thenar slice only when a value moves, then sends the
     * glove's whole attribute (a lean is a few frames per deployment).
     */
    function poseThumbs(actions, leftResting) {
        let changed = false;
        for (let h = 0; h < thumbSlices.length; h++) {
            const slice = thumbSlices[h];
            let lean = 0;
            let lift = 0;
            let target = -1;
            if (actions !== null && !(slice.side < 0 && leftResting)) {
                const hand = slice.side > 0 ? 0 : 1;
                lean = actions.thumb[hand * 2];
                lean = lean > 0 ? (lean < 1 ? lean : 1) : 0;
                lift = actions.thumb[hand * 2 + 1];
                lift = lift > 0 ? (lift < 1 ? lift : 1) : 0;
                target = actions.thumbTarget[hand];
            }
            const s = h * 3;
            if (lean === 0 && lift === 0) {
                if (thumbState[s] === 0 && thumbState[s + 1] === 0) continue;
            } else if (Math.abs(lean - thumbState[s]) <= DIGIT_RIG.epsilon
                && Math.abs(lift - thumbState[s + 1]) <= DIGIT_RIG.epsilon && target === thumbState[s + 2]) {
                continue;
            }
            thumbState[s] = lean;
            thumbState[s + 1] = lift;
            thumbState[s + 2] = target;
            writeThumb(h);
            changed = true;
        }
        if (changed) {
            glovePosition.needsUpdate = true;
            gloveNormal.needsUpdate = true;
        }
    }

    function writeThumb(h) {
        const slice = thumbSlices[h];
        const lean = thumbState[h * 3];
        const lift = thumbState[h * 3 + 1];
        const target = thumbState[h * 3 + 2];
        const positions = glovePosition.array;
        const normals = gloveNormal.array;
        const bindPositions = gloveBind.position;
        const bindNormals = gloveBind.normal;
        const end = slice.start + slice.count;
        if (lean === 0 && lift === 0) {
            for (let i = slice.start * 3; i < end * 3; i++) {
                positions[i] = bindPositions[i];
                normals[i] = bindNormals[i];
            }
            return;
        }
        // The signed full lean (rad, about +z): from the thumb's rest direction
        // towards COCKPIT_LAYOUT.buttons[target] (the hand's own lean cap when
        // none is named), at most THUMB_REACH leanMaxDeg.
        const buttons = COCKPIT_LAYOUT.buttons;
        const button = target >= 0 && target < buttons.length ? buttons[target] : slice.defaultTarget;
        let full = 0;
        if (button) {
            full = Math.atan2(button.y - slice.pivotY, button.x - slice.pivotX) - slice.restAngle;
            full -= Math.PI * 2 * Math.round(full / (Math.PI * 2));
            full = full > LEAN_LIMIT ? LEAN_LIMIT : (full < -LEAN_LIMIT ? -LEAN_LIMIT : full);
        }
        const angle = lean * full;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rise = lift * THUMB_REACH.right.liftZ;
        const weights = set.gloves.weights;
        const { pivotX, pivotY } = slice;
        for (let i = slice.start; i < end; i++) {
            const k = i * 3;
            const w = weights[i];
            const x = bindPositions[k] - pivotX;
            const y = bindPositions[k + 1] - pivotY;
            positions[k] = bindPositions[k] + w * (x * cos - y * sin - x);
            positions[k + 1] = bindPositions[k + 1] + w * (x * sin + y * cos - y);
            positions[k + 2] = bindPositions[k + 2] + w * rise;
            let nx = bindNormals[k];
            let ny = bindNormals[k + 1];
            const nz = bindNormals[k + 2];
            const rx = nx * cos - ny * sin;
            const ry = nx * sin + ny * cos;
            nx += w * (rx - nx);
            ny += w * (ry - ny);
            const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            normals[k] = nx / length;
            normals[k + 1] = ny / length;
            normals[k + 2] = nz / length;
        }
    }

    /**
     * Where the wheel holds the gloves: hands-local metres to the `forearms`
     * frame (frameInverse x wheel x hands, as the arms compute it), fresh
     * from the live transforms. Both gloves share it; `side` names the hand.
     *
     * @param {'left'|'right'} side
     * @param {THREE.Matrix4} target
     * @returns {THREE.Matrix4}
     */
    function getAttachedMatrix(side, target) {
        if (side !== 'left' && side !== 'right') throw new Error(`Unknown hand: ${side}`);
        const wheel = hands.parent;
        attachedHands.compose(hands.position, hands.quaternion, hands.scale);
        if (wheel) {
            attachedWheel.compose(wheel.position, wheel.quaternion, wheel.scale).multiply(attachedHands);
        } else {
            attachedWheel.copy(attachedHands);
        }
        attachedFrame.compose(forearms.position, forearms.quaternion, forearms.scale).invert();
        return target.multiplyMatrices(attachedFrame, attachedWheel);
    }

    /**
     * Places the free fist and the left arm's wrist with `matrix` (hands-local
     * to the `forearms` frame) instead of the wheel; null gives them back.
     *
     * @param {THREE.Matrix4|null} matrix
     */
    function setLeftOverride(matrix) {
        if (disposed) return;
        hasLeftOverride = Boolean(matrix?.isMatrix4);
        if (!hasLeftOverride) return;
        leftOverride.copy(matrix);
        freeFist.matrix.copy(matrix);
        freeFist.matrixWorldNeedsUpdate = true;
    }

    /**
     * false: the wheel's glove and digits draw the right hand only and the
     * free fist stands in for the left; true (at rest): back on the wheel.
     *
     * @param {boolean} attached
     */
    function setLeftAttached(attached) {
        if (disposed) return;
        leftAttached = attached !== false;
        const gloveIndices = gloves.geometry.index.count;
        const digitIndices = digits.geometry.index.count;
        if (leftAttached) {
            gloves.geometry.setDrawRange(0, Infinity);
            digits.geometry.setDrawRange(0, Infinity);
        } else {
            gloves.geometry.setDrawRange(leftIndexCount, gloveIndices - leftIndexCount);
            digits.geometry.setDrawRange(leftDigitIndexCount, digitIndices - leftDigitIndexCount);
        }
        freeFist.visible = !leftAttached;
    }

    function own(geometry) {
        geometries.add(geometry);
        return geometry;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        hands.removeFromParent();
        forearms.removeFromParent();
        for (const geometry of geometries) geometry.dispose();
        geometries.clear();
        materials?.setHandShadowProxy?.(null);
        privateMaterials?.dispose();
        hands.clear();
        forearms.clear();
    }

    update(0);
    return {
        hands,
        forearms,
        freeFist,
        leftIndexCount,
        leftDigitIndexCount,
        update,
        getArmPose,
        getAttachedMatrix,
        setLeftOverride,
        setLeftAttached,
        dispose,
    };
}

/** The thumb's largest lean (rad). */
const LEAN_LIMIT = THREE.MathUtils.degToRad(THUMB_REACH.right.leanMaxDeg);

/** Gram-Schmidt of world +x against `axis`; world +z if they are parallel. */
function orthogonalX(axis, target) {
    target.set(1, 0, 0).addScaledVector(axis, -axis.x);
    if (target.lengthSq() < 1e-8) target.set(0, 0, 1).addScaledVector(axis, -axis.z);
    return target.normalize();
}

function finite(value) {
    return Number.isFinite(value) ? value : 0;
}

// ─── Gloves ─────────────────────────────────────────────────────────────────

/**
 * Segment counts per build. `high` and `low` are the wheel's gloves on
 * desktop and low power; `fist` is the tear-off's free fist on desktop,
 * which passes 0.2-0.3 m from the lens at ~400 px: at 16 sides a finger's
 * silhouette strays under a pixel from the true circle (low power's free
 * fist is `high`). body: [columns over the back, cuts of each row stretch]
 * (bodyGeometry); finger, thumb: [around, body rings, cap rings]; seam, fold:
 * the lengths a strip is made of, along the hand and across a finger.
 */
const GLOVE_DETAIL = Object.freeze({
    high: Object.freeze({ body: [15, 2], finger: [12, 5, 2], thumb: [12, 8, 3], seam: 7, fold: 4 }),
    low: Object.freeze({ body: [9, 1], finger: [8, 3, 2], thumb: [9, 5, 2], seam: 4, fold: 3 }),
    fist: Object.freeze({ body: [19, 3], finger: [16, 6, 3], thumb: [16, 10, 4], seam: 8, fold: 6 }),
});
/** The dark gusset down a finger's sides: its tone of the knit, and what is left of that deep between two fingers. */
const GUSSET = Object.freeze({ tone: 0.45, deep: 0.4 });

/**
 * Every glove geometry the driver draws:
 *   - `gloves` (106): fingers (the little whole, the digits' roots), thumb
 *     and body of both hands, left first. `thumbs` holds
 *     each hand's thumb slice for the lean, `weights` its per-vertex weight
 *     (THUMB_RIG), `leftIndexCount` the left hand's share of the index.
 *   - `digits` (DIGIT_ORDER): ring, middle and index of both hands, left
 *     first, each run on GLOVE_POSE.digitReach behind the grip. `slices`
 *     holds each digit's vertex range, its action entry and its joints,
 *     `weights` the base and tip bones' per-vertex weights (DIGIT_RIG).
 *   - `fist`: the whole left glove as authored, at the free fist's detail
 *     and with the digits' run-on (buildLegacyGlove `fist`): the tear-off's
 *     free fist.
 *
 * @param {boolean} lowPower
 * @param {typeof GLOVE_COLOURWAYS.graphite} colors
 */
function buildGloveSet(lowPower, colors) {
    const glove = { parts: [], names: [], sides: [], leftIndexCount: 0 };
    const digit = { parts: [], names: [], sides: [], leftIndexCount: 0 };
    for (const side of [-1, 1]) {
        for (const part of gloveParts(side, lowPower ? 'low' : 'high', colors, false)) {
            const target = part.digit ? digit : glove;
            target.parts.push(part.geometry);
            target.names.push(part.name);
            target.sides.push(side);
            // Counted as the parts are made (the left hand is built first):
            // each non-indexed vertex becomes one index of the merged draw.
            if (side < 0) target.leftIndexCount += part.geometry.attributes.position.count;
        }
    }
    const gloves = mergeTagged(glove);
    const digits = mergeTagged(digit);
    // The left hand's indices come first and reference only its vertices
    // (mergeTagged keeps every part contiguous and in order; the hands
    // selftest checks each index's hand), so drawRange(leftIndexCount, …)
    // draws the right hand alone.
    gloves.leftIndexCount = glove.leftIndexCount;
    digits.leftIndexCount = digit.leftIndexCount;

    // The thumb lean: one slice per hand, the thumb part (the thenar pad is
    // its root).
    const pose = GLOVE_POSE;
    const reach = THUMB_REACH.right;
    gloves.weights = new Float32Array(gloves.geometry.attributes.position.count);
    gloves.thumbs = [-1, 1].map(side => {
        const { start, count } = gloves.ranges.find((range, i) => glove.sides[i] === side && glove.names[i] === 'thumb');
        const end = start + count;
        const samples = mirroredCurve(side, pose.thumb.points).getSpacedPoints(64);
        const position = gloves.geometry.attributes.position;
        const vertex = new THREE.Vector3();
        for (let i = start; i < end; i++) {
            vertex.fromBufferAttribute(position, i);
            let nearest = 0;
            for (let k = 1; k < samples.length; k++) {
                if (vertex.distanceToSquared(samples[k]) < vertex.distanceToSquared(samples[nearest])) nearest = k;
            }
            // The root (the thenar pad) follows at thenarWeight, the rest of
            // the thumb rises to 1 by rootSpan along it.
            gloves.weights[i] = THUMB_RIG.thenarWeight
                + (1 - THUMB_RIG.thenarWeight) * THREE.MathUtils.smoothstep(nearest / (samples.length - 1), 0, THUMB_RIG.rootSpan);
        }
        const restDeg = side > 0 ? reach.restDeg : 180 - reach.restDeg;
        return Object.freeze({
            side,
            start,
            count: end - start,
            pivotX: side * reach.pivot[0],
            pivotY: reach.pivot[1],
            restAngle: THREE.MathUtils.degToRad(restDeg),
            // The cap this hand leans to when the actions name none.
            defaultTarget: COCKPIT_LAYOUT.buttons.find(button => button.lean === (side > 0 ? 'right' : 'left')) ?? null,
        });
    });

    // The digits' rig: the tip bone's weight from the arc position the sweep
    // recorded, and each digit's joints on its authored curve.
    const bind = digits.geometry.attributes.bind;
    digits.weights = new Float32Array(bind.count * 2);
    for (let i = 0; i < bind.count; i++) {
        const along = bind.getX(i);
        digits.weights[i * 2] = THREE.MathUtils.smoothstep(along, pose.digitRoot, pose.digitRoot + DIGIT_RIG.blend);
        digits.weights[i * 2 + 1] = THREE.MathUtils.smoothstep(along, DIGIT_RIG.knuckle, DIGIT_RIG.knuckle + DIGIT_RIG.blend);
    }
    digits.geometry.deleteAttribute('bind');
    // How deep each digit vertex already rests inside GRIP_CONTACT (0 outside):
    // a flex may press no deeper.
    const digitPositions = digits.geometry.attributes.position;
    digits.restDepth = new Float32Array(digitPositions.count);
    for (let i = 0; i < digitPositions.count; i++) {
        const ax = Math.abs(digitPositions.getX(i));
        const y = digitPositions.getY(i);
        const z = digitPositions.getZ(i);
        digits.restDepth[i] = Math.max(0, Math.min(ax - GRIP_CONTACT.innerX, GRIP_CONTACT.outerX - ax,
            y - GRIP_CONTACT.bottomY, GRIP_CONTACT.topY - y, z - GRIP_CONTACT.backZ, GRIP_CONTACT.frontZ - z));
    }
    digits.slices = digits.ranges.map((range, i) => {
        const side = digit.sides[i];
        const finger = digit.names[i].finger;
        const curve = mirroredCurve(side, pose.fingers[finger].points);
        const root = curve.getPointAt(pose.digitRoot);
        const joint = curve.getPointAt(DIGIT_RIG.knuckle);
        // Ring 1, middle 2, index 3 → the DIGIT entries of that hand.
        const name = ['RING', 'MIDDLE', 'INDEX'][finger - 1];
        const action = DIGIT[`${side > 0 ? 'R' : 'L'}_${name}`];
        return Object.freeze({
            side,
            finger,
            action,
            start: range.start,
            count: range.count,
            baseX: root.x,
            baseZ: root.z,
            jointX: joint.x,
            jointZ: joint.z,
            // Positive about +y curls the right hand round its grip; the left mirrors.
            maxAngle: side * THREE.MathUtils.degToRad(DIGIT_FLEX_DEG[action]),
        });
    });

    return { gloves, digits, fist: legacyGlove(-1, lowPower ? 'high' : 'fist', colors, true) };
}

/**
 * One hand's glove exactly as the wheel draws it before the digits are split
 * off (every finger as authored, in the glove's paint order, one indexed
 * draw); the hands selftest compares the digits against it. With `fist` it
 * is the tear-off's free fist (the left one): at the fist's detail, and the
 * digits keep their run-on, so the fingers close into the palm instead of
 * ending where the grip used to hide them. The caller owns the geometry.
 *
 * @param {-1|1} side -1 left, 1 right
 * @param {{lowPower?: boolean, colourway?: keyof typeof GLOVE_COLOURWAYS, fist?: boolean}} [options]
 * @returns {THREE.BufferGeometry}
 */
export function buildLegacyGlove(side, { lowPower = false, colourway = GLOVE_COLOURWAY, fist = false } = {}) {
    const colors = GLOVE_COLOURWAYS[colourway];
    if (!colors) throw new Error(`Unknown glove colourway: ${colourway}`);
    return legacyGlove(side < 0 ? -1 : 1, fist ? (lowPower ? 'high' : 'fist') : (lowPower ? 'low' : 'high'), colors, fist);
}

function legacyGlove(side, detail, colors, fist = false) {
    const parts = gloveParts(side, detail, colors, fist ? 'fist' : true).map(part => part.geometry);
    return mergeTagged({ parts, names: parts.map(() => 'glove') }).geometry;
}

/**
 * One hand's glove parts in paint order (the cockpit draws without depth, so
 * a later part covers an earlier one): fingers little to index, the thumb and
 * the body, each with the strips sewn on it; the gauntlet is the arm's
 * (buildArm). With `legacy` every finger is authored and stays with the glove
 * ('fist': the digits keep their run-on); otherwise GLOVE_POSE.digits are run
 * on and marked `digit` (their own draw), and their roots stay with the glove.
 * Names: part names, and `{finger}` objects for digits.
 *
 * Colours are albedo x baked occlusion per vertex; each face takes one
 * albedo (knit back, suede palm and thumb pad), so panel edges stay crisp
 * while the normals stay shared across them.
 */
function gloveParts(side, detail, colors, legacy) {
    const pose = GLOVE_POSE;
    const counts = GLOVE_DETAIL[detail];
    const occluders = gloveOccluders(side);
    const parts = [];
    /** One part from [geometry, albedo] pieces, painted in that order. */
    const add = (pieces, self, name = self, digit = false) => {
        const shaded = pieces.map(([geometry, albedo]) => {
            const index = geometry.index.array;
            const extraShade = geometry.userData.shade;
            return shade(geometry, albedo, {
                profile: 'glove',
                occlusion: (i, position, normal) => occlusionAt(occluders, self, position, normal)
                    * (extraShade ? extraShade[index[i]] : 1),
            });
        });
        parts.push({ name, digit, geometry: mergeGeometries(shaded, false) });
        for (const piece of shaded) piece.dispose();
    };
    /** GLOVE_POSE.seams of `host` as pieces on its `surface`; `from`..`to` picks the folds on a stretch of a finger. */
    const seamsOn = (host, surface, from = 0, to = 1, bind = false) => pose.seams
        .filter(({ on, at = 0, lowPower }) => on === host && at >= from && at < to && (lowPower || detail !== 'low'))
        .map(({ path, at, reach, turn = 0, half, tone, groove = 0 }) => {
            const line = path
                ? new THREE.CatmullRomCurve3(path.map(([y, a]) => new THREE.Vector3(y * 20, a, 0)))
                    .getSpacedPoints(counts.seam).map(point => [point.x / 20, point.y])
                : Array.from({ length: counts.fold + 1 }, (_, i) => [at, side * turn + reach * (2 * i / counts.fold - 1)]);
            return [strip(surface, line, half, groove, bind), tone ? toneOf(colors.fabric, tone) : colors.chevron];
        });

    // Fingers first: the body paints its knuckle edge over their roots.
    const [fingerAround, fingerRings, fingerCap] = counts.finger;
    const gusset = toneOf(colors.fabric, GUSSET.tone);
    pose.fingers.forEach((finger, index) => {
        // Every build of a finger has a ring where a digit's root ends.
        const root = pose.digitRoot;
        // The frame's angle 0 is the finger's back, away from the grip's axis
        // (x 0.214, z 0.016 in plan).
        const up = [side * (finger.points[0][0] - 0.214), 0, finger.points[0][2] - 0.016];
        // Nothing lies over the index or under the little finger: that side stays knit further round, and light.
        const open = angle => {
            const rise = side * Math.sin(angle);
            return index === 0 ? rise < -1e-9 : index === pose.fingers.length - 1 && rise > 1e-9;
        };
        /** A stretch of the finger, knit on its back between two gussets, with its folds. */
        const pieces = (options, from, to, bind) => {
            const tube = sweep(side, finger.points, finger.radius, fingerAround, fingerRings, options.cap ?? fingerCap,
                { stops: [root], endDepth: 0.5, up, bind, ...options });
            const depths = columnAngles(fingerAround).map(angle => (open(angle) ? 1
                : THREE.MathUtils.lerp(GUSSET.deep, 1, THREE.MathUtils.smoothstep(Math.cos(angle), -0.5, 0.5))));
            tube.userData.shade = Array.from({ length: tube.attributes.position.count }, (_, i) => depths[i % depths.length]);
            return [[tube, gridPaint(tube, (ring, angle) => (Math.cos(angle) > (open(angle) ? 0 : 0.5) ? colors.fabric : gusset))],
                ...seamsOn('finger', tube.userData.surface, from, to, bind)];
        };
        const digit = pose.digits.includes(index);
        const runOn = { extend: pose.digitReach, taper: pose.digitTaper, curl: pose.digitCurl };
        if (legacy || !digit) {
            // The free fist's digits keep their run-on (closed round nothing).
            add(pieces(legacy === 'fist' && digit ? runOn : {}), `finger${index}`);
            return;
        }
        // The digit's root stays with the glove, open at its far end.
        add(pieces({ until: root, endCap: false }, 0, root), `finger${index}`);
        // The digit starts one ring back under that root and ends bluntly
        // behind the grip, so its whole-attribute uploads stay small.
        add(pieces({ ...runOn, from: root, startCap: false, cap: 1 }, root, 1, true), `finger${index}`, { finger: index }, true);
    });

    // The thumb before the body: the body's web end paints the thenar over
    // its root, and it comes out from under the web below its knuckle.
    const [thumbAround, thumbRings, thumbCap] = counts.thumb;
    // Angle 0 is the thumb's back (its nail side, out and towards the eye):
    // knit there and over its outer side, suede on the pad and the inner
    // side (the side the eye sees, towards the wheel's centre).
    // The crisp knit/suede line along each side is its external seam. No
    // cap at its root: it ends inside the gauntlet.
    const thumb = sweep(side, pose.thumb.points, pose.thumb.radius, thumbAround, thumbRings, thumbCap,
        { startCap: false, up: [side * 0.62, 0, 0.78] });
    add([[thumb, gridPaint(thumb, (ring, angle) => (Math.cos(angle) > -0.1 ? colors.fabric : colors.palm))],
        ...seamsOn('thumb', thumb.userData.surface)], 'thumb');

    const [guard, web] = [bodyAngle(pose.knit.guard), bodyAngle(pose.knit.web)];
    const body = bodyGeometry(side, ...counts.body);
    add([[body, gridPaint(body, (ring, angle) => (angle > guard && angle < web ? colors.fabric : colors.palm))],
        ...seamsOn('body', bodySurface(side))], 'body');
    return parts;
}

/** An sRGB albedo at `share` of its light. */
function toneOf(hex, share) {
    return new THREE.Color(hex).multiplyScalar(share).getHex();
}

/**
 * A flat strip `half` metres to either side of a line on a surface: a seam or
 * a fold. `surface(a, b, point, normal)` places the line's [a, b] stations.
 * `groove` leans the edges' normals inwards and narrows the ends, so the
 * light draws a furrow. The cockpit has no depth test: a strip shows because
 * it paints after the part it lies on, and is culled where that turns away.
 * `bind` records each vertex's station a, as sweep does.
 */
function strip(surface, line, half, groove, bind) {
    const stations = line.map(([a, b]) => {
        const station = { a, point: new THREE.Vector3(), normal: new THREE.Vector3() };
        surface(a, b, station.point, station.normal);
        return station;
    });
    const last = line.length - 1;
    const across = new THREE.Vector3();
    return gridGeometry(stations, [-1, 1], false, (station, edge, row, position, normal) => {
        across.subVectors(stations[Math.max(row - 1, 0)].point, stations[Math.min(row + 1, last)].point).cross(station.normal).normalize();
        const width = groove ? half * (1 - 0.7 * (2 * row / last - 1) ** 2) : half;
        position.copy(station.point).addScaledVector(across, edge * width);
        normal.copy(station.normal).addScaledVector(across, -edge * groove).normalize();
    }, bind ? station => [station.a, 0, 0, 0] : null);
}

/** A Catmull-Rom through authored right-hand points, mirrored to `side`. */
function mirroredCurve(side, points) {
    return new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(side * x, y, z)));
}

/**
 * The body slice at height y: GLOVE_POSE.body interpolated (Catmull-Rom),
 * as [centre x, centre z, along x, along z, half-length, back, front] with
 * `along` the unit direction from the web end to the knuckle end (right
 * hand; the caller mirrors).
 */
function bodySlice(y, target) {
    const keys = GLOVE_POSE.body;
    let k = 0;
    while (k < keys.length - 2 && y > keys[k + 1][0]) k++;
    const t = THREE.MathUtils.clamp((y - keys[k][0]) / (keys[k + 1][0] - keys[k][0]), 0, 1);
    const at = column => catmull(keys[Math.max(0, k - 1)][column], keys[k][column],
        keys[k + 1][column], keys[Math.min(keys.length - 1, k + 2)][column], t);
    const ex = at(1);
    const ez = at(2);
    const kx = at(3);
    const kz = at(4);
    const length = Math.hypot(kx - ex, kz - ez);
    target[0] = (ex + kx) / 2;
    target[1] = (ez + kz) / 2;
    target[2] = (kx - ex) / length;
    target[3] = (kz - ez) / length;
    target[4] = length / 2;
    target[5] = at(5);
    target[6] = at(6);
    return target;
}

function catmull(p0, p1, p2, p3, t) {
    return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);
}

/** The body's loop angle (bodyPoint's phi) at `a` along its back: -1 the web end … 1 the knuckle end. */
function bodyAngle(a) {
    return Math.acos(Math.sign(a) * Math.abs(a) ** (1 / GLOVE_POSE.bodyShape));
}

/**
 * A point of the body at height y and loop angle phi (0 the knuckle end,
 * π/2 the middle of the back, π the web end, 3π/2 the palm), right hand,
 * with the knuckles raised at each finger's height. Returns the shade of the
 * valleys between two knuckles (1 elsewhere).
 */
function bodyPoint(y, phi, target, slice = bodySlice(y, [])) {
    const { bodyShape: p, fingers, knuckle } = GLOVE_POSE;
    const [cx, cz, ux, uz, half, back, front] = slice;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const along = Math.sign(c) * Math.abs(c) ** p;
    const across = Math.sign(s) * Math.abs(s) ** p;
    // Knuckles: round bumps at the fingers' knuckle heights, on the knuckle
    // end and its back only.
    let bump = 0;
    for (const finger of fingers) {
        bump = Math.max(bump, Math.exp(-(Math.abs((y - finger.points[0][1]) / knuckle.spread) ** knuckle.round)));
    }
    const end = Math.max(0, along) ** 2;
    const reach = half + (back + front) / 2 + knuckle.out * (bump - knuckle.recess) * end;
    const height = across >= 0 ? back + knuckle.back * bump * end : front;
    // The back's normal in plan: `along` turned towards the driver (+z).
    target.set(cx + ux * along * reach - uz * across * height, y, cz + uz * along * reach + ux * across * height);
    // Shade in the valleys between the knuckles (over the knuckle row only).
    const row = y > fingers[0].points[0][1] && y < fingers[3].points[0][1];
    return row ? 1 - knuckle.valley * (1 - bump) * end : 1;
}

/** The body's surface for strips, at [y, a] stations (GLOVE_POSE.seams). */
function bodySurface(side) {
    const along = new THREE.Vector3();
    return (y, a, point, normal) => {
        const phi = bodyAngle(a);
        bodyPoint(y, phi, point);
        bodyPoint(y, phi + 0.01, along);
        bodyPoint(y + 1e-4, phi, normal);
        normal.sub(point).cross(along.sub(point)).normalize();
        point.x *= side;
        normal.x *= side;
    };
}

/**
 * The body: slices from GLOVE_POSE.body lofted into one indexed grid with
 * shared (smooth) normals, open inside the gauntlet and domed over the top of
 * the index knuckle; the valleys between the knuckles are its vertex shade.
 * `columns` lie over what an eye can see, from under the knuckles over the
 * back to under the web, two of them on the knit's edges; two more close the
 * palm. The rows stand on the knuckles and in the valleys between them, with
 * `cuts` lengths from one to the next.
 */
function bodyGeometry(side, columns, cuts) {
    const keys = GLOVE_POSE.body;
    const bottom = keys[0][0];
    const top = keys[keys.length - 1][0];
    const knuckles = GLOVE_POSE.fingers.map(finger => finger.points[0][1]);
    const stops = [bottom, (bottom + knuckles[0]) / 2, ...knuckles.slice(0, 3).flatMap((y, i) => [y, (y + knuckles[i + 1]) / 2]), top];
    const rings = [{ y: bottom, scale: 1 }];
    for (let i = 1; i < stops.length; i++) {
        for (let k = 1; k <= cuts; k++) rings.push({ y: stops[i - 1] + (stops[i] - stops[i - 1]) * k / cuts, scale: 1 });
    }
    // The dome: three rings closing over the top towards the slice's centre line.
    for (let k = 1; k <= 3; k++) {
        rings.push({ y: top + keys[keys.length - 1][5] * Math.sin(k / 3 * Math.PI / 2) * 0.8, scale: Math.cos(k / 3 * Math.PI / 2) });
    }
    const step = 4.4 / (columns - 1);
    const angles = Array.from({ length: columns }, (_, i) => -0.6 + step * i);
    for (const edge of Object.values(GLOVE_POSE.knit).map(bodyAngle)) angles[Math.round((edge + 0.6) / step)] = edge;
    angles.push(4.36, 5);
    const slice = [];
    const shadeAt = [];
    const geometry = gridGeometry(rings, side > 0 ? angles : angles.reverse(), true, (ring, angle, index, position) => {
        bodySlice(Math.min(ring.y, top), slice);
        for (let k = 4; k < 7; k++) slice[k] *= ring.scale;
        shadeAt.push(bodyPoint(ring.y, angle, position, slice));
        position.x *= side;
    });
    geometry.computeVertexNormals();
    geometry.userData.shade = shadeAt;
    return geometry;
}

/**
 * Merges shaded parts into one indexed draw and returns each part's vertex
 * range. Every part is tagged before the weld, so vertices never merge
 * across parts and each part stays one contiguous range in paint order
 * (mergeVertices keeps the index order and numbers vertices as first seen).
 */
function mergeTagged({ parts, names }) {
    parts.forEach((part, i) => {
        part.deleteAttribute('uv');
        part.setAttribute('part', new THREE.Float32BufferAttribute(new Float32Array(part.attributes.position.count).fill(i), 1));
    });
    const merged = mergeGeometries(parts, false);
    for (const part of parts) part.dispose();
    if (!merged) throw new Error('Glove part layouts differ');
    // shade() expands every part; re-indexing shares vertices inside a part
    // (normals are shared, so only a change of albedo keeps an edge) and
    // cuts vertex work 3-4x on the per-vertex-lit lowPower path.
    const geometry = mergeVertices(merged, 1e-6);
    merged.dispose();
    const tags = geometry.attributes.part.array;
    const ranges = names.map(() => ({ start: -1, count: 0 }));
    for (let i = 0; i < tags.length; i++) {
        const range = ranges[tags[i]];
        if (range.start < 0) range.start = i;
        else if (range.start + range.count !== i) throw new Error('Glove part not contiguous');
        range.count++;
    }
    for (let i = 1; i < ranges.length; i++) {
        if (ranges[i].start !== ranges[i - 1].start + ranges[i - 1].count) throw new Error('Glove parts out of order');
    }
    geometry.deleteAttribute('part');
    geometry.computeBoundingSphere();
    return { geometry, ranges };
}

/**
 * A tube along authored points with rounded closed ends, built from
 * parallel-transported frames. `radius` is [base, tip] (a linear taper) or a
 * profile of [u, radius] stations along the curve.
 *
 * `extend` runs the tube on that many metres past the last point, curling on
 * about +y at the curve's own turn rate (so round the grip, never out of
 * it) and tapering to `taper` of the tip radius: the authored stretch keeps
 * its exact shape and gets a ring where it ends. `bind` records each
 * vertex's arc position as a share of the authored length (a 'bind'
 * attribute, x) for skinning: 0 at the first point, 1 at the last.
 *
 * `until` and `extend` keep the whole tube's rings on the authored stretch,
 * `from` drops those before the last one short of that share (for an uncapped
 * start), and `stops` (shares of the authored length) add rings to every
 * build, so a finger's root, digit and whole tube are one surface at rest.
 * `up` turns the frame so angle 0 faces it (colour bands follow the tube);
 * `endDepth` flattens the end cap.
 */
function sweep(side, points, radius, radial, bodyRings, capRings, {
    startCap = true, endCap = true, from = 0, until = 1, extend = 0, taper = 1, curl = 1, bind = false, endDepth = 1, stops = [], up = null,
} = {}) {
    const authored = points.map(([x, y, z]) => new THREE.Vector3(side * x, y, z));
    const curve = new THREE.CatmullRomCurve3(authored);
    const authoredLength = curve.getLength();
    let path = { point: (u, target) => curve.getPointAt(u, target), tangent: (u, target) => curve.getTangentAt(u, target) };
    let length = authoredLength;
    let profile = Array.isArray(radius[0]) ? radius : [[0, radius[0]], [1, radius[1]]];
    let stations = bodyRings;
    const extra = [];
    if (until < 1) {
        // The authored stretch up to `until` of its length only.
        length = authoredLength * until;
        path = { point: (u, target) => curve.getPointAt(u * until, target), tangent: (u, target) => curve.getTangentAt(u * until, target) };
        profile = profile.map(([u, r]) => [u / until, r]);
        // The whole tube's rings up to `until`, so the stretch is the same surface.
        for (let i = 1; i / bodyRings < until; i++) extra.push(i / bodyRings / until);
        stations = 1;
    }
    if (extend > 0) {
        length = authoredLength + extend;
        path = runOnPath(curve, authoredLength, extend, curl);
        // The sweep's u covers the authored length plus the run-on: the
        // authored stretch keeps the unextended tube's rings exactly (so at
        // rest it is the same surface), the run-on gets rings as dense.
        const end = authoredLength / length;
        const tip = profile[profile.length - 1][1];
        profile = [...profile.map(([u, r]) => [u * end, r]), [1, tip * taper]];
        const runOn = Math.max(1, Math.ceil(bodyRings * (1 - end) / end));
        for (let i = 1; i <= bodyRings; i++) extra.push(i / bodyRings * end);
        for (const stop of stops) extra.push(stop * end);
        for (let i = 1; i < runOn; i++) extra.push(end + (1 - end) * i / runOn);
        stations = 1;
    }
    if (until === 1 && extend === 0) extra.push(...stops);
    const rings = sweepRings(profile, length, stations, capRings, startCap, endCap, endDepth, extra);
    const tangent = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const binormal = new THREE.Vector3();
    const centre = new THREE.Vector3();
    const frames = [];
    let previousU = -1;
    for (const ring of rings) {
        if (ring.u !== previousU) {
            path.tangent(ring.u, tangent);
            if (previousU < 0) {
                // `up` (or any perpendicular) starts the transport: angle 0 faces it.
                if (up) normal.set(up[0], up[1], up[2]);
                else normal.set(Math.abs(tangent.x) < 0.9 ? 1 : 0, Math.abs(tangent.x) < 0.9 ? 0 : 1, 0);
            }
            normal.addScaledVector(tangent, -normal.dot(tangent)).normalize();
            path.point(ring.u, centre);
            previousU = ring.u;
        }
        // Radial axes X = transported normal, Z = X × tangent keep the winding outward.
        binormal.crossVectors(normal, tangent);
        frames.push({ centre: centre.clone(), tangent: tangent.clone(), x: normal.clone(), z: binormal.clone() });
    }
    if (from > 0) {
        const skipped = rings.reduce((last, ring, i) => (ring.u < from * authoredLength / length - 1e-9 ? i : last), -1);
        rings.splice(0, skipped);
        frames.splice(0, skipped);
    }
    const geometry = gridGeometry(rings, columnAngles(radial), true, (ring, angle, index, position, vertexNormal) => {
        const frame = frames[index];
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        position.copy(frame.centre).addScaledVector(frame.tangent, ring.axial)
            .addScaledVector(frame.x, ring.radius * cos).addScaledVector(frame.z, ring.radius * sin);
        vertexNormal.copy(frame.x).multiplyScalar(ring.normalRadial * cos)
            .addScaledVector(frame.z, ring.normalRadial * sin)
            .addScaledVector(frame.tangent, ring.normalAxial).normalize();
    }, bind ? ring => [(ring.u * length + ring.axial) / authoredLength, 0, 0, 0] : null);
    // For strips: the point at `share` of the authored length, `angle` round from the frame's angle 0.
    geometry.userData.surface = (share, angle, point, vertexNormal) => {
        const u = share * authoredLength / length;
        const { x } = frames[rings.reduce((last, ring, i) => (ring.u <= u ? i : last), -1)];
        path.tangent(u, tangent);
        normal.copy(x).addScaledVector(tangent, -x.dot(tangent)).normalize();
        vertexNormal.copy(normal).multiplyScalar(Math.cos(angle)).addScaledVector(binormal.crossVectors(normal, tangent), Math.sin(angle));
        path.point(u, point);
        point.addScaledVector(vertexNormal, interpolate(profile, u));
    };
    return geometry;
}

/**
 * An authored curve run on by `extend` metres (u over the whole length): the
 * authored stretch by arc length, exactly, then a circular arc about +y that
 * keeps the end's tangent and its turn rate over the last half of the curve.
 */
function runOnPath(curve, authoredLength, extend, curl) {
    const total = authoredLength + extend;
    const end = authoredLength / total;
    const endPoint = curve.getPointAt(1);
    const endTangent = curve.getTangentAt(1);
    const midTangent = curve.getTangentAt(0.5);
    // Signed turn about +y per metre over the last half (xz-plane headings).
    let turn = Math.atan2(endTangent.x, endTangent.z) - Math.atan2(midTangent.x, midTangent.z);
    turn -= Math.PI * 2 * Math.round(turn / (Math.PI * 2));
    const rate = curl * turn / (authoredLength / 2);
    const Y = new THREE.Vector3(0, 1, 0);
    const step = new THREE.Vector3();
    const tangentAt = (s, target) => target.copy(endTangent).applyAxisAngle(Y, rate * s);
    const pointAt = (s, target) => {
        // Integrates the rotating tangent (build time only; 1 mm steps).
        target.copy(endPoint);
        const steps = Math.max(1, Math.ceil(s / 0.001));
        for (let i = 0; i < steps; i++) target.addScaledVector(tangentAt((i + 0.5) * s / steps, step), s / steps);
        return target;
    };
    return {
        point: (u, target) => (u <= end ? curve.getPointAt(u / end, target) : pointAt((u - end) * total, target)),
        tangent: (u, target) => (u <= end ? curve.getTangentAt(u / end, target) : tangentAt((u - end) * total, target)),
    };
}

/**
 * Glove self-occlusion primitives for one hand: the grip it closes around,
 * each finger, the thumb, the knuckle edge (over the fingers' roots) and the
 * gauntlet's rim. Distances are surface distances. A finger never shades the
 * body: the knuckles stand over its root, and the valleys between them are
 * the body's own (GLOVE_POSE.knuckle.valley).
 */
function gloveOccluders(side) {
    const pose = GLOVE_POSE;
    const mirror = ([x, y, z]) => new THREE.Vector3(side * x, y, z);
    const capsule = (id, points, radius, strength, reach, spares = null) => ({
        id, strength, reach, radius, spares, points: points.map(mirror), kind: 'capsule',
    });
    const rim = pose.cuffRim;
    return [
        { id: 'grip', kind: 'grip', side, strength: 0.3, reach: 0.012 },
        ...pose.fingers.map((finger, index) => capsule(`finger${index}`, finger.points, meanRadius(finger.radius), 0.55, 0.01, 'body')),
        capsule('thumb', pose.thumb.points, meanRadius(pose.thumb.radius), 0.3, 0.008),
        capsule('body', pose.fingers.map(finger => finger.points[0]), 0.013, 0.4, 0.011),
        { id: 'cuff', kind: 'sphere', centre: mirror(rim.centre), radius: rim.radius, strength: 0.28, reach: 0.01 },
    ];
}

/** Mean radius of a [base, tip] taper or a [u, radius] profile. */
function meanRadius(radius) {
    const values = Array.isArray(radius[0]) ? radius.map(([, value]) => value) : radius;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

const toOccluder = new THREE.Vector3();
const segment = new THREE.Vector3();
const nearest = new THREE.Vector3();

/**
 * Contact and cavity darkening at a glove vertex: surfaces facing a nearby
 * finger, pad or the grip get darker, so the fist reads as closed around the
 * grip. Albedo multiplier in [MIN_OCCLUSION, 1]; no directional light.
 */
function occlusionAt(occluders, self, position, normal) {
    let light = 1;
    for (const occluder of occluders) {
        if (occluder.id === self || occluder.spares === self) continue;
        let distance;
        if (occluder.kind === 'grip') {
            distance = gripDistance(occluder.side, position, nearest);
        } else if (occluder.kind === 'sphere') {
            nearest.copy(occluder.centre);
            distance = position.distanceTo(nearest) - occluder.radius;
        } else {
            distance = Infinity;
            const { points } = occluder;
            for (let i = 0; i + 1 < points.length; i++) {
                segment.subVectors(points[i + 1], points[i]);
                const lengthSq = segment.lengthSq();
                const t = lengthSq > 1e-12
                    ? THREE.MathUtils.clamp(toOccluder.subVectors(position, points[i]).dot(segment) / lengthSq, 0, 1)
                    : 0;
                toOccluder.copy(points[i]).addScaledVector(segment, t);
                const d = position.distanceTo(toOccluder);
                if (d < distance) {
                    distance = d;
                    nearest.copy(toOccluder);
                }
            }
            distance -= occluder.radius;
        }
        if (distance >= occluder.reach) continue;
        const closeness = 1 - THREE.MathUtils.smoothstep(distance, 0, occluder.reach);
        toOccluder.subVectors(nearest, position);
        const facing = toOccluder.lengthSq() > 1e-12 ? Math.max(0, normal.dot(toOccluder.normalize())) : 1;
        light *= 1 - occluder.strength * closeness * (0.35 + 0.65 * facing);
    }
    return Math.max(MIN_OCCLUSION, light);
}

/** Signed distance to the grip envelope (a rounded box); `target` gets the nearest point. */
function gripDistance(side, position, target) {
    const grip = GRIP_PROXY;
    const x = side * position.x;
    const cx = THREE.MathUtils.clamp(x, grip.innerX, grip.outerX);
    const cy = THREE.MathUtils.clamp(position.y, grip.bottomY, grip.topY);
    const cz = THREE.MathUtils.clamp(position.z, grip.backZ, grip.frontZ);
    target.set(side * cx, cy, cz);
    const outside = Math.hypot(x - cx, position.y - cy, position.z - cz);
    if (outside > 0) return outside;
    return -Math.min(x - grip.innerX, grip.outerX - x, position.y - grip.bottomY,
        grip.topY - position.y, position.z - grip.backZ, grip.frontZ - position.z);
}

// ─── Arms ───────────────────────────────────────────────────────────────────

/** A bone's length (m) while an arm is built, near the drawn ones (0.28 to 0.37, sized by the framing): it tilts the tapered normals and places the last puff. */
const NOMINAL_ARM = 0.35;

/**
 * One arm: forearm vertices first (drawn first, farther from the eye), then
 * the upper arm, which is nearer and must paint over it. Each vertex keeps
 * its segment-frame bind data [t, axial, x, z, nx, ny, nz]; t runs from the
 * proximal joint (0) to the distal one (1). The gauntlet's rings sit at the
 * wrist (t = 1), so they keep their size however long the arm is framed.
 *
 * The forearm is a row of puffs between creases (ARM_RIG.folds). A crease is
 * two rings in one place whose normals lean apart, so its edge stays sharp;
 * a third ring half way to the next carries the puff. Colours are baked per
 * face, so the seam and the gauntlet's bands keep crisp edges: vertices merge
 * only where position, normal and colour agree.
 *
 * @param {-1|1} side
 * @param {boolean} lowPower
 * @param {typeof GLOVE_COLOURWAYS.graphite} colors
 */
function buildArm(side, lowPower, colors) {
    const { foreRadius, upperRadius, seam, strapTab, fold } = ARM_RIG;
    // ARM_RIG's angles: 0 is local +x (outwards on the right arm), π/2 local +z, the eye's side.
    const round = angle => (side > 0 ? angle : Math.PI - angle);
    const seamFrom = round(seam.at - side * seam.half);
    const seamTo = round(seam.at + side * seam.half);
    const around = columnAngles(lowPower ? 10 : 16, [seamFrom, seamTo], seamFrom);
    const { suit } = PALETTE.sleeve;
    const thread = toneOf(suit, seam.tone);
    const sleeve = (ring, angle) => (angle > seamFrom && angle < seamTo ? thread : suit);
    const patches = [];
    const patch = (rings, bone, pick) => {
        const light = [];
        let bound = null;
        const geometry = gridGeometry(rings, around, true, (ring, angle, index, position, normal) => {
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            let { u: t, radius, normalRadial = 1, normalAxial } = ring;
            let shaded = 1;
            if (ring.folds) {
                // On one crease (twice the same) or half way between two: where that runs on this side, and how deep.
                t = 0;
                let depth = 0;
                for (const [at, swing, deepest, most] of ring.folds) {
                    const facing = Math.cos(angle - deepest);
                    t += (at + swing * facing) / 2;
                    depth += most * (1 + facing) / 4;
                }
                radius = interpolate(foreRadius, t) * (1 + (ring.lean ? -fold.sink : fold.swell) * depth);
                normalAxial = ring.lean * fold.lean * depth;
                if (ring.lean) shaded = 1 - (1 - fold.shade) * depth;
            }
            position.set(radius * cos, t * NOMINAL_ARM + ring.axial, radius * sin);
            normal.set(normalRadial * cos, normalAxial, normalRadial * sin).normalize();
            light.push(bone ? UPPER_ARM_OCCLUSION : shaded * THREE.MathUtils.lerp(SLEEVE_MIN_OCCLUSION, 1, THREE.MathUtils.smoothstep(t, 0, 0.9)));
            bound = [t, ring.axial, position.x, position.z];
        }, () => bound);
        geometry.setAttribute('segment', new THREE.Float32BufferAttribute(new Float32Array(light.length).fill(bone), 1));
        const index = geometry.index.array;
        patches.push(shade(geometry, gridPaint(geometry, pick), { profile: 'sleeve', occlusion: i => light[index[i]] }));
    };

    // The forearm: its round end at the elbow, the puffs, then the gauntlet's bands.
    const cap = lowPower ? 2 : 3;
    const gauntlet = ARM_RIG.gauntlet.map(([axial, radius]) => ({ u: 1, axial, radius, normalAxial: 0 }));
    const creases = ARM_RIG.folds[lowPower ? 1 : 0].map(([at, swing, deepest, most]) => [at, swing, round(deepest), most]);
    // Plain ends: the elbow, and where the gauntlet starts.
    const stops = [[0, 0, 0, 0], ...creases, [1 + gauntlet[0].axial / NOMINAL_ARM, 0, 0, 0]];
    for (let i = 1; i < stops.length; i++) {
        const [from, to] = [stops[i - 1], stops[i]];
        patch([
            ...(i > 1 ? [{ folds: [from, from], lean: -1, axial: 0 }] : sweepRings(foreRadius, NOMINAL_ARM, 1, cap, true, false, 1).slice(0, cap + 1)),
            { folds: [from, to], lean: 0, axial: 0 },
            i + 1 < stops.length ? { folds: [to, to], lean: 1, axial: 0 } : gauntlet[0],
        ], 0, sleeve);
    }
    // From the sleeve to the hand: the suit's cuff, the strap with its pull tab, the knit, the binding.
    const tab = toneOf(colors.palm, strapTab.tone);
    [colors.trim, colors.palm, colors.cuff, colors.palm].forEach((color, k) => patch(gauntlet.slice(k, k + 2), 0,
        (ring, angle) => (k === 1 && Math.abs(angle - round(strapTab.at)) < strapTab.half ? tab : color)));
    // The upper arm: a cone at the shoulder, which never comes into view, and open at the elbow.
    patch(sweepRings(upperRadius, NOMINAL_ARM, 1, 1, true, false, 1), 1, sleeve);
    const merged = mergeGeometries(patches, false);
    for (const patch of patches) patch.dispose();
    const geometry = mergeVertices(merged, 1e-6);
    merged.dispose();
    const count = geometry.attributes.position.count;
    const segmentOf = geometry.attributes.segment.array;
    const upperStart = segmentOf.indexOf(1);
    if (upperStart <= 0 || segmentOf.subarray(upperStart).some(value => value !== 1)) {
        throw new Error('Arm vertices out of order');
    }
    const bindAttribute = geometry.attributes.bind;
    const normalAttribute = geometry.attributes.normal;
    const bind = new Float32Array(count * 7);
    for (let i = 0; i < count; i++) {
        bind.set([bindAttribute.getX(i), bindAttribute.getY(i), bindAttribute.getZ(i), bindAttribute.getW(i),
            normalAttribute.getX(i), normalAttribute.getY(i), normalAttribute.getZ(i)], i * 7);
    }
    geometry.deleteAttribute('bind');
    geometry.deleteAttribute('segment');
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
    return { geometry, bind, upperStart };
}

// ─── Swept solids ───────────────────────────────────────────────────────────

/**
 * Rings of a swept solid over u ∈ [0, 1] of a path `length` long: body rings
 * from a radius profile (normals tilted by its slope) plus optional caps past
 * either end (a hemisphere, squashed along the axis by `endDepth` at the end).
 * `extra` inserts body rings at given u, so colour patches can start there.
 */
function sweepRings(profile, length, bodyRings, capRings, startCap, endCap, endDepth, extra = []) {
    const radiusAt = u => interpolate(profile, u);
    const slopeAt = u => {
        const a = Math.max(0, u - 1e-3);
        const b = Math.min(1, u + 1e-3);
        return (radiusAt(b) - radiusAt(a)) / ((b - a) * length);
    };
    const rings = [];
    if (startCap) {
        const radius = radiusAt(0);
        for (let k = capRings; k >= 1; k--) {
            const angle = k / capRings * Math.PI / 2;
            rings.push({ u: 0, axial: -radius * Math.sin(angle), radius: radius * Math.cos(angle),
                normalRadial: Math.cos(angle), normalAxial: -Math.sin(angle) });
        }
    }
    const stations = [...new Set([...Array.from({ length: bodyRings + 1 }, (_, i) => i / bodyRings), ...extra])]
        .sort((a, b) => a - b);
    for (const u of stations) {
        const slope = slopeAt(u);
        const norm = Math.hypot(1, slope);
        rings.push({ u, axial: 0, radius: radiusAt(u), normalRadial: 1 / norm, normalAxial: -slope / norm });
    }
    if (endCap) {
        const radius = radiusAt(1);
        for (let k = 1; k <= capRings; k++) {
            const angle = k / capRings * Math.PI / 2;
            const nr = Math.cos(angle) * endDepth;
            const na = Math.sin(angle);
            const norm = Math.hypot(nr, na);
            rings.push({ u: 1, axial: radius * endDepth * Math.sin(angle), radius: radius * Math.cos(angle),
                normalRadial: nr / norm, normalAxial: na / norm });
        }
    }
    // Cap poles collapse to a point: flag them so the grid emits one triangle per quad.
    for (const ring of rings) ring.pole = ring.radius < 1e-9;
    return rings;
}

/**
 * `count` evenly spaced angles, shifted by `offset` and wrapped into
 * [0, 2π), plus `extra` edges (a grid angle closer than 0.05 rad to an edge
 * moves onto it rather than leaving a sliver), sorted.
 */
function columnAngles(count, extra = [], offset = 0) {
    const turn = Math.PI * 2;
    const angles = Array.from({ length: count },
        (_, i) => THREE.MathUtils.euclideanModulo(i / count * turn + offset, turn));
    for (const edge of extra) {
        const duplicate = angles.findIndex(angle => Math.abs(angle - edge) < 0.05 || Math.abs(angle - edge) > turn - 0.05);
        if (duplicate >= 0) angles[duplicate] = edge;
        else angles.push(edge);
    }
    return angles.sort((a, b) => a - b);
}

/**
 * Indexed grid over rings × angles. `place(ring, angle, ringIndex, position,
 * normal)` fills each vertex; `bind(ring, angle)` optionally returns a vec4
 * stored as the 'bind' attribute. Triangles face outwards for a right-handed
 * frame (radial x, axis, radial z).
 */
function gridGeometry(rings, angles, wrap, place, bind = null) {
    const columns = angles.length;
    const positions = [];
    const normals = [];
    const binds = [];
    const position = new THREE.Vector3();
    const normal = new THREE.Vector3();
    rings.forEach((ring, ringIndex) => {
        for (const angle of angles) {
            place(ring, angle, ringIndex, position, normal);
            positions.push(position.x, position.y, position.z);
            normals.push(normal.x, normal.y, normal.z);
            if (bind) binds.push(...bind(ring, angle));
        }
    });
    const indices = [];
    // Each triangle's ring and mid-column angle, for grid-aligned colour bands (gridPaint).
    const faces = [];
    const spans = wrap ? columns : columns - 1;
    for (let i = 0; i + 1 < rings.length; i++) {
        for (let j = 0; j < spans; j++) {
            const next = (j + 1) % columns;
            const a = i * columns + j;
            const b = (i + 1) * columns + j;
            const c = i * columns + next;
            const d = (i + 1) * columns + next;
            const middle = (angles[j] + (next ? angles[next] : Math.PI * 2 + angles[0])) / 2;
            if (!rings[i].pole) faces.push(i, middle, indices.push(a, b, c));
            if (!rings[i + 1].pole) faces.push(i, middle, indices.push(c, b, d));
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    if (bind) geometry.setAttribute('bind', new THREE.Float32BufferAttribute(binds, 4));
    geometry.setIndex(indices);
    geometry.userData.faces = faces;
    return geometry;
}

/** A face-constant albedo pick for shade() from a grid's faces: pick(ring, angle) per triangle. */
function gridPaint(geometry, pick) {
    const faces = geometry.userData.faces;
    const albedo = [];
    for (let k = 0; k < faces.length; k += 3) albedo.push(pick(faces[k], faces[k + 1]));
    return i => albedo[(i / 3) | 0];
}

function interpolate(profile, u) {
    if (u <= profile[0][0]) return profile[0][1];
    for (let i = 1; i < profile.length; i++) {
        const [t1, r1] = profile[i];
        if (u <= t1) {
            const [t0, r0] = profile[i - 1];
            return r0 + (r1 - r0) * THREE.MathUtils.smoothstep(u, t0, t1);
        }
    }
    return profile[profile.length - 1][1];
}

function deepFreeze(value) {
    for (const child of Object.values(value)) {
        if (child !== null && typeof child === 'object') deepFreeze(child);
    }
    return Object.freeze(value);
}
