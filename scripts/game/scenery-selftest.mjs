/**
 * Self-test of the roadside scenery (resources/js/game/scenery.js, step 7 W6)
 * and of the rows the track files carry for it (`landmarks.scenery`).
 *
 *   node scripts/game/scenery-selftest.mjs [--tracks=<dir>] [--only=<slug,slug>] [--rows] [--all]
 *
 * --tracks reads the 24 track files from another folder (the landmarks alone:
 * the data package's newest rows on this tree's circuits); --only runs the
 * per-circuit checks on some circuits (--only=none: on none, the kinds and
 * the format alone); --rows prints every row's pieces;
 * --all goes on after a failed check and fails at the end.
 *
 * Checks:
 *   1. source contracts: trackside.js imports scenery.js, trackDressing.js
 *      and Game.js do not, scenery.js imports nothing the Game chunk does not
 *      hold;
 *   2. the row format (FORMAT below): every row of every file, and that each
 *      kind of mistake is named;
 *   3. every kind on a flat oval of its own, both sides of the road, by day
 *      and at night, on the three tiers: inside its strip, as high as it
 *      says, every face the car, the helicopter or the far side can see
 *      turned towards them (the unlit material is single-sided), the same
 *      triangles on both sides and on every build; and what is in the way (a road, the pits, another leg, a house,
 *      water, no water) keeps a piece out, for that reason;
 *   4. its light, as the screen shows it (after each circuit's own sun, the
 *      exposure and the tone curve): no saturated red, and at night nothing but the lamp heads
 *      and a house's two openings near a tenth of the maximum luminance;
 *      what the first pictures found stays away: walls in the shade of a
 *      street circuit that go black on the desktop and the rescue tier, water
 *      as grey as concrete, hedges as light as the lawn, a striped tower, a
 *      stadium in one tone, a ball darker than the night sky;
 *      the plants' list for the nature (W7N): places as they stand, the
 *      pieces that are taken apart from the rest and nothing else changed, and
 *      real plants out of step with the road (plantPlaces.js);
 *   5. programs: on 24 circuits and seven tiers every scenery mesh links a
 *      program the track group already links (three's own WebGLPrograms, r180,
 *      on a stub renderer), also with W5.1's single-sided backdrop on phones
 *      and with a backdrop that carries no fog;
 *   6. every file's rows on 24 circuits, phone, desktop and rescue: nothing
 *      nearer to another part of the lap than to its own road (less 5 m),
 *      nothing on the car's side of a wall line, in the pits, in a stand, a
 *      house or a sheet of water; no road row in or under a sheet; no row that
 *      loses more than half of itself; service roads over the land as
 *      terrain.js draws it (two triangles a cell), not as the sampler reads it;
 *      decks on their two walls; and the gaps between things on one side of
 *      the road over all rows together, not only inside one;
 *   7. the TV director's posts: no scenery within 8 m of one, none across the
 *      first 120 m of its view of the road it films, metre by metre;
 *   8. budgets: triangles, meshes in the chase camera's view, build time
 *      against the track group's.
 * A row that breaks a rule is named with its circuit, its rule and its metres;
 * all of them are listed before the test fails.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { FLASH_RULES } from './lib/flash-meter.mjs';

const argument = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const ROW_FILES = argument('tracks') ?? 'public/game-tracks';
const ONLY = argument('only')?.split(',') ?? null;
const PRINT_ROWS = process.argv.includes('--rows');
const GO_ON = process.argv.includes('--all');

let checks = 0;
let failed = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    try {
        fn();
    } catch (error) {
        if (!GO_ON) {
            throw error;
        }
        failed++;
        console.log(`FAILED ${name}\n  ${error.message}`);
        return;
    }
    checks++;
    console.log(`OK ${name}`);
}

/** Fails with every problem of a list, not only the first. */
function none(problems, what) {
    assert.equal(problems.length, 0, `${problems.length} ${what}:\n  ${problems.slice(0, 60).join('\n  ')}`);
}

// A canvas that draws nothing: no texture is checked here.
const gradient = () => ({ addColorStop() {} });
const context2d = new Proxy(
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
globalThis.document = { createElement: () => ({ width: 300, height: 150, style: {}, getContext: () => context2d }) };

const { sunDirectionFor } = await import('../../resources/js/game/atmosphere.js');
const { CHASE_TUNING } = await import('../../resources/js/game/camera.js');
const { circuitFor } = await import('../../resources/js/game/circuits.js');
const { pointAt } = await import('../../resources/js/game/decor.js');
const { applyPatch } = await import('../../resources/js/game/materialPatch.js');
const { buildTrackMeshes, vergeHeight } = await import('../../resources/js/game/mesh.js');
const { BEATS, REACH, SHIFT, evenGaps, outOfStep, plantPlaces, plantsAlong, showDrawnPlants } = await import('../../resources/js/game/plantPlaces.js');
const { SCENERY_CHUNK, SCENERY_TIERS, attachScenery, buildScenery } = await import('../../resources/js/game/scenery.js');
const { addSightTags } = await import('../../resources/js/game/sightTags.js');
const { createTerrainSampler } = await import('../../resources/js/game/terrain.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { attachTrackside, tracksideObstacles } = await import('../../resources/js/game/trackside.js');
const { createTvDirector } = await import('../../resources/js/game/tvDirector.js');

// ── The row format ───────────────────────────────────────────────────────

const [R, P, D] = [SCENERY_TIERS.rescue, SCENERY_TIERS.phone, SCENERY_TIERS.desktop];

/**
 * Per kind: the least `near` by day and at night (metres from the road's
 * edge), the depth of the strip, what `gap` may be. `wide`: may be long.
 */
const FORMAT = {
    dune: { near: 13, depth: [10, 60], gap: [1, 6] },
    road: { near: 25, depth: [4, 60], gap: [0, 400] },
    trucks: { near: 40, depth: [4, 80], gap: [40, 600] },
    tents: { near: 40, depth: [9, 80], gap: [40, 600] },
    huts: { near: 40, depth: [4, 80], gap: [40, 600] },
    masts: { near: 40, depth: [4, 80], gap: [40, 2000] },
    // By day a wall against the lawn is two changes of light: at 85 m/s one every 30 m stays under the meter's seven a second.
    houses: { near: 60, depth: [12, 200], gap: [30, 600], nightGap: [20, 600] },
    hedge: { near: 13, depth: [1.5, 10], gap: [1, 14] },
    palms: { near: 25, night: 8, depth: [8, 60], gap: [60, 600], nightGap: [45, 600] },
    lamps: { near: 13, depth: [0, 3], gap: [60, 600] },
    wall: { near: 4.5, depth: [0.4, 4], gap: [-2, 14] },
    // Both ends stand on a wall 5 m thick inside this reach: 60 m from the edge, as all that is new beside a full flash window.
    deck: { near: 66, depth: [-60, 120], gap: [20, 40] },
    ball: { near: 13, depth: [20, 170], gap: [15, 120] },
    bowl: { near: 20, depth: [60, 260], gap: [12, 60] },
    tower: { near: 20, depth: [4, 60], gap: [8, 100] },
    wheel: { near: 20, depth: [6, 16], gap: [40, 180] },
    water: { near: 0, depth: [0, 1500], gap: [0.3, 6] },
    boats: { near: 25, depth: [6, 400], gap: [12, 400] },
};
/** nearGround.js's rows, near-selftest.mjs's business: this test builds without them and without the rule. */
const NEAR = ['crowd', 'lot', 'camp', 'lane', 'bare'];
/** The kinds that build one thing at the middle of from … to. */
const LANDMARKS = ['ball', 'bowl', 'tower', 'wheel'];
/** The rescue tier draws these alone. */
const RESCUE = ['wall', 'deck', 'water', ...LANDMARKS];

/** What is wrong with a row, in words; an empty list when nothing is. */
function problemsOf(row, length, night) {
    const out = [];
    const [kind, side, from, to, near, far, gap, tiers, seed, shape] = row;
    const rule = FORMAT[kind];
    if (!rule) {
        return [`unknown kind ${JSON.stringify(kind)}`];
    }
    if (row.slice(1, 9).length !== 8 || !row.slice(1, 9).every(Number.isFinite)) {
        return ['fields 1 to 8 must be numbers'];
    }
    if (side !== 1 && side !== -1) {
        out.push(`side ${side}`);
    }
    if (!(from >= 0 && from < length && to >= 0 && to < length)) {
        out.push(`from ${from}, to ${to} outside the lap (${length} m)`);
    }
    const span = to - from + (from > to ? length : 0);
    if (span < 8 && !LANDMARKS.includes(kind)) {
        out.push(`only ${span} m long`);
    }
    if (!shape) {
        const least = night ? rule.night ?? rule.near : rule.near;
        if (near < (kind === 'road' && gap > 0 ? 40 : least)) {
            out.push(`near ${near} m, at least ${kind === 'road' && gap > 0 ? 40 : least}`);
        }
        if (far - near < rule.depth[0] || far - near > rule.depth[1]) {
            out.push(`${far - near} m deep, ${rule.depth.join('–')} asked`);
        }
        if (kind === 'deck' && far < least) {
            out.push(`far ${far} m, at least ${least}`);
        }
    }
    const [least, most] = (night && rule.nightGap) || rule.gap;
    if (gap < least || gap > most || (kind === 'road' && gap > 0 && gap < 40)) {
        out.push(`gap ${gap}, ${least}–${most} asked`);
    }
    if (!Number.isInteger(tiers) || tiers < 1 || tiers > R + P + D) {
        out.push(`tiers ${tiers}`);
    }
    if (tiers & R && !RESCUE.includes(kind)) {
        out.push('the rescue tier draws walls, decks, water and landmarks only');
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 9999) {
        out.push(`seed ${seed}`);
    }
    if (shape !== undefined && (kind !== 'water' || !Array.isArray(shape) || shape.length < 3 || shape.length > 60 || !shape.every((point) => point.length === 2 && point.every(Number.isFinite)))) {
        out.push('the shape is water\'s: 3 to 60 points [x, z]');
    }

    return out;
}

/** Rows of this test's own, for the circuits the wave starts with; a file with rows of its own replaces them. */
const TRIAL = {
    red_bull_ring: [
        ['road', 1, 500, 740, 45, 64, 45, 6, 12], ['road', -1, 1500, 1900, 45, 66, 45, 6, 13], ['dune', -1, 850, 950, 45, 60, 4, 6, 11],
        ['houses', -1, 1520, 1760, 90, 115, 90, 6, 3], ['hedge', 1, 1650, 1800, 60, 64, 4, 2, 5],
    ],
    bahrain: [
        ['road', 1, 690, 1290, 45, 55, 0, 6, 1], ['lamps', 1, 700, 1290, 57, 58, 60, 6, 4], ['road', -1, 3500, 4500, 45, 70, 70, 6, 7],
        ['palms', -1, 5040, 5270, 26, 42, 60, 6, 8],
    ],
    zandvoort: [['dune', -1, 3640, 4000, 45, 63, 4, 6, 21], ['dune', -1, 1680, 1870, 45, 63, 4, 6, 22], ['dune', -1, 1240, 1660, 45, 75, 4, 6, 23], ['dune', -1, 2900, 3100, 45, 75, 4, 6, 27]],
    monaco: [['wall', -1, 1700, 2300, 5, 6, 0, 7, 31]],
    hungaroring: [['dune', -1, 1250, 1500, 45, 70, 3, 6, 42]],
    villeneuve: [['tents', 1, 3560, 3900, 40, 55, 90, 6, 52]],
    albert_park: [['dune', -1, 3250, 3480, 45, 63, 4, 6, 62], ['tents', -1, 3250, 3480, 70, 85, 60, 6, 64]],
};

// ── 1. Source contracts ──────────────────────────────────────────────────

check('scenery.js rides in the trackside chunk alone and imports only what the Game chunk holds', () => {
    const read = (file) => readFileSync(`resources/js/game/${file}`, 'utf8');
    assert.match(read('trackside.js'), /^import \{[^}]*attachSceneryTasks[^}]*\} from '\.\/scenery\.js';/m);
    for (const file of ['trackDressing.js', 'Game.js', 'mesh.js', 'decor.js', 'sightTags.js', 'tvDirector.js']) {
        assert.doesNotMatch(read(file), /(import[^;]*|import\()['"]\.\/scenery\.js/, `${file} must not import scenery.js: a shared module becomes a file of its own`);
    }
    for (const file of ['scenery.js', 'nearGround.js', 'trackside.js', 'vegetation.js', 'mesh.js', 'decor.js', 'tvDirector.js']) {
        assert.doesNotMatch(read(file), /(from |import\()'\.\/plantPlaces\.js/, `${file}: a phone would download the nature's part for nothing`);
    }
    assert.doesNotMatch(read('Game.js'), /^import [^;]*plantPlaces\.js/m, 'Game.js: only the nature loads it');
    const imports = [...read('scenery.js').matchAll(/^import .* from '([^']+)';/gm)].map((match) => match[1]);
    assert.deepEqual(imports.sort(), ['./decor.js', './mesh.js', './nearGround.js', './track.js', 'three']);
    // The clock says when the build gives the page a turn (`rest`), never what it builds.
    assert.doesNotMatch(read('scenery.js').replace(/(let until =|until =|if \()\s*performance\.now\(\)/g, ''), /Math\.random|Date\.now|performance\./, 'no chance without a seed, no clock');
});

// ── The circuits and their rows ──────────────────────────────────────────

const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const ALL_SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry);
const SLUGS = ALL_SLUGS.filter((slug) => !ONLY || ONLY.includes(slug));
const circuits = new Map(
    SLUGS.map((slug) => {
        const circuit = circuitFor(slug);
        const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
        const file = resolve(ROW_FILES, `${slug}.json`);
        if (ROW_FILES !== 'public/game-tracks' && existsSync(file)) {
            data.landmarks = JSON.parse(readFileSync(file, 'utf8')).landmarks;
        }
        const own = data.landmarks?.scenery?.filter(([kind]) => !NEAR.includes(kind));
        return [slug, { circuit, track: prepareTrack(data, circuit), rows: own ?? TRIAL[slug] ?? [], own: own !== undefined, night: circuit.atmosphere?.night === true }];
    })
);
const withRows = [...circuits].filter(([, { rows }]) => rows.length > 0);
const named = (slug, row) => `${slug} ${JSON.stringify(row.slice(0, 9))}`;

check(`the row format: ${withRows.reduce((n, [, { rows }]) => n + rows.length, 0)} rows on ${withRows.length} circuits (${withRows.filter(([, { own }]) => own).length} with rows in their file)`, () => {
    const problems = [];
    for (const [slug, { track, rows, night }] of withRows) {
        for (const row of rows) {
            for (const problem of problemsOf(row, track.count * track.spacing, night)) {
                problems.push(`${named(slug, row)}: ${problem}`);
            }
        }
    }
    none(problems, 'rows out of format');
});

check('every kind of mistake in a row is named', () => {
    const good = ['tents', -1, 100, 300, 45, 63, 60, 6, 1];
    const with_ = (change) => problemsOf(Object.assign([...good], change), 5000, false);
    assert.deepEqual(with_({}), []);
    for (const [change, words] of [
        [{ 0: 'banks' }, 'unknown kind'], [{ 1: 0 }, 'side'], [{ 3: 5001 }, 'outside the lap'], [{ 3: 102 }, 'long'], [{ 4: 30 }, 'near'], [{ 5: 50 }, 'deep'], [{ 6: 9 }, 'gap'], [{ 7: 8 }, 'tiers'], [{ 7: 7 }, 'rescue'],
        [{ 8: 1.5 }, 'seed'], [{ 5: '63' }, 'numbers'], [{ 9: [[0, 0], [1, 1], [2, 0]] }, 'shape'],
    ]) {
        assert.match(with_(change).join(), new RegExp(words), JSON.stringify(change));
    }
    assert.match(problemsOf(['road', 1, 0, 400, 30, 60, 45, 6, 1], 5000, false).join(), /at least 40/, 'a service road with things on it');
    assert.match(problemsOf(['palms', 1, 0, 400, 10, 24, 50, 6, 1], 5000, false).join(), /at least 25.*gap/, 'day palms');
    assert.deepEqual(problemsOf(['palms', 1, 0, 400, 10, 24, 50, 6, 1], 5000, true), [], 'night palms');
    assert.match(problemsOf(['deck', 1, 0, 32, 66, 40, 21, 7, 1], 5000, false).join(), /far 40/, 'a deck whose far end stands at the road');
    assert.match(problemsOf(['lamps', 1, 0, 400, 14, 15, 45, 6, 1], 5000, true).join(), /gap 45/, 'lamps in step');
});

// ── Geometry helpers ─────────────────────────────────────────────────────

const lit = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
const unlit = new THREE.MeshBasicMaterial({ vertexColors: true });

/** Every triangle of a scenery group: corners and colours. */
function trianglesOf(group) {
    const out = [];
    for (const mesh of group.children) {
        const { position, color } = mesh.geometry.attributes;
        const { index: indices } = mesh.geometry;
        for (let t = 0; t < indices.count; t += 3) {
            const corner = [0, 1, 2].map((k) => indices.getX(t + k));
            out.push({
                points: corner.map((v) => [position.getX(v), position.getY(v), position.getZ(v)]),
                colours: corner.map((v) => [color.getX(v), color.getY(v), color.getZ(v)]),
            });
        }
    }
    return out;
}
/** The height of a triangle over a plan point, or null beside it. */
function heightOver({ points: [a, b, c] }, x, z) {
    const det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(det) < 1e-9) {
        return null;
    }
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / det;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / det;
    return u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6 ? u * a[1] + v * b[1] + (1 - u - v) * c[1] : null;
}
/** The height of the land as it is drawn: the terrain mesh's own two triangles in the cell under a plan point. */
function drawnLand(group) {
    const { geometry } = group.getObjectByName('terrain');
    const { position } = geometry.attributes;
    let columns = 1;
    while (position.getZ(columns) === position.getZ(0)) {
        columns++;
    }
    const east = Array.from({ length: columns }, (_, n) => position.getX(n));
    const south = Array.from({ length: position.count / columns }, (_, n) => position.getZ(n * columns));
    const cellOf = (axis, value) => axis.findIndex((end, n) => n > 0 && value <= end) - 1;
    const corner = (n) => {
        const v = geometry.index.getX(n);
        return [position.getX(v), position.getY(v), position.getZ(v)];
    };
    return (x, z) => {
        const first = (cellOf(south, z) * (columns - 1) + cellOf(east, x)) * 6;
        return heightOver({ points: [first, first + 1, first + 2].map(corner) }, x, z) ?? heightOver({ points: [first + 3, first + 4, first + 5].map(corner) }, x, z);
    };
}
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Where a segment from `eye` along `ray` (unscaled) first meets triangle `t`: a share of the ray, or Infinity. */
function hit(eye, ray, { points: [a, b, c] }) {
    const e1 = minus(b, a);
    const e2 = minus(c, a);
    const p = times(ray, e2);
    const det = dot(e1, p);
    if (Math.abs(det) < 1e-12) {
        return Infinity;
    }
    const s = minus(eye, a);
    const u = dot(s, p) / det;
    const q = times(s, e1);
    const v = dot(ray, q) / det;
    const t = dot(e2, q) / det;
    return u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9 && t > 1e-6 ? t : Infinity;
}

/**
 * What is missing under a deck's two ends: a level line from over the middle
 * of the road out to each of them has to meet a wall, just over the land
 * there, half way up and just under the deck.
 */
function hanging(triangles, { xs, ys, zs, nx, nz, halfWidths, spacing, count }, sampler, [, side, from, to, near, far, gap]) {
    const i = Math.round((from + to) / 2 / spacing) % count;
    const out = [];
    for (const [end, across] of [['near', near + halfWidths[i]], ['far', -far - halfWidths[i]]]) {
        const ray = [nx[i] * across * side, 0, nz[i] * across * side];
        const foot = sampler.heightAt(xs[i] + ray[0], zs[i] + ray[2]);
        for (const y of [foot + 0.5, (foot + ys[i] + gap) / 2, ys[i] + gap - 0.5]) {
            if (!triangles.some((t) => hit([xs[i], y, zs[i]], ray, t) <= 1)) {
                out.push(`nothing carries the ${end} end ${(y - foot).toFixed(1)} m over the land`);
            }
        }
    }
    return out;
}

const hashOf = (group) => {
    const hash = createHash('sha1');
    for (const mesh of group.children) {
        for (const attribute of [...Object.values(mesh.geometry.attributes), mesh.geometry.index]) {
            hash.update(Buffer.from(attribute.array.buffer, attribute.array.byteOffset, attribute.array.byteLength));
        }
    }
    return hash.digest('hex');
};
const countOf = (group) => group.children.reduce((n, mesh) => n + mesh.geometry.index.count / 3, 0);

/** The nearest centreline row to a plan point and the distance to it: cells of 64 m searched outwards (not the builder's way). */
const CELL = 64;
const cellsOf = new WeakMap();
function nearestRow(track, x, z) {
    let cells = cellsOf.get(track);
    if (!cells) {
        cells = new Map();
        for (let i = 0; i < track.count; i++) {
            const key = `${Math.floor(track.xs[i] / CELL)},${Math.floor(track.zs[i] / CELL)}`;
            cells.set(key, [...(cells.get(key) ?? []), i]);
        }
        cellsOf.set(track, cells);
    }
    const [cx, cz] = [Math.floor(x / CELL), Math.floor(z / CELL)];
    let best = Infinity;
    let row = 0;
    for (let reach = 0; reach < 80 && best > ((reach - 1) * CELL) ** 2 * Math.sign(reach - 1); reach++) {
        for (let a = -reach; a <= reach; a++) {
            for (let b = -reach; b <= reach; b += Math.abs(a) === reach ? 1 : Math.max(1, 2 * reach)) {
                for (const i of cells.get(`${cx + a},${cz + b}`) ?? []) {
                    const d = (x - track.xs[i]) * (x - track.xs[i]) + (z - track.zs[i]) * (z - track.zs[i]);
                    if (d < best) {
                        best = d;
                        row = i;
                    }
                }
            }
        }
    }
    return { row, distance: Math.sqrt(best) };
}
/** A ring with its plan box, and whether a point lies in it. */
const boxOf = (ring) => ({ ring, x0: Math.min(...ring.map((p) => p[0])), x1: Math.max(...ring.map((p) => p[0])), z0: Math.min(...ring.map((p) => p[1])), z1: Math.max(...ring.map((p) => p[1])) });
const inBox = (box, x, z) => x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1 && insideRing(x, z, box.ring);
const insideRing = (x, z, ring) => {
    let inside = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        if (ring[a][1] > z !== ring[b][1] > z && x < ((ring[b][0] - ring[a][0]) * (z - ring[a][1])) / (ring[b][1] - ring[a][1]) + ring[a][0]) {
            inside = !inside;
        }
    }
    return inside;
};

// ── 3. and 4. Every kind on a flat oval ──────────────────────────────────

/** Two straights of 1,000 m joined by half circles of 200 m radius, flat, 12 m wide. */
function oval() {
    const points = [];
    const radius = 200;
    const straight = 1000;
    const length = 2 * straight + 2 * Math.PI * radius;
    const count = Math.round(length / 4);
    for (let k = 0; k < count; k++) {
        const s = (k / count) * length;
        const arc = Math.PI * radius;
        if (s < straight) {
            points.push([s - straight / 2, 0, radius]);
        } else if (s < straight + arc) {
            const angle = (s - straight) / radius;
            points.push([straight / 2 + Math.sin(angle) * radius, 0, Math.cos(angle) * radius]);
        } else if (s < 2 * straight + arc) {
            points.push([straight / 2 - (s - straight - arc), 0, -radius]);
        } else {
            const angle = (s - 2 * straight - arc) / radius;
            points.push([-straight / 2 - Math.sin(angle) * radius, 0, -Math.cos(angle) * radius]);
        }
    }
    return { slug: 'oval', name: 'Oval', length, width: 12, spacing: length / count, points, landmarks: null };
}
const STYLE = { runoff: 'gravel', streetWalls: true, foliage: 0x3f6231, crowdAccent: 0xff7a1a, terrain: { amplitude: 0, base: 0x3e5d2d, accent: 0x4d6e32 }, atmosphere: { fogColor: 0xc6d6e8 }, look: { terrain: { kind: 'grass', relief: 0 }, facade: { colour: 0xd0ccc0 } } };
const NIGHT = { ...STYLE, atmosphere: { ...STYLE.atmosphere, night: true } };
const flatTrack = prepareTrack(oval(), STYLE);
const flatSampler = createTerrainSampler(flatTrack, STYLE, {});

/** The oval's land lies this far under its road. */
const LAND = flatSampler.heightAt(0, 0);
/**
 * One row a kind on the second straight (the first has the pits on its right),
 * and how high it stands, [least, most] metres: over the land, or over the
 * road for what goes by the road's level (BY_ROAD).
 */
const BY_ROAD = ['wall', 'deck', 'water', 'boats'];
const ON = 1650;
const KIND_ROWS = {
    dune: [[-1, 200, 400, 45, 75, 4, 7, 12], 3.2, 4.1],
    road: [[-1, 200, 500, 45, 70, 45, 7, 13], 7.7, 7.9],
    trucks: [[-1, 200, 500, 45, 60, 45, 7, 14], 3.7, 3.9],
    tents: [[-1, 200, 500, 45, 60, 45, 7, 15], 5.1, 5.3],
    huts: [[-1, 200, 500, 45, 60, 45, 7, 17], 3.1, 3.3],
    masts: [[-1, 200, 500, 45, 60, 45, 7, 18], 7.7, 7.9],
    houses: [[-1, 200, 500, 60, 90, 30, 7, 19], 5.5, 8.5],
    hedge: [[-1, 200, 400, 45, 48, 4, 7, 20], 3.2, 4.1],
    palms: [[-1, 200, 500, 30, 45, 60, 7, 21], 7.5, 13],
    lamps: [[-1, 200, 500, 45, 46, 60, 7, 22], 10.2, 10.4],
    wall: [[-1, 200, 400, 45, 46, 3, 7, 23], 2.95, 3.05],
    deck: [[-1, 200, 244, 66, 70, 21, 7, 24], 23.3, 23.5],
    ball: [[-1, 250, 326, 40, 116, 62, 7, 0], 61.9, 62.1],
    bowl: [[-1, 200, 420, 40, 200, 30, 7, 0], 40, 41],
    tower: [[-1, 300, 330, 40, 70, 34, 7, 0], 35, 36.5],
    wheel: [[-1, 250, 400, 60, 72, 153, 7, 30], 153.5, 154.5],
    water: [[-1, 200, 500, 45, 160, 0.5, 7, 26], -0.6, -0.4],
    boats: [[-1, 220, 480, 50, 150, 14, 7, 27], 2, 2.2],
};
/** Moves a row's stretch to the second straight. */
const moved = ([kind, side, from, to, ...rest]) => [kind, side, from + ON, to + ON, ...rest];
/** Every kind, and the forms a kind takes by its numbers. */
const VARIANTS = [
    ...Object.entries(KIND_ROWS).map(([kind, [row, low, high]]) => [kind, [kind, ...row], low, high]),
    ['tower, slender', ['tower', -1, 300, 312, 40, 52, 77, 7, 0], 76.9, 77.1],
    ['palms in a bed', ['palms', -1, 200, 500, 15, 23, 60, 7, 21], 7.5, 13],
    ['road alone', ['road', -1, 200, 400, 30, 40, 0, 7, 13], 0.4, 0.6],
    ['road, an old runway', ['road', -1, 200, 400, 60, 90, 0, 7, 13], 0.35, 0.5],
].map(([name, row, ...rest]) => [name, moved(row), ...rest]);
const POND = moved(['water', -1, 200, 500, 45, 160, 0.5, 7, 1]);

const build = (track, circuit, sampler, rows, tier, more = {}) => buildScenery(track, circuit, { rows, tier, sampler, lit, unlit, ...more });

for (const [tierName, tier] of Object.entries(SCENERY_TIERS)) {
    check(`every kind on a flat oval (${tierName}): in its strip, as high as it says, faces turned outwards, both sides alike, day and night`, () => {
        const wrong = [];
        const kindCheck = ([name, row, low, high]) => {
            const kind = row[0];
            const water = kind === 'boats' ? [POND] : [];
            const counts = [];
            for (const side of [-1, 1]) {
                for (const circuit of [STYLE, NIGHT]) {
                    const at = `${name}, side ${side}, ${circuit === NIGHT ? 'night' : 'day'}`;
                    const rows = [...water, row].map(([k, , ...rest]) => [k, side, ...rest]);
                    if (tier === R && !RESCUE.includes(kind)) {
                        continue;
                    }
                    const group = build(flatTrack, circuit, flatSampler, rows, tier);
                    assert.equal(hashOf(group), hashOf(build(flatTrack, circuit, flatSampler, rows, tier)), `${at}: the same on every build`);
                    const all = trianglesOf(group);
                    const under = water.length ? countOf(build(flatTrack, circuit, flatSampler, rows.slice(0, 1), tier)) : 0;
                    const triangles = all.filter((t) => !(water.length && t.points.every((p) => Math.abs(p[1] + 0.5) < 0.01)));
                    assert.ok(triangles.length >= 2 && triangles.length === all.length - under, `${at}: ${triangles.length} triangles`);
                    counts.push(triangles.length);
                    let top = -Infinity;
                    for (const { points, colours } of triangles) {
                        for (const [x, y, z] of points) {
                            assert.ok(Number.isFinite(x + y + z), `${at}: a vertex is not a number`);
                            top = Math.max(top, y);
                            const { row: i } = nearestRow(flatTrack, x, z);
                            const lateral = ((x - flatTrack.xs[i]) * flatTrack.nx[i] + (z - flatTrack.zs[i]) * flatTrack.nz[i]) * side - flatTrack.halfWidths[i];
                            const [, , , , near, far] = row;
                            const room = kind === 'lamps' ? 6.5 : kind === 'palms' ? 4 : LANDMARKS.includes(kind) ? 45 : 2.5;
                            assert.ok(kind === 'deck' ? lateral <= near + 0.01 && lateral >= -far - 12.01 : lateral >= near - room && lateral <= far + room, `${at}: a vertex ${lateral.toFixed(1)} m from the road's edge`);
                        }
                        assert.ok(colours.flat().every((c) => c >= 0 && c <= 1.0001), `${at}: a colour out of range`);
                    }
                    if (kind === 'deck') {
                        assert.deepEqual(hanging(triangles, flatTrack, flatSampler, Object.assign([...row], { 1: side })), [], at);
                    }
                    const level = BY_ROAD.includes(kind) ? 0 : LAND;
                    // The desktop's deck is a wing: 4.3 m thicker than the slab.
                    const wing = kind === 'deck' && tier === SCENERY_TIERS.desktop ? 4.3 : 0;
                    assert.ok(top - level >= low + wing && top - level <= high + wing, `${at}: ${(top - level).toFixed(2)} m high, ${low}–${high} asked`);

                    // The first face a line of sight meets must look back at the eye: from the chase camera on the
                    // road before, beside and past the thing, and from the helicopter.
                    const [, , from, to] = row;
                    const eyes = [-160, -60, 0, 60, 160].map((d) => (from + to) / 2 + d).map((s) => {
                        const i = Math.round(s / flatTrack.spacing);
                        return [flatTrack.xs[i], 3.4, flatTrack.zs[i]];
                    });
                    eyes.push([eyes[2][0], 58, eyes[2][2]]);
                    const step = Math.max(1, Math.floor(triangles.length / 90));
                    for (const eye of eyes) {
                        for (let k = 0; k < triangles.length; k += step) {
                            const target = [0, 1, 2].map((axis) => (triangles[k].points[0][axis] + triangles[k].points[1][axis] + triangles[k].points[2][axis]) / 3);
                            if (target[1] < LAND) {
                                continue; // the land hides it
                            }
                            const ray = minus(target, eye);
                            let first = Infinity;
                            let facing = false;
                            for (const t of triangles) {
                                const share = hit(eye, ray, t);
                                if (share > first + 1e-6) {
                                    continue;
                                }
                                const [a, b, c] = t.points;
                                const front = dot(times(minus(b, a), minus(c, a)), ray) < 0;
                                facing = share < first - 1e-6 ? front : facing || front;
                                first = Math.min(first, share);
                            }
                            // By day a palm's leaves are one sheet each: the lit material shows both sides.
                            assert.ok(facing || first === Infinity || (kind === 'palms' && circuit === STYLE), `${at}: from ${eye.map((v) => v.toFixed(0))} the face at ${target.map((v) => v.toFixed(1))} is seen from behind`);
                        }
                    }
                }
            }
            assert.ok(counts.every((n, k) => n === counts[k % 2]), `${name}: ${counts} triangles by side and light`);
        };
        for (const variant of VARIANTS) {
            try {
                kindCheck(variant);
            } catch (error) {
                wrong.push(error.message);
            }
        }
        none(wrong, 'kinds are wrong');
    });
}

check('what is in the way keeps a piece out, for the right reason', () => {
    const hedge = (side, from, to, near) => ['hedge', side, from, to, near, near + 3, 3, 6, 1];
    /** The reasons a row's pieces are left out, and how many are built. */
    const reasonsOf = (rows, obstacles = []) => {
        const out = { placed: 0 };
        const onPiece = (row, metres, why) => {
            if (row === rows.at(-1)) {
                out[why ?? 'placed'] = (out[why ?? 'placed'] ?? 0) + 1;
            }
        };
        build(flatTrack, STYLE, flatSampler, rows, D, { obstacles, onPiece });
        return out;
    };
    const ahead = Math.round((ON + 300) / flatTrack.spacing);
    const house = [[-10, 36], [10, 36], [10, 56], [-10, 56]].map(([u, w]) => [flatTrack.xs[ahead] + flatTrack.tx[ahead] * u - flatTrack.nx[ahead] * w, flatTrack.zs[ahead] + flatTrack.tz[ahead] * u - flatTrack.nz[ahead] * w]);
    assert.deepEqual(Object.keys(reasonsOf([hedge(-1, ON + 200, ON + 400, 45)])), ['placed'], 'open land');
    assert.equal(reasonsOf([hedge(-1, ON + 200, ON + 400, 1)]).placed, 0, 'on the car\'s side of the wall');
    assert.ok(reasonsOf([hedge(-1, ON + 200, ON + 400, 1)]).road > 20);
    assert.ok(reasonsOf([hedge(flatTrack.pitLane.sign, 100, 300, 14)]).pits > 0, 'the pits');
    assert.ok([-1, 1].some((side) => reasonsOf([hedge(side, ON + 200, ON + 400, 300)]).leg > 20), 'the infield belongs to the other straight from its middle on');
    const past = reasonsOf([hedge(-1, ON + 200, ON + 400, 45)], [house]);
    assert.ok(past.built >= 3 && past.placed > 10, `a house in the strip: ${JSON.stringify(past)}`);
    assert.ok(reasonsOf([POND, hedge(-1, ON + 200, ON + 400, 60)]).water > 20, 'water');
    assert.equal(reasonsOf([POND, moved(['boats', -1, 220, 480, 170, 200, 14, 7, 27])]).placed, 0, 'boats beside their sheet');
    // A sheet 20 cm over the land: the terrain reaches into Monaco's harbour from its sides.
    const shallow = Object.assign([...POND], { 6: -(LAND + 0.2) });
    const fleet = moved(['boats', -1, 220, 480, 50, 150, 14, 7, 27]);
    assert.ok(reasonsOf([POND, fleet]).placed > 10, 'boats on deep water');
    assert.equal(reasonsOf([shallow, fleet]).placed, 0, 'boats aground');
    for (const gap of [0, -40]) {
        assert.ok(reasonsOf([moved(['trucks', -1, 200, 400, 45, 60, gap, 6, 1])]).placed <= 60, 'a row without a gap comes to an end');
    }
    // A deck stands on both its walls or is not there: a house where one of them would stand, near end and far end.
    const deck = moved(['deck', -1, 284, 316, 66, 66, 21, 7, 1]);
    assert.deepEqual(reasonsOf([deck]), { placed: 1 }, 'a deck with room for its walls');
    for (const across of [70, -70]) {
        const there = house.map(([x, z]) => [x - flatTrack.nx[ahead] * (across - 46), z - flatTrack.nz[ahead] * (across - 46)]);
        assert.deepEqual(reasonsOf([deck], [there]), { placed: 0, built: 1 }, `a deck with a house ${across} m across the road`);
    }
    // A circuit whose list of beds is empty has no bed.
    assert.equal(hashOf(build(flatTrack, { ...STYLE, waterBeds: [] }, flatSampler, [POND], D)), hashOf(build(flatTrack, STYLE, flatSampler, [POND], D)));
});

/** A kind's vertex luminances (linear, before the exposure) and its reddest colour, R / (R + G + B). */
function lightOf(row, circuit, tier = D) {
    const rows = row[0] === 'boats' ? [POND, row] : [row];
    const triangles = trianglesOf(build(flatTrack, circuit, flatSampler, rows, tier));
    const colours = triangles.flatMap((t) => t.colours);
    return { values: colours.map(luminance), red: Math.max(...colours.map(([r, g, b]) => r / Math.max(r + g + b, 1e-9))), colours };
}

/**
 * Khronos Neutral, the game's tone mapping, on a grey: the least luminance a
 * vertex colour can have on screen at an exposure (a coloured one loses less).
 */
const neutral = (value) => value - (value < 0.08 ? value - 6.25 * value * value : 0.04);
/**
 * Light × exposure of a shaded and of a sunlit standing face, measured on two
 * stored High frames of the Red Bull Ring; elsewhere the sun's part takes the
 * circuit's own sun colour. `t` is the share of that sun a face gets: by the
 * circuits' sun heights and strengths a standing one 1.1 at most, one square
 * to the sun 1.5.
 */
const SHADE = [0.05, 0.075, 0.12];
const SUNLIT = [0.524, 0.549, 0.566];
const SHARES = Array.from({ length: 16 }, (_, k) => k / 10);
const sunOf = ({ atmosphere }) => new THREE.Color(atmosphere.sunColor).toArray();
const MEASURED_SUN = sunOf(circuitFor('red_bull_ring'));
/** A vertex colour on screen, linear, through Khronos Neutral (its shoulder starts at 0.76, over every paint here). */
const onScreen = (rgb, sun, t) => {
    const lit = rgb.map((c, k) => c * (SHADE[k] + (t * (SUNLIT[k] - SHADE[k]) * sun[k]) / MEASURED_SUN[k]));
    const low = Math.min(...lit);
    return lit.map((c) => c - (low < 0.08 ? low - 6.25 * low * low : 0.04));
};
/** The flash meter's R / (R + G + B) on screen at its worst, 0 where the red is too weak for a transition. */
const reddest = (rgb, sun) => Math.max(...SHARES.map((t) => {
    const [r, g, b] = onScreen(rgb, sun, t);
    return (r - g - b) * FLASH_RULES.redScale < FLASH_RULES.redStep * 0.9 ? 0 : r / (r + g + b);
}));
/** A list of colours without its doubles. */
const paintsOf = (colours) => [...new Map(colours.map((c) => [c.reduce((key, v) => key * 8192 + Math.round(v * 8191), 0), c])).values()];
/** The six night circuits' brightest exposure (circuits.js × the night preset). */
const NIGHT_EXPOSURE = 0.9 * 0.88;

/** Every triangle with its paint, in no order: what is drawn, whichever mesh holds it. */
const setOf = (triangles) => triangles.map((t) => JSON.stringify(t)).sort();
/** Rows of each kind that is a plant or soft ground, far enough apart; `at` metres into the lap. */
const PLANTED_ROWS = (side) => [
    moved(['palms', side, 100, 460, 15, 23, 60, 6, 21]),
    moved(['palms', side, 200, 460, 45, 70, 60, 6, 22]),
    moved(['hedge', side, 520, 640, 14, 17, 1.6, 6, 7]),
    moved(['dune', side, 700, 860, 24, 44, 4, 6, 133]),
    moved(['tents', side, 100, 460, 90, 104, 60, 6, 5]),
];

check('plants for the nature: every palm and every stretch of a hedge or a dune is a place, taken ones are apart, nothing else changes', () => {
    for (const [name, tier] of [['desktop', D], ['phone', P]]) {
        for (const circuit of [STYLE, NIGHT]) {
            for (const side of [-1, 1]) {
                const at = `${name}, side ${side}, ${circuit === NIGHT ? 'night' : 'day'}`;
                const rows = PLANTED_ROWS(side);
                const today = build(flatTrack, circuit, flatSampler, rows, tier);
                const asked = build(flatTrack, circuit, flatSampler, rows, tier, { plants: {} });
                assert.equal(today.userData.plants, undefined, `${at}: nobody asked, nothing is listed`);
                assert.equal(hashOf(asked), hashOf(today), `${at}: the list alone changes no byte`);
                assert.ok(asked.children.every((mesh) => mesh.visible));

                const taken = build(flatTrack, circuit, flatSampler, rows, tier, { plants: { mine: ['palm', 'hedge', 'dune'] } });
                const own = { ...taken, children: taken.children.filter((mesh) => !mesh.visible) };
                const rest = { ...taken, children: taken.children.filter((mesh) => mesh.visible) };
                assert.ok(own.children.length > 0, at);
                assert.deepEqual(setOf(trianglesOf(taken)), setOf(trianglesOf(today)), `${at}: together they are today's`);
                assert.equal(hashOf(rest), hashOf(build(flatTrack, circuit, flatSampler, rows.slice(3), tier)), `${at}: what is left is the build of the other rows`);
                assert.ok(own.children.every((mesh) => mesh.material === lit || mesh.material === unlit), `${at}: no material of its own`);
                assert.equal(countOf(own), taken.userData.plants.filter((piece) => piece.taken).reduce((n, { count }) => n + count / 3, 0));
                assert.ok(taken.userData.plants.every((piece) => piece.taken === (piece.kind !== 'dune') && piece.mesh.visible === !piece.taken), `${at}: a dune stays ground`);
                showDrawnPlants(taken, true);
                assert.ok(taken.children.every((mesh) => mesh.visible), `${at}: and back`);
                showDrawnPlants(taken, false);
                assert.equal(taken.children.filter((mesh) => mesh.visible).length, rest.children.length);

                const places = plantPlaces(asked, { track: flatTrack, circuit, sampler: flatSampler });
                assert.deepEqual(places.map(({ piece, ...place }) => place), plantPlaces(taken, { track: flatTrack, circuit, sampler: flatSampler }).map(({ piece, ...place }) => place), `${at}: the same places whoever draws`);
                assert.deepEqual([...new Set(places.map(({ kind }) => kind))], ['palm', 'hedge', 'dune'], `${at}: in the order they are built, tents are none`);
                for (const place of places) {
                    const { kind, x, y, z, height, width, length, yaw, row, edge, source, piece } = place;
                    const [, , , , near, far, gap, tiers] = rows[source];
                    const what = `${at}: ${kind} at ${(row * flatTrack.spacing).toFixed(0)} m`;
                    assert.equal(place.side, side);
                    assert.equal(place.tier, tiers, what);
                    assert.ok(edge >= near - 0.5 && edge <= far + 0.5, `${what}: ${edge.toFixed(1)} m from the road, ${near} to ${far} asked`);
                    assert.ok(Math.abs(nearestRow(flatTrack, x, z).row - row) <= 1, `${what}: beside another row`);
                    assert.ok(Math.abs(y - flatSampler.drawnHeightAt(x, z)) < 0.05, `${what}: ${(y - flatSampler.drawnHeightAt(x, z)).toFixed(2)} m over the land`);
                    assert.ok(kind === 'palm' ? height >= 6.7 && height <= 12.8 : height >= 0 && height <= gap * 1.01 + 0.3, `${what}: ${height.toFixed(2)} m high`);
                    // Its own axes: +z turned by yaw runs along the lap.
                    const [ux, uz] = [Math.sin(yaw), Math.cos(yaw)];
                    assert.ok(ux * flatTrack.tx[row] + uz * flatTrack.tz[row] > 0.9, `${what}: yaw`);
                    const { array } = piece.mesh.geometry.attributes.position;
                    const { array: index } = piece.mesh.geometry.index;
                    let top = -Infinity;
                    for (let k = piece.start; k < piece.start + piece.count; k++) {
                        const [dx, py, dz] = [array[index[k] * 3] - x, array[index[k] * 3 + 1], array[index[k] * 3 + 2] - z];
                        top = Math.max(top, py);
                        // A frond reaches 3.45 m at most, from a trunk that leans 0.7 m.
                        assert.ok(kind === 'palm' ? Math.hypot(dx, dz) < 4.3 : Math.abs(dx * ux + dz * uz) <= length / 2 + 0.6 && Math.abs(dx * uz - dz * ux) <= width / 2 + 0.6, `${what}: its piece reaches out of it`);
                    }
                    // A stretch says the height of its middle: where a body rises, its higher end is up to twice that.
                    assert.ok(kind === 'palm' ? Math.abs(top - y - height) < 0.12 : top - y >= height - 0.15 && top - y <= 2 * height + 0.15, `${what}: its piece is ${(top - y).toFixed(2)} m high, the place says ${height.toFixed(2)}`);
                }
                assert.ok(places.filter(({ kind }) => kind === 'palm').length >= 12);
            }
        }
    }
    assert.deepEqual(plantPlaces(null, { track: flatTrack, circuit: STYLE, sampler: flatSampler }), [], 'a circuit without scenery');
});

check('real plants stand out of step: a quarter of the gap at most, at their distance from the road, not beside a full window', () => {
    const scenery = build(flatTrack, STYLE, flatSampler, [-1, 1].flatMap(PLANTED_ROWS), D, { plants: {} });
    const palms = plantPlaces(scenery, { track: flatTrack, circuit: STYLE, sampler: flatSampler }).filter(({ kind }) => kind === 'palm');
    // An avenue every 12 m, one every 30 m, and a wood without rows.
    const tree = (metres, edge) => {
        const row = Math.round(metres / flatTrack.spacing);
        const [rest, lateral] = [metres - row * flatTrack.spacing, flatTrack.halfWidths[row] + edge];
        return { x: flatTrack.xs[row] + flatTrack.tx[row] * rest + flatTrack.nx[row] * lateral, z: flatTrack.zs[row] + flatTrack.tz[row] * rest + flatTrack.nz[row] * lateral, row };
    };
    const line = (gap, edge, from = ON + 100) => Array.from({ length: 24 }, (_, k) => tree(from + k * gap, edge));
    const options = { track: flatTrack, groundAt: () => LAND };
    for (const [name, plants, gap] of [['palms', palms, null], ['an avenue every 12 m', line(12, 20), 12]]) {
        const after = outOfStep(plants, options);
        assert.deepEqual(after, outOfStep(plants, options), `${name}: the same on every build`);
        assert.equal(after.length, plants.length);
        const moves = after.map(({ shift = 0 }, n) => shift / (gap ?? plants[n].gap));
        assert.ok(moves.every((share) => Math.abs(share) <= SHIFT), `${name}: over a quarter`);
        const far = plants.map(({ x, z, row }) => Math.abs((x - flatTrack.xs[row]) * flatTrack.nx[row] + (z - flatTrack.zs[row]) * flatTrack.nz[row]) - flatTrack.halfWidths[row] > REACH);
        assert.ok(after.every((plant, n) => (plant === plants[n]) === far[n]), `${name}: all within ${REACH} m of the road move, no other`);
        after.forEach(({ x, z, row, shift }, n) => {
            if (shift !== undefined) {
                const lateral = (plant) => (plant.x - flatTrack.xs[plant.row]) * flatTrack.nx[plant.row] + (plant.z - flatTrack.zs[plant.row]) * flatTrack.nz[plant.row];
                assert.ok(Math.abs(lateral({ x, z, row }) - lateral(plants[n])) < 0.02, `${name}: nearer to the road`);
                assert.ok(Math.abs(Math.hypot(x - plants[n].x, z - plants[n].z) - Math.abs(shift)) < 0.1, `${name}: moved as far as it says`);
            }
        });
        assert.ok(Math.max(...moves) > 0.15 && Math.min(...moves) < -0.15, `${name}: both ways`);
        assert.ok(outOfStep(plants, { ...options, full: 'all' }).every((plant, n) => plant === plants[n]), `${name}: beside a full window nothing moves`);
    }
    // The beat of the avenue at its own gap: 1 is a metronome, a quarter either way leaves four tenths of its power.
    const beat = (plants, gap) => {
        const along = plants.map(({ x, z, row }) => row * flatTrack.spacing + (x - flatTrack.xs[row]) * flatTrack.tx[row] + (z - flatTrack.zs[row]) * flatTrack.tz[row]);
        const sum = (wave) => along.reduce((s, m) => s + wave((2 * Math.PI * m) / gap), 0) / along.length;
        return sum(Math.cos) ** 2 + sum(Math.sin) ** 2;
    };
    assert.ok(beat(line(12, 20), 12) > 0.99 && beat(outOfStep(line(12, 20), options), 12) < 0.6, `the avenue's beat ${beat(outOfStep(line(12, 20), options), 12).toFixed(2)}`);
    assert.ok(evenGaps(line(30, 20), flatTrack).every((gap) => gap === 0), '30 m pass three times a second at most');
    assert.ok(evenGaps(line(12, REACH + 1), flatTrack).every((gap) => gap === 0), 'far from the road');
    assert.ok(BEATS[0] < 2.5 && BEATS[1] > 22);
    const one = outOfStep(line(12, 20, 1850), { ...options, full: [1500] });
    assert.ok(one.every(({ row, shift }) => (shift === undefined) === row * flatTrack.spacing < 2070 || Math.abs(row * flatTrack.spacing - 2070) < 20), 'a full window holds its own trees and those 70 m round it');
    const shut = outOfStep(line(12, 20), { ...options, free: () => false });
    assert.ok(shut.every(({ shift }) => shift === undefined), 'no tree goes where none may stand');

    // A hedge is cut into even stretches; what is planted along it is not.
    const hedge = plantPlaces(scenery, { track: flatTrack, circuit: STYLE, sampler: flatSampler }).filter(({ kind }) => kind === 'hedge');
    const bushes = plantsAlong(hedge, 2, () => LAND);
    const metres = hedge.reduce((sum, { length }) => sum + length, 0);
    assert.ok(Math.abs(bushes.length - metres / 2) < 0.2 * bushes.length, `${bushes.length} bushes on ${metres.toFixed(0)} m, one every 2 m asked`);
    for (const { x, z, place } of bushes) {
        const [u, w] = [(x - place.x) * Math.sin(place.yaw) + (z - place.z) * Math.cos(place.yaw), (x - place.x) * Math.cos(place.yaw) - (z - place.z) * Math.sin(place.yaw)];
        assert.ok(Math.abs(u) <= place.length / 2 + 1e-6 && Math.abs(w) <= place.width / 2 + 1e-6, 'a bush stands in its stretch');
    }
    const stretch = hedge[1].length;
    const right = (list) => list.filter(({ side, place }) => (side ?? place.side) > 0).map(({ row, place, ...at }) => ({ ...at, row: nearestRow(flatTrack, at.x, at.z).row }));
    assert.ok(beat(right(hedge), stretch) > 0.9 && beat(right(bushes), stretch) < 0.2, `one bush a stretch beats ${beat(right(hedge), stretch).toFixed(2)}, by chance ${beat(right(bushes), stretch).toFixed(2)}`);
});

check('light: no saturated red, a dark night', () => {
    // On screen, on every daylit circuit, with its own sun and land.
    const worst = { red: [0, ''] };
    for (const slug of ALL_SLUGS) {
        // On the oval Monaco's harbour and the dug lakes would lie under the rows.
        const circuit = { ...circuitFor(slug), landmark: null, waterBeds: null };
        if (circuit.atmosphere.night === true) {
            continue;
        }
        const sun = sunOf(circuit);
        for (const [name, row] of VARIANTS) {
            for (const rgb of paintsOf(lightOf(row, circuit).colours)) {
                const red = reddest(rgb, sun);
                worst.red = red > worst.red[0] ? [red, `${name}, ${slug}, ${new THREE.Color(...rgb).getHexString()}`] : worst.red;
            }
        }
    }
    console.log(`INFO on screen by day: the reddest paint ${worst.red[0].toFixed(3)} (${worst.red[1]})`);
    assert.ok(worst.red[0] < FLASH_RULES.redSaturation - 0.01, `R / (R + G + B) ${worst.red[0].toFixed(3)} on screen (${worst.red[1]}), the meter's red starts at ${FLASH_RULES.redSaturation}`);
    const lines = [];
    for (const [name, row] of VARIANTS) {
        const day = lightOf(row, STYLE);
        const night = lightOf(row, NIGHT);
        assert.ok(Math.max(day.red, night.red) < 0.76, `${name}: R / (R + G + B) ${Math.max(day.red, night.red).toFixed(2)}, the meter's red starts at ${FLASH_RULES.redSaturation}`);
        const lamps = row[0] === 'lamps' || row[0] === 'houses';
        const bright = night.values.filter((value) => neutral(value * NIGHT_EXPOSURE) >= FLASH_RULES.luminanceStep * 0.9);
        assert.ok(lamps || bright.length === 0, `${name}: ${bright.length} night vertices near the meter's step (${Math.max(...night.values).toFixed(3)})`);
        assert.ok(bright.length <= night.values.length * 0.5, `${name}: more lamp than lamp post`);
        lines.push(`${name} ${Math.min(...day.values).toFixed(2)}–${Math.max(...day.values).toFixed(2)} / ${Math.max(...night.values).toFixed(3)}`);
    }
    console.log(`INFO linear luminance by day (least–most) / at night (most): ${lines.join(', ')}`);
});

/** The light on a face in the shade at Monaco times the exposure, read off the first pictures of the new walls (High; rescue and Low show the same). */
const MONACO_SHADE = [0.0875, 0.149, 0.279];
/** 0 to 255 on the display. */
const display = (value) => 255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
const shown = (rgb, light) => {
    const lit = rgb.map((c, k) => c * light[k]);
    const low = Math.min(...lit);
    return display(luminance(lit.map((c) => c - (low < 0.08 ? low - 6.25 * low * low : 0.04))));
};

check('a street circuit\'s wall in the shade is stone on the desktop and the rescue tier, lighter at its top, and one tone along the road', () => {
    const row = moved(['wall', -1, 200, 400, 45, 46, 3, R + P + D, 23]);
    // The sun behind the wall: its front is in the shade.
    const at = Math.round((ON + 300) / flatTrack.spacing);
    const circuit = { ...STYLE, atmosphere: { ...STYLE.atmosphere, sunElevation: 50, sunAzimuth: THREE.MathUtils.radToDeg(Math.atan2(-flatTrack.nx[at], -flatTrack.nz[at])) } };
    const [sunX, , sunZ] = sunDirectionFor(circuit).toArray();
    for (const [tier, least, most] of [[D, 27, 60], [R, 27, 60], [P, 8, 25]]) {
        const faces = trianglesOf(build(flatTrack, circuit, flatSampler, [row], tier)).flatMap(({ points: [a, b, c], colours }) => {
            const normal = new THREE.Vector3(...c).sub(new THREE.Vector3(...b)).cross(new THREE.Vector3(...a).sub(new THREE.Vector3(...b))).normalize();
            return Math.abs(normal.y) < 0.5 && normal.x * sunX + normal.z * sunZ < -0.25 ? [colours.map((rgb) => shown(rgb, MONACO_SHADE))] : [];
        });
        assert.ok(faces.length > 20, `tier ${tier}: ${faces.length} faces in the shade`);
        const [low, high] = [Math.min(...faces.flat()), Math.max(...faces.flat())];
        assert.ok(low >= least && high <= most, `tier ${tier}: ${low.toFixed(0)} to ${high.toFixed(0)} of 255 in Monaco's shade, ${least} to ${most} asked`);
        assert.ok(tier === P || high > low * 1.1, `tier ${tier}: no fall of light from the top to the foot`);
        assert.ok(new Set(faces.map((face) => Math.max(...face).toFixed(1))).size === 1, `tier ${tier}: the wall changes its tone along the road`);
    }
    const night = trianglesOf(build(flatTrack, NIGHT, flatSampler, [row], D)).flatMap(({ colours }) => colours.map(luminance));
    assert.ok(Math.max(...night) < 0.03, 'a wall by night has the night\'s tone');
});

check('Suzuka\'s crossing: its upper leg stands on land, but for the bridge; no strip hangs from the verge as a wall', () => {
    if (!circuits.has('suzuka')) {
        return;
    }
    const { circuit, track } = circuits.get('suzuka');
    const look = JSON.parse(readFileSync(resolve(ROW_FILES, 'suzuka.json'), 'utf8')).landmarks.near;
    const from = Math.round(4500 / track.spacing);
    const to = Math.round(5140 / track.spacing);
    // Metres from the lower leg: the bridge stands within 45 of it.
    const below = (x, z) => {
        let least = Infinity;
        for (let j = 0; j < 3600 / track.spacing; j++) {
            least = Math.min(least, Math.hypot(track.xs[j] - x, track.zs[j] - z));
        }
        return least;
    };
    for (const lowPower of [false, true]) {
        const sampler = createTerrainSampler(track, circuit, { lowPower });
        const hanging = [];
        for (let i = from; i <= to; i++) {
            for (const side of [-1, 1]) {
                const point = (edge) => [track.xs[i] + track.nx[i] * side * (track.halfWidths[i] + edge), track.zs[i] + track.nz[i] * side * (track.halfWidths[i] + edge)];
                const over = vergeHeight(track, i, side * (track.halfWidths[i] + 13), -0.12) - sampler.drawnHeightAt(...point(14));
                if (over > 1.5 && below(...point(14)) > 45) {
                    hanging.push(`${side < 0 ? 'L' : 'R'} ${i * track.spacing} m: ${over.toFixed(1)} m`);
                }
            }
        }
        assert.deepEqual(hanging, [], `${lowPower ? 'phone' : 'High'}: the verge ends over the land`);
        // The rule alone: no steep face of it is higher than a marshals' post.
        const sheer = trianglesOf(build(track, circuit, sampler, [], lowPower ? P : D, { look })).filter(({ points }) => {
            const [a, b, c] = points.map((p) => new THREE.Vector3(...p));
            const ys = points.map(([, y]) => y);
            if (Math.max(...ys) - Math.min(...ys) < 3.2 || Math.abs(c.sub(b).cross(a.sub(b)).normalize().y) > 0.6) {
                return false;
            }
            const { row } = nearestRow(track, points[0][0], points[0][2]);
            return (row >= from && row <= to) || (row >= 1500 / track.spacing && row <= 2700 / track.spacing);
        });
        assert.equal(sheer.length, 0, `${lowPower ? 'phone' : 'High'}: sheer faces of the strip at ${sheer.slice(0, 5).map(({ points }) => nearestRow(track, points[0][0], points[0][2]).row * track.spacing).join(', ')} m`);
    }
});

check('water by day is darker than the haze, bluer than the road, on every circuit that has some', () => {
    const lines = [];
    for (const [slug, { circuit, rows }] of circuits) {
        if (circuit.atmosphere.night === true || !rows.some(([kind]) => kind === 'water')) {
            continue;
        }
        const colours = lightOf(POND, { ...circuit, landmark: null, waterBeds: null }).colours;
        const deep = colours.reduce((best, rgb) => (rgb[2] - rgb[0] > best[2] - best[0] ? rgb : best));
        const exposure = circuit.atmosphere.exposure * ({ golden: 0.7, overcast: 0.9 }[circuit.look.preset] ?? 0.84);
        const value = shown(deep, [exposure, exposure, exposure]);
        lines.push(`${slug} ${value.toFixed(0)}`);
        assert.ok(value >= 70 && value <= 108, `${slug}: ${value.toFixed(0)} of 255; at 119 a lake read as a slab of concrete`);
        assert.ok(deep[2] > deep[0] * 1.4, `${slug}: the water is grey`);
    }
    console.log(`INFO deep water by day, of 255: ${lines.join(', ')}`);
});

check('landmarks and hedges: the slender tower is a shaft without stripes, the stadium has three bands on either side of the sun, the ball shines over the night sky, a hedge is darker than its circuit\'s leaves', () => {
    const shaft = trianglesOf(build(flatTrack, STYLE, flatSampler, [moved(['tower', -1, 300, 314, 43, 57, 77, 7, 0])], D)).filter(({ points }) => points.every(([, y]) => y - LAND < 66)).flatMap(({ colours }) => colours.map(luminance));
    assert.ok(shaft.length > 0 && Math.min(...shaft) > 0.4, 'the tower is striped under its deck');
    for (const tier of [D, P]) {
        const wall = trianglesOf(build(flatTrack, STYLE, flatSampler, [moved(['bowl', ...KIND_ROWS.bowl[0]])], tier)).filter(({ points }) => {
            const [a, b, c] = points.map((p) => new THREE.Vector3(...p));
            return Math.abs(c.sub(b).cross(a.sub(b)).normalize().y) < 0.2;
        });
        const at = (from, to) => wall.filter(({ points }) => points.every(([, y]) => y - LAND >= from - 0.1 && y - LAND <= to + 0.1)).flatMap(({ colours }) => colours.map(luminance));
        const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
        if (tier === D) {
            // The desktop sees its floors: white decks with darker glass between them.
            const [deck, glass, canopy] = [at(9.3, 13.5), at(7.5, 9.3), at(23.1, 30)].map(mean);
            assert.ok(deck > glass * 1.6 && canopy > glass * 1.6, `the stadium's floors: ${[deck, glass, canopy].map((v) => v.toFixed(2)).join(', ')}`);
            continue;
        }
        const [foot, middle, top] = [at(-4, 9.6), at(9.6, 19.2), at(20.4, 30)].map(mean);
        assert.ok(foot > middle * 1.4 && top > middle * 1.4, `the stadium's bands: ${[foot, middle, top].map((v) => v.toFixed(2)).join(', ')}`);
    }
    const ball = lightOf(moved(['ball', ...KIND_ROWS.ball[0]]), NIGHT);
    const brightest = ball.colours.reduce((best, rgb) => (luminance(rgb) > luminance(best) ? rgb : best));
    assert.ok(luminance(brightest) > 0.08 && luminance(brightest) < 0.1 && Math.max(...brightest) > Math.min(...brightest) * 2.5, 'the ball: a colour, lighter than the sky behind it (0.066), under a tenth of white');
    const leaves = luminance(new THREE.Color(STYLE.foliage).toArray());
    for (const circuit of [STYLE, NIGHT]) {
        const hedge = lightOf(moved(['hedge', ...KIND_ROWS.hedge[0]]), circuit);
        assert.ok(Math.max(...hedge.values) < leaves * 0.65 && Math.min(...hedge.colours.flat()) >= 0, 'a hedge as light as the lawn is a hill');
    }
    const [mesh] = build(flatTrack, STYLE, flatSampler, [moved(['hedge', ...KIND_ROWS.hedge[0]])], D).children;
    const { normal } = mesh.geometry.attributes;
    assert.ok(Array.from({ length: normal.count }, (_, v) => normal.getY(v)).every((y) => y === 1), 'by day a hedge takes the lawn\'s light: its shaded side was black');
});

// ── 5. Programs ──────────────────────────────────────────────────────────

const stub = { target: null };
const PMREM = { mapping: THREE.CubeUVReflectionMapping, image: { height: 1024 } };
const PROGRAMS = new WebGLPrograms(
    { outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.NeutralToneMapping, shadowMap: { enabled: true, type: THREE.PCFShadowMap }, state: { buffers: { depth: { getReversed: () => false } } }, getRenderTarget: () => stub.target },
    { get: (texture) => texture ?? null },
    { get: (texture) => (texture ? PMREM : null) },
    { has: () => false },
    { precision: 'highp', logarithmicDepthBuffer: false, vertexTextures: true, getMaxPrecision: (precision) => precision },
    null,
    { numPlanes: 0, numIntersection: 0 }
);
const LIGHTS = { directional: [{}], point: [], spot: [], spotLightMap: [], rectArea: [], hemi: [{}], directionalShadowMap: [{}], pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0 };
const SCENE = { isScene: true, fog: new THREE.Fog(0xffffff, 1, 1000), environment: new THREE.Texture() };
const keyOf = (object, material) => PROGRAMS.getProgramCacheKey(PROGRAMS.getParameters(material, LIGHTS, [{}], SCENE, object));
const keysOf = (root) => {
    const keys = new Set();
    root.traverse((object) => {
        if (object.material && (object.isMesh || object.isSprite || object.isPoints || object.isLine)) {
            for (const material of [object.material].flat()) {
                keys.add(keyOf(object, material));
            }
        }
    });
    return keys;
};
/** Game's qualities per tier: what the track builders read of them. */
const TIERS = {
    R: [false, { shadows: 'off', postFx: false, csmQuality: 'low', ao: false }],
    'phone R': [true, { shadows: 'off', postFx: false, csmQuality: 'low', ao: false }],
    P: [true, { shadows: 'low', postFx: false, csmQuality: 'low', ao: false }],
    L: [false, { shadows: 'low', postFx: false, csmQuality: 'low', ao: false }],
    M: [false, { shadows: 'medium', postFx: true, csmQuality: 'medium', ao: false }],
    H: [false, { shadows: 'high', postFx: true, csmQuality: 'auto', ao: false }],
    U: [false, { shadows: 'high', postFx: true, csmQuality: 'ultra', ao: true }],
};
const CSM_PATCH = /const MATERIAL_PATCH = '([^']+)';/.exec(readFileSync('resources/js/game/csm.js', 'utf8'))?.[1];
/**
 * All the kinds at once, wherever they find room, and low walls round the lap:
 * what matters here is that both materials draw, and on some circuits none of
 * the rescue tier's large things has room at 200 m.
 */
const EVERY_KIND = [
    ...Object.entries(KIND_ROWS).map(([kind, [[side, from, to, near, far, gap, , seed]]]) => [kind, side, from, to, near, far, gap, RESCUE.includes(kind) ? R + P + D : P + D, seed]),
    ...[600, 1200, 1800, 2400, 3000].flatMap((from) => [-1, 1].map((side) => ['wall', side, from, from + 60, 14, 15, 1, R + P + D, 1])),
];

/** The built groups of a circuit, kept for the checks below. */
function groupsOf(slug, labels) {
    const entry = circuits.get(slug);
    entry.built ??= {};
    for (const label of labels) {
        if (!entry.built[label]) {
            const [lowPower, quality] = TIERS[label];
            const started = performance.now();
            const group = buildTrackMeshes(entry.track, entry.circuit, { lowPower, quality, visualsV2: true, landmarks: { scenery: entry.rows } });
            entry.built[label] = { group, lowPower, quality, milliseconds: performance.now() - started };
        }
    }
    return entry.built;
}

let programChecks = 0;
/** Every scenery mesh's program among the track group's own, as the group stands. */
function programsAgree(slug, label, group, scenery, note) {
    const before = keysOf(group);
    for (const mesh of scenery.children) {
        assert.ok(mesh.isMesh && !mesh.isInstancedMesh && !mesh.isBatchedMesh, `${slug} ${label}: a plain mesh`);
        assert.equal(mesh.castShadow, false, `${slug} ${label}: scenery casts nothing`);
        assert.equal(mesh.userData.sight, undefined, `${slug} ${label}: no sight tag`);
        assert.deepEqual(Object.keys(mesh.geometry.attributes).sort(), mesh.material.isMeshBasicMaterial ? ['color', 'position'] : ['color', 'normal', 'position'], `${slug} ${label}: attributes`);
        assert.equal(mesh.geometry.attributes.color.itemSize, 3, `${slug} ${label}: no vertex alpha`);
        const { material } = mesh;
        assert.ok(material.vertexColors && material.color.getHex() === 0xffffff && !material.map && !material.normalMap && !(material.metalness > 0), `${slug} ${label}: a material that shows the vertices' colours alone`);
        assert.ok(before.has(keyOf(mesh, mesh.material)), `${slug} ${label}${note}: the ${mesh.material.type} of the scenery links a program the track does not`);
        programChecks++;
    }
}

// Each tier's five pin circuits, and the three tiers with builders of their own everywhere.
const PINS = ['monza', 'vegas', 'monaco', 'losail', 'suzuka'];
check(`programs: no scenery mesh links a program its track does not, on ${SLUGS.length} circuits (R, phone, High) and five (all seven tiers)`, () => {
    assert.ok(CSM_PATCH, 'csm.js names its patch');
    for (const slug of SLUGS) {
        const { circuit, track } = circuits.get(slug);
        const labels = PINS.includes(slug) ? Object.keys(TIERS) : ['R', 'P', 'H'];
        const built = groupsOf(slug, labels);
        for (const label of labels) {
            const { group, lowPower, quality } = built[label];
            const scenery = attachScenery(group, track, circuit, { scenery: EVERY_KIND }, lowPower, []);
            assert.ok(scenery !== null && scenery.children.length > 0, `${slug} ${label}: something is built`);
            group.remove(scenery);
            programsAgree(slug, label, group, scenery, '');
            const tier = quality.shadows === 'off' ? R : lowPower ? P : D;
            assert.equal(countOf(scenery), countOf(build(track, circuit, group.userData.sampler, EVERY_KIND, tier)), `${slug} ${label}: attachScenery takes this tier's rows and shapes`);
            assert.equal(scenery.children.some((mesh) => mesh.material.isMeshStandardMaterial), circuit.atmosphere?.night !== true, `${slug} ${label}: lit by day only`);

            // W5.1's set C on tier P: the backdrop's fogged rings single-sided (they then wear the pit paint's program);
            // W6's own horizon: rings without fog. The scenery must not lean on the old ring.
            const rings = [];
            group.traverse((object) => {
                if (object.name.startsWith('backdrop-') && object.material.fog) {
                    rings.push(object.material);
                }
            });
            rings.forEach((material) => {
                material.side = THREE.FrontSide;
            });
            programsAgree(slug, label, group, scenery, ' with the backdrop single-sided');
            rings.forEach((material) => {
                material.side = THREE.DoubleSide;
                material.fog = false;
            });
            programsAgree(slug, label, group, scenery, ' with a backdrop without fog');
            rings.forEach((material) => {
                material.fog = true;
            });

            // Medium, High and Ultra: csm.js patches every lit material of the scene, in the warm-up after the scenery
            // is attached; a group built when the cascades already ran has patched originals.
            if (['M', 'H', 'U'].includes(label)) {
                const cascades = (root) => root.traverse((object) => {
                    for (const material of [object.material].flat()) {
                        if (material?.isMeshStandardMaterial) {
                            applyPatch(material, { name: CSM_PATCH, defines: { USE_CSM: 1 } });
                        }
                    }
                });
                cascades(group);
                cascades(scenery);
                programsAgree(slug, label, group, scenery, ' under the cascades');
                const late = attachScenery(group, track, circuit, { scenery: EVERY_KIND }, lowPower, []);
                assert.ok(late?.children.length > 0, `${slug} ${label}: the originals are found under the cascades' patch`);
                group.remove(late);
                cascades(late);
                programsAgree(slug, label, group, late, ' attached after the cascades');
            }
        }
    }
});

check('without rows, or without the two materials, nothing is attached; the barriers do not change', () => {
    const slug = SLUGS.includes('monza') ? 'monza' : SLUGS[0];
    if (!slug) {
        return; // --only=none
    }
    const { circuit, track } = circuits.get(slug);
    const { group } = groupsOf(slug, ['H']).H;
    const children = group.children.length;
    for (const landmarks of [undefined, null, {}, { scenery: [] }]) {
        assert.equal(attachScenery(group, track, circuit, landmarks, false, []), null);
    }
    assert.equal(attachScenery(new THREE.Group(), track, circuit, { scenery: EVERY_KIND }, false, []), null, 'a stand-in material could be a new program');
    assert.equal(group.children.length, children);
    const plain = attachTrackside(group, track, circuit, false);
    const dressed = attachTrackside(group, track, circuit, false, false, { scenery: EVERY_KIND });
    assert.equal(hashOf(plain), hashOf(dressed), 'the barriers with rows and without');
    assert.equal(group.children.at(-1).name, 'scenery', 'in a group of its own, after the barriers');
    assert.equal(group.children.at(-2), dressed);
    for (let k = 0; k < 3; k++) {
        group.remove(group.children.at(-1));
    }
    const unknown = build(track, circuit, group.userData.sampler, [['spaceship', 1, 100, 200, 40, 60, 40, 7, 1]], D);
    assert.equal(unknown.children.length, 0, 'an unknown kind builds nothing');
});

// ── 6. to 8. The rows of the files on their circuits ─────────────────────

/** TV posts that film from where they stand, with the sight tags Game gives the director. */
function postsOf(entry, label) {
    const { track, circuit, built } = entry;
    const { group, lowPower } = built[label];
    addSightTags(group, track, circuit);
    const sampler = group.userData.sampler;
    const director = createTvDirector(new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 2200), track, circuit, {
        grandstandBounds: group.userData.grandstandBounds,
        pitRange: group.userData.pitRange,
        groundHeight: (x, z) => sampler.heightAt(x, z),
        obstacles: group,
        near: 0.5,
        loop: true,
        lowPower,
    });
    return director.posts.filter((post) => post.type !== 'heli');
}

/**
 * The metres of road, before (below 0) and past a post, where something in the
 * first 120 m of its view hides the middle of the car, 0.4 or 1 m up. Metre by
 * metre: a palm's trunk is 30 cm wide and stands between two looks 8 m apart.
 */
function hiddenFrom(post, triangles, { xs, ys, zs, spacing, count }) {
    const eye = [post.x, post.y, post.z];
    const hidden = [];
    for (let d = -150; triangles.length > 0 && d <= 24; d++) {
        const whole = Math.floor(d / spacing);
        const share = d / spacing - whole;
        const [i, j] = [0, 1].map((n) => (((post.i + whole + n) % count) + count) % count);
        const covered = [0.4, 1].some((up) => {
            const ray = minus([xs[i] + (xs[j] - xs[i]) * share, ys[i] + (ys[j] - ys[i]) * share + up, zs[i] + (zs[j] - zs[i]) * share], eye);
            const reach = Math.min(1, 120 / Math.hypot(...ray));
            return triangles.some((t) => hit(eye, ray, t) < reach);
        });
        if (covered) {
            hidden.push(d);
        }
    }
    return hidden;
}

const TIER_ROWS = [['P', P, 10000, 6], ['H', D, 30000, 8], ['R', R, 3000, 3]];
/**
 * Plan §6.2: the least metres along the lap between two things of a kind on
 * one side, by day and at night, whichever rows they come from.
 */
const APART = { palms: [60, 45], trucks: [40, 40], tents: [40, 40], huts: [40, 40], masts: [40, 40], houses: [30, 20], lamps: [60, 60] };
/**
 * What makes a step of 0.10 on screen by day, twice each: against the lawn a
 * pale wall, against the sky a crown. Four in 85 m of one side are eight
 * transitions a second at 85 m/s; the meter fails at seven.
 */
const STEPS = ['tents', 'houses', 'palms'];
/** The builder's reasons, in words. */
const WHY = { road: 'the road', pits: 'the pits', leg: 'another part of the lap', built: 'a stand or a house', water: 'water', dry: 'no water there', steep: 'a steep slope' };
/** Monaco's harbour in plan, by terrain.js's own frame. */
const harbourOf = (track, { along, side, dist, width, depth }) => {
    const p = pointAt(track, along);
    const [cx, cz] = [p.x + p.nx * side * dist, p.z + p.nz * side * dist];
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [cx + (p.nx * u * width + p.tx * v * depth) / 2, cz + (p.nz * u * width + p.tz * v * depth) / 2]);
};
const problems = { place: [], lost: [], water: [], posts: [], budget: [], apart: [], trees: [] };
const totals = {};
const table = [];
let sceneryTime = 0;
let groupTime = 0;
const bedsDug = /waterBeds/.test(readFileSync('resources/js/game/terrain.js', 'utf8'));
const treesGiveWay = /scenery/.test(readFileSync('resources/js/game/vegetation.js', 'utf8'));
const pending = [];
/** A lamp post or a trunk far from the lens may hide the car's middle for this many metres of the road: one frame or two. */
const POLE = 2;
const poles = [];

for (const [slug, entry] of withRows) {
    const { track, circuit, rows } = entry;
    const { count, spacing, xs, ys, zs, nx, nz, halfWidths, wallRight, wallLeft, pitLane } = track;
    const built = groupsOf(slug, ['P', 'H', 'R']);
    for (const [label, tier, triangleLine, viewLine] of TIER_ROWS) {
        const { group, milliseconds } = built[label];
        const sampler = group.userData.sampler;
        const obstacles = tracksideObstacles(group, track, circuit);
        const options = { obstacles };
        const started = performance.now();
        const whole = build(track, circuit, sampler, rows, tier, options);
        if (tier !== R) {
            sceneryTime += performance.now() - started;
            groupTime += milliseconds;
        }
        assert.equal(hashOf(whole), hashOf(build(track, circuit, sampler, rows, tier, options)), `${slug} ${label}: the same on every build`);
        totals[label] ??= {};
        totals[label][slug] = countOf(whole);
        if (countOf(whole) > triangleLine) {
            problems.budget.push(`${slug} ${label}: ${countOf(whole)} triangles, ${triangleLine} allowed`);
        }

        // Meshes in the chase camera's view, every 20 m, at its widest (top speed).
        const camera = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(CHASE_TUNING.fovHFast / 2)) / (16 / 9))), 16 / 9, 0.5, 2200);
        const frustum = new THREE.Frustum();
        let most = 0;
        let mostAt = 0;
        for (let row = 0; row < count; row += 5) {
            const [tx, tz] = [track.tx[row], track.tz[row]];
            camera.position.set(xs[row] - tx * CHASE_TUNING.distance, ys[row] + CHASE_TUNING.height, zs[row] - tz * CHASE_TUNING.distance);
            camera.lookAt(xs[row] + tx * CHASE_TUNING.lookAhead, ys[row] + CHASE_TUNING.lookHeight, zs[row] + tz * CHASE_TUNING.lookAhead);
            camera.updateMatrixWorld();
            frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
            const seen = whole.children.filter((mesh) => frustum.intersectsSphere(mesh.geometry.boundingSphere)).length;
            if (seen > most) {
                most = seen;
                mostAt = row * spacing;
            }
        }
        assert.ok(whole.children.length <= 2 * Math.ceil((count * spacing) / SCENERY_CHUNK), `${slug} ${label}: a lit and an unlit mesh a piece of ${SCENERY_CHUNK} m`);
        totals[`${label} view`] ??= {};
        totals[`${label} view`][slug] = most;
        if (most > viewLine) {
            problems.budget.push(`${slug} ${label}: ${most} scenery meshes in view at ${mostAt.toFixed(0)} m, ${viewLine} allowed`);
        }

        // Rows on one side of the road add up: what one of them keeps apart, two of them must too.
        const sides = { L: [], R: [] };
        build(track, circuit, sampler, rows, tier, { ...options, onPiece: (row, metres, why, name) => why === null && name && sides[row[1] > 0 ? 'R' : 'L'].push([metres, name, row]) });
        for (const [side, things] of Object.entries(sides)) {
            things.sort((a, b) => a[0] - b[0]);
            const told = (list) => list.map(([metres, name, row]) => `${name} ${metres.toFixed(0)} m (seed ${row[8]})`).join(', ');
            for (const [name, least] of Object.entries(APART)) {
                const own = things.filter((thing) => thing[1] === name);
                const pairs = own.slice(1).map((next, k) => [own[k], next]).filter(([a, b]) => a[2] !== b[2] && b[0] - a[0] < least[entry.night ? 1 : 0] - spacing);
                if (pairs.length > 0) {
                    const [a, b] = pairs.reduce((worst, pair) => (pair[1][0] - pair[0][0] < worst[1][0] - worst[0][0] ? pair : worst));
                    problems.apart.push(`${slug} ${label} ${side}: ${name} of two rows ${pairs.length} times under ${least[entry.night ? 1 : 0]} m apart, the nearest ${told([a, b])}`);
                }
            }
            const steps = entry.night ? [] : things.filter(([, name]) => STEPS.includes(name));
            const crowded = steps.map(([from]) => steps.filter(([metres]) => metres >= from && metres < from + 85)).filter((list) => list.length > 3);
            if (crowded.length > 0) {
                problems.apart.push(`${slug} ${label} ${side}: ${crowded.length} times four things and more in 85 m: ${told(crowded.reduce((most, list) => (list.length > most.length ? list : most)))}`);
            }
        }

        // The trunks of the near forest: none on a service road, none through a roof.
        const trunks = [];
        const matrix = new THREE.Matrix4();
        group.traverse((object) => {
            for (let n = 0; object.isInstancedMesh && object.name.startsWith('forest-') && object.name !== 'forest-billboards' && n < object.count; n++) {
                object.getMatrixAt(n, matrix);
                trunks.push([matrix.elements[12], matrix.elements[14]]);
            }
        });

        const posts = tier === R ? [] : postsOf(entry, label);
        const waters = rows.filter(([kind]) => kind === 'water');
        // Monaco's sheet is the dressing chunk's; the rows' boats lie on it.
        const harbour = circuit.landmark?.type === 'harbor' ? harbourOf(track, circuit.landmark) : null;
        const sheets = waters.map((row) => {
            const drawn = trianglesOf(build(track, circuit, sampler, [[...row.slice(0, 7), R, ...row.slice(8)]], R, options));
            return { row, y: drawn[0]?.points[0][1], triangles: drawn };
        });
        const solids = obstacles.map(boxOf);
        const land = rows.some(([kind]) => kind === 'road' || kind === 'boats') ? drawnLand(group) : null;
        /** The water's level over a plan point, or null on land. */
        const waterAt = (x, z) => (harbour !== null && insideRing(x, z, harbour)
            ? circuit.landmark.waterY
            : sheets.find((sheet) => sheet.triangles.some(({ points }) => insideRing(x, z, points.map(([px, , pz]) => [px, pz]))))?.y ?? null);

        for (const row of rows) {
            const [kind, , , , near, far, gap, tiers] = row;
            if (!(tiers & tier)) {
                continue;
            }
            const reasons = {};
            let placed = 0;
            const onPiece = (r, metres, why) => {
                if (r === row && why) {
                    (reasons[WHY[why]] ??= []).push(Math.round(metres));
                } else if (r === row) {
                    placed++;
                }
            };
            const alone = build(track, circuit, sampler, kind === 'water' ? [row] : [...waters, row], tier, { ...options, onPiece });
            const triangles = trianglesOf(alone).filter(({ points }) => kind === 'water' || !sheets.some((sheet) => points.every((p) => Math.abs(p[1] - sheet.y) < 1e-4)));
            const reach = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
            for (const { points } of triangles) {
                for (const [x, , z] of points) {
                    reach.x0 = Math.min(reach.x0, x);
                    reach.x1 = Math.max(reach.x1, x);
                    reach.z0 = Math.min(reach.z0, z);
                    reach.z1 = Math.max(reach.z1, z);
                }
            }
            const around = solids.filter((box) => box.x0 <= reach.x1 && box.x1 >= reach.x0 && box.z0 <= reach.z1 && box.z1 >= reach.z0);
            const lost = Object.values(reasons).reduce((n, list) => n + list.length, 0);
            const why = Object.entries(reasons).map(([reason, list]) => `${reason} ${Math.min(...list)}–${Math.max(...list)} m (${list.length})`).join(', ');
            table.push(`${slug.padEnd(14)} ${label} ${JSON.stringify(row.slice(0, 9)).padEnd(52)} ${String(triangles.length).padStart(5)} triangles, ${placed} pieces${lost ? `, left out ${lost}: ${why}` : ''}`);
            if (lost > placed || triangles.length === 0) {
                problems.lost.push(`${named(slug, row)} ${label}: ${placed} pieces built, ${lost} left out: ${why}`);
            }

            // Every vertex near the ground: the sim's reading of where it stands.
            const broken = {};
            const say = (rule, metres, detail) => {
                broken[rule] ??= { metres: [], detail };
                broken[rule].metres.push(Math.round(metres));
            };
            const seen = new Set();
            for (const { points } of kind === 'water' ? [] : triangles) {
                for (const [x, y, z] of points) {
                    const spot = `${x.toFixed(2)},${z.toFixed(2)}`;
                    if (seen.has(spot) || ((kind === 'wheel' || kind === 'deck') && y > sampler.heightAt(x, z) + 6)) {
                        continue;
                    }
                    seen.add(spot);
                    const { row: i, distance } = nearestRow(track, x, z);
                    const lateral = (x - xs[i]) * nx[i] + (z - zs[i]) * nz[i];
                    const metres = i * spacing;
                    // The builder keeps 2 m; a lamp's pool of light may come nearer.
                    if (distance < (lateral > 0 ? wallRight : wallLeft)[i] + (kind === 'lamps' ? 0.5 : 1.5)) {
                        say('inside the wall line', metres, `${distance.toFixed(1)} m from the centre line`);
                    }
                    if (pitLane && Math.sign(lateral) === pitLane.sign && (((i - pitLane.from) % count) + count) % count <= pitLane.to - pitLane.from && distance < pitLane.laneOuter + 13) {
                        say('in the pits', metres, `${distance.toFixed(1)} m out`);
                    }
                    if (!LANDMARKS.includes(kind) && distance - halfWidths[i] < (kind === 'deck' ? Math.min(near, far) : near) - 5 - (kind === 'palms' ? 3.5 : kind === 'lamps' ? 6 : 0.7)) {
                        say('nearer to another part of the lap', metres, `${(distance - halfWidths[i]).toFixed(1)} m from an edge, its own row starts at ${near}`);
                    }
                    if (around.some((box) => inBox(box, x, z))) {
                        say('in a stand or a house', metres, spot);
                    }
                    const water = waterAt(x, z);
                    if (kind !== 'boats' && water !== null) {
                        say('in the water', metres, spot);
                    }
                    if (kind === 'boats' && (water === null || land(x, z) > water)) {
                        say('ashore', metres, `${spot}, land ${land(x, z).toFixed(1)}, water ${water}`);
                    }
                }
            }
            if (kind === 'road') {
                // The road by itself: over the drawn land at its corners, and (but for a runway, 30 m wide) not under it between them.
                const width = gap > 0 ? 5 : far - near;
                const strip = trianglesOf(build(track, circuit, sampler, [[...row.slice(0, 5), near + width, 0, tiers, row[8]]], tier, options));
                for (const { points } of strip) {
                    const [x, y, z] = [0, 1, 2].map((axis) => (points[0][axis] + points[1][axis] + points[2][axis]) / 3);
                    const over = Math.min(...points.map((p) => p[1] - (land(p[0], p[2]) ?? -Infinity)));
                    if (over < 0.1) {
                        say('under the land', nearestRow(track, x, z).row * spacing, `a corner ${over.toFixed(2)} m over it`);
                    } else if (width < 20 && y < (land(x, z) ?? -Infinity) - 0.05) {
                        say('swallowed by the land', nearestRow(track, x, z).row * spacing, `${(y - land(x, z)).toFixed(2)} m at its middle`);
                    }
                }
            }
            for (const what of kind === 'deck' ? hanging(triangles, track, sampler, row) : []) {
                say(what, row[2], 'it hangs in the air');
            }
            if (['road', 'trucks', 'tents', 'huts', 'masts', 'houses'].includes(kind)) {
                const plan = triangles.map(({ points }) => points.map(([x, , z]) => [x, z]));
                const inside = trunks.filter(([x, z]) => x > reach.x0 && x < reach.x1 && z > reach.z0 && z < reach.z1 && plan.some((ring) => insideRing(x, z, ring)));
                if (inside.length > 0) {
                    (treesGiveWay ? problems.trees : pending).push(`${treesGiveWay ? '' : 'vegetation.js knows no rows yet: '}${named(slug, row)} ${label}: ${inside.length} trees stand in it, at ${inside.map(([x, z]) => (nearestRow(track, x, z).row * spacing).toFixed(0)).join(', ')} m`);
                }
            }
            for (let i = 0; LANDMARKS.includes(kind) && i < count; i++) {
                const under = triangles.some(({ points }) => insideRing(xs[i], zs[i], points.map(([x, , z]) => [x, z])));
                if (under) {
                    say('over the road', i * spacing, 'the centre line runs through it');
                }
            }
            for (const [rule, { metres, detail }] of Object.entries(broken)) {
                problems.place.push(`${named(slug, row)} ${label}: ${metres.length} points ${rule} at ${Math.min(...metres)}–${Math.max(...metres)} m (${detail})`);
            }

            // The TV posts. A wall flush with the road is the road's own edge, not a thing beside a post.
            for (const post of kind === 'wall' && gap <= 0 ? [] : posts) {
                if (post.x < reach.x0 - 125 || post.x > reach.x1 + 125 || post.z < reach.z0 - 125 || post.z > reach.z1 + 125) {
                    continue;
                }
                const within = (metres) => ({ points }) => points.some(([x, , z]) => (x - post.x) * (x - post.x) + (z - post.z) * (z - post.z) < metres * metres);
                const close = triangles.find(within(8));
                if (close) {
                    problems.posts.push(`${named(slug, row)} ${label}: within 8 m of the ${post.type} post at ${(post.i * spacing).toFixed(0)} m`);
                    continue;
                }
                const hidden = hiddenFrom(post, triangles.filter(within(125)), track);
                if (hidden.length > 0) {
                    const text = `${named(slug, row)} ${label}: across the view of the ${post.type} post at ${(post.i * spacing).toFixed(0)} m, ${hidden.length} m of the road between ${hidden[0]} and ${hidden.at(-1)} m from it`;
                    (hidden.length > POLE ? problems.posts : poles).push(text);
                }
            }
        }

        // Water: beside the road and under it, and the land under the sheet.
        for (const { row, y, triangles } of sheets) {
            if (y === undefined) {
                problems.water.push(`${named(slug, row)} ${label}: nothing is drawn`);
                continue;
            }
            const inSheet = (x, z) => triangles.some(({ points }) => insideRing(x, z, points.map(([px, , pz]) => [px, pz])));
            if (circuit.waterBeds && Math.abs(y - circuit.waterBeds[0].waterY) > 1e-3) {
                problems.water.push(`${named(slug, row)} ${label}: at ${y.toFixed(2)}, its bed is dug for ${circuit.waterBeds[0].waterY}`);
            }
            // Every triangle looks up and none lies over another: together they are the shore's own area.
            const signed = triangles.map(({ points: [a, b, c] }) => ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])) / 2);
            const shore = row[9] ? Math.abs(row[9].reduce((sum, [x, z], k) => sum + x * row[9][(k + 1) % row[9].length][1] - row[9][(k + 1) % row[9].length][0] * z, 0)) / 2 : signed.reduce((sum, a) => sum + Math.abs(a), 0);
            const down = signed.filter((a) => a < -0.01).length;
            const covered = signed.reduce((sum, a) => sum + Math.abs(a), 0);
            if (down > 0 || Math.abs(covered - shore) > shore * 0.01) {
                problems.water.push(`${named(slug, row)} ${label}: ${down} of ${signed.length} triangles look down, ${covered.toFixed(0)} m² drawn over a sheet of ${shore.toFixed(0)}`);
            }
            const flooded = [];
            for (let i = 0; i < count; i++) {
                for (const edge of [-1, 0, 1]) {
                    if (inSheet(xs[i] + nx[i] * edge * (halfWidths[i] + 8), zs[i] + nz[i] * edge * (halfWidths[i] + 8))) {
                        flooded.push(Math.round(i * spacing));
                    }
                }
            }
            if (flooded.length > 0) {
                problems.water.push(`${named(slug, row)} ${label}: the road or its verge lies in the sheet at ${Math.min(...flooded)}–${Math.max(...flooded)} m`);
            }
            // Nor does a road beside it lie lower than the sheet: from there it would hang in the air, or show from below.
            const fromShore = (x, z) => Math.min(...triangles.flatMap(({ points }) => points.map(([ax, , az], k) => {
                const [bx, , bz] = points[(k + 1) % 3];
                const t = THREE.MathUtils.clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1);
                return Math.hypot(ax + (bx - ax) * t - x, az + (bz - az) * t - z);
            })));
            const low = Array.from({ length: count }, (_, i) => i).filter((i) => ys[i] < y + 0.3 && fromShore(xs[i], zs[i]) < 150);
            if (low.length > 0) {
                problems.water.push(`${named(slug, row)} ${label}: level ${y.toFixed(2)}, but the road beside it lies at ${Math.min(...low.map((i) => ys[i])).toFixed(2)}, between ${low[0] * spacing} and ${low.at(-1) * spacing} m`);
            }
            // What stands on land stands beside it: the outlines of the file and the game's own stands.
            const drowned = obstacles.filter((ring) => ring.some(([x, z]) => inSheet(x, z)));
            if (drowned.length > 0) {
                problems.water.push(`${named(slug, row)} ${label}: ${drowned.length} stands or houses stand in it, the first at ${nearestRow(track, ...drowned[0][0]).row * spacing} m`);
            }
            const xsOf = triangles.flatMap((t) => t.points.map((p) => p[0]));
            const zsOf = triangles.flatMap((t) => t.points.map((p) => p[2]));
            let inside = 0;
            let land = 0;
            for (let x = Math.min(...xsOf); x < Math.max(...xsOf); x += 14) {
                for (let z = Math.min(...zsOf); z < Math.max(...zsOf); z += 14) {
                    // The first 45 m from a road keep the land they had: the ground's cells there hold up the verge.
                    if (inSheet(x, z) && nearestRow(track, x, z).distance > 60) {
                        inside++;
                        land += sampler.heightAt(x, z) > y ? 1 : 0;
                    }
                }
            }
            if (land > inside * 0.05) {
                const text = `${named(slug, row)} ${label}: the ground stands over ${Math.round((100 * land) / inside)} % of the sheet (level ${y.toFixed(2)})`;
                if (bedsDug) {
                    problems.water.push(text);
                } else {
                    pending.push(`terrain.js digs no bed yet: ${text}`);
                }
            }
        }
    }
}

if (PRINT_ROWS) {
    table.forEach((line) => console.log(line));
}
for (const text of poles) {
    console.log(`INFO a pole's width: ${text}`);
}
for (const text of pending) {
    console.log(`PENDING ${text}`);
}
const most = (label) => Object.entries(totals[label] ?? {}).sort(([, a], [, b]) => b - a).slice(0, 3).map(([slug, n]) => `${slug} ${n}`).join(', ');

check(`${withRows.length} circuits: every row where the format says it may stand (road, pits, stands, houses, water, other parts of the lap)`, () => none(problems.place, 'rows stand where they may not'));
check('no row loses more than half of itself', () => none(problems.lost, 'rows are mostly left out'));
check('water: no road in it or under it, no land over it', () => none(problems.water, 'sheets are wrong'));
check('no scenery within 8 m of a TV post or across the first 120 m of its view', () => none(problems.posts, 'rows stand in a TV post\'s way'));
check('the gaps of plan §6.2 hold between the things of different rows too', () => none(problems.apart, 'times rows on one side stand too close together'));
check(`no tree of the near forest stands on a service road or in a thing${treesGiveWay ? '' : ` (PENDING: ${pending.filter((text) => text.startsWith('vegetation')).length} times one does, vegetation.js knows no rows yet)`}`, () => none(problems.trees, 'rows have trees in them'));
check(`budgets: triangles (phone ${most('P')}; desktop ${most('H')}; rescue ${most('R')}), meshes in view (phone ${most('P view')}; desktop ${most('H view')}; rescue ${most('R view')})`, () => {
    none(problems.budget, 'budgets broken');
});
check(`build time, warm: ${((100 * sceneryTime) / Math.max(groupTime, 1)).toFixed(1)} % of the track groups' (${sceneryTime.toFixed(0)} of ${groupTime.toFixed(0)} ms on ${withRows.length} circuits, phone and desktop)`, () => {
    // The plan's line is 10 %; a loaded machine and a cold start move single readings, not a sum over the circuits.
    assert.ok(withRows.length < 7 || sceneryTime <= Math.max(groupTime, 1) * 0.1, `${sceneryTime.toFixed(0)} ms of ${groupTime.toFixed(0)} ms`);
});

console.log(`scenery selftest: ${checks} checks passed${failed ? `, ${failed} FAILED` : ''} (${programChecks} program keys)`);
process.exitCode = failed ? 1 : 0;
