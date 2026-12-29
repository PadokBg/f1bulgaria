/**
 * The player's car wear and the race's wet veil (living cockpit WEAR, car
 * spec CL F4/F5/F6), on the „Падок P26" car: its descriptors from the
 * shipped contract (and a taller-tyred variant), its paint and front tyre
 * materials (carPaint.js) with carEffects' dirt patch:
 *   carWear
 *   - an off-line corner at 30 m/s raises pickup; on the line nothing grows;
 *   - 10 s on the line at 35 m/s² cleans at least 50%;
 *   - understeer raises grain on the outer front only (cornering); ρF at
 *     the limit in a straight line (braking) grains both fronts;
 *   - a 0.5 s lock-up at 60 m/s (car.js's lockBlend ramp) leaves flatSpot ≈ 0.4;
 *   - marbles = 1 − e^−E within 1e-6 (the closed form for constant inputs);
 *   - nose dust and tyre dirt follow their rates; reset gives 0;
 *   - the tyre vibration: (0.15°·pickup + 0.3°·flatSpot) × smoothstep(20, 60, v),
 *     one noise cell per wheel turn; 30/60/144 Hz agree;
 *   carWearPatches
 *   - marbles and tyre-wear install on the player's P26 paint and front tyre
 *     only (never the procedural car), the marbles zone follows the front hub, the
 *     desktop and phone variants resolve, uniforms move only by > 0.002,
 *     dispose removes both; the marbles' height edge is soft, the dirt
 *     noise is fetched only for nose dust, the derivatives sit before the
 *     zone test; the tyre patterns have whole cells per turn (no seam) and
 *     their detail fades with the tread's travel per rendered frame (car.js's
 *     visible spin, drift-checked against its source); with --gpu both
 *     variants compile and draw on WebGL, and the tread has no seam;
 *   raceWear
 *   - visualsV2 off: every method a no-op, nothing created;
 *   - the veil: ramps in (τ 0.35 s) and out (τ 0.9 s), never faster than
 *     1.0/s, 0 when dry, 0 at once in replay and after a reset, the same at
 *     30/60/144 Hz; rivals beside or behind give none;
 *   - tyreJitter written from the wear (× motionScale), 0 in replay;
 *   - phones: no plume of raceWear's own (the emitters make it, step 7 W7);
 *   - the rescue tier ('R') installs no wear shader patches;
 *   - wide or not follows the sim's centre verdict (applySimCentre);
 *   - frame() allocates nothing (TurboFan).
 *
 *   node scripts/game/car-wear-selftest.mjs [--no-gpu | --gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { buildCar } from '../../resources/js/game/car.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import { createCarEffects } from '../../resources/js/game/carEffects.js';
import { createPaintMaterial, createTyreMaterial } from '../../resources/js/game/carPaint.js';
import { WEAR, WEAR_RATES, createCarWear, resetCarWear, stepCarWear } from '../../resources/js/game/carWear.js';
import { MARBLES, MARBLES_PATCH, TYRE_WEAR, TYRE_WEAR_PATCH, UNIFORM_EPSILON, VISIBLE_SPIN, createWearPatches, tyreCounts } from '../../resources/js/game/carWearPatches.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { ParticleEffects } from '../../resources/js/game/particles.js';
import { VEIL, createRaceWear, wearShadersAllowed } from '../../resources/js/game/raceWear.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { POSE, SURFACE, createWheelProbe, probeWheels } from '../../resources/js/game/surfaceRule.js';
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
 * The P26 car's descriptors from the shipped contract (the GLB's
 * extras.padok), with the LOD0 lamp centroids and AABB carModel measures on
 * padok-car.glb (fixtures/p26-measured.mjs, held to the GLB by
 * car-descriptors-selftest).
 */
const P26 = padokDescriptors(PADOK_CAR_CONTRACT, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS });
/** A taller-tyred P26 export (0.33 m fronts): the zone and the cells per turn follow the descriptors, not a constant. */
const tall = (wheel) => ({ ...wheel, hub: [wheel.hub[0], 0.33, wheel.hub[2] + 0.05], radius: 0.33 });
const P26_TALL = padokDescriptors({
    ...PADOK_CAR_CONTRACT,
    wheels: { ...PADOK_CAR_CONTRACT.wheels, fl: tall(PADOK_CAR_CONTRACT.wheels.fl), fr: tall(PADOK_CAR_CONTRACT.wheels.fr) },
}, P26_LAMP_CENTROIDS, { bounds: P26_BOUNDS });
/** The template the P26 materials read (carPaint.js needs only extras.padok; no atlas in Node). */
const P26_TEMPLATE = { padok: PADOK_CAR_CONTRACT, atlas: null };
const DESCRIPTOR_SETS = [P26, P26_TALL];

const monza = createSimFromData(JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8')));
const track = monza.track;

const smoothstep = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
};

/** The sharpest corner of the racing line and a straight point far from any. */
function places() {
    let corner = 0;
    for (let i = 0; i < track.count; i++) {
        if (Math.abs(track.raceCurv[i]) > Math.abs(track.raceCurv[corner]) && track.halfWidths[i] > 5) corner = i;
    }
    let straight = 0;
    let quiet = 0;
    for (let i = 0; i < track.count; i++) {
        let calm = true;
        for (let k = -8; k <= 8 && calm; k++) calm = Math.abs(track.raceCurv[(i + k + track.count) % track.count]) < 1 / 2000;
        if (calm) {
            straight = i;
            quiet++;
            if (quiet > 10) break;
        }
    }
    return { corner, straight };
}
const PLACES = places();

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 3000 });
    process.exit(0);
}


/**
 * The car's pose at track point `index`, `fromLine` metres from the racing
 * line (+ towards the track normal), heading along the tangent; its wheels
 * probed with the given descriptors.
 */
function probeAt(index, fromLine, descriptors, speed, dt) {
    const probe = createWheelProbe();
    const lateral = track.raceOffset[index] + fromLine;
    probe.pose[POSE.X] = track.xs[index] + track.nx[index] * lateral;
    probe.pose[POSE.Z] = track.zs[index] + track.nz[index] * lateral;
    probe.pose[POSE.HEADING] = Math.atan2(track.tx[index], track.tz[index]);
    probe.pose[POSE.SPEED] = speed;
    probe.pose[POSE.DT] = dt;
    probeWheels(probe, { track, kerbSide: monza.kerbSide, runoffSide: monza.runoffSide, circuit: monza.circuit, trackIndexHint: index }, descriptors.wheels);
    return probe;
}

/** A wear state and its inputs for a constant condition. */
function wearWith(inputs, descriptors) {
    const wear = createCarWear();
    wear[WEAR.RADIUS] = descriptors.wheels.fl.radius;
    for (const [key, value] of Object.entries(inputs)) wear[WEAR[key]] = value;
    return wear;
}

function run(wear, probe, seconds, hz) {
    const dt = 1 / hz;
    wear[WEAR.DT] = dt;
    probe.pose[POSE.DT] = dt;
    for (let i = 0; i < Math.round(seconds * hz); i++) stepCarWear(wear, probe, track);
    return wear;
}

// ── carWear ────────────────────────────────────────────────────────────────
for (const descriptors of DESCRIPTOR_SETS) {
    const name = `P26 front r ${descriptors.wheels.fl.radius}`;
    const { corner, straight } = PLACES;
    const outside = -Math.sign(track.raceCurv[corner]) * 3.4;

    check(`${name}: an off-line corner at 30 m/s raises pickup; on the line it does not`, () => {
        const probe = probeAt(corner, outside, descriptors, 30, 1 / 60);
        assert.ok(probe.surface[0] <= SURFACE.KERB && probe.surface[1] <= SURFACE.KERB, 'both fronts on track');
        const off = run(wearWith({ SPEED: 30, RACE_FACTOR: 1 }, descriptors), probe, 2, 60);
        const onLine = run(wearWith({ SPEED: 30, RACE_FACTOR: 1 }, descriptors), probeAt(corner, 0, descriptors, 30, 1 / 60), 2, 60);
        console.log(`  ${name}: pickup after 2 s off line ${off[WEAR.PICKUP].toFixed(3)} / ${off[WEAR.PICKUP + 1].toFixed(3)}, on line ${onLine[WEAR.PICKUP].toFixed(3)}`);
        assert.ok(off[WEAR.PICKUP] > 0.05 && off[WEAR.PICKUP + 1] > 0.05, 'both fronts pick up');
        assert.ok(off[WEAR.OFFLINE_ZONE] > 0, 'the marbles see the off-line zone');
        assert.equal(onLine[WEAR.PICKUP], 0, 'nothing on the line');
        // The rate: grow · clamp(offLine / 2) · smoothstep(8, 25, v) · raceFactor, at most 0.1/s.
        assert.ok(off[WEAR.PICKUP] <= 2 * WEAR_RATES.pickup.grow + 1e-9);
        // First lap of a race: 0.4 of it.
        const firstLap = run(wearWith({ SPEED: 30, RACE_FACTOR: WEAR_RATES.raceFactor.firstLap }, descriptors), probe, 2, 60);
        assert.ok(Math.abs(firstLap[WEAR.PICKUP] - off[WEAR.PICKUP] * 0.4) < 1e-9, 'the race factor scales it');
    });

    check(`${name}: 10 s on the line at 35 m/s² cleans at least 50%`, () => {
        const wear = wearWith({ SPEED: 50, GLAT: 35, RACE_FACTOR: 1 }, descriptors);
        wear[WEAR.PICKUP] = 0.8;
        wear[WEAR.PICKUP + 1] = 0.6;
        run(wear, probeAt(PLACES.straight, 0, descriptors, 50, 1 / 60), 10, 60);
        console.log(`  ${name}: pickup 0.8/0.6 → ${wear[WEAR.PICKUP].toFixed(3)}/${wear[WEAR.PICKUP + 1].toFixed(3)}`);
        assert.ok(wear[WEAR.PICKUP] <= 0.4 && wear[WEAR.PICKUP + 1] <= 0.3);
    });

    check(`${name}: understeer raises grain on the outer front only (cornering at 25 m/s²)`, () => {
        for (const inside of [1, -1]) {
            const wear = run(wearWith({ SPEED: 40, GLAT: 25 * inside, UNDERSTEER: 1, INSIDE: inside, RHO_F: 1 }, descriptors), probeAt(PLACES.straight, 0, descriptors, 40, 1 / 60), 5, 60);
            const outer = inside > 0 ? 1 : 0;
            assert.ok(wear[WEAR.GRAIN + outer] > 0.1, `the outer front (${outer ? 'fr' : 'fl'}) grains`);
            assert.equal(wear[WEAR.GRAIN + 1 - outer], 0, 'the inner one does not');
        }
    });

    check(`${name}: ρF at the limit in a straight line (braking) grains both fronts alike; cornering hands it to the outer one`, () => {
        for (const inside of [1, -1]) {
            const straight = run(wearWith({ SPEED: 60, GLAT: 0, UNDERSTEER: 0, INSIDE: inside, RHO_F: 1 }, descriptors), probeAt(PLACES.straight, 0, descriptors, 60, 1 / 60), 5, 60);
            const expected = 5 * (WEAR_RATES.grain.rho - WEAR_RATES.grain.decay);
            assert.ok(Math.abs(straight[WEAR.GRAIN] - expected) < 1e-9 && Math.abs(straight[WEAR.GRAIN + 1] - expected) < 1e-9,
                `both fronts ${expected.toFixed(3)} (${straight[WEAR.GRAIN].toFixed(4)} / ${straight[WEAR.GRAIN + 1].toFixed(4)}), whichever way the last corner went`);
            const light = run(wearWith({ SPEED: 60, GLAT: 4 * inside, UNDERSTEER: 0, INSIDE: inside, RHO_F: 1 }, descriptors), probeAt(PLACES.straight, 0, descriptors, 60, 1 / 60), 5, 60);
            const outer = inside > 0 ? 1 : 0;
            assert.ok(light[WEAR.GRAIN + outer] > light[WEAR.GRAIN + 1 - outer] && light[WEAR.GRAIN + 1 - outer] > 0, 'a light turn: the inner one gets part of it');
        }
    });

    check(`${name}: a 0.5 s lock-up at 60 m/s leaves flatSpot ≈ 0.4 (car.js lockBlend ramp); it never decays`, () => {
        for (const hz of RATES) {
            const wear = wearWith({ SPEED: 60, LOCK_F: 1 }, descriptors);
            const probe = probeAt(PLACES.straight, 0, descriptors, 60, 1 / hz);
            const dt = 1 / hz;
            let blend = 0;
            for (let i = 0; i < Math.round(0.5 * hz); i++) {
                blend += (1 - blend) * (1 - Math.exp(-25 * dt)); // car.js LOCK_RATE
                wear[WEAR.LOCK_BLEND_L] = blend;
                wear[WEAR.LOCK_BLEND_R] = blend;
                run(wear, probe, 1 / hz, hz);
            }
            wear[WEAR.LOCK_F] = 0;
            run(wear, probe, 5, hz);
            assert.ok(Math.abs(wear[WEAR.FLAT_SPOT] - 0.4) < 0.03, `${hz} Hz: ${wear[WEAR.FLAT_SPOT].toFixed(3)}`);
            assert.equal(wear[WEAR.FLAT_SPOT], wear[WEAR.FLAT_SPOT + 1]);
        }
    });

    check(`${name}: marbles = 1 − e^−E within 1e-6; nose dust and tyre dirt follow their rates; reset gives 0`, () => {
        const M = WEAR_RATES.marbles;
        const speed = 70;
        const draft = 0.6;
        const seconds = 40;
        const wear = run(wearWith({ SPEED: speed, DRAFT: draft }, descriptors), probeAt(PLACES.straight, 0, descriptors, speed, 1 / 60), seconds, 60);
        const E = seconds * (M.base * speed / M.baseSpeed + M.draft * draft ** M.draftExp * speed / M.draftSpeed);
        assert.ok(Math.abs(wear[WEAR.E] - E) < 1e-6, `E ${wear[WEAR.E]} vs ${E}`);
        assert.ok(Math.abs(wear[WEAR.MARBLES] - (1 - Math.exp(-E))) < 1e-6, 'the closed form');

        // Nose dust: both fronts on gravel at 30 m/s for 1 s → 2 × 0.35 − 0.02·30/60.
        const gravel = createWheelProbe();
        gravel.surface.set([SURFACE.GRAVEL, SURFACE.GRAVEL, SURFACE.GRAVEL, SURFACE.GRAVEL]);
        gravel.index.fill(PLACES.straight);
        gravel.pose[POSE.SPEED] = 30;
        const dusty = run(wearWith({ SPEED: 30 }, descriptors), gravel, 1, 60);
        assert.ok(Math.abs(dusty[WEAR.NOSE_DUST] - (2 * WEAR_RATES.noseDust.gravel - 0.02 * 30 / 60)) < 1e-6, `nose dust ${dusty[WEAR.NOSE_DUST]}`);
        assert.equal(dusty[WEAR.DIRT], 1, 'the tyres are dirty after 1 s off (2.5/s)');
        // Back on asphalt at 30 m/s: −0.3/s → clean in about 3.3 s.
        const clean = createWheelProbe();
        clean.index.fill(PLACES.straight);
        clean.pose[POSE.SPEED] = 30;
        run(dusty, clean, 3, 60);
        assert.ok(Math.abs(dusty[WEAR.DIRT] - 0.1) < 1e-6, `dirt after 3 s ${dusty[WEAR.DIRT]}`);

        resetCarWear(wear);
        for (let i = WEAR.E; i <= WEAR.JITTER; i++) assert.equal(wear[i], 0, `slot ${i} after reset`);
    });

    check(`${name}: the tyre vibration: amplitude formula, one noise cell per wheel turn, 30/60/144 Hz`, () => {
        const J = WEAR_RATES.jitter;
        const radius = descriptors.wheels.fl.radius;
        const results = RATES.map((hz) => {
            const wear = wearWith({ SPEED: 70 }, descriptors);
            wear[WEAR.PICKUP] = 0.5;
            wear[WEAR.FLAT_SPOT] = 0.4;
            wear[WEAR.PICKUP + 1] = 0.2;
            const probe = probeAt(PLACES.straight, 0, descriptors, 70, 1 / hz);
            let peak = 0;
            let crossings = 0;
            let last = 0;
            const frames = hz * 2;
            for (let i = 0; i < frames; i++) {
                // Keep the wear fixed: only the vibration's phase moves.
                wear[WEAR.PICKUP] = 0.5;
                wear[WEAR.FLAT_SPOT] = 0.4;
                run(wear, probe, 1 / hz, hz);
                const value = wear[WEAR.JITTER];
                peak = Math.max(peak, Math.abs(value));
                if (Math.sign(value) !== Math.sign(last) && last !== 0) crossings++;
                last = value;
            }
            return { hz, peak, phase: wear[WEAR.JITTER_PHASE] };
        });
        const amplitude = (J.pickupDeg * 0.5 + J.flatSpotDeg * 0.4) * (Math.PI / 180) * smoothstep(J.speedFrom, J.speedTo, 70);
        const turns = (70 * 2) / (2 * Math.PI * radius);
        for (const { hz, peak, phase } of results) {
            assert.ok(peak <= amplitude + 1e-12 && peak > amplitude * 0.5, `${hz} Hz peak ${peak} vs amplitude ${amplitude}`);
            assert.ok(Math.abs(phase - turns) < 1e-6, `${hz} Hz: the noise advanced one cell per wheel turn (${phase} vs ${turns})`);
            assert.ok(peak < 0.035, 'inside the column\'s wheelJitterMax (2°)');
        }
        const slow = wearWith({ SPEED: 15 }, descriptors);
        slow[WEAR.FLAT_SPOT] = 1;
        run(slow, probeAt(PLACES.straight, 0, descriptors, 15, 1 / 60), 1, 60);
        assert.ok(slow[WEAR.JITTER] === 0, 'nothing under 20 m/s');
    });
}

// ── carWearPatches ─────────────────────────────────────────────────────────
const includePattern = /^[ \t]*#include +<([\w\d./]+)>/gm;
function resolveIncludes(source) {
    return source.replace(includePattern, (match, name) => {
        const chunk = THREE.ShaderChunk[name];
        assert.ok(chunk !== undefined, `unknown #include <${name}>`);
        return resolveIncludes(chunk);
    });
}
function compile(material) {
    const lib = material.type === 'MeshPhysicalMaterial' || material.type === 'MeshStandardMaterial' ? THREE.ShaderLib.physical : null;
    const parameters = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, defines: {} };
    material.onBeforeCompile(parameters, null);
    return { vertex: resolveIncludes(parameters.vertexShader), fragment: resolveIncludes(parameters.fragmentShader), defines: parameters.defines };
}

/** A player rig with the P26 paint and front tyre materials (carPaint.js), dirt installed, and the given descriptors. */
function playerRig(descriptors, lowPower) {
    const paint = createPaintMaterial(P26_TEMPLATE, { paletteKey: 'padok', lowPower });
    const front = createTyreMaterial(P26_TEMPLATE, { paletteKey: 'padok', axle: 'front', lowPower });
    const rig = buildCar();
    rig.paintMaterials = [paint];
    rig.wheelMaterials = [front];
    const effects = createCarEffects(rig, { lowPower });
    rig.model = new THREE.Group();
    rig.descriptors = { ...descriptors, tyreMaterials: { front, rear: null } };
    return { rig, paint, front, effects };
}

check('patches: installed on the player\'s paint and front tyres, never on the procedural car', () => {
    const procedural = buildCar();
    const none = createWearPatches(procedural, {});
    assert.equal(none.marbles, null);
    assert.equal(none.tyre, null);
    none.update(createCarWear());
    none.reset();
    none.dispose();
    for (const material of procedural.paintMaterials) assert.ok(!hasPatch(material, MARBLES_PATCH));

    for (const descriptors of DESCRIPTOR_SETS) {
        const { rig, paint, front } = playerRig(descriptors, false);
        const patches = createWearPatches(rig, {});
        assert.equal(rig.descriptors.source, 'padok');
        assert.ok(hasPatch(paint, MARBLES_PATCH) && hasPatch(front, TYRE_WEAR_PATCH));
        const names = paint.userData.patches.map((patch) => patch.name);
        assert.ok(names.indexOf('dirt') < names.indexOf(MARBLES_PATCH), 'marbles after dirt in the patch list');
        const hubZ = descriptors.wheels.fl.hub[2];
        assert.deepEqual(patches.marbles.uMarbleZone.value.toArray(), MARBLES.zoneFromHub.map((offset) => hubZ + offset), `front hub z ${hubZ}: the zone follows it`);
        assert.deepEqual(patches.tyre.uTyreGeom.value.toArray().slice(0, 3), [descriptors.wheels.fl.radius, descriptors.wheels.fl.rimRadius, descriptors.wheels.fl.tread / 2]);
        patches.dispose();
        assert.ok(!hasPatch(paint, MARBLES_PATCH) && !hasPatch(front, TYRE_WEAR_PATCH), 'dispose removes both');
    }
});

check('patches: the desktop and phone variants resolve; marbles is the prefix of <lights_physical_fragment>, after dirt', () => {
    for (const lowPower of [false, true]) {
        const { rig, paint, front } = playerRig(P26, lowPower);
        createWearPatches(rig, { lowPower });
        const paintShader = compile(paint);
        const dirt = paintShader.fragment.indexOf('carDirt = uDirt * smoothstep');
        const marbles = paintShader.fragment.indexOf('// marbles:begin');
        const lights = paintShader.fragment.indexOf('material.diffuseColor = diffuseColor.rgb * ( 1.0 - metalnessFactor );');
        const coat = paintShader.fragment.indexOf('material.clearcoat *= (1.0 - 0.45 * marbleFilm)');
        assert.ok(dirt > 0 && marbles > dirt && lights > marbles && coat > lights, `${lowPower ? 'phone' : 'desktop'}: dirt ${dirt} < marbles ${marbles} < lights ${lights} < clearcoat ${coat}`);
        assert.equal('MARBLES_LOW' in paintShader.defines, lowPower, 'MARBLES_LOW on phones only');
        assert.ok('MARBLES_DIRT_TEX' in paintShader.defines, 'the nose dust reads the dirt patch\'s noise');
        assert.match(paintShader.vertex, /vMarblePos = position;/, 'the rest pose: specks stay on turning flaps and uprights');
        const tyreShader = compile(front);
        const wear = tyreShader.fragment.indexOf('// tyre-wear:begin');
        const finish = tyreShader.fragment.indexOf('roughnessFactor = padokTyreFinish.x;');
        const tyreLights = tyreShader.fragment.indexOf('material.diffuseColor = diffuseColor.rgb * ( 1.0 - metalnessFactor );');
        assert.ok(wear > 0 && tyreLights > wear, 'tyre-wear runs before the lights read the material');
        assert.ok(finish > 0 && wear > finish, 'after the P26 tyre finish assigns the roughness (zone from aPadok.a)');
        assert.equal('TYRE_WEAR_LOW' in tyreShader.defines, lowPower);
        assert.match(tyreShader.vertex, /vTyreLocal = position;/);
    }
});

check('patches: uniforms move only when a value moves by more than 0.002', () => {
    const { rig } = playerRig(P26, false);
    const patches = createWearPatches(rig, {});
    const wear = createCarWear();
    const value = patches.marbles.uMarbles.value;
    wear[WEAR.MARBLES] = 0.5;
    patches.update(wear);
    assert.equal(value.x, 0.5);
    wear[WEAR.MARBLES] = 0.5 + UNIFORM_EPSILON * 0.9;
    patches.update(wear);
    assert.equal(value.x, 0.5, 'a small move is not written');
    wear[WEAR.MARBLES] = 0.5 + UNIFORM_EPSILON * 1.5;
    patches.update(wear);
    assert.equal(value.x, 0.5 + UNIFORM_EPSILON * 1.5, 'a larger one is');
    wear[WEAR.PICKUP] = 0.3;
    wear[WEAR.PICKUP + 1] = 0.7;
    wear[WEAR.DIRT + 1] = 0.25;
    patches.update(wear);
    assert.equal(patches.tyre.uTyreWear.value.x, 0.7, 'the larger front');
    assert.equal(patches.tyre.uTyreWear.value.z, 0.25);
    resetCarWear(wear);
    patches.update(wear);
    assert.equal(value.x, 0, 'back to 0 exactly');
    assert.equal(patches.tyre.uTyreWear.value.x, 0);
});

check('marbles: a soft height edge, the dirt noise fetched only for nose dust, the derivatives before the zone test', () => {
    const { rig, paint } = playerRig(P26, false);
    createWearPatches(rig, {});
    const fragment = compile(paint).fragment;
    const block = fragment.slice(fragment.indexOf('// marbles:begin'), fragment.indexOf('// marbles:end'));
    assert.doesNotMatch(block, /\bstep\(0\.12/, 'no hard step at the minimum height');
    assert.match(block, /smoothstep\(0\.1, 0\.14, vMarblePos\.y\)/, `faded in from ${MARBLES.minY[0]} to ${MARBLES.minY[1]} m`);
    const gate = block.indexOf('if (uMarbles.y > 0.0) {');
    const fetch = block.indexOf('texture2D(tDirt');
    assert.ok(gate > 0 && fetch > gate && fetch < block.indexOf('}', gate), 'the dirt-noise fetch sits in the uniform nose-dust branch');
    const derivative = block.indexOf('fwidth(vMarblePos)');
    const zone = block.indexOf('if (marbleZone > 0.0)');
    assert.ok(derivative > 0 && zone > derivative, 'fwidth before the per-pixel zone branch');
    assert.equal(block.split('fwidth(').length - 1, 1, 'one fwidth');
    assert.ok(block.indexOf('vec3 marbleQ') > zone, 'the speck maths only inside the zone');
});

check('tyre-wear: whole cells per turn for every pattern (no seam where atan wraps)', () => {
    for (const descriptors of DESCRIPTOR_SETS) {
        const { rig, front } = playerRig(descriptors, false);
        const patches = createWearPatches(rig, {});
        const radius = descriptors.wheels.fl.radius;
        const counts = patches.tyre.uTyreCounts.value.toArray();
        assert.deepEqual(counts, tyreCounts(radius));
        const nominal = [TYRE_WEAR.around, TYRE_WEAR.ridge, TYRE_WEAR.dirtCell[0], TYRE_WEAR.dirtCell[1]];
        counts.forEach((count, k) => {
            assert.ok(Number.isInteger(count) && count > 0, 'a whole count');
            const cell = (2 * Math.PI * radius) / count;
            assert.ok(Math.abs(cell / nominal[k] - 1) < 0.04, `r ${radius}: cell ${(cell * 1000).toFixed(2)} mm ≈ ${(nominal[k] * 1000).toFixed(1)} mm`);
        });
        console.log(`  P26 front r ${radius}: ${counts.join(' / ')} pickup cells, ridges, dirt octaves per turn`);
        const fragment = compile(front).fragment;
        const block = fragment.slice(fragment.indexOf('// tyre-wear:begin'), fragment.indexOf('// tyre-wear:end'));
        assert.match(block, /float tyreTurn = atan\(vTyreLocal\.z, vTyreLocal\.y\) \* 0\.159154\d* \+ 0\.5;/, 'the angle in turns');
        assert.match(block, /tyreTurn \* uTyreCounts\.x/, 'pickup cells per turn');
        assert.match(block, /mod\(tyreCell\.x, uTyreCounts\.x\)/, 'the last pickup cell and the first are neighbours');
        assert.match(block, /sin\(tyreTurn \* uTyreCounts\.y \* 6\.28318/, 'whole ridges per turn');
        assert.match(block, /tyreValueNoise\(vec2\(tyreTurn \* uTyreCounts\.z,/, 'dirt octave 1 wraps');
        assert.match(block, /tyreValueNoise\(vec2\(tyreTurn \* uTyreCounts\.w,/, 'dirt octave 2 wraps');
        assert.doesNotMatch(block, /tyreArc/, 'no arc length across the wrap');
        assert.match(fragment, /float x1 = mod\(cell\.x \+ 1\.0, count\);/, 'the value noise blends the last cell into cell 0');
    }
});

check('tyre-wear: the detail fades with the spin blur and the tread\'s travel per rendered frame (car.js visible spin, 30/60/144 Hz)', () => {
    // Drift: car.js's visible spin, read from its source (not evaluated).
    const carSource = readFileSync(new URL('../../resources/js/game/car.js', import.meta.url), 'utf8');
    assert.match(carSource, new RegExp(`const BLUR_VISIBLE_SPIN = ${VISIBLE_SPIN.blurSpin};`), 'car.js BLUR_VISIBLE_SPIN');
    assert.match(carSource, new RegExp(`const visible = lerp\\(omega, Math\\.sign\\(omega\\) \\* BLUR_VISIBLE_SPIN, smoothstep\\(${VISIBLE_SPIN.spinSlowFrom}, ${VISIBLE_SPIN.spinSlowTo}, blur\\)\\);`), 'car.js slows the visible spin as carWearPatches assumes');

    const { rig } = playerRig(P26, false);
    const patches = createWearPatches(rig, {});
    const wear = createCarWear();
    wear[WEAR.DIRT] = 0.5;
    const front = rig.wheels.filter((wheel) => wheel.axle === 'front');
    const radius = P26.wheels.fl.radius;
    const detailAt = (speed, hz, blur = 0) => {
        rig._dyn.axleOmega[0] = speed / radius;
        rig._dyn.frameDt = 1 / hz;
        for (const wheel of front) wheel.blur = blur;
        patches.reset();
        wear[WEAR.DIRT] = 0.5;
        patches.update(wear);
        return patches.tyre.uTyreDetail.value.toArray().slice(0, 3);
    };
    assert.deepEqual(detailAt(0, 60), [1, 1, 1], 'at rest every pattern shows');
    const creep = detailAt(0.4, 60);
    assert.ok(creep[1] === 0 && creep[0] > 0.5, `at 0.4 m/s the 4.5 mm ridges are gone, the 22 mm blobs still show (${creep.map((v) => v.toFixed(2)).join(', ')})`);
    assert.deepEqual(detailAt(8, 60), [0, 0, 0], 'rolling out of a hairpin (8 m/s): no detail, only the band tones');
    const slow = detailAt(0.6, 30);
    const fast = detailAt(0.6, 144);
    assert.ok(fast[0] > slow[0] && fast[2] > slow[2], `frame-rate aware: at 144 Hz the tread moves less per frame (${fast[0].toFixed(2)} vs ${slow[0].toFixed(2)} at 30 Hz)`);
    for (const hz of RATES) {
        for (const speed of [0.2, 0.5, 1, 2, 5, 12, 30, 70]) {
            const [pickup, ridge, dirt] = detailAt(speed, hz, smoothstep(25, 90, speed / radius));
            const travel = (speed / radius) * (1 / hz) * radius;
            // No pattern may keep more than a sliver of detail once the tread moves a whole cell a frame.
            for (const [weight, cell] of [[pickup, 2 * Math.PI * radius / tyreCounts(radius)[0]], [ridge, 2 * Math.PI * radius / tyreCounts(radius)[1]], [dirt, 2 * Math.PI * radius / tyreCounts(radius)[3]]]) {
                if (travel >= cell) assert.ok(weight <= UNIFORM_EPSILON, `${hz} Hz ${speed} m/s: a pattern moving ${(travel / cell).toFixed(1)} cells a frame keeps no detail (${weight})`);
            }
        }
    }
    // Under the blur disc the visible spin is 8 rad/s: detail follows that (and 1 − blur), not the true ω.
    const blurred = detailAt(80, 60, 1);
    assert.deepEqual(blurred, [0, 0, 0], 'full blur: no detail');
});

// ── raceWear ───────────────────────────────────────────────────────────────
/** A stub race around the player: rivals at the given along-track gaps and lateral offsets from the camera. */
function scene({ lowPower = false, rivals = [[20, 0]], speed = 70, visualsV2 = true, atmosphere = null } = {}) {
    const threeScene = new THREE.Scene();
    const particles = new ParticleEffects(threeScene, { lowPower, visualsV2: false });
    const veils = [];
    atmosphere ??= { setVeil: (v) => veils.push(v) };
    const wear = createRaceWear({ scene: threeScene, track, circuit: monza.circuit, particles, atmosphere, lowPower, visualsV2 });
    const at = PLACES.straight;
    const player = buildCar();
    const playerSim = createSimFromData(JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8')));
    const place = (rig, sim, index, lateral) => {
        rig.root.position.set(track.xs[index] + track.nx[index] * lateral, track.ys[index], track.zs[index] + track.nz[index] * lateral);
        rig.root.rotation.y = Math.atan2(track.tx[index], track.tz[index]);
        sim.trackIndexHint = index;
        sim.state.x = rig.root.position.x;
        sim.state.z = rig.root.position.z;
        sim.state.vForward = speed;
    };
    place(player, playerSim, at, 0);
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2000);
    camera.position.copy(player.root.position).add(new THREE.Vector3(0, 0.7, 0));
    camera.updateMatrixWorld();
    const opps = rivals.map(([gap, lateral], i) => {
        const rig = buildCar();
        const sim = createSimFromData(JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8')));
        const index = (at + Math.round(gap / track.spacing) + track.count) % track.count;
        place(rig, sim, index, lateral);
        const opp = { rig, sim, emitter: lowPower ? null : particles.createEmitter(rig) };
        wear.attachRival(opp, i);
        return opp;
    });
    wear.attachPlayer(player, null);
    const ctx = { race: null, sim: playerSim, state: playerSim.state, camera, motionScale: 1, wet: false, onboard: true };
    particles.update(0, camera);
    return { wear, particles, veils, ctx, player, opps, camera };
}

function veilRun(hz, seconds, setup) {
    const s = scene(setup);
    s.wear.setWet(true);
    const trace = [];
    for (let i = 0; i < Math.round(seconds * hz); i++) {
        s.wear.frame(1 / hz, s.ctx);
        trace.push(s.wear.veil);
    }
    return { ...s, trace };
}

check('raceWear, visualsV2 off: every method a no-op, nothing created', () => {
    const particles = new ParticleEffects(new THREE.Scene(), {});
    const atmosphere = { setVeil: () => assert.fail('no veil without the flag') };
    const wear = createRaceWear({ track, particles, atmosphere, visualsV2: false });
    const rig = buildCar();
    wear.attachPlayer(rig);
    wear.setWet(true);
    wear.frame(1 / 60, { sim: monza, state: monza.state });
    wear.enterReplay();
    wear.reset();
    wear.dispose();
    assert.equal(wear.veil, 0);
    assert.equal(wear.enabled, false);
    assert.equal(particles.visualsV2, false, 'the particles stay on today\'s paths');
    assert.equal(rig._dyn.tyreJitter, 0);
});

check('raceWear: the veil ramps in (τ 0.35 s) under the 1.0/s limit, at 30/60/144 Hz', () => {
    const target = smoothstep(VEIL.speedFrom, VEIL.speedTo, 70) * smoothstep(2, 6, 20) * (1 - smoothstep(25, 110, 20));
    const results = RATES.map((hz) => ({ hz, ...veilRun(hz, 3, { rivals: [[20, 0]] }) }));
    for (const { hz, trace, veils } of results) {
        const final = trace[trace.length - 1];
        assert.ok(Math.abs(final - target) < 0.01, `${hz} Hz: settles at the target ${target.toFixed(3)} (${final.toFixed(3)})`);
        for (let i = 1; i < trace.length; i++) {
            assert.ok(trace[i] - trace[i - 1] <= 1.0 / hz + 1e-12, `${hz} Hz: never faster than 1.0/s`);
        }
        assert.ok(veils.length > 0 && Math.abs(veils[veils.length - 1] - final) < 2e-4, 'written to atmosphere.setVeil');
    }
    const at = (hz, t) => results.find((r) => r.hz === hz).trace[Math.round(t * hz) - 1];
    for (const t of [0.2, 0.5, 1]) {
        assert.ok(Math.abs(at(30, t) - at(144, t)) < 0.03, `30 and 144 Hz agree at ${t} s (${at(30, t).toFixed(3)} vs ${at(144, t).toFixed(3)})`);
    }
});

check('raceWear: the veil eases out (τ 0.9 s) when dry, 0 at once in replay and after a reset', () => {
    const s = veilRun(60, 3, { rivals: [[20, 0]] });
    const start = s.wear.veil;
    s.wear.setWet(false);
    assert.equal(s.wear.veil, 0, 'dry: 0 at once (setWet(false))');
    s.wear.setWet(true);
    for (let i = 0; i < 180; i++) s.wear.frame(1 / 60, s.ctx);
    assert.ok(s.wear.veil > 0.5 * start);
    s.wear.enterReplay();
    assert.equal(s.wear.veil, 0, 'replay: 0');
    assert.equal(s.veils[s.veils.length - 1], 0, 'and the fog is told');
    for (let i = 0; i < 180; i++) s.wear.frame(1 / 60, s.ctx);
    s.wear.reset();
    assert.equal(s.wear.veil, 0, 'reset: 0');
    // Easing out: the rival drops back behind the camera.
    const out = veilRun(60, 3, { rivals: [[20, 0]] });
    const peak = out.wear.veil;
    out.opps[0].rig.root.position.copy(out.player.root.position);
    out.opps[0].sim.trackIndexHint = out.ctx.sim.trackIndexHint;
    out.wear.frame(1 / 60, out.ctx);
    for (let i = 0; i < 53; i++) out.wear.frame(1 / 60, out.ctx);
    const expected = peak * Math.exp(-0.9 / VEIL.tauOut);
    assert.ok(out.wear.veil >= expected - 0.02, `slower than the rate limit, about τ 0.9 s (${out.wear.veil.toFixed(3)} vs ${expected.toFixed(3)})`);
});

check('raceWear: no veil from a rival beside, behind, far or slow, nor when dry', () => {
    for (const [label, rivals, speed] of [
        ['beside', [[1, 0]], 70],
        ['behind', [[-20, 0]], 70],
        ['far', [[130, 0]], 70],
        ['wide', [[20, 6]], 70],
        ['slow', [[20, 0]], 15],
    ]) {
        const { trace } = veilRun(60, 2, { rivals, speed });
        assert.ok(trace[trace.length - 1] < 1e-3, `${label}: ${trace[trace.length - 1]}`);
    }
    const s = scene({ rivals: [[20, 0]] });
    for (let i = 0; i < 120; i++) s.wear.frame(1 / 60, s.ctx);
    assert.equal(s.wear.veil, 0, 'dry');
});

check('raceWear: tyreJitter from the wear × motionScale; 0 in replay; no particles of its own on phones', () => {
    const s = scene({ rivals: [[20, 0]] });
    s.wear.wear[WEAR.FLAT_SPOT] = 1;
    s.wear.wear[WEAR.FLAT_SPOT + 1] = 1;
    s.ctx.motionScale = 0.25;
    let peak = 0;
    for (let i = 0; i < 120; i++) {
        s.wear.frame(1 / 60, s.ctx);
        assert.ok(Math.abs(s.player._dyn.tyreJitter - s.wear.wear[WEAR.JITTER] * 0.25) < 1e-15);
        peak = Math.max(peak, Math.abs(s.player._dyn.tyreJitter));
    }
    assert.ok(peak > 0, 'the flat spot shakes the column');
    s.wear.enterReplay();
    assert.equal(s.player._dyn.tyreJitter, 0);

    const phone = scene({ lowPower: true, rivals: [[20, 0], [60, 2], [200, 0]] });
    phone.wear.setWet(true);
    phone.particles.setWet(true);
    const spawn = phone.particles.spray.spawnFrom.bind(phone.particles.spray);
    let puffs = 0;
    phone.particles.spray.spawnFrom = (buffer, preset) => {
        puffs++;
        spawn(buffer, preset);
    };
    for (let i = 0; i < 300; i++) phone.wear.frame(1 / 60, phone.ctx);
    // The plume behind a car is its emitter's (particles.js), which Game's loop runs: a second one here would double the water.
    assert.equal(puffs, 0, `puffs: ${puffs}`);
});

check('raceWear: the rescue tier (R) installs no wear shader patches; the CPU wear still runs', () => {
    assert.equal(wearShadersAllowed({ quality: { shadows: 'off' } }), false, 'shadows off resolves to R');
    assert.equal(wearShadersAllowed({ lowPower: true, quality: { shadows: 'off' } }), false, 'on phones too');
    assert.equal(wearShadersAllowed({ quality: { shadows: 'high' } }), true);
    assert.equal(wearShadersAllowed({ lowPower: true }), true, 'phones (P)');
    assert.equal(wearShadersAllowed({ renderTier: 'R', quality: { shadows: 'high' } }), false, 'a resolved tier wins');
    assert.equal(wearShadersAllowed({ renderTier: { tier: 'M' }, quality: { shadows: 'off' } }), true);
    const particles = new ParticleEffects(new THREE.Scene(), {});
    for (const [quality, expected] of [[{ shadows: 'off' }, false], [{ shadows: 'high' }, true]]) {
        const wear = createRaceWear({ track, particles, atmosphere: null, visualsV2: true, quality });
        assert.equal(wear.shaderWear, expected);
        const { rig, paint, front } = playerRig(P26, false);
        wear.attachPlayer(rig, null);
        assert.equal(hasPatch(paint, MARBLES_PATCH), expected, `${quality.shadows}: marbles ${expected ? 'on' : 'off'}`);
        assert.equal(hasPatch(front, TYRE_WEAR_PATCH), expected);
        const sim = createSimFromData(JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8')));
        rig.root.position.set(track.xs[PLACES.straight], track.ys[PLACES.straight], track.zs[PLACES.straight]);
        sim.trackIndexHint = PLACES.straight;
        sim.state.vForward = 60;
        for (let i = 0; i < 120; i++) wear.frame(1 / 60, { race: null, sim, state: sim.state, camera: null, motionScale: 1 });
        assert.ok(wear.wear[WEAR.E] > 0, 'the marbles exposure still accumulates');
        wear.dispose();
    }
});

check('raceWear: wide or not follows the sim\'s centre verdict (the one emit()\'s centre-off dust uses)', () => {
    const s = scene({ rivals: [] });
    // A calm point without a kerb near the straight.
    let at = PLACES.straight;
    while (monza.kerbSide[at] !== 0) at = (at + 1) % track.count;
    const half = track.halfWidths[at];
    // The centre 0.3 m inside the edge: the outer wheels over it.
    const lateral = half - 0.3;
    s.player.root.position.set(track.xs[at] + track.nx[at] * lateral, track.ys[at], track.zs[at] + track.nz[at] * lateral);
    s.player.root.rotation.y = Math.atan2(track.tx[at], track.tz[at]);
    s.ctx.sim.trackIndexHint = at;
    s.ctx.sim.offSurface = null;
    s.ctx.sim.onKerb = false;
    s.wear.frame(1 / 60, s.ctx);
    assert.ok(s.wear.wheelsOff >= 1, `the sim says on track: ${s.wear.wheelsOff} wheels off`);
    // The tick has already left the road (the rendered pose lags it): the centre-off path owns the dust.
    s.ctx.sim.offSurface = 'grass';
    s.wear.frame(1 / 60, s.ctx);
    assert.equal(s.wear.wheelsOff, 0, 'the sim says off: not "wide"');
});

// ── Allocation ─────────────────────────────────────────────────────────────
function probeFrame(leak) {
    // The fog's side: one number, no growing list (the probe measures raceWear).
    const fog = new Float64Array(1);
    const s = scene({ rivals: [[15, 0.5], [30, -1], [45, 2], [8, 3]], atmosphere: { setVeil: (v) => { fog[0] = v; } } });
    // The P26 player in the procedural one's place: the patches' writer runs too.
    const { rig } = playerRig(P26, false);
    rig.root.position.copy(s.player.root.position);
    rig.root.rotation.y = s.player.root.rotation.y;
    s.wear.attachPlayer(rig, null);
    s.wear.setWet(true);
    s.particles.setWet(true);
    s.wear.wear[WEAR.PICKUP] = 0.3;
    const kept = new Array(64).fill(null);
    const dt = 1 / 60;
    return (n) => {
        // Creeping 0–2.4 rad/s: the tyre detail weights keep moving.
        rig._dyn.axleOmega[0] = (n % 120) * 0.02;
        s.wear.frame(dt, s.ctx);
        if (n % 600 === 0) s.wear.reset();
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('raceWear.frame (wet, four rivals, veil, wear, patches) allocates nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `frame() allocates ${clean.toFixed(1)} B/frame`);
    });
}

// ── GPU: both variants compile and draw ────────────────────────────────────
const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { buildCar } from '/game/car.js';
import { PADOK_CAR_CONTRACT } from '/game/carContract.generated.js';
import { padokDescriptors } from '/game/carDescriptors.js';
import { createCarEffects } from '/game/carEffects.js';
import { createPaintMaterial, createTyreMaterial } from '/game/carPaint.js';
import { createCarWear, WEAR } from '/game/carWear.js';
import { createWearPatches } from '/game/carWearPatches.js';

try {
    const renderer = new THREE.WebGLRenderer({ antialias: false });
    renderer.setSize(96, 96, false);
    renderer.debug.checkShaderErrors = true;
    const gl = renderer.getContext();
    const C = PADOK_CAR_CONTRACT;
    const template = { padok: C, atlas: null };
    // The LOD0 centroids and box of fixtures/p26-measured.mjs (inlined: the page cannot import scripts/).
    const descriptors = padokDescriptors(C, ${JSON.stringify(P26_LAMP_CENTROIDS)}, { bounds: ${JSON.stringify(P26_BOUNDS)} });
    const radius = descriptors.wheels.fl.radius;
    // The GLB's COLOR_0 as the P26 materials read it (attribute aPadok): AO 1, flag 0, part 0, region / tyre zone in A.
    const padokAttribute = (geometry, a) => {
        const values = new Float32Array(geometry.getAttribute('position').count * 4);
        for (let i = 0; i < values.length; i += 4) {
            values[i] = 1;
            values[i + 3] = a / 8;
        }
        geometry.setAttribute('aPadok', new THREE.BufferAttribute(values, 4));
        return geometry;
    };
    for (const lowPower of [false, true]) {
        const paint = createPaintMaterial(template, { paletteKey: 'padok', lowPower });
        const front = createTyreMaterial(template, { paletteKey: 'padok', axle: 'front', lowPower });
        const rig = buildCar();
        rig.paintMaterials = [paint];
        rig.wheelMaterials = [front];
        createCarEffects(rig, { lowPower });
        rig.model = new THREE.Group();
        rig.descriptors = { ...descriptors, tyreMaterials: { front, rear: null } };
        const patches = createWearPatches(rig, { lowPower });
        const wear = createCarWear();
        wear[WEAR.MARBLES] = 0.8;
        wear[WEAR.NOSE_DUST] = 0.5;
        wear[WEAR.PICKUP] = 0.6;
        wear[WEAR.GRAIN] = 0.5;
        wear[WEAR.DIRT] = 0.7;
        patches.update(wear);

        const scene = new THREE.Scene();
        scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 1.5));
        const sun = new THREE.DirectionalLight(0xffffff, 2);
        sun.position.set(1, 2, 3);
        scene.add(sun);
        const nose = new THREE.Mesh(padokAttribute(new THREE.BoxGeometry(0.6, 0.3, 1.6), C.regions.ids.crown), paint);
        nose.position.set(0, 0.45, 1.3);
        scene.add(nose);
        const tyre = new THREE.Mesh(padokAttribute(new THREE.CylinderGeometry(radius, radius, 0.29, 48).rotateZ(Math.PI / 2), C.regions.tyre_zone_ids.rubber), front);
        tyre.position.set(0.7, 0.32, 1.2);
        scene.add(tyre);
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 20);
        camera.position.set(1.8, 1.6, 3.4);
        camera.lookAt(0.3, 0.4, 1.2);
        const errors = [];
        const original = console.error;
        console.error = (...parts) => { errors.push(parts.join(' ')); };
        renderer.compile(scene, camera);
        renderer.render(scene, camera);
        console.error = original;
        const label = lowPower ? 'phone' : 'desktop';
        const programs = renderer.info.programs;
        const paintProgram = renderer.properties.get(paint).currentProgram;
        const tyreProgram = renderer.properties.get(front).currentProgram;
        record(label + ': marbles and tyre-wear programs compile and link', errors.length === 0 && paintProgram && tyreProgram
            && gl.getProgramParameter(paintProgram.program, gl.LINK_STATUS) && gl.getProgramParameter(tyreProgram.program, gl.LINK_STATUS),
            errors.join(' | ').slice(0, 400));
        const source = gl.getShaderSource(paintProgram.fragmentShader);
        const dirt = source.indexOf('carDirt = uDirt * smoothstep');
        const marbles = source.indexOf('// marbles:begin');
        record(label + ': the compiled paint runs marbles after dirt', dirt > 0 && marbles > dirt, dirt + ' < ' + marbles);
        record(label + ': no WebGL error', gl.getError() === gl.NO_ERROR, programs.length + ' programs');

        // The wear shows: the same frame with and without it differs on the nose and the tyre.
        const target = new THREE.WebGLRenderTarget(96, 96);
        const shot = () => {
            renderer.setRenderTarget(target);
            renderer.render(scene, camera);
            const pixels = new Uint8Array(96 * 96 * 4);
            renderer.readRenderTargetPixels(target, 0, 0, 96, 96, pixels);
            renderer.setRenderTarget(null);
            return pixels;
        };
        const worn = shot();
        patches.reset();
        const clean = shot();
        let changed = 0;
        for (let i = 0; i < worn.length; i += 4) {
            if (Math.abs(worn[i] - clean[i]) + Math.abs(worn[i + 1] - clean[i + 1]) + Math.abs(worn[i + 2] - clean[i + 2]) > 6) changed++;
        }
        record(label + ': the wear changes the picture', changed > 40, changed + ' pixels differ');
        target.dispose();
    }

    // The seam: dirt only, at rest, the tyre turned so atan's wrap (local −Y) is on top,
    // seen from straight above, close enough for the full detail. Along the tread
    // the step across the wrap must look like any other step.
    {
        const size = 256;
        const front = createTyreMaterial(template, { paletteKey: 'padok', axle: 'front', lowPower: false });
        const rig = buildCar();
        rig.paintMaterials = [];
        rig.wheelMaterials = [front];
        rig.model = new THREE.Group();
        rig.descriptors = { ...descriptors, tyreMaterials: { front, rear: null } };
        const patches = createWearPatches(rig, {});
        const wear = createCarWear();
        wear[WEAR.DIRT] = 1;
        patches.update(wear);
        const scene = new THREE.Scene();
        scene.add(new THREE.AmbientLight(0xffffff, 3));
        const tyre = new THREE.Mesh(padokAttribute(new THREE.CylinderGeometry(radius, radius, 0.29, 720, 1).rotateZ(Math.PI / 2), C.regions.tyre_zone_ids.rubber), front);
        tyre.rotation.x = Math.PI;
        scene.add(tyre);
        const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 5);
        camera.position.set(0, radius + 0.22, 0);
        camera.up.set(0, 0, 1);
        camera.lookAt(0, 0, 0);
        const target = new THREE.WebGLRenderTarget(size, size);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(size * size * 4);
        renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
        renderer.setRenderTarget(null);
        // The column through the tread's middle, rows around the wrap (the centre row).
        const column = size / 2;
        const luma = (row) => {
            const i = (row * size + column) * 4;
            return pixels[i] + pixels[i + 1] + pixels[i + 2];
        };
        const steps = [];
        for (let row = size / 2 - 60; row < size / 2 + 60; row++) steps.push(Math.abs(luma(row + 1) - luma(row)));
        const centre = Math.max(...steps.slice(58, 62));
        const sorted = [...steps].sort((a, b) => a - b);
        const typical = sorted[Math.floor(sorted.length * 0.9)];
        const range = Math.max(...steps.map((_, k) => luma(size / 2 - 60 + k))) - Math.min(...steps.map((_, k) => luma(size / 2 - 60 + k)));
        record('desktop: the tread has no seam where atan wraps (dirt noise)', range > 6 && centre <= Math.max(typical * 1.5, 3),
            'step at the wrap ' + centre + ', 90th percentile elsewhere ' + typical + ', range ' + range);
        target.dispose();
    }
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'car wear patches', module: GPU_MODULE, minChecks: 9 });
if (!gpu.skipped) {
    checks += gpu.passed;
}

console.log(`СЕЛФТЕСТ ОК: car wear, ${checks} checks.`);
