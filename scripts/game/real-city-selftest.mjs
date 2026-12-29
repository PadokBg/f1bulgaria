/**
 * The real city and the real grandstands without a browser: who gets them,
 * what they may not change, their budget, and that every run builds the same.
 *
 *   node scripts/game/real-city-selftest.mjs [slug,...]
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
const { CIRCUITS, circuitFor, realCityFor, realStandsFor } = await import(`${game}/circuits.js`);
const { trackMeshPhases } = await import(`${game}/mesh.js`);
const { cityTasks } = await import(`${game}/realCity.js`);
const { TOWNS } = await import(`${game}/cityKits.js`);
const { standTasks } = await import(`${game}/realStands.js`);
const { LAYERS, pictureMotion } = await import(`${game}/cityMaterial.js`);
const { STANDS, standSections } = await import(`${game}/cityPlaces.js`);
const { cityShade } = await import(`${game}/cityShade.js`);
const { hasPatch } = await import(`${game}/materialPatch.js`);

let passed = 0;
function check(name, run) {
    run();
    passed++;
    console.log(`ok - ${name}`);
}

const high = { lowPower: false, visualsV2: true, quality: { csmQuality: 'high', shadows: 'high' } };
const slugs = (process.argv[2] ?? 'monaco,marina_bay,baku,vegas,jeddah,miami').split(',');
const street = JSON.parse(readFileSync(new URL('../../public/game-textures/city/street.json', import.meta.url), 'utf8'));
const streetBytes = readFileSync(new URL('../../public/game-textures/city/street.bin', import.meta.url));

check('only the desktop\'s High, Ultra and a learnt Auto with visuals v2, and only where a kit is named and on', () => {
    const city = circuitFor('monaco');
    assert.equal(realCityFor(city, high)?.kit, 'monaco');
    assert.equal(realCityFor(city, { ...high, quality: { ...high.quality, csmQuality: 'ultra' } })?.kit, 'monaco');
    for (const other of [
        { ...high, lowPower: true },
        { ...high, visualsV2: false },
        { ...high, quality: { ...high.quality, adaptive: true } },
        { ...high, quality: { ...high.quality, adaptive: true }, qualityMemory: { known: true, stage: 1 } },
        { ...high, quality: { ...high.quality, csmQuality: 'medium' } },
        { ...high, quality: { ...high.quality, shadows: 'off' } },
        { ...high, quality: { ...high.quality, postFx: false } },
    ]) {
        assert.equal(realCityFor(city, other), null);
        assert.equal(realStandsFor(other), false);
    }
    assert.equal(realCityFor(circuitFor('zandvoort'), high), null);
    assert.equal(realStandsFor(high), true);
    const learnt = { ...high, quality: { ...high.quality, adaptive: true, csmQuality: 'auto' }, qualityMemory: { known: true, stage: 0 } };
    assert.equal(realCityFor(city, learnt)?.kit, 'monaco');
    assert.equal(realStandsFor(learnt), true);
    assert.equal(realCityFor({ realCity: { ...city.realCity, off: true } }, high), null);
});

check('the picture\'s speed: the lens\'s own, none at rest, a cut keeps what was', () => {
    const motion = pictureMotion();
    const camera = new THREE.PerspectiveCamera();
    const at = (x, turn) => {
        camera.position.set(x, 2, 0);
        camera.rotation.set(0, turn, 0);
        camera.updateMatrixWorld(true);
        motion.update(1 / 60, camera);
    };
    at(0, 0);
    at(1, 0);
    assert.ok(Math.abs(motion.move.x - 60) < 1e-3);
    at(500, 0);
    assert.ok(Math.abs(motion.move.x - 60) < 1e-3, 'a cut says nothing about speed');
    at(500, 0);
    assert.ok(motion.move.length() < 1e-6, 'the frame after a cut starts afresh');
    at(500, 0.01);
    at(500, 0.02);
    for (let i = 0; i < 60; i++) {
        at(500, 0.02 + i * 0.01);
    }
    assert.ok(Math.abs(motion.turn.y - 0.6) < 0.02);
});

function sceneOf(slug) {
    const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
    const circuit = circuitFor(slug);
    const track = prepareTrack(data, circuit);
    const phases = trackMeshPhases(track, circuit, { ...high, maxAniso: 4, landmarks: data.landmarks });
    let step;
    do {
        step = phases.next();
    } while (!step.done);

    return { trackGroup: step.value, track, circuit };
}

function run(work) {
    let step;
    do {
        step = work.next();
    } while (!step.done);

    return step.value;
}

function digest(group) {
    const hash = createHash('sha1');
    for (const { geometry } of group.children) {
        for (const { array } of [...Object.values(geometry.attributes), geometry.index]) {
            for (const value of array) {
                assert.ok(Number.isFinite(value), 'every number is one');
            }
            hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
        }
        // One normal of no length is a black hole that the bloom spreads over the whole frame (23.12.2026).
        const { normal } = geometry.attributes;
        for (let i = 0; i < normal.count; i++) {
            assert.ok(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) > 0.5, 'every normal has a length');
        }
    }

    return hash.digest('hex');
}

const blank = { c: new Uint8ClampedArray(4096 * 256 * 4).fill(128), m: new Uint8ClampedArray(4096 * 256 * 4).fill(60), l: new Uint8ClampedArray(2048 * 128 * 4).fill(90) };
const cityFiles = () => ({
    read: (name) => blank[name],
    street: { data: streetBytes.buffer.slice(streetBytes.byteOffset, streetBytes.byteOffset + streetBytes.length), index: street, image: { width: 4, height: 4 } },
});

for (const slug of slugs) {
    const { trackGroup, track, circuit } = sceneOf(slug);
    const boxes = trackGroup.children.filter((mesh) => mesh.userData.sight?.tops);
    const before = trackGroup.children.length;
    const build = () => run(cityTasks({ trackGroup, track, circuit, settings: circuit.realCity, files: cityFiles(), maxAniso: 4 }));
    const group = build();
    const first = digest(group);
    const { stats } = group.userData;

    check(`${slug}: no house stands higher than the box it replaces`, () => {
        assert.ok(stats.over <= 0.001, `${stats.over} m over it`);
        if (circuit.realCity?.halls) {
            assert.ok(stats.halls > 0, 'long low blocks are halls');
            assert.ok(stats.houses + stats.halls >= stats.outlines, 'none is left out');
        } else {
            assert.ok(stats.halls === 0 && stats.houses > stats.outlines, 'long blocks are streets of houses');
        }
    });
    check(`${slug}: the budget (${JSON.stringify(stats)}, ${group.children.length} draws)`, () => {
        // Down a long straight nearly the whole lap is in view: the graphics card's milliseconds decide, this only stops a city that grows by mistake.
        assert.ok(stats.triangles < 380000);
        assert.ok(group.children.length <= 25);
    });
    check(`${slug}: the boxes stay for the TV director, unseen`, () => {
        for (const box of boxes) {
            assert.equal(box.visible, false);
            assert.ok(box.userData.sight.rings.length > 0);
        }
    });
    if (TOWNS[slug]) {
        check(`${slug}: the town keeps its distance from the lap`, () => {
            assert.ok(group.userData.town.length > 50);
            for (const { ring } of group.userData.town) {
                for (const [x, z] of ring) {
                    for (let i = 0; i < track.count; i += 2) {
                        assert.ok(Math.hypot(track.xs[i] - x, track.zs[i] - z) > TOWNS[slug].from - 25);
                    }
                }
            }
        });
    }
    check(`${slug}: gone after dispose, and a second build is the first again`, () => {
        for (const box of boxes) {
            box.visible = true;
        }
        group.removeFromParent();
        const again = build();
        assert.equal(digest(again), first);
        trackGroup.userData.dispose();
        assert.equal(trackGroup.children.length, before);
        for (const surface of [trackGroup.userData.surfaces.terrain, trackGroup.userData.surfaces.grass]) {
            assert.equal(hasPatch(surface, 'city-ground'), false, 'the land is what it was');
        }
    });
    check(`${slug}: ${standSections(track).length} sections of street stands, clear of road, houses and water`, () => {
        const sections = standSections(track);
        assert.ok(STANDS[slug] ? sections.length > 5 : sections.length === 0);
        const rings = boxes.flatMap((box) => box.userData.sight.rings);
        const { sampler } = trackGroup.userData;
        for (const { ring, row } of sections) {
            const [a, b, c, d] = ring;
            for (let u = 0; u <= 1; u += 0.125) {
                for (let v = 0; v <= 1; v += 0.25) {
                    const x = a[0] + (b[0] - a[0]) * u + (d[0] - a[0]) * v + (c[0] - b[0] - d[0] + a[0]) * u * v;
                    const z = a[1] + (b[1] - a[1]) * u + (d[1] - a[1]) * v + (c[1] - b[1] - d[1] + a[1]) * u * v;
                    let gap = Infinity;
                    for (let i = 0; i < track.count; i++) {
                        gap = Math.min(gap, Math.hypot(track.xs[i] - x, track.zs[i] - z) - track.halfWidths[i]);
                    }
                    assert.ok(gap > 7, `row ${row}: ${gap.toFixed(1)} m from the asphalt`);
                    assert.ok(!rings.some((house) => house.reduce((odd, [px, pz], j) => {
                        const [qx, qz] = house[(j + 1) % house.length];

                        return pz > z !== qz > z && x < ((qx - px) * (z - pz)) / (qz - pz) + px ? !odd : odd;
                    }, false)), `row ${row}: in a house`);
                    assert.ok(circuit.landmark?.waterY === undefined || sampler.drawnHeightAt(x, z) > circuit.landmark.waterY + 0.5, `row ${row}: in the water`);
                }
            }
        }
    });
}

{
    const { trackGroup, track, circuit } = sceneOf('albert_park');
    const parts = [];
    const group = run(cityTasks({
        trackGroup, track, circuit, settings: { kit: 'bayside', land: false }, files: cityFiles(), maxAniso: 4,
        upload: (texture) => {
            parts.push({ texture, layers: [...texture.layerUpdates], smaller: texture.generateMipmaps });
            texture.clearLayerUpdates();
        },
    }));
    check('to the graphics card a few layers a task, every layer once, all into one picture', () => {
        for (const texture of new Set(parts.map((part) => part.texture))) {
            const own = parts.filter((part) => part.texture === texture);
            assert.deepEqual(own.flatMap((part) => part.layers), Array.from({ length: LAYERS }, (_, k) => k));
            assert.ok(own.every((part) => part.layers.length <= 12));
            // three keys a picture by this flag among others: a part that changes it lands in another one.
            assert.ok(own.every((part) => part.smaller === true));
        }
        assert.equal(new Set(parts.map((part) => part.texture)).size, 2);
    });
    check('houses alone (`land: false`): the land, the fence and the yards stay as they are', () => {
        assert.equal(group.userData.stats.plots, 0);
        assert.equal(hasPatch(trackGroup.userData.surfaces.terrain, 'city-ground'), false);
        assert.equal(hasPatch(trackGroup.userData.surfaces.grass, 'city-ground'), false);
    });
    trackGroup.userData.dispose();
}

check('a straight front stands on the corners of its own outline, bends nowhere inwards, and is built: Monaco 32 alone', () => {
    const named = Object.entries(CIRCUITS).filter(([, { realCity }]) => realCity?.straight);
    assert.deepEqual(named.map(([slug, { realCity }]) => [slug, Object.keys(realCity.straight)]), [['monaco', ['32']]]);
    const { trackGroup, track, circuit } = sceneOf('monaco');
    const { rings } = trackGroup.children.find((mesh) => mesh.userData.sight?.tops).userData.sight;
    const plan = circuit.realCity.straight[32];
    const corners = new Set(rings[32].map(String));
    assert.ok(plan.length < rings[32].length && plan.every((corner) => corners.has(String(corner))), 'corners of the map\'s house 32');
    const turns = plan.map(([ax, az], j) => {
        const [[bx, bz], [cx, cz]] = [plan[(j + 1) % plan.length], plan[(j + 2) % plan.length]];

        return Math.sign((bx - ax) * (cz - bz) - (bz - az) * (cx - bx));
    });
    assert.equal(new Set(turns).size, 1, 'no step in it');
    const wallsAt = (settings, [x, z]) => {
        const group = run(cityTasks({ trackGroup, track, circuit, settings, files: cityFiles(), maxAniso: 4 }));
        const found = group.children.filter(({ name }) => name === 'real-city').some(({ geometry: { attributes: { position } } }) => {
            for (let v = 0; v < position.count; v++) {
                if (Math.hypot(position.getX(v) - x, position.getZ(v) - z) < 0.05) {
                    return true;
                }
            }

            return false;
        });
        trackGroup.userData.dispose();

        return found;
    };
    const step = rings[32].find((corner) => !plan.map(String).includes(String(corner)));
    assert.equal(wallsAt({ kit: 'monaco' }, step), true, 'the map\'s own step');
    assert.equal(wallsAt(circuit.realCity, step), false, 'gone from the city');
});

check('the shade of a house: away from the sun, as long as it is high, none on its sunny side', () => {
    const track = { count: 1, xs: [0], zs: [0] };
    const sun = new THREE.Vector3(1, 1, 0).normalize();
    const { uniforms } = run(cityShade({ track, sun, houses: [{ ring: [[-10, -10], [10, -10], [10, 10], [-10, 10]], foot: 0, top: 20 }] }));
    const { data, width } = uniforms.tCityShade.value.image;
    const { x: x0, y: z0, z: kx, w: kz } = uniforms.uCityShadeAt.value;
    const up = (x, z) => {
        const value = data[Math.floor((z - z0) * kz * width) * width + Math.floor((x - x0) * kx * width)];

        return value === 0 ? null : uniforms.uCityShadeUp.value.x + (value / 255) * uniforms.uCityShadeUp.value.y;
    };
    assert.equal(up(14, 0), null);
    assert.ok(Math.abs(up(-15, 0) - 15) < 0.5, `${up(-15, 0)}`);
    assert.ok(Math.abs(up(-28, 0) - 2) < 0.5);
    assert.equal(up(-34, 0), null);
    assert.equal(up(-15, 14), null);
});

check('zandvoort: grey seats on every stand (standSeats), and on no other circuit one colour for all', () => {
    assert.deepEqual(Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].standSeats !== undefined), ['zandvoort']);
    const { trackGroup, track, circuit } = sceneOf('zandvoort');
    const redSeats = (look) => {
        const group = run(standTasks({ trackGroup, track, circuit: look, files: { index: street, street: { width: 4, height: 4 }, crowd: { width: 4, height: 4 } } }));
        const red = group.children.reduce((sum, { geometry: { attributes: { color } } }) => {
            let count = 0;
            for (let v = 0; v < color.count; v++) {
                count += color.getX(v) > 2 * color.getY(v) ? 1 : 0;
            }

            return sum + count;
        }, 0);
        trackGroup.userData.dispose();

        return red;
    };
    assert.ok(redSeats({ ...circuit, standSeats: undefined }) > 0, 'by its own number a stand may have red ones');
    assert.equal(redSeats(circuit), 0);
});

{
    const { trackGroup, track, circuit } = sceneOf('monza');
    const before = trackGroup.children.length;
    const files = () => ({ index: street, street: { width: 4, height: 4 }, crowd: { width: 4, height: 4 } });
    const group = run(standTasks({ trackGroup, track, circuit, files: files() }));
    const first = digest(group);
    check(`monza: grandstands (${JSON.stringify(group.userData.stats)}, ${group.children.length} draws)`, () => {
        assert.ok(group.userData.stats.stands > 20);
        assert.ok(group.userData.stats.triangles < 30000);
        const hidden = [];
        trackGroup.traverse((node) => {
            if (node.userData.plainStands) {
                hidden.push(node.visible);
            }
        });
        assert.ok(hidden.length > 0 && hidden.every((visible) => visible === false));
    });
    check('monza: a second build is the first again, and nothing is left', () => {
        group.removeFromParent();
        assert.equal(digest(run(standTasks({ trackGroup, track, circuit, files: files() }))), first);
        trackGroup.userData.dispose();
        assert.equal(trackGroup.children.length, before);
    });
    check('monza: the crowd gives up light in flight only where nothing blurs the picture, and in nothing else', () => {
        const patches = (bare) => {
            const built = run(standTasks({ trackGroup, track, circuit, files: files(), bare }));
            const looks = [...new Set(built.children.map(({ material }) => material))].map(({ userData }) => userData.patches.find(({ name }) => name.startsWith('real-stands')));
            trackGroup.userData.dispose();

            return Object.fromEntries(looks.map(({ name, fragmentHead, vertexHead, vertexMain, replace }) => [name, { fragmentHead, vertexHead, vertexMain, replace }]));
        };
        const [plain, bare] = [patches(undefined), patches(0.8)];
        assert.doesNotMatch(JSON.stringify(plain), /standFlight|standLit/);
        assert.deepEqual(bare['real-stands'], plain['real-stands'], 'seats, roofs and boards stay');
        const [map, light] = ['map_fragment', 'lights_fragment_end'].map((chunk) => [plain, bare].map((set) => set['real-stands-people'].replace.find(([name]) => name === chunk)[1]));
        assert.match(bare['real-stands-people'].fragmentHead, /float standFlight;/);
        assert.match(map[1], /standFlight = 0\.95 \* smoothstep\(/);
        assert.ok(light[1].startsWith(light[0]), 'today\'s light first');
        const [, gives, over] = light[1].match(/standFlight \* ([\d.]+) \* \( 1\.0 - ([\d.]+) \/ max\(/).map(Number);
        // As the screen gets it, before the curve: nothing dark gets darker, a crowd in full sun comes within a flash step (0.1) of the wire and the seats.
        const shown = (light) => light * (1 - gives * (1 - (over * 0.8) / Math.max(over * 0.8, light)));
        assert.equal(shown(0.08), 0.08);
        assert.ok(shown(0.36) > 0.15 && shown(0.36) < 0.27, `${shown(0.36)}`);
    });
}

console.log(`real-city-selftest: ${passed} passed`);
