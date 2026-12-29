/**
 * The light nature: the photographed wood, land and sky of the phone and the
 * Low desktop (lightNature.js, vegetation.js buildLightWood, atmosphere.js
 * wearClouds).
 *
 *   node scripts/game/light-nature-selftest.mjs
 *
 * - Data: a line for each of the 24 circuits; shares give 100, every kind has
 *   a picture, every file it names is there and within its bytes; the line is
 *   the packs' data (nature/<pack>.js) where that stands in the tree.
 * - Who gets it: tiers P and L with visuals v2. Nobody else, rescue never.
 * - The wood: the trees stand where the drawn ones stood, as high (a tenth)
 *   up to 88 m from the road; what is new stands 88 m and more from every
 *   part of the lap. The guard's levels hide the same trees.
 * - Cost, circuit by circuit, against the drawn wood of the same build: fewer
 *   triangles, no more draws than one more than it, no program more; plants
 *   are drawn after what is solid, along the lap. Two builds are equal.
 * - A picture that does not come leaves the drawn wood of the same program;
 *   so does a light.json of another deploy. Planting asks for no method that
 *   Safari 15.0 does not have (an exception there ends the load).
 * - Colours: as they show behind a phone's tone curve no crown is teal and
 *   none brown, and the fog has the sky's tone in rain and without a composer.
 * - Low keeps the shade it had: the drawn crowns cast it and are not seen.
 * - The land's text takes its photographs without a relink; everything is
 *   disposed once.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';

import * as THREE from 'three';

import { FOG_UNIFORMS, PRESETS, createAtmosphere } from '../../resources/js/game/atmosphere.js';
import { CIRCUITS, circuitFor, frontsFor } from '../../resources/js/game/circuits.js';
import { assertPlays, calmCircuit, groundUrl, LAND_SCALE, lightFiles, lightNatureFor, lightTrees, lightWalls, loadLightNature, patchLand, rainTint, shadeFloor, skyUrl, wearFronts } from '../../resources/js/game/lightNature.js';
import { frontUrls } from '../../resources/js/game/natureFiles.js';
import { LIGHT_NATURE } from '../../resources/js/game/lightNatureData.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { grandstandRings } from '../../resources/js/game/mesh.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { buildVegetation, setFlickerSafeFoliage, setRescueFoliage } from '../../resources/js/game/vegetation.js';

let checks = 0;
function check(name, test) {
    const note = test();
    checks++;
    console.log(`✓ ${name}${note ? `\n    ${note}` : ''}`);
}

const PHONE = { lowPower: true, quality: { shadows: 'low', postFx: false, csmQuality: 'low' } };
const LOW = { quality: { shadows: 'low', postFx: false, csmQuality: 'low' } };
const SLUGS = Object.keys(CIRCUITS);
const FLAT = { heightAt: () => 0 };
const root = 'public/game-textures/real';
const packs = new Map();
const filesOf = (pack) => {
    if (!packs.has(pack)) {
        packs.set(pack, JSON.parse(readFileSync(`${root}/${pack}/light.json`, 'utf8')));
    }
    return lightFiles(packs.get(pack), null);
};
const circuits = new Map();
function circuitOf(slug) {
    if (!circuits.has(slug)) {
        const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
        const track = prepareTrack(data, circuitFor(slug));
        circuits.set(slug, { data, track, stands: grandstandRings(track, circuitFor(slug), track.pitLane) });
    }
    return circuits.get(slug);
}
function build(slug, tier, nature) {
    const { data, track, stands } = circuitOf(slug);
    const circuit = nature ? calmCircuit(circuitFor(slug), nature.line) : circuitFor(slug);
    return buildVegetation(track, circuit, FLAT, { ...tier, birds: false, landmarks: data.landmarks, stands, nature });
}
const light = (slug) => ({ line: LIGHT_NATURE[slug], files: filesOf(LIGHT_NATURE[slug].pack) });
const isTree = (mesh) => mesh.name.startsWith('forest-');
const matrix = new THREE.Matrix4();
/** Every tree a build holds, drawn now or not: place and height. `heightOf`: metres of the unit geometry. */
function treesOf(vegetation, drawnOnly = false) {
    const out = [];
    for (const mesh of vegetation.group.children.filter((each) => isTree(each) && !each.userData.shade)) {
        for (let n = 0; n < (drawnOnly ? mesh.count : mesh.userData.flickerGuard?.full ?? mesh.count); n++) {
            mesh.getMatrixAt(n, matrix);
            const e = matrix.elements;
            out.push({ key: `${e[12].toFixed(2)} ${e[14].toFixed(2)}`, x: e[12], z: e[14], scale: e[5], name: mesh.name });
        }
    }
    return out;
}
const cost = (vegetation) => vegetation.group.children.reduce((sum, mesh) => {
    const { index, attributes } = mesh.geometry;
    return { draws: sum.draws + (mesh.count > 0 ? 1 : 0), triangles: sum.triangles + (mesh.count * (index ?? attributes.position).count) / 3 };
}, { draws: 0, triangles: 0 });
/** The texts and the settings a material links with: two of the same are one program. */
function programOf(mesh, material = mesh.material) {
    const shader = { vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader, uniforms: {}, defines: {} };
    material.onBeforeCompile(shader, null);
    return [material.type, material.customProgramCacheKey(), material.vertexColors, material.alphaToCoverage, shader.vertexShader, shader.fragmentShader].join('|');
}
const programs = (vegetation) => new Set(vegetation.group.children.map((mesh) => programOf(mesh)));
const nearestOf = ({ xs, zs, count }, { x, z }) => {
    let best = Infinity;
    for (let i = 0; i < count; i++) {
        best = Math.min(best, (xs[i] - x) ** 2 + (zs[i] - z) ** 2);
    }
    return Math.sqrt(best);
};

check('each of the 24 circuits has a line: shares of 100, kinds with a picture, files that are there and small enough', () => {
    assert.deepEqual(Object.keys(LIGHT_NATURE).sort(), [...SLUGS].sort());
    let heaviest = [0, ''];
    for (const [slug, line] of Object.entries(LIGHT_NATURE)) {
        assert.equal(line.trees.reduce((sum, [, share]) => sum + share, 0), 100, slug);
        const { cards } = filesOf(line.pack);
        for (const [name] of [line.low.tuft, line.low.bush]) {
            assert.ok(cards.get(name)?.low, `${slug}: ${name}`);
        }
        const night = circuitFor(slug).atmosphere.night === true;
        assert.equal(line.sky === undefined, night, `${slug}: baked clouds by day, the drawn sheet at night`);
        assert.ok(!line.ground || line.ground.length === 2, slug);
        const files = [`${root}/${line.pack}/light.webp`, `${root}/${line.pack}/light.json`,
            ...(line.ground ?? []).map((ground) => `public${groundUrl(ground)}`), ...(night ? [] : [`public${skyUrl(slug)}`])].map((file) => file.replace(/\?.*/, ''));
        const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
        heaviest = bytes > heaviest[0] ? [bytes, slug] : heaviest;
        assert.ok(bytes < 350_000, `${slug}: ${bytes} bytes before ready`);
    }
    return `the heaviest: ${heaviest[1]}, ${Math.round(heaviest[0] / 1000)} KB`;
});

check('the pictures\' ?v= is their hash', () => {
    const files = ['wood', 'broad', 'palm', 'dry', 'sand', 'sky', 'fronts'].flatMap((folder) => readdirSync(`${root}/${folder}`)
        .filter((name) => ['sky', 'fronts'].includes(folder) || /^light\.|-512\.webp$/.test(name)).map((name) => `${folder}/${name}`)).sort();
    const hash = createHash('sha256');
    files.forEach((file) => hash.update(file).update(readFileSync(`${root}/${file}`)));
    const version = hash.digest('hex').slice(0, 8);
    assert.ok(groundUrl(['x']).endsWith(`?v=${version}`), `natureFiles.js LIGHT_V must be '${version}'`);
});

const packFile = (pack) => new URL(`../../resources/js/game/nature/${pack}.js`, import.meta.url);
if (existsSync(packFile('wood'))) {
    const all = Object.assign({}, ...(await Promise.all(['wood', 'broad', 'palm', 'dry', 'sand'].map((pack) => import(packFile(pack))))).map((module) => module.default));
    // The phone's lines were made out of the packs' (LIGHT.txt) and looked at in that state; the desktop's have moved on since.
    // Held here: the same pack, a day where the desktop has one, and no tree that the pack does not know.
    check('every line draws from the pack its desktop line names', () => {
        const kinds = {};
        ['wood', 'broad', 'palm', 'dry', 'sand'].forEach((pack) => {
            kinds[pack] = new Set(JSON.parse(readFileSync(`${root}/${pack}/plants.json`, 'utf8')).shapes.flatMap(({ kind, name }) => [kind, name]));
        });
        const moved = SLUGS.filter((slug) => {
            const [line, own] = [LIGHT_NATURE[slug], all[slug]];
            assert.equal(line.pack, own.pack, slug);
            line.trees.forEach(([kind]) => assert.ok(kinds[own.pack].has(kind), `${slug}: ${kind}`));

            return JSON.stringify(line.trees.map(([kind, share]) => [kind, share])) !== JSON.stringify(own.trees.map(({ kind, share }) => [kind, share]));
        });
        return `other shares than the desktop's: ${moved.length ? moved.join(', ') : 'none'}`;
    });
}

check('every session with visuals v2 has it that has not the real nature, but for the rescue look; behind a composer in its photographs\' own colours', () => {
    const TIERS = ['P', 'L', 'M', 'H', 'U', 'R'];
    assert.deepEqual(TIERS.map((tier) => lightNatureFor('spa', { tier, visualsV2: true }) !== null), [true, true, true, true, true, false]);
    assert.deepEqual(TIERS.map((tier) => lightNatureFor('spa', { tier, visualsV2: true, real: true })), TIERS.map(() => null));
    assert.deepEqual(TIERS.map((tier) => lightNatureFor('spa', { tier, visualsV2: false })), TIERS.map(() => null));
    assert.deepEqual([true, false].map((composer) => lightNatureFor('spa', { tier: 'M', composer, visualsV2: true }).graded), [true, false]);
    const graded = calmCircuit(circuitFor('spa'), lightNatureFor('spa', { tier: 'M', composer: true, visualsV2: true }));
    assert.deepEqual([graded.grassTint, graded.terrain.base], [LIGHT_NATURE.spa.verge, LIGHT_NATURE.spa.land[0]]);
    assert.equal(lightNatureFor('nowhere', { tier: 'P', visualsV2: true }), null);
});

check('the trees stand where they stood, as high near the road; new ones only 88 m and more from the lap; cheaper on every circuit', () => {
    const notes = [];
    for (const slug of SLUGS) {
        const { track } = circuitOf(slug);
        const [drawn, now, again] = [build(slug, PHONE, null), build(slug, PHONE, light(slug)), build(slug, PHONE, light(slug))];
        const [before, after] = [treesOf(drawn), treesOf(now)];
        const places = new Map(after.map((tree) => [tree.key, tree]));
        assert.deepEqual(before.filter(({ key }) => !places.has(key)), [], `${slug}: a place lost its tree`);
        const stood = new Set(before.map(({ key }) => key));
        const added = after.filter(({ key }) => !stood.has(key));
        for (const tree of added) {
            assert.ok(nearestOf(track, tree) >= 87.5, `${slug}: a new tree ${nearestOf(track, tree).toFixed(1)} m from the road`);
        }
        for (const [i, mesh] of now.group.children.entries()) {
            assert.deepEqual(mesh.instanceMatrix.array, again.group.children[i].instanceMatrix.array, `${slug}: two builds differ`);
            assert.equal(mesh.renderOrder, 1, `${slug} ${mesh.name}: behind what is solid`);
            assert.equal(mesh.castShadow, false, slug);
        }
        const [was, is] = [cost(drawn), cost(now)];
        assert.ok(is.triangles <= was.triangles, `${slug}: ${is.triangles} triangles for ${was.triangles}`);
        assert.ok(is.draws <= was.draws + 1, `${slug}: ${is.draws} draws for ${was.draws}`);
        assert.ok(programs(now).size <= Math.max(1, programs(drawn).size) && programs(now).size <= 1, `${slug}: ${programs(now).size} programs for ${programs(drawn).size}`);
        if (['spa', 'monza', 'imola'].includes(slug)) {
            notes.push(`${slug}: ${before.length} trees and ${added.length} new, ${is.triangles} triangles for ${was.triangles}, ${is.draws} draws for ${was.draws}`);
        }
        [drawn, now, again].forEach((each) => each.dispose());
    }
    return notes.join('\n    ');
});

check('up to 88 m from the road a tree keeps its height within a tenth, where the data does not say otherwise', () => {
    for (const slug of ['monza', 'suzuka', 'imola', 'catalunya']) {
        const { track } = circuitOf(slug);
        const [drawn, now] = [build(slug, PHONE, null), build(slug, PHONE, light(slug))];
        const { cards } = filesOf(LIGHT_NATURE[slug].pack);
        // A card's scale is the picture's height, a little more than the tree in it.
        const slack = Math.max(...[...cards.values()].map((card) => card.size[1] / card.height));
        const old = new Map(treesOf(drawn).map((tree) => [tree.key, tree]));
        let seen = 0;
        for (const tree of treesOf(now)) {
            const was = old.get(tree.key);
            if (!was || nearestOf(track, tree) > 87) {
                continue;
            }
            const unit = was.name === 'forest-billboards' ? 1 : was.name === 'forest-conifer' ? 10.4 : 8.9;
            const ratio = tree.scale / (was.scale * unit);
            assert.ok(ratio > 0.89 && ratio < 1.11 * slack, `${slug}: ${ratio.toFixed(2)} of the height it had`);
            seen++;
        }
        assert.ok(seen > 40, `${slug}: ${seen} trees seen`);
        [drawn, now].forEach((each) => each.dispose());
    }
});

check('„Без мигащи ефекти“ and rescue hide the trees they hid', () => {
    for (const slug of ['spa', 'red_bull_ring', 'suzuka', 'monza', 'catalunya', 'villeneuve']) {
        const [drawn, now] = [build(slug, PHONE, null), build(slug, PHONE, light(slug))];
        const all = treesOf(drawn);
        for (const [set, name] of [[setFlickerSafeFoliage, 'flicker-safe'], [setRescueFoliage, 'rescue']]) {
            set(drawn.group, true);
            set(now.group, true);
            const [left, own] = [drawn, now].map((each) => new Set(treesOf(each, true).map(({ key }) => key)));
            const wrong = all.filter(({ key }) => left.has(key) !== own.has(key));
            assert.equal(wrong.length, 0, `${slug} ${name}: ${wrong.length} trees hidden in one of them only`);
            set(drawn.group, false);
            set(now.group, false);
        }
        assert.equal(treesOf(now, true).length, treesOf(now).length, `${slug}: all back`);
        [drawn, now].forEach((each) => each.dispose());
    }
});

check('along the lap, front to back: inside a draw the rows only grow, but for the guard\'s band at its end', () => {
    const { track } = circuitOf('monza');
    const now = build('monza', PHONE, light('monza'));
    let [seen, back] = [0, 0];
    for (const mesh of now.group.children.filter(isTree)) {
        let last = -1;
        for (let n = 0; n < (mesh.userData.flickerGuard?.safe ?? mesh.count); n += 25) {
            mesh.getMatrixAt(n, matrix);
            let [best, row] = [Infinity, 0];
            for (let i = 0; i < track.count; i++) {
                const d = (track.xs[i] - matrix.elements[12]) ** 2 + (track.zs[i] - matrix.elements[14]) ** 2;
                [best, row] = d < best ? [d, i] : [best, row];
            }
            seen++;
            back += row < last - 12 ? 1 : 0;
            last = Math.max(last, row);
        }
    }
    // A new tree carries the row of the one it stands beside, a far one's nearest row jumps in a bend.
    assert.ok(seen > 100 && back < seen * 0.06, `${back} of ${seen} out of the order`);
    now.dispose();
});

const late = [];
for (const files of [filesOf('broad'), null]) {
    let land;
    const vegetation = build('monza', PHONE, { line: LIGHT_NATURE.monza, settled: new Promise((resolve) => { land = resolve; }) });
    assert.equal(vegetation.group.children.length, 0, 'nothing is planted before the picture has come or has not');
    land(files);
    await vegetation.landed;
    late.push(vegetation);
}
check('a wood that waits is planted once; without its picture it is the drawn one, on the same one text for its cards', () => {
    const now = build('monza', PHONE, light('monza'));
    const drawn = build('monza', PHONE, null);
    assert.deepEqual(late.map((each) => each.group.children.map(({ name, count }) => [name, count])), [now, drawn].map((each) => each.group.children.map(({ name, count }) => [name, count])));
    // The scenery's calm leaf colour is not for the drawn crowns: lit by themselves they went brown in it.
    const plain = buildVegetation(circuitOf('monza').track, circuitFor('monza'), FLAT, { ...PHONE, birds: false, landmarks: circuitOf('monza').data.landmarks, stands: circuitOf('monza').stands });
    const colours = (vegetation) => vegetation.group.children.find(({ name }) => name === 'forest-billboards').instanceColor.array;
    assert.deepEqual(colours(late[1]), colours(plain), 'the drawn wood keeps its own green');
    plain.dispose();
    const cards = (vegetation, name) => programOf(vegetation.group.children.find((mesh) => mesh.name === name));
    assert.equal(cards(late[1], 'forest-billboards'), cards(late[0], 'forest-cards'), 'one program whether the picture came or not');
    assert.notEqual(cards(drawn, 'forest-billboards'), cards(late[1], 'forest-billboards'), 'visuals v2 off links the text it always had');
    [now, drawn, ...late].forEach((each) => each.dispose());
});

check('Safari 15.0 plants it: no Array.prototype.at (15.4)', () => {
    const own = Object.getOwnPropertyDescriptor(Array.prototype, 'at');
    delete Array.prototype.at;
    try {
        for (const slug of ['monza', 'spa', 'imola', 'zandvoort']) {
            build(slug, PHONE, light(slug)).dispose();
        }
    } finally {
        Object.defineProperty(Array.prototype, 'at', own);
    }
    for (const file of ['vegetation', 'nearGround', 'lightNature']) {
        assert.ok(!/\.at\(-/.test(readFileSync(`resources/js/game/${file}.js`, 'utf8')), file);
    }
});

/** What loadLightNature settles with, for a server that answers with this light.json. */
async function settledWith(line, list) {
    const { fetch, console: { warn } } = globalThis;
    const { loadAsync } = THREE.ImageLoader.prototype;
    const said = [];
    globalThis.fetch = async () => ({ ok: true, json: async () => list });
    console.warn = (...words) => said.push(words.join(' '));
    THREE.ImageLoader.prototype.loadAsync = async () => ({ decode: async () => {} });
    try {
        const nature = loadLightNature(line, { slug: 'monza', phone: true });
        return { files: await nature.settled, images: await Promise.all(nature.images.values()), said };
    } finally {
        globalThis.fetch = fetch;
        console.warn = warn;
        THREE.ImageLoader.prototype.loadAsync = loadAsync;
    }
}
const own = JSON.parse(readFileSync(`${root}/broad/light.json`, 'utf8'));
const without = (name) => ({ ...own, cards: Object.fromEntries(Object.entries(own.cards).filter(([card]) => card !== name)) });
const answers = { whole: await settledWith(LIGHT_NATURE.monza, own) };
for (const [name, list] of [['a tree', without('hornbeam-a')], ['the turf', without('turf')], ['a size', { ...own, cards: { ...own.cards, 'oak-a': { ...own.cards['oak-a'], size: undefined } } }], ['the cards', { like: {} }]]) {
    answers[name] = await settledWith(LIGHT_NATURE.monza, list);
}
check('a light.json of another deploy settles without files, so the drawn wood is planted', () => {
    assert.equal(answers.whole.files.cards.size, Object.keys(own.cards).length);
    assert.equal(answers.whole.images.length, 4, 'two grounds, the clouds and the fronts, asked for with it');
    for (const name of ['a tree', 'the turf', 'a size', 'the cards']) {
        assert.equal(answers[name].files, null, `without ${name}`);
        assert.equal(answers[name].said.length, 1, 'one line in the console');
    }
    for (const slug of SLUGS) {
        assertPlays(LIGHT_NATURE[slug], filesOf(LIGHT_NATURE[slug].pack));
    }
});

check('the Low desktop keeps the shade on its road: the drawn crowns cast it and are not seen', () => {
    const [drawn, now] = [build('monza', LOW, null), build('monza', LOW, light('monza'))];
    const casters = (each) => each.group.children.filter((mesh) => mesh.castShadow && isTree(mesh));
    assert.deepEqual(casters(now).map(({ name, userData }) => [name, userData.shade.count]), casters(drawn).map(({ name, count }) => [name, count]));
    for (const mesh of casters(now)) {
        assert.equal(mesh.count, 0);
        mesh.onBeforeShadow();
        assert.ok(mesh.count > 0);
        mesh.onAfterShadow();
        assert.equal(mesh.count, 0);
    }
    assert.ok(cost(now).triangles <= cost(drawn).triangles, 'cheaper in the picture');
    [drawn, now].forEach((each) => each.dispose());
});

const rests = [];
const slow = build('spa', PHONE, { line: LIGHT_NATURE.spa, settled: Promise.resolve(filesOf('wood')), rest: async () => { rests.push(slow.group.children.length); } });
await slow.landed;
const gone = build('spa', PHONE, { line: LIGHT_NATURE.spa, settled: Promise.resolve(filesOf('wood')), rest: async () => { gone.dispose(); } });
await gone.landed;
check('it is planted a draw at a time, and no further once the game is gone', () => {
    const whole = build('spa', PHONE, light('spa'));
    assert.deepEqual(slow.group.children.map(({ name, count }) => [name, count]), whole.group.children.map(({ name, count }) => [name, count]));
    assert.deepEqual([...new Set(rests)], [0, ...whole.group.children.filter(isTree).map((_, n) => n + 1)], 'a rest after each draw of the wood');
    assert.ok(rests.filter((n) => n === 0).length >= 5, 'and while the trees are chosen');
    assert.equal(gone.group.children.length, 0);
    [slow, whole].forEach((each) => each.dispose());
});

check('the picture goes once, with everything that wore it', () => {
    const nature = light('monza');
    let gone = 0;
    nature.files.map.addEventListener('dispose', () => gone++);
    const now = build('monza', PHONE, nature);
    now.dispose();
    now.dispose();
    assert.equal(gone, 1);
});

check('the land takes its photographs without a relink, each divided by its mean', () => {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const lay = patchLand(material);
    const shader = { vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader, uniforms: {}, defines: {} };
    material.onBeforeCompile(shader, null);
    const { version } = material;
    const [open, wood] = [new THREE.Texture(), new THREE.Texture()];
    const { ground } = LIGHT_NATURE.monza;
    lay(open, wood, ground);
    assert.equal(material.version, version, 'uniforms only');
    assert.equal(shader.uniforms.tLandOpen.value, open);
    assert.equal(shader.uniforms.tLandWood.value, wood);
    assert.deepEqual(shader.uniforms.uLandOpen.value.toArray().map((v) => v.toFixed(3)), [...ground[0][2].map((v) => (1 / v).toFixed(3)), (1 / (ground[0][1] * LAND_SCALE)).toFixed(3)]);
    const shade = shader.fragmentShader.match(/mix\( vec3\( 1\.0 \), vec3\( (0\.\d+), (0\.\d+), (0\.\d+) \), vWood \)/);
    assert.ok(shade.slice(1).every((v) => v > 0.4 && v < 0.7), 'the floor under the crowns stands in shade');
    assert.equal((shader.fragmentShader.match(/texture2D\( tLand/g) ?? []).length, 2, 'two fetches');
    material.dispose();
});

check('the floor lies where the trees stand, and not beside the road', () => {
    const geometry = new THREE.PlaneGeometry(200, 200, 8, 8).rotateX(-Math.PI / 2);
    geometry.setAttribute('aWood', new THREE.BufferAttribute(new Float32Array(81), 1));
    const trees = [-6, 0, 6].flatMap((x) => [[x, 50], [x, -75]]).map(([x, z]) => ({ x, z }));
    // The road runs along z = -75.
    shadeFloor(geometry, { edgeDistAt: (x, z) => Math.abs(z + 75) }, trees);
    const [at, wood] = ['position', 'aWood'].map((name) => geometry.getAttribute(name));
    const floorAt = (x, z) => wood.getX(Array.from({ length: 81 }, (_, k) => k).find((k) => at.getX(k) === x && at.getZ(k) === z));
    assert.ok(floorAt(0, 50) > 0.8 && floorAt(0, -75) === 0 && floorAt(75, 50) === 0, `${[floorAt(0, 50), floorAt(0, -75), floorAt(75, 50)]}`);
    shadeFloor(new THREE.PlaneGeometry(1, 1), null, trees);
    geometry.dispose();
});

check('fronts: a picture for every circuit, at night its lit rooms too; the houses keep their level', () => {
    for (const slug of SLUGS) {
        const night = circuitFor(slug).atmosphere.night === true;
        const urls = frontUrls(slug, night);
        assert.equal(urls.length, night ? 2 : 1, slug);
        urls.forEach((url) => assert.ok(statSync(`public${url.split('?')[0]}`).size < 40e3, url));
        const house = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture(), color: 0xc4c0b4, ...(night ? { emissiveMap: new THREE.Texture() } : {}) }));
        house.userData.sight = { tops: [1] };
        const [front, lit] = [new THREE.Texture(), night ? new THREE.Texture() : null];
        wearFronts(new THREE.Group().add(house), circuitFor(slug), slug, front, lit);
        assert.deepEqual([house.material.map, house.material.emissiveMap], [front, lit], slug);
        assert.equal(hasPatch(house.material, 'front-rest'), !night, 'by day its plaster takes over in flight');
        assert.ok(house.material.color.toArray().every((v) => v > 0.2 && v < 6), `${slug}: ${house.material.color.toArray()}`);
    }
});

check('the street lights the shaded walls: houses, and the scenery and the stone under high pits when asked; no other mesh', () => {
    const mesh = (sight) => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: sight ? new THREE.Texture() : null })), { userData: sight ? { sight } : {} });
    for (const scenery of [true, false]) {
        const [house, stand, painted, other, stone] = [mesh({ tops: [1] }), mesh({ rows: 1 }), mesh(), mesh(), mesh()];
        other.userData.plainPits = {};
        stone.userData.plainPits = { keep: 36 };
        const built = new THREE.Group().add(painted);
        built.name = 'scenery';
        lightWalls(new THREE.Group().add(house, stand, other, stone, built), scenery);
        assert.deepEqual([house, stand, painted, other, stone].map(({ material }) => hasPatch(material, 'street-light')), [true, false, scenery, false, scenery]);
    }
    const [session, light] = [{ lowPower: false, visualsV2: true, quality: { postFx: true, shadows: 'high', csmQuality: 'high' } }, { lowPower: true, visualsV2: true, quality: {} }];
    const worn = SLUGS.filter((slug) => frontsFor(circuitFor(slug), session)).sort();
    assert.deepEqual(worn, ['americas', 'imola', 'monza', 'red_bull_ring', 'spa', 'zandvoort'], 'High by day without a real city; Montreal keeps its painted ones');
    assert.ok(SLUGS.every((slug) => frontsFor(circuitFor(slug), light) && !frontsFor(circuitFor(slug), { ...light, visualsV2: false })), 'every light session');
});

/** three's NeutralToneMapping, as tonemapping_pars_fragment writes it. */
const neutral = (colour, exposure) => {
    let c = colour.map((v) => v * exposure);
    const least = Math.min(...c);
    const offset = least < 0.08 ? least - 6.25 * least * least : 0.04;
    c = c.map((v) => v - offset);
    const peak = Math.max(...c);
    if (peak < 0.76) {
        return c;
    }
    const pressed = 1 - 0.24 ** 2 / (peak + 0.24 - 0.76);
    const g = 1 - 1 / (0.15 * (peak - pressed) + 1);
    return c.map((v) => (v * pressed / peak) * (1 - g) + pressed * g);
};
const sky = (slug, options) => {
    const renderer = { toneMappingExposure: 1 };
    const scene = new THREE.Scene();
    return { renderer, scene, atmosphere: createAtmosphere({ renderer, scene, circuit: circuitFor(slug), slug, lowPower: true, visualsV2: true, ...options }) };
};
check('the fog has the colour the sky has on the screen; the far rings read it before the tone curve', () => {
    for (const slug of ['monza', 'spa', 'zandvoort']) {
        const plain = sky(slug, {});
        const { x, y, z } = FOG_UNIFORMS.uFogHorizon.value;
        assert.equal(FOG_UNIFORMS.uFogHorizon.value.light ?? null, null, 'nothing of it without the light nature');
        plain.atmosphere.dispose();
        const { renderer, atmosphere } = sky(slug, { drawnFog: true });
        const own = FOG_UNIFORMS.uFogHorizon.value;
        assert.deepEqual([own.light.x, own.light.y, own.light.z], [x, y, z]);
        neutral([x, y, z], renderer.toneMappingExposure).forEach((v, i) => assert.ok(Math.abs(v - [own.x, own.y, own.z][i]) < 1e-9, `${slug}: ${v}`));
        // Rain: another exposure for the sky, the same for the fog; the plants get the light back that it takes.
        const dry = renderer.toneMappingExposure;
        const plant = new THREE.MeshLambertMaterial();
        const rain = rainTint(circuitFor(slug));
        atmosphere.setPlants([plant], rain);
        assert.deepEqual(plant.color.toArray(), [1, 1, 1], 'as photographed when dry');
        atmosphere.setWeather(true, { immediate: true });
        assert.ok(renderer.toneMappingExposure > dry * 1.3, `${slug}: rain opens the eye`);
        assert.deepEqual(plant.color.toArray(), rain);
        neutral([own.light.x, own.light.y, own.light.z], renderer.toneMappingExposure).forEach((v, i) => assert.ok(Math.abs(v - [own.x, own.y, own.z][i]) < 1e-9, `${slug} in rain: ${v}`));
        atmosphere.dispose();
    }
    // The Low desktop, switched to a preset with a composer: that tones the whole picture, fog and all.
    const quality = { postFx: false };
    const { renderer, atmosphere } = sky('monza', { drawnFog: true, lowPower: false, quality });
    const fog = FOG_UNIFORMS.uFogHorizon.value;
    neutral([fog.light.x, fog.light.y, fog.light.z], renderer.toneMappingExposure).forEach((v, i) => assert.ok(Math.abs(v - [fog.x, fog.y, fog.z][i]) < 1e-9));
    quality.postFx = true;
    atmosphere.refreshSky();
    assert.deepEqual([fog.x, fog.y, fog.z], [fog.light.x, fog.light.y, fog.light.z]);
    atmosphere.dispose();
});

check('no crown teal beside a brown one: the picture is what is asked for, not the albedo', () => {
    const places = Array.from({ length: 600 }, (_, n) => ({ x: n * 7, z: (n * 13) % 400, seed: n + 0.5, dist: 20 + (n % 25) }));
    const notes = [];
    for (const slug of ['monza', 'imola', 'villeneuve', 'interlagos']) {
        const files = filesOf(LIGHT_NATURE[slug].pack);
        const at = lightTrees(LIGHT_NATURE[slug], files, calmCircuit(circuitFor(slug), LIGHT_NATURE[slug]), true);
        const { atmosphere, look } = circuitFor(slug);
        const sun = 0.6 * atmosphere.sunIntensity * Math.sin(THREE.MathUtils.degToRad(atmosphere.sunElevation));
        const lit = new THREE.Color(atmosphere.sunColor).toArray().map((v, i) => atmosphere.exposure * PRESETS[look.preset].exposureScale * (sun * v + [0.1, 0.11, 0.12][i]));
        const hues = places.map((place) => {
            const { card, tint } = at(place, 18);
            const [r, g] = neutral(card.mean.map((v, i) => v * tint[i] * lit[i]), 1);
            return r / g;
        }).sort((a, b) => a - b);
        assert.ok(hues[0] > 0.4 && hues[599] < 0.98, `${slug}: red to green ${hues[0].toFixed(2)} to ${hues[599].toFixed(2)}`);
        notes.push(`${slug}: red to green ${hues[0].toFixed(2)} to ${hues[599].toFixed(2)}`);
    }
    return notes.join('; ');
});

check('the baked clouds wear the drawn sheet\'s material: no program, one draw, one fetch; the sun behind them is as weak as they are thick', () => {
    const { scene, atmosphere } = sky('monza', {});
    const sheets = () => {
        const found = [];
        scene.traverse((object) => object.name.startsWith('clouds-') && found.push(object));
        return found;
    };
    const [sheet] = sheets();
    const { material } = sheet;
    const { version } = material;
    const picture = new THREE.Texture();
    let gone = 0;
    picture.addEventListener('dispose', () => gone++);
    atmosphere.wearClouds(picture, 0.7);
    assert.deepEqual([sheets().length, sheets()[0].material, material.map, material.version], [1, material, picture, version]);
    assert.ok(Math.abs(atmosphere.cloudTransmittance(new THREE.Vector3(0, 0.6, 0.8)) - 0.3) < 1e-9);
    const { position, color } = sheet.geometry.attributes;
    let highest = 0;
    for (let i = 0; i < position.count; i++) {
        const far = Math.hypot(position.getX(i), position.getY(i), position.getZ(i));
        assert.ok(far < 2200 && position.getY(i) >= -1e-6, 'inside the camera\'s reach, over the horizon');
        highest = Math.max(highest, position.getY(i) < 1 ? color.getW(i) : 0);
    }
    assert.equal(highest, 0, 'at the horizon the sky is the fog\'s');
    atmosphere.dispose();
    assert.equal(gone, 1);
});

console.log(`light-nature-selftest: ${checks} checks passed`);
