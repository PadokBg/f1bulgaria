// POV framing-study variants (wave-1 study for the wave-4 padok profile, lead decision D7): the game's onboard
// constants re-derived per variant WITHOUT touching resources/js/game. server.mjs serves a variant's module set under
// /game-study/<key>/: the snapshot's modules byte for byte, except
//   camera.js           CHASE_TUNING.onboardPitch                        (p, degrees; the game: 4.5)
//   cockpitFraming.js   the padok shim (server.mjs) + ONBOARD_EYE          (l / f / s = lift / forward / side, GAME mm;
//                                                                          the game: lift 40, forward 0, side -30)
//   cockpit.js          WHEEL_TOP_NDC as the rim sight line               (r, degrees below the eye; the game: -0.21 NDC
//                                                                          = 7.474 deg), WHEEL_TOP_SLOPE ('close' top edge,
//                                                                          c, degrees; the game: 12), WHEEL_TOP_EYE (= the
//                                                                          variant's eye, as cockpit-selftest demands),
//                                                                          FULL.floorNdc ('full' heel floor, n; -0.94)
// Every module that reads these (cockpit.js VIEW_PITCH, cockpitLighting uEyeGroup, cockpitTearOff) imports them from the
// variant's own path, so a variant is self-consistent. A parameter left out keeps the game's literal: the empty key
// ('base') serves exactly the /game-padok/ module set.
//
// Key grammar: '_'-separated <letter><number> segments in any order, e.g. p6_l-10_f10_r8.97_c13.5 ('base' = none).

export const GAME_DEFAULTS = Object.freeze({ p: 4.5, l: 40, f: 0, s: -30, r: 7.474, c: 12, n: -0.94 });
const LETTERS = Object.freeze({ p: 'pitchDeg', l: 'liftMm', f: 'forwardMm', s: 'sideMm', r: 'rimDeg', c: 'closeDeg', n: 'fullFloorNdc' });
const NUMBER = /^-?\d+(\.\d+)?$/;
// cockpit.js: tan of the 16:9 frame's half-height at 96 deg horizontal (WHEEL_TOP_NDC is an NDC in that frame)
export const REFERENCE_TAN_V = Math.tan((48 * Math.PI) / 180) / (16 / 9);

export function parseKey(key) {
    if (key === 'base' || key === '') return {};
    const out = {};
    for (const seg of key.split('_')) {
        const letter = seg[0];
        const num = seg.slice(1);
        if (!(letter in LETTERS) || !NUMBER.test(num)) throw new Error(`bad variant segment '${seg}' in '${key}'`);
        if (letter in out) throw new Error(`variant '${key}' sets '${letter}' twice`);
        out[letter] = Number(num);
    }
    return out;
}

const fmt = (v) => String(Number(v.toFixed(3)));

export function formatKey(params) {
    const segs = Object.keys(LETTERS).filter((k) => params[k] != null).map((k) => `${k}${fmt(params[k])}`);
    return segs.length ? segs.join('_') : 'base';
}

/** The variant's effective constants (game defaults filled in), for reports. */
export function describe(params) {
    const all = { ...GAME_DEFAULTS, ...params };
    return Object.fromEntries(Object.entries(LETTERS).map(([k, name]) => [name, all[k]]));
}

function replaceOnce(src, re, rep, file) {
    const hits = src.match(new RegExp(re.source, `${re.flags.replace('g', '')}g`));
    if (!hits || hits.length !== 1) {
        throw new Error(`${file}: pattern ${re} matched ${hits ? hits.length : 0} times (the snapshot changed?); the variant cannot be served`);
    }
    return src.replace(re, rep);
}

export function patchCamera(src, params) {
    if (params.p == null) return src;
    return replaceOnce(src, /onboardPitch: \(4\.5 \* Math\.PI\) \/ 180,/, `onboardPitch: (${fmt(params.p)} * Math.PI) / 180,`, 'camera.js');
}

function eyeLiteral(params) {
    const a = { ...GAME_DEFAULTS, ...params };
    return `Object.freeze({ side: ${(a.s / 1000).toFixed(4)}, lift: ${(a.l / 1000).toFixed(4)}, forward: ${(a.f / 1000).toFixed(4)} })`;
}

const eyeChanged = (params) => params.l != null || params.f != null || params.s != null;

export function patchCockpit(src, params) {
    let out = src;
    if (params.r != null) {
        const ndc = -Math.tan((params.r * Math.PI) / 180) / REFERENCE_TAN_V;
        out = replaceOnce(out, /export const WHEEL_TOP_NDC = -0\.21;/, `export const WHEEL_TOP_NDC = ${ndc.toFixed(6)};`, 'cockpit.js');
    }
    if (eyeChanged(params)) {
        out = replaceOnce(out, /export const WHEEL_TOP_EYE = Object\.freeze\(\{ side: -0\.030, lift: 0\.040, forward: 0 \}\);/,
            `export const WHEEL_TOP_EYE = ${eyeLiteral(params)};`, 'cockpit.js');
    }
    if (params.c != null) {
        out = replaceOnce(out, /export const WHEEL_TOP_SLOPE = -Math\.tan\(THREE\.MathUtils\.degToRad\(12\)\);/,
            `export const WHEEL_TOP_SLOPE = -Math.tan(THREE.MathUtils.degToRad(${fmt(params.c)}));`, 'cockpit.js');
    }
    if (params.n != null) {
        out = replaceOnce(out, /const FULL = Object\.freeze\(\{ widthShare: 0\.48, sizeFovH: 86, floorNdc: -0\.94 \}\);/,
            `const FULL = Object.freeze({ widthShare: 0.48, sizeFovH: 86, floorNdc: ${fmt(params.n)} });`, 'cockpit.js');
    }
    return out;
}

/** Appended to the padok cockpitFraming.js shim: a local export shadows the `export *` of the same name. */
export function framingOverrides(params) {
    return eyeChanged(params) ? `export const ONBOARD_EYE = ${eyeLiteral(params)};\n` : '';
}
