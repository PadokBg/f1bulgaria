/**
 * Runs (solo laps and races) that wait in this browser for the server.
 *
 * A guest's valid run waits here until he signs in: `/game/lap` is behind
 * `auth`, and without this the time was lost on the way to /login. A signed-in
 * player's run waits here when it did not reach the server. The game sends
 * what waits when it opens, and when the player is back in the lobby.
 *
 * A place for every thing a board ranks: the laps of a track, the races of a
 * track at one level and length. A place keeps its owner's best run, and a
 * slower one never takes it: only the best counts on the board. No other place
 * makes room for a new run, because the page has promised each of them. A lap
 * is some 30 KB, a race up to 100 KB, the usual quota 5 MB; when it is full,
 * the new run is not kept and the page does not promise it.
 *
 * In localStorage, because it has to outlive the way through /login. Every
 * access is guarded: a private window and a full quota throw, and the game
 * must not fall over that.
 */

const PREFIX = 'padok.pending_run/';

/** The one place of the releases before 30.12.2026: a guest's last run. */
const OLD_KEY = 'padok.pending_game_run';

/** From the drive itself. An older run is not sent: the track or the simulation may have changed. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** What the server takes at most (StoreGameLapRequest). */
const MAX_TRACE_CHARS = 620000;

/** race.js RACE_PENALTY_MS (old-player-selftest compares them): that module belongs to the lazy Game chunk. */
const RACE_PENALTY_MS = 5000;

/**
 * @typedef {object} PendingRun
 * @property {'lap'|'race'} kind
 * @property {string} track
 * @property {number} sim_version
 * @property {object} payload What /game/lap or /game/race takes
 * @property {number|null} user_id The player who drove it; null: a guest
 * @property {number} saved_at
 */

/** The time the board ranks a run by. */
export const pendingRunMs = ({ kind, payload }) => (kind === 'race'
    ? payload.race_ms + payload.penalties * RACE_PENALTY_MS
    : payload.lap_ms);

const placeOf = ({ user_id: owner, kind, track, payload }) => PREFIX
    + [owner ?? 'guest', kind, track, ...(kind === 'race' ? [payload.level, payload.laps] : [])].join('/');

const parse = (stored) => {
    try {
        return JSON.parse(stored);
    } catch {
        return null;
    }
};

/**
 * Can the server still take it? A run of another simulation or of other race
 * rules is refused there anyway (ValidateGameLapJob), so it goes here, before
 * the page raises a false hope.
 */
const isFit = (run, { simVersion, raceVersion }) => Number.isFinite(run?.saved_at)
    && Date.now() - run.saved_at <= MAX_AGE_MS
    && run.sim_version === simVersion
    && typeof run.track === 'string'
    && typeof run.payload?.trace === 'string'
    && (run.kind === 'lap' || (run.kind === 'race' && run.payload.race_version === raceVersion));

/** Puts a run in its place, unless a better one waits there. Returns the one that waits now. */
const put = (storage, run, versions) => {
    const place = placeOf(run);
    const waiting = parse(storage.getItem(place));
    if (isFit(waiting, versions) && pendingRunMs(waiting) <= pendingRunMs(run)) {
        return waiting;
    }
    storage.setItem(place, JSON.stringify(run));

    return run;
};

/**
 * Leaves a run here, to be sent later.
 *
 * @param {{kind: 'lap'|'race', track: string, sim_version: number, payload: object}} run
 * @param {number|null} [userId] The signed-in player who drove it; null: a guest
 * @returns {number|null} The time that waits in the run's place now: its own,
 *          or a better one that was there already. null: nothing is kept
 */
export function stashPendingRun(run, userId = null) {
    if (!run?.kind || !run.track || typeof run.payload?.trace !== 'string' || run.payload.trace.length > MAX_TRACE_CHARS) {
        return null;
    }

    try {
        return pendingRunMs(put(
            window.localStorage,
            { ...run, user_id: userId, saved_at: Date.now() },
            { simVersion: run.sim_version, raceVersion: run.payload.race_version },
        ));
    } catch {
        return null;
    }
}

/**
 * The runs that wait, the newest first; the damaged, the old and the stale
 * ones are thrown away. A guest's runs belong to whoever signs in on this
 * device, and from then on to nobody else. A player's own are never another's.
 *
 * @param {object} viewer
 * @param {number|null} viewer.userId null: nobody is signed in, and all that waits is listed
 * @param {number} viewer.simVersion
 * @param {number} viewer.raceVersion
 * @returns {PendingRun[]}
 */
export function pendingRuns({ userId, ...versions }) {
    const waiting = new Map();

    try {
        const storage = window.localStorage;
        const old = parse(storage.getItem(OLD_KEY));
        storage.removeItem(OLD_KEY);
        if (isFit(old, versions)) {
            put(storage, { ...old, user_id: null }, versions);
        }

        const places = Array.from({ length: storage.length }, (_, index) => storage.key(index))
            .filter((place) => place.startsWith(PREFIX));

        for (const place of places) {
            const run = parse(storage.getItem(place));
            if (!isFit(run, versions)) {
                storage.removeItem(place);
            } else if (userId === null || run.user_id === userId) {
                waiting.set(place, run);
            } else if (run.user_id === null) {
                try {
                    const own = put(storage, { ...run, user_id: userId }, versions);
                    storage.removeItem(place);
                    waiting.set(placeOf(own), own);
                } catch {
                    // No room for both for a moment: it goes out from the guest's place.
                    waiting.set(place, run);
                }
            }
        }
    } catch {
        // Blocked storage: nothing waits there.
    }

    return [...waiting.values()].sort((a, b) => b.saved_at - a.saved_at);
}

/** Empties a run's place, unless a better run took it while this one was on its way. */
function forget(run) {
    try {
        const place = placeOf(run);
        if (parse(window.localStorage.getItem(place))?.payload?.trace === run.payload.trace) {
            window.localStorage.removeItem(place);
        }
    } catch {
        // It stays, and goes out once more: the board counts the best one.
    }
}

/**
 * Did the server say no for good? Only its own check of the run (422) and a
 * blocked account (403) are a verdict, and the same run would get it again. A
 * lost connection, an ended session (401, 419), a full bucket (429) or a
 * restart of the server says nothing about the run: it waits here, up to
 * MAX_AGE_MS.
 *
 * @param {{response?: {status?: number}}|undefined} error what axios threw
 * @returns {boolean}
 */
export function refusedForGood(error) {
    return [403, 422].includes(error?.response?.status);
}

/** The session is over (401, and 419 from a browser that sends no origin): only signing in again helps. */
export function needsSignIn(error) {
    return [401, 419].includes(error?.response?.status);
}

/**
 * Sends waiting runs, one after the other. Through the same endpoints, with
 * the same trace and the same replay on the server, so waiting here gives a
 * run no trust it would not have otherwise.
 *
 * @param {PendingRun[]} runs
 * @param {(url: string, payload: object) => Promise<{data: object}>} post
 * @returns {Promise<{saved: {run: PendingRun, data: object}[], refused: {run: PendingRun, message?: string}[], waiting: PendingRun[], signedOut: boolean}>}
 */
export async function sendPendingRuns(runs, post) {
    const outcome = { saved: [], refused: [], waiting: [], signedOut: false };

    for (const run of runs) {
        try {
            const { data } = await post(run.kind === 'race' ? '/game/race' : '/game/lap', run.payload);
            forget(run);
            outcome.saved.push({ run, data });
        } catch (error) {
            if (refusedForGood(error)) {
                forget(run);
                outcome.refused.push({ run, message: error.response.data?.message });
            } else {
                outcome.waiting.push(run);
                outcome.signedOut ||= needsSignIn(error);
            }
        }
    }

    return outcome;
}
