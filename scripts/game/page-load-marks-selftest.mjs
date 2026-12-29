/**
 * Step 7 W4.18 (PAGE, LD-A112 §4.2): the /game page sets TELEMETRY's four
 * `padok:*` User Timing marks itself, in place of Game.js (plan §4.4 item 11),
 * and each fires at the moment Game.js would have set it:
 *
 *   padok:click    the „Карай“ click: startGame's entry, in the click's task,
 *                  before the first await (Game.js is not even loaded then);
 *   padok:warmup   the warm-up stage's start: the Game constructor's return
 *                  (the page's setLoadStage('warmup'));
 *   padok:ready    the warm-up's end: Game's `ready` chain sets warmedUp;
 *   padok:started  the attempt's start: Game's #notify(onAttemptStart).
 *
 * The proof runs the page's own code, cut from Index.vue, on a stubbed Game
 * whose ready chain has Game.js's shape (constructor → assets → warm-up →
 * warmedUp) and whose start()/reset() notify like Game.js. A fake clock
 * moves only when a macrotask starts, so a mark that shares the Game
 * moment's time ran in the same task. TELEMETRY's own loadNumbers() and
 * firstMinuteData() read the marks, as the live page does.
 *
 * Also: a double start sets no second click; the load's numbers ride on the
 * first attempt only; the first minute goes once per page load, at the
 * run's end when that comes before 60 s (a guest's start post, a player's
 * heartbeat), with the quality steps Game reported.
 *
 * CPU only: no browser, no build, no network.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { firstMinuteData, loadNumbers } from '../../resources/js/game/sessionTracker.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The page is Index.vue and GameStage.vue (step 7 W5.6), read as one, as GamePageTest's gamePageSource() does.
const page = ['Pages/Game/Index.vue', 'Components/Game/GameStage.vue']
    .map((file) => readFileSync(join(root, 'resources/js', file), 'utf8'))
    .join('\n');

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

/** A top-level `const name = …` declaration of the page's script, through its closing `};` at column 0. */
function declaration(name) {
    const start = page.indexOf(`\nconst ${name} = `);
    assert.ok(start >= 0, `Index.vue declares ${name}`);
    assert.equal(page.indexOf(`\nconst ${name} = `, start + 1), -1, `${name} is declared once`);
    const end = page.indexOf('\n};\n', start);
    assert.ok(end > start, `${name} ends with a top-level };`);
    return page.slice(start + 1, end + 3);
}

/** A top-level `let name = …;` line of the page's script. */
function letLine(name) {
    const match = page.match(new RegExp(`^let ${name} = [^\\n]*;`, 'm'));
    assert.ok(match, `Index.vue declares let ${name}`);
    return match[0];
}

const STEP_MS = 250;
const RESOURCES = [{ name: 'https://padok.bg/build/assets/Game-x1y2.js', offset: 10, duration: 190 }];

/**
 * The page's load and attempt code from Index.vue, run in a scope whose free
 * names are stubs; `authUser` decides guest or player.
 */
function harness({ player = false } = {}) {
    let now = 0;
    const moments = {};
    const marks = [];
    const timers = new Map();
    const calls = [];
    let cleared = 0;
    let stageAtMark = {};

    /** A macrotask that moves the clock first: equal times = the same task. */
    const macrotask = (work) => new Promise((resolve, reject) => {
        setTimeout(() => {
            now += STEP_MS;
            try {
                resolve(work());
            } catch (error) {
                reject(error);
            }
        }, 0);
    });

    const performance = {
        now: () => now,
        mark(name) {
            marks.push({ name, startTime: now });
            stageAtMark[name] = state.loadStage();
        },
        clearResourceTimings() {
            cleared += 1;
            calls.push(['clearResourceTimings', now]);
        },
        getEntriesByName: (name, type) => (type === 'mark' ? marks.filter((mark) => mark.name === name) : []),
        getEntriesByType(type) {
            const click = marks.findLast((mark) => mark.name === 'padok:click')?.startTime ?? 0;
            return type === 'resource'
                ? RESOURCES.map((file) => ({ name: file.name, startTime: click + file.offset, responseEnd: click + file.offset + file.duration }))
                : [];
        },
    };

    /** Game.js's load and attempt shape; a moment is where Game.js would mark. */
    class StubGame {
        constructor(canvas, data, onTelemetry, onFinish, options) {
            this.options = options;
            this.failed = false;
            this.lowPower = false;
            this.warmedUp = false;
            this.started = false;
            this.onProgress = options.onProgress;
            const assetsReady = macrotask(() => 'assets');
            const shadowModuleReady = Promise.resolve();
            this.ready = Promise.all([assetsReady])
                .then(() => shadowModuleReady.then(() => this.#warmup()))
                .then(() => {
                    this.warmedUp = true;
                    this.onProgress(1);
                    moments.ready = now;
                });
            moments.warmup = now;
        }

        #warmup() {
            return macrotask(() => 'linked');
        }

        #notify(callback, payload) {
            if (typeof callback !== 'function') {
                return;
            }
            try {
                callback(payload);
            } catch (error) {
                calls.push(['observer threw', error]);
            }
        }

        start() {
            this.started = true;
            moments.started = now;
            this.#notify(this.onAttemptStart);
        }

        reset() {
            if (this.started) {
                moments.restarted = now;
                this.#notify(this.onAttemptStart);
            }
        }

        qualityStep() {
            this.#notify(this.onQualityStage, { stage: 1, applied: true });
        }

        firstMinuteStats() {
            return { programs: 41, longestFrameMs: 123 };
        }

        resize() {}

        startAttract() {}
    }

    const response = { ok: true, status: 200, json: () => Promise.resolve({ name: 'test' }) };
    const explicit = {
        performance,
        console: { error: (...args) => calls.push(['console.error', ...args]), warn() {}, log() {} },
        window: {
            setTimeout(callback, ms) {
                const id = timers.size + 1;
                timers.set(id, { callback, ms });
                return id;
            },
            clearTimeout(id) {
                calls.push(['clearTimeout', id]);
                timers.delete(id);
            },
            addEventListener() {},
            removeEventListener() {},
        },
        importGameModule: () => macrotask(() => ({ Game: StubGame })),
        fetch: () => macrotask(() => response),
        nextTick: (callback) => Promise.resolve().then(callback),
        // In a browser the page and sessionTracker.js share one global
        // `performance`; here the page's is the fake, so it is handed over.
        loadNumbers: () => loadNumbers(performance),
        firstMinuteData,
        webglProbeResult: { webgl2: true, blocked: false, status: 'ok' },
        loading: { value: false },
        loadingSlug: { value: null },
        selectedTrack: { value: null },
        canvas: { value: {} },
        game: { value: null },
        rivals: { value: 'solo' },
        authUser: { value: player ? { id: 7, name: 'Тест' } : null },
        recordVisit: (...args) => calls.push(['recordVisit', ...args]),
        sessionTracker: {
            start: (...args) => calls.push(['tracker.start', ...args]),
            heartbeat: (...args) => calls.push(['tracker.heartbeat', ...args]),
            pause() {},
            end: (...args) => calls.push(['tracker.end', ...args]),
            lapCompleted() {},
        },
    };

    // Every other free name is an inert stub: callable, any property is
    // another stub, never a thenable, and it keeps what is assigned to it.
    const stub = (label) => {
        const stored = new Map();
        return new Proxy(function stubbed() {}, {
            apply: () => stub(`${label}()`),
            construct: () => stub(`new ${label}`),
            get(target, key) {
                if (key === 'then' || key === Symbol.iterator || key === Symbol.asyncIterator) {
                    return undefined;
                }
                if (key === Symbol.toPrimitive) {
                    return (hint) => (hint === 'number' ? 0 : '');
                }
                if (stored.has(key)) {
                    return stored.get(key);
                }
                const value = stub(`${label}.${String(key)}`);
                stored.set(key, value);
                return value;
            },
            set(target, key, value) {
                stored.set(key, value);
                return true;
            },
        });
    };
    const GLOBALS = new Set(['Promise', 'Math', 'Number', 'Object', 'Array', 'JSON', 'Error', 'TypeError', 'Set', 'Map', 'WeakMap',
        'Symbol', 'String', 'Boolean', 'undefined', 'NaN', 'Infinity', 'isFinite', 'parseInt', 'parseFloat', 'Date', 'RegExp']);
    const assigned = new Map();
    const scope = new Proxy({}, {
        has: (target, key) => typeof key === 'string' && !GLOBALS.has(key),
        get(target, key) {
            if (key === Symbol.unscopables) {
                return undefined;
            }
            if (assigned.has(key)) {
                return assigned.get(key);
            }
            if (key in explicit) {
                return explicit[key];
            }
            const value = stub(String(key));
            assigned.set(key, value);
            return value;
        },
        set(target, key, value) {
            assigned.set(key, value);
            return true;
        },
    });

    const source = [
        letLine('gameLoadRun'), letLine('loadStage'), letLine('loadWatch'),
        declaration('setLoadStage'), declaration('markLoadProgress'),
        declaration('markLoad'), letLine('loadNumbersDue'), letLine('firstMinute'), declaration('sendFirstMinute'),
        declaration('beginTrackingAttempt'), declaration('startGame'),
    ].join('\n');
    // The repo's own page source, as cockpit-load-selftest runs Game.js's; a
    // sloppy-mode Function, so that `with` gives it the stub scope.
    const factory = new Function('scope', `with (scope) {\n${source}\nreturn { startGame, sendFirstMinute, loadStage: () => loadStage };\n}`);
    const state = factory(scope);

    return {
        state,
        moments,
        marks,
        timers,
        calls,
        explicit,
        macrotask,
        now: () => now,
        cleared: () => cleared,
        stageAtMark: () => stageAtMark,
        markTime: (name) => marks.findLast((mark) => mark.name === `padok:${name}`)?.startTime,
        markCount: (name) => marks.filter((mark) => mark.name === `padok:${name}`).length,
    };
}

const TRACK = { slug: 'monza', name: 'Монца', location: 'Монца' };

/** A click on „Карай“, the load to `ready`, then the tap that starts the run. */
async function loadAndStart(h) {
    const clickAt = h.now();
    const loaded = h.state.startGame(TRACK);
    // The keyboard's second press during the load: the guard drops it.
    await h.state.startGame(TRACK);
    await loaded;
    assert.equal(h.calls.filter((call) => call[0] === 'console.error').length, 0, 'the load ran to its end without an error');
    assert.ok(h.explicit.game.value, 'the game was created');
    assert.equal(h.explicit.game.value.warmedUp, true, 'and warmed up');
    await h.macrotask(() => h.explicit.game.value.start());
    return clickAt;
}

await check('the page cuts its load and attempt code from Index.vue (each declared once)', () => {
    for (const name of ['markLoad', 'sendFirstMinute', 'beginTrackingAttempt', 'startGame', 'setLoadStage']) {
        assert.ok(declaration(name).length > 0);
    }
    for (const name of ['click', 'warmup', 'ready', 'started']) {
        assert.equal(page.split(`markLoad('${name}');`).length - 1, 1, `markLoad('${name}') once`);
    }
    assert.match(page, /instance\.onAttemptStart = beginTrackingAttempt;/);
});

await check('padok:click: at the click, in its task, before the load awaits anything; a fresh resource buffer first', async () => {
    const h = harness();
    const clickAt = await loadAndStart(h);
    assert.equal(h.markTime('click'), clickAt, 'the click mark carries the click’s time');
    assert.equal(h.markCount('click'), 1, 'the second press set no second click');
    assert.equal(h.cleared(), 1, 'one clearResourceTimings, the first press’s');
    assert.ok(h.calls.findIndex((call) => call[0] === 'clearResourceTimings') === 0, 'cleared before anything else was recorded');
});

await check('padok:warmup: the Game constructor’s return, the same task, with the page’s stage set to warmup', async () => {
    const h = harness();
    await loadAndStart(h);
    assert.equal(typeof h.moments.warmup, 'number');
    assert.equal(h.markTime('warmup'), h.moments.warmup);
    assert.equal(h.stageAtMark()['padok:warmup'], 'warmup');
    assert.ok(h.markTime('warmup') > h.markTime('click'), 'the chunk and the track came between (other tasks)');
});

await check('padok:ready: where Game’s ready chain sets warmedUp, the same task; the load stage is over', async () => {
    const h = harness();
    await loadAndStart(h);
    assert.equal(typeof h.moments.ready, 'number');
    assert.equal(h.markTime('ready'), h.moments.ready);
    assert.equal(h.stageAtMark()['padok:ready'], null);
    assert.ok(h.markTime('ready') > h.markTime('warmup'), 'the assets and the warm-up came between (other tasks)');
});

await check('padok:started: Game’s #notify(onAttemptStart), the same moment (start and reset alike)', async () => {
    const h = harness();
    await loadAndStart(h);
    assert.equal(h.markTime('started'), h.moments.started);
    assert.ok(h.markTime('started') > h.markTime('ready'), 'the tap on „Карай“ is a task of its own');
    await h.macrotask(() => h.explicit.game.value.reset());
    assert.equal(h.markTime('started'), h.moments.restarted, 'a restart’s mark is the latest');
    assert.equal(h.markCount('started'), 2);
});

await check('TELEMETRY’s loadNumbers() reads the four marks into the first attempt’s start (guest)', async () => {
    const h = harness();
    await loadAndStart(h);
    const starts = h.calls.filter((call) => call[0] === 'recordVisit' && call[1] === 'start');
    assert.equal(starts.length, 1);
    const load = starts[0][2];
    const coarse = (ms) => Math.round(ms / 100) * 100;
    assert.equal(load.load_ms, coarse(h.markTime('ready') - h.markTime('click')));
    assert.equal(load.warmup_ms, coarse(h.markTime('ready') - h.markTime('warmup')));
    assert.equal(load.chunk_ms, coarse(RESOURCES[0].duration), 'the Game chunk from Resource Timing');
    assert.equal(load.glb_ms, null);
    assert.equal(load.tex_ms, null);
    assert.ok(load.load_ms > 0 && load.warmup_ms > 0 && load.load_ms > load.warmup_ms);
});

await check('the first minute: once per page load, at the run’s end before 60 s, with Game’s numbers and steps (guest)', async () => {
    const h = harness();
    await loadAndStart(h);
    const minute = [...h.timers.entries()].find(([, timer]) => timer.ms === 60_000);
    assert.ok(minute, 'a 60-s timer from the first start');
    h.explicit.game.value.qualityStep();
    await h.macrotask(() => h.explicit.game.value.reset());
    const starts = h.calls.filter((call) => call[0] === 'recordVisit' && call[1] === 'start');
    assert.equal(starts.length, 3, 'the first attempt, the first minute, the restart');
    assert.deepEqual(starts[1][2], firstMinuteData({ programs: 41, longestFrameMs: 123 }, 1));
    assert.deepEqual(starts[1][2], { programs: 41, long_frame_ms: 120, stage_changes: 1 });
    assert.equal(starts[2][2], null, 'a restart carries no load numbers');
    assert.ok(h.calls.some((call) => call[0] === 'clearTimeout' && call[1] === minute[0]), 'the 60-s timer is cleared');
    minute[1].callback();
    h.state.sendFirstMinute(true);
    assert.equal(h.calls.filter((call) => call[0] === 'recordVisit').length, 3, 'nothing more: once per page load');
});

await check('a player: the load numbers ride on tracker.start, the first minute on a heartbeat at 60 s', async () => {
    const h = harness({ player: true });
    await loadAndStart(h);
    const start = h.calls.find((call) => call[0] === 'tracker.start');
    assert.ok(start, 'the run started');
    assert.equal(start[2].load_ms, Math.round((h.markTime('ready') - h.markTime('click')) / 100) * 100);
    assert.equal(h.calls.filter((call) => call[0] === 'recordVisit').length, 0, 'no guest visit for a player');
    const minute = [...h.timers.values()].find((timer) => timer.ms === 60_000);
    minute.callback();
    const beats = h.calls.filter((call) => call[0] === 'tracker.heartbeat');
    assert.equal(beats.length, 1);
    assert.deepEqual(beats[0][1], { programs: 41, long_frame_ms: 120, stage_changes: 0 });
    await h.macrotask(() => h.explicit.game.value.reset());
    const starts = h.calls.filter((call) => call[0] === 'tracker.start');
    assert.equal(starts.length, 2);
    assert.deepEqual(starts[1][2], {}, 'a restart’s run carries no load numbers');
    assert.equal(h.calls.filter((call) => call[0] === 'tracker.heartbeat').length, 1, 'the first minute went once');
});

console.log(`Page load marks: ${checks} checks passed.`);
