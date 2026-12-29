import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { createCanopyTexture, createTreeGeometry, patchCanopyNormals } from '../../resources/js/game/treeCanopy.js';
import { buildVegetation } from '../../resources/js/game/vegetation.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { affineDocument } from './lib/affine-canvas.mjs';

const texture = createCanopyTexture(4);
const repeat = createCanopyTexture(4);
assert.deepEqual(texture.image.data, repeat.image.data, 'foliage generation must be deterministic');
assert.ok(texture.image.width <= 256 && texture.image.height <= 128);
assert.equal(texture.generateMipmaps, true);
assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
const { data, width, height } = texture.image;
for (let cell = 0; cell < 2; cell++) {
    let covered = 0;
    let total = 0;
    for (let y = 16; y < height; y++) {
        for (let x = cell * width / 2; x < (cell + 1) * width / 2; x++) {
            covered += data[(y * width + x) * 4 + 3] >= 102 ? 1 : 0;
            total++;
        }
    }
    assert.ok(covered / total > 0.2 && covered / total < 0.75, 'canopy must contain both leaf mass and open gaps');
}

for (const kind of ['deciduous', 'conifer', 'shrub']) {
    for (const lowPower of [true, false]) {
        const geometry = createTreeGeometry(kind, 0x48743a, lowPower);
        const again = createTreeGeometry(kind, 0x48743a, lowPower);
        const { position, normal, uv, color, aCanopy } = geometry.attributes;
        assert.deepEqual(position.array, again.attributes.position.array);
        assert.equal(geometry.groups.length, 0, 'trunk and leaves must stay in one draw call');
        assert.ok(position.count / 3 <= (lowPower ? 120 : 200), 'bounded triangles per tree');
        for (const attribute of [position, normal, uv, color, aCanopy]) {
            assert.equal(attribute.count, position.count);
            assert.ok(attribute.array.every(Number.isFinite));
        }
        assert.ok(aCanopy.array.some(value => value === 1));
        assert.ok(geometry.boundingSphere.radius < 8);
        for (let i = 0; i < position.count; i++) {
            assert.ok(Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) < 0.001);
            // The opaque atlas patch must never cut holes through a trunk/branch.
            if (aCanopy.getX(i) === 0) {
                const x = Math.floor(uv.getX(i) * width);
                const y = Math.floor(uv.getY(i) * height);
                assert.equal(data[(y * width + x) * 4 + 3], 255);
            }
        }
        geometry.dispose();
        again.dispose();
    }
}

for (const [type, Material] of [['standard', THREE.MeshStandardMaterial], ['lambert', THREE.MeshLambertMaterial]]) {
    const material = new Material();
    patchCanopyNormals(material);
    const shader = { ...THREE.ShaderLib[type], uniforms: {} };
    material.onBeforeCompile(shader, {});
    assert.ok(shader.vertexShader.includes('aCanopy'));
    assert.ok(shader.fragmentShader.includes('vCanopy'));
    assert.ok(shader.fragmentShader.includes('#include <normal_fragment_begin>'));
    material.dispose();
}
texture.dispose();
repeat.dispose();

const dataTrack = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
const circuit = circuitFor(dataTrack.slug);
const track = prepareTrack(dataTrack, circuit);
for (const lowPower of [true, false]) {
    const vegetation = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower, birds: false });
    const near = vegetation.group.children.filter(mesh => mesh.name.startsWith('forest-') && mesh.name !== 'forest-billboards');
    assert.ok(near.length > 0);
    const maps = new Set(near.map(mesh => mesh.material.map));
    assert.equal(maps.size, 1, 'every near chunk shares one atlas');
    for (const mesh of near) {
        assert.ok(mesh.isInstancedMesh && !Array.isArray(mesh.material));
        assert.equal(mesh.material.transparent, false, 'no blended sorting or duplicate transparent passes');
        if (!lowPower) {
            assert.equal(mesh.customDepthMaterial.map, mesh.material.map);
            assert.equal(mesh.customDepthMaterial.alphaTest, mesh.material.alphaTest);
        }
    }
    let disposed = 0;
    [...maps][0].addEventListener('dispose', () => disposed++);
    vegetation.dispose();
    vegetation.dispose();
    assert.equal(disposed, 1, 'shared atlas is released exactly once');
    assert.equal(vegetation.group.children.length, 0);
}

// Step 7 W6 T3: the far cards are the near tree seen from four sides (vegetation.js makeTreeAtlas), painted on a canvas.
globalThis.document = affineDocument();
const planted = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower: true, birds: false });
const cards = planted.group.children.find(mesh => mesh.name === 'forest-billboards');
const sheet = cards.material.map.image;
assert.deepEqual([sheet.width, sheet.height], [512, 256], 'four cells of 128 px in two rows');
const { pixels } = sheet.getContext('2d');
const linear = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const notes = [];
for (const [row, kind] of ['deciduous', 'conifer'].entries()) {
    const near = createTreeGeometry(kind, circuit.foliage);
    near.computeBoundingBox();
    const pictures = [];
    for (let cell = 0; cell < 4; cell++) {
        // The cards' own test: a pixel shows from an alpha of 0.4 on. y counts from the foot of the cell.
        const shown = [];
        let light = 0;
        for (let y = 0; y < 128; y++) {
            for (let x = 0; x < 128; x++) {
                const at = (((2 - row) * 128 - 1 - y) * 512 + cell * 128 + x) * 4;
                if (pixels[at + 3] >= 0.4 * 255) {
                    shown.push([x, y]);
                    light += linear(pixels[at + 1] / 255) / linear(((circuit.foliage >> 8) & 255) / 255);
                }
            }
        }
        const [left, right] = [Math.min(...shown.map(p => p[0])), Math.max(...shown.map(p => p[0]))];
        const top = Math.max(...shown.map(p => p[1]));
        assert.ok(left >= 2 && right <= 125 && top <= 126, `${kind} ${cell}: leaves from ${left} to ${right}, up to ${top}: they would show at the foot of the next card`);
        const foot = shown.filter(p => p[1] === 0).map(p => p[0]);
        assert.ok(foot.length > 0 && foot.every(x => Math.abs(x - 63.5) < 10), `${kind} ${cell}: the trunk stands on the card's lower edge, in the middle`);
        const share = shown.length / 128 ** 2;
        assert.ok(kind === 'conifer' ? share > 0.2 && share < 0.4 : share > 0.3 && share < 0.6, `${kind} ${cell}: ${(share * 100).toFixed(0)} % of the cell shows`);
        const tall = near.boundingBox.max.y * (125 / (kind === 'conifer' ? 10.4 : 8.9));
        assert.ok(Math.abs(top - tall) < 12, `${kind} ${cell}: the crown ends at ${top} px, the near tree's at ${tall.toFixed(0)}`);
        assert.ok(light / shown.length > 0.7 && light / shown.length < 1.05, `${kind} ${cell}: ${(light / shown.length).toFixed(2)} of the foliage's light (the cards drawn by hand had 0.83 to 0.90)`);
        pictures.push(Array.from({ length: 128 ** 2 }, (_, n) => pixels[(((2 - row) * 128 - 1 - Math.floor(n / 128)) * 512 + cell * 128 + (n % 128)) * 4 + 1]));
        notes.push(`${(share * 100).toFixed(0)} %/${(light / shown.length).toFixed(2)}`);
    }
    for (let cell = 1; cell < 4; cell++) {
        const other = pictures[cell].filter((green, n) => Math.abs(green - pictures[0][n]) > 8).length;
        assert.ok(other > 128 ** 2 * 0.05, `${kind}: cells 0 and ${cell} are one picture (${other} pixels differ)`);
    }
    near.dispose();
}
planted.dispose();
delete globalThis.document;
console.log(`Tree canopy: deterministic cutouts, solid branches, geometry budgets and desktop/mobile shader hooks — OK. Cards from the near tree, cover/light: ${notes.join(', ')}.`);
