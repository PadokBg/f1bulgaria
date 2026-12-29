/** Regression tests for gameplay observations, independent of the verified leaderboard. */
import assert from 'node:assert/strict';
import { createSessionTracker, firstMinuteData, loadNumbers, sendGameVisit, sendSessionEvents, sessionDeviceContext } from '../../resources/js/game/sessionTracker.js';

const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

function harness(overrides = {}) {
    let clock = 0;
    let id = 0;
    const batches = [];
    const created = [];
    const callbacks = [];
    const tracker = createSessionTracker({
        now: () => clock,
        uuid: () => `attempt-${++id}`,
        createSession: async (metadata) => {
            created.push(structuredClone(metadata));
            return { id: metadata.client_id };
        },
        sendEvents: async (session, events, keepalive) => { batches.push({ session, events: structuredClone(events), keepalive }); },
        onSession: (session, latest) => callbacks.push({ session, latest }),
        ...overrides,
    });
    return {
        tracker, batches, created, callbacks,
        advance: (ms) => { clock += ms; },
        events: (session) => batches.filter((batch) => !session || batch.session === session).flatMap((batch) => batch.events),
    };
}

const metadata = { mode: 'solo', track: 'monza', device: 'mobile', context: { controls: 'buttons' } };
const sample = { phase: 'flying', sector: 1, trackProgress: 0.12, speed: 120, frameMs: 17, qualityTier: 'auto-balanced', lapValid: true };
let checks = 0;
async function check(name, fn) {
    await fn();
    checks++;
    console.log(`✓ ${name}`);
}

await check('failed creation retries the same client ID and all events without blocking the game', async () => {
    const creations = [];
    const h = harness({ createSession: async (value) => {
        creations.push(structuredClone(value));
        if (creations.length === 1) throw new Error('offline');
        return { id: 41 };
    } });
    h.tracker.start(metadata);
    await h.tracker.flush();
    h.tracker.observe(sample);
    await h.tracker.flush();
    assert.equal(creations.length, 2);
    assert.deepEqual(creations[0], creations[1]);
    assert.deepEqual(h.events().map((event) => event.type), ['started', 'moving', 'sector']);
    assert.deepEqual(h.events().map((event) => event.sequence), [1, 2, 3]);
});

await check('lost delivery acknowledgement retries identical sequences, with serialized batches of at most 30', async () => {
    const batches = [];
    let fail = true;
    let inFlight = 0;
    let peak = 0;
    const h = harness({ sendEvents: async (id, events) => {
        peak = Math.max(peak, ++inFlight);
        batches.push(structuredClone(events));
        await tick();
        inFlight--;
        if (fail) { fail = false; throw new Error('response lost after server acceptance'); }
    } });
    h.tracker.start(metadata);
    await h.tracker.flush();
    for (let i = 0; i < 75; i++) h.tracker.heartbeat();
    await h.tracker.flush();
    assert.equal(peak, 1);
    assert.equal(batches[0][0].sequence, batches[1][0].sequence);
    assert(batches.every((batch) => batch.length <= 30));
    const unique = new Set(batches.flat().map((event) => event.sequence));
    assert.equal(unique.size, 76);
    assert.equal(h.tracker.current.queue.length, 0);
});

await check('a delayed creation preserves final events, and a later attempt has its own clock and ID', async () => {
    const firstCreation = deferred();
    let creations = 0;
    const h = harness({ createSession: () => ++creations === 1 ? firstCreation.promise : Promise.resolve({ id: 'second' }) });
    const first = h.tracker.start(metadata);
    await tick();
    h.advance(5_000);
    h.tracker.end('page_left', {}, true);
    const second = h.tracker.start(metadata);
    await tick();
    firstCreation.resolve({ id: 'first' });
    await h.tracker.flush();
    assert.notEqual(first.metadata.client_id, second.metadata.client_id);
    assert.deepEqual(h.events('first').map((event) => event.type), ['started', 'page_left']);
    assert.equal(h.events('first').at(-1).active_ms, 5_000);
    assert(h.batches.filter((batch) => batch.session === 'first').every((batch) => batch.keepalive));
    assert.equal(h.events('second')[0].active_ms, 0);
    assert.deepEqual(h.callbacks, [{ session: 'second', latest: true }, { session: 'first', latest: false }]);
});

await check('page exit immediately delivers a keepalive terminal batch while an ordinary request is still pending', async () => {
    const ordinary = deferred();
    const batches = [];
    const h = harness({ sendEvents: (id, events, keepalive) => {
        batches.push({ events: structuredClone(events), keepalive });
        return keepalive ? Promise.resolve() : ordinary.promise;
    } });
    h.tracker.start(metadata);
    await tick();
    assert.equal(batches.length, 1);
    h.tracker.end('page_left', {}, true);
    await tick();
    assert.equal(batches.length, 2);
    assert.equal(batches[1].keepalive, true);
    assert.deepEqual(batches[1].events.map((event) => event.type), ['started', 'page_left']);
    assert.equal(batches[1].events[0].sequence, batches[0].events[0].sequence);
    ordinary.resolve();
    await h.tracker.flush();
    assert.equal(h.tracker.current.queue.length, 0);
});

await check('closing or hiding the result screen preserves an in-flight finish without changing its outcome', async () => {
    for (const leave of [
        (tracker) => tracker.end('page_left', {}, true),
        (tracker) => tracker.pause(true, 'page_hidden'),
    ]) {
        const finishDelivery = deferred();
        const batches = [];
        const h = harness({ sendEvents: (id, events, keepalive) => {
            batches.push({ events: structuredClone(events), keepalive });
            return events.some((event) => event.type === 'lap_completed') && !keepalive ? finishDelivery.promise : Promise.resolve();
        } });
        h.tracker.start(metadata);
        await h.tracker.flush();
        h.advance(120_000);
        h.tracker.lapCompleted({ lapMs: 115_000, valid: false });
        await tick();
        assert.equal(h.tracker.current.ended, true);
        assert.equal(batches.at(-1).keepalive, false);
        leave(h.tracker);
        await tick();
        const savedFinish = batches.at(-1);
        assert.equal(savedFinish.keepalive, true);
        assert.equal(savedFinish.events.at(-1).type, 'lap_completed');
        assert.equal(savedFinish.events.at(-1).data.lap_valid, false);
        assert.equal(savedFinish.events.at(-1).active_ms, 120_000);
        assert.equal(batches.flatMap((batch) => batch.events).some((event) => ['page_left', 'page_hidden'].includes(event.type)), false);
        finishDelivery.resolve();
        await h.tracker.flush();
        assert.equal(h.tracker.current.queue.length, 0);
    }
});

await check('leaving a later attempt also preserves undelivered results from an earlier attempt', async () => {
    const earlierDelivery = deferred();
    const batches = [];
    const h = harness({ sendEvents: (id, events, keepalive) => {
        batches.push({ id, events: structuredClone(events), keepalive });
        return id === 'attempt-1' && events.some((event) => event.type === 'lap_completed') && !keepalive ? earlierDelivery.promise : Promise.resolve();
    } });
    const first = h.tracker.start(metadata);
    await h.tracker.flush();
    h.tracker.lapCompleted({ lapMs: 100_000, valid: true });
    await tick();
    const second = h.tracker.start(metadata);
    await tick();
    h.tracker.end('page_left', {}, true);
    await tick();
    assert(batches.some((batch) => batch.id === first.id && batch.keepalive && batch.events.some((event) => event.type === 'lap_completed')));
    assert(batches.some((batch) => batch.id === second.id && batch.keepalive && batch.events.some((event) => event.type === 'page_left')));
    assert.equal(batches.filter((batch) => batch.id === first.id).flatMap((batch) => batch.events).some((event) => event.type === 'page_left'), false);
    earlierDelivery.resolve();
    await h.tracker.flush();
    assert.equal(first.queue.length, 0);
    assert.equal(second.queue.length, 0);
});

await check('active driving time excludes manual pause and hidden-page time', async () => {
    const h = harness();
    h.tracker.start(metadata);
    h.advance(2_000);
    h.tracker.pause(true);
    h.advance(50_000);
    h.tracker.pause(true, 'page_hidden');
    h.tracker.pause(true, 'page_hidden');
    h.advance(50_000);
    h.tracker.heartbeat();
    h.tracker.pause(false);
    h.advance(3_000);
    h.tracker.end();
    await h.tracker.flush();
    assert.equal(h.events().filter((event) => event.type === 'page_hidden').length, 1);
    assert.equal(h.events().find((event) => event.type === 'resumed').active_ms, 2_000);
    assert.equal(h.events().at(-1).active_ms, 5_000);
});

await check('formation is not 99% completion; backwards sector movement and invalid frames do not spam milestones', async () => {
    const h = harness();
    h.tracker.start(metadata);
    h.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.999 });
    h.tracker.heartbeat();
    // Half an out-lap is real progress; the slot just before the line is not.
    h.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.42 });
    h.tracker.heartbeat();
    // Once the car has been around (0.42 → 0.95 never crossed the line), the
    // tail is still "before the line" until a crossing: solo is no exception.
    h.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.95 });
    h.tracker.heartbeat();
    for (const sector of [1, 2, 1, 2, 3, 2, 3]) h.tracker.observe({ ...sample, sector, lapValid: false });
    await h.tracker.flush();
    assert.equal(h.events().find((event) => event.type === 'heartbeat').data.progress, 0);
    assert.equal(h.events().filter((event) => event.type === 'heartbeat')[1].data.progress, 0.42);
    assert.equal(h.events().filter((event) => event.type === 'heartbeat')[2].data.progress, 0);

    // Race grid: the tail before the line is 0 until the first crossing, then real.
    const race = harness();
    race.tracker.start({ ...metadata, mode: 'race' });
    race.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.993 });
    race.tracker.heartbeat();
    race.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.02 });
    race.tracker.observe({ ...sample, phase: 'formation', trackProgress: 0.95 });
    race.tracker.heartbeat();
    await race.tracker.flush();
    const beats = race.events().filter((event) => event.type === 'heartbeat');
    assert.equal(beats[0].data.progress, 0);
    assert.equal(beats[1].data.progress, 0.95);

    // Solo spawn on the final straight (sim.soloSpawnIndex, progress ≈ 0.93):
    // the run-up to the line is the start, not 93 % of a lap. Progress stays 0
    // until the first crossing, then follows the car, the tail included.
    // The sector follows suit: the game reports sector 3 on the spawn (the
    // tail of the lap behind), the session says 1 until the line.
    const spawn = harness();
    spawn.tracker.start(metadata);
    spawn.advance(400);
    for (const trackProgress of [0.93, 0.955, 0.998]) {
        spawn.tracker.observe({ ...sample, phase: 'formation', sector: 3, trackProgress });
        spawn.tracker.heartbeat();
    }
    for (const [trackProgress, sector] of [[0.004, 1], [0.31, 1], [0.5, 2], [0.92, 3]]) {
        spawn.tracker.observe({ ...sample, sector, trackProgress });
        spawn.tracker.heartbeat();
    }
    await spawn.tracker.flush();
    const spawnBeats = spawn.events().filter((event) => event.type === 'heartbeat');
    assert.deepEqual(spawnBeats.map((event) => event.data.progress), [0, 0, 0, 0.004, 0.31, 0.5, 0.92]);
    assert.deepEqual(spawnBeats.map((event) => event.data.sector), [1, 1, 1, 1, 1, 2, 3]);
    // The run-up's 'moving' event carries the same snapshot.
    assert.deepEqual(
        spawn.events().filter((event) => event.type === 'moving').map((event) => [event.data.sector, event.data.progress]),
        [[1, 0]],
    );
    // A player who quits on the run-up ends in sector 1 (GameSessionTelemetry's last_sector).
    const quitter = harness();
    quitter.tracker.start(metadata);
    quitter.tracker.observe({ ...sample, phase: 'formation', sector: 3, trackProgress: 0.96 });
    quitter.tracker.end('quit');
    await quitter.tracker.flush();
    assert.deepEqual([quitter.events().at(-1).type, quitter.events().at(-1).data.sector], ['quit', 1]);
    // Race grid: the slot before the line is sector 1 too, then the real sector.
    const grid = harness();
    grid.tracker.start({ ...metadata, mode: 'race' });
    grid.tracker.observe({ ...sample, phase: 'formation', sector: 3, trackProgress: 0.993 });
    grid.tracker.heartbeat();
    grid.tracker.observe({ ...sample, phase: 'formation', sector: 1, trackProgress: 0.02 });
    grid.tracker.observe({ ...sample, phase: 'formation', sector: 3, trackProgress: 0.95 });
    grid.tracker.heartbeat();
    await grid.tracker.flush();
    assert.deepEqual(grid.events().filter((event) => event.type === 'heartbeat').map((event) => event.data.sector), [1, 3]);
    assert.deepEqual(h.events().filter((event) => event.type === 'sector').map((event) => event.data.sector), [1, 2, 3]);
    assert.equal(h.events().filter((event) => event.type === 'lap_invalidated').length, 1);
    assert.equal(h.events().filter((event) => event.type === 'moving').length, 1);
    assert.equal(h.events().at(-1).data.quality_tier, 'auto-balanced');
});

await check('the untimed first race lap counts as lap 1 with a null time; untimed is not accepted for solo', async () => {
    const h = harness();
    h.tracker.start({ ...metadata, mode: 'race' });
    h.tracker.lapCompleted({ lapMs: null, valid: true, untimed: true });
    h.tracker.lapCompleted({ lapMs: 100_000, valid: true, untimed: false });
    h.tracker.lapCompleted({ lapMs: 99_000, valid: false, untimed: false });
    h.tracker.end('race_completed', { progress: 1, race_position: 4 });
    await h.tracker.flush();
    const laps = h.events().filter((event) => event.type === 'lap_completed');
    assert.deepEqual(laps.map((event) => event.data.lap_number), [1, 2, 3]);
    assert.deepEqual(laps.map((event) => event.data.lap_ms), [null, 100_000, 99_000]);
    assert.deepEqual(laps.map((event) => event.data.lap_valid), [true, true, false]);
    assert.equal(h.events().at(-1).data.lap_number, 3);

    // Without the explicit flag a null time is still garbage, not a lap.
    const solo = harness();
    solo.tracker.start(metadata);
    solo.tracker.lapCompleted({ lapMs: null, valid: true });
    await solo.tracker.flush();
    assert.equal(solo.events().filter((event) => event.type === 'lap_completed').length, 0);
});

await check('client ids are v4 UUIDs even without crypto.randomUUID', async () => {
    const { randomClientId } = await import('../../resources/js/game/sessionTracker.js');
    const original = globalThis.crypto.randomUUID;
    try {
        Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
        const ids = new Set(Array.from({ length: 50 }, () => randomClientId()));
        assert.equal(ids.size, 50);
        for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
        Object.defineProperty(globalThis.crypto, 'randomUUID', { value: original, configurable: true });
    }
    assert.match(randomClientId(), /^[0-9a-f-]{36}$/);
});

await check('explicit equal-time race lap callbacks both count, with new milestones for each lap', async () => {
    const h = harness();
    h.tracker.start({ ...metadata, mode: 'race' });
    h.tracker.observe({ ...sample, lapValid: false });
    h.tracker.lapCompleted({ lapMs: 100_000, valid: false });
    assert.equal(h.tracker.current.ended, false);
    h.tracker.observe({ ...sample, lapValid: false });
    h.tracker.lapCompleted({ lapMs: 100_000, valid: true });
    h.tracker.end('race_completed', { progress: 1, race_position: 2 });
    h.tracker.end('quit');
    await h.tracker.flush();
    const laps = h.events().filter((event) => event.type === 'lap_completed');
    assert.deepEqual(laps.map((event) => event.data.lap_number), [1, 2]);
    assert.deepEqual(laps.map((event) => event.data.lap_valid), [false, true]);
    assert.equal(h.events().filter((event) => event.type === 'sector').length, 2);
    assert.equal(h.events().filter((event) => event.type === 'lap_invalidated').length, 2);
    assert.equal(h.events().at(-1).type, 'race_completed');
    assert.equal(h.events().at(-1).data.lap_number, 2);
});

await check('solo completion is terminal, replay frames are ignored, and delayed save results remain on the original attempt', async () => {
    const h = harness();
    const first = h.tracker.start(metadata);
    h.advance(100_000);
    h.tracker.lapCompleted({ lapMs: 100_000, valid: false });
    h.tracker.observe({ ...sample, sector: 3 });
    h.tracker.lapCompleted({ lapMs: 100_000, valid: false });
    h.tracker.end('quit');
    const second = h.tracker.start(metadata);
    h.advance(20_000);
    h.tracker.record('lap_save_failed', { save_status: 'failure' }, first);
    await h.tracker.flush();
    const oldEvents = h.events(first.id);
    assert.deepEqual(oldEvents.map((event) => event.type), ['started', 'lap_completed', 'lap_save_failed']);
    assert.equal(oldEvents.at(-1).active_ms, 100_000);
    assert.equal(oldEvents.at(-1).data.progress, 1);
    assert.equal(oldEvents.at(-1).data.lap_valid, false);
    assert.deepEqual(h.events(second.id).map((event) => event.type), ['started']);
});

await check('restart records the unfinished attempt and resets per-attempt milestones', async () => {
    const h = harness();
    const first = h.tracker.start(metadata);
    h.tracker.observe(sample);
    h.advance(7_000);
    const second = h.tracker.start(metadata);
    h.tracker.observe(sample);
    await h.tracker.flush();
    assert.equal(h.events(first.id).at(-1).type, 'restarted');
    assert.equal(h.events(first.id).at(-1).active_ms, 7_000);
    assert.deepEqual(h.events(second.id).map((event) => event.type), ['started', 'moving', 'sector']);
    assert.equal(h.events(second.id)[0].sequence, 1);
});

await check('an offline event queue stays bounded and preserves completion after excessive heartbeats', async () => {
    let offline = true;
    const h = harness({ createSession: async () => {
        if (offline) throw new Error('offline');
        return { id: 'recovered' };
    } });
    h.tracker.start(metadata);
    for (let i = 0; i < 5_000; i++) h.tracker.heartbeat();
    h.tracker.end('race_completed', { progress: 1, race_position: 6 });
    assert(h.tracker.current.queue.length <= 300);
    assert.equal(h.tracker.current.queue[0].type, 'started');
    assert.equal(h.tracker.current.queue.at(-1).type, 'race_completed');
    assert(h.tracker.current.queue.at(-1).sequence <= 4096);
    await h.tracker.flush();
    offline = false;
    await h.tracker.flush();
    assert.equal(h.events().at(-1).type, 'race_completed');
});

await check('invalid samples cannot create NaN metrics or invalid lap durations', async () => {
    const h = harness({ onSession: () => { throw new Error('UI callback failure'); } });
    h.tracker.start(metadata);
    h.tracker.observe({ ...sample, speed: NaN, frameMs: Infinity, trackProgress: Infinity, renderScale: NaN, qualityTier: 'unknown', cadenceReleases: NaN });
    h.tracker.lapCompleted({ lapMs: NaN, valid: true });
    h.tracker.lapCompleted({ lapMs: 0, valid: true });
    h.tracker.end();
    await h.tracker.flush();
    assert.equal(h.events().filter((event) => event.type === 'lap_completed').length, 0);
    const data = h.events().at(-1).data;
    assert.equal(data.speed, 0);
    assert.equal(data.frame_ms, 0);
    assert.equal(data.progress, 0);
    assert.equal(data.render_scale, 1);
    assert.equal(data.quality_tier, 'manual');
    assert.equal(data.cadence_releases, 0);
});

await check('cadence-lock releases reach every event as a whole count within the server range', async () => {
    const h = harness();
    h.tracker.start(metadata);
    h.tracker.observe({ ...sample, cadenceReleases: 2 });
    h.tracker.heartbeat();
    h.tracker.observe({ ...sample, cadenceReleases: 5000.4 });
    h.tracker.heartbeat();
    await h.tracker.flush();
    const beats = h.events().filter((event) => event.type === 'heartbeat');
    assert.deepEqual(beats.map((event) => event.data.cadence_releases), [2, 1000]);
});

await check('HTTP delivery uses same-origin CSRF credentials and propagates rejected requests to the retry layer', async () => {
    const previousFetch = globalThis.fetch;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'other=x; XSRF-TOKEN=signed%3Dtoken' } });
        let captured;
        globalThis.fetch = async (url, options) => { captured = { url, options }; return { ok: true }; };
        await sendSessionEvents(42, [{ sequence: 1, type: 'page_left' }], true);
        assert.equal(captured.url, '/game/session/42/events');
        assert.equal(captured.options.credentials, 'same-origin');
        assert.equal(captured.options.keepalive, true);
        assert.equal(captured.options.headers['X-XSRF-TOKEN'], 'signed=token');
        assert.equal(JSON.parse(captured.options.body).events[0].type, 'page_left');
        globalThis.fetch = async () => ({ ok: false });
        await assert.rejects(sendSessionEvents(42, []), /not accepted/);
    } finally {
        globalThis.fetch = previousFetch;
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
    }
});

await check('device context reports coarse iPhone/iPad browser data without storing the raw user agent', async () => {
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    try {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla Macintosh AppleWebKit Version/17 Safari/605', maxTouchPoints: 5 } });
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: 844, innerHeight: 390, devicePixelRatio: 3 } });
        const context = sessionDeviceContext();
        assert.equal(context.os, 'ios');
        assert.equal(context.browser, 'safari');
        assert.equal(context.viewport_width, 844);
        assert.equal(context.pixel_ratio, 3);
        assert.equal('user_agent' in context, false);

        // Windows 133 % scaling: 1.3333333333333333 must not reach the server
        // (decimal:0,4 would reject the whole session start).
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 4 / 3 } });
        assert.equal(sessionDeviceContext().pixel_ratio, 1.333);

        // Brave sends Chrome's user agent: only navigator.brave (passed in by
        // the page) makes it 'brave'. Without the flag nothing changes, so an
        // older server that does not list 'brave' keeps accepting the start.
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36', maxTouchPoints: 5 } });
        assert.equal(sessionDeviceContext().browser, 'chrome');
        assert.equal(sessionDeviceContext({}).browser, 'chrome');
        assert.equal(sessionDeviceContext({ brave: 'yes' }).browser, 'chrome');
        const brave = sessionDeviceContext({ brave: true });
        assert.equal(brave.browser, 'brave');
        assert.equal(brave.os, 'android');
        assert.deepEqual(Object.keys(brave), ['viewport_width', 'viewport_height', 'pixel_ratio', 'browser', 'os']);
    } finally {
        if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
        else delete globalThis.navigator;
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete globalThis.window;
    }
});

// W4.18: the first minute (load numbers, first-minute numbers, the sound at a run's end, the visit POST).
await check('start and heartbeat carry the given data; without it the events are exactly as before', async () => {
    const h = harness();
    h.tracker.start(metadata, { load_ms: 16000, warmup_ms: 2300, chunk_ms: null, glb_ms: 800, tex_ms: null });
    h.tracker.heartbeat(firstMinuteData({ programs: 143, longestFrameMs: 123 }, 2));
    h.tracker.heartbeat();
    h.tracker.start(metadata);
    await h.tracker.flush();
    const [started, minute, plain] = h.events('attempt-1');
    assert.deepEqual(started.data, { progress: 0, max_speed: 0, lap_number: 0, load_ms: 16000, warmup_ms: 2300, chunk_ms: null, glb_ms: 800, tex_ms: null });
    assert.deepEqual(minute.data, { progress: 0, max_speed: 0, lap_number: 0, programs: 143, long_frame_ms: 120, stage_changes: 2 });
    assert.deepEqual(plain.data, { progress: 0, max_speed: 0, lap_number: 0 });
    const restarted = h.events('attempt-1').at(-1);
    assert.equal(restarted.type, 'restarted');
    assert.deepEqual(restarted.data, { progress: 0, max_speed: 0, lap_number: 0 });
    assert.deepEqual(h.events('attempt-2')[0].data, { progress: 0, max_speed: 0, lap_number: 0 });
});

await check('first-minute numbers are rounded, capped and always carry all three keys', async () => {
    assert.deepEqual(firstMinuteData({ programs: 143.4, longestFrameMs: 125 }, 3), { programs: 143, long_frame_ms: 130, stage_changes: 3 });
    assert.deepEqual(firstMinuteData({ programs: 9999, longestFrameMs: 25_000 }, 80), { programs: 2000, long_frame_ms: 10_000, stage_changes: 50 });
    assert.deepEqual(firstMinuteData(undefined, undefined), { programs: null, long_frame_ms: null, stage_changes: null });
    assert.deepEqual(firstMinuteData({ programs: -1, longestFrameMs: Number.NaN }, null), { programs: null, long_frame_ms: null, stage_changes: null });
    assert.deepEqual(firstMinuteData({ programs: '12', longestFrameMs: Infinity }, true), { programs: null, long_frame_ms: null, stage_changes: null });
});

await check('every terminal event carries endData(); other events and a throwing endData never do', async () => {
    let audio = { audio_state: 'running', audio_model: 'v6-hybrid', muted: false };
    const h = harness({ endData: () => audio });
    h.tracker.start(metadata);
    h.tracker.observe(sample);
    h.tracker.heartbeat();
    h.tracker.end('quit');
    audio = { audio_state: 'suspended', audio_model: 'v10', muted: true };
    h.tracker.start({ ...metadata, mode: 'race' });
    h.tracker.lapCompleted({ lapMs: 61_000, valid: true });
    h.tracker.end('race_completed', { race_position: 3 });
    await h.tracker.flush();
    const first = h.events('attempt-1');
    assert.deepEqual(first.map((event) => event.type), ['started', 'moving', 'sector', 'heartbeat', 'quit']);
    for (const event of first.slice(0, -1)) assert.equal('audio_state' in event.data, false, event.type);
    assert.deepEqual(first.at(-1).data, { ...first.at(-1).data, audio_state: 'running', audio_model: 'v6-hybrid', muted: false });
    const second = h.events('attempt-2');
    assert.deepEqual(second.map((event) => [event.type, event.data.audio_state ?? null]), [['started', null], ['lap_completed', 'suspended'], ['race_completed', 'suspended']]);
    assert.equal(second.at(-1).data.race_position, 3);

    const broken = harness({ endData: () => { throw new Error('no audio module'); } });
    broken.tracker.start(metadata);
    broken.tracker.start(metadata);
    await broken.tracker.flush();
    const restarted = broken.events('attempt-1').at(-1);
    assert.equal(restarted.type, 'restarted');
    assert.deepEqual(restarted.data, { progress: 0, max_speed: 0, lap_number: 0 });
    assert.equal(broken.events('attempt-2')[0].type, 'started');
});

/** A fake Performance API: marks by name, resources as { name, startTime, responseEnd }. */
const fakePerformance = (marks, resources = []) => ({
    getEntriesByName: (name, type) => (type === 'mark' ? (marks[name.replace('padok:', '')] ?? []).map((startTime) => ({ name, startTime })) : []),
    getEntriesByType: (type) => (type === 'resource' ? resources : []),
});

await check('loadNumbers measures click to ready, warm-up to ready and the three file groups, rounded to 100 ms', async () => {
    const origin = 'https://padok.bg';
    const numbers = loadNumbers(fakePerformance({ click: [1000], warmup: [9100], ready: [17049] }, [
        { name: `${origin}/build/assets/Game-BJ2hI8Zh.js`, startTime: 1100, responseEnd: 4160 },
        { name: `${origin}/game-models/padok-car.glb?v=cc017c32`, startTime: 4200, responseEnd: 6449 },
        { name: `${origin}/game-textures/asphalt/albedo.jpg?v=1`, startTime: 4300, responseEnd: 5000 },
        { name: `${origin}/game-textures/grass/albedo.jpg?v=1`, startTime: 4250, responseEnd: 7360 },
        { name: `${origin}/game-textures/gravel/albedo.jpg?v=1`, startTime: 18_000, responseEnd: 19_000 },
        { name: `${origin}/build/assets/Index-9vGpmTqs.js`, startTime: 900, responseEnd: 990 },
        { name: `${origin}/game/visit`, startTime: 1200, responseEnd: 1300 },
    ]));
    assert.deepEqual(numbers, { load_ms: 16000, warmup_ms: 7900, chunk_ms: 3100, glb_ms: 2200, tex_ms: 3100 });
});

await check('loadNumbers: a missing mark or file is null, the latest marks count, padok:started stands in for ready', async () => {
    const origin = 'https://padok.bg';
    const chunk = { name: `${origin}/build/assets/Game-BJ2hI8Zh.js`, startTime: 500, responseEnd: 2600 };
    // The lobby prefetched the chunk before the click: no chunk number.
    assert.deepEqual(loadNumbers(fakePerformance({ click: [1000], ready: [5000] }, [chunk])), { load_ms: 4000, warmup_ms: null, chunk_ms: null, glb_ms: null, tex_ms: null });
    // No click mark: nothing can be measured.
    assert.deepEqual(loadNumbers(fakePerformance({ warmup: [2000], ready: [5000] }, [chunk])), { load_ms: null, warmup_ms: null, chunk_ms: null, glb_ms: null, tex_ms: null });
    // A second load: the latest click and ready; a warm-up before that click does not count.
    assert.deepEqual(loadNumbers(fakePerformance({ click: [1000, 20_000], warmup: [3000], ready: [6000, 26_040] })), { load_ms: 6000, warmup_ms: null, chunk_ms: null, glb_ms: null, tex_ms: null });
    // A ready before the latest click (marks out of order): no load time.
    assert.equal(loadNumbers(fakePerformance({ click: [9000], ready: [5000] })).load_ms, null);
    assert.equal(loadNumbers(fakePerformance({ click: [1000], started: [3449] })).load_ms, 2400);
    // Capped at the server's 600,000 ms.
    assert.equal(loadNumbers(fakePerformance({ click: [0], ready: [900_000] })).load_ms, 600_000);
    // No usable Performance API: no numbers, no exception.
    assert.deepEqual(loadNumbers(null), {});
    assert.deepEqual(loadNumbers({}), {});
});

await check('sendGameVisit posts same-origin with the CSRF header and keepalive, and never throws', async () => {
    const previousFetch = globalThis.fetch;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'other=x; XSRF-TOKEN=signed%3Dtoken' } });
        let captured;
        globalThis.fetch = async (url, options) => { captured = { url, options }; return { ok: true }; };
        const payload = { kind: 'abandon', track: 'monza', device: 'mobile' };
        assert.equal(await sendGameVisit(payload, true), true);
        assert.equal(captured.url, '/game/visit');
        assert.equal(captured.options.method, 'POST');
        assert.equal(captured.options.credentials, 'same-origin');
        assert.equal(captured.options.keepalive, true);
        assert.equal(captured.options.headers['X-XSRF-TOKEN'], 'signed=token');
        assert.deepEqual(JSON.parse(captured.options.body), payload);
        assert.equal(await sendGameVisit(payload), true);
        assert.equal(captured.options.keepalive, false);
        globalThis.fetch = async () => ({ ok: false, status: 422 });
        assert.equal(await sendGameVisit(payload), false);
        globalThis.fetch = async () => { throw new TypeError('offline'); };
        assert.equal(await sendGameVisit(payload), false);
        delete globalThis.document;
        globalThis.fetch = async () => ({ ok: true });
        assert.equal(await sendGameVisit(payload), false);
    } finally {
        globalThis.fetch = previousFetch;
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
    }
});

await check('a batch the server refuses with 422 is dropped, any other error keeps the retry', async () => {
    const previousFetch = globalThis.fetch;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let calls = 0;
    let status = 422;
    try {
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: '' } });
        globalThis.fetch = async () => { calls++; return { ok: false, status }; };
        const h = harness({ sendEvents: sendSessionEvents });
        h.tracker.start(metadata);
        await h.tracker.flush();
        assert.equal(calls, 1);
        assert.equal(h.tracker.current.queue.length, 0, 'the refused batch is gone');
        h.tracker.heartbeat();
        await h.tracker.flush();
        assert.equal(calls, 2, 'only the new event is sent; nothing is retried');
        assert.equal(h.tracker.current.queue.length, 0);

        for (status of [500, 429, 419]) {
            h.tracker.heartbeat();
            await h.tracker.flush();
            assert.equal(h.tracker.current.queue.length, 1, `a ${status} stays queued`);
            const before = calls;
            await h.tracker.flush();
            assert(calls > before, `a ${status} is retried`);
            status = 204;
            globalThis.fetch = async () => { calls++; return { ok: true, status: 204 }; };
            await h.tracker.flush();
            assert.equal(h.tracker.current.queue.length, 0);
            globalThis.fetch = async () => { calls++; return { ok: false, status }; };
        }
    } finally {
        globalThis.fetch = previousFetch;
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
    }
});

console.log(`Session tracker: ${checks} regression scenarios passed.`);
