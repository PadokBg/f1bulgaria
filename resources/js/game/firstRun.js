/**
 * The first minute of the game page, as pure decisions: is this the
 * player's first run, which mode the pre-start opens in, which track the
 * lobby features, which one-time hint to show, whether a phone gets
 * automatic throttle, and when to ask once about „Ръчна газ“ (step 7 W3.7).
 * The race's level and format, and a device's first race, are raceLevels.js.
 *
 * Page-only: no imports, no DOM, no timers. Storage is passed in (a
 * localStorage-like object that may be null or throw in private mode), so
 * every rule runs in Node (scripts/game/first-run-selftest.mjs). Game.js
 * never imports it.
 */

/** Set in localStorage when the player presses „Карай“ for the first time. */
export const FIRST_RUN_KEY = 'padok-game-first-run';

/** localStorage: the hint ids already shown on this device (a JSON array). */
export const HINTS_KEY = 'padok-game-hints';

/** How long a hint stays on screen, ms. */
export const HINT_DURATION_MS = 5000;

/**
 * The braking hint comes during the solo run-up to the line, once the car
 * rolls this fast (km/h, Game's telemetry.speed): the first „СПИРАЙ“ lights
 * at ~225 km/h with half a second to spare, the worst moment to read.
 */
export const BRAKE_HINT_RUNUP_KMH = 54;

const MODES = ['solo', 'race'];

/**
 * A first run: no local flag and no counted solo lap on the server. Guests
 * have no server lap, so the flag alone decides for them. Unreadable storage
 * counts as "no flag": the compact first-run pre-start is the safe default.
 *
 * @param {{storage?: Storage|null, hasCountedLap?: boolean}} options
 * @returns {boolean}
 */
export function isFirstRun({ storage = null, hasCountedLap = false } = {}) {
    if (hasCountedLap === true) {
        return false;
    }
    return readItem(storage, FIRST_RUN_KEY) === null;
}

/**
 * Saved game settings from before this release count as an earlier visit.
 * They never carried `brakeCue`; every save of this release does, and this
 * release saves on load (the audio defaults), before „Карай“. So only an
 * old save says anything: a visitor who loaded the game and left without
 * driving is still on the first run next time (FIRST_RUN_KEY decides).
 *
 * @param {string|null} raw The stored settings JSON (padok-game-settings)
 * @returns {boolean}
 */
export function settingsPredateRelease(raw) {
    if (typeof raw !== 'string') {
        return false;
    }
    try {
        const parsed = JSON.parse(raw);
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && !('brakeCue' in parsed);
    } catch {
        return false;
    }
}

/**
 * The form of the saved settings (padok-game-settings, `form`), written with
 * every save. Older saves carry none. Form 2 (January 2027): „Високо“ and
 * „Ултра“ draw two to three times as much as under the same name before.
 */
export const SETTINGS_FORM = 2;

/**
 * What the remembered rescue look (padok-game-safe-graphics) holds. The old
 * release wrote '1' when ITS shaders failed; the value of its own keeps this
 * release's mark apart from that one, whatever became of the settings.
 */
export const SAFE_GRAPHICS_MARK = '2';

/**
 * Once per device, before the first quality is resolved: what the old release
 * left must not hold a player back. A saved „Високо“ or „Ултра“ goes to
 * „Авто“, every other setting stays, and `form` records it, so a level picked
 * afterwards is kept. The old rescue mark goes; if the new shaders fail too,
 * the page sets its own. Damaged settings are left to the page's defaults.
 * Never throws.
 *
 * @param {Storage|null} storage
 * @param {{settingsKey: string, safeGraphicsKey: string}} keys
 * @returns {void}
 */
export function refitOldSave(storage, { settingsKey, safeGraphicsKey }) {
    try {
        if (storage?.getItem(safeGraphicsKey) === '1') {
            storage.removeItem(safeGraphicsKey);
        }
        const saved = JSON.parse(readItem(storage, settingsKey));
        if (saved === null || typeof saved !== 'object' || Array.isArray(saved)
            || (typeof saved.form === 'number' && saved.form >= SETTINGS_FORM)) {
            return;
        }
        if (saved.quality === 'high' || saved.quality === 'ultra') {
            saved.quality = 'auto';
        }
        saved.form = SETTINGS_FORM;
        writeItem(storage, settingsKey, JSON.stringify(saved));
    } catch {
        // Blocked storage or damaged JSON: the page starts from its defaults.
    }
}

/**
 * Called when the first lap begins (beginLap). Never throws.
 *
 * @param {Storage|null} storage
 * @returns {boolean} Whether the flag was stored
 */
export function markFirstRunDone(storage) {
    return writeItem(storage, FIRST_RUN_KEY, '1');
}

/**
 * The mode the pre-start opens in. Links decide first (a race rival forces
 * a race, a duel rival forces solo), then ?mode=, then the mode the player
 * last picked on the switch, and otherwise solo: the first run is solo.
 *
 * @param {{urlMode?: string|null, remembered?: string|null,
 *          rivalParam?: string|number|null, raceRivalParam?: string|number|null}} options
 * @returns {'solo'|'race'}
 */
export function initialMode({ urlMode = null, remembered = null, rivalParam = null, raceRivalParam = null } = {}) {
    if (isUserId(raceRivalParam)) {
        return 'race';
    }
    if (isUserId(rivalParam)) {
        return 'solo';
    }
    if (MODES.includes(urlMode)) {
        return urlMode;
    }
    if (MODES.includes(remembered)) {
        return remembered;
    }
    return 'solo';
}

/**
 * Which track the lobby puts first. A phone's first run with no track in
 * the link lands on the first-run track (Red Bull Ring by default), and the
 * race-weekend track moves to a chip beside it; everything else keeps the
 * weekend track first, with no chip. An explicit ?track= always wins: the
 * page starts that track itself.
 *
 * With the server's season order (step 7 W5.9: the next race, the remaining
 * rounds, the past ones, then the classics) the lobby follows it after that
 * head, and a week without a race weekend features the next race. Without
 * one the plan is the catalogue's, exactly as before.
 *
 * @param {{isMobile?: boolean, firstRun?: boolean, explicitTrack?: string|null,
 *          weekTrack?: string|null, firstRunTrack?: string|null,
 *          trackSlugs?: Iterable<string>, seasonOrder?: Iterable<string>|null}} options
 *        seasonOrder: catalogue slugs in the server's display order (the seasonTracks prop);
 *        unknown and repeated slugs are dropped
 * @returns {{featured: string|null, weekChip: string|null, order: string[]}}
 *          featured: the slug shown first (null only for an empty catalogue);
 *          weekChip: the weekend track's slug for the chip, or null;
 *          order: every catalogue slug once, featured first, the weekend track second,
 *          then the season order, then the rest of the catalogue
 */
export function landingPlan({
    isMobile = false,
    firstRun = false,
    explicitTrack = null,
    weekTrack = null,
    firstRunTrack = null,
    trackSlugs = [],
    seasonOrder = null,
} = {}) {
    const slugs = Array.from(trackSlugs ?? []);
    const known = (slug) => typeof slug === 'string' && slug !== '' && slugs.includes(slug);
    const week = known(weekTrack) ? weekTrack : null;
    const season = Array.from(seasonOrder ?? []).filter((slug, i, list) => known(slug) && list.indexOf(slug) === i);

    // A ?track= the catalogue does not know starts nothing (Index.vue onMounted),
    // so it does not stand in the way of the first-run landing either.
    const firstRunLanding = isMobile === true && firstRun === true && !known(explicitTrack) && known(firstRunTrack);
    const featured = firstRunLanding ? firstRunTrack : week ?? season[0] ?? slugs[0] ?? null;
    const weekChip = firstRunLanding && week !== null && week !== firstRunTrack ? week : null;

    const head = [featured, week].filter((slug, i, list) => slug !== null && list.indexOf(slug) === i);
    const lead = [...head, ...season.filter((slug) => !head.includes(slug))];
    const order = [...lead, ...slugs.filter((slug) => !lead.includes(slug))];

    return { featured, weekChip, order };
}

/**
 * One-time hints, one at a time. On a phone each fits one line over the
 * stage (the pre-start already says the throttle is automatic), so `brake`
 * has one phone text for both pedal setups (`phoneManual` is the same line,
 * kept for callers) and a desktop text. `recover` promises the lap still
 * counts, which is only true on a valid flying solo lap; `recoverShort` is
 * the same line without that promise. `throttle` tells a phone player that
 * the throttle is his now: a run without the automatic throttle (the
 * player's „Ръчна газ“; before W3.7, the automatic throttle that switched
 * itself off after the first finished lap or race).
 *
 * `wall` (W3.3) comes while the car sits pinned against a wall (the sim's
 * wallPinned), before the sim's own recovery puts it back on the track. It
 * says what is true with this sim: steering away can free the car, and
 * waiting gets the recovery (the sim starts it whatever the pedals). It does
 * not say „Задръж „Спирачка“ — колата дава назад“ (the roadmap's line):
 * physics.js stops a braked car below 0.3 m/s (step()), so the brake cannot
 * reverse a car from rest. That line comes back with a ruling that lets the
 * brake reverse from rest.
 */
export const HINTS = Object.freeze({
    limits: 'Спирай по-рано: табелите 150/100/50 са за това.',
    brake: Object.freeze({
        phone: 'Светне ли „СПИРАЙ“, дръж спирачката.',
        phoneManual: 'Светне ли „СПИРАЙ“, дръж спирачката.',
        desktop: 'Светне ли „СПИРАЙ“, натисни ↓.',
    }),
    recover: 'Заседна — връщаме те на пистата. Обиколката още важи.',
    recoverShort: 'Заседна — връщаме те на пистата.',
    throttle: 'Газта вече е твоя — задръж „Газ“ вдясно.',
    wall: 'Заседна в стената? Завий настрани или изчакай.',
});

/**
 * Which hint wins when several trigger on the same frame, and which may
 * replace the one on screen (the page lets an earlier one replace a later
 * one): getting stuck first. The wall hint and the recover hint never
 * trigger together (hintTriggers); the wall hint comes first so that it
 * keeps its slot through the recovery that follows it 1.25 s later (the page
 * draws both in the recovery overlay), and the recover hint gets its turn at
 * a later recovery. Then a trip past the limits, then the throttle that is
 * no longer automatic (the car would not move), the braking cue last (it
 * repeats at every corner anyway).
 */
export const HINT_ORDER = Object.freeze(['wall', 'recover', 'limits', 'throttle', 'brake']);

const HINT_BITS = Object.freeze({ recover: 1, limits: 2, throttle: 4, brake: 8, wall: 16 });

/**
 * Which hints the telemetry triggers right now, as a bit mask (recover 1,
 * limits 2, throttle 4, brake 8, wall 16). The page watches it (a number: a
 * watcher fires on real changes only, and nothing is allocated per frame)
 * and nextHint reads it.
 *
 * - recover: the 3-2-1 recovery;
 * - wall: the car pinned against a wall (Game's wallPinned, W3.3), not
 *   during a recovery; an older Game never sends it;
 * - limits: past the track-limit margin;
 * - throttle: a phone run without the automatic throttle (the page's
 *   manualThrottleNew), while the car waits before the line (phase
 *   'formation'), not during a recovery;
 * - brake: „СПИРАЙ“ lit, or, alone on the track, the run-up to the line
 *   once the car rolls at BRAKE_HINT_RUNUP_KMH: nothing to do there but
 *   read, and the first braking zone follows within seconds.
 *
 * @param {object|null} telemetry
 * @param {{manualThrottleNew?: boolean}} [options]
 * @returns {number}
 */
export function hintTriggers(telemetry, { manualThrottleNew = false } = {}) {
    if (!telemetry) {
        return 0;
    }
    const solo = telemetry.fieldSize === undefined || telemetry.fieldSize === 1;
    const formation = telemetry.phase === 'formation' && telemetry.recovering !== true;
    const runUp = solo && formation && typeof telemetry.speed === 'number' && telemetry.speed >= BRAKE_HINT_RUNUP_KMH;
    let mask = 0;
    if (telemetry.recovering === true) {
        mask |= HINT_BITS.recover;
    } else if (telemetry.wallPinned === true) {
        mask |= HINT_BITS.wall;
    }
    if (telemetry.beyondLimits === true) {
        mask |= HINT_BITS.limits;
    }
    if (manualThrottleNew === true && formation) {
        mask |= HINT_BITS.throttle;
    }
    if (telemetry.brakeCue === 1 || telemetry.brakeCue === true || runUp) {
        mask |= HINT_BITS.brake;
    }
    return mask;
}

/**
 * The hint to show now, or null. The page gates it (not in capture mode,
 * not under the launch lights, not while another hint is up) and marks it
 * seen when it appears.
 *
 * The recover hint promises the lap still counts only when the telemetry
 * says so: a flying lap (not the out-lap), still valid (a cut before or at
 * the moment of getting stuck voids it), alone on the track (not a race).
 * An older Game without those fields gets the line without the promise.
 *
 * @param {{seen?: Iterable<string>|null, telemetry?: {beyondLimits?: boolean,
 *          brakeCue?: number|boolean, recovering?: boolean, phase?: string,
 *          lapValid?: boolean, fieldSize?: number, speed?: number,
 *          wallPinned?: boolean}|null,
 *          autoThrottle?: boolean, isMobile?: boolean, manualThrottleNew?: boolean}} options
 * @returns {{id: 'recover'|'wall'|'limits'|'throttle'|'brake', text: string}|null}
 */
export function nextHint({ seen = null, telemetry = null, autoThrottle = false, isMobile = false, manualThrottleNew = false } = {}) {
    const mask = hintTriggers(telemetry, { manualThrottleNew });
    if (mask === 0) {
        return null;
    }
    const shown = seen instanceof Set ? seen : new Set(Array.isArray(seen) ? seen : seen ? Array.from(seen) : []);

    const lapCounts =
        telemetry.phase === 'flying' &&
        telemetry.lapValid === true &&
        (telemetry.fieldSize === undefined || telemetry.fieldSize === 1);

    for (const id of HINT_ORDER) {
        if ((mask & HINT_BITS[id]) !== 0 && !shown.has(id)) {
            return { id, text: hintText(id, { autoThrottle, isMobile, lapCounts }) };
        }
    }
    return null;
}

/**
 * @param {'recover'|'wall'|'limits'|'throttle'|'brake'} id
 * @param {{autoThrottle?: boolean, isMobile?: boolean, lapCounts?: boolean}} [options]
 *        lapCounts: the lap in progress still counts (recover only)
 * @returns {string}
 */
export function hintText(id, { autoThrottle = false, isMobile = false, lapCounts = false } = {}) {
    if (id === 'brake') {
        if (!isMobile) {
            return HINTS.brake.desktop;
        }
        return autoThrottle ? HINTS.brake.phone : HINTS.brake.phoneManual;
    }
    if (id === 'recover') {
        return lapCounts === true ? HINTS.recover : HINTS.recoverShort;
    }
    if (id === 'throttle') {
        return HINTS.throttle;
    }
    if (id === 'wall') {
        return HINTS.wall;
    }
    return id === 'limits' ? HINTS.limits : '';
}

/**
 * The hint ids already shown on this device. Never throws.
 *
 * @param {Storage|null} storage
 * @returns {string[]}
 */
export function loadSeenHints(storage) {
    const raw = readItem(storage, HINTS_KEY);
    if (raw === null) {
        return [];
    }
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((id) => HINT_ORDER.includes(id)) : [];
    } catch {
        return [];
    }
}

/**
 * Adds a hint to the seen list and returns the new list (stored when the
 * storage allows it). Never throws.
 *
 * @param {Storage|null} storage
 * @param {string} id
 * @returns {string[]}
 */
export function markHintSeen(storage, id) {
    const seen = loadSeenHints(storage);
    if (HINT_ORDER.includes(id) && !seen.includes(id)) {
        seen.push(id);
    }
    writeItem(storage, HINTS_KEY, JSON.stringify(seen));
    return seen;
}

/**
 * Automatic throttle for this run (step 7 W3.7): on for a phone, for good,
 * unless the player chose „Ръчна газ“ (setting false: in ⚙, in the pause
 * sheet or at the one-time question). It no longer switches itself off
 * after the first finished lap: the second visit must not be harder than
 * the first (gameplay-auto-throttle-expires), and on street circuits the
 * automatic throttle is no slower. Desktop never gets it.
 *
 * @param {{isMobile?: boolean, setting?: boolean|null}} [options]
 * @returns {boolean}
 */
export function autoThrottleFor({ isMobile = false, setting = null } = {}) {
    return isMobile === true && setting !== false;
}

/** localStorage: this device was asked about „Ръчна газ“ once (W3.7). */
export const THROTTLE_ASKED_KEY = 'padok-game-throttle-asked';

/**
 * The one-time question (W3.7). `start`: at the second start, the pre-start
 * after the first „Карай“ on this device; `silver`: on the result of the
 * first lap that beats Сребро (Чичо Падок's own lap). A phone only, never
 * once the player chose in ⚙ (true or false), never twice.
 */
export const THROTTLE_QUESTION = Object.freeze({
    title: 'Искаш ли сам да даваш газ?',
    start: 'Сега газта е автоматична. С „Ръчна газ“ я държиш с десния палец.',
    silver: 'Среброто е твое! С „Ръчна газ“ сам решаваш кога да ускориш.',
    manual: 'Ръчна газ',
    keep: 'Остави автоматична',
    note: 'Сменя се и в ⚙, и в паузата.',
});

/**
 * Whether to ask the question now. The page asks at most once per device,
 * and the question counts as asked only once its card has rendered
 * (LB-A38): the lazy card (the pre-start settings, the result) calls the
 * page's throttleQuestionShown from its mounted hook, which marks it
 * (markThrottleAsked). A chunk that fails to load therefore uses nothing
 * up, and the question stays due; a player who saw it and drives on
 * without answering keeps the automatic throttle and is not asked again.
 *
 * @param {{moment?: 'start'|'silver', isMobile?: boolean, setting?: boolean|null,
 *          asked?: boolean, firstRun?: boolean, beatSilver?: boolean}} [options]
 *        moment: where the page would show it (the pre-start or the result);
 *        firstRun: this pre-start is the device's first (isFirstRun);
 *        beatSilver: the lap just finished is the player's first under Сребро
 * @returns {boolean}
 */
export function throttleQuestionDue({ moment = 'start', isMobile = false, setting = null, asked = false, firstRun = true, beatSilver = false } = {}) {
    if (isMobile !== true || setting !== null || asked === true) {
        return false;
    }
    if (moment === 'start') {
        return firstRun === false;
    }
    return moment === 'silver' && beatSilver === true;
}

/**
 * The question was asked on this device. Unreadable storage reads as "not
 * asked": the page keeps its own flag for the visit.
 *
 * @param {Storage|null} storage
 * @returns {boolean}
 */
export function throttleAsked(storage) {
    return readItem(storage, THROTTLE_ASKED_KEY) !== null;
}

/**
 * Remembers that the question was asked: once its card is on screen (the
 * card's own mounted hook, LB-A38), never when the page merely decides to
 * show it. Never throws.
 *
 * @param {Storage|null} storage
 * @returns {boolean} Whether it was stored
 */
export function markThrottleAsked(storage) {
    return writeItem(storage, THROTTLE_ASKED_KEY, '1');
}

/** The page's own rule for ?rival= and ?raceRival= (Index.vue onMounted): digits only. */
function isUserId(value) {
    if (typeof value === 'number') {
        return Number.isInteger(value) && value >= 0;
    }
    return typeof value === 'string' && /^\d+$/.test(value);
}

function readItem(storage, key) {
    try {
        const value = storage?.getItem?.(key);
        return typeof value === 'string' ? value : null;
    } catch {
        return null;
    }
}

function writeItem(storage, key, value) {
    try {
        if (typeof storage?.setItem !== 'function') {
            return false;
        }
        storage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}
