import { DESIGN_EYE_BODY } from './cockpitFraming.js';
import { createHaloOccluderSet, haloVisibility } from './haloOccluders.js';

/**
 * Validates analytic halo tubes (haloOccluders.js HALO_TUBES) against the
 * car's real halo: haloShadowAgreement ray-casts the halo's triangles towards
 * a sun sweep and scores the tubes' shadow on the cockpit receivers (IoU).
 * The P26 tubes come from the car generator's halo design (car errata E23),
 * not from a fit: the packer (scripts/game/car/pack/halo-tubes.mjs) scores
 * them with these very functions into extras.padok.halo.fit, and
 * scripts/game/bake-halo-tubes.mjs and the halo selftest re-check the shipped
 * GLB. The scoring code is the packer's: keep it bit-identical, or the
 * packed scores stop being reproducible.
 *
 * Load-time tooling, not per frame: it allocates freely. Kept out of
 * haloOccluders.js so the render path does not carry it. No three.js import:
 * it reads a CarTemplate's position attributes through their public fields.
 */

/** @typedef {import('./haloOccluders.js').HaloTubes} HaloTubes */

/**
 * @typedef {object} HaloTriangles Body frame, 9 floats per triangle.
 * @property {Float32Array} pillar  The pillar shell of the `halo_pillar` node
 * @property {Float32Array} hoop    The `halo` node: hoop, fairing and feet
 */

/**
 * The halo's triangles by contract node (car spec §3.2): the hoop is
 * `geometries.lod0.halo`, the pillar the pillar shell of
 * `geometries.lod0.halo_pillar` (pillarShellTriangles). Both are body-frame
 * geometries (carModel bakes the node matrices).
 *
 * @param {{geometries?: {lod0?: {halo?: object, halo_pillar?: object}}}|null} template
 *        carModel's CarTemplate (rig frame = body frame)
 * @returns {HaloTriangles|null} null when either node is missing
 */
export function classifyHaloNodes(template) {
    const lod0 = template?.geometries?.lod0;
    const node = triangleSoup(lod0?.halo_pillar);
    const pillar = node && pillarShellTriangles(node);
    const hoop = triangleSoup(lod0?.halo);
    return pillar && hoop ? { pillar, hoop } : null;
}

/** Position key quantum (m) for welding a soup's corners into shells: 0.01 mm. */
const SHELL_WELD = 1e-5;

/**
 * The pillar's own shell of a `halo_pillar` triangle soup (car errata E35,
 * option B). Since the P26 contract after 3181bfb0 the node also holds the
 * plinth boot and the position-1 camera pod, three closed shells under one
 * COLOR_0 id; the analytic tubes model the pillar only, so the halo-tube
 * scores (the packer's and the selftests') take the connected shell
 * (corners welded by position) that reaches highest, in the soup's order.
 * A one-shell soup (the contract before E35) comes back whole.
 *
 * @param {Float32Array} soup  9 floats per triangle, y up
 * @returns {Float32Array} the pillar shell's triangles
 */
export function pillarShellTriangles(soup) {
    const count = soup.length / 9;
    const parent = new Int32Array(count * 3);
    const find = (k) => {
        while (parent[k] !== k) {
            parent[k] = parent[parent[k]];
            k = parent[k];
        }
        return k;
    };
    const firstCorner = new Map();
    for (let c = 0; c < count * 3; c++) {
        parent[c] = c;
        const key = `${Math.round(soup[c * 3] / SHELL_WELD)},${Math.round(soup[c * 3 + 1] / SHELL_WELD)},${Math.round(soup[c * 3 + 2] / SHELL_WELD)}`;
        const seen = firstCorner.get(key);
        if (seen === undefined) {
            firstCorner.set(key, c);
        } else {
            parent[find(c)] = find(seen);
        }
    }
    for (let t = 0; t < count; t++) {
        parent[find(t * 3 + 1)] = find(t * 3);
        parent[find(t * 3 + 2)] = find(t * 3);
    }
    const top = new Map();
    for (let c = 0; c < count * 3; c++) {
        const root = find(c);
        top.set(root, Math.max(top.get(root) ?? -Infinity, soup[c * 3 + 1]));
    }
    if (top.size === 1) {
        return soup;
    }
    let pillarRoot = -1;
    for (const [root, y] of top) {
        if (pillarRoot < 0 || y > top.get(pillarRoot)) {
            pillarRoot = root;
        }
    }
    const keep = [];
    for (let t = 0; t < count; t++) {
        if (find(t * 3) === pillarRoot) {
            keep.push(t);
        }
    }
    const out = new Float32Array(keep.length * 9);
    keep.forEach((t, k) => out.set(soup.subarray(t * 9, t * 9 + 9), k * 9));
    return out;
}

/**
 * A geometry's triangles as a flat body-frame soup, 9 floats per triangle.
 * Flat reads where the attribute is a plain Float32 array; quantised or
 * interleaved attributes go through getX/getY/getZ.
 *
 * @param {object|undefined} geometry  BufferGeometry
 * @returns {Float32Array|null}
 */
function triangleSoup(geometry) {
    const position = geometry?.getAttribute?.('position');
    if (!position || position.itemSize !== 3) {
        return null;
    }
    const flat = !position.isInterleavedBufferAttribute && !position.normalized && position.array instanceof Float32Array;
    const corners = geometry.index?.array ?? null;
    const count = corners ? corners.length : position.count;
    const out = new Float32Array(count * 3);
    for (let k = 0; k < count; k++) {
        const v = corners ? corners[k] : k;
        out[k * 3] = flat ? position.array[v * 3] : position.getX(v);
        out[k * 3 + 1] = flat ? position.array[v * 3 + 1] : position.getY(v);
        out[k * 3 + 2] = flat ? position.array[v * 3 + 2] : position.getZ(v);
    }
    return out;
}

// ── Shadow agreement ─────────────────────────────────────────────────────

/**
 * Receiver planes in the cockpit-group frame: the wheel (its physical plane,
 * pillar stripe and gloves) and a coaming/nose plane under the whole halo
 * (hoop arcs, the junction, the stripe along the nose). origin + i/(nu−1)·u
 * + j/(nv−1)·v.
 */
export const HALO_SHADOW_PLANES = Object.freeze({
    wheel: Object.freeze({ origin: [-0.2, -0.16, -0.217], u: [0.4, 0, 0], v: [0, 0.22, 0] }),
    coaming: Object.freeze({ origin: [-0.4, -0.10, 0.3], u: [0.8, 0, 0], v: [0, 0, -1.3] }),
});

/** The gate's default grids: 1 cm on the wheel, 4 cm on the coaming (the selftest scores a denser sweep). */
export const HALO_SHADOW_GRID = Object.freeze({ wheel: [41, 23], coaming: [21, 33] });

/**
 * [elevation°, azimuth°]: az 0 straight ahead, + to the driver's right. One
 * side only: the tube sets are mirror-symmetric by construction.
 */
export const HALO_SHADOW_SUNS = Object.freeze([15, 30, 45, 60].flatMap((elevation) => [0, 45, 90, 135, 180].map((azimuth) => Object.freeze([elevation, azimuth]))));

/**
 * Towards the sun in the cockpit-group frame.
 *
 * @param {number} elevationDeg
 * @param {number} azimuthDeg  0 = straight ahead (−Z), + to the driver's right (+X)
 * @returns {number[]}
 */
export function haloSunDirection(elevationDeg, azimuthDeg) {
    const e = (elevationDeg * Math.PI) / 180;
    const a = (azimuthDeg * Math.PI) / 180;
    return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

/**
 * @param {Record<string, readonly [number, number]>} grid  plane name → [nu, nv]
 * @returns {Float64Array} xyz per receiver, planes in HALO_SHADOW_PLANES order
 */
export function haloShadowReceivers(grid = HALO_SHADOW_GRID) {
    const out = [];
    for (const [name, plane] of Object.entries(HALO_SHADOW_PLANES)) {
        const [nu, nv] = grid[name] ?? [0, 0];
        for (let i = 0; i < nu; i++) {
            for (let j = 0; j < nv; j++) {
                const s = nu > 1 ? i / (nu - 1) : 0.5;
                const r = nv > 1 ? j / (nv - 1) : 0.5;
                for (let k = 0; k < 3; k++) {
                    out.push(plane.origin[k] + plane.u[k] * s + plane.v[k] * r);
                }
            }
        }
    }
    return Float64Array.from(out);
}

/**
 * Which receivers see a triangle between them and the sun (exact, as a ray
 * cast from each receiver). Receivers are bucketed in the plane across the
 * sun ray; each triangle tests only the buckets under its outline.
 *
 * @param {Float64Array} triangles  Group frame, 9 per triangle
 * @param {Float64Array} receivers  Group frame, 3 per receiver
 * @param {ArrayLike<number>} l     Towards the sun, unit
 * @param {Uint8Array} out          1 = shadowed
 * @returns {Uint8Array} `out`
 */
export function castHaloTruth(triangles, receivers, l, out) {
    const n = receivers.length / 3;
    const u = Math.abs(l[1]) < 0.95 ? normalize(cross(l, [0, 1, 0])) : normalize(cross(l, [1, 0, 0]));
    const v = cross(l, u);
    const ru = new Float64Array(n);
    const rv = new Float64Array(n);
    const rd = new Float64Array(n);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < n; i++) {
        const x = receivers[i * 3];
        const y = receivers[i * 3 + 1];
        const z = receivers[i * 3 + 2];
        ru[i] = x * u[0] + y * u[1] + z * u[2];
        rv[i] = x * v[0] + y * v[1] + z * v[2];
        rd[i] = x * l[0] + y * l[1] + z * l[2];
        minU = Math.min(minU, ru[i]);
        maxU = Math.max(maxU, ru[i]);
        minV = Math.min(minV, rv[i]);
        maxV = Math.max(maxV, rv[i]);
    }
    const cell = Math.max(0.01, Math.sqrt(((maxU - minU) * (maxV - minV)) / 65536));
    const nx = Math.floor((maxU - minU) / cell) + 1;
    const ny = Math.floor((maxV - minV) / cell) + 1;
    const head = new Int32Array(nx * ny).fill(-1);
    const next = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const c = Math.floor((ru[i] - minU) / cell) + nx * Math.floor((rv[i] - minV) / cell);
        next[i] = head[c];
        head[c] = i;
    }
    out.fill(0);
    for (let t = 0; t < triangles.length; t += 9) {
        const x0 = triangles[t] * u[0] + triangles[t + 1] * u[1] + triangles[t + 2] * u[2];
        const y0 = triangles[t] * v[0] + triangles[t + 1] * v[1] + triangles[t + 2] * v[2];
        const d0 = triangles[t] * l[0] + triangles[t + 1] * l[1] + triangles[t + 2] * l[2];
        const x1 = triangles[t + 3] * u[0] + triangles[t + 4] * u[1] + triangles[t + 5] * u[2];
        const y1 = triangles[t + 3] * v[0] + triangles[t + 4] * v[1] + triangles[t + 5] * v[2];
        const d1 = triangles[t + 3] * l[0] + triangles[t + 4] * l[1] + triangles[t + 5] * l[2];
        const x2 = triangles[t + 6] * u[0] + triangles[t + 7] * u[1] + triangles[t + 8] * u[2];
        const y2 = triangles[t + 6] * v[0] + triangles[t + 7] * v[1] + triangles[t + 8] * v[2];
        const d2 = triangles[t + 6] * l[0] + triangles[t + 7] * l[1] + triangles[t + 8] * l[2];
        const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
        if (Math.abs(area) < 1e-14) {
            continue;
        }
        const i0 = Math.max(Math.floor((Math.min(x0, x1, x2) - minU) / cell), 0);
        const i1 = Math.min(Math.floor((Math.max(x0, x1, x2) - minU) / cell), nx - 1);
        const j0 = Math.max(Math.floor((Math.min(y0, y1, y2) - minV) / cell), 0);
        const j1 = Math.min(Math.floor((Math.max(y0, y1, y2) - minV) / cell), ny - 1);
        for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
                for (let r = head[i + nx * j]; r >= 0; r = next[r]) {
                    if (out[r]) {
                        continue;
                    }
                    const px = ru[r];
                    const py = rv[r];
                    const w0 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
                    const w1 = (x0 - x2) * (py - y2) - (y0 - y2) * (px - x2);
                    const w2 = area - w0 - w1;
                    const inside = area > 0 ? w0 >= 0 && w1 >= 0 && w2 >= 0 : w0 <= 0 && w1 <= 0 && w2 <= 0;
                    if (inside && (w0 * d0 + w1 * d1 + w2 * d2) / area > rd[r] + 1e-4) {
                        out[r] = 1;
                    }
                }
            }
        }
    }

    return out;
}

/**
 * @typedef {object} HaloShadowAgreement
 * @property {number} iou    Shadowed samples both agree on / shadowed by either
 * @property {number} miss   Share of the GLB's shadow the tubes leave lit
 * @property {number} extra  Tube shadow where the GLB has none, per GLB shadow sample
 * @property {number} shadowed  GLB shadow samples
 */

/**
 * How well a tube set's shadow (visibility < ½, helmet off) matches a ray cast
 * of the halo triangles, pooled over receivers and suns.
 *
 * @param {Readonly<HaloTubes>} tubes
 * @param {HaloTriangles} classes  Body frame
 * @param {{detail?: 'full'|'low', maxCount?: number, suns?: ReadonlyArray<readonly [number, number]>,
 *          receivers?: Float64Array, eye?: {x: number, y: number, z: number}, truth?: Uint8Array[]}} [options]
 *        truth: a previous call's `truth` for the same triangles, receivers and suns
 * @returns {HaloShadowAgreement & {truth: Uint8Array[]}}
 */
export function haloShadowAgreement(tubes, classes, {
    detail = 'full',
    maxCount,
    suns = HALO_SHADOW_SUNS,
    receivers = haloShadowReceivers(),
    eye = DESIGN_EYE_BODY,
    truth = null,
} = {}) {
    const set = createHaloOccluderSet({ detail, tubes, eye, maxCount });
    set.helmet[3] = 0;
    const cast = truth ?? castAll(classes, receivers, suns, eye);
    const n = receivers.length / 3;
    const p = new Float64Array(3);
    let both = 0;
    let either = 0;
    let missed = 0;
    let extra = 0;
    let shadowed = 0;
    suns.forEach(([elevation, azimuth], s) => {
        const l = haloSunDirection(elevation, azimuth);
        const hits = cast[s];
        for (let i = 0; i < n; i++) {
            p[0] = receivers[i * 3];
            p[1] = receivers[i * 3 + 1];
            p[2] = receivers[i * 3 + 2];
            const model = haloVisibility(p, l, 1, set) < 0.5;
            const real = hits[i] === 1;
            both += model && real ? 1 : 0;
            either += model || real ? 1 : 0;
            missed += real && !model ? 1 : 0;
            extra += model && !real ? 1 : 0;
            shadowed += real ? 1 : 0;
        }
    });

    return {
        iou: either > 0 ? both / either : 1,
        miss: shadowed > 0 ? missed / shadowed : 0,
        extra: shadowed > 0 ? extra / shadowed : 0,
        shadowed,
        truth: cast,
    };
}

function castAll(classes, receivers, suns, eye) {
    const triangles = new Float64Array(classes.pillar.length + classes.hoop.length);
    let o = 0;
    for (const source of [classes.pillar, classes.hoop]) {
        for (let i = 0; i < source.length; i += 3) {
            triangles[o++] = eye.x - source[i];
            triangles[o++] = source[i + 1] - eye.y;
            triangles[o++] = eye.z - source[i + 2];
        }
    }
    return suns.map(([elevation, azimuth]) => castHaloTruth(triangles, receivers, haloSunDirection(elevation, azimuth), new Uint8Array(receivers.length / 3)));
}

function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v) {
    const inverse = 1 / Math.max(Math.hypot(v[0], v[1], v[2]), 1e-12);
    return [v[0] * inverse, v[1] * inverse, v[2] * inverse];
}
