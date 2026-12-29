/**
 * The nature's files in the lobby (naturePrefetch.js, natureFiles.js):
 *
 * - on all 24 circuits the addresses of a phone, a Low desktop and of High are
 *   exactly those the game's own loaders ask for (loadLightNature with
 *   three's ImageLoader, loadNature, loadPeople), and with the same mode: GET,
 *   cors, no other credentials than the browser's own;
 * - each ?v= is the hash of its files;
 * - who gets which: the page's answer against the game's own rules
 *   (clampLowPowerQuality, clampAdaptiveQuality, resolveRenderTier,
 *   lightNatureFor, realNatureFor) over every preset, device and memory;
 *   peekQuality against createQualityMemory;
 * - the clock: nothing before open(), the dwell and the idle page; one file at
 *   a time at low priority; a change of circuit breaks off what the new one
 *   does not need and never fetches a file twice; the press; a hidden tab;
 *   Data Saver, 2G, 3G, offline; so many circuits a visit; a failed file.
 *
 *   node scripts/game/nature-prefetch-selftest.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';

import { CIRCUITS, circuitFor, lessNatureFor, realNatureFor } from '../../resources/js/game/circuits.js';
import { loadPits } from '../../resources/js/game/realPits.js';
import { loadStands } from '../../resources/js/game/realStands.js';
import { lightNatureFor, loadLightNature } from '../../resources/js/game/lightNature.js';
import { frontUrls, LIGHT_STANDS, lightUrl, packUrl, peopleUrl, PLAIN_PITS } from '../../resources/js/game/natureFiles.js';
import { createNaturePrefetcher, natureFilesFor, peekQuality } from '../../resources/js/game/naturePrefetch.js';
import { lessOf, loadNature, natureLine } from '../../resources/js/game/natureSession.js';
import { GOVERNOR_MEMORY_VERSION, createQualityMemory, qualityMemoryKey } from '../../resources/js/game/qualityGovernor.js';
import { loadPeople } from '../../resources/js/game/realPeople.js';
import { resolveRenderTier } from '../../resources/js/game/renderTier.js';

const game = (file) => new URL(`../../resources/js/game/${file}`, import.meta.url);
const ROOT = new URL('../../public/game-textures/real/', import.meta.url);
const SLUGS = Object.keys(CIRCUITS);
const PAGE = readFileSync(new URL('../../resources/js/Pages/Game/Index.vue', import.meta.url), 'utf8');
const literal = (name) => Function(`return (${PAGE.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n?\\});\\n`))[1]})`)();
const PRESETS = { auto: null, ...literal('QUALITY_PRESETS'), rescue: literal('SAFE_GRAPHICS') };
const PHONE = { lowPower: true, visualsV2: true };
const HIGH = { lowPower: false, visualsV2: true, quality: PRESETS.high };
const pathOf = (url) => url.replace('/game-textures/real/', '').replace('/game-textures/', '../').replace(/\?.*/, '');
const turns = async (count = 12) => {
    for (let k = 0; k < count; k++) {
        await new Promise((resolve) => setImmediate(resolve));
    }
};

let checks = 0;
async function check(name, test) {
    try {
        const said = await test();
        checks++;
        console.log(`✓ ${name}${said ? `: ${said}` : ''}`);
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
}

/** What the game's own loaders ask for while `run` works: [url, how]. */
async function askedBy(run) {
    const asked = [];
    const before = { fetch: globalThis.fetch, document: globalThis.document, createImageBitmap: globalThis.createImageBitmap };
    globalThis.fetch = async (url, init) => {
        asked.push([url, init === undefined ? 'fetch' : JSON.stringify(init)]);
        const file = new URL(pathOf(url), ROOT);

        return { ok: true, json: async () => JSON.parse(readFileSync(file)), arrayBuffer: async () => new ArrayBuffer(0), blob: async () => new Blob([]) };
    };
    globalThis.createImageBitmap = async () => ({ close() {} });
    globalThis.document = {
        createElement: () => ({ getContext: () => ({ fillRect() {} }) }),
        createElementNS: () => {
            const heard = {};

            return {
                addEventListener: (name, listener) => { heard[name] = listener; },
                removeEventListener() {},
                set src(url) {
                    asked.push([url, `img ${this.crossOrigin}`]);
                    queueMicrotask(() => heard.error?.call(this, new Error('no pictures in Node')));
                },
            };
        },
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
        await run();
        await turns();
    } finally {
        console.warn = warn;
        Object.assign(globalThis, before);
    }

    return asked;
}

await check('24 circuits: a phone, a Low desktop and High get the very requests of the game', async () => {
    const sizes = { phone: [], less: [], high: [] };
    const same = (mine, asked, what) => {
        assert.deepEqual([...mine].sort(), asked.map(([url]) => url).sort(), what);
        // fetch() without options and <img crossorigin="anonymous"> are both GET, cors, same-origin credentials.
        assert.ok(asked.every(([, how]) => how === 'fetch' || how === 'img anonymous'), `${what}: ${asked.map(([, how]) => how)}`);
        const bytes = mine.map((url) => statSync(new URL(pathOf(url), ROOT)).size);

        return bytes.reduce((sum, size) => sum + size, 0);
    };
    const stands = await askedBy(() => Promise.all([loadStands('small'), loadPits('small')]));
    const allOf = ({ settled, images }) => Promise.all([settled, ...images.values()]);
    for (const slug of SLUGS) {
        for (const phone of [true, false]) {
            const line = lightNatureFor(slug, { tier: phone ? 'P' : 'L', visualsV2: true });
            const mine = natureFilesFor(slug, phone ? PHONE : { ...HIGH, quality: PRESETS.low });
            const bytes = same(mine, [...await askedBy(() => allOf(loadLightNature(line, { slug, phone, night: circuitFor(slug).atmosphere.night === true }))), ...stands.slice(0, PLAIN_PITS.includes(slug) ? -1 : undefined)], `${slug} ${phone ? 'phone' : 'low'}`);
            assert.match(mine[0], /light\.json/, 'the list of the cards first');
            if (phone) {
                sizes.phone.push(bytes);
            }
        }
        const { nature } = circuitFor(slug);
        const line = natureLine((await import(game(`nature/${nature}.js`))).default[slug]);
        assert.ok(line.people, `${slug}: a line without people must not fetch them (naturePrefetch.js has no such row yet)`);
        const mine = natureFilesFor(slug, HIGH);
        const asked = await askedBy(async () => {
            await loadNature(line);
            await loadPeople(line.people);
        });
        // The map's houses: High wears the fronts by day where no real city stands; Montreal keeps the painted ones.
        const { atmosphere, realCity, paintedFronts } = circuitFor(slug);
        const fronts = frontUrls(slug, atmosphere.night === true);
        const plainHouses = atmosphere.night !== true && paintedFronts !== true && (!realCity || realCity.off === true);
        sizes.high.push(same(mine, [...asked, ...(plainHouses ? fronts.map((url) => [url, 'img anonymous']) : [])], `${slug} high`));
        const lighter = natureFilesFor(slug, { ...HIGH, quality: PRESETS.medium });
        sizes.less.push(same(lighter, [...await askedBy(() => loadNature(lessOf(line))), ...fronts.map((url) => [url, 'img anonymous']), ...stands.slice(0, PLAIN_PITS.includes(slug) ? -1 : undefined)], `${slug} medium`));
        assert.match(mine[0], /plants\.json/, 'the list of the plants first');
    }
    const span = (list, unit) => `${Math.round(Math.min(...list) / unit)} to ${Math.round(Math.max(...list) / unit)}`;

    return `a phone ${span(sizes.phone, 1e3)} KB, Medium ${span(sizes.less, 1e3)} KB, High ${span(sizes.high, 1e4)} hundredths of a MB`;
});

await check('every ?v= is the hash of its files', () => {
    const PACKS = ['wood', 'broad', 'palm', 'dry', 'sand'];
    const hashOf = (files, named) => {
        const hash = createHash('sha256');
        files.forEach((file) => (named ? hash.update(file) : hash).update(readFileSync(new URL(file, ROOT))));

        return hash.digest('hex').slice(0, 8);
    };
    const pack = PACKS.flatMap((folder) => readdirSync(new URL(folder, ROOT))
        .filter((name) => !/^light\.|^phone\.|-512\.webp$|\.txt$/.test(name)).map((name) => `${folder}/${name}`)).sort();
    assert.equal(packUrl('x'), `/game-textures/real/x?v=${hashOf(pack, true)}`, 'natureFiles.js PACK_V');
    assert.equal(peopleUrl('people'), `/game-textures/real/people/people.webp?v=${hashOf(['people/people.webp', 'people/people-n.webp'], false)}`, 'natureFiles.js PEOPLE_V');
    assert.match(lightUrl('x'), /^\/game-textures\/real\/x\?v=[0-9a-f]{8}$/, 'LIGHT_V: light-nature-selftest');
    for (const file of ['lightNature.js', 'natureSession.js', 'realPeople.js', 'naturePrefetch.js']) {
        assert.doesNotMatch(readFileSync(game(file), 'utf8'), /['"`]\/game-textures\/real|\?v=\$/, `${file}: the addresses are natureFiles.js's`);
    }
});

/** A function of Game.js that is not exported. */
const fromGame = (name) => Function('clamp', `return ${readFileSync(game('Game.js'), 'utf8').match(new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n\\}\\n`))[0].trim()}`)((v, low, high) => Math.min(high, Math.max(low, v)));

await check('who gets which: the game\'s own rules over every preset, device and memory', () => {
    const clampLowPowerQuality = fromGame('clampLowPowerQuality');
    const clampAdaptiveQuality = fromGame('clampAdaptiveQuality');
    const seen = {};
    for (const [preset, quality] of Object.entries(PRESETS)) {
        for (const lowPower of [true, false]) {
            for (const visualsV2 of [true, false]) {
                for (const memory of [{ stage: 0, known: false }, { stage: 0, known: true }, { stage: 1, known: true }, { stage: 2, known: true }]) {
                    // As Game's constructor: the defaults, the page's patch, the ceilings.
                    const own = { adaptive: true, postFx: !lowPower, shadows: lowPower ? 'low' : 'high', csmQuality: lowPower ? 'low' : 'auto', ao: false, particles: 1, dpr: 1, ...quality };
                    if (lowPower) {
                        clampLowPowerQuality(own);
                    }
                    const stage = own.adaptive === true && !lowPower ? memory.stage : 0;
                    clampAdaptiveQuality(own, stage);
                    const { tier } = resolveRenderTier({ lowPower, quality: own, autoStage: stage });
                    const session = { lowPower, visualsV2, quality: own, qualityMemory: memory };
                    const [real, less] = [realNatureFor, lessNatureFor].map((ask) => ask(circuitFor('monza'), session) !== null);
                    const expected = less ? 'less' : real ? 'real' : lightNatureFor('monza', { tier, visualsV2, real }) ? 'light' : 'none';
                    const files = natureFilesFor('monza', { lowPower, visualsV2, quality, memory });
                    const got = files.length === 0 ? 'none' : /light\.json/.test(files[0]) ? 'light' : files.some((url) => url.includes('-m.webp')) ? 'less' : 'real';
                    assert.equal(got, expected, JSON.stringify({ preset, lowPower, visualsV2, memory, tier }));
                    seen[got] = (seen[got] ?? 0) + 1;
                }
            }
        }
    }
    assert.ok(seen.real > 0 && seen.less > 0 && seen.light > 0 && seen.none > 0);
    assert.deepEqual(natureFilesFor('nowhere', PHONE), []);
    assert.deepEqual(natureFilesFor('toString', PHONE), []);

    return JSON.stringify(seen);
});

await check('peekQuality reads what createQualityMemory reads', () => {
    const device = { gpu: 'nvidia', width: 1920, height: 1080, dpr: 1.25 };
    const now = Date.UTC(2026, 11, 24);
    const day = 864e5;
    const key = qualityMemoryKey(device.gpu, device.width, device.height, device.dpr);
    const record = (over = {}) => ({ a: { ms: 16.7, scale: 1, ref: 1, t: now - day, ...over } });
    const entries = [
        undefined, null, {}, { s: 1, t: now - day }, { s: 2, t: now }, { s: 2, t: now - 3 * day }, { s: 2, t: now - 3.01 * day }, { s: 3, t: now }, { s: -1, t: now },
        { s: 1.5, t: now }, { s: 1, t: now + 5 }, { s: 1 }, { s: 0, t: 0, l: record() }, { s: 0, t: 0, j: record() },
        ...[{ ms: 3 }, { ms: 300 }, { ms: 'x' }, { scale: 0.6 }, { scale: 1.1 }, { ref: 0.6 }, { ref: null }, { t: now - 6 * day }, { t: now - 8 * day }, { t: undefined }, { t: now + 5 }]
            .flatMap((over) => [{ l: record(over) }, { j: record(over) }]),
        { l: null, j: { a: null } },
    ];
    const known = new Set();
    for (const entry of entries) {
        for (const v of [GOVERNOR_MEMORY_VERSION, GOVERNOR_MEMORY_VERSION - 1]) {
            for (const at of [key, 'other:41']) {
                const storage = { getItem: (name) => (name === 'padok-game-quality' ? JSON.stringify({ v, e: { [at]: entry } }) : null), setItem() {} };
                const { stage, known: told } = createQualityMemory({ ...device, storage, now: () => now });
                assert.deepEqual(peekQuality(device, storage, now), { stage, known: told }, `${JSON.stringify(entry)} v${v} ${at}`);
                known.add(told);
            }
        }
    }
    assert.equal(known.size, 2);
    for (const storage of [null, {}, { getItem: () => 'no json' }, { getItem() { throw new Error('blocked'); } }]) {
        assert.deepEqual(peekQuality(device, storage, now), { stage: 0, known: false });
    }
});

// ── The clock ───────────────────────────────────────────────────────────────

/** A lobby with a clock and a network moved by hand: every request waits until land(). */
function lobby({ nav = { onLine: true, connection: { effectiveType: '4g' } }, circuits = 2, idle = true, filesFor } = {}) {
    let at = 0;
    const timers = new Set();
    const idles = new Set();
    const log = [];
    const listeners = new Set();
    const page = {
        visibilityState: 'visible',
        addEventListener: (name, listener) => listeners.add(listener),
        removeEventListener: (name, listener) => listeners.delete(listener),
    };
    const clock = {
        setTimeout: (run, ms) => { const timer = { run, at: at + ms }; timers.add(timer); return timer; },
        clearTimeout: (timer) => timers.delete(timer),
        ...(idle ? {
            requestIdleCallback: (run) => { const wait = { run }; idles.add(wait); return wait; },
            cancelIdleCallback: (wait) => idles.delete(wait),
        } : {}),
    };
    const fetchImpl = (url, init) => new Promise((resolve, reject) => {
        const request = { url, init, state: 'open', land: (ok = true) => { request.state = ok ? 'here' : 'failed'; resolve({ ok, blob: async () => new Blob([]) }); } };
        init.signal.addEventListener('abort', () => { request.state = 'aborted'; reject(new DOMException('aborted', 'AbortError')); });
        log.push(request);
    });

    return {
        log,
        page,
        nature: createNaturePrefetcher({ filesFor: filesFor ?? ((slug) => natureFilesFor(slug, PHONE)), circuits, fetchImpl, nav, page, clock }),
        urls: () => log.map(({ url }) => pathOf(url)),
        async pass(ms) {
            at += ms;
            [...timers].filter((timer) => timer.at <= at).forEach((timer) => { timers.delete(timer); timer.run(); });
            await turns();
        },
        async rest() {
            [...idles].forEach((wait) => { idles.delete(wait); wait.run(); });
            await turns();
        },
        async land(ok) { log.at(-1).land(ok); await turns(); },
        async landAll() {
            while (log.length > 0 && log.at(-1).state === 'open') {
                await this.land();
            }
        },
        async show(state) {
            page.visibilityState = state;
            [...listeners].forEach((listener) => listener());
            await turns();
        },
    };
}
const STANDS = LIGHT_STANDS.map(pathOf);
const MONZA = ['broad/light.json', 'broad/light.webp', 'broad/park-grass-512.webp', 'broad/leaf-floor-512.webp', 'sky/monza.webp', 'fronts/italy.webp', ...STANDS];
const settled = async (room, slug) => { room.nature.choose(slug); room.nature.open(slug); await room.pass(600); await room.rest(); };

await check('idle: nothing before open(), the dwell and the idle page, then one file at a time at low priority', async () => {
    const room = lobby();
    room.nature.choose('spa');
    await room.pass(5000);
    await room.rest();
    assert.deepEqual(room.urls(), [], 'the Game chunk and the car go first');
    room.nature.choose('monza');
    room.nature.open('spa');
    await room.pass(599);
    await room.rest();
    assert.deepEqual(room.urls(), []);
    await room.pass(1);
    assert.deepEqual(room.urls(), [], 'the page is still at work');
    await room.rest();
    for (let k = 0; k < MONZA.length; k++) {
        assert.deepEqual(room.urls(), MONZA.slice(0, k + 1), 'the circuit chosen meanwhile, one at a time');
        assert.equal(room.log[k].init.priority, 'low');
        assert.deepEqual(Object.keys(room.log[k].init).sort(), ['priority', 'signal'], 'mode and credentials are the browser\'s own');
        await room.land();
    }
    assert.equal(room.log.length, MONZA.length);
    await settled(room, 'monza');
    assert.equal(room.log.length, MONZA.length, 'never twice');

    const safari = lobby({ idle: false, nav: { onLine: true } });
    safari.nature.open('monza');
    await safari.pass(600);
    assert.equal(safari.log.length, 1, 'no requestIdleCallback, no connection said: Safari');
});

await check('another circuit: what it does not need is broken off, what both need goes on, nothing twice', async () => {
    const room = lobby();
    await settled(room, 'monza');
    await room.land();
    // light.webp is under way; imola is the same pack.
    room.nature.choose('spa');
    room.nature.choose('imola');
    assert.equal(room.log.at(-1).state, 'open', 'a card passed over breaks nothing off');
    await room.pass(600);
    await room.rest();
    assert.equal(room.log.length, 2, 'the picture under way is waited for');
    assert.equal(room.log[1].state, 'open');
    await room.landAll();
    assert.deepEqual(room.urls(), [...MONZA.slice(0, 4), 'sky/imola.webp', 'fronts/italy.webp', ...STANDS]);

    const other = lobby();
    await settled(other, 'monza');
    await other.land();
    other.nature.choose('spa');
    await other.pass(600);
    await other.rest();
    assert.equal(other.log[1].state, 'aborted');
    assert.equal(other.urls()[2], 'wood/light.json');
    await other.landAll();
    assert.deepEqual(other.urls().slice(2), ['wood/light.json', 'wood/light.webp', 'wood/meadow-512.webp', 'wood/forest-floor-512.webp', 'sky/spa.webp', 'fronts/plain.webp', ...STANDS]);
    // Two circuits a visit: a third fetches nothing, a return brings what was broken off.
    await settled(other, 'miami');
    assert.equal(other.log.length, 12);
    await settled(other, 'monza');
    await other.landAll();
    assert.deepEqual(other.urls().slice(12), MONZA.slice(1, 6));
});

await check('the press: no request after it; the file under way stays only if the pressed circuit needs it', async () => {
    for (const [pressed, state] of [['monza', 'open'], ['imola', 'open'], ['spa', 'aborted'], [undefined, 'aborted']]) {
        const room = lobby();
        await settled(room, 'monza');
        await room.land();
        room.nature.stop(pressed);
        assert.equal(room.log[1].state, state, String(pressed));
        await room.landAll();
        await room.pass(10000);
        await room.rest();
        assert.equal(room.log.length, 2);
    }
    const early = lobby();
    early.nature.open('monza');
    early.nature.stop('monza');
    await early.pass(10000);
    await early.rest();
    assert.equal(early.log.length, 0, 'pressed within the dwell');
    early.nature.choose('spa');
    await early.pass(600);
    await early.rest();
    assert.equal(early.urls()[0], 'wood/light.json', 'a card hovered after the run warms again');
    let questions = 0;
    const lazy = lobby({ filesFor: () => { questions++; return []; } });
    lazy.nature.stop('monza');
    assert.equal(questions, 0, 'no question (the page\'s WebGL probe) at the press with nothing under way');
});

await check('Data Saver, 2G, 3G, offline and a hidden tab ask for nothing', async () => {
    for (const nav of [{ connection: { saveData: true, effectiveType: '4g' } }, ...['slow-2g', '2g', '3g'].map((effectiveType) => ({ connection: { effectiveType } })), { onLine: false }, null]) {
        const room = lobby({ nav });
        await settled(room, 'monza');
        assert.equal(room.log.length, 0, JSON.stringify(nav));
    }
    const nav = { onLine: true, connection: { effectiveType: '4g' } };
    const slower = lobby({ nav });
    await settled(slower, 'monza');
    nav.connection.effectiveType = '3g';
    await slower.landAll();
    assert.equal(slower.log.length, 1, 'the connection is asked before every file');

    const room = lobby();
    await room.show('hidden');
    await settled(room, 'monza');
    assert.equal(room.log.length, 0);
    await room.show('visible');
    assert.equal(room.log.length, 1);
    await room.show('hidden');
    await room.land();
    assert.equal(room.log.length, 1, 'hidden half way');
    room.nature.stop('monza');
    await room.show('visible');
    assert.equal(room.log.length, 1, 'started meanwhile');
});

await check('a file that fails leaves the others, and may come with the next choice; a throwing question is no files', async () => {
    const room = lobby();
    await settled(room, 'monza');
    await room.land(false);
    await room.landAll();
    assert.deepEqual(room.urls(), MONZA);
    await settled(room, 'monza');
    assert.deepEqual(room.urls().slice(MONZA.length), MONZA.slice(0, 1));
    const broken = lobby({ filesFor: () => { throw new Error('no'); } });
    await settled(broken, 'monza');
    broken.nature.stop('monza');
    assert.equal(broken.log.length, 0);
});

await check('page-only, no import(), and the page asks with what the constructor gets', () => {
    const source = readFileSync(game('naturePrefetch.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    assert.doesNotMatch(source, /\bimport\s*\(|modulepreload/);
    for (const file of readdirSync(game('')).filter((name) => name.endsWith('.js'))) {
        assert.doesNotMatch(readFileSync(game(file), 'utf8'), /from '\.\/naturePrefetch\.js'/, file);
    }
    const asked = 'safeGraphics.value ? SAFE_GRAPHICS : qualityPatchFor(settings.value.quality)';
    assert.ok(PAGE.includes(`quality: ${asked} ?? { dpr: autoDpr() },`), 'startGame');
    assert.ok(PAGE.includes(`        quality: ${asked},\n        memory: peekQuality({\n            gpu: sessionHardwareContext().gpu_family ?? null,`), 'the lobby');
});

console.log(`Nature prefetch: ${checks} checks passed.`);
