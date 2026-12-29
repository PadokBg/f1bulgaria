/**
 * The shipped „Падок P26" (public/game-models/padok-car.glb) as GLTFLoader
 * gives it, in Node: meshopt decoded, without its image (Node has no DOM to
 * decode the WebP atlas), and as a CarTemplate.
 *
 *   import { loadShippedCarTemplate, parseWithoutImages } from './lib/car-template.mjs';
 *   const template = await loadShippedCarTemplate();
 *   const gltf = await parseWithoutImages(readFileSync(CAR_GLB_URL));
 *
 * parseWithoutImages resolves the glTF result `{ scene, parser: { json } }`
 * with the ORIGINAL JSON (the texture transform carModel bakes into the
 * UVs is in it; the copy GLTFLoader parses has no textures). The result is
 * also the scene itself (`gltf.scene === gltf`), so callers that read it as
 * the scene keep working.
 */

import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { prepareCarTemplate } from '../../../resources/js/game/carModel.js';

/** public/game-models/padok-car.glb */
export const CAR_GLB_URL = new URL('../../../public/game-models/padok-car.glb', import.meta.url);

/**
 * @param {Buffer} buffer A GLB
 * @returns {Promise<import('three').Object3D & {scene: import('three').Object3D, parser: {json: object}}>}
 *   The glTF scene, carrying `scene` (itself) and `parser.json` (the original JSON)
 */
export async function parseWithoutImages(buffer) {
    const jsonLength = buffer.readUInt32LE(12);
    const original = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString());
    const json = structuredClone(original);
    const binary = buffer.subarray(28 + jsonLength, 28 + jsonLength + buffer.readUInt32LE(20 + jsonLength));
    delete json.images;
    delete json.textures;
    delete json.samplers;
    for (const material of json.materials ?? []) {
        delete material.pbrMetallicRoughness?.baseColorTexture;
    }
    // EXT_texture_webp goes with the images it described.
    for (const key of ['extensionsUsed', 'extensionsRequired']) {
        if (json[key]) {
            json[key] = json[key].filter((name) => name !== 'EXT_texture_webp');
        }
    }
    let text = JSON.stringify(json);
    while (text.length % 4) text += ' ';
    const header = Buffer.alloc(20);
    const chunk = Buffer.from(text);
    const binaryHeader = Buffer.alloc(8);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(20 + chunk.length + 8 + binary.length, 8);
    header.writeUInt32LE(chunk.length, 12);
    header.writeUInt32LE(0x4e4f534a, 16);
    binaryHeader.writeUInt32LE(binary.length, 0);
    binaryHeader.writeUInt32LE(0x004e4942, 4);
    const glb = Buffer.concat([header, chunk, binaryHeader, binary]);
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await new Promise((resolve, reject) => loader.parse(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), '', resolve, reject));
    const scene = gltf.scene;
    Object.defineProperty(scene, 'scene', { value: scene, enumerable: false });
    Object.defineProperty(scene, 'parser', { value: { json: original }, enumerable: false });
    return scene;
}

/**
 * @param {URL|string} [url]
 * @returns {Promise<object>} carModel's CarTemplate (atlas null: no image in Node)
 */
export async function loadShippedCarTemplate(url = CAR_GLB_URL) {
    const template = prepareCarTemplate(await parseWithoutImages(readFileSync(url)));
    if (!template) {
        throw new Error(`padok-car.glb did not prepare as a CarTemplate (${url})`);
    }
    return template;
}
