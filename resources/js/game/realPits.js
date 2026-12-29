/**
 * Real pits: the long building beside the start straight with open garages,
 * the floor above it with its guests, the roof, the flags, and the teams'
 * perches on the pit wall opposite, in place of decor.js's painted box. A lazy
 * chunk of the desktop's High and Ultra.
 *
 * It fills today's box and never leaves it (decor.js sightRecords.pitBuilding:
 * nothing nearer to the road, no body higher), so the television's sight lines
 * stay; only machines and thin poles stand over its rear half. Three kinds (KIND): `classic` has
 * a terrace under a roof on steel, `modern` a glazed floor under a white
 * blade, `street` containers and tents over the garages.
 *
 * What passes a car at 60 to 90 m/s must not beat: the piers stand back in the
 * shade of the floor above and hardly differ from the garages' inside, doors,
 * teams and people come in uneven lengths, and no bay is as bright as a wall
 * in the sun. The words on the boards fade into their ground while they fly by
 * (CALM), and are there again for whoever stands on the grid.
 *
 * One mesh, one picture (pits.webp, drawn by our own tool; its figures are
 * Rocketbox avatars, MIT: public/game-textures/pits/LICENSE.txt).
 * Deterministic (hashNoise); visual only.
 */

import * as THREE from 'three';
import { hashNoise } from './decor.js';
import { applyPatch } from './materialPatch.js';
import { motionOf, PASSING, passingUniforms } from './pictureMotion.js';
import { ITEMS, STRIPS } from './realPitsCards.js';

/** 2,048 and 1,024 pixels: the small one is for the tiers under High. */
const PICTURES = Object.freeze({ full: '/game-textures/pits/pits.webp', small: '/game-textures/pits/pits-s.webp' });

/** Which circuits have which pits; the others are `classic`. As the real ones are built, not as their setting would suggest. */
const KIND = Object.freeze({
    silverstone: 'modern', americas: 'modern', shanghai: 'modern', bahrain: 'modern', losail: 'modern', yas_marina: 'modern', jeddah: 'modern',
    marina_bay: 'modern', vegas: 'modern', villeneuve: 'modern', rodriguez: 'modern', catalunya: 'modern', red_bull_ring: 'modern',
    monaco: 'street', baku: 'street', miami: 'street',
});

/** Metres. `door`: how far the garages' doors stand back from the building's front; `deep`: a garage from its door to its back wall. */
const SIZE = Object.freeze({ bay: 6, door: 1.7, deep: 6.4, ceiling: 4.1, slab: 4.75, top: 7.98, step: 12 });

/** The teams' paints, linear: none is a real team's, and all are about as light as each other. */
const TEAMS = Object.freeze([
    [0.36, 0.045, 0.04], [0.05, 0.12, 0.36], [0.1, 0.11, 0.13], [0.03, 0.2, 0.16], [0.4, 0.16, 0.03], [0.14, 0.16, 0.2],
    [0.1, 0.22, 0.34], [0.24, 0.05, 0.09], [0.06, 0.07, 0.1], [0.3, 0.24, 0.05], [0.16, 0.07, 0.26],
]);

/** The overalls that go with each paint: the picture's crew0 to crew7. */
const SUITS = Object.freeze([0, 1, 3, 4, 5, 2, 7, 3, 6, 3, 3]);

/** Light a surface gives of its own, its gloss, its share of the sun and sky, and the brightness its picture goes over to in flight (0: none). */
const LIT = Object.freeze({
    out: [0, 0, 1],
    door: [0.12, 0, 0.3],
    shade: [0, 0, 0.55],
    pier: [0.05, 0, 0.32],
    glass: [0.55, 1, 0.3],
    back: [1, 0, 0],
    side: [0.75, 0, 0],
    floor: [0.5, 0, 0.1],
    ceiling: [0.3, 0, 0],
    lamp: [3.2, 0, 0],
    things: [0.75, 0, 0.05],
});

/** Linear multipliers of the strips. */
const PAINT = Object.freeze({
    white: [0.86, 0.87, 0.88], pale: [0.6, 0.61, 0.62], pier: [0.34, 0.345, 0.35], steel: [0.1, 0.105, 0.115], dark: [0.035, 0.037, 0.042], under: [0.2, 0.205, 0.215],
    floor: [0.2, 0.21, 0.22], roof: [0.34, 0.35, 0.36], glow: [1, 0.95, 0.86],
});

/** From and to so many words of `word` metres a second, and so many degrees of the picture each, the boards' words fade; `ground`: the boards' own brightness, linear. */
const CALM = Object.freeze({ word: 4, beats: [1, 3], degrees: [1, 3], most: 0.92, ground: { board1: 0.56, board2: 0.053 } });

/** Shares of light: what the garages' lamps give beside the sun by day; the same lamps by night; what the ground throws back into the shade. */
const LIGHT = Object.freeze({ day: 0.75, night: 0.62, bounce: 0.3 });

const times = (tone, k) => [tone[0] * k, tone[1] * k, tone[2] * k];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * @param {'full'|'small'} [size]
 * @returns {Promise<ImageBitmap>}
 */
export async function loadPits(size = 'full') {
    const response = await fetch(PICTURES[size]);
    if (!response.ok) {
        throw new Error(`realPits: the picture answered ${response.status}`);
    }

    return createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

/**
 * Quads in the building's own frame: x metres along the front, left to right
 * for who stands on the road; z metres into the building from its front; y
 * metres over the pit lane.
 */
class Frame {
    /** @param {{length: number, spot: (x: number, z: number, y: number) => number[]}} place */
    constructor({ length, spot }) {
        Object.assign(this, { length, spot, count: 0, position: [], normal: [], uv: [], colour: [], light: [], index: [] });
    }

    /**
     * @param {number[][]} corners World corners: foot left, foot right, top right, top left for who looks at it
     * @param {number[]} n
     * @param {number[]} uv u left, u right, v foot, v top
     * @param {number[]} light
     * @param {number[]} low
     * @param {number[]} [high] The tone of its upper edge
     */
    quad(corners, n, [u0, u1, v0, v1], light, low, high = low) {
        const [a, b, c] = corners;
        const at = this.count;
        corners.forEach((p, k) => {
            this.position.push(p[0], p[1], p[2]);
            this.normal.push(n[0], n[1], n[2]);
            this.uv.push(k === 1 || k === 2 ? u1 : u0, k < 2 ? v0 : v1);
            this.colour.push(...(k < 2 ? low : high));
            this.light.push(light[0], light[1], light[2], light[3] ?? 0);
        });
        const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const front = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] > 0;
        this.index.push(...(front ? [at, at + 1, at + 2, at, at + 2, at + 3] : [at, at + 2, at + 1, at, at + 3, at + 2]));
        this.count += 4;
    }

    /** The way out of the building towards the road at x, and to the right along it. */
    axes(x) {
        const [a, b] = [this.spot(x - 0.5, 0, 0), this.spot(x + 0.5, 0, 0)];
        const [c, d] = [this.spot(x, 0, 0), this.spot(x, 1, 0)];
        const flat = Math.hypot(b[0] - a[0], b[2] - a[2]);

        return { right: [(b[0] - a[0]) / flat, 0, (b[2] - a[2]) / flat], out: [c[0] - d[0], 0, c[2] - d[2]] };
    }

    /** An upright face towards the road (`to` 1) or away from it (-1), cut into pieces that follow the bend. */
    face(x0, x1, y0, y1, z, name, light, low, { high = low, u = x0, v = [0, 1], to = 1 } = {}) {
        const [top, foot, wide] = STRIPS[name];
        const pieces = Math.max(1, Math.ceil((x1 - x0) / SIZE.step));
        for (let k = 0; k < pieces; k++) {
            const [p, q] = [x0 + ((x1 - x0) * k) / pieces, x0 + ((x1 - x0) * (k + 1)) / pieces];
            const { out } = this.axes((p + q) / 2);
            this.quad(
                [this.spot(p, z, y0), this.spot(q, z, y0), this.spot(q, z, y1), this.spot(p, z, y1)],
                times(out, to),
                [(u + p - x0) / wide, (u + q - x0) / wide, foot + (top - foot) * v[0], foot + (top - foot) * v[1]],
                light, low, high,
            );
        }
    }

    /** An upright face across the building, seen from its right (`to` 1) or its left. */
    side(x, z0, z1, y0, y1, to, name, light, low, { high = low, u = 0, v = [0, 1] } = {}) {
        const [top, foot, wide] = STRIPS[name];
        this.quad(
            [this.spot(x, z0, y0), this.spot(x, z1, y0), this.spot(x, z1, y1), this.spot(x, z0, y1)],
            times(this.axes(x).right, to),
            [u / wide, (u + z1 - z0) / wide, foot + (top - foot) * v[0], foot + (top - foot) * v[1]],
            light, low, high,
        );
    }

    /** A level face that looks up (`to` 1) or down; `slope`: how much higher its road side lies. */
    level(x0, x1, z0, z1, y, to, name, light, near, { far = near, slope = 0 } = {}) {
        const [top, foot, wide] = STRIPS[name];
        const pieces = Math.max(1, Math.ceil((x1 - x0) / SIZE.step));
        for (let k = 0; k < pieces; k++) {
            const [p, q] = [x0 + ((x1 - x0) * k) / pieces, x0 + ((x1 - x0) * (k + 1)) / pieces];
            this.quad([this.spot(p, z0, y + slope), this.spot(q, z0, y + slope), this.spot(q, z1, y), this.spot(p, z1, y)], [0, to, 0], [p / wide, q / wide, foot, top], light, near, far);
        }
    }

    /** A box without its foot; `bare` leaves its back out. */
    box(x0, x1, z0, z1, y0, y1, name, light, tone, { under = false, bare = false } = {}) {
        this.face(x0, x1, y0, y1, z0, name, light, tone);
        if (!bare) {
            this.face(x0, x1, y0, y1, z1, name, light, times(tone, 0.8), { to: -1 });
        }
        this.side(x0, z0, z1, y0, y1, -1, name, light, times(tone, 0.8));
        this.side(x1, z0, z1, y0, y1, 1, name, light, times(tone, 0.8));
        this.level(x0, x1, z0, z1, y1, 1, name, light, times(tone, 1.1));
        if (under) {
            this.level(x0, x1, z0, z1, y0, -1, name, light, times(tone, 0.5));
        }
    }

    /** Something cut out of the picture, upright, its foot at y: the picture's own size times `scale`. */
    card(name, x, z, y, light, tone, { flip = false, scale = 1 } = {}) {
        const [left, wide, high, from = 0] = ITEMS[name];
        const [top, foot, all, tall] = STRIPS.items;
        const u = [left / all, (left + wide) / all];
        const v = (h) => foot + ((top - foot) * h) / tall;
        const half = (wide * scale) / 2;
        this.quad(
            [this.spot(x - half, z, y), this.spot(x + half, z, y), this.spot(x + half, z, y + high * scale), this.spot(x - half, z, y + high * scale)],
            this.axes(x).out,
            [flip ? u[1] : u[0], flip ? u[0] : u[1], v(from), v(from + high)],
            light, tone,
        );
    }

    /** People on their feet: a piece of the picture's 32 m of them. */
    crowd(x0, x1, z, y, light, tone, seed) {
        this.face(x0, x1, y, y + STRIPS.people[3], z, 'people', light, times(tone, 0.8), { high: tone, u: Math.floor(hashNoise(seed) * 32) });
    }

    /**
     * A body along z between rings of [z, half width, foot, shoulder, top, half width of the top], its light baked in: nobody's sun
     * comes into a garage.
     */
    body(x, z, y, rings, tone, light) {
        const [top, foot, wide] = STRIPS.cloth;
        const uv = [0, 1 / wide, foot * 0.75 + top * 0.25, foot * 0.25 + top * 0.75];
        const ring = ([dz, w, y0, y1, y2, w2]) => [[-w, y0], [-w, y1], [-w2, y2], [w2, y2], [w, y1], [w, y0]].map(([dx, dy]) => this.spot(x + dx, z + dz, y + dy));
        const { out } = this.axes(x);
        const shade = (n) => 0.42 + 0.58 * Math.max(0, n[1]) + 0.16 * Math.abs(n[0] * out[0] + n[2] * out[2]) - 0.2 * Math.max(0, -n[1]);
        const [first, last] = [rings[0], rings[rings.length - 1]];
        // Faces look away from the body's own axis at their height.
        const face = (p, q, r, s, axis) => {
            const [ax, ay, az] = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
            const [bx, by, bz] = [s[0] - q[0], s[1] - q[1], s[2] - q[2]];
            let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
            const len = Math.hypot(...n);
            if (len < 1e-6) {
                return;
            }
            const middle = [0, 1, 2].map((k) => (p[k] + q[k] + r[k] + s[k]) / 4 - axis[k]);
            const turn = n[0] * middle[0] + n[1] * middle[1] + n[2] * middle[2] < 0 ? -1 : 1;
            n = times(n, turn / len);
            this.quad([p, q, r, s], n, uv, light, times(tone, shade(n)));
        };
        for (let k = 0; k + 1 < rings.length; k++) {
            const [a, b] = [ring(rings[k]), ring(rings[k + 1])];
            const heart = this.spot(x, z + (rings[k][0] + rings[k + 1][0]) / 2, y + (rings[k][2] + rings[k][4] + rings[k + 1][2] + rings[k + 1][4]) / 4);
            for (let e = 0; e < 5; e++) {
                face(a[e], a[e + 1], b[e + 1], b[e], heart);
            }
        }
        const heart = this.spot(x, z + (first[0] + last[0]) / 2, y + (first[2] + last[4]) / 2);
        for (const end of [ring(first), ring(last)]) {
            face(end[0], end[1], end[4], end[5], heart);
            face(end[1], end[2], end[3], end[4], heart);
        }
    }

    build() {
        const geometry = new THREE.BufferGeometry();
        for (const [name, values, size] of [['position', this.position, 3], ['normal', this.normal, 3], ['uv', this.uv, 2], ['color', this.colour, 3], ['aLight', this.light, 4]]) {
            geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), size));
        }
        geometry.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
        geometry.computeBoundingSphere();

        return geometry;
    }
}

/** A frame whose x runs along `length` metres of the lap from `from` (metres), at `lateral` from the middle, y over laneY. */
function frameAlong(track, from, length, lateral, laneY) {
    const { xs, zs, nx, nz, count, spacing } = track;
    const sign = Math.sign(lateral);
    const spot = (x, z, y) => {
        // Who looks at the right side from the road has the lap running from his right to his left.
        const steps = (sign > 0 ? from + length - x : from + x) / spacing;
        const row = Math.floor(steps);
        const t = steps - row;
        const i = ((row % count) + count) % count;
        const j = (i + 1) % count;
        const off = lateral + sign * z;
        const lerp = (values) => values[i] + (values[j] - values[i]) * t;

        return [lerp(xs) + lerp(nx) * off, laneY(row, i, lateral) * (1 - t) + laneY(row + 1, j, lateral) * t + y, lerp(zs) + lerp(nz) * off];
    };

    return { length, spot };
}

/**
 * @param {object} options
 * @param {THREE.Group} options.trackGroup
 * @param {import('./track.js').Track} options.track
 * @param {import('./circuits.js').CircuitStyle} options.circuit
 * @param {ImageBitmap} options.picture
 * @param {number} [options.maxAniso]
 * @returns {Generator<void, THREE.Group|null>}
 */
export function* pitTasks({ trackGroup, track, circuit, picture, maxAniso = 4 }) {
    const decor = trackGroup.children.find((child) => child.userData.sightRecords);
    const { pitBuilding, pitWall } = decor?.userData.sightRecords ?? {};
    if (!pitBuilding) {
        return null;
    }
    const old = [];
    decor.traverse((child) => {
        if (child.userData.plainPits) {
            old.push(child);
        }
    });
    const [rowFrom, rowTo, front, back, , laneY] = pitBuilding;
    const night = circuit.atmosphere?.night === true;
    const kind = KIND[track.slug] ?? 'classic';
    const seed = [...track.slug].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7);
    const length = (rowTo - rowFrom) * track.spacing;
    const place = frameAlong(track, rowFrom * track.spacing, length, front, laneY);
    const frame = new Frame(place);
    const plan = teamsAlong(length, seed);
    const about = { depth: Math.abs(back - front), kind, night, seed };
    yield* garages(frame, plan, about);
    yield;
    ({ classic: terrace, modern: glazed, street: stacked })[kind](frame, about);
    shell(frame, about);
    yield;
    if (pitWall) {
        const [wallFrom, wallTo, offset, wallY] = pitWall;
        const span = (wallTo - wallFrom) * track.spacing;
        // The same mesh, another line along the lap.
        frame.spot = frameAlong(track, wallFrom * track.spacing, span, offset, wallY).spot;
        perches(frame, span, about);
        // Where the speed limit begins (decor.js: its line lies two rows before the wall), clear of the lane, for who drives in.
        frame.spot = frameAlong(track, (wallFrom - 2) * track.spacing, 1, front - Math.sign(front) * 0.75, laneY).spot;
        speedBoard(frame, Math.sign(front) > 0 ? 1 : -1);
    }
    const geometry = frame.build();
    yield;

    const material = pitMaterial(picture, maxAniso, night, motionOf(trackGroup));
    const group = new THREE.Group();
    group.name = 'real-pits';
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'real-pits';
    mesh.receiveShadow = true;
    group.add(mesh);
    if (old.some((child) => child.castShadow)) {
        // What throws the shade: a plain box like today's, unseen.
        const caster = new THREE.Mesh(hull(place, about.depth), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
        caster.name = 'real-pits-shade';
        caster.castShadow = true;
        group.add(caster);
    }
    group.userData.stats = { kind, triangles: geometry.index.count / 3 };
    trackGroup.add(group);
    for (const child of old) {
        const { keep } = child.userData.plainPits;
        if (keep === undefined) {
            child.visible = false;
            // Two pictures as long as the building, 4,096 x 512 each: off the card.
            child.material.map?.dispose();
            child.material.emissiveMap?.dispose();
        } else {
            // The masonry under pits high over another road (decor.js HIGH_PITS) goes on standing.
            child.geometry.setDrawRange(keep, Infinity);
        }
    }
    const { dispose } = trackGroup.userData;
    trackGroup.userData.dispose = () => {
        for (const part of group.children) {
            part.geometry.dispose();
            part.material.dispose();
        }
        material.map.dispose();
        picture.close?.();
        group.removeFromParent();
        dispose?.();
    };

    return group;
}

/** The bays of the building: teams of three to five, uneven, each with one closed door. */
function teamsAlong(length, seed) {
    const bays = [];
    const total = Math.floor(length / SIZE.bay);
    const edge = (length - total * SIZE.bay) / 2;
    let team = 0;
    while (bays.length < total) {
        const wide = Math.min(total - bays.length, 3 + Math.floor(hashNoise(seed + team * 5.3) * 2.99));
        const shut = Math.floor(hashNoise(seed + team * 3.1 + 1) * wide);
        for (let b = 0; b < wide; b++) {
            const at = bays.length;
            bays.push({ at, x: edge + at * SIZE.bay, team, first: b === 0, open: b !== shut || wide < 3, seed: seed + at * 7.7 });
        }
        team++;
    }

    return { bays, edge };
}

/** The ground floor: garages, closed doors, piers; ten bays a step. */
function* garages(frame, { bays, edge }, { depth, night, seed }) {
    const door = Math.min(SIZE.door, depth * 0.15);
    const end = Math.min(door + SIZE.deep, depth - 0.25);
    const { bay: W, ceiling: H, slab } = SIZE;
    // The floor under the storey above; by night the garages light the lane before them.
    frame.level(0, frame.length, -0.02, door, 0.015, 1, 'concrete', night ? [0.22, 0, 1] : LIT.shade, times(PAINT.floor, 1.3));
    if (night) {
        frame.level(0, frame.length, -5.6, -0.02, 0.012, 1, 'concrete', [0.05, 0, 1], times(PAINT.floor, 0.95), { far: times(PAINT.floor, 2.6) });
    }
    if (edge > 0.02) {
        for (const [a, b] of [[0, edge], [frame.length - edge, frame.length]]) {
            frame.face(a, b, 0, slab, door, 'clad', LIT.shade, PAINT.pale);
        }
    }
    for (const bay of bays) {
        const { at, x } = bay;
        if (at % 10 === 9) {
            yield;
        }
        const paint = TEAMS[(bay.team + seed) % TEAMS.length];
        const roll = (k) => hashNoise(bay.seed + k * 1.37);
        // The band over the door in the team's paint.
        frame.face(x, x + W, H, slab, door, 'cloth', LIT.shade, times(paint, 1.25));
        // A pier between two teams; inside a team a slim steel post.
        const half = bay.first ? 0.3 : 0.1;
        frame.box(Math.max(0, x - half), x + half, door - 0.34, door, 0, H, bay.first ? 'concrete' : 'cloth', LIT.pier, bay.first ? PAINT.pier : PAINT.under, { bare: true });
        if (bay.open) {
            const wall = (k) => !bays[k]?.open || bays[k].team !== bay.team;
            inside(frame, bay, { door, end, paint, suit: SUITS[(bay.team + seed) % TEAMS.length], roll, walls: [wall(at - 1), wall(at + 1)] });
            continue;
        }
        frame.face(x, x + W, 0, H, door + 0.06, 'door', LIT.door, mix(PAINT.pale, paint, 0.35), { u: bay.seed % 12 });
        const number = String(at + 1);
        [...number].forEach((digit, k) => frame.card(`n${digit}`, x + W / 2 + (k - (number.length - 1) / 2) * 0.48, door + 0.04, 2.55, [0.03, 0, 0.5], PAINT.white));
        if (roll(1) < 0.6) {
            frame.card(`crew${Math.floor(roll(2) * 8)}`, x + 1.2 + roll(3) * 3, door - 0.55, 0.015, LIT.shade, PAINT.white, { flip: roll(4) < 0.5 });
        }
    }
}

/** One open garage: lit back wall, shelves at the sides, lines on the floor, a car or its cover, people at work. */
function inside(frame, { x }, { door, end, paint, suit, roll, walls }) {
    const { bay: W, ceiling: H } = SIZE;
    const deep = end - door;
    frame.level(x, x + W, door, end, 0.018, 1, 'concrete', LIT.floor, times(PAINT.floor, 1.5), { far: PAINT.floor });
    frame.level(x, x + W, door, end, H, -1, 'cloth', LIT.ceiling, times(PAINT.under, 1.1), { far: times(PAINT.under, 1.8) });
    frame.face(x, x + W, 0.02, H, end, roll(6) < 0.5 ? 'back1' : 'back2', LIT.back, [0.74, 0.76, 0.8], { u: Math.floor(roll(5) * 4) * 6 });
    frame.face(x, x + W, 2.86, 3.12, end - 0.03, 'cloth', LIT.back, times(paint, 1.2));
    for (const [stands, edge, to] of [[walls[0], x, 1], [walls[1], x + W, -1]]) {
        if (stands) {
            const name = roll(7 + to) < 0.6 && deep > 5 ? 'back1' : 'clad';
            frame.side(edge + to * 0.02, door, end, 0.02, H, to, name, LIT.side, [0.56, 0.58, 0.61], { u: Math.floor(roll(8 + to) * 4) * 6 });
            frame.side(edge + to * 0.04, door, end, 0.02, 0.9, to, 'cloth', LIT.side, times(paint, 0.9));
        }
    }
    // Two strips of light along the garage, so that from the road they lie one behind the other.
    for (const q of [1.55, 4.45]) {
        frame.level(x + q - 0.09, x + q + 0.09, door + 0.5, end - 0.3, H - 0.03, -1, 'cloth', LIT.lamp, PAINT.glow);
    }
    for (const q of [1.6, 4.4]) {
        frame.level(x + q - 0.05, x + q + 0.05, door, end - Math.min(1.4, deep * 0.4), 0.03, 1, 'cloth', LIT.floor, [0.55, 0.56, 0.58]);
    }
    if (deep > 5) {
        // The gantry over the car's place.
        frame.box(x + 1.7, x + 4.3, door + 2.1, door + 2.4, 2.95, 3.2, 'cloth', LIT.side, times(paint, 0.7), { under: true });
        const what = roll(9);
        if (what < 0.36) {
            car(frame, x + 3, door + 0.75, paint, roll(10));
        } else if (what < 0.52) {
            covered(frame, x + 3, door + 0.75, mix(PAINT.under, paint, 0.45));
        }
    }
    const stand = (name, px, pz) => frame.card(name, x + px, Math.min(door + pz, end - 0.12), 0.02, LIT.things, PAINT.white, { flip: roll(px) < 0.5 });
    stand(roll(11) < 0.5 ? 'trolley' : 'desk', 0.95, deep * (0.55 + 0.35 * roll(12)));
    stand(roll(13) < 0.5 ? 'rack' : 'stack', 5.05, deep * (0.5 + 0.4 * roll(14)));
    const crew = 1 + Math.floor(roll(15) * 2.6);
    for (let k = 0; k < crew; k++) {
        stand(`crew${suit}`, 0.7 + 4.6 * roll(16 + k), 0.3 + Math.max(0, deep - 1.2) * roll(20 + k));
    }
}

/** A car with its nose to the road, on stands or on its wheels. */
function car(frame, x, z, paint, roll) {
    const lift = roll < 0.55 ? 0.34 : 0.1;
    const y = 0.02 + lift;
    const light = [0.95, 0, 0.05];
    const tone = times(paint, 1.5);
    const black = times(PAINT.dark, 1.3);
    // Nose and cell, pods, engine cover, floor.
    frame.body(x, z, y, [[0.05, 0.1, 0.12, 0.2, 0.26, 0.06], [1.1, 0.2, 0.14, 0.34, 0.42, 0.13], [2.1, 0.33, 0.1, 0.5, 0.6, 0.24], [2.75, 0.38, 0.08, 0.55, 0.62, 0.3]], tone, light);
    frame.body(x, z, y, [[2.5, 0.72, 0.1, 0.42, 0.52, 0.5], [3.1, 0.78, 0.08, 0.42, 0.56, 0.5], [4.3, 0.52, 0.08, 0.28, 0.4, 0.3], [4.8, 0.3, 0.1, 0.24, 0.32, 0.2]], tone, light);
    frame.body(x, z, y, [[2.95, 0.16, 0.5, 0.85, 0.98, 0.1], [3.7, 0.15, 0.4, 0.74, 0.86, 0.06], [5, 0.06, 0.24, 0.44, 0.5, 0.02]], times(tone, 0.8), light);
    frame.body(x, z, y, [[1.9, 0.62, 0, 0.05, 0.06, 0.6], [4.9, 0.72, 0, 0.05, 0.06, 0.7]], black, light);
    // Wings, the ring before the driver's head.
    frame.body(x, z, y, [[0, 0.93, 0.05, 0.1, 0.12, 0.9], [0.45, 0.93, 0.08, 0.16, 0.18, 0.9]], times(tone, 0.8), light);
    frame.body(x, z, y, [[4.85, 0.5, 0.66, 0.8, 0.82, 0.5], [5.25, 0.5, 0.72, 0.92, 0.94, 0.5]], times(tone, 0.8), light);
    frame.body(x, z, y, [[2.2, 0.03, 0.55, 0.76, 0.78, 0.02], [2.55, 0.2, 0.74, 0.8, 0.83, 0.18]], black, light);
    if (lift < 0.2) {
        const wheel = [[0, 0.24, 0.48], [0.1, 0.08, 0.64], [0.36, 0, 0.72], [0.62, 0.08, 0.64], [0.72, 0.24, 0.48]];
        for (const [dx, dz, w] of [[-0.78, 0.75, 0.16], [0.78, 0.75, 0.16], [-0.74, 4.35, 0.2], [0.74, 4.35, 0.2]]) {
            frame.body(x + dx, z + dz, 0.02, wheel.map(([d, y0, y1]) => [d, w, y0, y1 - 0.02, y1, w * 0.9]), black, light);
        }
        return;
    }
    for (const dz of [1.2, 4.4]) {
        frame.box(x - 0.22, x + 0.22, z + dz, z + dz + 0.3, 0.02, y + 0.06, 'cloth', LIT.things, times(PAINT.pale, 0.6), { bare: true });
    }
}

/** A car under its cover: the cloth falls from nose, cockpit, air box and wing to the floor. */
function covered(frame, x, z, tone) {
    const rings = [
        [0, 0.86, 0, 0.16, 0.24, 0.78], [0.6, 0.94, 0, 0.3, 0.5, 0.6], [1.7, 0.92, 0, 0.42, 0.66, 0.4], [2.7, 0.94, 0, 0.6, 0.92, 0.24],
        [3.1, 0.92, 0, 0.62, 1.1, 0.18], [3.9, 0.94, 0, 0.6, 0.9, 0.3], [4.6, 0.96, 0, 0.72, 0.98, 0.56], [5.1, 0.9, 0, 0.7, 0.96, 0.56],
    ];
    frame.body(x, z, 0.02, rings, tone, [0.95, 0, 0.05]);
}

/** The floor above, a terrace with its guests under a roof on steel; stairs at uneven places. */
function terrace(frame, { depth, night, seed }) {
    const { slab, top } = SIZE;
    const L = frame.length;
    const wall = Math.min(4.6, depth * 0.5);
    canopy(frame, night, 'board1', PAINT.white);
    frame.level(0, L, 0.1, wall, slab + 0.02, 1, 'concrete', LIT.out, times(PAINT.pale, 0.9));
    frame.face(0, L, 5.2, 5.95, 0.14, 'rail', LIT.out, times(PAINT.steel, 2.4), { v: [0.3, 1] });
    frame.face(0, L, slab, 7.4, wall, 'lounge', night ? [1, 0.8, 0.3] : [0.5, 0.8, 0.3], [0.8, 0.8, 0.82], { u: 6 });
    // The stairs and the race tower: plain walls, no two the same distance apart.
    const cores = [[0, 5.5], [L * (0.3 + 0.12 * hashNoise(seed + 2)), 9], [L * (0.66 + 0.1 * hashNoise(seed + 4)), 6.5], [L - 5, 5]];
    for (const [x, wide] of cores) {
        frame.box(x, x + wide, 0.35, wall + 0.3, slab, 7.6, 'clad', LIT.out, times(PAINT.white, 0.82));
        frame.face(x + 1, x + wide - 1, 5.3, 6.9, 0.32, 'lounge', night ? [1, 0.8, 0.3] : LIT.glass, [0.8, 0.8, 0.82], { u: x % 20 });
    }
    // Guests: at the rail and behind, in pieces with room between.
    for (let k = 0; k + 1 < cores.length; k++) {
        const to = cores[k + 1][0] - 0.4;
        let x = cores[k][0] + cores[k][1] + 0.4;
        for (let n = 0; x < to - 3; n++) {
            const wide = Math.min(to - x, 9 + 16 * hashNoise(seed + k * 9 + n * 2.3));
            frame.crowd(x, x + wide, 0.5, slab + 0.02, [night ? 0.16 : 0, 0, 0.95], [1.15, 1.15, 1.15], seed + k * 5 + n);
            if (hashNoise(seed + n * 4.1 + k) < 0.7) {
                frame.crowd(x + 0.4, x + wide, 1.7, slab + 0.02, [night ? 0.16 : 0, 0, 0.7], [1, 1, 1], seed + 60 + k * 5 + n);
            }
            x += wide + 1 + 6 * hashNoise(seed + n * 1.9 + k * 3);
        }
    }
    // The roof: a plate that rises towards the road, a girder under its edge, posts at every sixteen metres or so.
    const lift = 0.36;
    frame.level(0, L, 0.02, depth - 0.02, top - lift, 1, 'clad', LIT.out, PAINT.roof, { slope: lift });
    frame.level(0, L, 0.02, wall + 0.4, top - lift - 0.24, -1, 'clad', night ? [0.3, 0, 0.5] : LIT.shade, PAINT.under, { slope: lift });
    frame.face(0, L, top - 0.36, top, 0.02, 'clad', LIT.out, PAINT.white);
    frame.face(0, L, 6.86, 7.62, 0.9, 'truss', LIT.shade, times(PAINT.steel, 2));
    let post = 5.5;
    for (let n = 0; post < L - 4; n++) {
        frame.box(post - 0.08, post + 0.08, 0.82, 0.98, slab, 7.5, 'cloth', LIT.shade, times(PAINT.steel, 1.6), { bare: true });
        post += 13 + 6 * hashNoise(seed + n * 6.1);
    }
}

/** The floor above as one long window under a white blade; here and there it opens to a terrace. */
function glazed(frame, { depth, night, seed }) {
    const { slab, top } = SIZE;
    const L = frame.length;
    canopy(frame, night, 'board2', PAINT.white);
    let x = 0;
    for (let n = 0; x < L; n++) {
        const roll = (k) => hashNoise(seed + n * 5.7 + k);
        const open = n % 2 === 1;
        const wide = open ? 12 + 10 * roll(1) : 30 + 26 * roll(2);
        const to = L - x - wide < 8 ? L : x + wide;
        if (open && to < L && depth > 6) {
            const wall = 3.4;
            frame.level(x, to, 0.1, wall, slab + 0.02, 1, 'concrete', LIT.out, times(PAINT.pale, 0.9));
            frame.face(x, to, slab, 7.42, wall, 'lounge', night ? [1, 0.8, 0.3] : [0.5, 0.8, 0.3], [0.8, 0.8, 0.82], { u: x });
            frame.side(x, 0.3, wall, slab, 7.42, 1, 'clad', LIT.shade, PAINT.pale);
            frame.side(to, 0.3, wall, slab, 7.42, -1, 'clad', LIT.shade, PAINT.pale);
            frame.crowd(x + 0.3, to - 0.3, 0.55, slab + 0.02, [night ? 0.2 : 0, 0, 0.9], [1.15, 1.15, 1.15], seed + n);
            frame.crowd(x + 0.9, to - 0.6, 1.6, slab + 0.02, [night ? 0.2 : 0, 0, 0.7], [1, 1, 1], seed + n + 40);
            frame.face(x, to, 5.2, 5.95, 0.14, 'rail', LIT.out, times(PAINT.steel, 2.4), { v: [0.3, 1] });
        } else {
            frame.face(x, to, slab, 7.42, 0.3, 'lounge', night ? [1.05, 1, 0.3] : LIT.glass, [0.9, 0.9, 0.92], { u: Math.floor(roll(3) * 12) * 2 });
        }
        x = to;
    }
    frame.level(0, L, 0.02, depth - 0.02, top - 0.02, 1, 'clad', LIT.out, PAINT.roof);
    frame.face(0, L, 7.42, top, 0.02, 'clad', LIT.out, PAINT.white);
    frame.level(0, L, 0.02, Math.min(3.6, depth), 7.42, -1, 'clad', night ? [0.3, 0, 0.5] : LIT.shade, PAINT.under);
    if (night) {
        frame.face(0, L, 7.42, 7.5, 0.01, 'cloth', [1.5, 0, 0], PAINT.glow);
    }
}

/** On a street: containers, some with windows, and tents over the garages. */
function stacked(frame, { depth, night, seed }) {
    const { slab, top } = SIZE;
    const L = frame.length;
    const far = Math.min(depth - 0.1, 6.5);
    canopy(frame, night, 'board1', PAINT.white);
    frame.level(0, L, 0.05, depth - 0.05, slab, 1, 'concrete', LIT.out, times(PAINT.pale, 0.9));
    const paints = [PAINT.white, [0.5, 0.51, 0.53], [0.09, 0.12, 0.19], PAINT.white, [0.62, 0.6, 0.55]];
    let x = 0.2;
    for (let n = 0; x < L - 3; n++) {
        const roll = (k) => hashNoise(seed + n * 3.3 + k);
        if (roll(1) < 0.3) {
            // A tent: canvas walls, a window along them, a roof with a peak.
            const wide = Math.min(L - 0.2 - x, 9);
            const eaves = 6.7;
            frame.face(x, x + wide, slab, eaves, 0.3, 'cloth', LIT.out, PAINT.white);
            frame.face(x + 0.6, x + wide - 0.6, slab + 0.35, eaves - 0.3, 0.27, 'lounge', night ? [1, 0.8, 0.3] : LIT.glass, [0.85, 0.85, 0.87], { u: Math.floor(roll(2) * 12) * 2, v: [0.05, 0.75] });
            for (const [edge, to] of [[x, -1], [x + wide, 1]]) {
                frame.side(edge, 0.3, far, slab, eaves, to, 'cloth', LIT.out, times(PAINT.white, 0.9));
            }
            const middle = x + wide / 2;
            const peak = frame.spot(middle, (0.3 + far) / 2, top);
            const corner = [[x - 0.15, 0.1], [x + wide + 0.15, 0.1], [x + wide + 0.15, far], [x - 0.15, far]].map(([px, pz]) => frame.spot(px, pz, eaves));
            const { out, right } = frame.axes(middle);
            const [vTop, vFoot, w] = STRIPS.cloth;
            [out, right, times(out, -1), times(right, -1)].forEach((dir, k) => {
                frame.quad([corner[k], corner[(k + 1) % 4], peak, peak], [dir[0] * 0.4, 0.9, dir[2] * 0.4], [0, wide / w, vFoot, vTop], night ? [0.12, 0, 1] : LIT.out, PAINT.white);
            });
            x += wide + 0.7;
            continue;
        }
        const wide = Math.min(L - 0.2 - x, 12);
        const windows = roll(3) < 0.62;
        const paint = windows ? PAINT.white : paints[Math.floor(roll(4) * paints.length)];
        const z = 0.3 + 0.35 * roll(5) * Math.min(1, depth / 6);
        const eaves = slab + 2.6;
        frame.face(x, x + wide, slab, eaves, z, 'container', windows ? [night ? 0.9 : 0.06, 0.7, 1] : LIT.out, paint, { u: windows ? 12 : 0 });
        for (const [edge, to] of [[x, -1], [x + wide, 1]]) {
            frame.side(edge, z, far, slab, eaves, to, 'container', LIT.out, times(paint, 0.9), { u: 3 });
        }
        frame.level(x, x + wide, z, far, eaves, 1, 'clad', LIT.out, times(paint, 0.9));
        if (roll(6) < 0.45 && wide > 10) {
            // A rail alone: guests on its roof would stand higher than today's box.
            frame.face(x, x + wide, eaves, top, z + 0.1, 'rail', LIT.out, times(PAINT.steel, 2.4), { v: [0, 0.56] });
        }
        x += wide + 0.25 + 1.2 * roll(7);
    }
}

/** The edge of the storey above: its underside, and a board along the whole front. */
function canopy(frame, night, board, tone) {
    const L = frame.length;
    frame.level(0, L, 0, SIZE.door + 0.05, 4.28, -1, 'clad', night ? [0.5, 0, 0.4] : LIT.shade, PAINT.under);
    frame.face(0, L, 4.28, 5.22, 0, board, [night ? 0.1 : 0, 0, 1, CALM.ground[board]], tone, { u: 3 });
    frame.face(0, L, SIZE.slab, 5.22, 0.1, 'cloth', LIT.shade, PAINT.pale, { to: -1 });
}

/** Back, ends, what stands on the roof. */
function shell(frame, { depth, seed, kind, night }) {
    const L = frame.length;
    const { top } = SIZE;
    const flat = kind === 'street' ? SIZE.slab : top - 0.3;
    frame.face(0, L, 0, flat, depth, 'door', LIT.out, PAINT.pale, { to: -1 });
    frame.face(0, L, -4, 0, depth, 'concrete', LIT.out, PAINT.pale, { to: -1 });
    if (kind !== 'street') {
        // The paddock's side: glass along the upper floor, a pale line and its shade, a dark plinth. Lines, so that nothing beats from afar.
        frame.face(0.6, L - 0.6, SIZE.slab + 0.75, top - 0.95, depth + 0.04, 'cloth', LIT.pier, [0.07, 0.09, 0.105], { to: -1 });
        frame.face(0, L, SIZE.slab - 0.12, SIZE.slab + 0.16, depth + 0.05, 'cloth', LIT.out, times(PAINT.white, 0.95), { to: -1 });
        frame.face(0, L, SIZE.slab - 0.75, SIZE.slab - 0.12, depth + 0.03, 'cloth', LIT.shade, times(PAINT.pale, 0.55), { to: -1 });
        frame.face(0, L, 0, 0.7, depth + 0.03, 'cloth', LIT.pier, times(PAINT.steel, 1.4), { to: -1 });
    }
    // The ends are darker than the front: a car sees one of them step out of the garages' row.
    for (const [x, to] of [[0, -1], [L, 1]]) {
        frame.side(x, 0, depth, 0, SIZE.slab, to, 'clad', LIT.out, times(PAINT.pale, 0.75));
        frame.side(x, 0, depth, -4, 0, to, 'concrete', LIT.out, PAINT.pale);
        if (kind !== 'street') {
            frame.side(x, kind === 'modern' ? 0.3 : Math.min(depth * 0.45, 4.6), depth, SIZE.slab, top - 0.3, to, 'clad', LIT.out, times(PAINT.pale, 0.75));
        }
    }
    if (depth < 6) {
        return;
    }
    if (kind !== 'street') {
        // The name on both ends, for who comes down the straight: the first 6.2 m of the boards, half as large again.
        const [boardTop, boardFoot, wide] = STRIPS[kind === 'modern' ? 'board2' : 'board1'];
        for (const [x, to] of [[-0.04, -1], [L + 0.04, 1]]) {
            const u = to > 0 ? [0, 6.2 / wide] : [6.2 / wide, 0];
            frame.quad([frame.spot(x, 1, 5.4), frame.spot(x, 10.3, 5.4), frame.spot(x, 10.3, 6.81), frame.spot(x, 1, 6.81)], times(frame.axes(x).right, to), [...u, boardFoot, boardTop], night ? [0.3, 0, 1] : LIT.out, PAINT.white);
        }
    }
    // Machines on the roof's rear half, then poles with a flag in a team's paint or a lamp: no two gaps alike.
    let x = 6;
    for (let n = 0; x < L - 8; n++) {
        const roll = (k) => hashNoise(seed + 90 + n * 4.9 + k);
        const wide = 1.6 + 3 * roll(1);
        const roof = kind === 'street' ? SIZE.slab : top - 0.4;
        frame.box(x, x + wide, depth - 4.4, depth - 2.6, roof, roof + 0.75 + 0.5 * roll(2), 'door', LIT.out, times(PAINT.pale, 0.9));
        const pole = x + wide + 1.5;
        const high = top + 5;
        frame.box(pole - 0.05, pole + 0.05, depth - 1.6, depth - 1.5, roof, high, 'cloth', LIT.out, times(PAINT.pale, 0.8));
        if (n % 3 === 1) {
            // A lamp: an arm with two heads that look down on the lane and on the paddock.
            frame.box(pole - 0.04, pole + 0.04, depth - 2.5, depth - 0.6, high - 0.08, high, 'cloth', LIT.out, times(PAINT.pale, 0.8));
            for (const z of [depth - 2.6, depth - 1]) {
                frame.box(pole - 0.22, pole + 0.22, z, z + 0.5, high, high + 0.1, 'cloth', LIT.out, PAINT.pale);
                frame.level(pole - 0.2, pole + 0.2, z + 0.02, z + 0.48, high - 0.01, -1, 'cloth', night ? [4, 0, 0] : LIT.out, PAINT.glow);
            }
        } else {
            const paint = TEAMS[Math.floor(roll(4) * TEAMS.length)];
            for (const to of [1, -1]) {
                frame.face(pole + 0.06, pole + 1.36, high - 3.3, high - 0.1, depth - 1.55, 'cloth', LIT.out, times(paint, 0.62), { to, high: times(paint, 0.55) });
            }
        }
        x += 13 + 15 * roll(3);
    }
}

/**
 * The teams' places on the pit wall: a desk with screens, three seats, a small
 * roof. They stand in three rows, wall to wall: one by one, each hid the lit
 * garages behind it three times a second.
 */
function perches(frame, span, { seed, night }) {
    const wide = 4.4;
    const places = [[0.08, 4], [0.42, 3], [0.74, 3]].flatMap(([share, count], row) => Array.from({ length: count }, (_, n) => span * (share + 0.05 * hashNoise(seed + row * 3.7)) + n * (wide + 0.35)));
    for (const [k, x] of places.entries()) {
        const roll = (n) => hashNoise(seed + k * 8.3 + n);
        const paint = TEAMS[(k * 7 + seed + 3) % TEAMS.length];
        frame.box(x, x + wide, 0.02, 0.6, 0, 1.05, 'cloth', LIT.out, PAINT.dark);
        // Screens: their backs to the road, their light to the lane, low enough to see over.
        frame.box(x + 0.15, x + wide - 0.15, 0.16, 0.26, 1.12, 1.56, 'cloth', LIT.out, times(PAINT.steel, 0.8));
        frame.face(x + 0.25, x + wide - 0.25, 1.15, 1.53, 0.27, 'back2', [night ? 1.3 : 0.5, 0, 0], [0.9, 0.9, 0.95], { to: -1, u: 1.1, v: [0.28, 0.42] });
        for (const px of [x + 0.05, x + wide - 0.05]) {
            frame.box(px - 0.04, px + 0.04, 0.3, 0.38, 0, 2.62, 'cloth', LIT.out, PAINT.steel);
        }
        frame.box(x - 0.1, x + wide + 0.1, 0.02, 1.55, 2.6, 2.72, 'cloth', LIT.out, mix(paint, PAINT.under, 0.3), { under: true });
        for (let n = 0; n < 3; n++) {
            if (roll(4 + n) < 0.8) {
                const seat = x + 0.8 + n * 1.35;
                frame.card(`sit${Math.floor(roll(7 + n) * 3)}`, seat, 1.15, 0.72, [night ? 0.12 : 0, 0, 0.6], PAINT.white, { flip: roll(10 + n) < 0.5 });
                frame.box(seat - 0.08, seat + 0.08, 1.08, 1.24, 0, 0.76, 'cloth', LIT.shade, PAINT.steel, { bare: true });
            }
        }
    }
}

/** The pit lane's speed board; `to`: on which side of it the cars come. */
function speedBoard(frame, to) {
    const [left, wide, high] = ITEMS.sign;
    const [top, foot, all, tall] = STRIPS.items;
    const up = foot + ((top - foot) * high) / tall;
    const { right } = frame.axes(0.5);
    // From left to right for the drivers.
    const edge = to > 0 ? [-wide / 2, wide / 2] : [wide / 2, -wide / 2];
    for (const [side, u] of [[to, [left, left + wide]], [-to, [left + wide, left]]]) {
        frame.quad([frame.spot(0.5, edge[0], 0), frame.spot(0.5, edge[1], 0), frame.spot(0.5, edge[1], high), frame.spot(0.5, edge[0], high)], times(right, side), [u[0] / all, u[1] / all, foot, up], LIT.out, side === to ? PAINT.white : PAINT.steel);
    }
}

/** A plain box for the sun: roof, back, both ends, the storey over the doors. */
function hull({ length, spot }, depth) {
    const position = [];
    const quad = (a, b, c, d) => position.push(...a, ...b, ...c, ...a, ...c, ...d);
    const pieces = Math.max(1, Math.ceil(length / 24));
    const sections = [[0, SIZE.top, depth, SIZE.top], [depth, -1, depth, SIZE.top], [0, 4.3, 0, 5.2], [0, 7.4, 0, SIZE.top], [0, 4.4, depth, 4.4]];
    for (let k = 0; k < pieces; k++) {
        const [p, q] = [(length * k) / pieces, (length * (k + 1)) / pieces];
        for (const [z0, y0, z1, y1] of sections) {
            quad(spot(p, z0, y0), spot(q, z0, y0), spot(q, z1, y1), spot(p, z1, y1));
        }
    }
    for (const x of [0, length]) {
        quad(spot(x, 0, -1), spot(x, depth, -1), spot(x, depth, SIZE.top), spot(x, 0, SIZE.top));
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
    geometry.computeBoundingSphere();

    return geometry;
}

/** Lamps, glass and paint in one program: aLight says how much of each a corner has. */
function pitMaterial(picture, maxAniso, night, motion) {
    const map = new THREE.Texture(picture);
    map.flipY = false;
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.anisotropy = Math.min(8, maxAniso);
    map.needsUpdate = true;
    // The garages' lamps by day are a share of the sun, so that they fade with it.
    const lamps = night ? `vec3( ${LIGHT.night.toFixed(3)} )` : `vec3( dot( directionalLights[ 0 ].color, vec3( 0.2126, 0.7152, 0.0722 ) ) * ${(LIGHT.day / Math.PI).toFixed(4)} )`;

    return applyPatch(new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.82, metalness: 0, alphaTest: 0.5 }), {
        name: 'real-pits',
        uniforms: passingUniforms(motion),
        vertexHead: 'attribute vec4 aLight;\nvarying vec4 vPitLight;\nvarying vec3 vPitAt;\nvarying vec3 vPitSide;',
        vertexMain: 'vPitLight = aLight;\nvPitAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;\nvPitSide = vec3( normal.z, 0.0, - normal.x );',
        fragmentHead: `varying vec4 vPitLight;\nvarying vec3 vPitAt;\nvarying vec3 vPitSide;\n${PASSING}`,
        replace: [
            // Glass is where the picture is dark; its frames stay paint.
            ['alphatest_fragment', `#include <alphatest_fragment>
	vec3 pitPaint = diffuseColor.rgb;
	if ( vPitLight.w > 0.0 ) {
		vec2 pitPass = passing( vPitAt, normalize( vPitSide ) );
		float pitCalm = smoothstep( ${CALM.beats[0].toFixed(1)}, ${CALM.beats[1].toFixed(1)}, pitPass.x / ${CALM.word.toFixed(1)} ) * smoothstep( ${CALM.degrees[0].toFixed(1)}, ${CALM.degrees[1].toFixed(1)}, pitPass.y * ${CALM.word.toFixed(1)} );
		pitPaint = mix( pitPaint, mix( vec3( 0.88, 1.0, 1.36 ), vec3( 0.98, 1.0, 1.04 ), step( 0.3, vPitLight.w ) ) * vPitLight.w, pitCalm * ${CALM.most.toFixed(2)} );
	}
	float pitGlass = vPitLight.y * ( 1.0 - smoothstep( 0.16, 0.24, dot( pitPaint, vec3( 0.2126, 0.7152, 0.0722 ) ) ) );
	diffuseColor.rgb = mix( pitPaint * vPitLight.z, vec3( 0.42, 0.5, 0.56 ), pitGlass );`],
            ['roughnessmap_fragment', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( roughnessFactor, 0.1, pitGlass );'],
            ['metalnessmap_fragment', '#include <metalnessmap_fragment>\n\tmetalnessFactor = mix( metalnessFactor, 0.85, pitGlass );'],
            ['lights_fragment_end', `#include <lights_fragment_end>
	#if NUM_DIR_LIGHTS > 0
		reflectedLight.indirectDiffuse += diffuseColor.rgb * ( 1.0 - pitGlass ) * directionalLights[ 0 ].color * ( ${(night ? 0.05 : LIGHT.bounce).toFixed(2)} * RECIPROCAL_PI );
		totalEmissiveRadiance += pitPaint * vPitLight.x * ${lamps};
	#endif`],
        ],
    });
}
