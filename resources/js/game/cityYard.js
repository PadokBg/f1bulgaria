/**
 * What fills a race weekend's free land between the road and the houses of the
 * real city (realCity.js): car parks, teams' trailers, tents, containers,
 * hedges in tubs, tables under parasols; in Monaco's harbour the yachts with
 * their sterns to the quay; behind Baku its three flame-shaped towers.
 *
 * All of it keeps cityStreet.js's distances: nothing nearer than 27 m to the
 * middle of the road, nothing over a man's height nearer than 38 m, uneven
 * gaps, and near the road the tones of the street, so that none of it beats.
 *
 * Deterministic (hashNoise); visual only.
 */

import { SURFACE } from './cityForms.js';
import { hashNoise } from './decor.js';

/** Metres from the middle of the road: first car, first thing taller than a man; metres along the lap from plot to plot. */
const YARD = Object.freeze({ low: 28, tall: 38, pace: 30 });

/** Metres of a cell of the map of taken ground. */
const CELL = 3;

/** Nothing white: a row of white trailers or tents on dark asphalt beats under a television camera that pans over it, by day and by night. */
const PAINT = Object.freeze({
    cars: { near: [0x3a3c40, 0x44474b, 0x55585c, 0x4a4743, 0x36393c], far: [0xd9dadb, 0xb9bcbf, 0x6f7377, 0x2c2e31, 0x27324a, 0x7c2622, 0xc7bfae] },
    trailer: ['8f9396', '7d8185', '3b4048', '26303f', '868a8e'],
    stripe: ['a3322c', '2d4a86', '3f7f6a', 'c08a2e', '20242b'],
    container: ['6f7f8a', '8a5a48', '4f6a5c', '9a917f', '46566e'],
    canvas: ['a39e92', '98948a', 'a09784'],
});

const choose = (list, seed) => list[Math.floor(hashNoise(seed) * list.length) % list.length];

/** A box on the ground: its foot at the lowest corner. u: along, v: across, both unit; half sizes. */
function box(out, [x, y, z], [ux, uz], long, wide, high, look, lid = look) {
    const at = (a, b) => [x + ux * a - uz * b, z + uz * a + ux * b];
    const corner = [at(-long, -wide), at(long, -wide), at(long, wide), at(-long, wide)];
    corner.forEach((p, j) => {
        const q = corner[(j + 1) % 4];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        out.face([[p[0], y, p[1]], [q[0], y, q[1]], [q[0], y + high, q[1]], [p[0], y + high, p[1]]], [(q[1] - p[1]) / len, 0, (p[0] - q[0]) / len], look);
    });
    out.face(corner.map(([a, b]) => [a, y + high, b]), [0, 1, 0], lid);
}

/**
 * @param {object} options
 * @param {import('./track.js').Track} options.track
 * @param {object} options.sampler
 * @param {Function} options.near       realCity.js roadFinder
 * @param {(x: number, z: number) => boolean} options.blocked  Inside a house
 * @param {(row: number) => {out: import('./cityForms.js').CityBuilder, things: import('./cityStreet.js').StreetBuilder}} options.at
 * @param {Array<Array<[number, number]>>} options.taken  Grounds of the stands
 * @param {number|null} options.water   Height below which the land lies under water
 * @param {boolean} options.night
 * @param {{pace?: number, kinds?: string[]}} [options.yards]  cityKits.js: how many times further apart, and what stands there
 * @returns {Generator<void, number>}  How many plots
 */
export function* fillYards({ track, sampler, near, blocked, at, taken, water, night, yards = {} }) {
    const { pace = 1, kinds = ['cars', 'cars', 'trailers', 'trailers', 'tents', 'tents', 'containers'] } = yards;
    const { xs, zs, nx, nz, tx, tz, count, spacing } = track;
    const used = new Set();
    const key = (x, z) => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
    for (const [x, z] of track.landmarks?.trees ?? []) {
        for (const [a, b] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
            used.add(key(x + a, z + b));
        }
    }
    const each = (ring, visit) => {
        const [a, b, , d] = ring;
        const along = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const across = Math.hypot(d[0] - a[0], d[1] - a[1]);
        const m = Math.ceil(along / 2.4);
        const n = Math.ceil(across / 2.4);
        for (let i = 0; i <= m; i++) {
            for (let j = 0; j <= n; j++) {
                if (visit(a[0] + ((b[0] - a[0]) * i) / m + ((d[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * i) / m + ((d[1] - a[1]) * j) / n) === false) {
                    return false;
                }
            }
        }

        return true;
    };
    for (const ring of taken) {
        each(ring, (x, z) => {
            used.add(key(x, z));
        });
    }
    let plots = 0;
    let turn = 0;
    for (const side of [-1, 1]) {
        for (let lane = 0; lane < 3; lane++) {
            for (let m = hashNoise(side * 3 + lane) * 20; m < count * spacing; m += pace * YARD.pace * (0.8 + 0.6 * hashNoise(m + side + lane * 5))) {
                if (++turn % 40 === 0) {
                    yield;
                }
                const i = Math.floor(m / spacing) % count;
                const seed = i * 1.37 + side * 7 + lane * 31;
                const roll = (k) => hashNoise(seed + k * 3.1);
                const kind = choose(lane === 0 ? ['cars', 'cars', 'cars', 'tables', 'tubs'] : kinds, seed + 0.5);
                const [long, deep] = { cars: [24, lane === 0 ? 5 : 16], tables: [16, 7], tubs: [22, 2], trailers: [22, 13], tents: [22, 6], containers: [20, 6] }[kind];
                const first = (lane === 0 ? YARD.low : YARD.tall + 4) + roll(1) * (lane === 0 ? 5 : 11) + (lane === 2 ? 16 : 0);
                const t = [tx[i], tz[i]];
                const n = [nx[i] * side, nz[i] * side];
                const put = (u, v) => [xs[i] + t[0] * u + n[0] * (first + v), zs[i] + t[1] * u + n[1] * (first + v)];
                const ring = [put(-long / 2, 0), put(long / 2, 0), put(long / 2, deep), put(-long / 2, deep)];
                let low = Infinity;
                let high = -Infinity;
                const free = each(ring, (x, z) => {
                    const y = sampler.drawnHeightAt(x, z);
                    low = Math.min(low, y);
                    high = Math.max(high, y);

                    return !used.has(key(x, z)) && !blocked(x, z) && near(x, z)[1] > (lane === 0 ? YARD.low : YARD.tall) - 1.5 && (water === null || y > water + 0.8);
                });
                if (!free || high - low > 2.8) {
                    continue;
                }
                each(ring, (x, z) => {
                    used.add(key(x, z));
                });
                plots++;
                const { out, things } = at(i);
                const ground = (u, v) => {
                    const [x, z] = put(u, v);

                    return [x, sampler.drawnHeightAt(x, z), z];
                };
                if (kind === 'cars') {
                    const paints = first < 46 ? PAINT.cars.near : PAINT.cars.far;
                    for (const v of deep < 8 ? [2.5] : [2.5, 13]) {
                        for (let u = -long / 2 + 1.3; u < long / 2 - 1; u += 2.55) {
                            if (hashNoise(seed + u * 1.7 + v) < 0.2) {
                                continue;
                            }
                            const flip = hashNoise(seed + u) < 0.4 ? -1 : 1;
                            things.add('car-low', ground(u, v), [n[0] * flip, 0, n[1] * flip], choose(paints, seed + u * 3.3 + v), 0.96 + 0.14 * hashNoise(seed + u * 2.1));
                        }
                    }
                } else if (kind === 'tables') {
                    for (let u = -6.5; u <= 6.5; u += 3.6) {
                        for (const v of [1.6, 5]) {
                            const [x, y, z] = ground(u + (hashNoise(seed + u) - 0.5), v);
                            things.add('parasol', [x, y, z], [t[0], 0, t[1]], 0xb9b4a6);
                        }
                    }
                } else if (kind === 'tubs') {
                    for (let u = -long / 2 + 1; u < long / 2; u += 2.4 + hashNoise(seed + u) * 2.2) {
                        things.add('planter', ground(u, 1), [t[0], 0, t[1]], 0xffffff);
                    }
                } else if (kind === 'trailers') {
                    for (let u = -long / 2 + 2; u < long / 2 - 1; u += 3.6 + hashNoise(seed + u) * 2) {
                        const [x, y, z] = ground(u, deep / 2);
                        const paint = choose(PAINT.trailer, seed + u * 1.3);
                        const face = { layer: SURFACE.white, colour: paint, rough: 0.45, light: night ? 0.03 : 0 };
                        box(out, [x, y + 1, z], n, 6.2, 1.25, 2.9, face);
                        box(out, [x, y + 1.7, z], n, 6.22, 1.27, 0.55, { ...face, colour: choose(PAINT.stripe, seed + u) });
                        box(out, [x, y + 0.25, z], n, 5.6, 0.95, 0.8, { colour: '1b1c1f', shade: 0.6 });
                    }
                } else if (kind === 'tents') {
                    const canvas = choose(PAINT.canvas, seed + 9);
                    for (let u = -long / 2 + 2.6; u < long / 2 - 2; u += 5.5) {
                        const [x, y, z] = ground(u, deep / 2);
                        box(out, [x, y, z], t, 2.45, 2.45, 2.5, { layer: SURFACE.white, colour: canvas, shade: 0.92, light: night ? 0.05 : 0 });
                        const eaves = [[-2.6, -2.6], [2.6, -2.6], [2.6, 2.6], [-2.6, 2.6]].map(([a, b]) => [x + t[0] * a + n[0] * b, y + 2.45, z + t[1] * a + n[1] * b]);
                        const top = [x, y + 4.5, z];
                        eaves.forEach((p, j) => {
                            const q = eaves[(j + 1) % 4];
                            const out2 = [(p[0] + q[0]) / 2 - x, (p[2] + q[2]) / 2 - z];
                            const len = Math.hypot(...out2);
                            out.face([p, q, top], [(out2[0] / len) * 0.62, 0.785, (out2[1] / len) * 0.62], { layer: SURFACE.white, colour: canvas, light: night ? 0.07 : 0 });
                        });
                    }
                } else {
                    for (let u = -long / 2 + 3.2; u < long / 2 - 3; u += 6.5) {
                        const [x, y, z] = ground(u, deep / 2);
                        for (let up = 0; up <= (hashNoise(seed + u) < 0.4 ? 1 : 0); up++) {
                            const look = { layer: SURFACE.metal, colour: choose(PAINT.container, seed + u + up * 5), rough: 0.6 };
                            box(out, [x, y + up * 2.6, z], t, 3.03, 1.22, 2.58, look);
                        }
                    }
                }
            }
        }
    }

    return plots;
}

/** One yacht: its stern at `stern` (x, z), its bow the way d points; metres long. */
function yacht(out, [x, z], y, d, long, seed, night) {
    const beam = long * 0.105 + 1;
    const r = [-d[1], d[0]];
    const at = (u, v, up) => [x + d[0] * u + r[0] * v, y + up, z + d[1] * u + r[1] * v];
    const white = hashNoise(seed) < 0.8 ? 'f3f4f4' : '2b3646';
    const free = 1.6 + long * 0.045;
    // The hull: three stations a side, wider at the rail than at the water.
    const plan = [[0, 0.92], [0.55, 1], [0.8, 0.72], [1, 0.03]];
    for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
            const [[a, wa], [b, wb]] = [plan[k], plan[k + 1]];
            const rise = (s) => free * (1 + 0.35 * s * s);
            const len = Math.hypot((b - a) * long, (wb - wa) * beam);
            const n = [((wa - wb) * beam) / len, (((b - a) * long) / len) * side];
            out.face([at(a * long, side * wa * beam * 0.86, -0.4), at(b * long * 0.96, side * wb * beam * 0.8, -0.4), at(b * long, side * wb * beam, rise(b)), at(a * long, side * wa * beam, rise(a))],
                [d[0] * n[0] + r[0] * n[1], 0, d[1] * n[0] + r[1] * n[1]], { layer: SURFACE.white, colour: white, rough: 0.2 });
        }
    }
    out.face([at(0, -0.9 * beam, -0.4), at(0, 0.9 * beam, -0.4), at(0, 0.92 * beam, free), at(0, -0.92 * beam, free)], [-d[0], 0, -d[1]], { layer: SURFACE.white, colour: white, rough: 0.3 });
    out.face(plan.flatMap(([u, w]) => [at(u * long, w * beam, free)]).concat(plan.slice().reverse().map(([u, w]) => at(u * long, -w * beam, free))), [0, 1, 0], { colour: 'b98f5e', shade: 0.9 });
    // Decks: each with a dark band of glass, each shorter than the one below it.
    let up = free;
    const decks = long > 34 ? 3 : 2;
    for (let k = 0; k < decks; k++) {
        const from = long * (0.12 + k * 0.07);
        const to = long * (0.72 - k * 0.13);
        const half = beam * (0.82 - k * 0.12);
        const middle = at((from + to) / 2, 0, up);
        box(out, middle, d, (to - from) / 2, half, 1.9, { layer: SURFACE.white, colour: 'dfe3e4', rough: 0.3 });
        box(out, [middle[0], middle[1] + 0.8, middle[2]], d, (to - from) / 2 + 0.05, half + 0.05, 0.6, { colour: '10161d', rough: 0.15, light: night ? 0.4 : 0 });
        up += 2.05;
    }
    box(out, at(long * 0.4, 0, up), d, 0.25, 0.25, 2.6, { colour: 'e8eaeb' });
}

/**
 * Yachts along a quay: from metre to metre of the lap, where the water begins
 * within reach of the road.
 *
 * @param {object} options
 * @returns {number} How many
 */
export function moorYachts({ track, sampler, at, near, quays, level, night }) {
    const { xs, zs, nx, nz, count, spacing } = track;
    let boats = 0;
    for (const [from, to, side] of quays) {
        for (let m = from, k = 0; m < to; k++) {
            const i = Math.round(m / spacing) % count;
            const long = 24 + hashNoise(i * 1.9 + k) * 22;
            const n = [nx[i] * side, nz[i] * side];
            let edge = null;
            for (let o = 24; o < 90; o += 1.5) {
                if (sampler.drawnHeightAt(xs[i] + n[0] * o, zs[i] + n[1] * o) < level - 1) {
                    edge = o + 3;
                    break;
                }
            }
            m += 11 + long * 0.13 + hashNoise(i + 0.4) * 7;
            if (edge === null || edge < 40) {
                continue;
            }
            const spot = [xs[i] + n[0] * edge, zs[i] + n[1] * edge];
            const bow = [xs[i] + n[0] * (edge + long), zs[i] + n[1] * (edge + long)];
            const middle = [(spot[0] + bow[0]) / 2, (spot[1] + bow[1]) / 2];
            // Afloat from end to end, and no part of the lap before the bow.
            if ([middle, bow].some(([x, z]) => sampler.drawnHeightAt(x, z) > level - 1 || near(x, z)[1] < 40)) {
                continue;
            }
            yacht(at(i).out, spot, level, n, long, i + 0.3, night);
            boats++;
        }
    }

    return boats;
}

/**
 * A tower like a flame: a pointed oval that swells, then leans to its tip.
 * Its front is a family of the kit, floor by floor.
 */
export function flameTower(out, [x, z], ground, { high, wide, turn, lean, family, floor, seed }) {
    const RINGS = 12;
    const SIDES = 12;
    const ring = (h) => {
        const s = h / RINGS;
        const size = wide * (0.86 + 0.62 * s - 1.42 * s ** 3.2) * 0.5;
        const shift = lean * s * s * wide;

        return Array.from({ length: SIDES }, (_, k) => {
            const a = (k / SIDES) * Math.PI * 2;
            const u = Math.cos(a) * size * 1.25 + shift;
            const v = Math.sin(a) * size * 0.72;

            return [x + Math.cos(turn) * u - Math.sin(turn) * v, ground + high * s, z + Math.sin(turn) * u + Math.cos(turn) * v];
        });
    };
    const width = 16;
    for (let h = 0; h < RINGS; h++) {
        const low = ring(h);
        const top = ring(h + 1);
        for (let k = 0; k < SIDES; k++) {
            const next = (k + 1) % SIDES;
            const corners = [low[k], low[next], top[next], top[k]];
            const [p, q] = corners;
            const e = [q[0] - p[0], q[2] - p[2]];
            const long = Math.hypot(...e) || 1;
            const normal = [e[1] / long, 0, -e[0] / long];
            const middle = [(p[0] + q[0]) / 2 - x, (p[2] + q[2]) / 2 - z];
            const sign = normal[0] * middle[0] + normal[2] * middle[1] < 0 ? -1 : 1;
            const down = high - (high * h) / RINGS;
            const less = high / RINGS;
            out.quad(corners, [normal[0] * sign, 0, normal[2] * sign], [[k * width, down], [(k + 1) * width, down], [(k + 1) * width, down - less], [k * width, down - less]], [SIDES * width, high + 60, floor, seed], [255, 255, 255, family], [255, 255, 255, 0]);
        }
    }
}
