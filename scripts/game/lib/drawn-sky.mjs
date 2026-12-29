/**
 * The sky the game draws, on the CPU: its radiance in any direction, and the
 * fog's horizon the game takes from it. For checks of anything that stands
 * against the sky (backdrop-selftest) without a WebGL context.
 *
 *   const sky = drawnSky('spa', { lowPower: true, wet: false });
 *   sky.radiance([x, y, z])   // linear rgb as drawn, before the exposure
 *   sky.dispose()
 *
 * The pieces are the game's own: weatherSky.js picks the sky and holds the
 * overcast dome's CPU twin, atmosphere.js (createAtmosphere, sampleSky)
 * samples it and writes FOG_UNIFORMS, which stay set until dispose(). Two
 * things are ported here because they exist only as GLSL or as a texture
 * lookup: three r180's Sky.js (Preetham) and the equirect photograph of
 * public/game-hdri, turned as Game.js #hdriRotation turns it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

import { createAtmosphere, createLightingSnapshot } from '../../../resources/js/game/atmosphere.js';
import { CIRCUITS, circuitFor } from '../../../resources/js/game/circuits.js';
import { domeColors, domeRadiance, hdriFor, skyPlanFor } from '../../../resources/js/game/weatherSky.js';

const { degToRad, radToDeg, clamp } = THREE.MathUtils;

/**
 * three r180 examples/jsm/objects/Sky.js, both shader stages, without the sun
 * disc (it is 0.5° wide and far over any horizon).
 *
 * @param {{turbidity: number, rayleigh: number, mieCoefficient: number, mieDirectionalG: number}} sky
 * @param {number} sunElevation  Degrees
 * @param {number} sunAzimuth  Degrees
 * @returns {(direction: number[]) => number[]}
 */
export function preethamRadiance(sky, sunElevation, sunAzimuth) {
    const sun = new THREE.Vector3().setFromSphericalCoords(1, degToRad(90 - sunElevation), degToRad(sunAzimuth));
    const cutoff = 1.6110731556870734;
    const intensity = 1000 * Math.max(0, 1 - Math.exp(-(cutoff - Math.acos(clamp(sun.y, -1, 1))) / 1.5));
    const fade = 1 - clamp(1 - Math.exp(sun.y / 450000), 0, 1);
    const rayleigh = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5].map((v) => v * (sky.rayleigh - (1 - fade)));
    const mie = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14]
        .map((v) => 0.434 * 0.2 * sky.turbidity * 10e-18 * v * sky.mieCoefficient);
    const g = sky.mieDirectionalG;
    const low = clamp((1 - sun.y) ** 5, 0, 1);

    return ([x, y, z]) => {
        const zenith = Math.acos(Math.max(0, y));
        const inverse = 1 / (Math.cos(zenith) + 0.15 * (93.885 - radToDeg(zenith)) ** -1.253);
        const cos = x * sun.x + y * sun.y + z * sun.z;
        const rayleighPhase = 0.05968310365946075 * (1 + (cos * 0.5 + 0.5) ** 2);
        const miePhase = 0.07957747154594767 * ((1 - g * g) / (1 - 2 * g * cos + g * g) ** 1.5);

        return [0, 1, 2].map((c) => {
            const extinction = Math.exp(-(rayleigh[c] * 8.4e3 + mie[c] * 1.25e3) * inverse);
            const scatter = intensity * ((rayleigh[c] * rayleighPhase + mie[c] * miePhase) / (rayleigh[c] + mie[c]));
            const light = (scatter * (1 - extinction)) ** 1.5 * (1 + (Math.sqrt(scatter * extinction) - 1) * low);

            return ((light + 0.1 * extinction) * 0.04 + [0, 0.0003, 0.00075][c]) ** (1 / (1.2 + 1.2 * fade));
        });
    };
}

/** @type {Map<string, {data: Uint16Array, width: number, height: number}>} */
const photographs = new Map();

/**
 * @param {string} name
 * @returns {{data: Uint16Array, width: number, height: number}} Half floats, RGBA, the zenith in row 0
 */
function photograph(name) {
    if (!photographs.has(name)) {
        const file = readFileSync(fileURLToPath(new URL(`../../../public/game-hdri/${name}.hdr`, import.meta.url)));
        photographs.set(name, new HDRLoader().parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)));
    }

    return photographs.get(name);
}

/**
 * The photograph as the background shows it, averaged over about 1.5° × 1°
 * (single texels hold cloud detail that no silhouette is compared with).
 *
 * @param {string} name
 * @param {object} circuit
 * @returns {(direction: number[]) => number[]}
 */
function photographRadiance(name, circuit) {
    const { data, width, height } = photograph(name);
    const angle = (azimuth) => Math.atan2(Math.cos(degToRad(azimuth)), Math.sin(degToRad(azimuth)));
    // The photograph's own sun, as circuits.js notes it for the circuits that start under it.
    const { hdriSunAzimuth } = Object.values(CIRCUITS).find(({ atmosphere }) => (atmosphere.hdri ?? 'sky_2k') === name).atmosphere;
    const turn = angle(hdriSunAzimuth) - angle(circuit.atmosphere.sunAzimuth);

    return ([x, y, z]) => {
        const u = THREE.MathUtils.euclideanModulo((Math.atan2(z, x) + turn) / (2 * Math.PI) + 0.5, 1) * width;
        const v = ((90 - radToDeg(Math.asin(clamp(y, -1, 1)))) / 180) * (height - 1);
        const sum = [0, 0, 0];
        for (let dy = -2; dy <= 2; dy++) {
            const row = clamp(Math.round(v) + dy, 0, height - 1);
            for (let dx = -4; dx <= 4; dx++) {
                const i = (row * width + THREE.MathUtils.euclideanModulo(Math.floor(u) + dx, width)) * 4;
                for (let c = 0; c < 3; c++) {
                    sum[c] += THREE.DataUtils.fromHalfFloat(data[i + c]) / 45;
                }
            }
        }

        return sum;
    };
}

/**
 * atmosphere.js averageCubeBand over a cube of `size`, on the CPU: every
 * fourth texel centre of the four side faces' rows.
 *
 * @param {(direction: number[]) => number[]} radiance
 * @param {number} size
 * @param {number} from  Degrees
 * @param {number} to  Degrees
 * @returns {THREE.Color}
 */
function cubeBand(radiance, size, from, to) {
    const rowOf = (elevation) => clamp(Math.round(((1 - Math.tan(degToRad(elevation))) / 2) * size), 0, size - 1);
    const first = rowOf(to);
    const rows = Math.max(1, rowOf(from) - first);
    const sum = [0, 0, 0];
    let count = 0;
    for (let row = first; row < first + rows; row++) {
        const up = 1 - (2 * (row + 0.5)) / size;
        for (let column = 0; column < size; column += 4) {
            const across = (2 * (column + 0.5)) / size - 1;
            const k = 1 / Math.hypot(1, up, across);
            for (const direction of [[k, up * k, across * k], [-k, up * k, across * k], [across * k, up * k, k], [across * k, up * k, -k]]) {
                radiance(direction).forEach((value, c) => {
                    sum[c] += value;
                });
                count++;
            }
        }
    }

    return new THREE.Color(sum[0] / count, sum[1] / count, sum[2] / count);
}

/**
 * @param {string} slug
 * @param {{lowPower?: boolean, wet?: boolean, rescue?: boolean, visualsV2?: boolean, photo?: boolean}} [options]
 *        photo: false draws the procedural sky on desktop too (the photograph missed its 6 s, or the rain began)
 * @returns {{name: string, exposure: number, radiance: (direction: number[]) => number[], dispose: () => void}}
 */
export function drawnSky(slug, { lowPower = false, wet = false, rescue = false, visualsV2 = true, photo = true } = {}) {
    const circuit = circuitFor(slug);
    const renderer = { toneMappingExposure: circuit.atmosphere.exposure };
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit, slug, lowPower, visualsV2, wet, rescue });
    const night = circuit.atmosphere.night === true;
    const dryPhoto = night ? null : circuit.atmosphere.hdri ?? 'sky_2k';
    const name = lowPower || !photo ? null : visualsV2 ? hdriFor(circuit, wet) : dryPhoto;
    let radiance;
    if (name !== null) {
        radiance = photographRadiance(name, circuit);
        atmosphere.sampleSky({ hdr: { image: photograph(name) } });
    } else {
        const plan = skyPlanFor(circuit, { wet: visualsV2 && wet, rescue, legacy: !visualsV2 });
        if (plan.mode === 'dome') {
            const colours = domeColors(circuit, { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
            radiance = ([, y]) => domeRadiance(y, colours, new THREE.Color()).toArray();
        } else {
            radiance = preethamRadiance(plan.sky, plan.sunElevation, plan.sunAzimuth);
        }
        const size = lowPower ? 256 : 512;
        atmosphere.sampleSky({ bands: { horizon: cubeBand(radiance, size, 2, 7), zenith: cubeBand(radiance, size, 30, 40) } });
    }
    const level = atmosphere.lightingSnapshot(createLightingSnapshot()).backgroundIntensity;

    return {
        name: name ?? 'procedural',
        exposure: renderer.toneMappingExposure,
        radiance: (direction) => radiance(direction).map((value) => value * level),
        dispose: () => atmosphere.dispose(),
    };
}
