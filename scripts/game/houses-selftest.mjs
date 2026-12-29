/**
 * What stands beside the road, as mesh.js draws it (step 7 W6: B2, B3, F2's safety net, F4), on the 24 track files with the
 * game's own code, High everywhere and the phone where the land has relief:
 *
 *   - Houses go down to the lowest land under their sides (terrain.js drawnHeightAt, the triangles one sees) less a metre.
 *     The map's storeys (landmarks.storeys) are whole 4 m; a house beside a full flash window (its code below 0) never
 *     passes the height its place in the file gave it before; the others follow their footprint. The window tile hangs
 *     from the roof and runs in whole rows to the ground.
 *   - `userData.sight.tops`, by which the TV director knows the roofs, are the highest points drawn (5 cm).
 *   - The band of glass is at most one more mesh, of the same program, on long low blocks of circuits with punched windows.
 *     Small houses have tent roofs where the circuit names a roof colour, no side steeper than the material paints as one.
 *   - Stands: none across the road, whatever a file says; as high as they are deep, never higher than before W6, open under
 *     9 m, with the sky over every row; two tones; plain rows instead of people past 90 m; decor.js tells the director the
 *     same height.
 *   - The verge ends half the way to the nearest other part of the lap (Suzuka's bridge excepted), so none lies on another
 *     road, Monaco's hairpin first. A bend does not hold back its own: there it runs to the wall the barrier stands on.
 *
 *   node scripts/game/houses-selftest.mjs [slug …]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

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
const { outlineSpan, standHeight } = await import('../../resources/js/game/facades.js');
const { COLORS, buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');

const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const ALL = (index.tracks ?? index).map((entry) => entry.slug ?? entry);
const asked = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const SLUGS = asked.length > 0 ? asked : ALL;
/** The phone's coarser ground, where it is not flat. */
const PHONE_TOO = ['monaco', 'baku', 'spa', 'suzuka', 'imola', 'red_bull_ring', 'zandvoort', 'interlagos'];

let checks = 0;

/**
 * @param {string} name
 * @param {() => string|void} fn
 */
function check(name, fn) {
    const told = fn();
    checks++;
    console.log(`OK ${name}${told ? `\n   ${told}` : ''}`);
}

const hashNoise = (n) => {
    const x = Math.sin(n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
};
const centroid = (ring) => [ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length];
/** Points every metre or so along an outline's sides. */
const along = (ring) =>
    ring.flatMap(([ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
        return Array.from({ length: steps }, (_, k) => [ax + ((bx - ax) * k) / steps, az + ((bz - az) * k) / steps]);
    });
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
/** Whether two stretches of a plan cross. */
const crosses = (a, b, c, d) => {
    const side = ([ax, az], [bx, bz], [x, z]) => Math.sign((bx - ax) * (z - az) - (bz - az) * (x - ax));
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};
/** The nearest centreline row to a plan point, and how far; `other`: how far the nearest one is of those more than ten rows from `own` along the lap. */
const nearestRow = (track, x, z, own = 0) => {
    const { xs, zs, count } = track;
    let row = 0;
    let far = Infinity;
    let other = Infinity;
    for (let i = 0; i < count; i++) {
        const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
        if (d < far) {
            far = d;
            row = i;
        }
        if (d < other && Math.min(Math.abs(i - own), count - Math.abs(i - own)) > 10) {
            other = d;
        }
    }
    return { row, far: Math.sqrt(far), other: Math.sqrt(other) };
};
const luminance = (hex) => {
    const c = new THREE.Color(hex);
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

const dataOf = (slug) => JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));

/**
 * @param {string} slug
 * @param {boolean} lowPower
 * @param {object} [data] The track file, changed by a check
 */
function buildOf(slug, lowPower, data = dataOf(slug)) {
    const circuit = circuitFor(slug);
    const track = prepareTrack(data, circuit);
    const group = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true, landmarks: data.landmarks });
    const { sampler } = group.userData;
    const meshes = group.children.filter((child) => child.userData.sight);
    const base = circuit.buildingHeight ?? 7.5;
    // Each house as it was put into the merged mesh: its two lids, its walls (two triangles a side), then its roof's sides.
    const houses = meshes.flatMap((mesh) => {
        const { position, normal, uv } = mesh.geometry.attributes;
        const { rings, tops, height } = mesh.userData.sight;
        assert.equal(height, base, `${slug}: the tag's height`);
        assert.equal(tops.length, rings.length, `${slug}: a roof a ring`);
        let v = 0;
        const list = rings.map((ring, k) => {
            const walls = v;
            while (Math.abs(normal.getY(v)) > 0.5) {
                v += 3;
            }
            const first = v;
            v += 6 * ring.length;
            let bottom = Infinity;
            let eaves = -Infinity;
            for (let q = walls; q < v; q++) {
                bottom = Math.min(bottom, position.getY(q));
                eaves = Math.max(eaves, position.getY(q));
            }
            const roof = tops[k] > eaves + 1e-3 ? [v, (v += 6 * ring.length)] : null;
            return { mesh, ring, top: tops[k], bottom, eaves, sides: [first, first + 6 * ring.length], roof, position, normal, uv };
        });
        assert.equal(v, position.count, `${slug}: every vertex belongs to a house`);
        return list;
    });
    const storeys = data.landmarks.storeys ?? '';
    for (const house of houses) {
        const r = track.landmarks.buildings.indexOf(house.ring);
        const [x, z] = centroid(house.ring);
        const code = (storeys.charCodeAt(r) || 48) - 48;
        Object.assign(house, {
            r,
            where: `${slug}${lowPower ? ' phone' : ''} house ${r}`,
            code,
            mapped: code < 0 ? code + 13 : code,
            before: base * (0.75 + hashNoise(r * 7 + 1) * 0.6),
            ground: sampler.heightAt(x, z) - 0.4,
        });
        [house.length, house.depth] = outlineSpan(house.ring);
        house.area = house.length * house.depth;
    }

    return { slug, lowPower, circuit, data, track, group, sampler, meshes, houses, land: sampler.drawnHeightAt };
}

const builds = SLUGS.flatMap((slug) => [buildOf(slug, false), ...(PHONE_TOO.includes(slug) ? [buildOf(slug, true)] : [])]);

// ── Houses ───────────────────────────────────────────────────────────────

check('every house of the files is drawn, so its place in the list is its place in `storeys`; its bottom lies under the drawn land all round, a metre at its corners', () => {
    let deepest = 0;
    let count = 0;
    for (const { slug, track, houses, land, data } of builds) {
        assert.equal(houses.length, track.landmarks.buildings.length, `${slug}: a house at the road (mesh.js leaves it out, and the storeys behind it slip)`);
        if (data.landmarks.storeys !== undefined) {
            assert.equal(data.landmarks.storeys.length, houses.length, `${slug}: a storey code a house`);
        }
        for (const { ring, bottom, where, ground } of houses) {
            const lowest = Math.min(...along(ring).map(([x, z]) => land(x, z)));
            // The code looks every 2 m: between two looks an edge of two triangles of the land may lie a little lower.
            assert.ok(bottom <= lowest - 0.5, `${where} hangs: bottom ${bottom.toFixed(2)}, land ${lowest.toFixed(2)}`);
            assert.ok(bottom <= Math.min(...ring.map(([x, z]) => land(x, z))) - 1 + 1e-3, `${where}: a corner over the land`);
            deepest = Math.max(deepest, ground - bottom);
            count++;
        }
    }
    return `${count} houses; the deepest goes ${deepest.toFixed(1)} m under its middle`;
});

check('heights: the map\'s storeys of 4 m, else whole storeys by the footprint; never over the height of before beside a full window', () => {
    const told = { mapped: 0, footprint: 0, kept: 0, held: 0 };
    for (const { circuit, houses } of builds) {
        for (const { where, area, code, mapped, before, ground, eaves, top } of houses) {
            const rise = eaves - ground;
            if (code < 0) {
                told.kept++;
                assert.ok(top - ground <= before + 1e-3, `${where} grew beside a full window: ${(top - ground).toFixed(2)} over ${before.toFixed(2)}`);
            }
            if (code < 0 && Math.abs(rise - before) < 1e-3) {
                told.held++;
            } else if (mapped > 0) {
                told.mapped++;
                assert.ok(Math.abs(rise - mapped * 4) < 1e-3, `${where}: ${rise.toFixed(2)} m for ${mapped} mapped storeys`);
            } else {
                told.footprint++;
                const storeys = rise / 4;
                assert.ok(Math.abs(storeys - Math.round(storeys)) < 1e-3 && storeys > 0.99, `${where}: ${storeys.toFixed(3)} storeys`);
                // By its width and the district's height (7.5 m: half as high as wide), times the house's roll, to the nearest storey.
                const byWidth = Math.sqrt((area * (circuit.buildingHeight ?? 7.5)) / 30) * 1.35;
                assert.ok(rise <= Math.max(4, Math.min(before * 1.25, byWidth) + 2) + 1e-3, `${where}: ${rise.toFixed(1)} m on ${area.toFixed(0)} m² where ${before.toFixed(1)} stood`);
            }
        }
    }
    return Object.entries(told).map(([name, n]) => `${name} ${n}`).join(', ');
});

check('a file without storeys (an old cached one) builds too: by footprint, a hut one storey', () => {
    const data = dataOf('monza');
    delete data.landmarks.storeys;
    const { houses } = buildOf('monza', false, data);
    assert.ok(houses.length > 20);
    for (const { where, area, eaves, ground } of houses) {
        const storeys = (eaves - ground) / 4;
        assert.ok(Math.abs(storeys - Math.round(storeys)) < 1e-3, where);
        assert.ok(area > 75 || storeys < 1.001, `${where}: ${storeys.toFixed(1)} storeys on ${area.toFixed(0)} m²`);
    }
});

check('no roof cuts a row of windows: the tile\'s edge lies at the eaves, upright, and whole rows run to the ground', () => {
    let stretched = 0;
    for (const { houses } of builds) {
        for (const { where, sides, position, uv, eaves, bottom, ground } of houses) {
            const rise = eaves - ground;
            let atEaves = null;
            let atBottom = null;
            for (let q = sides[0]; q < sides[1]; q++) {
                if (Math.abs(position.getY(q) - eaves) < 1e-3) {
                    atEaves = uv.getY(q);
                    assert.ok(Math.abs(uv.getY(q)) < 2e-3, `${where}: the tile starts ${uv.getY(q).toFixed(3)} m off the eaves`);
                } else {
                    atBottom = uv.getY(q);
                }
            }
            const metres = (atEaves - atBottom) / (eaves - bottom);
            const rows = (metres * rise) / 4;
            assert.ok(metres > 0, `${where}: the windows stand on their heads`);
            assert.ok(Math.abs(rows - Math.round(rows)) < 2e-3, `${where}: ${rows.toFixed(3)} rows of windows`);
            // A storey between 3 and 6 m: a height that may not change keeps its roof and stretches its rows.
            assert.ok(4 / metres > 3 - 1e-3 && 4 / metres < 6 + 1e-3, `${where}: a storey of ${(4 / metres).toFixed(2)} m`);
            stretched += Math.abs(metres - 1) > 1e-3 ? 1 : 0;
        }
    }
    return `${stretched} houses with a stretched storey`;
});

check('the TV director\'s roofs: tops are the highest points drawn, within 5 cm, on every house', () => {
    let worst = 0;
    for (const { houses } of builds) {
        for (const { where, sides, roof, position, top } of houses) {
            let highest = -Infinity;
            for (let q = sides[0]; q < (roof ? roof[1] : sides[1]); q++) {
                highest = Math.max(highest, position.getY(q));
            }
            worst = Math.max(worst, Math.abs(highest - top));
            assert.ok(Math.abs(highest - top) < 0.05, `${where}: drawn to ${highest.toFixed(2)}, the tag says ${top.toFixed(2)}`);
        }
    }
    assert.match(readFileSync('resources/js/game/tvDirector.js', 'utf8'), /slabs, tops \} = o\.userData\.sight;[\s\S]{0,2200}?entry\.roof = tops\?\.\[r\] \?\?[^;]+;\s*entry\.top = tops\?\.\[r\] \?\? entry\.top;/, 'the director reads tops for the roof and for its line of sight');
    return `worst ${(worst * 1000).toFixed(2)} mm`;
});

check('the band of glass: one more mesh at most, on long low blocks beside the road and on every house close to it, never on a street circuit; the same material but for the tile', () => {
    const told = [];
    for (const { slug, lowPower, circuit, meshes, track, houses } of builds) {
        assert.ok(meshes.length <= 2 && (circuit.streetWalls !== true || meshes.length === 1), `${slug}: ${meshes.length} meshes of houses`);
        if (meshes.length < 2) {
            continue;
        }
        const [punched, glass] = meshes;
        assert.equal(glass.material.customProgramCacheKey(), punched.material.customProgramCacheKey(), `${slug}: the patch`);
        for (const key of ['type', 'side', 'transparent', 'vertexColors', 'alphaTest', 'metalness', 'roughness', 'emissiveIntensity']) {
            assert.equal(glass.material[key], punched.material[key], `${slug}: ${key}`);
        }
        assert.equal(glass.material.emissiveMap === null, punched.material.emissiveMap === null, `${slug}: the lit windows`);
        assert.ok(glass.material.color.equals(punched.material.color), `${slug}: the facade's colour`);
        for (const { mesh, where, length, depth, ring } of houses) {
            const near = Math.min(...along(ring).map(([x, z]) => nearestRow(track, x, z).far));
            const banded = near < 24 || (length > 90 && depth < 50 && near < 48);
            assert.ok(mesh === glass ? near < 28 || (length > 90 && depth < 50 && near < 52) : !banded, `${where}: ${length.toFixed(0)} × ${depth.toFixed(0)} m, ${near.toFixed(0)} m from the centreline, ${mesh === glass ? 'glass' : 'punched'}`);
        }
        if (!lowPower) {
            told.push(`${slug} ${glass.userData.sight.rings.length}`);
        }
    }
    // The three pictures the plan names: Monza's pit block, Silverstone's modern pits, Spa's old ones.
    for (const [slug, metre, side] of [['monza', 5480, 1], ['silverstone', 3300, 1], ['spa', 600, 1]]) {
        const build = builds.find((b) => b.slug === slug && !b.lowPower);
        if (!build) {
            continue;
        }
        const { track, houses, meshes } = build;
        const i = Math.round(metre / track.spacing);
        const [x, z] = [track.xs[i] + track.nx[i] * side * (track.halfWidths[i] + 26), track.zs[i] + track.nz[i] * side * (track.halfWidths[i] + 26)];
        const block = houses.find(({ ring, length }) => length > 90 && (insideRing(x, z, ring) || along(ring).some(([px, pz]) => Math.hypot(px - x, pz - z) < 20)));
        assert.ok(block && block.mesh === meshes[1], `${slug}: the block at ${metre} m wears the glass`);
    }
    return told.join(', ');
});

check('tent roofs: on small houses of the circuits that name a roof colour (circuits.js look.facade.roof), no side steeper than the material paints as a roof', () => {
    const told = [];
    for (const { slug, lowPower, circuit, houses } of builds) {
        const tents = houses.filter((house) => house.roof);
        assert.equal(Boolean(circuit.look?.facade?.roof), ['imola', 'red_bull_ring', 'zandvoort'].includes(slug), `${slug}: the colour of its roofs`);
        assert.equal(tents.length > 0, Boolean(circuit.look?.facade?.roof), `${slug}: ${tents.length} tent roofs`);
        for (const { where, roof, normal, area, top, eaves } of tents) {
            assert.ok(area < 500 && top - eaves < 7, `${where}: a tent ${(top - eaves).toFixed(1)} m high on ${area.toFixed(0)} m²`);
            for (let q = roof[0]; q < roof[1]; q++) {
                const [nx, ny, nz] = [normal.getX(q), normal.getY(q), normal.getZ(q)];
                // The empty half of a side (two of its corners are the peak) has no normal.
                assert.ok((nx === 0 && ny === 0 && nz === 0) || ny >= 0.85, `${where}: a side of its roof at ${ny.toFixed(3)} (facades.js vRoof takes 0.85)`);
            }
        }
        if (tents.length > 0 && !lowPower) {
            told.push(`${slug} ${tents.length} of ${houses.length}`);
        }
    }
    return told.join(', ');
});

// ── Stands ───────────────────────────────────────────────────────────────

/** The OSM stands' mesh: the structure, and the painted crowd when there is one. */
const standsOf = (group) => group.children.find((child) => !child.isInstancedMesh && [child.material].flat()[0]?.vertexColors && [child.material].flat()[0].metalness === 0.1);

check('a stand is as high as it is deep, 4 m at least and never higher than before; decor.js tells the TV director that height; none hangs', () => {
    let open = 0;
    let roofed = 0;
    for (const { slug, track, group, sampler, land } of builds) {
        const rings = track.landmarks.grandstands;
        const mesh = standsOf(group);
        assert.equal(Boolean(mesh), rings.length > 0, `${slug}: stands`);
        const bounds = group.userData.grandstandBounds.filter(({ ring }) => rings.includes(ring));
        assert.equal(bounds.length, rings.length, `${slug}: the director's stands`);
        const position = mesh?.geometry.attributes.position;
        rings.forEach((ring, r) => {
            const where = `${slug} stand ${r}`;
            const height = standHeight(ring, r);
            const [, depth] = outlineSpan(ring);
            const before = 11 * (0.85 + hashNoise(r * 7 + 1) * 0.3);
            const [x, z] = centroid(ring);
            const ground = sampler.heightAt(x, z);
            assert.ok(height <= before + 1e-9, `${where} grew`);
            assert.ok(Math.abs(height - Math.min(before, Math.max(4, 2 + depth * 0.45))) < 1e-9, `${where}: ${height.toFixed(2)} m at ${depth.toFixed(1)} m of depth`);
            if (height > 9) {
                roofed++;
            } else {
                open++;
            }
            assert.ok(Math.abs(bounds[r].top - ground - height) < 1e-9, `${where}: the director's top`);
            // The stand's own vertices: on its outline's corners, those that no other stand shares.
            const own = ring.filter((corner) => rings.every((other) => other === ring || other.every((p) => Math.hypot(p[0] - corner[0], p[1] - corner[1]) > 0.01)));
            let highest = -Infinity;
            let lowest = Infinity;
            for (let q = 0; q < position.count; q++) {
                if (own.some(([cx, cz]) => Math.abs(position.getX(q) - cx) < 1e-3 && Math.abs(position.getZ(q) - cz) < 1e-3)) {
                    highest = Math.max(highest, position.getY(q));
                    lowest = Math.min(lowest, position.getY(q));
                }
            }
            if (own.length === 0) {
                return;
            }
            assert.ok(lowest <= Math.min(...ring.map(([cx, cz]) => land(cx, cz))) - 1 + 1e-3, `${where} hangs`);
            assert.ok(highest <= ground + height + 1e-3 && highest > ground + height * 0.3 - 0.5, `${where}: drawn to ${(highest - ground).toFixed(2)} of ${height.toFixed(2)} m`);
        });
    }
    return `${open} open, ${roofed} under a roof`;
});

check('a stand\'s walls have two tones, a quarter apart in luminance, and a dark gap under a roof; past 90 m plain rows stand where a blank wall stood', () => {
    const [light, dark, rows] = [COLORS.grandstand, COLORS.grandstandBase, COLORS.grandstandRoof].map(luminance);
    assert.ok(dark / light > 0.7 && dark / light < 0.8, `the two tones ${(dark / light).toFixed(2)}`);
    let far = 0;
    for (const { slug, track, group } of builds) {
        const mesh = standsOf(group);
        if (!mesh) {
            continue;
        }
        const { color: colour, position, normal } = mesh.geometry.attributes;
        const structure = Array.isArray(mesh.material) ? mesh.geometry.groups[0].count : position.count;
        const seen = new Set();
        // Six vertices a time: a wall or a bank of rows, or two triangles of a lid.
        for (let q = 0; q < structure; q += 6) {
            const y = 0.2126 * colour.getX(q) + 0.7152 * colour.getY(q) + 0.0722 * colour.getZ(q);
            const tone = [light, dark, rows].findIndex((t) => Math.abs(t - y) < 1e-3);
            assert.ok(tone >= 0, `${slug}: a tone of ${y.toFixed(3)}`);
            seen.add(tone);
            // The gap under a roof stands upright; rows lean.
            if (tone === 2 && normal.getY(q) > 0.3) {
                const middle = (axis) => [0, 1, 2, 3, 4, 5].reduce((sum, k) => sum + position[axis](q + k), 0) / 6;
                const road = nearestRow(track, middle('getX'), middle('getZ')).far;
                far++;
                assert.ok(road > 85, `${slug}: plain rows ${road.toFixed(0)} m from the road`);
            }
        }
        assert.ok(seen.has(0) && seen.has(1), `${slug}: two tones`);
        for (let q = structure; q < position.count; q += 6) {
            const middle = (axis) => [0, 1, 2, 3, 4, 5].reduce((sum, k) => sum + position[axis](q + k), 0) / 6;
            const road = nearestRow(track, middle('getX'), middle('getZ')).far;
            assert.ok(road < 96, `${slug}: people ${road.toFixed(0)} m from the road`);
        }
    }
    assert.ok(far > 0 || asked.length > 0, 'some stand has plain rows');
});

check('an open stand has the sky over its rows: the slab behind them starts where they end, also at a corner between two sides with rows', () => {
    const caster = new THREE.Raycaster();
    const up = new THREE.Vector3(0, 1, 0);
    const covered = new Map();
    let banks = 0;
    let shared = 0;
    const thin = new Set();
    for (const { slug, track, group, lowPower } of builds) {
        const mesh = standsOf(group);
        if (!mesh || lowPower) {
            continue;
        }
        const rings = track.landmarks.grandstands;
        const { color: colour, position, normal } = mesh.geometry.attributes;
        const people = Array.isArray(mesh.material) && mesh.geometry.groups[1] ? mesh.geometry.groups[1].start : position.count;
        const sides = new Map();
        for (let q = 0; q < position.count; q += 6) {
            // A bank of rows, painted people or plain: the gap under a roof has the plain rows' tone, but it stands upright.
            const plain = Math.abs(0.2126 * colour.getX(q) + 0.7152 * colour.getY(q) + 0.0722 * colour.getZ(q) - luminance(COLORS.grandstandRoof)) < 1e-3 && normal.getY(q) > 0.3;
            if (q < people && !plain) {
                continue;
            }
            const corners = [...new Map([0, 1, 2, 3, 4, 5].map((k) => new THREE.Vector3().fromBufferAttribute(position, q + k)).map((p) => [p.toArray().join(), p])).values()].sort((a, b) => a.y - b.y);
            assert.equal(corners.length, 4, `${slug}: a bank of ${corners.length} corners`);
            const front = corners.slice(0, 2);
            const r = rings.findIndex((ring) => front.every(({ x, z }) => ring.some(([a, c]) => Math.hypot(a - x, c - z) < 0.01)));
            assert.ok(r >= 0, `${slug}: rows that begin on no outline`);
            if (standHeight(rings[r], r) > 9) {
                continue;
            }
            banks++;
            for (const { x, z } of front) {
                const at = `${r}/${rings[r].findIndex(([a, c]) => Math.hypot(a - x, c - z) < 0.01)}`;
                sides.set(at, (sides.get(at) ?? 0) + 1);
            }
            const back = front.map((p) => corners.slice(2).reduce((a, b) => (p.distanceTo(a) < p.distanceTo(b) ? a : b)));
            // An outline thinner than its rows are deep: they run out through the side behind them, as before W6, and the slab folds over.
            const ends = back.map(({ x, z }) => [x, z]);
            if (rings[r].some((from, c) => {
                const to = rings[r][(c + 1) % rings[r].length];
                return front.every(({ x, z }) => [from, to].every(([a, b]) => Math.hypot(a - x, b - z) > 0.01)) && crosses(...ends, from, to);
            })) {
                thin.add(`${slug} ${r}`);
            }
            for (const part of [0.1, 0.5, 0.9]) {
                const seat = front[0].clone().lerp(front[1], part).lerp(back[0].clone().lerp(back[1], part), 0.6);
                if (rings.some((ring, other) => other !== r && insideRing(seat.x, seat.z, ring))) {
                    continue;
                }
                caster.set(seat.addScaledVector(up, 0.05), up);
                const [over] = caster.intersectObject(mesh);
                if (over) {
                    covered.set(`${slug} ${r}`, `${over.distance.toFixed(1)} m`);
                }
            }
        }
        shared += [...sides.values()].filter((n) => n > 1).length;
    }
    assert.ok(banks > 0 || asked.length > 0, 'some stand is open');
    assert.deepEqual([...covered].filter(([stand]) => !thin.has(stand)), [], 'a slab over the rows');
    assert.ok(thin.size <= 4, `outlines thinner than their rows: ${[...thin].join(', ')}`);
    return `${banks} banks of rows, ${shared} corners between two of them; outlines thinner than their rows: ${[...thin].join(', ') || 'none'}`;
});

check('F2\'s net: a stand across the road is not built, and the others keep their heights', () => {
    const slug = SLUGS.includes('shanghai') ? 'shanghai' : SLUGS[0];
    const data = dataOf(slug);
    const count = (file) => standsOf(buildOf(slug, false, file).group)?.geometry.attributes.position.count ?? 0;
    const before = count(data);
    const { track } = builds.find((build) => build.slug === slug);
    const i = 200;
    // 30 × 24 m in the middle of the road; the file's z runs north, the game's the other way.
    const across = [[-15, -12], [15, -12], [15, 12], [-15, 12]].map(([a, c]) => [track.xs[i] + track.tx[i] * a + track.nx[i] * c, -(track.zs[i] + track.tz[i] * a + track.nz[i] * c)]);
    const broken = structuredClone(data);
    broken.landmarks.grandstands.push(across);
    assert.equal(count(broken), before, `${slug}: the stand on the road`);
    const beside = structuredClone(data);
    beside.landmarks.grandstands.push(across.map(([x, z]) => [x + track.nx[i] * 60, z - track.nz[i] * 60]));
    assert.ok(count(beside) > before, `${slug}: a stand beside it`);
});

check('the start stand: people on the bank alone, a darker frame on both ends and the back, three draws instead of six', () => {
    for (const { slug, group, circuit } of builds) {
        if (!circuit.startGrandstands) {
            continue;
        }
        const body = group.children.flatMap((child) => child.children ?? []).find((child) => child.isInstancedMesh && Array.isArray(child.material) && child.material.length === 3);
        assert.ok(body, `${slug}: the stand's body`);
        assert.deepEqual(body.geometry.groups.map(({ materialIndex }) => materialIndex), [0, 1, 2], slug);
        assert.equal(body.geometry.groups.reduce((sum, { count }) => sum + count, 0), body.geometry.attributes.position.count, `${slug}: every triangle in a group`);
        assert.equal(body.material[0].color.getHex(), COLORS.grandstand);
        assert.equal(body.material[1].color.getHex(), COLORS.grandstandBase);
        assert.equal(body.material[2].map?.name, 'crowd-atlas');
    }
});

// ── The verge ────────────────────────────────────────────────────────────

check('no verge reaches past half the way to another part of the lap (Suzuka\'s bridge excepted), and none lies on another road', () => {
    const told = [];
    for (const { slug, track, group, lowPower } of builds) {
        const verge = group.children.find((child) => child.material === group.userData.surfaces.grass);
        const { position, aLateral, aAlong } = verge.geometry.attributes;
        const { count, spacing, ys, halfWidths } = track;
        const atBridge = (i, metres = 60) => group.userData.crossings.some(({ x, z }) => Math.hypot(track.xs[i] - x, track.zs[i] - z) < metres);
        let clipped = 0;
        const widest = new Map();
        for (let q = 0; q < position.count; q++) {
            const i = Math.round(aAlong.getX(q) / spacing) % count;
            const own = Math.abs(aLateral.getX(q));
            if (atBridge(i)) {
                // The upper road's verge lies over the lower one there, as before W6: both reach their 13 m.
                if (atBridge(i, 16)) {
                    const side = `${i}${Math.sign(aLateral.getX(q))}`;
                    widest.set(side, Math.max(widest.get(side) ?? 0, own - halfWidths[i]));
                }
                continue;
            }
            const { row, far, other } = nearestRow(track, position.getX(q), position.getZ(q), i);
            // The rows stand 4 m apart, so the nearest one may lie 2 m along: less than 0.2 m at the distances here.
            assert.ok(own <= other + 0.2, `${slug} ${i * spacing} m: the verge ends ${own.toFixed(1)} m from its road and ${other.toFixed(1)} from another`);
            const gap = Math.min(Math.abs(row - i), count - Math.abs(row - i));
            assert.ok(gap < 6 || far > halfWidths[row] || position.getY(q) < ys[row] - 0.2, `${slug} ${i * spacing} m: grass on the road at ${row * spacing} m`);
            const full = halfWidths[i] + 13;
            clipped += own < full - 0.01 && Math.abs(own - other) < 0.2 ? 1 : 0;
        }
        assert.equal(widest.size > 0, group.userData.crossings.length > 0, `${slug}: rows at a bridge`);
        assert.ok([...widest.values()].every((metres) => metres > 12.9), `${slug}: the verge at the bridge ends ${Math.min(...widest.values()).toFixed(1)} m out`);
        if (clipped > 0 && !lowPower) {
            told.push(`${slug} ${clipped}`);
        }
    }
    return `vertices held back: ${told.join(', ')}`;
});

check('the verge runs to the wall the barrier stands on; before it only the bend\'s own radius ends it, or another part of the lap', () => {
    const short = new Map();
    let tight = 0;
    for (const { slug, track, group, lowPower } of builds) {
        if (lowPower) {
            continue;
        }
        const verge = group.children.find((child) => child.material === group.userData.surfaces.grass);
        const { aLateral, aAlong } = verge.geometry.attributes;
        const { count, spacing, curvature, halfWidths, xs, zs, nx, nz } = track;
        const reach = new Float32Array(count * 2);
        for (let q = 0; q < aLateral.count; q++) {
            const right = q >= aLateral.count / 2;
            const k = (Math.round(aAlong.getX(q) / spacing) % count) * 2 + (right ? 1 : 0);
            reach[k] = Math.max(reach[k], right ? aLateral.getX(q) : -aLateral.getX(q));
        }
        reach.forEach((own, k) => {
            const i = k >> 1;
            const side = k & 1 ? 1 : -1;
            const wall = (side > 0 ? track.wallRight : track.wallLeft)[i];
            const radius = curvature[i] * side > 0 ? 0.8 / Math.abs(curvature[i]) : Infinity;
            tight += radius < wall ? 1 : 0;
            if (own < Math.min(wall, radius) - 0.01 && Math.abs(nearestRow(track, xs[i] + nx[i] * side * own, zs[i] + nz[i] * side * own, i).other - own) > 0.2) {
                short.set(`${slug} ${i * spacing} ${side > 0 ? 'R' : 'L'}`, `${(own - halfWidths[i]).toFixed(1)} of ${(wall - halfWidths[i]).toFixed(1)} m`);
            }
        });
    }
    assert.equal(short.size, 0, `the verge stops short of the wall: ${[...short].map(([where, metres]) => `${where} ${metres}`).join(', ')}`);
    return `the bend's own radius ends it before the wall on ${tight} row sides`;
});

check('Monaco\'s hairpin: nothing of the verge over the road from 960 to 1,020 m', () => {
    for (const { slug, track, group } of builds) {
        if (slug !== 'monaco') {
            continue;
        }
        const verge = group.children.find((child) => child.material === group.userData.surfaces.grass);
        const caster = new THREE.Raycaster();
        const up = new THREE.Vector3(0, 1, 0);
        verge.material.side = THREE.DoubleSide;
        for (let metre = 925; metre <= 1040; metre += 5) {
            const i = Math.round(metre / track.spacing);
            for (let lateral = -track.halfWidths[i]; lateral <= track.halfWidths[i]; lateral += 1) {
                const from = new THREE.Vector3(track.xs[i] + track.nx[i] * lateral, track.ys[i] - lateral * track.bankSlope[i] + 0.3, track.zs[i] + track.nz[i] * lateral);
                caster.set(from, up);
                assert.equal(caster.intersectObject(verge).length, 0, `the verge hangs over ${metre} m, ${lateral.toFixed(1)} m off the middle`);
            }
        }
        verge.material.side = THREE.FrontSide;
    }
});

check('a street circuit\'s verge is short, Monaco\'s too, but for the side of the pits', () => {
    for (const { slug, circuit, track, group } of builds) {
        const verge = group.children.find((child) => child.material === group.userData.surfaces.grass);
        const { position, aLateral, aHalfWidth } = verge.geometry.attributes;
        assert.equal(position.count, (track.count + 1) * 2 * 4, `${slug}: stations`);
        for (let q = 0; circuit.streetWalls === true && q < position.count; q++) {
            if (q < position.count / 2 !== track.pitLane.sign < 0) {
                const beyond = Math.abs(aLateral.getX(q)) - aHalfWidth.getX(q);
                assert.ok(beyond <= 4.05 + 1e-4, `${slug}: the short verge ends ${beyond.toFixed(2)} m out`);
            }
        }
    }
});

delete globalThis.document;
console.log(`Houses, stands and the verge: ${checks} checks passed.`);
