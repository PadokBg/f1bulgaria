/**
 * The recipe of car-rig-baseline.json (living cockpit CHASSIS, step 1): the
 * scripted 60 s drive the fixture was recorded from on 2026-09-24, with the
 * car.js of before the dyn.life refactor. car-rig-selftest and
 * car-life-selftest replay it and compare. Change it and the fixture no
 * longer proves anything: record a new one only from a car.js whose rig
 * without dyn.life is known to be right.
 */

/**
 * The car-rig baseline's scripted drive: 60 s over the integrated path (dyn
 * with the sim's `out`) at 60, 30 and 144 Hz, a reset snap (dt 1), a
 * replay-like stretch (dyn without `out`) and the legacy path (no dyn), every
 * input fractional and none of them carrying `life`. Calls
 * `sample(frame)` after each updateCarRig.
 *
 * @param {object} rig
 * @param {Function} update  updateCarRig
 * @param {(frame: number) => void} sample
 * @param {object|null} [life]  dyn.life for the dyn segments (null: the baseline)
 * @returns {number} Frames driven
 */
export function baselineDrive(rig, update, sample, life = null) {
    const SEGMENTS = [[20, 60, 'dyn'], [8, 30, 'dyn'], [6, 144, 'dyn'], [4, 60, 'replay'], [12, 60, 'legacy'], [10, 60, 'dyn']];
    const out = { steerAngle: 0, lockF: 0, lockR: 0, spin: 0 };
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0, out };
    const bare = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: 0, slip: 0, steer: 0 };
    const surface = { height: 0, gradient: 0, bank: 0 };
    const dyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, rumble: 0, kerbSide: 0, lockF: 0, lockR: 0, spin: 0 };
    const replayDyn = { gLong: 0, gLat: 0 };
    if (life !== null) {
        dyn.life = life;
        replayDyn.life = life;
    }
    let t = 0;
    let frame = 0;
    for (const [seconds, hz, mode] of SEGMENTS) {
        const frames = Math.round(seconds * hz);
        for (let i = 0; i < frames; i++) {
            // The last segment opens on a reset snap (updateCarRig with dt 1, as #gridPlayer calls it).
            const dt = mode === 'dyn' && t >= 49.9 && i === 0 ? 1 : 1 / hz;
            t += 1 / hz;
            const s = mode === 'replay' ? bare : state;
            s.x = 30 * Math.sin(0.05 * t);
            s.z = 12 * t;
            s.heading = 0.3 * Math.sin(0.07 * t);
            s.vForward = Math.max(0, 48 + 44 * Math.sin(0.19 * t + 0.3) + 6 * Math.sin(1.7 * t));
            s.vLateral = 0.8 * Math.sin(0.9 * t);
            s.yawRate = 0.35 * Math.sin(0.53 * t);
            s.slip = 0.06 + 0.05 * Math.sin(0.9 * t);
            s.steer = 0.6 * Math.sin(0.47 * t);
            out.steerAngle = 0.35 * Math.sin(0.47 * t);
            out.lockF = Math.sin(0.31 * t) > 0.93 ? 0.8 : 0.1 * Math.abs(Math.sin(t));
            out.lockR = Math.sin(0.27 * t) > 0.95 ? 0.5 : 0;
            out.spin = Math.max(0, 0.3 * Math.sin(0.61 * t) - 0.1);
            surface.height = 0.5 * Math.sin(0.05 * t);
            // Discrete, as the track's per-point gradient is.
            surface.gradient = 0.02 * Math.round(3 * Math.sin(0.13 * t));
            surface.bank = 0.05 * Math.sin(0.07 * t);
            dyn.gLong = -38 * Math.sin(0.8 * t) + 3 * Math.sin(5.1 * t);
            dyn.gLat = 32 * Math.sin(0.53 * t);
            dyn.brake = Math.max(0, Math.sin(0.8 * t));
            dyn.throttle = Math.max(0, -Math.sin(0.8 * t));
            const kerb = Math.sin(0.37 * t) > 0.8;
            dyn.rumble = kerb ? 0.004 * Math.sin(40 * t) : 0;
            dyn.kerbSide = kerb ? (Math.sin(0.11 * t) > 0 ? 1 : -1) : 0;
            dyn.lockF = out.lockF;
            dyn.lockR = out.lockR;
            dyn.spin = out.spin;
            replayDyn.gLong = dyn.gLong;
            replayDyn.gLat = dyn.gLat;
            update(rig, s, surface, dt, mode === 'legacy' ? null : mode === 'replay' ? replayDyn : dyn);
            sample(frame++);
        }
    }
    return frame;
}
