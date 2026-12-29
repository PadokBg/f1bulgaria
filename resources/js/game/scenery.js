/**
 * Roadside scenery (step 7 W6: K1, W1, L1 and F2's decks): the few large
 * things between the barrier and the horizon. Dunes, service roads with
 * trucks and tents, low houses, hedges, palms, lamps, retaining walls,
 * raised decks, one landmark a circuit and flat water, all read from
 * `landmarks.scenery` of the track file, so a circuit costs a phone its own
 * rows only and a row that fails a flash read is moved or deleted, not
 * reprogrammed.
 *
 * A row: [kind, side, from, to, near, far, gap, tiers, seed, shape?]
 *   side     1 right, -1 left in the driving direction
 *   from,to  lap metres (from > to runs over the start line)
 *   near,far metres from the road's edge
 *   gap      the least distance along the lap between two things that repeat,
 *            or the height of a piece that does not (KINDS says which)
 *   tiers    the sum of 1 (rescue), 2 (phone) and 4 (desktop) that draw it;
 *            rescue only for walls, decks, water and landmarks (the selftest
 *            reads every file for it)
 *   seed     the row's own chance; for a landmark its turn in degrees
 *   shape    water's shore, [x, z] in the file's axes (z is mirrored here)
 * What fills the ground between them, by rule from `landmarks.near` and by
 * rows of its own kinds, is nearGround.js; it writes into the same pieces.
 *
 * Programs: none new on any tier. The materials are clones of two the track
 * group already holds, plain meshes both (cloneOf): the vertex-coloured,
 * double-sided lit one of the garage body, and the vertex-coloured unlit one
 * of the pit paint, which is also the fogged backdrop's on tier P after
 * W5.1. Without them nothing is built.
 *
 * Draw calls: at most one lit and one unlit merged mesh per SCENERY_CHUNK lap
 * metres; a dune or a hedge stays whole in the piece where it starts. By day
 * everything but water and a deck's underside is lit. At night everything is
 * unlit: the night preset lights the whole world evenly (terrain.js
 * NIGHT_GROUND), so a lit tent 60 m out would outshine the road; here its
 * level is what the colour says.
 *
 * Plants for the nature (W7N): whoever asks with `plants` gets a list of every
 * palm, hedge, thicket, bed, tuft and dune in `userData.plants` (plantPlaces.js,
 * in the nature's own chunk, makes places of it), and the drawn pieces of the
 * kinds it takes (`mine`) in meshes of their own that do not draw. They stay in
 * the group: the TV director reads its sight lines from them as from the rest,
 * and when the nature fails they are switched on again. Who asks for nothing
 * gets the same bytes as before.
 *
 * Nothing casts a shadow, moves or carries a sight tag: the TV director's
 * posts do not move because of a row. Nothing here feeds the sim.
 *
 * Imported by trackside.js alone. trackDressing.js must not import it: a
 * module two lazy chunks share becomes a third file, one more request before
 * `ready` on a phone.
 */

import * as THREE from 'three';
import { hashNoise, pointAt } from './decor.js';
import { vergeHeight } from './mesh.js';
import { mix, nearGround, scale } from './nearGround.js';
import { projectOnTrack } from './track.js';

/**
 * Lap metres merged into one lit and one unlit mesh. A circuit's scenery is
 * at most 10,000 triangles on a phone, so its draw calls are the dearer half:
 * pieces of 700 m made nine meshes in one view at Jeddah and at Shanghai.
 */
export const SCENERY_CHUNK = 1400;

/** A row's `tiers` field: the sum of these. */
export const SCENERY_TIERS = Object.freeze({ rescue: 1, phone: 2, desktop: 4 });

/** After so many milliseconds the build gives the page a turn (`rest`). */
const TASK = 12;

/** Track rows between two cross-sections of a continuous piece (8 m at 4 m rows). */
const STATION = 2;

/** How much nearer to another part of the lap than to its own road a piece may stand, metres. */
const OTHER_LEG = 5;

/** Room behind the car's wall line, metres: the barrier's posts and the catch fence. */
const BEHIND_WALL = 2;

/** How far the end of the verge may stand over the land beside it before the strip there ends, metres. */
const HANG = 1.5;

/** From the pit lane's outer edge to clear ground behind the garages (decor.js buildPitComplex), metres. */
const PIT_DEPTH = 15;

/**
 * Colours, sRGB. nearGround.js holds the people's and the cars'.
 */
const PAINT = {
    vehicles: [0x7d838a, 0x5f7083, 0x8c8271, 0x59675d],
    hut: 0x8f9a8c,
    steel: 0x6e747b,
    dark: 0x2a2d31,
    plaster: [0xc9c2b2, 0xb9b6ad, 0xc4b08e],
    roofs: [0x84604f, 0x7b5a4b, 0x5c5f63],
    stone: 0xa29a8b,
    floor: 0x62605a,
    shaded: 0xb89c7c,
    road: 0x5a5a5c,
    trunk: 0x7d6a55,
    palm: 0x55693c,
    lamp: 0xfff1dc,
    pale: 0xd2d1cb,
    seats: 0x4a545f,
    water: 0x2f5867,
};

/** Footprints of the things a row strews, metres: [along the lap, across]. */
const THINGS = { trucks: [17, 4], tents: [12, 9], huts: [4, 4], masts: [4, 4], houses: [16, 12], palms: [20, 12], boats: [12, 5], lamps: [1, 1] };

/**
 * Cross-sections of the soft bodies, near to far: [share of the depth, share
 * of the height (below 0: metres into the land), shade].
 */
const DUNE = [[0, -0.7], [0.3, 0.5], [0.55, 1, 1.15], [0.78, 0.45], [1, -0.7]];
const HEDGE = [[0, -0.5, 0.6], [0.12, 0.8, 0.9], [0.5, 1, 1.1], [0.88, 0.8, 0.9], [1, -0.5, 0.6]];

/** The rows that are plants or soft ground, by the kind of their pieces. */
const PLANTS = { palms: 'palm', hedge: 'hedge', dune: 'dune' };

/** A typed array of the same kind twice as long, with the old contents. */
export function grow(array) {
    const next = new array.constructor(array.length * 2);
    next.set(array);
    return next;
}

/** Linear RGB of an sRGB hex, cached (vertex colours are linear). */
const LINEAR = new Map();
export function linear(hex) {
    let rgb = LINEAR.get(hex);
    if (!rgb) {
        const colour = new THREE.Color(hex);
        rgb = [colour.r, colour.g, colour.b];
        LINEAR.set(hex, rgb);
    }
    return rgb;
}

/** Even-odd point in polygon, plan view. */
export function insideRing(x, z, ring) {
    let inside = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const [xa, za] = ring[a];
        const [xb, zb] = ring[b];
        if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) {
            inside = !inside;
        }
    }
    return inside;
}

/**
 * One merged geometry under construction: vertex-coloured triangles in typed
 * arrays grown by doubling (plain arrays of doubles were most of a barrier
 * chunk's garbage). trackside.js's chunks extend it with uvs.
 */
export class MeshBuilder {
    /** @param {number} [size] Vertices to start with */
    constructor(size = 4096) {
        this.count = 0;
        this.positions = new Float32Array(3 * size);
        this.colors = new Float32Array(3 * size);
        this.indices = new Uint32Array(6 * size);
        this.indexCount = 0;
        this.uvs = null;
    }

    /** One triangle. */
    tri(a, b, c) {
        if (this.indexCount + 3 > this.indices.length) {
            this.indices = grow(this.indices);
        }
        this.indices[this.indexCount++] = a;
        this.indices[this.indexCount++] = b;
        this.indices[this.indexCount++] = c;
    }

    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number[]} rgb Linear
     * @param {number} [shade]
     * @returns {number} The vertex's index
     */
    vertex(x, y, z, rgb, shade = 1) {
        const n = this.count;
        const p = n * 3;
        if (p === this.positions.length) {
            this.positions = grow(this.positions);
            this.colors = grow(this.colors);
        }
        this.positions[p] = x;
        this.positions[p + 1] = y;
        this.positions[p + 2] = z;
        this.colors[p] = rgb[0] * shade;
        this.colors[p + 1] = rgb[1] * shade;
        this.colors[p + 2] = rgb[2] * shade;
        this.count = n + 1;

        return n;
    }

    /**
     * The geometry, with three's computeVertexNormals done on the typed
     * arrays (area-weighted face normals, the same sums in the same order):
     * through Vector3 it was a quarter of the barriers' build.
     *
     * @param {boolean} [lit] Unlit meshes need no normals
     * @returns {THREE.BufferGeometry}
     */
    build(lit = true) {
        const n = this.count;
        const p = this.positions.slice(0, n * 3);
        const indices = this.indices.slice(0, this.indexCount);
        const colors = this.colors.slice(0, n * 3);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(p, 3));
        if (lit) {
            geometry.setAttribute('normal', new THREE.BufferAttribute(normalsOf(p, indices, colors), 3));
        }
        if (this.uvs) {
            geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs.slice(0, n * 2), 2));
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.setIndex(new THREE.BufferAttribute(n > 65535 ? indices : Uint16Array.from(indices), 1));
        geometry.computeBoundingSphere();

        return geometry;
    }
}

/**
 * @param {Float32Array} p Positions
 * @param {Uint32Array} indices
 * @param {Float32Array} colors One below zero marks a vertex that takes the light of the ground it stands on: its normal looks up, whatever way its face does
 * @returns {Float32Array}
 */
function normalsOf(p, indices, colors) {
    const normals = new Float32Array(p.length);
    const add = (v, x, y, z) => {
        normals[v] += x;
        normals[v + 1] += y;
        normals[v + 2] += z;
    };
    for (let t = 0; t < indices.length; t += 3) {
        const a = indices[t] * 3;
        const b = indices[t + 1] * 3;
        const c = indices[t + 2] * 3;
        // (C − B) × (A − B), added to all three corners.
        const cbx = p[c] - p[b];
        const cby = p[c + 1] - p[b + 1];
        const cbz = p[c + 2] - p[b + 2];
        const abx = p[a] - p[b];
        const aby = p[a + 1] - p[b + 1];
        const abz = p[a + 2] - p[b + 2];
        const x = cby * abz - cbz * aby;
        const y = cbz * abx - cbx * abz;
        const z = cbx * aby - cby * abx;
        add(a, x, y, z);
        add(b, x, y, z);
        add(c, x, y, z);
    }
    for (let v = 0; v < normals.length; v += 3) {
        const scale = 1 / (Math.sqrt(normals[v] * normals[v] + normals[v + 1] * normals[v + 1] + normals[v + 2] * normals[v + 2]) || 1);
        normals[v] *= scale;
        normals[v + 1] *= scale;
        normals[v + 2] *= scale;
        if (colors[v + 1] < 0) {
            for (let k = 0; k < 3; k++) {
                normals[v + k] = k & 1;
                colors[v + k] *= -1;
            }
        }
    }

    return normals;
}

/**
 * Builds a track file's scenery rows into a built track group.
 *
 * @param {THREE.Object3D} trackGroup mesh.js buildTrackMeshes
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{scenery?: Array<Array>, near?: object}|null|undefined} landmarks The file's own block: track.js copies known fields only
 * @param {boolean} lowPower
 * @param {Array<Array<[number, number]>>} obstacles trackside.js tracksideObstacles: stands and houses
 * @param {{mine?: string[]}|null} [plants] What the nature asks for (sceneryTasks)
 * @returns {Generator<undefined, THREE.Group|null>} null without rows and rule, or without the two materials
 */
export function* attachSceneryTasks(trackGroup, track, circuit, landmarks, lowPower, obstacles, plants = null) {
    const lit = cloneOf(trackGroup, (material) => material.isMeshStandardMaterial && material.side === THREE.DoubleSide);
    const unlit = cloneOf(trackGroup, (material) => material.isMeshBasicMaterial && material.fog && material.side === THREE.FrontSide);
    if (!(landmarks?.scenery?.length || landmarks?.near) || !lit || !unlit) {
        return null;
    }
    lit.roughness = 1;
    lit.metalness = 0;
    // Here, not before the clones: opaque meshes draw by the age of their material, whatever else lands meanwhile.
    yield;
    // decor.js shows the unlit grid on the rescue tier alone, phone or desktop.
    const rescue = trackGroup.userData.rescueGrid?.visible === true;
    const group = yield* sceneryTasks(track, circuit, {
        rows: landmarks.scenery ?? [],
        look: landmarks.near,
        tier: rescue ? SCENERY_TIERS.rescue : lowPower ? SCENERY_TIERS.phone : SCENERY_TIERS.desktop,
        sampler: trackGroup.userData.sampler,
        lit,
        unlit,
        obstacles,
        plants,
    });
    trackGroup.add(group);

    return group;
}

/** Runs a build that comes in tasks to its end at once, and gives its result. */
export function finish(work) {
    let step;
    do {
        step = work.next();
    } while (!step.done);

    return step.value;
}

/** attachSceneryTasks in one go. */
export const attachScenery = (...args) => finish(attachSceneryTasks(...args));

/**
 * A clone of the first plain mesh's material that `wanted` accepts and that
 * carries vertex colours, no map and no shader patch but the cascades' (a
 * clone leaves patches behind, and the CSM refresh in Game's warm-up gives
 * every lit material its own). So the clone links the original's program.
 *
 * @param {THREE.Object3D} root
 * @param {(material: THREE.Material) => boolean} wanted
 * @returns {THREE.Material|null}
 */
function cloneOf(root, wanted) {
    let found = null;
    root.traverse((object) => {
        const material = object.material;
        if (
            found === null && object.isMesh && !object.isInstancedMesh && !object.isBatchedMesh
            && material.vertexColors && !material.map && !material.normalMap && !material.transparent
            && !material.userData.patches?.some((patch) => patch.name !== 'cascaded-shadows') && wanted(material)
        ) {
            found = material;
        }
    });

    return found?.clone() ?? null;
}

/**
 * One plant as it is drawn, in the order they are built: a palm, or a stretch of a soft body between two cross-sections.
 *
 * @typedef {object} PlantPiece
 * @property {string} kind      palm, hedge, shrub, fern, reeds, marram, bed, grass; dune and bank are ground: they name themselves and stay drawn
 * @property {number} tier      The sum of SCENERY_TIERS that draw it
 * @property {number} source    Its row in `landmarks.scenery`, -1: the rule (nearGround.js)
 * @property {boolean} taken    Whether its mesh holds what the asker draws itself, and is not visible
 * @property {number} side
 * @property {number} row       The lap row beside it
 * @property {THREE.Mesh} mesh  Its triangles: `count` of the mesh's index from `start` on
 * @property {number} start
 * @property {number} count
 * @property {number[][]} [ends]  A stretch's two cross-sections, vertices of the mesh from the near foot to the far one
 * @property {{x: number, y: number, z: number, ux: number, uz: number}} [at]  A palm's foot, and its axis along the lap
 * @property {number} [tall]    The trunk
 * @property {number} [gap]     Metres to the next palm of its group
 */

/**
 * The rows and the rule as merged meshes: an empty group when they build
 * nothing. It yields when a task has run long enough (TASK); what it builds
 * does not depend on when.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{
 *   rows: Array<Array>,
 *   tier: number,
 *   sampler: import('./terrain.js').TerrainSampler,
 *   lit: THREE.Material,
 *   unlit: THREE.Material,
 *   obstacles?: Array<Array<[number, number]>>,
 *   onPiece?: (row: Array, metres: number, why: string|null, name?: string) => void,
 *   look?: object,
 *   plants?: {mine?: string[]}|null,
 * }} options tier: one of SCENERY_TIERS; onPiece: told of every piece, `why` it is left out or null, and which thing a row strewed there (the selftest names its row);
 *   look: the rule's numbers (nearGround.js), absent: no rule;
 *   plants: asks for the list, `userData.plants` (PlantPiece[]). `mine`: the kinds that the asker draws itself; their pieces are meshes of their own, not visible
 * @returns {Generator<undefined, THREE.Group>}
 */
export function* sceneryTasks(track, circuit, { rows, tier, sampler, lit, unlit, obstacles = [], onPiece, look, plants = null }) {
    const { count, spacing, xs, ys, zs, tx, tz, nx, nz, halfWidths, bankSlope, pitLane } = track;
    const night = circuit.atmosphere?.night === true;
    // The phone's and the rescue tier's shapes have fewer sides and fewer people.
    const light = tier !== SCENERY_TIERS.desktop;
    const chunks = [];
    const taken = [];
    const pieces = [];
    const sheets = [];
    const rings = obstacles.map(boxed);

    // The row being built, and the two builders of the chunk it is writing to.
    let current = null;
    let side = 1;
    let first = 0;
    let last = 0;
    let near = 0;
    let far = 0;
    let gap = 0;
    let seed = 0;
    let solid = null;
    let flat = null;
    // The share of its colour a kind shows: 1 by day.
    let gain = 1;

    const wrap = (row) => ((row % count) + count) % count;
    const chance = (k, salt) => hashNoise(seed * 17.31 + k * 5.17 + salt * 71.7 + 1);
    const pick = (list, k, salt) => linear(list[Math.floor(chance(k, salt) * list.length)]);
    /** A colour that shows `share` of itself whatever the kind's gain. */
    const own = (rgb, share = 1) => rgb.map((c) => (c * share) / gain);

    /** The plant being built, when somebody asks: what its pieces have in common. */
    let plant = null;
    /** Says what is built from here on: a kind of plant, or none. `among`: its row in the file; the rule's are not for the rescue tier. */
    const sow = (kind, tiers = SCENERY_TIERS.phone + SCENERY_TIERS.desktop, among = -1) => {
        plant = plants && kind ? { kind, tier: tiers, source: among, taken: kind !== 'dune' && kind !== 'bank' && plants.mine?.includes(kind) === true } : null;
    };
    /** Lists what `mesh` got since index `start`, when it is a plant. */
    const stood = (mesh, start, row, more) => plant && pieces.push({ ...plant, side, row: wrap(row), mesh, start, count: mesh.indexCount - start, ...more });

    /** Turns the builders to the chunk of a lap row. */
    const open = (row) => {
        const chunk = ((plant?.taken ? taken : chunks)[Math.floor((wrap(row) * spacing) / SCENERY_CHUNK)] ??= [new MeshBuilder(512), new MeshBuilder(512)]);
        flat = chunk[1];
        return (solid = night ? flat : chunk[0]);
    };

    let until = performance.now() + TASK;
    const rest = function* () {
        if (performance.now() > until) {
            yield;
            until = performance.now() + TASK;
        }
    };

    /** Reports a piece (`name`: which of the things a row strews); true when nothing speaks against it. */
    const clear = (row, why = null, name) => {
        onPiece?.(current, row * spacing, why, name);
        return !why;
    };

    /** The land as terrain.js draws it; near the road the verge lies over it (on a street circuit its flat strip alone, mesh.js STREET_VERGE). */
    const ground = (x, z, i = 0, edge = Infinity) => {
        const land = sampler.drawnHeightAt(x, z);

        return edge < (circuit.streetWalls ? 4.05 : 13) ? Math.max(land, vergeHeight(track, i, side * (halfWidths[i] + edge), -0.12)) : land;
    };

    /** The plan point `edge` metres out from the road on the row's side. */
    const spot = (row, edge) => {
        const i = wrap(row);
        const lateral = side * (halfWidths[i] + edge);
        return [xs[i] + nx[i] * lateral, zs[i] + nz[i] * lateral, edge];
    };

    /**
     * That point on the ground with its axes: u along the lap, w away from
     * the road, both turned by `turn`.
     */
    const frameAt = (row, edge, turn = 0) => {
        const i = wrap(row);
        const [x, z] = spot(row, edge);
        const c = Math.cos(turn);
        const s = Math.sin(turn) * side;

        return {
            i, x, z,
            y: ground(x, z, i, edge),
            ux: tx[i] * c + nx[i] * s,
            uz: tz[i] * c + nz[i] * s,
            wx: (nx[i] * c - tx[i] * s) * side,
            wz: (nz[i] * c - tz[i] * s) * side,
        };
    };

    const sun = THREE.MathUtils.degToRad(circuit.atmosphere?.sunAzimuth ?? 0);
    /** How far an upright face that looks along (u, w) of a frame is turned from the sun, 0 to 1. */
    const turned = ({ ux, uz, wx, wz }, u, w) => THREE.MathUtils.smoothstep(-(ux * u + wx * w) * Math.sin(sun) - (uz * u + wz * w) * Math.cos(sun), -0.1, 0.2);

    /**
     * A flat face over 3 to 5 local points [along, up, away from the road],
     * counter-clockwise seen from its front on the right-hand side of the
     * road; the left is its mirror image, so the order turns there.
     */
    const face = (frame, points, paint, mesh = solid, shade = gain) => {
        const at = points.map(([u, v, w], k) => mesh.vertex(frame.x + frame.ux * u + frame.wx * w, frame.y + v, frame.z + frame.uz * u + frame.wz * w, paint[0].length ? paint[k] : paint, shade));
        for (let k = 2; k < at.length; k++) {
            mesh.tri(at[0], at[side > 0 ? k - 1 : k], at[side > 0 ? k : k - 1]);
        }
    };

    /**
     * A box on the middle of its foot; a narrower top (shares `tl`, `td` of
     * it) makes a roof, a tent or a car, 0 a ridge (its cap is then empty
     * triangles). `ends` paints the two end faces.
     */
    const block = (frame, [u, v, w], [length, height, depth], paint, tl = 1, td = 1, ends = paint) => {
        const ring = (up, l, d) => PLAN.map(([a, c]) => [u + (a * length * l) / 2, v + up, w + (c * depth * d) / 2]);
        const foot = ring(0, 1, 1);
        const top = ring(height, tl, td);
        for (let k = 0; k < 4; k++) {
            const n = (k + 1) % 4;
            face(frame, [foot[k], top[k], top[n], foot[n]], k % 2 ? ends : paint);
        }
        face(frame, top.reverse(), paint);
        if (v > 2) {
            // Over the camera's height the underside shows.
            face(frame, foot, paint);
        }
    };

    /**
     * A turned body round the vertical: `profile` [radius, height] points with
     * the solid on their left (radius 0 closes it, with an empty triangle a
     * side; a third number shifts the ring along the lap). `paint` gives a facet one colour, or its [lower, upper] ones.
     */
    const lathe = (frame, profile, sides, paint, stretch = 1) => {
        const point = (k, s) => {
            const angle = (s / sides) * Math.PI * 2;
            const [radius, height, lean = 0] = profile[k];

            return [Math.cos(angle) * radius * stretch + lean, height, Math.sin(angle) * radius];
        };
        for (let k = 0; k + 1 < profile.length; k++) {
            for (let s = 0; s < sides; s++) {
                const tone = paint(k, s);
                const [low, high] = tone;
                face(frame, [point(k, s), point(k + 1, s), point(k + 1, s + 1), point(k, s + 1)], low.length ? [low, high, high, low] : tone);
            }
        }
    };

    /**
     * Why nothing may stand at a plan point [x, z, metres from its own road]:
     * it is nearer to another part of the lap, on the car's side of a wall
     * line, or in the pit complex.
     */
    const trespass = ([x, z, reach]) => {
        const { index: k, lateral, along } = projectOnTrack(track, x, z);
        const away = Math.hypot(lateral, along);
        const pit = pitLane && lateral > 0 === pitLane.sign > 0 && wrap(k - pitLane.from) <= pitLane.to - pitLane.from;

        return away < (lateral > 0 ? track.wallRight : track.wallLeft)[k] + BEHIND_WALL ? 'road'
            : pit && away < pitLane.laneOuter + PIT_DEPTH ? 'pits'
                : away - halfWidths[k] < reach - OTHER_LEG ? 'leg' : null;
    };

    /**
     * Why a footprint (plan corners) is not free: a corner trespasses (the
     * `unproved` ones are asked), or it meets a stand, a house or a sheet of
     * water other than the one it floats on.
     */
    const blocked = (corners, afloat, unproved = corners) => {
        const plan = boxed(corners);

        return unproved.reduce((why, corner) => why ?? trespass(corner), null)
            ?? (rings.some((ring) => overlap(plan, ring)) ? 'built' : sheets.some((sheet) => sheet !== afloat && overlap(plan, sheet)) ? 'water' : null);
    };

    /**
     * The same for the strip beside the road (nearGround.js), which runs from
     * the verge out on to the land: where the verge's end hangs over the land,
     * as on a bridge, the strip would be a sheer dark wall.
     */
    const rooted = (corners, afloat, asked = corners) => blocked(corners, afloat, asked) ?? (asked.some(([x, z, edge]) => {
        if (circuit.streetWalls || edge <= 13 || edge > 17) {
            return false;
        }
        const { index: k, lateral } = projectOnTrack(track, x, z);
        return vergeHeight(track, k, Math.sign(lateral) * (halfWidths[k] + 13), -0.12) - sampler.drawnHeightAt(x, z) > HANG;
    }) ? 'air' : null);

    /** The corners of a thing's footprint with a metre of room; `edge` is its middle's. */
    const footprint = ({ i, x, z, ux, uz, wx, wz }, edge, [length, depth]) => PLAN.map(([a, c]) => {
        const u = a * (length / 2 + 1);
        const w = c * (depth / 2 + 1);
        const [dx, dz] = [ux * u + wx * w, uz * u + wz * w];
        return [x + dx, z + dz, edge + (dx * nx[i] + dz * nz[i]) * side];
    });

    /**
     * A continuous piece from `from` to `to`: `section(row, rise)` gives the
     * cross-section at a row as polylines of [point, paint, shade], near to
     * far with the solid below; `rise` goes 0 → 1 over `taper` metres at both
     * ends of every unbroken run, so no end needs a cap.
     */
    const band = (taper, section) => {
        const runs = [];
        let run = null;
        for (let row = first; row <= last; row += STATION) {
            const ahead = [spot(row + 1, near), spot(row + 1, far)];
            const corners = [spot(row - 1, near), ...ahead, spot(row - 1, far)];
            // Within a run the station before has proved the two corners behind.
            if (!clear(row, blocked(corners, null, run ? ahead : corners))) {
                run = null;
                continue;
            }
            if (!run) {
                runs.push((run = []));
            }
            run.push(row);
        }

        for (const built of runs.filter(({ length }) => length > 2)) {
            let before = null;
            open(built[0]);
            for (const [n, row] of built.entries()) {
                const ids = section(row, THREE.MathUtils.smoothstep(Math.min(n, built.length - 1 - n) * STATION * spacing, 0, taper)).map((line) => line.map(([{ x, y, z }, paint, shade = 1]) => solid.vertex(x, y, z, paint, shade * gain)));
                const start = solid.indexCount;
                before?.forEach((line, l) => {
                    for (let k = 0; k + 1 < line.length; k++) {
                        const [a, b, c, d] = side > 0 ? [line[k], line[k + 1], ids[l][k + 1], ids[l][k]] : [ids[l][k], ids[l][k + 1], line[k + 1], line[k]];
                        solid.tri(a, b, c);
                        solid.tri(a, c, d);
                    }
                });
                if (before) {
                    stood(solid, start, row - STATION / 2, { ends: [before[0], ids[0]] });
                }
                before = ids;
            }
        }
    };

    /** A point of a soft body's cross-section: its height and the lines of its folds wander a little along the lap. */
    const onMound = (row, rise, [t, high]) => {
        const wander = hashNoise(seed + Math.floor(row / 8) * 5.3);
        const frame = frameAt(row, near + (far - near) * (t + t * (1 - t) * (wander - 0.5)));
        frame.y += high > 0 ? high * gap * rise * (0.8 + 0.2 * wander) : high;
        return frame;
    };

    /** A soft body over the strip, `gap` high, in one colour or in the land's own. */
    const mound = (points, paint) => band(24, (row, rise) => [gap > 0 ? points.map((point, k) => [
        onMound(row, rise, point),
        paint ?? soil(hashNoise(row * 1.9 + k)),
        (point[2] ?? 1) * (0.9 + 0.15 * hashNoise(seed + row)),
    ]) : []]);

    const isLine = () => far - near < 9 && current[0] === 'palms';

    /** Strews things of one kind, or a seeded mix, between near and far, at least `gap` lap metres apart. */
    const strew = (names, from = near) => {
        for (let row = first + Math.round((chance(0, 9) * gap) / 2 / spacing), k = 0; row <= last; k++) {
            const name = names[Math.floor(chance(k, 1) * names.length)];
            const depth = THINGS[name][1];
            // A narrow row of palms stands in one line, in its bed.
            place(name, row, isLine() ? near + 3 : from + depth / 2 + chance(k, 2) * Math.max(0, far - from - depth), k);
            // Lamps stand in step, everything else does not. A gap of 0 must not hang the game.
            row += Math.max(1, Math.round((gap * (name === 'lamps' ? 1 : 1 + chance(k, 4) * 0.6)) / spacing));
        }
    };

    /** One thing on the middle height of its footprint, unless the spot is taken or steep. */
    const place = (name, row, edge, k) => {
        const boat = name === 'boats';
        const frame = frameAt(row, edge, (chance(k, 3) - 0.5) * (boat ? 3 : 0.5));
        const corners = footprint(frame, edge, isLine() ? [20, 4] : THINGS[name]);
        const land = corners.map(([x, z]) => ground(x, z));
        const low = Math.min(...land);
        const high = Math.max(...land);
        // A shore's land can reach into its sheet by a cell of the terrain: a boat needs 30 cm of water.
        const afloat = boat && sheets.find(({ ring, y }) => high < y - 0.3 && corners.every(([x, z]) => insideRing(x, z, ring)));
        if (clear(row, boat ? (afloat ? blocked(corners, afloat) : 'dry') : high - low > (name === 'houses' ? 4 : 2.5) ? 'steep' : blocked(corners), name)) {
            frame.y = afloat ? afloat.y : (low + high) / 2;
            open(row);
            SHAPES[name](frame, k);
        }
    };

    const [dark, steel, pale, seats, lamp] = [PAINT.dark, PAINT.steel, PAINT.pale, PAINT.seats, PAINT.lamp].map(linear);

    // Their feet go 1.2 m and more into the ground: `place` allows 2.5 m of slope under one.
    const SHAPES = {
        trucks(frame, k) {
            block(frame, [-1.2, 1, 0], [12.6, 2.8, 2.5], pick(PAINT.vehicles, k, 11));
            block(frame, [-1.6, -1.3, 0], [10.6, 2.3, 2.1], dark);
            block(frame, [6.8, -1.3, 0], [2.4, 4.4, 2.4], pick(PAINT.vehicles, k, 12), 0.8, 0.9);
        },
        tents(frame) {
            block(frame, [0, -1.2, 0], [10, 3.8, 7], pale);
            block(frame, [0, 2.6, 0], [10.8, 2.6, 7.8], pale, 0.1, 0.1);
        },
        huts(frame) {
            const paint = linear(PAINT.hut);
            block(frame, [0, -1.2, 0], [3.2, 3.5, 2.6], paint);
            block(frame, [0, 2.3, 0], [3.8, 0.9, 3.4], dark, 1, 0, paint);
        },
        masts(frame) {
            // A camera platform on a clad scaffold tower.
            block(frame, [0, -1.2, 0], [2.2, 7.8, 2.2], steel, 0.7, 0.7);
            block(frame, [0, 6.6, 0], [2.8, 1.2, 2.8], linear(PAINT.hut));
        },
        houses(frame, k) {
            const length = 9 + chance(k, 21) * 5;
            const depth = 7.5 + chance(k, 22) * 3;
            const height = 3.2 + chance(k, 23) * 2.4;
            const wall = pick(PAINT.plaster, k, 24);
            const flatRoof = circuit.look?.terrain?.kind === 'sand';
            block(frame, [0, -3, 0], [length, height + 3, depth], wall);
            block(frame, [0, height, 0], [length + 0.6, flatRoof ? 0.5 : 2.8, depth + 0.8], flatRoof ? wall : pick(PAINT.roofs, k, 25), 1, +flatRoof, wall);
            // Two openings to the road: they make it a house, and at night they are its light.
            for (const u of [-0.25, 0.2]) {
                const [a, b, w] = [u * length - 0.7, u * length + 0.7, -depth / 2 - 0.05];
                face(frame, [[a, 0.9, w], [a, 2.3, w], [b, 2.3, w], [b, 0.9, w]], night ? own(lamp, 0.2) : dark);
            }
        },
        /**
         * A palm: a leaning trunk, fronds that rise and bend, and dry ones that
         * hang under them. By night each is there twice, back to back: the
         * unlit material shows front faces only.
         */
        palms(frame, k) {
            const trunk = scale(linear(PAINT.trunk), night ? 1 / 3 : 1);
            const green = linear(PAINT.palm);
            const members = light ? 3 : 3 + Math.floor(chance(k, 31) * 3);
            const [rising, hanging] = light ? [6, 4] : [8, 5];
            for (let n = 0; n < members; n++) {
                const m = k * 8 + n;
                const u = ((n + 0.5) / members - 0.5) * 17;
                const w = (chance(m, 32) - 0.5) * (isLine() ? 2.4 : 8);
                const x = frame.x + frame.ux * u + frame.wx * w;
                const z = frame.z + frame.uz * u + frame.wz * w;
                const at = { ...frame, x, z, y: ground(x, z) };
                const height = 6 + chance(m, 33) * 6;
                const lean = (chance(m, 35) - 0.5) * 1.4;
                const start = solid.indexCount;
                lathe(at, [[0.3, -0.8], [0.16, height, lean]], light ? 3 : 4, () => trunk);
                for (let f = 0; f < rising + hanging; f++) {
                    const dry = f >= rising;
                    const angle = ((dry ? (f + 0.5) / hanging : f / rising) + chance(m, 34)) * Math.PI * 2;
                    const long = 0.85 + 0.3 * chance(m * 13 + f, 36);
                    const point = (out, up, wide) => [lean + Math.cos(angle) * out * long - Math.sin(angle) * wide, height + up, Math.sin(angle) * out * long + Math.cos(angle) * wide];
                    const [bend, tip] = dry ? [[0.95, -0.25], [1.55, -2.4, 0]] : [[1.5, 0.75], [3, -0.75, 0]];
                    const [a, b, c] = [point(...bend, -0.27), point(...tip), point(...bend, 0.27)];
                    for (const leaf of light && (night || dry) ? [[point(0, 0, 0), a, b, c]] : [[point(0, 0, -0.08), a, c, point(0, 0, 0.08)], [a, b, c]]) {
                        face(at, leaf, scale(green, dry ? 0.6 : 1));
                        if (night) {
                            face(at, [leaf[0], ...leaf.slice(1).reverse()], scale(green, dry ? 0.6 : 1));
                        }
                    }
                }
                stood(solid, start, frame.i + Math.round(u / spacing), { at, tall: height, gap: 17 / members });
            }
        },
        boats(frame, k) {
            // Six sides drawn out along the keel: pointed at bow and stern.
            lathe(frame, [[1.25, -0.4], [1.6, 1.3], [0, 1.4]], 6, () => pale, 2.6 + chance(k, 41) * 1.6);
            block(frame, [-0.6, 1.3, 0], [3.6, 1.3, 1.9], seats, 0.8, 0.8);
        },
        lamps(frame) {
            block(frame, [0, -0.8, 0], [0.26, 10.8, 0.26], steel, 0.6, 0.6);
            block(frame, [0, 9.9, -0.5], [1.6, 0.4, 1.1], night ? own(lamp) : steel);
            if (night) {
                // The pool under it: a tenth of the lamp at most, fading into the dark land.
                lathe(frame, [[6, 0.16], [0, 0.16]], light ? 8 : 12, () => [own(soil(0.5), 0.05), own(lamp, 0.1)]);
            }
        },
    };

    const { base = 0x40582b, accent = base } = circuit.terrain ?? {};
    /** The land's own colour, `t` of the way from its base to its accent (terrain.js). */
    const soil = (t) => mix(linear(base), linear(accent), t);

    const KINDS = {
        /** gap: the height of the crest. */
        dune: () => mound(DUNE),
        /** gap: the height. Darker than the lawn, or a long one reads as a hill; by day in the lawn's own light (normalsOf), or its shaded side is black. */
        hedge: () => mound(HEDGE, scale(linear(circuit.foliage ?? 0x2f5233), night ? 0.55 : -0.55)),
        /**
         * gap: the least distance between two things behind the road; 0 is the
         * road alone, as wide as the strip: by day and past 15 m the pale
         * concrete of an old runway, on a street circuit the floor's tone.
         */
        road() {
            const outer = far;
            far = gap > 0 ? near + 5 : far;
            // Dimly lit at night: over the dark land, under a tenth of the maximum luminance.
            const paint = own(linear(!night && far - near > 15 ? (circuit.streetWalls ? PAINT.floor : PAINT.stone) : PAINT.road), night ? 1.5 : 1);
            band(8, (row) => [[near, far].map((edge) => {
                // On a low bank: between its corners the land can bulge.
                const frame = frameAt(row, edge);
                frame.y += 0.4;
                return [frame, paint];
            })]);
            far = outer;
            if (gap > 0) {
                strew(['trucks', 'trucks', 'trucks', 'tents', 'huts'], near + 7);
                place('masts', Math.round((first + last) / 2), Math.min(far, near + 11), 0);
            }
        },
        /** gap: the top's height over the road's own level, 0 is flush with it. On a street circuit it has the floor's tone: what stands behind the wire is as bright as the ground there. Its sides, where they turn from the sun, get a tenth of the light, all of it blue: a paler, warm stone, but on phones, whose sky is lighter. */
        wall() {
            const street = circuit.streetWalls;
            const stone = linear(street ? PAINT.floor : PAINT.stone);
            const shaded = street && !night && tier !== SCENERY_TIERS.phone ? linear(PAINT.shaded) : stone;
            band(8, (row, rise) => {
                const i = wrap(row);
                const [front, back] = [frameAt(row, near), frameAt(row, far)];
                const foot = Math.min(front.y, back.y) - 1;
                const top = Math.max(foot, ys[i] - side * (halfWidths[i] + near) * bankSlope[i] + gap * rise);
                // A high one stands before another street as a whole hillside: the light falls down it.
                const low = Math.max(0.6, 0.85 - (top - foot) / 80);
                const flank = (frame, w) => {
                    const paint = mix(stone, shaded, turned(frame, 0, w));

                    return [[{ ...frame, y: foot }, paint, low], [{ ...frame, y: top }, paint]];
                };
                const cap = [front, back].map((frame) => [{ ...frame, y: top }, stone]);
                return [flank(front, -1), cap, flank(back, 1).reverse()];
            });
        },
        /**
         * near, far: how far it reaches past the edge here and past the other
         * one, to the back of the wall that carries it there. No posts at the
         * road. gap: its underside over the road.
         */
        deck() {
            const row = Math.round((first + last) / 2);
            const half = halfWidths[wrap(row)];
            const frame = frameAt(row, -half);
            for (let r = first; r <= last; r++) {
                frame.y = Math.max(frame.y, ys[wrap(r)]);
            }
            frame.y += gap;
            const a = ((last - first) * spacing) / 2;
            const [back, front] = [-far - half, near + half];
            const walls = [[back + 3, far], [front - 3, near]].map(([w, reach]) => {
                const wall = { ...frame, x: frame.x + frame.wx * w, z: frame.z + frame.wz * w };
                return [wall, footprint(wall, 0, [a * 1.5, 5]).map(([x, z]) => [x, z, reach - 6])];
            });
            // With no room for one of them the deck would hang in the air.
            if (!clear(row, walls.reduce((why, [, corners]) => why ?? blocked(corners), null))) {
                return;
            }
            open(row);
            if (light) {
                block(frame, [0, 0, (back + front) / 2], [a * 2, 2.4, front - back], pale);
            } else {
                // Shanghai's two wings: a lens across the straight, white, with glass along both of its edges.
                const white = scale(pale, 1.12);
                const wing = [[0.56, 0, pale], [0.92, 1.7, scale(pale, 0.9)], [1, 2.5, scale(seats, 0.8)], [1, 4.3, white], [0.86, 4.9, white], [0.45, 6.3, white], [0, 6.7, white]];
                for (const way of [-1, 1]) {
                    for (let k = 0; k + 1 < wing.length; k++) {
                        const [[u, v, paint], [u2, v2]] = [wing[k], wing[k + 1]];
                        const strip = [[way * u * a, v, back], [way * u2 * a, v2, back], [way * u2 * a, v2, front], [way * u * a, v, front]];
                        face(frame, way > 0 ? strip : strip.reverse(), paint);
                    }
                }
                for (const [w, on] of [[back, 1], [front, -1]]) {
                    const edge = [...wing.map(([u, v]) => [-u * a, v, w]), ...wing.slice(0, -1).reverse().map(([u, v]) => [u * a, v, w])];
                    for (let k = 1; k + 1 < edge.length; k++) {
                        const cap = [edge[0], edge[k], edge[k + 1]];
                        face(frame, on > 0 ? cap : cap.reverse(), white);
                    }
                }
            }
            for (const [wall, corners] of walls) {
                const deep = frame.y - Math.min(...corners.map(([x, z]) => ground(x, z))) + 1;
                block(wall, [0, -deep, 0], [a * 1.5, deep, 5], pale);
                for (let up = 5; !light && up < deep - 3; up += 4.4) {
                    // Its floors: bands of glass round the tower.
                    block(wall, [0, -up, 0], [a * 1.5 + 0.12, 1.5, 5.12], scale(seats, 1.1));
                }
            }
            // Unlit from below: a lit underside is black against the sky.
            const flatHalf = light ? a : a * 0.56;
            face(frame, [[-flatHalf, 0, back], [flatHalf, 0, back], [flatHalf, 0, front], [-flatHalf, 0, front]], pale.map((c) => c * 0.6), flat);
        },
        ball: () => landmark((frame, length, depth) => {
            const radius = Math.min(length, depth) / 2;
            const belts = light ? 8 : 32;
            const profile = Array.from({ length: belts + 1 }, (_, k) => [Math.sin((k / belts) * Math.PI) * radius, gap - radius * (1 + Math.cos((k / belts) * Math.PI))]);
            // A lattice of two tones. By day greys; at night a still picture, violet at the foot over magenta to amber at the top, under a tenth of the maximum.
            const sky = [[0.03, 0.022, 0.1], [0.075, 0.028, 0.15], [0.15, 0.045, 0.1], [0.16, 0.085, 0.035]];
            const glow = (k, share) => own(mix(sky[Math.min(2, Math.floor((k / belts) * 3))], sky[Math.min(2, Math.floor((k / belts) * 3)) + 1], (k / belts) * 3 - Math.min(2, Math.floor((k / belts) * 3))), share);
            lathe(frame, profile, light ? 20 : 64, (k, s) => {
                const odd = (k + s) % 2;
                return night ? [glow(k, odd ? 0.97 : 1), glow(k + 1, odd ? 0.97 : 1)] : own(pale, odd ? 0.6 : 0.74);
            });
        }),
        bowl: () => landmark((frame, length, depth) => {
            const r = depth / 2;
            const sides = light ? 24 : 36;
            // Three bands, and an edge where the upper one stands out over the others.
            const inner = [[r * 0.7, gap * 0.94], [r * 0.66, gap * 0.75], [r * 0.42, 0.4]];
            // The desktop sees its floors: a plinth, white decks with a dark line of glass between them, a gap in the shade, the white canopy.
            const [outer, tones] = light
                ? [[[r * 0.95, -3], [r * 0.96, gap * 0.32], [r * 0.97, gap * 0.64], [r, gap * 0.68], [r, gap]], [0, 1, 1, 0]]
                : [[[r * 0.95, -3], [r * 0.95, gap * 0.1], [r * 0.955, gap * 0.25], [r * 0.955, gap * 0.31], [r * 0.96, gap * 0.45], [r * 0.96, gap * 0.51], [r * 0.965, gap * 0.63], [r * 0.93, gap * 0.7], [r, gap * 0.77], [r, gap]], [1, 0, 2, 0, 2, 0, 2, 0, 0]];
            const profile = [...outer, ...inner];
            // Each pair in the sun and in the shade: one paint for both was a single dark face from the shaded side.
            const bands = [light ? [0x7c8289, 0xd2d1cb] : [0x9aa1a8, 0xdddcd6], [0x5c6269, 0x8a8f95], [0x3f474f, 0x59636c]].map((pair) => pair.map(linear));
            const wall = (band, s) => {
                const angle = ((s + 0.5) / sides) * Math.PI * 2;

                return mix(...bands[band], (light ? 0.1 : 1) * turned(frame, Math.cos(angle), Math.sin(angle)));
            };
            lathe(frame, profile, sides, (k, s) => (k < tones.length ? wall(tones[k], s) : [pale, seats, seats][k - tones.length]), length / depth);
            for (const [a, c] of PLAN) {
                block(frame, [(a * length * 0.7) / 2, -2, c * r * 0.74], [2.2, gap * 1.35 + 2, 2.2], pale, 0.5, 0.5);
            }
        }),
        tower: () => landmark((frame, length, depth) => {
            const r = Math.min(length, depth) / 2;
            const strips = Math.max(2, Math.round(gap / 4.2)) * 2;
            // A shaft with a wide deck on top, or stacked round floors: a wall and a strip of glass each, lit at night.
            const profile = gap > r * 10
                ? [[r / 2, -2], [r * 0.38, gap * 0.84], [r, gap * 0.87], [r, gap * 0.92], [r * 0.3, gap * 0.95], [0, gap]]
                : [[r, -2], ...Array.from({ length: strips }, (_, k) => [r, (gap * (k + 1)) / strips]), [0, gap + r * 0.12]];
            lathe(frame, profile, light ? 8 : 14, (k) => (k % 2 === 0 ? pale : night ? [0.55, 0.42, 0.26] : dark));
        }),
        wheel: () => landmark((frame, length, depth) => {
            const r = length / 2 - 2;
            const hub = gap - length / 2;
            const at = (angle, out) => [Math.sin(angle) * out, hub + Math.cos(angle) * out, 0];
            // Flat steel, seen from both sides: the rim, the spokes and two legs a side.
            const sheet = (...points) => {
                face(frame, points, steel);
                face(frame, points.reverse(), steel);
            };
            const cabins = light ? 14 : 28;
            // At night its rim and spokes are lit, a still violet blue.
            const steel = night ? own([0.075, 0.07, 0.2]) : pale;
            const cabin = night ? own([0.13, 0.12, 0.17]) : seats;
            for (let k = 0; k < cabins; k++) {
                const [a, b] = [k, k + 1].map((n) => (n / cabins) * Math.PI * 2);
                sheet(at(a, r - 1.6), at(a, r), at(b, r), at(b, r - 1.6));
                sheet([0, hub, 0], at(a - 0.005, r), at(a + 0.005, r));
                const [u, v] = at(a, r + 1.6);
                block(frame, [u, v - 1.4, 0], [3.4, 2.8, 3], cabin);
            }
            for (const [a, c] of PLAN) {
                const [u, w] = [a * length * 0.24, (c * depth) / 2];
                sheet([u - 1, -2, w], [0, hub, 0], [u + 1, -2, w]);
            }
        }),
        /** gap: how far under the lowest road level of its stretch; circuits.js's beds set it where there are any. */
        water() {
            const { ring, y } = sheets.find((sheet) => sheet.row === current);
            const inner = inset(ring, 9);
            open(Math.round((first + last) / 2));
            // By day it carries a sixth of the sky's colour (with a third it was as grey as concrete), at night it is a dark plane; its shore fades into the land.
            const deep = own(night ? [0.02, 0.033, 0.056] : mix(linear(PAINT.water), linear(circuit.atmosphere.fogColor), 0.17));
            const line = (points, paint) => points.map(([x, z]) => flat.vertex(x, y, z, paint, gain));
            const shore = line(ring, soil(0.5));
            const edge = line(inner, deep);
            ring.forEach((_, k) => {
                const n = (k + 1) % ring.length;
                flat.tri(shore[k], shore[n], edge[n]);
                flat.tri(shore[k], edge[n], edge[k]);
            });
            // Earcut turns every triangle the same way whatever the ring's: looking down in x and z, so c goes before b.
            for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(vectors(inner), [])) {
                flat.tri(edge[a], edge[c], edge[b]);
            }
        },
    };

    /** The one large thing of a row, turned by its seed (degrees), on the ground at its middle. */
    const landmark = (draw) => {
        const row = Math.round((first + last) / 2);
        const size = [(last - first) * spacing, far - near];
        const edge = (near + far) / 2;
        const frame = frameAt(row, edge, (seed * Math.PI) / 180);
        // So long a footprint bends towards its own road in a curve, and a turned one points at it: its corners keep the near side's distance, or their own where that is less.
        const corners = footprint(frame, edge, size).map(([x, z, reach]) => [x, z, Math.min(near, reach)]);
        if (clear(row, blocked(corners))) {
            open(row);
            draw(frame, ...size);
        }
    };

    /** Reads a row into the variables the kinds use. */
    const read = (row) => {
        let from;
        let to;
        [, side, from, to, near, far, gap, , seed] = current = row;
        first = Math.round(from / spacing);
        last = Math.round(to / spacing) + (from > to ? count : 0);
        gain = night ? NIGHT_GAIN[row[0]] ?? 0.22 : 1;
    };

    /** A sheet without a shape: the strip from near to far, out along one shore and back along the other. */
    const shoreOf = () => {
        const line = (edge) => Array.from({ length: Math.floor((last - first) / 10) + 1 }, (_, n) => spot(first + n * 10, edge));
        return [...line(near), ...line(far).reverse()];
    };

    // Water first: everything else has to stand beside it, and boats on it. Monaco's harbour is trackDressing.js's sheet.
    if (circuit.landmark?.type === 'harbor') {
        const { along, side: out, dist, width, depth, waterY } = circuit.landmark;
        const p = pointAt(track, along);
        const corner = ([a, c]) => {
            const [u, w] = [(a * depth) / 2, out * dist + (c * width) / 2];
            return [p.x + p.tx * u + p.nx * w, p.z + p.tz * u + p.nz * w];
        };
        sheets.push({ ...boxed(PLAN.map(corner)), y: waterY });
    }
    for (const row of rows.filter(([kind]) => kind === 'water')) {
        read(row);
        let level = Infinity;
        for (let r = first; r <= last; r++) {
            level = Math.min(level, ys[wrap(r)] - gap);
        }
        sheets.push({ ...boxed(clockwise(row[9]?.map(([x, z]) => [x, -z]) ?? shoreOf())), y: circuit.waterBeds?.[0]?.waterY ?? level, row });
    }

    yield* rest();
    const roadside = look && tier !== SCENERY_TIERS.rescue
        ? nearGround([track, circuit, rows.filter((row) => !row[7] || row[7] & tier), look, light, tier, rooted, open, (to) => (side = to), spot, frameAt, face, ground, soil, linear, clear, rest, dark, seats, lamp, sow, stood])
        : null;
    yield* roadside?.rule() ?? [];
    for (const [among, row] of rows.entries()) {
        const [kind] = row;
        const make = KINDS[kind] ?? roadside?.kinds[kind] ?? (SHAPES[kind] && (() => strew([kind])));
        if (make && row[7] & tier) {
            read(row);
            sow(PLANTS[kind], row[7], among);
            yield* make(side, first, last, near, far, gap, seed) ?? [];
            sow();
            yield* rest();
        }
    }

    const group = new THREE.Group();
    group.name = 'scenery';
    const meshes = new Map();
    for (const set of [chunks, taken]) {
        for (const [unlitOne, builder] of set.flatMap((chunk) => [...chunk.entries()])) {
            if (builder.indexCount > 0) {
                const mesh = new THREE.Mesh(builder.build(!unlitOne), unlitOne ? unlit : lit);
                mesh.receiveShadow = true;
                mesh.visible = set === chunks;
                group.add(mesh);
                meshes.set(builder, mesh);
                yield* rest();
            }
        }
    }
    if (plants) {
        group.userData.plants = pieces.map((piece) => ({ ...piece, mesh: meshes.get(piece.mesh) }));
    }

    return group;
}

/** sceneryTasks in one go. */
export const buildScenery = (...args) => finish(sceneryTasks(...args));

/** The corners of a box in plan, counter-clockwise from the one nearest the road at the lower lap metre. */
const PLAN = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

/** Night: the share of its day colour a kind shows (0.22 for the rest). Everything unlit stays under a tenth of the maximum luminance. */
const NIGHT_GAIN = { palms: 0.55, hedge: 0.4, dune: 0.1, water: 0.06 };

/** A plan ring with its box. */
function boxed(ring) {
    const x = ring.map((p) => p[0]);
    const z = ring.map((p) => p[1]);

    return { ring, x0: Math.min(...x), x1: Math.max(...x), z0: Math.min(...z), z1: Math.max(...z) };
}

/** Whether two plan rings share any ground: crossing edges, or one inside the other. */
function overlap(a, b) {
    if (a.x0 > b.x1 || a.x1 < b.x0 || a.z0 > b.z1 || a.z1 < b.z0) {
        return false;
    }
    const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const edges = (ring, visit) => ring.some((p, k) => visit(p, ring[(k + 1) % ring.length]));

    return edges(a.ring, (p, q) => edges(b.ring, (r, s) => cross(p, q, r) * cross(p, q, s) < 0 && cross(r, s, p) * cross(r, s, q) < 0))
        || insideRing(a.ring[0][0], a.ring[0][1], b.ring)
        || insideRing(b.ring[0][0], b.ring[0][1], a.ring);
}

/** A plan ring for three's ShapeUtils. */
const vectors = (ring) => ring.map(([x, z]) => new THREE.Vector2(x, z));

/** The ring in the order whose triangles look up (+y). */
const clockwise = (ring) => (THREE.ShapeUtils.isClockWise(vectors(ring)) ? ring : [...ring].reverse());

/** A clockwise ring moved `metres` inwards, each corner along its bisector. */
function inset(ring, metres) {
    return ring.map(([x, z], k) => {
        const [xa, za] = ring[(k + ring.length - 1) % ring.length];
        const [xb, zb] = ring[(k + 1) % ring.length];
        const la = Math.hypot(x - xa, z - za) || 1;
        const lb = Math.hypot(xb - x, zb - z) || 1;
        // The two edges' inward normals.
        const nxs = (z - za) / la + (zb - z) / lb;
        const nzs = -(x - xa) / la - (xb - x) / lb;
        const reach = (metres * 2) / Math.max(1, nxs * nxs + nzs * nzs);

        return [x + nxs * reach, z + nzs * reach];
    });
}
