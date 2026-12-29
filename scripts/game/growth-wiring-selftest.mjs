/**
 * The first-minute wiring across the Game, the sim and the page helpers.
 * Game.js needs WebGL, so its side of the contract is pinned at the source;
 * what it hands the page is exercised with the real sim, tracks, ghosts and
 * fixtures:
 *
 * - a solo run starts at rest on the spawn, and the session tracker reports
 *   progress 0 until the car first crosses the line (sessionTracker.js);
 * - the official ghost's sector times, read the way Game.getTarget() does,
 *   drive the S1 split chip (lapTargets.js);
 * - an invalid lap's `invalidation` reaches the close-out copy;
 * - Game.js re-exports the car model URL the lobby may warm: carModel.js
 *   MODEL_URL is the generated boot module's PADOK_CAR_BOOT.url (car wave 4).
 *
 * Usage: node scripts/game/growth-wiring-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { invalidReasonCopy, splitChip } from '../../resources/js/game/lapTargets.js';
import { FIXED_DT, speedKmh } from '../../resources/js/game/physics.js';
import { fillSplits } from '../../resources/js/game/presentationLatches.js';
import { createSessionTracker } from '../../resources/js/game/sessionTracker.js';
import { createSimFromData, decodeTrace, replaySoloTrace, soloSpawnIndex } from '../../resources/js/game/sim.js';

const ROOT = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const game = read('resources/js/game/Game.js');

let checks = 0;
async function check(name, fn) {
    await fn();
    checks++;
    console.log(`✓ ${name}`);
}

/** A method's body in Game.js (4-space class indentation). */
function methodBody(signature) {
    const start = game.indexOf(`\n    ${signature} {`);
    assert.ok(start >= 0, `Game.js: ${signature} not found`);
    const end = game.indexOf('\n    }\n', start);
    return game.slice(start, end);
}

/**
 * A method's body in Game.js, found by a pattern for its declaration line, for
 * a method whose parameter list a later wave widens: W3b's race levels give
 * setOpponents an options object, so the pin holds the wiring, not the
 * signature's exact text.
 */
function methodBodyMatching(declaration, name) {
    const match = declaration.exec(game);
    assert.ok(match, `Game.js: ${name} not found`);
    const end = game.indexOf('\n    }\n', match.index);
    return game.slice(match.index, end);
}

const SET_OPPONENTS = /\n {4}setOpponents\(count(?:, \{[^\n]*\} = \{\})?\) \{/;

/** Game.js's module-private helpers, evaluated on their own. */
function gameHelpers() {
    const source = (name) => {
        const match = new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`).exec(game);
        assert.ok(match, `Game.js: function ${name} not found`);
        return match[0];
    };
    return new Function('FIXED_DT', `${source('ticksToMs')}${source('validSectors')}return { ticksToMs, validSectors };`)(FIXED_DT);
}

await check('Game.js: the solo spawn at construction, on reset and when the page picks solo', () => {
    assert.match(game, /import \{[^}]*\bsoloSpawnIndex\b[^}]*\} from '\.\/sim\.js';/);
    assert.match(
        game,
        /this\.sim = createSim\(this\.track, this\.circuit\);[\s\S]{0,900}?this\.soloSpawnIndex = soloSpawnIndex\(this\.track\);\s*this\.sim\.reset\(true, this\.soloSpawnIndex\);/,
        'the constructor places the car on the spawn',
    );
    assert.match(methodBody('reset(keepRecords = true)'), /this\.sim\.reset\(keepRecords, this\.race \? null : this\.soloSpawnIndex\);/);
    const solo = /if \(!count\) \{([\s\S]*?)\n {8}\}/.exec(methodBodyMatching(SET_OPPONENTS, 'setOpponents(count)'))?.[1] ?? '';
    assert.match(solo, /this\.sim\.reset\(true, this\.soloSpawnIndex\);/, 'setOpponents(0) puts the car back on the spawn');
    assert.match(solo, /this\.#emitTarget\(\);\s*return;/, 'and tells the page its target');
    // A race emits null, so the page never splits race sectors against the solo ghost.
    // The race may carry its level and laps (W3b's race levels); the target is emitted either way.
    assert.match(
        methodBodyMatching(SET_OPPONENTS, 'setOpponents(count)'),
        /this\.race = createRace\(this\.sim, count(?:, \{[^}\n]*\})?\);(?:\s*\/\/[^\n]*)*\s*this\.#emitTarget\(\);/,
        'a race tells the page it has no target',
    );
});

await check('Game.js: targets, the finish payload and the brake cue as the page reads them', () => {
    const target = methodBody('getTarget()');
    assert.match(target, /if \(this\.race \|\| this\.disposed\) \{\s*return null;/, 'no target in a race');
    assert.ok(target.indexOf('this.rivalGhost') < target.indexOf('this.ghost;'), 'a rival wins over the personal or official ghost');
    for (const call of ['#loadOfficialGhost()', 'setRivalGhost(data)', '#saveGhost(frames, lapTicks, sectorsMs = null)']) {
        assert.match(methodBody(call.startsWith('#load') ? `async ${call}` : call), /this\.#emitTarget\(\);/, `${call} emits the target`);
    }
    assert.match(methodBody('#releasePageHandles()'), /this\.onTargetChange = noop;/);

    const finished = methodBody('#onLapFinished(event)');
    const targetAt = finished.indexOf('const target = this.getTarget();');
    assert.ok(targetAt >= 0 && targetAt < finished.indexOf('this.#saveGhost('), 'the lap is measured against the target it was driven against');
    assert.match(finished, /this\.#saveGhost\(event\.frames, event\.lapTicks, event\.sectorsMs\);/);
    assert.match(finished, /invalidation: event\.invalidation \?\? null,/);
    assert.match(finished, /\n {12}target,\n/);

    assert.match(game, /beyondLimits: sim\.beyondLimits === true,/);
    assert.match(game, /brakeCue: this\.brakeCueState,/);
    assert.match(game, /this\.brakeCueVibrates = isMobileDevice\(\);/, 'only a touch device buzzes');
    assert.match(game, /if \(this\.brakeCueVibrates && this\.brakeCue\.buzzed\(\)\) \{\s*navigator\.vibrate\?\.\(35\);/);
    // W3b's line (variant A2) sets lap 1's traffic options first and passes them to the cue.
    assert.match(
        game,
        /if \(this\.brakeCueEnabled && this\.started && !sim\.recovering && !this\.#isRunOver\(\)\) \{(?:\s*\/\/[^\n]*)*(?:\s*this\.cueOptions\.traffic = null;\s*if \(this\.race && this\.playerRace\.laps <= 1\) \{[^}]*\})?\s*this\.brakeCueState = this\.brakeCue\.update\(sim\.trackIndexHint \?\? 0, state\.vForward, dt(?:, this\.cueOptions)?\);/,
        'the cue runs once per rendered frame while driving, and never after the run is decided',
    );
    // The run is over on the solo lap's finish, and in a race on the flag:
    // race.js re-arms the player's flying lap at the line, so the phase alone
    // would let a phone buzz under the podium.
    assert.match(game, /#isRunOver\(\) \{\s*return this\.race \? this\.raceResult !== null : this\.sim\.phase === 'finished';\s*\}/);
    // The flag is taken (#finishRace) before the cue's gate in the same frame.
    assert.match(
        game,
        /if \(this\.race\?\.result && !this\.raceResult\) \{\s*this\.#finishRace\(\);\s*\}\s*\/\/ „СПИРАЙ“/,
        'the race result is in before the cue is evaluated on the flag frame',
    );
    // Nor do contacts buzz once the run is decided: the car coasting under the
    // podium scraped Baku's walls a dozen times in the browser QA.
    assert.match(game, /const feelsContact = !this\.#isRunOver\(\);/);
    assert.match(game, /if \(feelsContact\) \{\s*hapticPulse\('impact', strength\);\s*navigator\.vibrate\?\.\(Math\.round\(20 \+ strength \* 45\)\);\s*\}/);
    assert.match(game, /if \(feelsContact\) \{\s*navigator\.vibrate\?\.\(30\);\s*hapticPulse\('impact', strength\);\s*\}/);
    assert.match(game, /if \(feelsContact && sim\.onKerb && !this\.wasOnKerb\) \{\s*navigator\.vibrate\?\.\(8\);/);
    assert.equal((game.match(/navigator\.vibrate\?\.\(/g) ?? []).length, 5, 'every vibrate call is accounted for (cue, wall, contact, kerb, lights out)');
    // Auto-throttle drives the run only: none under the result screen.
    assert.match(game, /const runOver = this\.#isRunOver\(\);\s*this\.input\.throttle = this\.autoThrottle && !runOver/);
    // The race radio says what the v4 rule charges for (the clip id stays).
    // Short: a phone gives the radio one line of 156 to 236 px and cuts the rest (Index.vue .hud-chip).
    assert.match(game, /contact \? '\+5 с — удар отзад' : '\+5 с — срязан завой',/);
    assert.match(game, /`\$\{name\(event\.entry\)\}: \+5 с за удара в теб`/);
    assert.match(game, /this\.#say\('Изпреварване: \+0,5 МДж'/);
    assert.match(game, /\[contact \? 'penalty-contact' : 'penalty-track'\]/);
});

await check('no method that the oldest browsers of vite.config.js lack (Chrome 94, Firefox 93, Safari 15.0): esbuild lowers syntax and adds none', () => {
    const young = /\.(?:findLast|findLastIndex|toSorted|toReversed|toSpliced|hasOwn|groupBy|fromAsync)\(|\.at\(\s*-|\bstructuredClone\(/;
    for (const line of ['rings.findLastIndex(ring => ring.u)', 'done.at(-1) >= 0', 'structuredClone(a)']) {
        assert.match(line, young, 'the pattern is live');
    }
    const files = readdirSync(new URL('resources/js/game/', ROOT)).filter((name) => name.endsWith('.js') && name !== 'devFx.js');
    assert.ok(files.length > 100, `${files.length} files`);
    for (const path of [...files.map((name) => `resources/js/game/${name}`), 'resources/js/Pages/Game/Index.vue']) {
        read(path).split('\n').forEach((line, n) => assert.doesNotMatch(line, young, `${path}:${n + 1}`));
    }
});

await check('Game.js: sector times read back from storage are checked, lap times rounded like the sim', () => {
    const { ticksToMs, validSectors } = gameHelpers();
    const ghost = JSON.parse(read('public/game-ghosts/red_bull_ring.json'));
    assert.equal(ticksToMs(ghost.lapTicks), ghost.lapMs, 'the ghost file and Game agree on the lap');
    assert.deepEqual(validSectors(ghost.sectorsMs, ghost.lapMs), ghost.sectorsMs);
    assert.equal(validSectors([null, null, null], ghost.lapMs), null, 'a lap without sectors');
    assert.equal(validSectors([30000, 30000], 60000), null, 'two sectors');
    assert.equal(validSectors([30000, 30000.5, 29999.5], 90000), null, 'not whole ms');
    assert.equal(validSectors([30000, 30000, 30000], 95000), null, 'another lap');
    assert.deepEqual(validSectors([30001, 30001, 30001], 90000), [30001, 30001, 30001], 'per-sector rounding');
});

await check('the car model URL is the P26 boot URL (the lobby warms it from the server, GameLobbyAssets), and Game.js imports no page-only module', async () => {
    // W1.16: the lobby's car URL comes from the server, never from the Game module.
    assert.doesNotMatch(game, /CAR_MODEL_URL/);
    // Car wave 4: one URL source, the generated boot module (sync-car-contract.mjs), never a literal in carModel.js.
    const carModel = read('resources/js/game/carModel.js');
    assert.match(carModel, /\nimport \{ PADOK_CAR_BOOT \} from '\.\/carBoot\.generated\.js';\n/);
    assert.match(carModel, /\nexport const MODEL_URL = PADOK_CAR_BOOT\.url;\n/);
    assert.doesNotMatch(carModel, /\nexport const MODEL_URL = '/, 'no second, hand-written URL');
    const { PADOK_CAR_BOOT } = await import('../../resources/js/game/carBoot.generated.js');
    assert.match(PADOK_CAR_BOOT.url, /^\/game-models\/padok-car\.glb\?v=[0-9a-f]{8}$/);
    assert.equal(PADOK_CAR_BOOT.url, `/game-models/padok-car.glb?v=${PADOK_CAR_BOOT.version}`);
    assert.doesNotMatch(
        game,
        /(?:\bfrom|\bimport\s*\()\s*['"][^'"]*\/(?:firstRun|lapTargets|lobbyPrefetch|naturePrefetch|shareLinks|creativeCapture|shareCard)(?:\.js)?['"]/,
        'page-only modules stay out of the lazy Game chunk',
    );
    assert.match(game, /import \{ createBrakeCue \} from '\.\/brakeCue\.js';/);
    assert.match(game, /import \{ sectorsFromFrames \} from '\.\/ghostSectors\.js';/);
});

await check('a solo run from the spawn: progress 0 until the line, then the S1 chip against the gold ghost', async () => {
    const slug = 'red_bull_ring';
    const sim = createSimFromData(JSON.parse(read(`public/game-tracks/${slug}.json`)));
    const spawn = soloSpawnIndex(sim.track);
    sim.reset(true, spawn);
    assert.equal(sim.trackIndexHint, spawn);
    assert.equal(sim.state.vForward, 0, 'at rest');
    assert.equal(sim.phase, 'formation');
    assert.ok(sim.lastProgress > 0.9 && sim.lastProgress < 1, `spawn progress ${sim.lastProgress}`);
    assert.deepEqual(sim.recStart, { spawn }, 'the trace starts at the spawn');

    const events = [];
    const tracker = createSessionTracker({
        now: () => sim._simTick * FIXED_DT * 1000,
        uuid: () => 'attempt-1',
        createSession: async (metadata) => ({ id: metadata.client_id }),
        sendEvents: async (_session, batch) => { events.push(...structuredClone(batch)); },
    });
    tracker.start({ mode: 'solo', track: slug, device: 'mobile', context: { controls: 'buttons' } });

    // Game.getTarget() for the official ghost.
    const ghost = JSON.parse(read(`public/game-ghosts/${slug}.json`));
    const target = { kind: 'official', lapMs: Math.round(ghost.lapTicks * FIXED_DT * 1000), sectorsMs: ghost.sectorsMs, name: null };

    resetAutopilotDriver(sim);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const splits = [null, null, null];
    let crossedAt = null;
    let chip = null;
    for (let tick = 0; tick < 120 * 120 && chip === null; tick++) {
        driveAutopilot(sim, input, { pace: 0.8 });
        sim.tick(input);
        if (crossedAt === null && sim.phase === 'flying') {
            crossedAt = sim._simTick * FIXED_DT;
        }
        if (tick % 15 === 0) {
            tracker.observe({
                phase: sim.phase, sector: sim.currentSector + 1, trackProgress: sim.lastProgress, speed: speedKmh(sim.state),
                frameMs: 16, renderScale: 1, qualityTier: 'auto-full', lapValid: sim.lapValid, warnings: sim.warnings,
            });
            tracker.heartbeat();
            // Deliver as the page does between frames: a queue left to grow
            // past 300 events drops its oldest heartbeats.
            await tracker.flush();
        }
        fillSplits(sim, splits);
        if (splits[0] !== null) {
            chip = splitChip(0, splits[0], target);
        }
    }
    await tracker.flush();

    assert.ok(crossedAt !== null && crossedAt < 12, `the line within 12 s of rest (${crossedAt} s)`);
    const beats = events.filter((event) => event.type === 'heartbeat');
    const before = beats.filter((event) => event.data.phase === 'formation');
    assert.ok(before.length >= 10, 'heartbeats on the run-up');
    assert.ok(before.every((event) => event.data.progress === 0), 'the run-up reports progress 0');
    assert.ok(events.some((event) => event.type === 'moving' && event.data.progress === 0), 'moving off the spawn is still progress 0');
    const after = beats.filter((event) => event.data.phase === 'flying');
    assert.ok(after.length > 0 && after[0].data.progress < 0.1, 'after the line it follows the car from 0');

    assert.ok(chip, 'S1 split');
    assert.match(chip.text, /^С1 \d:\d\d\.\d · Цел \d:\d\d\.\d \([+−]\d+,\d\)$/, chip.text);
    assert.equal(chip.targetLabel, 'Цел');
    const cut = (ms) => Math.floor(ms / 100) / 10;
    assert.equal(chip.targetTime, `0:${cut(ghost.sectorsMs[0]).toFixed(1).padStart(4, '0')}`, 'the gold ghost\'s own S1');
    console.log(`  RBR: line after ${crossedAt.toFixed(2)} s from rest; ${chip.text}`);
});

await check('an invalid lap carries where and why to the close-out', () => {
    const fixture = JSON.parse(read('tests/Fixtures/game/monza-lap-cut.json'));
    const sim = createSimFromData(JSON.parse(read('public/game-tracks/monza.json')));
    const event = replaySoloTrace(sim, decodeTrace(fixture.trace));
    assert.equal(event?.valid, false);
    assert.equal(event.invalidation?.reason, 'cut');
    const copy = invalidReasonCopy(event.invalidation);
    assert.match(copy, /^Срязан завой при \d{1,3}% от обиколката\.$/, copy);
    assert.equal(copy, `Срязан завой при ${Math.round(event.invalidation.progress * 100)}% от обиколката.`);

    const clean = JSON.parse(read('tests/Fixtures/game/monza-lap.json'));
    const valid = replaySoloTrace(createSimFromData(JSON.parse(read('public/game-tracks/monza.json'))), decodeTrace(clean.trace));
    assert.equal(valid?.valid, true);
    assert.equal(valid.invalidation, null, 'a valid lap sends null');
    console.log(`  Monza cut fixture: ${copy}`);
});

console.log(`Growth wiring: ${checks} checks passed.`);
