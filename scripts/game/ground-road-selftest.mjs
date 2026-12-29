/**
 * Step 7 W6 (GROUND): the terrain beside the road.
 *
 *   node scripts/game/ground-road-selftest.mjs
 *
 * On every circuit, at every cell size terrain.js builds (Ultra 18 m, High 20,
 * Medium 24, phones 26, Low 30), on the triangles it draws:
 *
 * - No ground on the road and at most 2 cm of it on the 8 m verge, by the
 *   rule of the W6 audit (every row; 21 points across the road; the verge
 *   metre by metre, taken at its lower level), and between the rows on the
 *   quads mesh.js draws. Before W6 a lawn lay across the road at Spa on phones
 *   and sand on Zandvoort's racing line (13 circuit and tier pairs). The ground
 *   goes no deeper than that takes, and a flat road keeps its ground.
 * - One ground: the mesh, trees, houses, posts and the TV cameras read the same
 *   heights; two builds are equal (Game.js keeps a circuit's sampler). The
 *   sampler's second reader, drawnHeightAt, is the surface of the mesh itself.
 * - Water beds (circuits.js `waterBeds`, Monaco's harbour): the bottom lies
 *   under the water, and no bed, wherever it lies, moves the ground under a
 *   road row, its verge or its skirt. Checked on the plan's rectangles and on
 *   whatever circuits.js holds.
 * - The colours (vertex colours, G1 and G2): by day the land meets the verge
 *   without a step, on a phone also in the one colour that its land takes the
 *   sky's light in; soft patches; the city's grey by the road on street
 *   circuits; the dark floor lies where vegetation.js stands its woods.
 * - The constants terrain.js repeats from mesh.js and vegetation.js.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { GRASS_TEXTURE_MEAN, RUNOFF_DROP, RUNOFF_WIDTH } from '../../resources/js/game/mesh.js';
import { NIGHT_GROUND, buildTerrain, createTerrainSampler, nightGroundFade, resolveTerrainLook } from '../../resources/js/game/terrain.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { FOLIAGE_GUARD, buildVegetation } from '../../resources/js/game/vegetation.js';

/** Construction options per cell size (terrain.js CELL_TARGET). */
const TIERS = {
    ultra: { quality: { csmQuality: 'ultra' } },
    high: { quality: { csmQuality: 'high' } },
    medium: { quality: { csmQuality: 'medium' } },
    phone: { lowPower: true, quality: { adaptive: false } },
    low: { quality: { csmQuality: 'low' } },
};
/** mesh.js Y.grassLow and SKIRT_WIDTH: the lower verge's level under the asphalt, and the buried skirt beyond its 8 m. */
const GRASS_LOW = -0.12;
const SKIRT = 5;
/** terrain.js's outer rings of vertices round the sampler's grid. */
const RINGS = 8;

let checks = 0;
/**
 * @param {string} name
 * @param {() => string|void} test What it returns is printed under the name
 */
function check(name, test) {
    const note = test();
    checks++;
    console.log(`OK ${name}${note ? `\n    ${note}` : ''}`);
}

const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry);
const circuits = new Map(
    SLUGS.map((slug) => {
        const circuit = circuitFor(slug);
        return [slug, { circuit, track: prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuit) }];
    })
);

/**
 * The drawn terrain of a circuit: `at` reads the triangle under a plan point (the index cuts a cell a b / c d along b–c),
 * `nodes` walks the sampler's own grid.
 *
 * @param {object} track
 * @param {object} circuit
 * @param {object} options
 */
function groundOf(track, circuit, options) {
    const sampler = createTerrainSampler(track, circuit, options);
    const { geometry } = buildTerrain(track, circuit, sampler, options).mesh;
    const position = geometry.getAttribute('position').array;
    const color = geometry.getAttribute('color').array;
    const { resX, resZ, sizeX, sizeZ } = sampler;
    const x0 = sampler.centerX - sizeX / 2;
    const z0 = sampler.centerZ - sizeZ / 2;
    const width = resX + 1 + RINGS * 2;
    const vertex = (ix, iz) => (iz + RINGS) * width + ix + RINGS;
    const lumaOf = (v) => 0.2126 * color[v * 3] + 0.7152 * color[v * 3 + 1] + 0.0722 * color[v * 3 + 2];
    const under = { y: 0, luma: 0 };
    const at = (x, z, wantLuma = false) => {
        const u = ((x - x0) / sizeX) * resX;
        const v = ((z - z0) / sizeZ) * resZ;
        const ix = Math.floor(u);
        const iz = Math.floor(v);
        const fx = u - ix;
        const fz = v - iz;
        const near = fx + fz <= 1;
        const a = near ? vertex(ix, iz) : vertex(ix + 1, iz + 1);
        const b = vertex(ix + 1, iz);
        const c = vertex(ix, iz + 1);
        const wb = near ? fx : 1 - fz;
        const wc = near ? fz : 1 - fx;
        const wa = 1 - wb - wc;
        under.y = position[a * 3 + 1] * wa + position[b * 3 + 1] * wb + position[c * 3 + 1] * wc;
        if (wantLuma) {
            under.luma = lumaOf(a) * wa + lumaOf(b) * wb + lumaOf(c) * wc;
        }
        return under;
    };
    /** @param {(node: {x: number, z: number, y: number, v: number, ix: number, iz: number}) => void} visit */
    const nodes = (visit) => {
        for (let iz = 0; iz <= resZ; iz++) {
            for (let ix = 0; ix <= resX; ix++) {
                const v = vertex(ix, iz);
                visit({ x: position[v * 3], z: position[v * 3 + 2], y: position[v * 3 + 1], v, ix, iz });
            }
        }
    };

    return { sampler, geometry, position, color, at, nodes, vertex, lumaOf };
}

/** The lap metres of the row nearest to a plan point. */
function lapMetresAt(track, x, z) {
    let row = 0;
    let best = Infinity;
    for (let i = 0; i < track.count; i++) {
        const apart = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
        if (apart < best) {
            [row, best] = [i, apart];
        }
    }

    return row * track.spacing;
}

/** A point of row i, `offset` metres along its normal, and the road's or the lower verge's level there. */
function surface(track, i, offset) {
    const out = Math.abs(offset) - track.halfWidths[i];
    const drop = out > 0 ? GRASS_LOW - out * RUNOFF_DROP : 0;
    return [track.xs[i] + track.nx[i] * offset, track.ys[i] - offset * track.bankSlope[i] + drop, track.zs[i] + track.nz[i] * offset];
}

/** How far the ground stands over the asphalt and over the lower verge at worst: at the rows, and between them on the drawn quads. */
function groundOverRoad(track, ground) {
    const { count, halfWidths, spacing } = track;
    const worst = { road: -Infinity, verge: -Infinity, roadBetween: -Infinity, vergeBetween: -Infinity, at: {} };
    const note = (key, over, i) => {
        if (over > worst[key]) {
            worst[key] = over;
            worst.at[key] = i * spacing;
        }
    };
    /** The quad of a ribbon between two stations of row i and of the next, as mesh.js ribbonGeometry draws it. */
    const quad = (key, i, a, b, c, d) => {
        const across = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]));
        for (let s = 1; s < 4; s++) {
            const f = s / 4;
            for (let k = 0; k <= across; k++) {
                const u = k / across;
                const [x, y, z] = [0, 1, 2].map((q) => (u + f <= 1 ? a[q] + (b[q] - a[q]) * u + (c[q] - a[q]) * f : d[q] + (c[q] - d[q]) * (1 - u) + (b[q] - d[q]) * (1 - f)));
                note(key, ground.at(x, z).y - y, i);
            }
        }
    };
    for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const [half, next] = [halfWidths[i], halfWidths[j]];
        for (let k = -10; k <= 10; k++) {
            const [x, y, z] = surface(track, i, (half * k) / 10);
            note('road', ground.at(x, z).y - y, i);
        }
        quad('roadBetween', i, surface(track, i, -half), surface(track, i, half), surface(track, j, -next), surface(track, j, next));
        for (const side of [-1, 1]) {
            for (let m = 1; m <= RUNOFF_WIDTH; m++) {
                const [x, y, z] = surface(track, i, side * (half + m));
                note('verge', ground.at(x, z).y - y, i);
            }
            const [inner, outer] = side > 0 ? [0.35, RUNOFF_WIDTH] : [RUNOFF_WIDTH, 0.35];
            quad('vergeBetween', i, surface(track, i, side * (half + inner)), surface(track, i, side * (half + outer)), surface(track, j, side * (next + inner)), surface(track, j, side * (next + outer)));
        }
    }

    return worst;
}

/** Two places in a triangle, by the weights of its corners: its middle and one near a corner. */
const IN_TRIANGLE = [[1 / 3, 1 / 3, 1 / 3], [0.15, 0.7, 0.15]];

/**
 * `drawnHeightAt` against the mesh, every triangle of the sampler's field, by the mesh's own index.
 *
 * @returns {number} How far `heightAt` stands off the drawn land at worst, metres
 */
function readsTheMesh({ sampler, geometry, position }, name) {
    const index = geometry.getIndex().array;
    const { resX, resZ, sizeX, sizeZ, centerX, centerZ, heightAt, drawnHeightAt } = sampler;
    const cellsX = resX + RINGS * 2;
    let apart = 0;
    for (let t = 0; t < index.length; t += 3) {
        const cell = Math.floor(t / 6);
        const ix = (cell % cellsX) - RINGS;
        const iz = Math.floor(cell / cellsX) - RINGS;
        if (ix < 0 || iz < 0 || ix >= resX || iz >= resZ) {
            continue;
        }
        const a = index[t] * 3;
        const b = index[t + 1] * 3;
        const c = index[t + 2] * 3;
        for (const [wa, wb, wc] of IN_TRIANGLE) {
            const x = position[a] * wa + position[b] * wb + position[c] * wc;
            const y = position[a + 1] * wa + position[b + 1] * wb + position[c + 1] * wc;
            const z = position[a + 2] * wa + position[b + 2] * wb + position[c + 2] * wc;
            const read = drawnHeightAt(x, z);
            assert.ok(Math.abs(read - y) < 2e-3, `${name}: drawnHeightAt says ${read.toFixed(3)} where the mesh lies at ${y.toFixed(3)} (${x.toFixed(0)}, ${z.toFixed(0)})`);
            apart = Math.max(apart, Math.abs(heightAt(x, z) - y));
        }
    }
    for (const [x, z] of [[-sizeX, 0], [sizeX, 0], [0, -sizeZ], [0, sizeZ], [sizeX, sizeZ]].map(([dx, dz]) => [centerX + dx * 0.51, centerZ + dz * 0.51])) {
        assert.equal(drawnHeightAt(x, z), heightAt(x, z), `${name}: beyond the field the two readers are one`);
    }

    return apart;
}

// ── The road ──────────────────────────────────────────────────────────────

check(`${SLUGS.length} circuits × ${Object.keys(TIERS).length} cell sizes: no ground on the road, at most 2 cm on the verge, at the rows and between them; no deeper than that takes; one ground for the mesh and the sampler; drawnHeightAt reads the drawn triangles`, () => {
    const notes = [];
    let apart = ['', 0];
    for (const [slug, { circuit, track }] of circuits) {
        for (const [tier, options] of Object.entries(TIERS)) {
            const ground = groundOf(track, circuit, options);
            const worst = groundOverRoad(track, ground);
            const where = (key) => `${slug} ${tier} at ${worst.at[key]} m`;
            assert.ok(worst.road <= 0, `${where('road')}: the ground stands ${worst.road.toFixed(2)} m over the asphalt`);
            assert.ok(worst.verge <= 0.02, `${where('verge')}: the ground stands ${worst.verge.toFixed(2)} m over the verge`);
            // The plan's five centimetres hold between the rows too (a hair of slack for the quads' diagonal).
            assert.ok(worst.roadBetween <= -0.045, `${where('roadBetween')}: the ground lies ${(-worst.roadBetween).toFixed(3)} m under the asphalt between two rows`);
            assert.ok(worst.vergeBetween <= 0, `${where('vergeBetween')}: the ground stands ${worst.vergeBetween.toFixed(3)} m over the verge between two rows`);
            // Lowered no farther than it must: where the ground was pushed down, it still comes within reach of the surface.
            const nearest = Math.max(worst.road, worst.verge, worst.roadBetween, worst.vergeBetween);
            assert.ok(nearest >= -0.33, `${slug} ${tier}: the ground keeps ${(-nearest).toFixed(2)} m away from the whole road`);
            if (nearest > -0.105) {
                notes.push(`${slug}/${tier}`);
            }
            ground.nodes(({ x, z, y }) => assert.ok(Math.abs(ground.sampler.heightAt(x, z) - y) < 1e-3, `${slug} ${tier}: the mesh and the sampler disagree at ${x.toFixed(0)}, ${z.toFixed(0)}`));
            const off = readsTheMesh(ground, `${slug} ${tier}`);
            if (off > apart[1]) {
                apart = [`${slug}/${tier}`, off];
            }
        }
    }
    // The builds the rule holds down today (Zandvoort on every tier, Spa on phones among them).
    for (const known of ['zandvoort/high', 'zandvoort/phone', 'spa/phone', 'red_bull_ring/phone']) {
        assert.ok(notes.includes(known), `${known} is no longer held down: has the track changed?`);
    }
    return `${notes.length} of ${circuits.size * Object.keys(TIERS).length} builds held down by the rule; heightAt stands up to ${apart[1].toFixed(1)} m off the drawn land (${apart[0]})`;
});

/** A closed flat lap of two straights and two half circles, 12 m wide. */
function flatOval() {
    const spacing = 4;
    const [length, radius] = [800, 200];
    const lap = 2 * length + 2 * Math.PI * radius;
    const count = Math.round(lap / spacing);
    const points = Array.from({ length: count }, (_, i) => {
        const s = (i / count) * lap;
        if (s < length) {
            return [s, 10, 0];
        }
        if (s < length + Math.PI * radius) {
            const a = (s - length) / radius;
            return [length + Math.sin(a) * radius, 10, radius - Math.cos(a) * radius];
        }
        if (s < 2 * length + Math.PI * radius) {
            return [2 * length + Math.PI * radius - s, 10, 2 * radius];
        }
        const a = (s - 2 * length - Math.PI * radius) / radius;
        return [-Math.sin(a) * radius, 10, radius + Math.cos(a) * radius];
    });
    return prepareTrack({ slug: 'flat_oval', name: 'Oval', length: lap, spacing: lap / count, width: 12, points }, circuitFor('flat_oval'));
}

check('a flat road keeps its ground: every node by it lies where the verge\'s own slope puts it', () => {
    const track = flatOval();
    let nodes = 0;
    for (const options of Object.values(TIERS)) {
        const { sampler, nodes: walk } = groundOf(track, circuitFor('flat_oval'), options);
        walk(({ x, z, y }) => {
            const edge = sampler.edgeDistAt(x, z);
            if (edge < 30) {
                nodes++;
                assert.ok(Math.abs(y - (10 - 0.45 - Math.max(0, edge) * RUNOFF_DROP)) < 0.01, `${edge.toFixed(1)} m beyond the edge: ${y.toFixed(3)}`);
            }
        });
    }
    return `${nodes} nodes`;
});

check('two builds of a circuit are equal, heights and colours', () => {
    for (const slug of ['zandvoort', 'monaco', 'monza']) {
        const { circuit, track } = circuits.get(slug);
        const [a, b] = [groundOf(track, circuit, TIERS.phone), groundOf(track, circuit, TIERS.phone)];
        assert.deepEqual(a.position, b.position, `${slug}: heights`);
        assert.deepEqual(a.color, b.color, `${slug}: colours`);
    }
});

// ── Water beds ───────────────────────────────────────────────────────────

/** Metres outside a bed's rectangle (negative inside), in the frame of trackDressing.js harborFrame. */
function outsideOf(track, bed) {
    const steps = bed.along / track.spacing;
    const i = Math.floor(steps) % track.count;
    const j = (i + 1) % track.count;
    const f = steps - Math.floor(steps);
    const cx = track.xs[i] + (track.xs[j] - track.xs[i]) * f + track.nx[i] * bed.side * bed.dist;
    const cz = track.zs[i] + (track.zs[j] - track.zs[i]) * f + track.nz[i] * bed.side * bed.dist;
    return (x, z) => Math.max(
        Math.abs((x - cx) * track.nx[i] + (z - cz) * track.nz[i]) - bed.width / 2,
        Math.abs((x - cx) * track.tx[i] + (z - cz) * track.tz[i]) - bed.depth / 2
    );
}

/** The W6 plan's rectangles (W1), so the loop is tested whatever circuits.js holds; the last one lies across the road on purpose. */
const PLANNED_BEDS = {
    monaco: [{ along: 1696, side: -1, dist: 220, width: 360, depth: 620, waterY: -3, bank: 3 }],
    albert_park: [
        { along: 2240, side: 1, dist: 150, width: 170, depth: 520, waterY: 1.8, bank: 20 },
        { along: 3000, side: 1, dist: 160, width: 180, depth: 600, waterY: 1.8, bank: 20 },
    ],
    baku: [{ along: 5000, side: 1, dist: 420, width: 520, depth: 1700, waterY: -0.4, bank: 30 }],
    villeneuve: [{ along: 3700, side: -1, dist: 0, width: 200, depth: 900, waterY: -6, bank: 40 }],
};

/** A tenth of a millimetre: a node read back through the sampler carries a rounding share of its neighbours. */
const SAME = 1e-4;

check('water beds: the bottom lies 2.5 m under the water, up the bed\'s own bank; the ground under every road row, its verge and its skirt stays as it is without the bed', () => {
    const lines = [];
    const cases = Object.entries(PLANNED_BEDS).map(([slug, beds]) => [slug, { ...circuits.get(slug).circuit, landmark: null, waterBeds: beds }, beds]);
    for (const [slug, { circuit }] of circuits) {
        const beds = [...(circuit.landmark?.type === 'harbor' ? [circuit.landmark] : []), ...(circuit.waterBeds ?? [])];
        if (beds.length > 0) {
            cases.push([slug, circuit, beds]);
        }
    }
    for (const [slug, circuit, beds] of cases) {
        const { track } = circuits.get(slug);
        const dry = { ...circuit, landmark: null, waterBeds: undefined };
        const outsides = beds.map((bed) => outsideOf(track, bed));
        for (const [tier, options] of Object.entries(TIERS)) {
            const wet = groundOf(track, circuit, options);
            const without = groundOf(track, dry, options);
            for (let i = 0; i < track.count; i++) {
                const reach = track.halfWidths[i] + RUNOFF_WIDTH + SKIRT;
                for (let k = -10; k <= 10; k++) {
                    const [x, , z] = surface(track, i, (reach * k) / 10);
                    assert.ok(Math.abs(wet.at(x, z).y - without.at(x, z).y) < SAME, `${slug} ${tier}: a bed moved the ground at ${i * track.spacing} m, ${((reach * k) / 10).toFixed(1)} m off the centreline`);
                }
            }
            let sunk = 0;
            let kept = 0;
            const cell = Math.hypot(wet.sampler.sizeX / wet.sampler.resX, wet.sampler.sizeZ / wet.sampler.resZ);
            wet.nodes(({ x, z, y, v }) => {
                const before = without.position[v * 3 + 1];
                const distances = outsides.map((outside) => outside(x, z));
                const inside = beds.filter((_, b) => distances[b] < 0);
                assert.ok(y <= before + SAME, `${slug} ${tier}: a bed raised the ground`);
                if (beds.every((bed, b) => distances[b] >= (bed.bank ?? 40))) {
                    assert.ok(before - y < SAME, `${slug} ${tier}: the ground moved ${Math.min(...distances).toFixed(0)} m outside every bed`);
                }
                if (inside.length === 0) {
                    return;
                }
                const bottom = Math.min(...inside.map((bed) => bed.waterY - 2.5));
                if (y <= bottom + 0.01) {
                    sunk++;
                } else {
                    kept++;
                    // Only a node one cell from the skirt may stand in the water.
                    const edge = wet.sampler.edgeDistAt(x, z);
                    assert.ok(edge <= RUNOFF_WIDTH + SKIRT + cell, `${slug} ${tier}: dry ground in the bed ${edge.toFixed(0)} m from the road`);
                }
            });
            assert.ok(sunk > 0, `${slug} ${tier}: the bed sank nothing`);
            if (tier === 'high') {
                lines.push(`${slug} ${sunk} nodes sunk, ${kept} kept by the road`);
            }
        }
    }
    return lines.join('; ');
});

// ── Colours ──────────────────────────────────────────────────────────────

const isNight = (circuit) => circuit.atmosphere.night === true;
const linearLuma = (color) => 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
const vergeLuma = (circuit) => linearLuma(new THREE.Color(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(circuit.grassTint)));
/** The short street verge ends behind the wall, out of sight (mesh.js STREET_VERGE; Monaco's harbour keeps the full one, whose colour the land takes on desktops alone). */
const vergeInTheOpen = (circuit, tier) => !circuit.streetWalls || (circuit.landmark?.type === 'harbor' && tier !== 'phone');
/** The step in luminance that the plan allows at the seam of verge and land. */
const SEAM = 0.03;

check('G2 by day: where the verge\'s skirt dips under the ground, the land wears the verge\'s colour (step ≤ 0.03 on desktop High; on the coarser phone and Low grids at 95 % of the seam)', () => {
    const lines = [];
    for (const [slug, { circuit, track }] of circuits) {
        if (isNight(circuit) || !vergeInTheOpen(circuit)) {
            continue;
        }
        const wanted = vergeLuma(circuit);
        for (const tier of ['high', 'phone', 'low'].filter((name) => vergeInTheOpen(circuit, name))) {
            const ground = groundOf(track, circuit, TIERS[tier]);
            const steps = [];
            for (let i = 0; i < track.count; i += 2) {
                for (const side of [-1, 1]) {
                    const k = track.curvature[i];
                    for (let e = RUNOFF_WIDTH; e <= RUNOFF_WIDTH + SKIRT; e += 0.25) {
                        const offset = side * (track.halfWidths[i] + e);
                        if (k * side > 0 && Math.abs(offset) > 0.8 / Math.abs(k)) {
                            break; // the ribbon is held inside the curve's radius
                        }
                        const [x, y, z] = surface(track, i, offset);
                        // The verge's upper level (mesh.js Y.grass) and its skirt.
                        const skirt = y - GRASS_LOW - 0.03 - (e - RUNOFF_WIDTH) * 0.15;
                        const under = ground.at(x, z, true);
                        if (under.y >= skirt || e === RUNOFF_WIDTH + SKIRT) {
                            steps.push(Math.abs(under.luma - wanted));
                            break;
                        }
                    }
                }
            }
            steps.sort((a, b) => a - b);
            const step = tier === 'high' ? steps[steps.length - 1] : steps[Math.floor(steps.length * 0.95)];
            assert.ok(step <= SEAM, `${slug} ${tier}: a step of ${step.toFixed(3)} at the verge's edge`);
            if (step > 0.02) {
                lines.push(`${slug} ${tier} ${step.toFixed(3)}`);
            }
        }
    }
    return `largest: ${lines.join(', ') || '≤ 0.020'}`;
});

check('G2: soft patches in the open land by day: neighbouring nodes at most 0.03 apart on High, 0.045 on the coarsest grid, and never one flat tone', () => {
    let worst = ['', 0];
    for (const [slug, { circuit, track }] of circuits) {
        if (isNight(circuit)) {
            continue;
        }
        for (const [tier, limit] of [['high', 0.03], ['low', 0.045]]) {
            const { sampler, nodes, vertex, lumaOf } = groundOf(track, circuit, TIERS[tier]);
            let least = Infinity;
            let most = 0;
            nodes(({ x, z, v, ix, iz }) => {
                if (ix === sampler.resX || iz === sampler.resZ || sampler.edgeDistAt(x, z) < 90 || sampler.woodAt(x, z) > 0) {
                    return;
                }
                const here = lumaOf(v);
                least = Math.min(least, here);
                most = Math.max(most, here);
                for (const [nextX, nextZ] of [[ix + 1, iz], [ix, iz + 1]]) {
                    const next = vertex(nextX, nextZ);
                    const [px, pz] = [x + (nextX - ix) * (sampler.sizeX / sampler.resX), z + (nextZ - iz) * (sampler.sizeZ / sampler.resZ)];
                    if (sampler.woodAt(px, pz) > 0) {
                        continue;
                    }
                    const step = Math.abs(lumaOf(next) - here);
                    assert.ok(step <= limit, `${slug} ${tier}: a step of ${step.toFixed(3)} between two nodes`);
                    if (step > worst[1]) {
                        worst = [`${slug} ${tier}`, step];
                    }
                }
            });
            assert.ok(most - least >= 0.02, `${slug} ${tier}: the land is one tone (${least.toFixed(3)}–${most.toFixed(3)})`);
        }
    }
    return `largest step ${worst[1].toFixed(3)} (${worst[0]})`;
});

check('G1: the street circuits\' ground by the road is a grey paving by day too, dark enough for the fence\'s wire (luminance ≤ 0.14), light enough for a street', () => {
    const lines = [];
    for (const [slug, { circuit, track }] of circuits) {
        if (!circuit.streetWalls || isNight(circuit)) {
            continue;
        }
        for (const tier of ['high', 'phone'].filter((name) => !vergeInTheOpen(circuit, name))) {
            const { sampler, nodes, color, lumaOf } = groundOf(track, circuit, TIERS[tier]);
            let chroma = 0;
            let luma = 0;
            let n = 0;
            nodes(({ x, z, v }) => {
                if (sampler.edgeDistAt(x, z) < 5) {
                    chroma += (color[v * 3] - color[v * 3 + 2]) / (color[v * 3] + color[v * 3 + 2]);
                    luma += lumaOf(v);
                    n++;
                }
            });
            // Below 0.1 Monaco's land was a pit, 50 of 255 beside a road at 87.
            assert.ok(n > 0 && chroma / n < 0.12 && luma / n <= 0.14 && luma / n >= 0.1, `${slug} ${tier}: chroma ${(chroma / n).toFixed(3)}, luminance ${(luma / n).toFixed(3)}`);
            lines.push(`${slug} ${tier} ${(luma / n).toFixed(3)}`);
        }
    }
    assert.ok(lines.length >= 3, 'Baku and Monaco are day street circuits');
    return lines.join(', ');
});

check('at night the lit sand by the road stays sand: the verge\'s colour does not run into the land', () => {
    for (const slug of ['bahrain', 'losail', 'yas_marina']) {
        const { circuit, track } = circuits.get(slug);
        const { sampler, nodes, lumaOf } = groundOf(track, circuit, TIERS.high);
        const sand = Math.min(...['base', 'accent'].map((key) => linearLuma(new THREE.Color(circuit.terrain[key]))));
        nodes(({ x, z, v }) => {
            const edge = sampler.edgeDistAt(x, z);
            if (edge >= 12 && edge <= 30) {
                assert.ok(lumaOf(v) / nightGroundFade(edge, NIGHT_GROUND) >= sand * 0.9, `${slug}: dark ground ${edge.toFixed(0)} m beyond the edge`);
            }
        });
    }
});

// Three gives a Lambert material no light from the sky, so on a phone atmosphere.js (writeTerrainFill) adds it as one emissive colour for the
// whole land. The step at the seam then lies between the vertices' own (above) and that colour's, whatever the sky's share of the light.
check('the phone\'s sky fill (sampler.meanColor): the open land\'s own mean, but by day no farther than 0.03 from the colour of a verge that meets the land in the open', () => {
    const moved = [];
    for (const [slug, { circuit, track }] of circuits) {
        if (isNight(circuit)) {
            continue; // no fill at night
        }
        const { sampler, nodes, color } = groundOf(track, circuit, TIERS.phone);
        const sum = [0, 0, 0];
        let n = 0;
        nodes(({ x, z, v }) => {
            if (sampler.edgeDistAt(x, z) > 90 && sampler.woodAt(x, z) === 0) {
                n++;
                sum.forEach((_, c) => (sum[c] += color[v * 3 + c]));
            }
        });
        const land = new THREE.Color(...sum.map((total) => total / n));
        const fill = sampler.meanColor;
        const apart = vergeInTheOpen(circuit, 'phone') ? linearLuma(land) - vergeLuma(circuit) : 0;
        if (Math.abs(apart) <= SEAM) {
            for (const key of ['r', 'g', 'b']) {
                assert.ok(Math.abs(land[key] / fill[key] - 1) < 0.05, `${slug} ${key}: drawn ${land[key].toFixed(3)}, the fill ${fill[key].toFixed(3)}`);
            }
            continue;
        }
        const left = linearLuma(fill) - vergeLuma(circuit);
        assert.ok(Math.abs(left) <= SEAM, `${slug}: on a phone the land stands ${left.toFixed(3)} off the verge's colour`);
        assert.ok(left / apart > 0 && Math.abs(left) > 0.02, `${slug}: the fill left the land's colour (${apart.toFixed(3)} from the verge's) farther than it must, to ${left.toFixed(3)}`);
        moved.push(`${slug} ${apart.toFixed(3)} to ${left.toFixed(3)}`);
    }
    assert.ok(moved.some((line) => line.startsWith('zandvoort')), 'Zandvoort\'s sand no longer differs from its verge');
    return moved.join(', ');
});

check('G2: a dark floor under the dense woods, and only there: the circuits whose forest vegetation.js fills, from its setback out, where its trees stand', () => {
    const source = readFileSync('resources/js/game/vegetation.js', 'utf8');
    const fillDensity = Number(/const FOREST_FILL_MIN_DENSITY = ([\d.]+);/.exec(source)?.[1]);
    const near = Number(/const FOREST_FILL_NEAR = \{ from: (\d+)/.exec(source)?.[1]);
    const clearance = Number(/export const TREE_CLEARANCE_EXTRA = (\d+);/.exec(source)?.[1]);
    assert.ok(fillDensity > 0 && near > 0 && clearance > 0, 'vegetation.js FOREST_FILL constants not found: read them again');
    const lines = [];
    const bandLines = [];
    const matrix = new THREE.Matrix4();
    for (const [slug, { circuit, track }] of circuits) {
        const filled = circuit.look.treeDensity >= fillDensity && circuit.trees !== 'shrub' && track.landmarks.trees.length > 0;
        for (const tier of ['high', 'phone']) {
            const { sampler, nodes, lumaOf } = groundOf(track, circuit, TIERS[tier]);
            const guard = FOLIAGE_GUARD.circuits[slug]?.[tier === 'phone' ? 'phone' : 'desktop'][0];
            const from = clearance + (guard ?? near);
            const bands = (FOLIAGE_GUARD.segments[slug] ?? [])
                .filter((segment) => segment[tier === 'phone' ? 'phone' : 'desktop'])
                .map((segment) => ({ ...segment, setback: clearance + segment[tier === 'phone' ? 'phone' : 'desktop'][0], first: Infinity }));
            const deep = [];
            const open = [];
            let first = Infinity;
            nodes(({ x, z, v }) => {
                const edge = sampler.edgeDistAt(x, z);
                const wood = sampler.woodAt(x, z);
                if (wood > 0.02) {
                    first = Math.min(first, edge);
                    if (bands.some((band) => edge < band.setback + 25)) {
                        const along = lapMetresAt(track, x, z);
                        for (const band of bands.filter(({ from: start, to }) => along >= start && along <= to)) {
                            band.first = Math.min(band.first, edge);
                        }
                    }
                }
                if (edge > 90) {
                    (wood > 0.95 ? deep : wood === 0 ? open : []).push(lumaOf(v));
                }
            });
            if (!filled) {
                assert.equal(first, Infinity, `${slug} ${tier}: a wood floor without a filled forest`);
                continue;
            }
            assert.ok(first >= from && first <= from + 12, `${slug} ${tier}: the floor begins ${first.toFixed(1)} m beyond the edge, the trees at ${from} m`);
            for (const band of bands) {
                const where = `${slug} ${tier}, ${band.from} to ${band.to} m: the floor begins ${band.first.toFixed(1)} m beyond the edge, the trees at ${band.setback} m`;
                assert.ok(band.first >= band.setback && band.first <= band.setback + 12, where);
                bandLines.push(where);
            }
            const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
            const ratio = mean(deep) / mean(open);
            assert.ok(ratio > 0.4 && ratio < 0.75, `${slug} ${tier}: the floor at ${ratio.toFixed(2)} of the open land`);
            if (tier !== 'high') {
                continue;
            }
            // The floor lies where the trees are: most of it has a crown within 28 m (a mask of its own would hit about half).
            const vegetation = buildVegetation(track, circuit, sampler, { ...TIERS.high, birds: false });
            const cell = 28;
            const taken = new Map();
            for (const mesh of vegetation.group.children) {
                for (let n = 0; mesh.name.startsWith('forest-') && n < mesh.count; n++) {
                    mesh.getMatrixAt(n, matrix);
                    const [x, z] = [matrix.elements[12], matrix.elements[14]];
                    const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
                    taken.set(key, [...(taken.get(key) ?? []), [x, z]]);
                }
            }
            vegetation.dispose();
            let floor = 0;
            let treed = 0;
            nodes(({ x, z }) => {
                const edge = sampler.edgeDistAt(x, z);
                if (edge > 60 && edge < 300 && sampler.woodAt(x, z) > 0.6) {
                    floor++;
                    const [cx, cz] = [Math.floor(x / cell), Math.floor(z / cell)];
                    treed += [-1, 0, 1].some((dx) => [-1, 0, 1].some((dz) => (taken.get(`${cx + dx},${cz + dz}`) ?? []).some(([tx, tz]) => Math.hypot(tx - x, tz - z) <= cell))) ? 1 : 0;
                }
            });
            assert.ok(floor > 100 && treed / floor >= 0.9, `${slug}: ${treed} of ${floor} floor nodes have a tree within ${cell} m`);
            lines.push(`${slug} ×${ratio.toFixed(2)}, trees over ${Math.round((treed / floor) * 100)} % of it`);
        }
    }
    assert.ok(lines.length >= 6, `${lines.length} forest circuits`);
    assert.equal(bandLines.length, 3, 'the guard\'s segments on the forest circuits: Spa on desktop, Monza and Montreal on phones');
    return lines.join('; ');
});

// ── What terrain.js repeats ──────────────────────────────────────────────

check('terrain.js, mesh.js and circuits.js agree: the verge\'s widths, levels and colour, a complete terrain look on every circuit', () => {
    const terrain = readFileSync('resources/js/game/terrain.js', 'utf8');
    const mesh = readFileSync('resources/js/game/mesh.js', 'utf8');
    const number = (source, pattern) => Number(pattern.exec(source)?.[1]);
    assert.equal(number(terrain, /const RUNOFF_DROP = ([\d.]+);/), RUNOFF_DROP);
    assert.equal(number(terrain, /const RUNOFF_WIDTH = ([\d.]+);/), RUNOFF_WIDTH);
    assert.equal(number(terrain, /const SKIRT_WIDTH = ([\d.]+);/), number(mesh, /const SKIRT_WIDTH = ([\d.]+);/));
    assert.equal(number(mesh, /const SKIRT_WIDTH = ([\d.]+);/), SKIRT);
    assert.equal(number(terrain, /const Y_GRASS = (-[\d.]+);/), number(mesh, /grassLow: (-[\d.]+),/));
    assert.equal(number(mesh, /grassLow: (-[\d.]+),/), GRASS_LOW);
    assert.equal(number(terrain, /const GRASS_MEAN = (0x[\da-f]+);/), GRASS_TEXTURE_MEAN);
    for (const [slug, { circuit, track }] of circuits) {
        const { kind, scale, ridged, relief, stretch } = resolveTerrainLook(track, circuit);
        assert.ok(['grass', 'sand', 'mixed'].includes(kind) && scale > 0 && stretch > 0 && relief >= 0 && typeof ridged === 'boolean', `${slug}: ${JSON.stringify({ kind, scale, ridged, relief, stretch })}`);
    }
});

console.log(`\nThe ground beside the road: ${checks} checks passed.`);
