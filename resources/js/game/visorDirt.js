/**
 * Visor dirt (visor spec F2): one deterministic generator for the grime on
 * the helmet visor, shared by the two ways it is drawn.
 *
 * - visorDirtData(): the RGBA8 tile the desktop grade pass samples (postfx.js
 *   tDirt). R is byte-identical to the R8 texture the grade shipped with
 *   before the living visor (the selftest pins its hash), so the inner-visor
 *   glint looks exactly as it did.
 * - visorDirtSplats(): the same marks as a list, for the lowPower / fallback
 *   overlay (visorOverlay.js), which draws the strongest of them as sprites.
 *
 * | Channel | Content                                                        |
 * |---------|----------------------------------------------------------------|
 * | R       | Density: wiped smears plus dried drops and bug residue         |
 * | G       | Reveal rank Σ(w·rank)/Σw: a mark shows once the film's level   |
 * |         | passes it (255 where no mark reaches: never revealed)          |
 * | B       | Kind Σ(w·kind)/Σw: 0 = dust or smear, 1 = bug or dried drop    |
 * | A       | 80 gravel specks, σ 1.2–2 texels, normalised on their own      |
 *
 * Everything is Gaussian: the visor is ~3 cm from the eye and nothing on it
 * is in focus. The tile wraps (RepeatWrapping). The R stream (xorshift32,
 * seed 0x2f6b9d31) draws exactly the numbers it always drew, in the same
 * order; ranks and specks come from their own streams so they can never
 * shift it.
 *
 * CPU data only, generated once per page on first use and cached at module
 * level: a Uint8Array and plain typed arrays, no GPU handle (plan X30). The
 * grade pass asks for the tile (≈25–40 ms on a desktop, when the composer is
 * built); the overlay only for the splat list, which needs neither field (its
 * normalisations are pinned in VISOR_DIRT_NORMALISATION) and costs well under
 * a millisecond. Every consumer uploads and frees its own texture. Both
 * results are shared: treat them as read-only.
 *
 * Pure: no three.js, no DOM. Loads in Node.
 */

/** Side of the square tile, in texels. */
export const VISOR_DIRT_SIZE = 256;

/** Gravel specks in the A channel. */
export const VISOR_DIRT_SPECKS = 80;

/**
 * Floats per mark in `visorDirtSplats().splats`:
 * x, y (tile units, wrapped into [0, 1)), amplitude (1 = a full R byte before
 * the gamma), sigma (across, tile units), elongation (along/across), angle
 * (rad, the long axis from +x), kind (0 dust/smear, 1 bug/drop), rank (reveal
 * level, 0..1).
 */
export const SPLAT_STRIDE = 8;

/** Floats per speck in `visorDirtSplats().specks`: x, y (tile units), amplitude (1 = 255 in A), sigma (tile units). */
export const SPECK_STRIDE = 4;

/**
 * Reveal ranks span this range. The grade reveals a mark over
 * smoothstep(rank − 0.08, rank + 0.02, level), so RANK_MIN > 0.08 keeps a
 * clean film (level 0) exactly clean, and a level of 1 shows every mark.
 */
const RANK_MIN = 0.1;
const RANK_MAX = 0.94;

/** Normalisation percentile of the R field (the few overlapping marks saturate). */
const R_PERCENTILE = 0.998;

/**
 * The tile's normalisations, pinned so the splat list needs neither
 * Gaussian field (the fields are the ~25–40 ms of the tile): `scale` is the
 * R field's 99.8th percentile (R = 255·min(Σw/scale, 1)^1.2) and
 * `speckPeak` the speck field's maximum (A = 255·Σw/speckPeak). The
 * selftest checks both against measureVisorDirtNormalisation(): any change
 * to the marks or the specks must update them.
 */
export const VISOR_DIRT_NORMALISATION = Object.freeze({ scale: 1.0104295595083386, speckPeak: 0.9801778197288513 });

/** @type {Uint8Array|null} */
let dataCache = null;

/**
 * @typedef {object} VisorDirtSplats
 * @property {number} size          VISOR_DIRT_SIZE
 * @property {Float64Array} splats  count × SPLAT_STRIDE
 * @property {number} count         10 smears, then the cluster members
 * @property {number} smears        How many of the first marks are smears (kind 0)
 * @property {Float64Array} specks  speckCount × SPECK_STRIDE
 * @property {number} speckCount    VISOR_DIRT_SPECKS
 */

/** @type {Readonly<VisorDirtSplats>|null} */
let splatCache = null;

/**
 * A xorshift32 stream.
 *
 * @param {number} seed Non-zero 32-bit seed
 * @returns {() => number} Uniform in [0, 1)
 */
function xorshift32(seed) {
    let state = seed;

    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;

        return (state >>> 0) / 4294967296;
    };
}

/**
 * Draws the marks. The R stream's draws are the legacy generator's, call for
 * call: sigma (2), x, y, amplitude, elongation, then the angle inside the
 * splat, for each smear; cx, cy, spread, count per cluster, then radius,
 * theta, amplitude, sigma, elongation and the angle per member.
 *
 * @returns {{raw: Float64Array, count: number, smears: number}} Unwrapped texel units
 */
function drawMarks() {
    const size = VISOR_DIRT_SIZE;
    const random = xorshift32(0x2f6b9d31);
    // At most 10 smears + 7 clusters × 11 members.
    const raw = new Float64Array((10 + 7 * 11) * SPLAT_STRIDE);
    let count = 0;
    const push = (x, y, amplitude, sigma, elongation, kind) => {
        const o = count * SPLAT_STRIDE;
        raw[o] = x;
        raw[o + 1] = y;
        raw[o + 2] = amplitude;
        raw[o + 3] = sigma;
        raw[o + 4] = elongation;
        // The angle was the splat's first draw; drawing it here keeps the order.
        raw[o + 5] = random() * Math.PI;
        raw[o + 6] = kind;
        count++;
    };

    // Wiped grime: a few long, faint smears.
    for (let i = 0; i < 10; i++) {
        const sigma = 6 + 10 * random() * random();
        const x = random() * size;
        const y = random() * size;
        const amplitude = 0.35 + 0.35 * random();
        const elongation = 1.5 + 1.5 * random();
        push(x, y, amplitude, sigma, elongation, 0);
    }
    const smears = count;
    // Dried droplets and bug residue, bunched where the air flow dropped them:
    // clusters leave clean patches in between, which is what reads as a visor.
    for (let cluster = 0; cluster < 7; cluster++) {
        const cx = random() * size;
        const cy = random() * size;
        const spread = 10 + 22 * random();
        const members = 4 + Math.floor(8 * random());
        for (let i = 0; i < members; i++) {
            // Box–Muller: a Gaussian scatter around the cluster centre.
            const radius = spread * Math.sqrt(-2 * Math.log(1 - random()));
            const theta = 2 * Math.PI * random();
            const x = cx + radius * Math.cos(theta);
            const y = cy + radius * Math.sin(theta);
            const amplitude = 0.4 + 0.5 * random();
            const sigma = 2.2 + 2.8 * random();
            const elongation = 1 + 0.4 * random();
            push(x, y, amplitude, sigma, elongation, 1);
        }
    }

    // Reveal ranks from their own stream: stratified within each kind, in a
    // shuffled order, so the film dirties gradually and evenly.
    const rankRandom = xorshift32(0x6c8e9cf5);
    const assignRanks = (from, to) => {
        const n = to - from;
        const order = new Int32Array(n);
        for (let i = 0; i < n; i++) {
            order[i] = i;
        }
        for (let i = n - 1; i > 0; i--) {
            const j = Math.floor(rankRandom() * (i + 1));
            const swap = order[i];
            order[i] = order[j];
            order[j] = swap;
        }
        for (let i = 0; i < n; i++) {
            const stratum = (order[i] + rankRandom()) / n;
            raw[(from + i) * SPLAT_STRIDE + 7] = RANK_MIN + (RANK_MAX - RANK_MIN) * stratum;
        }
    };
    assignRanks(0, smears);
    assignRanks(smears, count);

    return { raw, count, smears };
}

/**
 * The marks as a list, for sprite renderers (the lowPower overlay picks the
 * strongest that fall inside its view of the tile). Same random sequence as
 * visorDirtData, so the sprites land on the marks the grade pass draws.
 * Positions are wrapped into the tile; `amplitude` is relative to the R
 * normalisation (1 = a byte of 255 before the 1.2 gamma). It never builds
 * the tile (see VISOR_DIRT_NORMALISATION). Shared and cached for the page:
 * the wrapper is frozen, and the typed arrays in it must be treated as
 * read-only too.
 *
 * @returns {Readonly<VisorDirtSplats>}
 */
export function visorDirtSplats() {
    if (splatCache === null) {
        splatCache = splatList(drawMarks(), drawSpecks());
    }

    return splatCache;
}

/**
 * The tile's normalisations as the fields give them, for the selftest that
 * keeps VISOR_DIRT_NORMALISATION honest. Builds both fields (tens of ms).
 *
 * @returns {{scale: number, speckPeak: number}}
 */
export function measureVisorDirtNormalisation() {
    return { scale: markField(false).scale, speckPeak: speckRaster().speckPeak };
}

/**
 * The RGBA8 tile, VISOR_DIRT_SIZE² texels, row-major, 4 bytes each (see the
 * header for the channels). Cached for the page and shared (three uploads it
 * as is): read-only.
 *
 * @returns {Uint8Array}
 */
export function visorDirtData() {
    if (dataCache === null) {
        buildData();
    }

    return dataCache;
}

/**
 * The marks and their Gaussian fields: Σw (the legacy R field) and, for the
 * tile, Σw·rank and Σw·kind; plus the R normalisation.
 *
 * @param {boolean} withRankKind Also accumulate the rank and kind sums
 * @returns {{raw: Float64Array, count: number, smears: number, field: Float32Array,
 *            rankSum: Float32Array|null, kindSum: Float32Array|null, scale: number}}
 */
function markField(withRankKind) {
    const size = VISOR_DIRT_SIZE;
    const mask = size - 1;
    const texels = size * size;
    const { raw, count, smears } = drawMarks();

    // Σw (the legacy field), Σw·rank and Σw·kind. The field keeps the legacy
    // float32 accumulation order, which is what makes R byte-identical.
    const field = new Float32Array(texels);
    const rankSum = withRankKind ? new Float32Array(texels) : null;
    const kindSum = withRankKind ? new Float32Array(texels) : null;
    for (let s = 0; s < count; s++) {
        const o = s * SPLAT_STRIDE;
        const cx = raw[o];
        const cy = raw[o + 1];
        const amplitude = raw[o + 2];
        const sigma = raw[o + 3];
        const elongation = raw[o + 4];
        const angle = raw[o + 5];
        const kind = raw[o + 6];
        const rank = raw[o + 7];
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const along = 2 * (sigma * elongation) ** 2;
        const across = 2 * sigma ** 2;
        const extent = Math.ceil(3 * sigma * elongation);
        const x0 = Math.floor(cx);
        const y0 = Math.floor(cy);
        for (let dy = -extent; dy <= extent; dy++) {
            // size is a power of two: & wraps negatives too.
            const row = ((y0 + dy) & mask) * size;
            const oy = y0 + dy + 0.5 - cy;
            for (let dx = -extent; dx <= extent; dx++) {
                const ox = x0 + dx + 0.5 - cx;
                const u = ox * cos + oy * sin;
                const v = -ox * sin + oy * cos;
                const exponent = (u * u) / along + (v * v) / across;
                // Beyond 3σ the Gaussian is below 1/255 of its amplitude.
                if (exponent < 4.5) {
                    const index = row + ((x0 + dx) & mask);
                    const w = amplitude * Math.exp(-exponent);
                    field[index] += w;
                    if (rankSum !== null) {
                        rankSum[index] += w * rank;
                        kindSum[index] += w * kind;
                    }
                }
            }
        }
    }

    // Normalised at the 99.8th percentile so the few overlapping marks
    // saturate instead of dimming everything else. A histogram finds it in
    // two linear passes, without sorting a copy of the field.
    let peak = 0;
    for (let i = 0; i < texels; i++) {
        peak = Math.max(peak, field[i]);
    }
    const bins = 4096;
    const histogram = new Uint32Array(bins);
    for (let i = 0; i < texels; i++) {
        histogram[Math.min(bins - 1, Math.floor((field[i] / peak) * bins))]++;
    }
    const rankIndex = Math.floor(texels * R_PERCENTILE);
    let bin = 0;
    let seen = histogram[0];
    while (seen <= rankIndex) {
        bin++;
        seen += histogram[bin];
    }
    // The bin's upper edge: at most 1/4096 of the peak above the exact value.
    const scale = ((bin + 1) / bins) * peak;

    return { raw, count, smears, field, rankSum, kindSum, scale };
}

/**
 * The gravel specks and the peak of their rasterised field (the A
 * normalisation).
 *
 * @returns {{specks: Float64Array, speckField: Float32Array, speckPeak: number}}
 */
function speckRaster() {
    const specks = drawSpecks();
    const speckField = rasterizeSpecks(specks);
    let speckPeak = 0;
    for (let i = 0; i < speckField.length; i++) {
        speckPeak = Math.max(speckPeak, speckField[i]);
    }

    return { specks, speckField, speckPeak };
}

/** Builds the tile. */
function buildData() {
    const texels = VISOR_DIRT_SIZE * VISOR_DIRT_SIZE;
    const { field, rankSum, kindSum, scale } = markField(true);
    const { speckField, speckPeak } = speckRaster();

    const data = new Uint8Array(texels * 4);
    for (let i = 0; i < texels; i++) {
        const w = field[i];
        const o = i * 4;
        // Gamma > 1 keeps the Gaussian tails from fogging the clean glass.
        data[o] = Math.round(255 * Math.pow(Math.min(w / scale, 1), 1.2));
        data[o + 1] = w > 0 ? Math.round(255 * Math.min(Math.max(rankSum[i] / w, 0), 1)) : 255;
        data[o + 2] = w > 0 ? Math.round(255 * Math.min(Math.max(kindSum[i] / w, 0), 1)) : 0;
        data[o + 3] = speckPeak > 0 ? Math.round(255 * Math.min(speckField[i] / speckPeak, 1)) : 0;
    }

    dataCache = data;
}

/**
 * The exported list: wrapped into the tile, in tile units, normalised by
 * VISOR_DIRT_NORMALISATION.
 *
 * @param {{raw: Float64Array, count: number, smears: number}} marks drawMarks()
 * @param {Float64Array} specks drawSpecks()
 * @returns {Readonly<VisorDirtSplats>}
 */
function splatList({ raw, count, smears }, specks) {
    const size = VISOR_DIRT_SIZE;
    const { scale, speckPeak } = VISOR_DIRT_NORMALISATION;
    const splats = new Float64Array(count * SPLAT_STRIDE);
    for (let s = 0; s < count; s++) {
        const o = s * SPLAT_STRIDE;
        splats[o] = wrapUnit(raw[o] / size);
        splats[o + 1] = wrapUnit(raw[o + 1] / size);
        splats[o + 2] = raw[o + 2] / scale;
        splats[o + 3] = raw[o + 3] / size;
        splats[o + 4] = raw[o + 4];
        splats[o + 5] = raw[o + 5];
        splats[o + 6] = raw[o + 6];
        splats[o + 7] = raw[o + 7];
    }
    const speckList = new Float64Array(VISOR_DIRT_SPECKS * SPECK_STRIDE);
    for (let s = 0; s < VISOR_DIRT_SPECKS; s++) {
        const o = s * SPECK_STRIDE;
        speckList[o] = specks[o] / size;
        speckList[o + 1] = specks[o + 1] / size;
        speckList[o + 2] = speckPeak > 0 ? specks[o + 2] / speckPeak : 0;
        speckList[o + 3] = specks[o + 3] / size;
    }

    return Object.freeze({ size, splats, count, smears, specks: speckList, speckCount: VISOR_DIRT_SPECKS });
}

/**
 * Gravel specks: small round chips from the road, from their own stream.
 *
 * @returns {Float64Array} VISOR_DIRT_SPECKS × SPECK_STRIDE, texel units
 */
function drawSpecks() {
    const size = VISOR_DIRT_SIZE;
    const random = xorshift32(0x1b873593);
    const specks = new Float64Array(VISOR_DIRT_SPECKS * SPECK_STRIDE);
    for (let s = 0; s < VISOR_DIRT_SPECKS; s++) {
        const o = s * SPECK_STRIDE;
        specks[o] = random() * size;
        specks[o + 1] = random() * size;
        specks[o + 2] = 0.55 + 0.45 * random();
        specks[o + 3] = 1.2 + 0.8 * random();
    }

    return specks;
}

/**
 * @param {Float64Array} specks
 * @returns {Float32Array} The speck field, wrapped on the torus
 */
function rasterizeSpecks(specks) {
    const size = VISOR_DIRT_SIZE;
    const mask = size - 1;
    const field = new Float32Array(size * size);
    for (let s = 0; s < VISOR_DIRT_SPECKS; s++) {
        const o = s * SPECK_STRIDE;
        const cx = specks[o];
        const cy = specks[o + 1];
        const amplitude = specks[o + 2];
        const sigma = specks[o + 3];
        const spread = 2 * sigma * sigma;
        const extent = Math.ceil(3 * sigma);
        const x0 = Math.floor(cx);
        const y0 = Math.floor(cy);
        for (let dy = -extent; dy <= extent; dy++) {
            const row = ((y0 + dy) & mask) * size;
            const oy = y0 + dy + 0.5 - cy;
            for (let dx = -extent; dx <= extent; dx++) {
                const ox = x0 + dx + 0.5 - cx;
                const exponent = (ox * ox + oy * oy) / spread;
                if (exponent < 4.5) {
                    field[row + ((x0 + dx) & mask)] += amplitude * Math.exp(-exponent);
                }
            }
        }
    }

    return field;
}

/**
 * @param {number} value
 * @returns {number} value wrapped into [0, 1)
 */
function wrapUnit(value) {
    const wrapped = value - Math.floor(value);

    return wrapped >= 1 ? 0 : wrapped;
}
