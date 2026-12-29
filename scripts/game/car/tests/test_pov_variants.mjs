// POV framing-study variant checks (Node 20+, no browser):
//
//   node scripts/game/car/tests/test_pov_variants.mjs
//
// variants.mjs: the key grammar round-trips, every patch hits exactly its literal (and a changed literal refuses to
// serve instead of serving a half-applied variant), the rim sight line maps back to the game's WHEEL_TOP_NDC, and the
// empty key ('base') leaves the modules byte for byte. server.mjs studyModule serves a variant from a game root.
// Everything happens in a temporary folder that is removed afterwards. Exit 1 on any failure.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIVE_GAME_DIR, studyModule } from '../pov/server.mjs';
import { GAME_DEFAULTS, REFERENCE_TAN_V, describe, formatKey, framingOverrides, parseKey, patchCamera, patchCockpit } from '../pov/variants.mjs';

let bad = 0;
const check = (name, ok, detail = '') => {
    bad += ok ? 0 : 1;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${name}${detail ? `  [${detail}]` : ''}`);
};
const throws = (fn) => {
    try {
        fn();
        return false;
    } catch {
        return true;
    }
};

// Synthetic modules carrying exactly the game's literals (camera.js / cockpit.js lines the patches target).
const CAMERA = ['export const CHASE_TUNING = Object.freeze({', '    onboardPitch: (4.5 * Math.PI) / 180,', '});', ''].join('\n');
const COCKPIT = ["import * as THREE from 'three';",
    'const FULL = Object.freeze({ widthShare: 0.48, sizeFovH: 86, floorNdc: -0.94 });',
    'export const WHEEL_TOP_NDC = -0.21;',
    'export const WHEEL_TOP_EYE = Object.freeze({ side: -0.030, lift: 0.040, forward: 0 });',
    'export const WHEEL_TOP_SLOPE = -Math.tan(THREE.MathUtils.degToRad(12));', ''].join('\n');

// ---- key grammar
const p = { p: 6.5, l: 30, f: -10, r: 9.474, c: 14 };
check('formatKey / parseKey round-trip', JSON.stringify(parseKey(formatKey(p))) === JSON.stringify(p), formatKey(p));
check("the empty variant is 'base' and parses to {}", formatKey({}) === 'base' && JSON.stringify(parseKey('base')) === '{}');
check('a bad segment, an unknown letter or a repeated letter is refused',
    throws(() => parseKey('p6_x1')) && throws(() => parseKey('p6_l')) && throws(() => parseKey('p6_p7')) && throws(() => parseKey('p6;rm')));
check('describe() fills in the game defaults', describe({ p: 6 }).liftMm === GAME_DEFAULTS.l && describe({ p: 6 }).pitchDeg === 6);

// ---- patches
check('base leaves camera.js and cockpit.js byte for byte', patchCamera(CAMERA, {}) === CAMERA && patchCockpit(COCKPIT, {}) === COCKPIT);
check('pitch patch', patchCamera(CAMERA, { p: 6.5 }).includes('onboardPitch: (6.5 * Math.PI) / 180,'));
const ndc = Number(patchCockpit(COCKPIT, { r: GAME_DEFAULTS.r }).match(/WHEEL_TOP_NDC = (-?[\d.]+);/)[1]);
check("rim 7.474 deg maps back to the game's WHEEL_TOP_NDC -0.21", Math.abs(ndc + 0.21) < 2e-4, String(ndc));
check('the rim sight line is the NDC through REFERENCE_TAN_V (7.474 deg)',
    Math.abs((Math.atan(0.21 * REFERENCE_TAN_V) * 180) / Math.PI - GAME_DEFAULTS.r) < 1e-3);
const ck = patchCockpit(COCKPIT, { l: 30, f: -10, c: 14, n: -0.9 });
check('eye, close slope and floor patches land', ck.includes('WHEEL_TOP_EYE = Object.freeze({ side: -0.0300, lift: 0.0300, forward: -0.0100 })')
    && ck.includes('degToRad(14)') && ck.includes('floorNdc: -0.9 })'), '');
check('ONBOARD_EYE override only when the eye changes', framingOverrides({ p: 6 }) === ''
    && framingOverrides({ l: 25 }).includes('export const ONBOARD_EYE = Object.freeze({ side: -0.0300, lift: 0.0250, forward: 0.0000 })'));
check('a literal that moved in the game refuses to serve (no half-applied variant)',
    throws(() => patchCamera(CAMERA.replace('4.5', '5'), { p: 6 })) && throws(() => patchCockpit(COCKPIT.replace('-0.21', '-0.2'), { r: 8 })));
check('a literal that appears twice refuses too', throws(() => patchCamera(CAMERA + CAMERA, { p: 6 })));

// ---- the live game still carries the literals (informational: other workflows edit resources/js/game)
for (const [file, fn, params] of [['camera.js', patchCamera, { p: 6 }], ['cockpit.js', patchCockpit, { r: 8, l: 30, c: 13, n: -0.9 }]]) {
    try {
        fn(readFileSync(join(LIVE_GAME_DIR, file), 'utf8'), params);
        console.log(`info live ${file}: every study literal present`);
    } catch (error) {
        console.log(`info live ${file}: ${error.message} (re-take the snapshot before wave 4)`);
    }
}

// ---- studyModule from a game root (padok shims need a report: only the non-shim modules are served here)
const tmp = mkdtempSync(join(tmpdir(), 'padok-pov-variants-'));
try {
    const game = join(tmp, 'game');
    mkdirSync(game, { recursive: true });
    writeFileSync(join(game, 'camera.js'), CAMERA);
    writeFileSync(join(game, 'cockpit.js'), COCKPIT);
    writeFileSync(join(game, 'track.js'), 'export const t = 1;\n');
    const cfg = { game: { root: game } };
    check('studyModule patches camera.js', (await studyModule(cfg, 'p7', 'camera.js')).includes('(7 * Math.PI)'));
    check('studyModule patches cockpit.js', (await studyModule(cfg, 'r9_c14', 'cockpit.js')).includes('degToRad(14)'));
    check('studyModule serves other modules byte for byte', (await studyModule(cfg, 'p7', 'track.js')) === 'export const t = 1;\n');
    check('studyModule: a missing module is null (404), a path escape is refused',
        (await studyModule(cfg, 'p7', 'nope.js')) === null && (await studyModule(cfg, 'p7', '..\\x.js')) === null);
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
console.log(`${bad ? 'FAIL' : 'PASS'}: ${bad} failure(s)`);
process.exit(bad ? 1 : 0);
