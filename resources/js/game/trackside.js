/**
 * Trackside barriers (step 7, W1.2): double-rail armco on posts along the
 * physical wall of every permanent circuit, and a concrete wall on the pit
 * straight.
 *
 * WHY: the sim stops the car on track.wallLeft/wallRight (track.js). On grass
 * and run-off that wall was invisible: the car stopped on nothing 6 m out, or
 * 10 m out behind a gravel trap. This draws the barrier exactly on that line,
 * so the barrier the player sees is the one the car hits. track.js already
 * ramps the wall between its kinds (limitWallSlope), and the rails follow
 * those funnels too. Nothing here feeds back into the sim.
 *
 * Where (barrierKinds):
 *   - street circuits: nothing (decor.js draws the street walls all round);
 *   - the tyre walls and Tecpro of the heavy corners: nothing, decor.js draws
 *     them on exactly those rows (barrierRanges, from − 6 … to + 6); a run
 *     that meets one tucks its end row 20 cm behind it;
 *   - decor's pit wall (pitLane.wallFrom … wallTo): nothing, likewise; the
 *     lane mouths either side of it get armco on the sim's wall there, which
 *     track.js ramps from the lane's outer edge into the pit wall's end;
 *   - the other side of the pit straight: concrete, 1 m over the road;
 *   - inside a hairpin where the wall line folds over the turn's centre, and
 *     wherever the line enters a stand or a building: nothing (the
 *     structure's own face is the barrier there);
 *   - on a crossover deck (decor.js, Suzuka's figure eight): nothing on the
 *     upper road, whose walls are the deck's parapets (BARRIER.decor), so no
 *     armco hangs over the lower road at its chase camera's height;
 *   - everywhere else: armco. A run that ends in the open dives into the
 *     ground over 3 m, flared away from the track (a buried end terminal),
 *     unless even that would reach into the corridor.
 *
 * Programs: every mesh is a plain THREE.Mesh (an InstancedMesh or BatchedMesh
 * would be a program variant of its own) on decor.js's wall materials
 * (wallMaterialsOf): the pit wall's concrete, itself on a plain Mesh, and
 * `steel`, which has the concrete's defines. So no tier links a new program.
 * The geometry carries position, normal, uv and color (itemSize 3) only.
 * Without those materials nothing is built: a stand-in material could be a
 * new program on some tier.
 *
 * Draw calls: one steel mesh per TRACKSIDE_CHUNK_ROWS rows (both sides
 * merged) plus a concrete one where the pit straight's wall runs, so frustum
 * and shadow culling keep working per chunk. Phones cast no shadow; they and
 * the rescue tier (`light`) get a lighter rail profile with a post every
 * other row.
 *
 * Lazy chunk: Game.js imports it alongside the track textures and attaches
 * the group before the warm-up, so its draws link behind the loading screen.
 * The roadside scenery (scenery.js) and the chicanes' sausage kerbs
 * (sausageKerbs.js, instanced) ride in it since step 7 W6: every circuit
 * fetches this chunk already, so they cost no request of their own.
 */

import * as THREE from 'three';
import { wallMaterialsOf } from './decor.js';
import { grandstandRings, vergeHeight } from './mesh.js';
import { addSausageKerbs } from './sausageKerbs.js';
import { MeshBuilder, attachSceneryTasks, finish, grow, insideRing, linear } from './scenery.js';
import { curvatureRanges } from './sim.js';

/** Row kinds per side (barrierKinds). `decor`: a tyre wall or Tecpro drawn by decor.js. */
export const BARRIER = Object.freeze({ none: 0, armco: 1, concrete: 2, decor: 3 });

/** Rows per merged mesh, as decor.js chunks its walls (~480 m at 4 m rows). */
export const TRACKSIDE_CHUNK_ROWS = 120;

/**
 * Armco, metres. Two W-beams 0.31 m tall whose crests lie on the wall line
 * (depth 0) and whose flanks sit up to 5 cm behind it; heights are over the
 * ground at the wall line.
 */
export const ARMCO = Object.freeze({
    rails: Object.freeze([0.38, 0.72]),
    /** W-beam sections, [depth behind the wall line, height within the rail]. */
    profile: Object.freeze([[0.05, 0], [0, 0.075], [0.045, 0.155], [0, 0.235], [0.05, 0.31]]),
    phoneProfile: Object.freeze([[0.04, 0], [0, 0.155], [0.04, 0.31]]),
    /** Posts behind the rails: centre depth, half sizes along / across, top, how deep they go in. */
    post: Object.freeze({ depth: 0.2, along: 0.05, across: 0.075, top: 0.98, sink: 0.5 }),
    /** How far behind a decor barrier the run's end row steps. */
    tuck: 0.2,
    /** A run's open end: this far on along the end row's tangent, the first of `out` further out that is clear, and down (the upper rail's top buried). */
    flare: Object.freeze({ along: 3, out: Object.freeze([0.5, 1, 1.5]), sink: 1.1 }),
    colour: 0xa9afb5,
    postColour: 0x6e747b,
});

/**
 * The pit straight's wall: 1 m over the road level at the wall line, 25 cm
 * thick, its face 3 cm behind the line so the joints (decor.js's pit wall
 * look: a 6 cm dark strip every 3 m) sit on it, never inside the corridor.
 */
export const CONCRETE_WALL = Object.freeze({
    top: 1.0,
    thickness: 0.25,
    face: 0.03,
    sink: 0.4,
    joint: 3,
    colourTop: 0x9b9d9a,
    colourBottom: 0x7c7f80,
    colourJoint: 0x3f4143,
});

/** How far behind the wall line the deepest barrier part reaches (a post's back, the wall's rear face). */
const DEPTH = 0.3;

/** Metres within which another row nearly ties for the nearest (shortfall). */
const NEAR_TIE = 0.3;

/** A chord bulge (m) past which a segment gets a ring halfway (midFrame). */
const MID_RING_SAG = 0.03;

/**
 * |sin| of the angle between each row's wall line and the chord under which
 * midFrame cannot find MID_RING_SAG: the lines then meet at most ~chord/2 ×
 * 0.01 (2 cm at 4 m rows) out of it. Most rows skip its bisections.
 */
const MID_RING_TURN = 0.01;

/** The lowest verge layer (mesh.js Y.grassLow): the ground a post stands in. */
const GROUND_LAYER = -0.12;

/**
 * Which barrier each row gets, per side. Mirrors track.js buildWallOffsets
 * and decor.js (barrierRanges, buildPitComplex); reads only what the track
 * already carries.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {{left: Uint8Array, right: Uint8Array}} BARRIER kind per row; left = −normal
 */
export function barrierKinds(track, circuit) {
    const { count } = track;
    const kinds = { left: new Uint8Array(count), right: new Uint8Array(count) };
    if (circuit?.streetWalls === true) {
        return kinds;
    }
    kinds.left.fill(BARRIER.armco);
    kinds.right.fill(BARRIER.armco);
    const set = (from, to, side, kind) => {
        const table = side > 0 ? kinds.right : kinds.left;
        for (let r = from; r <= to; r++) {
            table[((r % count) + count) % count] = kind;
        }
    };

    const pit = track.pitLane;
    if (pit) {
        set(pit.from, pit.to, -pit.sign, BARRIER.concrete);
        // decor.js buildPitComplex's wall, on the sim's (pitLane.half + 2.1).
        set(pit.wallFrom, pit.wallTo, pit.sign, BARRIER.decor);
    }
    // decor.js builds tyre walls or Tecpro unless the circuit has no run-off
    // (an unset runoff is gravel, as in track.js).
    if (circuit?.runoff !== 'none') {
        for (const range of curvatureRanges(track, 0.022, 4)) {
            set(range.from - 6, range.to + 6, -range.side, BARRIER.decor);
        }
    }
    // A wall point the sim reads as inside the corridor (it projects onto
    // another row, whose wall is further out) is no barrier: inside tight
    // turns the offset line folds over itself there, and the other rows'
    // points already draw the barrier the car meets. The barrier's back (its
    // posts, the wall's rear face) must be clear too.
    for (const side of [-1, 1]) {
        const table = side > 0 ? kinds.right : kinds.left;
        for (let i = 0; i < count; i++) {
            if (table[i] !== BARRIER.decor && insideCorridor(track, i, side)) {
                table[i] = BARRIER.none;
            }
        }
    }

    return kinds;
}

/**
 * Whether row `i`'s barrier on `side` (its section from the crest to the
 * posts) reaches into the drivable corridor as the sim reads it
 * (shortfall), with 1 cm of slack.
 *
 * @param {import('./track.js').Track} track
 * @param {number} i
 * @param {number} side
 * @param {number} [extra] Metres further out than the wall (a tucked run end)
 * @returns {boolean}
 */
export function insideCorridor(track, i, side, extra = 0) {
    const wall = side > 0 ? track.wallRight : track.wallLeft;
    // The barrier's cross-section: the crest, the rail flanks, the posts.
    for (const depth of [0, 0.05, 0.15, DEPTH]) {
        const offset = side * (wall[i] + extra + depth);
        if (shortfall(track, track.xs[i] + track.nx[i] * offset, track.zs[i] + track.nz[i] * offset, i, side) > 0.01) {
            return true;
        }
    }

    return false;
}

/**
 * How far a plan point near row `hint` sits inside the corridor as the sim
 * reads it (≤ 0: on or past the wall): track.js projectOnTrack's nearest
 * centreline point over the ±10-row window a car there searches, the lateral
 * along that point's normal against sim.js sampleCyclic's wall on that side.
 * A point within NEAR_TIE of a Voronoi boundary is judged by every row that
 * nearly ties too: on the inside of a hairpin a few centimetres decide which
 * row (and wall) holds the car there.
 *
 * @param {import('./track.js').Track} track
 * @param {number} x
 * @param {number} z
 * @param {number} hint
 * @param {number} side The side the point should be on
 * @returns {number} Metres inside (a point on the far side of the track: 1)
 */
function shortfall(track, x, z, hint, side) {
    const { xs, zs, nx, nz, tx, tz, count, spacing } = track;
    let bestSq = Infinity;
    for (let k = hint - 10; k < hint + 10; k++) {
        const r = ((k % count) + count) % count;
        bestSq = Math.min(bestSq, (x - xs[r]) ** 2 + (z - zs[r]) ** 2);
    }
    const tie = (Math.sqrt(bestSq) + NEAR_TIE) ** 2;
    let worst = -Infinity;
    for (let k = hint - 10; k < hint + 10; k++) {
        const r = ((k % count) + count) % count;
        if ((x - xs[r]) ** 2 + (z - zs[r]) ** 2 > tie) {
            continue;
        }
        const lateral = (x - xs[r]) * nx[r] + (z - zs[r]) * nz[r];
        const steps = ((x - xs[r]) * tx[r] + (z - zs[r]) * tz[r]) / spacing;
        const base = Math.floor(steps);
        const values = lateral > 0 ? track.wallRight : track.wallLeft;
        const a = values[(((r + base) % count) + count) % count];
        const b = values[(((r + base + 1) % count) + count) % count];
        worst = Math.max(worst, Math.sign(lateral) !== side ? 1 : a + (b - a) * (steps - base) - Math.abs(lateral));
    }

    return worst;
}

/**
 * Between two rows the sim's wall is two straight lines: a point nearest to
 * row i is held at row i's lateral against the wall sampled along row i's
 * tangent, and likewise for row j. On the outside of a turn they meet at the
 * rows' bisector further out than the chord between the rows' wall points
 * (up to 0.7 m at Suzuka's kinks). When that corner stands MID_RING_SAG or
 * more out of the chord, `out` becomes a frame at the corner (the bisector
 * point outside both lines) and this returns true; the chords to it then stay
 * outside both lines.
 *
 * @param {import('./track.js').Track} track
 * @param {{heightAt: (x: number, z: number) => number}|null} sampler
 * @param {number} i
 * @param {number} j i + 1, wrapped
 * @param {number} side
 * @param {object} out rowFrame's frame (its `metres` already set)
 * @returns {boolean}
 */
function midFrame(track, sampler, i, j, side, out) {
    const { xs, zs, nx, nz, tx, tz, count, spacing } = track;
    const wall = side > 0 ? track.wallRight : track.wallLeft;
    // Each row's wall line runs along its tangent, tilted by the ramp between
    // the rows (sampleCyclic interpolates the wall along the tangent).
    const chordX = xs[j] + nx[j] * side * wall[j] - xs[i] - nx[i] * side * wall[i];
    const chordZ = zs[j] + nz[j] * side * wall[j] - zs[i] - nz[i] * side * wall[i];
    const ramp = (side * (wall[j] - wall[i])) / spacing;
    const scale = Math.hypot(chordX, chordZ) * Math.hypot(1, ramp);
    const off = (r) => Math.abs(chordX * (tz[r] + nz[r] * ramp) - chordZ * (tx[r] + nx[r] * ramp)) / scale;
    if (off(i) < MID_RING_TURN && off(j) < MID_RING_TURN) {
        return false;
    }
    // The bisector of the two centreline points, pointing out on this side.
    const cx = (xs[i] + xs[j]) / 2;
    const cz = (zs[i] + zs[j]) / 2;
    let dx = zs[i] - zs[j];
    let dz = xs[j] - xs[i];
    const len = Math.hypot(dx, dz) || 1;
    const flip = (dx * (nx[i] + nx[j]) + dz * (nz[i] + nz[j])) * side < 0 ? -1 : 1;
    dx = (dx / len) * flip;
    dz = (dz / len) * flip;
    // How far out along the bisector a row's wall line crosses it (bisection:
    // at the centreline the point is inside, 40 m out it is past any wall).
    const reach = (row) => {
        let lo = 0;
        let hi = 40;
        for (let step = 0; step < 24; step++) {
            const s = (lo + hi) / 2;
            const qx = cx + dx * s - xs[row];
            const qz = cz + dz * s - zs[row];
            const steps = (qx * tx[row] + qz * tz[row]) / spacing;
            const base = Math.floor(steps);
            const w0 = wall[(((row + base) % count) + count) % count];
            const w1 = wall[(((row + base + 1) % count) + count) % count];
            const outside = side * (qx * nx[row] + qz * nz[row]) >= w0 + (w1 - w0) * (steps - base);
            if (outside) {
                hi = s;
            } else {
                lo = s;
            }
        }
        return hi;
    };
    let s = Math.max(reach(i), reach(j));
    // Inside a tight turn a third row can be nearer than i and j: push on
    // until the sim reads the corner (and the rails' flanks) outside.
    for (let pass = 0; pass < 6; pass++) {
        let short = 0;
        for (const depth of [0, 0.05]) {
            short = Math.max(short, shortfall(track, cx + dx * (s + depth), cz + dz * (s + depth), i, side));
        }
        if (short <= 0.002) {
            break;
        }
        s += short + 0.005;
    }
    const x = cx + dx * s;
    const z = cz + dz * s;
    // How far the corner stands out of the chord between the rows' wall points.
    const mx = (xs[i] + nx[i] * side * wall[i] + xs[j] + nx[j] * side * wall[j]) / 2;
    const mz = (zs[i] + nz[i] * side * wall[i] + zs[j] + nz[j] * side * wall[j]) / 2;
    if ((x - mx) * dx + (z - mz) * dz < MID_RING_SAG) {
        return false;
    }
    // The frame at the corner: row i's verge rule at its lateral there; the
    // ring's depth runs along the bisector.
    rowFrame(track, sampler, i, side, Math.abs((x - xs[i]) * nx[i] + (z - zs[i]) * nz[i]), out.metres, out);
    out.x = x;
    out.z = z;
    out.nx = dx * side;
    out.nz = dz * side;
    out.tx = (tx[i] + tx[j]) / 2;
    out.tz = (tz[i] + tz[j]) / 2;

    return true;
}

/**
 * Footprints a barrier must not run through (plan view, [x, z] rings): the
 * OSM stands, the OSM buildings mesh.js drew (their `userData.sight` rings)
 * and the procedural stands. Where the wall line enters one, the structure's
 * own face is the barrier.
 *
 * @param {THREE.Object3D} trackGroup mesh.js buildTrackMeshes
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {Array<Array<[number, number]>>}
 */
export function tracksideObstacles(trackGroup, track, circuit) {
    const rings = [...(track.landmarks?.grandstands ?? [])];
    trackGroup.traverse((object) => {
        rings.push(...(object.userData.sight?.rings ?? []));
    });
    if (circuit) {
        // mesh.js placed them against decor's pit range (track.pitLane's rows).
        rings.push(...grandstandRings(track, circuit, trackGroup.userData.pitRange ?? { from: 0, to: 0, sign: 1 }));
    }

    return rings.filter((ring) => Array.isArray(ring) && ring.length >= 3);
}

/**
 * Builds the barriers for a built track group and adds them to it: the
 * sampler, the obstacles and decor's wall materials all come from the group.
 * Where the chicanes have sausage kerbs, they stand in the barriers' group.
 * Then the scenery of the track file's own rows, in a group of its own.
 * Game.js's whole wiring. It comes in tasks: the barriers are the first,
 * the scenery yields as often as it has to (scenery.js TASK).
 *
 * @param {THREE.Object3D} trackGroup
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} lowPower Phones: no shadow, the light profile
 * @param {boolean} [light] The light profile without dropping the shadow (the rescue tier)
 * @param {{scenery?: Array<Array>, near?: object}|null} [landmarks] The track file's landmarks as they came (scenery.js reads its rows and its rule)
 * @param {{mine?: string[]}|null} [plants] The nature's question for the list of plants, and the kinds it draws itself (scenery.js sceneryTasks)
 * @returns {Generator<undefined, THREE.Group>} The barriers
 */
export function* tracksideTasks(trackGroup, track, circuit, lowPower, light = lowPower, landmarks = null, plants = null) {
    const obstacles = tracksideObstacles(trackGroup, track, circuit);
    const group = buildTrackside(track, circuit, {
        lowPower,
        light,
        sampler: trackGroup.userData.sampler ?? null,
        materials: wallMaterialsOf(trackGroup),
        obstacles,
        decks: (trackGroup.userData.crossings ?? []).map((crossing) => crossing.deck).filter(Boolean),
    });
    trackGroup.add(group);
    if (circuit.sausageKerbs) {
        trackGroup.userData.disposables?.push(...addSausageKerbs(group, track, !lowPower));
    }
    // After the barriers: a bad row then costs the scenery, not the walls the car hits (Game.js only warns).
    yield* attachSceneryTasks(trackGroup, track, circuit, landmarks, lowPower, obstacles, plants);

    return group;
}

/** tracksideTasks in one go. */
export const attachTrackside = (...args) => finish(tracksideTasks(...args));

/**
 * Builds the barriers: an empty group when there is nothing to draw or no
 * material to draw it with. `userData.trackside` holds the counts.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{
 *   lowPower?: boolean,
 *   light?: boolean,
 *   sampler?: {heightAt: (x: number, z: number) => number}|null,
 *   materials?: {concrete?: THREE.Material, steel?: THREE.Material}|null,
 *   obstacles?: Array<Array<[number, number]>>,
 *   decks?: Array<import('./decor.js').CrossoverDeck>,
 * }} [options] lowPower: no shadow and the light profile; light (default lowPower): the light profile;
 *   decks: decor's crossover decks (their parapets are the upper road's barrier)
 * @returns {THREE.Group}
 */
export function buildTrackside(track, circuit, options = {}) {
    const group = new THREE.Group();
    group.name = 'trackside';
    const stats = { armcoRows: 0, concreteRows: 0, posts: 0, midRings: 0, tucks: 0, ends: 0, triangles: 0, meshes: 0 };
    group.userData.trackside = stats;
    const steel = options.materials?.steel ?? null;
    const concrete = options.materials?.concrete ?? null;
    if (!steel || !concrete) {
        return group;
    }

    const lowPower = options.lowPower === true;
    const light = options.light ?? lowPower;
    const sampler = options.sampler ?? null;
    const kinds = barrierKinds(track, circuit);
    clearObstructed(track, kinds, options.obstacles ?? []);
    leaveToDecks(track, kinds, options.decks ?? []);
    const { count, spacing } = track;
    const profile = light ? ARMCO.phoneProfile : ARMCO.profile;
    const postEvery = light ? 2 : 1;
    // [chunk index] → builder, one table per kind (armco on steel, concrete).
    const chunks = { [BARRIER.armco]: [], [BARRIER.concrete]: [] };
    const chunkOf = (kind, row) => (chunks[kind][Math.floor(row / TRACKSIDE_CHUNK_ROWS)] ??= new ChunkBuilder());
    const drawable = (kind) => kind === BARRIER.armco || kind === BARRIER.concrete;
    const frame = { x: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0, ground: 0, road: 0, metres: 0 };

    for (const side of [-1, 1]) {
        const table = side > 0 ? kinds.right : kinds.left;
        const wall = side > 0 ? track.wallRight : track.wallLeft;
        // The ring at the end of the last segment: the next segment of the same
        // run shares it (smooth rails along the track); a new chunk, kind or
        // tuck starts a fresh one.
        let open = null;
        const ring = (chunk, kind, row, i, offset) => {
            rowFrame(track, sampler, i, side, offset, row * spacing, frame);
            return kind === BARRIER.armco ? chunk.railRing(frame, side, profile) : chunk.wallRing(frame, side);
        };
        // An armco run's open end at row `row`: ARMCO.flare.along metres on
        // along the row's own tangent (`step` ±1) the rails are flared out
        // and buried, unless that point is inside the corridor. (The next
        // row's frame, inside a hairpin, put the buried end under the last
        // ring: a near-vertical strip.)
        const flare = (chunk, endRing, row, step) => {
            const { along, sink } = ARMCO.flare;
            // Inside a turn the tangent leads back towards the track: flare
            // further out until the end is clear of the corridor.
            const clear = ARMCO.flare.out.find((out) => {
                rowFrame(track, sampler, row, side, wall[row] + out, row * spacing + step * along, frame);
                frame.x += frame.tx * step * along;
                frame.z += frame.tz * step * along;
                return [0, 0.05].every((depth) => shortfall(track, frame.x + frame.nx * side * depth, frame.z + frame.nz * side * depth, row, side) <= 0.01);
            });
            if (clear === undefined) {
                return;
            }
            if (sampler) {
                frame.ground = Math.max(vergeHeight(track, row, side * (wall[row] + clear), GROUND_LAYER), sampler.heightAt(frame.x, frame.z));
            }
            frame.ground -= sink;
            const buried = chunk.railRing(frame, side, profile);
            if (step > 0) {
                chunk.connect(endRing, buried);
            } else {
                chunk.connect(buried, endRing);
            }
            stats.ends++;
        };

        for (let i = 0; i < count; i++) {
            const j = (i + 1) % count;
            const a = table[i];
            const b = table[j];
            if (a === BARRIER.armco) {
                stats.armcoRows++;
                // Not on a lone row (its neighbours cleared): a post with no rail.
                const prev = table[(i - 1 + count) % count];
                const lone = b === BARRIER.none && prev === BARRIER.none;
                if (i % postEvery === 0 && !lone) {
                    rowFrame(track, sampler, i, side, wall[i], i * spacing, frame);
                    chunkOf(BARRIER.armco, i).post(frame, side);
                    stats.posts++;
                }
            } else if (a === BARRIER.concrete) {
                stats.concreteRows++;
            }

            // The segment i → i + 1 takes the kind of its drawable end; one
            // that ends on a decor barrier tucks that end behind it, unless the
            // tucked point is inside the corridor (the sim's wall ramps down
            // where the tyre wall ends; inside a turn that point folds).
            const tucks = (k, row) => k === BARRIER.decor && !insideCorridor(track, row, side, ARMCO.tuck);
            const kind = drawable(a) && (drawable(b) || tucks(b, j)) ? a : drawable(b) && tucks(a, i) ? b : BARRIER.none;
            if (kind === BARRIER.none) {
                if (a === BARRIER.armco && open?.kind === BARRIER.armco && open.row === i) {
                    flare(open.chunk, open.ring, i, 1);
                }
                open = null;
                continue;
            }
            const chunk = chunkOf(kind, i);
            const tuckA = a === BARRIER.decor ? ARMCO.tuck : 0;
            const tuckB = b === BARRIER.decor ? ARMCO.tuck : 0;
            stats.tucks += (tuckA !== 0) + (tuckB !== 0);
            if (open === null || open.chunk !== chunk || open.kind !== kind || open.row !== i || tuckA !== 0) {
                const before = table[(i - 1 + count) % count];
                const fresh = open === null;
                open = { chunk, kind, row: i, ring: ring(chunk, kind, i, i, wall[i] + tuckA) };
                if (kind === BARRIER.concrete && (before !== BARRIER.concrete || tuckA !== 0)) {
                    chunk.wallEnd(open.ring);
                }
                if (fresh && kind === BARRIER.armco && tuckA === 0 && !drawable(before)) {
                    flare(chunk, open.ring, i, -1);
                }
            }
            const next = ring(chunk, kind, i + 1, j, wall[j] + tuckB);
            frame.metres = (i + 0.5) * spacing;
            if (tuckA === 0 && tuckB === 0 && midFrame(track, sampler, i, j, side, frame)) {
                const mid = kind === BARRIER.armco ? chunk.railRing(frame, side, profile) : chunk.wallRing(frame, side);
                chunk.connect(open.ring, mid);
                if (kind === BARRIER.concrete) {
                    chunk.joints(open.ring, mid, side);
                }
                open.ring = mid;
                stats.midRings++;
            }
            chunk.connect(open.ring, next);
            if (kind === BARRIER.concrete) {
                chunk.joints(open.ring, next, side);
                if (b !== BARRIER.concrete || tuckB !== 0) {
                    chunk.wallEnd(next);
                }
            }
            open = { chunk, kind, row: i + 1, ring: next };
        }
    }

    for (const [kind, material] of [[BARRIER.armco, steel], [BARRIER.concrete, concrete]]) {
        for (const chunk of chunks[kind]) {
            if (!chunk || chunk.indexCount === 0) {
                continue;
            }
            const mesh = new THREE.Mesh(chunk.build(), material);
            mesh.name = 'trackside';
            mesh.castShadow = !lowPower;
            mesh.receiveShadow = true;
            stats.triangles += chunk.indexCount / 3;
            stats.meshes++;
            group.add(mesh);
        }
    }

    return group;
}

/**
 * Clears the rows whose wall point lies inside one of the rings.
 *
 * @param {import('./track.js').Track} track
 * @param {{left: Uint8Array, right: Uint8Array}} kinds
 * @param {Array<Array<[number, number]>>} rings
 */
function clearObstructed(track, kinds, rings) {
    // Flat [minX, minZ, maxX, maxZ] per ring: destructuring a box array per
    // row and ring was most of the build (Spa: 175 rings × 3.5k rows).
    const boxes = new Float64Array(rings.length * 4);
    rings.forEach((ring, r) => {
        boxes.set([Infinity, Infinity, -Infinity, -Infinity], r * 4);
        for (const [x, z] of ring) {
            boxes[r * 4] = Math.min(boxes[r * 4], x);
            boxes[r * 4 + 1] = Math.min(boxes[r * 4 + 1], z);
            boxes[r * 4 + 2] = Math.max(boxes[r * 4 + 2], x);
            boxes[r * 4 + 3] = Math.max(boxes[r * 4 + 3], z);
        }
    });
    for (const side of [-1, 1]) {
        const table = side > 0 ? kinds.right : kinds.left;
        const wall = side > 0 ? track.wallRight : track.wallLeft;
        for (let i = 0; i < track.count; i++) {
            if (table[i] !== BARRIER.armco && table[i] !== BARRIER.concrete) {
                continue;
            }
            const x = track.xs[i] + track.nx[i] * side * wall[i];
            const z = track.zs[i] + track.nz[i] * side * wall[i];
            for (let r = 0; r < rings.length; r++) {
                const b = r * 4;
                if (x >= boxes[b] && x <= boxes[b + 2] && z >= boxes[b + 1] && z <= boxes[b + 3] && insideRing(x, z, rings[r])) {
                    table[i] = BARRIER.none;
                    break;
                }
            }
        }
    }
}

/**
 * Rows whose wall point lies on a crossover deck (plan, inside its
 * rectangle, and at its road's level: the lower road under it keeps its
 * barrier) become BARRIER.decor: the deck's parapet stands on that wall, so
 * a run that meets it tucks its end behind it as at a tyre wall.
 *
 * @param {import('./track.js').Track} track
 * @param {{left: Uint8Array, right: Uint8Array}} kinds
 * @param {Array<import('./decor.js').CrossoverDeck>} decks
 */
function leaveToDecks(track, kinds, decks) {
    for (const deck of decks) {
        for (const side of [-1, 1]) {
            const table = side > 0 ? kinds.right : kinds.left;
            const wall = side > 0 ? track.wallRight : track.wallLeft;
            for (let i = 0; i < track.count; i++) {
                if (Math.abs(track.ys[i] - deck.road) > 1.5) {
                    continue;
                }
                const dx = track.xs[i] + track.nx[i] * side * wall[i] - deck.x;
                const dz = track.zs[i] + track.nz[i] * side * wall[i] - deck.z;
                const along = dx * deck.dirX + dz * deck.dirZ;
                const across = dx * deck.dirZ - dz * deck.dirX;
                if (Math.abs(along) <= deck.halfAlong && Math.abs(across) <= deck.halfAcross) {
                    table[i] = BARRIER.decor;
                }
            }
        }
    }
}

/**
 * The frame of row `i` at `offset` metres out on `side`: the point, the
 * track's tangent and normal, the visible ground (verge or terrain, whichever
 * is higher), the road level carried across (banking) and the lap metres.
 *
 * @param {import('./track.js').Track} track
 * @param {{heightAt: (x: number, z: number) => number}|null} sampler
 * @param {number} i
 * @param {number} side
 * @param {number} offset
 * @param {number} metres Lap metres of the ring (continuous across row 0)
 * @param {object} out
 */
function rowFrame(track, sampler, i, side, offset, metres, out) {
    const lateral = side * offset;
    out.nx = track.nx[i];
    out.nz = track.nz[i];
    out.tx = track.tx[i];
    out.tz = track.tz[i];
    out.x = track.xs[i] + out.nx * lateral;
    out.z = track.zs[i] + out.nz * lateral;
    const verge = vergeHeight(track, i, lateral, GROUND_LAYER);
    out.ground = sampler ? Math.max(verge, sampler.heightAt(out.x, out.z)) : verge;
    out.road = track.ys[i] - lateral * track.bankSlope[i];
    out.metres = metres;
}

/**
 * One chunk's geometry: rings of vertices across a barrier at a row, joined
 * strip by strip from row to row, plus loose quads (posts, joints, ends).
 */
class ChunkBuilder extends MeshBuilder {
    constructor() {
        super();
        this.uvs = new Float32Array(2 * 4096);
    }

    vertex(x, y, z, u, v, hex, shade = 1) {
        const n = super.vertex(x, y, z, linear(hex), shade);
        if (n * 2 === this.uvs.length) {
            this.uvs = grow(this.uvs);
        }
        this.uvs[n * 2] = u;
        this.uvs[n * 2 + 1] = v;

        return n;
    }

    /**
     * The rails' sections at a row, one strip per rail. u: lap metres / 2
     * (the concrete detail maps tile every 2 m, decor.js wallGeometry).
     *
     * @returns {{strips: number[][]}}
     */
    railRing(frame, side, profile) {
        const strips = [];
        for (const base of ARMCO.rails) {
            const strip = [];
            for (let k = 0; k < profile.length; k++) {
                const [depth, height] = profile[k];
                const lateral = side * depth;
                // The rail's lower edge a touch darker: a cheap contact shade.
                strip.push(this.vertex(frame.x + frame.nx * lateral, frame.ground + base + height, frame.z + frame.nz * lateral, frame.metres / 2, (base + height) / 2, ARMCO.colour, k === 0 ? 0.82 : 1));
            }
            strips.push(strip);
        }

        return { strips };
    }

    /**
     * The wall's section at a row: front face, cap and back face, each edge
     * with vertices of its own so the faces stay flat-lit, plus the corners of
     * an end face for a run that starts or stops here.
     *
     * @returns {{strips: number[][], end: number[], frame: object}}
     */
    wallRing(frame, side) {
        const { top, thickness, face, sink, colourTop, colourBottom } = CONCRETE_WALL;
        const high = frame.road + top;
        const low = Math.min(frame.ground, frame.road) - sink;
        const front = side * face;
        const back = side * (face + thickness);
        const u = frame.metres / 2;
        const at = (lateral, y, v, hex) => this.vertex(frame.x + frame.nx * lateral, y, frame.z + frame.nz * lateral, u, v, hex);

        return {
            strips: [
                [at(front, low, 0, colourBottom), at(front, high, 1, colourTop)],
                [at(front, high, 0, colourTop), at(back, high, 0.125, colourTop)],
                [at(back, high, 1, colourTop), at(back, low, 0, colourBottom)],
            ],
            end: [at(front, low, 0, colourBottom), at(front, high, 1, colourTop), at(back, high, 1, colourTop), at(back, low, 0, colourBottom)],
            frame: { ...frame, high, low },
        };
    }

    /** Joins two rings of one kind, strip by strip. */
    connect(from, to) {
        for (let s = 0; s < from.strips.length; s++) {
            const a = from.strips[s];
            const b = to.strips[s];
            for (let k = 0; k + 1 < a.length; k++) {
                this.tri(a[k], b[k], a[k + 1]);
                this.tri(a[k + 1], b[k], b[k + 1]);
            }
        }
    }

    /** Closes a concrete run with its end face. */
    wallEnd(ring) {
        const [a, b, c, d] = ring.end;
        this.tri(a, b, c);
        this.tri(a, c, d);
    }

    /**
     * The joints of the wall between two rings: a 6 cm dark strip every
     * CONCRETE_WALL.joint lap metres in [from, to), on the wall line.
     */
    joints(from, to, side) {
        const a = from.frame;
        const b = to.frame;
        const step = CONCRETE_WALL.joint;
        for (let m = Math.ceil(a.metres / step) * step; m < b.metres; m += step) {
            const f = (m - a.metres) / (b.metres - a.metres);
            const x = a.x + (b.x - a.x) * f;
            const z = a.z + (b.z - a.z) * f;
            const low = a.low + (b.low - a.low) * f;
            const high = a.high + (b.high - a.high) * f;
            const dx = (b.x - a.x) / Math.hypot(b.x - a.x, b.z - a.z);
            const dz = (b.z - a.z) / Math.hypot(b.x - a.x, b.z - a.z);
            const quad = [[-1, low], [1, low], [1, high], [-1, high]].map(([s, y]) => this.vertex(x + dx * s * 0.03, y, z + dz * s * 0.03, m / 2, 0, CONCRETE_WALL.colourJoint));
            this.tri(quad[0], quad[1], quad[2]);
            this.tri(quad[0], quad[2], quad[3]);
        }
    }

    /** One post behind the rails at the frame's row: four flat faces. */
    post(frame, side) {
        const { depth, along, across, top, sink } = ARMCO.post;
        const centre = side * depth;
        const y0 = frame.ground - sink;
        const y1 = frame.ground + top;
        const corners = [[-along, -across], [along, -across], [along, across], [-along, across]];
        for (let f = 0; f < 4; f++) {
            const [a0, c0] = corners[f];
            const [a1, c1] = corners[(f + 1) % 4];
            const x0 = frame.x + frame.tx * a0 + frame.nx * (centre + c0);
            const z0 = frame.z + frame.tz * a0 + frame.nz * (centre + c0);
            const x1 = frame.x + frame.tx * a1 + frame.nx * (centre + c1);
            const z1 = frame.z + frame.tz * a1 + frame.nz * (centre + c1);
            const v0 = this.vertex(x0, y0, z0, 0, 0, ARMCO.postColour);
            const v1 = this.vertex(x1, y0, z1, 0.1, 0, ARMCO.postColour);
            const v2 = this.vertex(x1, y1, z1, 0.1, 0.7, ARMCO.postColour);
            const v3 = this.vertex(x0, y1, z0, 0, 0.7, ARMCO.postColour);
            this.tri(v0, v1, v2);
            this.tri(v0, v2, v3);
        }
    }
}
