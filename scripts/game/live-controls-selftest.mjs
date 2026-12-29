/**
 * What the player's hands do to a running Game, on the real one
 * (lib/headless-game.mjs: stubs for the browser and WebGL, no GPU, and here an
 * AudioContext that remembers only whether it runs and how loud it is).
 *
 * - A controller beside the keys. One that lies on the desk with a worn stick
 *   takes neither the gas nor the steering from them, nor the gas from a
 *   phone's automatic throttle; a player who holds nothing but the controller
 *   gives the simulation what he always gave it. The trace is what the Game
 *   drove with: the server's replay of it ends at the same place.
 * - The key M: the page hears of it, in a run and in a replay, and nothing
 *   flips by itself at a start or when the sound's chunk lands.
 * - Another app in front during a replay: the sound comes back with the
 *   player, for the next clip too; a muted one stays silent.
 *
 *   node scripts/game/live-controls-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readGamepad } from '../../resources/js/game/gamepad.js';
import { createSim, readTraceInput } from '../../resources/js/game/sim.js';
import { loadHeadlessGame, tick } from './lib/headless-game.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { Game, browser } = await loadHeadlessGame({ publicDir: join(root, 'public') });
const track = readFileSync(join(root, 'public/game-tracks/red_bull_ring.json'), 'utf8');
const warnings = [];
console.warn = (...parts) => warnings.push(parts.join(' '));

let checks = 0;
async function check(name, test) {
    try {
        await test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

// ── The controller ───────────────────────────────────────────────────────

const RT = 7;
const LT = 6;
let pads = [];
navigator.getGamepads = () => pads;
/** A controller with its left stick at `x` and these buttons pressed so far. */
const pad = (x, pressed = {}) => {
    pads = [{ connected: true, axes: [x, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ value: pressed[i] ?? 0, pressed: (pressed[i] ?? 0) > 0 })) }];
};
const read = (input) => {
    readGamepad(input);
    return input;
};
/** gamepad.js steerCurve: the feel that a controller's player has in his hands. */
const curve = (x) => {
    const pushed = Math.max(0, (Math.abs(x) - 0.08) / 0.92);
    return Math.sign(x) * pushed * (0.35 + 0.65 * pushed * pushed);
};

await check('a controller alone: the stick and the triggers reach the simulation as they always did', () => {
    for (const x of [-1, -0.62, -0.1, -0.08, -0.03, 0, 0.05, 0.09, 0.3, 0.5, 1]) {
        for (const [right, left] of [[0, 0], [0.4, 0], [0.5, 0], [1, 0], [0, 1], [1, 1]]) {
            pad(x, { [RT]: right, [LT]: left });
            const { steer, throttle, brake } = read({ steer: 0, throttle: 0, brake: 0 });
            assert.ok(Math.abs(steer + curve(x)) < 1e-12, `stick ${x}: ${steer}`);
            assert.deepEqual([throttle, brake], [right >= 0.5 ? 1 : 0, left >= 0.5 ? 1 : 0], `triggers ${right}, ${left}`);
        }
    }
});

await check('beside the keys it counts only for what it does: a stick pushed further than they steer, a trigger that is pressed', () => {
    const keys = { steer: -1, throttle: 1, brake: 0 };
    for (const x of [0.1, -0.1, 0.2, 1]) {
        pad(x);
        assert.deepEqual(read({ ...keys }), keys, `a stick at ${x}`);
    }
    // „Помощ при завиване“ hands a key over at an eighth of the lock and more.
    pad(0.1);
    assert.deepEqual(read({ steer: 0.125, throttle: 0, brake: 1 }), { steer: 0.125, throttle: 0, brake: 1 });
    pad(-0.9);
    assert.deepEqual(read({ steer: -0.125, throttle: 1, brake: 0 }), { steer: curve(0.9), throttle: 1, brake: 0 }, 'the stick is pushed: it steers, the key keeps the gas');
    pad(0, { [LT]: 1 });
    assert.deepEqual(read({ ...keys }), { steer: -1, throttle: 0, brake: 1 }, 'its brake goes before the key\'s gas');
});

// ── A running Game ───────────────────────────────────────────────────────

/** Remembers whether it runs, and the level of the node before the speakers; every other node and parameter answers and does nothing. */
class QuietContext {
    static last = null;
    state = 'suspended';
    sampleRate = 48000;
    currentTime = 0;
    destination = {};
    master = null;

    constructor() {
        QuietContext.last = this;
        const parameter = () => new Proxy({ value: 0 }, {
            get: (own, key) => own[key] ?? (typeof key !== 'string' || key.startsWith('_') ? undefined : (value) => { own.value = value; }),
        });
        const node = () => {
            const own = { connect: (target) => { this.master = target === this.destination ? made : this.master; }, disconnect() {}, start() {}, stop() {}, setPeriodicWave() {} };
            const made = new Proxy(own, { get: (target, key) => (typeof key === 'string' ? (target[key] ??= parameter()) : undefined) });
            return made;
        };
        return new Proxy(this, { get: (own, key) => (key in own ? own[key] : /^create[A-Z]/.test(String(key)) ? node : undefined) });
    }

    resume() {
        this.state = 'running';
        return Promise.resolve();
    }

    suspend() {
        this.state = 'suspended';
        return Promise.resolve();
    }

    close() {
        this.state = 'closed';
        return Promise.resolve();
    }

    createBuffer(channels, length) {
        return { getChannelData: () => new Float32Array(length), duration: length / this.sampleRate };
    }

    createPeriodicWave() {
        return {};
    }

    createMediaStreamDestination() {
        return { stream: { getAudioTracks: () => [{ readyState: 'live' }] } };
    }
}
globalThis.AudioContext = QuietContext;

let now = 1_000_000;
performance.now = () => now;
const drive = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) {
        now += 1000 / 60;
        browser.frame(now);
    }
};
const press = (code) => browser.window.dispatchEvent({ type: 'keydown', code, target: null, preventDefault() {} });
const release = (code) => browser.window.dispatchEvent({ type: 'keyup', code });
/** Longer than the sound's fade before it lets the context sleep. */
const fade = () => new Promise((resolve) => { setTimeout(resolve, 340); });

/** What the page is told: `muted` of every telemetry so far. */
const heard = [];
const build = async () => {
    browser.reseed();
    const game = new Game(browser.createCanvas(), JSON.parse(track), ({ muted }) => heard.push(muted), () => {}, { visualsV2: true });
    let ready = false;
    void game.ready.then(() => { ready = true; });
    while (!ready) {
        now += 1;
        await tick();
    }
    game.setOpponents(0);

    return game;
};

pads = [];
const game = await build();

await check('a worn controller on the desk: the keys keep the gas and the steering, and the trace is what was driven', () => {
    const run = (stick) => {
        pads = [];
        if (stick !== null) {
            pad(stick);
        }
        game.reset(true);
        press('ArrowUp');
        drive(4);
        press('ArrowLeft');
        drive(0.5);
        const { steer, throttle, brake } = game.input;
        release('ArrowLeft');
        release('ArrowUp');
        assert.deepEqual([steer, throttle, brake], [1, 1, 0], `stick ${stick}`);
        return game.sim.state.vForward;
    };
    game.start();
    const alone = run(null);
    assert.ok(alone * 3.6 > 120, `${(alone * 3.6).toFixed(0)} km/h`);
    for (const stick of [0.1, 0.14]) {
        const beside = run(stick);
        assert.ok(Math.abs(beside / alone - 1) < 0.03, `stick ${stick}: ${(beside * 3.6).toFixed(0)} km/h, without it ${(alone * 3.6).toFixed(0)}`);
    }

    // The keys, a pushed stick and a trigger in one run, as the server replays it.
    pad(0.1);
    game.reset(true);
    press('ArrowUp');
    drive(2);
    pad(-0.45);
    drive(0.4);
    pad(0.1, { [LT]: 1 });
    drive(0.6);
    release('ArrowUp');
    const inputs = game.sim.recInputs;
    const server = createSim(game.track, game.circuit);
    server.reset(true, game.soloSpawnIndex);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const played = new Set();
    for (let i = 0; i < inputs.length / 2; i++) {
        server.tick(readTraceInput(inputs, i, input));
        played.add(`${input.throttle}${input.brake}`);
    }
    assert.deepEqual([...played], ['10', '01'], 'the gas of the key, then the brake of the controller');
    assert.ok(inputs.length > 600);
    assert.deepEqual(server.state, game.sim.state);
});

await check('a phone with a controller: the automatic throttle goes on while the stick steers, and stops for its brake', () => {
    game.autoThrottle = true;
    pad(0.5);
    game.reset(true);
    drive(1);
    assert.deepEqual([game.input.throttle, game.input.brake], [1, 0]);
    assert.ok(Math.abs(game.input.steer + curve(0.5)) < 1e-12);
    pad(0.5, { [LT]: 1 });
    drive(0.1);
    assert.deepEqual([game.input.throttle, game.input.brake], [0, 1]);
    pads = [];
    game.autoThrottle = false;
});

/** Any path will do for a replay: the track's own centreline. */
const openReplay = async () => {
    const { xs, zs, count } = game.track;
    game.lastLapFrames = new Float32Array(1800);
    for (let k = 0; k < 600; k++) {
        game.lastLapFrames.set([xs[k % count], zs[k % count], Math.atan2(xs[(k + 1) % count] - xs[k % count], zs[(k + 1) % count] - zs[k % count])], k * 3);
    }
    assert.equal(await game.startReplay(), true);
};

await check('the key M reaches the page, in a run and in a replay', async () => {
    const next = () => {
        heard.length = 0;
        drive(0.1);
        assert.ok(heard.length > 0, 'telemetry comes');
        assert.deepEqual(heard, heard.map(() => game.sound.muted()), 'and says what the sound does');
        return heard[0];
    };
    assert.match(readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8'), /values\.muted/, 'the page reads this field');
    game.reset(true);
    const said = [next()];
    for (let i = 0; i < 2; i++) {
        press('KeyM');
        said.push(next());
    }
    await openReplay();
    for (let i = 0; i < 2; i++) {
        said.push(next());
        press('KeyM');
    }
    said.push(next());
    game.stopReplay();
    assert.deepEqual(said, [false, true, false, false, true, false]);
});

await check('another app in front of a replay: the sound comes back with the player, for the next clip too; a muted one stays silent', async () => {
    const away = async () => {
        browser.window.dispatchEvent({ type: 'blur' });
        await fade();
        assert.equal(QuietContext.last.state, 'suspended', 'silent behind the other app');
        browser.window.dispatchEvent({ type: 'focus' });
        drive(0.1);
        await fade();
    };
    const sounds = () => [QuietContext.last.state, QuietContext.last.master.gain.value > 0, game.sound.broadcasting()];
    await openReplay();
    drive(0.1);
    assert.deepEqual(sounds(), ['running', true, true], 'the replay');
    await away();
    assert.deepEqual(sounds(), ['running', true, true], 'the replay after it, in the television\'s mix as before');
    assert.ok(game.sound.tapStream(), 'the next clip has a sound track');
    game.sound.releaseTap();
    press('KeyM');
    await away();
    assert.deepEqual(sounds(), ['suspended', false, true], 'muted');
    press('KeyM');
    assert.deepEqual(sounds(), ['running', true, true], 'and back');
    game.stopReplay();
    await fade();
    assert.deepEqual(sounds(), ['running', true, false], 'the car again');
    game.dispose();
});

await check('nothing flips by itself: a start says what the page set, before and after the sound\'s chunk lands', async () => {
    const { padokLands } = globalThis;
    for (const muted of [true, false]) {
        localStorage.clear();
        let land = null;
        globalThis.padokLands = (name, start) => (name === './sound.js' ? new Promise((resolve) => { land = () => resolve(start()); }) : padokLands(name, start));
        const next = await build();
        // As the page does: its setting on the new Game, once more just before the start, and after it.
        next.setMuted(muted);
        next.sound.setMuted(muted);
        heard.length = 0;
        next.start();
        next.setMuted(muted);
        drive(0.3);
        const stub = next.sound;
        land();
        await next.soundReady;
        assert.notEqual(next.sound, stub, 'the real sound');
        drive(0.3);
        assert.ok(heard.length > 10);
        assert.deepEqual(new Set(heard), new Set([muted]));
        next.dispose();
    }
    globalThis.padokLands = padokLands;
});

assert.deepEqual(warnings.filter((line) => !/THREE\./.test(line)), [], 'no warning on the way');
console.log(`live-controls-selftest: ${checks} checks passed`);
process.exit(0);
