// Composite POV harness driver: starts server.mjs in-process (127.0.0.1, free port), launches headless Chrome over
// CDP, loads the harness page with the requested profile and model, runs the configuration matrix and writes the
// PNGs plus metrics.json (with provenance: module hashes, git HEAD, Chrome / three versions).
//
//   node run.mjs --report <build>/report.json --model <glb under the build folder> --profile padok|legacy --out <dir>
//                [--build <dir>] [--direction C|A|<rival key>] [--matrix full|ref] [--laptops] [--halo shown|ghost|hidden] [--variant <key>]
//   node run.mjs --model carglb --profile legacy --out <dir> [--refs <dir> --ref-full <png> --ref-close <png>
//                [--ref-box 0,60,1440,900]]
//
// Game modules: the snapshot by default (server.mjs: --game-root <dir>|live, PADOK_POV_GAME_ROOT, else the nearest
// pov-snapshot/ above --build / --report / --out). A snapshot that no longer matches its manifest.json stops the run;
// metrics.json records the root, the manifest check and every module's sha256 digest.
// --model carglb renders the game's current (legacy baseline) model through the game's own car.js; it must be asked for
// explicitly (W2 gate fix r1, originality r1: the default is a P26 build, never the legacy baseline).
// WAVE-4 DELETION LIST (with public/game-models/car.glb itself): the carglb branch here, server.mjs LEGACY_EYE_BODY
// and its shim, the legacy branches of evaluate.mjs and harness.js (profile=legacy, kind 'car.glb').
// --ref-full / --ref-close are in-game screenshots (file names under --refs) of the onboard view at standstill,
// 86 deg, 'full' / 'close' wheel framing; the harness renders the same view and registers it against each (edges,
// normalised cross-correlation) for the car, the camera-space cockpit and the halo separately.
// --chrome overrides the Chrome binary (default: the Windows install path).
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HERE, REPO, jsDigest, parseArgs, shimLog, start, verifyGameRoot } from './server.mjs';
import { describe, parseKey } from './variants.mjs';

const argv = process.argv;
const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i > 0 ? argv[i + 1] : fallback;
};
const cfg = parseArgs(argv);
// the default is the P26 build (raw.glb under --report's folder); the legacy baseline needs an explicit --model carglb
const MODEL_ARG = arg('model', 'raw.glb');
const PROFILE = arg('profile', MODEL_ARG === 'carglb' ? 'legacy' : 'padok');
const OUT = arg('out') ? resolve(arg('out')) : undefined;
const MATRIX = arg('matrix', 'full');
const DIRECTION = arg('direction', 'C');
const HALO = arg('halo', 'shown');
// --variant <key>: the padok module set with a framing-study variant's onboard constants (variants.mjs, server.mjs)
const VARIANT = arg('variant');
if (VARIANT) {
    if (PROFILE !== 'padok') throw new Error('--variant needs --profile padok');
    parseKey(VARIANT);
}
const CHROME = arg('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
if (!OUT) throw new Error('--out is required');
let MODEL = 'carglb';
let modelFile = join(REPO, 'public/game-models/car.glb'); // the legacy baseline (explicit --model carglb only)
if (MODEL_ARG !== 'carglb') {
    if (!cfg.build) throw new Error('--report (or --build) is required for a P26 model');
    modelFile = resolve(cfg.build, MODEL_ARG);
    const rel = relative(cfg.build, modelFile);
    if (rel.startsWith('..')) throw new Error(`--model must lie under the build folder ${cfg.build}`);
    MODEL = `/models/${rel.split(sep).join('/')}`;
}
if (PROFILE === 'padok' && !cfg.report) throw new Error('--profile padok needs --report');
mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------ provenance (review W0-C m8)
const sha = (file) => {
    try {
        return createHash('sha256').update(readFileSync(file)).digest('hex');
    } catch {
        return null;
    }
};
const git = (...args) => {
    try {
        return execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();
    } catch {
        return null;
    }
};
const gameCheck = verifyGameRoot(cfg.game);
if (cfg.game.manifest && !gameCheck.verified) {
    throw new Error(`game snapshot ${cfg.game.root} no longer matches ${cfg.game.manifest}: changed ${gameCheck.mismatched.join(', ') || '-'}, `
        + `missing ${gameCheck.missing.join(', ') || '-'} (take a new snapshot with snapshot.mjs instead of editing it)`);
}
console.log(`GAME ROOT ${cfg.game.root} (${cfg.game.source}; manifest verified: ${gameCheck.verified})`);
const { hashes: gameHashes, digest: gameDigest } = jsDigest(cfg.game.root);
const provenance = {
    harness: Object.fromEntries(['server.mjs', 'harness.js', 'run.mjs', 'evaluate.mjs', 'index.html', 'snapshot.mjs'].map((f) => [f, sha(join(HERE, f))])),
    gameModules: {
        root: cfg.game.root, source: cfg.game.source, snapshot: gameCheck,
        digest: gameDigest,
        key: Object.fromEntries(['camera.js', 'cockpit.js', 'cockpitFraming.js', 'cockpitShell.js', 'cockpitWheel.js', 'cockpitHands.js',
            'cockpitLighting.js', 'car.js', 'carModel.js', 'track.js'].map((f) => [f, gameHashes[f] ?? null])),
    },
    git: { head: git('rev-parse', 'HEAD'), gameDirty: git('status', '--porcelain', '--', 'resources/js/game')?.split('\n').filter(Boolean).length ?? null,
        harnessDirty: git('status', '--porcelain', '--', 'scripts/game/car/pov')?.split('\n').filter(Boolean).length ?? null },
    model: { file: modelFile, sha256: sha(modelFile) },
    report: cfg.report ? { file: cfg.report, sha256: sha(cfg.report) } : null,
    three: JSON.parse(readFileSync(join(REPO, 'node_modules/three/package.json'), 'utf8')).version,
    node: process.version,
};

// ------------------------------------------------------------------ Chrome over CDP (the scratchpad qa/shoot.mjs pattern)
const { server, port } = await start(cfg, 0);
const cdpPort = 9300 + Math.floor(Math.random() * 500);
const profileDir = join(process.env.TEMP ?? process.env.TMPDIR ?? '.', `padok-pov-${cdpPort}`);
const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
    '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

async function target() {
    for (let i = 0; i < 60; i++) {
        try {
            const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            const page = list.find((t) => t.type === 'page');
            if (page) return page;
        } catch { /* not up yet */ }
        await delay(250);
    }
    throw new Error('chrome did not start');
}
const page = await target();
const version = await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then((r) => r.json()).catch(() => null);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolveOpen) => ws.addEventListener('open', resolveOpen, { once: true }));
let nextId = 1;
const pending = new Map();
const consoleLines = [];
ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    } else if (msg.method === 'Runtime.consoleAPICalled' || msg.method === 'Runtime.exceptionThrown') {
        consoleLines.push(JSON.stringify(msg.params).slice(0, 600));
    }
});
const send = (method, params = {}) => new Promise((resolveSend) => {
    const id = nextId++;
    pending.set(id, resolveSend);
    ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error(`page: ${JSON.stringify(res.result.exceptionDetails).slice(0, 1500)}`);
    return res.result?.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${port}/harness/index.html?profile=${PROFILE}${VARIANT ? `&game=/game-study/${VARIANT}` : ''}` });
for (let i = 0; i < 120; i++) {
    if (await evaluate('window.harnessReady === true').catch(() => false)) break;
    await delay(250);
    if (i === 119) throw new Error(`harness did not start: ${consoleLines.slice(-5).join('\n')}`);
}
const gpu = await evaluate(`(() => { const c=document.createElement('canvas').getContext('webgl2'); const d=c&&c.getExtension('WEBGL_debug_renderer_info'); return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'n/a'; })()`);
const loadSpec = MODEL === 'carglb' ? { kind: 'carglb' } : { kind: 'glb', url: MODEL, direction: DIRECTION };
const info = await evaluate(`harness.load(${JSON.stringify(loadSpec)})`);
console.log('MODEL', JSON.stringify(info));

// ------------------------------------------------------------------ the matrix
const ASPECTS = { '16:10': 1.6, '16:9': 16 / 9, '2.17:1': 2.17, '21:9': 21 / 9, 'portrait 0.56': 0.56 };
const FOVS = [80, 86, 96, 105];
const YAWS = [0, 15, -15];
const FRAMINGS = ['close', 'full'];
const PIXELS = 1920 * 1080;
const size = (aspect) => {
    const w = Math.round(Math.sqrt(PIXELS * aspect));
    return [w, Math.round(w / aspect)];
};
const configs = [];
for (const [aname, a] of Object.entries(ASPECTS)) {
    for (const fov of FOVS) {
        for (const yaw of YAWS) {
            for (const framing of FRAMINGS) {
                const ref = aname === '16:9' && fov === 86;
                if (MATRIX === 'ref' && !ref) continue;
                const [width, height] = size(a);
                configs.push({ name: `${framing}_${aname.replace(/[: .]/g, '')}_fov${fov}_yaw${yaw}`, aspectName: aname, fov, yawDeg: yaw, framing,
                    width, height, imageScale: ref ? 1 : 0.5, idImage: ref && yaw === 0, beauty: true, haloColumn: HALO });
            }
        }
    }
}
// Spec v1.2 §5.5 laptop set (lead decisions D2, D7): 1366x657, 1536x730, 1440x900, 1920x1080 CSS px at DPR 1, the style
// default FOVs 75 deg (broadcast, the camera default) and 90 deg (pilot: phones, reduced motion), both framings, yaw 0.
// Hor+ follows the game ('full' on). POV.CAR_PRESENCE and POV.WHEEL_FULL_LAPTOP read these; the 1920x1080 'close'
// shots also give the hoop band at 75 / 90 deg. Two showcase frames (beauty only for the review sheets): 1440x900
// 'full' at 75 deg (a laptop) and 812x375 'close' at 90 deg (a phone in landscape, the pilot-style default there).
// Skipped with --matrix ref (the reference view only) unless --laptops is given.
const LAPTOPS = [[1366, 657], [1536, 730], [1440, 900], [1920, 1080]];
if (MATRIX === 'full' || argv.includes('--laptops')) {
    for (const [width, height] of LAPTOPS) {
        for (const fov of [75, 90]) {
            for (const framing of FRAMINGS) {
                configs.push({ name: `lap${width}x${height}_${framing}_fov${fov}`, aspectName: `${width}x${height}`, laptop: true, fov, yawDeg: 0,
                    framing, width, height, imageScale: 1, idImage: false, beauty: true, haloColumn: HALO });
            }
        }
    }
    configs.push({ name: 'show_1440x900_full_fov75', aspectName: '1440x900', showcase: true, fov: 75, yawDeg: 0, framing: 'full',
        width: 1440, height: 900, imageScale: 1, idImage: false, beauty: true, haloColumn: HALO });
    configs.push({ name: 'show_812x375_close_fov90', aspectName: '812x375', showcase: true, fov: 90, yawDeg: 0, framing: 'close',
        width: 812, height: 375, imageScale: 1, idImage: false, beauty: true, haloColumn: HALO });
}
const refBox = (arg('ref-box', '0,60,1440,900')).split(',').map(Number);
const refs = { full: arg('ref-full'), close: arg('ref-close') };
for (const [framing, file] of Object.entries(refs)) {
    if (!file) continue;
    if (!cfg.refs) throw new Error('--ref-full / --ref-close need --refs <dir>');
    configs.unshift({ name: `calib_${framing}`, aspectName: `${refBox[2] - refBox[0]}x${refBox[3] - refBox[1]}`, fov: 86, yawDeg: 0, framing,
        width: refBox[2] - refBox[0], height: refBox[3] - refBox[1], imageScale: 1, idImage: true, beauty: true, calibration: framing, haloColumn: 'shown' });
}

const results = [];
const calib = {};
const t0 = Date.now();
for (const c of configs) {
    const res = await evaluate(`harness.shot(${JSON.stringify(c)})`);
    for (const [kind, url] of Object.entries(res.images ?? {})) {
        writeFileSync(join(OUT, `${c.name}.${kind}.png`), Buffer.from(url.split(',')[1], 'base64'));
    }
    if (c.calibration) calib[c.calibration] = res.images;
    results.push({ ...c, metrics: res.metrics });
    process.stdout.write(`${c.name} `);
}
console.log(`\n${configs.length} configs in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

let calibration = null;
for (const [framing, images] of Object.entries(calib)) {
    if (!images?.beauty || !images?.id) continue;
    const refUrl = `/refs/${refs[framing].split(/[\\/]/).map(encodeURIComponent).join('/')}`;
    const r = await evaluate(`harness.register(${JSON.stringify(refUrl)}, ${JSON.stringify(refBox)}, ${JSON.stringify(images.beauty)}, ${JSON.stringify(images.id)})`);
    calibration = calibration ?? {};
    calibration[framing] = { ...r, reference: refs[framing], referenceSha256: sha(join(cfg.refs, refs[framing])), box: refBox };
}

// Contact sheets (review aid): the reference framings and yaws, then the FOV x aspect matrix at yaw 0 ('close').
const sheet = async (name, list, cols, cellW) => {
    if (!cfg.build || !resolve(OUT).startsWith(resolve(cfg.build) + sep)) return;
    const rel = relative(cfg.build, OUT).split(sep).join('/');
    const items = list.filter((c) => results.find((r) => r.name === c.name)).map((c) => ({ url: `/models/${rel}/${c.name}.beauty.png`, label: c.name }));
    if (!items.length) return;
    const url = await evaluate(`harness.contactSheet(${JSON.stringify(items)}, ${cols}, ${cellW})`);
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
};
await sheet('sheet_reference', configs.filter((c) => c.aspectName === '16:9' && c.fov === 86), 2, 640);
await sheet('sheet_matrix_close_yaw0', configs.filter((c) => c.framing === 'close' && c.yawDeg === 0 && !c.laptop && !c.showcase), 4, 420);
await sheet('sheet_laptops_full', configs.filter((c) => c.laptop && c.framing === 'full'), 2, 640);
await sheet('sheet_laptops_close', configs.filter((c) => c.laptop && c.framing === 'close'), 2, 640);
await sheet('sheet_showcase', configs.filter((c) => c.showcase), 2, 720);

const p26 = await evaluate('harness.p26Profile');
writeFileSync(join(OUT, 'metrics.json'), JSON.stringify({ model: info, profile: PROFILE, haloColumn: HALO, p26Profile: p26, gpu,
    variant: VARIANT ? { key: VARIANT, constants: describe(parseKey(VARIANT)) } : null,
    chrome: version?.Browser ?? null, provenance, shimLog, configs: results, calibration, console: consoleLines.slice(-20) }, null, 1));
console.log('GPU', gpu, 'shimLog', JSON.stringify(shimLog));
ws.close();
chrome.kill();
await new Promise((r) => server.close(() => r()));
await delay(500);
try {
    rmSync(profileDir, { recursive: true, force: true });
} catch { /* profile still locked */ }
