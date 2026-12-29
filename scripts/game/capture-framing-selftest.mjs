/**
 * Portrait capture framing (step 7 W4.13, camera.js): on a portrait canvas the
 * chase's vertical FOV is capped at PORTRAIT_FOV_V_MAX, and
 * setCaptureFraming('story') puts the chase on CAPTURE_CHASE; 'feed' (4:5)
 * films from the live chase (LD-A131 §1 D).
 *   node scripts/game/capture-framing-selftest.mjs
 * CPU only, Monza from public/game-tracks. What it pins:
 *   1. chaseVerticalFov: ≤ PORTRAIT_FOV_V_MAX at 9:16 and 4:5 for every chase FOV;
 *      from 1:1 up bit for bit the W3 formula (written out below); no step
 *      where a window crosses square; never wider than the W3 formula.
 *   2. Through the camera, over a scripted lap at 9:16 and 4:5 under null,
 *      'story' and 'feed': the vertical FOV never exceeds the cap.
 *   3. 16:9, 16:10, 21:9 and 4:3: position, orientation and FOV over a scripted
 *      lap are bit for bit the same with the call never made, with
 *      setCaptureFraming(null) first, and after 'story' then null and a snap.
 *   4. The preset: the car's centre (0.5 m over the road, the TV director's
 *      aim) settles 60–65 % down a 9:16 frame on Monza's main straight,
 *      parked and at 20 m/s up to top speed (CAR.maxSpeed). Under 'feed' a
 *      lap at 4:5 is the live chase's bit for bit.
 *   5. The API: 'story' is the preset, 'feed' and anything else the live
 *      chase; a change in chase is one cut, a repeat none; onboard stores it
 *      for the next chase. `framed` says whether a capture framing was the
 *      last one asked for (8).
 *   6. dt 0 changes nothing: a paused frame (a replay at speed 0) keeps the
 *      pose, orientation and FOV exactly, under every framing; a framing
 *      picked while paused shows on the next dt-0 frame.
 *   7. Corners: on a cornering lap of Monaco, Silverstone and the Red Bull
 *      Ring under 'story' at 9:16 and 'feed' at 4:5, the P26's tyres stay
 *      inside the frame in ≥ 99 % of the frames and its sidepods in all of
 *      them (the chase's lateral lead shrinks in portrait).
 *   8. A clip's strip (clipRecorder.js, its own painter) on those laps at
 *      9:16: under 'story' the car drives through the strip's place above the
 *      reply bar and never through the one under the Story's own bar, which is
 *      why Game asks for that one (E-4); a phone player's live chase hardly
 *      ever touches the first (≤ 3 % of the frames), so there it stays.
 *   9. The same at 4:5 under 'feed', on the laps the game ships (Monaco,
 *      Rodriguez): the car is under the low place in more than a tenth of the
 *      frames, LD-A131 §1 D's line, and never under the top one.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { CAPTURE_CHASE, CHASE_TUNING, PORTRAIT_FOV_V_MAX, chaseVerticalFov, createChaseCamera } from '../../resources/js/game/camera.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { photoBlob } from '../../resources/js/game/clipRecorder.js';
import { CAR } from '../../resources/js/game/physics.js';
import { FRAME_STRIDE, createReplayDriver, createReplayOut } from '../../resources/js/game/replayDriver.js';
import { createSimFromData, decodeFrames } from '../../resources/js/game/sim.js';

const data = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
// One simulation for every camera: the chase only reads its track.
const sim = createSimFromData(data);
const CAP = PORTRAIT_FOV_V_MAX;
/** driveLap's values per frame: position, quaternion, vertical FOV, onboard (1) or chase (0). */
const STRIDE = 9;
const STORY = 9 / 16;
const FEED = 4 / 5;
const LANDSCAPE = [['16:9', 16 / 9], ['16:10', 16 / 10], ['21:9', 21 / 9], ['4:3', 4 / 3]];
/** The car's centre over the road: tvDirector.js aims its shots at car.y + 0.5. */
const CAR_CENTRE_HEIGHT = 0.5;

let checks = 0;
const check = (name, test) => {
    test();
    checks++;
};
const lines = [];

/**
 * W3-final's chase FOV (camera.js l.205–206 and l.220–222 before W4.13),
 * written out so the identity is checked against the formula, not against itself.
 */
function w3ChaseVerticalFov(fovH, aspect, tuning = CHASE_TUNING) {
    const vertical = (h, a) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(h) / 2) / a));
    return Math.min(vertical(fovH, aspect), Math.max(tuning.onboardFovVMax, vertical(tuning.fovHIdle, aspect)));
}

/**
 * The car on the centreline `d` metres into the lap.
 *
 * @returns {{x: number, z: number, heading: number, height: number, bank: number, gradient: number, curvature: number, index: number}}
 */
function carAt(track, d) {
    const u = (((d / track.spacing) % track.count) + track.count) % track.count;
    const i = Math.floor(u);
    const j = (i + 1) % track.count;
    const f = u - i;
    const curv = track.raceCurv ?? track.curvature;
    return {
        x: track.xs[i] + (track.xs[j] - track.xs[i]) * f,
        z: track.zs[i] + (track.zs[j] - track.zs[i]) * f,
        heading: Math.atan2(track.tx[i] + (track.tx[j] - track.tx[i]) * f, track.tz[i] + (track.tz[j] - track.tz[i]) * f),
        height: track.ys[i] + (track.ys[j] - track.ys[i]) * f,
        bank: track.bankSlope[i],
        gradient: track.gradient[i],
        curvature: curv[i],
        index: i,
    };
}

/** One frame's inputs, reused (the camera reads them; the driver writes them). */
function makeInputs(car) {
    const surface = { height: car.height, gradient: car.gradient, bank: car.bank };
    return {
        render: { x: car.x, z: car.z, heading: car.heading, vForward: 0, vLateral: 0, yawRate: 0, steer: 0 },
        surface,
        sim: { surface, trackIndexHint: car.index, onKerb: false, offSurface: null },
        out: { ax: 0, ay: 0, steerAngle: 0, kerbSide: 0 },
    };
}

/** Moves the inputs to `car` at `v` m/s. */
function place(inputs, car, v) {
    const { render, surface } = inputs;
    render.x = car.x;
    render.z = car.z;
    render.heading = car.heading;
    render.vForward = v;
    surface.height = car.height;
    surface.gradient = car.gradient;
    surface.bank = car.bank;
    inputs.sim.trackIndexHint = car.index;
}

function makeChase(aspect) {
    const camera = new THREE.PerspectiveCamera(60, aspect, 0.5, 2200);
    return { camera, chase: createChaseCamera(camera, sim.track, { circuit: sim.circuit }) };
}

/**
 * A scripted lap from a snap at `from` metres: throttle and braking between
 * 30 and 85 m/s, slip and yaw rate in corners, kerbs, gravel, two impacts, a
 * stint onboard, and 30, 60 and 144 Hz frames. Every frame's position,
 * quaternion, vertical FOV and mode, in order (STRIDE values a frame).
 *
 * @param {{camera: THREE.PerspectiveCamera, chase: object}} rig
 * @param {{from?: number, length?: number}} [options]
 * @returns {Float64Array}
 */
function driveLap({ camera, chase }, { from = 0, length = sim.track.length } = {}) {
    const track = sim.track;
    let d = from;
    let v = 0;
    const start = carAt(track, d);
    const inputs = makeInputs(start);
    const { render, sim: simIn, out } = inputs;
    chase.snap(render, inputs.surface);
    const trace = [];
    for (let n = 0; d < from + length; n++) {
        const dt = n % 13 === 0 ? 1 / 30 : n % 7 === 0 ? 1 / 144 : 1 / 60;
        const target = 30 + 55 * (0.5 + 0.5 * Math.cos((2 * Math.PI * (d - from)) / 1500));
        const before = v;
        v = v < target ? Math.min(target, v + 12 * dt) : Math.max(target, v - 35 * dt);
        d += v * dt;
        const car = carAt(track, d);
        place(inputs, car, v);
        render.yawRate = -v * car.curvature;
        render.vLateral = 0.03 * v * Math.sign(car.curvature) * Math.min(1, Math.abs(car.curvature) * 50);
        render.steer = car.curvature * 20;
        simIn.onKerb = n % 400 < 25;
        simIn.offSurface = n % 900 < 15 ? 'gravel' : null;
        out.ax = (v - before) / dt;
        out.ay = v * v * car.curvature;
        out.steerAngle = car.curvature * 3.6;
        out.kerbSide = simIn.onKerb ? 1 : 0;
        if (n === 500) {
            chase.kick(0.6, 1, 0);
        } else if (n === 1500) {
            chase.kickFrom(0.4, car.x + 3, car.z);
        } else if (n === 3000) {
            chase.setMode('onboard');
        } else if (n === 3300) {
            chase.setMode('chase');
        }
        chase.update(dt, render, simIn, out);
        const q = camera.quaternion;
        trace.push(camera.position.x, camera.position.y, camera.position.z, q.x, q.y, q.z, q.w, camera.fov, chase.mode === 'onboard' ? 1 : 0);
    }
    return Float64Array.from(trace);
}

/** Index of the first value that differs (Object.is), or −1. */
function firstDifference(a, b) {
    if (a.length !== b.length) {
        return Math.min(a.length, b.length);
    }
    for (let i = 0; i < a.length; i++) {
        if (!Object.is(a[i], b[i])) {
            return i;
        }
    }
    return -1;
}

/**
 * The P26 from its root (the physics position; +X the driver's left, +Z
 * forward), from its contract: the tyres' outer faces (hub ± width/2, hub z
 * ± radius, at the road and at the tyre's top), and the sidepods as the 2026
 * bodywork envelope's widest plan section, a 715 mm half-width from 1,300 mm
 * behind the front axle to 1,500 mm ahead of the rear one
 * (scripts/game/car/design/regs_layout.py, engine_cover_RV), at game scale.
 *
 * @returns {{tyres: number[][], sidepods: number[][]}}
 */
function carOutline() {
    const car = PADOK_CAR_CONTRACT;
    const tyres = [];
    for (const wheel of Object.values(car.wheels)) {
        const x = Math.sign(wheel.hub[0]) * (Math.abs(wheel.hub[0]) + wheel.width / 2);
        for (const y of [0, 2 * wheel.radius]) {
            for (const dz of [-wheel.radius, wheel.radius]) {
                tyres.push([x, y, wheel.hub[2] + dz]);
            }
        }
    }
    const scale = car.gameScale;
    const frontAxle = car.wheels.fl.hub[2];
    const sidepods = [];
    for (const x of [-0.715 * scale, 0.715 * scale]) {
        for (const y of [0.1, 0.5]) {
            for (const z of [frontAxle - 1.3 * scale, frontAxle - (car.real.wheelbaseMm / 1000 - 1.5) * scale]) {
                sidepods.push([x, y, z]);
            }
        }
    }
    return { tyres, sidepods };
}

const outlinePoint = new THREE.Vector3();
/** The largest |x| or |y| (NDC) of `points` on the car at `car`; Infinity if one is behind the camera. */
function outlineExtent(camera, car, points) {
    const cos = Math.cos(car.heading);
    const sin = Math.sin(car.heading);
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const tanH = tanV * camera.aspect;
    let most = 0;
    for (const [x, y, z] of points) {
        outlinePoint.set(car.x + cos * x + sin * z, car.height + y, car.z - sin * x + cos * z).applyMatrix4(camera.matrixWorldInverse);
        if (outlinePoint.z > -camera.near) {
            return Infinity;
        }
        most = Math.max(most, Math.abs(outlinePoint.x / -outlinePoint.z / tanH), Math.abs(outlinePoint.y / -outlinePoint.z / tanV));
    }
    return most;
}

/**
 * A cornering lap on the centreline from a snap at the start line, 60 Hz:
 * each point's speed at 40 m/s² lateral (CAR.maxSpeed at most) after braking
 * passes at 35 m/s² and throttle passes at 12 m/s²; the heading rate is the
 * yaw rate, no slip. Calls `frame(car)` after each update.
 */
function cornerLap(track, chase, frame) {
    const n = track.count;
    const allowed = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        allowed[i] = Math.min(CAR.maxSpeed, Math.sqrt(40 / Math.max(1e-9, Math.abs(track.curvature[i]))));
    }
    // Twice round each way, so the start line settles too.
    for (let pass = 0; pass < 2; pass++) {
        for (let k = 2 * n - 1; k >= 0; k--) {
            allowed[k % n] = Math.min(allowed[k % n], Math.sqrt(allowed[(k + 1) % n] ** 2 + 2 * 35 * track.spacing));
        }
        for (let k = 0; k < 2 * n; k++) {
            allowed[k % n] = Math.min(allowed[k % n], Math.sqrt(allowed[(k + n - 1) % n] ** 2 + 2 * 12 * track.spacing));
        }
    }
    let car = carAt(track, 0);
    const inputs = makeInputs(car);
    place(inputs, car, allowed[0]);
    chase.snap(inputs.render, inputs.surface);
    let heading = car.heading;
    for (let d = 0; d < track.length; ) {
        const u = d / track.spacing;
        const i = Math.floor(u) % n;
        const v = allowed[i] + (allowed[(i + 1) % n] - allowed[i]) * (u - Math.floor(u));
        d += v / 60;
        car = carAt(track, d);
        place(inputs, car, v);
        let turned = car.heading - heading;
        if (turned > Math.PI) {
            turned -= 2 * Math.PI;
        } else if (turned < -Math.PI) {
            turned += 2 * Math.PI;
        }
        heading = car.heading;
        inputs.render.yawRate = turned * 60;
        chase.update(1 / 60, inputs.render, inputs.sim);
        frame(car);
    }
}

/** Start of Monza's straightest 600 m (least summed |curvature|), metres. */
function straightStart(track) {
    const curv = track.raceCurv ?? track.curvature;
    const span = Math.round(600 / track.spacing);
    let best = 0;
    let bestSum = Infinity;
    for (let i = 0; i < track.count; i++) {
        let sum = 0;
        for (let n = 0; n < span; n++) {
            sum += Math.abs(curv[(i + n) % track.count]);
        }
        if (sum < bestSum) {
            bestSum = sum;
            best = i;
        }
    }
    return best * track.spacing;
}

// ── 1. The formula ─────────────────────────────────────────────────────────
check('chaseVerticalFov: the portrait cap, and bit for bit the W3 formula from 1:1 up', () => {
    const T = CHASE_TUNING;
    assert.equal(CAP, 65);
    const fovs = [T.fovHIdle - T.fovBrake, T.fovHIdle, T.fovHFastMin, T.fovHFast];
    for (let h = 80; h <= 100; h += 0.37) {
        fovs.push(h);
    }
    for (const fovH of fovs) {
        for (const aspect of [STORY, FEED, 390 / 844, 5 / 6]) {
            assert.ok(chaseVerticalFov(fovH, aspect) <= CAP, `${fovH}° at ${aspect.toFixed(4)}: ≤ ${CAP}°`);
        }
        for (const aspect of [1, 1.0000001, 4 / 3, 16 / 10, 16 / 9, 844 / 390, 21 / 9, 2.1]) {
            assert.ok(Object.is(chaseVerticalFov(fovH, aspect), w3ChaseVerticalFov(fovH, aspect)), `${fovH}° at ${aspect.toFixed(4)}: the W3 value`);
        }
        for (let aspect = 0.3; aspect < 1; aspect += 0.0137) {
            assert.ok(chaseVerticalFov(fovH, aspect) <= w3ChaseVerticalFov(fovH, aspect), `${fovH}° at ${aspect.toFixed(4)}: never wider than W3`);
        }
        const below = chaseVerticalFov(fovH, 1 - 1e-9);
        assert.ok(Math.abs(below - chaseVerticalFov(fovH, 1)) < 1e-5, `${fovH}°: no step at 1:1 (${below} vs ${chaseVerticalFov(fovH, 1)})`);
    }
    // Inside the ease the cap opens monotonically towards 1:1.
    let previous = 0;
    for (let aspect = 5 / 6; aspect < 1; aspect += 0.01) {
        const fov = chaseVerticalFov(T.fovHIdle, aspect);
        assert.ok(fov >= previous - 1e-12, `the ease opens towards 1:1 (${aspect.toFixed(3)})`);
        previous = fov;
    }
    lines.push(`9:16 ${w3ChaseVerticalFov(T.fovHIdle, STORY).toFixed(1)}° → ${chaseVerticalFov(T.fovHIdle, STORY)}°, 4:5 ${w3ChaseVerticalFov(T.fovHIdle, FEED).toFixed(1)}° → ${chaseVerticalFov(T.fovHIdle, FEED)}°, 0.9 ${w3ChaseVerticalFov(T.fovHIdle, 0.9).toFixed(1)}° → ${chaseVerticalFov(T.fovHIdle, 0.9).toFixed(1)}° (idle ${T.fovHIdle}° H)`);
});

// ── 2. Through the camera, portrait ───────────────────────────────────────
check('9:16 and 4:5: the chase FOV stays under the cap over a lap, under every framing', () => {
    for (const [label, aspect] of [['9:16', STORY], ['4:5', FEED]]) {
        for (const framing of [null, 'story', 'feed']) {
            const rig = makeChase(aspect);
            rig.chase.setCaptureFraming(framing);
            const trace = driveLap(rig);
            let widest = 0;
            let chaseFrames = 0;
            // The onboard stint keeps its own 73° cap (onboardVerticalFov), untouched by W4.13.
            for (let i = 0; i < trace.length; i += STRIDE) {
                if (trace[i + 8] === 0) {
                    widest = Math.max(widest, trace[i + 7]);
                    chaseFrames++;
                }
            }
            assert.ok(chaseFrames > 1000, `${label} ${framing}: ${chaseFrames} chase frames`);
            assert.ok(widest <= CAP, `${label} ${framing}: ${widest}° ≤ ${CAP}°`);
            rig.chase.dispose();
        }
    }
});

// ── 3. Landscape: the call changes nothing ─────────────────────────────────
check('16:9, 16:10, 21:9, 4:3: a lap is bit for bit the same never called, with null, and after story → null', () => {
    const counts = [];
    for (const [label, aspect] of LANDSCAPE) {
        const never = makeChase(aspect);
        const reference = driveLap(never);

        const withNull = makeChase(aspect);
        const cutBefore = withNull.chase.cut;
        withNull.chase.setCaptureFraming(null);
        assert.equal(withNull.chase.cut, cutBefore, `${label}: null on the live chase is no cut`);
        const nullTrace = driveLap(withNull);
        assert.equal(firstDifference(reference, nullTrace), -1, `${label}: setCaptureFraming(null) changes nothing`);

        // The same 2 s before the lap on both, one of them under 'story': the shake clock matches, the framing does not.
        const plain = makeChase(aspect);
        const framed = makeChase(aspect);
        framed.chase.setCaptureFraming('story');
        const preRoll = { from: sim.track.length / 2, length: 120 };
        const plainPre = driveLap(plain, preRoll);
        const framedPre = driveLap(framed, preRoll);
        assert.ok(firstDifference(plainPre, framedPre) !== -1, `${label}: 'story' does move the camera`);
        framed.chase.setCaptureFraming(null);
        const plainLap = driveLap(plain);
        const framedLap = driveLap(framed);
        assert.equal(firstDifference(plainLap, framedLap), -1, `${label}: after 'story' then null and a snap, the lap is today's`);
        counts.push(`${label} ${reference.length / STRIDE}`);
        for (const rig of [never, withNull, plain, framed]) {
            rig.chase.dispose();
        }
    }
    lines.push(`landscape identity (frames per lap): ${counts.join(', ')}`);
});

// ── 4. The preset's framing ────────────────────────────────────────────────
check("the preset: the car 60–65 % down a 9:16 frame, parked and at speed; 'feed' is the live chase, a lap at 4:5 bit for bit", () => {
    const speeds = [0, 20, 40, 60, 80, CAR.maxSpeed];
    for (const [label, aspect, framing] of [['story 9:16', STORY, 'story'], ['story 4:5', FEED, 'story'], ['live 9:16', STORY, null], ['feed 4:5', FEED, 'feed']]) {
        const from = straightStart(sim.track);
        const shares = [];
        for (const v of speeds) {
            const { camera, chase } = makeChase(aspect);
            chase.setCaptureFraming(framing);
            let d = from;
            const inputs = makeInputs(carAt(sim.track, d));
            place(inputs, carAt(sim.track, d), v);
            chase.snap(inputs.render, inputs.surface);
            for (let n = 0; n < 210; n++) {
                d += v / 60;
                const car = carAt(sim.track, d);
                place(inputs, car, v);
                chase.update(1 / 60, inputs.render, inputs.sim, inputs.out);
            }
            const car = carAt(sim.track, d);
            camera.updateMatrixWorld();
            const centre = new THREE.Vector3(car.x, car.height + CAR_CENTRE_HEIGHT, car.z).project(camera);
            const share = ((1 - centre.y) / 2) * 100;
            shares.push(share);
            assert.ok(Math.abs(centre.x) < 0.05, `${label} at ${v} m/s: the car in the middle (${centre.x.toFixed(3)})`);
            if (framing === 'story') {
                assert.ok(share >= 60 && share <= 65, `${label} at ${v} m/s: the car's centre ${share.toFixed(2)} % down the frame`);
            }
            chase.dispose();
        }
        lines.push(`${label}: car centre ${shares.map((share) => share.toFixed(1)).join('/')} % down at ${speeds.join('/')} m/s`);
    }
    for (const aspect of [FEED, STORY]) {
        const [live, feed] = [makeChase(aspect), makeChase(aspect)];
        feed.chase.setCaptureFraming('feed');
        assert.equal(firstDifference(driveLap(live), driveLap(feed)), -1, `'feed' at ${aspect.toFixed(4)}: the live chase, bit for bit`);
        live.chase.dispose();
        feed.chase.dispose();
    }
    // Snapped, the preset is exactly CAPTURE_CHASE's distance and height.
    const { camera, chase } = makeChase(STORY);
    chase.setCaptureFraming('story');
    const car = carAt(sim.track, straightStart(sim.track));
    const inputs = makeInputs(car);
    chase.snap(inputs.render, inputs.surface);
    assert.ok(Math.abs(Math.hypot(camera.position.x - car.x, camera.position.z - car.z) - CAPTURE_CHASE.distance) < 1e-9);
    assert.ok(Math.abs(camera.position.y - (car.height + CAPTURE_CHASE.height)) < 1e-9);
    chase.dispose();
});

// ── 5. The API ─────────────────────────────────────────────────────────────
check("setCaptureFraming: 'story' is the preset, 'feed' and anything else the live chase; a change in chase is one cut", () => {
    const { camera, chase } = makeChase(STORY);
    assert.equal(chase.framed, false, 'no capture at first');
    const car = carAt(sim.track, straightStart(sim.track));
    const inputs = makeInputs(car);
    // Each step, then a snap: the distance the chase opens at says which framing holds.
    const live = CHASE_TUNING.distance;
    const preset = CAPTURE_CHASE.distance;
    const steps = [['story', preset, 1], ['story', preset, 0], ['feed', live, 1], ['bogus', live, 0], [undefined, live, 0], ['feed', live, 0], ['story', preset, 1], [null, live, 1]];
    for (const [asked, distance, cuts] of steps) {
        const before = chase.cut;
        chase.setCaptureFraming(asked);
        assert.equal(chase.cut - before, cuts, `${String(asked)}: ${cuts} cut(s)`);
        assert.equal(chase.framed, asked === 'story' || asked === 'feed', `${String(asked)}: framed`);
        chase.snap(inputs.render, inputs.surface);
        const behind = Math.hypot(camera.position.x - car.x, camera.position.z - car.z);
        assert.ok(Math.abs(behind - distance) < 1e-9, `${String(asked)}: opens ${behind.toFixed(3)} m behind (${distance})`);
    }
    // Onboard: stored, no cut, the view untouched; back in chase the snap opens at the preset.
    chase.setMode('onboard');
    chase.snap(inputs.render, inputs.surface);
    const onboardAt = camera.position.clone();
    const before = chase.cut;
    chase.setCaptureFraming('story');
    assert.equal(chase.cut, before, 'onboard: no cut');
    chase.update(1 / 60, inputs.render, inputs.sim, inputs.out);
    assert.ok(camera.position.distanceTo(onboardAt) < 0.05, 'onboard keeps its eye');
    chase.setMode('chase');
    chase.snap(inputs.render, inputs.surface);
    assert.ok(Math.abs(Math.hypot(camera.position.x - car.x, camera.position.z - car.z) - CAPTURE_CHASE.distance) < 1e-9, 'the chase opens on the preset');
    chase.dispose();
});

// ── 6. dt 0 ───────────────────────────────────────────────────────────────
check('dt 0 changes nothing, under every framing; a framing picked while paused shows at once', () => {
    for (const [label, aspect] of [['9:16', STORY], ['4:5', FEED], ['16:9', 16 / 9]]) {
        for (const framing of [null, 'story', 'feed']) {
            const rig = makeChase(aspect);
            rig.chase.setCaptureFraming(framing);
            driveLap(rig, { from: 900, length: 600 });
            const { camera, chase } = rig;
            // Paused where the lap stopped: the same car, dt 0, with and without the sim's out (a replay passes its car).
            const car = carAt(sim.track, 1500);
            const inputs = makeInputs(car);
            place(inputs, car, 55);
            chase.update(1 / 60, inputs.render, inputs.sim, inputs.out);
            const pose = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov];
            for (let n = 0; n < 30; n++) {
                chase.update(0, inputs.render, inputs.sim, n % 2 === 0 ? inputs.out : inputs.render);
                const now = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov];
                assert.equal(firstDifference(pose, now), -1, `${label} ${framing}: paused frame ${n} moved`);
            }
            // Picked while paused: the next dt-0 frame opens on it, and the frames after hold it.
            const next = framing === 'story' ? null : 'story';
            chase.setCaptureFraming(next);
            chase.update(0, inputs.render, inputs.sim, inputs.out);
            const behind = Math.hypot(camera.position.x - car.x, camera.position.z - car.z);
            const opened = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov];
            assert.ok(firstDifference(pose, opened) !== -1, `${label} ${framing} → ${next}: shows while paused`);
            const designed = next === null ? CHASE_TUNING.distance : CAPTURE_CHASE.distance;
            assert.ok(behind > designed && behind < designed + 6, `${label} → ${next}: ${behind.toFixed(2)} m behind`);
            chase.update(0, inputs.render, inputs.sim, inputs.out);
            assert.equal(firstDifference(opened, [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov]), -1, `${label} → ${next}: then holds`);
            chase.dispose();
        }
    }
});

// ── 7. Corners ─────────────────────────────────────────────────────────────
check("corners: under 'story' at 9:16 and 'feed' at 4:5 the tyres stay in the frame in ≥ 99 % of a lap, the sidepods in all of it", () => {
    const { tyres, sidepods } = carOutline();
    for (const slug of ['monaco', 'silverstone', 'red_bull_ring']) {
        const lapSim = createSimFromData(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')));
        const row = [];
        for (const [label, aspect, framing] of [['story 9:16', STORY, 'story'], ['feed 4:5', FEED, 'feed']]) {
            const camera = new THREE.PerspectiveCamera(60, aspect, 0.5, 2200);
            const chase = createChaseCamera(camera, lapSim.track, { circuit: lapSim.circuit });
            chase.setCaptureFraming(framing);
            let frames = 0;
            let tyresOut = 0;
            let sidepodsOut = 0;
            let worst = 0;
            cornerLap(lapSim.track, chase, (car) => {
                camera.updateMatrixWorld();
                const extent = outlineExtent(camera, car, tyres);
                frames++;
                worst = Math.max(worst, extent);
                tyresOut += extent > 1 ? 1 : 0;
                sidepodsOut += outlineExtent(camera, car, sidepods) > 1 ? 1 : 0;
            });
            chase.dispose();
            assert.ok(frames > 3000, `${slug} ${label}: ${frames} frames`);
            assert.ok(tyresOut <= 0.01 * frames, `${slug} ${label}: a tyre out of the frame in ${tyresOut} of ${frames} frames`);
            assert.equal(sidepodsOut, 0, `${slug} ${label}: a sidepod out of the frame in ${sidepodsOut} frames`);
            row.push(`${label} ${((100 * tyresOut) / frames).toFixed(2)} % (widest ${worst.toFixed(2)})`);
        }
        lines.push(`${slug}: tyre out of the frame ${row.join(', ')}; sidepods never`);
    }
});

// ── 8. A clip's strip ──────────────────────────────────────────────────────
/** Where the strip hangs in a 1080 px wide frame, as clipRecorder.js's painter draws it: [top, bottom], shares of the height. */
function stripPlace(top, frameHeight = 1920) {
    const panels = [];
    const context = new Proxy({}, {
        get: (target, name) => (name === 'drawImage' ? (image, x, y) => panels.push([y, y + image.height]) : name === 'measureText' ? () => ({ width: 10 }) : () => {}),
        set: () => true,
    });
    const canvas = (width, height) => ({ width, height, getContext: () => context, toBlob() {} });
    const previous = globalThis.document;
    globalThis.document = { createElement: () => canvas(0, 0) };
    try {
        void photoBlob(canvas(1080, frameHeight), { name: null, sectors: [], clock: () => ({ lapMs: 1, top }) });
    } finally {
        globalThis.document = previous;
    }
    // The frame first, then the strip.
    assert.equal(panels.length, 2);
    return panels[1].map((y) => y / frameHeight);
}

/** How far down the frame the highest and the lowest of `points` on the car at `car` stand, shares of the height. */
function reachDown(camera, car, points) {
    const cos = Math.cos(car.heading);
    const sin = Math.sin(car.heading);
    const shares = points.map(([x, y, z]) => (1 - outlinePoint.set(car.x + cos * x + sin * z, car.height + y, car.z - sin * x + cos * z).project(camera).y) / 2);
    return [Math.min(...shares), Math.max(...shares)];
}

/** Whether the car, from its highest to its lowest point in the frame, meets the strip's place. */
const under = (reach, place) => reach[1] > place[0] && reach[0] < place[1];

check("a clip's strip at 9:16: under 'story' the car drives through its place above the reply bar, never through the one under the Story's bar; the live chase keeps clear of the first", () => {
    const { tyres } = carOutline();
    const [low, high] = [stripPlace(false), stripPlace(true)];
    for (const slug of ['monaco', 'silverstone', 'red_bull_ring']) {
        const lapSim = createSimFromData(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')));
        const row = [];
        for (const framing of ['story', null]) {
            const camera = new THREE.PerspectiveCamera(60, STORY, 0.5, 2200);
            const chase = createChaseCamera(camera, lapSim.track, { circuit: lapSim.circuit });
            chase.setCaptureFraming(framing);
            let frames = 0;
            let atLow = 0;
            let atHigh = 0;
            cornerLap(lapSim.track, chase, (car) => {
                camera.updateMatrixWorld();
                // The tyres are the car's lowest points in the frame, the airbox its highest.
                const reach = reachDown(camera, car, [...tyres, [0, 1, 0]]);
                frames++;
                atLow += under(reach, low) ? 1 : 0;
                atHigh += under(reach, high) ? 1 : 0;
            });
            chase.dispose();
            assert.equal(atHigh, 0, `${slug} ${framing}: the car under the strip at the top in ${atHigh} frames`);
            if (framing === 'story') {
                assert.ok(atLow > 0.2 * frames, `${slug}: under 'story' the car reaches the low place in ${atLow} of ${frames} frames`);
            } else {
                assert.ok(atLow <= 0.03 * frames, `${slug}: the live chase reaches it in ${atLow} of ${frames} frames`);
            }
            row.push(`${framing ?? 'live'} ${((100 * atLow) / frames).toFixed(0)} %`);
        }
        lines.push(`${slug}: the car under a clip's strip above the reply bar ${row.join(', ')}; under the Story's bar never`);
    }
});

check("a clip's strip at 4:5 under 'feed', on the laps the game ships: the car is under its low place in more than a tenth of the frames, never under the one at the top", () => {
    const points = [...carOutline().tyres, [0, 1, 0]];
    const [low, high] = [stripPlace(false, 1350), stripPlace(true, 1350)];
    for (const slug of ['monaco', 'rodriguez']) {
        const { track, circuit } = createSimFromData(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')));
        const lap = decodeFrames(JSON.parse(readFileSync(`public/game-ghosts/${slug}.json`, 'utf8')).frames);
        const camera = new THREE.PerspectiveCamera(60, FEED, 0.5, 2200);
        const chase = createChaseCamera(camera, track, { circuit });
        chase.setCaptureFraming('feed');
        // As tvDirector.js films a replay from the chase, at a capture clip's 30 fps.
        const driver = createReplayDriver(track, circuit);
        const car = createReplayOut();
        driver.sample(lap, 0, car);
        chase.snap(car, car.surface);
        let [frames, atLow, atHigh] = [0, 0, 0];
        for (let t = 2; t < lap.length / FRAME_STRIDE - 1; t += 2) {
            driver.sample(lap, t, car);
            chase.update(1 / 30, car, car, car, 'chase');
            camera.updateMatrixWorld();
            const reach = reachDown(camera, { x: car.x, z: car.z, heading: car.heading, height: car.y }, points);
            frames++;
            atLow += under(reach, low) ? 1 : 0;
            atHigh += under(reach, high) ? 1 : 0;
        }
        chase.dispose();
        assert.equal(atHigh, 0, `${slug}: the car under the strip at the top in ${atHigh} frames`);
        assert.ok(atLow > 0.1 * frames, `${slug}: under the low place in ${atLow} of ${frames} frames`);
        lines.push(`${slug}, the shipped lap at 4:5: the car under a clip's strip in its low place ${((100 * atLow) / frames).toFixed(0)} %; at the top never`);
    }
});

for (const line of lines) {
    console.log(`  ${line}`);
}
console.log(`Capture framing (W4.13): ${checks} checks — the portrait cap, landscape bit for bit, the preset's car 60–65 %, the API, dt 0, corners, a clip's strip — OK.`);
