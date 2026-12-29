/**
 * The floodlight on a night circuit (step 7 W7, NIGHT 2). On television the
 * asphalt of Bahrain or Jeddah is the brightest thing in the picture, evenly
 * lit, and only what lies behind the walls is dark; ours stood at a fifth of
 * that between the lamps. These gains lift the road, its kerbs, the first
 * metres beside it, the walls, the fences and the cars; the land beyond is
 * terrain.js NIGHT_GROUND_LIT's. The lights themselves stay as they were.
 *
 * Material colours, vertex colours and uniforms only: no program, light or draw
 * on any tier. Visuals v2 off and a session that starts on the rescue tier keep
 * their picture.
 *
 * Photosensitivity. The lamps' pools drift past under the car, so the floor
 * between them rises and they do not: `road · pool` < 1 (a pool on the asphalt
 * adds less light than it did), and on what is striped or jointed (kerbs,
 * walls) `gain · (1 + pool · p)` stays under `1 + p`, p being a pool's light
 * over the floor's at its middle: nothing there gets brighter than it already
 * was under a lamp. At this road a dark patch, a rubbered line or a post's
 * shadow stays under the meter's step of 0.1 in relative luminance; at a road
 * as bright as television's (gain 4.2) they reach it. Something opaque and dark
 * in front of the road (a fence post, a tyre, a manhole) does not: 0.09 to 0.14
 * between the lamps, 0.12 to 0.17 under one. If a street circuit flashes, lower
 * `road` alone, to 2.46 2.3 2.07: a post then makes 0.06 to 0.10.
 *
 * Colours that a shader mixes in as absolute values need the gain themselves:
 * the painted run-off takes it through surfaceShader.js `paintGain`.
 */
export const NIGHT_FLOOD = Object.freeze({
    /** Asphalt and asphalt run-off, linear r g b: white light, where the key alone tints it blue. */
    road: Object.freeze([3.05, 2.85, 2.56]),
    kerb: 1.4,
    /** Concrete and armco beside the road. */
    wall: 1.65,
    /**
     * The catch fence on them, its posts and the masts: galvanised steel under white light, and a middle tone between the
     * lit land and the dark sky, so neither end of a post makes a step.
     */
    fence: 1.8,
    post: 4.5,
    /** The verge at the asphalt's edge, back to 1 where the terrain starts (terrain.js NIGHT_GROUND_LIT lights the rest). */
    edge: 1.6,
    /** The same for the strip of a street circuit between the road and its wall, which was a black ditch there. */
    street: 4,
    /** The direct light on the cars. */
    car: 1.6,
    /** The light of the real floodlights near the car (the pools). */
    pool: 0.2,
    /**
     * What the exposure meter reads more for all this, EV, per camera: the key moves with it, or the camera closes
     * again. The road is about 0.15 of the cockpit's meter; with the chase view's number sky, halo and hands opened.
     */
    keyEV: Object.freeze({ chase: 1, tv: 1, onboard: 0.32 }),
});

/**
 * The night sky, linear, before exposure (weatherSky.js draws it, backdrop.js ends the glow in it): the blue black of a
 * sky over a floodlit place. `horizon` to `zenith` with the sine of the elevation. The Preetham sky of before, its sun 12°
 * under the horizon, came out as a brown grey as bright as the land.
 */
export const NIGHT_SKY = Object.freeze({
    horizon: Object.freeze([0.038, 0.0385, 0.048]),
    zenith: Object.freeze([0.0245, 0.0255, 0.0335]),
    /** What lies under the horizon, for the reflections alone. */
    ground: Object.freeze([0.03, 0.029, 0.03]),
});

/** The night sky's colour (linear) at an elevation of sine `s`. */
export function nightSkyAt(s) {
    return NIGHT_SKY.horizon.map((low, c) => low + (NIGHT_SKY.zenith[c] - low) * Math.min(1, Math.max(0, s)));
}

/** A session without it. */
const DAY = Object.freeze({ road: Object.freeze([1, 1, 1]), kerb: 1, wall: 1, fence: 1, post: 1, edge: 1, street: 1, car: 1, pool: 1, keyEV: Object.freeze({ chase: 0, tv: 0, onboard: 0 }) });

/**
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} on Visuals v2, and not a session that starts on the rescue tier
 * @returns {{road: readonly number[], kerb: number, wall: number, fence: number, post: number, edge: number, street: number, car: number, pool: number, keyEV: {chase: number, tv: number, onboard: number}}}
 */
export function nightFlood(circuit, on) {
    return on && circuit?.atmosphere?.night === true ? NIGHT_FLOOD : DAY;
}
