/**
 * The automatic recovery after graphics failures (recoveryPolicy.js):
 * sequences of timestamped failures in, the action the page takes out.
 * Also the load bar's reducer and a rebuild's resume and clock (step 7
 * W5.3, W5.4).
 *
 *   node scripts/game/recovery-policy-selftest.mjs
 *
 * The property that matters most: whatever the sequence, the automatic
 * steps end. A loop of rebuilds would walk Chrome into blocking WebGL for
 * every site, not just padok.bg.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { BLOCK_WAIT_MS, REASONS, RECOVERIES, STAGES } from '../../resources/js/game/failureCopy.js';
import {
    FRAME_STALL_MS, IMPORT_IDLE_TIMEOUT_MS, LOAD_BAR_START, LOAD_IDLE_TIMEOUT_MS, LOW_POWER_FRAME_STALL_MS, MAX_AUTOMATIC_RECOVERIES,
    QUIET_RESET_MS, REBUILD_DELAY_MS, WATCHDOG_INTERVAL_MS,
    advanceLoadBar, decideRecovery, initialRecoveryState, isFrameStalled, isLateCheck, isLoadStalled, isRepeatLoss, rebuildDuration,
    rebuildResume, stalledLoad,
} from '../../resources/js/game/recoveryPolicy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const T0 = 1_800_000_000_000;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** Feeds events through the policy and returns every decision. */
function run(events, state = initialRecoveryState()) {
    const decisions = [];
    let current = state;
    for (const event of events) {
        const result = decideRecovery(current, event);
        assert.notEqual(result.state, current, 'a new state object every time');
        current = result.state;
        decisions.push(result.decision);
    }
    return { decisions, state: current };
}
const lost = (at, extra = {}) => ({ reason: 'context_lost', at, ...extra });

check('first loss rebuilds at the same look after a short delay', () => {
    const { decisions: [first] } = run([lost(T0)]);
    assert.equal(first.action, 'rebuild');
    assert.equal(first.recovery, 'rebuilt');
    assert.equal(first.delayMs, REBUILD_DELAY_MS);
    assert.equal(first.waitForVisible, false);
    assert.equal(first.safe, false);
    assert.equal(run([lost(T0, { safeGraphics: true })]).decisions[0].safe, true, 'the rescue look stays on');
});

check('a loss while the page is hidden rebuilds only once it is visible again', () => {
    const { decisions: [first] } = run([lost(T0, { visible: false })]);
    assert.equal(first.action, 'rebuild');
    assert.equal(first.waitForVisible, true);
});

check('second loss within 2 minutes waits out Chrome’s block, then offers the rescue look (not automatic)', () => {
    const { decisions } = run([lost(T0), lost(T0 + 90 * SECOND)]);
    assert.equal(decisions[1].action, 'blocked_wait');
    assert.equal(decisions[1].recovery, 'blocked_wait');
    assert.equal(decisions[1].waitUntil, T0 + 90 * SECOND + BLOCK_WAIT_MS, 'counted from the loss that caused the block');
    assert.equal(decisions[1].safe, true);
    // A probe that confirms the block changes nothing; "not asked" is the same.
    assert.equal(run([lost(T0), lost(T0 + 90 * SECOND, { blocked: true })]).decisions[1].action, 'blocked_wait');
    assert.equal(run([lost(T0), lost(T0 + 90 * SECOND, { blocked: null })]).decisions[1].action, 'blocked_wait');
});

check('a repeat loss the probe clears (hidden-tab eviction, synthetic loss) gets one rebuild in the rescue look', () => {
    const { decisions } = run([lost(T0), lost(T0 + 30 * SECOND, { blocked: false, visible: false })]);
    assert.equal(decisions[1].action, 'rebuild');
    assert.equal(decisions[1].recovery, 'rebuilt');
    assert.equal(decisions[1].safe, true, 'the lighter look from here on');
    assert.equal(decisions[1].waitUntil, null, 'no countdown for a block that is not there');
    assert.equal(decisions[1].waitForVisible, true);
    // The budget still ends the chain: a third quick loss is the panel, not a lockout.
    const third = run([lost(T0), lost(T0 + 30 * SECOND, { blocked: false }), lost(T0 + 60 * SECOND, { blocked: false })]).decisions[2];
    assert.equal(third.action, 'panel');
    assert.equal(third.recovery, 'gave_up');
    assert.equal(third.waitUntil, null);
    // Outside Chromium the probe's answer is irrelevant: no block, no extra rebuild.
    assert.equal(run([lost(T0, { chromium: false }), lost(T0 + 30 * SECOND, { chromium: false, blocked: false })]).decisions[1].action, 'panel');
});

check('a block is recognised even when the automatic budget is spent: a countdown, not a useless retry', () => {
    // loss -> rebuild, the rebuild's shader fails -> rescue retry, loss within 2 min.
    const { decisions } = run([lost(T0), { reason: 'shader_failed', at: T0 + 20 * SECOND }, lost(T0 + 60 * SECOND, { safeGraphics: true })]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['rebuild', 'safe_retry', 'panel']);
    assert.equal(decisions[2].recovery, 'blocked_wait');
    assert.equal(decisions[2].waitUntil, T0 + 60 * SECOND + BLOCK_WAIT_MS);
    assert.equal(decisions[2].safe, true);
    // Cleared by the probe, the same sequence is the ordinary panel.
    const cleared = run([lost(T0), { reason: 'shader_failed', at: T0 + 20 * SECOND }, lost(T0 + 60 * SECOND, { safeGraphics: true, blocked: false })]).decisions[2];
    assert.equal(cleared.recovery, 'gave_up');
    assert.equal(cleared.waitUntil, null);
});

check('isRepeatLoss: the page probes only for a loss inside the block window of the previous one', () => {
    const first = decideRecovery(initialRecoveryState(), lost(T0)).state;
    assert.equal(isRepeatLoss(initialRecoveryState(), T0), false);
    assert.equal(isRepeatLoss(first, T0 + 30 * SECOND), true);
    assert.equal(isRepeatLoss(first, T0 + BLOCK_WAIT_MS + SECOND), false);
    assert.equal(isRepeatLoss(null, T0), false);
    const afterShader = decideRecovery(initialRecoveryState(), { reason: 'shader_failed', at: T0 }).state;
    assert.equal(isRepeatLoss(afterShader, T0 + SECOND), false, 'only context losses count');
});

check('Safari and Firefox have no per-site block: a second quick loss is the panel, never a countdown', () => {
    const { decisions } = run([lost(T0, { chromium: false }), lost(T0 + 30 * SECOND, { chromium: false })]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['rebuild', 'panel']);
    assert.equal(decisions[1].recovery, 'gave_up');
    assert.equal(decisions[1].waitUntil, null, 'no lock on the retry button');
    assert.equal(decisions[1].safe, false, 'the context_lost panel itself offers the lighter look');
    // Unknown browsers keep the cautious Chromium path.
    assert.equal(run([lost(T0), lost(T0 + 30 * SECOND)]).decisions[1].action, 'blocked_wait');
});

check('a loss more than 2 minutes after the previous one is a fresh first loss', () => {
    const { decisions } = run([lost(T0), lost(T0 + BLOCK_WAIT_MS + SECOND)]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['rebuild', 'rebuild']);
});

check('never loops: any further loss in the chain gives up to the panel', () => {
    const quick = run([lost(T0), lost(T0 + 30 * SECOND), lost(T0 + 3 * MINUTE), lost(T0 + 3 * MINUTE + SECOND)]);
    assert.deepEqual(quick.decisions.map((decision) => decision.action), ['rebuild', 'blocked_wait', 'panel', 'panel']);
    // The third loss is alone in its window (the budget is spent); the fourth,
    // a second later, is one Chrome blocks again: its panel counts down.
    assert.deepEqual(quick.decisions.slice(2).map((decision) => decision.recovery), ['gave_up', 'blocked_wait']);
    assert.equal(quick.decisions[3].repeatedBlock, true);

    const spaced = run([lost(T0), lost(T0 + 3 * MINUTE), lost(T0 + 6 * MINUTE)]);
    assert.deepEqual(spaced.decisions.map((decision) => decision.action), ['rebuild', 'rebuild', 'panel']);

    // Brute force: any timing of up to 12 losses within a quiet window never
    // yields more than MAX_AUTOMATIC_RECOVERIES automatic steps.
    let seed = 7;
    const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    for (let trial = 0; trial < 500; trial++) {
        let at = T0;
        const events = [];
        const chromium = random() > 0.2;
        for (let i = 0; i < 12; i++) {
            at += Math.floor(random() * 9 * MINUTE);
            const probe = random();
            const blocked = probe < 0.33 ? true : probe < 0.66 ? false : null;
            events.push(lost(at, { visible: random() > 0.3, safeGraphics: random() > 0.5, chromium, blocked }));
        }
        const { decisions } = run(events);
        let automatic = 0;
        for (let i = 0; i < decisions.length; i++) {
            if (i > 0 && events[i].at - events[i - 1].at > QUIET_RESET_MS) {
                automatic = 0;
            }
            if (decisions[i].action !== 'panel') {
                automatic++;
            }
            assert.ok(automatic <= MAX_AUTOMATIC_RECOVERIES, `trial ${trial}, event ${i}`);
            assert.ok(RECOVERIES.includes(decisions[i].recovery));
            if (!events[i].chromium) {
                assert.notEqual(decisions[i].action, 'blocked_wait', `trial ${trial}, event ${i}: no Chrome block outside Chromium`);
                assert.equal(decisions[i].waitUntil, null, `trial ${trial}, event ${i}: no countdown outside Chromium`);
            }
            if (events[i].blocked === false) {
                assert.equal(decisions[i].waitUntil, null, `trial ${trial}, event ${i}: no countdown when the probe clears the site`);
            }
        }
    }
});

check('the budget refills after a quiet spell', () => {
    const { decisions } = run([lost(T0), lost(T0 + 30 * SECOND), lost(T0 + 30 * SECOND + QUIET_RESET_MS + SECOND)]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['rebuild', 'blocked_wait', 'rebuild']);
});

check('shader and warm-up failures get one automatic rescue-look retry, then the panel', () => {
    for (const reason of ['shader_failed', 'warmup_failed', 'gl_error', 'blank_frame']) {
        const { decisions } = run([{ reason, at: T0 }, { reason, at: T0 + 5 * SECOND }]);
        assert.equal(decisions[0].action, 'safe_retry', reason);
        assert.equal(decisions[0].recovery, 'safe_retry', reason);
        assert.equal(decisions[0].safe, true, reason);
        assert.equal(decisions[1].action, 'panel', reason);
        assert.equal(decisions[1].recovery, 'gave_up', reason);
    }
    const alreadySafe = run([{ reason: 'shader_failed', at: T0, safeGraphics: true }]).decisions[0];
    assert.equal(alreadySafe.action, 'panel');
    assert.equal(alreadySafe.recovery, 'none');
});

check('a rescue retry and a later loss share one budget', () => {
    const { decisions } = run([{ reason: 'shader_failed', at: T0 }, lost(T0 + 5 * MINUTE, { safeGraphics: true }), lost(T0 + 8 * MINUTE, { safeGraphics: true })]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['safe_retry', 'rebuild', 'panel']);
});

check('blocked at creation: the panel counts down from the last loss we saw; stale chunks offer a reload', () => {
    const afterLoss = run([lost(T0), { reason: 'webgl_blocked', at: T0 + 10 * SECOND }]).decisions[1];
    assert.equal(afterLoss.action, 'panel');
    assert.equal(afterLoss.recovery, 'blocked_wait');
    assert.equal(afterLoss.waitUntil, T0 + BLOCK_WAIT_MS);
    const cold = run([{ reason: 'webgl_blocked', at: T0 }]).decisions[0];
    assert.equal(cold.waitUntil, T0 + BLOCK_WAIT_MS);
    assert.equal(cold.repeatedBlock, false);
    // Still blocked after the two minutes: count again from now, never a 0:00 countdown.
    const stale = run([lost(T0), { reason: 'webgl_blocked', at: T0 + 3 * MINUTE }]).decisions[1];
    assert.equal(stale.waitUntil, T0 + 3 * MINUTE + BLOCK_WAIT_MS);
    assert.equal(run([{ reason: 'chunk_load_failed', at: T0 }]).decisions[0].recovery, 'reload_offered');
    for (const reason of ['track_fetch_failed', 'webgl2_unavailable', 'context_creation_failed', 'render_failed', 'frame_stall', 'unknown']) {
        const decision = run([{ reason, at: T0 }]).decisions[0];
        assert.equal(decision.action, 'panel', reason);
        assert.equal(decision.recovery, 'none', reason);
    }
});

check('the block coming back after a wait is flagged, so the copy adds a browser restart', () => {
    const { decisions } = run([lost(T0), lost(T0 + 30 * SECOND), { reason: 'webgl_blocked', at: T0 + 3 * MINUTE }, { reason: 'webgl_blocked', at: T0 + 6 * MINUTE }]);
    assert.deepEqual(decisions.map((decision) => decision.action), ['rebuild', 'blocked_wait', 'panel', 'panel']);
    assert.deepEqual(decisions.map((decision) => decision.repeatedBlock), [false, false, true, true]);
    const twiceCold = run([{ reason: 'webgl_blocked', at: T0 }, { reason: 'webgl_blocked', at: T0 + 2 * MINUTE + SECOND }]).decisions;
    assert.deepEqual(twiceCold.map((decision) => decision.repeatedBlock), [false, true]);
    const later = run([{ reason: 'webgl_blocked', at: T0 }, { reason: 'webgl_blocked', at: T0 + QUIET_RESET_MS + SECOND }]).decisions;
    assert.equal(later[1].repeatedBlock, false, 'a new chain after a quiet spell starts clean');
});

check('every reason has a decision with a server-side recovery value; garbage state is tolerated', () => {
    for (const reason of REASONS) {
        const { decision } = decideRecovery(null, { reason, at: T0 });
        assert.ok(['rebuild', 'safe_retry', 'blocked_wait', 'panel'].includes(decision.action), reason);
        assert.ok(RECOVERIES.includes(decision.recovery), reason);
        assert.equal(typeof decision.repeatedBlock, 'boolean', reason);
    }
    const { decision } = decideRecovery({ losses: 'x', automatic: -3, rescued: 'yes', blocked: 'many', lastFailureAt: NaN }, lost(T0));
    assert.equal(decision.action, 'rebuild');
    const frozen = Object.freeze({ ...initialRecoveryState(), losses: Object.freeze([]) });
    assert.doesNotThrow(() => decideRecovery(frozen, lost(T0)), 'the input state is never mutated');
});

check('frame watchdog: frozen only while running, unpaused and visible, with grace after start and return', () => {
    const base = { now: 10_000, running: true, paused: false, visible: true };
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 10_000 - FRAME_STALL_MS - 1 }), true);
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 10_000 - FRAME_STALL_MS }), false);
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, paused: true }), false);
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, visible: false }), false);
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, running: false }), false);
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, visibleSince: 9_000 }), false, 'back from the background');
    assert.equal(isFrameStalled({ ...base, lastFrameAt: null, startedAt: 9_000 }), false, 'no frame yet, just started');
    assert.equal(isFrameStalled({ ...base, lastFrameAt: null, startedAt: 1_000 }), true, 'never drew since the start');
    assert.equal(isFrameStalled({ ...base }), false, 'nothing to measure from');
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, previousCheckAt: 10_000 - WATCHDOG_INTERVAL_MS }), true, 'an on-time check still reports');
    assert.equal(isFrameStalled({ ...base, lastFrameAt: 0, previousCheckAt: 10_000 - 5_000 }), false, 'a late check means a blocked main thread');
    // Low-power devices get the longer threshold (a GPU-side compile can hold rAF back).
    const lowPower = { ...base, now: 20_000, thresholdMs: LOW_POWER_FRAME_STALL_MS };
    assert.equal(isFrameStalled({ ...lowPower, lastFrameAt: 20_000 - FRAME_STALL_MS - 1 }), false);
    assert.equal(isFrameStalled({ ...lowPower, lastFrameAt: 20_000 - LOW_POWER_FRAME_STALL_MS - 1 }), true);
    assert.ok(LOW_POWER_FRAME_STALL_MS > FRAME_STALL_MS);
});

check('load watchdog: an idle timeout that only counts visible time without progress', () => {
    const base = { now: 100_000, visible: true };
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 100_000 - LOAD_IDLE_TIMEOUT_MS - 1 }), true);
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 100_000 - LOAD_IDLE_TIMEOUT_MS }), false);
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 0, visible: false }), false, 'a hidden tab never times out');
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 0, visibleSince: 90_000 }), false, 'the clock restarts on return');
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 99_000, visibleSince: 0 }), false, 'progress re-arms it');
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 0, previousCheckAt: 100_000 - 10 * SECOND }), false, 'a late check means a blocked main thread');
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 0, previousCheckAt: 100_000 - WATCHDOG_INTERVAL_MS }), true);
    assert.equal(isLoadStalled({ ...base }), false, 'nothing to measure from');
    assert.equal(isLoadStalled({ now: NaN, lastProgressAt: 0, visible: true }), false);

    assert.equal(isLateCheck(10_000, 10_000 - 2 * WATCHDOG_INTERVAL_MS), false);
    assert.equal(isLateCheck(10_000, 10_000 - 2 * WATCHDOG_INTERVAL_MS - 1), true);
    assert.equal(isLateCheck(10_000, null), false, 'the first check is never late');
    assert.ok(LOAD_IDLE_TIMEOUT_MS > FRAME_STALL_MS * 5, 'loading gets far more patience than a running frame loop');
    // The chunk import reports no progress until it settles: its own, longer limit.
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 100_000 - LOAD_IDLE_TIMEOUT_MS - 1, thresholdMs: IMPORT_IDLE_TIMEOUT_MS }), false);
    assert.equal(isLoadStalled({ ...base, lastProgressAt: 100_000 - IMPORT_IDLE_TIMEOUT_MS - 1, thresholdMs: IMPORT_IDLE_TIMEOUT_MS }), true);
    assert.ok(IMPORT_IDLE_TIMEOUT_MS >= 2 * LOAD_IDLE_TIMEOUT_MS);
});

check('a load that stands still: a warm-up that hangs only once the graphics work; before that a file has not come', () => {
    const game = readFileSync(join(root, 'resources/js/game/Game.js'), 'utf8');
    const phases = [...game.match(/^const PROGRESS = Object\.freeze\(\{([^}]*)\}\);/m)[1].matchAll(/(\w+): \d+/g)].map((match) => match[1]);
    const graphics = phases.slice(phases.indexOf('compile'), phases.indexOf('ready'));
    assert.deepEqual(graphics, ['compile', 'programs', 'frames'], 'Game\'s own phases, in order');
    for (const phase of phases) {
        assert.deepEqual(stalledLoad('warmup', phase), graphics.includes(phase)
            ? { reason: 'warmup_failed', detail: 'warmup_timeout' }
            : { reason: 'unknown', detail: 'load_timeout' }, phase);
    }
    for (const [stage, phase] of [['warmup', null], ['load', null], ['create', 'compile'], ['probe', undefined], [null, 'frames']]) {
        assert.equal(stalledLoad(stage, phase).detail, 'load_timeout', `${stage}, ${phase}`);
    }
    // The two answers lead apart: the rescue look by itself, or the panel with „Опитай пак“ and today's look.
    assert.equal(decideRecovery(initialRecoveryState(), { reason: stalledLoad('warmup', 'frames').reason, at: T0 }).decision.action, 'safe_retry');
    const waited = decideRecovery(initialRecoveryState(), { reason: stalledLoad('warmup', 'loads').reason, at: T0 }).decision;
    assert.deepEqual([waited.action, waited.safe], ['panel', false]);

    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    assert.match(page, /const \{ reason, detail \} = stalledLoad\(loadStage, loadBar\.value\.phase\);/);
});

check('load bar (W5.3): forward only, from 0.99 the graphics preparation; junk and no change give back the very same bar', () => {
    assert.deepEqual(LOAD_BAR_START, { scale: 0, indeterminate: false, phase: null });
    assert.ok(Object.isFrozen(LOAD_BAR_START));
    // Today's Game: byte fractions up to 0.99, then 1 at ready.
    let bar = LOAD_BAR_START;
    const seen = [];
    for (const fraction of [0.1, 0.35, 0.2, 0.6, 0.98, 0.99, 0.5, 1]) {
        bar = advanceLoadBar(bar, fraction);
        assert.ok(Object.isFrozen(bar));
        seen.push([bar.scale, bar.indeterminate, bar.phase]);
    }
    assert.deepEqual(seen, [
        [0.1, false, null], [0.35, false, null], [0.35, false, null], [0.6, false, null],
        [0.98, false, null], [0.99, true, null], [0.99, true, null], [1, true, null],
    ], 'never back; from 0.99 on no number (the page’s preparingGraphics rule)');
    assert.equal(advanceLoadBar(LOAD_BAR_START, 1.7).scale, 1);
    assert.equal(advanceLoadBar(LOAD_BAR_START, -0.3), LOAD_BAR_START, 'clamped to 0: no change');

    // Junk and no change: the same object, so a shallowRef holding the bar does not trigger.
    const half = advanceLoadBar(LOAD_BAR_START, 0.5);
    for (const junk of [undefined, null, NaN, Infinity, -Infinity, '0.7', true, [0.7], () => 0.7, 0.5, 0.2]) {
        assert.equal(advanceLoadBar(half, junk), half, String(junk));
    }
    assert.equal(advanceLoadBar(half, { phase: '', done: 1, total: 4 }), half, 'an object event behind the bar changes nothing');
    // A missing or broken bar counts as the start.
    assert.deepEqual(advanceLoadBar(undefined, 0.25), { scale: 0.25, indeterminate: false, phase: null });
    assert.equal(advanceLoadBar({ scale: NaN }, 'junk'), LOAD_BAR_START);
});

check('load bar (W5.3): the object form brings its phase and its own flag; a total that grows mid-load holds the bar', () => {
    const steps = [
        { phase: 'chunk', done: 0, total: 10, indeterminate: true },
        { phase: 'track', done: 2, total: 10, indeterminate: false },
        { phase: 'scene', done: 5, total: 10 },
        { phase: 'scene', done: 6, total: 20 },
        { done: 12, total: 20, indeterminate: false },
        { phase: 'compile', done: 18, total: 20, indeterminate: true },
        { phase: 'compile', done: 20, total: 20, indeterminate: true },
        { phase: 'ready', done: 20, total: 20, indeterminate: false },
    ];
    const bars = [];
    let bar = LOAD_BAR_START;
    for (const step of steps) {
        bar = advanceLoadBar(bar, step);
        bars.push(bar);
    }
    assert.deepEqual(bars.map(({ scale, indeterminate, phase }) => [scale, indeterminate, phase]), [
        [0, true, 'chunk'], [0.2, false, 'track'], [0.5, false, 'scene'], [0.5, false, 'scene'],
        [0.6, false, 'scene'], [0.9, true, 'compile'], [1, true, 'compile'], [1, false, 'ready'],
    ]);
    assert.equal(bars[3], bars[2], 'the total grew (6/20 < 5/10): the bar holds, the same object');
    // The flag is the event's own, at any scale; without one the bar shows a number.
    const pulsing = advanceLoadBar(bars[1], { phase: 'compile', done: 2, total: 10, indeterminate: true });
    assert.deepEqual(pulsing, { scale: 0.2, indeterminate: true, phase: 'compile' });
    assert.equal(advanceLoadBar(pulsing, { phase: 'compile', done: 3, total: 10 }).indeterminate, false);
    // A done/total pair that cannot be read leaves the scale; the phase must be a non-empty string.
    for (const counts of [{ done: 3, total: 0 }, { done: 3, total: -10 }, { done: Infinity, total: 10 }, { done: 3 }, { done: '9', total: 10 }]) {
        assert.equal(advanceLoadBar(bars[1], { ...counts, phase: 'track' }), bars[1], JSON.stringify(counts));
    }
    assert.equal(advanceLoadBar(bars[1], { phase: 7, done: 2, total: 10 }).phase, 'track');
    assert.equal(advanceLoadBar(LOAD_BAR_START, { done: 15, total: 10 }).scale, 1, 'clamped to 1');
});

check('rebuildResume (W5.4): a rebuild of a run under way resumes armed; every other case keeps today’s path', () => {
    const settings = { mode: 'race', cameraMode: 'onboard', transmission: 'manual' };
    const rebuild = run([lost(T0)]).decisions[0];
    const lighter = run([lost(T0), lost(T0 + 30 * SECOND, { blocked: false })]).decisions[1];
    const others = [
        run([{ reason: 'shader_failed', at: T0 }]).decisions[0],
        run([lost(T0), lost(T0 + 30 * SECOND)]).decisions[1],
        run([{ reason: 'frame_stall', at: T0 }]).decisions[0],
    ];
    assert.deepEqual([rebuild, lighter, ...others].map((decision) => decision.action), ['rebuild', 'rebuild', 'safe_retry', 'blocked_wait', 'panel']);
    assert.equal(lighter.safe, true);

    // The table: action × stage × left. The result resumes only once the player has left it (newLap, newRace).
    const resumable = new Set(['launch:false', 'launch:true', 'driving:false', 'driving:true', 'finished:true']);
    for (const decision of [rebuild, lighter, ...others]) {
        for (const stage of STAGES) {
            for (const left of [false, true]) {
                const result = rebuildResume(decision, { stage, ...settings, left });
                const where = `${decision.action} / ${stage} / left=${left}`;
                if (decision.action === 'rebuild' && resumable.has(`${stage}:${left}`)) {
                    // The lighter look resumes too: the settings stay, only the look changes.
                    assert.deepEqual(result, { resume: settings, autoArm: true }, where);
                    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.resume), where);
                } else {
                    assert.equal(result, null, where);
                }
            }
        }
    }
    assert.equal(rebuildResume(rebuild, { stage: 'finished', ...settings }), null, 'still on the result: the rebuild waits for the player');
    assert.equal(rebuildResume(rebuild, { stage: 'finished', ...settings, left: 'yes' }), null, 'only true counts as left');

    // Every allowed value is carried; anything else is today's pre-start, never a guess.
    for (const mode of ['solo', 'race']) {
        for (const cameraMode of ['chase', 'onboard']) {
            for (const transmission of ['auto', 'manual']) {
                assert.deepEqual(rebuildResume(rebuild, { stage: 'driving', mode, cameraMode, transmission }).resume, { mode, cameraMode, transmission });
            }
        }
    }
    for (const [key, value] of [['mode', 'drift'], ['mode', undefined], ['cameraMode', 'tv'], ['cameraMode', 'cockpit'], ['transmission', 'sequential'], ['transmission', null]]) {
        assert.equal(rebuildResume(rebuild, { stage: 'driving', ...settings, [key]: value }), null, `${key}: ${value}`);
    }
    assert.equal(rebuildResume(null, { stage: 'driving', ...settings }), null);
    assert.equal(rebuildResume(rebuild), null, 'no run, nothing to resume');
});

check('rebuildDuration (W5.4): to the armed start, from the loss or the moment the rebuild could start; rounded; bad input is null', () => {
    assert.equal(rebuildDuration({ lostAt: 1_000, armedAt: 4_480.4 }), 3_480);
    assert.equal(rebuildDuration({ lostAt: 1_000, armedAt: 4_480.5 }), 3_481);
    assert.equal(rebuildDuration({ lostAt: 1_000, resumedAt: null, armedAt: 4_480 }), 3_480, 'null: nothing held the rebuild');
    // Hidden until 61 s, then rebuilt and armed: the minute in the background is not rebuild time.
    assert.equal(rebuildDuration({ lostAt: 1_000, resumedAt: 61_000, armedAt: 64_480 }), 3_480);
    // The result read for 40 s, then left: the clock starts on leaving it.
    assert.equal(rebuildDuration({ lostAt: 5_000, resumedAt: 45_000, armedAt: 48_200 }), 3_200);
    assert.equal(rebuildDuration({ lostAt: 5_000, resumedAt: 4_000, armedAt: 8_000 }), 3_000, 'a mark before the loss changes nothing');
    // The settle delay is rebuild time.
    assert.equal(rebuildDuration({ lostAt: 0, armedAt: REBUILD_DELAY_MS }), REBUILD_DELAY_MS);
    assert.equal(rebuildDuration({ lostAt: 1_000, armedAt: 1_000 }), 0);
    for (const times of [
        {}, { lostAt: 1_000 }, { armedAt: 2_000 }, { lostAt: null, armedAt: 2_000 }, { lostAt: NaN, armedAt: 2_000 }, { lostAt: '1000', armedAt: 2_000 },
        { lostAt: 1_000, armedAt: Infinity }, { lostAt: 1_000, resumedAt: NaN, armedAt: 2_000 }, { lostAt: 1_000, resumedAt: Infinity, armedAt: 2_000 },
        { lostAt: 2_000, armedAt: 1_000 }, { lostAt: 1_000, resumedAt: 3_000, armedAt: 2_000 },
    ]) {
        assert.equal(rebuildDuration(times), null, JSON.stringify(times));
    }
    assert.equal(rebuildDuration(), null);
});

check('the policy stays a pure leaf: no timers, DOM or network', () => {
    const source = readFileSync(join(root, 'resources/js/game/recoveryPolicy.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(source, /setTimeout|setInterval|document\.|window\.|fetch\(|Date\.now|performance\.now/);
    assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]), ['./failureCopy.js']);
});

console.log(`Recovery policy: ${checks} checks passed.`);
