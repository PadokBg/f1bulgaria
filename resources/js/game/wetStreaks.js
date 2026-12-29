import * as THREE from 'three';

import { isRescueTier } from './renderTier.js';

/**
 * Wet road streaks (ultra U2 §5.8, car-ahead spec 3): on a wet track every
 * rain light, floodlight and gantry light lays a long, soft reflection on
 * the road toward the eye. The wet asphalt (surfaceShader.js) reflects only
 * the environment map, never an emissive source, so without these a rain
 * light in the spray has no light on the road under it.
 *
 * One instanced draw of ground quads, each anchored on the road under its
 * source (y + 0.006, polygon offset like the blob shadow) and aimed along
 * the horizontal direction to the camera, sloped from the source's ground to
 * the ground under the eye (`ground[0]`, the followed car's road height, so
 * a streak does not sink into a climbing road): length 2.5 + 6·wet m, width by
 * kind at the source (0.25 m the centre rain light, 0.1 m an endplate lamp),
 * Gaussian across and e^(−3x) along (faded to 0 over its last quarter, so
 * no end of the quad shows), brightness I · weight(kind) · gain · wet ·
 * Schlick(view angle from the road's normal, F0 0.02). Additive in colour; the
 * scene's alpha (the cockpit coverage and rigidity mask) is left alone.
 *
 * What makes it read as a reflection and not as a painted bar (01.10 visual
 * review of Vegas wet at night: three even, saturated red rails per car):
 *   - the glossy lobe has a fixed angular width across, so on screen a
 *     reflection is a near-constant-width column, not a rail widening toward
 *     the eye: the quad's world width follows the distance from the eye
 *     (× d(point)/d(source), clamped 0.25–3);
 *   - the water film's ripples break it into bands across the column: a
 *     two-octave value noise in the streak's frame (cells 0.9 widths across ×
 *     0.8 m along; brightness 0.25–1.35, mean ≈ 0.8) that drifts toward the
 *     eye at 1.2 m/s (held under flicker-safe) and fades out over 20–45 m,
 *     before its cells get small enough to alias;
 *   - an endplate strip is a thin LED beside the rain light: weight 0.3;
 *   - the camera opens 3 EV at night (cameraModel PRESET_EV.night), so a
 *     gain tuned on a wet day (0.45) lands 8× brighter on screen there; at
 *     night the gain is the spec's 0.18 (`night` at creation).
 *
 * Standing sources (floodlights and gantry lights, U-ROAD's
 * nightLights.emitters) hang metres above the road: their record carries the
 * lamp's height and its intensity in candela. A high lamp's mirror image on
 * the road lies at the specular point P = eye + (lamp − eye)·e/(e + h) (eye
 * height e and lamp height h over the road under the eye), close to the
 * viewer, and its glossy smear runs from there toward the lamp: such a streak
 * points away from the eye, rising softly up to P and fading beyond it. A
 * negative width in the instance data selects that profile and is an angle:
 * the quad is angle × its distance from the eye wide, and it starts no nearer
 * than nearCut (2.5 m): from the cockpit P lies ~2 m ahead, and a metric width
 * and start there drew quads over half the screen (1.5 M fragments at 1080p
 * for Vegas' floodlights, most of them under the cockpit). A lamp lower than
 * the eye keeps the car lamps' streak (from under the lamp toward the eye).
 * Candela come onto the rain lights' scale through WET_STREAKS.candela.
 * A gantry's signal LEDs are point sources: a thin column each (angle
 * 0.012) at a fifth of their candela. At a floodlight's 0.05 and full
 * weight the five 640 cd columns of a lit start gantry merged into one
 * saturated red cloud about 2.5 car widths across, and from the chase eye
 * its specular point lies on the car (a mirror point a third of the way to
 * a 6.5 m lamp): the car read as burning, on phones and desktop (step 6).
 *
 * Phones (no bloom, the car ~5% of the width at speed): the car lamps'
 * streaks are shorter and dimmer (`phone`), so a wet rear stays a car with
 * red reflections under it and not a neon blob 2–3× its height.
 *
 * Photosensitivity (D10): raceLife hands its rain lights in as their mean,
 * without the pattern. A flashing standing source (a floodlight, a gantry
 * light) reaches the road as its mean plus at most 30% of its swing, and
 * steady under flicker-safe, on a mean kept here per source position.
 *
 * Behind visualsV2; never on the rescue tier (no mesh, no program: inert).
 * Pre-created hidden so the warm-up compiles it; hidden at once when dry.
 * A frame allocates nothing.
 */

/**
 * Source record (raceLife EMITTER_FLOATS): x, y, z, r, g, b (linear), intensity, kind. For the car lamps
 * (RAIN, SIDE) y is the ground under the lamp and the intensity its core (≈ 1 lit); for standing sources
 * (FLOOD, GANTRY) y is the lamp's own height and the intensity in candela.
 */
export const WET_STREAK_FLOATS = 8;

/** Source kinds (raceLife EMITTER_KIND): the rain light, a floodlight, a gantry light, an endplate lamp. */
export const WET_STREAK_KIND = Object.freeze({ RAIN: 0, FLOOD: 1, GANTRY: 2, SIDE: 3 });

export const WET_STREAKS = Object.freeze({
    max: 18,
    phoneMax: 6,
    /** Above the road (m), with polygon offset −2 (the blob's). */
    lift: 0.006,
    length: 2.5,
    lengthWet: 6,
    /** Streak width (m) per kind at its source: RAIN, FLOOD, GANTRY, SIDE (the quad then follows the distance from the eye). */
    widths: Object.freeze([0.25, 0.35, 0.3, 0.1]),
    /**
     * A high standing lamp's sheen width as an angle (rad, per kind as `widths`): the quad is
     * angle × its distance from the eye wide, so a floodlight's column is as wide on screen
     * onboard (eye 1 m, P ~2 m away) as in chase (eye 3.4 m, P ~6 m: ≈ the 0.35 m it had).
     */
    angles: Object.freeze([0, 0.06, 0.012, 0]),
    /** A high lamp's sheen starts no nearer the eye than this (m, horizontal). */
    nearCut: 2.5,
    /**
     * Share of the source's intensity per kind: an endplate strip is a thin LED beside the rain light [E];
     * a gantry LED pod (640 cd lit) lands at ≈ 2× a rain light's streak by day.
     */
    weights: Object.freeze([1, 1, 0.2, 0.3]),
    /** Phones: the car lamps' (RAIN, SIDE) streak length and brightness × these. */
    phone: Object.freeze({ length: 0.6, gain: 0.6 }),
    /**
     * I · weight · gain · wet · Schlick, by day. The spec's 0.18 left the
     * streak of a rain light 15 m ahead at Spa barely visible behind its car
     * in the game's wet grade (evidence spa-wet-diag2 vs diag3); 0.45 [E]
     * reads as the footage.
     */
    gain: 0.45,
    /**
     * At night (the night preset opens the camera 3 EV, ×8 on screen): the
     * spec's 0.18, so a rain light's streak stays a red sheen under the car,
     * not a saturated bar (evidence vegas-wet-night-1001b t26).
     */
    gainNight: 0.18,
    /**
     * Desktop Low, the car lamps' gain by day and by night. That tier has no
     * picture pass, so a streak is added to a picture that is already encoded:
     * the same light showed there up to three times as strong as on High, and
     * its soft sides as the edges of a bar (the lab's wet Spa, 22.12). 0.08
     * lays High's red.
     */
    gainLow: 0.08,
    /**
     * The rain light's streak starts this much farther under the car (m), away
     * from the eye. It begins with a straight line across the road, which
     * showed behind the car; from 0.8 m on the diffuser hides it from the
     * chase camera (rays through the car file). Its light behind the lamp is
     * what it was: brighter at its start by the fall over these metres.
     */
    underCar: 0.85,
    /** Sources farther than this from the camera draw no streak (m). */
    range: 150,
    /**
     * Standing flashing sources: their mean over meanTau s (a 4 Hz on/off
     * source keeps a ±5% ripple on it), the swing ≤ swing × mean (0 under
     * flicker-safe).
     */
    meanTau: 1.2,
    swing: 0.3,
    /** The quad spans ± spread widths across (the Gaussian's tails). */
    spread: 1.5,
    /**
     * Standing sources' candela onto the rain lights' scale [E]: a 440 cd
     * floodlight head reads 7.3. At 1/40 (11) with a 0.6 m uniform profile
     * and the day gain the sheen of a Vegas floodlight was a hard white slab
     * (evidence vegas-wet-night-1001 t26); at 1/440 a grey smear that hardly
     * showed (-1001b). The narrow, tapered, broken-up profile with the night
     * gain carries more light without the slab.
     */
    candela: 1 / 60,
    /** The eye's height over the road when Game has not given `ground` (m). */
    eyeHeight: 1,
    /**
     * A high lamp's sheen is soft at both ends: it starts this share of its
     * length nearer the eye than the specular point and rises over it
     * (smoothstep), then falls off as e^(−3x). Car lamps start at full under
     * their car (the car hides that end).
     */
    rise: 0.3,
    /**
     * The water film's breakup: value-noise cells across (in widths) and
     * along (m), its drift toward the eye (m/s; held under flicker-safe), and
     * the distance band (m) over which it fades to a smooth streak before
     * the cells alias.
     */
    breakup: Object.freeze({ across: 0.9, along: 0.8, drift: 1.2, fadeFrom: 20, fadeTo: 45 }),
    /** The quad's world width × d(point)/d(source), clamped (a near-constant screen width). */
    taper: Object.freeze({ min: 0.25, max: 3 }),
});

const STRIDE = 16;

/** A standing source's mean is forgotten after this long unseen (s). */
const STALE = 0.5;

const BREAKUP = WET_STREAKS.breakup;

/** Whether `tier` (renderTier.js, its result or its letter) is desktop Low. */
const isLowTier = (tier) => (tier?.tier ?? tier) === 'L';

// aStreakA: anchor xyz, length | aStreakB: aim xz, signed width, brightness |
// aStreakC: colour, slope | aStreakD: seed (the breakup's offset), unused ×3.
const VERTEX = /* glsl */ `
    attribute vec4 aStreakA;
    attribute vec4 aStreakB;
    attribute vec4 aStreakC;
    attribute vec4 aStreakD;
    uniform vec2 uBreakup;
    varying vec3 vStreak;
    varying vec3 vColor;
    varying vec3 vBreak;
    #include <fog_pars_vertex>
    void main() {
        float along = position.y + 0.5;
        vec2 dir = aStreakB.xy;
        float metres = along * aStreakA.w;
        vec3 base = aStreakA.xyz + vec3(dir.x, aStreakC.w, dir.y) * metres;
        float eyeDistance = length(cameraPosition.xz - base.xz);
        float taper = clamp(eyeDistance / max(length(cameraPosition.xz - aStreakA.xz), 0.5), ${WET_STREAKS.taper.min.toFixed(2)}, ${WET_STREAKS.taper.max.toFixed(2)});
        // A car lamp: its width at the source × the taper; a high standing lamp (negative): an angle × the distance.
        float halfWidth = aStreakB.z > 0.0 ? aStreakB.z * taper : -aStreakB.z * max(eyeDistance, 0.3);
        float across = position.x * 2.0 * ${WET_STREAKS.spread.toFixed(1)};
        vec3 world = base + vec3(-dir.y, 0.0, dir.x) * (across * halfWidth);
        vec4 mvPosition = viewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        vStreak = vec3(across, along, step(aStreakB.z, 0.0));
        float cosView = max(normalize(cameraPosition - world).y, 0.0);
        vColor = aStreakC.rgb * aStreakB.w * (0.02 + 0.98 * pow(1.0 - cosView, 5.0));
        vBreak = vec3(across / ${BREAKUP.across.toFixed(2)} + aStreakD.x * 13.0,
            (metres - uBreakup.y * ${BREAKUP.drift.toFixed(2)}) / ${BREAKUP.along.toFixed(2)} + aStreakD.x * 7.0,
            uBreakup.x * (1.0 - smoothstep(${BREAKUP.fadeFrom.toFixed(1)}, ${BREAKUP.fadeTo.toFixed(1)}, length(mvPosition.xyz))));
        #include <fog_vertex>
    }
`;

const FRAGMENT = /* glsl */ `
    varying vec3 vStreak;
    varying vec3 vColor;
    varying vec3 vBreak;
    #include <fog_pars_fragment>
    float streakHash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
    }
    float streakNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(streakHash(i), streakHash(i + vec2(1.0, 0.0)), u.x), mix(streakHash(i + vec2(0.0, 1.0)), streakHash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    void main() {
        float rise = vStreak.z > 0.5 ? smoothstep(0.0, ${WET_STREAKS.rise.toFixed(2)}, vStreak.y) : 1.0;
        float film = 0.65 * streakNoise(vBreak.xy) + 0.35 * streakNoise(vBreak.xy * 2.3 + 5.1);
        float breakup = mix(1.0, 0.25 + 1.1 * film, vBreak.z);
        // The far end fades to 0 over the last quarter: e^(−3) alone left a 5% step where the quad stops.
        float end = 1.0 - smoothstep(0.75, 1.0, vStreak.y);
        gl_FragColor = vec4(vColor * (rise * end * breakup * exp(-2.0 * vStreak.x * vStreak.x - 3.0 * vStreak.y)), 1.0);
        vec3 unfogged = gl_FragColor.rgb;
        #include <fog_fragment>
        #ifdef USE_FOG
            gl_FragColor.rgb = unfogged * (1.0 - fogFactor);
        #endif
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
    }
`;

/**
 * @param {{scene: THREE.Object3D, lowPower?: boolean, renderTier?: object|string|null, quality?: object|null, visualsV2?: boolean,
 *   night?: boolean}} options  night: the circuit's night preset (Game: atmosphere.night), the night gain
 * @returns {{mesh: THREE.InstancedMesh|null, count: number,
 *   update: (dt: number, camera: THREE.Camera, wet: number, emitters: Float32Array|null, count: number,
 *     extra?: Float32Array|null, extraCount?: number) => void,
 *   setFlickerSafe: (value: boolean) => void, setTier: (tier: object|string|null) => void, dispose: () => void}}
 */
export function createWetStreaks(options) {
    const lowPower = options.lowPower === true;
    if (options.visualsV2 !== true || isRescueTier({ renderTier: options.renderTier ?? null, lowPower, quality: options.quality ?? null })) {
        return { mesh: null, count: 0, update() {}, setFlickerSafe() {}, setTier() {}, dispose() {} };
    }
    const max = lowPower ? WET_STREAKS.phoneMax : WET_STREAKS.max;
    const gain = options.night === true ? WET_STREAKS.gainNight : WET_STREAKS.gain;
    // Eight rows along, so the taper follows the distance and the across varying stays even on the trapezoid.
    const geometry = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1, 1, 8));
    const array = new Float32Array(max * STRIDE);
    const buffer = new THREE.InstancedInterleavedBuffer(array, STRIDE, 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aStreakA', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    geometry.setAttribute('aStreakB', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
    geometry.setAttribute('aStreakC', new THREE.InterleavedBufferAttribute(buffer, 4, 8));
    geometry.setAttribute('aStreakD', new THREE.InterleavedBufferAttribute(buffer, 4, 12));
    geometry.instanceCount = max;
    const material = new THREE.ShaderMaterial({
        name: 'wet-streaks',
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uBreakup: { value: new THREE.Vector2(1, 0) } },
        transparent: true,
        depthTest: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        fog: true,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, max);
    mesh.name = 'wet-streaks';
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    options.scene.add(mesh);

    // The nearest sources this frame: their record index, which list (0 or the extra 1), horizontal distance².
    const picked = new Int32Array(max);
    const pickedList = new Uint8Array(max);
    const pickedD2 = new Float64Array(max);
    // Standing sources' means, keyed by position: x, z, mean, seconds since seen (unused slots start stale).
    const means = new Float64Array(max * 2 * 4);
    for (let slot = 3; slot < means.length; slot += 4) {
        means[slot] = STALE;
    }
    let flickerSafe = false;
    // A session that falls back to the rescue tier draws no streak (its program is not R's).
    let rescue = false;
    let low = isLowTier(options.renderTier);
    // uBreakup: x the breakup's depth (1; tests set 0 for the smooth profile), y its drift clock (s),
    // held under flicker-safe. A Vector2: a double stored on a shared { value } uniform map boxes every frame.
    const breakupUniform = material.uniforms.uBreakup.value;

    const api = {
        mesh,
        /** Streaks drawn this frame. */
        count: 0,
        /**
         * The road height under the eye (m), written by Game each frame (the
         * followed car's root y): each streak slopes from its source's ground
         * to it. NaN: flat streaks.
         */
        ground: new Float64Array([NaN]),

        /**
         * One frame (frame paths only: the means step here).
         *
         * @param {number} dt
         * @param {THREE.Camera} camera
         * @param {number} wet  0..1 (0: hidden at once)
         * @param {Float32Array|null} emitters  WET_STREAK_FLOATS per source (raceLife.lampEmitters)
         * @param {number} count  Sources in `emitters`
         * @param {Float32Array|null} [extra]  A second source list (U-ROAD's floodlights and gantries)
         * @param {number} [extraCount]
         */
        update(dt, camera, wet, emitters, count, extra = null, extraCount = 0) {
            let n = 0;
            if (wet > 0 && !rescue) {
                n = pick(camera, emitters, count, 0, 0);
                n = pick(camera, extra, extraCount, n, 1);
            }
            api.count = n;
            mesh.count = n;
            mesh.visible = n > 0;
            if (n === 0) {
                return;
            }
            const cx = camera.position.x;
            const cy = camera.position.y;
            const cz = camera.position.z;
            const length = WET_STREAKS.length + WET_STREAKS.lengthWet * (wet < 1 ? wet : 1);
            const carLength = lowPower ? length * WET_STREAKS.phone.length : length;
            const k = dt > 0 ? 1 - Math.exp(-dt / WET_STREAKS.meanTau) : 0;
            if (!flickerSafe && dt > 0) {
                breakupUniform.y += dt;
            }
            // The road under the eye: the standing sources' streaks lie on it.
            const ground = api.ground[0];
            const plane = ground === ground ? ground : cy - WET_STREAKS.eyeHeight;
            const eyeHeight = cy - plane > 0.3 ? cy - plane : 0.3;
            for (let s = 0; s < n; s++) {
                const list = pickedList[s] === 0 ? emitters : extra;
                const at = picked[s] * WET_STREAK_FLOATS;
                const x = list[at];
                const z = list[at + 2];
                let kind = list[at + 7] | 0;
                kind = kind >= 0 && kind < 4 ? kind : 0;
                const standing = kind === WET_STREAK_KIND.FLOOD || kind === WET_STREAK_KIND.GANTRY;
                let intensity = list[at + 6];
                if (standing) {
                    // Standing sources: their mean plus a limited swing (steady under flicker-safe).
                    const slot = meanSlot(x, z, intensity);
                    const mean = means[slot + 2] + (intensity - means[slot + 2]) * k;
                    means[slot + 2] = mean;
                    means[slot + 3] = 0;
                    let swing = flickerSafe ? 0 : intensity - mean;
                    const limit = WET_STREAKS.swing * mean;
                    swing = swing > limit ? limit : swing < -limit ? -limit : swing;
                    intensity = (mean + swing) * WET_STREAKS.candela;
                }
                let dx = cx - x;
                let dz = cz - z;
                const d = Math.sqrt(dx * dx + dz * dz);
                dx = d > 1e-4 ? dx / d : 0;
                dz = d > 1e-4 ? dz / d : 1;
                // A car lamp: from the ground under it toward the eye, never past it.
                let ax = x;
                let ay = list[at + 1];
                let az = z;
                let reach = standing ? (length < d ? length : d) : carLength < d ? carLength : d;
                // A negative width selects the soft two-sided profile (the shader's rise).
                let width = WET_STREAKS.widths[kind];
                // The road's rise per metre toward the eye (clamped to a steep 20%).
                let slope = d > 1 ? (ground - ay) / d : 0;
                slope = slope > 0.2 ? 0.2 : slope < -0.2 ? -0.2 : slope === slope ? slope : 0;
                if (standing) {
                    ay = plane;
                    slope = 0;
                    const high = list[at + 1] - plane;
                    if (high > eyeHeight) {
                        // A high lamp: its sheen rises up to the specular point P on the road and
                        // runs on from there away from the eye, toward the lamp.
                        const toP = (eyeHeight / (eyeHeight + high)) * d;
                        const rest = d - toP;
                        const ahead = length < rest ? length : rest;
                        // The rising part: `rise` of the whole, starting no nearer the eye than a fifth of the way to P,
                        // and never nearer than nearCut (the road under the car or the cockpit: a quad there fills
                        // the bottom of the screen for nothing).
                        let back = (ahead * WET_STREAKS.rise) / (1 - WET_STREAKS.rise);
                        back = back < 0.8 * toP ? back : 0.8 * toP;
                        const start = toP - back > WET_STREAKS.nearCut ? toP - back : WET_STREAKS.nearCut;
                        ax = cx - dx * start;
                        az = cz - dz * start;
                        dx = -dx;
                        dz = -dz;
                        reach = toP + ahead > start ? toP + ahead - start : 0;
                        // Negative: the two-sided profile, and an angular width (rad): the glossy lobe's
                        // spread, the same on screen from a chase camera and from the cockpit.
                        width = -WET_STREAKS.angles[kind];
                    }
                } else if (kind === WET_STREAK_KIND.RAIN) {
                    ax -= dx * WET_STREAKS.underCar;
                    ay -= slope * WET_STREAKS.underCar;
                    az -= dz * WET_STREAKS.underCar;
                    // The shader's e^(-3x) over the metres before the lamp (an eye on top of it: at most 3.6).
                    intensity *= Math.exp((3 * WET_STREAKS.underCar) / (reach > 2 ? reach : 2));
                }
                const o = s * STRIDE;
                array[o] = ax;
                array[o + 1] = ay + WET_STREAKS.lift;
                array[o + 2] = az;
                array[o + 3] = reach;
                array[o + 4] = dx;
                array[o + 5] = dz;
                array[o + 6] = width;
                array[o + 7] = intensity * WET_STREAKS.weights[kind] * (low && !standing ? WET_STREAKS.gainLow : gain) * wet * (lowPower && !standing ? WET_STREAKS.phone.gain : 1);
                array[o + 8] = list[at + 3];
                array[o + 9] = list[at + 4];
                array[o + 10] = list[at + 5];
                array[o + 11] = slope;
                // The breakup's offset: a standing lamp's from its fixed position (its own pattern,
                // steady while it is drawn); car lamps move, so theirs is per kind (the endplates differ
                // from the rain light; one car's streaks share the road's ripples).
                let seed = standing ? Math.sin(x * 12.9898 + z * 78.233) * 43758.5453 : kind * 0.37;
                seed -= Math.floor(seed);
                array[o + 12] = seed;
            }
            // Seconds since each mean's source was drawn: a stale one's slot is reused.
            for (let slot = 0; slot < means.length; slot += 4) {
                means[slot + 3] += dt;
            }
            buffer.needsUpdate = true;
        },

        /** @param {boolean} value  „Без мигащи ефекти" (D10): standing sources' streaks steady, the breakup's drift held */
        setFlickerSafe(value) {
            flickerSafe = value === true;
        },

        /** @param {object|string|null} tier  Game's render tier (setQuality): none on the rescue tier, gainLow on Low */
        setTier(tier) {
            low = isLowTier(tier);
            rescue = isRescueTier({ renderTier: tier ?? null, lowPower });
            if (rescue) {
                api.count = 0;
                mesh.count = 0;
                mesh.visible = false;
            }
        },

        dispose() {
            mesh.removeFromParent();
            mesh.dispose();
            geometry.dispose();
            material.dispose();
        },
    };

    return api;

    /**
     * Merges list `which`'s sources into the `max` nearest the camera within
     * range (horizontal), kept in `picked` by distance.
     *
     * @param {THREE.Camera} camera
     * @param {Float32Array|null} emitters
     * @param {number} count
     * @param {number} n  Already picked
     * @param {number} which  0 the main list, 1 the extra one
     * @returns {number} Picked now
     */
    function pick(camera, emitters, count, n, which) {
        if (emitters === null || !(count > 0)) {
            return n;
        }
        const cx = camera.position.x;
        const cz = camera.position.z;
        const range2 = WET_STREAKS.range * WET_STREAKS.range;
        for (let i = 0; i < count; i++) {
            const at = i * WET_STREAK_FLOATS;
            // A dark standing source still counts (it may be flashing: its mean must see the dark half).
            const kind = emitters[at + 7];
            if (!(emitters[at + 6] > 0) && kind !== WET_STREAK_KIND.FLOOD && kind !== WET_STREAK_KIND.GANTRY) {
                continue;
            }
            const dx = emitters[at] - cx;
            const dz = emitters[at + 2] - cz;
            const d2 = dx * dx + dz * dz;
            if (!(d2 < range2)) {
                continue;
            }
            // Insertion into the sorted short list.
            let slot = n < max ? n : max;
            while (slot > 0 && pickedD2[slot - 1] > d2) {
                slot--;
            }
            if (slot >= max) {
                continue;
            }
            for (let k = (n < max ? n : max - 1); k > slot; k--) {
                picked[k] = picked[k - 1];
                pickedList[k] = pickedList[k - 1];
                pickedD2[k] = pickedD2[k - 1];
            }
            picked[slot] = i;
            pickedList[slot] = which;
            pickedD2[slot] = d2;
            if (n < max) {
                n++;
            }
        }
        return n;
    }

    /** The means slot of the standing source at (x, z): found, or the stalest one reset to `intensity`. */
    function meanSlot(x, z, intensity) {
        let stalest = 0;
        for (let slot = 0; slot < means.length; slot += 4) {
            if (means[slot] === x && means[slot + 1] === z && means[slot + 3] < STALE) {
                return slot;
            }
            if (means[slot + 3] > means[stalest + 3]) {
                stalest = slot;
            }
        }
        means[stalest] = x;
        means[stalest + 1] = z;
        means[stalest + 2] = intensity;
        means[stalest + 3] = 0;
        return stalest;
    }
}
