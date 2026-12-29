import * as THREE from 'three';

/**
 * @typedef {object} AsphaltCanvases  The tile's RGBA bytes (no canvas: the name is the plan's API, W5.3)
 * @property {256|512} size
 * @property {Uint8Array} diffuse
 * @property {Uint8Array|null} normals  null without detail
 * @property {Uint8Array|null} roughness  null without detail
 */

/** @type {Map<string, AsphaltCanvases>} at most 4 entries: 256 or 512, with or without detail */
const asphaltCanvases = new Map();

/**
 * Фин асфалтов агрегат за 2 m тайл, без повтарящи се едри пукнатини.
 * Всички съседи се четат с wrap, включително нормалите по шева. Телефонът
 * получава само diffuse; desktop заменя съществуващите PBR карти.
 *
 * Meso tile (near-track A2, only reaches the road with FEATURE_GAME_VISUALS_V2):
 * the albedo carries binder-rich and lean clusters over the grain; the
 * roughness map packs R = cavity (0 on the aggregate peaks, 1 deep), G =
 * roughness (polished stone tops ≈ 0.62, binder ≈ 0.93, three multiplies by
 * the material's 0.9) and B = the stone-top mask. size 512 only for canvases
 * at least 2400 px wide (Game decides).
 *
 * The pixels come from getAsphaltCanvases (built once per page); the
 * DataTextures are new on every call, so each Game disposes its own and
 * the dispose frees GPU memory only.
 */
export function createAsphaltTextures({ detail = true, anisotropy = 1, repeat = 1, size = 256 } = {}) {
    const { size: SIZE, diffuse, normals, roughness } = getAsphaltCanvases({ detail, size });

    return {
        map: dataTexture(diffuse, SIZE, THREE.SRGBColorSpace, anisotropy, repeat),
        normalMap: normals ? dataTexture(normals, SIZE, THREE.NoColorSpace, anisotropy, repeat) : null,
        roughnessMap: roughness ? dataTexture(roughness, SIZE, THREE.NoColorSpace, anisotropy, repeat) : null,
    };
}

/**
 * The asphalt tile's pixels for (size, detail), computed on the first call
 * and shared by every later call for the page's life (W5.3): every start
 * rebuilt the same bytes, up to 1 MB per map at 512. Anisotropy and repeat
 * are sampler state, so they never make an entry.
 *
 * The arrays are shared between Games and cannot be frozen (typed arrays):
 * they are read-only by contract; a caller that needs other pixels copies.
 *
 * @param {{detail?: boolean, size?: number}} [options]  size 512 only when exactly 512, otherwise 256
 * @returns {AsphaltCanvases}
 */
export function getAsphaltCanvases({ detail = true, size = 256 } = {}) {
    const SIZE = size === 512 ? 512 : 256;
    const key = `${SIZE}:${detail ? 'detail' : 'diffuse'}`;
    let canvases = asphaltCanvases.get(key);
    if (!canvases) {
        canvases = buildAsphaltPixels(SIZE, Boolean(detail));
        asphaltCanvases.set(key, canvases);
    }
    return canvases;
}

/**
 * @param {256|512} SIZE
 * @param {boolean} detail
 * @returns {AsphaltCanvases}
 */
function buildAsphaltPixels(SIZE, detail) {
    const MASK = SIZE - 1;
    const grain = new Float32Array(SIZE * SIZE);
    let seed = 0x61c88743;
    for (let i = 0; i < grain.length; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        grain[i] = (seed >>> 0) / 0xffffffff;
    }
    const sample = (x, y) => grain[((y & MASK) * SIZE) + (x & MASK)];
    // Tileable value noise, 4 and 9 cells per tile: binder-rich and lean clusters.
    const lean = new Float32Array(SIZE * SIZE);
    for (const [cells, weight] of [[4, 0.6], [9, 0.4]]) {
        const knot = (i, j) => sample((i % cells) * 37 + 11, (j % cells) * 53 + 7);
        for (let y = 0; y < SIZE; y++) {
            const fy = (y / SIZE) * cells;
            const y0 = Math.floor(fy);
            const ty = fy - y0;
            const sy = ty * ty * (3 - 2 * ty);
            for (let x = 0; x < SIZE; x++) {
                const fx = (x / SIZE) * cells;
                const x0 = Math.floor(fx);
                const tx = fx - x0;
                const sx = tx * tx * (3 - 2 * tx);
                const a = knot(x0, y0) + (knot(x0 + 1, y0) - knot(x0, y0)) * sx;
                const b = knot(x0, y0 + 1) + (knot(x0 + 1, y0 + 1) - knot(x0, y0 + 1)) * sx;
                lean[y * SIZE + x] += weight * (a + (b - a) * sy);
            }
        }
    }
    const diffuse = new Uint8Array(SIZE * SIZE * 4);
    const normals = detail ? new Uint8Array(diffuse.length) : null;
    const roughness = detail ? new Uint8Array(diffuse.length) : null;

    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const i = (y * SIZE + x) * 4;
            const center = sample(x, y);
            const aggregate = (sample(x - 1, y) + sample(x + 1, y) + sample(x, y - 1) + sample(x, y + 1)) * 0.25;
            const clump = lean[y * SIZE + x];
            const value = Math.round(88 + (center - 0.5) * 22 + (aggregate - 0.5) * 12 + (clump - 0.5) * 14);
            diffuse[i] = value;
            diffuse[i + 1] = value + 1;
            diffuse[i + 2] = value + 3;
            diffuse[i + 3] = 255;

            if (detail) {
                const dx = (sample(x - 1, y) - sample(x + 1, y)) * 0.22;
                const dy = (sample(x, y - 1) - sample(x, y + 1)) * 0.22;
                const length = Math.sqrt(dx * dx + dy * dy + 1);
                normals[i] = Math.round((dx / length * 0.5 + 0.5) * 255);
                normals[i + 1] = Math.round((dy / length * 0.5 + 0.5) * 255);
                normals[i + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
                normals[i + 3] = 255;
                // Aggregate peaks: polished by traffic (lower roughness), no
                // cavity, glint-prone; lean clusters expose more stone.
                const height = 0.55 * center + 0.45 * aggregate + 0.2 * (clump - 0.5);
                const peak = smoothstep(0.62, 0.85, height);
                roughness[i] = Math.round(Math.min(1, Math.max(0, 1 - height)) * 255);
                roughness[i + 1] = Math.round((0.93 - 0.31 * peak) * 255);
                roughness[i + 2] = Math.round(peak * 255);
                roughness[i + 3] = 255;
            }
        }
    }

    return { size: SIZE, diffuse, normals, roughness };
}

/**
 * @param {Uint8Array} data
 * @param {number} size
 * @param {string} colorSpace
 * @param {number} anisotropy
 * @param {number} repeat
 * @returns {THREE.DataTexture}
 */
export function dataTexture(data, size, colorSpace, anisotropy, repeat) {
    const map = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = anisotropy;
    map.repeat.set(repeat, repeat);
    map.colorSpace = colorSpace;
    map.needsUpdate = true;
    return map;
}

function smoothstep(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
}
