/**
 * The real nature: photographed twigs, bark and ground in place of the drawn
 * ones, on a desktop's High and Ultra. It knows no circuit: what grows where,
 * how high, in which colours and on which ground is a circuit's line in
 * nature/<pack>.js (natureSession.js reads it and the pack's files, and asks
 * for the build). A lazy chunk: no phone fetches a byte of it.
 *
 *   - Trees stand where vegetation.js put them (`places`), beside the road as
 *     high as it made them; the wood is closed with new ones behind `fillFrom`
 *     metres. The old forest stays in the scene and casts the shadows it always
 *     cast: the shade on the road does not change. It is only no longer drawn.
 *   - Palms, hedges, thickets and beds stand where scenery.js and nearGround.js
 *     built them (plantPlaces.js); rows with an even beat are moved out of step.
 *   - Detail follows the distance from the road, fixed at the build: nothing
 *     changes along the lap. The guard's levels (FOLIAGE_GUARD, „Без мигащи
 *     ефекти“, rescue) hold for the new trees through the same tags.
 *   - One material draws all of it (naturePlants.js), any mix of kinds in one
 *     draw a stretch of the lap.
 *   - Low plants: under 0.6 m from 2 m behind the barrier, up to 1.2 m from
 *     8 m; higher ones only where trees may stand.
 *   - natureGround.js gives the land its photographed floor.
 *
 * A name that the pack does not have means nothing grows there, with one word
 * in the console. An exception takes back all that was done: today's drawn
 * plants stand again (natureTasks).
 *
 * Deterministic (hashNoise); visual only: the simulation reads none of it.
 */

import * as THREE from 'three';
import { hashNoise } from './decor.js';
import { hasPatch } from './materialPatch.js';
import { GRASS_TEXTURE_MEAN, vergeHeight } from './mesh.js';
import { landShares, patchDunes, patchGround, patchScenery, patchVerge, patchWalls, vergeColours } from './natureGround.js';
import { drawPlants, nearPlants, plantMaterial, quadSets, shapeTable } from './naturePlants.js';
import { outOfStep, plantPlaces, plantsAlong, showDrawnPlants } from './plantPlaces.js';
import { nightGroundCurve, nightGroundFade } from './terrain.js';

/** The tree heights vegetation.js draws (TREE_HEIGHT × scale × its jitter). */
const OLD_HEIGHT = { conifer: 10.4, deciduous: 8.9, shrub: 1.8 };

/** Metres of the lap in one draw; the far wood in square cells. */
const STRETCH = { trees: 640, low: 280, clump: 420, solid: 560, hedge: 420 };
const FAR_CELL = 700;

/** What stands in when a pack has no shape of a level. */
const INSTEAD = { road: ['near', 'mid'], near: ['road', 'mid'], mid: ['near', 'far'], far: ['card', 'mid'], card: ['far', 'mid'], low: ['clump', 'hedge'], clump: ['low'], hedge: ['card'], solid: [] };

/** The pictures of a pack that every circuit needs. */
const PLANT_MAPS = ['foliage', 'far'];

/**
 * Builds the nature into the track's group, a task at a time. When it throws, everything it did is undone first.
 *
 * @param {object} options
 * @param {THREE.Group} options.trackGroup  mesh.js buildTrackMeshes, with trackside.js's scenery in it
 * @param {import('./track.js').Track} options.track
 * @param {import('./circuits.js').CircuitStyle} options.circuit  With the line's look in it (natureSession.js)
 * @param {object} options.line              natureSession.js natureLine
 * @param {{plants: object, data: ArrayBuffer, images: Record<string, ImageBitmap>}} options.files
 * @param {number} [options.maxAniso]
 * @param {boolean} [options.ultra]
 * @returns {Generator<void, THREE.Group>}
 */
export function* natureTasks(options) {
    /** What was done to the scene, undone from the last to the first. */
    const undo = [];
    const takeBack = () => {
        for (const one of undo.splice(0).reverse()) {
            one();
        }
    };
    try {
        return yield* buildNature(options, undo, takeBack);
    } catch (error) {
        takeBack();
        throw error;
    }
}

function* buildNature({ trackGroup, track, circuit, line, files, maxAniso = 4, ultra = false }, undo, takeBack) {
    const { sampler, vegetation, surfaces, terrain } = trackGroup.userData;
    const { near, far, free: ownFree } = vegetation.places;
    const free = line.sea ? (x, z) => ownFree(x, z) && !isInside(line.sea, x, z) : ownFree;
    const scenery = trackGroup.getObjectByName('scenery');
    undo.push(() => showDrawnPlants(scenery, true));
    const disposables = [];
    const group = new THREE.Group();
    group.name = 'real-nature';
    undo.push(() => {
        for (const mesh of group.children) {
            mesh.dispose?.();
        }
        for (const resource of disposables) {
            resource.dispose();
        }
        for (const image of Object.values(files.images)) {
            image.close?.();
        }
        group.removeFromParent();
    });

    const { shapes } = files.plants;
    const table = shapeTable(files.plants, files.data);
    disposables.push(table.texture);
    const maps = {};
    for (const [key, image] of Object.entries(files.images)) {
        const map = new THREE.Texture(image);
        map.flipY = false; // every v of the wood counts from the picture's top
        map.colorSpace = key.endsWith('-n') ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        map.wrapS = map.wrapT = PLANT_MAPS.includes(key) ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        map.anisotropy = Math.min(8, maxAniso);
        map.needsUpdate = true;
        maps[key] = map;
        disposables.push(map);
    }
    const material = plantMaterial(maps, table.texture, line.less ? files.plants.atlas / 2 : files.plants.atlas, vegetation.uniforms, line);
    disposables.push(material);

    /** `kind/level` and `name/level` → numbers of `shapes` */
    const kinds = new Map();
    shapes.forEach((shape, n) => {
        for (const name of new Set([shape.kind, shape.name ?? shape.kind])) {
            const key = `${name}/${shape.level}`;
            kinds.set(key, [...(kinds.get(key) ?? []), n]);
        }
    });
    const missing = new Set();
    const shapesOf = (name, level) => {
        for (const one of [level, ...INSTEAD[level]]) {
            const list = kinds.get(`${name}/${one}`);
            if (list) {
                return list;
            }
        }
        missing.add(name);

        return null;
    };
    const tonight = nightGroundCurve(circuit, { visualsV2: true });
    // A line may light its land farther out than today's (`night.ground`): where floodlit sand runs to the horizon.
    const curve = tonight && { ...tonight, ...line.night?.ground };
    const street = circuit.streetWalls === true;
    const kit = {
        track, circuit, line, sampler, shapes, shapesOf, first: table.first, material, group, disposables, free, ultra,
        quads: quadSets(files.plants.levels),
        street,
        mayRise: heightRule(track, line),
        /** The plants' own part of the light at a place: away from the floodlit road the night takes them as it takes the drawn ones. */
        lightAt: curve ? (x, z, least = 0) => {
            const share = Math.max(least, nightGroundFade(sampler.edgeDistAt(x, z), curve));

            return (line.night?.tint ?? [1, 1, 1]).map((c) => c * share);
        } : null,
    };

    yield;
    const rows = rowPlaces(kit, scenery);
    const trees = yield* placeTrees(kit, near, far, rows.palm ?? []);
    yield;
    buildTrees(kit, trees);
    yield;
    const plants = yield* placeLow(kit, near, rows);
    if (missing.size > 0) {
        console.warn(`The real nature: the pack ${line.pack} has no ${[...missing].join(', ')}; nothing grows there.`);
    }
    yield;
    const cover = coverTexture(sampler, [...trees.near, ...trees.far], plants.low);
    disposables.push(cover.texture);
    yield;
    buildLow(kit, plants);
    yield;
    const { ground } = line;
    const surface = (name) => files.plants.ground[name];
    const mean = new THREE.Color(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(circuit.grassTint ?? 0xffffff));
    const verge = vergeColours(line, mean);
    if (ground.cover !== 'none') {
        const photos = { floor: maps[ground.wood], floorN: maps[`${ground.wood}-n`], meadow: maps[ground.open], meadowN: maps[`${ground.open}-n`] };
        undo.push(landShares(terrain.mesh.geometry, sampler, { night: curve, street, join: ground.join !== false }));
        undo.push(patchGround(surfaces.terrain, photos, { ...cover, sun: circuit.atmosphere }, { floor: surface(ground.wood), meadow: surface(ground.open) }, line, verge));
    }
    if (ground.cover === 'all') {
        const name = ground.verge ?? ground.open;
        undo.push(patchVerge(surfaces.grass, maps[name], surface(name), { verge, mown: line.mown, sheen: line.sheen, night: curve }, mean));
        // The map's houses carry the painted roof (facades.js), no other mesh does.
        const houses = trackGroup.children.filter((mesh) => mesh.isMesh && !Array.isArray(mesh.material) && hasPatch(mesh.material, 'facadeRoof'));
        undo.push(...houses.map((mesh) => patchWalls(mesh.material)));
        const painted = new Set((scenery?.children ?? []).map((mesh) => mesh.material).filter((one) => one.isMeshStandardMaterial));
        undo.push(...[...painted].map((one) => patchScenery(one, maps[ground.wood], surface(ground.wood))));
        sinkHouses(houses, line.sink);
    }
    undo.push(dimKerbs(surfaces.kerb, line.kerb));
    const dunes = line.rows.dune && surface(line.rows.dune.ground) ? (scenery?.userData.plants ?? []).filter(({ kind, count }) => kind === 'dune' && count > 0) : [];
    if (dunes.length > 0) {
        group.add(...patchDunes(dunes, maps[line.rows.dune.ground], surface(line.rows.dune.ground), verge, disposables));
    }

    trackGroup.add(group);
    undo.push(hideDrawnForest(vegetation.group));
    group.userData.stats = { near: trees.near.length, far: trees.far.length, low: plants.low.length, solid: plants.solid.length, hedge: plants.hedge.length };

    const small = group.children.filter((mesh) => ['nature-low', 'nature-clump', 'nature-solid'].includes(mesh.name));
    const { dispose, update } = trackGroup.userData;
    trackGroup.userData.update = (dt, camera, windTime) => {
        update?.(dt, camera, windTime);
        nearPlants(small, camera);
    };
    trackGroup.userData.dispose = () => {
        takeBack();
        dispose?.();
    };
    undo.push(() => {
        trackGroup.userData.update = update;
        trackGroup.userData.dispose = dispose;
    });

    return group;
}

/**
 * The drawn forest keeps casting (the shadow maps go through onBeforeShadow)
 * and keeps its instance counts, which the flicker guard and the TV director
 * read; only the camera's own pass finds nothing to draw.
 *
 * @param {THREE.Group} group vegetation.js
 * @returns {() => void} Draws it again
 */
function hideDrawnForest(group) {
    const again = [];
    for (const mesh of group.children) {
        if (mesh.name === 'forest-billboards' || mesh.name === 'verge-tufts') {
            mesh.visible = false;
            again.push(() => {
                mesh.visible = true;
            });
        } else if (mesh.isInstancedMesh && /^(forest-|verge-bushes)/.test(mesh.name)) {
            let count = 0;
            const { onBeforeRender, onAfterRender } = mesh;
            mesh.onBeforeRender = () => {
                count = mesh.count;
                mesh.count = 0;
            };
            mesh.onAfterRender = () => {
                mesh.count = count;
            };
            again.push(() => Object.assign(mesh, { onBeforeRender, onAfterRender }));
        }
    }

    return () => again.forEach((one) => one());
}

/** Whether a place lies in an outline of [x, z]. */
function isInside(outline, x, z) {
    let inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [ax, az] = outline[i];
        const [bx, bz] = outline[j];
        if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) {
            inside = !inside;
        }
    }

    return inside;
}

/** Kerbs and their run-off in the photographs' light. */
function dimKerbs(kerb, share) {
    const colours = [kerb ?? []].flat().map(({ color }) => [color, color.clone()]);
    for (const [colour] of colours) {
        colour.multiplyScalar(share);
    }

    return () => colours.forEach(([colour, own]) => colour.copy(own));
}

/**
 * Small houses of the map that stand in a bank, cut through by the land: under it with them.
 *
 * @param {THREE.Mesh[]} houses
 * @param {number[][]} places  x, z, metres round it
 */
function sinkHouses(houses, places) {
    for (const mesh of houses) {
        const { position } = mesh.geometry.attributes;
        for (const [x, z, radius] of places) {
            for (let i = 0; i < position.count; i++) {
                if (Math.hypot(position.getX(i) - x, position.getZ(i) - z) < radius) {
                    position.setY(i, position.getY(i) - 40);
                    position.needsUpdate = true;
                }
            }
        }
    }
}

// ── Where things stand ───────────────────────────────────────────────────

/** Value noise on a kept lattice: asked half a million times a build, terrain.js noise2 hashes anew each time. */
const LATTICE = 256;
let lattice = null;
function noise2(x, z) {
    lattice ??= Float32Array.from({ length: LATTICE * LATTICE }, (_, n) => hashNoise(n * 1.37 + 0.5));
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx);
    const x0 = ix & (LATTICE - 1);
    const x1 = (ix + 1) & (LATTICE - 1);
    const z0 = (iz & (LATTICE - 1)) * LATTICE;
    const z1 = ((iz + 1) & (LATTICE - 1)) * LATTICE;
    const a = lattice[z0 + x0] + (lattice[z0 + x1] - lattice[z0 + x0]) * sx;
    const b = lattice[z1 + x0] + (lattice[z1 + x1] - lattice[z1 + x0]) * sx;

    return a + (b - a) * fz * fz * (3 - 2 * fz);
}

/** A seeded run of numbers in 0..1 (mulberry32). */
function dice(seed) {
    let a = seed | 0;

    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => {
    const t = Math.max(0, Math.min(1, (v - a) / (b - a)));

    return t * t * (3 - 2 * t);
};

/** Where a kind of tree stands in patches: islands some `stand` metres wide, 0..1. `n`: its place in the line, so that each kind has islands of its own. */
const patchAt = ({ stand }, n, x, z) => smooth(0.5, 0.66, noise2(x / stand + 31 + n * 17.3, z / stand - 17 - n * 9.1) * 0.7 + noise2(x / 31, z / 31) * 0.3);

/** The first row of a wood: metres from the centreline. */
const FIRST_ROW = 70;

/** How a tint follows the single tree's warmth: needles go from blue to olive, leaves from green to yellow. */
const WARMTH = { needles: [0.35, 0.05, -0.4], leaves: [0.4, 0.08, -0.3] };

/** The bent pines lean away from the sea wind: about which way, radians. */
const BENT = 0.9;

/**
 * How high a NEW plant may stand at a place, metres: the line's `clear` stretches (a lake that must show, a stadium).
 *
 * @returns {null|((row: number, side: number, dist: number) => number)} null: as high as it likes, everywhere
 */
function heightRule(track, { clear }) {
    if (clear.length === 0) {
        return null;
    }
    const inside = (at, metre) => at === null || (at[0] <= at[1] ? metre >= at[0] && metre <= at[1] : metre >= at[0] || metre <= at[1]);

    return (row, side, dist) => clear.reduce((most, { at, side: on, within, tall }) => (
        dist <= within && (on === 'both' || (on === 'right') === side > 0) && inside(at, row * track.spacing) ? Math.min(most, tall) : most
    ), Infinity);
}

/**
 * The line's trees that the pack has, and who stands at a place.
 *
 * Shares are of all places: patches and first rows change who stands where, never how many there are (the weights are
 * brought back to the shares over the places themselves). A line with `odds` (the trial's Spa) is read as it stands:
 * [everywhere, more in its patches, more in the first row], the kind without odds takes the rest, `top` the last of all.
 *
 * @returns {(p: object, first: boolean) => object} The line's record of a tree
 */
function treeChooser({ line, shapesOf }, places) {
    const all = line.trees.map((tree, n) => ({ ...tree, n })).filter(({ kind }) => shapesOf(kind, 'mid') !== null);
    if (all.length === 0) {
        throw new Error(`realNature: the pack ${line.pack} has none of the line's trees`);
    }
    const roll = (p) => hashNoise(p.seed * 5.3 + 1.7);
    if (all.some(({ odds }) => odds)) {
        const top = all.filter((tree) => tree.top);
        const walk = all.filter((tree) => tree.odds && !tree.top);
        const rest = all.find((tree) => !tree.odds) ?? all[0];

        return (p, first) => {
            const r = roll(p);
            const last = top.find(({ odds }) => r > 1 - odds[0]);
            if (last) {
                return last;
            }
            let sum = 0;
            for (const tree of walk) {
                const [always, more, edge] = tree.odds;
                sum += always + (more ? more * patchAt(tree, tree.n, p.x, p.z) : 0) + (first ? edge : 0);
                if (r < sum) {
                    return tree;
                }
            }

            return rest;
        };
    }
    const amount = all.map(() => 1);
    const weights = new Float64Array(all.length);
    const patches = (p) => all.map((tree) => (tree.stand ? 0.1 + 2.6 * patchAt(tree, tree.n, p.x, p.z) : 1));
    const weigh = (p, first, patch) => {
        let sum = 0;
        all.forEach(({ share, edge = 0, from = 0 }, k) => {
            weights[k] = p.dist < from ? 0 : amount[k] * share * patch[k] + (first ? edge * 100 : 0);
            sum += weights[k];
        });

        return sum;
    };
    const known = places.map((p) => patches(p));
    for (let round = 0; round < 8; round++) {
        const got = all.map(() => 0);
        places.forEach((p, i) => {
            const sum = weigh(p, p.dist < FIRST_ROW, known[i]);
            weights.forEach((w, k) => {
                got[k] += sum > 0 ? w / sum : 0;
            });
        });
        all.forEach(({ share }, k) => {
            amount[k] = Math.max(0.05, Math.min(20, amount[k] * (got[k] > 0 ? (share / 100) * (places.length / got[k]) : 1)));
        });
    }
    // Where every kind asks for more distance: the one that asks for the least.
    const nearest = all.reduce((best, tree) => ((tree.from ?? 0) < (best.from ?? 0) ? tree : best));

    return (p, first) => {
        let r = roll(p) * weigh(p, first, patches(p));
        for (let k = 0; k < all.length; k++) {
            r -= weights[k];
            if (r < 0 && weights[k] > 0) {
                return all[k];
            }
        }

        return nearest;
    };
}

/** Linear multipliers on the photographed leaves: the kind, the single tree, a slow drift over the wood, autumn. */
function treeTint({ line, lightAt }, tree, shape, { x, z, seed }, closed) {
    const drift = noise2(x / 140 - 9, z / 140 + 4) - 0.5;
    const warm = hashNoise(seed * 1.31) - 0.5 + drift;
    // Beside the road no tree is paler than its row: it would beat against the next.
    const own = (1 + (hashNoise(seed * 3.07) - 0.5) * 0.5) * (1 + drift * 0.4);
    const light = closed ? Math.min(1, own) : own;
    const evergreen = line.evergreen.includes(shape.kind);
    const base = (tree.tint ?? [1, 1, 1]).map((c) => c * (closed ? line.beside.tone : 1));
    const warmth = evergreen ? WARMTH.needles : WARMTH.leaves;
    let color = [light * (base[0] + warm * warmth[0]), light * (base[1] + warm * warmth[1]), light * (base[2] + warm * warmth[2])];
    const { turning, leaf } = line;
    const turns = turning && !closed && (turning.kinds ? turning.kinds.some((kind) => kind === shape.kind || kind === shape.name) : !evergreen);
    const turned = turns ? hashNoise(seed * 9.7) : 1;
    if (turns && turned < turning.share) {
        // `strong`: the share of the later tints, all together or from which on each of them.
        const later = turning.tints.length - 1;
        const steps = Array.isArray(turning.strong) ? turning.strong : Array.from({ length: later }, (_, k) => (turning.strong * (later - k)) / later);
        const tint = turning.tints[steps.filter((step) => turned <= step).length];
        color = turning.whole ? tint.map((c) => light * c) : color.map((c, k) => c * tint[k]);
    }
    // Palms have lamps of their own at night: `night.trees` is the least light of a tree.
    for (const more of [shape.tint, leaf, lightAt?.(x, z, line.night?.trees)]) {
        if (more) {
            color = color.map((c, k) => c * more[k]);
        }
    }

    return color;
}

/** Whether a place lies at least `least` metres from every part of the lap. */
function farFromRoad({ xs, zs, count, spacing }, least) {
    const CELL = 44;
    const cells = new Map();
    const key = (cx, cz) => cx * 65536 + cz;
    for (let i = 0; i < count; i += Math.max(1, Math.round(8 / spacing))) {
        const id = key(Math.floor(xs[i] / CELL), Math.floor(zs[i] / CELL));
        const rows = cells.get(id);
        if (rows) {
            rows.push(i);
        } else {
            cells.set(id, [i]);
        }
    }

    return (x, z) => {
        const cx = Math.floor(x / CELL);
        const cz = Math.floor(z / CELL);
        const wide = Math.ceil(least / CELL);
        for (let a = cx - wide; a <= cx + wide; a++) {
            for (let b = cz - wide; b <= cz + wide; b++) {
                for (const i of cells.get(key(a, b)) ?? []) {
                    if ((x - xs[i]) ** 2 + (z - zs[i]) ** 2 < least * least) {
                        return false;
                    }
                }
            }
        }

        return true;
    };
}

/** Banks steeper than this (metres up a metre) get a wood of their own; the drawn forest stops at them. */
const BANK = Object.freeze({ rise: 0.62, step: 8.8, reach: 330 });

/** The land's rise at a place, metres a metre. */
function riseAt(sampler, x, z) {
    const E = 7;

    return Math.hypot(sampler.heightAt(x + E, z) - sampler.heightAt(x - E, z), sampler.heightAt(x, z + E) - sampler.heightAt(x, z - E)) / (2 * E);
}

/** Places for trees on the steep banks round the lap, on a seeded grid: vegetation.js leaves them bare. */
function bankPlaces({ track, sampler }, free, clear) {
    const { xs, zs, count } = track;
    const { step, rise, reach } = BANK;
    const cells = new Set();
    for (let i = 0; i < count; i += 8) {
        for (let a = -Math.ceil(reach / 44); a <= reach / 44; a++) {
            for (let b = -Math.ceil(reach / 44); b <= reach / 44; b++) {
                cells.add((Math.floor(xs[i] / 44) + a) * 65536 + Math.floor(zs[i] / 44) + b);
            }
        }
    }
    const places = [];
    for (const cell of [...cells].sort((a, b) => a - b)) {
        const cz = ((cell % 65536) + 98304) % 65536 - 32768;
        const cx = (cell - cz) / 65536;
        // A cell without a steep corner holds nothing to look at closer.
        if (riseAt(sampler, cx * 44 + 11, cz * 44 + 11) < rise * 0.5 && riseAt(sampler, cx * 44 + 33, cz * 44 + 33) < rise * 0.5 && riseAt(sampler, cx * 44 + 11, cz * 44 + 33) < rise * 0.5 && riseAt(sampler, cx * 44 + 33, cz * 44 + 11) < rise * 0.5) {
            continue;
        }
        for (let n = 0; n < (44 / step) ** 2; n++) {
            const seed = hashNoise(cx * 12.9 + cz * 78.2 + n * 3.7) * 997;
            const x = cx * 44 + ((n % (44 / step)) + hashNoise(seed * 1.3)) * step;
            const z = cz * 44 + (Math.floor((n * step) / 44) + hashNoise(seed * 2.1)) * step;
            const steep = riseAt(sampler, x, z);
            // Seen from the road a steeper face is higher: it takes more trees a metre of the map.
            if (steep > rise && hashNoise(seed * 6.7) < 0.35 + steep * 0.45 && free(x, z) && clear(x, z)) {
                places.push({ x, z, seed, s: 0.62 + hashNoise(seed * 4.1) * 0.36, kind: 'conifer' });
            }
        }
    }

    return places;
}

/**
 * Places on a slope between two parts of the lap that the line names (`slopes`): `at` lap metres of the road above, `from`
 * and `to` metres out from its centreline, `keep` metres from every other part. They stand in clumps some `clump` metres
 * wide, each of one of the `kinds` ([name, how bright]), with grass between: a mixture was one grey in a swung camera.
 * `most`: up to a metre under that road.
 */
function slopePlaces({ track, sampler, line }, free) {
    const STEP = 4.5;
    const places = [];
    for (const { at, side, from, to, keep, clump, kinds } of line.slopes) {
        for (let metre = at[0]; metre < at[1]; metre += STEP) {
            for (let out = from; out < to; out += STEP) {
                const seed = metre * 0.37 + out * 7.9;
                const row = Math.round((metre + (hashNoise(seed) - 0.5) * STEP) / track.spacing) % track.count;
                const dist = out + hashNoise(seed * 1.7) * STEP;
                const sign = side === 'right' ? 1 : -1;
                const x = track.xs[row] + track.nx[row] * sign * dist;
                const z = track.zs[row] + track.nz[row] * sign * dist;
                const most = track.ys[row] - 1 - sampler.heightAt(x, z);
                const { i, away } = nearestRow(track, x, z);
                const field = noise2(x / clump + 5, z / clump - 11);
                const other = Math.min(Math.abs(i - row), track.count - Math.abs(i - row)) > 25;
                if (Math.abs(field - 0.5) > 0.05 && most > 2.5 && away >= (other ? keep : from) && free(x, z)) {
                    places.push({ x, z, seed, s: 0.7 + hashNoise(seed * 4.1) * 0.3, kind: 'conifer', row, dist, of: kinds[field > 0.5 ? 0 : 1], most: Math.min(most, 6 + hashNoise(seed * 5.3) * 7) });
                }
            }
        }
    }

    return places;
}

/** New trees where a circuit has none in its file: by chance, no nearer than `from` metres to the lap, a drive's length apart. */
function plantedPlaces({ track, sampler, line, free, mayRise }, clear) {
    const { from = 95, count = 0, group: [together, wide] = [1, 0] } = line.plant ?? {};
    const places = [];
    const apart = (x, z) => places.every((p) => (p.x - x) ** 2 + (p.z - z) ** 2 > 81);
    /** A thicket reaches `wide` round its first tree, which keeps 6 m more than `from`. */
    const least = from - Math.max(0, wide - 6);
    /** The lap turns: beside another stretch than its own a tree may stand nearer than that, or in what the line keeps free (garages, a view, a full window). */
    const kept = (x, z) => {
        const { i, away } = nearestRow(track, x, z);

        return away < least || (mayRise?.(i, (x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i], away) ?? 3) < 3;
    };
    for (let n = 0; places.length < count && n < count * 12; n++) {
        const seed = 13.7 + n * 29.3;
        const row = Math.floor(hashNoise(seed) * track.count);
        const side = hashNoise(seed * 1.7) < 0.5 ? -1 : 1;
        const dist = from + 6 + hashNoise(seed * 2.3) ** 1.6 * 150;
        const x = track.xs[row] + track.nx[row] * side * dist;
        const z = track.zs[row] + track.nz[row] * side * dist;
        if (apart(x, z) && free(x, z) && clear(x, z) && !(mayRise?.(row, side, dist) < 3) && Math.abs(sampler.heightAt(x, z)) < 1e4 && !kept(x, z)) {
            places.push({ x, z, seed, s: 1, kind: 'deciduous', row, dist, t: hashNoise(seed * 4.3) });
            // A thicket: the others stand round the first, a step apart, all of them counted.
            for (let k = 1; k < together && places.length < count; k++) {
                const own = seed + k * 5.17;
                const angle = hashNoise(own) * Math.PI * 2;
                const away = wide * Math.sqrt(0.08 + 0.92 * hashNoise(own * 1.9));
                const [bx, bz] = [x + Math.cos(angle) * away, z + Math.sin(angle) * away];
                if (free(bx, bz) && clear(bx, bz) && !kept(bx, bz)) {
                    places.push({ x: bx, z: bz, seed: own, s: 1, kind: 'deciduous', row, dist: dist + (bx - x) * track.nx[row] * side + (bz - z) * track.nz[row] * side, t: hashNoise(own * 4.3) });
                }
            }
        }
    }

    return places;
}

function* placeTrees(kit, near, far, palms) {
    const { track, sampler, shapes, line, free, shapesOf, ultra, mayRise } = kit;
    const { detail, beside, stood, keepHeight, fill: [fillFar, fillNear], fillFrom, thick } = line;
    const treeScale = kit.circuit.look?.treeScale ?? 1;
    const clear = farFromRoad(track, fillFrom);
    const planted = plantedPlaces(kit, line.plant ? farFromRoad(track, line.plant.from) : clear);
    // Where single trees pass a bright sky one after the other (`thick`) the wood closes nearer to the road.
    const closer = thick.map((part) => ({ ...part, off: farFromRoad(track, part.from) }));
    const partOf = (p) => {
        const metre = p.row * track.spacing;
        const right = (p.x - track.xs[p.row]) * track.nx[p.row] + (p.z - track.zs[p.row]) * track.nz[p.row] > 0;

        return closer.find(({ at, side }) => metre >= at[0] && metre <= at[1] && (side === 'both' || (side === 'right') === right));
    };
    // Rows with an even beat step out of it; the shade stays where the drawn trees cast it.
    near = outOfStep(near, { track, full: line.full, free }).map((p) => (partOf(p)?.tall ? { ...p, tall: partOf(p).tall } : p));
    const choose = near.length + far.length + planted.length > 0 ? treeChooser(kit, [...near, ...far, ...planted]) : null;
    yield;
    const stand = (p, level, tree) => {
        const list = shapesOf(tree.kind, level).concat((tree.with ?? []).flatMap((name) => shapesOf(name, level) ?? []));
        let shape = list[Math.floor(hashNoise(p.seed * 7.7) * list.length)];
        if (tree.skirt && level === 'near' && hashNoise(p.seed * 2.3) < tree.skirt.share) {
            // At the wood's edge spruces keep their skirts, inside it they are bare below.
            shape = list[tree.skirt.trees[hashNoise(p.seed * 8.9) < tree.skirt.first ? 0 : 1]] ?? shape;
        }
        const today = OLD_HEIGHT[p.kind] * p.s * treeScale * (0.85 + hashNoise(p.seed * 3) * 0.4) * (p.tall ?? 1);
        let scale = today * tree.by;
        if (!tree.by) {
            const [low, high] = tree.height;
            const t = p.t ?? (stood ? Math.max(0, Math.min(1, (today - stood[0]) / (stood[2] - stood[0]))) : hashNoise(p.seed * 4.3));
            const height = mix(low, high, t);
            scale = (p.t === undefined && p.dist < keepHeight ? Math.max(0.9 * today, Math.min(1.1 * today, height)) : height) / shapes[shape].height;
        }
        const girth = scale * (0.86 + hashNoise(p.seed * 6.1) * 0.34);
        const closed = p.dist < beside.closed;
        const { turn } = shapes[shape];

        return {
            x: p.x,
            y: Math.min(sampler.heightAt(p.x, p.z), sampler.drawnHeightAt(p.x, p.z)) - 0.15,
            z: p.z,
            scale,
            girth,
            turn: turn === undefined ? hashNoise(p.seed) * Math.PI * 2 : BENT + (hashNoise(p.seed) - 0.5) * 2 * THREE.MathUtils.degToRad(turn),
            shape,
            color: treeTint(kit, tree, shapes[shape], p, closed),
            closed,
            guard: p.guard === true,
            rescue: p.rescue === true,
            row: p.row,
            level: shapes[shape].level,
            radius: shapes[shape].radius * girth,
        };
    };
    const levelAt = (dist) => (dist < beside.closed ? 'road' : dist < detail.near ? 'near' : 'mid');
    /** A tree that stood alone gets neighbours: the wood closes behind its first rows, never before them. */
    const fill = (p, count, level, list, from = fillFrom, off = clear) => {
        for (let e = 0; e < count; e++) {
            const seed = p.seed * 1.7 + 77.7 + e * 13.1;
            const angle = (e / count + hashNoise(seed * 1.9) * 0.2) * Math.PI * 2;
            const away = 5 + hashNoise(seed * 2.9) * (level === 'card' ? 13 : 8);
            const q = { ...p, x: p.x + Math.cos(angle) * away, z: p.z + Math.sin(angle) * away, seed, s: p.s * (0.76 + hashNoise(seed) * 0.38), dist: Math.max(p.dist, from) };
            if (free(q.x, q.z) && off(q.x, q.z) && !tooHigh(q)) {
                list.push(stand(q, level, choose(q, false)));
            }
        }
    };
    /** A new tree where the line keeps the view free. */
    const tooHigh = ({ x, z }) => {
        if (!mayRise) {
            return false;
        }
        const { i, away } = nearestRow(track, x, z);

        return mayRise(i, (x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i], away) < 3;
    };
    const { old } = line;
    const named = Object.fromEntries(Object.entries(old).map(([kind, name]) => [kind, line.trees.find((tree) => tree.kind === name)]));
    const nearTrees = near.map((p) => stand(p, levelAt(p.dist), named[p.kind] ?? choose(p, p.dist < FIRST_ROW)));
    const farTrees = [];
    for (const p of planted) {
        (p.dist < detail.far ? nearTrees : farTrees).push(stand(p, p.dist < detail.far ? levelAt(p.dist) : 'far', choose(p, false)));
    }
    yield;
    const more = (count) => Math.floor(count * (ultra ? 1.4 : 1));
    for (const [n, p] of far.entries()) {
        if (n % 1200 === 1199) {
            yield;
        }
        farTrees.push(stand(p, p.dist < detail.far ? 'far' : 'card', choose(p, false)));
        fill(p, more(fillFar), 'card', farTrees);
    }
    yield;
    for (const p of near) {
        const part = partOf(p);
        if (part && p.dist > part.from) {
            fill(p, more(part.fill), 'far', farTrees, part.from, part.off);
        } else if (p.dist > fillFrom) {
            fill(p, more(fillNear), 'far', farTrees);
        }
    }
    yield;
    // Broad-leaved more than elsewhere where the line says so: a slope carries what the forester could not plant.
    for (const p of choose && line.banks ? bankPlaces(kit, free, clear) : []) {
        const own = line.banks.kind && hashNoise(p.seed * 5.9) < line.banks.share ? line.trees.find((tree) => tree.kind === line.banks.kind) : null;
        if (!tooHigh(p)) {
            farTrees.push(stand(p, 'far', own ?? choose(p, false)));
        }
    }
    for (const p of choose ? slopePlaces(kit, free) : []) {
        const [kind, tone] = p.of;
        const tree = stand(p, 'far', line.trees.find((one) => one.kind === kind));
        // Young ones: from the road above only the valley is seen, never their tops.
        const share = Math.min(1, p.most / (tree.scale * shapes[tree.shape].height));
        farTrees.push({ ...tree, scale: tree.scale * share, girth: tree.girth * share, radius: tree.radius * share, color: tree.color.map((c) => c * tone) });
    }
    // The palms that scenery.js built, each as high as it was.
    const palm = line.rows.palm;
    for (const p of palm && shapesOf(palm.kind, 'near') ? palms : []) {
        const seed = p.x * 0.83 + p.z * 1.71;
        const dist = p.edge + track.halfWidths[p.row];
        const list = shapesOf(palm.kind, levelAt(dist));
        const shape = list[Math.floor(hashNoise(seed * 7.7) * list.length)];
        const scale = p.height / shapes[shape].height;
        const girth = scale * (0.9 + hashNoise(seed * 6.1) * 0.25);
        nearTrees.push({
            x: p.x, y: p.y - 0.1, z: p.z, scale, girth, shape, turn: hashNoise(seed) * Math.PI * 2,
            color: treeTint(kit, palm, shapes[shape], { x: p.x, z: p.z, seed }, dist < beside.closed),
            closed: dist < beside.closed, guard: false, rescue: false, row: p.row, level: shapes[shape].level, radius: shapes[shape].radius * girth,
        });
    }

    return { near: nearTrees, far: farTrees };
}

/** What scenery.js and nearGround.js planted and the line plays: kind → places, out of step with one another. */
function rowPlaces({ track, circuit, sampler, line }, scenery) {
    const asked = Object.keys(line.rows).filter((kind) => kind !== 'dune');
    const places = scenery && asked.length > 0 ? outOfStep(plantPlaces(scenery, { track, circuit, sampler }), { track, full: line.full }) : [];

    return Object.fromEntries(asked.map((kind) => [kind, places.filter((place) => place.kind === kind)]));
}

/** The middle of smooth(0.5, 0.66, …) over the noise of the dark fields: what makes a share of it. */
const DARK_MEAN = 0.3;

/**
 * The line's low plants as the sower reads them: per ground the names with the number up to which each is taken. A line
 * may write it itself (`low.grow`, the trial's Spa); otherwise it follows from the shares: grasses everywhere, bushes in
 * fields of their own, on steep ground, and singly.
 */
function sowing({ line, shapes, shapesOf }) {
    const { plants, grow } = line.low;
    if (grow) {
        return grow;
    }
    const there = plants.filter(({ name }) => name !== 'hedge' && shapesOf(name, 'low') !== null);
    const round = ({ name }) => shapes[shapesOf(name, 'clump')[0]].level === 'clump';
    const steps = (list) => {
        const all = list.reduce((sum, { share }) => sum + share, 0);
        let sum = 0;

        return list.map(({ name, share }) => ({ name, to: (sum += share / all) }));
    };
    const [grass, bushes] = [there.filter((one) => !round(one)), there.filter(round)];
    const woody = bushes.reduce((sum, { share }) => sum + share, 0) / Math.max(1, there.reduce((sum, { share }) => sum + share, 0));
    const open = steps(grass.length > 0 ? grass : bushes);

    return {
        open,
        rim: open,
        steep: bushes.length > 0 ? steps(bushes).map(({ name, to }) => ({ name, to: to * Math.min(0.55, woody * 2) })) : [],
        dark: { plants: steps(bushes), least: woody * 0.4, most: (woody * 0.6) / DARK_MEAN },
        single: [],
        house: [...steps(bushes).map(({ name, to }) => ({ name, to: to * 0.42 })), ...open.map(({ name, to }) => ({ name, to: 0.42 + to * 0.58 }))],
    };
}

/** The same for what stands between the trees: `under.mix`, or from the shares; stones and logs come after the plants. */
function undergrowth({ under }) {
    if (under.mix) {
        return under.mix;
    }
    const all = under.plants.reduce((sum, { share }) => sum + share, 0);
    let sum = 0;

    return under.plants.map(({ name, share, tall, from = 0 }) => ({ name, to: (sum += share / all) * (1 - under.stones - under.logs), tall, from }));
}

/** The first of a list whose number is over `r`. */
const pick = (list, r) => list.find(({ to }) => r < to);

function* placeLow(kit, near, rows) {
    const { track, sampler, shapes, shapesOf, free, line, ultra, street, mayRise, lightAt } = kit;
    const low = [];
    const solid = [];
    const hedge = [];
    const reach = sideReach(track);
    const { bands } = line;
    const grow = sowing(kit);
    const under = line.under ? undergrowth(line) : [];
    const forms = {};
    const form = (name) => (forms[name] ??= {
        tone: [...line.low.plants, ...(line.under?.plants ?? [])].find((plant) => plant.name === name)?.tone ?? [1, 1, 1],
        tall: line.low.plants.find((plant) => plant.name === name)?.tall ?? Infinity,
        flat: shapesOf(line.low.shapes?.[name] ?? name, 'low'),
        round: shapesOf(line.low.shapes?.[name] ?? name, 'clump'),
    });
    const stones = line.under?.stones > 0 ? shapesOf('stone', 'solid') : null;
    const logs = line.under?.logs > 0 ? shapesOf('log', 'solid') : null;
    // On a street circuit the land beside the road is paved: only the beds that stand there carry plants (rows).
    const PAVED = 42;

    /** One plant; `tall` is the highest that may stand there, `size` its share of the photographed one (left out: as high as it may, some lower). */
    const put = (name, x, y, z, random, tall, size, row, tone = 1, round = true) => {
        const { flat, round: clump, tone: own } = form(name);
        const list = round ? clump : flat;
        if (!list) {
            return;
        }
        const shape = list[Math.floor(random() * list.length)];
        // Its cards vary by 12 %: what stands is never higher than the rule.
        const most = tall / (shapes[shape].height * 1.12);
        const scale = size === undefined ? Math.min(most, 1.35) * mix(0.62, 1, random()) : Math.min(size * mix(0.75, 1.25, random()), most);
        const drift = noise2(x / 60 + 5, z / 60 - 3) - 0.5;
        const light = tone * (mix(0.82, 1.18, random()) + drift * 0.3) * (line.low.light ?? 1);
        const warm = (random() - 0.5) * 0.3 + drift * 0.5;
        const [r, g, b] = lightAt ? lightAt(x, z).map((c, k) => c * own[k]) : own;
        low.push({
            x,
            y: y - 0.04,
            z,
            scale,
            girth: scale * mix(0.9, 1.25, random()),
            turn: random() * Math.PI * 2,
            shape,
            level: shapes[shape].level,
            color: [light * (1 + warm * 0.4) * r, light * g, light * (1 - warm * 0.5) * b],
            row,
        });
    };
    const putSolid = (list, x, y, z, scale, girth, random, row) => {
        solid.push({ x, y, z, scale, girth, turn: random() * Math.PI * 2, shape: list[Math.floor(random() * list.length)], color: lightAt?.(x, z) ?? [1, 1, 1], row });
    };
    const putStone = (x, y, z, random, size, row) => {
        const scale = size * (0.35 + random() ** 2 * 0.75);
        putSolid(stones, x, y - 0.08, z, scale, scale * mix(0.9, 1.3, random()), random, row);
    };

    for (let i = 0; i < track.count; i++) {
        if (i % 350 === 349) {
            yield;
        }
        for (let side = -1; side <= 1; side += 2) {
            const right = side > 0 ? 1 : 0;
            const wall = Math.max(wallBeside(right ? track.wallRight : track.wallLeft, i, track.count), track.halfWidths[i] + 5.5);
            const limit = Math.min(reach[i * 2 + right] - 2, wall + 86);
            const random = dice(i * 7919 + right * 104729);
            for (let band = 0; band < bands.length && wall + bands[band].from < limit; band++) {
                const { from, to, plants, tone } = bands[band];
                if (street && wall + from < track.halfWidths[i] + PAVED) {
                    continue;
                }
                const tall = mayRise ? Math.min(bands[band].tall, mayRise(i, side, wall + from)) : bands[band].tall;
                // Across the band; a plant on a slope stands deeper, or its lower edge hangs over the falling ground.
                const [low0, low1] = [from, to].map((out) => sampler.drawnHeightAt(track.xs[i] + track.nx[i] * side * (wall + out), track.zs[i] + track.nz[i] * side * (wall + out)));
                const rise = Math.abs(low1 - low0) / (to - from);
                const steep = band > 1 && rise > 0.5;
                const sink = Math.min(0.3, rise * 0.4);
                const count = Math.floor(plants * line.low.density * (ultra ? 2 : 1.6) + random());
                for (let k = 0; k < count; k++) {
                    const lateral = wall + mix(from, to, random());
                    const along = (random() - 0.5) * track.spacing;
                    const x = track.xs[i] + track.tx[i] * along + track.nx[i] * side * lateral;
                    const z = track.zs[i] + track.tz[i] * along + track.nz[i] * side * lateral;
                    // Natural groups with bare soil between them.
                    const thick = noise2(x / 7 + 7, z / 7) * 0.6 + noise2(x / 34, z / 34 + 19) * 0.4;
                    if (lateral > limit || random() > 0.1 + 1.25 * smooth(0.34, 0.6, thick) || isBehindBend(track, i, x, z, lateral)) {
                        continue;
                    }
                    // Into what is kept free (the service lane, a pad, a wall) grass grows a step far: no edge drawn with a ruler.
                    const rim = !free(x, z);
                    const over = side * (random() < 0.5 ? 1.1 : -1.1);
                    if (rim && (band > 3 || !free(x + track.nx[i] * over, z + track.nz[i] * over))) {
                        continue;
                    }
                    const verge = lateral < track.halfWidths[i] + 13 ? vergeHeight(track, i, side * lateral, -0.12) : -Infinity;
                    const y = Math.max(sampler.drawnHeightAt(x, z), verge);
                    const r = random();
                    const far = band > 1;
                    // Dark clumps have fields of their own, and stand singly in the straw.
                    const dark = noise2(x / 23 - 11, z / 23 + 23) * 0.7 + noise2(x / 90 + 3, z / 90) * 0.3;
                    let plant = pick(grow.open, r);
                    if (rim) {
                        plant = pick(grow.rim, r);
                    } else if (steep && pick(grow.steep, r)) {
                        plant = pick(grow.steep, r);
                    } else if (r < grow.dark.least + grow.dark.most * smooth(0.5, 0.66, dark)) {
                        plant = pick(grow.dark.plants, r * 7.3 % 1);
                    } else if (grow.damp && r < 0.7 && dampAt(x, z) > 0.62) {
                        plant = pick(grow.damp, far ? r : 1);
                    } else if (far) {
                        plant = grow.single.find(({ over: least }) => r > least) ?? plant;
                    }
                    if (plant) {
                        const size = Array.isArray(plant.size) ? plant.size[far ? 1 : 0] : plant.size;
                        put(plant.name, x, y - sink, z, random, Math.min(tall, form(plant.name).tall), size, i, tone, lateral < wall + line.round);
                    }
                    if (band > 0 && random() < 0.012 && stones) {
                        putStone(x + 0.8, y, z + 0.6, random, 0.55, i);
                    }
                }
            }
        }
    }

    // Under and between the trees, where trees may stand: young growth, bracken, dead wood.
    const [thickly, thinly] = line.under?.count ?? [0, 0];
    near.forEach((p, n) => {
        const random = dice(n * 6007 + 31);
        for (let k = 0; k < (p.dist < 80 ? thickly : thinly); k++) {
            const angle = random() * Math.PI * 2;
            const away = mix(0.8, 8.3, random());
            const x = p.x + Math.cos(angle) * away;
            const z = p.z + Math.sin(angle) * away;
            if (!free(x, z)) {
                continue;
            }
            // A tree beside the road has the wall within reach: before it nothing grows, close behind it only what is low.
            const most = p.dist < 45 ? behindWall(track, x, z) : Infinity;
            if (most === 0) {
                continue;
            }
            const y = sampler.drawnHeightAt(x, z);
            const r = random();
            const plant = pick(under, r);
            if (plant) {
                const other = plant.or && !(plant.in === 'patch' ? patchAt(line.trees[0], 0, x, z) > 0.4 : dampAt(x, z) > 0.45);
                const size = Array.isArray(plant.size) ? mix(plant.size[0], plant.size[1], random()) : plant.size;
                if (p.dist >= (plant.from ?? 0)) {
                    put(other ? plant.or : plant.name, x, y, z, random, Math.min(plant.tall, most), size, p.row, 1, plant.round || p.dist < 60);
                }
            } else if (r < 1 - line.under.logs) {
                if (stones) {
                    putStone(x, y, z, random, 1.1, p.row);
                }
            } else if (logs) {
                putSolid(logs, x, y + 0.02, z, 0.9, 0.9, random, p.row);
            }
        }
    });

    // Round the houses of the map: scrub, nettles and long grass at the wall's foot; none where the city paves it.
    for (const [n, ring] of (line.ground.cover === 'all' ? track.landmarks?.buildings ?? [] : []).entries()) {
        const random = dice(n * 7001 + 13);
        const [mx, mz] = [0, 1].map((k) => ring.reduce((sum, p) => sum + p[k], 0) / ring.length);
        for (let k = 0; k < ring.length; k++) {
            const [ax, az] = ring[k];
            const [bx, bz] = ring[(k + 1) % ring.length];
            const long = Math.hypot(bx - ax, bz - az);
            for (let at = random() * 1.2; at < long; at += mix(0.7, 2.1, random())) {
                const [ex, ez] = [ax + ((bx - ax) * at) / long, az + ((bz - az) * at) / long];
                const outward = (bz - az) * (ex - mx) - (bx - ax) * (ez - mz) > 0 ? 1 : -1;
                const away = (outward * mix(0.4, 1.2, random())) / long;
                const [x, z] = [ex + (bz - az) * away, ez - (bx - ax) * away];
                const row = nearestRow(track, x, z);
                if (row.away < track.halfWidths[row.i] + 16 || row.away > 105 || !free(x, z)) {
                    continue;
                }
                const { name, size } = pick(grow.house, random()) ?? grow.house[grow.house.length - 1];
                put(name, x, sampler.drawnHeightAt(x, z), z, random, 1.2, size, row.i);
            }
        }
    }

    // Thickets, beds and tufts that the rule beside the road drew, as plants: by chance along them, no higher than they were.
    for (const [kind, { plants: names, pace }] of Object.entries(line.rows)) {
        const known = (names ?? []).filter((name) => form(name).round);
        if (known.length === 0) {
            continue;
        }
        // Tufts at the rail's foot on the road's side stay away: nothing of the nature grows before the wall.
        const behind = (rows[kind] ?? []).filter(({ row, side, edge }) => edge > ((side > 0 ? track.wallRight : track.wallLeft)?.[row] ?? 0) - track.halfWidths[row] + 0.8);
        plantsAlong(behind, pace).forEach(({ x, y, z, height, place }, n) => {
            const random = dice(Math.round(x * 31 + z * 57) + n * 131);
            const side = place.side;
            const most = Math.min(1.2, kind === 'bed' ? height + 0.45 : height, mayRise?.(place.row, side, place.edge + track.halfWidths[place.row]) ?? Infinity);
            if (most > 0.12) {
                put(known[Math.floor(random() * known.length)], x, y, z, random, most, undefined, place.row, 1, place.edge < 45);
            }
        });
    }

    // Clipped hedges: pieces end to end, on the drawn ones' places and, where the line sows `hedge`, along the road.
    const tone = line.low.plants.find(({ name }) => name === 'hedge')?.tone ?? [1, 1, 1];
    const clipped = (kind, x, y, z, along, height, seed) => {
        const list = shapesOf(kind, 'hedge');
        const shape = list[Math.floor(hashNoise(seed) * list.length)];
        const scale = height / shapes[shape].height;
        const light = lightAt?.(x, z) ?? [1, 1, 1];
        hedge.push({ x, y: y - 0.05, z, scale, girth: 1, turn: along - Math.PI / 2 + (hashNoise(seed * 3.1) < 0.5 ? Math.PI : 0), shape, color: light.map((c, k) => c * tone[k] * (0.92 + 0.16 * hashNoise(seed * 5.7))), row: 0 });

        return hedge[hedge.length - 1];
    };
    const own = line.rows.hedge && shapesOf(line.rows.hedge.kind, 'hedge') ? rows.hedge : [];
    for (const place of own) {
        const long = 2 * shapes[shapesOf(line.rows.hedge.kind, 'hedge')[0]].radius;
        const pieces = Math.max(1, Math.round(place.length / long));
        for (let k = 0; k < pieces; k++) {
            const u = ((k + 0.5) / pieces - 0.5) * place.length;
            const [x, z] = [place.x + Math.sin(place.yaw) * u, place.z + Math.cos(place.yaw) * u];
            const piece = clipped(line.rows.hedge.kind, x, place.y + sampler.drawnHeightAt(x, z) - sampler.drawnHeightAt(place.x, place.z), z, place.yaw, Math.max(0.5, place.height), x * 1.3 + z);
            piece.girth = place.length / pieces / long;
            piece.row = place.row;
        }
    }
    const sown = line.low.plants.find(({ name }) => name === 'hedge');
    if (sown && !street && shapesOf('hedge', 'hedge')) {
        const long = 2 * shapes[shapesOf('hedge', 'hedge')[0]].radius;
        for (let side = -1; side <= 1; side += 2) {
            for (let at = 0; at < track.count * track.spacing - long; at += long) {
                const i = Math.floor(at / track.spacing);
                const rest = at - i * track.spacing;
                const wall = Math.max(wallBeside(side > 0 ? track.wallRight : track.wallLeft, i, track.count), track.halfWidths[i] + 5.5);
                const lateral = wall + 9.2;
                const x = track.xs[i] + track.tx[i] * rest + track.nx[i] * side * lateral;
                const z = track.zs[i] + track.tz[i] * rest + track.nz[i] * side * lateral;
                const straight = Math.abs(wallBeside(side > 0 ? track.wallRight : track.wallLeft, (i + 3) % track.count, track.count) - wall) < 0.5;
                if (noise2(at / 95 + side * 40, 7.7) < sown.share / 100 && straight && lateral < reach[i * 2 + (side > 0 ? 1 : 0)] - 2 && free(x, z) && !isBehindBend(track, i, x, z, lateral)) {
                    const next = (i + 1) % track.count;
                    const yaw = Math.atan2(track.xs[next] + track.nx[next] * side * lateral - track.xs[i] - track.nx[i] * side * lateral, track.zs[next] + track.nz[next] * side * lateral - track.zs[i] - track.nz[i] * side * lateral);
                    clipped('hedge', x, sampler.drawnHeightAt(x, z), z, yaw, sown.tall, at + side).row = i;
                }
            }
        }
    }

    return { low, solid, hedge };
}

/** The farthest the wall line stands beside a row and two rows on either way: it steps out by metres at a run-off. */
function wallBeside(walls, row, count) {
    let wall = 0;
    for (let k = -2; walls && k <= 2; k++) {
        wall = Math.max(wall, walls[(row + k + count) % count]);
    }

    return wall;
}

/** Inside a hairpin the way out from one row ends beside another: such a place belongs to that one. */
function isBehindBend({ xs, zs, count }, row, x, z, lateral) {
    const near = (lateral - 0.3) ** 2;
    for (let k = -14; k <= 14; k += 2) {
        const i = (row + k + count) % count;
        if ((x - xs[i]) ** 2 + (z - zs[i]) ** 2 < near) {
            return true;
        }
    }

    return false;
}

/** The lap row nearest to a place, and how far off it is. */
function nearestRow({ xs, zs, count }, x, z) {
    let i = 0;
    let away = Infinity;
    for (let k = 0; k < count; k += 2) {
        const d = (x - xs[k]) ** 2 + (z - zs[k]) ** 2;
        if (d < away) {
            away = d;
            i = k;
        }
    }

    return { i, away: Math.sqrt(away) };
}

/** How high a plant may stand at a place beside the road, metres: 0 before the barrier and 2 m behind it, low for 6 m more. */
function behindWall(track, x, z) {
    const { i, away } = nearestRow(track, x, z);
    const right = (x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i] > 0;
    const wall = Math.max(wallBeside(right ? track.wallRight : track.wallLeft, i, track.count), track.halfWidths[i] + 5.5);

    return away < wall + 2.3 ? 0 : away < wall + 8.3 ? 0.6 : 1.2;
}

/** Where ferns and bracken grow. */
const dampAt = (x, z) => noise2(x / 47 + 3, z / 47 - 41);

/** Half the way to another part of the lap, for each row and side (mesh.js vergeReach, wider). */
function sideReach({ xs, zs, nx, nz, count }) {
    const reach = new Float32Array(count * 2).fill(Infinity);
    for (let i = 0; i < count; i++) {
        for (let n = 14; n < count - 13; n++) {
            const j = i + n < count ? i + n : i + n - count;
            const dx = xs[j] - xs[i];
            const dz = zs[j] - zs[i];
            const apart = dx * dx + dz * dz;
            if (apart < 48000) {
                const out = dx * nx[i] + dz * nz[i];
                const side = i * 2 + (out > 0 ? 1 : 0);
                reach[side] = Math.min(reach[side], apart / Math.abs(out * 2 || 1));
            }
        }
    }

    return reach;
}

// ── Draws ────────────────────────────────────────────────────────────────

function split(list, key) {
    const parts = new Map();
    for (const item of list) {
        const id = key(item);
        const part = parts.get(id);
        if (part) {
            part.push(item);
        } else {
            parts.set(id, [item]);
        }
    }

    return [...parts.keys()].sort((a, b) => a - b).map((id) => parts.get(id));
}

/** The lap in stretches of one length, about `metres`: no crumb at its end. */
function byStretch(track, metres) {
    const parts = Math.max(1, Math.round((track.count * track.spacing) / metres));

    return (p) => Math.min(parts - 1, Math.floor((p.row / track.count) * parts));
}

function buildTrees(kit, trees) {
    const along = byStretch(kit.track, STRETCH.trees);
    for (const level of ['road', 'near', 'mid']) {
        for (const list of split(trees.near.filter((p) => p.level === level), along)) {
            drawPlants(kit, `nature-${level}`, level, list, { flutter: 0.05, sway: 0.32 });
        }
    }
    for (const level of ['far', 'card']) {
        for (const list of split(trees.far.filter((p) => p.level === level), (p) => Math.floor(p.x / FAR_CELL) * 100 + Math.floor(p.z / FAR_CELL))) {
            drawPlants(kit, `nature-${level}`, level, list, { flutter: 0, sway: 0.2 }).receiveShadow = false;
        }
    }
}

function buildLow(kit, plants) {
    for (const level of ['low', 'clump']) {
        for (const list of split(plants.low.filter((p) => p.level === level), byStretch(kit.track, STRETCH[level]))) {
            drawPlants(kit, `nature-${level}`, level, list, { flutter: 0.035, sway: 0.05, fades: true });
        }
    }
    for (const list of split(plants.hedge, byStretch(kit.track, STRETCH.hedge))) {
        drawPlants(kit, 'nature-hedge', kit.shapes[list[0].shape].level, list, { flutter: 0.015, sway: 0 });
    }
    for (const list of split(plants.solid, byStretch(kit.track, STRETCH.solid))) {
        drawPlants(kit, 'nature-solid', 'solid', list, { flutter: 0, sway: 0, fades: true });
    }
}

/**
 * Where the plants are, over the whole field, in three channels: close to a stem
 * (the shade at its foot), the wood as a whole (its floor, its dimness), the
 * low plants (the dark between and under them).
 */
function coverTexture({ sizeX, sizeZ, centerX, centerZ }, trees, plants) {
    const size = 1024;
    const x0 = centerX - sizeX / 2;
    const z0 = centerZ - sizeZ / 2;
    const foot = new Float32Array(size * size);
    const wood = new Float32Array(size * size);
    const splat = (field, x, z, radius, strength) => {
        const u = ((x - x0) / sizeX) * size - 0.5;
        const v = ((z - z0) / sizeZ) * size - 0.5;
        const ru = (radius / sizeX) * size;
        const rv = (radius / sizeZ) * size;
        for (let j = Math.max(0, Math.ceil(v - rv)); j <= Math.min(size - 1, v + rv); j++) {
            for (let i = Math.max(0, Math.ceil(u - ru)); i <= Math.min(size - 1, u + ru); i++) {
                const d = 1 - ((i - u) / ru) ** 2 - ((j - v) / rv) ** 2;
                if (d > 0) {
                    field[j * size + i] += strength * d * d;
                }
            }
        }
    };
    for (const tree of trees) {
        splat(foot, tree.x, tree.z, Math.max(5.5, tree.radius * 1.7), 0.75);
        splat(wood, tree.x, tree.z, 17, 0.4);
    }
    // A texel is some 3 m: a low plant darkens its own and, by half, the four beside it.
    const low = new Float32Array(size * size);
    for (const plant of plants) {
        const at = Math.round(((plant.z - z0) / sizeZ) * size - 0.5) * size + Math.round(((plant.x - x0) / sizeX) * size - 0.5);
        const strength = plant.level === 'clump' ? 0.3 : 0.09;
        for (const beside of [0, 1, -1, size, -size]) {
            low[at + beside] += beside === 0 ? strength : strength / 2;
        }
    }
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        if (wood[i] > 0 || low[i] > 0) {
            data[i * 4] = Math.round(255 * (1 - Math.exp(-foot[i])));
            data[i * 4 + 1] = Math.round(255 * (1 - Math.exp(-wood[i])));
            data[i * 4 + 2] = Math.round(255 * (1 - Math.exp(-low[i])));
        }
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    return { texture, field: new THREE.Vector4(x0, z0, 1 / sizeX, 1 / sizeZ) };
}
