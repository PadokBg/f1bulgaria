/**
 * Чистата симулация на играта: повърхности, фиксирана стъпка, връщане
 * на пистата, хронометър/сектори — И записът на входа.
 *
 * Извадена от Game.js нарочно: файлът няма three.js/DOM зависимости, така че
 * СЪЩИЯТ код тича в браузъра (играта) и в Node (сървърната валидация на
 * обиколките — scripts/game/validate-lap.mjs). Обиколка = запис на входа +
 * начално състояние; повторното изпълнение възпроизвежда времето.
 *
 * Детерминизъм: физиката е чиста функция с фиксирана стъпка; повърхностите
 * (кербове/чакъл/банкинг/ширина) се извеждат детерминирано от данните на
 * пистата + конфига; входът се КВАНТУВА преди употреба (виж tick), така че
 * записаното е точно каквото е играно.
 *
 * The replay must be BIT-EXACT across engines (browser live, Node on the
 * server): there is no "almost". One ulp of difference at any tick either
 * vanishes or grows into a different run — a race bot re-decides every tick.
 * So the deterministic path (this file, physics.js, collisions.js, race.js,
 * autopilot.js, track.js) uses only + − × / √, floor/round and comparisons;
 * trigonometry goes through dmath.js, never Math.sin/cos/tan/atan2/hypot/pow,
 * whose results differ between Chrome, Firefox and Node versions.
 * dmath-selftest.mjs guards the sources and, with --gpu, compares replays
 * between headless Chrome and Node.
 */

import { speedPlanFor } from './autopilot.js';
import { circuitFor } from './circuits.js';
import { CIRCLE_RADIUS, HALF_LENGTH, resolveWallContact } from './collisions.js';
import { datan2, dcos, dsin } from './dmath.js';
import { CAR, FIXED_DT, createCarState, step } from './physics.js';
import { bankAt, findKerbRanges, prepareTrack, projectOnTrack } from './track.js';

/** Версия на симулацията — записва се в трейса; при промяна в физиката или
 *  повърхностите се вдига и сървърът знае, че стари трейсове не се повтарят.
 *  v2: излизането от пистата вече не пуска автоматично връщане (времето
 *  тече, обиколката се инвалидира); наказателният рестарт от старта отпадна.
 *  v3: физиката пази изгладеното положение на педалите и новия модел на
 *  гумите/повърхностите; snapshot-ът ги носи, за да остане replay-ят точен.
 *  v4: forgiving track limits — a lap is invalidated only by an excursion
 *  past TRACK_LIMIT_MARGIN that gained time (a cut: more than
 *  CLEAR_GAIN_SECONDS at once, or LAP_LIMIT_GAIN_BUDGET over a lap), not by
 *  leaving the asphalt as such; surface physics unchanged. A solo run starts
 *  at rest on the final straight (SOLO_SPAWN) and its trace is recorded from
 *  there (start = {spawn}), so the server derives the start instead of
 *  trusting a client snapshot. The first lap armed from the spawn is valid
 *  only after a direct run-up (SOLO_RUNUP): a U-turn for a flying start is
 *  'runup'. Trigonometry is dmath.js, so replays are bit-exact across
 *  engines. The verdict reads autopilot.js speedPlanFor: changing PLANNER,
 *  the racing line, LIMIT_REFERENCE_PACE, SOLO_SPAWN or SOLO_RUNUP needs a
 *  bump too (track-limits-selftest and solo-spawn-selftest pin them).
 *  Still v4 (W3, unreleased, no SIM 4 record on prod): the inside-cut rule
 *  (INSIDE_CUT_OPEN, INSIDE_CUT_METRES, INSIDE_LAP_BUDGET_METRES), the
 *  wall-stuck recovery (WALL_STUCK_WINDOW) and the excursion's span
 *  (LIMIT_SPAN_OPEN) with its own thresholds (SPAN_CLEAR_GAIN_SECONDS,
 *  SPAN_LAP_GAIN_BUDGET) joined it in place, and the reference moved to
 *  LIMIT_REFERENCE_PACE 1 (LB-A51). */
export const SIM_VERSION = 4;

/** Брой сектори на обиколка, както в истинската Формула 1. */
export const SECTORS = 3;

/** Продължителност на връщането на пистата (брояч 3-2-1), в тикове. */
const RECOVER_TICKS = 360; // 3 s при 120 Hz

/**
 * Track limits, metres past the half width measured at the car's centre.
 * The white line sits ~0.02 m inside the asphalt edge, the outer tyre edge is
 * ~0.89 m from the centre and a kerb is 1.1 m wide: 2.0 m therefore allows
 * all four wheels past the line by up to one kerb width.
 */
export const TRACK_LIMIT_MARGIN = 2.0;

/** Consecutive ticks back within the margin that close an excursion (0.1 s),
 *  so a zig-zag along the limit counts as one episode. */
export const LIMIT_REJOIN_TICKS = 12;

/** The span of an excursion past the margin, metres past the half width: the
 *  legal track's edge (a kerb counts as track up to here, see onTrack). A cut
 *  at full throttle makes most of its gain on the way out and back in,
 *  between the kerb and the margin, where the margin's own clock does not
 *  run; so the excursion is also timed from where the car left the legal
 *  track to where it is back within it (W3, LB-A12), with the same reference
 *  and its own thresholds (SPAN_CLEAR_GAIN_SECONDS), and judged only if it
 *  went past TRACK_LIMIT_MARGIN. */
export const LIMIT_SPAN_OPEN = 1.15;

/** An excursion is a cut only when it gained more than this many seconds. */
export const CLEAR_GAIN_SECONDS = 0.2;

/** Floor for the verdict's reference speed, m/s: a crawl through the run-off
 *  must not turn a few metres of centreline into a huge "gain". */
const LIMIT_MIN_REFERENCE_SPEED = 5;

/** Pace of the speed plan (autopilot.js) an excursion is timed against.
 *  1 since W3 (LB-A51, was 1.2): the bots' own plan at full pace: the lowest
 *  of 1.0, 1.1 and 1.2 that cuts no honest lap, so a cut past the margin is
 *  timed against what a car on the track can do there, not against a plan
 *  that grips harder than the car. Part of the rule: changing it (or PLANNER)
 *  needs a SIM_VERSION bump. */
export const LIMIT_REFERENCE_PACE = 1;

/** Forgiven excursions' positive gains a single lap may add up to, seconds;
 *  past it the lap is cut (see #judgeLimitEpisode). Honest driving stays far
 *  below: the worst novice/wobble/overdrive lap over all 24 tracks sums 0.16. */
export const LAP_LIMIT_GAIN_BUDGET = 0.4;

/** The span verdict's own thresholds, seconds (W3, LB-A51): timed over its
 *  span, an excursion past TRACK_LIMIT_MARGIN is a cut once it gained
 *  anything against the reference, at once or over the lap. The margin
 *  episode keeps CLEAR_GAIN_SECONDS and LAP_LIMIT_GAIN_BUDGET: a car that
 *  slides wide gains a little past the margin and loses it again on the way
 *  back, and its span nets that out. */
export const SPAN_CLEAR_GAIN_SECONDS = 0;
export const SPAN_LAP_GAIN_BUDGET = 0;

/**
 * Inside cuts (W3.2). On the inside of a corner (its kerb side, see
 * findKerbRanges) the limit is the line itself, not the 2.0 m margin: an
 * inside excursion opens once the car's centre is this far past the edge,
 * all four wheels past the line (half the car is 0.89 m), and closes after
 * LIMIT_REJOIN_TICKS back within it. It is judged by the distance it saved
 * against the limit line, the shortest path a legal car can drive there:
 * the limit line's length between where the car crossed it and where it
 * crossed back, minus the car's own path. A kerb clipped at the apex saves
 * centimetres; a shortcut across the infield saves metres.
 */
export const INSIDE_CUT_OPEN = 0.9;

/** An inside excursion that saved at least this many metres is a cut. The
 *  worst honest excursion (wobbling novices, the autopilot 0.75–1.18, over
 *  all 24 tracks) saves 1.21 m; riding a whole kerb at its outer edge
 *  (half + 1.15, still track) 0.67 m at most. */
export const INSIDE_CUT_METRES = 2.0;

/** Forgiven inside savings a lap may add up to, metres; past it the lap is
 *  cut (reason 'limits'), like LAP_LIMIT_GAIN_BUDGET: shaving every apex just
 *  under the threshold is cutting too. Kerb use stays legal: every kerb of a
 *  lap ridden at its outer edge sums 3.4 m at most, the worst honest lap
 *  3.8 m; two wheels on the grass past every kerb (half + 1.5) sums 2.8–7.9. */
export const INSIDE_LAP_BUDGET_METRES = 6;

/** An inside excursion's centreline position follows the projection at
 *  most this many times as fast as the car's own path. On the limit line
 *  inside the tightest corner it moves 2.6 times as fast (Albert Park,
 *  1/(1 − 0.084 · 7.4)); beyond that the jump is the projection's: deep
 *  inside a sharp vertex of the raw points (38° at one point) the nearest
 *  centreline point locks 2–3 points ahead for a dozen ticks, with a lateral
 *  that reads "back within the line". The position catches up as soon as
 *  the projection is plausible again, so nothing a real shortcut gains is
 *  lost, only delayed. */
const INSIDE_PROGRESS_LIMIT = 10;

/** Per-track cumulative reference time, seconds from the line to each point. */
const REFERENCE_TIMES = new WeakMap();

/** Per-track cumulative inner limit-line length, metres (insideLimitFor). */
const INSIDE_LIMITS = new WeakMap();

/** Закъсал: толкова дълго извън пистата под STUCK_SPEED → връщане. Играч,
 *  който се измъква сам, никога не го вижда — времето просто си тече. */
const STUCK_TICKS = 210; // 1.75 s
const STUCK_SPEED = 3.5; // m/s

/** W3.3: a car is also stuck when it stays under STUCK_SPEED and within
 *  WALL_ESCAPE_METRES of one spot for STUCK_TICKS, from a tick at most this
 *  many ticks after a wall contact, on or off the track: a street circuit's
 *  kerb counts as track right up to the wall, so a nose pinned against it never
 *  ran the off-track clock above. The clock measures being stuck, not being
 *  slow: it runs on whether or not the contacts do (a car stopped against the
 *  wall touches it no more) and whatever the pedals, but a car that gets up to
 *  STUCK_SPEED or leaves the spot is getting away, and the clock stops (the
 *  next contact starts it from where the car is then). A car with its wheel
 *  straight, still touching the wall, is being pushed along it, not getting
 *  away: leaving the spot does not stop the clock then. */
const WALL_STUCK_WINDOW = 60; // 0.5 s

/** How far from the spot where the wall-stuck clock started counts as getting
 *  away. The clock's spot is at most this far from every position of the last
 *  STUCK_TICKS, so a steering car that moved this far in that time is not stuck. */
const WALL_ESCAPE_METRES = 1.5;

/** A steering car can scrape along a wall without ever getting off it: this
 *  long under STUCK_SPEED with a contact in every WALL_STUCK_WINDOW is stuck
 *  too, however far it scraped. Long enough to steer out first: from a push,
 *  full lock takes the car up to STUCK_SPEED and off the wall in about 2 s
 *  (wall-pin-bench). */
const WALL_SCRAPE_TICKS = 600; // 5 s

/** wallPinned (the client's wall hint) after this long on either wall-stuck
 *  clock, before its recovery. */
const WALL_PINNED_TICKS = 60; // 0.5 s

/** After a cut: ticks of cooldown before crossing the line may arm a VALID
 *  lap. Stops a cut final chicane on the out-lap from carrying free speed
 *  onto the start straight. Counts down only on ticks within the margin. */
const CUT_COOLDOWN = 600; // 5 s

/**
 * Solo spawn on the final straight: the out-lap is a short run to the line
 * instead of a full lap. targetMetres before the line, but at least
 * afterExitMetres past the last corner's exit (curvature above
 * exitCurvature) and never closer than minBeforeLineMetres to the line.
 * The server replays every solo lap from this point, so a change here needs
 * a SIM_VERSION bump.
 */
export const SOLO_SPAWN = Object.freeze({
    targetMetres: 320,
    afterExitMetres: 40,
    minBeforeLineMetres: 150,
    exitCurvature: 0.008,
});

/**
 * A solo lap is timed from the line, but its run-up from the spawn is free:
 * a player who U-turns, drives the wrong way and U-turns again crosses the
 * line with a flying start. So the first lap armed from the spawn is valid
 * only when the run-up was direct: the car drove at most backMetres the
 * wrong way along the centreline (wobble and projection noise stay far
 * below) and was never more than behindMetres behind the spawn (a stuck
 * recovery's teleport counts for this one, not for backMetres). Any later
 * arm in the same run follows a detour across the line and is never valid.
 */
export const SOLO_RUNUP = Object.freeze({
    backMetres: 15,
    behindMetres: 10,
});

/** A curvature range shorter than this is noise, not a corner. */
const SOLO_SPAWN_MIN_CORNER_METRES = 10;

/** Таван на точките „излизания" в HUD-а (само индикатор, без наказание). */
export const MAX_WARNINGS = 3;

/** Земно ускорение, m/s² — същата SI стойност като във physics.js. */
const GRAVITY = 9.81;

/** Под този праг изгладената DEM кривина е остатъчен шум, не осезаем релеф. */
const VERTICAL_CURVATURE_DEAD_ZONE = 0.0012;

/** Болидът остава залепен за трасето: билото не занулява, а компресията не
 *  умножава безкрайно сцеплението при шумна височинна проба. */
const MIN_LOAD_FACTOR = 0.25;
const MAX_LOAD_FACTOR = 1.8;

/** Период на назъбването на керба, метри — споделен с визуалния ритъм. */
const KERB_PERIOD = 0.9;

/** Под тази скорост без педал държим колата на място върху наклон. */
const HILL_HOLD_SPEED = 0.3;

/** Задържаме сигнала достатъчно за един 30 Hz render кадър при симулация 120 Hz. */
const WALL_HIT_HOLD_TICKS = 4;

/** Метри ПРЕДИ мястото на излизане, на които връщаме колата. */
const RECOVER_LOOKBACK = 25;

/** Дял от скоростта, с който пускаме колата след връщане. */
const RECOVER_SPEED_FACTOR = 0.6;

/** Кадри за ghost/реплей: на всеки колко ОТБРОЕНИ тика пазим позиция.
 *  Споделена с Game.js (духът индексира кадрите по нея). */
export const FRAME_EVERY = 2;

/** Таван на записа: покрива 20-минутния таван на lap_ms на сървъра плюс
 *  резервите за броячи/гейтове. Под него никоя приемлива обиколка не се
 *  режe — отрязан трейс би направил честен бавен играч на „измамник".
 *  A solo trace also holds the run-up from the spawn (5–9 s). */
const MAX_TRACE_TICKS = 150000;

/**
 * @typedef {object} LapTrace
 * @property {number} v          SIM_VERSION
 * @property {object} start      Solo: {spawn: soloSpawnIndex(track)}, the inputs
 *           start at rest on the spawn (see replaySoloTrace). Otherwise the
 *           state snapshot at the line (restoreForReplay; not accepted by the
 *           server).
 * @property {Uint8Array} inputs 2 байта на тик: волан (Int8+128) + флагове
 */

/**
 * Създава симулация за писта + стил. Викащият чете публичните полета за
 * HUD/рендер; всичко се мутира само от tick()/reset().
 *
 * @param {import('./track.js').Track} track  Вече минал през prepareTrack
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {Simulation|null} [shared] Симулация на СЪЩАТА писта, чиито
 *        повърхностни таблици (кербове/run-off) да се преизползват — AI
 *        съперниците не преизчисляват идентичните сканове на кривината.
 */
export function createSim(track, circuit, shared = null) {
    return new Simulation(track, circuit, shared);
}

/**
 * Удобство за сървъра: от суровия JSON на пистата до готова симулация.
 *
 * @param {object} trackData Съдържанието на {slug}.json
 */
export function createSimFromData(trackData) {
    const circuit = circuitFor(trackData.slug);

    return new Simulation(prepareTrack(trackData, circuit), circuit);
}

class Simulation {
    constructor(track, circuit, shared = null) {
        this.track = track;
        this.circuit = circuit;

        // Повърхности по ред от осевата линия: кербове (яздят се, с вибрация)
        // и run-off зони (чакълът дърпа истински, тревата — както досега).
        // Таблиците са чисто четими след построяване → при подадена сестринска
        // симулация (същата писта) се споделят, вместо да се сканира повторно.
        if (shared !== null) {
            this.kerbSide = shared.kerbSide;
            this.runoffSide = shared.runoffSide;
        } else {
            this.kerbSide = new Int8Array(track.count);
            for (const range of findKerbRanges(track)) {
                for (let r = range.from; r <= range.to; r++) {
                    this.kerbSide[((r % track.count) + track.count) % track.count] = range.side;
                }
            }

            // Битови флагове (1 = зона отдясно/+1, 2 = отляво/-1): в шикан
            // двете страни имат чакъл на съседни редове.
            this.runoffSide = new Uint8Array(track.count);
            if (circuit.runoff !== 'none') {
                for (const range of runoffRanges(track)) {
                    const bit = range.side < 0 ? 1 : 2; // зоната е от -side страната
                    for (let r = range.from; r <= range.to; r++) {
                        this.runoffSide[((r % track.count) + track.count) % track.count] |= bit;
                    }
                }
            }
        }

        this.runoffPhysics =
            circuit.runoff === 'gravel'
                ? { gripFactor: 0.28, drag: 13 }
                : circuit.runoff === 'asphalt'
                    ? { gripFactor: 0.75, drag: 3.5 }
                    : null;

        this.state = createCarState(track);
        this.surface = { height: track.ys[0], gradient: track.gradient[0], bank: 0 };
        this.trackIndexHint = null;
        this.offSurface = null; // 'gravel' | 'asphalt' | 'grass' | null
        this.onKerb = false;

        // AI съперниците (Game.js) карат в собствени симулации, чиито обиколки
        // никого не интересуват — флагът спира записа им (памет за нищо).
        this.recordEnabled = true;

        // The solo spawn of the last reset, or null (line start, race grid).
        // While set, the trace runs from the spawn, not from the arm.
        this.spawnIndex = null;

        // The solo run-up from the spawn to the first arm (see SOLO_RUNUP),
        // reused across resets. position: signed centreline metres from the
        // spawn; back: metres driven the wrong way; armed: the run has
        // already armed a lap.
        this._runup = {
            active: false,
            armed: false,
            prevDistance: 0,
            position: 0,
            minPosition: 0,
            back: 0,
        };

        // Старт от решетката (състезание): колата стои ЗАД линията и първото
        // пресичане е потеглянето, не начало на летяща обиколка — прескача се,
        // за да е обиколка 1 бойна, а хронометрираната да тръгва на скорост
        // (сравнима с класацията). Game го сеща след нареждане на решетката.
        this.gridCrossingsToSkip = 0;

        // Преизползвани обекти — нула алокации на тик.
        this._projection = {};
        this._wallProjections = [{}, {}];
        this._input = { steer: 0, throttle: 0, brake: 0 };
        this._stepOptions = { onKerb: false, kerbPhase: 0, loadFactor: 1, bankAccel: 0 };
        this._simTick = 0;
        this._wallHitHold = 0;

        this.bestLapTicks = null;
        this.lastLapTicks = null;
        this.lastSectors = [null, null, null];

        // The one track-limits excursion tracker, reused for every episode
        // (zero allocations per tick). See #trackLimitsTick.
        this._limits = {
            open: false,
            judged: false,
            entrySpeed: 0,
            prevDistance: 0,
            prevReferenceTime: 0,
            advance: 0,
            referenceTime: 0,
            ticks: 0,
            rejoinTicks: 0,
            startProgress: 0,
            // Went past the margin (always, for this tracker).
            pastMargin: false,
            // The span only: the forgiven gains the margin's verdicts inside it
            // already added to the lap's budget.
            forgiven: 0,
        };
        // The same excursion over its span (LIMIT_SPAN_OPEN), the same fields.
        this._span = { ...this._limits };
        this._referenceTimes = referenceTimesFor(track);
        // The last verdict, for tests and diagnostics (reused, never replaced).
        // Its readers look once per tick and rely on one contract:
        // max(geometricGain, referenceGain) is the verdict's gain; above
        // CLEAR_GAIN_SECONDS a clear cut, otherwise, when positive, exactly what
        // the verdict added to lapGain, so a lap's forgiven gains sum to lapGain.
        // A span verdict therefore reports its gains net of what earlier
        // verdicts of its excursion reported, and a span judgement that neither
        // adds nor cuts is no verdict (see #judgeLimitEpisode).
        this.limitVerdict = {
            geometricGain: 0,
            referenceGain: 0,
            advance: 0,
            seconds: 0,
            progress: 0,
            // The lap's sum of forgiven gains including this verdict's.
            lapGain: 0,
            // cut because lapGain passed LAP_LIMIT_GAIN_BUDGET (reason 'limits').
            overBudget: false,
            cut: false,
            // judged over the excursion's span (LIMIT_SPAN_OPEN), not the margin's
            span: false,
            serial: 0,
        };

        // The one inside-cut tracker (INSIDE_CUT_OPEN), reused for every
        // episode; every field but open and judged is set when one opens.
        // param: the car's centreline position in points, tracking the
        // projection (unwrapped from the entry) at most INSIDE_PROGRESS_LIMIT
        // times as fast as the driven path; exitSaved: the saving where it
        // crossed back (a rejoin that LIMIT_REJOIN_TICKS confirm ends the
        // excursion there).
        this._inside = {
            open: false,
            judged: false,
            side: 0,
            entry: 0,
            param: 0,
            path: 0,
            prevX: 0,
            prevZ: 0,
            exitSaved: 0,
            rejoinTicks: 0,
            depth: 0,
            startProgress: 0,
        };
        this._insideLimits = insideLimitFor(track);
        // The last inside verdict (reused): metres saved, the deepest point
        // past the edge, the lap's sum of forgiven savings including this one.
        this.insideVerdict = {
            saved: 0,
            depth: 0,
            lapSaved: 0,
            overBudget: false,
            cut: false,
            serial: 0,
        };

        this.#resetLapState();
    }

    /**
     * Връща колата на стартовата линия.
     *
     * @param {boolean} keepRecords Дали рекордът да се запази
     * @param {number|null} spawnIndex Solo only: place the car at rest on this
     *        centreline index (soloSpawnIndex) instead of the line. The lap is
     *        still timed from the line, but its trace is recorded from here
     *        (start = {spawn}): the server replays the run-up too and so never
     *        takes a start state from the client (validate-lap.mjs).
     */
    reset(keepRecords = true, spawnIndex = null) {
        if (
            spawnIndex !== null &&
            (!Number.isInteger(spawnIndex) || spawnIndex < 0 || spawnIndex >= this.track.count)
        ) {
            throw new RangeError(`Invalid spawn index ${spawnIndex} for ${this.track.count} points`);
        }

        // Мутира се НА МЯСТО: Game държи живи референции към state/surface
        // (avoidance списъци, контакти, рендер) — подмяна на обекта ги
        // превръща в замразени „фантоми".
        Object.assign(this.state, createCarState(this.track));
        this.surface.height = this.track.ys[0];
        this.surface.gradient = this.track.gradient[0];
        this.surface.bank = 0;
        this.trackIndexHint = null;
        this.offSurface = null;
        this.onKerb = false;
        this._simTick = 0;
        this._wallHitHold = 0;

        if (!keepRecords) {
            this.bestLapTicks = null;
            this.lastLapTicks = null;
            this.lastSectors = [null, null, null];
        }

        this.#resetLapState();
        this.spawnIndex = spawnIndex;
        this.#startRunup(spawnIndex);

        if (spawnIndex !== null) {
            this.#placeAtSpawn(spawnIndex);
            if (this.recordEnabled) {
                this.recording = true;
                this.recStart = { spawn: spawnIndex };
            }
        }
    }

    /**
     * Една стъпка на симулацията (FIXED_DT). Входът се квантува ТУК — така
     * записаното е точно каквото е играно, и повторението е идентично.
     *
     * @param {{steer: number, throttle: number, brake: number}} rawInput
     * @returns {null|{type: 'finished', lapMs: number, sectorsMs: Array<number|null>,
     *          valid: boolean,
     *          invalidation: null|{progress: number, reason: 'cut'|'limits'|'start'|'runup'},
     *          lapTicks: number, trace: LapTrace|null,
     *          frames: Float32Array|null}}
     */
    tick(rawInput) {
        const input = quantizeInput(rawInput, this._input);
        this._simTick++;

        // wallHit е презентационен изход: задържа се четири физични тика, за
        // да не бъде пропуснат между два render кадъра, после се изчиства.
        if (this._wallHitHold > 1) {
            this._wallHitHold--;
        } else {
            this._wallHitHold = 0;
            this.state.out.wallHit = null;
        }

        // Запис: всеки тик от летящата обиколка (вкл. броячите на връщане —
        // повторението ги възпроизвежда само, но тиковете трябва да са 1:1).
        // Прелее ли таванът, ЦЕЛИЯТ запис пада (не отрязан — отрязан трейс не
        // се преиграва докрай и би минал за фалшификат).
        if (this.recording) {
            if (this.recInputs.length >= MAX_TRACE_TICKS * 2) {
                this.recording = false;
                this.recInputs = [];
                this.recFrames = [];
                this.recStart = null;
            } else {
                pushTraceInput(this.recInputs, input);
            }
        }

        // Връщане на пистата: колата стои на респ. точката, брои 3-2-1.
        if (this.recovering) {
            this.recoverTicks--;
            if (this.recoverTicks <= 0) {
                this.#completeRecovery();
            }
            return null;
        }

        const projection = projectOnTrack(
            this.track,
            this.state.x,
            this.state.z,
            this.trackIndexHint,
            this._projection
        );
        this.trackIndexHint = projection.index;

        // Банкингът накланя платното: височината под колата зависи и от
        // страничното отместване; интерполиран между точките (bankAt).
        const bank = bankAt(this.track, projection.index, projection.along);
        this.surface.height = projection.height - projection.lateral * bank;
        this.surface.gradient = projection.gradient;
        this.surface.bank = bank;

        // Кербовете се броят за трасе (реалните track limits): пълно сцепление
        // + вибрация, без предупреждения. Извън тях повърхността определя
        // наказанието — чакълът е капан, асфалтовият апрон прощава.
        const half = this.track.halfWidths[projection.index];
        const absLateral = Math.abs(projection.lateral);
        const lateralSide = projection.lateral > 0 ? 1 : -1;
        const strictlyOn = absLateral < half;
        const kerbHere = this.kerbSide[projection.index] === lateralSide;
        const onTrack = strictlyOn || (kerbHere && absLateral < half + 1.15);

        let offRoad = null;
        if (!onTrack) {
            const zoneBit = lateralSide > 0 ? 1 : 2;
            if (
                this.runoffPhysics &&
                (this.runoffSide[projection.index] & zoneBit) !== 0 &&
                absLateral < half + 8
            ) {
                offRoad = this.runoffPhysics;
                this.offSurface = this.circuit.runoff;
            } else {
                this.offSurface = 'grass';
            }
        } else {
            this.offSurface = null;
        }
        this.onKerb = onTrack && kerbHere && absLateral > half - 0.45;

        // Track limits are judged separately from the surface physics above:
        // leaving the asphalt still slows the car, but only an excursion past
        // the margin that gained time (a cut) costs the lap or a race penalty.
        const beyondLimits = absLateral > half + TRACK_LIMIT_MARGIN;
        this.beyondLimits = beyondLimits;
        this.#trackLimitsTick(beyondLimits, absLateral > half + LIMIT_SPAN_OPEN, projection.distance);
        this.#insideCutTick(projection, half);
        if (this._runup.active) {
            this.#runupTick(projection.distance);
        }

        if (onTrack) {
            this.offTrackTicks = 0;
            this.#rememberSafeState(projection.index);
        } else {
            this.offTrackTicks++;

            // Връщане на пистата САМО при закъсване (заровен в чакъла, опрян
            // в стена) — който може, се измъква сам.
            if (
                this.offTrackTicks > STUCK_TICKS &&
                Math.abs(this.state.vForward) < STUCK_SPEED &&
                this.phase !== 'finished'
            ) {
                this.#beginRecovery();
                return null;
            }
        }

        // Pinned against a wall, on the track or off it (WALL_STUCK_WINDOW):
        // slow and in one spot since a tick right after a contact, or slow
        // and still scraping along it.
        const spotX = this.state.x - this._wallStuckX;
        const spotZ = this.state.z - this._wallStuckZ;
        const touching = this._simTick - this._wallContactTick <= WALL_STUCK_WINDOW;
        if (Math.abs(this.state.vForward) >= STUCK_SPEED) {
            this.wallStuckTicks = 0;
            this.wallScrapeTicks = 0;
        } else {
            this.wallScrapeTicks = touching ? this.wallScrapeTicks + 1 : 0;
            if (this.wallStuckTicks > 0 && (spotX * spotX + spotZ * spotZ < WALL_ESCAPE_METRES * WALL_ESCAPE_METRES || (touching && input.steer === 0))) {
                this.wallStuckTicks++;
            } else {
                this.wallStuckTicks = touching ? 1 : 0;
                this._wallStuckX = this.state.x;
                this._wallStuckZ = this.state.z;
            }
        }
        if ((this.wallStuckTicks > STUCK_TICKS || this.wallScrapeTicks > WALL_SCRAPE_TICKS) && this.phase !== 'finished') {
            this.#beginRecovery();
            return null;
        }

        // Банкираният завой носи реално повече странична хватка.
        const bankGrip = 1 + Math.min(0.35, Math.abs(bank) * 1.1);

        // Нормалният товар от релефа е N/(m·g) = 1 + v²·κᵥ/g. Мъртвата зона
        // премахва остатъчния шум от DEM на равните писти; таваните държат
        // аркадния модел стабилен при връх/компресия с висока скорост.
        const rawVerticalCurvature = sampleCyclic(
            this.track.vertCurv,
            projection.index,
            projection.along,
            this.track.spacing,
            this.track.count
        );
        const verticalCurvature =
            Math.abs(rawVerticalCurvature) < VERTICAL_CURVATURE_DEAD_ZONE
                ? 0
                : rawVerticalCurvature;
        const speedSq = this.state.vForward * this.state.vForward;

        const stepOptions = this._stepOptions;
        stepOptions.onKerb = this.onKerb;
        const kerbTurns = projection.distance / KERB_PERIOD;
        stepOptions.kerbPhase = kerbTurns - Math.floor(kerbTurns);
        stepOptions.loadFactor = Math.max(
            MIN_LOAD_FACTOR,
            Math.min(MAX_LOAD_FACTOR, 1 + (speedSq * verticalCurvature) / GRAVITY)
        );
        // bank > 0 сваля +нормалата (дясно), а +vLateral е наляво: знакът е −.
        stepOptions.bankAccel = (-GRAVITY * bank) / Math.sqrt(1 + bank * bank);
        this.state.out.kerbSide = this.onKerb ? lateralSide : 0;

        // Без отделен съединител/ръчна спирачка гравитацията би потеглила
        // болида назад още на стартова решетка с лек наклон. Под прага за
        // пълно спиране и без команда от педалите държим надлъжната ос.
        const hillHold =
            Math.abs(this.state.vForward) < HILL_HOLD_SPEED &&
            input.throttle === 0 &&
            input.brake === 0;
        const longitudinalGradient = hillHold ? 0 : projection.gradient;

        step(
            this.state,
            input,
            FIXED_DT,
            onTrack,
            longitudinalGradient,
            offRoad,
            bankGrip,
            stepOptions
        );
        if (hillHold && this.state.vForward < 0) {
            this.state.vForward = 0;
        }
        this.#resolveWalls();

        return this.#updateLapTiming(projection);
    }

    // ── Вътрешни ─────────────────────────────────────────────────────────

    /**
     * Проверява двата кръга на болида срещу стените след интегрирането на
     * позицията. Разрешава само най-дълбокото проникване за тика, за да няма
     * два противоречиви импулса при нос/задница върху различни редове.
     */
    #resolveWalls() {
        const state = this.state;
        const sinH = dsin(state.heading);
        const cosH = dcos(state.heading);
        let deepest = null;

        for (let c = 0; c < 2; c++) {
            const circleSign = c === 0 ? 1 : -1;
            const circleX = state.x + sinH * HALF_LENGTH * circleSign;
            const circleZ = state.z + cosH * HALF_LENGTH * circleSign;
            const projection = projectOnTrack(
                this.track,
                circleX,
                circleZ,
                this.trackIndexHint,
                this._wallProjections[c]
            );
            const rightWall = sampleCyclic(
                this.track.wallRight,
                projection.index,
                projection.along,
                this.track.spacing,
                this.track.count
            );
            const leftWall = sampleCyclic(
                this.track.wallLeft,
                projection.index,
                projection.along,
                this.track.spacing,
                this.track.count
            );
            const rightDepth = projection.lateral + CIRCLE_RADIUS - rightWall;
            const leftDepth = -projection.lateral + CIRCLE_RADIUS - leftWall;

            if (rightDepth > 0 && (deepest === null || rightDepth > deepest.depth)) {
                deepest = {
                    depth: rightDepth,
                    pushX: -this.track.nx[projection.index],
                    pushZ: -this.track.nz[projection.index],
                    circleSign,
                };
            }
            if (leftDepth > 0 && (deepest === null || leftDepth > deepest.depth)) {
                deepest = {
                    depth: leftDepth,
                    pushX: this.track.nx[projection.index],
                    pushZ: this.track.nz[projection.index],
                    circleSign,
                };
            }
        }

        if (deepest === null) {
            return;
        }

        // Any contact can start the wall-stuck clock (WALL_STUCK_WINDOW),
        // also one without closing speed (the car rotating into the wall).
        this._wallContactTick = this._simTick;

        const impulse = resolveWallContact(
            state,
            sinH,
            cosH,
            deepest.pushX,
            deepest.pushZ,
            deepest.depth,
            deepest.circleSign
        );

        if (impulse > 0) {
            state.out.wallHit = {
                impulse,
                nx: deepest.pushX,
                nz: deepest.pushZ,
                tick: this._simTick,
            };
            this._wallHitHold = WALL_HIT_HOLD_TICKS;
        }
    }

    #resetLapState() {
        this.lapTicks = 0;
        this.sectorsVisited = new Array(SECTORS).fill(false);
        this.lastProgress = 0;
        // 'formation' (загряваща) → 'flying' (квалификационната) → 'finished'.
        this.phase = 'formation';
        this.lapValid = true;
        this.sectorTicks = new Array(SECTORS).fill(null);
        this.currentSector = 0;

        this.gridCrossingsToSkip = 0;
        this.recovering = false;
        this.recoverTicks = 0;
        this.recoverReleaseSpeed = 0;
        this.recoverResumeSpeed = 0;
        this.recoverTarget = null;
        this.offTrackTicks = 0;
        this.cutCooldown = 0;
        this.warnings = 0;
        // Cuts since reset (race.js charges one penalty each). Unlike
        // warnings they are not zeroed between laps: the race penalty covers
        // the whole distance.
        this.excursions = 0;
        // Track limits outputs: beyond the margin this tick (HUD), and why
        // the current lap is invalid ({progress, reason: 'cut'|'limits'|
        // 'start'|'runup'}; 'runup' = solo, see SOLO_RUNUP).
        this.beyondLimits = false;
        this.invalidation = null;
        this.lapLimitGain = 0;
        this.#closeLimitEpisode();
        this.#closeLimitEpisode(this._span);
        // The lap's sum of forgiven inside savings (INSIDE_LAP_BUDGET_METRES).
        this.lapInsideSaved = 0;
        this.#closeInsideCut();
        // Wall-stuck clock (WALL_STUCK_WINDOW): no contact yet.
        this._wallContactTick = -WALL_STUCK_WINDOW - 1;
        this.wallStuckTicks = 0;
        this.wallScrapeTicks = 0;
        this._wallStuckX = 0;
        this._wallStuckZ = 0;
        this.timerGated = false;
        this.gateDistance = 0;
        this.safeState = this.#safeStateAt(0, 0);
        // Рендерът да не интерполира през телепорт.
        this.snapRender = false;

        // Запис на летящата обиколка (входове + кадри за ghost/реплей).
        this.recording = false;
        this.recInputs = [];
        this.recFrames = [];
        this.recStart = null;
    }

    /**
     * Въоръжава хронометъра за нова летяща обиколка и стартира записа: пълен
     * снапшот на състоянието + чисти буфери. Повторението тръгва оттук.
     *
     * @param {number} sector
     */
    #armFlyingLap(sector) {
        // An excursion still open at the line is judged on what it has gained
        // so far; a cut sets cutCooldown and so poisons this lap. The tracker
        // then restarts from nothing, exactly like restoreForReplay's fresh
        // simulation, so the start snapshot needs no tracker fields.
        this.#judgeLimitEpisode(false);
        this.#judgeLimitEpisode(false, this._span);
        this.#closeLimitEpisode();
        this.#closeLimitEpisode(this._span);
        this.lapLimitGain = 0;
        // The inside tracker likewise: judged on what it saved so far, then
        // restarted from nothing.
        this.#judgeInsideCut(false);
        this.#closeInsideCut();
        this.lapInsideSaved = 0;

        this.lapTicks = 0;
        // Обиколка, тръгнала след прясно срязване (вкл. срязан последен
        // шикан в предишната), е невалидна от раждането си — иначе изходната
        // скорост от срязването е подарък за класацията.
        this.lapValid = this.cutCooldown === 0;
        this.invalidation = this.lapValid ? null : { progress: 0, reason: 'start' };
        // Solo: only a direct run-up from the spawn may arm a valid lap (a
        // cut before the line keeps its own, earlier reason).
        if (this.spawnIndex !== null) {
            const direct = this.#runupWasDirect();
            this._runup.armed = true;
            this._runup.active = false;
            if (!direct && this.lapValid) {
                this.lapValid = false;
                this.invalidation = { progress: 0, reason: 'runup' };
            }
        }
        this.sectorsVisited = new Array(SECTORS).fill(false);
        this.sectorsVisited[sector] = true;
        this.sectorTicks = new Array(SECTORS).fill(null);
        this.currentSector = sector;
        this.timerGated = false;

        // Solo: the trace runs on from the spawn (reset) and the replay passes
        // this arm itself; only the ghost frames start with the lap. A trace
        // that already overflowed MAX_TRACE_TICKS stays dropped.
        if (this.spawnIndex !== null) {
            this.recFrames = [];
            return;
        }

        this.recording = this.recordEnabled;
        this.recInputs = [];
        this.recFrames = [];
        const s = this.state;
        this.recStart = {
            x: s.x,
            z: s.z,
            heading: s.heading,
            vForward: s.vForward,
            vLateral: s.vLateral,
            steer: s.steer,
            throttlePedal: s.throttlePedal,
            brakePedal: s.brakePedal,
            yawRate: s.yawRate,
            slip: s.slip,
            hint: this.trackIndexHint,
            lastProgress: this.lastProgress,
            sector,
            // Track-limits състоянието влиза в снапшота — иначе живото и
            // преиграването се разминават по lapValid (обиколка, въоръжена по
            // средата на излизане или след прясно срязване).
            offTrack: this.offTrackTicks,
            cut: this.cutCooldown,
            // The wall-stuck clocks (W3.3): ticks pinned, its spot, ticks
            // scraping, ticks since contact.
            wallStuck: this.wallStuckTicks,
            wallScrape: this.wallScrapeTicks,
            wallX: this._wallStuckX,
            wallZ: this._wallStuckZ,
            wallAge: this._simTick - this._wallContactTick,
        };
    }

    /**
     * Състезание: веднага нова летяща обиколка от текущата позиция (вика се
     * НА пресичането, което току-що завърши предната). Без това следващата
     * обиколка минава като 'formation' — нехронометрирана и незаписана.
     */
    rearmFlyingLap() {
        const sector = Math.min(SECTORS - 1, Math.floor(this.lastProgress * SECTORS));
        this.phase = 'flying';
        this.#armFlyingLap(sector);
    }

    /**
     * Възстановява симулацията от снапшот на записа (обиколка, въоръжена
     * без соло спаун: решетката на състезанието, старт от линията). Not the
     * server's path: validate-lap.mjs accepts only solo traces and replays
     * them from the spawn (replaySoloTrace). The snapshot carries no
     * safeState, so a stuck recovery before the car next touches the track
     * would resume elsewhere than live.
     *
     * @param {object} start LapTrace.start
     */
    restoreForReplay(start) {
        this.reset(false);
        Object.assign(this.state, {
            x: start.x,
            z: start.z,
            heading: start.heading,
            vForward: start.vForward,
            vLateral: start.vLateral,
            steer: start.steer,
            throttlePedal: start.throttlePedal ?? 0,
            brakePedal: start.brakePedal ?? 0,
            yawRate: start.yawRate,
            slip: start.slip,
        });
        this.trackIndexHint = start.hint;
        this.lastProgress = start.lastProgress;
        this.phase = 'flying';
        this.warnings = 0;
        // Преди въоръжаването — #armFlyingLap чете cutCooldown за lapValid.
        this.offTrackTicks = start.offTrack ?? 0;
        this.cutCooldown = start.cut ?? 0;
        // reset() zeroed _simTick, so the contact sits wallAge ticks back; a
        // snapshot from before W3.3 has none (no recent contact).
        this.wallStuckTicks = start.wallStuck ?? 0;
        this.wallScrapeTicks = start.wallScrape ?? 0;
        this._wallStuckX = start.wallX ?? start.x;
        this._wallStuckZ = start.wallZ ?? start.z;
        this._wallContactTick = -(start.wallAge ?? WALL_STUCK_WINDOW + 1);
        this.#armFlyingLap(start.sector);
        // Повторението не записва повторно.
        this.recording = false;
    }

    #rememberSafeState(index) {
        const safe = this.safeState;
        safe.index = index;
        safe.x = this.track.xs[index];
        safe.z = this.track.zs[index];
        safe.heading = datan2(this.track.tx[index], this.track.tz[index]);
        safe.speed = this.state.vForward;
    }

    #safeStateAt(index, speed = 0) {
        return {
            index,
            x: this.track.xs[index],
            z: this.track.zs[index],
            heading: datan2(this.track.tx[index], this.track.tz[index]),
            speed,
        };
    }

    #beginRecovery() {
        // A car pinned against a wall ON the track (W3.3) last stood on it
        // bouncing back, so its last on-track speed can be negative: it
        // resumes at rest at worst, never rolling backwards.
        const preOffSpeed = this.safeState.speed > 0 ? this.safeState.speed : 0;
        const offset = Math.round(RECOVER_LOOKBACK / this.track.spacing);
        const count = this.track.count;
        const index = (((this.safeState.index - offset) % count) + count) % count;
        const target = this.#safeStateAt(index, preOffSpeed);

        this.recoverReleaseSpeed = preOffSpeed * RECOVER_SPEED_FACTOR;
        this.recovering = true;
        this.recoverTicks = RECOVER_TICKS;
        this.recoverResumeSpeed = preOffSpeed;
        this.offTrackTicks = 0;
        this.wallStuckTicks = 0;
        this.wallScrapeTicks = 0;
        this._wallContactTick = this._simTick - WALL_STUCK_WINDOW - 1;

        // A stuck recovery ends the excursion where the car will resume for
        // free: the last on-track point (the 25 m lookback is gated, and the
        // 3-2-1 does not run the lap clock). An honest stuck car resumes where
        // it left the track, so the net advance is ~0 and nothing is gained.
        // One that crossed the track mid-cut and then parked would otherwise
        // be carried past the corner it skipped.
        const resumeAt = this.safeState.index * this.track.spacing;
        const seen = this._span.forgiven;
        if (this._limits.open) {
            this.#advanceLimitEpisode(this._limits, resumeAt);
            this.#judgeLimitEpisode(true);
        }
        if (this._span.open) {
            this.#advanceLimitEpisode(this._span, resumeAt);
            this.#judgeLimitEpisode(true, this._span, this._span.forgiven - seen);
        }
        this.#closeLimitEpisode();
        this.#closeLimitEpisode(this._span);
        this.beyondLimits = false;
        // The inside excursion ends there too: where the car resumes for
        // free (the last on-track point), the teleport not driven.
        if (this._inside.open) {
            const inside = this._inside;
            inside.param = unwrapNear(this.safeState.index, inside.param, count);
            inside.rejoinTicks = 0;
            this.#judgeInsideCut(true);
        }
        this.#closeInsideCut();

        // The run-up's position follows the teleport (behindMetres), but the
        // jump is not driving the wrong way (backMetres).
        if (this._runup.active) {
            this.#runupTeleport(index * this.track.spacing);
        }

        this.#placeCarAt(target);
    }

    /**
     * Places the car at rest on a centreline index (solo spawn). Called after
     * #resetLapState, so only what differs from the start line is set.
     *
     * @param {number} index
     */
    #placeAtSpawn(index) {
        const track = this.track;
        const state = this.state;
        state.x = track.xs[index];
        state.z = track.zs[index];
        state.heading = datan2(track.tx[index], track.tz[index]);
        state.vForward = 0;
        state.vLateral = 0;
        state.yawRate = 0;

        this.surface.height = track.ys[index];
        this.surface.gradient = track.gradient[index];
        this.surface.bank = track.bankSlope[index];
        this.trackIndexHint = index;
        this.lastProgress = index / track.count;
        this.safeState = this.#safeStateAt(index, 0);
        this.snapRender = true;
    }

    /**
     * Starts (solo) or switches off (line start, race grid) the run-up
     * accounting. The spawn is a centreline point, so its distance is exact.
     *
     * @param {number|null} spawnIndex
     */
    #startRunup(spawnIndex) {
        const runup = this._runup;
        runup.active = spawnIndex !== null;
        runup.armed = false;
        runup.prevDistance = spawnIndex === null ? 0 : spawnIndex * this.track.spacing;
        runup.position = 0;
        runup.minPosition = 0;
        runup.back = 0;
    }

    /**
     * Wrap-safe centreline step from the run-up's previous distance.
     *
     * @param {number} distance
     * @returns {number}
     */
    #runupDelta(distance) {
        const length = this.track.length;
        let delta = distance - this._runup.prevDistance;
        if (delta < -length / 2) {
            delta += length;
        } else if (delta > length / 2) {
            delta -= length;
        }
        this._runup.prevDistance = distance;

        return delta;
    }

    /**
     * Run-up accounting per tick until the first arm. Only + − and
     * comparisons, like everything the replay must reproduce.
     *
     * @param {number} distance projection.distance this tick
     */
    #runupTick(distance) {
        const runup = this._runup;
        const delta = this.#runupDelta(distance);
        runup.position += delta;
        if (delta < 0) {
            runup.back -= delta;
        }
        if (runup.position < runup.minPosition) {
            runup.minPosition = runup.position;
        }
    }

    /**
     * A stuck recovery moved the car to `distance` without driving there.
     *
     * @param {number} distance
     */
    #runupTeleport(distance) {
        const runup = this._runup;
        runup.position += this.#runupDelta(distance);
        if (runup.position < runup.minPosition) {
            runup.minPosition = runup.position;
        }
    }

    /** @returns {boolean} whether this arm ends a direct run-up from the spawn */
    #runupWasDirect() {
        const runup = this._runup;

        return (
            !runup.armed &&
            runup.back <= SOLO_RUNUP.backMetres &&
            runup.minPosition >= -SOLO_RUNUP.behindMetres
        );
    }

    /**
     * Track limits per tick, before step(). Two trackers time an excursion:
     * the margin episode (from the first tick past TRACK_LIMIT_MARGIN) and its
     * span (from the first tick past LIMIT_SPAN_OPEN, judged only if it went
     * past the margin). Each accumulates the centreline advance and the time
     * and is judged once the car has been back within its line for
     * LIMIT_REJOIN_TICKS; one excursion is one cut. Only + − × / and
     * comparisons, so the verdict is the same on every engine that agrees on
     * the positions.
     *
     * @param {boolean} beyondLimits past TRACK_LIMIT_MARGIN this tick
     * @param {boolean} beyondSpan past LIMIT_SPAN_OPEN this tick
     * @param {number} distance projection.distance this tick
     */
    #trackLimitsTick(beyondLimits, beyondSpan, distance) {
        if (!beyondLimits && this.cutCooldown > 0) {
            this.cutCooldown--;
        }
        // The margin first: the span then knows what it forgave or cut.
        const seen = this._span.forgiven;
        this.#limitsEpisodeTick(this._limits, beyondLimits, beyondLimits, distance);
        this.#limitsEpisodeTick(this._span, beyondSpan, beyondLimits, distance, this._span.forgiven - seen);
    }

    /**
     * @param {object} episode this._limits or this._span
     * @param {boolean} beyond past the tracker's own line this tick
     * @param {boolean} beyondLimits past TRACK_LIMIT_MARGIN this tick
     * @param {number} distance projection.distance this tick
     * @param {number} [fresh] see #judgeLimitEpisode
     */
    #limitsEpisodeTick(episode, beyond, beyondLimits, distance, fresh = 0) {
        if (!episode.open) {
            if (!beyond) {
                return;
            }
            const speed = this.state.vForward;
            episode.open = true;
            episode.judged = false;
            episode.entrySpeed = speed > 0 ? speed : 0;
            episode.prevDistance = distance;
            episode.prevReferenceTime = referenceTimeAt(this._referenceTimes, this.track, distance);
            episode.advance = 0;
            episode.referenceTime = 0;
            episode.ticks = 0;
            episode.rejoinTicks = 0;
            episode.startProgress = clamp01(distance / this.track.length);
        }

        this.#advanceLimitEpisode(episode, distance);
        episode.ticks++;
        if (beyondLimits) {
            episode.pastMargin = true;
        }

        if (beyond) {
            episode.rejoinTicks = 0;
            return;
        }

        episode.rejoinTicks++;
        if (episode.rejoinTicks >= LIMIT_REJOIN_TICKS) {
            this.#judgeLimitEpisode(true, episode, fresh);
            this.#closeLimitEpisode(episode);
        }
    }

    /**
     * Adds the centreline advance (wrap-safe) and its reference time from the
     * previous position to `distance`.
     *
     * @param {object} episode this._limits or this._span
     * @param {number} distance
     */
    #advanceLimitEpisode(episode, distance) {
        const length = this.track.length;
        const referenceTime = referenceTimeAt(this._referenceTimes, this.track, distance);
        let delta = distance - episode.prevDistance;
        let referenceDelta = referenceTime - episode.prevReferenceTime;
        // Wrap-safe: an excursion across the line must not jump by a lap.
        if (delta < -length / 2) {
            delta += length;
            referenceDelta += this._referenceTimes[this.track.count];
        } else if (delta > length / 2) {
            delta -= length;
            referenceDelta -= this._referenceTimes[this.track.count];
        }
        episode.advance += delta;
        episode.referenceTime += referenceDelta;
        episode.prevDistance = distance;
        episode.prevReferenceTime = referenceTime;
    }

    /**
     * The verdict on the open excursion. Two gains, the larger counts:
     * - geometric: the centreline advance over the larger of entry and exit
     *   speed, minus the time it took. Accelerating on the run-off is never a
     *   gain; a shortcut that is short against the car's own speed is.
     * - reference: the time an ideal on-track driver needs for the same
     *   stretch (the LIMIT_REFERENCE_PACE speed plan) minus the time it took.
     *   It catches the flat-out chicane cut, which keeps its speed and so
     *   hides from the geometric gain.
     * Above CLEAR_GAIN_SECONDS it is a cut; below, a positive gain still adds
     * to the lap's LAP_LIMIT_GAIN_BUDGET, and passing the budget is a cut too
     * (reason 'limits'). An episode is judged at most once, so a provisional
     * verdict at the line never double-charges a race penalty. The span is
     * judged the same way, over the whole excursion, only if it went past the
     * margin, against its own thresholds
     * (SPAN_CLEAR_GAIN_SECONDS, SPAN_LAP_GAIN_BUDGET); it adds to the budget
     * only what the margin's verdicts inside it did not, so the lap's sum takes
     * the larger of the two measures once.
     *
     * @param {boolean} invalidatesLap false at the arm, where lapValid is
     *        recomputed from cutCooldown right after
     * @param {object} episode this._limits or this._span
     * @param {number} [fresh] the span only: what the margin's verdict added
     *        to span.forgiven in this same round (a tick, the line, a stuck
     *        recovery), whose verdict this one overwrites for a reader
     */
    #judgeLimitEpisode(invalidatesLap, episode = this._limits, fresh = 0) {
        if (!episode.open || episode.judged || !episode.pastMargin) {
            return;
        }

        const exitSpeed = this.state.vForward > 0 ? this.state.vForward : 0;
        let reference = episode.entrySpeed > exitSpeed ? episode.entrySpeed : exitSpeed;
        if (reference < LIMIT_MIN_REFERENCE_SPEED) {
            reference = LIMIT_MIN_REFERENCE_SPEED;
        }
        const seconds = episode.ticks * FIXED_DT;
        const geometricGain = episode.advance / reference - seconds;
        const referenceGain = episode.referenceTime - seconds;
        const gain = geometricGain > referenceGain ? geometricGain : referenceGain;
        const span = this._span;
        const isSpan = episode === span;
        const clearGain = gain > (isSpan ? SPAN_CLEAR_GAIN_SECONDS : CLEAR_GAIN_SECONDS);

        // Forgiven gains still add up within a lap: shaving every corner just
        // under the threshold is cutting too. Only positive gains count, in
        // every phase: race lap 1 runs untimed in 'formation' and still
        // earns its +5 s. Every line crossing starts a new sum.
        const owed = isSpan ? gain - span.forgiven : gain;
        const adds = !clearGain && invalidatesLap && owed > 0;
        let overBudget = false;
        if (adds) {
            this.lapLimitGain += owed;
            if (!isSpan && span.open) {
                span.forgiven += owed;
            }
            overBudget = this.lapLimitGain > (isSpan ? SPAN_LAP_GAIN_BUDGET : LAP_LIMIT_GAIN_BUDGET);
        }
        const cut = clearGain || overBudget;
        // A span judgement is a verdict only when it cuts or adds a gain its
        // margin verdicts had not. Unless it is a clear cut, it reports its
        // gains net of what earlier verdicts reported: its gain is what it
        // added, plus `fresh`, whose verdict this one overwrites.
        if (isSpan && !cut && !adds) {
            return;
        }
        const reported = isSpan && !clearGain ? span.forgiven - fresh : 0;

        const verdict = this.limitVerdict;
        verdict.geometricGain = geometricGain - reported;
        verdict.referenceGain = referenceGain - reported;
        verdict.advance = episode.advance;
        verdict.seconds = seconds;
        verdict.progress = episode.startProgress;
        verdict.lapGain = this.lapLimitGain;
        verdict.overBudget = overBudget;
        verdict.cut = cut;
        verdict.span = isSpan;
        verdict.serial++;
        if (!cut) {
            return;
        }

        if (overBudget) {
            // Charged once: the next 0.4 s of small gains is the next cut.
            this.lapLimitGain = 0;
        }
        episode.judged = true;
        // One excursion is one cut: the other trackers open now (its span or
        // margin episode, an inside episode) are the same excursion and are
        // settled with it.
        if (span.open) {
            span.judged = true;
        }
        if (this._limits.open) {
            this._limits.judged = true;
        }
        if (this._inside.open) {
            this._inside.judged = true;
        }
        this.excursions++;
        this.cutCooldown = CUT_COOLDOWN;
        if (invalidatesLap && this.phase === 'flying' && this.lapValid) {
            this.lapValid = false;
            this.warnings++;
            this.invalidation = { progress: episode.startProgress, reason: overBudget ? 'limits' : 'cut' };
        }
    }

    /** @param {object} episode this._limits or this._span */
    #closeLimitEpisode(episode = this._limits) {
        episode.open = false;
        episode.judged = false;
        episode.entrySpeed = 0;
        episode.prevDistance = 0;
        episode.prevReferenceTime = 0;
        episode.advance = 0;
        episode.referenceTime = 0;
        episode.ticks = 0;
        episode.rejoinTicks = 0;
        episode.startProgress = 0;
        episode.pastMargin = false;
        episode.forgiven = 0;
    }

    /**
     * Inside cuts per tick, before step() (see INSIDE_CUT_OPEN): opens on the
     * first tick the centre is past the line on the corner's kerb side,
     * follows the car's centreline position and its driven path, and judges
     * the excursion once the car has been back within the line for
     * LIMIT_REJOIN_TICKS, as it stood when it crossed back. Only + − × / √
     * and comparisons, like the rest of the verdict.
     *
     * @param {{index: number, lateral: number, distance: number}} projection
     * @param {number} half the half width at the projection
     */
    #insideCutTick(projection, half) {
        const inside = this._inside;
        const x = this.state.x;
        const z = this.state.z;
        if (!inside.open) {
            const side = this.kerbSide[projection.index];
            const depth = projection.lateral * side - half;
            if (side === 0 || depth <= INSIDE_CUT_OPEN) {
                return;
            }
            inside.open = true;
            inside.judged = false;
            inside.side = side;
            inside.entry = projection.distance / this.track.spacing;
            inside.param = inside.entry;
            inside.path = 0;
            inside.prevX = x;
            inside.prevZ = z;
            inside.rejoinTicks = 0;
            inside.depth = depth;
            inside.startProgress = clamp01(projection.distance / this.track.length);
            return;
        }

        const dx = x - inside.prevX;
        const dz = z - inside.prevZ;
        const moved = Math.sqrt(dx * dx + dz * dz);
        inside.path += moved;
        inside.prevX = x;
        inside.prevZ = z;
        const gap = unwrapNear(projection.distance / this.track.spacing, inside.param, this.track.count) - inside.param;
        const limit = (moved * INSIDE_PROGRESS_LIMIT) / this.track.spacing;
        inside.param += gap > limit ? limit : gap < -limit ? -limit : gap;

        const depth = projection.lateral * inside.side - half;
        if (depth > INSIDE_CUT_OPEN) {
            inside.rejoinTicks = 0;
            if (depth > inside.depth) {
                inside.depth = depth;
            }
            return;
        }
        if (inside.rejoinTicks === 0) {
            // Crossed back: the excursion ends here unless it resumes.
            inside.exitSaved = this.#insideSaving();
        }
        inside.rejoinTicks++;
        if (inside.rejoinTicks >= LIMIT_REJOIN_TICKS) {
            this.#judgeInsideCut(true);
            this.#closeInsideCut();
        }
    }

    /**
     * The verdict on the open inside excursion: the limit line's length from
     * where the car crossed it to where it crossed back (or stands now: at
     * the line, at a recovery) minus the car's own path. At least
     * INSIDE_CUT_METRES is a cut; a positive saving below it adds to the lap's
     * INSIDE_LAP_BUDGET_METRES, and passing that is a cut too (reason
     * 'limits'). Every phase counts, like #judgeLimitEpisode (race lap 1),
     * and an excursion is judged at most once.
     *
     * @param {boolean} invalidatesLap false at the arm (see #judgeLimitEpisode)
     */
    #judgeInsideCut(invalidatesLap) {
        const inside = this._inside;
        if (!inside.open || inside.judged) {
            return;
        }

        const saved = inside.rejoinTicks > 0 ? inside.exitSaved : this.#insideSaving();
        const clearSaving = saved >= INSIDE_CUT_METRES;

        let overBudget = false;
        if (!clearSaving && invalidatesLap && saved > 0) {
            this.lapInsideSaved += saved;
            overBudget = this.lapInsideSaved > INSIDE_LAP_BUDGET_METRES;
        }
        const cut = clearSaving || overBudget;

        const verdict = this.insideVerdict;
        verdict.saved = saved;
        verdict.depth = inside.depth;
        verdict.lapSaved = this.lapInsideSaved;
        verdict.overBudget = overBudget;
        verdict.cut = cut;
        verdict.serial++;
        if (!cut) {
            return;
        }

        if (overBudget) {
            this.lapInsideSaved = 0;
        }
        inside.judged = true;
        // The same excursion past the 2.0 m margin is settled with it.
        if (this._limits.open) {
            this._limits.judged = true;
        }
        if (this._span.open) {
            this._span.judged = true;
        }
        this.excursions++;
        this.cutCooldown = CUT_COOLDOWN;
        if (invalidatesLap && this.phase === 'flying' && this.lapValid) {
            this.lapValid = false;
            this.warnings++;
            this.invalidation = { progress: inside.startProgress, reason: overBudget ? 'limits' : 'cut' };
        }
    }

    /** Metres the open inside excursion saved so far: the inner limit
     *  line's length from its entry to the car's position, minus its path. */
    #insideSaving() {
        const inside = this._inside;
        const cum = this._insideLimits;
        const count = this.track.count;

        return insideLimitLength(cum, count, inside.param) - insideLimitLength(cum, count, inside.entry) - inside.path;
    }

    #closeInsideCut() {
        this._inside.open = false;
        this._inside.judged = false;
    }

    /** The client's wall hint (W3.3): up from WALL_PINNED_TICKS on either wall-stuck
     *  clock until the car gets away or the recovery starts. */
    get wallPinned() {
        return this.wallStuckTicks >= WALL_PINNED_TICKS || this.wallScrapeTicks >= WALL_PINNED_TICKS;
    }

    /** Ticks since the car last touched a wall (W3.3; large before any
     *  contact since the reset). Presentation and input aids only. */
    get wallContactTicks() {
        return this._simTick - this._wallContactTick;
    }

    #placeCarAt(target) {
        this.state.x = target.x;
        this.state.z = target.z;
        this.state.heading = target.heading;
        this.state.vForward = 0;
        this.state.vLateral = 0;
        this.state.yawRate = 0;
        this.state.steer = 0;
        this.state.slip = 0;

        this.trackIndexHint = target.index;
        this.surface.height = this.track.ys[target.index];
        this.surface.gradient = this.track.gradient[target.index];
        // Наклонът на респ. точката — колата ляга на банкирания меш.
        this.surface.bank = this.track.bankSlope[target.index];
        this.recoverTarget = target;
        this.snapRender = true;

        this.offSurface = null;
        this.onKerb = false;
    }

    #completeRecovery() {
        this.recovering = false;

        this.state.vForward = this.recoverReleaseSpeed;
        this.state.vLateral = 0;
        this.state.yawRate = 0;

        const target = this.recoverTarget;
        this.lastProgress = target.index / this.track.count;

        // „Безплатни" са само метрите назад до мястото на излизане.
        this.timerGated = true;
        this.gateDistance = RECOVER_LOOKBACK;
    }

    /**
     * @param {{lateral: number, distance: number}} projection
     * @returns {null|object} 'finished' събитие при пълна обиколка
     */
    #updateLapTiming(projection) {
        const progress = clamp01(projection.distance / this.track.length);

        if (this.phase === 'finished') {
            this.lastProgress = progress;
            return null;
        }

        const sector = Math.min(SECTORS - 1, Math.floor(progress * SECTORS));

        if (this.phase === 'flying') {
            if (this.timerGated) {
                // „Безплатни" са само метрите до мястото на излизане.
                this.gateDistance -= Math.max(0, this.state.vForward) * FIXED_DT;
                if (this.state.vForward >= this.recoverResumeSpeed || this.gateDistance <= 0) {
                    this.timerGated = false;
                }
            }
            if (!this.timerGated) {
                this.lapTicks++;

                // Кадър за ghost/реплей на всеки FRAME_EVERY отброени тика —
                // 1:1 с времето на обиколката, паузите (гейт) паузират и духа.
                if (this.recording && this.lapTicks % FRAME_EVERY === 0) {
                    this.recFrames.push(this.state.x, this.state.z, this.state.heading);
                }
            }
        }

        this.sectorsVisited[sector] = true;

        if (sector !== this.currentSector) {
            if (
                this.phase === 'flying' &&
                sector === this.currentSector + 1 &&
                this.sectorTicks[this.currentSector] === null
            ) {
                this.sectorTicks[this.currentSector] = this.lapTicks;
            }
            this.currentSector = sector;
        }

        const wrappedForward = this.lastProgress > 0.85 && progress < 0.15;
        const wrappedBackward = this.lastProgress < 0.15 && progress > 0.85;

        this.lastProgress = progress;

        if (wrappedForward) {
            this.timerGated = false;

            if (this.gridCrossingsToSkip > 0) {
                // Потеглянето от решетката — не е нито летяща, нито завършена.
                // Race lap 1 starts here: its own budget of forgiven gains.
                this.gridCrossingsToSkip--;
                this.lapLimitGain = 0;
                this.lapInsideSaved = 0;
            } else if (this.phase === 'formation') {
                this.phase = 'flying';
                this.warnings = 0;
                this.#armFlyingLap(sector);
            } else if (this.phase === 'flying' && this.sectorsVisited.every(Boolean)) {
                return this.#finishLap();
            } else {
                // Непълна обиколка — хронометрираме отначало (и нов запис).
                this.#armFlyingLap(sector);
            }
        } else if (wrappedBackward && this.phase === 'flying') {
            // Мина линията на заден ход — назад към загряваща, без запис.
            // A solo trace keeps recording: the replay runs from the spawn
            // and must see this detour too.
            this.phase = 'formation';
            this.lapTicks = 0;
            if (this.spawnIndex === null) {
                this.recording = false;
            }
        }

        return null;
    }

    #finishLap() {
        // A cut into the line invalidates the lap it finishes (and, through
        // cutCooldown, the next one).
        const seen = this._span.forgiven;
        this.#judgeLimitEpisode(true);
        this.#judgeLimitEpisode(true, this._span, this._span.forgiven - seen);
        this.#judgeInsideCut(true);

        const [s1End, s2End] = this.sectorTicks;
        const sectorTicks =
            s1End !== null && s2End !== null
                ? [s1End, s2End - s1End, this.lapTicks - s2End]
                : [null, null, null];

        this.lastLapTicks = this.lapTicks;
        this.lastSectors = sectorTicks;

        if (this.lapValid && (this.bestLapTicks === null || this.lapTicks < this.bestLapTicks)) {
            this.bestLapTicks = this.lapTicks;
        }

        this.phase = 'finished';

        const toMs = (ticks) => (ticks === null ? null : Math.round(ticks * FIXED_DT * 1000));

        const trace = this.recording && this.recStart
            ? { v: SIM_VERSION, start: this.recStart, inputs: Uint8Array.from(this.recInputs) }
            : null;
        const frames = this.recFrames.length > 0 ? Float32Array.from(this.recFrames) : null;
        this.recording = false;

        return {
            type: 'finished',
            lapMs: toMs(this.lapTicks),
            sectorsMs: sectorTicks.map(toMs),
            valid: this.lapValid,
            // null for a valid lap; otherwise where and why it was lost.
            invalidation: this.lapValid ? null : this.invalidation,
            lapTicks: this.lapTicks,
            trace,
            frames,
        };
    }
}

/**
 * Where a solo run starts: at rest on the final straight, so the first
 * minute is a short run to the line instead of a full out-lap. Pure and
 * deterministic from the track data (see SOLO_SPAWN).
 *
 * @param {import('./track.js').Track} track
 * @returns {number} centreline index
 */
export function soloSpawnIndex(track) {
    const { count, spacing } = track;

    // The last corner before the line; a corner running through the line
    // (to === count - 1) is not "before" it.
    let lastExit = -1;
    const corners = curvatureRanges(
        track,
        SOLO_SPAWN.exitCurvature,
        Math.round(SOLO_SPAWN_MIN_CORNER_METRES / spacing)
    );
    for (const corner of corners) {
        if (corner.to < count - 1 && corner.to > lastExit) {
            lastExit = corner.to;
        }
    }

    let spawn = count - Math.round(SOLO_SPAWN.targetMetres / spacing);
    if (lastExit >= 0) {
        const afterExit = lastExit + Math.round(SOLO_SPAWN.afterExitMetres / spacing);
        if (spawn < afterExit) {
            spawn = afterExit;
        }
    }
    const latest = count - Math.round(SOLO_SPAWN.minBeforeLineMetres / spacing);
    if (spawn > latest) {
        spawn = latest;
    }

    return spawn;
}

/**
 * Replays a solo lap trace the way the server does (validate-lap.mjs): the
 * car at rest on soloSpawnIndex, then every recorded input up to the first
 * finished lap. The start comes from the track, never from the trace; the
 * caller checks trace.start.spawn only to reject a stale or forged client
 * early. With sim.recordEnabled the replay records the lap's frames again
 * (the server ghost).
 *
 * @param {Simulation} sim a simulation of the trace's track
 * @param {LapTrace} trace
 * @returns {object|null} the 'finished' event, or null when the inputs end first
 */
export function replaySoloTrace(sim, trace) {
    sim.reset(false, soloSpawnIndex(sim.track));

    const input = { steer: 0, throttle: 0, brake: 0 };
    const ticks = Math.floor(trace.inputs.length / 2);
    for (let i = 0; i < ticks; i++) {
        const event = sim.tick(readTraceInput(trace.inputs, i, input));
        if (event?.type === 'finished') {
            return event;
        }
    }

    return null;
}

// ── Track-limits reference time ──────────────────────────────────────────

/**
 * Cumulative time along the centreline at the reference speed plan:
 * times[i] = seconds from the line to point i, times[count] = one lap.
 * Cached per track; built once from + − × / √ only.
 *
 * @param {import('./track.js').Track} track
 * @returns {Float64Array}
 */
function referenceTimesFor(track) {
    let times = REFERENCE_TIMES.get(track);
    if (times) {
        return times;
    }

    const plan = speedPlanFor(track, LIMIT_REFERENCE_PACE);
    times = new Float64Array(track.count + 1);
    for (let i = 0; i < track.count; i++) {
        times[i + 1] = times[i] + track.spacing / plan[i];
    }
    REFERENCE_TIMES.set(track, times);

    return times;
}

/**
 * Reference time at a centreline distance, interpolated between points.
 * projection.distance sits slightly outside [0, length) around the line
 * (index 0 with a negative along, or the last index with a positive one);
 * the result stays continuous there (a lap's time below 0 or above the lap),
 * so it moves in step with the distance the tracker differentiates.
 *
 * @param {Float64Array} times referenceTimesFor(track)
 * @param {import('./track.js').Track} track
 * @param {number} distance
 * @returns {number}
 */
function referenceTimeAt(times, track, distance) {
    let wrapped = distance;
    let lapOffset = 0;
    if (wrapped < 0) {
        wrapped += track.length;
        lapOffset = -times[track.count];
    } else if (wrapped >= track.length) {
        wrapped -= track.length;
        lapOffset = times[track.count];
    }
    const steps = wrapped / track.spacing;
    let index = Math.floor(steps);
    if (index >= track.count) {
        index = track.count - 1;
    } else if (index < 0) {
        index = 0;
    }
    const t = steps - index;

    return lapOffset + times[index] + (times[index + 1] - times[index]) * t;
}

// ── Inside cuts: the limit lines ─────────────────────────────────────────

/**
 * Cumulative length of the inner limit line: cum[i] = metres from point 0 to
 * point i along the limit line INSIDE_CUT_OPEN past the edge on the inside
 * of each segment, cum[count] = one lap. Per segment it is the limit
 * segment's component along the centreline (the shorter side's: on a
 * corner's inside its own line, where the curvature turns the other way the
 * opposite one, so the legal length never exceeds what a legal car needs).
 * The signed component, not the segment's length: at a sharp vertex of the
 * raw points (Albert Park turns 38° at one point near 4.1 km) a line 7 m
 * inside folds back on itself, and the fold's backward step cancels instead
 * of counting twice. Cached per track; + − × / √ only.
 *
 * @param {import('./track.js').Track} track
 * @returns {Float64Array}
 */
function insideLimitFor(track) {
    let cum = INSIDE_LIMITS.get(track);
    if (cum) {
        return cum;
    }

    const { count, xs, zs, nx, nz, halfWidths } = track;
    cum = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
        const j = i + 1 === count ? 0 : i + 1;
        const cx = xs[j] - xs[i];
        const cz = zs[j] - zs[i];
        const length = Math.sqrt(cx * cx + cz * cz);
        const offsetI = halfWidths[i] + INSIDE_CUT_OPEN;
        const offsetJ = halfWidths[j] + INSIDE_CUT_OPEN;
        // How much the right limit line's step runs ahead of the centreline's
        // (the left one's runs behind by as much).
        const shift = length > 0 ? ((nx[j] * offsetJ - nx[i] * offsetI) * cx + (nz[j] * offsetJ - nz[i] * offsetI) * cz) / length : 0;
        cum[i + 1] = cum[i] + length - (shift < 0 ? -shift : shift);
    }
    INSIDE_LIMITS.set(track, cum);

    return cum;
}

/**
 * Metres along the inner limit line at a fractional, unwrapped point index.
 *
 * @param {Float64Array} cum insideLimitFor(track)
 * @param {number} count
 * @param {number} param
 * @returns {number}
 */
function insideLimitLength(cum, count, param) {
    const laps = Math.floor(param / count);
    const p = param - laps * count;
    let index = Math.floor(p);
    if (index >= count) {
        index = count - 1;
    }

    return laps * cum[count] + cum[index] + (cum[index + 1] - cum[index]) * (p - index);
}

/**
 * `value`, a point index in [0, count), moved by a lap to within half a lap
 * of `reference` (an excursion's position, which a stuck recovery ends long
 * before it could drift a second lap).
 *
 * @param {number} value
 * @param {number} reference
 * @param {number} count
 * @returns {number}
 */
function unwrapNear(value, reference, count) {
    const lap = Math.round((reference - value) / count);

    return value + lap * count;
}

// ── Повърхностни диапазони (споделени с decor.js) ────────────────────────

/**
 * Диапазони с |кривина| над праг — суровината за чакъл/табели/гуми в decor
 * и за run-off физиката тук. Живее в sim, за да няма three.js по веригата.
 *
 * @param {import('./track.js').Track} track
 * @param {number} minCurv
 * @param {number} minLen
 * @returns {Array<{from: number, to: number, side: number, peak: number}>}
 */
export function curvatureRanges(track, minCurv, minLen) {
    const { curvature, count } = track;
    const ranges = [];
    let current = null;

    for (let i = 0; i < count; i++) {
        const k = curvature[i];
        const side = k > minCurv ? 1 : k < -minCurv ? -1 : 0;

        if (side === 0) {
            if (current) {
                ranges.push(current);
                current = null;
            }
            continue;
        }

        if (current && current.side === side) {
            current.to = i;
            current.peak = Math.max(current.peak, Math.abs(k));
        } else {
            if (current) {
                ranges.push(current);
            }
            current = { from: i, to: i, side, peak: Math.abs(k) };
        }
    }

    if (current) {
        ranges.push(current);
    }

    return ranges.filter((r) => r.to - r.from >= minLen);
}

/**
 * Диапазоните на run-off зоните (същите като buildRunoffZones строи).
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<{from: number, to: number, side: number}>}
 */
export function runoffRanges(track) {
    return curvatureRanges(track, 0.014, 4).map((r) => ({
        from: r.from - 14,
        to: r.to + 6,
        side: r.side,
    }));
}

// ── Сериализация на трейс/кадри (localStorage и POST към сървъра) ────────

/**
 * @param {LapTrace} trace
 * @returns {string} JSON с base64 входове — готово за POST/localStorage
 */
export function encodeTrace(trace) {
    return JSON.stringify({
        v: trace.v,
        start: trace.start,
        inputs: bytesToBase64(trace.inputs),
    });
}

/**
 * @param {string} encoded
 * @returns {LapTrace|null}
 */
export function decodeTrace(encoded) {
    try {
        const raw = JSON.parse(encoded);
        return {
            v: raw.v,
            start: raw.start,
            inputs: base64ToBytes(raw.inputs),
        };
    } catch {
        return null;
    }
}

/**
 * @param {Float32Array} frames
 * @returns {string}
 */
export function encodeFrames(frames) {
    return bytesToBase64(new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength));
}

/**
 * @param {string} encoded
 * @returns {Float32Array|null}
 */
export function decodeFrames(encoded) {
    try {
        const bytes = base64ToBytes(encoded);
        return new Float32Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 4));
    } catch {
        return null;
    }
}

/**
 * Квантува суровия вход така, както симулацията го изиграва: волан на 1/127
 * (аналоговият tilt), газ/спирачка на бит. Записът и повторението минават
 * през СЪЩАТА функция — иначе записаното не е точно изиграното.
 *
 * @param {{steer: number, throttle: number, brake: number}} rawInput
 * @param {{steer: number, throttle: number, brake: number}} out
 */
export function quantizeInput(rawInput, out) {
    const steer = Math.max(-1, Math.min(1, rawInput.steer));
    out.steer = Math.round(steer * 127) / 127;
    out.throttle = rawInput.throttle > 0.5 ? 1 : 0;
    out.brake = rawInput.brake > 0.5 ? 1 : 0;

    return out;
}

/**
 * Добавя вече квантуван вход като 2 байта: волан (Int8+128) + флагове.
 *
 * @param {number[]} target
 * @param {{steer: number, throttle: number, brake: number}} input
 */
export function pushTraceInput(target, input) {
    target.push(Math.round(input.steer * 127) + 128, (input.throttle ? 1 : 0) | (input.brake ? 2 : 0));
}

/**
 * Разопакова записан вход обратно в {steer, throttle, brake} за tick().
 *
 * @param {Uint8Array} inputs
 * @param {number} tickIndex
 * @param {{steer: number, throttle: number, brake: number}} out
 */
export function readTraceInput(inputs, tickIndex, out) {
    const steerByte = inputs[tickIndex * 2];
    const flags = inputs[tickIndex * 2 + 1];

    out.steer = (steerByte - 128) / 127;
    out.throttle = flags & 1 ? 1 : 0;
    out.brake = flags & 2 ? 1 : 0;

    return out;
}

/** Steps of the digital steering ladder each way (steerShaping.js
 *  STEER_LADDER): a key, a phone button or the shaper steers k/8. */
const STEER_LADDER_STEPS = 8;

/** Lazily built: 1 for every steer byte on the ladder, else 0. */
let ladderSteerBytes = null;

/**
 * W3.8 steer class of a trace (validate-lap, validate-race): 'digital' when
 * every steer byte is on the 1/8 ladder of C4, 128 ± round(k·127/8) for
 * k = 0 … 8 (1, 17, 33, 49, 64, 80, 96, 112, 128, 144, 160, 176, 192, 207,
 * 223, 239, 255; steerShaping.js isLadderSteerByte is the same set), else
 * 'analog' (tilt, a gamepad stick, a bot). Today's keys and buttons (bytes 1,
 * 128, 255) are on it. A k/8 steer records its byte through quantizeInput
 * except −4/8: Math.round(−63.5) is −63 (byte 65), so the shaper writes
 * −64/127 for it. Informational only: a client can record any bytes it likes.
 *
 * @param {Uint8Array} inputs 2 bytes per tick (pushTraceInput)
 * @returns {'digital'|'analog'}
 */
export function steerClassOf(inputs) {
    if (ladderSteerBytes === null) {
        ladderSteerBytes = new Uint8Array(256);
        for (let k = 0; k <= STEER_LADDER_STEPS; k++) {
            const offset = Math.round((k * 127) / STEER_LADDER_STEPS);
            ladderSteerBytes[128 + offset] = 1;
            ladderSteerBytes[128 - offset] = 1;
        }
    }
    for (let i = 0; i < inputs.length; i += 2) {
        if (ladderSteerBytes[inputs[i]] === 0) {
            return 'analog';
        }
    }

    return 'digital';
}

/** btoa/Buffer — каквото има в средата (браузър или Node). */
export function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
}

export function base64ToBytes(encoded) {
    if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(encoded, 'base64'));
    }
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

/** Линейна циклична проба от таблица по подпозицията след даден ред. */
function sampleCyclic(values, index, along, spacing, count) {
    const steps = along / spacing;
    const base = Math.floor(steps);
    const t = steps - base;
    const a = values[(((index + base) % count) + count) % count];
    const b = values[(((index + base + 1) % count) + count) % count];

    return a + (b - a) * t;
}

/**
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
