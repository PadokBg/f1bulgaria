/**
 * Writes the two generated modules of the packed Padok P26
 * (public/game-models/padok-car.glb, scripts/game/car/pack.mjs):
 *
 * - resources/js/game/carContract.generated.js: the GLB's whole
 *   `extras.padok` (spec 3.3, game frame, metres) without its prose fields
 *   ('why' / 'note'), plus the file's sha256 and the ?v= cache key. For Node
 *   selftests and tools only: no game runtime module imports it (it would
 *   cost the Game chunk ~6 KB gzip; car-w4 plan F1).
 * - resources/js/game/carBoot.generated.js: PADOK_CAR_BOOT, the small subset
 *   the game needs before the GLB has loaded (BOOT_PATHS: eye, cockpit
 *   opening, onboard framing and depth bands, halo tubes, LOD tables, rival /
 *   ghost palette data) plus the URL, deep-frozen. Everything else the game
 *   reads at run time from the loaded GLB's root `userData.padok` (one source).
 *
 *   node scripts/game/sync-car-contract.mjs [--glb <path>] [--check]
 *
 * Both files are written to temporary files first and then renamed into
 * place. --check writes nothing and exits 1 when either module is stale.
 * car-contract-selftest.mjs fails on a stale module too.
 */

import { createHash } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGlb } from './car/pack/glb.mjs';

const DEFAULT_GLB = fileURLToPath(new URL('../../public/game-models/padok-car.glb', import.meta.url));
const OUTPUT = fileURLToPath(new URL('../../resources/js/game/carContract.generated.js', import.meta.url));
const BOOT_OUTPUT = fileURLToPath(new URL('../../resources/js/game/carBoot.generated.js', import.meta.url));
export const PUBLIC_URL = '/game-models/padok-car.glb';
/** Length of the ?v= content hash (car-webp.mjs / carModel.js MODEL_URL use the same). */
export const VERSION_HEX_LENGTH = 8;
/** Documentation fields the game never reads: they stay in the GLB, not in the bundle. */
export const PROSE_KEYS = Object.freeze(['why', 'note']);

/**
 * The onboard.byYaw row fields the boot keeps: the depths and the verdict. The matrix diagnostics (`configs`, the
 * `nearestRoadView` name) stay in the GLB: no runtime module reads them and they would ride in the Game chunk.
 */
export const BOOT_BY_YAW_KEYS = Object.freeze(['farthestCar', 'nearestRoad', 'rigidDepthHolds']);

/**
 * PADOK_CAR_BOOT's contract fields: [path in the boot object, path in extras.padok, (row keys)]. The plan's shape
 * (car-w4 plan 2.1); onboard.byYaw is extras.onboard.matrix.byYaw with only BOOT_BY_YAW_KEYS per row, halo.tubes
 * drops the tubes' `source`.
 */
export const BOOT_PATHS = Object.freeze([
    ['eye', 'eye'],
    ['cockpit.opening', 'cockpit.opening'],
    ['cockpit.floorY', 'cockpit.floorY'],
    ['onboard.framing', 'onboard.framing'],
    ['onboard.rigidDepth', 'onboard.rigidDepth'],
    ['onboard.haloDepth', 'onboard.haloDepth'],
    ['onboard.mirrorDepth', 'onboard.mirrorDepth'],
    ['onboard.minRoadDepth', 'onboard.minRoadDepth'],
    ['onboard.maxCarDepth', 'onboard.maxCarDepth'],
    ['onboard.byYaw', 'onboard.matrix.byYaw', BOOT_BY_YAW_KEYS],
    ['halo.tubes.full', 'halo.tubes.full'],
    ['halo.tubes.low', 'halo.tubes.low'],
    ['lods', 'lods'],
    ['regions.rivals', 'regions.rivals'],
    ['regions.ghosts', 'regions.ghosts'],
    ['regions.liveries', 'regions.liveries'],
    ['regions.palettes', 'regions.palettes'],
].map((pair) => Object.freeze(pair)));

/**
 * @param {unknown} value
 * @returns {unknown} a copy without PROSE_KEYS at any depth
 */
export function withoutProse(value) {
    if (Array.isArray(value)) {
        return value.map(withoutProse);
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    const out = {};
    for (const [key, child] of Object.entries(value)) {
        if (!PROSE_KEYS.includes(key)) {
            out[key] = withoutProse(child);
        }
    }
    return out;
}

/**
 * @param {object} root
 * @param {string} path  dot-separated
 * @returns {unknown} the value at `path`; throws when any step is missing
 */
export function valueAt(root, path) {
    let value = root;
    for (const key of path.split('.')) {
        if (value === null || typeof value !== 'object' || !(key in value)) {
            throw new Error(`extras.padok has no ${path}`);
        }
        value = value[key];
    }
    return value;
}

function setAt(root, path, value) {
    const keys = path.split('.');
    let node = root;
    for (const key of keys.slice(0, -1)) {
        node[key] ??= {};
        node = node[key];
    }
    node[keys.at(-1)] = value;
}

/**
 * @param {Buffer} glb
 * @returns {{contract: object, glb: {url: string, version: string, sha256: string, bytes: number}}}
 */
export function contractOf(glb) {
    const { json } = parseGlb(glb);
    const root = (json.nodes ?? []).find((node) => node.name === 'padok_car');
    const extras = root?.extras?.padok;
    if (!extras || extras.contract !== 1) {
        throw new Error('The GLB has no extras.padok contract 1 on its padok_car root (pack it with scripts/game/car/pack.mjs).');
    }
    const sha256 = createHash('sha256').update(glb).digest('hex');
    const version = sha256.slice(0, VERSION_HEX_LENGTH);

    return { contract: withoutProse(extras), glb: { url: `${PUBLIC_URL}?v=${version}`, version, sha256, bytes: glb.length } };
}

/**
 * @param {Record<string, object>} rows  a map of rows (e.g. byYaw: yaw -> row)
 * @param {readonly string[]} keys
 * @returns {Record<string, object>} each row with only `keys`, in that order; throws when a row lacks one
 */
export function pickRowKeys(rows, keys) {
    return Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, Object.fromEntries(keys.map((key) => {
        if (!(key in row)) {
            throw new Error(`extras.padok row ${id} has no ${key}`);
        }
        return [key, row[key]];
    }))]));
}

/**
 * @param {{contract: object, glb: object}} data  contractOf()
 * @returns {object} PADOK_CAR_BOOT (not frozen): the GLB's url / version / sha256 / bytes, then BOOT_PATHS
 */
export function bootOf({ contract, glb }) {
    const boot = { url: glb.url, version: glb.version, sha256: glb.sha256, bytes: glb.bytes };
    for (const [to, from, rowKeys] of BOOT_PATHS) {
        const value = structuredClone(valueAt(contract, from));
        setAt(boot, to, rowKeys ? pickRowKeys(value, rowKeys) : value);
    }
    return boot;
}

/**
 * @param {{contract: object, glb: object}} data
 * @returns {string} the contract module source
 */
export function moduleSource({ contract, glb }) {
    return `/**
 * GENERATED by scripts/game/sync-car-contract.mjs from public/game-models/padok-car.glb: do not edit, re-run it.
 * The Padok P26's extras.padok (P26 spec 3.3; game frame: +Y up, +Z forward, the driver's right -X, metres),
 * without the prose fields. Data only; treat it as read-only.
 */

export const PADOK_CAR_GLB = Object.freeze(${JSON.stringify(glb)});

export const PADOK_CAR_CONTRACT = Object.freeze(${JSON.stringify(contract, null, 1)});
`;
}

/**
 * @param {{contract: object, glb: object}} data
 * @returns {string} the boot module source: one top-level key per line, values as compact JSON
 */
export function bootSource(data) {
    const boot = bootOf(data);
    const body = Object.entries(boot).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)},`).join('\n');
    return `/**
 * GENERATED by scripts/game/sync-car-contract.mjs from public/game-models/padok-car.glb: do not edit, re-run it.
 * PADOK_CAR_BOOT: the Padok P26 contract fields the game needs before the GLB has loaded (sync-car-contract.mjs
 * BOOT_PATHS; game frame: +Y up, +Z forward, the driver's right -X, metres) and the GLB's URL. Everything else comes
 * from the loaded GLB's root userData.padok. Deep-frozen: copy numbers by index into your own arrays, never spread a
 * frozen array into anything a frame reads.
 */

const deepFreeze = (value) => {
    if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
    }
    return value;
};

export const PADOK_CAR_BOOT = /* @__PURE__ */ deepFreeze({
${body}
});
`;
}

function readOrNull(path) {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return null;
    }
}

async function main() {
    const argv = process.argv.slice(2);
    const at = argv.indexOf('--glb');
    const path = at >= 0 ? argv[at + 1] : DEFAULT_GLB;
    const data = contractOf(readFileSync(path));
    const outputs = [[OUTPUT, moduleSource(data)], [BOOT_OUTPUT, bootSource(data)]];
    if (argv.includes('--check')) {
        const stale = outputs.filter(([file, source]) => readOrNull(file) !== source).map(([file]) => file);
        if (stale.length) {
            console.error(`${stale.join(', ')} ${stale.length > 1 ? 'are' : 'is'} stale: run node scripts/game/sync-car-contract.mjs`);
            process.exit(1);
        }
        console.log(`carContract.generated.js and carBoot.generated.js are current (${data.glb.url})`);
        return;
    }
    // Both temporary files first, then the renames. A failed write leaves both modules untouched; a failure between
    // the two renames leaves them out of step, which --check and car-contract-selftest.mjs report. Leftover .tmp
    // files are removed either way.
    try {
        for (const [file, source] of outputs) {
            writeFileSync(`${file}.tmp`, source);
        }
        for (const [file, source] of outputs) {
            renameSync(`${file}.tmp`, file);
            console.log(`${file} (${Buffer.byteLength(source)} B) <- ${path} (${data.glb.bytes} B, sha256 ${data.glb.sha256})`);
        }
    } finally {
        for (const [file] of outputs) {
            rmSync(`${file}.tmp`, { force: true });
        }
    }
    console.log(`URL for the loader: ${data.glb.url}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
