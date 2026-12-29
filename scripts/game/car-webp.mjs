/**
 * Re-encodes the embedded PNG/JPEG textures of a GLB as WebP
 * (EXT_texture_webp) and splices them back into the SAME container. Nothing
 * else changes: the JSON keeps every node, mesh, material and accessor as it
 * was, and every other bufferView, including the EXT_meshopt_compression
 * geometry streams, is copied byte for byte (it only moves to a new offset).
 *
 * WHY not `gltf-transform webp`: the CLI decodes EXT_meshopt_compression on
 * read and writes the geometry back uncompressed, and running
 * `gltf-transform meshopt` after it reorders and re-quantizes the vertices
 * gltfpack wrote (pack.mjs proves the packed GLB deterministic byte for byte).
 *
 * Lossless: every texture the game reads as data. That is every slot but
 * colour (normal, metallicRoughness, occlusion, ...: 4:2:0 chroma would blur
 * the channels packed into them) AND the Padok P26's marks atlas - the image
 * of the material named `padok_paint` (see dataImages), a signed distance
 * field the engine samples as linear data (NoColorSpace): any lossy step
 * would move the glyph edges. Lossy q90 with sharp YUV (smartSubsample) for
 * any other colour slot.
 *
 *   npm run game:car-webp -- <source.glb> [output.glb | --out <output.glb>] [--texture <image>=<edited.png> ...]
 *
 * The output defaults to public/game-models/padok-car.glb; the P26 normally
 * goes through scripts/game/car/pack.mjs, which calls this with --out and
 * checks the atlas bytes. Images that are already WebP are left alone, so a
 * run on the shipped car never encodes a texture twice (and one that must be
 * lossless but is not stops the run). --texture swaps an edited PNG (same
 * resolution) in for image <image> and encodes just that one. After any
 * change to the shipped file run node scripts/game/sync-car-contract.mjs
 * (MODEL_URL's ?v= and the generated modules; car-glb-selftest and
 * car-contract-selftest fail until they match).
 */

import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const DEFAULT_OUTPUT = fileURLToPath(new URL('../../public/game-models/padok-car.glb', import.meta.url));

/** The P26's paint material (scripts/game/car/p26/registry.py MATERIALS): its baseColorTexture is the marks atlas. */
const PADOK_PAINT = 'padok_paint';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const WEBP = 'EXT_texture_webp';
const MESHOPT = 'EXT_meshopt_compression';

/** Texture slots that hold sRGB colour; any other slot holds data. */
const COLOR_SLOTS = new Set(['baseColorTexture', 'emissiveTexture', 'diffuseTexture', 'sheenColorTexture', 'specularColorTexture']);

const LOSSY = Object.freeze({ quality: 90, smartSubsample: true, effort: 6 });
/** In lossless mode quality is compression effort: 100 is the smallest file. */
const LOSSLESS = Object.freeze({ lossless: true, quality: 100, effort: 6 });

/** Floor for the lossy colour encode. */
const MIN_LOSSY_PSNR_DB = 36;

/** Length of the ?v= content hash in MODEL_URL (car-glb-selftest checks the same). */
const VERSION_HEX_LENGTH = 8;

/** alpha_is_used in the VP8L header after the 0x2f signature: 14 bits width-1, 14 bits height-1, this bit, 3 bits version. */
const VP8L_ALPHA_IS_USED = 1 << 28;

/**
 * @param {Buffer} glb
 * @returns {{json: object, bin: Buffer}}
 */
function parseGlb(glb) {
    if (glb.readUInt32LE(0) !== GLB_MAGIC || glb.readUInt32LE(4) !== 2) {
        throw new Error('Not a glTF 2.0 binary (.glb).');
    }
    const jsonLength = glb.readUInt32LE(12);
    if (glb.readUInt32LE(16) !== CHUNK_JSON) {
        throw new Error('The first GLB chunk is not JSON.');
    }
    const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
    const binHeader = 20 + jsonLength;
    if (binHeader + 8 > glb.length || glb.readUInt32LE(binHeader + 4) !== CHUNK_BIN) {
        throw new Error('The GLB has no BIN chunk.');
    }

    return { json, bin: glb.subarray(binHeader + 8, binHeader + 8 + glb.readUInt32LE(binHeader)) };
}

/**
 * @param {object} json
 * @param {Buffer} bin
 * @returns {Buffer}
 */
function buildGlb(json, bin) {
    const jsonChunk = padTo4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
    const binChunk = padTo4(bin, 0);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(GLB_MAGIC, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);

    return Buffer.concat([header, chunkHeader(jsonChunk.length, CHUNK_JSON), jsonChunk, chunkHeader(binChunk.length, CHUNK_BIN), binChunk]);
}

function chunkHeader(length, type) {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(length, 0);
    header.writeUInt32LE(type, 4);

    return header;
}

function padTo4(bytes, fill) {
    const padding = (4 - (bytes.length % 4)) % 4;

    return padding ? Buffer.concat([bytes, Buffer.alloc(padding, fill)]) : bytes;
}

/**
 * Every material slot that samples each texture, by texture index. Walks
 * extensions too (KHR_materials_*), so a slot named "...Texture" anywhere counts.
 *
 * @param {object} json
 * @returns {Map<number, Set<string>>}
 */
function textureSlots(json) {
    const slots = new Map();
    const visit = (value, key) => {
        if (Array.isArray(value)) {
            value.forEach((item) => visit(item, key));

            return;
        }
        if (value === null || typeof value !== 'object') {
            return;
        }
        if (key?.endsWith('Texture') && Number.isInteger(value.index)) {
            if (!slots.has(value.index)) {
                slots.set(value.index, new Set());
            }
            slots.get(value.index).add(key);
        }
        for (const [childKey, child] of Object.entries(value)) {
            visit(child, childKey);
        }
    };
    for (const material of json.materials ?? []) {
        visit(material, null);
    }

    return slots;
}

/**
 * Images the game reads as data although they sit in a colour slot: the
 * Padok P26's marks atlas, the base colour texture of the material named
 * `padok_paint` - a signed distance field per ink channel (R light, G red,
 * B dark ink), decoded with NoColorSpace; a lossy encode moves the glyph
 * edges.
 *
 * @param {object} json
 * @returns {{images: Set<number>, kinds: Map<number, string>}}
 */
function dataImages(json) {
    const images = new Set();
    const kinds = new Map();
    const paint = (json.materials ?? []).find((material) => material.name === PADOK_PAINT);
    if (!paint) {
        throw new Error(`No material "${PADOK_PAINT}" (scripts/game/car/p26/registry.py MATERIALS): the game would not load this GLB as the car.`);
    }
    const texture = json.textures?.[paint.pbrMetallicRoughness?.baseColorTexture?.index];
    const source = texture?.extensions?.[WEBP]?.source ?? texture?.source;
    if (source !== undefined) {
        images.add(source);
        kinds.set(source, 'P26 marks atlas, NoColorSpace');
    }

    return { images, kinds };
}

/**
 * Sets the lossless header's alpha_is_used hint. libwebp clears it when every
 * texel is opaque, and Chrome then decodes the image as opaque through
 * another path than an RGBA PNG (its resampling rounded texels 1 off). It is
 * only a hint: the ARGB bitstream, and so every decoded texel (alpha 255),
 * stays the same; it also keeps every lossless output byte-identical to the
 * shipped atlas, which pack.mjs's determinism check relies on.
 *
 * @param {Buffer} webp A simple-format lossless WebP, as sharp writes it without metadata
 * @returns {Buffer}
 */
function withAlphaHint(webp) {
    if (webp.toString('ascii', 12, 16) !== 'VP8L' || webp[20] !== 0x2f) {
        throw new Error('Expected a simple-format lossless WebP (RIFF, VP8L) from sharp.');
    }
    const flagged = Buffer.from(webp);
    flagged.writeUInt32LE((flagged.readUInt32LE(21) | VP8L_ALPHA_IS_USED) >>> 0, 21);

    return flagged;
}

/**
 * @param {Buffer} webp
 * @returns {boolean} Whether the image data is VP8L (lossless), in a simple or an extended (VP8X) file
 */
function isLosslessWebp(webp) {
    let offset = 12;
    while (offset + 8 <= webp.length) {
        const chunk = webp.toString('ascii', offset, offset + 4);
        if (chunk === 'VP8L' || chunk === 'VP8 ') {
            return chunk === 'VP8L';
        }
        const length = webp.readUInt32LE(offset + 4);
        offset += 8 + length + (length % 2);
    }

    return false;
}

/**
 * Every byte range of the GLB's own buffer (buffer 0): plain bufferViews and
 * the compressed streams EXT_meshopt_compression keeps there for views of its
 * fallback buffer. `holder` is the JSON object whose byteOffset/byteLength
 * describe the range.
 *
 * @param {object} json
 * @returns {{holder: object, bufferView: number, start: number, length: number}[]}
 */
function binRanges(json) {
    const ranges = [];
    (json.bufferViews ?? []).forEach((view, bufferView) => {
        if (view.buffer === 0) {
            ranges.push({ holder: view, bufferView, start: view.byteOffset ?? 0, length: view.byteLength });
        }
        const compressed = view.extensions?.[MESHOPT];
        if (compressed?.buffer === 0) {
            ranges.push({ holder: compressed, bufferView: -1, start: compressed.byteOffset ?? 0, length: compressed.byteLength });
        }
    });
    ranges.sort((a, b) => a.start - b.start);
    for (let i = 1; i < ranges.length; i++) {
        if (ranges[i].start < ranges[i - 1].start + ranges[i - 1].length) {
            throw new Error('Overlapping ranges in the BIN chunk: this script only moves disjoint bufferViews.');
        }
    }

    return ranges;
}

/**
 * @param {Buffer} a RGBA
 * @param {Buffer} b RGBA
 * @returns {{psnr: number, alphaExact: boolean}} PSNR in dB over RGB (Infinity when identical)
 */
function compareRgba(a, b) {
    let squaredError = 0;
    let alphaExact = true;
    for (let i = 0; i < a.length; i += 4) {
        for (let channel = 0; channel < 3; channel++) {
            const difference = a[i + channel] - b[i + channel];
            squaredError += difference * difference;
        }
        alphaExact &&= a[i + 3] === b[i + 3];
    }
    const meanSquaredError = squaredError / ((a.length / 4) * 3);

    return { psnr: meanSquaredError === 0 ? Infinity : 10 * Math.log10((255 * 255) / meanSquaredError), alphaExact };
}

/**
 * @param {Buffer} image
 * @returns {Promise<{data: Buffer, info: import('sharp').OutputInfo}>}
 */
function decodeRgba(image) {
    return sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

/**
 * @param {Buffer} sourceGlb
 * @param {Map<number, Buffer>} overrides Image index → edited PNG/JPEG to encode in its place
 * @returns {Promise<{glb: Buffer, report: object[]}>} The GLB with WebP textures and one row per converted image
 */
async function convertTexturesToWebp(sourceGlb, overrides) {
    const { json: sourceJson, bin } = parseGlb(sourceGlb);
    const json = structuredClone(sourceJson);
    for (const index of overrides.keys()) {
        if (!json.images?.[index]) {
            throw new Error(`--texture ${index}: the GLB has ${json.images?.length ?? 0} images.`);
        }
    }
    for (const [index, buffer] of (json.buffers ?? []).entries()) {
        if (index > 0 && buffer.uri === undefined && !buffer.extensions?.[MESHOPT]?.fallback) {
            throw new Error(`Buffer ${index} has no URI and is not a meshopt fallback: only buffer 0 lives in a GLB.`);
        }
    }

    const slotsByTexture = textureSlots(json);
    const { images: maskSources, kinds: dataKinds } = dataImages(json);
    const accessorViews = new Set((json.accessors ?? []).map((accessor) => accessor.bufferView));
    /** @type {Map<number, Buffer>} bufferView index → new bytes */
    const replacements = new Map();
    const report = [];

    for (const [imageIndex, image] of (json.images ?? []).entries()) {
        const override = overrides.get(imageIndex);
        const textures = (json.textures ?? [])
            .map((texture, textureIndex) => ({ texture, textureIndex }))
            .filter(({ texture }) => texture.source === imageIndex || texture.extensions?.[WEBP]?.source === imageIndex);
        const slots = new Set(textures.flatMap(({ textureIndex }) => [...(slotsByTexture.get(textureIndex) ?? [])]));
        const isData = maskSources.has(imageIndex) || [...slots].some((slot) => !COLOR_SLOTS.has(slot));
        const view = image.bufferView === undefined ? undefined : json.bufferViews[image.bufferView];
        const embedded = view && bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);

        if (!override && image.mimeType === 'image/webp' && isData && embedded && !isLosslessWebp(embedded)) {
            throw new Error(`Image ${imageIndex} (${image.name}) is lossy WebP but read as data: re-pack from the lossless source (node scripts/game/car/pack.mjs; public/game-models/README.txt).`);
        }
        if (!override && image.mimeType !== 'image/png' && image.mimeType !== 'image/jpeg') {
            continue;
        }
        if (!embedded) {
            throw new Error(`Image ${imageIndex} is external (${image.uri}): embed it in the GLB first.`);
        }
        if (accessorViews.has(image.bufferView)) {
            throw new Error(`Image ${imageIndex} shares bufferView ${image.bufferView} with an accessor.`);
        }
        if (textures.some(({ texture }) => texture.source !== undefined && texture.extensions?.[WEBP])) {
            throw new Error(`Image ${imageIndex}: a texture has both a WebP source and a fallback; drop the fallback first.`);
        }
        if (slots.size === 0) {
            if (override) {
                throw new Error(`--texture ${imageIndex}: no material samples that image.`);
            }
            continue;
        }
        const options = isData ? LOSSLESS : LOSSY;
        if (override) {
            // Same resolution: the paint masks and the selftest's sizes assume it.
            const [current, edited] = await Promise.all([sharp(embedded).metadata(), sharp(override).metadata()]);
            if (current.width !== edited.width || current.height !== edited.height) {
                throw new Error(`--texture ${imageIndex}: ${edited.width}x${edited.height}, the model's image is ${current.width}x${current.height}.`);
            }
        }
        const original = override ?? embedded;
        const encoded = await sharp(original).webp(options).toBuffer();
        const webp = options === LOSSLESS ? withAlphaHint(encoded) : encoded;

        const [before, after] = await Promise.all([decodeRgba(original), decodeRgba(webp)]);
        if (before.info.width !== after.info.width || before.info.height !== after.info.height) {
            throw new Error(`Image ${imageIndex} changed size in the encode.`);
        }
        // sharp keeps alpha lossless (alphaQuality 100) even in the lossy mode.
        const { psnr: quality, alphaExact } = compareRgba(before.data, after.data);
        if (!alphaExact || (isData ? quality !== Infinity : quality < MIN_LOSSY_PSNR_DB)) {
            throw new Error(`Image ${imageIndex} (${image.name}) encoded at ${quality.toFixed(2)} dB (alpha exact: ${alphaExact}).`);
        }

        replacements.set(image.bufferView, webp);
        image.mimeType = 'image/webp';
        for (const { texture } of textures) {
            // No PNG fallback: keeping one would ship both copies.
            delete texture.source;
            texture.extensions = { ...texture.extensions, [WEBP]: { source: imageIndex } };
        }
        report.push({
            image: imageIndex,
            name: image.name ?? '',
            slots: [...slots].join(','),
            size: `${before.info.width}x${before.info.height}`,
            encode: `${isData ? `lossless${maskSources.has(imageIndex) ? `, ${dataKinds.get(imageIndex)}` : ''}` : `lossy q${LOSSY.quality} sharp-yuv`}${override ? ', edited' : ''}`,
            before: embedded.length,
            after: webp.length,
            psnr: quality,
        });
    }

    if (replacements.size === 0) {
        return { glb: sourceGlb, report };
    }

    // Re-pack buffer 0 in the original order. Each range starts 4-aligned,
    // which covers every accessor component size (glTF 3.6.2.4).
    const parts = [];
    let cursor = 0;
    const moved = [];
    for (const range of binRanges(json)) {
        const bytes = replacements.get(range.bufferView) ?? bin.subarray(range.start, range.start + range.length);
        const offset = Math.ceil(cursor / 4) * 4;
        if (offset > cursor) {
            parts.push(Buffer.alloc(offset - cursor));
        }
        if (offset > 0 || range.holder.byteOffset !== undefined) {
            range.holder.byteOffset = offset;
        }
        range.holder.byteLength = bytes.length;
        parts.push(bytes);
        cursor = offset + bytes.length;
        moved.push({ ...range, offset, replaced: replacements.has(range.bufferView) });
    }
    json.buffers[0].byteLength = cursor;
    json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), WEBP])].sort();
    json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), WEBP])].sort();

    const glb = buildGlb(json, Buffer.concat(parts));
    assertOnlyTexturesChanged(sourceJson, bin, glb, moved);

    return { glb, report };
}

/**
 * The output against the source: every range that was not a replaced image
 * has the same bytes, and the JSON differs only where WebP needs it.
 *
 * @param {object} sourceJson
 * @param {Buffer} sourceBin
 * @param {Buffer} glb
 * @param {{start: number, length: number, offset: number, replaced: boolean}[]} moved
 */
function assertOnlyTexturesChanged(sourceJson, sourceBin, glb, moved) {
    const { json, bin } = parseGlb(glb);
    for (const range of moved.filter(({ replaced }) => !replaced)) {
        const before = sourceBin.subarray(range.start, range.start + range.length);
        const after = bin.subarray(range.offset, range.offset + range.length);
        if (!before.equals(after)) {
            throw new Error(`BIN range at ${range.start} did not survive the re-pack.`);
        }
    }
    const withoutOffsets = (views) =>
        JSON.stringify(
            views.map(({ byteOffset, extensions, ...view }) => ({
                ...view,
                meshopt: extensions?.[MESHOPT] ? { ...extensions[MESHOPT], byteOffset: undefined } : undefined,
            })),
        );
    const sameKeys = ['asset', 'scene', 'scenes', 'nodes', 'meshes', 'materials', 'accessors', 'samplers', 'skins', 'animations', 'cameras', 'extensions', 'extras'];
    for (const key of sameKeys) {
        if (JSON.stringify(json[key]) !== JSON.stringify(sourceJson[key])) {
            throw new Error(`"${key}" changed in the JSON.`);
        }
    }
    const imageViews = new Set((sourceJson.images ?? []).map((image) => image.bufferView));
    const keep = (views) => views.filter((_, index) => !imageViews.has(index));
    if (withoutOffsets(keep(json.bufferViews)) !== withoutOffsets(keep(sourceJson.bufferViews))) {
        throw new Error('A non-image bufferView changed beyond its offset.');
    }
    if (!json.extensionsRequired.includes(MESHOPT) && sourceJson.extensionsRequired?.includes(MESHOPT)) {
        throw new Error(`${MESHOPT} was dropped.`);
    }
}

/**
 * @param {Buffer} glb
 * @returns {string} The ?v= value for MODEL_URL
 */
function modelVersion(glb) {
    return createHash('sha256').update(glb).digest('hex').slice(0, VERSION_HEX_LENGTH);
}

/**
 * @param {string[]} args
 * @returns {{source?: string, output: string, overrides: Map<number, Buffer>}|null} null on a malformed --texture
 */
function parseArgs(args) {
    const positional = [];
    const overrides = new Map();
    let out = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out') {
            out = args[++i] ?? null;
            if (!out) {
                return null;
            }
            continue;
        }
        if (args[i] !== '--texture') {
            positional.push(args[i]);
            continue;
        }
        const match = /^(\d+)=(.+)$/.exec(args[++i] ?? '');
        if (!match) {
            return null;
        }
        overrides.set(Number(match[1]), readFileSync(match[2]));
    }

    return { source: positional[0], output: out ?? positional[1] ?? DEFAULT_OUTPUT, overrides };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args?.source) {
        console.error('Usage: npm run game:car-webp -- <source.glb> [output.glb | --out <output.glb>] [--texture <image>=<edited.png> ...]');
        process.exit(2);
    }
    const { source, output, overrides } = args;
    const sourceGlb = readFileSync(source);
    const { glb, report } = await convertTexturesToWebp(sourceGlb, overrides);
    if (report.length === 0) {
        console.log('No PNG/JPEG textures to convert; nothing written.');

        return;
    }

    const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;
    for (const row of report) {
        console.log(
            `#${row.image} ${row.size} ${row.slots} (${row.encode}): ${kb(row.before)} -> ${kb(row.after)}, ` +
                `PSNR ${Number.isFinite(row.psnr) ? `${row.psnr.toFixed(2)} dB` : 'exact'}`,
        );
    }
    // Write next to the target and rename, so a failed run never leaves a half-written GLB.
    const temporary = `${output}.tmp`;
    writeFileSync(temporary, glb);
    renameSync(temporary, output);
    console.log(`${source} (${sourceGlb.length} B) -> ${output} (${glb.length} B)`);
    console.log(`?v=${modelVersion(glb)}: run node scripts/game/sync-car-contract.mjs (MODEL_URL and the generated modules)`);
}

await main();
