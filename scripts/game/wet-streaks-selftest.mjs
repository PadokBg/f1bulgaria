/**
 * wetStreaks.js (ultra U2 §5.8, car-ahead spec 3): the wet road's streaks
 * under rain lights, floodlights and gantry lights.
 *   - geometry: anchored on the road under the source (+6 mm), aimed along
 *     the horizontal direction to the camera, length 2.5 + 6·wet m (never
 *     past the eye), width by kind (0.25 m rain, 0.1 m endplate), intensity
 *     I·weight·gain·wet (gain 0.45 by day, 0.18 at night; an endplate 0.3 of
 *     its source; Schlick on the GPU);
 *   - on desktop Low, where a streak is added to encoded colours, the car
 *     lamps' gain is 0.08 and lays as much red as High shows, within a third;
 *   - it reads as a reflection: the quad's width follows the distance from
 *     the eye (a near-constant screen width, not a rail widening toward the
 *     camera), a drifting value-noise breakup (held under flicker-safe) that
 *     fades out with distance;
 *   - at most 18 on desktop and 6 on phones, the nearest first, within 150 m;
 *   - inert without visualsV2 and on the rescue tier (no mesh at all);
 *     hidden at once when dry;
 *   - a flashing standing source (a floodlight, a gantry light) reaches the
 *     road as its mean ± at most 30%, and steady under flicker-safe; rain
 *     lights come in from raceLife as their mean (car-life-selftest);
 *   - update() allocates nothing;
 *   - GPU: the program links, draws brightest at the lamp and fading toward
 *     the eye, keeps its screen width toward the eye, breaks up near and
 *     stays smooth far, and leaves the scene's alpha alone.
 *
 *   node scripts/game/wet-streaks-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import { EMITTER_FLOATS, EMITTER_KIND } from '../../resources/js/game/raceLife.js';
import { WET_STREAKS, WET_STREAK_FLOATS, WET_STREAK_KIND, createWetStreaks } from '../../resources/js/game/wetStreaks.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
};

const RED = [4.0, 0.25, 0.12];

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 5000 });
    process.exit(0);
}

function camera(x = 0, z = 0) {
    const eye = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 2000);
    eye.position.set(x, 1.0, z);
    eye.lookAt(x, 0.8, z + 50);
    eye.updateMatrixWorld(true);
    return eye;
}

/** Records into a Float32Array: [x, y, z, r, g, b, intensity, kind]. */
function sources(list) {
    const out = new Float32Array(Math.max(1, list.length) * WET_STREAK_FLOATS);
    list.forEach((source, i) => out.set(source, i * WET_STREAK_FLOATS));
    return out;
}

/** Floats per streak in the instance buffer (aStreakA–D). */
const STRIDE = 16;

/** The instance data of streak `s`: anchor, length, direction, width, brightness, colour, slope, the breakup's seed. */
function instance(streaks, s) {
    const a = streaks.mesh.geometry.getAttribute('aStreakA').data.array;
    const o = s * STRIDE;
    return { anchor: [a[o], a[o + 1], a[o + 2]], length: a[o + 3], dir: [a[o + 4], a[o + 5]], width: a[o + 6], brightness: a[o + 7], colour: [a[o + 8], a[o + 9], a[o + 10]], slope: a[o + 11], seed: a[o + 12] };
}

check('the record layout is raceLife\'s (8 floats; kinds rain, flood, gantry, side)', () => {
    assert.equal(WET_STREAK_FLOATS, EMITTER_FLOATS);
    assert.deepEqual({ ...WET_STREAK_KIND }, { ...EMITTER_KIND });
});

/** A rain light's brightness on the road right under it, 0.85 m from where its streak begins. */
const atTheLamp = ({ brightness, length }) => brightness * Math.exp((-3 * WET_STREAKS.underCar) / length);

check('geometry: on the road under the source (+6 mm; a rain light 0.85 m farther under its car), toward the camera, 2.5 + 6·wet m, 0.25 m rain / 0.1 m endplate, I·weight·gain·wet', () => {
    const scene = new THREE.Scene();
    const streaks = createWetStreaks({ scene, visualsV2: true });
    assert.ok(scene.children.includes(streaks.mesh), 'in the scene (hidden) before any wet frame: the warm-up compiles it');
    assert.equal(streaks.mesh.visible, false);
    const eye = camera(0, 0);
    const list = sources([[0, 0.2, 20, ...RED, 1, WET_STREAK_KIND.RAIN], [0.6, 0.2, 20, ...RED, 0.8, WET_STREAK_KIND.SIDE], [6, 0.1, 18, ...RED, 1, WET_STREAK_KIND.RAIN]]);
    for (const wet of [0.5, 1]) {
        streaks.update(1 / 60, eye, wet, list, 3);
        assert.equal(streaks.count, 3);
        assert.equal(streaks.mesh.count, 3);
        // Drawn nearest first: find each by its anchor.
        const byX = (x) => Array.from({ length: streaks.count }, (_, k) => instance(streaks, k)).find((entry) => Math.abs(entry.anchor[0] - x) < 1e-4);
        const rain = byX(0);
        assert.deepEqual(rain.anchor.map((v) => +v.toFixed(4)), [0, 0.206, 20.85], 'the ground 0.85 m beyond the lamp, 6 mm up');
        assert.ok(Math.abs(rain.length - (2.5 + 6 * wet)) < 1e-6, `length ${rain.length}`);
        assert.ok(Math.abs(rain.dir[0]) < 1e-6 && Math.abs(rain.dir[1] + 1) < 1e-6, 'aimed at the camera along the ground');
        assert.ok(Math.abs(rain.width - 0.25) < 1e-6);
        assert.ok(Math.abs(atTheLamp(rain) - 1 * WET_STREAKS.gain * wet) < 1e-6, `brightness ${rain.brightness}`);
        assert.deepEqual(rain.colour.map((v) => +v.toFixed(3)), RED);
        const side = byX(0.6);
        assert.ok(Math.abs(side.width - 0.1) < 1e-6, 'an endplate lamp: 0.1 m');
        assert.ok(Math.abs(side.anchor[2] - 20) < 1e-6, 'and from right under it');
        assert.ok(Math.abs(side.brightness - 0.8 * 0.3 * WET_STREAKS.gain * wet) < 1e-6, `an endplate strip: 0.3 of its source (${side.brightness})`);
        const toEye = Math.hypot(6, 18);
        const offAxis = byX(6 * (1 + WET_STREAKS.underCar / toEye));
        assert.ok(Math.abs(offAxis.dir[0] + 6 / toEye) < 1e-6 && Math.abs(offAxis.dir[1] + 18 / toEye) < 1e-6, 'toward the eye, not along the view');
    }
    // Sloped from the lamp's ground to the ground under the eye (the followed car's road height).
    assert.ok(Number.isNaN(streaks.ground[0]), 'flat until Game gives the eye\'s ground');
    streaks.ground[0] = 1.2;
    streaks.update(1 / 60, eye, 1, list, 3);
    const climbing = Array.from({ length: streaks.count }, (_, k) => k).find((k) => Math.abs(instance(streaks, k).anchor[0]) < 1e-4);
    const slope = instance(streaks, climbing).slope;
    assert.ok(Math.abs(slope - (1.2 - 0.2) / 20) < 1e-6, `rises 1 m over the 20 m to the eye: ${slope}`);
    streaks.ground[0] = 50;
    streaks.update(1 / 60, eye, 1, list, 3);
    assert.ok(Math.abs(instance(streaks, 0).slope - 0.2) < 1e-6, 'clamped at 20%');
    streaks.ground[0] = NaN;
    // A lamp 3 m ahead: the streak stops at the eye.
    streaks.update(1 / 60, eye, 1, sources([[0, 0, 3, ...RED, 1, 0]]), 1);
    assert.ok(Math.abs(instance(streaks, 0).length - 3) < 1e-6, 'never past the eye');
    // The vertex shader builds exactly this quad.
    const vertex = streaks.mesh.material.vertexShader;
    assert.ok(vertex.includes('float metres = along * aStreakA.w;') && vertex.includes('vec3(dir.x, aStreakC.w, dir.y) * metres') && vertex.includes('0.02 + 0.98 * pow(1.0 - cosView, 5.0)'), 'the shader: along the aim and the road\'s slope, Schlick F0 0.02');
    assert.ok(streaks.mesh.material.fragmentShader.includes('rise * end * breakup * exp(-2.0 * vStreak.x * vStreak.x - 3.0 * vStreak.y)'), 'Gaussian across, e^(−3x) along, times the breakup');
    assert.ok(streaks.mesh.material.fragmentShader.includes('float end = 1.0 - smoothstep(0.75, 1.0, vStreak.y);'), 'no step where the quad ends');
    streaks.dispose();
    assert.ok(!scene.children.includes(streaks.mesh), 'dispose removes it');
});

check('the nearest 18 (desktop) / 6 (phone) within 150 m; hidden at once when dry', () => {
    for (const [lowPower, max] of [[false, WET_STREAKS.max], [true, WET_STREAKS.phoneMax]]) {
        const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, lowPower });
        const list = [];
        for (let i = 0; i < 40; i++) list.push([(i % 3) - 1, 0, 200 - i * 5, ...RED, 1, 0]);
        streaks.update(1 / 60, camera(), 1, sources(list), list.length);
        assert.equal(streaks.count, max);
        const picked = Array.from({ length: max }, (_, s) => instance(streaks, s)).map(({ anchor, dir }) => Math.round(anchor[2] + dir[1] * WET_STREAKS.underCar));
        const expected = list.map((entry) => entry[2]).filter((z) => Math.hypot(1, z) < WET_STREAKS.range).sort((a, b) => a - b).slice(0, max);
        assert.deepEqual([...picked].sort((a, b) => a - b), expected, 'the nearest ones');
        streaks.update(1 / 60, camera(), 0, sources(list), list.length);
        assert.equal(streaks.mesh.visible, false, 'dry: gone at once');
        assert.equal(streaks.count, 0);
    }
});

check('two source lists (raceLife\'s lamps, U-ROAD\'s floodlights and gantries) merge by distance; a fall back to the rescue tier hides the streaks', () => {
    const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, lowPower: true });
    const lamps = sources([[0, 0, 40, ...RED, 1, 0], [0, 0, 12, ...RED, 1, 0], [1, 0, 90, ...RED, 1, 3]]);
    const floods = sources([[8, 0, 20, 1, 0.95, 0.85, 3, WET_STREAK_KIND.FLOOD], [-8, 0, 60, 1, 0.95, 0.85, 3, WET_STREAK_KIND.FLOOD], [0, 0, 5, 1, 1, 1, 2, WET_STREAK_KIND.GANTRY]]);
    streaks.update(1 / 60, camera(), 1, lamps, 3, floods, 3);
    assert.equal(streaks.count, WET_STREAKS.phoneMax, 'six on a phone');
    const anchors = Array.from({ length: streaks.count }, (_, k) => instance(streaks, k).anchor[2]);
    assert.deepEqual(anchors.map((z) => +z.toFixed(4)), [5, 12.85, 20, 40.85, 60, 90], 'both lists, nearest first');
    assert.ok(Math.abs(instance(streaks, 2).width - WET_STREAKS.widths[WET_STREAK_KIND.FLOOD]) < 1e-6, 'a floodlight\'s width');
    streaks.setTier('R');
    assert.equal(streaks.mesh.visible, false);
    streaks.update(1 / 60, camera(), 1, lamps, 3, floods, 3);
    assert.equal(streaks.count, 0, 'rescue: none');
    streaks.setTier('M');
    streaks.update(1 / 60, camera(), 1, lamps, 3, floods, 3);
    assert.equal(streaks.count, WET_STREAKS.phoneMax, 'back');
    streaks.dispose();
});

check('a floodlight head (U-ROAD: the lamp\'s height, candela): a soft sheen around its specular point on the road under the eye, running away from the eye', () => {
    const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
    const eye = camera(0, 0);
    // The eye 1 m over a road at 0.4 m; a 440 cd head 12.4 m up (12 m over that road), 26 m ahead and 8 m aside.
    streaks.ground[0] = 0.4;
    eye.position.y = 1.4;
    const head = [8, 12.4, 26, 0.88, 0.9, 0.91, 440, WET_STREAK_KIND.FLOOD];
    const starts = [];
    // The cockpit's eye (1 m over the road: P 2.1 m away, inside the near cut) and a chase camera's (3.4 m: P 6 m away).
    for (const eyeHeight of [1, 3.4]) {
        eye.position.y = 0.4 + eyeHeight;
        for (const wet of [0.5, 1]) {
            streaks.update(1 / 60, eye, wet, sources([head]), 1);
            assert.equal(streaks.count, 1);
            const flood = instance(streaks, 0);
            const d = Math.hypot(8, 26);
            const toP = (eyeHeight / (eyeHeight + 12)) * d;
            const away = [8 / d, 26 / d];
            const ahead = Math.min(2.5 + 6 * wet, d - toP);
            const back = Math.min((ahead * WET_STREAKS.rise) / (1 - WET_STREAKS.rise), 0.8 * toP);
            // The specular point P = eye + (lamp − eye)·e/(e + h), reached `back` metres into the streak,
            // the start no nearer the eye than the near cut.
            const start = Math.max(toP - back, WET_STREAKS.nearCut);
            starts.push(start);
            assert.ok(Math.abs(flood.anchor[0] - away[0] * start) < 1e-4 && Math.abs(flood.anchor[2] - away[1] * start) < 1e-4, `starts ${start.toFixed(2)} m from the eye: ${flood.anchor}`);
            assert.ok(Math.abs(flood.anchor[1] - (0.4 + WET_STREAKS.lift)) < 1e-6, 'on the road under the eye, not up at the lamp');
            assert.ok(Math.abs(flood.dir[0] - away[0]) < 1e-6 && Math.abs(flood.dir[1] - away[1]) < 1e-6, 'running away from the eye, toward the lamp');
            assert.ok(Math.abs(flood.length - (toP + ahead - start)) < 1e-4, `length ${flood.length}`);
            assert.ok(Math.abs(flood.width + WET_STREAKS.angles[WET_STREAK_KIND.FLOOD]) < 1e-6, 'negative: the soft two-sided profile, an angular width');
            assert.ok(Math.abs(flood.brightness - 440 * WET_STREAKS.candela * WET_STREAKS.gain * wet) < 1e-4, `candela on the lamps' scale: ${flood.brightness}`);
            assert.ok(flood.seed > 0 && flood.seed < 1, 'its own breakup offset');
            assert.equal(flood.slope, 0, 'flat on the road under the eye');
        }
    }
    assert.ok(starts[0] === WET_STREAKS.nearCut && starts[2] > WET_STREAKS.nearCut, `cut onboard, not in chase at wet 0.5: ${starts.map((v) => v.toFixed(2))}`);
    eye.position.y = 1.4;
    // A standing lamp lower than the eye (or one reported at its ground) keeps the car lamps' streak.
    streaks.update(1 / 60, eye, 1, sources([[3, 0.4, 20, 1, 1, 1, 200, WET_STREAK_KIND.GANTRY]]), 1);
    const low = instance(streaks, 0);
    assert.ok(Math.abs(low.anchor[0] - 3) < 1e-6 && Math.abs(low.anchor[2] - 20) < 1e-6 && low.dir[1] < 0 && low.width > 0, 'under the lamp, toward the eye, one-sided');
    // The shader: a car lamp's width × the taper, a standing lamp's angle × its distance; the rise only on negative widths.
    assert.ok(streaks.mesh.material.vertexShader.includes('float halfWidth = aStreakB.z > 0.0 ? aStreakB.z * taper : -aStreakB.z * max(eyeDistance, 0.3);') && streaks.mesh.material.vertexShader.includes('step(aStreakB.z, 0.0)'));
    assert.ok(streaks.mesh.material.fragmentShader.includes(`smoothstep(0.0, ${WET_STREAKS.rise.toFixed(2)}, vStreak.y)`));
    streaks.dispose();
});

check('a lit start gantry from the chase eye (8.8–16 m behind a car under its mirror point): five thin LED columns, each ≤ 3% of the width and ≈ 2× a rain light, never one red cloud over the car', () => {
    for (const lowPower of [false, true]) {
        const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, lowPower });
        const aspect = lowPower ? 844 / 390 : 16 / 9;
        for (const behind of [8.8, 16]) {
            // The car 12 m before a gantry whose LED pods hang 6.5 m over the road (decor.js: 5 pods, 1.05 m apart, 640 cd lit).
            const eye = new THREE.PerspectiveCamera(55, aspect, 0.1, 2000);
            eye.position.set(0, 3.4, -12 - behind);
            eye.lookAt(0, 0.8, 0);
            eye.updateMatrixWorld(true);
            streaks.ground[0] = 0;
            const pods = Array.from({ length: 5 }, (_, i) => [(i - 2) * 1.05, 6.5, 0, 1, 0.014, 0.014, 640, WET_STREAK_KIND.GANTRY]);
            const rain = [0, 0.3, -12, ...RED, 1, WET_STREAK_KIND.RAIN];
            streaks.update(1 / 60, eye, 1, sources([rain, ...pods]), 6);
            const entries = Array.from({ length: streaks.count }, (_, k) => instance(streaks, k));
            const columns = entries.filter((entry) => entry.width < 0);
            const lamp = entries.find((entry) => entry.width > 0);
            assert.equal(columns.length, 5, 'one sheen per pod');
            const horizontal = 2 * Math.atan(Math.tan((eye.fov * Math.PI) / 360) * aspect);
            for (const column of columns) {
                // The quad spans ± spread × angle across (the Gaussian's tails included).
                const share = (2 * WET_STREAKS.spread * -column.width) / horizontal;
                assert.ok(share <= 0.03, `${lowPower ? 'phone' : 'desktop'} ${behind} m: a column spans ${(share * 100).toFixed(2)}% of the width`);
                assert.ok(column.brightness <= 2.5 * atTheLamp(lamp) / (lowPower ? WET_STREAKS.phone.gain : 1), `a pod at ${column.brightness.toFixed(2)} vs the rain light's ${lamp.brightness.toFixed(2)}`);
            }
            // Neighbouring pods' columns stay apart: their spacing at the mirror point beats a column's core (± one σ = half its half-width).
            const toP = (3.4 / (3.4 + 6.5)) * (12 + behind);
            const gap = Math.atan(1.05 * (toP / (12 + behind)) / toP);
            assert.ok(gap > -columns[0].width, `${(gap * 1000).toFixed(1)} mrad between columns vs a ${(-columns[0].width * 1000).toFixed(1)} mrad half-width`);
        }
        streaks.dispose();
    }
});

check('phones: a car lamp\'s streak at 0.6 of the length and the brightness (no bloom; the car is ~5% of the width), standing lamps unchanged', () => {
    const desk = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
    const phone = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, lowPower: true });
    const list = sources([[0, 0.2, 30, ...RED, 1, WET_STREAK_KIND.RAIN], [8, 14, 60, 1, 1, 1, 440, WET_STREAK_KIND.FLOOD]]);
    desk.update(1 / 60, camera(), 1, list, 2);
    phone.update(1 / 60, camera(), 1, list, 2);
    assert.ok(Math.abs(instance(phone, 0).length - 0.6 * instance(desk, 0).length) < 1e-5, 'length × 0.6');
    assert.ok(Math.abs(atTheLamp(instance(phone, 0)) - 0.6 * atTheLamp(instance(desk, 0))) < 1e-6, 'brightness × 0.6');
    assert.ok(Math.abs(instance(phone, 1).brightness - instance(desk, 1).brightness) < 1e-6 && Math.abs(instance(phone, 1).length - instance(desk, 1).length) < 1e-5, 'a floodlight as on desktop');
    desk.dispose();
    phone.dispose();
});

check('the rain light\'s streak begins 0.85 m farther under the car on every tier, on the road there, and lays the light it always laid behind the lamp; the endplates\' and a standing lamp\'s streaks do not move', () => {
    assert.ok(WET_STREAKS.underCar >= 0.8 && WET_STREAKS.underCar < 0.95, 'hidden by the tail from 0.8 m on, and never beyond the car\'s own half width when the eye is beside it');
    const eye = camera(2, -1);
    const lamps = [[0.3, 0.2, 12, ...RED, 1, WET_STREAK_KIND.RAIN], [0.9, 0.2, 13, ...RED, 0.8, WET_STREAK_KIND.SIDE], [8, 14, 60, 1, 1, 1, 440, WET_STREAK_KIND.FLOOD]];
    const list = sources(lamps);
    for (const [name, options] of [['phone', { lowPower: true }], ...['L', 'M', 'H', 'U'].map((tier) => [tier, { renderTier: { tier } }])]) {
        const gain = (options.renderTier?.tier === 'L' ? WET_STREAKS.gainLow : WET_STREAKS.gain) * (options.lowPower ? WET_STREAKS.phone.gain : 1);
        const whole = (WET_STREAKS.length + WET_STREAKS.lengthWet) * (options.lowPower ? WET_STREAKS.phone.length : 1);
        for (const ground of [NaN, -0.6, 0.2, 1.4]) {
            const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, ...options });
            streaks.ground[0] = ground;
            streaks.update(1 / 60, eye, 1, list, 3);
            const drawn = [0, 1, 2].map((s) => instance(streaks, s));
            for (const [kind, under] of [[WET_STREAK_KIND.RAIN, WET_STREAKS.underCar], [WET_STREAK_KIND.SIDE, 0]]) {
                const lamp = lamps.find((entry) => entry[7] === kind);
                const { anchor, dir, length, slope, brightness } = drawn.find((entry) => Math.abs(entry.width - WET_STREAKS.widths[kind]) < 1e-6);
                const [x, y, z] = [0, 1, 2].map((k) => anchor[k] - lamp[k]);
                const where = `${name}, kind ${kind}, the road under the eye at ${ground}`;
                assert.ok(Math.abs(-(x * dir[0] + z * dir[1]) - under) < 1e-5 && Math.abs(x * dir[1] - z * dir[0]) < 1e-5, `${where}: starts ${-(x * dir[0] + z * dir[1])} m beyond the lamp`);
                assert.ok(Math.abs(y - WET_STREAKS.lift + slope * under) < 1e-5, `${where}: on the road there (${y})`);
                assert.ok(Math.abs(length - whole) < 1e-5, `${where}: as long as ever (${length})`);
                for (const behind of [0, 0.5, 1, 2]) {
                    const light = brightness * Math.exp((-3 * (behind + under)) / length);
                    const before = lamp[6] * WET_STREAKS.weights[kind] * gain * Math.exp((-3 * behind) / whole);
                    assert.ok(Math.abs(light / before - 1) < 1e-5 && (behind + under) / length < 0.75, `${where}: ${behind} m behind the lamp ${light} of light, ${before} before`);
                }
            }
            const alone = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, ...options });
            alone.ground[0] = ground;
            alone.update(1 / 60, eye, 1, sources([lamps[2]]), 1);
            assert.deepEqual(drawn.find((entry) => entry.width < 0), instance(alone, 0), 'the floodlight where it always was');
            streaks.dispose();
            alone.dispose();
        }
    }
});

check('desktop Low: the car lamps\' streaks at 0.08 by day and by night, whatever set the tier; their length and width, the standing lamps and every other tier as they were', () => {
    const list = sources([[0, 0.2, 30, ...RED, 1, WET_STREAK_KIND.RAIN], [0.6, 0.2, 31, ...RED, 0.8, WET_STREAK_KIND.SIDE], [8, 14, 60, 1, 1, 1, 440, WET_STREAK_KIND.FLOOD]]);
    const drawn = (streaks) => {
        streaks.update(1 / 60, camera(), 1, list, 3);
        return [0, 1, 2].map((s) => instance(streaks, s));
    };
    for (const night of [false, true]) {
        const high = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, renderTier: { tier: 'H' }, night });
        const expected = drawn(high);
        for (const renderTier of ['L', { tier: 'L' }]) {
            const low = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, renderTier, night });
            const got = drawn(low);
            assert.ok(Math.abs(atTheLamp(got[0]) - WET_STREAKS.gainLow) < 1e-6 && Math.abs(got[1].brightness - 0.8 * 0.3 * WET_STREAKS.gainLow) < 1e-6, `rain ${got[0].brightness}, endplate ${got[1].brightness}`);
            assert.deepEqual(got.map(({ brightness, ...rest }) => rest), expected.map(({ brightness, ...rest }) => rest), 'the same quads');
            assert.equal(got[2].brightness, expected[2].brightness, 'a floodlight as on High');
            // The player's quality menu, and Auto's last stage.
            for (const [tier, wanted] of [['M', expected[0].brightness], ['L', got[0].brightness], ['H', expected[0].brightness]]) {
                low.setTier({ tier });
                assert.equal(drawn(low)[0].brightness, wanted, `after a change to ${tier}`);
            }
            low.dispose();
        }
        for (const renderTier of ['M', 'U', { tier: 'M' }, null]) {
            const other = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, renderTier, night });
            assert.deepEqual(drawn(other), expected, `${JSON.stringify(renderTier)}: as High`);
            other.dispose();
        }
        high.dispose();
    }
});

check('the red that a rain light lays on the road looks the same on Low as on High, within a third, by day and by night (High adds it before the tone curve, Low after the encoding)', () => {
    const encode = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
    const shown = (light) => neutralToneMap(light, 1).map((v) => encode(Math.min(1, Math.max(0, v))));
    /** The light that the curve shows as these bytes (its toe backwards: t = c − m + 6.25 m², so min(t) = 6.25 m²). */
    const lightOf = (bytes) => {
        const t = bytes.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        const m = Math.sqrt(Math.min(...t) / 6.25);
        return t.map((v) => v + (m < 0.08 ? m - 6.25 * m * m : 0.04));
    };
    // The lab's wet Spa (spa-s1-chase, 22.12.2026) under the lamp: on Low, at the day gain, (168, 104, 91) on a road of (65, 69, 78).
    const atTheLamp = lightOf([168 - 65, 104 - 69, 91 - 78]);
    const fragment = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true }).mesh.material.fragmentShader;
    assert.ok(fragment.includes('exp(-2.0 * vStreak.x * vStreak.x - 3.0 * vStreak.y)') && fragment.includes('1.0 - smoothstep(0.75, 1.0, vStreak.y)'), 'the profile below is the shader\'s');
    // The exposures of the lab's frames: Low has no meter (a phone's value), High's opens less.
    for (const [name, gain, road, exposureLow, exposureHigh] of [['day', WET_STREAKS.gain, [66, 70, 78], 1.316, 1.094], ['night', WET_STREAKS.gainNight, [25, 32, 43], 0.748, 0.6]]) {
        const scale = (to, exposure) => atTheLamp.map((v) => (v * to * exposure) / (WET_STREAKS.gain * 1.316));
        const red = { low: 0, high: 0, before: 0 };
        for (let i = 0; i <= 30; i++) {
            for (let j = 0; j < 40; j++) {
                const across = 0.1 * i - 1.5;
                const along = (j + 0.5) / 40;
                const t = Math.min(1, Math.max(0, (along - 0.75) / 0.25));
                const profile = Math.exp(-2 * across * across - 3 * along) * (1 - t * t * (3 - 2 * t));
                const under = lightOf(road);
                const [r0, g0] = shown(under);
                const [r, g] = shown(under.map((v, k) => v + scale(gain, exposureHigh)[k] * profile));
                red.high += r - r0 - (g - g0);
                for (const [key, to] of [['low', WET_STREAKS.gainLow], ['before', gain]]) {
                    const added = shown(scale(to, exposureLow).map((v) => v * profile));
                    red[key] += added[0] - added[1];
                }
            }
        }
        console.log(`  ${name}: the red that a streak adds on Low is ${(red.low / red.high).toFixed(2)} of High's (${(red.before / red.high).toFixed(2)} at High's gain)`);
        assert.ok(red.low / red.high > 0.75 && red.low / red.high < 1.33, `${name}: ${(red.low / red.high).toFixed(2)} of High's red`);
        assert.ok(red.before / red.high > 2, `${name}: the control, High's gain on Low, is ${(red.before / red.high).toFixed(2)} times High's red`);
    }
});

check('night: the spec\'s 0.18 (the night preset opens the camera 3 EV); a standing lamp keeps its own breakup offset frame to frame', () => {
    const day = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
    const night = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true, night: true });
    const list = sources([[0, 0.2, 20, ...RED, 1, WET_STREAK_KIND.RAIN], [8, 14, 40, 1, 1, 1, 440, WET_STREAK_KIND.FLOOD]]);
    day.update(1 / 60, camera(), 1, list, 2);
    night.update(1 / 60, camera(), 1, list, 2);
    assert.equal(WET_STREAKS.gainNight, 0.18);
    assert.ok(Math.abs(atTheLamp(instance(night, 0)) - 0.18) < 1e-6 && Math.abs(atTheLamp(instance(day, 0)) - WET_STREAKS.gain) < 1e-6, 'the rain light by night and by day');
    assert.ok(Math.abs(instance(night, 1).brightness / instance(day, 1).brightness - 0.18 / WET_STREAKS.gain) < 1e-6, 'the floodlight too');
    const seed = instance(night, 1).seed;
    for (let frame = 0; frame < 30; frame++) night.update(1 / 60, camera(0, frame * 0.5), 1, list, 2);
    assert.equal(instance(night, 1).seed, seed, 'the same head, the same pattern while the eye moves');
    assert.equal(instance(night, 0).seed, 0, 'car lamps: per kind');
    day.dispose();
    night.dispose();
});

check('a reflection, not a rail: the width follows the distance from the eye; the breakup drifts toward the eye (held under flicker-safe) and fades out by 45 m', () => {
    const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
    const vertex = streaks.mesh.material.vertexShader;
    assert.ok(vertex.includes('float taper = clamp(eyeDistance / max(length(cameraPosition.xz - aStreakA.xz), 0.5), 0.25, 3.00);'), 'the taper: d(point)/d(source), clamped 0.25–3');
    assert.ok(vertex.includes('(across * halfWidth)'), 'on the across offset');
    assert.ok(vertex.includes('(metres - uBreakup.y * 1.20) / 0.80'), 'the breakup in the streak\'s frame, drifting toward the eye');
    assert.ok(vertex.includes('smoothstep(20.0, 45.0, length(mvPosition.xyz))'), 'fading out with the distance');
    assert.ok(vertex.includes('across / 0.90 + aStreakD.x * 13.0'), 'ripple bands across the column (0.9 widths)');
    assert.equal(streaks.mesh.geometry.getAttribute('position').count, 18, 'eight rows along: the taper follows the distance');
    const clock = streaks.mesh.material.uniforms.uBreakup.value;
    const time = { get value() { return clock.y; } };
    const list = sources([[0, 0, 20, ...RED, 1, 0]]);
    for (let frame = 0; frame < 60; frame++) streaks.update(1 / 60, camera(), 1, list, 1);
    assert.ok(Math.abs(time.value - 1) < 1e-9, `the clock runs: ${time.value}`);
    streaks.setFlickerSafe(true);
    for (let frame = 0; frame < 60; frame++) streaks.update(1 / 60, camera(), 1, list, 1);
    assert.ok(Math.abs(time.value - 1) < 1e-9, 'flicker-safe: the pattern holds still');
    streaks.setFlickerSafe(false);
    streaks.update(1 / 60, camera(), 1, list, 1);
    assert.ok(time.value > 1, 'and runs again');
    streaks.dispose();
});

check('inert without visualsV2 and on the rescue tier: no mesh, no program, nothing in the scene', () => {
    for (const options of [{ visualsV2: false }, { visualsV2: true, renderTier: 'R' }, { visualsV2: true, quality: { shadows: 'off' } }]) {
        const scene = new THREE.Scene();
        const streaks = createWetStreaks({ scene, ...options });
        assert.equal(streaks.mesh, null);
        assert.equal(scene.children.length, 0);
        streaks.update(1 / 60, camera(), 1, sources([[0, 0, 10, ...RED, 1, 0]]), 1);
        streaks.setFlickerSafe(true);
        streaks.dispose();
    }
});

const SPEC_SWING = 0.3;

check('a flashing floodlight reaches the road as its mean ± at most 30%; steady under flicker-safe (30/60/144 Hz)', () => {
    assert.ok(WET_STREAKS.swing <= SPEC_SWING, `WET_STREAKS.swing ${WET_STREAKS.swing} over the spec's ${SPEC_SWING}`);
    for (const hz of [30, 60, 144]) {
        for (const flickerSafe of [false, true]) {
            const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
            streaks.setFlickerSafe(flickerSafe);
            const list = sources([[5, 0, 30, 1, 0.9, 0.7, 1, WET_STREAK_KIND.FLOOD], [0, 0, 20, ...RED, 1, WET_STREAK_KIND.RAIN]]);
            let low = Infinity;
            let high = 0;
            let worst = 0;
            // An independent running mean with the module's time constant.
            let mean = 2;
            const k = 1 - Math.exp(-1 / hz / WET_STREAKS.meanTau);
            for (let frame = 0; frame < 12 * hz; frame++) {
                // A 4 Hz square wave between 0 and 2 (mean 1).
                list[6] = Math.floor((frame / hz) * 8) % 2 === 0 ? 2 : 0;
                mean += (list[6] - mean) * k;
                streaks.update(1 / hz, camera(), 1, list, 2);
                // Past the mean's settling (10 τ): the ripple, not the start-up.
                if (frame < 8 * hz) continue;
                for (let s = 0; s < streaks.count; s++) {
                    const drawn = instance(streaks, s);
                    if (drawn.anchor[0] === 5) {
                        const level = drawn.brightness / (WET_STREAKS.gain * WET_STREAKS.candela);
                        low = Math.min(low, level);
                        high = Math.max(high, level);
                        worst = Math.max(worst, Math.abs(level - mean) / mean);
                    }
                }
            }
            if (hz === 60) console.log(`  ${flickerSafe ? 'flicker-safe' : 'normal'}: the floodlight's streak ${low.toFixed(3)}–${high.toFixed(3)} (source 0–2), at most ${(worst * 100).toFixed(1)}% off its mean`);
            // The spec's photosensitivity limit, written out: a looser WET_STREAKS.swing must fail here.
            assert.ok(worst <= (flickerSafe ? 1e-4 : SPEC_SWING + 1e-4), `${(worst * 100).toFixed(2)}% off the mean`);
            if (flickerSafe) {
                assert.ok(high - low < 0.12, `steady: ${low.toFixed(3)}–${high.toFixed(3)}`);
            } else {
                assert.ok(high - low > 0.3, 'it still shows the flashing');
            }
        }
    }
});

// ── Allocation ─────────────────────────────────────────────────────────────
function probeFrame(leak) {
    const streaks = createWetStreaks({ scene: new THREE.Scene(), visualsV2: true });
    const list = [];
    for (let i = 0; i < 24; i++) list.push([(i % 4) - 1.5, 0, 10 + i * 4, ...RED, 1, i % 4]);
    const records = sources(list);
    const eye = camera();
    const kept = new Array(64).fill(null);
    return (n) => {
        records[6] = n % 20 < 10 ? 2 : 0.5;
        eye.position.z = (n % 100) * 0.5;
        streaks.update(1 / 60, eye, 1, records, 24);
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 0.5 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('update() allocates nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 1, `${clean.toFixed(2)} B/frame`);
    });
}

// ── GPU ──────────────────────────────────────────────────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { createWetStreaks } from '/game/wetStreaks.js';

try {
    const width = 160;
    const height = 120;
    const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
    const gl = renderer.getContext();
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.05, 500);
    camera.position.set(0, 1.0, 0);
    camera.lookAt(0, 0, 12);
    camera.updateMatrixWorld();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0, 0, 0);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(40, 80).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    road.position.z = 30;
    scene.add(road);
    const streaks = createWetStreaks({ scene, visualsV2: true });
    const records = new Float32Array([0, 0, 14, 4.0, 0.25, 0.12, 1, 0]);
    streaks.update(1 / 60, camera, 1, records, 1);
    const draw = (breakup) => {
        streaks.mesh.material.uniforms.uBreakup.value.x = breakup;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const out = new Float32Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, out);
        renderer.setRenderTarget(null);
        return out;
    };
    // The smooth profile first (the breakup off), then the breakup.
    const pixels = draw(0);
    const broken = draw(1);
    const rowOf = (z) => Math.round((new THREE.Vector3(0, 0, z).project(camera).y * 0.5 + 0.5) * height);
    // Lit width of a row (pixels over 30% of the row's peak).
    const widthAt = (data, y) => {
        let top = 0;
        for (let x = 0; x < width; x++) top = Math.max(top, data[(y * width + x) * 4]);
        let n = 0;
        for (let x = 0; x < width; x++) if (data[(y * width + x) * 4] > 0.3 * top) n++;
        return n;
    };
    // Down the middle column: the lamp's end is higher on screen (farther), the streak runs down toward the eye.
    const column = [];
    let alphaOk = true;
    let lit = 0;
    for (let y = 0; y < height; y++) {
        const i = (y * width + width / 2) * 4;
        column.push(pixels[i]);
        for (let x = 0; x < width; x++) {
            const j = (y * width + x) * 4;
            if (pixels[j] > 1e-3) lit++;
            if (Math.abs(pixels[j + 3] - 1) > 1e-4) alphaOk = false;
        }
    }
    let peak = 0;
    for (let y = 0; y < height; y++) if (column[y] > column[peak]) peak = y;
    let below = 0;
    for (let y = 0; y < peak; y++) below = Math.max(below, column[y]);
    record('the streak program links and draws on the road', gl.getError() === gl.NO_ERROR && lit > 20, 'lit ' + lit);
    record('brightest at the lamp, fading toward the eye (e^(−3x) along)', column[peak] > 0 && below < column[peak] && column[Math.max(0, peak - 8)] < column[peak] * 0.9, 'peak row ' + peak + ' ' + column[peak].toFixed(3));
    record('red, like the rain light', pixels[((peak * width) + width / 2) * 4] > 5 * pixels[((peak * width) + width / 2) * 4 + 1]);
    // A rail of constant world width would be 13.5/7 = 1.9× wider on screen 7 m from the eye than at the lamp.
    const nearLamp = widthAt(pixels, rowOf(13.5));
    const nearEye = widthAt(pixels, rowOf(7));
    record('a near-constant screen width toward the eye (the taper), not a rail widening', nearEye <= nearLamp * 1.35 && nearEye >= nearLamp * 0.6, 'at the lamp ' + nearLamp + ' px, 7 m from the eye ' + nearEye + ' px');
    // The breakup: along the centre column the brightness ratio to the smooth profile varies (0.25–1.35), mean near 0.8.
    const ratios = [];
    for (let y = rowOf(7); y <= rowOf(13.5); y++) {
        const i = (y * width + width / 2) * 4;
        if (pixels[i] > 1e-3) ratios.push(broken[i] / pixels[i]);
    }
    const mean = ratios.reduce((a, b) => a + b, 0) / Math.max(1, ratios.length);
    const spread = Math.max(...ratios) - Math.min(...ratios);
    record('broken up by the water film near (ratio to the smooth streak varies, mean 0.5–1.1, within 0.25–1.35)', ratios.length > 8 && spread > 0.25 && mean > 0.5 && mean < 1.1 && Math.min(...ratios) >= 0.24 && Math.max(...ratios) <= 1.36, 'n ' + ratios.length + ', mean ' + mean.toFixed(2) + ', spread ' + spread.toFixed(2));
    // Far away (75 m) the breakup has faded out: the same streak with and without it, seen through a
    // 6° lens so it covers pixels (the fade reads the view distance, not the screen size).
    records[2] = 75;
    camera.fov = 6;
    camera.updateProjectionMatrix();
    camera.lookAt(0, 0, 72);
    camera.updateMatrixWorld();
    streaks.update(1 / 60, camera, 1, records, 1);
    const farSmooth = draw(0);
    const farBroken = draw(1);
    let farWorst = 0;
    let farLit = 0;
    for (let i = 0; i < farSmooth.length; i += 4) {
        if (farSmooth[i] > 1e-4) {
            farLit++;
            farWorst = Math.max(farWorst, Math.abs(farBroken[i] - farSmooth[i]) / farSmooth[i]);
        }
    }
    record('smooth far away (no aliasing cells past 45 m)', farLit > 0 && farWorst < 1e-3, 'lit ' + farLit + ', worst ' + farWorst.toExponential(1));
    record('the scene alpha stays 1 (no rigidity or coverage change)', alphaOk);
    streaks.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'wet streaks', module: GPU_MODULE, minChecks: 7 });
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`СЕЛФТЕСТ ОК: wet streaks, ${checks} checks.`);
