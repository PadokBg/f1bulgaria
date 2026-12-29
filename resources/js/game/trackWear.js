/**
 * The lazily loaded near-track phase-3 chunk (ultra plan v2 U-ROAD, only with
 * FEATURE_GAME_VISUALS_V2): the wear atlas, the A2 micro tile, the W3 horizon
 * row and the phase-3 GLSL blocks that surfaceShader splices into its one
 * surface patch (phase3Patch). surfaceShader imports it on first use
 * (loadSurfacePhase3), so players without the flag never download any of it
 * (plan D8: the Game chunk is at its gzip ceiling).
 *
 * The bakes themselves are pure typed-array code in trackWearBake.js (see
 * there for the atlas layout and channels). In a browser they run in a
 * Worker (trackWearWorker.js, bakePhase3): 0.1–0.5 s of CPU on a laptop
 * never blocks the main thread at load or on a mid-session R → desktop tier
 * change. Without a Worker (Node, or a worker that fails to start) they run
 * in place.
 *
 * Braking uses the profile recipe (surfaceShader's tProfile B channel):
 * curvatureRanges(0.02, 3) merged under 12 rows, 110 m lead, 12 m tail — not
 * mesh.js brakeWeights (0.014, 4), which feeds the vertex attributes.
 *
 * Deterministic (hashes only, no Math.random).
 */

import * as THREE from 'three';

import { dataTexture } from './asphaltTexture.js';
import { curvatureRanges } from './sim.js';
import { PAINT, PHASE3, STREET_WALL, WEAR_MARGIN } from './surfaceShader.js';
import { MICRO_TILE, WEAR_BAKE, bakeAll, bakeHorizon, bakeMicroTile, bakeWearAtlas, brakeWeightsFromEvents, mergeBrakeEvents } from './trackWearBake.js';

/** Bake constants (trackWearBake.js) plus the lateral margin the shader shares. */
export const WEAR = Object.freeze({
    ...WEAR_BAKE,
    /** Metres of verge/kerb beyond the half width inside the span (surfaceShader WEAR_MARGIN). */
    margin: WEAR_MARGIN,
});

/**
 * A2 micro tile fade, metres of effective pixel footprint: the tile's albedo
 * and normal detail are full under `from` and gone past `to`. The effective
 * footprint is what anisotropic filtering resolves, max(minor axis, major
 * axis / 16). Past ≈ 1.5 cm the high-passed tile (trackWearBake MICRO_TILE)
 * holds nothing but its 0.25 m repeat; at 1080p that is ≈ 14 m ahead of an
 * onboard camera, ≈ 30 m at 4K.
 */
export const MICRO_FADE = Object.freeze({ from: 0.006, to: 0.016 });

/**
 * W2: how wide the cloud deck makes the sun in the rain, as GGX alpha added
 * at a share of 0 (U-ATMOS snapshot.sunSpecular; 0.05 in full rain). The
 * point sun's lobe on the wet road keeps (alpha / alpha')^2 of its peak
 * (Karis 2013's sphere-light normalisation) times the share: a puddle at
 * three's 0.0525 roughness floor otherwise renders the sun as a clipped
 * white disc even at a 5 % share (its GGX peak is ~40 000). The deck's
 * light itself reaches the road through the environment map.
 */
export const SUN_DECK_ALPHA = 0.3;

/**
 * W2: the wet film's mirror of the sky (uWetEnv, × the env radiance before
 * the occluders mix in). The rain lowers the scene's environment to 0.22
 * (U-ATMOS: the world's IBL under a grey deck) but the sky it draws to
 * backgroundIntensity 0.45, so a near-mirror film reflected a sky half as
 * bright as the one above it and the wet road read dry in chase and TV
 * (step 6: road p95 / sky 0.52 → 0.16). The film reflects the sky the
 * player sees: 1 + (backgroundIntensity / envIntensity − 1) · wet by day
 * (1 dry, ≈ 2.05 in full rain), 1 at night (its environment is not the
 * weather's). The sun's lobe stays spread (SUN_DECK_ALPHA): no clipped disc.
 *
 * @param {{envIntensity?: number, backgroundIntensity?: number, wet?: number, night?: boolean}} snapshot
 * @returns {number}
 */
export function wetEnvFactor(snapshot) {
    const env = snapshot.envIntensity;
    const sky = snapshot.backgroundIntensity;
    const wet = snapshot.wet;
    if (snapshot.night === true || !(env > 0) || !(sky > 0) || !(wet > 0)) {
        return 1;
    }
    return 1 + (sky / env - 1) * Math.min(wet, 1);
}

/**
 * The direct specular factor the W2 block applies (its JS reference): 1 when
 * the share is 1 (dry, night), else share · (alpha / alpha')^2.
 *
 * @param {number} roughness material.roughness (after three's 0.0525 floor)
 * @param {number} share     snapshot.sunSpecular
 * @returns {number}
 */
export function sunDeckFactor(roughness, share) {
    if (!(share < 1)) {
        return 1;
    }
    const alpha = roughness * roughness;
    const wide = alpha + SUN_DECK_ALPHA * (1 - share);

    return share * (alpha * alpha) / (wide * wide);
}

export { MICRO_TILE };

/** Tiers that read the atlas (P keeps the analytic two-lane rubber, R nothing new). */
export function wearTierFor(tier) {
    return tier === 'B' || tier === 'H' || tier === 'U';
}

/**
 * Merged braking events (rows): corners closer than 12 rows are one event.
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<{from: number, to: number}>}
 */
export function brakeEvents(track) {
    return mergeBrakeEvents(curvatureRanges(track, 0.02, 3));
}

/**
 * Braking weight per track row, the profile recipe (0..1).
 *
 * @param {import('./track.js').Track} track
 * @returns {Float32Array}
 */
export function brakeWeightsFor(track) {
    return brakeWeightsFromEvents(track.count, track.spacing, brakeEvents(track));
}

/**
 * @typedef {import('./trackWearBake.js').WearBake} WearBake
 */

/**
 * Bakes the atlas in place (the worker runs the same code: bakePhase3).
 *
 * @param {import('./track.js').Track} track
 * @param {{maxWidth?: number}} [options] maxWidth: the GPU's MAX_TEXTURE_SIZE
 * @returns {WearBake}
 */
export function bakeTrackWear(track, options = {}) {
    return bakeWearAtlas(track, wearInput(track, options.maxWidth));
}

/**
 * @param {import('./track.js').Track} track
 * @param {number|undefined} maxWidth
 * @returns {{maxWidth: number|undefined, margin: number, events: Array<{from: number, to: number}>}}
 */
function wearInput(track, maxWidth) {
    return { maxWidth, margin: WEAR_MARGIN, events: brakeEvents(track) };
}

/**
 * The atlas as a GPU texture (repeat along the lap, clamp across, mipmapped).
 *
 * @param {import('./track.js').Track} track
 * @param {{maxWidth?: number}} [options]
 * @returns {THREE.DataTexture}
 */
export function createTrackWearTexture(track, options = {}) {
    return wearTextureFrom(bakeTrackWear(track, options), track.slug);
}

/**
 * @param {WearBake} bake
 * @param {string} [slug]
 * @returns {THREE.DataTexture}
 */
export function wearTextureFrom(bake, slug) {
    const texture = new THREE.DataTexture(bake.data, bake.width, bake.height, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = `track-wear-${slug ?? 'track'}`;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    texture.userData.lap = bake.lap;

    return texture;
}

/**
 * CPU bilinear read of one channel at lap metres `s`, lateral `x` (metres,
 * + = right) and local half width `half`, as the shader samples mip 0.
 *
 * @param {WearBake} bake
 * @param {number} s
 * @param {number} x
 * @param {number} half
 * @param {number} channel 0 R … 3 A
 * @returns {number} 0..1
 */
export function wearAt(bake, s, x, half, channel) {
    const { data, width, height, lap } = bake;
    const u = (((s / lap) % 1) + 1) % 1;
    const v = Math.min(1, Math.max(0, 0.5 + x / (2 * (half + WEAR.margin))));
    const fx = u * width - 0.5;
    const fy = Math.min(height - 1, Math.max(0, v * height - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const i0 = ((x0 % width) + width) % width;
    const i1 = (i0 + 1) % width;
    const j1 = Math.min(height - 1, y0 + 1);
    const at = (i, j) => data[(j * width + i) * 4 + channel] / 255;

    return (at(i0, y0) * (1 - tx) + at(i1, y0) * tx) * (1 - ty) + (at(i0, j1) * (1 - tx) + at(i1, j1) * tx) * ty;
}

/**
 * W3 horizon row (trackWearBake.js bakeHorizon), in place: per track row the
 * highest known occluder in four track-relative sectors, elevation / 45°.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {Array<{cx: number, cz: number, radius: number, top: number}>|null} [grandstands]
 * @returns {Uint8Array} count × 4
 */
export function bakeHorizonRow(track, circuit, grandstands = null) {
    return bakeHorizon(track, horizonInput(track, circuit, grandstands));
}

/**
 * The horizon bake's plain inputs: street walls, the barrier sides on the
 * heavy corners of circuits with run-off, the grandstand bounds.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {Array<{cx: number, cz: number, radius: number, top: number}>|null} grandstands
 */
function horizonInput(track, circuit, grandstands) {
    const street = circuit?.streetWalls === true;
    const barriers = !street && (circuit?.runoff ?? 'none') !== 'none'
        ? curvatureRanges(track, 0.022, 4).map((range) => ({ from: range.from, to: range.to, side: range.side }))
        : [];
    const stands = Array.isArray(grandstands)
        ? grandstands.map((stand) => ({ cx: stand.cx, cz: stand.cz, radius: offRoad(track, stand), top: stand.top }))
        : [];

    return { street, streetOffset: STREET_WALL.offset, barriers, grandstands: stands };
}

/**
 * A stand's bounding circle, cut where the road's edge comes nearest to its
 * centre. Beside a long stand the whole circle lies over the road, and the
 * road inside it saw a 45° horizon ahead: its wet film mirrored a wall
 * instead of the sky, up to one hard edge across the track where the circle
 * ended (step 7 W7-D16: Silverstone at 3,078 m).
 *
 * @param {import('./track.js').Track} track
 * @param {{cx: number, cz: number, radius: number}} stand
 * @returns {number}
 */
function offRoad(track, stand) {
    let reach = stand.radius;
    for (let i = 0; i < track.count; i++) {
        reach = Math.min(reach, Math.hypot(track.xs[i] - stand.cx, track.zs[i] - stand.cz) - track.halfWidths[i]);
    }

    return Math.max(reach, 0);
}

/**
 * Micro tile (near-track A2): 0.25 m of stone mastic asphalt, 256² RGBA8
 * (trackWearBake.js bakeMicroTile). One tap under the meso and macro layers;
 * it replaces the second normal-map tap, so it adds no fetch.
 *
 * @param {{anisotropy?: number}} [options]
 * @returns {THREE.DataTexture}
 */
export function createAsphaltMicroTexture({ anisotropy = 1 } = {}) {
    return microTextureFrom(bakeMicroTile(), anisotropy);
}

/**
 * @param {Uint8Array} data  bakeMicroTile()
 * @param {number} anisotropy
 * @returns {THREE.DataTexture}
 */
export function microTextureFrom(data, anisotropy) {
    const texture = dataTexture(data, MICRO_TILE.size, THREE.NoColorSpace, anisotropy, 1);
    texture.name = 'asphalt-micro';

    return texture;
}

/**
 * Neutral stand-ins while the bakes are in the worker: an empty atlas (no
 * rubber, marbles, lock-ups or water) and a flat micro tile at albedo 1, so
 * the phase-3 programs can link and draw today's look meanwhile.
 *
 * @returns {{wear: THREE.DataTexture, micro: THREE.DataTexture}}
 */
export function createNeutralPhase3Textures() {
    const wear = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    wear.name = 'track-wear-pending';
    wear.needsUpdate = true;
    const micro = new THREE.DataTexture(new Uint8Array([128, 128, 255, 64]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    micro.name = 'asphalt-micro-pending';
    micro.wrapS = THREE.RepeatWrapping;
    micro.wrapT = THREE.RepeatWrapping;
    micro.needsUpdate = true;

    return { wear, micro };
}

/** Whether bakePhase3 can leave the main thread here. */
export function canBakeOffThread() {
    return typeof Worker === 'function';
}

/**
 * The plain message both bake paths take: the track fields the bakes read
 * (the worker gets copies) and the inputs that need sim.js or the shader.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{maxWidth?: number, grandstands?: Array<{cx: number, cz: number, radius: number, top: number}>|null}} [options]
 */
export function phase3BakeInput(track, circuit, options = {}) {
    const fields = {};
    for (const key of ['xs', 'ys', 'zs', 'nx', 'nz', 'tx', 'tz', 'halfWidths', 'raceOffset', 'raceCurv', 'bankSlope', 'gradient']) {
        if (track[key]) {
            fields[key] = track[key];
        }
    }

    return {
        track: { count: track.count, spacing: track.spacing, ...fields },
        wear: wearInput(track, options.maxWidth),
        horizon: horizonInput(track, circuit, options.grandstands ?? null),
    };
}

/**
 * The desktop bakes into surfaceShader's shared uniforms (its syncTextures):
 * tWear, tMicro and the W3 row of the two-row profile. In a browser they bake
 * in a Worker (bakePhase3: 0.1–0.5 s of CPU never lands on the main thread)
 * and the programs draw neutral stand-ins meanwhile (no rubber, a flat micro
 * tile, an open horizon); the swap is a uniform change of the same sampler
 * type, never a recompile. Without a Worker (Node) they bake in place, at
 * once. A controller disposed meanwhile (isDisposed) frees the stand-ins
 * itself and the result is dropped.
 *
 * @param {Record<string, {value: unknown}>} uniforms
 * @param {THREE.DataTexture} profile  The two-row profile (W3 row at v 0.75)
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{maxTextureSize?: number, maxAniso?: number, grandstands?: Array<{cx: number, cz: number, radius: number, top: number}>|null}} options
 * @param {() => boolean} isDisposed
 * @returns {Promise<void>} Resolves once the real bakes are in
 */
export function bakeInto(uniforms, profile, track, circuit, options, isDisposed) {
    const bakeOptions = { maxWidth: options.maxTextureSize, grandstands: options.grandstands ?? null };
    const anisotropy = options.maxAniso ?? 1;
    const row = track.count * 4;
    if (!canBakeOffThread()) {
        uniforms.tWear.value = createTrackWearTexture(track, bakeOptions);
        uniforms.tMicro.value = createAsphaltMicroTexture({ anisotropy });
        profile.image.data.set(bakeHorizonRow(track, circuit, bakeOptions.grandstands), row);
        profile.needsUpdate = true;
        return Promise.resolve();
    }
    const standIn = createNeutralPhase3Textures();
    uniforms.tWear.value = standIn.wear;
    uniforms.tMicro.value = standIn.micro;

    return bakePhase3(track, circuit, bakeOptions)
        .then((result) => {
            if (isDisposed()) {
                return;
            }
            uniforms.tWear.value = wearTextureFrom(result.wear, track.slug);
            uniforms.tMicro.value = microTextureFrom(result.micro, anisotropy);
            profile.image.data.set(result.horizon, row);
            profile.needsUpdate = true;
            standIn.wear.dispose();
            standIn.micro.dispose();
        })
        // A failed swap keeps the neutral stand-ins (today's look), never an unhandled rejection.
        .catch(() => undefined);
}

/**
 * Every phase-3 bake (atlas, horizon row, micro tile), in a Worker when the
 * page has one. Never rejects: a worker that cannot start or fails bakes in
 * place instead, so the look always arrives.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{maxWidth?: number, grandstands?: Array<{cx: number, cz: number, radius: number, top: number}>|null}} [options]
 * @returns {Promise<{wear: WearBake, horizon: Uint8Array, micro: Uint8Array}>}
 */
export function bakePhase3(track, circuit, options = {}) {
    const input = phase3BakeInput(track, circuit, options);
    if (!canBakeOffThread()) {
        return Promise.resolve(bakeAll(input));
    }

    return new Promise((resolve) => {
        let worker = null;
        let settled = false;
        const settle = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            worker?.terminate();
            resolve(result ?? bakeAll(input));
        };
        try {
            worker = new Worker(new URL('./trackWearWorker.js', import.meta.url), { type: 'module' });
        } catch {
            settle(null);
            return;
        }
        worker.onmessage = (event) => settle(event.data?.wear?.data instanceof Uint8Array ? event.data : null);
        worker.onerror = (event) => {
            event.preventDefault?.();
            settle(null);
        };
        worker.onmessageerror = () => settle(null);
        try {
            worker.postMessage(input);
        } catch {
            settle(null);
        }
    });
}

/**
 * The phase-3 state of one circuit, joined to surfaceShader's shared
 * uniforms when the chunk lands: the look's run-off paint, mown stripes,
 * astroturf, shoulder and age, the W3 backdrop elevation, and the W3
 * occluder radiance — a stand-in from the circuit's sun until setLighting
 * feeds the scene's lights. The textures are baked later, per tier.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {ReturnType<typeof import('./surfaceLooks.js').surfaceLookFor>} look
 * @param {readonly number[]} [paintGain] × the painted run-off's colours, linear r g b (nightFlood.js `road`)
 * @returns {{uniforms: Record<string, {value: unknown}>, setLighting: (snapshot: object) => void}}
 */
export function createPhase3State(track, circuit, look, paintGain = [1, 1, 1]) {
    const backdrop = circuit?.look?.backdrop ?? null;
    const paint = look.runoffPaint;
    const night = circuit?.atmosphere?.night === true || circuit?.look?.preset === 'night';
    const sunTint = new THREE.Color(circuit?.atmosphere?.sunColor ?? 0xffffff);
    // The circuit's sun (circuits.js, after its preset scale): U-ATMOS's
    // lightingSnapshot carries only the weather factor (sunScale) on top of it.
    const sunBase = Number.isFinite(circuit?.atmosphere?.sunIntensity) ? circuit.atmosphere.sunIntensity : 2.3;
    const uniforms = {
        tWear: { value: null },
        uWearScale: { value: 1 / (track.count * track.spacing) },
        tMicro: { value: null },
        uOccColor: { value: new THREE.Color() },
        uOccBackdrop: { value: backdrop?.distance > 0 ? Math.sin(Math.atan2(backdrop.height ?? 0, backdrop.distance)) : 0.03 },
        uRoPaint: { value: new THREE.Vector4(paint?.from ?? 0, paint?.to ?? 3, paint?.stripes ? 1 : 0, 0) },
        uRoColor: { value: new THREE.Color().fromArray(paint?.color ?? [0, 0, 0]).multiply(new THREE.Color(...paintGain)) },
        uRoStripe: { value: new THREE.Color().fromArray(paint?.stripes ?? [0, 0, 0]).multiply(new THREE.Color(...paintGain)) },
        uMown: { value: new THREE.Vector2(look.mown?.width ?? 1.8, look.mown?.strength ?? 0.1) },
        uTurf: { value: new THREE.Vector2().fromArray(look.astroturf ?? [1.1, 3]) },
        uShoulder: { value: new THREE.Vector2().fromArray(look.shoulder) },
        uAge: { value: look.age },
        // U-ATMOS snapshot.sunSpecular: 1 dry and at night, 0.05 in full rain.
        uSunSpecular: { value: 1 },
        // W2: the wet film's sky (wetEnvFactor); 1 dry. Written when it moves only.
        uWetEnv: { value: 1 },
    };
    occluderRadiance(uniforms.uOccColor.value, look.occluderAlbedo, 0.75, 0.75, sunTint, sunBase, night);

    return {
        uniforms,
        /**
         * W3 occluder radiance from U-ATMOS's lightingSnapshot or the scene
         * lights (colours × intensities). Allocation-free, every frame.
         * U-ATMOS's snapshot has the hemisphere colours premultiplied (no
         * hemiIntensity: 1) and the sun as colour × sunScale with no
         * intensity: the circuit's sun intensity stands in for it. The
         * scene-light form (Game's row G6) passes sunIntensity = sun.intensity.
         *
         * @param {{hemiSky?: THREE.Color, hemiGround?: THREE.Color, hemiIntensity?: number, sunColor?: THREE.Color, sunIntensity?: number, sunScale?: number, sunSpecular?: number, wetEnv?: number, night?: boolean}} snapshot
         */
        setLighting(snapshot) {
            // The sun's share of the specular lobe (U-ATMOS's snapshot; the
            // scene-light form has none, so the sun keeps its whole lobe).
            uniforms.uSunSpecular.value = Number.isFinite(snapshot.sunSpecular) ? snapshot.sunSpecular : 1;
            // A `{ value }` double boxes on every store: only while the weather eases.
            const wetEnv = Number.isFinite(snapshot.wetEnv) ? snapshot.wetEnv : 1;
            if (wetEnv !== uniforms.uWetEnv.value) {
                uniforms.uWetEnv.value = wetEnv;
            }
            const sky = snapshot.hemiSky;
            const ground = snapshot.hemiGround;
            const hemi = Number.isFinite(snapshot.hemiIntensity) ? snapshot.hemiIntensity : 1;
            const intensity = (Number.isFinite(snapshot.sunIntensity) ? snapshot.sunIntensity : sunBase) * (Number.isFinite(snapshot.sunScale) ? snapshot.sunScale : 1);
            occluderRadiance(
                uniforms.uOccColor.value,
                look.occluderAlbedo,
                sky ? (hemi * (sky.r + sky.g + sky.b)) / 3 : 0.75,
                ground ? (hemi * (ground.r + ground.g + ground.b)) / 3 : 0.75,
                snapshot.sunColor ?? sunTint,
                intensity,
                snapshot.night === true
            );
        },
    };
}

/**
 * W3 occluded radiance: what walls, barriers and stands beside the road send
 * into its mirror, albedo × (hemisphere + ½ sun) / π (vertical faces see half
 * the sky and ground and, on average, half the sun; a quarter at night).
 *
 * @param {THREE.Color} out
 * @param {number} albedo
 * @param {number} sky     Hemisphere sky irradiance (grey)
 * @param {number} ground  Hemisphere ground irradiance (grey)
 * @param {{r: number, g: number, b: number}} sun  Sun colour (linear)
 * @param {number} intensity Sun intensity
 * @param {boolean} night
 */
export function occluderRadiance(out, albedo, sky, ground, sun, intensity, night) {
    const hemi = 0.5 * (sky + ground);
    const key = night ? 0.25 : 0.5;
    const k = albedo / Math.PI;
    out.setRGB(k * (hemi + key * sun.r * intensity), k * (hemi + key * sun.g * intensity), k * (hemi + key * sun.b * intensity));
}

/**
 * The phase-3 GLSL blocks of one surface kind, by splice point in
 * surfaceShader's patch. Empty arrays add nothing; null keeps today's block.
 *
 * @typedef {object} Phase3Glsl
 * @property {string[]} vertexHead
 * @property {string[]} vertexMain
 * @property {string[]} fragmentHead   Declarations and helpers (after the anti-tile helpers)
 * @property {string[]} uniformNames
 * @property {string[]|null} cloudHead Cloud uniforms under atmosphere's sheet
 * @property {string[]} mapPre         W3 basis, atlas, micro tile, L3 cavity (after the profile texel)
 * @property {string[]|null} rubber    R1 v2 + R2 from the atlas, or R1 on P (analytic)
 * @property {string[]|null} marbles   Marbles from the atlas
 * @property {string[]} paintWorn      L3, after the paint coverage
 * @property {string[]} afterLines     A6 cracks, A7 furniture
 * @property {string|null} shoulder    G2 shoulder span for the shoulder block
 * @property {string[]} ground         G2, G5, G1, G3, O4, O3, K4 and K2 albedo
 * @property {string[]|null} wet       W1 water potential
 * @property {string[]|null} roughMap  L3: the roughness texel map_fragment already fetched
 * @property {string[]|null} roughRubber
 * @property {string[]} roughLate      After the dry floor: lock-ups, cracks, manholes, run-off paint, turf
 * @property {string|null} roughWet    W2 film (wet 'full') or the kerb's 0.08 (wet 'sheen')
 * @property {string[]} normalMicro    A2 micro normal, after mapN
 * @property {string|null} normalScale W2: the film keeps half the normal detail
 * @property {string[]|null} ribs      K2 surface-gradient normal (the kerb has no normal map)
 * @property {string|null} cloudTap
 * @property {string[]|null} occl      W3: the lights_fragment_maps replacement
 * @property {string[]|null} direct    W2: the sun in the rain (after lights_fragment_begin; sunDeckFactor)
 */

/**
 * Builds the phase-3 GLSL blocks for `kind` under the flags `f`
 * (surfaceShader.surfaceFeatures with v3 on). Pure; the text is part of the
 * program key, so equal flags give equal programs.
 *
 * @param {string} kind
 * @param {import('./surfaceShader.js').SurfaceFeatures} f
 * @param {{uvpm: string, motion: boolean, motionLine: (scale: string) => string[], sample: (sampler: string, uv: string) => string, roughUv: string, horizon: boolean, specAA: boolean, lineSpan: number}} ctx
 * @returns {Phase3Glsl}
 */
export function phase3Patch(kind, f, ctx) {
    const { uvpm, motion, motionLine, sample, roughUv, horizon, specAA, lineSpan } = ctx;
    const g = glslFloat;
    const span = g(WEAR_MARGIN);
    const plusMotion = motion ? ' + uSurfMotion' : '';
    const out = {
        vertexHead: [],
        vertexMain: [],
        fragmentHead: [],
        uniformNames: [],
        cloudHead: f.cloud ? ['uniform sampler2D tCloud;', 'uniform vec2 uCloudUv;', 'uniform float uCloudTile;', 'uniform float uCloudStrength;'] : null,
        mapPre: [],
        rubber: null,
        marbles: null,
        paintWorn: [],
        afterLines: [],
        shoulder: f.edge2 > 0 ? 'uShoulder.x, uShoulder.y' : null,
        ground: [],
        wet: null,
        roughMap: null,
        roughRubber: null,
        roughLate: [],
        roughWet: null,
        normalMicro: [],
        normalScale: f.wet2 && f.wet === 'full' ? '    mapN.xy *= normalScale * (1.0 - 0.5 * uWet);' : null,
        ribs: null,
        // One tap under the visible sheet (atmosphere's contract: vec2(x, −z) / tile + offset).
        cloudTap: f.cloud ? '    float sC1 = texture2D(tCloud, vec2(vSurfWorld.x, -vSurfWorld.z) / uCloudTile + uCloudUv).a;' : null,
        occl: null,
        direct: null,
    };
    if (f.cloud) {
        out.uniformNames.push('tCloud', 'uCloudUv', 'uCloudTile', 'uCloudStrength');
    }
    if (f.mown) {
        out.vertexHead.push('attribute vec2 aTangent;', 'varying vec2 vTan;');
        out.vertexMain.push('vTan = aTangent;');
    }

    for (const [on, lines, names] of [
        [f.wear, ['uniform sampler2D tWear;', 'uniform float uWearScale;'], ['tWear', 'uWearScale']],
        // A2: one tap of the 0.25 m micro tile (no anti-tile, motion-aware);
        // k fades its detail out by the footprint the filter resolves
        // (MICRO_FADE, in tile units here).
        [f.micro, ['uniform sampler2D tMicro;', 'vec4 surfMicro(vec2 uv, out float k) {', '    vec2 dx = dFdx(uv);', '    vec2 dy = dFdy(uv);', ...motionLine(g(1 / PHASE3.microM)), '    float a = length(dx);', '    float b = length(dy);', `    k = 1.0 - smoothstep(${g(MICRO_FADE.from / PHASE3.microM)}, ${g(MICRO_FADE.to / PHASE3.microM)}, max(min(a, b), max(a, b) * 0.0625));`, '    return texture2DGradEXT(tMicro, uv, dx, dy);', '}'], ['tMicro']],
        [f.occl > 0, ['uniform vec3 uOccColor;', 'uniform float uOccBackdrop;'], ['uOccColor', 'uOccBackdrop']],
        [f.roPaint, ['uniform vec4 uRoPaint;', 'uniform vec3 uRoColor;', 'uniform vec3 uRoStripe;'], ['uRoPaint', 'uRoColor', 'uRoStripe']],
        // G1: Quilez's box-filtered square wave, ±1.
        [f.mown, ['uniform vec2 uMown;', 'varying vec2 vTan;', 'float surfSq(float p, float w) {', '    w = max(w, 1e-4);', '    return 2.0 * (abs(fract((p - 0.5 * w) * 0.5) - 0.5) - abs(fract((p + 0.5 * w) * 0.5) - 0.5)) / w;', '}'], ['uMown']],
        [f.turf, ['uniform vec2 uTurf;'], ['uTurf']],
        [f.edge2 > 0, ['uniform vec2 uShoulder;'], ['uShoulder']],
        [f.cracks, ['uniform float uAge;'], ['uAge']],
        [f.wet2, ['uniform float uSunSpecular;', 'uniform float uWetEnv;'], ['uSunSpecular', 'uWetEnv']],
    ]) {
        if (on) {
            out.fragmentHead.push(...lines);
            out.uniformNames.push(...names);
        }
    }

    // ── map_fragment ──
    if (horizon || f.wall) {
        // W3: world-space directions of increasing aAlong (T) and aLateral
        // (N) from the screen derivatives (uniform control flow).
        out.mapPre.push(
            'vec2 sTanW;',
            'vec2 sNorW;',
            '{',
            '    vec3 a = dFdx(vSurfWorld);',
            '    vec3 b = dFdy(vSurfWorld);',
            '    float d = a.x * b.z - a.z * b.x;',
            '    d = abs(d) < 1e-9 ? 1e-9 : d;',
            '    vec2 sy = vec2(dFdx(vSurf.y), dFdy(vSurf.y));',
            '    vec2 sx = vec2(dFdx(vSurf.x), dFdy(vSurf.x));',
            '    sTanW = normalize(vec2(sy.x * b.z - sy.y * a.z, a.x * sy.y - b.x * sy.x) / d + 1e-9);',
            '    sNorW = normalize(vec2(sx.x * b.z - sx.y * a.z, a.x * sx.y - b.x * sx.x) / d + 1e-9);',
            '}'
        );
    }
    if (f.wear) {
        // S1 atlas: u along the lap, v across by the local width; neutral
        // (faded in ALU) at the span's ends.
        out.mapPre.push(
            `vec4 sWear = texture2D(tWear, vec2(vSurf.y * uWearScale, 0.5 + vSurf.x / (2.0 * (vSurf.z + ${span}))));`,
            `sWear *= (1.0 - smoothstep(0.88, 0.98, abs(vSurf.x) / (vSurf.z + ${span}))) * sHas;`
        );
    }
    if (f.micro) {
        // A2: albedo normalised to mean 1 in alpha (/4), normal in rgb; both
        // fade to neutral with the footprint (sMicroK), so the tile's repeat
        // never reads as a lattice down the road.
        out.mapPre.push('float sMicroK;', `vec4 sMicro = surfMicro(vSurf.xy * ${g(1 / PHASE3.microM)}, sMicroK);`, 'diffuseColor.rgb *= mix(1.0, sMicro.a * 4.0, sMicroK);');
    }
    if (f.worn) {
        // L3: the meso cavity (roughness map red), fetched here for the paint;
        // roughnessmap_fragment reuses the texel.
        out.mapPre.push('#ifdef USE_ROUGHNESSMAP', `    vec4 sRghT = ${sample('roughnessMap', roughUv)};`, '    float sCav = sRghT.r;', '#else', '    float sCav = 0.5;', '#endif');
        out.roughMap = ['#ifdef USE_ROUGHNESSMAP', '    roughnessFactor *= sRghT.g;', '#endif'];
    }
    if (f.rubber && f.wear) {
        // R1 v2 + R2: the 48-car rubber, off-line dust, lock-up streaks.
        out.rubber = [
            'float sRub = sWear.r;',
            'float sLock = sWear.b;',
            'float sStreakK = sNoiseH.r;',
            'float sDust = (1.0 - sRub) * step(abs(vSurf.x), vSurf.z) * sHas;',
            `diffuseColor.rgb *= (1.0 - ${g(PHASE3.rubber)} * sRub) * (1.0 + 0.06 * sDust) * (1.0 - 0.45 * sLock);`,
        ];
        out.roughRubber = [`roughnessFactor = mix(roughnessFactor, ${g(PHASE3.dust)}, 0.6 * sDust);`, `roughnessFactor = mix(roughnessFactor, ${g(PHASE3.line)}, sRub);`];
        out.roughLate.push(`roughnessFactor = mix(roughnessFactor, ${g(PHASE3.lock)}, sLock);`);
    } else if (f.rubber && f.rubber2) {
        // R1 on P: 0.7·G(d, 1.1) + 0.3·brake·(G(d − 0.8, 0.25) + G(d + 0.8, 0.25)).
        out.rubber = [
            `float sD = vSurf.x - (sProf.r - 0.5) * ${g(lineSpan)};`,
            'float sStreakK = sNoiseL.b;',
            'float sRub = (0.7 * exp(-0.413 * sD * sD) + 0.3 * sProf.b * (exp(-8.0 * (sD - 0.8) * (sD - 0.8)) + exp(-8.0 * (sD + 0.8) * (sD + 0.8)))) * sHas;',
            `diffuseColor.rgb *= 1.0 - ${g(PHASE3.rubber)} * sRub;`,
        ];
        out.roughRubber = [`roughnessFactor = mix(roughnessFactor, ${g(PHASE3.line)}, 0.7 * sRub);`];
    }
    if (f.marbles && f.wear) {
        out.marbles = [
            'float sMarb = sWear.g * (0.45 + 0.55 * surfStep(0.62, sNoiseH.r, fwidth(sNoiseH.r)));',
            'diffuseColor.rgb *= 1.0 - 0.25 * sMarb;',
        ];
    }
    if (f.worn && f.lines) {
        // L3: tyres take the paint off the aggregate peaks first.
        out.paintWorn.push('sPaint *= 1.0 - 0.7 * (1.0 - smoothstep(0.2, 0.5, sCav)) * (0.3 + 0.7 * sRub);');
    }
    if (f.cracks) {
        // A6: sealed transverse cracks ("tar snakes"), 5 cm of glossy
        // bitumen: at most one per 7 m cell, meandering, across part or all
        // of the road; more of them the older the surface (uAge ≥ 0.5).
        out.afterLines.push(
            'float sCk = floor(vSurf.y / 7.0);',
            'float sCr = rand(vec2(sCk, 1.7));',
            'float sCd = vSurf.y - (sCk + 0.3 + 0.4 * rand(vec2(sCk, 2.3))) * 7.0 - 0.25 * sin(vSurf.x * 0.9 + 6.2832 * sCr) - 0.1 * (sNoiseL.g - 0.5);',
            'float sCx = (rand(vec2(sCk, 4.1)) - 0.5) * vSurf.z;',
            'float sCh = mix(0.35, 1.0, rand(vec2(sCk, 5.3))) * vSurf.z;',
            `float sCrk = surfBand(sCd, -0.025, 0.025, fwidth(sCd)${plusMotion}) * step(sCr, uAge - 0.35) * (1.0 - surfStep(sCh, abs(vSurf.x - sCx), sLw.x)) * surfStep(0.3, vSurf.z - abs(vSurf.x), sLw.x) * sHas;`,
            'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03), sCrk);'
        );
        out.roughLate.push('roughnessFactor = mix(roughnessFactor, 0.35, sCrk);');
    }
    if (f.furniture) {
        // A7: a manhole every 60 m cell (60 %), and ghost lane dashes.
        out.afterLines.push(
            'float sFc = floor(vSurf.y / 60.0);',
            'vec2 sFp = vec2((rand(vec2(sFc, 3.3)) - 0.5) * 2.0 * max(vSurf.z - 1.5, 0.0), (sFc + 0.2 + 0.6 * rand(vec2(sFc, 7.1))) * 60.0);',
            'float sFr = 0.3 + 0.1 * rand(vec2(sFc, 5.7));',
            'float sFd = length(vec2(vSurf.x, vSurf.y) - sFp);',
            'float sHole = surfBand(sFd, -1.0, sFr, length(sLw)) * step(rand(vec2(sFc, 9.1)), 0.6) * sHas;',
            'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045) * (0.8 + 0.4 * sNoiseH.b), sHole);',
            'diffuseColor.rgb *= 1.0 + 0.08 * surfBand(mod(vSurf.y, 12.0), 0.0, 3.0, sLw.y) * surfBand(abs(abs(vSurf.x) - vSurf.z / 3.0), 0.0, 0.06, sLw.x) * sHas;'
        );
        out.roughLate.push('roughnessFactor = mix(roughnessFactor, 0.35, sHole);');
    }
    if (f.edge2 > 0) {
        // G2: soil/grass boundary (noisy on B/H/U) and a 5 cm contact band.
        out.ground.push(
            'float sEg = abs(vSurf.x) - vSurf.z;',
            ...(f.edge2 > 1 ? [
                'float sSoil = (1.0 - smoothstep(0.0, 0.25 + 0.35 * sNoiseH.r, sEg)) * sHas;',
                `diffuseColor.rgb *= mix(vec3(1.0), vec3(${f.paved ? '0.843' : '0.88, 0.84, 0.76'}), sSoil);`,
            ] : [
                'float sSoil = (1.0 - surfStep(0.15, sEg, sLw.x)) * sHas;',
                `diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(${f.paved ? '0.479' : '0.55, 0.47, 0.36'}), sSoil);`,
            ]),
            'diffuseColor.rgb *= 1.0 - 0.4 * surfBand(sEg, 0.0, 0.05, sLw.x) * sHas;'
        );
    }
    if (f.turf) {
        // G5: astroturf band, linear (0.04, 0.13, 0.05).
        out.ground.push(
            'float sTurf = surfBand(abs(vSurf.x) - vSurf.z, uTurf.x, uTurf.y, sLw.x) * sHas;',
            'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.13, 0.05) * (0.9 + 0.2 * sNoiseL.g), sTurf);'
        );
    }
    if (f.mown) {
        // G1: 1.8 m stripes mown both ways: brightness follows the view
        // direction against the mowing direction (± the track tangent).
        out.ground.push(
            'float sMw = abs(vSurf.x) - vSurf.z - 1.5;',
            'vec2 sVw = normalize(cameraPosition.xz - vSurfWorld.xz);',
            'diffuseColor.rgb *= 1.0 + uMown.y * surfSq(sMw / uMown.x, fwidth(sMw) / uMown.x) * dot(sVw, vTan) * smoothstep(0.0, 0.4, sMw) * (1.0 - smoothstep(5.0, 6.0, sMw)) * sHas;'
        );
    }
    if (f.wear && kind === 'grass') {
        // G3: worn grass where cars run wide (exit marbles) and tyre tracks.
        out.ground.push(
            'float sVw3 = clamp(sWear.g * 1.5 + sWear.r * 0.6, 0.0, 1.0) * smoothstep(0.0, 0.4, abs(vSurf.x) - vSurf.z) * (0.6 + 0.4 * sNoiseL.b);',
            `diffuseColor.rgb *= mix(vec3(1.0), vec3(${f.paved ? '0.514' : '0.6, 0.5, 0.4'}), sVw3);`
        );
    }
    if (f.wear && kind === 'runoff') {
        // O4: tyre marks on the wide exits.
        out.ground.push('diffuseColor.rgb *= 1.0 - 0.45 * sWear.r - 0.25 * sWear.g;');
    }
    if (f.roPaint) {
        // O3: green or abrasive band (never kerb blocks), optional diagonal stripes.
        out.ground.push(
            'float sRe = abs(vSurf.x) - vSurf.z;',
            'float sRp = surfBand(sRe, uRoPaint.x, uRoPaint.y, sLw.x) * sHas;',
            'float sRq = (vSurf.y + sRe) / 2.4;',
            'float sRs = uRoPaint.z * surfBand(fract(sRq), 0.0, 0.5, fwidth(sRq));',
            'diffuseColor.rgb = mix(diffuseColor.rgb, mix(uRoColor, uRoStripe, sRs), sRp);'
        );
        out.roughLate.push('roughnessFactor = mix(roughnessFactor, 0.85, sRp);');
    }
    if (f.turf) {
        out.roughLate.push('roughnessFactor = mix(roughnessFactor, 0.8, sTurf);');
    }
    if (f.wear && kind === 'kerb') {
        // K4: black smears where the racing line clips the kerb.
        out.ground.push('diffuseColor.rgb *= 1.0 - 0.55 * sWear.r;');
    }
    if (f.ribs) {
        // K2: 0.15 m ribs, 4 mm deep, faded (and turned into roughness) once
        // the pitch is under ~3 px; valleys hold dirt (×0.85).
        out.ground.push(
            `float sRibS = vMapUv.y / ${uvpm};`,
            `float sRibF = (1.0 - smoothstep(0.35, 0.6, (fwidth(sRibS)${plusMotion}) / 0.15)) * step(0.06, vMapUv.x);`,
            'diffuseColor.rgb *= 1.0 - 0.15 * sRibF * (0.5 + 0.5 * cos(sRibS * 41.8879));'
        );
        // Surface gradient (Mikkelsen 2020): n − dH/ds · ∇s, in view space.
        out.ribs = [
            '#include <normal_fragment_maps>',
            '{',
            '    vec3 a = dFdx(-vViewPosition);',
            '    vec3 b = dFdy(-vViewPosition);',
            '    vec3 r1 = cross(b, normal);',
            '    vec3 r2 = cross(normal, a);',
            '    float d = dot(a, r1);',
            '    vec3 g = (dFdx(sRibS) * r1 + dFdy(sRibS) * r2) / (abs(d) < 1e-12 ? 1e-12 : d);',
            '    normal = normalize(normal - 0.0838 * sin(sRibS * 41.8879) * sRibF * g);',
            '    roughnessFactor = mix(roughnessFactor, min(1.0, roughnessFactor + 0.12), (1.0 - sRibF) * step(0.06, vMapUv.x));',
            '}',
        ];
    }
    if (f.wet === 'full' && f.water && f.wear) {
        // W1: water gathers at the low edges and in dips, less on the line.
        out.wet = [
            'float sPuddle = smoothstep(0.3, 0.55, sWear.a * (0.45 + 0.9 * (sNoiseL.a * 0.6 + sNoiseH.b * 0.4))) * uWet * sHas;',
            'float sWetK = uWet * mix(0.55, 1.0, sPuddle);',
            'diffuseColor.rgb *= mix(1.0, 0.42, sWetK);',
        ];
    } else if (f.wet === 'full' && f.water) {
        // W1 on P: the profile's flatness × an ALU edge term.
        out.wet = [
            'float sPuddle = smoothstep(0.3, 0.55, sProf.a * max(0.25, smoothstep(0.6, 1.0, abs(vSurf.x) / max(vSurf.z, 0.5))) * (0.3 + sNoiseL.a)) * uWet * sHas;',
            'float sWetK = uWet * mix(0.55, 1.0, sPuddle);',
            'diffuseColor.rgb *= mix(1.0, 0.42, sWetK);',
        ];
    }

    // ── roughnessmap_fragment: W2 layered wet ──
    if (f.wet === 'full' && f.wet2) {
        // The film covers everything, puddles and paint go glossier.
        const film = `mix(${g(PHASE3.film)}, ${g(PHASE3.puddle)}, sPuddle)`;
        out.roughWet = `roughnessFactor = mix(roughnessFactor, ${f.lines ? `mix(${film}, ${g(PAINT.wetRoughness)}, sPaint)` : film}, uWet);`;
    } else if (f.wet === 'sheen' && f.wet2) {
        out.roughWet = `roughnessFactor = mix(roughnessFactor, ${g(PHASE3.kerbWet)}, sWetK);`;
    }

    // ── lights_fragment_begin: the sun in the rain (W2) ──
    if (f.wet2) {
        // Rain spreads the point sun over the cloud deck (sunDeckFactor): the
        // film, the puddles and the wet kerb show no clipped sun disc or
        // streak. The direct sum is scaled: by day the sun is the road's only
        // direct light but for the brief exhaust flash. Skipped at a share of
        // 1 (dry, and night, so the floodlights keep their whole lobe), which
        // leaves those frames exactly as before.
        out.direct = [
            '#if defined( RE_IndirectSpecular )',
            'if (uSunSpecular < 1.0) {',
            '    float sSa = material.roughness * material.roughness;',
            `    float sSw = sSa + ${g(SUN_DECK_ALPHA)} * (1.0 - uSunSpecular);`,
            '    reflectedLight.directSpecular *= uSunSpecular * (sSa * sSa) / (sSw * sSw);',
            '}',
            '#endif',
        ];
    }

    // ── normal_fragment_maps: A2 micro tile in place of the second tap ──
    if (f.micro) {
        // The relief fades with the footprint like the albedo; its variance
        // (S3: the mips' shortened normals) keeps the distance fade alone,
        // so far asphalt stays as rough as before.
        out.normalMicro.push(
            '    {',
            '        float sDetailK = 0.6 * (1.0 - smoothstep(25.0, 60.0, length(vViewPosition)));',
            '        vec3 sN2 = sMicro.xyz * 2.0 - 1.0;',
            '        mapN.xy += sN2.xy * (sDetailK * sMicroK);'
        );
        if (specAA) {
            out.normalMicro.push('        sVar += sDetailK * sDetailK * surfTapVar(sN2);');
        }
        out.normalMicro.push('    }');
    }

    // ── lights_fragment_maps: W3 reflection occluder ──
    if (f.occl > 0) {
        // The part of the mirror lobe under the horizon (backdrop, the baked
        // row on B/H/U, the analytic street wall) sees the lit occluders, not
        // the sky.
        const occl = [
            '#include <lights_fragment_maps>',
            '#if defined( RE_IndirectSpecular )',
            ...(f.wet2 ? ['radiance *= uWetEnv;'] : []),
            '{',
            '    vec3 sRw = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);',
            '    float sOw = 0.02 + 0.3 * material.roughness * material.roughness;',
            '    float sHor = uOccBackdrop;',
        ];
        if (horizon) {
            occl.push(
                '    vec4 sHz = texture2D(tProfile, vec2(vSurf.y * uProfileScale + uProfileOffset, 0.75));',
                '    float sC = dot(sRw.xz, sTanW);',
                '    float sS = dot(sRw.xz, sNorW);',
                '    vec4 sWq = max(vec4(sC, -sC, -sS, sS), 0.0);',
                '    sWq *= sWq;',
                '    sHor = max(sHor, sin(dot(sHz, sWq) / max(dot(sWq, vec4(1.0)), 1e-5) * 0.7854));'
            );
        }
        occl.push('    float sOcc = 1.0 - smoothstep(sHor - sOw, sHor + sOw, sRw.y);');
        if (f.wall) {
            occl.push(
                '    float sLr = dot(sRw.xz, sNorW);',
                '    sLr = sLr < 0.0 ? min(sLr, -1e-3) : max(sLr, 1e-3);',
                `    float sTw = (sign(sLr) * (vSurf.z + ${g(STREET_WALL.offset)}) - vSurf.x) / sLr;`,
                '    float sHt = sTw * sRw.y;',
                `    float sTop = smoothstep(${g(STREET_WALL.wall)} - 0.1, ${g(STREET_WALL.wall)} + 0.1, sHt);`,
                `    sOcc = max(sOcc, (1.0 - sTop + ${g(STREET_WALL.fenceCover)} * sTop * (1.0 - smoothstep(${g(STREET_WALL.fence)} - 0.2, ${g(STREET_WALL.fence)} + 0.2, sHt))) * step(0.0, sHt) * step(sTw, 80.0));`
            );
        }
        // Glossy lobes only: a rough (dry) lobe already integrates the env's
        // own lower hemisphere, so occluding it again double-darkens it.
        occl.push('    radiance = mix(radiance, uOccColor, sOcc * sHas * (1.0 - smoothstep(0.3, 0.6, material.roughness)));', '}', '#endif');
        out.occl = occl;
    } else if (f.wet2) {
        // W2 without the occluders (the kerb): the film's sky alone.
        out.occl = ['#include <lights_fragment_maps>', '#if defined( RE_IndirectSpecular )', 'radiance *= uWetEnv;', '#endif'];
    }

    return out;
}

/**
 * A number as a GLSL float literal (always with a decimal point), as
 * surfaceShader writes them.
 *
 * @param {number} value
 * @returns {string}
 */
function glslFloat(value) {
    const text = String(value);

    return text.includes('.') || text.includes('e') ? text : `${text}.0`;
}
