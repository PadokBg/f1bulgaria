/**
 * Sector times derived from a ghost's frames (ghostSectors.js), the target
 * of the live split chip for a rival's lap and for personal ghosts saved
 * before ghosts stored `sectorsMs`:
 *
 * - autopilot laps on five tracks (a figure-of-eight, a street circuit, a
 *   chicane-heavy lap): with the lap's tick count every derived sector is
 *   the sim's own `sectorsMs` (±1 ms of rounding); from the frames alone
 *   S1 and S2 are too and S3 is within one sim tick (the line crossing is
 *   interpolated between two frames); also after the base64 round trip a
 *   rival's frames take;
 * - a novice lap with a stuck recovery (the timer gate pauses the frames);
 * - the official ghosts, once they carry `sectorsMs` for this SIM_VERSION;
 * - null for anything that is not one whole lap: no frames, half a lap,
 *   a lap cut short before the line (with and without lapTicks), a tick
 *   count that cannot be this lap's;
 * - the module stays on the Game side of the chunk split.
 *
 *   node scripts/game/ghost-sectors-selftest.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { driveAutopilot } from '../../resources/js/game/autopilot.js';
import { sectorsFromFrames } from '../../resources/js/game/ghostSectors.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { FRAME_EVERY, SIM_VERSION, createSimFromData, decodeFrames, encodeFrames } from '../../resources/js/game/sim.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACKS = ['red_bull_ring', 'monza', 'monaco', 'suzuka', 'marina_bay'];
/** Whole-ms rounding of each sector, the sim's and ours. */
const ROUNDING_MS = 1;
/** One sim tick in ms: the line crossing from frames alone may land a tick off. */
const TICK_MS = FIXED_DT * 1000;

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

const trackData = (slug) => JSON.parse(readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8'));

/**
 * Drives from the grid until the first finished lap. A steering wobble (a
 * deterministic sequence) makes a novice who runs off and gets recovered.
 */
function drive(slug, { pace = 1, wobble = 0 } = {}) {
    const sim = createSimFromData(trackData(slug));
    const input = { steer: 0, throttle: 0, brake: 0 };
    let seed = 12345;
    let offset = 0;
    let recoveringTicks = 0;
    for (let tick = 0; tick < 120 * 900; tick++) {
        driveAutopilot(sim, input, { pace });
        if (wobble > 0) {
            if (tick % 30 === 0) {
                seed = (seed * 1103515245 + 12345) & 0x7fffffff;
                offset = ((seed / 0x7fffffff) * 2 - 1) * wobble;
            }
            input.steer = Math.max(-1, Math.min(1, input.steer + offset));
        }
        const event = sim.tick(input);
        if (sim.phase === 'flying' && sim.recovering) {
            recoveringTicks++;
        }
        if (event?.type === 'finished') {
            return { track: sim.track, event, recoveringTicks };
        }
    }
    throw new Error(`${slug}: no finished lap`);
}

/**
 * The sector boundaries are exact either way; with `framesOnly` the finish
 * (and so S3) may be one tick off.
 */
function assertClose(derived, expected, label, { framesOnly = false } = {}) {
    assert.ok(Array.isArray(derived) && derived.length === 3, `${label}: three sectors (${JSON.stringify(derived)})`);
    for (let i = 0; i < 3; i++) {
        const diff = Math.abs(derived[i] - expected[i]);
        const tolerance = ROUNDING_MS + (framesOnly && i === 2 ? TICK_MS : 0);
        assert.ok(diff <= tolerance, `${label}: S${i + 1} ${derived[i]} ms vs the sim's ${expected[i]} ms (±${tolerance.toFixed(1)})`);
    }
}

let worstWithout = 0;
let worstWith = 0;
const laps = new Map();

for (const slug of TRACKS) {
    check(`${slug}: sectors from the frames match the sim's (exact, S3 within a tick from frames alone)`, () => {
        const { track, event } = drive(slug);
        laps.set(slug, { track, event });
        assert.ok(event.sectorsMs.every((ms) => ms > 0), 'the sim timed all three sectors');

        const without = sectorsFromFrames(track, event.frames);
        const withTicks = sectorsFromFrames(track, event.frames, FRAME_EVERY, event.lapTicks);
        assertClose(without, event.sectorsMs, 'frames only', { framesOnly: true });
        assertClose(withTicks, event.sectorsMs, 'frames + lapTicks');
        // With the tick count the three add up to the lap, as the sim's do
        // (each sector is rounded to whole ms on its own: ±1 ms).
        const sum = (sectors) => sectors[0] + sectors[1] + sectors[2];
        assert.ok(Math.abs(sum(withTicks) - event.lapMs) <= 1, `${sum(withTicks)} ms vs a ${event.lapMs} ms lap`);
        assert.ok(Math.abs(sum(withTicks) - sum(event.sectorsMs)) <= 1);

        for (let i = 0; i < 3; i++) {
            worstWithout = Math.max(worstWithout, Math.abs(without[i] - event.sectorsMs[i]));
            worstWith = Math.max(worstWith, Math.abs(withTicks[i] - event.sectorsMs[i]));
        }

        // A rival's frames arrive as base64 (Game.setRivalGhost → decodeFrames).
        const decoded = decodeFrames(encodeFrames(event.frames));
        assert.deepEqual(sectorsFromFrames(track, decoded, FRAME_EVERY, event.lapTicks), withTicks);
    });
}

check('a novice lap with a stuck recovery (frames paused by the timer gate) still matches', () => {
    // The first scenario that really gets stuck and still finishes the lap:
    // a list, so a later change to the sim's limits cannot quietly drop the case.
    const scenarios = [
        ['red_bull_ring', { pace: 0.8, wobble: 0.5 }],
        ['red_bull_ring', { pace: 0.9, wobble: 0.8 }],
        ['monza', { pace: 0.9, wobble: 0.6 }],
        ['silverstone', { pace: 0.85, wobble: 0.6 }],
        ['americas', { pace: 0.85, wobble: 0.7 }],
    ];
    let tested = null;
    for (const [slug, options] of scenarios) {
        let lap;
        try {
            lap = drive(slug, options);
        } catch {
            continue;
        }
        if (lap.recoveringTicks === 0) {
            continue;
        }
        assertClose(sectorsFromFrames(lap.track, lap.event.frames), lap.event.sectorsMs, `${slug} frames only`, { framesOnly: true });
        assertClose(sectorsFromFrames(lap.track, lap.event.frames, FRAME_EVERY, lap.event.lapTicks), lap.event.sectorsMs, `${slug} frames + lapTicks`);
        tested = `${slug} (${lap.recoveringTicks} ticks recovering)`;
        break;
    }
    assert.ok(tested !== null, 'no scenario got stuck and finished: add one that does');
    console.log(`  recovery lap: ${tested}`);
});

check('the official ghosts, where they carry sectorsMs for this SIM_VERSION', () => {
    let compared = 0;
    let stale = 0;
    for (const file of readdirSync(join(root, 'public/game-ghosts')).filter((name) => name.endsWith('.json'))) {
        const slug = file.replace(/\.json$/, '');
        const ghost = JSON.parse(readFileSync(join(root, 'public/game-ghosts', file), 'utf8'));
        if (ghost.v !== SIM_VERSION || !Array.isArray(ghost.sectorsMs) || !existsSync(join(root, `public/game-tracks/${slug}.json`))) {
            stale++;
            continue;
        }
        const track = createSimFromData(trackData(slug)).track;
        assertClose(sectorsFromFrames(track, decodeFrames(ghost.frames), FRAME_EVERY, ghost.lapTicks), ghost.sectorsMs, `ghost ${slug}`);
        compared++;
    }
    console.log(`  official ghosts: ${compared} compared, ${stale} without sectorsMs for SIM_VERSION ${SIM_VERSION} (skipped until build-ghosts.mjs runs)`);
});

check('null for anything that is not one whole lap', () => {
    const { track, event } = laps.get('red_bull_ring');
    const frames = event.frames;
    const frameCount = frames.length / 3;
    const firstFrames = (share) => frames.slice(0, Math.floor(frameCount * share) * 3);

    assert.equal(sectorsFromFrames(track, null), null);
    assert.equal(sectorsFromFrames(track, new Float32Array(0)), null);
    assert.equal(sectorsFromFrames(track, frames.slice(0, 3)), null, 'a single frame');
    assert.equal(sectorsFromFrames(null, frames), null, 'no track');
    assert.equal(sectorsFromFrames(track, frames, 0), null, 'a nonsense frame interval');

    assert.equal(sectorsFromFrames(track, firstFrames(0.5)), null, 'half a lap: no S2');
    assert.equal(sectorsFromFrames(track, firstFrames(0.5), FRAME_EVERY, event.lapTicks), null);
    assert.equal(sectorsFromFrames(track, firstFrames(0.95)), null, 'cut short before the line');
    assert.equal(sectorsFromFrames(track, firstFrames(0.95), FRAME_EVERY, event.lapTicks), null, 'lapTicks exposes the missing frames');
    assert.equal(sectorsFromFrames(track, frames, FRAME_EVERY, 100), null, 'a tick count shorter than the sectors');
    assert.notEqual(sectorsFromFrames(track, frames, FRAME_EVERY, 12.5), null, 'a non-integer tick count is ignored, not trusted');
});

check('Game-only: imports stay on the Game side, the page never imports it', () => {
    const source = readFileSync(join(root, 'resources/js/game/ghostSectors.js'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imports, ['./physics.js', './sim.js', './track.js']);
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(window|document|navigator|localStorage)\b|from 'three'/);
    for (const file of pageSources()) {
        // A module specifier, not the word (a page may name a prop or setting after it).
        const imports = /['"`][^'"`\n]*\/ghostSectors(?:\.js)?['"`]/.test(readFileSync(file, 'utf8'));
        assert.equal(imports, false, `${file} must not import the Game-only ghostSectors.js`);
    }
});

/** The page and its components: they must never reach a Game-only module. */
function pageSources() {
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(path);
            } else if (/\.(vue|js)$/.test(entry.name)) {
                files.push(path);
            }
        }
    };
    walk(join(root, 'resources/js/Pages'));
    walk(join(root, 'resources/js/Components'));
    return files;
}

console.log(`  worst difference: ${worstWithout} ms from frames only, ${worstWith} ms with lapTicks (tolerance ±${ROUNDING_MS} ms, S3 from frames ±${(ROUNDING_MS + TICK_MS).toFixed(1)} ms)`);
console.log(`Ghost sectors: ${checks} checks passed.`);
