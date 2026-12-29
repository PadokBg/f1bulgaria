/**
 * The TV set's sight tags (step 7 W4.4, TVS-GEO): decor.js only records where its TV structures stand
 * (DecorResult.sightRecords), and sightTags.js addSightTags, a lazy chunk, builds the tags and barrierTopY from those
 * records (SightTag, sightRings, solidSights, barrierTopYs) when the director asks. On the real desktop builds of all
 * 24 circuits:
 *
 *   - decor's build carries no tag and no barrierTopY, only its records; neither decor.js nor mesh.js imports
 *     sightTags.js statically (it stays a chunk of its own); addSightTags returns the tags it hangs on the decor group
 *     and the barrierTopY it puts on the group's userData, and a second call returns the same and adds nothing; a throw
 *     while it builds leaves the group as it was, so the next call hangs one full set (all or nothing: Game's director
 *     then films without the tags);
 *   - every start gantry, pit wall gantry, pit building, footbridge and crossover decor builds carries its tags on bare
 *     Object3Ds named `sight-<structure>` in the decor group, never on a mesh, counted against the structures the build
 *     holds (the overhead footprints, the pit complex's garage facade and wall-gantry stands); a structure's solid
 *     rings go to tags that each span at most SIGHT_STEP of height (solidSights); no decor vertex over a ring stands
 *     above its tag's height, and the structure within a row (4.1 m) of it reaches that height less 2 × SIGHT_STEP;
 *   - the tags follow the build (sightTags.js restates the structures' sizes and places): a pillar's, tower's or
 *     stand's ring has its structure's top corners within 5 cm of its own, and its tag stands at most SIGHT_STEP over
 *     that top; a deck's rings lie in
 *     its structure's plan rectangle (the overhead footprint, or the crossing's deck), its slab starts at the
 *     footprint's bottom, the beam, footbridge and parapet decks end at its top, and a crossing's slab is
 *     CROSSOVER_DECK.deck thick;
 *   - a tag is `{rings, height, slabs}` and nothing more: every ring a rectangle of four finite [x, z] corners (its box
 *     middle is its vertex mean, the ground point of both of tvDirector.js's readers); a solid has `slabs: []` and a
 *     height over 0; a deck has height 0 and slabs with y0 < y1 inside its structure's overhead footprint's bottom and
 *     top (decor.js OverheadFootprint);
 *   - trackside.js: every sim wall point of every row, both sides, keeps at least SIGHT_GAP off every ring, so
 *     clearObstructed clears no barrier for them; tracksideObstacles grows by exactly the tags' rings, and the barriers
 *     built with and without the tags are identical (their counts and every vertex), so it does not matter whether
 *     trackside is built before the tags or after; trackDressing.js buildNeon's pick (the first mesh with a tag and an
 *     emissiveMap) and the first mesh with any tag stay an OSM facade mesh;
 *   - a house's tag (mesh.js buildFacades, on its mesh) is {rings, height, tops}: the drawn roof of every ring in world
 *     metres (step 7 W6 B2), by which the director knows it (houses-selftest holds tops against the geometry);
 *   - barrierTopY (Float32Array(count × 2) at [row · 2 + (side > 0)], on the decor group's userData) equals
 *     barrierTops row by row, and is NaN exactly on barrierTops' bare rows (a tyre wall or Tecpro behind a wall line
 *     ramped down in front of it; restated here from barrierTops).
 *
 * INFO lines list each circuit's tags (rings, heights, slabs) and barrierTopY's finite and NaN rows.
 *
 *   node scripts/game/sight-tag-selftest.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

let checks = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    fn();
    checks++;
    console.log(`OK ${name}`);
}

// A canvas stub: nothing drawn is checked here.
const gradient = () => ({ addColorStop() {} });
globalThis.document = {
    createElement: () => {
        const context = new Proxy(
            {
                measureText: (text) => ({ width: String(text).length * 10 }),
                createLinearGradient: gradient,
                createRadialGradient: gradient,
                createPattern: () => ({}),
                getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
                createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
            },
            {
                get: (target, key) => (key in target ? target[key] : () => {}),
                set: (target, key, value) => {
                    target[key] = value;
                    return true;
                },
            }
        );
        return { width: 300, height: 150, style: {}, getContext: () => context };
    },
};

const { circuitFor } = await import('../../resources/js/game/circuits.js');
const { CROSSOVER_DECK, barrierTops, overheadFootprints, wallMaterialsOf } = await import('../../resources/js/game/decor.js');
const { buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
const { SIGHT_GAP, SIGHT_STEP, addSightTags } = await import('../../resources/js/game/sightTags.js');
const { curvatureRanges } = await import('../../resources/js/game/sim.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { buildTrackside, tracksideObstacles } = await import('../../resources/js/game/trackside.js');

const STRUCTURES = ['start-gantry', 'pit-wall-gantry', 'pit-building', 'footbridge', 'crossover'];
/** halfAlong of each deck's overhead footprint (decor.js buildStartGantry, buildFootbridge, buildCrossoverBridges). */
const DECK_FOOTPRINT_ALONG = { 'sight-start-gantry': 0.9, 'sight-footbridge': 1.3, 'sight-crossover': 13 };
const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry);

/** Even-odd point in polygon (trackside.js insideRing). */
const insideRing = (x, z, ring) => {
    let inside = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const [xa, za] = ring[a];
        const [xb, zb] = ring[b];
        if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) {
            inside = !inside;
        }
    }
    return inside;
};
/** Distance from (x, z) to a ring's edges. */
const edgeDistance = (x, z, ring) => {
    let best = Infinity;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const [xa, za] = ring[b];
        const dx = ring[a][0] - xa;
        const dz = ring[a][1] - za;
        const t = Math.min(1, Math.max(0, ((x - xa) * dx + (z - za) * dz) / (dx * dx + dz * dz || 1)));
        best = Math.min(best, Math.hypot(x - xa - dx * t, z - za - dz * t));
    }
    return best;
};
/** Every vertex attribute of every mesh under `root`, hashed in traversal order. */
const geometryHash = (root) => {
    const hash = createHash('sha1');
    root.traverse((object) => {
        if (object.geometry) {
            for (const name of Object.keys(object.geometry.attributes).sort()) {
                const array = object.geometry.attributes[name].array;
                hash.update(name);
                hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
            }
            const indices = object.geometry.index?.array;
            if (indices) {
                hash.update(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength));
            }
        }
    });
    return hash.digest('hex');
};
const firstMesh = (root, test) => {
    let found = null;
    root.traverse((object) => {
        if (found === null && object.isMesh && test(object)) {
            found = object;
        }
    });
    return found;
};
/** Is plan point (x, z) inside a rectangle {x, z, dirX, dirZ, halfAlong, halfAcross}, give or take `margin`? */
const inRect = (rect, x, z, margin) => {
    const dx = x - rect.x;
    const dz = z - rect.z;
    return Math.abs(dx * rect.dirX + dz * rect.dirZ) <= rect.halfAlong + margin && Math.abs(dx * rect.dirZ - dz * rect.dirX) <= rect.halfAcross + margin;
};

const builds = SLUGS.map((slug) => {
    const circuit = circuitFor(slug);
    const track = prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuit);
    const group = buildTrackMeshes(track, circuit, { lowPower: false, visualsV2: true });
    const decor = group.children.find((child) => child.userData.overheadOccluders);
    // What decor's build holds before anyone asks for the tags.
    let slabs = 0;
    group.traverse((object) => {
        slabs += object.userData.sight?.slabs !== undefined ? 1 : 0;
    });
    const before = {
        records: decor.userData.sightRecords,
        tagObjects: decor.children.filter((child) => child.name.startsWith('sight-')).length,
        barrierTopY: decor.userData.barrierTopY,
        slabs,
        children: decor.children.length,
    };
    const result = addSightTags(group, track, circuit);
    return { slug, circuit, track, group, decor, before, result, tags: result.tags };
});

check('decor builds only its records (sightRecords): no tag, no barrierTopY, nothing with `slabs`; decor.js and mesh.js do not import sightTags.js', () => {
    for (const { slug, before } of builds) {
        assert.ok(before.records !== null && typeof before.records === 'object', `${slug}: sightRecords`);
        assert.ok(before.records.startGantry, `${slug}: the start gantry's record`);
        assert.equal(before.tagObjects, 0, `${slug}: a tag object at build time`);
        assert.equal(before.barrierTopY, undefined, `${slug}: barrierTopY at build time`);
        assert.equal(before.slabs, 0, `${slug}: a structure tag at build time`);
    }
    for (const file of ['decor.js', 'mesh.js']) {
        const text = readFileSync(`resources/js/game/${file}`, 'utf8');
        assert.doesNotMatch(text, /^import[^;]*sightTags/m, `${file} imports sightTags.js`);
    }
});

check('addSightTags hangs the tags it returns on the decor group (after its own children), puts barrierTopY on its userData, and a second call returns the same and adds nothing', () => {
    for (const { slug, circuit, track, group, decor, before, result } of builds) {
        const added = decor.children.slice(before.children);
        assert.equal(added.length, result.tags.length, slug);
        assert.ok(added.every((tag, k) => tag === result.tags[k]), `${slug}: the returned tags are the ones added, in order`);
        assert.ok(decor.children.slice(0, before.children).every((child) => !child.name.startsWith('sight-')), slug);
        assert.equal(decor.userData.barrierTopY, result.barrierTopY, slug);
        assert.equal(addSightTags(group, track, circuit), result, `${slug}: the second call`);
        assert.equal(decor.children.length, before.children + result.tags.length, `${slug}: the second call added a tag`);
    }
    assert.deepEqual(addSightTags(new THREE.Group(), builds[0].track, builds[0].circuit), { tags: [], barrierTopY: null }, 'no decor group');
});

check('all or nothing: a throw while addSightTags builds (in barrierTopY, built last) leaves the decor group as it was, no tag, no barrierTopY and nothing remembered, and the next call hangs the one full set', () => {
    const { slug, circuit, tags } = builds[0];
    const track = prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuit);
    const group = buildTrackMeshes(track, circuit, { lowPower: false, visualsV2: true });
    const decor = group.children.find((child) => child.userData.sightRecords);
    const children = decor.children.length;
    // barrierTopYs is the first reader of the circuit's runoff: the structures' tags are all built by then.
    const broken = Object.create(circuit, { runoff: { get: () => { throw new Error('no runoff'); } } });
    assert.throws(() => addSightTags(group, track, broken), /no runoff/, slug);
    assert.equal(decor.children.length, children, `${slug}: a tag stayed on decor after the throw`);
    assert.equal(decor.userData.barrierTopY, undefined, `${slug}: barrierTopY after the throw`);
    const result = addSightTags(group, track, circuit);
    assert.equal(result.tags.length, tags.length, `${slug}: the next call`);
    assert.equal(decor.children.length, children + tags.length, `${slug}: the next call hung one set`);
    assert.equal(decor.userData.barrierTopY, result.barrierTopY, slug);
});

check(`the 24 circuits build, each with a decor group and its tag objects`, () => {
    assert.equal(builds.length, 24);
    for (const { slug, decor, tags } of builds) {
        assert.ok(decor, slug);
        assert.ok(tags.length > 0, slug);
    }
});

check('every structure tag hangs on a bare Object3D in the decor group, never on a mesh; nothing else carries `slabs`', () => {
    for (const { slug, group, decor, tags } of builds) {
        for (const tag of tags) {
            assert.equal(tag.parent, decor, slug);
            assert.equal(tag.type, 'Object3D', `${slug}: ${tag.name}`);
            assert.ok(!tag.isMesh && tag.children.length === 0 && !tag.geometry && !tag.material, `${slug}: ${tag.name}`);
            assert.ok(STRUCTURES.includes(tag.name.slice('sight-'.length)), `${slug}: ${tag.name}`);
        }
        group.traverse((object) => {
            if (object.userData.sight?.slabs !== undefined) {
                assert.ok(tags.includes(object), `${slug}: ${object.name || object.type} carries a structure tag`);
            }
        });
    }
});

check('each structure decor builds is tagged: start gantry (beam deck, 2 pillars), pit wall gantry (a ring a stand), pit building, footbridge (deck, 2 towers), crossover (slab and parapet decks, 2 pillars)', () => {
    for (const { slug, circuit, decor, tags } of builds) {
        const footprints = overheadFootprints(decor);
        const along = (halfAlong) => footprints.filter((f) => f.halfAlong === halfAlong).length;
        const own = (name) => tags.filter((tag) => tag.name === `sight-${name}`).map((tag) => tag.userData.sight);
        const decks = (name) => own(name).filter((sight) => sight.slabs.length > 0).length;
        const solidRings = (name) => own(name).filter((sight) => sight.slabs.length === 0).reduce((sum, sight) => sum + sight.rings.length, 0);
        const pit = decor.userData.pitRange;
        const pitGroup = decor.children[0];
        const garage = pitGroup.children.some((mesh) => mesh.material?.alphaTest === 0.5 && mesh.material.emissiveMap);
        // buildPitWallGantry's stands: the post-and-casing InstancedMesh, one ring a stand.
        const stands = pitGroup.children.find((mesh) => mesh.isInstancedMesh && mesh.material.color?.getHex() === 0x2c2f34);
        assert.equal(along(0.9), 1, `${slug}: one start gantry`);
        assert.equal(decks('start-gantry'), 1, `${slug}: start gantry beam`);
        assert.equal(solidRings('start-gantry'), 2, `${slug}: start gantry pillars`);
        assert.equal(own('pit-wall-gantry').length > 0, pit.to > pit.from, `${slug}: pit wall gantry`);
        assert.equal(decks('pit-wall-gantry'), 0, slug);
        assert.equal(solidRings('pit-wall-gantry'), stands?.count ?? 0, `${slug}: a ring a stand`);
        assert.equal(own('pit-building').length > 0, garage, `${slug}: pit building`);
        assert.equal(decks('pit-building'), 0, slug);
        assert.equal(decks('footbridge'), along(1.3), `${slug}: footbridge deck`);
        assert.equal(solidRings('footbridge'), 2 * along(1.3), `${slug}: footbridge towers`);
        assert.equal(decks('crossover'), 2 * along(13), `${slug}: crossover slab and parapets`);
        assert.equal(solidRings('crossover'), 2 * along(13), `${slug}: crossover pillars`);
        assert.equal(along(13), decor.userData.crossings.filter((c) => c.deck).length, `${slug}: crossings`);
        if (circuit.streetWalls) {
            assert.equal(own('footbridge').length, 0, `${slug}: no footbridge on a street circuit`);
        }
    }
});

check('a tag is {rings, height, slabs}: rectangles of finite corners; solids slabs [] and height > 0; decks height 0, y0 < y1 inside their footprint', () => {
    for (const { slug, decor, tags } of builds) {
        const footprints = overheadFootprints(decor);
        for (const tag of tags) {
            const sight = tag.userData.sight;
            const where = `${slug} ${tag.name}`;
            assert.deepEqual(Object.keys(sight).sort(), ['height', 'rings', 'slabs'], where);
            assert.ok(Array.isArray(sight.rings) && sight.rings.length > 0 && Array.isArray(sight.slabs), where);
            for (const ring of sight.rings) {
                assert.equal(ring.length, 4, where);
                assert.ok(ring.every((p) => p.length === 2 && p.every(Number.isFinite)), where);
                const [p0, p1, p2, p3] = ring;
                assert.ok(Math.hypot(p0[0] + p2[0] - p1[0] - p3[0], p0[1] + p2[1] - p1[1] - p3[1]) < 1e-6, `${where}: a parallelogram`);
                const dot = (p1[0] - p0[0]) * (p3[0] - p0[0]) + (p1[1] - p0[1]) * (p3[1] - p0[1]);
                assert.ok(Math.abs(dot) < 1e-6 * Math.max(1, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * Math.hypot(p3[0] - p0[0], p3[1] - p0[1])), `${where}: square corners`);
            }
            if (sight.slabs.length === 0) {
                assert.ok(sight.height > 0 && Number.isFinite(sight.height), `${where}: solid height ${sight.height}`);
                continue;
            }
            assert.equal(sight.height, 0, `${where}: a deck's height`);
            let cx = 0;
            let cz = 0;
            let n = 0;
            for (const ring of sight.rings) {
                for (const [x, z] of ring) {
                    cx += x;
                    cz += z;
                    n++;
                }
            }
            // Its structure's footprint (the nearest of its kind: the crossover deck runs up to CROSSOVER_DECK.maxHalf
            // = 40 m along the upper road, past its 13 m footprint, and the gaps at wall points shift its rings' mean).
            const own = footprints.filter((f) => f.halfAlong === DECK_FOOTPRINT_ALONG[tag.name]);
            const distance = (f) => Math.hypot(f.x - cx / n, f.z - cz / n);
            const footprint = own.reduce((best, f) => (distance(f) < distance(best) ? f : best));
            assert.ok(distance(footprint) < 40, `${where}: over its footprint`);
            for (const { y0, y1 } of sight.slabs) {
                assert.ok(y0 < y1 && y0 >= footprint.bottom - 1e-6 && y1 <= footprint.top + 1e-6, `${where}: slab ${y0}..${y1} in ${footprint.bottom}..${footprint.top}`);
            }
        }
    }
});

check('a deck follows its structure: its rings lie in the plan rectangle it was built over (the overhead footprint, or the crossing\'s deck), its slab starts at the footprint\'s bottom, the beam, footbridge and parapet decks end at its top, a crossing\'s slab is CROSSOVER_DECK.deck thick', () => {
    for (const { slug, decor, tags } of builds) {
        const footprints = overheadFootprints(decor);
        const plans = (decor.userData.crossings ?? []).map((crossing) => crossing.deck).filter(Boolean);
        // A crossing's two deck tags: its slab, then its parapets (sightTags.js addSightTags).
        let crossoverDecks = 0;
        for (const tag of tags) {
            const { rings, slabs } = tag.userData.sight;
            if (slabs.length === 0) {
                continue;
            }
            const where = `${slug} ${tag.name}`;
            const slab = tag.name === 'sight-crossover' && crossoverDecks++ % 2 === 0;
            const [cx, cz] = [rings[0][0][0], rings[0][0][1]];
            const nearest = (list) => list.reduce((best, f) => (Math.hypot(f.x - cx, f.z - cz) < Math.hypot(best.x - cx, best.z - cz) ? f : best));
            const footprint = nearest(footprints.filter((f) => f.halfAlong === DECK_FOOTPRINT_ALONG[tag.name]));
            const plan = tag.name === 'sight-crossover' ? nearest(plans) : footprint;
            // 1 mm: a track tangent is a float32 unit vector, so a corner 40 m along it projects back off by microns.
            for (const ring of rings) {
                assert.ok(ring.every(([x, z]) => inRect(plan, x, z, 1e-3)), `${where}: a ring outside its structure's plan`);
            }
            assert.equal(slabs.length, 1, where);
            assert.equal(slabs[0].y0, footprint.bottom, `${where}: the slab's bottom`);
            // The crossover's slab is CROSSOVER_DECK.deck thick, right under the upper road; its parapets reach the top.
            assert.equal(slabs[0].y1, slab ? footprint.bottom + CROSSOVER_DECK.deck : footprint.top, `${where}: the slab's top`);
        }
    }
});

/**
 * World [x, y, z] of every vertex of every decor mesh (instances expanded), but the helicopter's (it flies) and the
 * batched hoardings' (boards, not structures).
 */
const decorVertices = ({ decor }) => {
    const points = [];
    const matrix = new THREE.Matrix4();
    const vertex = new THREE.Vector3();
    decor.updateMatrixWorld(true);
    decor.traverse((object) => {
        if (!object.isMesh || object.isBatchedMesh || !object.geometry?.attributes.position) {
            return;
        }
        for (let up = object; up; up = up.parent) {
            if (up === decor.userData.helicopter) {
                return;
            }
        }
        const position = object.geometry.attributes.position;
        const matrices = [];
        for (let k = 0; k < (object.isInstancedMesh ? object.count : 1); k++) {
            if (object.isInstancedMesh) {
                object.getMatrixAt(k, matrix);
                matrices.push(matrix.clone().premultiply(object.matrixWorld));
            } else {
                matrices.push(object.matrixWorld);
            }
        }
        for (const world of matrices) {
            for (let n = 0; n < position.count; n++) {
                vertex.fromBufferAttribute(position, n).applyMatrix4(world);
                points.push(vertex.x, vertex.y, vertex.z);
            }
        }
    });
    return points;
};

/** The highest of `points` within `margin` of the ring (inside it, or that close to an edge). */
const highestNear = (points, ring, margin) => {
    const xs = ring.map(([x]) => x);
    const zs = ring.map(([, z]) => z);
    const [x0, x1, z0, z1] = [Math.min(...xs) - margin, Math.max(...xs) + margin, Math.min(...zs) - margin, Math.max(...zs) + margin];
    let top = -Infinity;
    for (let p = 0; p < points.length; p += 3) {
        const x = points[p];
        const z = points[p + 2];
        if (x >= x0 && x <= x1 && z >= z0 && z <= z1 && points[p + 1] > top && (insideRing(x, z, ring) || edgeDistance(x, z, ring) < margin)) {
            top = points[p + 1];
        }
    }
    return top;
};

/** The highest of `points` within `radius` (plan) of (x, z). */
const highestAround = (points, x, z, radius) => {
    let top = -Infinity;
    for (let p = 0; p < points.length; p += 3) {
        if (points[p + 1] > top && Math.hypot(points[p] - x, points[p + 2] - z) < radius) {
            top = points[p + 1];
        }
    }
    return top;
};

let over = 0;
let pillarOver = 0;
// A ring keeps its rectangle's top (solidSights), and a piece a wall cuts off a pit building's row can lie more than a row from
// the row's higher roof corner (Monaco's cambered pit lane: 0.13 m lower): the bound is SIGHT_STEP for the tag plus one SIGHT_STEP.
// A pillar, tower or stand is never cut (the counts above: a ring each), and sightTags.js restates its size and place: its
// ring's corners are its top's (5 cm: a stand's ring spans its post and its 8 cm casing), and its tag stands at most
// SIGHT_STEP (solidSights' span) over its own top.
check(`solid tags, ring by ring over the ground at its centre: no decor vertex within 2 cm stands above the tag's height; one within 4.1 m (a row: a roof's vertices sit on the rows) stands within 2 × SIGHT_STEP (${2 * SIGHT_STEP} m) under it; a pillar's, tower's or stand's ring has its structure's top corners within 5 cm of its own and its tag stands at most SIGHT_STEP over that top`, () => {
    const under = [];
    const high = [];
    const away = [];
    for (const build of builds) {
        const { slug, group, tags } = build;
        const points = decorVertices(build);
        for (const tag of tags) {
            const { rings, height, slabs } = tag.userData.sight;
            if (slabs.length > 0) {
                continue;
            }
            for (const ring of rings) {
                const ground = group.userData.sampler.heightAt((ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2);
                const own = highestNear(points, ring, 0.02) - ground;
                const near = highestNear(points, ring, 4.1) - ground;
                if (!(own <= height + 1e-3)) {
                    under.push(`${slug} ${tag.name}: a vertex ${own.toFixed(3)} m up, the tag ${height.toFixed(3)}`);
                }
                if (!(near >= height - 2 * SIGHT_STEP - 1e-3)) {
                    high.push(`${slug} ${tag.name}: the tag ${height.toFixed(3)} m, the highest within 4.1 m ${near.toFixed(3)}`);
                }
                over = Math.max(over, height - near);
                if (tag.name === 'sight-pit-building') {
                    continue;
                }
                if (!(own >= height - SIGHT_STEP - 1e-3)) {
                    away.push(`${slug} ${tag.name}: the tag ${height.toFixed(3)} m, its structure's top ${own.toFixed(3)}`);
                }
                for (const [x, z] of ring) {
                    const corner = highestAround(points, x, z, 0.05) - ground;
                    if (!(corner >= height - 2 * SIGHT_STEP - 1e-3)) {
                        away.push(`${slug} ${tag.name}: no top corner within 5 cm of [${x.toFixed(2)}, ${z.toFixed(2)}] (${corner.toFixed(3)} m, the tag ${height.toFixed(3)})`);
                    }
                }
                pillarOver = Math.max(pillarOver, height - own);
            }
        }
    }
    assert.deepEqual(under, [], 'a decor vertex above its tag');
    assert.deepEqual(high, [], 'a tag more than 2 × SIGHT_STEP above its structure');
    assert.deepEqual(away, [], 'a pillar, tower or stand ring off its structure');
});
console.log(`INFO the most a solid tag stands over the decor near one of its rings: ${over.toFixed(3)} m; over a pillar's, tower's or stand's own top: ${pillarOver.toFixed(3)} m`);

let nearest = Infinity;
check(`every row's sim wall point, both sides, keeps SIGHT_GAP (${SIGHT_GAP} m) off every tag ring`, () => {
    for (const { slug, track, tags } of builds) {
        const { count, xs, zs, nx, nz, wallLeft, wallRight } = track;
        for (const tag of tags) {
            for (const ring of tag.userData.sight.rings) {
                const box = [Infinity, Infinity, -Infinity, -Infinity];
                for (const [x, z] of ring) {
                    box[0] = Math.min(box[0], x - 1);
                    box[1] = Math.min(box[1], z - 1);
                    box[2] = Math.max(box[2], x + 1);
                    box[3] = Math.max(box[3], z + 1);
                }
                for (let i = 0; i < count; i++) {
                    for (const wall of [wallRight[i], -wallLeft[i]]) {
                        const x = xs[i] + nx[i] * wall;
                        const z = zs[i] + nz[i] * wall;
                        if (x < box[0] || x > box[2] || z < box[1] || z > box[3]) {
                            continue;
                        }
                        assert.ok(!insideRing(x, z, ring), `${slug} ${tag.name}: row ${i}'s wall point inside a ring`);
                        const distance = edgeDistance(x, z, ring);
                        nearest = Math.min(nearest, distance);
                        assert.ok(distance >= SIGHT_GAP - 1e-3, `${slug} ${tag.name}: row ${i}'s wall point ${distance.toFixed(3)} m off a ring`);
                    }
                }
            }
        }
    }
});
console.log(`INFO the nearest wall point to a tag ring: ${nearest.toFixed(3)} m`);

const tracksideOf = (build, obstacles) =>
    buildTrackside(build.track, build.circuit, {
        sampler: build.group.userData.sampler,
        materials: wallMaterialsOf(build.group),
        obstacles,
        decks: (build.group.userData.crossings ?? []).map((crossing) => crossing.deck).filter(Boolean),
    });

check('trackside.js: tracksideObstacles grows by exactly the tags\' rings; the barriers built with and without them are identical', () => {
    for (const build of builds) {
        const { slug, track, circuit, group, tags } = build;
        const full = tracksideObstacles(group, track, circuit);
        const saved = tags.map((tag) => tag.userData.sight);
        for (const tag of tags) {
            delete tag.userData.sight;
        }
        const masked = tracksideObstacles(group, track, circuit);
        tags.forEach((tag, k) => {
            tag.userData.sight = saved[k];
        });
        const own = new Set(saved.flatMap((sight) => sight.rings));
        assert.equal(full.length, masked.length + own.size, slug);
        assert.deepEqual(
            full.filter((ring) => !own.has(ring)),
            masked,
            `${slug}: the other obstacles in the same order`
        );
        const withTags = tracksideOf(build, full);
        const without = tracksideOf(build, masked);
        assert.deepEqual(withTags.userData.trackside, without.userData.trackside, `${slug}: counts`);
        assert.equal(geometryHash(withTags), geometryHash(without), `${slug}: vertices`);
        build.stats = withTags.userData.trackside;
    }
});

check('trackDressing.js buildNeon\'s pick (first mesh with a tag and an emissiveMap) and the first mesh with any tag are OSM facades', () => {
    for (const { slug, group } of builds) {
        for (const pick of [firstMesh(group, (o) => o.userData.sight && o.material?.emissiveMap), firstMesh(group, (o) => o.userData.sight)]) {
            if (pick !== null) {
                assert.equal(pick.userData.sight.slabs, undefined, `${slug}: ${pick.name || pick.type}`);
            }
        }
    }
});

check('the tag of a house is {rings, height, tops}: a finite roof for every ring, over the ground at its middle; every outline of the file but those at the road has one', () => {
    for (const { slug, track, group } of builds) {
        const houses = group.children.filter((child) => child.isMesh && child.userData.sight);
        const tagged = new Set();
        for (const { userData: { sight } } of houses) {
            assert.deepEqual(Object.keys(sight).sort(), ['height', 'rings', 'tops'], slug);
            assert.equal(sight.tops.length, sight.rings.length, `${slug}: a roof a ring`);
            sight.rings.forEach((ring, k) => {
                const x = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
                const z = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
                assert.ok(Number.isFinite(sight.tops[k]) && sight.tops[k] > group.userData.sampler.heightAt(x, z) + 2, `${slug}: house ${k}'s roof at ${sight.tops[k]}`);
                tagged.add(ring);
            });
        }
        assert.equal(tagged.size, track.landmarks.buildings.length, `${slug}: ${tagged.size} houses`);
    }
});

check('barrierTopY: Float32Array(count × 2) on the decor group, equal to barrierTops row by row, NaN exactly on its bare rows', () => {
    for (const build of builds) {
        const { slug, track, circuit, group, decor } = build;
        const { count, halfWidths } = track;
        const field = decor.userData.barrierTopY;
        assert.ok(field instanceof Float32Array && field.length === count * 2, slug);
        // barrierTops' kind 1 (decor's tyre wall or Tecpro on barrierRanges ± 6 rows) on a wall line in front of its face.
        const bare = new Uint8Array(count * 2);
        const face = circuit.runoff === 'asphalt' ? 8.4 : 8.25;
        for (const range of circuit.runoff === 'none' ? [] : curvatureRanges(track, 0.022, 4)) {
            const side = -range.side;
            for (let r = range.from - 6; r <= range.to + 6; r++) {
                const i = ((r % count) + count) % count;
                if (!((side > 0 ? track.wallRight : track.wallLeft)[i] - halfWidths[i] > face - 0.01)) {
                    bare[i * 2 + (side > 0)] = 1;
                }
            }
        }
        const top = barrierTops(track, circuit, group.userData.sampler);
        let nan = 0;
        for (let k = 0; k < count * 2; k++) {
            if (bare[k]) {
                assert.ok(Number.isNaN(field[k]), `${slug}: row ${k >> 1} bare`);
                nan++;
            } else {
                assert.equal(field[k], Math.fround(top(k >> 1, (k & 1) * 2 - 1)), `${slug}: row ${k >> 1} side ${k & 1}`);
            }
        }
        build.nan = nan;
    }
});

for (const { slug, tags, track, stats, nan } of builds) {
    const parts = STRUCTURES.map((name) => {
        const own = tags.filter((tag) => tag.name === `sight-${name}`).map((tag) => tag.userData.sight);
        const decks = own.filter((sight) => sight.slabs.length > 0);
        const solids = own.filter((sight) => sight.slabs.length === 0);
        const heights = solids.map((sight) => sight.height);
        const deckText = decks.map((sight) => `deck ${sight.rings.length} rings ${(sight.slabs[0].y1 - sight.slabs[0].y0).toFixed(2)} m`);
        const solidText = solids.length ? [`solid ${solids.length} tags ${solids.reduce((sum, sight) => sum + sight.rings.length, 0)} rings h ${Math.min(...heights).toFixed(2)}..${Math.max(...heights).toFixed(2)}`] : [];
        return `${name} [${[...deckText, ...solidText].join('; ') || '-'}]`;
    });
    console.log(`INFO ${slug}: ${parts.join(', ')}; barrierTopY ${track.count * 2 - nan} finite, ${nan} NaN; trackside armco ${stats.armcoRows}, concrete ${stats.concreteRows} rows`);
}

delete globalThis.document;
console.log(`sight-tag-selftest: ${checks} checks passed`);
