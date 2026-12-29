import * as THREE from 'three';

import { POINT, projectPoint } from './surfaceRule.js';

/**
 * The falling rain (step 7 W7): thin streaks round the camera while it rains.
 * raceLife loads this module at the first wet weather and feeds it from its
 * live, grid and replay frames; a dry session never fetches it.
 *
 * One plain textured quad a drop, all in one draw, with the settings of the
 * contact shadow and the wheel blur (MeshBasicMaterial, a map, blended,
 * fogged): the program every tier links before `ready`, so rain adds none.
 *
 * - A drop is followed for a short, straight way (PATH × its distance) past a
 *   random point of the picture. The way the drops have come since the last
 *   cut says where each one is: the picture depends on the time and the
 *   camera's path since then. A replay repeats it exactly; two frame rates
 *   stand less than a frame's way apart (the frame of a cut knows no speed).
 * - A streak is the drop's way past the camera during one exposure: it falls down
 *   the picture in front of a TV post and leans out of the vanishing point at
 *   speed. It grows and shrinks along its path and never pops.
 * - Distances follow the lens, so a long TV lens shows as many streaks, and as
 *   long, as the cockpit's.
 * - The grey is set as displayed and divided by the exposure of the frame that
 *   draws it: a streak lifts a wet road of 50 of 255 by 0.02 to 0.06 of the
 *   maximum luminance, day and night, hardly shows against the grey sky, and
 *   changes nothing behind it by the flash meter's step of 0.10.
 *
 * None on the rescue tier, under „Без мигащи ефекти“, with reduced motion or
 * while the camera is in a tunnel. Presentation only; a frame allocates
 * nothing.
 */

/** Streaks on a desktop and on a phone. */
export const STREAKS = 120;
export const PHONE_STREAKS = 48;

/** The nearest and the farthest drop (m), through a lens whose upright half angle has the tangent LENS (55°). */
const NEAR = 2.5;
const FAR = 10;
const LENS = 0.52;

/** How far a drop is followed, × its distance above. */
const PATH = 0.42;

/** Fall speed (m/s), and the share of the circuit's wind that carries the drops. */
const FALL = 9;
const WIND = 0.5;

/** A streak's length in time (s): longer on a phone, whose small picture shows it shorter. */
const EXPOSURE = 0.028;
const PHONE_EXPOSURE = 0.04;

/** A streak's quad, twice as wide as its bright core: at least this many pixels, or this share of the picture's height. */
const PIXELS = 3;
const SHARE = 0.0042;
const PHONE_SHARE = 0.0085;

/** The streaks' colour as displayed (linear, before the tone curve's toe). */
export const COLOUR = Object.freeze([0.6, 0.62, 0.65]);

/** The strongest streak's opacity: blended in linear light (a render target), or in sRGB bytes (straight to the canvas). */
export const LINEAR = 0.105;
export const ENCODED = 0.2;

/** What each streak has of it, by turns. */
export const STRENGTHS = Object.freeze([1, 0.95, 0.9, 0.85]);

/** The rain fades in over this way outside a tunnel's ends (m): 0.3 s at 300 km/h. */
const PORTAL = 25;

/** Texels across and along one streak in the texture. */
const ACROSS = 8;
const ALONG = 16;

// Slots of the state (a double in a closure, or handed to a call, would box); slot 0 is the frame's seconds.
const WAY = 1;
const EYE_X = 2;
const EYE_Y = 3;
const EYE_Z = 4;
const CAR_X = 5;
const CAR_Z = 6;
const COVER = 7;
/** The drops' direction in the camera's space, and their way in one exposure (m). */
const DIR_X = 8;
const DIR_Y = 9;
const DIR_Z = 10;
const REACH = 11;

/**
 * @param {{track: import('./track.js').Track, circuit?: object, lowPower?: boolean, quality?: object|null}} options
 *   raceLife's own. quality: Game's live object; shadows 'off' is the rescue tier, also after a fall to it
 * @returns {{mesh: THREE.Mesh, state: Float64Array, update: (ctx: object, wanted: boolean, car: object|null) => void, dispose: () => void}}
 */
export function createFallingRain({ track, circuit, lowPower, quality }) {
    const tunnel = circuit?.tunnel;
    const wind = circuit?.look?.wind;
    const windX = wind ? wind.x * wind.speed * WIND : 0;
    const windZ = wind ? wind.z * wind.speed * WIND : 0;
    const count = lowPower ? PHONE_STREAKS : STREAKS;
    const vertices = new Float32Array(count * 12);
    const uvs = [];
    const index = [];
    for (let i = 0; i < count; i++) {
        const left = (i % STRENGTHS.length) / STRENGTHS.length;
        const right = left + 1 / STRENGTHS.length;
        const at = i * 4;
        uvs.push(left, 1, right, 1, right, 0, left, 0);
        index.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    const position = new THREE.BufferAttribute(vertices, 3).setUsage(THREE.DynamicDrawUsage);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', position);
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    const map = streakTexture();
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
    const mesh = new THREE.Mesh(geometry, material);
    material.name = mesh.name = 'falling-rain';
    mesh.visible = false;
    mesh.frustumCulled = false;
    // After the spray (3), before the car's see-through pillar and the cockpit (97 up).
    mesh.renderOrder = 4;

    const state = new Float64Array(12);
    const point = new Float64Array(4);
    let cut = -1;

    mesh.onBeforeRender = (renderer) => {
        const colour = material.color;
        colour.r = COLOUR[0] / renderer.toneMappingExposure;
        colour.g = COLOUR[1] / renderer.toneMappingExposure;
        colour.b = COLOUR[2] / renderer.toneMappingExposure;
        material.opacity = state[COVER] * (renderer.getRenderTarget() ? LINEAR : ENCODED);
    };

    return {
        mesh,
        /** Slot 0 takes the frame's seconds before update (a double argument would box). */
        state,

        /**
         * One frame, after the camera has its pose.
         *
         * @param {import('./raceLife.js').RaceLifeContext} ctx
         * @param {boolean} wanted  It rains, and flashing effects are allowed
         * @param {object|null} car  The replay's car (ReplayOut); null live
         */
        update(ctx, wanted, car) {
            const camera = ctx.camera;
            camera.updateWorldMatrix(true, false);
            const e = camera.matrixWorld.elements;
            state[COVER] = wanted && quality?.shadows !== 'off' ? 1 : 0;
            if (tunnel) {
                shelter(e);
            }
            mesh.visible = state[COVER] > 0;
            if (!mesh.parent) {
                camera.add(mesh);
            }

            let dt = state[0];
            const fresh = ctx.cutSerial !== cut;
            cut = ctx.cutSerial;
            if (car) {
                // A held or slowed replay holds or slows the rain with its car.
                const x = car.x - state[CAR_X];
                const z = car.z - state[CAR_Z];
                const speed = Math.abs(car.vForward);
                if (!fresh && speed > 1) {
                    dt = Math.min(dt, Math.sqrt(x * x + z * z) / speed);
                }
                state[CAR_X] = car.x;
                state[CAR_Z] = car.z;
            }
            if (!(dt > 1e-4)) {
                return;
            }
            // The drops' velocity past the camera, in the world. The frame of a cut knows no camera speed.
            const k = fresh ? 0 : 1 / dt;
            const x = windX - (e[12] - state[EYE_X]) * k;
            const y = -FALL - (e[13] - state[EYE_Y]) * k;
            const z = windZ - (e[14] - state[EYE_Z]) * k;
            const speed = Math.sqrt(x * x + y * y + z * z);
            state[EYE_X] = e[12];
            state[EYE_Y] = e[13];
            state[EYE_Z] = e[14];
            state[WAY] = fresh ? 0 : state[WAY] + speed * dt;
            state[DIR_X] = (x * e[0] + y * e[1] + z * e[2]) / speed;
            state[DIR_Y] = (x * e[4] + y * e[5] + z * e[6]) / speed;
            state[DIR_Z] = (x * e[8] + y * e[9] + z * e[10]) / speed;
            state[REACH] = speed * (lowPower ? PHONE_EXPOSURE : EXPOSURE);
            if (mesh.visible) {
                draw(ctx);
            }
        },

        dispose() {
            mesh.removeFromParent();
            geometry.dispose();
            material.dispose();
            map.dispose();
        },
    };

    /** None while the camera is in the tunnel, all from PORTAL m outside its ends. */
    function shelter(e) {
        point[POINT.X] = e[12];
        point[POINT.Z] = e[14];
        const row = projectPoint(track, point, null);
        // Game's own rule for a camera on the road (#cameraProgress): no post beside the gallery, no helicopter.
        if (Math.abs(point[POINT.LATERAL]) < 9 && e[13] - track.ys[row] < 8) {
            const metre = row * track.spacing + point[POINT.ALONG];
            state[COVER] *= Math.min(Math.max(tunnel.from - metre, metre - tunnel.to, 0) / PORTAL, 1);
        }
    }

    /** Every streak's quad, in the camera's space. */
    function draw(ctx) {
        const projection = ctx.camera.projectionMatrix.elements;
        const dx = state[DIR_X];
        const dy = state[DIR_Y];
        const dz = state[DIR_Z];
        const zoom = LENS * projection[5];
        const half = Math.max(PIXELS / (ctx.viewportHeight || 1080), lowPower ? PHONE_SHARE : SHARE) / projection[5];
        const { onboard } = ctx;
        for (let i = 0; i < count; i++) {
            const rank = i / count;
            const distance = NEAR * (FAR / NEAR) ** rank;
            const path = distance * PATH;
            const turns = state[WAY] / path + i * 0.618034;
            const turn = Math.floor(turns);
            // This turn's point of the picture (0 to 1), from the drop and the turn alone.
            let across = Math.sin(i * 12.9898 + turn * 78.233) * 43758.5453;
            let up = Math.sin(i * 39.3468 + turn * 11.1351) * 24634.6345;
            across -= Math.floor(across);
            up -= Math.floor(up);
            const gone = (turns - turn) * path;
            const length = Math.min(state[REACH], gone, (path - gone) * 3);
            const from = gone - path / 2;
            const headX = (across * 2 - 1) * projection[5] / projection[0] * LENS * distance + dx * from;
            // Onboard between the car and the halo's hoop, else from the lower edge to over the horizon.
            const headY = (onboard ? up * 0.48 + 0.06 : up * 1.5 - 0.9) * LENS * distance + dy * from;
            const headZ = dz * from - zoom * distance;
            const tailX = headX - dx * length;
            const tailY = headY - dy * length;
            const tailZ = headZ - dz * length;
            // Square to the streak on the picture, at each end's own depth: an even width, the nearest half as wide again.
            let sideX = headY / headZ - tailY / tailZ;
            let sideY = tailX / tailZ - headX / headZ;
            const width = half * (1.5 - rank / 2) / (Math.sqrt(sideX * sideX + sideY * sideY) || 1);
            sideX *= width;
            sideY *= width;
            const at = i * 12;
            vertices[at] = headX + sideX * headZ;
            vertices[at + 1] = headY + sideY * headZ;
            vertices[at + 2] = vertices[at + 5] = headZ;
            vertices[at + 3] = headX - sideX * headZ;
            vertices[at + 4] = headY - sideY * headZ;
            vertices[at + 6] = tailX - sideX * tailZ;
            vertices[at + 7] = tailY - sideY * tailZ;
            vertices[at + 8] = vertices[at + 11] = tailZ;
            vertices[at + 9] = tailX + sideX * tailZ;
            vertices[at + 10] = tailY + sideY * tailZ;
        }
        position.needsUpdate = true;
    }
}

/** One soft streak a strength, side by side: a bell across, eased ends along; white, its shape in the alpha. */
function streakTexture() {
    const width = ACROSS * STRENGTHS.length;
    const data = new Uint8Array(width * ALONG * 4).fill(255);
    for (let i = 0; i < width * ALONG; i++) {
        const across = Math.sin((((i % ACROSS) + 0.5) / ACROSS) * Math.PI);
        const along = Math.sin(((Math.floor(i / width) + 0.5) / ALONG) * Math.PI);
        data[i * 4 + 3] = 255 * STRENGTHS[Math.floor((i % width) / ACROSS)] * across * across * Math.sqrt(along);
    }
    const texture = new THREE.DataTexture(data, width, ALONG);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    return texture;
}
