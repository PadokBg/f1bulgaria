/**
 * The shapes of the real city (realCity.js): fronts as single quads, ledges,
 * balconies and roofs as a few more, all with the attributes that
 * cityMaterial.js reads. Fifty bytes a corner, one index a stretch of the lap.
 */

import * as THREE from 'three';

/** Layers of a kit that repeat both ways, and the metres one picture covers. */
export const SURFACE = Object.freeze({ plaster: 32, tiles: 33, roof: 34, paving: 35, stone: 36, concrete: 37, metal: 38, white: 39 });
const METRES = { 32: 4, 33: 2.6, 34: 5, 35: 3, 36: 2.4, 37: 4, 38: 2, 39: 4 };

const COLOURS = new Map();
function bytes(hex) {
    if (!COLOURS.has(hex)) {
        const value = parseInt(hex, 16);
        COLOURS.set(hex, [(value >> 16) & 255, (value >> 8) & 255, value & 255]);
    }

    return COLOURS.get(hex);
}

export class CityBuilder {
    constructor() {
        this.count = 0;
        this.position = [];
        this.normal = [];
        this.wall = [];
        this.house = [];
        this.paint = [];
        this.trim = [];
        this.index = [];
    }

    /**
     * Four corners (or three) in turn, on the side the normal points to.
     *
     * @param {number[][]} corners  [x, y, z]
     * @param {number[]} normal
     * @param {number[][]} places   aWall of each corner
     * @param {number[]} house      aHouse
     * @param {number[]} paint      aPaint, bytes
     * @param {number[]} [trim]     aTrim, bytes
     */
    quad(corners, normal, places, house, paint, trim = [0, 0, 0, 0]) {
        const at = this.count;
        for (let i = 0; i < corners.length; i++) {
            this.position.push(corners[i][0], corners[i][1], corners[i][2]);
            this.normal.push(normal[0], normal[1], normal[2]);
            this.wall.push(places[i][0], places[i][1]);
            this.house.push(house[0], house[1], house[2], house[3]);
            this.paint.push(paint[0], paint[1], paint[2], paint[3]);
            this.trim.push(trim[0], trim[1], trim[2], trim[3]);
        }
        const [a, b, c] = corners;
        const ux = b[0] - a[0];
        const uy = b[1] - a[1];
        const uz = b[2] - a[2];
        const vx = c[0] - a[0];
        const vy = c[1] - a[1];
        const vz = c[2] - a[2];
        const facing = (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2];
        for (let i = 2; i < corners.length; i++) {
            if (facing > 0) {
                this.index.push(at, at + i - 1, at + i);
            } else {
                this.index.push(at, at + i, at + i - 1);
            }
        }
        this.count += corners.length;
    }

    /** A wall between a and b (x, z) with the outward normal n: its bays count from the left of someone who looks at it. */
    front(a, b, n, low, high, { width, high: tall, floor, seed, tint, accent, crown, kind }) {
        // Right of the one who looks: up x n.
        const flip = (b[0] - a[0]) * n[1] - (b[1] - a[1]) * n[0] < 0;
        const [l, r] = flip ? [b, a] : [a, b];
        const down = high - low;
        this.quad(
            [[l[0], low, l[1]], [r[0], low, r[1]], [r[0], high, r[1]], [l[0], high, l[1]]],
            [n[0], 0, n[1]],
            [[0, down], [width, down], [width, 0], [0, 0]],
            [width, tall, floor, seed],
            [...bytes(tint), kind],
            [...bytes(accent), Math.min(255, Math.round(crown * 100))]
        );
    }

    /** A flat piece of a surface, its picture laid out in metres along (u) and up (v). */
    face(corners, normal, { layer = SURFACE.white, colour = 'ffffff', shade = 1, rough = 0.9, light = 0 }) {
        const metres = METRES[layer];
        const flat = Math.abs(normal[1]) > 0.97;
        const side = Math.hypot(normal[0], normal[2]) || 1;
        const places = corners.map(([x, y, z]) => (flat
            ? [x / metres, z / metres]
            : [(x * normal[2] - z * normal[0]) / side / metres, -(y / Math.max(0.2, side)) / metres]));
        this.quad(corners, normal, places, [shade, rough, light, 0], [...bytes(colour), layer]);
    }

    /** A bar along a wall, `depth` out of it: front, top, underside, ends. */
    bar(a, b, n, low, high, depth, look) {
        const p = [a[0] + n[0] * depth, a[1] + n[1] * depth];
        const q = [b[0] + n[0] * depth, b[1] + n[1] * depth];
        const { shade = 1 } = look;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        this.face([[p[0], low, p[1]], [q[0], low, q[1]], [q[0], high, q[1]], [p[0], high, p[1]]], [n[0], 0, n[1]], look);
        this.face([[a[0], high, a[1]], [b[0], high, b[1]], [q[0], high, q[1]], [p[0], high, p[1]]], [0, 1, 0], look);
        this.face([[a[0], low, a[1]], [b[0], low, b[1]], [q[0], low, q[1]], [p[0], low, p[1]]], [0, -1, 0], { ...look, shade: shade * 0.55 });
        for (const [e, f, s] of [[a, p, -1], [b, q, 1]]) {
            this.face([[e[0], low, e[1]], [f[0], low, f[1]], [f[0], high, f[1]], [e[0], high, e[1]]], [t[0] * s, 0, t[1] * s], look);
        }
    }

    /** A slab along a whole floor with a parapet, or an iron rail, at its edge. */
    balcony(a, b, n, y, depth, { colour, rail, solid }) {
        this.bar(a, b, n, y - 0.17, y, depth, { layer: SURFACE.concrete, colour, shade: 0.95 });
        const p = [a[0] + n[0] * depth, a[1] + n[1] * depth];
        const q = [b[0] + n[0] * depth, b[1] + n[1] * depth];
        const strip = (from, to) => [[p[0], y + from, p[1]], [q[0], y + from, q[1]], [q[0], y + to, q[1]], [p[0], y + to, p[1]]];
        if (solid) {
            this.face(strip(0, 1.02), [n[0], 0, n[1]], { layer: SURFACE.plaster, colour: rail });
            this.face(strip(0, 1.02), [-n[0], 0, -n[1]], { layer: SURFACE.plaster, colour: rail, shade: 0.6 });
        } else if (rail !== null) {
            // Glass or iron: the handrail and two lines below it. Bars would beat.
            for (const [from, to] of [[0.95, 1.02], [0.52, 0.55], [0.1, 0.14]]) {
                this.face(strip(from, to), [n[0], 0, n[1]], { colour: rail });
            }
        }
    }

    /** A flat roof behind the parapet. */
    flat(ring, sides, eaves, { colour, wall }) {
        const y = eaves - 0.45;
        const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
        for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, [])) {
            this.face([ring[i], ring[j], ring[k]].map(([x, z]) => [x, y, z]), [0, 1, 0], { layer: SURFACE.roof, colour });
        }
        ring.forEach((a, j) => {
            const b = ring[(j + 1) % ring.length];
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (len > 1 && sides[j] === 0) {
                this.face([[a[0], y, a[1]], [b[0], y, b[1]], [b[0], eaves, b[1]], [a[0], eaves, a[1]]], [(a[1] - b[1]) / len, 0, (b[0] - a[0]) / len], { layer: SURFACE.plaster, colour: wall, shade: 0.8 });
            }
        });
    }

    /** A tiled roof over four corners: its ridge along the longer side. */
    hip(ring, eaves, rise, { colour, soffit }) {
        const len = (i) => Math.hypot(ring[(i + 1) % 4][0] - ring[i % 4][0], ring[(i + 1) % 4][1] - ring[i % 4][1]);
        const first = len(0) + len(2) >= len(1) + len(3) ? 0 : 1;
        const [a, b, c, d] = [0, 1, 2, 3].map((i) => ring[(first + i) % 4]);
        const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const left = mid(d, a);
        const right = mid(b, c);
        const run = Math.hypot(right[0] - left[0], right[1] - left[1]);
        const inset = Math.min(0.42, (len(first + 1) * 0.5) / run);
        const centre = mid(left, right);
        const over = (p) => {
            const k = 0.55 / Math.max(1, Math.hypot(p[0] - centre[0], p[1] - centre[1]));

            return [p[0] + (p[0] - centre[0]) * k, eaves - 0.05, p[1] + (p[1] - centre[1]) * k];
        };
        const e = [left[0] + (right[0] - left[0]) * inset, eaves + rise, left[1] + (right[1] - left[1]) * inset];
        const f = [right[0] + (left[0] - right[0]) * inset, eaves + rise, right[1] + (left[1] - right[1]) * inset];
        const [A, B, C, D] = [a, b, c, d].map(over);
        const ab = new THREE.Vector3();
        const ac = new THREE.Vector3();
        for (const corners of [[A, B, f, e], [C, D, e, f], [B, C, f], [D, A, e]]) {
            ab.set(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1], corners[1][2] - corners[0][2]);
            ac.set(corners[2][0] - corners[0][0], corners[2][1] - corners[0][1], corners[2][2] - corners[0][2]);
            const n = ab.cross(ac).normalize();
            if (n.y < 0) {
                n.negate();
            }
            this.face(corners, n.toArray(), { layer: SURFACE.tiles, colour });
        }
        this.face([A, B, C, D], [0, -1, 0], { colour: soffit, shade: 0.5 });
    }

    /** @returns {THREE.BufferGeometry|null} */
    build() {
        if (this.count === 0) {
            return null;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.position), 3));
        const normals = new Int8Array(this.count * 4);
        for (let i = 0; i < this.count; i++) {
            for (let k = 0; k < 3; k++) {
                normals[i * 4 + k] = Math.round(this.normal[i * 3 + k] * 127);
            }
        }
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 4, true));
        geometry.setAttribute('aWall', new THREE.BufferAttribute(new Float32Array(this.wall), 2));
        geometry.setAttribute('aHouse', new THREE.BufferAttribute(new Float32Array(this.house), 4));
        geometry.setAttribute('aPaint', new THREE.BufferAttribute(new Uint8Array(this.paint), 4, true));
        geometry.setAttribute('aTrim', new THREE.BufferAttribute(new Uint8Array(this.trim), 4, true));
        geometry.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
        geometry.computeBoundingSphere();

        return geometry;
    }
}
