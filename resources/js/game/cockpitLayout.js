/**
 * The wheel-controls layout contract (living cockpit W0, spec F0.1): where
 * every control of the "PDK-26" wheel sits, in wheel-local metres (+x the
 * driver's right as he looks at the face, +y up, +z towards the driver; the
 * carbon face plane is z 0.031).
 *
 * Pure data at the bottom of the import graph: no imports, no three.js, no
 * side effects. cockpitWheel.js and cockpitDisplay.js keep their own
 * constants and build from those; this module describes what they build, so
 * the display, the hands and the driver-actions code can place things on the
 * wheel without importing the wheel (which would make the modules import
 * each other in a cycle). Where it and wheel-spec-final.md differ, the code
 * is the truth: e.g. the shift blade ends at y 0.0952, not the spec's 0.1136.
 *
 * Drift guard: living-contracts-selftest holds every number here to the
 * wheel's and the display's constants (the wheel's private tables read from
 * its source); cockpit-selftest holds them to the exported constants and to
 * the built geometry (cap apexes, pointers, rockers, rollers, the blades) on
 * both tiers, and THUMB_REACH to the hands' GLOVE_POSE.
 *
 * Buttons have no press animation on PDK-26: `travel` is the cap travel an
 * animation may use. `thumb` names the hand whose thumb can press the cap
 * (none can: OT and BOOST sit ~95 mm from the thumb pivot, beyond
 * THUMB_REACH); `lean` names the hand whose thumb leans towards it instead
 * (a gesture without contact, plan X23). `role` is the live function a
 * button carries, null where it is decorative.
 */

/**
 * @typedef {object} LayoutButton
 * @property {string} id
 * @property {'std'|'hero'|'guarded'} kind   cockpitWheel.js BUTTON_KINDS
 * @property {number} x
 * @property {number} y
 * @property {number} capRadius
 * @property {number} capTopZ   The last point of the cap's lathe profile
 * @property {number} bezel     Outer radius of the bezel (the guard's, for 'guarded')
 * @property {number} travel    Cap travel an animation may use
 * @property {string} hue       PALETTE.wheel key of the cap
 * @property {string} label     The printed legend
 * @property {'radio'|'boost'|'rain'|'overtake'|null} role
 * @property {'left'|'right'|null} thumb  The hand whose thumb can press it
 * @property {'left'|'right'|null} lean   The hand whose thumb leans towards it (no contact)
 */

/**
 * @typedef {object} LayoutRotary
 * @property {string} id
 * @property {number} x
 * @property {number} y
 * @property {number} knobRadius
 * @property {number} detents
 * @property {'manual'|'wet'|null} bound  What turns it (cockpitWheel.js update)
 * @property {number} pointerZ
 */

/**
 * @typedef {object} LayoutClutchPaddle Only for wheels that build one (PDK-26 does not).
 * @property {'left'|'right'} side
 * @property {[number, number, number]} hinge  Finger contact point, wheel-local
 * @property {[number, number, number]} axis
 * @property {number} maxAngle  rad
 * @property {number} lever     m, hinge axis to the finger contact
 * @property {boolean} [stop]   A mechanical stop between it and the gear paddle (FIA C9.2)
 */

const freezeDeep = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) freezeDeep(value[key]);
        Object.freeze(value);
    }
    return value;
};

const button = (id, kind, x, y, hue, label, role = null, lean = null) => {
    const shape = BUTTON_SHAPES[kind];
    return { id, kind, x, y, ...shape, travel: 0.0015, hue, label, role, thumb: null, lean };
};

/** cockpitWheel.js BUTTON_KINDS: cap radius, the top of the cap lathe, the bezel's (or guard's) outer radius. */
const BUTTON_SHAPES = Object.freeze({
    std: Object.freeze({ capRadius: 0.0088, capTopZ: 0.0424, bezel: 0.0125 }),
    hero: Object.freeze({ capRadius: 0.0100, capTopZ: 0.0434, bezel: 0.0155 }),
    guarded: Object.freeze({ capRadius: 0.0104, capTopZ: 0.0433, bezel: 0.0165 }),
});

/** Layout v1: PDK-26 as cockpitWheel.js and cockpitDisplay.js build it. */
export const COCKPIT_LAYOUT = freezeDeep({
    version: 1,
    name: 'PDK-26',
    faceZ: 0.031,
    /** cockpitWheel.js PANEL_BOUNDS: the printed face's rectangle. */
    panel: { left: -0.18, right: 0.18, bottom: -0.127125, top: 0.126 },
    /** cockpitWheel.js HOUSING: the display housing round the screen (its side bezels carry the flag LEDs). */
    housing: { width: 0.202, height: 0.113, y: 0.043 },
    buttons: [
        button('L1', 'std', -0.148, 0.064, 'capRadio', 'RADIO', 'radio'),
        button('L2', 'hero', -0.148, 0.030, 'capBoost', 'BOOST', 'boost', 'left'),
        button('L3', 'std', -0.148, -0.004, 'capSteel', 'DRINK'),
        button('L4', 'std', -0.148, -0.038, 'capRain', 'RAIN', 'rain'),
        button('R1', 'std', 0.148, 0.064, 'capSteel', 'SM'),
        button('R2', 'hero', 0.148, 0.030, 'capOvertake', 'OT', 'overtake', 'right'),
        button('R3', 'std', 0.148, -0.004, 'capGraphite', 'PC'),
        button('R4', 'std', 0.148, -0.038, 'capMark', 'MARK'),
        button('A1', 'guarded', -0.034, -0.034, 'capNeutral', 'N'),
        button('A2', 'guarded', 0.034, -0.034, 'capPitLimiter', 'PL'),
    ],
    /** cockpitWheel.js ROTARIES + ROTARY: STRAT, MULTI, MODE. */
    rotaries: [
        { id: 'K1', x: -0.068, y: -0.066, knobRadius: 0.0175, detents: 11, bound: 'manual', pointerZ: 0.0474 },
        { id: 'K2', x: 0, y: -0.066, knobRadius: 0.0175, detents: 7, bound: null, pointerZ: 0.0474 },
        { id: 'K3', x: 0.068, y: -0.066, knobRadius: 0.0175, detents: 11, bound: 'wet', pointerZ: 0.0474 },
    ],
    /** cockpitWheel.js ROCKERS (BB, PAGE). */
    rockers: [
        { id: 'RK-L', x: -0.148, y: -0.080 },
        { id: 'RK-R', x: 0.148, y: -0.080 },
    ],
    /** cockpitWheel.js ROLLERS: the differential thumb rollers in the shoulders. */
    rollers: [
        { id: 'E1', x: -0.144, y: 0.102 },
        { id: 'E2', x: -0.120, y: 0.102 },
        { id: 'E3', x: 0.120, y: 0.102 },
        { id: 'E4', x: 0.144, y: 0.102 },
    ],
    paddles: {
        /**
         * cockpitWheel.js SHIFT_BLADE (the carbon blade outline), the red
         * tip's outboard x, SHIFT_PADDLE_Z and PULL.travel.
         */
        upshift: {
            side: 'right',
            blade: [[0.110, 0.046], [0.2488, 0.05492], [0.2488, 0.0952], [0.110, 0.100]],
            tipX: 0.262,
            z: -0.0245,
            travelZ: 0.009,
        },
        downshift: { side: 'left', mirrorOf: 'upshift' },
        // PDK-26 builds none (cockpitWheel.js: beside the grips' heels they
        // would stand behind the gloves): the launch clutch is fingers only.
        clutchLeft: null,
        clutchRight: null,
    },
    /** cockpitDisplay.js DISPLAY_LIGHTS.flags: three hue rows per side, top to bottom. */
    flagLeds: { perSide: 3, x: 0.094, ys: [0.0800, 0.0465, 0.0130], z: 0.0462, radius: 0.0045, rows: ['red', 'yellow', 'blue'] },
    /** cockpitDisplay.js DISPLAY_LIGHTS.strip, with DISPLAY_LIGHTS.led as `led`. */
    shiftStrip: {
        halfWidth: 0.0975, bottom: 0.1062, top: 0.1205, chamfer: 0.004, z: 0.0325,
        led: { count: 15, pitch: 0.0128, width: 0.0096, height: 0.0072, chamfer: 0.002, glow: 0.002, y: 0.11335, z: 0.033 },
    },
    /** cockpitDisplay.js DISPLAY_LIGHTS.overtake: the light ring in the OT well. */
    overtakeRing: { x: 0.148, y: 0.030, z: 0.0338, inner: 0.0104, outer: 0.0128, glow: 0.0150, segments: 16 },
    /** cockpitDisplay.js DISPLAY_LIGHTS.rain: the ring round RAIN, desktop only. */
    rainRing: { x: -0.148, y: -0.038, z: 0.034, inner: 0.0090, outer: 0.0106, glow: 0.0122, segments: 16 },
    /** cockpitDisplay.js DISPLAY_SCREEN. */
    screen: { width: 0.170, height: 0.0956, x: 0, y: 0.0465, z: 0.047 },
});

/**
 * Where a thumb can press, for the right hand (the left mirrors x): the thumb
 * pivot, the pad's distance from it in the face plane, and how far it may
 * swing inboard of its rest direction (angle from +x, anticlockwise, at
 * `restDeg`). A press also needs the cap top within `capTopZ`. A thumb lean
 * turns at most `leanMaxDeg` and lifts `liftZ` off the grip. Hand values
 * measured on the v1 glove pose (HANDS owns GLOVE_POSE; cockpit-selftest
 * cross-checks them).
 */
export const THUMB_REACH = freezeDeep({
    right: {
        pivot: [0.222, -0.030, 0.078],
        reach: [0.078, 0.086],
        restDeg: 117.6,
        maxSwingDeg: 30,
        capTopZ: [0.040, 0.047],
        leanMaxDeg: 15,
        liftZ: 0.004,
    },
});

/** FIA C9.2 (clutch paddles): finger travel and the clearance from the gear paddles. */
const CLUTCH_MAX_TRAVEL = 0.080;
const CLUTCH_GEAR_CLEARANCE = 0.050;
const EPSILON = 1e-9;

/**
 * Whether a cap at (x, y, capTopZ) is within `hand`'s thumb reach.
 *
 * @param {{x: number, y: number, capTopZ?: number}} target
 * @param {'left'|'right'} hand
 * @param {typeof THUMB_REACH} [reach]
 * @returns {{inReach: boolean, distance: number, swingDeg: number}}
 */
export function thumbReachOf(target, hand, reach = THUMB_REACH) {
    const { pivot, reach: [near, far], restDeg, maxSwingDeg, capTopZ } = reach.right;
    // Mirror the left hand onto the right one.
    const x = hand === 'left' ? -target.x : target.x;
    const dx = x - pivot[0];
    const dy = target.y - pivot[1];
    const distance = Math.hypot(dx, dy);
    const swingDeg = Math.atan2(dy, dx) * 180 / Math.PI - restDeg;
    const z = target.capTopZ;
    const inReach = distance >= near - EPSILON && distance <= far + EPSILON
        && Math.abs(swingDeg) <= maxSwingDeg + EPSILON
        && (z === undefined || (z >= capTopZ[0] - EPSILON && z <= capTopZ[1] + EPSILON));
    return { inReach, distance, swingDeg };
}

/**
 * Checks a layout against the wheel's physical rules (spec F0.1, plan §4.1).
 *
 * @param {typeof COCKPIT_LAYOUT} layout
 * @param {typeof THUMB_REACH} [reach]
 * @returns {string[]} Problems; [] for a valid layout (PDK-26 included).
 */
export function validateLayout(layout, reach = THUMB_REACH) {
    const problems = [];
    if (!layout || typeof layout !== 'object') return ['layout: not an object'];
    const buttons = Array.isArray(layout.buttons) ? layout.buttons : [];
    const rotaries = Array.isArray(layout.rotaries) ? layout.rotaries : [];
    const rockers = Array.isArray(layout.rockers) ? layout.rockers : [];
    const rollers = Array.isArray(layout.rollers) ? layout.rollers : [];
    if (!buttons.length) problems.push('buttons: none');

    const seen = new Set();
    for (const control of [...buttons, ...rotaries, ...rockers, ...rollers]) {
        if (typeof control?.id !== 'string' || !control.id) {
            problems.push('control without an id');
            continue;
        }
        if (seen.has(control.id)) problems.push(`${control.id}: duplicate id`);
        seen.add(control.id);
    }

    const panel = layout.panel;
    const insidePanel = ({ x, y }) => Number.isFinite(x) && Number.isFinite(y)
        && x >= panel.left && x <= panel.right && y >= panel.bottom && y <= panel.top;
    if (!panel) {
        problems.push('panel: missing bounds');
    } else {
        for (const control of [...buttons, ...rotaries, ...rockers, ...rollers]) {
            if (!insidePanel(control)) problems.push(`${control.id}: centre (${control.x}, ${control.y}) outside the panel`);
        }
    }

    // Bezels and knobs never overlap.
    const discs = [
        ...buttons.map(entry => ({ id: entry.id, x: entry.x, y: entry.y, r: entry.bezel })),
        ...rotaries.map(entry => ({ id: entry.id, x: entry.x, y: entry.y, r: entry.knobRadius })),
    ];
    for (let i = 0; i < discs.length; i++) {
        const a = discs[i];
        if (!(a.r > 0)) problems.push(`${a.id}: no bezel radius`);
        for (let j = i + 1; j < discs.length; j++) {
            const b = discs[j];
            if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r - EPSILON) problems.push(`${a.id} and ${b.id}: bezels overlap`);
        }
    }

    for (const entry of buttons) {
        if (entry.thumb !== null && entry.thumb !== undefined) {
            if (!thumbReachOf(entry, entry.thumb, reach).inReach) problems.push(`${entry.id}: a ${entry.thumb} thumb cannot reach it`);
        }
        if (entry.lean !== null && entry.lean !== undefined) {
            // Within reach it would be a press, not a lean.
            if (thumbReachOf(entry, entry.lean, reach).inReach) problems.push(`${entry.id}: inside the ${entry.lean} thumb's reach, so a lean would press it`);
        }
    }

    // Flag lenses sit in the housing's side bezels: outboard of the screen,
    // inboard of the housing's edge.
    const flags = layout.flagLeds;
    if (flags && layout.screen && layout.housing) {
        const r = flags.radius;
        const inner = layout.screen.width / 2 + r;
        const outer = layout.housing.width / 2 - r;
        if (!(Math.abs(flags.x) >= inner - EPSILON && Math.abs(flags.x) <= outer + EPSILON)) {
            problems.push(`flagLeds: x ${flags.x} is not between the screen (${inner.toFixed(4)}) and the housing edge (${outer.toFixed(4)})`);
        }
        if (!Array.isArray(flags.ys) || flags.ys.length !== flags.perSide) problems.push('flagLeds: one y per lens');
        const housingBottom = layout.housing.y - layout.housing.height / 2;
        const housingTop = layout.housing.y + layout.housing.height / 2;
        for (const y of flags.ys ?? []) {
            if (!(y - r >= housingBottom - EPSILON && y + r <= housingTop + EPSILON)) problems.push(`flagLeds: y ${y} leaves the housing`);
        }
    } else {
        problems.push('flagLeds: missing lenses, screen or housing');
    }

    problems.push(...validateClutches(layout.paddles));
    return problems;
}

/** FIA C9.2, only when the wheel builds clutch paddles. */
function validateClutches(paddles) {
    if (!paddles) return ['paddles: missing'];
    const { clutchLeft: left, clutchRight: right, upshift } = paddles;
    if (!left && !right) return [];
    if (!left || !right) return ['clutch paddles: C9.2 wants a mirror pair'];
    const problems = [];
    const mirrored = Math.abs(left.hinge[0] + right.hinge[0]) < 1e-6
        && Math.abs(left.hinge[1] - right.hinge[1]) < 1e-6
        && Math.abs(left.hinge[2] - right.hinge[2]) < 1e-6
        && Math.abs(left.lever - right.lever) < 1e-9
        && Math.abs(left.maxAngle - right.maxAngle) < 1e-9;
    if (!mirrored) problems.push('clutch paddles: not a mirror pair');
    for (const [name, clutch] of [['clutchLeft', left], ['clutchRight', right]]) {
        const travel = clutch.lever * clutch.maxAngle;
        if (!(travel <= CLUTCH_MAX_TRAVEL + EPSILON)) problems.push(`${name}: ${(travel * 1000).toFixed(1)} mm of finger travel (C9.2: at most 80)`);
        if (clutch.stop === true || !upshift) continue;
        // The gear blade on the clutch's side (the downshift blade mirrors the upshift's).
        const sign = clutch.hinge[0] < 0 ? -1 : 1;
        const blade = upshift.blade.map(([x, y]) => [sign * x, y]);
        const gap = pointToPolygon(clutch.hinge[0], clutch.hinge[1], blade);
        if (gap < CLUTCH_GEAR_CLEARANCE - EPSILON) problems.push(`${name}: ${(gap * 1000).toFixed(1)} mm from the gear paddle and no stop (C9.2: 50)`);
    }
    return problems;
}

/** Distance from (x, y) to a polygon's outline, 0 inside. */
function pointToPolygon(x, y, polygon) {
    let inside = false;
    let best = Infinity;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        const ex = xi - xj;
        const ey = yi - yj;
        const t = Math.max(0, Math.min(1, ((x - xj) * ex + (y - yj) * ey) / (ex * ex + ey * ey)));
        best = Math.min(best, Math.hypot(x - (xj + t * ex), y - (yj + t * ey)));
    }
    return inside ? 0 : best;
}
