/**
 * The whole Game in Node, for selftests that must see its construction run
 * (construction-phases-selftest, step 7 W5.3). Game.js and its modules are
 * loaded as they are, through two small hooks for what only Vite provides
 * (`?url` and import.meta.env.DEV); the browser is stubs, and the WebGL 2
 * context answers three's questions and counts what it is told.
 *
 * Shown: which objects, materials, programs and GL calls the code makes, in
 * which order, and what it frees. Not shown: a pixel, whether a driver takes
 * a shader, a decoded image, or how long the GPU needs.
 *
 * The caller decides when files land: while `browser.held` is true, every
 * dynamic import, fetch and image waits in `browser.waiting`, in call order,
 * until land() lets it go. That is how a test puts a chunk between two
 * phases, or after the last one.
 */

import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';

// ── The sources without Vite ─────────────────────────────────────────────

const GAME_MODULE = /\/resources\/js\/game\/[\w.]+\.js$/;
let hooked = false;

function hookSources() {
    if (hooked) {
        return;
    }
    hooked = true;
    registerHooks({
        resolve: (specifier, context, next) => (specifier.endsWith('?url')
            ? { url: `asset:${specifier.slice(0, -'?url'.length)}`, format: 'module', shortCircuit: true }
            : next(specifier, context)),
        load(url, context, next) {
            if (url.startsWith('asset:')) {
                return { format: 'module', source: `export default ${JSON.stringify(url.slice('asset:'.length))};`, shortCircuit: true };
            }
            const module = next(url, context);
            if (!GAME_MODULE.test(url)) {
                return module;
            }
            // A production build's constant, and every dynamic import through the browser's line.
            const source = String(module.source)
                .replaceAll('import.meta.env.DEV', 'false')
                .replace(/(?<![\w*{(] )\bimport\('(\.\/[\w.]+)'\)(?=[,.;)\]\s])/g, "globalThis.padokLands('$1', () => import('$1'))");
            return { ...module, source };
        },
    });
}

// ── WebGL 2 ──────────────────────────────────────────────────────────────

const KNOWN = {
    ZERO: 0, ONE: 1, FLOAT: 0x1406, INT: 0x1404, TEXTURE0: 0x84c0, COLOR_ATTACHMENT0: 0x8ce0, FRAMEBUFFER_COMPLETE: 0x8cd5,
    TEXTURE_2D: 0x0de1, TEXTURE_CUBE_MAP: 0x8513, TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515, TEXTURE_3D: 0x806f, TEXTURE_2D_ARRAY: 0x8c1a,
    SIGNALED: 0x9119, ALREADY_SIGNALED: 0x911a, BACK: 0x0405, FRONT: 0x0404,
};
const SAMPLERS = { sampler2D: 0x8b5e, samplerCube: 0x8b60, sampler2DShadow: 0x8b62 };
const LIMITS = {
    VERSION: 'WebGL 2.0 (headless)', SHADING_LANGUAGE_VERSION: 'WebGL GLSL ES 3.00 (headless)', MAX_TEXTURE_IMAGE_UNITS: 32,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 192, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 32, MAX_TEXTURE_SIZE: 16384, MAX_CUBE_MAP_TEXTURE_SIZE: 16384,
    MAX_VERTEX_ATTRIBS: 16, MAX_VERTEX_UNIFORM_VECTORS: 4096, MAX_FRAGMENT_UNIFORM_VECTORS: 1024, MAX_VARYING_VECTORS: 31, MAX_SAMPLES: 8,
    MAX_TEXTURE_MAX_ANISOTROPY_EXT: 16, MAX_UNIFORM_BUFFER_BINDINGS: 72, MAX_DRAW_BUFFERS: 8, MAX_COLOR_ATTACHMENTS: 8,
};
const constants = new Map(Object.entries(KNOWN));
const constantOf = (name) => {
    if (!constants.has(name)) {
        constants.set(name, 0x20000 + constants.size);
    }
    return constants.get(name);
};
const nameOf = (value) => [...constants].find(([, number]) => number === value)?.[0];
const GL_CONSTANT = /^[A-Z][A-Z0-9_]*$/;

/** A stage's samplers, so the textures a material holds are uploaded. Other uniforms are not asked for: which are active only a driver knows. */
const samplersOf = (source) => [...source.matchAll(/^\s*uniform\s+(?:(?:high|medium|low)p\s+)?(sampler\w+)\s+(\w+)\s*(\[)?/gm)]
    .filter(([, type]) => SAMPLERS[type] !== undefined)
    .map(([, type, name, array]) => ({ name: array ? `${name}[0]` : name, type: SAMPLERS[type], size: 1 }));

/**
 * @param {object} canvas
 * @param {object} attributes What three asked getContext for
 * @returns {object} The context; `context.headless` holds its log
 */
function createContext(canvas, attributes) {
    const headless = { calls: 0, names: [], live: { Buffer: 0, Texture: 0, Framebuffer: 0, Renderbuffer: 0, VertexArray: 0, Program: 0, Shader: 0 }, lost: false, refuseLinks: false };
    const loseContext = { loseContext: () => { headless.lost = true; }, restoreContext() {} };
    const extension = new Proxy({}, { get: (target, key) => (typeof key === 'string' && GL_CONSTANT.test(key) ? constantOf(key) : () => null) });
    const answers = {
        getContextAttributes: () => ({ alpha: true, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, antialias: false, ...attributes }),
        isContextLost: () => headless.lost,
        getSupportedExtensions: () => [],
        getExtension: (name) => (name === 'WEBGL_lose_context' ? loseContext : /compressed|disjoint_timer|multiview|provoking/i.test(name) ? null : extension),
        getParameter: (value) => (['SCISSOR_BOX', 'VIEWPORT'].includes(nameOf(value)) ? new Int32Array([0, 0, canvas.width, canvas.height]) : LIMITS[nameOf(value)] ?? 0),
        getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
        getError: () => 0,
        createShader: () => ({ source: '' }),
        shaderSource: (shader, source) => { shader.source = source; },
        getShaderSource: (shader) => shader.source,
        getShaderParameter: () => true,
        getShaderInfoLog: () => '',
        createProgram: () => ({ stages: [], uniforms: [], locations: new Map() }),
        attachShader: (program, shader) => { program.stages.push(shader); },
        linkProgram: (program) => {
            program.uniforms = [...new Map(program.stages.flatMap(({ source }) => samplersOf(source)).map((uniform) => [uniform.name, uniform])).values()];
        },
        getProgramInfoLog: () => '',
        getProgramParameter: (program, name) => {
            if (name === constantOf('ACTIVE_UNIFORMS')) {
                return program.uniforms.length;
            }
            return name === constantOf('ACTIVE_ATTRIBUTES') ? 0 : !(name === constantOf('LINK_STATUS') && headless.refuseLinks);
        },
        getActiveUniform: (program, index) => program.uniforms[index],
        getUniformLocation: (program, name) => name,
        getAttribLocation: () => -1,
        checkFramebufferStatus: () => KNOWN.FRAMEBUFFER_COMPLETE,
        fenceSync: () => ({}),
        clientWaitSync: () => KNOWN.ALREADY_SIGNALED,
        getSyncParameter: () => KNOWN.SIGNALED,
    };
    const functions = new Map();
    const call = (name) => {
        const [, verb, kind] = /^(create|delete)(\w+)$/.exec(name) ?? [];
        return (...values) => {
            headless.calls++;
            headless.names.push(name);
            if (kind in headless.live) {
                headless.live[kind] += verb === 'create' ? 1 : -1;
            }
            return answers[name] !== undefined ? answers[name](...values) : verb === 'create' ? {} : undefined;
        };
    };
    const own = { canvas, headless, drawingBufferColorSpace: 'srgb', unpackColorSpace: 'srgb' };

    return new Proxy(own, {
        get(target, key) {
            if (typeof key !== 'string' || key in target) {
                return target[key];
            }
            if (key === 'drawingBufferWidth' || key === 'drawingBufferHeight') {
                return key.endsWith('Width') ? canvas.width : canvas.height;
            }
            if (GL_CONSTANT.test(key)) {
                return constantOf(key);
            }
            if (!functions.has(key)) {
                functions.set(key, call(key));
            }
            return functions.get(key);
        },
        has: () => true,
    });
}

// ── The page ─────────────────────────────────────────────────────────────

class Target {
    #listeners = new Map();

    addEventListener(type, listener) {
        this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
    }

    removeEventListener(type, listener) {
        this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((entry) => entry !== listener));
    }

    dispatchEvent(event) {
        for (const listener of this.#listeners.get(event.type) ?? []) {
            listener.call(this, event);
        }
        return true;
    }

    /** @returns {number} Listeners still attached */
    get listening() {
        return [...this.#listeners.values()].reduce((count, listeners) => count + listeners.length, 0);
    }
}

class Element extends Target {
    style = { setProperty() {}, removeProperty() {} };
    dataset = {};
    classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    children = [];
    clientWidth = 0;
    clientHeight = 0;

    constructor(tag) {
        super();
        this.tagName = tag.toUpperCase();
    }

    appendChild(child) {
        this.children.push(child);
        return child;
    }

    append(...children) {
        this.children.push(...children);
    }

    replaceChildren(...children) {
        this.children = children;
    }

    remove() {}
    setAttribute() {}
    getAttribute() { return null; }
    getBoundingClientRect() { return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; }
}

/** A 2D context that draws nothing: gradients, patterns and pixels of the right shape. */
function create2d(canvas) {
    const pixels = (width, height) => ({ data: new Uint8ClampedArray(Math.max(1, width * height * 4)), width, height });
    const gradient = () => ({ addColorStop() {} });
    const own = {
        canvas,
        getImageData: (x, y, width, height) => pixels(width, height),
        createImageData: pixels,
        measureText: (text) => ({ width: 8 * String(text).length, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 8 * String(text).length }),
        createLinearGradient: gradient,
        createRadialGradient: gradient,
        createConicGradient: gradient,
        createPattern: () => ({ setTransform() {} }),
    };

    return new Proxy(own, { get: (target, key) => target[key] ?? (typeof key === 'string' && /^[a-z]/.test(key) ? (target[key] = () => {}) : undefined) });
}

class Canvas extends Element {
    width = 300;
    height = 150;
    #gl = null;
    #plain = null;

    constructor() {
        super('canvas');
    }

    getContext(type, attributes = {}) {
        return type === '2d' ? (this.#plain ??= create2d(this)) : (this.#gl ??= createContext(this, attributes));
    }

    /** @returns {{calls: number, names: string[], live: Record<string, number>, lost: boolean, refuseLinks: boolean}} */
    get gl() {
        return this.getContext('webgl2').headless;
    }

    toDataURL() { return 'data:image/png;base64,'; }
    toBlob(callback) { setImmediate(() => callback(new Blob([]))); }
}

/** One turn of the event loop: whatever is ready runs. */
export const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Installs the stubs as globals and loads Game.js.
 *
 * @param {{publicDir: string, phone?: boolean, seed?: number}} options publicDir: where /game-tracks, /game-models … are read
 * @returns {Promise<{Game: Function, browser: object}>}
 */
export async function loadHeadlessGame({ publicDir, phone = true, seed = 7 }) {
    const windowTarget = new Target();
    const documentTarget = new Element('document');
    const define = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    let animationFrames = [];
    let nextFrame = 1;

    const browser = {
        phone,
        window: windowTarget,
        document: documentTarget,
        held: false,
        waiting: [],
        requests: [],
        /** Paths the server answers with 404. */
        missing: new Set(),
        /** Paths no server answers: the fetch fails, unless it takes the browser's own copy ('force-cache'). */
        unreachable: new Set(),
        /** Every scheduler.yield, before it hands the task on; a test may await something there. */
        onSeam: async () => {},
        createCanvas() {
            return Object.assign(new Canvas(), phone ? { clientWidth: 844, clientHeight: 390 } : { clientWidth: 1280, clientHeight: 720 });
        },
        /** Lets `count` waiting files land in call order, each settled before the next. */
        async land(count = Infinity) {
            for (let n = 0; n < count && this.waiting.length > 0; n++) {
                this.waiting.shift().go();
                for (let turn = 0; turn < 16; turn++) {
                    await tick();
                }
            }
        },
        /** One animation frame at `now`: the callbacks queued so far. */
        frame(now) {
            const due = animationFrames;
            animationFrames = [];
            for (const { callback } of due) {
                callback(now);
            }
        },
    };
    const inLine = (name, start) => (browser.held
        ? new Promise((resolve, reject) => browser.waiting.push({ name, go: () => start().then(resolve, reject) }))
        : start());

    globalThis.padokLands = inLine;
    define('window', globalThis);
    define('self', globalThis);
    for (const method of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
        define(method, windowTarget[method].bind(windowTarget));
    }
    define('innerWidth', phone ? 844 : 1280);
    define('innerHeight', phone ? 390 : 720);
    define('devicePixelRatio', phone ? 3 : 1);
    define('location', { href: 'http://localhost/game', origin: 'http://localhost', protocol: 'http:', host: 'localhost', search: '', hash: '' });
    define('navigator', {
        userAgent: phone ? 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/159.0.0.0 Mobile Safari/537.36' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36',
        hardwareConcurrency: phone ? 4 : 16, maxTouchPoints: phone ? 5 : 0, platform: phone ? 'Linux armv8l' : 'Win32', getGamepads: () => [], vibrate: () => true,
    });
    define('matchMedia', (query) => ({ matches: phone && query.includes('coarse'), media: query, addEventListener() {}, removeEventListener() {} }));
    const storage = new Map();
    define('localStorage', { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key), clear: () => storage.clear() });
    define('HTMLCanvasElement', Canvas);
    define('HTMLImageElement', class Image extends Element {
        width = 512;
        height = 512;
        complete = true;

        constructor() {
            super('img');
        }

        set src(value) {
            void inLine(value, () => tick().then(() => this.dispatchEvent({ type: 'load', target: this })));
        }
    });
    define('Image', globalThis.HTMLImageElement);
    define('createImageBitmap', async () => ({ width: 1024, height: 1024, close() {} }));
    define('requestAnimationFrame', (callback) => {
        animationFrames.push({ id: nextFrame, callback });
        return nextFrame++;
    });
    define('cancelAnimationFrame', (id) => {
        animationFrames = animationFrames.filter((entry) => entry.id !== id);
    });
    define('ProgressEvent', class ProgressEvent extends Event {
        constructor(type, { lengthComputable, loaded, total } = {}) {
            super(type);
            Object.assign(this, { lengthComputable, loaded, total });
        }
    });
    define('scheduler', { yield: () => tick().then(() => browser.onSeam()) });

    const createElement = (tag) => (tag === 'canvas' ? new Canvas() : tag === 'img' ? new globalThis.Image() : new Element(tag));
    Object.assign(documentTarget, {
        hidden: false, visibilityState: 'visible', createElement, createElementNS: (namespace, tag) => createElement(tag), querySelector: () => null,
        fonts: { load: async () => [], ready: Promise.resolve() }, body: new Element('body'), head: new Element('head'), documentElement: new Element('html'),
    });
    define('document', documentTarget);

    // Seeded, so two runs draw the same numbers; reseed() starts the stream over.
    let state = 0;
    browser.reseed = () => {
        state = seed >>> 0;
        browser.draws = 0;
    };
    browser.reseed();
    Math.random = () => {
        browser.draws++;
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // Relative URLs, and the public folder instead of a network.
    const NativeRequest = globalThis.Request;
    const absolute = (url) => new URL(url, 'http://localhost/').href;
    define('Request', class Request extends NativeRequest {
        constructor(input, init) {
            super(typeof input === 'string' ? absolute(input) : input, init);
        }
    });
    const nativeFetch = globalThis.fetch;
    define('fetch', (input, init) => {
        const url = new URL(absolute(typeof input === 'string' ? input : input.url));
        if (url.protocol === 'blob:' || url.protocol === 'data:') {
            return nativeFetch(input, init);
        }
        browser.requests.push({ path: url.pathname, cache: init?.cache ?? 'default' });
        return inLine(url.pathname, async () => {
            if (browser.unreachable.has(url.pathname) && init?.cache !== 'force-cache') {
                throw new TypeError('Failed to fetch');
            }
            const file = join(publicDir, ...url.pathname.split('/').filter(Boolean));
            const body = existsSync(file) && !browser.missing.has(url.pathname) ? readFileSync(file) : null;
            return new Response(body, { status: body ? 200 : 404, headers: { 'Content-Length': String(body?.length ?? 0) } });
        });
    });

    hookSources();
    const { Game, roomReady } = await import('../../../resources/js/game/Game.js');
    await roomReady;

    return { Game, browser };
}
