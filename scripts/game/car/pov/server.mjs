// Composite POV harness: a tiny read-only static server on 127.0.0.1 (a free port unless --port is given).
//
//   /harness/*      this folder (index.html, harness.js)
//   /node_modules/* the repo's node_modules (three)
//   /game/*         the game modules, byte for byte, from the GAME ROOT (below; default: the POV snapshot)
//   /game-padok/*   the same modules behind a minimal P26 CarProfile shim (wave-4 preview): cockpitFraming.js
//                   re-exports the real module but overrides DESIGN_EYE_BODY, DESIGN_EYE_OFFSET and COCKPIT_OPENING;
//                   cockpitShell.js gets its body-frame constants shifted by the eye delta (spec 6.2). Nothing is
//                   written anywhere.
//   /game-study/<key>/*  the /game-padok/ set with the onboard constants of one framing-study variant (variants.mjs:
//                   pitch, ONBOARD_EYE, the wheel framing's rim / 'close' / floor constants); study.mjs drives it
//   /game-models/*  the repo's public/game-models (car.glb: the legacy baseline and the calibration run)
//   /models/*       the P26 build folder (--build, default: the folder of --report)
//   /refs/*         in-game reference screenshots for the calibration run (--refs, optional)
//   /profile.json   the P26 profile: frame (scale, x_mid, rake) and eye from the build report, opening and FW knee
//                   from the design JSON
//
// The frame and the eye come from the build's report.json (report.frame, report.extras_draft.eye), so the harness
// can never drift from what the generator exported (review W0-C m9/m10).
//
// GAME ROOT: other workflows edit resources/js/game while the car is built, so the harness reads a SNAPSHOT of the
// game modules by default (snapshot.mjs copies the folder once and writes manifest.json with every file's sha256;
// run.mjs refuses a snapshot that no longer matches its manifest). Resolution order:
//   --game-root <dir>        a folder of game modules; 'live' = the repo's resources/js/game working tree
//   PADOK_POV_GAME_ROOT      the same, from the environment
//   default                  the nearest <ancestor>/pov-snapshot/game (next to pov-snapshot/manifest.json) above
//                            --build, --report or --out: build folders sit beside the snapshot (<work>/build/<name>)
//
//   node server.mjs --report <build>/report.json [--build <dir>] [--spec <p26_design.json>] [--refs <dir>]
//                   [--game-root <dir>|live] [--port N]
//   -> prints "LISTEN <port>" when ready
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { framingOverrides, parseKey, patchCamera, patchCockpit } from './variants.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '../../../..');

const TYPES = {
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html; charset=utf-8',
    '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.png': 'image/png', '.webp': 'image/webp', '.wasm': 'application/wasm',
    '.bin': 'application/octet-stream', '.css': 'text/css',
};
// camera.js / cockpitFraming.js: the eye the legacy baseline model's cockpit is authored for, relative to its helmet
// anchor (a game-code constant; wave 4 deletes it with the legacy baseline - see run.mjs WAVE-4 DELETION LIST)
const LEGACY_EYE_BODY = { y: 0.620, z: 0.100 };

export const shimLog = [];

export function parseArgs(argv, env = process.env) {
    const arg = (name) => {
        const i = argv.indexOf(`--${name}`);
        return i > 0 ? argv[i + 1] : undefined;
    };
    const report = arg('report');
    const cfg = {
        report: report ? resolve(report) : undefined,
        build: arg('build') ? resolve(arg('build')) : report ? dirname(resolve(report)) : undefined,
        spec: arg('spec') ? resolve(arg('spec')) : undefined,
        refs: arg('refs') ? resolve(arg('refs')) : undefined,
        out: arg('out') ? resolve(arg('out')) : undefined,
        port: arg('port') ? Number(arg('port')) : 0,
    };
    cfg.game = resolveGameRoot({ gameRoot: arg('game-root') ?? env.PADOK_POV_GAME_ROOT, build: cfg.build, report: cfg.report, out: cfg.out });
    return cfg;
}

// ------------------------------------------------------------------ game root (snapshot by default)
export const SNAPSHOT_DIR = 'pov-snapshot';
export const LIVE_GAME_DIR = join(REPO, 'resources/js/game');

export function sha256File(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
}

// The digest run.mjs has recorded since W0-D: sha256 of JSON.stringify({file: sha256}) over the folder's *.js, sorted.
export function jsDigest(dir) {
    const files = readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
    const hashes = Object.fromEntries(files.map((f) => [f, sha256File(join(dir, f))]));
    return { hashes, digest: createHash('sha256').update(JSON.stringify(hashes)).digest('hex') };
}

export function resolveGameRoot({ gameRoot, build, report, out }) {
    if (gameRoot === 'live') return { root: LIVE_GAME_DIR, source: 'live working tree (--game-root live)', manifest: null };
    if (gameRoot) {
        const root = resolve(gameRoot);
        const manifest = join(dirname(root), 'manifest.json');
        return { root, source: 'explicit (--game-root / PADOK_POV_GAME_ROOT)', manifest: existsSync(manifest) ? manifest : null };
    }
    const starts = [build, report && dirname(report), out].filter(Boolean);
    for (const start of starts) {
        for (let dir = resolve(start); ; dir = dirname(dir)) {
            const manifest = join(dir, SNAPSHOT_DIR, 'manifest.json');
            if (existsSync(manifest)) return { root: join(dir, SNAPSHOT_DIR, 'game'), source: `snapshot found above ${start}`, manifest };
            if (dirname(dir) === dir) break;
        }
    }
    throw new Error(`no game root: pass --game-root <dir> (or 'live'), set PADOK_POV_GAME_ROOT, or keep the build folder under a `
        + `folder that holds ${SNAPSHOT_DIR}/manifest.json (searched above ${starts.join(', ') || 'nothing: no --build/--report/--out'})`);
}

// Every file the manifest lists must still hash the same; extra files in the root are reported (not fatal).
export function verifyGameRoot(game) {
    if (!game.manifest) return { verified: false, reason: 'no manifest (live tree or an unmanaged folder)' };
    const m = JSON.parse(readFileSync(game.manifest, 'utf8'));
    const mismatched = [];
    const missing = [];
    for (const [file, want] of Object.entries(m.files ?? {})) {
        const path = join(game.root, file);
        if (!existsSync(path) || !statSync(path).isFile()) missing.push(file);
        else if (sha256File(path) !== want.sha256) mismatched.push(file);
    }
    const extra = readdirSync(game.root).filter((f) => !(f in (m.files ?? {})));
    return { verified: !mismatched.length && !missing.length, manifest: game.manifest, manifestSha256: sha256File(game.manifest),
        createdUtc: m.created_utc ?? null, jsDigest: m.js_digest ?? null, mismatched, missing, extra };
}

// ------------------------------------------------------------------ the P26 profile (report + design JSON)
export function makeFrame(frame) {
    // FIA mm -> rake pose -> game m, exactly p26/frame.py (Frame.rake + to_game) with the report's fixed values
    const { s_per_mm: S, x_mid_mm: XMID, theta_rad: TH, ground_Z_front: G0 } = frame;
    if (![S, XMID, TH, G0].every(Number.isFinite)) throw new Error('report.frame lacks s_per_mm / x_mid_mm / theta_rad / ground_Z_front');
    const fiaToGame = ([X, Y, Z]) => {
        const dz = Z - G0;
        const xr = X * Math.cos(TH) - dz * Math.sin(TH);
        const zr = X * Math.sin(TH) + dz * Math.cos(TH);
        return [-Y * S, zr * S, (XMID - xr) * S];
    };
    return { S, XMID, TH, G0, fiaToGame };
}

let profileCache = null;

export async function padokProfile(cfg) {
    if (profileCache) return profileCache;
    if (!cfg.report) throw new Error('--report <report.json> is required for the P26 profile');
    const report = JSON.parse(await readFile(cfg.report, 'utf8'));
    const specPath = cfg.spec ?? report.meta?.spec?.design;
    const design = JSON.parse(await readFile(specPath, 'utf8'));
    const F = makeFrame(report.frame);
    const eyeX = report.extras_draft?.eye;
    if (!eyeX?.design || !eyeX?.helmetAnchor) throw new Error('report.extras_draft.eye.design / helmetAnchor missing');
    const eye = eyeX.design.map(Number);
    const helmetAnchor = eyeX.helmetAnchor.map(Number);
    const eyeOffset = eye.map((v, i) => +(v - helmetAnchor[i]).toFixed(4));
    const eyeFromDesign = F.fiaToGame(design.cockpit.helmet.eye);
    const eyeCheckMm = Math.hypot(...eyeFromDesign.map((v, i) => v - eye[i])) / F.S;

    // Left half (FIA -Y = game +X) of the rim's inner edge (cockpit.py Tub.w_in: front straight, R plan corner, sides),
    // round the corner to Y 0. The camera-space shell hangs its tub and side pads from this edge (cockpitShell.js hangs
    // its side pads beside the helmet), so the exported opening must extend aft of the eye (from X 1650).
    const op = design.cockpit.opening_inner_edge;
    const rim = op.rim_Z;
    const rimZ = (x) => {
        if (x <= rim.X[0]) return rim.Z[0];
        for (let i = 0; i < rim.X.length - 1; i++) {
            if (x <= rim.X[i + 1]) return rim.Z[i] + ((x - rim.X[i]) * (rim.Z[i + 1] - rim.Z[i])) / (rim.X[i + 1] - rim.X[i]);
        }
        return rim.Z[rim.Z.length - 1];
    };
    const r = op.front_corner_plan_r;
    const cx = op.front_X + r;
    const wIn = (x) => (x >= cx ? op.side_half_Y : Math.min(op.side_half_Y, op.front_straight_half_Y + Math.sqrt(Math.max(r * r - (cx - x) ** 2, 0))));
    const pts = [];
    for (let x = 1650; x > cx + 1e-6; x -= 40) pts.push([x, -wIn(x)]);
    for (let k = 0; k <= 12; k++) {
        const x = cx - r * Math.sin((Math.PI / 2) * (k / 12));
        pts.push([x, -wIn(x)]);
    }
    for (let y = -op.front_straight_half_Y + 20; y < 0; y += 20) pts.push([op.front_X, y]);
    pts.push([op.front_X, 0]);
    const opening = pts.map(([X, Y]) => F.fiaToGame([X, Y, rimZ(X)]).map((v) => Number(v.toFixed(4))));

    // FW endplate knee (the design point the POV rule tests): the endplate top edge's knee, 2 mm under it, on the
    // plate's centre plane. The plate is vertical since W0-D (lean_out_deg 0); a leaning plate needs its lean datum.
    const ep = design.front_wing.endplate;
    const [kX, kZ] = ep.top_edge.points_XZ[1];
    if ((ep.lean_out_deg ?? 0) !== 0) {
        const note = `front_wing.endplate.lean_out_deg ${ep.lean_out_deg}: the knee is taken on Y ${ep.Y} (no lean datum)`;
        if (!shimLog.includes(note)) shimLog.push(note);
    }
    const kneeFia = [kX, ep.Y, kZ - 2];

    profileCache = {
        source: { report: cfg.report, design: specPath, designSha256: report.meta?.spec?.design_sha256 ?? null },
        frame: { S: F.S, XMID: F.XMID, TH: F.TH, G0: F.G0, gameScale: report.frame.game_scale, gameLength: report.frame.game_length_m },
        eye, helmetAnchor, eyeOffset, eyeCheckMm: +eyeCheckMm.toFixed(2),
        opening, coamingFront: F.fiaToGame([op.front_X, 0, rimZ(op.front_X)]).map((v) => +v.toFixed(4)),
        kneeFia, eyeFia: design.cockpit.helmet.eye,
    };
    return profileCache;
}

async function padokFramingModule(cfg) {
    const p = await padokProfile(cfg);
    return `// P26 CarProfile shim (harness only): the real module with the Padok eye, eye offset and opening.
export * from '/game/cockpitFraming.js';
export const DESIGN_EYE_BODY = Object.freeze({ x: ${p.eye[0].toFixed(4)}, y: ${p.eye[1].toFixed(4)}, z: ${p.eye[2].toFixed(4)} });
export const DESIGN_EYE_OFFSET = Object.freeze({ x: ${p.eyeOffset[0].toFixed(4)}, y: ${p.eyeOffset[1].toFixed(4)}, z: ${p.eyeOffset[2].toFixed(4)} });
export const COCKPIT_OPENING = Object.freeze(${JSON.stringify(p.opening)}.map((point) => Object.freeze(point)));
`;
}

async function padokShellModule(cfg) {
    const p = await padokProfile(cfg);
    const dy = p.eye[1] - LEGACY_EYE_BODY.y;
    const dz = p.eye[2] - LEGACY_EYE_BODY.z;
    let src = await readFile(join(cfg.game.root, 'cockpitShell.js'), 'utf8');
    const edits = [
        [/const FLOOR_Y = 0\.36;/, `const FLOOR_Y = ${(p.eye[1] - 0.26).toFixed(4)};`],
        [/fromZ: 0\.05,/, `fromZ: ${(0.05 + dz).toFixed(4)},`],
        [/toZ: 0\.19,/, `toZ: ${(0.19 + dz).toFixed(4)},`],
        [/const BEAD_FROM_Z = 0\.12;/, `const BEAD_FROM_Z = ${(0.12 + dz).toFixed(4)};`],
        [/const MASK_FROM_Z = 0\.16;/, `const MASK_FROM_Z = ${(0.16 + dz).toFixed(4)};`],
        [/new THREE\.Vector3\(0, 0\.5, 0\.2\)\)/, `new THREE.Vector3(0, ${(0.5 + dy).toFixed(4)}, ${(0.2 + dz).toFixed(4)}))`],
        [/const PAD_TOP_COLOUR = 0x1a2c47;/, 'const PAD_TOP_COLOUR = 0x24262b;'],
    ];
    for (const [re, rep] of edits) {
        if (!re.test(src)) {
            const note = `cockpitShell.js: pattern ${re} not found (the game file changed); that constant stays legacy`;
            if (!shimLog.includes(note)) shimLog.push(note);
            continue;
        }
        src = src.replace(re, rep);
    }
    return `// P26 CarProfile shim (harness only): cockpitShell.js with eye-relative constants (dy ${dy.toFixed(3)}, dz ${dz.toFixed(3)}).\n${src}`;
}

// One framing-study variant's module (variants.mjs): the padok shims plus the variant's constants, the rest byte for
// byte from the game root. A pattern that no longer matches the snapshot throws (500): a variant is never served half
// applied. null = no such module.
export async function studyModule(cfg, key, file) {
    const params = parseKey(key);
    if (file === 'cockpitFraming.js') return `${await padokFramingModule(cfg)}${framingOverrides(params)}`;
    if (file === 'cockpitShell.js') return padokShellModule(cfg);
    const path = safeJoin(cfg.game.root, file);
    if (!path || !existsSync(path)) return null;
    const src = await readFile(path, 'utf8');
    if (file === 'camera.js') return patchCamera(src, params);
    if (file === 'cockpit.js') return patchCockpit(src, params);
    return src;
}

function safeJoin(root, rel) {
    const p = normalize(join(root, decodeURIComponent(rel)));
    if (!p.startsWith(normalize(root + sep)) && p !== normalize(root)) return null;
    return p;
}

export function createHarnessServer(cfg) {
    const roots = {
        '/harness/': HERE,
        '/node_modules/': join(REPO, 'node_modules'),
        '/game/': cfg.game.root,
        '/game-padok/': cfg.game.root,
        '/game-models/': join(REPO, 'public/game-models'),
    };
    if (cfg.build) roots['/models/'] = cfg.build;
    if (cfg.refs) roots['/refs/'] = cfg.refs;
    return createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            let path = url.pathname;
            if (path === '/') path = '/harness/index.html';
            if (path === '/game-padok/cockpitFraming.js' || path === '/game-padok/cockpitShell.js') {
                const body = path.endsWith('Framing.js') ? await padokFramingModule(cfg) : await padokShellModule(cfg);
                res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
                res.end(body);
                return;
            }
            const study = path.match(/^\/game-study\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+\.js)$/);
            if (study) {
                const body = await studyModule(cfg, study[1], study[2]);
                res.writeHead(body == null ? 404 : 200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
                res.end(body ?? 'not found');
                return;
            }
            if (path === '/profile.json') {
                const p = cfg.report ? await padokProfile(cfg) : null;
                res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                res.end(JSON.stringify({ profile: p, shimLog }));
                return;
            }
            const prefix = Object.keys(roots).find((k) => path.startsWith(k));
            if (!prefix) {
                res.writeHead(404).end('not found');
                return;
            }
            const file = safeJoin(roots[prefix], path.slice(prefix.length));
            if (!file) {
                res.writeHead(403).end('forbidden');
                return;
            }
            const st = await stat(file).catch(() => null);
            if (!st || !st.isFile()) {
                res.writeHead(404).end('not found');
                return;
            }
            res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
            res.end(await readFile(file));
        } catch (error) {
            res.writeHead(500).end(String(error));
        }
    });
}

export function start(cfg, port = 0) {
    const server = createHarnessServer(cfg);
    return new Promise((resolveStart) => server.listen(port, '127.0.0.1', () => resolveStart({ server, port: server.address().port })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const cfg = parseArgs(process.argv);
    const check = verifyGameRoot(cfg.game);
    console.log(`GAME ROOT ${cfg.game.root} (${cfg.game.source}; manifest verified: ${check.verified}${check.reason ? `, ${check.reason}` : ''})`);
    const { port } = await start(cfg, cfg.port);
    console.log(`LISTEN ${port}`);
}
