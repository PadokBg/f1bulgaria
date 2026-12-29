/**
 * What the player reads when the game cannot run, and why.
 *
 * classify() turns a failure (where it happened, what was thrown, what the
 * WebGL probe saw, which browser this is) into a reason code from a closed
 * list, a short Bulgarian explanation with next steps, and the buttons the
 * failure panel offers. It is pure: no DOM, no network, no clock unless the
 * caller leaves `now` out.
 *
 * Rules the copy keeps (scripts/game/failure-copy-selftest.mjs checks them):
 * - never shows a raw error message (three's "Error creating WebGL context."
 *   or Blink's statusMessage, which can include GPU and driver ids);
 * - never suggests Chrome to someone already in Chrome;
 * - never suggests Firefox for a shader failure: three.js#34311 fails there too,
 *   and never Chrome where the message itself says Chrome is affected;
 * - never suggests another browser on iOS, where every browser is WebKit;
 * - never blames Brave or its Shields for a lost context (brave-core does not
 *   support that; #57902 was an extension-name bug) — the Shields tip appears
 *   only when WebGL2 is missing altogether, and last;
 * - the domain-block message never offers location.reload(): only a reload
 *   the browser starts itself (↻, address bar) or two minutes lift the block;
 *   it says that the retry after the wait uses the lighter look.
 *
 * The vocabulary lists mirror App\Models\GameFailure; the beacon sends
 * nothing outside them.
 */

export const STAGES = Object.freeze(['load', 'probe', 'create', 'warmup', 'prestart', 'launch', 'driving', 'finished']);

export const REASONS = Object.freeze([
    'chunk_load_failed',
    'track_fetch_failed',
    'webgl2_unavailable',
    'webgl_blocked',
    'context_creation_failed',
    'context_lost',
    'shader_failed',
    'warmup_failed',
    'render_failed',
    'gl_error',
    'blank_frame',
    'frame_stall',
    'car_model_fallback',
    'unknown',
]);

export const RECOVERIES = Object.freeze(['none', 'reload_offered', 'auto_retry', 'safe_retry', 'rebuilt', 'blocked_wait', 'gave_up']);

export const GPU_FAMILIES = Object.freeze(['adreno', 'mali', 'powervr', 'apple', 'intel', 'nvidia', 'amd', 'software', 'masked', 'other', 'unknown']);

/** Buttons the panel knows how to render; Index.vue maps each to a handler. */
export const ACTIONS = Object.freeze(['retry', 'safe_retry', 'reload', 'close']);

/** Chrome lifts its per-domain WebGL block two minutes after the last loss. */
export const BLOCK_WAIT_MS = 120_000;

/** Short overlay texts for the automatic recoveries (Wave 3 and the rescue retry). */
export const RECOVERY_COPY = Object.freeze({
    rebuilding: 'Графиката се рестартира…',
    rebuilt: 'Графиката се рестартира — пускаме те от старта.',
    safeRetry: 'Графиката не тръгна — пробваме пак в облекчен вид, без сенки.',
    reloadHint: 'Сайтът току-що е обновен — презареди страницата.',
});

const DETAIL_PATTERN = /^[a-z0-9_:-]+$/;
const CHUNK_ERROR_PATTERN = /dynamically imported module|importing a module script failed|unable to preload css|failed to load module script|chunkloaderror|loading chunk \S+ failed/i;
const RUNNING_STAGES = new Set(['prestart', 'launch', 'driving', 'finished']);

const LABELS = Object.freeze({
    retry: 'Опитай пак',
    safe_retry: 'По-лека графика',
    reload: 'Презареди',
    close: 'Затвори',
});

const BROWSER_NAMES = Object.freeze({ chrome: 'Chrome', edge: 'Edge', brave: 'Brave', firefox: 'Firefox', safari: 'Safari' });
/** Chromium forks report as 'chrome' in telemetry; the copy still names them right. */
const FLAVOR_NAMES = Object.freeze({ samsung: 'Samsung Internet', opera: 'Opera', vivaldi: 'Vivaldi', yandex: 'Yandex' });

/**
 * An Error that carries a reason code from where the failure is known best
 * (the import, the track fetch, the warm-up). Its message is an English code
 * for the console only; classify() never shows it.
 *
 * @param {string} reason One of REASONS
 * @param {unknown} [cause]
 * @param {string|null} [detail] A short code, e.g. 'http_404'
 * @returns {Error & {reason: string, detail: string|null}}
 */
export function tagFailure(reason, cause = undefined, detail = null) {
    const error = new Error(`game failure: ${reason}`, cause === undefined ? undefined : { cause });
    error.reason = REASONS.includes(reason) ? reason : 'unknown';
    error.detail = sanitizeDetail(detail);

    return error;
}

/**
 * Reduces any value to the detail code the server accepts
 * (`max:64|regex:/^[a-z0-9_:-]+$/`), or null.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function sanitizeDetail(value) {
    if (value === null || value === undefined) {
        return null;
    }
    const code = String(value).toLowerCase().replace(/[^a-z0-9_:-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);

    return code !== '' && DETAIL_PATTERN.test(code) ? code : null;
}

/**
 * Vite's own "Load Error Handling" case: a deploy replaced the hashed chunks
 * the open page still points at, or the network dropped mid-import.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isChunkLoadError(error) {
    if (!error) {
        return false;
    }
    const text = `${error?.name ?? ''} ${error?.message ?? error}`;

    return CHUNK_ERROR_PATTERN.test(text);
}

/**
 * @typedef {object} FailureAction
 * @property {'retry'|'safe_retry'|'reload'|'close'} id  safe_retry = start again in the rescue look
 * @property {string} label
 * @property {boolean} primary
 * @property {number|null} waitUntil Epoch ms before which the button stays disabled
 */

/**
 * @typedef {object} FailureCopy
 * @property {string} reason   One of REASONS
 * @property {string} stage    One of STAGES
 * @property {string|null} detail  Short code, safe to send
 * @property {string} title
 * @property {string} message  The explanation (one or two sentences)
 * @property {string[]} steps  What to do, most useful first
 * @property {FailureAction[]} actions
 * @property {number|null} retryAt  Epoch ms (webgl_blocked only)
 */

/**
 * @param {string} stage   One of STAGES; anything else is treated as 'load'
 * @param {unknown} error  Whatever was thrown; an Error from tagFailure() or an
 *                         object with a `reason` wins over inference
 * @param {import('./webglProbe.js').WebGLProbe|null} [probe]
 * @param {import('./browserHints.js').BrowserHints|null} [hints]
 * @param {{now?: number, blockedSince?: number|null, safeGraphics?: boolean, repeatedBlock?: boolean}} [options]
 *        now/blockedSince in epoch ms (Date.now()); safeGraphics: the rescue look is already on;
 *        repeatedBlock: recoveryPolicy saw the block again after a wait (adds a browser restart)
 * @returns {FailureCopy}
 */
export function classify(stage, error, probe = null, hints = null, { now = Date.now(), blockedSince = null, safeGraphics = false, repeatedBlock = false } = {}) {
    const where = STAGES.includes(stage) ? stage : 'load';
    const reason = inferReason(where, error, probe);
    const platform = normaliseHints(hints);
    const copy = COPY[reason](platform, { stage: where, safeGraphics: safeGraphics === true, repeatedBlock: repeatedBlock === true, error });

    let retryAt = null;
    if (reason === 'webgl_blocked') {
        // A block that is already two minutes old and still there (Chrome's
        // all-sites block) counts from now: never a 0:00 on a useless button.
        const fresh = Number.isFinite(blockedSince) && blockedSince + BLOCK_WAIT_MS > now;
        retryAt = (fresh ? Math.min(blockedSince, now) : now) + BLOCK_WAIT_MS;
    }

    return {
        reason,
        stage: where,
        detail: sanitizeDetail(error?.detail) ?? derivedDetail(where, reason, probe),
        title: copy.title,
        message: copy.message,
        steps: copy.steps.filter(Boolean),
        actions: copy.actions.map((spec, index) => {
            const id = typeof spec === 'string' ? spec : spec.id;

            return {
                id,
                label: typeof spec === 'string' ? LABELS[id] : spec.label,
                primary: index === 0 && id !== 'close',
                waitUntil: reason === 'webgl_blocked' && id !== 'close' ? retryAt : null,
            };
        }),
        retryAt,
    };
}

/**
 * The explanation and steps as one plain string, for places without the panel.
 *
 * @param {FailureCopy} copy
 * @returns {string}
 */
export function failureText(copy) {
    return [copy?.message, ...(copy?.steps ?? [])].filter(Boolean).join(' ');
}

/**
 * Rows for the panel's „Технически подробности". Shown on the device only —
 * the renderer string and the user agent never leave the page; a player can
 * screenshot them for us.
 *
 * @param {FailureCopy} copy
 * @param {import('./webglProbe.js').WebGLProbe|null} probe
 * @param {import('./browserHints.js').BrowserHints|null} hints
 * @param {{userAgent?: string}} [extra]
 * @returns {Array<{label: string, value: string}>}
 */
export function technicalDetails(copy, probe, hints, { userAgent = globalThis.navigator?.userAgent ?? '' } = {}) {
    const yesNo = (value) => (value === true ? 'да' : value === false ? 'не' : 'неизвестно');

    return [
        { label: 'Код', value: copy?.reason ?? 'unknown' },
        { label: 'Етап', value: copy?.stage ?? 'load' },
        { label: 'Подробност', value: copy?.detail ?? '—' },
        { label: 'WebGL2', value: yesNo(probe ? probe.webgl2 : null) },
        { label: 'MAX_TEXTURE_IMAGE_UNITS', value: Number.isFinite(probe?.maxTextures) ? String(probe.maxTextures) : '—' },
        { label: 'Графичен процесор', value: probe?.renderer ?? '—' },
        { label: 'Brave', value: yesNo(hints ? hints.brave === true : null) },
        { label: 'Браузър', value: typeof userAgent === 'string' && userAgent !== '' ? userAgent.slice(0, 512) : '—' },
    ];
}

// ── Inference ────────────────────────────────────────────────────────────

function inferReason(stage, error, probe) {
    const explicit = typeof error === 'string' ? error : error?.reason;
    if (REASONS.includes(explicit)) {
        return explicit;
    }
    if (probe?.blocked === true || probe?.status === 'blocked') {
        return 'webgl_blocked';
    }
    if (isChunkLoadError(error)) {
        return 'chunk_load_failed';
    }
    if (stage === 'probe') {
        return probe && probe.webgl2 === false ? 'webgl2_unavailable' : 'unknown';
    }
    if (stage === 'create') {
        return probe && probe.webgl2 === false ? 'webgl2_unavailable' : 'context_creation_failed';
    }
    if (stage === 'warmup') {
        return 'warmup_failed';
    }
    if (RUNNING_STAGES.has(stage)) {
        return 'render_failed';
    }

    return 'unknown';
}

function derivedDetail(stage, reason, probe) {
    if ((stage === 'probe' || stage === 'create' || reason === 'webgl_blocked') && typeof probe?.status === 'string') {
        return sanitizeDetail(`probe:${probe.status}`);
    }

    return null;
}

function normaliseHints(hints) {
    const os = ['ios', 'android', 'windows', 'macos', 'linux', 'other'].includes(hints?.os) ? hints.os : 'other';
    const browser = ['safari', 'chrome', 'firefox', 'edge', 'brave', 'other'].includes(hints?.browser) ? hints.browser : 'other';
    const brave = browser === 'brave' || hints?.brave === true;

    return {
        os,
        browser: brave ? 'brave' : browser,
        brave,
        ios: os === 'ios',
        android: os === 'android',
        mobile: os === 'ios' || os === 'android',
        chromium: os !== 'ios' && (hints?.chromium === true || ['chrome', 'edge', 'brave'].includes(brave ? 'brave' : browser)),
        flavor: typeof hints?.flavor === 'string' ? hints.flavor : null,
    };
}

// ── Platform steps ───────────────────────────────────────────────────────

/** Where to find the renderer toggle. Only the three browsers whose page we know. */
function accelerationStep(p) {
    if (p.flavor === null && (p.browser === 'chrome' || p.browser === 'brave')) {
        const scheme = p.browser === 'brave' ? 'brave' : 'chrome';

        return `Отвори ${scheme}://settings/system, включи „Използване на графично ускорение, когато е възможно“ (Use graphics acceleration when available) и рестартирай браузъра.`;
    }
    if (p.flavor === null && p.browser === 'edge') {
        return 'Отвори edge://settings/system, включи графичното ускорение (Use graphics acceleration when available) и рестартирай Edge.';
    }
    if (p.chromium) {
        return 'В настройките на браузъра, раздел „Система“, включи графичното ускорение и рестартирай браузъра.';
    }
    if (p.browser === 'firefox') {
        return 'В Настройки → Общи → Производителност махни отметката от препоръчаните настройки, включи хардуерното ускорение и рестартирай Firefox.';
    }
    if (p.browser === 'safari') {
        return 'Обнови macOS — Safari получава 3D графиката от системата.';
    }

    return 'Обнови браузъра и драйвера на видеокартата.';
}

/** A second browser as a way out — never on iOS, never Chrome to Chrome. */
function otherBrowserStep(p) {
    if (p.ios || (p.browser === 'chrome' && p.flavor === null)) {
        return null;
    }
    if (p.android) {
        return 'Пробвай и в Chrome.';
    }

    return p.browser === 'edge' ? 'Пробвай и в Chrome.' : 'Пробвай и в Chrome или Edge.';
}

/** Brave on Android: the app-wide white screen (#59179) clears after a full restart. */
function braveRestartStep(p) {
    return p.android && p.brave ? 'Затвори Brave напълно от списъка с последни приложения и го отвори пак.' : null;
}

/** Chrome's all-sites block (more than two GPU resets) lifts only with a browser restart. */
function browserRestartStep(p) {
    if (p.mobile) {
        return `Ако и след това не тръгне, затвори ${p.ios ? 'браузъра' : browserName(p)} напълно от списъка с последни приложения и го отвори пак.`;
    }

    return `Ако и след това не тръгне, затвори ${browserName(p)} напълно (всички прозорци) и го отвори пак.`;
}

/** Only a reload the browser starts itself lifts the block, never location.reload(). */
function blockedWaitStep(p) {
    if (p.android) {
        return 'Изчакай 2 минути или презареди с бутона ↻ на самия браузър — на телефона често е в менюто ⋮.';
    }
    if (p.ios) {
        return 'Изчакай 2 минути или презареди с бутона ↻ в адресната лента.';
    }

    return 'Изчакай 2 минути или натисни бутона за презареждане на самия браузър (↻).';
}

function browserName(p) {
    return FLAVOR_NAMES[p.flavor] ?? BROWSER_NAMES[p.browser] ?? 'браузъра';
}

function deviceSteps(p) {
    if (p.android) {
        return [`Обнови ${browserName(p)} и системата, после рестартирай телефона.`, braveRestartStep(p)];
    }
    if (p.ios) {
        return ['Обнови iOS и рестартирай устройството.'];
    }

    return ['Затвори други тежки раздели и програми, обнови браузъра и драйвера на видеокартата.'];
}

function unavailableSteps(p) {
    if (p.android) {
        return [`Обнови ${browserName(p)} и рестартирай телефона.`, braveRestartStep(p), otherBrowserStep(p)];
    }
    if (p.ios) {
        return [
            'Обнови iOS и рестартирай устройството.',
            'Ако е включен Режимът на заключване (Lockdown Mode), той спира 3D графиката — добави padok.bg към изключенията му.',
        ];
    }
    const steps = [accelerationStep(p)];
    if (p.brave) {
        steps.push('Ако за padok.bg си включил строга защита срещу fingerprinting или „Агресивно“ блокиране, върни стандартните настройки.');
    }
    steps.push(otherBrowserStep(p));

    return steps;
}

function rescueFirst(safeGraphics) {
    return safeGraphics ? ['retry', 'close'] : ['safe_retry', 'retry', 'close'];
}

function retryThenRescue(safeGraphics) {
    return safeGraphics ? ['retry', 'close'] : ['retry', 'safe_retry', 'close'];
}

// ── Copy per reason ──────────────────────────────────────────────────────

const COPY = Object.freeze({
    chunk_load_failed: () => ({
        title: 'Играта не се зареди',
        message: RECOVERY_COPY.reloadHint,
        steps: ['Ако и след това не тръгне, провери връзката си.'],
        actions: ['reload', 'close'],
    }),

    track_fetch_failed: () => ({
        title: 'Пистата не се зареди',
        message: 'Данните за пистата не пристигнаха.',
        steps: ['Провери връзката и опитай пак.'],
        actions: ['retry', 'close'],
    }),

    webgl2_unavailable: (p) => ({
        title: '3D графиката е изключена',
        message: p.mobile
            ? 'Браузърът на това устройство не пуска 3D графика (WebGL2), а играта не може без нея.'
            : 'Браузърът не пуска 3D графика (WebGL2), а играта не може без нея.',
        steps: unavailableSteps(p),
        actions: ['retry', 'close'],
    }),

    context_creation_failed: (p, { safeGraphics }) => ({
        title: 'Графиката не стартира',
        message: 'Браузърът не успя да пусне 3D графиката на играта.',
        steps: p.mobile ? [...deviceSteps(p), otherBrowserStep(p)] : unavailableSteps(p),
        actions: retryThenRescue(safeGraphics),
    }),

    webgl_blocked: (p, { safeGraphics, repeatedBlock }) => ({
        title: '3D графиката е временно спряна',
        message: 'Браузърът временно спря 3D графиката за padok.bg след срив на графичния драйвер.',
        steps: [
            blockedWaitStep(p),
            safeGraphics ? null : 'Щом бутонът се отключи, играта тръгва с по-лека графика — без сенки.',
            repeatedBlock ? browserRestartStep(p) : braveRestartStep(p),
        ],
        // The retry after the wait starts in the rescue look: the driver just
        // crashed twice, and a lighter scene is the better second chance.
        actions: [{ id: 'safe_retry', label: LABELS.retry }, 'close'],
    }),

    context_lost: (p, { safeGraphics }) => ({
        title: 'Графиката прекъсна',
        message: 'Графиката на играта прекъсна — най-често заради претоварен графичен драйвер.',
        steps: [
            safeGraphics ? 'Опитай пак.' : 'Опитай пак; ако се повтаря, избери „По-лека графика“.',
            ...deviceSteps(p),
        ],
        actions: retryThenRescue(safeGraphics),
    }),

    shader_failed: (p, { safeGraphics }) => ({
        title: 'Графиката не тръгва',
        message: p.ios
            ? 'Графичният драйвер на това устройство отказва 3D графиката на играта.'
            : p.android
              ? 'Графичният драйвер на този телефон отказва 3D графика — засяга 3D сайтовете изобщо, в Chrome и във Firefox.'
              : 'Графичният драйвер на този компютър отказва 3D графиката на играта.',
        // No second browser on Android: the message just said they fail too.
        steps: p.android
            ? [`Обнови ${browserName(p)} и системата.`, braveRestartStep(p)]
            : deviceSteps(p),
        actions: rescueFirst(safeGraphics),
    }),

    warmup_failed: (p, { safeGraphics }) => ({
        title: 'Графиката не тръгна',
        message: 'Графиката не успя да се подготви на това устройство.',
        steps: deviceSteps(p),
        actions: rescueFirst(safeGraphics),
    }),

    render_failed: (p, { safeGraphics }) => ({
        title: 'Грешка в графиката',
        message: 'Играта спря заради грешка в графиката.',
        steps: deviceSteps(p),
        actions: retryThenRescue(safeGraphics),
    }),

    gl_error: (p, { safeGraphics }) => ({
        title: 'Графиката не се рисува',
        message: 'Графиката не се рисува правилно на това устройство.',
        steps: deviceSteps(p),
        actions: rescueFirst(safeGraphics),
    }),

    blank_frame: (p, { safeGraphics }) => ({
        title: 'Графиката не се рисува',
        message: 'Екранът на играта остана празен, въпреки че тя върви.',
        steps: deviceSteps(p),
        actions: rescueFirst(safeGraphics),
    }),

    frame_stall: (p, { safeGraphics }) => ({
        title: 'Играта замръзна',
        message: 'Кадрите спряха да се рисуват.',
        steps: ['Опитай пак.', ...deviceSteps(p)],
        actions: retryThenRescue(safeGraphics),
    }),

    // Never a panel: the procedural car drives instead and the game goes on
    // (Game.carModelFallback). Index.vue only sends it to the beacon, so a
    // lost or broken padok-car.glb shows up in the failures list.
    car_model_fallback: () => ({
        title: 'Болидът не се зареди',
        message: 'Болидът „Падок“ не се зареди, затова караш с резервния модел.',
        steps: ['Провери връзката и опитай пак.'],
        actions: ['retry', 'close'],
    }),

    unknown: (p, { error }) => {
        const detail = sanitizeDetail(error?.detail);
        if (detail === 'load_timeout') {
            return {
                title: 'Зареждането се проточи',
                message: 'Играта не успя да се зареди навреме.',
                steps: ['Провери връзката и опитай пак.'],
                actions: ['retry', 'close'],
            };
        }
        if (detail === 'import_eval') {
            // The chunk arrived but would not run (an old engine, a broken
            // extension): a reload serves the same file, an update may not.
            return {
                title: 'Играта не се зареди',
                message: 'Браузърът не успя да пусне кода на играта.',
                steps: [p.ios ? 'Обнови iOS и опитай пак.' : 'Обнови браузъра и опитай пак.'],
                actions: ['retry', 'close'],
            };
        }

        return {
            title: 'Нещо се обърка',
            message: 'Нещо се обърка при зареждането на играта.',
            steps: ['Опитай пак.'],
            actions: ['retry', 'close'],
        };
    },
});
