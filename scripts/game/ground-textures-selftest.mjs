/**
 * The ground textures as files and as a colour contract (step 7, W0.8 / W1.3;
 * the CC0 sets since W2).
 *
 *   node scripts/game/ground-textures-selftest.mjs
 *
 * public/game-textures/{grass,gravel} hold diff.jpg (512², sRGB), diff-256.jpg
 * (the phone diffuse), nor.jpg (512², 4:4:4) and rough.jpg (512², one
 * channel). Each file holds one CC0 set, and Game.js repeats it
 * GROUND_MAP_TILES = 2 times per surface tile (step 7 W2: the 2×2 packs it
 * replaced were four identical copies, four times the bytes). Things that
 * break silently without this test:
 *   1. a re-export at full JPEG quality brings back the 4.45 MB that delayed
 *      the car GLB on slow phones (byte budgets below);
 *   2. a new texture with another mean colour shifts all 24 circuits:
 *      circuits.js grassTint and terrain.base/accent are computed from the
 *      grass diffuse's linear mean, and the gravel is applied untinted;
 *   3. the untextured verge (maps late or missing) drifts from the textured
 *      one: mesh.js GRASS_TEXTURE_MEAN × grassTint must be the same mean;
 *   4. a changed file under the old ?v= keeps the old one in every browser
 *      (nginx may serve these immutable only because the URL changes);
 *   5. a roughness map with another mean changes how the surface shines: the
 *      material multiplies its roughness by the map, and the raw ambientCG
 *      grass map (mean 67) turns the verge into wet-looking glossy grass;
 *   6. a flat normal map brings back the smooth gravel slab, and an overly
 *      strong one makes the verge glitter (mean tilt bands below);
 *   7. a tile resized or cropped without wrap-around puts a hard seam on every
 *      tile border, and a gradient or vignetting across the set puts a
 *      brightness step there that single pixels barely show: either way a
 *      grid across the verge and the gravel beds (seam ratios below);
 *   8. light and dark patches inside the set repeat with every tile and read
 *      as a checker or as bands across the verge from a distance, the look of
 *      the interim grass and gravel on phones before the CC0 sets (patch CV
 *      below);
 *   9. a 2×2 pack shows the grass and the pebbles at half their size (the game
 *      repeats each file twice per tile) for four times the bytes, and a game
 *      that stops repeating the maps shows them at twice their size;
 *  10. README.txt loses the provenance of the CC0 sets;
 *  11. a gravel roughness map with the CC0 set's full spread brings back the
 *      flashing wet gravel (spread bound below);
 *  12. a colour edit in circuits.js puts grass back inside the walls of a city
 *      circuit, or lightens Baku's paving until the street fence's wire
 *      flashes against it (step 7 W6 G1).
 * After replacing a texture: match the means (README.txt there), then set
 * Game.js GROUND_TEXTURES_V to the value this test prints. The HDR skies
 * (public/game-hdri) follow rule 4 too: Game.js HDRI_V holds each file's
 * hash, for every name a circuit or the rain can load (step 7, W1.3).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TEXTURES = join(ROOT, 'public', 'game-textures');

/** Linear mean of diff.jpg, written as sRGB (README.txt "Средният цвят е договор"). */
const MEANS = { grass: [96, 108, 60], gravel: [150, 145, 130] };
const MEAN_SLACK = 3;
/** name → [width, channels, max bytes] */
const FILES = {
    'diff.jpg': [512, 3, 80_000],
    'diff-256.jpg': [256, 3, 22_500],
    'nor.jpg': [512, 3, 120_000],
    'rough.jpg': [512, 1, 50_000],
};
/** The phone diffuse (Game.js #loadTrackTextures). */
const PHONE = 'diff-256.jpg';
/** Mean of rough.jpg (0..255), README.txt "Грапавостта също е договор": the look was tuned with these. */
const ROUGH_MEANS = { grass: 206, gravel: 200 };
const ROUGH_SLACK = 4;
/**
 * Spread (standard deviation, 0..255) of the gravel's rough.jpg, step 7 W3a
 * (LD-A1). With the CC0 map's full spread (12.6; its glossiest pebbles at
 * 167, about 0.52 once wet) the wet T1 gravel at Monza sparkled under the low
 * sun on desktop, visuals v2 off: 11–13 transitions a second (5–6 flashes; a
 * flash is two opposing transitions) in the chase view, against 3–4 for B1
 * (7 on Medium, another source). Its deviations × 0.3 around 200 (3.7) read
 * as B1, and a flat map or B1's gravel does too; the relief stays.
 */
const GRAVEL_ROUGH_STD_MAX = 5;
/** [min, max] mean tilt of the decoded normals in degrees: pebbles in relief, a verge that does not glitter. */
const RELIEF = { grass: [5, 20], gravel: [15, 30] };
/**
 * Seams on the tile border (the wrap border) against every other 8-px line,
 * per direction, so a seam along one direction does not average out with the
 * clean other one. Two scales, both ≤ SEAM_MAX (measured on the 2×2 packs
 * before step 7 W2's final fix, whose middle lines were tile borders too):
 * - pixels: the mean |Δ| between the pixels that meet there over the same
 *   across the other JPEG block boundaries, so JPEG's own blocking cancels
 *   out. A tile resized or cropped without wrap-around measured 1.40–2.29 in
 *   the W2 trials, the installed sets 0.78–1.16. A plain resize of the
 *   seamless 2×2 pack (how a phone file could be made) stays at 0.88–1.02;
 * - 8-px blocks: the same with the means of the 8×8 blocks on either side. A
 *   brightness step moves whole blocks: a 12 % ramp across each copy of the
 *   grass measures 1.10 in pixels and 1.50 in blocks (installed 0.83–1.10).
 */
const SEAM_MAX = 1.3;
/**
 * Mean |Δ| between the halves of a file: a 2×2 pack's aligned copies differ by
 * at most 1 (JPEG encodes them alike), one set's halves by more: 10–34 on the
 * diffuse and normal maps and the grass roughness, 4.0 on the gravel roughness
 * since step 7 W3a (its deviations × 0.3, GRAVEL_ROUGH_STD_MAX).
 */
const PACK_MIN = 2;
/**
 * Patches that tile: the coefficient of variation of each linear channel over
 * the means of a 4×4 grid on the diffuse (one set; the 2×2 packs had an 8×8
 * grid, the same 4×4 cells per copy of the set).
 * Worst channel: the interim sets 0.140 (grass) and 0.086 (gravel), the
 * installed CC0 sets 0.014–0.021, the 12 % ramp above 0.069. Per channel, so
 * dry yellow patches in green grass count even where the luma stays even.
 */
const PATCH_MAX = 0.05;

let checks = 0;
const failures = [];
async function check(name, test) {
    try {
        await test();
        checks++;
        console.log(`✓ ${name}`);
    } catch (error) {
        failures.push(name);
        console.error(`✗ ${name}\n  ${error.message.replaceAll('\n', '\n  ')}`);
    }
}

/**
 * W6 G1: Baku's ground behind the street fence. LIGHT is what one unit of its
 * colour gave before the tone curve in a stored frame (High chase, 241 m, sand
 * 0x8c845e–0x9c9270 at sRGB 130,121,94: w3-final, 05.12.2026), so a new colour
 * goes through the same light and Khronos Neutral. The wire reads 0.05: under
 * 0.12 the step between the two stays below the meter's 0.10.
 */
const BAKU_LIGHT = [0.886, 0.894, 1.114];
const BAKU_GROUND_MAX = 0.12;

const LUT = Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
const toSrgb = (l) => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055) * 255;

const decoded = new Map();
/**
 * A map's pixels, decoded once for all the checks (sharp hands a one-channel
 * JPEG over as three equal channels).
 *
 * @returns {Promise<{data: Buffer, info: import('sharp').OutputInfo}>}
 */
function pixels(kind, name) {
    const key = `${kind}/${name}`;
    if (!decoded.has(key)) {
        decoded.set(key, sharp(join(TEXTURES, kind, name)).raw().toBuffer({ resolveWithObject: true }));
    }
    return decoded.get(key);
}

/**
 * The seam ratios of a map (SEAM_MAX), per scale and direction: x for the
 * vertical lines, y for the horizontal ones.
 *
 * @returns {{pixels: {x: number, y: number}, blocks: {x: number, y: number}}}
 */
function seamRatios({ data, info }) {
    const { width: w, height: h, channels: c } = info;
    const blocksPerRow = w / 8;
    const blockMeans = new Float64Array(blocksPerRow * (h / 8) * c);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            for (let k = 0; k < c; k++) {
                blockMeans[((y >> 3) * blocksPerRow + (x >> 3)) * c + k] += data[(y * w + x) * c + k] / 64;
            }
        }
    }
    const ratios = { pixels: {}, blocks: {} };
    for (const axis of ['x', 'y']) {
        const length = axis === 'x' ? w : h;
        const span = axis === 'x' ? h : w;
        // [|Δ| sum, count] on the tile lines, then on every other line.
        const sums = { pixels: [0, 0, 0, 0], blocks: [0, 0, 0, 0] };
        // The line in front of column (row) `at`, between at - 1 and at % length.
        for (let at = 8; at <= length; at += 8) {
            const slot = at === length ? 0 : 2;
            const before = at - 1;
            const after = at % length;
            for (let j = 0; j < span; j++) {
                const [p, q] = axis === 'x' ? [j * w + before, j * w + after] : [before * w + j, after * w + j];
                for (let k = 0; k < c; k++) {
                    sums.pixels[slot] += Math.abs(data[p * c + k] - data[q * c + k]);
                    sums.pixels[slot + 1]++;
                }
            }
            for (let j = 0; j < span / 8; j++) {
                const [p, q] = axis === 'x'
                    ? [j * blocksPerRow + (before >> 3), j * blocksPerRow + (after >> 3)]
                    : [(before >> 3) * blocksPerRow + j, (after >> 3) * blocksPerRow + j];
                for (let k = 0; k < c; k++) {
                    sums.blocks[slot] += Math.abs(blockMeans[p * c + k] - blockMeans[q * c + k]);
                    sums.blocks[slot + 1]++;
                }
            }
        }
        for (const scale of ['pixels', 'blocks']) {
            const [seam, seams, other, others] = sums[scale];
            ratios[scale][axis] = seam / seams / (other / others);
        }
    }
    return ratios;
}

/**
 * PATCH_MAX: the coefficient of variation of each linear channel (R, G, B)
 * over the means of a grid × grid split of the map.
 *
 * @returns {number[]}
 */
function patchiness({ data, info }, grid = 8) {
    const { width: w, height: h, channels: c } = info;
    const cells = new Float64Array(grid * grid * 3);
    for (let y = 0; y < h; y++) {
        const row = Math.floor((y * grid) / h) * grid;
        for (let x = 0; x < w; x++) {
            const cell = (row + Math.floor((x * grid) / w)) * 3;
            for (let k = 0; k < 3; k++) {
                cells[cell + k] += LUT[data[(y * w + x) * c + k]];
            }
        }
    }
    return [0, 1, 2].map((k) => {
        const means = Array.from({ length: grid * grid }, (_, i) => cells[i * 3 + k]);
        const mean = means.reduce((sum, v) => sum + v, 0) / means.length;
        const deviation = Math.sqrt(means.reduce((sum, v) => sum + (v - mean) ** 2, 0) / means.length);
        return deviation / mean;
    });
}

for (const kind of Object.keys(MEANS)) {
    for (const [name, [size, channels, maxBytes]] of Object.entries(FILES)) {
        await check(`${kind}/${name}: ${size}², ${channels} channel(s), ≤ ${maxBytes} B`, async () => {
            const file = join(TEXTURES, kind, name);
            const meta = await sharp(file).metadata();
            assert.equal(meta.format, 'jpeg');
            assert.equal(meta.width, size);
            assert.equal(meta.height, size);
            assert.equal(meta.channels, channels);
            if (name === 'nor.jpg') {
                assert.equal(meta.chromaSubsampling, '4:4:4', 'normal maps need full chroma');
            }
            assert.ok(statSync(file).size <= maxBytes, `${statSync(file).size} B > ${maxBytes} B`);
        });
    }
    await check(`${kind}: the diffuse's linear mean is the contract ${MEANS[kind]} (± ${MEAN_SLACK}), at 512² and 256²`, async () => {
        for (const name of ['diff.jpg', PHONE]) {
            const { data, info } = await pixels(kind, name);
            const sum = [0, 0, 0];
            for (let i = 0; i < data.length; i += info.channels) {
                sum[0] += LUT[data[i]];
                sum[1] += LUT[data[i + 1]];
                sum[2] += LUT[data[i + 2]];
            }
            const mean = sum.map((s) => toSrgb(s / (data.length / info.channels)));
            mean.forEach((m, c) => assert.ok(Math.abs(m - MEANS[kind][c]) <= MEAN_SLACK, `${name}: mean ${mean.map((v) => v.toFixed(1))} vs ${MEANS[kind]}`));
        }
    });
    await check(`${kind}/rough.jpg: mean ${ROUGH_MEANS[kind]} (± ${ROUGH_SLACK}), the roughness the look was tuned with`, async () => {
        const { data } = await pixels(kind, 'rough.jpg');
        const mean = data.reduce((s, v) => s + v, 0) / data.length;
        assert.ok(Math.abs(mean - ROUGH_MEANS[kind]) <= ROUGH_SLACK, `mean ${mean.toFixed(1)} vs ${ROUGH_MEANS[kind]}`);
    });
    if (kind === 'gravel') {
        await check(`gravel/rough.jpg: spread ≤ ${GRAVEL_ROUGH_STD_MAX} (std), so the wet gravel does not sparkle`, async () => {
            const { data } = await pixels(kind, 'rough.jpg');
            const mean = data.reduce((s, v) => s + v, 0) / data.length;
            const std = Math.sqrt(data.reduce((s, v) => s + (v - mean) ** 2, 0) / data.length);
            assert.ok(std <= GRAVEL_ROUGH_STD_MAX, `std ${std.toFixed(1)} > ${GRAVEL_ROUGH_STD_MAX}`);
        });
    }
    await check(`${kind}/nor.jpg: mean tilt ${RELIEF[kind][0]}–${RELIEF[kind][1]}°`, async () => {
        const { data, info } = await pixels(kind, 'nor.jpg');
        let tilt = 0;
        for (let i = 0; i < data.length; i += info.channels) {
            const x = data[i] / 127.5 - 1;
            const y = data[i + 1] / 127.5 - 1;
            const z = data[i + 2] / 127.5 - 1;
            tilt += Math.acos(Math.min(1, Math.max(-1, z / (Math.hypot(x, y, z) || 1))));
        }
        const degrees = (tilt / (data.length / info.channels)) * (180 / Math.PI);
        assert.ok(degrees >= RELIEF[kind][0] && degrees <= RELIEF[kind][1], `mean tilt ${degrees.toFixed(1)}°`);
    });
    for (const name of Object.keys(FILES)) {
        await check(`${kind}/${name}: no seam on the tile border, in pixels and in 8-px blocks (≤ ${SEAM_MAX} per direction), and one set, not a 2×2 pack (halves differ by ≥ ${PACK_MIN})`, async () => {
            const map = await pixels(kind, name);
            const { data, info } = map;
            const { width: w, height: h, channels: c } = info;
            const at = (x, y, k) => data[(y * w + x) * c + k];
            const ratios = seamRatios(map);
            const seams = [];
            for (const [scale, cause] of [['pixels', 'resized or cropped without wrap-around?'], ['blocks', 'a brightness step: a gradient or vignetting across the set?']]) {
                for (const axis of ['x', 'y']) {
                    if (!(ratios[scale][axis] <= SEAM_MAX)) {
                        seams.push(`${scale} seam ratio ${axis} ${ratios[scale][axis].toFixed(3)} (${cause})`);
                    }
                }
            }
            assert.ok(seams.length === 0, seams.join('\n'));
            let halves = 0;
            for (let y = 0; y < h / 2; y++) {
                for (let x = 0; x < w / 2; x++) {
                    for (let k = 0; k < c; k++) {
                        halves += Math.abs(at(x, y, k) - at(x + w / 2, y, k)) + Math.abs(at(x, y, k) - at(x, y + h / 2, k));
                    }
                }
            }
            const packDelta = halves / ((w / 2) * (h / 2) * c * 2);
            assert.ok(packDelta >= PACK_MIN, `halves differ by ${packDelta.toFixed(2)} on average: a 2×2 pack (the game repeats each file twice per tile)`);
        });
    }
    await check(`${kind}: no light and dark patches that tile (CV of the 4×4 cell means ≤ ${PATCH_MAX} per channel), at 512² and 256²`, async () => {
        const patchy = [];
        for (const name of ['diff.jpg', PHONE]) {
            const cv = patchiness(await pixels(kind, name), 4);
            if (!(Math.max(...cv) <= PATCH_MAX)) {
                patchy.push(`${name}: CV ${cv.map((v) => v.toFixed(3)).join(' / ')} (R / G / B)`);
            }
        }
        assert.ok(patchy.length === 0, patchy.join('\n'));
    });
}

await check('README.txt credits the CC0 sets (Grass004, Gravel022 from ambientCG, CC0 1.0)', () => {
    const readme = readFileSync(join(TEXTURES, 'README.txt'), 'utf8');
    for (const needle of ['Произход и лиценз', 'https://ambientcg.com/view?id=Grass004', 'https://ambientcg.com/view?id=Gravel022', 'CC0 1.0 Universal']) {
        assert.ok(readme.includes(needle), `README.txt: "${needle}" missing`);
    }
});

await check('Game.js repeats each ground map GROUND_MAP_TILES = 2 times per surface tile, asks phones for the 256² diffuse and hands the tiles to the S2 travel', () => {
    const source = readFileSync(join(ROOT, 'resources', 'js', 'game', 'Game.js'), 'utf8');
    assert.ok(source.includes('const GROUND_MAP_TILES = 2;'), 'Game.js: const GROUND_MAP_TILES = 2 not found');
    for (const kind of ['grass', 'gravel']) {
        assert.ok(source.includes(`applyTo('${kind}', '${kind}', repeatOf('${kind}'))`), `${kind}: repeat × its tiles`);
    }
    assert.ok(source.includes("load(turf && name === 'grass' ? groundUrl(turf) : url(dir, detail ? 'diff' : 'diff-256'), true, repeat)"), 'phones load diff-256');
    // The light nature's photograph (lightNature.js) says its own metres a repeat; every other map repeats GROUND_MAP_TILES times.
    assert.ok(source.includes("const tiles = { grass: turf ? UV_METRE_UNIT / (turf[1] * VERGE_SCALE) / surfaceRepeat('grass') : GROUND_MAP_TILES, gravel: GROUND_MAP_TILES };"), 'the tiles');
    assert.ok(source.includes('const repeatOf = (name) => [tiles[name] * surfaceRepeat(name), tiles[name] * surfaceRepeat(name)];'), 'repeat × tiles');
    assert.ok(source.includes('this.surfaceController?.setMapTiles(name, tiles[name]);'), 'the S2 travel follows the map tiles');
    const files = readdirSync(join(TEXTURES, 'grass')).concat(readdirSync(join(TEXTURES, 'gravel'))).filter((name) => name.endsWith('.jpg'));
    assert.deepEqual([...new Set(files)].sort(), Object.keys(FILES).sort(), 'no stale map in grass/ or gravel/ (each one counts in ?v=)');
});

await check(`mesh.js GRASS_TEXTURE_MEAN is the grass contract ${MEANS.grass} (the untextured verge)`, () => {
    const source = readFileSync(join(ROOT, 'resources', 'js', 'game', 'mesh.js'), 'utf8');
    const match = source.match(/export const GRASS_TEXTURE_MEAN = 0x([0-9a-f]{6});/);
    assert.ok(match, 'mesh.js: export const GRASS_TEXTURE_MEAN not found');
    const hex = MEANS.grass.map((c) => c.toString(16).padStart(2, '0')).join('');
    assert.equal(match[1], hex, `set GRASS_TEXTURE_MEAN = 0x${hex}`);
});

{
    const { CIRCUITS } = await import('../../resources/js/game/circuits.js');
    const channels = (hex) => [hex >> 16, (hex >> 8) & 255, hex & 255];
    const saturation = (rgb) => 1 - Math.min(...rgb) / Math.max(...rgb);
    await check('the city circuits stand on paving, not grass: the verge (the grass map × grassTint) and the land are neutral greys, and Miami\'s lawn is a car park with green islands', () => {
        const cities = Object.entries(CIRCUITS).filter(([, circuit]) => circuit.streetWalls);
        assert.deepEqual(cities.map(([slug]) => slug).sort(), ['baku', 'jeddah', 'marina_bay', 'monaco', 'vegas']);
        for (const [slug, { grassTint, terrain }] of cities) {
            const verge = MEANS.grass.map((mean, c) => toSrgb(LUT[mean] * LUT[channels(grassTint)[c]]));
            assert.ok(saturation(verge) <= 0.25, `${slug}: the verge is sRGB ${verge.map(Math.round)}`);
            for (const [name, hex] of Object.entries({ base: terrain.base, accent: terrain.accent })) {
                assert.ok(saturation(channels(hex)) <= 0.12, `${slug}: terrain.${name} is sRGB ${channels(hex)}`);
            }
        }
        const { base, accent } = CIRCUITS.miami.terrain;
        assert.ok(saturation(channels(base)) <= 0.12, `miami: the car park is sRGB ${channels(base)}`);
        assert.ok(channels(accent)[1] >= 1.2 * channels(accent)[0], `miami: the islands are green, sRGB ${channels(accent)}`);
    });
    await check(`Baku's paving behind the street fence reads Y ≤ ${BAKU_GROUND_MAX} on screen (the sand it replaces read 0.19)`, () => {
        const onScreen = (hex) => {
            const light = channels(hex).map((v, c) => LUT[v] * BAKU_LIGHT[c]);
            const low = Math.min(...light);
            const [r, g, b] = light.map((v) => v - (low < 0.08 ? low - 6.25 * low * low : 0.04));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const sand = (onScreen(0x8c845e) + onScreen(0x9c9270)) / 2;
        assert.ok(Math.abs(sand - 0.193) <= 0.02, `the model gives the stored frame's sand back (${sand.toFixed(3)})`);
        for (const hex of Object.values(CIRCUITS.baku.terrain).filter((value) => value > 0xffff)) {
            assert.ok(onScreen(hex) <= BAKU_GROUND_MAX, `0x${hex.toString(16)} reads ${onScreen(hex).toFixed(3)}`);
        }
    });
}

const hash = createHash('sha256');
for (const kind of ['grass', 'gravel']) {
    for (const name of readdirSync(join(TEXTURES, kind)).filter((f) => f.endsWith('.jpg')).sort()) {
        hash.update(`${kind}/${name}\n`);
        hash.update(readFileSync(join(TEXTURES, kind, name)));
    }
}
const version = hash.digest('hex').slice(0, 8);
await check(`Game.js GROUND_TEXTURES_V is the files' hash (${version})`, () => {
    const source = readFileSync(join(ROOT, 'resources', 'js', 'game', 'Game.js'), 'utf8');
    const match = source.match(/const GROUND_TEXTURES_V = '([0-9a-f]{8})';/);
    assert.ok(match, 'Game.js: const GROUND_TEXTURES_V not found');
    assert.equal(match[1], version, `set GROUND_TEXTURES_V = '${version}'`);
});

await check('Game.js HDRI_V is the hash of each sky photograph, for every name a circuit or the rain can load', async () => {
    const source = readFileSync(join(ROOT, 'resources', 'js', 'game', 'Game.js'), 'utf8');
    const match = source.match(/const HDRI_V = ({[^}]*});/);
    assert.ok(match, 'Game.js: const HDRI_V not found');
    const versions = new Function(`return ${match[1]};`)();
    assert.ok(source.includes('`/game-hdri/${hdriName}.hdr?v=${HDRI_V[hdriName]}`'), 'Game.js loads the HDRI with its ?v=');
    const dir = join(ROOT, 'public', 'game-hdri');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.hdr'))) {
        const name = file.slice(0, -'.hdr'.length);
        const v = createHash('sha256').update(readFileSync(join(dir, file))).digest('hex').slice(0, 8);
        assert.equal(versions[name], v, `set HDRI_V.${name} = '${v}'`);
    }
    // Every name Game.js #setupEnvironment can ask for: visuals v2 (hdriFor, dry and wet) and the pre-wave path.
    const { CIRCUITS } = await import('../../resources/js/game/circuits.js');
    const { hdriFor } = await import('../../resources/js/game/weatherSky.js');
    const wanted = new Set(['sky_2k']);
    for (const circuit of Object.values(CIRCUITS)) {
        for (const name of [hdriFor(circuit, false), hdriFor(circuit, true), circuit.atmosphere.night === true ? null : circuit.atmosphere.hdri ?? 'sky_2k']) {
            if (name !== null) {
                wanted.add(name);
            }
        }
    }
    for (const name of wanted) {
        assert.ok(/^[0-9a-f]{8}$/.test(versions[name] ?? ''), `HDRI_V has no ?v= for '${name}'`);
    }
});

if (failures.length > 0) {
    console.error(`СЕЛФТЕСТ: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`СЕЛФТЕСТ ОК: ground textures, ${checks} checks, ?v=${version}.`);
