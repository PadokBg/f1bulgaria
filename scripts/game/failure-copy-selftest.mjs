/**
 * The game's failure path on the client: the copy (failureCopy.js), the
 * WebGL probe (webglProbe.js), the browser hints (browserHints.js), the
 * failure beacon (failureBeacon.js) and the panel (GameFailurePanel.vue,
 * rendered on the server renderer).
 *
 *   node scripts/game/failure-copy-selftest.mjs
 *
 * The copy rules are checked over every reason × browser × OS × Brave ×
 * rescue-look combination, so a new sentence cannot quietly suggest Chrome
 * to a Chrome user or leak a raw driver string.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    ACTIONS, BLOCK_WAIT_MS, GPU_FAMILIES, REASONS, RECOVERIES, RECOVERY_COPY, STAGES,
    classify, failureText, isChunkLoadError, sanitizeDetail, tagFailure, technicalDetails,
} from '../../resources/js/game/failureCopy.js';
import { BROWSERS, SYSTEMS, browserHintsSync, classifyUserAgent, detectBrave, detectBrowserHints } from '../../resources/js/game/browserHints.js';
import { probeWebGL, readRendererInfo, statusFromMessages, watchContextCreation, withCreationResult } from '../../resources/js/game/webglProbe.js';
import {
    MAX_REBUILD_MS, buildFailurePayload, createFailureBeacon, failureContext, gpuFamilyOf, sendFailureBeacon, sessionErrorData,
} from '../../resources/js/game/failureBeacon.js';
import { sessionDeviceContext } from '../../resources/js/game/sessionTracker.js';

// renderTier.js ships with the render-tier work; until it is in the tree the
// tier names cannot be compared, and nothing else here depends on it.
let RENDER_TIERS = null;
try {
    ({ RENDER_TIERS } = await import('../../resources/js/game/renderTier.js'));
} catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') {
        throw error;
    }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`✓ ${name}`);
}

const CYRILLIC = /\p{Script=Cyrillic}/u;
const NOW = 1_800_000_000_000;
const RAW = 'RAWSECRET Error creating WebGL context. GL_RENDERER = ANGLE (Imagination, PowerVR RAWGPU)';

const UA = {
    chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
    edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0',
    firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0',
    operaWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 OPR/118.0.0.0',
    safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
    chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
    chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36',
    samsungAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
    firefoxAndroid: 'Mozilla/5.0 (Android 17; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0',
    safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
    chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/153.0.0.0 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
};

/** Every platform the copy distinguishes, Brave included (Brave sends Chrome's UA). */
const PLATFORMS = [
    ['chrome windows', classifyUserAgent(UA.chromeWindows)],
    ['brave windows', classifyUserAgent(UA.chromeWindows, { brave: true })],
    ['edge windows', classifyUserAgent(UA.edgeWindows)],
    ['firefox windows', classifyUserAgent(UA.firefoxWindows)],
    ['opera windows', classifyUserAgent(UA.operaWindows)],
    ['safari macos', classifyUserAgent(UA.safariMac)],
    ['chrome linux', classifyUserAgent(UA.chromeLinux)],
    ['brave linux', classifyUserAgent(UA.chromeLinux, { brave: true })],
    ['chrome android', classifyUserAgent(UA.chromeAndroid)],
    ['brave android', classifyUserAgent(UA.chromeAndroid, { brave: true })],
    ['samsung android', classifyUserAgent(UA.samsungAndroid)],
    ['firefox android', classifyUserAgent(UA.firefoxAndroid)],
    ['safari iphone', classifyUserAgent(UA.safariIphone)],
    ['chrome iphone', classifyUserAgent(UA.chromeIphone)],
    ['brave iphone', classifyUserAgent(UA.safariIphone, { brave: true })],
    ['ipad', classifyUserAgent(UA.ipad, { maxTouchPoints: 5 })],
    ['no hints', null],
];

const okProbe = { api: true, webgl2: true, blocked: false, status: 'ok', maxTextures: 16, renderer: 'ANGLE (Intel, RAWGPU)', vendor: 'Google Inc.', messages: [] };

// ── Copy ────────────────────────────────────────────────────────────────

await check('the vocabulary mirrors the server lists and renderTier names', () => {
    assert.deepEqual([...STAGES], ['load', 'probe', 'create', 'warmup', 'prestart', 'launch', 'driving', 'finished']);
    assert.equal(REASONS.length, 14);
    assert.deepEqual([...RECOVERIES], ['none', 'reload_offered', 'auto_retry', 'safe_retry', 'rebuilt', 'blocked_wait', 'gave_up']);
    assert.deepEqual([...GPU_FAMILIES], ['adreno', 'mali', 'powervr', 'apple', 'intel', 'nvidia', 'amd', 'software', 'masked', 'other', 'unknown']);
    const beaconSource = readFileSync(join(root, 'resources/js/game/failureBeacon.js'), 'utf8');
    const tiers = beaconSource.match(/const RENDER_TIERS = \[([^\]]+)\]/)[1].match(/'([a-z]+)'/g).map((name) => name.slice(1, -1));
    if (RENDER_TIERS) {
        assert.deepEqual(tiers, Object.values(RENDER_TIERS));
    } else {
        console.log('  (renderTier.js is not in the tree: tier names not compared)');
    }
    assert.deepEqual([...BROWSERS], ['safari', 'chrome', 'firefox', 'edge', 'brave', 'other']);
    assert.deepEqual([...SYSTEMS], ['ios', 'android', 'windows', 'macos', 'linux', 'other']);
});

await check('the vocabulary and the context keys match the server (GameFailure, StoreGameFailureRequest)', () => {
    const model = readFileSync(join(root, 'app/Models/GameFailure.php'), 'utf8');
    const phpList = (name) => {
        const body = model.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))?.[1];
        assert.ok(body, `GameFailure::${name}`);
        return [...body.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]);
    };
    assert.deepEqual(phpList('STAGES'), [...STAGES]);
    assert.deepEqual(phpList('REASONS'), [...REASONS]);
    assert.deepEqual(phpList('RECOVERIES'), [...RECOVERIES]);
    assert.deepEqual(phpList('GPU_FAMILIES'), [...GPU_FAMILIES]);

    const request = readFileSync(join(root, 'app/Http/Requests/StoreGameFailureRequest.php'), 'utf8');
    const allowed = request.match(/'context' => \[[^\]]*'array:([a-z0-9_,]+)'/)?.[1]?.split(',');
    assert.ok(allowed, 'context allow-list');
    const everything = failureContext({
        device: { viewport_width: 1, viewport_height: 1, pixel_ratio: 1, browser: 'chrome', os: 'windows' },
        probe: okProbe, graphics: 'auto', renderTier: 'high', lowPower: false,
        orientation: 'landscape', fullscreen: false, visible: true, canvas: { width: 1, height: 1 }, rebuildMs: 1,
    });
    assert.deepEqual(Object.keys(everything).sort(), [...allowed].sort(), 'the client fills exactly the keys the server accepts');
});

await check('rebuild_ms (W5.4): clamped to the server’s 0..MAX_REBUILD_MS and rounded, left out when not a finite number', () => {
    const request = readFileSync(join(root, 'app/Http/Requests/StoreGameFailureRequest.php'), 'utf8');
    const bound = request.match(/'context\.rebuild_ms' => \[[^\]]*'between:0,(\d+)'/)?.[1];
    assert.ok(bound, 'StoreGameFailureRequest’s context.rebuild_ms rule');
    assert.equal(MAX_REBUILD_MS, Number(bound), 'a value past the server’s bound would turn the whole report into a 422');

    const rebuild = (rebuildMs) => failureContext({ rebuildMs }).rebuild_ms;
    assert.equal(rebuild(3_480.4), 3_480);
    assert.equal(rebuild(3_480.5), 3_481);
    assert.equal(rebuild(0), 0);
    assert.equal(rebuild(-12), 0);
    assert.equal(rebuild(MAX_REBUILD_MS), MAX_REBUILD_MS);
    assert.equal(rebuild(10 * 60_000), MAX_REBUILD_MS, 'clamped, not dropped: the row still says the rebuild was slow');
    for (const junk of [undefined, null, NaN, Infinity, -Infinity, '3480', true]) {
        assert.equal('rebuild_ms' in failureContext({ rebuildMs: junk }), false, String(junk));
    }
    assert.deepEqual(failureContext({ rebuildMs: 1 }), { rebuild_ms: 1 });
});

await check('every reason × platform × rescue look: Bulgarian, no raw text, only known buttons, one primary, always closable', () => {
    let combinations = 0;
    for (const reason of REASONS) {
        for (const [name, hints] of PLATFORMS) {
            for (const safeGraphics of [false, true]) {
                for (const stage of ['load', 'create', 'driving']) {
                    const cause = new Error(RAW);
                    const error = tagFailure(reason, cause, reason === 'unknown' ? 'load_timeout' : null);
                    const copy = classify(stage, error, { ...okProbe, messages: [RAW] }, hints, { now: NOW, safeGraphics });
                    const text = failureText(copy);
                    const where = `${reason} / ${name} / safe=${safeGraphics} / ${stage}`;
                    combinations++;

                    assert.equal(copy.reason, reason, where);
                    assert.equal(copy.stage, stage, where);
                    assert.ok(copy.title && CYRILLIC.test(copy.title), `${where}: title`);
                    assert.ok(copy.message && CYRILLIC.test(copy.message), `${where}: message`);
                    for (const step of copy.steps) {
                        assert.ok(typeof step === 'string' && CYRILLIC.test(step), `${where}: step ${step}`);
                    }
                    assert.doesNotMatch(text, /RAWSECRET|RAWGPU|Error creating|GL_RENDERER|undefined|null|NaN/, where);
                    assert.ok(copy.actions.length >= 2, where);
                    assert.ok(copy.actions.every((action) => ACTIONS.includes(action.id) && CYRILLIC.test(action.label)), where);
                    assert.equal(new Set(copy.actions.map((action) => action.id)).size, copy.actions.length, `${where}: duplicate button`);
                    assert.ok(copy.actions.filter((action) => action.primary).length === 1, `${where}: one primary`);
                    assert.equal(copy.actions.at(-1).id, 'close', `${where}: close last`);
                    assert.ok(copy.detail === null || /^[a-z0-9_:-]{1,64}$/.test(copy.detail), `${where}: detail ${copy.detail}`);
                    if (safeGraphics && reason !== 'webgl_blocked') {
                        assert.ok(!copy.actions.some((action) => action.id === 'safe_retry'), `${where}: rescue look already on`);
                    }
                    if (reason !== 'chunk_load_failed') {
                        assert.ok(!copy.actions.some((action) => action.id === 'reload'), `${where}: reload only for a stale chunk`);
                    }
                }
            }
        }
    }
    assert.equal(combinations, REASONS.length * PLATFORMS.length * 2 * 3);
});

await check('Chrome is never suggested in Chrome or where the message says Chrome fails too, Firefox never for a shader failure, no second browser on iOS', () => {
    const suggests = (text, browser) => new RegExp(`(пробвай|опитай)[^.]*\\b${browser}\\b`, 'i').test(text);
    for (const reason of REASONS) {
        for (const [name, hints] of PLATFORMS) {
            for (const [safeGraphics, repeatedBlock] of [[false, false], [true, false], [false, true], [true, true]]) {
                const copy = classify('driving', tagFailure(reason), okProbe, hints, { now: NOW, safeGraphics, repeatedBlock });
                const text = failureText(copy);
                if (hints?.browser === 'chrome' && hints.flavor === null) {
                    assert.equal(suggests(text, 'Chrome'), false, `${reason} / ${name}: ${text}`);
                }
                if (/в Chrome/.test(copy.message)) {
                    assert.equal(suggests(text, 'Chrome'), false, `${reason} / ${name}: the message says Chrome fails too: ${text}`);
                }
                if (reason === 'shader_failed') {
                    assert.equal(suggests(text, 'Firefox'), false, `${reason} / ${name}: ${text}`);
                }
                if (hints?.os === 'ios') {
                    assert.doesNotMatch(text, /Chrome|Firefox|Edge|Brave|Opera|Safari/, `${reason} / ${name}: ${text}`);
                }
            }
        }
    }
});

await check('Brave tips: full restart only on Brave for Android, Shields settings only when WebGL2 is missing, never for a lost context', () => {
    for (const reason of REASONS) {
        for (const [name, hints] of PLATFORMS) {
            const text = failureText(classify('driving', tagFailure(reason), okProbe, hints, { now: NOW }));
            const restart = /Затвори Brave напълно/.test(text);
            const shields = /fingerprinting|„Агресивно“/.test(text);
            if (restart) {
                assert.ok(hints?.brave && hints.os === 'android', `${reason} / ${name}`);
            }
            if (shields) {
                assert.ok(hints?.brave && !hints.mobile, `${reason} / ${name}`);
                assert.ok(['webgl2_unavailable', 'context_creation_failed'].includes(reason), `${reason} / ${name}`);
            }
            assert.doesNotMatch(text, /щитов|Shields/i, `${reason} / ${name}: no Shields blame`);
        }
    }
    const braveAndroid = failureText(classify('driving', tagFailure('webgl2_unavailable'), null, classifyUserAgent(UA.chromeAndroid, { brave: true })));
    assert.match(braveAndroid, /Затвори Brave напълно/);
    assert.match(braveAndroid, /Пробвай и в Chrome/);
    const braveDesktop = classify('probe', null, { ...okProbe, webgl2: false, status: 'create_failed' }, classifyUserAgent(UA.chromeWindows, { brave: true }));
    assert.equal(braveDesktop.reason, 'webgl2_unavailable');
    assert.match(braveDesktop.steps.at(0), /brave:\/\/settings\/system/, 'the acceleration switch comes first');
    assert.match(failureText(braveDesktop), /fingerprinting/);
    assert.ok(braveDesktop.steps.findIndex((step) => /fingerprinting/.test(step)) > 0, 'Shields come after the acceleration switch');
});

await check('desktop Chromium: the right settings page and Chromium’s own label; Android: update and restart', () => {
    const unavailable = (hints) => failureText(classify('probe', null, { ...okProbe, webgl2: false, status: 'create_failed' }, hints));
    const chrome = unavailable(classifyUserAgent(UA.chromeWindows));
    assert.match(chrome, /chrome:\/\/settings\/system/);
    assert.match(chrome, /„Използване на графично ускорение, когато е възможно“/);
    assert.match(chrome, /Use graphics acceleration when available/);
    assert.match(chrome, /рестартирай браузъра/);
    assert.match(unavailable(classifyUserAgent(UA.edgeWindows)), /edge:\/\/settings\/system/);
    assert.match(unavailable(classifyUserAgent(UA.chromeLinux, { brave: true })), /brave:\/\/settings\/system/);
    const opera = unavailable(classifyUserAgent(UA.operaWindows));
    assert.doesNotMatch(opera, /chrome:\/\//, 'no chrome:// page for a fork');
    assert.match(opera, /раздел „Система“/);
    assert.match(unavailable(classifyUserAgent(UA.firefoxWindows)), /Производителност/);

    const android = unavailable(classifyUserAgent(UA.chromeAndroid));
    assert.match(android, /Обнови Chrome/);
    assert.match(android, /рестартирай телефона/);
    assert.doesNotMatch(android, /settings\/system/);
    const samsung = unavailable(classifyUserAgent(UA.samsungAndroid));
    assert.match(samsung, /Обнови Samsung Internet/);
    assert.match(samsung, /Пробвай и в Chrome/);
    assert.match(unavailable(classifyUserAgent(UA.firefoxAndroid)), /Обнови Firefox.*Пробвай и в Chrome/);
    assert.match(unavailable(classifyUserAgent(UA.safariIphone)), /Lockdown Mode/);
});

await check('webgl_blocked: a two-minute countdown on the retry, no page reload, the browser’s own ↻', () => {
    const hints = classifyUserAgent(UA.chromeAndroid);
    const fresh = classify('create', null, { ...okProbe, webgl2: false, blocked: true, status: 'blocked' }, hints, { now: NOW });
    assert.equal(fresh.reason, 'webgl_blocked');
    assert.equal(fresh.retryAt, NOW + BLOCK_WAIT_MS);
    assert.deepEqual(fresh.actions.map((action) => action.id), ['safe_retry', 'close']);
    assert.equal(fresh.actions[0].label, 'Опитай пак');
    assert.equal(fresh.actions[0].waitUntil, NOW + BLOCK_WAIT_MS);
    assert.equal(fresh.actions[1].waitUntil, null, 'closing is never locked');
    assert.match(failureText(fresh), /2 минути/);
    assert.match(failureText(fresh), /↻/);
    assert.match(failureText(fresh), /padok\.bg/);
    assert.equal(fresh.detail, 'probe:blocked');

    const since = classify('driving', tagFailure('webgl_blocked'), null, classifyUserAgent(UA.chromeWindows), { now: NOW, blockedSince: NOW - 30_000 });
    assert.equal(since.retryAt, NOW + 90_000, 'counts from the loss, not from the panel');
    const future = classify('driving', tagFailure('webgl_blocked'), null, null, { now: NOW, blockedSince: NOW + 999_999 });
    assert.equal(future.retryAt, NOW + BLOCK_WAIT_MS, 'a clock skew cannot lock the button longer');
    const stale = classify('create', tagFailure('webgl_blocked'), null, null, { now: NOW, blockedSince: NOW - BLOCK_WAIT_MS - 1 });
    assert.equal(stale.retryAt, NOW + BLOCK_WAIT_MS, 'still blocked after the wait: count again from now, never 0:00');
    assert.match(failureText(classify('create', tagFailure('webgl_blocked'), null, classifyUserAgent(UA.chromeWindows))), /бутона за презареждане на самия браузър/);

    // The retry after the wait switches to the lighter look, and says so.
    assert.match(failureText(fresh), /по-лека графика/);
    assert.doesNotMatch(failureText(classify('create', tagFailure('webgl_blocked'), null, hints, { now: NOW, safeGraphics: true })), /по-лека графика/);

    // Blocked again after a wait (Chrome's all-sites block): restart the browser.
    const again = failureText(classify('create', tagFailure('webgl_blocked'), null, classifyUserAgent(UA.chromeWindows), { now: NOW, repeatedBlock: true }));
    assert.match(again, /затвори Chrome напълно \(всички прозорци\)/);
    assert.doesNotMatch(failureText(fresh), /затвори Chrome напълно/, 'the restart advice only once the block came back');
    const againBrave = failureText(classify('create', tagFailure('webgl_blocked'), null, classifyUserAgent(UA.chromeAndroid, { brave: true }), { now: NOW, repeatedBlock: true }));
    assert.equal((againBrave.match(/напълно/g) ?? []).length, 1, 'one restart step, not Brave’s and the generic one');

    // iOS: no ⋮ menu and no browser names; no reload action anywhere.
    for (const [name, platform] of PLATFORMS) {
        for (const [safeGraphics, repeatedBlock] of [[false, false], [true, true]]) {
            const copy = classify('driving', tagFailure('webgl_blocked'), null, platform, { now: NOW, safeGraphics, repeatedBlock });
            const text = failureText(copy);
            assert.ok(copy.steps.every((step) => CYRILLIC.test(step)), `${name}: ${text}`);
            assert.ok(!copy.actions.some((action) => action.id === 'reload'), name);
            if (platform?.os === 'ios') {
                assert.doesNotMatch(text, /⋮|Chrome|Firefox|Edge|Brave|Opera|Safari/, `${name}: ${text}`);
                assert.match(text, /адресната лента/, name);
            }
        }
    }
});

await check('inference: stale chunks, probe results, creation, warm-up and running failures', () => {
    const chunkErrors = [
        new TypeError('Failed to fetch dynamically imported module: https://padok.bg/build/assets/Game-abc123.js'),
        new TypeError('error loading dynamically imported module: https://padok.bg/build/assets/Game-abc123.js'),
        new TypeError('Importing a module script failed.'),
        new Error('Unable to preload CSS for /build/assets/Game-abc123.css'),
    ];
    for (const error of chunkErrors) {
        assert.equal(isChunkLoadError(error), true, error.message);
        const copy = classify('load', error, null, null);
        assert.equal(copy.reason, 'chunk_load_failed');
        assert.equal(copy.actions[0].id, 'reload');
        assert.equal(copy.message, RECOVERY_COPY.reloadHint);
    }
    assert.equal(isChunkLoadError(new Error('Данните за пистата не се заредиха (404).')), false);
    assert.equal(isChunkLoadError(null), false);

    assert.equal(classify('probe', null, { ...okProbe, api: false, webgl2: false, status: 'no_api' }).reason, 'webgl2_unavailable');
    assert.equal(classify('probe', null, { ...okProbe, webgl2: false, status: 'disabled' }).detail, 'probe:disabled');
    assert.equal(classify('create', new Error('Error creating WebGL context.'), okProbe).reason, 'context_creation_failed');
    assert.equal(classify('create', new Error('Error creating WebGL context.'), { ...okProbe, webgl2: false, status: 'create_failed' }).reason, 'webgl2_unavailable');
    assert.equal(classify('warmup', new Error('compile'), okProbe).reason, 'warmup_failed');
    assert.equal(classify('driving', new Error('boom'), okProbe).reason, 'render_failed');
    assert.equal(classify('load', new Error('boom')).reason, 'unknown');
    assert.equal(classify('nonsense', new Error('boom')).stage, 'load');
    assert.equal(classify('driving', { reason: 'context_lost' }).reason, 'context_lost');
    assert.equal(classify('driving', 'shader_failed').reason, 'shader_failed');

    const timeout = classify('load', tagFailure('unknown', undefined, 'load_timeout'));
    assert.equal(timeout.detail, 'load_timeout');
    assert.equal(timeout.title, 'Зареждането се проточи');
    const track = classify('load', tagFailure('track_fetch_failed', undefined, 'http_404'));
    assert.equal(track.detail, 'http_404');
    assert.deepEqual(track.actions.map((action) => action.id), ['retry', 'close']);

    const shader = classify('driving', tagFailure('shader_failed'), okProbe, classifyUserAgent(UA.chromeAndroid));
    assert.equal(shader.actions[0].id, 'safe_retry', 'the rescue look first when it is not on yet');
    assert.match(shader.message, /в Chrome и във Firefox/);
    const braveShader = failureText(classify('driving', tagFailure('shader_failed'), okProbe, classifyUserAgent(UA.chromeAndroid, { brave: true })));
    assert.match(braveShader, /Затвори Brave напълно/);
    assert.doesNotMatch(braveShader, /Пробвай/, 'Brave on the Pixel is not sent to Chrome, which the message says fails too');

    const importEval = classify('load', tagFailure('unknown', new TypeError('x is not a function'), 'import_eval'), null, classifyUserAgent(UA.chromeWindows));
    assert.equal(importEval.title, 'Играта не се зареди');
    assert.match(importEval.steps[0], /Обнови браузъра/);
    assert.deepEqual(importEval.actions.map((action) => action.id), ['retry', 'close'], 'no reload: it would serve the same file');
    assert.match(classify('load', tagFailure('unknown', undefined, 'import_eval'), null, classifyUserAgent(UA.safariIphone)).steps[0], /Обнови iOS/);
    assert.equal(classify('driving', tagFailure('render_failed'), okProbe, null).title, 'Грешка в графиката', 'not the eyebrow again');
    assert.equal(classify('driving', tagFailure('shader_failed'), okProbe, null, { safeGraphics: true }).actions[0].id, 'retry');
});

await check('tagFailure and sanitizeDetail keep codes short and safe', () => {
    const tagged = tagFailure('nonsense', new Error('x'), 'HTTP 404 / Not Found!');
    assert.equal(tagged.reason, 'unknown');
    assert.equal(tagged.detail, 'http_404_not_found');
    assert.equal(tagged.cause.message, 'x');
    assert.equal(sanitizeDetail('probe:blocked'), 'probe:blocked');
    assert.equal(sanitizeDetail('Ä'.repeat(10)), null);
    assert.equal(sanitizeDetail('a'.repeat(200)).length, 64);
    assert.equal(sanitizeDetail(null), null);
    assert.equal(sanitizeDetail(''), null);
});

await check('technical details stay descriptive and local: UA and renderer only in the rows', () => {
    const copy = classify('create', null, { ...okProbe, webgl2: false, status: 'blocked', blocked: true });
    const rows = technicalDetails(copy, { ...okProbe, webgl2: false }, classifyUserAgent(UA.chromeAndroid, { brave: true }), { userAgent: UA.chromeAndroid });
    const map = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    assert.equal(map['Код'], 'webgl_blocked');
    assert.equal(map['Етап'], 'create');
    assert.equal(map.WebGL2, 'не');
    assert.equal(map.MAX_TEXTURE_IMAGE_UNITS, '16');
    assert.equal(map['Графичен процесор'], okProbe.renderer);
    assert.equal(map.Brave, 'да');
    assert.equal(map['Браузър'], UA.chromeAndroid);
    assert.ok(rows.every((row) => typeof row.value === 'string' && row.value !== ''));
    const empty = Object.fromEntries(technicalDetails(copy, null, null, { userAgent: '' }).map((row) => [row.label, row.value]));
    assert.equal(empty.WebGL2, 'неизвестно');
    assert.equal(empty['Браузър'], '—');
});

// ── Browser hints ───────────────────────────────────────────────────────

await check('browser hints: the session buckets, Brave by API only, iOS never Chromium', () => {
    const table = [
        [UA.chromeWindows, {}, 'chrome', 'windows', true, false],
        [UA.edgeWindows, {}, 'edge', 'windows', true, false],
        [UA.firefoxWindows, {}, 'firefox', 'windows', false, false],
        [UA.safariMac, {}, 'safari', 'macos', false, false],
        [UA.chromeAndroid, {}, 'chrome', 'android', true, true],
        [UA.chromeAndroid, { brave: true }, 'brave', 'android', true, true],
        [UA.chromeIphone, {}, 'chrome', 'ios', false, true],
        [UA.ipad, { maxTouchPoints: 5 }, 'safari', 'ios', false, true],
        [UA.safariMac, { maxTouchPoints: 0 }, 'safari', 'macos', false, false],
        [UA.chromeLinux, { platform: 'Chrome OS' }, 'chrome', 'linux', true, false],
        [UA.chromeAndroid, { platform: 'Android' }, 'chrome', 'android', true, true],
        ['', {}, 'other', 'other', false, false],
    ];
    for (const [ua, extra, browser, os, chromium, mobile] of table) {
        const hints = classifyUserAgent(ua, extra);
        assert.equal(hints.browser, browser, ua);
        assert.equal(hints.os, os, ua);
        assert.equal(hints.chromium, chromium, ua);
        assert.equal(hints.mobile, mobile, ua);
        assert.equal(hints.brave, browser === 'brave', ua);
    }
    assert.equal(classifyUserAgent(UA.operaWindows).flavor, 'opera');
    assert.equal(classifyUserAgent(UA.samsungAndroid).flavor, 'samsung');
    assert.equal(classifyUserAgent(UA.safariIphone, { brave: true }).chromium, false);
});

await check('browser hints agree with sessionDeviceContext for the same device', () => {
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    try {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 } });
        for (const [ua, touch] of Object.values(UA).map((value) => [value, value === UA.ipad ? 5 : 0])) {
            const nav = { userAgent: ua, maxTouchPoints: touch };
            Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav });
            const session = sessionDeviceContext();
            const hints = browserHintsSync(nav);
            assert.equal(hints.browser, session.browser, ua);
            assert.equal(hints.os, session.os, ua);
            assert.equal(sessionDeviceContext({ brave: true }).browser, 'brave');
        }
    } finally {
        if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
        else delete globalThis.navigator;
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete globalThis.window;
    }
});

await check('Brave detection is bounded, never throws, and needs the API to say yes', async () => {
    assert.equal(await detectBrave({ brave: { isBrave: async () => true } }), true);
    assert.equal(await detectBrave({ brave: { isBrave: async () => false } }), false);
    assert.equal(await detectBrave({ brave: { isBrave: () => { throw new Error('hidden'); } } }), false);
    assert.equal(await detectBrave({ brave: { isBrave: () => Promise.reject(new Error('no')) } }), false);
    assert.equal(await detectBrave({}), false);
    assert.equal(await detectBrave(undefined), false);
    const started = Date.now();
    assert.equal(await detectBrave({ brave: { isBrave: () => new Promise(() => {}) } }, 50), false);
    assert.ok(Date.now() - started < 1_000);
    const hints = await detectBrowserHints({ userAgent: UA.chromeAndroid, maxTouchPoints: 5, brave: { isBrave: async () => true } });
    assert.equal(hints.browser, 'brave');
    assert.equal(hints.os, 'android');
    assert.equal((await detectBrowserHints({ userAgent: UA.chromeAndroid })).browser, 'chrome');
});

// ── WebGL probe ─────────────────────────────────────────────────────────

const GL = { MAX_TEXTURE_IMAGE_UNITS: 0x8872, RENDERER: 0x1F01, VENDOR: 0x1F00 };
function fakeGl({ renderer = 'WebKit WebGL', unmasked = 'ANGLE (Imagination Technologies, PowerVR D-Series DXT-48-1536, OpenGL ES 3.2)', maxTextures = 13, lost = false } = {}) {
    const calls = { extensions: [], lost: 0 };
    const debug = { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
    const gl = {
        ...GL,
        calls,
        isContextLost: () => lost,
        getParameter: (name) => ({ [GL.MAX_TEXTURE_IMAGE_UNITS]: maxTextures, [GL.RENDERER]: renderer, [GL.VENDOR]: 'WebKit', 0x9246: unmasked, 0x9245: 'Google Inc. (Imagination Technologies)' })[name],
        getExtension: (name) => {
            calls.extensions.push(name);
            if (name === 'WEBGL_debug_renderer_info') return debug;
            if (name === 'WEBGL_lose_context') return { loseContext: () => { calls.lost++; } };
            return null;
        },
    };
    return gl;
}
function fakeDocument({ gl = null, messages = [], throws = false } = {}) {
    const canvases = [];
    return {
        canvases,
        createElement: (tag) => {
            assert.equal(tag, 'canvas');
            const listeners = new Map();
            const canvas = {
                width: 300, height: 150, listeners,
                addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
                removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn)),
                getContext: (type) => {
                    assert.equal(type, 'webgl2');
                    if (throws) throw new Error('boom');
                    for (const statusMessage of messages) {
                        for (const fn of listeners.get('webglcontextcreationerror') ?? []) fn({ statusMessage });
                    }
                    return gl;
                },
            };
            canvases.push(canvas);
            return canvas;
        },
    };
}
const withApi = { WebGL2RenderingContext: function WebGL2RenderingContext() {} };

await check('probe: reads the limit and the unmasked renderer, then releases the throwaway context', () => {
    const gl = fakeGl();
    const doc = fakeDocument({ gl });
    const probe = probeWebGL({ document: doc, global: withApi });
    assert.equal(probe.webgl2, true);
    assert.equal(probe.status, 'ok');
    assert.equal(probe.maxTextures, 13);
    assert.match(probe.renderer, /PowerVR/);
    assert.equal(gl.calls.lost, 1, 'loseContext() releases it at once');
    assert.equal(doc.canvases[0].width, 0);
    assert.equal(doc.canvases[0].listeners.get('webglcontextcreationerror').length, 0, 'listener detached');
    assert.equal(gpuFamilyOf(probe.renderer, probe.vendor), 'powervr');

    // Firefox: RENDERER is already the (sanitised) GPU; the deprecated debug extension is not touched.
    const firefoxGl = fakeGl({ renderer: 'Adreno (TM) 740' });
    const firefox = readRendererInfo(firefoxGl);
    assert.equal(firefox.renderer, 'Adreno (TM) 740');
    assert.ok(!firefoxGl.calls.extensions.includes('WEBGL_debug_renderer_info'));
    assert.deepEqual(readRendererInfo(fakeGl({ lost: true })), { renderer: null, vendor: null, maxTextures: null });
    assert.deepEqual(readRendererInfo(null), { renderer: null, vendor: null, maxTextures: null });
});

await check('probe: blocked, disabled, missing API and a throwing getContext all come back as codes', () => {
    const blocked = probeWebGL({
        document: fakeDocument({ messages: ['Could not create a WebGL context, VENDOR = 0x1010, DEVICE = 0x3000.', 'Web page caused context loss and was blocked'] }),
        global: withApi,
    });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.webgl2, false);
    assert.equal(blocked.messages.length, 2, 'raw messages kept for the local details only');
    assert.equal(classify('probe', null, blocked).reason, 'webgl_blocked');

    const disabled = probeWebGL({ document: fakeDocument({ messages: ['disabled by enterprise policy or commandline switch'] }), global: withApi });
    assert.equal(disabled.status, 'disabled');
    assert.equal(classify('probe', null, disabled).reason, 'webgl2_unavailable');

    const failed = probeWebGL({ document: fakeDocument({ messages: [] }), global: withApi });
    assert.equal(failed.status, 'create_failed');

    const noApi = probeWebGL({ document: fakeDocument(), global: {} });
    assert.equal(noApi.status, 'no_api');
    assert.equal(noApi.api, false);

    const throwing = probeWebGL({ document: fakeDocument({ throws: true }), global: withApi });
    assert.equal(throwing.status, 'probe_error');
    assert.equal(throwing.webgl2, false);
    assert.doesNotThrow(() => probeWebGL({ document: null, global: withApi }));

    assert.equal(statusFromMessages(['Web page caused context loss and was blocked']), 'blocked');
    assert.equal(statusFromMessages(['Web page was not allowed to create a WebGL context.']), 'disabled');
    assert.equal(statusFromMessages([]), 'create_failed');
    assert.equal(statusFromMessages(null), 'create_failed');
});

await check('the game canvas watcher overrides the throwaway probe when creation fails there', () => {
    const doc = fakeDocument({ messages: ['Web page caused context loss and was blocked'] });
    const canvas = doc.createElement('canvas');
    const watcher = watchContextCreation(canvas);
    assert.equal(watcher.status(), 'none');
    assert.equal(withCreationResult(okProbe, watcher), okProbe);
    canvas.getContext('webgl2');
    assert.equal(watcher.status(), 'blocked');
    const merged = withCreationResult(okProbe, watcher);
    assert.equal(merged.blocked, true);
    assert.equal(classify('create', new Error('Error creating WebGL context.'), merged).reason, 'webgl_blocked');
    watcher.stop();
    assert.equal(canvas.listeners.get('webglcontextcreationerror').length, 0);
    assert.doesNotThrow(() => watchContextCreation(null).stop());
    assert.equal(withCreationResult(null, watcher).status, 'blocked');
});

// ── Beacon ──────────────────────────────────────────────────────────────

await check('GPU family: vendors, Pixel 10 PowerVR, masked placeholders, software, unknown', () => {
    const table = [
        ['Adreno (TM) 740', 'adreno'],
        ['ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)', 'adreno'],
        ['Mali-G715', 'mali'],
        ['ANGLE (ARM, Mali-G78 MP20, OpenGL ES 3.2)', 'mali'],
        ['PowerVR D-Series DXT-48-1536', 'powervr'],
        ['ANGLE (Imagination Technologies, PowerVR B-Series BXM-8-256, OpenGL ES 3.2)', 'powervr'],
        ['Apple GPU', 'apple'],
        ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'apple'],
        ['ANGLE (Intel, ANGLE Metal Renderer: Intel(R) Iris(TM) Plus Graphics, Unspecified Version)', 'intel'],
        ['ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'intel'],
        ['ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'nvidia'],
        ['ANGLE (AMD, AMD Radeon RX 9060 XT (radeonsi, gfx1200, LLVM 19.1.7, DRM 3.61), OpenGL 4.6)', 'amd'],
        ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'software'],
        ['Microsoft Basic Render Driver', 'software'],
        ['llvmpipe (LLVM 15.0.7, 256 bits)', 'software'],
        ['Brave', 'masked'],
        ['Mozilla', 'masked'],
        ['WebKit WebGL', 'masked'],
        ['Samsung Xclipse 940', 'other'],
        ['', 'unknown'],
        [null, 'unknown'],
    ];
    for (const [renderer, family] of table) {
        assert.equal(gpuFamilyOf(renderer), family, String(renderer));
        assert.ok(GPU_FAMILIES.includes(family));
    }
    assert.equal(gpuFamilyOf('Some GPU', 'Brave'), 'masked');

    // Brave Strict: a random 8-character vendor and renderer (brave_webgl.cc).
    assert.equal(gpuFamilyOf('aB3dE5gH', 'Zx9qW2eR'), 'masked');
    assert.equal(gpuFamilyOf('k#9Lm2!x', null, { brave: true }), 'masked');
    assert.equal(gpuFamilyOf('aB3dE5gH'), 'other', 'without Brave or a token vendor it is just unknown hardware');
    assert.equal(gpuFamilyOf('Mali-G78', 'ARM', { brave: true }), 'mali', 'a real short name still wins');
    assert.equal(gpuFamilyOf('Samsung Xclipse 940', null, { brave: true }), 'other');
    assert.equal(failureContext({ device: { browser: 'brave' }, probe: { ...okProbe, renderer: 'aB3dE5gH', vendor: 'Zx9qW2eR' } }).gpu_family, 'masked');
    assert.equal(failureContext({ brave: true, probe: { ...okProbe, renderer: 'aB3dE5gH', vendor: null } }).gpu_family, 'masked');
});

await check('failure context: only allow-listed keys, bounded values, never a raw string', () => {
    const allowed = ['viewport_width', 'viewport_height', 'pixel_ratio', 'browser', 'os', 'graphics', 'render_tier', 'low_power', 'webgl2', 'max_textures', 'gpu_family', 'orientation', 'fullscreen', 'visible', 'canvas_width', 'canvas_height'];
    const context = failureContext({
        device: { viewport_width: 411, viewport_height: 833, pixel_ratio: 2.625, browser: 'brave', os: 'android', user_agent: UA.chromeAndroid },
        probe: { ...okProbe, renderer: 'ANGLE (Imagination Technologies, PowerVR RAWGPU)', maxTextures: 13 },
        graphics: 'auto', renderTier: 'phone', lowPower: true, orientation: 'portrait', fullscreen: false, visible: true,
        canvas: { width: 1079.6, height: 99_999 },
    });
    assert.deepEqual(Object.keys(context).sort(), [...allowed].sort());
    assert.equal(context.gpu_family, 'powervr');
    assert.equal(context.canvas_width, 1080);
    assert.equal(context.canvas_height, 16_384);
    assert.equal(context.browser, 'brave');
    assert.doesNotMatch(JSON.stringify(context), /RAWGPU|Mozilla|Imagination|user_agent/);

    const junk = failureContext({
        device: { viewport_width: NaN, pixel_ratio: 4 / 3, browser: 'netscape', os: 'beos' },
        probe: { webgl2: false, renderer: null, maxTextures: null },
        graphics: 'extreme', renderTier: 'R', lowPower: 'yes', orientation: 'sideways', fullscreen: 1, visible: undefined, canvas: null,
    });
    assert.deepEqual(junk, { pixel_ratio: 1.333, webgl2: false });
    assert.deepEqual(failureContext(), {});
    assert.equal(failureContext({ probe: { ...okProbe, renderer: 'Brave' } }).gpu_family, 'masked');
});

await check('payload: closed lists, clamps, UUID and slug checks; an unknown stage is not sent', () => {
    assert.equal(buildFailurePayload({ stage: 'somewhere', reason: 'context_lost', device: 'mobile' }), null);
    const payload = buildFailurePayload({
        stage: 'launch', reason: 'free text here', recovery: 'magic', device: 'tablet', track: 'Monza!', mode: 'drift',
        sessionClientId: 'not-a-uuid', attempt: 999, elapsedMs: -5, detail: RAW, context: {},
    });
    assert.deepEqual(Object.keys(payload).sort(), ['attempt', 'detail', 'device', 'elapsed_ms', 'reason', 'recovery', 'stage']);
    assert.equal(payload.reason, 'unknown');
    assert.equal(payload.recovery, 'none');
    assert.equal(payload.device, 'desktop');
    assert.equal(payload.attempt, 50);
    assert.equal(payload.elapsed_ms, 0);
    assert.match(payload.detail, /^[a-z0-9_:-]{1,64}$/);
    const full = buildFailurePayload({
        stage: 'driving', reason: 'context_lost', recovery: 'rebuilt', device: 'mobile', track: 'red_bull_ring', mode: 'race',
        sessionClientId: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE', attempt: 2, elapsedMs: 12_345.6, detail: 'lost:portrait', context: { webgl2: true },
    });
    assert.equal(full.track, 'red_bull_ring');
    assert.equal(full.mode, 'race');
    assert.equal(full.session_client_id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    assert.equal(full.elapsed_ms, 12_346);
    assert.deepEqual(full.context, { webgl2: true });
    assert.ok(REASONS.includes(full.reason) && RECOVERIES.includes(full.recovery) && STAGES.includes(full.stage));
});

await check('beacon: one report per stage + reason + recovery per load, capped, never throws', async () => {
    const sent = [];
    const beacon = createFailureBeacon({ send: async (payload) => { sent.push(payload); return true; }, maxReports: 4 });
    const base = { stage: 'driving', reason: 'context_lost', device: 'mobile' };
    assert.equal(await beacon.report({ ...base, recovery: 'rebuilt' }), true);
    assert.equal(await beacon.report({ ...base, recovery: 'rebuilt' }), false, 'same failure again');
    assert.equal(await beacon.report({ ...base, recovery: 'blocked_wait' }), true, 'the next step of the chain is new information');
    assert.equal(await beacon.report({ ...base, stage: 'launch', recovery: 'rebuilt' }), true);
    assert.equal(await beacon.report({ ...base, stage: 'bogus' }), false);
    assert.equal(await beacon.report({ ...base, recovery: 'gave_up' }), true);
    assert.equal(await beacon.report({ ...base, reason: 'frame_stall' }), false, 'per-load cap');
    assert.equal(sent.length, 4);
    beacon.reset();
    assert.equal(beacon.sent, 0);

    const broken = createFailureBeacon({ send: async () => { throw new Error('offline'); } });
    assert.equal(await broken.report(base), false);
    const syncThrow = createFailureBeacon({ send: () => { throw new Error('sync'); } });
    assert.equal(await syncThrow.report(base), false);
    assert.equal(await broken.report(undefined), false);
});

await check('the rebuild’s timing report (W5.4): once beside the loss report it repeats, counted by the per-load cap', async () => {
    const sent = [];
    const beacon = createFailureBeacon({ send: async (payload) => { sent.push(payload); return true; }, maxReports: 3 });
    const loss = { stage: 'driving', reason: 'context_lost', recovery: 'rebuilt', device: 'mobile', context: failureContext({ visible: true }) };
    const timed = { ...loss, context: failureContext({ visible: true, rebuildMs: 3_480 }) };
    assert.equal(await beacon.report(loss), true, 'the loss report, at the loss');
    assert.equal(await beacon.report(timed), true, 'the timing report after the armed start: a key of its own');
    assert.equal(await beacon.report(timed), false, 'a second timing report for the same failure');
    assert.equal(await beacon.report({ ...timed, context: failureContext({ visible: true, rebuildMs: 9_000 }) }), false, 'whatever its time');
    assert.equal(await beacon.report(loss), false);
    assert.equal(await beacon.report({ ...loss, context: failureContext({ visible: true, rebuildMs: NaN }) }), false, 'no time: the loss report’s key');
    assert.equal(beacon.sent, 2, 'the cap counts both');
    assert.equal(await beacon.report({ ...timed, stage: 'launch' }), true);
    assert.equal(await beacon.report({ ...loss, stage: 'launch' }), false, 'per-load cap (3 here), timing reports included');
    assert.deepEqual(sent.map((payload) => [payload.stage, payload.context.rebuild_ms ?? null]), [['driving', null], ['driving', 3_480], ['launch', 3_480]]);
    assert.ok(sent.every((payload) => payload.reason === 'context_lost' && payload.recovery === 'rebuilt'), 'no new reason or recovery value');
});

await check('the signed-in run’s error event carries only keys StoreGameSessionEventsRequest accepts', () => {
    const request = readFileSync(join(root, 'app/Http/Requests/StoreGameSessionEventsRequest.php'), 'utf8');
    const allowed = request.match(/'events\.\*\.data' => \[[^\]]*'array:([a-z0-9_,]+)'/)?.[1]?.split(',');
    assert.ok(allowed, 'events.*.data allow-list');
    const context = failureContext({
        device: { viewport_width: 411, browser: 'brave', os: 'android' }, probe: okProbe, renderTier: 'phone',
        orientation: 'portrait', fullscreen: true, visible: false, canvas: { width: 1079, height: 2187 },
    });
    const lostCopy = classify('launch', tagFailure('context_lost', undefined, 'portrait'), okProbe, null);
    const data = sessionErrorData(lostCopy, 'rebuilt', context);
    assert.deepEqual(data, {
        error_code: 'webgl_context_lost', stage: 'launch', recovery: 'rebuilt', detail: 'portrait',
        orientation: 'portrait', fullscreen: true, visible: false, canvas_width: 1079, canvas_height: 2187,
    });
    assert.ok(Object.keys(data).every((key) => allowed.includes(key)), Object.keys(data).join(','));
    // One unknown key rejects the whole batch: the rebuild's rebuild_ms stays on the failure beacon (W5.4).
    const timed = { ...context, ...failureContext({ rebuildMs: 3_480 }) };
    assert.equal(timed.rebuild_ms, 3_480);
    assert.deepEqual(sessionErrorData(lostCopy, 'rebuilt', timed), data, 'rebuild_ms never reaches the run’s error event');
    assert.match(data.error_code, /^[a-z0-9_:-]+$/);
    assert.deepEqual(sessionErrorData({ reason: 'shader_failed', stage: 'bogus' }, 'nonsense'), { error_code: 'shader_failed' });
    assert.deepEqual(sessionErrorData(null, 'none'), { error_code: 'unknown', recovery: 'none' });
});

await check('beacon HTTP: same-origin keepalive POST with the XSRF header; failures resolve false', async () => {
    const previousFetch = globalThis.fetch;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'a=b; XSRF-TOKEN=signed%3Dtoken' } });
        let captured = null;
        globalThis.fetch = async (url, options) => { captured = { url, options }; return { ok: true, status: 204 }; };
        const payload = buildFailurePayload({ stage: 'probe', reason: 'webgl_blocked', recovery: 'blocked_wait', device: 'desktop' });
        assert.equal(await sendFailureBeacon(payload), true);
        assert.equal(captured.url, '/game/failure');
        assert.equal(captured.options.method, 'POST');
        assert.equal(captured.options.keepalive, true);
        assert.equal(captured.options.credentials, 'same-origin');
        assert.equal(captured.options.headers['X-XSRF-TOKEN'], 'signed=token');
        assert.deepEqual(JSON.parse(captured.options.body), payload);

        globalThis.fetch = async () => ({ ok: false, status: 422 });
        assert.equal(await sendFailureBeacon(payload), false);
        globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
        assert.equal(await sendFailureBeacon(payload), false);
        globalThis.fetch = undefined;
        assert.equal(await sendFailureBeacon(payload), false);
    } finally {
        globalThis.fetch = previousFetch;
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
    }
});

await check('the payloads the page sends match the fixture the server test posts (tests/Fixtures/game/failure-beacon-payloads.json)', () => {
    // End to end through the real modules: probe → classify → context → payload.
    const pixelProbe = { ...okProbe, renderer: 'ANGLE (Imagination Technologies, PowerVR D-Series DXT-48-1536, OpenGL ES 3.2)', maxTextures: 13 };
    const braveAndroid = classifyUserAgent(UA.chromeAndroid, { brave: true });
    const braveDesktop = classifyUserAgent(UA.chromeWindows, { brave: true });
    const phone = { viewport_width: 411, viewport_height: 833, pixel_ratio: 2.625, browser: 'brave', os: 'android' };
    const desktop = { viewport_width: 2560, viewport_height: 1271, pixel_ratio: 1, browser: 'brave', os: 'windows' };
    const iphone = { viewport_width: 390, viewport_height: 739, pixel_ratio: 3, browser: 'safari', os: 'ios' };
    const unavailable = { ...okProbe, webgl2: false, status: 'create_failed', renderer: null, maxTextures: null };
    const blocked = { ...okProbe, webgl2: false, blocked: true, status: 'blocked', renderer: null, maxTextures: null };

    const scenarios = [
        ['launch', tagFailure('context_lost', undefined, 'portrait'), pixelProbe, braveAndroid, 'rebuilt', {
            device: 'mobile', track: 'monza', mode: 'race', sessionClientId: '3f2b6c1e-8d4a-4f7b-9c2d-1a5e6b7c8d9e', attempt: 1, elapsedMs: 9_600,
            context: failureContext({ device: phone, probe: pixelProbe, graphics: 'auto', renderTier: 'phone', lowPower: true, orientation: 'portrait', fullscreen: false, visible: true, canvas: { width: 1079, height: 2187 } }),
        }],
        ['probe', null, unavailable, braveDesktop, 'none', {
            device: 'desktop', context: failureContext({ device: desktop, probe: unavailable, graphics: 'auto', lowPower: false, visible: true }),
        }],
        ['create', new Error('Error creating WebGL context.'), blocked, braveAndroid, 'blocked_wait', {
            device: 'mobile', track: 'spa', mode: 'solo', attempt: 2, elapsedMs: 0,
            context: failureContext({ device: phone, probe: blocked, graphics: 'low', renderTier: 'rescue', lowPower: true, orientation: 'landscape', fullscreen: true, visible: true }),
        }],
        ['load', new TypeError('Failed to fetch dynamically imported module: https://padok.bg/build/assets/Game-abc.js'), null, braveDesktop, 'reload_offered', {
            device: 'desktop', track: 'monza', context: failureContext({ device: desktop }),
        }],
        ['driving', tagFailure('frame_stall'), { ...okProbe, renderer: 'Apple GPU', maxTextures: 16 }, classifyUserAgent(UA.safariIphone), 'gave_up', {
            device: 'mobile', track: 'monaco', mode: 'solo', attempt: 3, elapsedMs: 61_000,
            context: failureContext({ device: iphone, probe: { ...okProbe, renderer: 'Apple GPU', maxTextures: 16 }, graphics: 'auto', renderTier: 'phone', lowPower: true, orientation: 'landscape', fullscreen: false, visible: true, canvas: { width: 2532, height: 1170 } }),
        }],
        // W5.4: a rebuild's timing report, sent after the armed start: the loss report's fields (a loss while driving has no
        // detail) with the rebuilt Game's context and rebuild_ms.
        ['driving', tagFailure('context_lost'), pixelProbe, braveAndroid, 'rebuilt', {
            device: 'mobile', track: 'red_bull_ring', mode: 'solo', sessionClientId: '7c9e2a4b-5d1f-4e8a-b3c6-2f0d9e8a7b61', attempt: 2, elapsedMs: 48_200,
            context: failureContext({ device: { ...phone, viewport_width: 833, viewport_height: 411 }, probe: pixelProbe, graphics: 'auto', renderTier: 'phone', lowPower: true, orientation: 'landscape', fullscreen: true, visible: true, canvas: { width: 2187, height: 1079 }, rebuildMs: 3_480 }),
        }],
    ];
    const payloads = scenarios.map(([stage, error, probe, hints, recovery, rest]) => {
        const copy = classify(stage, error, probe, hints, { now: NOW });
        return buildFailurePayload({ stage: copy.stage, reason: copy.reason, recovery, detail: copy.detail, ...rest });
    });
    assert.deepEqual(payloads.map((payload) => payload.reason), ['context_lost', 'webgl2_unavailable', 'webgl_blocked', 'chunk_load_failed', 'frame_stall', 'context_lost']);
    assert.doesNotMatch(JSON.stringify(payloads), /Imagination|PowerVR D|Apple GPU|Mozilla|Error creating|padok\.bg\/build/);
    assert.deepEqual(payloads.map((payload) => payload.context?.rebuild_ms ?? null), [null, null, null, null, null, 3_480], 'only the timing report carries rebuild_ms');

    const fixture = join(root, 'tests/Fixtures/game/failure-beacon-payloads.json');
    if (process.argv.includes('--write-fixture')) {
        writeFileSync(fixture, `${JSON.stringify(payloads, null, 4)}\n`);
    }
    assert.deepEqual(JSON.parse(readFileSync(fixture, 'utf8')), payloads, 'run with --write-fixture after a deliberate change, then the Pest contract test');
});

// ── Panel ───────────────────────────────────────────────────────────────

await check('panel renders an alert dialog with the copy, countdown and local details (server renderer)', async () => {
    const require = createRequire(import.meta.url);
    const { parse, compileScript } = await import('@vue/compiler-sfc');
    const source = readFileSync(join(root, 'resources/js/Components/Game/GameFailurePanel.vue'), 'utf8');
    const { descriptor, errors } = parse(source, { filename: 'GameFailurePanel.vue' });
    assert.deepEqual(errors, []);
    const compiled = compileScript(descriptor, { id: 'failure-panel', inlineTemplate: true });
    const vueUrl = pathToFileURL(require.resolve('vue')).href;
    const code = compiled.content
        .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
        .replace(/from ['"]@\/game\/failureCopy\.js['"]/g, `from '${pathToFileURL(join(root, 'resources/js/game/failureCopy.js')).href}'`);
    assert.doesNotMatch(code, /from ['"]@\//, 'no other alias import to resolve');

    const dir = mkdtempSync(join(tmpdir(), 'failure-panel-'));
    try {
        const file = join(dir, 'panel.mjs');
        writeFileSync(file, code);
        const { default: Panel } = await import(pathToFileURL(file).href);
        const { createSSRApp, h } = await import('vue');
        const { renderToString } = await import('vue/server-renderer');

        const failure = classify('create', null, { ...okProbe, webgl2: false, blocked: true, status: 'blocked' }, classifyUserAgent(UA.chromeAndroid), { now: Date.now() });
        const details = technicalDetails(failure, okProbe, classifyUserAgent(UA.chromeAndroid), { userAgent: UA.chromeAndroid });
        const context = {};
        await renderToString(createSSRApp({ render: () => h(Panel, { failure, details }) }), context);
        const html = Object.values(context.teleports ?? {}).join('');
        assert.match(html, /role="alertdialog"/);
        assert.match(html, /aria-modal="true"/);
        assert.match(html, /aria-labelledby="[^"]+-title"/);
        assert.match(html, /3D графиката е временно спряна/);
        assert.match(html, /Опитай пак \(2:00\)|Опитай пак \(1:59\)/, 'the countdown is on the button');
        assert.match(html, /<button[^>]*disabled[^>]*>\s*Опитай пак \(/, 'locked until the block lifts');
        assert.match(html, /Технически подробности/);
        assert.match(html, /MAX_TEXTURE_IMAGE_UNITS/);
        assert.match(html, /не ги изпращаме/);
        assert.match(html, /Играта не тръгна/);
        assert.doesNotMatch(html, />\s*Презареди\s*</, 'no page reload offered for a block');

        const lost = classify('driving', tagFailure('context_lost'), okProbe, classifyUserAgent(UA.chromeWindows));
        const lostContext = {};
        await renderToString(createSSRApp({ render: () => h(Panel, { failure: lost, details: [], busy: true }) }), lostContext);
        const lostHtml = Object.values(lostContext.teleports ?? {}).join('');
        assert.match(lostHtml, /Играта спря/);
        assert.match(lostHtml, /По-лека графика/);
        assert.doesNotMatch(lostHtml, /Технически подробности/);
        assert.equal((lostHtml.match(/<button[^>]*disabled/g) ?? []).length, lost.actions.length, 'busy locks every button');

        const render = async (props) => {
            const ssr = {};
            await renderToString(createSSRApp({ render: () => h(Panel, props) }), ssr);
            return Object.values(ssr.teleports ?? {}).join('');
        };
        const renderHtml = await render({ failure: classify('driving', tagFailure('render_failed'), okProbe, null), details });
        assert.match(renderHtml, /Играта спря/);
        assert.match(renderHtml, /Грешка в графиката/);
        const sameTitle = await render({ failure: { ...lost, title: 'Играта спря' }, details: [] });
        assert.equal((sameTitle.match(/Играта спря/g) ?? []).length, 1, 'no eyebrow that repeats the title');
        assert.doesNotMatch(html + renderHtml, /text-zinc-500/, 'small text on the dark panel stays at 4.5:1 or better');
        assert.doesNotMatch(source, /Не успях/, 'the panel speaks as „ние“, not in the first person singular');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

console.log(`Failure copy: ${checks} checks passed.`);
