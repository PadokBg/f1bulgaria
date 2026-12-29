/**
 * The first minute's decisions (firstRun.js), as truth tables:
 *
 * - isFirstRun / markFirstRunDone: the local flag, a counted lap on the
 *   server, guests, storage that is missing or throws;
 * - initialMode: race rival → race, duel rival → solo, then ?mode=, then
 *   the remembered switch, else solo; junk parameters ignored;
 * - landingPlan: phone vs desktop, first run or not, an explicit track
 *   (known and unknown), no weekend track, weekend == first-run track,
 *   unknown slugs, an empty catalogue, the lobby order; the season order
 *   (W5.9): after the head, the next race featured in a week without a race
 *   weekend, a phone's first run kept, unknown and repeated slugs dropped,
 *   and without one exactly the plan from before;
 * - hints: the copy, the trigger order, one at a time, never twice,
 *   „Обиколката още важи.“ only on a valid flying solo lap, the braking hint
 *   already on the solo run-up, the throttle hint for a phone run without
 *   the automatic throttle (W3.7: the player's „Ръчна газ“), the seen list
 *   in storage (and without storage);
 * - the wall hint (W3.3): once, on Game's wallPinned, never in a recovery,
 *   first in the order (it keeps its slot through the recovery that follows
 *   it; the recover hint waits for a later one), and a line that is true
 *   with this sim (no "the brake reverses");
 * - autoThrottleFor (W3.7): on for a phone for good, „Ръчна газ“ (false)
 *   overrides, never on desktop;
 * - the one-time question (W3.7): at the second start or after the first lap
 *   under Сребро, a phone only, never once chosen in ⚙, never twice; the
 *   asked flag in storage (and without storage); asked only once its card
 *   has rendered (LB-A38: the card's mounted hook marks it, so a chunk that
 *   fails to load uses nothing up);
 * - settingsPredateRelease: only settings saved before this release mark an
 *   earlier visit (a visitor who loaded the game and left stays on the
 *   first run);
 * - the module stays page-only: no imports, no DOM, never in the Game chunk.
 *
 *   node scripts/game/first-run-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    BRAKE_HINT_RUNUP_KMH, FIRST_RUN_KEY, HINTS, HINTS_KEY, HINT_DURATION_MS, HINT_ORDER, THROTTLE_ASKED_KEY, THROTTLE_QUESTION,
    autoThrottleFor, hintText, hintTriggers, initialMode, isFirstRun, landingPlan,
    loadSeenHints, markFirstRunDone, markHintSeen, markThrottleAsked, nextHint, settingsPredateRelease, throttleAsked,
    throttleQuestionDue,
} from '../../resources/js/game/firstRun.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let checks = 0;
function check(name, test) {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

/** An in-memory localStorage. */
function memoryStorage(initial = {}) {
    const items = new Map(Object.entries(initial));
    return {
        getItem: (key) => (items.has(key) ? items.get(key) : null),
        setItem: (key, value) => void items.set(key, String(value)),
        removeItem: (key) => void items.delete(key),
        items,
    };
}

/** Private mode / blocked site data: every access throws. */
const throwingStorage = {
    getItem() {
        throw new Error('SecurityError');
    },
    setItem() {
        throw new Error('QuotaExceededError');
    },
};

check('isFirstRun and markFirstRunDone', () => {
    const storage = memoryStorage();
    assert.equal(FIRST_RUN_KEY, 'padok-game-first-run');
    assert.equal(isFirstRun({ storage, hasCountedLap: false }), true, 'a new device, no lap');
    assert.equal(isFirstRun({ storage, hasCountedLap: true }), false, 'a counted solo lap on the server');
    assert.equal(markFirstRunDone(storage), true);
    assert.equal(storage.items.get(FIRST_RUN_KEY), '1');
    assert.equal(isFirstRun({ storage, hasCountedLap: false }), false, 'the flag alone (a guest)');
    assert.equal(isFirstRun({ storage }), false, 'hasCountedLap defaults to false');

    // Storage that is missing or throws: the flag reads as absent, writes report false.
    assert.equal(isFirstRun({ storage: null }), true);
    assert.equal(isFirstRun({ storage: throwingStorage }), true);
    assert.equal(isFirstRun({ storage: throwingStorage, hasCountedLap: true }), false);
    assert.equal(isFirstRun(), true, 'no arguments at all');
    assert.equal(markFirstRunDone(null), false);
    assert.equal(markFirstRunDone(throwingStorage), false);
    assert.equal(markFirstRunDone({}), false, 'an object without setItem');
    assert.equal(isFirstRun({ storage: memoryStorage({ [FIRST_RUN_KEY]: '' }) }), false, 'any stored value counts');
    assert.equal(isFirstRun({ storage, hasCountedLap: 'yes' }), false, 'only true counts as a lap… and the flag is set here');
    assert.equal(isFirstRun({ storage: memoryStorage(), hasCountedLap: 1 }), true, 'a truthy non-boolean is not a lap');
});

check('initialMode: links first, then ?mode=, then the remembered switch, else solo', () => {
    const table = [
        // [urlMode, remembered, rivalParam, raceRivalParam, expected]
        [null, null, null, null, 'solo'],
        [null, 'race', null, null, 'race'],
        [null, 'solo', null, null, 'solo'],
        ['race', 'solo', null, null, 'race'],
        ['solo', 'race', null, null, 'solo'],
        ['race', null, '12', null, 'solo'],
        [null, 'race', '12', null, 'solo'],
        ['solo', null, null, '7', 'race'],
        [null, 'solo', '12', '7', 'race'],
        [null, null, 12, null, 'solo'],
        [null, null, null, 7, 'race'],
        // Junk is ignored, as the page's own parsing ignores it.
        ['fast', 'race', null, null, 'race'],
        ['RACE', null, null, null, 'solo'],
        [null, 'drift', null, null, 'solo'],
        [null, 'race', 'abc', null, 'race'],
        [null, 'solo', null, '12x', 'solo'],
        [null, 'race', '', null, 'race'],
        [null, 'race', '-3', null, 'race'],
        [null, 'race', 1.5, null, 'race'],
        ['race', null, null, '', 'race'],
    ];
    for (const [urlMode, remembered, rivalParam, raceRivalParam, expected] of table) {
        assert.equal(
            initialMode({ urlMode, remembered, rivalParam, raceRivalParam }),
            expected,
            JSON.stringify({ urlMode, remembered, rivalParam, raceRivalParam })
        );
    }
    assert.equal(initialMode(), 'solo');
});

check('landingPlan: a phone first run lands on the first-run track, the weekend track moves to a chip', () => {
    const slugs = ['monza', 'spa', 'red_bull_ring', 'baku', 'monaco'];
    const base = { isMobile: true, firstRun: true, explicitTrack: null, weekTrack: 'baku', firstRunTrack: 'red_bull_ring', trackSlugs: slugs };
    const plan = (overrides) => landingPlan({ ...base, ...overrides });

    assert.deepEqual(plan({}), { featured: 'red_bull_ring', weekChip: 'baku', order: ['red_bull_ring', 'baku', 'monza', 'spa', 'monaco'] });
    // No race week: the first-run track, no chip.
    assert.deepEqual(plan({ weekTrack: null }), { featured: 'red_bull_ring', weekChip: null, order: ['red_bull_ring', 'monza', 'spa', 'baku', 'monaco'] });
    // The weekend IS at the first-run track: one card, no chip pointing at itself.
    assert.deepEqual(plan({ weekTrack: 'red_bull_ring' }), { featured: 'red_bull_ring', weekChip: null, order: ['red_bull_ring', 'monza', 'spa', 'baku', 'monaco'] });

    // Everything else keeps today's order: the weekend track first, no chip.
    const today = { featured: 'baku', weekChip: null, order: ['baku', 'monza', 'spa', 'red_bull_ring', 'monaco'] };
    assert.deepEqual(plan({ isMobile: false }), today, 'desktop');
    assert.deepEqual(plan({ firstRun: false }), today, 'a returning phone player');
    assert.deepEqual(plan({ explicitTrack: 'monaco' }), today, 'an explicit ?track= is respected (the page starts it)');
    assert.deepEqual(plan({ explicitTrack: 'baku' }), today);
    assert.deepEqual(plan({ isMobile: 'yes' }), today, 'only true is a phone');

    // Unknown slugs.
    assert.deepEqual(plan({ explicitTrack: 'nurburgring' }), plan({}), 'an unknown ?track= starts nothing, so it does not block the landing');
    assert.deepEqual(plan({ firstRunTrack: 'nurburgring' }), today, 'a first-run track missing from the catalogue: today\'s order');
    assert.deepEqual(plan({ weekTrack: 'nurburgring' }), plan({ weekTrack: null }), 'an unknown weekend track: no chip');
    assert.deepEqual(plan({ weekTrack: 'nurburgring', isMobile: false }), { featured: 'monza', weekChip: null, order: slugs }, 'catalogue order');
    assert.deepEqual(plan({ firstRunTrack: null, weekTrack: null }), { featured: 'monza', weekChip: null, order: slugs });
    assert.deepEqual(plan({ firstRunTrack: '' }), today);

    // An empty or missing catalogue, a Set as the catalogue.
    assert.deepEqual(landingPlan({ ...base, trackSlugs: [] }), { featured: null, weekChip: null, order: [] });
    assert.deepEqual(landingPlan({ ...base, trackSlugs: null }), { featured: null, weekChip: null, order: [] });
    assert.deepEqual(landingPlan(), { featured: null, weekChip: null, order: [] });
    assert.deepEqual(landingPlan({ ...base, trackSlugs: new Set(slugs) }), plan({}));

    // The order is always the whole catalogue, once each.
    for (const overrides of [{}, { isMobile: false }, { weekTrack: null }, { weekTrack: 'red_bull_ring' }, { explicitTrack: 'spa' }]) {
        const { order } = plan(overrides);
        assert.deepEqual([...order].sort(), [...slugs].sort(), JSON.stringify(overrides));
    }
});

/**
 * landingPlan as it was before the season order (W5.9), kept as the oracle
 * for its promise: no season order, no change, on every input.
 */
function landingPlanBeforeSeasonOrder({ isMobile = false, firstRun = false, explicitTrack = null, weekTrack = null, firstRunTrack = null, trackSlugs = [] } = {}) {
    const slugs = Array.from(trackSlugs ?? []);
    const known = (slug) => typeof slug === 'string' && slug !== '' && slugs.includes(slug);
    const week = known(weekTrack) ? weekTrack : null;
    const firstRunLanding = isMobile === true && firstRun === true && !known(explicitTrack) && known(firstRunTrack);
    const featured = firstRunLanding ? firstRunTrack : week ?? slugs[0] ?? null;
    const weekChip = firstRunLanding && week !== null && week !== firstRunTrack ? week : null;
    const head = [featured, week].filter((slug, i, list) => slug !== null && list.indexOf(slug) === i);

    return { featured, weekChip, order: [...head, ...slugs.filter((slug) => !head.includes(slug))] };
}

check('landingPlan with no season order (absent, null or []): exactly the plan from before, on every input', () => {
    const slugs = ['monza', 'spa', 'red_bull_ring', 'baku', 'monaco'];
    let cases = 0;
    for (const trackSlugs of [slugs, new Set(slugs), [], null, undefined, ['monza', 'spa', 'monza']]) {
        for (const isMobile of [true, false, 'yes']) {
            for (const firstRun of [true, false]) {
                for (const explicitTrack of [null, 'monaco', 'baku', 'nurburgring', '']) {
                    for (const weekTrack of ['baku', null, 'red_bull_ring', 'monza', 'nurburgring']) {
                        for (const firstRunTrack of ['red_bull_ring', null, '', 'nurburgring']) {
                            const input = { isMobile, firstRun, explicitTrack, weekTrack, firstRunTrack, trackSlugs };
                            const before = landingPlanBeforeSeasonOrder(input);
                            for (const seasonOrder of [undefined, null, []]) {
                                assert.deepEqual(landingPlan({ ...input, seasonOrder }), before, JSON.stringify({ ...input, seasonOrder }));
                                cases++;
                            }
                        }
                    }
                }
            }
        }
    }
    assert.equal(cases, 6 * 3 * 2 * 5 * 5 * 4 * 3);
});

// The server's display order on a mid-season day (W5.9): the next race, the
// remaining rounds, the past ones (latest first), then the classics.
const CATALOGUE = ['monza', 'spa', 'red_bull_ring', 'baku', 'monaco', 'marina_bay', 'americas', 'silverstone'];
const SEASON = ['marina_bay', 'americas', 'baku', 'monza', 'spa', 'red_bull_ring', 'monaco', 'silverstone'];

check('landingPlan (W5.9): the season order after the head; a week with no race weekend features the next race; unknown and repeated slugs dropped', () => {
    const plan = (overrides) => landingPlan({ isMobile: false, firstRun: false, weekTrack: 'marina_bay', firstRunTrack: 'red_bull_ring', trackSlugs: CATALOGUE, seasonOrder: SEASON, ...overrides });

    // A race week: the weekend track is the next race and the lobby is the season.
    assert.deepEqual(plan({}), { featured: 'marina_bay', weekChip: null, order: SEASON });
    // A week with no race weekend: the hero and the first card are the next race, not the catalogue's first track.
    assert.deepEqual(plan({ weekTrack: null }), { featured: 'marina_bay', weekChip: null, order: SEASON });
    assert.notEqual(plan({ weekTrack: null }).featured, landingPlan({ trackSlugs: CATALOGUE }).featured);
    // A weekend track the season order puts elsewhere still leads; the season follows the head.
    assert.deepEqual(plan({ weekTrack: 'baku' }).order, ['baku', 'marina_bay', 'americas', 'monza', 'spa', 'red_bull_ring', 'monaco', 'silverstone']);

    // Unknown and repeated slugs are dropped; catalogue slugs the season order misses follow in catalogue order.
    const messy = ['nurburgring', 'americas', '', null, 42, 'americas', 'marina_bay', 'baku', 'marina_bay'];
    assert.deepEqual(plan({ weekTrack: null, seasonOrder: messy }), {
        featured: 'americas', weekChip: null, order: ['americas', 'marina_bay', 'baku', 'monza', 'spa', 'red_bull_ring', 'monaco', 'silverstone'],
    });
    assert.deepEqual(plan({ weekTrack: null, seasonOrder: ['nurburgring', 'hockenheim'] }), landingPlan({ trackSlugs: CATALOGUE }), 'nothing known: the catalogue');
    assert.deepEqual(plan({ weekTrack: null, seasonOrder: new Set(['americas', 'marina_bay']) }).order,
        ['americas', 'marina_bay', 'monza', 'spa', 'red_bull_ring', 'baku', 'monaco', 'silverstone'], 'any iterable');
    assert.deepEqual(landingPlan({ trackSlugs: [], seasonOrder: SEASON }), { featured: null, weekChip: null, order: [] }, 'an empty catalogue stays empty');
});

check('landingPlan (W5.9): a phone’s first run keeps its track first, the next race after it; ?track= as before; the whole catalogue once', () => {
    const base = { isMobile: true, firstRun: true, explicitTrack: null, weekTrack: 'marina_bay', firstRunTrack: 'red_bull_ring', trackSlugs: CATALOGUE, seasonOrder: SEASON };
    const plan = (overrides) => landingPlan({ ...base, ...overrides });
    const desktop = landingPlan({ ...base, isMobile: false });

    assert.deepEqual(plan({}), { featured: 'red_bull_ring', weekChip: 'marina_bay', order: ['red_bull_ring', 'marina_bay', 'americas', 'baku', 'monza', 'spa', 'monaco', 'silverstone'] });
    assert.deepEqual(plan({ weekTrack: null }), { featured: 'red_bull_ring', weekChip: null, order: ['red_bull_ring', 'marina_bay', 'americas', 'baku', 'monza', 'spa', 'monaco', 'silverstone'] },
        'no race weekend: the next race still comes second');
    const atRing = ['red_bull_ring', 'marina_bay', 'americas', 'baku', 'monza', 'spa', 'monaco', 'silverstone'];
    assert.deepEqual(plan({ weekTrack: 'red_bull_ring', seasonOrder: atRing }), { featured: 'red_bull_ring', weekChip: null, order: atRing }, 'the next race is the first-run track');

    // A known ?track= turns the phone landing off (the page starts that track; promo links); an unknown one does not.
    assert.deepEqual(plan({ explicitTrack: 'monaco' }), desktop);
    assert.deepEqual(plan({ explicitTrack: 'monaco', weekTrack: null }), landingPlan({ ...base, isMobile: false, weekTrack: null }));
    assert.deepEqual(plan({ explicitTrack: 'nurburgring' }), plan({}));
    assert.deepEqual(plan({ firstRun: false }), desktop, 'a returning phone player gets the season');
    assert.deepEqual(plan({ isMobile: 'yes' }), desktop, 'only true is a phone');

    // Every case: every catalogue slug, once.
    for (const isMobile of [true, false]) {
        for (const firstRun of [true, false]) {
            for (const explicitTrack of [null, 'monaco', 'nurburgring']) {
                for (const weekTrack of ['marina_bay', 'baku', 'red_bull_ring', null, 'nurburgring']) {
                    for (const seasonOrder of [SEASON, atRing, ['americas', 'americas', 'nurburgring'], [], null]) {
                        const { order } = plan({ isMobile, firstRun, explicitTrack, weekTrack, seasonOrder });
                        const where = JSON.stringify({ isMobile, firstRun, explicitTrack, weekTrack, seasonOrder });
                        assert.equal(new Set(order).size, order.length, where);
                        assert.deepEqual([...order].sort(), [...CATALOGUE].sort(), where);
                    }
                }
            }
        }
    }
});

check('hints: the copy, the order, one at a time, never twice', () => {
    assert.equal(HINTS.limits, 'Спирай по-рано: табелите 150/100/50 са за това.');
    // One line over a phone's stage: the pre-start already says the throttle
    // is automatic, so both phone setups get the same short line.
    assert.equal(HINTS.brake.phone, 'Светне ли „СПИРАЙ“, дръж спирачката.');
    assert.equal(HINTS.brake.phoneManual, HINTS.brake.phone);
    assert.equal(HINTS.brake.desktop, 'Светне ли „СПИРАЙ“, натисни ↓.');
    assert.equal(HINTS.recover, 'Заседна — връщаме те на пистата. Обиколката още важи.');
    assert.equal(HINTS.recoverShort, 'Заседна — връщаме те на пистата.');
    assert.ok(HINTS.recover.startsWith(HINTS.recoverShort));
    assert.equal(HINTS.throttle, 'Газта вече е твоя — задръж „Газ“ вдясно.');
    // W3.3: true with this sim. physics.js stops a braked car below 0.3 m/s
    // (step()), so the roadmap's „Задръж „Спирачка“ — колата дава назад“
    // would send a player for a pedal that does nothing from rest; the sim's
    // recovery comes whatever the pedals, so waiting is true.
    assert.equal(HINTS.wall, 'Заседна в стената? Завий настрани или изчакай.');
    assert.doesNotMatch(HINTS.wall, /Спирачка|назад|↓/);
    assert.ok(Object.isFrozen(HINTS) && Object.isFrozen(HINTS.brake));
    assert.deepEqual(HINT_ORDER, ['wall', 'recover', 'limits', 'throttle', 'brake']);
    assert.equal(HINT_DURATION_MS, 5000);
    assert.equal(BRAKE_HINT_RUNUP_KMH, 54);
    // User-facing copy calls the game „Игра“ only; no brand words in hints.
    // A phone line fits one line over the stage (≈ 52 characters of text-sm
    // in a 26rem box, less the „Съвет“ label).
    for (const text of [HINTS.limits, HINTS.recover, HINTS.throttle, HINTS.wall, ...Object.values(HINTS.brake)]) {
        assert.doesNotMatch(text, /Хронометър|Симулатор|F1/);
    }
    for (const text of [HINTS.limits, HINTS.throttle, HINTS.brake.phone, HINTS.wall]) {
        assert.ok(text.length <= 48, `${text.length} characters: ${text}`);
    }

    assert.deepEqual(hintText('brake', { isMobile: true, autoThrottle: true }), HINTS.brake.phone);
    assert.deepEqual(hintText('brake', { isMobile: true, autoThrottle: false }), HINTS.brake.phoneManual);
    assert.deepEqual(hintText('brake', { isMobile: false, autoThrottle: true }), HINTS.brake.desktop);
    assert.equal(hintText('limits'), HINTS.limits);
    assert.equal(hintText('throttle', { isMobile: true }), HINTS.throttle);
    assert.equal(hintText('recover'), HINTS.recoverShort, 'no promise unless the lap is known to count');
    assert.equal(hintText('recover', { lapCounts: true }), HINTS.recover);
    assert.equal(hintText('wall', { isMobile: true }), HINTS.wall);
    assert.equal(hintText('wall', { isMobile: false }), HINTS.wall, 'one line for both: steering away needs no pedal');
    assert.equal(hintText('nope'), '');
    assert.equal(hintText('recoverShort'), '', 'only hint ids');

    const quiet = { beyondLimits: false, brakeCue: 0, recovering: false };
    assert.equal(nextHint({ seen: [], telemetry: quiet }), null, 'nothing triggered');
    assert.equal(nextHint({ seen: [], telemetry: null }), null, 'no telemetry yet');
    assert.equal(nextHint(), null);

    // Each trigger alone.
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, beyondLimits: true } }), { id: 'limits', text: HINTS.limits });
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, brakeCue: 1 }, isMobile: true, autoThrottle: true }), { id: 'brake', text: HINTS.brake.phone });
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, brakeCue: true }, isMobile: false }), { id: 'brake', text: HINTS.brake.desktop });
    // „Обиколката още важи.“ only on a valid flying solo lap.
    const flying = { phase: 'flying', lapValid: true, fieldSize: 1 };
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, ...flying, recovering: true } }), { id: 'recover', text: HINTS.recover });
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, phase: 'flying', lapValid: true, recovering: true } }), { id: 'recover', text: HINTS.recover }, 'no fieldSize: solo');
    for (const [telemetry, why] of [
        [{ ...flying, lapValid: false }, 'the lap was already cut'],
        [{ ...flying, phase: 'formation' }, 'the out-lap'],
        [{ ...flying, fieldSize: 4 }, 'a race'],
        [{}, 'an older Game without the fields'],
        [{ ...flying, lapValid: 'yes' }, 'junk'],
    ]) {
        assert.deepEqual(nextHint({ seen: [], telemetry: { ...quiet, ...telemetry, recovering: true } }), { id: 'recover', text: HINTS.recoverShort }, why);
    }
    assert.equal(nextHint({ seen: [], telemetry: { ...quiet, brakeCue: 2 } }), null, 'only 0|1 (or a boolean) from Game');
    assert.equal(nextHint({ seen: [], telemetry: { ...quiet, beyondLimits: 'yes' } }), null);

    // The braking hint on the solo run-up, before the first „СПИРАЙ“ (QA: at
    // the first cue the player has half a second at ~225 km/h to read it).
    const runUp = { ...quiet, phase: 'formation', fieldSize: 1, speed: BRAKE_HINT_RUNUP_KMH };
    assert.deepEqual(nextHint({ seen: [], telemetry: runUp, isMobile: true, autoThrottle: true }), { id: 'brake', text: HINTS.brake.phone });
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...runUp, fieldSize: undefined }, isMobile: false })?.id, 'brake', 'no fieldSize: solo');
    for (const [telemetry, why] of [
        [{ ...runUp, speed: BRAKE_HINT_RUNUP_KMH - 1 }, 'still crawling off the spawn'],
        [{ ...runUp, phase: 'flying' }, 'past the line: the cue decides'],
        [{ ...runUp, fieldSize: 6 }, 'a race: lap 1 is formation too'],
        [{ ...runUp, speed: undefined }, 'an older Game without the speed'],
        [{ ...runUp, speed: '90' }, 'junk'],
    ]) {
        assert.equal(nextHint({ seen: [], telemetry, isMobile: true }), null, why);
    }

    // The throttle hint: a phone run without the automatic throttle (the
    // page's manualThrottleNew: „Ръчна газ“), before the line (also a race's
    // formation), never in a recovery.
    const waiting = { ...quiet, phase: 'formation', fieldSize: 1, speed: 0 };
    assert.deepEqual(nextHint({ seen: [], telemetry: waiting, isMobile: true, manualThrottleNew: true }), { id: 'throttle', text: HINTS.throttle });
    assert.deepEqual(nextHint({ seen: [], telemetry: { ...waiting, fieldSize: 6 }, isMobile: true, manualThrottleNew: true })?.id, 'throttle');
    assert.equal(nextHint({ seen: [], telemetry: waiting, isMobile: true, manualThrottleNew: false }), null);
    assert.equal(nextHint({ seen: [], telemetry: { ...waiting, phase: 'flying' }, isMobile: true, manualThrottleNew: true }), null);
    assert.equal(nextHint({ seen: ['throttle'], telemetry: waiting, isMobile: true, manualThrottleNew: true }), null);
    assert.deepEqual(
        nextHint({ seen: [], telemetry: { ...waiting, speed: 80 }, isMobile: true, manualThrottleNew: true })?.id,
        'throttle',
        'throttle before the run-up brake hint',
    );
    assert.deepEqual(nextHint({ seen: ['throttle'], telemetry: { ...waiting, speed: 80 }, isMobile: true, manualThrottleNew: true })?.id, 'brake');

    // The page watches the mask: a number, the same bits nextHint reads.
    assert.equal(hintTriggers(null), 0);
    assert.equal(hintTriggers(quiet), 0);
    assert.equal(hintTriggers({ ...quiet, recovering: true, beyondLimits: true, brakeCue: 1 }), 1 | 2 | 8);
    assert.equal(hintTriggers(waiting, { manualThrottleNew: true }), 4);
    assert.equal(hintTriggers({ ...waiting, recovering: true }, { manualThrottleNew: true }), 1, 'no throttle hint in a recovery');
    assert.equal(hintTriggers(runUp), 8);

    // Several at once: the order decides, the next one waits for its own trigger.
    const all = { beyondLimits: true, brakeCue: 1, recovering: true };
    const sequence = [];
    const seen = new Set();
    for (let hint = nextHint({ seen, telemetry: all }); hint !== null; hint = nextHint({ seen, telemetry: all })) {
        sequence.push(hint.id);
        seen.add(hint.id);
    }
    assert.deepEqual(sequence, ['recover', 'limits', 'brake']);
    assert.equal(nextHint({ seen: ['limits', 'brake'], telemetry: { ...all, recovering: false } }), null, 'seen ones never return');
    assert.deepEqual(nextHint({ seen: ['recover'], telemetry: all })?.id, 'limits');
    assert.deepEqual(nextHint({ seen: new Set(['recover', 'limits']), telemetry: all })?.id, 'brake', 'a Set works too');
    assert.deepEqual(nextHint({ seen: null, telemetry: all })?.id, 'recover');
});

check('the wall hint (W3.3, A3.3): once, on wallPinned, never in a recovery, kept through the recovery after it', () => {
    const quiet = { beyondLimits: false, brakeCue: 0, recovering: false };
    const pinned = { ...quiet, wallPinned: true, phase: 'flying', fieldSize: 1, lapValid: true };

    // The bit: only Game's true, never during the recovery (it has its own hint).
    assert.equal(hintTriggers(pinned), 16);
    assert.equal(hintTriggers({ ...pinned, recovering: true }), 1);
    assert.equal(hintTriggers({ ...pinned, wallPinned: 'yes' }), 0, 'only true');
    assert.equal(hintTriggers({ ...pinned, wallPinned: 1 }), 0);
    assert.equal(hintTriggers(quiet), 0, 'an older Game never sends wallPinned');
    assert.equal(hintTriggers({ ...pinned, beyondLimits: true, brakeCue: 1 }), 16 | 2 | 8);
    assert.equal(hintTriggers({ ...pinned, fieldSize: 6 }), 16, 'a race too: a wall at T1');
    assert.equal(hintTriggers({ ...pinned, phase: 'formation' }), 16, 'the out-lap too');

    // Once per device, after a reload too.
    const storage = memoryStorage();
    const first = nextHint({ seen: loadSeenHints(storage), telemetry: pinned, isMobile: true, autoThrottle: true });
    assert.deepEqual(first, { id: 'wall', text: HINTS.wall });
    assert.deepEqual(markHintSeen(storage, first.id), ['wall'], 'a known id is stored');
    assert.equal(nextHint({ seen: loadSeenHints(storage), telemetry: pinned, isMobile: true }), null, 'never twice');
    assert.equal(nextHint({ seen: ['wall'], telemetry: { ...pinned, beyondLimits: true }, isMobile: true })?.id, 'limits');

    // The order: the wall before the limits, the throttle and the brake.
    const busy = { ...pinned, beyondLimits: true, brakeCue: 1, phase: 'formation', speed: 80 };
    assert.equal(nextHint({ seen: [], telemetry: busy, isMobile: true, manualThrottleNew: true })?.id, 'wall');

    // The page's rule (Index.vue offerCoachHint): a hint earlier in HINT_ORDER
    // replaces the one on screen, a later one waits, and the HINT_DURATION_MS
    // timer clears it and offers again. SIM's clock (sim.js W3.3): wallPinned
    // 0.5 s after the car stops at the wall, the 3-2-1 recovery (3 s) at
    // 1.75 s. The wall hint keeps its slot through that recovery (the page
    // draws it in the overlay, as the recover hint): 1.25 s of a 7-word line
    // was too short to read. The recover hint waits for a later recovery.
    let onScreen = null;
    const shownIds = [];
    const seen = new Set();
    const offer = (telemetry) => {
        const hint = nextHint({ seen, telemetry, isMobile: true, autoThrottle: true });
        if (!hint || (onScreen && HINT_ORDER.indexOf(hint.id) >= HINT_ORDER.indexOf(onScreen.id))) {
            return;
        }
        seen.add(hint.id);
        shownIds.push(hint.id);
        onScreen = hint;
    };
    const expire = (telemetry) => {
        onScreen = null;
        offer(telemetry);
    };
    const recovering = { ...pinned, wallPinned: false, recovering: true };
    const drivingOn = { ...quiet, phase: 'flying', fieldSize: 1, lapValid: true };
    offer(drivingOn);
    offer(pinned); // 0.5 s
    offer(pinned);
    offer({ ...pinned, beyondLimits: true });
    offer(recovering); // 1.75 s: the recovery starts under the wall hint
    assert.deepEqual(shownIds, ['wall'], 'the recover hint does not replace the wall hint');
    assert.equal(onScreen.id, 'wall');
    expire(drivingOn); // 5.5 s: the wall hint's 5 s are up, the recovery (to 4.75 s) is over
    assert.equal(onScreen, null);
    offer(recovering); // stuck again later (gravel, or a wall already explained)
    assert.deepEqual(shownIds, ['wall', 'recover']);
    assert.equal(onScreen.text, HINTS.recover, 'a valid flying solo lap: the lap still counts');
    // A wall pin while an earlier recovery's recover hint is still up: the
    // wall hint replaces it (an earlier id), the recovery after it does not.
    assert.ok(HINT_ORDER.indexOf('wall') < HINT_ORDER.indexOf('recover'));
    // Before INT-b the live Game sends no wallPinned: the wall hint never
    // triggers, so the order between the two changes nothing on today's page.
    assert.equal(nextHint({ seen: [], telemetry: { ...recovering, wallPinned: undefined }, isMobile: true })?.id, 'recover');
});

check('the seen hints in storage: once per device, and without storage', () => {
    const storage = memoryStorage();
    assert.equal(HINTS_KEY, 'padok-game-hints');
    assert.deepEqual(loadSeenHints(storage), []);
    assert.deepEqual(markHintSeen(storage, 'brake'), ['brake']);
    assert.deepEqual(markHintSeen(storage, 'brake'), ['brake'], 'no duplicates');
    assert.deepEqual(markHintSeen(storage, 'limits'), ['brake', 'limits']);
    assert.deepEqual(markHintSeen(storage, 'bogus'), ['brake', 'limits'], 'unknown ids are not stored');
    assert.equal(storage.items.get(HINTS_KEY), '["brake","limits"]');
    assert.deepEqual(loadSeenHints(storage), ['brake', 'limits'], 'after a reload');
    assert.equal(nextHint({ seen: loadSeenHints(storage), telemetry: { beyondLimits: true, brakeCue: 1 } }), null);

    assert.deepEqual(loadSeenHints(memoryStorage({ [HINTS_KEY]: '{not json' })), [], 'corrupt JSON');
    assert.deepEqual(loadSeenHints(memoryStorage({ [HINTS_KEY]: '{"a":1}' })), [], 'not an array');
    assert.deepEqual(loadSeenHints(memoryStorage({ [HINTS_KEY]: '["limits", 3, "x"]' })), ['limits'], 'junk entries dropped');
    assert.deepEqual(loadSeenHints(null), []);
    assert.deepEqual(loadSeenHints(throwingStorage), []);
    assert.deepEqual(markHintSeen(throwingStorage, 'recover'), ['recover'], 'the page still gets the list for this session');
    assert.deepEqual(markHintSeen(null, 'recover'), ['recover']);
});

check('settingsPredateRelease: only an old save is an earlier visit', () => {
    // HEAD's settings (production before this release): no brakeCue.
    const old = JSON.stringify({ camera: 'chase', muted: false, volume: 0.8, quality: 'auto', motionBlur: true, weather: 'dry', compactHud: false, radioVoice: true });
    assert.equal(settingsPredateRelease(old), true);
    // This release saves everything, brakeCue included — on load already.
    assert.equal(settingsPredateRelease(JSON.stringify({ camera: 'chase', muted: false, volume: 0.8, brakeCue: true, autoThrottle: null })), false);
    for (const raw of [null, undefined, '', '{not json', '[]', 'null', '42', '"text"']) {
        assert.equal(settingsPredateRelease(raw), false, String(raw));
    }

    // Load → leave without „Карай“ → come back: still the first run.
    const storage = memoryStorage();
    storage.setItem('padok-game-settings', JSON.stringify({ muted: false, volume: 1, brakeCue: true }));
    const visited = settingsPredateRelease(storage.getItem('padok-game-settings'));
    assert.equal(isFirstRun({ storage, hasCountedLap: visited }), true);
    // An old save from before the release is a returning player.
    storage.setItem('padok-game-settings', old);
    assert.equal(isFirstRun({ storage, hasCountedLap: settingsPredateRelease(storage.getItem('padok-game-settings')) }), false);
});

check('autoThrottleFor (W3.7): on for a phone for good, „Ръчна газ“ overrides, never on desktop', () => {
    const table = [
        // [isMobile, setting, expected]
        [true, null, true],
        [true, true, true],
        [true, false, false],
        [true, undefined, true],
        [true, 'on', true],
        [false, null, false],
        [false, true, false],
        [false, false, false],
        ['yes', null, false],
    ];
    for (const [isMobile, setting, expected] of table) {
        assert.equal(autoThrottleFor({ isMobile, setting }), expected, JSON.stringify({ isMobile, setting }));
    }
    assert.equal(autoThrottleFor(), false);
    // It no longer expires: the pre-W3.7 rule switched a phone off after the
    // first finished lap (gameplay-auto-throttle-expires); W3.7 ignores it.
    assert.equal(autoThrottleFor({ isMobile: true, setting: null, firstLapDone: true }), true);
});

check('the one-time question (W3.7, A7.1): the second start or the first lap under Сребро, once, never after a choice', () => {
    assert.equal(THROTTLE_ASKED_KEY, 'padok-game-throttle-asked');
    assert.deepEqual(THROTTLE_QUESTION, {
        title: 'Искаш ли сам да даваш газ?',
        start: 'Сега газта е автоматична. С „Ръчна газ“ я държиш с десния палец.',
        silver: 'Среброто е твое! С „Ръчна газ“ сам решаваш кога да ускориш.',
        manual: 'Ръчна газ',
        keep: 'Остави автоматична',
        note: 'Сменя се и в ⚙, и в паузата.',
    });
    assert.ok(Object.isFrozen(THROTTLE_QUESTION));
    for (const text of Object.values(THROTTLE_QUESTION)) {
        assert.doesNotMatch(text, /Хронометър|Симулатор|F1/, text);
    }

    const phone = { isMobile: true, setting: null, asked: false };
    // The second start: the pre-start after the device's first „Карай“.
    assert.equal(throttleQuestionDue({ ...phone, moment: 'start', firstRun: false }), true);
    assert.equal(throttleQuestionDue({ ...phone, moment: 'start', firstRun: true }), false, 'the first run asks nothing');
    assert.equal(throttleQuestionDue({ ...phone, moment: 'start' }), false, 'firstRun defaults to true');
    // The result of the first lap under Сребро.
    assert.equal(throttleQuestionDue({ ...phone, moment: 'silver', beatSilver: true }), true);
    assert.equal(throttleQuestionDue({ ...phone, moment: 'silver', beatSilver: false }), false);
    assert.equal(throttleQuestionDue({ ...phone, moment: 'silver', beatSilver: true, firstRun: true }), true, 'even on the first run');
    assert.equal(throttleQuestionDue({ ...phone, moment: 'silver', beatSilver: 1 }), false, 'only true');
    // Never: asked already, a choice in ⚙ either way, a desktop, an unknown moment.
    for (const [overrides, why] of [
        [{ asked: true }, 'asked once already'],
        [{ setting: false }, 'chose „Ръчна газ“'],
        [{ setting: true }, 'chose the automatic throttle'],
        [{ isMobile: false }, 'a desktop has no automatic throttle'],
        [{ isMobile: 'yes' }, 'only true is a phone'],
        [{ setting: 'on' }, 'junk is not "never chose" (the page validates null | boolean)'],
    ]) {
        assert.equal(throttleQuestionDue({ ...phone, ...overrides, moment: 'start', firstRun: false }), false, why);
        assert.equal(throttleQuestionDue({ ...phone, ...overrides, moment: 'silver', beatSilver: true }), false, why);
    }
    assert.equal(throttleQuestionDue({ ...phone, moment: 'result', beatSilver: true, firstRun: false }), false);
    assert.equal(throttleQuestionDue(), false);

    // The asked flag: storage, missing storage, storage that throws.
    const storage = memoryStorage();
    assert.equal(throttleAsked(storage), false);
    assert.equal(markThrottleAsked(storage), true);
    assert.equal(storage.items.get(THROTTLE_ASKED_KEY), '1');
    assert.equal(throttleAsked(storage), true);
    assert.equal(throttleAsked(null), false);
    assert.equal(throttleAsked(throwingStorage), false);
    assert.equal(markThrottleAsked(null), false);
    assert.equal(markThrottleAsked(throwingStorage), false);

    // A device's life (the page's use): asked exactly once, whichever comes
    // first, and the answer then decides every later run. Asked means seen
    // (LB-A38): the page marks it only from the card's mounted hook, so a
    // card whose chunk failed to load (rendered: false) uses nothing up.
    const device = memoryStorage();
    let setting = null;
    let askedThisVisit = false;
    const asks = [];
    const ask = (moment, extra, { rendered = true } = {}) => {
        const asked = askedThisVisit || throttleAsked(device);
        if (!throttleQuestionDue({ moment, isMobile: true, setting, asked, ...extra })) {
            return false;
        }
        if (rendered) {
            asks.push(moment);
            askedThisVisit = true;
            markThrottleAsked(device);
        }
        return rendered;
    };
    assert.equal(ask('start', { firstRun: true }), false, 'visit 1, the first pre-start');
    assert.equal(autoThrottleFor({ isMobile: true, setting }), true, 'the first run drives with the automatic throttle');
    assert.equal(ask('silver', { beatSilver: false }), false, 'a lap slower than Сребро');
    // The second start, but the settings chunk never loads: nothing was seen.
    assert.equal(ask('start', { firstRun: false }, { rendered: false }), false, 'the card never rendered');
    assert.equal(throttleAsked(device), false, 'an unseen question is not asked');
    assert.equal(ask('start', { firstRun: false }), true, 'the next start asks it for real');
    assert.equal(ask('silver', { beatSilver: true }), false, 'never twice');
    askedThisVisit = false; // a reload: only the storage remembers
    assert.equal(ask('start', { firstRun: false }), false, 'never twice, after a reload too');
    assert.deepEqual(asks, ['start']);
    // The player drives on without answering: the automatic throttle stays.
    assert.equal(autoThrottleFor({ isMobile: true, setting }), true);
    // „Ръчна газ“ (the answer, ⚙ or the pause sheet) overrides from then on.
    setting = false;
    assert.equal(autoThrottleFor({ isMobile: true, setting }), false);

    // The other order: the first lap under Сребро comes before a second start.
    const fast = memoryStorage();
    assert.equal(throttleQuestionDue({ moment: 'silver', isMobile: true, setting: null, asked: throttleAsked(fast), beatSilver: true }), true);
    markThrottleAsked(fast);
    assert.equal(throttleQuestionDue({ moment: 'start', isMobile: true, setting: null, asked: throttleAsked(fast), firstRun: false }), false);
});

check('the question\'s cards say THROTTLE_QUESTION (their copy lives in the lazy templates)', () => {
    // The pre-start settings (the second start) and the result (the first lap
    // under Сребро) print the copy themselves, so the page chunk the lobby
    // waits for does not carry it; this keeps the two cards on firstRun.js's
    // strings. A tree without the cards (before the W3b page patch) skips.
    for (const [file, moment] of [['GamePrestartSettings.vue', 'start'], ['GameResultDialog.vue', 'silver']]) {
        const source = readFileSync(join(root, 'resources/js/Components/Game', file), 'utf8');
        const at = source.indexOf(`v-if="throttleQuestion === '${moment}'"`);
        if (at === -1) {
            console.log(`  (${file}: no question card yet; it comes with the W3b page patch)`);
            continue;
        }
        const end = source.indexOf(THROTTLE_QUESTION.note, at);
        assert.ok(end > at, `${file}: the card ends with the note`);
        const card = source.slice(at, end + THROTTLE_QUESTION.note.length);
        for (const text of [THROTTLE_QUESTION.title, THROTTLE_QUESTION[moment]]) {
            assert.ok(card.includes(`>${text}</p>`), `${file}: „${text}“`);
        }
        assert.match(card, new RegExp(`@click="answerThrottleQuestion\\(true\\)"\\s*>\\s*${THROTTLE_QUESTION.manual}\\s*<`), `${file}: the manual button`);
        assert.match(card, new RegExp(`@click="answerThrottleQuestion\\(false\\)"\\s*>\\s*${THROTTLE_QUESTION.keep}\\s*<`), `${file}: the keep button`);
    }
});

check('the question counts as asked once its card has rendered (LB-A38), never when the page only decides to show it', () => {
    // The page offers it (offerThrottleQuestion) and each lazy card marks it
    // from its mounted hook (throttleQuestionShown → markThrottleAsked), so a
    // settings or result chunk that fails to load uses nothing up. A tree
    // without the question (before the W3b page patch) skips.
    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    const body = (source, start) => {
        const at = source.indexOf(start);
        return at === -1 ? null : source.slice(at, source.indexOf('\n};\n', at));
    };
    const offer = body(page, 'const offerThrottleQuestion = ');
    if (offer === null) {
        console.log('  (Index.vue: no question yet; it comes with the W3b page patch)');
        return;
    }
    assert.doesNotMatch(offer, /markThrottleAsked\(/, 'offerThrottleQuestion must not mark it: its card may never render');
    const shown = body(page, 'const throttleQuestionShown = ');
    assert.ok(shown !== null, 'Index.vue: throttleQuestionShown');
    assert.match(shown, /throttleAskedThisVisit = true;\s*markThrottleAsked\(localStore\(\)\);/);
    assert.equal(page.split('markThrottleAsked(').length - 1, 1, 'Index.vue marks the question in throttleQuestionShown only');
    const provideAt = page.indexOf("provide('padok-game-page', {");
    assert.ok(provideAt !== -1, 'Index.vue provides the page');
    assert.match(page.slice(provideAt, page.indexOf('\n});', provideAt)), /\bthrottleQuestionShown\b/, 'provided to the cards');
    for (const [file, moment] of [['GamePrestartSettings.vue', 'start'], ['GameResultDialog.vue', 'silver']]) {
        const source = readFileSync(join(root, 'resources/js/Components/Game', file), 'utf8');
        const at = source.indexOf(`v-if="throttleQuestion === '${moment}'"`);
        assert.ok(at !== -1, `${file}: the card`);
        const opening = source.slice(source.lastIndexOf('<div', at), source.indexOf('>', at));
        assert.match(opening, /\s@vue:mounted="throttleQuestionShown"\s/, `${file}: the card marks the question once mounted`);
        assert.match(source, /const \{[^}]*\bthrottleQuestionShown\b[^}]*\} = inject\('padok-game-page'\);/, `${file}: throttleQuestionShown injected`);
    }
});

check('page-only: no imports, no DOM at load, never imported by the Game side', () => {
    const source = readFileSync(join(root, 'resources/js/game/firstRun.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /^\s*(import|export\s+\*|export\s+\{[^}]*\}\s+from)\b/m, 'no imports');
    assert.doesNotMatch(code, /\b(window|document|navigator|localStorage|sessionStorage|setTimeout|fetch)\b/);
    assertNotOnGameSide('firstRun');
});

/**
 * Game.js and every module under resources/js/game must not import a
 * page-only module: it would pull page code into the lazy Game chunk.
 */
function assertNotOnGameSide(name) {
    const dir = join(root, 'resources/js/game');
    const pattern = new RegExp(`['"\`][^'"\`\\n]*\\/${name}(?:\\.js)?['"\`]`);
    for (const file of readdirSync(dir).filter((entry) => entry.endsWith('.js'))) {
        const imports = pattern.test(readFileSync(join(dir, file), 'utf8'));
        assert.equal(imports, false, `resources/js/game/${file} must not import the page-only ${name}.js`);
    }
}

console.log(`First run: ${checks} checks passed.`);
