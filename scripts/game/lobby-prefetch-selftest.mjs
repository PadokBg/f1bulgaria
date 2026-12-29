/**
 * Lobby prefetch (lobbyPrefetch.js):
 *
 * - prefetchAllowed over Data Saver, 2G/3G/4G, offline, no navigator and a
 *   navigator whose connection throws; assetWarmupAllowed: the same, and
 *   only 4G or an unreported connection (Safari, Firefox);
 * - prefetchGame: the track JSON, then the ghost JSON, at low priority,
 *   bodies read to the end, under the URLs the game asks for; never throws
 *   (rejecting, throwing, not ok, null responses, a failing body); bad slugs
 *   fetch nothing;
 * - prefetchAssets: the Game chunk, the worklet, then the car, one at a
 *   time, at low priority; only same-origin paths; every failure leaves the
 *   other files to load; never throws;
 * - createLobbyPrefetcher: each slug's data once; the assets on the page's
 *   intent (3 s in the lobby), after that slug's data, once per page, only
 *   with a usable URL, a welcome connection and the page's WebGL verdict
 *   (asked last, never when another gate says no); a warm-up that started is
 *   never retried, one a gate stopped can run later; the old opt-in import
 *   options (withChunk, importGame) load nothing;
 * - stop() (the game starts): the request in flight finishes, nothing queued
 *   starts (no worklet or car after the chunk, no ghost after the track), no
 *   asset ever loads from here again, and a later warm(slug) warms that
 *   slug's data afresh; prefetchGame/prefetchAssets ask `wanted` before each
 *   request;
 * - no import() and no modulepreload anywhere (a failed dynamic import() is
 *   cached for the page's life and would fail „Карай“ too), nothing read
 *   from globals but fetch, and no game module imports this page-only file;
 * - the URL forms the server hands over (GameController lobbyAssets) match
 *   what the game requests: the car's boot URL, the worklet's `?url` import.
 *
 *   node scripts/game/lobby-prefetch-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PADOK_CAR_BOOT } from '../../resources/js/game/carBoot.generated.js';
import {
    assetWarmupAllowed,
    createLobbyPrefetcher,
    prefetchAllowed,
    prefetchAssets,
    prefetchGame,
} from '../../resources/js/game/lobbyPrefetch.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The page's source: Index.vue and GameStage.vue (step 7 W5.6), read as one. */
const readPage = () => ['Pages/Game/Index.vue', 'Components/Game/GameStage.vue']
    .map((file) => readFileSync(join(root, 'resources/js', file), 'utf8'))
    .join('\n');
// The shapes the server sends (GameLobbyAssets): root-relative paths, the
// car exactly as the generated boot module spells it.
const URLS = Object.freeze({
    chunk: '/build/assets/Game-B7SDZxCe.js',
    worklet: '/build/assets/engineWorklet-BqAVpNK8.js',
    car: PADOK_CAR_BOOT.url,
});
const FOUR_G = () => ({ onLine: true, connection: { effectiveType: '4g', saveData: false } });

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

/**
 * A fetch stub that logs every request and reads of the body. `fail` maps a
 * URL fragment to how that request fails.
 */
function fetchStub(fail = {}) {
    const log = [];
    const fetchImpl = (url, init) => {
        log.push({ type: 'fetch', url, init });
        const mode = Object.entries(fail).find(([fragment]) => url.includes(fragment))?.[1];
        if (mode === 'throw') {
            throw new TypeError('synchronous failure');
        }
        if (mode === 'reject') {
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        if (mode === 'null') {
            return Promise.resolve(null);
        }
        if (mode === 'status') {
            return Promise.resolve({ ok: false, status: 503, blob: async () => new Blob([]) });
        }
        if (mode === 'body') {
            return Promise.resolve({ ok: true, status: 200, blob: () => Promise.reject(new Error('aborted')) });
        }
        if (mode === 'arraybuffer') {
            return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => { log.push({ type: 'read', url }); return new ArrayBuffer(8); } });
        }
        return Promise.resolve({
            ok: true,
            status: 200,
            blob: async () => {
                log.push({ type: 'read', url });
                return new Blob(['x']);
            },
        });
    };
    return { fetchImpl, log };
}

const urlsOf = (log) => log.filter((entry) => entry.type === 'fetch').map((entry) => entry.url);
const steps = (log) => log.map((entry) => `${entry.type} ${entry.url}`);
const hostileConnection = () => {
    const nav = { onLine: true };
    Object.defineProperty(nav, 'connection', {
        get() {
            throw new Error('blocked');
        },
    });
    return nav;
};

await check('prefetchAllowed: not with Data Saver, not on 2G, not offline, not without a navigator', () => {
    const table = [
        [{ onLine: true, connection: { effectiveType: '4g', saveData: false } }, true],
        [{ onLine: true, connection: { effectiveType: '3g' } }, true],
        [{ onLine: true, connection: { effectiveType: '2g' } }, false],
        [{ onLine: true, connection: { effectiveType: 'slow-2g' } }, false],
        [{ onLine: true, connection: { effectiveType: '4g', saveData: true } }, false],
        [{ onLine: true, connection: { effectiveType: '3g', saveData: true } }, false],
        [{ onLine: false, connection: { effectiveType: '4g' } }, false],
        [{ onLine: false }, false],
        [{ onLine: true }, true, 'Safari and Firefox: no Network Information API'],
        [{}, true, 'onLine unknown is not offline'],
        [{ connection: null }, true],
        [{ connection: { saveData: 'true' } }, true, 'only a real true is Data Saver'],
        [null, false, 'SSR: no navigator'],
        [undefined, false],
        ['navigator', false],
    ];
    for (const [nav, expected, why] of table) {
        assert.equal(prefetchAllowed(nav), expected, why ?? JSON.stringify(nav));
    }
    assert.equal(prefetchAllowed(hostileConnection()), false, 'a throwing getter reads as not allowed');
});

await check('assetWarmupAllowed: what prefetchAllowed allows, on 4G or an unreported connection only', () => {
    const table = [
        [{ onLine: true, connection: { effectiveType: '4g' } }, true],
        [{ onLine: true }, true, 'Safari and Firefox (iPhones): no Network Information API'],
        [{}, true],
        [{ connection: null }, true],
        [{ connection: {} }, true, 'a connection without a type'],
        [{ onLine: true, connection: { effectiveType: '3g' } }, false, '1.2 MB is not welcome on 3G'],
        [{ onLine: true, connection: { effectiveType: '2g' } }, false],
        [{ onLine: true, connection: { effectiveType: 'slow-2g' } }, false],
        [{ onLine: true, connection: { effectiveType: '4g', saveData: true } }, false],
        [{ onLine: false, connection: { effectiveType: '4g' } }, false],
        [{ onLine: false }, false],
        [null, false, 'SSR'],
        [undefined, false],
        ['navigator', false],
    ];
    for (const [nav, expected, why] of table) {
        assert.equal(assetWarmupAllowed(nav), expected, why ?? JSON.stringify(nav));
    }
    assert.equal(assetWarmupAllowed(hostileConnection()), false, 'a throwing getter reads as not allowed');
});

await check('prefetchGame: the track JSON, then the ghost JSON, at low priority, bodies read, under the game’s URLs', async () => {
    const { fetchImpl, log } = fetchStub();
    const result = await prefetchGame({ slug: 'red_bull_ring', fetchImpl });
    assert.deepEqual(result, { track: true, ghost: true });
    assert.deepEqual(steps(log), [
        'fetch /game-tracks/red_bull_ring.json',
        'read /game-tracks/red_bull_ring.json',
        'fetch /game-ghosts/red_bull_ring.json',
        'read /game-ghosts/red_bull_ring.json',
    ]);
    for (const entry of log.filter((item) => item.type === 'fetch')) {
        assert.equal(entry.init?.priority, 'low', entry.url);
    }
    // The same URLs the game asks for later (Index.vue startGame, Game.js
    // #loadOfficialGhost): a different spelling would miss the HTTP cache.
    const page = readPage();
    const game = readFileSync(join(root, 'resources/js/game/Game.js'), 'utf8');
    assert.match(page, /fetch\(`\/game-tracks\/\$\{track\.slug\}\.json`, \{ cache \}\)/);
    // Its priority too: `ready` does not wait for the ghost, and a high one went ahead of a map that it waits for.
    assert.match(game, /fetch\(`\/game-ghosts\/\$\{this\.track\.slug\}\.json`, \{ cache: 'no-cache', priority: 'low' \}\)/);

    // A body that only offers arrayBuffer() is read that way.
    const buffers = fetchStub({ '/game-tracks/': 'arraybuffer' });
    assert.equal((await prefetchGame({ slug: 'monza', fetchImpl: buffers.fetchImpl })).track, true);
    assert.ok(buffers.log.some((entry) => entry.type === 'read' && entry.url === '/game-tracks/monza.json'));
});

await check('prefetchGame never throws, uses the global fetch by default, and bad slugs fetch nothing', async () => {
    for (const mode of ['throw', 'reject', 'null', 'status', 'body']) {
        for (const [fragment, key] of [['/game-tracks/', 'track'], ['/game-ghosts/', 'ghost']]) {
            const { fetchImpl, log } = fetchStub({ [fragment]: mode });
            const expected = { track: true, ghost: true, [key]: false };
            assert.deepEqual(await prefetchGame({ slug: 'baku', fetchImpl }), expected, `${mode} at ${fragment}: the other file still loads`);
            assert.equal(urlsOf(log).length, 2, `${mode} at ${fragment}`);
        }
    }

    const original = globalThis.fetch;
    try {
        const { fetchImpl, log } = fetchStub();
        globalThis.fetch = fetchImpl;
        assert.deepEqual(await prefetchGame({ slug: 'spa' }), { track: true, ghost: true });
        assert.deepEqual(urlsOf(log), ['/game-tracks/spa.json', '/game-ghosts/spa.json']);
        // No fetch at all (the global swapped out): nothing may reach the network.
        globalThis.fetch = undefined;
        assert.deepEqual(await prefetchGame({ slug: 'spa' }), { track: false, ghost: false });
        assert.deepEqual(await prefetchGame({ slug: 'spa', fetchImpl: 'nope' }), { track: false, ghost: false });
    } finally {
        globalThis.fetch = original;
    }

    for (const slug of ['', '../secret', 'red bull', 'MONZA', 'a/b', '%2e%2e', null, 42, 'x'.repeat(65)]) {
        const stub = fetchStub();
        assert.deepEqual(await prefetchGame({ slug, fetchImpl: stub.fetchImpl }), { track: false, ghost: false }, String(slug));
        assert.equal(stub.log.length, 0, `${slug}: nothing requested`);
    }
    assert.deepEqual(await prefetchGame(), { track: false, ghost: false });
});

await check('prefetchAssets: the Game chunk, the worklet, then the car, one at a time, at low priority, bodies read', async () => {
    const { fetchImpl, log } = fetchStub();
    let inFlight = 0;
    let most = 0;
    const counted = async (url, init) => {
        inFlight++;
        most = Math.max(most, inFlight);
        try {
            const response = await fetchImpl(url, init);
            await new Promise((resolve) => setTimeout(resolve, 2));
            return response;
        } finally {
            inFlight--;
        }
    };
    assert.deepEqual(await prefetchAssets({ urls: URLS, fetchImpl: counted }), { chunk: true, worklet: true, car: true });
    assert.deepEqual(steps(log), [
        `fetch ${URLS.chunk}`, `read ${URLS.chunk}`,
        `fetch ${URLS.worklet}`, `read ${URLS.worklet}`,
        `fetch ${URLS.car}`, `read ${URLS.car}`,
    ]);
    assert.equal(most, 1, 'one request at a time: the lobby keeps the rest of the line');
    for (const entry of log.filter((item) => item.type === 'fetch')) {
        assert.equal(entry.init?.priority, 'low', entry.url);
    }

    // Any subset: what has no URL is null and is not requested.
    const carOnly = fetchStub();
    assert.deepEqual(await prefetchAssets({ urls: { car: URLS.car }, fetchImpl: carOnly.fetchImpl }), { chunk: null, worklet: null, car: true });
    assert.deepEqual(urlsOf(carOnly.log), [URLS.car]);
    const none = fetchStub();
    assert.deepEqual(await prefetchAssets({ urls: { chunk: null, worklet: null, car: null }, fetchImpl: none.fetchImpl }), { chunk: null, worklet: null, car: null });
    assert.deepEqual(await prefetchAssets({ fetchImpl: none.fetchImpl }), { chunk: null, worklet: null, car: null });
    assert.deepEqual(await prefetchAssets(), { chunk: null, worklet: null, car: null });
    assert.equal(none.log.length, 0);
});

await check('prefetchAssets: only same-origin paths, never throws, every failure leaves the rest to load', async () => {
    for (const foreign of ['https://example.com/build/assets/Game-x.js', '//example.com/Game-x.js', 'build/assets/Game-x.js', 'javascript:alert(1)', '', 42, {}, null]) {
        const { fetchImpl, log } = fetchStub();
        const result = await prefetchAssets({ urls: { ...URLS, chunk: foreign }, fetchImpl });
        assert.deepEqual(result, { chunk: null, worklet: true, car: true }, String(foreign));
        assert.deepEqual(urlsOf(log), [URLS.worklet, URLS.car], String(foreign));
    }

    for (const mode of ['throw', 'reject', 'null', 'status', 'body']) {
        for (const [fragment, key] of [['/Game-', 'chunk'], ['/engineWorklet-', 'worklet'], ['/game-models/', 'car']]) {
            const { fetchImpl, log } = fetchStub({ [fragment]: mode });
            const result = await prefetchAssets({ urls: URLS, fetchImpl });
            assert.deepEqual(result, { chunk: true, worklet: true, car: true, [key]: false }, `${mode} at ${fragment}`);
            assert.equal(urlsOf(log).length, 3, `${mode} at ${fragment}: the other files still load`);
        }
    }

    const hostile = { worklet: URLS.worklet };
    Object.defineProperty(hostile, 'chunk', {
        get() {
            throw new Error('getter');
        },
    });
    const guarded = fetchStub();
    assert.deepEqual(await prefetchAssets({ urls: hostile, fetchImpl: guarded.fetchImpl }), { chunk: null, worklet: true, car: null }, 'a throwing getter is no URL');

    const original = globalThis.fetch;
    try {
        globalThis.fetch = undefined;
        assert.deepEqual(await prefetchAssets({ urls: URLS }), { chunk: false, worklet: false, car: false }, 'no fetch: nothing arrives, nothing throws');
    } finally {
        globalThis.fetch = original;
    }
});


/** createLobbyPrefetcher with the server's three URLs (GameController lobbyAssets → Index.vue). */
const prefetcherWith = (options) => createLobbyPrefetcher({ chunkUrl: URLS.chunk, workletUrl: URLS.worklet, carUrl: URLS.car, ...options });
const INTENT = Object.freeze({ intent: true });

await check('createLobbyPrefetcher: each slug’s data once, nothing where prefetching is not welcome', async () => {
    const { fetchImpl, log } = fetchStub();
    const nav = FOUR_G();
    const prefetcher = createLobbyPrefetcher({ fetchImpl, nav });

    const first = prefetcher.warm('red_bull_ring');
    assert.equal(prefetcher.warm('red_bull_ring'), first, 'the same pending result');
    assert.deepEqual(await first, { track: true, ghost: true });
    assert.deepEqual(await prefetcher.warm('monza', INTENT), { track: true, ghost: true }, 'intent without URLs: data only');
    assert.deepEqual(urlsOf(log), [
        '/game-tracks/red_bull_ring.json', '/game-ghosts/red_bull_ring.json',
        '/game-tracks/monza.json', '/game-ghosts/monza.json',
    ]);

    // The connection is read on every call: Data Saver switched on mid-visit stops it.
    nav.connection.saveData = true;
    assert.equal(await prefetcher.warm('spa'), null);
    nav.connection.saveData = false;
    assert.deepEqual(await prefetcher.warm('spa', null), { track: true, ghost: true }, 'a refused slug can be warmed later; null options are fine');
    assert.equal(await prefetcher.warm('../x', INTENT), null, 'a bad slug fetches nothing');
    const junk = {};
    Object.defineProperty(junk, 'intent', {
        get() {
            throw new Error('getter');
        },
    });
    assert.deepEqual(await prefetcher.warm('baku', junk), { track: true, ghost: true }, 'hostile options do not throw');
    assert.equal(urlsOf(log).length, 8);

    // Nothing at all on 2G, offline or without a navigator (SSR): no probe either.
    for (const refused of [{ connection: { effectiveType: '2g' } }, { onLine: false }, null]) {
        const stub = fetchStub();
        let probes = 0;
        const idle = prefetcherWith({
            fetchImpl: stub.fetchImpl,
            nav: refused,
            canRunGame: () => {
                probes++;
                return true;
            },
        });
        assert.equal(await idle.warm('monza', INTENT), null);
        assert.equal(stub.log.length + probes, 0, JSON.stringify(refused));
    }
});

await check('createLobbyPrefetcher: the assets on intent, after the slug’s data, once per page, the WebGL verdict asked last', async () => {
    const { fetchImpl, log } = fetchStub();
    let probes = 0;
    let webgl = true;
    const nav = FOUR_G();
    const prefetcher = prefetcherWith({
        fetchImpl,
        nav,
        canRunGame: () => {
            probes++;
            return webgl;
        },
    });

    // A hover or a focus (no intent): data only, no probe.
    assert.deepEqual(await prefetcher.warm('monza'), { track: true, ghost: true });
    assert.equal(probes, 0);

    // 3G: no probe (it may create a WebGL context), no asset.
    nav.connection.effectiveType = '3g';
    assert.deepEqual(await prefetcher.warm('monza', INTENT), { track: true, ghost: true });
    assert.equal(probes, 0, 'the probe is the last gate');
    nav.connection.effectiveType = '4g';

    // No WebGL: data only, and a later intent may try again.
    webgl = false;
    assert.deepEqual(await prefetcher.warm('monza', INTENT), { track: true, ghost: true });
    assert.equal(probes, 1);
    webgl = true;
    const started = prefetcher.warm('red_bull_ring', INTENT);
    assert.deepEqual(await started, { track: true, ghost: true, chunk: true, worklet: true, car: true });
    assert.deepEqual(steps(log), [
        'fetch /game-tracks/monza.json', 'read /game-tracks/monza.json',
        'fetch /game-ghosts/monza.json', 'read /game-ghosts/monza.json',
        // The intent's own slug first, then the assets: one request at a time.
        'fetch /game-tracks/red_bull_ring.json', 'read /game-tracks/red_bull_ring.json',
        'fetch /game-ghosts/red_bull_ring.json', 'read /game-ghosts/red_bull_ring.json',
        `fetch ${URLS.chunk}`, `read ${URLS.chunk}`,
        `fetch ${URLS.worklet}`, `read ${URLS.worklet}`,
        `fetch ${URLS.car}`, `read ${URLS.car}`,
    ]);
    for (const entry of log.filter((item) => item.type === 'fetch')) {
        assert.equal(entry.init?.priority, 'low', entry.url);
    }

    // Once per page: a later intent warms that slug's data and nothing else.
    assert.deepEqual(await prefetcher.warm('spa', INTENT), { track: true, ghost: true });
    assert.deepEqual(await prefetcher.warm('red_bull_ring', INTENT), { track: true, ghost: true });
    assert.equal(urlsOf(log).length, 9);
    assert.equal(probes, 2, 'no probe once the warm-up started');

    // Safari and Firefox report no connection: the assets load.
    const safari = fetchStub();
    assert.deepEqual(
        await prefetcherWith({ fetchImpl: safari.fetchImpl, nav: { onLine: true }, canRunGame: () => true }).warm('monza', INTENT),
        { track: true, ghost: true, chunk: true, worklet: true, car: true }
    );

    // A failed warm-up is not retried: the game's own request does the real work.
    const failing = fetchStub({ '/build/': 'reject' });
    const once = prefetcherWith({ fetchImpl: failing.fetchImpl, nav: FOUR_G(), canRunGame: () => true });
    assert.deepEqual(await once.warm('monza', INTENT), { track: true, ghost: true, chunk: false, worklet: false, car: true });
    await once.warm('spa', INTENT);
    assert.deepEqual(urlsOf(failing.log).filter((url) => !url.endsWith('.json')), [URLS.chunk, URLS.worklet, URLS.car]);

    // Any subset of URLs: what has none is null and never requested.
    const carOnly = fetchStub();
    assert.deepEqual(
        await createLobbyPrefetcher({ fetchImpl: carOnly.fetchImpl, nav: FOUR_G(), carUrl: URLS.car, canRunGame: () => true }).warm('monza', INTENT),
        { track: true, ghost: true, chunk: null, worklet: null, car: true }
    );
    assert.deepEqual(urlsOf(carOnly.log).at(-1), URLS.car);
});

await check('createLobbyPrefetcher: no asset without a usable URL or a real true from the probe', async () => {
    const badUrls = [
        {},
        { chunkUrl: null, workletUrl: null, carUrl: null },
        { chunkUrl: 'https://example.com/build/assets/Game.js' },
        { workletUrl: '//example.com/engineWorklet.js' },
        { carUrl: 'padok-car.glb' },
        { chunkUrl: 42, carUrl: {} },
        // The old opt-in import path is gone: these load nothing heavy.
        { withChunk: true, importGame: () => Promise.resolve({ CAR_MODEL_URL: URLS.car }) },
    ];
    for (const urls of badUrls) {
        const stub = fetchStub();
        let probes = 0;
        const prefetcher = createLobbyPrefetcher({
            fetchImpl: stub.fetchImpl,
            nav: FOUR_G(),
            canRunGame: () => {
                probes++;
                return true;
            },
            ...urls,
        });
        assert.deepEqual(await prefetcher.warm('monza', INTENT), { track: true, ghost: true }, JSON.stringify(urls));
        assert.equal(probes, 0, `${JSON.stringify(urls)}: no probe`);
        assert.equal(urlsOf(stub.log).length, 2, `${JSON.stringify(urls)}: the two JSON files only`);
    }

    const verdicts = [
        () => {
            throw new Error('probe');
        },
        null,
        undefined,
        () => 'yes',
        () => 1,
        true,
    ];
    for (const canRunGame of verdicts) {
        const stub = fetchStub();
        const guarded = prefetcherWith({ fetchImpl: stub.fetchImpl, nav: FOUR_G(), canRunGame });
        assert.deepEqual(await guarded.warm('baku', INTENT), { track: true, ghost: true }, String(canRunGame));
        assert.equal(urlsOf(stub.log).length, 2, String(canRunGame));
    }
});

/**
 * A fetch stub whose responses wait until the test lets them through: each
 * request is logged at once, its response only on release(url).
 */
function gatedFetchStub() {
    const log = [];
    const gates = new Map();
    const fetchImpl = (url, init) => {
        log.push({ type: 'fetch', url, init });
        return new Promise((resolve) => {
            gates.set(url, () => resolve({
                ok: true,
                status: 200,
                blob: async () => {
                    log.push({ type: 'read', url });
                    return new Blob(['x']);
                },
            }));
        });
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const release = async (url) => {
        await settle();
        const open = gates.get(url);
        assert.ok(open, `${url} was requested`);
        gates.delete(url);
        open();
        await settle();
    };
    return { fetchImpl, log, release, settle };
}

await check('stop(): the request in flight finishes, nothing queued starts, no asset loads again, a later warm() warms data afresh', async () => {
    // The game starts while the chunk downloads: no worklet, no car after it.
    const chunk = gatedFetchStub();
    const prefetcher = prefetcherWith({ fetchImpl: chunk.fetchImpl, nav: FOUR_G(), canRunGame: () => true });
    const started = prefetcher.warm('monza', INTENT);
    await chunk.release('/game-tracks/monza.json');
    await chunk.release('/game-ghosts/monza.json');
    await chunk.settle();
    assert.deepEqual(urlsOf(chunk.log).at(-1), URLS.chunk, 'the chunk is in flight');
    prefetcher.stop();
    await chunk.release(URLS.chunk);
    assert.deepEqual(await started, { track: true, ghost: true, chunk: true, worklet: false, car: false });
    assert.deepEqual(steps(chunk.log), [
        'fetch /game-tracks/monza.json', 'read /game-tracks/monza.json',
        'fetch /game-ghosts/monza.json', 'read /game-ghosts/monza.json',
        // Not aborted: the game's own request may be reading from this one.
        `fetch ${URLS.chunk}`, `read ${URLS.chunk}`,
    ]);

    // Back in the lobby after the run: a hover warms data, a stopped slug
    // starts over, and no intent ever loads an asset again (no probe either).
    let probes = 0;
    const after = gatedFetchStub();
    const back = prefetcherWith({
        fetchImpl: after.fetchImpl,
        nav: FOUR_G(),
        canRunGame: () => {
            probes++;
            return true;
        },
    });
    const track = back.warm('spa');
    await after.settle();
    back.stop();
    back.stop();
    await after.release('/game-tracks/spa.json');
    assert.deepEqual(await track, { track: true, ghost: false }, 'no ghost after the track once stopped');
    assert.deepEqual(urlsOf(after.log), ['/game-tracks/spa.json']);
    const again = back.warm('spa', INTENT);
    await after.release('/game-tracks/spa.json');
    await after.release('/game-ghosts/spa.json');
    assert.deepEqual(await again, { track: true, ghost: true }, 'the stopped slug warms afresh, data only');
    assert.equal(probes, 0, 'stop() rules the assets out before the probe');
    assert.deepEqual(urlsOf(after.log), ['/game-tracks/spa.json', '/game-tracks/spa.json', '/game-ghosts/spa.json']);

    // stop() before any warm-up: data still warms on a later call, the assets never do.
    const early = fetchStub();
    const idle = prefetcherWith({ fetchImpl: early.fetchImpl, nav: FOUR_G(), canRunGame: () => true });
    assert.equal(idle.stop(), undefined);
    assert.deepEqual(await idle.warm('baku', INTENT), { track: true, ghost: true });
    assert.deepEqual(urlsOf(early.log), ['/game-tracks/baku.json', '/game-ghosts/baku.json']);

    // The plain functions ask `wanted` before each request; only a real true goes on.
    for (const wanted of [() => false, () => 'yes', () => {
        throw new Error('wanted');
    }]) {
        const stub = fetchStub();
        assert.deepEqual(await prefetchGame({ slug: 'monza', fetchImpl: stub.fetchImpl, wanted }), { track: false, ghost: false }, String(wanted));
        assert.deepEqual(await prefetchAssets({ urls: URLS, fetchImpl: stub.fetchImpl, wanted }), { chunk: false, worklet: false, car: false }, String(wanted));
        assert.equal(stub.log.length, 0, `${wanted}: nothing requested`);
    }
    const once = fetchStub();
    let left = 1;
    assert.deepEqual(await prefetchAssets({ urls: URLS, fetchImpl: once.fetchImpl, wanted: () => left-- > 0 }), { chunk: true, worklet: false, car: false });
    assert.deepEqual(urlsOf(once.log), [URLS.chunk]);
    const ignored = fetchStub();
    assert.deepEqual(await prefetchGame({ slug: 'monza', fetchImpl: ignored.fetchImpl, wanted: 'no' }), { track: true, ghost: true }, 'a wanted that is no function is no gate');
});

await check('never import() or modulepreload; page-only; no game module imports it', () => {
    const source = readFileSync(join(root, 'resources/js/game/lobbyPrefetch.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /^\s*import\b/m, 'no static imports: three.js and the game stay out of the page');
    assert.doesNotMatch(code, /\bimport\s*\(/, 'no dynamic import: a failed one is cached for the page and fails „Карай“');
    assert.doesNotMatch(code, /modulepreload|importGame|createElement/, 'no module preload of any kind');
    assert.doesNotMatch(code, /\b(window|document|navigator|location)\b/, 'nothing read from globals but fetch, and only when called');

    // The page passes no importer and never opts into a chunk import.
    const page = readPage();
    const call = page.match(/createLobbyPrefetcher\(\{[\s\S]*?\}\)/)?.[0] ?? '';
    assert.ok(call !== '', 'Index.vue builds the prefetcher');
    assert.doesNotMatch(call, /importGame|withChunk:\s*true/);

    const dir = join(root, 'resources/js/game');
    // naturePrefetch.js is the page's too (nature-prefetch-selftest).
    for (const file of readdirSync(dir).filter((entry) => entry.endsWith('.js') && entry !== 'naturePrefetch.js')) {
        const imports = /['"`][^'"`\n]*\/lobbyPrefetch(?:\.js)?['"`]/.test(readFileSync(join(dir, file), 'utf8'));
        assert.equal(imports, false, `resources/js/game/${file} must not import the page-only lobbyPrefetch.js`);
    }
});

await check('the URLs the server hands over are the ones the game requests', () => {
    // The car: carModel.js MODEL_URL is the generated boot URL, a same-origin
    // path with the GLB's content hash; the server reads the same string.
    const carModel = readFileSync(join(root, 'resources/js/game/carModel.js'), 'utf8');
    assert.match(carModel, /^import \{ PADOK_CAR_BOOT \} from '\.\/carBoot\.generated\.js';$/m);
    assert.match(carModel, /^export const MODEL_URL = PADOK_CAR_BOOT\.url;$/m, 'MODEL_URL is the boot URL, never a literal');
    assert.match(PADOK_CAR_BOOT.url, /^\/game-models\/padok-car\.glb\?v=[0-9a-f]{8}$/, 'a same-origin path the warm-up accepts');
    const service = readFileSync(join(root, 'app/Services/Game/GameLobbyAssets.php'), 'utf8');
    const pattern = service.match(/CAR_URL_PATTERN = '#(.+)#';/)?.[1];
    assert.ok(pattern, 'GameLobbyAssets::CAR_URL_PATTERN');
    const boot = readFileSync(join(root, 'resources/js/game/carBoot.generated.js'), 'utf8');
    assert.equal(boot.match(new RegExp(pattern))?.[1], PADOK_CAR_BOOT.url, 'the service finds the boot URL in the generated file');

    // The worklet: imported with ?url, so the build names it in the manifest
    // under its source path (GameLobbyAssets::WORKLET_ENTRY).
    const sources = ['Game.js', 'sound.js'].map((file) => readFileSync(join(root, 'resources/js/game', file), 'utf8')).join('\n');
    assert.match(sources, /^import \w+ from '\.\/engineWorklet\.js\?url';$/m);
    assert.ok(service.includes("WORKLET_ENTRY = 'resources/js/game/engineWorklet.js'"), 'the service looks the worklet up under its source path');
    assert.ok(service.includes("PAGE_ENTRY = 'resources/js/Pages/Game/Index.vue'"), 'and the Game chunk among the game page’s dynamic imports');
});

console.log(`Lobby prefetch: ${checks} checks passed.`);
