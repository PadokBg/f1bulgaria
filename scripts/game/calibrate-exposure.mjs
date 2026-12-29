/**
 * Exposure keys for the metered auto-exposure (ultra plan camera spec §2.3):
 * the median metered scene EV per circuit and camera profile outside tunnels,
 * and the tunnel darkness D (median EV outside − inside).
 *
 *   node scripts/game/calibrate-exposure.mjs [--tracks=monza,monaco] [--profiles=onboard,chase,tv]
 *
 * The reference meter (--meter=reference, the default until U-POST's GPU
 * meter is wired into Game): the §2.2 stage-A weights (cockpit coverage,
 * near-field reject onboard, centre region, sky weight, luminance clamp)
 * evaluated on the composer's scene target right after the scene pass
 * (before bloom composites into it), read back synchronously and reduced on
 * the CPU. Its constants are cameraExposure.js's METER when that module
 * exists (U-POST), else the plan values (plan v2 §5.10). Calibration only:
 * the synchronous readback would stall a real frame. --meter=game reads the
 * game's own meter (Game.lastMeterReading, which Game's #updateExposure keeps
 * from game.exposureMeter.poll() every frame) so the keys match what the
 * integrator sees.
 *
 * Weathers: --weathers=dry,wet also meters every circuit wet and writes each
 * profile's wet key drop (dry key − wet key): the metered AE lowers its key
 * by that much in the rain, so a typical wet frame keeps the weather's own
 * exposure (c ≈ 0). --tunnel-lit meters with P0 on (game.setTunnelLit) and
 * writes the lit tunnel darkness instead of today's. Both need the U2 Game
 * wiring: --game-dir=<dir> points the harness at a scratch-wired copy of
 * resources/js/game (the build cache is bypassed for it).
 *
 * Output goes to --out (default: a temp dir): calibration.json with every
 * sample, and exposureKeys.js in the generated format. --merge=<json> keeps
 * the circuits of an earlier calibration.json that this run does not redo.
 * Only --write copies exposureKeys.js into resources/js/game/.
 *
 * Eased state (the cockpit's tunnel light, 10/s; a future integrator) needs
 * time after a seek: samples whose car is within PORTAL_ZONE of a tunnel
 * drive in from --portal-settle seconds earlier instead of jumping there.
 * A dead game (no scene pass for a sample), a failed game or page errors
 * fail the circuit rather than being dropped as unmetered samples.
 *
 * Options (defaults in brackets):
 *   --tracks=monza,monaco   slugs, or `all` (every circuit with an official ghost)
 *   --profiles=onboard,chase,tv
 *   --samples=48            evenly spaced lap positions per profile
 *   --tunnel-samples=8      extra positions inside a tunnel (circuit.tunnel), for D
 *   --settle=4              frames rendered after each seek; the meter reads the last
 *   --portal-settle=0.6     seconds driven into samples near a tunnel (0 = plain seek)
 *   --allow-errors          calibrate even if the page logs errors
 *   --preset=high           quality preset (composer presets only: medium, high, ultra, auto)
 *   --size=960x540          viewport; the meter is 64×36 regardless
 *   --gpu=hw                hw | swiftshader
 *   --meter=reference       reference | game (game: once cameraExposure.js is wired into Game)
 *   --weathers=dry          dry | dry,wet (wet key drops; needs the U2 wiring)
 *   --tunnel-lit            meter with P0 on (needs game.setTunnelLit)
 *   --game-dir=<dir>        a scratch-wired copy of resources/js/game to drive instead
 *   --merge=<json>          keep the other circuits of an earlier calibration.json
 *   --regenerate=<json>     rebuild the keys module from a calibration.json's samples (no browser)
 *   --out=<dir>             [<tmp>/padok-exposure/<timestamp>]
 *   --write                 also write resources/js/game/exposureKeys.js
 *   --timeout=900           seconds per circuit
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, harnessEntrySource, parseArgs, resolvePreset, runHarness } from './perf-capture.mjs';

const PROFILES = ['onboard', 'chase', 'tv'];
const WEATHERS = ['dry', 'wet'];

/**
 * The meter's constants (plan v2 §5.10) until cameraExposure.js exports
 * METER (U-POST); the calibration then reads that module's instead, so the
 * keys and the game's meter can never disagree.
 */
export const PLAN_METER = Object.freeze({
    luminanceMin: 2 ** -12,
    luminanceMax: 64,
    nearFade: Object.freeze([1.4, 2.0]),
    skyWeight: Object.freeze({ day: 0.4, night: 0.1, tv: 0.6 }),
    regionSigma2: 0.12,
    regionFloor: 0.35,
    skyDistance: 1400,
});

/**
 * cameraExposure.js's METER mapped onto PLAN_METER's shape, or the plan
 * values while that module does not exist. Unknown field names fall back
 * field by field.
 *
 * @returns {Promise<{source: string, meter: typeof PLAN_METER}>}
 */
export async function meterConstants() {
    const path = join(ROOT, 'resources', 'js', 'game', 'cameraExposure.js');
    if (!existsSync(path)) {
        return { source: 'plan', meter: PLAN_METER };
    }
    const { METER } = await import(pathToFileURL(path).href);
    if (!METER || typeof METER !== 'object') {
        return { source: 'plan', meter: PLAN_METER };
    }
    const pick = (...values) => values.find((value) => value !== undefined && value !== null);
    const clamp = pick(METER.luminanceClamp, METER.luma, METER.luminance, [METER.lumaMin, METER.lumaMax]);
    const near = pick(METER.nearFade, METER.near);
    const sky = pick(METER.skyWeight, METER.skyW, METER.sky) ?? {};
    return {
        source: 'cameraExposure.js',
        meter: {
            luminanceMin: pick(clamp?.[0], clamp?.min, PLAN_METER.luminanceMin),
            luminanceMax: pick(clamp?.[1], clamp?.max, PLAN_METER.luminanceMax),
            nearFade: [pick(near?.[0], near?.from, PLAN_METER.nearFade[0]), pick(near?.[1], near?.to, PLAN_METER.nearFade[1])],
            skyWeight: {
                day: pick(sky.day, PLAN_METER.skyWeight.day),
                night: pick(sky.night, PLAN_METER.skyWeight.night),
                tv: pick(sky.tv, PLAN_METER.skyWeight.tv),
            },
            regionSigma2: pick(METER.regionSigma2, METER.region?.sigma2, PLAN_METER.regionSigma2),
            regionFloor: pick(METER.regionFloor, METER.floor, METER.region?.floor, PLAN_METER.regionFloor),
            skyDistance: pick(METER.skyDistance, PLAN_METER.skyDistance),
        },
    };
}
/** Lowest weight fraction a sample may have: less than 5 % of the frame metered holds exposure (§2.2 guard). */
const MIN_WEIGHT = 0.05;
/** Inside-tunnel samples needed before D is reported. */
const MIN_TUNNEL_SAMPLES = 3;
/**
 * Metres around a tunnel (car distance) where samples drive in instead of
 * seeking. At 72 m/s, 0.6 s is ~43 m: the zone covers a sample whose run-in
 * crosses a portal.
 */
const PORTAL_ZONE = 100;

// ---------------------------------------------------------------- browser side (serialised)

/**
 * Runs in the page (serialised into the harness entry): for each camera
 * profile, seeks the attract replay to evenly spaced lap positions, renders a
 * few frames and meters the last one.
 *
 * @param {object} runtime The perf-capture browser runtime
 * @param {object} config
 * @param {{THREE: object, FullScreenQuad: Function, projectOnTrack: Function}} modules
 */
export async function calibrationScenario(runtime, config, { THREE, FullScreenQuad, projectOnTrack }) {
    runtime.log(`loading ${config.track} for exposure calibration`);
    const { game } = await runtime.startGame();
    if (!game.composer) {
        throw new Error('the reference meter needs the composer (preset medium, high, ultra or auto)');
    }
    const gameMeter = config.meter === 'game';
    const gameMeterPass = game.exposureMeter ?? game.cameraExposure ?? null;
    if (gameMeter && (!gameMeterPass || typeof gameMeterPass.poll !== 'function')) {
        throw new Error('--meter=game needs cameraExposure.js wired into Game (game.exposureMeter.poll); use --meter=reference');
    }
    if (config.tunnelLit) {
        if (typeof game.setTunnelLit !== 'function') {
            throw new Error('--tunnel-lit needs game.setTunnelLit (the U2 INT wiring; use --game-dir with a wired copy)');
        }
        game.setTunnelLit(true);
    }
    const M = config.meterConstants;

    // Reference meter, stage A of camera spec §2.2: 64×36 texels, 4×4 taps each.
    const METER_W = 64;
    const METER_H = 36;
    const target = new THREE.WebGLRenderTarget(METER_W, METER_H, { type: THREE.FloatType, depthBuffer: false });
    const material = new THREE.ShaderMaterial({
        name: 'PadokReferenceMeter',
        uniforms: {
            tColor: { value: null },
            tDepth: { value: null },
            uNear: { value: 0.1 },
            uFar: { value: 1000 },
            uOnboard: { value: 0 },
            uCenter: { value: new THREE.Vector2(0.5, 0.5) },
            uSkyWeight: { value: M.skyWeight.day },
            uLuminance: { value: new THREE.Vector2(M.luminanceMin, M.luminanceMax) },
            uNearFade: { value: new THREE.Vector2(M.nearFade[0], M.nearFade[1]) },
            uRegion: { value: new THREE.Vector2(M.regionSigma2, M.regionFloor) },
            uAspect: { value: 16 / 9 },
            uSkyDistance: { value: M.skyDistance },
        },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `
            #include <packing>
            uniform sampler2D tColor;
            uniform sampler2D tDepth;
            uniform float uNear;
            uniform float uFar;
            uniform float uOnboard;
            uniform vec2 uCenter;
            uniform float uSkyWeight;
            uniform vec2 uLuminance;
            uniform vec2 uNearFade;
            uniform vec2 uRegion;
            uniform float uAspect;
            uniform float uSkyDistance;
            varying vec2 vUv;
            // postfx.js coverage(): 0 = camera-space cockpit layer, 1 = world.
            float coverage(float alpha) { return smoothstep(0.2, 0.6, alpha); }
            void main() {
                vec2 texel = vec2(1.0 / ${METER_W}.0, 1.0 / ${METER_H}.0);
                vec2 origin = vUv - 0.5 * texel;
                float sumW = 0.0;
                float sumWL = 0.0;
                for (int j = 0; j < 4; j++) {
                    for (int i = 0; i < 4; i++) {
                        vec2 uv = origin + (vec2(float(i), float(j)) + 0.5) * texel * 0.25;
                        vec4 colour = texture2D(tColor, uv);
                        float luminance = clamp(dot(colour.rgb, vec3(0.2126, 0.7152, 0.0722)), uLuminance.x, uLuminance.y);
                        float depth = texture2D(tDepth, uv).x;
                        float dist = -perspectiveDepthToViewZ(depth, uNear, uFar);
                        float w = coverage(colour.a);
                        // Onboard: the chassis and halo are world geometry within 2 m of the eye.
                        w *= mix(1.0, smoothstep(uNearFade.x, uNearFade.y, dist), uOnboard);
                        // As cameraExposure.js stage A: the region aspect-corrected, sky by distance.
                        vec2 d = (uv - uCenter) * vec2(uAspect, 1.0);
                        w *= mix(uRegion.y, 1.0, exp(-dot(d, d) / uRegion.x));
                        w *= dist >= uSkyDistance ? uSkyWeight : 1.0;
                        sumW += w;
                        sumWL += w * log2(luminance);
                    }
                }
                gl_FragColor = vec4(sumW > 0.0 ? sumWL / sumW : 0.0, sumW / 16.0, 0.0, 1.0);
            }
        `,
        depthTest: false,
        depthWrite: false,
    });
    const quad = new FullScreenQuad(material);
    const pixels = new Float32Array(METER_W * METER_H * 4);
    const projected = new THREE.Vector3();
    const night = game.circuit?.look?.preset === 'night';
    let armed = false;
    let reading = null;

    /**
     * @param {import('three').WebGLRenderer} renderer
     * @param {import('three').WebGLRenderTarget} sceneTarget Resolved scene colour + depth
     */
    const meter = (renderer, sceneTarget) => {
        const profile = game.tvDirector.cameraMode();
        const u = material.uniforms;
        u.tColor.value = sceneTarget.texture;
        u.tDepth.value = sceneTarget.depthTexture;
        u.uNear.value = game.camera.near;
        u.uFar.value = game.camera.far;
        u.uAspect.value = game.camera.aspect > 0 ? game.camera.aspect : 16 / 9;
        u.uOnboard.value = profile === 'onboard' ? 1 : 0;
        if (profile === 'onboard') {
            const flow = game.gradePass?.uniforms?.uFlowCenter?.value;
            u.uCenter.value.set(flow ? flow.x : 0.5, flow ? flow.y : 0.5);
        } else if (profile === 'chase') {
            projected.copy(game.carRig.root.position).project(game.camera);
            u.uCenter.value.set(projected.x * 0.5 + 0.5, projected.y * 0.5 + 0.5);
        } else {
            u.uCenter.value.set(0.5, 0.5);
        }
        u.uSkyWeight.value = profile === 'tv' ? M.skyWeight.tv : night ? M.skyWeight.night : M.skyWeight.day;
        const previous = renderer.getRenderTarget();
        renderer.setRenderTarget(target);
        quad.render(renderer);
        renderer.readRenderTargetPixels(target, 0, 0, METER_W, METER_H, pixels);
        renderer.setRenderTarget(previous);
        let sumW = 0;
        let sumWL = 0;
        for (let i = 0; i < METER_W * METER_H; i++) {
            sumW += pixels[i * 4 + 1];
            sumWL += pixels[i * 4 + 1] * pixels[i * 4];
        }
        reading = { ev: sumW > 0 ? sumWL / sumW : null, weightFrac: sumW / (METER_W * METER_H) };
    };

    // Meter right after the scene pass: later passes composite bloom into the same target.
    const scenePass = game.composer.passes.find((pass, index) => runtime.passLabel(pass, index) === 'scene');
    if (!scenePass) {
        throw new Error('no scene (RenderPass) in the composer');
    }
    const sceneRender = scenePass.render;
    scenePass.render = function meteredScenePass(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
        const result = sceneRender.call(scenePass, renderer, writeBuffer, readBuffer, deltaTime, maskActive);
        if (armed) {
            armed = false;
            meter(renderer, readBuffer);
        }
        return result;
    };

    const director = game.tvDirector;
    const tunnel = game.circuit.tunnel ?? null;
    /** Metres from the centreline that still count as inside a tunnel bore. */
    const TUNNEL_HALF_WIDTH = 9;
    const fractions = [];
    for (let i = 0; i < config.samples; i++) {
        fractions.push((i + 0.5) / config.samples);
    }
    if (tunnel !== null && config.tunnelSamples > 0) {
        // Even lap spacing puts only a few samples in a tunnel (Monaco: 11 % of
        // the lap): add some inside, clear of the portal light ramps.
        const fractionAt = (distance) => {
            let low = 0;
            let high = 1;
            for (let k = 0; k < 32; k++) {
                const middle = (low + high) / 2;
                game.setReplayTime(middle);
                if (director.car.distance < distance) {
                    low = middle;
                } else {
                    high = middle;
                }
            }
            return (low + high) / 2;
        };
        const margin = Math.min(20, (tunnel.to - tunnel.from) / 4);
        for (let k = 0; k < config.tunnelSamples; k++) {
            const distance = tunnel.from + margin + ((k + 0.5) / config.tunnelSamples) * (tunnel.to - tunnel.from - 2 * margin);
            fractions.push(fractionAt(distance));
        }
        fractions.sort((a, b) => a - b);
    }
    // Replay progress per stepped frame, to turn --portal-settle seconds into a seek offset.
    game.setReplayTime(0.5);
    const progressBefore = director.progress();
    await runtime.step(null);
    const progressPerFrame = Math.max(0, director.progress() - progressBefore);
    const maxPreroll = Math.round(config.portalSettle * config.fps);

    const projection = {};
    const samples = [];
    for (const profile of config.profiles) {
        game.setReplayCamera(profile);
        for (const fraction of fractions) {
            // Where the car will be decides the run-in: a seek jumps eased state
            // (cockpit tunnel light, 10/s) that a portal crossing needs time for.
            game.setReplayTime(fraction);
            const target = director.car.distance;
            const nearTunnel = tunnel !== null && target >= tunnel.from - config.portalZone && target <= tunnel.to + config.portalZone;
            const preroll = nearTunnel && progressPerFrame > 0
                ? Math.min(maxPreroll, Math.floor(fraction / progressPerFrame))
                : 0;
            // Both paths meter the same replay position: fraction + settle frames.
            game.setReplayTime(fraction - preroll * progressPerFrame);
            reading = null;
            const total = preroll + config.settle;
            for (let frame = 0; frame < total; frame++) {
                armed = !gameMeter && frame === total - 1;
                await runtime.step(null);
            }
            if (gameMeter) {
                // The game's readback lags a few frames: step on (the camera
                // barely moves at replay speed) and take the newest valid
                // reading. A Game that polls its own meter every frame keeps
                // the last one in lastMeterReading (poll() would then be empty).
                for (let extra = 0; extra < 4; extra++) {
                    await runtime.step(null);
                }
                for (let extra = 0; extra < 8 && reading === null; extra++) {
                    const polled = game.lastMeterReading !== undefined ? game.lastMeterReading : gameMeterPass.poll();
                    if (polled && polled.valid === true && Number.isFinite(polled.ev)) {
                        reading = { ev: polled.ev, weightFrac: polled.weightFrac };
                    } else {
                        await runtime.step(null);
                    }
                }
            }
            if (reading === null) {
                runtime.assertHealthy(`at ${profile} ${fraction.toFixed(4)}`);
                throw new Error(`no scene pass ran for ${profile} at lap fraction ${fraction.toFixed(4)}: the game stopped rendering`);
            }
            const distance = director.car.distance;
            // Where the CAMERA is decides what it meters: a TV post can sit
            // outside the portal while the car is inside (camera spec §0).
            projectOnTrack(game.track, game.camera.position.x, game.camera.position.z, null, projection);
            const cameraDistance = projection.distance;
            // A roadside post level with the tunnel is still outside its walls.
            const cameraOnTrack = Math.abs(projection.lateral) <= TUNNEL_HALF_WIDTH;
            samples.push({
                profile,
                fraction,
                distance,
                cameraDistance,
                speedKph: Math.abs(director.car.vForward) * 3.6,
                carInTunnel: tunnel !== null && distance >= tunnel.from && distance <= tunnel.to,
                inTunnel: tunnel !== null && cameraOnTrack && cameraDistance >= tunnel.from && cameraDistance <= tunnel.to,
                prerollFrames: preroll,
                ev: reading.ev,
                weightFrac: reading.weightFrac,
            });
        }
        runtime.assertHealthy(`in the ${profile} pass`);
        runtime.log(`${profile}: ${fractions.length} samples`);
    }
    scenePass.render = sceneRender;
    quad.dispose();
    material.dispose();
    target.dispose();

    return {
        meta: { ...runtime.environment(), meter: config.meter, tunnel, weather: config.weather, tunnelLit: config.tunnelLit === true },
        track: config.track,
        preset: game.circuit?.look?.preset ?? 'day',
        samples,
    };
}

// ---------------------------------------------------------------- Node side

/**
 * @param {number[]} values
 * @returns {number|null}
 */
function median(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (sorted.length === 0) {
        return null;
    }
    const middle = sorted.length >> 1;

    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * @param {number[]} values
 * @param {number} q
 * @returns {number|null}
 */
function quantile(values, q) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);

    return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
}

/**
 * Keys per profile from one circuit's samples. Pure, so a later selftest can
 * pin it: key = median EV of valid samples outside the tunnel; D = key −
 * median EV inside, when at least MIN_TUNNEL_SAMPLES valid samples are inside.
 *
 * @param {{profile: string, ev: number|null, weightFrac: number, inTunnel: boolean}[]} samples
 * @returns {Record<string, {key: number|null, tunnelDarkness: number|null, outside: number, inside: number, p10: number|null, p90: number|null}>}
 */
export function keysFromSamples(samples) {
    const keys = {};
    for (const profile of new Set(samples.map((sample) => sample.profile))) {
        const valid = samples.filter((sample) => sample.profile === profile && Number.isFinite(sample.ev) && sample.weightFrac >= MIN_WEIGHT);
        const outside = valid.filter((sample) => !sample.inTunnel).map((sample) => sample.ev);
        const inside = valid.filter((sample) => sample.inTunnel).map((sample) => sample.ev);
        const key = median(outside);
        const insideMedian = inside.length >= MIN_TUNNEL_SAMPLES ? median(inside) : null;
        // A tunnel is never brighter than the open road: a negative D is noise
        // (Monaco's TV profile meets the bore only by chance, and its three
        // inside samples read −0.7 EV).
        const darkness = key !== null && insideMedian !== null ? key - insideMedian : null;
        keys[profile] = {
            key,
            tunnelDarkness: darkness !== null && darkness > 0 ? darkness : null,
            outside: outside.length,
            inside: inside.length,
            p10: quantile(outside, 0.1),
            p90: quantile(outside, 0.9),
        };
    }

    return keys;
}

/**
 * The circuit's own tunnel darkness: the median D over the profiles that
 * measured one. A profile without inside samples (TV at Monaco: no post sits
 * in the bore) takes it, since the scripted mode keys D on the camera's own
 * progress (camera spec §2.5).
 *
 * @param {Record<string, {tunnelDarkness: number|null}>} keys keysFromSamples output
 * @returns {number|null}
 */
export function circuitTunnelDarkness(keys) {
    return median(Object.values(keys).map((value) => value.tunnelDarkness));
}

/**
 * @param {{track: string, preset: string, keys: object}[]} circuits
 * @returns {Record<string, Record<string, number>>} Median key per lighting preset and profile
 */
export function presetFallback(circuits) {
    const fallback = {};
    for (const preset of new Set(circuits.map((circuit) => circuit.preset))) {
        fallback[preset] = {};
        for (const profile of PROFILES) {
            const value = median(circuits.filter((circuit) => circuit.preset === preset).map((circuit) => circuit.keys?.[profile]?.key));
            if (value !== null) {
                fallback[preset][profile] = round(value);
            }
        }
    }

    return fallback;
}

/**
 * Per profile: dry key − wet key, the metered EV the rain takes off a
 * typical frame (null where either side is missing).
 *
 * @param {object|null} dryKeys
 * @param {object|null} wetKeys
 * @returns {Record<string, number|null>}
 */
export function wetDrops(dryKeys, wetKeys) {
    const drops = {};
    for (const profile of PROFILES) {
        const dry = dryKeys?.[profile]?.key;
        const wet = wetKeys?.[profile]?.key;
        drops[profile] = Number.isFinite(dry) && Number.isFinite(wet) ? dry - wet : null;
    }

    return drops;
}

/**
 * @param {number|null} value
 * @returns {number|null}
 */
const round = (value) => (value === null || value === undefined ? null : Math.round(value * 1000) / 1000);

/**
 * JavaScript literal in the repository's style (4-space indent, bare keys,
 * single quotes) for the generated module.
 *
 * @param {unknown} value
 * @param {string} [indent]
 * @returns {string}
 */
export function toLiteral(value, indent = '') {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }
    if (typeof value === 'string') {
        return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
    }
    const inner = `${indent}    `;
    const entries = Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => {
            const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : toLiteral(key);
            return `${inner}${name}: ${toLiteral(item, inner)},`;
        });

    return entries.length ? `{\n${entries.join('\n')}\n${indent}}` : '{}';
}

/**
 * The generated module text. Each circuit record carries its dry keys, and
 * optionally its wet keys (--weathers) and its lit-tunnel keys (--tunnel-lit).
 *
 * @param {{track: string, preset: string, keys: object|null, wetKeys?: object|null, litKeys?: object|null}[]} circuits
 * @param {object} meta
 * @returns {string}
 */
export function exposureKeysSource(circuits, meta) {
    const keys = {};
    const tunnelDarkness = {};
    const tunnelDarknessLit = {};
    const drops = Object.fromEntries(PROFILES.map((profile) => [profile, []]));
    for (const circuit of circuits) {
        const entry = {};
        const circuitDrops = wetDrops(circuit.keys, circuit.wetKeys ?? null);
        for (const profile of PROFILES) {
            const dry = circuit.keys?.[profile];
            if (!dry) {
                continue;
            }
            // The U2 fields only where measured, so a dry-only run keeps the v1 shape.
            entry[profile] = { key: round(dry.key), tunnelDarkness: round(dry.tunnelDarkness) };
            const lit = circuit.litKeys?.[profile]?.tunnelDarkness ?? null;
            if (lit !== null) {
                entry[profile].tunnelDarknessLit = round(lit);
            }
            if (circuitDrops[profile] !== null) {
                entry[profile].wetDrop = round(circuitDrops[profile]);
            }
            if (circuitDrops[profile] !== null) {
                drops[profile].push(circuitDrops[profile]);
            }
        }
        keys[circuit.track] = entry;
        const darkness = circuit.keys ? circuitTunnelDarkness(circuit.keys) : null;
        if (darkness !== null) {
            tunnelDarkness[circuit.track] = round(darkness);
        }
        const lit = circuit.litKeys ? circuitTunnelDarkness(circuit.litKeys) : null;
        if (lit !== null) {
            tunnelDarknessLit[circuit.track] = round(lit);
        }
    }
    const tunnelDefault = median(Object.values(tunnelDarkness));
    const tunnelLitDefault = median(Object.values(tunnelDarknessLit));
    const wetDropDefault = {};
    for (const profile of PROFILES) {
        wetDropDefault[profile] = round(median(drops[profile]));
    }

    return `/**
 * GENERATED by scripts/game/calibrate-exposure.mjs — do not edit by hand.
 * ${meta.date} · ${meta.meter} meter (${meta.meterSource ?? 'plan'} constants) · preset ${meta.preset} · ${meta.gpu}
 *
 * key: median metered scene EV (log2 of the §2.2-weighted log-average
 * luminance, scene-linear, before exposure) outside tunnels, per circuit and
 * camera profile. tunnelDarkness: key minus the median EV inside the tunnel
 * (tunnelDarknessLit: the same with P0 on). wetDrop: the dry key minus the
 * wet one. The integrator targets s·(key − wetDrop·wet − meterEV), so a
 * typical frame of each circuit keeps its hand-tuned exposure (c ≈ 0).
 */

export const EXPOSURE_KEYS_VERSION = 1;

export const EXPOSURE_KEYS = ${toLiteral(keys)};

/** Per lighting preset (circuit look.preset), for circuits without their own keys. */
export const EXPOSURE_KEY_FALLBACK = ${toLiteral(presetFallback(circuits))};

/** Per circuit: the median D over its profiles that measured one (today's tunnel, and lit by P0). */
export const EXPOSURE_TUNNEL_DARKNESS = ${toLiteral(tunnelDarkness)};
export const EXPOSURE_TUNNEL_DARKNESS_LIT = ${toLiteral(tunnelDarknessLit)};

/** For a tunnel circuit that was not calibrated: the median over the calibrated ones. */
export const EXPOSURE_TUNNEL_DARKNESS_DEFAULT = ${toLiteral(tunnelDefault === null ? 0 : round(tunnelDefault))};
export const EXPOSURE_TUNNEL_DARKNESS_LIT_DEFAULT = ${toLiteral(tunnelLitDefault === null ? null : round(tunnelLitDefault))};

/** Per profile: the median wet drop over the circuits metered in both weathers. */
export const EXPOSURE_WET_DROP_DEFAULT = ${toLiteral(wetDropDefault)};

/**
 * @param {string} slug
 * @param {'onboard'|'chase'|'tv'} profile
 * @param {string} [preset] The circuit's look.preset
 * @returns {number}
 */
export function exposureKeyFor(slug, profile, preset = 'day') {
    return EXPOSURE_KEYS[slug]?.[profile]?.key
        ?? EXPOSURE_KEY_FALLBACK[preset]?.[profile]
        ?? EXPOSURE_KEY_FALLBACK.day?.[profile]
        ?? 0;
}

/**
 * Tunnel darkness D in EV for the scripted meter (meterEV = key − D·inside(s),
 * s = the camera's progress). Only meaningful where the circuit has a tunnel:
 * inside(s) is 0 everywhere else.
 *
 * @param {string} slug
 * @param {'onboard'|'chase'|'tv'} profile
 * @returns {number}
 */
export function tunnelDarknessFor(slug, profile) {
    return EXPOSURE_KEYS[slug]?.[profile]?.tunnelDarkness
        ?? EXPOSURE_TUNNEL_DARKNESS[slug]
        ?? EXPOSURE_TUNNEL_DARKNESS_DEFAULT;
}

/**
 * D with P0's physically dark tunnel, or null where that was never metered
 * (atmosphere.js then falls back to tunnelLight.js's evBelowSun).
 *
 * @param {string} slug
 * @param {'onboard'|'chase'|'tv'} profile
 * @returns {number|null}
 */
export function tunnelDarknessLitFor(slug, profile) {
    return EXPOSURE_KEYS[slug]?.[profile]?.tunnelDarknessLit
        ?? EXPOSURE_TUNNEL_DARKNESS_LIT[slug]
        ?? EXPOSURE_TUNNEL_DARKNESS_LIT_DEFAULT;
}

/**
 * How far the rain lowers the metered key (EV, ≥ 0 in practice).
 *
 * @param {string} slug
 * @param {'onboard'|'chase'|'tv'} profile
 * @returns {number}
 */
export function wetKeyDropFor(slug, profile) {
    return EXPOSURE_KEYS[slug]?.[profile]?.wetDrop
        ?? EXPOSURE_WET_DROP_DEFAULT[profile]
        ?? 0;
}
`;
}

/**
 * The harness entry, driving `gameDir`'s Game.js when given (a scratch-wired
 * copy) instead of the repository's.
 *
 * @param {string} gameDir '' for the repository
 * @returns {string}
 */
function calibrationEntry(gameDir) {
    let entry = harnessEntrySource(
        calibrationScenario,
        [
            "import * as THREE from 'three';",
            "import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';",
            // Read-only projection onto the centreline; nothing of the simulation is changed.
            `import { projectOnTrack } from ${JSON.stringify(join(ROOT, 'resources', 'js', 'game', 'track.js').replaceAll('\\', '/'))};`,
        ],
        '{ THREE, FullScreenQuad, projectOnTrack }',
    );
    if (gameDir) {
        const repoGame = `${join(ROOT, 'resources', 'js', 'game').replaceAll('\\', '/')}/Game.js`;
        const wiredGame = `${resolve(gameDir).replaceAll('\\', '/')}/Game.js`;
        if (!existsSync(wiredGame)) {
            throw new Error(`--game-dir: no Game.js in ${gameDir}`);
        }
        const pointed = entry.split(repoGame).join(wiredGame);
        if (pointed === entry) {
            throw new Error('--game-dir: could not point the harness entry at the wired Game.js');
        }
        entry = pointed;
    }

    return entry;
}

async function main() {
    const options = parseArgs(process.argv.slice(2), {
        tracks: 'monza,monaco',
        profiles: PROFILES.join(','),
        samples: 48,
        tunnelSamples: 8,
        settle: 4,
        portalSettle: 0.6,
        allowErrors: false,
        preset: 'high',
        size: '960x540',
        gpu: 'hw',
        meter: 'reference',
        weathers: 'dry',
        tunnelLit: false,
        gameDir: '',
        merge: '',
        regenerate: '',
        out: '',
        write: false,
        timeout: 900,
    });
    if (!(options.portalSettle >= 0)) {
        throw new Error('--portal-settle expects seconds >= 0');
    }
    const tracks = options.tracks === 'all'
        ? readdirSync(join(ROOT, 'public', 'game-ghosts')).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5))
        : options.tracks.split(',').map((slug) => slug.trim()).filter(Boolean);
    const profiles = options.profiles.split(',').map((profile) => profile.trim());
    if (!profiles.every((profile) => PROFILES.includes(profile))) {
        throw new Error(`--profiles takes ${PROFILES.join(', ')}`);
    }
    const weathers = String(options.weathers).split(',').map((weather) => weather.trim());
    if (!weathers.every((weather) => WEATHERS.includes(weather)) || !weathers.includes('dry')) {
        throw new Error('--weathers is dry or dry,wet');
    }
    if (!['reference', 'game'].includes(options.meter)) {
        throw new Error('--meter is reference or game');
    }
    const preset = resolvePreset(options.preset);
    if (preset.lowPower || preset.quality?.postFx === false) {
        throw new Error('calibration needs a composer preset (medium, high, ultra or auto)');
    }
    const [width, height] = options.size.split('x').map(Number);
    const out = options.out || join(tmpdir(), 'padok-exposure', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(out, { recursive: true });
    if (options.regenerate) {
        // The samples are kept per run label (dry, wet, lit): recompute every key from them.
        const saved = JSON.parse(readFileSync(String(options.regenerate), 'utf8'));
        const list = saved.circuits.map((circuit) => {
            const samples = circuit.samples ?? {};
            const record = { ...circuit };
            record.keys = samples.dry ? keysFromSamples(samples.dry) : circuit.keys;
            record.wetKeys = samples.wet ? keysFromSamples(samples.wet) : circuit.wetKeys ?? null;
            record.litKeys = samples.lit ? keysFromSamples(samples.lit) : circuit.litKeys ?? null;
            record.tunnelDarkness = circuitTunnelDarkness(record.keys);
            return record;
        });
        const meta = { ...saved.meta, regenerated: new Date().toISOString(), date: saved.meta.date };
        writeFileSync(join(out, 'calibration.json'), JSON.stringify({ meta, circuits: list }, null, 2));
        const source = exposureKeysSource(list, meta);
        writeFileSync(join(out, 'exposureKeys.js'), source);
        if (options.write) {
            writeFileSync(join(ROOT, 'resources', 'js', 'game', 'exposureKeys.js'), source);
        }
        console.log(`regenerated ${list.length} circuits from ${options.regenerate} → ${join(out, 'exposureKeys.js')}${options.write ? ' (written)' : ''}`);
        return;
    }
    const { source: meterSource, meter: meterConstantsUsed } = await meterConstants();
    const gameDir = options.gameDir ? String(options.gameDir) : '';
    const entrySource = calibrationEntry(gameDir);

    /** @type {Map<string, object>} */
    const circuits = new Map();
    if (options.merge) {
        for (const circuit of JSON.parse(readFileSync(String(options.merge), 'utf8')).circuits ?? []) {
            circuits.set(circuit.track, circuit);
        }
    }
    let gpu = '';
    const runs = [];
    for (const weather of weathers) {
        runs.push({ weather, tunnelLit: false });
    }
    if (options.tunnelLit === true) {
        runs.push({ weather: 'dry', tunnelLit: true });
    }
    for (const track of tracks) {
        if (!existsSync(join(ROOT, 'public', 'game-ghosts', `${track}.json`))) {
            console.warn(`skipping ${track}: no official ghost`);
            continue;
        }
        const record = { track, preset: 'day', keys: null, wetKeys: null, litKeys: null, tunnel: null, samples: {} };
        for (const run of runs) {
            const label = run.tunnelLit ? 'lit' : run.weather;
            const report = await runHarness({
                entrySource,
                config: {
                    track,
                    fps: 60,
                    quality: preset.quality,
                    lowPower: false,
                    camera: profiles[0],
                    weather: run.weather,
                    tunnelLit: run.tunnelLit,
                    visualsV2: gameDir !== '',
                    fov: null,
                    profiles,
                    samples: Math.max(3, Math.round(options.samples)),
                    tunnelSamples: Math.max(0, Math.round(options.tunnelSamples)),
                    settle: Math.max(1, Math.round(options.settle)),
                    portalSettle: options.portalSettle,
                    portalZone: PORTAL_ZONE,
                    meter: options.meter,
                    meterConstants: meterConstantsUsed,
                    seed: 1,
                    allowErrors: options.allowErrors === true,
                },
                gpu: options.gpu,
                width,
                height,
                dpr: 1,
                timeoutSec: options.timeout,
                // A wired copy lives outside the build cache's key.
                useCache: gameDir === '',
            });
            if (report.failed) {
                throw new Error(`${track} (${label}): ${report.error}\n${(report.errors ?? []).join('\n')}`);
            }
            gpu = report.meta.gpu;
            const keys = keysFromSamples(report.samples);
            const unmetered = profiles.filter((profile) => (keys[profile]?.key ?? null) === null);
            if (unmetered.length > 0) {
                // Every sample too weak to meter: a broken meter, not a key of 0.
                throw new Error(`${track} (${label}): no valid samples for ${unmetered.join(', ')} (all below ${MIN_WEIGHT * 100} % metered weight)`);
            }
            record.preset = report.preset;
            record.tunnel = report.meta.tunnel;
            record.samples[label] = report.samples;
            if (run.tunnelLit) {
                record.litKeys = keys;
            } else if (run.weather === 'wet') {
                record.wetKeys = keys;
            } else {
                record.keys = keys;
            }
        }
        const previous = circuits.get(track);
        // A partial rerun (only lit, say) keeps what the earlier run measured.
        record.wetKeys ??= previous?.wetKeys ?? null;
        record.litKeys ??= previous?.litKeys ?? null;
        record.tunnelDarkness = circuitTunnelDarkness(record.keys);
        circuits.set(track, record);
    }

    const list = [...circuits.values()].sort((a, b) => a.track.localeCompare(b.track));
    const meta = { date: new Date().toISOString(), meter: options.meter, meterSource, preset: options.preset, gpu, size: [width, height], gameDir: gameDir || null };
    writeFileSync(join(out, 'calibration.json'), JSON.stringify({ meta, circuits: list }, null, 2));
    const source = exposureKeysSource(list, meta);
    writeFileSync(join(out, 'exposureKeys.js'), source);
    if (options.write) {
        writeFileSync(join(ROOT, 'resources', 'js', 'game', 'exposureKeys.js'), source);
    }

    console.log('');
    console.log(`Exposure keys · ${options.meter} meter (${meterSource} constants) · ${options.preset} · ${gpu}${gameDir ? ` · wired ${gameDir}` : ''}`);
    console.log(`${'circuit'.padEnd(14)}${'profile'.padEnd(9)}${'key EV'.padStart(8)}${'p10'.padStart(8)}${'p90'.padStart(8)}${'D (EV)'.padStart(8)}${'D lit'.padStart(8)}${'wet ↓'.padStart(8)}${'n out/in'.padStart(10)}`);
    const format = (value) => (value === null || value === undefined ? 'n/a' : value.toFixed(2));
    for (const circuit of list) {
        const drops = wetDrops(circuit.keys, circuit.wetKeys);
        for (const [profile, key] of Object.entries(circuit.keys ?? {})) {
            console.log(`${circuit.track.padEnd(14)}${profile.padEnd(9)}${format(key.key).padStart(8)}${format(key.p10).padStart(8)}${format(key.p90).padStart(8)}${format(key.tunnelDarkness).padStart(8)}${format(circuit.litKeys?.[profile]?.tunnelDarkness).padStart(8)}${format(drops[profile]).padStart(8)}${`${key.outside}/${key.inside}`.padStart(10)}`);
        }
        if (circuit.tunnelDarkness !== null && circuit.tunnelDarkness !== undefined) {
            console.log(`${circuit.track.padEnd(14)}${'circuit'.padEnd(9)}${''.padStart(24)}${format(circuit.tunnelDarkness).padStart(8)}  (D for profiles without their own)`);
        }
    }
    console.log(`\n${join(out, 'calibration.json')}\n${join(out, 'exposureKeys.js')}${options.write ? `\n${join(ROOT, 'resources', 'js', 'game', 'exposureKeys.js')} (written)` : '\n(dry run: --write copies it into resources/js/game/)'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
