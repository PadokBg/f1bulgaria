/**
 * Step 7 W5.3, W5.4, W5.12: the Game built in phases, on the real Game
 * (lib/headless-game.mjs: stubs for the browser and WebGL, no GPU).
 *
 * - The seams: Game.js #phases, mesh.js trackMeshPhases and decor.js
 *   circuitDecorPhases run the phases of PROGRESS, in its order, one a task;
 *   the load bar never goes back, ends at its total and says nothing after.
 * - The canvas has its real size when `new Game()` returns and no phase gives
 *   it another: a new size waits for the GPU process, which by then has every
 *   2D canvas of the construction to paint. The road keeps its 256 pixels.
 * - The page holds the Game between them: every callback has its default when
 *   `new Game()` returns and no phase writes one; what the page sets waits for
 *   the last phase and ends as it would on a built Game. Every method that
 *   Index.vue calls in between is one of those, or safe at once.
 * - The programs wait until the GPU process has come through the phases, and
 *   without KHR_parallel_shader_compile the first picture until they are linked.
 * - The warm-up draws two pictures, and a third without the cockpit only
 *   where the first two showed one, or the grade of its view.
 * - What lands between two phases (a chunk, the car, a map) touches nothing
 *   before the last one: the scene, the materials' order, the programs and
 *   the GL calls are the same whether the files come early or late, and the
 *   same again on the circuit's second build, which reads the kept numbers.
 * - Отказ at every seam: no later phase, nothing on the renderer, no callback
 *   afterwards, `ready` settles. A failure in every phase, a refused shader
 *   and a lost context: told once, never under a phase, and `ready` rejects
 *   with it, during the loads and the warm-up too.
 * - A preset changed before the first start asks H3 for the scale anew, one
 *   changed later keeps it; a phone's scale is not H3's.
 * - A resumed rebuild starts no demo, nor does a run on the pause sheet;
 *   reset(true) is a fresh run; a failed Game takes no reset; the ghost's file
 *   is asked for every time, and comes from the browser without a network.
 *
 * CPU only, ≈ 1 minute. The timing of the phases is the lab's.
 *
 *   node scripts/game/construction-phases-selftest.mjs [--desktop]
 *
 * The phone's Game by default (tier P, the cockpit on demand); --desktop runs
 * the same checks on High: the room, the cascaded shadows and the composer.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadHeadlessGame, tick } from './lib/headless-game.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = (file) => readFileSync(join(root, 'resources/js/game', file), 'utf8');
const GAME = source('Game.js');
const TRACK = 'red_bull_ring';
const trackFile = readFileSync(join(root, 'public/game-tracks', `${TRACK}.json`), 'utf8');
const ghostFile = JSON.parse(readFileSync(join(root, 'public/game-ghosts', `${TRACK}.json`), 'utf8'));
const duel = { frames: ghostFile.frames, lap_ticks: ghostFile.lapTicks, lap_ms: 0, name: 'Дуел' };

/** The construction's phases in the order they run; the tasks after it. */
const PHASES = ['sky', 'light', 'car', 'ground', 'pit', 'decor', 'road', 'terrain', 'trees', 'backdrop', 'stands', 'surfaces', 'asphalt', 'lights',
    'particles', 'run', 'cockpit', 'shadows', 'ghost', 'picture'];
const AFTER = ['loads', 'compile', 'programs', 'frames', 'ready'];

let checks = 0;
async function check(name, test) {
    try {
        await test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

const phone = !process.argv.includes('--desktop');
const { Game, browser } = await loadHeadlessGame({ publicDir: join(root, 'public'), phone });
if (!phone) {
    // The pack of a first Auto (natureSession.js) takes a minute a Game here and has real-nature-selftest: without its index the drawn plants stand.
    const { fetch } = globalThis;
    globalThis.fetch = (url, ...rest) => (String(url).includes('/plants.json') ? Promise.resolve({ ok: false, status: 404 }) : fetch(url, ...rest));
}
const warnings = [];
console.warn = (...parts) => (!phone && String(parts[0]).startsWith('The real nature has no files') ? 0 : warnings.push(parts.join(' ')));

/** What runs after new Game() has returned: a field written here must not be one the page may already have written. */
const phasesText = GAME.slice(GAME.indexOf('\n    *#phases('), GAME.indexOf('\n        return loaded;\n    }\n'));
/** Every page callback: the ones #releasePageHandles drops. */
const releasePageHandles = /#releasePageHandles\(\) \{\n([\s\S]*?)\n {4}\}/.exec(GAME)[1];
const CALLBACKS = [...releasePageHandles.matchAll(/this\.(on\w+) = noop;/g)].map((match) => match[1]);

/**
 * A Game on the phone's default path. `log` takes every page callback in order.
 *
 * @param {{options?: object, track?: object, onSeam?: (index: number, session: object) => unknown}} [setup] onSeam runs at each seam, before its phase
 */
function build({ options = {}, track = JSON.parse(trackFile), onSeam = null } = {}) {
    browser.reseed();
    const session = { canvas: browser.createCanvas(), progress: [], log: [], seams: 0, game: null };
    browser.onSeam = async () => {
        const index = session.seams++;
        await onSeam?.(index, session);
    };
    session.game = new Game(session.canvas, track, () => {}, () => {}, {
        allowCockpit: true, cockpitLoad: 'lazy', visualsV2: true, onProgress: (event) => session.progress.push(event), ...options,
    });
    session.handlers = Object.fromEntries(CALLBACKS.filter((name) => name !== 'onProgress').map((name) => [name, (...values) => session.log.push([name, ...values])]));
    session.defaults = Object.fromEntries(CALLBACKS.map((name) => [name, session.game[name]]));
    Object.assign(session.game, session.handlers);
    session.settled = session.game.ready.then(() => {
        session.askedForDirector = Boolean(session.game.tvDirectorLoad);
        return 'resolved';
    }, (error) => ({ rejected: error }));
    return session;
}

/** Runs animation frames and, with held files, lets them land, until `ready` settles. */
async function finish(session, { release = () => true } = {}) {
    let settled = null;
    void session.settled.then((value) => { settled = value; });
    // Seconds, not turns: the Game waits up to 2 s for its fence, and a fast machine runs 20,000 turns in less. process.uptime() because checks here replace performance.now().
    const end = process.uptime() + 60;
    while (settled === null) {
        assert.ok(process.uptime() < end, 'ready settles');
        await tick();
        if (browser.held && release(session)) {
            await browser.land(1);
        }
    }
    // A phone asks for the television's chunks after `ready`: with them the scene has the sight tags a desktop's has by now.
    if (phone && settled === 'resolved') {
        let landed = session.game.disposed || session.game.failed;
        while (!landed && process.uptime() < end) {
            await tick();
            void session.game.tvDirectorLoad?.then(() => { landed = true; });
            if (browser.held) {
                await browser.land(1);
            }
        }
    }
    return settled;
}

const kindOf = (object) => object.constructor.name;

/** What a build leaves behind, comparable between two of them. */
function picture({ game, canvas }) {
    const rows = [];
    const materials = new Map();
    const visit = (object, depth) => {
        const own = [object.material, object.customDepthMaterial].flat().filter(Boolean);
        own.forEach((material) => materials.set(material.id, materials.get(material.id) ?? `${kindOf(material)} ${material.name} ${rows.length}`));
        const { position, normal, uv } = object.geometry?.attributes ?? {};
        let sum = 0;
        for (const attribute of [position, normal, uv, object.instanceMatrix, object.instanceColor]) {
            for (let i = 0; i < (attribute?.array?.length ?? 0); i += 97) {
                sum = Math.fround(sum * 1.0001 + attribute.array[i]);
            }
        }
        rows.push(`${depth} ${kindOf(object)} ${object.name} ${position?.count ?? ''} ${object.count ?? ''} ${sum} ${own.map(kindOf)} ${object.visible} ${object.castShadow} ${object.receiveShadow}`);
        object.children.forEach((child) => visit(child, depth + 1));
    };
    visit(game.scene, 0);
    return {
        scene: rows,
        materials: [...materials].sort(([a], [b]) => a - b).map(([, text]) => text),
        // Without three's running shader ids, which only count the Games of this page.
        programs: game.renderer.info.programs.map((program) => `${program.name} ${program.cacheKey.replace(/^\d+,\d+,/, '')}`),
        gl: [...canvas.gl.names],
        random: browser.draws,
    };
}

/** Two pictures alike; a difference is told by its first row, not by thousands. */
function samePicture(actual, expected, what) {
    for (const part of ['scene', 'materials', 'programs', 'gl']) {
        const at = expected[part].findIndex((row, i) => row !== actual[part][i]);
        assert.ok(at < 0 && actual[part].length === expected[part].length,
            `${what}: ${part} differ at row ${at} of ${expected[part].length}\n  ${actual[part][at]}\n  ${expected[part][at]}`);
    }
    assert.equal(actual.random, expected.random, `${what}: random numbers drawn`);
}

// ── The car's file ───────────────────────────────────────────────────────
// First of all: the page keeps a car that loaded, and tries again after one that did not.

await check('a car file that does not load is asked for once; the stand-in drives and the page can say so', async () => {
    const CAR = '/game-models/padok-car.glb';
    const asked = () => browser.requests.filter(({ path }) => path === CAR).length;
    browser.missing.add(CAR);
    for (const carBuffer of [undefined, null, Promise.resolve(null)]) {
        const before = asked();
        const session = build({ options: { carBuffer }, onSeam: (index, { game }) => index === 3 && game.setRivalGhost(duel) });
        assert.equal(await finish(session), 'resolved');
        assert.deepEqual([session.game.carModelFallback, session.game.carTemplate, asked() - before], ['load', null, 1]);
        // Without the car's file the ghost stays a stand-in, so a duel that landed before its rig must have coloured it.
        const colours = () => session.game.ghostRig.tintables.map(({ material }) => material.color.getHex());
        const early = colours();
        session.game.setRivalGhost(duel);
        assert.deepEqual(early, colours(), 'the rival\'s colour, not the player\'s own');
        session.game.dispose();
    }
    browser.missing.clear();
    const { buffer, byteOffset, byteLength } = readFileSync(join(root, 'public/game-models/padok-car.glb'));
    const before = asked();
    const session = build({ options: { carBuffer: Promise.resolve(buffer.slice(byteOffset, byteOffset + byteLength)) } });
    assert.equal(await finish(session), 'resolved');
    assert.deepEqual([session.game.carModelFallback, asked() - before], [null, 0], 'the page\'s own download is the only one');
    session.game.dispose();
});

// ── The seams and the load bar ───────────────────────────────────────────

await check('the phases run in PROGRESS\'s order, one a task, and the bar only moves forward', async () => {
    const table = Function(`return ${/const PROGRESS = Object\.freeze\((\{[\s\S]*?\})\);/.exec(GAME)[1]}`)();
    assert.deepEqual(Object.keys(table), [...PHASES, ...AFTER], 'PROGRESS names every phase once, in order');
    const starts = Object.values(table);
    starts.forEach((start, i) => assert.ok(i === 0 || start > starts[i - 1], `${Object.keys(table)[i]} starts after the phase before it`));
    assert.equal(table.ready, 100);

    const paused = []; // the bar's last word at every seam: what the browser can paint
    const session = build({ onSeam: (index, { progress }) => { paused.push(progress.at(-1)?.phase); } });
    assert.equal(session.game.constructed, false, 'new Game() returns before the Game is built');
    assert.deepEqual(session.progress.map(({ phase }) => phase), ['sky'], 'the first event comes with the constructor');
    assert.equal(await finish(session), 'resolved');
    const { progress, game } = session;
    const phases = progress.map(({ phase }) => phase);
    assert.deepEqual(phases.slice(0, PHASES.length), PHASES, 'the construction');
    assert.deepEqual([...new Set(phases.slice(PHASES.length))], AFTER, 'the loads, the warm-up, ready');
    for (const [i, event] of progress.entries()) {
        assert.deepEqual(Object.keys(event).sort(), ['done', 'indeterminate', 'phase', 'total']);
        assert.equal(event.total, 100);
        assert.ok(event.done >= (progress[i - 1]?.done ?? 0) && event.done <= 100, `${event.phase}: ${event.done} after ${progress[i - 1]?.done}`);
        assert.equal(event.indeterminate, event.phase === 'compile' || event.phase === 'frames', `${event.phase}: indeterminate only for one long task`);
    }
    assert.ok(new Set(progress.map(({ done }) => done)).size >= 8, 'at least 8 steps');
    assert.equal(progress.at(-1).done, 100);
    assert.equal(game.warmedUp, true);
    assert.ok(paused.includes('compile') && paused.includes('frames'), 'the indeterminate bar is on the screen before the long task it stands for');
    // A seam a phase, one before the compile, one before the first frames; the rest are what landed: the car, trackside, the maps …
    assert.ok(session.seams >= PHASES.length + 2 + 5, `${session.seams} tasks: what lands takes one of its own`);

    // Another warm-up on a ready Game tells the bar nothing.
    const told = progress.length;
    game.setQuality({ shadows: 'off' });
    for (let turn = 0; turn < 40; turn++) {
        await tick();
    }
    assert.equal(progress.length, told, 'silent after ready');
    game.dispose();

    // The player changes the preset while the game loads: a second warm-up, whose compile comes after the first one's programs.
    const twice = build({
        onSeam: async (index, { game: loading, progress: bar }) => {
            if (bar.at(-1).phase === 'frames' && loading.quality.shadows !== 'off') {
                loading.setQuality({ shadows: 'off' });
                for (let turn = 0; turn < 20; turn++) {
                    await tick();
                }
            }
        },
    });
    assert.equal(await finish(twice), 'resolved');
    assert.equal(twice.progress.filter(({ phase }) => phase === 'compile').length, 2, 'two warm-ups');
    twice.progress.forEach(({ phase, done }, i) => assert.ok(i === 0 || done >= twice.progress[i - 1].done, `${phase}: ${done} after ${twice.progress[i - 1]?.done}`));
    twice.game.dispose();
});

await check('the canvas has its real size before the first phase and keeps it; the road does not take its pixels from it', async () => {
    const { createCanvas } = browser;
    /** Every new size of the next Game's canvas, with the phase that set it. The same size again allocates nothing. */
    const watchSizes = (box = {}) => {
        const sized = [];
        let progress = null;
        browser.createCanvas = () => {
            const canvas = Object.assign(createCanvas.call(browser), box);
            for (const side of ['width', 'height']) {
                let value = canvas[side];
                Object.defineProperty(canvas, side, {
                    get: () => value,
                    set: (next) => {
                        if (next !== value) {
                            sized.push([side, next, progress?.at(-1).phase ?? 'new Game()']);
                        }
                        value = next;
                    },
                });
            }
            return canvas;
        };
        return { sized, follow: (session) => { progress = session.progress; } };
    };
    try {
        const watch = watchSizes();
        const session = build();
        watch.follow(session);
        assert.equal(await finish(session), 'resolved');
        const { game, canvas } = session;
        const ratio = game.baseDpr * game.renderScale;
        assert.equal(game.renderer.getPixelRatio(), ratio);
        assert.deepEqual(watch.sized, [
            ['width', Math.floor(canvas.clientWidth * ratio), 'new Game()'],
            ['height', Math.floor(canvas.clientHeight * ratio), 'new Game()'],
        ], 'sized once, before anything is painted');
        assert.equal(game.camera.aspect, canvas.clientWidth / canvas.clientHeight);
        game.dispose();

        // 2560 pixels and more ask for the finer road only when it is built later, out of the rescue look.
        for (const [quality, first] of [[undefined, 256], ...(phone ? [] : [[{ shadows: 'off' }, null]])]) {
            watchSizes({ clientWidth: 2560, clientHeight: 1440 });
            const wide = build({ options: { quality } });
            assert.equal(await finish(wide), 'resolved');
            const road = () => wide.game.asphaltTextures?.map.image.width ?? null;
            assert.deepEqual([wide.canvas.width >= 2400, road()], [true, first], 'the first start');
            if (first === null) {
                wide.game.setQuality({ shadows: 'high' });
                assert.equal(road(), 512, 'left the rescue look');
            }
            wide.game.dispose();
        }
    } finally {
        browser.createCanvas = createCanvas;
    }
});

await check('the page\'s own quality calls give the canvas no second size: it builds the Game at the pixel ratio that it keeps', async () => {
    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    /** A top-level `const name = …;` of the page's script. */
    const statement = (name) => {
        const start = page.indexOf(`\nconst ${name} = `);
        assert.ok(start >= 0, `Index.vue declares ${name}`);
        const line = page.slice(start, page.indexOf('\n', start + 1));
        return line.endsWith(';') ? line : page.slice(start, page.indexOf('\n};', start) + 3);
    };
    const [, option] = /\n +quality: (safeGraphics\.value \? [^\n]+),\n/.exec(page.slice(page.indexOf('game.value = new Game('))) ?? [];
    assert.ok(option, 'Index.vue: the quality that new Game() gets');
    const code = ['QUALITY_PRESETS', 'SAFE_GRAPHICS', 'qualityPatchFor', 'autoDpr', 'qualityPatchNow', 'applyQuality'].map(statement).join('');
    const screen = globalThis.devicePixelRatio;
    try {
        // [the screen's ratio, the player's setting, the ratio he plays at]
        for (const [ratio, quality, kept] of phone ? [[3, 'auto', 1.5], [3, 'high', 1.5]] : [[1.25, 'auto', 1.25], [2, 'auto', 1.5], [2, 'high', 2]]) {
            globalThis.devicePixelRatio = ratio;
            const settings = { value: { quality, motionBlur: true } };
            const { built, applyQuality } = Function('settings', 'safeGraphics', 'capture', 'game', `${code}\nreturn { built: ${option}, applyQuality };`)(settings, { value: false }, { value: null }, { value: null });
            const session = build({ options: { quality: built } });
            const { canvas, game } = session;
            const size = [Math.floor(canvas.clientWidth * kept), Math.floor(canvas.clientHeight * kept)];
            assert.deepEqual([canvas.width, canvas.height], size, `${quality} on a screen of ${ratio}: the size at new Game()`);
            // As startGame makes them: they wait for the last phase, where a new size would wait for the GPU process.
            applyQuality(game);
            game.resize();
            const { setPixelRatio } = game.renderer;
            game.renderer.setPixelRatio = (value) => {
                assert.equal(value, kept * game.renderScale, `${quality} on a screen of ${ratio}: a second size after the phases`);
                setPixelRatio(value);
            };
            assert.equal(await finish(session), 'resolved');
            assert.deepEqual([canvas.width, canvas.height, game.baseDpr], [...size, kept]);
            game.dispose();
        }
    } finally {
        globalThis.devicePixelRatio = screen;
    }
});

await check('the construction yields through scheduler.yield, else a message port; never a timer or an animation frame', async () => {
    const { scheduler, MessageChannel, requestAnimationFrame, setTimeout } = globalThis;
    const asked = { ports: 0, frames: 0, timers: [] };
    try {
        delete globalThis.scheduler;
        globalThis.MessageChannel = class extends MessageChannel {
            constructor() {
                super();
                asked.ports++;
            }
        };
        globalThis.requestAnimationFrame = (callback) => {
            asked.frames++;
            return requestAnimationFrame(callback);
        };
        globalThis.setTimeout = (callback, ms, ...rest) => {
            asked.timers.push(ms ?? 0);
            return setTimeout(callback, ms, ...rest);
        };
        const session = build();
        session.game.built.then(() => { asked.atBuilt = asked.timers.length; });
        assert.equal(await finish(session), 'resolved');
        assert.deepEqual(asked.timers.slice(0, asked.atBuilt).filter((ms) => ms >= 1000), phone ? [] : [20000], 'the 6 s for a slow file run from the end of the construction; the pack of plants has 20 s of its own (natureSession.js)');
        assert.ok(asked.timers.includes(6000));
        assert.ok(asked.ports >= PHASES.length, `${asked.ports} message ports`);
        assert.equal(asked.frames, 0, 'no animation frame before ready: a hidden tab gets none, the lab steps its own');
        assert.deepEqual(asked.timers.filter((ms) => ms < 10), [], 'no timer as a seam: a hidden tab holds it for a second');
        session.game.dispose();
    } finally {
        Object.assign(globalThis, { scheduler, MessageChannel, requestAnimationFrame, setTimeout });
    }
});

await check('the programs are sent once the GPU process has come through the phases; meanwhile the page is free, and a fence that never opens holds nothing for long', async () => {
    const [SIGNALED, UNSIGNALED] = [0x9119, 0x9118];
    const { now } = performance;
    /** A Game whose fence before the compile opens after `looks` at it; `onLook` runs at each. */
    const fenced = async (looks, onLook = () => {}, fence = {}) => {
        const seen = { seam: null, after: null, asked: null, looks: 0, opened: null };
        const session = build({ onSeam: (index, { progress }) => { seen.seam ??= progress.at(-1).phase === 'compile' ? index : null; } });
        const gl = session.game.renderer.getContext();
        const { names } = session.canvas.gl;
        gl.fenceSync = () => {
            seen.asked ??= names.length;
            seen.after ??= seen.seam;
            return fence;
        };
        gl.getSyncParameter = () => {
            // The desktop's light meter has fences of its own, from the first pictures on.
            if (seen.opened !== null || session.progress.at(-1).phase !== 'compile') {
                return SIGNALED;
            }
            seen.looks++;
            onLook(seen.looks, session);
            if (seen.looks <= looks) {
                return UNSIGNALED;
            }
            seen.opened = names.length;
            return SIGNALED;
        };
        return { session, seen, names, outcome: await finish(session) };
    };

    const free = await fenced(4);
    assert.deepEqual([free.outcome, free.seen.looks], ['resolved', 5]);
    assert.notEqual(free.seen.after, null, 'in a task after the last landing, whose canvases the browser hands over when that task ends');
    assert.deepEqual(free.names.slice(free.seen.asked, free.seen.opened), ['flush'], 'nothing is sent before the fence opens');
    assert.ok(free.names.slice(free.seen.opened).includes('linkProgram'), 'the programs after it');
    free.session.game.dispose();

    try {
        let ahead = 0;
        performance.now = () => now.call(performance) + ahead;
        const never = await fenced(Infinity, () => { ahead += 500; });
        assert.deepEqual([never.outcome, never.seen.opened], ['resolved', null]);
        assert.ok(never.seen.looks >= 3 && never.seen.looks <= 5, `${never.seen.looks} looks half a second apart`);
        never.session.game.dispose();
    } finally {
        delete performance.now;
    }

    let gone = null;
    const left = await fenced(Infinity, (look, { game, canvas }) => {
        if (look === 2) {
            game.dispose();
            gone = canvas.gl.names.length;
        }
    });
    assert.deepEqual([left.seen.looks, left.names.length], [2, gone], '„Отказ“ ends the wait, and nothing more is asked of its context');

    const none = await fenced(Infinity, () => {}, null);
    assert.deepEqual([none.outcome, none.seen.looks], ['resolved', 0], 'no fence to look at');
    none.session.game.dispose();
});

await check('without KHR_parallel_shader_compile (Android, Firefox) the first picture waits until the programs are linked, and the page stays free', async () => {
    const [SIGNALED, UNSIGNALED] = [0x9119, 0x9118];
    const { now } = performance;
    /** A Game whose fence behind the programs opens after `looks` at it; `onLook` runs at each. */
    const linked = async (parallel, looks, onLook = () => {}) => {
        const seen = { asked: null, looks: 0, opened: null };
        const session = build();
        const gl = session.game.renderer.getContext();
        const { names } = session.canvas.gl;
        const { getExtension } = gl;
        gl.getExtension = (name) => (name === 'KHR_parallel_shader_compile' && !parallel ? null : getExtension(name));
        const waiting = () => session.progress.at(-1).phase === 'frames' && seen.opened === null;
        // The desktop's light meter has fences of its own, from the first pictures on.
        const drawn = () => seen.asked === null && names.slice(names.lastIndexOf('linkProgram')).some((name) => name.startsWith('draw'));
        gl.fenceSync = () => {
            seen.asked ??= waiting() && !drawn() ? names.length : null;
            return {};
        };
        gl.getSyncParameter = () => {
            if (seen.asked === null || !waiting()) {
                return SIGNALED;
            }
            seen.looks++;
            onLook(seen.looks, session);
            if (seen.looks <= looks) {
                return UNSIGNALED;
            }
            seen.opened = names.length;
            return SIGNALED;
        };
        return { session, seen, names, outcome: await finish(session) };
    };

    const android = await linked(false, 4);
    assert.deepEqual([android.outcome, android.seen.looks], ['resolved', 5]);
    assert.deepEqual(android.names.slice(android.seen.asked, android.seen.opened), ['flush'], 'nothing is sent, and nothing asked of a program, before the fence opens');
    assert.ok(android.names.slice(0, android.seen.asked).includes('linkProgram'), 'the programs are sent before it');
    assert.ok(android.names.slice(android.seen.opened).some((name) => name.startsWith('draw')), 'the pictures come after it');
    android.session.game.dispose();

    const windows = await linked(true, Infinity);
    assert.deepEqual([windows.outcome, windows.seen.looks], ['resolved', 0], 'with the extension each program has said by then that it is linked');
    windows.session.game.dispose();

    try {
        let ahead = 0;
        performance.now = () => now.call(performance) + ahead;
        const never = await linked(false, Infinity, () => { ahead += 5000; });
        assert.deepEqual([never.outcome, never.seen.opened], ['resolved', null]);
        assert.ok(never.seen.looks >= 3 && never.seen.looks <= 5, `${never.seen.looks} looks five seconds apart: 20 s at the most, under the page's 45`);
        never.session.game.dispose();
    } finally {
        delete performance.now;
    }

    let gone = null;
    const left = await linked(false, Infinity, (look, { game, canvas }) => {
        if (look === 2) {
            game.dispose();
            gone = canvas.gl.names.length;
        }
    });
    assert.deepEqual([left.seen.looks, left.names.length], [2, gone], '„Отказ“ ends this wait too');
});

await check('the warm-up draws two pictures, and a third one only where a cockpit or its grade has to leave the canvas', async () => {
    for (const [cockpitLoad, allowCockpit, pictures] of [['lazy', true, phone ? 2 : 3], ['eager', true, 3], ['lazy', false, 2]]) {
        const drawn = [];
        const session = build({
            options: { cockpitLoad, allowCockpit },
            onSeam: (index, { game, progress }) => {
                if (progress.at(-1).phase === 'frames') {
                    const target = game.composer ?? game.renderer;
                    const { render } = target;
                    target.render = function (...values) {
                        drawn.push(game.halo.visible);
                        return render.apply(this, values);
                    };
                }
            },
        });
        assert.equal(await finish(session), 'resolved');
        const { game } = session;
        const inside = pictures === 3;
        assert.deepEqual(drawn, [inside, inside, ...(inside ? [false] : [])], `cockpit ${allowCockpit ? cockpitLoad : 'not allowed'}: the view of each picture`);
        assert.equal(game.halo.visible, false);
        game.dispose();
    }
});

// ── The page between two phases ──────────────────────────────────────────

await check('every page callback has its default when new Game() returns, no phase writes one, and dispose() drops them all', async () => {
    const declared = [...GAME.matchAll(/^ {8}this\.(on[A-Z]\w*) = (?!noop)/gm), ...GAME.matchAll(/^ {8}this\.(on[A-Z]\w*) = noop;/gm)].map((match) => match[1]);
    const inner = ['onContextLostEvent', 'onKeyDown', 'onKeyUp', 'onBlur', 'onFocus', 'onVisibility'];
    assert.deepEqual([...new Set(declared)].filter((name) => !inner.includes(name)).sort(), [...CALLBACKS].sort(), '#releasePageHandles names every callback of Game.js');
    assert.ok(phasesText.length > 10_000);
    assert.doesNotMatch(phasesText, /^ {8}this\.on[A-Z]\w* = /m, 'a phase that wrote one would wipe the page\'s own');

    const session = build();
    const { game, handlers, defaults } = session;
    // onAttemptStart, onLapCompleted and onPauseChange are optional: #notify asks before it calls.
    for (const name of CALLBACKS.filter((entry) => !['onAttemptStart', 'onLapCompleted', 'onPauseChange'].includes(entry))) {
        assert.equal(typeof defaults[name], 'function', name);
    }
    // What the page reads in the same task (PAGE's contract §3).
    assert.equal(game.failed, false);
    assert.equal(game.getTarget(), null, 'no personal ghost on this device');
    assert.ok(game.minimap.path.length > 100);
    assert.deepEqual([game.lowPower, game.renderTierName, game.getWheelFraming(), game.sound.muted(), game.started], phone ? [true, 'phone', 'close', false, false] : [false, 'high', 'full', false, false]);
    assert.ok(Number.isFinite(game.quality.dpr));
    game.setTouchInput({ steer: 0, throttle: 0, brake: 0 });
    game.setMuted(true);
    assert.equal(game.sound.muted(), true);
    game.setMuted(false);
    assert.equal(await finish(session), 'resolved');
    for (const [name, handler] of Object.entries(handlers)) {
        assert.equal(game[name], handler, `${name} is still the page's`);
    }
    game.dispose();
    for (const name of CALLBACKS) {
        assert.notEqual(game[name], handlers[name], `${name} is dropped`);
    }
});

/** Index.vue between `new Game()` and `ready`, with a player's settings that differ from the defaults; the capture mode's two last. */
const pageCalls = [
    ['setQuality', { motionBlur: phone, dpr: phone ? 1 : 0.75 }],
    ['setWeather', 'wet'],
    ['setRadioVoice', false],
    ['setReducedMotion', true],
    ['setFlickerSafe', true],
    ['setLensFlare', false],
    ['setOnboardStyle', 'broadcast'],
    ['setHaloColumn', 'ghost'],
    ['setOnboardFov', 88],
    ['setWheelFraming', phone ? 'full' : 'close'],
    ['setVisorEffects', false],
    ['setVisorTint', 'clear'],
    ['setCameraMotion', 0.5],
    ['setTimingReferences', { recordLapMs: 65000, recordSectorsMs: [16000, 28000, 21000], personalLapMs: 66000, personalSectorsMs: [17000, 28000, 21000] }],
    ['setCameraMode', 'onboard'],
    ['setBrakeCue', false],
    ['setSteerAssist', true],
    ['setTransmission', 'manual'],
    ['setCaptureFraming', 'story'],
    ['setResolutionPinned', true],
    ['resize'],
];
/** What needs no wait. setVolume is the sound's (the page's own fallback); onFatalError is the page's own handler. */
const atOnce = [
    ['getTarget'], ['setRivalGhost', duel], ['setRaceRival', { ...duel, total_ms: 90000, race_ms: 90000, penalties: 0 }], ['setTouchInput', { steer: 0, throttle: 0, brake: 0 }],
    ['setMuted', false], ['setVolume', 0.8], ['firstMinuteStats'], ['getWheelFraming'], ['getLapAnalysis'], ['onFatalError', new Error('the page\'s handler')],
    // „Снимка“ stands in the desktop's toolbar with no dialog over it while a rebuild loads; the admins' capture mode asks for both.
    ['capturePhoto', {}], ['recordClip', 1, {}],
];
const settingsOf = (game) => ({
    quality: game.quality, weather: game.weather, radio: game.radioVoiceEnabled, reducedMotion: game.reducedMotion, flickerSafe: game.flickerSafe, lens: game.lensFlareEnabled,
    style: game.getOnboardStyle(), halo: game.getHaloColumn(), fov: game.getOnboardFov(), framing: game.getWheelFraming(), hud: game.cockpitTelemetry.framing, visor: [game.visorEffects, game.visorTint],
    motion: game.cameraMotion, refs: game.timingRefs, wanted: game.cockpitLoad.wanted, cue: game.brakeCueEnabled, assist: [game.steerAssist, game.autoThrottlePlan !== null],
    manual: [game.manualTransmission, game.drivetrain.manual], size: [game.canvas.width, game.canvas.height, game.camera.aspect], pinned: game.resolutionPinned,
});

await check('the television: a phone asks for its chunks only after `ready`, a desktop before it; a replay opened in the task of `ready` waits for them and plays', async () => {
    const session = build();
    const replay = session.settled.then(() => {
        const { game } = session;
        const { xs, zs, count } = game.track;
        game.lastLapFrames = new Float32Array(1800);
        for (let k = 0; k < 600; k++) {
            game.lastLapFrames.set([xs[k % count], zs[k % count], Math.atan2(xs[(k + 1) % count] - xs[k % count], zs[(k + 1) % count] - zs[k % count])], k * 3);
        }
        return game.startReplay();
    });
    assert.equal(await finish(session), 'resolved');
    assert.equal(session.askedForDirector, !phone);
    assert.equal(await replay, true, 'the replay plays');
    assert.equal(session.game.tvDirector.active, true);
    session.game.dispose();
});

await check('what the page sets on a half-built Game waits for the last phase and ends as on a built one', async () => {
    const list = /const DEFERRED_CALLS = \[([\s\S]*?)\];/.exec(GAME)[1].match(/\w+/g);
    assert.deepEqual([...list].sort(), pageCalls.map(([name]) => name).sort(), 'this test calls every deferred method');

    // The eager cockpit: an onboard choice shows as soon as it is built, in both.
    const options = { cockpitLoad: 'eager' };
    const early = build({
        options,
        onSeam: (index, { game }) => {
            if (index < PHASES.length) {
                assert.equal(game.weather, 'dry', 'no phase meets a setting half-way');
                assert.equal(game.quality.motionBlur, !phone);
            }
        },
    });
    // Muted in a browser that keeps nothing (a private window): only the sound's stub knows it, so no phase may put another in its place.
    const { setItem } = localStorage;
    localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    early.game.setMuted(true);
    localStorage.setItem = setItem;
    // The first value loses to the page's later one.
    early.game.setWeather('dry');
    for (const [name, ...values] of pageCalls) {
        assert.equal(early.game[name](...values), undefined);
    }
    assert.equal(await finish(early), 'resolved');
    assert.equal(early.game.sound.muted(), true, 'still muted');
    localStorage.clear();

    const late = build({ options });
    late.game.built.then(() => pageCalls.forEach(([name, ...values]) => late.game[name](...values)));
    assert.equal(await finish(late), 'resolved');

    assert.deepEqual(settingsOf(early.game), settingsOf(late.game));
    assert.equal(early.game.weather, 'wet');
    samePicture(picture(early), picture(late), 'the same Game');
    early.game.dispose();
    late.game.dispose();
});

await check('Index.vue calls nothing on a loading Game that is neither deferred nor safe at once', () => {
    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    const body = (name, end = '\n};\n') => {
        const start = page.indexOf(`\nconst ${name} = `);
        assert.ok(start >= 0, `Index.vue: ${name}`);
        return page.slice(start, page.indexOf(end, start));
    };
    const load = body('startGame');
    const from = load.indexOf('const instance = game.value;');
    const until = load.indexOf('await Promise.race([instance.ready');
    assert.ok(from > 0 && until > from, 'startGame: new Game(), then ready');
    const window = load.slice(from, until);
    const helpers = [...window.matchAll(/^ {8}(\w+)\(instance\);/gm)].map((match) => match[1]);
    assert.ok(helpers.length >= 5, `the page's helpers: ${helpers}`);
    const called = new Set();
    for (const text of [window, ...helpers.map((name) => body(name))]) {
        // A method that is called; `typeof instance.x` and a read of a field are neither.
        for (const [, name] of text.matchAll(/\binstance\??\.(\w+)(?:\?\.)?\(/g)) {
            called.add(name);
        }
    }
    const deferred = pageCalls.map(([name]) => name);
    const early = [...deferred, ...atOnce.map(([name]) => name), 'dispose']; // dispose(): the check of Отказ below
    assert.deepEqual([...called].filter((name) => !early.includes(name)), [], 'add it to DEFERRED_CALLS, or prove it safe on a half-built Game');
    assert.ok(called.has('setQuality') && called.has('setWeather') && called.has('resize'), [...called].join());

    // The rest of the page (keys, sliders, the pause menu, leaving) reads game.value, which is set while the phases run. Every
    // Game method it calls is one of the above, or stands behind a state that only a ready Game has: driving, a result, a replay.
    const whenReady = ['start', 'startAttract', 'setOpponents', 'reset', 'setPauseHold', 'startReplay', 'stopReplay', 'setReplaySpeed', 'setReplayCamera', 'setReplayTime', 'seekReplay',
        'captureParcFerme'];
    const anywhere = new Set([...page.matchAll(/\b(?:game\.value|instance)\??\.(\w+)(?:\?\.)?\(/g)].map((match) => match[1]));
    assert.ok(anywhere.size >= 40, `${anywhere.size} methods`);
    assert.deepEqual([...anywhere].filter((name) => !early.includes(name) && !whenReady.includes(name)), [], 'say when the page may call it');
    const written = new Set([...page.matchAll(/\b(?:game\.value|instance)\.(\w+) = /g)].map((match) => match[1]));
    assert.ok(written.has('autoThrottle') && written.has('onAttemptStart'), [...written].join());
    assert.deepEqual([...written].filter((name) => new RegExp(`\\bthis\\.${name} = `).test(phasesText)), [], 'a phase would undo the page\'s write');
});

await check('what is safe at once works at every seam', async () => {
    const session = build({
        onSeam: (index, { game }) => {
            for (const [name, ...values] of index < PHASES.length ? atOnce : []) {
                assert.doesNotThrow(() => game[name]?.(...values), `${name} before ${PHASES[index]}`);
            }
        },
    });
    assert.equal(await finish(session), 'resolved');
    assert.equal(session.game.failed, false, String(session.game.failure));
    assert.deepEqual([session.game.getTarget().name, session.game.raceRival.name], ['Дуел', 'Дуел']);
    session.game.dispose();
});

await check('a duel\'s ghost may land at any moment of the load', async () => {
    const session = build({
        onSeam: (index, { game, log }) => {
            if (index === 3) {
                assert.equal(game.setRivalGhost({ frames: 'AAAA' }), false, 'a broken file is refused at once');
                assert.equal(game.setRivalGhost(duel), true);
                assert.equal(log.at(-1)[0], 'onTargetChange');
                assert.equal(game.getTarget().name, 'Дуел');
            }
        },
    });
    assert.equal(await finish(session), 'resolved');
    assert.equal(session.game.getTarget().kind, 'rival', 'the official ghost does not take its place');
    session.game.dispose();
});

// ── What lands ───────────────────────────────────────────────────────────

await check('files that land between the phases build the same Game as files that land after the last one, in every look', async () => {
    browser.held = true;
    try {
        const late = build();
        late.game.startAttract = () => {}; // a desktop's demo starts with the ghost's file, which lands after `ready` here
        assert.equal(await finish(late, { release: ({ game }) => game.constructed || (game.natureLine !== null && game.nature === null) }), 'resolved');
        await browser.land();
        const reference = picture(late);
        late.game.dispose();

        const landEarly = async (index, { game }) => {
            if (index < PHASES.length) {
                await browser.land();
                const landed = ['cockpit', 'carLinks', 'rivalTags', 'raceLife', 'wetStreaks', 'shadowModule', 'hdrBackground', 'ghost'].filter((part) => (game[part] ?? null) !== null);
                assert.deepEqual(landed, [], `nothing that landed stands before ${PHASES[index]}`);
            }
        };
        const early = build({ onSeam: landEarly });
        early.game.startAttract = () => {};
        assert.equal(await finish(early), 'resolved');
        await browser.land();
        samePicture(picture(early), reference, 'early');
        early.game.dispose();
        assert.ok(reference.scene.length > 150 && reference.programs.length > 40, `${reference.scene.length} objects, ${reference.programs.length} programs`);

        // The other looks ask for other files: Low lays the light nature's ground, which a phone does behind the verge's.
        // Safari has no scheduler.yield, so there a file does land between two phases. Two patches of one house may come in another order.
        const LOW = { adaptive: false, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1 };
        const looks = phone ? {} : { L: LOW, M: { ...LOW, postFx: true, csmQuality: 'medium' }, U: { ...LOW, postFx: true, shadows: 'high', csmQuality: 'ultra', ao: true } };
        for (const [tier, quality] of Object.entries({ ...looks, R: { ...LOW, shadows: 'off' } })) {
            const scenes = [];
            for (const onSeam of [null, landEarly]) {
                const session = build({ options: { quality }, onSeam });
                const { game } = session;
                game.startAttract = () => {};
                assert.equal(await finish(session, { release: () => onSeam !== null || game.constructed || (game.natureLine !== null && game.nature === null) }), 'resolved', `tier ${tier}`);
                await browser.land();
                assert.deepEqual([game.renderTier.tier, Boolean(game.natureMaps.open && game.natureMaps.wood)], [tier, tier === 'L'], 'the ground\'s two pictures');
                scenes.push(picture(session).scene);
                game.dispose();
            }
            assert.deepEqual(scenes[1], scenes[0], `tier ${tier}, early`);
        }

        // An onboard start on a circuit with a landmark. Both chunks build nothing on a half-built Game, so one that did not wait would be missing for good.
        const onboard = build({ track: JSON.parse(readFileSync(join(root, 'public/game-tracks/vegas.json'), 'utf8')), options: { cockpitLoad: 'eager' }, onSeam: landEarly });
        onboard.game.startAttract = () => {};
        assert.equal(await finish(onboard), 'resolved');
        await browser.land();
        assert.deepEqual([onboard.game.cockpit !== null, ...['trackside', 'strip-neon'].map((name) => onboard.game.trackGroup.getObjectByName(name) !== undefined)], [true, true, true], 'the cockpit, the barriers, the landmark');
        onboard.game.dispose();
    } finally {
        browser.held = false;
    }

    // The cockpit's chunk refused at once, among the phases: chase goes on and the one retry is left (#cockpitFailed), as after them.
    const { padokLands } = globalThis;
    const from = warnings.length;
    globalThis.padokLands = (name, start) => (name === './cockpitChunk.js' ? Promise.reject(new TypeError('Failed to fetch')) : padokLands(name, start));
    try {
        const refused = build({ options: { cockpitLoad: 'eager' } });
        assert.equal(await finish(refused), 'resolved');
        assert.deepEqual([refused.game.cockpitAllowed, refused.game.cockpit, refused.game.cockpitLoad.failures], [true, null, 1]);
        refused.game.dispose();
        assert.deepEqual(warnings.splice(from).map((line) => line.split(';')[0]), ['The cockpit failed to load'], 'said once, and nothing else');
    } finally {
        globalThis.padokLands = padokLands;
    }
});

await check('the second build on a circuit reads the kept numbers and draws the same; another circuit, file, tier or look computes its own', async () => {
    /** The track's height grid (mesh.js keeps it in userData): kept numbers are the same object again. */
    const heights = async (setup, then = () => {}) => {
        const session = build(setup);
        assert.equal(await finish(session), 'resolved');
        const { sampler } = session.game.trackGroup.userData;
        then(session);
        session.game.dispose();
        return sampler;
    };
    const monaco = JSON.parse(readFileSync(join(root, 'public/game-tracks/monaco.json'), 'utf8'));
    const redrawn = JSON.parse(trackFile); // a deploy's new file for the circuit, on a page that stayed open: one tree less
    redrawn.landmarks.trees.shift();
    await heights({ track: monaco });
    let fresh;
    let last = await heights({}, (session) => { fresh = picture(session); });
    for (const [what, setup] of [
        ['another circuit', { track: monaco }],
        ['another file of the circuit', { track: redrawn }],
        ['visuals v2 off', { options: { visualsV2: false } }],
        ['the rescue look', { options: { quality: { shadows: 'off' } } }],
    ]) {
        assert.equal(await heights({}, (session) => samePicture(picture(session), fresh, `the second build, before ${what}`)), last, 'the same circuit and settings');
        assert.notEqual(await heights(setup), last, what);
        const again = await heights();
        assert.notEqual(again, last, 'one build is kept, the last');
        last = again;
    }
});

// ── Отказ and failures ───────────────────────────────────────────────────

/** Everything a disposed Game must have let go of. */
function assertReleased({ game, canvas, log }, told, what) {
    assert.equal(canvas.gl.lost, true, `${what}: the context is given back`);
    assert.deepEqual({ ...game.renderer.info.memory }, { geometries: 0, textures: 0 }, `${what}: nothing on the renderer`);
    assert.equal(game.renderer.info.programs.length, 0, `${what}: no program`);
    assert.equal(canvas.listening, 0, `${what}: no listener on the canvas`);
    assert.equal(browser.window.listening + browser.document.listening, 0, `${what}: no listener on the page`);
    assert.equal(log.length, told, `${what}: no callback after dispose()`);
}

await check('Отказ at every seam: no later phase runs, nothing stays, ready settles', async () => {
    const seams = PHASES.length + 4;
    for (let at = 0; at < seams; at++) {
        let told = -1;
        let calls = -1;
        const session = build({
            onSeam: (index, { game, canvas, log, progress }) => {
                if (index === at) {
                    game.dispose();
                    told = log.length;
                    calls = canvas.gl.calls;
                    session.reports = progress.length;
                }
                assert.ok(index <= at || index >= PHASES.length, `no phase after the seam (${index} after ${at})`);
            },
        });
        assert.equal(await finish(session), 'resolved', `seam ${at}`);
        for (let turn = 0; turn < 30; turn++) {
            await tick(); // whatever was still on its way lands on a disposed Game
        }
        const what = `disposed at ${PHASES[at] ?? `task ${at}`}`;
        assert.ok(told >= 0, `${what}: the seam was reached`);
        assert.equal(session.progress.length, session.reports, `${what}: the bar is silent`);
        assert.equal(session.canvas.gl.calls, calls, `${what}: no GL call afterwards`);
        assertReleased(session, told, what);
    }
});

/**
 * Follows the phases of the next Game built: `inside` while one runs, `asked`
 * how many the constructor and #construct asked for (the first reaches the
 * first seam). `after(asked)` runs at a phase's end, still inside it, and may
 * throw: what the phase had built stands on the Game then.
 */
function followPhases(after = () => {}) {
    const generator = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})()));
    const { next } = generator;
    const watch = { inside: false, asked: 0, stop: () => { generator.next = next; } };
    let phases = null;
    generator.next = function nextPhase(...values) {
        phases ??= this;
        if (this !== phases) {
            return next.apply(this, values);
        }
        watch.inside = true;
        try {
            const result = next.apply(this, values);
            after(++watch.asked);
            return result;
        } finally {
            watch.inside = false;
        }
    };
    return watch;
}

/** The page's handler: it tears the Game down. Game catches what a handler throws, so this one only takes notes. */
function answerFailure(session, watch) {
    const told = [];
    session.game.onFatalError = (error) => {
        told.push({ error, inside: watch.inside, failure: session.game.failure });
        session.game.dispose();
    };
    return told;
}

await check('a failure in every phase is told once, at the phase\'s end, and ready rejects with it', async () => {
    for (let at = 0; at < PHASES.length; at++) {
        const failure = new Error(`the ${PHASES[at]} phase failed`);
        const watch = followPhases((asked) => {
            if (asked === at + 2) {
                throw failure;
            }
        });
        try {
            const session = build();
            const told = answerFailure(session, watch);
            const { rejected } = await finish(session);
            assert.equal(rejected, failure, `${PHASES[at]}: ready rejects with it`);
            assert.deepEqual(told, [{ error: failure, inside: false, failure }], `${PHASES[at]}: told once, after the phase`);
            assert.equal(watch.asked, at + 2, `${PHASES[at]}: no later phase`);
            assertReleased(session, session.log.length, PHASES[at]);
        } finally {
            watch.stop();
        }
    }
});

await check('a shader the driver refuses and a lost context end the load the same way, whenever they come', async () => {
    // three tells of a refused shader in the middle of the phase that draws with it.
    const watch = followPhases();
    try {
        const refused = build({ onSeam: (index, { canvas }) => { canvas.gl.refuseLinks = index === 0; } });
        const told = answerFailure(refused, watch);
        const { rejected } = await finish(refused);
        assert.ok(rejected instanceof Error && refused.game.shaderFailed === true, 'the sky\'s shader was refused');
        assert.deepEqual(told, [{ error: rejected, inside: false, failure: rejected }], 'told once, and never under the phase: the page answers with dispose()');
        assert.deepEqual(refused.progress.map(({ phase }) => phase), ['sky'], 'no phase after it');
        assertReleased(refused, refused.log.length, 'a refused shader');
    } finally {
        watch.stop();
    }

    // In the task that the bar named last: three phases, the loads, the compile, the first frames.
    for (const at of ['light', 'trees', 'picture', 'loads', 'compile', 'frames']) {
        const lost = build({
            onSeam: (index, { game, canvas, progress }) => {
                if (!game.contextLost && progress.at(-1).phase === at) {
                    canvas.dispatchEvent({ type: 'webglcontextlost', preventDefault() {} });
                    assert.equal(game.contextLost, true);
                }
            },
        });
        const outcome = await finish(lost);
        assert.equal(lost.log.filter(([name]) => name === 'onFatalError').length, 1, 'told once');
        assert.ok(outcome.rejected instanceof Error, `${at}: ready rejects`);
        assert.equal(outcome.rejected, lost.game.failure, `${at}: with the failure that the page was told`);
        assert.ok(lost.progress.every(({ phase }) => phase !== 'ready') && lost.game.warmedUp === false, `${at}: a lost Game never says that it is ready`);
        if (PHASES.includes(at)) {
            assert.equal(lost.progress.at(-1).phase, at, 'no later phase');
        }
        lost.log.length = 0;
        lost.game.reset(true);
        lost.game.start();
        assert.deepEqual(lost.log, [], 'a failed Game takes neither a reset nor a start');
        lost.game.dispose();
        lost.game.reset(true);
        assertReleased(lost, 0, 'a lost context');
    }

    // A shader refused at the compile: the page tears the Game down in the middle of three's draw, which then fails on what is gone. `ready` names the first failure.
    const { error: printed } = console;
    console.error = () => {}; // three says each program that did not link
    try {
        const late = build({ onSeam: (index, { canvas, progress }) => { canvas.gl.refuseLinks ||= progress.at(-1).phase === 'compile'; } });
        const told = answerFailure(late, { inside: false });
        const { rejected } = await finish(late);
        assert.equal(late.game.shaderFailed, true);
        assert.equal(rejected, late.game.failure, 'not the error that followed it');
        assert.deepEqual(told.map(({ error }) => error), [rejected], 'told once');
        assert.deepEqual([late.canvas.gl.lost, late.canvas.listening, browser.window.listening + browser.document.listening], [true, 0, 0], 'the context is given back and no listener stays');
    } finally {
        console.error = printed;
    }

    // A code error after the last phase is no failed frame: `ready` alone tells of it (the page's warmup_failed), as before the phases.
    const failure = new Error('the compile threw');
    const thrown = build({ onSeam: (index, { game, progress }) => { if (progress.at(-1).phase === 'compile') { game.renderer.compile = () => { throw failure; }; } } });
    assert.equal((await finish(thrown)).rejected, failure);
    assert.deepEqual([thrown.game.failed, thrown.log.filter(([name]) => name === 'onFatalError').length], [false, 0]);
    thrown.game.dispose();
    assertReleased(thrown, thrown.log.length, 'a compile that threw');
});

// ── The resumed rebuild and the hotlap ───────────────────────────────────

await check('resume with autoArm: no demo of Game\'s own before the first start, the transmission kept; anything else is a normal start', async () => {
    const demos = async (options) => {
        const session = build({ options });
        let count = 0;
        session.game.startAttract = () => { count++; };
        assert.equal(await finish(session), 'resolved');
        for (let turn = 0; turn < 20; turn++) {
            await tick();
        }
        return { count, manual: session.game.drivetrain.manual, session, counted: () => count };
    };
    const resume = Object.freeze({ mode: 'solo', cameraMode: 'chase', transmission: 'manual' });
    const normal = await demos({});
    assert.ok(normal.count >= 1, 'the official ghost starts the demo');
    normal.session.game.dispose();
    for (const options of [{ resume }, { autoArm: true }, { autoArm: true, resume: { ...resume, mode: 'team' } }, { autoArm: true, resume: null }, { autoArm: 1, resume }]) {
        const { count, manual, session } = await demos(options);
        assert.ok(count >= 1 && manual === false, `a normal start: ${JSON.stringify(options)}`);
        session.game.dispose();
    }
    const armed = await demos({ resume, autoArm: true });
    assert.deepEqual([armed.count, armed.manual], [0, true]);

    // The page's one start path right after `ready` (PAGE's contract §5), then a duel's ghost that lands late.
    const { game, log } = armed.session;
    log.length = 0;
    const heard = [];
    game.sound.setDopplerRefs = (...refs) => heard.push(refs);
    game.setTransmission(resume.transmission);
    game.setOpponents(5, { raceLevel: 'pilot', raceLaps: 1 });
    assert.ok(game.launch !== null, 'a race is armed by setOpponents');
    const [listener, rivals] = heard.at(-1);
    assert.deepEqual([listener === game._render, rivals.length], [true, 5], 'the rivals are heard on the new Game too');
    game.start();
    game.setCameraMode(resume.cameraMode);
    assert.equal(game.running, true);
    assert.equal(log.filter(([name]) => name === 'onAttemptStart').length, 1);
    assert.equal(armed.counted(), 0, 'and still no demo');
    // The page holds the run on its pause sheet; a ghost's file that lands meanwhile must not turn it into the TV demo.
    game.setPauseHold(true);
    assert.equal(game.setRivalGhost(duel), true);
    assert.equal(armed.counted(), 0, 'nor one behind the pause sheet');
    game.dispose();
});

await check('reset(true) after a run is a fresh one: the same start and every per-attempt hook, without a new Game', async () => {
    const session = build();
    assert.equal(await finish(session), 'resolved');
    const { game, log } = session;
    const simState = () => structuredClone(game.sim.state);
    let now = 1_000_000;
    const { now: realNow } = performance;
    performance.now = () => now;
    const drive = (frames) => {
        const path = [];
        for (let i = 0; i < frames; i++) {
            now += 1000 / 60;
            browser.frame(now);
            path.push(game.sim.state.x, game.sim.state.z, game.sim.state.vForward);
        }
        return path;
    };
    try {
        game.setOpponents(0);
        game.autoThrottle = true;
        const spawn = simState();
        game.start();
        const first = drive(90);
        assert.ok(game.sim.state.vForward > 5, 'the car drives');
        assert.ok(game.longestFrameMs > 0);
        log.length = 0;
        game.reset(true);
        assert.deepEqual(simState(), spawn, 'back at the spawn, at rest');
        assert.deepEqual(log.map(([name]) => name).filter((name) => name !== 'onTargetChange'), ['onRaceFinish', 'onResultClear', 'onLaunch', 'onAttemptStart']);
        assert.deepEqual(log.find(([name]) => name === 'onLaunch'), ['onLaunch', null], 'a solo run has no lights');
        assert.deepEqual([game.longestFrameMs, game.running, game.sim.phase === 'finished', game.lastLapAnalysis], [0, true, false, null]);
        assert.deepEqual(drive(90), first, 'the same inputs drive the same metres');
    } finally {
        performance.now = realNow;
    }
    game.dispose();
});

await check('a preset changed before the first start asks H3 for its own scale, by the tier or by the pixels; one changed while driving keeps the scale', async () => {
    const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false, particles: 1, dpr: 2 };
    const AUTO = { ...HIGH, adaptive: true, csmQuality: 'auto', dpr: 1.5 };
    const MEDIUM = { ...HIGH, shadows: 'low', csmQuality: 'medium', particles: 0.75, dpr: 1.5 };
    const LOW = { ...HIGH, postFx: false, shadows: 'low', csmQuality: 'low', particles: 0.5, dpr: 1 };
    const { devicePixelRatio } = globalThis;
    /** The scale, and whether it waits to be measured. */
    const opens = ({ baseDpr, renderScale, jumpPending, renderer }) => {
        assert.ok(Math.abs(renderer.getPixelRatio() - baseDpr * renderScale) < 1e-9, 'the canvas has the scale\'s pixels');
        return [renderScale, jumpPending];
    };
    globalThis.devicePixelRatio = 2;
    localStorage.clear();
    try {
        const first = build({ options: { quality: HIGH } });
        assert.equal(await finish(first), 'resolved');
        if (phone) {
            first.game.renderScale = 0.8;
            first.game.setQuality({ dpr: 1 });
            assert.deepEqual(opens(first.game), [0.8, false], 'a phone keeps the scale it has');
            first.game.dispose();
            return;
        }
        assert.deepEqual(opens(first.game), [1, true], 'nothing stored');
        // What the race's first window stores for High.
        Object.assign(first.game, { renderScale: 0.7, frameAvgMs: 24, jumpProven: true });
        first.game.qualityMemory.save(first.game);
        first.game.dispose();

        const second = build({ options: { quality: HIGH } });
        assert.equal(await finish(second), 'resolved');
        const { game } = second;
        assert.deepEqual(opens(game), [0.7, false], 'High opens at its own');
        for (const [name, preset, tier] of [['Medium', MEDIUM, 'M'], ['Auto, High\'s tier with fewer pixels', AUTO, 'H'], ['Low', LOW, 'L']]) {
            game.setQuality(preset);
            assert.deepEqual([game.renderTier.tier, ...opens(game)], [tier, 1, true], `${name} does not`);
            // As the attract demo's one jump leaves it.
            Object.assign(game, { renderScale: 0.8, jumpPending: false });
        }
        game.setQuality({ particles: 0.25 });
        assert.deepEqual([game.renderScale, game.jumpPending], [0.8, false], 'neither the tier nor the pixels');
        game.setQuality({ dpr: 1.5 });
        assert.deepEqual([game.renderTier.tier, ...opens(game)], ['L', 1, true], 'more pixels on the same tier');
        game.setQuality(HIGH);
        assert.deepEqual(opens(game), [0.7, false], 'High again');
        game.start();
        game.setQuality(MEDIUM);
        assert.deepEqual(opens(game), [0.7, false], 'on the road the scale stays');
        game.dispose();
    } finally {
        globalThis.devicePixelRatio = devicePixelRatio;
        localStorage.clear();
    }
});

await check('the ghost\'s file is asked for every time, and comes from the browser when there is no network', async () => {
    const GHOST = `/game-ghosts/${TRACK}.json`;
    const asked = () => browser.requests.filter(({ path }) => path === GHOST).map(({ cache }) => cache);
    const before = asked().length;
    assert.ok(before > 0);
    assert.ok(asked().every((cache) => cache === 'no-cache'), 'its address has no version');

    browser.unreachable.add(GHOST);
    const session = build();
    assert.equal(await finish(session), 'resolved');
    for (let turn = 0; turn < 20; turn++) {
        await tick();
    }
    browser.unreachable.clear();
    assert.deepEqual(asked().slice(before), ['no-cache', 'force-cache']);
    assert.equal(session.game.getTarget().kind, 'official');
    session.game.dispose();
});

assert.deepEqual(warnings.filter((line) => !/THREE\./.test(line)), [], 'no warning on the way');
console.log(`construction-phases-selftest: ${checks} checks passed (${phone ? 'phone' : 'desktop'}, ${PHASES.length} phases)`);
process.exit(0);
