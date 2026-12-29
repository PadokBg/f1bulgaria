/**
 * Failure telemetry for everyone, guests included, from the first probe on.
 *
 * One POST per distinct failure to /game/failure (route game.failure.store),
 * same-origin with the XSRF header like sendSessionEvents, and `keepalive`
 * so a report sent while the page is closing still arrives.
 *
 * Privacy: the payload is built only from closed lists, bounded integers and
 * short codes — the same allow-list StoreGameFailureRequest enforces. The
 * user agent, the GPU renderer string, Blink's statusMessage and error texts
 * never leave the page; the GPU is reduced to a family ('powervr', 'mali',
 * …, or 'masked' when the browser hides it, as Brave does).
 *
 * Reporting never throws and never blocks the game.
 */

import { GPU_FAMILIES, REASONS, RECOVERIES, STAGES, sanitizeDetail } from './failureCopy.js';

export const FAILURE_ENDPOINT = '/game/failure';

/** Hard stop per page load on top of the de-duplication (the server caps per day). */
const MAX_REPORTS_PER_LOAD = 20;

/**
 * rebuild_ms's upper bound (step 7 W5.4), StoreGameFailureRequest's
 * `between:0,120000`: one value outside it would turn the whole report into
 * a 422, so a slower rebuild is sent at the bound rather than lost.
 */
export const MAX_REBUILD_MS = 120_000;

const BROWSERS = ['safari', 'chrome', 'firefox', 'edge', 'brave', 'other'];
const SYSTEMS = ['ios', 'android', 'windows', 'macos', 'linux', 'other'];
const GRAPHICS = ['auto', 'low', 'medium', 'high', 'ultra'];
/** renderTier.js RENDER_TIERS names. */
const RENDER_TIERS = ['rescue', 'phone', 'low', 'medium', 'high', 'ultra'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9_-]{1,64}$/;

/**
 * Placeholders browsers return instead of the GPU. Brave's Balanced
 * fingerprinting protection answers "Brave"; Firefox's resistFingerprinting
 * answers "Mozilla"; Chromium without the debug extension "WebKit WebGL".
 */
const MASKED_RENDERER = /^(?:brave|mozilla|webkit webgl|generic renderer|disabled)$/i;

/**
 * Brave's Strict (MAXIMUM) level answers a random 8-character string for
 * both the vendor and the renderer (brave_webgl.cc, GenerateRandomString(…, 8)).
 * No real GL string is a single 8-character token for both.
 */
const RANDOM_TOKEN = /^\S{8}$/;

/** Order matters: an ANGLE string names the vendor first ("ANGLE (Intel, …Metal…)"). */
const GPU_PATTERNS = [
    ['software', /swiftshader|llvmpipe|softpipe|software|basic render/i],
    ['adreno', /adreno/i],
    ['mali', /\bmali\b/i],
    ['powervr', /powervr|imagination|img[\s-]?tec/i],
    ['nvidia', /nvidia|geforce|quadro|\brtx\b|\bgtx\b|tegra/i],
    ['amd', /\bamd\b|radeon|\bati\b/i],
    ['intel', /intel/i],
    ['apple', /apple/i],
];

/**
 * @param {string|null|undefined} renderer Renderer string (unmasked when available)
 * @param {string|null|undefined} [vendor]
 * @param {{brave?: boolean}} [options] brave: navigator.brave confirmed it
 * @returns {'adreno'|'mali'|'powervr'|'apple'|'intel'|'nvidia'|'amd'|'software'|'masked'|'other'|'unknown'}
 */
export function gpuFamilyOf(renderer, vendor = null, { brave = false } = {}) {
    const text = typeof renderer === 'string' ? renderer.trim() : '';
    if (text === '') {
        return 'unknown';
    }
    const vendorText = typeof vendor === 'string' ? vendor.trim() : '';
    if (MASKED_RENDERER.test(text) || /^brave$/i.test(vendorText)) {
        return 'masked';
    }
    for (const [family, pattern] of GPU_PATTERNS) {
        if (pattern.test(text)) {
            return family;
        }
    }
    // Checked after the families, so a real short name ("Mali-G78") still wins.
    if (RANDOM_TOKEN.test(text) && (brave === true || RANDOM_TOKEN.test(vendorText))) {
        return 'masked';
    }

    return 'other';
}

/**
 * The context object of a failure report, each key bounded or from a list;
 * anything unknown or unreadable is left out rather than sent as null.
 *
 * @param {object} input
 * @param {{viewport_width?: number, viewport_height?: number, pixel_ratio?: number, browser?: string, os?: string}} [input.device]
 *        sessionDeviceContext({brave}) output
 * @param {boolean} [input.brave]      navigator.brave said so; defaults to device.browser === 'brave'
 * @param {import('./webglProbe.js').WebGLProbe|null} [input.probe]
 * @param {string} [input.graphics]    settings.quality
 * @param {string} [input.renderTier]  RENDER_TIERS name ('rescue', 'phone', …)
 * @param {boolean} [input.lowPower]
 * @param {'portrait'|'landscape'} [input.orientation]
 * @param {boolean} [input.fullscreen]
 * @param {boolean} [input.visible]
 * @param {{width?: number, height?: number}|null} [input.canvas]  Drawing-buffer size
 * @param {number|null} [input.rebuildMs]  recoveryPolicy rebuildDuration(): only on a rebuild's timing report
 * @returns {Record<string, string|number|boolean>}
 */
export function failureContext({ device = {}, brave = device?.browser === 'brave', probe = null, graphics, renderTier, lowPower, orientation, fullscreen, visible, canvas = null, rebuildMs } = {}) {
    const context = {};
    const integer = (key, value, min, max) => {
        if (Number.isFinite(value)) {
            context[key] = Math.round(Math.min(max, Math.max(min, value)));
        }
    };
    const oneOf = (key, value, list) => {
        if (list.includes(value)) {
            context[key] = value;
        }
    };
    const flag = (key, value) => {
        if (typeof value === 'boolean') {
            context[key] = value;
        }
    };

    integer('viewport_width', device?.viewport_width, 1, 16_384);
    integer('viewport_height', device?.viewport_height, 1, 16_384);
    if (Number.isFinite(device?.pixel_ratio)) {
        // decimal:0,4 on the server; three decimals like the session context.
        context.pixel_ratio = Math.round(Math.min(10, Math.max(0.1, device.pixel_ratio)) * 1000) / 1000;
    }
    oneOf('browser', device?.browser, BROWSERS);
    oneOf('os', device?.os, SYSTEMS);
    oneOf('graphics', graphics, GRAPHICS);
    oneOf('render_tier', renderTier, RENDER_TIERS);
    flag('low_power', lowPower);
    if (probe && typeof probe.webgl2 === 'boolean') {
        context.webgl2 = probe.webgl2;
    }
    integer('max_textures', probe?.maxTextures, 0, 256);
    if (probe) {
        const family = gpuFamilyOf(probe.renderer, probe.vendor, { brave: brave === true });
        // A probe that could not create a context has no renderer to read:
        // 'unknown' there says nothing the webgl2 flag does not already say.
        if (GPU_FAMILIES.includes(family) && (family !== 'unknown' || probe.webgl2 === true)) {
            context.gpu_family = family;
        }
    }
    oneOf('orientation', orientation, ['portrait', 'landscape']);
    flag('fullscreen', fullscreen);
    flag('visible', visible);
    integer('canvas_width', canvas?.width, 0, 16_384);
    integer('canvas_height', canvas?.height, 0, 16_384);
    integer('rebuild_ms', rebuildMs, 0, MAX_REBUILD_MS);

    return context;
}

/**
 * Builds the request body, or null when the report cannot be valid (an
 * unknown stage is a programming error, not something to guess).
 *
 * @param {object} report
 * @param {string} report.stage
 * @param {string} report.reason
 * @param {string} [report.recovery]
 * @param {'mobile'|'desktop'} report.device
 * @param {string|null} [report.track]
 * @param {'solo'|'race'|null} [report.mode]
 * @param {string|null} [report.sessionClientId]
 * @param {number} [report.attempt]
 * @param {number} [report.elapsedMs]
 * @param {string|null} [report.detail]
 * @param {Record<string, unknown>} [report.context]  failureContext() output
 * @returns {object|null}
 */
export function buildFailurePayload({ stage, reason, recovery = 'none', device, track = null, mode = null, sessionClientId = null, attempt = 1, elapsedMs = 0, detail = null, context = {} } = {}) {
    if (!STAGES.includes(stage)) {
        return null;
    }
    const payload = {
        stage,
        reason: REASONS.includes(reason) ? reason : 'unknown',
        recovery: RECOVERIES.includes(recovery) ? recovery : 'none',
        device: device === 'mobile' ? 'mobile' : 'desktop',
        attempt: Number.isFinite(attempt) ? Math.round(Math.min(50, Math.max(1, attempt))) : 1,
        elapsed_ms: Number.isFinite(elapsedMs) ? Math.round(Math.min(14_400_000, Math.max(0, elapsedMs))) : 0,
    };
    if (typeof track === 'string' && SLUG_PATTERN.test(track)) {
        payload.track = track;
    }
    if (mode === 'solo' || mode === 'race') {
        payload.mode = mode;
    }
    if (typeof sessionClientId === 'string' && UUID_PATTERN.test(sessionClientId)) {
        payload.session_client_id = sessionClientId.toLowerCase();
    }
    const code = sanitizeDetail(detail);
    if (code !== null) {
        payload.detail = code;
    }
    if (context && typeof context === 'object' && Object.keys(context).length > 0) {
        payload.context = context;
    }

    return payload;
}

/**
 * The `data` of a signed-in run's `error` event (sessionTracker.end('error',
 * …)), from the same failure the beacon reports. StoreGameSessionEventsRequest
 * accepts exactly these keys; one unknown value would reject the whole batch,
 * which the tracker then retries forever, so everything here is filtered.
 * error_code keeps the historic 'webgl_context_lost' for a lost context.
 *
 * @param {{reason: string, stage: string, detail?: string|null}} copy classify() output
 * @param {string} recovery One of RECOVERIES
 * @param {Record<string, unknown>} [context] failureContext() output
 * @returns {Record<string, string|number|boolean>}
 */
export function sessionErrorData(copy, recovery, context = {}) {
    const reason = REASONS.includes(copy?.reason) ? copy.reason : 'unknown';
    const data = { error_code: reason === 'context_lost' ? 'webgl_context_lost' : reason };
    if (STAGES.includes(copy?.stage)) {
        data.stage = copy.stage;
    }
    if (RECOVERIES.includes(recovery)) {
        data.recovery = recovery;
    }
    const detail = sanitizeDetail(copy?.detail);
    if (detail !== null) {
        data.detail = detail;
    }
    for (const key of ['orientation', 'fullscreen', 'visible', 'canvas_width', 'canvas_height']) {
        if (context && context[key] !== undefined) {
            data[key] = context[key];
        }
    }

    return data;
}

/**
 * Same-origin delivery. Resolves true when the server accepted it; never rejects.
 *
 * @param {object} payload buildFailurePayload() output
 * @returns {Promise<boolean>}
 */
export async function sendFailureBeacon(payload) {
    try {
        if (typeof fetch !== 'function') {
            return false;
        }
        const token = (globalThis.document?.cookie ?? '').split('; ').find((cookie) => cookie.startsWith('XSRF-TOKEN='));
        const response = await fetch(FAILURE_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                ...(token ? { 'X-XSRF-TOKEN': decodeURIComponent(token.slice(11)) } : {}),
            },
            body: JSON.stringify(payload),
        });

        return response?.ok === true;
    } catch {
        return false;
    }
}

/**
 * A reporter that sends each stage + reason + recovery once per page load.
 * The recovery is part of the key on purpose: "context_lost at driving" is
 * reported as rebuilt, then as blocked_wait, then as gave_up — that chain is
 * exactly what tells a one-off driver hiccup from a device that keeps failing.
 * A rebuild's timing report (context.rebuild_ms, step 7 W5.4) repeats the
 * loss report's three values after the armed start, so it gets its own
 * `:timed` key: sent once beside the loss report, and the cap counts it.
 *
 * @param {{send?: (payload: object) => Promise<boolean>, maxReports?: number}} [options]
 * @returns {{report: (report: object) => Promise<boolean>, reset: () => void, readonly sent: number}}
 */
export function createFailureBeacon({ send = sendFailureBeacon, maxReports = MAX_REPORTS_PER_LOAD } = {}) {
    const seen = new Set();

    return {
        async report(report) {
            try {
                const payload = buildFailurePayload(report);
                if (payload === null || seen.size >= maxReports) {
                    return false;
                }
                const key = `${payload.stage}:${payload.reason}:${payload.recovery}${payload.context?.rebuild_ms === undefined ? '' : ':timed'}`;
                if (seen.has(key)) {
                    return false;
                }
                seen.add(key);

                return (await send(payload)) === true;
            } catch {
                return false;
            }
        },
        reset() {
            seen.clear();
        },
        get sent() {
            return seen.size;
        },
    };
}

/**
 * The page-wide reporter: module state lives as long as the document, so
 * leaving the game page and coming back does not re-send the same failure.
 */
export const failureBeacon = createFailureBeacon();
