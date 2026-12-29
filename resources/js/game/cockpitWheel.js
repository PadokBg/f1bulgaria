import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
    PALETTE, createCockpitMaterials, makeCanvas, roundedRect as fillRoundedRect, shade, textureFromCanvas,
} from './cockpitMaterials.js';
import { DISPLAY_LIGHTS } from './cockpitDisplay.js';

/**
 * Wheel-local rectangle that the printed face texture spans (512:360, the
 * canvas's aspect, so texels stay square).
 */
export const PANEL_BOUNDS = Object.freeze({ left: -0.18, right: 0.18, bottom: -0.127125, top: 0.126 });

/**
 * Extent of the wheel, wheel-local metres. cockpit.js frames the wheel from
 * these numbers; the selftest checks them against the built geometry.
 * `widestZ` is the front of the carbon body's side wall, where its outline
 * is widest; `topZ` is the rear top edge, the highest point the eye (which
 * looks down on the wheel) can see.
 */
export const WHEEL_BODY = Object.freeze({
    halfWidth: 0.181,
    top: 0.126,
    widestZ: 0.025,
    topZ: 0,
    frontZ: 0.031,
    /**
     * 'close' framing: the floor it keeps on screen and the depth of the
     * screen plane. Today's numbers, kept so "Близък" frames exactly as
     * before (the display housing's bottom, -0.0155 with its roll, is above).
     */
    instrumentBottom: -0.036,
    instrumentZ: 0.047,
    /** 'full' framing sizes the whole wheel, grips included: their half-width and depth there. */
    gripHalfWidth: 0.25,
    gripZ: 0.016,
    /**
     * 'full' framing's floor: the grips' heel. lowestZ bounds the lofted
     * heel's depth for that bound (0.0175 was the tightest over the framing
     * matrix), so the whole loft clears the floor, not only its outline.
     */
    lowestY: -0.1336,
    lowestZ: 0.020,
});

/**
 * Where the hands may hold the wheel (contract K3), wheel-local metres for
 * the right grip; the left one mirrors x. The lofted grips are built from
 * gripShape() and these numbers, and the selftest measures the result:
 * outer edge at most outerX, inner edge within innerX under the palm
 * (y -0.04..0.02), front face at frontZ, back face at backZ, thumb-rest
 * domes centred on thumbRest with their fronts at thumbRestFrontZ. The heel
 * below the gauntlet (y < -0.104) is free of this contract.
 */
export const GRIP_ENVELOPE = Object.freeze({
    outerX: 0.25,
    innerX: Object.freeze([0.187, 0.2]),
    frontZ: 0.046,
    backZ: -0.014,
    thumbRest: Object.freeze([0.182, 0.041, 0.047]),
    thumbRestFrontZ: 0.0613,
});

/**
 * The overtake button that cockpitDisplay rings with light (its
 * DISPLAY_LIGHTS.overtake must share the centre and fit between capRadius
 * and wellRadius, just above wellZ).
 */
export const OVERTAKE_BUTTON = Object.freeze({ x: 0.148, y: 0.030, capRadius: 0.0100, wellRadius: 0.0130, wellZ: 0.0335 });

/** Texels per canvas layout unit for each printed-face tier. */
export const PANEL_TIERS = Object.freeze({ wide: 2, compact: 1 });

// Thumb-rest dome radii (x, y, z).
const THUMB_REST_RADII = Object.freeze([0.015, 0.0275, GRIP_ENVELOPE.thumbRestFrontZ - GRIP_ENVELOPE.thumbRest[2]]);

// Face plane of the carbon panel and everything mounted on it.
const FACE_Z = WHEEL_BODY.frontZ;
// Creases wider than this stay sharp. It has to clear the bevel step (45°
// with the phones' two segments) compounded with the outline's turn where
// the roll goes round a corner; below that a hard line runs round the edge.
const CREASE = THREE.MathUtils.degToRad(55);
const PALM_Y = -0.015;
// The eye looks down on the face at ~12-18°: along its view, a point's
// depth grows with z plus about this much of its height.
const VIEW_SLOPE = 0.25;

const DETAIL = Object.freeze({
    curve: 12, bevel: 3, gripRings: 28, gripSides: 14, restSegments: 14, restRings: 8,
    buttonSegments: 12, largeButtonSegments: 16, ringSegments: 28, knobSegments: 28, knurlSegments: 36,
    rollerFacets: 12, housingCurve: 3, housingBevel: 2, paddleCurve: 3, pointerWidth: 0.0022,
    guards: true, bakedGlints: false,
});
// Phones: fewer rings, no knurl (it would shimmer at their pixel pitch),
// guards painted on the face, cap glints baked into vertex colours (their
// Gouraud shading has no per-pixel highlight), and a pointer wide enough to
// stay above the geometry-versus-texture threshold.
const LOW_DETAIL = Object.freeze({
    curve: 6, bevel: 2, gripRings: 14, gripSides: 8, restSegments: 9, restRings: 6,
    buttonSegments: 10, largeButtonSegments: 12, ringSegments: 14, knobSegments: 14, knurlSegments: 0,
    rollerFacets: 6, housingCurve: 3, housingBevel: 1, paddleCurve: 2, pointerWidth: 0.0032,
    guards: false, bakedGlints: true,
});

/** Outline of the carbon body and its printed face (M/L/Q commands, metres). */
const OUTLINE = Object.freeze([
    ['M', -0.044, -0.114], ['L', 0.044, -0.114], // bottom notch floor
    ['L', 0.058, -0.120], // notch chamfer
    ['L', 0.128, -0.120], // flat bottom
    ['Q', 0.176, -0.116, 0.177, -0.070], // lower corner, behind the grip horn
    ['L', 0.166, 0.096], // flank, tucked inside the grip
    ['Q', 0.164, 0.122, 0.138, 0.122], // shoulder "ear" holding the rollers
    ['L', -0.138, 0.122], // flat top over the LED bar
    ['Q', -0.164, 0.122, -0.166, 0.096],
    ['L', -0.177, -0.070],
    ['Q', -0.176, -0.116, -0.128, -0.120],
    ['L', -0.058, -0.120],
]);
/** OUTLINE's right flank, a straight run from the lower corner up to the shoulder. */
const FLANK = Object.freeze({ bottom: Object.freeze([0.177, -0.070]), top: Object.freeze([0.166, 0.096]) });
/**
 * Where the printed face leaves OUTLINE's flanks for the thumb-rest domes.
 * The domes stand up to 30 mm proud and paint before the face, so wherever
 * the face reached under their projection (lock swings it inboard) it would
 * cut them. Over the whole lock range, both framings and every aspect that
 * projection stays outboard of `dome`, an ellipse 3.3 mm inboard of the
 * domes' own outline and 11% taller. The face follows it, blended into the
 * flank over `blend`, but keeps `clearance` round the hero bezels (BOOST,
 * OT) so their edge and contact shadow stay on the face; that gives back at
 * most 0.4 mm (y 0.029-0.035), and only beyond 60° of lock.
 */
const FACE_NOTCH = Object.freeze({
    dome: Object.freeze({ centre: Object.freeze([0.1787, 0.041]), radii: Object.freeze([0.015, 0.0306]) }),
    clearance: 0.002, blend: 0.002, step: 0.0015,
});
/**
 * Right grip. Identical to the grip the hands were posed on above y -0.070
 * (outer flank) and -0.104 (inner edge); below them a heel drops 13.6 mm
 * and ends on the old inner line.
 */
const GRIP = Object.freeze([
    ['M', 0.173, 0.091],
    ['Q', 0.206, 0.120, 0.231, 0.068], // crest
    ['Q', 0.2463, -0.0046, 0.2259, -0.070], // outer flank
    ['Q', 0.2169, -0.0986, 0.2030, -0.130], // lower flank, tangent-continuous
    ['Q', 0.1981, -0.1410, 0.165, -0.118], // heel
    ['L', 0.187, -0.041], // inner edge
    ['Q', 0.200, 0.020, 0.173, 0.053], // under the palm
]);
/**
 * Right shift paddle: carbon blade and its red end cap, two parts so the
 * colour edge is crisp. Bevels grow outwards from a contour, so both sides
 * of the joint at x 0.250 are set back by the bevel (1.2 mm): the walls meet
 * there and the bevels open a parting groove, instead of interpenetrating.
 * The outboard end is the highest point of the turning wheel, so the top
 * edge falls gently outboard (y 0.100 to 0.0952, not rising to 0.1136) and
 * the bottom rises only to 0.055, still above the index finger (0.053): the
 * red tip is 40 mm tall, and up to 0.4 rad of lock (~23°) it stays 0.04
 * NDC under the horizon in both framings, at every aspect and across the
 * FOV slider.
 */
const SHIFT_BLADE = Object.freeze([['M', 0.110, 0.046], ['L', 0.2488, 0.05492], ['L', 0.2488, 0.0952], ['L', 0.110, 0.100]]);
const SHIFT_TIP = Object.freeze([
    ['M', 0.2512, 0.05508], ['Q', 0.261, 0.0557, 0.262, 0.0689], ['L', 0.258, 0.0874], ['Q', 0.255, 0.0952, 0.2512, 0.0952],
]);
// No launch-clutch paddles: beside the grips' heels they would stand behind
// the gloves and forearms at rest and at ±30° of lock, in both framings.
const PADDLE_SLAB = Object.freeze({ depth: 0.004, bevel: 1, size: 0.0012, thickness: 0.0012 });
const SHIFT_PADDLE_Z = -0.0245;

// Lathe profiles, [radius, z] from the outer base inwards. Low power drops
// each bezel's second point and each cap's third (the skirt stays vertical).
const BUTTON_KINDS = Object.freeze({
    std: Object.freeze({
        outer: 0.0125, well: 0.0104, cap: 0.0088, large: false,
        bezel: [[0.0125, 0.0305], [0.0119, 0.0344], [0.0108, 0.0350], [0.0100, 0.0332], [0.0092, 0.0322]],
        top: [[0.0088, 0.0322], [0.0088, 0.0392], [0.0082, 0.0410], [0.0066, 0.0420], [0, 0.0424]],
    }),
    // A wider lip whose last two points are a flat well floor under the display's light ring.
    hero: Object.freeze({
        outer: 0.0155, well: 0.0131, cap: OVERTAKE_BUTTON.capRadius, large: true,
        bezel: [[0.0155, 0.0305], [0.0150, 0.0344], [0.0141, 0.0351], [0.0132, 0.0343],
            [OVERTAKE_BUTTON.wellRadius, OVERTAKE_BUTTON.wellZ], [0.0098, OVERTAKE_BUTTON.wellZ]],
        top: [[0.0100, 0.0335], [0.0100, 0.0400], [0.0094, 0.0420], [0.0076, 0.0430], [0, 0.0434]],
    }),
    // Under a raised guard whose top stands 1.2 mm proud of the cap.
    guarded: Object.freeze({
        outer: 0.0165, well: 0.0118, cap: 0.0104, large: true,
        bezel: [[0.0140, 0.0305], [0.0134, 0.0344], [0.0122, 0.0350], [0.0114, 0.0332], [0.0106, 0.0322]],
        top: [[0.0104, 0.0322], [0.0104, 0.0398], [0.0097, 0.0418], [0.0078, 0.0429], [0, 0.0433]],
        guard: [[0.0165, 0.0305], [0.0163, 0.0438], [0.0155, 0.0445], [0.0147, 0.0440], [0.0145, 0.0320]],
        guardInner: 0.0145,
    }),
});

/**
 * Buttons: two columns of four beside the screen (legends on the side
 * towards it) and the guarded row A under it (legends outside). Only OT is
 * live (its ring is cockpitDisplay's); the rest are decorative.
 */
const BUTTONS = Object.freeze([
    button(-0.034, -0.034, 'guarded', 'capNeutral', 'N', { size: 12, compactSize: 14, outside: true }),
    button(0.034, -0.034, 'guarded', 'capPitLimiter', 'PL', { size: 12, outside: true }),
    button(-0.148, 0.064, 'std', 'capRadio', 'RADIO'),
    button(-0.148, 0.030, 'hero', 'capBoost', 'BOOST', { maxWidth: 33 }),
    button(-0.148, -0.004, 'std', 'capSteel', 'DRINK'),
    button(-0.148, -0.038, 'std', 'capRain', 'RAIN'),
    button(0.148, 0.064, 'std', 'capSteel', 'SM'),
    button(OVERTAKE_BUTTON.x, OVERTAKE_BUTTON.y, 'hero', 'capOvertake', 'OT', { size: 12, compactSize: 14 }),
    button(0.148, -0.004, 'std', 'capGraphite', 'PC'),
    button(0.148, -0.038, 'std', 'capMark', 'MARK'),
]);
// Merges paint in push order and raised parts project down the face (the
// eye looks down on it), so row A goes first, then each column bottom to top.
const BUTTON_PUSH_ORDER = Object.freeze([
    ...BUTTONS.filter(entry => entry.kind === 'guarded'),
    ...BUTTONS.filter(entry => entry.kind !== 'guarded').sort((a, b) => a.y - b.y),
]);
/** The printed face's own outline: OUTLINE with both flanks notched (FACE_NOTCH). */
const FACE_OUTLINE = Object.freeze(OUTLINE.flatMap(command => {
    const [op, x, y] = command;
    if (op === 'L' && x === FLANK.top[0] && y === FLANK.top[1]) return [...notchedFlank(1), command];
    if (op === 'L' && x === -FLANK.bottom[0] && y === FLANK.bottom[1]) return [...notchedFlank(-1), command];
    return [command];
}));

const ROTARY = Object.freeze({
    y: -0.066, bezelRadius: 0.0215, knobRadius: 0.0175, tickInner: 0.0224, tickOuter: 0.0254,
    pointerOffset: 0.0105, pointerLength: 0.008, pointerZ: 0.0474, dotRadius: 0.0034, dotZ: 0.0475,
    legendY: -0.0967, sweepStart: 225, sweep: 270,
    ring: [[0.0215, 0.0305], [0.0206, 0.0350], [0.0192, 0.0348], [0.0184, 0.0322]],
    knobTop: [[0.0175, 0.0435], [0.0168, 0.0462], [0.0150, 0.0470], [0, 0.0472]],
    knobLow: [[0.0175, 0.033], [0.0175, 0.0435], [0.0162, 0.0466], [0, 0.0472]],
});
/** Three rotaries under the screen; each pointer rests on its middle detent, straight up. */
const ROTARIES = Object.freeze([
    Object.freeze({ x: -0.068, knob: 'knobStrat', pointer: 'pointerLight', detents: 11, legend: 'STRAT' }),
    Object.freeze({ x: 0, knob: 'knobMulti', pointer: 'pointerLight', detents: 7, legend: 'MULTI', dot: true }),
    Object.freeze({ x: 0.068, knob: 'knobMode', pointer: 'rotaryPointer', detents: 11, legend: 'MODE', arc: true }),
]);

const ROCKER = Object.freeze({
    y: -0.080, frame: [0.018, 0.040, 0.004], paddle: [0.012, 0.034, 0.003], paddleDepth: 0.003,
    paddleBevel: 0.0008, paddleBack: 0.0335, roofDrop: 0.0012, markOffset: 0.014,
});
const ROCKERS = Object.freeze([
    Object.freeze({ x: -0.148, legend: 'BB', marks: ['+', '−'] }),
    Object.freeze({ x: 0.148, legend: 'PAGE', marks: null }), // ▲▼ are drawn as paths
]);

/** Differential thumb rollers in the shoulders: partial cylinders about x, unlabelled. */
const ROLLER = Object.freeze({
    y: 0.102, radius: 0.009, groove: 0.0083, halfLength: 0.006, axisZ: 0.0265,
    sweep: THREE.MathUtils.degToRad(60), slot: [0.015, 0.018],
});
const ROLLERS = Object.freeze([
    [-0.144, 'rollerEntry'], [-0.120, 'rollerMid'], [0.120, 'rollerExit'], [0.144, 'rollerHighSpeed'],
]);

// Display housing around cockpitDisplay's 16:9 screen: its top clears the
// shift-light tray, its 14 mm side bezels carry the flag LEDs, and the
// matte plate tucks under its bottom edge.
const HOUSING = Object.freeze({ width: 0.202, height: 0.113, radius: 0.010, y: 0.043 });
const SCREEN_OPENING = Object.freeze({ width: 0.174, height: 0.0996, radius: 0.004, y: 0.0465 });
/** Matte printed plate under the housing (canvas only); its square top hides under the housing. */
const PLATE = Object.freeze({ left: -0.101, right: 0.101, bottom: -0.1015, top: 0, radius: 0.012 });
/** Titanium screws, painted: the ring and head radii are canvas units. */
const SCREWS = Object.freeze([[-0.112, 0.085], [0.112, 0.085], [-0.090, -0.091], [0.090, -0.091]]);

// Legends sit this far off a button's outer edge (inside: towards the
// screen; outside: row A, away from the centre).
const LEGEND_GAP = 0.0022;
const OUTER_LEGEND_GAP = 0.0035;
/** Half of Arial's cap height (0.716 em): baseline offset that centres the caps on an anchor. */
const CAP_CENTRE = 0.358;

const PULL = Object.freeze({ travel: 0.009, attack: 0.045, hold: 0.09, release: 0.2 });
/** One detent click takes about three frames at 60 Hz. */
const CLICK_TIME = 0.05;
/** rig.wet above this turns MODE two detents towards harvest. */
const WET_MODE = 0.3;
const NO_TELEMETRY = Object.freeze({});

/**
 * The "PDK-26" steering wheel in its own rotating frame. Five draws:
 *
 * | Mesh                   | Kind      | renderOrder | Holds                                          |
 * |------------------------|-----------|-------------|------------------------------------------------|
 * | cockpit-wheel-body     | carbon    | 100         | shift paddles, rolled shell                    |
 * | cockpit-wheel-grips    | rubber    | 103         | lofted grips with heels, thumb rests           |
 * | cockpit-carbon-panel   | map panel | 103.25      | printed face: twill lacquer, matte plate,      |
 * |                        |           |             | legends, scales, screws, contact shadows       |
 * | cockpit-wheel-alloy    | alloy     | 103.5       | rocker frames, rotaries, bezels, thumb rollers |
 * | cockpit-wheel-controls | controls  | 104         | rocker paddles, pointers, guards, caps,        |
 * |                        |           |             | display housing                                |
 *
 * Depth testing is off in the cockpit, so the renderOrder column is the
 * painter's order, and inside each merge parts are pushed back to front and
 * bottom to top (raised parts project down the face). The face paints after
 * the grips: their heels curl round behind its lower corners, while their
 * front, which is nearer than the face, projects outside its outline. The
 * driver's fingers (cockpitHands, 102.5) paint between shell and grips, the
 * gloves and the arms (106, 106.15) after the whole wheel.
 * Vertex colours carry albedo x occlusion only; light comes from the
 * materials. The caller parents `object` to the steering group that the
 * camera rotates, and calls update() every frame.
 *
 * `object` is a THREE.Group: keep its renderOrder 0. three.js sorts a Group's
 * whole subtree by the Group's renderOrder before each mesh's own, so one
 * value here would move the whole wheel past the gloves.
 *
 * @param {{
 *   lowPower?: boolean,
 *   materials?: import('./cockpitMaterials.js').CockpitMaterials,
 *   panelTier?: 'wide'|'compact',
 * }} [options] Without materials the wheel owns a private set. panelTier
 *   follows the device class, never lowPower: 'wide' prints the face at
 *   1024x720 with every legend, 'compact' at 512x360 with the essentials.
 * @returns {{
 *   object: THREE.Group,
 *   update: (telemetry?: import('./cockpit.js').CockpitTelemetry|null, dt?: number) => void,
 *   dispose: () => void,
 * }}
 */
export function createCockpitWheel({ lowPower = false, materials, panelTier = 'wide' } = {}) {
    const object = new THREE.Group();
    object.name = 'cockpit-wheel-assembly';
    const privateMaterials = materials ? null : createCockpitMaterials({ lowPower });
    const surfaces = materials ?? privateMaterials;
    const resources = new Set();
    const own = resource => { resources.add(resource); return resource; };
    const detail = lowPower ? LOW_DETAIL : DETAIL;
    const tier = panelTier === 'compact' ? 'compact' : 'wide';
    const body = partList();
    const grips = partList();
    const alloy = partList();
    const controls = partList();
    let disposed = false;

    // Paddles sit behind the shell; only what reaches past the grips shows.
    // A merge paints in push order, so they go before the shell (pushed
    // after it they would cover its rolled side edge), and each side's tip
    // and blade stay contiguous for the pull. The tip goes first: its inboard
    // end wall faces the eye from inside the blade's bevel, so painted after
    // the blade it would stripe the blade's face along the joint.
    const behindShell = (i, p) => 1 - 0.35 * (1 - smoothstep(0.16, 0.175, Math.abs(p.x)));
    const paddleRanges = [-1, 1].map(side => span(
        body.push(shade(paddle(SHIFT_TIP, side, SHIFT_PADDLE_Z, detail), paint('paddleTip'))),
        body.push(shade(paddle(SHIFT_BLADE, side, SHIFT_PADDLE_Z, detail), paint('paddle'), { occlusion: behindShell })),
    ));
    const outline = wheelShape();
    // Grips wrap the shell's sides, so its edge darkens where they meet.
    body.push(shade(slab(outline, 0.025, {
        bevel: detail.bevel, size: 0.007, offset: -0.003, thickness: 0.006, curve: detail.curve,
    }), paint('body'), { occlusion: (i, p) => 1 - 0.3 * smoothstep(0.158, 0.18, Math.abs(p.x)) }));

    for (const side of [-1, 1]) {
        grips.push(shade(gripLoft(side, detail), paint('grip'), {
            // Contact with the shell: the inner edge behind the face plane.
            occlusion: (i, p) => 1 - 0.35 * (1 - smoothstep(0.176, 0.197, Math.abs(p.x)))
                * (1 - smoothstep(0.018, 0.034, p.z)),
        }));
        const [x, y, z] = GRIP_ENVELOPE.thumbRest;
        const rest = new THREE.SphereGeometry(1, detail.restSegments, detail.restRings)
            .scale(...THUMB_REST_RADII).translate(side * x, y, z);
        grips.push(shade(rest, paint('thumbRest'), {
            occlusion: (i, p) => 1 - 0.3 * (1 - smoothstep(0.036, 0.05, p.z)),
        }));
    }

    // Alloy, bottom of the face to top: rocker frames, rotaries, row A
    // bezels, column bezels, rollers.
    for (const { x } of ROCKERS) {
        const [width, height, radius] = ROCKER.frame;
        alloy.push(shade(slab(roundedRect(width, height, radius, x, ROCKER.y), 0.0012, {
            bevel: 1, size: 0.0005, thickness: 0.0005, curve: 2,
        }).translate(0, 0, FACE_Z), paint('buttonBezel'), { occlusion: (i, p) => (p.z < FACE_Z ? 0.8 : 1) }));
    }
    const knobRanges = ROTARIES.map(({ x, knob }) => {
        alloy.push(shade(lathe(ROTARY.ring, detail.ringSegments, x, ROTARY.y), paint('rotaryBezel'), {
            occlusion: (i, p) => (Math.hypot(p.x - x, p.y - ROTARY.y) < 0.0188 ? 0.6 : p.z < 0.032 ? 0.8 : 1),
        }));
        if (detail.knurlSegments > 0) {
            // Knurled skirt with flat facet normals, then a domed top.
            return span(
                alloy.push(shade(knurledBand(ROTARY.knobRadius, 0.033, 0.0435, detail.knurlSegments, x, ROTARY.y),
                    paint(knob), { occlusion: (i, p) => 0.62 + 0.28 * smoothstep(0.034, 0.0425, p.z) })),
                alloy.push(shade(lathe(ROTARY.knobTop, detail.knobSegments, x, ROTARY.y), paint(knob))),
            );
        }
        return alloy.push(shade(lathe(ROTARY.knobLow, detail.knobSegments, x, ROTARY.y), paint(knob), {
            occlusion: (i, p) => 0.7 + 0.3 * smoothstep(0.034, 0.0435, p.z),
        }));
    });
    const bezel = paint('buttonBezel');
    const well = paint('buttonWell');
    for (const entry of BUTTON_PUSH_ORDER) {
        const kind = BUTTON_KINDS[entry.kind];
        const radius = p => Math.hypot(p.x - entry.x, p.y - entry.y);
        alloy.push(shade(lathe(profileFor(kind.bezel, 1, lowPower), buttonSegments(kind, detail), entry.x, entry.y),
            (i, p) => (radius(p) > kind.well ? bezel : well),
            { occlusion: (i, p) => (radius(p) < kind.well ? 0.6 : p.z < 0.032 ? 0.8 : 1) }));
    }
    for (const [x, colorKey] of ROLLERS) {
        alloy.push(shade(thumbRoller(x, detail.rollerFacets, !lowPower), paint(colorKey), {
            occlusion: (i, p) => 0.7 + 0.3 * smoothstep(FACE_Z, FACE_Z + 0.003, p.z),
        }));
    }

    // Controls, bottom to top: rocker paddles, pointers and the MULTI dot,
    // row A (each cap sorted with its guard), column caps, and the housing
    // last: its projection falls over row A, never over the columns.
    for (const { x } of ROCKERS) {
        controls.push(shade(rockerPaddle(x), paint('rocker'), {
            occlusion: (i, p) => 0.7 + 0.3 * smoothstep(ROCKER.paddleBack, ROCKER.paddleBack + 0.002, p.z),
        }));
    }
    const pointerRanges = ROTARIES.map(({ x, pointer, dot }) => {
        const range = controls.push(shade(new THREE.PlaneGeometry(detail.pointerWidth, ROTARY.pointerLength)
            .translate(x, ROTARY.y + ROTARY.pointerOffset, ROTARY.pointerZ), paint(pointer)));
        if (dot) {
            controls.push(shade(new THREE.CircleGeometry(ROTARY.dotRadius, 12).translate(x, ROTARY.y, ROTARY.dotZ),
                paint('multiDot')));
        }
        return range;
    });
    for (const entry of BUTTON_PUSH_ORDER) {
        const kind = BUTTON_KINDS[entry.kind];
        const base = kind.top[0][1];
        const capColor = paint(entry.color);
        // Phones bake a glint on the cap's upper shoulder: 35% towards buttonGlint.
        const glint = detail.bakedGlints ? mixHex(capColor, paint('buttonGlint'), 0.35) : capColor;
        const cap = shade(lathe(profileFor(kind.top, 2, lowPower), buttonSegments(kind, detail), entry.x, entry.y),
            (i, p) => (p.z >= 0.0415 && p.y - entry.y > 0.35 * kind.cap ? glint : capColor),
            { occlusion: (i, p) => 0.55 + 0.45 * smoothstep(base + 0.0013, base + 0.0073, p.z) });
        if (!kind.guard || !detail.guards) {
            controls.push(cap);
            continue;
        }
        // A guard's rim overhangs its cap's skirt while the cap's lower edge
        // overhangs the guard's lower inner wall: neither order of the two
        // parts paints right, so they are depth-sorted as one.
        const guard = shade(lathe(kind.guard, buttonSegments(kind, detail), entry.x, entry.y), paint('guardRing'), {
            occlusion: (i, p) => 0.65 + 0.35 * smoothstep(FACE_Z, 0.04, p.z),
        });
        const guarded = mergeGeometries([cap, guard], false);
        cap.dispose();
        guard.dispose();
        controls.push(depthSorted(guarded));
    }
    // The raised housing frames the telemetry screen (cockpitDisplay) and
    // leaves a margin under its plane at z 0.047.
    const housing = roundedRect(HOUSING.width, HOUSING.height, HOUSING.radius, 0, HOUSING.y);
    housing.holes.push(roundedRect(SCREEN_OPENING.width, SCREEN_OPENING.height, SCREEN_OPENING.radius, 0, SCREEN_OPENING.y));
    controls.push(shade(slab(housing, 0.0115, {
        bevel: detail.housingBevel, size: 0.0016, thickness: 0.0016, curve: detail.housingCurve,
    }).translate(0, 0, FACE_Z + 0.0016), paint('screenBezel'), {
        occlusion: (i, p) => 0.72 + 0.28 * smoothstep(FACE_Z + 0.001, FACE_Z + 0.006, p.z),
    }));

    const bodyMesh = addMerged('cockpit-wheel-body', body.geometries, surfaces.get('carbon'), 100);
    // The woven carbon's UVs are metres (ExtrudeGeometry's world UVs), offset
    // like the face's from PANEL_BOUNDS' corner: the weave runs on where the
    // shell shows through the face's thumb-rest notches.
    const bodyUv = bodyMesh.geometry.attributes.uv;
    for (let i = 0; i < bodyUv.count; i++) {
        bodyUv.setXY(i, bodyUv.getX(i) - PANEL_BOUNDS.left, bodyUv.getY(i) - PANEL_BOUNDS.bottom);
    }
    addMerged('cockpit-wheel-grips', grips.geometries, surfaces.get('rubber'), 103);
    const alloyMesh = addMerged('cockpit-wheel-alloy', alloy.geometries, surfaces.get('alloy'), 103.5);
    const controlsMesh = addMerged('cockpit-wheel-controls', controls.geometries, surfaces.get('controls'), 104);

    for (const key of PANEL_PAINT) {
        if (PALETTE.panel[key] === undefined) throw new Error(`Cockpit wheel: PALETTE.panel.${key} is missing`);
    }
    const texelsPerBase = PANEL_TIERS[tier];
    const panelCanvas = makeCanvas(PANEL_BASE.width * texelsPerBase, PANEL_BASE.height * texelsPerBase);
    if (panelCanvas) drawPanel(panelCanvas.context, texelsPerBase, { tier, paintGuards: !detail.guards });
    const panelTexture = own(textureFromCanvas(panelCanvas?.canvas, PALETTE.panel.fallback, true));
    panelTexture.name = 'cockpit-carbon-panel';
    // Same outline subdivision as the shell, so the printed face and the
    // rolled edge meet without steps at the corners; only the thumb-rest
    // notches differ (FACE_OUTLINE).
    const face = own(new THREE.ShapeGeometry(pathShape(FACE_OUTLINE), detail.curve));
    const positions = face.attributes.position;
    const uv = face.attributes.uv;
    for (let i = 0; i < positions.count; i++) {
        uv.setXY(i,
            (positions.getX(i) - PANEL_BOUNDS.left) / (PANEL_BOUNDS.right - PANEL_BOUNDS.left),
            (positions.getY(i) - PANEL_BOUNDS.bottom) / (PANEL_BOUNDS.top - PANEL_BOUNDS.bottom));
    }
    face.computeBoundingSphere();
    // The canvas alpha is the material mask (drawPanel): lacquer or matte plate.
    const faceMesh = new THREE.Mesh(face, surfaces.map('panel', panelTexture, { mask: true }));
    faceMesh.name = 'cockpit-carbon-panel';
    faceMesh.position.z = FACE_Z + 0.0002;
    faceMesh.renderOrder = 103.25;
    faceMesh.frustumCulled = false;
    object.add(faceMesh);

    // Moving parts: vertex ranges of the merges, rewritten only while they move.
    const pulls = paddleRanges.map(range => ({ ...zSlide(bodyMesh.geometry, range), from: 0, time: Infinity }));
    // Bound rotaries: STRAT follows the gearbox mode, MODE the weather.
    const clicks = [0, 2].map(index => ({
        parts: [
            spin(alloyMesh.geometry, knobRanges[index], ROTARIES[index].x, ROTARY.y),
            spin(controlsMesh.geometry, pointerRanges[index], ROTARIES[index].x, ROTARY.y),
        ],
        stepAngle: THREE.MathUtils.degToRad(ROTARY.sweep / (ROTARIES[index].detents - 1)),
        detent: 0, from: 0, goal: 0, time: Infinity,
    }));
    const strategy = clicks[0];
    let lastGear = 0;
    let primed = false;

    function addMerged(name, parts, material, renderOrder) {
        const geometry = mergeGeometries(parts, false);
        for (const part of parts) part.dispose();
        if (!geometry) throw new Error(`Cockpit wheel: ${name} parts do not share one vertex layout`);
        own(geometry);
        geometry.computeBoundingSphere();
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = name;
        mesh.renderOrder = renderOrder;
        mesh.frustumCulled = false;
        object.add(mesh);
        return mesh;
    }

    /**
     * Once per frame (cockpit.update). The shift paddle on the side of every
     * gear change pulls back 5 mm and springs out (upshift right, downshift
     * left, the automatic box's too); STRAT clicks one detent for the manual
     * box and MODE two towards harvest in the wet. A jump of more than one
     * gear resyncs without a pull or a click. Only the moved vertex ranges
     * upload.
     *
     * With `actions` (cockpitActions.js outputs, living cockpit X21) the
     * paddles follow actions.paddle ([0] left, [1] right, 0..1 of PULL.travel)
     * instead: the same envelope as the finger that pulls them, started by
     * Game's guarded shift latch rather than by this gear diff. Without it
     * (no event feed) the wheel keeps its own trigger above.
     * Allocation-free at rest. A moving paddle allocates ~0.25 KB a frame on
     * either path (setSlide's addUpdateRange record and the ranges array the
     * renderer empties after each upload; cockpit-actions-selftest measures
     * it), for ≤200 ms a shift: plan X21's documented exception.
     * Garbage telemetry changes nothing.
     *
     * @param {import('./cockpit.js').CockpitTelemetry|null} [telemetry]
     * @param {number} [dt]
     * @param {{paddle: ArrayLike<number>}|null} [actions]
     */
    function update(telemetry, dt = 1 / 60, actions = null) {
        if (disposed) return;
        const frame = telemetry ?? NO_TELEMETRY;
        const step = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.25) : 0;
        const paddles = actions !== null && typeof actions === 'object' && actions.paddle?.length >= 2 ? actions.paddle : null;

        // Reverse is engaged by a button, not a paddle (as drivetrain counts shifts).
        const gear = frame.gear;
        if (Number.isInteger(gear) && gear >= 1) {
            if (lastGear >= 1 && Math.abs(gear - lastGear) === 1) {
                if (paddles === null) {
                    const pull = pulls[gear > lastGear ? 1 : 0];
                    pull.from = pull.offset;
                    pull.time = 0;
                }
            } else if (lastGear >= 1 && gear !== lastGear) {
                // A paddle moves one gear: a jump means frames went by
                // unseen (Game.js updates the cockpit only onboard) or
                // another car's drivetrain. Resync: paddles at rest, and
                // the rotaries shown as they now are instead of clicking.
                if (paddles === null) {
                    for (let side = 0; side < 2; side++) {
                        pulls[side].time = Infinity;
                        setSlide(pulls[side], 0);
                    }
                }
                primed = false;
            }
            lastGear = gear;
        }
        for (let side = 0; side < 2; side++) {
            const pull = pulls[side];
            if (paddles !== null) {
                const value = paddles[side];
                const offset = PULL.travel * (value > 0 ? Math.min(value, 1) : 0);
                if (pull.time !== Infinity) pull.time = Infinity;
                // Compared here, not in setSlide: a paddle at rest makes no call
                // (a double passed to a call that is not inlined is boxed).
                if (offset !== pull.offset) setSlide(pull, offset);
                continue;
            }
            if (pull.time === Infinity) continue;
            pull.time += step;
            setSlide(pull, pullOffset(pull.time, pull.from));
            if (pull.time >= PULL.release) pull.time = Infinity;
        }

        const wet = surfaces.lightRig?.wet;
        const wetGoal = Number.isFinite(wet) && wet > WET_MODE ? -2 : 0;
        for (let index = 0; index < 2; index++) {
            const click = clicks[index];
            const goal = click === strategy ? (frame.manual === true ? 1 : 0) : wetGoal;
            if (!primed) {
                // The first frame (and a resync) shows the state as it is, without a click.
                click.detent = goal;
                click.goal = goal;
                click.time = Infinity;
            } else if (goal !== click.goal) {
                // A new goal mid-click starts from where the knob is.
                click.goal = goal;
                click.from = click.detent;
                click.time = 0;
            }
            if (click.time !== Infinity) {
                click.time += step;
                const k = Math.min(1, click.time / CLICK_TIME);
                click.detent = click.from + (click.goal - click.from) * (1 - (1 - k) ** 2);
                if (k >= 1) click.time = Infinity;
            }
            // Detents run clockwise, the maths angle the other way.
            const angle = -click.detent * click.stepAngle;
            setSpin(click.parts[0], angle);
            setSpin(click.parts[1], angle);
        }
        primed = true;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        object.removeFromParent();
        for (const resource of resources) resource.dispose();
        resources.clear();
        privateMaterials?.dispose();
        object.clear();
    }

    return { object, update, dispose };
}

/** Outline of the wheel shell and its printed face, in wheel-local metres. */
export function wheelShape() {
    return pathShape(OUTLINE);
}

/**
 * Outline of one rubber grip as seen from the driver. The lofted grip fills
 * exactly this outline at every height.
 *
 * @param {-1|1} side
 */
export function gripShape(side) {
    return pathShape(GRIP, side);
}

/**
 * One flank of FACE_OUTLINE between its ends, set in under the thumb rest:
 * `side` 1 runs up the right flank, -1 down the left, as OUTLINE does. The
 * points span the dome ellipse's height; outside the notch they lie on the
 * flank itself.
 */
function notchedFlank(side) {
    const { dome: { centre: [cx, cy], radii: [rx, ry] }, clearance, blend, step } = FACE_NOTCH;
    // The hero bezels (BOOST, OT) sit at mirrored x on one height.
    const keepOut = BUTTON_KINDS.hero.outer + clearance;
    const count = Math.ceil(2 * ry / step);
    const points = [];
    for (let k = 0; k <= count; k++) {
        const y = cy - ry + 2 * ry * k / count;
        const flank = flankX(y);
        const t = (y - cy) / ry;
        let x = smoothMin(flank, cx - rx * Math.sqrt(Math.max(0, 1 - t * t)), blend);
        const dy = y - OVERTAKE_BUTTON.y;
        if (Math.abs(dy) < keepOut) x = Math.max(x, OVERTAKE_BUTTON.x + Math.sqrt(keepOut * keepOut - dy * dy));
        points.push(['L', side * Math.min(x, flank), y]);
    }
    return side > 0 ? points : points.reverse();
}

/** x of OUTLINE's right flank at height y. */
function flankX(y) {
    const [x0, y0] = FLANK.bottom;
    const [x1, y1] = FLANK.top;
    return x0 + (x1 - x0) * (y - y0) / (y1 - y0);
}

/** min(a, b) with the corner rounded over k (never above either). */
function smoothMin(a, b, k) {
    const h = THREE.MathUtils.clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
    return b + (a - b) * h - k * h * (1 - h);
}

/** A closed THREE.Shape from M/L/Q commands, x mirrored by `side`. */
function pathShape(commands, side = 1) {
    const shape = new THREE.Shape();
    for (const [op, ...v] of commands) {
        if (op === 'M') {
            shape.moveTo(side * v[0], v[1]);
        } else if (op === 'L') {
            shape.lineTo(side * v[0], v[1]);
        } else {
            shape.quadraticCurveTo(side * v[0], v[1], side * v[2], v[3]);
        }
    }
    shape.closePath();
    return shape;
}

/** Collects one merge's parts and hands out each part's vertex range. */
function partList() {
    const geometries = [];
    let vertices = 0;
    return {
        geometries,
        /** @returns {{start: number, count: number}} */
        push(geometry) {
            const range = { start: vertices, count: geometry.attributes.position.count };
            geometries.push(geometry);
            vertices += range.count;
            return range;
        },
    };
}

/** The range covering consecutive ranges, first to last. */
function span(first, ...rest) {
    const last = rest.length ? rest[rest.length - 1] : first;
    return { start: first.start, count: last.start + last.count - first.start };
}

/** A vertex range that slides along z: its rest depths and current offset. */
function zSlide(geometry, { start, count }) {
    const position = geometry.attributes.position;
    position.setUsage(THREE.DynamicDrawUsage);
    const rest = new Float32Array(count);
    for (let i = 0; i < count; i++) rest[i] = position.array[(start + i) * 3 + 2];
    return { position, start, count, rest, offset: 0 };
}

function setSlide(part, offset) {
    if (offset === part.offset) return;
    part.offset = offset;
    const array = part.position.array;
    for (let i = 0; i < part.count; i++) array[(part.start + i) * 3 + 2] = part.rest[i] + offset;
    part.position.addUpdateRange(part.start * 3, part.count * 3);
    part.position.needsUpdate = true;
}

/** A vertex range that turns about a wheel-local z axis at (x, y): positions and normals at rest. */
function spin(geometry, { start, count }, x, y) {
    const { position, normal } = geometry.attributes;
    position.setUsage(THREE.DynamicDrawUsage);
    normal.setUsage(THREE.DynamicDrawUsage);
    const rest = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
        const k = (start + i) * 3;
        rest[i * 4] = position.array[k] - x;
        rest[i * 4 + 1] = position.array[k + 1] - y;
        rest[i * 4 + 2] = normal.array[k];
        rest[i * 4 + 3] = normal.array[k + 1];
    }
    return { position, normal, start, count, x, y, rest, angle: 0 };
}

function setSpin(part, angle) {
    if (angle === part.angle) return;
    part.angle = angle;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const positions = part.position.array;
    const normals = part.normal.array;
    const rest = part.rest;
    for (let i = 0; i < part.count; i++) {
        const k = (part.start + i) * 3;
        const r = i * 4;
        positions[k] = part.x + rest[r] * cos - rest[r + 1] * sin;
        positions[k + 1] = part.y + rest[r] * sin + rest[r + 1] * cos;
        normals[k] = rest[r + 2] * cos - rest[r + 3] * sin;
        normals[k + 1] = rest[r + 2] * sin + rest[r + 3] * cos;
    }
    part.position.addUpdateRange(part.start * 3, part.count * 3);
    part.position.needsUpdate = true;
    part.normal.addUpdateRange(part.start * 3, part.count * 3);
    part.normal.needsUpdate = true;
}

/** Paddle travel: 45 ms ease-out from where it was, held to 90 ms, eased back by 200 ms. */
function pullOffset(time, from) {
    if (time < PULL.attack) {
        const k = time / PULL.attack;
        return from + (PULL.travel - from) * (1 - (1 - k) ** 2);
    }
    if (time < PULL.hold) return PULL.travel;
    if (time < PULL.release) return PULL.travel * (1 - smoothstep(PULL.hold, PULL.release, time));
    return 0;
}

/** A PALETTE.wheel albedo; a key cockpitMaterials does not define fails loudly. */
function paint(key) {
    const value = PALETTE.wheel[key];
    if (value === undefined) throw new Error(`Cockpit wheel: PALETTE.wheel.${key} is missing`);
    return value;
}

/** sRGB hex `a` moved `t` of the way to `b`, mixed in linear light. */
function mixHex(a, b, t) {
    return new THREE.Color(a).lerp(new THREE.Color(b), t).getHex();
}

function button(x, y, kind, color, legend, { size = 10, compactSize = null, outside = false, maxWidth = null } = {}) {
    return Object.freeze({ x, y, kind, color, legend, size, compactSize, outside, maxWidth });
}

function buttonSegments(kind, detail) {
    return kind.large ? detail.largeButtonSegments : detail.buttonSegments;
}

/** Low power drops one profile point (a bezel's second, a cap's third). */
function profileFor(profile, dropped, lowPower) {
    return lowPower ? profile.filter((point, index) => index !== dropped) : profile;
}

/**
 * One paddle part: a thin bevelled slab behind the shell, mirrored to `side`.
 * ExtrudeGeometry normalises the winding, so the mirrored contour works too.
 */
function paddle(commands, side, z, detail) {
    return slab(pathShape(commands, side), PADDLE_SLAB.depth, {
        bevel: PADDLE_SLAB.bevel, size: PADDLE_SLAB.size, thickness: PADDLE_SLAB.thickness, curve: detail.paddleCurve,
    }).translate(0, 0, z);
}

/**
 * Rocker paddle with a barrel roof: its ends drop roofDrop, sheared from the
 * back so the walls stay upright, and the front normals tilt with the roof's
 * slope. Its cap has vertices only round the outline, so a crisp ridge would
 * not survive the triangulation; the tilted normals carry the same light cue.
 */
function rockerPaddle(x) {
    const [width, height, radius] = ROCKER.paddle;
    const halfHeight = height / 2;
    const { paddleDepth: depth, paddleBevel: bevel, roofDrop } = ROCKER;
    const geometry = slab(roundedRect(width, height, radius, x, ROCKER.y), depth, {
        bevel: 1, size: bevel, thickness: bevel, curve: 2,
        deform: point => {
            const along = (point.y - ROCKER.y) / halfHeight;
            point.z -= roofDrop * along * along * (point.z + bevel) / (depth + 2 * bevel);
        },
    });
    const positions = geometry.attributes.position;
    const normals = geometry.attributes.normal;
    const normal = new THREE.Vector3();
    for (let i = 0; i < positions.count; i++) {
        normal.fromBufferAttribute(normals, i);
        if (normal.z <= 0.3) continue;
        // Surface z = -roofDrop (dy / h)^2: its normal leans 2 roofDrop dy / h^2 towards the end.
        normal.y += 2 * roofDrop * (positions.getY(i) - ROCKER.y) / (halfHeight * halfHeight) * normal.z;
        normal.normalize();
        normals.setXYZ(i, normal.x, normal.y, normal.z);
    }
    return geometry.translate(0, 0, ROCKER.paddleBack + bevel);
}

/**
 * Thumb roller: the visible sector (±60° from the driver) of a cylinder
 * about x, closed by end fans down to its chord on the face. Desktop ridges
 * it with alternating facet radii and flat normals; phones get smooth facets.
 */
function thumbRoller(x, facets, ridged) {
    const { y, radius, groove, halfLength, axisZ, sweep } = ROLLER;
    const positions = [];
    const normals = [];
    const at = k => {
        const angle = -sweep + (2 * sweep * k) / facets;
        const r = ridged && k % 2 === 1 ? groove : radius;
        return [y + r * Math.sin(angle), axisZ + r * Math.cos(angle), Math.sin(angle), Math.cos(angle)];
    };
    const vertex = (px, [py, pz], normal) => {
        positions.push(px, py, pz);
        normals.push(...normal);
    };
    for (let k = 0; k < facets; k++) {
        const a = at(k);
        const b = at(k + 1);
        // Flat facet normal x̂ × tangent, or the smooth radial ones.
        const flat = new THREE.Vector3(0, -(b[1] - a[1]), b[0] - a[0]).normalize().toArray();
        const na = ridged ? flat : [0, a[2], a[3]];
        const nb = ridged ? flat : [0, b[2], b[3]];
        vertex(x - halfLength, a, na);
        vertex(x + halfLength, a, na);
        vertex(x + halfLength, b, nb);
        vertex(x - halfLength, a, na);
        vertex(x + halfLength, b, nb);
        vertex(x - halfLength, b, nb);
    }
    const chord = [y, FACE_Z];
    for (const end of [-1, 1]) {
        const ex = x + end * halfLength;
        for (let k = 0; k < facets; k++) {
            const a = at(k);
            const b = at(k + 1);
            // Wound to face out of each end.
            const [first, second] = end > 0 ? [b, a] : [a, b];
            vertex(ex, chord, [end, 0, 0]);
            vertex(ex, first, [end, 0, 0]);
            vertex(ex, second, [end, 0, 0]);
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    // Merges need one vertex layout; nothing samples these.
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2));
    return geometry;
}

/**
 * Moulded grip: horizontal elliptical sections that span gripShape() at each
 * height, deepest under the palm and closing into rounded tips. Indexed while
 * normals are computed, so the rubber shades as one smooth surface; the
 * section seam sits at the back, out of sight.
 */
function gripLoft(side, detail) {
    const outline = gripShape(1).getPoints(48);
    let bottom = outline[0];
    let top = outline[0];
    for (const point of outline) {
        if (point.y < bottom.y) bottom = point;
        if (point.y > top.y) top = point;
    }
    const rings = detail.gripRings;
    const sides = detail.gripSides;
    const positions = [];
    const uvs = [];
    const indices = [];
    // Deepest under the palm, shallower towards the tips.
    const frontAt = y => GRIP_ENVELOPE.frontZ - 0.01 * ((y - PALM_Y) / 0.11) ** 2;
    const pole = (point, v) => {
        positions.push(side * point.x, point.y, (frontAt(point.y) + GRIP_ENVELOPE.backZ) / 2);
        uvs.push(0.5, v);
    };
    pole(bottom, 0);
    for (let ring = 0; ring < rings; ring++) {
        const v = (ring + 1) / (rings + 1);
        // Rings crowd towards the tips, where the section changes fastest.
        const y = bottom.y + (top.y - bottom.y) * (1 - Math.cos(Math.PI * v)) / 2;
        const [inner, outer] = sliceAt(outline, y);
        const centerX = (inner + outer) / 2;
        const halfWidth = (outer - inner) / 2;
        const front = frontAt(y);
        const halfDepth = Math.min((front - GRIP_ENVELOPE.backZ) / 2, halfWidth * 1.3);
        const centerZ = (front + GRIP_ENVELOPE.backZ) / 2;
        for (let step = 0; step <= sides; step++) {
            const angle = -Math.PI / 2 + (step / sides) * Math.PI * 2;
            positions.push(side * (centerX + halfWidth * Math.cos(angle)), y, centerZ + halfDepth * Math.sin(angle));
            uvs.push(step / sides, v);
        }
    }
    pole(top, 1);
    const ringStart = ring => 1 + ring * (sides + 1);
    const topPole = 1 + rings * (sides + 1);
    // Mirroring x flips the winding; keep front faces outside on both grips.
    const tri = (a, b, c) => (side > 0 ? indices.push(a, b, c) : indices.push(a, c, b));
    for (let step = 0; step < sides; step++) {
        tri(0, ringStart(0) + step, ringStart(0) + step + 1);
        const last = ringStart(rings - 1);
        tri(topPole, last + step + 1, last + step);
    }
    for (let ring = 0; ring < rings - 1; ring++) {
        for (let step = 0; step < sides; step++) {
            const a = ringStart(ring) + step;
            const b = ringStart(ring + 1) + step;
            tri(a, b, a + 1);
            tri(a + 1, b, b + 1);
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

/** [min, max] x where the closed outline crosses height y. */
function sliceAt(points, y) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        if ((a.y - y) * (b.y - y) > 0 || a.y === b.y) continue;
        const x = a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
        min = Math.min(min, x);
        max = Math.max(max, x);
    }
    return [min, max];
}

/**
 * Knurled skirt: every other column of a lathe band steps in by 3.5 %, and
 * flat facet normals turn each step into a visible ridge.
 */
function knurledBand(radius, bottom, top, segments, x, y) {
    const band = new THREE.LatheGeometry([new THREE.Vector2(radius, bottom), new THREE.Vector2(radius, top)], segments);
    const positions = band.attributes.position;
    for (let i = 0; i < positions.count; i++) {
        const column = Math.floor(i / 2);
        const scale = column % 2 === 0 ? 1 : 0.965;
        positions.setX(i, positions.getX(i) * scale);
        positions.setZ(i, positions.getZ(i) * scale);
    }
    const faceted = band.toNonIndexed();
    band.dispose();
    faceted.computeVertexNormals();
    return depthSorted(faceted.rotateX(Math.PI / 2).translate(x, y, 0));
}

/**
 * Lathe around the wheel-local z axis at (x, y). Profile points are
 * [radius, z], listed from the outer base towards the axis so the lathe's
 * normals face outwards. Triangles collapsed onto the axis are dropped, and
 * the rest are painter-sorted (depthSorted).
 */
function lathe(profile, segments, x, y) {
    const geometry = new THREE.LatheGeometry(profile.map(([radius, z]) => new THREE.Vector2(radius, z)), segments);
    dropDegenerate(geometry);
    geometry.rotateX(Math.PI / 2).translate(x, y, 0);
    const sorted = depthSorted(geometry.toNonIndexed());
    geometry.dispose();
    return sorted;
}

/**
 * Reorders a non-indexed part's triangles far to near along the eye's view
 * of the wheel (it looks down on the face, so higher is nearer as well as
 * further out). A lathe otherwise paints slice by slice, and a well painted
 * after the lip that overhangs it shows through the lip.
 */
function depthSorted(geometry) {
    const positions = geometry.attributes.position.array;
    const triangles = positions.length / 9;
    const order = Array.from({ length: triangles }, (value, index) => index);
    const key = new Float64Array(triangles);
    for (let t = 0; t < triangles; t++) {
        const k = t * 9;
        key[t] = positions[k + 2] + positions[k + 5] + positions[k + 8]
            + VIEW_SLOPE * (positions[k + 1] + positions[k + 4] + positions[k + 7]);
    }
    order.sort((a, b) => key[a] - key[b]);
    for (const attribute of Object.values(geometry.attributes)) {
        const size = attribute.itemSize * 3;
        const source = attribute.array.slice();
        order.forEach((from, to) => attribute.array.set(source.subarray(from * size, from * size + size), to * size));
    }
    return geometry;
}

function dropDegenerate(geometry) {
    const positions = geometry.attributes.position;
    const index = geometry.index.array;
    const kept = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < index.length; i += 3) {
        a.fromBufferAttribute(positions, index[i]);
        b.fromBufferAttribute(positions, index[i + 1]).sub(a);
        c.fromBufferAttribute(positions, index[i + 2]).sub(a);
        if (b.cross(c).lengthSq() > 1e-18) kept.push(index[i], index[i + 1], index[i + 2]);
    }
    geometry.setIndex(kept);
}

/**
 * Bevelled extrusion with rolled edges. ExtrudeGeometry gives every bevel
 * facet a flat normal; creasing smooths facets that meet under CREASE.
 * toCreasedNormals hashes positions into 0.01-unit cells, which would weld
 * distinct millimetre vertices at wheel scale, so it runs in millimetres.
 * `deform` reshapes each vertex (metres, extrusion space: z 0 is the
 * back of the straight wall) before the normals are made.
 */
function slab(shape, depth, { bevel, size, offset = 0, thickness, curve, deform = null }) {
    const extruded = new THREE.ExtrudeGeometry(shape, {
        depth, steps: 1, bevelEnabled: true, bevelSegments: bevel,
        bevelSize: size, bevelOffset: offset, bevelThickness: thickness, curveSegments: curve,
    });
    if (deform) {
        const positions = extruded.attributes.position;
        const point = new THREE.Vector3();
        for (let i = 0; i < positions.count; i++) {
            deform(point.fromBufferAttribute(positions, i));
            positions.setXYZ(i, point.x, point.y, point.z);
        }
    }
    extruded.scale(1000, 1000, 1000);
    const creased = toCreasedNormals(extruded, CREASE);
    if (creased !== extruded) extruded.dispose();
    return creased.scale(0.001, 0.001, 0.001);
}

/** Counter-clockwise rounded rectangle centred on (x, y). */
function roundedRect(width, height, radius, x = 0, y = 0) {
    const left = x - width / 2;
    const bottom = y - height / 2;
    const right = left + width;
    const top = bottom + height;
    const shape = new THREE.Shape();
    shape.moveTo(left + radius, bottom);
    shape.lineTo(right - radius, bottom);
    shape.quadraticCurveTo(right, bottom, right, bottom + radius);
    shape.lineTo(right, top - radius);
    shape.quadraticCurveTo(right, top, right - radius, top);
    shape.lineTo(left + radius, top);
    shape.quadraticCurveTo(left, top, left, top - radius);
    shape.lineTo(left, bottom + radius);
    shape.quadraticCurveTo(left, bottom, left + radius, bottom);
    return shape;
}

function smoothstep(edge0, edge1, value) {
    const t = THREE.MathUtils.clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

// ── Printed face ───────────────────────────────────────────────────────────

/** Canvas layout units; the texture is this times the tier's texels per unit. 512:360 like PANEL_BOUNDS. */
const PANEL_BASE = Object.freeze({ width: 512, height: 360 });
const PX_PER_METRE = PANEL_BASE.width / (PANEL_BOUNDS.right - PANEL_BOUNDS.left);
const panelX = x => (x - PANEL_BOUNDS.left) * PX_PER_METRE;
const panelY = y => (PANEL_BOUNDS.top - y) * PX_PER_METRE;
const metresToPx = metres => metres * PX_PER_METRE;
/** PALETTE.panel styles the face prints with (checked at creation, canvas or not). */
const PANEL_PAINT = Object.freeze([
    'base', 'label', 'logo', 'rotaryScale', 'edgeHighlight', 'plate', 'slot', 'screwHead', 'screwEdge',
    'screwSocket', 'guardPaint', 'tape', 'tapeInk', 'brandDot', 'modeArc', 'tickOnArc',
]);
/** The dark trim line runs this far inside the outline, 2 units wide. */
const TRIM_INSET = metresToPx(0.005);
/** Canvas units of the painted screws, wordmark and tape. */
const SCREW = Object.freeze({ head: 4.5, ring: 6.5, socket: 1.8 });
const WORDMARK = Object.freeze({ text: 'Падок', x: -0.082, baseline: -0.1105, size: 13, dotRadius: 2, dotGap: 2.2 });
const TAPE = Object.freeze({ x: 0.080, y: -0.1085, width: 36, height: 12, tilt: THREE.MathUtils.degToRad(3), text: 'BB 57' });

/**
 * Every legend printed on the face. compactSize null: 'wide' tier only.
 *
 * @type {ReadonlyArray<{text: string, x: number, y: number, align: CanvasTextAlign, size: number, compactSize: number|null, maxWidth: number|null}>}
 */
const LEGENDS = Object.freeze([
    ...BUTTONS.map(entry => {
        const side = Math.sign(entry.x);
        const outer = BUTTON_KINDS[entry.kind].outer;
        const x = entry.outside ? entry.x + side * (outer + OUTER_LEGEND_GAP) : entry.x - side * (outer + LEGEND_GAP);
        const align = (entry.outside ? side > 0 : side < 0) ? 'left' : 'right';
        return { text: entry.legend, x, y: entry.y, align, size: entry.size, compactSize: entry.compactSize, maxWidth: entry.maxWidth };
    }),
    ...ROTARIES.map(({ x, legend }) => ({ text: legend, x, y: ROTARY.legendY, align: 'center', size: 10, compactSize: null, maxWidth: null })),
    ...ROCKERS.flatMap(({ x, legend, marks }) => {
        const side = Math.sign(x);
        const anchor = rockerLegendX(x);
        const align = side < 0 ? 'left' : 'right';
        const legendAt = (text, y) => ({ text, x: anchor, y, align, size: 10, compactSize: null, maxWidth: null });
        return [legendAt(legend, ROCKER.y), ...(marks
            ? [legendAt(marks[0], ROCKER.y + ROCKER.markOffset), legendAt(marks[1], ROCKER.y - ROCKER.markOffset)]
            : [])];
    }),
].map(Object.freeze));

/** Legends inside a rocker's frame, towards the centre. */
function rockerLegendX(x) {
    return x - Math.sign(x) * (ROCKER.frame[0] / 2 + LEGEND_GAP);
}

/**
 * Albedo and material mask of the face. The weave, its lacquer and sheen
 * come from the lit panel material (cockpitLighting's twill); none is
 * painted here. Alpha is the mask: 1 lacquered twill, 0.5 the matte printed
 * plate (0.5, not 0: the canvas stores premultiplied colour, and at half
 * alpha the upload's un-premultiply costs at most 2/255). Every line is at
 * least 2 units wide, so at least 2 texels on both tiers.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} texelsPerBase
 * @param {{tier: 'wide'|'compact', paintGuards: boolean}} options
 */
function drawPanel(ctx, texelsPerBase, { tier, paintGuards }) {
    const colors = PALETTE.panel;
    const wide = tier === 'wide';
    const { width, height } = PANEL_BASE;
    ctx.save();
    ctx.scale(texelsPerBase, texelsPerBase);
    ctx.fillStyle = colors.base;
    ctx.fillRect(0, 0, width, height);

    // Trim line 5 mm inside the face's edge (round the thumb-rest notches
    // too), before any shading so it never repaints a gradient; the LED tray
    // covers it across the top middle.
    ctx.save();
    traceOutline(ctx, FACE_OUTLINE);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * (TRIM_INSET + 2);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.stroke();
    ctx.lineWidth = 2 * TRIM_INSET;
    ctx.strokeStyle = colors.base;
    ctx.stroke();
    ctx.restore();

    // The grips shade the face where they wrap its sides.
    for (const side of [-1, 1]) {
        const inner = panelX(side * 0.160);
        const edge = panelX(side * 0.179);
        const gradient = ctx.createLinearGradient(inner, 0, edge, 0);
        gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
        ctx.fillStyle = gradient;
        ctx.fillRect(Math.min(inner, edge), 0, Math.abs(edge - inner), height);
    }

    // The matte plate, tucked under the housing, with a 2-unit bevel: lit
    // from the top left, shaded to the bottom right.
    const plate = plateRect();
    ctx.fillStyle = colors.plate;
    tracePlate(ctx);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = colors.edgeHighlight;
    ctx.beginPath();
    ctx.moveTo(plate.left + 1, plate.top);
    ctx.lineTo(plate.left + 1, plate.bottom - plate.radius);
    ctx.arc(plate.left + plate.radius, plate.bottom - plate.radius, plate.radius - 1, Math.PI, Math.PI / 2, true);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.moveTo(plate.right - 1, plate.top);
    ctx.lineTo(plate.right - 1, plate.bottom - plate.radius);
    ctx.arc(plate.right - plate.radius, plate.bottom - plate.radius, plate.radius - 1, 0, Math.PI / 2);
    ctx.lineTo(plate.left + plate.radius, plate.bottom - 1);
    ctx.stroke();

    // Slots the thumb rollers turn in, with a lit lower lip.
    const [slotWidth, slotHeight] = ROLLER.slot.map(metresToPx);
    for (const [x] of ROLLERS) {
        const left = panelX(x) - slotWidth / 2;
        const top = panelY(ROLLER.y) - slotHeight / 2;
        ctx.fillStyle = colors.slot;
        fillRoundedRect(ctx, left, top, slotWidth, slotHeight, 3);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.fillRect(left + 3, top + slotHeight - 2, slotWidth - 6, 2);
    }

    // Soft contact shadows around the display housing, the shift-light strip
    // (cockpitDisplay) and the rocker frames: stacked 1 mm steps instead of
    // shadowBlur, identical in every browser.
    const { strip } = DISPLAY_LIGHTS;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.075)';
    for (let step = 7; step >= 0; step--) {
        const grow = step * 0.001;
        const w = HOUSING.width + grow * 2;
        const h = HOUSING.height + grow * 2;
        fillRoundedRect(ctx, panelX(-w / 2), panelY(HOUSING.y + h / 2), metresToPx(w), metresToPx(h),
            metresToPx(HOUSING.radius + grow));
        const reach = grow * 0.6;
        fillRoundedRect(ctx, panelX(-strip.halfWidth - reach), panelY(strip.top + reach),
            metresToPx((strip.halfWidth + reach) * 2), metresToPx(strip.top - strip.bottom + reach * 2),
            metresToPx(strip.chamfer + reach));
    }
    const [frameWidth, frameHeight, frameRadius] = ROCKER.frame;
    for (let step = 4; step >= 0; step--) {
        const grow = step * 0.001;
        for (const { x } of ROCKERS) {
            fillRoundedRect(ctx, panelX(x - frameWidth / 2 - grow), panelY(ROCKER.y + frameHeight / 2 + grow),
                metresToPx(frameWidth + grow * 2), metresToPx(frameHeight + grow * 2), metresToPx(frameRadius + grow));
        }
    }
    for (const entry of BUTTONS) contactShadow(ctx, entry.x, entry.y, BUTTON_KINDS[entry.kind].outer, 0.006, 0.45);
    for (const { x } of ROTARIES) contactShadow(ctx, x, ROTARY.y, ROTARY.bezelRadius, 0.007, 0.45);

    // Engraved rotary scales: ticks from 225° clockwise to -45°; MODE sits
    // on a green-to-red arc with dark ticks. Canvas angles run clockwise.
    const tickInner = metresToPx(ROTARY.tickInner);
    const tickOuter = metresToPx(ROTARY.tickOuter);
    const degrees = THREE.MathUtils.degToRad;
    for (const { x, detents, arc } of ROTARIES) {
        const cx = panelX(x);
        const cy = panelY(ROTARY.y);
        if (arc) {
            const segments = 30;
            const sector = ROTARY.sweep / segments;
            for (let k = 0; k < segments; k++) {
                const from = ROTARY.sweepStart - k * sector;
                // Overlap each sector a little: abutting antialiased edges leave hairlines.
                const to = from - sector - (k < segments - 1 ? 0.5 : 0);
                ctx.fillStyle = arcColor(colors.modeArc, (k + 0.5) / segments);
                ctx.beginPath();
                ctx.arc(cx, cy, tickOuter, -degrees(from), -degrees(to));
                ctx.arc(cx, cy, tickInner, -degrees(to), -degrees(from), true);
                ctx.closePath();
                ctx.fill();
            }
        }
        ctx.strokeStyle = arc ? colors.tickOnArc : colors.rotaryScale;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let k = 0; k < detents; k++) {
            const angle = degrees(ROTARY.sweepStart - k * ROTARY.sweep / (detents - 1));
            ctx.moveTo(cx + Math.cos(angle) * tickInner, cy - Math.sin(angle) * tickInner);
            ctx.lineTo(cx + Math.cos(angle) * tickOuter, cy - Math.sin(angle) * tickOuter);
        }
        ctx.stroke();
    }

    // Phones paint the guards of N and PL instead of modelling them.
    if (paintGuards) {
        for (const entry of BUTTONS) {
            const kind = BUTTON_KINDS[entry.kind];
            if (!kind.guard) continue;
            const cx = panelX(entry.x);
            const cy = panelY(entry.y);
            ctx.fillStyle = colors.guardPaint;
            ctx.beginPath();
            ctx.arc(cx, cy, metresToPx(kind.outer), 0, Math.PI * 2);
            ctx.arc(cx, cy, metresToPx(kind.guardInner), 0, Math.PI * 2, true);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(cx, cy, metresToPx(kind.outer) - 1, Math.PI * 1.15, Math.PI * 1.85);
            ctx.stroke();
        }
    }

    // Legends beside the caps, caps-height centred on their anchors.
    ctx.fillStyle = colors.label;
    ctx.textBaseline = 'alphabetic';
    for (const legend of LEGENDS) {
        const size = wide ? legend.size : legend.compactSize;
        if (!size) continue;
        ctx.font = `700 ${size}px Arial, sans-serif`;
        ctx.textAlign = legend.align;
        const x = panelX(legend.x);
        const y = panelY(legend.y) + CAP_CENTRE * size;
        if (legend.maxWidth) {
            ctx.fillText(legend.text, x, y, legend.maxWidth);
        } else {
            ctx.fillText(legend.text, x, y);
        }
    }
    if (wide) {
        // PAGE up and down: 6 x 5 filled triangles, right edge on the legend's.
        const right = panelX(rockerLegendX(ROCKERS[1].x));
        for (const direction of [1, -1]) {
            const cy = panelY(ROCKER.y + direction * ROCKER.markOffset);
            ctx.beginPath();
            ctx.moveTo(right - 6, cy + direction * 2.5);
            ctx.lineTo(right, cy + direction * 2.5);
            ctx.lineTo(right - 3, cy - direction * 2.5);
            ctx.closePath();
            ctx.fill();
        }
    }

    // Titanium screws: a dark countersink, a head lit from the top left and,
    // where the texels allow, a hex socket.
    for (const [x, y] of SCREWS) {
        const cx = panelX(x);
        const cy = panelY(y);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.beginPath();
        ctx.arc(cx, cy, SCREW.ring, 0, Math.PI * 2);
        ctx.arc(cx, cy, SCREW.head, 0, Math.PI * 2, true);
        ctx.fill();
        const gradient = ctx.createRadialGradient(cx - 1.4, cy - 1.4, 0, cx - 1.4, cy - 1.4, SCREW.head * 1.6);
        gradient.addColorStop(0, colors.screwHead);
        gradient.addColorStop(1, colors.screwEdge);
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(cx, cy, SCREW.head, 0, Math.PI * 2);
        ctx.fill();
        if (wide) {
            ctx.fillStyle = colors.screwSocket;
            ctx.beginPath();
            for (let k = 0; k < 6; k++) {
                const angle = Math.PI / 6 + k * Math.PI / 3;
                ctx.lineTo(cx + Math.cos(angle) * SCREW.socket, cy + Math.sin(angle) * SCREW.socket);
            }
            ctx.closePath();
            ctx.fill();
        }
    }

    // Bottom band, on carbon between the plate and the trim line: the
    // wordmark and its red dot centred together, and a brake-bias tape.
    ctx.font = `700 ${WORDMARK.size}px Arial, sans-serif`;
    ctx.textAlign = 'left';
    const wordWidth = ctx.measureText(WORDMARK.text).width;
    const wordLeft = panelX(WORDMARK.x) - (wordWidth + WORDMARK.dotGap + WORDMARK.dotRadius * 2) / 2;
    const baseline = panelY(WORDMARK.baseline);
    ctx.fillStyle = colors.logo;
    ctx.fillText(WORDMARK.text, wordLeft, baseline);
    ctx.fillStyle = colors.brandDot;
    ctx.beginPath();
    ctx.arc(wordLeft + wordWidth + WORDMARK.dotGap + WORDMARK.dotRadius, baseline - WORDMARK.dotRadius,
        WORDMARK.dotRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(panelX(TAPE.x), panelY(TAPE.y));
    ctx.rotate(TAPE.tilt);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(-TAPE.width / 2 + 1, -TAPE.height / 2 + 1.5, TAPE.width, TAPE.height);
    ctx.fillStyle = colors.tape;
    ctx.fillRect(-TAPE.width / 2, -TAPE.height / 2, TAPE.width, TAPE.height);
    if (wide) {
        ctx.font = 'italic 700 10px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = colors.tapeInk;
        ctx.fillText(TAPE.text, 0, CAP_CENTRE * 10);
    }
    ctx.restore();

    // Mask pass, last: the plate (and everything printed on it) to half alpha.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    tracePlate(ctx);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
}

/** The plate in canvas units. */
function plateRect() {
    return {
        left: panelX(PLATE.left), right: panelX(PLATE.right), top: panelY(PLATE.top), bottom: panelY(PLATE.bottom),
        radius: metresToPx(PLATE.radius),
    };
}

/** Plate path: square top corners (under the housing), rounded bottom ones. */
function tracePlate(ctx) {
    const { left, right, top, bottom, radius } = plateRect();
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(right, top);
    ctx.arc(right - radius, bottom - radius, radius, 0, Math.PI / 2);
    ctx.arc(left + radius, bottom - radius, radius, Math.PI / 2, Math.PI);
    ctx.closePath();
}

function traceOutline(ctx, commands) {
    ctx.beginPath();
    for (const [op, ...v] of commands) {
        if (op === 'M') {
            ctx.moveTo(panelX(v[0]), panelY(v[1]));
        } else if (op === 'L') {
            ctx.lineTo(panelX(v[0]), panelY(v[1]));
        } else {
            ctx.quadraticCurveTo(panelX(v[0]), panelY(v[1]), panelX(v[2]), panelY(v[3]));
        }
    }
    ctx.closePath();
}

/** CSS colour `t` (0..1) along evenly spaced '#rrggbb' stops. */
function arcColor(stops, t) {
    const scaled = t * (stops.length - 1);
    const index = Math.min(Math.floor(scaled), stops.length - 2);
    const k = scaled - index;
    const from = parseInt(stops[index].slice(1), 16);
    const to = parseInt(stops[index + 1].slice(1), 16);
    const channel = shift => Math.round(((from >> shift) & 0xff) * (1 - k) + ((to >> shift) & 0xff) * k);
    return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`;
}

function contactShadow(ctx, x, y, radius, reach, alpha) {
    const cx = panelX(x);
    const cy = panelY(y);
    const gradient = ctx.createRadialGradient(cx, cy, metresToPx(radius), cx, cy, metresToPx(radius + reach));
    gradient.addColorStop(0, `rgba(0, 0, 0, ${alpha})`);
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(cx, cy, metresToPx(radius + reach), 0, Math.PI * 2);
    ctx.fill();
}
