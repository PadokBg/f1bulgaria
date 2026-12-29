/**
 * The procedural sky cube for the weather (ultra plan v2 D6, U-ATMOS).
 *
 * Game used to render one Preetham sky with day uniforms for every circuit,
 * so phones (which never load an HDRI) raced overcast Spa and every wet race
 * under a blue sky. This module picks the sky per circuit and weather:
 *
 *   dry, not overcast      Preetham with PRESETS[preset].sky (golden haze,
 *                          the night sky's −12° sun, …)
 *   overcast or wet        a CIE standard overcast dome: L(θ) = Lz·(1 + 2 sin θ)/3,
 *                          neutral grey-blue, no sun disc, its levels anchored
 *                          on public/game-hdri/sky_overcast_2k.hdr so the
 *                          phone's dome and the desktop's photograph agree
 *   rescue tier R          Preetham with the overcast uniforms: R links no
 *                          program it did not link before the wave
 *   legacy (flag off)      exactly the cube Game rendered before: day
 *                          uniforms, the night sky sun at −12°
 *   night                  the same dome in nightFlood.js's blue black, wet or
 *                          dry (floodlit rain is lit by the circuit, not by
 *                          the clouds); R keeps the night Preetham sky
 *
 * The horizon matches the fog by construction: atmosphere.sampleSky({cubeRT})
 * reads the 2–7° band of whatever this renders and hands it to the fog.
 *
 * One-shot: renderSkyCube builds its mesh, renders the six faces through a
 * CubeCamera and disposes the mesh, as Game's code did, at setup. A weather
 * change mid-session goes through createSkyEnvironment (the PMREM programs
 * kept; the sky linked ahead on phones, kept warm on desktop). Never per frame.
 */

import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { PRESETS } from './atmosphere.js';
import { lookFor } from './circuits.js';
import { NIGHT_SKY } from './nightFlood.js';

/**
 * The overcast dome, linear scene radiance. zenith: Lz; the horizon is Lz/3
 * (CIE). The levels and tints are the sky_overcast_2k photograph's: its
 * 30–40° band averages L 1.40 (Lz·0.716 → Lz ≈ 1.96) and its 2–7° band 0.78
 * (the CIE curve predicts 0.76); both bands are the same faint blue-grey.
 * horizonHue: the share of the circuit's authored fog hue in the horizon
 * tint, so a warm Monza haze stays warm under the clouds. ground: the lower
 * hemisphere against the horizon (dark wet ground, for reflections and IBL).
 */
export const OVERCAST_DOME = Object.freeze({
    zenith: 1.96,
    zenithTint: Object.freeze([0.94, 1.0, 1.16]),
    horizonTint: Object.freeze([0.94, 1.01, 1.14]),
    horizonHue: 0.3,
    ground: 0.35,
});

/** Game's pre-wave sky uniforms (every circuit): the legacy path renders exactly these. */
const LEGACY_SKY = Object.freeze({ turbidity: 6, rayleigh: 2.2, mieCoefficient: 0.005, mieDirectionalG: 0.8 });
/** The night sky's sun below the horizon (Game, pre-wave). */
const LEGACY_NIGHT_ELEVATION = -12;
const SKY_SCALE = 10000;

/**
 * @typedef {object} SkyPlan
 * @property {'preetham'|'dome'} mode
 * @property {string} preset          look.preset
 * @property {boolean} overcast       The dome, or R's overcast Preetham
 * @property {{turbidity: number, rayleigh: number, mieCoefficient: number, mieDirectionalG: number}} sky  Preetham uniforms
 * @property {number} sunElevation    Degrees, the sky shader's sun
 * @property {number} sunAzimuth      Degrees
 */

/**
 * Which sky a circuit gets. Pure.
 *
 * @param {object} circuit circuitFor(slug)
 * @param {{wet?: boolean, rescue?: boolean, legacy?: boolean}} [options]
 * @returns {SkyPlan}
 */
export function skyPlanFor(circuit, { wet = false, rescue = false, legacy = false } = {}) {
    const look = lookFor(circuit);
    const presetName = PRESETS[look.preset] ? look.preset : 'day';
    const preset = PRESETS[presetName];
    const night = circuit.atmosphere.night === true || presetName === 'night';
    const sunAzimuth = circuit.atmosphere.sunAzimuth;
    if (legacy) {
        return {
            mode: 'preetham',
            preset: presetName,
            overcast: false,
            sky: LEGACY_SKY,
            sunElevation: night ? LEGACY_NIGHT_ELEVATION : circuit.atmosphere.sunElevation,
            sunAzimuth,
        };
    }
    const sunElevation = preset.skyElevation ?? circuit.atmosphere.sunElevation;
    const overcast = !night && (wet === true || presetName === 'overcast');
    if (!overcast) {
        return { mode: night && !rescue ? 'dome' : 'preetham', preset: presetName, overcast: false, sky: preset.sky, sunElevation, sunAzimuth };
    }

    return {
        mode: rescue ? 'preetham' : 'dome',
        preset: presetName,
        overcast: true,
        sky: PRESETS.overcast.sky,
        sunElevation,
        sunAzimuth,
    };
}

/**
 * The desktop HDRI for a circuit and weather, or null for none (night and
 * dusk presets keep their procedural sky). Phones never load one (Game
 * gates that on lowPower).
 *
 * @param {object} circuit
 * @param {boolean} [wet]
 * @returns {string|null}
 */
export function hdriFor(circuit, wet = false) {
    const look = lookFor(circuit);
    const preset = PRESETS[look.preset] ?? PRESETS.day;
    if (circuit.atmosphere.night === true || preset.hdri !== true) {
        return null;
    }

    return wet ? 'sky_overcast_2k' : circuit.atmosphere.hdri ?? 'sky_2k';
}

/**
 * Linear sRGB of the circuit's authored fog, as a unit-luminance hue.
 *
 * @param {object} circuit
 * @param {THREE.Color} out
 * @returns {THREE.Color}
 */
function fogHue(circuit, out) {
    out.set(circuit.atmosphere.fogColor);
    const luma = out.r * 0.2126 + out.g * 0.7152 + out.b * 0.0722;

    return luma > 1e-4 ? out.multiplyScalar(1 / luma) : out.setRGB(1, 1, 1);
}

/**
 * The dome's colours for a circuit: zenith, horizon, ground (linear).
 *
 * @param {object} circuit
 * @param {{zenith: THREE.Color, horizon: THREE.Color, ground: THREE.Color}} out
 * @returns {{zenith: THREE.Color, horizon: THREE.Color, ground: THREE.Color}}
 */
export function domeColors(circuit, out) {
    if (circuit.atmosphere.night === true) {
        for (const part of ['zenith', 'horizon', 'ground']) {
            out[part].setRGB(...NIGHT_SKY[part]);
        }

        return out;
    }
    const d = OVERCAST_DOME;
    const hue = fogHue(circuit, out.ground);
    const k = d.horizonHue;
    const horizon = d.zenith / 3;
    out.horizon.setRGB(
        horizon * ((1 - k) * d.horizonTint[0] + k * hue.r),
        horizon * ((1 - k) * d.horizonTint[1] + k * hue.g),
        horizon * ((1 - k) * d.horizonTint[2] + k * hue.b)
    );
    out.zenith.setRGB(d.zenith * d.zenithTint[0], d.zenith * d.zenithTint[1], d.zenith * d.zenithTint[2]);
    out.ground.copy(out.horizon).multiplyScalar(d.ground);

    return out;
}

/**
 * CPU twin of the dome shader: radiance towards a direction with sin(elevation) = s.
 *
 * @param {number} s  sin(elevation), −1..1
 * @param {{zenith: THREE.Color, horizon: THREE.Color, ground: THREE.Color}} colors domeColors()
 * @param {THREE.Color} out
 * @returns {THREE.Color}
 */
export function domeRadiance(s, colors, out) {
    if (s >= 0) {
        return out.copy(colors.horizon).lerp(colors.zenith, Math.min(s, 1));
    }
    const t = Math.min(-s / 0.1, 1);

    return out.copy(colors.horizon).lerp(colors.ground, t * t * (3 - 2 * t));
}

/**
 * The sampleSky cache key of a plan: the same key means the same sky.
 *
 * @param {SkyPlan} plan
 * @returns {string}
 */
export function skyKey(plan) {
    return `${plan.mode}:${plan.sky.turbidity}:${plan.sky.rayleigh}:${plan.sky.mieCoefficient}:${plan.sky.mieDirectionalG}:${plan.sunElevation}:${plan.sunAzimuth}`;
}

/**
 * The dome's horizon (2–7°) and zenith (30–40°) bands as atmosphere's
 * averageCubeBand reads them from a rendered cube of `size` (every fourth
 * texel of the side faces' rows, texel centres; the dome has no azimuth
 * term, so one face stands for four): a weather switch samples the dome
 * without a GPU readback.
 *
 * @param {object} circuit
 * @param {number} size  The cube's face size
 * @param {{horizon: THREE.Color, zenith: THREE.Color}} out
 * @returns {{horizon: THREE.Color, zenith: THREE.Color}}
 */
export function domeBands(circuit, size, out) {
    const colors = domeColors(circuit, { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
    const at = new THREE.Color();
    const band = (from, to, target) => {
        const rowOf = (elevation) => Math.min(size - 1, Math.max(0, Math.round(((1 - Math.tan(THREE.MathUtils.degToRad(elevation))) / 2) * size)));
        const y0 = rowOf(to);
        const rows = Math.max(1, rowOf(from) - y0);
        target.setRGB(0, 0, 0);
        let n = 0;
        for (let row = y0; row < y0 + rows; row++) {
            const t = 1 - (2 * (row + 0.5)) / size;
            for (let column = 0; column < size; column += 4) {
                const x = (2 * (column + 0.5)) / size - 1;
                domeRadiance(t / Math.sqrt(x * x + t * t + 1), colors, at);
                target.r += at.r;
                target.g += at.g;
                target.b += at.b;
                n++;
            }
        }
        return target.multiplyScalar(1 / n);
    };
    band(2, 7, out.horizon);
    band(30, 40, out.zenith);

    return out;
}

const DOME_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
	vDir = position;
	vec4 p = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	gl_Position = p.xyww;
}
`;

// mix(horizon, zenith, s) is the CIE overcast curve when the horizon is Lz/3.
const DOME_FRAGMENT = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
varying vec3 vDir;
void main() {
	float s = normalize( vDir ).y;
	vec3 c = s >= 0.0 ? mix( uHorizon, uZenith, min( s, 1.0 ) ) : mix( uHorizon, uGround, smoothstep( 0.0, 0.1, - s ) );
	gl_FragColor = vec4( c, 1.0 );
}
`;

/**
 * @returns {THREE.Mesh}
 */
function buildDome() {
    const material = new THREE.ShaderMaterial({
        name: 'PadokOvercastDome',
        uniforms: {
            uZenith: { value: new THREE.Color() },
            uHorizon: { value: new THREE.Color() },
            uGround: { value: new THREE.Color() },
        },
        vertexShader: DOME_VERTEX,
        fragmentShader: DOME_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
    });

    return new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
}

/**
 * Points a sky mesh of the plan's mode at the plan (uniforms only).
 *
 * @param {THREE.Mesh} mesh
 * @param {SkyPlan} plan
 * @param {object} circuit
 * @returns {THREE.Mesh}
 */
function configure(mesh, plan, circuit) {
    const u = mesh.material.uniforms;
    if (plan.mode === 'dome') {
        domeColors(circuit, { zenith: u.uZenith.value, horizon: u.uHorizon.value, ground: u.uGround.value });
    } else {
        u.turbidity.value = plan.sky.turbidity;
        u.rayleigh.value = plan.sky.rayleigh;
        u.mieCoefficient.value = plan.sky.mieCoefficient;
        u.mieDirectionalG.value = plan.sky.mieDirectionalG;
        u.sunPosition.value.setFromSphericalCoords(
            1,
            THREE.MathUtils.degToRad(90 - plan.sunElevation),
            THREE.MathUtils.degToRad(plan.sunAzimuth)
        );
    }

    return mesh;
}

/**
 * The plan's sky mesh, scaled: the dome, or a Preetham Sky with its uniforms.
 *
 * @param {SkyPlan} plan
 * @param {object} circuit
 * @returns {THREE.Mesh}
 */
function skyMesh(plan, circuit) {
    const mesh = plan.mode === 'dome' ? buildDome() : new Sky();
    mesh.scale.setScalar(SKY_SCALE);

    return configure(mesh, plan, circuit);
}

/**
 * @param {THREE.Mesh} mesh
 */
function freeMesh(mesh) {
    mesh.geometry.dispose();
    mesh.material.dispose();
}

/**
 * Renders a sky mesh into the cube's six faces; frees the mesh (its program
 * goes with it unless something else holds it) unless `keep`.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.WebGLCubeRenderTarget} cubeRT
 * @param {THREE.Mesh} mesh
 * @param {boolean} [keep]
 */
function renderInto(renderer, cubeRT, mesh, keep = false) {
    const scene = new THREE.Scene();
    scene.add(mesh);
    try {
        new THREE.CubeCamera(1, 200000, cubeRT).update(renderer, scene);
    } finally {
        scene.remove(mesh);
        if (!keep) {
            freeMesh(mesh);
        }
    }
}

/**
 * Renders the circuit's sky for the weather into `cubeRT` (HalfFloat, as
 * Game makes it) and frees the mesh. The caller samples it
 * (atmosphere.sampleSky({cubeRT})) and builds PMREM from it.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.WebGLCubeRenderTarget} cubeRT
 * @param {object} circuit
 * @param {{wet?: boolean, rescue?: boolean, legacy?: boolean}} [options] rescue: render tier R
 *        (Preetham only); legacy: features.game_visuals_v2 off (the pre-wave cube, exactly)
 * @returns {SkyPlan} What was rendered
 */
export function renderSkyCube(renderer, cubeRT, circuit, options = {}) {
    const plan = skyPlanFor(circuit, options);
    renderInto(renderer, cubeRT, skyMesh(plan, circuit));

    return plan;
}

/**
 * The weather switch's sky machinery (visualsV2, never on R or at night),
 * built at setup in place of Game's throwaway PMREMGenerator. What it keeps,
 * and why (plan v2 §6.1: a switch ≤ 80 ms on phones, ≤ 120 ms on desktop;
 * phones ≤ +5 programs for the whole wave; < 1 MB):
 *
 * - One PMREMGenerator, so its cube-to-CubeUV and blur programs stay
 *   linked: the blur is the slowest link of a switch and three offers no
 *   way to link it ahead of its first use. +2 live programs over the
 *   pre-wave game (Game builds the setup IBL with it, of the same size).
 * - Not its ping-pong target: three keeps that RGBA16F target between calls
 *   (768×1024, 6 MB, on phones; 1536×2048, 25 MB, on desktop); its GPU memory
 *   is freed after every use (three re-allocates a disposed render target on
 *   its next use, at the same size, so nothing re-links).
 * - Phones: not the skies. A switch prepares the one it needs (prepare():
 *   links it off the main thread where the driver can,
 *   KHR_parallel_shader_compile) and renders it once ready; the mesh and its
 *   program go after the render.
 * - Desktop (`keepSkies`): both skies, linked and drawn once at setup
 *   (warm(), behind the loading screen; +2 more programs). ANGLE's D3D11
 *   backend compiles part of a program at its first draw, on the GPU
 *   thread, even after the link reported ready: measured 89–134 ms for the
 *   first draw of a prepared sky into the switch's 512 cube, 1–4 ms for the
 *   second (the Iris Plus; phones' 256 cube: 3–10 ms).
 * - No photograph: a switch is procedural on desktop too. Decoding a 2k
 *   RGBE photograph is main-thread work (HDRLoader.parse measured 0.40–0.74 s
 *   on the Iris Plus under load, against the 120 ms budget); the race's
 *   first sky keeps its photograph (Game loads it behind the loading screen).
 *
 * fromCubemap matches PMREMGenerator's, so Game can use either.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {{keepSkies?: boolean}} [options]
 */
export function createSkyEnvironment(renderer, { keepSkies = false } = {}) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    // Programs depend only on whether a (non-XR) target is bound: compile into
    // any, so the sky links as the cube render will use it (linear, untoned).
    const probe = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    const camera = new THREE.PerspectiveCamera();
    /** keepSkies: the kept mesh per mode ('dome', 'preetham'). */
    const kept = new Map();
    /** @type {{key: string, mesh: THREE.Mesh}|null} */
    let prepared = null;
    let generation = 0;
    let disposed = false;

    function drop() {
        if (prepared !== null) {
            freeMesh(prepared.mesh);
            prepared = null;
        }
    }

    /**
     * @param {SkyPlan} plan
     * @param {object} circuit
     * @returns {THREE.Mesh}
     */
    function keptMesh(plan, circuit) {
        let mesh = kept.get(plan.mode);
        if (mesh === undefined) {
            mesh = skyMesh(plan, circuit);
            kept.set(plan.mode, mesh);
        }

        return configure(mesh, plan, circuit);
    }

    /**
     * Frees the generator's ping-pong GPU memory (three r180's private field,
     * see above; guarded, and the GPU selftest pins that the next use still
     * links nothing and renders the same PMREM).
     *
     * @param {THREE.WebGLRenderTarget} target
     * @returns {THREE.WebGLRenderTarget}
     */
    function released(target) {
        pmrem._pingPongRenderTarget?.dispose();

        return target;
    }

    return {
        /** @param {THREE.Texture} texture @returns {THREE.WebGLRenderTarget} */
        fromCubemap: (texture) => released(pmrem.fromCubemap(texture)),

        /**
         * keepSkies: links and draws once every sky a switch on this circuit
         * can need (behind the loading screen). Otherwise nothing.
         *
         * @param {object} circuit
         */
        warm(circuit) {
            if (!keepSkies) {
                return;
            }
            const cube = new THREE.WebGLCubeRenderTarget(16, { type: THREE.HalfFloatType });
            try {
                for (const wet of [true, false]) {
                    renderInto(renderer, cube, keptMesh(skyPlanFor(circuit, { wet }), circuit), true);
                }
            } finally {
                cube.dispose();
            }
        },

        /**
         * Starts linking the sky a switch to these options needs. Resolves
         * with its plan once the program is ready, or null when superseded
         * by a newer prepare() or disposed. A later render() with the same
         * options uses it. keepSkies: ready at once.
         *
         * @param {object} circuit
         * @param {{wet?: boolean}} [options]
         * @returns {Promise<SkyPlan|null>}
         */
        prepare(circuit, options = {}) {
            drop();
            const plan = skyPlanFor(circuit, options);
            const mine = ++generation;
            let materials = new Set();
            if (!keepSkies) {
                const mesh = skyMesh(plan, circuit);
                prepared = { key: skyKey(plan), mesh };
                const previous = renderer.getRenderTarget();
                renderer.setRenderTarget(probe);
                materials = renderer.compile(mesh, camera);
                renderer.setRenderTarget(previous);
            }

            return new Promise((resolve) => {
                const check = () => {
                    if (disposed || mine !== generation) {
                        resolve(null);
                        return;
                    }
                    for (const material of materials) {
                        const program = renderer.properties.get(material).currentProgram;
                        if (!program || program.isReady()) {
                            materials.delete(material);
                        }
                    }
                    if (materials.size === 0) {
                        resolve(plan);
                        return;
                    }
                    setTimeout(check, 10);
                };
                // Not synchronously: a prepare() superseded in the same task resolves null.
                queueMicrotask(check);
            });
        },

        /**
         * Renders the sky for these options into `cubeRT`: the kept mesh
         * (keepSkies), the prepared one when it matches, else a new one,
         * freed after.
         *
         * @param {THREE.WebGLCubeRenderTarget} cubeRT
         * @param {object} circuit
         * @param {{wet?: boolean}} [options]
         * @returns {SkyPlan}
         */
        render(cubeRT, circuit, options = {}) {
            const plan = skyPlanFor(circuit, options);
            if (keepSkies) {
                renderInto(renderer, cubeRT, keptMesh(plan, circuit), true);
            } else if (prepared !== null && prepared.key === skyKey(plan)) {
                renderInto(renderer, cubeRT, prepared.mesh);
                prepared = null;
            } else {
                renderInto(renderer, cubeRT, skyMesh(plan, circuit));
            }

            return plan;
        },

        dispose() {
            disposed = true;
            drop();
            for (const mesh of kept.values()) {
                freeMesh(mesh);
            }
            kept.clear();
            pmrem.dispose();
            probe.dispose();
        },
    };
}
