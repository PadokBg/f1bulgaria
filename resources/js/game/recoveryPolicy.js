/**
 * What the game does on its own after a graphics failure — and when it stops.
 *
 * Pure: every function takes the previous state and the event (with its own
 * timestamp) and returns a new state plus a decision. No timers, no DOM; the
 * page carries out the decision. The same holds for the load bar's reducer,
 * kept beside isLoadStalled so one module decides what counts as load
 * progress, and for a rebuild's resume and clock (step 7 W5.3, W5.4).
 *
 * Why these numbers (see white-screen-plan.md, Wave 3):
 * - Chrome allows one lost context per site. A second one within two minutes
 *   blocks WebGL for the site; only two minutes, or a reload the browser
 *   starts itself, lift it (gpu_data_manager_impl_private.cc). So the first
 *   loss is rebuilt at once. For a second one the page asks a probe whether
 *   the site is really blocked: blocked (or not asked) waits out the block,
 *   whatever the budget; not blocked (a hidden tab's eviction, a synthetic
 *   loss) gets one rebuild in the rescue look while the budget lasts.
 * - More than two GPU-reset clusters block WebGL for EVERY site in the
 *   browser. That is why the rescue after the block is not automatic: the
 *   player presses the button once the countdown ends, and a further loss
 *   ends the automatic chain. The game never loops.
 * - A rebuild uses a fresh canvas and the tested start path instead of
 *   three's in-place restore, which loses every offscreen render target.
 * - The per-site block is Chromium's. Safari and Firefox have no such rule,
 *   so there a second loss is an ordinary failure panel, not a countdown.
 */

import { BLOCK_WAIT_MS } from './failureCopy.js';

/** Let the driver settle before creating the next context. */
export const REBUILD_DELAY_MS = 500;

/** Automatic steps per chain of failures; the budget refills after a quiet spell. */
export const MAX_AUTOMATIC_RECOVERIES = 2;

/** A failure this long after the previous one starts a new chain. */
export const QUIET_RESET_MS = 10 * 60_000;

/** No frame for this long while running, unpaused and visible = frozen. */
export const FRAME_STALL_MS = 4_000;

/**
 * The frozen threshold on a low-power device (Game.lowPower). A PowerVR or
 * Mali driver can hold requestAnimationFrame back for several seconds on a
 * GPU-side shader compile and then carry on; the main thread stays free,
 * so the late-check rule does not see it. Ending such a run is worse than
 * waiting a little longer.
 */
export const LOW_POWER_FRAME_STALL_MS = 8_000;

/** How often the page runs the frame and load watchdog. */
export const WATCHDOG_INTERVAL_MS = 1_000;

/**
 * Loading may sit this long without progress while the page is visible
 * before the player gets a message instead of a spinner. An idle timeout,
 * not a wall clock: a slow link that keeps delivering bytes, or a tab left
 * in the background, is not a failure.
 */
export const LOAD_IDLE_TIMEOUT_MS = 45_000;

/**
 * The idle limit while the Game chunk import is still pending. A dynamic
 * import reports no progress until it settles, and the chunk (~410 KB
 * gzipped) alone needs more than 45 s below about 80 kbps; a stuck import
 * is still reported, only later.
 */
export const IMPORT_IDLE_TIMEOUT_MS = 90_000;

/** Reasons a lighter scene can fix: the rescue look drops shadows, CSM and the composer. */
const RESCUABLE = new Set(['shader_failed', 'warmup_failed', 'gl_error', 'blank_frame']);

/**
 * @typedef {object} RecoveryState
 * @property {number[]} losses   Timestamps (epoch ms) of context losses in the current chain
 * @property {number} automatic  Automatic recoveries used in the current chain
 * @property {boolean} rescued   The blocked-wait rescue has been offered in this chain
 * @property {boolean} safeRetried  The automatic rescue-look retry has been used in this chain
 * @property {number} blocked    Times this chain has hit Chrome's WebGL block
 * @property {number|null} lastFailureAt
 */

/**
 * @typedef {object} RecoveryDecision
 * @property {'rebuild'|'safe_retry'|'blocked_wait'|'panel'} action
 *   rebuild      new Game on a fresh canvas after delayMs, at the same look
 *                (the rescue look when `safe`: a repeat loss the probe cleared)
 *   safe_retry   new Game in the rescue look, now
 *   blocked_wait webgl_blocked panel; its button (rescue look) unlocks at waitUntil
 *   panel        failure panel; nothing automatic
 * @property {'none'|'reload_offered'|'safe_retry'|'rebuilt'|'blocked_wait'|'gave_up'} recovery  For telemetry
 * @property {number} delayMs
 * @property {boolean} waitForVisible  Start the delay only once the page is visible again
 * @property {number|null} waitUntil   Epoch ms (blocked_wait and webgl_blocked panels)
 * @property {boolean} safe            Whether the next start uses the rescue look (the page
 *                                     switches it on for this page load when true)
 * @property {boolean} repeatedBlock   The block is back after a wait: the copy adds a
 *                                     browser restart (Chrome's all-sites block needs one)
 */

/** @returns {RecoveryState} */
export function initialRecoveryState() {
    return { losses: [], automatic: 0, rescued: false, safeRetried: false, blocked: 0, lastFailureAt: null };
}

/**
 * Whether a context loss at `at` follows another one within Chrome's block
 * window: the case in which the page probes before deciding (the `blocked`
 * input of decideRecovery).
 *
 * @param {RecoveryState|null|undefined} state
 * @param {number} at Epoch ms
 * @returns {boolean}
 */
export function isRepeatLoss(state, at) {
    const now = Number.isFinite(at) ? at : 0;
    const previous = normalise(state);
    if (previous.lastFailureAt === null || now - previous.lastFailureAt > QUIET_RESET_MS) {
        return false;
    }

    return recentLosses(previous, now).length > 0;
}

/**
 * @param {RecoveryState|null|undefined} state
 * @param {{reason: string, at: number, visible?: boolean, safeGraphics?: boolean, chromium?: boolean, blocked?: boolean|null}} event
 *        at in epoch ms (Date.now()), the same clock as the panel's countdown;
 *        chromium: browserHints.chromium — false only when we know the browser
 *        has no per-site block (Safari, Firefox, anything on iOS);
 *        blocked: a probe's answer after a repeat loss (isRepeatLoss) —
 *        undefined/null means "not asked" and keeps the cautious block path
 * @returns {{state: RecoveryState, decision: RecoveryDecision}}
 */
export function decideRecovery(state, { reason, at, visible = true, safeGraphics = false, chromium = true, blocked = null }) {
    const now = Number.isFinite(at) ? at : 0;
    const previous = normalise(state);
    const quiet = previous.lastFailureAt === null || now - previous.lastFailureAt > QUIET_RESET_MS;
    const chain = quiet ? initialRecoveryState() : previous;
    const safe = safeGraphics === true;

    if (reason === 'context_lost') {
        return decideContextLoss(chain, now, visible !== false, safe, chromium !== false, blocked === true || blocked === false ? blocked : null);
    }

    const next = { ...chain, losses: [...chain.losses], lastFailureAt: now };

    if (RESCUABLE.has(reason)) {
        if (!safe && !chain.safeRetried && chain.automatic < MAX_AUTOMATIC_RECOVERIES) {
            next.safeRetried = true;
            next.automatic += 1;

            return { state: next, decision: decision('safe_retry', 'safe_retry', { safe: true }) };
        }

        return { state: next, decision: decision('panel', chain.automatic > 0 ? 'gave_up' : 'none', { safe }) };
    }

    if (reason === 'webgl_blocked') {
        // The block runs from the most recent loss we saw — unless that one is
        // already two minutes old and the probe still says blocked (Chrome's
        // all-sites block, or a loss we never saw): then from now, so the
        // countdown never shows 0:00 on a button that cannot help yet.
        const lastLoss = chain.losses.length > 0 ? Math.max(...chain.losses) : null;
        const since = lastLoss !== null && lastLoss <= now && lastLoss + BLOCK_WAIT_MS > now ? lastLoss : now;
        next.blocked = chain.blocked + 1;

        return {
            state: next,
            decision: decision('panel', 'blocked_wait', { waitUntil: since + BLOCK_WAIT_MS, safe: true, repeatedBlock: chain.blocked > 0 }),
        };
    }

    if (reason === 'chunk_load_failed') {
        return { state: next, decision: decision('panel', 'reload_offered', { safe }) };
    }

    return { state: next, decision: decision('panel', chain.automatic > 0 ? 'gave_up' : 'none', { safe }) };
}

/**
 * Whether this watchdog check itself ran late (more than two intervals after
 * the previous one): the main thread was blocked — a long synchronous shader
 * compile, a frozen background tab — so nothing measured across the gap
 * means anything. The page restarts its clocks from such a check.
 *
 * @param {number} now
 * @param {number|null|undefined} previousCheckAt
 * @param {number} [checkIntervalMs]
 * @returns {boolean}
 */
export function isLateCheck(now, previousCheckAt, checkIntervalMs = WATCHDOG_INTERVAL_MS) {
    return Number.isFinite(now) && Number.isFinite(previousCheckAt) && now - previousCheckAt > 2 * checkIntervalMs;
}

/**
 * Whether the frame loop has silently stopped. The clock starts at the
 * latest of the last frame, the run start and the moment the page became
 * visible, so a tab coming back from the background is not "frozen".
 *
 * A check that itself ran late (previousCheckAt more than two intervals
 * ago) means the whole main thread was blocked — a long shader compile, not
 * a dead loop — so that check never reports a stall.
 *
 * @param {{now: number, lastFrameAt?: number|null, startedAt?: number|null, visibleSince?: number|null,
 *          previousCheckAt?: number|null, checkIntervalMs?: number,
 *          running: boolean, paused: boolean, visible: boolean, thresholdMs?: number}} input
 *        all times on one clock (performance.now() is fine here)
 * @returns {boolean}
 */
export function isFrameStalled({
    now, lastFrameAt = null, startedAt = null, visibleSince = null, previousCheckAt = null, checkIntervalMs = WATCHDOG_INTERVAL_MS,
    running, paused, visible, thresholdMs = FRAME_STALL_MS,
}) {
    if (running !== true || paused === true || visible !== true || !Number.isFinite(now)) {
        return false;
    }
    if (isLateCheck(now, previousCheckAt, checkIntervalMs)) {
        return false;
    }

    return idleLongerThan(now, [lastFrameAt, startedAt, visibleSince], thresholdMs);
}

/**
 * Whether loading has stalled: no progress for LOAD_IDLE_TIMEOUT_MS while
 * the page was visible. The clock starts at the latest of the last progress
 * (the attempt start counts as one) and the moment the page became visible,
 * so time in the background never counts; a late check never reports.
 *
 * @param {{now: number, lastProgressAt?: number|null, visibleSince?: number|null,
 *          previousCheckAt?: number|null, checkIntervalMs?: number, visible: boolean, thresholdMs?: number}} input
 *        all times on one clock (performance.now())
 * @returns {boolean}
 */
export function isLoadStalled({
    now, lastProgressAt = null, visibleSince = null, previousCheckAt = null, checkIntervalMs = WATCHDOG_INTERVAL_MS,
    visible, thresholdMs = LOAD_IDLE_TIMEOUT_MS,
}) {
    if (visible !== true || !Number.isFinite(now) || isLateCheck(now, previousCheckAt, checkIntervalMs)) {
        return false;
    }

    return idleLongerThan(now, [lastProgressAt, visibleSince], thresholdMs);
}

/** The phases of the load bar in which the graphics work; before them the game waits for its files. */
const GRAPHICS_PHASES = Object.freeze(['compile', 'programs', 'frames']);

/**
 * What a stalled load is called. Silence in a graphics phase is a warm-up
 * that hangs, and the rescue look may help it. Before that a file has not
 * come: the player reads „Провери връзката“ and keeps his look.
 *
 * @param {string|null|undefined} stage The page's load stage
 * @param {string|null|undefined} phase The load bar's phase
 * @returns {{reason: string, detail: string}}
 */
export function stalledLoad(stage, phase) {
    return stage === 'warmup' && GRAPHICS_PHASES.includes(phase)
        ? { reason: 'warmup_failed', detail: 'warmup_timeout' }
        : { reason: 'unknown', detail: 'load_timeout' };
}

/** The page's load bar before the first progress event (step 7 W5.3). */
export const LOAD_BAR_START = Object.freeze({ scale: 0, indeterminate: false, phase: null });

/**
 * The load bar after one of Game's onProgress events: a fraction (0..1), or
 * `{phase, done, total, indeterminate}` with done and total counted over the
 * whole construction. The bar only moves forward, so a total that grows
 * mid-load holds it. A fraction of 0.99 or more is the graphics preparation
 * (the page's rule before W5.3), shown without a number; in the object form
 * the event's own flag says so.
 *
 * @param {{scale: number, indeterminate: boolean, phase: string|null}} bar LOAD_BAR_START or an earlier result
 * @param {number|{phase?: string, done?: number, total?: number, indeterminate?: boolean}} event
 * @returns {{scale: number, indeterminate: boolean, phase: string|null}} Frozen; `bar` itself when nothing
 *          changes, junk included, so a shallowRef holding the bar does not trigger
 */
export function advanceLoadBar(bar, event) {
    const current = Number.isFinite(bar?.scale) ? bar : LOAD_BAR_START;
    let { scale, indeterminate, phase } = current;
    if (Number.isFinite(event)) {
        scale = Math.max(scale, Math.min(1, Math.max(0, event)));
        indeterminate = scale >= 0.99;
    } else if (event && typeof event === 'object' && !Array.isArray(event)) {
        if (Number.isFinite(event.done) && Number.isFinite(event.total) && event.total > 0) {
            scale = Math.max(scale, Math.min(1, Math.max(0, event.done / event.total)));
        }
        indeterminate = event.indeterminate === true;
        phase = typeof event.phase === 'string' && event.phase !== '' ? event.phase : phase;
    }

    return scale === current.scale && indeterminate === current.indeterminate && phase === current.phase
        ? current
        : Object.freeze({ scale, indeterminate, phase });
}

/**
 * Whether an automatic rebuild picks the run up where the loss left it
 * (step 7 W5.4): the new Game gets `{resume, autoArm: true}` and the 3-2-1
 * arms after `ready`, without the pre-start. Only for a run under way: the
 * launch, driving, or the result once the player has left it (a new lap or
 * a new race, which skip the pre-start anyway). A load stage, the pre-start,
 * any other action and any unknown value give null: today's path (the
 * pre-start or the panel), never a guess. The lighter look (`decision.safe`)
 * resumes too; only the look changes.
 *
 * @param {{action?: string}|null|undefined} decision decideRecovery()'s decision
 * @param {{stage?: string, mode?: string, cameraMode?: string, transmission?: string, left?: boolean}} [run]
 *        stage: the page's runtime stage at the loss; left: the player has left the result
 * @returns {{resume: {mode: 'solo'|'race', cameraMode: 'chase'|'onboard', transmission: 'auto'|'manual'}, autoArm: true}|null}
 *          Frozen, the inner object too
 */
export function rebuildResume(decision, { stage, mode, cameraMode, transmission, left = false } = {}) {
    const underWay = stage === 'launch' || stage === 'driving' || (stage === 'finished' && left === true);
    if (decision?.action !== 'rebuild' || !underWay || !['solo', 'race'].includes(mode)
        || !['chase', 'onboard'].includes(cameraMode) || !['auto', 'manual'].includes(transmission)) {
        return null;
    }

    return Object.freeze({ resume: Object.freeze({ mode, cameraMode, transmission }), autoArm: true });
}

/**
 * A rebuild's duration, the beacon's rebuild_ms (step 7 W5.4): from the loss,
 * or from the moment the rebuild could start when something held it (a
 * hidden page until it is visible again, the result until the player leaves
 * it), to the armed start. Hidden time and time on the result are not
 * rebuild time; the settle delay (REBUILD_DELAY_MS) is. All three on one
 * clock (performance.now()); the beacon clamps to the server's bound.
 *
 * @param {{lostAt: number, resumedAt?: number|null, armedAt: number}} times
 *        resumedAt: absent or null when nothing held the rebuild
 * @returns {number|null} Whole ms; null when a time is missing or not finite, or the start was armed before the clock started
 */
export function rebuildDuration({ lostAt, resumedAt = lostAt, armedAt } = {}) {
    const from = resumedAt ?? lostAt;
    const elapsed = armedAt - Math.max(lostAt, from);

    return [lostAt, from, armedAt].every(Number.isFinite) && elapsed >= 0 ? Math.round(elapsed) : null;
}

// ── Internals ────────────────────────────────────────────────────────────

function idleLongerThan(now, marks, thresholdMs) {
    const since = Math.max(...marks.filter((value) => Number.isFinite(value)), -Infinity);

    return Number.isFinite(since) && now - since > thresholdMs;
}

function recentLosses(chain, now) {
    return chain.losses.filter((time) => now - time < BLOCK_WAIT_MS && now >= time);
}

function decideContextLoss(chain, now, visible, safe, chromium, blocked) {
    const repeat = recentLosses(chain, now).length > 0;
    const next = { ...chain, losses: [...chain.losses, now].slice(-8), lastFailureAt: now };

    // Decided before the budget: once Chrome blocks the site a new context
    // fails at once, so neither a rebuild nor an enabled retry button can
    // help; only the wait can. The panel counts down from THIS loss, the one
    // that triggered the block. The wait is automatic once per chain (and
    // within the budget); after that it is the same panel with no step spent.
    if (repeat && chromium && blocked !== false) {
        const automatic = !chain.rescued && chain.automatic < MAX_AUTOMATIC_RECOVERIES;
        next.automatic += automatic ? 1 : 0;
        next.rescued = true;
        next.blocked = chain.blocked + 1;

        return {
            state: next,
            decision: decision(automatic ? 'blocked_wait' : 'panel', 'blocked_wait', {
                waitUntil: now + BLOCK_WAIT_MS, safe: true, repeatedBlock: chain.blocked > 0,
            }),
        };
    }

    if (chain.automatic >= MAX_AUTOMATIC_RECOVERIES) {
        return { state: next, decision: decision('panel', 'gave_up', { safe }) };
    }

    if (!repeat) {
        next.automatic += 1;

        return {
            state: next,
            decision: decision('rebuild', 'rebuilt', { delayMs: REBUILD_DELAY_MS, waitForVisible: !visible, safe }),
        };
    }

    if (!chromium) {
        // No per-site block outside Chromium: a second quick loss is simply a
        // device that keeps failing. The context_lost panel offers the lighter look.
        return { state: next, decision: decision('panel', 'gave_up', { safe }) };
    }

    // Chromium, and the probe says the site is not blocked: the losses were
    // not GPU resets Chrome holds against us (a background tab's eviction, a
    // synthetic loss). One more rebuild, in the lighter look.
    next.automatic += 1;

    return {
        state: next,
        decision: decision('rebuild', 'rebuilt', { delayMs: REBUILD_DELAY_MS, waitForVisible: !visible, safe: true }),
    };
}

function decision(action, recovery, { delayMs = 0, waitForVisible = false, waitUntil = null, safe = false, repeatedBlock = false } = {}) {
    return { action, recovery, delayMs, waitForVisible, waitUntil, safe, repeatedBlock };
}

function normalise(state) {
    if (!state || typeof state !== 'object') {
        return initialRecoveryState();
    }

    return {
        losses: Array.isArray(state.losses) ? state.losses.filter((time) => Number.isFinite(time)) : [],
        automatic: Number.isInteger(state.automatic) && state.automatic > 0 ? state.automatic : 0,
        rescued: state.rescued === true,
        safeRetried: state.safeRetried === true,
        blocked: Number.isInteger(state.blocked) && state.blocked > 0 ? state.blocked : 0,
        lastFailureAt: Number.isFinite(state.lastFailureAt) ? state.lastFailureAt : null,
    };
}
