/**
 * The noise the volume clouds are cut from (skyClouds.js), made by the code
 * itself, always the same: nothing is downloaded. Two 3D textures and one
 * map, all tileable:
 *
 *   shape   64³ RG   R Perlin-Worley (billows of two sizes), G Worley fbm
 *   detail  32³ R    Worley fbm, eats the edges
 *   weather 256² RGBA  R where a cloud stands, G how tall it is, B the high
 *           streaks (stretched along x), A the slow unevenness of a ceiling
 *
 * cloudNoiseTasks() is a generator: each step is a few milliseconds of work,
 * so the loading screen's landing queue can put them between frames.
 */

const SHAPE = 64;
const DETAIL = 32;
const WEATHER = 256;

/**
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} seed
 * @returns {number} An unsigned 32-bit hash
 */
function hash3(x, y, z, seed) {
    let h = seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);

    return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Feature points of a tileable grid of cells, with a rim of one cell copied
 * from the other side, so a look at the neighbours needs no wrapping.
 */
function cellGrid(cells, seed) {
    const side = cells + 2;
    const points = new Float32Array(side * side * side * 3);
    const wrap = (i) => (i - 1 + cells) % cells;
    for (let z = 0, i = 0; z < side; z++) {
        for (let y = 0; y < side; y++) {
            for (let x = 0; x < side; x++, i += 3) {
                points[i] = x - 1 + hash3(wrap(x), wrap(y), wrap(z), seed) / 2 ** 32;
                points[i + 1] = y - 1 + hash3(wrap(x), wrap(y), wrap(z), seed + 101) / 2 ** 32;
                points[i + 2] = z - 1 + hash3(wrap(x), wrap(y), wrap(z), seed + 202) / 2 ** 32;
            }
        }
    }

    return { cells, side, points };
}

/** Inverted Worley distance, 1 at a feature point; u, v, w in repeats (0..1). */
function worley({ cells, side, points }, u, v, w) {
    const x = u * cells;
    const y = v * cells;
    const z = w * cells;
    const first = ((Math.floor(z) * side + Math.floor(y)) * side + Math.floor(x)) * 3;
    let best = 1;
    for (let k = 0, plane = first; k < 3; k++, plane += side * side * 3) {
        for (let j = 0, row = plane; j < 3; j++, row += side * 3) {
            for (let p = row; p < row + 9; p += 3) {
                const dx = points[p] - x;
                const dy = points[p + 1] - y;
                const dz = points[p + 2] - z;
                const d = dx * dx + dy * dy + dz * dz;
                if (d < best) {
                    best = d;
                }
            }
        }
    }

    return 1 - Math.sqrt(best);
}

const GRADIENTS = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];

/** The gradients of a tileable lattice, its far faces copied from the near ones. `layers`: along w (1 = a flat cut). */
function lattice(cellsU, cellsV, cellsW, seed) {
    const side = cellsU + 1;
    const rows = cellsV + 1;
    const table = new Float32Array(side * rows * (cellsW + 1) * 3);
    for (let z = 0, i = 0; z <= cellsW; z++) {
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < side; x++, i += 3) {
                const g = (hash3(x % cellsU, y % cellsV, z % cellsW, seed) % 12) * 3;
                table[i] = GRADIENTS[g];
                table[i + 1] = GRADIENTS[g + 1];
                table[i + 2] = GRADIENTS[g + 2];
            }
        }
    }

    return { cellsU, cellsV, cellsW, side, plane: side * rows, table };
}

/** Tileable gradient noise, about −0.8..0.8; u, v, w in repeats (0..1). */
function perlin({ cellsU, cellsV, cellsW, side, plane, table }, u, v, w) {
    const x = u * cellsU;
    const y = v * cellsV;
    const z = w * cellsW;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cz = Math.floor(z);
    const fx = x - cx;
    const fy = y - cy;
    const fz = z - cz;
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const sz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    let sum = 0;
    for (let k = 0; k <= 1; k++) {
        for (let j = 0; j <= 1; j++) {
            const row = ((cz + k) * plane + (cy + j) * side + cx) * 3;
            const across = table[row + 1] * (fy - j) + table[row + 2] * (fz - k);
            const next = table[row + 4] * (fy - j) + table[row + 5] * (fz - k);
            const a = table[row] * fx + across;
            const b = table[row + 3] * (fx - 1) + next;
            sum += (a + (b - a) * sx) * (j ? sy : 1 - sy) * (k ? sz : 1 - sz);
        }
    }

    return sum;
}

/** Stretches a field so its [low, high] quantiles land on 0 and 1, into every `stride`-th byte of `out`. */
function stretch(field, out, offset, stride, low = 0.01, high = 0.99) {
    const bins = new Uint32Array(1024);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < field.length; i++) {
        min = Math.min(min, field[i]);
        max = Math.max(max, field[i]);
    }
    const scale = 1023 / (max - min || 1);
    for (let i = 0; i < field.length; i++) {
        bins[((field[i] - min) * scale) | 0]++;
    }
    const at = (share) => {
        let seen = 0;
        for (let b = 0; b < 1024; b++) {
            seen += bins[b];
            if (seen >= share * field.length) {
                return min + b / scale;
            }
        }

        return max;
    };
    const from = at(low);
    const span = at(high) - from || 1;
    for (let i = 0; i < field.length; i++) {
        out[i * stride + offset] = Math.round(Math.min(1, Math.max(0, (field[i] - from) / span)) * 255);
    }
}

/**
 * @typedef {object} CloudNoise
 * @property {{size: number, data: Uint8Array}} shape
 * @property {{size: number, data: Uint8Array}} detail
 * @property {{size: number, data: Uint8Array}} weather
 */

/**
 * @param {number} [seed]
 * @returns {Generator<string, CloudNoise>} The noise, in steps of a few milliseconds
 */
export function* cloudNoiseTasks(seed = 1) {
    const shape = new Uint8Array(SHAPE ** 3 * 2);
    const billow = new Float32Array(SHAPE ** 3);
    const cells = new Float32Array(SHAPE ** 3);
    const [w4, w8, w16] = [4, 8, 16].map((n) => cellGrid(n, seed + n));
    const [p4, p8, p16] = [4, 8, 16].map((n) => lattice(n, n, n, seed + 30 + n));
    for (let z = 0, i = 0; z < SHAPE; z++) {
        const w = (z + 0.5) / SHAPE;
        for (let y = 0; y < SHAPE; y++) {
            const v = (y + 0.5) / SHAPE;
            for (let x = 0; x < SHAPE; x++, i++) {
                const u = (x + 0.5) / SHAPE;
                const smooth = perlin(p4, u, v, w) + 0.5 * perlin(p8, u, v, w) + 0.25 * perlin(p16, u, v, w);
                const b = worley(w8, u, v, w);
                const c = worley(w16, u, v, w);
                const puffs = 0.625 * worley(w4, u, v, w) + 0.25 * b + 0.125 * c;
                // Perlin-Worley: the Perlin field dilated by the cells (Schneider 2015).
                billow[i] = (smooth * 0.7 + 1.5 - puffs) / (2 - puffs);
                cells[i] = 0.68 * b + 0.32 * c;
            }
        }
        yield 'shape';
    }
    stretch(billow, shape, 0, 2);
    yield 'shape';
    stretch(cells, shape, 1, 2);
    yield 'shape';

    const detail = new Uint8Array(DETAIL ** 3);
    const eaten = new Float32Array(DETAIL ** 3);
    const [d3, d6, d12] = [3, 6, 12].map((n) => cellGrid(n, seed + 50 + n));
    for (let z = 0, i = 0; z < DETAIL; z++) {
        const w = (z + 0.5) / DETAIL;
        for (let y = 0; y < DETAIL; y++) {
            const v = (y + 0.5) / DETAIL;
            for (let x = 0; x < DETAIL; x++, i++) {
                const u = (x + 0.5) / DETAIL;
                eaten[i] = 0.55 * worley(d3, u, v, w) + 0.3 * worley(d6, u, v, w) + 0.15 * worley(d12, u, v, w);
            }
        }
        if (z % 4 === 3) {
            yield 'detail';
        }
    }
    stretch(eaten, detail, 0, 1);

    const weather = new Uint8Array(WEATHER * WEATHER * 4);
    const fields = [0, 1, 2, 3].map(() => new Float32Array(WEATHER * WEATHER));
    const [m9, m21] = [9, 21].map((n) => cellGrid(n, seed + 90 + n));
    // Flat cuts: one layer of gradients along w.
    const flat = (u, v, own) => lattice(u, v, 1, seed + 200 + own);
    const large = [flat(5, 5, 1), flat(11, 11, 2)];
    const tall = [flat(7, 7, 3), flat(19, 19, 4)];
    const bends = [flat(3, 3, 5), flat(9, 9, 6)];
    // Streaks: long along u, bent by a slow field, only in parts of the sky.
    const streaks = [flat(3, 24, 7), flat(8, 64, 8), flat(4, 4, 9)];
    const slow = [flat(3, 3, 10), flat(6, 6, 11)];
    for (let y = 0, i = 0; y < WEATHER; y++) {
        const v = (y + 0.5) / WEATHER;
        for (let x = 0; x < WEATHER; x++, i++) {
            const u = (x + 0.5) / WEATHER;
            // Single clouds stand on the cells; the large field says where there are many and where none.
            fields[0][i] = 0.55 * worley(m9, u, v, 0.055) + 0.25 * worley(m21, u, v, 0.024)
                + 0.45 * (perlin(large[0], u, v, 0.37) + 0.5 * perlin(large[1], u, v, 0.71));
            fields[1][i] = perlin(tall[0], u, v, 0.2) + 0.4 * perlin(tall[1], u, v, 0.6);
            const s = (v + 0.06 * perlin(bends[0], u, v, 0.5) + 0.02 * perlin(bends[1], u, v, 0.5) + 1) % 1;
            fields[2][i] = perlin(streaks[0], u, s, 0.5) + 0.6 * perlin(streaks[1], u, s, 0.5) + 1.1 * perlin(streaks[2], u, v, 0.9);
            fields[3][i] = perlin(slow[0], u, v, 0.5) + 0.5 * perlin(slow[1], u, v, 0.5);
        }
        if (y % 16 === 15) {
            yield 'weather';
        }
    }
    for (let channel = 0; channel < 4; channel++) {
        stretch(fields[channel], weather, channel, 4);
    }

    return {
        shape: { size: SHAPE, data: shape },
        detail: { size: DETAIL, data: detail },
        weather: { size: WEATHER, data: weather },
    };
}
