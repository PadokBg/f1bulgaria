/**
 * Step 7 W5 (PAGE): the runs the /game page starts without the pre-start, and what they leave alone.
 *
 *   W5.4   a lost context while driving: the new Game picks up the mode, the camera and the transmission, and the page
 *          arms it itself right after `ready`, in the order PAGE-Game.js.md §5 promises the lab's kit; the presentation
 *          (fullscreen, the landscape, the tilt) stays, because there is no tap to ask for it again; one loss report,
 *          then the same report with `rebuild_ms`. A paused run, one whose page is hidden, or one whose full screen went
 *          meanwhile waits on the pause sheet, which says that it starts over; „Продължи“ brings the full screen back.
 *          A loss under the result waits until the player leaves it: a new lap, a new race, R (W2-REC-1) or a duel
 *          from the board (W2-REC-2). A loss before the run (the pre-start, a load) keeps the pre-start.
 *   W5.5   the lite offer: asked for once per device, never where the answer cannot be kept; a yes is a new Game in the
 *          rescue look, armed like a rebuild, never a live switch.
 *   W5.2, W5.7  the room chunk settles before `new Game`; the car's bytes start when the Game chunk is in, once per page.
 *   W5.12  the hotlap: a toast, the save and the next run after Game's step; a refused or an undelivered save is said
 *          on the stage.
 *   W8     the browsers the lab does not have: an iPad is asked for the landscape alone, not for Safari's full screen;
 *          the photo of an Android in-app browser, which drops the download, tells the way to Chrome.
 *
 * What the drive notes do with them (the toast, the reaction, the offer's answer) is drive-notes-selftest's.
 *
 * The proof runs the page's own code, cut from Index.vue (page-load-marks-selftest's method), on a stubbed Game and a
 * virtual clock, with the real recoveryPolicy.js, failureCopy.js and failureBeacon.js. Every other free name of the page
 * is an inert stub. CPU only: no browser, no build, no network.
 *
 * Usage: node scripts/game/page-rebuild-selftest.mjs [another Index.vue]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { needsSignIn, pendingRunMs, refusedForGood } from '../../resources/js/composables/usePendingGameRun.js';
import { createFailureBeacon, failureContext, sessionErrorData } from '../../resources/js/game/failureBeacon.js';
import { RECOVERY_COPY, classify, isChunkLoadError, tagFailure } from '../../resources/js/game/failureCopy.js';
import * as policy from '../../resources/js/game/recoveryPolicy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const page = readFileSync(process.argv[2] ?? join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');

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

/** A top-level `const name = …` statement of the page's script: a block through its closing line at column 0, else through its semicolon. */
function statement(name) {
    const start = page.indexOf(`\nconst ${name} = `);
    assert.ok(start >= 0, `Index.vue declares ${name}`);
    assert.equal(page.indexOf(`\nconst ${name} = `, start + 1), -1, `${name} is declared once`);
    const lines = page.slice(start + 1).split('\n');
    const last = lines.findIndex(/[{([]$/.test(lines[0]) ? (line) => /^[\])}].*;$/.test(line) : (line) => /;(?:\s*\/\/.*)?$/.test(line));
    assert.ok(last >= 0, `${name} ends`);
    return lines.slice(0, last + 1).join('\n');
}

/** A top-level `let name = …;` line of the page's script. */
function letLine(name) {
    const match = page.match(new RegExp(`^let ${name} = [^\\n]*;`, 'm'));
    assert.ok(match, `Index.vue declares let ${name}`);
    return match[0];
}

/** A top-level `function name(…) {…}` of the page's script. */
function functionBlock(name) {
    const start = page.indexOf(`\nfunction ${name}(`);
    assert.ok(start >= 0, `Index.vue declares function ${name}`);
    return page.slice(start + 1, page.indexOf('\n}\n', start) + 2);
}

const LETS = ['GameClass', 'attemptCount', 'attemptStartedAt', 'captureWasImmersive', 'deferredRebuild', 'exitingFullscreen', 'failureTrack', 'firstMinute', 'fullscreenRetryPending',
    'gameLoadRun', 'gameScrollState', 'loadNumbersDue', 'loadStage', 'loadWatch', 'mobilePresentationRun', 'pageAlive', 'previousTarget', 'rebuildToken', 'recoveryState', 'resumeTimer',
    'returnTrackSlug', 'tiltPermissionPending', 'webglProbeResult', 'windowedByChoice'];
const STATEMENTS = ['RIVAL_COUNT', 'SAFE_GRAPHICS', 'LITE_OFFER_KEY', 'loadBar', 'localStore', 'setLoadStage', 'markLoadProgress', 'runtimeStage',
    'pageVisible', 'failureContextNow', 'NO_CONTEXT_MESSAGE', 'CONTEXT_REFUSED_PATTERN', 'creationFailure', 'useSafeGraphics', 'startLiteMode', 'startAgain', 'resumeOf', 'actOnFailure', 'reportFailure', 'handleFailure',
    'reportCarModelFallback', 'runDeferredRebuild', 'newLap', 'newRace', 'restart', 'duelFromBoard', 'startGame', 'beginLap', 'resetRun', 'quit', 'teardown', 'isDriving',
    'holdPause', 'onInterruption', 'RESUME_COUNT_FROM', 'resumeDriving', 'takePhoto', 'enterCapture', 'hotlapAvailable', 'onFinish', 'keepUnsentRun', 'submitLap'];
/** The page's own full-screen code (`ownScreen`); without it these are stubs that only note the call. */
const SCREEN = ['canRequestFullscreen', 'hasUserActivation', 'exitRootFullscreen', 'requestRootFullscreen', 'enterImmersive', 'leaveImmersive', 'toggleImmersive', 'restoreImmersiveForNextRun',
    'onFullscreenChange', 'onImmersiveVisibility', 'onImmersiveKeydown', 'requestMobileLandscape', 'leaveMobilePresentation'];

const LOAD_MS = 200;
const READY_MS = 2000;
const SCREEN_MS = 400;
const CAR = '/game-models/padok-car.glb?v=0a1b2c3d';

/**
 * The page's code on a stubbed Game. `calls` lists what the page asked of the Game and of the browser, in order; `sent`
 * the failure reports as they would leave the page. `ownScreen`: the page's own full-screen code, on a browser that
 * answers its requests after SCREEN_MS (with `refused`: no) and, like Chrome, tells a hidden tab of a change only once it
 * is visible again.
 */
function harness({
    mobile = false, mode = 'solo', camera = 'onboard', transmission = 'manual', player = true, store = new Map(), storage = 'works', room = null, roomMs = 0, readyMs = READY_MS,
    ownScreen = false, refused = false, userAgent = '',
} = {}) {
    let now = 1000;
    let serial = 0;
    const timers = [];
    const calls = [];
    const sent = [];
    const games = [];
    const requests = [];
    const listeners = new Set();
    const log = (name) => (...args) => {
        calls.push([name, ...args]);
    };
    const at = (ms, work) => {
        serial += 1;
        timers.push({ id: serial, due: now + (ms ?? 0), work });
        return serial;
    };
    const wait = (ms, value) => new Promise((resolve) => at(ms, () => resolve(value)));
    /** Lets `ms` pass: every timer due by then runs in its order, with the promises between them settled. */
    const pass = async (ms) => {
        const end = now + ms;
        for (;;) {
            await new Promise((resolve) => setImmediate(resolve));
            const next = timers.filter((timer) => timer.due <= end).sort((a, b) => a.due - b.due || a.id - b.id)[0];
            if (next === undefined) {
                break;
            }
            timers.splice(timers.indexOf(next), 1);
            now = Math.max(now, next.due);
            next.work();
        }
        now = end;
    };

    class StubGame {
        constructor(canvas, data, onTelemetry, onFinish, options) {
            Object.assign(this, { options, onFinish, lowPower: mobile, renderTierName: mobile ? 'phone' : 'high', roomFallback: room, builtAt: now });
            Object.assign(this, { running: false, started: false, paused: false, failed: false, constructed: true, launch: null });
            this.ready = Promise.race([wait(readyMs), new Promise((resolve, reject) => {
                this.fail = reject;
            })]).then(() => {
                calls.push(['ready']);
            });
            calls.push(['new Game']);
            games.push(this);
        }

        startAttract() { calls.push(['startAttract']); }
        setTransmission(value) { calls.push(['setTransmission', value]); }
        setOpponents(count, options) {
            calls.push(['setOpponents', count, options]);
            this.launch = count > 0 ? {} : null;
        }

        setBrakeCue() {}
        setSteerAssist() {}
        setCameraMode(value) { calls.push(['setCameraMode', value]); }
        start() {
            calls.push(['start']);
            Object.assign(this, { running: true, started: true });
            this.onLaunch(this.launch ? 0 : null);
        }

        setPauseHold(held) {
            calls.push(['setPauseHold', held]);
            Object.assign(this, { paused: held, running: !held });
        }

        reset(keep) { calls.push(['reset', keep]); }
        setRivalGhost() { return true; }
        dispose() { calls.push(['dispose']); }
        resize() {}

        /** The context is lost: Game.#fail stops the loop and tells the page. */
        lose() {
            Object.assign(this, { contextLost: true, failed: true, running: false });
            this.onFatalError(new Error('context lost'));
        }

        /** A later phase of the construction throws (W5.3): the page hears of it, then `ready` rejects. */
        breakWhileBuilding(error) {
            Object.assign(this, { constructed: false, failed: true });
            this.onFatalError(error);
            this.fail(error);
        }
    }

    const box = (value) => ({ value });
    const document = {
        hidden: false,
        visibilityState: 'visible',
        fullscreenElement: ownScreen ? null : {},
        documentElement: { style: {} },
        body: { style: {} },
        hasFocus: () => true,
        addEventListener: (type, listener) => type === 'visibilitychange' && listeners.add(listener),
        removeEventListener: (type, listener) => listeners.delete(listener),
    };
    let unheard = false;
    const setFullscreen = (element) => {
        document.fullscreenElement = element;
        unheard = document.hidden;
        if (!unheard) {
            state.onFullscreenChange();
        }
    };
    if (ownScreen) {
        document.documentElement.requestFullscreen = () => {
            calls.push(['requestFullscreen']);
            return wait(SCREEN_MS).then(() => (refused ? Promise.reject(new TypeError('Permissions check failed')) : setFullscreen(document.documentElement)));
        };
        document.exitFullscreen = () => {
            calls.push(['exitFullscreen']);
            return document.fullscreenElement === null ? Promise.reject(new TypeError('Not in fullscreen mode')) : wait(SCREEN_MS).then(() => setFullscreen(null));
        };
    }
    const show = (visible) => {
        Object.assign(document, { hidden: !visible, visibilityState: visible ? 'visible' : 'hidden' });
        for (const listener of [...listeners]) {
            listener();
        }
        if (visible && unheard) {
            unheard = false;
            state.onFullscreenChange();
        }
    };
    const clearTimer = (id) => {
        const index = timers.findIndex((timer) => timer.id === id);
        if (index >= 0) timers.splice(index, 1);
    };
    const explicit = {
        ...policy, RECOVERY_COPY, classify, tagFailure, isChunkLoadError, failureContext, sessionErrorData,
        ref: box, shallowRef: box, computed: (read) => ({ get value() { return read(); } }),
        failureBeacon: createFailureBeacon({
            send: async (payload) => {
                sent.push(payload);
                calls.push(['report']);
                return true;
            },
        }),
        performance: { now: () => now, mark() {}, clearResourceTimings() {} },
        Date: { now: () => 1_700_000_000_000 + now },
        console: { error() {}, warn() {}, log() {} },
        window: {
            setTimeout: (work, ms) => at(ms, work),
            clearTimeout: clearTimer,
            setInterval: (work, ms) => {
                serial += 1;
                const id = serial;
                const again = () => timers.push({ id, due: now + ms, work: () => {
                    again();
                    work();
                } });
                again();
                return id;
            },
            clearInterval: clearTimer,
            addEventListener() {},
            removeEventListener() {},
            get localStorage() {
                if (storage === 'blocked') throw new Error('SecurityError');
                if (storage === 'damaged') return { getItem() { throw new Error('NS_ERROR_FILE_CORRUPTED'); } };
                return storage === 'none' ? null : { getItem: (key) => store.get(key) ?? null };
            },
            axios: {
                get: async () => ({ data: { name: 'Съперник', lap_ms: 80_000 } }),
                post: async (url, body) => {
                    calls.push(['post', url, body.lap_ms]);
                    return { data: { total: 9 } };
                },
            },
        },
        document,
        fetch: (url, options) => {
            requests.push([url, options ?? null, now]);
            return wait(LOAD_MS, { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(8) });
        },
        importGameModule: () => {
            requests.push(['import', null, now]);
            return wait(LOAD_MS, { Game: StubGame, roomReady: wait(LOAD_MS + roomMs, null) });
        },
        probeWebGL: () => ({ webgl2: true, blocked: false, status: 'ok' }),
        watchContextCreation: () => ({ status: () => 'none', stop() {} }),
        nextTick: (work) => Promise.resolve().then(work),
        applyCamera: (instance) => instance.setCameraMode(explicit.settings.value.camera),
        isMobileDevice: () => mobile,
        isPortraitViewport: () => false,
        isFirstRun: () => false,
        cockpitLoadFor: (value) => (value === 'onboard' ? 'eager' : 'lazy'),
        lapTargetOf: () => null,
        lapTiers: null,
        fasterOf: (a, b) => a ?? b,
        emptyTelemetry: () => ({}),
        emptyGameApi: () => ({}),
        lobbyPrefetcher: null,
        props: { lobbyAssets: { car: CAR } },
        sessionTracker: { current: null, end: log('tracker.end'), pause() {}, record() {} },
        needsSignIn, pendingRunMs, refusedForGood, stashPendingRun: pendingRunMs, signedOut: box(false),
        activeDialog: {
            get value() {
                if (explicit.preStart.value) return 'prestart';
                if (explicit.replaying.value) return null;
                return explicit.raceResult.value ? 'podium' : explicit.result.value ? 'result' : null;
            },
        },
        isMobile: box(mobile),
        settings: box({ camera, quality: 'auto', muted: false, fullscreen: true, brakeCue: true, weather: 'dry', hotlap: false }),
        transmission: box(transmission),
        rivals: box(mode),
        raceChoice: box({ level: 'novak', laps: 1 }),
        browserHints: box({ chromium: true, brave: false }),
        authUser: box(player ? { id: 7 } : null),
        userBests: box({ lap_ms: 90_000, sectors_ms: [null, null, null] }),
        bests: box({ lap_ms: 88_000, sectors_ms: [null, null, null] }),
        gameApi: box({}),
        canvas: box({ width: 844, height: 390 }),
        controlMode: box('tilt'),
        resumeCount: box(0),
        navigator: { userActivation: { isActive: true }, userAgent },
        screen: {
            orientation: {
                lock: () => {
                    calls.push(['lock']);
                    return wait(SCREEN_MS);
                },
                unlock: log('unlock'),
            },
        },
        ...Object.fromEntries(['autoThrottleOn', 'cockpitAllowed'].map((name) => [name, box(true)])),
        ...Object.fromEntries(['autoThrottleActive', 'capturing', 'compactPreStart', 'firstRun', 'immersive', 'lazyPartsWanted', 'loading', 'mobileDriving', 'mobilePortrait', 'pauseHeld',
            'preStart', 'replaying', 'safeGraphics', 'stageRecovering', 'steerAssistActive', 'submitting', 'visualsV2'].map((name) => [name, box(false)])),
        ...Object.fromEntries(['analysis', 'capture', 'clipBlob', 'failure', 'game', 'launchLights', 'loadingSlug', 'pauseReason', 'raceResult', 'raceRivalInfo', 'recoveryNotice', 'result',
            'resultMeta', 'resultReference', 'resultTarget', 'resultTierBeforeMs', 'rivalInfo', 'selectedTrack', 'submitError', 'target', 'throttleQuestion',
            'trackOutline'].map((name) => [name, box(null)])),
        canvasKey: box(0),
        driveNotes: box({ showLap: log('showLap'), offerLiteMode: log('offerLiteMode') }),
        clearResult: () => {
            explicit.result.value = null;
            explicit.submitError.value = null;
        },
        clearRaceResult: () => {
            explicit.raceResult.value = null;
        },
        ...Object.fromEntries(['rememberSafeGraphics', 'sendFirstMinute', 'showStageNote', 'enterImmersive', 'requestMobileLandscape', 'leaveMobilePresentation', 'enableTilt', 'disableTilt',
            'releaseAllTouchControls', 'restoreImmersiveForNextRun', 'applyQuality', 'showFailure', 'runCountUp', 'offerGuestSave'].map((name) => [name, log(name)])),
    };

    // Every other free name is an inert stub: callable, any property is another stub, never a thenable.
    const stub = (label) => {
        const stored = new Map();
        return new Proxy(function stubbed() {}, {
            apply: () => stub(`${label}()`),
            construct: () => stub(`new ${label}`),
            get(target, key) {
                if (key === 'then' || key === Symbol.iterator || key === Symbol.asyncIterator) {
                    return undefined;
                }
                if (key === Symbol.toPrimitive) {
                    return (hint) => (hint === 'number' ? 0 : '');
                }
                if (!stored.has(key)) {
                    stored.set(key, stub(`${label}.${String(key)}`));
                }
                return stored.get(key);
            },
            set(target, key, value) {
                stored.set(key, value);
                return true;
            },
        });
    };
    const GLOBALS = new Set(['Array', 'ArrayBuffer', 'Boolean', 'Error', 'Infinity', 'JSON', 'Map', 'Math', 'Number', 'Object', 'Promise', 'Set', 'String', 'undefined']);
    const assigned = new Map();
    const scope = new Proxy({}, {
        has: (target, key) => typeof key === 'string' && !GLOBALS.has(key),
        get(target, key) {
            if (key === Symbol.unscopables) {
                return undefined;
            }
            if (!assigned.has(key)) {
                if (key in explicit) {
                    return explicit[key];
                }
                assigned.set(key, stub(String(key)));
            }
            return assigned.get(key);
        },
        set(target, key, value) {
            assigned.set(key, value);
            return true;
        },
    });
    const own = [...STATEMENTS, ...(ownScreen ? SCREEN : [])];
    const source = [...LETS.map(letLine), ...own.map(statement), functionBlock('cancelResumeCountdown')].join('\n');
    // The repo's own page source, in a sloppy-mode Function so that `with` gives it the stub scope.
    const state = new Function('scope', `with (scope) {\n${source}\nreturn { ${own.join(', ')}, failureTrack: () => failureTrack, deferred: () => deferredRebuild };\n}`)(scope);
    if (ownScreen) {
        // As onMounted registers them.
        listeners.add(state.onImmersiveVisibility).add(state.onInterruption);
    }

    return {
        state, calls, sent, games, requests, explicit, store, pass, show, setFullscreen,
        names: () => calls.map(([name]) => name),
        called: (name) => calls.filter((call) => call[0] === name),
        clear: () => calls.splice(0),
        now: () => now,
    };
}

const TRACK = { slug: 'monza', name: 'Монца' };
const GESTURES = ['enterImmersive', 'requestMobileLandscape', 'enableTilt', 'leaveMobilePresentation', 'disableTilt'];

/** A load from the lobby to `ready` and the tap on „Карай“; a duel (user 7) for a solo run, user 8's race for a race. */
async function drive(h) {
    const race = h.explicit.rivals.value === 'race';
    void h.state.startGame(TRACK, race ? null : 7, race ? 8 : null, { raceBoard: race ? { level: 'novak', laps: 1 } : null });
    await h.pass(5000);
    assert.equal(h.explicit.preStart.value, true, 'a first load opens the pre-start');
    assert.equal(h.explicit.stageRecovering.value, false);
    assert.equal(h.names().includes('startAttract'), !h.explicit.isMobile.value, 'with the demo behind it on a desktop');
    assert.ok(!h.names().includes('start'), 'and waits for the tap');
    h.state.beginLap();
    assert.ok(h.names().includes(h.explicit.isMobile.value ? 'requestMobileLandscape' : 'enterImmersive'), 'the tap asks for the presentation');
    h.explicit.immersive.value = !h.explicit.isMobile.value;
    h.games.at(-1).onLaunch(null); // a race's lights are out
    h.clear();
}

/** The same on the page's own full-screen code. `lostAfter`: ms after the tap (the full screen takes SCREEN_MS to come). */
async function driveOnScreen(options, lostAfter = 1000) {
    const h = harness({ ...options, ownScreen: true });
    void h.state.startGame(TRACK);
    await h.pass(5000);
    h.state.beginLap();
    h.games[0].onLaunch(null);
    await h.pass(lostAfter);
    h.clear();
    return h;
}
const onScreen = (h) => Boolean(h.explicit.document.fullscreenElement) && (h.explicit.isMobile.value || h.explicit.immersive.value);
const sheet = (h) => (h.explicit.pauseHeld.value ? h.explicit.pauseReason.value : null);
const screenCalls = (h) => h.names().filter((name) => ['requestFullscreen', 'exitFullscreen', 'lock', 'unlock'].includes(name));

/** The new Game's calls that the lab's kit mirrors, in order (PAGE-Game.js.md §5). */
const armed = ({ transmission = 'manual', opponents = 0, camera = 'onboard' } = {}) => [
    ['ready'], ['setTransmission', transmission], ['setOpponents', opponents, { raceLevel: 'novak', raceLaps: 1 }], ['start'], ['setCameraMode', camera],
];
const kitCalls = (h) => h.calls.filter(([name]) => ['ready', 'startAttract', 'setTransmission', 'setOpponents', 'start', 'setCameraMode', 'reset'].includes(name));

for (const [label, options, expected] of [
    ['a desktop solo run', {}, {}],
    ['a phone race', { mobile: true, mode: 'race', camera: 'chase', transmission: 'auto' }, { transmission: 'auto', opponents: 5, camera: 'chase' }],
]) {
    await check(`${label}: a lost context is a new Game, armed without the pre-start, in the promised order; the presentation stays`, async () => {
        const h = harness(options);
        await drive(h);
        const lostAt = h.now();
        h.games[0].lose();
        assert.equal(h.explicit.stageRecovering.value, true, 'the overlay covers the dead canvas');
        let opened = false;
        let covered = true;
        while (h.games.length < 2 || !h.games[1].running) {
            await h.pass(50);
            opened ||= h.explicit.preStart.value;
            covered &&= h.explicit.stageRecovering.value || h.games[1]?.running === true;
            assert.ok(h.now() - lostAt < 10_000, 'the run comes back');
        }
        assert.equal(opened, false, 'the pre-start never opens');
        assert.equal(covered, true, 'the overlay stays until the run starts');
        assert.deepEqual(h.games[1].options.resume, { mode: options.mode ?? 'solo', cameraMode: options.camera ?? 'onboard', transmission: options.transmission ?? 'manual' });
        assert.equal(h.games[1].options.autoArm, true);
        assert.deepEqual(kitCalls(h), armed(expected));
        for (const gesture of GESTURES) {
            assert.ok(!h.names().includes(gesture), `no ${gesture}: there was no tap`);
        }
        assert.equal(h.explicit.immersive.value, !h.explicit.isMobile.value, 'a desktop stays immersive');
        assert.ok(h.names().includes('releaseAllTouchControls'), 'a held button lets go');
        assert.equal(h.explicit.stageRecovering.value, false, 'the overlay goes with the start');
        assert.deepEqual(h.called('showStageNote'), [['showStageNote', RECOVERY_COPY.rebuilt]]);
        assert.ok(!h.names().includes('setPauseHold'), 'a driver at the wheel drives on');

        // One loss, then the same report with the time from the loss to the armed start.
        assert.equal(h.sent.length, 2);
        const [loss, timed] = h.sent;
        assert.deepEqual([loss.stage, loss.reason, loss.recovery, loss.mode], ['driving', 'context_lost', 'rebuilt', options.mode ?? 'solo']);
        assert.equal(loss.context.rebuild_ms, undefined);
        assert.equal(timed.context.rebuild_ms, policy.REBUILD_DELAY_MS + LOAD_MS + READY_MS, 'the delay, the files, `ready`');
        assert.deepEqual({ ...timed, context: null }, { ...loss, context: null });
        const errors = h.called('tracker.end').filter(([, type]) => type === 'error');
        assert.equal(errors.length, 1, 'one error event for the run');
        assert.equal(JSON.stringify(errors[0]).includes('rebuild_ms'), false, 'without the time: its server rules know no such key');
        assert.equal(h.state.failureTrack().raceRivalUserId, options.mode === 'race' ? 8 : null, 'the same rival');
        assert.equal(h.state.failureTrack().rivalUserId, options.mode === 'race' ? null : 7, 'the same duel');
        assert.deepEqual(h.state.failureTrack().raceBoard, options.mode === 'race' ? { level: 'novak', laps: 1 } : null, 'on the same board');
    });
}

await check('a lost context under the start lights: the race starts again on its grid', async () => {
    const h = harness({ mode: 'race' });
    await drive(h);
    h.games[0].onLaunch(3);
    h.games[0].lose();
    await h.pass(5000);
    assert.equal(h.sent[0].stage, 'launch');
    assert.deepEqual(kitCalls(h), armed({ opponents: 5 }));
});

await check('a lost context on a paused run, on a hidden page, or with the player gone meanwhile: the run waits on the pause sheet', async () => {
    const paused = harness({ mobile: true });
    await drive(paused);
    paused.games[0].setPauseHold(true);
    paused.clear();
    paused.games[0].lose();
    await paused.pass(5000);
    assert.equal(paused.explicit.pauseHeld.value, true);
    assert.equal(paused.explicit.pauseReason.value, 'rebuilt', 'the sheet says that the run starts over');
    assert.ok(paused.names().indexOf('setPauseHold') > paused.names().indexOf('start'));

    const hidden = harness({ mobile: true });
    await drive(hidden);
    hidden.show(false);
    hidden.games[0].lose();
    await hidden.pass(60_000);
    assert.equal(hidden.games.length, 1, 'no context is asked for in the background');
    hidden.show(true);
    await hidden.pass(5000);
    assert.equal(hidden.games.length, 2);
    assert.equal(hidden.explicit.pauseHeld.value, true);
    assert.equal(hidden.sent[1].context.rebuild_ms, policy.REBUILD_DELAY_MS + LOAD_MS + READY_MS, 'the minute in the background does not count');

    const left = harness({ mobile: true });
    await drive(left);
    left.games[0].lose();
    await left.pass(1500);
    left.show(false);
    await left.pass(5000);
    assert.equal(left.games.at(-1).started, true);
    assert.equal(left.explicit.pauseHeld.value, true, 'switched away while the game was rebuilt');

    const elsewhere = harness();
    await drive(elsewhere);
    elsewhere.games[0].lose();
    elsewhere.explicit.document.hasFocus = () => false;
    await elsewhere.pass(5000);
    assert.deepEqual([elsewhere.explicit.pauseHeld.value, elsewhere.explicit.pauseReason.value], [true, 'rebuilt'], 'a click into another window meanwhile: W1.11’s rule for a running lap');
});

await check('a desktop’s full screen after a rebuild: kept at the wheel; gone with the tab or with Esc, the run waits and „Продължи“ brings it back', async () => {
    const wheel = await driveOnScreen();
    assert.equal(onScreen(wheel), true, 'the tap brought it');
    wheel.games[0].lose();
    await wheel.pass(6000);
    assert.deepEqual([wheel.games.length, wheel.games[1].running, sheet(wheel), onScreen(wheel)], [2, true, null, true]);
    assert.deepEqual(screenCalls(wheel), [], 'nothing is asked for: there was no tap');

    for (const [label, leave] of [
        ['the tab was left, and the context went in the background', async (h) => {
            h.show(false);
            assert.equal(sheet(h), 'fullscreen', 'the page itself leaves the full screen with the tab');
            h.games[0].lose();
            await h.pass(30_000);
            h.show(true);
        }],
        ['the tab was left and is back before the game is ready', async (h) => {
            h.games[0].lose();
            await h.pass(1000);
            h.show(false);
            await h.pass(500);
            h.show(true);
        }],
        ['Esc under the overlay', async (h) => {
            h.games[0].lose();
            await h.pass(1000);
            h.setFullscreen(null);
        }],
    ]) {
        const h = await driveOnScreen({ mode: 'race' });
        await leave(h);
        await h.pass(6000);
        assert.deepEqual([h.games.length, sheet(h), onScreen(h)], [2, 'rebuilt', false], label);
        h.clear();
        h.state.resumeDriving(true);
        await h.pass(5000);
        assert.deepEqual([h.games[1].running, sheet(h), onScreen(h)], [true, null, true], `${label}: „Продължи“`);
        assert.deepEqual(screenCalls(h), ['requestFullscreen']);
    }

    // Where the browser refuses the full screen the layout over the window stands for it, and Esc is the page's own key.
    for (const [label, escape, expected] of [
        ['at the wheel', false, [2, true, null, true]],
        ['Esc under the overlay', true, [2, false, 'rebuilt', false]],
    ]) {
        const h = await driveOnScreen({ refused: true });
        assert.deepEqual([h.explicit.immersive.value, onScreen(h)], [true, false]);
        h.games[0].lose();
        await h.pass(1000);
        if (escape) {
            h.state.onImmersiveKeydown({ key: 'Escape', defaultPrevented: false, preventDefault() {} });
        }
        await h.pass(6000);
        assert.deepEqual([h.games.length, h.games[1].running, sheet(h), h.explicit.immersive.value], expected, `in the window, ${label}`);
        h.state.resumeDriving(true);
        await h.pass(5000);
        assert.deepEqual([h.games[1].running, h.explicit.immersive.value], [true, true]);
    }

    // ⛶: the window is the player's own choice. A rebuild does not forget it, and it is no reason to wait.
    for (const [label, away, expected] of [['at the wheel', false, [true, null]], ['the tab was left', true, [false, 'rebuilt']]]) {
        const h = await driveOnScreen();
        h.state.toggleImmersive();
        await h.pass(1000);
        h.clear();
        h.show(!away);
        h.games[0].lose();
        await h.pass(400);
        h.show(true);
        await h.pass(6000);
        assert.deepEqual([h.games[1].running, sheet(h)], expected, `the window by choice, ${label}`);
        h.state.resumeDriving(true);
        await h.pass(5000);
        assert.deepEqual([h.games[1].running, onScreen(h)], [true, false]);
        assert.deepEqual(screenCalls(h), []);
    }
});

await check('a phone’s full screen after a rebuild: one still on its way stays; one that went meanwhile makes the run wait, and „Продължи“ asks again', async () => {
    const PHONE = { mobile: true, camera: 'chase', transmission: 'auto' };
    const early = await driveOnScreen(PHONE, SCREEN_MS / 2);
    assert.equal(onScreen(early), false);
    early.games[0].lose();
    await early.pass(6000);
    assert.deepEqual([early.games.length, early.games[1].running, sheet(early), onScreen(early)], [2, true, null, true], 'it was asked for with the lost Game');
    assert.deepEqual(screenCalls(early), []);

    // A quit still sends a late one away.
    const quit = await driveOnScreen(PHONE, SCREEN_MS / 2);
    quit.state.quit();
    await quit.pass(6000);
    assert.equal(onScreen(quit), false);
    assert.ok(screenCalls(quit).includes('unlock'));

    const left = await driveOnScreen(PHONE);
    assert.equal(onScreen(left), true);
    left.games[0].lose();
    await left.pass(1000);
    left.show(false);
    left.setFullscreen(null);
    left.show(true);
    await left.pass(6000);
    assert.deepEqual([left.games.length, sheet(left), onScreen(left)], [2, 'rebuilt', false], 'Android drops it with the app');
    left.clear();
    left.state.resumeDriving(true);
    await left.pass(5000);
    assert.deepEqual([left.games[1].running, sheet(left), onScreen(left)], [true, null, true]);
    assert.deepEqual(screenCalls(left), ['requestFullscreen', 'lock']);
});

await check('an iPad drives in the landscape without Safari’s full screen, after a pause too; an Android phone asks for it both times', async () => {
    for (const [userAgent, asked] of [
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15', false],
        ['Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1', false],
        ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', true],
    ]) {
        const h = harness({ mobile: true, camera: 'chase', transmission: 'auto', ownScreen: true, userAgent });
        void h.state.startGame(TRACK);
        await h.pass(5000);
        const presentation = asked ? ['requestFullscreen', 'lock'] : ['lock'];
        h.clear();
        h.state.beginLap();
        await h.pass(1000);
        assert.deepEqual([screenCalls(h), onScreen(h), h.games[0].running], [presentation, asked, true], userAgent);
        h.state.holdPause('button');
        h.setFullscreen(null);
        h.clear();
        h.state.resumeDriving(true);
        await h.pass(5000);
        assert.deepEqual([screenCalls(h), onScreen(h), sheet(h)], [presentation, asked, null], `${userAgent}: „Продължи“`);
    }
});

await check('the photo in the replay: an Android in-app browser that shares no files tells the way to Chrome; every other phone shares it', async () => {
    for (const [chrome, canShare, expected] of [
        ['intent://padok.bg/game', undefined, [['showStageNote', 'Снимката се сваля и споделя от Chrome.', 8000, true]]],
        ['intent://padok.bg/game', () => true, [['shareBlob', 'padok-igra.jpg']]],
        [null, undefined, [['shareBlob', 'padok-igra.jpg']]],
    ]) {
        const h = harness({ mobile: true, camera: 'chase', transmission: 'auto' });
        await drive(h);
        h.explicit.gameApi.value = { photo: true };
        h.explicit.chromeIntentUrl = { value: chrome };
        h.explicit.navigator.canShare = canShare;
        h.explicit.shareBlob = async (blob, name) => { h.calls.push(['shareBlob', name]); };
        h.games[0].capturePhoto = async () => ({ type: 'image/jpeg' });
        h.clear();
        await h.state.takePhoto();
        assert.deepEqual(h.calls, expected, `${chrome}, ${typeof canShare}`);
        assert.equal(h.explicit.capturing.value, false, 'the button works again');
    }
});

await check('a loss before the run keeps the pre-start, and its „Карай“ is a tap', async () => {
    const h = harness();
    void h.state.startGame(TRACK);
    await h.pass(5000);
    h.clear();
    h.games[0].lose();
    await h.pass(5000);
    assert.equal(h.games.length, 2);
    assert.equal(h.explicit.preStart.value, true);
    assert.equal(h.explicit.stageRecovering.value, false);
    assert.equal(h.games[1].options.resume, undefined);
    assert.equal(h.games[1].options.autoArm, false);
    assert.deepEqual(kitCalls(h), [['ready'], ['startAttract']]);
    assert.ok(h.names().includes('leaveMobilePresentation'), 'the presentation ends as before');
    assert.equal(h.sent.length, 1, 'one report, no time');
    h.state.beginLap();
    assert.ok(h.names().includes('enterImmersive'));

    // During the warm-up of the first load: the same.
    const loading = harness();
    void loading.state.startGame(TRACK);
    await loading.pass(1000);
    loading.games[0].lose();
    await loading.pass(8000);
    assert.equal(loading.explicit.preStart.value, true);
    assert.equal(loading.games.at(-1).options.autoArm, false);
    assert.equal(loading.sent.length, 1);
});

await check('„Рестарт“, the photo and the ads’ capture mode do not reach a Game that is still being built, and work once it drives', async () => {
    const h = harness();
    await drive(h);
    h.games[0].lose();
    for (let waited = 0; h.games.length < 2 && waited < 10_000; waited += 100) {
        await h.pass(100);
    }
    assert.ok(h.games.length === 2 && h.explicit.game.value === h.games[1], 'the new Game stands on the page');
    h.clear();
    h.state.restart();
    h.explicit.gameApi.value = { photo: true };
    h.games[1].capturePhoto = async () => {
        h.calls.push(['capturePhoto']);
        return null;
    };
    await h.state.takePhoto();
    await h.state.enterCapture();
    assert.deepEqual(h.names(), []);
    assert.equal(h.explicit.capture.value, null);
    await h.pass(5000);
    assert.deepEqual(kitCalls(h), armed({ opponents: 0 }), 'the run starts as promised');
    h.clear();
    h.state.restart();
    assert.deepEqual(h.called('reset'), [['reset', true]]);
    await h.state.takePhoto();
    assert.equal(h.called('capturePhoto').length, 1);
    await h.state.enterCapture();
    assert.notEqual(h.explicit.capture.value, null);
});

await check('the load bar starts over with every load', async () => {
    const h = harness();
    void h.state.startGame(TRACK);
    await h.pass(1000);
    h.games[0].options.onProgress({ phase: 'ready', done: 100, total: 100, indeterminate: false });
    assert.equal(h.state.loadBar.value.scale, 1);
    h.state.quit();
    void h.state.startGame(TRACK);
    assert.equal(h.state.loadBar.value, policy.LOAD_BAR_START);
});

await check('quit leaves the presentation as before, and a rebuild it cancelled never starts', async () => {
    const h = harness({ mobile: true });
    await drive(h);
    h.games[0].lose();
    h.state.quit();
    await h.pass(10_000);
    assert.equal(h.games.length, 1);
    assert.ok(h.names().includes('leaveMobilePresentation') && h.names().includes('disableTilt'));
    assert.equal(h.sent.length, 1);
});

for (const [label, mode, leave] of [
    ['a new lap', 'solo', (h) => h.state.newLap()],
    ['a new race', 'race', (h) => h.state.newRace()],
    ['R held on the podium (W2-REC-1)', 'race', (h) => h.state.restart()],
    ['a duel from the board (W2-REC-2)', 'solo', (h) => h.state.duelFromBoard({ user_id: 42, has_ghost: true })],
]) {
    await check(`a loss under the result waits; ${label} is then the rebuild, armed, timed from leaving the result`, async () => {
        const h = harness({ mode });
        await drive(h);
        h.explicit[mode === 'race' ? 'raceResult' : 'result'].value = { valid: true };
        // A tab left on the result pauses the game: no reason to hold the player who is back.
        h.games[0].setPauseHold(true);
        h.clear();
        h.games[0].lose();
        await h.pass(60_000);
        assert.equal(h.games.length, 1, 'nothing is rebuilt under the result');
        assert.equal(h.sent[0].stage, 'finished');
        assert.notEqual(h.state.deferred(), null);
        await leave(h);
        await h.pass(5000);
        assert.equal(h.games.length, 2);
        assert.equal(h.games[1].options.resume.mode, mode);
        assert.deepEqual(kitCalls(h), armed({ opponents: mode === 'race' ? 5 : 0 }), 'armed, and the dead game is never reset');
        assert.deepEqual(h.names().filter((name) => ['restoreImmersiveForNextRun', 'dispose'].includes(name)), ['restoreImmersiveForNextRun', 'dispose'],
            'the tap brings the full screen back first, as for a new lap');
        assert.equal(h.explicit.pauseHeld.value, false);
        assert.equal(h.sent.length, 2);
        assert.equal(h.sent[1].context.rebuild_ms, LOAD_MS + READY_MS, 'the minute on the result does not count');
        assert.equal(h.state.failureTrack().rivalUserId, mode === 'race' ? null : label.startsWith('a duel') ? 42 : 7);
        assert.equal(h.state.deferred(), null);
    });
}

await check('a duel started from the board survives a later loss of its own', async () => {
    const h = harness();
    await drive(h);
    await h.state.duelFromBoard({ user_id: 42, has_ghost: true });
    assert.deepEqual(kitCalls(h), [['reset', true]], 'a new lap in the running game');
    h.games[0].lose();
    await h.pass(5000);
    assert.equal(h.state.failureTrack().rivalUserId, 42);
});

await check('the lite offer: asked for once per device, only where the answer can be read and the rescue look is off', async () => {
    const due = async (options) => {
        const h = harness(options);
        h.explicit.safeGraphics.value = options.safe === true;
        void h.state.startGame(TRACK);
        await h.pass(5000);
        return h.games[0].options.liteOffer;
    };
    const answered = (value) => new Map([['padok-game-lite-offer', value]]);
    assert.equal(await due({}), true);
    assert.equal(await due({ store: answered('yes') }), false);
    assert.equal(await due({ store: answered('no') }), false);
    assert.equal(await due({ storage: 'blocked' }), false);
    assert.equal(await due({ storage: 'none' }), false);
    assert.equal(await due({ storage: 'damaged' }), false, 'and the game starts');
    assert.equal(await due({ safe: true }), false);

    const h = harness({ mobile: true });
    await drive(h);
    h.games[0].onLiteOffer();
    assert.deepEqual(h.names(), ['offerLiteMode'], 'the drive notes ask');
    h.explicit.driveNotes.value = null;
    h.games[0].onLiteOffer();
    assert.deepEqual(h.names(), ['offerLiteMode'], 'without their chunk nobody does');
});

await check('the lite mode is a new Game in the rescue look, armed where the run was, never a live switch', async () => {
    const h = harness({ mobile: true, mode: 'race', camera: 'chase', transmission: 'auto' });
    await drive(h);
    h.state.startLiteMode();
    await h.pass(5000);
    assert.equal(h.games.length, 2);
    assert.equal(h.games[1].options.quality.shadows, 'off');
    assert.equal(h.games[1].options.liteOffer, false);
    assert.deepEqual(kitCalls(h), armed({ transmission: 'auto', opponents: 5, camera: 'chase' }));
    assert.ok(h.names().indexOf('sendFirstMinute') < h.names().indexOf('dispose'), 'the first minute’s numbers are the old Game’s');
    assert.ok(h.names().includes('rememberSafeGraphics'), 'the look stays on this device');
    assert.ok(!h.names().includes('leaveMobilePresentation'), 'the phone stays turned');
    assert.equal(h.sent.length, 0, 'no failure, no report');
    assert.equal(h.explicit.pauseHeld.value, false);
});

await check('a code error in a later phase of the construction: the panel, reported as one of `new Game()`, once', async () => {
    const h = harness();
    void h.state.startGame(TRACK);
    await h.pass(500);
    h.games[0].breakWhileBuilding(new TypeError('x is not a function'));
    await h.pass(5000);
    assert.equal(h.called('showFailure').length, 1);
    assert.deepEqual(h.sent.map((report) => [report.stage, report.reason, report.detail]), [['warmup', 'unknown', 'create_typeerror']]);
    assert.equal(h.games.length, 1, 'nothing automatic');
    assert.equal(h.explicit.selectedTrack.value, null);
    // A frame that keeps throwing is still the frame's.
    const later = harness();
    await drive(later);
    later.games[0].onFatalError(new TypeError('x is not a function'));
    assert.equal(later.sent[0].reason, 'render_failed');
});

await check('the preset goes to the Game once more when it is ready: a change made and undone during the load', async () => {
    const h = harness();
    void h.state.startGame(TRACK);
    await h.pass(1000);
    h.clear();
    await h.pass(3000);
    assert.deepEqual(h.names().filter((name) => ['ready', 'applyQuality', 'startAttract'].includes(name)), ['ready', 'applyQuality', 'startAttract']);
});

await check('the room settles before the Game is built, and one that did not come is reported once', async () => {
    const h = harness({ room: 'timeout', roomMs: 700 });
    await drive(h);
    const imported = h.requests.find(([url]) => url === 'import')[2];
    assert.equal(h.games[0].builtAt - imported, LOAD_MS + 700, 'new Game waits for roomReady');
    assert.equal(h.sent.length, 1);
    assert.deepEqual([h.sent[0].stage, h.sent[0].reason, h.sent[0].recovery, h.sent[0].detail], ['load', 'chunk_load_failed', 'none', 'room_timeout']);
    for (const [fallback, detail] of [['load', 'room'], ['pending', 'room_pending']]) {
        const other = harness({ room: fallback });
        await drive(other);
        assert.equal(other.sent[0].detail, detail);
    }
});

await check('the car’s file starts when the Game chunk is in, on the page’s first load only, and not on a load that was left', async () => {
    const h = harness();
    await drive(h);
    const at = (url) => h.requests.filter(([entry]) => entry === url).map(([, , time]) => time);
    assert.deepEqual(at(CAR), at('import').map((time) => time + LOAD_MS), 'beside the chunk its bytes would delay it');
    assert.deepEqual(at('/game-tracks/monza.json'), at('import'), 'the track’s file is small and goes with the chunk');
    assert.ok(h.games[0].builtAt < at(CAR)[0] + LOAD_MS, 'the game is built while the car comes');
    assert.ok(h.games[0].options.carBuffer instanceof Promise);
    assert.ok(await h.games[0].options.carBuffer instanceof ArrayBuffer);
    h.games[0].lose();
    await h.pass(5000);
    assert.equal(h.games[1].options.carBuffer, null, 'the model is in memory');
    assert.equal(at(CAR).length, 1);

    const failing = harness();
    failing.explicit.props.lobbyAssets = { car: CAR };
    const download = failing.explicit.fetch;
    failing.explicit.fetch = (url, options) => (url === CAR ? Promise.reject(new TypeError('offline')) : download(url, options));
    await drive(failing);
    assert.equal(await failing.games[0].options.carBuffer, null, 'a failed download is null: carModel asks for the file itself');

    // The Game parses the bytes and lets them go; no callback of the page may keep them for the length of the race.
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc');
    const bytes = [];
    const driven = harness({ mobile: true, camera: 'chase' });
    const { fetch } = driven.explicit;
    driven.explicit.fetch = (url, options) => fetch(url, options).then((answer) => (url !== CAR ? answer : {
        ...answer,
        arrayBuffer: async () => {
            const file = new ArrayBuffer(8);
            bytes.push(new WeakRef(file));
            return file;
        },
    }));
    await drive(driven);
    assert.ok(driven.games[0].options.carBuffer instanceof Promise);
    delete driven.games[0].options.carBuffer; // the stub keeps its options, Game does not
    for (let turn = 0; turn < 5; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
        collect();
    }
    assert.deepEqual(bytes.map((file) => file.deref()), [undefined], 'the car’s file stays in memory while he drives');

    const without = harness();
    without.explicit.props.lobbyAssets = null;
    await drive(without);
    assert.equal(without.games[0].options.carBuffer, null);

    const desktop = harness({ roomMs: 300 });
    await drive(desktop);
    const [chunk, , car] = ['import', '/game-tracks/monza.json', CAR].map((url) => desktop.requests.find(([entry]) => entry === url)[2]);
    assert.equal(car, chunk + LOAD_MS, 'a desktop’s room, which comes after the chunk, does not hold it');

    const left = harness();
    void left.state.startGame(TRACK);
    await left.pass(LOAD_MS / 2);
    left.state.quit();
    await left.pass(5000);
    assert.deepEqual([left.requests.filter(([url]) => url === CAR).length, left.games.length], [0, 0], '„Отказ“ while the chunk loads: no 600 KB for nobody');
});

await check('the track’s file: a start asks the server, a rebuild keeps the copy the page has, and without a network the browser’s copy will do', async () => {
    const TRACK_FILE = '/game-tracks/monza.json';
    const asked = (h) => h.requests.filter(([url]) => url === TRACK_FILE).map(([, options]) => options.cache);
    const h = harness();
    await drive(h);
    assert.deepEqual(asked(h), ['no-cache']);
    h.games[0].lose();
    await h.pass(5000);
    assert.deepEqual(asked(h), ['no-cache', 'force-cache']);

    const offline = (hasCopy) => {
        const start = harness();
        const online = start.explicit.fetch;
        start.explicit.fetch = (url, options) => {
            const answer = online(url, options);
            return url === TRACK_FILE && !(hasCopy && options.cache === 'force-cache') ? Promise.reject(new TypeError('Failed to fetch')) : answer;
        };
        return start;
    };
    const cached = offline(true);
    await drive(cached);
    assert.deepEqual(asked(cached), ['no-cache', 'force-cache']);
    assert.equal(cached.games.length, 1, 'driving on the browser’s copy');
    assert.deepEqual(cached.sent, []);

    const without = offline(false);
    void without.state.startGame(TRACK);
    await without.pass(5000);
    assert.equal(without.games.length, 0);
    assert.deepEqual(without.sent.map((report) => [report.reason, report.detail]), [['track_fetch_failed', 'network']]);
});

const LAP = { lapMs: 89_500, sectorsMs: [30_000, 30_000, 29_500], valid: true, trace: 'trace', simVersion: 4 };

await check('the hotlap: a toast against the best before the lap, the save, and the next run only after Game’s step', async () => {
    const h = harness();
    await drive(h);
    h.explicit.settings.value.hotlap = true;
    h.state.onFinish(LAP);
    assert.deepEqual(h.calls, [['showLap', { lapMs: 89_500, deltaMs: -500 }], ['post', '/game/lap', 89_500]], 'the step that finished the lap still runs: no new run yet');
    assert.equal(h.explicit.result.value, null, 'no result dialog');
    await h.pass(0);
    assert.deepEqual(h.called('reset'), [['reset', true]]);

    h.clear();
    h.state.onFinish({ ...LAP, valid: false });
    await h.pass(0);
    assert.deepEqual(h.names(), ['restoreImmersiveForNextRun', 'reset'], 'an invalid lap: no toast, no save, the next run');

    h.clear();
    h.state.onFinish({ ...LAP, trace: null });
    await h.pass(0);
    assert.deepEqual(h.names(), ['restoreImmersiveForNextRun', 'reset'], 'a lap too long to prove cannot be saved: the same');
});

await check('a refused or an undelivered save is said on the stage whenever no result dialog is there to say it', async () => {
    const REFUSAL = 'Времето не мина проверката.';
    const REFUSED = { response: { status: 422, data: { message: REFUSAL } } };
    const KEPT = 'Времето още не е записано, но го пазим тук.';
    for (const [label, hotlap, meanwhile, onStage, answer, says] of [
        ['a hotlap', true, () => {}, true, REFUSED, REFUSAL],
        ['a hotlap whose switch went off before the answer', true, (h) => { h.explicit.settings.value.hotlap = false; }, true, REFUSED, REFUSAL],
        ['the player has left the result', false, (h) => h.state.newLap(), true, REFUSED, REFUSAL],
        ['the open result says it itself', false, () => {}, false, REFUSED, REFUSAL],
        ['a hotlap without network', true, () => {}, true, new Error('Network Error'), `${KEPT} Презареди страницата и ще го изпратим.`],
        ['a hotlap after the session has ended', true, () => {}, true, { response: { status: 401, data: { message: 'Unauthenticated.' } } }, `${KEPT} Вече не си вписан: влез отново и ще го запишем.`],
    ]) {
        const h = harness();
        await drive(h);
        h.explicit.settings.value.hotlap = hotlap;
        let refuse;
        h.explicit.window.axios.post = () => new Promise((resolve, reject) => {
            refuse = reject;
        });
        h.state.onFinish(LAP);
        await h.pass(0);
        meanwhile(h);
        refuse(answer);
        await h.pass(0);
        assert.deepEqual(h.called('showStageNote'), onStage ? [['showStageNote', says, 5000]] : [], label);
        assert.equal(h.explicit.submitError.value, says, label);
    }
});

await check('the hotlap: a guest, a first lap, and a page without the notes keep the result', async () => {
    for (const [label, change] of [
        ['switched off', (e) => { e.settings.value.hotlap = false; }],
        ['a guest', (e) => { e.authUser.value = null; }],
        ['no counted lap here', (e) => { e.userBests.value = { lap_ms: null, sectors_ms: [null, null, null] }; }],
        ['the notes’ chunk never came', (e) => { e.driveNotes.value = null; }],
    ]) {
        const other = harness();
        await drive(other);
        other.explicit.settings.value.hotlap = true;
        change(other.explicit);
        other.state.onFinish(LAP);
        await other.pass(0);
        assert.equal(other.explicit.result.value, LAP, `${label}: the result dialog`);
        assert.ok(!other.names().includes('showLap') && !other.names().includes('reset'), `${label}: no toast, no new run by itself`);
    }
});

console.log(`Page rebuild: ${checks} checks passed.`);
