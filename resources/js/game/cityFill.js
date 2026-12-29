/**
 * The rest of the city (realCity.js): houses on the empty land behind the ones
 * the map gives, where circuits.js `realCity.fill` says that town stands there.
 * Never nearer than `from` metres to any part of the lap, never across a line
 * on which one part of the road sees another (the TV director's posts look
 * along those), never on an outline of the map, a tree or water. Towers keep
 * twice the distance: the helicopter flies there.
 */

import { hashNoise } from './decor.js';

/** Metres of the lap that a camera may look over, from one row to another, and how wide such a line is. */
const VIEW = Object.freeze({ along: 480, step: 40, wide: 16 });

/** Metres of a cell of the map of taken ground. */
const CELL = 8;

/**
 * @param {object} options
 * @param {{area: Array<[number, number]>, from: number, to: number, lot: number, floors: [number, number], towers: number, tall: [number, number], share: number}} options.fill
 * @param {import('./track.js').Track} options.track
 * @param {import('./terrain.js').TerrainSampler} options.sampler
 * @param {Array<Array<[number, number]>>} options.rings  The map's outlines
 * @param {(x: number, z: number) => [number, number]} options.near  The nearest row and its distance
 * @returns {Generator<void, Array<{ring: Array<[number, number]>, top: number}>>}
 */
export function* fillTown({ fill, track, sampler, rings, near }) {
    const taken = new Set();
    const key = (x, z) => Math.round(x / CELL) * 4096 + Math.round(z / CELL);
    const mark = (x, z, radius) => {
        for (let a = -radius; a <= radius; a += CELL) {
            for (let b = -radius; b <= radius; b += CELL) {
                taken.add(key(x + a, z + b));
            }
        }
    };
    const { xs, zs, count, spacing } = track;
    // Lines of sight between parts of the road.
    const rows = Math.round(VIEW.step / spacing);
    for (let i = 0; i < count; i += rows) {
        for (let k = 2 * rows; k * spacing <= VIEW.along; k += rows) {
            const j = (i + k) % count;
            const steps = Math.ceil(Math.hypot(xs[j] - xs[i], zs[j] - zs[i]) / CELL);
            for (let t = 0; t <= steps; t++) {
                mark(xs[i] + ((xs[j] - xs[i]) * t) / steps, zs[i] + ((zs[j] - zs[i]) * t) / steps, VIEW.wide);
            }
        }
    }
    yield;
    const known = [];
    for (const ring of rings) {
        let longest = 0;
        let turn = 0;
        ring.forEach(([ax, az], j) => {
            const [bx, bz] = ring[(j + 1) % ring.length];
            const len = Math.hypot(bx - ax, bz - az);
            for (let t = 0; t <= len; t += CELL / 2) {
                mark(ax + ((bx - ax) * t) / len, az + ((bz - az) * t) / len, CELL);
            }
            if (len > longest) {
                longest = len;
                turn = Math.atan2(bz - az, bx - ax);
            }
        });
        known.push([ring[0][0], ring[0][1], turn]);
    }
    for (const [x, z] of track.landmarks?.trees ?? []) {
        mark(x, z, CELL / 2);
    }
    yield;

    const within = (area, x, z) => area.reduce((odd, [ax, az], j) => {
        const [bx, bz] = area[(j + 1) % area.length];

        return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !odd : odd;
    }, false);
    // `outside`: never on the land that the lap runs round.
    const lap = fill.outside ? Array.from({ length: Math.floor(count / 4) }, (_, k) => [xs[k * 4], zs[k * 4]]) : null;
    const inside = (x, z) => within(fill.area, x, z) && !(lap && within(lap, x, z));
    const inOld = (x, z) => fill.old !== undefined && within(fill.old, x, z);
    const lowX = Math.min(...fill.area.map((p) => p[0]));
    const highX = Math.max(...fill.area.map((p) => p[0]));
    const lowZ = Math.min(...fill.area.map((p) => p[1]));
    const highZ = Math.max(...fill.area.map((p) => p[1]));
    const out = [];
    for (let i = 0, x0 = lowX; x0 < highX; x0 += fill.lot, i++) {
        for (let j = 0, z0 = lowZ; z0 < highZ; z0 += fill.lot, j++) {
            const seed = i * 131 + j * 17 + 5;
            const x = x0 + (hashNoise(seed) - 0.5) * fill.lot * 0.5;
            const z = z0 + (hashNoise(seed + 0.3) - 0.5) * fill.lot * 0.5;
            // Quarters: thicker here, thinner there.
            const quarter = hashNoise(Math.floor(x / 190) * 7 + Math.floor(z / 190) * 13 + 2);
            if (!inside(x, z) || hashNoise(seed + 0.6) > fill.share * (0.65 + 0.5 * quarter)) {
                continue;
            }
            const [, far] = near(x, z);
            if (far < fill.from || far > fill.to) {
                continue;
            }
            const ground = sampler.drawnHeightAt(x, z);
            const sx = sampler.drawnHeightAt(x + 12, z) - ground;
            const sz = sampler.drawnHeightAt(x, z + 12) - ground;
            const steep = Math.hypot(sx, sz) / 12;
            // On a hill along the slope, else as the nearest house of the map stands.
            let turn = Math.atan2(sx, -sz);
            if (steep < 0.07) {
                let best = Infinity;
                for (const [kx, kz, kt] of known) {
                    const d = (kx - x) ** 2 + (kz - z) ** 2;
                    if (d < best) {
                        best = d;
                        turn = kt;
                    }
                }
            }
            const tower = far > fill.from * 2 && !inOld(x, z) && hashNoise(seed + 0.9) < fill.towers;
            const long = (tower ? 20 : 15 + 16 * hashNoise(seed + 1.2)) / 2;
            const deep = (tower ? 17 : 11 + 4 * hashNoise(seed + 1.5)) / 2;
            const ux = Math.cos(turn);
            const uz = Math.sin(turn);
            const at = (u, v) => [x + ux * u - uz * v, z + uz * u + ux * v];
            const spots = [at(0, 0), at(long, deep), at(-long, deep), at(long, -deep), at(-long, -deep), at(long, 0), at(-long, 0), at(0, deep), at(0, -deep)];
            if (spots.some(([px, pz]) => taken.has(key(px, pz)))) {
                continue;
            }
            const [least, most] = tower ? fill.tall : inOld(x, z) ? [3, 6] : fill.floors;
            const floors = Math.round(least + (most - least) * hashNoise(seed + 1.8));
            const ring = [at(-long, -deep), at(long, -deep), at(long, deep), at(-long, deep)];
            for (const [px, pz] of spots) {
                mark(px, pz, CELL / 2);
            }
            out.push({ ring, top: ground + 5 + floors * 3.15 });
        }
        if (i % 12 === 11) {
            yield;
        }
    }

    return out;
}
