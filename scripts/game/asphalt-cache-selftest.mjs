/**
 * W5.3: the asphalt pixels are built once per page (getAsphaltCanvases) and
 * every Game wraps them in DataTextures of its own (createAsphaltTextures),
 * so a restart reads the cache and Game.dispose frees GPU memory only. The
 * cached bytes are the bytes the function built before the cache, per size
 * and detail.
 *
 *   node scripts/game/asphalt-cache-selftest.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import * as THREE from 'three';

/**
 * The tile before the cache (asphaltTexture.js 2d4cec21ee4f…, 21.12.2026): SHA-1 of each RGBA array
 * createAsphaltTextures built per (size, detail); null where the map does not exist (phones).
 */
const BASE_PINS = [
    { size: 256, detail: false, diffuse: '6717257390976df5dd307ada3b7dc1459cc58168', normals: null, roughness: null },
    {
        size: 256,
        detail: true,
        diffuse: '6717257390976df5dd307ada3b7dc1459cc58168',
        normals: '220aeca1ab2db798848585adacc64605a27da434',
        roughness: '5ee7fa2acfe701dbc212cecc240bfe061e53c431',
    },
    { size: 512, detail: false, diffuse: '7ac7766f1fabfa557d5b77562c0f8bbdd8fd115d', normals: null, roughness: null },
    {
        size: 512,
        detail: true,
        diffuse: '7ac7766f1fabfa557d5b77562c0f8bbdd8fd115d',
        normals: '7536e389abe560056208a67a7ea60b8cedf4e7c9',
        roughness: '1f33d4ba2eae0fcd788d6f89a7cd312cfb8c0483',
    },
];

const sha1 = (data) => (data ? createHash('sha1').update(data).digest('hex') : null);

// The module reads no window or document while it loads (Node, a worker): three is loaded above,
// so only asphaltTexture.js's own top level runs under the trap.
const touched = [];
const previous = new Map(['window', 'document'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
for (const name of previous.keys()) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        get: () => {
            touched.push(name);
            return undefined;
        },
    });
}
let asphalt;
try {
    asphalt = await import('../../resources/js/game/asphaltTexture.js');
} finally {
    for (const [name, descriptor] of previous) {
        if (descriptor) {
            Object.defineProperty(globalThis, name, descriptor);
        } else {
            delete globalThis[name];
        }
    }
}
assert.deepEqual(touched, [], `asphaltTexture.js read ${touched.join(', ')} while it loaded`);
const { createAsphaltTextures, getAsphaltCanvases } = asphalt;

// What the cache saves on a desktop restart (printed, never asserted: a laptop's timing says little).
{
    const started = performance.now();
    getAsphaltCanvases({ detail: true, size: 512 });
    const built = performance.now() - started;
    const again = performance.now();
    getAsphaltCanvases({ detail: true, size: 512 });
    console.log(`asphalt 512 with detail: built in ${built.toFixed(1)} ms, from the cache in ${(performance.now() - again).toFixed(3)} ms`);
}

// Identity: the cached arrays and the textures over them carry the base bytes, key by key.
let pins = 0;
for (const pin of BASE_PINS) {
    const textures = createAsphaltTextures({ detail: pin.detail, size: pin.size, anisotropy: 4, repeat: 2 });
    const canvases = getAsphaltCanvases({ detail: pin.detail, size: pin.size });
    const label = `${pin.size}${pin.detail ? ' detail' : ''}`;
    assert.equal(canvases.size, pin.size, label);
    assert.equal(textures.map.image.width, pin.size, label);
    for (const [name, data, texture] of [
        ['diffuse', canvases.diffuse, textures.map],
        ['normals', canvases.normals, textures.normalMap],
        ['roughness', canvases.roughness, textures.roughnessMap],
    ]) {
        assert.equal(sha1(data), pin[name], `${label} ${name}: the cache changed the bytes`);
        assert.equal(texture?.image.data ?? null, data, `${label} ${name}: the texture wraps the cached array`);
        pins++;
    }
    for (const texture of Object.values(textures)) {
        texture?.dispose();
    }
}
assert.equal(pins, 12);
console.log(`identity: ${pins} pins equal to the base (4 of them null: no normals or roughness without detail)`);

// Reuse: one set of arrays per key; every call wraps them in new textures with their own sampler state.
{
    const first = getAsphaltCanvases({ detail: true, size: 256 });
    assert.equal(getAsphaltCanvases({ detail: true, size: 256 }), first, 'the same key gives the same entry');
    const a = createAsphaltTextures({ detail: true, anisotropy: 8, repeat: 2 });
    const b = createAsphaltTextures({ detail: true, anisotropy: 1, repeat: 5 });
    for (const [key, data] of [['map', first.diffuse], ['normalMap', first.normals], ['roughnessMap', first.roughness]]) {
        assert.notEqual(a[key], b[key], `${key}: a new texture each call`);
        assert.notEqual(a[key].source, b[key].source, `${key}: a source each (three uploads and frees per texture)`);
        assert.equal(a[key].image.data, data);
        assert.equal(b[key].image.data, data);
        for (const [texture, anisotropy, repeat] of [[a[key], 8, 2], [b[key], 1, 5]]) {
            assert.ok(texture.isDataTexture);
            assert.equal(texture.anisotropy, anisotropy);
            assert.equal(texture.repeat.x, repeat);
            assert.equal(texture.repeat.y, repeat);
            assert.equal(texture.wrapS, THREE.RepeatWrapping);
            assert.equal(texture.wrapT, THREE.RepeatWrapping);
            assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
            assert.equal(texture.magFilter, THREE.LinearFilter);
            assert.equal(texture.generateMipmaps, true);
            assert.equal(texture.colorSpace, key === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace);
        }
    }
    for (const texture of [...Object.values(a), ...Object.values(b)]) {
        texture.dispose();
    }
}

// Keys: size and detail only, as the build reads them.
{
    const small = getAsphaltCanvases({ detail: false, size: 256 });
    assert.equal(getAsphaltCanvases({ detail: false, size: 300 }), small, 'a size other than 512 is the 256 tile');
    assert.equal(getAsphaltCanvases({ detail: false }), small, 'the default size is 256');
    assert.equal(getAsphaltCanvases({ size: 256 }), getAsphaltCanvases({ detail: true, size: 256 }), 'detail by default');
    assert.equal(getAsphaltCanvases({ detail: 1, size: 256 }), getAsphaltCanvases({ detail: true, size: 256 }), 'a truthy detail is detail');
    const textures = createAsphaltTextures({ detail: false, anisotropy: 16, repeat: 7, size: 300 });
    assert.equal(textures.map.image.data, small.diffuse, 'anisotropy and repeat make no entry');
    assert.equal(textures.normalMap, null);
    assert.equal(textures.roughnessMap, null);
    textures.map.dispose();
    const detailed = getAsphaltCanvases({ detail: true, size: 256 });
    assert.notEqual(detailed, small, 'with and without detail are separate entries');
    assert.notEqual(detailed.diffuse, small.diffuse);
    assert.equal(sha1(detailed.diffuse), sha1(small.diffuse), 'with the same diffuse bytes');
    assert.equal(small.normals, null);
    assert.equal(small.roughness, null);
}

// Game.dispose frees GPU state only: three's dispose() dispatches 'dispose' and leaves image.data alone,
// so the next game reads the same arrays, byte for byte.
{
    const canvases = getAsphaltCanvases({ detail: true, size: 512 });
    const before = [canvases.diffuse, canvases.normals, canvases.roughness].map(sha1);
    const textures = createAsphaltTextures({ detail: true, size: 512, anisotropy: 8, repeat: 2 });
    let disposed = 0;
    for (const texture of Object.values(textures)) {
        texture.addEventListener('dispose', () => disposed++);
    }
    // As Game.dispose does with this.asphaltTextures.
    for (const texture of Object.values(textures)) {
        texture?.dispose();
    }
    assert.equal(disposed, 3, 'each texture dispatched its dispose');
    assert.equal(textures.map.image.data, canvases.diffuse, 'dispose leaves the pixels where they were');
    assert.deepEqual([canvases.diffuse, canvases.normals, canvases.roughness].map(sha1), before);
    const next = createAsphaltTextures({ detail: true, size: 512, anisotropy: 8, repeat: 2 });
    assert.equal(getAsphaltCanvases({ detail: true, size: 512 }), canvases, 'the next game reads the same entry');
    assert.equal(next.map.image.data, canvases.diffuse);
    assert.equal(next.normalMap.image.data, canvases.normals);
    assert.equal(next.roughnessMap.image.data, canvases.roughness);
    assert.notEqual(next.map, textures.map);
    for (const texture of Object.values(next)) {
        texture.dispose();
    }
}

console.log('Асфалт: пикселите се строят веднъж на страница, текстурите са на всяка игра — OK.');
