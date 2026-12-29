/**
 * The cockpit.update allocation probe (cockpit-selftest.mjs), in a module of
 * its own: it imports only what the cockpit needs, so the child process that
 * measures it compiles nothing but the code under test. Run from the
 * selftest's own file, the readings carried that file's JIT context (its
 * hundreds of checks and closures): 'bare' read 65 B/frame on most runs and
 * 81 on some, on identical code, while here it reads ~0 on every run
 * (final-review perf note, 2026-09-25).
 *
 *   node --no-maglev --expose-gc scripts/game/lib/cockpit-allocation-probe.mjs --allocation-probe <mode>
 *
 * Modes (cockpit.update as Game drives it once it feeds events, plan v2
 * §4.9, hung from a view camera as camera.js poses it):
 * - 'rest': nothing happening (the idle tear-off gesture, OT armed);
 * - 'leak': 'rest' plus one object kept per frame (the control);
 * - 'bare': 'rest' with the lighting pass (materials.update) stubbed out:
 *   the display, the actions, the wheel, the hands and the framing;
 * - 'anim': 'rest' with a shift every 13 frames, alternating paddles, so a
 *   paddle is moving on 12 frames of 13 (X21's update ranges).
 */

import * as THREE from 'three';
import { CHASE_TUNING } from '../../../resources/js/game/camera.js';
import { createCockpit } from '../../../resources/js/game/cockpit.js';
import { createCockpitEvents } from '../../../resources/js/game/cockpitEvents.js';
import { ONBOARD_EYE } from '../../../resources/js/game/cockpitFraming.js';
import { createGesture } from '../../../resources/js/game/visorTimeline.js';
import { ALLOCATION_PROBE_FLAG, reportAllocations } from './allocation-probe.mjs';

export const COCKPIT_PROBE_MODES = Object.freeze(['rest', 'bare', 'anim', 'leak']);

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeCockpit(process.argv[3]));
    process.exit(0);
}

/**
 * @param {string} mode  One of COCKPIT_PROBE_MODES
 * @returns {(i: number) => void}
 */
function probeCockpit(mode) {
    if (!COCKPIT_PROBE_MODES.includes(mode)) {
        throw new Error(`unknown cockpit probe mode ${mode}`);
    }
    const events = createCockpitEvents();
    const overtake = { available: true, active: false, charge: 0.5 };
    const frame = {
        speedKph: 150, gear: 4, rpm: 10000, upshiftRpm: 11900, manual: false, limiter: false, aspect: 16 / 9, fov: 55,
        hasModel: true, gLong: 2, gLat: 0, launch: false, night: 0, bloom: false, hdr: false, overtake, lapLabel: null, delta: null,
        framing: 'full', ers: null, events, time: 0, speedMs: 42, throttle: 1, brake: 0, shiftEta: -1, launchLit: 0, radio: 0,
        flagYellow: 0, flagBlue: 0, flagOnset: 0, attackBehind: 0, replay: false, reducedMotion: false,
    };
    const cockpit = createCockpit({ lowPower: false });
    const camera = new THREE.PerspectiveCamera(frame.fov, frame.aspect, 0.045, 2000);
    const pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
    camera.add(cockpit.group);
    cockpit.group.quaternion.copy(pitch);
    cockpit.group.position.set(ONBOARD_EYE.side, -ONBOARD_EYE.lift, ONBOARD_EYE.forward).applyQuaternion(pitch);
    camera.updateMatrixWorld(true);
    cockpit.setTearOff(createGesture());
    if (mode === 'bare') {
        cockpit.materials.update = () => {};
    }
    // The renderer empties the update ranges after each upload. One closure
    // per mode: code a mode never runs still changes how V8 compiles the
    // loop (a branch-heavy closure measured ~16 B/frame of its own).
    const body = cockpit.group.getObjectByName('cockpit-wheel-body').geometry.attributes.position;
    if (mode === 'anim') {
        const shift = events.shift;
        return (i) => {
            frame.time = i / 60;
            if (i % 13 === 0) {
                shift.seq++;
                shift.time = frame.time;
                shift.dir = (i & 1) === 1 ? 1 : -1;
            }
            cockpit.update(frame, 1 / 60);
            body.clearUpdateRanges();
        };
    }
    if (mode === 'leak') {
        const kept = new Array(64).fill(null);
        return (i) => {
            frame.time = i / 60;
            cockpit.update(frame, 1 / 60);
            body.clearUpdateRanges();
            kept[i & 63] = { i };
        };
    }
    return (i) => {
        frame.time = i / 60;
        cockpit.update(frame, 1 / 60);
        body.clearUpdateRanges();
    };
}
