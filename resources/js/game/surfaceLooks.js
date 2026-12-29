/**
 * Per-circuit road looks (near-track spec v2, D7): kerb profile, run-off
 * paint, mown verges, astroturf, paving age and street furniture. circuits.js
 * is imported by the sim, so presentation-only look data lives here, keyed by
 * slug, and nothing in it can change a lap time.
 *
 * Every entry is an estimate [E] from onboard stills; missing slugs get the
 * defaults. Colours are linear RGB.
 */

/** Green abrasive run-off paint (spec O3). */
const GREEN = Object.freeze([0.05, 0.16, 0.07]);
/** Blue-grey abrasive band (Bahrain, Yas Marina style). */
const ABRASIVE = Object.freeze([0.1, 0.11, 0.13]);
const RED = Object.freeze([0.3, 0.03, 0.025]);

const DEFAULT_LOOK = Object.freeze({
    /** K1 'ripple' | 'sawtooth' | 'ramp'; K2 ribs (0.15 m pitch, B/H/U). */
    kerb: Object.freeze({ profile: 'ripple', ribbed: false }),
    /** O3 band from `from` to `to` metres past the edge; stripes: diagonal stripe colour or null. */
    runoffPaint: null,
    /** G1: stripe width (m) and view-dependent strength; null = unmown. */
    mown: null,
    /** G2: worn shoulder span past the edge (m); the legacy 0.2–1.4 unless manicured. */
    shoulder: Object.freeze([0.2, 1.4]),
    /** G5 astroturf band past the edge (m), or null. No circuit has it since step 7 W6: the turf lies behind the kerbs at the corners' exits only (nearGround.js). */
    astroturf: null,
    /** A4/A6 surface age 0 (fresh) … 1 (old street asphalt): joints, patches, crack sealing. */
    age: 0.3,
    /** A7 manholes and ghost lane markings (street circuits). */
    furniture: false,
    /** W3 albedo of what stands beside the road (walls, barriers, stands). */
    occluderAlbedo: 0.3,
});

const MANICURED = Object.freeze([0.2, 0.6]);
const MOWN = Object.freeze({ width: 1.8, strength: 0.1 });

/** Overrides by slug (merged over DEFAULT_LOOK). */
const LOOKS = {
    monza: { mown: MOWN, shoulder: MANICURED, age: 0.45 },
    spa: { kerb: { profile: 'sawtooth' }, mown: MOWN, age: 0.4 },
    silverstone: { kerb: { profile: 'sawtooth', ribbed: true }, runoffPaint: { from: 0, to: 3, color: GREEN, stripes: null }, mown: MOWN, shoulder: MANICURED },
    monaco: { kerb: { profile: 'ramp' }, age: 0.8, furniture: true, occluderAlbedo: 0.4 },
    suzuka: { kerb: { profile: 'sawtooth', ribbed: true }, mown: MOWN, shoulder: MANICURED },
    red_bull_ring: { kerb: { ribbed: true }, mown: MOWN, shoulder: MANICURED, age: 0.2 },
    zandvoort: { kerb: { ribbed: true }, age: 0.2 },
    interlagos: { age: 0.6 },
    bahrain: { runoffPaint: { from: 0, to: 3, color: ABRASIVE, stripes: RED }, age: 0.2 },
    jeddah: { kerb: { profile: 'ramp' }, furniture: true, age: 0.1, occluderAlbedo: 0.4 },
    albert_park: { runoffPaint: { from: 0, to: 2.5, color: GREEN, stripes: null }, mown: MOWN, furniture: true, age: 0.5 },
    shanghai: { runoffPaint: { from: 0, to: 3, color: ABRASIVE, stripes: null }, age: 0.3 },
    miami: { runoffPaint: { from: 0, to: 3, color: ABRASIVE, stripes: RED }, furniture: true, age: 0.1 },
    imola: { mown: MOWN, age: 0.5 },
    catalunya: { kerb: { ribbed: true }, mown: MOWN, shoulder: MANICURED },
    villeneuve: { kerb: { profile: 'ramp' }, age: 0.55 },
    hungaroring: { mown: MOWN, age: 0.45 },
    baku: { kerb: { profile: 'ramp' }, furniture: true, age: 0.6, occluderAlbedo: 0.4 },
    marina_bay: { kerb: { profile: 'ramp' }, furniture: true, age: 0.5, occluderAlbedo: 0.35 },
    americas: { kerb: { ribbed: true }, runoffPaint: { from: 0, to: 3, color: GREEN, stripes: null } },
    rodriguez: { age: 0.4 },
    vegas: { kerb: { profile: 'ramp' }, furniture: true, age: 0.2, occluderAlbedo: 0.35 },
    losail: { age: 0.2 },
    yas_marina: { runoffPaint: { from: 0, to: 3, color: ABRASIVE, stripes: null }, age: 0.15 },
};

const cache = new Map();

/**
 * The look for a circuit slug (frozen, cached).
 *
 * @param {string|null|undefined} slug
 * @returns {typeof DEFAULT_LOOK}
 */
export function surfaceLookFor(slug) {
    const key = typeof slug === 'string' ? slug : '';
    let look = cache.get(key);
    if (!look) {
        const own = LOOKS[key] ?? {};
        look = Object.freeze({
            ...DEFAULT_LOOK,
            ...own,
            kerb: Object.freeze({ ...DEFAULT_LOOK.kerb, ...(own.kerb ?? {}) }),
        });
        cache.set(key, look);
    }

    return look;
}

/** Slugs with an explicit entry (for the selftests). */
export const SURFACE_LOOK_SLUGS = Object.freeze(Object.keys(LOOKS));
