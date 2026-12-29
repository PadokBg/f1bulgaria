/**
 * The clip recorder and its painter (resources/js/game/clipRecorder.js, step 7
 * W4.8–W4.9) on stubbed browser globals, plus a dependency-free MP4 box reader.
 *
 *   node scripts/game/clip-recorder-selftest.mjs
 *   node scripts/game/clip-recorder-selftest.mjs --check-mp4=<file> [--expect-audio]
 *
 * The checks: the MIME order and its fallbacks (a stubbed isTypeSupported, a
 * throwing constructor or start(), an encoder error before the first chunk),
 * the bitrate and frame rate by the recorded frame, the audio track only when
 * one is given (and never stopped here), the burn-in on and off with Game's
 * onFrame hook, one painter for clips and photos, and never a reject.
 *
 * E-4's fix rounds (22.12.2026): the throwaway recording before a page's first
 * clip (never kept, no longer than a second, cancelled when the player leaves
 * or the graphics context is lost), the strip at the top of a capture's chase,
 * and Game's side of a clip on Game.js's own code (cut from the file under
 * test, as cockpit-load-selftest does): the official time with three lit chips
 * from the line to the clip's end, also after the player has left the replay,
 * a seek back that is no finish, and the player who leaves. The name the page
 * gives the strip, on the page's own code: a lap that is not official says so.
 *
 * The CLI mode reads a recorded clip (EVIDENCE E-4 runs it on the lab's MP4s):
 * the top-level boxes, and per track the handler, the sample count (frames),
 * the duration and the bitrate, with the video's codec string and size. A
 * MediaRecorder frame count is not the requested rate times the length (the
 * 15.12 probe dropped frames at 60 fps), so it is counted in the file. Exit 0
 * only with a 'vide' track (and a 'soun' one with --expect-audio), 1 when
 * the file lacks one, 2 when it is not a readable MP4.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CAPTURE_FORMATS, STORIES_CHROME_BOTTOM, STORIES_CHROME_TOP } from '../../resources/js/game/creativeCapture.js';
import { photoBlob, recordClip } from '../../resources/js/game/clipRecorder.js';

// ── The MP4 box reader (ISO BMFF) ───────────────────────────────────────────

const fourcc = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/**
 * The boxes in [start, end): a 32-bit size and a type; size 1 = a 64-bit
 * largesize after the type, size 0 = to the end of the range. A size under
 * its own header or past the end is a broken or truncated file.
 */
function boxesIn(view, start, end) {
    const list = [];
    let at = start;
    while (at < end) {
        if (end - at < 8) {
            throw new Error(`truncated box header at byte ${at}`);
        }
        let size = view.getUint32(at);
        const type = fourcc(view, at + 4);
        let header = 8;
        if (size === 1) {
            if (end - at < 16) {
                throw new Error(`truncated largesize of '${type}' at byte ${at}`);
            }
            size = Number(view.getBigUint64(at + 8));
            header = 16;
        } else if (size === 0) {
            size = end - at;
        }
        if (size < header || at + size > end) {
            throw new Error(`box '${type}' at byte ${at} claims ${size} B, ${end - at} B left`);
        }
        list.push({ type, start: at, body: at + header, end: at + size });
        at += size;
    }
    return list;
}

/** The video sample entry's codec string (avc1.PPCCLL from avcC) and coded size, as far as they can be read. */
function sampleEntry(view, stsd) {
    try {
        const entry = boxesIn(view, stsd.body + 8, stsd.end)[0];
        if (!entry) {
            return { codec: null };
        }
        if (entry.type !== 'avc1' && entry.type !== 'avc3') {
            return { codec: entry.type };
        }
        // VisualSampleEntry: 8 B SampleEntry, 16 B, width and height, then 50 B more before the child boxes.
        const avcC = boxesIn(view, entry.body + 78, entry.end).find((box) => box.type === 'avcC');
        const hex = avcC
            ? [1, 2, 3].map((offset) => view.getUint8(avcC.body + offset).toString(16).padStart(2, '0')).join('')
            : null;
        return { codec: hex ? `${entry.type}.${hex}` : entry.type, width: view.getUint16(entry.body + 24), height: view.getUint16(entry.body + 26) };
    } catch {
        return { codec: null };
    }
}

/**
 * What an MP4 holds: the top-level box types, and per track its id, handler
 * ('vide', 'soun', …), codec, samples (= frames for video), timescale ticks
 * and sample bytes, summed over the progressive tables (stts/stsz) and every
 * fragment (moof/traf/trun with tfhd and trex defaults). Throws on a file that
 * is not one: no ftyp, no moov, a broken or truncated box.
 *
 * @param {Uint8Array} bytes
 */
export function readMp4(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const top = boxesIn(view, 0, view.byteLength);
    const ftyp = top.find((box) => box.type === 'ftyp');
    const moov = top.find((box) => box.type === 'moov');
    if (!ftyp || top[0] !== ftyp) {
        throw new Error('no ftyp box first: not an MP4');
    }
    if (!moov) {
        throw new Error('no moov box');
    }
    const kids = (box, type) => (box ? boxesIn(view, box.body, box.end).filter((child) => child.type === type) : []);
    const kid = (box, type) => kids(box, type)[0] ?? null;
    const v1 = (box) => view.getUint8(box.body) === 1;

    const defaults = new Map();
    for (const trex of kids(kid(moov, 'mvex'), 'trex')) {
        defaults.set(view.getUint32(trex.body + 4), { duration: view.getUint32(trex.body + 12), size: view.getUint32(trex.body + 16) });
    }

    const tracks = [];
    for (const trak of kids(moov, 'trak')) {
        const tkhd = kid(trak, 'tkhd');
        const mdia = kid(trak, 'mdia');
        const mdhd = kid(mdia, 'mdhd');
        const hdlr = kid(mdia, 'hdlr');
        if (!tkhd || !mdhd || !hdlr) {
            throw new Error('a trak without tkhd, mdhd or hdlr');
        }
        const stbl = kid(kid(mdia, 'minf'), 'stbl');
        const track = {
            id: view.getUint32(tkhd.body + (v1(tkhd) ? 20 : 12)),
            // hdlr: version and flags, pre_defined, then the handler type.
            handler: fourcc(view, hdlr.body + 8),
            timescale: view.getUint32(mdhd.body + (v1(mdhd) ? 20 : 12)),
            samples: 0,
            ticks: 0,
            bytes: 0,
            ...(kid(stbl, 'stsd') ? sampleEntry(view, kid(stbl, 'stsd')) : { codec: null }),
        };
        const stts = kid(stbl, 'stts');
        if (stts) {
            const entries = view.getUint32(stts.body + 4);
            if (stts.body + 8 + entries * 8 > stts.end) {
                throw new Error('stts runs past its box');
            }
            for (let i = 0; i < entries; i++) {
                track.ticks += view.getUint32(stts.body + 8 + i * 8) * view.getUint32(stts.body + 12 + i * 8);
            }
        }
        const stsz = kid(stbl, 'stsz');
        if (stsz) {
            const size = view.getUint32(stsz.body + 4);
            const count = view.getUint32(stsz.body + 8);
            track.samples += count;
            if (size !== 0) {
                track.bytes += size * count;
            } else {
                if (stsz.body + 12 + count * 4 > stsz.end) {
                    throw new Error('stsz runs past its box');
                }
                for (let i = 0; i < count; i++) {
                    track.bytes += view.getUint32(stsz.body + 12 + i * 4);
                }
            }
        }
        tracks.push(track);
    }

    let fragments = 0;
    for (const moof of top.filter((box) => box.type === 'moof')) {
        fragments++;
        for (const traf of kids(moof, 'traf')) {
            const tfhd = kid(traf, 'tfhd');
            if (!tfhd) {
                throw new Error('a traf without tfhd');
            }
            const flags = view.getUint32(tfhd.body) & 0xffffff;
            const track = tracks.find((candidate) => candidate.id === view.getUint32(tfhd.body + 4));
            if (!track) {
                throw new Error(`a fragment of an unknown track ${view.getUint32(tfhd.body + 4)}`);
            }
            const fallback = defaults.get(track.id) ?? { duration: 0, size: 0 };
            let at = tfhd.body + 8 + (flags & 0x1 ? 8 : 0) + (flags & 0x2 ? 4 : 0);
            let duration = fallback.duration;
            let size = fallback.size;
            if (flags & 0x8) {
                duration = view.getUint32(at);
                at += 4;
            }
            if (flags & 0x10) {
                size = view.getUint32(at);
            }
            for (const trun of kids(traf, 'trun')) {
                const runFlags = view.getUint32(trun.body) & 0xffffff;
                const count = view.getUint32(trun.body + 4);
                let p = trun.body + 8 + (runFlags & 0x1 ? 4 : 0) + (runFlags & 0x4 ? 4 : 0);
                const record = 4 * [0x100, 0x200, 0x400, 0x800].filter((bit) => runFlags & bit).length;
                if (p + count * record > trun.end) {
                    throw new Error('trun runs past its box');
                }
                for (let i = 0; i < count; i++) {
                    let sampleDuration = duration;
                    let sampleSize = size;
                    if (runFlags & 0x100) {
                        sampleDuration = view.getUint32(p);
                        p += 4;
                    }
                    if (runFlags & 0x200) {
                        sampleSize = view.getUint32(p);
                        p += 4;
                    }
                    p += (runFlags & 0x400 ? 4 : 0) + (runFlags & 0x800 ? 4 : 0);
                    track.samples++;
                    track.ticks += sampleDuration;
                    track.bytes += sampleSize;
                }
            }
        }
    }

    return {
        brand: fourcc(view, ftyp.body),
        boxes: top.map((box) => box.type),
        fragments,
        tracks: tracks.map((track) => ({ ...track, seconds: track.timescale > 0 ? track.ticks / track.timescale : 0 })),
    };
}

/**
 * The CLI: one file, its facts as lines, and the exit code.
 *
 * @param {string[]} args
 * @returns {{code: 0|1|2, lines: string[]}}
 */
export function checkMp4Cli(args) {
    const file = args.find((arg) => arg.startsWith('--check-mp4='))?.slice('--check-mp4='.length);
    const expectAudio = args.includes('--expect-audio');
    if (!file) {
        return { code: 2, lines: ['usage: --check-mp4=<file> [--expect-audio]'] };
    }
    let facts;
    let size;
    try {
        const bytes = readFileSync(file);
        size = bytes.length;
        facts = readMp4(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } catch (error) {
        return { code: 2, lines: [`${file}: NOT A READABLE MP4: ${error.message}`] };
    }
    const lines = [`${file}: ${size} B, brand ${facts.brand}, top level ${facts.boxes.join(' ')}${facts.fragments ? ` (${facts.fragments} fragments)` : ''}`];
    for (const track of facts.tracks) {
        const kbps = track.seconds > 0 ? Math.round((track.bytes * 8) / track.seconds / 1000) : 0;
        const rate = track.handler === 'vide' && track.seconds > 0 ? `, ${(track.samples / track.seconds).toFixed(1)} fps` : '';
        const frame = track.width ? ` ${track.width}×${track.height}` : '';
        lines.push(`track ${track.id} ${track.handler} ${track.codec ?? '?'}${frame}: ${track.samples} samples, ${track.seconds.toFixed(2)} s${rate}, ${kbps} kbps`);
    }
    const handlers = facts.tracks.map((track) => track.handler);
    lines.push(`handlers: ${handlers.join(',') || '(none)'}`);
    const missing = [!handlers.includes('vide') && 'vide', expectAudio && !handlers.includes('soun') && 'soun'].filter(Boolean);
    lines.push(missing.length ? `FAIL: no ${missing.join(' and no ')} track` : `OK: vide${expectAudio ? ' + soun' : ''}`);
    return { code: missing.length ? 1 : 0, lines };
}

const cliArgs = process.argv.slice(2);
if (cliArgs.some((arg) => arg.startsWith('--check-mp4'))) {
    const { code, lines } = checkMp4Cli(cliArgs);
    console.log(lines.join('\n'));
    process.exit(code);
}

// ── Stubbed browser ────────────────────────────────────────────────────────

let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`✓ ${name}`);
}

const CLIP_TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9', 'video/webm'];
const AUDIO_CODEC = /mp4a|opus/;

const realSetTimeout = globalThis.setTimeout;
const later = (fn) => realSetTimeout(fn, 0);

/** The recorder's stop timers: the delay asked, run at once, or kept while a check holds them. */
const stopDelays = [];
let heldStops = null;
globalThis.setTimeout = (fn, delay) => {
    stopDelays.push(delay);
    return heldStops ? heldStops.push(fn) : later(fn);
};

let now = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });

/** The throwaway's watch: each turn moves the clock on by its delay, one task a turn. */
const watches = new Set();
globalThis.setInterval = (fn, delay) => {
    const watch = {};
    const turn = () => {
        if (watches.has(watch)) {
            now += delay;
            fn();
            later(turn);
        }
    };
    watches.add(watch);
    later(turn);
    return watch;
};
globalThis.clearInterval = (watch) => watches.delete(watch);

class FakeTrack {
    constructor(kind) {
        this.kind = kind;
        this.stopped = false;
    }

    stop() {
        this.stopped = true;
    }
}

class FakeStream {
    constructor(tracks) {
        this.tracks = [...tracks];
    }

    getTracks() {
        return [...this.tracks];
    }

    getVideoTracks() {
        return this.tracks.filter((track) => track.kind === 'video');
    }

    addTrack(track) {
        if (!this.tracks.includes(track)) {
            this.tracks.push(track);
        }
    }
}

/** What the next recorders do, by mimeType ('' = no mimeType). */
const behaviour = { supported: new Set(CLIP_TYPES), asked: [], ctorThrows: new Set(), startThrows: new Set(), errorFirst: new Set(), errorLater: new Set() };
const recorders = [];

class FakeRecorder {
    static isTypeSupported(type) {
        behaviour.asked.push(type);
        return behaviour.supported.has(type);
    }

    constructor(stream, options = {}) {
        const key = options.mimeType ?? '';
        if (behaviour.ctorThrows.has(key)) {
            throw new Error('NotSupportedError (stub)');
        }
        this.stream = stream;
        this.options = options;
        this.key = key;
        this.state = 'inactive';
        this.mimeType = options.mimeType ?? 'video/x-default';
        recorders.push(this);
    }

    start(timeslice) {
        if (behaviour.startThrows.has(this.key)) {
            throw new Error('NotSupportedError (stub)');
        }
        this.timeslice = timeslice;
        this.state = 'recording';
        this.startedAt = now;
        later(() => {
            if (behaviour.errorFirst.has(this.key)) {
                this.#fail();
                return;
            }
            this.ondataavailable?.({ data: new Blob(['first']) });
            if (behaviour.errorLater.has(this.key)) {
                this.#fail();
            }
        });
    }

    // As the spec orders it: error, then the last dataavailable, then stop.
    #fail() {
        this.state = 'inactive';
        this.onerror?.({ error: { name: 'UnknownError' } });
        this.ondataavailable?.({ data: new Blob([]) });
        this.onstop?.();
    }

    stop() {
        if (this.state === 'inactive') {
            return;
        }
        this.state = 'inactive';
        this.ranFor = now - this.startedAt;
        later(() => {
            this.ondataavailable?.({ data: new Blob(['last']) });
            this.onstop?.();
        });
    }
}

const resetBehaviour = () => {
    behaviour.supported = new Set(CLIP_TYPES);
    behaviour.asked = [];
    behaviour.ctorThrows = new Set();
    behaviour.startThrows = new Set();
    behaviour.errorFirst = new Set();
    behaviour.errorLater = new Set();
    recorders.length = 0;
    stopDelays.length = 0;
};

const round = (value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value);

/** A 2D context that logs every draw call and state change; reading pixels back throws. */
class FakeContext {
    constructor(canvas, options) {
        this.canvas = canvas;
        this.options = options;
        this.calls = [];
        this.state = { fillStyle: '#000000', font: '10px sans-serif', textAlign: 'start' };
    }

    set fillStyle(value) {
        this.calls.push(['fillStyle', value]);
        this.state.fillStyle = value;
    }

    get fillStyle() {
        return this.state.fillStyle;
    }

    set font(value) {
        this.calls.push(['font', value]);
        this.state.font = value;
    }

    get font() {
        return this.state.font;
    }

    set textAlign(value) {
        this.calls.push(['textAlign', value]);
        this.state.textAlign = value;
    }

    get textAlign() {
        return this.state.textAlign;
    }

    drawImage(image, ...args) {
        this.calls.push(['drawImage', image.role, ...args.map(round)]);
    }

    fillRect(...args) {
        this.calls.push(['fillRect', ...args.map(round)]);
    }

    clearRect(...args) {
        this.calls.push(['clearRect', ...args.map(round)]);
    }

    fillText(text, ...args) {
        this.calls.push(['fillText', text, ...args.map(round)]);
    }

    measureText(text) {
        return { width: text.length * 10 };
    }

    getImageData() {
        throw new Error('the painter read pixels back');
    }
}

const contexts = [];
const made = [];

function fakeCanvas(role, width = 0, height = 0) {
    const canvas = {
        role,
        width,
        height,
        captures: [],
        blobArgs: null,
        getContext(kind, options) {
            assert.equal(kind, '2d');
            const context = new FakeContext(canvas, options);
            contexts.push(context);
            return context;
        },
        captureStream(fps) {
            canvas.captures.push(fps);
            return new FakeStream([new FakeTrack('video')]);
        },
        toBlob(callback, type, quality) {
            canvas.blobArgs = [type, quality];
            later(() => callback(canvas.width > 0 && canvas.height > 0 ? new Blob([`${canvas.role} ${canvas.width}x${canvas.height}`], { type }) : null));
        },
    };
    return canvas;
}

globalThis.document = {
    createElement(tag) {
        assert.equal(tag, 'canvas');
        const canvas = fakeCanvas('2d');
        made.push(canvas);
        return canvas;
    },
};
globalThis.MediaRecorder = FakeRecorder;

const SECTORS = [{ ms: 30000, state: 'purple' }, { ms: 31000, state: 'green' }, { ms: 29000, state: 'yellow' }];

/** A burn-in as Game hands it over, with its hook calls kept. */
function burnInFor(lap = { lapMs: 45000, sector: 1 }, extra = {}) {
    const hooks = [];
    return {
        hooks,
        burnIn: { name: 'Иван П.', sectors: SECTORS, clock: () => lap, onFrame: (paint) => hooks.push(paint), ...extra },
    };
}

/** The recorded canvas of the last recording, through its first recorder's stream. */
const lastRecorder = () => recorders.at(-1);

let pages = 0;
/** The recorder as a page that has recorded nothing yet loads it: a module instance of its own. */
const coldPage = () => import(`../../resources/js/game/clipRecorder.js?page=${++pages}`);

// ── Checks ─────────────────────────────────────────────────────────────────

await check('a page\'s first clip: a throwaway of the same picture and sound first, for 0.9 s, nothing of it kept, its time not the clip\'s; the next clip records at once', async () => {
    resetBehaviour();
    const page = await coldPage();
    const audio = new FakeTrack('audio');
    const source = fakeCanvas('source', 720, 1280);
    const { hooks, burnIn } = burnInFor();
    now = 5000;
    const blob = await page.recordClip(source, 12, audio, burnIn);
    assert.equal(recorders.length, 2, 'the throwaway, then the clip');
    const [throwaway, clip] = recorders;
    assert.ok(throwaway.ranFor >= 750 && throwaway.ranFor <= 1000, `the throwaway ran ${throwaway.ranFor} ms`);
    assert.deepEqual(throwaway.options, clip.options, 'the same type and bitrates');
    assert.deepEqual(throwaway.stream.getTracks().map((track) => track.kind), ['video', 'audio'], 'the sound\'s encoder opens too');
    assert.deepEqual(made.at(-1).captures, [60, 60], 'both on the painter\'s canvas');
    assert.equal(await blob.text(), 'firstlast', 'the clip\'s own chunks alone');
    assert.deepEqual(stopDelays, [12000], 'the clip has its whole length');
    assert.ok(throwaway.stream.getVideoTracks()[0].stopped, 'the throwaway\'s canvas track is stopped');
    assert.equal(audio.stopped, false, 'the sound\'s track is not');
    assert.equal(typeof hooks[0], 'function');
    assert.deepEqual(hooks, [hooks[0], hooks[0], null], 'Game takes the paint, takes it again where the clip begins, gives it back at the end');

    resetBehaviour();
    const second = burnInFor();
    assert.equal(await (await page.recordClip(source, 12, audio, second.burnIn)).text(), 'firstlast');
    assert.equal(recorders.length, 1, 'the encoder is open: no second throwaway');
    assert.equal(second.hooks.length, 2);

    // The clean plate too, and a hook that fails when it is handed the paint again still gets its clip.
    resetBehaviour();
    assert.ok((await (await coldPage()).recordClip(source, 15)) instanceof Blob);
    assert.equal(recorders.length, 2);
    resetBehaviour();
    const sticky = burnInFor();
    let calls = 0;
    sticky.burnIn.onFrame = () => {
        if (++calls > 1) {
            throw new Error('hook');
        }
    };
    assert.ok((await (await coldPage()).recordClip(source, 12, null, sticky.burnIn)) instanceof Blob);
    now = 0;
});

await check('the player leaves during the throwaway: it stops at the next look, no clip begins, null; the page stays cold', async () => {
    for (const after of [0, 200]) {
        resetBehaviour();
        const page = await coldPage();
        const audio = new FakeTrack('audio');
        const { hooks, burnIn } = burnInFor();
        now = 0;
        assert.equal(await page.recordClip(fakeCanvas('source', 720, 1280), 12, audio, burnIn, () => now > after), null);
        assert.equal(recorders.length, 1, 'only the throwaway');
        assert.ok(lastRecorder().ranFor <= after + 100, `gone after ${after} ms, stopped after ${lastRecorder().ranFor}`);
        assert.equal(lastRecorder().state, 'inactive');
        assert.ok(lastRecorder().stream.getVideoTracks()[0].stopped);
        assert.equal(audio.stopped, false);
        assert.equal(hooks.at(-1), null, 'Game has its paint back');
        assert.equal(watches.size, 0, 'no watch is left');

        resetBehaviour();
        assert.ok((await page.recordClip(fakeCanvas('source', 720, 1280), 12, audio)) instanceof Blob);
        assert.equal(recorders.length, 2, 'the next first clip warms up again');
    }
    now = 0;
});

await check('a cold page whose encoder refuses: the throwaway falls to the next type, the clip records in the one that ran', async () => {
    resetBehaviour();
    behaviour.errorFirst.add(CLIP_TYPES[0]);
    behaviour.ctorThrows.add(CLIP_TYPES[1]);
    const page = await coldPage();
    const blob = await page.recordClip(fakeCanvas('source', 720, 1280), 12, new FakeTrack('audio'));
    assert.deepEqual(recorders.map((recorder) => recorder.key), [CLIP_TYPES[0], CLIP_TYPES[2], CLIP_TYPES[2]]);
    assert.equal(blob.type, CLIP_TYPES[2]);
    assert.deepEqual(stopDelays, [12000]);

    // Nothing records: null, as on a warm page.
    resetBehaviour();
    behaviour.supported = new Set();
    behaviour.errorFirst.add('');
    assert.equal(await (await coldPage()).recordClip(fakeCanvas('source', 720, 1280), 12), null);
    assert.equal(recorders.length, 1);
    now = 0;
});

// The checks below read one recording a clip: this page's encoder is open from here on.
resetBehaviour();
await recordClip(fakeCanvas('source', 720, 1280), 12);

await check('CLIP_TYPES is the pinned W4.8 order (GamePageTest pins the same line)', () => {
    const source = readFileSync(new URL('../../resources/js/game/clipRecorder.js', import.meta.url), 'utf8');
    assert.ok(source.includes(`const CLIP_TYPES = [${CLIP_TYPES.map((type) => `'${type}'`).join(', ')}];`));
    assert.doesNotMatch(source, /^\s*import\s/m, 'clipRecorder.js imports nothing (a lazy chunk of its own)');
    assert.doesNotMatch(source, /\bimport\s*\(/);
    assert.doesNotMatch(source, /getImageData|willReadFrequently|console\./);
    assert.doesNotMatch(source, /\bF1\b|hronometar|Хронометър/);
});

await check('MIME order with audio: all supported → the first; each removed in turn → the next; then the default', async () => {
    for (let removed = 0; removed <= CLIP_TYPES.length; removed++) {
        resetBehaviour();
        behaviour.supported = new Set(CLIP_TYPES.slice(removed));
        const blob = await recordClip(fakeCanvas('source', 720, 1280), 12, new FakeTrack('audio'));
        assert.ok(blob instanceof Blob);
        assert.equal(recorders.length, 1);
        assert.equal(lastRecorder().options.mimeType, CLIP_TYPES[removed], `${removed} removed`);
        assert.equal(blob.type, CLIP_TYPES[removed] ?? 'video/x-default');
    }
});

await check('MIME order without audio: the audio-codec types are never asked for nor used', async () => {
    const videoOnly = CLIP_TYPES.filter((type) => !AUDIO_CODEC.test(type));
    assert.deepEqual(videoOnly, ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm']);
    for (let removed = 0; removed <= videoOnly.length; removed++) {
        resetBehaviour();
        behaviour.supported = new Set(CLIP_TYPES.filter((type) => !videoOnly.slice(0, removed).includes(type)));
        await recordClip(fakeCanvas('source', 720, 1280), 12);
        assert.equal(lastRecorder().options.mimeType, videoOnly[removed], `${removed} removed`);
        assert.ok(behaviour.asked.every((type) => !AUDIO_CODEC.test(type)), `asked ${behaviour.asked.join(' | ')}`);
        assert.ok(recorders.every((recorder) => !AUDIO_CODEC.test(recorder.options.mimeType ?? '')));
    }
});

await check('bitrate and frame rate follow the recorded frame: 720×1280 6 Mbps at 60, 1080×1920 12 Mbps at 30', async () => {
    const cases = [
        // [source w, h, burn-in extra or null, recorded w×h, fps, video bps]
        [720, 1280, null, '720x1280', 60, 6000000],
        [1080, 1920, null, '1080x1920', 30, 12000000],
        [1080, 1350, null, '1080x1350', 30, 12000000],
        [1280, 720, null, '1280x720', 60, 6000000],
        [585, 1266, null, '585x1266', 60, 6000000],
        [1920, 1080, null, '1920x1080', 30, 12000000],
        [1080, 1920, {}, '720x1280', 60, 6000000],
        [2560, 1440, {}, '1280x720', 60, 6000000],
        [585, 1266, {}, '586x1266', 60, 6000000],
        [1080, 1920, { fullSize: true }, '1080x1920', 30, 12000000],
        [1080, 1350, { fullSize: true }, '1080x1350', 30, 12000000],
    ];
    for (const [width, height, extra, recorded, fps, bps] of cases) {
        resetBehaviour();
        const source = fakeCanvas('source', width, height);
        const { burnIn } = burnInFor(undefined, extra ?? {});
        await recordClip(source, 12, null, extra ? burnIn : null);
        const captured = extra ? made.at(-1) : source;
        const label = `${width}×${height}${extra ? ` burn-in${extra.fullSize ? ' fullSize' : ''}` : ''}`;
        assert.equal(`${captured.width}x${captured.height}`, recorded, label);
        assert.deepEqual(captured.captures, [fps], `${label}: captureStream(${fps})`);
        assert.equal(lastRecorder().options.videoBitsPerSecond, bps, label);
        assert.ok(!('audioBitsPerSecond' in lastRecorder().options), `${label}: no audio bitrate without audio`);
    }
    resetBehaviour();
    await recordClip(fakeCanvas('source', 720, 1280), 12, new FakeTrack('audio'));
    assert.equal(lastRecorder().options.audioBitsPerSecond, 128000, 'with audio: 128 kbps');
    assert.equal(lastRecorder().options.videoBitsPerSecond, 6000000);
    assert.equal(lastRecorder().timeslice, 1000);
});

await check('the audio track: recorded only when given, never stopped (also across a fallback); the canvas track is', async () => {
    resetBehaviour();
    await recordClip(fakeCanvas('source', 720, 1280), 12);
    assert.deepEqual(lastRecorder().stream.getTracks().map((track) => track.kind), ['video']);

    resetBehaviour();
    const audio = new FakeTrack('audio');
    behaviour.errorFirst.add(CLIP_TYPES[0]);
    const blob = await recordClip(fakeCanvas('source', 720, 1280), 12, audio);
    assert.equal(blob.type, CLIP_TYPES[1], 'fell back to the next type');
    assert.equal(recorders.length, 2);
    for (const recorder of recorders) {
        assert.deepEqual(recorder.stream.getTracks().map((track) => track.kind), ['video', 'audio']);
        assert.equal(recorder.stream.getTracks()[1], audio, 'the very track the sound gave');
        assert.ok(recorder.stream.getVideoTracks()[0].stopped, 'each attempt stops its canvas track');
    }
    assert.equal(audio.stopped, false, 'the sound releases its own tap (sound.releaseTap)');
});

await check('burn-in on: the painter\'s canvas is recorded, onFrame gets the paint, then null on stop', async () => {
    resetBehaviour();
    const source = fakeCanvas('source', 720, 1280);
    const { hooks, burnIn } = burnInFor();
    const pending = recordClip(source, 12, null, burnIn);
    assert.equal(hooks.length, 1, 'registered at once');
    assert.equal(typeof hooks[0], 'function');
    hooks[0]();
    const blob = await pending;
    assert.ok(blob instanceof Blob);
    assert.deepEqual(source.captures, [], 'the WebGL canvas itself is not captured');
    assert.deepEqual(made.at(-1).captures, [60], 'the 2D canvas is');
    assert.equal(hooks.at(-1), null, 'handed null when the recording ends');
    assert.equal(hooks.length, 2);
});

await check('burn-in: onFrame is handed null on a failure too, and the clip is null', async () => {
    resetBehaviour();
    behaviour.supported = new Set();
    behaviour.errorFirst.add('');
    const { hooks, burnIn } = burnInFor();
    assert.equal(await recordClip(fakeCanvas('source', 720, 1280), 12, null, burnIn), null);
    assert.equal(hooks.at(-1), null);

    resetBehaviour();
    behaviour.errorLater.add(CLIP_TYPES[1]);
    const late = burnInFor();
    assert.equal(await recordClip(fakeCanvas('source', 720, 1280), 12, null, late.burnIn), null, 'an error after the first chunk: no fallback');
    assert.equal(recorders.length, 1);
    assert.equal(late.hooks.at(-1), null);
});

await check('burn-in off (null) or without a hook: the clean plate, the source canvas recorded, no onFrame', async () => {
    resetBehaviour();
    const source = fakeCanvas('source', 1080, 1920);
    const madeBefore = made.length;
    await recordClip(source, 15, null, null);
    assert.deepEqual(source.captures, [30]);
    assert.equal(made.length, madeBefore, 'no 2D canvas at all');

    resetBehaviour();
    const hookless = fakeCanvas('source', 720, 1280);
    await recordClip(hookless, 12, null, { name: 'x', sectors: SECTORS, clock: () => null });
    assert.deepEqual(hookless.captures, [60], 'no onFrame: nothing could paint, so the clean plate');
});

await check('the throttle paints at the recorded rate, not the screen\'s', async () => {
    const rates = [
        // [source, extra, render Hz, expected paints in one second (range)]
        [[720, 1280], {}, 60, [60, 60]],
        [[720, 1280], {}, 144, [70, 73]],
        [[1080, 1920], { fullSize: true }, 60, [30, 30]],
        [[1080, 1920], { fullSize: true }, 144, [36, 37]],
        [[1080, 1920], { fullSize: true }, 30, [30, 30]],
    ];
    for (const [[width, height], extra, hz, [low, high]] of rates) {
        resetBehaviour();
        const { hooks, burnIn } = burnInFor(undefined, extra);
        const pending = recordClip(fakeCanvas('source', width, height), 12, null, burnIn);
        const painted = contexts.at(-1);
        now = 0;
        for (let frame = 1; frame <= hz; frame++) {
            now = (frame * 1000) / hz;
            hooks[0]();
        }
        const paints = painted.calls.filter((call) => call[0] === 'drawImage' && call[1] === 'source').length;
        assert.ok(paints >= low && paints <= high, `${width}×${height} at ${hz} Hz: ${paints} paints`);
        await pending;
        now = 0;
    }
});

await check('one frame: the source, the static layer, three chips and the clock; no read-back, an opaque 2D canvas', async () => {
    resetBehaviour();
    const { hooks, burnIn } = burnInFor({ lapMs: 81234, sector: 2 });
    const pending = recordClip(fakeCanvas('source', 720, 1280), 12, null, burnIn);
    const [layer, main] = contexts.slice(-2);
    assert.deepEqual(main.options, { alpha: false });
    assert.equal(layer.options, undefined);
    const before = main.calls.length;
    hooks[0]();
    const frame = main.calls.slice(before).map((call) => call[0]);
    assert.deepEqual(frame, ['drawImage', 'drawImage', 'fillStyle', 'fillRect', 'fillStyle', 'fillRect', 'fillStyle', 'fillRect', 'fillStyle', 'fillText']);
    assert.deepEqual(main.calls[before], ['drawImage', 'source', 0, 0, 720, 1280]);
    assert.equal(main.calls[before + 1][1], '2d', 'the static layer');
    assert.equal(main.calls.at(-1)[1], '1:21.234', 'the running clock');
    now = 100;
    hooks[0]();
    now = 0;
    assert.equal(main.calls.filter((call) => call[0] === 'drawImage' && call[1] === 'source').length, 2);
    assert.equal(main.calls.filter((call) => call[0] === 'font').length, 1, 'the clock font is set once, not per frame');
    const statics = layer.calls.filter((call) => call[0] === 'fillText').map((call) => call[1]);
    assert.deepEqual(statics, ['Иван П.', 'Падок', '.', 'padok.bg/game']);
    const unit = 7.2;
    assert.deepEqual(layer.calls.find((call) => call[1] === 'Иван П.').slice(2), [3 * unit, 5 * unit, 60 * unit].map(round), 'the name has the room up to the brand');
    await pending;
});

await check('the burn-in faces: loaded as shareCard.js does, the static layer drawn again once they are; a failing font API is no error', async () => {
    const requests = [];
    let release;
    const ready = new Promise((resolve) => {
        release = resolve;
    });
    globalThis.document.fonts = {
        load(font, text) {
            requests.push([font, text]);
            return ready;
        },
    };
    const before = contexts.length;
    assert.ok(await photoBlob(fakeCanvas('source', 720, 1280), { name: 'Иван П.', sectors: SECTORS, clock: () => null }));
    const layer = contexts[before];
    const brand = (context) => context.calls.filter((call) => call[0] === 'fillText' && call[1] === 'Падок').length;
    assert.equal(brand(layer), 1, 'drawn at once: a photo cannot wait');
    assert.deepEqual(requests.map(([, text]) => text), ['Иван П.', 'Падок.', 'padok.bg/game', '-:.0123456789']);
    assert.match(requests[1][0], /^900 [\d.]+px "Exo 2", /);
    assert.match(requests[2][0], /^600 [\d.]+px Inter, /);
    release([]);
    await new Promise((resolve) => later(resolve));
    assert.equal(brand(layer), 2, 'drawn again once the faces are in');
    assert.equal(layer.calls.filter((call) => call[0] === 'clearRect').length, 2);

    globalThis.document.fonts = { load: () => Promise.reject(new Error('offline (stub)')) };
    const offline = contexts.length;
    assert.ok(await photoBlob(fakeCanvas('source', 720, 1280), { name: null, sectors: SECTORS, clock: () => null }));
    await new Promise((resolve) => later(resolve));
    assert.equal(brand(contexts[offline]), 1, 'a failed load leaves the layer as drawn');

    globalThis.document.fonts = {
        load() {
            throw new Error('SyntaxError (stub)');
        },
    };
    assert.ok(await photoBlob(fakeCanvas('source', 720, 1280), { name: null, sectors: SECTORS, clock: () => null }));
    delete globalThis.document.fonts;
});

await check('the sector chips light by the clock: the sector\'s end time, or the sectors passed when times are unknown', async () => {
    const PURPLE = '#e879f9';
    const GREEN = '#34d399';
    const YELLOW = '#fbbf24';
    const RUN = 'rgba(255,255,255,0.45)';
    const NEXT = 'rgba(255,255,255,0.18)';
    const cases = [
        [{ lapMs: 10000 }, SECTORS, [RUN, NEXT, NEXT], '0:10.000'],
        [{ lapMs: 45000 }, SECTORS, [PURPLE, RUN, NEXT], '0:45.000'],
        // At the second split: the time alone moves the running chip on.
        [{ lapMs: 61000 }, SECTORS, [PURPLE, GREEN, RUN], '1:01.000'],
        [{ lapMs: 60999, sector: 1 }, SECTORS, [PURPLE, RUN, NEXT], '1:00.999'],
        // The finish: the total time ends the last sector.
        [{ lapMs: 90000 }, SECTORS, [PURPLE, GREEN, YELLOW], '1:30.000'],
        // A replay past the line keeps every chip lit.
        [{ lapMs: 95000 }, SECTORS, [PURPLE, GREEN, YELLOW], '1:35.000'],
        // Unknown times: the sectors passed light their chips, the next one runs.
        [{ lapMs: null, sector: 2 }, [{ ms: null, state: 'green' }, { ms: null, state: 'none' }, { ms: null, state: 'yellow' }], [GREEN, '#ffffff', RUN], '-:--.---'],
        [{ lapMs: 40000 }, [{ ms: 30000, state: 'green' }, { ms: null, state: 'green' }, { ms: 20000, state: 'yellow' }], [GREEN, RUN, NEXT], '0:40.000'],
        [{ lapMs: null }, SECTORS, [NEXT, NEXT, NEXT], '-:--.---'],
    ];
    for (const [lap, sectors, colours, text] of cases) {
        const canvas = fakeCanvas('source', 720, 1280);
        const before = contexts.length;
        await photoBlob(canvas, { name: null, sectors, clock: () => lap });
        const main = contexts[before + 1];
        const fills = main.calls.filter((call) => call[0] === 'fillStyle').map((call) => call[1]);
        assert.deepEqual(fills.slice(0, 3), colours, JSON.stringify(lap));
        assert.equal(main.calls.at(-1)[1], text);
        assert.ok(!contexts[before].calls.some((call) => call[0] === 'fillText' && call[1] === null), 'no name: none printed');
    }
});

await check('a lap without a clock (a race\'s first): the brand alone on a short strip, no empty time and no chips; with a name the strip keeps its width', async () => {
    const unit = 7.2;
    for (const [name, wide] of [[null, 34], ['Иван П.', 92]]) {
        const before = contexts.length;
        assert.ok(await photoBlob(fakeCanvas('source', 720, 1280), { name, sectors: SECTORS, clock: () => null }));
        const [layer, main] = contexts.slice(before);
        assert.deepEqual(main.calls.map((call) => call[0]).filter((call) => call !== 'font'), ['drawImage', 'drawImage'], 'the picture and the strip');
        assert.deepEqual(layer.calls.filter((call) => call[0] === 'fillText').map((call) => call[1]), [name, 'Падок', '.', 'padok.bg/game'].filter(Boolean));
        assert.ok(Math.abs(layer.calls.find((call) => call[0] === 'fillRect')[3] - wide * unit) < 0.1, `${wide} units wide`);
    }
});

await check('three sectors passed light all three chips whatever the times say: every normal lap\'s, whose rounded sectors may add up to a millisecond more than the lap, and unknown ones', async () => {
    const lit = ['#e879f9', '#34d399', '#fbbf24'];
    const chipsOf = async (lap, times) => {
        const before = contexts.length;
        const sectors = times.map((ms, i) => ({ ms, state: ['purple', 'green', 'yellow'][i] }));
        await photoBlob(fakeCanvas('source', 720, 1280), { name: null, sectors, clock: () => lap });
        return contexts[before + 1].calls.filter((call) => call[0] === 'fillStyle').map((call) => call[1]).slice(0, 3);
    };
    const toMs = (ticks) => Math.round((ticks * 1000) / 120); // sim.js: 120 ticks a second, each time rounded on its own
    let over = 0;
    for (let n = 0; n < 27; n++) {
        const ticks = [3600 + (n % 3), 3700 + (Math.floor(n / 3) % 3), 3500 + Math.floor(n / 9)];
        const times = ticks.map(toMs);
        const lapMs = toMs(ticks[0] + ticks[1] + ticks[2]);
        over += times[0] + times[1] + times[2] > lapMs ? 1 : 0;
        assert.deepEqual(await chipsOf({ lapMs, sector: 3 }, times), lit, `${times.join(' + ')} for ${lapMs}`);
    }
    assert.ok(over > 0, `${over} of 27 laps whose sectors add up to more than the lap: by the clock alone the third chip never lights there`);
    assert.deepEqual(await chipsOf({ lapMs: 90000, sector: 3 }, [null, null, null]), lit);
});

await check('the strip hangs under the Story\'s own top bar when the clock says so (the Story chase), a clip\'s and a photo\'s; else where it was', async () => {
    const layerAt = (calls) => calls.filter((call) => call[0] === 'drawImage' && call[1] === '2d').at(-1).slice(2);
    const { height: story } = CAPTURE_FORMATS.story;
    for (const [width, height, extra] of [[720, 1280, {}], [1080, 1920, { fullSize: true }], [585, 1266, {}]]) {
        const unit = Math.min(width, height) / 100;
        const places = {};
        for (const top of [true, false]) {
            resetBehaviour();
            const lap = { lapMs: 45000, sector: -1, top };
            const { hooks, burnIn } = burnInFor(lap, extra);
            const pending = recordClip(fakeCanvas('source', width, height), 12, null, burnIn);
            const main = contexts.at(-1);
            hooks[0]();
            await pending;
            const [x, y] = layerAt(main.calls);
            assert.ok(Math.abs(x - 4 * unit) < 0.1);
            places[top] = y / made.at(-1).height;

            await photoBlob(fakeCanvas('source', width, height), { ...burnIn, onFrame: undefined });
            assert.ok(Math.abs(layerAt(contexts.at(-1).calls)[1] / height - places[top]) < 0.002, 'the photo as the clip');
        }
        const panel = (14 * unit) / height;
        assert.ok(places.true > STORIES_CHROME_TOP / story && places.true < STORIES_CHROME_TOP / story + 0.02, `${width}×${height}: ${(100 * places.true).toFixed(1)} % down, right under the ${(100 * STORIES_CHROME_TOP / story).toFixed(1)} % of the Story's bar`);
        assert.ok(places.true + panel < 0.3, 'and over with it in the sky, above the car');
        assert.ok(places.false + panel < 1 - STORIES_CHROME_BOTTOM / story && places.false > 0.7, `${width}×${height}: elsewhere above the reply bar, as before`);
    }
    // A camera switch while the clip runs takes the strip along, on the frame of the cut.
    resetBehaviour();
    const lap = { lapMs: 45000, top: false };
    const { hooks, burnIn } = burnInFor(lap);
    const pending = recordClip(fakeCanvas('source', 720, 1280), 12, null, burnIn);
    const main = contexts.at(-1);
    hooks[0]();
    const [, low] = layerAt(main.calls);
    lap.top = true;
    now = 100;
    hooks[0]();
    now = 0;
    assert.ok(layerAt(main.calls)[1] < low);
    await pending;
});

await check('one painter: a photo and a clip frame make the same draw calls (player and capture size)', async () => {
    for (const [width, height, extra] of [[720, 1280, {}], [1080, 1920, { fullSize: true }], [1280, 720, {}]]) {
        resetBehaviour();
        const lap = { lapMs: 52345, sector: 1 };
        const { hooks, burnIn } = burnInFor(lap, extra);
        const clipStart = contexts.length;
        const pending = recordClip(fakeCanvas('source', width, height), 12, null, burnIn);
        hooks[0]();
        const clipCalls = contexts.slice(clipStart).map((context) => context.calls);
        await pending;

        const photoStart = contexts.length;
        const photoCanvas = fakeCanvas('source', width, height);
        const blob = await photoBlob(photoCanvas, { name: 'Иван П.', sectors: SECTORS, clock: () => lap, ...extra });
        const photoCalls = contexts.slice(photoStart).map((context) => context.calls);
        assert.deepEqual(photoCalls, clipCalls, `${width}×${height}`);
        assert.match(await blob.text(), new RegExp(`^2d ${width}x${height}$`), 'the photo is the painted canvas');
        assert.deepEqual(made.at(-1).blobArgs, ['image/jpeg', 0.94]);
    }
});

await check('photoBlob: burn-in null is the plain canvas, as capturePhoto() was; it paints before anything async', async () => {
    const canvas = fakeCanvas('source', 1920, 1080);
    const before = contexts.length;
    const blob = await photoBlob(canvas, null);
    assert.equal(contexts.length, before, 'no painter');
    assert.equal(await blob.text(), 'source 1920x1080');
    assert.deepEqual(canvas.blobArgs, ['image/jpeg', 0.94]);

    const odd = fakeCanvas('source', 1365, 767);
    const pending = photoBlob(odd, { name: 'Иван П.', sectors: SECTORS, clock: () => null }, 'image/png');
    const main = contexts.at(-1);
    assert.ok(main.calls.some((call) => call[0] === 'drawImage' && call[1] === 'source'), 'painted synchronously, in the caller\'s task');
    assert.ok(made.at(-1).blobArgs, 'and copied (toBlob called) in that task too');
    assert.equal(await (await pending).text(), '2d 1365x767', 'a photo keeps the canvas size (odd sides too)');
});

await check('never a reject: no MediaRecorder, no canvas, no captureStream, a throwing captureStream, a throwing clock', async () => {
    resetBehaviour();
    delete globalThis.MediaRecorder;
    assert.equal(await recordClip(fakeCanvas('source', 720, 1280)), null);
    globalThis.MediaRecorder = FakeRecorder;
    assert.equal(await recordClip(null), null);
    assert.equal(await recordClip({}, 99), null);
    const throwing = { ...fakeCanvas('source', 720, 1280), captureStream() { throw new Error('SecurityError (stub)'); } };
    assert.equal(await recordClip(throwing, 12), null, 'every attempt throws, then the default: null');
    assert.equal(recorders.length, 0);

    resetBehaviour();
    const { hooks, burnIn } = burnInFor();
    burnIn.clock = () => {
        throw new Error('clock');
    };
    const pending = recordClip(fakeCanvas('source', 720, 1280), 12, null, burnIn);
    assert.doesNotThrow(() => hooks[0](), 'a paint error never reaches Game\'s loop');
    assert.ok((await pending) instanceof Blob);

    resetBehaviour();
    const sticky = burnInFor();
    sticky.burnIn.onFrame = () => {
        throw new Error('hook');
    };
    const clean = fakeCanvas('source', 720, 1280);
    assert.ok((await recordClip(clean, 12, null, sticky.burnIn)) instanceof Blob, 'a throwing hook: the clean plate');
    assert.deepEqual(clean.captures, [60]);

    assert.equal(await photoBlob(null, null), null);
    assert.equal(await photoBlob(fakeCanvas('source', 0, 0), { name: 'x', sectors: [], clock: () => null }), null, 'no pixels, no photo');
    assert.equal(await photoBlob({ width: 10, height: 10, toBlob() { throw new Error('SecurityError (stub)'); } }, null), null);
});

await check('the fallback chain: a throwing constructor, a throwing start(), an error before the first chunk', async () => {
    resetBehaviour();
    behaviour.ctorThrows.add(CLIP_TYPES[0]);
    behaviour.startThrows.add(CLIP_TYPES[1]);
    behaviour.errorFirst.add(CLIP_TYPES[2]);
    const audio = new FakeTrack('audio');
    const blob = await recordClip(fakeCanvas('source', 720, 1280), 12, audio);
    assert.equal(blob.type, CLIP_TYPES[3]);
    assert.deepEqual(recorders.map((recorder) => recorder.key), [CLIP_TYPES[1], CLIP_TYPES[2], CLIP_TYPES[3]]);
    assert.equal(audio.stopped, false);

    resetBehaviour();
    behaviour.supported = new Set();
    assert.ok((await recordClip(fakeCanvas('source', 720, 1280), 12)) instanceof Blob, 'nothing supported: the browser default');
    assert.equal(lastRecorder().options.mimeType, undefined);

    resetBehaviour();
    const saved = FakeRecorder.isTypeSupported;
    FakeRecorder.isTypeSupported = undefined;
    assert.ok((await recordClip(fakeCanvas('source', 720, 1280), 12)) instanceof Blob, 'no isTypeSupported: the default');
    FakeRecorder.isTypeSupported = saved;
});

await check('the length: 1..30 s, the default 12 s for a non-number', async () => {
    for (const [seconds, delay] of [[99, 30000], [0.2, 1000], [15, 15000], [Number.NaN, 12000], [undefined, 12000]]) {
        resetBehaviour();
        await recordClip(fakeCanvas('source', 720, 1280), seconds);
        assert.deepEqual(stopDelays, [delay], String(seconds));
    }
});

// ── Game's side, on Game.js's own code ────────────────────────────────────

/**
 * Game's clip members, cut from the Game.js under test (each from its signature line to its closing brace at the class's indent, the private names
 * made plain) and run as one class. What else they touch is `anything`: a stub that takes every call and every property. The class text is this
 * repository's own file, the code under test, never input from outside.
 */
const GAME = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8').split('\n');
const member = (head) => {
    const at = GAME.indexOf(`    ${head}`);
    assert.ok(at >= 0 && GAME.indexOf(`    ${head}`, at + 1) < 0, `Game.js has one member "${head}"`);
    return GAME.slice(at, GAME.indexOf('    }', at) + 1).join('\n');
};
const anything = new Proxy(function stub() {}, {
    get: (target, key) => (key === Symbol.toPrimitive ? () => 0 : anything),
    apply: () => anything,
    set: () => true,
});
const members = ['#replayFrame(dt) {', '#clipClock() {', '#exposureView() {', 'recordClip(seconds = 12, { burnIn = null } = {}) {', 'capturePhoto({ burnIn = null } = {}) {'].map(member);
const GameUnderTest = new Function('scope', `with (scope) { return class {\n${members.join('\n\n').replace(/#([A-Za-z_$][\w$]*)/g, '_$1')}\n}; }`)(new Proxy({}, {
    has: (target, name) => typeof name === 'string' && !(name in globalThis),
    get: (target, name) => (name === Symbol.unscopables ? undefined : anything),
}));

/** A director that loops over `frames` at 60 a second, as tvDirector.js does (its selftest: update() is true on the frame of the wrap, and only there). */
function loopingDirector(frames) {
    let t = 0;
    return {
        active: true,
        car: { ...anything, distance: 0, vForward: 50 },
        shot: { distance: 0, pan: 0, closing: 0 },
        drivetrain: { gear: 5, shifted: 0, visualRpm: 9000 },
        cutSerial: 1,
        onCar: false,
        cameraMode: () => 'tv',
        playbackSpeed: () => 1,
        progress: () => t / (frames - 1),
        seek: (fraction) => {
            t = fraction * (frames - 1);
        },
        update(dt) {
            t += dt * 60;
            const wrapped = t >= frames - 1;
            t -= wrapped ? frames - 1 : 0;
            return wrapped;
        },
    };
}

/** A Game in a replay of a lap of `lapMs`, on a page that has recorded nothing yet. */
async function gameInReplay(lapMs = 90000) {
    const page = await coldPage();
    const audio = new FakeTrack('audio');
    const released = [];
    const game = Object.assign(new GameUnderTest(), {
        canvas: fakeCanvas('source', 720, 1280),
        disposed: false,
        failed: false,
        warmedUp: true,
        resolutionPinned: false,
        replay: { attract: false, lapMs },
        replayView: 'tv',
        cameraMode: 'chase',
        clip: null,
        halo: { visible: false },
        chaseCamera: { framed: false, setDraft() {} },
        feed: { shiftLatched: () => 0 },
        tvDirector: loopingDirector(601),
        sound: { tapStream: () => audio, releaseTap: () => released.push(1), updateBroadcast() {}, muted: () => false },
        circuit: {},
        decorAnimations: [],
        trackGroup: { userData: {} },
        sun: {},
        hemisphere: {},
        carRig: { root: {} },
        lastCutSerial: 1,
        effectTime: 0,
        telemetryAccum: 0,
        _clipRecorder: async () => page,
        _render() {
            this.clip?.paint();
        },
    });
    // The rest of the frame (particles, lights, the broadcast mix …) is not the clip's.
    const own = Object.getPrototypeOf(game);
    Object.setPrototypeOf(own, new Proxy({}, { get: (target, key) => (typeof key === 'string' ? anything : undefined) }));
    return { game, page, audio, released };
}
const settle = async (turns = 40) => {
    for (let n = 0; n < turns; n++) {
        await new Promise((resolve) => later(resolve));
    }
};
/** What the strip said on each painted frame since `from`: the chips' colours and the clock. */
const stripsOf = (context, from) => {
    const rows = [];
    let fills = [];
    for (const call of context.calls.slice(from)) {
        if (call[0] === 'fillStyle') {
            fills.push(call[1]);
        } else if (call[0] === 'fillText') {
            rows.push([fills.slice(0, 3).map((colour) => ({ '#e879f9': 'P', '#34d399': 'G', '#fbbf24': 'Y', 'rgba(255,255,255,0.45)': 'r', 'rgba(255,255,255,0.18)': '-' })[colour]).join(''), call[1]]);
            fills = [];
        }
    }
    return rows;
};
/** The page's burn-in of a 90.000 s lap whose sectors, each rounded on its own, add up to 90.001. */
const CLIP_BURN_IN = { name: 'Иван П.', sectors: SECTORS.map((sector, i) => ({ ...sector, ms: sector.ms + (i === 2 ? 1 : 0) })) };

await check('Game: a clip over the line of a looping replay holds the official time with three lit chips to its end, also when the player leaves the replay; the next clip has the running lap again; a seek back is no finish', async () => {
    resetBehaviour();
    const { game, released } = await gameInReplay();
    const { tvDirector } = game;
    const step = () => {
        now += 1000 / 60;
        game._replayFrame(1 / 60);
    };
    heldStops = [];
    let blob;
    game.recordClip(12, { burnIn: CLIP_BURN_IN }).then((value) => {
        blob = value;
    });
    // The wrap falls into the throwaway: the clip that begins after it films the new lap.
    tvDirector.seek(0.9999);
    await settle(3);
    step();
    assert.ok(tvDirector.progress() < 0.01 && game.clip.lapMs, 'over the line while the encoder warms up');
    await settle();
    assert.equal(recorders.length, 2, 'the clip runs');
    assert.ok(!game.clip.lapMs, 'on a lap clock of its own');
    const main = contexts.at(-1);
    let from = main.calls.length;
    step();
    assert.match(stripsOf(main, from).at(-1)[1], /^0:00\./);

    // To the line, and on.
    tvDirector.seek(0.996);
    from = main.calls.length;
    for (let n = 0; n < 100; n++) {
        step();
    }
    const rows = stripsOf(main, from);
    const line = rows.findIndex(([, text]) => text === '1:30.000');
    assert.ok(line > 0 && line < 10, `the official time from frame ${line}`);
    assert.equal(rows[line - 1][0], 'PGr', 'before the line the third sector runs');
    assert.match(rows[line - 1][1], /^1:29\./);
    assert.ok(rows.slice(line).every(([chips, text]) => chips === 'PGY' && text === '1:30.000'), 'held with all three chips to the end');
    assert.ok(rows.length - line > 80);
    // The player leaves the replay with the clip still running: the time he drove stays on it.
    from = main.calls.length;
    const { replay } = game;
    Object.assign(game, { replay: null });
    tvDirector.active = false;
    now += 1000 / 60;
    game._render();
    assert.deepEqual(stripsOf(main, from), [['PGY', '1:30.000']], 'also after he has left the replay');
    Object.assign(game, { replay });
    tvDirector.active = true;
    heldStops.forEach((stop) => stop());
    await settle(6);
    assert.ok(blob instanceof Blob);
    assert.equal(game.clip, null);
    assert.equal(released.length, 1, 'the sound\'s tap is given back');
    const rest = tvDirector.progress();
    step();
    assert.notEqual(tvDirector.progress(), rest, 'the replay runs on while nothing records');

    // The next clip: a running lap; the player drags the replay back while it records.
    heldStops = [];
    blob = undefined;
    game.recordClip(12, { burnIn: CLIP_BURN_IN }).then((value) => {
        blob = value;
    });
    await settle(3);
    const next = contexts.at(-1);
    tvDirector.seek(0.9);
    step();
    tvDirector.seek(0.1);
    step();
    assert.deepEqual(stripsOf(next, 0).map(([chips]) => chips), ['PGr', 'r--'], 'a seek back is no finish');
    heldStops.forEach((stop) => stop());
    heldStops = null;
    await settle(6);
    assert.ok(blob instanceof Blob);
    now = 0;
});

await check('Game: a player who leaves the replay, or the game, and a lost graphics context, while the encoder warms up: no clip, and the sound has its tap back; left before the recorder\'s chunk is there: no recording at all', async () => {
    for (const leave of [(game) => { game.replay = null; }, (game) => { game.replay = { attract: true, lapMs: 1 }; }, (game) => { game.disposed = true; }, (game) => { game.failed = true; }]) {
        resetBehaviour();
        const { game, audio, released } = await gameInReplay();
        let blob;
        game.recordClip(12, { burnIn: CLIP_BURN_IN }).then((value) => {
            blob = value;
        });
        await settle(4);
        assert.equal(recorders.length, 1, 'the throwaway runs');
        leave(game);
        await settle(6);
        assert.equal(blob, null);
        assert.equal(recorders.length, 1, 'no clip began');
        assert.equal(lastRecorder().state, 'inactive');
        assert.deepEqual([game.clip, audio.stopped, released.length], [null, false, 1]);
    }
    // Gone while the recorder's chunk is still on its way.
    resetBehaviour();
    const { game } = await gameInReplay();
    const early = game.recordClip(12, { burnIn: CLIP_BURN_IN });
    game.replay = null;
    await settle(8);
    assert.equal(await early, null, 'left before the recorder was there');
    now = 0;
});

await check('Game: the strip goes to the top for the chase under a capture framing (9:16 and 4:5), for no other view, in a clip and in a photo', async () => {
    const { game } = await gameInReplay();
    const topOf = () => game._clipClock().top;
    assert.equal(topOf(), false);
    for (const [view, framed, halo, top] of [['chase', true, false, true], ['tv', true, false, false], ['chase', false, false, false], ['onboard', true, true, false]]) {
        Object.assign(game, { replayView: view, halo: { visible: halo } });
        game.chaseCamera.framed = framed;
        assert.equal(topOf(), top, `${view}, framed ${framed}`);
    }
    Object.assign(game, { replayView: 'chase', halo: { visible: false } });
    game.chaseCamera.framed = true;
    await game.capturePhoto({ burnIn: CLIP_BURN_IN });
    const [, , , y] = contexts.at(-1).calls.find((call) => call[0] === 'drawImage' && call[1] === '2d');
    assert.ok(y / 1280 < 0.2, 'the photo\'s strip at the top');
    game.replay = null;
    assert.equal(game._clipClock(), null, 'no replay, no lap clock');
    const source = GAME.join('\n');
    assert.match(source, /^ {4}#render\(dt = 0\) \{\n[\s\S]*?\n {8}this\.clip\?\.paint\(\);\n {4}\}$/m, '#render ends with the clip\'s paint');
    assert.equal(source.split('this.clip?.paint()').length, 2);
});

await check('the page: the strip\'s name says „(неофициално)“ for a lap that does not count and for a guest\'s, as the cards and the text do; a race and a lap that counts carry the name alone', () => {
    const page = readFileSync(new URL('../../resources/js/Pages/Game/Index.vue', import.meta.url), 'utf8');
    const [, body] = /const clipBurnIn = \(\) => \{\n([\s\S]*?)\n\};\n/.exec(page);
    const nameOf = (user, result) => new Function('authUser', 'result', 'telemetry', 'resultSectorStates', body)(
        { value: user }, { value: result && { sectorsMs: [30000, 31000, 29000], ...result } }, { value: {} }, { value: ['purple', 'green', 'yellow'] },
    ).name;
    const player = { name: 'Иван П.' };
    assert.equal(nameOf(player, { valid: true }), 'Иван П.');
    assert.equal(nameOf(player, { valid: false }), 'Иван П. (неофициално)');
    assert.equal(nameOf(null, { valid: true }), '(неофициално)');
    assert.equal(nameOf(null, { valid: false }), '(неофициално)');
    assert.equal(nameOf(player, null), 'Иван П.', 'a race\'s replay has no lap result');
    assert.equal(nameOf(null, null), null, 'a guest\'s race: no name at all');
});

// ── The box reader on synthetic files ─────────────────────────────────────

const bytesOf = (...parts) => {
    const flat = parts.flatMap((part) => (typeof part === 'string' ? [...part].map((char) => char.charCodeAt(0)) : part instanceof Uint8Array ? [...part] : part));
    return new Uint8Array(flat);
};
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...parts) => {
    const body = bytesOf(...parts);
    return bytesOf(u32(8 + body.length), type, body);
};
const fullBox = (type, version, flags, ...parts) => box(type, [version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255], ...parts);
const zeros = (n) => new Array(n).fill(0);

function trak({ id, handler, timescale, entry, stts = [], stsz = [], version = 0 }) {
    const tkhd = version === 1
        ? fullBox('tkhd', 1, 3, zeros(16), u32(id), zeros(4), zeros(8), zeros(60))
        : fullBox('tkhd', 0, 3, zeros(8), u32(id), zeros(4), zeros(4), zeros(60));
    const mdhd = version === 1
        ? fullBox('mdhd', 1, 0, zeros(16), u32(timescale), zeros(8), zeros(4))
        : fullBox('mdhd', 0, 0, zeros(8), u32(timescale), zeros(4), zeros(4));
    const hdlr = fullBox('hdlr', 0, 0, zeros(4), handler, zeros(12), 'Handler', [0]);
    const stbl = box('stbl',
        fullBox('stsd', 0, 0, u32(1), entry),
        fullBox('stts', 0, 0, u32(stts.length), ...stts.flatMap(([count, delta]) => [u32(count), u32(delta)])),
        fullBox('stsz', 0, 0, u32(0), u32(stsz.length), ...stsz.map(u32)));
    return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', stbl)));
}

const avc1 = (width, height) => box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), zeros(50),
    box('avcC', [1, 0x64, 0x00, 0x28, 0xff]));
const mp4a = () => box('mp4a', zeros(6), u16(1), zeros(8), u16(2), u16(16), zeros(4), u32(48000 << 16), box('esds', zeros(8)));

/** A fragmented clip as MediaRecorder writes one: empty tables in moov, samples in moof/trun. */
function fragmentedClip({ audio = true, largeMdat = false, tkhdVersion = 0 } = {}) {
    const ftyp = box('ftyp', 'isom', u32(512), 'isomiso2avc1mp41');
    const tracks = [trak({ id: 1, handler: 'vide', timescale: 30000, entry: avc1(720, 1280), version: tkhdVersion })];
    const trexes = [fullBox('trex', 0, 0, u32(1), u32(1), u32(1000), u32(0), u32(0))];
    if (audio) {
        tracks.push(trak({ id: 2, handler: 'soun', timescale: 48000, entry: mp4a() }));
        trexes.push(fullBox('trex', 0, 0, u32(2), u32(1), u32(1024), u32(0), u32(0)));
    }
    const moov = box('moov', fullBox('mvhd', 0, 0, zeros(96)), ...tracks, box('mvex', ...trexes));
    // Video: 0x301 = data offset, per-sample duration and size; 3 frames of 1000 ticks.
    const videoTraf = box('traf',
        fullBox('tfhd', 0, 0x20000, u32(1)),
        fullBox('trun', 0, 0x301, u32(3), u32(0), u32(1000), u32(40000), u32(1000), u32(20000), u32(1000), u32(20000)));
    // Audio: a default duration in tfhd (0x8) and per-sample sizes (0x201).
    const audioTraf = box('traf',
        fullBox('tfhd', 0, 0x20008, u32(2), u32(1024)),
        fullBox('trun', 0, 0x201, u32(2), u32(0), u32(500), u32(500)));
    const moof = box('moof', fullBox('mfhd', 0, 0, u32(1)), videoTraf, ...(audio ? [audioTraf] : []));
    const payload = zeros(81000);
    const mdat = largeMdat
        ? bytesOf(u32(1), 'mdat', zeros(4), u32(16 + payload.length), payload)
        : box('mdat', payload);
    return bytesOf(ftyp, moov, moof, mdat, u32(0), 'free', zeros(12));
}

await check('the box reader: a fragmented clip (vide + soun), frames, durations, largesize and a size-0 last box', () => {
    const facts = readMp4(fragmentedClip({ largeMdat: true }));
    assert.equal(facts.brand, 'isom');
    assert.deepEqual(facts.boxes, ['ftyp', 'moov', 'moof', 'mdat', 'free']);
    assert.equal(facts.fragments, 1);
    const [video, sound] = facts.tracks;
    assert.deepEqual([video.id, video.handler, video.codec, video.width, video.height], [1, 'vide', 'avc1.640028', 720, 1280]);
    assert.deepEqual([video.samples, video.ticks, video.bytes, video.seconds], [3, 3000, 80000, 0.1]);
    assert.deepEqual([sound.id, sound.handler, sound.codec, sound.samples, sound.ticks, sound.bytes], [2, 'soun', 'mp4a', 2, 2048, 1000]);

    const plain = readMp4(fragmentedClip({ audio: false, tkhdVersion: 1 }));
    assert.deepEqual(plain.tracks.map((track) => track.handler), ['vide'], 'the attract clip: video only (tkhd/mdhd version 1)');
    assert.equal(plain.tracks[0].id, 1);
    assert.equal(plain.tracks[0].timescale, 30000);
});

await check('the box reader: a progressive file (stts/stsz tables) counts its samples too', () => {
    const ftyp = box('ftyp', 'mp42', u32(0), 'mp42isom');
    const video = trak({ id: 7, handler: 'vide', timescale: 600, entry: avc1(1080, 1920), stts: [[300, 20], [150, 20]], stsz: zeros(450).map((_, i) => 1000 + i) });
    const file = bytesOf(ftyp, box('moov', fullBox('mvhd', 0, 0, zeros(96)), video), box('mdat', zeros(64)));
    const [track] = readMp4(file).tracks;
    assert.deepEqual([track.id, track.samples, track.ticks, track.seconds, track.width, track.height], [7, 450, 9000, 15, 1080, 1920]);
    assert.equal(track.bytes, 450 * 1000 + (449 * 450) / 2);
});

await check('the box reader refuses a truncated box, a missing moov and a WebM file', () => {
    const whole = fragmentedClip();
    assert.throws(() => readMp4(whole.subarray(0, whole.length - 30)), /claims|truncated/);
    assert.throws(() => readMp4(bytesOf(box('ftyp', 'isom', u32(0)), box('mdat', zeros(8)))), /no moov/);
    assert.throws(() => readMp4(bytesOf([0x1a, 0x45, 0xdf, 0xa3], zeros(40))), /claims|ftyp/);
    assert.throws(() => readMp4(bytesOf(u32(4), 'ftyp')), /claims/, 'a size under its own header');
    assert.throws(() => readMp4(bytesOf(u32(1), 'mdat', u32(0))), /truncated largesize/);
});

await check('--check-mp4: exit 0 with vide (and soun when asked), 1 without, 2 for an unreadable file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-recorder-selftest-'));
    const files = {
        both: join(dir, 'both.mp4'),
        videoOnly: join(dir, 'video-only.mp4'),
        cut: join(dir, 'cut.mp4'),
    };
    try {
        writeFileSync(files.both, fragmentedClip());
        writeFileSync(files.videoOnly, fragmentedClip({ audio: false }));
        writeFileSync(files.cut, fragmentedClip().subarray(0, 300));
        const run = (...args) => checkMp4Cli(args);

        const both = run(`--check-mp4=${files.both}`, '--expect-audio');
        assert.equal(both.code, 0, both.lines.join('\n'));
        assert.ok(both.lines.includes('handlers: vide,soun'));
        assert.ok(both.lines.some((line) => line.startsWith('track 1 vide avc1.640028 720×1280: 3 samples, 0.10 s, 30.0 fps')), both.lines.join('\n'));
        assert.equal(both.lines.at(-1), 'OK: vide + soun');
        assert.equal(run(`--check-mp4=${files.both}`).code, 0);

        assert.equal(run(`--check-mp4=${files.videoOnly}`).code, 0, 'the attract clip without --expect-audio');
        const silent = run(`--check-mp4=${files.videoOnly}`, '--expect-audio');
        assert.equal(silent.code, 1);
        assert.equal(silent.lines.at(-1), 'FAIL: no soun track');

        assert.equal(run(`--check-mp4=${files.cut}`).code, 2);
        assert.equal(run(`--check-mp4=${join(dir, 'missing.mp4')}`).code, 2);
        assert.equal(run('--check-mp4=').code, 2);
    } finally {
        for (const file of Object.values(files)) {
            try {
                unlinkSync(file);
            } catch {
                // Not written.
            }
        }
        rmdirSync(dir);
    }
});

console.log(`Clip recorder: ${checks} checks passed.`);
