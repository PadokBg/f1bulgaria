/**
 * The real pits and the real grandstands on every circuit, without a browser:
 * who gets them, that they stand inside the plain ones' outlines and under
 * their tops (the television looks past those), their budget, and that every
 * run builds the same.
 *
 *   node scripts/game/real-pits-selftest.mjs [slug,...]
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

const context = new Proxy({}, {
    get: (own, key) => own[key] ?? (key === 'measureText'
        ? () => ({ width: 10 })
        : /ImageData$/.test(String(key))
            ? (a, b, w, h) => ({ data: new Uint8ClampedArray(4 * (w ?? a) * (h ?? b)) })
            : /^create/.test(String(key)) ? () => ({ addColorStop() {} }) : () => {}),
    set: (own, key, value) => {
        own[key] = value;

        return true;
    },
});
globalThis.document = { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => context }) };
globalThis.window ??= globalThis;

const game = '../../resources/js/game';
const { prepareTrack } = await import(`${game}/track.js`);
const { circuitFor, realStandsFor } = await import(`${game}/circuits.js`);
const { GRANDSTAND, grandstandRings, trackMeshPhases } = await import(`${game}/mesh.js`);
const { standHeight } = await import(`${game}/facades.js`);
const { standSections } = await import(`${game}/cityPlaces.js`);
const { standTasks } = await import(`${game}/realStands.js`);
const { pitTasks } = await import(`${game}/realPits.js`);
const { ITEMS, STRIPS } = await import(`${game}/realPitsCards.js`);

let passed = 0;
function check(name, run) {
    run();
    passed++;
    console.log(`ok - ${name}`);
}

const slugs = process.argv[2]?.split(',') ?? ['monza', 'spa', 'interlagos', 'silverstone', 'marina_bay', 'monaco', 'baku'];
const street = JSON.parse(readFileSync(new URL('../../public/game-textures/city/street.json', import.meta.url), 'utf8'));
const picture = () => ({ width: 4, height: 4 });

function run(tasks) {
    let step;
    do {
        step = tasks.next();
    } while (!step.done);

    return step.value;
}

function digest(group) {
    const hash = createHash('sha1');
    for (const { geometry } of group.children) {
        for (const { array } of [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])]) {
            hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
        }
    }

    return hash.digest('hex');
}

check('only the desktop\'s High, Ultra and a learnt Auto with visuals v2', () => {
    const high = { lowPower: false, visualsV2: true, quality: { csmQuality: 'high', shadows: 'high' } };
    assert.equal(realStandsFor(high), true);
    assert.equal(realStandsFor({ ...high, quality: { ...high.quality, csmQuality: 'ultra' } }), true);
    assert.equal(realStandsFor({ ...high, quality: { ...high.quality, adaptive: true, csmQuality: 'auto' }, qualityMemory: { known: true, stage: 0 } }), true);
    for (const other of [
        { ...high, lowPower: true },
        { ...high, visualsV2: false },
        { ...high, quality: { ...high.quality, adaptive: true } },
        { ...high, quality: { ...high.quality, adaptive: true }, qualityMemory: { known: true, stage: 1 } },
        { ...high, quality: { ...high.quality, csmQuality: 'medium' } },
        { ...high, quality: { ...high.quality, shadows: 'off' } },
        { ...high, quality: { ...high.quality, postFx: false } },
    ]) {
        assert.equal(realStandsFor(other), false);
    }
});

check('the picture\'s strips and things do not overlap', () => {
    const strips = Object.values(STRIPS).sort((a, b) => a[0] - b[0]);
    strips.forEach(([top, foot], k) => assert.ok(foot > top && foot <= 1 && (k === 0 || top > strips[k - 1][1])));
    for (const [name, [left, wide, high, from = 0]] of Object.entries(ITEMS)) {
        assert.ok(left >= 0 && left + wide <= STRIPS.items[2] && from + high <= STRIPS.items[3] + 1e-6, name);
    }
});

/** Whether (x, z) lies in the ring or up to `reach` metres beside it. */
function within(ring, x, z, reach) {
    let odd = false;
    let near = Infinity;
    ring.forEach(([ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) {
            odd = !odd;
        }
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
        near = Math.min(near, Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t));
    });

    return odd || near <= reach;
}

for (const slug of slugs) {
    const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
    const circuit = circuitFor(slug);
    const track = prepareTrack(data, circuit);
    const trackGroup = run(trackMeshPhases(track, circuit, { lowPower: false, visualsV2: true, quality: { csmQuality: 'high', shadows: 'high' }, landmarks: data.landmarks, maxAniso: 4 }));
    const before = trackGroup.children.length;
    const { sampler, pitRange } = trackGroup.userData;
    const at = (x, z, first = 0, last = track.count - 1) => {
        let best = [Infinity, 0];
        for (let row = first; row <= last; row++) {
            const i = (row + track.count) % track.count;
            const d = Math.hypot(track.xs[i] - x, track.zs[i] - z);
            best = d < best[0] ? [d, i] : best;
        }

        return best;
    };

    // The plain stands: outline and top.
    const plain = (track.landmarks?.grandstands ?? []).map((ring, r) => {
        const height = standHeight(ring, r);
        const [cx, cz] = [0, 1].map((k) => ring.reduce((sum, point) => sum + point[k], 0) / ring.length);

        return { ring, top: sampler.heightAt(cx, cz) - 0.4 + height + (height > 9 ? 0.4 : 0) };
    });
    for (const ring of grandstandRings(track, circuit, pitRange)) {
        const [cx, cz] = [0, 1].map((k) => ring.reduce((sum, point) => sum + point[k], 0) / ring.length);
        plain.push({ ring, top: track.ys[at(cx, cz)[1]] - 0.3 + GRANDSTAND.height + 0.6 });
    }
    const temporary = standSections(track);
    const build = () => run(standTasks({ trackGroup, track, circuit, files: { index: street, street: picture(), crowd: picture() } }));
    const stands = build();
    check(`${slug}: stands ${JSON.stringify(stands.userData.stats)}, ${stands.children.length} draws: inside the plain ones and under their tops`, () => {
        assert.ok(stands.userData.stats.triangles < 30000 && stands.children.length <= 14);
        for (const { geometry } of stands.children) {
            const { array } = geometry.attributes.position;
            for (let k = 0; k < array.length; k += 3) {
                const [x, y, z] = [array[k], array[k + 1], array[k + 2]];
                if (temporary.some(({ ring }) => within(ring, x, z, 3))) {
                    continue;
                }
                const over = plain.filter(({ ring }) => within(ring, x, z, 3));
                assert.ok(over.length > 0, `at ${x.toFixed(0)}, ${z.toFixed(0)}: outside every plain stand`);
                const top = Math.max(...over.map((stand) => stand.top));
                assert.ok(y <= top + 0.12, `at ${x.toFixed(0)}, ${z.toFixed(0)}: ${(y - top).toFixed(2)} m over the plain stand`);
            }
        }
    });

    let floors = 0;
    let worst = [0];
    for (const { geometry } of stands.children) {
        const { position: { array }, normal, uv } = geometry.attributes;
        for (let k = 0; k < normal.count; k += 4) {
            const v = uv.getY(k);
            if (normal.getY(k) < 0.999 || v < street.strips.step[0] - 1e-4 || v > street.strips.step[1] + 1e-4) {
                continue;
            }
            floors++;
            const [a, b, c] = [0, 1, 2].map((j) => [array[(k + j) * 3], array[(k + j) * 3 + 1], array[(k + j) * 3 + 2]]);
            const steps = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 3);
            for (let s = 0; s <= steps; s++) {
                for (const w of [0.2, 0.9]) {
                    const x = a[0] + ((b[0] - a[0]) * s) / steps + (c[0] - b[0]) * w;
                    const z = a[2] + ((b[2] - a[2]) * s) / steps + (c[2] - b[2]) * w;
                    const under = sampler.drawnHeightAt(x, z) - a[1];
                    worst = under > worst[0] ? [under, x, z] : worst;
                }
            }
        }
    }
    check(`${slug}: ${floors} rows, none under the land (${worst.map((n) => n.toFixed(2)).join(', ')})`, () => {
        assert.ok(floors > 0 || stands.userData.stats.stands === 0);
        assert.ok(worst[0] < 0.35, `${worst[0].toFixed(2)} m of land over a floor at ${worst.slice(1).map((n) => n.toFixed(0)).join(', ')}`);
    });

    const decor = trackGroup.children.find((child) => child.userData.sightRecords);
    const [from, to, front, back, height, laneY] = decor.userData.sightRecords.pitBuilding;
    const [wallFrom, wallTo, wallOffset] = decor.userData.sightRecords.pitWall;
    const dig = () => run(pitTasks({ trackGroup, track, circuit, picture: picture() }));
    const pits = dig();
    check(`${slug}: pits ${JSON.stringify(pits.userData.stats)}: inside the plain box, the pit wall's places behind the wall`, () => {
        assert.ok(pits.userData.stats.triangles < 14000 && pits.children.length === 2);
        const side = Math.sign(front);
        const { array } = pits.children[0].geometry.attributes.position;
        const [deep, wall] = [Math.abs(back), Math.abs(wallOffset)];
        let building = 0;
        for (let k = 0; k < array.length; k += 3) {
            const [x, y, z] = [array[k], array[k + 1], array[k + 2]];
            const [, i] = at(x, z, wallFrom - 2, wallTo + 2);
            const out = ((x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i]) * side;
            const row = i > track.count / 2 ? i - track.count : i;
            const up = y - laneY(row, i, front);
            const night = circuit.atmosphere?.night === true && up < 0.1;
            if (row <= wallFrom - 1 && row >= wallFrom - 3 && Math.abs(out - Math.abs(front) + 0.75) < 0.5) {
                // The speed board.
                assert.ok(up < 2.1);
                continue;
            }
            if (out < Math.abs(front) - 0.25 && !night) {
                assert.ok(out > wall - 0.1 && out < wall + 1.7 && row >= wallFrom - 1 && row <= wallTo + 1 && up < 3.2, `a place of the pit wall ${out.toFixed(2)} m out, ${up.toFixed(2)} m up`);
                continue;
            }
            building++;
            assert.ok(out < deep + 0.2 && row >= from - 1 && row <= to + 1, `${out.toFixed(2)} m out in row ${row}`);
            // Only machines, poles and flags on the rear half of the roof stand higher.
            assert.ok(up <= height + 0.1 || (out > deep - 4.6 && up < height + 5.2), `${up.toFixed(2)} m up, ${out.toFixed(2)} m out`);
        }
        assert.ok(building > 1000);
        const plainPits = [];
        decor.traverse((child) => {
            if (child.userData.plainPits) {
                plainPits.push(child);
            }
        });
        assert.ok(plainPits.length >= 9);
        for (const child of plainPits) {
            const { keep } = child.userData.plainPits;
            assert.equal(child.visible, keep !== undefined);
            if (keep !== undefined) {
                assert.ok(['monaco', 'interlagos'].includes(slug) && child.geometry.drawRange.start === keep && keep > 0);
            }
        }
    });
    check(`${slug}: a second build is the first again, and nothing is left`, () => {
        const first = [digest(stands), digest(pits)];
        stands.removeFromParent();
        pits.removeFromParent();
        assert.deepEqual([digest(build()), digest(dig())], first);
        trackGroup.userData.dispose();
        assert.equal(trackGroup.children.length, before);
    });
}

console.log(`real-pits-selftest: ${passed} passed`);
