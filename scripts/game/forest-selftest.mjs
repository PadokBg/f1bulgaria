/**
 * Step 7 W6 T2, F6 and Montreal's half of W1: what vegetation.js plants where.
 *
 *   node scripts/game/forest-selftest.mjs [--only=<words of one check's name>]
 *
 * - Monza on Medium (CO-12, written before anything else here changed): the
 *   near trees beside 500–1,000 m are High's, tree for tree, crown for crown.
 *   Its thinner crowns let the sun's glint blink through on the wet road at
 *   700–750 m (7/3 at every start; 3/2 with High's trees), so the crowns'
 *   shade over that road is checked too.
 * - The planted trees (circuits.js `treesPlantedFrom`, the track file's
 *   `landmarks.planted`): without them every other tree stands where it stands
 *   with them, on every tier.
 * - The seeds of landmarks.fill: an outline that comes or goes moves no tree
 *   but the ones that would stand in it.
 * - No tree and no bush, as drawn, in a house, within 6 m of a stand, on a
 *   service road, among houses, tents or parked cars, in the stadium or in
 *   water, and no bush in the pits or a run-off, on 24 circuits.
 * - Tier R: no planted tree and no kind of mesh the circuit had not. Every
 *   planted row of config/game-landmarks.php has its trees named.
 * - Mexico City's park: its own trees stay, the new ones begin 95 m from the
 *   centreline, cards alone on phones, nothing on R, the caps hold.
 * - A near tree over the drawn land comes down to it, and only such a one.
 * - Bushes in groups of three to seven, low, behind the barrier; tufts in the
 *   verge's own tone; far trees on phones no brighter than the sky (LD-A132
 *   §10). No shrub stands as a card.
 * - mesh.js and Game.js hand the raw landmarks and the stands over.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { sunDirectionFor } from '../../resources/js/game/atmosphere.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { GRASS_TEXTURE_MEAN, grandstandRings } from '../../resources/js/game/mesh.js';
import { SCENERY_TIERS, buildScenery } from '../../resources/js/game/scenery.js';
import { runoffRanges } from '../../resources/js/game/sim.js';
import { createTerrainSampler } from '../../resources/js/game/terrain.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { createTreeGeometry } from '../../resources/js/game/treeCanopy.js';
import { buildVegetation } from '../../resources/js/game/vegetation.js';

const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
let checks = 0;
function check(name, test) {
    if (only && !name.includes(only)) {
        return;
    }
    const note = test();
    checks++;
    console.log(`✓ ${name}${note ? `\n    ${note}` : ''}`);
}

const TIERS = {
    R: { quality: { shadows: 'off', postFx: false, csmQuality: 'low' } },
    'phone R': { lowPower: true, quality: { shadows: 'off', postFx: false, csmQuality: 'low' } },
    phone: { lowPower: true, quality: { shadows: 'low', postFx: false, csmQuality: 'low' } },
    low: { quality: { shadows: 'low', postFx: false, csmQuality: 'low' } },
    medium: { quality: { shadows: 'medium', postFx: true, csmQuality: 'medium' } },
    high: { quality: { shadows: 'high', postFx: true, csmQuality: 'high' } },
    ultra: { quality: { shadows: 'high', postFx: true, csmQuality: 'ultra', ao: true } },
};
const SLUGS = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8')).map((track) => track.slug);
const FLAT = { heightAt: () => 0 };
const source = readFileSync('resources/js/game/vegetation.js', 'utf8');
/** vegetation.js LOD_DISTANCE, TREE_CLEARANCE_EXTRA's farther neighbours read from the text: they are no exports. */
const constant = (pattern) => {
    const found = pattern.exec(source);
    assert.ok(found, `vegetation.js no longer says ${pattern}: read it again`);
    return Number(found[1]);
};
const LOD = constant(/const LOD_DISTANCE = (\d+);/);
const PHONE = { near: 1200, total: 3200 };
/** Where withoutPlanted puts a point, metres */
const OFF_THE_MAP = 1e6;

const circuits = new Map();
function circuitOf(slug) {
    if (!circuits.has(slug)) {
        const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
        const circuit = circuitFor(slug);
        const track = prepareTrack(data, circuit);
        circuits.set(slug, { data, circuit, track, stands: grandstandRings(track, circuit, track.pitLane) });
    }
    return circuits.get(slug);
}

const isNear = (mesh) => mesh.name.startsWith('forest-') && mesh.name !== 'forest-billboards';

/** One build as mesh.js asks for it, read back from its meshes. A tree's line holds its kind, place, size and turn. */
const forests = new Map();
function forestOf(slug, tier, change) {
    const key = change ? null : `${slug} ${tier}`;
    if (key && forests.has(key)) {
        return forests.get(key);
    }
    const forest = readForest(slug, tier, change ?? {});
    if (key) {
        forests.set(key, forest);
    }
    return forest;
}

function readForest(slug, tier, { sampler = FLAT, ...change }) {
    const { data, circuit, track, stands } = circuitOf(slug);
    const vegetation = buildVegetation(change.track ?? track, change.circuit ?? circuit, sampler, { ...TIERS[tier], birds: false, landmarks: change.landmarks ?? data.landmarks, stands });
    const forest = { near: [], cards: [], bushes: [], kinds: vegetation.group.children.map((mesh) => mesh.name), crowns: [] };
    const matrix = new THREE.Matrix4();
    for (const mesh of vegetation.group.children) {
        const list = isNear(mesh) ? forest.near : mesh.name === 'forest-billboards' ? forest.cards : mesh.name === 'verge-bushes' ? forest.bushes : null;
        const count = list ? mesh.userData.flickerGuard?.full ?? mesh.count : 0;
        for (let n = 0; n < count; n++) {
            mesh.getMatrixAt(n, matrix);
            const e = matrix.elements;
            if (e[12] > OFF_THE_MAP / 2) {
                continue;
            }
            list.push({ x: e[12], y: e[13], z: e[14], tall: e[5], line: [mesh.name, ...[e[12], e[13], e[14], e[0], e[2], e[5]].map((v) => v.toFixed(3))].join(' ') });
        }
        if (isNear(mesh)) {
            forest.crowns.push(digest(Array.from(mesh.geometry.attributes.position.array, (v) => v.toFixed(4))));
        }
    }
    vegetation.dispose();
    return forest;
}

const digest = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
const linesOf = (trees) => trees.map((tree) => tree.line).sort();
/** What is in `a` and not in `b`, by their lines. */
const missing = (a, b) => {
    const lines = new Set(b.map((tree) => tree.line));
    return a.filter((tree) => !lines.has(tree.line));
};

/** The centreline sample nearest to a plan point, on the side the point lies, through a grid of the test's own. */
const grids = new Map();
function nearest(track, x, z, reach = 700) {
    const cell = 50;
    if (!grids.has(track)) {
        const grid = new Map();
        for (let i = 0; i < track.count; i++) {
            const key = `${Math.floor(track.xs[i] / cell)},${Math.floor(track.zs[i] / cell)}`;
            grid.set(key, [...(grid.get(key) ?? []), i]);
        }
        grids.set(track, grid);
    }
    const grid = grids.get(track);
    const [cx, cz] = [Math.floor(x / cell), Math.floor(z / cell)];
    let best = Infinity;
    let row = -1;
    for (let ring = 0; ring * cell <= reach + cell && (ring - 1) * cell <= best; ring++) {
        for (let dx = -ring; dx <= ring; dx++) {
            for (let dz = -ring; dz <= ring; dz += Math.abs(dx) === ring ? 1 : Math.max(1, 2 * ring)) {
                for (const i of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
                    const d = Math.hypot(x - track.xs[i], z - track.zs[i]);
                    if (d < best) {
                        best = d;
                        row = i;
                    }
                }
            }
        }
    }
    const side = row >= 0 && (x - track.xs[row]) * track.nx[row] + (z - track.zs[row]) * track.nz[row] >= 0 ? 1 : -1;
    return { row, along: row * track.spacing, distance: best, side };
}
const spot = (track, { x, z }) => {
    const { along, distance, side } = nearest(track, x, z);
    return `${side > 0 ? 'R' : 'L'} ${along.toFixed(0)} m, ${distance.toFixed(0)} m out`;
};

/** Winding number, not the code's even-odd rule. */
function insideRing(ring, x, z) {
    let turn = 0;
    ring.forEach(([ax, az], n) => {
        const [bx, bz] = ring[(n + 1) % ring.length];
        const [ux, uz, vx, vz] = [ax - x, az - z, bx - x, bz - z];
        turn += Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz);
    });
    return Math.abs(turn) > Math.PI;
}
const ringDistance = (ring, x, z) => Math.min(...ring.map(([ax, az], n) => {
    const [bx, bz] = ring[(n + 1) % ring.length];
    const [ux, uz] = [bx - ax, bz - az];
    const share = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)));
    return Math.hypot(x - ax - ux * share, z - az - uz * share);
}));
const boxes = new WeakMap();
const near = (ring, x, z, room) => {
    if (!boxes.has(ring)) {
        const [xs, zs] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
        boxes.set(ring, [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]);
    }
    const [x0, x1, z0, z1] = boxes.get(ring);
    return x > x0 - room && x < x1 + room && z > z0 - room && z < z1 + room;
};

// ── Monza on Medium (CO-12) ──────────────────────────────────────────────

/**
 * 500–1,000 m holds every tree whose crown shades the wet road of the measured
 * 520–800 m. Read on the base of 22.12.2026 it was 230 trees, c456311b3211772d;
 * F6's six metres round the stands took 16 of them out, none over the road at
 * 700–750 m. Another outline there moves `trees` and `places`; the shade may
 * not move.
 */
const MONZA_MEDIUM = { from: 500, to: 1000, trees: 214, places: 'f0d4321948e72c35', crown: '9bc120764f478fb8' };

/**
 * The share of the road (five points across, every row) that lies in the shade
 * of the near trees: their crowns as treeCanopy.js builds a broadleaf one, an
 * ellipsoid 3.2 m across and 2.9 m up and down round 5.7 m of its height.
 */
function shadeOf(track, circuit, trees, from, to) {
    const sun = sunDirectionFor(circuit);
    const crowns = trees.map(({ x, z, line }) => {
        const [, , , , cos, sin, tall] = line.split(' ').map(Number);
        const wide = Math.hypot(cos, sin);
        return [x, 5.7 * tall, z, 3.2 * wide, 2.9 * tall];
    });
    let [shaded, points] = [0, 0];
    for (let i = Math.round(from / track.spacing); i <= to / track.spacing; i++) {
        for (const off of [-5, -2.5, 0, 2.5, 5]) {
            const [ox, oz] = [track.xs[i] + track.nx[i] * off, track.zs[i] + track.nz[i] * off];
            points++;
            shaded += crowns.some(([x, y, z, wide, tall]) => {
                const p = [(ox - x) / wide, -y / tall, (oz - z) / wide];
                const v = [sun.x / wide, sun.y / tall, sun.z / wide];
                const [a, b, c] = [v[0] ** 2 + v[1] ** 2 + v[2] ** 2, p[0] * v[0] + p[1] * v[1] + p[2] * v[2], p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - 1];
                return b < 0 && b * b > a * c;
            }) ? 1 : 0;
        }
    }
    return shaded / points;
}

check(`Monza, Medium: the near trees beside ${MONZA_MEDIUM.from}–${MONZA_MEDIUM.to} m are High's, their shade closes the road at 700–750 m, and they are the ones the lab read (CO-12)`, () => {
    const { circuit, track } = circuitOf('monza');
    const [medium, high] = ['medium', 'high'].map((tier) => forestOf('monza', tier));
    const beside = (forest) => forest.near.filter((tree) => {
        const { along } = nearest(track, tree.x, tree.z);
        return along >= MONZA_MEDIUM.from && along <= MONZA_MEDIUM.to;
    });
    assert.deepEqual(linesOf(beside(medium)), linesOf(beside(high)), 'Medium thins the trees over the wet road again');
    const share = (medium.near.length - beside(medium).length) / (high.near.length - beside(high).length);
    assert.ok(share > 0.7 && share < 0.8, `Medium draws ${share.toFixed(2)} of High's near trees on the rest of the lap: the span reaches too far, or Medium's own thinning changed`);
    const shade = shadeOf(track, circuit, beside(medium), 700, 750);
    assert.ok(shade >= 0.98, `the sun reaches ${((1 - shade) * 100).toFixed(0)} % of the road at 700–750 m through Medium's crowns (40 % without High's trees there)`);
    assert.deepEqual([beside(medium).length, digest(linesOf(beside(medium))), [...new Set(medium.crowns)].join()], [MONZA_MEDIUM.trees, MONZA_MEDIUM.places, MONZA_MEDIUM.crown], 'other trees than the ones the lab read');
    return `${beside(medium).length} trees, ${(shade * 100).toFixed(0)} % of the road at 700–750 m in their shade`;
});

// ── The planted list ─────────────────────────────────────────────────────

/** The planted rows of config/game-landmarks.php by circuit, without a `later` block that is off: [side, from, to, near, far, gap, trees a group, spread, seed]. */
function plantedRows() {
    const config = readFileSync('config/game-landmarks.php', 'utf8');
    const rows = {};
    for (const [, slug, block] of config.matchAll(/^ {8}'(\w+)' => \[\n([\s\S]*?)^ {8}\],\n/gm)) {
        const built = block.replace(/^ {12}'later' => \[\n {16}'on' => false,\n[\s\S]*?^ {12}\],\n/gm, '');
        const planted = [...built.matchAll(/'planted' => \[((?:\s*\[[^[\]]*\],?)+)\s*\]/g)].map(([, list]) => list).join();
        if (planted) {
            rows[slug] = [...planted.matchAll(/\[([^\]]*)\]/g)].map(([, numbers]) => numbers.split(',').map(Number));
        }
    }
    return rows;
}

/** The places in the list that hold planted points: what the track file names, and circuits.js. */
const plantedPlaces = (slug) => {
    const { data, circuit, track } = circuitOf(slug);
    return track.landmarks.trees.flatMap((_, i) => (i >= (circuit.treesPlantedFrom ?? Infinity) || (data.landmarks.planted ?? []).some(([first, last]) => i >= first && i <= last) ? [i] : []));
};

/** The same circuit without its planted trees: a place inside the list keeps a point that lies off the map (readForest leaves its card out). */
const withoutPlanted = (slug) => {
    const { circuit, track } = circuitOf(slug);
    const places = new Set(plantedPlaces(slug));
    const trees = track.landmarks.trees.map((tree, i) => (places.has(i) ? [OFF_THE_MAP, OFF_THE_MAP, 1] : tree)).slice(0, circuit.treesPlantedFrom);
    return { circuit: { ...circuit, treesPlantedFrom: undefined }, track: { ...track, landmarks: { ...track.landmarks, trees } } };
};

check('the planted trees cost no cap and thin nobody: every other tree stands as if they were not there', () => {
    const planted = SLUGS.filter((slug) => plantedPlaces(slug).length > 0);
    assert.ok(planted.length >= 9, `${planted.length} circuits with planted trees`);
    const notes = [];
    for (const slug of planted) {
        for (const tier of Object.keys(TIERS)) {
            const all = forestOf(slug, tier);
            const old = forestOf(slug, tier, withoutPlanted(slug));
            if (old.near.length === 0 && TIERS[tier].quality.shadows === 'off') {
                // Old points that are cards alone R leaves out with the planted ones: it would link the cards' program for them.
                assert.deepEqual([all.near, all.cards], [[], []], `${slug} ${tier}: trees on R`);
                continue;
            }
            assert.deepEqual([...missing(old.near, all.near), ...missing(old.cards, all.cards)].map((tree) => tree.line), [], `${slug} ${tier}: the planted trees moved others`);
            const more = all.near.length + all.cards.length - old.near.length - old.cards.length;
            if (TIERS[tier].quality.shadows === 'off') {
                assert.equal(more, 0, `${slug} ${tier}: R draws planted trees`);
                continue;
            }
            assert.ok(more > 0, `${slug} ${tier}: no planted tree is drawn`);
            if (tier === 'high') {
                notes.push(`${slug} +${all.near.length - old.near.length} near, +${all.cards.length - old.cards.length} cards`);
            }
        }
    }
    return notes.join('; ');
});

check('landmarks.planted: runs of places in the list, in order; the points of the planted rows and no others beside them; a file without the key builds as before', () => {
    const rows = plantedRows();
    const notes = [];
    for (const slug of SLUGS) {
        const { data, circuit, track } = circuitOf(slug);
        const runs = data.landmarks.planted ?? [];
        const { trees = [] } = track.landmarks;
        runs.forEach(([first, last], n) => assert.ok(Number.isInteger(first) && Number.isInteger(last) && first > (runs[n - 1]?.[1] ?? -1) && last >= first && last < trees.length, `${slug}: run ${n}, ${first} to ${last}, of ${trees.length} trees`));
        if (runs.length > 0 && circuit.treesPlantedFrom !== undefined) {
            assert.deepEqual(runs, [[circuit.treesPlantedFrom, trees.length - 1]], `${slug}: the file and circuits.js name other trees`);
        }
        // Nameless, they would cost the forest its caps and be dealt with it.
        assert.ok(rows[slug] === undefined || plantedPlaces(slug).length > 0, `${slug}: planted rows in the config, but neither the file nor circuits.js names the trees`);
        if (runs.length === 0) {
            continue;
        }
        assert.ok(rows[slug], `${slug}: planted trees without a planted row in the config`);
        const places = new Set(plantedPlaces(slug));
        // Against the row's own stretch: where the lap comes back, another part of it may lie nearer.
        const beside = ([x, z]) => rows[slug].some(([side, from, to, , far, , , spread]) => {
            for (let i = Math.round(from / track.spacing); i <= to / track.spacing; i += 3) {
                const [dx, dz] = [x - track.xs[i], z - track.zs[i]];
                if (side * (dx * track.nx[i] + dz * track.nz[i]) > 0 && Math.hypot(dx, dz) < far + spread) {
                    return true;
                }
            }
            return false;
        });
        const outside = [...places].filter((i) => !beside(trees[i]));
        assert.deepEqual(outside, [], `${slug}: named as planted, but beside no planted row`);
        // Today's forest on this circuit, whatever stands in the planted places.
        const { planted, ...landmarks } = data.landmarks;
        assert.ok(forestOf(slug, 'low', { landmarks }).near.length > 0, `${slug}: no forest without the key`);
        notes.push(`${slug} ${places.size} in ${runs.length} runs`);
    }
    return notes.join(', ');
});

// ── The seeds ────────────────────────────────────────────────────────────

/** The code's own rule, even-odd: an outline that crosses itself has other points inside by the winding number. */
const evenOdd = (ring, x, z) => ring.reduce((inside, [ax, az], n) => {
    const [bx, bz] = ring.at(n - 1);
    return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !inside : inside;
}, false);

/** Every seed of the fill's grids whose point lies in a ring: vegetation.js forestFill's own numbers. */
function seedsIn(track, ring) {
    const hash = (n) => {
        const x = Math.sin(n * 12.9898) * 43758.5453;
        return x - Math.floor(x);
    };
    const [minX, maxX, minZ, maxZ] = [Math.min(...track.xs), Math.max(...track.xs), Math.min(...track.zs), Math.max(...track.zs)];
    const bands = [...source.matchAll(/const FOREST_FILL_(?:NEAR|FAR) = \{ from: [\w]+, to: (\w+), spacing: (\d+)/g)].map(([, to, spacing]) => [to === 'LOD_DISTANCE' ? LOD : Number(to), Number(spacing)]);
    assert.equal(bands.length, 2, 'the two bands of the fill');
    const seeds = [];
    for (const [to, spacing] of bands) {
        const reach = to + spacing;
        let n = 0;
        for (let z = minZ - reach; z <= maxZ + reach; z += spacing) {
            for (let x = minX - reach; x <= maxX + reach; x += spacing, n++) {
                const seed = 50000 + spacing * 100000 + n;
                const [px, pz] = [x + (hash(seed * 1.7) - 0.5) * spacing * 0.8, z + (hash(seed * 2.3) - 0.5) * spacing * 0.8];
                if (near(ring, px, pz, 0) && evenOdd(ring, px, pz)) {
                    seeds.push(seed);
                }
            }
        }
    }
    return seeds;
}

/** The box of a ring, square metres. */
const sizeOf = (ring) => (Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]))) * (Math.max(...ring.map((p) => p[1])) - Math.min(...ring.map((p) => p[1])));

check('the seeds of landmarks.fill: a new outline takes only the trees that would stand in it, one that goes brings none, and no other tree moves', () => {
    const notes = [];
    for (const slug of ['spa', 'imola']) {
        const { data, track } = circuitOf(slug);
        const { buildings } = track.landmarks;
        const [freed, taken] = data.landmarks.fill ?? [[], []];
        // A block 80 m square in the thick of the forest, and the house whose going frees the most points.
        const high = forestOf(slug, 'high');
        const crowd = high.near.map((tree) => high.near.filter((other) => Math.hypot(other.x - tree.x, other.z - tree.z) < 40).length);
        const { x, z } = high.near[crowd.indexOf(Math.max(...crowd))];
        const block = [[x - 40, z - 40], [x + 40, z - 40], [x + 40, z + 40], [x - 40, z + 40]];
        const largest = [...buildings].sort((a, b) => sizeOf(b) - sizeOf(a)).slice(0, 12);
        const covers = buildings.map((ring) => (largest.includes(ring) ? seedsIn(track, ring).filter((seed) => !taken.includes(seed)) : []));
        const gone = covers.indexOf(covers.reduce((most, seeds) => (seeds.length > most.length ? seeds : most)));
        const outlines = { ...track, landmarks: { ...track.landmarks, buildings: [...buildings.filter((_, n) => n !== gone), block] } };
        const seeds = [[...freed, ...covers[gone]], [...taken, ...seedsIn(track, block)]];
        for (const tier of slug === 'spa' ? ['phone', 'low', 'medium', 'high', 'ultra'] : ['phone', 'high']) {
            const before = forestOf(slug, tier);
            const kept = forestOf(slug, tier, { track: outlines, landmarks: { ...data.landmarks, fill: seeds } });
            assert.deepEqual([...missing(kept.near, before.near), ...missing(kept.cards, before.cards)].map((tree) => spot(track, tree)), [], `${slug} ${tier}: trees that did not stand there`);
            const lost = [...missing(before.near, kept.near), ...missing(before.cards, kept.cards)];
            assert.deepEqual(lost.filter((tree) => !insideRing(block, tree.x, tree.z)).map((tree) => spot(track, tree)), [], `${slug} ${tier}: trees gone that stand in no new outline`);
            const bare = forestOf(slug, tier, { track: outlines });
            const dealt = missing(bare.cards, before.cards).length + missing(bare.near, before.near).length;
            assert.ok(dealt > 50, `${slug} ${tier}: without the seeds only ${dealt} trees move; the case no longer tries anything`);
            if (tier === 'high') {
                notes.push(`${slug}, High: ${lost.length} trees in the new block, 0 others moved (${dealt} without the seeds)`);
            }
        }
    }
    return notes.join('; ');
});

// ── Where no tree stands ─────────────────────────────────────────────────

/**
 * Whether a point lies on a row's strip: between the normals of two samples of
 * its stretch that follow one another, and `near`–`far` metres from the road's
 * edge there. A thing of the row stands that far from every other part of the
 * lap too, so the inside of a bend, where a strip runs over itself, holds none.
 */
function onStretch(track, [, side, from, to, least], near, far, x, z) {
    const place = nearest(track, x, z);
    if (place.distance - track.halfWidths[place.row] < least - 1) {
        return false;
    }
    const first = Math.floor(from / track.spacing);
    const last = Math.ceil(to / track.spacing) + (from > to ? track.count : 0);
    let before = NaN;
    for (let r = first; r <= last; r++) {
        const i = r % track.count;
        const [dx, dz] = [x - track.xs[i], z - track.zs[i]];
        const along = dx * track.tx[i] + dz * track.tz[i];
        const edge = side * (dx * track.nx[i] + dz * track.nz[i]) - track.halfWidths[i];
        if (along * before <= 0 && edge >= near && edge <= far) {
            return true;
        }
        before = along;
    }
    return false;
}

/** Rows of landmarks.scenery that nothing grows on (vegetation.js TREELESS_ROWS). */
const TREELESS = ['road', 'houses', 'water', 'bowl', 'tents', 'trucks', 'crowd', 'lot', 'camp'];

check('no tree and no bush as drawn stands in a house, within 6 m of a stand, on a service road, among houses, tents or parked cars, in the stadium or in water, and no bush in the pits or a run-off', () => {
    const faults = [];
    const counted = { trees: 0, houses: 0, stands: 0, rows: 0 };
    for (const slug of SLUGS) {
        const { data, circuit, track, stands } = circuitOf(slug);
        // The rows with gravel or the pits beside them, as `row side`: whatever part of the lap a bush was dealt from.
        const shut = new Set();
        const shutRows = (from, to, side) => {
            for (let row = from; row <= to; row++) {
                shut.add(`${(row + track.count) % track.count} ${side}`);
            }
        };
        if (circuit.runoff !== 'none') {
            runoffRanges(track).forEach((range) => shutRows(range.from, range.to, -range.side));
        }
        if (track.pitLane) {
            shutRows(track.pitLane.from, track.pitLane.to, track.pitLane.sign);
        }
        const seats = [...track.landmarks.grandstands, ...stands].map((ring) => ['within 6 m of a stand', ring, 6]);
        const walls = track.landmarks.buildings.map((ring) => ['in a house', ring, 0]);
        const rows = (data.landmarks.scenery ?? []).filter(([kind]) => TREELESS.includes(kind));
        const sheets = rows.filter((row) => row[9]).map((row) => ['in the water', row[9].map(([x, z]) => [x, -z]), 0]);
        const strips = rows.filter((row) => !row[9]);
        counted.houses += walls.length;
        counted.stands += seats.length;
        counted.rows += rows.length;
        for (const tier of ['phone', 'high']) {
            const forest = forestOf(slug, tier);
            for (const bush of forest.bushes) {
                const { row, side } = nearest(track, bush.x, bush.z);
                if ([row - 1, row, row + 1].every((at) => shut.has(`${(at + track.count) % track.count} ${side}`))) {
                    faults.push(`${slug} ${tier}: a bush in the pits or a run-off, ${spot(track, bush)}`);
                }
            }
            for (const [what, list] of [['tree', forest.near], ['card', forest.cards], ['bush', forest.bushes]]) {
                counted.trees += list.length;
                for (const { x, z } of list) {
                    const hit = [...seats, ...walls, ...sheets].find(([, ring, room]) => near(ring, x, z, room) && (insideRing(ring, x, z) || ringDistance(ring, x, z) < room - 1e-3));
                    const strip = strips.find((row) => (row[0] === 'road'
                        ? onStretch(track, row, row[4], row[6] > 0 ? row[4] + 5 : row[5], x, z)
                        : onStretch(track, row, row[4] + 0.5, row[5] - 0.5, x, z)));
                    if (hit || strip) {
                        faults.push(`${slug} ${tier}: a ${what} ${hit ? hit[0] : `on the row ${JSON.stringify(strip.slice(0, 9))}`}, ${spot(track, { x, z })}`);
                    }
                }
            }
        }
    }
    assert.deepEqual(faults.slice(0, 12), [], `${faults.length} faults`);
    return `${counted.trees} trees, cards and bushes against ${counted.houses} houses, ${counted.stands} stands and sections, ${counted.rows} rows`;
});

/** The service lane as nearGround.js lays it: its triangles in plan, known by their two paints (landmarks.near.l) alone. */
function laneOf(slug, tier) {
    const { data, circuit, track, stands } = circuitOf(slug);
    const { near, scenery = [] } = data.landmarks;
    const night = circuit.atmosphere?.night === true;
    // By night half of the hue is gone and the brightness falls with the distance: the hue alone tells it.
    const paints = [0, 3].map((n) => near.l.slice(n, n + 3).map((v) => v / 1000)).map((c) => (night ? c.map((v) => (v + 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 2) : c));
    const group = buildScenery(track, circuit, {
        rows: scenery, look: near, tier: SCENERY_TIERS[tier === 'phone' ? 'phone' : 'desktop'],
        // Land over every road: the strip stands in the plan alone, and nowhere hangs from its verge (scenery.js `rooted`).
        sampler: { ...FLAT, drawnHeightAt: () => 1e4 },
        lit: new THREE.MeshStandardMaterial(), unlit: new THREE.MeshBasicMaterial(), obstacles: [...track.landmarks.grandstands, ...stands, ...track.landmarks.buildings],
    });
    const cells = new Map();
    for (const { geometry } of group.children) {
        const [at, colour] = [geometry.attributes.position.array, geometry.attributes.color.array];
        const worn = (v) => paints.some((c) => c.every((x, k) => Math.abs(((colour[3 * v + k] / x) * c[0]) / colour[3 * v] - 1) < 0.02) && (night || Math.abs(colour[3 * v] / c[0] - 1) < 0.08));
        const corners = geometry.index.array;
        for (let t = 0; t < corners.length; t += 3) {
            const three = [corners[t], corners[t + 1], corners[t + 2]];
            if (three.every(worn)) {
                const ring = three.map((v) => [at[3 * v], at[3 * v + 2]]);
                const [xs, zs] = [0, 1].map((k) => ring.map((p) => Math.floor(p[k] / 10)));
                for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
                    for (let z = Math.min(...zs); z <= Math.max(...zs); z++) {
                        cells.set(`${x} ${z}`, [...(cells.get(`${x} ${z}`) ?? []), ring]);
                    }
                }
            }
        }
        geometry.dispose();
    }

    return cells;
}

/** At the ends of the pits and of a data row the lane leaves its strip for some metres: so many may still stand in it, a circuit and tier. */
const IN_LANE = 8;

check(`the service lane beside the road is a road: no more than ${IN_LANE} trees and bushes of a lap stand in it, phone and High`, () => {
    const notes = [];
    for (const slug of SLUGS.filter((name) => circuitOf(name).data.landmarks.near?.l)) {
        for (const tier of ['phone', 'high']) {
            const lane = laneOf(slug, tier);
            assert.ok(lane.size > 100, `${slug} ${tier}: the lane is not found by its paints`);
            const forest = forestOf(slug, tier);
            const inIt = [...forest.near, ...forest.bushes].filter(({ x, z }) => lane.get(`${Math.floor(x / 10)} ${Math.floor(z / 10)}`)?.some((ring) => insideRing(ring, x, z)));
            assert.ok(inIt.length <= IN_LANE, `${slug} ${tier}: ${inIt.length} trees and bushes in the service lane: ${inIt.slice(0, 8).map((one) => spot(circuitOf(slug).track, one)).join('; ')}`);
            notes.push(inIt.length);
        }
    }
    return `${notes.length / 2} circuits with a lane, at most ${Math.max(...notes)} in it, ${notes.reduce((a, b) => a + b, 0)} on all of them`;
});

check('a row of each of those kinds takes the trees that would stand on it and moves no other; a hedge takes none', () => {
    const { data, track } = circuitOf('monza');
    const before = forestOf('monza', 'high');
    const row = [1, 1500, 1800, 60, 90, 0, 6, 1];
    const inside = [...before.near, ...before.cards].filter((tree) => onStretch(track, ['', ...row], 60, 90, tree.x, tree.z));
    assert.ok(inside.length > 15, `only ${inside.length} trees where the row goes`);
    for (const kind of [...TREELESS.filter((name) => name !== 'water'), 'hedge']) {
        const after = forestOf('monza', 'high', { landmarks: { ...data.landmarks, scenery: [...(data.landmarks.scenery ?? []), [kind, ...row]] } });
        const gone = [...missing(before.near, after.near), ...missing(before.cards, after.cards)];
        assert.deepEqual([...missing(after.near, before.near), ...missing(after.cards, before.cards)], [], `${kind}: new trees`);
        assert.deepEqual(inside.filter((tree) => gone.includes(tree)).length, kind === 'hedge' ? 0 : inside.length, `${kind}: trees on it`);
        assert.ok(gone.every((tree) => onStretch(track, ['', ...row], 58.9, 91.1, tree.x, tree.z)), `${kind}: a tree beside it is gone`);
    }
    return `${inside.length} trees at Monza R 1,500–1,800 m, High`;
});

// ── Tier R ───────────────────────────────────────────────────────────────

check('tier R links nothing new: no mesh at all on the circuits that had no tree, no card of a shrub on any tier', () => {
    // No tree of these stood on R before W6 (Austin's and Marina Bay's points were shrubs, or past 140 m and not drawn).
    for (const slug of ['albert_park', 'shanghai', 'americas', 'marina_bay']) {
        for (const tier of ['R', 'phone R']) {
            assert.deepEqual(forestOf(slug, tier).kinds.filter((name) => name !== 'verge-tufts'), [], `${slug} ${tier}: a mesh R has not linked there`);
        }
    }
    // Shrubs past 140 m are hardly seen, and their cards would link one program more on Las Vegas, a pin circuit.
    const shrubs = SLUGS.filter((name) => circuitOf(name).circuit.trees === 'shrub');
    assert.ok(shrubs.includes('vegas') && shrubs.includes('zandvoort'), shrubs.join());
    for (const slug of shrubs) {
        for (const tier of Object.keys(TIERS)) {
            assert.ok(!forestOf(slug, tier).kinds.includes('forest-billboards'), `${slug} ${tier}: cards of shrubs`);
        }
    }
});

// ── Mexico City's park ───────────────────────────────────────────────────

check('Mexico City: its own trees stay, the park begins 95 m from the centreline, cards alone on phones, nothing on R, the caps hold', () => {
    const slug = 'rodriguez';
    const { track } = circuitOf(slug);
    const notes = [];
    const old = forestOf(slug, 'phone R');
    for (const tier of ['phone', 'high']) {
        const forest = forestOf(slug, tier);
        assert.deepEqual([...missing(old.near, forest.near), ...missing(old.cards, forest.cards)].map((tree) => tree.line), [], `${tier}: trees of its own are gone`);
        const more = [...missing(forest.near, old.near), ...missing(forest.cards, old.cards)];
        const distances = more.map((tree) => nearest(track, tree.x, tree.z).distance);
        assert.ok(more.length > 800, `${tier}: only ${more.length} trees of the park`);
        assert.ok(Math.min(...distances) > 94.9, `${tier}: a new tree ${Math.min(...distances).toFixed(1)} m from the centreline`);
        assert.ok(Math.max(...distances) <= 340, `${tier}: a new tree ${Math.max(...distances).toFixed(0)} m out`);
        const newNear = forest.near.length - old.near.length;
        if (tier === 'phone') {
            assert.equal(newNear, 0, 'phone: new trees in 3D');
            assert.ok(forest.near.length <= PHONE.near && forest.near.length + forest.cards.length <= PHONE.total, `phone: ${forest.near.length} near and ${forest.cards.length} cards over its caps`);
        } else {
            assert.ok(newNear > 300 && newNear <= 900, `high: ${newNear} new near trees (plan §7: at most 900)`);
        }
        notes.push(`${tier} +${newNear} near, +${forest.cards.length - old.cards.length} cards, the nearest ${Math.min(...distances).toFixed(1)} m out`);
    }
    return notes.join('; ');
});

// ── Trees on the drawn land ──────────────────────────────────────────────

check('a near tree that hangs more than 0.5 m over the land as drawn comes down to it, every other one stays', () => {
    // A slope whose drawn land lies 0 to 1 m under the read one, in stripes of 40 m.
    const gap = (x) => Math.abs(((x / 40) % 1 + 1) % 1);
    const stub = { heightAt: () => 10, drawnHeightAt: (x) => 10 - gap(x) };
    const { near: trees, cards } = forestOf('red_bull_ring', 'high', { sampler: stub });
    let down = 0;
    for (const { x, y } of trees) {
        const hangs = gap(x) > 0.5;
        down += hangs ? 1 : 0;
        if (Math.abs(gap(x) - 0.5) > 1e-3) {
            assert.ok(Math.abs(y - (hangs ? 10 - gap(x) : 10) + 0.25) < 1e-3, `a tree over a gap of ${gap(x).toFixed(3)} m stands at ${y.toFixed(3)}`);
        }
    }
    assert.ok(down > trees.length * 0.3 && down < trees.length * 0.7, `${down} of ${trees.length} trees hang in the stub`);
    assert.ok(cards.every(({ y }) => Math.abs(y - 9.8) < 1e-3), 'a far card stays on the read land over a gap this small');
    let moved = 0;
    let all = 0;
    for (const slug of ['spa', 'catalunya', 'red_bull_ring', 'monaco']) {
        const { circuit, track } = circuitOf(slug);
        for (const tier of ['phone', 'high']) {
            const sampler = createTerrainSampler(track, circuit, { ...TIERS[tier], look: circuit.look });
            for (const { x, y, z } of forestOf(slug, tier, { sampler }).near) {
                const [land, drawn] = [sampler.heightAt(x, z), sampler.drawnHeightAt(x, z)];
                assert.ok(y + 0.25 - drawn <= 0.5 + 2e-2, `${slug} ${tier}: a tree ${(y + 0.25 - drawn).toFixed(2)} m over the drawn land`);
                const stays = Math.abs(y + 0.25 - land) < 1e-2;
                assert.ok(stays || land - drawn > 0.5 - 2e-2, `${slug} ${tier}: a tree moved over a gap of ${(land - drawn).toFixed(2)} m`);
                moved += stays ? 0 : 1;
                all++;
            }
        }
    }
    assert.ok(moved > 20, `${moved} trees come down`);
    return `${moved} of ${all} near trees at Spa, Catalunya, the Red Bull Ring and Monaco (phone and High) come down`;
});

check('a far card that hangs more than 2 m over the land as drawn comes down to it, every other one stays', () => {
    const notes = [];
    for (const slug of ['spa', 'imola']) {
        const { circuit, track } = circuitOf(slug);
        for (const tier of ['phone', 'high']) {
            const sampler = createTerrainSampler(track, circuit, { ...TIERS[tier], look: circuit.look });
            let moved = 0;
            for (const { x, y, z } of forestOf(slug, tier, { sampler }).cards) {
                const [land, drawn] = [sampler.heightAt(x, z), sampler.drawnHeightAt(x, z)];
                assert.ok(y + 0.2 - drawn <= 2 + 2e-2, `${slug} ${tier}: a far tree ${(y + 0.2 - drawn).toFixed(1)} m in the air at ${x.toFixed(0)}, ${z.toFixed(0)}`);
                const stays = Math.abs(y + 0.2 - land) < 1e-2;
                assert.ok(stays || land - drawn > 2 - 2e-2, `${slug} ${tier}: a card moved over a gap of ${(land - drawn).toFixed(2)} m`);
                moved += stays ? 0 : 1;
            }
            notes.push(`${slug} ${tier} ${moved}`);
        }
    }
    assert.ok(!notes.includes('spa phone 0') && !notes.includes('spa high 0'), `Spa has such places: ${notes.join(', ')}`);
    return `cards brought down: ${notes.join(', ')}`;
});

// ── Bushes, and the shrub circuits ───────────────────────────────────────

check('bushes stand three to seven together at uneven distances, close behind the service lane and under 1.2 m (LD-A132 §9 and §10.8)', () => {
    const notes = [];
    for (const slug of ['monza', 'silverstone', 'zandvoort', 'bahrain']) {
        const { track, circuit } = circuitOf(slug);
        const { bushes } = forestOf(slug, 'high');
        const sizes = [];
        const gaps = [];
        for (const side of [-1, 1]) {
            const places = bushes.map((bush) => nearest(track, bush.x, bush.z)).filter((place) => place.side === side).map((place) => place.along).sort((a, b) => a - b);
            let size = 1;
            places.slice(1).forEach((along, n) => {
                if (along - places[n] <= 12) {
                    size++;
                } else {
                    sizes.push(size);
                    gaps.push(along - places[n]);
                    size = 1;
                }
            });
            sizes.push(size);
        }
        const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
        const median = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
        const even = gaps.filter((gap) => Math.abs(gap - median) < 9).length / gaps.length;
        const whole = sizes.filter((size) => size >= 3 && size <= 7).length / sizes.length;
        assert.ok(whole > 0.8 && new Set(sizes).size >= 4, `${slug}: ${(whole * 100).toFixed(0)} % of the groups hold three to seven (${sizes.join(' ')})`);
        assert.ok(gaps.filter((gap) => gap < 45).length <= 3, `${slug}: ${gaps.filter((gap) => gap < 45).length} pairs of groups nearer than 45 m`);
        assert.ok(even < 0.45, `${slug}: ${(even * 100).toFixed(0)} % of the groups stand ${median.toFixed(0)} m from the next one`);
        const { max } = new THREE.Box3().setFromBufferAttribute(createTreeGeometry('shrub', circuit.foliage).attributes.position);
        const top = Math.max(...bushes.map((bush) => bush.y + max.y * bush.tall));
        assert.ok(top > 0.9 && top < 1.2, `${slug}: the tallest bush reaches ${top.toFixed(2)} m over the land`);
        for (const bush of bushes) {
            const { row, distance } = nearest(track, bush.x, bush.z);
            const wall = Math.max(track.wallLeft[row], track.wallRight[row]) - track.halfWidths[row];
            const edge = distance - track.halfWidths[row];
            assert.ok(edge > 11.9 && edge < Math.max(12, wall + 14.5) + 4, `${slug}: a bush ${edge.toFixed(1)} m from the road at ${spot(track, bush)}, the barrier at ${wall.toFixed(1)} m`);
        }
        // The tiers that draw fewer of them leave out whole groups.
        for (const tier of ['low', 'medium', 'phone']) {
            const own = new Set(linesOf(forestOf(slug, tier).bushes));
            const groups = [];
            bushes.forEach((bush, n) => {
                const joined = n > 0 && Math.hypot(bush.x - bushes[n - 1].x, bush.z - bushes[n - 1].z) <= 6;
                (joined ? groups.at(-1) : groups[groups.push([]) - 1]).push(own.has(bush.line));
            });
            const split = groups.filter((group) => new Set(group).size > 1).length;
            assert.equal(split, 0, `${slug} ${tier}: ${split} of ${groups.length} groups lost some of their bushes`);
            const kept = own.size / bushes.length;
            const [least, most] = { low: [0.42, 0.58], medium: [0.67, 0.83], phone: [0.4, 1] }[tier];
            assert.ok(kept >= least && kept <= most, `${slug} ${tier}: ${(kept * 100).toFixed(0)} % of High's bushes`);
        }
        notes.push(`${slug} ${bushes.length} bushes in ${sizes.length} groups, ${mean.toFixed(0)} m apart (${(even * 100).toFixed(0)} % of them ${median.toFixed(0)} ± 9), up to ${top.toFixed(2)} m tall`);
    }
    return notes.join('; ');
});

/** A mesh of a build, by its name. */
const meshOf = (slug, tier, name) => {
    const { data, circuit, track, stands } = circuitOf(slug);
    return buildVegetation(track, circuit, FLAT, { ...TIERS[tier], birds: false, landmarks: data.landmarks, stands }).group.children.find((mesh) => mesh.name === name);
};

check('the tufts on the verge wear the tone of its grass, ± 12 %: no neon crowns, no black claws (LD-A132 §10.3)', () => {
    assert.match(source, /ctx\.strokeStyle = '#fff';/, 'the tufts\' texture is white: their colour is the instance\'s');
    assert.match(source, /ctx\.fillStyle = '#ffffff01';/, 'and white where it is empty: its far mip levels blackened the blades');
    const colour = new THREE.Color();
    for (const slug of ['monza', 'silverstone', 'imola']) {
        const verge = new THREE.Color(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(circuitOf(slug).circuit.grassTint));
        const tufts = meshOf(slug, 'high', 'verge-tufts');
        for (let n = 0; n < tufts.count; n++) {
            tufts.getColorAt(n, colour);
            for (const channel of ['r', 'g', 'b']) {
                const share = colour[channel] / verge[channel];
                assert.ok(share > 0.88 && share < 1.12, `${slug}: tuft ${n} has ${share.toFixed(2)} of the verge's ${channel}`);
            }
        }
    }
});

check('far trees on phones lose a sixth of the fog, which a phone mixes in after the tone curve (LD-A132 §10.10), half of that under an overcast sky, so that they are no lighter than the sky; tier R and desktops keep the text they had', () => {
    assert.ok(['float fogFactor =', 'vec3 fogSky ='].every((text) => THREE.ShaderChunk.fog_fragment.includes(text)), 'atmosphere.js no longer calls the fog\'s share and colour so');
    const texts = new Set();
    for (const slug of ['suzuka', 'monza', 'spa']) {
        const share = circuitOf(slug).circuit.look.preset === 'overcast' ? 0.08 : 0.18;
        assert.equal(share, slug === 'spa' ? 0.08 : 0.18, `${slug}: ${circuitOf(slug).circuit.look.preset}`);
        for (const tier of Object.keys(TIERS)) {
            for (const name of ['forest-billboards', 'verge-tufts']) {
                // Both, for on phones the two link one program.
                const { fragmentHead = '', fragmentMain = '', uniforms, key } = meshOf(slug, tier, name).material.userData.patches.find((patch) => patch.name === 'up-normal');
                if (tier === 'phone') {
                    assert.equal(uniforms.uHaze.value, share, `${slug} ${tier}, ${name}`);
                    assert.match(fragmentHead, /uniform float uHaze;/);
                    assert.match(fragmentMain, /#ifdef USE_FOG\s+gl_FragColor\.rgb -= uHaze \* fogFactor \* fogSky;\s+#endif/);
                    texts.add(key);
                } else {
                    assert.deepEqual([fragmentHead, fragmentMain, uniforms ?? null], ['', '', null], `${slug} ${tier}, ${name}: another text`);
                }
            }
        }
    }
    assert.equal(texts.size, 1, 'one text, whatever the sky');
});

// ── The rest ─────────────────────────────────────────────────────────────

check('the same forest on every build', () => {
    for (const [slug, tier] of [['spa', 'phone'], ['rodriguez', 'high'], ['monza', 'ultra']]) {
        const [a, b] = [forestOf(slug, tier), readForest(slug, tier, {})];
        assert.deepEqual([linesOf(a.near), linesOf(a.cards), linesOf(a.bushes)], [linesOf(b.near), linesOf(b.cards), linesOf(b.bushes)], `${slug} ${tier}`);
    }
});

check('mesh.js and Game.js hand over the raw landmarks and the procedural stands', () => {
    const mesh = readFileSync('resources/js/game/mesh.js', 'utf8');
    const game = readFileSync('resources/js/game/Game.js', 'utf8');
    assert.match(mesh, /landmarks: options\.landmarks \?\? null,/, 'trackMeshPhases keeps the raw block');
    assert.match(mesh, /buildVegetation\(track, circuit, sampler, \{ \.\.\.shared, stands: grandstandRings\(track, circuit, decor\.pitRange\) \}\)/, 'the stands go in');
    const call = game.slice(game.indexOf('yield* trackMeshPhases('));
    assert.match(call.slice(0, call.indexOf('});')), /landmarks: this\.landmarks,/, 'Game.js passes the file\'s own block');
});

assert.ok(checks > 0, `no check is called "${only}"`);
console.log(`\nForest: ${checks} checks passed.`);
