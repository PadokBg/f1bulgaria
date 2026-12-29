/**
 * Lobby prefetch: while the player reads the lobby, warm the HTTP cache with
 * what „Карай“ asks for first, so the first start on a phone waits for less
 * network.
 *
 * - Data, warm(slug): the track JSON and the official ghost of a track (the
 *   featured one while the lobby is read, a card on a mouse hover or a
 *   keyboard focus).
 * - Assets, warm(slug, {intent: true}): also the Game chunk, the engine
 *   worklet and the car model, once per page, when the page decides the
 *   visitor is staying (3 s in the lobby with no track chosen, Index.vue),
 *   only on 4G or where the browser does not say (assetWarmupAllowed), and
 *   only where the page's own WebGL probe says the game can run
 *   (`canRunGame`, asked last: it may create a context).
 *
 * Plain fetch() only, never import() or modulepreload: the browser caches a
 * failed dynamic import() for the rest of the page's life (Chrome 153, a
 * dropped request or a 503: the second import() fails without touching the
 * network), so a chunk import that failed here, on a phone that lost signal
 * in the lobby, would fail „Карай“ too. A failed fetch() leaves nothing
 * behind. One that arrived serves the game's own request from the HTTP
 * cache, but only under the exact URL the game asks for, so the page passes
 * the server's (GameController lobbyAssets: the Vite manifest's files and the
 * car's generated boot URL). It pays off fully with the immutable cache
 * headers of docs/nginx-padok-assets.conf.
 *
 * Everything is low priority, one request at a time, best effort: a failure
 * here only means the game downloads the file itself later. No call throws.
 * „Карай“ stops the queue (stop()): from then on the game asks for its files
 * itself, at high priority, and a warm-up request issued after it would only
 * queue a low-priority duplicate behind the game's own (WebKit may download
 * it twice). The request in flight is left alone: the game's may be reading
 * from it.
 *
 * Page-only: no imports, nothing touched at module load (SSR renders the
 * page). app.js imports prefetchAllowed, so this module ships in the site's
 * entry chunk: every byte here is paid on every page.
 */

const SLUG = /^[a-z0-9_-]{1,64}$/;
const LOW_PRIORITY = Object.freeze({ priority: 'low' });
/** The order of the warm-up: the chunk „Карай“ imports first, then the small worklet, then the car. */
const ASSETS = Object.freeze(['chunk', 'worklet', 'car']);

/**
 * Whether prefetching is welcome on this connection: not with Data Saver,
 * not on 2G, not offline. Without a navigator (SSR) it is not.
 *
 * @param {Navigator|{onLine?: boolean, connection?: {saveData?: boolean, effectiveType?: string}}|null} nav
 * @returns {boolean}
 */
export function prefetchAllowed(nav) {
    try {
        if (!nav || typeof nav !== 'object') {
            return false;
        }
        if (nav.onLine === false) {
            return false;
        }
        const connection = nav.connection;
        if (connection?.saveData === true) {
            return false;
        }
        const type = connection?.effectiveType;
        return type !== 'slow-2g' && type !== '2g';
    } catch {
        return false;
    }
}

/**
 * Whether the asset warm-up (about 1.2 MB, also for visitors who never
 * drive) is welcome: where prefetchAllowed says yes, on 4G or where the
 * browser does not report the connection (Safari, Firefox).
 *
 * @param {Navigator|object|null} nav
 * @returns {boolean}
 */
export function assetWarmupAllowed(nav) {
    try {
        const type = nav?.connection?.effectiveType;
        return prefetchAllowed(nav) && (typeof type !== 'string' || type === '4g');
    } catch {
        return false;
    }
}

/**
 * Fetches the track JSON, then the ghost JSON.
 *
 * @param {{slug: string, fetchImpl?: (url: string, init?: object) => Promise<Response>,
 *          wanted?: () => boolean}} options
 *        wanted: asked before each request; anything but a true starts no more
 * @returns {Promise<{track: boolean, ghost: boolean}>} true when that file arrived
 */
export async function prefetchGame({ slug, fetchImpl, wanted } = {}) {
    const result = { track: false, ghost: false };
    try {
        if (typeof slug !== 'string' || !SLUG.test(slug)) {
            return result;
        }
        const request = requester(fetchImpl);
        result.track = await warm(request, `/game-tracks/${slug}.json`, wanted);
        result.ghost = await warm(request, `/game-ghosts/${slug}.json`, wanted);
    } catch {
        // A hostile stub or a browser quirk: whatever is set in result stands.
    }
    return result;
}

/**
 * Fetches the Game chunk, the engine worklet and the car model, one at a
 * time. Only a same-origin path ('/x', never '//host' or 'https://…') is
 * fetched.
 *
 * @param {{urls?: {chunk?: string|null, worklet?: string|null, car?: string|null}|null,
 *          fetchImpl?: (url: string, init?: object) => Promise<Response>,
 *          wanted?: () => boolean}} options
 *        wanted: as in prefetchGame
 * @returns {Promise<{chunk: boolean|null, worklet: boolean|null, car: boolean|null}>}
 *          true when the file arrived, false when it did not (or was no longer
 *          wanted), null without a usable URL
 */
export async function prefetchAssets({ urls, fetchImpl, wanted } = {}) {
    const result = { chunk: null, worklet: null, car: null };
    try {
        const request = requester(fetchImpl);
        for (const name of ASSETS) {
            const url = assetUrl(urls, name);
            if (url !== null) {
                result[name] = await warm(request, url, wanted);
            }
        }
    } catch {
        // As in prefetchGame: best effort.
    }
    return result;
}

/**
 * Once per page load: each slug's data once, and the assets after that
 * slug's data, on the first intent that every gate lets through. A warm-up
 * that started is never retried; one a gate stopped can run on a later
 * intent. Nothing at all where prefetchAllowed says no (checked on every
 * call: the connection can change).
 *
 * stop(), when the game starts: nothing queued starts any more and the
 * assets never load from here again (the game has asked for them). A later
 * warm(slug), a card hovered in the lobby after the run, warms that slug's
 * data afresh.
 *
 * @param {{fetchImpl?: Function, nav?: object|null, chunkUrl?: string|null,
 *          workletUrl?: string|null, carUrl?: string|null, canRunGame?: (() => boolean)|null}} options
 *        chunkUrl, workletUrl, carUrl: the server's lobbyAssets; without a
 *        usable one no asset loads
 *        canRunGame: the page's WebGL verdict; without a real true no asset loads
 * @returns {{warm: (slug: string, options?: {intent?: boolean}|null) => Promise<object|null>, stop: () => void}}
 */
export function createLobbyPrefetcher({ fetchImpl, nav = null, chunkUrl = null, workletUrl = null, carUrl = null, canRunGame = null } = {}) {
    const warmed = new Map();
    const urls = { chunk: chunkUrl, worklet: workletUrl, car: carUrl };
    let assetsDone = false;
    // stop() moves it on: every chain started before asks for no more files.
    let generation = 0;
    const current = () => {
        const mine = generation;
        return () => mine === generation;
    };

    return {
        warm(slug, options = null) {
            if (typeof slug !== 'string' || !SLUG.test(slug) || !prefetchAllowed(nav)) {
                return Promise.resolve(null);
            }
            if (!warmed.has(slug)) {
                warmed.set(slug, prefetchGame({ slug, fetchImpl, wanted: current() }));
            }
            const data = warmed.get(slug);
            if (assetsDone || !intended(options) || !ASSETS.some((name) => assetUrl(urls, name) !== null)
                || !assetWarmupAllowed(nav) || !verdict(canRunGame)) {
                return data;
            }
            assetsDone = true;
            const wanted = current();
            const assets = data.then(() => prefetchAssets({ urls, fetchImpl, wanted }));
            return Promise.all([data, assets]).then(([files, heavy]) => ({ ...files, ...heavy }));
        },
        stop() {
            generation++;
            assetsDone = true;
            // A stopped slug may lack its ghost: a later warm() starts it over.
            warmed.clear();
        },
    };
}

function intended(options) {
    try {
        return options?.intent === true;
    } catch {
        return false;
    }
}

/** The page's verdict, only a real true; a missing or throwing probe is a no. */
function verdict(canRunGame) {
    try {
        return typeof canRunGame === 'function' && canRunGame() === true;
    } catch {
        return false;
    }
}

/** urls[name] when it is a same-origin path, else null (a hostile getter included). */
function assetUrl(urls, name) {
    try {
        const url = urls?.[name];
        return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : null;
    } catch {
        return null;
    }
}

/**
 * One low-priority GET, read to the end: only a complete response lands in
 * the HTTP cache. The body itself is dropped. Nothing is requested once
 * `wanted` (when given) says anything but true; `signal` ends it half way.
 * naturePrefetch.js fetches with it too.
 *
 * @returns {Promise<boolean>} Whether the file arrived; never rejects
 */
export async function warm(request, url, wanted, signal) {
    try {
        if (request === null || (typeof wanted === 'function' && wanted() !== true)) {
            return false;
        }
        const response = await request(url, signal ? { ...LOW_PRIORITY, signal } : LOW_PRIORITY);
        if (!response || response.ok !== true) {
            return false;
        }
        if (typeof response.blob === 'function') {
            await response.blob();
        } else if (typeof response.arrayBuffer === 'function') {
            await response.arrayBuffer();
        }
        return true;
    } catch {
        return false;
    }
}

/** The page's fetch, else the global one (looked up only when called), else none. */
export function requester(fetchImpl) {
    if (typeof fetchImpl === 'function') {
        return fetchImpl;
    }
    return typeof globalThis.fetch === 'function' ? (url, init) => globalThis.fetch(url, init) : null;
}
