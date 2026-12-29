/**
 * The TV director's structure sight tags and the armco tops for its low lenses
 * (step 7 W4.4), a lazy chunk of their own: decor.js's builders only record
 * where their structures stand (DecorResult.sightRecords, with the
 * crossings), and the tags are built here when the director asks, so none of
 * this code is in the Game chunk. Game.#loadTvDirector fetches this chunk
 * with the director's and calls addSightTags before it creates the director;
 * the director builds its sight index later (with its posts), so it sees the
 * tags. They are optional: when this chunk fails to load or addSightTags
 * throws, Game creates the director without them (the view before W4.4).
 */
import * as THREE from 'three';

import { CROSSOVER_DECK, barrierRanges, barrierTops, pointAt, sampleHeight } from './decor.js';

/** How far a structure's sight ring keeps off every sim wall point (sightRings), metres. */
export const SIGHT_GAP = 0.05;

/** The most a solid's tag stands over one of its rings' own top (solidSights), metres. */
export const SIGHT_STEP = 0.25;

/**
 * The TV director's sight tag (tvDirector.js sightIndex and drawnIndex read
 * it; mesh.js buildFacades writes the OSM buildings' one). A structure's tag
 * always carries `slabs`:
 *   - a solid (`slabs: []`) fills its rings from the ground up to `height`
 *     metres over the terrain (the sampler Game hands the director as
 *     groundHeight) at a ring's centre; every structure ring is a rectangle,
 *     so its box middle and its vertex mean are that centre; one height a
 *     tag, its highest ring's (solidSights);
 *   - a deck fills its rings only between each slab's world y0 and y1, so the
 *     view under it stays clear; its height is 0, so a reader that knows no
 *     slabs sees nothing there.
 * Each structure's tag hangs on a bare Object3D named `sight-<structure>` in
 * decor's group, never on a mesh: trackDressing.js buildNeon takes the first
 * mesh with a tag for the city's facades.
 *
 * @typedef {object} SightTag
 * @property {Array<Array<[number, number]>>} rings World plan rings, [x, z]
 * @property {number} height
 * @property {Array<{y0: number, y1: number}>} slabs
 */

/** addSightTags' result for each decor group it has built: a second call adds nothing. */
const built = new WeakMap();

/**
 * Builds the sight tags of decor's TV structures (pit wall gantry, pit
 * building, start gantry, footbridge, crossovers, in that order) on bare
 * Object3Ds added to decor's group, and barrierTopY on that group's userData.
 * All or nothing: everything is built before the first tag is hung, so a
 * throw leaves the group as it was (no tag, no barrierTopY, nothing
 * remembered) and Game's director films without the tags.
 *
 * @param {THREE.Object3D} trackGroup mesh.js buildTrackMeshes' group (Game.trackGroup, the director's
 *        options.obstacles): its child decor group carries `userData.sightRecords`, and its
 *        `userData.sampler` is the terrain decor built on
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {{tags: THREE.Object3D[], barrierTopY: Float32Array|null}} The tags in that order, and the barrier's top at
 *          each row's sim wall, world y at [row · 2 + (side > 0)], NaN where nothing stands there (barrierTopYs); no
 *          tags and null without a decor group
 */
export function addSightTags(trackGroup, track, circuit) {
    const decor = trackGroup.children.find((child) => child.userData.sightRecords);
    if (!decor) {
        return { tags: [], barrierTopY: null };
    }
    if (built.has(decor)) {
        return built.get(decor);
    }
    const sampler = trackGroup.userData.sampler;
    const records = decor.userData.sightRecords;
    /** [structure, SightTag] in build order. */
    const sights = [];
    const solid = (name, rects) => solidSights(track, sampler, sights, name, rects);
    const deck = (name, footprints, y0, y1) =>
        sights.push([name, { rings: footprints.flatMap((f) => sightRings(track, f.x, f.z, f.dirX, f.dirZ, f.halfAlong, f.halfAcross)), height: 0, slabs: [{ y0, y1 }] }]);

    // buildPitWallGantry: a stand every 6 m, the casing (1.2 m) along the wall, the post (0.15 m) across it, 2.4 m tall.
    if (records.pitWall) {
        const [wallFrom, wallTo, offset, laneY] = records.pitWall;
        const { spacing } = track;
        const count = Math.max(1, Math.floor(((wallTo - wallFrom) * spacing) / 6));
        const rects = [];
        for (let k = 0; k < count; k++) {
            const m = wallFrom * spacing + (k + 0.5) * 6;
            const p = pointAt(track, m);
            rects.push([p.x + p.nx * offset, p.z + p.nz * offset, p.tx, p.tz, 0.6, 0.075, laneY(Math.round(m / spacing), p.i, offset) + 2.4]);
        }
        solid('pit-wall-gantry', rects);
    }

    // buildPitComplex's garage building is solid to its roof, a rectangle a
    // row: the roof runs straight between two rows, so its higher end is the
    // rectangle's top.
    if (records.pitBuilding) {
        const [garFrom, garTo, frontOffset, backOffset, height, laneY] = records.pitBuilding;
        const { count, spacing } = track;
        const middle = (frontOffset + backOffset) / 2;
        const roofAt = (row) => Math.max(...[frontOffset, backOffset].map((offset) => laneY(row, ((row % count) + count) % count, offset))) + height;
        const rects = [];
        for (let r = garFrom; r < garTo; r++) {
            const c = pointAt(track, (r + 0.5) * spacing);
            rects.push([c.x + c.nx * middle, c.z + c.nz * middle, c.tx, c.tz, spacing / 2, Math.abs(backOffset - middle), Math.max(roofAt(r), roofAt(r + 1))]);
        }
        solid('pit-building', rects);
    }

    // buildStartGantry: the beam (its overhead footprint) is a deck the cars
    // pass under, the pillars (0.7 m square, up to 0.6 m over the beam's
    // 7.2 m) solid to their tops.
    if (records.startGantry) {
        const [p, half] = records.startGantry;
        const beamY = 7.2;
        deck('start-gantry', [{ x: p.x, z: p.z, dirX: p.tx, dirZ: p.tz, halfAlong: 0.9, halfAcross: (half * 2 + 5) / 2 }], p.y + beamY - 2.05, p.y + beamY + 1.6);
        solid('start-gantry', [-1, 1].map((s) => [p.x + p.nx * s * (half + 2), p.z + p.nz * s * (half + 2), p.tx, p.tz, 0.35, 0.35, p.y + beamY + 0.6]));
    }

    // buildFootbridge: the deck and its rails (its overhead footprint) are a
    // deck, the towers (1.4 m square) solid up to it.
    if (records.footbridge !== undefined) {
        const i = records.footbridge;
        const { xs, ys, zs, tx, tz, nx, nz } = track;
        const half = track.halfWidths[i];
        const deckY = 6.2;
        deck('footbridge', [{ x: xs[i], z: zs[i], dirX: tx[i], dirZ: tz[i], halfAlong: 1.3, halfAcross: (2 * (half + 6)) / 2 }], ys[i] + deckY - 0.45, ys[i] + deckY + 1.4);
        solid('footbridge', [-1, 1].map((s) => [xs[i] + nx[i] * s * (half + 5), zs[i] + nz[i] * s * (half + 5), tx[i], tz[i], 0.7, 0.7, ys[i] + deckY]));
    }

    // buildCrossoverBridges (decor's crossings): the slab and the parapets
    // over it (0.3 m fascias on the deck's long sides) are decks, so the lower
    // road's view under them stays clear and the upper road runs on the slab;
    // the pillars (1.3 m square, centred 0.8 m outside the lower road's
    // walls) are solid up to the slab.
    const { deck: slab, parapet } = CROSSOVER_DECK;
    for (const { deck: plan, lower } of decor.userData.crossings ?? []) {
        if (!plan) {
            continue;
        }
        const under = plan.road - 0.02 - slab;
        deck('crossover', [plan], under, under + slab);
        deck('crossover', [-1, 1].map((s) => ({ ...plan, x: plan.x + plan.dirZ * s * (plan.halfAcross - 0.15), z: plan.z - plan.dirX * s * (plan.halfAcross - 0.15), halfAcross: 0.15 })), under, plan.road + parapet);
        const wallLow = Math.max(track.wallLeft[lower], track.wallRight[lower]);
        solid('crossover', [-1, 1].map((s) => [track.xs[lower] + track.nx[lower] * s * (wallLow + 0.8), track.zs[lower] + track.nz[lower] * s * (wallLow + 0.8), track.tx[lower], track.tz[lower], 0.65, 0.65, under]));
    }

    // Before the first tag is hung (all or nothing): a throw here must not leave half a set on decor.
    const barrierTopY = barrierTopYs(track, circuit, sampler);
    const tags = sights.map(([name, sight]) => {
        const tag = new THREE.Object3D();
        tag.name = `sight-${name}`;
        tag.userData.sight = sight;
        decor.add(tag);
        return tag;
    });
    decor.userData.barrierTopY = barrierTopY;
    const result = { tags, barrierTopY };
    built.set(decor, result);

    return result;
}

/**
 * A plan rectangle as sight rings: centre (x, z), unit `dir`, half extents
 * along it and across it, cut into strips across its longer side that keep
 * SIGHT_GAP off every sim wall point inside it. trackside.js clears the
 * barrier of a row whose wall point lies in any sight ring (tracksideObstacles:
 * a building's face is the barrier there), and the barriers under and beside
 * these structures stay, whether trackside is built before the tags or after.
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<Array<[number, number]>>}
 */
function sightRings(track, x, z, dirX, dirZ, halfAlong, halfAcross) {
    const { count, xs, zs, nx, nz, wallLeft, wallRight } = track;
    const long = halfAlong >= halfAcross;
    const cuts = [];
    for (let i = 0; i < count; i++) {
        for (const wall of [wallRight[i], -wallLeft[i]]) {
            const dx = xs[i] + nx[i] * wall - x;
            const dz = zs[i] + nz[i] * wall - z;
            const along = dx * dirX + dz * dirZ;
            const across = dx * dirZ - dz * dirX;
            if (Math.abs(along) < halfAlong + SIGHT_GAP && Math.abs(across) < halfAcross + SIGHT_GAP) {
                cuts.push(long ? along : across);
            }
        }
    }
    const extent = long ? halfAlong : halfAcross;
    const rings = [];
    let from = -extent;
    for (const cut of [...cuts.sort((a, b) => a - b), extent + SIGHT_GAP]) {
        const half = (cut - SIGHT_GAP - from) / 2;
        if (half > SIGHT_GAP / 2) {
            const mid = from + half;
            const [a, c] = long ? [half, halfAcross] : [halfAlong, half];
            const [cx, cz] = long ? [x + dirX * mid, z + dirZ * mid] : [x + dirZ * mid, z - dirX * mid];
            rings.push([[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [cx + dirX * u * a + dirZ * v * c, cz + dirZ * u * a - dirX * v * c]));
        }
        from = Math.max(from, cut + SIGHT_GAP);
    }

    return rings;
}

/**
 * A solid's sight tags over rectangles [x, z, dirX, dirZ, halfAlong,
 * halfAcross, top], `top` in world y, into `sights`. A tag has one height,
 * and the terrain under one structure can fall away by metres (Interlagos'
 * pit wall, Monaco's harbour), so the rings, by their own height, go to tags
 * that each span at most SIGHT_STEP: no ring stands higher than its tag says,
 * none more than SIGHT_STEP under its rectangle's top (a piece sightRings
 * cuts off keeps its rectangle's top).
 *
 * @param {import('./track.js').Track} track
 * @param {object} sampler
 * @param {Array<[string, SightTag]>} sights
 * @param {string} name
 * @param {number[][]} rects
 */
function solidSights(track, sampler, sights, name, rects) {
    const own = [];
    for (const [x, z, dirX, dirZ, halfAlong, halfAcross, top] of rects) {
        for (const ring of sightRings(track, x, z, dirX, dirZ, halfAlong, halfAcross)) {
            // The centre: the middle of a diagonal.
            own.push([top - sampleHeight(sampler, (ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2), ring]);
        }
    }
    let low = -Infinity;
    let tag = null;
    for (const [height, ring] of own.sort((a, b) => a[0] - b[0])) {
        if (height > low + SIGHT_STEP) {
            low = height;
            tag = { rings: [], height, slabs: [] };
            sights.push([name, tag]);
        }
        tag.rings.push(ring);
        tag.height = height;
    }
}

/**
 * decor.js barrierTops on every row and side ([row · 2 + (side > 0)]), and
 * NaN on barrierTops' own bare rows: where track.js ramps the wall line in
 * front of a tyre wall or Tecpro, nothing stands on it (the same rows and
 * test as barrierTops' kind 1).
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} sampler
 * @returns {Float32Array}
 */
function barrierTopYs(track, circuit, sampler) {
    const { count, halfWidths } = track;
    const top = barrierTops(track, circuit, sampler);
    const out = new Float32Array(count * 2).map((_, k) => top(k >> 1, (k & 1) * 2 - 1));
    const face = circuit.runoff === 'asphalt' ? 8.4 : 8.25;
    for (const range of circuit.runoff === 'none' ? [] : barrierRanges(track)) {
        const wall = range.side < 0 ? track.wallRight : track.wallLeft;
        for (let r = range.from - 6; r <= range.to + 6; r++) {
            const i = ((r % count) + count) % count;
            if (!(wall[i] - halfWidths[i] > face - 0.01)) {
                out[i * 2 + (range.side < 0)] = NaN;
            }
        }
    }

    return out;
}
