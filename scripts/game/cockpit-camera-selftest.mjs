import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CHASE_TUNING, PORTRAIT_FOV_V_MAX, chaseVerticalFov, createChaseCamera, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET, ONBOARD_EYE, ONBOARD_FRAMING } from '../../resources/js/game/cockpitFraming.js';
import { BUZZ_HEAD_ISOLATION } from '../../resources/js/game/carLife.js';
import { HEAD_MOTION_TUNING } from '../../resources/js/game/headMotion.js';
import { ONBOARD_STYLES } from '../../resources/js/game/onboardStyle.js';
import { CAR, FIXED_DT } from '../../resources/js/game/physics.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { createTvDirector } from '../../resources/js/game/tvDirector.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

/** The P26 helmet anchor (carModel cockpitPosition): the design eye minus DESIGN_EYE_OFFSET. */
const HELMET_ANCHOR = Object.freeze(new THREE.Vector3(
    DESIGN_EYE_BODY.x - DESIGN_EYE_OFFSET.x,
    DESIGN_EYE_BODY.y - DESIGN_EYE_OFFSET.y,
    DESIGN_EYE_BODY.z - DESIGN_EYE_OFFSET.z,
));

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]), { frames: 6000 });
    process.exit(0);
}

const data = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
const circuit = circuitFor(data.slug);
/** The FOV these numbers were measured at (the default before the onboard styles). */
const CALIBRATION_FOV_H = 86;
const UP = new THREE.Vector3(0, 1, 0);
const YAW_PI = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);

function makeRig() {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const helmet = new THREE.Group();
    helmet.position.copy(HELMET_ANCHOR);
    body.add(helmet);
    return { root, body, helmet };
}

function poseRig(rig, state, surface, time = 0) {
    rig.root.position.set(state.x, surface.height, state.z);
    rig.root.rotation.y = state.heading;
    // Some suspension motion so the chassis frame is not just a yaw.
    rig.body.rotation.set(0.02 * Math.sin(time * 3), 0, -0.015 + 0.01 * Math.cos(time * 2));
    rig.body.position.y = 0.004 * Math.sin(time * 5);
}

function designEyeWorld(rig) {
    const eye = rig.helmet.position.clone().add(new THREE.Vector3(DESIGN_EYE_OFFSET.x, DESIGN_EYE_OFFSET.y, DESIGN_EYE_OFFSET.z));
    return rig.body.localToWorld(eye);
}

function nominalEyeWorld(rig) {
    const eye = rig.helmet.position.clone().add(new THREE.Vector3(
        DESIGN_EYE_OFFSET.x + ONBOARD_EYE.side,
        DESIGN_EYE_OFFSET.y + ONBOARD_EYE.lift,
        DESIGN_EYE_OFFSET.z + ONBOARD_EYE.forward
    ));
    return rig.body.localToWorld(eye);
}

/** The cockpit group's world pose equals the chassis frame at the unshaken design eye. */
function assertChassisLocked(rig, overlay, message) {
    const groupQuat = overlay.getWorldQuaternion(new THREE.Quaternion());
    const chassisQuat = rig.body.getWorldQuaternion(new THREE.Quaternion()).multiply(YAW_PI);
    assert.ok(groupQuat.angleTo(chassisQuat) < 1e-4, `${message}: cockpit rotates with the chassis (${groupQuat.angleTo(chassisQuat)})`);
    const groupPos = overlay.getWorldPosition(new THREE.Vector3());
    const drift = groupPos.distanceTo(designEyeWorld(rig));
    assert.ok(drift < 0.001, `${message}: cockpit sits at the design eye (${(drift * 1000).toFixed(3)} mm)`);
}

// ── Eye point, chassis lock, clipping, physics isolation ──────────────────
const sim = createSimFromData(data);
let rig = makeRig();
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
const overlay = new THREE.Group();
camera.add(overlay);
const wheel = new THREE.Group();
const controller = createChaseCamera(camera, sim.track, { circuit, rig, halo: overlay, steeringWheel: wheel });
poseRig(rig, sim.state, sim.surface);
const originalState = JSON.stringify(sim.state);

controller.setMode('onboard');
assert.equal(rig.helmet.visible, false, 'own helmet must not surround the eye');
assert.ok(camera.near <= 0.05, 'close cockpit parts must survive near clipping');
controller.snap(sim.state, sim.surface);
assert.ok(camera.position.distanceTo(nominalEyeWorld(rig)) < 1e-6, 'snap places the eye at design eye + ONBOARD_EYE');
{
    // Pin the frame convention of ONBOARD_EYE, whatever its tuned values:
    // side < 0 is the driver's right (the car faces +Z, right = −X), lift is up.
    const offset = camera.position.clone().sub(designEyeWorld(rig));
    const bodyQuat = rig.body.getWorldQuaternion(new THREE.Quaternion());
    const driversRight = new THREE.Vector3(-1, 0, 0).applyQuaternion(bodyQuat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(bodyQuat);
    assert.ok(Math.abs(offset.dot(driversRight) + ONBOARD_EYE.side) < 1e-6, 'ONBOARD_EYE.side < 0 moves the lens to the driver\'s right eye');
    assert.ok(Math.abs(offset.dot(up) - ONBOARD_EYE.lift) < 1e-6, 'ONBOARD_EYE.lift raises the lens');
    // And the view from there looks out of the nose, tilted onboardPitch
    // down towards the road (the horizon sits above the frame's middle).
    const view = camera.getWorldDirection(new THREE.Vector3());
    const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(bodyQuat);
    const pitch = CHASE_TUNING.onboardPitch;
    assert.ok(pitch > 0 && pitch < 0.15, 'a small constant pitch');
    // 7°, the adopted framing's (car spec §5.6 R1): the cockpit's 'full'
    // framing, the rim line and D2 were measured for it
    // (cockpit-framing-selftest), and at CALIBRATION_FOV_H the horizon sits
    // ~38.3% down a 16:9 frame.
    assert.ok(Math.abs(pitch - THREE.MathUtils.degToRad(ONBOARD_FRAMING.pitchDeg)) < 1e-12 && ONBOARD_FRAMING.pitchDeg === 7, 'the shipped pitch is R1\'s 7°');
    const horizonAt = fovH => (1 - Math.tan(pitch) / Math.tan(THREE.MathUtils.degToRad(onboardVerticalFov(fovH, 16 / 9)) / 2)) / 2;
    const horizon = horizonAt(CALIBRATION_FOV_H);
    assert.ok(Math.abs(horizon - 0.383) < 0.003, `the horizon sits ${(horizon * 100).toFixed(1)}% down a 16:9 frame at ${CALIBRATION_FOV_H}°`);
    // The styles' defaults: broadcast (75°) ~35.8%, pilot (90°) ~39.1%.
    for (const [style, fovH, expected] of [['broadcast', CHASE_TUNING.onboardFovH, 0.358], ['pilot', CHASE_TUNING.onboardFovPilot, 0.391]]) {
        const at = horizonAt(fovH);
        assert.ok(Math.abs(at - expected) < 0.003, `${style} (${fovH}°): the horizon sits ${(at * 100).toFixed(1)}% down a 16:9 frame`);
    }
    // The snap frame is levelled like a driving frame (rigBlend of the way
    // towards lookTarget), so it sits within ~0.1° of the bare chassis frame;
    // the exact composition is pinned right after.
    assert.ok(Math.abs(view.dot(nose) - Math.cos(pitch)) < 2e-3, 'the onboard camera looks out of the nose');
    assert.ok(Math.abs(view.dot(up) + Math.sin(pitch)) < 2e-3, 'pitched down, not up');
    const levelled = rig.body.getWorldQuaternion(new THREE.Quaternion()).multiply(YAW_PI)
        .slerp(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(camera.position, controller.lookTarget, UP)), ONBOARD_STYLES.broadcast.rigBlend)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -pitch));
    assert.ok(camera.quaternion.angleTo(levelled) < 1e-6,
        `snap: the chassis frame, levelled rigBlend towards lookTarget, then the pitch (${camera.quaternion.angleTo(levelled)})`);
    assert.ok(camera.quaternion.angleTo(levelled) + 1e-4 < camera.quaternion.angleTo(
        rig.body.getWorldQuaternion(new THREE.Quaternion()).multiply(YAW_PI).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -pitch))
    ), 'the levelling does something at the grid (the body rolls)');
}
assertChassisLocked(rig, overlay, 'after snap');
assert.ok(overlay.position.length() > 0.01, 'the lock is not identity: the eye is offset from the design eye');

controller.update(1 / 60, sim.state, sim, { ax: 0, ay: 0 });
assert.ok(camera.position.distanceTo(nominalEyeWorld(rig)) < 0.003, 'parked: the head rests at the nominal eye');
assertChassisLocked(rig, overlay, 'parked');
assert.equal(JSON.stringify(sim.state), originalState, 'presentation cannot alter physics');

// Hard cornering + braking + a wall hit: the head moves, the cockpit does not.
controller.kick(1, 1, 0);
for (let i = 0; i < 60; i++) {
    poseRig(rig, sim.state, sim.surface, i / 60);
    controller.update(1 / 60, sim.state, sim, { ax: -40, ay: 30 });
    assert.ok(camera.position.distanceTo(nominalEyeWorld(rig)) < 0.09, 'collision feedback remains inside the seat');
    assert.ok(camera.position.toArray().every(Number.isFinite));
    assertChassisLocked(rig, overlay, `frame ${i}`);
}
{
    // ay 30 = turning left: the head is thrown right, i.e. towards −X of the body.
    controller.update(1 / 60, sim.state, sim, { ax: -40, ay: 30 });
    const local = rig.body.worldToLocal(camera.position.clone());
    const nominal = rig.body.worldToLocal(nominalEyeWorld(rig));
    assert.ok(local.x < nominal.x - 0.005, 'lateral G leans the head outward');
    assert.ok(local.z > nominal.z + 0.005, 'braking nods the head forward');
}
assert.equal(JSON.stringify(sim.state), originalState, 'presentation cannot alter physics');

controller.setMode('chase');
controller.update(1 / 60, sim.state, sim);
assert.equal(camera.near, 0.5);
assert.equal(rig.helmet.visible, true);
assert.equal(overlay.visible, false);
assert.ok(overlay.position.lengthSq() === 0 && overlay.quaternion.equals(new THREE.Quaternion()), 'chase: the cockpit transform is identity');

// A model can finish loading after the player has chosen the cockpit.
rig.helmet = null;
controller.setMode('onboard');
controller.update(1 / 60, sim.state, sim);
{
    // The fallback is the P26 design eye, shared with cockpitFraming.js.
    const helmetAnchor = new THREE.Vector3(
        DESIGN_EYE_BODY.x - DESIGN_EYE_OFFSET.x,
        DESIGN_EYE_BODY.y - DESIGN_EYE_OFFSET.y,
        DESIGN_EYE_BODY.z - DESIGN_EYE_OFFSET.z
    );
    assertChassisLocked({ ...rig, helmet: { position: helmetAnchor } }, overlay, 'no helmet yet');
}
rig.helmet = new THREE.Group();
rig.helmet.position.copy(HELMET_ANCHOR);
rig.body.add(rig.helmet);
controller.update(1 / 60, sim.state, sim);
assert.equal(rig.helmet.visible, false);

const director = createTvDirector(camera, sim.track, circuit, { chaseCamera: controller, halo: overlay });
const frames = new Float32Array([
    sim.state.x, sim.state.z, sim.state.heading,
    sim.state.x + 0.1, sim.state.z, sim.state.heading,
]);
assert.equal(director.start(frames), true);
assert.equal(rig.helmet.visible, true, 'TV replay restores the driver helmet');
assert.equal(camera.near, 0.5);
director.setCamera('onboard');
assert.equal(rig.helmet.visible, false);
assert.ok(camera.near <= 0.05);
director.update(1 / 60);
assert.ok(Number.isFinite(wheel.rotation.z) && Math.abs(wheel.rotation.z) <= CHASE_TUNING.wheelLock, 'replay onboard drives the wheel without steerAngle');
assertChassisLocked(rig, overlay, 'replay onboard');
director.setCamera('tv');
assert.equal(rig.helmet.visible, true);
assert.equal(camera.near, 0.5);
director.dispose();

controller.setMode('onboard');
controller.update(1 / 60, sim.state, sim);
controller.dispose();
assert.equal(rig.helmet.visible, true);
assert.equal(camera.near, 0.5);
assert.ok(overlay.position.lengthSq() === 0 && overlay.quaternion.equals(new THREE.Quaternion()), 'dispose releases the cockpit lock');

// No rig: the fallback eye moves with the heading, the cockpit stays camera-fixed.
{
    const bare = createChaseCamera(new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200), sim.track, { halo: new THREE.Group() });
    bare.setMode('onboard');
    bare.snap(sim.state, sim.surface);
    bare.update(1 / 60, sim.state, sim, { ax: 0, ay: 0 });
    bare.dispose();
}

// ── Halo column passthrough (K5) ──────────────────────────────────────────
{
    const calls = [];
    const viewRig = { ...makeRig(), glbBody: null, setOnboardView: (onboard, mode) => calls.push([onboard, mode]) };
    const viewCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const view = createChaseCamera(viewCamera, sim.track, { circuit, rig: viewRig, halo: new THREE.Group() });
    poseRig(viewRig, sim.state, sim.surface);
    view.update(1 / 60, sim.state, sim);
    assert.deepEqual(calls, [[false, 'shown']], 'the rig learns the view once');
    view.update(1 / 60, sim.state, sim);
    assert.equal(calls.length, 1, 'no per-frame calls while nothing changes');
    view.setMode('onboard');
    assert.deepEqual(calls.at(-1), [true, 'shown']);
    view.setHaloColumn('ghost');
    assert.deepEqual(calls.at(-1), [true, 'ghost']);
    view.setHaloColumn('invisible');
    assert.equal(calls.length, 3, 'unknown modes are ignored');
    viewRig.glbBody = new THREE.Mesh();
    view.update(1 / 60, sim.state, sim);
    assert.deepEqual(calls.at(-1), [true, 'ghost'], 'a model that loads later gets the current view');
    assert.equal(calls.length, 4);
    view.setHaloColumn('hidden');
    view.setMode('chase');
    assert.deepEqual(calls.at(-1), [false, 'hidden'], 'chase restores the body; the mode is remembered');
    view.setMode('onboard');
    assert.deepEqual(calls.at(-1), [true, 'hidden']);
    view.dispose();
    assert.deepEqual(calls.at(-1), [false, 'hidden'], 'dispose restores the chase body');
}

// ── Onboard FOV: constant, settable, vertically capped ────────────────────
{
    const fovSim = createSimFromData(data);
    const fovRig = makeRig();
    const fovCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const notified = [];
    const fov = createChaseCamera(fovCamera, fovSim.track, { circuit, rig: fovRig, halo: new THREE.Group(), onFovChange: v => notified.push(v) });
    const horPlus = (h, aspect) => Math.min(
        CHASE_TUNING.onboardFovVMax,
        THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(h) / 2) / aspect))
    );
    fov.setMode('onboard');
    fov.snap(fovSim.state, fovSim.surface);
    const expected = horPlus(CHASE_TUNING.onboardFovH, 16 / 9);
    assert.ok(Math.abs(fovCamera.fov - expected) < 0.06, `default onboard FOV is ${CHASE_TUNING.onboardFovH}° horizontal`);
    assert.equal(fov.getOnboardFov(), CHASE_TUNING.onboardFovH, 'the getter reports the default');
    const render = { ...fovSim.state, vForward: 85 };
    for (let i = 0; i < 90; i++) {
        poseRig(fovRig, render, fovSim.surface);
        fov.update(1 / 60, render, fovSim, { ax: i < 45 ? 8 : -50, ay: 0 });
        assert.ok(Math.abs(fovCamera.fov - expected) < 0.06, 'no speed zoom and no braking squeeze onboard');
    }
    fov.setOnboardFov(88);
    assert.ok(Math.abs(fovCamera.fov - horPlus(88, 16 / 9)) < 0.06, 'the FOV setting applies at once');
    fov.setOnboardFov(400);
    assert.ok(Math.abs(fovCamera.fov - horPlus(105, 16 / 9)) < 0.06, 'and is clamped to 105°');
    // The vertical cap never bites at 16:9: every step of the 70..105 slider changes the view.
    assert.ok(horPlus(105, 16 / 9) < CHASE_TUNING.onboardFovVMax, 'the whole slider range is Hor+ at 16:9');
    fov.setOnboardFov(104);
    const at104 = fovCamera.fov;
    fov.setOnboardFov(105);
    assert.ok(fovCamera.fov - at104 > 0.5, 'the top slider step is not dead at 16:9');
    // null (the HUD's 'Стандартно') or garbage restores the default, so a
    // reset slider follows later retunes of CHASE_TUNING.onboardFovH.
    fov.setOnboardFov(null);
    assert.ok(Math.abs(fovCamera.fov - expected) < 0.06, 'null restores the default FOV');
    assert.equal(fov.getOnboardFov(), CHASE_TUNING.onboardFovH);
    fov.setOnboardFov(105);
    fov.setOnboardFov(NaN);
    assert.ok(Math.abs(fovCamera.fov - expected) < 0.06, 'garbage restores the default too');
    fov.setOnboardFov(105);
    fovCamera.aspect = 4 / 3;
    fov.setOnboardFov(CHASE_TUNING.onboardFovH);
    fov.update(1 / 60, render, fovSim, { ax: 0, ay: 0 });
    assert.ok(Math.abs(fovCamera.fov - horPlus(CHASE_TUNING.onboardFovH, 4 / 3)) < 0.06, '4:3 tablets are Hor+ at the default FOV');
    fov.setOnboardFov(100);
    fov.update(1 / 60, render, fovSim, { ax: 0, ay: 0 });
    assert.ok(Math.abs(fovCamera.fov - CHASE_TUNING.onboardFovVMax) < 0.06, '4:3 tablets hit the vertical cap near the top of the slider');
    fovCamera.aspect = 0.6;
    fov.update(1 / 60, render, fovSim, { ax: 0, ay: 0 });
    assert.ok(Math.abs(fovCamera.fov - CHASE_TUNING.onboardFovVMax) < 0.06, 'a narrow window gets no fisheye');
    fov.setOnboardFov(105);
    fovCamera.aspect = 21 / 9;
    fov.update(1 / 60, render, fovSim, { ax: 0, ay: 0 });
    assert.ok(Math.abs(fovCamera.fov - horPlus(105, 21 / 9)) < 0.06, 'wide phones stay Hor+');
    assert.ok(notified.length > 0, 'shadow frusta hear about FOV changes');
    fov.setMode('chase');
    fov.update(1 / 60, render, fovSim, { ax: 0, ay: 0 });
    assert.ok(fovCamera.fov < 60, 'chase keeps its own FOV');
    fov.dispose();
}

// ── snap() applies the mode's settled FOV over a TV director's zoom ──────
// Car wave 4 review: the attract demo's director writes camera.fov itself
// (down to 12°), stopAttract → #placeCameraBehindCar keeps the chase mode
// (setMode is then no change), and the grid renders without update(): the
// first race's grid was a 12° close-up that popped to the chase FOV at
// lights out. A restart (no attract) framed it at the chase FOV.
{
    const tvSim = createSimFromData(data);
    const tvRig = makeRig();
    const phoneAspect = 844 / 390;
    const tvCamera = new THREE.PerspectiveCamera(60, phoneAspect, 0.5, 2200);
    const tvHalo = new THREE.Group();
    const chase = createChaseCamera(tvCamera, tvSim.track, { circuit, rig: tvRig, halo: tvHalo });
    const chaseVertical = (fovH, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / aspect));
    poseRig(tvRig, tvSim.state, tvSim.surface);
    chase.snap(tvSim.state, tvSim.surface);
    const gridFov = chaseVertical(CHASE_TUNING.fovHIdle, phoneAspect);
    assert.ok(Math.abs(tvCamera.fov - gridFov) < 0.06, `a parked car snaps to the idle chase FOV (${tvCamera.fov.toFixed(2)}° vs ${gridFov.toFixed(2)}°)`);

    const director = createTvDirector(tvCamera, tvSim.track, circuit, { chaseCamera: chase, halo: tvHalo });
    const attractFrames = new Float32Array(6 * 3);
    for (let i = 0; i < 6; i++) {
        attractFrames.set([tvSim.state.x + i * 0.5, tvSim.state.z, tvSim.state.heading], i * 3);
    }
    assert.equal(director.start(attractFrames), true);
    director.setCamera('tv');
    // The director's longest lens, as the attract demo leaves it.
    tvCamera.fov = 12;
    tvCamera.updateProjectionMatrix();
    director.stop();
    chase.setMode('chase');
    chase.snap(tvSim.state, tvSim.surface);
    assert.ok(Math.abs(tvCamera.fov - gridFov) < 0.06, `after the attract demo the grid is framed at the chase FOV, not the director's 12° (${tvCamera.fov.toFixed(2)}°)`);
    const expectedY = 1 / Math.tan(THREE.MathUtils.degToRad(gridFov) / 2);
    assert.ok(Math.abs(tvCamera.projectionMatrix.elements[5] - expectedY) < 1e-3, 'and the projection matrix follows');

    // At speed (a teleport, a replay cut) the settled speed FOV, where update() converges without braking.
    const flying = { ...tvSim.state, vForward: CAR.maxSpeed };
    tvCamera.fov = 20;
    tvCamera.updateProjectionMatrix();
    chase.snap(flying, tvSim.surface);
    const fastFov = chaseVertical(CHASE_TUNING.fovHFast, phoneAspect);
    assert.ok(Math.abs(tvCamera.fov - fastFov) < 0.06, `at top speed the snap takes the fast chase FOV (${tvCamera.fov.toFixed(2)}° vs ${fastFov.toFixed(2)}°)`);
    for (let i = 0; i < 120; i++) {
        poseRig(tvRig, flying, tvSim.surface, i / 60);
        chase.update(1 / 60, flying, tvSim, { ax: 0, ay: 0 });
    }
    assert.ok(Math.abs(tvCamera.fov - fastFov) < 0.06, 'update() holds it: no FOV step after the snap');

    // Onboard: the cockpit's FOV, whatever the director left.
    chase.setMode('onboard');
    tvCamera.fov = 12;
    tvCamera.updateProjectionMatrix();
    chase.snap(tvSim.state, tvSim.surface);
    const onboardFov = onboardVerticalFov(CHASE_TUNING.onboardFovH, phoneAspect);
    assert.ok(Math.abs(tvCamera.fov - onboardFov) < 0.06, `onboard the snap restores the cockpit FOV (${tvCamera.fov.toFixed(2)}° vs ${onboardFov.toFixed(2)}°)`);

    // A phone in portrait: the КАРАЙ tap snaps the camera on the portrait canvas,
    // then the stage rotates to landscape and Game.resize runs, all before any
    // update(). refreshFov puts the landscape angle on the grid (it kept the
    // portrait angle: 128.9°, since W4.13 the 65° portrait cap).
    chase.setMode('chase');
    tvCamera.aspect = 390 / 844;
    tvCamera.updateProjectionMatrix();
    chase.snap(tvSim.state, tvSim.surface);
    assert.equal(tvCamera.fov, PORTRAIT_FOV_V_MAX, `portrait: the chase capped at ${PORTRAIT_FOV_V_MAX}° vertical (W4.13; was 128.9°), not ${tvCamera.fov.toFixed(1)}°`);
    assert.ok(Math.abs(tvCamera.fov - gridFov) > 5, `portrait: an angle the landscape grid must not keep (${tvCamera.fov.toFixed(1)}° vs ${gridFov.toFixed(1)}°)`);
    tvCamera.aspect = phoneAspect;
    tvCamera.updateProjectionMatrix();
    chase.refreshFov();
    assert.ok(Math.abs(tvCamera.fov - gridFov) < 0.06, `after the rotation refreshFov gives the landscape grid its chase FOV (${tvCamera.fov.toFixed(2)}°)`);
    const resize = readFileSync('resources/js/game/Game.js', 'utf8').match(/\n {4}resize\(\) \{([\s\S]*?)\n {4}\}\n/)?.[1] ?? '';
    assert.match(resize, /this\.camera\.updateProjectionMatrix\(\);[\s\S]*?if \(!this\.replay\) \{\s*this\.chaseCamera\?\.refreshFov\(\);\s*\}/, 'Game.resize re-applies the chase / onboard FOV (never over a TV director)');
    director.dispose();
    chase.dispose();
}

// ── Onboard Hor+ (the cockpit's 'full' framing) ───────────────────────────
{
    const wideSim = createSimFromData(data);
    const wideRig = makeRig();
    const wideCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const notified = [];
    const wide = createChaseCamera(wideCamera, wideSim.track, { circuit, rig: wideRig, halo: new THREE.Group(), onFovChange: v => notified.push(v) });
    const render = { ...wideSim.state, vForward: 60 };
    const settle = aspect => {
        wideCamera.aspect = aspect;
        poseRig(wideRig, render, wideSim.surface);
        wide.update(1 / 60, render, wideSim, { ax: 0, ay: 0 });
        return wideCamera.fov;
    };
    const deg = THREE.MathUtils.degToRad;
    const horizontal = (fovV, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(deg(fovV) / 2) * aspect));
    // Spec §7, written out on its own: tanV = max(tanV, min(tanH / (16/9), tan(50°) / aspect)) past 16:9, then the cap.
    const expected = (h, aspect, on) => {
        const tanH = Math.tan(deg(h) / 2);
        let tanV = tanH / aspect;
        if (on && aspect > 16 / 9) tanV = Math.max(tanV, Math.min(tanH / (16 / 9), Math.tan(deg(50)) / aspect));
        return Math.min(CHASE_TUNING.onboardFovVMax, THREE.MathUtils.radToDeg(2 * Math.atan(tanV)));
    };
    assert.equal(CHASE_TUNING.onboardHorPlusMaxFovH, 100);
    for (const aspect of [0.56, 4 / 3, 16 / 10, 16 / 9, 1920 / 970, 1536 / 730, 21 / 9, 2.6]) {
        for (const h of [70, 75, 80, 86, 90, 96, 105]) {
            for (const on of [false, true]) {
                const got = onboardVerticalFov(h, aspect, on);
                assert.ok(Math.abs(got - expected(h, aspect, on)) < 1e-9, `onboardVerticalFov(${h}, ${aspect.toFixed(2)}, ${on})`);
                assert.ok(got >= onboardVerticalFov(h, aspect, false) - 1e-12, 'Hor+ never sees less than the plain view');
                if (aspect <= 16 / 9) assert.equal(got, onboardVerticalFov(h, aspect, false), 'Hor+ changes nothing up to 16:9');
            }
        }
    }

    wide.setMode('onboard');
    wide.snap(wideSim.state, wideSim.surface);
    const laptop = 1536 / 730;
    const plain = settle(laptop);
    assert.ok(Math.abs(plain - expected(CHASE_TUNING.onboardFovH, laptop, false)) < 0.06, 'Hor+ is off until the cockpit asks for it');
    wide.setOnboardHorPlus(true);
    const sixteenNine = onboardVerticalFov(CHASE_TUNING.onboardFovH, 16 / 9);
    // What Hor+ opens a wider screen to: the 16:9 vertical, capped at onboardHorPlusMaxFovH.
    const horPlusAcross = (h, aspect) => Math.min(CHASE_TUNING.onboardHorPlusMaxFovH, horizontal(onboardVerticalFov(h, 16 / 9), aspect));
    assert.ok(Math.abs(horPlusAcross(CALIBRATION_FOV_H, laptop) - 95.6) < 0.1, `at ${CALIBRATION_FOV_H}° a 2.1:1 laptop sees 95.6° across`);
    assert.ok(Math.abs(wideCamera.fov - sixteenNine) < 0.06, 'switching on applies at once: a 2.1:1 laptop keeps the 16:9 vertical');
    assert.ok(Math.abs(horizontal(wideCamera.fov, laptop) - horPlusAcross(CHASE_TUNING.onboardFovH, laptop)) < 0.1,
        `and sees ${horizontal(wideCamera.fov, laptop).toFixed(1)}° across`);
    assert.ok(Math.abs(settle(laptop) - sixteenNine) < 0.06, 'and keeps it frame after frame');
    assert.ok(Math.abs(horizontal(settle(21 / 9), 21 / 9) - horPlusAcross(CHASE_TUNING.onboardFovH, 21 / 9)) < 0.1,
        `21:9 opens to ${horizontal(wideCamera.fov, 21 / 9).toFixed(1)}°, never wider than ${CHASE_TUNING.onboardHorPlusMaxFovH}°`);
    assert.ok(Math.abs(horPlusAcross(CALIBRATION_FOV_H, 21 / 9) - CHASE_TUNING.onboardHorPlusMaxFovH) < 1e-9, `at ${CALIBRATION_FOV_H}° 21:9 hits the ${CHASE_TUNING.onboardHorPlusMaxFovH}° cap`);
    assert.ok(Math.abs(settle(16 / 9) - sixteenNine) < 0.06 && Math.abs(settle(4 / 3) - expected(CHASE_TUNING.onboardFovH, 4 / 3, false)) < 0.06,
        '16:9 and narrower frame exactly as without it');
    wide.setOnboardFov(105);
    assert.ok(Math.abs(settle(laptop) - expected(105, laptop, false)) < 0.06, 'the widest slider step still widens a laptop');
    wide.setOnboardFov(null);
    settle(laptop);
    wide.setOnboardHorPlus(false);
    assert.ok(Math.abs(wideCamera.fov - plain) < 0.06, "'close' switches it off at once");
    assert.ok(notified.length >= 3, 'shadow frusta hear about every Hor+ switch');

    // Back in the chase view the setting is remembered but unused.
    wide.setOnboardHorPlus(true);
    wide.setMode('chase');
    wide.setMode('onboard');
    assert.ok(Math.abs(wideCamera.fov - sixteenNine) < 0.06, 'back onboard the setting still holds');
    wide.dispose();

    // The chase camera ignores it: two twins, one with Hor+ on, frame for frame.
    const twins = [false, true].map(on => {
        const twinSim = createSimFromData(data);
        const twinRig = makeRig();
        const twinCamera = new THREE.PerspectiveCamera(62, 21 / 9, 0.5, 2200);
        const twin = createChaseCamera(twinCamera, twinSim.track, { circuit, rig: twinRig, halo: new THREE.Group() });
        twin.setOnboardHorPlus(on);
        twin.snap(twinSim.state, twinSim.surface);
        return { twinSim, twinRig, twinCamera, twin };
    });
    for (let i = 0; i < 60; i++) {
        const fovs = twins.map(({ twinSim, twinRig, twinCamera, twin }) => {
            const state = { ...twinSim.state, vForward: 20 + i };
            poseRig(twinRig, state, twinSim.surface);
            twin.update(1 / 60, state, twinSim, { ax: i < 30 ? 6 : -30, ay: 0 });
            return twinCamera.fov;
        });
        assert.equal(fovs[1], fovs[0], `chase frame ${i} is untouched by Hor+`);
    }
    twins.forEach(({ twin }) => twin.dispose());
}

// ── Steering wheel from the front-wheel angle ─────────────────────────────
{
    const probe = createSimFromData(data);
    probe.state.vForward = 55;
    probe.state.steer = 1;
    probe.tick({ steer: 1, throttle: 1, brake: 0 });
    assert.ok(Number.isFinite(probe.state.out.steerAngle));
    const steerCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const steerRig = makeRig();
    const steerWheel = new THREE.Group();
    const steering = createChaseCamera(steerCamera, probe.track, { circuit, rig: steerRig, halo: new THREE.Group(), steeringWheel: steerWheel });
    steering.setMode('onboard');
    steering.snap(probe.state, probe.surface);
    const render = { ...probe.state };
    for (let i = 0; i < 60; i++) {
        poseRig(steerRig, render, probe.surface);
        steering.update(1 / 60, render, probe, probe.state.out);
    }
    const atSpeed = steerWheel.rotation.z;
    assert.ok(Math.abs(atSpeed) < 0.8 && Math.abs(atSpeed) > 0.3, `full input at 55 m/s turns the wheel ~36°, not full lock (${atSpeed.toFixed(3)})`);
    assert.ok(Math.abs(atSpeed - probe.state.out.steerAngle * CHASE_TUNING.wheelRatio) < 0.03, 'wheel = ratio × front-wheel angle');

    // Replay out has no steerAngle: its steer is already the kinematic angle / maxSteerAngle.
    const replay = { ...render, steer: 0.2 };
    for (let i = 0; i < 60; i++) steering.update(1 / 60, replay, probe, { ax: 0, ay: 0 });
    const expected = 0.2 * CAR.maxSteerAngle * CHASE_TUNING.wheelRatio;
    assert.ok(Math.abs(steerWheel.rotation.z - expected) < 0.03, 'replay steer is not attenuated twice');

    const parked = { ...render, vForward: 0, steer: 1 };
    for (let i = 0; i < 60; i++) steering.update(1 / 60, parked, probe, { ax: 0, ay: 0 });
    assert.ok(Math.abs(steerWheel.rotation.z - CHASE_TUNING.wheelLock) < 0.03, 'full lock is clamped');

    // The wheel eases in: one frame after a snap to straight, full input is not full lock.
    steering.snap({ ...parked, steer: 0, out: undefined }, probe.surface);
    assert.equal(steerWheel.rotation.z, 0, 'snap resets the wheel to the current input');
    steering.update(1 / 60, parked, probe, { ax: 0, ay: 0 });
    assert.ok(steerWheel.rotation.z > 0.2 && steerWheel.rotation.z < CHASE_TUNING.wheelLock * 0.5, 'no snap to lock');
    steering.dispose();
}

// ── Look to the apex: sign pinned on real Monza corners ───────────────────
{
    const track = sim.track;
    const findCorner = sign => {
        let best = -1;
        let bestScore = 0;
        for (let i = 0; i < track.count; i++) {
            let ahead = 0;
            for (let n = 3; n <= 9; n++) ahead += track.raceCurv[(i + n) % track.count];
            const score = (sign * ahead) / 7 - Math.abs(track.raceCurv[i]) * 2;
            if (score > bestScore) {
                bestScore = score;
                best = i;
            }
        }
        assert.ok(best >= 0 && bestScore > 0.005, 'Monza has a clear corner of each hand');
        return best;
    };
    /** Rightward component of the view (along the track normal) per frame: [snap, update 1, … update 180]. */
    const lookAt = (index, extra = {}) => {
        const lookCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const lookRig = makeRig();
        const looking = createChaseCamera(lookCamera, track, { circuit, rig: lookRig, halo: new THREE.Group() });
        const render = {
            x: track.xs[index],
            z: track.zs[index],
            heading: Math.atan2(track.tx[index], track.tz[index]),
            vForward: 25,
            vLateral: 0,
            yawRate: 0,
            steer: 0,
            ...extra,
        };
        const state = { surface: { height: track.ys[index], gradient: 0, bank: 0 }, trackIndexHint: index, onKerb: false, offSurface: null };
        lookRig.root.position.set(render.x, track.ys[index], render.z);
        lookRig.root.rotation.y = render.heading;
        const rightward = () => {
            const direction = lookCamera.getWorldDirection(new THREE.Vector3());
            return direction.x * track.nx[index] + direction.z * track.nz[index];
        };
        // As Game.setCameraMode and the TV director do: the mode, then a snap.
        looking.setMode('onboard');
        looking.snap(render, state.surface);
        const history = [rightward()];
        for (let i = 0; i < 180; i++) {
            looking.update(1 / 60, render, state, { ax: 0, ay: 0 });
            history.push(rightward());
        }
        looking.dispose();
        return history;
    };
    const rightHistory = lookAt(findCorner(1));
    const leftHistory = lookAt(findCorner(-1));
    const right = rightHistory.at(-1);
    const left = leftHistory.at(-1);
    assert.ok(right > 0.05, `approaching a right-hander the head turns right (${right.toFixed(3)})`);
    assert.ok(left < -0.05, `approaching a left-hander the head turns left (${left.toFixed(3)})`);
    assert.ok(Math.abs(right) < Math.sin(CHASE_TUNING.onboardMaxYaw) + 0.01 && Math.abs(left) < Math.sin(CHASE_TUNING.onboardMaxYaw) + 0.01, 'head yaw stays within its own limit');
    // A C press or replay cut in a corner starts on the apex, it does not swing there.
    for (const history of [rightHistory, leftHistory]) {
        const settled = history.at(-1);
        assert.ok(Math.abs(history[0] - settled) < 0.01, `snap starts the head on its apex yaw (${history[0].toFixed(3)} vs ${settled.toFixed(3)})`);
        assert.ok(Math.abs(history[1] - settled) < 0.01, `and the first update keeps it there (${history[1].toFixed(3)} vs ${settled.toFixed(3)})`);
    }

    // After a spin the corners ahead in track order are behind the car: no look towards them.
    const rightCorner = findCorner(1);
    const backwards = lookAt(rightCorner, { heading: Math.atan2(-track.tx[rightCorner], -track.tz[rightCorner]) }).at(-1);
    assert.ok(Math.abs(backwards) < 0.01, `facing against the track the head does not anticipate (${backwards.toFixed(3)})`);
    const reversing = lookAt(rightCorner, { vForward: -10 }).at(-1);
    assert.ok(Math.abs(reversing) < 0.01, `nor while reversing (${reversing.toFixed(3)})`);

    // In a slide the head follows the velocity: +vLateral is towards the car's left.
    let straight = 0;
    let straightest = Infinity;
    for (let i = 0; i < track.count; i++) {
        let bend = 0;
        for (let n = -5; n <= 30; n++) bend += Math.abs(track.raceCurv[(i + n + track.count) % track.count]);
        if (bend < straightest) {
            straightest = bend;
            straight = i;
        }
    }
    const sliding = lookAt(straight, { vForward: 30, vLateral: 6 }).at(-1);
    assert.ok(sliding < -0.02, `a slide to the left turns the view to the left, along the velocity (${sliding.toFixed(3)})`);
}

// ── 30 Hz and 60 Hz show the same head motion ─────────────────────────────
function onboardDrive(frameDt) {
    const driveSim = createSimFromData(data);
    const driveRig = makeRig();
    const driveCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const drive = createChaseCamera(driveCamera, driveSim.track, { circuit, rig: driveRig, halo: new THREE.Group(), steeringWheel: new THREE.Group() });
    drive.setMode('onboard');
    drive.snap(driveSim.state, driveSim.surface);
    const input = { steer: 0, throttle: 1, brake: 0 };
    const square = { x: 0, y: 0, z: 0, pitch: 0, roll: 0 };
    let frames = 0;
    let accumulator = 0;
    for (let time = frameDt; time < 8; time += frameDt) {
        accumulator += frameDt;
        while (accumulator >= FIXED_DT - 1e-9) {
            driveSim.tick(input);
            accumulator -= FIXED_DT;
        }
        poseRig(driveRig, driveSim.state, driveSim.surface);
        drive.update(frameDt, driveSim.state, driveSim, driveSim.state.out);
        if (time < 2) continue;
        frames++;
        for (const key in square) square[key] += drive.head[key] ** 2;
    }
    // A restart snaps under load: the published G must not outlive it, as the
    // start procedure renders the cockpit's shoulder sway without update().
    assert.ok(drive.gLong > 1, 'full throttle publishes a longitudinal G');
    drive.snap(driveSim.state, driveSim.surface);
    assert.equal(drive.gLong, 0, 'snap clears the published gLong');
    assert.equal(drive.gLat, 0, 'snap clears the published gLat');
    drive.dispose();
    return Object.fromEntries(Object.entries(square).map(([key, value]) => [key, Math.sqrt(value / frames)]));
}
{
    const sixty = onboardDrive(1 / 60);
    const thirty = onboardDrive(1 / 30);
    for (const key of Object.keys(sixty)) {
        assert.ok(sixty[key] > 0, `${key} moves on the Monza straight`);
        const ratio = thirty[key] / sixty[key];
        assert.ok(Math.abs(ratio - 1) < 0.1, `${key} RMS at 30 Hz within 10% of 60 Hz (ratio ${ratio.toFixed(3)})`);
    }
}

// ── Camera-motion setting ─────────────────────────────────────────────────
{
    const stillSim = createSimFromData(data);
    const stillRig = makeRig();
    const stillCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const stillHalo = new THREE.Group();
    stillCamera.add(stillHalo);
    const still = createChaseCamera(stillCamera, stillSim.track, { circuit, rig: stillRig, halo: stillHalo });
    still.setMotionScale(0);
    still.setMode('onboard');
    still.snap(stillSim.state, stillSim.surface);
    still.kick(1, 0, 1);
    const render = { ...stillSim.state, vForward: 80, yawRate: 0.6, steer: 0.5 };
    for (let i = 0; i < 60; i++) {
        poseRig(stillRig, render, { height: stillSim.surface.height }, i / 60);
        still.update(1 / 60, render, { ...stillSim, onKerb: true, offSurface: 'gravel' }, { ax: -45, ay: 35 });
        assert.ok(stillCamera.position.distanceTo(nominalEyeWorld(stillRig)) < 1e-9, 'motion 0: the eye never leaves the nominal point');
        assertChassisLocked(stillRig, stillHalo, 'motion 0');
    }
    still.dispose();
}

// ── Chase camera: frame for frame as recorded ─────────────────────────────
// Recorded from camera.js with this exact scenario: [frame, position xyz,
// quaternion xyzw, fov, rumble, gLong, gLat, speedRatio]. First recorded
// before the onboard rework (2026-09-23); re-recorded for the W1.1 velocity
// feed-forward and the 97° fast FOV (2026-10-21; the position and look moved,
// rumble / G / speedRatio are the same numbers as before); re-recorded for
// W3's racing line (2026-11-13, LB-A25): camera.js is unchanged; the chase
// look leans to the apex by the line's mean raceCurv over the next 30 m, so
// the look turns by at most 0.0255° and every position, rumble, G and
// speedRatio stays the same.
const CHASE_BASELINE = {
    desktop: [
        [40, -588.114631, 10.4106219, 299.676429, -0.0586101338, -0.0517226521, -0.00304079309, 0.996935491, 57.021613, 0, 12.4528762, 0, 0.00548741152],
        [80, -587.17643, 10.4153983, 290.677811, -0.0587091672, -0.0517110039, -0.00304526323, 0.996930254, 57.2922113, 0, 12.3510388, 0, 0.0488024091],
        [120, -585.529787, 10.4378265, 274.885861, -0.0590181298, -0.0516922964, -0.00305819689, 0.996912942, 57.9278411, 0, 11.6543097, 0, 0.142916273],
        [160, -583.15916, 10.4823352, 252.569466, -0.0595474886, -0.0347012602, -0.00224630092, 0.997619603, 58.9088335, 0, 10.7851189, 5.72167577, 0.274047081],
        [200, -583.073254, 10.552536, 224.143831, -0.0605695702, 0.161093094, 0.00303014579, 0.98507419, 60.0242516, 0, 9.8023789, 22.0260195, 0.418924858],
        [240, -585.676426, 10.5720343, 198.05833, -0.0576720926, 0.232037425, 0.0128372556, 0.970910793, 57.8903324, 0, -4.59030938, 6.20449809, 0.0948144198],
        [280, -582.60931, 10.6281234, 174.831552, -0.0555158218, 0.337737118, 0.0193463562, 0.939402656, 57.3888341, 0, -4.51986571, 5.30594595, 0.0365403815],
        [320, -580.122264, 10.6763906, 157.426529, -0.053949605, 0.386724485, 0.0221409008, 0.920349604, 57.0628258, 0, -4.19330705, 4.69940815, 0.00708606219],
        [360, -582.362956, 10.4805079, 237.770352, -0.053180632, -0.0136707976, -0.00098510452, 0.998490841, 56.8478068, 0, -19.2770646, 2.09920071, 0],
        [400, -582.522247, 10.4703214, 242.019633, -0.0580922905, -0.043578951, -0.00274698306, 0.997355812, 56.797102, 0, -19.4724312, 2.05408387, 0],
        [440, -582.522007, 10.4697946, 242.051251, -0.0582794974, -0.0441475362, -0.00277069835, 0.997319818, 56.797102, 0, -19.4745932, 2.0535846, 0],
        [520, -581.577129, 10.5037278, 231.429581, -0.0589404558, -0.0441450034, -0.00269056441, 0.997281305, 58.0445538, 0, 7.80120351, 0.123019078, 0.169860896],
        [560, -579.464542, 10.5695287, 207.713412, -0.0590783534, -0.0441438645, -0.00262041111, 0.997273383, 59.1492713, 0, 10.5252751, 0.0013441199, 0.306050262],
    ],
    lowPower: [
        [40, -588.11464, 10.4105418, 299.676428, -0.0586101339, -0.051722652, -0.00304079158, 0.996935491, 57.021613, 0, 12.4528762, 0, 0.00548741152],
        [80, -587.176415, 10.4155057, 290.677813, -0.0587091673, -0.0517110038, -0.00304526068, 0.996930254, 57.2922113, 0, 12.3510388, 0, 0.0488024091],
        [120, -585.529812, 10.4377469, 274.885858, -0.059018077, -0.0516923566, -0.00305921417, 0.996912939, 57.9278411, 0, 11.6543097, 0, 0.142916273],
        [160, -583.159127, 10.4823681, 252.569468, -0.0595474956, -0.0347012482, -0.00224609983, 0.997619604, 58.9088335, 0, 10.7851189, 5.72167577, 0.274047081],
        [200, -583.073297, 10.5525236, 224.143845, -0.0605681569, 0.161093626, 0.00303878819, 0.985074164, 60.0242516, 0, 9.8023789, 22.0260195, 0.418924858],
        [240, -585.676392, 10.5720482, 198.058312, -0.057672101, 0.232037423, 0.0128372205, 0.970910793, 57.8903324, 0, -4.59030938, 6.20449809, 0.0948144198],
        [280, -582.609341, 10.6281084, 174.831577, -0.0555158443, 0.337737115, 0.0193462937, 0.939402658, 57.3888341, 0, -4.51986571, 5.30594595, 0.0365403815],
        [320, -580.122236, 10.6763771, 157.426501, -0.0539496049, 0.386724485, 0.0221409009, 0.920349604, 57.0628258, 0, -4.19330705, 4.69940815, 0.00708606219],
        [360, -582.362992, 10.4805896, 237.770351, -0.053180632, -0.0136707976, -0.00098510452, 0.998490841, 56.8478068, 0, -19.2770646, 2.09920071, 0],
        [400, -582.522215, 10.4702012, 242.019636, -0.0580922905, -0.043578951, -0.00274698306, 0.997355812, 56.797102, 0, -19.4724312, 2.05408387, 0],
        [440, -582.522034, 10.4698976, 242.051248, -0.0582794974, -0.0441475362, -0.00277069835, 0.997319818, 56.797102, 0, -19.4745932, 2.0535846, 0],
        [520, -581.577139, 10.5036659, 231.42958, -0.0589405185, -0.0441449196, -0.00268914756, 0.997281309, 58.0445538, 0, 7.80120351, 0.123019078, 0.169860896],
        [560, -579.464538, 10.5696278, 207.713412, -0.0590783247, -0.044143903, -0.00262106132, 0.997273381, 59.1492713, 0, 10.5252751, 0.0013441199, 0.306050262],
    ],
};

function chaseScenario(lowPower) {
    const chaseSim = createSimFromData(data);
    const chaseRig = makeRig();
    const chaseCamera = new THREE.PerspectiveCamera(62, 16 / 9, 0.5, 2200);
    const chase = createChaseCamera(chaseCamera, chaseSim.track, { circuit, rig: chaseRig, halo: new THREE.Group(), steeringWheel: new THREE.Group(), lowPower });
    chase.snap(chaseSim.state, chaseSim.surface);
    const input = { steer: 0, throttle: 1, brake: 0 };
    const render = {};
    const rows = [];
    let accumulator = 0;
    for (let frame = 1; frame <= 560; frame++) {
        const dt = 1 / 60 + (frame % 3) * 0.0021;
        input.steer = frame >= 150 && frame < 260 ? 0.5 : frame >= 260 && frame < 300 ? -0.4 : 0;
        input.brake = frame >= 320 && frame < 360 ? 1 : 0;
        input.throttle = input.brake > 0 ? 0 : 1;
        accumulator += dt;
        while (accumulator >= FIXED_DT) {
            chaseSim.tick(input);
            accumulator -= FIXED_DT;
        }
        if (frame === 200) chase.kick(0.7, 1, 0.3);
        if (frame === 420) chase.kickFrom(0.5, chaseSim.state.x + 2, chaseSim.state.z - 1);
        if (frame === 450) chase.setMode('onboard');
        if (frame === 500) chase.setMode('chase');
        Object.assign(render, chaseSim.state);
        chaseRig.root.position.set(render.x, chaseSim.surface.height, render.z);
        chaseRig.root.rotation.y = render.heading;
        chase.update(dt, render, chaseSim, chaseSim.state.out);
        if (frame % 40 === 0 && chase.mode === 'chase') {
            rows.push([frame, ...chaseCamera.position.toArray(), ...chaseCamera.quaternion.toArray(), chaseCamera.fov, chase.rumble, chase.gLong, chase.gLat, chase.speedRatio]);
        }
    }
    chase.dispose();
    return rows;
}
for (const [profile, lowPower] of [['desktop', false], ['lowPower', true]]) {
    const rows = chaseScenario(lowPower);
    const baseline = CHASE_BASELINE[profile];
    assert.equal(rows.length, baseline.length);
    rows.forEach((row, r) => row.forEach((value, c) => {
        const expected = baseline[r][c];
        assert.ok(Math.abs(value - expected) <= 2e-6 * Math.max(1, Math.abs(expected)),
            `${profile} chase frame ${row[0]} column ${c}: ${value} vs recorded ${expected}`);
    }));
}

// ── Chase holds its designed distance at speed (W1.1) ─────────────────────
// A first-order follow with no velocity term trailed v/followDamping behind
// its target: 21 m back at 299 km/h instead of 8.95, the car a speck on every
// straight, breathing 2.5× between corners and straights. With the
// feed-forward the camera settles (1 − followLead)·v/followDamping behind the
// designed distance and the look point as far short of lookAhead, exactly at
// 30, 60 and 144 Hz, through dt jitter and a 100 ms hitch; a cut opens there;
// braking closes in and accelerating falls back without overshoot.
{
    const straightSim = createSimFromData(data);
    const start = { ...straightSim.state };
    const forwardX = Math.sin(start.heading);
    const forwardZ = Math.cos(start.heading);
    const T = CHASE_TUNING;
    const settledBehind = v => T.distance + T.distanceSpeed * THREE.MathUtils.smootherstep(Math.abs(v) / CAR.maxSpeed, 0, 1)
        + (v * (1 - T.followLead)) / T.followDamping;
    const settledAhead = v => T.lookAhead - (v * (1 - T.followLead)) / T.lookDamping;
    /** Down Monza's main straight at speed(t) from a snap: the camera's distance behind the car and the look point's ahead of it, per frame. */
    const drive = ({ speed, hz, seconds = 2, jitter = 0, hitchFrame = -1 }) => {
        const driveCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const chase = createChaseCamera(driveCamera, straightSim.track, { circuit, rig: makeRig(), halo: new THREE.Group() });
        const render = { ...start, vForward: speed(0), vLateral: 0, yawRate: 0 };
        chase.snap(render, straightSim.surface);
        const rows = [];
        let t = 0;
        let along = 0;
        for (let frame = 1; t < seconds; frame++) {
            // 0.1 s is Game's MAX_FRAME_TIME.
            const dt = frame === hitchFrame ? 0.1 : (1 / hz) * (1 + jitter * Math.sin(frame * 2.3));
            const before = speed(t);
            t += dt;
            const now = speed(t);
            along += 0.5 * (before + now) * dt;
            render.vForward = now;
            render.x = start.x + forwardX * along;
            render.z = start.z + forwardZ * along;
            chase.update(dt, render, straightSim, { ax: (now - before) / dt, ay: 0 });
            rows.push({
                v: now,
                behind: -((driveCamera.position.x - render.x) * forwardX + (driveCamera.position.z - render.z) * forwardZ),
                ahead: (chase.lookTarget.x - render.x) * forwardX + (chase.lookTarget.z - render.z) * forwardZ,
            });
        }
        chase.dispose();
        return rows;
    };
    const worst = (rows, measure) => rows.reduce((max, row) => Math.max(max, measure(row)), 0);

    assert.ok(T.followLead >= 0.6 && T.followLead <= 0.7, `followLead ${T.followLead}: the roadmap's 0.6–0.7 (3–4 m of lag left at speed)`);
    assert.ok(settledBehind(83) <= T.distance + 4.2, `at 299 km/h the camera sits ${settledBehind(83).toFixed(2)} m back (the lagging follow: 21 m)`);
    assert.ok(T.fovHFast >= 96 && T.fovHFast <= 98, `speed is sold by the FOV (${T.fovHFast}° at top speed)`);
    const steady = [];
    for (const v of [0, 20, 55, 83, CAR.maxSpeed, -8]) {
        for (const hz of [30, 60, 144]) {
            for (const jitter of [0, 0.25]) {
                const rows = drive({ speed: () => v, hz, jitter });
                const off = worst(rows, row => Math.abs(row.behind - settledBehind(v)));
                const lookOff = worst(rows, row => Math.abs(row.ahead - settledAhead(v)));
                assert.ok(off < 1e-3 && lookOff < 1e-3,
                    `${v} m/s at ${hz} Hz${jitter ? ' with dt jitter' : ''}: every frame from the cut on holds ${settledBehind(v).toFixed(3)} m behind / ${settledAhead(v).toFixed(3)} m ahead (off by ${off.toFixed(4)} / ${lookOff.toFixed(4)} m)`);
            }
        }
        steady.push(`${v} m/s ${settledBehind(v).toFixed(2)} m`);
    }
    // Reversing: the car backs towards the camera, which closes in a little (not more than the designed distance's tenth).
    assert.ok(settledBehind(-8) < T.distance && settledBehind(-8) > T.distance * 0.9, 'reversing, the camera trails on the right side');

    const hitch = drive({ speed: () => 83, hz: 60, hitchFrame: 40 });
    assert.ok(worst(hitch, row => Math.abs(row.behind - settledBehind(83))) < 1e-3, 'a 100 ms hitch at 299 km/h moves the camera nowhere relative to the car');
    {
        // A 0 s frame (two rAF callbacks on one timestamp) moves nothing and makes no NaN.
        const zeroCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const chase = createChaseCamera(zeroCamera, straightSim.track, { circuit, rig: makeRig(), halo: new THREE.Group() });
        const render = { ...start, vForward: 83, vLateral: 0, yawRate: 0 };
        chase.snap(render, straightSim.surface);
        chase.update(1 / 60, render, straightSim, { ax: 0, ay: 0 });
        const before = zeroCamera.position.clone();
        const look = chase.lookTarget.clone();
        chase.update(0, render, straightSim, { ax: 0, ay: 0 });
        assert.ok(zeroCamera.position.distanceTo(before) < 1e-6 && chase.lookTarget.distanceTo(look) < 1e-6, 'a 0 s frame moves nothing (and makes no NaN)');
        chase.dispose();
    }

    const braking = drive({ speed: t => Math.max(23, 83 - 30 * t), hz: 60, seconds: 3 });
    let stepBack = 0;
    for (let i = 1; i < braking.length; i++) stepBack = Math.max(stepBack, braking[i].behind - braking[i - 1].behind);
    assert.ok(stepBack < 2e-3, `braking at 3 g the camera closes in without pumping (largest step back ${(stepBack * 1000).toFixed(2)} mm)`);
    assert.ok(Math.min(...braking.map(row => row.behind)) >= T.distance - T.distanceBrake - 1e-3, 'and never closer than the designed braking squeeze');
    assert.ok(Math.abs(braking.at(-1).behind - settledBehind(23)) < 0.01, 'and settles where 83 km/h settles');

    const accelerating = drive({ speed: t => Math.min(83, 30 + 10 * t), hz: 60, seconds: 7 });
    let stepIn = 0;
    for (let i = 1; i < accelerating.length; i++) stepIn = Math.max(stepIn, accelerating[i - 1].behind - accelerating[i].behind);
    assert.ok(stepIn < 2e-3, `accelerating, the camera falls back steadily (largest step in ${(stepIn * 1000).toFixed(2)} mm)`);
    assert.ok(worst(accelerating, row => row.behind - settledBehind(row.v)) < 1e-3, 'without overshooting the settled distance');
    console.log(`  chase settles (any Hz, dt jitter, a hitch): ${steady.join(', ')}`);
}

// ── The speed FOV: camera-motion setting and the vertical cap (W1.1) ─────
// The speed zoom grew from 88→90° to 88→97° with the feed-forward. The part
// past the old 90° follows the camera-motion setting (prefers-reduced-motion
// keeps a quarter of it), and the zoom stops at the onboard vertical cap, so
// a 4:3 tablet sees no 80.6° vertical; a window too narrow for the idle FOV
// under the cap keeps its idle framing. 16:10 to 21:9 are untouched.
{
    const T = CHASE_TUNING;
    const vertical = (fovH, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH) / 2) / aspect));
    const horizontal = (fovV, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovV) / 2) * aspect));
    assert.equal(T.fovHFastMin, 90, 'the speed FOV before W1.1 is what camera motion 0 keeps');

    for (const [label, aspect] of [['16:10', 16 / 10], ['16:9', 16 / 9], ['phone', 844 / 390], ['21:9', 21 / 9]]) {
        for (const fovH of [T.fovHIdle - T.fovBrake, T.fovHIdle, T.fovHFastMin, T.fovHFast]) {
            assert.equal(chaseVerticalFov(fovH, aspect), vertical(fovH, aspect), `${label}: ${fovH}° is never capped`);
        }
    }
    assert.equal(chaseVerticalFov(T.fovHFast, 4 / 3), T.onboardFovVMax, `4:3: the speed zoom stops at ${T.onboardFovVMax}° vertical (was ${vertical(T.fovHFast, 4 / 3).toFixed(1)}°)`);
    assert.equal(chaseVerticalFov(T.fovHIdle, 4 / 3), vertical(T.fovHIdle, 4 / 3), '4:3: the idle FOV is under the cap');
    for (const [label, aspect] of [['1:1', 1]]) {
        assert.equal(chaseVerticalFov(T.fovHFast, aspect), vertical(T.fovHIdle, aspect), `${label}: no speed zoom, the idle framing stays`);
        assert.equal(chaseVerticalFov(T.fovHIdle, aspect), vertical(T.fovHIdle, aspect), `${label}: never zoomed in past the idle FOV`);
        assert.ok(chaseVerticalFov(T.fovHIdle - T.fovBrake, aspect) < vertical(T.fovHIdle, aspect), `${label}: the brake squeeze still shows`);
    }
    // W4.13: a portrait canvas is capped at PORTRAIT_FOV_V_MAX for every chase FOV
    // (it was the idle vertical, 128.9° on a 390×844 phone); the ramp to 1:1 and
    // the landscape identity are pinned in capture-framing-selftest.
    for (const fovH of [T.fovHIdle - T.fovBrake, T.fovHIdle, T.fovHFastMin, T.fovHFast]) {
        assert.equal(chaseVerticalFov(fovH, 390 / 844), PORTRAIT_FOV_V_MAX, `portrait: ${fovH}° is ${PORTRAIT_FOV_V_MAX}° vertical`);
    }

    // Through the camera: settled at top speed and parked, per motion setting and aspect.
    const motionSim = createSimFromData(data);
    const settledFov = (motion, aspect, v) => {
        const motionCamera = new THREE.PerspectiveCamera(60, aspect, 0.5, 2200);
        const chase = createChaseCamera(motionCamera, motionSim.track, { circuit, rig: makeRig(), halo: new THREE.Group() });
        chase.setMotionScale(motion);
        const render = { ...motionSim.state, vForward: v, vLateral: 0, yawRate: 0 };
        chase.snap(render, motionSim.surface);
        const snapped = motionCamera.fov;
        for (let i = 0; i < 180; i++) {
            chase.update(1 / 60, render, motionSim, { ax: 0, ay: 0 });
        }
        chase.dispose();
        return { snapped, settled: motionCamera.fov };
    };
    const spans = [];
    for (const motion of [1, 0.25, 0]) {
        const fastH = T.fovHFastMin + (T.fovHFast - T.fovHFastMin) * motion;
        const fast = settledFov(motion, 16 / 9, CAR.maxSpeed);
        assert.ok(Math.abs(horizontal(fast.settled, 16 / 9) - fastH) < 0.06, `motion ${motion}: top speed settles at ${fastH}° (got ${horizontal(fast.settled, 16 / 9).toFixed(2)}°)`);
        assert.ok(Math.abs(fast.snapped - fast.settled) < 0.06, `motion ${motion}: a cut at top speed opens at that FOV (no step after the snap)`);
        const parked = settledFov(motion, 16 / 9, 0);
        assert.ok(Math.abs(horizontal(parked.settled, 16 / 9) - T.fovHIdle) < 0.06, `motion ${motion}: parked stays at ${T.fovHIdle}°`);
        spans.push(`motion ${motion} ${T.fovHIdle}→${fastH}°`);
    }
    const tablet = settledFov(1, 4 / 3, CAR.maxSpeed);
    assert.ok(Math.abs(tablet.settled - T.onboardFovVMax) < 0.06 && Math.abs(tablet.snapped - T.onboardFovVMax) < 0.06,
        `4:3 at top speed: ${tablet.settled.toFixed(2)}° vertical (snap ${tablet.snapped.toFixed(2)}°), the cap`);
    console.log(`  chase speed FOV: ${spans.join(', ')}; 4:3 capped at ${T.onboardFovVMax}° vertical (${horizontal(T.onboardFovVMax, 4 / 3).toFixed(1)}° H)`);
}

// ── Replay chase frames like live play at every replay speed (W1.1) ──────
// The feed-forward leads by the car's vForward, which a replay keeps at sim
// speed while the car covers speed × that per real second. The director must
// feed the chase camera replay time (dt × playback speed) or 0.5× sits ~7 m
// back with the car's rear off a phone's frame and 2× ~25 m back, the speck
// W1.1 removed. Onboard keeps the real dt.
{
    const replaySim = createSimFromData(data);
    const start = replaySim.state;
    const v = 83;
    const frameTotal = 240;
    const frames = new Float32Array(frameTotal * 3);
    for (let i = 0; i < frameTotal; i++) {
        const along = (v * i) / 60;
        frames.set([start.x + Math.sin(start.heading) * along, start.z + Math.cos(start.heading) * along, start.heading], i * 3);
    }
    /** Distance of the chase camera behind the replay car, per real 60 Hz frame for 1.5 s. */
    const replayBehind = playback => {
        const replayCamera = new THREE.PerspectiveCamera(60, 844 / 390, 0.5, 2200);
        const halo = new THREE.Group();
        const chase = createChaseCamera(replayCamera, replaySim.track, { circuit, rig: makeRig(), halo });
        const director = createTvDirector(replayCamera, replaySim.track, circuit, { chaseCamera: chase, halo });
        assert.equal(director.start(frames), true);
        director.setCamera('chase');
        director.setSpeed(playback);
        const rows = [];
        for (let i = 0; i < 90; i++) {
            director.update(1 / 60);
            const { car } = director;
            rows.push(-((replayCamera.position.x - car.x) * Math.sin(car.heading) + (replayCamera.position.z - car.z) * Math.cos(car.heading)));
        }
        director.dispose();
        chase.dispose();
        return rows;
    };
    const live = replayBehind(1);
    const reference = live.reduce((sum, behind) => sum + behind, 0) / live.length;
    assert.ok(Math.abs(reference - 12.78) < 0.05, `1× replay chase sits where live play does at ${v} m/s (${reference.toFixed(2)} m)`);
    const measured = [];
    for (const playback of [0.5, 1, 2]) {
        const rows = playback === 1 ? live : replayBehind(playback);
        const off = rows.reduce((max, behind) => Math.max(max, Math.abs(behind - reference)), 0);
        assert.ok(off < 0.05,
            `${playback}× replay: the chase camera sits ${rows.at(-1).toFixed(2)} m behind the car vs ${reference.toFixed(2)} m at 1× (off by up to ${off.toFixed(2)} m); tvDirector placeCamera must feed the chase camera dt × playback speed`);
        measured.push(`${playback}× ${rows.at(-1).toFixed(2)} m`);
    }
    console.log(`  replay chase at ${v} m/s: ${measured.join(', ')}`);
}

// ── Onboard styles (camera-modes §0, T1–T3, P1–P3) ────────────────────────
const report = [];
{
    const calls = [];
    const styleRig = { ...makeRig(), glbBody: null, setOnboardView: (onboard, mode) => calls.push([onboard, mode]) };
    const styleCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const styled = createChaseCamera(styleCamera, sim.track, { circuit, rig: styleRig, halo: new THREE.Group() });
    const vertical = h => onboardVerticalFov(h, 16 / 9);
    assert.equal(styled.getOnboardStyle(), 'broadcast', 'the camera starts in the broadcast style');
    styled.setMode('onboard');
    styled.snap(sim.state, sim.surface);
    assert.equal(styled.getOnboardFov(), CHASE_TUNING.onboardFovH);
    assert.equal(CHASE_TUNING.onboardFovH, 75, 'broadcast opens at 75°');
    assert.ok(Math.abs(styleCamera.fov - vertical(75)) < 0.06, 'the camera shows it');
    assert.equal(styled.getHaloColumn(), 'shown');
    assert.deepEqual(calls.at(-1), [true, 'shown'], 'broadcast: the solid pillar');
    let before = calls.length;
    styled.setOnboardStyle('pilot');
    assert.equal(styled.getOnboardStyle(), 'pilot');
    assert.equal(calls.length, before + 1, 'the pilot switch tells the rig exactly once');
    assert.deepEqual(calls.at(-1), [true, 'ghost'], 'pilot: the ghost pillar');
    assert.equal(styled.getOnboardFov(), CHASE_TUNING.onboardFovPilot);
    assert.equal(CHASE_TUNING.onboardFovPilot, 90);
    assert.ok(Math.abs(styleCamera.fov - vertical(90)) < 0.06, 'pilot opens at 90° at once');
    before = calls.length;
    styled.setOnboardStyle('pilot');
    styled.setOnboardStyle('tv');
    styled.setOnboardStyle(null);
    assert.equal(calls.length, before, 'the same style or an unknown one changes nothing');
    assert.equal(styled.getOnboardStyle(), 'pilot');
    // Overrides sit on top of the style and survive a switch; null follows the style.
    styled.setHaloColumn('hidden');
    styled.setOnboardFov(80);
    styled.setOnboardStyle('broadcast');
    assert.equal(styled.getHaloColumn(), 'hidden', "a 'hidden' override survives the switch");
    assert.deepEqual(calls.at(-1), [true, 'hidden']);
    assert.equal(styled.getOnboardFov(), 80, 'so does the FOV override');
    styled.setHaloColumn(null);
    assert.equal(styled.getHaloColumn(), 'shown', 'null follows the style again');
    assert.deepEqual(calls.at(-1), [true, 'shown']);
    styled.setOnboardFov(null);
    assert.equal(styled.getOnboardFov(), 75);
    assert.ok(Math.abs(styleCamera.fov - vertical(75)) < 0.06);
    styled.setOnboardStyle('pilot');
    assert.deepEqual(calls.at(-1), [true, 'ghost']);
    assert.ok(Math.abs(styleCamera.fov - vertical(90)) < 0.06, 'with no overrides the style decides both');
    styled.setOnboardFov(40);
    assert.equal(styled.getOnboardFov(), CHASE_TUNING.onboardFovMin, 'overrides still clamp to 70..105');
    assert.equal(CHASE_TUNING.onboardFovMin, 70);
    // In chase the style waits: the FOV applies on the way back onboard.
    styled.setOnboardFov(null);
    styled.setMode('chase');
    styled.setOnboardStyle('broadcast');
    assert.ok(styleCamera.fov < 60, 'the chase view keeps its own FOV');
    styled.setMode('onboard');
    assert.ok(Math.abs(styleCamera.fov - vertical(75)) < 0.06, 'back onboard in the new style');
    styled.dispose();
}

// ── The style reaches the head model and the impact kick (T2, T3, P3) ────
{
    const track = sim.track;
    let straight = 0;
    let straightest = Infinity;
    for (let i = 0; i < track.count; i++) {
        let bend = 0;
        for (let n = -5; n <= 60; n++) bend += Math.abs(track.raceCurv[(i + n + track.count) % track.count]);
        if (bend < straightest) {
            straightest = bend;
            straight = i;
        }
    }
    /**
     * Head RMS over 3 s at a steady 50 m/s down a Monza straight (no G, no
     * wind: the road buzz alone), after these setOnboardStyle calls.
     */
    const headRms = styles => {
        const headCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const headRig = makeRig();
        const riding = createChaseCamera(headCamera, track, { circuit, rig: headRig, halo: new THREE.Group() });
        for (const style of styles) riding.setOnboardStyle(style);
        const heading = Math.atan2(track.tx[straight], track.tz[straight]);
        const render = { x: track.xs[straight], z: track.zs[straight], heading, vForward: 50, vLateral: 0, yawRate: 0, steer: 0 };
        const state = { surface: { height: track.ys[straight], gradient: 0, bank: 0 }, trackIndexHint: straight, onKerb: false, offSurface: null };
        headRig.root.rotation.y = heading;
        headRig.root.position.set(render.x, track.ys[straight], render.z);
        riding.setMode('onboard');
        riding.snap(render, state.surface);
        const square = { pitch: 0, roll: 0, x: 0, y: 0 };
        let frames = 0;
        for (let i = 0; i < 240; i++) {
            render.x += (Math.sin(heading) * 50) / 60;
            render.z += (Math.cos(heading) * 50) / 60;
            headRig.root.position.set(render.x, track.ys[straight], render.z);
            riding.update(1 / 60, render, state, { ax: 0, ay: 0 });
            if (i < 60) continue;
            frames++;
            for (const key in square) square[key] += riding.head[key] ** 2;
        }
        riding.dispose();
        return Object.fromEntries(Object.entries(square).map(([key, value]) => [key, Math.sqrt(value / frames)]));
    };
    const fresh = headRms([]);
    const pilot = headRms(['pilot']);
    const back = headRms(['pilot', 'broadcast']);
    assert.ok(fresh.pitch > 1e-5 && fresh.roll > 1e-5, `the road buzzes the head (pitch RMS ${THREE.MathUtils.radToDeg(fresh.pitch).toFixed(4)}°)`);
    // A fresh camera is in the broadcast profile already (the constructor's
    // setProfile), and a switch back to broadcast restores it exactly.
    for (const key of Object.keys(fresh)) {
        assert.equal(fresh[key], back[key], `${key}: a fresh camera's head is the broadcast profile's`);
    }
    // The switch reaches the head: pilot buzzTilt 0.35 against broadcast's 1.3.
    const expectedTilt = ONBOARD_STYLES.pilot.head.buzzTilt / ONBOARD_STYLES.broadcast.head.buzzTilt;
    const pitchRatio = pilot.pitch / fresh.pitch;
    assert.ok(Math.abs(pitchRatio / expectedTilt - 1) < 0.1, `pilot/broadcast head pitch RMS ${pitchRatio.toFixed(3)} (buzzTilt ${expectedTilt.toFixed(3)})`);
    const expectedMove = ONBOARD_STYLES.pilot.head.buzzMove / ONBOARD_STYLES.broadcast.head.buzzMove;
    const liftRatio = pilot.y / fresh.y;
    assert.ok(Math.abs(liftRatio / expectedMove - 1) < 0.1, `pilot/broadcast head lift RMS ${liftRatio.toFixed(3)} (buzzMove ${expectedMove.toFixed(3)})`);
    report.push(`head RMS through the camera, pilot/broadcast: pitch ×${pitchRatio.toFixed(3)}, roll ×${(pilot.roll / fresh.roll).toFixed(3)}, lift ×${liftRatio.toFixed(3)}`);

    // The impact kick's throw of the head scales with the style's kick gain
    // (its share of the jolt is checked with the shift kick below).
    const impact = (style, kicked) => {
        const kickSim = createSimFromData(data);
        const kickRig = makeRig();
        const kickCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const hit = createChaseCamera(kickCamera, kickSim.track, { circuit, rig: kickRig, halo: new THREE.Group() });
        hit.setOnboardStyle(style);
        hit.setMode('onboard');
        const parked = { ...kickSim.state, vForward: 0, vLateral: 0, yawRate: 0, steer: 0 };
        poseRig(kickRig, parked, kickSim.surface);
        hit.snap(parked, kickSim.surface);
        for (let i = 0; i < 3; i++) hit.update(1 / 60, parked, kickSim, { ax: 0, ay: 0 });
        if (kicked) hit.kick(1, 1, 0);
        hit.update(1 / 60, parked, kickSim, { ax: 0, ay: 0 });
        const pose = { position: kickCamera.position.clone(), quaternion: kickCamera.quaternion.clone() };
        hit.dispose();
        return pose;
    };
    const thrown = {};
    for (const style of ['broadcast', 'pilot']) {
        const calm = impact(style, false);
        const hit = impact(style, true);
        thrown[style] = { move: hit.position.distanceTo(calm.position), turn: hit.quaternion.angleTo(calm.quaternion) };
        assert.ok(thrown[style].move > 0.005 && thrown[style].turn > 0.001, `${style}: an impact throws the head (${(thrown[style].move * 1000).toFixed(1)} mm)`);
    }
    const kickRatio = ONBOARD_STYLES.broadcast.kick / ONBOARD_STYLES.pilot.kick;
    assert.ok(Math.abs(thrown.broadcast.move / thrown.pilot.move / kickRatio - 1) < 1e-6,
        `the impact's throw scales with the kick gain (${(thrown.broadcast.move / thrown.pilot.move).toFixed(4)}, gains ${kickRatio.toFixed(4)})`);
    assert.ok(Math.abs(thrown.broadcast.turn / thrown.pilot.turn / kickRatio - 1) < 1e-3,
        `and so does its roll (${(thrown.broadcast.turn / thrown.pilot.turn).toFixed(4)})`);
}

// ── cut: +1 on every discontinuity of the view ────────────────────────────
{
    const cutSim = createSimFromData(data);
    const cutRig = makeRig();
    const cutCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const cutting = createChaseCamera(cutCamera, cutSim.track, { circuit, rig: cutRig, halo: new THREE.Group() });
    const render = { ...cutSim.state, vForward: 40 };
    const step = () => {
        poseRig(cutRig, render, cutSim.surface);
        cutting.update(1 / 60, render, cutSim, { ax: 0, ay: 0 });
    };
    const counts = (label, action, expected) => {
        const was = cutting.cut;
        action();
        assert.equal(cutting.cut - was, expected, `${label}: cut +${expected}`);
        assert.ok(Number.isInteger(cutting.cut));
    };
    assert.equal(cutting.cut, 0);
    counts('snap', () => cutting.snap(cutSim.state, cutSim.surface), 1);
    step();
    counts('a frame', step, 0);
    counts('FOV while in chase', () => cutting.setOnboardFov(95), 0);
    counts('entering onboard', () => cutting.setMode('onboard'), 1);
    counts('the same mode', () => cutting.setMode('onboard'), 0);
    step();
    counts('a frame onboard', step, 0);
    counts('an onboard FOV change', () => cutting.setOnboardFov(80), 1);
    counts('the same FOV', () => cutting.setOnboardFov(80), 0);
    counts('a style switch', () => cutting.setOnboardStyle('pilot'), 1);
    counts('the same style', () => cutting.setOnboardStyle('pilot'), 0);
    counts('a halo change', () => cutting.setHaloColumn('hidden'), 1);
    counts('the same halo', () => cutting.setHaloColumn('hidden'), 0);
    counts('Hor+ at 16:9 (nothing to open)', () => cutting.setOnboardHorPlus(true), 0);
    cutting.setOnboardHorPlus(false);
    cutCamera.aspect = 1536 / 730;
    step();
    counts('Hor+ on a 2.1:1 laptop', () => cutting.setOnboardHorPlus(true), 1);
    counts('Hor+ unchanged', () => cutting.setOnboardHorPlus(true), 0);
    counts('a 5 m hop', () => {
        render.x += 5;
        step();
    }, 0);
    counts('a teleport past 20 m', () => {
        render.x += 25;
        step();
    }, 1);
    counts('leaving onboard', () => cutting.setMode('chase'), 1);
    counts('a style switch in chase', () => cutting.setOnboardStyle('broadcast'), 0);
    // The read-only feeds for the post passes.
    step();
    assert.ok(Math.abs(cutting.speed - 40) < 1e-12, 'speed is |vForward|');
    assert.ok(cutting.distance >= 0 && cutting.distance < cutSim.track.count * cutSim.track.spacing, `distance is the lap distance (${cutting.distance.toFixed(1)})`);
    assert.equal(cutting.jolt, 0, 'no jolt in chase');
    cutting.dispose();
}

// ── Bank: the pilot eye levels the horizon more (P3) ──────────────────────
{
    const track = sim.track;
    let straight = 0;
    let straightest = Infinity;
    for (let i = 0; i < track.count; i++) {
        let bend = 0;
        for (let n = -5; n <= 30; n++) bend += Math.abs(track.raceCurv[(i + n + track.count) % track.count]);
        if (bend < straightest) {
            straightest = bend;
            straight = i;
        }
    }
    const BANK = THREE.MathUtils.degToRad(5);
    const viewRoll = style => {
        const bankCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const bankRig = makeRig();
        const bank = createChaseCamera(bankCamera, track, { circuit, rig: bankRig, halo: new THREE.Group() });
        bank.setOnboardStyle(style);
        bank.setMotionScale(0);
        const render = { x: track.xs[straight], z: track.zs[straight], heading: Math.atan2(track.tx[straight], track.tz[straight]), vForward: 30, vLateral: 0, yawRate: 0, steer: 0 };
        const state = { surface: { height: track.ys[straight], gradient: 0, bank: 0 }, trackIndexHint: straight, onKerb: false, offSurface: null };
        bankRig.root.position.set(render.x, track.ys[straight], render.z);
        bankRig.root.rotation.y = render.heading;
        bankRig.body.rotation.set(0, 0, BANK);
        bank.setMode('onboard');
        bank.snap(render, state.surface);
        for (let i = 0; i < 60; i++) bank.update(1 / 60, render, state, { ax: 0, ay: 0 });
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(bankCamera.quaternion);
        bank.dispose();
        return THREE.MathUtils.radToDeg(Math.asin(Math.abs(right.y)));
    };
    const pilot = viewRoll('pilot');
    const broadcast = viewRoll('broadcast');
    assert.ok(Math.abs(pilot - 3.5) <= 0.15, `pilot keeps 3.5° ± 0.15° of a 5° bank (${pilot.toFixed(3)}°)`);
    assert.ok(Math.abs(broadcast - 4.1) <= 0.15, `broadcast keeps 4.1° ± 0.15° (${broadcast.toFixed(3)}°)`);
    report.push(`bank roll of 5°: broadcast ${broadcast.toFixed(2)}°, pilot ${pilot.toFixed(2)}°`);
}

// ── Style switch mid-drive: presentation never touches the sim ─────────────
{
    const drive = switching => {
        const driveSim = createSimFromData(data);
        const driveRig = makeRig();
        const driveCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const driving = createChaseCamera(driveCamera, driveSim.track, { circuit, rig: driveRig, halo: new THREE.Group(), steeringWheel: new THREE.Group() });
        driving.setMode('onboard');
        driving.snap(driveSim.state, driveSim.surface);
        const input = { steer: 0.05, throttle: 1, brake: 0 };
        let accumulator = 0;
        for (let frame = 1; frame <= 480; frame++) {
            accumulator += 1 / 60;
            while (accumulator >= FIXED_DT - 1e-9) {
                driveSim.tick(input);
                accumulator -= FIXED_DT;
            }
            if (switching && frame === 240) {
                driving.setOnboardStyle('pilot');
                driving.setHaloColumn('hidden');
                driving.setOnboardFov(100);
                driving.shiftKick(1, 3, 1);
                driving.nudgeHead('tearOff');
            }
            if (switching && frame === 300) driving.setOnboardStyle('broadcast');
            poseRig(driveRig, driveSim.state, driveSim.surface, frame / 60);
            driving.update(1 / 60, driveSim.state, driveSim, driveSim.state.out);
        }
        driving.dispose();
        return JSON.stringify(driveSim.state);
    };
    assert.equal(drive(true), drive(false), 'a mid-drive style switch leaves JSON.stringify(sim.state) unchanged');
}

// ── Kick gain, jolt, shift kick and tear-off tug through the camera ───────
{
    const probeSim = createSimFromData(data);
    const probeRig = makeRig();
    const probeCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const probeHalo = new THREE.Group();
    probeCamera.add(probeHalo);
    const probe = createChaseCamera(probeCamera, probeSim.track, { circuit, rig: probeRig, halo: probeHalo });
    const parked = { ...probeSim.state, vForward: 0, vLateral: 0, yawRate: 0, steer: 0 };
    const surface = { ...probeSim, onKerb: false, offSurface: null };
    const frame = (render = parked, simView = surface) => {
        poseRig(probeRig, render, probeSim.surface);
        probe.update(1 / 60, render, simView, { ax: 0, ay: 0 });
    };
    probe.setMode('onboard');
    probe.snap(parked, probeSim.surface);
    frame();
    // The onboard kick's share of the jolt, × the style's kick gain.
    for (const style of ['broadcast', 'pilot']) {
        probe.setOnboardStyle(style);
        probe.kick(0.3, 1, 0);
        frame();
        const expected = 0.5 * ONBOARD_STYLES[style].kick; // smoothstep(0.1, 0.5, 0.3) = 0.5
        assert.ok(Math.abs(probe.jolt - expected) < 1e-9, `${style}: an impact of 0.3 jolts ${expected} (${probe.jolt})`);
        probe.snap(parked, probeSim.surface);
        frame();
        assert.equal(probe.jolt, 0, 'snap drops the kick');
    }
    probe.kick(0.08, 1, 0);
    frame();
    assert.equal(probe.jolt, 0, 'a light contact never jolts');
    // A kerb strike at 60 m/s: the head's jolt.
    probe.setOnboardStyle('broadcast');
    const fast = { ...parked, vForward: 60 };
    frame(fast);
    frame(fast, { ...surface, onKerb: true });
    assert.ok(probe.jolt >= 0.99, `a fast kerb strike jolts the camera (${probe.jolt.toFixed(3)})`);
    probe.setMotionScale(0.5);
    probe.snap(fast, probeSim.surface);
    frame(fast);
    frame(fast, { ...surface, onKerb: true });
    assert.ok(Math.abs(probe.jolt - 0.5) < 1e-9, 'scaled by the camera-motion setting');
    probe.setMotionScale(1);

    // The shift kick moves the eye forward in the car and nods it down.
    probe.snap(parked, probeSim.surface);
    frame();
    const rest = probeRig.body.worldToLocal(probeCamera.position.clone());
    probe.shiftKick(1, 1, 1);
    frame();
    const kicked = probeRig.body.worldToLocal(probeCamera.position.clone());
    assert.ok(kicked.z - rest.z > 0.001, `a shift out of first throws the head forward (${((kicked.z - rest.z) * 1000).toFixed(2)} mm)`);
    assert.ok(probe.head.pitch < 0, 'and nods the view down');
    assertChassisLocked(probeRig, probeHalo, 'during a shift kick');
    for (let i = 0; i < 60; i++) frame();
    assert.equal(probe.head.z, 0, 'gone within a second, exactly');
    probe.shiftKick(1, 1, 1);
    probe.snap(parked, probeSim.surface);
    frame();
    assert.equal(probe.head.z, 0, 'snap drops a kick still waiting');
    probe.setMode('chase');
    probe.shiftKick(1, 1, 1);
    probe.nudgeHead('tearOff');
    probe.setMode('onboard');
    probe.snap(parked, probeSim.surface);
    frame();
    assert.ok(probe.head.z === 0 && probe.head.x === 0, 'the chase view ignores both');

    // The tear-off tug: 2 mm to the driver's left, left ear down, face right.
    probe.nudgeHead('wave');
    frame();
    assert.equal(probe.head.x, 0, 'unknown nudges are ignored');
    probe.nudgeHead('tearOff');
    let peak = null;
    for (let i = 0; i < 12; i++) {
        frame();
        if (peak === null || probe.head.x < peak.x) peak = { x: probe.head.x, roll: probe.head.roll, yaw: probe.head.yaw };
    }
    assert.ok(peak.x < -0.0015 && peak.roll > 0 && peak.yaw < 0, `the tug (${(peak.x * 1000).toFixed(2)} mm, ${THREE.MathUtils.radToDeg(peak.roll).toFixed(2)}°, ${THREE.MathUtils.radToDeg(peak.yaw).toFixed(2)}°)`);
    const tugged = probeRig.body.worldToLocal(probeCamera.position.clone());
    assert.ok(tugged.x > rest.x, 'head-local left is the body\'s +X');
    probe.dispose();
}

// ── Chassis life: head isolation and the column jitter sum ────────────────
{
    const lifeSim = createSimFromData(data);
    const view = (bodyBuzz, dynBuzz, extra = {}, { style = 'broadcast', path = 'update' } = {}) => {
        const lifeRig = makeRig();
        lifeRig._dyn = { heave: 0, buzzPitch: dynBuzz[0], buzzRoll: dynBuzz[1], columnBuzz: 0, tyreJitter: 0, ...extra };
        const lifeCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const lifeHalo = new THREE.Group();
        lifeCamera.add(lifeHalo);
        const lifeWheel = new THREE.Group();
        const life = createChaseCamera(lifeCamera, lifeSim.track, { circuit, rig: lifeRig, halo: lifeHalo, steeringWheel: lifeWheel });
        life.setOnboardStyle(style);
        life.setMotionScale(0);
        life.setMode('onboard');
        const render = { ...lifeSim.state, vForward: 0, steer: 0 };
        poseRig(lifeRig, render, lifeSim.surface);
        lifeRig.body.rotation.set(bodyBuzz[0], 0, bodyBuzz[1]);
        life.snap(render, lifeSim.surface);
        if (path === 'hold') {
            life.holdParked(1 / 60);
        } else {
            life.update(1 / 60, render, lifeSim, { ax: 0, ay: 0, steerAngle: 0 });
        }
        assertChassisLocked(lifeRig, lifeHalo, 'with chassis buzz');
        const result = { quaternion: lifeCamera.quaternion.clone(), cockpit: lifeHalo.quaternion.clone(), wheel: lifeWheel.rotation.z };
        life.dispose();
        return result;
    };
    const BUZZ = [0.004, -0.003];
    const buzzAngle = new THREE.Quaternion().setFromEuler(new THREE.Euler(BUZZ[0], 0, BUZZ[1])).angleTo(new THREE.Quaternion());
    // CL F1: the world shimmers at 1 − BUZZ_HEAD_ISOLATION of the body buzz and
    // the chassis-locked cockpit moves the rest in the frame, whatever the
    // style's levelling (rigBlend) and on both paths.
    const shares = [];
    for (const style of ['broadcast', 'pilot']) {
        for (const path of ['update', 'hold']) {
            const still = view([0, 0], [0, 0], {}, { style, path });
            const unisolated = view(BUZZ, [0, 0], {}, { style, path });
            const isolated = view(BUZZ, BUZZ, {}, { style, path });
            const levelled = still.quaternion.angleTo(unisolated.quaternion) / buzzAngle;
            const world = still.quaternion.angleTo(isolated.quaternion) / buzzAngle;
            const cockpit = still.cockpit.angleTo(isolated.cockpit) / buzzAngle;
            assert.ok(Math.abs(levelled - (1 - ONBOARD_STYLES[style].rigBlend)) < 0.01,
                `${style} ${path}: without isolation the levelling alone keeps ${(levelled * 100).toFixed(1)}% of the body buzz`);
            assert.ok(Math.abs(world - (1 - BUZZ_HEAD_ISOLATION)) < 0.01,
                `${style} ${path}: the world keeps ${(world * 100).toFixed(1)}% of the body buzz (${(100 - BUZZ_HEAD_ISOLATION * 100).toFixed(0)}%)`);
            assert.ok(Math.abs(cockpit - BUZZ_HEAD_ISOLATION) < 0.01,
                `${style} ${path}: the cockpit moves ${(cockpit * 100).toFixed(1)}% of it in the frame (${(BUZZ_HEAD_ISOLATION * 100).toFixed(0)}%)`);
            shares.push(`${style} ${path} ${(world * 100).toFixed(1)}/${(cockpit * 100).toFixed(1)}%`);
        }
    }
    report.push(`buzz world/cockpit share: ${shares.join(', ')}`);
    const unisolated = view(BUZZ, [0, 0]);
    const garbage = view(BUZZ, [NaN, Infinity]);
    assert.ok(garbage.quaternion.angleTo(unisolated.quaternion) < 1e-12, 'garbage in rig._dyn reads as 0');
    const noDyn = view(BUZZ, [0, 0], { buzzPitch: undefined, buzzRoll: undefined });
    assert.ok(noDyn.quaternion.angleTo(unisolated.quaternion) < 1e-12, 'a rig without the fields is not isolated');
    // X5: the column jitter sums the head's buzz, the chassis column buzz and the tyres', capped.
    const summed = view([0, 0], [0, 0], { columnBuzz: 0.01, tyreJitter: 0.005 });
    assert.ok(Math.abs(summed.wheel - 0.015) < 1e-12, `column buzz and tyre jitter reach the wheel (${summed.wheel})`);
    const capped = view([0, 0], [0, 0], { columnBuzz: 0.03, tyreJitter: 0.02 });
    assert.equal(capped.wheel, HEAD_MOTION_TUNING.wheelJitterMax, 'capped at wheelJitterMax');
    const negative = view([0, 0], [0, 0], { columnBuzz: -0.03, tyreJitter: -0.02 });
    assert.equal(negative.wheel, -HEAD_MOTION_TUNING.wheelJitterMax);
}

// ── holdParked: the start procedure's frames without update() ─────────────
{
    const holdSim = createSimFromData(data);
    const holdRig = makeRig();
    holdRig._dyn = { heave: 0, buzzPitch: 0, buzzRoll: 0, columnBuzz: 0, tyreJitter: 0 };
    const holdCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const holdHalo = new THREE.Group();
    holdCamera.add(holdHalo);
    const holdWheel = new THREE.Group();
    const holding = createChaseCamera(holdCamera, holdSim.track, { circuit, rig: holdRig, halo: holdHalo, steeringWheel: holdWheel });
    poseRig(holdRig, holdSim.state, holdSim.surface);
    holding.snap(holdSim.state, holdSim.surface);
    const chasePose = [holdCamera.position.clone(), holdCamera.quaternion.clone()];
    holdRig.body.position.y += 0.01;
    holding.holdParked(1 / 60);
    assert.ok(holdCamera.position.equals(chasePose[0]) && holdCamera.quaternion.equals(chasePose[1]), 'the chase view ignores holdParked');
    holding.setMode('onboard');
    holding.snap(holdSim.state, holdSim.surface);
    // A calm twin on the same pose without the buzz: what the view keeps of it.
    const calmRig = makeRig();
    calmRig._dyn = { heave: 0, buzzPitch: 0, buzzRoll: 0, columnBuzz: 0, tyreJitter: 0 };
    const calmCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const calm = createChaseCamera(calmCamera, holdSim.track, { circuit, rig: calmRig, halo: new THREE.Group() });
    poseRig(calmRig, holdSim.state, holdSim.surface);
    calm.setMode('onboard');
    calm.snap(holdSim.state, holdSim.surface);
    let worstShare = 0;
    // Idle buzz on the body (car.js writes it with rig._dyn): the eye follows the
    // body, the head takes 45% back out, the cockpit stays on the chassis.
    for (let i = 0; i < 90; i++) {
        const t = i / 60;
        holdRig.body.position.y = 0.0003 * Math.sin(t * 90);
        holdRig._dyn.buzzPitch = 0.0005 * Math.sin(t * 160);
        holdRig._dyn.buzzRoll = 0.0006 * Math.cos(t * 140);
        holdRig._dyn.columnBuzz = 0.002 * Math.sin(t * 200);
        holdRig.body.rotation.set(holdRig._dyn.buzzPitch, 0, holdRig._dyn.buzzRoll);
        calmRig.body.position.y = holdRig.body.position.y;
        calmRig.body.rotation.set(0, 0, 0);
        holding.holdParked(1 / 60);
        calm.holdParked(1 / 60);
        assert.ok(holdCamera.position.distanceTo(nominalEyeWorld(holdRig)) < 1e-9, 'parked: the eye is the nominal eye of the live body');
        assertChassisLocked(holdRig, holdHalo, `hold frame ${i}`);
        assert.ok(Math.abs(holdWheel.rotation.z - holdRig._dyn.columnBuzz) < 1e-12, 'the column buzz reaches the wheel');
        const buzz = new THREE.Quaternion().setFromEuler(holdRig.body.rotation).angleTo(new THREE.Quaternion());
        if (buzz > 2e-4) {
            const share = holdCamera.quaternion.angleTo(calmCamera.quaternion) / buzz;
            worstShare = Math.max(worstShare, Math.abs(share - (1 - BUZZ_HEAD_ISOLATION)));
        }
    }
    assert.ok(worstShare < 0.02, `holding, the view keeps ${(100 - BUZZ_HEAD_ISOLATION * 100).toFixed(0)}% of the body buzz (worst off by ${(worstShare * 100).toFixed(2)}%)`);
    calm.dispose();
    assert.equal(JSON.stringify(holdSim.state), JSON.stringify(createSimFromData(data).state), 'holdParked never touches the sim');
    // A head still moving from the last lap settles while parked.
    holding.update(1 / 60, { ...holdSim.state, vForward: 50 }, holdSim, { ax: -40, ay: 30 });
    for (let i = 0; i < 30; i++) holding.update(1 / 60, { ...holdSim.state, vForward: 50 }, holdSim, { ax: -40, ay: 30 });
    const moving = Math.hypot(holding.head.x, holding.head.z);
    for (let i = 0; i < 180; i++) holding.holdParked(1 / 60);
    assert.ok(moving > 0.005 && Math.hypot(holding.head.x, holding.head.z) < 0.0005, `the head comes to rest (${(moving * 1000).toFixed(1)} → ${(Math.hypot(holding.head.x, holding.head.z) * 1000).toFixed(2)} mm)`);
    holding.holdParked(NaN);
    holding.holdParked(-1);
    assert.ok(holdCamera.position.toArray().every(Number.isFinite), 'a bad dt is harmless');
    holding.dispose();
    const bare = createChaseCamera(new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200), holdSim.track, { halo: new THREE.Group() });
    bare.setMode('onboard');
    bare.snap(holdSim.state, holdSim.surface);
    bare.holdParked(1 / 60);
    bare.dispose();
}

// ── Lights out: the grid view continues into the first driving frame ─────
{
    // Monaco's grid sits on a 3.3% slope: the levelling has something to do.
    const monaco = JSON.parse(readFileSync('public/game-tracks/monaco.json', 'utf8'));
    const deg = THREE.MathUtils.radToDeg;
    const steps = [];
    for (const style of ['broadcast', 'pilot']) {
        const gridSim = createSimFromData(monaco);
        const gridRig = makeRig();
        gridRig.root.rotation.order = 'YXZ';
        const gridCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
        const gridHalo = new THREE.Group();
        gridCamera.add(gridHalo);
        const grid = createChaseCamera(gridCamera, gridSim.track, { circuit: circuitFor(monaco.slug), rig: gridRig, halo: gridHalo, steeringWheel: new THREE.Group() });
        grid.setOnboardStyle(style);
        const state = gridSim.state;
        const surface = gridSim.surface;
        assert.ok(Math.abs(surface.gradient ?? 0) > 0.02, `the Monaco grid slopes (${(surface.gradient ?? 0).toFixed(3)})`);
        // car.js's settled pose: the root follows slope and bank, a small rake on the body.
        gridRig.root.position.set(state.x, surface.height, state.z);
        gridRig.root.rotation.set(-Math.atan(surface.gradient ?? 0), state.heading, Math.atan(surface.bank ?? 0));
        gridRig.body.rotation.set(-0.006, 0, 0);
        grid.setMode('onboard');
        grid.snap(state, surface);
        let previous = gridCamera.quaternion.clone();
        let worstHold = 0;
        for (let i = 0; i < 120; i++) {
            grid.holdParked(1 / 60);
            worstHold = Math.max(worstHold, previous.angleTo(gridCamera.quaternion));
            previous = gridCamera.quaternion.clone();
        }
        const rolling = { ...state, vForward: 0.2, vLateral: 0, yawRate: 0, steer: 0 };
        grid.update(1 / 60, rolling, gridSim, { ax: 0, ay: 0, steerAngle: 0 });
        const lightsOut = previous.angleTo(gridCamera.quaternion);
        assert.ok(deg(worstHold) < 0.02, `${style}: the snap and the grid frames hold still (${deg(worstHold).toFixed(4)}°)`);
        assert.ok(deg(lightsOut) < 0.02, `${style}: no step at lights out (${deg(lightsOut).toFixed(4)}°)`);
        assertChassisLocked(gridRig, gridHalo, `${style} lights out`);
        steps.push(`${style} ${deg(lightsOut).toFixed(4)}°`);
        grid.dispose();
    }
    report.push(`Monaco lights-out step: ${steps.join(', ')}`);
}

// ── Per-frame cost of the onboard camera ──────────────────────────────────
{
    const self = fileURLToPath(import.meta.url);
    // A reading over its ceiling is re-probed in a fresh process before it
    // counts: under CPU load one process's JIT boxed one more double (77.1
    // against 61 B, final review 2026-09-25) while the code was unchanged.
    const measured = {
        update: probeAllocations(self, 'update', { atMost: 64 }),
        hold: probeAllocations(self, 'hold', { atMost: 8 }),
        chase: probeAllocations(self, 'chase', { atMost: 48 }),
        leak: probeAllocations(self, 'leak'),
    };
    assert.ok(measured.leak >= 24, `the probe sees one small object per call (${measured.leak.toFixed(1)} B)`);
    // Not zero: the doubles passed to projectOnTrack (render.x/z) and
    // heightAt (the look-ahead distance) are boxed at those read-only
    // track.js call sites, ~48 B; the shift kick's rare call ~1.4 B. The
    // camera's own state lives in typed arrays (230-375 B a frame before),
    // and one more double boxed per frame (+16 B) trips either ceiling.
    assert.ok(measured.update <= 64, `the onboard update allocates ${measured.update.toFixed(1)} B/frame (ceiling 64)`);
    assert.ok(measured.hold <= 8, `holdParked allocates ${measured.hold.toFixed(1)} B/frame (ceiling 8)`);
    // The chase update on the same lap: the same boxed track.js arguments
    // (two corridor projections, the look height), plus ~11 B of the FOV
    // writes on the frames where the 88→97° speed FOV moves (32.5 B with the
    // old 90°); the W1.1 feed-forward itself adds nothing.
    assert.ok(measured.chase <= 48, `the chase update allocates ${measured.chase.toFixed(1)} B/frame (ceiling 48)`);
    const timing = {};
    for (const mode of ['update', 'hold', 'chase']) {
        const frame = probeFrame(mode);
        for (let i = 0; i < 3000; i++) frame(i);
        const started = process.hrtime.bigint();
        for (let i = 0; i < 20000; i++) frame(i);
        timing[mode] = Number(process.hrtime.bigint() - started) / 1000 / 20000;
    }
    report.push(`onboard update ${timing.update.toFixed(2)} µs/frame (${measured.update.toFixed(1)} B/frame), holdParked ${timing.hold.toFixed(2)} µs/frame (${measured.hold.toFixed(1)} B/frame), chase update ${timing.chase.toFixed(2)} µs/frame (${measured.chase.toFixed(1)} B/frame)`);
}

console.log(`  ${report.join('\n  ')}`);
console.log('Cockpit camera: eye point, chassis lock, head motion 30/60 Hz, look-to-apex, steering ratio, FOV policy, onboard Hor+, halo column, chase pinned frame for frame, chase holds its distance at speed (W1.1), speed FOV by camera motion with the vertical cap, replay chase at 0.5×/1×/2×, onboard styles, style → head profile and kick gain, cut, bank levelling, jolt, shift kick, tug, head isolation (world share 55% on both paths), column jitter, holdParked, no step at lights out — OK.');

/**
 * The onboard camera as Game drives it, for the allocation probe and the
 * timing: a replayed autopilot lap of Monza ('update'), or the grid hold
 * ('hold'), with chassis buzz on rig._dyn, a shift every second and a
 * tear-off now and then; 'chase' drives the same lap in the chase view.
 * 'leak' is the probe's control.
 *
 * @param {'update'|'hold'|'chase'|'leak'} mode
 * @returns {(i: number) => void}
 */
function probeFrame(mode) {
    const probeData = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
    const probeSim = createSimFromData(probeData);
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const helmet = new THREE.Group();
    helmet.position.copy(HELMET_ANCHOR);
    body.add(helmet);
    const probeRig = { root, body, helmet, _dyn: { heave: 0.5, buzzPitch: 0.5, buzzRoll: 0.5, columnBuzz: 0.5, tyreJitter: 0.5 } };
    const probeCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    const probeHalo = new THREE.Group();
    probeCamera.add(probeHalo);
    const cam = createChaseCamera(probeCamera, probeSim.track, { circuit: circuitFor(probeData.slug), rig: probeRig, halo: probeHalo, steeringWheel: new THREE.Group() });
    cam.setMode(mode === 'chase' ? 'chase' : 'onboard');
    cam.snap(probeSim.state, probeSim.surface);
    const frames = 1200;
    const xs = new Float64Array(frames);
    const zs = new Float64Array(frames);
    const headings = new Float64Array(frames);
    const speeds = new Float64Array(frames);
    const kerbs = new Uint8Array(frames);
    const hints = new Int32Array(frames);
    const input = { steer: 0, throttle: 1, brake: 0 };
    for (let i = 0; i < frames; i++) {
        for (let k = 0; k < 2; k++) probeSim.tick(input);
        input.steer = 0.2 * Math.sin(i / 90);
        const s = probeSim.state;
        xs[i] = s.x;
        zs[i] = s.z;
        headings[i] = s.heading;
        speeds[i] = s.vForward;
        kerbs[i] = i % 150 < 20 ? 1 : 0;
        hints[i] = probeSim.trackIndexHint ?? 0;
    }
    const render = { x: 0.5, z: 0.5, heading: 0.5, vForward: 0.5, vLateral: 0.5, yawRate: 0.5, steer: 0.5 };
    const simView = { surface: { height: 0.5, gradient: 0.5, bank: 0.5 }, trackIndexHint: 0, onKerb: false, offSurface: null };
    const out = { ax: 0.5, ay: 0.5, steerAngle: 0.5, kerbSide: 1 };
    const dyn = probeRig._dyn;
    const kept = new Array(64).fill(null);
    return i => {
        const k = i % frames;
        render.x = xs[k];
        render.z = zs[k];
        render.heading = headings[k];
        render.vForward = speeds[k];
        simView.onKerb = kerbs[k] === 1;
        simView.trackIndexHint = hints[k];
        out.ay = 20 * Math.sin(i / 40);
        root.position.set(render.x, 0, render.z);
        root.rotation.y = render.heading;
        dyn.buzzPitch = 0.0004 * Math.sin(i * 1.7);
        dyn.buzzRoll = 0.0003 * Math.cos(i * 1.3);
        dyn.columnBuzz = 0.001 * Math.sin(i * 2.1);
        if (i % 60 === 0) cam.shiftKick(1, 1 + (i % 7), 1);
        if (i % 500 === 0) cam.nudgeHead('tearOff');
        if (mode === 'hold') {
            cam.holdParked(1 / 60);
        } else {
            cam.update(1 / 60, render, simView, out);
        }
        if (mode === 'leak') kept[i & 63] = { i };
    };
}
