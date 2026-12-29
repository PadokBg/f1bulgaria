/**
 * WebGL2 capability probe that runs BEFORE the ~600 KB Game chunk is fetched.
 *
 * It creates a context on a throwaway 1×1 canvas, reads what the failure
 * panel shows locally (MAX_TEXTURE_IMAGE_UNITS, the renderer string), and
 * releases the context at once with WEBGL_lose_context. That synthetic loss
 * is not a GPU reset, so Chrome does not count it towards its per-domain
 * WebGL block (content/browser/gpu/gpu_data_manager_impl_private.cc).
 *
 * Blink explains a failed creation only through `webglcontextcreationerror`
 * (webgl_rendering_context_base.cc). Its statusMessage may carry the GPU
 * vendor, device id and driver version, so the raw text stays on the device:
 * statusFromMessages() reduces it to a short code, and only that code may
 * leave the page.
 *
 * No three.js import: Index.vue loads this statically.
 */

/** Chrome's exact text when the domain is blocked after repeated context losses. */
const BLOCKED_PATTERN = /caused context loss and was blocked/i;
/** --disable-webgl2, --disable-3d-apis and the enterprise WebGL policies. */
const DISABLED_PATTERN = /disabled by enterprise policy or commandline switch|webgl2? is (?:currently )?disabled|not allowed to create a webgl context/i;
/** Browsers that answer RENDERER with a placeholder instead of the GPU. */
const GENERIC_RENDERER_PATTERN = /^(?:webkit webgl|mozilla|generic renderer)$/i;

/**
 * @typedef {'ok'|'no_api'|'blocked'|'disabled'|'create_failed'|'probe_error'} ProbeStatus
 */

/**
 * @typedef {object} WebGLProbe
 * @property {boolean} api            WebGL2RenderingContext exists in this browser
 * @property {boolean} webgl2         A WebGL2 context could be created
 * @property {boolean} blocked        The browser blocked 3D for this site after context losses
 * @property {ProbeStatus} status
 * @property {number|null} maxTextures  MAX_TEXTURE_IMAGE_UNITS
 * @property {string|null} renderer   Renderer string — LOCAL ONLY (details panel)
 * @property {string|null} vendor     Vendor string — LOCAL ONLY
 * @property {string[]} messages      Raw statusMessage texts — LOCAL ONLY
 */

/**
 * Reduces raw `webglcontextcreationerror` texts to a status code. The blocked
 * text wins: Blink can fire a generic failure first and the block second.
 *
 * @param {Array<string|null|undefined>} messages
 * @returns {'blocked'|'disabled'|'create_failed'}
 */
export function statusFromMessages(messages) {
    const texts = (Array.isArray(messages) ? messages : []).filter((text) => typeof text === 'string');
    if (texts.some((text) => BLOCKED_PATTERN.test(text))) {
        return 'blocked';
    }
    if (texts.some((text) => DISABLED_PATTERN.test(text))) {
        return 'disabled';
    }

    return 'create_failed';
}

/**
 * The renderer as the player's browser reports it. Firefox already answers
 * RENDERER with its (sanitised) GPU name and warns that the debug extension
 * is deprecated, so the extension is asked only when RENDERER is a placeholder.
 *
 * @param {WebGL2RenderingContext|WebGLRenderingContext|null|undefined} gl
 * @returns {{renderer: string|null, vendor: string|null, maxTextures: number|null}}
 */
export function readRendererInfo(gl) {
    const info = { renderer: null, vendor: null, maxTextures: null };
    if (!gl || typeof gl.getParameter !== 'function') {
        return info;
    }
    try {
        if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
            return info;
        }
        const maxTextures = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS));
        info.maxTextures = Number.isFinite(maxTextures) ? maxTextures : null;

        const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 256) : null);
        info.renderer = text(gl.getParameter(gl.RENDERER));
        info.vendor = text(gl.getParameter(gl.VENDOR));
        if (info.renderer === null || GENERIC_RENDERER_PATTERN.test(info.renderer)) {
            const debug = gl.getExtension('WEBGL_debug_renderer_info');
            if (debug) {
                info.renderer = text(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) ?? info.renderer;
                info.vendor = text(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)) ?? info.vendor;
            }
        }
    } catch {
        // A context lost mid-read answers null; what was read so far stands.
    }

    return info;
}

/**
 * Collects creation errors on a canvas. Attach it to the game canvas BEFORE
 * `new Game()` so a failed creation there can still be explained; three
 * r180 only logs the reason and throws "Error creating WebGL context.".
 *
 * @param {EventTarget|null|undefined} canvas
 * @returns {{messages: string[], status: () => 'none'|'blocked'|'disabled'|'create_failed', stop: () => void}}
 */
export function watchContextCreation(canvas) {
    const messages = [];
    const listener = (event) => {
        messages.push(typeof event?.statusMessage === 'string' ? event.statusMessage : '');
    };
    try {
        canvas?.addEventListener?.('webglcontextcreationerror', listener, false);
    } catch {
        // No events on this target: status() answers 'none'.
    }

    return {
        messages,
        status: () => (messages.length === 0 ? 'none' : statusFromMessages(messages)),
        stop: () => {
            try {
                canvas?.removeEventListener?.('webglcontextcreationerror', listener, false);
            } catch {
                // Nothing to detach.
            }
        },
    };
}

/**
 * The probe as seen after the REAL canvas failed: what Blink said there
 * outranks the throwaway canvas (the block can start between the two).
 *
 * @param {WebGLProbe|null} probe
 * @param {{messages: string[], status: () => string}|null} watcher watchContextCreation() on the game canvas
 * @returns {WebGLProbe|null}
 */
export function withCreationResult(probe, watcher) {
    const status = watcher?.status?.() ?? 'none';
    if (status === 'none') {
        return probe;
    }

    return {
        ...(probe ?? { api: true, webgl2: false, maxTextures: null, renderer: null, vendor: null, messages: [] }),
        blocked: status === 'blocked',
        status,
        messages: [...(probe?.messages ?? []), ...watcher.messages],
    };
}

/**
 * Probes WebGL2 on a throwaway canvas. Synchronous and never throws.
 *
 * @param {{document?: Document, global?: object}} [environment] Injected for the selftest
 * @returns {WebGLProbe}
 */
export function probeWebGL({ document: doc = globalThis.document, global = globalThis } = {}) {
    /** @type {WebGLProbe} */
    const result = {
        api: typeof global?.WebGL2RenderingContext !== 'undefined',
        webgl2: false,
        blocked: false,
        status: 'probe_error',
        maxTextures: null,
        renderer: null,
        vendor: null,
        messages: [],
    };
    if (!result.api) {
        result.status = 'no_api';

        return result;
    }

    let canvas = null;
    let watcher = null;
    let gl = null;
    try {
        canvas = doc.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        watcher = watchContextCreation(canvas);
        // Default attributes on purpose: the question is "can this browser
        // give the site WebGL2 at all", not whether the game's MSAA fits.
        gl = canvas.getContext('webgl2');
        result.messages = [...watcher.messages];
        if (!gl) {
            result.status = statusFromMessages(result.messages);
            result.blocked = result.status === 'blocked';

            return result;
        }
        result.webgl2 = true;
        result.status = 'ok';
        Object.assign(result, readRendererInfo(gl));
    } catch {
        result.status = result.webgl2 ? 'ok' : 'probe_error';
    } finally {
        watcher?.stop();
        try {
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
            // The canvas is dropped either way; GC reclaims the context.
        }
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
        }
    }

    return result;
}
