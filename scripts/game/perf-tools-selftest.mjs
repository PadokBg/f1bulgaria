/**
 * The Node side of the perf tooling (no browser): perf-capture.mjs argument
 * parsing, presets read from Index.vue, Chromium flags, the generated harness
 * entries (valid module syntax, literal imports, page code that references
 * nothing Node-side), cross-run summary and compare table, the fail-closed
 * perf gate, source-map decoding and the allocation-site summary of
 * --heap-profile; calibrate-exposure.mjs key reduction, preset and tunnel
 * darkness fallbacks and the generated exposureKeys.js module.
 *
 *   node scripts/game/perf-tools-selftest.mjs
 *
 * The browser halves run with the tools themselves (they need a GPU):
 *   node scripts/game/perf-capture.mjs --seconds=2 --runs=1
 *   node scripts/game/calibrate-exposure.mjs --tracks=monaco --samples=8
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    calibrationScenario,
    circuitTunnelDarkness,
    exposureKeysSource,
    keysFromSamples,
    presetFallback,
    toLiteral,
} from './calibrate-exposure.mjs';
import {
    ROOT,
    chromiumFlags,
    decodeMappings,
    formatTable,
    harnessEntrySource,
    lookupMapping,
    parseArgs,
    perfGate,
    perfScenario,
    readQualityPresets,
    resolvePreset,
    summarise,
    summariseHeapProfile,
} from './perf-capture.mjs';

/**
 * Names a module declares or imports at its top level. The page-side
 * functions are serialised into the harness entry, where none of them exist.
 *
 * @param {string} source
 * @returns {string[]}
 */
function topLevelNames(source) {
    const names = new Set();
    for (const match of source.matchAll(/^(?:export\s+)?(?:async\s+)?(?:const|let|function)\s+([A-Za-z_$][\w$]*)/gm)) {
        names.add(match[1]);
    }
    for (const match of source.matchAll(/^import\s*\{([^}]*)\}\s*from/gm)) {
        for (const part of match[1].split(',')) {
            const name = part.trim().split(/\s+as\s+/).pop();
            if (name) {
                names.add(name);
            }
        }
    }
    return [...names];
}

/**
 * @param {string} code Serialised page code (import lines excluded)
 * @param {string[]} names
 * @returns {string[]} Names the code uses as bare identifiers (not `.name` or `name:` keys)
 */
function strayReferences(code, names) {
    // Comments may name anything; http:// style strings are not comments.
    const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const declared = new Set([...bare.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
    return names.filter((name) => !declared.has(name)
        && new RegExp(`(?<![.\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])(?!\\s*:(?!:))`).test(bare));
}

/**
 * Base64 VLQ encoder (the test's own, to round-trip the decoder).
 *
 * @param {number[]} values
 * @returns {string}
 */
function encodeVlq(values) {
    const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (const value of values) {
        let rest = value < 0 ? (-value * 2) + 1 : value * 2;
        do {
            let digit = rest % 32;
            rest = Math.floor(rest / 32);
            if (rest > 0) {
                digit += 32;
            }
            out += digits[digit];
        } while (rest > 0);
    }
    return out;
}

let checks = 0;
/**
 * @param {string} name
 * @param {() => void|Promise<void>} run
 */
async function check(name, run) {
    try {
        await run();
    } catch (error) {
        error.message = `${name}: ${error.message}`;
        throw error;
    }
    checks++;
}

const work = mkdtempSync(join(tmpdir(), 'padok-perf-tools-'));
try {
    await check('arguments: typed values, bare flags, unknown options rejected', () => {
        const defaults = { track: 'monza', seconds: 8, frames: false, failOver: 0 };
        assert.deepEqual(parseArgs(['--seconds=2.5', '--frames', '--fail-over=5', '--track=spa'], defaults), { track: 'spa', seconds: 2.5, frames: true, failOver: 5 });
        assert.throws(() => parseArgs(['--secnds=2'], defaults), /Unknown option --secnds/);
        assert.throws(() => parseArgs(['--seconds=fast'], defaults), /expects a number/);
        assert.throws(() => parseArgs(['seconds'], defaults), /Unknown argument/);
    });

    await check('presets come from Index.vue, the HUD\'s own table', () => {
        const { presets, source } = readQualityPresets();
        assert.equal(source, 'Index.vue', 'QUALITY_PRESETS could not be parsed from Index.vue: the fallback copy would be used');
        assert.deepEqual(Object.keys(presets), ['low', 'medium', 'high', 'ultra']);
        assert.equal(presets.ultra.ao, true);
        assert.equal(presets.low.postFx, false);
        assert.equal(resolvePreset('phone').lowPower, true);
        assert.equal(resolvePreset('auto').quality, null);
        assert.equal(resolvePreset('safe').quality.shadows, 'off');
        assert.throws(() => resolvePreset('extreme'), /Unknown preset/);
    });

    await check('Chromium flags: SwiftShader vs the machine GPU; the window is larger than the canvas', () => {
        const base = { width: 1920, height: 1080, dpr: 1.5, headful: false, profile: 'p' };
        const software = chromiumFlags({ ...base, gpu: 'swiftshader' });
        assert.ok(software.includes('--use-angle=swiftshader') && software.includes('--disable-gpu'));
        const hardware = chromiumFlags({ ...base, gpu: 'hw' });
        assert.ok(!hardware.includes('--disable-gpu') && hardware.includes('--enable-gpu'));
        assert.ok(hardware.includes('--force-device-scale-factor=1.5'));
        const size = hardware.find((flag) => flag.startsWith('--window-size=')).slice(14).split(',').map(Number);
        assert.ok(size[0] > 1920 && size[1] > 1080);
        assert.ok(hardware.includes('--headless=new'));
        assert.ok(!chromiumFlags({ ...base, gpu: 'hw', headful: true }).includes('--headless=new'));
    });

    await check('the generated harness entry is a valid module with literal import specifiers', () => {
        const scenario = async (runtime) => runtime.log('hi');
        const source = harnessEntrySource(scenario, ["import * as THREE from 'three';"], '{ THREE }');
        assert.match(source, /from "[^"]+\/resources\/js\/game\/gpuTimer\.js";/);
        assert.match(source, /import\("[^"]+\/resources\/js\/game\/Game\.js"\)/);
        assert.ok(!source.includes('\\'), 'forward slashes only: Vite resolves them on every OS');
        const file = join(work, 'entry.mjs');
        writeFileSync(file, source);
        const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        assert.equal(syntax.status, 0, syntax.stderr);
    });

    await check('the real perf and calibration entries parse and use nothing from their Node modules', () => {
        const entries = [
            ['perf-capture.mjs', harnessEntrySource(perfScenario)],
            ['calibrate-exposure.mjs', harnessEntrySource(calibrationScenario, ["import * as THREE from 'three';"], '{ THREE }')],
        ];
        const perfNames = topLevelNames(readFileSync(join(ROOT, 'scripts', 'game', 'perf-capture.mjs'), 'utf8'));
        for (const [file, source] of entries) {
            const path = join(work, `${file}.entry.mjs`);
            writeFileSync(path, source);
            const syntax = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
            assert.equal(syntax.status, 0, `${file}: ${syntax.stderr}`);
            const names = new Set([...perfNames, ...topLevelNames(readFileSync(join(ROOT, 'scripts', 'game', file), 'utf8'))]);
            // Names the entry itself defines or imports are fine; `main` is the meter's GLSL entry point.
            for (const name of ['createGpuTimer', 'instrumentRenderer', 'passLabel', 'loadGame', 'runtime', 'THREE', 'main']) {
                names.delete(name);
            }
            const code = source.split('\n').filter((line) => !line.startsWith('import ')).join('\n');
            assert.deepEqual(strayReferences(code, [...names]), [], `${file}: serialised page code references Node-side names`);
        }
        // Sensitivity: a Node-side constant inside a page function is caught.
        assert.deepEqual(strayReferences('async (runtime) => runtime.step(PORTAL_ZONE)', ['PORTAL_ZONE', 'step']), ['PORTAL_ZONE']);
    });

    await check('perf gate fails closed: growth, missing metrics, zero baselines and other settings', () => {
        const run = (gpu, cpu) => ({ gpu: { p50: gpu, p95: gpu, mean: gpu }, cpu: { p50: cpu, p95: cpu, mean: cpu }, labels: {} });
        const options = { track: 'monza', from: 0, seconds: 8, fps: 60, preset: 'high', camera: 'onboard', weather: 'dry', fov: null, gpuMode: 'hw', width: 1920, height: 1080, dpr: 1, seed: 1 };
        const report = (gpu, cpu, overrides = {}, timerQuery = true) => ({ labels: [], runs: [run(gpu, cpu)], meta: { timerQuery, options: { ...options, ...overrides } } });
        assert.equal(perfGate(report(10.4, 5), report(10, 5), 5).ok, true);
        const grew = perfGate(report(10.6, 5), report(10, 5), 5);
        assert.equal(grew.ok, false);
        assert.match(grew.reason, /gpu\.p50 grew 6\.0%/);
        // A dead game: GPU p50 collapses; the old gate computed -100 % and passed. Zero is not a measurement.
        assert.equal(perfGate(report(0, 5), report(10, 5), 5).ok, false);
        assert.equal(perfGate(report(10, 5), report(0, 5), 5).ok, false, 'a zero baseline cannot gate');
        const missing = perfGate({ labels: [], runs: [{ cpu: { p50: 5 }, labels: {} }], meta: { timerQuery: true, options } }, report(10, 5), 5);
        assert.equal(missing.ok, false, 'NaN growth fails');
        assert.match(missing.reason, /missing or zero/);
        assert.equal(perfGate(report(10, 5.1, {}, false), report(10, 5), 5).key, 'cpu.p50', 'no timers on one side: CPU p50');
        const other = perfGate(report(10, 5, { preset: 'ultra', width: 1280 }), report(10, 5), 5);
        assert.equal(other.ok, false);
        assert.match(other.reason, /preset "high" → "ultra", width 1920 → 1280/);
        const older = report(10, 5);
        delete older.meta.options.seed;
        assert.equal(perfGate(report(10, 5), older, 5).ok, true, 'a field the baseline never recorded is not a mismatch');
        assert.equal(parseArgs(['--allow-errors'], { allowErrors: false }).allowErrors, true);
        // FEATURE_GAME_VISUALS_V2 changes what renders: flag on never gates against flag off.
        assert.equal(parseArgs(['--visuals-v2'], { visualsV2: false }).visualsV2, true);
        const flagged = perfGate(report(10, 5, { visualsV2: true }), report(10, 5, { visualsV2: false }), 5);
        assert.equal(flagged.ok, false);
        assert.match(flagged.reason, /visualsV2 false → true/);
    });

    await check('cross-run summary: medians, spread and the compare column', () => {
        const run = (gpu, cpu, calls) => ({
            gpu: { p50: gpu, p95: gpu * 1.2, mean: gpu },
            cpu: { p50: cpu, p95: cpu * 1.5, mean: cpu },
            interval: { mean: 16.7 },
            calls: { mean: calls },
            triangles: { mean: 1.2e6 },
            allocBytesPerFrame: 1000,
            labels: { scene: { gpu: { mean: gpu * 0.6 }, cpu: { mean: cpu * 0.5 } } },
        });
        const report = { labels: ['other', 'scene'], runs: [run(10, 5, 140), run(12, 5.5, 141), run(11, 6, 140)] };
        const rows = new Map(summarise(report).rows.map((row) => [row.key, row]));
        assert.equal(rows.get('gpu.p50').median, 11);
        assert.ok(Math.abs(rows.get('gpu.p50').spread - 2 / 11) < 1e-12);
        assert.ok(Math.abs(rows.get('label.scene.gpu').median - 6.6) < 1e-12);
        assert.ok(!rows.has('label.other.gpu'), 'labels without data are left out');
        const baseline = { labels: ['scene'], runs: [run(10, 5, 140)] };
        const table = formatTable(report, baseline);
        assert.match(table.split('\n')[0], /baseline +delta/);
        assert.match(table, /GPU frame p50 \(ms\) +10\.00 +12\.00 +11\.00 +11\.00 +18\.2% +10\.00 +10\.0%/);
    });

    await check('source maps: VLQ decode round-trips and lookup picks the covering segment', () => {
        // Line 0: col 0 → src 0 line 10 col 0; col 12 → src 1 line 3 col 4. Line 1: empty. Line 2: col 5 → src 1 line 40 col 0.
        const mappings = [
            [encodeVlq([0, 0, 10, 0]), encodeVlq([12, 1, -7, 4])].join(','),
            '',
            encodeVlq([5, 0, 37, -4]),
        ].join(';');
        const decoded = decodeMappings(mappings);
        assert.deepEqual(decoded, [[[0, 0, 10, 0], [12, 1, 3, 4]], [], [[5, 1, 40, 0]]]);
        assert.deepEqual(lookupMapping(decoded, 0, 11), [0, 0, 10, 0]);
        assert.deepEqual(lookupMapping(decoded, 0, 500), [12, 1, 3, 4]);
        assert.equal(lookupMapping(decoded, 1, 3), null);
        assert.deepEqual(decodeMappings(encodeVlq([123456, 0, -98765, 70000])), [[[123456, 0, -98765, 70000]]], 'multi-digit values and signs');
    });

    await check('heap profile: allocation per function and frame, mapped to repository sources', () => {
        const outDir = join(work, 'dist');
        mkdirSync(join(outDir, 'assets'), { recursive: true });
        const sources = [join(ROOT, 'resources', 'js', 'game', 'particles.js'), join(ROOT, 'node_modules', 'three', 'build', 'three.module.js')];
        writeFileSync(join(outDir, 'assets', 'Game-x.js.map'), JSON.stringify({
            version: 3,
            sources: sources.map((source) => relative(join(outDir, 'assets'), source).replaceAll('\\', '/')),
            // Source lines are deltas across the whole mapping: 99, then 6724.
            mappings: `${encodeVlq([0, 0, 99, 0])};${encodeVlq([0, 1, 6724 - 99, 0])}`,
        }));
        const node = (functionName, lineNumber, selfSize, children = []) => ({
            callFrame: { functionName, url: 'http://127.0.0.1:1/assets/Game-x.js', lineNumber, columnNumber: 3 },
            selfSize,
            children,
        });
        const profile = {
            head: {
                callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 },
                selfSize: 0,
                children: [node('emit', 0, 6000, [node('getParameters', 1, 3000)]), node('emit', 0, 3000)],
            },
        };
        const summary = summariseHeapProfile(profile, { outDir, frames: 10 });
        assert.equal(summary.totalBytesPerFrame, 1200);
        assert.deepEqual(summary.sites.map((site) => [site.name, site.source, site.bytesPerFrame]), [
            ['emit', 'resources/js/game/particles.js:100', 900],
            ['getParameters', 'node_modules/three/build/three.module.js:6725', 300],
        ]);
        assert.ok(Math.abs(summary.sites[0].share - 0.75) < 1e-12);
    });

    await check('exposure keys: median outside the tunnel, D from inside samples, weak samples dropped', () => {
        const samples = [
            ...[-3, -2.8, -3.2, -3.1, -2.9].map((ev) => ({ profile: 'onboard', ev, weightFrac: 0.6, inTunnel: false })),
            ...[-4.2, -4.4, -4.3].map((ev) => ({ profile: 'onboard', ev, weightFrac: 0.5, inTunnel: true })),
            { profile: 'onboard', ev: 5, weightFrac: 0.01, inTunnel: false },
            { profile: 'onboard', ev: null, weightFrac: 0.8, inTunnel: false },
            ...[-2, -2.2].map((ev) => ({ profile: 'tv', ev, weightFrac: 0.7, inTunnel: false })),
            { profile: 'tv', ev: -3, weightFrac: 0.7, inTunnel: true },
        ];
        const keys = keysFromSamples(samples);
        assert.equal(keys.onboard.key, -3);
        assert.ok(Math.abs(keys.onboard.tunnelDarkness - 1.3) < 1e-12);
        assert.equal(keys.onboard.outside, 5, 'the 1 % sample and the unmetered one are dropped');
        assert.equal(keys.tv.tunnelDarkness, null, 'one inside sample is not enough for D');
        assert.ok(Math.abs(keys.tv.key + 2.1) < 1e-12);
        const fallback = presetFallback([
            { track: 'a', preset: 'day', keys: { onboard: { key: -3 }, tv: { key: -2 } } },
            { track: 'b', preset: 'day', keys: { onboard: { key: -4 }, tv: { key: null } } },
            { track: 'c', preset: 'night', keys: { onboard: { key: -6 } } },
        ]);
        assert.deepEqual(fallback, { day: { onboard: -3.5, tv: -2 }, night: { onboard: -6 } });
    });

    await check('the generated exposureKeys.js imports and looks keys up with fallbacks', async () => {
        assert.equal(toLiteral({ a: 1, 'b-c': null, d: { e: 'x\'y' } }), "{\n    a: 1,\n    'b-c': null,\n    d: {\n        e: 'x\\'y',\n    },\n}");
        const circuits = [
            { track: 'monaco', preset: 'day', keys: keysFromSamples([
                ...[-2.8, -2.9, -2.7].map((ev) => ({ profile: 'onboard', ev, weightFrac: 0.6, inTunnel: false })),
                ...[-4, -4.1, -4.2].map((ev) => ({ profile: 'onboard', ev, weightFrac: 0.6, inTunnel: true })),
                ...[-3, -3.1, -2.9].map((ev) => ({ profile: 'chase', ev, weightFrac: 0.6, inTunnel: false })),
                ...[-4.2, -4.1, -4.3].map((ev) => ({ profile: 'chase', ev, weightFrac: 0.6, inTunnel: true })),
                // TV: no post inside the bore, so no inside samples and no D of its own.
                ...[-2.6, -2.7].map((ev) => ({ profile: 'tv', ev, weightFrac: 0.7, inTunnel: false })),
            ]) },
            { track: 'bahrain', preset: 'night', keys: keysFromSamples([{ profile: 'chase', ev: -6.5, weightFrac: 0.4, inTunnel: false }]) },
        ];
        assert.ok(Math.abs(circuitTunnelDarkness(circuits[0].keys) - 1.25) < 1e-12, 'median of onboard 1.3 and chase 1.2');
        assert.equal(circuitTunnelDarkness(circuits[1].keys), null);
        const file = join(work, 'exposureKeys.mjs');
        writeFileSync(file, exposureKeysSource(circuits, { date: 'test', meter: 'reference', preset: 'high', gpu: 'none' }));
        const module = await import(pathToFileURL(file).href);
        assert.equal(module.EXPOSURE_KEYS_VERSION, 1);
        assert.equal(module.exposureKeyFor('monaco', 'onboard'), -2.8);
        assert.equal(module.EXPOSURE_KEYS.monaco.onboard.tunnelDarkness, 1.3);
        assert.equal(module.exposureKeyFor('spa', 'onboard', 'day'), -2.8, 'a circuit without keys takes its preset median');
        assert.equal(module.exposureKeyFor('vegas', 'chase', 'night'), -6.5);
        assert.equal(module.exposureKeyFor('vegas', 'tv', 'night'), -2.65, 'no night TV key: the day median');
        assert.deepEqual(module.EXPOSURE_TUNNEL_DARKNESS, { monaco: 1.25 });
        assert.equal(module.tunnelDarknessFor('monaco', 'onboard'), 1.3, 'a profile with its own D keeps it');
        assert.equal(module.EXPOSURE_KEYS.monaco.tv.tunnelDarkness, null);
        assert.equal(module.tunnelDarknessFor('monaco', 'tv'), 1.25, 'TV takes the circuit D (scripted mode keys on camera progress)');
        assert.equal(module.tunnelDarknessFor('uncalibrated', 'chase'), 1.25, 'an uncalibrated tunnel takes the median of calibrated ones');
        const bare = join(work, 'exposureKeysBare.mjs');
        writeFileSync(bare, exposureKeysSource([circuits[1]], { date: 'test', meter: 'reference', preset: 'high', gpu: 'none' }));
        const bareModule = await import(pathToFileURL(bare).href);
        assert.equal(bareModule.tunnelDarknessFor('bahrain', 'chase'), 0, 'no tunnel calibrated anywhere: no darkness');
        assert.equal(bareModule.exposureKeyFor('vegas', 'tv', 'night'), 0, 'nothing known: no correction');
    });
} finally {
    rmSync(work, { recursive: true, force: true });
}

console.log(`${checks} perf tooling checks passed.`);
