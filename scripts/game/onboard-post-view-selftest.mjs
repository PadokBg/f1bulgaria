/**
 * The onboard grade's per-frame decisions (onboardPostView.js): the
 * camera-modes spec's T2, T4, T6, T7 and P4 decision tables, the broadcast
 * shutter against cameraModel.js per lighting preset and weather (plan X26),
 * the jello uniform, purity (imports) and allocation.
 *
 *   node scripts/game/onboard-post-view-selftest.mjs
 *
 * Node only; the pixels these decisions produce are cockpit-post-selftest's.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAMERA_PROFILES, PRESET_EV, cameraFrame } from '../../resources/js/game/cameraModel.js';
import {
    HAZE_OFF_STAGE,
    JELLO,
    ONBOARD_DEFOCUS_PX,
    REDUCED_MOTION_SHUTTER,
    WET_FLARE,
    createOnboardPostView,
    jelloUniform,
    onboardPostView,
} from '../../resources/js/game/onboardPostView.js';
import { ONBOARD_STYLES } from '../../resources/js/game/onboardStyle.js';
import { GRADE_ONBOARD } from '../../resources/js/game/postfx.js';
import { WET_LENS, createLensExposure, lensExposure } from '../../resources/js/game/lensFlare.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`OK ${name}`);
}

/** Every combination of the boolean settings, with the governor stages and presets. */
function* allSettings() {
    for (const highShadows of [true, false]) {
        for (const autoStage of [0, 1, 2, 3]) {
            for (const reducedMotion of [false, true]) {
                for (const motionBlur of [true, false]) {
                    for (const night of [false, true]) {
                        for (const tunnel of [false, true]) {
                            for (const wet of [false, true]) {
                                for (const preset of Object.keys(PRESET_EV)) {
                                    yield { highShadows, autoStage, reducedMotion, motionBlur, night, tunnel, wet, preset };
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * The per-frame calls Game makes, with the settings changing under them.
 *
 * @param {boolean} leak One object per call (the probe's control)
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const out = createOnboardPostView();
    const settings = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: false, tunnel: false, wet: false, preset: 'day' };
    const presets = ['day', 'golden', 'overcast', 'dusk', 'night'];
    const jello = new Float32Array(4);
    const head = { jolt: 0, distance: 0, speed: 0 };
    const sink = [];
    return (i) => {
        settings.wet = (i & 8) !== 0;
        settings.night = (i & 16) !== 0;
        settings.reducedMotion = (i & 32) !== 0;
        settings.autoStage = (i >> 6) & 3;
        settings.preset = presets[i % 5];
        onboardPostView((i & 1) === 0 ? 'broadcast' : 'pilot', settings, out);
        head.jolt = (i % 11) / 11;
        head.distance = i * 0.731;
        head.speed = 40 + (i % 50);
        jelloUniform(jello, head, out.jello);
        if (leak) {
            sink.push({ i });
            if (sink.length > 64) {
                sink.length = 0;
            }
        }
    };
}

check('Pure module: imports cameraModel.js and onboardStyle.js only, no three.js, no DOM, no sim', () => {
    const source = readFileSync(resolve(ROOT, 'resources/js/game/onboardPostView.js'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['./cameraModel.js', './onboardStyle.js']);
    assert.doesNotMatch(source, /window\.|document\.|\bsim\.|\brace\.|\.input\./);
    assert.equal(ONBOARD_DEFOCUS_PX, GRADE_ONBOARD.defocusPx, 'the pilot defocus mirrors postfx.js');
});

check('P4: the pilot keeps today\'s defocus rule exactly (6 iff High shadows at governor stage 0), whatever else changes', () => {
    const out = createOnboardPostView();
    let cases = 0;
    for (const settings of allSettings()) {
        onboardPostView('pilot', settings, out);
        const today = settings.highShadows && settings.autoStage === 0 ? GRADE_ONBOARD.defocusPx : 0;
        assert.equal(out.defocusPx, today, JSON.stringify(settings));
        // P4: no camera artefacts at all.
        assert.equal(out.variant, 'onboard');
        assert.equal(out.shutter, 0);
        assert.equal(out.jello, 0);
        assert.equal(out.flare, 0);
        assert.equal(out.bloomScale, 1);
        assert.equal(out.brow, 0, 'owner D12: no brow for the pilot');
        assert.equal(out.dirt, 0.15);
        cases++;
    }
    assert.equal(cases, 2 * 4 * 2 * 2 * 2 * 2 * 2 * 5);
    // Anything that is not 'broadcast' is the pilot.
    for (const style of [undefined, null, 'tv', 'chase', 'Broadcast']) {
        assert.equal(onboardPostView(style, { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: false, wet: false }, out).variant, 'onboard');
    }
});

check('T2: broadcast never defocuses (the helmet micro-lens holds the halo and wheel sharp); dirt 0.25, brow 0.2', () => {
    const out = createOnboardPostView();
    for (const settings of allSettings()) {
        onboardPostView('broadcast', settings, out);
        assert.equal(out.variant, 'broadcast');
        assert.equal(out.defocusPx, 0);
        assert.equal(out.dirt, 0.25);
        assert.equal(out.brow, 0.2);
    }
    assert.equal(ONBOARD_STYLES.broadcast.post.dirt, 0.25);
    assert.equal(ONBOARD_STYLES.pilot.post.dirt, 0.15);
});

check('T4: jello only in broadcast and never with reduced motion', () => {
    const out = createOnboardPostView();
    for (const settings of allSettings()) {
        assert.equal(onboardPostView('broadcast', settings, out).jello, settings.reducedMotion ? 0 : 1);
        assert.equal(onboardPostView('pilot', settings, out).jello, 0);
    }
});

check('T6: flare 1 by day, ×0.5 wet, 0 at night; bloom ×1.35 by day, ×1.15 at night (broadcast only)', () => {
    const out = createOnboardPostView();
    for (const settings of allSettings()) {
        onboardPostView('broadcast', settings, out);
        const flare = settings.night ? 0 : settings.wet ? WET_FLARE : 1;
        assert.equal(out.flare, flare, JSON.stringify(settings));
        assert.equal(out.bloomScale, settings.night ? 1.15 : 1.35);
        onboardPostView('pilot', settings, out);
        assert.equal(out.flare, 0);
        assert.equal(out.bloomScale, 1);
    }
    assert.equal(WET_FLARE, 0.5);
    // An eased wet level blends the flare smoothly.
    const settings = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: false, tunnel: false, wet: 0.5, preset: 'day' };
    assert.equal(onboardPostView('broadcast', settings, out).flare, 0.75);
    assert.equal(ONBOARD_STYLES.broadcast.post.bloomDay, 1.35);
    assert.equal(ONBOARD_STYLES.broadcast.post.bloomNight, 1.15);
});

check('T6 re-aimed (ultra D3): the flare row is the lens gain; the lens gets night and wet once (the style row carries them onboard), the pilot none; the TV/chase profiles take their own wet', () => {
    const out = createOnboardPostView();
    const lens = createLensExposure();
    // A golden-hour sun low in the broadcast frame.
    const input = { profile: 'onboard', sunDirView: { x: 0.05, y: 0.1, z: -1 }, frame: { fovV: 46.4, aspect: 16 / 9 }, sunColor: { r: 1, g: 0.95, b: 0.85 } };
    const flare = [];
    for (const [night, wet] of [[false, false], [false, true], [true, false]]) {
        const settings = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night, tunnel: false, wet, preset: night ? 'night' : 'golden' };
        onboardPostView('broadcast', settings, out);
        lensExposure(lens, { ...input, gain: out.flare, night, wet: wet ? 1 : 0 });
        flare.push([out.flare, lens.active, lens.strength]);
        onboardPostView('pilot', settings, out);
        lensExposure(lens, { ...input, gain: out.flare, night, wet: wet ? 1 : 0 });
        assert.equal(lens.active, false, 'the pilot style has no lens');
    }
    assert.deepEqual(flare, [[1, true, 1], [WET_FLARE, true, WET_FLARE], [0, false, 0]], 'day 1, wet ×0.5 (once), night 0');
    // TV and chase take the wet factor themselves (no style row).
    lensExposure(lens, { ...input, profile: 'tv', wet: 1 });
    assert.equal(lens.strength, WET_LENS);
    assert.equal(WET_LENS, WET_FLARE);
});

check('T7/X26: the broadcast shutter is cameraModel\'s onboard-broadcast shutter per preset and weather, ×0.25 reduced motion, 0 without motion blur', () => {
    const out = createOnboardPostView();
    const profile = CAMERA_PROFILES['onboard-broadcast'];
    assert.equal(ONBOARD_STYLES.broadcast.cameraProfile, 'onboard-broadcast');
    assert.equal(ONBOARD_STYLES.broadcast.post.shutterDay, profile.dayShutter, 'the style table agrees with cameraModel');
    assert.equal(ONBOARD_STYLES.broadcast.post.shutterDark, profile.maxShutter);
    // The table the owner reads: day 1/400 s, then longer as the light goes.
    const expected = {
        day: [1 / 400, 1 / 400 * 2 ** 0.7],
        golden: [1 / 400 * 2 ** 0.5, 1 / 400 * 2 ** 1.2],
        overcast: [1 / 200, 1 / 400 * 2 ** 1.7],
        dusk: [1 / 400 * 2 ** 1.5, 1 / 100],
        night: [1 / 100, 1 / 100],
    };
    const lines = [];
    for (const [preset, [dry, wet]] of Object.entries(expected)) {
        const base = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: preset === 'night', tunnel: false, preset };
        const got = onboardPostView('broadcast', { ...base, wet: false }, out).shutter;
        assert.ok(Math.abs(got - dry) < 1e-12, `${preset} dry: ${got} vs ${dry}`);
        assert.equal(got, cameraFrame('onboard-broadcast', { preset, wet: false, compEV: 0 }).shutter);
        const gotWet = onboardPostView('broadcast', { ...base, wet: true }, out).shutter;
        assert.ok(Math.abs(gotWet - wet) < 1e-12, `${preset} wet: ${gotWet} vs ${wet}`);
        assert.equal(gotWet, cameraFrame('onboard-broadcast', { preset, wet: true, compEV: 0 }).shutter);
        assert.ok(got >= 1 / 400 - 1e-15 && gotWet <= 1 / 100 + 1e-15, 'within 1/400 … 1/100 s');
        lines.push(`${preset} 1/${Math.round(1 / got)} dry, 1/${Math.round(1 / gotWet)} wet`);
    }
    console.log(`   broadcast shutter: ${lines.join('; ')}`);
    for (const settings of allSettings()) {
        onboardPostView('broadcast', settings, out);
        const camera = cameraFrame('onboard-broadcast', { preset: settings.preset, wet: settings.wet, compEV: 0 }).shutter;
        const want = !settings.motionBlur ? 0 : settings.reducedMotion ? camera * REDUCED_MOTION_SHUTTER : camera;
        assert.equal(out.shutter, want, JSON.stringify(settings));
        onboardPostView('pilot', settings, out);
        assert.equal(out.shutter, 0);
    }
    assert.equal(REDUCED_MOTION_SHUTTER, 0.25);
    // The tunnel does not lengthen it: the AE compensation stays 0 (X26).
    const day = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: false, wet: false, preset: 'day' };
    assert.equal(onboardPostView('broadcast', { ...day, tunnel: true }, out).shutter, onboardPostView('broadcast', { ...day, tunnel: false }, out).shutter);
    // A missing preset is day.
    assert.equal(onboardPostView('broadcast', { ...day, preset: undefined }, out).shutter, 1 / 400);
});

check('Car spec F8: the haze ahead is off from governor stage 2; lens taps 1 on the lite tier', () => {
    const out = createOnboardPostView();
    for (const settings of allSettings()) {
        for (const style of ['broadcast', 'pilot']) {
            onboardPostView(style, settings, out);
            assert.equal(out.haze, settings.autoStage >= HAZE_OFF_STAGE ? 0 : 1);
            assert.equal(out.lensTaps, settings.highShadows && settings.autoStage === 0 ? 4 : 1);
        }
    }
    assert.equal(HAZE_OFF_STAGE, 2);
});

check('Every decision is a pure function of its inputs: the same settings give the same output, whatever came before', () => {
    const a = createOnboardPostView();
    const b = createOnboardPostView();
    const all = [...allSettings()];
    for (let i = 0; i < all.length; i++) {
        const style = i % 3 === 0 ? 'pilot' : 'broadcast';
        onboardPostView(style, all[(i * 7919) % all.length], a);
        onboardPostView(style, all[i], a);
        onboardPostView(style, all[i], b);
        assert.deepEqual(a, b);
    }
    // The default out is a fresh object with the full shape.
    assert.deepEqual(Object.keys(onboardPostView('broadcast', all[0])).sort(),
        ['bloomScale', 'brow', 'defocusPx', 'dirt', 'flare', 'haze', 'jello', 'lensTaps', 'shutter', 'variant']);
});

check('jelloUniform: amplitude, phase and readout span (T4), all zero when off', () => {
    const target = new Float32Array(4);
    jelloUniform(target, { jolt: 1, distance: 0.45, speed: 50 }, 1);
    assert.ok(Math.abs(target[0] - JELLO.ampX) < 1e-9 && Math.abs(target[1] - JELLO.ampY) < 1e-9);
    assert.ok(Math.abs(target[2] - Math.PI) < 1e-6, 'half a kerb period is half a wave');
    const span = (speed) => 2 * Math.PI * speed * JELLO.readout / JELLO.kerbPeriod;
    assert.ok(Math.abs(target[3] - span(50)) < 1e-6);
    // 0.67 waves per frame at 180 km/h, 1.07 at 288 (the spec's numbers).
    jelloUniform(target, { jolt: 1, distance: 0, speed: 50 }, 1);
    assert.ok(Math.abs(target[3] / (2 * Math.PI) - 0.667) < 0.001);
    jelloUniform(target, { jolt: 1, distance: 0, speed: 80 }, 1);
    assert.ok(Math.abs(target[3] / (2 * Math.PI) - 1.067) < 0.001);
    // The span is capped at 3π; reversing does not flip it.
    jelloUniform(target, { jolt: 1, distance: 0, speed: -500 }, 1);
    assert.ok(Math.abs(target[3] - 3 * Math.PI) < 1e-6);
    // Half a jolt, half the amplitude; ≤ 4.2 px across at 1080p (16:9).
    jelloUniform(target, { jolt: 0.5, distance: 3, speed: 60 }, 1);
    assert.ok(Math.abs(target[0] - JELLO.ampX / 2) < 1e-9);
    assert.ok(JELLO.ampX * 1920 <= 4.25 && JELLO.ampY * 1080 <= 1.1);
    // The phase is wrapped in float64, far down a long lap and backwards.
    for (const distance of [5000.3, 123456.789, -7.2]) {
        jelloUniform(target, { jolt: 1, distance, speed: 60 }, 1);
        const exact = (((2 * Math.PI * distance / JELLO.kerbPeriod) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        assert.ok(target[2] >= 0 && target[2] < 2 * Math.PI + 1e-6);
        assert.ok(Math.abs(target[2] - exact) < 1e-5, `${distance}: ${target[2]} vs ${exact}`);
    }
    // Off: the gate (pilot, reduced motion), no jolt, or junk.
    for (const [head, gate] of [[{ jolt: 1, distance: 3, speed: 60 }, 0], [{ jolt: 0, distance: 3, speed: 60 }, 1],
        [{ jolt: NaN, distance: 3, speed: 60 }, 1], [{ jolt: 1, distance: 3, speed: 60 }, NaN], [{}, 1]]) {
        target.fill(7);
        jelloUniform(target, head, gate);
        assert.deepEqual([...target], [0, 0, 0, 0]);
    }
    // Junk distance or speed with a real jolt stays finite.
    jelloUniform(target, { jolt: 1, distance: NaN, speed: undefined }, 1);
    assert.ok([...target].every(Number.isFinite));
    // Frame-rate independent: the ripple's phase follows the distance
    // travelled and the span the speed, so every frame at 30, 60 or 144 Hz
    // samples one and the same wave (a per-frame phase step would run 4.8×
    // faster at 144 Hz than at 30). The jolt's own envelope over time is
    // headMotion's, tested there.
    for (const hz of [30, 60, 144]) {
        const t = new Float32Array(4);
        const head = { jolt: 0.8, distance: 0, speed: 70 };
        for (let i = 1; i <= hz; i++) {
            const time = i / hz;
            head.distance = 70 * time;
            jelloUniform(t, head, 1);
            const expected = (2 * Math.PI * 70 * time / JELLO.kerbPeriod) % (2 * Math.PI);
            const error = Math.abs(t[2] - expected);
            assert.ok(error < 1e-4 || Math.abs(error - 2 * Math.PI) < 1e-4, `${hz} Hz frame ${i}: phase ${t[2]} vs ${expected}`);
            assert.ok(Math.abs(t[3] - span(70)) < 1e-5, `${hz} Hz: the span depends on the speed only`);
            assert.ok(Math.abs(t[0] - 0.8 * JELLO.ampX) < 1e-9);
        }
    }
});

check('The per-frame calls allocate nothing (allocation probe, TurboFan)', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean');
    const leak = probeAllocations(file, 'leak');
    console.log(`   allocation probe: ${clean.toFixed(2)} B/frame clean, ${leak.toFixed(1)} B/frame leak control`);
    assert.ok(leak >= 16, `the control must be seen (${leak} B/frame)`);
    assert.ok(clean < 2, `${clean} B per frame`);
});

console.log(`${checks} onboard post view checks passed.`);
