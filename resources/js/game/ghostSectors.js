/**
 * Sector times of a ghost that carries only its frames: a rival's lap from
 * the server, or a personal ghost saved before ghosts stored `sectorsMs`.
 * The live split chip compares the player against them (lapTargets.js).
 *
 * The frames are the ones the sim records (sim.js #updateLapTiming): one
 * [x, z, heading] triple every FRAME_EVERY counted lap ticks, frame k being
 * the car's state after lap tick (k + 1)·FRAME_EVERY. The sim decides the
 * sector on the position it projects at the START of a tick, which is the
 * previous tick's end state, so frame k is what the sector check of lap
 * tick (k + 1)·FRAME_EVERY + 1 sees. Each frame is projected the way the
 * sim projects the car, the same sector state machine runs over them, and
 * a boundary crossing is interpolated between the two frames around it:
 * the result lands on the sim's own tick or one next to it.
 *
 * Game-only (track.js and sim.js on the import chain). Runs once per ghost,
 * never per frame.
 */

import { FIXED_DT } from './physics.js';
import { FRAME_EVERY } from './sim.js';
import { projectOnTrack } from './track.js';

const SECTORS = 3;

/**
 * @param {import('./track.js').Track} track  A prepared track (prepareTrack)
 * @param {Float32Array|ArrayLike<number>|null} frames  [x, z, heading] per frame
 * @param {number} [frameEvery]  Counted lap ticks per frame (sim.js FRAME_EVERY)
 * @param {number|null} [lapTicks]  The lap's length in ticks when known (ghost
 *        JSON, server record): it sets S3 exactly and exposes truncated frames
 * @returns {[number, number, number]|null} Sector times in ms, or null when
 *          the frames do not hold a whole lap
 */
export function sectorsFromFrames(track, frames, frameEvery = FRAME_EVERY, lapTicks = null) {
    const frameCount = frames && typeof frames.length === 'number' ? Math.floor(frames.length / 3) : 0;
    if (!track || !(track.length > 0) || frameCount < 2 || !(frameEvery >= 1)) {
        return null;
    }
    const knownLapTicks = Number.isInteger(lapTicks) && lapTicks > 0 ? lapTicks : null;
    // A saved lap has exactly one frame per frameEvery ticks: fewer means cut short.
    if (knownLapTicks !== null && frameCount < Math.floor(knownLapTicks / frameEvery) - 1) {
        return null;
    }

    // The lap tick whose sector check sees frame k (see the module comment).
    const tickOf = (k) => (k + 1) * frameEvery + 1;

    const projection = {};
    const boundaryTicks = [null, null];
    let currentSector = 0;
    let previousProgress = null;
    let finishTicks = null;
    let hint = null;

    for (let k = 0; k < frameCount; k++) {
        projectOnTrack(track, frames[k * 3], frames[k * 3 + 1], hint, projection);
        hint = projection.index;
        const progress = clamp01(projection.distance / track.length);
        const sector = Math.min(SECTORS - 1, Math.floor(progress * SECTORS));

        // The sim's own rule: a sector ends when the next one begins, in order.
        if (sector !== currentSector) {
            if (sector === currentSector + 1 && currentSector < SECTORS - 1 && boundaryTicks[currentSector] === null) {
                boundaryTicks[currentSector] = crossingTick(previousProgress, progress, sector / SECTORS, k, tickOf, frameEvery);
            }
            currentSector = sector;
        }

        // The line: the first frame past it after the last sector (sim's wrappedForward).
        if (previousProgress !== null && previousProgress > 0.85 && progress < 0.15 && boundaryTicks[1] !== null) {
            finishTicks = crossingTick(previousProgress, progress + 1, 1, k, tickOf, frameEvery);
            break;
        }
        previousProgress = progress;
    }

    const [s1End, s2End] = boundaryTicks;
    const totalTicks = knownLapTicks ?? finishTicks;
    if (s1End === null || s2End === null || totalTicks === null || !(s1End < s2End && s2End < totalTicks)) {
        return null;
    }

    const toMs = (ticks) => Math.round(ticks * FIXED_DT * 1000);

    return [toMs(s1End), toMs(s2End - s1End), toMs(totalTicks - s2End)];
}

/**
 * The first whole lap tick at or past `boundary`, interpolated between frame
 * k − 1 and frame k (progress is near-linear over two ticks).
 */
function crossingTick(fromProgress, toProgress, boundary, k, tickOf, frameEvery) {
    const late = tickOf(k);
    if (fromProgress === null || k === 0 || !(toProgress > fromProgress)) {
        return late;
    }
    const early = tickOf(k - 1);
    const at = early + (frameEvery * (boundary - fromProgress)) / (toProgress - fromProgress);
    // Guard float noise on an exact hit; the crossing is never outside the pair.
    const tick = Math.ceil(at - 1e-9);
    return tick <= early ? early + 1 : tick > late ? late : tick;
}

function clamp01(value) {
    return value < 0 ? 0 : value > 1 ? 1 : value;
}
