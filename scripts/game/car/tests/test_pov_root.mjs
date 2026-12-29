// POV harness game-root checks (Node 20+, no browser):
//
//   node scripts/game/car/tests/test_pov_root.mjs
//
// server.mjs resolves the game modules the harness serves: --game-root / PADOK_POV_GAME_ROOT / the nearest
// pov-snapshot/ above the build folder, never the live resources/js/game unless asked ('live'); verifyGameRoot catches
// an edited snapshot; snapshot.mjs writes the manifest (run.mjs digest, import closure). Everything happens in a
// temporary folder that is removed afterwards. Exit 1 on any failure.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIVE_GAME_DIR, jsDigest, parseArgs, resolveGameRoot, sha256File, verifyGameRoot } from '../pov/server.mjs';
import { importClosure, writeManifest } from '../pov/snapshot.mjs';

let bad = 0;
const check = (name, ok, detail = '') => {
    bad += ok ? 0 : 1;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${name}${detail ? `  [${detail}]` : ''}`);
};

const tmp = mkdtempSync(join(tmpdir(), 'padok-pov-root-'));
try {
    const work = join(tmp, 'work');
    const game = join(work, 'pov-snapshot', 'game');
    const build = join(work, 'build', 'w1-x');
    mkdirSync(game, { recursive: true });
    mkdirSync(build, { recursive: true });
    writeFileSync(join(game, 'camera.js'), "import { a } from './util.js';\nexport * from './framing.js';\nimport * as THREE from 'three';\n");
    writeFileSync(join(game, 'util.js'), 'export const a = 1;\n');
    writeFileSync(join(game, 'framing.js'), "import('./lazy.js');\nexport const b = 2;\n");
    writeFileSync(join(game, 'lazy.js'), 'export const c = 3;\n');
    writeFileSync(join(game, 'unused.js'), 'export const d = 4;\n');

    let threw = false;
    try {
        resolveGameRoot({ build });
    } catch {
        threw = true;
    }
    check('no snapshot, no --game-root: resolution refuses (never falls back to the live tree)', threw);

    const m = writeManifest(join(work, 'pov-snapshot'), join(tmp, 'nowhere'), { copied: false, note: 'test' });
    const found = resolveGameRoot({ build });
    check('the nearest pov-snapshot above the build folder is found', found.root === game && found.manifest?.endsWith('manifest.json'),
        found.root);
    check('... also from --report and --out', resolveGameRoot({ report: join(build, 'report.json') }).root === game
        && resolveGameRoot({ out: join(build, 'pov') }).root === game);
    check("'live' is the repo's working tree", resolveGameRoot({ gameRoot: 'live', build }).root === LIVE_GAME_DIR);
    check('--game-root wins over discovery', resolveGameRoot({ gameRoot: join(tmp, 'elsewhere'), build }).root === join(tmp, 'elsewhere'));
    const cfg = parseArgs(['node', 'run.mjs', '--report', join(build, 'report.json')], { PADOK_POV_GAME_ROOT: join(tmp, 'env') });
    check('PADOK_POV_GAME_ROOT is honoured', cfg.game.root === join(tmp, 'env'), cfg.game.root);
    const cfg2 = parseArgs(['node', 'run.mjs', '--report', join(build, 'report.json'), '--game-root', game], { PADOK_POV_GAME_ROOT: join(tmp, 'env') });
    check('--game-root beats the environment', cfg2.game.root === game);

    const hashes = Object.fromEntries(['camera.js', 'framing.js', 'lazy.js', 'unused.js', 'util.js'].map((f) => [f, sha256File(join(game, f))]));
    const digest = createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
    check("jsDigest is run.mjs's W0-D digest formula", jsDigest(game).digest === digest && m.js_digest === digest);
    const closure = importClosure(game, ['camera.js']);
    check('the import closure follows static, re-export and dynamic imports only',
        JSON.stringify(closure.modules) === JSON.stringify(['camera.js', 'framing.js', 'lazy.js', 'util.js'])
        && JSON.stringify(closure.external) === JSON.stringify(['three']), JSON.stringify(closure));
    check('a fresh snapshot verifies', verifyGameRoot(found).verified === true);
    writeFileSync(join(game, 'util.js'), 'export const a = 2;\n');
    const v = verifyGameRoot(found);
    check('an edited snapshot fails verification and names the file', v.verified === false && v.mismatched.includes('util.js'), JSON.stringify(v.mismatched));
    rmSync(join(game, 'lazy.js'));
    check('a deleted snapshot file is reported missing', verifyGameRoot(found).missing.includes('lazy.js'));
    check('the live tree has no manifest to verify', verifyGameRoot({ root: LIVE_GAME_DIR, manifest: null }).verified === false);
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
console.log(`${bad ? 'FAIL' : 'PASS'}: ${bad} failure(s)`);
process.exit(bad ? 1 : 0);
