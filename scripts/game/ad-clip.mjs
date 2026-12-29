/**
 * Ad-clip tool v1 (step 7 W4.14): renders a replay segment of the real game as
 * PNG frames exactly 1/60 s of game time apart, at the Ultra preset, in 9:16,
 * 4:5 or 16:9, and writes the ffmpeg line that turns them into an MP4, so an ad
 * clip is reproducible without a screen recording.
 *
 *   node scripts/game/ad-clip.mjs --track=monza --from=0 --seconds=6 --format=9:16 --camera=chase
 *
 * What runs is perf-capture.mjs's harness, imported (never forked): the
 * production build of Game.js in headless Chrome on this machine's GPU, driving
 * the circuit's official ghost through the attract replay, on a virtual page
 * clock (every frame advances exactly 1/60 s, whatever the real frame took)
 * with a seeded Math.random. Each frame is read from the canvas in the task
 * that drew it (canvas.toDataURL) and written by Node.
 *
 * One invocation is one fresh page. After the load the page waits, in real
 * time while the virtual clock stands still, until no chunk, texture or model
 * has arrived for a while; then --warmup frames play up to the segment start,
 * so the camera, the exposure and the effects arrive in motion (a seek at the
 * first written frame would start the clip from a cut), the network is let
 * settle once more and Math.random is reseeded: two invocations with the same
 * build and options write the same PNG bytes (ad-clip-selftest --gpu checks it
 * with V2 off; with --visuals-v2 the exposure meter reads the GPU back through
 * fences polled once a frame, cameraExposure.js, so the same bytes there are
 * NOT CONFIRMED).
 *
 * A capture is refused, and nothing listed, when a frame is missing, of the
 * wrong size, one flat colour (an empty frame) or drew nothing, when the page
 * clock strays from k/60 s, or when the car is not the Padok P26 (the game's
 * procedural stand-in after a failed car load: game.carModelFallback).
 *
 * The tool never runs ffmpeg and writes no MP4 (no npm dependency, no muxer:
 * D7-14). ffmpeg.txt holds the exact line, run inside the output folder.
 * Portrait framing: where the build has game.setCaptureFraming (W4.13), 9:16
 * films 'story' and 4:5 'feed'; an older build records NOT SUPPORTED and films
 * the plain chase at that size. v1 draws no overlay text.
 *
 * Output (--out): frame-00000.png … (frame k at k/60 s after the segment start),
 * frames.json (the frame list with each frame's virtual time, SHA-1 and replay
 * state, plus the run's settings) and ffmpeg.txt.
 *
 * Options (defaults in brackets):
 *   --track=monza       circuit slug with public/game-tracks and game-ghosts files
 *   --from=0            lap fraction where the segment starts (as perf-capture)
 *   --seconds=6         segment length in virtual seconds: 60 × seconds frames,
 *                       a whole number of them, at most 120 s
 *   --format=9:16       9:16 (1080×1920) | 4:5 (1080×1350) | 16:9 (1920×1080), dpr 1
 *   --preset=ultra      ultra | high | medium | low (Index.vue's QUALITY_PRESETS);
 *                       another than Ultra only when asked for here
 *   --camera=chase      chase | tv | onboard
 *   --seed=1            Math.random seed in the page (1 … 2^32−1)
 *   --warmup=120        frames played before the segment start, not written
 *   --weather=dry       dry | wet
 *   --visuals-v2        FEATURE_GAME_VISUALS_V2 on [off: the public look]
 *   --gpu=hw            hw (ANGLE on this machine's GPU) | swiftshader
 *   --label=<name>      [<track>-<camera>-<9x16|4x5|16x9>]; the MP4 is <label>.mp4
 *   --out=<dir>         [<tmp>/padok-ad-clip/<label>-<timestamp>]; new or empty,
 *                       never under public/
 *   --timeout=900       seconds before the browser is killed
 *   --no-cache          rebuild the harness even if a build of the same sources exists
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

import { ROOT, harnessEntrySource, parseArgs, resolvePreset, runHarness } from './perf-capture.mjs';

/** Virtual frames per second: every frame is exactly 1/60 s of game time. */
export const FPS = 60;

/** Longest segment: 7,200 frames of 1080×1920 are already several GB of PNG. */
export const MAX_SECONDS = 120;

export const MAX_WARMUP = 3600;

/** The output sizes at dpr 1. 9:16 and 4:5 are the share flow's (creativeCapture.js CAPTURE_FORMATS). */
export const FORMATS = Object.freeze({
    '9:16': Object.freeze({ width: 1080, height: 1920, framing: 'story', slug: '9x16' }),
    '4:5': Object.freeze({ width: 1080, height: 1350, framing: 'feed', slug: '4x5' }),
    '16:9': Object.freeze({ width: 1920, height: 1080, framing: null, slug: '16x9' }),
});

/** Index.vue's QUALITY_PRESETS keys; perf-capture's phone, auto and safe are not ad looks. */
export const CLIP_PRESETS = Object.freeze(['low', 'medium', 'high', 'ultra']);
export const CAMERAS = Object.freeze(['chase', 'tv', 'onboard']);
export const FRAME_NAME_RE = /^frame-\d{5}\.png$/;

const TRACK_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const LABEL_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Real-time network settling in the page: quiet window and cap (ms). */
const SETTLE_QUIET_MS = 1500;
const SETTLE_MAX_MS = 30_000;

/** parseArgs defaults: the types decide how values parse. */
export const CLIP_DEFAULTS = Object.freeze({
    track: 'monza',
    from: 0,
    seconds: 6,
    format: '9:16',
    preset: 'ultra',
    camera: 'chase',
    seed: 1,
    warmup: 120,
    weather: 'dry',
    visualsV2: false,
    gpu: 'hw',
    label: '',
    out: '',
    timeout: 900,
    noCache: false,
});

/**
 * Parses and checks the options; every refusal names the option.
 *
 * @param {string[]} argv
 * @returns {typeof CLIP_DEFAULTS & {label: string, frameCount: number}}
 */
export function resolveClipOptions(argv) {
    const options = parseArgs(argv, CLIP_DEFAULTS);
    for (const flag of ['visualsV2', 'noCache']) {
        // parseArgs keeps `--flag=x` as the string 'x' for a boolean default: refused rather than read as true.
        if (typeof options[flag] !== 'boolean') {
            throw new Error(`--${flag.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} is a bare flag`);
        }
    }
    if (!TRACK_RE.test(options.track)) {
        throw new Error('--track expects a circuit slug (a-z, 0-9, -)');
    }
    if (!(options.from >= 0 && options.from < 1)) {
        throw new Error('--from is a lap fraction from 0 up to (not including) 1');
    }
    if (!(options.seconds > 0)) {
        throw new Error('--seconds must be greater than 0');
    }
    if (options.seconds > MAX_SECONDS) {
        throw new Error(`--seconds is at most ${MAX_SECONDS}`);
    }
    const frames = options.seconds * FPS;
    if (Math.abs(frames - Math.round(frames)) > 1e-9) {
        throw new Error(`--seconds must be a whole number of 1/${FPS} s frames (${options.seconds} s is ${frames} frames)`);
    }
    if (!Object.hasOwn(FORMATS, options.format)) {
        throw new Error(`--format is ${Object.keys(FORMATS).join(', ')} (got ${options.format})`);
    }
    if (!CLIP_PRESETS.includes(options.preset)) {
        throw new Error(`--preset is one of Index.vue's presets: ${CLIP_PRESETS.join(', ')} (got ${options.preset})`);
    }
    if (!CAMERAS.includes(options.camera)) {
        throw new Error(`--camera is ${CAMERAS.join(', ')}`);
    }
    if (!Number.isInteger(options.seed) || options.seed < 1 || options.seed > 0xffffffff) {
        // perf-capture's 0 is the browser's own Math.random: no two clips would match.
        throw new Error('--seed expects an integer from 1 to 4294967295');
    }
    if (!Number.isInteger(options.warmup) || options.warmup < 0 || options.warmup > MAX_WARMUP) {
        throw new Error(`--warmup expects a whole number of frames from 0 to ${MAX_WARMUP}`);
    }
    if (!['dry', 'wet'].includes(options.weather)) {
        throw new Error('--weather is dry or wet');
    }
    if (!['hw', 'swiftshader'].includes(options.gpu)) {
        throw new Error('--gpu is hw or swiftshader');
    }
    if (!(options.timeout > 0)) {
        throw new Error('--timeout expects seconds greater than 0');
    }
    const label = options.label || `${options.track}-${options.camera}-${FORMATS[options.format].slug}`;
    if (!LABEL_RE.test(label)) {
        throw new Error('--label: lowercase letters, digits, . _ - (it names the MP4 in the ffmpeg line)');
    }

    return { ...options, label, frameCount: Math.round(frames) };
}

/**
 * @param {number} k 0-based frame index
 * @returns {string} The name ffmpeg's `frame-%05d.png` pattern expands k to
 */
export function frameName(k) {
    return `frame-${String(k).padStart(5, '0')}.png`;
}

/**
 * Frame k's virtual time is k/60 s after the segment start, computed per frame,
 * never summed, so no rounding accumulates.
 *
 * @param {number} frameCount
 * @returns {{k: number, file: string, t: string, seconds: number}[]}
 */
export function frameSchedule(frameCount) {
    return Array.from({ length: frameCount }, (_, k) => ({ k, file: frameName(k), t: `${k}/${FPS}`, seconds: k / FPS }));
}

/**
 * @param {string} label
 * @returns {string} The exact ffmpeg line, run inside the frames' folder
 */
export function ffmpegLine(label) {
    return `ffmpeg -framerate ${FPS} -i frame-%05d.png -c:v libx264 -pix_fmt yuv420p -crf 16 -movflags +faststart ${label}.mp4`;
}

/**
 * Width and height from a PNG's IHDR, or null when the bytes are not a PNG.
 *
 * @param {Buffer} bytes
 * @returns {{width: number, height: number}|null}
 */
export function pngSize(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') {
        return null;
    }

    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * Decodes an 8-bit RGB or RGBA, non-interlaced PNG (what Chrome's canvas
 * toDataURL writes) to its unfiltered rows.
 *
 * @param {Buffer} bytes
 * @returns {{width: number, height: number, channels: number, rows: Buffer[]}|null} null: not such a PNG
 */
export function decodePng(bytes) {
    const size = pngSize(bytes);
    if (size === null) {
        return null;
    }
    let header = null;
    const data = [];
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString('latin1', offset + 4, offset + 8);
        const body = bytes.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            header = body;
        } else if (type === 'IDAT') {
            data.push(body);
        } else if (type === 'IEND') {
            break;
        }
        offset += 12 + length;
    }
    // Bit depth 8, colour type 2 (RGB) or 6 (RGBA), no interlace.
    if (header === null || header.length < 13 || header[8] !== 8 || (header[9] !== 2 && header[9] !== 6) || header[12] !== 0 || data.length === 0) {
        return null;
    }
    const { width, height } = size;
    const channels = header[9] === 6 ? 4 : 3;
    const stride = width * channels;
    let raw;
    try {
        raw = inflateSync(Buffer.concat(data));
    } catch {
        return null;
    }
    if (raw.length !== height * (stride + 1)) {
        return null;
    }
    const rows = [];
    let previous = Buffer.alloc(stride);
    for (let r = 0; r < height; r++) {
        const start = r * (stride + 1);
        const filter = raw[start];
        const row = raw.subarray(start + 1, start + 1 + stride);
        // Unfiltered in place (a Uint8Array store wraps modulo 256); the previous row is already unfiltered.
        if (filter === 1) {
            for (let i = channels; i < stride; i++) {
                row[i] += row[i - channels];
            }
        } else if (filter === 2) {
            for (let i = 0; i < stride; i++) {
                row[i] += previous[i];
            }
        } else if (filter === 3) {
            for (let i = 0; i < stride; i++) {
                row[i] += ((i >= channels ? row[i - channels] : 0) + previous[i]) >> 1;
            }
        } else if (filter === 4) {
            for (let i = 0; i < stride; i++) {
                const left = i >= channels ? row[i - channels] : 0;
                const up = previous[i];
                const upLeft = i >= channels ? previous[i - channels] : 0;
                const estimate = left + up - upLeft;
                const toLeft = Math.abs(estimate - left);
                const toUp = Math.abs(estimate - up);
                const toUpLeft = Math.abs(estimate - upLeft);
                row[i] += toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
            }
        } else if (filter !== 0) {
            return null;
        }
        rows.push(row);
        previous = row;
    }

    return { width, height, channels, rows };
}

/**
 * An empty frame: every pixel the same colour.
 *
 * @param {Buffer} bytes
 * @returns {boolean|null} null: not a PNG decodePng reads
 */
export function isFlatPng(bytes) {
    const image = decodePng(bytes);
    if (image === null) {
        return null;
    }
    const { channels, rows } = image;
    const first = rows[0].subarray(0, channels);
    for (const row of rows) {
        for (let i = 0; i < row.length; i += channels) {
            for (let c = 0; c < channels; c++) {
                if (row[i + c] !== first[c]) {
                    return false;
                }
            }
        }
    }

    return true;
}

/**
 * @param {string} track
 */
export function assertTrackAssets(track) {
    for (const kind of ['game-tracks', 'game-ghosts']) {
        if (!existsSync(join(ROOT, 'public', kind, `${track}.json`))) {
            throw new Error(`public/${kind}/${track}.json is missing`);
        }
    }
}

/**
 * The output folder: created, or an existing empty one. Never under public/,
 * and never a folder holding frames of another run.
 *
 * @param {string} out
 */
function prepareOut(out) {
    const inPublic = relative(join(ROOT, 'public'), out);
    // Outside only when the way up leaves public/ ('..' or '..\…'): a folder named '..x' inside it is inside.
    if (!(inPublic === '..' || inPublic.startsWith(`..${sep}`) || isAbsolute(inPublic))) {
        throw new Error(`--out may not be under public/ (${out})`);
    }
    if (existsSync(out)) {
        if (!statSync(out).isDirectory()) {
            throw new Error(`--out is a file: ${out}`);
        }
        if (readdirSync(out).length > 0) {
            throw new Error(`--out is not empty: ${out} (frames of another run would mix in; pick a new folder)`);
        }
    }
    mkdirSync(out, { recursive: true });
}

/**
 * The page side, serialised into the harness entry: it may use only its
 * parameters and page globals. Posts one PNG per frame and returns the frame
 * list with each frame's replay state.
 *
 * @param {object} runtime perf-capture's browser runtime
 * @param {object} config window.__PADOK_HARNESS__
 * @returns {Promise<{meta: object, frames: object[]}>}
 */
export async function adClipScenario(runtime, config) {
    runtime.log(`ad clip: ${config.track} from ${config.from}, ${config.frameCount} frames, ${config.width}×${config.height}, ${config.preset}, ${config.camera}`);
    // Arrivals (chunks, textures, models) through Resource Timing; the harness's own /__ posts do not count.
    let lastArrival = runtime.realNow();
    const models = [];
    const observer = config.settleQuietMs > 0 && typeof PerformanceObserver === 'function'
        ? new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                const name = String(entry.name);
                if (name.includes('/__')) {
                    continue;
                }
                lastArrival = runtime.realNow();
                if (name.includes('/game-models/')) {
                    const status = Number.isInteger(entry.responseStatus) ? ` ${entry.responseStatus}` : '';
                    models.push(`${name.replace(/^https?:\/\/[^/]+/, '')}${status}`);
                }
            }
        })
        : null;
    observer?.observe({ type: 'resource', buffered: true });
    // In real time: the virtual clock stands still, so a late arrival lands before the next frame in every run.
    const settle = async () => {
        const started = runtime.realNow();
        while (observer !== null && runtime.realNow() - lastArrival < config.settleQuietMs) {
            if (runtime.realNow() - started > config.settleMaxMs) {
                return false;
            }
            await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        }
        return true;
    };

    const { game, readyMs } = await runtime.startGame();
    const director = game.tvDirector;
    // `ready` awaits the car: a failed load leaves the procedural stand-in for good ('load', 'contract', 'build').
    const carReported = 'carModelFallback' in game;
    const car = { p26: carReported ? game.carModelFallback === null && Boolean(game.carTemplate) : null, fallback: carReported ? game.carModelFallback : null };
    if (car.p26 === false) {
        throw new Error(`the car is not the Padok P26 (carModelFallback ${JSON.stringify(car.fallback)}): an ad films the P26 only`);
    }
    const framing = { asked: config.framing, result: 'not asked' };
    if (config.framing !== null) {
        if (typeof game.setCaptureFraming === 'function') {
            game.setCaptureFraming(config.framing);
            framing.result = 'applied';
        } else {
            framing.result = 'NOT SUPPORTED';
        }
    }
    const settledAfterLoad = await settle();

    // Replay progress per frame (tvDirector: 60 recorded frames per second of dt), measured from the segment start.
    game.setReplayTime(config.from);
    const before = director.progress();
    await runtime.step(null);
    let perFrame = director.progress() - before;
    if (perFrame <= 0) {
        perFrame += 1;
    }
    if (!(perFrame > 0 && perFrame < 0.01)) {
        throw new Error(`replay progress per frame ${perFrame} is not plausible`);
    }
    // The replay loops (the director wraps at the lap's end), so a pre-roll from before the line plays the lap's end.
    let preRollStart = config.from - config.warmup * perFrame;
    preRollStart -= Math.floor(preRollStart);
    runtime.reseed();
    game.setReplayTime(preRollStart);
    game.skidMarks?.clear?.();
    game.particles?.clear?.();
    for (let i = 0; i < config.warmup; i++) {
        await runtime.step(null);
    }
    runtime.assertHealthy('during the warm-up');
    const settledBeforeFrames = await settle();
    runtime.reseed();

    const canvas = document.getElementById('game');
    const frames = [];
    let firstClock = 0;
    for (let k = 0; k < config.frameCount; k++) {
        let dataUrl = '';
        let clock = 0;
        await runtime.step(() => {
            // The task that drew the frame: its drawing buffer is still intact.
            dataUrl = canvas.toDataURL('image/png');
            clock = runtime.virtualNow;
        });
        if (k === 0) {
            firstClock = clock;
        }
        const calls = runtime.state.counts.calls;
        if (!(calls > 0)) {
            throw new Error(`frame ${k} drew nothing (0 draw calls): the game stopped rendering`);
        }
        const name = `frame-${String(k).padStart(5, '0')}.png`;
        await runtime.post(`/__shot?name=${name}`, dataUrl);
        const car = director.car ?? null;
        const shot = director.shot ?? null;
        frames.push({
            k,
            name,
            clockMs: clock - firstClock,
            calls,
            progress: director.progress(),
            distance: car ? car.distance : null,
            speedKph: car ? Math.abs(car.vForward) * 3.6 : null,
            camera: typeof director.cameraMode === 'function' ? director.cameraMode() : null,
            shot: shot ? shot.type ?? null : null,
            fov: shot ? shot.fov ?? null : null,
            cutSerial: Number.isInteger(director.cutSerial) ? director.cutSerial : null,
        });
        if (k % 60 === 59) {
            runtime.assertHealthy(`by frame ${k}`);
        }
    }
    observer?.disconnect();
    runtime.assertHealthy('in the frames');

    return {
        meta: {
            ...runtime.environment(),
            readyMs,
            framing,
            settled: { afterLoad: settledAfterLoad, beforeFrames: settledBeforeFrames },
            perFrame,
            preRollStart,
            car,
            // null: no Resource Timing observer (the selftest's fake page), so nothing could be seen.
            models: observer === null ? null : models,
        },
        frames,
    };
}

/**
 * Matches the page's frame list against the PNGs Node received; throws with
 * every problem found (at most 12 listed).
 *
 * @param {{frames?: object[]}} report
 * @param {Map<string, {sha1: string, bytes: number, size: {width: number, height: number}|null, flat: boolean|null}>} shots
 * @param {{frameCount: number, width: number, height: number}} expected
 * @param {string[]} [rejectedShots] names onShot refused
 * @returns {{frames: object[], pageClockMaxErrorMs: number}}
 */
export function checkCapture(report, shots, { frameCount, width, height }, rejectedShots = []) {
    const problems = rejectedShots.map((name) => `the page posted an unexpected or repeated shot ${JSON.stringify(name)}`);
    const pageFrames = Array.isArray(report.frames) ? report.frames : [];
    if (pageFrames.length !== frameCount) {
        problems.push(`the page reported ${pageFrames.length} frames, not ${frameCount}`);
    }
    if (shots.size !== frameCount) {
        problems.push(`${shots.size} PNGs arrived, not ${frameCount}`);
    }
    let pageClockMaxErrorMs = 0;
    const frames = [];
    for (const [k, scheduled] of frameSchedule(frameCount).entries()) {
        const page = pageFrames[k];
        const shot = shots.get(scheduled.file);
        if (!page || page.k !== k || page.name !== scheduled.file) {
            problems.push(`frame ${k}: the page reported ${page ? `${page.k} ${page.name}` : 'nothing'}`);
            continue;
        }
        if (!shot) {
            problems.push(`frame ${k}: ${scheduled.file} never arrived`);
            continue;
        }
        if (!shot.size) {
            problems.push(`frame ${k}: ${scheduled.file} is not a PNG`);
        } else if (shot.size.width !== width || shot.size.height !== height) {
            problems.push(`frame ${k}: ${scheduled.file} is ${shot.size.width}×${shot.size.height}, not ${width}×${height}`);
        } else if (shot.flat === true) {
            problems.push(`frame ${k}: ${scheduled.file} is one flat colour (an empty frame)`);
        } else if (shot.flat !== false) {
            problems.push(`frame ${k}: ${scheduled.file} could not be decoded (not an 8-bit RGB/RGBA PNG) to check it is not empty`);
        }
        if (!(page.calls > 0)) {
            problems.push(`frame ${k}: no draw call`);
        }
        const clockError = Math.abs(page.clockMs - (k * 1000) / FPS);
        pageClockMaxErrorMs = Math.max(pageClockMaxErrorMs, Number.isFinite(clockError) ? clockError : Infinity);
        if (!(clockError <= 1e-6)) {
            problems.push(`frame ${k}: the page clock is ${page.clockMs} ms after frame 0, not ${k} × 1000/${FPS}`);
        }
        const round = (value, step) => (Number.isFinite(value) ? Math.round(value / step) * step : null);
        frames.push({
            ...scheduled,
            sha1: shot.sha1,
            bytes: shot.bytes,
            progress: round(page.progress, 1e-7),
            distanceM: round(page.distance, 0.01),
            speedKph: round(page.speedKph, 0.1),
            camera: page.camera,
            shot: page.shot,
            fovDeg: round(page.fov, 0.01),
            cutSerial: page.cutSerial,
            calls: page.calls,
        });
    }
    if (problems.length > 0) {
        throw new Error(`the capture is not usable:\n  ${problems.slice(0, 12).join('\n  ')}${problems.length > 12 ? `\n  … ${problems.length - 12} more` : ''}`);
    }

    return { frames, pageClockMaxErrorMs };
}

/**
 * Renders one clip in a fresh browser page and writes its frames, frames.json
 * and ffmpeg.txt.
 *
 * @param {ReturnType<typeof resolveClipOptions>} options
 * @param {{harness?: typeof runHarness, log?: (line: string) => void}} [deps] harness: the selftest's fake page
 * @returns {Promise<{out: string, frames: object[], ffmpeg: string, framing: object, listing: object}>}
 */
export async function renderClip(options, { harness = runHarness, log = console.log } = {}) {
    const format = FORMATS[options.format];
    const preset = resolvePreset(options.preset);
    const out = resolve(options.out || join(tmpdir(), 'padok-ad-clip', `${options.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
    prepareOut(out);
    const config = {
        track: options.track,
        from: options.from,
        fps: FPS,
        warmup: options.warmup,
        frameCount: options.frameCount,
        width: format.width,
        height: format.height,
        framing: format.framing,
        preset: options.preset,
        quality: preset.quality,
        lowPower: false,
        camera: options.camera,
        weather: options.weather,
        fov: null,
        visualsV2: options.visualsV2,
        seed: options.seed,
        allowErrors: false,
        settleQuietMs: SETTLE_QUIET_MS,
        settleMaxMs: SETTLE_MAX_MS,
    };
    const shots = new Map();
    const rejected = [];
    const report = await harness({
        entrySource: harnessEntrySource(adClipScenario),
        config,
        gpu: options.gpu,
        width: format.width,
        height: format.height,
        dpr: 1,
        timeoutSec: options.timeout,
        useCache: options.noCache !== true,
        log,
        onShot: (name, png) => {
            // A throw here would only be logged by the harness server: refusals are collected and fail the run below.
            if (!FRAME_NAME_RE.test(name) || shots.has(name)) {
                rejected.push(name);
                return;
            }
            writeFileSync(join(out, name), png);
            shots.set(name, { sha1: createHash('sha1').update(png).digest('hex'), bytes: png.length, size: pngSize(png), flat: isFlatPng(png) });
        },
    });
    if (report.failed) {
        throw new Error(`the page failed: ${report.error}${(report.errors ?? []).length ? `\n  ${report.errors.slice(0, 5).join('\n  ')}` : ''}`);
    }
    const { frames, pageClockMaxErrorMs } = checkCapture(report, shots, { frameCount: options.frameCount, width: format.width, height: format.height }, rejected);
    const line = ffmpegLine(options.label);
    const meta = report.meta ?? {};
    const listing = {
        tool: 'scripts/game/ad-clip.mjs v1 (step 7 W4.14)',
        createdAt: new Date().toISOString(),
        label: options.label,
        track: options.track,
        from: options.from,
        seconds: options.frameCount / FPS,
        fps: FPS,
        frameCount: options.frameCount,
        frameTime: `frame k shows the virtual time k/${FPS} s after the segment start; every frame advances exactly 1/${FPS} s`,
        format: options.format,
        width: format.width,
        height: format.height,
        dpr: 1,
        framing: meta.framing ?? null,
        camera: options.camera,
        preset: options.preset,
        presetSource: preset.presetSource,
        quality: preset.quality,
        // The game's own quality after construction (perf-capture environment()): what actually rendered.
        effectiveQuality: meta.quality ?? null,
        weather: options.weather,
        visualsV2: options.visualsV2,
        seed: options.seed,
        warmupFrames: options.warmup,
        gpuMode: options.gpu,
        renderer: meta.gpu ?? null,
        userAgent: meta.userAgent ?? null,
        drawingBuffer: meta.drawingBuffer ?? null,
        composer: meta.composer ?? null,
        car: meta.car ?? null,
        carModels: meta.models ?? null,
        settled: meta.settled ?? null,
        pageClockMaxErrorMs,
        ffmpeg: line,
        frames,
    };
    writeFileSync(join(out, 'frames.json'), `${JSON.stringify(listing, null, 2)}\n`);
    writeFileSync(join(out, 'ffmpeg.txt'), `${line}\n`);

    return { out, frames, ffmpeg: line, framing: meta.framing ?? null, listing };
}

async function main() {
    const options = resolveClipOptions(process.argv.slice(2));
    assertTrackAssets(options.track);
    const format = FORMATS[options.format];
    console.log(`rendering ${options.frameCount} frames (${options.frameCount / FPS} s) of ${options.track} at ${format.width}×${format.height}, ${options.preset}, ${options.camera}; the first run builds the harness (cached afterwards)`);
    const clip = await renderClip(options);
    const distinct = new Set(clip.frames.map((frame) => frame.sha1)).size;
    const framing = clip.framing?.result === 'NOT SUPPORTED'
        ? `NOT SUPPORTED (this build has no game.setCaptureFraming: the plain ${options.camera} at ${format.width}×${format.height})`
        : clip.framing?.result === 'applied' ? clip.framing.asked : 'none (landscape)';
    console.log('');
    console.log(`Padok ad clip · ${options.label} · ${clip.listing.renderer ?? '?'}`);
    console.log(`  ${options.track} from ${(options.from * 100).toFixed(1)} % of the lap: ${clip.frames.length} frames at ${FPS} Hz, frame k at k/${FPS} s; ${distinct} distinct`);
    console.log(`  framing: ${framing}`);
    console.log(`  frames:  ${join(clip.out, clip.frames[0].file)} … ${clip.frames.at(-1).file}`);
    console.log(`  list:    ${join(clip.out, 'frames.json')}`);
    const { settled, presetSource, car, carModels } = clip.listing;
    console.log(`  car:     ${car?.p26 === true ? 'Padok P26' : 'NOT CONFIRMED (this build does not report game.carModelFallback)'}; ${carModels?.length ? carModels.join(', ') : 'no /game-models/ request seen'}`);
    if (settled?.afterLoad !== true || settled?.beforeFrames !== true) {
        console.log(`  WARNING: the page's network never went quiet (${JSON.stringify(settled)}): a second render may not repeat these bytes`);
    }
    if (presetSource !== 'Index.vue') {
        console.log(`  WARNING: the preset came from ${presetSource}, not Index.vue's QUALITY_PRESETS`);
    }
    if (options.visualsV2) {
        console.log('  NOTE: with --visuals-v2 the same bytes on a second render are NOT CONFIRMED (the exposure meter reads the GPU back asynchronously)');
    }
    console.log(`\nThe tool runs no ffmpeg. Inside ${clip.out} (ffmpeg.txt):\n  ${clip.ffmpeg}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
