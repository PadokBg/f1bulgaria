/**
 * Halls (realCity.js): the long low buildings beside a circuit in the country,
 * which realCity.js would otherwise cut into a street of town houses. Old pit
 * buildings, clubhouses, sheds, sports halls: whole outlines in sheet and
 * glass, with a plinth, a band of windows, an eaves board and a shallow roof.
 *
 * Everything on a wall runs along it from end to end. A door or a pillar every
 * few metres would pass the car as a beat; a line does not. The few doors are
 * in the wall's own colour, far from one another, at uneven gaps, and only
 * where the road is not beside them.
 *
 * No hall stands higher than the box it replaces. Deterministic (hashNoise);
 * visual only.
 */

import { SURFACE } from './cityForms.js';
import { hashNoise } from './decor.js';
import { outlineSpan } from './facades.js';

/** A hall: at least so long, or so much ground under it (square metres); never higher (metres). */
const HALL = Object.freeze({ long: 44, area: 900, high: 16.5 });

/** Metres: how far the eaves stand out, the most a roof climbs, the least a wall keeps under it. */
const ROOF = Object.freeze({ over: 0.6, rise: 2.4, wall: 3.6 });

/** Nearer than this to the road a long narrow hall has glass in place of sheet: pits, lounges, a club. */
const CLUB = Object.freeze({ far: 60, shape: 2.6 });

/** Glass that shows the sky: a dark one would be a navy stripe between white ones. */
const GLASS = { colour: '87939b', shade: 0.85, rough: 0.2 };

/**
 * What the halls of a place are made of, sRGB: sheets, the board under the
 * eaves, the roof. circuits.js `realCity.halls` names one.
 */
export const HALLS = Object.freeze({
    airfield: { walls: ['bdc1c3', 'b1b8bb', 'c4c4bf', 'a7b1ae'], board: 'dfe2e2', roof: '8f989c' },
    delta: { walls: ['d2d5d5', 'c5cacb', 'd7d3ca'], board: 'a94f45', roof: 'a2aaae' },
    valley: { walls: ['cec7b7', 'c8c5bd', 'd1bfa6', 'bfc3bf'], board: 'ded7c8', roof: 'a39a8c' },
    hills: { walls: ['d3ccba', 'ccbfa8', 'd5d0c6'], board: 'a4684f', roof: 'a8785f' },
    plain: { walls: ['d1cec6', 'c9c3b5', 'c3c8c6'], board: '96413a', roof: '8d8781' },
    bay: { walls: ['d0d4d4', 'c2cacb', 'd3cfc4'], board: 'e0e3e2', roof: 'b4bbbc' },
    beach: { walls: ['d5d2ca', 'cbd2d0', 'd7ccbc'], board: 'e4e1d8', roof: 'c3c4bf' },
});

/** Whether an outline is a hall: long or large, and low. */
export function isHall(ring, high) {
    const [length, depth, area] = outlineSpan(ring);

    return high < HALL.high && (length >= HALL.long || Math.abs(area) >= HALL.area) && depth > 5;
}

/**
 * @param {import('./cityForms.js').CityBuilder} out
 * @param {object} hall
 * @param {Array<[number, number]>} hall.ring  Its area positive, [x, z]
 * @param {number} hall.top    The box's roof, metres in the world
 * @param {number} hall.street The land at its middle
 * @param {number} hall.far    Metres to the middle of the road
 * @param {number} hall.seed
 * @param {keyof typeof HALLS} hall.look
 * @param {(x: number, z: number) => number} land  The drawn land's height
 * @returns {{eaves: number, rise: number}}
 */
export function buildHall(out, { ring, top, street, far, seed, look }, land) {
    const { walls, board, roof } = HALLS[look];
    const [length, depth] = outlineSpan(ring);
    const roll = (n) => hashNoise(seed * 1.37 + n);
    const plain = ring.length === 4;
    const rise = plain && depth < 60 && top - street > ROOF.wall + 1 ? Math.min(ROOF.rise, 0.09 * depth, top - street - ROOF.wall) : 0;
    const eaves = top - rise;
    const high = eaves - street;
    const club = far < CLUB.far && length / depth > CLUB.shape;
    const wall = { layer: club ? SURFACE.white : SURFACE.metal, colour: walls[Math.floor(roll(1) * walls.length) % walls.length], rough: 0.7, shade: 0.95 };
    const base = { layer: SURFACE.concrete, colour: 'a7a6a1', shade: 0.8 };

    ring.forEach((a, j) => {
        const b = ring[(j + 1) % ring.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.3) {
            return;
        }
        const n = [(b[1] - a[1]) / len, (a[0] - b[0]) / len];
        const at = (u, away = 0) => [a[0] + ((b[0] - a[0]) * u) / len + n[0] * away, a[1] + ((b[1] - a[1]) * u) / len + n[1] * away];
        let foot = street;
        for (let t = 0, steps = Math.ceil(len / 4); t <= steps; t++) {
            foot = Math.min(foot, land(...at((len * t) / steps)));
        }
        const band = (low, up, how, away = 0, from = 0, to = len) => {
            const [p, q] = [at(from, away), at(to, away)];
            out.face([[p[0], low, p[1]], [q[0], low, q[1]], [q[0], up, q[1]], [p[0], up, p[1]]], [n[0], 0, n[1]], how);
        };
        const plinth = Math.min(street + 0.9, eaves - 2);
        band(foot - 0.8, plinth, base);
        band(plinth, eaves, wall);
        // The eaves' board, a line from end to end.
        out.bar(a, b, n, eaves - 0.75, eaves + 0.02, ROOF.over, { colour: board, shade: 0.95 });
        if (len < 9) {
            return;
        }
        if (club) {
            // Glass along the ground, a ledge, glass along the floor over it.
            const floors = high > 7 ? 2 : 1;
            const each = (eaves - 1 - street) / floors;
            for (let k = 0; k < floors; k++) {
                const low = street + k * each;
                band(low + (k ? 1 : 0.5), low + each - 0.75, GLASS, 0.04, 0.8, len - 0.8);
                if (k > 0) {
                    out.bar(at(0.4), at(len - 0.4), n, low - 0.12, low + 0.14, 1.1, { colour: wall.colour, shade: 0.95 });
                    // The rail before it, two lines.
                    for (const up of [0.62, 1.05]) {
                        out.bar(at(0.5, 1.02), at(len - 0.5, 1.02), n, low + up, low + up + 0.06, 0.05, { colour: '8d9599' });
                    }
                }
            }

            return;
        }
        if (high > 5) {
            band(eaves - 2.1, eaves - 1.15, GLASS, 0.03, 1.5, len - 1.5);
        }
        // Rolled doors, where the road does not run beside them.
        if (far < 38) {
            return;
        }
        const door = Math.min(4.2, high - 2.6);
        for (let u = 6 + roll(j + 5) * 12, k = 0; door > 2.4 && u + 5 < len - 3; u += 16 + roll(j * 7 + k + 9) * 30, k++) {
            band(street - 0.2, street + door, { layer: SURFACE.metal, colour: wall.colour, shade: 0.66, rough: 0.6 }, 0.05, u, u + 4.6);
        }
    });

    if (rise === 0) {
        out.flat(ring, ring.map(() => 0), eaves, { colour: roof, wall: wall.colour });

        return { eaves, rise };
    }
    // Two sheets that meet over the long middle line, and the two gables under them.
    const span = (i) => Math.hypot(ring[(i + 1) % 4][0] - ring[i % 4][0], ring[(i + 1) % 4][1] - ring[i % 4][1]);
    const first = span(0) + span(2) >= span(1) + span(3) ? 0 : 1;
    const [a, b, c, d] = [0, 1, 2, 3].map((i) => ring[(first + i) % 4]);
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const [left, right] = [mid(d, a), mid(b, c)];
    for (const [p, q] of [[a, b], [c, d]]) {
        const [l, r] = p === a ? [left, right] : [right, left];
        const u = [q[0] - p[0], q[1] - p[1]];
        const len = Math.hypot(...u);
        const n = [u[1] / len, -u[0] / len];
        const flat = Math.hypot(p[0] - l[0], p[1] - l[1]);
        const tilt = Math.hypot(flat, rise);
        const drop = (rise * ROOF.over) / flat;
        out.face(
            [[p[0] + n[0] * ROOF.over, eaves + 0.03 - drop, p[1] + n[1] * ROOF.over], [q[0] + n[0] * ROOF.over, eaves + 0.03 - drop, q[1] + n[1] * ROOF.over], [r[0], top + 0.03, r[1]], [l[0], top + 0.03, l[1]]],
            [(n[0] * rise) / tilt, flat / tilt, (n[1] * rise) / tilt],
            { layer: SURFACE.metal, colour: roof, rough: 0.55 },
        );
    }
    for (const [p, q, peak] of [[b, c, right], [d, a, left]]) {
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        out.face([[p[0], eaves, p[1]], [q[0], eaves, q[1]], [peak[0], top, peak[1]]], [(q[1] - p[1]) / len, 0, (p[0] - q[0]) / len], wall);
    }

    return { eaves, rise };
}
