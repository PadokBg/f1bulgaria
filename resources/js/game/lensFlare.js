/**
 * The lens's exposure to the sun (ultra plan v2 D3, §5.6; camera-and-lens
 * spec §3): where the sun is against the frame, how much of it reaches the
 * glass, and what that does to the picture: a veiling glare over the whole
 * frame and, while the disc itself is in frame and visible, ghosts of the
 * aperture on the line from the sun through the centre.
 *
 * Why a model and not a meter. Living T6 metered the bloom texture at the
 * sun's pixel. It never saw the sun off frame (every day circuit's sun is
 * 24–58° up; the broadcast frame's top edge ~19°), and floodlights and glints
 * fooled it. Veiling glare comes from light that reaches the front of the
 * lens, in frame or not; what gates it is geometry at the lens: the helmet's
 * eyeport edge over the camera (HELMET_APERTURE), the halo hoop, the world's
 * shade at the lens (U-SHADOW's probe texel), the clouds. A high sun stays
 * dark because the shell shades the glass: that is the physics, not a bug.
 *
 * Two kinds of shade, two paths. The smooth geometry (the aperture, the
 * off-frame falloff, the clouds, the cutoff's fade) scales the veil's gain on
 * the CPU. The hard-edged occluders (the disc's depth taps in frame; the halo
 * hoop and the world's shade texel outside it) are a visibility that only
 * reaches the picture through the GPU visibility filter, whose rise/fall
 * time and reversal guard then cover both: a halo edge that the head's 7 Hz
 * buzz rocks across the sun ripples like dappled sun in frame, never strobes.
 *
 * Pure part: lensExposure() (per frame, allocation-free with a caller-owned
 * `out`), the profiles, HELMET_APERTURE (shared with the F9 brow in
 * postfx.js), veilShape(), ghostLayout(), lensVeilTarget() and
 * lensVisibilityStep(), the JS reference of the GPU visibility filter. No
 * three.js at import.
 */

const DEG = Math.PI / 180;

/**
 * The sun sprite's distance in atmosphere.js (SUN_DISTANCE there; the
 * selftest reads that file to catch drift). Until the sprite draws at the far
 * plane (U-ATMOS P1), a tap is "sun" when its view distance is at least this
 * less one metre: the same test the sprite's own depth test applies, so the
 * flare agrees with the drawn disc (a ridge at 1800 m does not hide either).
 */
export const SUN_SPRITE_DISTANCE = 1500;

/** Angular radius of the drawn sun disc (rad): ~8 px at 1080 lines onboard. */
export const SUN_DISC_RADIUS = 0.46 * DEG;

/**
 * The helmet's eyeport over the broadcast camera (FIA 8860; living F9).
 *
 * - browStart, browEnd, browSkew: the F9 brow band in the frame,
 *   smoothstep(browStart, browEnd, v + browSkew·(0.5 − u)): postfx.js builds
 *   its GLSL from these numbers, so the flare's edge and the drawn brow agree.
 * - edgeRow: the eyeport's top edge as a frame row (the brow's dark end, with
 *   the same skew): a sun below it lights the whole lens.
 * - penumbraDeg: above the edge the shell shades the lens, and the visor in
 *   front of it, over this angle [E]. A 2 mm pupil 2 cm under a padded,
 *   rounded brow gives ~6° of hard penumbra; the lit patch of visor in front
 *   of the lens (whose scatter is most of a helmet camera's veiling glare)
 *   shrinks over about twice that. 15° keeps a golden-hour sun (24–30° up,
 *   5–11° above the broadcast frame) glaring when driven into, and leaves a
 *   midday sun dark. The default, and the look without visualsV2.
 * - penumbraDegV2: the same shade retuned for the P26 R1 framing (step 5,
 *   D8), behind visualsV2 (D11: the onboard lens is visible flag-off too, so
 *   Game passes it as lensExposure's input.penumbraDeg only with the flag).
 *   The brow is frame-locked, so R1's 7° pitch (4.5° at the 15° tuning) put
 *   every sun 2.5° further above the edge and a golden-hour sun driven into
 *   (Monza, 24° up) fell from 0.52 to 0.27 of the in-frame veil. 30° brings
 *   it back to 0.47 (0.29 at 27°, 0.07 at 30°: the pre-R1 curve within 0.07
 *   over 20–32° up and 0–30° off the heading); a sun more than LENS_CUTOFF
 *   above the frame (≥ 32° up here, every midday circuit) stays dark.
 *   lens-flare-selftest pins both curves at the shipped pitch.
 */
export const HELMET_APERTURE = Object.freeze({
    browStart: 0.9,
    browEnd: 1.0,
    browSkew: 0.03,
    edgeRow: 1.0,
    penumbraDeg: 15,
    penumbraDegV2: 30,
});

/**
 * Per-camera lens profiles (camera spec §3.2).
 *
 * - v0: veil gain at the sun (linear, × sun colour × strength S).
 * - falloffDeg: θf, the veil's e-folding angle outside the frame.
 * - aperture: 'helmet' (HELMET_APERTURE) or 'open' (a TV hood, the chase cam).
 * - ghosts: 'grade' (living T6's in-grade ghosts, onboard), 'pass' (the TV
 *   instanced ghost pass) or 'none'.
 * - ghostK, ghostRadius, ghostGain, ghostTint: the TV ghosts at −k·s in
 *   aspect-corrected NDC (s = the sun), radius in NDC-y at ghostFovDeg,
 *   scaled by √(ghostFovDeg / fov); amber, green and magenta coatings.
 * - starburst: the iris starburst at the sun (9 blades, 18 spikes).
 */
export const LENS_PROFILES = Object.freeze({
    onboard: Object.freeze({ v0: 0.25, falloffDeg: 10, aperture: 'helmet', ghosts: 'grade' }),
    tv: Object.freeze({
        v0: 0.12,
        falloffDeg: 4,
        aperture: 'open',
        ghosts: 'pass',
        ghostK: Object.freeze([0.25, 0.5, -0.35, -0.7, -1.1, 1.4]),
        ghostRadius: Object.freeze([0.05, 0.09, 0.035, 0.11, 0.17, 0.07]),
        ghostGain: Object.freeze([0.03, 0.018, 0.04, 0.022, 0.012, 0.01]),
        ghostTint: Object.freeze([
            Object.freeze([1.0, 0.62, 0.25]),
            Object.freeze([0.45, 1.0, 0.5]),
            Object.freeze([1.0, 0.4, 0.85]),
            Object.freeze([1.0, 0.62, 0.25]),
            Object.freeze([0.45, 1.0, 0.5]),
            Object.freeze([1.0, 0.4, 0.85]),
        ]),
        ghostFovDeg: 48,
        starburst: Object.freeze({ blades: 9, spikes: 18, gain: 0.15, radius: 0.3 }),
    }),
    chase: Object.freeze({ v0: 0.08, falloffDeg: 10, aperture: 'open', ghosts: 'none' }),
});

/** Quads in the TV ghost pass: 6 ghosts + the starburst (≤ 9). */
export const GHOST_QUADS = 7;

/** Beyond this angle outside the frame (rad) the lens is off on the CPU. */
export const LENS_CUTOFF = 15 * DEG;

/**
 * Over this angle before LENS_CUTOFF (rad) the veil fades to 0, so a sun
 * swinging out past the cutoff (a sideways onboard view, a corner) does not
 * drop it from ~0.2·v0 to nothing in one frame.
 */
export const LENS_CUTOFF_FADE = 3 * DEG;

/**
 * Over this angle outside the frame (rad) the veil hands over from the
 * disc's depth-tested visibility (in frame) to the off-frame model (the
 * aperture and the falloff in the gain, the halo and the lens shade texel in
 * the visibility): both agree at the edge, so the veil never steps as the
 * sun crosses it.
 */
export const LENS_EDGE_BLEND = 2 * DEG;

/**
 * The visibility filters (GPU pass, lensVisibilityStep):
 * - ghostTau: R, the disc's visibility for the ghosts (s);
 * - veilRise, veilFall: G, the veil's visibility (s);
 * - flickerTau: the decay (s) of the reversal count B that detects flicker
 *   (the sun through trees at 3–30 Hz);
 * - flickerOn: B from which the guard ramps in, to full at flickerFull;
 * - guardTau: both filters' time constant (s) under a full guard, so a
 *   5–10 Hz flicker leaves a ripple of ~1% of the display instead of ~5%;
 * - stateLow, stateHigh: the hysteresis of the lit/shaded state that counts
 *   reversals.
 */
export const LENS_FILTER = Object.freeze({
    ghostTau: 0.06,
    veilRise: 0.15,
    veilFall: 0.25,
    flickerTau: 1,
    flickerOn: 2,
    flickerFull: 4,
    guardTau: 1.2,
    stateLow: 0.3,
    stateHigh: 0.7,
});

/**
 * Photosensitivity (spec §3.5): the veil fully on against off may change the
 * display's luminance by at most this share of its maximum. The tone curve's
 * slope is ≤ 1 (Neutral), so capping the added linear light at the peak,
 * after exposure, caps the display change. Flicker-safe halves it (D10).
 */
export const LENS_VEIL_CAP = 0.2;

/** The wet lens (onboardPostView WET_FLARE mirrors it for the onboard style). */
export const WET_LENS = 0.5;

/** Onboard only: the veil scatters more where the visor is dirty, ×(1 + 3·dirt). */
export const VEIL_DIRT_GAIN = 3;

/**
 * The veil's radial profile (spec §3.2), r in frame heights from the sun:
 * 1 at the sun, a broad tail so the whole frame lifts a little.
 *
 * @param {number} r
 * @returns {number}
 */
export function veilShape(r) {
    const q = r / 0.35;

    return 0.7 * Math.exp(-q * q) + 0.3 * Math.exp(-r / 1.1);
}

/**
 * @typedef {object} LensExposure
 * @property {boolean} active     The lens has anything to show (else no pass runs)
 * @property {boolean} inFrame    The sun's centre is inside the frame
 * @property {Float64Array} sunUv The sun in frame UV (outside [0, 1] when off frame)
 * @property {number} thetaOutside Angle outside the frame (rad), 0 in frame
 * @property {number} aperture    Helmet aperture 0..1 (1 for open profiles)
 * @property {number} falloff     exp(−θ/θf)
 * @property {number} edgeBlend   0 in frame … 1 from LENS_EDGE_BLEND outside
 * @property {number} strength    S: sprite × clouds × weather × gain
 * @property {number} veil        Veil gain at the sun (linear) at full visibility, capped; the GPU
 *                                multiplies it by its filtered visibility (lensVeilTarget)
 * @property {number} offFrameVis The hard-edged occluders outside the frame (the halo hoop at the
 *                                eye), 0..1: the visibility pass's target there (× the lens shade
 *                                texel), so it is filtered and flicker-guarded, not applied raw
 * @property {number} ghosts      Ghost strength (S in frame, 0 off frame or flicker-safe)
 * @property {number} discRadius  The disc's radius in frame heights (for the visibility taps)
 * @property {'onboard'|'tv'|'chase'} profile
 */

/** @returns {LensExposure} */
export function createLensExposure() {
    return {
        active: false,
        inFrame: false,
        sunUv: new Float64Array(2),
        thetaOutside: 0,
        aperture: 0,
        falloff: 0,
        edgeBlend: 0,
        strength: 0,
        veil: 0,
        offFrameVis: 1,
        ghosts: 0,
        discRadius: 0,
        profile: 'onboard',
    };
}

/**
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
function smoothstep(edge0, edge1, x) {
    const t = (x - edge0) / (edge1 - edge0);
    const c = t < 0 ? 0 : t > 1 ? 1 : t;

    return c * c * (3 - 2 * c);
}

/**
 * The helmet aperture for a sun `above` radians over the eyeport edge.
 *
 * @param {number} above rad (negative: below the edge)
 * @param {number} [penumbraDeg] HELMET_APERTURE.penumbraDeg, or penumbraDegV2 with visualsV2
 * @returns {number} 1 below the edge … 0 a penumbra above it
 */
export function helmetAperture(above, penumbraDeg = HELMET_APERTURE.penumbraDeg) {
    return 1 - smoothstep(0, penumbraDeg * DEG, above);
}

/**
 * The lens's exposure to the sun this frame. Allocation-free with `out`.
 *
 * S (strength) = gain × sunSprite × cloudT, 0 at night; the TV and chase
 * profiles also take WET_LENS in the wet (the onboard style's gain,
 * onboardPostView out.flare, already carries it). The veil (the gain at full
 * visibility) is v0·S in frame and v0·S·exp(−θ/θf)·aperture outside,
 * blended over LENS_EDGE_BLEND and faded out over LENS_CUTOFF_FADE. The GPU
 * multiplies it by the filtered visibility: the disc's depth taps in frame,
 * offFrameVis (haloVis) × the lens shade texel outside (lensVeilTarget).
 * Capped by LENS_VEIL_CAP at the sun after exposure (halved under
 * flicker-safe, where the ghosts are off too): the visibility is ≤ 1, so a
 * flicker of the occluders swings the display by at most the cap.
 *
 * @param {LensExposure} out
 * @param {object} input
 * @param {'onboard'|'tv'|'chase'} input.profile
 * @param {{x: number, y: number, z: number}} input.sunDirView Towards the sun, view space (−Z ahead)
 * @param {{fovV: number, aspect: number, pitch?: number}} input.frame fovV in degrees (camera.fov);
 *        pitch is accepted for the view shape and unused: the aperture is helmet-locked
 * @param {number} [input.haloVis=1] haloOccluders haloVisibility() at the eye towards the sun (onboard)
 * @param {number} [input.cloudT=1] Cloud transmittance towards the sun (U-ATMOS)
 * @param {boolean} [input.night=false]
 * @param {{r: number, g: number, b: number}|null} [input.sunColor] Linear sun colour (for the cap)
 * @param {number} [input.sunSprite=1] PRESETS[preset].sunSprite (0.25 overcast, 0 at night)
 * @param {number} [input.wet=0] 0..1
 * @param {number} [input.gain=1] The style's flare row onboard (onboardPostView out.flare), else 1
 * @param {number} [input.exposure=1] renderer.toneMappingExposure (for the cap)
 * @param {number} [input.dirt=0] Onboard visor dirt strength (onboardPostView out.dirt), for the cap
 * @param {boolean} [input.flickerSafe=false]
 * @param {number} [input.penumbraDeg] The helmet's shade angle: HELMET_APERTURE.penumbraDeg
 *        (the default) or, with visualsV2, penumbraDegV2 (D8/D11)
 * @returns {LensExposure} out
 */
export function lensExposure(out, input) {
    const profileName = input.profile === 'tv' || input.profile === 'chase' ? input.profile : 'onboard';
    const profile = LENS_PROFILES[profileName];
    out.profile = profileName;
    const frame = input.frame;
    const fovV = frame.fovV > 1 && frame.fovV < 179 ? frame.fovV : 60;
    const aspect = frame.aspect > 0 ? frame.aspect : 16 / 9;
    const tanV = Math.tan(0.5 * fovV * DEG);
    const tanH = tanV * aspect;
    const dir = input.sunDirView;
    const length = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
    const inv = length > 1e-12 ? 1 / length : 0;
    const x = dir.x * inv;
    const y = dir.y * inv;
    const z = dir.z * inv;
    const ahead = -z;

    // Angle outside the frustum: each side plane's signed angle (positive
    // outside), combined in quadrature at a corner. The back half-space is
    // simply far outside.
    let theta = Math.PI;
    if (ahead > 1e-6) {
        const nh = 1 / Math.sqrt(1 + tanH * tanH);
        const nv = 1 / Math.sqrt(1 + tanV * tanV);
        const right = Math.asin(Math.max(-1, Math.min(1, (x - ahead * tanH) * nh)));
        const left = Math.asin(Math.max(-1, Math.min(1, (-x - ahead * tanH) * nh)));
        const top = Math.asin(Math.max(-1, Math.min(1, (y - ahead * tanV) * nv)));
        const bottom = Math.asin(Math.max(-1, Math.min(1, (-y - ahead * tanV) * nv)));
        const h = right > left ? right : left;
        const v = top > bottom ? top : bottom;
        const hp = h > 0 ? h : 0;
        const vp = v > 0 ? v : 0;
        theta = Math.sqrt(hp * hp + vp * vp);
        out.sunUv[0] = 0.5 + 0.5 * (x / ahead) / tanH;
        out.sunUv[1] = 0.5 + 0.5 * (y / ahead) / tanV;
    } else {
        out.sunUv[0] = x >= 0 ? 4 : -3;
        out.sunUv[1] = y >= 0 ? 4 : -3;
    }
    const inFrame = theta === 0;
    out.inFrame = inFrame;
    out.thetaOutside = theta;
    out.discRadius = 0.5 * Math.tan(SUN_DISC_RADIUS) / tanV;

    // Strength: sprite × clouds × gain, 0 at night; TV and chase in the wet.
    const sprite = input.sunSprite === undefined ? 1 : input.sunSprite;
    const cloud = input.cloudT === undefined ? 1 : input.cloudT;
    const gain = input.gain === undefined ? 1 : input.gain;
    const wet = input.wet === true ? 1 : input.wet > 0 ? (input.wet < 1 ? input.wet : 1) : 0;
    let strength = input.night === true ? 0 : sprite * cloud * gain;
    if (profileName !== 'onboard') {
        strength *= 1 - (1 - WET_LENS) * wet;
    }
    strength = strength > 0 ? strength : 0;
    out.strength = strength;

    // The helmet eyeport's top edge over the sun's column (the brow's skew),
    // and how far above it the sun stands, in the view's vertical plane.
    let aperture = 1;
    if (profile.aperture === 'helmet') {
        if (ahead > 1e-6) {
            const u = out.sunUv[0] < 0 ? 0 : out.sunUv[0] > 1 ? 1 : out.sunUv[0];
            const edgeRow = HELMET_APERTURE.edgeRow - HELMET_APERTURE.browSkew * (0.5 - u);
            const above = Math.atan(y / ahead) - Math.atan((2 * edgeRow - 1) * tanV);
            aperture = helmetAperture(above, input.penumbraDeg > 0 ? input.penumbraDeg : HELMET_APERTURE.penumbraDeg);
        } else {
            aperture = 0;
        }
    }
    out.aperture = aperture;
    const falloff = Math.exp(-theta / (profile.falloffDeg * DEG));
    out.falloff = falloff;
    const blend = smoothstep(0, LENS_EDGE_BLEND, theta);
    out.edgeBlend = blend;
    const halo = input.haloVis === undefined ? 1 : input.haloVis > 0 ? (input.haloVis < 1 ? input.haloVis : 1) : 0;
    out.offFrameVis = halo;

    if (theta >= LENS_CUTOFF || strength === 0) {
        out.active = false;
        out.veil = 0;
        out.ghosts = 0;
        return out;
    }
    // The smooth geometry only: the hard occluders (halo, shade texel) go
    // through the GPU filter as visibility (lensVeilTarget).
    const outside = falloff * aperture;
    const fade = 1 - smoothstep(LENS_CUTOFF - LENS_CUTOFF_FADE, LENS_CUTOFF, theta);
    let veil = profile.v0 * strength * (1 + (outside - 1) * blend) * fade;

    // Photosensitivity cap at the sun, after exposure and the dirt boost.
    const colour = input.sunColor ?? null;
    const luma = colour !== null ? 0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b : 1;
    const exposure = input.exposure > 0 ? input.exposure : 1;
    const dirt = profileName === 'onboard' && input.dirt > 0 ? input.dirt : 0;
    const peak = (luma > 1e-6 ? luma : 1e-6) * exposure * (1 + VEIL_DIRT_GAIN * dirt);
    const flickerSafe = input.flickerSafe === true;
    const cap = (flickerSafe ? 0.5 * LENS_VEIL_CAP : LENS_VEIL_CAP) / peak;
    if (veil > cap) {
        veil = cap;
    }
    out.veil = veil;
    out.ghosts = inFrame && !flickerSafe && profile.ghosts !== 'none' ? strength : 0;
    out.active = veil > 0 || out.ghosts > 0;

    return out;
}

/**
 * The TV ghost quads (spec §3.2): per quad centre x, y (NDC), radius (NDC-y)
 * and gain, into `out` (Float32Array(GHOST_QUADS · 4)); quad 6 is the
 * starburst at the sun. Ghost i sits at −kᵢ·s, s the sun in aspect-corrected
 * NDC, with gain aᵢ·smoothstep(0.05, 0.3, |s|) (a sun at the centre makes no
 * ghosts: they would all sit on it). A sun behind the camera gives all zero.
 *
 * @param {Float32Array} out
 * @param {number} sunU Frame UV
 * @param {number} sunV
 * @param {number} aspect
 * @param {number} fovV Degrees (the shot's FOV)
 * @returns {Float32Array} out
 */
export function ghostLayout(out, sunU, sunV, aspect, fovV) {
    const tv = LENS_PROFILES.tv;
    const sx = (2 * sunU - 1) * aspect;
    const sy = 2 * sunV - 1;
    const s = Math.sqrt(sx * sx + sy * sy);
    const spread = smoothstep(0.05, 0.3, s);
    const scale = Math.sqrt(tv.ghostFovDeg / (fovV > 1 ? fovV : tv.ghostFovDeg));
    for (let i = 0; i < 6; i++) {
        const k = tv.ghostK[i];
        out[i * 4] = (-k * sx) / aspect;
        out[i * 4 + 1] = -k * sy;
        out[i * 4 + 2] = tv.ghostRadius[i] * scale;
        out[i * 4 + 3] = tv.ghostGain[i] * spread;
    }
    out[24] = 2 * sunU - 1;
    out[25] = sy;
    out[26] = tv.starburst.radius * scale;
    out[27] = tv.starburst.gain;

    return out;
}

/**
 * The veil's visibility target (G) for one frame, the JS reference of the
 * GPU pass: the disc's depth-tested share in frame, handing over across
 * LENS_EDGE_BLEND to the off-frame occluders (lens.offFrameVis × the lens
 * shade texel, U-SHADOW's A: the world's shade at the lens).
 *
 * @param {number} disc The share of the taps that see the sun (in frame, or at the nearest edge)
 * @param {number} offFrameVis lens.offFrameVis
 * @param {number} shade The lens shade texel (1 without U-SHADOW's probe)
 * @param {number} edgeBlend lens.edgeBlend
 * @returns {number}
 */
export function lensVeilTarget(disc, offFrameVis, shade, edgeBlend) {
    return disc + (offFrameVis * shade - disc) * edgeBlend;
}

/**
 * One step of the visibility filter, the JS reference of the GPU pass.
 * state = [R ghosts, G veil, B reversal count, A lit state]; tR, tG this
 * frame's targets (the disc's visible share, the veil's). keep 0 restarts
 * at the targets (first use, a cut). The reversal count B decays over
 * flickerTau; from flickerOn reversals the guard slows both filters towards
 * guardTau, so dappled sun through trees ripples instead of strobing.
 *
 * @param {Float64Array|number[]} state Length 4, written in place
 * @param {number} tR
 * @param {number} tG
 * @param {number} dt s
 * @param {number} keep 0 or 1
 * @returns {Float64Array|number[]} state
 */
export function lensVisibilityStep(state, tR, tG, dt, keep) {
    const f = LENS_FILTER;
    if (!(keep > 0)) {
        state[0] = tR;
        state[1] = tG;
        state[2] = 0;
        state[3] = tG > 0.5 ? 1 : 0;
        return state;
    }
    const step = dt > 0 ? dt : 0;
    const lit = state[3];
    const next = tG > f.stateHigh ? 1 : tG < f.stateLow ? 0 : lit;
    const flips = state[2] * Math.exp(-step / f.flickerTau) + (next !== lit ? 1 : 0);
    const guard = smoothstep(f.flickerOn, f.flickerFull, flips);
    const tauR = f.ghostTau + (f.guardTau - f.ghostTau) * guard;
    const tauG0 = tG > state[1] ? f.veilRise : f.veilFall;
    const tauG = tauG0 + (f.guardTau - tauG0) * guard;
    state[0] += (tR - state[0]) * (1 - Math.exp(-step / tauR));
    state[1] += (tG - state[1]) * (1 - Math.exp(-step / tauG));
    state[2] = flips;
    state[3] = next;

    return state;
}
