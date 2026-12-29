import assert from 'node:assert/strict';

import * as THREE from 'three';

import { createAsphaltTextures } from '../../resources/js/game/asphaltTexture.js';
import { MICRO_FADE, createAsphaltMicroTexture } from '../../resources/js/game/trackWear.js';

const desktop = createAsphaltTextures({ detail: true, anisotropy: 8, repeat: 2 });
const mobile = createAsphaltTextures({ detail: false, anisotropy: 4, repeat: 2 });
const repeat = createAsphaltTextures({ detail: false });

assert.ok(desktop.map?.isDataTexture, 'the asphalt surface needs a ready diffuse texture');
// A phone must not allocate/upload the two PBR maps it never samples.
assert.equal(mobile.normalMap, null);
assert.equal(mobile.roughnessMap, null);
assert.deepEqual(mobile.map.image.data, desktop.map.image.data);
assert.deepEqual(repeat.map.image.data, mobile.map.image.data);

for (const texture of Object.values(desktop)) {
    assert.ok(texture.isDataTexture);
    assert.ok(texture.image.width <= 256 && texture.image.height <= 256);
    assert.equal(texture.wrapS, THREE.RepeatWrapping);
    assert.equal(texture.wrapT, THREE.RepeatWrapping);
    assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(texture.magFilter, THREE.LinearFilter);
    assert.equal(texture.generateMipmaps, true);
    assert.equal(texture.anisotropy, 8);
    assert.equal(texture.repeat.x, 2);
    assert.equal(texture.repeat.y, 2);
}
assert.equal(desktop.map.colorSpace, THREE.SRGBColorSpace);
assert.equal(desktop.normalMap.colorSpace, THREE.NoColorSpace);
assert.equal(desktop.roughnessMap.colorSpace, THREE.NoColorSpace);

// A border in the baked tile must be no more visible than an ordinary row.
// Flat color also fails: a minimum variance preserves actual aggregate detail.
const { data, width, height } = desktop.map.image;
let sum = 0;
let sumSquares = 0;
let innerDifference = 0;
let seamDifference = 0;
for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
        const value = data[(y * width + x) * 4];
        sum += value;
        sumSquares += value * value;
        if (x > 0) innerDifference += Math.abs(value - data[(y * width + x - 1) * 4]);
    }
    seamDifference += Math.abs(data[y * width * 4] - data[(y * width + width - 1) * 4]);
}
const mean = sum / (width * height);
const variance = sumSquares / (width * height) - mean * mean;
assert.ok(mean > 60 && mean < 120, `asphalt should retain a dark neutral base (${mean})`);
assert.ok(variance > 8 && variance < 180, `aggregate should remain fine and low contrast (${variance})`);
assert.ok(seamDifference / height < innerDifference / (height * (width - 1)) * 1.3);

// Meso tile (A2): roughness map packs cavity (R), roughness (G) and the
// stone-top mask (B); polished tops reach ≈ 0.62, binder ≈ 0.93.
{
    const { data: rough } = desktop.roughnessMap.image;
    let lo = 255;
    let hi = 0;
    let cavity = 0;
    for (let i = 0; i < rough.length; i += 4) {
        lo = Math.min(lo, rough[i + 1]);
        hi = Math.max(hi, rough[i + 1]);
        cavity += rough[i];
        // Peaks (low cavity) are the polished ones.
        if (rough[i + 2] > 200) {
            assert.ok(rough[i] < 140 && rough[i + 1] < 200, 'stone tops: shallow cavity, polished');
        }
    }
    assert.ok(lo / 255 > 0.6 && lo / 255 < 0.66, `polished tops ${(lo / 255).toFixed(2)}`);
    assert.ok(hi / 255 > 0.9 && hi / 255 < 0.95, `binder ${(hi / 255).toFixed(2)}`);
    const meanCavity = cavity / (rough.length / 4) / 255;
    assert.ok(meanCavity > 0.3 && meanCavity < 0.7, `mean cavity ${meanCavity.toFixed(2)}`);
    const big = createAsphaltTextures({ detail: false, size: 512 });
    assert.equal(big.map.image.width, 512, '512² meso tile when Game asks (≥ 2400 px canvases)');
    big.map.dispose();
}

// Micro tile (A2, trackWear.js lazy chunk): 256², albedo normalised to a mean
// of 1 (A × 4), unit normals at mip 0 that shorten in the mips (the S3
// signal), seamless.
{
    const micro = createAsphaltMicroTexture({ anisotropy: 4 });
    const { data: m, width, height } = micro.image;
    assert.equal(width, 256);
    assert.equal(micro.wrapS, THREE.RepeatWrapping);
    assert.equal(micro.colorSpace, THREE.NoColorSpace);
    let albedo = 0;
    let lengthSum = 0;
    let mipLength = 0;
    const n = (x, y) => {
        const o = (((y + height) % height) * width + ((x + width) % width)) * 4;
        return [m[o] / 127.5 - 1, m[o + 1] / 127.5 - 1, m[o + 2] / 127.5 - 1];
    };
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            albedo += (m[(y * width + x) * 4 + 3] / 255) * 4;
            lengthSum += Math.hypot(...n(x, y));
        }
    }
    for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
            const sum = [0, 0, 0];
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                const v = n(x + dx, y + dy);
                sum[0] += v[0] / 4;
                sum[1] += v[1] / 4;
                sum[2] += v[2] / 4;
            }
            mipLength += Math.hypot(...sum);
        }
    }
    const texels = width * height;
    assert.ok(Math.abs(albedo / texels - 1) < 0.03, `micro albedo mean ${(albedo / texels).toFixed(3)} (normalised to 1)`);
    assert.ok(Math.abs(lengthSum / texels - 1) < 0.01, 'unit normals at mip 0');
    const shrink = mipLength / (texels / 4);
    assert.ok(shrink < 0.999 && shrink > 0.9, `mip 1 mean |n| ${shrink.toFixed(4)}: shorter than 1 (variance for S3)`);
    let seam = 0;
    let inner = 0;
    for (let y = 0; y < height; y++) {
        seam += Math.abs(m[(y * width) * 4] - m[(y * width + width - 1) * 4]);
        inner += Math.abs(m[(y * width + 128) * 4] - m[(y * width + 127) * 4]);
    }
    assert.ok(seam < inner * 1.5 + height, 'the micro tile wraps without a seam');

    // No lattice down the road (review 01.10: a cross-hatch 10–60 m ahead).
    // 1. No grid in the stones: the old one-stone-per-8-texel-cell layout put
    //    a Bragg peak ≈ 270× its surroundings at the cell frequency (32 per
    //    tile); a stationary packing has none.
    const a = new Float64Array(texels);
    let aMean = 0;
    for (let i = 0; i < texels; i++) {
        a[i] = (m[i * 4 + 3] / 255) * 4;
        aMean += a[i] / texels;
    }
    const power = (kx, ky) => {
        let re = 0;
        let im = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const phase = (2 * Math.PI * (kx * x + ky * y)) / width;
                const v = a[y * width + x] - aMean;
                re += v * Math.cos(phase);
                im += v * Math.sin(phase);
            }
        }
        return (re * re + im * im) / texels;
    };
    const ring = [];
    for (let k = 0; k < 24; k++) {
        const angle = ((k + 0.5) / 24) * Math.PI;
        const kx = Math.round(32 * Math.cos(angle));
        const ky = Math.round(32 * Math.sin(angle));
        if ((kx === 32 && ky === 0) || (kx === 0 && ky === 32) || (kx === -32 && ky === 0)) {
            continue;
        }
        ring.push(power(kx, ky));
    }
    ring.sort((p, q) => p - q);
    const bragg = Math.max(power(32, 0), power(0, 32)) / ring[ring.length >> 1];
    assert.ok(bragg < 8, `cell-frequency peak ${bragg.toFixed(1)}× the ring median (the stratified grid read ≈ 270×)`);
    // 2. No tile-scale albedo: what the filter averages past ≈ 1.5 cm (blocks
    //    of 32 texels, 3 cm; whole columns, the anisotropic footprint along
    //    the track) is nearly flat, so the 0.25 m repeat has nothing to draw.
    const blockStd = (size) => {
        const means = [];
        for (let by = 0; by < height; by += size) {
            for (let bx = 0; bx < width; bx += size) {
                let sum = 0;
                for (let y = 0; y < size; y++) {
                    for (let x = 0; x < size; x++) {
                        sum += a[(by + y) * width + bx + x];
                    }
                }
                means.push(sum / (size * size));
            }
        }
        const mu = means.reduce((t, v) => t + v, 0) / means.length;
        return Math.sqrt(means.reduce((t, v) => t + (v - mu) ** 2, 0) / means.length);
    };
    const columns = [];
    for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let y = 0; y < height; y++) {
            sum += a[y * width + x];
        }
        columns.push(sum / height);
    }
    const columnStd = Math.sqrt(columns.reduce((t, v) => t + (v - 1) ** 2, 0) / width);
    assert.ok(blockStd(32) < 0.05, `3 cm blocks vary by ${(blockStd(32) * 100).toFixed(1)} % (the old tile 9 %)`);
    assert.ok(columnStd < 0.08, `tile columns vary by ${(columnStd * 100).toFixed(1)} % (the old tile 13 %)`);
    assert.ok(blockStd(4) > 0.2, 'the stones themselves still read up close');
    // 3. The shader fades what is left out by the footprint (trackWear.js
    //    MICRO_FADE): full stones up close, nothing from 1.6 cm.
    assert.ok(MICRO_FADE.from <= 0.006 && MICRO_FADE.to <= 0.016, 'faded before the tile\'s 3 cm blocks');
    micro.dispose();
}

for (const textures of [desktop, mobile, repeat]) {
    for (const texture of Object.values(textures)) texture?.dispose();
}

console.log('Асфалт: детерминиран фин тайл, плавно повторение, mipmaps и мобилен бюджет — OK.');
