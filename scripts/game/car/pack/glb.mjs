// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Minimal GLB container helpers for the P26 packer, sync-car-contract and the
 * contract selftest: split / join the JSON and BIN chunks, read a plain
 * (uncompressed) accessor, append a bufferView. No three.js, no images.
 */

export const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

const COMPONENT = {
    5120: { array: Int8Array, size: 1, max: 127 },
    5121: { array: Uint8Array, size: 1, max: 255 },
    5122: { array: Int16Array, size: 2, max: 32767 },
    5123: { array: Uint16Array, size: 2, max: 65535 },
    5125: { array: Uint32Array, size: 4, max: 4294967295 },
    5126: { array: Float32Array, size: 4, max: 1 },
};
const ITEM_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/**
 * @param {Buffer} glb
 * @returns {{json: object, bin: Buffer}}
 */
export function parseGlb(glb) {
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
        return { json, bin: Buffer.alloc(0) };
    }

    return { json, bin: glb.subarray(binHeader + 8, binHeader + 8 + glb.readUInt32LE(binHeader)) };
}

function padTo4(bytes, fill) {
    const padding = (4 - (bytes.length % 4)) % 4;

    return padding ? Buffer.concat([bytes, Buffer.alloc(padding, fill)]) : bytes;
}

function chunkHeader(length, type) {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(length, 0);
    header.writeUInt32LE(type, 4);

    return header;
}

/**
 * @param {object} json
 * @param {Buffer} bin
 * @returns {Buffer}
 */
export function buildGlb(json, bin) {
    const jsonChunk = padTo4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
    const binChunk = padTo4(bin, 0);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(GLB_MAGIC, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);

    return Buffer.concat([header, chunkHeader(jsonChunk.length, CHUNK_JSON), jsonChunk, chunkHeader(binChunk.length, CHUNK_BIN), binChunk]);
}

/**
 * A plain accessor as numbers (normalized integers mapped to [0, 1] / [-1, 1]). Throws on a meshopt-compressed view:
 * those go through three.js' MeshoptDecoder (the contract selftest).
 *
 * @param {object} json
 * @param {Buffer} bin
 * @param {number} index
 * @returns {{values: Float64Array, count: number, itemSize: number}}
 */
export function readAccessor(json, bin, index) {
    const accessor = json.accessors[index];
    const view = json.bufferViews[accessor.bufferView];
    if (view.extensions?.EXT_meshopt_compression || view.extensions?.KHR_meshopt_compression) {
        throw new Error(`accessor ${index} is meshopt-compressed`);
    }
    const kind = COMPONENT[accessor.componentType];
    const itemSize = ITEM_SIZE[accessor.type];
    const stride = view.byteStride ?? kind.size * itemSize;
    const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const values = new Float64Array(accessor.count * itemSize);
    const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const read = {
        5120: (o) => data.getInt8(o),
        5121: (o) => data.getUint8(o),
        5122: (o) => data.getInt16(o, true),
        5123: (o) => data.getUint16(o, true),
        5125: (o) => data.getUint32(o, true),
        5126: (o) => data.getFloat32(o, true),
    }[accessor.componentType];
    for (let i = 0; i < accessor.count; i++) {
        for (let k = 0; k < itemSize; k++) {
            let v = read(base + i * stride + k * kind.size);
            if (accessor.normalized) {
                v = accessor.componentType === 5120 || accessor.componentType === 5122 ? Math.max(v / kind.max, -1) : v / kind.max;
            }
            values[i * itemSize + k] = v;
        }
    }

    return { values, count: accessor.count, itemSize };
}

/**
 * A mesh's triangles as a flat, non-indexed position array (node transforms NOT applied: the P26 export is
 * identity-transformed, spec 3.1).
 *
 * @param {object} json
 * @param {Buffer} bin
 * @param {number} meshIndex
 * @returns {Float32Array}
 */
export function meshTriangles(json, bin, meshIndex) {
    const out = [];
    for (const primitive of json.meshes[meshIndex].primitives) {
        const position = readAccessor(json, bin, primitive.attributes.POSITION).values;
        const index = primitive.indices === undefined ? null : readAccessor(json, bin, primitive.indices).values;
        const count = index ? index.length : position.length / 3;
        for (let i = 0; i < count; i++) {
            const v = index ? index[i] : i;
            out.push(position[v * 3], position[v * 3 + 1], position[v * 3 + 2]);
        }
    }

    return Float32Array.from(out);
}

/**
 * Appends `bytes` to the BIN chunk (4-aligned) as a new bufferView of buffer 0.
 *
 * @param {object} json
 * @param {Buffer} bin
 * @param {Buffer} bytes
 * @returns {{bin: Buffer, view: number}}
 */
export function appendBufferView(json, bin, bytes) {
    const offset = Math.ceil(bin.length / 4) * 4;
    const out = Buffer.concat([bin, Buffer.alloc(offset - bin.length), bytes]);
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    json.buffers[0].byteLength = out.length;

    return { bin: out, view: json.bufferViews.length - 1 };
}

/**
 * @param {object} json
 * @param {string} name
 * @returns {number} node index (throws when absent)
 */
export function nodeIndex(json, name) {
    const index = json.nodes.findIndex((node) => node.name === name);
    if (index < 0) {
        throw new Error(`no node "${name}" in the GLB`);
    }

    return index;
}
