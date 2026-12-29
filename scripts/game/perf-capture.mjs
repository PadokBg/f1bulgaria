/**
 * Repeatable perf capture of the real game on a fixed lap segment.
 *
 *   node scripts/game/perf-capture.mjs [--preset=high] [--camera=onboard] [...]
 *
 * What runs: the production build of Game.js (Vite, minified, into a temp
 * dir), in headless Chrome on this machine's GPU (or SwiftShader), driving the
 * official ghost of the circuit (public/game-ghosts) through the attract
 * replay with the chosen camera. The page's clock is virtual: every frame
 * advances exactly 1/fps, so every run follows the same camera path with the
 * same dt; real rAF still paces the frames, so the browser presents between
 * them. Per frame: CPU time of the whole game callback, GPU time per render
 * pass (gpuTimer.js, EXT_disjoint_timer_query_webgl2), draw calls, triangles
 * and an approximate JS allocation rate.
 *
 * Run-to-run state: Math.random is a seeded generator in the page (--seed),
 * reseeded at the start of every run, and the warm-up ends on the segment's
 * last frames, so run 1 starts from the same kind of state as the runs after
 * it. Skid marks and live particles still carry over between runs (their
 * modules have no clear(); called here once they exist), and throttled game
 * updates keep their own phase, so single frames may differ by a draw call
 * while run means match: the triangle and draw-call spread columns show drift.
 *
 * The run fails (exit 1, no numbers) when the game fails, a frame draws
 * nothing, or the page logs an error (--allow-errors measures anyway): a dead
 * game renders empty frames that would otherwise pass any perf gate.
 *
 * The default segment is Monza from the start/finish line: the main straight
 * at full speed into the T1 braking zone (plan shots U2/U13). The replay path
 * skips the physics step, rivals and the Vue HUD, so CPU numbers are the
 * presentation side only; GPU numbers are the real frame. The resolution
 * governor never acts here (virtual clock, presets with adaptive: false), so
 * the plan's renderScale gate needs a live-clock race scenario (wave U2).
 *
 * Options (defaults in brackets):
 *   --track=monza       circuit slug with public/game-tracks and game-ghosts files
 *   --from=0            lap fraction where the segment starts
 *   --seconds=8         segment length, virtual time
 *   --fps=60            virtual frame rate (the dt the game steps per frame; 30
 *                       mirrors a 30 Hz phone cadence; presentation stays real)
 *   --warmup=90         frames rendered before the first run, not recorded
 *   --runs=3            timed passes over the same segment
 *   --preset=high       low | medium | high | ultra (Index.vue presets), auto
 *                       (the Game defaults), safe (rescue), phone (lowPower path)
 *   --size=1920x1080    viewport in CSS px [phone: 844x390]
 *   --dpr=1             device pixel ratio [phone: 1.5]
 *   --camera=onboard    onboard | chase | tv
 *   --weather=dry       dry | wet
 *   --fov=<deg>         onboard horizontal FOV [the game's default]
 *   --visuals-v2        FEATURE_GAME_VISUALS_V2 on (Game options.visualsV2) [off]
 *   --gpu=hw            hw (ANGLE on this machine's GPU) | swiftshader
 *   --shots=3           PNG frames from an untimed pass after the runs (0 = none)
 *   --frames            keep per-frame series in the report
 *   --out=<dir>         [<tmp>/padok-perf/<label>-<timestamp>]
 *   --label=<name>      [<track>-<preset>-<camera>]
 *   --compare=<json>    print deltas against an earlier report.json
 *   --fail-over=<pct>   with --compare: exit 1 if median GPU p50 (CPU p50 without
 *                       timers) grew more, cannot be compared, or the baseline was
 *                       captured with different settings
 *   --seed=1            Math.random seed in the page (0 = the browser's own)
 *   --allow-errors      measure even if the page logs errors (a failed game still fails)
 *   --timeout=900       seconds before the browser is killed
 *   --headful           show the browser window
 *   --no-cache          rebuild the harness even if a build of the same sources exists
 *   --heap-profile      DevTools sampling heap profile over the runs: allocation by
 *                       function mapped to source lines (unminified build; timings
 *                       of such a run are not comparable)
 *
 * SwiftShader renders on the CPU: use it for relative A/B at small sizes
 * (--gpu=swiftshader --size=640x360 --seconds=2 --runs=1), not for budgets.
 * The helpers below are exported for calibrate-exposure.mjs.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAME_DIR = join(ROOT, 'resources', 'js', 'game');
const PUBLIC_DIR = join(ROOT, 'public');

/** Copy of Index.vue QUALITY_PRESETS, used only if that file cannot be parsed. */
const FALLBACK_PRESETS = {
    low: { adaptive: false, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1 },
    medium: { adaptive: false, postFx: true, shadows: 'low', csmQuality: 'medium', ao: false, particles: 0.75, dpr: 1.5 },
    high: { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false, particles: 1, dpr: 2 },
    ultra: { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'ultra', ao: true, particles: 1, dpr: 2 },
};
const SAFE_GRAPHICS = { adaptive: false, postFx: false, shadows: 'off', csmQuality: 'low', ao: false, particles: 0.25, dpr: 1 };

const MIME = {
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.json': 'application/json',
    '.html': 'text/html',
    '.css': 'text/css',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.glb': 'model/gltf-binary',
    '.hdr': 'application/octet-stream',
    '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.woff2': 'font/woff2',
};

// ---------------------------------------------------------------- Node side: shared helpers

/**
 * `--key=value` / `--flag` parser over defaults; numbers stay numbers.
 *
 * @param {string[]} argv
 * @param {Record<string, string|number|boolean|null>} defaults
 * @returns {Record<string, any>}
 */
export function parseArgs(argv, defaults) {
    const options = { ...defaults };
    for (const arg of argv) {
        const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/i.exec(arg);
        if (!match) {
            throw new Error(`Unknown argument ${arg}`);
        }
        const key = match[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
        if (!(key in defaults)) {
            throw new Error(`Unknown option --${match[1]}`);
        }
        const raw = match[2];
        if (raw === undefined) {
            options[key] = true;
        } else if (typeof defaults[key] === 'number') {
            const value = Number(raw);
            if (!Number.isFinite(value)) {
                throw new Error(`--${match[1]} expects a number`);
            }
            options[key] = value;
        } else {
            options[key] = raw;
        }
    }

    return options;
}

/** @returns {string|null} */
export function findChromium() {
    const candidates = [
        process.env.PADOK_CHROME,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ];

    return candidates.find((path) => path && existsSync(path)) ?? null;
}

/**
 * The quality presets from Index.vue, so a preset here is exactly the HUD's.
 *
 * @returns {{presets: Record<string, object>, source: string}}
 */
export function readQualityPresets() {
    try {
        const vue = readFileSync(join(ROOT, 'resources', 'js', 'Pages', 'Game', 'Index.vue'), 'utf8');
        const match = /const QUALITY_PRESETS = (\{[\s\S]*?\n\});/.exec(vue);
        // A plain data literal: turned into JSON (quoted keys, double quotes,
        // no trailing commas) and parsed, never evaluated.
        const json = match?.[1]
            .replace(/\/\/[^\n]*/g, '')
            .replace(/'([^']*)'/g, '"$1"')
            .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
            .replace(/,(\s*[}\]])/g, '$1');
        const presets = json ? JSON.parse(json) : null;
        if (presets && ['low', 'medium', 'high', 'ultra'].every((key) => typeof presets[key] === 'object')) {
            return { presets, source: 'Index.vue' };
        }
    } catch {
        // Fall through to the copy.
    }

    return { presets: FALLBACK_PRESETS, source: 'built-in copy' };
}

/**
 * Resolves a preset name to the harness config fields.
 *
 * @param {string} name
 * @returns {{quality: object|null, lowPower: boolean, presetSource: string}}
 */
export function resolvePreset(name) {
    if (name === 'phone') {
        return { quality: { adaptive: false }, lowPower: true, presetSource: 'lowPower path' };
    }
    if (name === 'auto') {
        return { quality: null, lowPower: false, presetSource: 'Game defaults' };
    }
    if (name === 'safe') {
        return { quality: SAFE_GRAPHICS, lowPower: false, presetSource: 'rescue (SAFE_GRAPHICS)' };
    }
    const { presets, source } = readQualityPresets();
    if (!presets[name]) {
        throw new Error(`Unknown preset ${name}`);
    }

    return { quality: presets[name], lowPower: false, presetSource: source };
}

/**
 * @param {string} path
 * @returns {string} A forward-slash absolute path Vite resolves on every OS
 */
const importPath = (path) => path.replaceAll('\\', '/');

/**
 * The generated entry: static imports (Rollup needs literal specifiers), the
 * shared browser runtime and one scenario, both serialised from functions of
 * this file so Node syntax-checks them.
 *
 * @param {Function} scenario (runtime, config, modules) => Promise<void>
 * @param {string[]} [extraImports] Lines such as `import * as THREE from 'three';`
 * @param {string} [modulesExpression] Object literal passed as `modules`
 * @returns {string}
 */
export function harnessEntrySource(scenario, extraImports = [], modulesExpression = '{}') {
    return [
        `import { createGpuTimer, instrumentRenderer, passLabel } from ${JSON.stringify(importPath(join(GAME_DIR, 'gpuTimer.js')))};`,
        ...extraImports,
        `const loadGame = () => import(${JSON.stringify(importPath(join(GAME_DIR, 'Game.js')))});`,
        `const runtime = (${browserRuntime.toString()})({ createGpuTimer, instrumentRenderer, passLabel, loadGame });`,
        `runtime.run(() => (${scenario.toString()})(runtime, window.__PADOK_HARNESS__, ${modulesExpression}));`,
        '',
    ].join('\n');
}

/**
 * Cache key of a harness build: the entry, every game module, and the
 * versions of three and Vite. Any edit under resources/js/game rebuilds.
 *
 * @param {string} entrySource
 * @param {{minify: boolean}} options
 * @returns {string}
 */
function buildKey(entrySource, options) {
    const hash = createHash('sha1');
    hash.update(JSON.stringify(options));
    hash.update(entrySource);
    for (const name of readdirSync(GAME_DIR).sort()) {
        const path = join(GAME_DIR, name);
        if (statSync(path).isFile()) {
            hash.update(`\0${name}\0`);
            hash.update(readFileSync(path));
        }
    }
    for (const pkg of ['three', 'vite']) {
        hash.update(readFileSync(join(ROOT, 'node_modules', pkg, 'package.json')));
    }

    return hash.digest('hex').slice(0, 16);
}

/**
 * buildHarness through a small cache in the OS temp dir: a rebuild costs
 * 40-90 s, and A/B runs on unchanged code should not pay it.
 *
 * @param {string} entrySource
 * @param {{useCache?: boolean, minify?: boolean, log?: (line: string) => void}} [options]
 * @returns {Promise<{outDir: string, entryFile: string, cached: boolean}>}
 */
export async function buildHarnessCached(entrySource, { useCache = true, minify = true, log = () => {} } = {}) {
    const cacheRoot = join(tmpdir(), 'padok-harness-cache');
    const dir = join(cacheRoot, buildKey(entrySource, { minify }));
    const manifest = join(dir, 'entry.json');
    if (useCache && existsSync(manifest)) {
        const { entryFile } = JSON.parse(readFileSync(manifest, 'utf8'));
        if (existsSync(join(dir, 'dist', entryFile))) {
            return { outDir: join(dir, 'dist'), entryFile, cached: true };
        }
    }
    log(`building the harness (production Game.js${minify ? '' : ', unminified with source maps'}; cached afterwards)…`);
    rmSync(dir, { recursive: true, force: true });
    const built = await buildHarness(entrySource, dir, { minify });
    writeFileSync(manifest, JSON.stringify({ entryFile: built.entryFile, date: new Date().toISOString() }));
    // Keep the six newest builds.
    const builds = readdirSync(cacheRoot)
        .map((name) => join(cacheRoot, name))
        .filter((path) => statSync(path).isDirectory())
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    for (const stale of builds.slice(6)) {
        rmSync(stale, { recursive: true, force: true });
    }

    return { ...built, cached: false };
}

/**
 * Production build of the harness entry with Vite's JS API: the game code
 * exactly as it ships (minified, import.meta.env.DEV false), `?url` assets
 * included. `three` is aliased so entries outside the repo resolve the same
 * single copy Game.js uses. Unminified builds (allocation profiles) keep
 * function names and emit source maps to map sites back to the sources.
 *
 * @param {string} entrySource
 * @param {string} work Directory for the entry (src/) and the output (dist/)
 * @param {{minify?: boolean}} [options]
 * @returns {Promise<{outDir: string, entryFile: string}>}
 */
export async function buildHarness(entrySource, work, { minify = true } = {}) {
    const root = join(work, 'src');
    const outDir = join(work, 'dist');
    mkdirSync(root, { recursive: true });
    const entry = join(root, 'harness.js');
    writeFileSync(entry, entrySource);
    process.env.NODE_ENV = 'production';
    const { build } = await import(pathToFileURL(join(ROOT, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
    const three = join(ROOT, 'node_modules', 'three');
    const result = await build({
        configFile: false,
        root,
        mode: 'production',
        logLevel: 'error',
        publicDir: false,
        resolve: {
            alias: [
                { find: /^three$/, replacement: importPath(join(three, 'build', 'three.module.js')) },
                { find: /^three\/addons\/(.*)$/, replacement: `${importPath(join(three, 'examples', 'jsm'))}/$1` },
                { find: /^@\//, replacement: `${importPath(join(ROOT, 'resources', 'js'))}/` },
            ],
        },
        build: {
            outDir,
            emptyOutDir: true,
            minify,
            sourcemap: !minify,
            reportCompressedSize: false,
            chunkSizeWarningLimit: 100_000,
            target: 'es2022',
            rollupOptions: { input: { harness: entry } },
        },
    });
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((bundle) => bundle.output);
    const entryChunk = outputs.find((chunk) => chunk.type === 'chunk' && chunk.isEntry);
    if (!entryChunk) {
        throw new Error('Vite produced no entry chunk');
    }

    return { outDir, entryFile: entryChunk.fileName };
}

/**
 * Static server for one harness session: the page (config inlined), the
 * build output, repo public/ for game assets, and POST endpoints the page
 * reports through. Cross-origin isolated so performance.now() has 5 µs
 * resolution instead of 100 µs.
 *
 * The canvas gets an exact CSS size: headless Chrome's viewport is the window
 * minus invisible chrome, so a full-viewport canvas would miss the size asked.
 *
 * @param {{outDir: string, entryFile: string, config: object, width: number, height: number, onPost: (path: string, query: URLSearchParams, body: Buffer) => void|Promise<void>}} options
 * @returns {Promise<import('node:http').Server>}
 */
export function startHarnessServer({ outDir, entryFile, config, width, height, onPost }) {
    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Padok harness</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}#game{position:fixed;left:0;top:0;width:${width}px;height:${height}px;display:block}</style>
<script>window.__PADOK_HARNESS__ = ${JSON.stringify(config).replaceAll('<', '\\u003c')};</script>
</head><body><canvas id="game"></canvas><script type="module" src="/${entryFile}"></script></body></html>`;
    const isolation = {
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'no-store',
    };
    const mounts = [
        ['/game-', PUBLIC_DIR, true],
        ['/', outDir, false],
    ];
    const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        const path = decodeURIComponent(url.pathname);
        if (request.method === 'POST') {
            const chunks = [];
            request.on('data', (chunk) => chunks.push(chunk));
            request.on('end', () => {
                // Answered after the handler: a page can wait on Node (heap marks).
                Promise.resolve()
                    .then(() => onPost(path, url.searchParams, Buffer.concat(chunks)))
                    .catch((error) => console.error(error))
                    .finally(() => {
                        response.writeHead(204, isolation);
                        response.end();
                    });
            });
            return;
        }
        if (path === '/' || path === '/index.html') {
            response.writeHead(200, { ...isolation, 'content-type': 'text/html; charset=utf-8' });
            response.end(html);
            return;
        }
        for (const [prefix, folder, keepPrefix] of mounts) {
            if (!path.startsWith(prefix)) {
                continue;
            }
            const relative = keepPrefix ? path.slice(1) : path.slice(prefix.length);
            const file = normalize(join(folder, relative));
            if (!file.startsWith(folder + sep) || !existsSync(file)) {
                continue;
            }
            response.writeHead(200, { ...isolation, 'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' });
            response.end(readFileSync(file));
            return;
        }
        response.writeHead(404, isolation);
        response.end();
    });

    return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)));
}

/**
 * @param {{gpu: string, width: number, height: number, dpr: number, headful: boolean, profile: string, debugPort?: boolean}} options
 * @returns {string[]}
 */
export function chromiumFlags({ gpu, width, height, dpr, headful, profile, debugPort = false }) {
    const flags = [
        ...(headful ? [] : ['--headless=new']),
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--autoplay-policy=no-user-gesture-required',
        '--mute-audio',
        '--hide-scrollbars',
        '--enable-precise-memory-info',
        '--js-flags=--expose-gc',
        // Larger than the canvas: the viewport is the window minus invisible chrome.
        `--window-size=${width + 64},${height + 160}`,
        `--force-device-scale-factor=${dpr}`,
        `--user-data-dir=${profile}`,
    ];
    if (debugPort) {
        // Port 0: Chrome picks one and writes it to <profile>/DevToolsActivePort.
        flags.push('--remote-debugging-port=0');
    }
    if (gpu === 'swiftshader') {
        flags.push('--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
    } else {
        flags.push('--enable-gpu', '--ignore-gpu-blocklist');
        if (process.platform === 'win32') {
            flags.push('--use-angle=d3d11');
        }
    }

    return flags;
}

/**
 * A minimal Chrome DevTools Protocol client on the page target (Node's
 * global WebSocket; no dependency).
 *
 * @param {string} profile Chrome's --user-data-dir
 * @param {string} pageUrl
 * @returns {Promise<{send: (method: string, params?: object) => Promise<any>, close: () => void}>}
 */
async function connectDevTools(profile, pageUrl) {
    const portFile = join(profile, 'DevToolsActivePort');
    const deadline = Date.now() + 30_000;
    let target = null;
    while (target === null) {
        if (Date.now() > deadline) {
            throw new Error('DevTools endpoint did not come up');
        }
        if (existsSync(portFile)) {
            const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
            try {
                const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                target = targets.find((entry) => entry.type === 'page' && entry.url.startsWith(pageUrl)) ?? null;
            } catch {
                // Not listening yet.
            }
        }
        if (target === null) {
            await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        }
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((opened, failed) => {
        socket.onopen = opened;
        socket.onerror = () => failed(new Error('DevTools WebSocket failed'));
    });
    let nextId = 0;
    const pending = new Map();
    socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        const waiting = message.id !== undefined ? pending.get(message.id) : undefined;
        if (waiting) {
            pending.delete(message.id);
            if (message.error) {
                waiting.reject(new Error(`${message.error.message} (${message.error.code})`));
            } else {
                waiting.resolve(message.result);
            }
        }
    };

    return {
        send(method, params = {}) {
            const id = ++nextId;
            return new Promise((resolveCall, rejectCall) => {
                pending.set(id, { resolve: resolveCall, reject: rejectCall });
                socket.send(JSON.stringify({ id, method, params }));
            });
        },
        close() {
            socket.close();
        },
    };
}

/**
 * Builds the entry, serves it, runs Chrome until the page posts /__report,
 * and cleans up. Pages post /__log lines (printed), /__shot PNGs and
 * /__mark?name=heap-start|heap-stop, which run a DevTools sampling heap
 * profile over the page's chosen window when `heapProfile` is set (the page
 * waits for the answer, so the profile brackets exactly those frames).
 *
 * @param {{
 *     entrySource: string,
 *     config: object,
 *     gpu: string, width: number, height: number, dpr: number,
 *     headful?: boolean, timeoutSec: number, useCache?: boolean, minify?: boolean,
 *     heapProfile?: ((profile: object, outDir: string) => void)|null,
 *     onShot?: (name: string, png: Buffer) => void,
 *     log?: (line: string) => void,
 * }} options
 * @returns {Promise<object>} The report the page posted
 */
export async function runHarness({ entrySource, config, gpu, width, height, dpr, headful = false, timeoutSec, useCache = true, minify = true, heapProfile = null, onShot = () => {}, log = console.log }) {
    const browser = findChromium();
    if (!browser) {
        throw new Error('No Chromium found (set PADOK_CHROME to chrome.exe / msedge.exe).');
    }
    const work = mkdtempSync(join(tmpdir(), 'padok-harness-'));
    const started = Date.now();
    const stamp = () => `${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s`;
    let server = null;
    let child = null;
    let devTools = null;
    try {
        // Allocation sites need function names and source maps: an unminified build.
        const { outDir, entryFile, cached } = await buildHarnessCached(entrySource, { useCache, minify: minify && heapProfile === null, log: (line) => log(`${stamp()}  ${line}`) });
        if (cached) {
            log(`${stamp()}  harness build: cached (${outDir})`);
        }
        let settle;
        let fail;
        const done = new Promise((resolveReport, rejectReport) => {
            settle = resolveReport;
            fail = rejectReport;
        });
        server = await startHarnessServer({
            outDir,
            entryFile,
            config,
            width,
            height,
            async onPost(path, query, body) {
                if (path === '/__log') {
                    log(`${stamp()}  page: ${body.toString('utf8')}`);
                } else if (path === '/__shot') {
                    onShot(query.get('name') ?? 'shot.png', Buffer.from(body.toString('utf8').replace(/^data:image\/png;base64,/, ''), 'base64'));
                } else if (path === '/__mark' && devTools !== null) {
                    if (query.get('name') === 'heap-start') {
                        await devTools.send('HeapProfiler.enable');
                        // Garbage included: the question is allocation churn, not what stays alive.
                        await devTools.send('HeapProfiler.startSampling', {
                            samplingInterval: 4096,
                            includeObjectsCollectedByMajorGC: true,
                            includeObjectsCollectedByMinorGC: true,
                        });
                        log(`${stamp()}  heap sampling started`);
                    } else if (query.get('name') === 'heap-stop') {
                        const { profile } = await devTools.send('HeapProfiler.stopSampling');
                        log(`${stamp()}  heap sampling stopped`);
                        heapProfile(profile, outDir);
                    }
                } else if (path === '/__report') {
                    try {
                        settle(JSON.parse(body.toString('utf8')));
                    } catch (error) {
                        fail(error);
                    }
                }
            },
        });
        const profile = join(work, 'profile');
        const url = `http://127.0.0.1:${server.address().port}/`;
        log(`${stamp()}  starting Chromium (${gpu}, ${width}×${height} @${dpr})…`);
        child = spawn(browser, [...chromiumFlags({ gpu, width, height, dpr, headful, profile, debugPort: heapProfile !== null }), url], { stdio: 'ignore' });
        child.on('exit', (code) => fail(new Error(`Chromium exited (${code}) before the page reported`)));
        child.on('error', fail);
        if (heapProfile !== null) {
            devTools = await connectDevTools(profile, url);
        }
        const timer = setTimeout(() => fail(new Error(`no report after ${timeoutSec} s`)), timeoutSec * 1000);
        try {
            const report = await done;
            log(`${stamp()}  report received`);
            return report;
        } finally {
            clearTimeout(timer);
        }
    } finally {
        devTools?.close();
        if (child && child.exitCode === null) {
            child.removeAllListeners('exit');
            const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
            child.kill();
            await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, 5000))]);
        }
        server?.close();
        // Chrome may hold profile files for a moment after exit (Windows).
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                rmSync(work, { recursive: true, force: true });
                break;
            } catch {
                await new Promise((resolveWait) => setTimeout(resolveWait, 500));
            }
        }
    }
}

// ---------------------------------------------------------------- allocation sites

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Decodes a source map's `mappings` (base64 VLQ) into, per generated line,
 * segments [generatedColumn, sourceIndex, sourceLine, sourceColumn] (0-based).
 *
 * @param {string} mappings
 * @returns {number[][][]}
 */
export function decodeMappings(mappings) {
    const lines = [];
    let sourceIndex = 0;
    let sourceLine = 0;
    let sourceColumn = 0;
    for (const lineText of mappings.split(';')) {
        const segments = [];
        let generatedColumn = 0;
        for (const segmentText of lineText === '' ? [] : lineText.split(',')) {
            const values = [];
            let value = 0;
            let shift = 0;
            for (const char of segmentText) {
                const digit = BASE64.indexOf(char);
                value += (digit & 31) * 2 ** shift;
                if (digit & 32) {
                    shift += 5;
                } else {
                    values.push(value % 2 === 1 ? -Math.floor(value / 2) : Math.floor(value / 2));
                    value = 0;
                    shift = 0;
                }
            }
            generatedColumn += values[0];
            if (values.length >= 4) {
                sourceIndex += values[1];
                sourceLine += values[2];
                sourceColumn += values[3];
                segments.push([generatedColumn, sourceIndex, sourceLine, sourceColumn]);
            }
        }
        lines.push(segments);
    }

    return lines;
}

/**
 * @param {number[][][]} decoded
 * @param {number} line 0-based generated line
 * @param {number} column 0-based generated column
 * @returns {number[]|null} The segment covering that position
 */
export function lookupMapping(decoded, line, column) {
    const segments = decoded[line];
    if (!segments || segments.length === 0) {
        return null;
    }
    let best = segments[0];
    for (const segment of segments) {
        if (segment[0] > column) {
            break;
        }
        best = segment;
    }

    return best;
}

/**
 * Allocation by function from a DevTools sampling heap profile, mapped back
 * to repository sources through the harness build's source maps.
 *
 * @param {{head: object}} profile HeapProfiler.stopSampling().profile
 * @param {{outDir: string, frames: number, top?: number}} options
 * @returns {{totalBytesPerFrame: number, sites: {bytesPerFrame: number, share: number, name: string, source: string}[]}}
 */
export function summariseHeapProfile(profile, { outDir, frames, top = 20 }) {
    const maps = new Map();
    const mapFor = (url) => {
        if (!maps.has(url)) {
            let entry = null;
            try {
                const file = join(outDir, new URL(url).pathname.slice(1));
                const map = JSON.parse(readFileSync(`${file}.map`, 'utf8'));
                entry = { decoded: decodeMappings(map.mappings), sources: map.sources.map((source) => resolve(dirname(file), source)) };
            } catch {
                entry = null;
            }
            maps.set(url, entry);
        }
        return maps.get(url);
    };
    const bySite = new Map();
    let total = 0;
    const visit = (node) => {
        const frame = node.callFrame;
        if (node.selfSize > 0) {
            total += node.selfSize;
            let source = frame.url ? `${frame.url.replace(/^https?:\/\/[^/]+\//, '')}:${frame.lineNumber + 1}` : '(native)';
            const map = frame.url ? mapFor(frame.url) : null;
            const hit = map ? lookupMapping(map.decoded, frame.lineNumber, frame.columnNumber) : null;
            if (hit) {
                const file = map.sources[hit[1]];
                source = `${file.startsWith(ROOT) ? file.slice(ROOT.length + 1).replaceAll('\\', '/') : file}:${hit[2] + 1}`;
            }
            const key = `${frame.functionName || '(anonymous)'}\0${source}`;
            bySite.set(key, (bySite.get(key) ?? 0) + node.selfSize);
        }
        for (const nested of node.children ?? []) {
            visit(nested);
        }
    };
    visit(profile.head);
    const sites = [...bySite.entries()]
        .map(([key, bytes]) => {
            const [name, source] = key.split('\0');
            return { bytesPerFrame: bytes / frames, share: total > 0 ? bytes / total : 0, name, source };
        })
        .sort((a, b) => b.bytesPerFrame - a.bytesPerFrame)
        .slice(0, top);

    return { totalBytesPerFrame: total / frames, sites };
}

// ---------------------------------------------------------------- browser side (serialised)

/**
 * Browser runtime shared by every scenario. Serialised into the harness entry,
 * so it must not reference anything outside its parameters.
 *
 * - Virtual clock: performance.now() and rAF timestamps advance exactly one
 *   frame per step(), whatever the real frame took.
 * - rAF shim: the game's callbacks queue until step() runs them; step() itself
 *   waits for a real animation frame so the browser presents in between.
 * - Seeded Math.random (config.seed, mulberry32): the scene build draws the
 *   same numbers every invocation, and reseed() restarts the stream per run.
 * - Errors: console.error, window errors and rejections are collected;
 *   assertHealthy() turns them, or a failed game, into a failed scenario.
 *   run() posts the scenario's report or its failure.
 *
 * @param {{createGpuTimer: Function, instrumentRenderer: Function, passLabel: Function,
 *          loadGame: () => Promise<{Game: Function, roomReady?: Promise<string|null>}>}} modules
 */
function browserRuntime({ createGpuTimer, instrumentRenderer, passLabel, loadGame }) {
    const config = window.__PADOK_HARNESS__;
    const realNow = performance.now.bind(performance);
    const realRaf = window.requestAnimationFrame.bind(window);
    const errors = [];
    const describe = (value) => (value && value.stack ? String(value.stack) : String(value));
    const originalError = console.error.bind(console);
    console.error = (...parts) => {
        errors.push(parts.map(describe).join(' ').slice(0, 4000));
        originalError(...parts);
    };
    window.addEventListener('error', (event) => errors.push(describe(event.error ?? event.message)));
    window.addEventListener('unhandledrejection', (event) => errors.push(`unhandled rejection: ${describe(event.reason)}`));

    const post = (path, body) => fetch(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
    const log = (message) => post('/__log', String(message));

    // Particles and other effects draw from Math.random: seeded, so runs (and
    // invocations) draw the same stream. State in a typed array: no per-call boxing.
    const randomState = new Uint32Array(1);
    const seed = Number.isInteger(config.seed) ? config.seed >>> 0 : 0;
    const reseed = () => {
        randomState[0] = seed;
    };
    if (seed !== 0) {
        reseed();
        Math.random = () => {
            randomState[0] += 0x6d2b79f5;
            let t = randomState[0];
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // Virtual clock. A typed array: the step loop itself should not allocate.
    const clock = new Float64Array(1);
    clock[0] = Math.round(realNow());
    performance.now = () => clock[0];

    const CAPACITY = 64;
    let queueIds = new Float64Array(CAPACITY);
    let queueCallbacks = new Array(CAPACITY).fill(null);
    let runCallbacks = new Array(CAPACITY).fill(null);
    let runIds = new Float64Array(CAPACITY);
    let queued = 0;
    let nextId = 1;
    window.requestAnimationFrame = (callback) => {
        if (queued === CAPACITY) {
            throw new Error('harness rAF queue full');
        }
        queueIds[queued] = nextId;
        queueCallbacks[queued] = callback;
        queued++;
        return nextId++;
    };
    window.cancelAnimationFrame = (id) => {
        for (let i = 0; i < queued; i++) {
            if (queueIds[i] === id) {
                for (let j = i; j < queued - 1; j++) {
                    queueIds[j] = queueIds[j + 1];
                    queueCallbacks[j] = queueCallbacks[j + 1];
                }
                queued--;
                queueCallbacks[queued] = null;
                return;
            }
        }
    };
    /** Runs the callbacks queued so far; ones they register wait for the next frame, as in a browser. */
    function runQueued(now) {
        const count = queued;
        const callbacks = queueCallbacks;
        queueCallbacks = runCallbacks;
        runCallbacks = callbacks;
        const ids = queueIds;
        queueIds = runIds;
        runIds = ids;
        queued = 0;
        for (let i = 0; i < count; i++) {
            const callback = runCallbacks[i];
            runCallbacks[i] = null;
            callback(now);
        }
    }

    if (config.lowPower) {
        // Game.isLowPowerDevice(): <= 4 cores selects the phone path on a desktop browser.
        Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { configurable: true, get: () => 4 });
    }

    const nextAnimationFrame = () => new Promise((resolveFrame) => realRaf(resolveFrame));
    const waitFor = async (predicate, timeoutMs, what) => {
        const start = realNow();
        while (!predicate()) {
            if (realNow() - start > timeoutMs) {
                throw new Error(`timed out waiting for ${what}`);
            }
            await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        }
    };

    const state = { game: null, timer: null, hooks: null, counts: { calls: 0, triangles: 0 }, lastTimestamp: 0 };

    /**
     * Loads the track, builds the Game, waits for its warm-up and for the
     * official ghost's attract replay, then selects the camera.
     */
    async function startGame() {
        const loadStart = realNow();
        // Step 7 W5.2: a desktop's composer, shadows and photographed sky are a chunk of their own (roomDesktop.js),
        // settled before the constructor, as the page waits for it. A Game.js from before the split (a --game-dir)
        // exports no roomReady: nothing to wait for.
        const { Game, roomReady } = await loadGame();
        await roomReady;
        const response = await fetch(`/game-tracks/${config.track}.json`);
        if (!response.ok) {
            throw new Error(`track ${config.track}: HTTP ${response.status}`);
        }
        const data = await response.json();
        const canvas = document.getElementById('game');
        const game = new Game(canvas, data, () => {}, () => {}, {
            allowCockpit: true,
            quality: config.quality ?? undefined,
            visualsV2: config.visualsV2 === true,
        });
        if (game.failed) {
            throw game.failure;
        }
        if (roomReady !== undefined && typeof game.roomFallback === 'string') {
            throw new Error(`the desktop room did not load (${game.roomFallback}): tier L would be measured as ${config.preset}`);
        }
        game.onFatalError = (error) => errors.push(`fatal: ${describe(error)}`);
        game.setWeather(config.weather);
        if (Number.isFinite(config.fov)) {
            game.setOnboardFov(config.fov);
        }
        await game.ready;
        const readyMs = realNow() - loadStart;
        // As the page does after `ready`: the demo never starts during the warm-up (a ghost that landed
        // then is waiting), and one that lands later starts it on its own. Step 7 W1.14: never on a
        // phone (startAttract refuses lowPower, which it reads only in that guard), so for the phone
        // path the harness lifts the flag for the call alone and retries until the ghost has landed.
        // Step 7 W2.2: the TV director is a chunk of its own and startAttract waits for it after that
        // guard (it may return a promise), so the lift still covers the guard alone, and the demo is up
        // once the director has landed: until then game.tvDirector is Game's inert stand-in, which
        // every reader below (and calibrate-exposure.mjs) must not capture.
        const startDemo = () => {
            const lowPower = game.lowPower;
            game.lowPower = false;
            try {
                game.startAttract();
            } finally {
                game.lowPower = lowPower;
            }
        };
        startDemo();
        await waitFor(() => {
            if (game.attractId === null && !game.failed && game.lowPower) {
                startDemo();
            }
            return (game.attractId !== null && game.tvDirector?.active === true) || game.failed;
        }, 60_000, 'the official ghost and the TV director chunk (attract replay)');
        if (game.failed) {
            throw game.failure;
        }
        game.setReplayCamera(config.camera);
        state.game = game;
        state.timer = createGpuTimer(game.renderer.getContext(), { now: realNow });
        state.hooks = instrumentRenderer(state.timer, { renderer: game.renderer, getComposer: () => game.composer });

        return { game, readyMs };
    }

    /**
     * One frame: wait for a real animation frame, read finished GPU timings,
     * advance the virtual clock by 1/fps, run the game's callbacks.
     *
     * @param {((timestamp: number, cpuMs: number, serial: number) => void)|null} sample
     */
    async function step(sample = null) {
        const timestamp = await nextAnimationFrame();
        const { timer, hooks } = state;
        timer.poll();
        clock[0] += 1000 / config.fps;
        hooks.sync();
        timer.beginFrame();
        const serial = timer.frameSerial;
        const start = realNow();
        runQueued(clock[0]);
        const cpuMs = realNow() - start;
        timer.endFrame();
        hooks.takeCounts(state.counts);
        if (sample !== null) {
            sample(timestamp, cpuMs, serial);
        }
        state.lastTimestamp = timestamp;
    }

    /** Polls until every submitted frame has resolved (or a few frames passed). */
    async function flushTimings() {
        for (let i = 0; i < 60 && state.timer.counters.resolved + state.timer.counters.skipped + state.timer.counters.dropped < state.timer.counters.frames; i++) {
            await nextAnimationFrame();
            state.timer.poll();
        }
    }

    /**
     * @returns {object} Machine and page facts for the report
     */
    function environment() {
        const game = state.game;
        const gl = game.renderer.getContext();
        const debug = gl.getExtension('WEBGL_debug_renderer_info');

        return {
            userAgent: navigator.userAgent,
            gpu: String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
            timerQuery: state.timer.supported,
            crossOriginIsolated: window.crossOriginIsolated === true,
            viewport: [window.innerWidth, window.innerHeight],
            devicePixelRatio: window.devicePixelRatio,
            drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
            lowPower: game.lowPower === true,
            quality: { ...game.quality },
            composer: game.composer ? game.composer.passes.map((pass, index) => passLabel(pass, index)) : null,
            lightweightAa: Boolean(game.lightweightAa),
            circuitPreset: game.circuit?.look?.preset ?? null,
            fov: game.getOnboardFov(),
            visualsV2: game.visualsV2 === true,
        };
    }

    /**
     * Throws when what was measured cannot be trusted. A fatal frame error
     * stops the game's loop, after which step() runs no callbacks and every
     * frame is empty: cheap-looking numbers that would pass any perf gate.
     * Page errors fail too, unless config.allowErrors (a failed game never passes).
     *
     * @param {string} where Appended to the message, e.g. 'in run 2'
     */
    function assertHealthy(where) {
        const game = state.game;
        if (game !== null && game.failed) {
            throw new Error(`the game failed ${where}: ${describe(game.failure)}`);
        }
        if (errors.length > 0 && config.allowErrors !== true) {
            throw new Error(`${errors.length} page error(s) ${where} (--allow-errors measures anyway); first: ${errors[0].slice(0, 600)}`);
        }
    }

    /**
     * Wraps a scenario: posts its report, or the failure with collected errors.
     *
     * @param {() => Promise<object>} scenario
     */
    async function run(scenario) {
        try {
            const report = await scenario();
            assertHealthy('by the end of the scenario');
            report.errors = errors.slice();
            await post('/__report', report);
        } catch (error) {
            await post('/__report', { failed: true, error: describe(error), errors: errors.slice() });
        }
    }

    return {
        config,
        realNow,
        passLabel,
        errors,
        state,
        post,
        log,
        reseed,
        assertHealthy,
        startGame,
        step,
        flushTimings,
        environment,
        nextAnimationFrame,
        run,
        get virtualNow() {
            return clock[0];
        },
    };
}

/**
 * The perf scenario: warm-up, N timed runs over one segment, an untimed shot
 * pass. Serialised into the page.
 *
 * @param {ReturnType<typeof browserRuntime>} runtime
 * @param {object} config
 */
export async function perfScenario(runtime, config) {
    runtime.log(`loading ${config.track} (${config.preset}, ${config.camera})`);
    const { game, readyMs } = await runtime.startGame();
    const timer = runtime.state.timer;
    const frames = Math.max(1, Math.round(config.seconds * config.fps));
    // The live director: startGame returns once the demo runs on it (step 7 W2.2: not the stand-in).
    const director = game.tvDirector;
    runtime.log(`ready in ${(readyMs / 1000).toFixed(1)} s; ${timer.supported ? 'GPU timer queries available' : 'no GPU timer queries: CPU only'}`);

    const heapUsed = () => (performance.memory ? performance.memory.usedJSHeapSize : 0);
    const collect = () => {
        if (typeof window.gc === 'function') {
            window.gc();
        }
    };

    // Frame buffers of the current run, indexed by frame; timer values arrive later by serial.
    const run = {
        cpu: new Float64Array(frames),
        interval: new Float64Array(frames),
        calls: new Float64Array(frames),
        triangles: new Float64Array(frames),
        heap: new Float64Array(frames),
        serial: new Float64Array(frames),
        // The timer resolved the frame: its per-label values belong to this run.
        resolved: new Uint8Array(frames),
        segments: new Float64Array(frames),
        gpuValid: new Uint8Array(frames),
        gpu: new Float64Array(frames),
        gpuByLabel: new Float64Array(frames * 32),
        cpuByLabel: new Float64Array(frames * 32),
        cursor: 0,
        index: 0,
        previousHeap: 0,
        previousTimestamp: 0,
    };
    timer.onFrame = (frame) => {
        // Frames resolve in submission order: scan on from the last match.
        for (let i = run.cursor; i < run.index; i++) {
            if (run.serial[i] === frame.serial) {
                run.cursor = i + 1;
                run.resolved[i] = 1;
                run.segments[i] = frame.segments;
                run.gpuValid[i] = frame.gpuValid ? 1 : 0;
                run.gpu[i] = frame.gpuTotalMs;
                run.gpuByLabel.set(frame.gpuByLabel, i * 32);
                run.cpuByLabel.set(frame.cpuByLabel, i * 32);
                return;
            }
        }
    };
    const record = (timestamp, cpuMs, serial) => {
        const i = run.index++;
        run.cpu[i] = cpuMs;
        run.serial[i] = serial;
        run.interval[i] = run.previousTimestamp > 0 ? timestamp - run.previousTimestamp : 0;
        run.previousTimestamp = timestamp;
        run.calls[i] = runtime.state.counts.calls;
        run.triangles[i] = runtime.state.counts.triangles;
        const heap = heapUsed();
        // Growth between frames; a GC inside a frame hides that frame's allocations (so: a lower bound).
        run.heap[i] = run.previousHeap > 0 ? Math.max(0, heap - run.previousHeap) : 0;
        run.previousHeap = heap;
    };
    // Everything a frame of the previous run could have left behind: a frame the
    // timer never resolves (full ring, dropped) must read as missing, not as run r-1.
    const resetRun = () => {
        run.index = 0;
        run.cursor = 0;
        run.previousHeap = 0;
        run.previousTimestamp = 0;
        run.serial.fill(-1);
        run.resolved.fill(0);
        run.segments.fill(0);
        run.gpuValid.fill(0);
        run.gpu.fill(0);
        run.gpuByLabel.fill(0);
        run.cpuByLabel.fill(0);
    };
    /**
     * A frame with no draw call (or, with timers, no timed render) means the
     * game stopped rendering: fail rather than average empty frames in.
     *
     * @param {string} where
     */
    const assertFramesDrew = (where) => {
        let empty = 0;
        let first = -1;
        for (let i = 0; i < frames; i++) {
            if (run.calls[i] === 0 || (timer.supported && run.resolved[i] === 1 && run.segments[i] === 0)) {
                empty++;
                if (first < 0) {
                    first = i;
                }
            }
        }
        if (empty > 0) {
            throw new Error(`${empty} of ${frames} frames drew nothing ${where} (first: frame ${first}); the game stopped rendering`);
        }
    };
    /** Clears carried-over effects where their modules offer it (they do not yet: see the header). */
    const clearEffects = () => {
        game.skidMarks?.clear?.();
        game.particles?.clear?.();
    };

    const stats = (values, mask = null) => {
        const picked = [];
        for (let i = 0; i < values.length; i++) {
            if (mask === null || mask[i] === 1) {
                picked.push(values[i]);
            }
        }
        if (picked.length === 0) {
            return null;
        }
        picked.sort((a, b) => a - b);
        const at = (q) => picked[Math.min(picked.length - 1, Math.floor(q * picked.length))];
        const mean = picked.reduce((sum, value) => sum + value, 0) / picked.length;

        return { n: picked.length, mean, p50: at(0.5), p95: at(0.95), p99: at(0.99), min: picked[0], max: picked[picked.length - 1] };
    };

    // Probe overhead: the same step loop and heap reads with the game's callbacks held back.
    // Subtracted from the allocation estimate. Held-back callbacks run on the next real step.
    const probeFrames = 60;
    let probeBytes = 0;
    {
        let previous = heapUsed();
        for (let i = 0; i < probeFrames; i++) {
            await runtime.nextAnimationFrame();
            const heap = heapUsed();
            probeBytes += Math.max(0, heap - previous);
            previous = heap;
        }
    }

    game.setReplayTime(config.from);
    for (let i = 0; i < config.warmup; i++) {
        await runtime.step(null);
    }
    // Replay progress per frame (tvDirector: 60 recorded frames per second of dt).
    const before = director.progress();
    await runtime.step(null);
    const progressPerFrame = director.progress() - before;
    // End the warm-up on the segment's last frames: run 1 then starts, like every
    // later run, just after the segment end (particles and marks laid there).
    const tailFrames = Math.min(frames, 120);
    if (progressPerFrame > 0) {
        game.setReplayTime(Math.max(0, config.from + (frames - tailFrames) * progressPerFrame));
        // A segment of up to tailFrames is replayed exactly as a run: same stream, same particles left.
        runtime.reseed();
        for (let i = 0; i < tailFrames; i++) {
            await runtime.step(null);
        }
    }
    await runtime.flushTimings();
    runtime.assertHealthy('during the warm-up');

    const runs = [];
    let segment = null;
    if (config.heapProfile) {
        // Node starts DevTools heap sampling before answering: the profile covers the runs only.
        await runtime.post('/__mark?name=heap-start');
    }
    for (let r = 0; r < config.runs; r++) {
        game.setReplayTime(config.from);
        clearEffects();
        runtime.reseed();
        collect();
        resetRun();
        const startCar = { distance: director.car.distance, speed: Math.abs(director.car.vForward) };
        let maxSpeed = 0;
        let minSpeed = Infinity;
        for (let i = 0; i < frames; i++) {
            await runtime.step(record);
            const speed = Math.abs(director.car.vForward);
            maxSpeed = Math.max(maxSpeed, speed);
            minSpeed = Math.min(minSpeed, speed);
        }
        await runtime.flushTimings();
        runtime.assertHealthy(`in run ${r + 1}`);
        assertFramesDrew(`in run ${r + 1}`);
        segment ??= {
            fromFraction: config.from,
            fromDistance: startCar.distance,
            toDistance: director.car.distance,
            speedKph: [minSpeed * 3.6, maxSpeed * 3.6],
            frames,
            inTunnel: Boolean(game.circuit.tunnel) && director.car.distance >= game.circuit.tunnel.from && startCar.distance <= game.circuit.tunnel.to,
        };
        const labels = {};
        for (let id = 0; id < timer.labelNames.length; id++) {
            const gpuSeries = new Float64Array(frames);
            const cpuSeries = new Float64Array(frames);
            let used = false;
            for (let i = 0; i < frames; i++) {
                gpuSeries[i] = run.gpuByLabel[i * 32 + id];
                cpuSeries[i] = run.cpuByLabel[i * 32 + id];
                used ||= run.resolved[i] === 1 && (gpuSeries[i] > 0 || cpuSeries[i] > 0);
            }
            if (used) {
                labels[timer.labelNames[id]] = { gpu: stats(gpuSeries, run.gpuValid), cpu: stats(cpuSeries, run.resolved) };
            }
        }
        const heap = stats(run.heap.subarray(1));
        runs.push({
            resolvedFrames: run.resolved.reduce((sum, value) => sum + value, 0),
            gpuFrames: run.gpuValid.reduce((sum, value) => sum + value, 0),
            gpu: stats(run.gpu, run.gpuValid),
            cpu: stats(run.cpu),
            interval: stats(run.interval.subarray(1)),
            calls: stats(run.calls),
            triangles: stats(run.triangles),
            allocBytesPerFrame: heap ? Math.max(0, heap.mean - probeBytes / probeFrames) : null,
            labels,
            series: config.keepFrames
                ? { cpu: Array.from(run.cpu), gpu: Array.from(run.gpu), calls: Array.from(run.calls) }
                : undefined,
        });
        runtime.log(`run ${r + 1}/${config.runs}: gpu p50 ${runs[r].gpu ? runs[r].gpu.p50.toFixed(2) : 'n/a'} ms, cpu p50 ${runs[r].cpu.p50.toFixed(2)} ms`);
    }

    if (config.heapProfile) {
        await runtime.post('/__mark?name=heap-stop');
    }

    const shots = [];
    if (config.shots > 0) {
        game.setReplayTime(config.from);
        clearEffects();
        runtime.reseed();
        const wanted = new Set();
        for (let k = 0; k < config.shots; k++) {
            wanted.add(config.shots === 1 ? 0 : Math.round((k * (frames - 1)) / (config.shots - 1)));
        }
        const canvas = document.getElementById('game');
        for (let i = 0; i < frames; i++) {
            let dataUrl = null;
            await runtime.step(() => {
                // Same task as the render: the drawing buffer is still intact.
                if (wanted.has(i)) {
                    dataUrl = canvas.toDataURL('image/png');
                }
            });
            if (dataUrl !== null) {
                const name = `frame-${String(i).padStart(4, '0')}.png`;
                await runtime.post(`/__shot?name=${name}`, dataUrl);
                shots.push({ frame: i, name, distance: director.car.distance, speedKph: Math.abs(director.car.vForward) * 3.6 });
            }
        }
        runtime.assertHealthy('in the shot pass');
    }

    return {
        meta: {
            ...runtime.environment(),
            readyMs,
            probeBytesPerFrame: probeBytes / probeFrames,
            betweenRuns: {
                seededRandom: Number.isInteger(config.seed) && config.seed !== 0,
                skidMarksCleared: typeof game.skidMarks?.clear === 'function',
                particlesCleared: typeof game.particles?.clear === 'function',
            },
        },
        segment,
        labels: timer.labelNames.slice(),
        runs,
        shots,
        timerCounters: { ...timer.counters },
    };
}

// ---------------------------------------------------------------- Node side: report

/**
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
    const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
    if (sorted.length === 0) {
        return NaN;
    }
    const middle = sorted.length >> 1;

    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Cross-run summary: the median over runs of each run's statistic, and the
 * run-to-run spread ((max − min) / median), the repeatability of the setup.
 *
 * @param {object} report
 * @returns {{rows: {key: string, label: string, values: number[], median: number, spread: number}[]}}
 */
export function summarise(report) {
    const rows = [];
    const add = (key, label, pick) => {
        const values = report.runs.map((run) => {
            try {
                const value = pick(run);
                return Number.isFinite(value) ? value : NaN;
            } catch {
                return NaN;
            }
        });
        const mid = median(values);
        const finite = values.filter(Number.isFinite);
        const spread = finite.length > 1 && mid !== 0 ? (Math.max(...finite) - Math.min(...finite)) / Math.abs(mid) : 0;
        if (finite.length > 0) {
            rows.push({ key, label, values, median: mid, spread });
        }
    };
    add('gpu.p50', 'GPU frame p50 (ms)', (run) => run.gpu.p50);
    add('gpu.p95', 'GPU frame p95 (ms)', (run) => run.gpu.p95);
    add('gpu.mean', 'GPU frame mean (ms)', (run) => run.gpu.mean);
    for (const name of report.labels) {
        add(`label.${name}.gpu`, `  ${name} GPU mean (ms)`, (run) => run.labels[name].gpu.mean);
    }
    add('cpu.p50', 'CPU frame p50 (ms)', (run) => run.cpu.p50);
    add('cpu.p95', 'CPU frame p95 (ms)', (run) => run.cpu.p95);
    for (const name of report.labels) {
        add(`label.${name}.cpu`, `  ${name} CPU mean (ms)`, (run) => run.labels[name].cpu.mean);
    }
    add('interval.mean', 'presented interval mean (ms)', (run) => run.interval.mean);
    add('calls.mean', 'draw calls / frame', (run) => run.calls.mean);
    add('triangles.mean', 'triangles / frame', (run) => run.triangles.mean);
    add('alloc', 'JS alloc ≈ B/frame (lower bound)', (run) => run.allocBytesPerFrame);

    return { rows };
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatNumber(value) {
    if (!Number.isFinite(value)) {
        return 'n/a';
    }
    if (Math.abs(value) >= 10000) {
        return Math.round(value).toLocaleString('en-US');
    }
    return value.toFixed(Math.abs(value) >= 100 ? 0 : 2);
}

/**
 * @param {object} report
 * @param {object|null} baseline
 * @returns {string}
 */
export function formatTable(report, baseline = null) {
    const summary = summarise(report);
    const previous = baseline ? new Map(summarise(baseline).rows.map((row) => [row.key, row.median])) : null;
    const runs = report.runs.length;
    const head = ['metric'.padEnd(34), ...Array.from({ length: runs }, (_, i) => `run${i + 1}`.padStart(10)), 'median'.padStart(10), 'spread'.padStart(8)];
    if (previous) {
        head.push('baseline'.padStart(10), 'delta'.padStart(8));
    }
    const lines = [head.join('')];
    for (const row of summary.rows) {
        const cells = [row.label.padEnd(34).slice(0, 34), ...row.values.map((value) => formatNumber(value).padStart(10)), formatNumber(row.median).padStart(10), `${(row.spread * 100).toFixed(1)}%`.padStart(8)];
        if (previous) {
            const before = previous.get(row.key);
            cells.push(formatNumber(before).padStart(10));
            cells.push(Number.isFinite(before) && before !== 0 ? `${(((row.median - before) / Math.abs(before)) * 100).toFixed(1)}%`.padStart(8) : ''.padStart(8));
        }
        lines.push(cells.join(''));
    }

    return lines.join('\n');
}

/** Capture settings that must match for two reports to be comparable. */
const COMPARABLE_OPTIONS = ['track', 'from', 'seconds', 'fps', 'preset', 'camera', 'weather', 'fov', 'visualsV2', 'gpuMode', 'width', 'height', 'dpr', 'seed'];

/**
 * The --fail-over decision. Fails closed: a metric missing from either
 * report, a zero baseline or a baseline captured with different settings is
 * a failure, never a pass (a NaN comparison would otherwise pass silently).
 *
 * @param {object} report
 * @param {object} baseline
 * @param {number} failOverPct
 * @returns {{ok: boolean, key: string, growth: number, reason: string}}
 */
export function perfGate(report, baseline, failOverPct) {
    const key = report.meta?.timerQuery && baseline.meta?.timerQuery ? 'gpu.p50' : 'cpu.p50';
    const mismatched = [];
    const now = report.meta?.options ?? {};
    const then = baseline.meta?.options ?? {};
    for (const name of COMPARABLE_OPTIONS) {
        // Fields an older report did not record cannot be checked; any recorded difference fails.
        if (name in now && name in then && JSON.stringify(now[name]) !== JSON.stringify(then[name])) {
            mismatched.push(`${name} ${JSON.stringify(then[name])} → ${JSON.stringify(now[name])}`);
        }
    }
    if (mismatched.length > 0) {
        return { ok: false, key, growth: NaN, reason: `the baseline was captured with different settings: ${mismatched.join(', ')}` };
    }
    const current = (report.summary ?? summarise(report)).rows.find((row) => row.key === key)?.median;
    const previous = summarise(baseline).rows.find((row) => row.key === key)?.median;
    const growth = ((current - previous) / previous) * 100;
    if (!Number.isFinite(growth) || !(previous > 0) || !(current > 0)) {
        return { ok: false, key, growth: NaN, reason: `${key} is missing or zero (report ${current}, baseline ${previous}): nothing to compare` };
    }
    if (growth > failOverPct) {
        return { ok: false, key, growth, reason: `${key} grew ${growth.toFixed(1)}% (> ${failOverPct}%)` };
    }

    return { ok: true, key, growth, reason: `${key} ${growth >= 0 ? '+' : ''}${growth.toFixed(1)}% (limit +${failOverPct}%)` };
}

/**
 * @returns {{commit: string|null, dirtyFiles: number|null}}
 */
function gitState() {
    const rev = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });

    return {
        commit: rev.status === 0 ? rev.stdout.trim() : null,
        dirtyFiles: status.status === 0 ? status.stdout.split('\n').filter(Boolean).length : null,
    };
}

async function main() {
    const options = parseArgs(process.argv.slice(2), {
        track: 'monza',
        from: 0,
        seconds: 8,
        fps: 60,
        warmup: 90,
        runs: 3,
        preset: 'high',
        size: '',
        dpr: 0,
        camera: 'onboard',
        weather: 'dry',
        fov: 0,
        visualsV2: false,
        gpu: 'hw',
        shots: 3,
        frames: false,
        out: '',
        label: '',
        compare: '',
        failOver: 0,
        seed: 1,
        allowErrors: false,
        timeout: 900,
        headful: false,
        noCache: false,
        heapProfile: false,
    });
    if (options.failOver > 0 && !options.compare) {
        throw new Error('--fail-over needs --compare=<baseline report.json>');
    }
    if (!Number.isInteger(options.seed) || options.seed < 0) {
        throw new Error('--seed expects a non-negative integer');
    }
    const phone = options.preset === 'phone';
    const [width, height] = (options.size || (phone ? '844x390' : '1920x1080')).split('x').map(Number);
    const dpr = options.dpr || (phone ? 1.5 : 1);
    if (!(width > 0 && height > 0)) {
        throw new Error('--size expects WIDTHxHEIGHT');
    }
    if (!['onboard', 'chase', 'tv'].includes(options.camera)) {
        throw new Error('--camera is onboard, chase or tv');
    }
    if (!['hw', 'swiftshader'].includes(options.gpu)) {
        throw new Error('--gpu is hw or swiftshader');
    }
    for (const kind of ['game-tracks', 'game-ghosts']) {
        if (!existsSync(join(PUBLIC_DIR, kind, `${options.track}.json`))) {
            throw new Error(`public/${kind}/${options.track}.json is missing`);
        }
    }
    const preset = resolvePreset(options.preset);
    const label = options.label || `${options.track}-${options.preset}-${options.camera}${options.weather === 'wet' ? '-wet' : ''}`;
    const out = options.out || join(tmpdir(), 'padok-perf', `${label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    mkdirSync(out, { recursive: true });

    const config = {
        track: options.track,
        from: options.from,
        seconds: options.seconds,
        fps: options.fps,
        warmup: options.warmup,
        runs: Math.max(1, Math.round(options.runs)),
        preset: options.preset,
        quality: preset.quality,
        lowPower: preset.lowPower,
        camera: options.camera,
        weather: options.weather === 'wet' ? 'wet' : 'dry',
        fov: options.fov > 0 ? options.fov : null,
        visualsV2: options.visualsV2 === true,
        shots: Math.max(0, Math.round(options.shots)),
        keepFrames: options.frames === true,
        heapProfile: options.heapProfile === true,
        seed: options.seed,
        allowErrors: options.allowErrors === true,
    };
    // Read before the run: a bad path should not cost a capture.
    const baseline = options.compare ? JSON.parse(readFileSync(options.compare, 'utf8')) : null;
    let heap = null;
    const report = await runHarness({
        entrySource: harnessEntrySource(perfScenario),
        config,
        gpu: options.gpu,
        width,
        height,
        dpr,
        headful: options.headful === true,
        timeoutSec: options.timeout,
        useCache: options.noCache !== true,
        heapProfile: options.heapProfile === true ? (profile, outDir) => {
            heap = { profile, outDir };
        } : null,
        onShot: (name, png) => writeFileSync(join(out, name), png),
    });
    if (report.failed) {
        writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
        throw new Error(`the page failed: ${report.error}\n${(report.errors ?? []).join('\n')}`);
    }
    report.meta = {
        ...report.meta,
        label,
        date: new Date().toISOString(),
        options: { ...config, gpuMode: options.gpu, width, height, dpr, presetSource: preset.presetSource },
        three: JSON.parse(readFileSync(join(ROOT, 'node_modules', 'three', 'package.json'), 'utf8')).version,
        git: gitState(),
    };
    report.summary = summarise(report);
    if (heap !== null) {
        writeFileSync(join(out, 'allocations.heapprofile'), JSON.stringify(heap.profile));
        report.allocations = summariseHeapProfile(heap.profile, { outDir: heap.outDir, frames: config.runs * report.segment.frames });
    }
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));

    const meta = report.meta;
    const seg = report.segment;
    console.log('');
    console.log(`Padok perf capture · ${label} · ${meta.gpu}`);
    console.log(`  ${options.track} from ${(seg.fromFraction * 100).toFixed(1)}% of the lap: ${Math.round(seg.fromDistance)} → ${Math.round(seg.toDistance)} m, ${Math.round(seg.speedKph[0])}–${Math.round(seg.speedKph[1])} km/h, ${seg.frames} frames at ${options.fps} Hz`);
    console.log(`  drawing buffer ${meta.drawingBuffer.join('×')} (dpr ${meta.devicePixelRatio}), lowPower ${meta.lowPower}, composer ${meta.composer ? meta.composer.join(' → ') : 'off'}, timer queries ${meta.timerQuery ? 'yes' : 'NO'}, isolated ${meta.crossOriginIsolated}`);
    console.log(`  git ${meta.git.commit ?? '?'} (+${meta.git.dirtyFiles ?? '?'} changed files), three ${meta.three}`);
    console.log('');
    console.log(formatTable(report, baseline));
    if (report.allocations) {
        console.log(`\nJS allocation by function (DevTools sampling, garbage included): ${Math.round(report.allocations.totalBytesPerFrame).toLocaleString('en-US')} B/frame`);
        console.log('  (unminified build with heap sampling on: timings of this run are not comparable)');
        for (const site of report.allocations.sites) {
            console.log(`${Math.round(site.bytesPerFrame).toLocaleString('en-US').padStart(10)} B/frame ${(site.share * 100).toFixed(1).padStart(5)}%  ${site.name.padEnd(28).slice(0, 28)} ${site.source}`);
        }
        console.log(`  load ${join(out, 'allocations.heapprofile')} in DevTools → Memory for the call trees`);
    }
    if ((report.errors ?? []).length > 0) {
        console.log(`\n${report.errors.length} page error(s):\n  ${report.errors.slice(0, 5).join('\n  ')}`);
    }
    console.log(`\nreport: ${join(out, 'report.json')}${report.shots.length ? `\nshots:  ${report.shots.map((shot) => join(out, shot.name)).join('\n        ')}` : ''}`);

    if (baseline && options.failOver > 0) {
        const gate = perfGate(report, baseline, options.failOver);
        if (gate.ok) {
            console.log(`\nperf gate passed: ${gate.reason}`);
        } else {
            console.error(`\nperf gate FAILED: ${gate.reason}`);
            process.exitCode = 1;
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
