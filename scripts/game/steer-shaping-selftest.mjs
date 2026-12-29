/**
 * The steering assist for digital steering (steerShaping.js, W3b A5.1):
 *
 * - the ladder: isLadderSteerByte is true for exactly the 17 trace bytes
 *   128 ± round(k·127/8), k = 0 … 8 (today's keys 1 / 128 / 255 among them),
 *   and every shaped output, through the sim's own quantiser (quantizeInput,
 *   pushTraceInput), lands on one of them, on both sides alike;
 * - the ceiling is grip-matched in the car model itself: on a constant-speed
 *   skidpad of physics.js, frontPeakSteer equals the steer of the most
 *   steady lateral acceleration (within 1 %) at 100–300 km/h, and a key held
 *   at the shaped ceiling keeps the front at or just under its peak slip
 *   where full lock drives it past (the over-saturation the assist removes);
 * - the ramp: a press starts at 0.4 of the ceiling and reaches the ceiling
 *   after 0.25 s held, at 120, 60, 30 and 16 Hz and jittered calls, never
 *   above it; release, a side flip and reset() start over; junk input;
 * - no ramp into the slide: a press toward the car's sideways motion past
 *   0.02 rad of body slip (speed floored at 3 m/s) gets the ceiling at once,
 *   one against it or under the deadband ramps, not latched; the direction
 *   is physics.js's own counter-steer (a positive vLateral is countered by a
 *   positive steer), and Game.js, which negates the steer, negates the
 *   sideways speed with it (the buttons only: a key press gets none);
 * - PEAK_STEER_TABLE (what shape() reads) is frontPeakSteer rounded to 3
 *   decimals, and interpolated it stays within 0.011 of the model;
 * - the server's ladder is the client's: sim.js steerClassOf (SIM, from R0
 *   on; skipped while sim.js has none) calls exactly isLadderSteerByte's
 *   bytes digital;
 * - plain arithmetic (no transcendental Math call), so the same bits in every
 *   engine; shape() allocates nothing on TurboFan (child process, leak
 *   control); Game-only (the page never imports it).
 *
 *   node scripts/game/steer-shaping-selftest.mjs [--print-table]
 *
 * --print-table prints PEAK_STEER_TABLE from the model (after a change to the
 * car model in physics.js) and exits.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAR, FIXED_DT, createCarState, step } from '../../resources/js/game/physics.js';
import * as simModule from '../../resources/js/game/sim.js';
import {
    PEAK_STEER_TABLE, PEAK_STEP, STEER_LADDER, STEER_SHAPING, createSteerShaper, frontPeakSteer, isLadderSteerByte, steerCeiling,
} from '../../resources/js/game/steerShaping.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { HUMAN_PRESETS } from './lib/human-driver.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const KMH = 1 / 3.6;
const { pushTraceInput, quantizeInput } = simModule;
/** PEAK_STEER_TABLE as the model gives it. */
const modelTable = () => Array.from(PEAK_STEER_TABLE, (_, i) => +Math.min(1.5, frontPeakSteer(i * PEAK_STEP)).toFixed(3));

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeShaper(process.argv[3] === 'leak'));
    process.exit(0);
}
if (process.argv[2] === '--print-table') {
    console.log(JSON.stringify(modelTable()));
    process.exit(0);
}

let failures = 0;
function check(name, fn) {
    try {
        fn();
        console.log(`  ok  ${name}`);
    } catch (error) {
        failures++;
        console.error(`  FAIL ${name}\n       ${error.message}`);
    }
}

/** The trace byte the sim records for a steering request. */
const traceByte = (steer) => {
    const bytes = [];
    pushTraceInput(bytes, quantizeInput({ steer, throttle: 0, brake: 0 }, { steer: 0, throttle: 0, brake: 0 }));
    return bytes[0];
};
const LADDER_STEPS = Array.from({ length: STEER_LADDER + 1 }, (_, k) => Math.round((k * 127) / STEER_LADDER));

check('the tuning is frozen as documented (peakShare 1, press 0.4 of the ceiling, 0.25 s ramp, slide past 0.02 rad, 1/8 ladder)', () => {
    assert.equal(STEER_LADDER, 8);
    assert.deepEqual({ ...STEER_SHAPING }, { peakShare: 1, pressStart: 0.4, rampSeconds: 0.25, slideSlip: 0.02 });
    assert.ok(Object.isFrozen(STEER_SHAPING));
});

check('isLadderSteerByte: exactly the 17 bytes 128 ± round(k·127/8), today\'s keys on it, nothing else', () => {
    const ladder = [];
    for (let byte = 0; byte <= 255; byte++) {
        if (isLadderSteerByte(byte)) {
            ladder.push(byte);
        }
    }
    const expected = [...new Set(LADDER_STEPS.flatMap((d) => [128 - d, 128 + d]))].sort((a, b) => a - b);
    assert.deepEqual(ladder, expected);
    assert.equal(ladder.length, 17);
    for (const byte of [1, 128, 255]) {
        assert.ok(isLadderSteerByte(byte), `the unshaped key byte ${byte}`);
        assert.ok(isLadderSteerByte(traceByte(byte === 1 ? -1 : byte === 255 ? 1 : 0)), 'and the sim records it so');
    }
    // k = 4 is the trap: Math.round(−63.5) is −63, so a naive −0.5 records 65.
    assert.ok(isLadderSteerByte(64) && isLadderSteerByte(192));
    assert.equal(traceByte(-0.5), 65, 'the sim rounds −0.5 to 65 (why the shaper writes −64/127)');
    assert.equal(isLadderSteerByte(65), false);
    for (const junk of [-1, 256, 0, 127.5, NaN, null, undefined, '128']) {
        assert.equal(isLadderSteerByte(junk), false, String(junk));
    }
});

check('every shaped output is recorded as a ladder byte, the left exactly mirroring the right', () => {
    const shaper = createSteerShaper();
    let shaped = 0;
    for (const dt of [1 / 120, 1 / 60, 1 / 30, 1 / 16]) {
        for (let kmh = 0; kmh <= 360; kmh += 3) {
            for (const side of [1, -1]) {
                shaper.reset();
                for (let i = 0; i < 20; i++) {
                    const out = shaper.shape(side, kmh * KMH, dt);
                    const byte = traceByte(out);
                    assert.ok(isLadderSteerByte(byte), `${kmh} km/h, ${dt} s, call ${i}: ${out} records byte ${byte}`);
                    assert.equal(Math.sign(out), side);
                    shaped++;
                }
            }
        }
    }
    const left = createSteerShaper();
    const right = createSteerShaper();
    for (let i = 0; i < 400; i++) {
        const kmh = (i * 7) % 340;
        const l = left.shape(-1, kmh * KMH, 1 / 60);
        const r = right.shape(1, kmh * KMH, 1 / 60);
        assert.equal(l, -r);
        assert.equal(traceByte(l), 256 - traceByte(r));
    }
    console.log(`       ${shaped} outputs, all on the ladder`);
});

/** Steady state of physics.js at a held steer and a constant speed (flat dry asphalt, coasting). */
const flatTrack = { xs: [0], zs: [0], ys: [0], tx: [0], tz: [1], count: 1 };
const flatOptions = { onKerb: false, kerbPhase: 0, loadFactor: 1, bankAccel: 0 };
function skidpad(speed, steer) {
    const state = createCarState(flatTrack);
    state.vForward = speed;
    state.steer = steer;
    const held = { steer, throttle: 0, brake: 0 };
    let lateral = 0;
    for (let i = 0; i < 480; i++) {
        state.vForward = speed;
        step(state, held, FIXED_DT, true, 0, null, 1, flatOptions);
        if (i >= 360) {
            lateral += state.yawRate * speed;
        }
    }
    return { lateral: lateral / 120, front: Math.abs(state.out.slipAngF) / CAR.gripPeakSlipFront };
}

check('grip-matched: frontPeakSteer is the skidpad knee (within 1 % of the most cornering) at 100–300 km/h', () => {
    const rows = [];
    for (const kmh of [100, 150, 200, 250, 300]) {
        const speed = kmh * KMH;
        let best = 0;
        const curve = [];
        for (let k = 1; k <= 80; k++) {
            const lateral = skidpad(speed, k / 80).lateral;
            curve.push(lateral);
            best = Math.max(best, lateral);
        }
        const knee = (curve.findIndex((lateral) => lateral >= best * 0.99) + 1) / 80;
        const model = frontPeakSteer(speed);
        rows.push(`${kmh} km/h knee ${knee.toFixed(3)} model ${model.toFixed(3)}`);
        assert.ok(Math.abs(model - knee) <= 0.025, `${kmh} km/h: model ${model.toFixed(3)} vs skidpad knee ${knee.toFixed(3)}`);
    }
    console.log(`       ${rows.join('; ')}`);
});

check('the ceiling: 1 below ~75 km/h, ~0.80 at 100, 0.62–0.70 at 150–250, ~0.78 at 300, continuous, never above 1', () => {
    for (let kmh = 0; kmh <= 74; kmh++) {
        assert.equal(steerCeiling(kmh * KMH), 1, `${kmh} km/h`);
    }
    const near = (kmh, lo, hi) => {
        const c = steerCeiling(kmh * KMH);
        assert.ok(c >= lo && c <= hi, `${kmh} km/h: ${c.toFixed(3)} not in [${lo}, ${hi}]`);
    };
    near(100, 0.78, 0.82);
    near(150, 0.62, 0.68);
    near(200, 0.62, 0.68);
    near(250, 0.66, 0.71);
    near(300, 0.76, 0.81);
    let previous = steerCeiling(0);
    for (let kmh = 1; kmh <= 400; kmh++) {
        const c = steerCeiling(kmh * KMH);
        assert.ok(c > 0 && c <= 1);
        assert.ok(Math.abs(c - previous) < 0.02, `a jump at ${kmh} km/h: ${previous} → ${c}`);
        previous = c;
    }
    // shape() reads PEAK_STEER_TABLE: the model's own numbers, and within 0.011 of the model between them.
    assert.deepEqual([...PEAK_STEER_TABLE], modelTable(), 'PEAK_STEER_TABLE is not the model: re-pin it from --print-table');
    assert.equal(PEAK_STEER_TABLE.length, 21);
    let worst = 0;
    for (let speed = 0; speed <= 100; speed += 0.05) {
        worst = Math.max(worst, Math.abs(steerCeiling(speed) - Math.min(1, frontPeakSteer(speed))));
    }
    assert.ok(worst < 0.011, `the interpolated table is ${worst.toFixed(4)} off the model`);
    assert.equal(steerCeiling(-200 * KMH), steerCeiling(200 * KMH), 'reversing reads the speed');
    assert.equal(steerCeiling(NaN), 1);
    assert.equal(steerCeiling(Infinity), 1);
    // The roadmap's first formula, for the record: 0.9 of the kinematic demand.
    const kinematic = (speed) => Math.min(1, (0.9 * (CAR.baseGrip + CAR.downforceCoef * speed * speed) * CAR.wheelbase * (1 + CAR.steerSpeedFalloff * speed)) / (speed * speed * CAR.maxSteerAngle));
    console.log(`       200 km/h: front peak ${steerCeiling(200 * KMH).toFixed(3)}, the 0.9 kinematic formula ${kinematic(200 * KMH).toFixed(3)}`);
});

check('a key held at the shaped ceiling keeps the front at its peak (0.85–1.02); full lock drives it past', () => {
    const rows = [];
    for (const kmh of [100, 150, 200, 250, 300, 330]) {
        const speed = kmh * KMH;
        const shaper = createSteerShaper();
        let held = 0;
        for (let i = 0; i < 60; i++) {
            held = shaper.shape(1, speed, 1 / 60);
        }
        const shaped = skidpad(speed, held).front;
        const full = skidpad(speed, 1).front;
        rows.push(`${kmh}: ${shaped.toFixed(2)} vs ${full.toFixed(2)}`);
        assert.ok(shaped >= 0.85 && shaped <= 1.02, `${kmh} km/h: the front at ${shaped.toFixed(2)} of its peak slip at ${held.toFixed(3)}`);
        assert.ok(full > shaped + 0.05, `${kmh} km/h: full lock ${full.toFixed(2)} vs shaped ${shaped.toFixed(2)}`);
    }
    console.log(`       front slip / peak, shaped vs full lock: ${rows.join('; ')}`);
});

/** A ladder step k as the shaper writes it. */
const stepOut = (k) => LADDER_STEPS[Math.min(STEER_LADDER, Math.max(1, k))] / 127;
/** The ceiling's step (the nearest) and a press's first step (at or under 0.4 of the ceiling). */
const topOf = (ceiling) => stepOut(Math.round(ceiling * STEER_LADDER));
const startOf = (ceiling) => stepOut(Math.floor(0.4 * ceiling * STEER_LADDER));

check('the press ramp: a step at or under 0.4 of the ceiling at the press, the ceiling step after 0.25 s, monotone, at 120/60/30/16 Hz and jittered', () => {
    for (const kmh of [40, 100, 160, 220, 300, 330]) {
        const speed = kmh * KMH;
        const ceiling = steerCeiling(speed);
        for (const rate of [120, 60, 30, 16, 'jitter']) {
            const shaper = createSteerShaper();
            let t = 0;
            let previous = 0;
            let reachedAt = null;
            let longest = 0;
            for (let i = 0; i < 80; i++) {
                const dt = rate === 'jitter' ? [1 / 60, 1 / 30, 1 / 144, 1 / 24][i % 4] : 1 / rate;
                const out = shaper.shape(1, speed, i === 0 ? 0 : dt);
                if (i > 0) {
                    t += dt;
                    longest = Math.max(longest, dt);
                }
                if (i === 0) {
                    assert.equal(out, startOf(ceiling), `${kmh} km/h ${rate}: the press starts at or under 0.4 of the ceiling`);
                }
                assert.ok(out >= previous, `${kmh} km/h ${rate}: never falls while held at a constant speed`);
                assert.ok(out <= topOf(ceiling), `${kmh} km/h ${rate}: never above the ceiling's step`);
                if (reachedAt === null && out === topOf(ceiling)) {
                    reachedAt = t;
                }
                previous = out;
            }
            assert.equal(previous, topOf(ceiling), `${kmh} km/h ${rate}: a held key settles on the ceiling's step`);
            assert.ok(reachedAt !== null && reachedAt <= STEER_SHAPING.rampSeconds + longest + 1e-9, `${kmh} km/h ${rate}: the ceiling after ${reachedAt} s`);
        }
    }
    // At 120 Hz the last step comes exactly with the end of the ramp (0.25 s), not before.
    const slow = createSteerShaper();
    const outs = [];
    for (let i = 0; i <= 31; i++) {
        outs.push(slow.shape(-1, 50 * KMH, i === 0 ? 0 : 1 / 120));
    }
    assert.equal(outs[0], -startOf(1), 'a press at 50 km/h starts at 3/8');
    const fullAt = outs.indexOf(-1);
    assert.ok(fullAt >= 29 && fullAt <= 31 && outs[15] > -1, `full lock at 50 km/h after ${fullAt}/120 s`);
    // A tap at 300 km/h is the small step whatever the third decimal of the ceiling.
    for (let kmh = 290; kmh <= 310; kmh += 0.5) {
        assert.equal(createSteerShaper().shape(1, kmh * KMH, 0), 32 / 127, `${kmh} km/h: a tap is 2/8`);
    }
});

check('release, a side flip, reset() and junk input', () => {
    const shaper = createSteerShaper();
    for (let i = 0; i < 40; i++) {
        shaper.shape(1, 30 * KMH, 1 / 60);
    }
    assert.equal(shaper.shape(1, 30 * KMH, 1 / 60), 1, 'held at 30 km/h: full lock');
    assert.equal(shaper.shape(0, 30 * KMH, 1 / 60), 0, 'released: straight at once');
    assert.equal(shaper.shape(1, 30 * KMH, 1 / 60), startOf(1), 'a fresh press starts over');
    for (let i = 0; i < 40; i++) {
        shaper.shape(1, 30 * KMH, 1 / 60);
    }
    assert.equal(shaper.shape(-1, 30 * KMH, 1 / 60), -startOf(1), 'a flip to the other side starts over');
    for (let i = 0; i < 40; i++) {
        shaper.shape(-1, 30 * KMH, 1 / 60);
    }
    shaper.reset();
    assert.equal(shaper.shape(-1, 30 * KMH, 1 / 60), -startOf(1), 'reset(): no press in progress');
    // Both keys (0), a weak analog value and junk steer straight.
    for (const raw of [0, 0.3, -0.49, NaN, undefined]) {
        assert.equal(shaper.shape(raw, 30 * KMH, 1 / 60), 0, String(raw));
    }
    // A junk dt, speed or sideways speed never throws or leaves the ladder.
    for (const [speed, dt, lateral] of [[NaN, 1 / 60, 0], [30, NaN, 0], [30, -1, 0], [30, Infinity, 0], [Infinity, 1 / 60, 0], [30, 1 / 60, NaN], [30, 1 / 60, Infinity], [NaN, 1 / 60, 5]]) {
        const out = shaper.shape(1, speed, dt, lateral);
        assert.ok(isLadderSteerByte(traceByte(out)) && out > 0, `${speed}, ${dt}, ${lateral}: ${out}`);
    }
});

check('no ramp into the slide: a press toward the sideways motion past 0.02 rad gets the ceiling at once; against it, or under the deadband, it ramps; not latched', () => {
    for (const kmh of [40, 100, 160, 220, 300]) {
        const speed = kmh * KMH;
        const ceiling = steerCeiling(speed);
        const slide = 0.05 * speed;
        // Both sides alike: the request's sign and the sideways speed's sign agree.
        assert.equal(createSteerShaper().shape(1, speed, 0, slide), topOf(ceiling), `${kmh} km/h: into the slide, right`);
        assert.equal(createSteerShaper().shape(-1, speed, 0, -slide), -topOf(ceiling), `${kmh} km/h: into the slide, left`);
        assert.equal(createSteerShaper().shape(1, speed, 0, -slide), startOf(ceiling), `${kmh} km/h: against the slide it ramps`);
        assert.equal(createSteerShaper().shape(-1, speed, 0, slide), -startOf(ceiling), `${kmh} km/h: against the slide it ramps (left)`);
        // The deadband: strictly past 0.02 rad of body slip.
        assert.equal(createSteerShaper().shape(1, speed, 0, 0.02 * speed), startOf(ceiling), `${kmh} km/h: at the deadband it ramps`);
        assert.equal(createSteerShaper().shape(1, speed, 0, 0.0201 * speed), topOf(ceiling), `${kmh} km/h: just past it, the ceiling`);
        // Reversing reads the speed's size, like the ceiling.
        assert.equal(createSteerShaper().shape(1, -speed, 0, slide), topOf(ceiling), `${kmh} km/h reversing`);
    }
    // The speed is floored at 3 m/s, as physics.js measures body slip.
    assert.equal(createSteerShaper().shape(1, 1, 0, 0.06), startOf(1), 'at 1 m/s the deadband is 0.02 × 3 m/s');
    assert.equal(createSteerShaper().shape(1, 1, 0, 0.061), topOf(1));
    // Not latched: the slide caught, the press carries on along its ramp.
    const speed = 160 * KMH;
    const ceiling = steerCeiling(speed);
    const shaper = createSteerShaper();
    assert.equal(shaper.shape(1, speed, 0, 0.05 * speed), topOf(ceiling));
    const caught = shaper.shape(1, speed, 1 / 60, 0);
    assert.equal(caught, startOf(ceiling), 'the slide caught after 1/60 s: back on the ramp, which has barely begun');
    assert.ok(caught < topOf(ceiling));
    let out = caught;
    for (let i = 0; i < 20; i++) {
        out = shaper.shape(1, speed, 1 / 60, 0);
    }
    assert.equal(out, topOf(ceiling), 'and reaches the ceiling with the ramp');
    // Omitted = no slide: the shaper of the first delivery, call for call.
    const plain = createSteerShaper();
    const zero = createSteerShaper();
    for (let i = 0; i < 300; i++) {
        const raw = (i >> 4) % 3 === 0 ? 0 : (i >> 6) % 2 === 0 ? 1 : -1;
        assert.equal(plain.shape(raw, (i % 90) * 1.01, 1 / 60), zero.shape(raw, (i % 90) * 1.01, 1 / 60, 0));
    }
    // A slide rule can be switched off for A/B benches (input-proxy --slip=off).
    assert.equal(createSteerShaper({ slideSlip: Infinity }).shape(1, speed, 0, 0.5 * speed), startOf(ceiling));
});

check('the slide\'s sign is physics.js\'s counter-steer; Game.js negates the sideways speed together with the steer, and gives a key press none', () => {
    // physics.js's own assist (counterSteerGain, below counterSteerFadeStart): a
    // car sliding with vLateral > 0 gets a positive wheel angle with no steer.
    const state = createCarState(flatTrack);
    state.vForward = 30;
    state.vLateral = 3;
    step(state, { steer: 0, throttle: 0, brake: 0 }, FIXED_DT, true, 0, null, 1, flatOptions);
    assert.ok(state.out.steerAngle > 0, `the assist's wheel angle for a positive slide: ${state.out.steerAngle}`);
    // So in the sim's frame (scripts/game/lib/human-driver.mjs) the same sign
    // is "into the slide" for the shaper.
    assert.equal(createSteerShaper().shape(1, 30, 0, 3), topOf(steerCeiling(30)));
    // The benches model the same split: the touch presets carry the slide rule, the keys do not.
    for (const name of ['kbd', 'kbd+lag', 'raceKbd']) {
        assert.equal(HUMAN_PRESETS[name].slideRule, false, `${name}: the keys' assist has no slide rule`);
    }
    for (const name of ['phoneMan', 'phone', 'phone+lag', 'racePhone']) {
        assert.equal(HUMAN_PRESETS[name].slideRule, undefined, `${name}: the buttons' assist keeps it`);
    }
    // Game.js: input.steer = -(shaped merged), so merged's frame is the sim's
    // negated and the sideways speed must be negated with it. A key press gets
    // none (`steer` is the keys): the slide rule cost the keyboard more than it
    // gave on the W3b benches, a late one above all (INPUT r1).
    const gameFile = join(root, 'resources/js/game/Game.js');
    const game = existsSync(gameFile) ? readFileSync(gameFile, 'utf8') : '';
    const calls = [...game.matchAll(/steerShaper\.shape\(([^)]*)\)/g)].map((match) => match[1].split(',').map((arg) => arg.trim()));
    if (calls.length === 0) {
        console.log('       Game.js does not call the shaper yet (before INT-b): its sign is checked once it does');
        return;
    }
    assert.match(game, /this\.input\.steer = -\(this\.steerAssist \? this\.steerShaper\.shape\(/, 'Game.js negates the shaped steer');
    for (const args of calls) {
        assert.equal(args.length, 4, `the shaper call passes the sideways speed: shape(${args.join(', ')})`);
        assert.equal(args[3], 'steer !== 0 ? 0 : -this.sim.state.vLateral', `the buttons' sideways speed is negated with the steer, the keys' is 0: shape(${args.join(', ')})`);
    }
    console.log(`       Game.js: shape(${calls[0].join(', ')})`);
});

check('plain arithmetic: no transcendental Math call, imports only physics.js; Game-only (the page never imports it)', () => {
    const source = readFileSync(join(root, 'resources/js/game/steerShaping.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /Math\.(sin|cos|tan|asin|acos|atan|atan2|exp|expm1|log|log2|log10|log1p|pow|cbrt|hypot|sinh|cosh|tanh)\b|\*\*/);
    assert.doesNotMatch(code, /\b(window|document|navigator|localStorage)\b|from 'three'/);
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    assert.deepEqual(imports, ['./physics.js']);
    for (const file of pageSources()) {
        assert.doesNotMatch(readFileSync(file, 'utf8'), /['"`][^'"`\n]*\/steerShaping(?:\.js)?['"`]/, `${file} must not import the Game-only steerShaping.js`);
    }
});

check('the server\'s ladder is the client\'s: sim.js steerClassOf calls exactly isLadderSteerByte\'s bytes digital (C2 = C4)', () => {
    if (typeof simModule.steerClassOf !== 'function') {
        // SIM's steerClassOf lands with R0; before it there is nothing to compare.
        console.log('       sim.js has no steerClassOf yet (before R0): skipped');
        return;
    }
    for (let byte = 0; byte < 256; byte++) {
        assert.equal(simModule.steerClassOf(Uint8Array.of(byte, 0)) === 'digital', isLadderSteerByte(byte), `byte ${byte}`);
    }
    console.log('       256 bytes compared: 0 differ');
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/call (the leak control sees ${leak.toFixed(0)})`);
    check('shape() allocates nothing per call on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `shape() allocates ${clean.toFixed(1)} B/call`);
    });
}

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

function probeShaper(leak) {
    const shaper = createSteerShaper();
    const kept = new Array(64).fill(null);
    // The output goes where Game.js puts it: a field of a long-lived input object.
    const input = { steer: 0, throttle: 0, brake: 0 };
    return (i) => {
        // A thumb tapping through a lap's speeds at a phone's frame rates, the
        // car sliding either way now and then (the slide rule's branch too).
        const raw = (i >> 3) % 3 === 0 ? 0 : (i >> 5) % 2 === 0 ? 1 : -1;
        const lateral = (i >> 2) % 5 === 0 ? ((i >> 4) % 2 === 0 ? 4.5 : -4.5) : 0.2;
        input.steer = -shaper.shape(raw, (i % 90) * 1.01, i % 3 === 0 ? 1 / 30 : 1 / 60, -lateral);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

if (failures > 0) {
    console.error(`steer-shaping-selftest: ${failures} check(s) failed`);
    process.exit(1);
}
console.log('steer-shaping-selftest: the ladder, the grip-matched ceiling, the press ramp, the slide rule and its sign, the server ladder and the allocation probe passed.');
