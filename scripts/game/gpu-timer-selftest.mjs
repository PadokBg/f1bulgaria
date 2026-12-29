/**
 * DEV GPU timer (resources/js/game/gpuTimer.js).
 *
 *   node scripts/game/gpu-timer-selftest.mjs [--build]
 *
 * Default (fast, no browser): a fake WebGL 2 context that enforces the one
 * active TIME_ELAPSED query rule and resolves queries only after a simulated
 * task boundary. Checks segment attribution for nested passes, in-order
 * non-blocking readback, the frames-in-flight cap, disjoint and overflow
 * handling, CPU-only fallback, context loss, stale frames, disposal (every
 * query deleted once), renderer/composer instrumentation and its exact
 * restore (also after three replaces info and shadowMap on a context
 * restore), one wrap per renderer (instrumentRenderer refuses a second,
 * attachGpuTimer returns the live one), label names that survive
 * minification, and zero allocations per steady-state frame.
 *
 * --build also proves the production strip with Vite: the DEV-gated dynamic
 * import is absent from a production bundle and present in a development
 * one; once Game.js imports gpuTimer.js, the real Game.js chunk is checked
 * the same way (~20-40 s).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    GPU_TIMER_LIMITS,
    attachGpuTimer,
    createGpuTimer,
    formatGpuTimerSummary,
    instrumentRenderer,
    passLabel,
} from '../../resources/js/game/gpuTimer.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TIMER_MODULE = join(ROOT, 'resources', 'js', 'game', 'gpuTimer.js');
/** Strings only gpuTimer.js ships; three.module.js contains none of them. */
const MARKERS = ['EXT_disjoint_timer_query_webgl2', '__padokGpuTimer', 'padokGpuTimer'];

if (process.argv[2] === '--build-child') {
    await buildChild(process.argv[3], process.argv[4], process.argv[5]);
    process.exit(0);
}

let checks = 0;
/**
 * @param {string} name
 * @param {() => void} run
 */
function check(name, run) {
    run();
    checks++;
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------------------------------------------------------------- fake WebGL 2

/**
 * A WebGL 2 context reduced to the query API. GPU work is scripted with
 * draw(ms): it adds to the running query. Queries resolve only in
 * finishTask(), as WebGL resolves them only after control returns to the
 * browser. With strict off (the allocation check) it skips its own asserts,
 * which allocate, and is allocation-free once the query pool exists.
 *
 * @param {{supported?: boolean, strict?: boolean}} [options]
 */
function createFakeGl({ supported = true, strict = true } = {}) {
    const TIME_ELAPSED_EXT = 0x88bf;
    const GPU_DISJOINT_EXT = 0x8fbb;
    const ext = { TIME_ELAPSED_EXT, GPU_DISJOINT_EXT, QUERY_COUNTER_BITS_EXT: 0x8864 };
    const queries = [];
    const gl = {
        QUERY_RESULT: 0x8866,
        QUERY_RESULT_AVAILABLE: 0x8867,
        calls: 0,
        created: 0,
        deleted: 0,
        disjoint: false,
        lost: false,
        active: null,
        idleNs: 0,
        getExtension(name) {
            return name === 'EXT_disjoint_timer_query_webgl2' && supported ? ext : null;
        },
        createQuery() {
            gl.calls++;
            gl.created++;
            const query = { ns: 0, ended: false, available: false, deleted: false };
            queries.push(query);
            return query;
        },
        beginQuery(target, query) {
            gl.calls++;
            if (strict) {
                assert.equal(target, TIME_ELAPSED_EXT);
                assert.ok(query && !query.deleted, 'beginQuery on a live query');
                // WebGL: INVALID_OPERATION when a TIME_ELAPSED query is already active.
                assert.equal(gl.active, null, 'two TIME_ELAPSED queries active at once');
            }
            query.ns = 0;
            query.ended = false;
            query.available = false;
            gl.active = query;
        },
        endQuery(target) {
            gl.calls++;
            if (strict) {
                assert.equal(target, TIME_ELAPSED_EXT);
                assert.notEqual(gl.active, null, 'endQuery without an active query');
            }
            gl.active.ended = true;
            gl.active = null;
        },
        getQueryParameter(query, pname) {
            gl.calls++;
            if (pname === gl.QUERY_RESULT_AVAILABLE) {
                return query.available;
            }
            if (strict) {
                assert.equal(pname, gl.QUERY_RESULT);
                assert.ok(query.available, 'QUERY_RESULT read before QUERY_RESULT_AVAILABLE');
            }
            return query.ns;
        },
        getParameter(pname) {
            gl.calls++;
            if (strict) {
                assert.equal(pname, GPU_DISJOINT_EXT);
            }
            const value = gl.disjoint;
            gl.disjoint = false;
            return value;
        },
        deleteQuery(query) {
            gl.calls++;
            assert.ok(!query.deleted, 'query deleted twice');
            query.deleted = true;
            gl.deleted++;
        },
        isContextLost() {
            return gl.lost;
        },
        /** @param {number} ms GPU time of the next commands */
        draw(ms) {
            // Integer nanoseconds, as a real driver reports (Smis: the fake allocates nothing).
            if (gl.active !== null) {
                gl.active.ns += Math.round(ms * 1e6);
            } else {
                gl.idleNs += Math.round(ms * 1e6);
            }
        },
        finishTask() {
            for (let i = 0; i < queries.length; i++) {
                if (queries[i].ended) {
                    queries[i].available = true;
                }
            }
        },
        /** A query that never resolves (driver hang). */
        stall() {
            for (let i = 0; i < queries.length; i++) {
                queries[i].available = false;
                queries[i].ended = false;
            }
        },
    };

    return gl;
}

/** A clock the test advances by hand. */
function createClock() {
    const clock = { t: 0, now: () => clock.t, advance: (ms) => { clock.t += ms; } };
    return clock;
}

/**
 * One frame shaped like the composer onboard: scene (with the shadow maps
 * nested inside), bloom, grade, output. GPU: scene 4 = 1 + 3 around shadows 2.
 */
function composerFrame(timer, gl, clock) {
    timer.beginFrame();
    clock.advance(0.5);
    timer.push('scene');
    clock.advance(0.1);
    gl.draw(1);
    timer.push('shadows');
    clock.advance(0.2);
    gl.draw(2);
    timer.pop();
    clock.advance(0.3);
    gl.draw(3);
    timer.pop();
    clock.advance(0.05);
    timer.push('bloom');
    gl.draw(0.5);
    clock.advance(0.04);
    timer.pop();
    timer.push('grade');
    gl.draw(0.25);
    clock.advance(0.02);
    timer.pop();
    timer.push('output');
    gl.draw(0.125);
    clock.advance(0.01);
    timer.pop();
    // JS after the last pass (HUD telemetry): not in any label.
    clock.advance(1);
    timer.endFrame();
}

/**
 * One steady-state composer frame for the allocation probe (lib/allocation-probe.mjs
 * runs it in a fresh TurboFan child, so the other checks' fakes cannot leave
 * the timer's call sites polymorphic).
 *
 * @param {boolean} leak Control run: the frame callback keeps one small object per frame
 * @returns {(i: number) => void}
 */
function allocationFrame(leak) {
    const gl = createFakeGl({ strict: false });
    // A clock returning fractional milliseconds, like performance.now().
    const clockTime = new Float64Array(1);
    const timer = createGpuTimer(gl, { now: () => (clockTime[0] += 0.0137) });
    const sink = new Float64Array(1);
    const kept = new Array(16).fill(null);
    timer.onFrame = (frame) => {
        sink[0] += frame.gpuTotalMs + frame.cpuMs;
        if (leak) {
            kept[frame.serial % kept.length] = { serial: frame.serial };
        }
    };
    const ids = ['scene', 'shadows', 'bloom', 'grade', 'output'].map((name) => timer.label(name));

    return () => {
        timer.beginFrame();
        timer.push(ids[0]);
        gl.draw(1);
        timer.push(ids[1]);
        gl.draw(2);
        timer.pop();
        timer.pop();
        for (let i = 2; i < ids.length; i++) {
            timer.push(ids[i]);
            gl.draw(0.5);
            timer.pop();
        }
        timer.endFrame();
        gl.finishTask();
        timer.poll();
    };
}

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(allocationFrame(process.argv[3] === 'leak'), { frames: 5000 });
    process.exit(0);
}

// ---------------------------------------------------------------- timer core

check('nested passes: back-to-back segments, exact attribution, never two queries active', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    assert.equal(timer.supported, true);
    const frames = [];
    timer.onFrame = (frame) => frames.push({
        serial: frame.serial,
        gpuValid: frame.gpuValid,
        total: frame.gpuTotalMs,
        segments: frame.segments,
        gpu: Object.fromEntries(timer.labelNames.map((name, id) => [name, frame.gpuByLabel[id]])),
        cpu: Object.fromEntries(timer.labelNames.map((name, id) => [name, frame.cpuByLabel[id]])),
        cpuMs: frame.cpuMs,
        cpuFrameMs: frame.cpuFrameMs,
    });
    composerFrame(timer, gl, clock);
    assert.equal(gl.active, null, 'no query left running after endFrame');
    assert.equal(timer.poll(), 0, 'nothing resolves before the task boundary');
    assert.equal(frames.length, 0);
    gl.finishTask();
    assert.equal(timer.poll(), 1);
    const [frame] = frames;
    assert.equal(frame.serial, 1);
    assert.equal(frame.gpuValid, true);
    assert.equal(frame.segments, 6, 'scene, shadows, scene, bloom, grade, output');
    assert.ok(near(frame.gpu.scene, 4) && near(frame.gpu.shadows, 2) && near(frame.gpu.bloom, 0.5));
    assert.ok(near(frame.gpu.grade, 0.25) && near(frame.gpu.output, 0.125));
    assert.ok(near(frame.total, 6.875));
    assert.equal(gl.idleNs, 0, 'every draw fell inside a timed segment');
    // CPU: each label gets only its own time (scene excludes the nested shadows).
    assert.ok(near(frame.cpu.scene, 0.4, 1e-9), `scene cpu ${frame.cpu.scene}`);
    assert.ok(near(frame.cpu.shadows, 0.2, 1e-9));
    assert.ok(near(frame.cpuMs, 0.4 + 0.2 + 0.04 + 0.02 + 0.01, 1e-9), 'the 0.05 ms between passes and the tail are unlabelled');
    assert.ok(near(frame.cpuFrameMs, 2.22, 1e-9));
    timer.dispose();
});

check('GPU idle between passes is not timed', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const totals = [];
    timer.onFrame = (frame) => totals.push(frame.gpuTotalMs);
    timer.beginFrame();
    gl.draw(5); // e.g. a texture upload before the first pass: outside any label
    timer.push('scene');
    gl.draw(1);
    timer.pop();
    gl.draw(7);
    timer.endFrame();
    gl.finishTask();
    timer.poll();
    assert.deepEqual(totals, [1]);
    timer.dispose();
});

check('frames resolve oldest first; a full ring skips GPU timing instead of blocking', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    const serials = [];
    timer.onFrame = (frame) => serials.push(frame.serial);
    const extra = 3;
    for (let i = 0; i < GPU_TIMER_LIMITS.framesInFlight + extra; i++) {
        composerFrame(timer, gl, clock);
    }
    assert.equal(timer.counters.skipped, extra);
    assert.equal(gl.created, GPU_TIMER_LIMITS.framesInFlight * 6, 'queries only for recorded frames');
    gl.finishTask();
    assert.equal(timer.poll(), GPU_TIMER_LIMITS.framesInFlight);
    assert.deepEqual(serials, Array.from({ length: GPU_TIMER_LIMITS.framesInFlight }, (_, i) => i + 1));
    // The ring is free again and its queries are reused.
    composerFrame(timer, gl, clock);
    gl.finishTask();
    timer.poll();
    assert.equal(serials.at(-1), GPU_TIMER_LIMITS.framesInFlight + 1);
    assert.equal(gl.created, GPU_TIMER_LIMITS.framesInFlight * 6, 'no new queries once the pool exists');
    timer.dispose();
});

check('frameSerial names the open frame as onFrame will, and is 0 while timing is skipped', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const seen = [];
    timer.onFrame = (frame) => seen.push(frame.serial);
    const opened = [];
    for (let i = 0; i < GPU_TIMER_LIMITS.framesInFlight + 1; i++) {
        timer.beginFrame();
        opened.push(timer.frameSerial);
        timer.push('scene');
        timer.pop();
        timer.endFrame();
    }
    assert.equal(timer.frameSerial, 0, 'no open frame');
    assert.equal(opened.at(-1), 0, 'the frame that found the ring full');
    gl.finishTask();
    timer.poll();
    assert.deepEqual(seen, opened.slice(0, -1));
    timer.dispose();
});

check('a partially finished ring resolves only up to the first unfinished frame', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const serials = [];
    timer.onFrame = (frame) => serials.push(frame.serial);
    for (let i = 0; i < 3; i++) {
        timer.beginFrame();
        timer.push('scene');
        gl.draw(1);
        timer.pop();
        timer.endFrame();
        if (i === 1) {
            gl.finishTask();
        }
    }
    assert.equal(timer.poll(), 2);
    assert.deepEqual(serials, [1, 2]);
    gl.finishTask();
    assert.equal(timer.poll(), 1);
    assert.deepEqual(serials, [1, 2, 3]);
    timer.dispose();
});

check('a disjoint event voids the frames read with it, not later ones', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    const valid = [];
    timer.onFrame = (frame) => valid.push([frame.gpuValid, frame.gpuTotalMs]);
    composerFrame(timer, gl, clock);
    composerFrame(timer, gl, clock);
    gl.finishTask();
    gl.disjoint = true;
    timer.poll();
    composerFrame(timer, gl, clock);
    gl.finishTask();
    timer.poll();
    assert.deepEqual(valid.map(([ok]) => ok), [false, false, true]);
    assert.equal(valid[0][1], 0, 'no time reported from a disjoint frame');
    assert.equal(timer.counters.disjoint, 2);
    timer.dispose();
});

check('segment overflow reports the frame without GPU time and caps the pool', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const frames = [];
    timer.onFrame = (frame) => frames.push([frame.gpuValid, frame.segments]);
    timer.beginFrame();
    for (let i = 0; i < GPU_TIMER_LIMITS.segments + 10; i++) {
        timer.push('decal');
        gl.draw(0.01);
        timer.pop();
    }
    timer.endFrame();
    assert.equal(gl.created, GPU_TIMER_LIMITS.segments);
    gl.finishTask();
    timer.poll();
    assert.deepEqual(frames, [[false, GPU_TIMER_LIMITS.segments]]);
    assert.equal(timer.counters.overflow, 1);
    timer.dispose();
});

check('without the extension: CPU-only frames, no GL calls, summary says n/a', () => {
    const gl = createFakeGl({ supported: false });
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    assert.equal(timer.supported, false);
    const cpu = [];
    timer.onFrame = (frame) => cpu.push([frame.gpuValid, frame.cpuMs]);
    for (let i = 0; i < 3; i++) {
        composerFrame(timer, gl, clock);
        timer.poll();
    }
    assert.equal(gl.calls, 0, 'no WebGL query calls at all');
    assert.equal(cpu.length, 3, 'CPU frames still resolve, in order');
    assert.ok(cpu.every(([ok, ms]) => ok === false && near(ms, 0.67, 1e-9)));
    const summary = timer.summary();
    assert.equal(summary.supported, false);
    assert.equal(summary.frames, 3);
    assert.equal(summary.gpuFrames, 0);
    assert.equal(summary.gpu.mean, 0);
    assert.match(formatGpuTimerSummary(summary), /n\/a \(no EXT_disjoint_timer_query_webgl2\)/);
    timer.dispose();
});

check('context loss drops pending frames and forgets dead queries; restore starts a fresh pool', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    let resolved = 0;
    timer.onFrame = () => resolved++;
    composerFrame(timer, gl, clock);
    gl.lost = true;
    assert.equal(timer.poll(), 0);
    assert.equal(timer.counters.dropped, 1);
    composerFrame(timer, gl, clock);
    assert.equal(timer.counters.skipped, 1, 'no timing while the context is lost');
    gl.lost = false;
    const before = gl.created;
    composerFrame(timer, gl, clock);
    assert.equal(gl.created, before + 6, 'fresh queries after the restore');
    gl.finishTask();
    timer.poll();
    assert.equal(resolved, 1);
    timer.dispose();
    assert.equal(gl.deleted, 6, 'only live queries are deleted; the lost ones are forgotten');
});

check('a frame that never resolves is dropped after stalePolls polls', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    timer.beginFrame();
    timer.push('scene');
    timer.pop();
    timer.endFrame();
    gl.stall();
    for (let i = 0; i <= GPU_TIMER_LIMITS.stalePolls; i++) {
        timer.poll();
    }
    assert.equal(timer.counters.dropped, 1);
    timer.dispose();
});

check('dispose deletes every query exactly once and makes the timer inert', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    for (let i = 0; i < 4; i++) {
        composerFrame(timer, gl, clock);
    }
    timer.beginFrame();
    timer.push('scene'); // disposed mid-region: the running query ends first
    timer.dispose();
    assert.equal(gl.active, null);
    assert.equal(gl.deleted, gl.created);
    const calls = gl.calls;
    timer.dispose();
    timer.beginFrame();
    timer.push('scene');
    timer.pop();
    timer.endFrame();
    timer.poll();
    assert.equal(gl.calls, calls, 'no GL calls after dispose');
});

check('an unbalanced region is cut at the frame boundary', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    timer.beginFrame();
    timer.push('scene');
    timer.push('shadows');
    timer.endFrame();
    assert.equal(timer.depth, 0);
    assert.equal(gl.active, null);
    timer.pop(); // stray pop: ignored
    timer.beginFrame();
    timer.push('bloom');
    timer.pop();
    timer.endFrame();
    gl.finishTask();
    assert.equal(timer.poll(), 2);
    timer.dispose();
});

check('labels past the limit share the other slot', () => {
    const timer = createGpuTimer(null);
    for (let i = 0; i < GPU_TIMER_LIMITS.labels + 5; i++) {
        timer.label(`label-${i}`);
    }
    assert.equal(timer.labelNames.length, GPU_TIMER_LIMITS.labels);
    assert.equal(timer.label('one-too-many'), 0);
    assert.equal(timer.labelNames[0], 'other');
});

check('summary: rolling means per label and percentiles of the frame total', () => {
    const gl = createFakeGl();
    const clock = createClock();
    const timer = createGpuTimer(gl, { now: clock.now });
    for (let i = 0; i < 10; i++) {
        composerFrame(timer, gl, clock);
        gl.finishTask();
        timer.poll();
    }
    // Frames with no timed work (a paused game) do not dilute the means.
    for (let i = 0; i < 5; i++) {
        timer.beginFrame();
        timer.endFrame();
        timer.poll();
    }
    const summary = timer.summary();
    assert.equal(summary.frames, 10);
    assert.equal(summary.gpuFrames, 10);
    assert.ok(near(summary.gpu.mean, 6.875, 1e-6) && near(summary.gpu.p95, 6.875, 1e-6));
    const scene = summary.labels.find((row) => row.name === 'scene');
    assert.ok(near(scene.gpuMs, 4, 1e-9) && near(scene.cpuMs, 0.4, 1e-6));
    assert.deepEqual(summary.labels.map((row) => row.name), ['scene', 'shadows', 'bloom', 'grade', 'output']);
    const text = formatGpuTimerSummary(summary, { header: 'GPU timer · test', intervalMs: 16.7, calls: 812, triangles: 1.9e6, programs: 94 });
    assert.match(text, /^GPU timer · test\ngpu +6\.88 ms +p95 +6\.88/);
    assert.match(text, /\n {2}shadows {6} {2}2\.00 {2}cpu 0\.20/);
    assert.match(text, /draws 812 · tris 1\.90M · programs 94/);
    assert.match(text, /frame 16\.7 ms \(60 fps\)/);
    timer.dispose();
});

// ---------------------------------------------------------------- zero allocations per frame

check('steady-state frames allocate nothing', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean');
    // What may remain is V8 boxing a double now and then; a closure, array or
    // object per frame would cost 16+ bytes.
    assert.ok(clean < 8, `timer frames allocate ${clean.toFixed(1)} B/frame`);
    const leak = probeAllocations(file, 'leak');
    assert.ok(leak >= 16, `(sensitivity) one small object per frame is seen: ${leak.toFixed(1)} B/frame`);
});

// ---------------------------------------------------------------- instrumentation

/**
 * Minimal stand-ins with the shapes three.js r180 has (own render and
 * shadowMap.render, prototype pass.render). restoreContext() mirrors
 * WebGLRenderer's onContextRestore: initGLContext builds a new info and a new
 * shadow map, then copies autoReset and the shadow flags across.
 */
function createFakeRenderer(timerGl) {
    const createInfo = () => {
        const info = {
            autoReset: true,
            render: { frame: 0, calls: 0, triangles: 0 },
            reset() {
                info.render.calls = 0;
                info.render.triangles = 0;
            },
        };
        return info;
    };
    const createShadowMap = () => {
        const shadowMap = { enabled: true, autoUpdate: true, needsUpdate: false };
        shadowMap.render = function shadowRender(lights) {
            if (lights.length === 0) {
                return;
            }
            timerGl.draw(2);
            renderer.info.render.calls += 3;
        };
        return shadowMap;
    };
    const renderer = {
        info: createInfo(),
        rendered: [],
        shadowMap: null,
        restoreContext() {
            const { autoReset } = renderer.info;
            const { enabled, autoUpdate, needsUpdate } = renderer.shadowMap;
            renderer.info = createInfo();
            renderer.shadowMap = createShadowMap();
            renderer.info.autoReset = autoReset;
            Object.assign(renderer.shadowMap, { enabled, autoUpdate, needsUpdate });
        },
    };
    renderer.shadowMap = createShadowMap();
    renderer.render = function render(scene, camera) {
        const info = renderer.info;
        info.render.frame++;
        if (info.autoReset) {
            info.reset();
        }
        renderer.shadowMap.render(scene.lights ?? [], scene, camera);
        timerGl.draw(scene.cost ?? 1);
        info.render.calls += scene.calls ?? 10;
        info.render.triangles += 1000;
        renderer.rendered.push(scene.name);
    };

    return renderer;
}

class FakeRenderPass {
    constructor(scene) {
        this.scene = scene;
        this.camera = {};
        this.clearColor = null;
    }

    render(renderer) {
        renderer.render(this.scene, this.camera);
    }
}

class FakeBloomPass {
    constructor() {
        this.nMips = 5;
        this.strength = 0.3;
    }

    render(renderer) {
        renderer.render({ name: 'bloom', cost: 0.5, calls: 12 }, {});
    }
}

class FakeShaderPass {
    constructor(materialName) {
        this.material = { name: materialName };
    }

    render(renderer) {
        renderer.render({ name: this.material.name, cost: 0.25, calls: 1 }, {});
    }
}

class ThrowingPass {
    render() {
        throw new Error('shader failed');
    }
}

check('instrumentation labels composer passes, nests shadows, labels bare renders and restores exactly', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const renderer = createFakeRenderer(gl);
    const originalRender = renderer.render;
    const originalShadow = renderer.shadowMap.render;
    const composer = {
        passes: [
            new FakeRenderPass({ name: 'world', cost: 3, lights: [{}], calls: 400 }),
            new FakeBloomPass(),
            new FakeShaderPass('PadokGrade'),
            new FakeShaderPass('OutputShader'),
        ],
        render() {
            for (const pass of this.passes) {
                pass.render(renderer);
            }
        },
    };
    let current = composer;
    const hooks = instrumentRenderer(timer, { renderer, getComposer: () => current });
    assert.equal(renderer.info.autoReset, false, 'draw counts accumulate over the frame');
    const rows = [];
    timer.onFrame = (frame) => rows.push(Object.fromEntries(timer.labelNames.map((name, id) => [name, frame.gpuByLabel[id]]).filter(([, value]) => value > 0)));
    const counts = { calls: 0, triangles: 0 };

    timer.beginFrame();
    composer.render();
    renderer.render({ name: 'photo', cost: 0.75, calls: 5 }, {}); // outside the composer
    timer.endFrame();
    hooks.takeCounts(counts);
    gl.finishTask();
    timer.poll();
    assert.deepEqual(rows[0], { render: 0.75, shadows: 2, scene: 3, bloom: 0.5, grade: 0.25, output: 0.25 });
    assert.deepEqual(counts, { calls: 3 + 400 + 12 + 1 + 1 + 5, triangles: 5000 }, 'every draw of the frame, shadow draws included');
    assert.equal(renderer.info.render.calls, 0, 'takeCounts resets');

    // A composer rebuilt with an extra pass (Ultra's lazy GTAO) is picked up by sync().
    const gtao = { name: 'ultra-half-resolution-gtao', render: (r) => r.render({ name: 'gtao', cost: 1.5, calls: 2 }, {}) };
    composer.passes.splice(1, 0, gtao);
    hooks.sync();
    timer.beginFrame();
    composer.render();
    timer.endFrame();
    gl.finishTask();
    timer.poll();
    assert.ok(near(rows[1].gtao, 1.5), 'the inserted pass is timed as gtao');

    // A pass that throws leaves the stack balanced and no query running.
    const thrower = new ThrowingPass();
    composer.passes.push(thrower);
    hooks.sync();
    timer.beginFrame();
    assert.throws(() => composer.render(), /shader failed/);
    assert.equal(timer.depth, 0);
    assert.equal(gl.active, null);
    timer.endFrame();

    current = composer;
    hooks.restore();
    assert.equal(renderer.render, originalRender, 'renderer.render restored by identity');
    assert.equal(renderer.shadowMap.render, originalShadow);
    for (const pass of composer.passes) {
        assert.equal(Object.prototype.hasOwnProperty.call(pass, 'render'), pass === gtao, 'prototype methods are un-shadowed; own ones put back');
    }
    assert.equal(gtao.render.name, 'render', 'the own render of a plain-object pass is the original function');
    assert.equal(renderer.info.autoReset, true);
    timer.dispose();
});

check('the shadow wrapper adds no segment when three would skip the pass', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const renderer = createFakeRenderer(gl);
    const hooks = instrumentRenderer(timer, { renderer });
    let segments = -1;
    timer.onFrame = (frame) => {
        segments = frame.segments;
    };
    timer.beginFrame();
    renderer.render({ name: 'no-lights', lights: [] }, {});
    timer.endFrame();
    gl.finishTask();
    timer.poll();
    assert.equal(segments, 1, 'only the render segment');
    renderer.shadowMap.enabled = false;
    timer.beginFrame();
    renderer.render({ name: 'disabled', lights: [{}] }, {});
    timer.endFrame();
    gl.finishTask();
    timer.poll();
    assert.equal(segments, 1);
    hooks.restore();
    timer.dispose();
});

check('after a context restore: the new shadow map is labelled, the new info counted, restore() leaves both clean', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const renderer = createFakeRenderer(gl);
    const hooks = instrumentRenderer(timer, { renderer });
    const rows = [];
    timer.onFrame = (frame) => rows.push(Object.fromEntries(timer.labelNames.map((name, id) => [name, frame.gpuByLabel[id]]).filter(([, value]) => value > 0)));
    const counts = { calls: 0, triangles: 0 };
    const frame = (withSync) => {
        if (withSync) {
            hooks.sync();
        }
        timer.beginFrame();
        renderer.render({ name: 'world', cost: 3, lights: [{}], calls: 40 }, {});
        timer.endFrame();
        hooks.takeCounts(counts);
        gl.finishTask();
        timer.poll();
    };
    frame(true);
    assert.deepEqual(rows[0], { render: 3, shadows: 2 });
    renderer.restoreContext();
    assert.equal(renderer.info.autoReset, false, 'three copies our autoReset into the new info');
    // takeCounts adopts the new info even before sync() runs.
    frame(false);
    assert.deepEqual(counts, { calls: 43, triangles: 1000 }, 'draws counted on the new info');
    assert.deepEqual(rows[1], { render: 5 }, 'before sync() the new map is untimed: its time lands in render');
    frame(true);
    assert.deepEqual(rows[2], { render: 3, shadows: 2 }, 'sync() wrapped the new shadow map');
    assert.deepEqual(counts, { calls: 43, triangles: 1000 });
    const newShadowRender = Object.getOwnPropertyDescriptor(renderer.shadowMap, 'render').value;
    hooks.restore();
    assert.equal(renderer.info.autoReset, true, 'the live info gets the caller\'s autoReset back');
    assert.equal(renderer.shadowMap.render.name, 'shadowRender', 'the new map\'s own render is back');
    assert.notEqual(renderer.shadowMap.render, newShadowRender, 'the wrapper is gone');
    timer.dispose();
});

check('one instrumentation per renderer; restore() is idempotent and frees the renderer', () => {
    const gl = createFakeGl();
    const timer = createGpuTimer(gl);
    const renderer = createFakeRenderer(gl);
    const original = renderer.render;
    const hooks = instrumentRenderer(timer, { renderer });
    assert.throws(() => instrumentRenderer(timer, { renderer }), /already instrumented/);
    hooks.restore();
    hooks.restore();
    assert.equal(renderer.render, original);
    const again = instrumentRenderer(timer, { renderer });
    const wrapped = renderer.render;
    assert.notEqual(wrapped, original);
    hooks.restore();
    assert.equal(renderer.render, wrapped, 'a stale restore() leaves the newer instrumentation alone');
    assert.throws(() => instrumentRenderer(timer, { renderer }), /already instrumented/);
    again.restore();
    assert.equal(renderer.render, original);
    timer.dispose();
});

check('attachGpuTimer is idempotent per renderer and detach restores the single wrap', () => {
    const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
    let nextId = 0;
    globalThis.requestAnimationFrame = () => ++nextId;
    globalThis.cancelAnimationFrame = () => {};
    try {
        const gl = createFakeGl({ strict: false });
        gl.RENDERER = 0x1f01;
        const renderer = createFakeRenderer(gl);
        renderer.getContext = () => gl;
        const original = renderer.render;
        const first = attachGpuTimer({ renderer, overlay: false, exposeGlobal: false });
        const wrapped = renderer.render;
        const second = attachGpuTimer({ renderer, overlay: false, exposeGlobal: false });
        assert.equal(second, first, 'the live attachment is returned');
        assert.equal(renderer.render, wrapped, 'not wrapped twice');
        first.detach();
        assert.equal(renderer.render, original);
        assert.equal(renderer.info.autoReset, true);
        const third = attachGpuTimer({ renderer, overlay: false, exposeGlobal: false });
        assert.notEqual(third, first, 'a new attachment after detach');
        third.detach();
        assert.equal(renderer.render, original);
    } finally {
        globalThis.requestAnimationFrame = saved.raf;
        globalThis.cancelAnimationFrame = saved.caf;
    }
});

check('pass labels survive minified class names', () => {
    assert.equal(passLabel(new FakeRenderPass({}), 0), 'scene');
    assert.equal(passLabel(new FakeBloomPass(), 1), 'bloom');
    assert.equal(passLabel(new FakeShaderPass('PadokGradeOnboard'), 2), 'grade');
    assert.equal(passLabel(new FakeShaderPass('OutputShader'), 3), 'output');
    assert.equal(passLabel({ name: 'ultra-half-resolution-gtao' }, 1), 'gtao');
    assert.equal(passLabel({ gtaoMaterial: {} }, 1), 'gtao');
    class Xe {}
    assert.equal(passLabel(new Xe(), 4), 'pass4', 'a minified constructor name is not a label');
    assert.equal(passLabel(new FakeShaderPass('unspecified'), 5), 'FakeShaderPass');
});

// ---------------------------------------------------------------- production strip (--build)

/**
 * Child process: one Vite build with NODE_ENV fixed before Vite loads (Vite
 * derives import.meta.env.DEV from it once per process).
 *
 * @param {string} mode 'production' | 'development'
 * @param {string} entry
 * @param {string} outDir
 */
async function buildChild(mode, entry, outDir) {
    const { build } = await import(pathToFileURL(join(ROOT, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
    await build({
        configFile: false,
        root: dirname(entry),
        mode,
        logLevel: 'silent',
        publicDir: false,
        build: {
            outDir,
            emptyOutDir: true,
            minify: mode === 'production',
            reportCompressedSize: false,
            rollupOptions: { input: entry, preserveEntrySignatures: 'strict' },
        },
    });
}

/**
 * @param {string} dir
 * @returns {string} All emitted JavaScript, concatenated
 */
function readBundle(dir) {
    let text = '';
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            text += readBundle(path);
        } else if (name.endsWith('.js')) {
            text += readFileSync(path, 'utf8');
        }
    }
    return text;
}

/**
 * @param {string} mode
 * @param {string} entry
 * @param {string} outDir
 * @returns {string}
 */
function buildBundle(mode, entry, outDir) {
    const started = Date.now();
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--build-child', mode, entry, outDir], {
        env: { ...process.env, NODE_ENV: mode },
        encoding: 'utf8',
        timeout: 300_000,
    });
    // A stalled child is killed by the timeout (status null): say so, with
    // how long it ran, so a hang is not read as a build error.
    const how = child.status === null
        ? `killed (${child.signal ?? 'no signal'}${child.error ? `, ${child.error.code ?? child.error.message}` : ''}) after ${Math.round((Date.now() - started) / 1000)} s`
        : `exit ${child.status} after ${Math.round((Date.now() - started) / 1000)} s`;
    assert.equal(child.status, 0, `vite build (${mode}) of ${entry}: ${how}\nstderr:\n${(child.stderr ?? '').slice(-2000)}\nstdout:\n${(child.stdout ?? '').slice(-2000)}`);
    return readBundle(outDir);
}

const hasMarker = (bundle) => MARKERS.some((marker) => bundle.includes(marker));

if (process.argv.includes('--build')) {
    const work = mkdtempSync(join(tmpdir(), 'padok-gpu-timer-build-'));
    try {
        // The wiring recipe's shape: a DEV-gated dynamic import behind a URL flag.
        const entry = join(work, 'entry.js');
        writeFileSync(entry, `
export async function boot(game) {
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('gputimer')) {
        const { attachGpuTimer } = await import(${JSON.stringify(TIMER_MODULE.replaceAll('\\', '/'))});
        game.gpuTimer = attachGpuTimer({ renderer: game.renderer, getComposer: () => game.composer, isDisposed: () => game.disposed });
    }
    return game;
}
`);
        check('production build of the DEV-gated import contains no timer code', () => {
            const bundle = buildBundle('production', entry, join(work, 'prod'));
            assert.ok(bundle.length > 0);
            assert.ok(!hasMarker(bundle), 'gpuTimer.js reached a production bundle');
            assert.ok(!/import\(/.test(bundle), 'no dynamic import left behind');
        });
        check('(sensitivity) a development build of the same entry does contain it', () => {
            assert.ok(hasMarker(buildBundle('development', entry, join(work, 'dev'))));
        });
        // The module keeps no top-level side effects (its registries are created on first use).
        const stray = join(work, 'stray.js');
        writeFileSync(stray, `import { attachGpuTimer } from ${JSON.stringify(TIMER_MODULE.replaceAll('\\', '/'))};\nexport const unused = typeof attachGpuTimer;\nexport function boot() { return 1; }\n`);
        check('an unused static import of gpuTimer.js is tree-shaken from production', () => {
            const strayEntry = join(work, 'stray-entry.js');
            writeFileSync(strayEntry, `import { boot } from ${JSON.stringify(stray.replaceAll('\\', '/'))};\nexport const value = boot();\n`);
            assert.ok(!hasMarker(buildBundle('production', strayEntry, join(work, 'stray-prod'))));
        });

        const gameSource = readFileSync(join(ROOT, 'resources', 'js', 'game', 'Game.js'), 'utf8');
        if (gameSource.includes('gpuTimer.js')) {
            const game = join(ROOT, 'resources', 'js', 'game', 'Game.js');
            check('production build of the wired Game.js contains no timer code', () => {
                assert.ok(!hasMarker(buildBundle('production', game, join(work, 'game-prod'))));
            });
            check('(sensitivity) the development build of the wired Game.js does', () => {
                assert.ok(hasMarker(buildBundle('development', game, join(work, 'game-dev'))));
            });
        } else {
            console.log('Game.js does not import gpuTimer.js yet: the real-chunk build check runs once it is wired.');
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

console.log(`${checks} GPU timer checks passed${process.argv.includes('--build') ? ' (with the production-strip build)' : ''}.`);
