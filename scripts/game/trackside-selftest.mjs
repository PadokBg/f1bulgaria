/**
 * Self-test of the trackside barriers (resources/js/game/trackside.js) and
 * the track-edge changes that came with them in step 7 W1 (mesh.js:
 * W1.2 bollards and start-stand boards, W1.4 stand constants, W6.1 street
 * verge, the untextured verge colour).
 *
 *   node scripts/game/trackside-selftest.mjs
 *
 * Checks:
 *   1. source contracts: no distance markers (the black bollards), the
 *      grass mean the ground-textures selftest pins;
 *   2. barrierKinds on all 24 circuits: nothing on street circuits, nothing
 *      where decor.js draws a tyre wall or Tecpro or the pit wall, armco in
 *      the pit lane's mouths, concrete on the pit straight's other side;
 *   3. the built barriers on all 24 circuits (phone, desktop and the rescue
 *      tier's light profile): plain meshes on the two given materials with
 *      the pit wall's attribute set, no vertex inside the drivable corridor
 *      (track.wallLeft/wallRight), the rail crests on the wall line, runs
 *      tucked behind decor's barriers, budgets (triangles, meshes, posts);
 *   4. the procedural stands on all 24 circuits: every section's front clear
 *      of the sim's wall and of decor's catch fence;
 *   5. the full track group (canvas stubbed) on Monza, Spa, Interlagos,
 *      Losail, Las Vegas and Monaco, desktop and phone: decor's wall
 *      materials are found and the concrete one is the pit wall's plain
 *      mesh; attaching the barriers adds no program variant (the
 *      material/mesh keys three builds a program from); the stands' fences
 *      and the start stand's boards stand behind the wall line, the boards
 *      read left to right and carry Падок's words and the circuit's name
 *      (never "F1"); the stand (1.44 m front, a matte roof, 0.6-scale
 *      figures in the front row) and its crowd UV (seats along the track,
 *      rows up the slope); the street verge ends at half + 4.05; the
 *      untextured verge shows the grass mean × grassTint.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { curvatureRanges } from '../../resources/js/game/sim.js';
import { createTerrainSampler } from '../../resources/js/game/terrain.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { vergeHeight } from '../../resources/js/game/mesh.js';
import {
    ARMCO,
    BARRIER,
    CONCRETE_WALL,
    TRACKSIDE_CHUNK_ROWS,
    attachTrackside,
    barrierKinds,
    buildTrackside,
    tracksideObstacles,
} from '../../resources/js/game/trackside.js';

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

const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry);
const tracks = new Map(
    SLUGS.map((slug) => {
        const circuit = circuitFor(slug);
        return [slug, { circuit, track: prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuit) }];
    })
);
const wrap = (row, count) => ((row % count) + count) % count;

// ── 1. Source contracts ──────────────────────────────────────────────────

check('mesh.js: the distance markers (black bollards) are gone, the grass mean is pinned', () => {
    const mesh = readFileSync('resources/js/game/mesh.js', 'utf8');
    assert.ok(!/buildDistanceMarkers|COLORS\.marker/.test(mesh), 'no bollards');
    assert.match(mesh, /export const GRASS_TEXTURE_MEAN = 0x606c3c;/);
    // The board orientation check below uses the stand's quaternion as built here.
    assert.match(mesh, /quaternion\.setFromAxisAngle\(UP, Math\.atan2\(tx\[i\], tz\[i\]\) \+ \(sign < 0 \? Math\.PI : 0\)\);/);
});

// ── 2. Kinds ─────────────────────────────────────────────────────────────

check(`barrierKinds on ${SLUGS.length} circuits`, () => {
    assert.equal(SLUGS.length, 24);
    for (const [slug, { circuit, track }] of tracks) {
        const kinds = barrierKinds(track, circuit);
        const { count } = track;
        if (circuit.streetWalls) {
            assert.ok(kinds.left.every((k) => k === BARRIER.none) && kinds.right.every((k) => k === BARRIER.none), `${slug}: street`);
            continue;
        }
        const tableOf = (side) => (side > 0 ? kinds.right : kinds.left);
        if (circuit.runoff !== 'none') {
            for (const range of curvatureRanges(track, 0.022, 4)) {
                for (let r = range.from - 6; r <= range.to + 6; r++) {
                    assert.equal(tableOf(-range.side)[wrap(r, count)], BARRIER.decor, `${slug} row ${r}: decor's barrier`);
                }
            }
        }
        const pit = track.pitLane;
        assert.ok(pit, `${slug}: a pit lane`);
        // decor's pit wall; the lane mouths (the sim's wall ramps from the
        // lane's outer edge into the pit wall's end) get armco.
        let mouthRows = 0;
        let mouthArmco = 0;
        for (let r = pit.from + 1; r < pit.to; r++) {
            const kind = tableOf(pit.sign)[wrap(r, count)];
            if (r >= pit.wallFrom && r <= pit.wallTo) {
                assert.equal(kind, BARRIER.decor, `${slug} row ${r}: decor's pit wall`);
            } else {
                mouthRows++;
                mouthArmco += kind === BARRIER.armco ? 1 : 0;
            }
        }
        assert.ok(mouthArmco >= mouthRows * 0.9, `${slug}: armco in the pit lane's mouths (${mouthArmco} of ${mouthRows} rows)`);
        let concrete = 0;
        for (let r = pit.from; r <= pit.to; r++) {
            const kind = tableOf(-pit.sign)[wrap(r, count)];
            assert.ok(kind !== BARRIER.armco, `${slug} row ${r}: no armco on the pit straight`);
            concrete += kind === BARRIER.concrete ? 1 : 0;
        }
        assert.ok(concrete > (pit.to - pit.from) * 0.5, `${slug}: concrete along the pit straight (${concrete})`);
        const armco = [...kinds.left, ...kinds.right].filter((k) => k === BARRIER.armco).length;
        assert.ok(armco > count * 0.9, `${slug}: armco on most of the lap (${armco} of ${count * 2})`);
    }
});

// ── 3. Built barriers ────────────────────────────────────────────────────

const materials = () => {
    const concrete = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const steel = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, metalness: 0.6 });
    return { concrete, steel };
};

/**
 * Nearest centreline row of a point (grid of 16 m plan cells, ±2 cells: a
 * barrier stands up to ~18 m from the centreline), preferring the
 * rows whose road level (banking carried out) is within 2.5 m of its height: at a grade separation (Suzuka's crossover,
 * 3.9 m) a car is on its own road, as the sim's ±10-row search window keeps
 * it. A barrier stands within ~1.3 m of its own road's level.
 *
 * @param {import('../../resources/js/game/track.js').Track} track
 */
function centrelineIndex(track) {
    const cell = 16;
    const grid = new Map();
    const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    for (let i = 0; i < track.count; i++) {
        const k = key(track.xs[i], track.zs[i]);
        let list = grid.get(k);
        if (!list) {
            grid.set(k, (list = []));
        }
        list.push(i);
    }
    return (x, y, z) => {
        let best = -1;
        let bestSq = Infinity;
        let any = -1;
        let anySq = Infinity;
        const cx = Math.floor(x / cell);
        const cz = Math.floor(z / cell);
        for (let dx = -2; dx <= 2; dx++) {
            for (let dz = -2; dz <= 2; dz++) {
                for (const i of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
                    const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
                    if (d < anySq) {
                        anySq = d;
                        any = i;
                    }
                    // The road's level carried out to the point (banking: Zandvoort's
                    // 18° turns lift a wall 16 m out by ~5 m).
                    const lateral = (x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i];
                    if (d < bestSq && Math.abs(track.ys[i] - lateral * track.bankSlope[i] - y) <= 2.5) {
                        bestSq = d;
                        best = i;
                    }
                }
            }
        }
        return best >= 0 ? best : any;
    };
}

/**
 * The sim's reading of a plan point (track.js projectOnTrack + sim.js
 * sampleCyclic): the nearest centreline point, the lateral offset along its
 * normal, and the wall on that side at the projection.
 */
function lateralAndWall(track, nearest, x, y, z) {
    const i = nearest(x, y, z);
    const { count, spacing } = track;
    const dx = x - track.xs[i];
    const dz = z - track.zs[i];
    const lateral = dx * track.nx[i] + dz * track.nz[i];
    const along = dx * track.tx[i] + dz * track.tz[i];
    const steps = along / spacing;
    const base = Math.floor(steps);
    const t = steps - base;
    const values = lateral > 0 ? track.wallRight : track.wallLeft;
    const a = values[wrap(i + base, count)];
    const b = values[wrap(i + base + 1, count)];

    return { lateral, wall: a + (b - a) * t, row: i + steps };
}

const ATTRIBUTES = 'color,normal,position,uv';
const fenceMargins = {};
const budgets = { desktop: 0, phone: 0, light: 0 };
const chords = {};
const insides = {};
const ends = {};
// The rescue tier (light): the phone's profile and posts, the desktop's shadow.
for (const [tier, lowPower, light] of [['desktop', false, false], ['phone', true, true], ['light', false, true]]) {
    check(`built barriers on 24 circuits (${tier}): plain meshes, pit-wall attributes, outside the corridor, crests on the wall line, tucks, budgets`, () => {
        for (const [slug, { circuit, track }] of tracks) {
            const mats = materials();
            const sampler = createTerrainSampler(track, circuit, { lowPower });
            const fakeGroup = new THREE.Group();
            fakeGroup.userData.pitRange = track.pitLane ? { from: track.pitLane.from, to: track.pitLane.to, sign: track.pitLane.sign } : { from: 0, to: 0, sign: 1 };
            const group = buildTrackside(track, circuit, { lowPower, light, sampler, materials: mats, obstacles: tracksideObstacles(fakeGroup, track, circuit) });
            const stats = group.userData.trackside;
            if (circuit.streetWalls) {
                assert.equal(group.children.length, 0, `${slug}: nothing on a street circuit`);
                continue;
            }
            assert.ok(group.children.length > 0, slug);
            assert.ok(stats.meshes <= 2 * Math.ceil(track.count / TRACKSIDE_CHUNK_ROWS), `${slug}: ${stats.meshes} meshes`);
            // Roadmap W1.2: phone draw calls ≤ +20 on Monza (one per mesh at most, before culling).
            if (slug === 'monza') {
                assert.ok(stats.meshes <= 20, `monza: ${stats.meshes} meshes`);
            }
            assert.ok(stats.triangles <= (light ? 46000 : 90000), `${slug}: ${stats.triangles} triangles`);
            // A post a row on desktop, every other row on phones and the rescue tier; none on a lone row.
            const postShare = stats.posts / stats.armcoRows;
            assert.ok(light ? postShare > 0.48 && postShare <= 0.52 : postShare > 0.99 && postShare <= 1, `${slug}: ${stats.posts} posts on ${stats.armcoRows} armco rows`);
            budgets[tier] = Math.max(budgets[tier], stats.triangles);
            // Runs meet decor's barriers (the pit wall's two ends at least) tucked behind them.
            assert.ok(stats.tucks >= 2, `${slug}: ${stats.tucks} tucked ends`);
            ends[slug] = stats.ends;
            ends[`${slug}:edges`] = 0;
            const flares = stats.ends;

            const nearest = centrelineIndex(track);
            const crestRows = new Set();
            const crest = new Set();
            let chord = 0;
            let inside = 0;
            let insideAt = '';
            let chordAt = '';
            for (const mesh of group.children) {
                assert.ok(mesh.isMesh && !mesh.isInstancedMesh && !mesh.isBatchedMesh, `${slug}: plain Mesh`);
                assert.ok(mesh.material === mats.steel || mesh.material === mats.concrete, `${slug}: decor's instances only`);
                assert.equal(Object.keys(mesh.geometry.attributes).sort().join(','), ATTRIBUTES, `${slug}: the pit wall's attribute set`);
                assert.equal(mesh.geometry.attributes.color.itemSize, 3, 'no vertex alpha');
                assert.equal(mesh.castShadow, !lowPower, 'phones cast no shadow, the rescue tier keeps it');
                assert.ok(mesh.frustumCulled && mesh.geometry.boundingSphere, 'culled per chunk');
                const position = mesh.geometry.attributes.position;
                for (let v = 0; v < position.count; v++) {
                    const hit = lateralAndWall(track, nearest, position.getX(v), position.getY(v), position.getZ(v));
                    // The sim's wall is piecewise (nearest row, sampled along its
                    // tangent): on a ramp inside a tight turn a vertex can sit a few
                    // cm inside it. Measured per circuit below; 5 cm at most.
                    if (hit.wall - Math.abs(hit.lateral) > inside) {
                        inside = hit.wall - Math.abs(hit.lateral);
                        insideAt = `vertex ${v} at ${hit.lateral.toFixed(3)} m, wall ${hit.wall.toFixed(3)} (row ${hit.row.toFixed(1)})`;
                    }
                    if (mesh.material === mats.steel && Math.abs(Math.abs(hit.lateral) - hit.wall) < 0.01) {
                        crestRows.add(`${Math.sign(hit.lateral)}:${Math.round(hit.row)}`);
                        crest.add(v);
                    }
                }
                // Between two rows a rail is a chord, while the sim's wall there
                // follows the two rows' tangents: on the outside of a turn the
                // chord runs inside it. How far (the car's body hides a few cm).
                const index = mesh.geometry.index;
                for (let t = 0; t < index.count; t += 3) {
                    for (let e = 0; e < 3; e++) {
                        const a = index.getX(t + e);
                        const b = index.getX(t + ((e + 1) % 3));
                        if (crest.has(a) && crest.has(b)) {
                            const mid = (k) => (position.getComponent(a, k) + position.getComponent(b, k)) / 2;
                            const hit = lateralAndWall(track, nearest, mid(0), mid(1), mid(2));
                            if (hit.wall - Math.abs(hit.lateral) > chord) {
                                chord = hit.wall - Math.abs(hit.lateral);
                                chordAt = `row ${hit.row.toFixed(1)}, lateral ${hit.lateral.toFixed(2)}, wall ${hit.wall.toFixed(2)}, edge ${Math.hypot(position.getX(a) - position.getX(b), position.getZ(a) - position.getZ(b)).toFixed(2)} m`;
                            }
                        }
                    }
                }
                crest.clear();
                // A buried end: a rail edge from over the ground (a rail's
                // lowest point stands 0.38 m over it) to well under it (a buried
                // end's lower rail, 0.4-0.7 m) runs ARMCO.flare.along on, flared
                // out: a ~20° ramp into the ground. (Placed in the next row's
                // frame, inside a hairpin it dropped under its own ring: a 70°
                // strip.)
                if (mesh.material === mats.steel) {
                    // ARMCO.flare.along on, one of ARMCO.flare.out further out.
                    const reach = ARMCO.flare.out.map((out) => Math.hypot(ARMCO.flare.along, out));
                    // The visible ground under a vertex: the verge between the two
                    // rows it projects between (Raidillon climbs 0.7 m a row), or
                    // the terrain where that is higher.
                    const ground = (v) => {
                        const x = position.getX(v);
                        const z = position.getZ(v);
                        const hit = lateralAndWall(track, nearest, x, position.getY(v), z);
                        const base = Math.floor(hit.row);
                        const f = hit.row - base;
                        const verge = (1 - f) * vergeHeight(track, wrap(base, track.count), hit.lateral, -0.12) + f * vergeHeight(track, wrap(base + 1, track.count), hit.lateral, -0.12);
                        return Math.max(verge, sampler.heightAt(x, z));
                    };
                    for (let t = 0; t < index.count; t += 3) {
                        for (let e = 0; e < 3; e++) {
                            const a = index.getX(t + e);
                            const b = index.getX(t + ((e + 1) % 3));
                            const plan = Math.hypot(position.getX(a) - position.getX(b), position.getZ(a) - position.getZ(b));
                            const low = position.getY(a) < position.getY(b) ? a : b;
                            const high = low === a ? b : a;
                            // From over the ground into it. (A post's edges stand
                            // vertical: plan under 0.2 m. Inside a chicane the rows
                            // fold, and a run's first rings can sit under another
                            // row's higher verge: both ends under it.)
                            if (plan >= 0.2 && position.getY(high) > ground(high) + 0.2 && position.getY(low) < ground(low) - 0.3) {
                                ends[`${slug}:edges`] = (ends[`${slug}:edges`] ?? 0) + 1;
                                assert.ok(plan >= reach[0] - 0.1 && plan <= reach[reach.length - 1] + 0.1, `${slug}: a buried end drops ${Math.abs(position.getY(a) - position.getY(b)).toFixed(2)} m over ${plan.toFixed(2)} m (row ${nearest(position.getX(low), position.getY(low), position.getZ(low))}, y ${position.getY(low).toFixed(2)}, ground ${ground(low).toFixed(2)})`);
                            }
                        }
                    }
                }
            }
            assert.ok(ends[`${slug}:edges`] >= flares, `${slug}: every buried end checked (${ends[`${slug}:edges`]} edges, ${flares} ends)`);
            assert.ok(inside <= 0.05, `${slug}: ${insideAt}`);
            insides[slug] = Math.max(insides[slug] ?? 0, inside);
            assert.ok(chord <= 0.06, `${slug}: a rail chord runs ${chord.toFixed(3)} m inside the sim's wall (${chordAt})`);
            chords[slug] = Math.max(chords[slug] ?? 0, chord);
            // Every armco row has a rail crest on its wall line.
            const kinds = barrierKinds(track, circuit);
            let armco = 0;
            let crested = 0;
            for (const side of [-1, 1]) {
                const table = side > 0 ? kinds.right : kinds.left;
                for (let i = 0; i < track.count; i++) {
                    if (table[i] === BARRIER.armco && table[(i + 1) % track.count] === BARRIER.armco) {
                        armco++;
                        crested += crestRows.has(`${side}:${i}`) || crestRows.has(`${side}:${i + 1}`) ? 1 : 0;
                    }
                }
            }
            assert.ok(crested >= armco * 0.95, `${slug}: crests on the wall line at ${crested} of ${armco} armco rows`);
        }
        // Runs that stop in the open end buried: 101 on the 19 permanent circuits today.
        const buried = Object.entries(ends).filter(([key]) => !key.includes(':')).reduce((sum, [, n]) => sum + n, 0);
        assert.ok(buried >= 80, `${buried} buried run ends`);
    });
}

check('the normals are three computeVertexNormals\' (done on the typed arrays)', () => {
    const { circuit, track } = tracks.get('monza');
    const group = buildTrackside(track, circuit, { sampler: createTerrainSampler(track, circuit, {}), materials: materials() });
    for (const mesh of group.children) {
        const reference = mesh.geometry.clone();
        reference.computeVertexNormals();
        const ours = mesh.geometry.attributes.normal.array;
        const theirs = reference.attributes.normal.array;
        assert.equal(ours.length, theirs.length);
        for (let k = 0; k < ours.length; k++) {
            assert.ok(Math.abs(ours[k] - theirs[k]) < 1e-6, `normal component ${k}: ${ours[k]} vs ${theirs[k]}`);
        }
    }
});

check('no material, no barrier (a stand-in material could be a new program)', () => {
    const { circuit, track } = tracks.get('monza');
    assert.equal(buildTrackside(track, circuit, { materials: null }).children.length, 0);
    assert.equal(buildTrackside(track, circuit, { materials: { concrete: new THREE.MeshStandardMaterial() } }).children.length, 0);
});

// ── 4. Procedural stands, 5. the full track group ────────────────────────

const gradient = () => ({ addColorStop() {} });
/** A 2D context stub per canvas; `canvas.words` keeps what was written on it. */
function stubCanvas() {
    const canvas = { width: 300, height: 150, words: [] };
    const context = new Proxy(
        {
            measureText: (text) => ({ width: String(text).length * 10 }),
            fillText: (text) => canvas.words.push(String(text)),
            createLinearGradient: gradient,
            createRadialGradient: gradient,
            createPattern: () => ({}),
            getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
        },
        { get: (target, key) => (key in target ? target[key] : () => {}) }
    );
    canvas.getContext = () => context;
    return canvas;
}
globalThis.document = { createElement: stubCanvas };
const { GRASS_TEXTURE_MEAN, GRANDSTAND, buildTrackMeshes, grandstandPlacements } = await import('../../resources/js/game/mesh.js');
const { wallMaterialsOf } = await import('../../resources/js/game/decor.js');
const { BRAND_WORDS, circuitNameBg } = await import('../../resources/js/game/hoardings.js');

check('the stand constants: a 1.44 m front, the armco tucks behind decor barriers', () => {
    assert.equal(GRANDSTAND.drop, 0.88);
    assert.ok(Math.abs(GRANDSTAND.height * (1 - GRANDSTAND.drop) - 1.44) < 1e-9, '1.44 m front');
    assert.ok(GRANDSTAND.clear >= 1, 'room for the armco and the fence in front of a stand');
    assert.ok(ARMCO.tuck > 0 && ARMCO.flare.out.every((out) => out > 0) && ARMCO.flare.sink > ARMCO.rails[1] + 0.31, 'tucks behind, ends buried');
});

check(`procedural stands on ${SLUGS.length} circuits: every section's front clear of the sim's wall and of decor's catch fence`, () => {
    let corner = 0;
    for (const [slug, { circuit, track }] of tracks) {
        if (!circuit.startGrandstands) {
            continue;
        }
        const { count, spacing, halfWidths } = track;
        const pit = track.pitLane ? { from: track.pitLane.from, to: track.pitLane.to, sign: track.pitLane.sign } : { from: 0, to: 0, sign: 1 };
        const step = Math.max(1, Math.round(GRANDSTAND.section / spacing));
        // decor.js barrierRanges ± 6 rows: tyre walls / Tecpro with their catch fence at half + 9.7.
        const decorRanges = circuit.streetWalls !== true && circuit.runoff !== 'none' ? curvatureRanges(track, 0.022, 4) : [];
        for (const placement of grandstandPlacements(track, circuit, pit)) {
            corner += placement.hoardings ? 0 : 1;
            const wall = placement.sign > 0 ? track.wallRight : track.wallLeft;
            for (let s = 0; s < placement.sections; s++) {
                const centre = placement.startRow + s * step;
                const front = halfWidths[wrap(centre, count)] + placement.gap;
                for (let r = centre - Math.ceil(step / 2); r <= centre + Math.ceil(step / 2); r++) {
                    const i = wrap(r, count);
                    const at = `${slug} stand at row ${placement.startRow}, row ${r}`;
                    assert.ok(front >= wall[i] + 1 - 1e-6, `${at}: front ${front.toFixed(2)}, wall ${wall[i].toFixed(2)}`);
                    const decor = decorRanges.some((range) => -range.side === placement.sign && wrap(r - (range.from - 6), count) <= range.to - range.from + 12);
                    if (decor) {
                        assert.ok(front >= halfWidths[i] + 9.7 + 0.3, `${at}: front ${front.toFixed(2)} behind decor's fence at ${(halfWidths[i] + 9.7).toFixed(2)}`);
                        assert.ok(!placement.fenceRuns.some(([from, to]) => r >= from && r <= to), `${at}: one catch fence, decor's`);
                    }
                }
            }
        }
    }
    assert.ok(corner >= 40, `${corner} corner stands`);
});

/** What three keys a program on (WebGLPrograms.getParameters, the parts a mesh or material can change here). */
function variantKey(object, material) {
    const maps = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'lightMap', 'bumpMap', 'displacementMap', 'envMap'];
    return [
        object.isBatchedMesh ? 'batched' : object.isInstancedMesh ? `instanced${object.instanceColor ? '+colour' : ''}` : object.type,
        material.type,
        material.vertexColors,
        material.side,
        material.transparent,
        material.alphaTest > 0,
        material.alphaToCoverage,
        material.flatShading,
        material.fog,
        material.customProgramCacheKey?.() ?? '',
        ...maps.map((name) => Boolean(material[name])),
        Boolean(object.geometry?.attributes?.tangent),
        object.geometry?.attributes?.color?.itemSize ?? 0,
    ].join('|');
}
function variants(root) {
    const keys = new Set();
    root.traverse((object) => {
        if (!object.material) {
            return;
        }
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
            keys.add(variantKey(object, material));
        }
    });
    return keys;
}

for (const slug of ['monza', 'spa', 'interlagos', 'losail', 'vegas', 'monaco']) {
    const { circuit, track } = tracks.get(slug);
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'phone' : 'desktop';
        const group = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true });

        check(`${slug} ${tier}: decor's wall materials; attaching the barriers adds no program variant`, () => {
            const walls = wallMaterialsOf(group);
            assert.ok(walls?.concrete && walls?.steel, 'decor.js wallMaterials (concrete, steel)');
            let pitWall = null;
            group.traverse((object) => {
                if (object.material === walls.concrete) {
                    pitWall = object;
                }
            });
            assert.ok(pitWall?.isMesh && !pitWall.isInstancedMesh && !pitWall.isBatchedMesh, 'the concrete is the pit wall, a plain Mesh');
            assert.equal(variantKey(pitWall, walls.steel), variantKey(pitWall, walls.concrete), 'steel keys like the concrete');
            const before = variants(group);
            const trackside = attachTrackside(group, track, circuit, lowPower);
            const added = [...variants(group)].filter((key) => !before.has(key));
            assert.deepEqual(added, [], 'no new variant');
            assert.equal(trackside.children.length > 0, !circuit.streetWalls, 'barriers on permanent circuits only');
            // Step 7 W6: a track file without scenery rows gets nothing but the barriers (with rows: scenery-selftest).
            assert.equal(group.children.at(-1), trackside, 'the barriers alone');
        });

        if (circuit.startGrandstands) {
            check(`${slug} ${tier}: the stands' fences and the start stand's boards behind the wall line, the boards read left to right and say Падок`, () => {
                let hoards = null;
                group.traverse((object) => {
                    const p = object.geometry?.parameters;
                    if (object.isInstancedMesh && p?.width === 0.3 && p?.height === 1.3) {
                        hoards = object;
                    }
                });
                assert.ok(hoards && hoards.count >= 3, 'the boards');
                const texture = hoards.material.map;
                assert.ok(texture.repeat.x > 0 && texture.repeat.y > 0, 'board text not mirrored by its repeat');
                const words = texture.image.words;
                assert.deepEqual([...new Set(words)].sort(), [...new Set([...BRAND_WORDS, circuitNameBg(slug)])].sort(), `board words: ${words.join(', ')}`);
                assert.ok(!words.some((word) => /F1|FORMULA|ФОРМУЛА|[A-Z]{2,}/i.test(word.replace('padok.bg', ''))), 'no "F1", no Latin words but the site');
                const stands = hoards.parent;
                const fences = stands.children.filter((child) => child.isMesh && !child.isInstancedMesh);
                assert.ok(fences.length >= 1, 'the fences');
                const nearest = centrelineIndex(track);
                const matrix = new THREE.Matrix4();
                const centre = new THREE.Vector3();
                const quaternion = new THREE.Quaternion();
                const scale = new THREE.Vector3();
                const face = new THREE.Vector3();
                const uDir = new THREE.Vector3();
                for (let n = 0; n < hoards.count; n++) {
                    hoards.getMatrixAt(n, matrix);
                    matrix.decompose(centre, quaternion, scale);
                    const hit = lateralAndWall(track, nearest, centre.x, centre.y, centre.z);
                    // The board is 0.3 m deep: its track face at centre − 0.15.
                    assert.ok(Math.abs(hit.lateral) - 0.15 >= hit.wall - 0.01, `board ${n} face at ${(Math.abs(hit.lateral) - 0.15).toFixed(2)}, wall ${hit.wall.toFixed(2)}`);
                    // The +x face looks at the track and its u runs to the viewer's right.
                    face.set(1, 0, 0).applyQuaternion(quaternion);
                    const i = Math.round(hit.row) % track.count;
                    const toTrack = new THREE.Vector3(track.xs[i] - centre.x, 0, track.zs[i] - centre.z).normalize();
                    assert.ok(face.dot(toTrack) > 0.9, 'the +x face looks at the track');
                    // BoxGeometry px: u grows towards local −z.
                    uDir.set(0, 0, -1).applyQuaternion(quaternion);
                    const right = new THREE.Vector3().crossVectors(toTrack.clone().negate(), new THREE.Vector3(0, 1, 0));
                    assert.ok(uDir.dot(right) > 0.9, `board ${n}: text not mirrored`);
                }
                // Every fence vertex behind the wall and the armco's posts. A
                // fence's vertices come in pairs (bottom, top) on one plan point:
                // the bottom's height picks the road it stands by (a 4 m top on
                // Spa's climb matched the next row's road level instead).
                let margin = Infinity;
                for (const fence of fences) {
                    const position = fence.geometry.attributes.position;
                    for (let v = 0; v < position.count; v++) {
                        const hit = lateralAndWall(track, nearest, position.getX(v), position.getY(v & ~1), position.getZ(v));
                        margin = Math.min(margin, Math.abs(hit.lateral) - hit.wall);
                        assert.ok(Math.abs(hit.lateral) >= hit.wall + 0.6, `fence vertex ${v} at ${hit.lateral.toFixed(2)}, wall ${hit.wall.toFixed(2)} (row ${hit.row.toFixed(2)})`);
                    }
                }
                fenceMargins[slug] = Math.min(fenceMargins[slug] ?? Infinity, margin);
            });

            check(`${slug} ${tier}: stand — 1.44 m front, a matte roof, 0.6-scale figures in the front row, crowd seats along the track and rows up the slope`, () => {
                let bodies = null;
                let roofs = null;
                let figures = null;
                group.traverse((object) => {
                    if (object.isInstancedMesh && Array.isArray(object.material) && object.material.some(({ map }) => map?.name === 'crowd-atlas')) {
                        bodies = object;
                    }
                });
                for (const object of bodies?.parent.children ?? []) {
                    const p = object.geometry?.parameters;
                    if (object.isInstancedMesh && p?.width === GRANDSTAND.depth * 0.92 && p?.height === 0.4) {
                        roofs = object;
                    }
                    if (object.isInstancedMesh && object.material.vertexColors === true && object.geometry.attributes.color && object.instanceColor) {
                        figures = object;
                    }
                }
                assert.ok(bodies && roofs && figures, 'the stand bodies, roofs and figures');
                // Metalness 0.45 left the underside, lit by the sky only, black.
                assert.equal(roofs.material.metalness, 0.1);
                assert.equal(roofs.material.roughness, 0.8);
                // Ten seats a section in one row, some empty; 0.6 scale (± the hash jitter).
                assert.ok(figures.count <= bodies.count * 10 && figures.count >= bodies.count * 6, `${figures.count} figures on ${bodies.count} sections`);
                const figure = new THREE.Matrix4();
                const body = new THREE.Matrix4();
                const at = new THREE.Vector3();
                const spot = new THREE.Vector3();
                const turn = new THREE.Quaternion();
                const size = new THREE.Vector3();
                const centres = [];
                for (let n = 0; n < bodies.count; n++) {
                    bodies.getMatrixAt(n, body);
                    centres.push(new THREE.Vector3().setFromMatrixPosition(body));
                }
                for (let n = 0; n < figures.count; n++) {
                    figures.getMatrixAt(n, figure);
                    figure.decompose(at, turn, size);
                    assert.ok(size.y >= 0.6 * 0.88 - 1e-6 && size.y <= 0.6 * 1.1 + 1e-6 && size.x <= 0.6 * 1.1 + 1e-6, `figure ${n} scale ${size.y.toFixed(3)}`);
                    // In its section's frame: the front row sits 0.4 m behind the bank's front edge.
                    let nearestBody = 0;
                    for (let b = 1; b < centres.length; b++) {
                        if (centres[b].distanceToSquared(at) < centres[nearestBody].distanceToSquared(at)) {
                            nearestBody = b;
                        }
                    }
                    bodies.getMatrixAt(nearestBody, body);
                    spot.copy(at).applyMatrix4(body.invert());
                    assert.ok(Math.abs(spot.x - (GRANDSTAND.depth / 2 - 0.4)) <= 0.06, `figure ${n} at ${spot.x.toFixed(2)} m in its section: the front row only`);
                }
                const { position, uv } = bodies.geometry.attributes;
                const top = bodies.geometry.groups.find((g) => g.materialIndex === 2);
                const half = GRANDSTAND.height / 2;
                const verts = [];
                for (let k = top.start; k < top.start + top.count; k++) {
                    const v = bodies.geometry.index ? bodies.geometry.index.getX(k) : k;
                    verts.push({ x: position.getX(v), y: position.getY(v), z: position.getZ(v), u: uv.getX(v), v: uv.getY(v) });
                }
                for (const p of verts) {
                    if (p.x > 0) {
                        assert.ok(Math.abs(p.y + half - GRANDSTAND.height * (1 - GRANDSTAND.drop)) < 1e-4, 'front edge 1.44 m up');
                    }
                }
                const front = verts.filter((p) => p.x > 0);
                const back = verts.filter((p) => p.x < 0);
                assert.ok(Math.min(...back.map((p) => p.v)) > Math.max(...front.map((p) => p.v)), 'rows (v) grow up the slope');
                const slope = Math.hypot(GRANDSTAND.depth, GRANDSTAND.height * GRANDSTAND.drop);
                assert.ok(Math.abs(Math.max(...verts.map((p) => p.v)) - slope / 16) < 1e-4, '0.8 m rows');
                const spanU = Math.max(...verts.map((p) => p.u)) - Math.min(...verts.map((p) => p.u));
                const length = Math.max(...verts.map((p) => p.z)) - Math.min(...verts.map((p) => p.z));
                assert.ok(Math.abs(spanU - length / 11) < 1e-4, '0.55 m seats along the track');
                assert.ok(Math.abs(length - Math.round(GRANDSTAND.section / track.spacing) * track.spacing) < 1e-4, 'sections close the gaps');
            });
        }

        const shortVerge = circuit.streetWalls === true;
        check(`${slug} ${tier}: the verge (street: ends behind the wall; untextured: grass mean × tint)`, () => {
            const verge = group.userData.surfaces.grass;
            const expected = new THREE.Color(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(circuit.grassTint ?? 0xffffff));
            assert.ok(verge.color.equals(expected), 'grass mean × grassTint');
            let mesh = null;
            group.traverse((object) => {
                if (object.material === verge) {
                    mesh = object;
                }
            });
            const lateral = mesh.geometry.attributes.aLateral;
            const halfWidth = mesh.geometry.attributes.aHalfWidth;
            const away = shortVerge ? -track.pitLane.sign : 1;
            let far = 0;
            for (let v = 0; v < lateral.count; v++) {
                if (Math.sign(lateral.getX(v)) === away || !shortVerge) {
                    far = Math.max(far, Math.abs(lateral.getX(v)) - halfWidth.getX(v));
                }
            }
            if (shortVerge) {
                assert.ok(far <= 4.05 + 1e-4, `street verge ends at half + ${far.toFixed(2)}`);
            } else {
                assert.ok(Math.abs(far - 13) < 1e-4, `the full verge (${far.toFixed(2)})`);
            }
        });
    }
}

delete globalThis.document;
console.log(`vertices inside the sim's wall, worst (m): ${Object.entries(insides).map(([slug, m]) => `${slug} ${m.toFixed(3)}`).join(', ')}`);
console.log(`rail chords inside the sim's wall, worst (m): ${Object.entries(chords).map(([slug, m]) => `${slug} ${m.toFixed(3)}`).join(', ')}`);
console.log(`stand fences behind the sim's wall, nearest (m): ${Object.entries(fenceMargins).map(([slug, m]) => `${slug} ${m.toFixed(2)}`).join(', ')}`);
console.log(`buried run ends (and their checked edges): ${Object.keys(ends).filter((key) => !key.includes(':')).map((slug) => `${slug} ${ends[slug]} (${ends[`${slug}:edges`]})`).join(', ')}`);
console.log(`trackside selftest: ${checks} checks passed (budgets: desktop ≤ ${budgets.desktop} triangles, phone ≤ ${budgets.phone}, rescue ≤ ${budgets.light}; armco ${ARMCO.rails.length} rails, wall ${CONCRETE_WALL.top} m)`);
