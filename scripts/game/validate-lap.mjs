/**
 * Сървърна валидация на обиколка от играта: преиграва записания вход
 * през СЪЩАТА симулация (resources/js/game/sim.js), която е играл клиентът,
 * и печата резултата като JSON на stdout.
 *
 * Вика се от ValidateGameLapJob с път до payload файл:
 *   node scripts/game/validate-lap.mjs /tmp/payload.json
 *
 * payload: { "trackFile": "/path/to/monza.json", "trace": "<encodeTrace JSON>" }
 * изход:   { "status": "finished|incomplete|version_mismatch|bad_trace",
 *            "lapMs": 84123|null, "sectorsMs": [..]|null, "valid": true|false,
 *            "steerClass": "digital"|"analog"|null }
 *
 * steerClass (W3.8, sim.js steerClassOf): 'digital' when every steer byte is
 * on the 1/8 ladder keys, buttons and the steering shaper record, else
 * 'analog'; null when the trace was refused before the replay (bad_trace,
 * version_mismatch). Informational: it never changes the verdict.
 *
 * Since SIM v4 every solo lap is driven from the solo spawn and its trace is
 * recorded from there (trace.start = {spawn}). The replay starts the car at
 * rest on the spawn the SERVER computes and runs the run-up too, so the
 * client controls nothing but its inputs: no start speed, position or
 * track-limits state to forge. A trace with a line snapshot (restoreForReplay)
 * is a client that skipped the spawn for a rolling start and is refused.
 *
 * The one worker replays everybody's laps, so what the trace claims must not
 * decide how long it works: inputs that are not text and a trace longer than
 * the game ever records are refused before the replay (bad_trace).
 *
 * Determinism: the replay must be BIT-EXACT with the client. The sim uses
 * only + − × / √ and dmath.js for trigonometry, never Math.sin/cos/tan/
 * atan2/hypot/pow (those differ between engines, even between Chrome and
 * Node, both V8). A divergence is never "a few milliseconds": one ulp either
 * vanishes or grows into a different run, which then ends 'incomplete' or
 * with another time. dmath-selftest.mjs guards the sources and compares
 * Chrome with Node. The PHP tolerance only absorbs the claimed number;
 * the stored time is always the replayed one.
 */

import { readFileSync } from 'node:fs';

import {
    SIM_VERSION,
    createSimFromData,
    decodeTrace,
    encodeFrames,
    replaySoloTrace,
    soloSpawnIndex,
    steerClassOf,
} from '../../resources/js/game/sim.js';

/**
 * No honest trace is longer. sim.js records from the spawn and throws the whole
 * recording away past 150 000 ticks (MAX_TRACE_TICKS: the 20 minutes the server
 * takes for a lap, plus the run-up); a third more is room to raise that.
 */
const MAX_TRACE_TICKS = 200_000;

const payloadPath = process.argv[2];

if (!payloadPath) {
    console.log(JSON.stringify({ status: 'bad_trace', lapMs: null, sectorsMs: null, valid: false, steerClass: null }));
    process.exit(0);
}

const fail = (status) => {
    console.log(JSON.stringify({ status, lapMs: null, sectorsMs: null, valid: false, steerClass: null }));
    process.exit(0);
};

let payload;
let trackData;
try {
    payload = JSON.parse(readFileSync(payloadPath, 'utf8'));
    trackData = JSON.parse(readFileSync(payload.trackFile, 'utf8'));
} catch {
    fail('bad_trace');
}

let trace = null;
try {
    // Text only, as decodeRaceTrace asks too: out of {"length": 100000000}
    // Buffer.from() makes that many bytes, and the replay would drive them all.
    if (typeof JSON.parse(payload.trace).inputs === 'string') {
        trace = decodeTrace(payload.trace);
    }
} catch {
    // Not a JSON object: refused below.
}

if (!trace?.start || trace.inputs.length === 0 || trace.inputs.length > MAX_TRACE_TICKS * 2) {
    fail('bad_trace');
}

if (trace.v !== SIM_VERSION) {
    // Стар клиент срещу нова физика — не може да се повтори честно.
    fail('version_mismatch');
}

const sim = createSimFromData(trackData);

// The trace names its spawn only so that a client with another spawn (or a
// rolling start) fails here; the replay takes the start from the track.
if (trace.start.spawn !== soloSpawnIndex(sim.track)) {
    fail('bad_trace');
}

// Преиграването „снима" обиколката: кадрите стават сървърният дух на
// потребителя (дуелите „Карай срещу…" в класацията). Входовете се записват
// повторно покрай тях — шепа килобайти, изхвърлят се.
const finished = replaySoloTrace(sim, trace);
const steerClass = steerClassOf(trace.inputs);

console.log(
    JSON.stringify(
        finished
            ? {
                status: 'finished',
                lapMs: finished.lapMs,
                sectorsMs: finished.sectorsMs,
                valid: finished.valid,
                lapTicks: finished.lapTicks,
                // Кадрите на духа — само при валидна обиколка (невалидната
                // не влиза в класацията, няма срещу кого да се кара).
                frames: finished.valid && finished.frames ? encodeFrames(finished.frames) : null,
                steerClass,
            }
            : { status: 'incomplete', lapMs: null, sectorsMs: null, valid: false, steerClass }
    )
);
