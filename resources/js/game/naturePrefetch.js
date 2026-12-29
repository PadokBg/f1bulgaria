/**
 * The nature's files, fetched while the player stands in the lobby: those of
 * the circuit in front of him, for the nature this device will really draw, so
 * „Карай“ finds them in the browser's cache (a phone 105 to 260 KB, High and
 * Ultra 2.2 to 3.6 MB). It follows lobbyPrefetch.js: that one brings what
 * every start needs (the Game chunk, the worklet, the car), then this one.
 *
 * - One file at a time, low priority, the first and smallest ones first.
 * - Another circuit: the old one's queue ends once the new one has been in
 *   front of the player for DWELL_MS and the page is idle (a mouse on its way
 *   over the cards fetches nothing); a file under way that the new one needs
 *   too goes on, any other is broken off. A visit warms so many circuits and
 *   no more (`circuits`).
 * - „Карай“ (stop): no request after it. The file under way is left alone if
 *   the pressed circuit needs it: the game's own request joins it.
 * - Nothing with Data Saver, below 4G, offline (assetWarmupAllowed), and
 *   nothing new while the tab is hidden.
 *
 * Plain fetch(), read to the end: the game asks with fetch() and with
 * ImageLoader (an <img crossorigin="anonymous">), all of them GET, cors and
 * same-origin credentials, which is one entry of the HTTP cache. A
 * <link rel="preload"> would need the right `as` for each, and one that the
 * page does not use soon is dropped. Nothing is decoded ahead: a phone's
 * pictures are 7 to 8 MB as pixels, High's 70 to 80, the game's <img> could
 * not take a bitmap over and would decode again, and it decodes off the main
 * thread already.
 *
 * Page-only: no game module imports it, nothing is touched at module load.
 */

import { circuitFor, frontsFor, lessNatureFor, realNatureFor } from './circuits.js';
import { assetWarmupAllowed, requester, warm } from './lobbyPrefetch.js';
import { frontUrls, lightGroundUrl, lightSkyUrl, lightStandsUrls, lightUrl, packUrl, peopleUrl } from './natureFiles.js';

/** How long a circuit stands in front of the player before its files are asked for, milliseconds. */
const DWELL_MS = 600;

/** The longest wait for an idle page after that. */
const IDLE_MS = 2000;

const row = (open, wood, light = 'ground sky') => ({ ground: [open, wood], light });

/**
 * What a circuit's nature loads, by its line (nature/<pack>.js, lightNatureData.js; nature-prefetch-selftest holds them
 * together): the open ground and the floor under the trees; `light`: which of its pictures the light nature takes too, the
 * grounds (none on a paved or sandy circuit or at night) and the sky (none at night). The pack is circuits.js `nature`.
 *
 * @type {Record<string, {ground: string[], light: string}>}
 */
const NATURE = {
    monza: row('broad/park-grass', 'broad/leaf-floor'),
    spa: row('wood/meadow', 'wood/forest-floor'),
    silverstone: row('broad/july-meadow', 'broad/park-grass'),
    monaco: row('dry/summer-grass', 'dry/pine-floor', 'sky'),
    suzuka: row('broad/park-grass', 'broad/leaf-floor'),
    red_bull_ring: row('broad/park-grass', 'wood/forest-floor'),
    zandvoort: row('sand/dune-grass', 'sand/dune-sand'),
    interlagos: row('palm/tropical', 'palm/mulch'),
    bahrain: row('sand/desert-gravel', 'sand/dune-sand', ''),
    jeddah: row('palm/lawn', 'palm/mulch', ''),
    albert_park: row('palm/lawn', 'palm/mulch'),
    shanghai: row('broad/park-grass', 'broad/leaf-floor'),
    miami: row('palm/lawn', 'palm/mulch'),
    imola: row('broad/park-grass', 'broad/leaf-floor'),
    catalunya: row('dry/summer-grass', 'dry/pine-floor'),
    villeneuve: row('broad/park-grass', 'broad/leaf-floor'),
    hungaroring: row('broad/july-meadow', 'broad/leaf-floor'),
    baku: row('dry/summer-grass', 'dry/pine-floor', 'sky'),
    marina_bay: row('palm/lawn', 'palm/mulch', ''),
    americas: row('dry/summer-grass', 'dry/stony-earth'),
    rodriguez: row('palm/tropical', 'palm/mulch'),
    vegas: row('palm/lawn', 'palm/mulch', ''),
    losail: row('sand/desert-gravel', 'sand/dune-sand', ''),
    yas_marina: row('palm/lawn', 'palm/mulch', ''),
};

/** What „Авто“ starts from (Game.js `quality`); the page's preset lies over it. */
const AUTO = Object.freeze({ adaptive: true, postFx: true, shadows: 'high', csmQuality: 'auto' });

/**
 * What Auto has learnt on this device, as Game.js will read it (qualityGovernor.js createQualityMemory: `stage`, `known`).
 * Only the reading: the whole governor would be 3 KB more on the page. The selftest asks both the same.
 *
 * @param {{gpu?: string|null, width: number, height: number, dpr: number}} device
 * @param {Storage|object|null} storage
 * @param {number} now
 * @returns {{stage: number, known: boolean}}
 */
export function peekQuality({ gpu = null, width, height, dpr }, storage, now) {
    try {
        const { v, e } = JSON.parse(storage.getItem('padok-game-quality'));
        const { s, t, l, j } = (v === 3 && e[`${gpu}:${Math.round(Math.log2(Math.max(1, width * height * dpr * dpr) || 1) * 2)}`]) || {};
        const within = (at, days) => now - at >= 0 && now - at <= days * 864e5;
        const counts = (records, days) => Object.values(records ?? {}).some((r) => r?.ms >= 4 && r.ms <= 250
            && [r.scale, r.ref].every((x) => x >= 0.65 && x <= 1) && within(r.t, days));
        const stage = s > 0 && s < 3 && within(t, 3) ? s : 0;

        return { stage: Math.floor(stage), known: stage > 0 || counts(l, 7) || counts(j, 3) };
    } catch {
        return { stage: 0, known: false };
    }
}

/**
 * The addresses of the nature that a start would load, first and smallest first; none for the rescue look and without
 * visuals v2. The questions are Game.js's: realNatureFor, and the light nature (lightNature.js) for everybody else.
 *
 * @param {string} slug
 * @param {{lowPower: boolean, visualsV2: boolean, quality?: object|null, memory?: {stage: number, known: boolean}}} session
 *        lowPower: isLowPowerDevice(); quality: the page's preset, null for „Авто“; memory: peekQuality
 * @returns {string[]}
 */
export function natureFilesFor(slug, { lowPower, visualsV2, quality: preset = null, memory = { stage: 0, known: false } }) {
    const line = NATURE[slug];
    const circuit = circuitFor(slug);
    const quality = { ...AUTO, ...preset };
    if (!line || !circuit.nature || visualsV2 !== true || quality.shadows === 'off') {
        return [];
    }
    const session = { lowPower, visualsV2, quality, qualityMemory: memory };
    const pack = (name) => packUrl(`${circuit.nature}/${name}`);
    const fronts = frontsFor(circuit, session) ? frontUrls(slug, circuit.atmosphere.night === true) : [];
    if (lessNatureFor(circuit, session)) {
        return [pack('plants.json'), ...line.ground.map(lightGroundUrl), ...fronts, pack('bark-m.webp'), pack('far.webp'), pack('plants.bin'), pack('foliage-m.webp'), ...lightStandsUrls(slug)];
    }
    if (realNatureFor(circuit, session)) {

        return [
            pack('plants.json'),
            ...line.ground.map((name) => packUrl(`${name}-n.webp`)),
            ...line.ground.map((name) => packUrl(`${name}.webp`)),
            peopleUrl('people-n'),
            pack('bark.webp'),
            pack('far.webp'),
            peopleUrl('people'),
            pack('plants.bin'),
            pack('foliage.webp'),
            ...fronts,
        ];
    }

    return [
        lightUrl(`${circuit.nature}/light.json`),
        lightUrl(`${circuit.nature}/light.webp`),
        ...(line.light.includes('ground') ? line.ground.map(lightGroundUrl) : []),
        ...(lowPower && line.light.includes('sky') ? [lightSkyUrl(slug)] : []),
        ...fronts,
        ...lightStandsUrls(slug),
    ];
}

/**
 * @param {{filesFor: (slug: string) => string[], circuits?: number, fetchImpl?: Function, nav?: object|null,
 *          page?: Document|object|null, clock?: object}} options
 *        filesFor: the addresses for this device, asked when the fetching starts
 *        circuits: so many a visit
 *        page: the document, for its visibility
 *        clock: setTimeout, clearTimeout and, where the browser has them, requestIdleCallback and cancelIdleCallback
 * @returns {{open: (slug: string) => void, choose: (slug: string) => void, stop: (slug?: string|null) => void}}
 *          open: what every start needs is here, the nature may follow (the circuit chosen meanwhile, else this one)
 */
export function createNaturePrefetcher({ filesFor, circuits = 2, fetchImpl, nav = null, page = null, clock = globalThis }) {
    const arrived = new Set();
    const visited = new Set();
    let opened = false;
    let chosen = null;
    /** Every start and every stop moves it on: an older queue asks for nothing more. */
    let turn = 0;
    /** The file under way: {url, controller, done}. */
    let flight = null;
    let cancelWait = () => {};

    const files = (slug) => {
        try {
            return filesFor(slug);
        } catch {
            return [];
        }
    };
    const breakOff = (wanted) => {
        if (flight && !wanted.includes(flight.url)) {
            flight.controller.abort();
        }
    };
    const visible = () => (page?.visibilityState !== 'hidden' ? null : new Promise((resolve) => {
        const seen = () => {
            if (page.visibilityState !== 'hidden') {
                page.removeEventListener('visibilitychange', seen);
                resolve();
            }
        };
        page.addEventListener('visibilitychange', seen);
    }));
    const get = (url) => {
        const controller = new AbortController();
        const mine = { url, controller };
        flight = mine;
        mine.done = warm(requester(fetchImpl), url, undefined, controller.signal).then((here) => {
            if (here) {
                arrived.add(url);
            }
            if (flight === mine) {
                flight = null;
            }
        });

        return mine.done;
    };
    const launch = async (slug) => {
        const queue = files(slug);
        if (queue.length === 0 || (!visited.has(slug) && visited.size >= circuits)) {
            return;
        }
        const mine = ++turn;
        breakOff(queue);
        await flight?.done;
        for (const url of queue) {
            await visible();
            if (mine !== turn || !assetWarmupAllowed(nav)) {
                return;
            }
            if (!arrived.has(url)) {
                visited.add(slug);
                await get(url);
            }
        }
    };
    const choose = (slug) => {
        chosen = slug;
        if (!opened) {
            return;
        }
        cancelWait();
        const idle = typeof clock.requestIdleCallback === 'function';
        let handle = null;
        const timer = clock.setTimeout(() => {
            if (idle) {
                handle = clock.requestIdleCallback(() => void launch(slug), { timeout: IDLE_MS });
            } else {
                void launch(slug);
            }
        }, DWELL_MS);
        cancelWait = () => {
            clock.clearTimeout(timer);
            if (handle !== null) {
                clock.cancelIdleCallback(handle);
            }
        };
    };

    return {
        choose,
        open(slug) {
            opened = true;
            choose(chosen ?? slug);
        },
        stop(slug = null) {
            cancelWait();
            turn++;
            chosen = null;
            // The game has asked for what every start needs: a card hovered after the run may go on from there.
            opened = true;
            if (flight) {
                breakOff(slug === null ? [] : files(slug));
            }
        },
    };
}
