/**
 * Headless Chromium + SwiftShader for GPU selftests: serves a harness page
 * (three.js, resources/js/game and in-memory modules), runs one browser
 * module, and returns the checks it recorded.
 *
 * The launcher is a copy of cockpit-post-selftest.mjs's (that selftest keeps
 * its own until the post package migrates to this one).
 *
 * Browser side: the harness module imports { record, finish, fail, attach }
 * from '/padok-harness.js', records checks, and calls finish() last. Keep it
 * synchronous: --dump-dom serialises the page at the load event, which module
 * scripts delay only until their synchronous evaluation ends, so a top-level
 * await would report 'pending'.
 *
 *   import { runGpuHarness } from './lib/gpu-harness.mjs';
 *   const passed = await runGpuHarness({ name: 'tunnel light', module: SOURCE, minChecks: 3 });
 *
 * Flags read from process.argv: --no-gpu skips (returns 0), --gpu fails when
 * no browser is found. PADOK_CHROME=path overrides the browser search.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/** The repository root (scripts/game/lib → ../../..). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Mounted folders every harness gets. */
export const DEFAULT_MOUNTS = Object.freeze([
    ['/three/', join(ROOT, 'node_modules', 'three')],
    ['/game/', join(ROOT, 'resources', 'js', 'game')],
]);

const CONTENT_TYPES = Object.freeze({
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.glb': 'model/gltf-binary',
    '.html': 'text/html',
});

/** Browser-side helpers, served as /padok-harness.js. */
export const HARNESS_PRELUDE = `
export const results = { checks: [], errors: [], attachments: {} };
const originalError = console.error;
console.error = (...parts) => {
    results.errors.push(parts.map(String).join(' ').slice(0, 2000));
    originalError(...parts);
};
window.addEventListener('error', (event) => results.errors.push(String(event.error?.stack || event.message)));
window.addEventListener('unhandledrejection', (event) => results.errors.push(String(event.reason?.stack || event.reason)));
export function record(name, ok, detail = '') {
    results.checks.push({ name, ok: Boolean(ok), detail: String(detail) });
}
export function fail(error) {
    results.errors.push(String(error && error.stack || error));
}
/** Small binary payloads (e.g. a Uint8Array image) for the Node side. */
export function attach(name, bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    results.attachments[name] = btoa(binary);
}
export function finish() {
    document.getElementById('result').textContent = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
}
`;

/**
 * @param {{imports?: Record<string, string>}} [options] Extra import-map entries
 * @returns {string}
 */
export function harnessHtml({ imports = {} } = {}) {
    const map = { three: '/three/build/three.module.js', 'three/addons/': '/three/examples/jsm/', ...imports };

    return `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">${JSON.stringify({ imports: map })}</script>
</head><body><pre id="result">pending</pre><script type="module" src="/harness.js"></script></body></html>`;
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
 * Read-only static server: mounted folders plus in-memory files.
 *
 * @param {{mounts?: ReadonlyArray<readonly [string, string]>, memory?: Map<string, [string, string|Buffer]>}} [options]
 * @returns {Promise<import('node:http').Server>}
 */
export function startServer({ mounts = DEFAULT_MOUNTS, memory = new Map() } = {}) {
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        if (memory.has(path)) {
            const [type, body] = memory.get(path);
            response.writeHead(200, { 'content-type': type });
            response.end(body);
            return;
        }
        for (const [prefix, folder] of mounts) {
            if (!path.startsWith(prefix)) {
                continue;
            }
            const file = normalize(join(folder, path.slice(prefix.length)));
            if (!file.startsWith(folder + sep) || !existsSync(file)) {
                break;
            }
            response.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
            response.end(readFileSync(file));
            return;
        }
        response.writeHead(404);
        response.end();
    });

    return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)));
}

/**
 * @param {string} browser
 * @param {string} url
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<string>} The DOM Chromium dumped
 */
export function dumpDom(browser, url, { timeoutMs = 180_000 } = {}) {
    const profile = mkdtempSync(join(tmpdir(), 'padok-gpu-'));
    const child = spawn(browser, [
        '--headless=new',
        '--disable-gpu',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        `--user-data-dir=${profile}`,
        '--dump-dom',
        url,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', (chunk) => {
        output += chunk;
    });

    return new Promise((done, failed) => {
        const timer = setTimeout(() => {
            child.kill();
            failed(new Error(`headless Chromium timed out after ${Math.round(timeoutMs / 1000)} s`));
        }, timeoutMs);
        child.on('error', failed);
        child.on('close', () => {
            clearTimeout(timer);
            rmSync(profile, { recursive: true, force: true });
            done(output);
        });
    });
}

/**
 * Serves `module` as /harness.js, runs it once and prints every check.
 * Throws (assert) on a failed check, a logged browser error, a module that
 * never reported, or fewer than minChecks checks.
 *
 * @param {{
 *   name: string,
 *   module: string,
 *   minChecks?: number,
 *   memory?: Map<string, [string, string|Buffer]>,
 *   mounts?: ReadonlyArray<readonly [string, string]>,
 *   imports?: Record<string, string>,
 *   args?: ReadonlyArray<string>,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<{passed: number, skipped: boolean, attachments: Record<string, Buffer>}>}
 */
export async function runGpuHarness({
    name,
    module,
    minChecks = 1,
    memory = new Map(),
    mounts = DEFAULT_MOUNTS,
    imports = {},
    args = process.argv.slice(2),
    timeoutMs,
}) {
    if (args.includes('--no-gpu')) {
        console.log(`${name}: GPU checks skipped (--no-gpu).`);
        return { passed: 0, skipped: true, attachments: {} };
    }
    const browser = findChromium();
    if (!browser) {
        assert.ok(!args.includes('--gpu'), 'no Chromium found for --gpu (set PADOK_CHROME)');
        console.log(`${name}: GPU checks skipped, no Chromium found (set PADOK_CHROME).`);
        return { passed: 0, skipped: true, attachments: {} };
    }
    const files = new Map(memory);
    files.set('/harness.html', ['text/html', harnessHtml({ imports })]);
    files.set('/harness.js', ['text/javascript', module]);
    files.set('/padok-harness.js', ['text/javascript', HARNESS_PRELUDE]);
    const server = await startServer({ mounts, memory: files });
    try {
        const { port } = server.address();
        const dom = await dumpDom(browser, `http://127.0.0.1:${port}/harness.html`, { timeoutMs });
        const match = /<pre id="result">([^<]*)<\/pre>/.exec(dom);
        assert.ok(match && match[1] !== 'pending', `${name}: the GPU harness did not report (module failed to load, or awaited?)`);
        const results = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        let passed = 0;
        for (const check of results.checks) {
            if (check.ok) {
                passed++;
                console.log(`✓ gpu: ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
            } else {
                console.error(`✗ gpu: ${check.name} ${check.detail}`);
            }
        }
        for (const error of results.errors) {
            console.error(`GPU error: ${error}`);
        }
        assert.equal(results.errors.length, 0, `${name}: the GPU harness logged errors`);
        assert.ok(results.checks.length >= minChecks, `${name}: only ${results.checks.length} GPU checks ran (expected ≥ ${minChecks})`);
        assert.equal(passed, results.checks.length, `${name}: GPU checks failed`);
        const attachments = {};
        for (const [key, value] of Object.entries(results.attachments ?? {})) {
            attachments[key] = Buffer.from(value, 'base64');
        }

        return { passed, skipped: false, attachments };
    } finally {
        server.close();
    }
}

/**
 * Minimal RGBA8 PNG encoder, for scratch evidence images.
 *
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|Uint8ClampedArray} rgba  Top row first
 * @returns {Buffer}
 */
export function encodePng(width, height, rgba) {
    const table = new Int32Array(256).map((_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        return c;
    });
    const crc = (bytes) => {
        let c = -1;
        for (const byte of bytes) {
            c = table[(c ^ byte) & 255] ^ (c >>> 8);
        }
        return (c ^ -1) >>> 0;
    };
    const chunk = (type, body) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(body.length, 0);
        head.write(type, 4, 'ascii');
        const tail = Buffer.alloc(4);
        tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), body])), 0);
        return Buffer.concat([head, body, tail]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
        Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
    }

    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
