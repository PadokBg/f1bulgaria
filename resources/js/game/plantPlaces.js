/**
 * Where plants stand beside the road without being trees of vegetation.js
 * (W7N): the palms, hedges, thickets, beds and dunes that scenery.js and
 * nearGround.js build into their merged meshes, as places for real plants.
 *
 * Usage, in the nature's lazy chunk and after trackside.js has built:
 *   tracksideTasks(…, landmarks, { mine: ['palm', 'hedge'] })
 *   const scenery = trackGroup.getObjectByName('scenery');
 *   const places = outOfStep(plantPlaces(scenery, { track, circuit, sampler }), { track, groundAt, full });
 *   const bushes = plantsAlong(places.filter(({ kind }) => kind === 'shrub'), 3);
 *   showDrawnPlants(scenery, true);   // when the nature fails, or on the rescue tier
 *
 * A soft body is cut into stretches of even length: one plant for every
 * stretch would beat 5 to 22 times a second. plantsAlong stands them by chance.
 *
 * Out of step: trunks at even gaps pass the car at an even beat, and at 60 to
 * 90 m/s a gap of 2.4 to 22.5 m beats 4 to 25 times a second, which is what
 * hurts photosensitive players. So every plant of such a row that is nearer
 * than REACH to the road moves along the lap by a seed, a quarter of the gap
 * at most either way, and keeps its distance from the road. Two sources:
 * palms say their gap themselves (PlantPlace.gap); vegetation.js's trees do
 * not, and a row is found among them where the gap before a tree is about the
 * gap after it. Beside a full flash window nothing moves (LD-N1 §5): there a
 * new picture needs a reading first.
 *
 * scenery.js must not import it (a phone would download it for nothing), and
 * what is drawn today does not move.
 */

import { hashNoise } from './decor.js';
import { vergeHeight } from './mesh.js';

/** A palm as scenery.js draws it, metres: how far its fronds rise over the trunk, and how wide its crown is. */
const CROWN = { rise: 0.75, wide: 6 };

/**
 * @typedef {object} PlantPlace
 * @property {string} kind    palm, hedge, shrub, fern, reeds, marram, bed, grass; dune, bank: ground that stays drawn
 * @property {number} x       A palm's foot; the middle of a stretch (a soft body is one place for every 8 to 12 m of it)
 * @property {number} z
 * @property {number} y       The ground there as it is drawn
 * @property {number} height  From the ground to the top of what is drawn today, metres
 * @property {number} width   Away from the road, metres
 * @property {number} length  Along the lap, metres
 * @property {number} yaw     `rotation.y` that turns +z along the lap (radians)
 * @property {number} row     The lap row beside it
 * @property {number} edge    The distance of x, z from the road's edge, metres
 * @property {number} side    1 right, -1 left in the driving direction
 * @property {number} tier    The sum of scenery.js SCENERY_TIERS that draw it
 * @property {number} source  Its row in `landmarks.scenery`; -1: the rule (nearGround.js)
 * @property {number} [gap]   Metres to the next palm of its group: they stand at even gaps
 * @property {import('./scenery.js').PlantPiece} piece  Today's triangles
 */

/**
 * The places of what scenery.js was asked for, in the order it was built.
 *
 * @param {import('three').Group|null|undefined} scenery  trackGroup's child of that name
 * @param {object} options
 * @param {import('./track.js').Track} options.track
 * @param {import('./circuits.js').CircuitStyle} options.circuit
 * @param {import('./terrain.js').TerrainSampler} options.sampler
 * @returns {PlantPlace[]}
 */
export function plantPlaces(scenery, { track, circuit, sampler }) {
    const { xs, zs, nx, nz, halfWidths } = track;

    return (scenery?.userData.plants ?? []).filter(({ count }) => count > 0).map((piece) => {
        const { kind, tier, source, side, row, mesh, ends, at: foot, tall, gap } = piece;
        const body = foot
            ? { x: foot.x, z: foot.z, top: foot.y + tall + CROWN.rise, width: CROWN.wide, length: CROWN.wide, yaw: Math.atan2(foot.ux, foot.uz) }
            : stretchOf(mesh.geometry.attributes.position.array, ends);
        const { x, z, top, ...size } = body;
        const edge = side * ((x - xs[row]) * nx[row] + (z - zs[row]) * nz[row]) - halfWidths[row];
        // As scenery.js stands things: near the road the verge lies over the land.
        const land = sampler.drawnHeightAt(x, z);
        const y = foot?.y ?? (edge < (circuit.streetWalls ? 4.05 : 13) ? Math.max(land, vergeHeight(track, row, side * (halfWidths[row] + edge), -0.12)) : land);

        return { kind, x, z, y, height: top - y, ...size, row, edge, side, tier, source, ...(gap ? { gap } : {}), piece };
    });
}

/** The middle and the size of a stretch between two cross-sections, each from its near foot to its far one. */
function stretchOf(positions, ends) {
    const [p, q] = ends.map((line) => {
        const [a, b] = [line[0] * 3, line[line.length - 1] * 3];

        return {
            x: (positions[a] + positions[b]) / 2,
            z: (positions[a + 2] + positions[b + 2]) / 2,
            wide: Math.hypot(positions[a] - positions[b], positions[a + 2] - positions[b + 2]),
            top: Math.max(...line.map((v) => positions[v * 3 + 1])),
        };
    });

    return {
        x: (p.x + q.x) / 2,
        z: (p.z + q.z) / 2,
        top: (p.top + q.top) / 2,
        width: (p.wide + q.wide) / 2,
        length: Math.hypot(q.x - p.x, q.z - p.z),
        yaw: Math.atan2(q.x - p.x, q.z - p.z),
    };
}

/** Draws today's own pieces of the kinds that were taken, or hides them again. */
export function showDrawnPlants(scenery, drawn) {
    for (const mesh of new Set((scenery?.userData.plants ?? []).filter(({ taken }) => taken).map(({ mesh }) => mesh))) {
        mesh.visible = drawn;
    }
}

/** Even gaps that beat, metres: 25 a second at 60 m/s to 4 a second at 90 m/s. */
export const BEATS = Object.freeze([60 / 25, 90 / 4]);

/** Rows nearer than this to the road's edge, metres. */
export const REACH = 40;

/** The most of its gap that a plant moves, either way. */
export const SHIFT = 1 / 4;

/** Trees of one line: their distances from the road differ by less than this, metres. */
const LINE = 4;

/** Two gaps are one beat when the shorter is at least this share of the longer. */
const EVEN = 0.8;

/** So many seeds are tried for every group; the one with the weakest beat stands. */
const SEEDS = 8;

/** The frequencies a beat is looked for at, times a metre. */
const WAVES = Array.from({ length: 48 }, (_, n) => 1 / BEATS[1] + (n / 47) * (1 / BEATS[0] - 1 / BEATS[1]));

/** No plant beside a full window moves: within this of the edge of its road (nearGround.js isShy), metres. */
const SHY = 70;

/**
 * The gap of every plant that stands in step, 0 for all others.
 *
 * @param {Array<{x: number, z: number, row: number, gap?: number}>} plants  `row`: the lap row beside it
 * @param {import('./track.js').Track} track
 * @returns {Float32Array}
 */
export function evenGaps(plants, track) {
    const { xs, zs, tx, tz, nx, nz, halfWidths, spacing, count } = track;
    const gaps = new Float32Array(plants.length);
    const beats = (gap) => gap >= BEATS[0] && gap <= BEATS[1];
    const free = [];
    plants.forEach(({ x, z, row, gap }, n) => {
        const [dx, dz] = [x - xs[row], z - zs[row]];
        const lateral = dx * nx[row] + dz * nz[row];
        const edge = Math.abs(lateral) - halfWidths[row];
        if (!(row >= 0) || edge > REACH) {
            return;
        }
        if (gap) {
            gaps[n] = beats(gap) ? gap : 0;
        } else {
            free.push({ n, along: row * spacing + dx * tx[row] + dz * tz[row], side: Math.sign(lateral), edge });
        }
    });
    free.sort((a, b) => a.along - b.along);
    const lap = count * spacing;
    /** The next tree of the same line, and how far it is. */
    const ahead = free.map((one, k) => {
        for (let j = 1; j < free.length; j++) {
            const next = free[(k + j) % free.length];
            const gap = (next.along - one.along + lap) % lap;
            if (gap > BEATS[1]) {
                break;
            }
            if (next.side === one.side && Math.abs(next.edge - one.edge) < LINE) {
                return { next, gap };
            }
        }
        return null;
    });
    const at = new Map(free.map((one, k) => [one, k]));
    ahead.forEach((first, k) => {
        const second = first && ahead[at.get(first.next)];
        if (second && beats(first.gap) && beats(second.gap) && Math.min(first.gap, second.gap) >= EVEN * Math.max(first.gap, second.gap)) {
            const gap = Math.min(first.gap, second.gap);
            for (const { n } of [free[k], first.next, second.next]) {
                gaps[n] = gaps[n] ? Math.min(gaps[n], gap) : gap;
            }
        }
    });

    return gaps;
}

/** The strongest beat of plants at these lap metres: 1 is what chance gives, their number a metronome. */
function beatOf(metres) {
    return Math.max(...WAVES.map((wave) => {
        let [a, b] = [0, 0];
        for (const m of metres) {
            a += Math.cos(2 * Math.PI * wave * m);
            b += Math.sin(2 * Math.PI * wave * m);
        }
        return (a * a + b * b) / metres.length;
    }));
}

/**
 * The same plants in the same order; one in step is a copy with a new x, z and
 * (where `groundAt` is given) y, and `shift`, the metres it went along the lap.
 *
 * @template {{x: number, z: number, row: number, gap?: number}} P
 * @param {P[]} plants
 * @param {object} options
 * @param {import('./track.js').Track} options.track
 * @param {(x: number, z: number) => number} [options.groundAt]  terrain.js drawnHeightAt
 * @param {number[]|'all'} [options.full]  The flash windows without room, as their first metres: the track file's `landmarks.near.x` and the circuit's own
 * @param {(x: number, z: number) => boolean} [options.free]  Whether a plant may stand there: asked for vegetation.js's trees; a palm stays inside the footprint that scenery.js proved
 * @returns {P[]}
 */
export function outOfStep(plants, { track, groundAt, full = [], free = () => true }) {
    const { xs, zs, tx, tz, nx, nz, halfWidths, spacing, count } = track;
    const shy = Array.from(xs, (_, row) => row).filter((row) => row % 4 === 0 && (full === 'all' || full.includes(Math.floor((row * spacing) / 500) * 500)));
    const gaps = evenGaps(plants, track);
    const moving = [];
    plants.forEach(({ x, z, row }, n) => {
        if (gaps[n] && !shy.some((j) => (xs[j] - x) ** 2 + (zs[j] - z) ** 2 < (SHY + halfWidths[j]) ** 2)) {
            const [dx, dz] = [x - xs[row], z - zs[row]];
            moving.push({ n, u: dx * tx[row] + dz * tz[row], lateral: dx * nx[row] + dz * nz[row], row });
        }
    });
    const along = ({ row, u }) => row * spacing + u;
    moving.sort((a, b) => Math.sign(a.lateral) - Math.sign(b.lateral) || along(a) - along(b));

    const out = [...plants];
    for (let first = 0, end = 0; first < moving.length; first = end) {
        // A group: one side of the road, each within a beat's reach of the one before.
        for (end = first + 1; end < moving.length && moving[end].lateral > 0 === moving[first].lateral > 0 && along(moving[end]) - along(moving[end - 1]) <= BEATS[1]; end++);
        const group = moving.slice(first, end);
        const tries = Array.from({ length: SEEDS }, (_, seed) => {
            const shifts = group.map(({ n }) => (hashNoise(plants[n].x * 3.17 + plants[n].z * 7.31 + seed * 41.7) - 0.5) * 2 * SHIFT * gaps[n]);
            return { shifts, beat: beatOf(group.map((one, k) => along(one) + shifts[k])) };
        });
        const { shifts } = tries.reduce((best, one) => (one.beat < best.beat ? one : best));
        group.forEach(({ n, u, lateral, row }, k) => {
            // Along the lap at the same distance from the road: in a bend the tangent would lead towards it.
            const steps = Math.round((u + shifts[k]) / spacing);
            const i = (((row + steps) % count) + count) % count;
            const rest = u + shifts[k] - steps * spacing;
            const [x, z] = [xs[i] + tx[i] * rest + nx[i] * lateral, zs[i] + tz[i] * rest + nz[i] * lateral];
            if (plants[n].gap || free(x, z)) {
                out[n] = { ...plants[n], x, z, ...(groundAt && 'y' in plants[n] ? { y: groundAt(x, z) } : {}), row: i, shift: shifts[k] };
            }
        });
    }

    return out;
}

/**
 * Plants for soft bodies (hedges, thickets, beds): on average one every `pace`
 * metres of a stretch, by chance along it and across it, so nothing repeats.
 *
 * @param {PlantPlace[]} places
 * @param {number} pace  Metres
 * @param {(x: number, z: number) => number} [groundAt]
 * @returns {Array<{x: number, z: number, y: number, height: number, place: PlantPlace}>}
 */
export function plantsAlong(places, pace, groundAt) {
    return places.flatMap((place) => {
        const { x, z, y, length, width, yaw, height } = place;
        const roll = (n) => hashNoise(x * 5.31 + z * 2.17 + n * 13.7);
        const [ux, uz] = [Math.sin(yaw), Math.cos(yaw)];

        return Array.from({ length: Math.floor(length / pace + roll(0)) }, (_, k) => {
            const [u, w] = [(roll(3 * k + 1) - 0.5) * length, (roll(3 * k + 2) - 0.5) * width];
            const [px, pz] = [x + ux * u + uz * w, z + uz * u - ux * w];

            return { x: px, z: pz, y: groundAt ? y + groundAt(px, pz) - groundAt(x, z) : y, height, place };
        });
    });
}
