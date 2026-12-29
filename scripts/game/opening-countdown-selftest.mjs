/**
 * The countdown on the page in the game's place (useOpeningCountdown.js):
 *
 *   node scripts/game/opening-countdown-selftest.mjs
 *
 * CPU only. A component is mounted with Vue's own renderer over empty nodes
 * and driven by a fake clock, so days pass in milliseconds. Run by
 * tests/Feature/Game/GameLockTest.php as well.
 */
import assert from 'node:assert/strict';
import { createRenderer, defineComponent, h } from 'vue';
import { clockOffset, nextCheckDelay, remainingParts, useOpeningCountdown } from '../../resources/js/composables/useOpeningCountdown.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const OPENS_AT = Date.UTC(2027, 0, 11, 8, 30);

// --- the pure parts ---------------------------------------------------------

assert.deepEqual(remainingParts(12 * 24 * HOUR + 2 * HOUR + 3 * MINUTE + 4 * SECOND), { days: 12, hours: 2, minutes: 3, seconds: 4 });
assert.deepEqual(remainingParts(1), { days: 0, hours: 0, minutes: 0, seconds: 1 }, 'zero only at the moment itself');
assert.deepEqual(remainingParts(0), { days: 0, hours: 0, minutes: 0, seconds: 0 });
assert.deepEqual(remainingParts(-5 * HOUR), { days: 0, hours: 0, minutes: 0, seconds: 0 });

assert.equal(clockOffset(1_000_000, 1_000_000 + 30 * SECOND), 0, 'a prefetched answer is late, the device clock is right');
assert.equal(clockOffset(10 * HOUR, 8 * HOUR), 2 * HOUR, 'a wrong device clock is corrected');
assert.equal(clockOffset(8 * HOUR, 10 * HOUR), -2 * HOUR);
assert.equal(clockOffset(8 * HOUR, 10 * HOUR, true), 0, 'a page restored from the history trusts the device');

assert.equal(nextCheckDelay(0, 0), 0);
assert.equal(nextCheckDelay(0, 1), 30 * SECOND, 'the first look is spread over half a minute');
assert.equal(nextCheckDelay(1, 0), MINUTE);
assert.equal(nextCheckDelay(9, 1), 90 * SECOND);
assert.equal(nextCheckDelay(10, 0), 5 * MINUTE);

// --- mounted, on a fake clock ------------------------------------------------

let deviceNow = 0;
let timers = new Map();
let nextTimerId = 1;
let listeners = new Map();
let navigationType = 'navigate';
let reloads = 0;
let tabStorage = new Map();

const addTimer = (every) => (run, delay) => {
    const id = nextTimerId;
    nextTimerId += 1;
    timers.set(id, { run, at: deviceNow + delay, every: every ? delay : null });

    return id;
};
const removeTimer = (id) => timers.delete(id);

Date.now = () => deviceNow;
globalThis.window = {
    setInterval: addTimer(true),
    setTimeout: addTimer(false),
    clearInterval: removeTimer,
    clearTimeout: removeTimer,
    location: { reload: () => { reloads += 1; } },
    sessionStorage: {
        getItem: (key) => tabStorage.get(key) ?? null,
        setItem: (key, value) => tabStorage.set(key, value),
    },
    // now, mark and measure are for Vue's own development timings.
    performance: { getEntriesByType: () => [{ type: navigationType }], now: () => deviceNow, mark() {}, measure() {}, clearMarks() {}, clearMeasures() {} },
};
globalThis.document = {
    hidden: false,
    addEventListener: (name, run) => listeners.set(name, run),
    removeEventListener: (name) => listeners.delete(name),
};

async function pass(ms) {
    const until = deviceNow + ms;

    for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];

        if (due === undefined) {
            break;
        }

        const [id, timer] = due;
        deviceNow = timer.at;

        if (timer.every !== null) {
            timer.at += timer.every;
        } else {
            timers.delete(id);
        }

        timer.run();
        await new Promise((resolve) => setImmediate(resolve));
    }

    deviceNow = until;
}

const node = () => ({ children: [], parent: null });
const { createApp } = createRenderer({
    createElement: node,
    createText: node,
    createComment: node,
    setText() {},
    setElementText() {},
    insert() {},
    remove() {},
    patchProp() {},
    parentNode: () => null,
    nextSibling: () => null,
});

function mount({ serverNowMs, deviceStart = serverNowMs, navigation = 'navigate', use = useOpeningCountdown, answer = async () => false }) {
    timers = new Map();
    listeners = new Map();
    deviceNow = deviceStart;
    navigationType = navigation;
    document.hidden = false;

    const checks = [];
    let countdown;
    let first;
    const app = createApp(defineComponent({
        setup() {
            countdown = use({
                opensAtMs: OPENS_AT,
                serverNowMs,
                needsFreshPage: () => {
                    checks.push(deviceNow);

                    return answer();
                },
            });
            first = { ...countdown.parts.value, isOver: countdown.isOver.value };

            return () => h('p', String(countdown.parts.value.seconds));
        },
    }));
    app.mount(node());

    return { app, countdown, checks, first };
}

// The first render is the server's own reading, whatever the device says.
{
    const { app, countdown, first } = mount({ serverNowMs: OPENS_AT - 2 * HOUR, deviceStart: OPENS_AT + 5 * HOUR });
    assert.deepEqual(first, { days: 0, hours: 2, minutes: 0, seconds: 0, isOver: false });
    await pass(10 * SECOND);
    assert.deepEqual(countdown.parts.value, { days: 0, hours: 1, minutes: 59, seconds: 50 }, 'and it goes on from there');
    app.unmount();
    assert.equal(timers.size, 0, 'nothing keeps ticking after the page is left');
    assert.equal(listeners.size, 0);
}

// The end: no check before it, then one now and then.
{
    const { app, countdown, checks } = mount({ serverNowMs: OPENS_AT - 3 * SECOND });
    await pass(2 * SECOND);
    assert.equal(countdown.isOver.value, false);
    await pass(SECOND);
    assert.equal(countdown.isOver.value, true);
    assert.equal(checks.length, 0, 'the first look waits its jitter');
    await pass(10 * MINUTE);
    assert.ok(checks.length >= 6 && checks.length <= 11, `${checks.length} looks in ten minutes`);
    const soFar = checks.length;
    await pass(5 * HOUR);
    assert.ok(checks.length - soFar <= 65, `${checks.length - soFar} looks in the next five hours`);
    app.unmount();
    assert.equal(timers.size, 0);
}

// A hidden tab asks nothing, and catches up once it is looked at.
{
    const { app, checks } = mount({ serverNowMs: OPENS_AT + SECOND });
    document.hidden = true;
    await pass(3 * HOUR);
    assert.equal(checks.length, 0);
    document.hidden = false;
    listeners.get('visibilitychange')();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(checks.length, 1);
    await pass(2 * MINUTE);
    assert.ok(checks.length >= 2, 'and goes on from there');
    app.unmount();
}

// Back from the history with props three hours old.
{
    const { app, countdown } = mount({ serverNowMs: OPENS_AT - 5 * HOUR, deviceStart: OPENS_AT - 2 * HOUR, navigation: 'back_forward' });
    assert.equal(countdown.parts.value.hours, 2);
    app.unmount();
}

// Back inside the site: Inertia mounts the page again with the props of the
// first visit, in a document that was not restored from the history.
{
    const firstVisit = { serverNowMs: OPENS_AT - HOUR };
    mount(firstVisit).app.unmount();

    const afterHalfAnHour = mount({ ...firstVisit, deviceStart: OPENS_AT - 30 * MINUTE });
    assert.deepEqual(afterHalfAnHour.countdown.parts.value, { days: 0, hours: 0, minutes: 30, seconds: 0 });
    afterHalfAnHour.app.unmount();

    const afterTheOpening = mount({ ...firstVisit, deviceStart: OPENS_AT + 2 * HOUR });
    assert.equal(afterTheOpening.countdown.isOver.value, true, 'three hours away: the moment has passed');
    await pass(MINUTE);
    assert.ok(afterTheOpening.checks.length >= 1, 'and the page looks for the opening');
    afterTheOpening.app.unmount();
}

// The same on a device two hours slow: the first correction stays in force.
{
    const firstVisit = { serverNowMs: OPENS_AT - 4 * HOUR };
    mount({ ...firstVisit, deviceStart: OPENS_AT - 6 * HOUR }).app.unmount();
    const { app, countdown } = mount({ ...firstVisit, deviceStart: OPENS_AT - 5 * HOUR });
    assert.deepEqual(countdown.parts.value, { days: 0, hours: 3, minutes: 0, seconds: 0 });
    app.unmount();
}

// Back after the other page was reloaded: a new run of the scripts, the same tab.
{
    const firstVisit = { serverNowMs: OPENS_AT - 7 * HOUR };
    mount(firstVisit).app.unmount();
    const { useOpeningCountdown: afterReload } = await import('../../resources/js/composables/useOpeningCountdown.js?reloaded');
    const { app, countdown } = mount({ ...firstVisit, deviceStart: OPENS_AT - HOUR, navigation: 'reload', use: afterReload });
    assert.deepEqual(countdown.parts.value, { days: 0, hours: 1, minutes: 0, seconds: 0 });
    app.unmount();
}

// A tab without storage still counts, and remembers while the page lives.
{
    const { sessionStorage } = window;
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { throw new Error('blocked'); } });
    const firstVisit = { serverNowMs: OPENS_AT - 9 * HOUR };
    mount(firstVisit).app.unmount();
    const { app, countdown } = mount({ ...firstVisit, deviceStart: OPENS_AT - 2 * HOUR });
    assert.equal(countdown.parts.value.hours, 2);
    app.unmount();
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: sessionStorage });
}

// The game has opened: one reload.
{
    assert.equal(reloads, 0, 'nothing has reloaded the page so far');
    const { app } = mount({ serverNowMs: OPENS_AT + SECOND, answer: async () => true });
    await pass(31 * SECOND);
    assert.equal(reloads, 1);
    app.unmount();
}

// The visitor moves on while a check is on its way: its answer does not touch
// the page he is on now, and no new one is scheduled.
{
    reloads = 0;
    let openTheGame;
    const { app, checks } = mount({ serverNowMs: OPENS_AT + SECOND, answer: () => new Promise((resolve) => { openTheGame = resolve; }) });
    await pass(31 * SECOND);
    assert.equal(checks.length, 1);
    app.unmount();
    openTheGame(true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reloads, 0);
    assert.equal(timers.size, 0);
}

console.log('opening-countdown: OK');
