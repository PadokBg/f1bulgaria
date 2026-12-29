/**
 * Селфтест на детерминизма: прост автопилот кара обиколка в симулацията,
 * записът ѝ се преиграва и времената трябва да съвпаднат ТОЧНО (същият
 * двигател → бит-идентично). Пада с код 1 при разминаване.
 *
 *   node scripts/game/selftest.mjs [public/game-tracks/monza.json]
 *
 * Автопилотът е умишлено посредствен — излита, връща се (recovery),
 * събира предупреждения: точно грозните пътища на симулацията, които
 * валидацията трябва да възпроизвежда 1:1.
 */

import { readFileSync } from 'node:fs';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import {
    createSimFromData,
    decodeTrace,
    encodeFrames,
    encodeTrace,
    readTraceInput,
    replaySoloTrace,
    soloSpawnIndex,
} from '../../resources/js/game/sim.js';

const trackFile = process.argv[2] ?? 'public/game-tracks/monza.json';
const trackData = JSON.parse(readFileSync(trackFile, 'utf8'));

// ── Hill-hold: колата не потегля сама назад от покой върху наклон ────────
const holdSim = createSimFromData(trackData);
let slopeIndex = 0;
for (let i = 1; i < holdSim.track.count; i++) {
    if (Math.abs(holdSim.track.gradient[i]) > Math.abs(holdSim.track.gradient[slopeIndex])) {
        slopeIndex = i;
    }
}
holdSim.state.x = holdSim.track.xs[slopeIndex];
holdSim.state.z = holdSim.track.zs[slopeIndex];
holdSim.state.heading = Math.atan2(holdSim.track.tx[slopeIndex], holdSim.track.tz[slopeIndex]);
holdSim.state.vForward = 0;
holdSim.state.vLateral = 0;
holdSim.trackIndexHint = slopeIndex;
holdSim.tick({ steer: 0, throttle: 0, brake: 0 });

if (holdSim.state.vForward !== 0 || holdSim.state.vLateral !== 0) {
    console.error(
        `СЕЛФТЕСТ: hill-hold пропусна движение от покой — ` +
        `vForward=${holdSim.state.vForward}, vLateral=${holdSim.state.vLateral}`
    );
    process.exit(1);
}

// ── Караме до първата завършена летяща обиколка ──────────────────────────
const sim = createSimFromData(trackData);
const input = { steer: 0, throttle: 0, brake: 0 };
const maxTicks = 10 * 60 * 120; // 10 минути симулация — таван

let finished = null;
let ticks = 0;
for (; ticks < maxTicks; ticks++) {
    driveAutopilot(sim, input);
    const event = sim.tick(input);
    if (event?.type === 'finished') {
        finished = event;
        break;
    }
}

if (!finished || !finished.trace) {
    console.error(`СЕЛФТЕСТ: автопилотът не завърши обиколка за ${ticks} тика`);
    process.exit(1);
}

console.log(
    `Обиколка: ${finished.lapMs} ms (${(ticks * FIXED_DT).toFixed(1)} s сим време), ` +
    `трейс ${finished.trace.inputs.length / 2} тика, кадри ${finished.frames ? finished.frames.length / 3 : 0}`
);

// ── Преиграване през сериализация (снапшот при линията) ─────────────────
// A line start (race grid, no solo spawn) records a state snapshot; the
// server no longer accepts it for solo laps, but restoreForReplay must stay
// exact for whatever replays it.
const trace = decodeTrace(encodeTrace(finished.trace));
const replaySim = createSimFromData(trackData);
replaySim.restoreForReplay(trace.start);

const replayInput = { steer: 0, throttle: 0, brake: 0 };
const traceTicks = Math.floor(trace.inputs.length / 2);
let replayed = null;

for (let i = 0; i < traceTicks; i++) {
    readTraceInput(trace.inputs, i, replayInput);
    const event = replaySim.tick(replayInput);
    if (event?.type === 'finished') {
        replayed = event;
        break;
    }
}

if (!replayed) {
    console.error('СЕЛФТЕСТ: преиграването не финишира');
    process.exit(1);
}

if (replayed.lapMs !== finished.lapMs) {
    console.error(`СЕЛФТЕСТ: времената се разминават — играно ${finished.lapMs} ms, преиграно ${replayed.lapMs} ms`);
    process.exit(1);
}

for (let i = 0; i < 3; i++) {
    if (replayed.sectorsMs[i] !== finished.sectorsMs[i]) {
        console.error(`СЕЛФТЕСТ: сектор ${i + 1} се разминава — ${finished.sectorsMs[i]} срещу ${replayed.sectorsMs[i]}`);
        process.exit(1);
    }
}

console.log(`СЕЛФТЕСТ ОК: преиграването възпроизведе ${replayed.lapMs} ms точно.`);

// ── The wall-stuck clock rides the line snapshot (W3.3) ──────────────────
// A lap armed while the car is pinned against a wall must replay with the
// same clock, or the live run recovers and the replay does not.
const pinnedSim = createSimFromData(trackData);
for (let i = 0; i < 30; i++) {
    pinnedSim.tick({ steer: 0, throttle: 1, brake: 0 });
}
pinnedSim.wallStuckTicks = 150;
pinnedSim.wallScrapeTicks = 170;
pinnedSim._wallStuckX = pinnedSim.state.x + 1;
pinnedSim._wallStuckZ = pinnedSim.state.z - 1;
pinnedSim._wallContactTick = pinnedSim._simTick - 20;
pinnedSim.rearmFlyingLap();
const pinnedStart = decodeTrace(encodeTrace({ v: 4, start: pinnedSim.recStart, inputs: new Uint8Array(2) })).start;
const unpinned = createSimFromData(trackData);
unpinned.restoreForReplay(pinnedStart);
if (
    unpinned.wallStuckTicks !== 150 ||
    unpinned.wallScrapeTicks !== 170 ||
    unpinned._wallStuckX !== pinnedSim._wallStuckX ||
    unpinned._wallStuckZ !== pinnedSim._wallStuckZ ||
    unpinned.wallContactTicks !== 20 ||
    unpinned.wallPinned !== true
) {
    console.error(
        `СЕЛФТЕСТ: the wall-stuck clock did not survive the snapshot — ` +
        `${unpinned.wallStuckTicks} ticks pinned, ${unpinned.wallScrapeTicks} scraping, contact ${unpinned.wallContactTicks} ticks ago, wallPinned ${unpinned.wallPinned}`
    );
    process.exit(1);
}
const oldStart = { ...pinnedStart };
delete oldStart.wallStuck;
delete oldStart.wallScrape;
delete oldStart.wallX;
delete oldStart.wallZ;
delete oldStart.wallAge;
unpinned.restoreForReplay(oldStart);
if (unpinned.wallStuckTicks !== 0 || unpinned.wallScrapeTicks !== 0 || unpinned.wallPinned !== false || unpinned.wallContactTicks <= 60) {
    console.error('СЕЛФТЕСТ: a snapshot without the wall clock is not "no recent contact"');
    process.exit(1);
}
console.log('СЕЛФТЕСТ ОК: the wall-stuck clock survives the line snapshot.');

// ── The solo spawn path (what players drive since SIM v4) ────────────────
// The car starts at rest on the final straight and the trace is recorded
// from there: the server (replaySoloTrace) replays the run-up as well.
const checksum = (frames) => {
    let sum = 0;
    for (let i = 0; i < frames.length; i++) {
        sum = (sum * 31 + Math.round(frames[i] * 1000)) % 2147483647;
    }
    return sum;
};

const spawnSim = createSimFromData(trackData);
const spawnIndex = soloSpawnIndex(spawnSim.track);
spawnSim.reset(false, spawnIndex);
resetAutopilotDriver(spawnSim);

let spawnLap = null;
let lineTick = null;
let spawnTicksDriven = 0;
for (let tick = 0; tick < maxTicks && !spawnLap; tick++) {
    driveAutopilot(spawnSim, input);
    const event = spawnSim.tick(input);
    spawnTicksDriven = tick + 1;
    if (lineTick === null && spawnSim.phase === 'flying') {
        lineTick = tick + 1;
    }
    if (event?.type === 'finished') {
        spawnLap = event;
    }
}

if (!spawnLap?.trace || !spawnLap.frames) {
    console.error('СЕЛФТЕСТ: от спауна автопилотът не завърши обиколка');
    process.exit(1);
}

const spawnTrace = decodeTrace(encodeTrace(spawnLap.trace));
const spawnTicks = spawnTrace.inputs.length / 2;
if (
    JSON.stringify(spawnTrace.start) !== JSON.stringify({ spawn: spawnIndex }) ||
    spawnTicks !== spawnTicksDriven
) {
    console.error(
        `СЕЛФТЕСТ: the solo trace does not run from the spawn — start ${JSON.stringify(spawnTrace.start)}, ` +
        `${spawnTicks} ticks recorded, ${spawnTicksDriven} driven from the spawn to the finish`
    );
    process.exit(1);
}
const spawnReplay = replaySoloTrace(createSimFromData(trackData), spawnTrace);

const same =
    spawnReplay &&
    spawnReplay.lapMs === spawnLap.lapMs &&
    spawnReplay.valid === spawnLap.valid &&
    spawnReplay.lapTicks === spawnLap.lapTicks &&
    JSON.stringify(spawnReplay.sectorsMs) === JSON.stringify(spawnLap.sectorsMs) &&
    spawnReplay.frames?.length === spawnLap.frames.length &&
    checksum(spawnReplay.frames) === checksum(spawnLap.frames) &&
    encodeFrames(spawnReplay.frames) === encodeFrames(spawnLap.frames);

if (!same) {
    console.error(
        `СЕЛФТЕСТ: обиколката от спауна се разминава — живо ${spawnLap.lapMs} ms/${spawnLap.lapTicks} тика, ` +
        `преиграно ${spawnReplay?.lapMs} ms/${spawnReplay?.lapTicks} тика`
    );
    process.exit(1);
}

console.log(
    `СЕЛФТЕСТ ОК: от спауна (${Math.round((spawnSim.track.count - spawnIndex) * spawnSim.track.spacing)} m преди линията, ` +
    `линията след ${(lineTick * FIXED_DT).toFixed(1)} s) ${spawnLap.lapMs} ms, ${spawnLap.valid ? 'валидна' : 'невалидна'}, ` +
    `преиграно точно, кадри ${checksum(spawnLap.frames)}.`
);
