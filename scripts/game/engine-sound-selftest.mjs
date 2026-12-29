/**
 * Селфтест на физическия модел на двигателя (engineWorklet.js) и на
 * логиката „какво иска двигателят" от sound.js.
 *
 *   node scripts/game/engine-sound-selftest.mjs
 *
 * Ухото остава съдия за тембъра (scripts/game/engine-lab.mjs); тук се пазят
 * свойствата, които не бива да се чупят при настройка: детерминизъм,
 * стабилност на тръбите, височина по оборотите, реакция на газта и
 * срязването, таван на сигнала, турбото и MGU-K на хибрида, цена за процесора.
 *
 * Step 7 W2.3 (the lazy sound chunk) adds: sound.js imports nothing; the
 * game's object has no lab controls (createEngineLab has them); shiftRpm and
 * a handed-over AudioContext; Game.js's createSoundStub answers like the real
 * sound, keeps iOS's audio session rule and hands its gesture-made context
 * over; and the build's minified worklet (worklet-minify.mjs) renders the
 * same samples as the source and keeps its manifest and URL contract.
 * ENGINE_SOUND_GAME_JS=<path> reads the stub from another copy of Game.js (a
 * scratch tree); without the lazy import in Game.js the stub checks skip.
 */

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseAst } from 'rollup/parseAst';

import { SHIFT_RPM, createDrivetrain, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import * as workletSource from '../../resources/js/game/engineWorklet.js';
import { ENGINE_PRESETS, EngineModel } from '../../resources/js/game/engineWorklet.js';
import { FIXED_DT, createCarState, step } from '../../resources/js/game/physics.js';
import { hybridEngineDemand } from '../../resources/js/game/sound.js';
import { minifyWorklet, workletMinify } from './worklet-minify.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const SAMPLE_RATE = 48000;
const BLOCK = 128;
/** Без случайни пукоти — за сравненията по ниво. */
const QUIET = { burblesPerSecond: 0, misfiresPerSecond: 0 };
/** Паления на оборот: V6 — 3, V10 — 5. */
const FIRINGS_PER_REV = { 'v6-hybrid': 3, v10: 5 };

/**
 * @param {{ engine?: string, rpm: number|((time: number) => number), load: number|((time: number) => number), mguk?: number, seconds: number, tuning?: object, seed?: number, before?: (model: EngineModel) => void, limiter?: boolean, exhaust?: number, intake?: number, mech?: number, lite?: boolean, Model?: typeof EngineModel }} scenario
 *   Model: the class to render with (the minified worklet's, against the source's)
 */
function render({ engine = 'v6-hybrid', rpm, load, mguk = 0, seconds, tuning, seed, before, limiter = false, exhaust = 1, intake = 0.3, mech = 0.2, lite = false, Model = EngineModel }) {
    const model = new Model(SAMPLE_RATE, { engine, tuning, seed, lite });
    const at = (value, time) => (typeof value === 'function' ? value(time) : value);
    model.rpm = at(rpm, 0);
    model.load = at(load, 0);
    model.limiterOn = limiter;
    model.mgukTarget = mguk;
    model.exhaustGain = exhaust;
    model.intakeGain = intake;
    model.mechGain = mech;
    before?.(model);
    const total = Math.floor(seconds * SAMPLE_RATE);
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    const blockLeft = new Float32Array(BLOCK);
    const blockRight = new Float32Array(BLOCK);
    const boost = [];
    for (let start = 0; start < total; start += BLOCK) {
        const time = start / SAMPLE_RATE;
        model.rpmTarget = at(rpm, time);
        model.loadTarget = at(load, time);
        model.process(blockLeft, blockRight, BLOCK, time);
        const count = Math.min(BLOCK, total - start);
        left.set(blockLeft.subarray(0, count), start);
        right.set(blockRight.subarray(0, count), start);
        boost.push(model.boost);
    }

    return { left, right, model, boost };
}

function rmsDb(signal, from = 0, to = signal.length) {
    let sum = 0;
    for (let i = from; i < to; i++) {
        sum += signal[i] * signal[i];
    }

    return 10 * Math.log10(sum / Math.max(1, to - from) + 1e-20);
}

/** Мощност (dB) на честота през Goertzel — без FFT за една точка. */
function powerAt(signal, frequency, from, length) {
    const k = (2 * Math.PI * frequency) / SAMPLE_RATE;
    const coefficient = 2 * Math.cos(k);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < length; i++) {
        const windowed = signal[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1)));
        const s0 = windowed + coefficient * s1 - s2;
        s2 = s1;
        s1 = s0;
    }

    return 10 * Math.log10(s1 * s1 + s2 * s2 - coefficient * s1 * s2 + 1e-20);
}

const sampleAt = (seconds) => Math.floor(seconds * SAMPLE_RATE);

/**
 * Two renders, sample for sample and bit for bit, the way deepStrictEqual
 * compares typed arrays (Object.is per entry on a plain array, such as the
 * boost per block). Not assert.deepEqual itself: on a mismatch Node builds a
 * line diff of both arrays before it throws, which at these lengths takes
 * minutes (Node 25: a 72,000-sample diff did not finish in 95 s) and reads as
 * a hang. This fails at the first differing sample and says where it is.
 *
 * @param {Float32Array|number[]} actual
 * @param {Float32Array|number[]} expected
 * @param {string} what the render and the channel, for the message
 * @param {(index: number) => string} [where] where an index falls in the render
 */
function assertSameSamples(actual, expected, what, where = (index) => `${(index / SAMPLE_RATE).toFixed(5)} s`) {
    if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) {
        assert.fail(`${what}: a ${actual?.constructor?.name}, expected a ${expected?.constructor?.name}`);
    }
    const typed = actual instanceof Float32Array;
    const actualBits = typed ? new Uint32Array(actual.buffer, actual.byteOffset, actual.length) : null;
    const expectedBits = typed ? new Uint32Array(expected.buffer, expected.byteOffset, expected.length) : null;
    const shared = Math.min(actual.length, expected.length);
    for (let i = 0; i < shared; i++) {
        if (typed ? actualBits[i] !== expectedBits[i] : !Object.is(actual[i], expected[i])) {
            const bits = typed ? ` (bits 0x${actualBits[i].toString(16)}, expected 0x${expectedBits[i].toString(16)})` : '';
            assert.fail(`${what}: sample ${i} of ${expected.length} (${where(i)}) is ${actual[i]}, expected ${expected[i]}${bits}`);
        }
    }
    if (actual.length !== expected.length) {
        assert.fail(`${what}: ${actual.length} samples, expected ${expected.length}`);
    }
}

for (const engine of Object.keys(ENGINE_PRESETS)) {
    const firingsPerRev = FIRINGS_PER_REV[engine];
    const top = engine === 'v10' ? 18000 : 12000;

    // ── Детерминизъм: същият seed → бит-идентичен звук ──────────────────
    {
        const sweep = { engine, rpm: (t) => 5000 + t * 6000, load: (t) => (t < 0.6 ? 1 : 0), seconds: 1.2, seed: 42 };
        const first = render(sweep);
        const second = render(sweep);
        assertSameSamples(second.left, first.left, `${engine}: същият seed и вход трябва да дадат същия звук`);
        const other = render({ ...sweep, seed: 43 });
        assert.notDeepEqual(first.left, other.left, `${engine}: друг seed = друг двигател`);
    }

    // ── Краен и в таван при всичко наведнъж: срязвания, лимитер, пукоти ──
    {
        const { left, right } = render({
            engine,
            rpm: (t) => 5000 + (top - 4000) * Math.abs(Math.sin(t * 1.3)),
            load: (t) => (Math.sin(t * 5) > 0 ? 1 : 0),
            mguk: -1,
            seconds: 4,
            limiter: true,
            mech: 1,
            before: (model) => {
                for (let i = 0; i < 12; i++) {
                    model.message({ type: 'cut', at: 0.2 + i * 0.3, duration: 0.035 });
                }
                model.message({ type: 'pops', times: [0.5, 0.55, 0.6, 1.5, 2.5], strength: 1 });
            },
        });
        for (const channel of [left, right]) {
            for (let i = 0; i < channel.length; i++) {
                assert.ok(Number.isFinite(channel[i]), `${engine}: NaN/Inf в семпъл ${i}`);
                assert.ok(Math.abs(channel[i]) <= 1, `${engine}: клипване в семпъл ${i}: ${channel[i]}`);
            }
        }
    }

    // ── Стабилност: спрян двигател → тръбите заглъхват, турбото спира ────
    {
        const { left } = render({ engine, rpm: (t) => (t < 0.5 ? top : 0), load: (t) => (t < 0.5 ? 1 : 0), seconds: 4, tuning: QUIET });
        // Турбото на хибрида се върти по инерция (~0.8 s константа) — чакаме го.
        const tail = rmsDb(left, sampleAt(3.4));
        assert.ok(tail < -80, `${engine}: след спиране звукът трябва да заглъхне, остана ${tail.toFixed(1)} dB`);
    }

    // ── Височина: палещата честота следва оборотите ──────────────────────
    for (const rpm of [6000, 9000, top]) {
        const { left } = render({ engine, rpm, load: 1, seconds: 1, tuning: QUIET, mech: 0 });
        const firing = (rpm / 60) * firingsPerRev;
        const atFiring = powerAt(left, firing, sampleAt(0.4), 16384);
        // Между хармониците на половинката на ордера не бива да има пик.
        const between = powerAt(left, firing * 1.1, sampleAt(0.4), 16384);
        assert.ok(
            atFiring - between > 15,
            `${engine} ${rpm} об/мин: палещата честота ${firing} Hz трябва да доминира (разлика ${(atFiring - between).toFixed(1)} dB)`
        );
    }

    // ── Газта: пълна газ е чувствително по-силна от затворена ────────────
    for (const rpm of [6000, top - 1000]) {
        const full = render({ engine, rpm, load: 1, seconds: 1.5, tuning: QUIET });
        const closed = render({ engine, rpm, load: 0, seconds: 1.5, tuning: QUIET });
        const difference = rmsDb(full.left, sampleAt(1)) - rmsDb(closed.left, sampleAt(1));
        assert.ok(difference > 8, `${engine} ${rpm} об/мин: газта трябва да дава > 8 dB, дава ${difference.toFixed(1)} dB`);
    }

    // ── Срязване при смяна: пулсациите спират ────────────────────────────
    {
        const base = { engine, rpm: top - 500, load: 1, seconds: 1, tuning: QUIET };
        const clean = render(base);
        const cut = render({ ...base, before: (model) => model.message({ type: 'cut', at: 0.5, duration: 0.035 }) });
        const window = [sampleAt(0.515), sampleAt(0.535)];
        const drop = rmsDb(clean.left, ...window) - rmsDb(cut.left, ...window);
        assert.ok(drop > 4, `${engine}: срязването трябва да свали нивото, свали го с ${drop.toFixed(1)} dB`);
        const beforeCut = cut.left.subarray(0, sampleAt(0.49));
        assertSameSamples(beforeCut, clean.left.subarray(0, beforeCut.length), `${engine}: преди срязването звукът е непроменен`);
    }

    // ── Настройката на живо сменя тръбите (лабораторията разчита на това) ─
    {
        const base = { engine, rpm: 9000, load: 1, seconds: 0.5, tuning: QUIET, seed: 7 };
        const stock = render(base);
        const longer = render({
            ...base,
            before: (model) => model.message({ type: 'tune', values: { primaryLength: ENGINE_PRESETS[engine].primaryLength * 1.3 } }),
        });
        assert.notDeepEqual(stock.left, longer.left, `${engine}: по-дълги първични тръби = друг звук`);
    }
}

// ── Хибрид: турбото закъснява без MGU-H ──────────────────────────────────
{
    const { boost } = render({ rpm: 11000, load: (t) => (t < 0.5 ? 0 : 1), seconds: 2.5, tuning: QUIET });
    const at = (seconds) => boost[Math.floor((seconds * SAMPLE_RATE) / BLOCK)];
    assert.ok(at(0.45) < 0.05, `Без газ турбото не бива да има напор (${at(0.45).toFixed(2)})`);
    assert.ok(at(0.65) < 0.5, `0.15 s след газта турбото още не е завъртяно — закъснението е белег на 2026 (${at(0.65).toFixed(2)})`);
    assert.ok(at(2.4) > 0.9, `След ~2 s напорът е пълен (${at(2.4).toFixed(2)})`);
}

// ── Хибрид: MGU-K вие по оборотите, когато дава или зарежда ──────────────
{
    const rpm = 11000;
    const mgukHz = (rpm / 60) * ENGINE_PRESETS['v6-hybrid'].mgukRatio * ENGINE_PRESETS['v6-hybrid'].mgukPolePairs;
    const idle = render({ rpm, load: 1, mguk: 0, seconds: 1, tuning: QUIET, exhaust: 0, intake: 0, mech: 1 });
    const harvesting = render({ rpm, load: 1, mguk: -1, seconds: 1, tuning: QUIET, exhaust: 0, intake: 0, mech: 1 });
    const gain = powerAt(harvesting.left, mgukHz, sampleAt(0.4), 16384) - powerAt(idle.left, mgukHz, sampleAt(0.4), 16384);
    assert.ok(gain > 20, `MGU-K при зареждане трябва да се чува на ${mgukHz.toFixed(0)} Hz (+${gain.toFixed(1)} dB)`);
}

// ── Хибрид: спирачната зона по правилата от 2026 ─────────────────────────
{
    const state = { liftSeconds: 0 };
    const demand = { load: 0, mguk: 0 };
    hybridEngineDemand(state, 1, 0, 60, 0.1, demand);
    assert.deepEqual(demand, { load: 1, mguk: 1 }, 'Пълна газ: ДВС на пълен товар, MGU-K дава');
    hybridEngineDemand(state, 0, 1, 60, 0.1, demand);
    assert.equal(demand.load, 0, 'Първите мигове след отпускането са чист overrun (пукане)');
    assert.equal(demand.mguk, -1, 'На спирачката MGU-K зарежда');
    for (let i = 0; i < 10; i++) {
        hybridEngineDemand(state, 0, 1, 40, 0.1, demand);
    }
    assert.ok(demand.load > 0.5, `След ~0.6 s ДВС се връща на товар, за да зарежда (${demand.load})`);
    hybridEngineDemand(state, 0, 0, 2, 0.1, demand);
    assert.deepEqual(demand, { load: 0, mguk: 0 }, 'Почти на място няма зареждане');
}

// ── W2.3: sound.js is a lazy chunk that imports nothing ─────────────────
// A static import (SHIFT_RPM from drivetrain.js was the last one) would make
// Rollup import it back from the Game chunk; a `?url` or import.meta would
// break the lab (plain ES in the browser) and Node. radioVoice.js, the other
// lazy audio chunk, imports nothing either.
{
    for (const file of ['sound.js', 'radioVoice.js']) {
        const source = readFileSync(join(ROOT, 'resources/js/game', file), 'utf8');
        const found = [];
        const walk = (node) => {
            if (!node || typeof node.type !== 'string') {
                return;
            }
            if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression' || node.type === 'MetaProperty') {
                found.push(node.type);
            }
            for (const value of Object.values(node)) {
                if (Array.isArray(value)) {
                    value.forEach(walk);
                } else if (value && typeof value === 'object') {
                    walk(value);
                }
            }
        };
        walk(parseAst(source));
        assert.deepEqual(found, [], `${file} must import nothing (W2.3: no back-import from the Game chunk), found ${found}`);
    }
    const sound = await import('../../resources/js/game/sound.js');
    assert.deepEqual(Object.keys(sound).sort(), ['createEngineLab', 'createEngineSound', 'hybridEngineDemand'], 'sound.js exports');
}

// ── The crackle on lifting off (Game.js, step 7 W7) ─────────────────────
// The pedal takes 0.09 s from 0.8 to 0.1 (physics.js), so a rule that wants both in two neighbouring frames never
// sounds above 12 fps. Game.js's own statement runs here on the real pedal and gearbox, through its fixed-step clock.
{
    const game = readFileSync(process.env.ENGINE_SOUND_GAME_JS ?? join(ROOT, 'resources/js/game/Game.js'), 'utf8');
    let statement = null;
    const walk = (node) => {
        if (node?.type === 'IfStatement' && statement === null) {
            const text = game.slice(node.start, node.end);
            if (text.startsWith('if (pedalThrottle > 0.8)') && text.includes('this.sound.overrun(')) {
                statement = text;
            }
        }
        for (const value of Object.values(node ?? {})) {
            if (value && typeof value === 'object') {
                walk(value);
            }
        }
    };
    walk(parseAst(game));
    assert.ok(statement, 'Game.js holds the crackle in one statement');
    const crackle = new Function('pedalThrottle', 'SHIFT_RPM', statement);
    const crackles = (fps, phase, { speed = 80, lift = 0, times = 1 } = {}) => {
        const state = createCarState({ xs: [0], zs: [0], tx: [0], tz: [1] });
        const input = { steer: 0, throttle: 1, brake: 0 };
        const drivetrain = createDrivetrain(false);
        let count = 0;
        const live = { effectTime: 0, fullThrottleAt: -1, drivetrain, carEffects: { pops() {} }, sound: { overrun: () => { count++; } } };
        let ticks = 0;
        // One second of full throttle at `speed`, then the foot leaves the pedal within `lift` seconds and the car coasts for a second.
        for (let frame = 1; frame <= fps * 2 * times; frame++) {
            for (; (ticks + 1) * FIXED_DT <= (frame + phase) / fps + 1e-9; ticks++) {
                const since = ((ticks * FIXED_DT) % 2) - 1;
                input.throttle = since < 0 ? 1 : lift === 0 ? 0 : Math.max(0, 1 - since / lift);
                state.vForward = since < 0 ? speed : state.vForward;
                step(state, input, FIXED_DT, true);
            }
            live.effectTime += 1 / fps;
            updateDrivetrain(drivetrain, state.vForward, input.throttle, 1 / fps);
            crackle.call(live, state.throttlePedal, SHIFT_RPM);
        }

        return count;
    };
    for (const fps of [20, 24, 30, 60, 120, 144]) {
        for (const phase of [0, 0.25, 0.5, 0.75]) {
            const where = `at ${fps} fps, ${phase} of a frame off`;
            assert.equal(crackles(fps, phase), 1, `One lift at 288 km/h crackles once ${where}`);
            assert.equal(crackles(fps, phase, { times: 3 }), 3, `and each of three lifts once ${where}`);
            assert.equal(crackles(fps, phase, { lift: 0.5 }), 0, `A slow lift is silent ${where}`);
            assert.equal(crackles(fps, phase, { speed: 8 }), 0, `and so is one at low revs ${where}`);
        }
    }
    console.log('The crackle on lifting off: once a quick lift at 20 to 144 fps, silent on a slow one and at low revs: OK');
}

// ── Цена: моделът трябва да е далеч под реалното време ───────────────────
// Timed in this thread's CPU time, not on the wall clock: other jobs on the
// machine stretch the wall clock, not the model's own work (W2, 28.10: with
// 24 busy processes on 8 logical CPUs the wall clock read 23–33 %, this
// thread 3.9–6.7 %). A busy laptop still runs its cores slower (under the W2
// agents' own load single runs read 5.5–11 %, idle 3.1–3.9 %), so the fastest
// of up to three runs counts: load only adds time, so a model that really is
// over the limit fails all three.
const threadCpuSeconds = () => {
    const { user, system } = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : process.cpuUsage();

    return (user + system) / 1e6;
};
for (const engine of Object.keys(ENGINE_PRESETS)) {
    const seconds = 4;
    let factor = Number.POSITIVE_INFINITY;
    let runs = 0;
    while (runs < 3 && factor >= 0.12) {
        const began = threadCpuSeconds();
        render({ engine, rpm: (t) => 6000 + t * 1500, load: 1, seconds });
        factor = Math.min(factor, (threadCpuSeconds() - began) / seconds);
        runs++;
    }
    // Десктоп ~0.03; телефонът е 3–5× по-бавен, а worklet-ът се отказва сам
    // над 0.5. Прагът хваща регресия, преди да стигне до телефоните.
    assert.ok(factor < 0.12, `${engine}: моделът е твърде скъп — ${(factor * 100).toFixed(1)} % от реалното време (процесорно време, най-бързото от ${runs} пускания)`);
    console.log(`Цена ${engine}: ${(factor * 100).toFixed(2)} % от реалното време (Node, процесорно време на нишката${runs > 1 ? `, най-бързото от ${runs} пускания` : ''})`);
}

/**
 * Game.js's createSoundStub (step 7, W2.3) against the real sound: the same
 * methods and return shapes, the same storage keys and iOS audio-session
 * rule, the AudioContext made inside the gesture and handed over with the
 * recorded state, and a silent but working game when the chunk never
 * arrives. The stub runs from Game.js's own text (a module-level function
 * whose free names are clamp01, noop and the browser globals), against the
 * caller's fakes.
 *
 * @param {string} game Game.js's source
 * @param {{FakeContext: Function, storage: object, audioSession: {type: string},
 *          log: string[], createEngineSound: Function}} fakes
 */
async function checkSoundStub(game, { FakeContext, storage, audioSession, log, createEngineSound }) {
    const ast = parseAst(game);
    const staticImports = ast.body.filter((node) => node.type === 'ImportDeclaration').map((node) => node.source.value);
    for (const lazy of ['./sound.js', './radioVoice.js']) {
        assert.ok(!staticImports.includes(lazy), `Game.js imports ${lazy} lazily only`);
    }
    assert.match(game, /import\('\.\/sound\.js'\)\s*\.then\(\(\{ createEngineSound \}\)/, 'A destructured import: Rollup drops createEngineLab and the lab controls');
    assert.match(game, /createEngineSound\(\{[^}]*\bshiftRpm: SHIFT_RPM\b[^}]*\}\)/, 'Game passes SHIFT_RPM in');
    assert.match(game, /createEngineSound\(\{[^}]*\bcontext\b[^}]*\}\)/, "and the stub's context");
    assert.match(game, /import\('\.\/radioVoice\.js'\)/, 'radioVoice.js is a chunk of its own');
    // W4.15: Game adds radioVoice's options ({ onMissingClip }); until INT lands that, the old call passes too.
    assert.match(game, /createRadioVoice\(\(\) => this\.sound(?:\)|,\s*\{\s*onMissingClip\b)/, 'The radio voice plays through the sound of the moment');
    const declaration = ast.body.find((node) => node.type === 'FunctionDeclaration' && node.id?.name === 'createSoundStub');
    assert.ok(declaration, 'Game.js declares createSoundStub at module level');
    // The declaration as a module of its own (strict, like Game.js), with
    // Game.js's clamp01 and noop beside it.
    const moduleDir = mkdtempSync(join(tmpdir(), 'padok-sound-stub-'));
    let createSoundStub;
    try {
        const file = join(moduleDir, 'soundStub.mjs');
        writeFileSync(file, [
            'const noop = () => {};',
            'function clamp01(v) {',
            '    return v < 0 ? 0 : v > 1 ? 1 : v;',
            '}',
            game.slice(declaration.start, declaration.end),
            'export { createSoundStub };',
            '',
        ].join('\n'));
        ({ createSoundStub } = await import(pathToFileURL(file).href));
    } finally {
        rmSync(moduleDir, { recursive: true, force: true });
    }
    const options = { shiftRpm: SHIFT_RPM, workletUrl: null };
    const reset = () => {
        storage.items.clear();
        storage.blocked = false;
        audioSession.type = 'auto';
    };
    const swap = (stub) => {
        let handed = null;
        const sound = stub.handOver((context) => {
            handed = context;
            return createEngineSound({ ...options, context });
        });
        return { sound, handed };
    };

    // The same surface and, before any context, the same return shapes.
    reset();
    const realKeys = Object.keys(createEngineSound(options)).sort();
    const made = FakeContext.created;
    const stub = createSoundStub();
    assert.deepEqual(Object.keys(stub).filter((key) => key !== 'handOver').sort(), realKeys, "The stub answers exactly the real sound's methods (plus handOver)");
    assert.deepEqual(stub.overrun(0.9), [], 'overrun() → [] (carEffects.pops)');
    assert.equal(stub.tearOff(true), false);
    assert.equal(stub.broadcasting(), false);
    assert.equal(await stub.decodeClip(new ArrayBuffer(8)), null, 'decodeClip → null: the radio skips that clip and decodes it again later');
    assert.equal(await stub.playRadio({ duration: 1 }), undefined);
    for (const name of ['update', 'shift', 'beep', 'impact', 'wallScrape', 'fanfare', 'recordChime', 'cheer', 'updateRival', 'updateBroadcast']) {
        stub[name](8000, 1, { speed: 60 }, 0, undefined, 0, 1);
    }
    // W4.15–W4.18: the clip tap, the earcons, the track's data, the Doppler
    // refs and the run-end status answer as the real sound does without a context.
    const contextless = createEngineSound(options);
    assert.equal(stub.tapStream(), null, 'tapStream() → null');
    assert.equal(contextless.tapStream(), null);
    assert.deepEqual(stub.audioStatus(), { state: 'none', model: 'none' }, "audioStatus() → {state: 'none', model: 'none'}");
    assert.deepEqual(contextless.audioStatus(), stub.audioStatus());
    stub.earcon('sector');
    stub.releaseTap();
    stub.setTrackData(null);
    stub.setDopplerRefs(null, null);
    assert.equal(FakeContext.created, made, 'Nothing makes an AudioContext before start()');
    await stub.dispose();

    // The preference keys: what the stub reads and writes, sound.js reads.
    for (const [muted, volume] of [[null, null], ['1', '0.35'], ['0', 'abc'], ['1', '7'], [null, '-2'], ['0', '0']]) {
        reset();
        if (muted !== null) {
            storage.items.set('padok-game-muted', muted);
        }
        if (volume !== null) {
            storage.items.set('padok-game-volume', volume);
        }
        const real = createEngineSound(options);
        const twin = createSoundStub();
        assert.equal(twin.muted(), real.muted(), `muted() reads sound.js's key (${muted})`);
        assert.equal(twin.volume(), real.volume(), `volume() reads sound.js's key (${volume})`);
    }
    reset();
    const writer = createSoundStub();
    writer.setMuted(true);
    writer.setVolume(0.4);
    const reader = createEngineSound(options);
    assert.equal(reader.muted(), true, "The stub's mute reaches the real sound through storage");
    assert.equal(reader.volume(), 0.4);
    writer.setVolume(Number.NaN);
    reader.setVolume(Number.NaN);
    assert.equal(writer.volume(), reader.volume(), 'setVolume falls back like sound.js (NaN → 1)');
    writer.setVolume(1.7);
    reader.setVolume(1.7);
    assert.equal(writer.volume(), reader.volume(), 'and clamps like it');

    // iOS: the same audio-session rule, call for call.
    const sequence = [['setMuted', false], ['start'], ['setMuted', true], ['setMuted', false], ['stop'], ['setMuted', false], ['setMuted', true], ['start'], ['setMuted', false], ['stop'], ['start'], ['setVolume', 0.5], ['stop']];
    const sessionTrace = (make) => {
        reset();
        const target = make();
        const trace = sequence.map(([name, value]) => {
            target[name](value);
            return audioSession.type;
        });
        void target.dispose();
        return trace;
    };
    const realTrace = sessionTrace(() => createEngineSound(options));
    assert.ok(realTrace.includes('playback') && realTrace.includes('auto'), `The sequence exercises both session types (${realTrace})`);
    assert.deepEqual(sessionTrace(() => createSoundStub()), realTrace, "The stub keeps sound.js's audio-session rule");

    // The gesture: start() makes and resumes the context synchronously; one
    // per stub; a stopped stub hands it over suspended and unstarted.
    reset();
    const before = FakeContext.created;
    const gesture = createSoundStub();
    log.length = 0;
    gesture.start();
    assert.equal(FakeContext.created, before + 1, 'start() makes the AudioContext synchronously, inside the gesture');
    assert.ok(log.includes('ctx.resume'), 'and resumes it there');
    gesture.start();
    assert.equal(FakeContext.created, before + 1, 'One context per stub');
    gesture.stop();
    const paused = swap(gesture);
    assert.equal(paused.handed?.state, 'suspended', 'stop() suspended it, and it is handed over so');
    assert.equal(paused.handed.master, null, 'A stopped stub hands over a sound that has not started');
    paused.sound.start();
    assert.equal(FakeContext.created, before + 1, 'The real sound builds on the handed context');
    assert.ok(paused.handed.master);
    await paused.sound.dispose();
    assert.equal(paused.handed.state, 'closed');

    // A started stub: the real sound starts on its context with its state.
    reset();
    const running = createSoundStub();
    running.setVolume(0.6);
    running.setRain(0.75);
    running.start();
    const runningMade = FakeContext.created;
    const live = swap(running);
    assert.equal(FakeContext.created, runningMade, "The real sound adopts the stub's context");
    assert.ok(live.handed.master, 'A started stub hands over a started sound');
    assert.equal(live.sound.volume(), 0.6);
    assert.equal(audioSession.type, 'playback');
    live.sound.update(8000, 0.5, { speed: 40 });
    const rainFilter = live.handed.nodes.find((node) => node.kind === 'BiquadFilter' && node.type === 'bandpass' && node.frequency.value === 4500);
    assert.ok(Math.abs(rainFilter.outputs[0].gain._target - 0.75 * 0.07) < 1e-12, 'The rain recorded by the stub plays');
    running.start();
    assert.equal(FakeContext.created, runningMade, 'A handed-over stub makes no second context');
    await live.sound.dispose();

    // Private mode: storage refuses, the hand-over still carries the choice.
    reset();
    storage.blocked = true;
    const privateMode = createSoundStub();
    privateMode.setMuted(true);
    privateMode.setVolume(0.3);
    privateMode.start();
    assert.equal(audioSession.type, 'auto', 'A muted start asks for no playback session');
    const kept = swap(privateMode);
    assert.equal(kept.sound.muted(), true, 'The mute survives the swap when storage refuses it');
    assert.equal(kept.sound.volume(), 0.3);
    assert.equal(audioSession.type, 'auto', 'and the session stays auto');
    await kept.sound.dispose();

    // The TV picture survives the swap.
    reset();
    const replaying = createSoundStub();
    replaying.setBroadcast(true);
    assert.equal(replaying.broadcasting(), true);
    const replay = swap(replaying);
    assert.equal(replay.sound.broadcasting(), true);
    await replay.sound.dispose();

    // W4.16: a muted start() makes the context inside the gesture but never
    // runs it, and the real sound keeps it so.
    reset();
    storage.items.set('padok-game-muted', '1');
    const quiet = createSoundStub();
    log.length = 0;
    quiet.start();
    assert.ok(!log.includes('ctx.resume'), `A muted stub start() never resumes its context (${log})`);
    const hushed = swap(quiet);
    assert.equal(hushed.handed?.state, 'suspended', 'It is made inside the gesture and handed over suspended');
    assert.ok(hushed.handed.master, 'and the real sound builds on it');
    assert.ok(!log.includes('ctx.resume'), 'without resuming it');
    await hushed.sound.dispose();

    // W4.15: the track's sound data and the Doppler refs follow the swap.
    reset();
    const carrier = createSoundStub();
    const listener = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0 };
    const rivals = [{ x: 5, z: 5, heading: 0, vForward: 0, vLateral: 0 }];
    carrier.setTrackData({ points: { xs: new Float32Array(4), zs: new Float32Array(4) }, stands: [], tunnel: true, streetWalls: false, underStructures: null });
    carrier.setDopplerRefs(listener, rivals);
    carrier.start();
    let refs = null;
    let carriedContext = null;
    const carried = carrier.handOver((context) => {
        carriedContext = context;
        const real = createEngineSound({ ...options, context });
        const setDopplerRefs = real.setDopplerRefs;
        real.setDopplerRefs = (...args) => {
            refs = args;
            setDopplerRefs(...args);
        };
        return real;
    });
    assert.ok(refs !== null && refs[0] === listener && refs[1] === rivals, 'setDopplerRefs reaches the real sound');
    assert.equal(carriedContext.nodes.filter((node) => node.kind === 'Convolver').length, 1, "setTrackData reaches it: the tunnel's reverb is built");
    await carried.dispose();

    // No chunk: a throwing hand-over keeps the stub as it was; dispose()
    // closes its context and gives the session back; silent but working.
    reset();
    const failing = createSoundStub();
    failing.start();
    assert.equal(audioSession.type, 'playback');
    const failedMade = FakeContext.created;
    assert.throws(() => failing.handOver(() => {
        throw new Error('the chunk did not evaluate');
    }), /did not evaluate/);
    log.length = 0;
    await failing.dispose();
    assert.ok(log.includes('ctx.close'), 'Without the chunk the stub closes its context');
    assert.equal(audioSession.type, 'auto', 'and gives the session back');
    failing.start();
    failing.setMuted(false);
    assert.equal(FakeContext.created, failedMade, 'A released stub makes no new context');
    assert.equal(audioSession.type, 'auto', 'and never asks for playback again');
    assert.equal(failing.muted(), false, "The page's sound toggle still answers");
    assert.deepEqual(failing.overrun(1), []);
    const idle = createSoundStub();
    await idle.dispose();
    assert.equal(FakeContext.created, failedMade, 'dispose() before any start() makes nothing');
    reset();
}

/**
 * W3-final's idle on the counting fake: started sources and connected edges
 * after 4 s of a standing car with the model live (AUDIO-A's first run of
 * the unchanged sound.js, 15.12.2026; W4/audio-a/work/idle-probe.mjs).
 */
const W3_FINAL_IDLE = { lowPower: { sources: 35, edges: 149 }, desktop: { sources: 35, edges: 157 } };

/**
 * W4.15–W4.17 on the counting fake (sound.js only; Game's wiring is INT's):
 * the idle regression gate, the layer gating, the extras' layers, the tunnel's
 * reverb, mute and the clip tap, the first start's fade, the earcons, the
 * crowd, the Doppler, the kerb pan, the TV mix, the radio's duck, the result
 * screen and the rival worklet's sleep.
 *
 * @param {{FakeContext: Function, workletNodes: object[], storage: object, log: string[],
 *          createEngineSound: Function, loaded: Function, settle: Function}} fakes
 */
async function checkSoundGraph({ FakeContext, workletNodes, storage, log, createEngineSound, loaded, settle }) {
    const listeners = [];
    window.addEventListener = (type, listener, options) => listeners.push({ type, listener, options });
    window.removeEventListener = (type, listener) => {
        const at = listeners.findIndex((entry) => entry.type === type && entry.listener === listener);
        if (at >= 0) {
            listeners.splice(at, 1);
        }
    };
    const gesture = (type) => {
        for (const entry of listeners.filter((candidate) => candidate.type === type)) {
            entry.listener();
        }
    };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const IDLE = { speed: 0, cameraMode: 'chase', kerb: false, gravel: false, slip: 0, brake: 0, crowd: 0, tunnel: false, limiter: false, spin: 0, wet: 0, wallHit: null, trackIndex: 1 };
    // Ten samples: index 0 by a stand's edge (5 m), the others 1 km away.
    const trackData = (extra = {}) => {
        const xs = new Float32Array(10).fill(1000);
        xs[0] = 0;
        return { points: { xs, zs: new Float32Array(10) }, stands: [{ cx: 0, cz: 20, radius: 15 }], tunnel: false, streetWalls: false, underStructures: null, ...extra };
    };
    const ownNodes = (context) => [...context.nodes, ...workletNodes.filter((node) => node.context === context)];
    const counts = (context) => {
        let sources = 0;
        let edges = 0;
        for (const node of ownNodes(context)) {
            edges += node.outputs.length;
            if (node.kind !== 'worklet' && node.started && !node.stopped) {
                sources++;
            }
        }
        return { sources, edges };
    };
    // What renders: reached from a playing source or a worklet AND reaching
    // the destination (an edge into a param reaches the param's node).
    const rendered = (context) => {
        const all = ownNodes(context);
        const next = (node) => node.outputs.map((target) => (typeof target === 'function' ? target.owner : target));
        const forward = new Set();
        const stack = all.filter((node) => node.kind === 'worklet' || (node.started && !node.stopped));
        while (stack.length > 0) {
            const node = stack.pop();
            if (!forward.has(node)) {
                forward.add(node);
                stack.push(...next(node).filter((target) => target && target !== context.destination));
            }
        }
        const reaches = new Set();
        for (let changed = true; changed; ) {
            changed = false;
            for (const node of all) {
                if (!reaches.has(node) && next(node).some((target) => target === context.destination || reaches.has(target))) {
                    reaches.add(node);
                    changed = true;
                }
            }
        }
        return new Set(all.filter((node) => forward.has(node) && reaches.has(node)));
    };
    const frames = (context, seconds, frame) => {
        for (let i = 0; i < Math.round(seconds * 60); i++) {
            context.currentTime += 1 / 60;
            frame(i);
        }
    };
    const lap = async (lowPower, data = undefined) => {
        const context = new FakeContext();
        const sound = createEngineSound({ workletUrl: 'engineWorklet.js', shiftRpm: SHIFT_RPM, lowPower, context });
        if (data !== undefined) {
            sound.setTrackData(data);
        }
        sound.start();
        loaded();
        await settle();
        return { context, sound };
    };
    const release = async ({ context, sound }) => {
        const done = sound.dispose();
        for (const node of workletNodes.filter((worklet) => worklet.context === context)) {
            node.port.onmessage?.({ data: { type: 'stopped' } });
        }
        await done;
    };
    // The graph's fixed points, found by their edges: the limiter feeds the
    // master, the compressor the limiter; a beep's envelope feeds the uiBus;
    // before any layer sounds the driver's mix is the one gain into the mix.
    const graph = ({ context, sound }) => {
        const limiter = context.nodes.find((node) => node.outputs.includes(context.master));
        const compressor = context.nodes.find((node) => node.outputs.includes(limiter));
        sound.beep(600);
        const uiBus = context.nodes.at(-1).outputs[0];
        const mix = context.nodes.find((node) => node.kind === 'Gain' && node !== uiBus && node.outputs.includes(compressor));
        const driverMix = context.nodes.find((node) => node.kind === 'Gain' && node.outputs.includes(mix));
        return { limiter, compressor, uiBus, mix, driverMix };
    };
    const byFrequency = (context, kind, type, frequency) =>
        context.nodes.find((node) => node.kind === kind && node.type === type && node.frequency.value === frequency);

    // 1. The regression gate (RM W4.16): idle starts no source and connects
    //    fewer edges than W3-final; 2. every layer lets go 2 s after its
    //    target fell to 0 (still playing out at 1.9 s).
    const BUSY = { ...IDLE, speed: 45, kerb: true, kerbSide: 1, runoff: true, slip: 0.5, brake: 0.8, spin: 0.2, wet: 1, satF: 1, satR: 0.5, lockF: 0.6, trackIndex: 0 };
    for (const lowPower of [true, false]) {
        const name = lowPower ? 'lowPower' : 'desktop';
        const run = await lap(lowPower, trackData());
        const idleFrame = () => {
            run.sound.update(4000, 0, IDLE);
            run.sound.updateRival(Infinity, 0, 0);
        };
        frames(run.context, 4, idleFrame);
        const idle = counts(run.context);
        const before = W3_FINAL_IDLE[name];
        assert.ok(idle.sources < before.sources && idle.edges < before.edges, `Idle (${name}): ${idle.sources} sources / ${idle.edges} edges, fewer than W3-final's ${before.sources} / ${before.edges}`);
        console.log(`W4.16 idle (${name}): ${idle.sources} started sources, ${idle.edges} connected edges (W3-final ${before.sources} / ${before.edges})`);
        const idleSet = rendered(run.context);
        frames(run.context, 3, () => {
            run.sound.update(9000, 0.6, BUSY);
            run.sound.updateRival(20, 44, -0.3, 3, 9800, 0, 0.6);
        });
        const busySet = rendered(run.context);
        assert.ok(busySet.size > idleSet.size + 20, `A busy lap frame renders the layers it needs (${busySet.size} nodes vs ${idleSet.size})`);
        frames(run.context, 1.9, idleFrame);
        assert.ok(rendered(run.context).size > idleSet.size, `1.9 s after their targets fell to 0 the layers still play out (${name})`);
        frames(run.context, 0.2, idleFrame);
        const after = rendered(run.context);
        const left = [...after].filter((node) => !idleSet.has(node)).map((node) => node.kind);
        assert.ok(after.size === idleSet.size && left.length === 0, `2 s after their targets fell to 0 no layer renders (${name}: ${left})`);
        await release(run);
    }

    // The slapback reads setTrackData's underStructures (index ranges, here
    // one across the lap line) or extras.bridge, sounds 0.4 s past the
    // structure, then lets go 2 s later; without either it stays disconnected.
    {
        const slapOf = (context) => context.nodes.find((node) => node.kind === 'Delay' && node.delayTime.value === 0.045);
        const run = await lap(true, trackData({ underStructures: [[8, 1]] }));
        const { context, sound } = run;
        const at = (trackIndex, seconds) => frames(context, seconds, () => sound.update(9000, 0.5, { ...IDLE, speed: 40, trackIndex }));
        at(5, 1);
        assert.deepEqual(slapOf(context).outputs, [], 'Outside the structures: disconnected');
        at(9, 0.2);
        assert.ok(slapOf(context).outputs.length > 0, 'Under a structure: the slapback');
        at(5, 2.3);
        assert.ok(slapOf(context).outputs.length > 0, '0.4 s past it and 1.9 s at 0: still playing out');
        at(5, 0.2);
        assert.deepEqual(slapOf(context).outputs, [], 'then it lets go');
        await release(run);
        const none = await lap(true, trackData());
        frames(none.context, 1, () => none.sound.update(9000, 0.5, { ...IDLE, speed: 40, trackIndex: 0 }));
        assert.deepEqual(slapOf(none.context).outputs, [], 'No structures in the data: disconnected');
        await release(none);
    }

    // 3. The extras reach their layers (lowPower: the mid bands), and the
    //    scrub's onset stays at rho 0.9 (quiet there: W4.15 pins it).
    {
        const run = await lap(true, trackData());
        const { context, sound } = run;
        const frame = (extras) => frames(context, 0.3, () => sound.update(9000, 0.5, { ...IDLE, speed: 30, ...extras }));
        const gravelFilter = byFrequency(context, 'BiquadFilter', 'lowpass', 240);
        const gravelMid = byFrequency(context, 'BiquadFilter', 'bandpass', 1732);
        frame({ grass: true });
        assert.equal(gravelFilter.frequency._target, 400, 'grass opens the rumble to 400 Hz');
        assert.equal(gravelFilter.outputs[0].gain._target, 0.11, 'at half the gravel level');
        assert.deepEqual([gravelMid.frequency._target, gravelMid.Q._target], [950, 1.05], 'lowPower grass: a mid band at 950 Hz (≈ 0.6–1.5 kHz)');
        assert.ok(Math.abs(gravelMid.outputs[0].gain._target - 0.055) < 1e-12);
        frame({ gravel: true });
        assert.deepEqual([gravelMid.frequency._target, gravelMid.Q._target], [1732, 0.87], 'lowPower gravel: a 1–3 kHz crunch');
        frame({ runoff: true });
        assert.equal(byFrequency(context, 'BiquadFilter', 'highpass', 1800).outputs[0].gain._target, 0.06, 'runoff: the asphalt run-off hiss');
        const whine = byFrequency(context, 'Oscillator', 'triangle', 20);
        frame({ speed: 4, gear: 0 });
        assert.equal(whine.frequency._target, 240, 'gear 0: the reverse whine (speed × 60 Hz)');
        frame({ speed: 4, gear: 3 });
        assert.equal(whine.frequency._target, 88, 'a forward gear: speed × 22 Hz');
        const scrubFilter = byFrequency(context, 'BiquadFilter', 'bandpass', 1800);
        frame({ satF: 1, satR: 0 });
        const scrubGain = scrubFilter.outputs[0];
        assert.ok(scrubGain.gain._target > 0, 'satF/satR: saturated fronts, free rears scrub');
        frame({ satF: 0.9, satR: 0 });
        assert.equal(scrubGain.gain._target, 0, 'and rho 0.9 is still quiet (the onset is pinned at 0.9)');
        frame({ satF: 0.95, satR: 0 });
        assert.ok(scrubGain.gain._target > 0, 'above it the scrub rises');
        frame({ lockF: 0.6 });
        const lockGain = byFrequency(context, 'BiquadFilter', 'bandpass', 950).outputs[0].outputs[0];
        assert.ok(Math.abs(lockGain.gain._target - 0.18) < 1e-12, 'lockF: the locked front');
        frame({ kerb: true, kerbSide: 1 });
        const kerbPan = byFrequency(context, 'BiquadFilter', 'highpass', 500).outputs[0].outputs[0];
        assert.equal(kerbPan.kind, 'StereoPanner');
        assert.equal(kerbPan.pan._target, 0.6, 'kerbSide +1 (the track normal, right): the rattle pans right');
        frame({ kerb: true, kerbSide: -1 });
        assert.equal(kerbPan.pan._target, -0.6, 'kerbSide −1: left');
        // lowPower impacts: a 1.2–2.5 kHz crack of 40 ms (Q 1.33), not the shift's 2.6 kHz click (Q 2).
        const madeBefore = context.nodes.length;
        sound.impact(0.5);
        const crack = context.nodes.slice(madeBefore).find((node) => node.kind === 'BiquadFilter' && node.type === 'bandpass');
        assert.ok(crack && crack.frequency.value === 1732 && crack.Q.value === 1.33, 'lowPower impact: the phone-speaker crack');
        assert.ok(Math.abs(crack.outputs[0].gain.last[2] - (context.currentTime + 0.04)) < 1e-9, 'of 40 ms');
        await release(run);
        const desktop = await lap(false);
        const desktopBefore = desktop.context.nodes.length;
        desktop.sound.impact(0.5);
        assert.ok(!desktop.context.nodes.slice(desktopBefore).some((node) => node.kind === 'BiquadFilter' && node.type === 'bandpass'), 'Desktop speakers keep the thump alone');
        await release(desktop);
    }

    // 4. The tunnel's convolver exists only where setTrackData says there is
    //    a tunnel (before or after the start); its send works.
    for (const [data, expected] of [[undefined, 0], [trackData(), 0], [trackData({ tunnel: true }), 1]]) {
        const run = await lap(true, data);
        frames(run.context, 0.3, () => run.sound.update(4000, 0, IDLE));
        assert.equal(run.context.nodes.filter((node) => node.kind === 'Convolver').length, expected, `The convolver only with a tunnel (tunnel: ${data?.tunnel})`);
        await release(run);
    }
    {
        const run = await lap(false);
        run.sound.setTrackData(trackData({ tunnel: true }));
        const convolver = run.context.nodes.find((node) => node.kind === 'Convolver');
        assert.ok(convolver, 'setTrackData after the start builds it then');
        frames(run.context, 0.3, () => run.sound.update(9000, 0.5, { ...IDLE, speed: 40, tunnel: true }));
        const send = run.context.nodes.find((node) => node.outputs.includes(convolver));
        assert.equal(send.gain._target, 0.9, 'and the tunnel sends to it');
        await release(run);
    }

    // 5. Mute: fade, then suspend; start(), setBroadcast, the iOS recovery
    //    and the gesture listener never resume a muted context; the clip tap
    //    does (W4-D11), with the master at 0, until releaseTap().
    {
        storage.items.set('padok-game-muted', '1');
        const context = new FakeContext();
        const sound = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM, context });
        log.length = 0;
        sound.start();
        assert.ok(!log.includes('ctx.resume'), 'A muted start() never resumes the context');
        await wait(350);
        assert.equal(context.state, 'suspended', 'it suspends it once the fade is done');
        const gestures = listeners.filter((entry) => entry.listener === listeners[0]?.listener);
        assert.deepEqual(gestures.map((entry) => entry.type).sort(), ['keydown', 'mousedown', 'pointerdown', 'pointerup', 'touchend'], 'One listener on the activation events (MDN, "User activation")');
        assert.ok(gestures.every((entry) => entry.options?.passive === true && entry.options?.capture === true), 'passive, on the capture phase');
        sound.setBroadcast(true);
        sound.setBroadcast(false);
        for (const type of ['pointerdown', 'pointerup', 'keydown', 'mousedown', 'touchend']) {
            gesture(type);
        }
        context.state = 'interrupted';
        context.onstatechange();
        sound.update(4000, 0, IDLE);
        assert.ok(!log.includes('ctx.resume'), `nor setBroadcast, the iOS recovery or a gesture (${log})`);
        context.state = 'suspended';
        const track = sound.tapStream();
        assert.ok(track, 'The clip tap returns its track');
        assert.ok(log.includes('ctx.resume'), 'and runs the muted context while it records (W4-D11)');
        assert.equal(context.master.gain.last?.[1], 0, 'with the master at 0');
        sound.releaseTap();
        await wait(350);
        assert.equal(context.state, 'suspended', 'releaseTap() suspends it again');
        log.length = 0;
        sound.setMuted(false);
        assert.ok(log.includes('ctx.resume'), 'Unmute (a gesture of its own) runs it again');
        context.state = 'suspended';
        log.length = 0;
        gesture('pointerdown');
        assert.ok(log.includes('ctx.resume'), 'Unmuted, a gesture resumes a context the browser suspended');
        await sound.dispose();
        assert.equal(listeners.length, 0, 'dispose() removes the gesture listeners');
        storage.items.clear();
    }

    // 6. The first start fades in over ≈ 1.5 s (3 τ of 0.5 s); later ones in 0.2 s.
    {
        const context = new FakeContext();
        const sound = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM, context });
        sound.start();
        const [method, level, , tau] = context.master.gain.last;
        assert.deepEqual([method, tau], ['setTargetAtTime', 0.5], `The first start's fade-in: τ 0.5 s, 95 % at 1.5 s (${context.master.gain.last})`);
        assert.ok(level > 0);
        sound.stop();
        sound.start();
        assert.equal(context.master.gain.last[3], 0.2, 'A later start: 0.2 s');
        await sound.dispose();
    }

    // 7. The clip tap: null without a context or the node; fed from the
    //    limiter, before the master; released by releaseTap() and stop().
    {
        assert.equal(createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM }).tapStream(), null, 'tapStream() → null without a context (the attract)');
        const bare = new FakeContext();
        bare.createMediaStreamDestination = undefined;
        const old = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM, context: bare });
        old.start();
        assert.equal(old.tapStream(), null, 'and without MediaStreamAudioDestinationNode');
        await old.dispose();
        const run = await lap(false);
        const { limiter } = graph(run);
        const track = run.sound.tapStream();
        const destination = run.context.nodes.find((node) => node.kind === 'MediaStreamDestination');
        const feed = run.context.nodes.find((node) => node.outputs.includes(destination));
        assert.equal(track, destination.stream.getAudioTracks()[0], 'tapStream() returns the destination’s audio track');
        assert.ok(limiter.kind === 'DynamicsCompressor' && limiter.outputs.includes(feed), 'fed from the limiter, before the master: volume and mute do not thin a clip');
        run.sound.releaseTap();
        assert.deepEqual(feed.outputs, [], 'releaseTap() disconnects it');
        assert.equal(run.sound.tapStream(), track, 'A second tap reuses the live track');
        run.sound.stop();
        assert.deepEqual(feed.outputs, [], 'stop() releases it too');
        run.sound.start();
        track.readyState = 'ended';
        assert.notEqual(run.sound.tapStream(), track, 'An ended track gets a new destination');
        await release(run);
    }

    // 8. Earcons: on the uiBus (past the mix's sends and every duck), silent
    //    in a replay frame, in the TV picture and without a context.
    {
        createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM }).earcon('sector');
        const run = await lap(true);
        const { context, sound } = run;
        const { uiBus, compressor, mix } = graph(run);
        assert.deepEqual(uiBus.outputs, [compressor], 'The uiBus goes straight to the compressor');
        assert.notEqual(uiBus, mix);
        const played = (kind) => {
            const before = context.nodes.length;
            sound.earcon(kind);
            return context.nodes.slice(before);
        };
        frames(context, 0.1, () => sound.update(4000, 0, IDLE));
        for (const [kind, tones] of [['sector', 2], ['invalid', 1], ['lap', 1], ['firstValid', 2]]) {
            const made = played(kind);
            const envelopes = made.filter((node) => node.kind === 'Gain');
            assert.equal(made.filter((node) => node.kind === 'Oscillator').length, tones, `earcon('${kind}'): ${tones} tone(s)`);
            assert.ok(envelopes.every((node) => node.outputs[0] === uiBus), `on the uiBus (${kind})`);
        }
        const buzz = played('invalid').find((node) => node.kind === 'Oscillator');
        assert.deepEqual([buzz.type, buzz.frequency.last[0], buzz.frequency.last[1]], ['sawtooth', 'exponentialRampToValueAtTime', 330], 'invalid: a 440 → 330 Hz buzz');
        assert.equal(played('unknown').length, 0);
        frames(context, 0.1, () => sound.update(4000, 0, { ...IDLE, replay: true }));
        assert.equal(played('sector').length, 0, 'Silent in a replay frame');
        frames(context, 0.1, () => sound.update(4000, 0, IDLE));
        sound.setBroadcast(true);
        assert.equal(played('lap').length, 0, 'and in the TV picture');
        await release(run);
    }

    // 9. The crowd from the stands: (1 − edge/150 m)², 0 beyond 150 m; with
    //    the track's data and no stands, none at all; no TV crowd bed on a
    //    street circuit.
    {
        const xs = Float32Array.from([0, 100, 140, 151, 200, 1000]);
        const points = { xs, zs: new Float32Array(6) };
        const run = await lap(true, { points, stands: [{ cx: 0, cz: 0, radius: 0 }], tunnel: false, streetWalls: false, underStructures: null });
        const { context, sound } = run;
        const { mix, driverMix } = graph(run);
        // Each step moves the gain by more than setP's 1e-4 (a 149 m point would not).
        let crowdGain = null;
        const crowdAt = (trackIndex) => {
            frames(context, 0.2, () => sound.update(4000, 0, { ...IDLE, crowd: 0.8, trackIndex }));
            crowdGain ??= context.nodes.find((node) => node.kind === 'Gain' && node !== driverMix && node.outputs.includes(mix) && node.gain._target !== undefined);
            return crowdGain.gain._target / 0.11;
        };
        assert.ok(Math.abs(crowdAt(0) - 1) < 1e-6, 'At the stand: full');
        assert.ok(Math.abs(crowdAt(1) - (1 - 100 / 150) ** 2) < 1e-6, '100 m out: (1 − 100/150)²');
        assert.ok(Math.abs(crowdAt(2) - (1 - 140 / 150) ** 2) < 1e-6, '140 m out: still heard');
        assert.equal(crowdAt(3), 0, 'beyond 150 m: 0, whatever Game’s own crowd (0.8) says');
        assert.equal(crowdAt(4), 0);
        assert.ok(crowdAt(0) > 0.99);
        sound.setTrackData({ points, stands: [], tunnel: false, streetWalls: false, underStructures: null });
        assert.equal(crowdAt(0), 0, 'No stands in the data: no crowd at all');
        sound.setBroadcast(true);
        assert.equal(crowdGain.gain._target, 0.05, 'The TV picture: a light crowd bed (BROADCAST_CROWD)');
        sound.setBroadcast(false);
        sound.setTrackData({ points, stands: [], tunnel: false, streetWalls: true, underStructures: null });
        sound.setBroadcast(true);
        assert.equal(crowdGain.gain._target, 0, 'none on a street circuit');
        await release(run);
    }

    // 10. The Doppler: the player overtakes a car (70 vs 62 m/s, 3.5 m apart)
    //     at 60 Hz with ±2 ms of frame-time noise, through Game's loop (120 Hz
    //     steps, renders interpolated by the accumulator). Today's estimate:
    //     the distance to the rival's RAW state differenced over
    //     performance.now(); the refs: their velocities through the 50 ms
    //     one-pole. Jitter: the RMS pitch error of the applied factor against
    //     the exact one, in cents, while the rival is heard (< 70 m).
    {
        const run = await lap(true);
        const { context, sound } = run;
        let seed = 0x2545f491;
        const random = () => {
            // mulberry32: a fixed sequence for a fixed test.
            seed = (seed + 0x6d2b79f5) | 0;
            let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
            return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
        };
        const STEP = 1 / 120;
        const LATERAL = 3.5;
        const PLAYER = 70;
        const RIVAL = 62;
        const playerZ = (time) => PLAYER * time;
        const rivalZ = (time) => 60 + RIVAL * time;
        const factor = (closing) => 1 + Math.min(0.3, Math.max(-0.3, (3 * closing) / 340));
        const listener = { x: 0, z: 0, heading: 0, vForward: PLAYER, vLateral: 0 };
        const rival = { x: LATERAL, z: 60, heading: 0, vForward: RIVAL, vLateral: 0 };
        sound.updateRival(60, RIVAL, 0, 0, 10000, 0, 0.8);
        const rivalNode = workletNodes.filter((node) => node.context === context)[1];
        const rpm = rivalNode.parameters.get('rpm');
        const unity = rpm._target;
        sound.setDopplerRefs(listener, [rival]);
        const today = [];
        const refs = [];
        let frameTime = 0;
        let accumulator = 0;
        let steps = 0;
        let previous = null;
        let previousNow = 0;
        while (frameTime < 15) {
            const dt = 1 / 60 + (random() * 4 - 2) / 1000;
            frameTime += dt;
            accumulator += dt;
            while (accumulator >= STEP) {
                steps++;
                accumulator -= STEP;
            }
            const renderTime = (steps - 1 + accumulator / STEP) * STEP;
            listener.z = playerZ(renderTime);
            rival.z = rivalZ(renderTime);
            const dz = rival.z - listener.z;
            const distance = Math.hypot(LATERAL, dz);
            const exact = factor((-(RIVAL - PLAYER) * dz) / distance);
            const raw = Math.hypot(LATERAL, rivalZ(steps * STEP) - listener.z);
            const now = frameTime + (random() * 1.5) / 1000;
            const closing = previous !== null && Math.abs(previous - raw) < 15 ? (previous - raw) / Math.max(1 / 240, now - previousNow) : 0;
            const heard = previous !== null && distance < 70;
            previous = raw;
            previousNow = now;
            context.currentTime = 1 + (Math.floor((frameTime * 48000) / 128) * 128) / 48000;
            sound.updateRival(distance, RIVAL, 0, 999, 10000, 0, 0.8, 0);
            if (heard) {
                today.push(1200 * Math.log2(factor(closing) / exact));
                refs.push(1200 * Math.log2(rpm._target / unity / exact));
            }
        }
        const rms = (values) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
        const jitterToday = rms(today);
        const jitterRefs = rms(refs);
        console.log(`W4.15 Doppler jitter: ${jitterRefs.toFixed(1)} cents RMS from the refs, ${jitterToday.toFixed(1)} from today's frame difference (${refs.length} frames heard)`);
        assert.ok(jitterRefs <= 15, `Doppler jitter ≤ 15 cents RMS (${jitterRefs.toFixed(1)})`);
        assert.ok(jitterRefs < jitterToday / 3, 'well under the frame difference’s');
        await release(run);
    }

    // 11. The TV mix: a car shot plays the onboard mix, switched only when
    //     cutSerial changes; the tunnel's send works in the replay.
    {
        const run = await lap(false, trackData({ tunnel: true }));
        const { context, sound } = run;
        const engine = workletNodes.find((node) => node.context === context);
        const intake = engine.parameters.get('intake');
        const convolver = context.nodes.find((node) => node.kind === 'Convolver');
        const send = context.nodes.find((node) => node.outputs.includes(convolver)) ?? null;
        sound.setBroadcast(true);
        const view = { onCar: true, cutSerial: 1, tunnel: false };
        const shot = () => frames(context, 0.2, () => sound.updateBroadcast(30, 50, 0.4, 5, 9000, 0, view));
        shot();
        assert.equal(intake._target, 0.9, 'A car shot: the onboard mix (MODEL_MIX.onboard)');
        view.onCar = false;
        shot();
        assert.equal(intake._target, 0.9, 'The same cutSerial keeps it');
        view.cutSerial = 2;
        shot();
        assert.equal(intake._target, 0.1, 'A new cutSerial: the trackside mix (MODEL_MIX.broadcast)');
        view.tunnel = true;
        shot();
        const tunnelSend = send ?? context.nodes.find((node) => node.outputs.includes(convolver));
        assert.equal(tunnelSend.gain._target, 0.9, "The tunnel's send in the replay");
        await release(run);
    }

    // 12. The radio's duck: playRadio dips radioDuck; a contact's automation
    //     writes engineDuck only, so it cannot cancel the radio's.
    {
        const run = await lap(true);
        const { context, sound } = run;
        const { uiBus } = graph(run);
        frames(context, 0.1, () => sound.update(4000, 0, IDLE));
        const modelTone = byFrequency(context, 'BiquadFilter', 'lowpass', 6500);
        const engineDuck = modelTone.outputs.find((node) => node.kind === 'Gain').outputs[0];
        const radioDuck = engineDuck.outputs[0];
        void sound.playRadio({ duration: 1.5 });
        const voice = context.nodes.find((node) => node.kind === 'WaveShaper' && node.outputs[0]?.outputs.includes(uiBus));
        assert.ok(voice, 'The radio plays on the uiBus, past the tunnel and bridge sends');
        const radioCalls = radioDuck.gain.count;
        assert.ok(radioCalls > 0, 'and dips radioDuck');
        const contactCalls = engineDuck.gain.count;
        sound.impact(1);
        sound.wallScrape(1);
        assert.ok(engineDuck.gain.count > contactCalls, 'A contact ducks engineDuck');
        assert.equal(radioDuck.gain.count, radioCalls, 'and leaves the radio’s duck alone');
        await release(run);
    }

    // 13. W4.17: the run over and the car standing (|v| < 1 m/s) for 3 s →
    //     the driver's mix at ≈ −12 dB; moving again, back to full.
    {
        const run = await lap(true);
        const { context, sound } = run;
        const { driverMix } = graph(run);
        frames(context, 2.9, () => sound.update(4000, 0, { ...IDLE, speed: 0.5, runOver: true }));
        assert.equal(driverMix.gain._target, 1, 'Before 3 s the mix stays');
        frames(context, 0.2, () => sound.update(4000, 0, { ...IDLE, speed: 0.5, runOver: true }));
        assert.equal(driverMix.gain._target, 0.25, 'After 3 s standing with the run over: 0.25');
        assert.ok(Math.abs(20 * Math.log10(driverMix.gain._target) + 12) < 0.1, '≈ −12 dB');
        frames(context, 0.1, () => sound.update(6000, 0.5, { ...IDLE, speed: 3, runOver: true }));
        assert.equal(driverMix.gain._target, 1, 'Moving again: full');
        frames(context, 3.5, () => sound.update(4000, 0, { ...IDLE, runOver: false }));
        assert.equal(driverMix.gain._target, 1, 'A car standing in a live run keeps it');
        await release(run);
    }

    // 14. The rival worklet sleeps 2 s after its voice fell silent (never
    //     while heard), wakes before its next cut, hears no cut asleep, and
    //     after its stop nothing more.
    {
        const run = await lap(true);
        const { context, sound } = run;
        log.length = 0;
        frames(context, 1, () => sound.updateRival(30, 60, 0.2, 0, 10000, 0, 0.8));
        assert.ok(workletNodes.filter((node) => node.context === context).length === 2, "The rival's model voice runs");
        assert.ok(!log.includes('post:sleep') && !log.includes('post:wake'), `No sleep while it is heard, no wake for an awake one (${log})`);
        frames(context, 1.9, () => sound.updateRival(Infinity, 0, 0));
        assert.ok(!log.includes('post:sleep'), 'nor 1.9 s after it fell silent');
        frames(context, 0.2, () => sound.updateRival(Infinity, 0, 0, 0, 10000, 1, 0.8));
        assert.equal(log.filter((entry) => entry === 'post:sleep').length, 1, 'It sleeps 2 s after');
        const asleepAt = log.lastIndexOf('post:sleep');
        frames(context, 0.2, () => sound.updateRival(Infinity, 0, 0, 0, 10000, 1, 0.8));
        assert.ok(!log.slice(asleepAt).includes('post:cut'), 'A sleeping worklet gets no cut');
        log.length = 0;
        sound.updateRival(30, 60, 0.2, 0, 10000, 1, 0.8);
        assert.deepEqual(log.filter((entry) => entry === 'post:wake' || entry === 'post:cut'), ['post:wake', 'post:cut'], 'It wakes before its next cut');
        frames(context, 2.2, () => sound.updateRival(Infinity, 0, 0));
        log.length = 0;
        await release(run);
        const stopAt = log.indexOf('post:stop');
        assert.equal(log.filter((entry) => entry === 'post:stop').length, 2, `Both worklets are stopped (${log})`);
        assert.ok(!log.slice(stopAt).some((entry) => entry === 'post:sleep' || entry === 'post:wake'), 'and nothing follows the stop');
    }

    delete window.addEventListener;
    delete window.removeEventListener;
    console.log('W4.15–W4.17 sound graph: idle gate, layer gating, extras, tunnel, mute and tap, first fade, earcons, crowd, Doppler, kerb pan, TV mix, radio duck, result screen, rival sleep: OK');
}

// ── W4.16: late cut/blip messages are clamped to the model's clock ───────
// sound.js posts a cut or a blip with the main thread's currentTime, which
// the worklet has already run past when the message arrives: its 35 ms cut
// shrank or ended before it began. The model clamps `at` to the last
// block's time and to at most 0.25 s ahead; before its first block it takes
// `at` as given, because Node schedules ahead of rendering (the cases above).
{
    const model = new EngineModel(SAMPLE_RATE, { engine: 'v6-hybrid', tuning: QUIET });
    model.message({ type: 'cut', at: 3, duration: 0.035 });
    assert.equal(model.cutFrom, 3, 'Before its first block the model takes `at` as given');
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    let time = 0;
    for (let block = 0; block < 40; block++) {
        time = (block * BLOCK) / SAMPLE_RATE;
        model.process(left, right, BLOCK, time);
    }
    model.message({ type: 'cut', at: time - 0.05, duration: 0.035 });
    assert.equal(model.cutFrom, time, 'A late cut starts at the model clock (the last block), not in the past');
    assert.equal(model.cutUntil, time + 0.035, 'and keeps its whole length');
    model.message({ type: 'blip', at: time - 1, duration: 0.09 });
    assert.equal(model.blipUntil, time + 0.09, 'A late blip keeps its whole length');
    model.message({ type: 'cut', at: time + 0.1, duration: 0.035 });
    assert.equal(model.cutFrom, time + 0.1, 'A cut inside the window is kept as sent');
    model.message({ type: 'cut', at: time + 60, duration: 0.035 });
    assert.equal(model.cutFrom, time + 0.25, 'A cut far ahead is pulled in to 0.25 s');
    model.message({ type: 'cut', duration: 0.035 });
    assert.equal(model.cutFrom, time, 'A cut without `at` is a cut now');
}
{
    // What the player hears: a cut meant for 0.451 s that arrives at 0.501 s
    // (50 ms late) still cuts after it arrives; unclamped, its window had
    // closed before it arrived and nothing changed.
    const blocks = Math.floor(SAMPLE_RATE / BLOCK);
    const arrival = 188;
    const play = (late) => {
        const model = new EngineModel(SAMPLE_RATE, { engine: 'v6-hybrid', tuning: QUIET });
        model.rpm = 11500;
        model.rpmTarget = 11500;
        model.load = 1;
        model.loadTarget = 1;
        const out = new Float32Array(blocks * BLOCK);
        const left = new Float32Array(BLOCK);
        const right = new Float32Array(BLOCK);
        for (let block = 0; block < blocks; block++) {
            const time = (block * BLOCK) / SAMPLE_RATE;
            if (late && block === arrival) {
                model.message({ type: 'cut', at: time - 0.05, duration: 0.035 });
            }
            model.process(left, right, BLOCK, time);
            out.set(left, block * BLOCK);
        }
        return out;
    };
    const clean = play(false);
    const late = play(true);
    const from = arrival * BLOCK;
    const drop = rmsDb(clean, from + sampleAt(0.015), from + sampleAt(0.032)) - rmsDb(late, from + sampleAt(0.015), from + sampleAt(0.032));
    assert.ok(drop > 4, `A cut that arrives 50 ms late still cuts: it lowered the level by ${drop.toFixed(1)} dB`);
    assertSameSamples(late.subarray(0, from), clean.subarray(0, from), 'Nothing changes before the late cut arrives');
}

// ── W4.16: the rival's worklet sleeps and wakes ──────────────────────────
// sound.js puts an unheard rival to sleep ('sleep') and wakes it when it is
// heard again ('wake'). Asleep, process() writes silence (over whatever the
// buffer held) and runs neither the model nor the load report, yet stays
// active (true), so the node is not collected; 'wake' resumes with a 10 ms
// fade-in, because the model restarts mid-waveform; 'stop' still ends it.
{
    const posted = [];
    let processorClass = null;
    const scope = {
        AudioWorkletProcessor: class {
            constructor() {
                this.port = { onmessage: null, postMessage: (data) => posted.push(data), close() {} };
            }
        },
        registerProcessor: (name, cls) => {
            if (name === 'padok-engine') {
                processorClass = cls;
            }
        },
        sampleRate: SAMPLE_RATE,
        currentTime: 0,
    };
    Object.assign(globalThis, scope);
    try {
        await import('../../resources/js/game/engineWorklet.js?processor-sleep');
        assert.ok(processorClass, 'engineWorklet.js registers padok-engine');
        const processor = new processorClass({ processorOptions: { engine: 'v6-hybrid', seed: 9, lite: true } });
        const parameters = { rpm: [9000], load: [1], exhaust: [1], intake: [0], mech: [0], limiter: [0], width: [0.15], mguk: [0] };
        // The model's own output of each block, before the processor's fade.
        const model = processor.model;
        const renderModel = model.process.bind(model);
        let raw = null;
        model.process = (left, right, frames, time) => {
            renderModel(left, right, frames, time);
            raw = [Float32Array.from(left), Float32Array.from(right)];
        };
        let block = 0;
        const step = () => {
            globalThis.currentTime = (block++ * BLOCK) / SAMPLE_RATE;
            const out = [new Float32Array(BLOCK).fill(0.25), new Float32Array(BLOCK).fill(0.25)];
            raw = null;
            const active = processor.process([], [out], parameters);
            return { active, out, raw };
        };
        const loads = () => posted.filter((data) => data.type === 'load').length;

        for (let i = 0; i < 400; i++) {
            const awake = step();
            assert.equal(awake.active, true);
            assertSameSamples(awake.out[0], awake.raw[0], 'Never asleep: the output is the model output as it is');
        }
        assert.equal(loads(), 1, 'Awake, the load report comes once per second of audio');

        processor.port.onmessage({ data: { type: 'pops', times: [globalThis.currentTime + 5], strength: 1 } });
        processor.port.onmessage({ data: { type: 'sleep' } });
        const renderedBefore = model.sampleIndex;
        for (let i = 0; i < 800; i++) {
            const asleep = step();
            assert.equal(asleep.active, true, 'Asleep, the processor stays active');
            assert.equal(asleep.raw, null, 'Asleep, the model does not run');
            assert.ok(asleep.out.every((channel) => channel.every((sample) => sample === 0)), 'Asleep, it writes silence over the buffer');
        }
        assert.equal(model.sampleIndex, renderedBefore, 'Asleep, the model renders nothing');
        assert.equal(loads(), 1, 'Asleep, there is no load report');
        processor.port.onmessage({ data: { type: 'tune', values: { primaryLength: 0.5 } } });
        assert.equal(model.tuning.primaryLength, 0.5, 'Asleep, a tune still reaches the model');
        // 1 ms long, so that it is over before the first block after the wake and leaves the fade below alone.
        processor.port.onmessage({ data: { type: 'cut', at: globalThis.currentTime - 0.05, duration: 0.001 } });
        assert.equal(model.cutFrom, globalThis.currentTime, "Asleep, the model's clock follows the context: a late cut is clamped to now");

        processor.port.onmessage({ data: { type: 'wake' } });
        assert.equal(model.popCount, 0, 'Pops queued before the sleep are dropped at the wake');
        const fadeSamples = Math.round(0.01 * SAMPLE_RATE);
        let previousGain = 0;
        let gainsChecked = 0;
        for (let sample = 0; sample < fadeSamples + BLOCK; ) {
            const woken = step();
            for (let i = 0; i < BLOCK; i++, sample++) {
                const expected = woken.raw[0][i];
                if (sample >= fadeSamples) {
                    assert.equal(woken.out[0][i], expected, `10 ms after the wake the output is the model's again (sample ${sample})`);
                } else if (Math.abs(expected) > 1e-4) {
                    const gain = woken.out[0][i] / expected;
                    assert.ok(Math.abs(gain - (sample + 1) / fadeSamples) < 1e-3 && gain >= previousGain - 1e-6, `The wake fades in from 0 to 1 over 10 ms (sample ${sample}: gain ${gain})`);
                    previousGain = gain;
                    gainsChecked++;
                }
            }
        }
        assert.ok(gainsChecked > fadeSamples / 2, `The fade was measured on most of its samples (${gainsChecked} of ${fadeSamples})`);
        processor.port.onmessage({ data: { type: 'wake' } });
        const again = step();
        assertSameSamples(again.out[0], again.raw[0], "A 'wake' while awake changes nothing (no second fade)");
        for (let i = 0; i < 360; i++) {
            step();
        }
        assert.equal(loads(), 2, 'Awake again, the load report resumes');

        processor.port.onmessage({ data: { type: 'sleep' } });
        processor.port.onmessage({ data: { type: 'stop' } });
        assert.equal(step().active, false, "'stop' still ends a sleeping processor: process() returns false");
        assert.deepEqual(posted.at(-1), { type: 'stopped' }, "and confirms with 'stopped'");
    } finally {
        for (const key of Object.keys(scope)) {
            delete globalThis[key];
        }
    }
    console.log('W4.16 worklet: late cut/blip clamped to the model clock, sleep (silence, no model, no load report) and wake (10 ms fade): OK');
}

// ── Teardown (plan L6): a quit must not leave a closed AudioContext behind ─
// Chrome keeps an AudioWorkletNode, and through it its context, alive while
// the processor is active; only process() returning false ends that, and it
// only runs while the worklet's output still reaches the destination. So:
// 'stop' → the processor answers 'stopped' and returns false → only then the
// node is disconnected, its port closed and the context closed. Measured in
// headless Chrome over 4 quit/restart cycles on Monza: 1 retained closed
// AudioContext per quit before, 0 after.
{
    // The processor side, in a fake AudioWorkletGlobalScope.
    const posted = [];
    let processorClass = null;
    const scope = {
        AudioWorkletProcessor: class {
            constructor() {
                this.port = {
                    onmessage: null,
                    closed: false,
                    postMessage: (data) => posted.push(data),
                    close() {
                        this.closed = true;
                    },
                };
            }
        },
        registerProcessor: (name, cls) => {
            if (name === 'padok-engine') {
                processorClass = cls;
            }
        },
        sampleRate: SAMPLE_RATE,
        currentTime: 0,
    };
    Object.assign(globalThis, scope);
    await import('../../resources/js/game/engineWorklet.js?processor-scope');
    assert.ok(processorClass, 'engineWorklet.js registers padok-engine inside an AudioWorkletGlobalScope');
    const processor = new processorClass({ processorOptions: { engine: 'v6-hybrid' } });
    const outputs = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
    const parameters = { rpm: [5000], load: [0.5], exhaust: [1], intake: [0.3], mech: [0.2], limiter: [0], width: [0.3], mguk: [0] };
    assert.equal(processor.process([], outputs, parameters), true, 'A running processor stays active');
    processor.port.onmessage({ data: { type: 'stop' } });
    assert.equal(posted.length, 0, "'stop' is answered from process(), not from the message handler");
    assert.equal(processor.process([], outputs, parameters), false, "After 'stop' process() returns false (the processor turns inactive)");
    assert.deepEqual(posted, [{ type: 'stopped' }], "The processor confirms with 'stopped'");
    assert.equal(processor.port.closed, true, 'The processor closes its port');
    assert.equal(processor.port.onmessage, null);
    for (const key of Object.keys(scope)) {
        delete globalThis[key];
    }
}
{
    // The main-thread side: sound.js against a recording fake of Web Audio.
    const log = [];
    const PARAM_METHODS = ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'setTargetAtTime', 'cancelScheduledValues', 'cancelAndHoldAtTime'];
    // A param knows its node (W4.16's rendered set follows an edge into a
    // param to its node) and counts its automation calls (the last one kept).
    const member = (owner) => {
        const f = () => undefined;
        f.value = 0;
        f.owner = owner;
        f.count = 0;
        f.last = null;
        for (const method of PARAM_METHODS) {
            f[method] = (...args) => {
                f.count++;
                f.last = [method, ...args];
                return f;
            };
        }
        return f;
    };
    // The spec's edges (W4.16 counts them): a repeated connect() is ignored,
    // disconnect() drops every outgoing connection and disconnect(target) one
    // (or throws); a source starts once (a second start() throws).
    const fakeNode = (context, kind) => {
        const node = new Proxy(
            {
                kind,
                context,
                outputs: [],
                started: false,
                stopped: false,
                connect(target) {
                    if (!this.outputs.includes(target)) {
                        this.outputs.push(target);
                    }
                    if (target === context.destination) {
                        context.master = this;
                    }
                    return target;
                },
                disconnect(target) {
                    log.push(this === context.master ? 'master.disconnect' : `${kind}.disconnect`);
                    if (target === undefined) {
                        this.outputs.length = 0;
                        return;
                    }
                    const at = this.outputs.indexOf(target);
                    if (at < 0) {
                        throw new Error('InvalidAccessError: not connected to that destination');
                    }
                    this.outputs.splice(at, 1);
                },
                start() {
                    if (this.started) {
                        throw new Error('InvalidStateError: start() was called before');
                    }
                    this.started = true;
                },
                stop() {
                    this.stopped = true;
                },
            },
            {
                get(target, key, receiver) {
                    if (typeof key === 'symbol' || key in target) {
                        return Reflect.get(target, key, receiver);
                    }
                    target[key] = member(node);
                    return target[key];
                },
            }
        );
        return node;
    };
    let moduleLoaded = null;
    const workletNodes = [];
    class FakeContext {
        /** How many contexts were constructed (the stub's gesture rule, W2.3). */
        static created = 0;

        constructor() {
            FakeContext.created++;
            this.state = 'running';
            this.currentTime = 1;
            this.sampleRate = 8000;
            this.destination = { kind: 'destination' };
            this.master = null;
            this.nodes = [];
            this.audioWorklet = {
                addModule: () =>
                    new Promise((resolve) => {
                        moduleLoaded = resolve;
                    }),
            };
            for (const name of ['Gain', 'BiquadFilter', 'Oscillator', 'ConstantSource', 'BufferSource', 'DynamicsCompressor', 'WaveShaper', 'StereoPanner', 'Delay', 'Convolver']) {
                this[`create${name}`] = () => {
                    const node = fakeNode(this, name);
                    this.nodes.push(node);
                    return node;
                };
            }
        }
        createBuffer(channels, length) {
            const data = Array.from({ length: channels }, () => new Float32Array(length));
            return { length, getChannelData: (channel) => data[channel] };
        }
        createPeriodicWave() {
            return {};
        }
        // W4.8 clip tap: one audio track per destination node (MDN).
        createMediaStreamDestination() {
            const node = fakeNode(this, 'MediaStreamDestination');
            const track = { kind: 'audio', readyState: 'live' };
            node.stream = { getAudioTracks: () => [track] };
            this.nodes.push(node);
            return node;
        }
        resume() {
            log.push('ctx.resume');
            this.state = 'running';
            return Promise.resolve();
        }
        suspend() {
            this.state = 'suspended';
            return Promise.resolve();
        }
        close() {
            log.push('ctx.close');
            this.state = 'closed';
            return Promise.resolve();
        }
    }
    class FakeWorkletNode {
        constructor(context) {
            const node = fakeNode(context, 'worklet');
            node.parameters = new Map(['rpm', 'load', 'exhaust', 'intake', 'mech', 'limiter', 'width', 'mguk'].map((name) => [name, member(node)]));
            node.port = {
                onmessage: null,
                postMessage: (data) => log.push(`post:${data?.type}`),
                close: () => log.push('port.close'),
            };
            workletNodes.push(node);
            return node;
        }
    }
    const saved = {
        window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
        AudioWorkletNode: Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode'),
        localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
        navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    };
    const define = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    define('window', { AudioContext: FakeContext });
    define('AudioWorkletNode', FakeWorkletNode);
    // Node's own localStorage warns without --localstorage-file. The mute and
    // volume preferences get a store of their own; `blocked` makes it throw
    // like Safari's private mode.
    const storage = {
        items: new Map(),
        blocked: false,
        getItem(key) {
            if (this.blocked) {
                throw new Error('SecurityError: storage is blocked');
            }
            return this.items.has(key) ? this.items.get(key) : null;
        },
        setItem(key, value) {
            if (this.blocked) {
                throw new Error('QuotaExceededError: storage is blocked');
            }
            this.items.set(key, String(value));
        },
    };
    define('localStorage', storage);
    // iOS Safari's Audio Session API (16.4+): the type both sides set.
    const audioSession = { type: 'auto' };
    define('navigator', { audioSession });
    const { createEngineSound, createEngineLab } = await import('../../resources/js/game/sound.js');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // 1. Normal quit: the context closes only after the processor confirmed.
    const sound = createEngineSound({ workletUrl: 'engineWorklet.js', shiftRpm: SHIFT_RPM });
    sound.start();
    moduleLoaded();
    await settle();
    assert.equal(workletNodes.length, 1, 'The engine worklet is built once its module loaded');
    const [node] = workletNodes;
    log.length = 0;
    const disposed = sound.dispose();
    assert.ok(disposed instanceof Promise, 'dispose() returns a promise that settles when the context is closed');
    assert.deepEqual(log, ['post:stop'], `Nothing is disconnected or closed before the processor answers (${log})`);
    node.port.onmessage({ data: { type: 'stopped' } });
    await disposed;
    assert.deepEqual(log, ['post:stop', 'port.close', 'worklet.disconnect', 'master.disconnect', 'ctx.close'], `Teardown order (${log})`);
    assert.equal(sound.tearOff(), false, 'No one-shot plays after dispose');

    // 2. A module that finishes loading after the quit builds no node.
    const late = createEngineSound({ workletUrl: 'engineWorklet.js', shiftRpm: SHIFT_RPM });
    late.start();
    log.length = 0;
    await late.dispose();
    moduleLoaded();
    await settle();
    assert.equal(workletNodes.length, 1, 'A late addModule() after dispose must not build a worklet node');
    assert.deepEqual(log, ['master.disconnect', 'ctx.close'], `Without a worklet the context closes at once (${log})`);

    // 3. Quit from the pause menu (suspended context): resume so process() can
    //    answer; a processor that never answers is released by the timeout.
    log.length = 0;
    const paused = createEngineSound({ workletUrl: 'engineWorklet.js', shiftRpm: SHIFT_RPM });
    paused.start();
    moduleLoaded();
    await settle();
    assert.equal(workletNodes.length, 2);
    // stop() fades out and suspends the context 300 ms later (pause menu).
    paused.stop();
    await new Promise((resolve) => setTimeout(resolve, 350));
    log.length = 0;
    const began = Date.now();
    await paused.dispose();
    assert.ok(log.includes('ctx.resume'), `A suspended context is resumed so the processor can answer (${log})`);
    assert.ok(Date.now() - began >= 500, 'Without an answer the timeout releases the node');
    assert.deepEqual(log.slice(-3), ['worklet.disconnect', 'master.disconnect', 'ctx.close'], `Timeout path order (${log})`);

    // 4. The tear-off one-shot: onboard only, never in the TV picture.
    const peel = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM });
    peel.start();
    assert.equal(peel.tearOff(), false, 'Not before a frame said the view is onboard');
    peel.update(8000, 1, { speed: 60, cameraMode: 'onboard' });
    assert.equal(peel.tearOff(), true, 'Onboard: the peel plays');
    peel.update(8000, 1, { speed: 60, cameraMode: 'chase' });
    assert.equal(peel.tearOff(), false, 'Chase view: silent');
    assert.equal(peel.tearOff(true), true, 'Game can say onboard (the launch frames pass no camera mode)');
    assert.equal(peel.tearOff(false), false);
    peel.update(8000, 1, { speed: 60, cameraMode: 'onboard' });
    peel.setBroadcast(true);
    assert.equal(peel.tearOff(), false, 'TV picture: silent');
    await peel.dispose();
    console.log('Teardown: worklet stop handshake, context close order, late module, suspended quit, tear-off gating: OK');

    // ── W2.3: the lazy chunk's contract ────────────────────────────────────
    // 5. shiftRpm scales the rev ratio: the oscillator voice's lowpass opens
    //    with revRatio = rpm / shiftRpm (500 + 3800·ratio + 1600·throttle).
    //    Game passes drivetrain.js SHIFT_RPM; without it sound.js's own copy
    //    applies, which must be the same number.
    const soundSource = readFileSync(join(ROOT, 'resources/js/game/sound.js'), 'utf8');
    assert.equal(Number(soundSource.match(/^const DEFAULT_SHIFT_RPM = (\d+);$/m)?.[1]), SHIFT_RPM, "sound.js's DEFAULT_SHIFT_RPM is drivetrain.js SHIFT_RPM");
    for (const shiftRpm of [0, -1, Number.NaN, '12200']) {
        assert.throws(() => createEngineSound({ workletUrl: null, shiftRpm }), TypeError, `shiftRpm ${shiftRpm} is refused`);
    }
    const engineFilterCutoff = (shiftRpm) => {
        const context = new FakeContext();
        const probe = createEngineSound({ workletUrl: null, shiftRpm, context });
        probe.start();
        probe.update(6100, 0.5, { speed: 30 });
        const filter = context.nodes.find((node) => node.kind === 'BiquadFilter' && node.type === 'lowpass' && node.frequency.value === 800);
        void probe.dispose();
        return filter.frequency._target;
    };
    assert.equal(engineFilterCutoff(12200), 500 + 0.5 * 3800 + 0.5 * 1600, 'revRatio = 6100 / 12200');
    assert.equal(engineFilterCutoff(6100), 500 + 1 * 3800 + 0.5 * 1600, 'revRatio = 6100 / 6100');
    assert.equal(engineFilterCutoff(undefined), engineFilterCutoff(SHIFT_RPM), 'No shiftRpm: the default is SHIFT_RPM');

    // 6. The game's object has no lab controls; the lab's has them on top.
    const LAB_CONTROLS = ['engineInfo', 'setEngineModel', 'setHarvestLoad', 'tuneEngine'];
    const gameSound = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM });
    const gameKeys = Object.keys(gameSound).sort();
    for (const key of LAB_CONTROLS) {
        assert.ok(!gameKeys.includes(key), `The game's sound has no ${key} (lab only)`);
    }
    assert.equal(typeof gameSound.cheer, 'function', 'cheer() stays: W4.15 wires it');
    const lab = createEngineLab({ workletUrl: 'engineWorklet.js', shiftRpm: SHIFT_RPM });
    assert.deepEqual(Object.keys(lab).sort(), [...gameKeys, ...LAB_CONTROLS].sort(), 'The lab adds exactly its four controls');
    lab.start();
    assert.deepEqual(lab.engineInfo(), { active: false, failed: false, load: 0, rival: false }, 'Before the module loads the oscillator voice plays');
    moduleLoaded();
    await settle();
    assert.equal(lab.engineInfo().active, true, 'The lab sees the model play');
    log.length = 0;
    lab.tuneEngine({ primaryLength: 0.5 });
    assert.deepEqual(log, ['post:tune'], 'tuneEngine posts the values to the model');
    lab.setEngineModel(false);
    assert.equal(lab.engineInfo().active, false, 'setEngineModel(false): the oscillator voice, the model stays loaded');
    lab.setEngineModel(true);
    assert.equal(lab.engineInfo().active, true);
    lab.setHarvestLoad(0.2);
    const labNode = workletNodes.at(-1);
    const labDisposed = lab.dispose();
    labNode.port.onmessage({ data: { type: 'stopped' } });
    await labDisposed;

    // 7. A context handed over (Game's stub made it inside the gesture): the
    //    first start() builds on it, no second context, and dispose() closes
    //    it, built or not.
    const handed = new FakeContext();
    const madeBefore = FakeContext.created;
    const adopted = createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM, context: handed });
    log.length = 0;
    adopted.start();
    assert.equal(FakeContext.created, madeBefore, 'start() adopts the handed context instead of creating one');
    assert.ok(handed.master, 'The graph is built on the handed context');
    assert.ok(log.includes('ctx.resume'), 'and start() resumes it');
    await adopted.dispose();
    assert.equal(handed.state, 'closed', 'dispose() closes the adopted context');
    const unbuilt = new FakeContext();
    await createEngineSound({ workletUrl: null, shiftRpm: SHIFT_RPM, context: unbuilt }).dispose();
    assert.equal(unbuilt.state, 'closed', 'A handed context that nothing was built on closes too');
    console.log('W2.3 sound.js: shiftRpm, lab-only controls, the handed-over context: OK');

    // 8. Game.js's createSoundStub (W2.3), once Game.js loads sound.js lazily.
    const gameFile = process.env.ENGINE_SOUND_GAME_JS ?? join(ROOT, 'resources/js/game/Game.js');
    const game = readFileSync(gameFile, 'utf8');
    if (!game.includes("import('./sound.js')")) {
        console.log(`SKIP the stub contract: ${gameFile} still imports sound.js statically (W2.3 INT wiring pending)`);
    } else {
        await checkSoundStub(game, { FakeContext, storage, audioSession, log, createEngineSound });
        console.log('W2.3 createSoundStub: same surface and return shapes, storage keys, iOS session rule, gesture context, hand-over, failure: OK');
    }

    // ── W4.15–W4.17: a graph that tells the player something, costs less ──
    // and never runs a muted context, and a quiet result screen.
    await checkSoundGraph({ FakeContext, workletNodes, storage, log, createEngineSound, loaded: () => moduleLoaded(), settle });

    for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) {
            Object.defineProperty(globalThis, key, descriptor);
        } else {
            delete globalThis[key];
        }
    }
}

// ── W2.3: the build ships the worklet minified (worklet-minify.mjs) ─────
// What the browser loads is the build's output, while Node, the lab and the
// WAV renders run the source: the minified module must render the same
// samples, register the same processor and keep the asset contract the
// lobby warm-up and GameLobbyAssetsTest rely on.
{
    const workletFile = join(ROOT, 'resources/js/game/engineWorklet.js');
    const source = readFileSync(workletFile, 'utf8');
    // The production target, as vite.config.js spells it (GamePageTest pins that line).
    const config = readFileSync(join(ROOT, 'vite.config.js'), 'utf8');
    const targetList = config.match(/const CLIENT_BUILD_TARGET = \[([^\]]*)\];/)?.[1];
    assert.ok(targetList, 'vite.config.js declares CLIENT_BUILD_TARGET');
    const target = [...targetList.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const minified = await minifyWorklet(source, workletFile, target);
    const sourceBytes = Buffer.byteLength(source);
    const minifiedBytes = Buffer.byteLength(minified);
    assert.ok(minifiedBytes < sourceBytes * 0.5, `The worklet ships at under half its source (${minifiedBytes} of ${sourceBytes} B)`);
    assert.ok(!minified.includes('/**') && !/[Ѐ-ӿ]/.test(minified), 'No comments ship (the Bulgarian docs stay in the source)');

    const scratch = mkdtempSync(join(tmpdir(), 'padok-worklet-'));
    try {
        const minifiedFile = join(scratch, 'engineWorklet.min.mjs');
        writeFileSync(minifiedFile, minified);
        const shipped = await import(pathToFileURL(minifiedFile).href);
        assert.deepEqual(Object.keys(shipped).sort(), Object.keys(workletSource).sort(), 'The same exports');
        assert.deepEqual(shipped.ENGINE_PRESETS, ENGINE_PRESETS, 'The same presets');

        // The model, sample for sample: sweeps, throttle cuts, the limiter,
        // MGU-K, shift cuts and blips, pops and a live tune; the rival's lite
        // model too.
        for (const engine of Object.keys(ENGINE_PRESETS)) {
            const top = engine === 'v10' ? 18000 : 12000;
            for (const lite of [false, true]) {
                const scenario = {
                    engine,
                    lite,
                    seed: 0x51f15eed,
                    rpm: (t) => 5000 + (top - 4000) * Math.abs(Math.sin(t * 1.3)),
                    load: (t) => (Math.sin(t * 5) > 0 ? 1 : 0.2),
                    mguk: -0.6,
                    seconds: 1.5,
                    limiter: true,
                    intake: 0.7,
                    mech: 0.6,
                    before: (model) => {
                        model.message({ type: 'cut', at: 0.2, duration: 0.035 });
                        model.message({ type: 'blip', at: 0.6, duration: 0.09 });
                        model.message({ type: 'pops', times: [0.9, 0.95, 1.02], strength: 1 });
                        model.message({ type: 'tune', values: { primaryLength: ENGINE_PRESETS[engine].primaryLength * 1.1 } });
                    },
                };
                const expected = render(scenario);
                assert.ok(rmsDb(expected.left) > -60, `${engine}${lite ? ' lite' : ''}: the scenario is not silence`);
                const actual = render({ ...scenario, Model: shipped.EngineModel });
                const name = `${engine}${lite ? ' lite' : ''}`;
                assertSameSamples(actual.left, expected.left, `${name}: the minified model renders the same left channel`);
                assertSameSamples(actual.right, expected.right, `${name}: and the same right channel`);
                assertSameSamples(actual.boost, expected.boost, `${name}: and the same turbo boost`, (block) => `block ${block}, ${((block * BLOCK) / SAMPLE_RATE).toFixed(4)} s`);
            }
        }

        // The AudioWorkletGlobalScope side: the same processor, parameters,
        // output and stop handshake.
        const registered = [];
        const scope = {
            AudioWorkletProcessor: class {
                constructor() {
                    this.posted = [];
                    this.port = {
                        onmessage: null,
                        postMessage: (data) => this.posted.push(data),
                        close() {},
                    };
                }
            },
            registerProcessor: (name, processor) => registered.push({ name, processor }),
            sampleRate: SAMPLE_RATE,
            currentTime: 0,
        };
        Object.assign(globalThis, scope);
        try {
            await import('../../resources/js/game/engineWorklet.js?minify-equivalence');
            await import(`${pathToFileURL(minifiedFile).href}?processor-scope`);
            assert.deepEqual(registered.map((entry) => entry.name), ['padok-engine', 'padok-engine'], 'Both register padok-engine');
            const [fromSource, fromBuild] = registered.map((entry) => entry.processor);
            assert.deepEqual(fromBuild.parameterDescriptors, fromSource.parameterDescriptors, 'The same AudioParams');
            const run = (Processor) => {
                const processor = new Processor({ processorOptions: { engine: 'v6-hybrid', seed: 7 } });
                const out = [];
                for (let block = 0; block < 300; block++) {
                    globalThis.currentTime = (block * BLOCK) / SAMPLE_RATE;
                    if (block === 40) {
                        processor.port.onmessage({ data: { type: 'cut', at: globalThis.currentTime, duration: 0.035 } });
                    }
                    if (block === 120) {
                        processor.port.onmessage({ data: { type: 'pops', times: [globalThis.currentTime + 0.01], strength: 1 } });
                    }
                    const outputs = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
                    const parameters = { rpm: [6000 + block * 20], load: [block % 50 < 30 ? 1 : 0], exhaust: [1], intake: [0.3], mech: [0.2], limiter: [0], width: [0.3], mguk: [block > 150 ? -1 : 0] };
                    assert.equal(processor.process([], outputs, parameters), true);
                    out.push(...outputs[0][0], ...outputs[0][1]);
                }
                processor.port.onmessage({ data: { type: 'stop' } });
                const stopped = processor.process([], [[new Float32Array(BLOCK), new Float32Array(BLOCK)]], { rpm: [0], load: [0], exhaust: [1], intake: [0.3], mech: [0.2], limiter: [0], width: [0.3], mguk: [0] });
                return { out: Float32Array.from(out), stopped, last: processor.posted.at(-1) };
            };
            const a = run(fromSource);
            assert.ok(rmsDb(a.out) > -60, 'The processor scenario is not silence');
            const b = run(fromBuild);
            // run() lays each block out as its 128 left samples, then its 128 right ones.
            const inBlock = (index) => `block ${Math.floor(index / (2 * BLOCK))}, ${index % (2 * BLOCK) < BLOCK ? 'left' : 'right'} sample ${index % BLOCK}`;
            assertSameSamples(b.out, a.out, 'The minified processor (v6-hybrid) renders the same samples', inBlock);
            assert.equal(b.stopped, false, "After 'stop' process() returns false");
            assert.deepEqual(b.last, { type: 'stopped' }, "and confirms with 'stopped'");
        } finally {
            for (const key of Object.keys(scope)) {
                delete globalThis[key];
            }
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    console.log(`Minified worklet: ${sourceBytes} → ${minifiedBytes} B, same exports, samples and processor: OK`);

    // The plugin in a Vite build of a fixture shaped like the game: the asset
    // is the minified module under the name of its own bytes, the importing
    // chunk holds its URL as a string, and the manifest names it under its
    // source path (GameLobbyAssets::WORKLET_ENTRY) and as the chunk's asset.
    const { build } = await import('vite');
    const fixture = mkdtempSync(join(tmpdir(), 'padok-worklet-build-'));
    try {
        const gameDir = join(fixture, 'resources', 'js', 'game');
        mkdirSync(gameDir, { recursive: true });
        copyFileSync(workletFile, join(gameDir, 'engineWorklet.js'));
        writeFileSync(join(gameDir, 'Game.js'), "import engineWorkletUrl from './engineWorklet.js?url';\n\nglobalThis.padokWorkletUrl = engineWorkletUrl;\n");
        const buildFixture = async () => {
            const result = await build({
                root: fixture,
                configFile: false,
                logLevel: 'silent',
                base: '/build/',
                publicDir: false,
                cacheDir: join(fixture, '.vite-cache'),
                plugins: [workletMinify()],
                build: { write: false, manifest: true, target, rollupOptions: { input: join(gameDir, 'Game.js') } },
            });
            const output = (Array.isArray(result) ? result[0] : result).output;
            const asset = output.find((file) => file.type === 'asset' && (file.originalFileNames ?? []).includes('resources/js/game/engineWorklet.js'));
            const chunk = output.find((file) => file.type === 'chunk' && file.isEntry);
            const manifest = JSON.parse(String(output.find((file) => file.fileName === '.vite/manifest.json')?.source ?? '{}'));
            return { asset, chunk, manifest };
        };
        const built = await buildFixture();
        assert.ok(built.asset, 'The worklet is an asset of the build');
        assert.match(built.asset.fileName, /^assets\/engineWorklet-[\w-]+\.js$/);
        assert.equal(String(built.asset.source), minified, 'The asset is the minified module');
        assert.ok(built.chunk.code.includes(`"/build/${built.asset.fileName}"`), 'The importing chunk holds the URL as a string');
        assert.equal(built.manifest['resources/js/game/engineWorklet.js']?.file, built.asset.fileName, 'The manifest names it under its source path');
        assert.deepEqual(built.manifest['resources/js/game/Game.js']?.assets, [built.asset.fileName], 'and as an asset of the chunk that imports it');
        // A comment-only edit ships the same bytes, so the same name: the hash is of what ships.
        writeFileSync(join(gameDir, 'engineWorklet.js'), `// A comment the build drops.\n${source}`);
        const rebuilt = await buildFixture();
        assert.equal(rebuilt.asset.fileName, built.asset.fileName, 'The file name hashes the minified bytes');
    } finally {
        rmSync(fixture, { recursive: true, force: true });
    }
    console.log('worklet-minify: the manifest key, the URL string in the chunk and the content hash: OK');
}

console.log('СЕЛФТЕСТ ОК: физическият модел на двигателя (V6 хибрид 2026 и V10)');
