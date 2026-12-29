/**
 * Step 7 W3a D7-7 (lead ruling LD-8): when the cockpit chunk is fetched,
 * built and compiled. Pure: Game.js keeps one record (createCockpitLoad) and
 * does the work (the import, the build, the compile); these functions only
 * move the record and decide. No imports, no allocation after creation.
 *
 * - Eager (an onboard start, and every caller that passes no cockpitLoad):
 *   the constructor fetches the chunk and builds the cockpit as soon as it
 *   lands, before the warm-up, so its programs link behind the loading
 *   screen (W2.1, unchanged).
 * - Lazy (a chase start): nothing of the cockpit before `ready`. After
 *   „Карай“ one idle callback fetches the chunk (cockpitPrefetchDue). The
 *   cockpit is built, hidden, only at a calm moment or when the player asks
 *   for onboard (cockpitBuildDue): building it is one long main-thread task,
 *   0.07-0.23 s on the 2020 laptop's CPU (node, canvas painting not
 *   included; ckp/tools/build-cost.mjs), which mid-lap would be a stutter.
 *   Its programs then compile asynchronously; until they are ready the
 *   onboard view waits (cockpitWaits) and the player keeps chase.
 * - Step 7 W3a CKP-2 (lead ruling LD-A31): then its first draw, where its
 *   textures and buffers upload (18-27 ms of CPU on the lab's first onboard
 *   frame before CKP-2), happens hidden on the next calm frame, as the build
 *   does (cockpitUploadDue), and only after that frame is it ready. An
 *   onboard request on a frame that is not calm (a timed lap) takes it as it
 *   is: the switch frame's own draw uploads, as before CKP-2, and no other
 *   frame of the lap does (cockpitWaits).
 * - A failed fetch: chase goes on, and the next request for onboard (or one
 *   standing at the failure) fetches once more, under a new URL
 *   (cockpitRetrySpecifier): the browser keeps a failed import() for the
 *   page's life (lobbyPrefetch.js). The second failure, or a build that
 *   throws, ends the cockpit for the session (Game #dropCockpit).
 */

/** Nothing in flight: never fetched, or the first fetch failed. */
export const COCKPIT_IDLE = 0;
export const COCKPIT_FETCHING = 1;
/** The chunk's exports are in hand; the cockpit is not built yet. */
export const COCKPIT_FETCHED = 2;
/** Built, hidden; its programs are compiling. */
export const COCKPIT_BUILT = 3;
/** Step 7 W3a CKP-2: compiled, still hidden; its first draw (the upload) is due. */
export const COCKPIT_COMPILED = 4;
/** The onboard view can show on the next frame. */
export const COCKPIT_READY = 5;
/** Fetches per session: the first and one retry. */
export const COCKPIT_FETCHES = 2;

/**
 * @typedef {object} CockpitLoad
 * @property {boolean} lazy The chase start's lazy load (LD-8)
 * @property {number} stage COCKPIT_IDLE … COCKPIT_READY
 * @property {number} failures Failed fetches so far
 * @property {boolean} wanted The player's live camera choice is onboard
 * @property {string|null} replay The replay camera last asked for (an onboard one waits as the live one does)
 * @property {object|null} module The chunk's exports, once fetched
 */

/**
 * @param {unknown} mode Game's options.cockpitLoad: 'lazy' for a chase start; anything else is eager
 * @returns {CockpitLoad}
 */
export function createCockpitLoad(mode) {
    return { lazy: mode === 'lazy', stage: COCKPIT_IDLE, failures: 0, wanted: false, replay: null, module: null };
}

/**
 * Whether the onboard view has to wait (the player keeps chase meanwhile): a
 * lazy or a retried cockpit that is not built, compiled and drawn yet. The
 * eager first fetch never waits: the warm-up holds `ready` for it, as before
 * D7-7. Step 7 W3a CKP-2 (LD-A31): asked for on a frame that is not calm, a
 * compiled cockpit is taken as it is, ready now: the switch frame's own draw
 * uploads it, no later than before CKP-2, and never another frame of a timed
 * lap (cockpitUploadDue waits for a calm one).
 *
 * @param {CockpitLoad} load
 * @param {boolean} calm Game #cockpitCalm(): nothing is timed or racing
 * @returns {boolean}
 */
export function cockpitWaits(load, calm) {
    if (load.stage === COCKPIT_COMPILED && !calm) {
        load.stage = COCKPIT_READY;
    }
    return (load.lazy || load.failures > 0) && load.stage !== COCKPIT_READY;
}

/**
 * Step 7 W3a CKP-2 (LD-A31), once a frame while the cockpit is compiled (Game
 * #render, before the frame's own draw). True on a calm frame, the build's
 * own moments (#cockpitCalm): Game draws the scene once with the hidden
 * cockpit shown, into the scene's own target, so its textures and buffers
 * upload there, and it is ready after that frame. On a frame that is not
 * calm a standing onboard choice takes it as it is (cockpitWaits); otherwise
 * it waits for a calm frame or a request.
 *
 * @param {CockpitLoad} load
 * @param {boolean} calm
 * @returns {boolean}
 */
export function cockpitUploadDue(load, calm) {
    if (load.wanted) {
        cockpitWaits(load, calm);
    }
    return load.stage === COCKPIT_COMPILED && calm;
}

/**
 * The lazy start's one prefetch, on the first idle callback after „Карай“:
 * not once anything else started a fetch, and never after a failure (the
 * retry waits for the player's next request).
 *
 * @param {CockpitLoad} load
 * @returns {boolean}
 */
export function cockpitPrefetchDue(load) {
    return load.lazy && load.stage === COCKPIT_IDLE && load.failures === 0;
}

/**
 * Whether a request for onboard starts a fetch now: nothing in flight or in
 * hand, and a fetch left.
 *
 * @param {CockpitLoad} load
 * @returns {boolean}
 */
export function cockpitFetchDue(load) {
    return load.stage === COCKPIT_IDLE && load.failures < COCKPIT_FETCHES;
}

/**
 * The fetch landed. True when the cockpit is built at once: the eager
 * constructor's first fetch (before the warm-up, as before D7-7). Otherwise
 * it waits for cockpitBuildDue.
 *
 * @param {CockpitLoad} load
 * @param {object} module The chunk's exports
 * @returns {boolean}
 */
export function cockpitLanded(load, module) {
    load.module = module;
    load.stage = COCKPIT_FETCHED;
    return !load.lazy && load.failures === 0;
}

/**
 * A fetch failed. True when it was the last one allowed: the cockpit is over
 * for the session.
 *
 * @param {CockpitLoad} load
 * @returns {boolean}
 */
export function cockpitFetchFailed(load) {
    load.failures++;
    load.stage = COCKPIT_IDLE;
    load.module = null;
    return load.failures >= COCKPIT_FETCHES;
}

/**
 * Whether a fetched cockpit is built now: at a calm moment (Game: nothing is
 * timed or racing, see #cockpitCalm) or because the player asked for it.
 *
 * @param {CockpitLoad} load
 * @param {boolean} calm
 * @returns {boolean}
 */
export function cockpitBuildDue(load, calm) {
    return load.stage === COCKPIT_FETCHED && (calm || load.wanted);
}

/** The cockpit chunk's dynamic import, in the loader's source text (built: the hashed file, dev: the module). */
const CHUNK_IMPORT = /\bimport\(\s*(["'`])([^"'`]*cockpitChunk[^"'`]*)\1\s*\)/;

/**
 * The retry's specifier: the chunk the loader imports, with a query that
 * makes it a new module-map entry (the failed one stays failed for the
 * page's life), so the browser asks the network again. Its own imports keep
 * their URLs, so they resolve to the modules already loaded. Read from the
 * loader's source text (Function.prototype.toString), where the build has
 * replaced './cockpitChunk.js' with the hashed chunk; null when the text
 * names none (then the retry re-imports, and may meet the cached failure).
 *
 * @param {string} loaderSource String(the loader), e.g. `()=>Kn(()=>import("./cockpitChunk-qLDy9nmG.js"),…)`
 * @param {number} attempt 1 for the first retry
 * @returns {string|null} e.g. './cockpitChunk-qLDy9nmG.js?retry=1'
 */
export function cockpitRetrySpecifier(loaderSource, attempt) {
    const match = CHUNK_IMPORT.exec(String(loaderSource));
    return match ? `${match[2]}${match[2].includes('?') ? '&' : '?'}retry=${attempt}` : null;
}
