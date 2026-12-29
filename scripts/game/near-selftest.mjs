/**
 * Self-test of the first hundred metres beside the road
 * (resources/js/game/nearGround.js, step 7 W6 NEAR) on the track files' own
 * `landmarks.near` and rows. scenery-selftest.mjs holds the kit it builds with.
 *
 *   node scripts/game/near-selftest.mjs [--only=<slug,slug>] [--skip-build-time]
 *
 * Checks, on every circuit, phone and desktop:
 *   1. source contracts: who imports it, no chance without a seed, nothing of
 *      three but vectors and numbers;
 *   2. the rows and looks: nothing beside a full flash window that may not
 *      stand there;
 *   3. the same triangles on every build; two materials, both the kit's; none
 *      on the rescue tier; a circuit with a look and no rows gets its rule;
 *   4. where it stands: behind every leg's wall line but for the grass at the
 *      rail's foot and the turf at the exits, out of the pits, stands, houses
 *      and water, on the drawn ground and not in the air;
 *   5. the flash rules of LD-A132 §12: nothing over 1.2 m within 60 m beside a
 *      full window but what is named here (NAMED); no paint over the cap of
 *      0.08; no step against the ground over that cap; behind a street
 *      circuit's wire no step up over 0.03 or down over 0.05; no row
 *      of even gaps that beats 4 to 25 times a second at 60 to 90 m/s;
 *      and no TV post loses more than 2 m of the road in the first 120 m of its
 *      view;
 *   6. budgets: triangles and meshes over the kit's own;
 *   7. the build comes in tasks of 60 ms at most on a phone's path;
 *   8. light: on both tiers and with the sun in eight directions people show
 *      0.60 to 0.85 of the ground beside them, cars 0.50 to 0.80, tents 0.7 to
 *      1.1, nothing over 1.3 (the few silver cars 1.5); by night 0.6 and more;
 *   9. shape: a person has a head with a chin and feet to stand on; a phone has
 *      people in every block that a desktop has them in; the lane and the
 *      pavement do not lie across a cliff and show no hole in a slow corner.
 * Then it plants a fault for each of 4 to 6 and asks for its name.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import * as THREE from 'three';

import { FLASH_RULES } from './lib/flash-meter.mjs';

const ONLY = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7).split(',') ?? null;
const NO_TIME = process.argv.includes('--skip-build-time');

let checks = 0;
const red = [];
/** Every check runs: one red one does not hide the next. */
const check = (name, fn) => {
    try {
        fn();
        checks++;
        console.log(`OK ${name}`);
    } catch (error) {
        red.push(name);
        console.error(`RED ${name}\n${error.message}`);
    }
};
const none = (problems, what) => assert.equal(problems.length, 0, `${problems.length} ${what}:\n  ${problems.slice(0, 40).join('\n  ')}`);

const context2d = new Proxy({
    measureText: (text) => ({ width: String(text).length * 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
}, { get: (target, key) => (key in target ? target[key] : () => {}), set: () => true });
globalThis.document = { createElement: () => ({ width: 300, height: 150, style: {}, getContext: () => context2d }) };

const { CHASE_TUNING } = await import('../../resources/js/game/camera.js');
const { circuitFor } = await import('../../resources/js/game/circuits.js');
const { buildTrackMeshes, vergeHeight } = await import('../../resources/js/game/mesh.js');
const { SCENERY_TIERS, buildScenery, sceneryTasks } = await import('../../resources/js/game/scenery.js');
const { addSightTags } = await import('../../resources/js/game/sightTags.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { tracksideObstacles } = await import('../../resources/js/game/trackside.js');
const { createTvDirector } = await import('../../resources/js/game/tvDirector.js');

const read = (file) => readFileSync(file, 'utf8');
const KINDS = ['crowd', 'lot', 'camp', 'lane', 'bare'];
/** People, cars, tents: what may not stand beside a full window. */
const TALL = ['crowd', 'lot', 'camp'];
const CAP = 0.08;
/** The floor behind a street circuit's wire (0x62605a). */
const FLOOR = 0.112;
/** The mottling of the plants (nearGround.js jag). */
const MOTTLE = 1.36;
/** Things over 1.2 m within 60 m beside a full window, each by the lead's word: none of this package (Monaco's masonry, LD-A132 §17, is DECOR's). */
const NAMED = [];
/** Street circuits with people behind the wire: a trial (LD-A137 N10). */
const BEHIND_WIRE = ['jeddah'];

check('source: scenery.js alone imports it, it brings no material, texture or chance of its own', () => {
    const source = read('resources/js/game/nearGround.js');
    assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';/gm)].map((m) => m[1]).sort(), ['./decor.js', './terrain.js', 'three'], 'and of the land its night curve alone');
    assert.doesNotMatch(source, /Math\.random|Date\.now|performance\.|Material|Texture|new THREE\./);
    assert.match(read('resources/js/game/scenery.js'), /from '\.\/nearGround\.js';/);
    for (const file of ['trackside.js', 'trackDressing.js', 'Game.js', 'mesh.js', 'decor.js', 'terrain.js']) {
        assert.doesNotMatch(read(`resources/js/game/${file}`), /nearGround\.js['"]/, file);
    }
    assert.doesNotMatch(read('resources/js/game/surfaceLooks.js'), /astroturf: \[/, 'the green stripe along the whole verge is gone');
});

const index = JSON.parse(read('public/game-tracks/index.json'));
const SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry).filter((slug) => !ONLY || ONLY.includes(slug));
const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const linear = (hex) => new THREE.Color(hex);
const lit = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
const unlit = new THREE.MeshBasicMaterial({ vertexColors: true });

const between = (from, to, lap) => (((to - from) % lap) + lap) % lap;
/** The 500 m windows a stretch touches. */
const windowsOf = (from, to, lap) => {
    const out = new Set();
    for (let m = 0; m <= between(from, to, lap); m += 4) {
        out.add(Math.floor(((from + m) % lap) / 500) * 500);
    }
    return out;
};

const files = new Map(SLUGS.map((slug) => {
    const data = JSON.parse(read(`public/game-tracks/${slug}.json`));
    const circuit = circuitFor(slug);
    // Every check but the table's own asks the rule itself: they build with other rows and other numbers than the file's.
    const { r: table, ...look } = data.landmarks.near ?? {};
    return [slug, { slug, data, circuit, track: prepareTrack(data, circuit), rows: data.landmarks.scenery ?? [], look: data.landmarks.near && look, table }];
}));

/** What is wrong with a circuit's data, in words. */
function wrongRows({ slug, track, rows, look, circuit }) {
    const lap = track.count * track.spacing;
    const out = [];
    if (!look) {
        return [`${slug}: no look`];
    }
    if (circuit.streetWalls ? !look.f : !look.g) {
        out.push(`${slug}: the look is not this kind of circuit's`);
    }
    for (const row of rows.filter(([kind]) => KINDS.includes(kind))) {
        const [kind, side, from, to, near, far, gap, tiers, seed] = row;
        const name = `${slug} ${JSON.stringify(row)}`;
        if (![side, from, to, near, far, gap, tiers, seed].every(Number.isFinite) || Math.abs(side) !== 1 || from >= lap || to >= lap || from < 0 || to < 0 || tiers & SCENERY_TIERS.rescue) {
            out.push(`${name}: out of format`);
        }
        if (kind === 'crowd' && (near < 16 || far - near !== 8 || gap < 47)) {
            out.push(`${name}: people stand from 16 m on, 8 m deep, in blocks of 46 m`);
        }
        if ((kind === 'lot' || kind === 'camp') && (near < 19 || gap < 0 || gap > 9)) {
            out.push(`${name}: cars stand from 19 m on, gap is free places in ten`);
        }
        // From 62 m out a car park or a camp may stand there: nearGround.js isShy() keeps the rest away.
        const full = TALL.includes(kind) && near < 62 && look.x ? [...windowsOf(from, to, lap)].filter((window) => look.x.includes(window)) : [];
        if (full.length > 0) {
            out.push(`${name}: beside the full window ${full.join(', ')}`);
        }
        if (circuit.streetWalls && TALL.includes(kind) && !BEHIND_WIRE.includes(slug)) {
            out.push(`${name}: no people and no cars behind the wire`);
        }
    }
    return out;
}

const rowCount = [...files.values()].reduce((n, { rows }) => n + rows.filter(([kind]) => KINDS.includes(kind)).length, 0);
check(`${rowCount} rows and ${files.size} looks: in format, none of people, cars or tents within 62 m beside a full window or behind a street's wire but Jeddah's`, () => {
    none([...files.values()].flatMap(wrongRows), 'rows or looks are wrong');
});

// ── The built things ─────────────────────────────────────────────────────

const hashOf = (group) => {
    const hash = createHash('sha1');
    for (const { geometry } of group.children) {
        for (const attribute of [...Object.values(geometry.attributes), geometry.index]) {
            hash.update(Buffer.from(attribute.array.buffer, attribute.array.byteOffset, attribute.array.byteLength));
        }
    }
    return hash.digest('hex');
};
const countOf = (meshes) => meshes.reduce((n, { geometry }) => n + geometry.index.count / 3, 0);

/** Nearest lap row to a plan point, over all legs, and how far it is. */
function nearestRows(track, x, z) {
    // Every sixth row first, then the rows round each local best: another leg has a wall line of its own.
    const out = [];
    const { count, xs, zs } = track;
    const d2 = (i) => (x - xs[i]) ** 2 + (z - zs[i]) ** 2;
    let before = d2(count - 6);
    let here = d2(0);
    for (let i = 0; i < count; i += 6) {
        const after = d2((i + 6) % count);
        if (here <= before && here <= after && here < 120 * 120) {
            let best = i;
            for (let k = i - 6; k <= i + 6; k++) {
                const row = (k + count) % count;
                best = d2(row) < d2(best) ? row : best;
            }
            out.push([best, Math.sqrt(d2(best))]);
        }
        before = here;
        here = after;
    }
    return out;
}
const inside = (x, z, ring) => {
    let is = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        if (ring[a][1] > z !== ring[b][1] > z && x < ((ring[b][0] - ring[a][0]) * (z - ring[a][1])) / (ring[b][1] - ring[a][1]) + ring[a][0]) {
            is = !is;
        }
    }
    return is;
};

/** How far along a segment it first meets one of the triangles (9 numbers each), as a share of it; Infinity if none. */
function firstHit([x, y, z], [rx, ry, rz], triangles) {
    let first = Infinity;
    for (let t = 0; t < triangles.length; t += 9) {
        const [ax, ay, az] = [triangles[t], triangles[t + 1], triangles[t + 2]];
        const [ex, ey, ez] = [triangles[t + 3] - ax, triangles[t + 4] - ay, triangles[t + 5] - az];
        const [fx, fy, fz] = [triangles[t + 6] - ax, triangles[t + 7] - ay, triangles[t + 8] - az];
        const [px, py, pz] = [ry * fz - rz * fy, rz * fx - rx * fz, rx * fy - ry * fx];
        const det = ex * px + ey * py + ez * pz;
        if (Math.abs(det) < 1e-12) {
            continue;
        }
        const [sx, sy, sz] = [x - ax, y - ay, z - az];
        const u = (sx * px + sy * py + sz * pz) / det;
        const [qx, qy, qz] = [sy * ez - sz * ey, sz * ex - sx * ez, sx * ey - sy * ex];
        const v = (rx * qx + ry * qy + rz * qz) / det;
        const share = (fx * qx + fy * qy + fz * qz) / det;
        first = u >= 0 && v >= 0 && u + v <= 1 && share > 1e-6 ? Math.min(first, share) : first;
    }
    return first;
}

/** What the builder is asked with: everything a circuit's scenery needs, the group once a tier. */
const scenes = new Map();
function sceneOf(entry, tier) {
    const key = `${entry.slug} ${tier}`;
    if (!scenes.has(key)) {
        const { track, circuit } = entry;
        const lowPower = tier === SCENERY_TIERS.phone;
        const group = buildTrackMeshes(track, circuit, { lowPower, quality: null, look: circuit.look, maxAniso: 1, visualsV2: true });
        scenes.clear();
        const { sampler, grandstandBounds, pitRange } = group.userData;
        const obstacles = tracksideObstacles(group, track, circuit);
        addSightTags(group, track, circuit);
        const director = createTvDirector(new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 2200), track, circuit, {
            grandstandBounds, pitRange, groundHeight: (x, z) => sampler.heightAt(x, z), obstacles: group, near: 0.5, loop: true, lowPower,
        });
        scenes.set(key, { sampler, obstacles, posts: director.posts });
    }
    return scenes.get(key);
}
const optionsOf = (entry, tier, more = {}) => ({ rows: entry.rows, look: entry.look, tier, lit, unlit, ...sceneOf(entry, tier), ...more });
/** The kit's rows of one tier without their triangles: they still keep the rule off. */
const hollow = (rows, tier) => rows.filter((row) => row[7] & tier).map((row) => (KINDS.includes(row[0]) ? row : Object.assign([...row], { 7: 0 })));

/** Where six gaps in a row are within a tenth of each other and the things pass 4 to 25 times a second at 60 to 90 m/s: [metre, words]. */
function evenGaps(metres) {
    const at = [...metres].sort((a, b) => a - b).filter((m, k, all) => k === 0 || m - all[k - 1] > 0.5);
    const gaps = at.slice(1).map((m, k) => m - at[k]);
    return gaps.slice(5).flatMap((_, k) => {
        const run = gaps.slice(k, k + 6);
        const [least, most] = [Math.min(...run), Math.max(...run)];
        return most < least * 1.1 && 90 / least > 4 && 60 / most < 25 ? [[Math.round(at[k]), `six of ${least.toFixed(1)} to ${most.toFixed(1)} m`]] : [];
    });
}

/** Everything that is wrong with what one circuit builds, by rule. */
function wrongThings(entry, tier) {
    const { slug, track, circuit, look } = entry;
    const { count, spacing, xs, ys, zs, tx, tz, nx, nz, halfWidths, pitLane } = track;
    const label = `${slug} ${tier === SCENERY_TIERS.phone ? 'phone' : 'desktop'}`;
    const options = optionsOf(entry, tier, { rows: hollow(entry.rows, tier) });
    const { sampler, obstacles } = options;
    const pieces = new Map();
    const group = buildScenery(track, circuit, { ...options, onPiece: (row, metres, why) => {
        const it = pieces.get(row) ?? { built: 0, lost: 0, why: {} };
        it[why ? 'lost' : 'built']++;
        it.why[why] = (it.why[why] ?? 0) + 1;
        pieces.set(row, it);
    } });
    const night = circuit.atmosphere?.night === true;
    const problems = new Map();
    const say = (rule, metre, detail) => {
        const list = problems.get(rule) ?? [];
        list.push([metre, detail]);
        problems.set(rule, list);
    };
    // The ground's own colour (terrain.js base and accent, half way; the verge's grass near the road), for the steps against it.
    const tint = linear(circuit.grassTint ?? 0xffffff);
    const lawn = linear(0x606c3c).multiply(tint);
    const { base = 0x40582b, accent = base } = circuit.terrain ?? {};
    const land = linear(base).lerp(linear(accent), 0.5);
    const floor = look.f ? FLOOR : null;
    const boxes = obstacles.map((ring) => ({ ring, x0: Math.min(...ring.map((p) => p[0])), x1: Math.max(...ring.map((p) => p[0])), z0: Math.min(...ring.map((p) => p[1])), z1: Math.max(...ring.map((p) => p[1])) }));
    /** Upright single things by their foot: for the gaps. */
    const stakes = [];

    for (const { geometry } of group.children) {
        const p = geometry.attributes.position.array;
        const c = geometry.attributes.color.array;
        const corner = geometry.index.array;
        const about = new Map();
        const of = (v) => {
            let it = about.get(v);
            if (!it) {
                const [x, y, z] = [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
                const legs = nearestRows(track, x, z);
                const [i, away] = legs.reduce((a, b) => (b[1] - halfWidths[b[0]] < a[1] - halfWidths[a[0]] ? b : a), [0, Infinity]);
                const lateral = (x - xs[i]) * nx[i] + (z - zs[i]) * nz[i];
                const edge = away - halfWidths[i];
                const drawn = sampler.drawnHeightAt(x, z);
                const ground = edge < (circuit.streetWalls ? 4.05 : 13) ? Math.max(drawn, vergeHeight(track, i, lateral, -0.12)) : drawn;
                it = { x, y, z, i, legs, lateral, edge, up: y - ground,
                    // Between two arms of a hairpin the ground is the higher verge of any row within 13 m.
                    fold: Math.min(...Array.from({ length: 25 }, (_, k) => (i + k - 12 + count) % count).filter((k) => Math.hypot(x - xs[k], z - zs[k]) < halfWidths[k] + 14).map((k) => y - vergeHeight(track, k, (x - xs[k]) * nx[k] + (z - zs[k]) * nz[k], -0.12))),
                    under: legs.some(([leg, off]) => off < halfWidths[leg] + 13.5 && ys[leg] > y + 1),
                    low: (circuit.streetWalls ? edge > 3.5 && edge < 5 : edge > 8 && edge < 14.5) ? y - drawn : y - ground, light: luminance(c[3 * v], c[3 * v + 1], c[3 * v + 2]), metre: Math.round(i * spacing) };
                about.set(v, it);
            }
            return it;
        };
        for (let t = 0; t < corner.length; t += 3) {
            const [a, b, d] = [of(corner[t]), of(corner[t + 1]), of(corner[t + 2])];
            const normal = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).cross(new THREE.Vector3(d.x - a.x, d.y - a.y, d.z - a.z));
            const upright = Math.abs(normal.y) < 0.35 * normal.length();
            for (const v of [a, b, d]) {
                // By day: the paint itself. By night the material is unlit and the numbers are the screen's.
                const cap = night ? 0.1 : CAP * MOTTLE;
                const under = v.edge < 14 ? luminance(...lawn.toArray()) : v.edge > 45 ? luminance(...land.toArray()) : (luminance(...lawn.toArray()) + luminance(...land.toArray())) / 2;
                // Lighter than the ground is what flashes; what is darker stands under table B's second line.
                const over = v.light - under;
                if (night ? v.light > 0.1 && v.light < 0.45 : !circuit.streetWalls && v.light > cap && over > CAP) {
                    say('a paint over the cap and a step from the ground', v.metre, `${v.light.toFixed(3)}, the ground ${under.toFixed(3)}`);
                }
                if (floor && !night && (v.light - floor > 0.0305 || floor - v.light > 0.05)) {
                    say("a step behind the street's wire", v.metre, `${v.light.toFixed(3)}, the floor ${floor.toFixed(3)}`);
                }
            }
            for (const v of upright ? [a, b, d] : []) {
                v.stands = true;
            }
            // A tent: two sheets under one ridge, which stands for it.
            if (Math.abs(b.y - d.y) < 1e-3 && b.y - a.y > 1 && b.y - a.y < 1.6 && !upright && Math.abs(Math.hypot(b.x - d.x, b.z - d.z) - 2.64) < 0.6) {
                const [x, z] = [(b.x + d.x) / 2, (b.z + d.z) / 2];
                stakes.push([Math.sign(a.lateral), ((x - xs[a.i]) * tx[a.i] + (z - zs[a.i]) * tz[a.i]) + a.i * spacing, a.metre]);
            }
            // A post, a light: one narrow upright thing. Its foot stands for it.
            const width = Math.max(Math.hypot(a.x - b.x, a.z - b.z), Math.hypot(b.x - d.x, b.z - d.z), Math.hypot(a.x - d.x, a.z - d.z));
            if (upright && width < 0.2 && width > 0.05 && t % 6 === 0) {
                stakes.push([Math.sign(a.lateral), ((a.x - xs[a.i]) * tx[a.i] + (a.z - zs[a.i]) * tz[a.i]) + a.i * spacing, a.metre]);
            }
        }
        for (const v of about.values()) {
            if (![v.x, v.y, v.z, v.light].every(Number.isFinite) || v.light < 0) {
                say('not a number', v.metre, '');
                continue;
            }
            // 1.2 m, and 0.4 for the folds of the land and of a higher verge under it.
            const window = Math.floor(v.metre / 500) * 500;
            if ((entry.full ?? look.x)?.includes(window) && v.edge < 60 && Math.min(v.up, v.low, v.fold) > 1.6 && !NAMED.includes(`${slug} ${window}`)) {
                say('over 1.2 m beside a full window', v.metre, `${v.up.toFixed(2)} m high, ${v.edge.toFixed(1)} m out`);
            }
            // The grass at the rail's foot stands on the road's side of it, the turf at the exits behind the kerb.
            const foot = !v.stands && v.up < 0.6 && v.edge > 4.9 && v.edge < 6.01;
            const turf = look.e && v.up < 0.25 && v.edge > 1.1 && v.edge < 2.7;
            for (const [i, away] of foot || turf ? [] : v.legs) {
                const side = (v.x - xs[i]) * nx[i] + (v.z - zs[i]) * nz[i];
                const past = away - (side > 0 ? track.wallRight : track.wallLeft)[i];
                if (past < -0.15) {
                    say("on the road's side of a wall line", Math.round(i * spacing), `${past.toFixed(2)} m behind it`);
                }
                if (pitLane && Math.sign(side) === pitLane.sign && (((i - pitLane.from) % count) + count) % count <= pitLane.to - pitLane.from && away < pitLane.laneOuter + 7.2) {
                    say('in the pits', Math.round(i * spacing), `${away.toFixed(1)} m out`);
                }
            }
            // Where the verge's skirt ends (13 m, on a street 4) it may stand metres over the land: one of the two has to be near. Beside a higher road its verge covers what lies under it. A tent on a slope dips in by a metre.
            if (Math.min(Math.abs(v.up), Math.abs(v.low)) > 4.5 || (Math.max(v.up, v.low) < -2 && !v.under)) {
                say(v.up > 0 ? 'in the air' : 'buried', v.metre, `${v.up.toFixed(2)} m over the ground, ${v.edge.toFixed(1)} m out`);
            }
            if (boxes.some((box) => v.x > box.x0 && v.x < box.x1 && v.z > box.z0 && v.z < box.z1 && inside(v.x, v.z, box.ring))) {
                say('in a stand or a house', v.metre, `${v.edge.toFixed(1)} m out`);
            }
        }
    }

    for (const side of [-1, 1]) {
        for (const [metre, detail] of evenGaps(stakes.filter((stake) => stake[0] === side).map((stake) => stake[1]))) {
            say('even gaps that beat', metre, detail);
        }
    }

    for (const [row, it] of pieces) {
        if (it.lost > it.built) {
            say(`a row that is mostly left out ${JSON.stringify(row)}`, row[2], JSON.stringify(it.why));
        }
    }

    // The television: the middle of the car, 0.4 and 1 m up, metre by metre from 150 m before a post to 24 m past it.
    for (const post of sceneOf(entry, tier).posts) {
        const close = [];
        for (const { geometry } of group.children) {
            const p = geometry.attributes.position.array;
            const corner = geometry.index.array;
            for (let t = 0; t < corner.length; t += 3) {
                if ([0, 1, 2].some((k) => (p[3 * corner[t + k]] - post.x) ** 2 + (p[3 * corner[t + k] + 2] - post.z) ** 2 < 125 ** 2)) {
                    close.push(...[0, 1, 2].flatMap((k) => [...p.subarray(3 * corner[t + k], 3 * corner[t + k] + 3)]));
                }
            }
        }
        const flat = Float64Array.from(close);
        const hidden = [];
        for (let d = -150; d <= 24; d++) {
            const i = (((post.i + Math.floor(d / spacing)) % count) + count) % count;
            const j = (i + 1) % count;
            const part = d / spacing - Math.floor(d / spacing);
            for (const up of [0.4, 1]) {
                const ray = [xs[i] + (xs[j] - xs[i]) * part - post.x, ys[i] + (ys[j] - ys[i]) * part + up - post.y, zs[i] + (zs[j] - zs[i]) * part - post.z];
                const share = firstHit([post.x, post.y, post.z], ray, flat);
                if (share < Math.min(1, 120 / Math.hypot(...ray))) {
                    const [k] = nearestRows(track, post.x + ray[0] * share, post.z + ray[2] * share).reduce((a, b) => (b[1] < a[1] ? b : a));
                    const lateral = (post.x + ray[0] * share - xs[k]) * nx[k] + (post.z + ray[2] * share - zs[k]) * nz[k];
                    hidden.push(`${lateral > 0 ? 'R' : 'L'} ${Math.round(k * spacing)} m, ${(Math.abs(lateral) - halfWidths[k]).toFixed(1)} m out`);
                    break;
                }
            }
        }
        if (hidden.length > 2) {
            say(`across the view of the ${post.type} post`, Math.round(post.i * spacing), `${hidden.length} m of the road, by things at ${hidden[0]} to ${hidden.at(-1)}`);
        }
    }

    // Budgets, over the kit by itself. LD-A132 §9 allows 20,000 and 60,000 over the kit as it was with its banks of people, which held up to 4,000 on a phone; §10 24,000 in view at most.
    const [triangles, meshes] = tier === SCENERY_TIERS.phone ? [24000, 8] : [60000, 12];
    const kit = buildScenery(track, circuit, optionsOf(entry, tier, { look: undefined })).children;
    const whole = buildScenery(track, circuit, optionsOf(entry, tier)).children;
    const camera = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(CHASE_TUNING.fovHFast / 2)) / (16 / 9))), 16 / 9, 0.5, 2200);
    const frustum = new THREE.Frustum();
    const worst = [countOf(whole) - countOf(kit), 0, 0];
    for (let row = 0; row < count; row += 5) {
        camera.position.set(xs[row] - tx[row] * CHASE_TUNING.distance, ys[row] + CHASE_TUNING.height, zs[row] - tz[row] * CHASE_TUNING.distance);
        camera.lookAt(xs[row] + tx[row] * CHASE_TUNING.lookAhead, ys[row] + CHASE_TUNING.lookHeight, zs[row] + tz[row] * CHASE_TUNING.lookAhead);
        camera.updateMatrixWorld();
        frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        const [mine, own] = [whole, kit].map((list) => list.filter((mesh) => frustum.intersectsSphere(mesh.geometry.boundingSphere)));
        worst[1] = Math.max(worst[1], countOf(mine) - countOf(own));
        worst[2] = Math.max(worst[2], mine.length - own.length);
    }
    if (worst[0] > triangles || worst[1] > triangles) {
        say('too many triangles', 0, `${worst[0]} in the lap, ${worst[1]} in view, ${triangles} allowed`);
    }
    if (worst[2] > meshes) {
        say('too many draws', 0, `${worst[2]} more in view, ${meshes} allowed`);
    }

    return {
        worst,
        problems: [...problems].map(([rule, list]) => `${label}: ${rule} at ${Math.min(...list.map(([m]) => m))}–${Math.max(...list.map(([m]) => m))} m, ${list.length} times (${list[0][1]})`),
    };
}

/** A track file without its table: what the table was measured on. */
const bareOf = (slug) => read(`public/game-tracks/${slug}.json`).replace(/,"r":"[0-9a-w]*"/, '');
/** The free ground beside every third row as the rule finds it on a phone, a letter each, left then right. */
const measured = (entry) => {
    const learn = [];
    buildScenery(entry.track, entry.circuit, optionsOf(entry, SCENERY_TIERS.phone, { look: { ...entry.look, learn } }));

    return learn.map((n) => n.toString(36)).join('');
};
if (process.argv.includes('--write-rooms')) {
    const rows = [...files.values()].map((entry) => {
        const of = createHash('sha1').update(bareOf(entry.slug)).digest('hex').slice(0, 12);
        return `    '${entry.slug}' => ['of' => '${of}', 'r' => '${measured(entry)}'],\n`;
    });
    writeFileSync('config/game-near-rooms.php', `<?php

/*
| How far the ground beside every third lap row is free on a phone, for nearGround.js. Written by a script, never by hand:
|     node scripts/game/near-selftest.mjs --write-rooms
| 'of' is the SHA-1 (12 hex digits) of the track file it was measured on, without the table: game:build-landmarks puts a
| table only into that file (landmarks.near.r). After a change of the outlines, the rows or the rule: game:build-landmarks,
| the script, game:build-landmarks.
*/

return [
${rows.join('')}];
`);
    console.log(`config/game-near-rooms.php: ${rows.length} circuits`);
    process.exit(0);
}

const totals = { phone: [], desktop: [] };
const all = [];
const twice = [];
for (const entry of files.values()) {
    for (const [name, tier] of [['phone', SCENERY_TIERS.phone], ['desktop', SCENERY_TIERS.desktop]]) {
        const { problems, worst } = wrongThings(entry, tier);
        all.push(...problems);
        totals[name].push([entry.slug, ...worst]);
        const [a, b] = [0, 1].map(() => buildScenery(entry.track, entry.circuit, optionsOf(entry, tier)));
        if (hashOf(a) !== hashOf(b)) {
            twice.push(`${entry.slug} ${name}: two builds differ`);
        }
        if (a.children.some((mesh) => (mesh.material !== lit && mesh.material !== unlit) || !mesh.geometry.boundingSphere) || a.children.some((mesh) => mesh.children.length > 0)) {
            twice.push(`${entry.slug} ${name}: a mesh that is not the kit's`);
        }
        if (tier === SCENERY_TIERS.phone) {
            const without = buildScenery(entry.track, entry.circuit, optionsOf(entry, tier, { rows: [] }));
            const rescue = [entry.look, undefined].map((look) => hashOf(buildScenery(entry.track, entry.circuit, optionsOf(entry, SCENERY_TIERS.rescue, { ...sceneOf(entry, tier), look }))));
            if (without.children.length === 0) {
                twice.push(`${entry.slug}: a look without rows builds nothing`);
            }
            if (rescue[0] !== rescue[1]) {
                twice.push(`${entry.slug}: the rescue tier got something`);
            }
        }
    }
}
const most = (list, k) => [...list].sort((a, b) => b[k] - a[k]).slice(0, 3).map((it) => `${it[0]} ${it[k]}`).join(', ');
check('the same triangles on every build, the kit\'s two materials alone, a rule without rows, nothing on the rescue tier', () => none(twice, 'builds are wrong'));
check(`${files.size} circuits, phone and desktop: where it stands, how high, in which paint, at which gaps. Triangles over the kit: phone ${most(totals.phone, 1)} (in view ${most(totals.phone, 2)}); desktop ${most(totals.desktop, 1)}; meshes more in view: phone ${most(totals.phone, 3)}`, () => {
    none(all, 'things are wrong');
});

/** Light × exposure of a shaded and of a sunlit standing face, as scenery-selftest.mjs measured it at the Red Bull Ring, then Khronos Neutral under its shoulder. */
const [SHADE, SUNLIT] = [[0.05, 0.075, 0.12], [0.524, 0.549, 0.566]];
const sunOf = ({ atmosphere }) => new THREE.Color(atmosphere.sunColor).toArray();
const MEASURED_SUN = sunOf(circuitFor('red_bull_ring'));
const onScreen = (rgb, sun, t) => {
    const shown = rgb.map((c, k) => c * (SHADE[k] + (t * (SUNLIT[k] - SHADE[k]) * sun[k]) / MEASURED_SUN[k]));
    const low = Math.min(...shown);
    return shown.map((c) => c - (low < 0.08 ? low - 6.25 * low * low : 0.04));
};
const RULE_PLANTS = { spa: 'fern grass shrub', zandvoort: 'grass marram', shanghai: 'grass hedge reeds shrub', monaco: 'bed', jeddah: 'bed palm' };
check(`the rule's plants as the nature asks for them (${Object.keys(RULE_PLANTS).join(', ')}): each kind by its name, the taken ones apart, the lane and all else as today`, () => {
    const wrong = [];
    const trianglesIn = (meshes) => meshes.reduce((n, mesh) => n + mesh.geometry.index.count / 3, 0);
    for (const [slug, kinds] of Object.entries(RULE_PLANTS).filter(([name]) => files.has(name))) {
        const entry = files.get(slug);
        for (const tier of [SCENERY_TIERS.phone, SCENERY_TIERS.desktop]) {
            const make = (more) => buildScenery(entry.track, entry.circuit, { ...optionsOf(entry, tier), ...more });
            const today = make({});
            const asked = make({ plants: {} });
            const rule = asked.userData.plants.filter(({ kind }) => kind !== 'dune' && kind !== 'bank');
            const found = [...new Set(rule.map(({ kind }) => kind))].sort();
            const taken = make({ plants: { mine: found } });
            const [seen, hidden] = [true, false].map((visible) => taken.children.filter((mesh) => mesh.visible === visible));
            const at = `${slug}, tier ${tier}`;
            if (hashOf(asked) !== hashOf(today)) { wrong.push(`${at}: the question changes the build`); }
            if (!kinds.split(' ').every((kind) => found.includes(kind))) { wrong.push(`${at}: ${found.join(' ')} instead of ${kinds}`); }
            if (trianglesIn(seen) + trianglesIn(hidden) !== trianglesIn(today.children) || trianglesIn(hidden) !== rule.reduce((n, { count }) => n + count / 3, 0)) { wrong.push(`${at}: triangles lost or taken twice`); }
            const ground = taken.userData.plants.filter(({ kind }) => kind === 'dune' || kind === 'bank');
            if (ground.some((piece) => piece.taken || !piece.mesh.visible)) { wrong.push(`${at}: ground was taken`); }
            if (rule.some(({ source, tier: tiers }) => !(tiers & tier) || (source >= 0 && entry.rows[source][7] !== tiers))) { wrong.push(`${at}: a piece of another tier`); }
        }
    }
    none(wrong, 'lists are wrong');
});

check('people, cars and tents on every daylit circuit: no step the meter counts between two of them, no saturated red', () => {
    const paints = [...read('resources/js/game/nearGround.js').match(/const PAINTS = \[([^\]]+)\]/)[1].matchAll(/0x[\da-f]{6}/g)].map(([hex]) => linear(Number(hex)).toArray());
    assert.equal(paints.length, 9);
    const problems = [];
    for (const { slug, circuit, look } of files.values()) {
        if (circuit.atmosphere.night === true || circuit.streetWalls) {
            continue;
        }
        const home = look.o ? [0.65, 1].map((k) => look.o.map((v) => (v / 1000) * k)) : [];
        // Cars and tents: the same hues, all at the cap.
        home.push(...paints.map((rgb) => rgb.map((v) => (v * CAP) / luminance(...rgb))));
        // Up to 2.3: the light on flat ground, which they take.
        for (let t = 0; t <= 2.3; t += 0.1) {
            const shown = [...paints, ...home].map((rgb) => onScreen(rgb, sunOf(circuit), t));
            const light = shown.map((rgb) => luminance(...rgb));
            const step = Math.max(...light) - Math.min(...light);
            if (step >= FLASH_RULES.luminanceStep * 0.9) {
                problems.push(`${slug}: a step of ${step.toFixed(3)} at ${t.toFixed(1)} of the measured sun`);
            }
            for (const [r, g, b] of shown) {
                if ((r - g - b) * FLASH_RULES.redScale >= FLASH_RULES.redStep * 0.9 && r / (r + g + b) > FLASH_RULES.redSaturation - 0.01) {
                    problems.push(`${slug}: a red of ${(r / (r + g + b)).toFixed(2)} at ${t.toFixed(1)}`);
                }
            }
        }
    }
    none(problems, 'paints are too far apart or too red');
});

// ── Light and shape ──────────────────────────────────────────────────────

/** Light × exposure on flat ground with the sun 44° up (a low one gives less, as the pictures of Monza, Interlagos and Imola show), and on a face that sees the sky alone, desktop and phone: medians of the first lab pictures (39 of them). By night the unlit paint × 0.79. */
const HIGH_SUN = [1.38, 1.33, 1.12];
const SKY = { desktop: [0.095, 0.14, 0.21], phone: [0.62, 0.68, 0.72] };
/** The textures' share of the land's own paint, the same pictures. */
const TEXTURE = 0.8;
const shownOf = (rgb) => {
    const low = Math.min(...rgb);
    return rgb.map((c) => Math.max(0, c - (low < 0.08 ? low - 6.25 * low * low : 0.04)));
};
const level = (linearLight) => 255 * new THREE.Color(linearLight, 0, 0).convertLinearToSRGB().r;

/**
 * What the things of one row show from a car 35 m before them, against the
 * ground: { ratio, bright }, the mean and the brightest fiftieth, or null.
 */
function lightOf({ track, circuit }, tierName, row, group) {
    const { count, spacing, xs, ys, zs, nx, nz, halfWidths } = track;
    const night = circuit.atmosphere.night === true;
    const [, side, from, to, near, far] = row;
    const azimuth = THREE.MathUtils.degToRad(circuit.atmosphere.sunAzimuth);
    const height = THREE.MathUtils.degToRad(circuit.atmosphere.sunElevation);
    const sun = [Math.sin(azimuth) * Math.cos(height), Math.sin(height), Math.cos(azimuth) * Math.cos(height)];
    const sky = SKY[tierName];
    const FLAT = HIGH_SUN.map((v) => v * Math.min(1.1, Math.sqrt(Math.sin(height) / 0.69)));
    const light = ([x, y, z]) => sky.map((s, k) => s + (Math.max(0, x * sun[0] + y * sun[1] + z * sun[2]) * (FLAT[k] - s)) / sun[1]);
    const lawn = linear(0x606c3c).multiply(linear(circuit.grassTint ?? 0xffffff)).toArray();
    const { base = 0x40582b, accent = base } = circuit.terrain ?? {};
    const land = linear(base).lerp(linear(accent), 0.5).toArray();
    // By night the sand and the verge as the pictures show them: 34 of 255.
    const ground = night ? 34 : level(luminance(...shownOf(lawn.map((c, k) => ((c + land[k]) / 2) * TEXTURE * FLAT[k]))));
    const seen = [];
    for (const { geometry } of group.children) {
        const [p, c] = [geometry.attributes.position.array, geometry.attributes.color.array];
        const normals = geometry.attributes.normal?.array;
        const corner = geometry.index.array;
        for (let t = 0; t < corner.length; t += 3) {
            const at = [0, 1, 2].map((k) => [...p.subarray(3 * corner[t + k], 3 * corner[t + k] + 3)]);
            const mid = [0, 1, 2].map((k) => (at[0][k] + at[1][k] + at[2][k]) / 3);
            // The nearest lap row of the row's own stretch.
            let best = -1;
            let least = 1e9;
            for (let i = Math.floor(from / spacing); i <= to / spacing; i++) {
                const d = (mid[0] - xs[i]) ** 2 + (mid[2] - zs[i]) ** 2;
                [best, least] = d < least ? [i, d] : [best, least];
            }
            const lateral = (mid[0] - xs[best]) * nx[best] + (mid[2] - zs[best]) * nz[best];
            const edge = Math.abs(lateral) - (side > 0 ? track.wallRight : track.wallLeft)[best] + 6;
            const long = Math.max(...[0, 1, 2].map((k) => Math.hypot(...at[k].map((v, n) => v - at[(k + 1) % 3][n]))));
            if (Math.sign(lateral) !== side || edge < near - 0.5 || edge > far + 3 || long > 5.3) {
                continue;
            }
            const [a, b] = [1, 2].map((n) => at[n].map((v, k) => v - at[0][k]));
            const g = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
            const eye = (best - Math.round(35 / spacing) + count) % count;
            const ray = [mid[0] - xs[eye], mid[1] - ys[eye] - 2.4, mid[2] - zs[eye]];
            const facing = (g[0] * ray[0] + g[1] * ray[1] + g[2] * ray[2]) / Math.hypot(...ray);
            // A tent is closed: its far sheets are not seen.
            if (row[0] === 'camp' && facing > 0) {
                continue;
            }
            const paint = [0, 1, 2].map((k) => (c[3 * corner[t] + k] + c[3 * corner[t + 1] + k] + c[3 * corner[t + 2] + k]) / 3);
            const n = normals ? [0, 1, 2].map((k) => normals[3 * corner[t] + k] * -Math.sign(facing)) : null;
            const lit = night ? [0.79, 0.79, 0.79] : light(n);
            seen.push([level(luminance(...shownOf(paint.map((v, k) => v * lit[k])))), Math.abs(facing)]);
        }
    }
    const area = seen.reduce((sum, [, w]) => sum + w, 0);
    const sorted = seen.map(([v]) => v).sort((a, b) => a - b);
    return seen.length < 40 ? null : { ratio: seen.reduce((sum, [v, w]) => sum + v * w, 0) / area / ground, bright: sorted[Math.floor(sorted.length * 0.98)] / ground };
}
const WANTED = { crowd: [0.6, 0.85], lot: [0.5, 0.8], camp: [0.7, 1.1] };

/** Rows and suns that are not lit as they should be, in words. `turns`: how many directions of the sun; `spoil`: done to every mesh first. */
function wrongLight(entry, turns, spoil) {
    const out = [];
    const night = entry.circuit.atmosphere.night === true;
    const kinds = Object.keys(WANTED).flatMap((kind) => entry.rows.filter((row) => row[0] === kind).slice(0, 1));
    for (const tierName of ['phone', 'desktop']) {
        for (let k = 0; k < turns; k++) {
            const atmosphere = { ...entry.circuit.atmosphere, sunAzimuth: entry.circuit.atmosphere.sunAzimuth + (360 * k) / turns };
            const circuit = { ...entry.circuit, atmosphere };
            for (const row of kinds) {
                const group = buildScenery(entry.track, circuit, optionsOf(entry, SCENERY_TIERS[tierName], { rows: [row] }));
                group.children.forEach((mesh) => spoil?.(mesh));
                const it = lightOf({ track: entry.track, circuit }, tierName, row, group);
                const [least, most] = night ? [0.6, 1.3] : WANTED[row[0]];
                if (it && (it.ratio < least || it.ratio > most || (!night && it.bright > (row[0] === 'lot' ? 1.5 : 1.3)))) {
                    out.push(`${entry.slug} ${tierName}, the sun at ${atmosphere.sunAzimuth}: ${JSON.stringify(row)} show ${it.ratio.toFixed(2)} of the ground, the brightest fiftieth ${it.bright.toFixed(2)}`);
                }
            }
        }
    }
    return out;
}
const TURNED = ['silverstone', 'catalunya', 'red_bull_ring', 'zandvoort'];
check('people, cars and tents are as light as the ground beside them, phone and desktop: the sun in eight directions on four circuits, where it stands on the others', () => {
    none([...files.values()].flatMap((entry) => wrongLight(entry, TURNED.includes(entry.slug) ? 8 : 1)), 'rows are too dark or too light');
});

check('a person has a head as wide as its chin asks and feet to stand on; every block of a crowd stands on the phone too', () => {
    const problems = [];
    for (const entry of files.values()) {
        const { track, circuit, slug } = entry;
        for (const row of entry.rows.filter(([kind]) => kind === 'crowd').slice(0, 2)) {
            const [, side, from, to, near, , gap] = row;
            const blocks = ['phone', 'desktop'].map((tierName) => {
                const full = new Map();
                const group = buildScenery(track, circuit, optionsOf(entry, SCENERY_TIERS[tierName], { rows: [row], onPiece: (it, metres, why) => {
                    const block = Math.floor((metres - Math.floor(from / track.spacing) * track.spacing) / gap);
                    full.set(block, (full.get(block) ?? 0) + (why ? 0 : 1));
                } }));
                return [full, group];
            });
            const [phone, desktop] = blocks.map(([full], k) => [...full].filter(([, n]) => n > (k ? 0.4 : 0.2) * Math.max(...full.values())).map(([block]) => block));
            if (desktop.some((block) => !phone.includes(block))) {
                problems.push(`${slug} ${from}: blocks ${phone} on the phone, ${desktop} on the desktop`);
            }
            // One person: eight corners in a row, shoulders, feet, crown, chin.
            const people = blocks[0][1].children.flatMap(({ geometry }) => {
                const p = geometry.attributes.position.array;
                const across = (v) => Math.hypot(p[3 * v] - p[3 * v + 3], p[3 * v + 2] - p[3 * v + 5]);
                const found = [];
                for (let v = 0; v + 8 <= p.length / 3; v++) {
                    if (Math.abs(across(v) - 0.46) < 0.003 && p[3 * v + 1] - p[3 * v + 7] > 1.2) {
                        found.push([across(v + 2), across(v + 4), across(v + 6)]);
                    }
                }
                return found;
            });
            if (people.length < 50 || people.some(([feet, crown, chin]) => feet < 0.24 || feet > 0.32 || crown < 0.16 || crown > 0.24 || chin < 0.1)) {
                problems.push(`${slug} ${from} ${side} ${near} ${to}: ${people.length} people, the first ${people[0]?.map((v) => v.toFixed(2))}`);
            }
        }
    }
    none(problems, 'crowds are wrong');
});

check('lane and pavement: none across a cliff, no hole of the land in a slow corner', () => {
    const problems = [];
    for (const entry of files.values()) {
        const { track, circuit, slug, look } = entry;
        const { spacing, curvature } = track;
        if (circuit.atmosphere.night === true) {
            continue;
        }
        const options = optionsOf(entry, SCENERY_TIERS.desktop, { rows: hollow(entry.rows, SCENERY_TIERS.desktop) });
        const { sampler } = options;
        // Known by its hue: between the lane's two paints, or one of the pavement's three.
        const hue = (rgb) => rgb.map((v) => v / (rgb[0] + rgb[1] + rgb[2]));
        const wares = look.f ? [0, 3, 6].map((k) => hue(look.f.slice(k, k + 3))) : [0, 0.25, 0.5, 0.75, 1].map((t) => hue([0, 1, 2].map((k) => look.l[k] * (1 - t) + look.l[k + 3] * t)));
        let slow = 0;
        let under = 0;
        let seen = 0;
        for (const { geometry } of buildScenery(track, circuit, options).children) {
            const p = geometry.attributes.position.array;
            const c = geometry.attributes.color.array;
            const corner = geometry.index.array;
            for (let t = 0; t < corner.length; t += 3) {
                const at = [0, 1, 2].map((k) => [...p.subarray(3 * corner[t + k], 3 * corner[t + k] + 3)]);
                const ware = [0, 1, 2].every((k) => {
                    const mine = hue([...c.subarray(3 * corner[t + k], 3 * corner[t + k] + 3)]);
                    return wares.some((it) => it.every((v, n) => Math.abs(v - mine[n]) < 0.012));
                });
                const [a, b, d] = at;
                const up = Math.abs((b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]));
                const area = Math.hypot((b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]), up, (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]));
                if (!ware || area < 6) {
                    continue;
                }
                seen++;
                const [row] = nearestRows(track, a[0], a[2]).reduce((m, n) => (n[1] < m[1] ? n : m), [0, Infinity]);
                if (up < 0.7 * area) {
                    problems.push(`${slug} ${Math.round(row * spacing)} m: a piece as steep as ${THREE.MathUtils.radToDeg(Math.acos(up / area)).toFixed(0)}°`);
                }
                if (Math.abs(curvature[row]) > 0.012) {
                    slow++;
                    under += (a[1] + b[1] + d[1]) / 3 < sampler.drawnHeightAt((a[0] + b[0] + d[0]) / 3, (a[2] + b[2] + d[2]) / 3) ? 1 : 0;
                }
            }
        }
        if (seen < 100 || under > (look.f ? 0.1 : 0.03) * slow) {
            problems.push(`${slug}: ${seen} pieces known, the land comes through ${under} of ${slow} in slow corners`);
        }
    }
    none(problems, 'pieces lie wrong');
});

// ── Planted faults: each has to be named ─────────────────────────────────

const pick = (wanted) => files.get(wanted) ?? null;
const PLANTED = [
    ['silverstone', 'over 1.2 m beside a full window', (it) => ({ ...it, full: [...it.look.x, 1000] })],
    ['silverstone', 'beside the full window', (it) => ({ ...it, look: { ...it.look, x: [...it.look.x, 1000] } }), wrongRows],
    ['silverstone', 'a paint over the cap', (it) => ({ ...it, look: { ...it.look, g: it.look.g.map((v) => v * 4) } })],
    ['silverstone', 'too many triangles', (it) => ({ ...it, rows: [...it.rows, ['camp', 1, 2000, 4900, 25, 90, 0, 6, 9], ['camp', -1, 2600, 4400, 25, 90, 0, 6, 9]] })],
    ['silverstone', "on the road's side of a wall line", (it) => ({ ...it, rows: [...it.rows, ['lot', 1, 2000, 2200, 2, 30, 0, 6, 9]] })],
    ['baku', "a step behind the street's wire", (it) => ({ ...it, look: { ...it.look, f: it.look.f.map((v) => v * 1.35) } })],
    ['monza', 'not a number', (it) => ({ ...it, look: { ...it.look, g: it.look.g.map(() => undefined) } })],
];
check('a planted fault is named by its rule', () => {
    const missed = [];
    for (const [slug, words, plant, judge] of PLANTED) {
        const entry = pick(slug);
        if (!entry) {
            continue;
        }
        const found = judge ? judge(plant(entry)) : wrongThings(plant(entry), SCENERY_TIERS.phone).problems;
        if (!found.some((text) => text.includes(words))) {
            missed.push(`${slug}: ${words} (found: ${found.slice(0, 3).join(' | ') || 'nothing'})`);
        }
    }
    for (const [step, beats] of [[12, true], [20, true], [24, false], [2.35, false]]) {
        if (evenGaps(Array.from({ length: 9 }, (_, k) => 100 + k * step)).length > 0 !== beats) {
            missed.push(`things every ${step} m: ${beats ? 'not named' : 'named'}`);
        }
    }
    // Lit by the way their sheets face, people with the sun behind them are black figures.
    const silverstone = pick('silverstone');
    if (silverstone && wrongLight(silverstone, 8, ({ geometry }) => geometry.computeVertexNormals()).length === 0) {
        missed.push('people lit by their own faces: not named');
    }
    none(missed, 'planted faults were not named');
});

if (!NO_TIME) {
    check('the build comes in tasks: the longest of a phone\'s path, best of three, is under 60 ms on every circuit', () => {
        const slow = [];
        for (const entry of files.values()) {
            const options = optionsOf(entry, SCENERY_TIERS.phone);
            const longest = Math.min(...[0, 1, 2].map(() => {
                const work = sceneryTasks(entry.track, entry.circuit, options);
                let worst = 0;
                for (let done = false; !done;) {
                    const from = performance.now();
                    ({ done } = work.next());
                    worst = Math.max(worst, performance.now() - from);
                }
                return worst;
            }));
            if (longest > 60) {
                slow.push(`${entry.slug}: ${longest.toFixed(0)} ms`);
            }
        }
        none(slow, 'circuits have a longer task');
    });
}

/**
 * Places that the table keeps empty and the rule finds free. Imola's was measured with the corner stand of 3,360 m that
 * mesh.js leaves out since W7N. The next change of the track files measures it anew: then this goes.
 */
const KEPT_EMPTY = { imola: 4 };
check('the table of free ground in every track file is what the rule finds on a phone, and builds the same scene', () => {
    const wrong = [];
    for (const entry of files.values()) {
        const found = measured(entry);
        const other = [...entry.table].filter((letter, place) => letter !== found[place]);
        if (KEPT_EMPTY[entry.slug] === other.length && entry.table.length === found.length && other.every((letter) => letter === '0')) {
            continue;
        }
        if (entry.table !== found) {
            wrong.push(`${entry.slug}: another table (see config/game-near-rooms.php)`);
            continue;
        }
        const [asked, told] = [entry.look, { ...entry.look, r: entry.table }].map((look) => hashOf(buildScenery(entry.track, entry.circuit, optionsOf(entry, SCENERY_TIERS.phone, { look }))));
        if (asked !== told) {
            wrong.push(`${entry.slug}: another scene`);
        }
    }
    none(wrong, 'tables are wrong');
});

assert.equal(red.length, 0, `${red.length} checks are red: ${red.join('; ')}`);
console.log(`near selftest: ${checks} checks passed`);
