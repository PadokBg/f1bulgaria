import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    HEAD_MOTION_TUNING,
    HEAD_PROFILE_KEYS,
    MAX_ROAD_ROUGHNESS,
    createHeadMotion,
    roadRoughnessFor,
} from '../../resources/js/game/headMotion.js';
import { NEUTRAL_HEAD_PROFILE, ONBOARD_STYLES } from '../../resources/js/game/onboardStyle.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

const DEG = Math.PI / 180;
const flat = { slug: 'selftest', count: 1500, spacing: 4, vertCurv: new Float32Array(1500) };
const lap = flat.count * flat.spacing;
const CHANNELS = ['x', 'y', 'z', 'pitch', 'yaw', 'roll', 'wheelJitter'];

/**
 * Drives the model along a straight lap at a scripted speed/surface and
 * collects per-frame peaks and RMS after a warm-up. `profile` is a style's
 * head gains; the script gets the model too (for impulses).
 */
function drive({ dt = 1 / 60, seconds = 60, warmup = 2, track = flat, roughness = MAX_ROAD_ROUGHNESS, scale = 1, profile = null, script }) {
    const head = createHeadMotion(track, { roughness });
    if (profile !== null) head.setProfile(profile);
    const length = track.count * track.spacing;
    const input = { speed: 0, distance: 0, trackIndex: 0, along: 0, gLong: 0, gLat: 0, onKerb: false, kerbSide: 1, surface: null, draft: 0 };
    const peak = Object.fromEntries(CHANNELS.map(key => [key, 0]));
    const square = Object.fromEntries(CHANNELS.map(key => [key, 0]));
    let offsetPeak = 0;
    let frames = 0;
    let distance = 0;
    for (let time = dt; time <= seconds + 1e-9; time += dt) {
        script(input, time, head);
        distance = (distance + Math.abs(input.speed) * dt) % length;
        input.distance = distance;
        input.trackIndex = Math.floor(distance / track.spacing);
        input.along = distance - input.trackIndex * track.spacing;
        const out = head.update(dt, input, scale);
        for (const key of CHANNELS) assert.ok(Number.isFinite(out[key]), `${key} stays finite`);
        if (time < warmup) continue;
        frames++;
        for (const key of CHANNELS) {
            peak[key] = Math.max(peak[key], Math.abs(out[key]));
            square[key] += out[key] * out[key];
        }
        offsetPeak = Math.max(offsetPeak, Math.hypot(out.x, out.y, out.z));
    }
    const rms = Object.fromEntries(CHANNELS.map(key => [key, Math.sqrt(square[key] / frames)]));
    return { peak, rms, offsetPeak };
}

const constant = (speed, extra = {}) => input => {
    input.speed = speed;
    Object.assign(input, extra);
};

// ── Budgets (movement scale 1, the roughest circuit at top speed) ──────────
const asphalt = drive({ seconds: 120, script: constant(92) });
assert.ok(asphalt.peak.pitch <= 0.15 * DEG, `asphalt pitch ≤ 0.15° (got ${(asphalt.peak.pitch / DEG).toFixed(3)}°)`);
assert.ok(asphalt.peak.roll <= 0.15 * DEG, 'asphalt roll ≤ 0.15°');
assert.ok(asphalt.offsetPeak <= 0.004, `asphalt head travel ≤ 4 mm (got ${(asphalt.offsetPeak * 1000).toFixed(2)} mm)`);
assert.ok(asphalt.rms.pitch > 0.01 * DEG, 'asphalt still buzzes visibly at top speed');
const smooth = drive({ seconds: 60, roughness: 0.8, script: constant(92) });
assert.ok(smooth.rms.pitch < asphalt.rms.pitch * 0.7, 'Monza chatter is finer than a street circuit');
const slow = drive({ seconds: 30, script: constant(15) });
assert.ok(slow.rms.pitch < asphalt.rms.pitch * 0.2, 'road buzz grows with speed');
const parked = drive({ seconds: 10, script: constant(0) });
assert.ok(parked.peak.y < 1e-6 && parked.peak.pitch < 1e-7, 'no vibration at a standstill');

const kerbs = drive({ seconds: 60, script: (input, time) => {
    input.speed = 55;
    input.onKerb = time % 2 < 0.6; // 33 m of kerb every 110 m
} });
assert.ok(kerbs.offsetPeak <= 0.012, `kerb head travel ≤ 12 mm (got ${(kerbs.offsetPeak * 1000).toFixed(2)} mm)`);
assert.ok(kerbs.peak.y > 0.003, 'kerbs hammer visibly harder than asphalt');
assert.ok(kerbs.peak.wheelJitter > 0.005 && kerbs.peak.wheelJitter <= HEAD_MOTION_TUNING.wheelJitterMax, 'the wheel buzzes on kerbs, within its limit');

const gravel = drive({ seconds: 60, script: constant(35, { surface: 'gravel' }) });
assert.ok(gravel.offsetPeak <= 0.025, `gravel head travel ≤ 25 mm (got ${(gravel.offsetPeak * 1000).toFixed(2)} mm)`);
assert.ok(gravel.peak.y > kerbs.peak.y, 'gravel bounces harder than kerbs');

const grass = drive({ seconds: 60, script: constant(30, { surface: 'grass' }) });
assert.ok(grass.peak.roll > 0.2 * DEG && grass.peak.roll < 1 * DEG, 'grass wallows as a slow roll of about half a degree');

const tow = drive({ seconds: 60, roughness: 0, script: constant(92, { draft: 1 }) });
const clean = drive({ seconds: 60, roughness: 0, script: constant(92, { draft: 0 }) });
assert.ok(tow.rms.yaw > clean.rms.yaw * 2.5, 'the buffet grows in a tow');
assert.ok(tow.peak.x <= 0.003 && tow.peak.yaw <= 0.15 * DEG, 'the buffet stays a nervous flutter');
const cruising = drive({ seconds: 30, roughness: 0, script: constant(40, { draft: 1 }) });
assert.ok(cruising.rms.yaw < tow.rms.yaw * 0.3, 'no buffet at medium speed');

// ── G spring: signs and limits ─────────────────────────────────────────────
function settle(extra, seconds = 3) {
    const head = createHeadMotion(flat, { roughness: 0 });
    const input = { speed: 0, distance: 0, ...extra };
    let out = head.output;
    for (let time = 0; time < seconds; time += 1 / 60) out = head.update(1 / 60, input);
    return { ...out };
}
const leftTurn = settle({ gLat: 30 });
assert.ok(leftTurn.x > 0.012, 'turning left (+gLat, out.ay) throws the head to the right — outward');
assert.ok(leftTurn.roll < 0, 'and tilts it outward (the right side of the view drops)');
const rightTurn = settle({ gLat: -30 });
assert.ok(rightTurn.x < -0.012 && rightTurn.roll > 0, 'a right-hander mirrors it');
const hardLean = settle({ gLat: 60 });
assert.ok(hardLean.x <= HEAD_MOTION_TUNING.leanMax + 1e-9, 'lateral lean saturates at 2.2 cm');
const braking = settle({ gLong: -50 });
assert.ok(braking.z < -0.01 && braking.z >= -HEAD_MOTION_TUNING.nodMax - 1e-9, 'braking nods the head forward, at most 2 cm');
assert.ok(braking.pitch < 0, 'and pitches the view down');
const launch = settle({ gLong: 12 });
assert.ok(launch.z > 0 && launch.z <= HEAD_MOTION_TUNING.squatMax + 1e-9 && launch.pitch > 0, 'acceleration presses the head back a little');

// A chicane flick overshoots once and settles: the neck is a damped spring.
{
    const head = createHeadMotion(flat, { roughness: 0 });
    const input = { speed: 0, distance: 0, gLat: 30 };
    for (let time = 0; time < 2; time += 1 / 60) head.update(1 / 60, input);
    input.gLat = -30;
    let extreme = 0;
    for (let time = 0; time < 2; time += 1 / 60) extreme = Math.min(extreme, head.update(1 / 60, input).x);
    const settled = head.output.x;
    assert.ok(extreme < settled - 0.0005, 'a direction change overshoots');
    assert.ok(extreme > -0.03, 'but stays inside the helmet');
}

// Compressions: the smoothed physics table, dead zone, then a head drop.
{
    const track = { slug: 'dip', count: 100, spacing: 4, vertCurv: new Float32Array(100) };
    const head = createHeadMotion(track, { roughness: 0 });
    const kappa = 15 / (70 * 70); // 15 m/s² at 70 m/s
    track.vertCurv.fill(kappa);
    const input = { speed: 70, distance: 0, trackIndex: 10, along: 0 };
    for (let time = 0; time < 3; time += 1 / 60) head.update(1 / 60, input);
    const drop = head.output.y;
    const expected = -(15 - HEAD_MOTION_TUNING.loadDeadZone) * HEAD_MOTION_TUNING.loadDrop;
    assert.ok(Math.abs(drop - expected) < 0.0005, `a compression drops the head (${drop.toFixed(4)} vs ${expected.toFixed(4)})`);
    track.vertCurv.fill(2.5 / (70 * 70));
    for (let time = 0; time < 3; time += 1 / 60) head.update(1 / 60, input);
    assert.ok(Math.abs(head.output.y) < 1e-4, 'GPS noise below the dead zone does not bob the head');
}
for (const [slug, speed, limit] of [['monza', 90, 0.006], ['spa', 75, 0.02]]) {
    const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
    const track = prepareTrack(data, circuitFor(slug));
    const head = createHeadMotion(track, { roughness: 0 });
    const input = { speed, distance: 0, trackIndex: 0, along: 0 };
    let deepest = 0;
    for (let distance = 0; distance < track.count * track.spacing; distance += speed / 60) {
        input.distance = distance;
        input.trackIndex = Math.floor(distance / track.spacing);
        input.along = distance - input.trackIndex * track.spacing;
        deepest = Math.max(deepest, Math.abs(head.update(1 / 60, input).y));
    }
    assert.ok(deepest < limit, `${slug}: vertical load stays within ${limit * 1000} mm (got ${(deepest * 1000).toFixed(1)})`);
    if (slug === 'spa') assert.ok(deepest > 0.003, 'Spa\'s compressions are felt');
}

// ── Frame-rate invariance: fixed 1/240 s substeps, forcing on that clock ──
const scenarios = {
    asphalt: constant(80),
    kerbs: (input, time) => {
        input.speed = 50;
        input.onKerb = time % 1.7 < 0.5;
    },
    gravel: constant(35, { surface: 'gravel' }),
    grass: constant(30, { surface: 'grass' }),
    corners: (input, time) => {
        input.speed = 60;
        input.gLat = 35 * Math.sin(time * 1.3);
        input.gLong = -30 * Math.max(0, Math.sin(time * 0.7));
    },
    buffet: constant(90, { draft: 1 }),
};
for (const [name, script] of Object.entries(scenarios)) {
    const sixty = drive({ dt: 1 / 60, seconds: 40, script });
    const thirty = drive({ dt: 1 / 30, seconds: 40, script });
    for (const key of ['x', 'y', 'z', 'pitch', 'roll', 'yaw']) {
        const reference = sixty.rms[key];
        if (reference < 1e-6) continue;
        const ratio = thirty.rms[key] / reference;
        assert.ok(Math.abs(ratio - 1) < 0.1, `${name}: ${key} RMS at 30 Hz within 10% of 60 Hz (ratio ${ratio.toFixed(3)})`);
    }
}
// Uneven frame pacing (a 45-75 Hz governor) behaves like 60 Hz.
{
    let flip = false;
    const reference = drive({ dt: 1 / 60, seconds: 40, script: constant(80) });
    const head = createHeadMotion(flat, { roughness: MAX_ROAD_ROUGHNESS });
    const input = { speed: 80, distance: 0 };
    let square = 0;
    let frames = 0;
    let distance = 0;
    for (let time = 0; time < 40;) {
        const dt = (flip = !flip) ? 1 / 45 : 1 / 75;
        time += dt;
        distance = (distance + 80 * dt) % lap;
        input.distance = distance;
        const out = head.update(dt, input);
        if (time < 2) continue;
        square += out.pitch * out.pitch;
        frames++;
    }
    const ratio = Math.sqrt(square / frames) / reference.rms.pitch;
    assert.ok(Math.abs(ratio - 1) < 0.1, `jittery frame pacing keeps the same buzz (ratio ${ratio.toFixed(3)})`);
}

// ── Determinism, scale, robustness ────────────────────────────────────────
{
    const a = drive({ seconds: 10, script: constant(70, { surface: 'gravel' }) });
    const b = drive({ seconds: 10, script: constant(70, { surface: 'gravel' }) });
    assert.deepEqual(a, b, 'the same drive gives the same motion (bumps are fixed in space)');
    const half = drive({ seconds: 10, scale: 0.5, script: constant(70, { surface: 'gravel' }) });
    for (const key of CHANNELS) assert.ok(Math.abs(half.peak[key] - a.peak[key] * 0.5) < 1e-12, `scale 0.5 halves ${key}`);
    const none = drive({ seconds: 10, scale: 0, script: constant(70, { surface: 'gravel', gLat: 30 }) });
    for (const key of CHANNELS) assert.equal(none.peak[key], 0, `scale 0 removes ${key}`);
}
{
    const head = createHeadMotion(flat, { roughness: MAX_ROAD_ROUGHNESS });
    const input = { speed: 80, distance: lap - 20 };
    let peak = 0;
    for (let frame = 0; frame < 120; frame++) {
        input.distance = (input.distance + 80 / 60) % lap; // crosses the start line
        if (frame === 60) input.distance = (input.distance + 2000) % lap; // recovery teleport
        peak = Math.max(peak, Math.abs(head.update(1 / 60, input).pitch));
    }
    assert.ok(peak <= 0.15 * DEG, 'the start line and a teleport cause no spike');
    for (const dt of [NaN, -1, 0, Infinity, 5]) {
        const out = head.update(dt, { speed: NaN, distance: NaN, gLat: Infinity, onKerb: true, surface: 'gravel' });
        for (const key of CHANNELS) assert.ok(Number.isFinite(out[key]), `bad input keeps ${key} finite`);
    }
    head.reset();
    for (const key of CHANNELS) assert.equal(head.output[key], 0, `reset clears ${key}`);
}
{
    // The kerb strike: a jolt on the rising edge even before the profile hammers.
    const head = createHeadMotion(flat, { roughness: 0 });
    const input = { speed: 45, distance: 0, onKerb: false, kerbSide: 1 };
    for (let frame = 0; frame < 60; frame++) head.update(1 / 60, input);
    input.onKerb = true;
    let jolt = 0;
    for (let frame = 0; frame < 6; frame++) jolt = Math.max(jolt, Math.abs(head.update(1 / 60, input).y));
    assert.ok(jolt > 0.002, 'mounting a kerb jolts the head');
}

assert.equal(roadRoughnessFor('monaco'), MAX_ROAD_ROUGHNESS, 'Monaco is the roughest');
assert.ok(roadRoughnessFor('monza') < 1, 'Monza is smooth');
assert.equal(roadRoughnessFor('new-street-track', { streetWalls: true }), 1.4);
assert.equal(roadRoughnessFor(undefined, null), 1);
assert.equal(createHeadMotion(null).roughness, 1, 'a track-less model still works');

// ── Style profiles (camera-modes T3, P3) ──────────────────────────────────
// The neutral profile is the model as it was before the styles, bit for bit:
// FNV-1a over every output double of eight surfaces × 30/60/uneven Hz ×
// scale 1/0.5, recorded from headMotion.js before the change with the X3
// squatPitch retune (0.005) passed as a tuning override.
const NEUTRAL_GOLDEN = Object.freeze({
    asphalt: '2a2f81dc20982955',
    kerbs: 'd7d89e5986c7a930',
    gravel: '9b1f9425debf9ef5',
    grass: '35ff6fe3313f06d1',
    apron: 'b8a5f2b7a8a8334c',
    corners: '7de29ca25562ff58',
    buffet: 'ec6c3385005af02c',
    dips: 'ba65a21e7f777070',
});
{
    assert.equal(HEAD_MOTION_TUNING.squatPitch, 0.005, 'X3: the head squat is 0.005 rad (the chassis squat carries the rest)');
    assert.deepEqual([...HEAD_PROFILE_KEYS], Object.keys(NEUTRAL_HEAD_PROFILE), 'setProfile reads the gains onboardStyle.js defines');
    assert.deepEqual(goldenHashes(() => {}), NEUTRAL_GOLDEN, 'no profile: the pre-style model bit for bit');
    assert.deepEqual(goldenHashes(head => head.setProfile(NEUTRAL_HEAD_PROFILE)), NEUTRAL_GOLDEN, 'the neutral profile: bit for bit');
    assert.deepEqual(goldenHashes(head => {
        head.setProfile(ONBOARD_STYLES.pilot.head);
        head.setProfile(null);
    }), NEUTRAL_GOLDEN, 'setProfile(null) restores neutral');
    assert.deepEqual(goldenHashes(head => head.setProfile({ gMove: NaN, gTilt: -1, buzzMove: Infinity, buzzTilt: '2', windMove: null })), NEUTRAL_GOLDEN,
        'invalid gains fall back to 1');
    assert.notDeepEqual(goldenHashes(head => head.setProfile(ONBOARD_STYLES.broadcast.head)), NEUTRAL_GOLDEN, 'the broadcast profile changes the motion');
}
{
    // reset() (snap, mode change) keeps the style's profile.
    const script = constant(80, { onKerb: false });
    const fresh = drive({ seconds: 5, warmup: 0, profile: ONBOARD_STYLES.broadcast.head, script });
    const again = drive({ seconds: 5, warmup: 0, profile: ONBOARD_STYLES.broadcast.head, script: (input, time, head) => {
        if (time <= 1 / 60 + 1e-9) {
            for (let i = 0; i < 90; i++) head.update(1 / 60, { speed: 40, distance: i, gLat: 20 });
            head.reset();
        }
        script(input, time);
    } });
    assert.deepEqual(again, fresh, 'reset keeps the profile and forgets the motion');
}
const PROFILES = { neutral: null, broadcast: ONBOARD_STYLES.broadcast.head, pilot: ONBOARD_STYLES.pilot.head };
const ratio = (runs, style, key) => runs[style].rms[key] / runs.neutral.rms[key];
const styleReport = [];
for (const [surface, script] of [
    ['asphalt', constant(92)],
    ['kerb', (input, time) => {
        input.speed = 55;
        input.onKerb = time % 2 < 0.6;
    }],
]) {
    const runs = Object.fromEntries(Object.entries(PROFILES).map(([style, profile]) => [style, drive({ seconds: 60, profile, script })]));
    for (const key of ['pitch', 'roll']) {
        const broadcast = ratio(runs, 'broadcast', key);
        assert.ok(broadcast >= 1.25 && broadcast <= 1.35, `broadcast ${surface} ${key} RMS is 1.25–1.35× neutral (${broadcast.toFixed(3)})`);
    }
    for (const key of ['pitch', 'roll', 'yaw']) {
        const pilot = ratio(runs, 'pilot', key);
        assert.ok(pilot >= 0.3 && pilot <= 0.42, `pilot ${surface} ${key} RMS is 0.3–0.42× neutral (${pilot.toFixed(3)})`);
    }
    for (const key of ['x', 'y']) {
        const pilot = ratio(runs, 'pilot', key);
        assert.ok(pilot >= 0.78 && pilot <= 0.9, `pilot ${surface} ${key} RMS is 0.78–0.9× neutral (${pilot.toFixed(3)})`);
    }
    styleReport.push(`${surface}: broadcast pitch/roll ×${ratio(runs, 'broadcast', 'pitch').toFixed(3)}/×${ratio(runs, 'broadcast', 'roll').toFixed(3)}, `
        + `pilot pitch/roll/yaw ×${ratio(runs, 'pilot', 'pitch').toFixed(3)}/×${ratio(runs, 'pilot', 'roll').toFixed(3)}/×${ratio(runs, 'pilot', 'yaw').toFixed(3)}, `
        + `pilot x/y ×${ratio(runs, 'pilot', 'x').toFixed(3)}/×${ratio(runs, 'pilot', 'y').toFixed(3)}`);
    if (surface === 'kerb') {
        const peak = runs.broadcast.offsetPeak;
        assert.ok(peak <= 0.0156 * 1.05, `broadcast kerb head travel ≤ 15.6 mm + 5% (got ${(peak * 1000).toFixed(2)} mm)`);
        styleReport.push(`kerb travel: neutral ${(runs.neutral.offsetPeak * 1000).toFixed(2)} mm, broadcast ${(peak * 1000).toFixed(2)} mm`);
    }
}
for (const profile of Object.values(PROFILES)) {
    for (const script of [constant(35, { surface: 'gravel', gLat: 40, gLong: -45 }), constant(60, { onKerb: true, gLat: -45, draft: 1 })]) {
        const run = drive({ seconds: 20, profile, script });
        assert.ok(run.offsetPeak <= HEAD_MOTION_TUNING.maxOffset + 1e-12, `the head never leaves its ${HEAD_MOTION_TUNING.maxOffset * 1000} mm ball (${(run.offsetPeak * 1000).toFixed(2)} mm)`);
        assert.ok(run.peak.pitch <= HEAD_MOTION_TUNING.maxPitch + 1e-12 && run.peak.roll <= HEAD_MOTION_TUNING.maxRoll + 1e-12 && run.peak.yaw <= HEAD_MOTION_TUNING.maxYaw + 1e-12,
            'nor its rotation budgets');
    }
}
for (const [style, profile] of Object.entries(PROFILES)) {
    if (profile === null) continue;
    for (const [name, script] of Object.entries(scenarios)) {
        const sixty = drive({ dt: 1 / 60, seconds: 40, profile, script });
        const thirty = drive({ dt: 1 / 30, seconds: 40, profile, script });
        for (const key of ['x', 'y', 'z', 'pitch', 'roll', 'yaw']) {
            const reference = sixty.rms[key];
            if (reference < 1e-6) continue;
            const r = thirty.rms[key] / reference;
            assert.ok(Math.abs(r - 1) < 0.1, `${style} ${name}: ${key} RMS at 30 Hz within 10% of 60 Hz (ratio ${r.toFixed(3)})`);
        }
    }
}

// ── Jolt (camera-modes T4): the broadcast camera's rolling-shutter drive ──
/**
 * Per-frame jolt over `seconds`; `kerb(frame, dt)` and `surface` script the
 * contact. Returns the jolt per frame (frame 0 is the first update).
 */
function joltTrace({ dt = 1 / 60, seconds = 2, speed = 60, kerb = () => false, surface = null, scale = 1 }) {
    const head = createHeadMotion(flat, { roughness: 0 });
    const input = { speed, distance: 0, onKerb: false, kerbSide: 1, surface };
    const trace = [];
    for (let frame = 0; frame * dt < seconds - 1e-9; frame++) {
        input.distance = (frame * dt * speed) % lap;
        input.onKerb = kerb(frame, dt);
        trace.push(head.update(dt, input, scale).jolt);
    }
    return trace;
}
{
    // The strike is the frame that ends at t = 1 s, at any rate.
    const strikeAt = dt => Math.round(1 / dt) - 1;
    const single = (frame, dt) => frame === strikeAt(dt);
    const at60 = joltTrace({ kerb: single });
    const hit = strikeAt(1 / 60);
    assert.equal(Math.max(...at60.slice(0, hit)), 0, 'no jolt before the strike');
    assert.ok(at60[hit] >= 0.99, `a single-frame kerb strike at 60 m/s jolts fully (${at60[hit].toFixed(3)})`);
    assert.ok(at60[hit + 27] < 0.05, `and is gone 0.45 s later (${at60[hit + 27].toFixed(4)})`);
    const at50 = joltTrace({ speed: 50, kerb: single });
    assert.ok(Math.abs(Math.max(...at50) - 0.93) <= 0.01, `at 50 m/s smoothstep(25, 55) gives 0.93 (${Math.max(...at50).toFixed(3)})`);
    assert.equal(Math.max(...joltTrace({ speed: 20, kerb: single })), 0, 'below 25 m/s a kerb never jolts the camera');
    assert.equal(Math.max(...joltTrace({ kerb: single, scale: 0 })), 0, 'camera motion 0 removes it');
    const onKerb = joltTrace({ kerb: frame => frame >= 30 });
    assert.ok(Math.min(...onKerb.slice(30)) >= 0.3, `a long kerb holds at least 0.3 (${Math.min(...onKerb.slice(30)).toFixed(3)})`);
    const gravel = joltTrace({ speed: 35, surface: 'gravel' });
    assert.ok(Math.min(...gravel) >= 0.45 - 1e-12, 'gravel holds 0.45 · min(1, v/30)');
    assert.equal(Math.max(...joltTrace({ speed: 90 })), 0, 'asphalt never jolts');
    // 30 vs 60 Hz: the same envelope at the shared frame times.
    const at30 = joltTrace({ dt: 1 / 30, kerb: single });
    let worst = 0;
    for (let frame = 0; frame < at30.length; frame++) {
        worst = Math.max(worst, Math.abs(at30[frame] - at60[frame * 2 + 1]));
    }
    assert.ok(worst <= 0.02, `30 and 60 Hz jolt envelopes agree within 2% (worst ${worst.toFixed(4)})`);
    const head = createHeadMotion(flat, { roughness: 0 });
    head.update(1 / 60, { speed: 60, onKerb: false });
    head.update(1 / 60, { speed: 60, onKerb: true });
    assert.ok(head.output.jolt > 0.9);
    head.reset();
    assert.equal(head.output.jolt, 0, 'reset zeroes the jolt');
    assert.equal(head.update(1 / 60, { speed: 60, onKerb: false }).jolt, 0, 'and it stays at rest');
}

// ── Shift kick (living wheel C): a forward nod on every gear change ──────
/**
 * A parked, road-less head (so every motion is the kick's): kicks `kicks`
 * [time, dir, gear, load] into it and records z and pitch per frame.
 */
function kickTrace({ dt = 1 / 60, seconds = 1.2, kicks = [[0.25, 1, 1, 1]], scale = 1, profile = null, tuning = undefined }) {
    const head = createHeadMotion(flat, { roughness: 0, tuning });
    if (profile !== null) head.setProfile(profile);
    const input = { speed: 0, distance: 0 };
    const trace = [];
    let next = 0;
    for (let frame = 0; frame * dt < seconds - 1e-9; frame++) {
        const time = frame * dt;
        while (next < kicks.length && kicks[next][0] <= time + 1e-9) {
            const [, dir, gear, load] = kicks[next++];
            head.impulseShift(dir, gear, load);
        }
        const out = head.update(dt, input, scale);
        trace.push({ time, z: out.z, pitch: out.pitch, x: out.x, y: out.y, roll: out.roll, yaw: out.yaw });
    }
    return trace;
}
const peakOf = (trace, key, sign = -1) => Math.max(...trace.map(sample => sign * sample[key]));
{
    const gear1 = kickTrace({});
    const peak1 = peakOf(gear1, 'z');
    assert.ok(peak1 >= 0.0012 && peak1 <= 0.0016, `a full-load shift out of first nods the head 1.2–1.6 mm forward (${(peak1 * 1000).toFixed(3)} mm)`);
    assert.ok(gear1.every(sample => sample.x === 0 && sample.y === 0 && sample.roll === 0 && sample.yaw === 0), 'only forward, and the nod');
    assert.ok(peakOf(gear1, 'pitch') > 0, 'forward travel pitches the view down');
    const pitchDeg = peakOf(gear1, 'pitch') / DEG;
    assert.ok(Math.abs(pitchDeg - peak1 * HEAD_MOTION_TUNING.shiftKickPitch / DEG) < 1e-9, `shiftKickPitch rad per m (${pitchDeg.toFixed(3)}°)`);
    const late = gear1.filter(sample => sample.time >= 0.25 + 0.2 - 1e-9);
    assert.ok(Math.max(...late.map(sample => Math.abs(sample.z))) < 0.00005, 'below 0.05 mm by 200 ms');
    assert.ok(gear1.at(-1).z === 0 && gear1.at(-1).pitch === 0, 'then exactly at rest (no denormal tail)');
    const gear7 = peakOf(kickTrace({ kicks: [[0.25, 1, 7, 1]] }), 'z');
    assert.ok(gear7 <= 0.00035 + 1e-12, `a shift out of seventh is small (${(gear7 * 1000).toFixed(3)} mm)`);
    const lifted = peakOf(kickTrace({ kicks: [[0.25, 1, 1, 0.35]] }), 'z');
    assert.ok(Math.abs(lifted / peak1 - 0.35) < 1e-9, 'a part-throttle shift kicks 0.35 as hard');
    const down = peakOf(kickTrace({ kicks: [[0.25, -1, 3, 1]] }), 'z');
    const third = peakOf(kickTrace({ kicks: [[0.25, 1, 3, 1]] }), 'z');
    assert.ok(Math.abs(down / third - HEAD_MOTION_TUNING.shiftKickDown) < 1e-9, 'a downshift kicks 0.3 as hard, forward too');
    for (const [dir, gear] of [[0, 1], [NaN, 1]]) {
        assert.ok(kickTrace({ kicks: [[0.25, dir, gear, 1]] }).every(sample => sample.z === 0), `dir ${dir} is no shift`);
    }
    assert.ok(Math.abs(peakOf(kickTrace({ kicks: [[0.25, 1, 12, 1]] }), 'z') - gear7 / HEAD_MOTION_TUNING.shiftKickGear[6] * HEAD_MOTION_TUNING.shiftKickGear.at(-1)) < 1e-12,
        'gears above the table use its last scale');
    assert.ok(kickTrace({ scale: 0 }).every(sample => sample.z === 0 && sample.pitch === 0), 'camera motion 0 removes it');
    const pilotNod = peakOf(kickTrace({ profile: ONBOARD_STYLES.pilot.head }), 'pitch');
    assert.ok(Math.abs(pilotNod / peakOf(gear1, 'pitch') - ONBOARD_STYLES.pilot.head.gTilt) < 1e-9, 'the pilot eye steadies the nod (× gTilt)');
    // The clamps: ten kicks 70 ms apart, ten in one frame, and a steep nod.
    const train = kickTrace({ seconds: 1.5, kicks: Array.from({ length: 10 }, (_, i) => [0.1 + i * 0.07, 1, 1, 1]) });
    const burst = kickTrace({ kicks: Array.from({ length: 10 }, () => [0.25, 1, 1, 1]) });
    const steep = kickTrace({ kicks: Array.from({ length: 10 }, () => [0.25, 1, 1, 1]), tuning: { shiftKickPitch: 5 } });
    for (const [name, trace] of [['train', train], ['burst', burst], ['steep', steep]]) {
        assert.ok(Math.max(...trace.map(sample => Math.abs(sample.z))) <= HEAD_MOTION_TUNING.shiftKickMax + 1e-12, `${name}: the kick never passes 2 mm`);
        assert.ok(Math.max(...trace.map(sample => Math.abs(sample.pitch))) <= HEAD_MOTION_TUNING.shiftKickMaxPitch + 1e-12, `${name}: nor 0.3°`);
    }
    assert.ok(peakOf(burst, 'z') > HEAD_MOTION_TUNING.shiftKickMax - 1e-9, 'a burst reaches the clamp');
    assert.ok(peakOf(steep, 'pitch') > HEAD_MOTION_TUNING.shiftKickMaxPitch - 1e-9, 'a steep nod reaches its clamp');
    // Frame rates: the kick waits inside a long frame so a 30 Hz screen shows its peak too.
    const peaks = [1 / 30, 1 / 60, 1 / 144].map(dt => peakOf(kickTrace({ dt }), 'z'));
    assert.ok(Math.max(...peaks) / Math.min(...peaks) < 1.05, `30/60/144 Hz peaks within 5% (${peaks.map(p => (p * 1000).toFixed(3)).join(' / ')} mm)`);
    styleReport.push(`shift kick: gear 1 ${(peak1 * 1000).toFixed(3)} mm / ${pitchDeg.toFixed(3)}°, gear 7 ${(gear7 * 1000).toFixed(3)} mm, 30/60/144 Hz ${peaks.map(p => (p * 1000).toFixed(3)).join('/')} mm`);
    // reset (snap) drops a kick in flight and one still waiting.
    const head = createHeadMotion(flat, { roughness: 0 });
    head.update(1 / 60, { speed: 0 });
    head.impulseShift(1, 1, 1);
    head.update(1 / 60, { speed: 0 });
    assert.ok(head.output.z < 0);
    head.impulseShift(1, 1, 1);
    head.reset();
    for (let i = 0; i < 10; i++) assert.equal(head.update(1 / 60, { speed: 0 }).z, 0, 'reset zeroes the kick');
}

// ── Tear-off tug (visor spec F4) ─────────────────────────────────────────
{
    const tug = ({ dt, profile = null, scale = 1 }) => {
        const head = createHeadMotion(flat, { roughness: 0 });
        if (profile !== null) head.setProfile(profile);
        const input = { speed: 0, distance: 0 };
        for (let i = 0; i * dt < 0.2; i++) head.update(dt, input, scale);
        head.impulseTug();
        const extreme = { x: 0, roll: 0, yaw: 0, z: 0 };
        let last = null;
        for (let i = 0; i * dt < 3; i++) {
            last = head.update(dt, input, scale);
            for (const key of ['x', 'roll', 'yaw', 'z']) {
                if (Math.abs(last[key]) > Math.abs(extreme[key])) extreme[key] = last[key];
            }
        }
        return { ...extreme, rest: last.x === 0 && last.roll === 0 && last.yaw === 0 };
    };
    const rates = [1 / 30, 1 / 60, 1 / 144].map(dt => tug({ dt }));
    for (const peak of rates) {
        assert.ok(peak.x < 0 && peak.roll > 0 && peak.yaw < 0, 'the pull: 2 mm left, left ear down, face to the right');
        assert.equal(peak.z, 0, 'no fore-aft');
        assert.ok(Math.abs(peak.x - HEAD_MOTION_TUNING.tugX) < 0.02 * Math.abs(HEAD_MOTION_TUNING.tugX), `x peaks at −2 mm (${(peak.x * 1000).toFixed(3)})`);
        assert.ok(Math.abs(peak.roll - HEAD_MOTION_TUNING.tugRoll) < 0.02 * HEAD_MOTION_TUNING.tugRoll, `roll peaks at 0.4° (${(peak.roll / DEG).toFixed(3)}°)`);
        assert.ok(Math.abs(peak.yaw - HEAD_MOTION_TUNING.tugYaw) < 0.02 * Math.abs(HEAD_MOTION_TUNING.tugYaw), `yaw peaks at −0.3° (${(peak.yaw / DEG).toFixed(3)}°)`);
        assert.ok(peak.rest, 'and settles exactly');
    }
    for (const key of ['x', 'roll', 'yaw']) {
        const values = rates.map(peak => peak[key]);
        assert.ok(Math.max(...values) / Math.min(...values) < 1.01, `${key}: the same peak at 30, 60 and 144 Hz (${values.map(v => v.toExponential(4)).join(' / ')})`);
    }
    const pilot = tug({ dt: 1 / 60, profile: ONBOARD_STYLES.pilot.head });
    assert.ok(Math.abs(pilot.roll / rates[1].roll - ONBOARD_STYLES.pilot.head.gTilt) < 1e-9 && Math.abs(pilot.x - rates[1].x) < 1e-15, 'rotations × gTilt, the sway as is');
    const half = tug({ dt: 1 / 60, scale: 0.5 });
    assert.ok(Math.abs(half.x / rates[1].x - 0.5) < 1e-12, 'scaled with the rest of the head');
    styleReport.push(`tug: x ${(rates[1].x * 1000).toFixed(3)} mm, roll ${(rates[1].roll / DEG).toFixed(3)}°, yaw ${(rates[1].yaw / DEG).toFixed(3)}°`);
}

// ── Per-frame cost: no allocations, a few µs ─────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
    assert.ok(clean < 4, `update with a profile, kicks and tugs allocates ${clean.toFixed(1)} B/call`);
    const frame = probeFrame(false);
    for (let i = 0; i < 20000; i++) frame(i);
    const started = process.hrtime.bigint();
    const calls = 100000;
    for (let i = 0; i < calls; i++) frame(i);
    const micro = Number(process.hrtime.bigint() - started) / 1000 / calls;
    styleReport.push(`update ${micro.toFixed(2)} µs/frame on a kerb with kicks (${clean.toFixed(2)} B/call)`);
}

console.log(`  ${styleReport.join('\n  ')}`);
console.log('Head motion: budgets, G spring signs, compressions, 30/60 Hz invariance, determinism and robustness, style profiles (neutral bit-identical), jolt, shift kick, tear-off tug, no allocations — OK.');

/**
 * FNV-1a (64-bit) of every output double, per surface, over 30 Hz, 60 Hz
 * and an uneven 45/75/144 Hz cadence at scale 1 and 0.5, with a teleport.
 * `configure(head)` runs on each fresh model.
 *
 * @param {(head: import('../../resources/js/game/headMotion.js').HeadMotion) => void} configure
 * @returns {Record<string, string>}
 */
function goldenHashes(configure) {
    const dip = { slug: 'dip', count: 400, spacing: 4, vertCurv: new Float32Array(400) };
    for (let i = 0; i < 400; i++) dip.vertCurv[i] = 0.004 * Math.sin(i / 9);
    const scenes = {
        asphalt: { track: flat, roughness: 1.6, script: input => { input.speed = 92; } },
        kerbs: { track: flat, roughness: 1, script: (input, t) => { input.speed = 55; input.onKerb = t % 2 < 0.6; input.kerbSide = t % 4 < 2 ? 1 : -1; } },
        gravel: { track: flat, roughness: 1, script: input => { input.speed = 35; input.surface = 'gravel'; } },
        grass: { track: flat, roughness: 1, script: input => { input.speed = 30; input.surface = 'grass'; } },
        apron: { track: flat, roughness: 1.2, script: input => { input.speed = 50; input.surface = 'asphalt'; } },
        corners: { track: flat, roughness: 1, script: (input, t) => { input.speed = 60; input.gLat = 35 * Math.sin(t * 1.3); input.gLong = 12 * Math.sin(t * 0.9) - 30 * Math.max(0, Math.sin(t * 0.7)); } },
        buffet: { track: flat, roughness: 0.8, script: (input, t) => { input.speed = 90; input.draft = 0.5 + 0.5 * Math.sin(t); } },
        dips: { track: dip, roughness: 1, script: (input, t) => { input.speed = 70 + 10 * Math.sin(t); input.gLong = 5; } },
    };
    const view = new DataView(new ArrayBuffer(8));
    const out = {};
    for (const [name, { track, roughness, script }] of Object.entries(scenes)) {
        let hash = 0xcbf29ce484222325n;
        for (const dts of [[1 / 60], [1 / 30], [1 / 45, 1 / 75, 1 / 144]]) {
            for (const scale of [1, 0.5]) {
                const head = createHeadMotion(track, { roughness });
                configure(head);
                const length = track.count * track.spacing;
                const input = { speed: 0, distance: 0, trackIndex: 0, along: 0, gLong: 0, gLat: 0, onKerb: false, kerbSide: 1, surface: null, draft: 0 };
                let distance = 0;
                let time = 0;
                for (let frame = 0; time < 12; frame++) {
                    const dt = dts[frame % dts.length];
                    time += dt;
                    script(input, time);
                    distance = (distance + Math.abs(input.speed) * dt) % length;
                    if (frame === 400) distance = (distance + 900) % length; // a teleport
                    input.distance = distance;
                    input.trackIndex = Math.floor(distance / track.spacing);
                    input.along = distance - input.trackIndex * track.spacing;
                    const o = head.update(dt, input, scale);
                    for (const key of CHANNELS) {
                        view.setFloat64(0, o[key]);
                        for (let i = 0; i < 8; i++) {
                            hash ^= BigInt(view.getUint8(i));
                            hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
                        }
                    }
                }
            }
        }
        out[name] = hash.toString(16).padStart(16, '0');
    }
    return out;
}

/**
 * The per-frame use Game makes of the model (broadcast profile, a kerb every
 * two seconds, a shift every 0.5 s, a tear-off every 4 s), for the
 * allocation probe and the timing.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const track = { slug: 'probe', count: 1500, spacing: 4, vertCurv: new Float32Array(1500) };
    const head = createHeadMotion(track, { roughness: 1.6 });
    head.setProfile(ONBOARD_STYLES.broadcast.head);
    const input = { speed: 70, distance: 0, trackIndex: 0, along: 0, gLong: 3, gLat: 12, onKerb: false, kerbSide: 1, surface: null, draft: 0.4 };
    const sink = new Float64Array(1);
    const kept = new Array(64).fill(null);
    return i => {
        input.distance = (i * 70 / 60) % 6000;
        input.trackIndex = Math.floor(input.distance / 4);
        input.along = input.distance - input.trackIndex * 4;
        input.onKerb = i % 120 < 30;
        if (i % 30 === 0) head.impulseShift(1, 1 + (i % 7), 1);
        if (i % 240 === 0) head.impulseTug();
        sink[0] += head.update(1 / 60, input, 1).jolt;
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}
