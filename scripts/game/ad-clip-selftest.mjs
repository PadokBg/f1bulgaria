/**
 * Selftest of the ad-clip tool (step 7 W4.14, scripts/game/ad-clip.mjs).
 *
 *   node scripts/game/ad-clip-selftest.mjs          CPU only (test:game): no browser, no build, no child process
 *   node scripts/game/ad-clip-selftest.mjs --gpu    the CPU checks, then the GPU part (test:game:gpu, the strong PC)
 *
 * CPU: argument parsing and refusals, the three sizes, the frame schedule (N = 60 × seconds, frame k at k/60 s
 * exactly), frame names as ffmpeg's frame-%05d.png expands them, the exact ffmpeg line and frames.json; the real
 * page scenario run on a fake page in Node (framing or NOT SUPPORTED, the pre-roll, network settling, one PNG per
 * frame, refusals of a bad capture: the procedural car, an empty or flat frame, a wrong size, a missing or extra
 * PNG, a drifting clock); the PNG decoding behind the empty-frame check; the generated harness entry parses and its
 * page code references nothing Node-side; the tool imports no npm package and starts no process; the GPU part's
 * comparison on made-up pictures and a dry run of its own code (identityRuns) on fake pages.
 * GPU: 60 Ultra frames at 9:16 (Monza from the line, chase) rendered twice, each in a fresh browser on the same
 * build, seed, warm-up and segment: every frame the same picture (PICTURE_TOLERANCE) at exactly the same place of
 * the replay, no empty frame (renderClip refuses one), the Padok P26 on screen. Then the 2 s sample (120 frames) in a
 * third fresh browser, whose first 60 frames must equal the first run's the same way; its SHA-1 list is printed.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants as zlibConstants, deflateSync } from 'node:zlib';

import { CAPTURE_FORMATS } from '../../resources/js/game/creativeCapture.js';
import {
    CLIP_PRESETS,
    FORMATS,
    FRAME_NAME_RE,
    adClipScenario,
    assertTrackAssets,
    decodePng,
    ffmpegLine,
    frameName,
    frameSchedule,
    isFlatPng,
    pngSize,
    renderClip,
    resolveClipOptions,
} from './ad-clip.mjs';
import { ROOT, findChromium, harnessEntrySource, readQualityPresets } from './perf-capture.mjs';

for (const arg of process.argv.slice(2)) {
    if (!['--gpu', '--no-gpu'].includes(arg)) {
        throw new Error(`unknown argument ${arg} (--gpu or --no-gpu)`);
    }
}
const GPU = process.argv.includes('--gpu') && !process.argv.includes('--no-gpu');

/**
 * How far two frames may differ and still be one picture: the largest step of any channel, of 255, and the share of the
 * pixels that differ at all. Since Chrome 159 two equal runs on the strong PC do not repeat every frame to the last bit
 * (22.12.2026, W4's suite and W5's alike), so equal bytes are too much to ask. Nothing that moves or is painted
 * otherwise stays inside both limits.
 */
const PICTURE_TOLERANCE = Object.freeze({ step: 2, share: 0.001 });

/**
 * Names a module declares or imports at its top level (as perf-tools-selftest.mjs): the page-side functions are
 * serialised into the harness entry, where none of them exist.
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
    const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const declared = new Set([...bare.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
    return names.filter((name) => !declared.has(name)
        && new RegExp(`(?<![.\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])(?!\\s*:(?!:))`).test(bare));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let bit = 0; bit < 8; bit++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
});

/** @param {Buffer} bytes */
function crc32(bytes) {
    let c = 0xffffffff;
    for (const byte of bytes) {
        c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {Buffer} raw Filter byte + row bytes, per row
 * @param {number} width
 * @param {number} height
 * @param {number} channels 3 (RGB) or 4 (RGBA)
 * @returns {Buffer} A real PNG
 */
function pngFile(raw, width, height, channels) {
    const chunk = (type, data) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(data.length, 0);
        head.write(type, 4, 'latin1');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
        return Buffer.concat([head, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(raw, { level: 1, strategy: zlibConstants.Z_RLE })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/**
 * The PNG spec's Paeth predictor, written out here independently of ad-clip.mjs's decoder.
 */
function paeth(left, up, upLeft) {
    const estimate = left + up - upLeft;
    const [toLeft, toUp, toUpLeft] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - upLeft)];
    return toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
}

/**
 * A PNG of the given rows, row r filtered with filterOf(r): 0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth (Chrome's
 * encoder picks per row, so the decoder meets all five).
 *
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {Buffer[]} rows
 * @param {(row: number) => number} [filterOf]
 * @returns {Buffer}
 */
function encodePng(width, height, channels, rows, filterOf = () => 0) {
    const stride = width * channels;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let r = 0; r < height; r++) {
        const filter = filterOf(r);
        const row = rows[r];
        const above = r > 0 ? rows[r - 1] : Buffer.alloc(stride);
        raw[r * (stride + 1)] = filter;
        for (let i = 0; i < stride; i++) {
            const left = i >= channels ? row[i - channels] : 0;
            const upLeft = i >= channels ? above[i - channels] : 0;
            const predictor = [0, left, above[i], (left + above[i]) >> 1, paeth(left, above[i], upLeft)][filter];
            raw[r * (stride + 1) + 1 + i] = (row[i] - predictor) & 0xff;
        }
    }
    return pngFile(raw, width, height, channels);
}

const pngCache = new Map();
/**
 * A real RGB PNG of the fake canvas: rows alternate between two shades, or one flat shade (an empty frame).
 *
 * @param {number} width
 * @param {number} height
 * @param {number} shade 0..255
 * @param {boolean} [flat]
 * @param {number} [specks] So many pixels are 2 of 255 off in their first channel
 * @returns {Buffer}
 */
function fakePng(width, height, shade, flat = false, specks = 0) {
    const key = `${width}x${height}:${shade}:${flat}:${specks}`;
    if (!pngCache.has(key)) {
        const stride = 1 + width * 3;
        const raw = Buffer.alloc(stride * height);
        for (let row = 0; row < height; row++) {
            raw.fill(flat ? shade : (shade + (row & 1) * 16) & 0xff, row * stride + 1, (row + 1) * stride);
        }
        for (let speck = 0; speck < specks; speck++) {
            const at = (speck % height) * stride + 1 + 3 * Math.floor(speck / height);
            raw[at] += raw[at] < 128 ? 2 : -2;
        }
        pngCache.set(key, pngFile(raw, width, height, 3));
    }
    return pngCache.get(key);
}

const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');

/**
 * A fake page in Node around the REAL adClipScenario: perf-capture's runtime contract (startGame, step, reseed,
 * post, state.counts, virtualNow, environment, assertHealthy, realNow, log) with a fake game, director and canvas.
 * Each captured frame's PNG is a real PNG of the asked size whose shade follows the frame.
 *
 * @param {{framingApi?: boolean, perFrame?: number, emptyAt?: number, flatAt?: number, oddFrame?: number, speckFrame?: number, wrongSizeAt?: number,
 *          skipShotAt?: number, extraShot?: boolean, repeatShotAt?: number, clockStepMs?: number|null,
 *          settle?: {quietMs: number, maxMs: number}|null, carFallback?: string|null, carReported?: boolean, onStart?: () => void}} [options]
 */
function fakePage({ framingApi = true, perFrame = 1 / 4000, emptyAt = -1, flatAt = -1, oddFrame = -1, speckFrame = -1, wrongSizeAt = -1, skipShotAt = -1, extraShot = false, repeatShotAt = -1, clockStepMs = null, settle = null, carFallback = null, carReported = true, onStart = () => {} } = {}) {
    const record = { seeks: [], framings: [], steps: 0, reseeds: 0, config: null, entrySource: '', size: null, scenarioConfig: null };
    const harness = async ({ entrySource, config, width, height, dpr, onShot }) => {
        record.config = config;
        record.entrySource = entrySource;
        record.size = [width, height, dpr];
        // Real settling only where a test asks for it: the 1.5 s quiet window would make every fake render slow.
        const scenarioConfig = { ...config, settleQuietMs: settle?.quietMs ?? 0, settleMaxMs: settle?.maxMs ?? 0 };
        record.scenarioConfig = scenarioConfig;
        let clock = 5000.25;
        let progress = 0;
        const director = {
            active: true,
            car: { distance: 0, vForward: 80 },
            shot: { type: 'chase', fov: 52.5 },
            cutSerial: 0,
            progress: () => progress,
            cameraMode: () => config.camera,
        };
        const game = {
            tvDirector: director,
            setReplayTime(fraction) {
                record.seeks.push(fraction);
                progress = fraction;
                director.cutSerial++;
            },
            ...(framingApi ? { setCaptureFraming: (mode) => record.framings.push(mode) } : {}),
            ...(carReported ? { carModelFallback: carFallback, carTemplate: carFallback === null ? { scene: {} } : null } : {}),
        };
        const counts = { calls: 0 };
        const captured = () => record.steps - config.warmup - 2;
        const canvas = {
            toDataURL(type) {
                assert.equal(type, 'image/png');
                const k = captured();
                const shade = (k * 37 + (k === oddFrame ? 1 : 0)) & 0xff;
                const png = k === wrongSizeAt ? fakePng(width / 2, height / 2, 7) : fakePng(width, height, shade, k === flatAt, k === speckFrame ? 2000 : 0);
                return `data:image/png;base64,${png.toString('base64')}`;
            },
        };
        const runtime = {
            state: { counts },
            realNow: () => performance.now(),
            log: () => {},
            reseed: () => {
                record.reseeds++;
            },
            assertHealthy: () => {},
            startGame: async () => {
                onStart();
                return { game, readyMs: 12 };
            },
            environment: () => ({ gpu: 'fake renderer', userAgent: 'node', drawingBuffer: [width, height], devicePixelRatio: dpr, composer: ['fake'] }),
            async step(sample) {
                clock += clockStepMs ?? 1000 / config.fps;
                progress = (progress + perFrame) % 1;
                director.car.distance = progress * 5793;
                record.steps++;
                counts.calls = emptyAt >= 0 && captured() === emptyAt ? 0 : 120;
                sample?.(clock, 0, record.steps);
            },
            async post(path, body) {
                const match = /^\/__shot\?name=(frame-\d+\.png)$/.exec(path);
                assert.ok(match, `unexpected post ${path}`);
                const k = Number(match[1].slice(6, -4));
                if (k === skipShotAt) {
                    return;
                }
                const png = Buffer.from(body.replace(/^data:image\/png;base64,/, ''), 'base64');
                onShot(match[1], png);
                if (k === repeatShotAt) {
                    onShot(match[1], png);
                }
                if (extraShot && k === config.frameCount - 1) {
                    onShot(frameName(config.frameCount), png);
                }
            },
            get virtualNow() {
                return clock;
            },
        };
        globalThis.document = { getElementById: (id) => (id === 'game' ? canvas : null) };
        try {
            const report = await adClipScenario(runtime, scenarioConfig);
            report.errors = [];
            return report;
        } catch (error) {
            return { failed: true, error: String(error?.message ?? error), errors: [] };
        } finally {
            delete globalThis.document;
        }
    };
    return { harness, record };
}

/**
 * How far two PNGs differ as pictures.
 *
 * @param {Buffer} a
 * @param {Buffer} b
 * @returns {{step: number, pixels: number, total: number}|null} The largest step of any channel, the pixels that differ
 *          at all, the picture's pixels; null: not two readable PNGs of one size and kind
 */
function pictureDifference(a, b) {
    const [one, other] = [decodePng(a), decodePng(b)];
    if (one === null || other === null || ['width', 'height', 'channels'].some((key) => one[key] !== other[key])) {
        return null;
    }
    let step = 0;
    let pixels = 0;
    for (const [r, row] of one.rows.entries()) {
        const twin = other.rows[r];
        if (row.equals(twin)) {
            continue;
        }
        for (let i = 0; i < row.length; i += one.channels) {
            let own = 0;
            for (let c = i; c < i + one.channels; c++) {
                own = Math.max(own, Math.abs(row[c] - twin[c]));
            }
            step = Math.max(step, own);
            pixels += own > 0 ? 1 : 0;
        }
    }

    return { step, pixels, total: one.width * one.height };
}

/**
 * @param {ReturnType<typeof pictureDifference>} difference
 * @returns {boolean}
 */
function samePicture(difference) {
    return difference !== null && difference.step <= PICTURE_TOLERANCE.step && difference.pixels <= PICTURE_TOLERANCE.share * difference.total;
}

const describeDifference = (difference) => (difference === null ? 'not comparable' : `${difference.step} of 255 in ${difference.pixels} of ${difference.total} pixels`);

/**
 * Frame-by-frame comparison of two renders over their first `count` frames: frame k of one with frame k of the other,
 * as pictures, and the replay state exactly. Only frames whose bytes differ are read back and decoded.
 *
 * @param {{out: string, frames: object[]}} a
 * @param {{out: string, frames: object[]}} b
 * @param {number} count
 * @returns {{equal: boolean, first: number, firstBy: object|null, differing: number, near: number, most: object, stateFirst: number}}
 *          first and stateFirst: -1 when none; near: frames that are the same picture in other bytes, and the most they differ
 */
function compareRuns(a, b, count) {
    const result = { equal: true, first: -1, firstBy: null, differing: 0, near: 0, most: { step: 0, pixels: 0, total: 0 }, stateFirst: -1 };
    for (let k = 0; k < count; k++) {
        const [one, other] = [a.frames[k], b.frames[k]];
        const both = one !== undefined && other !== undefined;
        if (result.stateFirst < 0 && !(both && one.progress === other.progress && one.distanceM === other.distanceM)) {
            result.stateFirst = k;
        }
        if (both && one.sha1 === other.sha1) {
            continue;
        }
        const difference = both ? pictureDifference(readFileSync(join(a.out, one.file)), readFileSync(join(b.out, other.file))) : null;
        if (samePicture(difference)) {
            result.near++;
            result.most = { ...difference, step: Math.max(result.most.step, difference.step), pixels: Math.max(result.most.pixels, difference.pixels) };
            continue;
        }
        result.differing++;
        if (result.first < 0) {
            Object.assign(result, { first: k, firstBy: difference });
        }
    }
    result.equal = result.first < 0 && result.stateFirst < 0;

    return result;
}

/**
 * @returns {string} The comparison in one line, safe for identical runs too
 */
function describeComparison({ first, firstBy, differing, near, most, stateFirst }, a, b, count) {
    const state = stateFirst < 0 ? 'is equal in every compared frame' : `differs first at frame ${stateFirst}`;
    if (first < 0) {
        const pictures = near === 0
            ? `${count}/${count} frames byte-identical (first difference: none)`
            : `${count}/${count} frames the same picture, ${near} of them in other bytes (at most ${describeDifference(most)})`;

        return stateFirst < 0 ? pictures : `${pictures}; the replay state ${state}`;
    }

    return `${differing} of ${count} frames differ, the first at frame ${first} (${a.frames[first]?.sha1 ?? 'missing'} vs ${b.frames[first]?.sha1 ?? 'missing'}: ${describeDifference(firstBy)}); the replay state ${state}${stateFirst < 0 ? ' (the pixels alone differ)' : ''}`;
}

/**
 * The GPU part: A and B (1 s each) and the 2 s sample C, each from a fresh page, all Monza from the line, chase,
 * 9:16, Ultra, seed 1, 120 warm-up frames. Problems are collected per check, and the lines are built before any is
 * asserted, so a difference in B still shows what C did.
 *
 * @param {(seconds: number, dir: string) => Promise<{frames: object[], listing: object, framing: object, ffmpeg: string}>} render
 * @returns {Promise<{ab: object, ac: object, lines: string[], problems: {a: string[], b: string[], c: string[]}}>}
 */
async function identityRuns(render) {
    const runA = await render(1, 'a');
    const runB = await render(1, 'b');
    const runC = await render(2, 'c');
    const ab = compareRuns(runA, runB, 60);
    const ac = compareRuns(runA, runC, 60);
    const meta = runA.listing;
    const distinct = new Set(runA.frames.map((frame) => frame.sha1)).size;
    const list = runC.frames.map((frame) => frame.sha1);
    const settled = [runA, runB, runC].map((run) => `${run.listing.settled?.afterLoad}/${run.listing.settled?.beforeFrames}`).join(' ');
    const cars = [runA, runB, runC].map((run) => run.listing.car?.p26);
    const lines = [
        `renderer: ${meta.renderer}; ${(/Chrome\/[\d.]+/.exec(meta.userAgent ?? '') ?? ['Chrome ?'])[0]}; node ${process.version}`,
        `A: ${runA.frames.length} frames ${meta.width}×${meta.height} ${meta.preset} (${meta.presetSource}), framing ${runA.framing?.asked} ${runA.framing?.result}, ${distinct} distinct; car ${cars.every((p26) => p26 === true) ? 'P26' : JSON.stringify(cars)}${meta.carModels?.length ? ` ${meta.carModels.join(' ')}` : ''}; network quiet (A B C) ${settled}`,
        `B vs A: ${describeComparison(ab, runA, runB, 60)}`,
        `C vs A, frames 0–59: ${describeComparison(ac, runA, runC, 60)}`,
        `C: ${runC.frames.length} frames, ${new Set(list).size} distinct, list SHA-1 ${sha1(list.join('\n'))}`,
        `ffmpeg (C): ${runC.ffmpeg}`,
        'C frame SHA-1s (first 8 hex), frames 0–119:',
    ];
    for (let k = 0; k < list.length; k += 12) {
        lines.push(`  ${String(k).padStart(3, '0')} ${list.slice(k, k + 12).map((hex) => hex.slice(0, 8)).join(' ')}`);
    }
    const problems = { a: [], b: [], c: [] };
    if (runA.frames.length !== 60 || runB.frames.length !== 60) {
        problems.a.push(`A and B wrote ${runA.frames.length} and ${runB.frames.length} frames, not 60`);
    }
    if ([meta.preset, meta.presetSource, meta.width, meta.height].join() !== 'ultra,Index.vue,1080,1920') {
        problems.a.push(`A is ${meta.preset} (${meta.presetSource}) ${meta.width}×${meta.height}, not Ultra (Index.vue) 1080×1920`);
    }
    if (distinct < 2) {
        problems.a.push('all 60 frames of A are one image: the clock or the replay did not advance');
    }
    if (!cars.every((p26) => p26 === true)) {
        problems.a.push(`the car is not confirmed as the Padok P26 in every run: ${JSON.stringify(cars)}`);
    }
    if (!ab.equal) {
        problems.b.push(describeComparison(ab, runA, runB, 60));
    }
    if (runC.frames.length !== 120) {
        problems.c.push(`C wrote ${runC.frames.length} frames, not 120`);
    }
    if (!ac.equal) {
        problems.c.push(describeComparison(ac, runA, runC, 60));
    }

    return { ab, ac, lines, problems };
}

let checks = 0;
// With --gpu the CPU checks are counted on one line: the lab keeps a 4,000-character tail, and the test:game run
// lists them one by one.
let listChecks = !GPU;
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
    if (listChecks) {
        console.log(`  ok  ${name}`);
    }
}

const refuses = (argv, pattern) => assert.throws(() => resolveClipOptions(argv), pattern, `accepted: ${argv.join(' ')}`);
const quiet = () => {};
const work = mkdtempSync(join(tmpdir(), 'padok-ad-clip-selftest-'));
let gpuChecks = 0;
try {
    console.log('ad-clip selftest (CPU)');
    await check('defaults: Monza from the line, 6 s = 360 frames at 9:16, Ultra, chase, seed 1, 120 warm-up frames', () => {
        const options = resolveClipOptions([]);
        assert.deepEqual(
            [options.track, options.from, options.seconds, options.frameCount, options.format, options.preset, options.camera, options.seed, options.warmup, options.weather, options.visualsV2, options.gpu, options.label],
            ['monza', 0, 6, 360, '9:16', 'ultra', 'chase', 1, 120, 'dry', false, 'hw', 'monza-chase-9x16'],
        );
        const custom = resolveClipOptions(['--track=spa', '--from=0.25', '--seconds=2.5', '--format=16:9', '--camera=tv', '--seed=7', '--warmup=0', '--label=spa-ad.v1', '--out=C:/clips/spa', '--visuals-v2', '--weather=wet']);
        assert.deepEqual(
            [custom.track, custom.from, custom.frameCount, custom.format, custom.camera, custom.seed, custom.warmup, custom.label, custom.out, custom.visualsV2, custom.weather],
            ['spa', 0.25, 150, '16:9', 'tv', 7, 0, 'spa-ad.v1', 'C:/clips/spa', true, 'wet'],
        );
        assert.equal(resolveClipOptions(['--format=4:5', '--camera=onboard']).label, 'monza-onboard-4x5');
    });

    await check('refusals: unknown option or format, seconds ≤ 0, part of a frame, too long, from, seed 0, camera, flag values', () => {
        refuses(['--fps=30'], /Unknown option --fps/);
        refuses(['seconds=2'], /Unknown argument/);
        for (const format of ['1:1', '9x16', '16:10', '9:16 ', '']) {
            refuses([`--format=${format}`], /--format is 9:16, 4:5, 16:9/);
        }
        refuses(['--seconds=0'], /greater than 0/);
        refuses(['--seconds=-2'], /greater than 0/);
        refuses(['--seconds=0.01'], /whole number of 1\/60 s frames/);
        refuses(['--seconds=121'], /at most 120/);
        refuses(['--seconds=two'], /expects a number/);
        refuses(['--from=1'], /lap fraction/);
        refuses(['--from=-0.1'], /lap fraction/);
        refuses(['--seed=0'], /--seed/);
        refuses(['--seed=1.5'], /--seed/);
        refuses(['--camera=heli'], /--camera is chase, tv, onboard/);
        refuses(['--warmup=-1'], /--warmup/);
        refuses(['--warmup=3601'], /--warmup/);
        refuses(['--weather=snow'], /--weather/);
        refuses(['--gpu=cpu'], /--gpu/);
        refuses(['--timeout=0'], /--timeout/);
        refuses(['--track=../monza'], /--track/);
        refuses(['--label=Monza Ad'], /--label/);
        refuses(['--visuals-v2=false'], /--visuals-v2 is a bare flag/);
        refuses(['--no-cache=1'], /--no-cache is a bare flag/);
        assert.throws(() => assertTrackAssets('no-such-circuit'), /public\/game-tracks\/no-such-circuit\.json is missing/);
    });

    await check('preset: Ultra from Index.vue\'s QUALITY_PRESETS, another of its presets only when asked for', () => {
        const { presets, source } = readQualityPresets();
        assert.equal(source, 'Index.vue', 'QUALITY_PRESETS could not be parsed from Index.vue');
        assert.deepEqual([...CLIP_PRESETS], Object.keys(presets));
        assert.equal(presets.ultra.ao, true);
        assert.equal(resolveClipOptions([]).preset, 'ultra');
        assert.equal(resolveClipOptions(['--preset=high']).preset, 'high');
        for (const name of ['phone', 'auto', 'safe', 'extreme']) {
            refuses([`--preset=${name}`], /one of Index\.vue's presets/);
        }
    });

    await check('the three sizes at dpr 1 with their framing; 9:16 and 4:5 equal the share flow\'s CAPTURE_FORMATS', () => {
        assert.deepEqual(Object.keys(FORMATS), ['9:16', '4:5', '16:9']);
        assert.deepEqual({ ...FORMATS['9:16'] }, { width: 1080, height: 1920, framing: 'story', slug: '9x16' });
        assert.deepEqual({ ...FORMATS['4:5'] }, { width: 1080, height: 1350, framing: 'feed', slug: '4x5' });
        assert.deepEqual({ ...FORMATS['16:9'] }, { width: 1920, height: 1080, framing: null, slug: '16x9' });
        for (const [name, format] of Object.entries(FORMATS)) {
            const [a, b] = name.split(':').map(Number);
            assert.equal(format.width * b, format.height * a, `${name} is not ${format.width}×${format.height}`);
        }
        for (const [name, id] of [['9:16', 'story'], ['4:5', 'feed']]) {
            const share = CAPTURE_FORMATS[id];
            assert.deepEqual([FORMATS[name].width, FORMATS[name].height, FORMATS[name].slug, name], [share.width, share.height, share.suffix, share.label]);
        }
    });

    await check('frame schedule: N = 60 × seconds and frame k at k/60 s exactly, computed per frame, never summed', () => {
        for (const seconds of [1 / 60, 0.5, 1, 2, 2.5, 6, 120]) {
            const frameCount = resolveClipOptions([`--seconds=${seconds}`]).frameCount;
            assert.equal(frameCount, Math.round(60 * seconds));
            const schedule = frameSchedule(frameCount);
            assert.equal(schedule.length, frameCount);
            for (const [k, frame] of schedule.entries()) {
                assert.deepEqual(frame, { k, file: frameName(k), t: `${k}/60`, seconds: k / 60 });
            }
        }
        // The comparison is sensitive: frame times summed 1/60 at a time drift in the last bits.
        let summed = 0;
        let drifted = 0;
        for (const frame of frameSchedule(7200)) {
            drifted += summed === frame.seconds ? 0 : 1;
            summed += 1 / 60;
        }
        assert.ok(drifted > 0);
    });

    await check('frame names: frame-%05d.png from 0, as ffmpeg expands its input pattern', () => {
        const printf = (pattern, value) => pattern.replace(/%0(\d)d/, (_, width) => String(value).padStart(Number(width), '0'));
        for (const k of [0, 1, 9, 59, 60, 119, 7199, 99999]) {
            assert.equal(frameName(k), printf('frame-%05d.png', k));
            assert.match(frameName(k), FRAME_NAME_RE);
        }
        assert.deepEqual([frameName(0), frameName(119)], ['frame-00000.png', 'frame-00119.png']);
        assert.equal(FRAME_NAME_RE.test('frame-0001.png') || FRAME_NAME_RE.test('frame-00001.PNG') || FRAME_NAME_RE.test('../frame-00001.png'), false);
    });

    await check('the exact ffmpeg line; the tool imports no npm package and starts no process (never ffmpeg)', () => {
        assert.equal(ffmpegLine('monza-chase-9x16'), 'ffmpeg -framerate 60 -i frame-%05d.png -c:v libx264 -pix_fmt yuv420p -crf 16 -movflags +faststart monza-chase-9x16.mp4');
        for (const file of ['ad-clip.mjs', 'ad-clip-selftest.mjs']) {
            const source = readFileSync(join(ROOT, 'scripts', 'game', file), 'utf8');
            const specifiers = [...source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1]);
            assert.deepEqual(specifiers.filter((specifier) => !specifier.startsWith('node:') && !specifier.startsWith('.')), [], `${file} imports a package`);
            assert.ok(specifiers.length > 2 && !specifiers.some((specifier) => /child_process/.test(specifier)), `${file} may not start a process`);
        }
    });

    await check('the generated harness entry parses, and its page code references nothing Node-side', () => {
        const entry = harnessEntrySource(adClipScenario);
        assert.match(entry, /async function adClipScenario\(runtime, config\)/);
        const code = entry.split('\n').filter((line) => !line.startsWith('import ')).join('\n');
        // Syntax only: the constructor compiles the body and never runs it (no `node --check` child process).
        const AsyncFunction = (async () => {}).constructor;
        assert.doesNotThrow(() => new AsyncFunction(code));
        const names = new Set([
            ...topLevelNames(readFileSync(join(ROOT, 'scripts', 'game', 'ad-clip.mjs'), 'utf8')),
            ...topLevelNames(readFileSync(join(ROOT, 'scripts', 'game', 'perf-capture.mjs'), 'utf8')),
        ]);
        for (const name of ['createGpuTimer', 'instrumentRenderer', 'passLabel', 'loadGame', 'runtime']) {
            names.delete(name);
        }
        assert.deepEqual(strayReferences(code, [...names]), [], 'serialised page code references Node-side names');
        assert.deepEqual(strayReferences('async (runtime) => runtime.step(FPS)', ['FPS', 'step']), ['FPS'], 'the check is sensitive');
    });

    await check('the empty-frame check decodes PNG rows of all five filter types, RGB and RGBA; flat is found, one odd pixel is not flat', () => {
        const [width, height] = [7, 6];
        for (const channels of [3, 4]) {
            const stride = width * channels;
            const rows = Array.from({ length: height }, (_, r) => Buffer.from(Array.from({ length: stride }, (_, i) => (r * 53 + i * 29 + ((r * i) % 7) * 31) & 0xff)));
            for (const filters of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4, 3]]) {
                const png = encodePng(width, height, channels, rows, (r) => filters[r % filters.length]);
                const image = decodePng(png);
                assert.deepEqual([image?.width, image?.height, image?.channels], [width, height, channels]);
                assert.deepEqual(image.rows.map((row) => [...row]), rows.map((row) => [...row]), `filters ${filters}, ${channels} channels`);
                assert.equal(isFlatPng(png), false);
            }
            const flatRows = Array.from({ length: height }, () => Buffer.from(Array.from({ length: stride }, (_, i) => [12, 200, 77, 255][i % channels])));
            for (const filter of [0, 1, 2, 3, 4]) {
                assert.equal(isFlatPng(encodePng(width, height, channels, flatRows, () => filter)), true, `flat, filter ${filter}`);
            }
            const odd = flatRows.map((row) => Buffer.from(row));
            odd[height - 1][stride - 1] ^= 1;
            assert.equal(isFlatPng(encodePng(width, height, channels, odd, () => 4)), false, 'the last byte differs');
        }
        // Not read, so not passed as checked: 16-bit, a palette, interlaced (IHDR bytes 24, 25, 28), not a PNG.
        const plain = encodePng(2, 2, 3, [Buffer.alloc(6, 9), Buffer.alloc(6, 9)]);
        assert.equal(isFlatPng(plain), true);
        for (const [at, value] of [[24, 16], [25, 3], [28, 1]]) {
            const changed = Buffer.from(plain);
            changed[at] = value;
            assert.equal(isFlatPng(changed), null, `IHDR byte ${at} = ${value}`);
        }
        assert.equal(isFlatPng(Buffer.from('not a png at all, not a png at all')), null);
    });

    const presets = readQualityPresets().presets;
    let outCount = 0;
    const nextOut = () => join(work, `out-${++outCount}`);
    const filesIn = (dir) => readdirSync(dir).sort();

    await check('a render on a fake page: one PNG per frame, frames.json with k/60 s per frame, the exact ffmpeg.txt', async () => {
        for (const [format, framing] of [['9:16', 'story'], ['4:5', 'feed'], ['16:9', null]]) {
            const { harness, record } = fakePage();
            const options = resolveClipOptions([`--format=${format}`, '--seconds=0.1', '--warmup=30', '--from=0.5', `--out=${nextOut()}`]);
            const clip = await renderClip(options, { harness, log: quiet });
            const { width, height } = FORMATS[format];
            assert.deepEqual(record.size, [width, height, 1]);
            assert.deepEqual(
                [record.config.fps, record.config.seed, record.config.frameCount, record.config.warmup, record.config.framing, record.config.lowPower, record.config.allowErrors],
                [60, 1, 6, 30, framing, false, false],
            );
            assert.deepEqual(record.config.quality, presets.ultra, 'the Ultra preset of Index.vue');
            assert.ok(record.config.settleQuietMs > 0 && record.config.settleMaxMs >= record.config.settleQuietMs, 'the real page settles');
            assert.match(record.entrySource, /adClipScenario/);
            assert.deepEqual(record.framings, framing ? [framing] : []);
            assert.deepEqual(clip.framing, { asked: framing, result: framing ? 'applied' : 'not asked' });
            assert.deepEqual([clip.listing.car, clip.listing.carModels], [{ p26: true, fallback: null }, null]);
            // One measuring frame, the pre-roll, the frames; Math.random reseeded before the pre-roll and frame 0.
            assert.equal(record.steps, 1 + 30 + 6);
            assert.equal(record.reseeds, 2);
            assert.equal(record.seeks.length, 2);
            assert.equal(record.seeks[0], 0.5);
            assert.ok(Math.abs(record.seeks[1] - (0.5 - 30 / 4000)) < 1e-9, `pre-roll from ${record.seeks[1]}`);
            const names = frameSchedule(6).map((frame) => frame.file);
            assert.deepEqual(filesIn(clip.out), [...names, 'ffmpeg.txt', 'frames.json'].sort());
            assert.equal(readFileSync(join(clip.out, 'ffmpeg.txt'), 'utf8'), `${ffmpegLine(`monza-chase-${FORMATS[format].slug}`)}\n`);
            const listing = JSON.parse(readFileSync(join(clip.out, 'frames.json'), 'utf8'));
            assert.deepEqual(
                [listing.fps, listing.frameCount, listing.seconds, listing.width, listing.height, listing.dpr, listing.format, listing.preset, listing.presetSource, listing.seed, listing.warmupFrames, listing.ffmpeg],
                [60, 6, 0.1, width, height, 1, format, 'ultra', 'Index.vue', 1, 30, ffmpegLine(`monza-chase-${FORMATS[format].slug}`)],
            );
            assert.equal(listing.pageClockMaxErrorMs <= 1e-6, true);
            for (const [k, frame] of listing.frames.entries()) {
                const png = readFileSync(join(clip.out, frame.file));
                assert.deepEqual([frame.k, frame.file, frame.t, frame.seconds], [k, frameName(k), `${k}/60`, k / 60]);
                assert.deepEqual([frame.sha1, frame.bytes], [sha1(png), png.length]);
                assert.deepEqual(pngSize(png), { width, height });
                assert.deepEqual([frame.camera, frame.shot, frame.fovDeg, frame.calls], ['chase', 'chase', 52.5, 120]);
            }
        }
    });

    await check('a build without setCaptureFraming: NOT SUPPORTED, the plain chase still written at 1080×1920', async () => {
        const { harness, record } = fakePage({ framingApi: false });
        const clip = await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=4', `--out=${nextOut()}`]), { harness, log: quiet });
        assert.deepEqual(clip.framing, { asked: 'story', result: 'NOT SUPPORTED' });
        assert.deepEqual(record.framings, []);
        const older = await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=4', `--out=${nextOut()}`]), { harness: fakePage({ carReported: false }).harness, log: quiet });
        assert.deepEqual(older.listing.car, { p26: null, fallback: null }, 'a build that does not report its car: recorded as unknown');
        assert.equal(clip.frames.length, 3);
        assert.deepEqual(pngSize(readFileSync(join(clip.out, 'frame-00002.png'))), { width: 1080, height: 1920 });
        assert.equal(JSON.parse(readFileSync(join(clip.out, 'frames.json'), 'utf8')).framing.result, 'NOT SUPPORTED');
    });

    await check('the pre-roll from the line plays the lap\'s end (the replay loops); --warmup=0 starts at --from', async () => {
        const wrapped = fakePage();
        await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=40', `--out=${nextOut()}`]), { harness: wrapped.harness, log: quiet });
        assert.ok(Math.abs(wrapped.record.seeks[1] - (1 - 40 / 4000)) < 1e-9, `pre-roll from ${wrapped.record.seeks[1]}`);
        const none = fakePage();
        await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=0', '--from=0.3', `--out=${nextOut()}`]), { harness: none.harness, log: quiet });
        assert.deepEqual(none.record.seeks, [0.3, 0.3]);
        assert.equal(none.record.steps, 1 + 0 + 3);
    });

    await check('settling: arrivals hold the page, the harness\'s own posts do not; the car model is listed; a busy network is recorded', async () => {
        const OriginalObserver = globalThis.PerformanceObserver;
        const observers = [];
        globalThis.PerformanceObserver = class {
            constructor(callback) {
                this.callback = callback;
                observers.push(this);
            }

            observe(options) {
                this.options = options;
            }

            disconnect() {
                this.disconnected = true;
            }
        };
        let busy = null;
        try {
            const emit = (names) => observers.at(-1).callback({ getEntries: () => names.map(([name, responseStatus]) => ({ name, responseStatus })) });
            const calm = fakePage({ settle: { quietMs: 40, maxMs: 5000 }, onStart: () => emit([['http://127.0.0.1:1/game-models/padok-car.glb?v=1a2b', 200], ['http://127.0.0.1:1/__log', 204]]) });
            const started = performance.now();
            const clip = await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=2', `--out=${nextOut()}`]), { harness: calm.harness, log: quiet });
            assert.ok(performance.now() - started >= 40, 'the page waited for the quiet window');
            assert.deepEqual(observers.at(-1).options, { type: 'resource', buffered: true });
            assert.equal(observers.at(-1).disconnected, true);
            assert.deepEqual(clip.listing.settled, { afterLoad: true, beforeFrames: true });
            assert.deepEqual(clip.listing.carModels, ['/game-models/padok-car.glb?v=1a2b 200']);
            const noisy = fakePage({ settle: { quietMs: 40, maxMs: 120 }, onStart: () => {
                busy = setInterval(() => emit([['http://127.0.0.1:1/game-textures/grass.webp', 200]]), 10);
            } });
            const loud = await renderClip(resolveClipOptions(['--seconds=0.05', '--warmup=2', `--out=${nextOut()}`]), { harness: noisy.harness, log: quiet });
            assert.deepEqual(loud.listing.settled, { afterLoad: false, beforeFrames: false });
            assert.equal(loud.frames.length, 3);
        } finally {
            clearInterval(busy);
            globalThis.PerformanceObserver = OriginalObserver;
        }
    });

    await check('refusals: the procedural car, no draw call, a flat frame, a wrong size, a missing, extra or repeated PNG, a drifting clock; nothing listed', async () => {
        const cases = [
            [{ carFallback: 'load' }, /the car is not the Padok P26 \(carModelFallback "load"\)/],
            [{ emptyAt: 2 }, /frame 2 drew nothing/],
            [{ flatAt: 4 }, /frame 4: frame-00004\.png is one flat colour \(an empty frame\)/],
            [{ wrongSizeAt: 1 }, /frame-00001\.png is 540×960, not 1080×1920/],
            [{ skipShotAt: 3 }, /5 PNGs arrived, not 6[\s\S]*frame-00003\.png never arrived/],
            [{ extraShot: true }, /7 PNGs arrived, not 6/],
            [{ repeatShotAt: 0 }, /unexpected or repeated shot "frame-00000\.png"/],
            [{ clockStepMs: 1000 / 59 }, /frame 1: the page clock is/],
        ];
        for (const [fault, pattern] of cases) {
            const out = nextOut();
            await assert.rejects(renderClip(resolveClipOptions(['--seconds=0.1', '--warmup=3', `--out=${out}`]), { harness: fakePage(fault).harness, log: quiet }), pattern, JSON.stringify(fault));
            assert.equal(existsSync(join(out, 'frames.json')) || existsSync(join(out, 'ffmpeg.txt')), false, 'a refused capture lists nothing');
        }
    });

    await check('--out: a folder with files in it is refused, and nothing is ever written under public/', async () => {
        const used = nextOut();
        mkdirSync(used);
        writeFileSync(join(used, 'frame-00000.png'), 'old');
        await assert.rejects(renderClip(resolveClipOptions([`--out=${used}`, '--seconds=0.05']), { harness: fakePage().harness, log: quiet }), /--out is not empty/);
        const underPublic = join(ROOT, 'public', 'ad-clip-selftest-out');
        const dotted = join(ROOT, 'public', '..ad-clip-selftest-out');
        for (const out of [underPublic, join(ROOT, 'public'), dotted, join(ROOT, 'public', 'game-tracks', '..', 'ad-clip-selftest-out')]) {
            await assert.rejects(renderClip(resolveClipOptions([`--out=${out}`, '--seconds=0.05']), { harness: fakePage().harness, log: quiet }), /may not be under public\//, out);
        }
        assert.equal(existsSync(underPublic) || existsSync(dotted), false);
        // An ordinary new folder outside public/ is taken.
        const sibling = join(work, 'public-like');
        const clip = await renderClip(resolveClipOptions([`--out=${sibling}`, '--seconds=0.05', '--warmup=1']), { harness: fakePage().harness, log: quiet });
        assert.equal(clip.out, sibling);
    });

    await check('the GPU part\'s comparison on made-up pictures: a few pixels in their last bits pass; another metre, another paint, one step or one pixel more, another order or place of the replay do not', () => {
        const [width, height] = [100, 160];
        const limit = PICTURE_TOLERANCE.share * width * height;
        assert.deepEqual([PICTURE_TOLERANCE.step, limit], [2, 16], '2 of 255, 0.1 % of the pixels');
        // A road from above: grain on the asphalt, dashes every 6 m that move 4 rows a metre, a car of 24 × 40 pixels.
        const road = (metre = 0, paint = [178, 24, 32]) => Array.from({ length: height }, (_, r) => {
            const row = Buffer.alloc(width * 4, 255);
            for (let x = 0; x < width; x++) {
                const car = x >= 38 && x < 62 && r >= 90 && r < 130;
                const dash = x >= 10 && x < 13 && (r + metre * 4) % 24 < 10;
                const grain = 70 + ((x * 31 + (r + metre * 4) * 17) % 9);
                row.set(car ? paint : dash ? [225, 225, 220] : [grain, grain, grain + 3], x * 4);
            }
            return row;
        });
        const withSpecks = (rows, pixels, step) => {
            const changed = rows.map((row) => Buffer.from(row));
            for (let p = 0; p < pixels; p++) {
                changed[p * 7][4 * (p * 3 % width) + p % 3] += p % 2 ? -step : step;
            }
            return changed;
        };
        const png = (rows) => encodePng(width, height, 4, rows, (r) => r % 5);
        let runCount = 0;
        // A run as renderClip leaves it: numbered PNG files and the listed frames, a metre and a bit of progress apart.
        const run = (pictures, listed = {}) => {
            const out = join(work, `made-up-${++runCount}`);
            mkdirSync(out);
            return { out, frames: pictures.map((rows, k) => {
                const bytes = Buffer.isBuffer(rows) ? rows : png(rows);
                writeFileSync(join(out, frameName(k)), bytes);
                return { k, file: frameName(k), sha1: sha1(bytes), progress: 0.1 + k / 4000, distanceM: 80 + k, ...listed[k] };
            }) };
        };
        const drive = () => [road(0), road(1), road(2)];
        const base = run(drive());
        const compared = (pictures, listed) => compareRuns(base, run(pictures, listed), 3);
        const second = (rows) => compared([road(0), rows, road(2)]);

        assert.deepEqual(pictureDifference(png(road(1)), png(road(1))), { step: 0, pixels: 0, total: width * height });
        assert.equal(compared(drive()).equal, true);
        // Within both limits, at them included.
        for (const [pixels, step] of [[1, 1], [limit, 1], [limit, 2]]) {
            const result = second(withSpecks(road(1), pixels, step));
            assert.deepEqual([result.equal, result.near, result.differing, result.most], [true, 1, 0, { step, pixels, total: width * height }], `${pixels} pixels by ${step}`);
        }
        // Over either limit, and everything that a wrong film would be.
        for (const [fault, rows] of [
            ['one pixel three steps off', withSpecks(road(1), 1, 3)],
            ['one pixel more than 0.1 %, by one step', withSpecks(road(1), limit + 1, 1)],
            ['another metre', road(2)],
            ['a quarter of a metre', road(1.25)],
            ['another paint', road(1, [24, 60, 178])],
            ['the same paint, one step off', road(1, [178, 25, 32])],
            ['a transparent pixel', road(1).map((row, r) => (r === 5 ? Buffer.from(row).fill(0, 7, 8) : row))],
            ['a picture of another size', encodePng(width, height - 1, 4, road(1).slice(1))],
            ['a picture without its alpha', encodePng(width, height, 3, road(1).map((row) => row.filter((_, i) => i % 4 < 3)))],
            ['half a file', png(road(1)).subarray(0, 400)],
        ]) {
            const result = second(rows);
            assert.deepEqual([result.equal, result.first, result.differing, result.stateFirst], [false, 1, 1, -1], fault);
        }
        // The order, the place of the replay and the number of frames are exact, whatever the pictures say.
        assert.deepEqual([compared([road(0), road(2), road(1)]).first, compared([road(0), road(2), road(1)]).differing], [1, 2], 'two frames changed places');
        for (const state of [{ distanceM: 82.01 }, { progress: 0.1005001 }]) {
            const elsewhere = compared(drive(), { 2: state });
            assert.deepEqual([elsewhere.equal, elsewhere.first, elsewhere.stateFirst], [false, -1, 2], `the same pictures at another place of the replay: ${JSON.stringify(state)}`);
            assert.equal(describeComparison(elsewhere, base, base, 3), '3/3 frames byte-identical (first difference: none); the replay state differs first at frame 2');
        }
        const short = compared(drive().slice(0, 2));
        assert.deepEqual([short.equal, short.first, short.firstBy], [false, 2, null], 'a frame is missing');
        assert.match(describeComparison(short, base, { frames: [] }, 3), /^1 of 3 frames differ, the first at frame 2 \([0-9a-f]{40} vs missing: not comparable\); the replay state differs first at frame 2$/);
    });

    await check('a dry run of the GPU part on fake pages: three renders, both comparisons, its printed lines and refusals', async () => {
        // The same identityRuns the PC runs; run B's page differs at frame 7 by one shade (pixels only), sample C's at
        // frame 9 in 2,000 pixels, which is one picture.
        const clips = {};
        const result = await identityRuns(async (seconds, dir) => (clips[dir] = await renderClip(
            resolveClipOptions([`--seconds=${seconds}`, `--out=${join(work, `dry-${dir}`)}`]),
            { harness: fakePage({ b: { oddFrame: 7 }, c: { speckFrame: 9 } }[dir]).harness, log: quiet },
        )));
        assert.deepEqual([result.ab.first, result.ab.differing, result.ab.stateFirst, result.ac.first, result.ac.near], [7, 1, -1, -1, 1]);
        assert.deepEqual(result.problems.a, []);
        assert.deepEqual(result.problems.c, []);
        assert.match(result.problems.b.join('\n'), /^1 of 60 frames differ, the first at frame 7 \([0-9a-f]{40} vs [0-9a-f]{40}: 1 of 255 in 2073600 of 2073600 pixels\); the replay state is equal in every compared frame \(the pixels alone differ\)$/);
        const text = result.lines.join('\n');
        assert.match(text, /^renderer: fake renderer; Chrome \?; node v/);
        assert.match(text, /\nA: 60 frames 1080×1920 ultra \(Index\.vue\), framing story applied, 60 distinct; car P26; network quiet \(A B C\) true\/true true\/true true\/true\n/);
        assert.match(text, /\nC vs A, frames 0–59: 60\/60 frames the same picture, 1 of them in other bytes \(at most 2 of 255 in 2000 of 2073600 pixels\)\n/);
        assert.match(text, /\nC: 120 frames, 120 distinct, list SHA-1 [0-9a-f]{40}\n/);
        assert.ok(result.lines.includes(`ffmpeg (C): ${ffmpegLine('monza-chase-9x16')}`));
        const listLines = result.lines.filter((line) => /^ {2}\d{3} /.test(line));
        assert.deepEqual(listLines.map((line) => line.split(' ').filter(Boolean).length), Array(10).fill(13), '10 lines of 12 short SHA-1s');
        assert.ok(text.length < 2600, `the GPU lines fit the lab's 4,000-character tail (${text.length})`);
        // The same clips again, B with A's pictures: a frame listed 1 cm or a bit of progress further fails its run.
        const listedElsewhere = (clip, at, change) => ({ ...clip, frames: clip.frames.map((frame, k) => (k === at ? { ...frame, ...change(frame) } : frame)) });
        const moved = {
            a: clips.a,
            b: listedElsewhere(clips.a, 30, ({ distanceM }) => ({ distanceM: distanceM + 0.01 })),
            c: listedElsewhere(clips.c, 31, ({ progress }) => ({ progress: progress + 1e-7 })),
        };
        const { problems } = await identityRuns(async (seconds, dir) => moved[dir]);
        assert.deepEqual([problems.a, problems.b.length, problems.c.length], [[], 1, 1]);
        assert.match(problems.b[0], /the replay state differs first at frame 30$/);
        assert.match(problems.c[0], /the replay state differs first at frame 31$/);
    });

    if (GPU) {
        console.log(`  ok  ${checks} CPU checks (each listed by the test:game run)`);
        listChecks = true;
        console.log('ad-clip selftest (GPU)');
        assert.ok(findChromium(), 'no Chromium found (PADOK_CHROME): the GPU part runs on the strong PC');
        assertTrackAssets('monza');
        const logs = [];
        const result = await identityRuns(async (seconds, dir) => {
            try {
                return await renderClip(resolveClipOptions([`--seconds=${seconds}`, `--out=${join(work, dir)}`, '--timeout=600']), { log: (line) => logs.push(line) });
            } catch (error) {
                console.error(logs.slice(-30).join('\n'));
                throw error;
            }
        });
        // Every line before any assertion: a difference in B still shows what C did.
        for (const line of result.lines) {
            console.log(`  ${line}`);
        }
        await check('run A: 60 Ultra frames at 1080×1920 from a fresh browser, none empty, the clip moves, the car is the P26', () => {
            assert.deepEqual(result.problems.a, []);
        });
        gpuChecks++;
        await check('run B, a second fresh browser: every one of the 60 frames the same picture as run A\'s, at the same place of the replay', () => {
            assert.deepEqual(result.problems.b, []);
        });
        gpuChecks++;
        await check('sample C (2 s Monza chase 9:16, a third fresh browser): 120 frames, the first 60 the same pictures as run A\'s', () => {
            assert.deepEqual(result.problems.c, []);
        });
        gpuChecks++;
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}

console.log(`ad-clip selftest: ${checks - gpuChecks} CPU checks${GPU ? ` and ${gpuChecks} GPU checks` : ''} passed (node ${process.version}).`);
