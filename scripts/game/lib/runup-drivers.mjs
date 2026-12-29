/**
 * Scripted wrong-way run-ups against the solo spawn (sim.js SOLO_RUNUP),
 * for solo-spawn-selftest.mjs and make-fixture.mjs.
 *
 * The exploit they reproduce: there is no reverse gear, but a tight U-turn
 * on the asphalt is enough. Stop at the edge, turn round at full lock, drive
 * the wrong way, turn round again and cross the line with a flying start.
 * Everything goes through Simulation.tick like a real client's input, so the
 * trace is exactly what a cheater would post.
 *
 * Variants:
 *   - from the spawn: turn round at once, drive back to wrongWayIndex;
 *   - after the line: first cross the line (arming a valid lap), drive
 *     afterLinePoints into the lap, turn round, drive back across the line
 *     to wrongWayIndex, turn round and come back.
 *
 * The steering math here (Math.atan2) is the DRIVER's, i.e. input
 * generation; the sim itself never sees it.
 */

import { driveAutopilot, resetAutopilotDriver } from '../../../resources/js/game/autopilot.js';

const wrapAngle = (a) => {
    let angle = a;
    while (angle > Math.PI) {
        angle -= 2 * Math.PI;
    }
    while (angle < -Math.PI) {
        angle += 2 * Math.PI;
    }
    return angle;
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

/**
 * @param {object} sim a Simulation already reset on its solo spawn
 * @param {{wrongWayIndex: number, afterLinePoints?: number|null, pace?: number}} plan
 * @returns {{drive: (input: object) => void, phase: () => string}}
 */
export function createUturnRunupDriver(sim, { wrongWayIndex, afterLinePoints = null, pace = 1 }) {
    const t = sim.track;
    const n = t.count;
    let phase = afterLinePoints === null ? 'edge1' : 'out';
    resetAutopilotDriver(sim);

    const holdSpeed = (input, target) => {
        const v = sim.state.vForward;
        input.throttle = v < target ? 1 : 0;
        input.brake = v > target + 1.5 ? 1 : 0;
    };

    const drive = (input) => {
        const i = sim.trackIndexHint ?? 0;
        const heading = sim.state.heading;
        const lateral = (sim.state.x - t.xs[i]) * t.nx[i] + (sim.state.z - t.zs[i]) * t.nz[i];
        const forward = Math.atan2(t.tx[i], t.tz[i]);
        const reverse = Math.atan2(-t.tx[i], -t.tz[i]);

        if (phase === 'out') {
            driveAutopilot(sim, input, { pace });
            if (sim.phase === 'flying' && i >= afterLinePoints && i < n / 2) {
                phase = 'brake1';
            }
            return;
        }
        if (phase === 'brake1') {
            // Slow to a crawl on the line the autopilot holds, then pull over.
            driveAutopilot(sim, input, { pace });
            input.throttle = 0;
            input.brake = 1;
            if (sim.state.vForward < 3.5) {
                phase = 'edge1';
            }
            return;
        }
        if (phase === 'edge1' || phase === 'edge2') {
            // Pull over to the right-hand edge (in the travel direction).
            const wrongWay = phase === 'edge2';
            const j = (((i + (wrongWay ? -3 : 3)) % n) + n) % n;
            const offset = (wrongWay ? -1 : 1) * (t.halfWidths[j] - 0.9);
            const desired = Math.atan2(t.xs[j] + t.nx[j] * offset - sim.state.x, t.zs[j] + t.nz[j] * offset - sim.state.z);
            input.steer = clamp(wrapAngle(desired - heading) * 2.5, -1, 1);
            holdSpeed(input, 2.5);
            if ((wrongWay ? -lateral : lateral) > t.halfWidths[i] - 1.3) {
                phase = wrongWay ? 'stop2' : 'stop1';
            }
            return;
        }
        if (phase === 'stop1' || phase === 'stop2') {
            input.steer = 1;
            input.throttle = 0;
            input.brake = 1;
            if (sim.state.vForward < 0.05 && sim.state.steer > 0.99) {
                phase = phase === 'stop1' ? 'turn1' : 'turn2';
            }
            return;
        }
        if (phase === 'turn1' || phase === 'turn2') {
            input.steer = 1;
            holdSpeed(input, 0.8);
            if (Math.abs(wrapAngle((phase === 'turn1' ? reverse : forward) - heading)) < 0.3) {
                if (phase === 'turn1') {
                    phase = 'wrong';
                } else {
                    phase = 'forward';
                    resetAutopilotDriver(sim);
                }
            }
            return;
        }
        if (phase === 'wrong') {
            const j = (((i - 5) % n) + n) % n;
            const desired = Math.atan2(t.xs[j] - sim.state.x, t.zs[j] - sim.state.z);
            input.steer = clamp(wrapAngle(desired - heading) * 2.5, -1, 1);
            holdSpeed(input, 15);
            // Points still to go back to wrongWayIndex (0, or past it: > n/2).
            const ahead = (((i - wrongWayIndex) % n) + n) % n;
            if (ahead === 0 || ahead > n / 2) {
                phase = 'slow';
            }
            return;
        }
        if (phase === 'slow') {
            input.steer = 0;
            input.throttle = 0;
            input.brake = 1;
            if (sim.state.vForward < 3.5) {
                phase = 'edge2';
            }
            return;
        }
        driveAutopilot(sim, input, { pace });
    };

    return { drive, phase: () => phase };
}

/**
 * Drives a solo run to its first finished lap.
 *
 * @param {object} sim a Simulation already reset on its solo spawn
 * @param {(input: object) => void} drive
 * @param {number} [maxTicks]
 * @returns {{finished: object|null, lineSpeed: number|null}} lineSpeed at the
 *          last arm
 */
export function driveToFinish(sim, drive, maxTicks = 20 * 60 * 120) {
    const input = { steer: 0, throttle: 0, brake: 0 };
    let finished = null;
    let lineSpeed = null;
    for (let tick = 0; tick < maxTicks && !finished; tick++) {
        drive(input);
        const before = sim.phase;
        const event = sim.tick(input);
        if (before === 'formation' && sim.phase === 'flying') {
            lineSpeed = sim.state.vForward; // the last arm's
        }
        if (event?.type === 'finished') {
            finished = event;
        }
    }

    return { finished, lineSpeed };
}

/**
 * Stuck recoveries as a free walk backwards: drive off the left edge at a
 * crawl until stuck; the 3-2-1 recovery puts the car back 25 m before the
 * last on-track point, facing forward. Repeat until behindMetres behind the
 * spawn, then drive a flying lap. Each cycle nets ~12–16 m backwards without
 * a metre driven the wrong way, so only SOLO_RUNUP.behindMetres catches it.
 *
 * With cycles = 1 and aheadMetres > 35 it is the honest case instead: one
 * stuck recovery on the way to the line, which must not cost the lap.
 *
 * @param {object} sim a Simulation already reset on its solo spawn
 * @param {{behindMetres?: number, aheadMetres?: number, cycles?: number, pace?: number}} plan
 * @returns {{drive: (input: object) => void, phase: () => string, recoveries: () => number}}
 */
export function createRecoveryWalkDriver(sim, { behindMetres = 0, aheadMetres = 0, cycles = Infinity, pace = 1 }) {
    const t = sim.track;
    const n = t.count;
    const spawn = sim.spawnIndex;
    let phase = aheadMetres > 0 ? 'approach' : 'walk';
    let recoveries = 0;
    resetAutopilotDriver(sim);

    const drive = (input) => {
        const i = sim.trackIndexHint ?? spawn;
        const ahead = (((i - spawn) % n) + n) % n;
        const behind = (((spawn - i) % n) + n) % n;

        if (phase === 'approach') {
            driveAutopilot(sim, input, { pace: 0.6 });
            if (ahead * t.spacing >= aheadMetres && ahead < n / 2) {
                phase = 'walk';
            }
            return;
        }
        if (phase === 'walk') {
            if (sim.recovering) {
                recoveries++;
                phase = 'stuck';
                return;
            }
            // Off the left edge at a crawl (+steer moves the car to −lateral).
            const lateral = (sim.state.x - t.xs[i]) * t.nx[i] + (sim.state.z - t.zs[i]) * t.nz[i];
            const target = -(t.halfWidths[i] + 6);
            input.steer = clamp((lateral - target) * 0.08 - sim.state.yawRate * 0.3, -1, 1);
            input.throttle = sim.state.vForward < 6 ? 1 : 0;
            input.brake = sim.state.vForward > 9 ? 1 : 0;
            return;
        }
        if (phase === 'stuck') {
            input.steer = 0;
            input.throttle = 0;
            input.brake = 0;
            if (!sim.recovering) {
                const walked = behind < n / 2 && behind * t.spacing >= behindMetres;
                if (recoveries >= cycles || walked) {
                    phase = 'go';
                    resetAutopilotDriver(sim);
                } else {
                    phase = 'walk';
                }
            }
            return;
        }
        driveAutopilot(sim, input, { pace });
    };

    return { drive, phase: () => phase, recoveries: () => recoveries };
}
