/**
 * The real nature (natureSession.js, realNature.js) on the CPU, with the shipped packs, on every circuit that has a line:
 *   - who gets it: a desktop with visuals v2 on High or Ultra, and Auto once it has driven the device and kept its first
 *     stage; never a phone, Low, Medium, a first start on Auto, or a circuit without the word;
 *   - the rule beside the road: its painted plants give way to real ones, its bodies stay where they are places;
 *   - every name of a line stands in its pack, every number of a draw is finite, no plant stands on the road;
 *   - low plants: at most 0.6 m within 8 m of the wall line, at most 1.2 m outside the wood, none on taken ground;
 *   - trees: where they stood and beside the road as high as they were; new ones no nearer than the line says; nothing new
 *     where the line keeps the view free;
 *   - the foliage guard's toggle takes the guarded trees, the drawn forest keeps its counts and its shadows;
 *   - the same nature in every build; dispose frees all of it and takes the ground's patches off;
 *   - an exception half way takes back all that was done, the drawn palms and hedges too.
 *
 *   node scripts/game/real-nature-selftest.mjs [--only=spa,monza] [--files=<folder of game-textures/real>]
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import * as THREE from 'three';

import { CIRCUITS, circuitFor, realNatureFor } from '../../resources/js/game/circuits.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { natureLine, nearRule } from '../../resources/js/game/natureSession.js';
import { natureTasks } from '../../resources/js/game/realNature.js';
import { outOfStep } from '../../resources/js/game/plantPlaces.js';
import { buildTerrain, createTerrainSampler } from '../../resources/js/game/terrain.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { tracksideTasks } from '../../resources/js/game/trackside.js';
import { buildVegetation, setFlickerSafeFoliage } from '../../resources/js/game/vegetation.js';

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const FILES = option('files') ?? 'public/game-textures/real';
const ONLY = option('only')?.split(',');
const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high' };

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

check('High, Ultra and a driven Auto have it; phones, Low, Medium, a first Auto and visuals v2 off do not', () => {
    const spa = circuitFor('spa');
    const session = { lowPower: false, visualsV2: true, quality: HIGH, qualityMemory: { known: false, stage: 0 } };
    const auto = { ...session, quality: { ...HIGH, adaptive: true, csmQuality: 'auto' } };
    assert.equal(realNatureFor(spa, session), 'wood');
    assert.equal(realNatureFor(spa, { ...session, quality: { ...HIGH, csmQuality: 'ultra' } }), 'wood');
    assert.equal(realNatureFor(spa, { ...auto, qualityMemory: { known: true, stage: 0 } }), 'wood');
    assert.equal(realNatureFor(spa, auto), null, 'the first start on a device');
    assert.equal(realNatureFor(spa, { ...auto, qualityMemory: { known: true, stage: 1 } }), null);
    assert.equal(realNatureFor(spa, { ...session, lowPower: true }), null);
    assert.equal(realNatureFor(spa, { ...session, visualsV2: false }), null);
    assert.equal(realNatureFor(spa, { ...session, quality: { ...HIGH, shadows: 'off' } }), null);
    assert.equal(realNatureFor(spa, { ...session, quality: { ...HIGH, postFx: false } }), null);
    for (const csmQuality of ['low', 'medium', 'auto', 'balanced']) {
        assert.equal(realNatureFor(spa, { ...session, quality: { ...HIGH, csmQuality } }), null);
    }
    assert.equal(realNatureFor(circuitFor('no-such-circuit'), session), null);
});

/** Every circuit's line, whole, with the track file. */
const circuits = [];
for (const [slug, circuit] of Object.entries(CIRCUITS)) {
    const own = (await import(`../../resources/js/game/nature/${circuit.nature}.js`)).default[slug];
    circuits.push({ slug, own, line: own && natureLine(own), file: JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')) });
}

check('the word of every circuit leads to its line', () => {
    assert.equal(circuits.length, 24);
    circuits.forEach(({ slug, own }) => assert.equal(own?.pack, CIRCUITS[slug].nature, slug));
});

check('the rule beside the road: painted plants under the ground, the places of a line where they were', () => {
    for (const { slug, line, file } of circuits) {
        const { near } = file.landmarks;
        const rule = nearRule(near, line);
        if (line.near === null) {
            assert.equal(rule, near, slug);
            continue;
        }
        assert.deepEqual(Object.keys(rule.k ?? {}), Object.keys(near.k ?? {}), `${slug}: every body has its numbers`);
        assert.equal(rule.b, 200, slug);
        assert.equal(rule.p.length > 0, line.parcels > 0 && near.p.length > 0, slug);
        for (const [name, kind] of [['s', 'shrub'], ['n', 'fern'], ['h', 'hedge']]) {
            if (near.k?.[name]) {
                assert.equal(rule.k[name][1] < 0, !line.rows[kind], `${slug}: ${kind}`);
            }
        }
        assert.deepEqual([rule.s, rule.a, rule.x], [near.s, near.a, near.x], `${slug}: its lane, fences and full windows stay`);
    }
});

if (!existsSync(`${FILES}/wood/plants.json`)) {
    console.log(`real-nature-selftest: ${checks} checks passed; no packs at ${FILES}, the nature itself NOT CHECKED`);
    process.exit(0);
}

const packs = new Map();
function pack(name) {
    if (!packs.has(name)) {
        const plants = JSON.parse(readFileSync(`${FILES}/${name}/plants.json`, 'utf8'));
        const raw = readFileSync(`${FILES}/${name}/plants.bin`);
        const starts = new Map();
        let vertex = 0;
        for (const shape of plants.shapes) {
            starts.set(vertex, shape);
            vertex += plants.levels[shape.level] * 4;
        }
        packs.set(name, { plants, data: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length), starts });
    }

    return packs.get(name);
}

/** @param {{fail?: number}} [options] fail: the build throws at this step */
function build({ slug, line, file }, { fail = 0 } = {}) {
    const style = circuitFor(slug);
    const circuit = { ...style, grassTint: line.grassTint ?? style.grassTint, look: { ...style.look, ...line.look }, terrain: { ...style.terrain, ...line.terrain } };
    const landmarks = { ...file.landmarks, near: nearRule(file.landmarks.near, line) };
    const options = { lowPower: false, quality: HIGH, landmarks, birds: false };
    const track = prepareTrack(file, circuit);
    const sampler = createTerrainSampler(track, circuit, options);
    const terrain = buildTerrain(track, circuit, sampler, options);
    const vegetation = buildVegetation(track, circuit, sampler, options);
    const grass = new THREE.MeshStandardMaterial();
    const trackGroup = new THREE.Group();
    trackGroup.add(vegetation.group);
    trackGroup.userData = { sampler, vegetation, terrain, surfaces: { terrain: terrain.materials.terrain, grass }, dispose() {} };
    if (Object.keys(line.rows).length > 0) {
        // The two materials that scenery.js clones, as decor.js has them.
        trackGroup.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true })), new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true })));
        const work = tracksideTasks(trackGroup, track, circuit, false, false, landmarks, { mine: Object.keys(line.rows).filter((kind) => kind !== 'dune' && kind !== 'bed') });
        while (!work.next().done);
    }
    const { plants, data } = pack(line.pack);
    const surfaces = [line.ground.open, line.ground.wood, line.ground.verge].filter(Boolean);
    const images = Object.fromEntries(['foliage', 'bark', 'far', ...surfaces, ...surfaces.map((name) => `${name}-n`)].map((name) => [name, { width: 4, height: 4 }]));
    const made = { trackGroup, vegetation, terrain, grass, track, sampler, circuit };
    const work = natureTasks({ trackGroup, track, circuit, line, files: { plants, data, images } });
    let step;
    let count = 0;
    do {
        step = ++count === fail ? work.throw(new Error('half way')) : work.next();
    } while (!step.done);

    return { ...made, group: step.value, steps: count };
}

/** Metres from the lap's middle line (its samples, 4 m apart), and that sample; far places: the samples of a coarse grid suffice. */
function nearestOn(track) {
    const cells = new Map();
    for (let i = 0; i < track.count; i++) {
        const key = `${Math.floor(track.xs[i] / 40)},${Math.floor(track.zs[i] / 40)}`;
        cells.set(key, [...(cells.get(key) ?? []), i]);
    }

    return (x, z) => {
        let best = { dist: Infinity, row: -1 };
        for (let a = -3; a <= 3; a++) {
            for (let b = -3; b <= 3; b++) {
                for (const i of cells.get(`${Math.floor(x / 40) + a},${Math.floor(z / 40) + b}`) ?? []) {
                    const dist = Math.hypot(x - track.xs[i], z - track.zs[i]);
                    if (dist < best.dist) {
                        best = { dist, row: i };
                    }
                }
            }
        }

        return best;
    };
}

const TREES = ['nature-road', 'nature-near', 'nature-mid', 'nature-far', 'nature-card'];
const said = [];
console.warn = (...parts) => said.push(parts.join(' '));

for (const one of circuits.filter(({ slug }) => !ONLY || ONLY.includes(slug))) {
    const { slug, line } = one;
    const { starts } = pack(line.pack);
    const wood = build(one);
    const { track, vegetation, group } = wood;
    const nearest = nearestOn(track);
    const { free, near, far } = vegetation.places;
    const each = (names, visit) => {
        for (const mesh of group.children.filter((child) => names.includes(child.name))) {
            const { array } = mesh.instanceMatrix;
            for (let n = 0; n < mesh.count; n++) {
                const at = n * 16;
                visit(array[at + 12], array[at + 14], array[at + 5], starts.get(mesh.geometry.attributes.aPlant.getX(n)), array[at + 13]);
            }
        }
    };

    check(`${slug}: every name is known, every number finite, something grows`, () => {
        assert.deepEqual(said.splice(0), []);
        for (const mesh of group.children.filter((child) => child.isInstancedMesh)) {
            for (const { array } of [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.attributes.aPlant]) {
                assert.ok(array.every(Number.isFinite), mesh.name);
            }
            assert.ok(mesh.instanceColor.array.every((c) => c >= 0 && c < 5), `${mesh.name}: colours`);
        }
        const { near: trees, low, hedge } = group.userData.stats;
        assert.ok(trees + low + hedge > 1000, JSON.stringify(group.userData.stats));
        assert.ok(near.length === 0 || trees >= near.length);
    });

    check(`${slug}: low plants keep their distance and their height, and stand on free ground`, () => {
        /** Grass may lean a step over the edge of the lane, a pad or a wall, no farther. */
        const byFree = (x, z) => free(x, z) || Array.from({ length: 72 }, (_, k) => (k / 36) * Math.PI).some((a) => free(x + Math.cos(a) * 1.2, z + Math.sin(a) * 1.2));
        // What the line plays of today's rows stands where scenery.js proved the ground.
        const rows = Object.keys(line.rows).some((kind) => !['palm', 'hedge', 'dune'].includes(kind));
        /** A sliver of free ground, or two parts of the lap that meet behind one wall: a handful in a hundred thousand. */
        const odd = [];
        const most = Math.max(1.2, ...(line.under?.plants ?? []).map(({ tall }) => tall));
        each(['nature-low', 'nature-clump'], (x, z, scale, shape) => {
            const { dist, row } = nearest(x, z);
            const tall = shape.height * scale;
            if (row < 0) {
                // Between the farthest of the near trees: beyond the cells that were asked.
                assert.ok(tall <= most);

                return;
            }
            const wall = Math.min(track.wallLeft[row], track.wallRight[row]);
            // The samples are 4 m apart and a bend shortens the way: 0.6 m of tolerance.
            assert.ok(dist > track.halfWidths[row] + 4, `a plant ${dist.toFixed(2)} m from the middle of a road ${track.halfWidths[row]} m wide each way`);
            assert.ok(tall <= 1.2 || (tall <= most && dist > 40), `${tall.toFixed(2)} m high at ${dist.toFixed(1)} m`);
            if (!rows) {
                assert.ok(dist > wall, `a plant ${dist.toFixed(2)} m from the middle, the wall at ${wall}: ${shape.kind} at ${x.toFixed(1)}, ${z.toFixed(1)}, row ${row}`);
                assert.ok(tall <= 0.6 || dist > wall + 8 - 0.6, `${tall.toFixed(2)} m high, ${(dist - wall).toFixed(2)} m behind the wall`);
                if (dist < wall + 2 - 0.6 || !byFree(x, z)) {
                    odd.push(`${shape.kind} ${x.toFixed(1)}, ${z.toFixed(1)}`);
                }
            }
        });
        assert.ok(odd.length <= 5, odd.slice(0, 9).join('; '));
    });

    check(`${slug}: trees stand where the drawn ones stand, as high beside the road; new ones farther out`, () => {
        const places = new Map([...near, ...far].map((p) => [`${Math.fround(p.x)},${Math.fround(p.z)}`, p]));
        const palms = line.rows.palm ? wood.trackGroup.getObjectByName('scenery').userData.plants.filter(({ kind }) => kind === 'palm').length : 0;
        const stepped = outOfStep(near, { track, full: line.full, free }).filter(({ shift }) => shift !== undefined).length;
        const OLD = { conifer: 10.4, deciduous: 8.9, shrub: 1.8 };
        let fresh = 0;
        let moved = 0;
        let young = 0;
        each(TREES, (x, z, scale, shape) => {
            const p = places.get(`${x},${z}`);
            if (!p) {
                const { dist } = nearest(x, z);
                // A thicket stands round its first tree, which keeps 6 m more than `from`.
                const wide = Math.max(0, (line.plant?.group?.[1] ?? 0) - 6);
                // Rows out of step and the palms of scenery.js stand nearer; everybody else is new and keeps away. The way is measured to every second sample: a metre.
                // Where the line closes the wood (`thick`) new ones stand round a tree of that stretch, from the stretch's own distance on.
                // On a slope the line names, young ones stand under the road above.
                const slope = line.slopes.find(({ at, from, to }) => {
                    let away = Infinity;
                    for (let row = Math.floor(at[0] / track.spacing) - 1; row <= at[1] / track.spacing + 1; row++) {
                        away = Math.min(away, Math.hypot(x - track.xs[row], z - track.zs[row]));
                    }
                    return away < to + 5 && dist > from - 1.5;
                });
                if (slope && dist < line.fillFrom - 1) {
                    young++;
                    return;
                }
                const closer = line.thick.find(({ at }) => near.some((tree) => tree.row * track.spacing >= at[0] && tree.row * track.spacing <= at[1] && Math.hypot(tree.x - x, tree.z - z) < 13.1));
                if (dist < (line.plant ? line.plant.from - wide : closer?.from ?? line.fillFrom) - 1) {
                    moved++;
                } else {
                    fresh++;
                }

                return;
            }
            if (p.dist < line.keepHeight) {
                const today = OLD[p.kind] * p.s * wood.circuit.look.treeScale;
                assert.ok(scale * shape.height > 0.75 * today && scale * shape.height < 1.4 * today, `${shape.name} ${(scale * shape.height).toFixed(1)} m high, today's ${today.toFixed(1)} m before its jitter`);
            }
        });
        assert.equal(young > 60, line.slopes.length > 0, `${young} young trees on the line's slopes`);
        assert.ok(moved <= palms + stepped, `${moved} trees near the road that stood nowhere`);
        assert.ok(line.fill[0] === 0 || far.length < 1000 || fresh > far.length, `${fresh} new trees`);
    });

    if (near.some(({ guard }) => guard)) {
        check(`${slug}: „Без мигащи ефекти“ takes the guarded trees, as it takes the drawn ones`, () => {
            const drawn = () => group.children.filter((mesh) => TREES.slice(0, 3).includes(mesh.name)).reduce((sum, mesh) => sum + mesh.count, 0);
            const all = drawn();
            setFlickerSafeFoliage(wood.trackGroup, true);
            assert.equal(all - drawn(), near.filter(({ guard }) => guard).length);
            setFlickerSafeFoliage(wood.trackGroup, false);
            assert.equal(drawn(), all);
        });
    }

    if (near.length > 0) {
        check(`${slug}: the drawn forest keeps its counts and shadows, and the camera finds nothing to draw`, () => {
            const old = vegetation.group.children.filter((mesh) => mesh.isInstancedMesh && /^forest-(?!billboards)/.test(mesh.name));
            assert.ok(old.length > 0);
            for (const mesh of old) {
                const { count } = mesh;
                assert.ok(count > 0);
                mesh.onBeforeRender();
                assert.equal(mesh.count, 0);
                mesh.onAfterRender();
                assert.equal(mesh.count, count);
            }
            assert.ok(group.children.every((mesh) => !mesh.castShadow));
        });
    }

    check(`${slug}: the same in every build, and dispose frees all of it`, () => {
        const again = build(one);
        assert.equal(again.group.children.length, group.children.length);
        again.group.children.forEach((mesh, n) => {
            const first = group.children[n];
            assert.equal(mesh.name, first.name);
            if (mesh.isInstancedMesh) {
                assert.ok(Buffer.from(mesh.instanceMatrix.array.buffer).equals(Buffer.from(first.instanceMatrix.array.buffer)), mesh.name);
                assert.ok(Buffer.from(mesh.instanceColor.array.buffer).equals(Buffer.from(first.instanceColor.array.buffer)), mesh.name);
                assert.ok(Buffer.from(mesh.geometry.attributes.aPlant.array.buffer).equals(Buffer.from(first.geometry.attributes.aPlant.array.buffer)), mesh.name);
            }
        });
        let freed = 0;
        const draws = again.group.children.length;
        again.group.children.forEach((mesh) => mesh.geometry.addEventListener('dispose', () => freed++));
        const { terrain, grass } = again;
        assert.equal(hasPatch(terrain.materials.terrain, 'nature-ground'), line.ground.cover !== 'none');
        assert.equal(hasPatch(grass, 'nature-ground'), line.ground.cover === 'all');
        again.trackGroup.userData.dispose();
        assert.equal(freed, draws);
        assert.ok(!hasPatch(terrain.materials.terrain, 'nature-ground') && !hasPatch(grass, 'nature-ground') && !terrain.mesh.geometry.attributes.aNature);
        assert.equal(again.group.parent, null);
    });
}

const broken = circuits.filter(({ slug }) => ['spa', 'miami'].includes(slug) && (!ONLY || ONLY.includes(slug)));
for (const one of broken) {
    check(`${one.slug}: an exception at any step leaves the drawn plants as they were`, () => {
        const { steps } = build(one);
        for (const fail of [2, 4, steps >> 1, steps - 1]) {
            let left = null;
            const { add } = THREE.Group.prototype;
            // The track's group is out of reach when the build throws: the first group that takes the forest is it.
            THREE.Group.prototype.add = function (...children) {
                left ??= children[0]?.name === 'vegetation' ? this : null;

                return add.apply(this, children);
            };
            try {
                assert.throws(() => build(one, { fail }), /half way/);
            } finally {
                THREE.Group.prototype.add = add;
            }
            assert.equal(left.getObjectByName('real-nature'), undefined);
            const { surfaces, vegetation } = left.userData;
            assert.ok(!hasPatch(surfaces.terrain, 'nature-ground') && !hasPatch(surfaces.grass, 'nature-ground'), `step ${fail}`);
            assert.ok(vegetation.group.children.every((mesh) => mesh.visible));
            for (const mesh of vegetation.group.children.filter((child) => child.isInstancedMesh)) {
                const { count } = mesh;
                mesh.onBeforeRender();
                assert.equal(mesh.count, count, 'the forest draws again');
            }
            assert.ok((left.getObjectByName('scenery')?.children ?? []).every((mesh) => mesh.visible), 'the palms and hedges stand again');
        }
    });
}

console.log(`real-nature-selftest: ${checks} checks passed`);
