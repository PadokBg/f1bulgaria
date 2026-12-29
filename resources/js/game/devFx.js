/**
 * DEV-only presentation hooks for the living cockpit (plan v2 §6 row 41).
 * `?fx=lap,yellow,blue,radio,launch,shift` on the game page makes the wheel
 * show each state on a loop, so a look can be checked without driving for
 * it; `?fx=ers-single`, `ers-double` or `ers-fast` holds every car's rear
 * lamps in that ERS pattern (raceLife, visualsV2 only; the last one named
 * wins). `?visor=dirty,tearoff,rain,fog` does the same for the helmet
 * visor: dirty films (the automatic tear-off then waits for the next calm
 * stretch), a manual tear-off every few seconds, rain on the visor (whatever
 * the weather), the inner fog. Game.js imports this module only under
 * import.meta.env.DEV (like gpuTimer.js), so it never reaches a production
 * bundle.
 *
 * Presentation only: it writes the presentation feed's events, Game's radio
 * light, the cockpit telemetry of the frame, the visor's own levels
 * (visor.js forceDirt/setRain/forceFog, Game.tearOff) and raceLife's lamp
 * pattern (forcedLampState), never the sim, the race or the input.
 */

import { LAUNCH_PHASE } from './cockpitEvents.js';
import { LAMP_STATE } from './ersModel.js';
import { FIXED_DT } from './physics.js';

/** Seconds between two forced events of a kind. */
const PERIOD = Object.freeze({ lap: 6, shift: 0.6, radio: 5, flag: 8, launch: 6, tearOff: 7 });

/**
 * ?visor=dirty: the levels a film is dirtied to (dust, bugs): D = 0.55 +
 * 0.8·0.2 = 0.71, over the automatic tear-off's 0.45.
 */
const DIRTY_FILM = Object.freeze({ dust: 0.55, bugs: 0.2 });

/** ?visor=fog: the inner fog is held at this level (visor.js FOG.max). */
const FORCED_FOG = 0.15;

/** A made-up lap (M:SS.mmm on the card) and its sectors, ms. */
const LAP_TICKS = Math.round(83.456 / FIXED_DT);
const LAP_SECTORS_MS = Object.freeze([27812, 29404, 26240]);

/** The grid loop: armed, the bite point after this long, lights out after that. */
const LAUNCH_BITE_AT = 1.7;
const LAUNCH_GO_AT = 3.4;

/** ?fx= kinds that hold the rear lamps in one ERS pattern (ersModel LAMP_STATE). */
const ERS_KINDS = Object.freeze({ 'ers-single': LAMP_STATE.SINGLE, 'ers-double': LAMP_STATE.DOUBLE, 'ers-fast': LAMP_STATE.FAST });

/**
 * @param {string} spec  The ?fx= value: kinds separated by commas
 * @param {string} [visorSpec]  The ?visor= value: dirty, tearoff, rain, fog
 * @returns {{kinds: Set<string>, visorKinds: Set<string>, lampState: number,
 *   install: (game: object) => void,
 *   frame: (game: object, telemetry: object) => void,
 *   visorFrame: (game: object, visor: object, input: object) => void}}
 */
export function createDevFx(spec, visorSpec = '') {
    const kinds = new Set(String(spec).split(',').map((kind) => kind.trim()).filter(Boolean));
    const visorKinds = new Set(String(visorSpec).split(',').map((kind) => kind.trim()).filter(Boolean));
    let lampState = -1;
    for (const kind of kinds) {
        if (Object.hasOwn(ERS_KINDS, kind)) {
            lampState = ERS_KINDS[kind];
        }
    }
    let dirtiedFilm = -1;
    let nextTearOff = -1;
    const due = { lap: 0, shift: 0, radio: 0, flag: 0 };
    let upshift = true;
    let gear = 3;
    let onsets = 0;
    let launchFrom = -1;
    let launchPhase = 0;

    return {
        kinds,
        visorKinds,
        /** The LAMP_STATE ?fx=ers-* holds the lamps in, or -1. */
        lampState,

        /**
         * Once, when Game has loaded this module: the hooks that hold a
         * state rather than loop one (the rear lamps' ERS pattern).
         *
         * @param {object} game  The Game (public fields only)
         */
        install(game) {
            if (lampState >= 0 && game.raceLife) {
                game.raceLife.forcedLampState = lampState;
            }
        },

        /**
         * Before the visor's step (Game #updateVisor, DEV only): forces the
         * film's levels and requests pulls. The visor's own gates still
         * decide when a pull runs (never braking hard, never at the bite).
         *
         * @param {object} game  The Game (public fields only)
         * @param {object} visor  visor.js createVisor's api
         * @param {object} input  The visor input Game just filled
         */
        visorFrame(game, visor, input) {
            if (visorKinds.size === 0) {
                return;
            }
            const output = visor.output;
            if ((visorKinds.has('dirty') || visorKinds.has('tearoff')) && output.film !== dirtiedFilm && output.peel < 0) {
                // Every new film (a reset or a pull) is dirtied once.
                dirtiedFilm = output.film;
                visor.forceDirt(DIRTY_FILM.dust, DIRTY_FILM.bugs, 0);
            }
            if (visorKinds.has('tearoff') && input.onboard === true && input.replay !== true) {
                const now = game.effectTime;
                if (nextTearOff < 0 || now < nextTearOff - PERIOD.tearOff) {
                    // First sight, or effectTime went back (a new Game run): restart the period.
                    nextTearOff = now + PERIOD.tearOff;
                } else if (now >= nextTearOff) {
                    nextTearOff = now + PERIOD.tearOff;
                    game.tearOff();
                }
            }
            if (visorKinds.has('rain')) {
                // Every frame: a later setWeather('dry') must not stop it.
                visor.setRain(1);
            }
            if (visorKinds.has('fog')) {
                visor.forceFog(FORCED_FOG);
            }
        },

        /**
         * After Game filled the frame's cockpit telemetry, before the cockpit reads it.
         *
         * @param {object} game  The Game (public fields only)
         * @param {object} telemetry  Game's cockpitTelemetry
         */
        frame(game, telemetry) {
            const now = game.effectTime;
            const feed = game.feed;

            if (kinds.has('lap') && now >= due.lap) {
                due.lap = now + PERIOD.lap;
                const lapMs = Math.round(LAP_TICKS * FIXED_DT * 1000);
                feed.lapFinished(now, { lapMs, lapTicks: LAP_TICKS, valid: true, sectorsMs: LAP_SECTORS_MS }, null, game.timingRefs);
            }

            if (kinds.has('shift') && now >= due.shift) {
                due.shift = now + PERIOD.shift;
                // Three up, three down, as a straight and a braking zone would.
                const dir = upshift ? 1 : -1;
                const before = gear;
                gear += dir;
                if (gear >= 6 || gear <= 2) {
                    upshift = !upshift;
                }
                feed.shiftLatched(now, dir, gear, before, 40, upshift ? 1 : 0.2, false, false, false);
            }

            if (kinds.has('radio') && now >= due.radio) {
                due.radio = now + PERIOD.radio;
                game.radioUntil = now + 2.5;
            }

            if (kinds.has('yellow') || kinds.has('blue')) {
                if (now >= due.flag) {
                    due.flag = now + PERIOD.flag;
                    onsets++;
                }
                telemetry.flagYellow = kinds.has('yellow') ? 1 : telemetry.flagYellow;
                telemetry.flagBlue = kinds.has('blue') ? 1 : telemetry.flagBlue;
                telemetry.flagOnset += onsets;
            }

            if (kinds.has('launch')) {
                if (launchFrom < 0 || now - launchFrom >= PERIOD.launch) {
                    launchFrom = now;
                    launchPhase = 0;
                }
                const t = now - launchFrom;
                const phase = t < LAUNCH_BITE_AT ? LAUNCH_PHASE.ARMED : t < LAUNCH_GO_AT ? LAUNCH_PHASE.BITE : LAUNCH_PHASE.GO;
                if (phase !== launchPhase) {
                    launchPhase = phase;
                    feed.launchPhase(now, phase);
                }
                if (phase !== LAUNCH_PHASE.GO) {
                    telemetry.launch = true;
                    telemetry.launchLit = Math.min(5, 1 + Math.floor(t / 0.85));
                    telemetry.rpm = 9600 + 700 * Math.sin(t * 5.3);
                }
            }
        },
    };
}
