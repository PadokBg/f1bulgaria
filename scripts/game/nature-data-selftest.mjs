/**
 * The data of the real nature (resources/js/game/nature/*.js) against the packs it names
 * (public/game-textures/real/<pack>): 24 circuits, five packs, no browser.
 *
 *   node scripts/game/nature-data-selftest.mjs [public folder]
 *
 * Shares give 100, every name stands in its pack, heights fit the shapes and what stands today, clear bands and full
 * windows hold, colours are linear numbers, every pack holds under its limit and its bytes decode.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import broad from '../../resources/js/game/nature/broad.js';
import { NATURE_DEFAULTS } from '../../resources/js/game/nature/defaults.js';
import dry from '../../resources/js/game/nature/dry.js';
import palm from '../../resources/js/game/nature/palm.js';
import sand from '../../resources/js/game/nature/sand.js';
import wood from '../../resources/js/game/nature/wood.js';

const PUBLIC = (process.argv[2]?.startsWith('--') ? undefined : process.argv[2]) ?? fileURLToPath(new URL('../../public', import.meta.url));
const ROOT = `${PUBLIC}/game-textures/real`;
const PACKS = { wood, broad, palm, dry, sand };
const CALENDAR = [
    'albert_park', 'americas', 'bahrain', 'baku', 'catalunya', 'hungaroring', 'imola', 'interlagos', 'jeddah', 'losail', 'marina_bay', 'miami',
    'monaco', 'monza', 'red_bull_ring', 'rodriguez', 'shanghai', 'silverstone', 'spa', 'suzuka', 'vegas', 'villeneuve', 'yas_marina', 'zandvoort',
];
const PACK_LIMIT = 3_200_000;
const PHONE_LIMIT = 230_000;
const FIELDS = new Set([
    'pack', 'trees', 'stood', 'keepHeight', 'detail', 'road', 'fill', 'fillFrom', 'thick', 'slopes', 'sea', 'plant', 'turning', 'leaf', 'low', 'under', 'ground', 'grassTint', 'verge', 'terrain',
    'parcels', 'near', 'beside', 'round', 'stem', 'sink', 'banks', 'people', 'mown', 'sheen', 'kerb', 'hills', 'rows', 'full', 'clear', 'night', 'look', 'mist', 'light', 'keyShift', 'sky', 'bands', 'tier',
]);

let failed = 0;
let passed = 0;
function test(name, body) {
    try {
        body();
        passed++;
        console.log(`ok   ${name}`);
    } catch (error) {
        failed++;
        console.log(`FAIL ${name}\n     ${error.message.split('\n').slice(0, 4).join('\n     ')}`);
    }
}
const read = (file) => JSON.parse(readFileSync(`${ROOT}/${file}`, 'utf8'));
const files = Object.fromEntries(Object.keys(PACKS).map((pack) => [pack, { plants: read(`${pack}/plants.json`), phone: read(`${pack}/phone.json`) }]));
const lines = Object.entries(PACKS).flatMap(([pack, circuits]) => Object.entries(circuits).map(([slug, line]) => ({ slug, pack, line })));
/** A kind (`oak`) or one tree of it (`oak-b`), at a level. */
const shapesOf = (plants, kind, level) => plants.shapes.filter((shape) => shape.level === level && (shape.kind === kind || shape.name === kind));
const each = (body) => lines.forEach(({ slug, pack, line }) => body(line, files[pack].plants, slug, files[pack].phone));
const hundred = (list) => list.reduce((sum, { share }) => sum + share, 0);
const isTint = (tint) => Array.isArray(tint) && tint.length === 3 && tint.every((x) => Number.isFinite(x) && x >= 0.3 && x <= 2.2);

test('24 circuits, each in one pack, no unknown field', () => {
    assert.deepEqual(lines.map(({ slug }) => slug).sort(), CALENDAR);
    each((line, _, slug) => {
        assert.equal(line.pack, lines.find((l) => l.slug === slug).pack, slug);
        Object.keys(line).forEach((field) => assert.ok(FIELDS.has(field), `${slug}: field ${field}`));
        assert.ok(line.sheen === undefined || (line.sheen >= 0 && line.sheen <= 1), `${slug}: sheen ${line.sheen}`);
    });
});

test('shares give 100: trees, low plants, what grows between the trees', () => {
    each((line, _, slug) => {
        assert.equal(hundred(line.trees), 100, `${slug} trees`);
        assert.equal(hundred(line.low.plants), 100, `${slug} low`);
        if (line.under) {
            assert.equal(hundred(line.under.plants), 100, `${slug} under`);
        }
        [...line.trees, ...line.low.plants, ...(line.under?.plants ?? [])].forEach(({ share }) => assert.ok(Number.isInteger(share) && share > 0, slug));
    });
});

test('every tree stands in its pack at every level, every low plant and ground too', () => {
    each((line, plants, slug) => {
        for (const { kind } of line.trees) {
            for (const level of ['near', 'mid', 'far', 'card']) {
                assert.ok(shapesOf(plants, kind, level).length > 0, `${slug}: ${kind} ${level}`);
            }
        }
        for (const { name } of [...line.low.plants, ...(line.under?.plants ?? [])]) {
            const form = line.low.shapes?.[name] ?? name;
            assert.ok(shapesOf(plants, form, 'low').length + shapesOf(plants, form, 'clump').length + shapesOf(plants, form, 'hedge').length > 0, `${slug}: ${name}`);
        }
        (line.turning?.kinds ?? []).forEach((kind) => assert.ok(line.trees.some((tree) => tree.kind === kind || tree.kind.startsWith(`${kind}-`)), `${slug}: turning ${kind}`));
        for (const part of ['verge', 'open', 'wood', 'bank']) {
            const name = line.ground[part];
            if (name !== undefined) {
                assert.ok(plants.ground[name], `${slug}: ground ${name}`);
            }
        }
        // Two pictures of the ground at a time: the material has places for two.
        assert.ok(new Set(['verge', 'open', 'wood', 'bank'].map((part) => line.ground[part]).filter(Boolean)).size <= 2, `${slug}: more than two grounds`);
        assert.ok(['all', 'beds', 'none', undefined].includes(line.ground.cover), slug);
    });
});

test('a phone has a picture for every tree of a circuit, and its open land', () => {
    each((line, plants, slug, phone) => {
        assert.ok(phone.ground[line.ground.open], `${slug}: ${line.ground.open} at 512`);
        for (const { kind } of line.trees) {
            const own = shapesOf(plants, kind, 'near')[0].kind;
            const picture = shapesOf(phone, kind, 'near')[0] ?? shapesOf(phone, phone.like[kind] ?? '', 'near')[0] ?? shapesOf(phone, own, 'near')[0] ?? shapesOf(phone, phone.like[own] ?? '', 'near')[0];
            assert.ok(picture, `${slug}: ${kind} has no picture and no likeness`);
            assert.ok(shapesOf(phone, picture.name ?? picture.kind, 'card').length > 0, `${slug}: ${kind} card`);
        }
    });
});

test('trees stand near the height they were built at: 0.36 to 1.6 of it', () => {
    each((line, plants, slug) => {
        for (const { kind, height: [low, high] } of line.trees) {
            assert.ok(low > 0 && low < high, `${slug}: ${kind}`);
            const built = shapesOf(plants, kind, 'near').map((shape) => shape.height);
            assert.ok(low / Math.min(...built) >= 0.36 && high / Math.max(...built) <= 1.6, `${slug}: ${kind} ${low}-${high} m, built ${built}`);
        }
    });
});

/** Every tree of these stands farther out than NATURE_DEFAULTS.keepHeight: its height is the map's. */
const FAR_ONLY = ['silverstone', 'shanghai', 'americas', 'marina_bay'];

test('the wood as a whole is as high as today: its middle within 15 % where trees stand beside the road', () => {
    const off = [];
    each((line, _, slug) => {
        // A place beside the road keeps its height: a kind of quite another one has to stand behind it.
        if (line.stood && line.keepHeight !== 0) {
            line.trees.filter((tree) => (tree.from ?? 0) < 88).forEach(({ kind, height }) => {
                const ratio = (height[0] + height[1]) / 2 / line.stood[1];
                assert.ok(ratio >= 0.68 && ratio <= 1.4, `${slug}: ${kind} is ${ratio.toFixed(2)} of what stands there`);
            });
        }
    });
    each((line, _, slug) => {
        if (!line.stood || line.keepHeight === 0 || FAR_ONLY.includes(slug)) {
            return;
        }
        const [low, middle, high] = line.stood;
        assert.ok(low < middle && middle < high, slug);
        // Trees that stand only far out do not count for the road's shade.
        const near = line.trees.filter((tree) => (tree.from ?? 0) < 88);
        const mean = near.reduce((sum, tree) => sum + tree.share * (tree.height[0] + tree.height[1]) / 2, 0) / hundred(near);
        if (Math.abs(mean / middle - 1) > 0.15) {
            off.push(`${slug}: ${mean.toFixed(1)} m against ${middle} m today`);
        }
    });
    assert.equal(off.join('; '), '');
});

test('clear bands: nothing over 0.6 m in the first 8 m behind the wall, 1.2 m behind them; higher only 60 m out and more', () => {
    each((line, _, slug) => {
        const bands = line.bands ?? NATURE_DEFAULTS.bands;
        bands.forEach((band, i) => {
            assert.ok(band.from >= 2 && band.from < band.to && (i === 0 || band.from === bands[i - 1].to), slug);
            assert.ok(band.tall <= (band.to <= 8 ? 0.6 : 1.2), `${slug}: band ${band.from}`);
        });
        line.low.plants.forEach(({ name, tall }) => assert.ok(tall > 0 && tall <= 1.2, `${slug}: ${name} ${tall}`));
        // Spa stands as the trial read it on the strong PC: no tree of it is nearer than 51 m.
        (slug === 'spa' ? [] : line.under?.plants ?? []).forEach(({ name, tall, from = 0 }) => assert.ok(tall <= 1.2 || from >= 60, `${slug}: ${name} ${tall} m from ${from}`));
        assert.ok((line.fillFrom ?? NATURE_DEFAULTS.fillFrom) >= 88, `${slug}: new trees before 88 m`);
        assert.ok((line.keepHeight ?? NATURE_DEFAULTS.keepHeight) >= 88 || ['spa', 'vegas'].includes(slug), `${slug}: keepHeight`);
    });
});

test('full windows are windows of 500 m, clear stretches have a side, a reach and a reason', () => {
    each((line, _, slug) => {
        (line.full ?? []).forEach((window, i, all) => assert.ok(window % 500 === 0 && window >= 0 && window < 7500 && (i === 0 || window > all[i - 1]), `${slug}: ${window}`));
        for (const { at, side, within, tall, why } of line.clear ?? []) {
            assert.ok(at === null || (at.length === 2 && at.every((m) => m >= 0 && m < 7500)), slug);
            assert.ok(['left', 'right', 'both'].includes(side) && within > 0 && tall >= 0 && tall <= 1.2 && why.length > 5, slug);
        }
    });
    const by = Object.fromEntries(lines.map(({ slug, line }) => [slug, line]));
    assert.deepEqual(by.monza.full, [500, 4000, 4500, 5000]);
    assert.equal(by.baku.full.length, 12);
    assert.equal(by.monza.detail.near, 45);
    assert.equal(by.villeneuve.detail.near, 45);
});

test('thick stretches lie on the lap, no nearer than the quiet of a full window, and beside the road leaves only get darker', () => {
    each((line, _, slug) => {
        // What the line says for one tier alone: more such stretches on Medium.
        const medium = line.tier?.medium?.thick ?? [];
        assert.deepEqual(Object.keys(line.tier ?? {}), medium.length > 0 ? ['medium'] : [], slug);
        (line.thick ?? []).forEach((part) => assert.ok(medium.length === 0 || medium.includes(part), `${slug}: Medium keeps every stretch`));
        for (const { at: [from, to], side, from: least, fill, tall = 1 } of [...(line.thick ?? []), ...medium]) {
            assert.ok(from >= 0 && from < to && to < 7500 && to - from <= 800, `${slug}: ${from} to ${to}`);
            assert.ok(['left', 'right', 'both'].includes(side) && least > NATURE_DEFAULTS.quiet.within && least < NATURE_DEFAULTS.fillFrom && Number.isInteger(fill) && fill > 0 && fill <= 8 && tall >= 0.5 && tall <= 1, slug);
        }
        const tone = line.beside?.tone ?? NATURE_DEFAULTS.beside.tone;
        assert.ok(tone >= 0.5 && tone <= 1, slug);
    });
});

test('slopes: a stretch of the lap, a side, nearer to the road above than to the one under it', () => {
    each((line, _, slug) => {
        for (const { at: [from, to], side, from: least, to: most, keep, clump, kinds } of line.slopes ?? []) {
            assert.ok(from >= 0 && from < to && to < 7500 && to - from <= 300, `${slug}: ${from} to ${to}`);
            assert.ok(['left', 'right'].includes(side) && least >= 30 && least < most && most <= 80 && keep >= least, slug);
            assert.ok(clump >= 8 && kinds.length === 2 && kinds.every(([kind, tone]) => line.trees.some((tree) => tree.kind === kind) && tone > 0.5 && tone < 1.5), slug);
        }
    });
});

test('rows: kinds of plantPlaces.js, played by kinds of the pack, soft ones no closer than 2 m', () => {
    each((line, plants, slug) => {
        for (const [place, { kind, plants: names, pace, ground }] of Object.entries(line.rows ?? {})) {
            assert.ok(['palm', 'hedge', 'shrub', 'fern', 'reeds', 'marram', 'bed', 'grass', 'dune'].includes(place), `${slug}: ${place}`);
            if (place === 'dune') {
                assert.ok(plants.ground[ground], slug);
            } else if (names) {
                names.forEach((name) => assert.ok(shapesOf(plants, name, 'low').length > 0, `${slug}: ${name}`));
                assert.ok(pace >= 2, slug);
            } else {
                assert.ok(shapesOf(plants, kind, place === 'palm' ? 'near' : 'hedge').length > 0, `${slug}: ${kind}`);
            }
        }
        assert.equal(line.near === null, Boolean(line.rows?.shrub || line.rows?.bed), `${slug}: near`);
    });
});

test('a line that says itself who takes which ground names only what it has', () => {
    each((line, plants, slug) => {
        const names = [...Object.values(line.low.grow ?? {}).flatMap((ground) => ground.plants ?? ground), ...(line.under?.mix ?? [])].flatMap(({ name, or }) => (or ? [name, or] : [name]));
        names.forEach((name) => {
            const form = line.low.shapes?.[name] ?? name;
            assert.ok(shapesOf(plants, form, 'low').length + shapesOf(plants, form, 'clump').length > 0, `${slug}: ${name}`);
            assert.ok([...line.low.plants, ...(line.under?.plants ?? [])].some((plant) => plant.name === name && plant.tone), `${slug}: ${name} has no tone`);
        });
        (line.trees.some(({ odds }) => odds) ? line.trees : []).forEach(({ kind, odds, by }) => assert.ok(by > 0 && (odds === undefined || odds[0] < 1), `${slug}: ${kind}`));
    });
});

test('colours: linear tints between 0.3 and 2, a palette of five, the verge without mint', () => {
    each((line, _, slug) => {
        [...line.trees.map((tree) => tree.tint ?? [1, 1, 1]), ...line.low.plants.map((plant) => plant.tone), ...(line.under?.plants ?? []).map((plant) => plant.tone), ...(line.turning?.tints ?? []), ...(line.night ? [line.night.tint] : [])]
            .forEach((tint) => assert.ok(isTint(tint), `${slug}: ${tint}`));
        assert.deepEqual(Object.keys(line.ground.palette), ['green', 'straw', 'rust', 'needles', 'moss'], slug);
        for (const [name, [r, g, b]] of Object.entries(line.ground.palette)) {
            assert.ok([r, g, b].every((x) => x > 0.02 && x < 0.55) && b < r, `${slug}: ${name}`);
            assert.ok(g <= r * 1.9, `${slug}: ${name} is too green`);
        }
        if (line.turning) {
            assert.ok(line.turning.share > 0 && line.turning.share <= 0.35 && [].concat(line.turning.strong)[0] <= line.turning.share, slug);
        }
        if (line.night) {
            assert.equal(line.mist, undefined, `${slug}: mist at night`);
            assert.equal(line.sky, undefined, `${slug}: a day's sky at night`);
        }
    });
});

test('mist, exposure, look and sky lie in their ranges; no two circuits have the same clouds', () => {
    const seeds = new Map();
    each((line, _, slug) => {
        const [most] = line.mist ?? NATURE_DEFAULTS.mist;
        assert.ok(most >= 0 && most <= 0.6, slug);
        // One number, or one a camera (atmosphere.js: chase, onboard, tv).
        const shifts = typeof line.keyShift === 'object' ? Object.entries(line.keyShift) : [['all', line.keyShift ?? 0]];
        for (const [camera, shift] of shifts) {
            assert.ok(['all', 'chase', 'onboard', 'onboard-pilot', 'tv'].includes(camera) && shift >= 0 && shift <= 0.4, `${slug}: ${camera}`);
        }
        assert.ok((line.sky?.tv ?? 0) >= 0 && (line.sky?.tv ?? 0) <= 1, slug);
        assert.ok(line.look.fog.density > 0.5 && line.look.fog.density <= 1.5 && line.look.grade.sat <= 1 && line.look.grade.contrast <= 1.05, slug);
        if (line.sky && !['spa', 'monza'].includes(slug)) {
            assert.ok(['cumulus', 'ceiling'].includes(line.sky.mood) && Number.isFinite(line.sky.seedShift), slug);
            assert.ok(!seeds.has(line.sky.seedShift), `${slug} and ${seeds.get(line.sky.seedShift)}`);
            seeds.set(line.sky.seedShift, slug);
        }
    });
});

/** Bytes, table and decode of one file of shapes. */
function checkShapes(name, index, bin) {
    let quads = 0;
    for (const shape of index.shapes) {
        const label = `${name}: ${shape.name ?? shape.kind} ${shape.level}`;
        assert.ok(shape.quads > 0 && shape.quads <= index.levels[shape.level], label);
        assert.ok(shape.height > 0 && shape.radius > 0 && shape.scale > 0, label);
        for (let i = quads * 4; i < (quads + shape.quads) * 4; i++) {
            const o = i * 16;
            const y = shape.offset[1] + (bin.readUInt16LE(o + 2) / 65535) * shape.scale;
            assert.ok([0, 1, 2, 4].includes(bin.readUInt8(o + 7)), `${label}: matter`);
            assert.ok(y > -2 && y < shape.height * 1.25 + 0.35, `${label}: a corner at ${y.toFixed(2)} m of ${shape.height}`);
        }
        quads += shape.quads;
    }
    assert.equal(bin.length, quads * 64, `${name}: bytes`);
}

for (const pack of Object.keys(PACKS)) {
    test(`pack ${pack}: under ${PACK_LIMIT / 1e6} MB, every file there, shapes decode, the phone's under ${PHONE_LIMIT / 1e3} kB`, () => {
        const { plants, phone } = files[pack];
        assert.equal(plants.pack, pack);
        checkShapes(pack, plants, readFileSync(`${ROOT}/${pack}/plants.bin`));
        checkShapes(`${pack}, phone`, phone, readFileSync(`${ROOT}/${pack}/phone.bin`));
        const own = ['foliage.webp', 'bark.webp', 'far.webp', 'plants.bin', 'plants.json'].map((file) => `${pack}/${file}`);
        const load = (line) => [...own, ...[...new Set(['verge', 'open', 'wood', 'bank'].map((part) => line.ground[part]).filter(Boolean))].flatMap((name) => [`${plants.ground[name].file}.webp`, `${plants.ground[name].file}-n.webp`])];
        const bytes = (list) => list.reduce((sum, file) => {
            assert.ok(existsSync(`${ROOT}/${file}`), file);

            return sum + statSync(`${ROOT}/${file}`).size;
        }, 0);
        const all = bytes([...new Set([...own, ...Object.values(plants.ground).filter((g) => g.file.startsWith(`${pack}/`)).flatMap((g) => [`${g.file}.webp`, `${g.file}-n.webp`])])]);
        const loads = Object.entries(PACKS[pack]).map(([slug, line]) => [slug, bytes(load(line))]);
        const small = bytes(['phone.webp', 'phone.bin', 'phone.json'].map((file) => `${pack}/${file}`));
        console.log(`     ${pack}: ${all} bytes; a circuit loads ${Math.max(...loads.map(([, n]) => n))} at most; phone ${small}, grounds ${bytes(Object.values(phone.ground).map((g) => `${g.file}.webp`))}`);
        assert.ok(all <= PACK_LIMIT, `${all} bytes`);
        loads.forEach(([slug, n]) => assert.ok(n <= PACK_LIMIT, `${slug} loads ${n}`));
        assert.ok(small <= PHONE_LIMIT, `phone ${small}`);
        assert.equal(Object.keys(phone.ground).length >= 2, true, 'two grounds for the phone');
    });
}

test('the closed crowns: every broad-leaved tree that stands within 45 m of a road has one', () => {
    for (const slug of ['monza', 'villeneuve', 'imola', 'hungaroring', 'catalunya', 'interlagos', 'rodriguez', 'monaco', 'baku']) {
        const { pack, line } = lines.find((l) => l.slug === slug);
        for (const { kind, from = 0 } of line.trees) {
            const own = shapesOf(files[pack].plants, kind, 'near')[0].kind;
            if (from < 45 && !['cypress', 'juniper', 'sugi', 'date', 'royal', 'coco', 'fan', 'hawthorn'].includes(own)) {
                assert.ok(shapesOf(files[pack].plants, kind, 'road').length > 0, `${slug}: ${kind}`);
            }
        }
    }
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
