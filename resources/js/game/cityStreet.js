/**
 * What stands in the streets and on the roofs of the real city (realCity.js):
 * chimneys, tanks, machines, aerials, parked cars, lamps, planters, iron rails.
 * Small meshes and long strips from one picture (`street.webp`), merged into
 * one draw a stretch of the lap.
 *
 * Beside the road at speed a row of cars would beat as windows do: nothing
 * stands nearer than KEEP metres to the lap, the gaps are never even, and the
 * paint of what is near is as dark as the street.
 */

import * as THREE from 'three';
import { SHADE_HEAD } from './cityShade.js';
import { hashNoise } from './decor.js';
import { applyPatch } from './materialPatch.js';

/** Metres from the middle of the road: where the first car, the first lamp may stand; up to where any of it does. */
const KEEP = Object.freeze({ car: 27, lamp: 30, planter: 24, last: 170, calm: 48 });

/** Car paints near the road and further away, sRGB. */
const PAINTS = Object.freeze({
    near: [0x3a3c40, 0x44474b, 0x2e3440, 0x4a4743, 0x36393c],
    far: [0xd9dadb, 0xb9bcbf, 0x6f7377, 0x2c2e31, 0x27324a, 0x7c2622, 0x3f5a4c, 0xc7bfae],
});

const _colour = new THREE.Color();

/**
 * @param {ArrayBuffer} data   street.bin
 * @param {{meshes: Array<{name: string, v: number, i: number, at: number}>, strips: Record<string, number[]>}} index  street.json
 */
export function streetShapes(data, index) {
    const shapes = {};
    for (const { name, v, i, at } of index.meshes) {
        shapes[name] = {
            position: new Float32Array(data, at, v * 3),
            uv: new Float32Array(data, at + v * 12, v * 2),
            normal: new Int8Array(data, at + v * 20, v * 4),
            index: new Uint16Array(data, at + v * 24, i),
        };
    }

    return { shapes, strips: index.strips };
}

export class StreetBuilder {
    constructor({ shapes, strips }) {
        this.shapes = shapes;
        this.strips = strips;
        this.count = 0;
        this.position = [];
        this.normal = [];
        this.uv = [];
        this.colour = [];
        this.index = [];
    }

    /**
     * One mesh at a place: x of the mesh along `ahead` (which may climb), y up.
     *
     * @param {string} name
     * @param {number[]} at      World metres
     * @param {number[]} ahead   Unit, [x, y, z]
     * @param {number} paint     sRGB
     * @param {number} [size]
     */
    add(name, [x, y, z], ahead, paint, size = 1) {
        const { position, normal, uv, index } = this.shapes[name];
        const [ax, ay, az] = ahead;
        const flat = Math.hypot(ax, az);
        // z of the mesh: level, to the right of `ahead`; its up stands on both.
        const sx = -az / flat;
        const sz = ax / flat;
        const ux = -sz * ay;
        const uy = flat;
        const uz = sx * ay;
        const from = this.count;
        _colour.set(paint);
        for (let i = 0; i < position.length; i += 3) {
            const [a, b, c] = [position[i] * size, position[i + 1] * size, position[i + 2] * size];
            this.position.push(x + ax * a + ux * b + sx * c, y + ay * a + uy * b, z + az * a + uz * b + sz * c);
            const k = (i / 3) * 4;
            // A normal of no length would be black for good: the picture's blur spreads it over the frame.
            const none = normal[k] === 0 && normal[k + 1] === 0 && normal[k + 2] === 0;
            const [p, q, r] = none ? [0, 127, 0] : [normal[k], normal[k + 1], normal[k + 2]];
            this.normal.push(ax * p + ux * q + sx * r, ay * p + uy * q, az * p + uz * q + sz * r, 0);
            this.colour.push(_colour.r, _colour.g, _colour.b);
        }
        for (const value of uv) {
            this.uv.push(value);
        }
        for (const value of index) {
            this.index.push(from + value);
        }
        this.count += position.length / 3;
    }

    /** A strip of the picture upright between two points (x, z), its foot at y: both sides seen. */
    strip(name, a, b, n, y, paint = 0xffffff) {
        const [top, foot, metres] = this.strips[name];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const u0 = hashNoise(a[0] * 0.7 + a[1]);
        _colour.set(paint);
        const from = this.count;
        for (const side of [1, -1]) {
            for (const [p, high, u] of [[a, 0, 0], [b, 0, len], [b, 1, len], [a, 1, 0]]) {
                this.position.push(p[0], y + high * metres, p[1]);
                this.normal.push(n[0] * 127 * side, 0, n[1] * 127 * side, 0);
                this.uv.push(u0 + u / 16, high ? top : foot);
                this.colour.push(_colour.r, _colour.g, _colour.b);
            }
        }
        // Which way round a, b lies seen from the side of n.
        const right = (b[0] - a[0]) * n[1] - (b[1] - a[1]) * n[0] > 0;
        const [o, i] = right ? [from, from + 4] : [from + 4, from];
        this.index.push(o, o + 1, o + 2, o, o + 2, o + 3, i, i + 2, i + 1, i, i + 3, i + 2);
        this.count += 8;
    }

    /** @returns {THREE.BufferGeometry|null} */
    build() {
        if (this.count === 0) {
            return null;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.position), 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(this.normal), 4, true));
        geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.colour), 3));
        geometry.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
        geometry.computeBoundingSphere();

        return geometry;
    }
}

/** On a roof: what a house of this kind carries, metres off its edges. */
export function dressRoof(out, house, tall) {
    const { ring, seed, eaves, axis, tiled, rise, far } = house;
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const inside = (x, z, room) => ring.every((a, j) => {
        const b = ring[(j + 1) % ring.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;

        return ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0])) / len > room;
    });
    const put = (name, u, v, room, y, paint = 0xe4ded0, turned = false) => {
        const x = cx + axis[0] * u - axis[1] * v;
        const z = cz + axis[1] * u + axis[0] * v;
        if (inside(x, z, room)) {
            out.add(name, [x, y, z], turned ? [-axis[1], 0, axis[0]] : [axis[0], 0, axis[1]], paint);
        }
    };
    const roll = (n) => hashNoise(seed * 1.7 + n);
    const fine = far < 150;
    if (tiled) {
        if (!fine) {
            put('vent-box', (roll(1) - 0.5) * 7, 1.2, 1.5, eaves + rise * 0.45);

            return;
        }
        put('chimney', (roll(1) - 0.5) * 7, 1.2, 1.5, eaves + rise * 0.45);
        if (roll(2) < 0.5) {
            put('chimney-wide', (roll(3) - 0.5) * 9, -1.4, 1.5, eaves + rise * 0.35, 0xe4ded0, true);
        }

        return;
    }
    const y = eaves - 0.45;
    put(tall ? 'lift-house' : 'stair-head', (roll(4) - 0.5) * 4, (roll(5) - 0.5) * 2, 3.2, y);
    if (roll(6) < 0.6) {
        put('aircon-row', 5 + roll(7) * 3, (roll(8) - 0.5) * 5, 2, y, 0xffffff);
    }
    if (fine && roll(9) < 0.35) {
        put('tank', -6 - roll(10) * 2, (roll(11) - 0.5) * 5, 1.4, y, 0xffffff);
    }
    if (roll(12) < 0.45) {
        put('vent-box', -3 - roll(13) * 3, (roll(14) - 0.5) * 6, 1.6, y, 0xffffff);
    }
    if (roll(15) < 0.5) {
        put('aerial', 3 * (roll(16) - 0.5), 2.4, 1, y + 0.3, 0xffffff);
    }
    if (roll(17) < 0.4) {
        put('dish', 7 * (roll(18) - 0.5), -3, 1, y, 0xffffff);
    }
}

/**
 * Along the foot of a front that looks at the road: parked cars, a lamp, a planter.
 *
 * @param {StreetBuilder} out
 * @param {{a: number[], b: number[], n: number[], seed: number, sampler: object, near: Function, blocked: (x: number, z: number) => boolean, cafes: boolean}} front
 * @returns {number[][]} Where the lamps' own lights hang, [x, y, z]
 */
export function dressStreet(out, { a, b, n, seed, sampler, near, blocked, cafes }) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const spot = (u, v) => [a[0] + t[0] * u + n[0] * v, a[1] + t[1] * u + n[1] * v];
    const lamps = [];
    const stand = (u, v, keep, length) => {
        const [x, z] = spot(u, v);
        const [, far] = near(x, z);
        if (far < keep || far > KEEP.last || blocked(x, z) || blocked(...spot(u, v + 1.4))) {
            return null;
        }
        const [fx, fz] = spot(u + length / 2, v);
        const [gx, gz] = spot(u - length / 2, v);
        const front = sampler.drawnHeightAt(fx, fz);
        const back = sampler.drawnHeightAt(gx, gz);
        if (Math.abs(front - back) > length * 0.22) {
            return null;
        }
        const climb = (front - back) / length;
        const long = Math.hypot(1, climb);

        return { at: [x, (front + back) / 2, z], ahead: [t[0] / long, climb / long, t[1] / long], far };
    };
    const roll = (k) => hashNoise(seed * 2.3 + k);
    for (let u = 2.8 + roll(0) * 4, k = 1; u < len - 2.5; k++) {
        const place = roll(k) < 0.62 ? stand(u, 3.6, KEEP.car, 4.3) : null;
        if (place) {
            const paints = place.far < KEEP.calm ? PAINTS.near : PAINTS.far;
            const { ahead } = place;
            const back = roll(k + 0.5) < 0.12 ? -1 : 1;
            out.add(place.far > 31 ? 'car-low' : roll(k + 0.2) < 0.3 ? 'car-tall' : 'car', place.at, ahead.map((c) => c * back), paints[Math.floor(roll(k + 0.7) * paints.length)]);
        }
        u += 5 + roll(k + 0.3) * 4.5;
    }
    if (len > 11) {
        const place = stand(len * (0.3 + 0.4 * roll(91)), 2.2, KEEP.lamp, 1);
        if (place) {
            // Its arm (+z of the mesh) reaches over the street.
            const ahead = [n[1], 0, -n[0]];
            out.add('street-lamp', place.at, ahead, 0xffffff);
            lamps.push([place.at[0] + n[0] * 1.75, place.at[1] + 6.9, place.at[2] + n[1] * 1.75]);
        }
    }
    if (cafes) {
        for (let u = 3 + roll(70) * 3, k = 71; u < len - 2; u += 5 + 5 * roll(k), k++) {
            const place = roll(k + 0.4) < 0.4 ? stand(u, 1.1, KEEP.planter, 1) : null;
            if (place) {
                out.add('planter', place.at, [t[0], 0, t[1]], 0xffffff);
            }
        }
    }

    return lamps;
}

/**
 * @param {ImageBitmap|object} image  street.webp
 * @param {number} aniso
 * @param {{night: boolean, shade: object|null}} light  shade: cityShade.js
 */
export function streetMaterial(image, aniso, { night, shade }) {
    const map = new THREE.Texture(image);
    map.flipY = false;
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.anisotropy = aniso;
    map.needsUpdate = true;
    const material = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.62, metalness: 0, alphaTest: 0.5 });
    material.name = 'real-city-street';
    if (night) {
        // The street's light on posts and cars: a lamp must not hang in the air.
        material.emissiveMap = map;
        material.emissive.setRGB(0.05, 0.042, 0.032);
    }

    return shade ? applyPatch(material, {
        name: 'city-street',
        uniforms: shade.uniforms,
        vertexHead: 'varying vec3 vCityAt;',
        vertexMain: 'vCityAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
        fragmentHead: `varying vec3 vCityAt;${SHADE_HEAD}`,
        replace: [['lights_fragment_end', '#include <lights_fragment_end>\n\tfloat cityLit = cityLitAt( vCityAt );\n\treflectedLight.directDiffuse *= cityLit;\n\treflectedLight.directSpecular *= cityLit;']],
    }) : material;
}
