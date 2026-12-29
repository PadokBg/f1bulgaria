/**
 * The shade that the real city's houses throw (realCity.js): one picture seen
 * from above that says up to which height each place lies in some house's
 * shade. Ground, fronts, roofs, cars and stands read it, so a street has a
 * sunny and a shaded side and a tower darkens the roofs behind it. The road
 * itself keeps today's light: it takes no part in this.
 *
 * Built once with the houses; nothing of it moves. By night there is none.
 */

import * as THREE from 'three';

/** Texels of the picture, metres of land round the lap that it covers, no shadow longer than this. */
const SIZE = 2048;
const ROUND = 260;
const LONGEST = 160;

/**
 * @param {object} options
 * @param {import('./track.js').Track} options.track
 * @param {THREE.Vector3} options.sun  atmosphere.js sunDirectionFor
 * @param {Array<{ring: Array<[number, number]>, foot: number, top: number}>} options.houses  Metres in the world; the outline's area positive
 * @returns {Generator<void, {uniforms: object, dispose: () => void}>}
 */
export function* cityShade({ track, sun, houses }) {
    const low = [Infinity, Infinity];
    const high = [-Infinity, -Infinity];
    for (let i = 0; i < track.count; i += 4) {
        low[0] = Math.min(low[0], track.xs[i] - ROUND);
        low[1] = Math.min(low[1], track.zs[i] - ROUND);
        high[0] = Math.max(high[0], track.xs[i] + ROUND);
        high[1] = Math.max(high[1], track.zs[i] + ROUND);
    }
    const bottom = houses.reduce((least, house) => Math.min(least, house.foot), Infinity) - 1;
    const span = houses.reduce((most, house) => Math.max(most, house.top), -Infinity) - bottom;
    const data = new Uint8Array(SIZE * SIZE);
    const kx = SIZE / (high[0] - low[0]);
    const kz = SIZE / (high[1] - low[1]);
    const climb = sun.y / Math.hypot(sun.x, sun.z);
    // The way a shadow runs, texels a metre.
    const away = [(-sun.x / Math.hypot(sun.x, sun.z)) * kx, (-sun.z / Math.hypot(sun.x, sun.z)) * kz];
    for (const [h, { ring, foot, top }] of houses.entries()) {
        if (h % 90 === 89) {
            yield;
        }
        const long = Math.min(LONGEST, (top - foot + 2) / climb);
        const s = [away[0] * long, away[1] * long];
        for (let j = 0; j < ring.length; j++) {
            const p = ring[j];
            const q = ring[(j + 1) % ring.length];
            const a = [(p[0] - low[0]) * kx, (p[1] - low[1]) * kz];
            const e = [(q[0] - p[0]) * kx, (q[1] - p[1]) * kz];
            // Only a side that looks away from the sun throws: what the others would throw falls on the house itself.
            const turn = e[0] * s[1] - e[1] * s[0];
            if (turn > -1e-6) {
                continue;
            }
            const us = [a[0], a[0] + e[0], a[0] + s[0], a[0] + e[0] + s[0]];
            const vs = [a[1], a[1] + e[1], a[1] + s[1], a[1] + e[1] + s[1]];
            const u1 = Math.min(SIZE - 2, Math.ceil(Math.max(...us)));
            const v1 = Math.min(SIZE - 2, Math.ceil(Math.max(...vs)));
            for (let v = Math.max(1, Math.floor(Math.min(...vs))); v <= v1; v++) {
                for (let u = Math.max(1, Math.floor(Math.min(...us))); u <= u1; u++) {
                    const dx = u + 0.5 - a[0];
                    const dz = v + 0.5 - a[1];
                    const along = (dx * s[1] - dz * s[0]) / turn;
                    const out = (e[0] * dz - e[1] * dx) / turn;
                    if (along < -0.001 || along > 1.001 || out < 0 || out > 1) {
                        continue;
                    }
                    const value = Math.round((255 * (top - out * long * climb - bottom)) / span);
                    const at = v * SIZE + u;
                    if (value > data[at]) {
                        data[at] = value;
                    }
                }
            }
        }
    }
    const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RedFormat, THREE.UnsignedByteType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    return {
        uniforms: {
            tCityShade: { value: texture },
            uCityShadeAt: { value: new THREE.Vector4(low[0], low[1], 1 / (high[0] - low[0]), 1 / (high[1] - low[1])) },
            uCityShadeUp: { value: new THREE.Vector2(bottom, span) },
        },
        dispose: () => texture.dispose(),
    };
}

/** How much sun a place in the world has: 1 all, 0 none; its edge as soft as the picture is coarse. */
export const SHADE_HEAD = `
uniform highp sampler2D tCityShade;
uniform vec4 uCityShadeAt;
uniform vec2 uCityShadeUp;
float cityLitAt( vec3 at ) {
	float up = texture2D( tCityShade, ( at.xz - uCityShadeAt.xy ) * uCityShadeAt.zw ).r;
	return 1.0 - step( 0.002, up ) * smoothstep( 0.2, 1.6, uCityShadeUp.x + up * uCityShadeUp.y - at.y );
}`;
