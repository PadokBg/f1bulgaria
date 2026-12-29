/** Presentation-only adaptation: no simulation timing or physics is changed. */
export const GOVERNOR = Object.freeze({
    downRatio: 1.22,
    upRatio: 1.04,
    outlierRatio: 4,
    outlierLimit: 3,
    outlierWindow: 1,
    minTargetMs: 1000 / 60,
    minVsyncMs: 4,
    maxVsyncMs: 1000 / 60,
    step: 0.05,
    floor: 0.65,
    clarityFloor: 0.8,
    downCooldown: 1,
    upCooldown: 3,
    featureDownDelay: 3,
    // Cadence lock (see advanceCadence): one decision per window of this many
    // presented frames; a window is "flat" when this share of its intervals
    // sits within the tolerance of its median; this many consecutive dirty
    // windows release the lock; a scale change gets this many frames to
    // settle (buffer reallocation) before its window starts counting.
    cadenceWindow: 64,
    cadenceToleranceMs: 2,
    cadenceFlatShare: 0.85,
    cadenceStrikes: 2,
    cadenceSettleFrames: 8,
    // The deepest Auto stage that changes no shader program (step 7, W1.9):
    // stage 1 (csm.js 'balanced', no motion blur, fewer particles) lands
    // mid-run. Stage 2 drops the composer and CSM, which relinks every lit
    // program: the governor only learns it, and the next Game is built at it.
    liveStage: 1,
    // Days a learnt stage and a proven lock live (createQualityMemory),
    // counted from when each was learnt. A stage is a visible cut that
    // interval data cannot prove unneeded later (at vsync a light frame and a
    // just-fitting one present alike), so it expires sooner: one learnt on
    // battery or in a heat wave does not stick. A stale lock costs at most
    // two windows (seedCadenceLock).
    stageDays: 3,
    lockDays: 7,
    // Step 7 W5.5, the phone ladder (Game's `ladder` option: the phone tier
    // outside the rescue look): the racing seconds below 30 fps at its bottom
    // that make the one lite-look offer.
    offerSeconds: 20,
});

/** A frame time above this is under 30 fps; a flat 33.3 ms cadence with its jitter is not. */
const UNDER_30_FPS_MS = 1000 / 30 + GOVERNOR.cadenceToleranceMs;

/**
 * Diagnostic builds only (EVIDENCE's w5-diag sides), set by a one-line edit
 * of this line; null in every shipped build, where the bundler drops what
 * reads it. With a value the governor holds (holdForDiagnosis), so the lab's
 * virtual clock reads one fixed state: 'rung1' … 'rung4' (levers 1…n down at
 * GOVERNOR.floor), put on the phone ladder's tier at construction by
 * forceLadder; 'h3-steps' or 'h3-jump', today's descent or H3's jump replayed
 * on a desktop at fixed frames, so a real frame interval shows what the
 * reallocations cost.
 *
 * @type {null|'rung1'|'rung2'|'rung3'|'rung4'|'h3-steps'|'h3-jump'}
 */
export const GOVERNOR_DIAG_FORCE = null;

// Shared results (no per-frame allocation); a field left out reads as false.
const UNCHANGED = Object.freeze({ scaleChanged: false, stageChanged: false });
const SCALE_CHANGED = Object.freeze({ scaleChanged: true, stageChanged: false });
const STAGE_CHANGED = Object.freeze({ scaleChanged: false, stageChanged: true });
const STAGE_DEFERRED = Object.freeze({ scaleChanged: false, stageChanged: false, stageDeferred: true });
const LEVERS_CHANGED = Object.freeze({ scaleChanged: false, stageChanged: false, leversChanged: true });
const LITE_OFFER = Object.freeze({ scaleChanged: false, stageChanged: false, offerLite: true });

/**
 * Cadence-lock bookkeeping, owned by the Game instance next to the classic
 * governor fields. A phone whose requestAnimationFrame is pinned to 30 Hz
 * (iOS Low Power Mode, WebKit thermal mitigation) or whose frame is CPU-bound
 * presents a dead-flat 33.3 ms cadence that no render scale can move; the
 * classic rules read that as permanent overload and park the picture at the
 * resolution floor for nothing. The lock notices a flat cadence that the
 * floor did not change, gives the pixels back one verified step at a time
 * and holds them until the cadence itself changes.
 *
 * Phases: idle → descent (a streak of step-downs; its first flat window is
 * remembered as the reference for a direct jump back) → probing (locked,
 * ascending one step per clean window) → held (ascent stopped; only the
 * release check runs). lockedCadenceMs > 0 ⇔ locked.
 */
export function createCadenceState() {
    return {
        frameRing: new Float32Array(GOVERNOR.cadenceWindow),
        frameRingIndex: 0,
        cadenceFrames: 0,
        cadenceWindowScale: 1,
        cadenceRacing: true,
        cadencePhase: 'idle',
        cadenceRefMs: 0,
        cadenceRefScale: 1,
        lockedCadenceMs: 0,
        cadenceStrikes: 0,
        cadenceRestoresDisabled: false,
        // A lock seedCadenceLock brought in that no clean window of this run
        // has confirmed yet: its release is no sign of throttling.
        cadenceSeeded: false,
        // W5.5: the last window judged at the floor was spread, not flat, so
        // the pixels were not what held the frame back: the ladder may move.
        ladderGate: false,
    };
}

/**
 * Step 7 W5.5's ladder and H3's warm-up jump, merged into the Game beside
 * createCadenceState (one object per Game; nothing per frame).
 *
 * `levers` is made once and written in place; Game applies it on a
 * `leversChanged` result: particleDensity and skidDensity multiply the
 * particles' and the skid marks' density, overheadShadow is whether the
 * phone's overhead occluders cast, rivalLodBias scales the rivals' LOD
 * thresholds (below 1: the coarser levels come nearer). 1 and true are
 * today's. ladderRung: 0 = nothing down, 1…4 = levers 1…n down.
 * ladderSeconds: the time towards the next rung or, on the fourth, towards
 * the offer. offerLite turns true once per Game, with the `liteOffer` option
 * only (an `offerLite` result).
 * jumpPending: H3's decision is open (seedJump, a desktop that stored no
 * jump) until the race's first whole window; jumpProven: that window proved
 * the scale, for save() to store.
 *
 * @returns {{levers: {particleDensity: number, skidDensity: number, overheadShadow: boolean, rivalLodBias: number},
 *   ladderRung: number, ladderSeconds: number, offerLite: boolean, jumpPending: boolean, jumpProven: boolean}}
 */
export function createLadderState() {
    return setLadderRung({ levers: {}, offerLite: false, jumpPending: false, jumpProven: false }, 0);
}

/**
 * Puts the ladder on `rung`, its levers written in place in the ladder's
 * order: particles, skid marks, overhead shadow, rival LOD (a lever that is
 * down halves its value), and starts the rung's time over. Game calls it
 * with 0 when the resolution is pinned (the governor stops there).
 *
 * @param {object} state Game (createLadderState's fields)
 * @param {number} rung 0…4
 * @returns {object} state
 */
export function setLadderRung(state, rung) {
    const levers = state.levers;
    state.ladderRung = rung;
    state.ladderSeconds = 0;
    levers.particleDensity = rung > 0 ? 0.5 : 1;
    levers.skidDensity = rung > 1 ? 0.5 : 1;
    levers.overheadShadow = rung < 3;
    levers.rivalLodBias = rung > 3 ? 0.5 : 1;
    return state;
}

/**
 * Applies a rung force (GOVERNOR_DIAG_FORCE) to a new Game on the ladder's
 * tier, before its first allocation; anywhere else it does nothing. Game
 * calls it only where GOVERNOR_DIAG_FORCE is set, so a shipped build holds
 * neither the call nor this function.
 *
 * @param {object} state Game (createLadderState's fields + renderScale)
 * @param {boolean} ladder The phone tier outside the rescue look
 * @param {string|null} [force]
 * @returns {boolean} Whether a rung was forced (renderScale and the levers changed)
 */
export function forceLadder(state, ladder, force = GOVERNOR_DIAG_FORCE) {
    const rung = ladder ? ['rung1', 'rung2', 'rung3', 'rung4'].indexOf(force) + 1 : 0;
    if (rung > 0) {
        setLadderRung(state, rung);
        state.renderScale = GOVERNOR.floor;
    }
    return rung > 0;
}

/**
 * The governor of a diagnostic build: it holds, but for the two H3
 * schedules on a desktop, counted in calls from „Карай“ (a forced Game seeds
 * no jump, so the demo before it never calls): 'h3-steps' takes today's four
 * steps (1.0 → 0.8), one every 60 frames from the 120th; 'h3-jump' the one
 * jump to 0.8 at the 120th.
 *
 * @returns {{scaleChanged: boolean, stageChanged: boolean}}
 */
function holdForDiagnosis(state, lowPower) {
    const force = GOVERNOR_DIAG_FORCE;
    const frame = (state.diagFrames = (state.diagFrames | 0) + 1);
    const due = force === 'h3-jump' ? frame === 120 : force === 'h3-steps' && frame >= 120 && frame <= 300 && frame % 60 === 0;
    if (!due || lowPower) {
        return UNCHANGED;
    }
    state.renderScale = force === 'h3-jump' ? 0.8 : Math.round((state.renderScale - GOVERNOR.step) * 20) / 20;
    return SCALE_CHANGED;
}

/**
 * A new run keeps what it learnt (a proven lock, a reference from a descent
 * the previous run did not finish) — a wrong reference is caught at the floor
 * and by the verification of the jump — but never decides on a window that
 * straddles the restart.
 */
export function resetCadenceForRun(state) {
    restartCadenceWindow(state);
}

/**
 * Starts a run from the lock this device proved before on the same scene
 * (createQualityMemory → seed): held at its scale, so a 30 Hz-pinned phone
 * opens sharp instead of relearning for ~10 s. A stale lock costs two
 * windows: a faster or slower cadence releases it and the classic rules take
 * over from the seeded scale. Until a clean window confirms it, its release
 * does not disable restores (cadenceSeeded): a cost the memory could not tell
 * apart (another weather, a hot phone) is not throttling to give up on.
 * Call it when the run starts, after the page's own quality patch: a DPR
 * change resets the cadence state (Game.setQuality).
 *
 * @param {object} state Game (cadence fields + renderScale)
 * @param {{ms: number, scale: number, ref: number}|null|undefined} lock
 * @returns {boolean} Whether renderScale changed (Game applies it)
 */
export function seedCadenceLock(state, lock) {
    if (!lock || state.lockedCadenceMs > 0 || state.cadenceRestoresDisabled) {
        return false;
    }
    const scale = state.renderScale;
    state.lockedCadenceMs = lock.ms;
    state.cadenceRefScale = lock.ref;
    state.cadencePhase = 'held';
    state.cadenceStrikes = 0;
    state.cadenceSeeded = true;
    state.renderScale = lock.scale;
    restartCadenceWindow(state);
    return state.renderScale !== scale;
}

/** Decisions are taken on whole windows: after a pause the window starts over. */
export function restartCadenceWindow(state) {
    state.cadenceFrames = 0;
    state.cadenceWindowScale = state.renderScale;
}

/**
 * A cadence-driven scale change reallocates the drawing buffer; the first
 * frames after it are not the new steady state and stay out of its window.
 */
function settleCadenceWindow(state) {
    state.cadenceFrames = -GOVERNOR.cadenceSettleFrames;
    state.cadenceWindowScale = state.renderScale;
}

const sorted = new Float32Array(GOVERNOR.cadenceWindow);
// Reused by every window's decision (no garbage on the frame loop).
const windowStats = { median: 0, mean: 0, flat: false };

/**
 * Median, mean and flatness of the last window. Hitches stay in the ring on
 * purpose: a window with many of them is not a stable cadence.
 *
 * @returns {{median: number, mean: number, flat: boolean}} A shared object, valid until the next call
 */
function cadenceStats(state) {
    const g = GOVERNOR;
    const count = g.cadenceWindow;
    sorted.set(state.frameRing);
    sorted.sort();
    const median = sorted[count >> 1];
    let within = 0;
    let sum = 0;
    for (let i = 0; i < count; i++) {
        sum += sorted[i];
        if (Math.abs(sorted[i] - median) <= g.cadenceToleranceMs) {
            within++;
        }
    }
    windowStats.median = median;
    windowStats.mean = sum / count;
    windowStats.flat = within / count >= g.cadenceFlatShare;
    return windowStats;
}

/**
 * One cadence decision per full window.
 *
 * Above the floor a descent only learns: its first flat, overloaded window is
 * the reference (median + the scale its frames were rendered at) for a direct
 * jump back. At the floor, once a whole window has been rendered there and it
 * is flat: the same cadence as the reference means the pixels bought nothing
 * — jump back to the reference scale; any other flat, overloaded cadence
 * (no reference because the start was noisy, a knee between the top and the
 * floor, a reset at the floor) is probed instead — lock at the floor and
 * climb one step per clean window. The floor is never terminal.
 *
 * Locked (probing or held): every window is checked against the locked
 * cadence — a slower median, a mean overloaded relative to it, a window that
 * is not flat at all, or a FASTER median each count as a strike; two in a
 * row release the lock. Only the slow kind moves the scale: while probing, a
 * clean window earns one step up and a slow one steps back and holds (a slow
 * first window after the jump drops straight back to the floor); a faster
 * window (Low Power Mode switched off, cooler phone) just releases, and the
 * classic up-rules take over from where the scale is. A release caused by a
 * clearly WORSE cadence (≥ downRatio) disables further judged descents for
 * this Game: thermal throttling is not a cap to probe — unless the lock was
 * a seed no clean window had confirmed (cadenceSeeded).
 *
 * Only racing frames move the scale; the reference may be captured on any
 * frame (the start lights or a replay on a pinned phone present the same
 * cadence, and a wrong reference is caught by the floor comparison and the
 * verification of the jump), and a faster cadence releases the lock on any
 * frame — a replay's different scene must not be read as a slower one.
 *
 * The target is read from state (vsyncMs), not passed in: this runs every
 * frame and is not inlined, and a double argument is boxed on each call
 * (16 B per frame on TurboFan, see the selftest's allocation probe).
 *
 * @returns {null|{scaleChanged: boolean, stageChanged: boolean}} Non-null when the scale changed.
 */
function advanceCadence(state, racing) {
    const g = GOVERNOR;
    if (state.cadenceFrames < g.cadenceWindow) {
        return null;
    }
    const atFloor = state.renderScale <= g.floor + 1e-8;
    const windowAtFloor = atFloor && state.cadenceWindowScale <= g.floor + 1e-8;
    const locked = state.lockedCadenceMs > 0;
    if (!locked && state.cadencePhase === 'idle' && !windowAtFloor) {
        return null;
    }
    if (!racing && !locked && windowAtFloor) {
        return null;
    }
    const stats = cadenceStats(state);
    const windowScale = state.cadenceWindowScale;
    state.cadenceFrames = 0;
    state.cadenceWindowScale = state.renderScale;
    const overloaded = stats.median > Math.max(state.vsyncMs, g.minTargetMs) * g.downRatio;

    if (!locked) {
        if (!windowAtFloor) {
            if (state.cadenceRefMs === 0 && stats.flat && overloaded) {
                state.cadenceRefMs = stats.median;
                state.cadenceRefScale = windowScale;
            }
            return null;
        }
        state.ladderGate = !stats.flat;
        if (stats.flat && stats.median <= UNDER_30_FPS_MS) {
            // A steady 30 fps takes its own time off the way to the offer: with
            // restores disabled no lock holds a phone pinned to 30 Hz, and the
            // frames it drops now and then would add up to an offer.
            state.ladderSeconds = Math.max(0, state.ladderSeconds - (g.cadenceWindow * stats.median) / 1000);
        }
        if (!stats.flat || state.cadenceRestoresDisabled) {
            return null;
        }
        if (state.cadenceRefMs > 0 && Math.abs(stats.median - state.cadenceRefMs) <= g.cadenceToleranceMs) {
            state.renderScale = state.cadenceRefScale;
        } else if (overloaded) {
            state.cadenceRefScale = g.floor;
        } else {
            return null;
        }
        state.lockedCadenceMs = stats.median;
        state.cadenceStrikes = 0;
        state.cadencePhase = 'probing';
        settleCadenceWindow(state);
        return state.renderScale > g.floor + 1e-8 ? SCALE_CHANGED : null;
    }

    const lockedMs = state.lockedCadenceMs;
    const faster = stats.median < lockedMs - g.cadenceToleranceMs;
    const worse = !faster && (stats.median > lockedMs * g.downRatio || stats.mean > lockedMs * g.downRatio);
    const slower = !faster && (stats.median > lockedMs + g.cadenceToleranceMs || worse || !stats.flat);
    if (!racing && !faster) {
        return null;
    }
    if (faster || slower) {
        state.cadenceStrikes++;
        if (state.cadenceStrikes >= g.cadenceStrikes) {
            state.cadenceRestoresDisabled = state.cadenceRestoresDisabled || (worse && !state.cadenceSeeded);
            state.cadenceSeeded = false;
            state.lockedCadenceMs = 0;
            state.cadenceStrikes = 0;
            state.cadenceRefMs = 0;
            state.cadencePhase = 'idle';
            // The device memory forgets the lock: a changed cadence is not one to seed.
            state.qualityMemoryDirty = true;
            return null;
        }
    } else {
        state.cadenceStrikes = 0;
        state.cadenceSeeded = false;
    }
    if (state.cadencePhase !== 'probing' || faster) {
        return null;
    }
    if (!slower) {
        if (state.renderScale < 1 - 1e-8) {
            state.renderScale = Math.min(1, state.renderScale + g.step);
            settleCadenceWindow(state);
            return SCALE_CHANGED;
        }
        state.cadencePhase = 'held';
        // A proven lock: the next Game on this device starts from it (seedCadenceLock).
        state.qualityMemoryDirty = true;
        return null;
    }
    const verifyingJump = state.renderScale <= state.cadenceRefScale + 1e-8;
    state.renderScale = verifyingJump ? g.floor : Math.max(g.floor, state.renderScale - g.step);
    state.cadencePhase = 'held';
    state.qualityMemoryDirty = true;
    settleCadenceWindow(state);
    return atFloor ? null : SCALE_CHANGED;
}

/**
 * Advance the existing Game governor state by a visible frame interval.
 * Auto reduces effects at the clarity floor before using the last resolution
 * reserve. Manual and mobile preserve their configured effect profiles.
 *
 * Auto's stages: up to GOVERNOR.liveStage a step is applied at once
 * (stageChanged: Game applies autoQualityStage's patch). A deeper one only
 * raises autoQualityLearned (stageDeferred), because it relinks programs: a
 * running Game never applies it, not even at a restart (a relink on a live
 * page holds the picture for seconds); the device memory builds the next Game
 * at it, behind the loading screen. Learnt and lock changes set
 * `qualityMemoryDirty` for Game to save.
 *
 * Step 7 W5.5, the phone ladder (`ladder`): at GOVERNOR.floor, still
 * overloaded after a window judged there was spread (ladderGate), one rung
 * per featureDownDelay in setLadderRung's order; back in reverse, one per
 * upCooldown, before any pixel; never while a cadence lock holds or probes
 * (leversChanged: Game applies `levers` and reports the rung). At its bottom,
 * GOVERNOR.offerSeconds of racing below 30 fps make the one offerLite, with
 * `liteOffer` only; a flat 33.3 ms never counts and takes its own time back
 * (advanceCadence).
 *
 * Step 7 H3 (`jumpPending`, a desktop): no step before one whole window, then
 * at most one jump to its estimate. A window that is not the race (the attract
 * demo, which Game feeds only while a jump is pending, or the start lights)
 * may take one too, for this Game alone; the race's first window has the last
 * word, and only what it jumps to, or holds, is stored (jumpProven).
 *
 * @param {object} state Game's renderScale/frameAvgMs/cooldown, Auto
 *   (autoQualityStage, autoQualityLearned, autoQualitySlowSeconds), cadence and ladder fields
 * @param {number} rawDt Seconds, before the simulation frame-time clamp
 * @param {{adaptive?: boolean, lowPower?: boolean, racing?: boolean, ladder?: boolean, liteOffer?: boolean}} options
 *   racing: the frame showed the player driving (not the start lights or a
 *   replay) — cadence decisions that move the scale are taken only on such
 *   frames, and only they count towards the offer. ladder: the phone tier
 *   outside the rescue look.
 * @returns {{scaleChanged: boolean, stageChanged: boolean, stageDeferred?: true, leversChanged?: true, offerLite?: true}} A shared frozen object
 */
export function advanceQualityGovernor(state, rawDt, { adaptive = false, lowPower = false, racing = true, ladder = false, liteOffer = false } = {}) {
    if (GOVERNOR_DIAG_FORCE !== null) {
        return holdForDiagnosis(state, lowPower);
    }
    // An invalid interval or return from a hidden tab is not GPU pressure.
    if (!Number.isFinite(rawDt) || rawDt <= 0 || rawDt > 0.25) {
        return UNCHANGED;
    }

    const g = GOVERNOR;
    if (!ladder && state.ladderRung > 0) {
        // Off the ladder's tier (the rescue look took over): every lever back.
        setLadderRung(state, 0);
        return LEVERS_CHANGED;
    }
    const ms = rawDt * 1000;
    // Every presented interval feeds the cadence ring, hitches included — the
    // outlier filter below protects the average, not the flatness test.
    state.frameRing[state.frameRingIndex] = ms;
    state.frameRingIndex = (state.frameRingIndex + 1) % g.cadenceWindow;
    if (racing !== state.cadenceRacing) {
        state.cadenceRacing = racing;
        restartCadenceWindow(state);
    }
    state.cadenceFrames++;

    const sample = Math.max(ms, state.prevFrameMs);
    state.prevFrameMs = ms;
    state.vsyncMs = Math.max(g.minVsyncMs, Math.min(g.maxVsyncMs, state.vsyncMs * 1.02, sample));
    const targetMs = Math.max(state.vsyncMs, g.minTargetMs);
    state.scaleCooldown = Math.max(0, state.scaleCooldown - rawDt);

    if (state.outlierTimer > 0) {
        state.outlierTimer = Math.max(0, state.outlierTimer - rawDt);
        if (state.outlierTimer === 0) state.outlierCount = 0;
    }

    if (ms > targetMs * g.outlierRatio) {
        if (state.outlierTimer === 0) state.outlierTimer = g.outlierWindow;
        state.outlierCount = Math.min(g.outlierLimit, state.outlierCount + 1);
        if (state.outlierCount < g.outlierLimit) return UNCHANGED;
        // Repeated slow frames are real pressure, including their time and
        // average. Keep the confirmation alive while the slow stream continues.
        state.outlierTimer = g.outlierWindow;
    }

    // Approximately the old 0.05 EMA at 60 Hz, with the same response time on
    // faster displays and during thermal slowdowns.
    const weight = 1 - Math.exp(-rawDt / 0.325);
    state.frameAvgMs = state.frameAvgMs === 0
        ? ms
        : state.frameAvgMs + (ms - state.frameAvgMs) * weight;

    // The stage this device needs: the applied one, or a deeper one learnt
    // this run that waits for a restart (autoQualityLearned, see liveStage).
    const learned = Math.max(state.autoQualityStage, state.autoQualityLearned || 0);
    const canReduceEffects = adaptive === true && !lowPower && learned < 2;
    const floor = canReduceEffects ? g.clarityFloor : g.floor;
    const overloaded = state.frameAvgMs > targetMs * g.downRatio;

    // H3: every step reallocates the drawing buffer and the composer targets,
    // and stalled a 1920 desktop up to 281 ms each; one jump to the scale a
    // whole window asks for replaces the walk down. The estimate treats the
    // average frame as fill (∝ scale²), aims at the middle of the band where
    // the classic rules make no further step and rounds down (a fixed cost
    // makes it land higher). It takes the smaller of the running average and
    // the window's mean: a burst of slow frames as the window closes (a link,
    // a decode after „Карай“) is not the load. A flat overload is a cadence,
    // never jumped, and a lock seeded at start wins.
    if (state.jumpPending && !lowPower) {
        if (state.cadenceFrames < g.cadenceWindow) {
            return UNCHANGED;
        }
        // Not the race (the attract demo, the start lights), which Game keeps
        // out of the cadence's decisions too: the decision stays open.
        state.jumpPending = !racing;
        const stats = cadenceStats(state);
        const windowMs = Math.min(state.frameAvgMs, stats.mean);
        const heavy = windowMs > targetMs * g.downRatio;
        if (windowMs >= targetMs * g.upRatio && !(state.lockedCadenceMs > 0 || (heavy && stats.flat))) {
            const scale = heavy && (racing || state.renderScale === 1)
                ? Math.max(floor, Math.floor((state.renderScale * Math.sqrt((targetMs * (g.upRatio + g.downRatio)) / 2 / windowMs)) / g.step) * g.step)
                : state.renderScale;
            if (racing && scale < 1) {
                // Measured in the race, or a warm-up's jump in the band where
                // the race asks for no step either: what the device remembers.
                state.jumpProven = state.qualityMemoryDirty = true;
            }
            if (scale < state.renderScale) {
                state.renderScale = scale;
                // The average settles on the new scale before the classic rules read it.
                state.scaleCooldown = g.upCooldown;
                settleCadenceWindow(state);
                return SCALE_CHANGED;
            }
        }
        if (!racing) {
            restartCadenceWindow(state);
            return UNCHANGED;
        }
    }

    if (canReduceEffects && state.renderScale <= g.clarityFloor + 1e-8 && overloaded) {
        state.autoQualitySlowSeconds += rawDt;
        if (state.autoQualitySlowSeconds >= g.featureDownDelay - 1e-8) {
            state.autoQualityLearned = learned + 1;
            state.autoQualitySlowSeconds = 0;
            state.qualityMemoryDirty = true;
            // Never relink mid-run: a stage that changes programs is only
            // remembered, and this run goes on down to the resolution floor.
            if (learned + 1 > g.liveStage) {
                return STAGE_DEFERRED;
            }
            state.autoQualityStage = learned + 1;
            // Let the lighter effects settle; do not increase resolution
            // in the same frame or immediately oscillate around the threshold.
            state.scaleCooldown = g.upCooldown;
            return STAGE_CHANGED;
        }
    } else if (canReduceEffects) {
        state.autoQualitySlowSeconds = Math.max(0, state.autoQualitySlowSeconds - rawDt * 0.5);
    } else {
        state.autoQualitySlowSeconds = 0;
    }

    const cadence = advanceCadence(state, racing);
    if (cadence !== null) return cadence;
    // While locked the cadence check owns the scale: the classic rules would
    // only walk it straight back down to the floor.
    if (state.lockedCadenceMs > 0) return UNCHANGED;

    if (ladder) {
        // One timer: towards the next rung or, at the bottom, towards the offer.
        const bottom = state.ladderRung > 3;
        if (state.renderScale > floor + 1e-8 || (!bottom && !(overloaded && state.ladderGate))) {
            state.ladderSeconds = 0;
        } else if (!bottom || (liteOffer && racing && !state.offerLite && state.frameAvgMs > UNDER_30_FPS_MS)) {
            // Towards the offer it is paused, not reset, by the start lights, replays and faster stretches.
            state.ladderSeconds += rawDt;
            if (state.ladderSeconds >= (bottom ? g.offerSeconds : g.featureDownDelay) - 1e-8) {
                if (bottom) {
                    state.offerLite = true;
                    return LITE_OFFER;
                }
                setLadderRung(state, state.ladderRung + 1);
                // As an Auto stage: let it settle before any climb back.
                state.scaleCooldown = g.upCooldown;
                return LEVERS_CHANGED;
            }
        }
    }

    if (state.scaleCooldown > 0) return UNCHANGED;

    if (overloaded && state.renderScale > floor) {
        state.renderScale = Math.max(floor, state.renderScale - g.step);
        state.scaleCooldown = g.downCooldown;
        if (state.cadencePhase === 'idle' && !state.cadenceRestoresDisabled) {
            state.cadencePhase = 'descent';
            state.cadenceRefMs = 0;
            restartCadenceWindow(state);
        } else if (state.renderScale <= g.floor + 1e-8 && (state.cadencePhase === 'idle' || state.cadenceRefMs > 0)) {
            // The judgement at the floor starts the moment it is reached: with
            // the reference in hand, or with restores disabled (idle here),
            // when it only opens the ladder's gate; a descent still hunting for
            // a reference runs on.
            restartCadenceWindow(state);
        } else if (state.cadenceFrames === 0) {
            // A window that opened on this very frame renders at the new scale.
            state.cadenceWindowScale = state.renderScale;
        }
        return SCALE_CHANGED;
    }

    if (state.frameAvgMs < targetMs * g.upRatio) {
        if (state.ladderRung > 0) {
            setLadderRung(state, state.ladderRung - 1);
            state.scaleCooldown = g.upCooldown;
            return LEVERS_CHANGED;
        }
        if (state.renderScale < 1) {
            state.renderScale = Math.min(1, state.renderScale + g.step);
            state.scaleCooldown = g.upCooldown;
            // A later arrival at the floor is judged afresh before a rung moves.
            state.ladderGate = false;
            // The climb may pass a stored jump (save() forgets one that was too low).
            state.qualityMemoryDirty ||= !lowPower;
            // Frames came back on their own: nothing left to judge.
            if (state.cadencePhase === 'descent') {
                state.cadencePhase = 'idle';
                state.cadenceRefMs = 0;
            }
            return SCALE_CHANGED;
        }
    }

    return UNCHANGED;
}

// ── Device memory (step 7, W1.9) ────────────────────────────────────────────

/**
 * localStorage: {v: version, e: {[qualityMemoryKey]: {s: stage, t: when it
 * was learnt, l: {[qualityScene]: lock}, j: {[jumpKey]: jump}}}}. A lock
 * and a jump are one kind of record, {ms, scale, ref, t}: the frame time it
 * was proven at, the scale, the cadence's reference scale, and when.
 */
const MEMORY_KEY = 'padok-game-quality';

/**
 * The version of what the memory holds, bumped by hand (step 7 H10) when a
 * change makes what it learnt wrong for the new code (W6: when the ladder's
 * costs change). Another version's memory, W1.9's build-tagged one ({b: …})
 * included, is dropped by the first save. A deploy that does not bump keeps
 * it: a forgotten bump costs at most GOVERNOR.stageDays (a stage, a jump) or
 * GOVERNOR.lockDays (a lock).
 */
export const GOVERNOR_MEMORY_VERSION = 3;

/**
 * GPU family plus a bucket of device pixels (half octaves), so the same
 * laptop learns apart on its two GPUs, or windowed and fullscreen; a rotated
 * phone does not.
 *
 * @param {string|null|undefined} gpu failureBeacon.gpuFamilyOf() of the page's WebGL probe
 * @param {number} width CSS px
 * @param {number} height CSS px
 * @param {number} dpr
 * @returns {string}
 */
export function qualityMemoryKey(gpu, width, height, dpr) {
    return `${gpu}:${Math.round(Math.log2(Math.max(1, width * height * dpr * dpr) || 1) * 2)}`;
}

/**
 * What a cadence lock was proven on. The cadence is the device's, but the
 * scale that holds it is the scene's: a lighter track's 1.0 seeded on a
 * heavier one is released as "worse", and a heavier one's 0.75 would hold a
 * lighter track below the 1.0 it affords. A race draws five more cars, rain
 * adds spray and a wet road.
 *
 * @param {{track?: {slug?: string}, race?: object|null, weather?: string}} state Game
 * @returns {string}
 */
export function qualityScene(state) {
    return `${state.track?.slug}${state.race ? '+race' : ''}${state.weather === 'wet' ? '+wet' : ''}`;
}

/**
 * What H3's jump was measured on: the track at one render tier and pixel
 * ratio. Another preset has another frame to pay for: the scale Ultra needs
 * would open Medium too low, and the run would climb back while it is driven.
 *
 * @param {{track?: {slug?: string}, renderTier?: {tier?: string}, baseDpr?: number}} state Game
 * @returns {string}
 */
const jumpKey = (state) => `${state.track?.slug}@${state.renderTier?.tier}${state.baseDpr}`;

const inRange = (value, min, max) => value >= min && value <= max;
/** Learnt `at` (ms) within the last `days`, not in the future; a missing date never is. */
const learntWithin = (at, now, days) => inRange(now - at, 0, days * 864e5);

/**
 * What the governor learnt on this device, per version
 * (GOVERNOR_MEMORY_VERSION), GPU family and pixel bucket: the Auto stage, for
 * GOVERNOR.stageDays after it was learnt (Game is constructed at it, so a
 * relinking stage compiles behind the loading screen); a proven cadence lock
 * per scene (qualityScene), for GOVERNOR.lockDays after it was proven (seed →
 * seedCadenceLock); H3's jump per track and preset (jumpKey; a race and the
 * weather are not known when the Game is built), for GOVERNOR.stageDays
 * (seedJump), forgotten once the run holds more than a step above it. A
 * later save never extends a date. Storage that is missing, full, foreign or
 * throwing (private mode, blocked site data) only means nothing is remembered.
 *
 * @param {{gpu?: string|null, width?: number, height?: number, dpr?: number,
 *   version?: number, storage?: Storage|object, now?: () => number}} [options]
 *   storage: localStorage when left out (null too); an object without
 *   getItem/setItem stands for storage that is not there
 * @returns {{key: string, stage: number, known: boolean,
 *   locks: Object<string, {ms: number, scale: number, ref: number, t: number}>,
 *   seed: (state: object) => boolean, seedJump: (state: object) => void, save: (state: object) => void}}
 *   seed(game) when a run starts (true: renderScale changed); seedJump(game)
 *   on a desktop at construction, before the first allocation, and again when
 *   the preset changes before the first start (renderScale at the stored
 *   jump, else 1 and jumpPending: a whole window measures it); save(game)
 *   when the governor set qualityMemoryDirty
 */
export function createQualityMemory({
    gpu = null,
    width = 0,
    height = 0,
    dpr = 1,
    version = GOVERNOR_MEMORY_VERSION,
    storage,
    now = Date.now,
} = {}) {
    const g = GOVERNOR;
    const key = qualityMemoryKey(gpu, width, height, dpr);
    let entries = {};
    try {
        // Reading localStorage itself throws where site data is blocked.
        storage ??= globalThis.localStorage;
        const stored = JSON.parse(storage.getItem(MEMORY_KEY));
        // Another version's memory is dropped by the first save.
        if (stored.v === version && stored.e instanceof Object) {
            entries = stored.e;
        }
    } catch {
        // Nothing stored, unreadable or no storage: start empty.
    }
    const entry = entries[key] instanceof Object ? entries[key] : {};
    const at = now();
    let stageAt = learntWithin(entry.t, at, g.stageDays) && entry.s > 0 && entry.s < 3 ? entry.t : 0;
    /** The whole records of `stored` proven within the last `days`. */
    const kept = (stored, days) => {
        const records = {};
        for (const [name, record] of Object.entries(stored instanceof Object ? stored : {})) {
            if (inRange(record?.ms, g.minVsyncMs, 250) && inRange(record.scale, g.floor, 1) && inRange(record.ref, g.floor, 1)
                && learntWithin(record.t, at, days)) {
                records[name] = record;
            }
        }
        return records;
    };
    const locks = kept(entry.l, g.lockDays);
    const jumps = kept(entry.j, g.stageDays);
    const memory = {
        key,
        stage: stageAt ? Math.floor(entry.s) : 0,
        /** Whether a run on this device has told anything: a stage, a lock or a jump that still counts. */
        known: stageAt > 0 || Object.keys(locks).length + Object.keys(jumps).length > 0,
        locks,
        seed: (state) => seedCadenceLock(state, locks[qualityScene(state)]),
        seedJump(state) {
            const jump = jumps[jumpKey(state)];
            // A forced build replays its own schedule from „Карай“ on: no
            // decision opens, or the demo would already count its frames.
            state.jumpPending = !jump && GOVERNOR_DIAG_FORCE === null;
            state.renderScale = jump?.scale ?? 1;
        },
        save(state) {
            state.qualityMemoryDirty = false;
            const stage = Math.max(state.autoQualityStage, state.autoQualityLearned || 0);
            if (stage > memory.stage) {
                memory.stage = stage;
                stageAt = now();
            }
            const scene = qualityScene(state);
            const preset = jumpKey(state);
            const ms = state.lockedCadenceMs;
            const record = { ms: ms || state.frameAvgMs, scale: state.renderScale, ref: state.cadenceRefScale, t: now() };
            if (state.jumpProven) {
                state.jumpProven = false;
                jumps[preset] = record;
            } else if (jumps[preset]?.scale < state.renderScale - 1.5 * g.step) {
                // Too low: the run holds more than a step above it (one step is
                // a device hunting across a refresh). The next Game measures again.
                delete jumps[preset];
            }
            if (!(ms > 0)) {
                // No lock (released, or a manual change): this scene's is stale.
                delete locks[scene];
            } else if (state.cadencePhase === 'held' && !state.cadenceSeeded) {
                // Proven in this run. A lock still probing keeps the last
                // proven one; an unconfirmed seed is the stored one, date included.
                locks[scene] = record;
            }
            entries[key] = { s: memory.stage, t: stageAt, l: locks, j: jumps };
            try {
                storage.setItem(MEMORY_KEY, JSON.stringify({ v: version, e: entries }));
            } catch {
                // Quota or blocked storage: this Game keeps what it learnt.
            }
        },
    };
    return memory;
}
