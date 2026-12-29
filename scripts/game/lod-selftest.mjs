/**
 * The car LOD contract (ultra U2 lead decision D4; car wave 4 plan W4-7,
 * errata E26) on „Падок P26": carLod.js and car.js rig.lod.
 *   - the tables: the shipped extras' lods = PADOK_LODS_DEFAULT = desktop
 *     [15, 80], phone [0, 60], phoneSubject [15, 60], hysteresis 0.1,
 *     projected against 57.1°; selectLod's THREE.LOD hysteresis on each;
 *   - effectiveDistance d·tan(fovV/2)/tan(57.1°/2): a wider FOV switches
 *     sooner; nothing in it reads pixels, so the renderScale and the DPR
 *     cannot move a switch (a full resolution sweep);
 *   - the player's policy (updatePlayerLod): a desktop player has no levels;
 *     on a phone onboard is LOD0, the chase view the phone table (LOD1 from
 *     0 m), the TV / replay / attract subject phoneSubject (LOD0 under 15 m);
 *     the phone player has no render-time driver (LOD0 until Game picks);
 *     the tables follow the rig's own phone flag, whatever the caller passes;
 *   - desktop rivals switch LOD0 → LOD1 → LOD2 at 15 / 80 m effective and
 *     back at 13.5 / 72 m, frame for frame with three's THREE.LOD over a
 *     drive-by, before Game drives them (the render-time driver) and after
 *     (updateRigLod); phone rivals never reach level 0, either way;
 *   - one pivot set: each level's tyres swapped under it (hub, radius,
 *     discs, shown at once as updateCarRig faded them), LOD2 hides the
 *     pivots, the helmet hides at LOD2, levels may share a body; the body
 *     pose never sees the level (no pop);
 *   - updateRigLod and updatePlayerLod allocate nothing and cost well under
 *     5 µs a car.
 *
 *   node scripts/game/lod-selftest.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import {
    attachCarTemplate,
    buildCar,
    buildOpponentRigFromTemplate,
    createRigLod,
    updateCarRig,
    updatePlayerLod,
    updateRigLod,
} from '../../resources/js/game/car.js';
import { LOD_REF_FOV_V, PADOK_LODS_DEFAULT } from '../../resources/js/game/carDescriptors.js';
import { effectiveDistance, playerLodTable, selectLod } from '../../resources/js/game/carLod.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

const SURFACE = { height: 0, gradient: 0, bank: 0 };
const RIVAL = 'pirin';
const DESKTOP = PADOK_LODS_DEFAULT.desktop;
const PHONE = PADOK_LODS_DEFAULT.phone;
const SUBJECT = PADOK_LODS_DEFAULT.phoneSubject;

const template = await loadShippedCarTemplate();

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]), { frames: 20000 });
    process.exit(0);
}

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

/** A camera with the reference FOV (effective distance = distance) at the origin, looking down +Z. */
function referenceCamera(fov = LOD_REF_FOV_V) {
    const camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.05, 2000);
    camera.position.set(0, 1.0, 0);
    camera.lookAt(0, 1.0, 100);
    camera.updateMatrixWorld();
    return camera;
}

/** Puts a rig `gap` m ahead of the reference camera (on the body: y 1.0, the camera's height). */
function placeAt(rig, gap, dyn = null) {
    updateCarRig(rig, { x: 0, z: gap, heading: 0, vForward: 50, vLateral: 0, yawRate: 0, slip: 0, steer: 0 }, { height: 1.0, gradient: 0, bank: 0 }, 1 / 60, dyn);
}

check('the tables: the shipped extras\' lods = PADOK_LODS_DEFAULT (desktop [15, 80], phone [0, 60], phoneSubject [15, 60], hysteresis 0.1, projected at 57.1°), and every P26 rig carries them', () => {
    const shipped = template.padok.lods;
    assert.equal(shipped.metric, 'projected');
    assert.equal(shipped.refFovV, LOD_REF_FOV_V);
    assert.equal(LOD_REF_FOV_V, 57.1);
    for (const key of ['desktop', 'phone', 'phoneSubject']) {
        assert.deepEqual([...shipped[key]], [...PADOK_LODS_DEFAULT[key]], key);
    }
    assert.deepEqual([...DESKTOP], [15, 80]);
    assert.deepEqual([...PHONE], [0, 60]);
    assert.deepEqual([...SUBJECT], [15, 60]);
    assert.equal(shipped.hysteresis, 0.1);
    const rival = buildOpponentRigFromTemplate(template, RIVAL);
    assert.deepEqual(rival.descriptors.lods, { metric: 'projected', refFovV: 57.1, desktop: [15, 80], phone: [0, 60], phoneSubject: [15, 60], hysteresis: 0.1 });
    rival.dispose();
});

check('selectLod: THREE.LOD\'s hysteresis on each P26 table; heroes one level finer to twice the distance', () => {
    const trace = (table, distances) => {
        let level = 0;
        return distances.map((d) => (level = selectLod(d, level, table, 0, 0.1)));
    };
    // Desktop: LOD0, LOD1 from 15 m, LOD2 from 80 m; back at 72 m and 13.5 m.
    assert.deepEqual(trace(DESKTOP, [10, 15, 40, 80, 100, 72.1, 71.9, 14, 13.6, 13.4]), [0, 1, 1, 2, 2, 2, 1, 1, 1, 0]);
    // Phone: never LOD0 (threshold 0), LOD2 from 60 m, back at 54 m.
    assert.deepEqual(trace(PHONE, [0, 1, 59.9, 60, 54.1, 53.9, 0]), [1, 1, 1, 2, 2, 1, 1]);
    assert.equal(selectLod(0, 0, PHONE), 1, 'a phone table never yields level 0');
    // The TV subject on a phone: LOD0 under 15 m.
    assert.deepEqual(trace(SUBJECT, [8, 14.9, 15, 59, 60, 54.1, 53.9, 13.6, 13.4]), [0, 0, 1, 1, 2, 2, 1, 1, 0]);
    // Heroes: thresholds × (1 + weight).
    assert.equal(selectLod(29, 0, DESKTOP, 1), 0, 'a full hero holds LOD0 to 30 m');
    assert.equal(selectLod(30, 0, DESKTOP, 1), 1);
    assert.equal(selectLod(100, 0, DESKTOP, 1), 1, 'one level finer, not two');
    assert.equal(selectLod(200, 0, DESKTOP, 5), 2, 'the weight is clamped to 1');
});

check('effectiveDistance: d·tan(fovV/2)/tan(57.1°/2); a wider FOV switches sooner; the renderScale and the DPR never move a switch', () => {
    assert.ok(Math.abs(effectiveDistance(60, LOD_REF_FOV_V) - 60) < 1e-12, 'the reference FOV is the identity');
    assert.ok(effectiveDistance(60, 72) > 60 && effectiveDistance(60, 40) < 60);
    // 14 m through 55.3° (86° horizontal at 16:9): 13.5 m effective, LOD0; through 72° (the 105° slider) 18.7 m: LOD1.
    const rig = buildOpponentRigFromTemplate(template, RIVAL);
    const camera = referenceCamera(55.3);
    placeAt(rig, 14);
    updateRigLod(rig, camera, 0, true);
    assert.equal(rig.lod.level, 0);
    camera.fov = 72;
    camera.updateProjectionMatrix();
    updateRigLod(rig, camera, 0, true);
    assert.equal(rig.lod.level, 1, 'a wide FOV draws it smaller: LOD1');
    camera.fov = 55.3;
    const levels = new Set();
    for (const [width, height, dpr, scale] of [[1920, 1080, 1, 1], [1920, 1080, 2, 0.55], [812, 375, 3, 0.7], [3840, 2160, 1, 1], [1366, 657, 1.25, 0.8]]) {
        camera.aspect = (width * dpr * scale) / (height * dpr * scale);
        camera.updateProjectionMatrix();
        rig.lod.setLevel(0);
        placeAt(rig, 16);
        updateRigLod(rig, camera, 0, true);
        levels.add(rig.lod.level);
    }
    assert.equal(levels.size, 1, 'one level for every resolution, DPR and renderScale');
    rig.dispose();
});

check('the player\'s policy: playerLodTable picks desktop / phone / phoneSubject; a desktop player has no levels; on a phone onboard is LOD0, the chase view LOD1 from 0 m, the TV subject LOD0 under 15 m', () => {
    assert.equal(playerLodTable(PADOK_LODS_DEFAULT, false, false), DESKTOP);
    assert.equal(playerLodTable(PADOK_LODS_DEFAULT, true, false), DESKTOP, 'desktop: no subject table');
    assert.equal(playerLodTable(PADOK_LODS_DEFAULT, false, true), PHONE);
    assert.equal(playerLodTable(PADOK_LODS_DEFAULT, true, true), SUBJECT);
    assert.equal(playerLodTable({ desktop: DESKTOP, phone: PHONE }, true, true), PHONE, 'an export without phoneSubject lends phone');

    const desktop = buildCar();
    attachCarTemplate(desktop, template, {});
    assert.equal(desktop.lod, null, 'the desktop player draws LOD0 only');
    updatePlayerLod(desktop, referenceCamera(), { onboard: false, subject: true, lowPower: false });
    assert.equal(desktop.lod, null);
    desktop.dispose();

    const phone = buildCar();
    attachCarTemplate(phone, template, { lowPower: true });
    assert.equal(phone.lod.levels.length, 3);
    assert.equal(phone.lod.phone, true);
    // No render-time driver: until Game's first updatePlayerLod a phone player draws LOD0 (a lobby or
    // attract render before Game decides shows the full car, never a cockpit without its parts).
    assert.equal(phone.lod.driver, null, 'the player picks no level of its own');
    let drivers = 0;
    phone.root.traverse((object) => {
        if (object.isLOD) drivers++;
    });
    assert.equal(drivers, 0, 'nothing in its scene graph picks one at render time');
    const chase = referenceCamera(62);
    placeAt(phone, 8.8);
    phone.root.updateMatrixWorld(true);
    assert.equal(phone.lod.level, 0, 'LOD0 until Game picks');
    // The rig's own phone flag picks the table: no view (the chase view) 8.8 m behind at 62° is LOD1.
    updatePlayerLod(phone, chase);
    assert.equal(phone.lod.level, 1, 'no view: the chase view on the phone table');
    updatePlayerLod(phone, chase, { onboard: false, subject: false, lowPower: false });
    assert.equal(phone.lod.level, 1, 'a stray lowPower: false cannot put a phone rig on the desktop table');
    const view = { onboard: false, subject: false };
    const at = (gap, onboard, subject) => {
        view.onboard = onboard;
        view.subject = subject;
        placeAt(phone, gap);
        updatePlayerLod(phone, chase, view);
        return phone.lod.level;
    };
    const rows = [
        ['chase 8.8 m', at(8.8, false, false), 1],
        ['onboard', at(0.2, true, false), 0],
        ['onboard far (a replay cut)', at(90, true, true), 0],
        ['subject 8 m', at(8, false, true), 0],
        ['subject 20 m', at(20, false, true), 1],
        ['subject 70 m', at(70, false, true), 2],
        ['chase 70 m', at(70, false, false), 2],
        ['chase 8.8 m again', at(8.8, false, false), 1],
        ['subject 8.8 m', at(8.8, false, true), 0],
        ['chase 8.8 m', at(8.8, false, false), 1],
    ];
    for (const [name, level, expected] of rows) assert.equal(level, expected, name);
    assert.equal(phone.lod.auto, false, 'Game drives it from the first call');
    console.log(`  phone player: ${rows.map(([name, level]) => `${name} → LOD${level}`).join(', ')}`);
    phone.dispose();
});

/** The THREE.LOD a P26 desktop rival is equivalent to at the reference FOV: 0 / 15 / 80 m, 10%. */
function referenceLod(rig) {
    const lod = new THREE.LOD();
    lod.addLevel(new THREE.Object3D(), 0, 0.1);
    lod.addLevel(new THREE.Object3D(), 15, 0.1);
    lod.addLevel(new THREE.Object3D(), 80, 0.1);
    rig.body.add(lod);
    return lod;
}

check('desktop rivals: LOD0 → LOD1 → LOD2 at 15 / 80 m and back at 72 / 13.5 m, frame for frame with THREE.LOD (at 57.1° the effective distance is the distance), before and after Game drives them', () => {
    for (const driven of [false, true]) {
        const scene = new THREE.Scene();
        const rig = buildOpponentRigFromTemplate(template, RIVAL);
        scene.add(rig.root);
        const reference = referenceLod(rig);
        const camera = referenceCamera();
        scene.add(camera);
        let mismatches = 0;
        let switches = 0;
        let last = rig.lod.level;
        const visited = new Set();
        for (let frame = 0; frame < 1200; frame++) {
            const gap = 5 + 115 * Math.sin((Math.PI * frame) / 1200);
            camera.position.set(0, 1.0, frame * 0.5);
            camera.lookAt(0, 1.0, frame * 0.5 + 100);
            placeAt(rig, camera.position.z + gap, { gLong: 0, gLat: 0 });
            if (driven) {
                updateRigLod(rig, camera, 0, false);
            } else {
                scene.updateMatrixWorld();
                camera.updateMatrixWorld();
                scene.traverseVisible((object) => {
                    if (object.isLOD && object.autoUpdate && object !== reference) object.update(camera);
                });
            }
            scene.updateMatrixWorld();
            reference.update(camera);
            visited.add(rig.lod.level);
            if (rig.lod.level !== reference.getCurrentLevel()) mismatches++;
            if (rig.lod.level !== last) {
                switches++;
                last = rig.lod.level;
            }
        }
        console.log(`  ${driven ? 'updateRigLod (Game)' : 'render-time driver'}: ${switches} switches over 5 → 120 → 5 m, ${mismatches} frames off THREE.LOD`);
        assert.equal(mismatches, 0, 'frame for frame');
        assert.equal(switches, 4, '0 → 1 → 2 → 1 → 0: no pop in between');
        assert.deepEqual([...visited].sort(), [0, 1, 2]);
        rig.dispose();
    }
});

check('phone rivals never reach level 0: Game\'s updateRigLod on the phone table and the render-time driver alike, heroes included; their level 0 is LOD1', () => {
    const rig = buildOpponentRigFromTemplate(template, RIVAL, { lowPower: true });
    assert.equal(rig.lod.level, 1, 'they start at LOD1');
    assert.equal(rig.lod.phone, true);
    const camera = referenceCamera(62);
    const seen = new Set();
    rig.root.updateMatrixWorld(true);
    for (const gap of [0.5, 5, 14, 30, 70, 200, 70, 30, 14, 5, 0.5]) {
        placeAt(rig, gap);
        rig.root.updateMatrixWorld(true);
        rig.lod.driver.update(camera);
        seen.add(rig.lod.level);
    }
    // Game's call: the rig's own phone flag picks the table (no lowPower argument).
    for (const weight of [0, 1]) {
        for (const gap of [0.5, 5, 14, 30, 70, 200, 70, 30, 14, 5, 0.5]) {
            placeAt(rig, gap);
            updateRigLod(rig, camera, weight, true);
            seen.add(rig.lod.level);
        }
    }
    assert.ok(!seen.has(0), `levels seen: ${[...seen].sort().join(', ')}`);
    assert.deepEqual([...seen].sort(), [1, 2]);
    // Were level 0 ever asked for, it is the same LOD1 body.
    rig.lod.setLevel(0);
    assert.ok(rig.lod.levels[1].body.visible, 'the aliased LOD1 body shows at level 0');
    rig.dispose();
});

check('one pivot set: each level\'s tyres under the same spin pivots on the same hubs (radius, discs), LOD2 hides the pivots, the helmet hides at LOD2, one body visible at a time', () => {
    const rig = buildOpponentRigFromTemplate(template, RIVAL);
    assert.equal(rig.wheels.length, 4, 'four pivots, not twelve');
    const levels = rig.lod.levels;
    assert.equal(levels.length, 3);
    assert.equal(levels[2].wheels, null);
    for (const [w, wheel] of rig.wheels.entries()) {
        assert.ok(wheel.spin.children.includes(levels[0].wheels[w].mesh) && wheel.spin.children.includes(levels[1].wheels[w].mesh), 'both tyres under the one spin pivot');
        assert.deepEqual(levels[0].wheels[w].hub, levels[1].wheels[w].hub, 'LOD0 and LOD1 share the hubs');
    }
    for (const k of [0, 1, 2, 1, 0]) {
        rig.lod.setLevel(k);
        assert.deepEqual(levels.map((level) => level.body.visible), [0, 1, 2].map((i) => i === k), `level ${k}: one body`);
        assert.equal(rig.helmet.parent.visible, k < 2, `level ${k}: helmet`);
        for (const [w, wheel] of rig.wheels.entries()) {
            assert.equal(wheel.steer.visible, k < 2, `level ${k}: pivots`);
            if (k < 2) {
                const own = levels[k].wheels[w];
                assert.equal(wheel.mesh, own.mesh);
                assert.equal(wheel.radius, own.radius);
                assert.equal(wheel.discs, own.discs);
                assert.deepEqual(wheel.steer.position.toArray(), own.hub);
                assert.ok(own.mesh.visible && !levels[1 - k].wheels[w].mesh.visible);
            }
        }
    }
    // Levels may share a body and list the same extra (a phone rival's level 0 is its level 1).
    const shared = new THREE.Object3D();
    const other = new THREE.Object3D();
    const extra = new THREE.Object3D();
    const bare = buildCar();
    bare.lod = createRigLod(bare, [{ body: shared, wheels: null, show: [extra] }, { body: shared, wheels: null, show: [extra] }, { body: other, wheels: null, show: [] }], { phone: true });
    for (const [k, body, shown] of [[0, true, true], [2, false, false], [1, true, true]]) {
        bare.lod.setLevel(k);
        assert.equal(shared.visible, body, `alias level ${k}`);
        assert.equal(other.visible, !body);
        assert.equal(extra.visible, shown);
    }
    bare.dispose();

    // Blur discs (the phone player's LOD0 and LOD1 share one pair per wheel; Node has no canvas,
    // so stand-ins): a level's discs show at once as updateCarRig faded them, never a frame late.
    const blurred = buildCar();
    const disc = (opacity) => Object.assign(new THREE.Object3D(), { material: { opacity }, visible: false });
    const wheelsOf = (discs) => blurred.wheels.map((wheel, w) => ({
        mesh: new THREE.Object3D(), hub: wheel.steer.position.toArray(), radius: wheel.radius, width: wheel.width, discs: discs[w],
    }));
    const pairs = blurred.wheels.map(() => [disc(0.6), disc(0.6)]);
    blurred.lod = createRigLod(blurred, [
        { body: new THREE.Object3D(), wheels: wheelsOf(pairs) },
        { body: new THREE.Object3D(), wheels: wheelsOf(pairs) },
        { body: new THREE.Object3D(), wheels: null },
    ]);
    blurred.lod.setLevel(2);
    assert.ok(pairs.flat().every((d) => !d.visible), 'LOD2: no wheels, no discs');
    blurred.lod.setLevel(1);
    assert.ok(pairs.flat().every((d) => d.visible), 'the switch frame keeps the faded-in discs');
    for (const d of pairs.flat()) d.material.opacity = 0;
    blurred.lod.setLevel(0);
    assert.ok(pairs.flat().every((d) => !d.visible), 'faded-out discs stay hidden');
    blurred.dispose();
    rig.dispose();
});

check('the body pose rides the same numbers through LOD switches (no pop): updateCarRig\'s body is the level-independent sprung frame', () => {
    const rig = buildOpponentRigFromTemplate(template, RIVAL);
    const twin = buildOpponentRigFromTemplate(template, RIVAL);
    const state = { x: 0, z: 0, heading: 0.1, vForward: 70, vLateral: 0.4, yawRate: 0.2, slip: 0.05, steer: 0.2 };
    let worst = 0;
    for (let frame = 0; frame < 300; frame++) {
        if (frame === 60) rig.lod.setLevel(1);
        if (frame === 140) rig.lod.setLevel(2);
        if (frame === 220) rig.lod.setLevel(0);
        state.z += 70 / 60;
        const dyn = { gLong: -20 * Math.sin(frame / 20), gLat: 15 * Math.cos(frame / 30) };
        updateCarRig(rig, state, SURFACE, 1 / 60, dyn);
        updateCarRig(twin, state, SURFACE, 1 / 60, { ...dyn });
        for (const k of ['x', 'y', 'z']) {
            worst = Math.max(worst, Math.abs(rig.body.rotation[k] - twin.body.rotation[k]), Math.abs(rig.body.position[k] - twin.body.position[k]));
        }
        for (let w = 0; w < 4; w++) {
            worst = Math.max(worst, Math.abs(rig.wheels[w].steer.rotation.y - twin.wheels[w].steer.rotation.y));
        }
    }
    assert.equal(worst, 0, 'the sprung body and the steering never see the level');
    rig.dispose();
    twin.dispose();
});

// ── Allocation and cost ─────────────────────────────────────────────────────
/**
 * One frame of a race's LOD work on one device: five rivals through
 * updateRigLod (desktop: heroes and the visualsV2 stretch; phone: the phone
 * table) and the player through updatePlayerLod (onboard, the TV subject and
 * the chase view in turn; a desktop player has no levels). A game is either
 * a desktop or a phone, so each is probed on its own. 'leak' is the phone
 * frame plus one small object per call (the control).
 *
 * @param {'desktop'|'phone'|'leak'} mode
 * @returns {(n: number) => void}
 */
function probeFrame(mode) {
    const lowPower = mode !== 'desktop';
    const leak = mode === 'leak';
    const rivals = [];
    for (let i = 0; i < 5; i++) rivals.push(buildOpponentRigFromTemplate(template, RIVAL, { lowPower }));
    const player = buildCar();
    attachCarTemplate(player, template, { lowPower });
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    const view = { onboard: false, subject: false };
    const kept = new Array(64).fill(null);
    return (n) => {
        camera.position.z = n * 0.3;
        for (let i = 0; i < 5; i++) {
            rivals[i].root.position.z = camera.position.z + 4 + 25 * i + 20 * Math.sin(n * 0.01 + i);
            updateRigLod(rivals[i], camera, (i & 1) * 0.7, (n & 256) !== 0);
        }
        player.root.position.z = camera.position.z + 8.8 + 50 * (0.5 + 0.5 * Math.sin(n * 0.02));
        view.onboard = (n & 127) < 16;
        view.subject = (n & 512) !== 0;
        updatePlayerLod(player, camera, view);
        if (leak) kept[n & 63] = { n };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const desktopFrame = probeAllocations(self, 'desktop', { atMost: 0.5 });
    const phoneFrame = probeAllocations(self, 'phone', { atMost: 0.5 });
    const clean = Math.max(desktopFrame, phoneFrame);
    const leak = probeAllocations(self, 'leak');
    const rigs = [];
    for (let i = 0; i < 5; i++) rigs.push(buildOpponentRigFromTemplate(template, RIVAL));
    const player = buildCar();
    attachCarTemplate(player, template, { lowPower: true });
    const camera = new THREE.PerspectiveCamera(55.3, 16 / 9, 0.05, 2000);
    const view = { onboard: false, subject: true };
    const frames = 200000;
    let start = process.hrtime.bigint();
    for (let n = 0; n < frames; n++) {
        const rig = rigs[n % 5];
        rig.root.position.z = 5 + (n % 97);
        updateRigLod(rig, camera, 0.5, true);
    }
    const perCar = Number(process.hrtime.bigint() - start) / frames / 1000;
    start = process.hrtime.bigint();
    for (let n = 0; n < frames; n++) {
        player.root.position.z = 5 + (n % 97);
        updatePlayerLod(player, camera, view);
    }
    const perPlayer = Number(process.hrtime.bigint() - start) / frames / 1000;
    console.log(`  updateRigLod ×5 + updatePlayerLod: ${desktopFrame.toFixed(2)} B a desktop frame, ${phoneFrame.toFixed(2)} B a phone frame (control ${leak.toFixed(0)}); ${perCar.toFixed(3)} µs a rival, ${perPlayer.toFixed(3)} µs the player`);
    check('updateRigLod and updatePlayerLod allocate nothing and cost under 5 µs a car', () => {
        assert.ok(leak >= 24, 'the control allocates');
        assert.ok(clean < 1, `${clean.toFixed(2)} B`);
        assert.ok(perCar < 5 && perPlayer < 5, `${perCar.toFixed(3)} / ${perPlayer.toFixed(3)} µs`);
    });
}

console.log(`СЕЛФТЕСТ ОК: car LOD, ${checks} checks.`);
