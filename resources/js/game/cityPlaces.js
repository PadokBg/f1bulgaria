/**
 * Where a street circuit's temporary grandstands stand (realStands.js builds
 * them, cityYard.js keeps their ground free): the map names none in these
 * cities, so they are placed by hand, as near to the real ones as the drawn
 * land allows and never nearer to the road than mesh.js's own corner stands.
 *
 * A line: metre of the lap, side (-1 left, 1 right), sections of 24 m, rows,
 * metres from the edge of the asphalt to the first row.
 */

/** Metres: a section along the lap, a row's depth, the first row's height over the road, the climb from row to row. */
export const SECTION = Object.freeze({ long: 24, deep: 0.8, low: 1.9, climb: 0.42 });

export const STANDS = Object.freeze({
    monaco: [
        // Tabac to the pool, both sides of the pool, the way to the Rascasse.
        [2064, 1, 4, 12, 9.5],
        [2244, 1, 3, 13, 9.5],
        [2288, -1, 2, 9, 10],
        [2416, 1, 4, 12, 9.5],
    ],
    baku: [
        // Before the start, opposite the pits' end and round the first corner.
        [5664, -1, 3, 12, 9.5],
        [64, 1, 3, 12, 9.5],
        [150, 1, 4, 14, 10],
        [276, -1, 3, 10, 10],
    ],
    marina_bay: [
        // Opposite the pits; along the bay.
        [28, -1, 6, 13, 9.5],
        [3856, -1, 6, 14, 9.5],
        [300, 1, 2, 10, 10],
    ],
    // Opposite the pits, before the Sphere, along the Strip.
    vegas: [
        [24, 1, 6, 14, 10],
        [1056, -1, 5, 12, 10],
        [2280, -1, 4, 12, 10],
        [4056, 1, 4, 12, 10],
        [4680, -1, 4, 12, 10],
    ],
    // Over the banked corner and before the last one: the map has the four beside the start.
    jeddah: [
        [1736, -1, 4, 12, 10],
        [4600, -1, 4, 12, 10],
        [5620, 1, 5, 12, 10],
    ],
    // Opposite the pits, the marina's corner, the long straight's end.
    miami: [
        [30, -1, 5, 14, 11],
        [2540, 1, 5, 12, 12],
        [4600, 1, 5, 12, 12],
    ],
});

/** Monaco's quays: from metre to metre of the lap, side. Between them the boats of the track file lie. */
export const QUAYS = Object.freeze({ monaco: [[1512, 1722, -1], [1984, 2060, -1], [2066, 2196, -1], [2396, 2474, -1]] });

/**
 * Baku's three towers on the hill above the old city: middle (world metres),
 * height, width, how they stand and lean. Nearer than the real ones, or
 * the air would hide them.
 */
export const FLAMES = Object.freeze({
    baku: [
        { at: [-1420, 700], high: 200, wide: 82, turn: 0.4, lean: 0.34 },
        { at: [-1500, 800], high: 178, wide: 76, turn: 2.5, lean: 0.34 },
        { at: [-1370, 830], high: 172, wide: 76, turn: 4.4, lean: 0.34 },
    ],
});

/**
 * @param {import('./track.js').Track} track
 * @returns {Array<{a: number[], b: number[], n: number[], row: number, rows: number, deep: number, inner: [boolean, boolean], seed: number, ring: Array<[number, number]>, road: number, back: boolean}>}
 *          back: whether another part of the lap runs behind it
 *          a, b: the ends of the first row; n: towards the road; ring: the ground it takes; road: the asphalt's height there
 */
export function standSections(track) {
    const { xs, ys, zs, nx, nz, count, spacing, halfWidths } = track;
    const step = Math.round(SECTION.long / spacing);
    const out = [];
    (STANDS[track.slug] ?? []).forEach(([along, side, sections, rows, gap], g) => {
        const from = Math.round(along / spacing);
        for (let s = 0; s < sections; s++) {
            const i = (from + s * step + (step >> 1)) % count;
            const off = side * (halfWidths[i] + gap);
            const mid = [xs[i] + nx[i] * off, zs[i] + nz[i] * off];
            const n = [-side * nx[i], -side * nz[i]];
            const t = [n[1], -n[0]];
            const half = (step * spacing) / 2;
            const deep = rows * SECTION.deep;
            const at = (u, back) => [mid[0] + t[0] * u - n[0] * back, mid[1] + t[1] * u - n[1] * back];
            // `inner` counts from the left of someone who looks at the stand: there the lap runs away on one side, back on the other.
            const first = s > 0;
            const last = s < sections - 1;
            const forward = t[0] * track.tx[i] + t[1] * track.tz[i] > 0;
            const [bx, bz] = at(0, deep);
            let back = false;
            for (let k = 0; k < count && !back; k += 3) {
                const away = Math.min(Math.abs(k - i), count - Math.abs(k - i)) * spacing;
                back = away > 120 && Math.hypot(xs[k] - bx, zs[k] - bz) < 60;
            }
            out.push({
                a: at(-half, 0), b: at(half, 0), n, row: i, rows, deep, inner: forward ? [first, last] : [last, first], seed: 900 + g * 40 + s,
                ring: [at(-half, -1), at(half, -1), at(half, deep + 1.4), at(-half, deep + 1.4)], road: ys[i], back,
            });
        }
    });

    return out;
}
