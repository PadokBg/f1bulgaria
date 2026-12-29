/**
 * The near-track phase-3 bakes as pure typed-array code (ultra plan v2
 * U-ROAD): the S1 wear atlas, the W3 horizon row and the A2 micro tile.
 *
 * No imports at all, on purpose: trackWearWorker.js bundles this module on
 * its own, so the worker never pulls in three.js, sim.js or the surface
 * shader. Everything track- or circuit-specific that needs those modules
 * (curvature ranges, the street-wall offset, the lateral margin) arrives as
 * plain data from trackWear.js, which owns the public API and the GPU
 * textures. Deterministic (hashes and a fixed xorshift seed, no
 * Math.random) and Node-safe.
 *
 * Track wear atlas (near-track spec v2, S1): what a weekend of racing leaves
 * on the surface, one RGBA8 texture the road, kerb, verge and run-off
 * programs read with a single trilinear fetch.
 *
 *   R  rubber: 48 synthetic cars around the racing line, two tyre lanes each
 *   G  marbles: off the line on the outside, from the apex to the exit
 *   B  old lock-up streaks in the braking zones
 *   A  water potential: flat, low edges and dips, less on the rubbered line
 *
 * Layout: u runs along the lap (W texels over exactly the lap length, so a
 * RepeatWrapping sampler closes the loop without a seam); v across the track
 * normalised by the local width, t = 0.5 + x / (2·(half + margin)), so kerbs
 * and the first metres of verge sit inside the span on every width. The two
 * outer rows are neutral (all zero), so a clamped sampler read beyond the span
 * never smears edge content.
 */

/** Bake constants; [E] = estimate, tuned against onboard stills. */
export const WEAR_BAKE = Object.freeze({
    rows: 128,
    cars: 48,
    /** Tyre lanes each side of a car's line, metres; lane FWHM 0.4 m. */
    lane: 0.8,
    laneSigma: 0.17,
    /** Ensemble spread: 0.25 m at the apex (|raceCurv| ≥ 0.02), 1.4 m on straights. */
    sigmaApex: 0.25,
    sigmaStraight: 1.4,
    /** Correlation length of each car's wander, metres. */
    wanderM: 60,
    /** Marble decay past the apex, metres [E]. */
    exitM: 60,
    maxWidth: 8192,
});

/**
 * A2 micro tile: 0.25 m of stone mastic asphalt in 256² texels (≈ 1 mm).
 * Stones (radius 2.5–5.5 texels) are dart-thrown: uniform random centres,
 * kept when they overlap no earlier stone by more than (1 − pack) of their
 * radii, up to `stones` of them or `attempts` × that many tries. A packing
 * like that is stationary, so its spectrum has no peak at any grid
 * frequency (the old one-stone-per-8-texel-cell grid had a Bragg peak ≈ 270×
 * its surroundings: the cross-hatch down the road). The 8-texel cells only
 * index the stones for lookups. The albedo is then divided by its own local
 * mean (≈ 8-texel Gaussian), so the tile carries stone-scale speckle only:
 * at footprints past ≈ 1.5 cm it averages to 1 and the 0.25 m repeat cannot
 * draw a lattice on the road.
 */
export const MICRO_TILE = Object.freeze({ size: 256, cell: 8, cellCap: 10, stones: 1300, attempts: 6, pack: 0.75, radiusMin: 2.5, radiusMax: 5.5, localMeanRadius: 8, localMeanPasses: 3 });

/**
 * @typedef {object} WearTrack  The track fields the bakes read (a plain copy is enough)
 * @property {number} count
 * @property {number} spacing
 * @property {Float32Array|Float64Array|number[]} xs
 * @property {Float32Array|Float64Array|number[]} ys
 * @property {Float32Array|Float64Array|number[]} zs
 * @property {Float32Array|Float64Array|number[]} nx
 * @property {Float32Array|Float64Array|number[]} nz
 * @property {Float32Array|Float64Array|number[]} tx
 * @property {Float32Array|Float64Array|number[]} tz
 * @property {Float32Array|Float64Array|number[]} halfWidths
 * @property {Float32Array|Float64Array|number[]} [raceOffset]
 * @property {Float32Array|Float64Array|number[]} [raceCurv]
 * @property {Float32Array|Float64Array|number[]} [bankSlope]
 * @property {Float32Array|Float64Array|number[]} [gradient]
 */

/**
 * @typedef {object} WearBake
 * @property {Uint8Array} data  RGBA8, row-major (v rows of W texels)
 * @property {number} width     W, texels along the lap
 * @property {number} height    WEAR_BAKE.rows
 * @property {number} lap       Lap metres (u = s / lap)
 * @property {number} metresPerTexel
 */

/**
 * Curvature ranges merged into braking events: corners closer than 12 rows
 * are one event (the profile recipe).
 *
 * @param {Array<{from: number, to: number}>} ranges sim.js curvatureRanges(track, 0.02, 3)
 * @returns {Array<{from: number, to: number}>}
 */
export function mergeBrakeEvents(ranges) {
    const events = [];
    for (const range of ranges) {
        const last = events[events.length - 1];
        if (last && range.from - last.to < 12) {
            last.to = range.to;
        } else {
            events.push({ from: range.from, to: range.to });
        }
    }

    return events;
}

/**
 * Braking weight per track row (0..1): 110 m lead, 12 m tail per event.
 *
 * @param {number} count
 * @param {number} spacing
 * @param {Array<{from: number, to: number}>} events
 * @returns {Float32Array}
 */
export function brakeWeightsFromEvents(count, spacing, events) {
    const brake = new Float32Array(count);
    const lead = Math.round(110 / spacing);
    const tail = Math.round(12 / spacing);
    for (const event of events) {
        const rows = lead + tail + 1;
        for (let r = 0; r < rows; r++) {
            const i = (((event.from - lead + r) % count) + count) % count;
            brake[i] = Math.max(brake[i], smooth(0.15, 0.95, r / rows));
        }
    }

    return brake;
}

/**
 * Bakes the wear atlas.
 *
 * @param {WearTrack} track
 * @param {{maxWidth?: number, margin: number, events: Array<{from: number, to: number}>}} options
 *        maxWidth: the GPU's MAX_TEXTURE_SIZE; margin: metres of verge beyond the half width
 *        inside the span; events: mergeBrakeEvents(curvatureRanges(track, 0.02, 3))
 * @returns {WearBake}
 */
export function bakeWearAtlas(track, options) {
    const { count, spacing, ys } = track;
    const margin = options.margin;
    const lap = count * spacing;
    const H = WEAR_BAKE.rows;
    const W = Math.max(8, Math.min(Math.min(options.maxWidth || WEAR_BAKE.maxWidth, WEAR_BAKE.maxWidth) - 2, Math.round(lap)));
    const mpt = lap / W;
    const eventList = options.events;
    const brakeRows = brakeWeightsFromEvents(count, spacing, eventList);

    // Row quantities per atlas column, interpolated once.
    const off = new Float32Array(W);
    const curv = new Float32Array(W);
    const half = new Float32Array(W);
    const brake = new Float32Array(W);
    const bank = new Float32Array(W);
    const grade = new Float32Array(W);
    const dip = new Float32Array(W);
    // Local dips: metres under the ±50 m mean of the profile height.
    const dipRows = new Float32Array(count);
    const span = Math.max(1, Math.round(50 / spacing));
    let sum = 0;
    for (let r = -span; r <= span; r++) {
        sum += ys[((r % count) + count) % count];
    }
    for (let i = 0; i < count; i++) {
        dipRows[i] = smooth(0.05, 0.45, sum / (2 * span + 1) - ys[i]);
        sum += ys[(i + span + 1) % count] - ys[(((i - span) % count) + count) % count];
    }
    for (let i = 0; i < W; i++) {
        const rowF = ((i + 0.5) * mpt) / spacing;
        const r0 = Math.floor(rowF);
        const t = rowF - r0;
        const a = r0 % count;
        const b = (a + 1) % count;
        off[i] = lerpRow(track.raceOffset, a, b, t);
        curv[i] = lerpRow(track.raceCurv, a, b, t);
        half[i] = lerpRow(track.halfWidths, a, b, t);
        brake[i] = lerpRow(brakeRows, a, b, t);
        bank[i] = lerpRow(track.bankSlope, a, b, t);
        grade[i] = lerpRow(track.gradient, a, b, t);
        dip[i] = lerpRow(dipRows, a, b, t);
    }

    // Marble exit filter: carries the apex density (and its side) downstream.
    const apex = new Float32Array(W);
    const apexSide = new Float32Array(W);
    const decay = Math.exp(-mpt / WEAR_BAKE.exitM);
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < W; i++) {
            const m = Math.min(1, Math.abs(curv[i]) * 60);
            const prev = pass === 0 && i === 0 ? 0 : apex[(i + W - 1) % W] * decay;
            apexSide[i] = m >= prev ? (curv[i] >= 0 ? 1 : -1) : apexSide[(i + W - 1) % W];
            apex[i] = m >= prev ? m : prev;
        }
    }

    // Per-car wander knots (periodic over the lap).
    const knots = Math.max(4, Math.round(lap / WEAR_BAKE.wanderM));
    const wander = new Float32Array(WEAR_BAKE.cars * knots);
    for (let k = 0; k < wander.length; k++) {
        wander[k] = (hash(k * 7919 + 17) * 2 - 1) * 1.7;
    }

    // Column-major float planes, i·H + j, while baking: R first (its 95th
    // percentile normalises it), the sparse lock-ups (B), then G and A are
    // computed while packing. The passes are separate small functions: V8
    // optimises (and inlines into) a short hot loop far better than one
    // long function body, and each pass streams through one plane.
    const columns = { off, curv, half, brake, bank, grade, dip, apex, apexSide };
    const rubber = new Float32Array(W * H);
    const rubberMax = depositRubber(rubber, W, H, columns, wander, knots, mpt, lap, margin);
    const lockups = new Float32Array(W * H);
    depositLockups(lockups, W, H, columns, eventList, spacing, mpt, lap, margin);

    // Normalise the rubber to its 95th percentile on the asphalt (histogram).
    const bins = new Uint32Array(1024);
    const scale = 1024 / Math.max(rubberMax, 1e-9);
    let total = 0;
    for (let i = 0; i < W; i += 3) {
        const reachRows = (half[i] * H) / (2 * (half[i] + margin));
        for (let j = Math.max(1, Math.ceil(H / 2 - 0.5 - reachRows)); j <= Math.min(H - 2, Math.floor(H / 2 - 0.5 + reachRows)); j++) {
            bins[Math.min(1023, Math.floor(rubber[i * H + j] * scale))]++;
            total++;
        }
    }
    let seen = 0;
    let p95 = rubberMax;
    for (let b = 0; b < 1024; b++) {
        seen += bins[b];
        if (seen >= total * 0.95) {
            p95 = (b + 1) / scale;
            break;
        }
    }
    const invP95 = 1 / Math.max(p95, 1e-9);

    return { data: packAtlas(rubber, lockups, W, H, columns, invP95, margin), width: W, height: H, lap, metresPerTexel: mpt };
}

/**
 * One row quantity interpolated between track rows a and b (0 without data).
 *
 * @param {ArrayLike<number>|undefined} array
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
function lerpRow(array, a, b, t) {
    return array ? array[a] + (array[b] - array[a]) * t : 0;
}

/**
 * @typedef {object} WearColumns  Row quantities per atlas column
 * @property {Float32Array} off       Racing line offset (m)
 * @property {Float32Array} curv      Racing line curvature
 * @property {Float32Array} half      Half width (m)
 * @property {Float32Array} brake     Braking weight 0..1
 * @property {Float32Array} bank      Bank slope
 * @property {Float32Array} grade     Gradient
 * @property {Float32Array} dip       Local dip 0..1
 * @property {Float32Array} apex      Marble density carried from the apex
 * @property {Float32Array} apexSide  Side of that apex (±1)
 */

/**
 * R: per column, the ensemble's tyre lanes deposited into a lateral
 * histogram and convolved once with the lane profile (the sum of one splat
 * per lane, at a tenth of the cost). Only the occupied span of the
 * histogram is scattered.
 *
 * @param {Float32Array} rubber  The R plane, i·H + j
 * @param {number} W
 * @param {number} H
 * @param {WearColumns} columns
 * @param {Float32Array} wander  Per-car wander knots
 * @param {number} knots
 * @param {number} mpt  Metres per texel
 * @param {number} lap  Lap metres
 * @param {number} margin
 * @returns {number} The largest deposit
 */
function depositRubber(rubber, W, H, columns, wander, knots, mpt, lap, margin) {
    const { off, curv, half, brake } = columns;
    const hist = new Float32Array(H);
    const taps = new Float32Array(7);
    let rubberMax = 0;
    for (let i = 0; i < W; i++) {
        const toRow = H / (2 * (half[i] + margin));
        const rowM = 1 / toRow;
        const base = i * H;
        const curvK = Math.abs(curv[i]);
        const sigma = WEAR_BAKE.sigmaStraight + (WEAR_BAKE.sigmaApex - WEAR_BAKE.sigmaStraight) * smooth(0.002, 0.02, curvK);
        const weight = 1 + 3 * brake[i] + 2 * Math.min(1, curvK * 60);
        const kf = (((i + 0.5) * mpt) / lap) * knots;
        const k0 = Math.floor(kf) % knots;
        const k1 = (k0 + 1) % knots;
        const kt = kf - Math.floor(kf);
        const kw = kt * kt * (3 - 2 * kt);
        const limit = Math.max(0, half[i] - 0.9);
        let lo = H;
        let hi = -1;
        for (let car = 0; car < WEAR_BAKE.cars; car++) {
            const a = wander[car * knots + k0];
            const line = clampAbs(off[i] + sigma * (a + (wander[car * knots + k1] - a) * kw), limit);
            for (let lane = -1; lane <= 1; lane += 2) {
                const pos = (line + lane * WEAR_BAKE.lane) * toRow + H / 2 - 0.5;
                const j0 = Math.floor(pos);
                if (j0 >= 1 && j0 < H - 2) {
                    const f = pos - j0;
                    hist[j0] += weight * (1 - f);
                    hist[j0 + 1] += weight * f;
                    lo = j0 < lo ? j0 : lo;
                    hi = j0 + 1 > hi ? j0 + 1 : hi;
                }
            }
        }
        for (let k = 0; k < 7; k++) {
            const u = ((k - 3) * rowM) / WEAR_BAKE.laneSigma;
            taps[k] = Math.exp(-0.5 * u * u);
        }
        // Scatter the occupied histogram rows through the lane profile.
        for (let jj = lo; jj <= hi; jj++) {
            const w = hist[jj];
            if (w !== 0) {
                for (let k = -3; k <= 3; k++) {
                    const j = jj + k;
                    if (j >= 1 && j < H - 1) {
                        rubber[base + j] += w * taps[k + 3];
                    }
                }
                hist[jj] = 0;
            }
        }
        for (let j = Math.max(1, lo - 3); j <= Math.min(H - 2, hi + 3); j++) {
            const v = rubber[base + j];
            if (v > rubberMax) {
                rubberMax = v;
            }
        }
    }

    return rubberMax;
}

/**
 * B: sparse lock-up streaks before each braking event (tapered ends, so
 * they are band-limited along the track without a blur pass).
 *
 * @param {Float32Array} lockups  The B plane, i·H + j
 * @param {number} W
 * @param {number} H
 * @param {WearColumns} columns
 * @param {Array<{from: number, to: number}>} eventList
 * @param {number} spacing
 * @param {number} mpt
 * @param {number} lap
 * @param {number} margin
 */
function depositLockups(lockups, W, H, columns, eventList, spacing, mpt, lap, margin) {
    const { off, half } = columns;
    for (let e = 0; e < eventList.length; e++) {
        const turnIn = eventList[e].from * spacing;
        const n = 8 + Math.floor(hash(e * 131 + 3) * 8);
        for (let q = 0; q < n; q++) {
            const seed = e * 977 + q * 61;
            const d = hash(seed + 1);
            const start = turnIn - 5 - 95 * d * d;
            // Braking ends at turn-in: a streak runs at most 10 m past it.
            const length = Math.min(5 + 20 * hash(seed + 2), turnIn + 10 - start);
            const jitter = (hash(seed + 3) * 2 - 1) * 0.6;
            const lanes = hash(seed + 4) < 0.2 ? 2 : 1;
            const side = hash(seed + 5) < 0.5 ? -1 : 1;
            const strength = 0.5 + 0.5 * hash(seed + 6);
            for (let t = 0; t <= length; t += mpt) {
                const i = Math.floor(((((start + t) % lap) + lap) % lap) / mpt) % W;
                const taper = smooth(0, 1.5, t) * (1 - smooth(length - 3, length, t));
                const toRow = H / (2 * (half[i] + margin));
                for (let l = 0; l < lanes; l++) {
                    const x = off[i] + jitter + (l === 0 ? side : -side) * WEAR_BAKE.lane;
                    const jc = x * toRow + H / 2 - 0.5;
                    for (let j = Math.max(1, Math.floor(jc - 3)); j <= Math.min(H - 2, Math.ceil(jc + 3)); j++) {
                        const u = (j - jc) / (toRow * 0.13);
                        const v = strength * taper * Math.exp(-0.5 * u * u);
                        const o = i * H + j;
                        if (v > lockups[o]) {
                            lockups[o] = v;
                        }
                    }
                }
            }
        }
    }
}

/**
 * Packs the atlas, row-major RGBA8 (v rows of W texels; the two outer rows
 * stay zero, neutral), computing G and A on the way:
 *   G marbles: off the line on the outside, from the apex to the exit;
 *   A water potential: low edges and dips on flat ground, less on the
 *     rubbered line.
 * G and A pass through float32 as the planes do (Math.fround), so the bytes
 * do not depend on the layout. Row by row (the output streams; the per-column
 * constants are hoisted into planes once), column by column within a row.
 *
 * @param {Float32Array} rubber   The R plane, i·H + j
 * @param {Float32Array} lockups  The B plane, i·H + j
 * @param {number} W
 * @param {number} H
 * @param {WearColumns} columns
 * @param {number} invP95  Rubber normalisation
 * @param {number} margin
 * @returns {Uint8Array}
 */
function packAtlas(rubber, lockups, W, H, columns, invP95, margin) {
    const { off, half, bank, grade, dip, apex, apexSide } = columns;
    const data = new Uint8Array(W * H * 4);
    // Per-column constants (doubles, exactly as the per-texel loop used them).
    const rowM = new Float64Array(W);
    const flat = new Float64Array(W);
    const lowSide = new Float64Array(W);
    const fall = new Float64Array(W);
    const invHalf = new Float64Array(W);
    const kerbReach = new Float64Array(W);
    for (let i = 0; i < W; i++) {
        rowM[i] = 1 / (H / (2 * (half[i] + margin)));
        flat[i] = 1 - Math.min(1, Math.abs(bank[i]) * 40 + Math.abs(grade[i]) * 25);
        lowSide[i] = bank[i] >= 0 ? 1 : -1;
        fall[i] = Math.min(1, 0.3 + Math.abs(bank[i]) * 40);
        invHalf[i] = 1 / Math.max(half[i], 1);
        kerbReach[i] = half[i] + 0.3;
    }
    for (let j = 1; j < H - 1; j++) {
        const rowBase = j * W * 4;
        const jx = j + 0.5 - H / 2;
        for (let i = 0; i < W; i++) {
            const x = jx * rowM[i];
            const exitK = apex[i];
            let marbles = 0;
            if (exitK > 0.05) {
                const out = -apexSide[i] * (x - off[i]);
                if (out > -3.6 && out < 4.6 && (out > 1.2 || out < -1.5)) {
                    const band = out > 0 ? smooth(1.2, 1.8, out) * (1 - smooth(3.8, 4.6, out)) : 0.25 * smooth(1.5, 2, -out) * (1 - smooth(3, 3.6, -out));
                    marbles = Math.fround(exitK * band * (Math.abs(x) < kerbReach[i] ? 1 : 0.4));
                }
            }
            const e = Math.abs(x) * invHalf[i];
            let water;
            if (e > 0.55) {
                const edge = Math.max(smooth(0.55, 1, x * lowSide[i] * invHalf[i]) * fall[i], 0.35 * smooth(0.7, 1, e));
                water = Math.fround(flat[i] * Math.min(1, Math.max(edge, dip[i])) * (e > 1.05 ? 1 - smooth(1.05, 1.35, e) * 0.6 : 1));
            } else {
                water = Math.fround(flat[i] * dip[i]);
            }
            const o = i * H + j;
            const r = Math.min(1, rubber[o] * invP95);
            const at = rowBase + i * 4;
            data[at] = byte(r);
            data[at + 1] = byte(marbles);
            data[at + 2] = byte(lockups[o]);
            data[at + 3] = byte(water * (1 - 0.6 * r));
        }
    }

    return data;
}

/**
 * W3 horizon row: per track row, the highest known occluder seen from the
 * centreline at road height in four track-relative sectors (forward, back,
 * left = −normal, right = +normal), as elevation / 45°. Occluders: the road
 * itself rising ahead (crests), street walls (0.95 m opaque + 40 % of the
 * fence to 3.6 m ≈ 2 m), the tyre/TecPro barrier with its catch fence on
 * the outside of the heavy corners (half + 8.9, ≈ 2 m), and grandstand
 * bounds when Game passes them. Straight rays every 2 m to 150 m; each ray
 * point is measured against the nearest row found by walking.
 *
 * @param {WearTrack} track
 * @param {{street: boolean, streetOffset: number, barriers: Array<{from: number, to: number, side: number}>, grandstands: Array<{cx: number, cz: number, radius: number, top: number}>}} options
 *        barriers: curvatureRanges(track, 0.022, 4) on circuits with run-off (none on street circuits)
 * @returns {Uint8Array} count × 4
 */
export function bakeHorizon(track, options) {
    const { count, xs, ys, zs, nx, nz, tx, tz, halfWidths } = track;
    const out = new Uint8Array(count * 4);
    const street = options.street === true;
    const streetOffset = options.streetOffset;
    const barrier = new Int8Array(count);
    for (const range of options.barriers ?? []) {
        for (let i = range.from - 6; i <= range.to + 6; i++) {
            barrier[((i % count) + count) % count] = -range.side;
        }
    }
    const stands = Array.isArray(options.grandstands) ? options.grandstands : [];
    for (let i = 0; i < count; i++) {
        for (let d = 0; d < 4; d++) {
            const a = d === 0 ? 1 : d === 1 ? -1 : 0;
            const b = d === 2 ? -1 : d === 3 ? 1 : 0;
            const dx = a * tx[i] + b * nx[i];
            const dz = a * tz[i] + b * nz[i];
            // j: the track row nearest the ray point, walked along (kept wrapped).
            let j = i;
            // The steepest height / distance seen; atan once at the end.
            let best = 0;
            for (let t = 2; t <= 150; t += 2) {
                const px = xs[i] + dx * t;
                const pz = zs[i] + dz * t;
                let ex = xs[j] - px;
                let ez = zs[j] - pz;
                let dj = ex * ex + ez * ez;
                for (let k = 0; k < 64; k++) {
                    const ju = j + 1 === count ? 0 : j + 1;
                    const jd = j === 0 ? count - 1 : j - 1;
                    ex = xs[ju] - px;
                    ez = zs[ju] - pz;
                    const up = ex * ex + ez * ez;
                    ex = xs[jd] - px;
                    ez = zs[jd] - pz;
                    const down = ex * ex + ez * ez;
                    if (up < dj) {
                        j = ju;
                        dj = up;
                    } else if (down < dj) {
                        j = jd;
                        dj = down;
                    } else {
                        break;
                    }
                }
                const lateral = (px - xs[j]) * nx[j] + (pz - zs[j]) * nz[j];
                const reach = halfWidths[j];
                let height = Math.abs(lateral) < reach ? ys[j] - ys[i] : 0;
                let wall = false;
                if ((street && Math.abs(lateral) > reach + streetOffset) || (barrier[j] !== 0 && lateral * barrier[j] > reach + 8.9)) {
                    height = ys[j] - ys[i] + 2;
                    wall = true;
                }
                for (let s = 0; s < stands.length; s++) {
                    const stand = stands[s];
                    const sx = px - stand.cx;
                    const sz = pz - stand.cz;
                    if (sx * sx + sz * sz < stand.radius * stand.radius) {
                        height = Math.max(height, stand.top - ys[i]);
                    }
                }
                const slope = height / t;
                best = slope > best ? slope : best;
                if (wall) {
                    break;
                }
            }
            out[i * 4 + d] = byte(Math.atan(best) / (Math.PI / 4));
        }
    }

    return out;
}

/**
 * The A2 micro tile's texels (MICRO_TILE): RGB the unnormalised tangent-space
 * normal of the stone domes (mips shorten it: the specular AA signal), A the
 * albedo divided by its local mean, normalised to a mean of 1, divided by 4.
 * Dome stones 5–11 mm cover ≈ 70 % (linear albedo 0.08–0.20, 3 % quartz at
 * 0.35) in a binder at 0.035.
 *
 * @returns {Uint8Array} size² × 4
 */
export function bakeMicroTile() {
    const { size: SIZE, cell: CELL, cellCap: CAP, radiusMin, radiusMax, pack } = MICRO_TILE;
    const CELLS = SIZE / CELL;
    let seed = 0x2f6b9d31;
    const random = () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 0xffffffff;
    };
    const wrap = (d) => (d > SIZE / 2 ? d - SIZE : d < -SIZE / 2 ? d + SIZE : d);
    // Stones: x, y, radius, albedo; indexed by the cell of their centre.
    const stones = new Float32Array(MICRO_TILE.stones * 4);
    const cells = new Int32Array(CELLS * CELLS * CAP);
    const counts = new Int32Array(CELLS * CELLS);
    let placed = 0;
    for (let attempt = 0; attempt < MICRO_TILE.stones * MICRO_TILE.attempts && placed < MICRO_TILE.stones; attempt++) {
        const x = random() * SIZE;
        const y = random() * SIZE;
        const r = radiusMin + (radiusMax - radiusMin) * random();
        const cx = Math.floor(x / CELL);
        const cy = Math.floor(y / CELL);
        const home = cy * CELLS + cx;
        // (r + radiusMax) · pack < 2 cells: the 5 × 5 neighbourhood holds every rival.
        let free = counts[home] < CAP;
        for (let j = -2; j <= 2 && free; j++) {
            for (let i = -2; i <= 2 && free; i++) {
                const c = (((cy + j) % CELLS + CELLS) % CELLS) * CELLS + (((cx + i) % CELLS + CELLS) % CELLS);
                for (let k = 0; k < counts[c]; k++) {
                    const s = cells[c * CAP + k] * 4;
                    const dx = wrap(x - stones[s]);
                    const dy = wrap(y - stones[s + 1]);
                    const limit = (r + stones[s + 2]) * pack;
                    if (dx * dx + dy * dy < limit * limit) {
                        free = false;
                        break;
                    }
                }
            }
        }
        if (!free) {
            continue;
        }
        const tone = random();
        const s = placed * 4;
        stones[s] = x;
        stones[s + 1] = y;
        stones[s + 2] = r;
        stones[s + 3] = tone < 0.03 ? 0.35 : 0.08 + 0.12 * random();
        cells[home * CAP + counts[home]++] = placed++;
    }
    const height = new Float32Array(SIZE * SIZE);
    const albedo = new Float32Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) {
        const cy = Math.floor(y / CELL);
        for (let x = 0; x < SIZE; x++) {
            const cx = Math.floor(x / CELL);
            let h = 0;
            let a = 0.035;
            // radiusMax < CELL: only stones centred in the 3 × 3 neighbourhood reach a texel.
            for (let j = -1; j <= 1; j++) {
                const gy = cy + j;
                const oy = gy < 0 ? -SIZE : gy >= CELLS ? SIZE : 0;
                for (let i = -1; i <= 1; i++) {
                    const gx = cx + i;
                    const ox = gx < 0 ? -SIZE : gx >= CELLS ? SIZE : 0;
                    const c = ((gy + CELLS) % CELLS) * CELLS + ((gx + CELLS) % CELLS);
                    for (let k = 0; k < counts[c]; k++) {
                        const s = cells[c * CAP + k] * 4;
                        const dx = x + 0.5 - (stones[s] + ox);
                        const dy = y + 0.5 - (stones[s + 1] + oy);
                        const r = stones[s + 2];
                        const d2 = (dx * dx + dy * dy) / (r * r);
                        if (d2 < 1) {
                            const dome = Math.sqrt(1 - d2) * r;
                            if (dome > h) {
                                h = dome;
                                a = stones[s + 3];
                            }
                        }
                    }
                }
            }
            height[y * SIZE + x] = h;
            albedo[y * SIZE + x] = a;
        }
    }
    // High-pass: divide by the local mean, then normalise to a mean of 1.
    const local = periodicBlur(albedo, SIZE, MICRO_TILE.localMeanRadius, MICRO_TILE.localMeanPasses);
    let sum = 0;
    for (let i = 0; i < albedo.length; i++) {
        albedo[i] /= local[i];
        sum += albedo[i];
    }
    const invMean = (SIZE * SIZE) / sum;
    const data = new Uint8Array(SIZE * SIZE * 4);
    const at = (x, y) => height[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)];
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const o = (y * SIZE + x) * 4;
            // Height in texels; a 0.35 slope scale keeps the domes from
            // reading as marbles at 6 m.
            const nx = (at(x - 1, y) - at(x + 1, y)) * 0.35;
            const ny = (at(x, y - 1) - at(x, y + 1)) * 0.35;
            const length = Math.sqrt(nx * nx + ny * ny + 1);
            data[o] = Math.round(((nx / length) * 0.5 + 0.5) * 255);
            data[o + 1] = Math.round(((ny / length) * 0.5 + 0.5) * 255);
            data[o + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
            data[o + 3] = Math.min(255, Math.round(((albedo[y * SIZE + x] * invMean) / 4) * 255));
        }
    }

    return data;
}

/**
 * Repeated separable box blur of a periodic square plane (running sums):
 * `passes` boxes of 2·radius + 1 approximate a Gaussian of σ ≈ radius.
 *
 * @param {Float32Array} plane  size², row-major
 * @param {number} size
 * @param {number} radius
 * @param {number} passes
 * @returns {Float32Array} A new plane
 */
function periodicBlur(plane, size, radius, passes) {
    let src = Float32Array.from(plane);
    let dst = new Float32Array(plane.length);
    const inv = 1 / (2 * radius + 1);
    for (let pass = 0; pass < passes * 2; pass++) {
        // Even passes run along rows (stride 1), odd ones along columns.
        const along = pass % 2 === 0 ? 1 : size;
        const across = pass % 2 === 0 ? size : 1;
        for (let line = 0; line < size; line++) {
            const base = line * across;
            let run = 0;
            for (let k = -radius; k <= radius; k++) {
                run += src[base + ((k + size) % size) * along];
            }
            for (let k = 0; k < size; k++) {
                dst[base + k * along] = run * inv;
                run += src[base + ((k + radius + 1) % size) * along] - src[base + ((k - radius + size) % size) * along];
            }
        }
        const swap = src;
        src = dst;
        dst = swap;
    }

    return src;
}

/**
 * Every phase-3 bake at once (the worker's job; trackWear.js runs it in place
 * when there is no Worker).
 *
 * @param {{track: WearTrack, wear: {maxWidth?: number, margin: number, events: Array<{from: number, to: number}>}, horizon: {street: boolean, streetOffset: number, barriers: Array<{from: number, to: number, side: number}>, grandstands: Array<{cx: number, cz: number, radius: number, top: number}>}}} input
 * @returns {{wear: WearBake, horizon: Uint8Array, micro: Uint8Array}}
 */
export function bakeAll(input) {
    return {
        wear: bakeWearAtlas(input.track, input.wear),
        horizon: bakeHorizon(input.track, input.horizon),
        micro: bakeMicroTile(),
    };
}

/** Integer hash → [0, 1). */
export function hash(n) {
    let h = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);

    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function clampAbs(value, limit) {
    return value > limit ? limit : value < -limit ? -limit : value;
}

function byte(value) {
    return value >= 1 ? 255 : value <= 0 ? 0 : (value * 255 + 0.5) | 0;
}

/**
 * @param {number} e0
 * @param {number} e1
 * @param {number} x
 * @returns {number}
 */
export function smooth(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));

    return t * t * (3 - 2 * t);
}
