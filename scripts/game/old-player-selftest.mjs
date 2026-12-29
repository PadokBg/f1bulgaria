/**
 * What an earlier release left in the player's browser, read by this one:
 * settings, sound, the rescue look, personal ghosts, a waiting lap, hints and
 * Auto's memory, in their old shapes (production b5497a08, SIM 3, race rules 2)
 * and damaged ones. Nothing may throw, a damaged value means the default, and
 * a waiting lap of the old game is dropped before anybody sees it.
 *
 * And the runs that wait there for the server (usePendingGameRun.js): the best
 * of every board, whose they are, how they go out, and that the page's words
 * about them are true.
 *
 *   node scripts/game/old-player-selftest.mjs
 *
 * The page and Game.js cannot be imported in Node, so their own functions are
 * cut out of the source and run here: a rename there turns this test red.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { needsSignIn, pendingRunMs, pendingRuns, refusedForGood, sendPendingRuns, stashPendingRun } from '../../resources/js/composables/usePendingGameRun.js';
import * as firstRun from '../../resources/js/game/firstRun.js';
import { formatLapTime } from '../../resources/js/game/format.js';
import { createQualityMemory } from '../../resources/js/game/qualityGovernor.js';
import { RACE_PENALTY_MS, RACE_VERSION } from '../../resources/js/game/race.js';
import { SIM_VERSION, decodeFrames } from '../../resources/js/game/sim.js';

const source = (path) => readFileSync(new URL(`../../resources/js/${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const cut = (text, from, to) => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `not found in the source: ${from}`);

    return text.slice(start, end + to.length);
};

const store = new Map();
const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
    key: (index) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
};
globalThis.window = { localStorage };

const DAMAGED = ['', 'null', '[]', '5', '"x"', '{', '{"v":3', 'undefined', '\u0000', '{"v":null,"e":null}', '{"v":3,"e":[1]}'];

// ── Settings ────────────────────────────────────────────────────────────────
const page = source('Pages/Game/Index.vue');
const names = [...cut(page, 'const DEFAULT_SETTINGS = Object.freeze({', '\n});').matchAll(/^ {4}(\w+):/gm)].map((match) => match[1]);
const settingsCode = [
    cut(page, "const SETTINGS_KEY = '", '\n'),
    cut(page, 'const DEFAULT_SETTINGS = Object.freeze({', '\n});'),
    'const settings = { value: { ...DEFAULT_SETTINGS } };',
    cut(page, 'const HALO_COLUMN_OPTIONS = [', '\n];'),
    cut(page, 'const ONBOARD_FOV_MIN = ', '\n'),
    cut(page, 'const ONBOARD_FOV_MAX = ', '\n'),
    cut(page, 'const VISOR_TINT_OPTIONS = [', '\n];'),
    cut(page, 'const WHEEL_FRAMING_OPTIONS = [', '\n];'),
    cut(page, 'const QUALITY_OPTIONS = [', '\n];'),
    cut(page, 'const isValidSetting = (key, value) => {', '\n};'),
    cut(page, 'const loadSettings = () => {', '\n};'),
    'loadSettings(); return { read: settings.value, defaults: DEFAULT_SETTINGS };',
].join('\n');
const readSettings = (raw) => {
    store.clear();
    if (raw !== undefined) {
        store.set('padok-game-settings', raw);
    }

    return new Function('window', 'ONBOARD_STYLE_MODES', 'isRaceLevel', 'isRaceLaps', settingsCode)(
        globalThis.window, ['broadcast', 'pilot'], (value) => ['novak', 'pilot', 'champion'].includes(value), (value) => value === 1 || value === 3,
    );
};

const OLD_SETTINGS = { camera: 'onboard', muted: false, volume: 0.35, quality: 'ultra', motionBlur: false, weather: 'wet', compactHud: true, radioVoice: false };
{
    const { read, defaults } = readSettings(JSON.stringify(OLD_SETTINGS));
    assert.deepEqual(read, { ...defaults, ...OLD_SETTINGS }, 'the old choices stay, every new setting starts at its default');
    for (const raw of [undefined, ...DAMAGED]) {
        assert.deepEqual(readSettings(raw).read, defaults, `defaults for ${raw}`);
    }
    const hostile = Object.fromEntries(names.map((name) => [name, { a: 1 }]));
    for (const value of [hostile, Object.fromEntries(names.map((name) => [name, -7])), Object.fromEntries(names.map((name) => [name, 'x']))]) {
        assert.deepEqual(readSettings(JSON.stringify(value)).read, defaults, 'a value of another shape is not taken');
    }
    assert.equal(readSettings('{"volume":null,"muted":null}').read.volume, null, 'an untouched old volume is still „not chosen“');
}

// The first start refits this save once (old-settings-selftest has the whole
// of it): the heavy level goes to „Авто“ and the old rescue mark goes.
{
    const KEYS = { settingsKey: 'padok-game-settings', safeGraphicsKey: 'padok-game-safe-graphics' };
    const firstStart = (raw, rescue) => {
        store.clear();
        store.set(KEYS.settingsKey, raw);
        if (rescue !== undefined) {
            store.set(KEYS.safeGraphicsKey, rescue);
        }
        firstRun.refitOldSave(localStorage, KEYS);

        return { raw: store.get(KEYS.settingsKey), rescue: store.get(KEYS.safeGraphicsKey) };
    };
    const { raw, rescue } = firstStart(JSON.stringify(OLD_SETTINGS), '1');
    const { read, defaults } = readSettings(raw);
    assert.deepEqual(read, { ...defaults, ...OLD_SETTINGS, quality: 'auto' }, 'only the heavy level changes');
    assert.equal(rescue, undefined, 'the new shaders get their try');
    assert.equal(firstRun.settingsPredateRelease(raw), true, 'and he is still no newcomer');

    const chosen = JSON.stringify({ ...JSON.parse(raw), quality: 'ultra' });
    assert.deepEqual(firstStart(chosen, firstRun.SAFE_GRAPHICS_MARK), { raw: chosen, rescue: firstRun.SAFE_GRAPHICS_MARK }, 'what this release saved stays');
    for (const damaged of DAMAGED.filter((value) => !value.startsWith('{"v"'))) {
        assert.deepEqual(firstStart(damaged, '1'), { raw: damaged, rescue: undefined }, `damaged settings are left alone: ${damaged}`);
    }
    const call = page.indexOf('refitOldSave(window.localStorage');
    assert.ok(call > 0 && call < page.indexOf('ref(readSafeGraphics())') && call < page.indexOf('\n    loadSettings();'), 'before the page reads either');
}

// ── Sound ───────────────────────────────────────────────────────────────────
const sound = source('game/sound.js');
const readSound = new Function('localStorage', 'clamp01', [
    cut(sound, "const MUTE_KEY = '", '\n'), cut(sound, "const VOLUME_KEY = '", '\n'),
    cut(sound, 'function readMuted() {', '\n}'), cut(sound, 'function readVolume() {', '\n}'),
    'return { muted: readMuted(), volume: readVolume() };',
].join('\n'));
const soundOf = (muted, volume) => {
    store.clear();
    store.set('padok-game-muted', muted);
    store.set('padok-game-volume', volume);

    return readSound(localStorage, (value) => Math.min(1, Math.max(0, value)));
};
assert.deepEqual(soundOf('0', '0.35'), { muted: false, volume: 0.35 });
assert.deepEqual(soundOf('1', '1'), { muted: true, volume: 1 });
for (const raw of DAMAGED.filter((value) => value !== '5')) {
    assert.deepEqual(soundOf(raw, raw), { muted: false, volume: 1 }, `a damaged sound setting is heard: ${raw}`);
}

// ── Personal ghosts ─────────────────────────────────────────────────────────
const game = source('game/Game.js');
const ghostBody = cut(game, '    #loadGhost() {\n', '\n    }\n').replace('    #loadGhost() {', '').replace(/\}\s*$/, '');
const loadGhost = new Function(
    'localStorage', 'ghostKey', 'SIM_VERSION', 'decodeFrames', 'validSectors', 'sectorsFromFrames', 'ticksToMs', 'FRAME_EVERY', ghostBody,
);
const ghostOf = (raw) => {
    store.clear();
    store.set('padok-ghost-monza', raw);

    return loadGhost.call({ track: { slug: 'monza' } }, localStorage, (slug) => `padok-ghost-${slug}`, SIM_VERSION, decodeFrames,
        () => null, () => null, (ticks) => ticks, 4);
};
const official = JSON.parse(readFileSync(new URL('../../public/game-ghosts/monza.json', import.meta.url), 'utf8'));
assert.equal(ghostOf(JSON.stringify({ v: 3, lapTicks: official.lapTicks, frames: official.frames })), null, 'a ghost of the old physics is no rival');
assert.ok(ghostOf(JSON.stringify({ v: SIM_VERSION, lapTicks: official.lapTicks, frames: official.frames })), 'the control: a ghost of today is read');
for (const raw of [...DAMAGED, `{"v":${SIM_VERSION}}`, `{"v":${SIM_VERSION},"lapTicks":9,"frames":7}`]) {
    assert.equal(ghostOf(raw), null, `a damaged ghost is no ghost: ${raw}`);
}

// ── A waiting run ───────────────────────────────────────────────────────────
const VERSIONS = { simVersion: SIM_VERSION, raceVersion: RACE_VERSION };
const HOUR = 3_600_000;
const lap = (over = {}) => ({ kind: 'lap', track: 'monza', sim_version: SIM_VERSION, payload: { track: 'monza', lap_ms: 96400, trace: 'x' }, saved_at: Date.now(), ...over });
const lapOf = (ms, track = 'monza') => lap({ track, payload: { track, lap_ms: ms, trace: `lap ${ms}` } });
const raceOf = (ms, { penalties = 0, laps = 3, level = 'champion', version = RACE_VERSION } = {}) => ({
    kind: 'race', track: 'monza', sim_version: SIM_VERSION,
    payload: { track: 'monza', race_ms: ms, penalties, laps, level, trace: `race ${ms}`, race_version: version },
});
const seenBy = (userId) => pendingRuns({ userId, ...VERSIONS }).map((run) => `${run.kind} ${pendingRunMs(run)}`);

// The one place of the old release is read once and carried over, for a guest; what cannot be sent is thrown away.
const OLD_KEY = 'padok.pending_game_run';
const waiting = (raw) => {
    store.clear();
    store.set(OLD_KEY, typeof raw === 'string' ? raw : JSON.stringify(raw));

    return pendingRuns({ userId: null, ...VERSIONS });
};
{
    const drivenAt = Date.now() - 20 * HOUR;
    const [carried, ...more] = waiting(lap({ saved_at: drivenAt }));
    assert.deepEqual([carried.payload.lap_ms, carried.user_id, carried.saved_at, more.length], [96400, null, drivenAt, 0], 'the control: a lap of today waits, for as long as before');
    assert.equal(store.has(OLD_KEY), false, 'out of its old place');
    assert.deepEqual(seenBy(7), ['lap 96400'], 'and found again in the new one');
}
assert.equal(waiting(raceOf(300000, { version: RACE_VERSION - 1 })).length, 0, 'a race of the old rules');
for (const raw of [
    lap({ sim_version: 3 }), lap({ saved_at: Date.now() - 12 * 86_400_000 }), lap({ saved_at: undefined }), lap({ kind: 'drift' }),
    lap({ payload: undefined }), lap({ payload: null }), lap({ payload: { track: 'monza' } }), lap({ track: 5 }), ...DAMAGED,
]) {
    assert.deepEqual(waiting(raw), [], `not sent: ${JSON.stringify(raw)}`);
    assert.equal(store.size, 0, `and thrown away: ${JSON.stringify(raw)}`);
    // The same in a place of today.
    store.set('padok.pending_run/guest/lap/monza', typeof raw === 'string' ? raw : JSON.stringify(raw));
    assert.deepEqual(seenBy(7), [], `not sent: ${JSON.stringify(raw)}`);
    assert.equal(store.size, 0, `and thrown away: ${JSON.stringify(raw)}`);
}

// The best run of every board waits, whatever is driven after it, and the page hears which time that is.
{
    store.clear();
    assert.equal(stashPendingRun(lapOf(96400)), 96400);
    assert.equal(stashPendingRun(lapOf(104900)), 96400, 'a slower lap: the faster one waits');
    assert.equal(stashPendingRun(lapOf(101000, 'spa')), 101000, 'another track has a place of its own');
    assert.equal(stashPendingRun(raceOf(300000, { penalties: 2 })), 300000 + 2 * RACE_PENALTY_MS, 'a race too, by its total time');
    assert.equal(stashPendingRun(raceOf(305000)), 305000, 'fewer penalties, a better total');
    assert.equal(stashPendingRun(raceOf(306000)), 305000);
    assert.equal(stashPendingRun(raceOf(100000, { laps: 1 })), 100000, 'another length is another board');
    assert.equal(stashPendingRun(raceOf(320000, { level: 'novak' })), 320000, 'another level as well');
    assert.deepEqual(seenBy(null).sort(), ['lap 101000', 'lap 96400', 'race 100000', 'race 305000', 'race 320000']);
    assert.equal(stashPendingRun(lapOf(95000)), 95000, 'a faster one takes the place');
    assert.deepEqual(seenBy(null).filter((run) => run.startsWith('lap 9')), ['lap 95000']);

    // A run the server would refuse is no competition.
    store.clear();
    stashPendingRun({ ...lapOf(60000), sim_version: SIM_VERSION - 1 });
    stashPendingRun(raceOf(200000, { version: RACE_VERSION - 1 }));
    assert.equal(stashPendingRun(lapOf(96400)), 96400);
    assert.equal(stashPendingRun(raceOf(300000)), 300000);

    for (const broken of [undefined, {}, { kind: 'lap' }, lap({ track: undefined }), lap({ payload: { lap_ms: 1 } }), lap({ payload: { lap_ms: 1, trace: 'x'.repeat(620001) } })]) {
        assert.equal(stashPendingRun(broken), null);
    }
}

// A day from the drive itself, whatever is driven after it (the privacy page says „до 24 часа“).
{
    const realNow = Date.now;
    store.clear();
    stashPendingRun(lapOf(96400));
    Date.now = () => realNow() + 20 * HOUR;
    assert.equal(stashPendingRun(lapOf(104900)), 96400);
    Date.now = () => realNow() + 23 * HOUR;
    assert.deepEqual(seenBy(7), ['lap 96400'], 'whoever signs in on the way does not start a new day');
    Date.now = () => realNow() + 25 * HOUR;
    assert.equal(stashPendingRun(lapOf(104900), 7), 104900, 'an old one is no competition');
    assert.deepEqual(seenBy(8), []);
    Date.now = () => realNow() + 50 * HOUR;
    assert.deepEqual(seenBy(8), []);
    assert.equal(store.size, 0, 'thrown away, whoever\'s it was');
    Date.now = realNow;
}

// Whose a run is: a guest's belongs to whoever signs in first, a player's to nobody else.
{
    store.clear();
    stashPendingRun(lapOf(96400));
    stashPendingRun(raceOf(300000), 7);
    assert.deepEqual(seenBy(null).sort(), ['lap 96400', 'race 300000'], 'with nobody signed in the lobby lists them all');
    assert.deepEqual(seenBy(8), ['lap 96400'], 'never the race of player 7');
    assert.deepEqual(seenBy(7), ['race 300000'], 'the lap is player 8\'s from now on');
    assert.deepEqual(seenBy(8), ['lap 96400'], 'and still waits for him');

    // Both a guest's and his own on one board: the best one goes.
    stashPendingRun(lapOf(95000));
    assert.deepEqual(seenBy(8), ['lap 95000']);
    stashPendingRun(lapOf(99000));
    assert.deepEqual(seenBy(8), ['lap 95000']);
    assert.equal(store.size, 2);
}

// A full storage: the new run is not promised, and none that waits makes room for it. Blocked storage: nothing waits.
{
    store.clear();
    stashPendingRun(lapOf(96400));
    const { setItem } = localStorage;
    localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    assert.equal(stashPendingRun(lapOf(101000, 'spa')), null);
    assert.equal(stashPendingRun(lapOf(90000)), null);
    assert.deepEqual(seenBy(7), ['lap 96400'], 'and it goes out from the guest\'s place');
    localStorage.setItem = setItem;
    globalThis.window = { get localStorage() { throw new Error('SecurityError'); } };
    assert.equal(stashPendingRun(lapOf(96400)), null);
    assert.deepEqual(seenBy(7), []);
    globalThis.window = { localStorage };
}

// Only the server's own verdict ends the waiting: on the run, or on the account (blocked).
assert.deepEqual([422, 403].map((status) => refusedForGood({ response: { status } })), [true, true]);
for (const error of [undefined, {}, { response: { status: 419 } }, { response: { status: 429 } }, { response: { status: 500 } }, { response: { status: 404 } }]) {
    assert.equal(refusedForGood(error), false);
}
assert.deepEqual([401, 419, 422, 429, 500].filter((status) => needsSignIn({ response: { status } })), [401, 419]);
assert.equal(needsSignIn(undefined), false);

// They go out one after the other, the newest first, to their own addresses.
{
    const realNow = Date.now;
    const waitAll = () => {
        store.clear();
        [lapOf(96400), raceOf(300000), lapOf(101000, 'spa')].forEach((run, i) => {
            Date.now = () => realNow() + i;
            stashPendingRun(run);
        });
        Date.now = realNow;

        return pendingRuns({ userId: 7, ...VERSIONS });
    };
    const sent = [];
    const all = await sendPendingRuns(waitAll(), async (url, payload) => {
        sent.push([url, payload.trace]);

        return { data: { rank: sent.length } };
    });
    assert.deepEqual(sent, [['/game/lap', 'lap 101000'], ['/game/race', 'race 300000'], ['/game/lap', 'lap 96400']]);
    assert.deepEqual(all.saved.map(({ run, data }) => [run.track, data.rank]), [['spa', 1], ['monza', 2], ['monza', 3]]);
    assert.deepEqual([all.refused, all.waiting, all.signedOut, store.size], [[], [], false, 0], 'nothing waits any more');

    // One answer each: refused, an ended session, no network. Only the refused one is gone.
    const answers = [{ response: { status: 422, data: { message: 'Старо време.' } } }, { response: { status: 401 } }, new Error('Network Error')];
    const mixed = await sendPendingRuns(waitAll(), () => Promise.reject(answers.shift()));
    assert.deepEqual(mixed.refused.map(({ run, message }) => [run.payload.trace, message]), [['lap 101000', 'Старо време.']]);
    assert.deepEqual([mixed.saved, mixed.waiting.map((run) => run.payload.trace)], [[], ['race 300000', 'lap 96400']]);
    assert.equal(mixed.signedOut, true);
    assert.deepEqual(seenBy(7).sort(), ['lap 96400', 'race 300000']);

    // A better lap that was kept while this one was on its way stays.
    store.clear();
    stashPendingRun(lapOf(96400), 7);
    await sendPendingRuns(pendingRuns({ userId: 7, ...VERSIONS }), async () => {
        stashPendingRun(lapOf(95000), 7);

        return { data: { rank: 1 } };
    });
    assert.deepEqual(seenBy(7), ['lap 95000']);
}

// The page's own code around them: a guest's lap and race, his sign-in, a lost session.
{
    const box = (value) => ({ value });
    const posted = [];
    const claimed = [];
    let answer = null;
    const state = {
        authUser: box(null), restored: box(null), waitingRuns: box([]), signedOut: box(false), selectedTrack: box(null), bests: box('old'), userBests: box('old'), leaderboard: box('old'),
        props: { simVersion: SIM_VERSION, raceVersion: RACE_VERSION }, pendingRuns, sendPendingRuns, claimFreeTrack: (slug) => claimed.push(slug),
        window: { axios: { post: (url, payload) => { posted.push([url, payload.trace]); return answer(url); } } },
    };
    const submit = new Function(...Object.keys(state), `${cut(page, 'const submitPendingRuns = async () => {', '\n};')} return submitPendingRuns;`)(...Object.values(state));
    store.clear();
    stashPendingRun(lapOf(96400));
    stashPendingRun(lapOf(104900));
    stashPendingRun(raceOf(300000));
    await submit();
    assert.deepEqual([posted, state.waitingRuns.value.length, state.restored.value], [[], 2, null], 'nobody is signed in: nothing leaves, the lobby knows of both');

    state.authUser.value = { id: 7 };
    state.selectedTrack.value = { slug: 'monza' };
    answer = async (url) => ({ data: url === '/game/lap' ? { rank: 3, bests: 'new', user_bests: 'new', top: 'new' } : { rank: 1 } });
    const sending = submit();
    assert.deepEqual(state.restored.value, { saving: 2 });
    await submit();
    await sending;
    assert.deepEqual(posted.splice(0).sort(), [['/game/lap', 'lap 96400'], ['/game/race', 'race 300000']], 'the best lap and the race, once each');
    assert.deepEqual([state.restored.value.saved.length, state.waitingRuns.value, claimed, store.size], [2, [], ['monza'], 0]);
    assert.deepEqual([state.bests.value, state.userBests.value, state.leaderboard.value], ['new', 'new', 'new'], 'the board on the screen');

    stashPendingRun(lapOf(95000), 7);
    answer = () => Promise.reject({ response: { status: 401 } });
    await submit();
    assert.deepEqual([state.signedOut.value, state.waitingRuns.value.length, posted.splice(0).length], [true, 1, 1], 'it waits, and the lobby asks for the sign-in');
    state.authUser.value = { id: 8 };
    await submit();
    assert.deepEqual([posted, state.waitingRuns.value], [[], []], 'never under another name');
}

// What the page says of them, by its own code.
{
    const box = (value) => ({ value });
    const formatMs = (ms) => formatLapTime(ms / 1000);
    const signedOut = box(false);
    const keep = new Function('signedOut', 'authUser', 'needsSignIn', 'refusedForGood', 'stashPendingRun', 'pendingRunMs', 'formatMs', `${cut(page, 'const keepUnsentRun = (error, kind, payload) => {', '\n};')} return keepUnsentRun;`)(
        signedOut, box({ id: 7 }), needsSignIn, refusedForGood, stashPendingRun, pendingRunMs, formatMs,
    );
    const words = (status, ms) => keep({ response: { status } }, 'lap', { ...lapOf(ms).payload, sim_version: SIM_VERSION });
    store.clear();
    assert.deepEqual([words(422, 90000), words(403, 90000)], [null, null], 'the server\'s own words for a refused one');
    assert.equal(store.size, 0);
    assert.equal(words(500, 96400), 'Времето още не е записано, но го пазим тук. Презареди страницата и ще го изпратим.');
    assert.equal(words(429, 104900), 'Времето не е записано. Тук пазим по-бързото ти: 1:36.400. Презареди страницата и ще го изпратим.');
    assert.equal(signedOut.value, false);
    for (const status of [401, 419]) {
        assert.equal(words(status, 96400), 'Времето още не е записано, но го пазим тук. Вече не си вписан: влез отново и ще го запишем.');
        assert.equal(signedOut.value, true);
    }
    assert.equal(words(401, 104900), 'Времето не е записано. Тук пазим по-бързото ти: 1:36.400. Вече не си вписан: влез отново и ще го запишем.');
    assert.deepEqual([seenBy(8), seenBy(7)], [[], ['lap 96400']], 'kept under the player\'s id');
    assert.equal(page.match(/const kept = keepUnsentRun\(e, '(?:lap|race)', payload\);/g)?.length, 2, 'a lap and a race that did not arrive both wait');

    const notesOf = ({ user = null, waits = [], restored = null, ended = false }) => new Function(
        'computed', 'authUser', 'restored', 'waitingRuns', 'signedOut', 'pendingRunMs', 'formatMs', 'trackNameBg',
        `${cut(page, 'const runTrack = (run) => ', ';\n')} ${cut(page, 'const runName = (run) => ', ';\n')} ${cut(page, 'const runNotes = computed(() => {', '\n});')} return runNotes;`,
    )((read) => read(), box(user), box(restored), box(waits), box(ended), pendingRunMs, formatMs, (track) => ({ monza: 'Монца', spa: 'Спа' })[track.slug]);
    const line = (note) => [note.text, ...(note.signIn ? [note.signIn] : [])].join(' ');
    const player = { id: 7 };
    const own = (run) => ({ ...run, user_id: 7 });
    const guest = (run) => ({ ...run, user_id: null });
    assert.deepEqual(notesOf({}), [], 'nothing waits, nothing is said');
    assert.deepEqual(notesOf({ waits: [guest(lapOf(96400))] }).map(line), ['Незаписано време: Монца (1:36.400). Влез и ще го запишем']);
    assert.deepEqual(notesOf({ waits: [guest(lapOf(96400)), guest(raceOf(300000, { penalties: 1 }))] }).map(line),
        ['Незаписани времена: Монца (1:36.400), състезание на Монца (5:05.000). Влез и ще ги запишем']);
    assert.deepEqual(notesOf({ waits: [own(lapOf(96400))] }).map(line), ['Незаписано време: Монца (1:36.400). Пазим го за профила, който го е направил. Влез и ще го запишем'],
        'a player\'s lap on a shared computer: true for whoever reads it');
    assert.deepEqual(notesOf({ user: player, ended: true, waits: [own(lapOf(96400))] }).map(line), notesOf({ waits: [own(lapOf(96400))] }).map(line), 'the session has ended under an open page');
    assert.deepEqual(notesOf({ user: player, waits: [own(lapOf(96400))] }).map(line), ['Незаписано време: Монца (1:36.400). Презареди страницата и ще го изпратим.']);
    assert.deepEqual(notesOf({ user: player, restored: { saving: 1 } }).map(line), ['Записваме времето ти…']);
    assert.deepEqual(notesOf({ user: player, restored: { saving: 2 }, waits: [own(lapOf(96400)), own(raceOf(300000))] }).map(line), ['Записваме времената ти…']);
    const saved = [{ run: own(lapOf(96400)), data: { rank: 3 } }, { run: own(raceOf(300000)), data: { rank: 1 } }];
    assert.deepEqual(notesOf({ user: player, restored: { saved: saved.slice(0, 1), refused: [] } }).map(line), ['Готово — времето ти на Монца е в класацията. Позиция №3.']);
    assert.deepEqual(notesOf({ user: player, restored: { saved: saved.slice(1), refused: [] } }).map(line), ['Готово — състезанието ти на Монца е в класацията. Позиция №1.']);
    const refused = [{ run: own(lapOf(101000, 'spa')) }, { run: own(raceOf(320000)), message: 'Профилът ти е блокиран и времето не се записа.' }];
    assert.deepEqual(notesOf({ user: player, restored: { saved, refused } }).map((note) => [line(note), note.good === true]), [
        ['Готово — времената ти са в класацията: Монца (№3), състезание на Монца (№1).', true],
        ['Не се записа: Спа. Карай пак — вече си вписан и новото време ще влезе в класацията.', false],
        ['Не се записа: състезание на Монца. Профилът ти е блокиран и времето не се записа.', false],
    ], 'the server\'s own words, where it has any');
    assert.match(page, /<div v-if="!selectedTrack && runNotes\.length" [^>]*role="status">/, 'in the lobby');
    assert.match(page, /<a v-if="note\.signIn" href="\/game\/save-lap"/, 'with the way in that leads back to the game');
    assert.match(page, /onMounted\(submitPendingRuns\);\nwatch\(selectedTrack, \(track\) => \{\n    if \(track === null\) \{\n        submitPendingRuns\(\);/, 'at the opening and at every return to the lobby');
}

// ── First run, hints, Auto's memory ─────────────────────────────────────────
assert.equal(firstRun.settingsPredateRelease(JSON.stringify(OLD_SETTINGS)), true, 'a player of the old game is no newcomer');
for (const raw of [undefined, null, ...DAMAGED]) {
    assert.doesNotThrow(() => firstRun.settingsPredateRelease(raw));
    store.clear();
    if (typeof raw === 'string') {
        for (const key of [firstRun.HINTS_KEY, firstRun.FIRST_RUN_KEY, firstRun.THROTTLE_ASKED_KEY, 'padok-game-quality']) {
            store.set(key, raw);
        }
    }
    assert.doesNotThrow(() => firstRun.throttleAsked(localStorage), `throttleAsked: ${raw}`);
    assert.doesNotThrow(() => firstRun.markHintSeen(localStorage, 'brake'), `markHintSeen: ${raw}`);
    const memory = createQualityMemory({ gpu: 'apple', width: 390, height: 844, dpr: 3, storage: localStorage });
    assert.equal(memory.stage, 0, `Auto starts from the top: ${raw}`);
    const state = { cadenceRefScale: 1 };
    assert.doesNotThrow(() => memory.seedJump(state));
    assert.equal(state.renderScale, 1, 'at the full resolution');
}

console.log('old-player: OK');
