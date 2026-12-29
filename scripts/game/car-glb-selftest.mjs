/**
 * The shipped „Падок P26" file as a download and as the engine reads it
 * (car wave 4, LOADER): public/game-models/padok-car.glb is there and the
 * unlicensed car.glb is not; MODEL_URL is the boot module's URL and its ?v=
 * is the file's content hash; the marks atlas is lossless WebP 2048 × 512 on
 * padok_paint and its decoded ink lies inside the mark islands; the UV bake
 * (errata E28: padok_paint's KHR_texture_transform baked into the UVs)
 * lands every mark and number face in its island; the mirror glass keeps its
 * plain 0–1 UVs (E27); without a decodable atlas the car still prepares,
 * with the marks off. W5.7: the page's own download, handed in as
 * loadCarTemplate({ bufferPromise }), builds the template the URL route
 * builds from the same bytes; a failed or bad buffer falls back to the URL,
 * and a car that fails both ways still reports 'load' (car_model_fallback).
 *
 *   node scripts/game/car-glb-selftest.mjs
 *
 * After a repack: node scripts/game/sync-car-contract.mjs (MODEL_URL and the
 * generated modules), then this and car-contract-selftest.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PADOK_CAR_BOOT } from '../../resources/js/game/carBoot.generated.js';
import {
    MODEL_TARGET_LENGTH,
    MODEL_URL,
    carMaterialState,
    carTemplateFailure,
    createCarMaterials,
    discardCarTemplate,
    loadCarTemplate,
    templateResources,
} from '../../resources/js/game/carModel.js';
import { CAR_GLB_URL, loadShippedCarTemplate } from './lib/car-template.mjs';

/** spec 3.5 / design budgets.glb_bytes_max */
const SIZE_BUDGET_BYTES = 1_300_000;
/** The marks atlas (spec 4.4). */
const ATLAS_SIZE = [2048, 512];
/** A mark vertex may sit this far outside its island (atlas px): gltfpack -vt 14 leaves < 0.06 px (E25). */
const ISLAND_SLACK_PX = 0.5;

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

async function checkAsync(name, test) {
    await test();
    checks++;
    console.log(`✓ ${name}`);
}

const glb = readFileSync(CAR_GLB_URL);
const jsonLength = glb.readUInt32LE(12);
const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
const bin = glb.subarray(28 + jsonLength, 28 + jsonLength + glb.readUInt32LE(20 + jsonLength));
const sha256 = createHash('sha256').update(glb).digest('hex');

check('padok-car.glb ships and car.glb is gone (wave 4: the unlicensed model never loads again)', () => {
    assert.ok(existsSync(CAR_GLB_URL));
    assert.equal(existsSync(new URL('../../public/game-models/car.glb', import.meta.url)), false, 'public/game-models/car.glb must be deleted');
});

check(`padok-car.glb fits the download budget (${glb.length} B ≤ ${SIZE_BUDGET_BYTES} B)`, () => {
    assert.ok(glb.length <= SIZE_BUDGET_BYTES);
});

check(`MODEL_URL is the boot module's URL, whose ?v= is the file's content hash (${MODEL_URL})`, () => {
    assert.equal(MODEL_URL, PADOK_CAR_BOOT.url);
    assert.equal(MODEL_URL, `/game-models/padok-car.glb?v=${sha256.slice(0, 8)}`, 'padok-car.glb changed: run node scripts/game/sync-car-contract.mjs');
    assert.equal(PADOK_CAR_BOOT.sha256, sha256);
    assert.equal(PADOK_CAR_BOOT.bytes, glb.length, 'the progress estimate (FALLBACK_BYTES) is the file size');
    const carModel = readFileSync(new URL('../../resources/js/game/carModel.js', import.meta.url), 'utf8');
    assert.match(carModel, /\nimport \{ PADOK_CAR_BOOT \} from '\.\/carBoot\.generated\.js';\n/);
    assert.match(carModel, /\nexport const MODEL_URL = PADOK_CAR_BOOT\.url;\n/);
    assert.doesNotMatch(carModel, /carContract\.generated/, 'the 28.8 KB contract module stays out of the game chunk (plan F1)');
});

check('geometry keeps EXT_meshopt_compression and KHR_mesh_quantization; the atlas requires EXT_texture_webp', () => {
    for (const extension of ['EXT_meshopt_compression', 'KHR_mesh_quantization', 'EXT_texture_webp']) {
        assert.ok(json.extensionsRequired?.includes(extension), `${extension} is not required.`);
    }
    assert.ok(json.extensionsUsed?.includes('KHR_texture_transform'), 'gltfpack wrote the UV dequantization as KHR_texture_transform (E25)');
});

/**
 * Width and height from a WebP's first chunk (simple lossy, lossless or extended).
 *
 * @param {Buffer} webp
 * @returns {[number, number]}
 */
function webpSize(webp) {
    assert.equal(webp.toString('ascii', 0, 4), 'RIFF');
    assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
    const chunk = webp.toString('ascii', 12, 16);
    if (chunk === 'VP8L') {
        const bits = webp.readUInt32LE(21);
        return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
    }
    if (chunk === 'VP8 ') {
        return [webp.readUInt16LE(26) & 0x3fff, webp.readUInt16LE(28) & 0x3fff];
    }
    assert.equal(chunk, 'VP8X', `Unknown WebP chunk "${chunk}".`);
    return [webp.readUIntLE(24, 3) + 1, webp.readUIntLE(27, 3) + 1];
}

const paintMaterial = json.materials.find((material) => material.name === 'padok_paint');
const atlasTexture = json.textures[paintMaterial.pbrMetallicRoughness.baseColorTexture.index];
const atlasImage = json.images[atlasTexture.extensions.EXT_texture_webp.source];
const atlasView = json.bufferViews[atlasImage.bufferView];
const atlasBytes = bin.subarray(atlasView.byteOffset ?? 0, (atlasView.byteOffset ?? 0) + atlasView.byteLength);

check('the marks atlas is the one image: lossless WebP (VP8L) 2048 × 512 on padok_paint, no PNG fallback', () => {
    assert.equal(json.images.length, 1);
    assert.equal(atlasImage.mimeType, 'image/webp');
    assert.equal(atlasTexture.source, undefined, 'a PNG fallback would ship the atlas twice');
    assert.equal(atlasBytes.toString('ascii', 12, 16), 'VP8L', 'a lossy encode moves the SDF glyph edges: re-run scripts/game/car/pack.mjs');
    assert.deepEqual(webpSize(atlasBytes), ATLAS_SIZE);
});

const template = await loadShippedCarTemplate();
const padok = template.padok;
const islands = Object.entries(padok.marks.islands);
const { data: atlasPixels, info: atlasInfo } = await sharp(atlasBytes).raw().toBuffer({ resolveWithObject: true });

check(`the decoded atlas: every ink texel (> 127 in R, G or B) lies inside a mark island, and every island has ink`, () => {
    assert.deepEqual([atlasInfo.width, atlasInfo.height], ATLAS_SIZE);
    const inked = new Map(islands.map(([name]) => [name, 0]));
    let stray = 0;
    for (let y = 0; y < atlasInfo.height; y++) {
        for (let x = 0; x < atlasInfo.width; x++) {
            const at = (y * atlasInfo.width + x) * atlasInfo.channels;
            if (Math.max(atlasPixels[at], atlasPixels[at + 1], atlasPixels[at + 2]) <= 127) {
                continue;
            }
            const island = islands.find(([, { rect }]) => x >= rect[0] && x < rect[0] + rect[2] && y >= rect[1] && y < rect[1] + rect[3]);
            if (island) {
                inked.set(island[0], inked.get(island[0]) + 1);
            } else {
                stray++;
            }
        }
    }
    assert.equal(stray, 0, `${stray} ink texels outside the islands`);
    for (const [name, count] of inked) {
        assert.ok(count > 100, `${name}: ${count} ink texels`);
    }
});

check('numbers.islands are the number islands of marks.islands, normalised with v from the top', () => {
    for (const [name, rect] of Object.entries(padok.numbers.islands)) {
        const island = padok.marks.islands[name].rect;
        const expected = [island[0] / ATLAS_SIZE[0], island[1] / ATLAS_SIZE[1], (island[0] + island[2]) / ATLAS_SIZE[0], (island[1] + island[3]) / ATLAS_SIZE[1]];
        rect.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-5, `${name}[${i}] ${value} vs ${expected[i]}`));
    }
});

check(`E28: the template baked padok_paint's texture transform into the paint UVs (${JSON.stringify(template.uvTransform)})`, () => {
    const transform = paintMaterial.pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
    assert.deepEqual(template.uvTransform.offset, transform.offset ?? [0, 0]);
    assert.deepEqual(template.uvTransform.scale, transform.scale ?? [1, 1]);
    assert.equal(template.uvTransform.rotation, transform.rotation ?? 0);
    for (const geometry of [template.geometries.lod0.body, template.geometries.lod0.halo, template.geometries.lod1.body, template.geometries.lod2.body]) {
        const uv = geometry.getAttribute('uv');
        assert.ok(uv.array instanceof Float32Array && !uv.normalized, `${geometry.userData.padokNode}: Float32 UVs`);
    }
});

/**
 * Faces of `flag` on a LOD's body whose baked UVs leave that LOD's islands carrying that flag (step 7 W2.5: the
 * LOD1 body has islands of its own, extras marks.islands[*].lod).
 *
 * @param {number} flag
 * @param {number} [level]
 * @returns {{faces: number, outside: number, perIsland: Map<string, number>}}
 */
function facesInIslands(flag, level = 0) {
    const body = template.geometries[`lod${level}`].body;
    const uv = body.getAttribute('uv');
    const data = body.getAttribute('aPadok');
    const index = body.index.array;
    const own = islands.filter(([, island]) => island.flag === flag && (island.lod ?? 0) === level);
    const perIsland = new Map(own.map(([name]) => [name, 0]));
    let faces = 0;
    let outside = 0;
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t];
        if (Math.round(data.getComponent(a, 1) * 4) !== flag) {
            continue;
        }
        faces++;
        const corners = [index[t], index[t + 1], index[t + 2]].map((v) => [uv.getX(v) * ATLAS_SIZE[0], uv.getY(v) * ATLAS_SIZE[1]]);
        const island = own.find(([, { rect }]) =>
            corners.every(([x, y]) => x >= rect[0] - ISLAND_SLACK_PX && x <= rect[0] + rect[2] + ISLAND_SLACK_PX && y >= rect[1] - ISLAND_SLACK_PX && y <= rect[1] + rect[3] + ISLAND_SLACK_PX),
        );
        if (island) {
            perIsland.set(island[0], perIsland.get(island[0]) + 1);
        } else {
            outside++;
        }
    }
    return { faces, outside, perIsland };
}

for (const [flag, label] of [[padok.finishFlags.marks, 'marks'], [padok.finishFlags.number, 'number / code']]) {
    const { faces, outside, perIsland } = facesInIslands(flag);
    check(`every ${label} face (flag ${flag}, ${faces} on LOD0) lands in one of its islands through the baked UVs (${[...perIsland].map(([n, c]) => `${n} ${c}`).join(', ')})`, () => {
        assert.ok(faces > 0);
        assert.equal(outside, 0, `${outside} faces outside their islands: the texture transform is not baked as E28 says`);
        for (const [name, count] of perIsland) {
            assert.ok(count > 0, `${name}: no face`);
        }
    });
}

// Step 7 W2.5 (cars-02 / P4): the phone player's LOD1 body carries the two Padok wordmarks through its own islands.
{
    const { faces, outside, perIsland } = facesInIslands(padok.finishFlags.marks, 1);
    check(`every LOD1 marks face (flag ${padok.finishFlags.marks}, ${faces}) lands in a LOD1 island (${[...perIsland].map(([n, c]) => `${n} ${c}`).join(', ')})`, () => {
        assert.ok(faces > 0);
        assert.equal(outside, 0, `${outside} LOD1 faces outside the LOD1 islands`);
        assert.deepEqual([...perIsland.keys()].sort(), ['wordmark_engine_cover_lod1', 'wordmark_flank_lod1']);
        for (const [name, count] of perIsland) {
            assert.ok(count > 0, `${name}: no face`);
        }
    });
}

check('the decoded atlas has ink under the mark faces: the baked UVs and the atlas agree', () => {
    const body = template.geometries.lod0.body;
    const uv = body.getAttribute('uv');
    const data = body.getAttribute('aPadok');
    let inked = 0;
    let marked = 0;
    for (let v = 0; v < uv.count; v++) {
        if (Math.round(data.getComponent(v, 1) * 4) !== padok.finishFlags.marks) {
            continue;
        }
        marked++;
        const x = Math.min(ATLAS_SIZE[0] - 1, Math.max(0, Math.floor(uv.getX(v) * ATLAS_SIZE[0])));
        const y = Math.min(ATLAS_SIZE[1] - 1, Math.max(0, Math.floor(uv.getY(v) * ATLAS_SIZE[1])));
        const at = (y * ATLAS_SIZE[0] + x) * atlasInfo.channels;
        if (Math.max(atlasPixels[at], atlasPixels[at + 1], atlasPixels[at + 2]) > 127) {
            inked++;
        }
    }
    assert.ok(marked > 0 && inked > marked * 0.1, `${inked} of ${marked} mark vertices sample ink`);
});

check('E27: mirror_glass keeps plain Float32 UVs spanning 0–1 (nothing to rescale); the textureless nodes carry none', () => {
    const uv = template.geometries.lod0.mirror_glass.getAttribute('uv');
    assert.ok(uv.array instanceof Float32Array);
    let min = Infinity;
    let max = -Infinity;
    for (const value of uv.array) {
        min = Math.min(min, value);
        max = Math.max(max, value);
    }
    assert.ok(Math.abs(min) < 1e-4 && Math.abs(max - 1) < 1e-4, `${min}..${max}`);
    for (const geometry of [template.geometries.lod0.cockpit_bead, template.geometries.lod0.headrest, template.geometries.lod0.lights, template.geometries.tyres.lod0.fl]) {
        assert.equal(geometry.getAttribute('uv'), undefined, geometry.userData.padokNode);
    }
});

check(`the template is at game scale with no rescale: LOD0 ${(template.bounds.max.z - template.bounds.min.z).toFixed(4)} m long on y 0`, () => {
    assert.ok(Math.abs(template.bounds.max.z - template.bounds.min.z - MODEL_TARGET_LENGTH) <= 0.01);
    assert.ok(Math.abs(template.bounds.min.y) <= 0.005);
});

check('without a decodable atlas (Node; a browser without WebP) the car still prepares and its marks go off', () => {
    assert.equal(template.atlas, null);
    const materials = createCarMaterials(template, { marks: true, numberTexture: template.atlas });
    const uniforms = carMaterialState(materials.paint).uniforms;
    assert.equal(uniforms.uMarksOn.value, 0);
    assert.equal(uniforms.uNumberOn.value, 0);
    for (const material of materials.all) {
        material.dispose();
    }
});

// ── W5.7: the page's download, handed to loadCarTemplate({ bufferPromise }) ──
// Node cannot decode the WebP atlas, so both routes read one image-less copy of the shipped file, and the buffer
// route must build what the URL route builds from the same bytes. lib's template is no reference here: it bakes
// the ORIGINAL JSON's texture transform, which a parse through the loader cannot see.

/**
 * @param {number} length
 * @param {number} type
 * @returns {Buffer}
 */
function chunkHeader(length, type) {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(length, 0);
    header.writeUInt32LE(type, 4);
    return header;
}

/**
 * A GLB in an ArrayBuffer of its own, as fetch's arrayBuffer() hands it over: the JSON chunk, then the BIN chunk.
 *
 * @param {object} gltf
 * @param {Buffer|null} [binary]
 * @returns {ArrayBuffer}
 */
function glbBuffer(gltf, binary = null) {
    const text = Buffer.from(JSON.stringify(gltf));
    const chunks = [chunkHeader(text.length + ((4 - (text.length % 4)) % 4), 0x4e4f534a), text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)];
    if (binary) {
        chunks.push(chunkHeader(binary.length + ((4 - (binary.length % 4)) % 4), 0x004e4942), binary, Buffer.alloc((4 - (binary.length % 4)) % 4));
    }
    const body = Buffer.concat(chunks);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + body.length, 8);
    const file = Buffer.concat([header, body]);
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}

// The shipped JSON without its image, as lib/car-template.mjs strips it.
const imagelessJson = structuredClone(json);
delete imagelessJson.images;
delete imagelessJson.textures;
delete imagelessJson.samplers;
for (const material of imagelessJson.materials ?? []) {
    delete material.pbrMetallicRoughness?.baseColorTexture;
}
for (const key of ['extensionsUsed', 'extensionsRequired']) {
    if (imagelessJson[key]) {
        imagelessJson[key] = imagelessJson[key].filter((name) => name !== 'EXT_texture_webp');
    }
}
/** A fresh download each call. */
const imageless = () => glbBuffer(imagelessJson, bin);

/**
 * SHA-1 over everything a CarTemplate hands the GPU (each geometry's attributes and index, as bytes) and its plain
 * fields. The atlas is null in Node on both routes.
 *
 * @param {object} carTemplate
 * @returns {string}
 */
function templateDigest(carTemplate) {
    const hash = createHash('sha1');
    const bytes = (array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (const resource of templateResources(carTemplate)) {
        if (!resource.isBufferGeometry) {
            hash.update(`texture ${resource.name}\n`);
            continue;
        }
        hash.update(`geometry ${resource.userData.padokNode} ${resource.userData.padokKind}\n`);
        for (const [name, attribute] of Object.entries(resource.attributes)) {
            hash.update(`${name} ${attribute.itemSize} ${attribute.normalized} ${attribute.array.constructor.name}\n`);
            hash.update(bytes(attribute.array));
        }
        if (resource.index) {
            hash.update(`index ${resource.index.array.constructor.name}\n`);
            hash.update(bytes(resource.index.array));
        }
    }
    hash.update(JSON.stringify({
        contract: carTemplate.contract,
        padok: carTemplate.padok,
        wheels: carTemplate.wheels,
        axles: carTemplate.axles,
        tyreWidth: carTemplate.tyreWidth,
        bounds: [carTemplate.bounds.min.toArray(), carTemplate.bounds.max.toArray()],
        lightCentroids: [...carTemplate.lightCentroids],
        numberIslandSlots: carTemplate.numberIslandSlots,
        uvTransform: carTemplate.uvTransform,
        atlas: carTemplate.atlas,
    }));
    return hash.digest('hex');
}

const { attachCarModel, buildCar } = await import('../../resources/js/game/car.js');

// Spy on the parse (parseAsync calls it) and stand in for the request: 'ok' serves the image-less copy through the
// real parse, 'fail' is a failed request. Each case starts with a cold page cache.
const loads = [];
const parses = [];
let urlRoute = 'ok';
const originalLoad = GLTFLoader.prototype.load;
const originalParse = GLTFLoader.prototype.parse;
GLTFLoader.prototype.parse = function (data, path, onLoad, onError) {
    parses.push({ data, path });
    return originalParse.call(this, data, path, onLoad, onError);
};
GLTFLoader.prototype.load = function (url, onLoad, _onProgress, onError) {
    loads.push(url);
    if (urlRoute === 'fail') {
        queueMicrotask(() => onError(new Error('stubbed: the request failed')));
        return;
    }
    this.parse(imageless(), THREE.LoaderUtils.extractUrlBase(url), onLoad, onError);
};
const reset = (route) => {
    loads.length = 0;
    parses.length = 0;
    urlRoute = route;
};
const nextMacrotask = () => new Promise((resolve) => setTimeout(resolve, 0));
const pageDownloadFailed = () => Promise.reject(new Error('stubbed: the page download failed'));

try {
    await checkAsync('W5.7 B1: the page\'s buffer parses into the template, from /game-models/ as load() would: no request, no failure', async () => {
        reset('ok');
        const buffer = imageless();
        const progress = [];
        const template = await loadCarTemplate({ bufferPromise: Promise.resolve(buffer), onProgress: (fraction) => progress.push(fraction) });
        assert.equal(template?.contract, 1);
        assert.equal(loads.length, 0, 'the page downloaded the file: no request of MODEL_URL');
        assert.equal(parses.length, 1);
        assert.equal(parses[0].data, buffer, 'the page\'s own buffer is parsed');
        assert.equal(parses[0].path, '/game-models/');
        assert.equal(carTemplateFailure(), null);
        assert.deepEqual(progress, [1]);
        discardCarTemplate(template);
    });

    await checkAsync('W5.7 B2: a failed page download falls back to one request of MODEL_URL, which rescues the car silently', async () => {
        reset('ok');
        const template = await loadCarTemplate({ bufferPromise: pageDownloadFailed() });
        assert.equal(template?.contract, 1);
        assert.deepEqual(loads, [MODEL_URL]);
        assert.equal(parses.length, 1, 'only the fallback\'s parse');
        assert.equal(carTemplateFailure(), null, 'no car_model_fallback for a rescued car');
        discardCarTemplate(template);
    });

    const htmlPage = new TextEncoder().encode('<!DOCTYPE html><html lang="bg"><head><title>404</title></head><body>Not Found</body></html>').slice().buffer;
    const noise = new Uint8Array(4096);
    let seed = 0x2545f491;
    for (let i = 0; i < noise.length; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        noise[i] = seed & 0xff;
    }
    for (const [label, bad] of [['an HTML 404 page', htmlPage], ['a GLB cut at 1,000 B', imageless().slice(0, 1000)], ['4 KB of noise', noise.buffer]]) {
        await checkAsync(`W5.7 B3: ${label} fails its parse and the car comes from one request of MODEL_URL`, async () => {
            reset('ok');
            const template = await loadCarTemplate({ bufferPromise: Promise.resolve(bad) });
            assert.equal(template?.contract, 1);
            assert.deepEqual(loads, [MODEL_URL]);
            assert.equal(parses.length, 2);
            assert.equal(parses[0].data, bad, 'the bad bytes were tried first');
            assert.equal(carTemplateFailure(), null);
            discardCarTemplate(template);
        });
    }

    for (const [label, value] of [['undefined', undefined], ['a Uint8Array view', new Uint8Array(imageless())]]) {
        await checkAsync(`W5.7 B4: a buffer promise that resolves ${label} is not parsed; the car comes from one request of MODEL_URL`, async () => {
            reset('ok');
            const template = await loadCarTemplate({ bufferPromise: Promise.resolve(value) });
            assert.equal(template?.contract, 1);
            assert.deepEqual(loads, [MODEL_URL]);
            assert.equal(parses.length, 1, 'only the fallback\'s parse');
            assert.notEqual(parses[0].data, value);
            assert.ok(parses[0].data instanceof ArrayBuffer);
            discardCarTemplate(template);
        });
    }

    await checkAsync('W5.7 B5: buffer and request both failed: null and \'load\', and attachCarModel still says failure \'load\' (the car_model_fallback beacon\'s glb_load)', async () => {
        reset('fail');
        assert.equal(await loadCarTemplate({ bufferPromise: pageDownloadFailed() }), null);
        assert.equal(carTemplateFailure(), 'load');
        assert.deepEqual(loads, [MODEL_URL], 'the fallback was tried');
        reset('fail');
        const rig = buildCar();
        try {
            assert.deepEqual(await attachCarModel(rig, () => false), { attached: false, failure: 'load' });
            assert.equal(rig.model, null, 'the procedural car stays');
        } finally {
            rig.dispose?.();
        }
    });

    await checkAsync('W5.7 B6: a buffer that parses but carries no padok contract resolves null with \'contract\', and the same URL is not requested again', async () => {
        reset('ok');
        const bare = glbBuffer({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 });
        assert.equal(await loadCarTemplate({ bufferPromise: Promise.resolve(bare) }), null);
        assert.equal(carTemplateFailure(), 'contract');
        assert.equal(loads.length, 0);
        assert.equal(parses.length, 1);
    });

    await checkAsync('W5.7 B7: with the template cached, a page buffer is ignored, and its rejection is handled', async () => {
        reset('ok');
        const cached = await loadCarTemplate({ bufferPromise: Promise.resolve(imageless()) });
        assert.equal(cached?.contract, 1);
        reset('ok');
        const unhandled = [];
        const onUnhandled = (reason) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            Promise.reject(new Error('control: nobody handles this one'));
            await nextMacrotask();
            assert.equal(unhandled.length, 1, 'the detector reports a rejection nobody handles');
            assert.equal(await loadCarTemplate({ bufferPromise: pageDownloadFailed() }), cached);
            await nextMacrotask();
            assert.equal(unhandled.length, 1, 'the ignored buffer\'s rejection was handled');
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
        assert.equal(loads.length + parses.length, 0, 'no parse, no request');
        discardCarTemplate(cached);
    });

    await checkAsync('W5.7 B8: the bare progress listener (car.js, the older form) still gets 1, on a cold request and from the cache', async () => {
        reset('ok');
        const cold = [];
        const template = await loadCarTemplate((fraction) => cold.push(fraction));
        assert.equal(template?.contract, 1);
        assert.deepEqual(cold, [1]);
        assert.deepEqual(loads, [MODEL_URL]);
        const warm = [];
        assert.equal(await loadCarTemplate((fraction) => warm.push(fraction)), template);
        assert.deepEqual(warm, [1]);
        discardCarTemplate(template);
    });

    reset('ok');
    const viaBuffer = await loadCarTemplate({ bufferPromise: Promise.resolve(imageless()) });
    discardCarTemplate(viaBuffer);
    const viaUrl = await loadCarTemplate();
    discardCarTemplate(viaUrl);
    const [bufferDigest, urlDigest] = [templateDigest(viaBuffer), templateDigest(viaUrl)];
    // The control: one moved vertex changes the digest, so equal digests mean equal geometry bytes.
    const position = viaUrl.geometries.lod0.body.getAttribute('position').array;
    const saved = position[0];
    position[0] = saved + 1;
    const movedDigest = templateDigest(viaUrl);
    position[0] = saved;
    check(`W5.7 B9: the buffer route builds the URL route's template from the same bytes (SHA-1 ${bufferDigest} = ${urlDigest})`, () => {
        assert.ok(viaBuffer && viaUrl && viaBuffer !== viaUrl, 'two loads, two templates');
        assert.deepEqual(loads, [MODEL_URL], 'the second load requested the file');
        assert.notEqual(movedDigest, urlDigest, 'the digest reads the geometry bytes');
        assert.equal(templateDigest(viaUrl), urlDigest);
        assert.equal(bufferDigest, urlDigest);
    });
} finally {
    GLTFLoader.prototype.load = originalLoad;
    GLTFLoader.prototype.parse = originalParse;
}

console.log(`\ncar glb: ${checks} checks passed.`);
