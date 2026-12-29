/**
 * What a night circuit is known by from afar, where the map's houses do not show it: the three towers with the long deck
 * on top over the bay at Marina Bay, and the lit shell of the hotel that bridges the road at Yas Marina. Part of the lazy
 * dressing (trackDressing.js, `circuit.landmark`), on phones too.
 *
 * One mesh each, unlit with vertex colours: backdrop.js's program, one draw.
 *
 * Photosensitivity: nothing of it moves or changes, the hotel's colours only drift along its length; under a tenth of the
 * maximum luminance on the screen, the deck's thin line excepted, which stands most of a kilometre away. Over the road the
 * shell's lattice differs by a sixth of its own light, a hundredth on the screen: no beat as it passes overhead.
 */

import * as THREE from 'three';

import { hashNoise } from './decor.js';

/** Quads of one paint a corner, into one non-indexed mesh. */
function sheet() {
    const position = [];
    const color = [];

    return {
        /** @param {number[][]} corners a, b, c, d round the quad @param {number[][]} paint One colour, or one a corner */
        quad(corners, paint) {
            for (const k of [0, 1, 2, 0, 2, 3]) {
                position.push(...corners[k]);
                color.push(...(paint[k] ?? paint[0]));
            }
        },
        mesh(name) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
            geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
            const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false }));
            mesh.name = name;

            return mesh;
        },
    };
}

const mix = (a, b, t) => a.map((v, c) => v + (b[c] - v) * t);

/** Along `axis` (radians from +x towards +z) and across it, from a middle in plan. */
const frameOf = ([x, z], axis) => {
    const [ux, uz] = [Math.cos(axis), Math.sin(axis)];

    return (u, y, w) => [x + ux * u - uz * w, y, z + uz * u + ux * w];
};

const TOWERS = Object.freeze({
    height: 190,
    /** Along the row: the middles of the three and the width of each. */
    middles: [-104, 0, 104],
    width: 74,
    /** Two legs that lean on each other: half the depth at the foot and at the top. */
    foot: 26,
    top: 11,
    cells: [9, 24],
});

/**
 * @param {{at: number[], axis: number}} cfg  World metres (x, z) of the middle tower, and the direction of the row
 * @param {number} ground
 */
function buildTowers({ at, axis }, ground) {
    const out = sheet();
    const place = frameOf(at, axis);
    const [across, floors] = TOWERS.cells;
    const { height, width } = TOWERS;
    TOWERS.middles.forEach((middle, n) => {
        for (const side of [-1, 1]) {
            const depth = (v) => side * (TOWERS.top + (TOWERS.foot - TOWERS.top) * (1 - v) ** 2);
            for (let row = 0; row < floors; row++) {
                const [v0, v1] = [row / floors, (row + 1) / floors];
                for (let k = 0; k < across; k++) {
                    const [u0, u1] = [k, k + 1].map((c) => middle + (c / across - 0.5) * width);
                    // Rooms lit singly, in groups: one in three.
                    const light = hashNoise(n * 911 + row * 37 + k * 5.3 + side * 13);
                    const paint = light > 0.68 ? mix([0.1, 0.078, 0.05], [0.15, 0.12, 0.085], (light - 0.68) * 3) : mix([0.034, 0.033, 0.034], [0.05, 0.046, 0.044], light);
                    out.quad([place(u0, ground + v0 * height, depth(v0)), place(u1, ground + v0 * height, depth(v0)), place(u1, ground + v1 * height, depth(v1)), place(u0, ground + v1 * height, depth(v1))], [paint]);
                }
            }
        }
        // Its two narrow ends, dark.
        for (const end of [-width / 2, width / 2]) {
            out.quad([place(middle + end, ground, -TOWERS.foot), place(middle + end, ground, TOWERS.foot), place(middle + end, ground + height, TOWERS.top), place(middle + end, ground + height, -TOWERS.top)], [[0.036, 0.035, 0.037]]);
        }
    });
    // The deck: a long hull, pointed at both ends, that stands out over the last tower; lit along its edge.
    const hull = Array.from({ length: 17 }, (_, k) => {
        const t = k / 16;

        return { u: -165 + 345 * t, w: 19 * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 4)) };
    });
    for (let k = 0; k < hull.length - 1; k++) {
        const [a, b] = [hull[k], hull[k + 1]];
        const y = ground + height;
        for (const side of [-1, 1]) {
            out.quad([place(a.u, y, side * a.w * 0.6), place(b.u, y, side * b.w * 0.6), place(b.u, y + 9, side * b.w), place(a.u, y + 9, side * a.w)], [[0.07, 0.06, 0.085]]);
            out.quad([place(a.u, y + 9, side * a.w), place(b.u, y + 9, side * b.w), place(b.u, y + 13, side * b.w), place(a.u, y + 13, side * a.w)], [[0.3, 0.26, 0.34]]);
        }
        out.quad([place(a.u, y, -a.w * 0.6), place(b.u, y, -b.w * 0.6), place(b.u, y, b.w * 0.6), place(a.u, y, a.w * 0.6)], [[0.05, 0.045, 0.06]]);
    }

    return out.mesh('night-towers');
}

/** The shell's light along its length: violet, blue, a colder blue, linear. */
const SHELL_PAINT = Object.freeze([[0.075, 0.05, 0.14], [0.042, 0.06, 0.165], [0.036, 0.075, 0.16], [0.05, 0.055, 0.16]]);

/**
 * @param {{from: number[], to: number[], width: number, eaves: number, crest: number}} cfg  World metres (x, z) of its two
 *        ends; its width; how high over the road its edge and its crest hang; `span`: where along it the road runs under it, 0 to 1
 * @param {number} ground  The road's height under it
 */
function buildShell({ from, to, width, eaves, crest, span }, ground) {
    const out = sheet();
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const place = frameOf(from, Math.atan2(to[1] - from[1], to[0] - from[0]));
    const [along, across] = [104, 22];
    // Two humps over the wings, a saddle over the road, and both ends drawn in and down. It hangs low over the wings and
    // rises to its eaves where the road runs under it.
    const bridge = (t) => Math.exp(-(((t - span) / 0.16) ** 4));
    const point = (i, k) => {
        const [t, s] = [i / along, (k / across) * 2 - 1];
        const reach = Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 6));
        const rise = (0.86 + 0.14 * Math.cos(4 * Math.PI * t - Math.PI)) * reach;
        const sway = 5 * Math.sin(2 * Math.PI * t);

        const foot = 3 + (eaves - 3) * bridge(t);

        return place(t * length, ground + foot + (crest - foot) * rise * (1 - s * s) ** 0.6, sway + (s * width * (0.55 + 0.45 * reach)) / 2);
    };
    const paint = (i, k) => {
        const t = (i / along) * (SHELL_PAINT.length - 1);
        const n = Math.min(SHELL_PAINT.length - 2, Math.floor(t));

        // Brighter towards the crest.
        return mix(SHELL_PAINT[n], SHELL_PAINT[n + 1], t - n).map((v) => v * (0.62 + 0.38 * (1 - Math.abs((k / across) * 2 - 1))));
    };
    for (let i = 0; i < along; i++) {
        for (let k = 0; k < across; k++) {
            const corners = [[i, k], [i + 1, k], [i + 1, k + 1], [i, k + 1]];
            // Every other knot is a lamp: diamonds, a sixth brighter than what lies between.
            out.quad(corners.map((c) => point(...c)), corners.map(([a, b]) => paint(a, b).map((v) => v * ((a + b) % 2 ? 0.86 : 1.02))));
        }
    }

    return out.mesh('night-hotel');
}

/**
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit  landmark: `towers` or `hotel`
 * @returns {{group: THREE.Group}}
 */
export function buildNightMark(track, circuit) {
    const cfg = circuit.landmark;
    const row = cfg.along === undefined ? 0 : Math.round(cfg.along / track.spacing) % track.count;
    const group = new THREE.Group();
    group.name = 'night-mark';
    group.add(cfg.type === 'towers' ? buildTowers(cfg, track.ys[row] - 4) : buildShell(cfg, track.ys[row]));

    return { group };
}
