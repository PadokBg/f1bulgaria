// POV framing study (wave 1, lead decisions D1-D3, D7): renders a P26 build through the harness for many onboard-constant
// variants (variants.mjs: camera pitch, ONBOARD_EYE lift / forward, the wheel framing's rim, 'close' and floor
// constants) and records, per variant, the measurements the padok POV profile is chosen on. Nothing in the game changes:
// every variant is a module set served by server.mjs under /game-study/<key>/ from the POV snapshot.
//
//   node study.mjs --report <build>/report.json --model raw.glb --out <dir> [--direction C]
//                  (--grid screen | --variants <file.json> | --keys k1,k2,...) [--shots screen|final] [--beauty]
//
// --grid screen   pitch 4.5-7.5 (0.5) x lift -15..+15 (7.5) x forward -20..+20 (10) game mm, the wheel framing kept
//                 screen-locked (rim = 7.474 + dPitch, 'close' = 12 + dPitch: the wheel stays where it is on screen)
// --variants      a JSON list of variant keys (see variants.mjs) or parameter objects {p, l, f, r, c, n}
// --shots screen  16:9 86 deg (1280x720) close + full at yaw 0, close at yaw +-15; 'full' 75 deg at 1366x657 and 1440x900
// --shots final   the same at 1920x1080 plus 'full' at 75 and 90 deg and 'close' at 75 deg on the four laptop viewports
//                 (1366x657, 1536x730, 1440x900, 1920x1080), 'full' at +-15 yaw and 'close' at 96 deg (the left FW knee)
// --beauty        also write each shot's beauty PNG (<out>/<key>/<shot>.png)
//
// Output: <out>/results.jsonl, one line per variant ({key, params, constants, shots: {name: metrics}}); a variant already
// in the file is skipped (a killed run resumes). study_analyze.mjs ranks them.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, start, verifyGameRoot } from './server.mjs';
import { GAME_DEFAULTS, describe, formatKey, parseKey } from './variants.mjs';

const argv = process.argv;
const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i > 0 ? argv[i + 1] : fallback;
};
const cfg = parseArgs(argv);
const OUT = arg('out') ? resolve(arg('out')) : undefined;
const MODEL_ARG = arg('model', 'raw.glb');
const DIRECTION = arg('direction', 'C');
const SHOTS = arg('shots', 'screen');
const BEAUTY = argv.includes('--beauty');
const CHROME = arg('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
if (!OUT) throw new Error('--out is required');
if (!cfg.report) throw new Error('--report is required (the padok profile)');
const modelFile = resolve(cfg.build, MODEL_ARG);
if (relative(cfg.build, modelFile).startsWith('..')) throw new Error(`--model must lie under the build folder ${cfg.build}`);
const MODEL = `/models/${relative(cfg.build, modelFile).split(sep).join('/')}`;
mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------ variants
const round3 = (v) => Math.round(v * 1000) / 1000;
function screenGrid() {
    const list = [];
    for (let p = 4.5; p <= 7.5 + 1e-9; p += 0.5) {
        for (const l of [-15, -7.5, 0, 7.5, 15]) {
            for (const f of [-20, -10, 0, 10, 20]) {
                const dp = p - GAME_DEFAULTS.p;
                const v = {};
                if (dp) v.p = round3(p);
                if (l) v.l = GAME_DEFAULTS.l + l;
                if (f) v.f = GAME_DEFAULTS.f + f;
                if (dp) {
                    v.r = round3(GAME_DEFAULTS.r + dp);
                    v.c = round3(GAME_DEFAULTS.c + dp);
                }
                list.push(v);
            }
        }
    }
    return list;
}
let variants;
if (arg('grid') === 'screen') variants = screenGrid();
else if (arg('variants')) variants = JSON.parse(readFileSync(resolve(arg('variants')), 'utf8')).map((v) => (typeof v === 'string' ? parseKey(v) : v));
else if (arg('keys')) variants = arg('keys').split(',').map(parseKey);
else throw new Error('--grid screen, --variants <file> or --keys <k1,k2> is required');
const keys = variants.map(formatKey);

// ------------------------------------------------------------------ shots
const LAPTOPS = [[1366, 657], [1536, 730], [1440, 900], [1920, 1080]];
function shotList() {
    const big = SHOTS === 'final';
    const [W, H] = big ? [1920, 1080] : [1280, 720];
    const s = (name, o) => ({ name, aspectName: `${o.width}x${o.height}`, yawDeg: 0, imageScale: 1, idImage: false, beauty: BEAUTY,
        haloColumn: 'shown', ...o });
    const list = [
        s('ref_close', { framing: 'close', fov: 86, width: W, height: H }),
        s('ref_full', { framing: 'full', fov: 86, width: W, height: H }),
        s('yawL_close', { framing: 'close', fov: 86, yawDeg: 15, width: W, height: H }),
        s('yawR_close', { framing: 'close', fov: 86, yawDeg: -15, width: W, height: H }),
    ];
    if (!big) {
        for (const [w, h] of [[1366, 657], [1440, 900]]) list.push(s(`lap${w}x${h}_full_75`, { framing: 'full', fov: 75, width: w, height: h }));
        return list;
    }
    list.push(s('ref_close_96', { framing: 'close', fov: 96, width: W, height: H }));  // §5.5: left FW knee visible at 96 deg
    list.push(s('yawL_full', { framing: 'full', fov: 86, yawDeg: 15, width: W, height: H }));
    list.push(s('yawR_full', { framing: 'full', fov: 86, yawDeg: -15, width: W, height: H }));
    for (const [w, h] of LAPTOPS) {
        list.push(s(`lap${w}x${h}_full_75`, { framing: 'full', fov: 75, width: w, height: h }));
        list.push(s(`lap${w}x${h}_full_90`, { framing: 'full', fov: 90, width: w, height: h }));
        list.push(s(`lap${w}x${h}_close_75`, { framing: 'close', fov: 75, width: w, height: h }));
    }
    return list;
}
const SHOT_LIST = shotList();

// ------------------------------------------------------------------ resume
const RESULTS = join(OUT, 'results.jsonl');
const done = new Set();
if (existsSync(RESULTS)) {
    for (const line of readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean)) {
        const r = JSON.parse(line);
        if (r.shotsProfile === SHOTS && r.direction === DIRECTION) done.add(r.key);
    }
}
const todo = keys.filter((k) => !done.has(k));
console.log(`${keys.length} variants, ${done.size} done, ${todo.length} to run; ${SHOT_LIST.length} shots each (${SHOTS})`);

const gameCheck = verifyGameRoot(cfg.game);
if (!gameCheck.verified) throw new Error(`game root ${cfg.game.root} is not a verified snapshot (${gameCheck.reason ?? 'changed files'}); the study needs one`);

// ------------------------------------------------------------------ Chrome over CDP (run.mjs pattern)
const { server, port } = await start(cfg, 0);
const cdpPort = 9300 + Math.floor(Math.random() * 500);
const profileDir = join(process.env.TEMP ?? process.env.TMPDIR ?? '.', `padok-study-${cdpPort}`);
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
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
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
const send = (method, params = {}) => new Promise((r) => {
    const id = nextId++;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error(`page: ${JSON.stringify(res.result.exceptionDetails).slice(0, 1500)}`);
    return res.result?.result?.value;
};
await send('Page.enable');
await send('Runtime.enable');

const t0 = Date.now();
let n = 0;
for (const key of todo) {
    const tv = Date.now();
    const nonce = `${Date.now()}-${n}`;
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/harness/index.html?profile=padok&game=/game-study/${key}&n=${nonce}` });
    for (let i = 0; ; i++) {
        const ready = await evaluate(`location.search.includes(${JSON.stringify(nonce)}) && window.harnessReady === true`).catch(() => false);
        if (ready) break;
        if (i > 240) throw new Error(`variant ${key}: harness did not start: ${consoleLines.slice(-5).join('\n')}`);
        await delay(125);
    }
    const info = await evaluate(`harness.load(${JSON.stringify({ kind: 'glb', url: MODEL, direction: DIRECTION })})`);
    const tl = Date.now();
    const shots = {};
    for (const c of SHOT_LIST) {
        const res = await evaluate(`harness.shot(${JSON.stringify(c)})`);
        shots[c.name] = res.metrics;
        if (BEAUTY && res.images?.beauty) {
            mkdirSync(join(OUT, key), { recursive: true });
            writeFileSync(join(OUT, key, `${c.name}.png`), Buffer.from(res.images.beauty.split(',')[1], 'base64'));
        }
    }
    const params = parseKey(key);
    appendFileSync(RESULTS, `${JSON.stringify({ key, params, constants: describe(params), direction: DIRECTION, shotsProfile: SHOTS,
        model: { url: MODEL, anchorVsReportMm: info.anchorVsReportMm, eye: info.eye, frame: info.frame }, shotConfigs: SHOT_LIST.map(({ name, framing, fov, yawDeg, width, height }) => ({ name, framing, fov, yawDeg, width, height })),
        shots, timing: { loadMs: tl - tv, shotsMs: Date.now() - tl } })}\n`);
    n++;
    const eta = ((Date.now() - t0) / n) * (todo.length - n);
    console.log(`[${n}/${todo.length}] ${key}  load ${((tl - tv) / 1000).toFixed(1)} s, shots ${((Date.now() - tl) / 1000).toFixed(1)} s, eta ${(eta / 60000).toFixed(1)} min`);
}
writeFileSync(join(OUT, 'study_meta.json'), JSON.stringify({ report: cfg.report, model: MODEL, direction: DIRECTION, shots: SHOTS, shotList: SHOT_LIST,
    game: { root: cfg.game.root, source: cfg.game.source, snapshot: gameCheck }, variants: keys.length, console: consoleLines.slice(-20) }, null, 1));
ws.close();
chrome.kill();
await new Promise((r) => server.close(() => r()));
await delay(500);
try {
    rmSync(profileDir, { recursive: true, force: true });
} catch { /* profile still locked */ }
