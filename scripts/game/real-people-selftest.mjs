/**
 * The people from pictures (resources/js/game/realPeople.js), without a
 * browser: Spa's places as nearGround.js gives them, who stands there, the
 * cards' geometry, and that nobody but desktop High and Ultra at a named
 * circuit ever fetches them.
 *
 *   node scripts/game/real-people-selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

const { circuitFor } = await import('../../resources/js/game/circuits.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { createTerrainSampler } = await import('../../resources/js/game/terrain.js');
const { SCENERY_TIERS, buildScenery } = await import('../../resources/js/game/scenery.js');
const { castPeople, standPeople } = await import('../../resources/js/game/realPeople.js');
const { default: CARDS } = await import('../../resources/js/game/realPeopleCards.js');
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
let checks = 0;
const check = (name, run) => {
    run();
    checks++;
    console.log(`ok ${name}`);
};

const data = JSON.parse(read('public/game-tracks/spa.json'));
const circuit = circuitFor('spa');
const track = prepareTrack(data, circuit);
const sampler = createTerrainSampler(track, circuit, { lowPower: false, quality: { csmQuality: 'high', shadows: 'high' }, landmarks: data.landmarks });
const lit = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
const unlit = new THREE.MeshBasicMaterial({ vertexColors: true });
const placesOf = () => {
    const people = [];
    buildScenery(track, circuit, { rows: data.landmarks.scenery ?? [], look: { ...data.landmarks.near, people }, tier: SCENERY_TIERS.desktop, sampler, lit, unlit, obstacles: [] });

    return people;
};
const places = placesOf();
const cast = castPeople(places);

check(`${cast.length} of ${places.length} places are taken`, () => {
    assert.ok(places.length > 3000);
    assert.ok(cast.length > 0.8 * places.length && cast.length <= places.length);
});
check('two builds are the same', () => {
    const strip = (list) => JSON.stringify(list.map(({ card, mirrored, x, y, z, turn, tall }) => [card, mirrored, x, y, z, turn, tall]));
    assert.equal(strip(castPeople(placesOf())), strip(cast));
});
check('no two neighbours of one line are the same person', () => {
    let twins = 0;
    for (let k = 1; k < cast.length; k++) {
        const near = Math.hypot(cast[k].x - cast[k - 1].x, cast[k].z - cast[k - 1].z) < 1.5;
        twins += near && CARDS.beside[cast[k].card][0] === CARDS.beside[cast[k - 1].card][0];
    }
    assert.equal(twins, 0);
});
check('nobody is moved more than 1.4 m from his place, and nobody towards the road past the fence', () => {
    for (const { x, z, frame } of cast) {
        assert.ok(Math.hypot(x - frame.x, z - frame.z) < 1.4);
        assert.ok((x - frame.x) * frame.wx + (z - frame.z) * frame.wz > -1.45);
    }
});
check('the marshals of the posts are marshals, everybody else is a guest', () => {
    const marshals = cast.filter(({ card }) => CARDS.beside[card][0] >= CARDS.marshals).length;
    assert.ok(marshals > 0 && marshals < 60, `${marshals}`);
});
check('every rectangle lies inside the picture', () => {
    for (const card of CARDS.beside) {
        for (const [x, y, w, h] of [card.slice(3, 7), card.slice(9, 13)]) {
            assert.ok(x >= 0 && y >= 0 && x + w <= CARDS.size && y + h <= CARDS.size);
        }
    }
});
check('the cards: four a person, a quarter turn apart, exactly one towards any eye, both faces towards the road, no NaN', () => {
    const group = standPeople(places, circuit, new THREE.Texture(), new THREE.Texture());
    const cards = group.children.filter((mesh) => mesh.name === 'real-people-cards');
    assert.equal(cards.reduce((n, { geometry }) => n + geometry.index.count / 3, 0), cast.length * 8);
    assert.ok(group.children.length <= 24, `${group.children.length} draws in the whole lap`);
    let n = 0;
    for (const { geometry: { attributes, index, boundingSphere } } of cards) {
        const { position, aCard, aCorner } = attributes;
        assert.ok(position.array.every(Number.isFinite) && boundingSphere.radius > 2);
        assert.ok(index.array.every((v) => v < position.count));
        for (let v = 0; v < position.count; v += 16, n++) {
            const person = cast.find(({ x, z }) => Math.fround(x) === position.getX(v) && Math.fround(z) === position.getZ(v));
            const looks = [0, 4, 8, 12].map((k) => [-aCard.getY(v + k), aCard.getX(v + k)]);
            // Counter-clockwise from the front: the second corner to the right of the first, the third above it.
            assert.ok([0, 4, 8, 12].every((k) => aCorner.getX(v + k + 1) > aCorner.getX(v + k) && aCorner.getY(v + k + 2) > aCorner.getY(v + k + 1)));
            for (const [k, front] of [[0, 1], [1, -1], [2, 1], [3, -1]]) {
                assert.ok(front * (looks[k][0] * person.frame.wx + looks[k][1] * person.frame.wz) < 0.1, `a ${front > 0 ? 'front' : 'back'} looks the wrong way`);
            }
            const eye = n * 0.7;
            const seen = looks.filter(([x, z]) => (x * Math.cos(eye) + z * Math.sin(eye)) / Math.hypot(x, z) > Math.SQRT1_2);
            assert.equal(seen.length, 1);
        }
    }
    assert.equal(n, cast.length);
});
check('only the real nature fetches it: a desktop on High or Ultra', () => {
    assert.deepEqual([...read('resources/js/game/natureSession.js').matchAll(/import\('\.\/realPeople\.js'\)/g)].length, 1);
    for (const file of ['Game.js', 'scenery.js', 'nearGround.js', 'trackside.js', 'mesh.js']) {
        assert.doesNotMatch(read(`resources/js/game/${file}`), /from '\.\/realPeople/);
    }
});
check('without a list nearGround.js draws its own figures', () => {
    const build = (look) => buildScenery(track, circuit, { rows: data.landmarks.scenery ?? [], look, tier: SCENERY_TIERS.desktop, sampler, lit, unlit, obstacles: [] }).children.reduce((n, { geometry }) => n + geometry.index.count, 0) / 3;
    assert.ok(build(data.landmarks.near) - build({ ...data.landmarks.near, people: [] }) >= places.length * 3);
});
console.log(`real-people-selftest: ${checks} checks, all green`);
