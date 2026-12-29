/**
 * The volume clouds as numbers: the moods (one record per kind of day) and
 * the density of the air at a point, on the CPU. The shader in skyClouds.js
 * draws the same field; this copy answers what the game asks without reading
 * the GPU back: how much of the sun's disc the clouds let through (the lens),
 * and the soft shade on the land.
 */

/**
 * @typedef {object} CloudMood
 * @property {number} base         Height of the flat undersides over the land, m
 * @property {number} thick        The layer's thickness, m
 * @property {number} cover        Share of the sky with clouds in it, 0..1
 * @property {number} soft         How gently a cloud thins out towards its rim (weather map units)
 * @property {number[]} tall       Height of the lowest and the tallest cloud, share of `thick`
 * @property {number} rim          Height of a cloud at its rim, share of its height in the middle
 * @property {number} foot         Share of `thick` over which the underside closes
 * @property {number[]} tile       Metres of one repeat: shape, detail, fine detail, weather map
 * @property {number} mid          Share of the middle-sized billows in the shape, 0..1
 * @property {number[]} erode      How much the two details eat, 0..1
 * @property {number} density      Extinction, 1/m
 * @property {number} fill         Shift of the shape towards a closed layer, 0..1
 * @property {number} seedShift    Moves the circuit to its own piece of sky, 0..1
 */

/** Keep in step with cloudDensity() in skyClouds.js. */
export function createCloudField(noise, mood) {
    const { shape, detail, weather } = noise;
    const top = mood.base + mood.thick;
    const w = [0, 0];

    const wrap = (v, n) => ((v % n) + n) % n;

    function sampleWeather(u, v) {
        const n = weather.size;
        const x = u * n - 0.5;
        const y = v * n - 0.5;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const fx = x - x0;
        const fy = y - y0;
        const xa = wrap(x0, n);
        const xb = (xa + 1) % n;
        const ya = wrap(y0, n) * n;
        const yb = wrap(y0 + 1, n) * n;
        const d = weather.data;
        for (let c = 0; c < 2; c++) {
            const p = d[(ya + xa) * 4 + c] * (1 - fx) + d[(ya + xb) * 4 + c] * fx;
            const q = d[(yb + xa) * 4 + c] * (1 - fx) + d[(yb + xb) * 4 + c] * fx;
            w[c] = (p * (1 - fy) + q * fy) / 255;
        }
    }

    function sample3(tex, stride, channel, u, v, t) {
        const n = tex.size;
        const x = u * n - 0.5;
        const y = v * n - 0.5;
        const z = t * n - 0.5;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const z0 = Math.floor(z);
        const fx = x - x0;
        const fy = y - y0;
        const fz = z - z0;
        const xa = wrap(x0, n);
        const xb = (xa + 1) % n;
        const ya = wrap(y0, n) * n;
        const yb = wrap(y0 + 1, n) * n;
        const za = wrap(z0, n) * n * n;
        const zb = wrap(z0 + 1, n) * n * n;
        const d = tex.data;
        const at = (i) => d[i * stride + channel];
        const p = (at(za + ya + xa) * (1 - fx) + at(za + ya + xb) * fx) * (1 - fy) + (at(za + yb + xa) * (1 - fx) + at(za + yb + xb) * fx) * fy;
        const q = (at(zb + ya + xa) * (1 - fx) + at(zb + ya + xb) * fx) * (1 - fy) + (at(zb + yb + xa) * (1 - fx) + at(zb + yb + xb) * fx) * fy;

        return (p * (1 - fz) + q * fz) / 255;
    }

    /**
     * @param {number} x      Cloud space, m (world plus drift)
     * @param {number} y      Height over the land, m
     * @param {number} z
     * @param {boolean} fine  With the eaten edges
     * @returns {number} Extinction, 1/m
     */
    function densityAt(x, y, z, fine) {
        const h = (y - mood.base) / mood.thick;
        if (h <= 0 || h >= 1) {
            return 0;
        }
        sampleWeather(x / mood.tile[3] + mood.seedShift, z / mood.tile[3]);
        const c = clamp01((w[0] - (1 - mood.cover)) / mood.soft);
        if (c <= 0) {
            return 0;
        }
        // Low at its rim, high over its middle: a dome, not a wall.
        const tall = mix(mood.tall[0], mood.tall[1], w[1]) * (mood.rim + (1 - mood.rim) * c * (2 - c));
        const profile = smoothstep(0, mood.foot, h) * (1 - smoothstep(tall * 0.3, tall, h));
        const cp = c * profile;
        if (cp <= 0) {
            return 0;
        }
        const u = x / mood.tile[0];
        const v = y / mood.tile[0];
        const t = z / mood.tile[0];
        const n = mix(sample3(shape, 2, 0, u, v, t), sample3(shape, 2, 1, u, v, t), mood.mid) + mood.fill * cp;
        let d = (n - (1 - cp)) / Math.max(cp, 1e-3);
        if (d <= 0) {
            return 0;
        }
        d = Math.min(d, 1) * cp;
        if (fine) {
            const up = clamp01(h * 5);
            const e1 = sample3(detail, 1, 0, x / mood.tile[1], y / mood.tile[1], z / mood.tile[1]);
            const e2 = sample3(detail, 1, 0, x / mood.tile[2], y / mood.tile[2], z / mood.tile[2]);
            // Small and thin ones are torn the most.
            const eat = (mood.erode[0] * mix(e1, 1 - e1, up) + mood.erode[1] * mix(e2, 1 - e2, up)) * (1.5 - 0.6 * c);
            d = clamp01((d - eat) / (1 - eat));
        }

        return d * mood.density;
    }

    /**
     * Optical depth from a point towards the sun.
     *
     * @param {number} steps
     */
    function sunDepth(x, y, z, sun, steps, first = 45, fine = false) {
        let depth = 0;
        let walked = 0;
        let step = first;
        for (let i = 0; i < steps; i++) {
            const s = walked + step * 0.5;
            depth += densityAt(x + sun.x * s, y + sun.y * s, z + sun.z * s, fine) * step;
            walked += step;
            step *= 1.9;
        }

        return depth;
    }

    /** Transmittance of the whole layer on the straight way from the land to the sun. */
    function throughLayer(x, z, sun, steps = 12) {
        const from = mood.base / sun.y;
        const step = mood.thick / sun.y / steps;
        let depth = 0;
        for (let i = 0; i < steps; i++) {
            const s = from + (i + 0.5) * step;
            depth += densityAt(x + sun.x * s, sun.y * s, z + sun.z * s, false) * step;
        }

        return Math.exp(-depth);
    }

    return { top, densityAt, sunDepth, throughLayer, sampleWeather: (u, v) => (sampleWeather(u, v), w) };
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));

    return t * t * (3 - 2 * t);
};
