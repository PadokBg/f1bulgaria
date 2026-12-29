/**
 * What the phone ladder's levers (step 7 W5.5) and the sprite-sheet cache
 * (W5.3) change, CPU only.
 *   - W5.3: ParticleEffects draws the sprite sheet's pixels once per page:
 *     two instances share them, each with its own texture and today's
 *     settings; the bytes equal a fresh draw and the base tree's (SHA-1);
 *     disposing one instance leaves the other and the cache intact;
 *   - particleDensity: setDensity's second argument multiplies
 *     quality.particles, a call without it (Game.setQuality) keeps it, the
 *     pools stay as built; at 1 the density is today's;
 *   - skidDensity: SkidMarks.setDensity lays fewer, longer segments and
 *     culls far cars sooner; the ring, its buffers and its material are the
 *     same objects, and density 1 lays exactly what it did;
 *   - rivalLodBias: updateRigLod's lodScale is today's selection at 1 (a
 *     sweep against the base formula) and a halved table's at 0.5; the
 *     per-frame call allocates nothing with the lever down (allocation
 *     probe, with a leak control).
 *
 *   node scripts/game/governor-levers-selftest.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { updateRigLod } from '../../resources/js/game/car.js';
import { PADOK_LODS_DEFAULT } from '../../resources/js/game/carDescriptors.js';
import { ParticleEffects } from '../../resources/js/game/particles.js';
import { createLadderState, setLadderRung } from '../../resources/js/game/qualityGovernor.js';
import { SkidMarks } from '../../resources/js/game/skidmarks.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

// The rival LOD probe's child (see the check at the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeRivalLods(process.argv[3] === 'leak'));
    process.exit(0);
}

/** The sheet's pixels on the base tree (HEAD d812477, before the cache), measured 21.12.2026. */
const BASE_SHEET_SHA1 = '33291eb690bd427a3ea4cbdda6b27e4798be4be1';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');

// ── W5.3: the sprite sheet ──────────────────────────────────────────────────

/** A second instance of the module: its own cache, so its own draw. */
const fresh = await import(new URL('../../resources/js/game/particles.js?fresh-draw', import.meta.url).href);

check('the sheet\'s pixels are drawn once per page: two ParticleEffects share them, each with its own texture', () => {
    const scene = new THREE.Scene();
    const a = new ParticleEffects(scene, {});
    const b = new ParticleEffects(scene, { lowPower: true });
    assert.equal(a.sheet.image.data, b.sheet.image.data, 'one pixel array');
    assert.notEqual(a.sheet, b.sheet);
    assert.notEqual(a.sheet.source, b.sheet.source, 'one GPU texture each');
    a.dispose();
    b.dispose();
});

check('the pixels equal a fresh draw and the base tree\'s, byte for byte', () => {
    const cached = new ParticleEffects(new THREE.Scene(), {});
    const other = new fresh.ParticleEffects(new THREE.Scene(), {});
    assert.notEqual(other.sheet.image.data, cached.sheet.image.data, 'the other module instance drew its own');
    assert.equal(sha1(other.sheet.image.data), sha1(cached.sheet.image.data));
    assert.equal(sha1(cached.sheet.image.data), BASE_SHEET_SHA1);
    cached.dispose();
    other.dispose();
});

check('the texture settings are today\'s (particles.js buildSpriteSheet)', () => {
    const effects = new ParticleEffects(new THREE.Scene(), {});
    const sheet = effects.sheet;
    assert.deepEqual(
        [sheet.isDataTexture, sheet.image.width, sheet.image.height, sheet.image.data.length, sheet.format, sheet.type, sheet.colorSpace,
            sheet.minFilter, sheet.magFilter, sheet.generateMipmaps, sheet.wrapS, sheet.wrapT, sheet.version],
        [true, 512, 512, 512 * 512 * 4, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.NoColorSpace,
            THREE.LinearMipmapLinearFilter, THREE.LinearFilter, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, 1],
    );
    effects.dispose();
});

check('disposing one instance frees its own texture only: the cache and the other instance\'s texture stay', () => {
    const a = new ParticleEffects(new THREE.Scene(), {});
    const b = new ParticleEffects(new THREE.Scene(), {});
    const disposed = [];
    a.sheet.addEventListener('dispose', () => disposed.push('a'));
    b.sheet.addEventListener('dispose', () => disposed.push('b'));
    a.dispose();
    assert.deepEqual(disposed, ['a']);
    assert.equal(sha1(b.sheet.image.data), BASE_SHEET_SHA1);
    const c = new ParticleEffects(new THREE.Scene(), {});
    assert.equal(c.sheet.image.data, b.sheet.image.data, 'the cache outlives a dispose');
    b.dispose();
    c.dispose();
    assert.deepEqual(disposed, ['a', 'b']);
});

// ── W5.5: particleDensity ───────────────────────────────────────────────────

/** The pools a ParticleEffects builds at construction, by capacity. */
const poolCapacities = (effects) => Object.values(effects)
    .filter((value) => value !== null && typeof value === 'object' && Number.isInteger(value.capacity) && value.positions instanceof Float32Array)
    .map((pool) => pool.capacity);

check('particleDensity: at 1 the density is today\'s for every quality; the lever down halves it, a later setDensity keeps it, the pools stay as built', () => {
    const today = (particles) => Math.max(0.25, Math.min(1.5, particles));
    for (const [options, particles] of [
        [{}, 1],
        [{ lowPower: true }, 0.5],
        [{ quality: { particles: 0.25 } }, 0.25],
        [{ quality: { particles: 0.1 } }, 0.1],
        [{ quality: { particles: 1.5 } }, 1.5],
        [{ quality: { particles: 3 } }, 3],
    ]) {
        const effects = new ParticleEffects(new THREE.Scene(), options);
        assert.equal(effects.density, today(particles), JSON.stringify(options));
        effects.setDensity(particles, 1);
        assert.equal(effects.density, today(particles));
        effects.dispose();
    }
    const effects = new ParticleEffects(new THREE.Scene(), { lowPower: true, quality: { particles: 0.5 } });
    const capacity = effects.capacityScale;
    const pools = poolCapacities(effects);
    assert(pools.length >= 2, `${pools.length} pools`);
    effects.setDensity(0.5, 0.5);
    assert.equal(effects.density, 0.25);
    effects.setDensity(1);
    assert.equal(effects.density, 0.5, 'Game.setQuality\'s setDensity keeps the lever');
    effects.setDensity(0.1);
    assert.equal(effects.density, 0.125, 'quality\'s own floor, 0.25, halves too: the lowest it goes');
    effects.setDensity(1, 1);
    assert.equal(effects.density, 1, 'the lever up: quality\'s own density');
    assert.equal(effects.capacityScale, capacity);
    assert.deepEqual(poolCapacities(effects), pools);
    effects.dispose();
});

// ── W5.5: skidDensity ───────────────────────────────────────────────────────

/** Quads a straight 3 m rear-tyre streak lays (surface-wear-selftest's layStreak). */
function streakQuads(marks) {
    const writer = marks.createWriter();
    const surface = { height: 0, gradient: 0, bank: 0 };
    const before = marks.head;
    for (let step = 0; step <= 30; step++) {
        writer.layLanes({ x: 0, z: step * 0.1, heading: 0 }, surface, false, 0.6, 0, 0, 1);
    }
    writer.end();
    marks.removeWriter(writer);
    return marks.head - before;
}

/** Quads a locked-up car lays 100 m from the camera (inside today's 150 m cull). */
function farQuads(marks) {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 2, -100);
    camera.updateMatrixWorld();
    const writer = marks.createWriter();
    const before = marks.head;
    for (let step = 0; step < 12; step++) {
        marks.update(1 / 60, camera);
        writer.write(1 / 60, { x: 0, z: step * 0.5, heading: 0, vForward: 40, out: { lockR: 1 } }, { height: 0 }, null, { brake: 1 }, { lockR: 1 });
    }
    writer.end();
    marks.removeWriter(writer);
    return marks.head - before;
}

check('skidDensity: fewer, longer segments and a shorter cull; the ring, buffers and material are the same objects, and 1 lays what it did', () => {
    const marks = new SkidMarks(new THREE.Scene());
    const objects = [marks.mesh, marks.mesh.geometry, marks.mesh.material, marks.positions, marks.colors, marks.uvs,
        ...Object.values(marks.mesh.geometry.attributes), marks.mesh.geometry.index];
    const sizes = [marks.positions.length, marks.colors.length, marks.uvs.length, marks.mesh.geometry.index.count];
    const program = marks.mesh.material.version;
    const full = streakQuads(marks);
    const reachFull = farQuads(marks);
    assert(full > 20 && reachFull > 0, `${full} quads, ${reachFull} at 100 m`);
    marks.setDensity(0.5);
    const sparse = streakQuads(marks);
    const reachHalf = farQuads(marks);
    console.log(`  skid quads at density 1 → 0.5: a 3 m streak ${full} → ${sparse}, a car 100 m away ${reachFull} → ${reachHalf}`);
    assert(sparse > 0 && sparse * 3 < full, `${sparse} vs ${full} quads`);
    assert.equal(reachHalf, 0, 'a car 100 m away lays nothing at half density (75 m)');
    marks.setDensity(1);
    assert.equal(streakQuads(marks), full);
    assert.equal(farQuads(marks), reachFull);
    assert.deepEqual([marks.mesh, marks.mesh.geometry, marks.mesh.material, marks.positions, marks.colors, marks.uvs,
        ...Object.values(marks.mesh.geometry.attributes), marks.mesh.geometry.index], objects);
    assert.deepEqual([marks.positions.length, marks.colors.length, marks.uvs.length, marks.mesh.geometry.index.count], sizes);
    assert.equal(marks.mesh.material.version, program, 'no material rebuild');
    const fresh = new SkidMarks(new THREE.Scene());
    assert.equal(streakQuads(fresh), full, 'a fresh ring lays the same streak');
    marks.dispose();
    fresh.dispose();
});

// ── W5.5: rivalLodBias ──────────────────────────────────────────────────────

/** carLod.js selectLod on the base tree (HEAD d812477), verbatim. */
function selectLodBase(dEff, current, table, heroWeight = 0, hysteresis = 0.1) {
    const stretch = 1 + (heroWeight > 0 ? (heroWeight < 1 ? heroWeight : 1) : 0);
    let level = 0;
    for (let k = 0; k < table.length; k++) {
        let threshold = table[k] * stretch;
        if (current > k) {
            threshold -= threshold * hysteresis;
        }
        if (dEff >= threshold) {
            level = k + 1;
        } else {
            break;
        }
    }
    return level;
}

/**
 * A rival's rig as updateRigLod reads it, `z` m ahead of the origin, on P26's
 * tables over the plain distance (lod-selftest covers the projected metric).
 */
function rivalRig(z, phone) {
    return {
        lod: { level: 0, auto: false, phone, setLevel(k) { this.level = k; } },
        descriptors: { lods: { ...PADOK_LODS_DEFAULT, metric: 'distance' } },
        root: { position: { x: 0, y: 0, z } },
        body: { position: { y: 0 } },
    };
}

function originCamera() {
    return { position: { x: 0, y: 0, z: 0 }, fov: 60, zoom: 1 };
}

check('rivalLodBias: updateRigLod\'s lodScale scales every threshold, hysteresis and heroes included: left out or 1, today\'s level on both tables; 0.5, the level of a halved table', () => {
    const camera = originCamera();
    let cases = 0;
    for (const phone of [false, true]) {
        const table = phone ? PADOK_LODS_DEFAULT.phone : PADOK_LODS_DEFAULT.desktop;
        for (const [heroWeight, visualsV2] of [[0, false], [0.7, false], [0.35, true], [0.7, true], [1, true]]) {
            const hero = visualsV2 ? heroWeight : 0;
            const plain = rivalRig(0, phone);
            const one = rivalRig(0, phone);
            const half = rivalRig(0, phone);
            let level = 0;
            let halved = 0;
            for (let step = 0; step <= 1600; step++) {
                // Out to 200 m and back, so the hysteresis counts too.
                const z = step <= 800 ? step / 4 : (1600 - step) / 4;
                for (const rig of [plain, one, half]) {
                    rig.root.position.z = z;
                }
                updateRigLod(plain, camera, heroWeight, visualsV2);
                updateRigLod(one, camera, heroWeight, visualsV2, 1);
                updateRigLod(half, camera, heroWeight, visualsV2, 0.5);
                level = selectLodBase(z, level, table, hero);
                halved = selectLodBase(z, halved, table.map((start) => start / 2), hero);
                assert.deepEqual([plain.lod.level, one.lod.level, half.lod.level], [level, level, halved], `${phone ? 'phone' : 'desktop'}, hero ${hero}, at ${z} m`);
                assert(halved >= level, 'never a finer level with the lever down');
                cases++;
            }
        }
    }
    assert(cases > 16000, `${cases} cases`);
});

check('rivalLodBias on the ladder: a phone rival is LOD2 from 30 m on rung 4, from 60 m again when the lever is back up', () => {
    const camera = originCamera();
    const { levers } = setLadderRung(createLadderState(), 4);
    const rig = rivalRig(29.9, true);
    updateRigLod(rig, camera, 0, true, levers.rivalLodBias);
    assert.equal(rig.lod.level, 1);
    rig.root.position.z = 30.1;
    updateRigLod(rig, camera, 0, true, levers.rivalLodBias);
    assert.equal(rig.lod.level, 2);
    updateRigLod(rig, camera, 0, true, createLadderState().levers.rivalLodBias);
    assert.equal(rig.lod.level, 1);
});

/**
 * One frame of Game's loop over five rivals with the lever read from
 * `levers`, down and up in turn (its field holds a double then).
 *
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeRivalLods(leak) {
    const camera = originCamera();
    const rivals = [10, 25, 40, 55, 70].map((z) => rivalRig(z, true));
    const state = createLadderState();
    const sink = [null];
    return (i) => {
        if ((i & 1023) === 0) {
            setLadderRung(state, i & 1024 ? 4 : 0);
        }
        for (let k = 0; k < rivals.length; k++) {
            updateRigLod(rivals[k], camera, 0, true, state.levers.rivalLodBias);
        }
        if (leak) {
            sink[0] = { i };
        }
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: updateRigLod ×5 with the lever ${clean.toFixed(2)} B a frame (the leak control sees ${leak.toFixed(0)})`);
    check('updateRigLod with rivalLodBias allocates nothing per frame', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `${clean.toFixed(1)} B a frame`);
    });
}

console.log(`\nGovernor levers: ${checks} checks passed.`);
