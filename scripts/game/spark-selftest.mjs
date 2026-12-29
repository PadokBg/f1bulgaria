/**
 * Ultra U2 titanium sparks (car-ahead spec 1.1–1.7), particles.js with
 * visualsV2 off the rescue tier:
 *   - the trail: at 80 m/s a chip dies 3–13.5 m behind its spawn point in
 *     the car's frame (exactly extrapolated over its last partial frame),
 *     the same at 30, 60 and 144 Hz (means within 3%);
 *   - a JS mirror of the streak builder (the GLSL in VERTEX_STREAK, held to
 *     it by source checks): the head is the particle, the tail trails along
 *     the velocity relative to the camera, the length is capped at
 *     uMaxStreakPx, the lens fade zeroes a chip nearer than 0.6 m, a tail
 *     behind the eye is clamped in front of it, a collapsed quad stays
 *     collapsed;
 *   - a camera cut (a chase → onboard switch, a 6 m jump) makes no streak
 *     longer than 0.05·height when the velocity is held (and would, without);
 *   - a lap-1 T1 pile-up (six cars bursting 0.1 s apart: the player and two
 *     heroes ×6, three others ×3) never overwrites a hero's chip younger than
 *     half its life; the spawn budget keeps the others out past 85%;
 *   - uploads while sparking: one range per attribute, ≤ 31 KB a frame on
 *     desktop, ≤ 8 KB on phones; the pool's live window is the only one sent;
 *   - the straight's trickle comes as spurts of 8–15 chips from one spot at
 *     its mean count (a fifth in the wet), in a wide cone (lateral σ ≈ 5.5
 *     m/s, up 1–5 m/s); the brake burst keeps the narrow one (step 6 r2);
 *   - the player's plank sparks are off onboard (wall scrapes stay); the
 *     phone's sparks-only emitter fires only as the rank-0 hero, at half
 *     density; flicker-safe halves the burst; micro-bursts on H/U only;
 *   - the rescue tier and visualsV2 off keep today's spark pool and program;
 *   - emit + update allocate nothing per frame;
 *   - GPU: the streak program draws its projected length, the rigid alpha
 *     only on composer tiers, and a real 4.5 cm chip reads at 20 m (no age
 *     erosion: it keeps its energy, 1/d², at any size).
 *
 *   node scripts/game/spark-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import {
    CAMERA_MOTION_MAX, FRAGMENT_SPARK, PRESET, ParticleEffects, SPARKS_V2, VERTEX_STREAK,
} from '../../resources/js/game/particles.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { P26_BOUNDS, P26_LAMP_CENTROIDS } from './fixtures/p26-measured.mjs';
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

const RATES = [30, 60, 144];
/**
 * The „Падок P26" car as a rig carries it: its descriptors from the shipped
 * contract (carContract.generated.js, the GLB's extras.padok) with the LOD0
 * lamp centroids and AABB carModel measures on padok-car.glb
 * (fixtures/p26-measured.mjs, held to the GLB by car-descriptors-selftest),
 * and its axles (|x| of the hubs) for the emitters' axle fallback.
 */
const P26 = padokDescriptors(PADOK_CAR_CONTRACT, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS });
const P26_AXLES = {
    front: { x: P26.wheels.fl.hub[0], y: P26.wheels.fl.hub[1], z: P26.wheels.fl.hub[2], radius: P26.wheels.fl.radius },
    rear: { x: P26.wheels.rl.hub[0], y: P26.wheels.rl.hub[1], z: P26.wheels.rl.hub[2], radius: P26.wheels.rl.radius },
};
const SURFACE = { height: 0, gradient: 0, bank: 0 };
const SIM = { offSurface: null, onKerb: false };
const INPUT = { brake: 0, throttle: 1 };

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 3000 });
    process.exit(0);
}

/** A desktop High game's particles (tier H: micro-bursts, rigid alpha). */
function effectsFor({ lowPower = false, tier = 'H', visualsV2 = true } = {}) {
    const quality = { particles: 1, shadows: tier === 'R' ? 'off' : 'high', postFx: tier !== 'L', ao: tier === 'U' };
    return new ParticleEffects(new THREE.Scene(), { lowPower, quality, visualsV2, renderTier: tier });
}

// ── The trail ────────────────────────────────────────────────────────────
/**
 * One car at `speed` straight down +Z for `seconds`; every chip's trail:
 * where it dies relative to the car, minus where it was born, extrapolated
 * exactly (the pool's own integration) over the life it had left.
 */
function trails(hz, speed = 80, seconds = 8) {
    const effects = effectsFor();
    const pool = effects.sparks;
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const state = { x: 0, z: 0, heading: 0, vForward: speed, yawRate: 0, slip: 0 };
    const born = new Float64Array(pool.capacity * 3);
    const last = new Float64Array(pool.capacity * 8);
    const chip = new Uint8Array(pool.capacity);
    const spawnFrom = pool.spawnFrom.bind(pool);
    pool.spawnFrom = (s, preset) => {
        const i = pool.head;
        spawnFrom(s, preset);
        born[i * 3] = s[0];
        born[i * 3 + 1] = s[1];
        born[i * 3 + 2] = s[2] - state.z;
        last[i * 8 + 7] = -1;
        // Micro-burst fragments are not chips: their trail is their parent's.
        chip[i] = preset === PRESET.sparkV2 ? 1 : 0;
    };
    const lengths = [];
    const dt = 1 / hz;
    for (let frame = 0; frame < seconds * hz; frame++) {
        state.z += speed * dt;
        emitter.emit(dt, state, SURFACE, SIM, INPUT, undefined);
        const alive = new Uint8Array(pool.capacity);
        for (let i = 0; i < pool.capacity; i++) alive[i] = pool.life[i] > 0 ? 1 : 0;
        effects.tick(dt);
        for (let i = 0; i < pool.capacity; i++) {
            if (alive[i] && chip[i] && pool.life[i] <= 0 && last[i * 8 + 7] >= 0) {
                // Died this frame: the last live state, carried to the end of its life.
                const remaining = last[i * 8 + 7];
                const k = pool.drag[i];
                const e = Math.exp(-k * remaining);
                const reach = (1 - e) / k;
                const air = [pool.airX[i], pool.airY[i] - pool.gravity[i] / k, pool.airZ[i]];
                const end = [0, 1, 2].map((c) => last[i * 8 + c] + air[c] * remaining + (last[i * 8 + 3 + c] - air[c]) * reach);
                // The last record is a tick after the car's move of that frame: the car stood at this frame's z then.
                const carZ = state.z + speed * remaining;
                const rel = [end[0] - born[i * 3], end[1] - born[i * 3 + 1], end[2] - carZ - born[i * 3 + 2]];
                lengths.push(Math.hypot(...rel));
            }
        }
        for (let i = 0; i < pool.capacity; i++) {
            if (pool.life[i] > 0) {
                for (let c = 0; c < 3; c++) {
                    last[i * 8 + c] = pool.positions[i * 3 + c];
                    last[i * 8 + 3 + c] = pool.velocities[i * 3 + c];
                }
                last[i * 8 + 7] = pool.life[i];
            }
        }
    }
    lengths.sort((a, b) => a - b);
    return { lengths, mean: lengths.reduce((a, b) => a + b, 0) / lengths.length };
}

/**
 * The same chips (spawn records captured from an emitter) flown at `hz`
 * in the car's frame (the car at 80 m/s): each chip's trail, by index.
 */
function replayedTrails(records, hz, speed = 80) {
    const effects = effectsFor({ tier: 'M' });
    const pool = effects.sparks;
    const dt = 1 / hz;
    const out = [];
    for (const record of records) {
        pool.scratch.set(record.subarray(0, pool.scratch.length));
        const i = pool.head;
        pool.spawnFrom(pool.scratch, PRESET.sparkV2);
        pool.life[i] = record[20];
        pool.maxLife[i] = record[20];
        let t = 0;
        let last = null;
        while (pool.life[i] > 0) {
            last = [pool.positions[i * 3], pool.positions[i * 3 + 1], pool.positions[i * 3 + 2], pool.velocities[i * 3], pool.velocities[i * 3 + 1], pool.velocities[i * 3 + 2], pool.life[i], t];
            pool.update(dt);
            t += dt;
        }
        const [x, y, z, vx, vy, vz, remaining, time] = last;
        const k = pool.drag[i];
        const e = Math.exp(-k * remaining);
        const reach = (1 - e) / k;
        const air = [pool.airX[i], pool.airY[i] - pool.gravity[i] / k, pool.airZ[i]];
        const end = [x + air[0] * remaining + (vx - air[0]) * reach, y + air[1] * remaining + (vy - air[1]) * reach, z + air[2] * remaining + (vz - air[2]) * reach];
        const carZ = speed * (time + remaining);
        out.push(Math.hypot(end[0] - record[0], end[1] - record[1], end[2] - carZ - record[2]));
    }
    return out;
}

check('trail at 80 m/s: every chip dies 3–13.5 m behind its spawn point in the car\'s frame (mean ≈ 8 m); the same chips at 30/60/144 Hz agree (means within 3%)', () => {
    // 10 s: the trickle comes in spurts of 8–15 chips (step 6 r2), so 8 s left the last spurt alive at the end.
    const runs = RATES.map((hz) => trails(hz, 80, 10));
    for (const [k, run] of runs.entries()) {
        const { lengths, mean } = run;
        console.log(`  ${RATES[k]} Hz: ${lengths.length} chips, ${lengths[0].toFixed(2)}–${lengths.at(-1).toFixed(2)} m, mean ${mean.toFixed(2)} m, median ${lengths[lengths.length >> 1].toFixed(2)} m`);
        assert.ok(lengths.length > 100, 'sparks at 80 m/s');
        assert.ok(lengths[0] >= 3 && lengths.at(-1) <= 13.5, `trail range ${lengths[0].toFixed(2)}–${lengths.at(-1).toFixed(2)} m`);
    }
    // The same 150 chips at each rate (the car's frame at spawn: z relative to the car, the car at z 0).
    const effects = effectsFor({ tier: 'M' });
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const records = [];
    const spawnFrom = effects.sparks.spawnFrom.bind(effects.sparks);
    const state = { x: 0, z: 0, heading: 0, vForward: 80, yawRate: 0, slip: 0 };
    effects.sparks.spawnFrom = (scratch, preset) => {
        const i = effects.sparks.head;
        spawnFrom(scratch, preset);
        const record = new Float64Array(21);
        record.set(scratch);
        record[2] -= state.z;
        record[20] = effects.sparks.life[i];
        records.push(record);
    };
    while (records.length < 150) {
        state.z += 80 / 60;
        emitter.emit(1 / 60, state, SURFACE, SIM, INPUT, undefined);
    }
    const replays = RATES.map((hz) => replayedTrails(records, hz));
    const means = replays.map((lengths) => lengths.reduce((a, b) => a + b, 0) / lengths.length);
    let worst = 0;
    for (let c = 0; c < records.length; c++) {
        worst = Math.max(worst, Math.abs(replays[0][c] - replays[2][c]), Math.abs(replays[1][c] - replays[2][c]));
    }
    console.log(`  the same 150 chips: means ${means.map((m) => m.toFixed(3)).join(' / ')} m at 30/60/144 Hz, worst chip ${worst.toFixed(3)} m apart`);
    assert.ok(Math.max(...means) / Math.min(...means) < 1.03, `means ${means.map((m) => m.toFixed(2)).join(' / ')}`);
});

// ── The streak builder, mirrored ────────────────────────────────────────
const smoothstep = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
};

/**
 * VERTEX_STREAK's kind-1 block in JS: the streak's head and tail on screen
 * (px from the centre), its width, length and the alpha factor, for a chip
 * at world `position` with world velocity `velocity`.
 */
function streak({ camera, position, velocity, camVel, exposure, size = 0.045, height = 1080, width = 1920, minPixels = 1.5 }) {
    const view = new THREE.Vector3(...position).applyMatrix4(camera.matrixWorldInverse);
    const dist = Math.max(0.05, -view.z);
    const pixelScale = camera.projectionMatrix.elements[5] * height * 0.5;
    const minSize = (minPixels * dist) / pixelScale;
    const drawSize = Math.max(size, minSize);
    const rel = new THREE.Vector3(...velocity).sub(new THREE.Vector3(...camVel)).transformDirection(camera.matrixWorldInverse)
        .multiplyScalar(new THREE.Vector3(...velocity).sub(new THREE.Vector3(...camVel)).length());
    const head = view.clone();
    let tail = head.clone().sub(rel.multiplyScalar(exposure));
    if (tail.z > -0.05) {
        const t = Math.min(1, Math.max(0, (-0.05 - head.z) / Math.max(tail.z - head.z, 1e-6)));
        tail = head.clone().lerp(tail, t);
    }
    const project = (p) => {
        const clip = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(camera.projectionMatrix);
        return [clip.x / clip.w * width / 2, clip.y / clip.w * height / 2, clip.w];
    };
    const sh = project(head);
    let st = project(tail);
    let d = [sh[0] - st[0], sh[1] - st[1]];
    let len = Math.hypot(...d);
    const maxPx = 0.2 * height;
    if (len > maxPx) {
        st = [sh[0] - d[0] * (maxPx / len), sh[1] - d[1] * (maxPx / len), st[2]];
        d = [sh[0] - st[0], sh[1] - st[1]];
        len = maxPx;
    }
    const w = drawSize > 0 ? Math.max((drawSize * pixelScale) / dist, minPixels) : 0;
    const alpha = Math.min(1, Math.max(0.3, Math.sqrt(w / (w + len + 1e-6)))) * smoothstep(0.6, 1.6, dist) * (w > 1e-6 ? 1 : 0);
    return { head: sh, tail: st, len, w, alpha, tailZ: tail.z, headZ: head.z };
}

function followCamera(z = 0) {
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.0, z);
    camera.lookAt(0, 0.8, z + 50);
    camera.updateMatrixWorld(true);
    return camera;
}

check('the streak builder (JS mirror of VERTEX_STREAK): head at the chip, tail along the relative velocity, capped at 0.2·height, lens fade, tail clamped in front of the eye', () => {
    // The GLSL the mirror follows, line for line.
    for (const line of [
        'vec3 tail = head - mat3(viewMatrix) * (aVel - uCamVel) * uExposure;',
        'if (tail.z > -0.05) tail = mix(head, tail, clamp((-0.05 - head.z) / max(tail.z - head.z, 1e-6), 0.0, 1.0));',
        'if (len > uMaxStreakPx) {',
        'float w = drawSize > 0.0 ? max(drawSize * uPixelScale / dist, uMinPixels) : 0.0;',
        'vAlpha *= clamp(sqrt(w / (w + len + 1e-6)), 0.3, 1.0) * smoothstep(0.6, 1.6, dist) * step(1e-6, w);',
        'vec4 clip = corner.x > 0.0 ? ch : ct;',
    ]) {
        assert.ok(VERTEX_STREAK.includes(line), `VERTEX_STREAK: ${line}`);
    }
    assert.ok(VERTEX_STREAK.includes('offset = vec2(0.0);'), 'a kind-1 quad stays on the particle (mvPosition is the head)');
    const camera = followCamera();
    // A chip 8 m ahead and 2 m aside moving 36 m/s forward, the camera at 80 m/s: it closes at 44 m/s
    // (straight ahead the same chip is a dot: it moves along the line of sight).
    const s = streak({ camera, position: [2, 0.3, 8], velocity: [0, 1, 36], camVel: [0, 0, 80], exposure: 1 / 240 });
    assert.ok(s.tail[1] < s.head[1] || s.len > 0, 'a streak');
    assert.ok(s.tailZ < s.headZ, 'the tail is farther: closing on the camera, the chip was farther when the shutter opened');
    assert.ok(Math.abs(s.tailZ - s.headZ - -44 / 240) < 1e-3, 'by the relative speed over the shutter (44 m/s × 1/240 s)');
    assert.ok(s.len > 1 && s.len < 0.2 * 1080, `length ${s.len.toFixed(1)} px`);
    // The cap.
    const long = streak({ camera, position: [3, 0.3, 4], velocity: [0, 0, -80], camVel: [0, 0, 80], exposure: 1 / 30 });
    assert.ok(Math.abs(long.len - 0.2 * 1080) < 1e-6, `capped at 0.2·height: ${long.len}`);
    // The lens fade: nothing nearer than 0.6 m.
    const lens = streak({ camera, position: [0, 0.95, 0.5], velocity: [0, 0, 0], camVel: [0, 0, 80], exposure: 1 / 240 });
    assert.equal(lens.alpha, 0, 'a chip 0.5 m from the eye is gone');
    // A tail that would pass behind the eye is cut at the near plane, not collapsed: a chip 1.5 m
    // ahead and 0.4 m aside moving away at 80 m/s was 2.7 m nearer when a 1/30 s shutter opened,
    // so its tail crosses z = -0.05 and stops there; the streak keeps its length up to the plane.
    const behind = streak({ camera, position: [0.4, 0.8, 1.5], velocity: [0, 0, 80], camVel: [0, 0, 0], exposure: 1 / 30 });
    assert.ok(Math.abs(behind.tailZ - -0.05) < 1e-6, `the tail stops on the plane: z ${behind.tailZ}`);
    assert.ok(behind.headZ < -1, `the head stays at the chip: z ${behind.headZ}`);
    assert.ok(behind.len > 10, `a streak, not a dot: ${behind.len.toFixed(1)} px`);
    // Closing on the eye the tail lies farther, so the clamp never touches it.
    const closing = streak({ camera, position: [0, 0.8, 1.2], velocity: [0, 0, -300], camVel: [0, 0, 0], exposure: 1 / 30 });
    assert.ok(closing.tailZ < closing.headZ, `tail z ${closing.tailZ}`);
    // A collapsed quad (the near cull's drawSize 0) draws nothing.
    const collapsed = streak({ camera, position: [0, 0.5, 10], velocity: [0, 0, 0], camVel: [0, 0, 80], exposure: 1 / 240, size: 0, minPixels: 0 });
    assert.equal(collapsed.alpha, 0);
    // Longer smears spread the same light: alpha never under 0.3 of the dot's.
    assert.ok(long.alpha >= 0.3 && s.alpha <= 1);
});

check('a camera cut (a 6 m jump) makes no streak > 0.05·height when the velocity is held; unheld, the spike would', () => {
    const effects = effectsFor();
    const pool = effects.sparks;
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const state = { x: 0, z: 30, heading: 0, vForward: 85, yawRate: 0, slip: 0 };
    const dt = 1 / 60;
    const camera = followCamera(0);
    let camZ = 0;
    let camX = 0;
    let cut = 0;
    const height = 1080;
    let worstHeld = 0;
    let worstUnheld = 0;
    for (let frame = 0; frame < 120; frame++) {
        state.z += 85 * dt;
        // A TV-style cut: the camera jumps 6 m aside (a 360 m/s spike in Δpos/dt).
        const jump = frame === 90 ? 6 : 0;
        if (jump) cut++;
        const previous = camZ;
        const previousX = camX;
        camZ += 85 * dt;
        camX += jump;
        camera.position.set(camX, 1.0, camZ);
        camera.lookAt(camX * 0.5, 0.8, camZ + 50);
        camera.updateMatrixWorld(true);
        // Game's feed: Δpos/dt, with the cut serial; the night shutter (the longest streaks).
        effects.setCameraMotion((camX - previousX) / dt, 0, (camZ - previous) / dt, cut, 1 / 100);
        emitter.emit(dt, state, SURFACE, SIM, { brake: 0, throttle: 1 }, undefined);
        effects.update(dt, camera);
        if (frame >= 90 && frame <= 92) {
            const held = effects.streakUniforms.uCamVel.value;
            assert.ok(held.length() <= CAMERA_MOTION_MAX + 1e-9, 'clamped to 120 m/s');
            for (let i = 0; i < pool.capacity; i++) {
                if (pool.life[i] <= 0) continue;
                const position = [pool.positions[i * 3], pool.positions[i * 3 + 1], pool.positions[i * 3 + 2]];
                const velocity = [pool.velocities[i * 3], pool.velocities[i * 3 + 1], pool.velocities[i * 3 + 2]];
                const shutter = effects.streakUniforms.uExposure.value;
                const a = streak({ camera, position, velocity, camVel: held.toArray(), exposure: shutter, height });
                // The control: the raw Δpos/dt spike, neither held nor clamped.
                const raw = new THREE.Vector3((camX - previousX) / dt, 0, (camZ - previous) / dt);
                const b = streak({ camera, position, velocity, camVel: raw.toArray(), exposure: shutter, height });
                if (a.alpha > 0) worstHeld = Math.max(worstHeld, a.len);
                if (b.alpha > 0) worstUnheld = Math.max(worstUnheld, b.len);
            }
        }
    }
    console.log(`  worst streak at the cut: held ${worstHeld.toFixed(1)} px, unheld ${worstUnheld.toFixed(1)} px (limit ${0.05 * height} px)`);
    assert.ok(worstHeld <= 0.05 * height, `held: ${worstHeld.toFixed(1)} px`);
    assert.ok(worstUnheld > 0.05 * height, 'the control: the raw spike (neither held nor clamped) would have smeared');
});

// ── The T1 pile-up ─────────────────────────────────────────────────────────
/**
 * Six cars bunched at 85 m/s brake hard 0.1 s apart (the ×6/×3 bursts),
 * wall scrapes on two, at `hz`; reports hero overwrites and the peak upload.
 */
function pileUp(hz, { lowPower = false } = {}) {
    const effects = effectsFor({ lowPower });
    const pool = effects.sparks;
    const cars = [];
    for (let i = 0; i < 6; i++) {
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: i === 0 });
        emitter.hero[0] = i === 1 || i === 2 ? 1 : 0;
        emitter.hero[1] = i === 1 ? 0 : i === 2 ? 1 : -1;
        cars.push({ emitter, hero: i <= 2, state: { x: (i % 2) * 2.5 - 1.25, z: Math.floor(i / 2) * 8, heading: 0, vForward: 85, yawRate: 0, slip: 0 } });
    }
    const owner = new Int8Array(pool.capacity).fill(-1);
    let current = -1;
    const stats = { overwrites: 0, heroYoung: 0, spawns: 0, peakAlive: 0, peakBytes: 0, ranges: 0 };
    const spawnFrom = pool.spawnFrom.bind(pool);
    pool.spawnFrom = (s, preset) => {
        const i = pool.head;
        if (pool.life[i] > 0) {
            stats.overwrites++;
            const age = 1 - pool.life[i] / pool.maxLife[i];
            if (owner[i] >= 0 && cars[owner[i]].hero && age < 0.5) stats.heroYoung++;
        }
        spawnFrom(s, preset);
        owner[i] = current;
        stats.spawns++;
    };
    const camera = followCamera(-12);
    const dt = 1 / hz;
    for (let frame = 0; frame < 2 * hz; frame++) {
        const t = frame * dt;
        for (const [k, car] of cars.entries()) {
            car.state.z += car.state.vForward * dt;
            // Hard on the brakes from t = 0.2 s, one car every 0.1 s.
            const braking = t >= 0.2 + 0.1 * k;
            const out = braking && k >= 4 ? { wallHit: { nx: 1, nz: 0, impulse: 6 } } : undefined;
            current = k;
            car.emitter.emit(dt, car.state, SURFACE, SIM, braking ? { brake: 1, throttle: 0 } : INPUT, out);
            if (braking) car.state.vForward = Math.max(55, car.state.vForward - 45 * dt);
        }
        current = -1;
        camera.position.z += 85 * dt;
        camera.updateMatrixWorld(true);
        effects.update(dt, camera);
        stats.peakAlive = Math.max(stats.peakAlive, pool.alive);
        // What the renderer would upload now: the ranges (or the whole buffers), then it acknowledges.
        let bytes = 0;
        for (const slot of [0, 1, 2]) {
            const range = pool.ranges[slot];
            const size = [3, 3, 4][slot];
            bytes += (range.length === 0 ? pool.capacity * size : range[0].count) * 4;
            stats.ranges = Math.max(stats.ranges, range.length);
        }
        pool.uploaded = true;
        stats.peakBytes = Math.max(stats.peakBytes, bytes);
    }
    return { ...stats, capacity: pool.capacity };
}

check('lap-1 T1 pile-up (6 cars bursting 0.1 s apart): no hero chip younger than half its life is overwritten; ≤ 31 KB a frame desktop, ≤ 8 KB phone; one range each (30/60/144 Hz)', () => {
    for (const hz of RATES) {
        const run = pileUp(hz);
        console.log(`  ${hz} Hz: ${run.spawns} chips, peak ${run.peakAlive}/${run.capacity} alive, ${run.overwrites} overwritten alive (${run.heroYoung} young hero chips), peak upload ${(run.peakBytes / 1024).toFixed(1)} KB`);
        assert.equal(run.capacity, SPARKS_V2.capacity);
        assert.equal(run.heroYoung, 0, 'no young hero chip lost');
        assert.ok(run.peakBytes <= 31 * 1024, `upload ${run.peakBytes} B`);
        assert.ok(run.ranges <= 1, 'one range per attribute');
    }
    const phone = pileUp(30, { lowPower: true });
    console.log(`  phone 30 Hz: peak ${phone.peakAlive}/${phone.capacity}, upload ${(phone.peakBytes / 1024).toFixed(1)} KB`);
    assert.equal(phone.capacity, SPARKS_V2.phoneCapacity);
    assert.ok(phone.peakBytes <= 8 * 1024, `phone upload ${phone.peakBytes} B`);
});

check('the live window: a few chips upload a few items, not the pool', () => {
    const effects = effectsFor();
    const pool = effects.sparks;
    pool.uploaded = true;
    const s = pool.scratch;
    s.fill(0);
    s[1] = 0.3; s[6] = 0.04; s[7] = 1; s[8] = 3; s[12] = 0;
    for (let k = 0; k < 5; k++) pool.spawnFrom(s, PRESET.sparkV2);
    effects.tick(1 / 60);
    const range = pool.ranges[0];
    assert.equal(range.length, 1, 'a range, not the whole buffer');
    assert.equal(range[0].count, 5 * 3, `five items (${range[0].count / 3})`);
    assert.equal(pool.mesh.geometry.attributes.aPos.updateRanges, range, 'three reads the holder');
});

check('the player\'s plank sparks are off onboard (wall scrapes stay); a phone rival\'s sparks-only emitter fires only as the rank-0 hero; flicker-safe halves the burst', () => {
    const count = ({ onboard = false, ownCar = true, sparksOnly = false, rank = -1, weight = 0, flickerSafe = false, wall = false, lowPower = false, brake = false, frames = 60 }) => {
        const effects = effectsFor({ lowPower });
        effects.setOnboard(onboard);
        effects.setFlickerSafe(flickerSafe);
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar, sparksOnly });
        emitter.hero[0] = weight;
        emitter.hero[1] = rank;
        let spawns = 0;
        const spawnFrom = effects.sparks.spawnFrom.bind(effects.sparks);
        effects.sparks.spawnFrom = (s, preset) => {
            spawns++;
            spawnFrom(s, preset);
        };
        const state = { x: 0, z: 0, heading: 0, vForward: 85, yawRate: 0, slip: 0 };
        for (let frame = 0; frame < frames; frame++) {
            state.z += 85 / 60;
            emitter.emit(1 / 60, state, SURFACE, SIM, brake ? { brake: 1, throttle: 0 } : INPUT, wall ? { wallHit: { nx: 1, nz: 0, impulse: 3 } } : undefined);
            if (brake) state.vForward = Math.max(60, state.vForward - 0.5);
            effects.tick(1 / 60);
        }
        return spawns;
    };
    // 3 s: the straight's trickle comes in spurts of 8–15 chips (step 6 r2), about 22 chips a second at 85 m/s.
    assert.ok(count({ frames: 180 }) > 30, 'chase: the player\'s plank sparks');
    assert.equal(count({ onboard: true, frames: 180 }), 0, 'onboard: none');
    assert.ok(count({ onboard: true, wall: true }) > 50, 'onboard: the wall scrape stays');
    assert.equal(count({ ownCar: false, sparksOnly: true, lowPower: true, rank: 1, weight: 1 }), 0, 'phone: rank 1 makes none');
    // Under braking (the burst): the straight's trickle is too few chips to read a density from (step 6 halved it).
    const rank0 = count({ ownCar: false, sparksOnly: true, lowPower: true, rank: 0, weight: 1, brake: true });
    const full = count({ ownCar: false, lowPower: true, weight: 1, rank: 0, brake: true });
    assert.ok(rank0 > 0 && Math.abs(rank0 / full - SPARKS_V2.phoneDensity) < 0.15, `phone rank 0 at half density: ${rank0} vs ${full}`);
    const burst = count({ ownCar: false, weight: 1, brake: true });
    const safe = count({ ownCar: false, weight: 1, brake: true, flickerSafe: true });
    const other = count({ ownCar: false, weight: 0, brake: true });
    console.log(`  1 s braking from 85 m/s: hero ${burst}, hero flicker-safe ${safe}, other ${other} chips`);
    assert.ok(safe < burst * 0.8 && other < burst * 0.8, 'the ×6 hero burst; flicker-safe and non-heroes less');
});

check('the straight trickle (step 6 r2): spurts of 8–15 chips from one spot at its mean count (≈ 22/s at 85 m/s, a fifth in the wet), in the wide cone (lateral σ ≈ 5.5 m/s, up 1–5 m/s); the brake burst keeps the narrow one', () => {
    const run = ({ wet = false, brake = false, seconds = 20 } = {}) => {
        const effects = effectsFor();
        effects.setWet(wet);
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
        const frames = [];
        const chips = [];
        let frame = 0;
        const spawnFrom = effects.sparks.spawnFrom.bind(effects.sparks);
        effects.sparks.spawnFrom = (s, preset) => {
            if (preset === PRESET.sparkV2) {
                frames.push(frame);
                // The car runs down +Z: x is lateral, y up.
                chips.push({ x: s[0], vx: s[3], vy: s[4] });
            }
            spawnFrom(s, preset);
        };
        const state = { x: 0, z: 0, heading: 0, vForward: 85, yawRate: 0, slip: 0 };
        for (frame = 0; frame < seconds * 60; frame++) {
            state.z += state.vForward / 60;
            emitter.emit(1 / 60, state, SURFACE, SIM, brake ? { brake: 1, throttle: 0 } : INPUT, undefined);
            if (brake) state.vForward = Math.max(60, state.vForward - 0.5);
            effects.tick(1 / 60);
        }
        const spurts = new Map();
        frames.forEach((f, k) => spurts.set(f, [...(spurts.get(f) ?? []), chips[k]]));
        return { chips, spurts: [...spurts.values()] };
    };
    const dry = run();
    const sizes = dry.spurts.map((group) => group.length);
    assert.ok(sizes.every((n) => n >= SPARKS_V2.clusterMin && n <= SPARKS_V2.clusterMax), `spurt sizes ${Math.min(...sizes)}–${Math.max(...sizes)}`);
    assert.ok(dry.spurts.every((group) => group.every((chip) => chip.x === group[0].x)), 'one spot of the plank per spurt');
    const perSecond = dry.chips.length / 20;
    assert.ok(perSecond > 18 && perSecond < 26, `the mean count kept: ${perSecond.toFixed(1)} chips/s (≈ 22)`);
    const sigma = Math.sqrt(dry.chips.reduce((sum, chip) => sum + chip.vx * chip.vx, 0) / dry.chips.length);
    const ups = dry.chips.map((chip) => chip.vy);
    assert.ok(sigma > 4.5 && sigma < 6.5, `lateral σ ${sigma.toFixed(2)} m/s`);
    assert.ok(Math.min(...ups) >= 1 - 1e-9 && Math.max(...ups) <= 5 + 1e-9, `up ${Math.min(...ups).toFixed(2)}–${Math.max(...ups).toFixed(2)} m/s`);
    const wet = run({ wet: true });
    assert.ok(Math.abs(wet.chips.length / dry.chips.length - 0.2) < 0.06, `a fifth in the wet: ${wet.chips.length} vs ${dry.chips.length}`);
    const braking = run({ brake: true, seconds: 1 });
    const brakeSigma = Math.sqrt(braking.chips.reduce((sum, chip) => sum + chip.vx * chip.vx, 0) / braking.chips.length);
    assert.ok(brakeSigma < 2, `the burst's narrow cone: σ ${brakeSigma.toFixed(2)} m/s`);
    console.log(`  ${sizes.length} spurts of ${Math.min(...sizes)}–${Math.max(...sizes)} chips, ${perSecond.toFixed(1)} chips/s, lateral σ ${sigma.toFixed(2)} m/s (burst ${brakeSigma.toFixed(2)})`);
});

check('micro-bursts on H and U only (2–3 fragments of 0.05–0.10 s from ~15% of the chips at age 0.55)', () => {
    const fragments = (tier) => {
        const effects = effectsFor({ tier });
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
        let micro = 0;
        let chips = 0;
        const spawnFrom = effects.sparks.spawnFrom.bind(effects.sparks);
        effects.sparks.spawnFrom = (s, preset) => {
            if (preset === PRESET.sparkMicro) micro++;
            else chips++;
            spawnFrom(s, preset);
        };
        const state = { x: 0, z: 0, heading: 0, vForward: 85, yawRate: 0, slip: 0 };
        // 20 s: the straight trickle comes in spurts (step 6 r2); 4 s of them read 21 %, 40 s 16.6 %.
        for (let frame = 0; frame < 1200; frame++) {
            state.z += 85 / 60;
            emitter.emit(1 / 60, state, SURFACE, SIM, INPUT, undefined);
            effects.tick(1 / 60);
        }
        return { micro, chips };
    };
    const high = fragments('H');
    const ultra = fragments('U');
    const medium = fragments('M');
    console.log(`  H: ${high.micro} fragments from ${high.chips} chips; U ${ultra.micro}; M ${medium.micro}`);
    assert.equal(medium.micro, 0, 'none on M');
    const share = high.micro / high.chips / 2.5;
    assert.ok(share > 0.09 && share < 0.21, `≈ 15% of the chips burst (${(share * 100).toFixed(1)}%)`);
    assert.ok(ultra.micro > 0);
});

check('the rescue tier and visualsV2 off keep today\'s spark pool and program; composer tiers write the rigid alpha, the others do not', () => {
    for (const [label, options] of [['R', { tier: 'R' }], ['flag off', { visualsV2: false }]]) {
        const effects = effectsFor(options);
        assert.equal(effects.sparks, effects.sparksLegacy, `${label}: today's pool`);
        assert.equal(effects.sparksV2, null, `${label}: no ultra pool built`);
        assert.ok(!effects.sparks.mesh.material.vertexShader.includes('uCamVel'), `${label}: today's program`);
        assert.equal(effects.sparks.mesh.material.blending, THREE.AdditiveBlending);
        assert.equal(effects.sparks.capacity, 192);
    }
    for (const tier of ['M', 'H', 'U', 'L', 'P']) {
        const effects = effectsFor({ tier, lowPower: tier === 'P' });
        const material = effects.sparks.mesh.material;
        const composer = tier === 'M' || tier === 'H' || tier === 'U';
        assert.equal(material.vertexShader, VERTEX_STREAK, `${tier}: the streak program`);
        assert.equal(material.fragmentShader, FRAGMENT_SPARK);
        assert.ok('TITANIUM' in material.defines);
        assert.equal(material.blending, THREE.CustomBlending);
        assert.equal(material.blendSrcAlpha, composer ? THREE.OneFactor : THREE.ZeroFactor, `${tier}: alpha factor`);
        assert.equal(effects.streakUniforms.uAlphaGain.value, composer ? SPARKS_V2.alphaGain : 1, `${tier}: a = 1 + 64·α only with a composer`);
    }
    // A tier change across R swaps the pools, no rebuild.
    const effects = effectsFor({ tier: 'H' });
    const v2 = effects.sparksV2;
    effects.setTier('R');
    assert.equal(effects.sparks, effects.sparksLegacy);
    assert.ok(!effects.scene.children.includes(v2.mesh), 'the ultra pool left the scene');
    effects.setTier('M');
    assert.equal(effects.sparks, v2, 'the same ultra pool back');
    assert.ok(effects.scene.children.includes(v2.mesh));
});

check('flash safety: the bright area of a T1 burst stays small (streak widths × lengths < 1% of a 1080p frame)', () => {
    const effects = effectsFor();
    const pool = effects.sparks;
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const camera = followCamera(-10);
    const state = { x: 0, z: 0, heading: 0, vForward: 85, yawRate: 0, slip: 0 };
    let worst = 0;
    for (let frame = 0; frame < 60; frame++) {
        state.z += 85 / 60;
        camera.position.z += 85 / 60;
        camera.updateMatrixWorld(true);
        effects.setCameraMotion(0, 0, 85, 0, 1 / 100);
        emitter.emit(1 / 60, state, SURFACE, SIM, { brake: 1, throttle: 0 }, undefined);
        effects.update(1 / 60, camera);
        let area = 0;
        for (let i = 0; i < pool.capacity; i++) {
            if (pool.life[i] <= 0) continue;
            const s = streak({
                camera,
                position: [pool.positions[i * 3], pool.positions[i * 3 + 1], pool.positions[i * 3 + 2]],
                velocity: [pool.velocities[i * 3], pool.velocities[i * 3 + 1], pool.velocities[i * 3 + 2]],
                camVel: [0, 0, 85],
                exposure: 1 / 100,
            });
            // Energy-equivalent bright area: the quad's pixels × its alpha factor (a smear spreads the same light).
            if (s.alpha > 0 && s.headZ < 0) area += s.w * (s.len + s.w) * s.alpha;
        }
        worst = Math.max(worst, area / (1920 * 1080));
    }
    console.log(`  peak streak area ${(worst * 100).toFixed(3)}% of the frame (night shutter 1/100)`);
    assert.ok(worst < 0.01, `${(worst * 100).toFixed(2)}%`);
});

// ── Allocation ─────────────────────────────────────────────────────────────
function probeFrame(leak) {
    const effects = effectsFor();
    const emitters = [];
    const states = [];
    for (let i = 0; i < 3; i++) {
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: i === 0 });
        emitter.hero[0] = i === 1 ? 1 : 0;
        emitters.push(emitter);
        states.push({ x: i, z: i * 10, heading: 0.2, vForward: 85, yawRate: 0.1, slip: 0 });
    }
    const camera = followCamera(-8);
    const input = { brake: 0, throttle: 1 };
    const out = { kerbSide: 1, wallHit: null };
    const wall = { nx: 1, nz: 0, impulse: 2 };
    const kerb = { offSurface: null, onKerb: true };
    const kept = new Array(64).fill(null);
    const dt = 1 / 60;
    return (n) => {
        // A braking burst every second, a kerb and a wall now and then.
        input.brake = n % 60 < 20 ? 1 : 0;
        input.throttle = 1 - input.brake;
        out.wallHit = n % 120 < 10 ? wall : null;
        for (let i = 0; i < 3; i++) {
            const s = states[i];
            s.vForward = 85 - (n % 60) * 0.2;
            s.z += s.vForward * dt;
            emitters[i].emit(dt, s, SURFACE, n % 90 < 30 ? kerb : SIM, input, out);
        }
        effects.setCameraMotion(0, 0, 80, 0, 1 / 240);
        effects.update(dt, camera);
        effects.sparks.uploaded = (n & 1) === 0;
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 1 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('ultra sparks (emit, bursts, kerb and wall chips, micro-bursts, the live window) allocate nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `emit + update allocate ${clean.toFixed(1)} B/frame`);
    });
}

// ── GPU: the streak program links and draws its length ──────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { ParticleEffects } from '/game/particles.js';

try {
    const width = 256;
    const height = 256;
    const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
    const gl = renderer.getContext();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateMatrixWorld();

    function draw({ vx, camVz, tier, shutter }) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0, 0, 0);
        const effects = new ParticleEffects(scene, { visualsV2: true, renderTier: tier, quality: { particles: 1 } });
        const pool = effects.sparks;
        effects.setCameraMotion(0, 0, camVz, 0, shutter);
        const s = pool.scratch;
        s.fill(0);
        // A 0.5 m chip at 10 m (13.7 px wide: a low mip of the comet sprite), faded fully in (age 0.12),
        // flown to the middle of the frame (the spark program has no age erosion).
        s[0] = -vx * 0.06; s[2] = -10; s[3] = vx; s[6] = 0.5; s[7] = 1; s[8] = 3; s[12] = -20;
        pool.spawnFrom(s, { lifeMin: 1, lifeMax: 1, growth: 0, gravity: 0, drag: 0, bounce: 0, cell: 8, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 });
        pool.update(0.12);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Float32Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        renderer.setRenderTarget(null);
        let minX = width, maxX = -1, lit = 0, maxAlpha = 0, minA = width, maxA = -1;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 0.05) { lit++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
            // Covered at all (the rigid alpha marks every drawn texel): the streak's geometric extent.
            if (pixels[i + 3] > 1.002) { minA = Math.min(minA, x); maxA = Math.max(maxA, x); }
            maxAlpha = Math.max(maxAlpha, pixels[i + 3]);
        }
        effects.dispose();
        return { lit, span: maxX - minX + 1, covered: maxA - minA + 1, maxAlpha };
    }
    const still = draw({ vx: 0, camVz: 0, tier: 'H', shutter: 1 / 240 });
    const moving = draw({ vx: 40, camVz: 0, tier: 'H', shutter: 1 / 30 });
    record('the streak program links and draws a chip', gl.getError() === gl.NO_ERROR && still.lit > 0, 'lit ' + still.lit);
    record('sideways motion over the shutter draws a longer streak', moving.span > still.span * 3, still.span + ' → ' + moving.span + ' px');
    // 40 m/s × 1/30 s at 10 m through a 50° FOV on 256 px: 1.33 m → 36.6 px, plus the caps (one width, 13.7 px):
    // a 50 px quad, every texel of it drawn (no erosion; the comet sprite only dims its tail, pow(u, 1.6)).
    const quad = 36.6 + 13.7;
    record('the streak length follows the projection (a 50 px quad)', moving.covered > 0.9 * quad && moving.covered < 1.05 * quad, moving.covered + ' px covered of ' + quad.toFixed(1) + ', ' + moving.span + ' px bright');
    record('composer tier: the scene alpha rises above 1 under a chip (a = 1 + 64·α)', still.maxAlpha > 1.5, 'max alpha ' + still.maxAlpha.toFixed(2));
    // A real chip (1.1: 3.5–5.5 cm) at 1080p's pixel scale (a 15° FOV on 256 px: 972 px/m at z = 1), halfway
    // through its life. The pools' age erosion read a 2–3 px chip's low mips (mean alpha under the erosion
    // floor) and drew nothing in the game; a chip is an emitter and keeps its energy at any size.
    function chip(distance) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0, 0, 0);
        const narrow = new THREE.PerspectiveCamera(15, 1, 0.05, 200);
        narrow.lookAt(0, 0, -1);
        narrow.updateMatrixWorld();
        const effects = new ParticleEffects(scene, { visualsV2: true, renderTier: 'H', quality: { particles: 1 } });
        const pool = effects.sparks;
        effects.setCameraMotion(0, 0, 0, 0, 1 / 240);
        const s = pool.scratch;
        s.fill(0);
        s[2] = -distance; s[6] = 0.045; s[7] = 1; s[8] = 3; s[12] = -20;
        pool.spawnFrom(s, { lifeMin: 1, lifeMax: 1, growth: 0, gravity: 0, drag: 0, bounce: 0, cell: 8, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 });
        pool.update(0.5);
        renderer.setRenderTarget(target);
        renderer.render(scene, narrow);
        const pixels = new Float32Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        renderer.setRenderTarget(null);
        let energy = 0;
        let peak = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const l = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
            energy += l;
            peak = Math.max(peak, l);
        }
        effects.dispose();
        return { energy, peak };
    }
    const far = chip(20);
    const near = chip(5);
    // 2.2 px at 20 m, 8.7 px at 5 m: the same chip, 16× the projected area.
    const ratio = near.energy / Math.max(far.energy, 1e-9);
    record('a real chip reads at 20 m (HDR peak ≥ 0.8) and keeps its energy from 5 to 20 m (1/d², no erosion)',
        far.peak >= 0.8 && ratio > 16 * 0.7 && ratio < 16 * 1.3,
        '20 m: peak ' + far.peak.toFixed(2) + ', energy ' + far.energy.toFixed(2) + '; 5 m: peak ' + near.peak.toFixed(2) + ', energy ' + near.energy.toFixed(2) + ' (×' + ratio.toFixed(1) + ', 1/d² 16)');
    const low = draw({ vx: 0, camVz: 0, tier: 'L', shutter: 1 / 240 });
    record('no composer: the alpha stays ≤ 1', low.maxAlpha <= 1.0001, 'max alpha ' + low.maxAlpha.toFixed(2));
    // L and P draw the pool straight to the canvas, tone-mapped in the material. The chip's energy must
    // go through ACES and the sRGB encode as light, exactly as on a composer tier (the HDR value, then the
    // tone map): premultiplying after them clipped the bright chips to white and dimmed the faint ones.
    function aces(c) {
        const e = 1 / 0.6;
        const r = c[0] * e, g = c[1] * e, b = c[2] * e;
        const v = [0.59719 * r + 0.35458 * g + 0.04823 * b, 0.076 * r + 0.90834 * g + 0.01566 * b, 0.0284 * r + 0.13383 * g + 0.83777 * b]
            .map((x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081));
        const out = [1.60475 * v[0] - 0.53108 * v[1] - 0.07367 * v[2], -0.10208 * v[0] + 1.10813 * v[1] - 0.00605 * v[2], -0.00327 * v[0] - 0.07276 * v[1] + 1.07602 * v[2]];
        return out.map((x) => {
            const s = Math.min(Math.max(x, 0), 1);
            return Math.round(255 * (s <= 0.0031308 ? s * 12.92 : Math.pow(s, 0.41666) * 1.055 - 0.055));
        });
    }
    function chipAt(age, toCanvas) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0, 0, 0);
        const effects = new ParticleEffects(scene, { visualsV2: true, renderTier: 'L', quality: { particles: 1 } });
        const pool = effects.sparks;
        effects.setCameraMotion(0, 0, 0, 0, 1 / 240);
        const s = pool.scratch;
        s.fill(0);
        s[2] = -10; s[6] = 0.5; s[7] = 1; s[8] = 3; s[12] = -20;
        pool.spawnFrom(s, { lifeMin: 1, lifeMax: 1, growth: 0, gravity: 0, drag: 0, bounce: 0, cell: 8, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 });
        pool.update(age);
        // The twinkle hashes the frame: the same frame number in both renders.
        effects.streakUniforms.uFrame.value = 7;
        let pixels;
        if (toCanvas) {
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.setRenderTarget(null);
            renderer.render(scene, camera);
            renderer.toneMapping = THREE.NoToneMapping;
            pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        } else {
            renderer.setRenderTarget(target);
            renderer.render(scene, camera);
            pixels = new Float32Array(width * height * 4);
            renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
            renderer.setRenderTarget(null);
        }
        effects.dispose();
        return pixels;
    }
    let worst = 0, sum = 0, lit = 0, white = 0;
    for (const age of [0.2, 0.8]) {
        const hdr = chipAt(age, false);
        const ldr = chipAt(age, true);
        for (let i = 0; i < hdr.length; i += 4) {
            const expected = aces([hdr[i], hdr[i + 1], hdr[i + 2]]);
            if (expected[0] + ldr[i] < 8) continue;
            lit++;
            if (ldr[i] >= 250 && ldr[i + 1] >= 250 && ldr[i + 2] >= 250 && expected[2] < 230) white++;
            for (let k = 0; k < 3; k++) {
                const d = Math.abs(ldr[i + k] - expected[k]);
                worst = Math.max(worst, d);
                sum += d;
            }
        }
    }
    const mean = sum / Math.max(1, lit * 3);
    record('L/P (tone-mapped in the material): a chip is ACES of its HDR light, as on the composer tiers (no clip to white)',
        lit > 50 && mean < 3 && white === 0,
        lit + ' px, mean |Δ| ' + mean.toFixed(2) + '/255, worst ' + worst + ', clipped white ' + white);
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'spark streaks', module: GPU_MODULE, minChecks: 7 });
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`СЕЛФТЕСТ ОК: sparks, ${checks} checks.`);
