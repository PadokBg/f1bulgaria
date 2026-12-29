/**
 * Step 7 W3a D7-7 (lead ruling LD-8): the lazy cockpit's rules, on the CPU.
 *
 * - cockpitLoadPolicy.js: the eager start as before (fetch in the
 *   constructor, build at once, never a wait); the lazy start (one prefetch
 *   after „Карай“, a build only at a calm moment or on request, the onboard
 *   view only once compiled); a failed fetch (chase, one retry on the next
 *   request or at once for a standing one, then the end); a build that
 *   throws ends it at once; a replay's end takes up an onboard choice that
 *   waited through it. Driven through a model of Game.js's wiring
 *   (patches/CKP-apply.mjs G3-G9, G12) that calls the policy as Game does.
 * - Step 7 W3a CKP-2 (lead ruling LD-A31): a lazy or retried cockpit's first
 *   draw (its texture and buffer upload) happens hidden on the first calm
 *   frame after its programs, in #render before the frame's own draw, into
 *   the target #compileScene compiled for; the onboard view shows from the
 *   frame after it. On Game.js's own code (no model): its cockpit methods,
 *   setCameraMode, setReplayCamera, #render and #compileScene, cut from the
 *   Game.js under test and run on stubs, every draw logged. Each case has a
 *   negative control that must fail it: d77-2's code (CKP-apply.mjs 87d787a3
 *   #warmCockpit, #cockpitWaits and #render) where d77-2 lacks the behaviour,
 *   a one-line mutant where d77-2 has it by construction (the eager path,
 *   the switch frame on a timed lap). CPU-only coverage, not exercised by the
 *   lab's frozen harness (no input, no race: every frame is calm there): a
 *   build or an upload deferred past the calm window.
 * - The retry's specifier, read from the loader's source text: the built
 *   form (__vitePreload around the hashed chunk), the dev form, a query
 *   already there; nothing found → null. With --built=<Game chunk file>, also
 *   from the real built chunk: the loader's text names exactly one chunk.
 * - The adoption (cockpitLighting withSharedUniforms, cockpit.js
 *   sharedUniforms): a lazy cockpit shares the car light's sun, helmet and
 *   view-frame objects by reference, as the eager one does the other way
 *   round, and CAR_LIGHT_SHARED is exactly what createCarLightUniforms
 *   shares.
 * - cockpitFallback.js: the start's load, the page's camera after a
 *   telemetry frame (a stand-in chase never overwrites a saved onboard), the
 *   camera the page sends.
 * - Both new modules import nothing (the Game chunk and the page take them
 *   alone; cockpit-selftest pins the cockpit chunk's boundary).
 *
 *   node scripts/game/cockpit-load-selftest.mjs [--built=<public/build/assets/Game-*.js>]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCarLightUniforms } from '../../resources/js/game/carLightPatch.js';
import { createCockpit } from '../../resources/js/game/cockpit.js';
import { cameraForGame, cockpitLoadFor, syncedCamera } from '../../resources/js/game/cockpitFallback.js';
import { CAR_LIGHT_SHARED, createCockpitLighting, withSharedUniforms } from '../../resources/js/game/cockpitLighting.js';
import * as POLICY from '../../resources/js/game/cockpitLoadPolicy.js';
import {
    COCKPIT_BUILT, COCKPIT_COMPILED, COCKPIT_FETCHED, COCKPIT_FETCHES, COCKPIT_FETCHING, COCKPIT_IDLE, COCKPIT_READY,
    cockpitBuildDue, cockpitFetchDue, cockpitFetchFailed, cockpitLanded, cockpitPrefetchDue, cockpitRetrySpecifier,
    cockpitUploadDue, cockpitWaits, createCockpitLoad,
} from '../../resources/js/game/cockpitLoadPolicy.js';

let checks = 0;
const check = (condition, message) => {
    assert.ok(condition, message);
    checks++;
};
const equal = (actual, expected, message) => {
    assert.deepEqual(actual, expected, message);
    checks++;
};

// ── The record ────────────────────────────────────────────────────────────
{
    equal(createCockpitLoad('lazy'), { lazy: true, stage: COCKPIT_IDLE, failures: 0, wanted: false, replay: null, module: null }, 'a lazy record');
    for (const mode of ['eager', undefined, null, 'LAZY', 1]) {
        equal(createCockpitLoad(mode).lazy, false, `cockpitLoad ${String(mode)} is eager (today's behaviour)`);
    }
    equal(COCKPIT_FETCHES, 2, 'the first fetch and one retry');
    equal(new Set([COCKPIT_IDLE, COCKPIT_FETCHING, COCKPIT_FETCHED, COCKPIT_BUILT, COCKPIT_COMPILED, COCKPIT_READY]).size, 6,
        'six distinct stages (CKP-2: compiled, its first draw due, before ready)');
}

// ── A model of Game.js's wiring (CKP-apply.mjs G3-G9, G12; CKP-2's first draw), driving the policy ──
/**
 * The calls Game makes, in Game's order, with the I/O replaced by a log: a
 * fetch is resolved by the test (land / fail), the build and the compile
 * are synchronous or resolved by the test, the camera is a field. CKP-2: the
 * compile leaves the cockpit compiled; frame() is #render's first draw (on a
 * calm frame) and the task after the frame that shows what was asked.
 * Game.js's own code runs in the CKP-2 section below.
 */
function createModelGame({ lazy, allowed = true }) {
    const load = createCockpitLoad(lazy ? 'lazy' : 'eager');
    const game = {
        load, allowed, camera: 'chase', replayCamera: 'tv', replay: false, calm: true, cockpit: false, dropped: false,
        fetches: [], idle: [], compiling: false, log: [], uploads: 0,
        fetch() {
            load.stage = COCKPIT_FETCHING;
            game.fetches.push(load.failures > 0 ? 'retry' : 'first');
        },
        land() {
            game.fetches.shift();
            if (cockpitLanded(load, { chunk: true })) {
                game.cockpit = true;
                load.stage = COCKPIT_READY;
                game.log.push('built at once');
            } else {
                game.idle.push('build');
            }
        },
        fail() {
            game.fetches.shift();
            if (cockpitFetchFailed(load)) {
                game.drop();
                return;
            }
            if (game.camera === 'onboard') {
                game.setCamera('chase');
                load.wanted = true;
            }
            if (load.wanted) {
                game.fetch();
            }
        },
        drop() {
            game.allowed = false;
            game.dropped = true;
            game.cockpit = false;
            if (game.camera === 'onboard') {
                game.camera = 'chase';
            }
        },
        runIdle() {
            const task = game.idle.shift();
            if (task === 'prefetch') {
                if (game.allowed && cockpitPrefetchDue(load)) {
                    game.fetch();
                }
            } else if (task === 'build') {
                if (load.stage !== COCKPIT_FETCHED) {
                    return;
                }
                if (!cockpitBuildDue(load, game.calm)) {
                    game.idle.push('build');
                    return;
                }
                load.stage = COCKPIT_BUILT;
                game.cockpit = true;
                game.compiling = true;
                game.log.push('built hidden');
            }
        },
        // #warmCockpit: compiled, the first draw due, then what was asked (it waits on a calm frame).
        compiled() {
            game.compiling = false;
            load.stage = COCKPIT_COMPILED;
            game.show();
        },
        // #showCockpit.
        show() {
            if (load.wanted) {
                game.setCamera('onboard');
            }
            if (game.replay && load.replay === 'onboard') {
                game.setReplayCamera('onboard');
            }
        },
        // One frame: #render's first draw of a compiled cockpit (#uploadCockpit), then the task after it.
        frame() {
            if (game.cockpit && load.stage === COCKPIT_COMPILED) {
                if (cockpitUploadDue(load, game.calm)) {
                    load.stage = COCKPIT_READY;
                    game.uploads++;
                }
                if (load.stage === COCKPIT_READY) {
                    game.show();
                }
            }
        },
        // The compile, then the next frame (calm in most cases below): the cockpit drawn once, hidden, and ready.
        compiledAndDrawn() {
            game.compiled();
            game.frame();
        },
        waits() {
            if (!cockpitWaits(load, game.calm)) {
                return false;
            }
            if (cockpitFetchDue(load)) {
                game.fetch();
            }
            return true;
        },
        start() {
            if (game.allowed && cockpitPrefetchDue(load)) {
                game.idle.push('prefetch');
            }
        },
        setCamera(mode) {
            if (game.replay) {
                return;
            }
            load.wanted = mode === 'onboard';
            if (mode === 'onboard' && !game.allowed) {
                return;
            }
            if (mode === game.camera || (mode === 'onboard' && game.waits())) {
                return;
            }
            game.camera = mode;
        },
        setReplayCamera(mode) {
            if (mode === 'onboard' && !game.allowed) {
                return;
            }
            load.replay = mode;
            if (mode === 'onboard' && game.waits()) {
                return;
            }
            game.replayCamera = mode;
        },
        keyC() {
            game.setCamera(game.camera === 'chase' && !load.wanted ? 'onboard' : 'chase');
        },
        startReplay() {
            game.replay = true;
        },
        // G12: the live camera comes back, and an onboard choice that waited through the replay is taken up.
        stopReplay() {
            if (!game.replay) {
                return;
            }
            game.replay = false;
            if (load.wanted && game.camera !== 'onboard') {
                game.setCamera('onboard');
            }
        },
        hold() {
            return game.allowed && load.wanted && game.camera !== 'onboard';
        },
    };
    if (allowed && !lazy) {
        game.fetch();
    }
    return game;
}

// Eager (an onboard start, and the default): the constructor fetches, the
// cockpit is built on landing, and a switch never waits, before the landing
// either (the halo shows the cockpit once it is attached, as before D7-7).
{
    const game = createModelGame({ lazy: false });
    equal(game.fetches, ['first'], 'eager: the constructor fetches');
    game.setCamera('onboard');
    equal(game.camera, 'onboard', 'eager: onboard at once, before the landing (W2.1)');
    check(!game.hold(), 'eager: no hold');
    game.land();
    equal(game.log, ['built at once'], 'eager: built on landing, before the warm-up');
    equal(game.load.stage, COCKPIT_READY, 'eager: ready');
    game.start();
    equal(game.idle, [], 'eager: no prefetch after „Карай“');
    game.keyC();
    equal(game.camera, 'chase', 'C: chase');
    game.keyC();
    equal(game.camera, 'onboard', 'C: onboard again');
}

// Lazy (a chase start): nothing before „Карай“; one prefetch on idle; a calm
// moment builds it; the onboard view only once compiled and drawn (CKP-2).
{
    const game = createModelGame({ lazy: true });
    equal(game.fetches, [], 'lazy: nothing in the constructor (C1)');
    game.start();
    equal(game.idle, ['prefetch'], 'lazy: one prefetch queued at „Карай“');
    // A restart before the idle callback ran queues another; the callback re-checks, so one fetch results.
    game.start();
    game.runIdle();
    game.runIdle();
    equal(game.fetches, ['first'], 'lazy: the idle callback fetches, once');
    game.land();
    equal(game.load.stage, COCKPIT_FETCHED, 'lazy: landed, not built');
    game.calm = false;
    game.runIdle();
    equal(game.load.stage, COCKPIT_FETCHED, 'lazy: not built mid-lap');
    equal(game.idle, ['build'], 'lazy: the build waits for its moment');
    game.calm = true;
    game.runIdle();
    equal(game.log, ['built hidden'], 'lazy: built at a calm moment');
    game.setCamera('onboard');
    equal(game.camera, 'chase', 'lazy: a switch while compiling keeps chase (C4)');
    check(game.hold(), 'lazy: the page keeps the onboard choice (cockpitHold)');
    equal(game.fetches, [], 'lazy: a switch while compiling fetches nothing');
    game.compiled();
    equal([game.camera, game.load.stage, game.uploads], ['chase', COCKPIT_COMPILED, 0], 'lazy: compiled, chase until its first draw (CKP-2)');
    check(game.hold(), 'lazy: the page keeps the onboard choice until then');
    game.frame();
    equal([game.camera, game.uploads], ['onboard', 1], 'lazy: drawn once, hidden, on the next calm frame, then onboard (CKP-2)');
    check(!game.hold(), 'lazy: no hold once onboard');
    game.frame();
    equal(game.uploads, 1, 'lazy: one first draw per built cockpit');
    game.keyC();
    game.keyC();
    equal(game.camera, 'onboard', 'lazy: once ready, C switches at once (C3)');
}

// Lazy, a switch before the prefetch landed, mid-lap: it fetches (or waits
// for the fetch in flight), builds at once on request, shows when compiled.
{
    const game = createModelGame({ lazy: true });
    game.calm = false;
    game.setCamera('onboard');
    equal(game.fetches, ['first'], 'lazy: a switch before „Карай“ fetches at once');
    game.start();
    equal(game.idle, [], 'lazy: no prefetch once a fetch is in flight');
    game.land();
    game.runIdle();
    equal(game.log, ['built hidden'], 'lazy: a standing request builds mid-lap');
    equal(game.camera, 'chase', 'lazy: chase until compiled');
    game.compiled();
    equal([game.camera, game.load.stage], ['onboard', COCKPIT_READY], 'lazy: then onboard at once, mid-lap (CKP-2: taken as it is)');
    game.frame();
    equal(game.uploads, 0, 'mid-lap: no hidden draw; the switch frame\'s own draw uploads, as before CKP-2');
}

// Lazy, the switch taken back while it waited: C and the page both cancel.
{
    const game = createModelGame({ lazy: true });
    game.setCamera('onboard');
    check(game.hold(), 'hold while waiting');
    game.keyC();
    check(!game.load.wanted && !game.hold(), 'C takes a waiting switch back');
    game.land();
    game.runIdle();
    game.compiledAndDrawn();
    equal(game.camera, 'chase', 'a cancelled switch does not show onboard later');
    game.setCamera('onboard');
    equal(game.camera, 'onboard', 'the next switch is instant');
}

// 404 once (C5): the prefetch fails; the next switch retries and shows onboard.
{
    const game = createModelGame({ lazy: true });
    game.start();
    game.runIdle();
    game.fail();
    equal([game.load.stage, game.load.failures, game.dropped], [COCKPIT_IDLE, 1, false], '404 once: idle, one failure, not dropped');
    equal(game.fetches, [], '404 once: no retry without a request');
    game.start();
    equal(game.idle, [], '404 once: no second prefetch');
    game.setCamera('onboard');
    equal(game.fetches, ['retry'], '404 once: the next switch retries');
    game.land();
    game.runIdle();
    game.compiledAndDrawn();
    equal([game.camera, game.allowed, game.uploads], ['onboard', true, 1], '404 once: the retry is drawn hidden first, then onboard (C5)');
}

// 404 always (C5): the retry fails too: chase for the session, the cockpit off.
{
    const game = createModelGame({ lazy: true });
    game.start();
    game.runIdle();
    game.fail();
    game.setCamera('onboard');
    game.fail();
    equal([game.camera, game.allowed, game.dropped], ['chase', false, true], '404 always: chase for the session (C5)');
    game.setCamera('onboard');
    equal([game.camera, game.fetches], ['chase', []], '404 always: no third fetch, no onboard');
    check(!game.hold(), '404 always: no hold (the page reads cockpit false)');
}

// Eager 404 always, the page had set onboard before the failure: chase, the
// standing choice retries at once, the retry fails: the cockpit is off.
{
    const game = createModelGame({ lazy: false });
    game.setCamera('onboard');
    game.fail();
    equal([game.camera, game.load.wanted, game.fetches], ['chase', true, ['retry']], 'eager 404: chase, the choice stands, a retry at once');
    check(game.hold(), 'eager 404: the page keeps onboard while the retry runs');
    game.fail();
    equal([game.camera, game.allowed], ['chase', false], 'eager 404 always: off for the session');
}

// Eager 404 once, a chase start of the harness (onboard only at the switch):
// the retry waits for the switch, builds then, and shows onboard.
{
    const game = createModelGame({ lazy: false });
    game.fail();
    equal(game.fetches, [], 'eager 404 once without a standing choice: no retry yet');
    game.setCamera('onboard');
    equal([game.camera, game.fetches], ['chase', ['retry']], 'eager 404 once: the switch retries and waits');
    game.land();
    equal(game.load.stage, COCKPIT_FETCHED, 'a retried landing is not built at once (no warm-up holds for it)');
    game.runIdle();
    game.compiledAndDrawn();
    equal([game.camera, game.uploads], ['onboard', 1], 'eager 404 once: onboard after the retry compiled and was drawn hidden');
}

// The replay's onboard camera waits as the live one does, then shows.
{
    const game = createModelGame({ lazy: true });
    game.replay = true;
    game.setReplayCamera('onboard');
    equal([game.replayCamera, game.fetches], ['tv', ['first']], 'replay: onboard waits and fetches');
    game.land();
    game.runIdle();
    game.compiled();
    equal(game.replayCamera, 'tv', 'replay: compiled, the TV shot until its first draw (CKP-2; a replay is calm)');
    game.frame();
    equal([game.replayCamera, game.uploads], ['onboard', 1], 'replay: onboard from the frame after the hidden draw');
    game.setReplayCamera('chase');
    game.setReplayCamera('onboard');
    equal(game.replayCamera, 'onboard', 'replay: instant once ready');
}

// The live onboard choice waits while a replay runs (setCameraMode does
// nothing during one), and the cockpit gets ready meanwhile: the replay's
// end takes the choice up (G12; review 13.11, minor 5).
{
    const game = createModelGame({ lazy: true });
    game.start();
    game.runIdle();
    game.setCamera('onboard');
    check(game.hold(), 'replay case: the switch waits for the prefetch in flight');
    game.startReplay();
    game.land();
    game.runIdle();
    game.compiledAndDrawn();
    equal([game.camera, game.load.stage], ['chase', COCKPIT_READY], 'ready during the replay: the live camera cannot switch during one');
    check(game.hold(), 'the choice still stands (the page keeps „Кокпит“)');
    game.stopReplay();
    equal(game.camera, 'onboard', 'the replay ends: onboard, without a second switch (G12)');
    check(!game.hold(), 'no hold after it');
}
// Not ready yet when the replay ends: the choice keeps waiting, no second
// fetch, and shows once compiled.
{
    const game = createModelGame({ lazy: true });
    game.start();
    game.runIdle();
    game.setCamera('onboard');
    game.startReplay();
    game.stopReplay();
    equal([game.camera, game.fetches], ['chase', ['first']], 'not ready at the replay\'s end: chase, the one fetch still in flight');
    game.land();
    game.runIdle();
    game.compiledAndDrawn();
    equal(game.camera, 'onboard', 'then onboard once compiled and drawn');
}
// No standing choice: the replay's end keeps chase; eager: the live camera is
// the choice, so the replay's end changes nothing (F6: the eager path as W2).
{
    const lazy = createModelGame({ lazy: true });
    lazy.start();
    lazy.runIdle();
    lazy.land();
    lazy.runIdle();
    lazy.compiledAndDrawn();
    lazy.startReplay();
    lazy.stopReplay();
    equal(lazy.camera, 'chase', 'no onboard choice: chase after the replay');
    const eager = createModelGame({ lazy: false });
    eager.land();
    eager.setCamera('onboard');
    eager.startReplay();
    eager.stopReplay();
    equal(eager.camera, 'onboard', 'eager onboard: onboard after the replay, as before');
    eager.setCamera('chase');
    eager.startReplay();
    eager.stopReplay();
    equal([eager.camera, eager.fetches], ['chase', []], 'eager chase: chase after the replay, nothing fetched');
    const off = createModelGame({ lazy: true, allowed: false });
    off.setCamera('onboard');
    off.startReplay();
    off.stopReplay();
    equal([off.camera, off.fetches], ['chase', []], 'not allowed: the replay\'s end asks for nothing');
}

// No cockpit for this player: nothing is fetched, ever.
{
    const game = createModelGame({ lazy: true, allowed: false });
    game.start();
    game.runIdle();
    game.setCamera('onboard');
    game.setReplayCamera('onboard');
    equal([game.fetches, game.camera, game.replayCamera], [[], 'chase', 'tv'], 'not allowed: no fetch, no onboard');
    check(!game.hold(), 'not allowed: no hold');
}

// The policy's guards on their own.
{
    const load = createCockpitLoad('lazy');
    check(cockpitWaits(load, true) && cockpitWaits(load, false) && cockpitFetchDue(load) && cockpitPrefetchDue(load),
        'fresh lazy: waits (calm or not), a fetch and the prefetch are due');
    load.stage = COCKPIT_FETCHING;
    check(!cockpitFetchDue(load) && !cockpitPrefetchDue(load), 'in flight: no second fetch');
    check(!cockpitBuildDue(load, true), 'nothing to build before the landing');
    equal(cockpitLanded(load, 'module'), false, 'a lazy landing is not built at once');
    check(!cockpitBuildDue(load, false) && cockpitBuildDue(load, true), 'built when calm');
    load.wanted = true;
    check(cockpitBuildDue(load, false), 'built on request, calm or not');
    load.stage = COCKPIT_BUILT;
    check(cockpitWaits(load, false) && load.stage === COCKPIT_BUILT, 'compiling: a request waits, calm or not (C4)');
    check(!cockpitUploadDue(load, true) && load.stage === COCKPIT_BUILT, 'compiling: no first draw yet');
    load.stage = COCKPIT_READY;
    check(!cockpitWaits(load, true) && !cockpitWaits(load, false), 'ready: no wait');
    const eager = createCockpitLoad('eager');
    check(!cockpitWaits(eager, true) && !cockpitWaits(eager, false) && !cockpitPrefetchDue(eager), 'eager: never waits, no prefetch');
    equal(cockpitFetchFailed(eager), false, 'the first failure is not the last');
    check(cockpitWaits(eager, true) && cockpitFetchDue(eager), 'after an eager failure the retry waits and is due');
    equal(cockpitFetchFailed(eager), true, 'the second failure is the last');
    check(!cockpitFetchDue(eager), 'no third fetch');
}

// CKP-2's guards (LD-A31): compiled, the first draw waits for a calm frame;
// a request on a frame that is not calm takes the cockpit as it is.
{
    const compiled = (wanted) => Object.assign(createCockpitLoad('lazy'), { stage: COCKPIT_COMPILED, wanted });
    let load = compiled(false);
    check(cockpitWaits(load, true) && load.stage === COCKPIT_COMPILED, 'compiled: a request on a calm frame waits for the first draw');
    check(cockpitUploadDue(load, true) && load.stage === COCKPIT_COMPILED, 'compiled: the first draw is due on a calm frame (Game sets ready after it)');
    check(!cockpitUploadDue(load, false) && load.stage === COCKPIT_COMPILED, 'compiled, no choice: no draw on a timed lap, it waits');
    check(!cockpitWaits(load, false) && load.stage === COCKPIT_READY, 'compiled: a request on a timed lap takes it at once (the switch frame uploads)');
    load = compiled(true);
    check(!cockpitUploadDue(load, false) && load.stage === COCKPIT_READY, 'compiled, a standing choice on a timed lap: ready at once, no hidden draw');
    load = compiled(true);
    check(cockpitUploadDue(load, true) && load.stage === COCKPIT_COMPILED, 'compiled, a standing choice on a calm frame: drawn first, hidden');
    const eager = createCockpitLoad('eager');
    eager.stage = COCKPIT_READY;
    check(!cockpitUploadDue(eager, true) && !cockpitUploadDue(eager, false), 'eager: never a first draw due (F6: the eager path draws as before)');
    for (const stage of [COCKPIT_IDLE, COCKPIT_FETCHING, COCKPIT_FETCHED, COCKPIT_BUILT, COCKPIT_READY]) {
        const other = Object.assign(createCockpitLoad('lazy'), { stage, wanted: true });
        check(!cockpitUploadDue(other, true) && !cockpitUploadDue(other, false) && other.stage === stage, `stage ${stage}: no first draw, the stage unchanged`);
    }
}

// ── CKP-2 (LD-A31): the first draw, on Game.js's own code ─────────────────
/**
 * Not a model: the cockpit's landing, failure, build, calm test, compile,
 * first draw, show and wait methods, setCameraMode, setReplayCamera, #render,
 * #compileScene and #dropCockpit are cut from the Game.js under test (each
 * member from its signature line to its closing brace at the class's indent;
 * the private names made plain) and run as one class on stubs: the renderer,
 * the composer, the light AA, the halo and camera, the TV director, the
 * fetch, the attach, the program await, the idle callback and the task after
 * a frame (setTimeout). A frame is one #render: its last draw is the one
 * presented, any earlier one is hidden. Every draw is logged with its
 * target, the halo, the view at that moment and whether #render was running.
 *
 * Each case is a predicate over that log. Its negative control runs the same
 * script on d77-2's #warmCockpit and #cockpitWaits (CKP-apply.mjs 87d787a3,
 * kept below) and #render without CKP-2's block, with this Game.js's other
 * members, and must fail it. Where d77-2 meets a case by construction (the
 * eager first fetch has no first draw at all; on a timed lap the switch
 * frame's own draw uploads, as d77-2's does), the control is a one-line
 * mutant of this Game.js or of the policy it calls instead.
 */
const D77_2_WARM_COCKPIT = `    async #warmCockpit() {
        await this.#awaitPrograms(this.#compileScene(this.camera));
        const load = this.cockpitLoad;
        if (this.disposed || !this.cockpit) {
            return;
        }
        load.stage = COCKPIT_READY;
        if (load.wanted) {
            this.setCameraMode('onboard');
        }
        if (this.replay && load.replay === 'onboard') {
            this.tvDirector?.setCamera('onboard');
        }
    }`;
const D77_2_COCKPIT_WAITS = `    #cockpitWaits() {
        const load = this.cockpitLoad;
        if (!cockpitWaits(load)) {
            return false;
        }
        if (cockpitFetchDue(load)) {
            void this.#fetchCockpit();
        }
        return true;
    }`;
/** CKP-2's block in #render (removed for d77-2's #render): its comment lines and the call. */
const CKP2_RENDER_BLOCK = /\n(?: {8}\/\/[^\n]*\n)* {8}if \(this\.cockpit && this\.cockpitLoad\.stage === COCKPIT_COMPILED\) \{\n {12}this\.#uploadCockpit\(\);\n {8}\}/;

const GAME_SOURCE = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
if (!GAME_SOURCE.includes('\n    async #warmCockpit() {\n')) {
    console.log('  CKP-2 on Game.js\'s own code: SKIPPED, this Game.js has no D7-7 wiring yet (INT applies CKP-apply.mjs)');
} else {
    const lines = GAME_SOURCE.split('\n');
    const member = (head) => {
        const at = lines.indexOf(`    ${head}`);
        assert.ok(at >= 0 && lines.indexOf(`    ${head}`, at + 1) < 0, `Game.js has one member "${head}"`);
        const end = lines.indexOf('    }', at);
        assert.ok(end > at, `Game.js: the member "${head}" ends`);
        return lines.slice(at, end + 1).join('\n');
    };
    const HEADS = ['#cockpitLanded(module) {', '#cockpitFailed(error) {', '#buildCockpit() {', '#cockpitCalm() {', 'async #warmCockpit() {',
        '#showCockpit() {', '#uploadCockpit() {', '#cockpitWaits() {', 'setCameraMode(mode) {', 'setReplayCamera(mode) {',
        '#render(dt = 0) {', '#compileScene(root = this.scene) {', '#dropCockpit(error) {'];
    const OWN = Object.fromEntries(HEADS.map((head) => [head, member(head)]));
    assert.equal(OWN['#render(dt = 0) {'].split(CKP2_RENDER_BLOCK).length, 2, '#render holds CKP-2\'s block once');
    const D77_2 = {
        ...OWN,
        'async #warmCockpit() {': D77_2_WARM_COCKPIT,
        '#cockpitWaits() {': D77_2_COCKPIT_WAITS,
        '#render(dt = 0) {': OWN['#render(dt = 0) {'].replace(CKP2_RENDER_BLOCK, ''),
    };
    /** One member of `members` with `from` replaced by `to` once (a mutant). */
    const mutate = (members, head, from, to) => {
        assert.equal(members[head].split(from).length, 2, `the mutant's text is in ${head} once`);
        return { ...members, [head]: members[head].replace(from, to) };
    };

    const THREE_STUB = {
        HalfFloatType: 'HalfFloat',
        WebGLRenderTarget: class {
            constructor(width, height, options) {
                Object.assign(this, { width, height, type: options?.type, disposed: false });
            }

            dispose() {
                this.disposed = true;
            }
        },
    };
    const harness = { idle: [], tasks: [] };
    const quiet = { ...console, warn() {} };
    /**
     * The members as one class, the policy (or a mutant of it) and the stubs in scope. The class text is this
     * repository's own Game.js (the code under test, read from the tree) or the fixed texts above, never input
     * from outside: running it is the point of the test, as importing a module would be.
     */
    const build = (members, policy = POLICY) => {
        const body = Object.values(members).join('\n\n').replace(/#([A-Za-z_$][\w$]*)/g, '_$1');
        const names = Object.keys(policy);
        return new Function('THREE', 'whenIdle', 'setTimeout', 'console', ...names, `'use strict';\nreturn class GameUnderTest {\n${body}\n};`)(
            THREE_STUB, (callback) => harness.idle.push(callback), (callback) => harness.tasks.push(callback), quiet,
            ...names.map((name) => policy[name]));
    };
    const runIdle = () => {
        for (const callback of harness.idle.splice(0)) {
            callback();
        }
    };
    const runTasks = () => {
        for (const task of harness.tasks.splice(0)) {
            task();
        }
    };
    const classOf = (game, target) => (target === null ? 'canvas' : target === game.composerTarget ? 'composer'
        : target instanceof THREE_STUB.WebGLRenderTarget ? `${target.width}x${target.height} ${target.type}` : 'unknown');
    const createGame = (GameClass, { lazy = true, tier = 'composer' } = {}) => {
        harness.idle.length = 0;
        harness.tasks.length = 0;
        const game = new GameClass();
        const halo = { visible: false, name: 'halo', parent: null, clear() {} };
        const camera = { add(child) { child.parent = camera; } };
        camera.add(halo);
        const composerTarget = tier === 'composer' ? { name: 'composerTarget' } : null;
        const log = [];
        Object.assign(game, {
            log, frames: [], fetches: [], inRender: false, programs: null,
            cockpitLoad: createCockpitLoad(lazy ? 'lazy' : 'eager'),
            cockpitAllowed: true, constructed: true, disposed: false, failed: false,
            running: true, replay: null, launch: null, race: null, sim: { phase: 'out-lap', state: {}, surface: {} },
            cameraMode: 'chase', halo, camera, scene: { name: 'scene' }, composerTarget, stars: null, shadeProbe: null,
            cockpit: null, cockpitModule: null, visor: null, visorOverlay: null, steeringWheel: null, _gradeView: {},
            chaseCamera: { setMode() {}, snap() {} },
            tvDirector: { camera: 'tv', setCamera(mode) { this.camera = mode; halo.visible = mode === 'onboard'; } },
        });
        const draw = (via, target, object) => log.push({
            kind: 'draw', via, target, object, halo: halo.visible, inRender: game.inRender,
            view: game.replay ? `replay ${game.tvDirector.camera}` : game.cameraMode,
        });
        game.renderer = {
            target: null,
            getRenderTarget() {
                return this.target;
            },
            setRenderTarget(target) {
                this.target = target;
            },
            compile(root) {
                log.push({ kind: 'compile', root: root === camera ? 'camera' : 'scene', target: classOf(game, this.target) });
                return new Set();
            },
            render() {
                draw('renderer', classOf(game, this.target), this.target);
            },
        };
        game.composer = tier === 'composer' ? { readBuffer: composerTarget, render: () => draw('composer', 'composer', composerTarget), swapBuffers() {} } : null;
        game.lightweightAa = tier === 'aa' ? { render: () => draw('aa', 'its own target', null) } : null;
        // The members not cut from Game.js.
        game._refreshCockpitOvertake = () => {};
        game._advanceCockpitErs = () => {};
        game._updateCockpit = (dt) => log.push({ kind: 'update', dt, halo: halo.visible });
        game._updateVisorOverlay = () => log.push({ kind: 'overlay', shown: halo.visible });
        game._attachCockpit = (module) => {
            game.cockpitModule = module;
            game.cockpit = { dispose() {} };
        };
        game._awaitPrograms = () => new Promise((resolve) => {
            game.programs = resolve;
        });
        game._fetchCockpit = () => {
            game.cockpitLoad.stage = COCKPIT_FETCHING;
            game.fetches.push(game.cockpitLoad.failures > 0 ? 'retry' : 'first');
        };
        return game;
    };
    /** One #render, then (unless held) the tasks queued during it, as the browser runs them before the next frame. */
    const frame = (game, { tasks = true } = {}) => {
        const from = game.log.length;
        game.inRender = true;
        try {
            game._render(1 / 60);
        } finally {
            game.inRender = false;
        }
        const draws = game.log.slice(from).filter((entry) => entry.kind === 'draw');
        game.frames.push({ own: draws.at(-1) ?? null, hidden: draws.slice(0, -1), stage: game.cockpitLoad.stage });
        if (tasks) {
            runTasks();
        }
    };
    /** The prefetch (unless a fetch is in flight), the landing and the build's idle callback: built, compiling. */
    const built = (game) => {
        if (game.cockpitLoad.stage === COCKPIT_IDLE) {
            game._fetchCockpit();
        }
        game._cockpitLanded({ chunk: true });
        runIdle();
    };
    /** The cockpit's programs are ready: #warmCockpit goes on. */
    const programsReady = async (game) => {
        assert.equal(typeof game.programs, 'function', 'the compile is awaited');
        game.programs();
        await new Promise((resolve) => setImmediate(resolve));
    };
    const hiddenDraws = (game) => game.frames.flatMap((entry, index) => entry.hidden.map((draw) => ({ draw, frame: index })));
    const firstHaloDraw = (game) => game.log.find((entry) => entry.kind === 'draw' && entry.halo) ?? null;
    /** Every presented frame shows the halo exactly when its view is onboard, live or in the replay. */
    const presentedRight = (game) => game.frames.every(({ own }) => own === null || own.halo === (own.view === 'onboard' || own.view === 'replay onboard'));
    const common = (game, label) => [
        ...(presentedRight(game) ? [] : [`${label}: a presented frame shows the halo with the view in chase (or hides it onboard)`]),
        ...(game.log.some((entry) => entry.kind === 'draw' && !entry.inRender) ? [`${label}: a draw outside #render`] : []),
    ];

    // C1 (LD-A31.5 case 1): the first draw is due once, after the programs, on the first (calm) frame, into the
    // target #compileScene compiled for, the halo hidden again for the frame's own draw; ready only after it.
    const caseFirstDraw = async (GameClass, tier = 'composer') => {
        const game = createGame(GameClass, { tier });
        built(game);
        frame(game);
        await programsReady(game);
        const stageAfterPrograms = game.cockpitLoad.stage;
        for (let i = 0; i < 4; i++) {
            frame(game);
        }
        const reasons = common(game, tier);
        const hidden = hiddenDraws(game);
        const compile = game.log.find((entry) => entry.kind === 'compile' && entry.root === 'camera');
        if (stageAfterPrograms === COCKPIT_READY) {
            reasons.push(`${tier}: ready right after the programs, before a frame drew the cockpit`);
        }
        if (hidden.length !== 1) {
            reasons.push(`${tier}: ${hidden.length} hidden draws (one per built cockpit)`);
        } else if (hidden[0].frame !== 1 || hidden[0].draw.halo !== true) {
            reasons.push(`${tier}: not drawn, halo shown, on the first frame after the programs`);
        }
        if (hidden[0] && compile && hidden[0].draw.target !== compile.target) {
            reasons.push(`${tier}: drawn into ${hidden[0].draw.target}, compiled for ${compile.target}`);
        }
        if (game.frames[1]?.stage !== COCKPIT_READY) {
            reasons.push(`${tier}: not ready after the frame that drew it`);
        }
        if (hidden[0]?.draw.object instanceof THREE_STUB.WebGLRenderTarget && hidden[0].draw.object.disposed !== true) {
            reasons.push(`${tier}: the 1×1 target is kept`);
        }
        return reasons;
    };
    // C2 (case 2, X4 (a) for F6): the eager first fetch never takes the path, and draws as d77-2 does, frame for frame.
    const scriptEager = async (GameClass) => {
        const game = createGame(GameClass, { lazy: false });
        game._cockpitLanded({ chunk: true });
        frame(game);
        frame(game);
        game.setCameraMode('onboard');
        frame(game);
        frame(game);
        game.setCameraMode('chase');
        frame(game);
        game.replay = { attract: false };
        game.setReplayCamera('onboard');
        frame(game);
        game.setReplayCamera('tv');
        frame(game);
        return game;
    };
    const trace = (game) => JSON.stringify(game.frames.map(({ own, hidden }) => [own?.target, own?.halo, own?.view, hidden.length]));
    const caseEager = async (GameClass) => {
        const game = await scriptEager(GameClass);
        const reasons = common(game, 'eager');
        if (hiddenDraws(game).length > 0) {
            reasons.push('eager: a hidden draw');
        }
        if (game.frames.some((entry) => entry.stage !== COCKPIT_READY)) {
            reasons.push('eager: not ready from its landing on');
        }
        if (game.frames[2].own.halo !== true || game.frames[5].own.halo !== true) {
            reasons.push('eager: a switch did not show on its next frame');
        }
        return reasons;
    };
    // C3 (case 3): a drop or a dispose before that frame draws nothing, keeps the halo hidden, sets no ready.
    const caseDropDispose = async (GameClass) => {
        const reasons = [];
        {
            const game = createGame(GameClass);
            built(game);
            game.sim.phase = 'flying';
            await programsReady(game);
            frame(game);
            const readyBefore = game.cockpitLoad.stage === COCKPIT_READY;
            game._dropCockpit(new Error('dropped'));
            game.sim.phase = 'out-lap';
            for (let i = 0; i < 3; i++) {
                frame(game);
            }
            if (readyBefore || game.cockpitLoad.stage === COCKPIT_READY) {
                reasons.push('drop after the programs: ready');
            }
            if (game.log.some((entry) => entry.kind === 'draw' && entry.halo) || game.halo.visible) {
                reasons.push('drop after the programs: the cockpit drawn or the halo shown');
            }
            reasons.push(...common(game, 'drop'));
        }
        {
            const game = createGame(GameClass);
            built(game);
            game._dropCockpit(new Error('dropped while compiling'));
            await programsReady(game);
            frame(game);
            if (game.cockpitLoad.stage === COCKPIT_COMPILED || game.cockpitLoad.stage === COCKPIT_READY || hiddenDraws(game).length > 0) {
                reasons.push('drop while compiling: compiled, ready or drawn');
            }
        }
        {
            const game = createGame(GameClass);
            built(game);
            game.setCameraMode('onboard');
            await programsReady(game);
            game.disposed = true;
            runTasks();
            if (game.cockpitLoad.stage === COCKPIT_READY || game.halo.visible || game.cameraMode !== 'chase' || game.log.some((entry) => entry.kind === 'draw')) {
                reasons.push('dispose after the programs: ready, drawn or the halo shown');
            }
        }
        {
            const game = createGame(GameClass);
            built(game);
            game.setCameraMode('onboard');
            await programsReady(game);
            frame(game, { tasks: false });
            game.disposed = true;
            runTasks();
            if (game.halo.visible || game.cameraMode !== 'chase') {
                reasons.push('dispose between the first draw and its task: the halo shown on a disposed Game');
            }
        }
        return reasons;
    };
    // C4 (case 4): a waiting request, live and in a replay, shows onboard from the frame after the first draw.
    const firstShownAfterDraw = (game, label) => {
        const reasons = common(game, label);
        const hidden = hiddenDraws(game);
        const shown = game.frames.findIndex(({ own }) => own?.halo === true);
        if (hidden.length !== 1) {
            reasons.push(`${label}: ${hidden.length} hidden draws`);
        }
        if (shown < 0 || hidden.length === 0 || shown !== hidden[0].frame + 1) {
            reasons.push(`${label}: onboard first presented on frame ${shown}, not on the frame after the hidden draw (${hidden[0]?.frame ?? 'none'})`);
        }
        if (firstHaloDraw(game) !== (hidden[0]?.draw ?? null) || firstHaloDraw(game) === null) {
            reasons.push(`${label}: the cockpit's first draw is a presented frame`);
        }
        return reasons;
    };
    const caseWaitingRequest = async (GameClass) => {
        const reasons = [];
        for (const replay of [false, true]) {
            const game = createGame(GameClass);
            if (replay) {
                game.replay = { attract: false };
                game.setReplayCamera('onboard');
            } else {
                game.setCameraMode('onboard');
            }
            built(game);
            frame(game);
            await programsReady(game);
            for (let i = 0; i < 3; i++) {
                frame(game);
            }
            reasons.push(...firstShownAfterDraw(game, replay ? 'replay' : 'live'));
            if (game.fetches.length !== 1) {
                reasons.push(`${replay ? 'replay' : 'live'}: ${game.fetches.length} fetches`);
            }
        }
        return reasons;
    };
    // C5 (case 5): the retried cockpit (the eager start's 404 once) is drawn hidden first too.
    const caseRetried = async (GameClass) => {
        const game = createGame(GameClass, { lazy: false });
        game._cockpitFailed(new Error('404'));
        frame(game);
        game.setCameraMode('onboard');
        built(game);
        frame(game);
        await programsReady(game);
        for (let i = 0; i < 3; i++) {
            frame(game);
        }
        const reasons = firstShownAfterDraw(game, 'retried');
        if (JSON.stringify(game.fetches) !== '["retry"]') {
            reasons.push(`retried: fetches ${JSON.stringify(game.fetches)}`);
        }
        return reasons;
    };
    // C6 (case 6, recorded as it behaves under the calm gate): paused, a still frame draws it; resumed on the out-lap,
    // the first frame does; resumed on a timed lap it waits for a calm frame or a request (then the switch frame uploads).
    const casePaused = async (GameClass) => {
        const reasons = [];
        {
            const game = createGame(GameClass);
            game.sim.phase = 'flying';
            game.running = false;
            built(game);
            await programsReady(game);
            frame(game);
            game.running = true;
            frame(game);
            frame(game);
            const hidden = hiddenDraws(game);
            if (hidden.length !== 1 || hidden[0].frame !== 0) {
                reasons.push('paused: not drawn once, on the still frame');
            }
            reasons.push(...common(game, 'paused, still frame'));
        }
        {
            const game = createGame(GameClass);
            game.running = false;
            built(game);
            await programsReady(game);
            game.running = true;
            frame(game);
            frame(game);
            const hidden = hiddenDraws(game);
            if (hidden.length !== 1 || hidden[0].frame !== 0) {
                reasons.push('resumed on the out-lap: not drawn on its first frame');
            }
        }
        {
            const game = createGame(GameClass);
            game.sim.phase = 'flying';
            game.running = false;
            built(game);
            await programsReady(game);
            game.running = true;
            frame(game);
            frame(game);
            const before = hiddenDraws(game).length;
            game.setCameraMode('onboard');
            frame(game);
            if (before !== 0) {
                reasons.push('resumed on a timed lap: drawn hidden on the lap');
            }
            if (game.frames[2].own?.halo !== true || firstHaloDraw(game) !== game.frames[2].own) {
                reasons.push('resumed on a timed lap: the switch frame is not the first onboard draw');
            }
        }
        return reasons;
    };
    // C7 (the check's Cx.5 case 1): the first draw waits for a calm frame.
    const caseWaitsForCalm = async (GameClass) => {
        const game = createGame(GameClass);
        built(game);
        game.sim.phase = 'flying';
        await programsReady(game);
        for (let i = 0; i < 4; i++) {
            frame(game);
        }
        const early = hiddenDraws(game).length;
        const stage = game.cockpitLoad.stage;
        game.replay = { attract: false };
        frame(game);
        const reasons = common(game, 'calm');
        if (early !== 0) {
            reasons.push(`drawn hidden on a timed lap (${early})`);
        }
        if (stage !== COCKPIT_COMPILED) {
            reasons.push('not waiting, compiled, through the timed lap');
        }
        const hidden = hiddenDraws(game);
        if (hidden.length !== 1 || hidden[0].frame !== 4) {
            reasons.push('not drawn once, on the first calm frame');
        }
        return reasons;
    };
    // C8 (the check's Cx.5 case 2): a switch asked before that frame uploads at the switch frame.
    const caseSwitchFrame = async (GameClass) => {
        const reasons = [];
        const atSwitch = (game, at, label) => {
            if (hiddenDraws(game).length > 0) {
                reasons.push(`${label}: a hidden draw on a timed lap`);
            }
            if (game.frames[at]?.own?.halo !== true) {
                reasons.push(`${label}: frame ${at} is not onboard`);
            } else if (firstHaloDraw(game) !== game.frames[at].own) {
                reasons.push(`${label}: the switch frame is not the cockpit's first draw`);
            }
            reasons.push(...common(game, label));
        };
        {
            const game = createGame(GameClass);
            built(game);
            game.sim.phase = 'flying';
            await programsReady(game);
            frame(game);
            frame(game);
            game.setCameraMode('onboard');
            frame(game);
            frame(game);
            atSwitch(game, 2, 'compiled on the lap, then the switch');
        }
        {
            const game = createGame(GameClass);
            game.sim.phase = 'flying';
            game.setCameraMode('onboard');
            built(game);
            frame(game);
            await programsReady(game);
            frame(game);
            atSwitch(game, 1, 'asked mid-lap before the programs');
        }
        {
            const game = createGame(GameClass);
            built(game);
            await programsReady(game);
            game.setCameraMode('onboard');
            game.sim.phase = 'flying';
            frame(game);
            frame(game);
            atSwitch(game, 1, 'asked on a calm frame, the next one timed');
        }
        return reasons;
    };

    const D77_3_CLASS = build(OWN);
    const D77_2_CLASS = build(D77_2);
    const noGate = { ...POLICY, cockpitUploadDue: (load) => load.stage === COCKPIT_COMPILED };
    const noTake = {
        ...POLICY,
        cockpitWaits: (load) => (load.lazy || load.failures > 0) && load.stage !== COCKPIT_READY,
        cockpitUploadDue: (load, calm) => load.stage === COCKPIT_COMPILED && calm,
    };
    const MUTANTS = {
        'eager first fetch compiled': build(mutate(OWN, '#cockpitLanded(module) {', 'this.cockpitLoad.stage = COCKPIT_READY;', 'this.cockpitLoad.stage = COCKPIT_COMPILED;')),
        'drawn into the canvas': build(mutate(OWN, '#uploadCockpit() {', 'const target = this.composerTarget', 'const target = (this.composerTarget && null)')),
        'drawn in #warmCockpit': build(mutate(OWN, 'async #warmCockpit() {', 'this.cockpitLoad.stage = COCKPIT_COMPILED;', 'this.cockpitLoad.stage = COCKPIT_COMPILED;\n        this.renderer.render(this.scene, this.camera);')),
        'no dispose guard': build(mutate(OWN, '#uploadCockpit() {', 'this.disposed || this.#showCockpit()', 'this.#showCockpit()')),
        'no calm gate': build(OWN, noGate),
        'no take on a timed lap': build(OWN, noTake),
    };
    const CASES = [
        ['C1 composer: drawn once, hidden, after the programs, into composerTarget; ready after it', (G) => caseFirstDraw(G, 'composer'), ['d77-2', 'drawn into the canvas', 'drawn in #warmCockpit']],
        ['C1 light AA: into a 1×1 HalfFloat target, released', (G) => caseFirstDraw(G, 'aa'), ['d77-2']],
        ['C1 canvas (lowPower, tier R, postFx off): into the canvas, before the frame\'s own draw', (G) => caseFirstDraw(G, 'canvas'), ['d77-2']],
        ['C2 the eager first fetch never takes the path', caseEager, ['eager first fetch compiled']],
        ['C3 a drop or a dispose before that frame: nothing drawn, the halo hidden, no ready', caseDropDispose, ['d77-2', 'no dispose guard']],
        ['C4 a waiting request, live and in a replay, shows from the frame after the first draw', caseWaitingRequest, ['d77-2']],
        ['C5 the retried cockpit is drawn hidden first too', caseRetried, ['d77-2']],
        ['C6 paused: a still frame draws it; resumed, the first calm frame; a timed lap waits', casePaused, ['d77-2']],
        ['C7 the first draw waits for a calm frame', caseWaitsForCalm, ['d77-2', 'no calm gate']],
        ['C8 a switch asked before it: the switch frame uploads, never another frame of the lap', caseSwitchFrame, ['no take on a timed lap', 'no calm gate']],
    ];
    for (const [name, run, controls] of CASES) {
        const reasons = await run(D77_3_CLASS);
        assert.deepEqual(reasons, [], `CKP-2 ${name}`);
        checks++;
        const failed = [];
        for (const control of controls) {
            const controlReasons = await run(control === 'd77-2' ? D77_2_CLASS : MUTANTS[control]);
            assert.ok(controlReasons.length > 0, `CKP-2 ${name}: the negative control (${control}) must fail it`);
            checks++;
            failed.push(`${control}: ${controlReasons[0]}`);
        }
        console.log(`  CKP-2 ${name}: ok; controls fail it (${failed.join('; ')})`);
    }
    // F6 at the code level: the eager script draws the same frames on this Game.js and on d77-2's (and the mutant differs).
    const eagerTrace = trace(await scriptEager(D77_3_CLASS));
    equal(eagerTrace, trace(await scriptEager(D77_2_CLASS)), 'CKP-2: the eager path draws what d77-2 draws, frame for frame (F6)');
    check(trace(await scriptEager(MUTANTS['eager first fetch compiled'])) !== eagerTrace, 'CKP-2: the frame-for-frame trace sees a hidden eager draw (control)');
    console.log('  CKP-2: CPU-only coverage, not exercised by the lab\'s frozen harness (every frame calm there): a build or a first draw deferred past the calm window (C3, C6-C8)');
}

// ── The retry's specifier ─────────────────────────────────────────────────
{
    // The W2 build of `now` (lab side, Game-Bti-2kwL.js): Vite's __vitePreload (minified Kn) around the hashed chunk.
    equal(cockpitRetrySpecifier('()=>Kn(()=>import("./cockpitChunk-qLDy9nmG.js"),__vite__mapDeps([6,1]))', 1),
        './cockpitChunk-qLDy9nmG.js?retry=1', 'built: the hashed chunk, a query');
    equal(cockpitRetrySpecifier("() => import('./cockpitChunk.js')", 2), './cockpitChunk.js?retry=2', 'dev: the module');
    equal(cockpitRetrySpecifier('()=>import(`/resources/js/game/cockpitChunk.js?t=17`)', 1),
        '/resources/js/game/cockpitChunk.js?t=17&retry=1', 'a query already there: appended');
    equal(cockpitRetrySpecifier('()=>import("./trackside-DbcgP1R_.js")', 1), null, 'another chunk: none');
    equal(cockpitRetrySpecifier('function () { [native code] }', 1), null, 'no source text: none');
    equal(new URL(cockpitRetrySpecifier('()=>import("./cockpitChunk-X.js")', 1), 'https://padok.bg/build/assets/Game-A.js').href,
        'https://padok.bg/build/assets/cockpitChunk-X.js?retry=1', 'resolved against the Game chunk, the retry URL sits beside the chunk');
    const built = process.argv.find((arg) => arg.startsWith('--built='))?.slice(8);
    if (built) {
        const source = readFileSync(built, 'utf8');
        const loaders = [...source.matchAll(/\(\)=>[A-Za-z_$][\w$]*\(\(\)=>import\("\.\/cockpitChunk-[\w-]+\.js"\)[^)]*\)\)/g)].map((match) => match[0]);
        equal(loaders.length, 1, `${built}: one cockpit chunk loader`);
        const spec = cockpitRetrySpecifier(loaders[0], 1);
        check(/^\.\/cockpitChunk-[\w-]+\.js\?retry=1$/.test(spec ?? ''), `${built}: the loader names the hashed chunk (${spec})`);
        console.log(`  built ${built}: loader ${loaders[0].slice(0, 80)} → ${spec}`);
    }
}

// ── The adoption: a lazy cockpit shares the car light's objects ───────────
{
    // CAR_LIGHT_SHARED is exactly what createCarLightUniforms takes from a cockpit.
    const asked = new Set();
    const probe = new Proxy({}, { get: (target, name) => { asked.add(String(name)); return undefined; } });
    createCarLightUniforms({ cockpit: probe });
    equal([...asked].sort(), [...CAR_LIGHT_SHARED].sort(), 'CAR_LIGHT_SHARED = the names createCarLightUniforms shares');

    const carLight = createCarLightUniforms({ cockpit: null });
    const plain = createCockpitLighting().uniforms;
    for (const name of CAR_LIGHT_SHARED) {
        assert.notEqual(plain[name], carLight[name], `without adoption ${name} is the cockpit's own`);
        equal(JSON.stringify(carLight[name].value), JSON.stringify(plain[name].value), `${name}: the car light's initial value is the cockpit's`);
    }
    const adopted = withSharedUniforms(carLight, () => createCockpitLighting().uniforms);
    for (const name of CAR_LIGHT_SHARED) {
        check(adopted[name] === carLight[name], `adopted ${name} is the car light's object`);
    }
    check(adopted.uHaloA !== carLight.uHaloA && adopted.uHaloCount !== carLight.uHaloCount, 'the halo arrays stay each side\'s own');
    const twice = withSharedUniforms(carLight, () => [createCockpitLighting().uniforms, createCockpitLighting().uniforms]);
    check(twice[0].uHelmet === carLight.uHelmet && twice[1].uHelmet !== carLight.uHelmet, 'only the first lighting inside adopts');
    check(createCockpitLighting().uniforms.uHelmet !== carLight.uHelmet, 'nothing adopts after the scope');
    check(withSharedUniforms(null, () => createCockpitLighting().uniforms).uHelmet !== carLight.uHelmet, 'null adopts nothing (the eager start)');
    assert.throws(() => withSharedUniforms(carLight, () => { throw new Error('build'); }), /build/);
    check(createCockpitLighting().uniforms.uHelmet !== carLight.uHelmet, 'a build that threw leaves no adoption behind');
}

// The whole cockpit (fake canvas, as cockpit-selftest): every lit material of a
// lazy cockpit reads the car light's objects; an eager one shares its own with
// a car light made after it (the W2.1 order).
{
    const gradient = () => ({ addColorStop() {} });
    const context = new Proxy({
        measureText: (text) => ({ width: String(text).length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        createLinearGradient: gradient,
        createRadialGradient: gradient,
        createPattern: () => ({}),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
    }, { get: (target, key) => (key in target ? target[key] : () => {}) });
    globalThis.document = { createElement: () => ({ width: 300, height: 150, getContext: () => context }) };
    const litMaterials = (cockpit) => {
        const found = new Set();
        cockpit.group.traverse((object) => {
            for (const material of [object.material].flat()) {
                if (material?.uniforms?.uHelmet) {
                    found.add(material);
                }
            }
        });
        return [...found];
    };
    for (const lowPower of [false, true]) {
        const carLight = createCarLightUniforms({ cockpit: null });
        const lazy = createCockpit({ lowPower, panelTier: lowPower ? 'compact' : 'wide', sharedUniforms: carLight });
        const materials = litMaterials(lazy);
        check(materials.length >= 4, `${lowPower ? 'phone' : 'desktop'}: lit cockpit materials found (${materials.length})`);
        for (const name of CAR_LIGHT_SHARED) {
            check(lazy.materials.uniforms[name] === carLight[name], `lazy ${name}: the rig writes the car light's object`);
            check(materials.every((material) => material.uniforms[name] === carLight[name]), `lazy ${name}: every lit material reads it`);
        }
        lazy.dispose();
        const eager = createCockpit({ lowPower });
        const after = createCarLightUniforms({ cockpit: eager.materials.uniforms });
        for (const name of CAR_LIGHT_SHARED) {
            check(after[name] === eager.materials.uniforms[name], `eager ${name}: the car light made after it shares the cockpit's`);
        }
        eager.dispose();
    }
    delete globalThis.document;
}

// ── The page's rules (cockpitFallback.js) ────────────────────────────────
{
    equal([cockpitLoadFor('onboard'), cockpitLoadFor('chase'), cockpitLoadFor(undefined)], ['eager', 'lazy', 'lazy'], 'the start camera picks the load');
    equal(syncedCamera('onboard', 'chase', false), 'onboard', 'C to onboard reaches the setting');
    equal(syncedCamera('chase', 'onboard', false), 'chase', 'C to chase reaches the setting');
    equal(syncedCamera('chase', 'onboard', true), 'onboard', 'a stand-in chase (hold, or failed for good) keeps the saved onboard');
    equal(syncedCamera('onboard', 'onboard', true), 'onboard', 'onboard stays onboard');
    equal(syncedCamera('chase', 'chase', true), 'chase', 'chase stays chase');
    equal(syncedCamera('tv', 'onboard', false), 'onboard', 'any other camera is not a setting');
    equal(syncedCamera(undefined, 'chase', false), 'chase', 'an older Game without cameraMode changes nothing');
    equal([cameraForGame('onboard', true), cameraForGame('onboard', false), cameraForGame('chase', false)], ['onboard', 'chase', 'chase'],
        'the page sends onboard only while the cockpit is offered');
}

// ── Both new modules stand alone ─────────────────────────────────────────
{
    for (const file of ['cockpitLoadPolicy.js', 'cockpitFallback.js']) {
        const source = readFileSync(new URL(`../../resources/js/game/${file}`, import.meta.url), 'utf8');
        check(!/^\s*import\s/m.test(source) && !/\bimport\(/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')), `${file} imports nothing`);
    }
}

console.log(`cockpit-load-selftest: ${checks} checks OK`);
