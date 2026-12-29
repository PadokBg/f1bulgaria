/**
 * The real city (the city trial, 23.12.2026): streets of single houses in
 * place of mesh.js's boxes, on the desktop's High and Ultra, on the circuits
 * whose data names a kit (circuits.js `realCity`). A lazy chunk: no other tier
 * and no other circuit fetches a byte of it.
 *
 *   - The outlines of the map stay, and so does the height each one has today:
 *     no house stands higher than the box it replaces, many a little lower.
 *   - An outline longer than two houses is cut across its length into houses of
 *     10 to 25 m, each with a front, a colour, floors and eaves of its own.
 *     Beside the road the eaves of neighbours differ by hands, further away by
 *     floors: what jumps against the sky near the car would beat.
 *   - Fronts are one quad each; bays, floors and rooms are the shader's work
 *     (cityMaterial.js). Cornices, long balconies, roofs and what stands on
 *     them are geometry in the same material: a few draws, in stretches of the
 *     lap.
 *   - The boxes stay in the scene, unseen: the TV director reads their outlines
 *     (tvDirector.js SIGHT).
 *
 * Deterministic (hashNoise); visual only: the simulation reads none of it.
 */

import * as THREE from 'three';
import { sunDirectionFor } from './atmosphere.js';
import { fillTown } from './cityFill.js';
import { CityBuilder, SURFACE } from './cityForms.js';
import { coverTexture, patchBands, patchGutter, patchLand } from './cityGround.js';
import { KITS, MOLES, SEAS, TOWNS } from './cityKits.js';
import { FLAMES, QUAYS, standSections } from './cityPlaces.js';
import { buildHall, isHall } from './cityHalls.js';
import { cityMaterial, kitTextures, LAYER_SIZE, PER_FAMILY, pictureMotion } from './cityMaterial.js';
import { cityShade } from './cityShade.js';
import { dressRoof, dressStreet, StreetBuilder, streetMaterial, streetShapes } from './cityStreet.js';
import { fillYards, flameTower, moorYachts } from './cityYard.js';
import { hashNoise } from './decor.js';
import { outlineSpan } from './facades.js';

const ROOT = '/game-textures/city';

/** Metres of the lap in one draw, and the most of them: a long lap takes longer ones. */
const STRETCH = 850;
const STRETCHES = 5;

/** Metres of a cell of the town behind the map's houses: one draw each. */
const TOWN_CELL = 1500;

/** Paint of the street fence's tubes (decor.js buildFencePoles), and galvanised steel. */
const POSTS = Object.freeze({ today: 0x3a3e46, steel: 0x7d8286 });

/** Beside the road the cornice steps by a floor after this many metres of houses: 1.25 times a second at 90 m/s, not oftener. */
const STEP = 36;

/** Milliseconds of building after which the page gets its turn (the houses do not depend on it). */
const TASK = 12;

/**
 * @param {string} kit
 * @param {boolean} night  With the light behind the windows
 * @returns {Promise<{images: Record<string, ImageBitmap>, street: {data: ArrayBuffer, index: object, image: ImageBitmap}}>} Rejects when a file is missing: the boxes stay then.
 */
export async function loadCity(kit, night) {
    const read = async (name) => {
        const response = await fetch(`${ROOT}/${KITS[kit].pictures ?? kit}-${name}.webp`);
        if (!response.ok) {
            throw new Error(`realCity: ${kit}-${name}.webp answered ${response.status}`);
        }

        return createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    };
    const names = night ? ['c', 'm', 'l'] : ['c', 'm'];
    const get = async (file, how) => {
        const response = await fetch(`${ROOT}/${file}`);
        if (!response.ok) {
            throw new Error(`realCity: ${file} answered ${response.status}`);
        }

        return response[how]();
    };
    const [data, index, street, ...images] = await Promise.all([
        get('street.bin', 'arrayBuffer'),
        get('street.json', 'json'),
        get('street.webp', 'blob').then((blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })),
        ...names.map(read),
    ]);

    return { images: Object.fromEntries(names.map((name, i) => [name, images[i]])), street: { data, index, image: street } };
}

/** The bytes of a picture, a row of layers at a time (a texture array takes no picture). */
function rowReader(images) {
    const canvases = {};
    for (const [name, image] of Object.entries(images)) {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = (LAYER_SIZE * image.width) / (PER_FAMILY * LAYER_SIZE);
        canvases[name] = canvas.getContext('2d', { willReadFrequently: true });
    }

    return {
        read(name, row) {
            const context = canvases[name];
            if (!context) {
                return null;
            }
            const { width, height } = context.canvas;
            context.drawImage(images[name], 0, row * height, width, height, 0, 0, width, height);

            return context.getImageData(0, 0, width, height).data;
        },
        close() {
            for (const [name, image] of Object.entries(images)) {
                image.close?.();
                canvases[name].canvas.width = 0;
            }
        },
    };
}

/** Layers of a texture array that go to the graphics card in one task: whole, one array took 75 to 170 ms. */
const UPLOAD = 12;

/**
 * three uploads the layers it is told of (DataArrayTexture.layerUpdates) and
 * works out the smaller levels after each part, a cheap task of the card.
 * `generateMipmaps` must not change in between: three finds a picture by a key
 * that holds it (WebGLTextures, getTextureCacheKey), so the parts after a
 * change went into another picture and the fronts came out black.
 *
 * @param {THREE.DataArrayTexture} texture
 * @param {(texture: THREE.Texture) => void} upload
 * @returns {Generator<void, void>}
 */
function* uploadInParts(texture, upload) {
    const { depth } = texture.image;
    for (let from = 0; from < depth; from += UPLOAD) {
        for (let layer = from; layer < Math.min(depth, from + UPLOAD); layer++) {
            texture.addLayerUpdate(layer);
        }
        texture.needsUpdate = true;
        upload(texture);
        yield;
    }
}

/**
 * Builds the city into the track's group, a task at a time.
 *
 * @param {object} options
 * @param {THREE.Group} options.trackGroup  mesh.js buildTrackMeshes
 * @param {import('./track.js').Track} options.track
 * @param {import('./circuits.js').CircuitStyle} options.circuit
 * @param {{kit: string, land?: boolean, halls?: string}} options.settings  circuits.js realCity; land false: houses alone, the land and what stands on it stay as they are; halls: what long low outlines are made of (cityHalls.js), left out: streets of houses
 * @param {{images?: object, read?: Function}} options.files  loadCity; read: the bytes themselves (a selftest)
 * @param {number} [options.maxAniso]
 * @param {boolean} [options.flickerSafe]  The setting as it stands; later changes come through trackGroup.userData.setCityFlickerSafe
 * @param {((texture: THREE.Texture) => void)|null} [options.upload]  renderer.initTexture
 * @returns {Generator<void, THREE.Group>}
 */
export function* cityTasks({ trackGroup, track, circuit, settings, files, maxAniso = 4, flickerSafe = false, upload = null }) {
    const kit = KITS[settings.kit];
    const land = settings.land !== false;
    const boxes = trackGroup.children.filter((mesh) => mesh.userData.sight?.tops);
    const night = circuit.atmosphere?.night === true;
    const rows = files.read ? { read: files.read, close() {} } : rowReader(files.images);
    const textures = yield* kitTextures(rows.read, Math.min(8, maxAniso), kit);
    rows.close();
    yield;
    // 95 MB with their mip levels: to the graphics card in tasks of their own, not in the first picture's.
    if (upload) {
        yield* uploadInParts(textures.colour, upload);
        yield* uploadInParts(textures.mask, upload);
    }

    const { sampler } = trackGroup.userData;
    const stretches = Math.min(STRETCHES, Math.max(1, Math.round((track.count * track.spacing) / STRETCH)));
    const builders = new Map();
    const shapes = streetShapes(files.street.data, files.street.index);
    const streets = new Map();
    const streetAt = (id) => {
        if (!streets.has(id)) {
            streets.set(id, new StreetBuilder(shapes));
        }

        return streets.get(id);
    };
    const stretchOf = (row) => Math.min(stretches - 1, Math.floor((row / track.count) * stretches));
    const builderAt = (row) => {
        const id = stretchOf(row);
        if (!builders.has(id)) {
            builders.set(id, new CityBuilder());
        }

        return builders.get(id);
    };
    const near = roadFinder(track);
    const mapped = boxes.flatMap((box) => box.userData.sight.rings);
    const city = { kit, land, sampler, near, night, blocked: outlineTest(mapped) };
    let outlines = 0;
    let houses = 0;
    let halls = 0;
    /** What throws shade. */
    const solids = [];
    const stand = (house, out, things) => {
        houses++;
        solids.push({ ring: house.ring, foot: house.street, top: house.eaves + house.rise * 0.5 });
        buildHouse(out, things, house, city);
    };
    /** How far the highest house stands over the box it replaces, metres: never. */
    let over = -Infinity;
    let began = performance.now();
    for (const box of boxes) {
        const { rings, tops } = box.userData.sight;
        for (let r = 0; r < rings.length; r++) {
            const outline = settings.straight?.[r] ?? rings[r];
            const hall = settings.halls ? hallOf(outline, tops[r], sampler, near, settings.halls) : null;
            if (hall) {
                const { eaves, rise } = buildHall(builderAt(hall.row), hall, (x, z) => sampler.drawnHeightAt(x, z));
                halls++;
                over = Math.max(over, eaves + rise - tops[r]);
                solids.push({ ring: hall.ring, foot: hall.street, top: eaves + rise * 0.5 });
                outlines++;
                continue;
            }
            for (const house of housesOf(outline, tops[r], kit, sampler, near)) {
                over = Math.max(over, house.eaves + house.rise - tops[r]);
                stand(house, builderAt(house.row), streetAt(stretchOf(house.row)));
            }
            outlines++;
            if (performance.now() - began > TASK) {
                yield;
                began = performance.now();
            }
        }
    }
    yield;
    if (land) {
        pitBack(trackGroup, track, city, (row) => builderAt(row));
    }
    // The town behind the map's houses, in square cells of its own.
    const fill = TOWNS[track.slug];
    const town = fill ? yield* fillTown({ fill, track, sampler, rings: mapped, near }) : [];
    began = performance.now();
    for (const { ring, top } of town) {
        const id = 1000 + Math.floor(ring[0][0] / TOWN_CELL) * 100 + Math.floor(ring[0][1] / TOWN_CELL);
        if (!builders.has(id)) {
            builders.set(id, new CityBuilder());
        }
        for (const house of housesOf(ring, top, kit, sampler, near)) {
            stand(house, builders.get(id), streetAt(id));
        }
        if (performance.now() - began > TASK) {
            yield;
            began = performance.now();
        }
    }
    yield;

    // The free land between them, the harbour, the landmarks.
    const inTown = outlineTest(town.map((house) => house.ring));
    const blocked = (x, z) => city.blocked(x, z) || inTown(x, z);
    const place = (row) => ({ out: builderAt(row), things: streetAt(stretchOf(row)) });
    const level = circuit.landmark?.waterY ?? null;
    const plots = !land ? 0 : yield* fillYards({ track, sampler, near, blocked, at: place, taken: standSections(track).map((stand) => stand.ring), water: level, night, yards: kit.yards });
    yield;
    const yachts = !land ? 0 : moorYachts({ track, sampler, near, at: place, quays: QUAYS[track.slug] ?? [], level, night });
    for (const [k, flame] of (FLAMES[track.slug] ?? []).entries()) {
        const id = 1000 + Math.floor(flame.at[0] / TOWN_CELL) * 100 + Math.floor(flame.at[1] / TOWN_CELL);
        if (!builders.has(id)) {
            builders.set(id, new CityBuilder());
        }
        flameTower(builders.get(id), flame.at, sampler.heightAt(...flame.at) - 4, { ...flame, family: kit.families.findIndex(({ name }) => name === 'glass-blue'), floor: 3.8, seed: 311 + k * 17 });
    }
    yield;

    const motion = pictureMotion();
    const shade = night ? null : yield* cityShade({ track, sun: sunDirectionFor(circuit), houses: solids });
    yield;
    const material = cityMaterial(textures, kit, motion, night, shade);
    const things = streetMaterial(files.street.image, Math.min(8, maxAniso), { night, shade });
    const group = new THREE.Group();
    group.name = 'real-city';
    for (const id of [...builders.keys()].sort((a, b) => a - b)) {
        const mesh = new THREE.Mesh(builders.get(id).build(), material);
        mesh.name = 'real-city';
        mesh.receiveShadow = true;
        group.add(mesh);
        yield;
    }
    for (const id of [...streets.keys()].sort((a, b) => a - b)) {
        const geometry = streets.get(id).build();
        if (geometry !== null) {
            const mesh = new THREE.Mesh(geometry, things);
            mesh.name = 'real-city-street';
            mesh.receiveShadow = true;
            group.add(mesh);
        }
        yield;
    }
    group.userData.stats = { outlines, town: town.length, houses, halls, plots, yachts, over, triangles: group.children.reduce((sum, mesh) => sum + mesh.geometry.index.count / 3, 0) };

    group.userData.town = town;
    const { surfaces } = trackGroup.userData;
    yield;
    const cover = !land ? null : yield* coverTexture(sampler, [...mapped, ...town.map((house) => house.ring)], track.landmarks?.trees ?? [], { night, sea: SEAS[track.slug], quay: MOLES[track.slug], town: fill?.paved ? fill.area : undefined }, track);
    yield;
    const unpatch = !land ? [] : [patchLand(surfaces.terrain, textures.colour, cover, kit.light.land, { night, shade, bounce: kit.light.bounce, street: circuit.streetWalls === true })];
    // Between walls the strip beside the asphalt is a gutter; a circuit with verges keeps its grass.
    if (land && circuit.streetWalls === true) {
        unpatch.push(patchGutter(surfaces.grass, textures.colour, kit.light.land, shade));
    }
    const bands = new Set();
    trackGroup.traverse((child) => {
        if (land && child.isMesh && child.parent?.name === 'scenery' && child.material.isMeshStandardMaterial) {
            bands.add(child.material);
        }
    });
    for (const lit of bands) {
        unpatch.push(patchBands(lit, textures.colour, shade, kit.light.bounce));
    }
    if (land && !night) {
        lightPosts(trackGroup);
    }

    trackGroup.add(group);
    for (const box of boxes) {
        box.visible = false;
    }
    const { dispose, update } = trackGroup.userData;
    material.userData.setFlickerSafe(flickerSafe);
    trackGroup.userData.setCityFlickerSafe = material.userData.setFlickerSafe;
    trackGroup.userData.update = (dt, camera, windTime) => {
        update?.(dt, camera, windTime);
        motion.update(dt, camera);
    };
    trackGroup.userData.dispose = () => {
        for (const undo of unpatch) {
            undo();
        }
        cover?.texture.dispose();
        cover?.away.dispose();
        shade?.dispose();
        for (const mesh of group.children) {
            mesh.geometry.dispose();
        }
        material.dispose();
        things.map.dispose();
        files.street.image?.close?.();
        things.dispose();
        for (const texture of [textures.colour, textures.mask, textures.strip]) {
            texture.dispose();
        }
        group.removeFromParent();
        dispose?.();
    };

    return group;
}

/** The street fence's tubes: before a pale wall their paint of today would count as black bars. */
function lightPosts(trackGroup) {
    trackGroup.traverse((child) => {
        if (child.isInstancedMesh && child.geometry.type === 'CylinderGeometry' && child.material.color?.getHex() === POSTS.today) {
            child.material.color.setHex(POSTS.steel);
        }
    });
}

// ── From an outline to its houses ───────────────────────────────────────

/** The lap's nearest row and its distance: (x, z) → [row, metres]. */
function roadFinder({ xs, zs, count }) {
    const COARSE = 16;
    const away = (i, x, z) => (xs[i] - x) ** 2 + (zs[i] - z) ** 2;

    return (x, z) => {
        let rough = Infinity;
        for (let i = 0; i < count; i += COARSE) {
            rough = Math.min(rough, away(i, x, z));
        }
        // No row lies further from its neighbour on the rough list than this.
        const reach = (Math.sqrt(rough) + 2 * COARSE * 4) ** 2;
        let best = Infinity;
        let row = 0;
        for (let i = 0; i < count; i += COARSE) {
            if (away(i, x, z) > reach) {
                continue;
            }
            for (let k = i - COARSE / 2; k <= i + COARSE / 2; k += 2) {
                const at = (k + count) % count;
                const d = away(at, x, z);
                if (d < best) {
                    best = d;
                    row = at;
                }
            }
        }

        return [row, Math.sqrt(best)];
    };
}

const pick = (list, seed) => list[Math.min(list.length - 1, Math.floor(hashNoise(seed) * list.length))];

/** A family by its share, among those that stand this high (floors over the ground floor). */
function familyOf(families, floors, seed) {
    const fits = (f) => floors >= f.floors[0] && floors <= f.floors[1];
    const some = families.some((f) => f.share > 0 && fits(f));
    const weights = families.map((f) => (!some || fits(f) ? f.share : 0));
    let left = hashNoise(seed) * weights.reduce((a, b) => a + b, 0);
    let last = 0;
    for (let f = 0; f < weights.length; f++) {
        if (weights[f] > 0) {
            last = f;
            left -= weights[f];
            if (left < 0) {
                break;
            }
        }
    }

    return last;
}

/**
 * One outline as its houses.
 *
 * @param {Array<[number, number]>} outline
 * @param {number} top  Its roof today, metres in the world
 * @returns {object[]}  ring (its area positive, [x, z]), sides (which side lies against which neighbour), street, eaves, rise,
 *                      floor, crown, family, tint, accent, seed, row, far, before and after (the neighbours)
 */
function housesOf(outline, top, kit, sampler, near) {
    const ring = tidy(outline);
    if (ring.length < 3) {
        return [];
    }
    const seed = Math.abs(Math.round(ring[0][0] * 7.3) + Math.round(ring[0][1] * 13.1)) % 9973;
    // Along its longest side.
    let axis = [1, 0];
    let longest = 0;
    ring.forEach(([ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];
        const len = Math.hypot(bx - ax, bz - az);
        if (len > longest) {
            longest = len;
            axis = [(bx - ax) / len, (bz - az) / len];
        }
    });
    const along = ([x, z]) => x * axis[0] + z * axis[1];
    const from = Math.min(...ring.map(along));
    const to = Math.max(...ring.map(along));
    const [, depth] = outlineSpan(ring);
    const height = top - sampler.heightAt(...middle(ring));
    const tall = height > 30;
    const floorsOf = (metres) => Math.round((metres - 5) / 3.3);
    // Towers and office blocks are wider than town houses.
    const wide = tall ? 34 : 12 + hashNoise(seed + 3) * 8;
    const parts = to - from > wide * 1.7 && longest > 14 ? Math.max(2, Math.round((to - from) / wide)) : 1;
    const cuts = [from - 1];
    for (let k = 1; k < parts; k++) {
        cuts.push(from + ((to - from) * (k + (hashNoise(seed + k * 11) - 0.5) * 0.45)) / parts);
    }
    cuts.push(to + 1);

    // One floor height for the outline: beside the road the floors of its houses run on into one another.
    const share = familyOf(kit.families, floorsOf(height), seed + 5);
    const floor = kit.families[share].floor * (0.96 + hashNoise(seed + 6) * 0.1);
    // There a balustrade beside a plain eave would be a step against the sky: only cornices of about one height.
    const alike = kit.families.map((f) => (Math.abs(crownOf(f) - crownOf(kit.families[share])) < 0.45 ? f : { ...f, share: 0 }));
    const deepest = Math.max(...alike.filter((f) => f.share > 0).map(crownOf), crownOf(kit.families[share]));
    const houses = [];
    const group = Math.max(1, Math.ceil(STEP / ((to - from) / parts)));
    const phase = Math.floor(hashNoise(seed + 8) * 2);
    for (let k = 0; k < parts; k++) {
        const { points, sides } = slab(ring, along, cuts[k], cuts[k + 1]);
        if (points.length < 3 || outlineSpan(points)[2] < 12) {
            continue;
        }
        const s = seed + 17 * (k + 1);
        const [row] = near(...middle(points));
        const middles = points.map((p, j) => {
            const q = points[(j + 1) % points.length];

            return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        });
        const reach = middles.map((p) => near(...p)[1]);
        const edge = Math.min(...reach, ...points.map((p) => near(...p)[1]));
        const own = edge > 30 || parts === 1;
        const family = !own && hashNoise(s + 1) < 0.5 ? share : familyOf(own ? kit.families : alike, floorsOf(height), s + 2);
        const rule = kit.families[family];
        const crown = crownOf(rule);
        // Beside the road only the cornices differ, and hang from one line with the floors; further away whole floors.
        const jump = edge > 30 ? 6 : edge > 17 ? 1 : 0;
        // Every second group of them a whole floor lower: the floors still hang from one line.
        const down = !own && height > 3.2 * floor + deepest && (Math.floor(k / group) + phase) % 2 === 1 ? floor : 0;
        const lower = own ? Math.min(jump * hashNoise(s + 4), Math.max(0, height - 7.5)) : deepest - crown + down;
        const tiled = rule.roof === 'tile' && points.length === 4 && height > 7;
        const rise = tiled ? Math.min(own ? 2.6 : Math.max(0.3, lower), 0.24 * Math.min(depth, (to - from) / parts)) : 0;
        const eaves = top - (own ? lower + rise : lower);
        houses.push({
            ring: points,
            sides,
            part: k,
            // The street: at the side that looks at the road.
            street: Math.min(sampler.drawnHeightAt(...middles[reach.indexOf(Math.min(...reach))]), eaves - 2.6),
            eaves,
            rise,
            floor: own ? rule.floor * (0.95 + hashNoise(s + 8) * 0.12) : floor,
            crown,
            family,
            tint: pick(rule.tints, s + 10),
            accent: 'ffffff',
            seed: s % 991,
            row,
            far: edge,
            tiled,
            axis,
        });
    }
    for (const house of houses) {
        house.before = houses.find((h) => h.part === house.part - 1) ?? null;
        house.after = houses.find((h) => h.part === house.part + 1) ?? null;
    }

    return houses;
}

/** The outline as one hall, or null: high, short or small ones are houses. */
function hallOf(outline, top, sampler, near, look) {
    const ring = tidy(outline);
    if (ring.length < 3) {
        return null;
    }
    const street = sampler.drawnHeightAt(...middle(ring));
    if (!isHall(ring, top - street) || top - street < 3) {
        return null;
    }
    const [row] = near(...middle(ring));
    const far = Math.min(...ring.map((p, j) => {
        const q = ring[(j + 1) % ring.length];

        return Math.min(near(...p)[1], near((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)[1]);
    }));

    return { ring, top, street, far, row, look, seed: Math.abs(Math.round(ring[0][0] * 7.3) + Math.round(ring[0][1] * 13.1)) % 9973 };
}

/** Metres of a front over its first floor: what the picture of the cornice shows under the roof. */
const crownOf = ({ cornice: [from, metres] }) => (1 - from) * metres;

function middle(ring) {
    let area = 0;
    let x = 0;
    let z = 0;
    ring.forEach(([ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];
        const cross = ax * bz - bx * az;
        area += cross;
        x += (ax + bx) * cross;
        z += (az + bz) * cross;
    });

    return Math.abs(area) < 1e-6 ? ring[0] : [x / (3 * area), z / (3 * area)];
}

/** The outline without doubled points, turned so that its area is positive. */
function tidy(outline) {
    const ring = outline.filter(([x, z], j) => {
        const [px, pz] = outline[(j + outline.length - 1) % outline.length];

        return Math.hypot(x - px, z - pz) > 0.3;
    });

    return ring.length > 2 && outlineSpan(ring)[2] < 0 ? ring.reverse() : ring;
}

/**
 * The part of an outline between two lines across its axis.
 *
 * @returns {{points: Array<[number, number]>, sides: number[]}} sides: for the side from each point on, -1 at the first line, 1 at the second, else 0
 */
function slab(ring, along, low, high) {
    const clip = (points, line, sign) => {
        const out = [];
        points.forEach((p, j) => {
            const q = points[(j + 1) % points.length];
            const a = (along(p) - line) * sign;
            const b = (along(q) - line) * sign;
            if (a >= 0) {
                out.push(p);
            }
            if (a >= 0 !== b >= 0) {
                const t = a / (a - b);
                out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
            }
        });

        return out;
    };
    const points = tidy(clip(clip(ring, low, 1), high, -1));
    const sides = points.map((p, j) => {
        const q = points[(j + 1) % points.length];
        for (const [line, side] of [[low, -1], [high, 1]]) {
            if (Math.abs(along(p) - line) < 0.02 && Math.abs(along(q) - line) < 0.02) {
                return side;
            }
        }

        return 0;
    });

    return { points, sides };
}

// ── One house ───────────────────────────────────────────────────────────

/** Whether a place lies in one of the map's houses. */
function outlineTest(rings) {
    const boxes = rings.map((ring) => [Math.min(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[1])), ring]);

    return (x, z) => boxes.some(([x0, x1, z0, z1, ring]) => x > x0 && x < x1 && z > z0 && z < z1 && ring.reduce((odd, [ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];

        return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !odd : odd;
    }, false));
}

/**
 * The back of the pit building, a blank wall ten metres high where the road
 * runs under it (Monaco's harbour): the same houses as opposite.
 */
function pitBack(trackGroup, track, { kit, sampler }, builderAt) {
    const record = trackGroup.children.find((child) => child.userData.sightRecords?.pitBuilding)?.userData.sightRecords.pitBuilding;
    if (!record) {
        return;
    }
    const [from, to, , offset, height, laneY] = record;
    const side = Math.sign(offset);
    const { xs, zs, nx, nz, count } = track;
    const at = (row) => {
        const i = ((row % count) + count) % count;

        return [xs[i] + nx[i] * (offset + side * 0.3), zs[i] + nz[i] * (offset + side * 0.3), laneY(row, i, offset) + height + 0.2];
    };
    const last = to < from ? to + count : to;
    // One height for the whole wall: its floors run through.
    let deepest = 0;
    for (let row = from; row <= last; row += 2) {
        const [x, z, top] = at(row);
        deepest = Math.max(deepest, top - sampler.drawnHeightAt(x, z));
    }
    const share = Math.round((deepest - 5) / 3.3);
    for (let row = from, k = 0; row < last; row += 4, k++) {
        const a = at(row);
        const b = at(Math.min(last, row + 4));
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const i = ((row % count) + count) % count;
        const n = [(b[1] - a[1]) / len, (a[0] - b[0]) / len];
        if (n[0] * nx[i] * side + n[1] * nz[i] * side < 0) {
            n[0] = -n[0];
            n[1] = -n[1];
        }
        const eaves = Math.min(a[2], b[2]);
        const foot = Math.min(sampler.drawnHeightAt(a[0], a[1]), sampler.drawnHeightAt(b[0], b[1]), eaves - 3);
        // Four pieces one house: one front, one plaster.
        const house = from + (k >> 2);
        const family = familyOf(kit.families, share, house * 3.7);
        const rule = kit.families[family];
        builderAt(i).front([a[0], a[1]], [b[0], b[1]], n, foot - 1, eaves, {
            width: len, high: deepest, floor: rule.floor, seed: (house * 7 + (k & 3)) % 991, tint: pick(rule.tints, house + 5), accent: 'ffffff', crown: crownOf(rule), kind: family,
        });
    }
}

/** Signs over the shops, without a word on them, and a line of light round the top of a tower: only where the road is far enough for them not to flash past. */
function neon(out, a, b, n, { seed, eaves, far, high, sign, crown, rule }) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const roll = (k) => hashNoise(seed * 1.9 + k);
    if (high > (rule?.from ?? 38) && hashNoise(Math.floor(seed / 97) + 0.5) < (rule?.crowns ?? 0.6)) {
        const colour = pick(rule?.colours ?? ['ffe0b0', 'bfe4ff', 'ffffff', 'd9b8ff'], Math.floor(eaves) + 0.3);
        out.bar(a, b, n, eaves - 1.5, eaves - 1.1, 0.16, { colour, light: 1.4 });
    }
    if (rule?.over > hashNoise(Math.floor(seed / 97) + 0.8) && far < 260) {
        // Over the shops from end to end: a line that runs beside the road.
        out.bar(a, b, n, sign - 0.08, sign + 0.2, 0.22, { colour: pick(rule.colours, Math.floor(sign) + crown), light: 1.2 });
    }
    if (far < 80 || far > 300 || len < 8 || roll(1) > (rule?.signs ?? 0.4)) {
        return;
    }
    const wide = 2.5 + roll(2) * Math.min(4.5, len * 0.3);
    const from = 1 + roll(3) * (len - wide - 2);
    const at = (u) => [a[0] + ((b[0] - a[0]) * u) / len, a[1] + ((b[1] - a[1]) * u) / len];
    const tall = 0.45 + roll(4) * 0.4;
    // A dark box, and the lit face within its rim.
    out.bar(at(from - 0.12), at(from + wide + 0.12), n, sign - 0.47 - tall, sign - 0.23, 0.16, { colour: '22242a', shade: 0.8 });
    out.bar(at(from), at(from + wide), n, sign - 0.35 - tall, sign - 0.35, 0.2, { colour: pick(['ff6a4a', 'ffc163', '7fd6ff', 'ffffff', '7cf0b8', 'ff8fc4'], seed + 0.7), light: 0.9 });
}

function buildHouse(out, things, house, { kit, land, sampler, near, night, blocked }) {
    const { ring, sides, street, eaves, floor, crown, family, tint, accent, seed, far } = house;
    const rule = kit.families[family];
    const high = eaves - street;
    const floors = Math.max(0, Math.floor((high - crown - rule.ground) / floor + 0.001));
    ring.forEach((a, j) => {
        const b = ring[(j + 1) % ring.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.4) {
            return;
        }
        const n = [(b[1] - a[1]) / len, (a[0] - b[0]) / len];
        const wall = { width: len, high, floor, seed: seed + j * 31, tint, accent, crown };
        if (sides[j] !== 0) {
            // Against a neighbour: only what stands over its roof is seen.
            const next = sides[j] < 0 ? house.before : house.after;
            const low = next ? next.eaves - 0.3 : street - 4;
            if (low < eaves) {
                // A tall one has windows there too.
                out.front(a, b, n, low, eaves, { ...wall, kind: eaves - low > 9 && len > 6 ? family : family + 8 });
            }

            return;
        }
        let foot = street;
        const steps = Math.ceil(len / 3);
        for (let t = 0; t <= steps; t++) {
            foot = Math.min(foot, sampler.drawnHeightAt(a[0] + ((b[0] - a[0]) * t) / steps, a[1] + ((b[1] - a[1]) * t) / steps));
        }
        out.front(a, b, n, foot - 0.8, eaves, { ...wall, kind: len < 2 ? family + 8 : family });
        if (len < 3) {
            return;
        }
        if (rule.ledge > 0 && far < 200) {
            const at = eaves - rule.ledgeAt;
            // Beside the road in the wall's own colour: a white line would blink with every nod of the camera.
            const trim = far < 34 ? tint : kit.trim;
            out.bar(a, b, n, at - 0.16, at, rule.ledge, { layer: SURFACE.white, colour: trim, shade: 0.95 });
            out.bar(a, b, n, at - 0.36, at - 0.16, rule.ledge * 0.5, { layer: SURFACE.white, colour: trim, shade: 0.8 });
        }
        if (night) {
            neon(out, a, b, n, { seed: seed + j * 7, eaves, far, high, sign: eaves - crown - floors * floor, crown, rule: kit.neon });
        }
        // Balconies along a whole floor pass the car as lines, not as beats.
        if (len > 6 && far < 170 && floors > 0 && (rule.run ?? 0) > hashNoise(seed * 3 + 1)) {
            const round = rule.run === 1;
            const glass = round && hashNoise(seed + 40) < 0.4;
            const look = round
                ? { colour: 'f2efe6', rail: glass ? '9fb2b8' : 'f2efe6', solid: !glass }
                : { colour: kit.trim, rail: null, solid: false };
            for (let k = 0; k < floors; k++) {
                // Every floor of a tower; else the first floor over the shops.
                if (round || k === floors - 1) {
                    out.balcony(a, b, n, eaves - crown - (k + 1) * floor, round ? 1.35 : 0.8, look);
                }
            }
            if (!round) {
                const edge = ([x, z]) => [x + n[0] * 0.76, z + n[1] * 0.76];
                things.strip(pick(['rail-scroll', 'rail-bars', 'rail-circles'], seed + 41), edge(a), edge(b), n, eaves - crown - floors * floor);
            }
        }
        if (land && len > 7 && far < 170) {
            for (const [x, y, z] of dressStreet(things, { a, b, n, seed: seed + j * 5, sampler, near, blocked, cafes: kit.cafes === true })) {
                if (night) {
                    out.face([[x - 0.3, y, z - 0.3], [x + 0.3, y, z - 0.3], [x + 0.3, y, z + 0.3], [x - 0.3, y, z + 0.3]], [0, -1, 0], { colour: 'ffe2b4', light: 6 });
                }
            }
        }
    });
    if (far < 230) {
        dressRoof(things, house, high > 32);
    }
    if (house.tiled) {
        out.hip(ring, eaves, house.rise, { colour: kit.tiles ?? 'ffffff', soffit: kit.trim });
    } else {
        out.flat(ring, sides, eaves, { colour: hashNoise(seed + 21) < 0.5 ? 'b9b4aa' : 'a59f96', wall: tint });
    }
}
