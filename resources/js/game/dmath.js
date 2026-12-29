/**
 * Deterministic trigonometry for the simulation (sim.js, physics.js,
 * collisions.js, race.js, autopilot.js, track.js).
 *
 * Why: the server replays every lap and race in Node and accepts it only when
 * the replay is BIT-EXACT with the browser. Math.sin/cos/tan/atan2 (and
 * hypot, pow, exp) are not required to be correctly rounded, and engines
 * really differ: Chrome 153/154 and Node 25 disagree on ~18% of atan2 inputs
 * and ~3% of sin/cos inputs by one ulp. A race bot re-decides every tick, so
 * one ulp at tick 0 becomes a different race minutes later — the replay is
 * either exact or a different run, never "a few milliseconds off".
 *
 * Everything here uses only + − × / and comparisons (plus Math.round, which
 * the spec defines exactly), and IEEE 754 makes those correctly rounded in
 * every engine, so the results are the same bits everywhere. The kernels are
 * fdlibm/musl's (k_sin, k_cos, s_atan, e_atan2), within 1 ulp of Node's Math
 * (and equal to it on ~99% of inputs); tan is sin/cos of the same reduced
 * argument (≤ 2 ulp). The reduction is exact for |x| < 2^20 · π/2, far more
 * than a heading reaches; beyond it the result loses accuracy but stays
 * deterministic.
 *
 * Changing any constant or step here changes physics output and needs a
 * SIM_VERSION (and RACE_VERSION) bump. dmath-selftest.mjs pins a digest.
 */

// π/2 split as in fdlibm's __ieee754_rem_pio2: PIO2_1 and PIO2_2 carry 33
// bits each, so n·PIO2_1 and n·PIO2_2 are exact for |n| < 2^20; PIO2_1 +
// PIO2_2 + PIO2_2T is π/2 to ~118 bits, enough for any multiple a
// simulation reaches.
const PIO2_1 = 1.57079632673412561417e0; // 0x3FF921FB54400000
const PIO2_2 = 6.07710050630396597660e-11; // 0x3DD0B4611A600000
const PIO2_2T = 2.02226624879595063154e-21; // 0x3BA3198A2E037073
const INV_PIO2 = 6.36619772367581382433e-1; // 2/π

// k_sin.c
const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

// k_cos.c
const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.08757232129817482790e-9;
const C6 = -1.13596475577881948265e-11;

// s_atan.c: atan(0.5), atan(1), atan(1.5), atan(∞) as hi + lo.
const ATAN_HI_0 = 4.63647609000806093515e-1;
const ATAN_HI_1 = 7.85398163397448278999e-1;
const ATAN_HI_2 = 9.82793723247329054082e-1;
const ATAN_HI_3 = 1.57079632679489655800e0;
const ATAN_LO_0 = 2.26987774529616870924e-17;
const ATAN_LO_1 = 3.06161699786838301793e-17;
const ATAN_LO_2 = 1.39033110312309984516e-17;
const ATAN_LO_3 = 6.12323399573676603587e-17;

const AT0 = 3.33333333333329318027e-1;
const AT1 = -1.99999999998764832476e-1;
const AT2 = 1.42857142725034663711e-1;
const AT3 = -1.11111104054623557880e-1;
const AT4 = 9.09088713343650656196e-2;
const AT5 = -7.69187620504482999495e-2;
const AT6 = 6.66107313738753120669e-2;
const AT7 = -5.83357013379057348645e-2;
const AT8 = 4.97687799461593236017e-2;
const AT9 = -3.65315727442169155270e-2;
const AT10 = 1.62858201153657823623e-2;

// e_atan2.c
const PI = 3.14159265358979311600e0;
const PI_LO = 1.22464679914735317720e-16;

/** Beyond this |x|, atan(x) is π/2 to double precision (2^66). */
const ATAN_HUGE = 7.378697629483821e19;

// Reused by every reduction: quadrant and reduced argument as hi + lo (no
// allocation).
let reducedQuadrant = 0;
let reducedHi = 0;
let reducedLo = 0;

/**
 * x = n·π/2 + (hi + lo) with |hi| ≲ π/4; sets reducedQuadrant (n mod 4),
 * reducedHi and reducedLo. fdlibm's medium-range reduction, always taking
 * the second round instead of testing the exponent for cancellation.
 *
 * @param {number} x
 */
function reduce(x) {
    const n = Math.round(x * INV_PIO2);
    const t = x - n * PIO2_1;
    let w = n * PIO2_2;
    const r = t - w;
    w = n * PIO2_2T - (t - r - w);
    const hi = r - w;
    reducedHi = hi;
    reducedLo = r - hi - w;
    reducedQuadrant = n & 3;
}

/** sin(x + y) on [−π/4, π/4], y the tail of x (musl __sin, iy = 1). */
function kernelSin(x, y) {
    const z = x * x;
    const w = z * z;
    const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
    const v = z * x;

    return x - (z * (0.5 * y - v * r) - y - v * S1);
}

/** cos(x + y) on [−π/4, π/4], y the tail of x (musl __cos). */
function kernelCos(x, y) {
    const z = x * x;
    const w = z * z;
    const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
    const hz = 0.5 * z;
    const one = 1 - hz;

    return one + ((1 - one - hz) + (z * r - x * y));
}

/**
 * @param {number} x radians
 * @returns {number}
 */
export function dsin(x) {
    if (x > -7.450580596923828e-9 && x < 7.450580596923828e-9) {
        return x; // |x| < 2^-27: sin x = x to double precision (and keeps −0)
    }
    reduce(x);
    switch (reducedQuadrant) {
        case 0:
            return kernelSin(reducedHi, reducedLo);
        case 1:
            return kernelCos(reducedHi, reducedLo);
        case 2:
            return -kernelSin(reducedHi, reducedLo);
        default:
            return -kernelCos(reducedHi, reducedLo);
    }
}

/**
 * @param {number} x radians
 * @returns {number}
 */
export function dcos(x) {
    reduce(x);
    switch (reducedQuadrant) {
        case 0:
            return kernelCos(reducedHi, reducedLo);
        case 1:
            return -kernelSin(reducedHi, reducedLo);
        case 2:
            return -kernelCos(reducedHi, reducedLo);
        default:
            return kernelSin(reducedHi, reducedLo);
    }
}

/**
 * @param {number} x radians
 * @returns {number}
 */
export function dtan(x) {
    if (x > -7.450580596923828e-9 && x < 7.450580596923828e-9) {
        return x;
    }
    reduce(x);
    const s = kernelSin(reducedHi, reducedLo);
    const c = kernelCos(reducedHi, reducedLo);

    // tan has period π: quadrants 1 and 3 are −cot(r).
    return (reducedQuadrant & 1) === 0 ? s / c : -c / s;
}

/**
 * atan(x) (musl s_atan.c, interval choice by value instead of the high word —
 * the thresholds 7/16, 11/16, 19/16 and 39/16 are exact doubles).
 *
 * @param {number} x
 * @returns {number}
 */
export function datan(x) {
    if (x !== x) {
        return x;
    }
    const negative = x < 0 || (x === 0 && 1 / x < 0);
    let a = negative ? -x : x;
    if (a >= ATAN_HUGE) {
        return negative ? -ATAN_HI_3 : ATAN_HI_3;
    }

    let hi = 0;
    let lo = 0;
    let reduced = true;
    if (a < 0.4375) {
        if (a < 7.450580596923828e-9) {
            return x; // |x| < 2^-27
        }
        reduced = false;
    } else if (a < 1.1875) {
        if (a < 0.6875) {
            hi = ATAN_HI_0;
            lo = ATAN_LO_0;
            a = (2 * a - 1) / (2 + a);
        } else {
            hi = ATAN_HI_1;
            lo = ATAN_LO_1;
            a = (a - 1) / (a + 1);
        }
    } else if (a < 2.4375) {
        hi = ATAN_HI_2;
        lo = ATAN_LO_2;
        a = (a - 1.5) / (1 + 1.5 * a);
    } else {
        hi = ATAN_HI_3;
        lo = ATAN_LO_3;
        a = -1 / a;
    }

    const z = a * a;
    const w = z * z;
    const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
    const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
    if (!reduced) {
        return x - x * (s1 + s2);
    }
    const result = hi - (a * (s1 + s2) - lo - a);

    return negative ? -result : result;
}

/**
 * atan2(y, x) in (−π, π] (musl e_atan2.c for finite arguments).
 *
 * @param {number} y
 * @param {number} x
 * @returns {number}
 */
export function datan2(y, x) {
    if (x !== x || y !== y) {
        return x + y;
    }
    const yNegative = y < 0 || (y === 0 && 1 / y < 0);
    const xNegative = x < 0 || (x === 0 && 1 / x < 0);

    if (y === 0) {
        if (!xNegative) {
            return y; // ±0
        }
        return yNegative ? -PI : PI;
    }
    if (x === 0) {
        return yNegative ? -ATAN_HI_3 : ATAN_HI_3;
    }

    const ratio = y / x;
    const z = datan(ratio < 0 ? -ratio : ratio);
    if (!xNegative) {
        return yNegative ? -z : z;
    }

    return yNegative ? z - PI_LO - PI : PI - (z - PI_LO);
}
