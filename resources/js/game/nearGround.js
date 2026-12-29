/**
 * The first hundred metres beside the road (step 7 W6 NEAR), both sides, the
 * whole lap: what fills the ground between the barrier and scenery.js's large
 * things. Two parts.
 *
 * By rule, from `landmarks.near` of the track file: unmown grass behind the
 * rail, a service lane, one low body (scrub, hedge, fence, fern, bed, reeds,
 * marram, wall) that changes every 150 to 400 m, then broken lines of
 * thickets and parcels of ground in other tones, marshals' posts at corner
 * entries; behind the wire of a street circuit a pavement, a lane and beds.
 *
 * By row, among `landmarks.scenery`: [kind, side, from, to, near, far, gap,
 * tiers, seed] with `crowd` (blocks of people behind their fence), `lot`
 * (parked cars), `camp` (tents), `lane` (where the map has the service road)
 * and `bare` (nothing of the rule there: the way back for one stretch).
 *
 * It writes into scenery.js's own merged pieces, with their two materials: no
 * program, texture or light of its own, nothing on the rescue tier.
 *
 * People, cars, tents and huts take the light of the ground they stand on
 * (`shine`), so none is a black figure against the sun.
 *
 * Flash rules (LD-A132 §12). No paint is over 0.08 of linear luminance but
 * SILVER's.
 * Beside a full window (`look.x`) nothing rises over 1.2 m within 60 m. What
 * is unbroken runs along the road; what repeats does so at no even gap.
 *
 * `look` (config/game-landmarks.php 'near' has the table): paints in
 * thousandths, tones in hundredths, heights in decimetres, `a` and `w` in
 * decimetres, everything else in metres.
 *
 * Imported by scenery.js alone.
 */

import * as THREE from 'three';
import { hashNoise } from './decor.js';
import { nightGroundCurve, nightGroundFade } from './terrain.js';

/** Room behind the car's wall line, metres: the barrier's posts and the catch fence. */
const BEHIND_WALL = 2;

/** Free ground is asked for up to here, metres from the road's edge. */
const REACH = 96;

/** The data rows that need their ground for themselves. */
const TAKERS = 'crowd lot camp';

/** The rows the rule stops at: `bare` is there for nothing else. */
const STOPPERS = 'bare dune road trucks tents huts masts houses hedge wall ball bowl tower wheel';

/** Cars (the first six), shirts (all) and tents (the last seven), sRGB: none lighter than 0.08 of linear luminance. The first is every man's trousers. */
const PAINTS = [0x4d5053, 0x2f3238, 0x3d4b5c, 0x504e58, 0x534e43, 0x664842, 0x533b2e, 0x3d4d32, 0x5c4e34];

/** The share of silver cars, 1.3 times as light as grass at most, from the second row on and on desktops alone. 0 takes them away. */
const SILVER = 1 / 6;

/** The skins of the low body that are plants, by the kind of their pieces (scenery.js PlantPiece); a fence and a wall are none. */
const PLANTS = { h: 'hedge', s: 'shrub', b: 'bed', n: 'fern', r: 'reeds', m: 'marram' };

/** The same for the paints of the broken lines: foliage, the soil, dry grass. */
const LINES = ['shrub', 'bank', 'marram'];

const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
export const scale = (c, k) => c.map((v) => v * k);
const times = (c, k) => c.map((v, n) => v * k[n]);
export const mix = (a, b, t) => a.map((v, n) => v + (b[n] - v) * t);
/** A paint that may stand beside the road in any number. */
const quiet = (c) => scale(c, Math.min(1, 0.08 / lum(c)));
/** The k-th colour of a look's flat list. */
const at3 = (list, k, unit = 1000) => list.slice(3 * k, 3 * k + 3).map((v) => v / unit);
const ease = (t) => THREE.MathUtils.smoothstep(t, 0, 1);

/** Dry grass, linear: tip and foot. */
const DRY = [[0.098, 0.098, 0.058], [0.074, 0.07, 0.042]];

/**
 * @param {Array} kit What scenery.js shares, in this order (an array, because names would weigh 300 B in the chunk): the track and the circuit, the file's `rows` and `look`, `light` (phone shapes), `tier`, its
 *   question whether ground is free (`blocked`), and its builders. `open(row)` gives the piece of a lap row, `turn(side)` tells it
 *   the side, `rest` is a generator that yields when the task has run long enough; `sow(kind)` says which plant is built from there on, `sow()` none,
 *   and `stood` lists one piece of it (both do nothing when nobody asked)
 * @returns {{rule: () => Generator, kinds: Record<string, (...row: number[]) => Generator>}} The rule, and the kinds of the data rows
 */
export function nearGround([track, circuit, rows, look, light, tier, blocked, open, turn, spot, frameAt, face, ground, soil, linear, clear, rest, dark, seats, lamp, sow, stood]) {
    const { count, spacing, xs, zs, tx, tz, nx, nz, halfWidths, pitLane, curvature } = track;
    const night = circuit.atmosphere?.night === true;
    const lap = count * spacing;
    const wrap = (row) => ((row % count) + count) % count;
    const seed0 = [...track.slug].reduce((sum, letter, k) => sum + letter.charCodeAt(0) * (k + 1), 0) % 997;
    let side = 1;
    const toSide = (s) => turn((side = s));
    /** A chance of this side's own. */
    const dice = (n) => hashNoise(n + (side > 0 ? 0 : 50) + seed0);

    /** Slow noise along the lap, 0 to 1, one wave some `metres` long, closed at the start line. */
    const wander = (row, metres, salt) => {
        const n = Math.max(3, Math.round(lap / metres));
        const u = (wrap(row) / count) * n;
        const i = Math.floor(u);
        const a = dice(i * 1.7 + salt * 13.3);
        return a + (dice(((i + 1) % n) * 1.7 + salt * 13.3) - a) * ease(u - i);
    };

    const between = (from, to) => (((to - from) % lap) + lap) % lap;
    const wallAt = (row) => (side > 0 ? track.wallRight : track.wallLeft)[wrap(row)] - halfWidths[wrap(row)];
    const inPits = (row) => pitLane && side === pitLane.sign && wrap(row - pitLane.from + 4) <= pitLane.to - pitLane.from + 8;
    /** From where the ground is free, a side: behind the wall line, in the pits behind their apron (decor.js buildPitComplex: 7.2 m). */
    const starts = [];
    const startAt = (row) => starts[+(side > 0)][wrap(row)];

    /**
     * How far out the ground is free beside every lap row, left and right: in
     * steps of 3 m as far as the kit lets a thing stand (another leg of the
     * lap, its run-off, stands, houses, water) and to 5 m before its own rows.
     * The track file brings a phone's answers (`r`: a letter for every third row,
     * left, then right), because asking costs it up to a third of a second;
     * near-selftest holds them to this rule. A desktop asks: its presets differ.
     */
    const rooms = [];
    const told = light && look.r;
    const clearance = function* () {
        const free = (rooms[+(side > 0)] = new Float32Array(count));
        for (let row = 0; row < count; row += 3) {
            const from = startAt(row);
            const place = row / 3 + (side > 0 ? Math.ceil(count / 3) : 0);
            let edge = from + (told ? 3 * parseInt(told[place], 36) : 0);
            for (let why = told; !why && edge < REACH; edge += why ? 0 : 3) {
                const plan = [spot(row - 2, edge), spot(row + 2, edge), spot(row + 2, edge + 3), spot(row - 2, edge + 3)];
                why = blocked(plan, null, [spot(row, edge + 3)]);
                // Behind the pit road's apron the ground is free, but nothing stands behind the garages: the road does not see it.
                why = why === 'pits' && inPits(row) && Math.abs(row * 2 - pitLane.from - pitLane.to) > 68 ? blocked(plan, null, []) : why ?? over(row, STOPPERS, 6, edge);
            }
            if (look.learn) { // near-selftest --write-rooms
                look.learn[place] = Math.round((edge - from) / 3);
            }
            for (let k = row - 1; k <= row + 1; k++) {
                free[wrap(k)] = edge > from ? edge - 1 : 0;
            }
            yield* rest();
        }
    };
    const room = (row) => rooms[+(side > 0)][wrap(row)];
    const roomAt = (row) => Math.min(room(row - 2), room(row), room(row + 2));
    /** Whether a..b metres out are free from lap row `from` to `to`. */
    const isFree = (from, to, a, b) => {
        for (let r = from; r <= to; r++) {
            if (room(r) < b || startAt(r) > a) {
                return false;
            }
        }
        return true;
    };

    const land = scale(soil(0.5), night ? 0.26 : 1);
    /** The verge's paint: today's texture under its tint, or the photographed one's middle (natureSession.js nearRule `v`). */
    const lawn = look.v ? at3(look.v, 0) : times(linear(0x606c3c), linear(circuit.grassTint ?? 0xffffff));
    /**
     * The land's own paint: the verge's near the road, its own from 45 m on
     * (terrain.js). By night the land is lit and dark and this mesh is not:
     * a seventh of the same paint shows as bright as it.
     */
    const earth = (edge) => (night ? land : mix(lawn, land, ease((edge - 14) / 31)));
    /** By night the floodlights' falloff, by day all of it. */
    const falloff = nightGroundCurve(circuit, { visualsV2: true });
    // Unlit paint under the meter's step of 0.1 (near-selftest): about half of the land's light, or lanes and beds outshine it.
    const glow = (edge) => (night ? (circuit.streetWalls ? 0.48 : 0.56) * (look.n / 100) * nightGroundFade(edge, falloff) : 1);
    const grey = (c, share) => mix(Array(3).fill(lum(c)), c, share);
    /** At night the tone curve takes the smallest channel away and every hue grows: towards grey. */
    const dim = (c) => (night ? grey(c, 0.5) : c);

    /**
     * Quads over lap rows a to b, `pace` rows apart, where here(row) says so.
     * section(row, rise) gives the cross-section [[edge, lift, paint, shade],
     * …] near to far; `rise` goes 0 → 1 over `taper` metres at both ends of
     * every run, so no end needs a cap. In a slow corner every row is a station.
     */
    const run = function* (a, b, pace, taper, here, section) {
        const list = [a];
        for (let row = a; row < b; list.push(row)) {
            row = Math.min(b, row + (Math.abs(bend(row)) > 0.012 ? 1 : pace));
        }
        const done = [];
        for (const row of list) {
            done.push(here(row) ? 0 : -1);
            yield* rest();
        }
        for (const back of [false, true]) {
            let length = b - a >= count && done[0] >= 0 && done[done.length - 1] >= 0 ? 1e9 : -1;
            for (let k = 0; k < list.length; k++) {
                const n = back ? list.length - 1 - k : k;
                length = done[n] < 0 ? -1 : length < 0 ? 0 : length + Math.abs(list[n] - (list[back ? n + 1 : n - 1] ?? list[n])) * spacing;
                done[n] = back ? Math.min(done[n], length) : length;
            }
        }
        const emit = (mesh, row, points) => points.map(([edge, lift, paint, shade = 1]) => {
            const [x, z] = spot(row, edge);
            return mesh.vertex(x, ground(x, z, wrap(row), edge) + lift, z, dim(paint), shade * glow(edge));
        });
        let points = null;
        let ids = null;
        let mesh = null;
        for (let k = 0; k < list.length; k++) {
            const next = done[k] < 0 ? null : section(list[k], taper ? ease(done[k] / taper) : 1);
            if (next && points) {
                const before = mesh;
                mesh = open(list[k - 1]);
                const p = ids && mesh === before ? ids : emit(mesh, list[k - 1], points);
                ids = emit(mesh, list[k], next);
                const [u, v] = side > 0 ? [p, ids] : [ids, p];
                const start = mesh.indexCount;
                for (let n = 0; n + 1 < p.length; n++) {
                    mesh.tri(u[n], u[n + 1], v[n + 1]);
                    mesh.tri(u[n], v[n + 1], v[n]);
                }
                stood(mesh, start, (list[k - 1] + list[k]) >> 1, { ends: [p, ids] });
            } else {
                ids = null;
            }
            points = next;
            yield* rest();
        }
    };

    // Stations: every 12 and 8 m, 8 and 4 for what has a ragged top.
    const [smooth, ragged] = light ? [3, 2] : [2, 1];
    const jag = (row, salt, k) => 1 + k * (2 * dice(row * 1.31 + salt * 7.7) - 1);
    /** Every fourth lap row of the full windows. */
    const full = Array.from(xs, (_, row) => row).filter((row) => row % 4 === 0 && look.x?.includes(Math.floor((row * spacing) / 500) * 500));
    /** Whether a full window of any leg of the lap lies within 60 m of a place. */
    const isShy = (row, edge) => {
        const [x, z] = spot(row, edge);
        return full.some((j) => (xs[j] - x) ** 2 + (zs[j] - z) ** 2 < (70 + halfWidths[j]) ** 2);
    };
    const bend = (row) => curvature[wrap(Math.round(row))] * side;
    /** The data row of these kinds (a string of their words) that lies beside a lap row, or up to `long` metres before or behind it, and has this ground. */
    const over = (row, kinds, long = 0, edge) => rows.find(([kind, on, from, to, near, far]) => on === side && kinds.includes(kind) && !(edge <= near - 5 || edge >= far + 4) && between(from - long, wrap(row) * spacing) <= between(from, to) + 2 * long);

    /**
     * What a thing's face shows of its paint. By day below zero, scenery.js
     * normalsOf()'s mark: it takes the light of the ground, on every tier and
     * for every place of the sun, and its paint counts against the ground's
     * own; a face towards the sun is a little lighter than one away from it.
     * Under a low sun a little more: the tone curve takes the dark end away.
     * By night more than the flat ground does, and further out.
     */
    const sun = ((circuit.atmosphere?.sunAzimuth ?? 0) * Math.PI) / 180;
    const low = Math.sin(((circuit.atmosphere?.sunElevation ?? 40) * Math.PI) / 180) ** -0.4;
    const shine = ({ ux, uz, wx, wz }, u, w, edge) => (night
        ? (look.n / 142) * Math.exp((10 - edge) / 55)
        : -low * Math.min(0.15, lum(earth(edge))) * (8.3 + 0.6 * ease(0.5 + (ux * u + wx * w) * Math.sin(sun) + (uz * u + wz * w) * Math.cos(sun))));
    const paints = PAINTS.map(linear);
    const lifted = paints.map((c) => scale(c, 0.08 / lum(c)));
    const any = (roll, from = 0, to = 9, list = paints) => list[from + Math.floor(roll * (to - from))];
    const skin = [0.117, 0.073, 0.053];
    /** Whether the land steps more than `most` metres from one edge to the other: nothing lies across that. */
    const steep = (row, a, b, most) => {
        const [p, q] = [a, b].map((edge) => {
            const [x, z] = spot(row, edge);
            return ground(x, z, wrap(row), edge);
        });
        return Math.abs(p - q) > most;
    };

    /** frameAt `u` metres further along the lap, on the ground there. */
    const standAt = (row, edge, u, turn) => {
        const frame = frameAt(row, edge, turn);
        frame.x += tx[frame.i] * u;
        frame.z += tz[frame.i] * u;
        frame.y = ground(frame.x, frame.z, frame.i, edge);
        return frame;
    };
    /** A person turned towards the cars that come, `u` metres along the lap: a body that narrows to the feet, a head. */
    const person = (row, edge, u, up, shirt, salt) => {
        if (look.people) {
            // realPeople.js stands its cards there (natureSession.js, desktop High and Ultra).
            look.people.push([side, wrap(row), edge, u, up, shirt, standAt(row, edge, u, 0)]);
            return;
        }
        const frame = standAt(row, edge, u, -0.75 - 0.5 * (hashNoise(salt) - 0.5));
        const tall = 1.5 + 0.3 * hashNoise(salt + 2.1);
        frame.y += up;
        const shade = shine(frame, 0, -1, edge);
        const neck = tall - 0.27;
        // Shirt to trousers in one sheet, no wider than a man; hair to chin in another.
        face(frame, [[-0.23, neck, 0], [0.23, neck, 0], [0.15, -0.1, 0], [-0.15, -0.1, 0]], [shirt, shirt, paints[0], paints[0]].map(dim), open(row), shade);
        face(frame, [[-0.1, tall, 0], [0.1, tall, 0], [0.07, neck, 0], [-0.07, neck, 0]], [paints[1], paints[1], skin, skin].map(dim), open(row), shade);
    };
    /** A box, its faces to the road, to the cars that come, and up (`top`); the upright ones darker at the foot. */
    const crate = (row, edge, [u, v, w], [length, tall, depth], paint, narrower = 1, top = paint) => {
        const frame = frameAt(row, edge);
        const box = (x, y, z) => [u + (x * length * (y ? narrower : 1)) / 2, v + y * tall, w + (z * depth * (y ? narrower : 1)) / 2];
        for (const [points, tone, tint] of [
            [[[-1, 0, -1], [-1, 1, -1], [1, 1, -1], [1, 0, -1]], 1.1 * shine(frame, 0, -1, edge), paint],
            [[[-1, 0, 1], [-1, 1, 1], [-1, 1, -1], [-1, 0, -1]], shine(frame, -1, 0, edge), paint],
            [[[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]], shine(frame, 0, 0, edge), top],
        ]) {
            const foot = scale(tint, points[0][1] ? 1 : 0.6);
            face(frame, points.map((p) => box(...p)), [foot, tint, tint, foot].map(dim), open(row), tone);
        }
    };
    /** Two dark rails (one on phones), a post at every station. */
    const fence = function* (a, b, edgeAt) {
        const paint = [0.03, 0.029, 0.026];
        for (const up of light ? [1.1] : [0.6, 1.1]) {
            yield* run(a, b, smooth, 0, edgeAt, (row) => [[edgeAt(row), up - 0.09, paint], [edgeAt(row), up, paint]]);
        }
        for (let k = a; k <= b; k += smooth) {
            // At no even gap: at 60 to 90 m/s posts 2.4 to 22 m apart would beat 4 to 25 times a second.
            const row = k + Math.floor(smooth * dice(k * 1.9));
            const edge = edgeAt(row);
            if (edge) {
                face(standAt(row, edge, spacing * dice(k * 2.3)), [[-0.06, -0.3, 0], [-0.06, 1.18, 0], [0.06, 1.18, 0], [0.06, -0.3, 0]], paint, open(row), glow(edge));
            }
        }
    };

    const leaf = grey(linear(circuit.foliage ?? 0x2f5233), 0.82);

    /** Grass, lane and one low body behind the guardrail, the whole lap. */
    const strip = function* () {
        /** Which stretch of the low body a row belongs to: one every 275 m or so, its end by lot, 140 to 410 m long. */
        const part = (row) => {
            const u = (wrap(row) * spacing) / 275;
            const k = Math.floor(u);
            return k + (u - k > 0.25 + 0.5 * dice(k * 5.1));
        };
        const known = [];
        /** The lane's middle: beside people it comes nearer, a `lane` row puts it where the map has it. */
        const middleAt = (row) => {
            const w = startAt(row) - BEHIND_WALL;
            const lane = over(row, 'lane');
            return over(row, 'crowd', 24) ? w + 6.2 : lane ? Math.max(lane[4] + wallAt(row) - 6, w + 4.6) : w + (look.a + (wander(row, 240, 1) - 0.5) * look.w) / 10;
        };
        // Everything the bands ask about a row, once. In the pits the strip starts behind their apron, not behind the wall line.
        const plan = (row) => (known[wrap(row)] ??= (() => {
            const start = startAt(row);
            const middle = [-6, -3, 0, 3, 6].reduce((sum, d) => sum + middleAt(row + d) / 5, 0);
            const half = 1.8 + 0.4 * wander(row, 90, 2);
            const free = roomAt(row);
            const crowd = over(row, 'crowd', 24);
            const lane = free > middle + half + 0.5 && middle - half > start && !steep(row, middle - half, middle + half, 1.4) && (crowd || over(row, 'lane') || wander(row, 420, 3) > 0.12);
            const body = middle + half + 0.8 + wander(row, 30, 4);
            const deep = 2.4 + 1.2 * wander(row, 55, 5);
            const near = start + 0.2 + 2 * wander(row, 26, 6);
            const far = Math.min(lane ? middle - half - 0.4 : body, free - 0.5, near + 4.2 + 3 * wander(row, 60, 10));
            return {
                middle, half, lane, body, deep, near, far, crowd,
                long: far - near > 1.2 && !steep(row, near, far, 2.5) && Math.abs(startAt(row + smooth) - start) < 6 && wander(row, 170, 8) > look.b / 100,
                skin: free > body + deep + 3 && !steep(row, body, body + deep, 1.4) && body > start && !crowd && part(row) === part(row + smooth) && look.s[Math.floor(dice(part(row) * 3.7) * look.s.length)],
            };
        })());

        const [tip, foot, worn, crown] = [at3(look.g, 0), at3(look.g, 1), at3(look.l, 0), at3(look.l, 1)];
        sow('grass');
        yield* run(0, count, smooth, 20, (row) => plan(row).long, (row, rise) => {
            const { near, far } = plan(row);
            const tall = 0.55 * (0.45 + 0.55 * wander(row, 38, 9)) * rise;
            const paint = (c) => scale(mix(earth(near), c, rise), jag(row, 11, 0.2));
            return [[near, 0.02, paint(foot), 0.85], [near + 0.5, tall, paint(tip), 1.05], [far, 0.05 + 0.25 * tall, paint(tip), 0.92]];
        });
        // Unmown grass at the guardrail's foot, on the road's side; not inside a hairpin, where the two rails meet.
        yield* run(0, count, smooth, 0, (row) => !night && Math.abs(wallAt(row) - 6) < 0.1 && roomAt(row) && bend(row) < 0.03, (row) => {
            const w = wallAt(row);
            return [[w - 0.55 - 0.4 * wander(row, 19, 92), 0.015, earth(w), 0.92], [w - 0.02, 0.16 + 0.22 * wander(row, 24, 91), tip, jag(row, 94, 0.15)]];
        });
        sow();
        yield* run(0, count, smooth, 16, (row) => plan(row).lane, (row, rise) => {
            const { middle, half } = plan(row);
            const paint = (c) => scale(mix(earth(middle), c, rise), jag(row, 21, 0.06));
            // A point on the crown keeps the land from coming through; a phone does without.
            return [[middle - half, 0.25, paint(worn)], ...(light ? [] : [[middle, 0.3, paint(crown)]]), [middle + half, 0.25, paint(light ? crown : worn)]];
        });
        // Night: a knee-high light on its post every 28 m (under 4 a second at 90 m/s) at the lane's far edge, its head turned to the cars that come.
        for (let row = 2; night && row < count - 2; row += 7) {
            const { lane, middle, half } = plan(row);
            if (lane) {
                for (const [low, high, paint, shade] of [[0.72, 0.98, lamp, 0.55], [-0.1, 0.72, soil(0.5), 0.12]]) {
                    face(frameAt(row, middle + half + 0.35, -0.8), [[-0.09, low, 0], [-0.09, high, 0], [0.09, high, 0], [0.09, low, 0]], paint, open(row), shade);
                }
            }
        }
        for (const name of new Set(look.s)) {
            if (name === 'f') {
                // Not inside a bend: its rail is as high as the car that a camera follows behind it.
                const post = (row) => plan(row).skin === 'f' && bend(row) < 0.006 && plan(row).body + 0.4;
                yield* fence(0, count, post);
                // Behind it people stand in groups of three to nine, 25 to 80 m apart.
                for (let row = 3, k = 0; row < count - 5; k += 5.3) {
                    if (post(row) && isFree(row, row + 3, post(row), post(row) + 3) && dice(k) < look.q / 100 && !isShy(row, post(row))) {
                        for (let n = 0, u = 0; n < 3 + 7 * dice(k + 1); n++) {
                            u += 0.55 + 0.75 * dice(k + 2 + n);
                            person(row + Math.floor(u / spacing), post(row) + 0.6 + 1.3 * dice(k * 2.9 + n), u % spacing, 0, any(dice(k * 7.1 + n)), k * 3.1 + n);
                        }
                    }
                    row += Math.round((25 + 55 * dice(k + 4)) / spacing);
                }
                continue;
            }
            // Lowest, highest, how ragged, share of the depth, the foliage's share in top and foot or two plain paints.
            const [low, high, rough, share, ...tones] = look.k[name];
            const [bright, dull] = tones.map((tone) => (tone.length ? tone : quiet(scale(leaf, tone))));
            const pace = rough ? ragged : smooth;
            sow(PLANTS[name]);
            yield* run(0, count, pace, 9, (row) => plan(row).skin === name, (row, rise) => {
                const { body, deep } = plan(row);
                const odd = rough && dice(row * 2.9) < 0.5;
                // Lower inside a bend: the car's own camera and the posts look across it.
                const tall = (low + (high - low) * wander(row, 30, 14)) * (odd ? 1 - rough : bend(row) > 0.004 ? 0.7 : 1) * rise;
                const a = body + rough * dice(row * 3.7);
                const d = deep * share;
                const paint = (c) => scale(mix(earth(a), c, rise), jag(row, 32, 0.14) * (odd ? 0.8 : 1.05));
                return [[a, -0.4, paint(dull)], [a + 0.35 * d, tall, paint(bright)], [a + d, -0.4, paint(dull)]];
            });
            sow();
        }
    };

    /**
     * A broken line behind the strip: pieces `short` to `longest` metres long,
     * `thin` to `thick` deep and `least` to `wide` apart, `start` metres out
     * and up to `spread` more, where the ground is free.
     */
    const scatter = function* (salt, start, spread, short, longest, thin, thick, least, wide, build) {
        for (let row = 9 * dice(salt), k = salt; row * spacing < lap - short; k += 3.3) {
            const roll = (n) => dice(k + n);
            const long = short + (longest - short) * roll(1);
            const deep = thin + (thick - thin) * roll(2);
            const [a, b] = [Math.round(row), Math.round(row + long / spacing)];
            const edge = start + spread * roll(3) + wallAt(a) - 6;
            if (roll(5) < 0.85 && isFree(a, b, edge, edge + deep + 1.5) && !over(a, TAKERS, long, edge) && ![a, (a + b) >> 1, b].some((r) => steep(r, edge, edge + deep, 1.6))) {
                yield* build(a, b, edge, deep, roll);
            }
            row += (long + least + (wide - least) * roll(6)) / spacing;
        }
    };
    const always = () => true;
    const lines = function* () {
        // Thickets, hedgerows and banks: a mound with short ends, high and low crowns by lot. Low inside bends (television looks across) and beside full windows.
        for (const [line, [start, spread, low, high, short, longest, least, wide, kind, tiers]] of look.c.entries()) {
            sow(LINES[kind], tiers);
            yield* tiers & tier ? scatter(line * 41, start, spread, short, longest, 2.6, 5.2, least, wide, (a, b, edge, deep, roll) => {
                const cap = [a, (a + b) >> 1, b].some((r) => bend(r) > 0.004 || isShy(r, edge)) ? 1.05 : 9;
                const tall = Math.min(cap, (low + (high - low) * roll(4)) / 10);
                const sand = kind === 1;
                const [bright, dull] = sand ? [scale(earth(edge), 1.16), scale(earth(edge), 0.9)] : (kind ? DRY : [leaf, scale(leaf, 0.36)]).map((c) => quiet(scale(c, 0.7 + 0.5 * roll(9))));
                const pace = b - a < 10 ? 1 : 2;
                return run(a, b, pace, 5, always, (r, rise) => {
                    const odd = !sand && dice(r * 2.9) < 0.5;
                    const w = deep * (0.75 + 0.45 * dice(r * 1.7));
                    const c = edge + deep / 2;
                    return [[c - w / 2, -0.4, dull], [c - (0.28 - 0.3 * dice(r * 2.7)) * w, tall * (odd ? 0.66 : 1) * rise, bright, sand ? 1 : (odd ? 0.72 : 1.12) * jag(r, 3, 0.15)], [c + w / 2, -0.4, dull]];
                });
            }) : [];
        }
        sow();
        // Parcels of ground in the circuit's other tones.
        for (const [line, [start, spread, thin, thick]] of look.p.entries()) {
            yield* scatter(line * 23 + 500, start, spread, 40, 130, thin, thick, 4, 34, (a, b, edge, deep, roll) => {
                const tone = at3(look.t, Math.floor((roll(4) * look.t.length) / 3), 100);
                return run(a, b, light ? 4 : 3, 0, always, (r) => [edge + dice(r * 1.9), edge + deep / 2, edge + deep + 1.5 * dice(r * 2.9)].map((e) => [e, 0.22, times(earth(e), tone)]));
            });
        }
    };

    /** Behind the wire of a street circuit: pavement, kerb line, lane, kerb line, pavement, bed, unbroken along the road. look.f: their four paints. */
    const pavement = function* () {
        const [walk, kerb, road, bed] = [0, 1, 2, 3].map((k) => at3(look.f, k));
        const free = (row) => (inPits(row) || steep(row, wallAt(row) + 2.75, wallAt(row) + 11, 1.8) ? 0 : roomAt(row) - 0.4);
        const joints = (row) => {
            const a = wallAt(row) + 2.75;
            const b = a + 2.6 + 0.8 * wander(row, 260, 61);
            return [a, b, b + 0.35, b + 6.75, b + 7.1, b + 8.7 + 1.6 * wander(row, 120, 62)];
        };
        for (const [k, [paint, lift]] of [[walk, 0.24], [kerb, 0.27], [road, 0.24], [kerb, 0.27], [walk, 0.24]].entries()) {
            // Its ends run into the ground.
            yield* run(0, count, smooth, 8, (row) => Math.min(joints(row)[k + 1], free(row)) > joints(row)[k] + 0.3, (row, rise) => {
                const all = joints(row);
                return [all[k], Math.min(all[k + 1], free(row))].map((edge) => [edge, (lift + 0.1) * rise - 0.1, paint]);
            });
        }
        sow('bed');
        yield* run(0, count, smooth, 8, (row) => free(row) > joints(row)[5] + 3 && (wrap(row) * spacing) % 240 > 12, (row, rise) => {
            const a = joints(row)[5];
            const tall = 0.15 + (0.42 + 0.25 * dice(row * 1.7)) * rise;
            const [p, q] = [31, 47].map((n) => 0.8 * dice(row * n));
            return [[a, 0.2, bed, 0.85], [a + 0.2 + p, tall, bed, jag(row, 63, 0.12)], [a + 2.4 - q, tall * (0.6 + p), bed, jag(row, 64, 0.12)], [a + 2.6, 0.2, bed, 0.85]];
        });
        sow();
    };

    /** A marshals' post behind the rail at the entry of a corner, outside, 280 m and more apart, never beside a full window: a low back room, a roof on two posts, three people under it, a stack of tyres. */
    const marshals = () => {
        for (let i = 0, last = -99; i < count; i++) {
            const row = i - 5;
            const edge = wallAt(row) + 4.2;
            if (bend(i) < -0.012 && bend(i - 1) >= -0.012 && (i - last) * spacing > 280 && isFree(row - 2, row + 1, edge - 2, edge + 3) && !over(row, TAKERS, 20, edge) && !isShy(row, edge)) {
                last = i;
                const hut = linear(0x444c3b);
                crate(row, edge, [0, -0.15, 1], [2.6, 2.2, 1], hut, 1, dark);
                crate(row, edge, [0, 2.15, 0.1], [3.2, 0.16, 3], hut);
                for (const u of [-1.45, 1.45]) {
                    face(frameAt(row, edge - 1.2), [[u - 0.05, -0.2, 0], [u - 0.05, 2.2, 0], [u + 0.05, 2.2, 0], [u + 0.05, -0.2, 0]], dark, open(row));
                }
                // On its own lap row: five metres along the tangent of a bend end on the car's side of the rail.
                crate(row - 1, edge, [-1.4, 0, -0.9], [2.4, 0.9, 0.72], dark);
                for (let n = 0; n < 3; n++) {
                    person(row, edge - 0.6 + 0.3 * n, 0.75 * n - 0.8, 0, linear(0x6d4332), i + n);
                }
            }
        }
    };

    /** Artificial grass behind the kerb where a corner lets the car out: 48 m from where the run-off ends (sim.js runoffRanges), on its side. */
    const turf = () => {
        // The run-off beside this row, by its corner's curvature: from 14 rows before the corner to 6 behind it.
        const zone = (row) => [...Array(21)].some((_, k) => bend(row - 6 + k) < -0.014);
        return run(0, count, ragged, 12, (row) => !zone(row) && zone(row - 12), (_, rise) => [1.2, 1.3 + 1.3 * rise].map((edge) => [edge, 0.13, mix(earth(0), [0.073, 0.118, 0.078], rise)]));
    };

    /** `each(metre, row, edge, room, rest)` over a data row, `pace` metres apart: `out` metres behind its near line, `rest` metres past the lap row. */
    const along = function* ([, first, last, near, , , seed], pace, out, each) {
        let asked = null;
        let why = null;
        for (let m = 1; m < (last - first) * spacing - 1; m += pace) {
            const row = first + Math.floor(m / spacing);
            const edge = near + out + wallAt(row) - 6;
            if (row !== asked) {
                // Not beside a full window of any leg, not where the ground falls 1.4 m under one thing.
                asked = row;
                why = isShy(row, edge) ? 'full' : Math.abs(frameAt(row, edge + 2.4).y - frameAt(row, edge - 2.4).y) > 1.4 ? 'steep' : null;
            }
            if (clear(row, why)) {
                each(m, row, edge, room(row), (m % spacing) + (hashNoise(m) - 0.5) * pace);
            }
            yield* rest();
        }
    };
    return {
        * rule() {
            for (const s of [-1, 1]) {
                toSide(s);
                starts[+(s > 0)] = Array.from(xs, (_, i) => Math.max(...[i - 2, i, i + 2].map((row) => (inPits(row) ? pitLane.laneOuter + 8 - halfWidths[wrap(row)] : wallAt(row) + BEHIND_WALL))));
                yield* clearance();
                if (circuit.streetWalls) {
                    yield* pavement();
                } else {
                    yield* strip();
                    yield* lines();
                    marshals();
                    yield* look.e ? turf() : [];
                }
            }
        },
        // Each takes its row as side, first, last, near, far, gap, seed: first and last as lap rows.
        kinds: {
            /** gap: the pitch of the blocks, 46 m of people and a path. near: their fence, far: the last row, 0.65 m higher. */
            * crowd(...row) {
                const [on, first, last, near, far, gap, seed] = row;
                toSide(on);
                const edgeAt = (r) => {
                    const edge = near + wallAt(r) - 6;
                    return clear(r, isFree(r, r, edge, edge + far - near + 0.5) ? null : 'room') && edge;
                };
                const [back, pace, deep] = light ? [1, 1.2, far - near - 4.2] : [5, 0.6, far - near - 2.2];
                yield* fence(first, last, edgeAt);
                yield* run(first, last, smooth, 0, edgeAt, (r) => [[0.6, 0.12], [far - near + 1.2, 0.7]].map(([e, up]) => [edgeAt(r) + e, up, mix(earth(near), [0.1, 0.088, 0.064], 0.5)]));
                for (let line = 0; line <= back; line++) {
                    yield* along(row, pace, 1.5 + (deep * line) / back, (m, r, edge, _, u) => {
                        const roll = hashNoise(m * 5.1 + line + seed);
                        if (m % gap < 46 && hashNoise(m * 3.3 + line * 5.7 + seed) < 0.93 && edgeAt(r)) {
                            // One in three wears the home colours.
                            const shirt = look.o && roll < 0.35 ? scale(at3(look.o, 0), 0.65 + roll) : any((roll * 7) % 1);
                            person(r, edge + 0.45 * hashNoise(m * 2.7 + line), u, 0.065 + (0.585 * line) / back, shirt, m * 1.1 + line * 9);
                        }
                    });
                }
            },
            /** gap: free places in ten. near: the first row of noses, far: the back of the floor. Phones take the first row of cars. */
            * lot(...row) {
                const [on, first, last, near, far, gap, seed] = row;
                toSide(on);
                const depth = (r) => Math.min(far + wallAt(r) - 6, room(r) - 1);
                yield* run(first, last, smooth, 0, (r) => clear(r, depth(r) > near + 5 ? null : 'room'), (r) => [near + wallAt(r) - 7.4, depth(r)].map((e) => [e, 0.24, [0.082, 0.081, 0.078].map((c) => (light ? c : (c * (circuit.lots ?? 0.082)) / 0.082)), jag(r, 5, 0.08) * (night ? 2 : 1)]));
                for (const out of light ? [2.4] : [2.4, 8, 18.9, 24.5]) {
                    // 2.35 m a place: over 25 a second from 60 m/s on.
                    yield* along(row, 2.35, out, (m, r, edge, free) => {
                        if (hashNoise(m * 2.9 + out + seed) > (light ? 0.265 : 0.145) + gap / 11.7 && (m + 2 * out) % 52 > 7 && edge + 3.2 < free) {
                            const paint = out > 3 && !night && hashNoise(m * 1.7 + out) < SILVER ? scale([0.97, 1, 1.05], THREE.MathUtils.clamp(0.013 / lum(earth(edge)), 0.08, 0.16)) : any(hashNoise(m + out), 0, 6, lifted);
                            crate(r, edge, [m % spacing, 0.4, 0], [1.82, 0.72, 4.4], paint, 0.95);
                            crate(r, edge, [m % spacing, 1.12, 0.3], [1.5, 0.55, 2.2], scale(paints[0], 0.3), 0.7, paint);
                        }
                    });
                }
            },
            /** Rows of ridge tents; at night two in five have a lamp inside. gap: free places in ten. near and far: the first and the last row. */
            * camp(...row) {
                const [on, , , near, far, gap, seed] = row;
                toSide(on);
                for (let out = 0; near + out <= far; out += light ? 9.5 : 6.8) {
                    yield* along(row, light ? 5.2 : 4.4, out, (m, r, edge, free, u) => {
                        const roll = (n) => hashNoise(m * 2.3 + out + seed + n);
                        if (roll(0) <= gap / 10 || !clear(r, edge + 3 < free ? null : 'room')) {
                            return;
                        }
                        const frame = standAt(r, edge + 2.4 * roll(2), u, 3.1 * roll(3));
                        const [l, w, h] = [1.3 + 0.7 * roll(4), 1 + 0.5 * roll(5), 1.05 + 0.4 * roll(6)];
                        const lit = night && roll(7) > 0.6;
                        const paint = lit ? lamp : dim(any(roll(8), 2, 9, lifted));
                        for (const s of [-1, 1]) {
                            // Every sheet looks outwards: by night the material shows front faces only.
                            face(frame, [[l * s, -0.05, s * w], [0.8 * l * s, h, 0], [-0.8 * l * s, h, 0], [-l * s, -0.05, s * w]], paint, open(r), lit ? 0.07 : shine(frame, 0, s, edge));
                            // A phone closes the end that the cars come to.
                            if (!light || s * (frame.ux * tx[frame.i] + frame.uz * tz[frame.i]) > 0) {
                                face(frame, [[-l * s, -0.05, s * w], [-0.8 * l * s, h, 0], [-l * s, -0.05, -s * w]], paint, open(r), lit ? 0.05 : 0.6 * shine(frame, -s, 0, edge));
                            }
                        }
                    });
                }
            },
        },
    };
}
