/**
 * particles.js, the living cockpit's wet and dust paths (WEAR, car spec CL F4/F7):
 *   - six wet cars at 80 and 92 m/s for 5 s, at 30, 60 and 144 Hz: no
 *     droplet is overwritten before 80% of its life, no mist particle
 *     before 95% (the pools' ring turnover);
 *   - no wet particle grows past 5 m (the presets' maxSize caps growth);
 *   - the plume stands (step 7 W7): seen from the side, by the sheet's own
 *     texels and the fragment's erosion, it covers 5 % of what is behind it
 *     up to 2.5 m or higher 8 to 20 m behind the tail at 250 and 300 km/h,
 *     on desktops and phones, at 30, 60 and 144 Hz; it starts at the road,
 *     is gone 45 m back and stays low behind a slow car, and the cockpit
 *     still sees the rain light of a car 20 m ahead through it, steadily;
 *   - it stands so everywhere: as many puffs on Low, on Medium and for a TV
 *     camera at any distance as on High beside the car; over the road on
 *     climbs and descents of 12 and 18 %; behind the car, not on it, in a
 *     replay at 0.5× and 2× (through Game's own #replayFrame, which also
 *     hands the droplets' streaks the camera's speed in the replay's time);
 *   - uNearCull: the shared vertex shader's block, run as written, zeroes
 *     quads nearer than x and fades them in up to y; (0, 0) changes nothing
 *     (and, with --gpu, the same on WebGL in headless Chromium);
 *   - the fill guard: uSizeCap caps a quad at cap × view depth (0 = off);
 *     the fragment discards transparent texels before the soft-depth fetch;
 *     six wet cars ahead of the onboard eye hold the mist near
 *     MIST_FILL.budget full-screen layers (was 3–5 with spray) at 30, 60
 *     and 144 Hz, one rival is never governed, and the pool's own estimate
 *     matches an independent projection; phones too, at half the budget;
 *   - the player's own front-tyre mist shows from the onboard eye;
 *   - the mist pool never uploads aVel (billboards only);
 *   - lead decision L4: without visualsV2 the pools, rates and near cull are
 *     today's; setVisualsV2 rebuilds an existing spray pool at 768;
 *   - phones: no mist pool, every car's plume into the existing 256 spray
 *     pool (a rival's emitter makes nothing else), thinned by the phone
 *     ladder's lever; by day in the rain it is no brighter than the horizon
 *     on any circuit (but for 1 %), so it never washes the sky out;
 *   - the living wet paths allocate nothing per frame, a phone's included.
 *
 *   node scripts/game/particles-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { createAtmosphere, createLightingSnapshot } from '../../resources/js/game/atmosphere.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors, proceduralDescriptors } from '../../resources/js/game/carDescriptors.js';
import { CIRCUITS, circuitFor } from '../../resources/js/game/circuits.js';
import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import {
    FRAGMENT_MIST, MIST_FILL, MIST_SUN_GAIN, NEAR_CULL, POOL_CAPACITY, PRESET, ParticleEffects, SIZE_CAP, SPRAY_V2, VERTEX_MIST, WET_SPRAY,
} from '../../resources/js/game/particles.js';
import { SPRAY_TAU, SPRAY_TAU_DISTANCES, createRaceWear } from '../../resources/js/game/raceWear.js';
import { domeBands } from '../../resources/js/game/weatherSky.js';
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

const glslSmoothstep = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
};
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
/** The procedural stand-in (car.js CAR_AXLES_DEFAULT), the other descriptor source. */
const PROCEDURAL = proceduralDescriptors({
    axles: { front: { x: 0.78, y: 0.34, z: 1.55, radius: 0.34 }, rear: { x: 0.82, y: 0.37, z: -1.55, radius: 0.37 } },
    tyreWidth: { front: 0.3, rear: 0.42 },
});

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 4000 });
    process.exit(0);
}

/**
 * Wraps a pool's spawnFrom: records, for every slot it overwrites while the
 * old particle is still alive, that particle's age / life.
 */
function watchOverwrites(pool) {
    const record = { overwrites: 0, spawns: 0, minShare: 1, maxSize: 0 };
    const spawnFrom = pool.spawnFrom.bind(pool);
    pool.spawnFrom = (s, preset) => {
        const i = pool.head;
        if (pool.life[i] > 0) {
            record.overwrites++;
            record.minShare = Math.min(record.minShare, 1 - pool.life[i] / pool.maxLife[i]);
        }
        record.spawns++;
        spawnFrom(s, preset);
    };
    return record;
}

/** The largest live particle in a pool (m). */
function largest(pool) {
    let size = 0;
    for (let i = 0; i < pool.capacity; i++) {
        if (pool.life[i] > 0) size = Math.max(size, pool.params[i * 4]);
    }
    return size;
}

/** One car's mist (puffs a second) at `speed`, density 1, ungoverned. */
const mistRate = (speed) => WET_SPRAY.mist * glslSmoothstep(WET_SPRAY.mistFrom, WET_SPRAY.mistTo, speed);

/**
 * Six cars in a 2 × 3 formation within 40 m of the camera, straight ahead
 * at `speed`, wet, for `seconds`.
 */
function wetRun({ speed, hz, seconds = 5, descriptors = P26, lowPower = false, quality = 1, visualsV2 = true }) {
    const effects = new ParticleEffects(new THREE.Scene(), { lowPower, quality: { particles: quality }, visualsV2 });
    effects.setWet(true);
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2000);
    const cars = [];
    for (let i = 0; i < 6; i++) {
        const rig = { axles: P26_AXLES, descriptors };
        const emitter = effects.createEmitter(rig, { ownCar: i === 0 });
        cars.push({ emitter, state: { x: (i % 2) * 3 - 1.5, z: Math.floor(i / 2) * 12, heading: 0, vForward: speed, yawRate: 0, slip: 0 } });
    }
    const spray = watchOverwrites(effects.spray);
    const mist = effects.mist ? watchOverwrites(effects.mist) : null;
    const surface = { height: 0, gradient: 0, bank: 0 };
    const sim = { offSurface: null, onKerb: false };
    const input = { brake: 0, throttle: 1 };
    const dt = 1 / hz;
    const sizes = { spray: 0, mist: 0, smoke: 0 };
    let mistExpected = 0;
    for (let frame = 0; frame < seconds * hz; frame++) {
        for (const car of cars) {
            car.state.z += speed * dt;
        }
        mistExpected += cars.length * dt * effects.density * mistRate(speed) * effects.mistGovernor[0];
        camera.position.set(0, 1, cars[0].state.z - 8);
        camera.updateMatrixWorld();
        for (const car of cars) {
            car.emitter.emit(dt, car.state, surface, sim, input, undefined);
        }
        effects.update(dt, camera);
        sizes.spray = Math.max(sizes.spray, largest(effects.spray));
        sizes.smoke = Math.max(sizes.smoke, largest(effects.smoke));
        if (effects.mist) sizes.mist = Math.max(sizes.mist, largest(effects.mist));
    }
    return { effects, spray, mist, mistExpected, sizes };
}

check('6 wet cars at 80 and 92 m/s for 5 s: no droplet overwritten before 80% of its life, no mist before 95% (30/60/144 Hz)', () => {
    for (const speed of [80, 92]) {
        for (const hz of RATES) {
            const run = wetRun({ speed, hz });
            const detail = `${speed} m/s ${hz} Hz: ${run.spray.spawns} droplets (${run.spray.overwrites} overwritten alive, earliest at ${(run.spray.minShare * 100).toFixed(1)}%), `
                + `${run.mist.spawns} mist (${run.mist.overwrites} overwritten alive)`;
            console.log(`  ${detail}`);
            assert.equal(run.effects.spray.capacity, POOL_CAPACITY.sprayV2, 'the living spray pool');
            assert.equal(run.effects.mist.capacity, POOL_CAPACITY.mist, 'the desktop mist pool');
            // Ultra 6.1 (visualsV2 off R): the player's car in chase 180/s·(v/80)^1.3, the five others 90/s·min(1.5, v/80).
            const expected = 5 * (SPRAY_V2.hero * (speed / 80) ** SPRAY_V2.heroExponent + 5 * SPRAY_V2.other * Math.min(1.5, speed / 80));
            assert.ok(Math.abs(run.spray.spawns - expected) < 0.02 * expected, `droplets ${run.spray.spawns} vs ${expected.toFixed(0)}`);
            assert.ok(run.effects.spray.airX !== null, 'the streaked droplet pool (air targets)');
            assert.ok(run.spray.overwrites === 0 || run.spray.minShare >= 0.8, `droplets overwritten at ${(run.spray.minShare * 100).toFixed(1)}% of life`);
            assert.ok(run.mist.overwrites === 0 || run.mist.minShare >= 0.95, `mist overwritten at ${(run.mist.minShare * 100).toFixed(1)}% of life`);
            assert.ok(Math.abs(run.mist.spawns - run.mistExpected) < 0.02 * run.mistExpected + 6, `mist at ${mistRate(speed).toFixed(0)}/s per car × the governor: ${run.mist.spawns} vs ${run.mistExpected.toFixed(0)}`);
        }
    }
});

check('no wet particle grows past 5 m (spray, mist, own mist); the presets cap growth', () => {
    for (const [name, preset] of Object.entries({ sprayV2: PRESET.sprayV2, mist: PRESET.mist, ownMist: PRESET.ownMist, wheelDust: PRESET.wheelDust })) {
        assert.ok(preset.maxSize > 0 && preset.maxSize <= 5, `${name}: capped at ≤ 5 m`);
    }
    for (const descriptors of [P26, PROCEDURAL]) {
        const run = wetRun({ speed: 92, hz: 60, descriptors });
        console.log(`  ${descriptors.source}: largest spray ${run.sizes.spray.toFixed(2)} m, mist ${run.sizes.mist.toFixed(2)} m, smoke pool ${run.sizes.smoke.toFixed(2)} m`);
        assert.ok(run.sizes.spray <= 5 && run.sizes.mist <= 5 && run.sizes.smoke <= 5, 'every live particle ≤ 5 m');
        assert.ok(run.sizes.mist > 3, `the mist does grow (to ${PRESET.mist.maxSize} m)`);
    }
    // Phones: the plume in the spray pool.
    const phone = drive({ lowPower: true, speed: 80, seconds: 4 });
    let largestPuff = 0;
    phone.run(() => { largestPuff = Math.max(largestPuff, largest(phone.effects.spray)); });
    assert.ok(largestPuff <= PRESET.mist.maxSize + 1e-6 && largestPuff > 3, `a phone's puffs grow to ≤ ${PRESET.mist.maxSize} m (${largestPuff.toFixed(2)})`);
});

/**
 * One car alone on a straight +Z road in the wet: a rival as Game makes it on that device (a phone's emitter is sparksOnly), or the
 * player's own (`ownCar`). `particles` is the quality's share, `slope` the road's rise a metre, `cameraAway` how far beside the car a camera
 * stands (none: null).
 */
function drive({ speed, hz = 60, seconds, lowPower = false, ownCar = false, onboard = false, lever = 1, particles = lowPower ? 0.5 : 1, slope = 0, cameraAway = null }) {
    const effects = new ParticleEffects(new THREE.Scene(), { lowPower, quality: { particles }, visualsV2: true });
    effects.setWet(true);
    effects.setOnboard(onboard);
    effects.setDensity(particles, lever);
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar, sparksOnly: lowPower && !ownCar });
    const state = { x: 0, z: 0, heading: 0, vForward: speed, yawRate: 0, slip: 0 };
    const surface = { height: 0, gradient: slope, bank: 0 };
    const sim = { offSurface: null, onKerb: false };
    const pool = effects.mist ?? effects.spray;
    return {
        effects, emitter, state, pool,
        run(frame) {
            for (let k = 0; k < seconds * hz; k++) {
                state.z += speed / hz;
                surface.height = slope * state.z;
                if (cameraAway !== null) {
                    effects.camPos.set(cameraAway, surface.height, state.z);
                    effects.hasCamera = true;
                }
                emitter.emit(1 / hz, state, surface, sim, { brake: 0, throttle: 1 }, undefined);
                effects.update(1 / hz, null);
                frame(k);
            }
        },
    };
}

/** What one quad of `pool` hides at (dx, dy) metres from its centre on the view plane: the fragment's α (SOFT and the fog left out). */
function puffAlpha(pool, i, dx, dy, size) {
    const { data, width } = pool.uniforms.uSheet.value.image;
    const cell = width / 4;
    const rot = pool.params[i * 4 + 2];
    const u = (Math.cos(rot) * dx + Math.sin(rot) * dy) / size + 0.5;
    const v = (Math.cos(rot) * dy - Math.sin(rot) * dx) / size + 0.5;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
    const sprite = pool.sprites[i * 2];
    const texel = (Math.floor(sprite / 4) * cell + Math.floor(v * cell)) * width + (sprite % 4) * cell + Math.floor(u * cell);
    const erode = 0.1 + pool.params[i * 4 + 3] * pool.uniforms.uErode.value;
    return glslSmoothstep(erode, erode + 0.25, data[texel * 4 + 3] / 255) * pool.params[i * 4 + 1];
}

/**
 * The plume from the side, far enough away for a flat view: its mean opacity (0..1) by metres behind the tail and metres over the road there,
 * over the seconds after the first two, each value averaged over 1.6 m of road. Of `car` (a run of drive() or replay()), or of a new one.
 */
function plumeFromTheSide({ hz, seconds, behind, slope = 0, car = null, ...options }) {
    car ??= drive({ hz, seconds: seconds + 2, slope, ...options });
    const rows = 45;
    const sum = behind.map(() => new Float64Array(rows));
    const { pool } = car;
    let frames = 0;
    const hidden = new Float64Array(rows);
    car.run((k) => {
        if (k < 2 * hz || k % Math.round(hz / 30) !== 0) return;
        frames++;
        for (const [d, metres] of behind.entries()) {
            for (let q = 0; q < 5; q++) {
                const z = car.state.z + P26_BOUNDS.min[2] - metres + (q - 2) * 0.4;
                hidden.fill(1);
                for (let i = 0; i < pool.capacity; i++) {
                    if (pool.life[i] <= 0 || pool.sprites[i * 2 + 1] !== 0) continue;
                    const size = pool.params[i * 4];
                    const dx = z - pool.positions[i * 3 + 2];
                    if (Math.abs(dx) > size * 0.71) continue;
                    for (let row = 0; row < rows; row++) {
                        const dy = slope * z + (row + 1) * 0.1 - pool.positions[i * 3 + 1];
                        if (Math.abs(dy) < size * 0.71) hidden[row] *= 1 - puffAlpha(pool, i, dx, dy, size);
                    }
                }
                for (let row = 0; row < rows; row++) sum[d][row] += (1 - hidden[row]) / 5;
            }
        }
    });
    const at = (d, height) => sum[d][Math.round(height * 10) - 1] / frames;
    const top = (d, opacity) => {
        for (let row = rows - 1; row >= 0; row--) if (sum[d][row] / frames >= opacity) return (row + 1) / 10;
        return 0;
    };
    return { at, top };
}

check('a car ahead stays in sight through its plume: from the cockpit 20 m behind, its rain light is hidden by less than 23 %, its roll hoop by less than 36 %, and the wake carries the puffs along (at a follower they come at under 0.7 of the speed)', () => {
    const speed = 75;
    const gap = 20;
    const car = drive({ speed, seconds: 12 });
    const eye = new THREE.Vector3(0, 0.67, 0);
    const forward = new THREE.Vector3(0, -Math.sin(0.08), Math.cos(0.08));
    const up = new THREE.Vector3(0, forward.z, -forward.y);
    const { pool } = car;
    const [cull, full] = NEAR_CULL.mist;
    const hidden = [[], []];
    // How fast the puffs 8 to 16 m behind the tail come at a follower: twice the speed is twice the flicker in every line of sight.
    let rush = 0;
    let passing = 0;
    car.run((k) => {
        if (k < 120) return;
        eye.z = car.state.z - gap;
        for (let i = 0; i < pool.capacity; i++) {
            const back = car.state.z + P26_BOUNDS.min[2] - pool.positions[i * 3 + 2];
            if (pool.life[i] > 0 && back > 8 && back < 16) {
                rush += 1 - pool.velocities[i * 3 + 2] / speed;
                passing++;
            }
        }
        for (const [t, height] of [0.35, 1].entries()) {
            const rayY = height - eye.y;
            const rayZ = car.state.z + P26_BOUNDS.min[2] - eye.z;
            const depthPerRay = rayY * forward.y + rayZ * forward.z;
            let clear = 1;
            for (let i = 0; i < pool.capacity; i++) {
                if (pool.life[i] <= 0) continue;
                const x = pool.positions[i * 3];
                const y = pool.positions[i * 3 + 1] - eye.y;
                const z = pool.positions[i * 3 + 2] - eye.z;
                const depth = y * forward.y + z * forward.z;
                if (depth < cull || depth > depthPerRay) continue;
                const along = depth / depthPerRay;
                const dy = (rayY * up.y + rayZ * up.z) * along - (y * up.y + z * up.z);
                const size = Math.min(pool.params[i * 4], SIZE_CAP.mist * depth);
                clear *= 1 - puffAlpha(pool, i, x, dy, size) * glslSmoothstep(cull, full, depth);
            }
            hidden[t].push(1 - clear);
        }
    });
    const [lamp, hoop] = hidden.map((series) => series.reduce((sum, v) => sum + v, 0) / series.length);
    console.log(`  hidden 20 m ahead: the rain light ${(100 * lamp).toFixed(0)} %, the roll hoop ${(100 * hoop).toFixed(0)} %; the puffs come at ${(rush / passing).toFixed(2)} of the speed`);
    assert.ok(rush / passing < 0.7, `the wake carries them along (${(rush / passing).toFixed(2)})`);
    assert.ok(lamp < 0.23, `the rain light (${lamp.toFixed(2)})`);
    assert.ok(hoop > 0.1 && hoop < 0.36, `the roll hoop (${hoop.toFixed(2)})`);
});

check('the plume stands: 5 % of what is behind it hidden up to ≥ 2.5 m, 8–20 m behind the tail from 250 km/h on (desktop and phone, 30/60/144 Hz); low behind a slow car, gone 45 m back', () => {
    const fragment = new ParticleEffects(new THREE.Scene(), {}).smoke.mesh.material.fragmentShader;
    assert.ok(fragment.includes('float erode = 0.1 + vAge * uErode;') && fragment.includes('smoothstep(erode, erode + 0.25, tex.a) * vAlpha'), 'puffAlpha mirrors the fragment');
    const behind = [8, 12, 16, 20, 45];
    for (const lowPower of [false, true]) {
        for (const [speed, hz] of [[69.5, 60], [83.5, 60], [69.5, 30], [69.5, 144]]) {
            const water = plumeFromTheSide({ speed, hz, seconds: lowPower ? 24 : 12, lowPower, behind });
            const tops = behind.slice(0, 4).map((_, d) => water.top(d, 0.05));
            const label = `${lowPower ? 'phone' : 'desktop'} ${(speed * 3.6).toFixed(0)} km/h ${hz} Hz`;
            console.log(`  ${label}: top ${tops.map((v) => v.toFixed(1)).join(' / ')} m at 8 / 12 / 16 / 20 m; at 8 m ${[0.5, 1, 1.5, 2].map((h) => (100 * water.at(0, h)).toFixed(0)).join(' / ')} % at 0.5 / 1 / 1.5 / 2 m; 45 m back ${(100 * water.at(4, 1.5)).toFixed(1)} %`);
            // Not `tops >= 2.5`: 2.5 m up the plume takes little over the 5 % that make a top, and the chance in 12 s of puffs is worth ± 0.6 of them.
            const share = tops.map((_, d) => water.at(d, 2.5));
            assert.ok(share.every((v) => v >= 0.04), `${label}: the water stands 2.5 m or higher (${share.map((v) => v.toFixed(3))} hidden there)`);
            assert.ok(tops.every((v) => v <= 4.2), `${label}: and not over 4.2 m (${tops})`);
            assert.ok(water.at(0, 0.5) > 0.02 && water.at(0, 1) > 0.05, `${label}: from the road up`);
            assert.ok(water.at(0, 1.5) < 0.2, `${label}: a veil from the side, not a wall (${water.at(0, 1.5).toFixed(3)})`);
            assert.ok(water.at(4, 1.5) < 0.01, `${label}: gone 45 m back (${water.at(4, 1.5).toFixed(3)})`);
        }
    }
    const slow = plumeFromTheSide({ speed: 28, hz: 60, seconds: 12, behind: [4, 8] });
    assert.ok(slow.top(0, 0.02) < 2 && slow.top(1, 0.02) < 2, `100 km/h: a low spray (${slow.top(0, 0.02)} m)`);
});

check('the plume is as full on Low and Medium, and for a TV camera at any distance, as on High beside the car: the same number of puffs, none overwritten', () => {
    /** Puffs that the player's car makes in 10 s at 274 km/h. */
    const made = (options) => {
        const car = drive({ speed: 76, seconds: 10, ownCar: true, ...options });
        const record = watchOverwrites(car.pool);
        const spawnFrom = car.pool.spawnFrom.bind(car.pool);
        let puffs = 0;
        car.pool.spawnFrom = (s, preset) => {
            puffs += preset === PRESET.mist ? 1 : 0;
            spawnFrom(s, preset);
        };
        car.run(() => {});
        assert.equal(record.overwrites, 0, `${JSON.stringify(options)}: a puff overwritten alive at ${(100 * record.minShare).toFixed(0)} % of its life`);
        return puffs;
    };
    const high = made({});
    const phone = made({ lowPower: true });
    assert.ok(high > 400 && Math.abs(phone - high / 2) <= 1, `High ${high}, a phone half as many, each twice as dense: ${phone}`);
    for (const [label, expected, options] of [
        ['Low', high, { particles: 0.5 }],
        ['Medium', high, { particles: 0.75 }],
        ['High, TV 75 m away', high, { cameraAway: 75 }],
        ['High, TV 150 m away', high, { cameraAway: 150 }],
        ['Low, TV 150 m away', high, { particles: 0.5, cameraAway: 150 }],
        ['a phone, TV 75 m away', phone, { lowPower: true, cameraAway: 75 }],
        ['a phone, TV 150 m away', phone, { lowPower: true, cameraAway: 150 }],
    ]) {
        const puffs = made(options);
        assert.ok(Math.abs(puffs - expected) <= 1, `${label}: ${puffs} puffs of ${expected}`);
    }
    // A rival far ahead still makes fewer, and none beyond 120 m.
    assert.ok(made({ ownCar: false, cameraAway: 75 }) < 0.8 * high && made({ ownCar: false, cameraAway: 150 }) === 0, 'rivals keep the thinning by distance');
});

check('the plume follows the road: on climbs and descents of 12 and 18 % it stands over the road behind the car as on the level', () => {
    const behind = [8, 12, 16, 20];
    for (const slope of [0.12, 0.18, -0.12, -0.18]) {
        const water = plumeFromTheSide({ speed: 76, hz: 60, seconds: 12, behind, slope });
        const tops = behind.map((_, d) => water.top(d, 0.05));
        const [low, high] = [1, 2.5].map((height) => behind.map((_, d) => water.at(d, height)));
        console.log(`  ${(100 * slope).toFixed(0)} %: top ${tops.map((v) => v.toFixed(1)).join(' / ')} m over the road at 8 / 12 / 16 / 20 m; hidden 1 m up ${low.map((v) => (100 * v).toFixed(1)).join(' / ')} %, 2.5 m up ${high.map((v) => (100 * v).toFixed(1)).join(' / ')} %`);
        // A level wake lay in the climbs (0 to 2 % at 2.5 m) and hung over the descents (0 to 3 % at 1 m, tops over 4.4 m).
        assert.ok(high.every((v) => v >= 0.04), `${(100 * slope).toFixed(0)} %: 2.5 m or higher (${high.map((v) => v.toFixed(3))} hidden there)`);
        assert.ok(low.every((v) => v >= 0.03) && tops.every((v) => v <= 4.2), `${(100 * slope).toFixed(0)} %: down to the road, and not over 4.2 m (${low.map((v) => v.toFixed(3))}; ${tops})`);
    }
});

// ── A replay, on Game.js's own code ────────────────────────────────────────

/** What nobody asked for: a stub that takes every call and every property, 0 as a number. */
const anything = new Proxy(function stub() {}, {
    get: (target, key) => (key === Symbol.toPrimitive ? () => 0 : anything),
    apply: () => anything,
    set: () => true,
});

/**
 * Game's replay frame and its feed of the streaks' camera speed, cut from the Game.js under test (as clip-recorder-selftest cuts its members, the
 * private names made plain) and run on `fields`; whatever else they touch is `anything`. The class text is this repository's own file.
 */
function gameInReplay(fields) {
    const lines = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8').split(/\r?\n/);
    const members = ['    #replayFrame(dt) {', '    #feedParticleMotion(view, dt) {'].map((head) => {
        const at = lines.indexOf(head);
        assert.ok(at >= 0 && lines.indexOf(head, at + 1) < 0, `Game.js has one member "${head.trim()}"`);
        return lines.slice(at, lines.indexOf('    }', at) + 1).join('\n');
    });
    // eslint-disable-next-line no-new-func
    const GameUnderTest = new Function('scope', `with (scope) { return class {\n${members.join('\n\n').replace(/#([A-Za-z_$][\w$]*)/g, '_$1')}\n}; }`)(new Proxy({}, {
        has: (target, name) => typeof name === 'string' && !(name in globalThis),
        get: (target, name) => (name === Symbol.unscopables ? undefined : anything),
    }));
    Object.setPrototypeOf(GameUnderTest.prototype, new Proxy({}, { get: (target, key) => (typeof key === 'string' ? anything : undefined) }));
    return Object.assign(new GameUnderTest(), fields);
}

/** A wet chase replay of one car at 274 km/h with the player's speed button at `playback` (0: paused); it runs as drive()'s car does. */
function replay({ playback, seconds = 0, visualsV2 = true, fields = {} }) {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, visualsV2 });
    effects.setWet(true);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2000);
    const state = {
        x: 0, z: 0, heading: 0, vForward: 76, yawRate: 0, slip: 0, distance: 0, brake: 0, throttle: 1, offSurface: null, onKerb: false,
        surface: { height: 0, gradient: 0, bank: 0 },
    };
    const button = { playback };
    const game = gameInReplay({
        visualsV2,
        weather: 'wet',
        particles: effects,
        playerEmitter: effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: true }),
        camera,
        particleCameraPrev: new THREE.Vector3(),
        particleCameraConditions: {},
        particleCut: 0,
        replay: { attract: true },
        circuit: {},
        decorAnimations: [],
        feed: { shiftLatched: () => 0 },
        chaseCamera: { cut: 0, setDraft() {} },
        lastCutSerial: 1,
        effectTime: 0,
        tvDirector: {
            active: true, car: state, cutSerial: 1, onCar: false, shot: {}, drivetrain: { gear: 8, shifted: 0 },
            cameraMode: () => 'chase',
            playbackSpeed: () => button.playback,
            // As tvDirector.js: the car covers its recording at the button's speed, and the chase camera goes with it.
            update(dt) {
                state.z += state.vForward * dt * button.playback;
                camera.position.set(0, 3.4, state.z - 12);
                camera.lookAt(0, 1.1, state.z + 10);
                return false;
            },
        },
        ...fields,
    });
    return {
        effects, state, button, pool: effects.mist,
        run(frame) {
            for (let k = 0; k < seconds * 60; k++) {
                game._replayFrame(1 / 60);
                frame(k);
            }
        },
        step: () => game._replayFrame(1 / 60),
    };
}

check('a wet replay at 0.5×, 1× and 2×: the plume stays behind the car and stands, and the streaks see the camera at the car\'s own speed; a pause holds every particle and streak; without visualsV2 the frame\'s own time', () => {
    const behind = [8, 12, 16, 20];
    for (const playback of [0.5, 1, 2]) {
        const car = replay({ playback, seconds: 14 });
        let ahead = 0;
        let all = 0;
        const run = (frame) => car.run((k) => {
            frame(k);
            for (let i = 0; k >= 240 && i < car.pool.capacity; i++) {
                if (car.pool.life[i] <= 0) continue;
                all++;
                ahead += car.pool.positions[i * 3 + 2] > car.state.z + P26_BOUNDS.min[2] ? 1 : 0;
            }
        });
        const water = plumeFromTheSide({ hz: 60, seconds: 12, behind, car: { ...car, run } });
        const share = behind.map((_, d) => water.at(d, 2.5));
        const eye = car.effects.streakUniforms.uCamVel.value;
        console.log(`  ${playback}×: ${((100 * ahead) / all).toFixed(0)} % of the puffs ahead of the tail; ${share.map((v) => (100 * v).toFixed(1)).join(' / ')} % hidden 2.5 m up at 8 / 12 / 16 / 20 m; the streaks' camera at ${eye.length().toFixed(1)} m/s`);
        // On the frame's own time over half of the puffs were ahead of the tail at 0.5×: the wake is faster than a car shown at half its speed.
        assert.ok(ahead / all < 0.12, `${playback}×: behind the car (${(ahead / all).toFixed(2)} ahead of the tail)`);
        assert.ok(share.every((v) => v >= 0.04), `${playback}×: it stands (${share.map((v) => v.toFixed(3))} hidden 2.5 m up)`);
        // A streak is the particle's velocity less the camera's: both in the replay's time.
        assert.ok(Math.abs(eye.length() - 76) < 0.5, `${playback}×: the streaks' camera at the car's own speed (${eye.length().toFixed(1)} m/s)`);

        const arrays = [car.pool, car.effects.spray].flatMap((pool) => [pool.positions, pool.params, pool.life]);
        const held = arrays.map((array) => array.slice());
        const speed = eye.toArray();
        car.button.playback = 0;
        for (let k = 0; k < 30; k++) car.step();
        // Within the rounding of the pools' floats.
        const moved = Math.max(...arrays.map((array, a) => array.reduce((most, value, i) => Math.max(most, Math.abs(value - held[a][i])), 0)));
        assert.ok(moved < 1e-6, `paused: no particle moves, ages or is born (${moved})`);
        assert.deepEqual(eye.toArray(), speed, 'paused: no streak turns');
    }
    for (const [visualsV2, playback, particles, rest] of [[true, 0.5, 1 / 120, 1 / 60], [true, 2, 1 / 30, 1 / 60], [false, 0.5, 1 / 60, 1 / 60], [false, 2, 1 / 60, 1 / 60], [false, 0, 0, 0]]) {
        const got = {};
        replay({
            playback,
            visualsV2,
            fields: {
                playerEmitter: { emit: (dt) => { got.emit = dt; } },
                particles: { update: (dt) => { got.pools = dt; }, cameraMotion: new Float64Array(5), commitCameraMotion() {} },
                playerSkidWriter: { write: (dt) => { got.skids = dt; } },
                skidMarks: { update: (dt) => { got.marks = dt; } },
                _updateExposure: (dt) => { got.exposure = dt; },
            },
        }).step();
        assert.deepEqual(got, { emit: particles, pools: particles, skids: rest, marks: rest, exposure: rest }, `visualsV2 ${visualsV2}, ${playback}×: the time that each of them gets`);
    }
});

/**
 * The shared vertex shader's near-cull block as a JS function: the GLSL
 * between the near-cull markers, translated line by line (float → let).
 */
function nearCullFromShader() {
    const effects = new ParticleEffects(new THREE.Scene(), {});
    const vertex = effects.smoke.mesh.material.vertexShader;
    const match = /\/\/ near-cull:begin\n([\s\S]*?)\/\/ near-cull:end/.exec(vertex);
    assert.ok(match, 'the vertex shader carries the near-cull block');
    assert.match(vertex, /uniform vec2 uNearCull;/, 'uNearCull is declared');
    assert.match(vertex, /uniform float uSizeCap;/, 'uSizeCap is declared');
    for (const pool of [effects.smoke, effects.sparks]) {
        assert.equal(pool.mesh.material.vertexShader, vertex, 'one shared vertex shader (no new program)');
        assert.ok(!('NEAR_CULL' in pool.mesh.material.defines), 'no define');
    }
    const body = match[1].replace(/\bfloat\s+/g, 'let ');
    assert.doesNotMatch(body, /\bvec[234]\b|\bmat[234]\b/, 'the block is scalar (translatable)');
    // Evaluates only this repository's own shader constant (no outside input).
    // eslint-disable-next-line no-new-func
    return new Function('uNearCull', 'uSizeCap', 'dist', 'drawSize', 'alpha', 'smoothstep', 'step', 'min', `${body}\nreturn [drawSize, alpha];`);
}

const glslStep = (edge, x) => (x < edge ? 0 : 1);

check('uNearCull zeroes quads under x, fades them in up to y; (0, 0) changes nothing', () => {
    const nearCull = nearCullFromShader();
    for (const [x, y] of [NEAR_CULL.smoke, NEAR_CULL.spray, NEAR_CULL.mist]) {
        for (const dist of [0.05, 0.3, x * 0.5, x - 1e-4]) {
            const [size, alpha] = nearCull({ x, y }, 0, dist, 0.8, 0.5, glslSmoothstep, glslStep, Math.min);
            assert.equal(size, 0, `(${x}, ${y}) at ${dist} m: collapsed`);
            assert.equal(alpha, 0, `(${x}, ${y}) at ${dist} m: no alpha`);
        }
        const [midSize, midAlpha] = nearCull({ x, y }, 0, (x + y) / 2, 0.8, 0.5, glslSmoothstep, glslStep, Math.min);
        assert.equal(midSize, 0.8, 'past x the quad keeps its size');
        assert.ok(midAlpha > 0 && midAlpha < 0.5, 'and fades in');
        const [farSize, farAlpha] = nearCull({ x, y }, 0, y + 0.01, 0.8, 0.5, glslSmoothstep, glslStep, Math.min);
        assert.equal(farSize, 0.8);
        assert.equal(farAlpha, 0.5, 'past y: untouched');
    }
    for (const dist of [0.05, 1, 10]) {
        const [size, alpha] = nearCull({ x: 0, y: 0 }, 0, dist, 0.8, 0.5, glslSmoothstep, glslStep, Math.min);
        assert.equal(size, 0.8, '(0, 0): size untouched');
        assert.equal(alpha, 0.5, '(0, 0): alpha untouched');
    }
});

check('the fill guard: uSizeCap caps a quad at cap × view depth, keeps its alpha, leaves far quads and cap 0 alone', () => {
    const nearCull = nearCullFromShader();
    const [x, y] = NEAR_CULL.mist;
    const cap = SIZE_CAP.mist;
    assert.ok(cap > 0 && cap <= 0.5 && SIZE_CAP.spray > 0 && SIZE_CAP.smoke === 0, 'mist and spray capped, smoke not (chase-view clouds)');
    for (const dist of [x + 0.5, 6, 10]) {
        const [size, alpha] = nearCull({ x, y }, cap, dist, 4.5, 0.5, glslSmoothstep, glslStep, Math.min);
        assert.ok(Math.abs(size - cap * dist) < 1e-12, `a 4.5 m puff at ${dist} m spans ${cap} m per metre (${size})`);
        assert.equal(alpha, 0.5 * glslSmoothstep(x, y, dist), 'its alpha is only the near fade (no compensation)');
    }
    const [farSize] = nearCull({ x, y }, cap, 4.5 / cap + 0.1, 4.5, 0.5, glslSmoothstep, glslStep, Math.min);
    assert.equal(farSize, 4.5, 'past 4.5 / cap m the quad keeps its size');
    const [offSize] = nearCull({ x, y }, 0, 6, 4.5, 0.5, glslSmoothstep, glslStep, Math.min);
    assert.equal(offSize, 4.5, 'cap 0: no cap');
    // The fragment stops transparent texels before the soft particles' depth fetch.
    const fragment = new ParticleEffects(new THREE.Scene(), {}).smoke.mesh.material.fragmentShader;
    const early = fragment.indexOf('if (alpha < 0.003) discard;');
    const soft = fragment.indexOf('#ifdef SOFT\n            // ');
    const fetch = fragment.indexOf('texture2D(uDepth');
    assert.ok(early > 0 && soft > early && fetch > soft, `early discard ${early} < soft block ${soft} < depth fetch ${fetch}`);
    assert.equal(fragment.split('if (alpha < 0.003) discard;').length - 1, 2, 'and again after the soft factor');
});

check('flag off (L4): today\'s pools, rates and near cull; no mist, no own mist', () => {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 } });
    effects.setWet(true);
    assert.equal(effects.spray.capacity, POOL_CAPACITY.spray, '512 spray');
    assert.equal(effects.mist, null, 'no mist pool');
    assert.equal(effects.pools.length, 3, 'smoke, sparks, spray');
    for (const pool of effects.pools) {
        assert.deepEqual(pool.uniforms.uNearCull.value.toArray(), [0, 0], 'near cull off');
        assert.equal(pool.uniforms.uSizeCap.value, 0, 'no size cap');
    }
    const presets = new Map();
    for (const pool of effects.pools) {
        const spawnFrom = pool.spawnFrom.bind(pool);
        pool.spawnFrom = (s, preset) => {
            presets.set(preset, (presets.get(preset) ?? 0) + 1);
            spawnFrom(s, preset);
        };
    }
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: true });
    const state = { x: 0, z: 0, heading: 0, vForward: 60, yawRate: 0, slip: 0 };
    for (let frame = 0; frame < 300; frame++) {
        state.z += 1;
        emitter.emit(1 / 60, state, { height: 0, gradient: 0, bank: 0 }, { offSurface: null, onKerb: false }, { brake: 0, throttle: 1 }, undefined);
    }
    const droplets = presets.get(PRESET.spray) ?? 0;
    assert.ok(Math.abs(droplets - 5 * 220 * 0.75) < 15, `220/s × min(1.5, v/80): ${droplets} in 5 s`);
    assert.equal(presets.get(PRESET.sprayV2) ?? 0, 0, 'no living droplets');
    assert.equal(presets.get(PRESET.ownMist) ?? 0, 0, 'no own mist');
    assert.equal(presets.get(PRESET.mist) ?? 0, 0, 'no plume');
});

check('setVisualsV2: the spray pool is rebuilt at 768, the mist pool and near cull come on', () => {
    const scene = new THREE.Scene();
    const effects = new ParticleEffects(scene, { quality: { particles: 1 } });
    effects.setWet(true);
    const old = effects.spray;
    effects.setVisualsV2(true);
    assert.notEqual(effects.spray, old);
    assert.equal(effects.spray.capacity, POOL_CAPACITY.sprayV2);
    assert.ok(!scene.children.includes(old.mesh), 'the old pool left the scene');
    assert.ok(scene.children.includes(effects.mist.mesh), 'the mist pool is in the scene');
    assert.deepEqual(effects.smoke.uniforms.uNearCull.value.toArray(), [...NEAR_CULL.smoke]);
    assert.deepEqual(effects.spray.uniforms.uNearCull.value.toArray(), [...NEAR_CULL.spray]);
    assert.deepEqual(effects.mist.uniforms.uNearCull.value.toArray(), [...NEAR_CULL.mist]);
    assert.deepEqual(effects.sparks.uniforms.uNearCull.value.toArray(), [0, 0], 'sparks keep theirs');
    assert.equal(effects.smoke.uniforms.uSizeCap.value, SIZE_CAP.smoke);
    assert.equal(effects.spray.uniforms.uSizeCap.value, SIZE_CAP.spray);
    assert.equal(effects.mist.uniforms.uSizeCap.value, SIZE_CAP.mist);
    assert.equal(effects.sparks.uniforms.uSizeCap.value, 0);
    // Off the rescue tier the mist is lit (ultra 6.2: HG sun, rain-light in-scatter); on R it shares today's program.
    assert.equal(effects.mist.mesh.material.vertexShader, VERTEX_MIST, 'the lit mist');
    assert.equal(effects.mist.mesh.material.fragmentShader, FRAGMENT_MIST);
    assert.equal(effects.mist.mesh.renderOrder, effects.smoke.mesh.renderOrder);
    effects.dispose();
    assert.equal(scene.children.length, 0, 'dispose removes every pool');
});

check('phones: no mist pool, every car\'s plume into the existing 256 spray pool, thinned by the ladder\'s lever; own mist in the smoke pool', () => {
    const effects = new ParticleEffects(new THREE.Scene(), { lowPower: true, visualsV2: true });
    effects.setWet(true);
    assert.equal(effects.mist, null, 'no mist pool: no new draw');
    assert.equal(effects.spray.capacity, 256, '512 × 0.5, as today');
    assert.equal(effects.pools.length, 3);
    /** What one car's emitter puts into each pool in 10 s at 60 m/s, by preset. */
    const made = (options) => {
        const car = drive({ lowPower: true, speed: 60, seconds: 10, ...options });
        const count = new Map();
        for (const pool of car.effects.pools) {
            const spawnFrom = pool.spawnFrom.bind(pool);
            pool.spawnFrom = (s, preset) => {
                assert.ok(preset !== PRESET.mist || pool === car.effects.spray, 'the plume goes into the spray pool');
                count.set(preset, (count.get(preset) ?? 0) + 1);
                spawnFrom(s, preset);
            };
        }
        car.run(() => {});
        return count;
    };
    const expected = 10 * 0.5 * mistRate(60);
    const rival = made({});
    assert.deepEqual([...rival.keys()], [PRESET.mist], 'a rival\'s emitter (sparksOnly, no hero) makes its plume and nothing else');
    assert.ok(Math.abs(rival.get(PRESET.mist) - expected) <= 2, `half the desktop's puffs: ${rival.get(PRESET.mist)} of ${expected.toFixed(0)} in 10 s`);
    assert.ok(Math.abs(made({ lever: 0.5 }).get(PRESET.mist) - expected / 2) <= 2, 'the phone ladder\'s particleDensity thins it');
    assert.ok(Math.abs(made({ ownCar: true }).get(PRESET.mist) - expected) <= 2, 'the player\'s own car has it in chase and on TV');
    assert.equal(made({ ownCar: true, onboard: true }).get(PRESET.mist), undefined, 'and makes none behind the cockpit camera');
    // The plume and the player's droplets share that pool and its one erosion: the plume is torn a quarter as fast, the droplets as ever.
    const shared = drive({ lowPower: true, speed: 60, seconds: 2, ownCar: true });
    const torn = [0, 0];
    shared.run(() => {
        const { params, sprites, life, maxLife, capacity } = shared.pool;
        for (let i = 0; i < capacity; i++) {
            if (life[i] > 0 && params[i * 4 + 1] > 0) {
                const droplet = sprites[i * 2 + 1];
                torn[droplet]++;
                assert.ok(Math.abs(params[i * 4 + 3] - (1 - life[i] / maxLife[i]) * (droplet ? 1 : 0.25)) < 1e-6, 'what the shader takes for the age');
            }
        }
    });
    assert.ok(torn[0] > 100 && torn[1] > 100 && shared.pool.uniforms.uErode.value === 0.8, `both live in the pool (${torn})`);
    const own = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: true });
    const before = effects.smoke.head;
    const state = { x: 0, z: 0, heading: 0, vForward: 60, yawRate: 0, slip: 0 };
    for (let frame = 0; frame < 60; frame++) {
        own.emit(1 / 60, state, { height: 0, gradient: 0, bank: 0 }, { offSurface: null, onKerb: false }, { brake: 0, throttle: 1 }, undefined);
    }
    const count = (effects.smoke.head - before + effects.smoke.capacity) % effects.smoke.capacity;
    assert.ok(count >= 3 && count <= 6, `own front-tyre mist ≈ 10/s × min(1, v/40) × density 0.5: ${count} in 1 s`);
});

check('the sky behind a phone\'s plume: by day in the rain a sunlit puff is no brighter than the horizon on any circuit, so it lifts it by less than 10 %; at night a floodlit one lifts the black sky by less than the flash step, up to 40 % opacity', () => {
    const luminance = (rgb) => {
        const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    let days = 0;
    let worst = -Infinity;
    let worstNight = 0;
    for (const slug of Object.keys(CIRCUITS)) {
        // The phone's wet light, as Game sets it up: the atmosphere's exposure, fog and sun, and the particles' own ambient.
        const circuit = circuitFor(slug);
        const night = circuit.look.preset === 'night';
        const renderer = { toneMappingExposure: circuit.atmosphere.exposure };
        const scene = new THREE.Scene();
        scene.fog = new THREE.Fog(circuit.atmosphere.fogColor, 1, 2);
        const atmosphere = createAtmosphere({ renderer, scene, circuit, slug, visualsV2: true, wet: true, lowPower: true, hemisphere: new THREE.HemisphereLight() });
        if (!night) {
            atmosphere.sampleSky({ bands: domeBands(circuit, 256, { horizon: new THREE.Color(), zenith: new THREE.Color() }) });
        }
        const light = atmosphere.lightingSnapshot(createLightingSnapshot());
        const effects = new ParticleEffects(new THREE.Scene(), { lowPower: true, circuit, visualsV2: true });
        effects.setWet(true);
        effects.setSun(light.sunDir, night ? new THREE.Color(circuit.atmosphere.sunColor) : light.sunColor, (atmosphere.sunIntensity ?? circuit.atmosphere.sunIntensity) * light.sunScale);
        const { uSunColor, uAmbient } = effects.spray.uniforms;
        const shown = (rgb) => neutralToneMap(rgb, renderer.toneMappingExposure).map((c) => {
            const v = Math.min(1, Math.max(0, c));
            return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
        });
        // The brightest texel (1) of a puff turned to the sun, at the mist's colour (MIST_COLOR).
        const puff = shown([0.8, 0.82, 0.86].map((c, k) => c * (uAmbient.value.toArray()[k] + uSunColor.value.toArray()[k])));
        const sky = shown(scene.fog.color.toArray());
        for (const opacity of [0.1, 0.25, 0.4]) {
            // A phone blends the encoded colours.
            const lift = luminance(sky.map((c, k) => c * (1 - opacity) + puff[k] * opacity)) - luminance(sky);
            if (night) {
                worstNight = Math.max(worstNight, lift);
                assert.ok(lift < 0.1, `${slug}: +${lift.toFixed(3)} of the maximum at ${opacity}`);
            } else {
                worst = Math.max(worst, lift / luminance(sky));
            }
        }
        days += night ? 0 : 1;
        atmosphere.dispose();
    }
    console.log(`  ${days} circuits by day: the plume lifts the horizon by ${(100 * worst).toFixed(1)} % at most (10–40 % opacity); by night +${worstNight.toFixed(3)} of the maximum`);
    assert.ok(days >= 18 && worst < 0.1, `the sky lifts by less than 10 % (${(100 * worst).toFixed(1)} %)`);
});

// ── The fill guard in a wet train, from the onboard eye ─────────────────────
const smoothstepJs = glslSmoothstep;

/**
 * Full-screen layers a pool's live quads cover from `camera`, projected
 * independently of the pool's own estimate: each quad sized as the vertex
 * shader sizes it (near collapse, size cap; droplets stretched to ≤ 0.6 m),
 * clipped to the frame.
 */
function screenLayers(pool, camera, tanH, tanV, stretched = false) {
    const collapse = pool.uniforms.uNearCull.value.x;
    const cap = pool.uniforms.uSizeCap.value;
    const view = new THREE.Vector3();
    let sum = 0;
    for (let i = 0; i < pool.capacity; i++) {
        if (pool.life[i] <= 0) continue;
        view.set(pool.positions[i * 3], pool.positions[i * 3 + 1], pool.positions[i * 3 + 2]).applyMatrix4(camera.matrixWorldInverse);
        const depth = -view.z;
        if (depth <= 0.05 || depth < collapse) continue;
        let size = pool.params[i * 4];
        if (cap > 0) size = Math.min(size, cap * depth);
        const hx = size / 2;
        const hy = stretched ? Math.min(size, 0.6) / 2 : size / 2;
        const x0 = Math.max(-1, (view.x - hx) / (depth * tanH));
        const x1 = Math.min(1, (view.x + hx) / (depth * tanH));
        const y0 = Math.max(-1, (view.y - hy) / (depth * tanV));
        const y1 = Math.min(1, (view.y + hy) / (depth * tanV));
        if (x1 > x0 && y1 > y0) sum += ((x1 - x0) * (y1 - y0)) / 4;
    }
    return sum;
}

/**
 * The player onboard (a design eye 4.5° down, 75° horizontal FOV at 16:9)
 * behind `rivals` wet cars at 75 m/s, the nearest `gap` m ahead, the rest
 * 15 m apart; returns the mean and peak layers after 3 s. On a phone the
 * plumes share the spray pool: `mist` is then that whole pool.
 */
function wetTrain({ hz, gap, rivals, visualsV2 = true, lowPower = false, seconds = 9 }) {
    const effects = new ParticleEffects(new THREE.Scene(), { visualsV2, lowPower, quality: { particles: lowPower ? 0.5 : 1 } });
    effects.setWet(true);
    effects.setOnboard(true);
    const plumes = effects.mist ?? (visualsV2 ? effects.spray : null);
    const speed = 75;
    const cars = [];
    for (let i = 0; i <= rivals; i++) {
        const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: i === 0, sparksOnly: lowPower && i > 0 });
        const z = i === 0 ? 0 : gap + 15 * (i - 1);
        cars.push({ emitter, state: { x: i === 0 ? 0 : ((i % 2) * 4 - 2) * (i > 1 ? 1 : 0), z, heading: 0, vForward: speed, yawRate: 0, slip: 0 } });
    }
    const aspect = 16 / 9;
    const tanH = Math.tan((37.5 * Math.PI) / 180);
    const tanV = tanH / aspect;
    const camera = new THREE.PerspectiveCamera((2 * Math.atan(tanV) * 180) / Math.PI, aspect, 0.05, 2000);
    const surface = { height: 0, gradient: 0, bank: 0 };
    const sim = { offSurface: null, onKerb: false };
    const input = { brake: 0, throttle: 1 };
    const dt = 1 / hz;
    const out = { mist: 0, spray: 0, total: 0, peak: 0, estimate: 0, scale: 0, minScale: 1, frames: 0 };
    for (let frame = 0; frame < seconds * hz; frame++) {
        for (const car of cars) car.state.z += speed * dt;
        const eyeZ = cars[0].state.z + 0.13;
        camera.position.set(-0.03, 0.672, eyeZ);
        camera.lookAt(-0.03, 0.672 - Math.tan((4.5 * Math.PI) / 180) * 10, eyeZ + 10);
        camera.updateMatrixWorld();
        for (const car of cars) car.emitter.emit(dt, car.state, surface, sim, input, undefined);
        effects.update(dt, camera);
        if (frame < 3 * hz) continue;
        const mist = plumes ? screenLayers(plumes, camera, tanH, tanV) : 0;
        const spray = plumes === effects.spray ? 0 : screenLayers(effects.spray, camera, tanH, tanV, true);
        out.mist += mist;
        out.spray += spray;
        out.total += mist + spray;
        out.peak = Math.max(out.peak, mist + spray);
        out.estimate += effects.mistGovernor[2];
        out.scale += effects.mistGovernor[0];
        out.minScale = Math.min(out.minScale, effects.mistGovernor[0]);
        out.frames++;
    }
    for (const key of ['mist', 'spray', 'total', 'estimate', 'scale']) out[key] /= out.frames;
    return out;
}

check('the mist fill guard: six wet cars ahead of the onboard eye hold the mist near the budget (30/60/144 Hz); one rival is never governed', () => {
    for (const hz of RATES) {
        for (const gap of [15, 30]) {
            const run = wetTrain({ hz, gap, rivals: 5 });
            console.log(`  ${hz} Hz, 5 rivals from ${gap} m: mist ${run.mist.toFixed(2)} layers (pool estimate ${run.estimate.toFixed(2)}), spray ${run.spray.toFixed(2)}, total ${run.total.toFixed(2)} (peak ${run.peak.toFixed(2)}), mist rate × ${run.scale.toFixed(2)}`);
            assert.ok(Math.abs(run.estimate - run.mist) < 0.02 * Math.max(1, run.mist), 'the pool\'s estimate matches the independent projection');
            assert.ok(run.mist < MIST_FILL.budget * 1.12, `the mist settles near the ${MIST_FILL.budget}-layer budget (${run.mist.toFixed(2)})`);
            assert.ok(run.total < 2.1 && run.peak < 2.7, `spray + mist stay near two layers (${run.total.toFixed(2)}, peak ${run.peak.toFixed(2)})`);
            assert.ok(run.scale < 0.9 && run.minScale >= MIST_FILL.minScale, 'the governor thinned the mist, within its floor');
        }
    }
    for (const hz of [30, 60]) {
        const phone = wetTrain({ hz, gap: 15, rivals: 5, lowPower: true });
        console.log(`  phone ${hz} Hz, 5 rivals from 15 m: ${phone.mist.toFixed(2)} layers (pool estimate ${phone.estimate.toFixed(2)}), peak ${phone.peak.toFixed(2)}, mist rate × ${phone.scale.toFixed(2)}`);
        assert.ok(Math.abs(phone.estimate - phone.mist) < 0.02 * Math.max(1, phone.mist), 'a phone measures the pool its plumes share');
        assert.ok(phone.mist < MIST_FILL.budget * 0.5 * 1.15 && phone.peak < 1, `half the density, half the budget (${phone.mist.toFixed(2)}, peak ${phone.peak.toFixed(2)})`);
    }
    const single = wetTrain({ hz: 60, gap: 30, rivals: 1 });
    console.log(`  one rival at 30 m: mist ${single.mist.toFixed(2)} layers, rate × ${single.scale.toFixed(3)}`);
    assert.ok(single.mist < MIST_FILL.budget && single.minScale > 0.999, 'a single wet rival keeps its full mist');
    const off = wetTrain({ hz: 60, gap: 15, rivals: 5, visualsV2: false, seconds: 5 });
    assert.equal(off.mist, 0, 'flag off: no mist pool');
    assert.equal(off.scale, 1, 'and no governor');
});

check('syncDepthTexture: every pool is SOFT before the warm-up compile, phones stay hard; setWarmDraw draws every pool in the warm-up frames, then restores it', () => {
    const depth = new THREE.DepthTexture(4, 4);
    const effects = new ParticleEffects(new THREE.Scene(), { visualsV2: true, quality: { particles: 1 } });
    effects.setWet(true);
    effects.setDepth(() => depth);
    assert.ok(effects.pools.length >= 4, `${effects.pools.length} pools`);
    assert.ok(effects.pools.every((pool) => !('SOFT' in pool.mesh.material.defines)), 'hard until a draw or the sync');
    const versions = effects.pools.map((pool) => pool.mesh.material.version);
    effects.syncDepthTexture();
    assert.ok(effects.pools.every((pool) => 'SOFT' in pool.mesh.material.defines && pool.uniforms.uDepth.value === depth), 'all SOFT');
    assert.ok(effects.pools.every((pool, i) => pool.mesh.material.version > versions[i]), 'each program rebuilt once, now');
    const settled = effects.pools.map((pool) => pool.mesh.material.version);
    effects.syncDepthTexture();
    assert.deepEqual(effects.pools.map((pool) => pool.mesh.material.version), settled, 'a second sync changes nothing');
    const phone = new ParticleEffects(new THREE.Scene(), { lowPower: true, visualsV2: true });
    phone.setWet(true);
    phone.setDepth(() => depth);
    phone.syncDepthTexture();
    assert.ok(phone.pools.every((pool) => !('SOFT' in pool.mesh.material.defines)), 'lowPower: hard');

    // setWarmDraw: the warm-up frames draw every pool (empty ones with alpha 0), then all is as before.
    const before = effects.pools.map((pool) => [pool.mesh.visible, pool.mesh.frustumCulled]);
    effects.setWarmDraw(true);
    effects.setWarmDraw(true);
    assert.ok(effects.pools.every((pool) => pool.mesh.visible && !pool.mesh.frustumCulled), 'all drawn, unculled');
    assert.ok(effects.pools.every((pool) => pool.params.every((v, i) => i % 4 !== 1 || v === 0)), 'the empty pools carry alpha 0');
    effects.setWarmDraw(false);
    effects.setWarmDraw(false);
    assert.deepEqual(effects.pools.map((pool) => [pool.mesh.visible, pool.mesh.frustumCulled]), before, 'restored');
});

check('the mist pool never uploads aVel (billboards only); the spray pool still does', () => {
    const effects = new ParticleEffects(new THREE.Scene(), { visualsV2: true, quality: { particles: 1 } });
    effects.setWet(true);
    assert.equal(PRESET.mist.kind, 0, 'the mist preset is a billboard');
    assert.equal(effects.mist.velocityUnused, true);
    assert.equal(effects.spray.velocityUnused, false);
    const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const attributes = effects.mist.mesh.geometry.attributes;
    const before = { vel: attributes.aVel.version, color: attributes.aColor.version };
    const state = { x: 0, z: 0, heading: 0, vForward: 70, yawRate: 0, slip: 0 };
    for (let frame = 0; frame < 60; frame++) {
        state.z += 70 / 60;
        emitter.emit(1 / 60, state, { height: 0, gradient: 0, bank: 0 }, { offSurface: null, onKerb: false }, { brake: 0, throttle: 1 }, undefined);
        effects.tick(1 / 60);
    }
    assert.ok(attributes.aColor.version > before.color, 'mist spawned (colour uploaded)');
    assert.equal(attributes.aVel.version, before.vel, 'no aVel upload for the mist');
    assert.ok(effects.spray.mesh.geometry.attributes.aVel.version > 0, 'the droplets upload theirs');
});

check('the own front-tyre mist shows from the onboard eye (30/60/144 Hz, 30–80 m/s), faint and never in the lens', () => {
    for (const hz of RATES) {
        for (const speed of [30, 50, 80]) {
            const effects = new ParticleEffects(new THREE.Scene(), { visualsV2: true, quality: { particles: 1 } });
            effects.setWet(true);
            const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: true });
            const aspect = 16 / 9;
            const tanH = Math.tan((43 * Math.PI) / 180);
            const tanV = tanH / aspect;
            const camera = new THREE.PerspectiveCamera((2 * Math.atan(tanV) * 180) / Math.PI, aspect, 0.05, 2000);
            const state = { x: 0, z: 0, heading: 0, vForward: speed, yawRate: 0, slip: 0 };
            const dt = 1 / hz;
            const [near, full] = NEAR_CULL.smoke;
            let visibleFrames = 0;
            let frames = 0;
            let peakAlpha = 0;
            const view = new THREE.Vector3();
            for (let frame = 0; frame < 6 * hz; frame++) {
                state.z += speed * dt;
                camera.position.set(-0.03, 0.672, state.z + 0.13);
                camera.lookAt(-0.03, 0.672 - Math.tan((4.5 * Math.PI) / 180) * 10, state.z + 10.13);
                camera.updateMatrixWorld();
                emitter.emit(dt, state, { height: 0, gradient: 0, bank: 0 }, { offSurface: null, onKerb: false }, { brake: 0, throttle: 1 }, undefined);
                effects.update(dt, camera);
                if (frame < hz) continue;
                frames++;
                const pool = effects.smoke;
                let seen = false;
                for (let i = 0; i < pool.capacity; i++) {
                    if (pool.life[i] <= 0) continue;
                    view.set(pool.positions[i * 3], pool.positions[i * 3 + 1], pool.positions[i * 3 + 2]).applyMatrix4(camera.matrixWorldInverse);
                    const depth = -view.z;
                    if (depth < near) continue;
                    const half = pool.params[i * 4] / 2;
                    const inFrame = Math.abs(view.x) - half < depth * tanH && Math.abs(view.y) - half < depth * tanV;
                    const alpha = pool.params[i * 4 + 1] * smoothstepJs(near, full, depth);
                    if (inFrame && alpha > 0.01) {
                        seen = true;
                        peakAlpha = Math.max(peakAlpha, alpha);
                    }
                }
                if (seen) visibleFrames++;
            }
            const share = visibleFrames / frames;
            if (hz === 60) console.log(`  ${speed} m/s: own mist in view on ${(share * 100).toFixed(0)}% of frames, peak effective alpha ${peakAlpha.toFixed(3)}`);
            assert.ok(share > 0.8, `${hz} Hz ${speed} m/s: visible on ${(share * 100).toFixed(0)}% of frames`);
            assert.ok(peakAlpha > 0.03 && peakAlpha <= WET_SPRAY.ownAlpha + 1e-9, `faint (peak ${peakAlpha.toFixed(3)} ≤ ${WET_SPRAY.ownAlpha})`);
        }
    }
});

// ── Ultra U2: droplets at the hero rate, the τ table, the lit mist, R ──────
check('ultra 6.1: the maximum droplet rate (the player\'s car in chase and both heroes at the hero rate, three others, 92 m/s, density 1.5) never overwrites a live droplet before 80% of its life (30/60/144 Hz)', () => {
    for (const hz of RATES) {
        const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1.5 }, visualsV2: true });
        effects.setWet(true);
        const record = watchOverwrites(effects.spray);
        const cars = [];
        for (let i = 0; i < 6; i++) {
            // Heroes: two seats (raceLife HEROES); the player's own car counts as one in chase.
            const emitter = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 }, { ownCar: i === 0 });
            emitter.hero[0] = i === 1 || i === 2 ? 1 : 0;
            cars.push({ emitter, state: { x: (i % 2) * 3 - 1.5, z: Math.floor(i / 2) * 12, heading: 0, vForward: 92, yawRate: 0, slip: 0 } });
        }
        const dt = 1 / hz;
        for (let frame = 0; frame < 5 * hz; frame++) {
            for (const car of cars) {
                car.state.z += 92 * dt;
                car.emitter.emit(dt, car.state, { height: 0, gradient: 0, bank: 0 }, { offSurface: null, onKerb: false }, { brake: 0, throttle: 1 }, undefined);
            }
            effects.tick(dt);
        }
        const rate = 1.5 * (3 * SPRAY_V2.hero * (92 / 80) ** SPRAY_V2.heroExponent + 3 * SPRAY_V2.other * Math.min(1.5, 92 / 80));
        console.log(`  ${hz} Hz: ${record.spawns} droplets (${rate.toFixed(0)}/s), ${record.overwrites} overwritten alive`);
        assert.ok(record.overwrites === 0 || record.minShare >= 0.8, `overwritten at ${(record.minShare * 100).toFixed(1)}%`);
        assert.ok(Math.abs(record.spawns - rate * 5) < 0.03 * rate * 5, 'the rates');
    }
});

/**
 * The τ table's closed form against a numeric integral of the density
 * σ0·(v/80)²·e^(−s/L)·e^(−(lat/2.5)²) along the ray, for cars at `gaps`.
 */
function numericTau(d, cars, trail) {
    let tau = 0;
    for (const { gap, speed, lateral } of cars) {
        if (gap <= 0 || gap > SPRAY_TAU.range) continue;
        const reach = Math.min(d, gap);
        const steps = 4000;
        let sum = 0;
        for (let k = 0; k < steps; k++) {
            const x = ((k + 0.5) / steps) * reach;
            // s metres behind the car: the eye is gap behind it, the sample x ahead of the eye.
            sum += SPRAY_TAU.sigma0 * (speed / 80) ** 2 * Math.exp(-(gap - x) / trail) * Math.exp(-((lateral / SPRAY_TAU.lateral) ** 2));
        }
        tau += (sum * reach) / steps;
    }
    return tau;
}

check('ultra 6.3: raceWear\'s τ(d) table (16 distances, 1.5–150 m) is within 2% of the numeric integral; zero when dry and in replay; L 90 m in low wind', () => {
    assert.equal(SPRAY_TAU_DISTANCES.length, 16);
    assert.ok(Math.abs(SPRAY_TAU_DISTANCES[0] - 1.5) < 1e-12 && Math.abs(SPRAY_TAU_DISTANCES[15] - 150) < 1e-9, 'log-spaced 1.5–150 m');
    for (let k = 1; k < 16; k++) {
        assert.ok(Math.abs(SPRAY_TAU_DISTANCES[k] / SPRAY_TAU_DISTANCES[k - 1] - 100 ** (1 / 15)) < 1e-9, 'a constant ratio');
    }
    // A straight in-memory track and rivals at known gaps, lateral offsets and speeds.
    // A straight track down +Z (surfaceRule projectPoint's fields), 2 m apart.
    const spacing = 2;
    const count = 2000;
    const track = {
        count,
        spacing,
        xs: new Float32Array(count),
        zs: Float32Array.from({ length: count }, (_, i) => i * spacing),
        nx: new Float32Array(count).fill(1),
        nz: new Float32Array(count),
        tx: new Float32Array(count),
        tz: new Float32Array(count).fill(1),
    };
    for (const [wind, trail] of [[9, SPRAY_TAU.trail], [2, SPRAY_TAU.calmTrail]]) {
        const atmosphere = { setVeil() {} };
        const wear = createRaceWear({ track, circuit: { look: { wind: { x: 0, z: 1, speed: wind } } }, particles: null, atmosphere, visualsV2: true });
        const cars = [{ gap: 12, speed: 80, lateral: 0.5 }, { gap: 35, speed: 60, lateral: -1.5 }, { gap: 70, speed: 90, lateral: 3 }, { gap: 130, speed: 80, lateral: 0 }];
        const eyeZ = 400;
        for (const [k, car] of cars.entries()) {
            const rig = { root: { position: { x: car.lateral, z: eyeZ + car.gap, y: 0 }, visible: true, rotation: { y: 0 } }, descriptors: P26, _dyn: {} };
            const sim = { state: { vForward: car.speed }, recovering: false, trackIndexHint: null, surface: { gradient: 0, bank: 0 } };
            wear.attachRival({ rig, sim, emitter: null }, k);
        }
        wear.setWet(true);
        const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 2000);
        camera.position.set(0, 1, eyeZ);
        const ctx = { race: null, sim: { state: { vForward: 80 }, trackIndexHint: null, recovering: false }, state: { vForward: 80 }, camera, wet: true };
        wear.frame(1 / 60, ctx);
        let worst = 0;
        for (let k = 0; k < 16; k++) {
            const expected = numericTau(SPRAY_TAU_DISTANCES[k], cars, trail);
            const got = wear.sprayTau[k];
            const error = expected > 1e-6 ? Math.abs(got - expected) / expected : Math.abs(got);
            worst = Math.max(worst, error);
        }
        console.log(`  wind ${wind} m/s (L ${trail} m): τ(1.5) ${wear.sprayTau[0].toFixed(4)}, τ(20) ${wear.sprayTau[7].toFixed(3)}, τ(150) ${wear.sprayTau[15].toFixed(3)}; worst ${(worst * 100).toFixed(3)}% off the integral`);
        assert.ok(worst < 0.02, `within 2% (${(worst * 100).toFixed(2)}%)`);
        assert.ok(wear.sprayTau[15] > wear.sprayTau[0], 'τ grows with distance');
        wear.setWet(false);
        assert.ok(wear.sprayTau.every((value) => value === 0), 'dry: zero');
        wear.setWet(true);
        wear.frame(1 / 60, ctx);
        wear.enterReplay();
        assert.ok(wear.sprayTau.every((value) => value === 0), 'replay: zero');
    }
});

/** HG normalised to 1 for isotropic scattering (VERTEX_MIST's hgPhase). */
const hgPhase = (c, g) => (1 - g * g) / (1 + g * g - 2 * g * c) ** 1.5;

check('ultra 6.2: the lit mist\'s Henyey–Greenstein terms stay in their bounds (g 0.55 sun, 0.4 lamps); the in-scatter falls off as 1/(1 + d²/1.44)', () => {
    assert.ok(VERTEX_MIST.includes('return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5);'), 'the GLSL mirrors hgPhase');
    assert.ok(VERTEX_MIST.includes('hgPhase(dot(-uSunWorld, toEye), 0.55)'), 'the sun at g 0.55');
    assert.ok(VERTEX_MIST.includes('/ (1.0 + d2 / 1.44)'), 'the lamp fall-off');
    for (const g of [0.55, 0.4]) {
        let low = Infinity;
        let high = 0;
        let mean = 0;
        const steps = 20000;
        for (let k = 0; k <= steps; k++) {
            const c = -1 + (2 * k) / steps;
            const p = hgPhase(c, g);
            low = Math.min(low, p);
            high = Math.max(high, p);
            mean += p / (steps + 1);
        }
        assert.ok(Math.abs(low - (1 - g) / (1 + g) ** 2) < 1e-9 && Math.abs(high - (1 + g) / (1 - g) ** 2) < 1e-9, `g ${g}: [${low.toFixed(3)}, ${high.toFixed(3)}]`);
        // Averaged over the sphere (uniform in cos θ) the phase is 1: energy is conserved.
        assert.ok(Math.abs(mean - 1) < 1e-3, `g ${g}: mean ${mean.toFixed(4)}`);
    }
    const peak = hgPhase(1, 0.55) * MIST_SUN_GAIN;
    console.log(`  sun: × ${(1 + peak / 1).toFixed(2)} toward the sun at most (HG 0.55 peak ${hgPhase(1, 0.55).toFixed(2)} × gain ${MIST_SUN_GAIN}); lamp peak ${hgPhase(1, 0.4).toFixed(2)}`);
    assert.ok(peak < 3, 'the sun term at most triples a puff\'s direct light');
    assert.ok(FRAGMENT_MIST.includes('+ uMistSun * vSunPhase)) + vScatter;'), 'the fragment adds both terms');
});

check('the rescue tier (visualsV2 on) keeps today\'s programs on every pool; wet and dry, desktop and phone', () => {
    const today = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 } });
    const vertex = today.smoke.mesh.material.vertexShader;
    const fragment = today.smoke.mesh.material.fragmentShader;
    for (const lowPower of [false, true]) {
        const effects = new ParticleEffects(new THREE.Scene(), { lowPower, quality: { particles: 1, shadows: 'off' }, visualsV2: true });
        effects.setWet(true);
        for (const pool of effects.pools) {
            const material = pool.mesh.material;
            assert.equal(material.vertexShader, vertex, 'R: today\'s vertex text');
            assert.equal(material.fragmentShader, fragment, 'R: today\'s fragment text');
            assert.ok(!('TITANIUM' in material.defines), 'no new define');
            assert.equal(pool.airX, null, 'no ultra pool');
        }
        assert.equal(effects.sparks, effects.sparksLegacy);
        // Leaving R mid-session brings the ultra pools; going back restores today's.
        effects.quality.shadows = 'high';
        effects.update(1 / 60, null);
        assert.ok(effects.sparks === effects.sparksV2, 'out of R: the ultra sparks');
        effects.quality.shadows = 'off';
        effects.update(1 / 60, null);
        assert.ok(effects.pools.every((pool) => pool.mesh.material.vertexShader === vertex && pool.mesh.material.fragmentShader === fragment), 'back in R: today\'s text again');
    }
});

// ── Allocation ─────────────────────────────────────────────────────────────
function probeFrame(leak) {
    const effects = new ParticleEffects(new THREE.Scene(), { quality: { particles: 1 }, visualsV2: true });
    effects.setWet(true);
    const phoneEffects = new ParticleEffects(new THREE.Scene(), { lowPower: true, visualsV2: true });
    phoneEffects.setWet(true);
    const rig = { axles: P26_AXLES, descriptors: P26 };
    const emitter = effects.createEmitter(rig, { ownCar: true });
    // 60 m/s: under the plank sparks' 72 (the legacy spark path is not this package's).
    const state = { x: 0, z: 0, heading: 0.3, vForward: 60, yawRate: 0, slip: 0 };
    const surface = { height: 0, gradient: 0, bank: 0 };
    const sim = { offSurface: null, onKerb: false };
    const input = { brake: 0, throttle: 1 };
    // A rival 20 m ahead: live mist in front of the camera for the governor to measure.
    const rival = effects.createEmitter({ axles: P26_AXLES, descriptors: P26 });
    const rivalState = { x: 0.5, z: 20, heading: 0.3, vForward: 60, yawRate: 0, slip: 0 };
    const phoneRival = phoneEffects.createEmitter(rig, { sparksOnly: true });
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 2000);
    camera.position.set(0, 0.7, 0);
    camera.lookAt(Math.sin(0.3) * 10, 0.7, Math.cos(0.3) * 10);
    camera.updateMatrixWorld();
    const kept = new Array(64).fill(null);
    const dt = 1 / 60;
    return (n) => {
        emitter.emit(dt, state, surface, sim, input, undefined);
        rival.emit(dt, rivalState, surface, sim, input, undefined);
        phoneRival.emit(dt, rivalState, surface, sim, input, undefined);
        effects.update(dt, camera);
        phoneEffects.update(dt, camera);
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('the living wet paths (droplets, mist, own mist; a phone rival\'s plume) and the fill governor allocate nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `emit + tick allocate ${clean.toFixed(1)} B/frame`);
    });
}

// ── GPU: the near cull on WebGL ────────────────────────────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { ParticleEffects, PRESET } from '/game/particles.js';

try {
    const width = 128;
    const height = 128;
    const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    const target = new THREE.WebGLRenderTarget(width, height);
    const gl = renderer.getContext();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 100);
    camera.updateMatrixWorld();

    function covered(depth, near, cap = 0, span = 0.3) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0, 0, 0);
        const effects = new ParticleEffects(scene, { visualsV2: true });
        effects.setWet(true);
        const pool = effects.spray;
        pool.uniforms.uNearCull.value.set(near[0], near[1]);
        pool.uniforms.uSizeCap.value = cap;
        const s = pool.scratch;
        s.fill(0);
        s[2] = -depth; s[6] = span * depth; s[7] = 1; s[8] = 1; s[9] = 1; s[10] = 1; s[12] = -10;
        pool.spawnFrom(s, PRESET.mist);
        pool.update(0.2);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        renderer.setRenderTarget(null);
        let lit = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 6) lit++;
        effects.dispose();
        return lit;
    }

    const near = [2, 4.5];
    const inside = covered(1, near);
    const fading = covered(3.2, near);
    const beyond = covered(6, near);
    const off = covered(1, [0, 0]);
    record('a quad nearer than x draws nothing', inside === 0, 'lit ' + inside);
    record('the same quad with the cull off draws', off > 50, 'lit ' + off);
    record('between x and y it draws (faded)', fading > 0, 'lit ' + fading);
    record('beyond y it draws', beyond > 0, 'lit ' + beyond);
    const wide = covered(8, near, 0, 0.9);
    const capped = covered(8, near, 0.3, 0.9);
    record('uSizeCap shrinks a wide quad (about (0.3 / 0.9)² of its pixels)', capped > 0 && capped < wide * 0.2, 'lit ' + capped + ' of ' + wide);
    record('no WebGL error (the shared program compiled, linked and drew)', gl.getError() === gl.NO_ERROR && off > 50);

    // Ultra 6.2: the lit mist program links; a rain light behind a puff (forward scattering) reddens it.
    function mist(lights) {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0, 0, 0);
        const effects = new ParticleEffects(scene, { visualsV2: true, quality: { particles: 1 } });
        effects.setWet(true);
        const pool = effects.mist;
        const s = pool.scratch;
        s.fill(0);
        s[2] = -6; s[6] = 2; s[7] = 0.6; s[8] = 0.8; s[9] = 0.8; s[10] = 0.8; s[12] = -10;
        pool.spawnFrom(s, PRESET.mist);
        pool.update(0.3);
        effects.setRearLights(lights);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        renderer.setRenderTarget(null);
        let red = 0;
        let green = 0;
        let lit = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            red += pixels[i];
            green += pixels[i + 1];
            if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 6) lit++;
        }
        const program = pool.mesh.material.vertexShader.includes('uRearLights');
        effects.dispose();
        return { red, green, lit, program };
    }
    const plain = mist(new Float32Array(16));
    const behind = new Float32Array(16);
    behind.set([0, 0, -8, 1]);
    const lit = mist(behind);
    record('the lit mist program links and draws', plain.program && plain.lit > 50 && gl.getError() === gl.NO_ERROR, 'lit ' + plain.lit);
    record('a rain light behind a puff turns it red (in-scatter)', lit.red > plain.red * 1.3 && lit.red / Math.max(1, lit.green) > plain.red / Math.max(1, plain.green) * 1.2,
        'red ' + plain.red + ' → ' + lit.red + ', green ' + plain.green + ' → ' + lit.green);
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'particles near cull', module: GPU_MODULE, minChecks: 8 });
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`СЕЛФТЕСТ ОК: particles, ${checks} checks.`);
