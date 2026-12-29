/**
 * The camera table (cameraModel.js, ultra-plan §4 / camera spec §1.1):
 * shutter, gain and AE range per profile and preset, rain, the derived
 * blur and noise, the shutter helpers, and allocation-free frames.
 *
 *   node scripts/game/camera-model-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    AE_MIN_EV,
    CAMERA_PROFILES,
    PARTICLE_SHUTTER,
    PRESET_EV,
    WET_EV,
    cameraFrame,
    createCameraFrame,
    particleShutter,
    residualShutter,
} from '../../resources/js/game/cameraModel.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const PROFILES = Object.keys(CAMERA_PROFILES);
const PRESETS = Object.keys(PRESET_EV);

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const near = (actual, expected, message, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} ≠ ${expected}`);
/** Onboard FOV settings (horizontal) and output sizes the plan's selftests sweep. */
const FOVS = [70, 75, 90, 105];
const ASPECTS = [[1920, 1080], [2560, 1080], [1440, 1080], [812, 375]];

/**
 * atmosphere.js PRESETS' top-level keys, read as text (the module imports
 * three.js): cameraModel maps an unknown preset to day's stops, so a new
 * atmosphere preset must fail here until the camera table has it.
 */
function atmospherePresetNames(source = readFileSync(new URL('../../resources/js/game/atmosphere.js', import.meta.url), 'utf8')) {
    const start = source.indexOf('export const PRESETS = Object.freeze({');
    assert.ok(start >= 0, 'atmosphere.js no longer declares `export const PRESETS = Object.freeze({`: update this reader');
    const names = [];
    let depth = 0;
    let quote = null;
    for (let i = source.indexOf('{', start); i < source.length; i++) {
        const character = source[i];
        if (quote) {
            quote = character === quote && source[i - 1] !== '\\' ? null : quote;
            continue;
        }
        if (character === "'" || character === '"' || character === '`') {
            quote = character;
        } else if (character === '/' && source[i + 1] === '/') {
            i = source.indexOf('\n', i);
        } else if (character === '/' && source[i + 1] === '*') {
            i = source.indexOf('*/', i) + 1;
        } else if (character === '{' || character === '[' || character === '(') {
            depth++;
        } else if (character === '}' || character === ']' || character === ')') {
            depth--;
            if (depth === 0) {
                break;
            }
        } else if (depth === 1) {
            const key = /^(?:([A-Za-z_$][\w$]*)|'([^']+)')\s*:/.exec(source.slice(i, i + 64));
            if (key && /[\s,{]/.test(source[i - 1])) {
                names.push(key[1] ?? key[2]);
                i += key[0].length - 1;
            }
        }
    }
    return names;
}

check('atmosphere presets and the camera table agree on names and stops', () => {
    assert.deepEqual(atmospherePresetNames().sort(), Object.keys(PRESET_EV).sort(), 'atmosphere.js PRESETS vs cameraModel PRESET_EV');
    // The reader itself: nested keys, strings and comments are not presets.
    const sample = [
        'export const PRESETS = Object.freeze({',
        "    day: { sky: { a: 1 }, note: 'x: {' },",
        '    // dawn: {},',
        '    twilight: { fog: [1, 2] },',
        '});',
    ].join('\n');
    assert.deepEqual(atmospherePresetNames(sample), ['day', 'twilight']);
    assert.deepEqual(PRESET_EV, { day: 0, golden: 0.5, overcast: 1, dusk: 1.5, night: 3 });
    assert.equal(WET_EV, 0.7);
    assert.equal(AE_MIN_EV, -1.5);
    assert.deepEqual([...PROFILES].sort(), ['chase', 'onboard-broadcast', 'onboard-pilot', 'tv']);
});

check('onboard broadcast by day: 1/400 s, base gain, AE −1.5…+4 EV', () => {
    const frame = cameraFrame('onboard-broadcast', { preset: 'day' });
    assert.deepEqual({ ...frame }, { shutter: 1 / 400, gainEV: 0, cMin: -1.5, cMax: 4, blurScale: 1, noiseGain: 1, needEV: 0 });
});

check('onboard broadcast at night: 1/100 s, +1 EV gain, AE up to +1 EV (the spec\'s night cap)', () => {
    const frame = cameraFrame('onboard-broadcast', { preset: 'night' });
    near(frame.shutter, 1 / 100, 'shutter');
    near(frame.gainEV, 1, 'gain');
    near(frame.cMax, 1, 'cMax');
    near(frame.blurScale, 4, 'blur');
    near(frame.noiseGain, 2, 'noise');
});

check('per-preset shutter and AE range follow 2^needEV and the headroom left', () => {
    for (const preset of PRESETS) {
        const ev = PRESET_EV[preset];
        const frame = cameraFrame('onboard-broadcast', { preset });
        near(frame.shutter, Math.min(Math.max(2 ** ev / 400, 1 / 400), 1 / 100), `${preset} shutter`);
        near(frame.gainEV, Math.min(Math.max(ev - 2, 0), 2), `${preset} gain`);
        // Dry: exactly the camera spec's cMax = log2(max/day) + maxGainEV − PRESET_EV.
        near(frame.cMax, Math.max(0, 2 + 2 - ev), `${preset} cMax`);
        assert.equal(frame.cMin, -1.5);
    }
});

check('TV cameras: 1/250 s by day, 1.5 EV of gain, and at night no forced darkening (cMax clamps at 0)', () => {
    const day = cameraFrame('tv', { preset: 'day' });
    near(day.shutter, 1 / 250, 'day shutter');
    near(day.cMax, Math.log2(2.5) + 1.5, 'day cMax');
    const night = cameraFrame('tv', { preset: 'night' });
    near(night.shutter, 1 / 100, 'night shutter');
    near(night.gainEV, 1.5, 'night gain saturates');
    assert.equal(night.cMax, 0, 'out of headroom: may not brighten, never darker than the tuned look');
    const wetNight = cameraFrame('tv', { preset: 'night', wet: true });
    assert.equal(wetNight.cMax, 0);
});

check('rain: +0.7 EV of need, taken off the AE headroom; an eased wetness scales it', () => {
    const dry = cameraFrame('onboard-broadcast', { preset: 'day' });
    const wet = cameraFrame('onboard-broadcast', { preset: 'day', wet: true });
    near(wet.needEV, 0.7, 'need');
    near(wet.shutter, 2 ** 0.7 / 400, 'shutter');
    near(wet.cMax, dry.cMax - 0.7, 'cMax');
    const half = cameraFrame('onboard-broadcast', { preset: 'day', wet: 0.5 });
    near(half.needEV, 0.35, 'half wet');
    near(cameraFrame('onboard-broadcast', { wet: 7 }).needEV, 0.7, 'clamped to 1');
    near(cameraFrame('onboard-broadcast', { wet: -1 }).needEV, 0, 'clamped to 0');
    near(cameraFrame('onboard-broadcast', { preset: 'night', wet: true }).cMax, 0.3, 'wet night');
});

check('AE at cMax lands exactly on full gain; shutter saturates before any gain', () => {
    for (const profile of ['onboard-broadcast', 'tv', 'chase']) {
        const camera = CAMERA_PROFILES[profile];
        for (const preset of PRESETS) {
            for (const wet of [false, true]) {
                const range = cameraFrame(profile, { preset, wet });
                if (range.cMax > 0) {
                    const top = cameraFrame(profile, { preset, wet, compEV: range.cMax });
                    near(top.gainEV, camera.maxGainEV, `${profile}/${preset}/${wet} gain at cMax`, 1e-9);
                    near(top.shutter, camera.maxShutter, `${profile}/${preset}/${wet} shutter at cMax`);
                }
                let previous = 0;
                for (let c = -2; c <= 5; c += 0.125) {
                    const frame = cameraFrame(profile, { preset, wet, compEV: c });
                    assert.ok(frame.shutter >= previous - 1e-15, 'shutter monotone in compEV');
                    previous = frame.shutter;
                    if (frame.gainEV > 0) {
                        near(frame.shutter, camera.maxShutter, 'gain only once the shutter is at its longest');
                    }
                    near(frame.noiseGain, 2 ** frame.gainEV, 'noise gain');
                    near(frame.blurScale, camera.fixedBlur ? 1 : frame.shutter / camera.dayShutter, 'blur scale');
                    assert.ok(frame.shutter >= camera.dayShutter && frame.shutter <= camera.maxShutter);
                    assert.ok(frame.gainEV >= 0 && frame.gainEV <= camera.maxGainEV);
                }
            }
        }
    }
});

check('pilot: the eye integrates longer in the dark but has no gain, no grain and no camera AE', () => {
    for (const preset of PRESETS) {
        for (const compEV of [-1, 0, 2, 5]) {
            const eye = cameraFrame('onboard-pilot', { preset, compEV, wet: true });
            const camera = cameraFrame('onboard-broadcast', { preset, compEV, wet: true });
            assert.equal(eye.gainEV, 0);
            assert.equal(eye.noiseGain, 1);
            assert.equal(eye.cMin, 0);
            assert.equal(eye.cMax, 0);
            near(eye.shutter, camera.shutter, 'same shutter law as the onboard camera');
        }
    }
});

check('chase exposes like the onboard camera but keeps its tuned blur', () => {
    for (const preset of PRESETS) {
        const chase = cameraFrame('chase', { preset });
        const onboard = cameraFrame('onboard-broadcast', { preset });
        assert.equal(chase.blurScale, 1);
        assert.deepEqual({ ...chase, blurScale: 0 }, { ...onboard, blurScale: 0 });
    }
});

check('High onboard blur boost stays within 1.25× of today\'s length at every preset (uSpeed × min(√blurScale, 1.12), squared)', () => {
    for (const preset of PRESETS) {
        const { blurScale } = cameraFrame('onboard-broadcast', { preset, wet: true, compEV: 4 });
        const boost = Math.min(Math.sqrt(blurScale), 1.12);
        assert.ok(boost * boost <= 1.2545, `${preset}: ${boost * boost}`);
    }
});

check(`shutter smear at a 1 rad/s yaw across FOV ${FOVS.join('/')} × ${ASPECTS.length} outputs: day ≤ 5 px, night exactly 4× day`, () => {
    const day = cameraFrame('onboard-broadcast', { preset: 'day' }).shutter;
    const night = cameraFrame('onboard-broadcast', { preset: 'night' }).shutter;
    for (const fov of FOVS) {
        for (const [width] of ASPECTS) {
            const focalPx = (width / 2) / Math.tan((fov * Math.PI) / 360);
            const dayPx = focalPx * day;
            assert.ok(dayPx <= 5, `${fov}° ${width}px: ${dayPx.toFixed(2)} px`);
            near(focalPx * night, 4 * dayPx, `${fov}° ${width}px night`, 1e-9);
        }
    }
});

check('residual shutter: the road pre-filter never double-blurs what a post blur already smears (M3)', () => {
    assert.equal(residualShutter(1 / 100, 1 / 400), 1 / 100 - 1 / 400);
    assert.equal(residualShutter(1 / 400, 1 / 100), 0);
    assert.equal(residualShutter(1 / 400, 0), 1 / 400);
    assert.equal(residualShutter(1 / 400, Number.NaN), 1 / 400);
    assert.equal(residualShutter(1 / 400, -1), 1 / 400);
});

check('particle streaks read the shutter clamped to [1/240, 1/30] s', () => {
    assert.deepEqual({ ...PARTICLE_SHUTTER }, { min: 1 / 240, max: 1 / 30 });
    assert.equal(particleShutter(1 / 400), 1 / 240);
    assert.equal(particleShutter(1 / 100), 1 / 100);
    assert.equal(particleShutter(1), 1 / 30);
    assert.equal(particleShutter(Number.NaN), 1 / 240);
});

check('bad input: an unknown profile throws, an unknown preset is day, a non-finite compEV is 0', () => {
    assert.throws(() => cameraFrame('helmet'), /unknown camera profile/);
    assert.deepEqual({ ...cameraFrame('tv', { preset: 'aurora' }) }, { ...cameraFrame('tv', { preset: 'day' }) });
    assert.deepEqual({ ...cameraFrame('tv', { compEV: Number.NaN }) }, { ...cameraFrame('tv') });
    assert.deepEqual({ ...cameraFrame('tv', { compEV: Infinity }) }, { ...cameraFrame('tv') });
});

check('cameraFrame writes into the caller\'s object and returns it', () => {
    const out = createCameraFrame();
    assert.equal(cameraFrame('chase', { preset: 'dusk' }, out), out);
    near(out.shutter, 2 ** 1.5 / 400, 'dusk');
    assert.ok(Object.isFrozen(CAMERA_PROFILES) && PROFILES.every((name) => Object.isFrozen(CAMERA_PROFILES[name])));
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    check(`per-frame use allocates nothing on TurboFan (median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `cameraFrame + shutter helpers allocate ${clean.toFixed(1)} B/call`);
    });
}

/**
 * The per-frame API as a frame loop drives it, for the allocation probe.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const out = createCameraFrame();
    const conditions = { compEV: 0.5, preset: 'day', wet: 0.5 };
    const sink = new Float64Array(1);
    const kept = new Array(64).fill(null);
    return (i) => {
        conditions.compEV = (i % 97) * 0.05 - 1.5;
        conditions.preset = PRESETS[i % PRESETS.length];
        conditions.wet = (i % 7) / 6;
        sink[0] += cameraFrame(PROFILES[i % PROFILES.length], conditions, out).shutter;
        sink[0] += residualShutter(out.shutter, 1 / 400) + particleShutter(out.shutter);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

console.log(`\nCamera model: ${checks} checks passed.`);
