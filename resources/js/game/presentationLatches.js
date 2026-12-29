/**
 * The Game-side presentation latches of the living cockpit (plan v2 §4.9
 * FEED; wheel spec F0.2 Game side, A, E/F, G, H, K): they turn sim, race and
 * drivetrain edges into the fixed-shape cockpitEvents record the cockpit
 * reads (cockpitEvents.js). Game calls them from #step, #launchFrame and
 * #replayFrame whatever the camera, so a camera switch never changes what
 * an edge was (spec vetting item 6).
 *
 * Presentation only: every sim, race and entry field is read, never written
 * (anti-cheat replays sim.js and race.js on the server). Pure: no three.js,
 * no DOM. Allocation-free per call: scalars live in one Float64Array, the
 * only references kept are each race entry's `sim.lastSectors` (compared by
 * identity to see a finished lap) and the race object itself; `sim.sectorTicks`
 * is read by index and never kept (sim.js replaces it every lap).
 *
 * Event seq numbers only ever grow, reset() included: a reader keeps the
 * last seq it saw, so a seq that went back to a seen value would hide an
 * event. Game bumps `events.generation` itself on a race reset and on
 * replay start and stop (plan §6 rows 12, 32).
 */

import { LAP_STATE, LAUNCH_PHASE, OT_KIND } from './cockpitEvents.js';
import { timingStateCode } from './format.js';
import { FIXED_DT } from './physics.js';

/**
 * Tuning of the latches (wheel spec A, E, F, H).
 *
 * - `shiftMinSpeed`: a gear change counts only above this |speed| (m/s), the
 *   shift sound's old guard.
 * - `fullLoadThrottle`: at or above this throttle a shift is a full-load one
 *   (load 1), otherwise a part-load one (`partLoad`).
 * - `redeployGap`: seconds the overtake deploy must have been off before a
 *   new deploy in the same lap counts as a BOOST (D1).
 * - `radioLinger`: seconds the RADIO level stays up after the voice ends.
 * - `boostFromRedeploy`: owner switch (spec F). false = the BOOST cap exists
 *   and is never pressed: re-deploys write no event.
 */
export const LATCH_TUNING = Object.freeze({
    shiftMinSpeed: 2,
    fullLoadThrottle: 0.8,
    partLoad: 0.35,
    redeployGap: 0.6,
    radioLinger: 0.3,
    boostFromRedeploy: true,
});

/** Race entries the sector and lap scans look at (race.js runs 1 + RACE_OPPONENTS). */
const MAX_ENTRIES = 16;

// Scalar slots (one Float64Array; NaN = none).
const SNAP = 0; // 1 after onSnap() until the next shiftLatched/sectorPoll
const MY_PREV_BEST = 1; // the player's race best lap before the tick, ticks
const OT_PHASE = 2; // 0 nothing since the line, 1 armed, 2 OT deployed
const OT_ARM_PENDING = 3; // otArmed() seen, applied at the next otPoll
const OT_PREV_ACTIVE = 4;
const OT_INACTIVE_SINCE = 5;
const SEEN_T0 = 6; // sim.sectorTicks[0] at the last poll, -1 = null
const SEEN_T1 = 7;
const SOLO_LAPS = 8;
const RADIO_ON = 9; // last time the radio was on
const REF_RECORD_LAP = 10;
const REF_RECORD_S = 11; // .. 13
const REF_PERSONAL_LAP = 14;
const REF_PERSONAL_S = 15; // .. 17
const SESSION_LAP = 18; // valid laps of this Game, exact ms (the HUD's sessionBest.lap)
const SESSION_S = 19; // .. 21, every split, exact ms (the HUD's sessionBest.sectors)
const RACE_BEST_S = 22; // .. 24, the race's running per-sector minimum, exact ms
const MY_BEST_S = 25; // .. 27, the player's own race sectors, exact ms
const RACE_CLOCK = 28; // race.clock at the last scan (a regrid rewinds it)
const SLOTS = 29;

const isFiniteNumber = (value) => typeof value === 'number' && value === value && value !== Infinity && value !== -Infinity;

/** A number, or NaN when missing (null, undefined, NaN, ±Infinity). */
const orNaN = (value) => (isFiniteNumber(value) ? value : NaN);

/** min() where NaN means "none". */
const minOf = (a, b) => (a !== a ? b : b !== b ? a : a < b ? a : b);

/**
 * Ticks to exact ms (unrounded). Colours and deltas compare exact times, as
 * the HUD does (Index.vue works from ticks × FIXED_DT), so the wheel and the
 * HUD chip agree even at a tick-exact tie with a rounded record; the events
 * carry the time rounded as sim.js rounds it.
 */
const exactMs = (ticks) => ticks * FIXED_DT * 1000;

/** A time sim.js rounded to ms, back to exact ms (ticks are 8.3 ms apart, so the tick is unambiguous). */
const exactFromRounded = (ms) => exactMs(Math.round(ms / (FIXED_DT * 1000)));

/**
 * @typedef {object} TimingReferences  Index.vue's references (WL G): ms or null
 * @property {number|null} recordLapMs
 * @property {Array<number|null>} recordSectorsMs
 * @property {number|null} personalLapMs
 * @property {Array<number|null>} personalSectorsMs
 */

/**
 * The latches over one cockpitEvents record (cockpitEvents.js
 * createCockpitEvents), which Game shares with the cockpit telemetry.
 *
 * @param {import('./cockpitEvents.js').CockpitEvents} events
 */
export function createPresentationFeed(events) {
    const s = new Float64Array(SLOTS);
    // Each entry's sim.lastSectors as last seen (identity only: sim.js
    // replaces the array when a lap finishes).
    const seenSectors = new Array(MAX_ENTRIES).fill(null);
    let seenRace = null;

    // The split baseline follows the sim, not the latches: a reset that
    // leaves the lap running (Game.start) must not replay its S1.
    s[SEEN_T0] = -1;
    s[SEEN_T1] = -1;
    clearState(true);

    function clearState(clearSession) {
        s[SNAP] = 0;
        s[MY_PREV_BEST] = NaN;
        s[OT_PHASE] = 0;
        s[OT_ARM_PENDING] = 0;
        s[OT_PREV_ACTIVE] = 0;
        s[OT_INACTIVE_SINCE] = NaN;
        s[SOLO_LAPS] = 0;
        s[RADIO_ON] = NaN;
        s[RACE_CLOCK] = NaN;
        for (let i = 0; i < 3; i++) {
            s[RACE_BEST_S + i] = NaN;
            s[MY_BEST_S + i] = NaN;
        }
        if (clearSession) {
            s[SESSION_LAP] = NaN;
            for (let i = 0; i < 3; i++) {
                s[SESSION_S + i] = NaN;
            }
            s[REF_RECORD_LAP] = NaN;
            s[REF_PERSONAL_LAP] = NaN;
            for (let i = 0; i < 3; i++) {
                s[REF_RECORD_S + i] = NaN;
                s[REF_PERSONAL_S + i] = NaN;
            }
        }
        seenRace = null;
        for (let k = 0; k < MAX_ENTRIES; k++) {
            seenSectors[k] = null;
        }
    }

    /** Copies Index.vue's references (null/non-numbers = none). */
    function readRefs(refs) {
        if (refs === null || typeof refs !== 'object') {
            return;
        }
        s[REF_RECORD_LAP] = orNaN(refs.recordLapMs);
        s[REF_PERSONAL_LAP] = orNaN(refs.personalLapMs);
        const record = refs.recordSectorsMs;
        const personal = refs.personalSectorsMs;
        for (let i = 0; i < 3; i++) {
            s[REF_RECORD_S + i] = record !== null && typeof record === 'object' ? orNaN(record[i]) : NaN;
            s[REF_PERSONAL_S + i] = personal !== null && typeof personal === 'object' ? orNaN(personal[i]) : NaN;
        }
    }

    /**
     * Folds every entry's newly finished lap into the race's per-sector
     * minimum (spec vetting item 5: the latest lap alone is not enough). The
     * first scan of a race, or of a regridded one, only takes the baseline:
     * the player's sim keeps its records across a regrid (race.js gridRace),
     * so its lastSectors may be a solo lap from before this race.
     */
    function scanRace(race, skipPlayer) {
        const entries = race.entries;
        const clock = race.clock;
        if (race !== seenRace || clock < s[RACE_CLOCK]) {
            seenRace = race;
            for (let k = 0; k < MAX_ENTRIES; k++) {
                seenSectors[k] = k < entries.length ? entries[k].sim.lastSectors : null;
            }
            for (let i = 0; i < 3; i++) {
                s[RACE_BEST_S + i] = NaN;
                s[MY_BEST_S + i] = NaN;
            }
            s[RACE_CLOCK] = clock;
            return;
        }
        s[RACE_CLOCK] = clock;
        const player = race.playerLaps;
        const count = entries.length < MAX_ENTRIES ? entries.length : MAX_ENTRIES;
        for (let k = 0; k < count; k++) {
            const entry = entries[k];
            if (skipPlayer && entry === player) {
                continue;
            }
            const sectors = entry.sim.lastSectors;
            if (sectors === seenSectors[k]) {
                continue;
            }
            seenSectors[k] = sectors;
            foldLap(sectors, entry === player);
        }
    }

    function foldLap(sectors, mine) {
        if (sectors === null || typeof sectors !== 'object') {
            return;
        }
        for (let i = 0; i < 3; i++) {
            const ticks = sectors[i];
            if (!isFiniteNumber(ticks)) {
                continue;
            }
            const exact = exactMs(ticks);
            s[RACE_BEST_S + i] = minOf(s[RACE_BEST_S + i], exact);
            if (mine) {
                s[MY_BEST_S + i] = minOf(s[MY_BEST_S + i], exact);
            }
        }
    }

    /** Marks the player's current lastSectors as seen (its values are folded by the caller). */
    function markPlayerSeen(race) {
        if (race !== seenRace) {
            return;
        }
        const entries = race.entries;
        const count = entries.length < MAX_ENTRIES ? entries.length : MAX_ENTRIES;
        for (let k = 0; k < count; k++) {
            if (entries[k] === race.playerLaps) {
                const sectors = entries[k].sim.lastSectors;
                seenSectors[k] = sectors;
                foldLap(sectors, true);
                return;
            }
        }
    }

    /**
     * One sector time → the sector event, then folded into the bests.
     *
     * `tickMs` is exactMs(sector ticks): the race's bests are folded from
     * lastSectors ticks the same way, so race ties compare like with like.
     * `hudMs` is the same time in the HUD's own arithmetic (Index.vue
     * liveDurations: splitDurations over fillSplits, × 1000). For S2 that is
     * (t1·dt − t0·dt)·1000, which can sit one ULP off exactMs(t1 − t0); solo
     * colours, the solo delta and the session fold use it, so the wheel and
     * the HUD chip agree even at a tick-exact tie with a whole-ms reference.
     *
     * Race: purple at or under the race's fastest (this split included, as
     * the lap rule), else green at or under the player's own race best
     * (none yet = green), else yellow. Solo: the HUD's rule (format.js
     * timingState) against the record and min(personal, this session).
     * The delta is against the personal best, else the record (or the race's
     * fastest), else NaN: the display then shows the absolute time.
     */
    function sectorEvent(now, index, tickMs, hudMs, race) {
        let state;
        let delta;
        if (race !== null) {
            const raceBefore = s[RACE_BEST_S + index];
            const mineBefore = s[MY_BEST_S + index];
            s[RACE_BEST_S + index] = minOf(raceBefore, tickMs);
            s[MY_BEST_S + index] = minOf(mineBefore, tickMs);
            if (raceBefore !== raceBefore || tickMs <= raceBefore) {
                state = LAP_STATE.PURPLE;
            } else {
                state = mineBefore !== mineBefore || tickMs <= mineBefore ? LAP_STATE.GREEN : LAP_STATE.YELLOW;
            }
            delta = mineBefore === mineBefore ? tickMs - mineBefore : raceBefore === raceBefore ? tickMs - raceBefore : NaN;
        } else {
            const record = s[REF_RECORD_S + index];
            const personal = minOf(s[REF_PERSONAL_S + index], s[SESSION_S + index]);
            state = timingStateCode(hudMs, record, personal);
            delta = personal === personal ? hudMs - personal : record === record ? hudMs - record : NaN;
        }
        // The HUD folds every split into its session bests (Index.vue recordSessionSector).
        s[SESSION_S + index] = minOf(s[SESSION_S + index], hudMs);

        const sector = events.sector;
        sector.seq++;
        sector.time = now;
        sector.index = index;
        // sim.js rounds the tick time (its sectorsMs), never the HUD's float.
        sector.ms = Math.round(tickMs);
        sector.deltaMs = delta;
        sector.state = state;
    }

    function writeOt(now, kind) {
        const ot = events.ot;
        ot.seq++;
        ot.time = now;
        ot.kind = kind;
    }

    const feed = {
        events,

        /**
         * The guarded shift latch (wheel spec A; plan X4): one decision
         * drives the fingers, the paddles, shiftKick, carLife and the shift
         * sound. Call it every frame right after updateDrivetrain, `dir` 0
         * included (it consumes the onSnap mark). Replay: `teleport` is the
         * director's cutSerial change and both recovery flags are false.
         *
         * @param {number} now          Game effectTime
         * @param {number} dir          drivetrain.shifted: +1, -1 or 0
         * @param {number} gear         drivetrain.gear after the update
         * @param {number} gearBefore   drivetrain.gear before this frame's update
         * @param {number} speed        forward speed, m/s (sign ignored)
         * @param {number} throttle     pedal 0..1
         * @param {boolean} wasRecovering  sim.recovering before this frame's fixed steps
         * @param {boolean} recovering     sim.recovering now
         * @param {boolean} teleport    this frame snapped (sim.snapRender) or the replay cut
         * @returns {boolean} true when this frame's shift is real (events.shift written)
         */
        shiftLatched(now, dir, gear, gearBefore, speed, throttle, wasRecovering, recovering, teleport) {
            const snapped = s[SNAP] === 1;
            s[SNAP] = 0;
            if (dir !== 1 && dir !== -1) {
                return false;
            }
            // A teleport re-samples the speed: the box catches up, nobody shifted.
            if (teleport === true || snapped) {
                return false;
            }
            // The recovery release sets the speed in one tick (sim.js #completeRecovery).
            if (wasRecovering === true && recovering !== true) {
                return false;
            }
            const jump = gear - gearBefore;
            if (jump >= 2 || jump <= -2) {
                return false;
            }
            if (!(speed > LATCH_TUNING.shiftMinSpeed || speed < -LATCH_TUNING.shiftMinSpeed)) {
                return false;
            }
            const shift = events.shift;
            shift.seq++;
            shift.time = now;
            shift.dir = dir;
            shift.fromGear = gear - dir;
            shift.load = throttle >= LATCH_TUNING.fullLoadThrottle ? 1 : LATCH_TUNING.partLoad;
            return true;
        },

        /** The frame snapped (Game's `if (sim.snapRender)` block): its shift is no shift. */
        onSnap() {
            s[SNAP] = 1;
        },

        /**
         * Before each stepRace: the player's race best as it was, because
         * race.js noteLap folds the finishing lap in inside the tick (spec
         * vetting item 4). Read-only.
         *
         * @param {{playerLaps: {bestLapTicks: number|null}}} race
         */
        beforeRaceStep(race) {
            s[MY_PREV_BEST] = race !== null && typeof race === 'object' ? orNaN(race.playerLaps.bestLapTicks) : NaN;
        },

        /**
         * A timed lap finished ('finished' from sim.tick, or a race's
         * step.playerEvent). Writes the S3 sector (it lands with the lap) and
         * then the lap card.
         *
         * @param {number} now
         * @param {{lapMs: number|null, lapTicks: number, valid: boolean, sectorsMs: Array<number|null>}} event
         * @param {object|null} race  race.js race, or null solo
         * @param {TimingReferences|null} refs
         */
        lapFinished(now, event, race, refs) {
            readRefs(refs);
            const inRace = race !== null && typeof race === 'object';
            const valid = event.valid === true;
            const lapMs = orNaN(event.lapMs);
            const lapExact = isFiniteNumber(event.lapTicks) ? exactMs(event.lapTicks) : lapMs;
            const sectorsMs = event.sectorsMs;
            const hasSectors = sectorsMs !== null && typeof sectorsMs === 'object';

            if (inRace) {
                // Other cars' laps first, so this lap's S3 and the lap meet them.
                scanRace(race, true);
            }
            const s3 = hasSectors ? orNaN(sectorsMs[2]) : NaN;
            if (s3 === s3) {
                // The HUD colours S3 from lastSectors ticks × dt × 1000 (Index.vue values.sectors): the tick time.
                const s3Exact = exactFromRounded(s3);
                sectorEvent(now, 2, s3Exact, s3Exact, inRace ? race : null);
            }
            if (hasSectors) {
                // S1 and S2 already folded live in the HUD's arithmetic; the HUD
                // folds the lap's tick times again at the line (a minimum), so do the same.
                for (let i = 0; i < 2; i++) {
                    const ms = orNaN(sectorsMs[i]);
                    if (ms === ms) {
                        s[SESSION_S + i] = minOf(s[SESSION_S + i], exactFromRounded(ms));
                    }
                }
            }
            if (inRace) {
                markPlayerSeen(race);
            }

            let state;
            if (!valid) {
                state = LAP_STATE.INVALID;
            } else if (inRace) {
                // Purple: at or under the fastest race lap after the tick,
                // this lap included. Green or yellow: against the best
                // before the tick, never the one this lap just set.
                const ticks = event.lapTicks;
                const entries = race.entries;
                let fastest = Infinity;
                for (let k = 0; k < entries.length; k++) {
                    const best = entries[k].bestLapTicks;
                    if (isFiniteNumber(best) && best < fastest) {
                        fastest = best;
                    }
                }
                const before = s[MY_PREV_BEST];
                if (ticks <= fastest) {
                    state = LAP_STATE.PURPLE;
                } else {
                    state = before !== before || ticks <= before ? LAP_STATE.GREEN : LAP_STATE.YELLOW;
                }
            } else {
                state = timingStateCode(lapExact, s[REF_RECORD_LAP], minOf(s[REF_PERSONAL_LAP], s[SESSION_LAP]));
            }
            if (valid && lapExact === lapExact) {
                s[SESSION_LAP] = minOf(s[SESSION_LAP], lapExact);
            }

            let lapNo;
            if (inRace) {
                // race.js counts the crossings; the first is the grid start.
                lapNo = race.playerLaps.laps - 1;
            } else {
                s[SOLO_LAPS] += 1;
                lapNo = s[SOLO_LAPS];
            }

            const lap = events.lap;
            lap.seq++;
            lap.time = now;
            lap.ms = lapMs === lapMs ? lapMs : -1;
            lap.valid = valid ? 1 : 0;
            lap.untimed = 0;
            lap.lapNo = lapNo;
            lap.state = state;
            lap.s1 = hasSectors && isFiniteNumber(sectorsMs[0]) ? sectorsMs[0] : -1;
            lap.s2 = hasSectors && isFiniteNumber(sectorsMs[1]) ? sectorsMs[1] : -1;
            lap.s3 = s3 === s3 ? s3 : -1;
        },

        /**
         * The race's untimed first lap ended (Game's outLapReported block):
         * the card shows the race's lap label.
         *
         * @param {number} now
         * @param {number} lapNo  the lap now starting (race.playerLaps.laps)
         * @param {number} [total]  the race distance (the label is Game's; kept for the call's symmetry)
         */
        outLap(now, lapNo, total) {
            void total;
            const lap = events.lap;
            lap.seq++;
            lap.time = now;
            lap.ms = -1;
            lap.valid = 1;
            lap.untimed = 1;
            lap.lapNo = isFiniteNumber(lapNo) ? lapNo : 0;
            lap.state = LAP_STATE.NONE;
            lap.s1 = -1;
            lap.s2 = -1;
            lap.s3 = -1;
        },

        /**
         * Once per #step frame, after the fixed steps: a live split when
         * sim.sectorTicks[0] or [1] turns from null to a number while the lap
         * is flying (S1 = t0, S2 = t1 − t0; S3 comes with the lap). In a race
         * it also folds the laps other cars finished into the race's sector
         * minimum.
         *
         * @param {number} now
         * @param {object} sim   the player's simulation
         * @param {TimingReferences|null} refs
         * @param {object|null} race
         */
        sectorPoll(now, sim, refs, race) {
            // A snap mark nobody consumed last frame is stale now.
            s[SNAP] = 0;
            readRefs(refs);
            const inRace = race !== null && typeof race === 'object';
            if (inRace) {
                scanRace(race, false);
            }
            const ticks = sim.sectorTicks;
            const raw0 = ticks[0];
            const raw1 = ticks[1];
            const t0 = isFiniteNumber(raw0) ? raw0 : -1;
            const t1 = isFiniteNumber(raw1) ? raw1 : -1;
            if (sim.phase === 'flying') {
                if (t0 >= 0 && s[SEEN_T0] < 0) {
                    // S1: the HUD's (t0·dt − 0)·1000 is exactMs(t0) bit for bit.
                    const s1 = exactMs(t0);
                    sectorEvent(now, 0, s1, s1, inRace ? race : null);
                }
                if (t1 >= 0 && s[SEEN_T1] < 0 && t0 >= 0) {
                    // S2: the HUD subtracts the two cumulative splits in seconds (fillSplits), then × 1000.
                    sectorEvent(now, 1, exactMs(t1 - t0), (t1 * FIXED_DT - t0 * FIXED_DT) * 1000, inRace ? race : null);
                }
            }
            s[SEEN_T0] = t0;
            s[SEEN_T1] = t1;
        },

        /**
         * The overtake energy was granted at the line (race.events
         * {type: 'overtake', entry: me}, Game #radioEvent).
         *
         * @param {number} now
         */
        otArmed(now) {
            s[OT_ARM_PENDING] = 1;
            writeOt(now, OT_KIND.ARMED);
        },

        /**
         * Once per #step frame, after the fixed steps (race only; solo passes
         * false). The first deploy after arming, before the next line, is OT;
         * a later deploy in the same lap after ≥ redeployGap off is BOOST (D1).
         * A deploy that flickers at top speed (the autopilot's throttle at
         * the limit) stays one deploy.
         *
         * @param {number} now
         * @param {boolean} overtakeActive  race.playerLaps.overtakeActive
         * @param {boolean} lineCrossed     the player's lap counter changed during this frame's steps
         */
        otPoll(now, overtakeActive, lineCrossed) {
            const active = overtakeActive === true;
            let fresh = false;
            if (lineCrossed === true) {
                // Unused energy burns at the line (race.js updateOvertake).
                s[OT_PHASE] = 0;
            }
            if (s[OT_ARM_PENDING] === 1) {
                s[OT_ARM_PENDING] = 0;
                s[OT_PHASE] = 1;
                fresh = lineCrossed === true;
            }
            const was = s[OT_PREV_ACTIVE] === 1;
            // A deploy running across the line on fresh energy is a new deploy.
            if (active && (!was || fresh)) {
                if (s[OT_PHASE] < 2) {
                    s[OT_PHASE] = 2;
                    writeOt(now, OT_KIND.OT);
                } else if (LATCH_TUNING.boostFromRedeploy && now - s[OT_INACTIVE_SINCE] >= LATCH_TUNING.redeployGap) {
                    writeOt(now, OT_KIND.BOOST);
                }
            }
            if (!active && was) {
                s[OT_INACTIVE_SINCE] = now;
            }
            s[OT_PREV_ACTIVE] = active ? 1 : 0;
        },

        /**
         * The start procedure (spec K): 1 armed (#armLaunch), 2 the bite
         * point set (launch.prevLit reaching 3, about 1.7 s later), 3 lights
         * out. A reset nulls Game's launch, so only 3 means a real start.
         *
         * @param {number} now
         * @param {number} phase  LAUNCH_PHASE
         */
        launchPhase(now, phase) {
            if (phase !== LAUNCH_PHASE.ARMED && phase !== LAUNCH_PHASE.BITE && phase !== LAUNCH_PHASE.GO) {
                return;
            }
            const launch = events.launch;
            launch.seq++;
            launch.time = now;
            launch.phase = phase;
        },

        /**
         * The RADIO level (spec H): 1 while the team radio speaks or its text
         * fallback's window runs, and radioLinger after; a level, not an edge.
         *
         * @param {boolean} speaking   radioVoice.speaking()
         * @param {number} now
         * @param {number} radioUntil  Game's text-fallback end (effectTime), -1 = none
         * @returns {0|1}
         */
        radioLevel(speaking, now, radioUntil) {
            if (speaking === true || (isFiniteNumber(radioUntil) && radioUntil >= 0 && now < radioUntil)) {
                s[RADIO_ON] = now;
            }
            const since = now - s[RADIO_ON];
            return since >= 0 && since < LATCH_TUNING.radioLinger ? 1 : 0;
        },

        /**
         * Index.vue's references (records and personal bests, ms). Solo
         * colours use them with this Game's own session bests folded in, the
         * way the HUD folds its sessionBest, so the wheel agrees with the HUD
         * between a lap and the page's next push.
         *
         * @param {TimingReferences|null} refs
         */
        setTimingReferences(refs) {
            readRefs(refs);
        },

        /**
         * A race reset or restart (Game #resetPlayerRace, reset): clears the
         * latches and the race's bests, never a seq. `keepRecords` false also
         * drops this Game's session bests and the references (Game
         * reset(false)).
         *
         * @param {boolean} [keepRecords]
         */
        reset(keepRecords = true) {
            clearState(keepRecords === false);
        },
    };

    return feed;
}

/**
 * The HUD's live splits (WL G; plan §6 row 26): cumulative seconds from the
 * lap's start to the end of sectors 1 and 2 while the lap is flying, null
 * past the current sector; the third is always null (it comes with the lap).
 * Fills and returns `out` (a reused 3-array); read-only on `sim`.
 *
 * @param {{phase: string, sectorTicks: Array<number|null>}} sim
 * @param {Array<number|null>} out
 * @returns {Array<number|null>}
 */
export function fillSplits(sim, out) {
    const flying = sim.phase === 'flying';
    const ticks = sim.sectorTicks;
    const t0 = flying ? ticks[0] : null;
    const t1 = flying ? ticks[1] : null;
    out[0] = isFiniteNumber(t0) ? t0 * FIXED_DT : null;
    out[1] = isFiniteNumber(t0) && isFiniteNumber(t1) ? t1 * FIXED_DT : null;
    out[2] = null;
    return out;
}
