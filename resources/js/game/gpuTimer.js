/**
 * DEV-only GPU/CPU frame profiler: EXT_disjoint_timer_query_webgl2 per render
 * pass, plus the CPU time spent inside each pass and a small overlay.
 *
 * Why segments: WebGL 2 allows one TIME_ELAPSED query at a time, so nested
 * regions (the shadow maps inside the scene pass) are timed back to back.
 * Every push/pop ends the running query and starts one for the new top of the
 * label stack; a label's time is the sum of its segments. Nothing outside a
 * labelled region is timed: a query spanning the JS between two passes would
 * count the GPU idling while the CPU works.
 *
 * Results arrive frames later (a query resolves only after control returns to
 * the browser). poll() reads them oldest first without blocking and drops
 * every frame read while GPU_DISJOINT_EXT reports a disjoint event.
 *
 * Production never loads this module: Game.js imports it dynamically inside an
 * `import.meta.env.DEV` branch, which Vite folds to `false` so Rollup drops the
 * branch and the chunk. The module also has no top-level side effects, so even
 * a stray static import would be tree-shaken.
 *
 * Support: desktop Chrome/Edge (ANGLE). Firefox and Safari do not expose the
 * extension and iOS has no GPU timers at all: the timer then reports CPU only.
 */

/**
 * Fixed pool sizes: everything is allocated up front or on first use, never
 * per frame.
 */
export const GPU_TIMER_LIMITS = {
    /** Distinct labels; later names share the 'other' slot. */
    labels: 32,
    /** Queries per frame; a frame that needs more is reported without GPU time. */
    segments: 64,
    /** Frames awaiting results; a frame that finds no free slot skips GPU timing. */
    framesInFlight: 8,
    /** Frames in the rolling summary. */
    window: 120,
    /** Polls an unresolved frame may wait before it is dropped (context loss, driver hang). */
    stalePolls: 240,
    /** Nesting depth; deeper pushes are counted but not timed. */
    stack: 32,
};

/** Label id 0 collects names past the label limit. */
const OTHER_LABEL = 0;
const SEGMENT_START = 0;
const FRAME_START = 1;

/**
 * Renderers currently patched by instrumentRenderer, and the live attachGpuTimer
 * per renderer. Created on first use: the module keeps no top-level side
 * effects. A second wrap would chain wrappers that only a LIFO restore unwinds.
 *
 * @type {WeakSet<object>|null}
 */
let instrumentedRenderers = null;
/** @type {WeakMap<object, {timer: ReturnType<typeof createGpuTimer>, detach: () => void}>|null} */
let attachments = null;

/** Short names for the passes the game builds (material or pass names). */
const LABEL_ALIASES = {
    OutputShader: 'output',
    PadokGrade: 'grade',
    PadokGradeOnboard: 'grade',
    'ultra-half-resolution-gtao': 'gtao',
};

/**
 * @typedef {object} GpuTimerFrame A resolved frame. The object and its arrays
 *     are reused: copy what you keep.
 * @property {number} serial Frame number from beginFrame
 * @property {boolean} gpuValid GPU times are measured (extension present, no
 *     disjoint event, no segment overflow)
 * @property {number} gpuTotalMs Sum of all timed segments
 * @property {number} cpuMs JS time inside labelled regions
 * @property {number} cpuFrameMs beginFrame → endFrame wall time
 * @property {number} segments Queries the frame used
 * @property {Float64Array} gpuByLabel Milliseconds per label id
 * @property {Float64Array} cpuByLabel Milliseconds per label id
 */

/**
 * @typedef {object} GpuTimerStat
 * @property {number} mean
 * @property {number} p50
 * @property {number} p95
 * @property {number} max
 */

/**
 * @typedef {object} GpuTimerSummary
 * @property {boolean} supported
 * @property {number} frames Frames with any timed work in the window
 * @property {number} gpuFrames Of those, frames with valid GPU times
 * @property {GpuTimerStat} gpu Total GPU ms per frame
 * @property {GpuTimerStat} cpu Labelled CPU ms per frame
 * @property {GpuTimerStat} cpuFrame beginFrame → endFrame ms
 * @property {{name: string, gpuMs: number, cpuMs: number}[]} labels Window means, in first-seen order
 * @property {{frames: number, resolved: number, skipped: number, disjoint: number, overflow: number, dropped: number}} counters
 */

/**
 * @param {WebGL2RenderingContext|null} gl
 * @param {{now?: () => number}} [options] `now` is the CPU clock (injectable
 *     for tests and for harnesses that virtualise performance.now)
 */
export function createGpuTimer(gl, { now = () => performance.now() } = {}) {
    const LIMITS = GPU_TIMER_LIMITS;
    const ext = gl !== null && typeof gl?.getExtension === 'function'
        ? gl.getExtension('EXT_disjoint_timer_query_webgl2')
        : null;

    const labelNames = ['other'];
    const labelIds = new Map([['other', OTHER_LABEL]]);
    const stack = new Uint8Array(LIMITS.stack);
    const cpuByLabel = new Float64Array(LIMITS.labels);
    const slots = [];
    for (let i = 0; i < LIMITS.framesInFlight; i++) {
        slots.push({
            serial: 0,
            pending: false,
            count: 0,
            overflow: false,
            age: 0,
            labels: new Uint8Array(LIMITS.segments),
            queries: new Array(LIMITS.segments).fill(null),
            cpuByLabel: new Float64Array(LIMITS.labels),
            cpuFrameMs: 0,
        });
    }

    /** @type {GpuTimerFrame} */
    const frame = {
        serial: 0,
        gpuValid: false,
        gpuTotalMs: 0,
        cpuMs: 0,
        cpuFrameMs: 0,
        segments: 0,
        gpuByLabel: new Float64Array(LIMITS.labels),
        cpuByLabel: new Float64Array(LIMITS.labels),
    };
    const counters = { frames: 0, resolved: 0, skipped: 0, disjoint: 0, overflow: 0, dropped: 0 };
    const history = {
        count: 0,
        head: 0,
        active: new Uint8Array(LIMITS.window),
        gpuValid: new Uint8Array(LIMITS.window),
        gpuTotal: new Float32Array(LIMITS.window),
        cpu: new Float32Array(LIMITS.window),
        cpuFrame: new Float32Array(LIMITS.window),
        gpuByLabel: new Float32Array(LIMITS.window * LIMITS.labels),
        cpuByLabel: new Float32Array(LIMITS.window * LIMITS.labels),
    };
    const scratch = new Float32Array(LIMITS.window);
    // Segment and frame start times. A typed array, not closure lets: V8 boxes a
    // double written to a context slot, which would allocate on every push/pop.
    const marks = new Float64Array(2);

    let depth = 0;
    let queryActive = false;
    let inFrame = false;
    let serial = 0;
    let writeIndex = 0;
    let readIndex = 0;
    let pendingCount = 0;
    let contextWasLost = false;
    let disposed = false;
    /** Slot of the open frame; null while GPU timing is skipped for it. */
    let slot = null;

    /**
     * @param {string} name
     * @returns {number}
     */
    function label(name) {
        const known = labelIds.get(name);
        if (known !== undefined) {
            return known;
        }
        if (labelNames.length >= LIMITS.labels) {
            return OTHER_LABEL;
        }
        const id = labelNames.length;
        labelNames.push(name);
        labelIds.set(name, id);

        return id;
    }

    function stopSegment() {
        if (queryActive) {
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            queryActive = false;
        }
    }

    /**
     * @param {number} id
     */
    function startSegment(id) {
        if (slot === null || ext === null) {
            return;
        }
        stopSegment();
        if (slot.count >= LIMITS.segments) {
            slot.overflow = true;
            return;
        }
        let query = slot.queries[slot.count];
        if (query === null) {
            query = gl.createQuery();
            slot.queries[slot.count] = query;
        }
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        slot.labels[slot.count] = id;
        slot.count++;
        queryActive = true;
    }

    /**
     * Enter a timed region.
     *
     * @param {string|number} name Label or an id from label()
     */
    function push(name) {
        if (disposed) {
            return;
        }
        const id = typeof name === 'number' ? name : label(name);
        const t = now();
        if (depth > 0 && depth <= LIMITS.stack) {
            cpuByLabel[stack[depth - 1]] += t - marks[SEGMENT_START];
        }
        marks[SEGMENT_START] = t;
        depth++;
        if (depth > LIMITS.stack) {
            return;
        }
        stack[depth - 1] = id;
        startSegment(id);
    }

    /** Leave the innermost region; the parent's timing resumes. Unbalanced pops are ignored. */
    function pop() {
        if (disposed || depth === 0) {
            return;
        }
        const t = now();
        if (depth <= LIMITS.stack) {
            cpuByLabel[stack[depth - 1]] += t - marks[SEGMENT_START];
        }
        marks[SEGMENT_START] = t;
        depth--;
        if (depth >= LIMITS.stack) {
            return;
        }
        if (depth > 0) {
            startSegment(stack[depth - 1]);
        } else {
            stopSegment();
        }
    }

    /**
     * After a context loss every query object is dead: forget them without
     * deleteQuery and drop the frames that were waiting on them.
     *
     * @returns {boolean} The context is usable
     */
    function checkContext() {
        const lost = gl !== null && typeof gl.isContextLost === 'function' && gl.isContextLost();
        if (lost || contextWasLost) {
            queryActive = false;
            for (const pending of slots) {
                pending.queries.fill(null);
                if (pending.pending) {
                    pending.pending = false;
                    counters.dropped++;
                }
            }
            pendingCount = 0;
            readIndex = writeIndex;
        }
        contextWasLost = lost;

        return !lost;
    }

    function beginFrame() {
        if (disposed) {
            return;
        }
        if (inFrame) {
            endFrame();
        }
        inFrame = true;
        counters.frames++;
        cpuByLabel.fill(0);
        // A region left open (a throw that skipped its pop) ends with the frame.
        stopSegment();
        depth = 0;
        marks[FRAME_START] = now();
        marks[SEGMENT_START] = marks[FRAME_START];
        const candidate = slots[writeIndex];
        if (!checkContext() || candidate.pending) {
            slot = null;
            counters.skipped++;
            return;
        }
        slot = candidate;
        slot.serial = ++serial;
        slot.count = 0;
        slot.overflow = false;
        slot.age = 0;
    }

    function endFrame() {
        if (disposed || !inFrame) {
            return;
        }
        inFrame = false;
        const t = now();
        if (depth > 0 && depth <= LIMITS.stack) {
            cpuByLabel[stack[depth - 1]] += t - marks[SEGMENT_START];
        }
        stopSegment();
        depth = 0;
        if (slot === null) {
            return;
        }
        slot.cpuByLabel.set(cpuByLabel);
        slot.cpuFrameMs = t - marks[FRAME_START];
        slot.pending = true;
        pendingCount++;
        writeIndex = (writeIndex + 1) % LIMITS.framesInFlight;
        slot = null;
    }

    /**
     * @param {object} done A slot whose queries are all available
     * @param {boolean} disjoint
     */
    function resolve(done, disjoint) {
        const gpuValid = ext !== null && !disjoint && !done.overflow;
        frame.serial = done.serial;
        frame.segments = done.count;
        frame.gpuByLabel.fill(0);
        let gpuTotal = 0;
        if (gpuValid) {
            for (let i = 0; i < done.count; i++) {
                const ms = gl.getQueryParameter(done.queries[i], gl.QUERY_RESULT) / 1e6;
                frame.gpuByLabel[done.labels[i]] += ms;
                gpuTotal += ms;
            }
        }
        if (disjoint) {
            counters.disjoint++;
        }
        if (done.overflow) {
            counters.overflow++;
        }
        frame.gpuValid = gpuValid;
        frame.gpuTotalMs = gpuTotal;
        frame.cpuByLabel.set(done.cpuByLabel);
        let cpu = 0;
        for (let i = 0; i < labelNames.length; i++) {
            cpu += done.cpuByLabel[i];
        }
        frame.cpuMs = cpu;
        frame.cpuFrameMs = done.cpuFrameMs;
        counters.resolved++;
        remember();
        if (typeof api.onFrame === 'function') {
            api.onFrame(frame);
        }
    }

    function remember() {
        const at = history.head;
        history.active[at] = frame.segments > 0 || frame.cpuMs > 0 ? 1 : 0;
        history.gpuValid[at] = frame.gpuValid ? 1 : 0;
        history.gpuTotal[at] = frame.gpuTotalMs;
        history.cpu[at] = frame.cpuMs;
        history.cpuFrame[at] = frame.cpuFrameMs;
        const base = at * LIMITS.labels;
        for (let i = 0; i < LIMITS.labels; i++) {
            history.gpuByLabel[base + i] = frame.gpuByLabel[i];
            history.cpuByLabel[base + i] = frame.cpuByLabel[i];
        }
        history.head = (at + 1) % LIMITS.window;
        history.count = Math.min(history.count + 1, LIMITS.window);
    }

    /**
     * Resolves every finished frame, oldest first. Never blocks: call it once
     * per animation frame, in a later task than the frame it should read.
     *
     * @returns {number} Frames resolved (onFrame ran for each)
     */
    function poll() {
        if (disposed || pendingCount === 0) {
            return 0;
        }
        if (!checkContext()) {
            return 0;
        }
        let ready = 0;
        let anyGpu = false;
        // Queries finish in submission order: the first unfinished frame ends the scan.
        for (let k = 0; k < pendingCount; k++) {
            const waiting = slots[(readIndex + k) % LIMITS.framesInFlight];
            if (waiting.count > 0 && ext !== null) {
                const last = waiting.queries[waiting.count - 1];
                if (!gl.getQueryParameter(last, gl.QUERY_RESULT_AVAILABLE)) {
                    waiting.age++;
                    if (k === 0 && waiting.age > LIMITS.stalePolls) {
                        waiting.pending = false;
                        pendingCount--;
                        readIndex = (readIndex + 1) % LIMITS.framesInFlight;
                        counters.dropped++;
                    }
                    break;
                }
                anyGpu = true;
            }
            ready++;
        }
        // Read after availability: a disjoint event voids everything read now.
        const disjoint = anyGpu ? gl.getParameter(ext.GPU_DISJOINT_EXT) === true : false;
        for (let k = 0; k < ready; k++) {
            const done = slots[readIndex];
            resolve(done, disjoint);
            done.pending = false;
            pendingCount--;
            readIndex = (readIndex + 1) % LIMITS.framesInFlight;
        }

        return ready;
    }

    /**
     * @param {Float32Array} values
     * @param {Uint8Array} mask
     * @param {Uint8Array|null} valid
     * @returns {GpuTimerStat}
     */
    function stat(values, mask, valid) {
        let n = 0;
        let sum = 0;
        for (let i = 0; i < history.count; i++) {
            if (mask[i] === 1 && (valid === null || valid[i] === 1)) {
                scratch[n++] = values[i];
                sum += values[i];
            }
        }
        if (n === 0) {
            return { mean: 0, p50: 0, p95: 0, max: 0 };
        }
        const sorted = scratch.subarray(0, n).sort();

        return {
            mean: sum / n,
            p50: sorted[Math.min(n - 1, Math.floor(n * 0.5))],
            p95: sorted[Math.min(n - 1, Math.floor(n * 0.95))],
            max: sorted[n - 1],
        };
    }

    /**
     * Rolling statistics over the last GPU_TIMER_LIMITS.window resolved frames
     * that did any timed work. Allocates: call it a few times a second at most.
     *
     * @returns {GpuTimerSummary}
     */
    function summary() {
        let frames = 0;
        let gpuFrames = 0;
        for (let i = 0; i < history.count; i++) {
            if (history.active[i] === 1) {
                frames++;
                if (history.gpuValid[i] === 1) {
                    gpuFrames++;
                }
            }
        }
        const labels = [];
        for (let id = 0; id < labelNames.length; id++) {
            let gpuSum = 0;
            let cpuSum = 0;
            for (let i = 0; i < history.count; i++) {
                if (history.active[i] !== 1) {
                    continue;
                }
                if (history.gpuValid[i] === 1) {
                    gpuSum += history.gpuByLabel[i * LIMITS.labels + id];
                }
                cpuSum += history.cpuByLabel[i * LIMITS.labels + id];
            }
            if (gpuSum === 0 && cpuSum === 0) {
                continue;
            }
            labels.push({
                name: labelNames[id],
                gpuMs: gpuFrames > 0 ? gpuSum / gpuFrames : 0,
                cpuMs: frames > 0 ? cpuSum / frames : 0,
            });
        }

        return {
            supported: ext !== null,
            frames,
            gpuFrames,
            gpu: stat(history.gpuTotal, history.active, history.gpuValid),
            cpu: stat(history.cpu, history.active, null),
            cpuFrame: stat(history.cpuFrame, history.active, null),
            labels,
            counters: { ...counters },
        };
    }

    /** Frees every query exactly once; the timer is inert afterwards. */
    function dispose() {
        if (disposed) {
            return;
        }
        if (ext !== null && !(typeof gl.isContextLost === 'function' && gl.isContextLost())) {
            stopSegment();
            for (const owned of slots) {
                for (let i = 0; i < owned.queries.length; i++) {
                    if (owned.queries[i] !== null) {
                        gl.deleteQuery(owned.queries[i]);
                        owned.queries[i] = null;
                    }
                }
            }
        }
        queryActive = false;
        disposed = true;
    }

    const api = {
        /** EXT_disjoint_timer_query_webgl2 is available: GPU times will be reported. */
        supported: ext !== null,
        /** Called by poll() once per resolved frame with a reused GpuTimerFrame. */
        onFrame: /** @type {((frame: GpuTimerFrame) => void)|null} */ (null),
        counters,
        /** Label names by id (read-only). */
        labelNames,
        get depth() {
            return depth;
        },
        get inFrame() {
            return inFrame;
        },
        /** Serial of the open frame, matching GpuTimerFrame.serial; 0 when its GPU timing is skipped. */
        get frameSerial() {
            return inFrame && slot !== null ? slot.serial : 0;
        },
        label,
        push,
        pop,
        beginFrame,
        endFrame,
        poll,
        summary,
        dispose,
    };

    return api;
}

/**
 * A readable, stable label for an EffectComposer pass. Production builds
 * minify class names, so the pass's own name, its shape and its material's
 * name come before the constructor name.
 *
 * @param {object} pass
 * @param {number} index Position in composer.passes
 * @returns {string}
 */
export function passLabel(pass, index) {
    let name = '';
    if (typeof pass?.name === 'string' && pass.name !== '') {
        name = pass.name;
    } else if (pass?.scene && pass?.camera && 'clearColor' in pass) {
        name = 'scene';
    } else if (pass?.nMips !== undefined && pass?.strength !== undefined) {
        name = 'bloom';
    } else if (pass?.gtaoMaterial) {
        name = 'gtao';
    } else if (typeof pass?.material?.name === 'string' && pass.material.name !== '' && pass.material.name !== 'unspecified') {
        name = pass.material.name;
    } else if (typeof pass?.constructor?.name === 'string' && pass.constructor.name.length > 3) {
        name = pass.constructor.name;
    } else {
        name = `pass${index}`;
    }

    return LABEL_ALIASES[name] ?? name;
}

/**
 * Times a three.js renderer without touching the game code: EffectComposer
 * passes (one label each), the shadow-map pass nested inside them, and any
 * top-level renderer.render outside a labelled region ('render': the phone and
 * Low paths, PMREM rebuilds). Draw calls and triangles are summed per frame
 * with renderer.info.autoReset switched off (three increments info.render.frame
 * itself, so per-frame geometry updates keep their meaning).
 *
 * A context restore makes three build a new renderer.info and shadowMap
 * (WebGLRenderer initGLContext), so both are read through the renderer, never
 * cached: sync() wraps the new shadow map, takeCounts() adopts the new info.
 * One instrumentation per renderer at a time: restore() before the next.
 *
 * @param {ReturnType<typeof createGpuTimer>} timer
 * @param {{renderer: import('three').WebGLRenderer, getComposer?: () => ({passes: object[]}|null|undefined)}} options
 */
export function instrumentRenderer(timer, { renderer, getComposer = () => null }) {
    instrumentedRenderers ??= new WeakSet();
    if (instrumentedRenderers.has(renderer)) {
        throw new Error('gpuTimer: this renderer is already instrumented; restore() the previous hooks first');
    }
    instrumentedRenderers.add(renderer);
    const renderId = timer.label('render');
    const shadowId = timer.label('shadows');
    const previousAutoReset = renderer.info.autoReset;
    /** The info object whose counters this instrumentation owns. */
    let countedInfo = null;
    let restored = false;

    /**
     * Switches off autoReset on the renderer's current info. Again after a
     * context restore, without a reset: three copied autoReset = false into
     * the new info, so what it counted so far belongs to the current frame.
     */
    function adoptInfo() {
        countedInfo = renderer.info;
        countedInfo.autoReset = false;
    }
    adoptInfo();
    countedInfo.reset();

    const ownRender = Object.prototype.hasOwnProperty.call(renderer, 'render');
    const originalRender = renderer.render;
    renderer.render = function timedRender(scene, camera) {
        if (timer.depth !== 0) {
            return originalRender.call(renderer, scene, camera);
        }
        timer.push(renderId);
        try {
            return originalRender.call(renderer, scene, camera);
        } finally {
            timer.pop();
        }
    };

    /** The shadow map currently wrapped, its original render and whether that was an own property. */
    let wrappedShadowMap = null;
    let ownShadow = false;
    let originalShadow = null;

    function wrapShadowMap() {
        const shadowMap = renderer.shadowMap;
        wrappedShadowMap = shadowMap;
        ownShadow = Object.prototype.hasOwnProperty.call(shadowMap, 'render');
        const original = shadowMap.render;
        originalShadow = original;
        shadowMap.render = function timedShadows(lights, scene, camera) {
            // Mirrors WebGLShadowMap's early-outs: no empty segment per frame.
            if (shadowMap.enabled === false || lights.length === 0 || (shadowMap.autoUpdate === false && shadowMap.needsUpdate === false)) {
                return original.call(shadowMap, lights, scene, camera);
            }
            timer.push(shadowId);
            try {
                return original.call(shadowMap, lights, scene, camera);
            } finally {
                timer.pop();
            }
        };
    }
    wrapShadowMap();

    /** @type {WeakMap<object, {own: boolean, original: Function}>} */
    const originals = new WeakMap();

    /**
     * @param {object} pass
     * @param {number} index
     */
    function wrapPass(pass, index) {
        const own = Object.prototype.hasOwnProperty.call(pass, 'render');
        const original = pass.render;
        originals.set(pass, { own, original });
        const id = timer.label(passLabel(pass, index));
        pass.render = function timedPass(passRenderer, writeBuffer, readBuffer, deltaTime, maskActive) {
            timer.push(id);
            try {
                return original.call(pass, passRenderer, writeBuffer, readBuffer, deltaTime, maskActive);
            } finally {
                timer.pop();
            }
        };
    }

    /**
     * Wraps passes the composer gained since the last call (a rebuild on a
     * quality change, Ultra's lazily inserted GTAO) and the new shadow map of
     * a restored context. Cheap: call it per frame.
     */
    function sync() {
        if (renderer.shadowMap !== wrappedShadowMap) {
            // The old map died with its context: nothing to put back on it.
            wrapShadowMap();
        }
        if (renderer.info !== countedInfo) {
            adoptInfo();
        }
        const passes = getComposer()?.passes;
        if (!passes) {
            return;
        }
        for (let i = 0; i < passes.length; i++) {
            if (!originals.has(passes[i])) {
                wrapPass(passes[i], i);
            }
        }
    }

    /**
     * Draw calls and triangles since the previous call (one frame when called
     * once per frame), then resets the counters.
     *
     * @param {{calls: number, triangles: number}} out
     * @returns {{calls: number, triangles: number}}
     */
    function takeCounts(out) {
        if (renderer.info !== countedInfo) {
            adoptInfo();
        }
        out.calls = countedInfo.render.calls;
        out.triangles = countedInfo.render.triangles;
        countedInfo.reset();

        return out;
    }

    /**
     * Puts every patched method back (only the passes of the current composer
     * still matter) and the caller's autoReset on the renderer's current info.
     */
    function restore() {
        // Per instance: a stale second call must not undo a newer instrumentation's wraps.
        if (restored) {
            return;
        }
        restored = true;
        instrumentedRenderers.delete(renderer);
        if (ownRender) {
            renderer.render = originalRender;
        } else {
            delete renderer.render;
        }
        if (ownShadow) {
            wrappedShadowMap.render = originalShadow;
        } else {
            delete wrappedShadowMap.render;
        }
        for (const pass of getComposer()?.passes ?? []) {
            const saved = originals.get(pass);
            if (!saved) {
                continue;
            }
            if (saved.own) {
                pass.render = saved.original;
            } else {
                delete pass.render;
            }
            originals.delete(pass);
        }
        countedInfo.autoReset = previousAutoReset;
        renderer.info.autoReset = previousAutoReset;
    }

    sync();

    return { sync, takeCounts, restore };
}

/**
 * @param {number} value
 * @returns {string}
 */
function ms(value) {
    return value.toFixed(value < 10 ? 2 : 1).padStart(6);
}

/**
 * The overlay text. Pure, so the Node selftest can pin the layout.
 *
 * @param {GpuTimerSummary} summary
 * @param {{header?: string, intervalMs?: number, calls?: number, triangles?: number, programs?: number}} [extra]
 * @returns {string}
 */
export function formatGpuTimerSummary(summary, extra = {}) {
    const lines = [];
    if (extra.header) {
        lines.push(extra.header);
    }
    const fps = extra.intervalMs > 0 ? ` · frame ${extra.intervalMs.toFixed(1)} ms (${Math.round(1000 / extra.intervalMs)} fps)` : '';
    if (summary.supported) {
        lines.push(`gpu ${ms(summary.gpu.mean)} ms  p95 ${ms(summary.gpu.p95)}  · cpu(passes) ${summary.cpu.mean.toFixed(2)} ms${fps}`);
    } else {
        lines.push(`gpu    n/a (no EXT_disjoint_timer_query_webgl2) · cpu(passes) ${summary.cpu.mean.toFixed(2)} ms${fps}`);
    }
    for (const row of summary.labels) {
        const gpu = summary.supported ? ms(row.gpuMs) : '   n/a';
        lines.push(`  ${row.name.padEnd(12).slice(0, 12)} ${gpu}  cpu ${row.cpuMs.toFixed(2)}`);
    }
    if (extra.calls !== undefined) {
        const tris = extra.triangles >= 1e6 ? `${(extra.triangles / 1e6).toFixed(2)}M` : `${Math.round((extra.triangles ?? 0) / 1000)}k`;
        lines.push(`draws ${extra.calls} · tris ${tris}${extra.programs !== undefined ? ` · programs ${extra.programs}` : ''}`);
    }
    const c = summary.counters;
    lines.push(`frames ${summary.frames}/${summary.gpuFrames} · skipped ${c.skipped} · disjoint ${c.disjoint} · dropped ${c.dropped}`);

    return lines.join('\n');
}

/**
 * Fixed top-left text overlay, click-through, refreshed a few times a second.
 *
 * @param {ReturnType<typeof createGpuTimer>} timer
 * @param {{parent?: HTMLElement, refreshMs?: number, extra?: () => object}} [options]
 */
export function createGpuTimerOverlay(timer, { parent = document.body, refreshMs = 250, extra = () => ({}) } = {}) {
    const element = document.createElement('div');
    element.setAttribute('aria-hidden', 'true');
    element.dataset.padokGpuTimer = '';
    Object.assign(element.style, {
        position: 'fixed',
        left: '8px',
        top: '8px',
        zIndex: '2147483647',
        pointerEvents: 'none',
        whiteSpace: 'pre',
        font: '11px/1.35 ui-monospace, SFMono-Regular, Consolas, monospace',
        color: '#e6f0ff',
        background: 'rgba(0, 0, 0, 0.62)',
        padding: '6px 8px',
        borderRadius: '4px',
    });
    parent.appendChild(element);
    let lastRefresh = -Infinity;

    return {
        element,
        /**
         * @param {number} timestamp rAF time
         */
        update(timestamp) {
            if (timestamp - lastRefresh < refreshMs) {
                return;
            }
            lastRefresh = timestamp;
            element.textContent = formatGpuTimerSummary(timer.summary(), extra());
        },
        dispose() {
            element.remove();
        },
    };
}

/**
 * One call wires everything for a running game: timer, renderer/composer
 * instrumentation, overlay and its own rAF tick. Frames are grouped per
 * animation frame (the tick closes the previous frame and opens the next), so
 * the game loop needs no hooks; cpu(passes) is the JS inside timed passes, not
 * the whole frame. Idempotent per renderer: while an attachment is live, a
 * second call returns it instead of wrapping the renderer again.
 *
 * @param {{
 *     renderer: import('three').WebGLRenderer,
 *     getComposer?: () => ({passes: object[]}|null|undefined),
 *     isDisposed?: () => boolean,
 *     overlay?: boolean,
 *     parent?: HTMLElement,
 *     exposeGlobal?: boolean,
 * }} options
 * @returns {{timer: ReturnType<typeof createGpuTimer>, detach: () => void}}
 */
export function attachGpuTimer({ renderer, getComposer = () => null, isDisposed = () => false, overlay = true, parent, exposeGlobal = true }) {
    attachments ??= new WeakMap();
    const existing = attachments.get(renderer);
    if (existing !== undefined) {
        return existing;
    }
    const gl = renderer.getContext();
    const timer = createGpuTimer(gl);
    const hooks = instrumentRenderer(timer, { renderer, getComposer });
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = String(debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const counts = { calls: 0, triangles: 0 };
    const intervals = new Float32Array(GPU_TIMER_LIMITS.window);
    let intervalCount = 0;
    let intervalHead = 0;
    let lastTick = -1;
    let detached = false;

    const extra = () => {
        let sum = 0;
        for (let i = 0; i < intervalCount; i++) {
            sum += intervals[i];
        }

        return {
            header: `GPU timer · ${gpuName.slice(0, 60)} · ${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`,
            intervalMs: intervalCount > 0 ? sum / intervalCount : 0,
            calls: counts.calls,
            triangles: counts.triangles,
            programs: renderer.info.programs?.length ?? 0,
        };
    };
    const view = overlay ? createGpuTimerOverlay(timer, { parent, extra }) : null;

    let rafId = 0;
    const tick = (timestamp) => {
        if (detached) {
            return;
        }
        if (isDisposed()) {
            detach();
            return;
        }
        rafId = requestAnimationFrame(tick);
        timer.endFrame();
        hooks.takeCounts(counts);
        if (lastTick >= 0) {
            intervals[intervalHead] = timestamp - lastTick;
            intervalHead = (intervalHead + 1) % intervals.length;
            intervalCount = Math.min(intervalCount + 1, intervals.length);
        }
        lastTick = timestamp;
        timer.poll();
        hooks.sync();
        view?.update(timestamp);
        timer.beginFrame();
    };
    rafId = requestAnimationFrame(tick);

    function detach() {
        if (detached) {
            return;
        }
        detached = true;
        cancelAnimationFrame(rafId);
        timer.endFrame();
        hooks.restore();
        timer.dispose();
        view?.dispose();
        if (attachments.get(renderer) === attachment) {
            attachments.delete(renderer);
        }
        if (exposeGlobal && typeof window !== 'undefined' && window.__padokGpuTimer?.timer === timer) {
            delete window.__padokGpuTimer;
        }
    }

    if (exposeGlobal && typeof window !== 'undefined') {
        // For the browser console and automation: window.__padokGpuTimer.summary()
        window.__padokGpuTimer = { timer, summary: () => timer.summary(), detach };
    }
    const attachment = { timer, detach };
    attachments.set(renderer, attachment);

    return attachment;
}
