/**
 * Track flags for the living cockpit (wheel spec J; plan v2 X22): which
 * marshal posts wave yellow, and whether the wheel's yellow and blue lens
 * rows are lit.
 *
 * - Player yellow: while the player's car is being recovered, at the post
 *   Game has always picked (the one nearest sim.safeState.index, either way
 *   round the lap, the first in the list on a tie). After the release it
 *   lingers until the car is POST_LINGER_M past that post, at most
 *   PLAYER_LINGER_S; a post already behind the respawn point clears at once.
 * - Bot yellow (race): a bot that is being recovered, or has been on gravel
 *   or grass for BOT_OFF_DEBOUNCE_S (asphalt run-off is not an incident),
 *   0..YELLOW_LOOKAHEAD_M ahead of the player round the lap. It stays until
 *   the player is ZONE_PASSED_M past it, or ZONE_LINGER_S after it ends. Its
 *   post is the nearest one at or before it within POST_RANGE_M.
 * - Blue (race): a car more than half a lap ahead in race distance (lapping
 *   the player) and physically behind within max(BLUE_MIN_M, BLUE_ON_S ×
 *   its speed); it clears beyond max(BLUE_OFF_MIN_M, BLUE_OFF_S × speed) or
 *   once it is more than BLUE_PASSED_M past, never before BLUE_MIN_ON_S
 *   after its onset. Not for finished or recovering cars, and nothing after
 *   the player's own flag. The ghost race rival is not a race entry, so it
 *   never shows.
 * - attackBehind: Game's 30 Hz gap to the car behind ≤ ATTACK_GAP_S (the
 *   radio's RADIO_ATTACK_GAP).
 *
 * Presentation only: sim, race and entry fields are read, never written, and
 * the posts' pivots and panels are Game's to move (this module reads only
 * `post.index`). Pure (no three.js, no DOM), about a microsecond a frame,
 * allocation-free: per-car state in typed arrays indexed like race.entries.
 */

/** Tuning (spec J; the zone lengths and timings are estimates). */
export const FLAG_TUNING = Object.freeze({
    YELLOW_LOOKAHEAD_M: 350,
    /** Hysteresis: a live incident's zone drops once it is this far ahead again. */
    YELLOW_RELEASE_M: 400,
    BOT_OFF_DEBOUNCE_S: 0.4,
    ZONE_PASSED_M: 20,
    ZONE_LINGER_S: 1.5,
    POST_RANGE_M: 400,
    POST_LINGER_M: 100,
    PLAYER_LINGER_S: 6,
    BLUE_MIN_M: 40,
    BLUE_ON_S: 1.0,
    BLUE_OFF_S: 1.5,
    BLUE_OFF_MIN_M: 60,
    /**
     * Blue clears as passed only once the lapper is this far ahead (about a
     * car length): alongside, the two reference points swap order with every
     * nudge and line change, and a clear at 0 m would blink the lens.
     */
    BLUE_PASSED_M: 6,
    /**
     * Blue stays on at least this long after its onset (distance clears wait;
     * finished, recovering and the flag do not). Bounds the onset rate to
     * 1 / BLUE_MIN_ON_S whatever the geometry: well under 3 Hz (spec J).
     */
    BLUE_MIN_ON_S: 1.0,
    /** The lapping car must be more than this many laps ahead in race distance. */
    BLUE_LAPPING_LAPS: 0.5,
    /** Owner switch (spec J): true = blue for any car closing from behind, lapping or not. */
    BLUE_FOR_ANY_CLOSING: false,
    ATTACK_GAP_S: 0.6,
    MAX_POSTS: 3,
});

const MAX_ENTRIES = 16;

// Player zone states.
const PLAYER_OFF = 0;
const PLAYER_RECOVERING = 1;
const PLAYER_LINGER = 2;

// Scalar slots.
const CLOCK = 0;
const PLAYER_STATE = 1;
const PLAYER_POST = 2;
const PLAYER_RELEASE = 3; // clock at the release
const PLAYER_REF = 4; // the linger's reference point, progress 0..1
const YELLOW_PREV = 5;
const BLUE_PREV = 6;
const RACE_CLOCK = 7;
const SLOTS = 8;

const isFiniteNumber = (value) => typeof value === 'number' && value === value && value !== Infinity && value !== -Infinity;

/**
 * @typedef {object} FlagContext  One reused object Game fills each #step frame.
 * @property {object} sim  the player's simulation
 * @property {object|null} race  race.js race, or null solo
 * @property {number|null} attackGap  seconds to the car behind (Game #radioTelemetry), null = none
 */

/**
 * The legacy player-recovery post, verbatim from Game.js before the living
 * cockpit: nearest by track index either way round, the first on a tie.
 *
 * @param {Int32Array} postIndex  each post's track index
 * @param {number} count  track.count
 * @param {number} target  sim.safeState.index
 * @returns {number} index into the post list, or -1
 */
export function nearestPost(postIndex, count, target) {
    let best = -1;
    let bestDistance = Infinity;
    for (let p = 0; p < postIndex.length; p++) {
        const forward = (((postIndex[p] - target) % count) + count) % count;
        const distance = Math.min(forward, count - forward);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = p;
        }
    }
    return best;
}

/**
 * @param {{count: number, length: number}} track
 * @param {Array<{index: number}>} marshalPosts  decor.js posts (only `index` is read)
 */
export function createFlagZones(track, marshalPosts) {
    const count = track.count;
    const length = track.length;
    const perIndex = length / count;
    const posts = Array.isArray(marshalPosts) ? marshalPosts : [];
    const postIndex = new Int32Array(posts.length);
    for (let p = 0; p < posts.length; p++) {
        postIndex[p] = posts[p].index;
    }

    const s = new Float64Array(SLOTS);
    // Per race entry (race.entries order).
    const offTime = new Float64Array(MAX_ENTRIES);
    const zoneOn = new Uint8Array(MAX_ENTRIES);
    const zoneEnd = new Float64Array(MAX_ENTRIES); // NaN while the incident runs
    const zonePos = new Float64Array(MAX_ENTRIES); // progress 0..1
    const blueOn = new Uint8Array(MAX_ENTRIES);
    const blueSince = new Float64Array(MAX_ENTRIES); // clock at the blue onset
    const nextPosts = new Int32Array(FLAG_TUNING.MAX_POSTS);
    let raceRef = null;

    /** Signed metres from progress `b` to `a` round the lap, in (-length/2, length/2]. */
    function signedMeters(a, b) {
        let delta = a - b;
        if (delta <= -0.5) delta += 1;
        else if (delta > 0.5) delta -= 1;
        return delta * length;
    }

    /** Where the car physically is: a recovered car sits at its respawn point, not where it went off. */
    function progressOf(sim) {
        const hint = sim.trackIndexHint;
        if (sim.recovering === true && typeof hint === 'number') {
            return hint / count;
        }
        return sim.lastProgress;
    }

    /** The nearest post at or before `progress` within POST_RANGE_M, or -1. */
    function postAtOrBefore(progress) {
        const at = progress * length;
        let best = -1;
        let bestBack = Infinity;
        for (let p = 0; p < postIndex.length; p++) {
            // Both are in [0, length): one wrap is enough (no fmod).
            let back = at - postIndex[p] * perIndex;
            if (back < 0) back += length;
            if (back <= FLAG_TUNING.POST_RANGE_M && back < bestBack) {
                bestBack = back;
                best = p;
            }
        }
        return best;
    }

    function clearEntries() {
        offTime.fill(0);
        zoneOn.fill(0);
        zoneEnd.fill(NaN);
        zonePos.fill(0);
        blueOn.fill(0);
        blueSince.fill(0);
    }

    const zones = {
        /** 1 while any yellow zone applies to the player. */
        yellow: 0,
        /** 1 while a lapping car is close behind. */
        blue: 0,
        /** Grows each time yellow or blue comes on (the wheel's blink and card). */
        onset: 0,
        /** 1 while the car behind is within ATTACK_GAP_S (race). */
        attackBehind: 0,
        /** The waving posts (indices into marshalPosts), postCount of them. */
        posts: new Int32Array(FLAG_TUNING.MAX_POSTS),
        postCount: 0,
        /**
         * Grows each time the set changes (reset() included). Game keeps the
         * set it lit and, on a new serial, stows the posts no longer named.
         */
        postSerial: 0,
        /** The player's recovery post (index into marshalPosts) while its zone runs, else -1. */
        playerPost: -1,

        /**
         * One frame, after the fixed steps (Game #step). Replay and the grid
         * do not step it: the flags hold, and Game shows them off in replay.
         *
         * @param {number} dt
         * @param {FlagContext} ctx
         */
        step(dt, ctx) {
            const frameDt = dt > 0 && dt < 1 ? dt : 0;
            const clock = s[CLOCK] + frameDt;
            s[CLOCK] = clock;
            const sim = ctx.sim;
            const race = ctx.race !== null && typeof ctx.race === 'object' ? ctx.race : null;
            if (race !== raceRef || (race !== null && race.clock < s[RACE_CLOCK])) {
                // A new race, or the same one regridded: no zone carries over.
                raceRef = race;
                clearEntries();
            }
            s[RACE_CLOCK] = race !== null ? race.clock : NaN;
            const me = progressOf(sim);

            // ── The player's own recovery ────────────────────────────────
            let state = s[PLAYER_STATE];
            if (sim.recovering === true) {
                if (state !== PLAYER_RECOVERING) {
                    state = PLAYER_RECOVERING;
                    s[PLAYER_POST] = postIndex.length > 0 ? nearestPost(postIndex, count, sim.safeState.index) : -1;
                }
            } else if (state === PLAYER_RECOVERING) {
                // Released at the respawn point.
                const post = s[PLAYER_POST];
                const ref = post >= 0 ? postIndex[post] / count : me;
                if (post >= 0 && signedMeters(me, ref) > 0) {
                    state = PLAYER_OFF; // the post is behind the respawn point
                } else {
                    state = PLAYER_LINGER;
                    s[PLAYER_RELEASE] = clock;
                    s[PLAYER_REF] = ref;
                }
            }
            if (state === PLAYER_LINGER
                && (signedMeters(me, s[PLAYER_REF]) >= FLAG_TUNING.POST_LINGER_M
                    || clock - s[PLAYER_RELEASE] >= FLAG_TUNING.PLAYER_LINGER_S)) {
                state = PLAYER_OFF;
            }
            s[PLAYER_STATE] = state;
            if (state === PLAYER_OFF) {
                s[PLAYER_POST] = -1;
            }
            let yellow = state !== PLAYER_OFF;
            let blue = false;
            let postCount = 0;
            const playerPost = s[PLAYER_POST];
            if (playerPost >= 0) {
                nextPosts[postCount++] = playerPost;
            }

            // ── The field ────────────────────────────────────────────────
            if (race !== null) {
                const entries = race.entries;
                const player = race.playerLaps;
                const flagged = race.result !== null;
                const covered = player.laps + player.lastProgress;
                const n = entries.length < MAX_ENTRIES ? entries.length : MAX_ENTRIES;
                for (let k = 0; k < n; k++) {
                    const entry = entries[k];
                    const other = entry.sim;
                    if (entry === player || other === sim) {
                        continue;
                    }
                    const where = progressOf(other);
                    const surface = other.offSurface;

                    // Yellow: an incident ahead.
                    offTime[k] = surface === 'gravel' || surface === 'grass' ? offTime[k] + frameDt : 0;
                    const incident = other.recovering === true || offTime[k] >= FLAG_TUNING.BOT_OFF_DEBOUNCE_S - 1e-9;
                    if (incident) {
                        const ahead = signedMeters(where, me);
                        if (zoneOn[k] === 1) {
                            if (ahead > FLAG_TUNING.YELLOW_RELEASE_M) {
                                zoneOn[k] = 0;
                            } else {
                                zonePos[k] = where;
                                zoneEnd[k] = NaN;
                            }
                        } else if (ahead >= 0 && ahead <= FLAG_TUNING.YELLOW_LOOKAHEAD_M) {
                            zoneOn[k] = 1;
                            zonePos[k] = where;
                            zoneEnd[k] = NaN;
                        }
                    } else if (zoneOn[k] === 1 && zoneEnd[k] !== zoneEnd[k]) {
                        zoneEnd[k] = clock;
                    }
                    if (zoneOn[k] === 1) {
                        const ended = zoneEnd[k];
                        if (signedMeters(me, zonePos[k]) >= FLAG_TUNING.ZONE_PASSED_M
                            || (ended === ended && clock - ended >= FLAG_TUNING.ZONE_LINGER_S)) {
                            zoneOn[k] = 0;
                        } else {
                            yellow = true;
                            const post = postAtOrBefore(zonePos[k]);
                            let known = post < 0;
                            for (let q = 0; q < postCount && !known; q++) {
                                known = nextPosts[q] === post;
                            }
                            if (!known && postCount < FLAG_TUNING.MAX_POSTS) {
                                nextPosts[postCount++] = post;
                            }
                        }
                    }

                    // Blue: a lapping car close behind.
                    if (flagged || entry.finishTick !== null || other.recovering === true) {
                        blueOn[k] = 0;
                        continue;
                    }
                    const lead = entry.laps + entry.lastProgress - covered;
                    if (!(lead > FLAG_TUNING.BLUE_LAPPING_LAPS || FLAG_TUNING.BLUE_FOR_ANY_CLOSING)) {
                        blueOn[k] = 0;
                        continue;
                    }
                    const behind = -signedMeters(where, me);
                    const speed = other.state.vForward > 0 ? other.state.vForward : 0;
                    if (blueOn[k] === 1) {
                        // Hysteresis both ways: on within the on distance and strictly
                        // behind, off only clearly past or beyond the off distance,
                        // and never inside the minimum on-time.
                        if (clock - blueSince[k] >= FLAG_TUNING.BLUE_MIN_ON_S - 1e-9) {
                            const off = FLAG_TUNING.BLUE_OFF_S * speed;
                            if (behind < -FLAG_TUNING.BLUE_PASSED_M
                                || behind > (off > FLAG_TUNING.BLUE_OFF_MIN_M ? off : FLAG_TUNING.BLUE_OFF_MIN_M)) {
                                blueOn[k] = 0;
                            }
                        }
                    } else if (behind > 0) {
                        const on = FLAG_TUNING.BLUE_ON_S * speed;
                        if (behind <= (on > FLAG_TUNING.BLUE_MIN_M ? on : FLAG_TUNING.BLUE_MIN_M)) {
                            blueOn[k] = 1;
                            blueSince[k] = clock;
                        }
                    }
                    if (blueOn[k] === 1) {
                        blue = true;
                    }
                }
            }

            // ── Outputs ──────────────────────────────────────────────────
            let changed = postCount !== zones.postCount;
            for (let q = 0; q < postCount && !changed; q++) {
                changed = nextPosts[q] !== zones.posts[q];
            }
            if (changed) {
                for (let q = 0; q < FLAG_TUNING.MAX_POSTS; q++) {
                    zones.posts[q] = q < postCount ? nextPosts[q] : -1;
                }
                zones.postCount = postCount;
                zones.postSerial++;
            }
            zones.playerPost = playerPost;

            const yellowOn = yellow ? 1 : 0;
            const blueNow = blue ? 1 : 0;
            if ((yellowOn === 1 && s[YELLOW_PREV] === 0) || (blueNow === 1 && s[BLUE_PREV] === 0)) {
                zones.onset++;
            }
            s[YELLOW_PREV] = yellowOn;
            s[BLUE_PREV] = blueNow;
            zones.yellow = yellowOn;
            zones.blue = blueNow;

            const gap = ctx.attackGap;
            zones.attackBehind = race !== null && race.result === null && isFiniteNumber(gap) && gap >= 0
                && gap <= FLAG_TUNING.ATTACK_GAP_S ? 1 : 0;
        },

        /**
         * True when `post` (an index into marshalPosts) is in the current set.
         *
         * @param {number} post
         * @returns {boolean}
         */
        hasPost(post) {
            for (let q = 0; q < zones.postCount; q++) {
                if (zones.posts[q] === post) {
                    return true;
                }
            }
            return false;
        },

        /**
         * Everything off (Game reset, #resetPlayerRace). An emptied post set
         * gets a new postSerial, so Game stows what it lit; onset never goes
         * back.
         */
        reset() {
            s[PLAYER_STATE] = PLAYER_OFF;
            s[PLAYER_POST] = -1;
            s[PLAYER_RELEASE] = NaN;
            s[PLAYER_REF] = 0;
            s[YELLOW_PREV] = 0;
            s[BLUE_PREV] = 0;
            s[RACE_CLOCK] = NaN;
            raceRef = null;
            clearEntries();
            if (zones.postCount > 0) {
                zones.posts.fill(-1);
                zones.postCount = 0;
                zones.postSerial++;
            }
            zones.playerPost = -1;
            zones.yellow = 0;
            zones.blue = 0;
            zones.attackBehind = 0;
        },
    };

    zones.posts.fill(-1);
    s[PLAYER_POST] = -1;
    s[PLAYER_RELEASE] = NaN;
    s[RACE_CLOCK] = NaN;
    clearEntries();

    return zones;
}
