/**
 * The TV director's car-mounted shots (car wave 5, plan W5-8 / W5-10) and the
 * clip recorder's own module (W5-11), on a synthetic stadium track (two
 * 1.5 km straights, two 120 m-radius corners) with a real procedural rig whose
 * root hangs under a tilted, offset parent (so the body's world matrix is no
 * plain yaw) and whose descriptors carry the „Падок P26" contract's
 * `anchors.cams`:
 *
 * - SHOT_CYCLE, CAR_SHOTS, CAR_SHOT, SIGHT (tcam alone: the pos1 pod read as
 *   a featureless deck; no rear car shot: a replay has nothing behind the
 *   car; step 6: no nose shot, its slot is a 'low' shot); the tcam post sits
 *   exactly where a 'post' would (16 m beyond the edge, 7 m up), 'low' on the
 *   outside at 2.2 m.
 * - A car shot: the camera at the anchor through the body's world matrix
 *   (1e-6, against a matrix chain built here), looking along the anchor's
 *   axis, up = the body's Y (the camera's X axis is square to it: the shot
 *   rolls with the car), near CAR_SHOT.near, the anchor's horizontal 70° as a
 *   vertical FOV (16:9 → 43.0°, 4:3 → 55.4°, 21:9 → 33.4°; 32:9 and a
 *   portrait phone hit the 30° / 80° clamps), shot.fov = camera.fov, type
 *   'tcam'; start() restarts the anchors' turn.
 * - A tcam post off the car (car shots off, cams null, no rig, the car below
 *   minSpeed at the cut) films from its tower where the line of sight placed
 *   it, else from the heli (step 6: placed blind it put 82% of a
 *   reduced-motion replay on posts, many of them in trees).
 * - Line of sight (step 6): a 'post' or 'low' lens in a tree crown or a
 *   building, or seeing its road through one, moves to the other side, then
 *   (r2) to the 10 m and 6 m lines and 20 / 40 m along the track (PLACE), and
 *   only blocked everywhere is the heli; no heli within PLACE.heliGap slots of
 *   another; a hill (groundHeight) blocks a sight line too; an OSM stand is
 *   its ring, not its bounding circle; an open track keeps every post where
 *   it was.
 * - The low lens zooms like a post up to 65°: a 1 m car is 4 px or more at
 *   540p in every low frame.
 * - A post gap of more than 400 m (a grandstand over a stretch of straight,
 *   at several places so car posts border it): no post the hold rules would
 *   drop is ever chosen (it re-cut every frame for seconds on 12 of 24
 *   circuits, and on a car post swapped the anchor at the frame rate): the
 *   heli films across the gap for 2 s at least, cutSerial never advances on
 *   two consecutive frames, every car shot keeps one body-space camera
 *   position and lasts 1 s at least.
 * - cutSerial +1 on the frame a car shot starts and constant through it; the
 *   decision holds for the whole shot (the car slowing below minSpeed
 *   mid-shot keeps it on the car).
 * - The external near (0.5) and the world up come back on the next trackside
 *   shot, stop(), setCamera() (before the chase camera takes over) and
 *   setCarShots(false) mid-shot (a cut to trackside at the next frame).
 *   director.onCar (Game's "the camera moves with the car") is true on exactly
 *   the car-shot frames and false after each of those.
 * - No car shot with setCarShots(false), with cams null, without a rig, or
 *   below minSpeed at the cut: the car posts are plain 'tv' post shots.
 * - finishShot's Doppler: shot.closing is the change of shot.distance over
 *   the frame inside a shot and 0 on the frame of a cut.
 * - A replay that ends (loop: false) during a car shot opens parc fermé at its
 *   own 40° with the external near and the world up.
 * - Allocation, 10,000 director updates per chunk held in each shot type, in
 *   a child whose young generation is pinned at 64 MB so no scavenge lands
 *   inside a chunk (the child counts them; any is a failed probe). With the
 *   default, growing new space a chunk that allocates more than the space
 *   holds reads modulo its size: 435 B/frame read as 15.7 (2026-10-08). The
 *   replay frame's shared part (replayDriver.sample + applyToRig +
 *   updateDrivetrain, wave 4) is measured alone as the 'prologue' control: a
 *   car shot frame adds under 12 B to it (less than one boxed double: the
 *   cuts' amortised cost only), every trackside shot costs more than a car
 *   shot, and the wave-4 numbers are pinned against a regression (prologue
 *   <= 300 B, trackside <= prologue + 100 B).
 * - clipRecorder.recordClip resolves null without MediaRecorder.
 * - Step 7 W2.2, the director as a chunk of its own: tvDirector.js imports
 *   only three, ./drivetrain.js and ./replayDriver.js (Game.js holds all
 *   three statically, so the chunk carries the director alone) and nothing
 *   dynamically; its exports are exactly createTvDirector and the constants
 *   above; the API has every member Game.js reads on it. Before its first
 *   start() a director reads like Game's inert stand-in (inactive, off the
 *   car, cutSerial 0, cameraMode() 'tv', update() false with the camera
 *   untouched, whatever is called on it), and cutSerial never decreases over
 *   start, the cuts, seek, the loop wrap, setCamera, stop and dispose (the
 *   swap from a stand-in at 0 is no cut). options.near is the near plane a
 *   shot off the car restores (the director is made when its chunk lands,
 *   when the live camera may sit onboard at 0.045); without it camera.near
 *   at creation, as before.
 * - The never-wired Bokeh is gone (tv-replay-no-dof): no BOKEH_OPTIONS or
 *   updateBokehPass, no per-frame focus; the shot is type, fov, distance,
 *   closing, pan, cuts and (W3a TVD-2) follow.
 * - W3a TVD-2 (LD-A22 as amended by LD-A23), each with its negative control
 *   (an older director or Game.js fails it): shot.follow is true exactly on the
 *   frames of a heli on the orbit that rides with the car, under TV_GUARD.follow
 *   ('all' or only the calm and lowPower heli), never on the scenery's
 *   helicopter, a post, a low or a car shot, and false after stop(); Game.js
 *   #feedSurfaceMotion feeds the car's speed on those frames and 0 for the
 *   stand-in, which has no shot. On TV_GUARD.carSlotHeli (Red Bull Ring,
 *   Suzuka) the car slot films from that heli, never the car or the scenery
 *   helicopter; elsewhere car shots stay. TV_GUARD.strip on Las Vegas with a
 *   lowPower device: 'heli' films like any circuit, 'w2' like a desktop (W2's
 *   mix), 'hold' re-cuts the heli every heliHold s. TV_GUARD.toggle 'still':
 *   under „Без мигащи ефекти" fixed cameras at clear posts that only cut (no
 *   pan, zoom or follow) and the car crosses their frames.
 * - W3a TVD-2 part 2a: the director's own TV_GUARD is pinned to the chosen
 *   pieces (PINNED_GUARD: follow 'all' from tvd-6a, strip 'w2' from tvd-6s,
 *   toggle 'still' from tvd-6c), so a flipped switch line fails here whatever
 *   TVD_EXPECT forces; its negative control runs a measured candidate's director.
 * - W3a TVD-3 (LD-A34), each with its negative control (tvd-7's director, or a
 *   forced switch it lacks, fails it): TV_GUARD.phone 'heli' (L1): the phone path
 *   with the toggle off films no frame from a low lens, one heli shot over two
 *   laps, and a seek onto a low slot opens the heli at the long lens's seed; the
 *   desktop and Las Vegas keep their low shots. TV_GUARD.stillSight (F6): under
 *   the toggle a cut to a fixed camera that does not see the car yet waits ('reach':
 *   until the car is inside its sight-tested reach; 'row': until its line to the
 *   car's road row is clear) and the camera on screen holds meanwhile, its frame
 *   empty. PINNED_GUARD adds phone 'heli' and stillSight 'reach' (rules.md F6).
 * - W3a TVD-3 stage 1b, each with its negative control: TV_GUARD.phone 'pass' (L2):
 *   the phone path keeps its low shots, but each ends with one cut to the following
 *   heli before the car comes within TV_GUARD.pass.metres of the lens (never the
 *   pass), lasts TV_GUARD.pass.gap s at least, opens only with the car PICK_MIN out
 *   or more (a seek closer opens the heli) and fast enough to last that second, and
 *   not when the ground hides the car from the lens at the pick; the desktop and Las
 *   Vegas keep their low shots through the pass. TV_GUARD.phoneStill 'ranges': on the
 *   phone path with the toggle off, the fixed cameras film inside the circuit's
 *   phoneStillRanges (a static camera at a clear post, cuts a second apart or more),
 *   the heli everywhere else (TVD-3's fix round, the review's FIX-1: none past a
 *   range's end, none before its start): one cut into a range as the car enters it
 *   and one cut out of it as the car leaves it, each at the edge or, when the last
 *   cut is nearer, TV_GUARD.pass.gap s after it (the shot on screen holds until then,
 *   even when the hold rules drop its post); a seek before a range opens on the heli;
 *   frame for frame as without the ranges before the first one; the toggle path and
 *   the desktop are unchanged. PINNED_GUARD holds phone 'heli' or
 *   'pass' and phoneStill 'none' or 'ranges' (the choice is F5's and F1's, rules.md),
 *   the pass numbers and the ranges table.
 * - W3a TVD-3c (LD-A36), each with its negative control: TV_GUARD.stillSight 'drawn' (g1)
 *   or 'car' (g2) on TV_GUARD.stillSightAt's circuits places the fixed cameras by the
 *   placement rules on the buildings at the height mesh.js draws them (a camera the
 *   0.75 × model called clear moves when its drawn line is blocked), the other views'
 *   posts unchanged, and every other circuit as 'reach'; TV_GUARD.tunnelStill 'bore'
 *   (T1) films the car inside tunnelStillAt's metres from fixed cameras inside the
 *   circuit's tunnel gallery, static, cut at its ends and a second apart or more,
 *   only where the circuit has the gallery; every range of phoneStillRanges is filmed
 *   from fixed cameras on a stadium named for its circuit. PINNED_GUARD holds each
 *   candidate's table with its phone lens (L2's 'pass', L1's 'heli'), stillSight 'drawn'
 *   (the pinned rule's provisional winner) or 'reach' (g0, for the lead's choice).
 * - W3a TVD-3c c2b (LD-A38), each with its negative control: T1's exit gap (the cut that
 *   follows a bore camera's exit cut waits a second, under the toggle too); TV_GUARD.postSideAt
 *   pins a post slot's side on its circuit and moves no other slot; TV_GUARD.stillSightAt acts
 *   per circuit (a circuit outside it films its toggle from the shared posts, frame for frame
 *   as an unnamed stadium). PINNED_GUARD holds TVD-3c's final values (c2b-2, a36\choice.md):
 *   the final table (level 1 + level 2, a36\rules-c2.md §6-§8), phone 'pass', stillSight
 *   'drawn', stillSightAt ['baku'] (LD-A38.2 as A2-e decided it), tunnelStill 'bore'
 *   (LD-A38.9 as A2-e decided it) and postSideAt's Spa and Baku (LD-A38.8).
 * - W4's second fix round (LD-A131 §2): TV_GUARD.slotTypeAt and .postSideAt, the shot types
 *   and sides given to slots by name, pinned entry by entry; on every named circuit's own
 *   track data each named slot takes them, on a desktop and on a phone, with the armco and
 *   without, and no other slot moves. A car shot from 12 m/s on (20 before), and never a
 *   frame from the scenery's helicopter.
 *
 *   node scripts/game/tv-director-selftest.mjs
 *   TVD_EXPECT=follow=all,strip=w2,toggle=still,phone=heli,stillSight=reach,phoneStill=none  the expectations to check
 *                                                (default: the director's TV_GUARD; a negative control forces one it lacks)
 *   TVD_SELFTEST_KEEP_GOING=1                    run every check, list the failures, exit 1 (negative controls)
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import * as THREE from 'three';
import { buildCar, updateCarRig } from '../../resources/js/game/car.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors } from '../../resources/js/game/carDescriptors.js';
import { CIRCUITS, circuitFor, realWorldFor } from '../../resources/js/game/circuits.js';
import { recordClip } from '../../resources/js/game/clipRecorder.js';
import { createDrivetrain, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import { FRAME_STRIDE, createReplayDriver, createReplayOut } from '../../resources/js/game/replayDriver.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import * as tvDirectorModule from '../../resources/js/game/tvDirector.js';
import { CAR_SHOT, CAR_SHOTS, PLACE, SHOT_CYCLE, SIGHT, createTvDirector } from '../../resources/js/game/tvDirector.js';
import { ALLOCATION_PROBE_FLAG, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

/**
 * W3a TVD-2: the guard configuration the checks expect: the director's own TV_GUARD, or TVD_EXPECT (a negative
 * control runs an older director against an expectation it lacks). A director without TV_GUARD reads as the
 * TVD:fix guard, so the checks of the TVD-2 changes fail on it.
 */
const GUARD = (() => {
    const own = tvDirectorModule.TV_GUARD ?? { follow: 'none', carSlotHeli: [], strip: 'heli', toggle: 'heli', heliHold: 6, still: { aim: 60, fov: 30 } };
    // TVD-3 stage 1b's keys on a director without them (tvd-7, tvd-8a's 1a file): no L2 numbers, no ranges.
    const tvd3b = { pass: own.pass ?? { metres: 0, gap: 0 }, phoneStill: own.phoneStill ?? 'none', phoneStillRanges: own.phoneStillRanges ?? {}, stillSightAt: own.stillSightAt ?? [], tunnelStill: own.tunnelStill ?? 'none', tunnelStillAt: own.tunnelStillAt ?? {}, postSideAt: own.postSideAt ?? {}, slotTypeAt: own.slotTypeAt ?? {} };
    const forced = Object.fromEntries((process.env.TVD_EXPECT ?? '').split(',').filter(Boolean).map((pair) => pair.split('=')));
    return { ...own, ...tvd3b, ...forced, carSlotHeli: forced.carSlotHeli ? forced.carSlotHeli.split('+') : own.carSlotHeli };
})();
/**
 * W3a TVD-2 part 2a (tvd\tvd2\choice.md): the switches TVD closes with, each one a measured candidate's: hunk 4 on every
 * heli that follows the car (tvd-6a), W2's shot mix on Las Vegas with a lowPower device (tvd-6s), fixed cameras under
 * „Без мигащи ефекти" (tvd-6c). TVD-3 (LD-A34): the fixed cameras' reach rule (F6's m2, chosen by the pinned rule in
 * tvd\a34\rules.md); the phone path's lenses L1 (tvd-8a) or L2 (tvd-8b) and PHONE_STILL's ranges on or off (tvd-8s)
 * until F5's and F1's pinned rules choose (an array: the candidates' values), with L2's numbers and the ranges table
 * pinned as built. The director's own TV_GUARD is checked against it, never TVD_EXPECT's forced view.
 */
/**
 * W3a TVD-3c (LD-A36, a36\rules-c.md's lists): the candidates' PHONE_STILL tables, by phone lens. L2 (tvd-9b) = the seven
 * shipped ranges, Monaco's through the tunnel to 1,500 m (T1), Zandvoort's joined to 3,500 m (N2) and the 11 other
 * entries of reads.md §7 item 2; L1 (tvd-9a) = L2's + bahrain 1000–1500 and 3000–3500 and yas_marina 1000–1500; each
 * with the candidate entries monaco 3000–3308 and spa 3000–3500 (tvd-9bs, tvd-9as). Until c2 narrows it, a director's
 * table is one of its lens's two.
 */
/**
 * W3a TVD-3c c2b-2 (LD-A38.5 items 3-5, a36\rules-c2.md §6-§8, a36\choice.md): the final table — level 1 (tvd-9b's 18
 * ranges, LD-A38.6's entries, A2's and E-0's class-rule FAIL segments, the islands E-0 read failing), level 2 (A2-e's E-2
 * FAIL segments) and the §8 drops, merged per circuit. L1 is not taken (LD-A38.1).
 */
const FINAL_TABLE = {
    albert_park: [1000, 2000, 4500, 5000],
    americas: [1000, 2000, 4000, 5000],
    bahrain: [500, 2000, 4000, 5000],
    baku: [0, 500, 1000, 3000, 3500, 4000],
    catalunya: [500, 1000, 2000, 4000],
    hungaroring: [0, 2500],
    imola: [500, 2000],
    interlagos: [0, 500, 1000, 1500],
    jeddah: [0, 2500, 3000, 3500],
    losail: [500, 1500, 4500, 5000],
    marina_bay: [780, 1500], // W7 TV-CAR: from 1000 before it (a house before the heli at 843–924 m)
    miami: [1000, 1500, 3000, 3500, 4500, 5000],
    monaco: [500, 3308],
    rodriguez: [1000, 1500],
    shanghai: [0, 2000],
    silverstone: [0, 1500, 2500, 3000, 5000, 5500],
    spa: [2500, 4000, 4500, 5000],
    suzuka: [1000, 1500],
    zandvoort: [0, 1000, 1500, 4000],
};
const PINNED_GUARD = Object.freeze({
    follow: 'all',
    carSlotHeli: ['red_bull_ring', 'suzuka'],
    strip: 'w2',
    toggle: 'still',
    heliHold: 6,
    still: { aim: 60, fov: 30 },
    phone: ['pass'],
    stillSight: ['drawn'],
    pass: { metres: 40, gap: 1 },
    phoneStill: ['ranges'],
    phoneStillRanges: { pass: [FINAL_TABLE] },
    // LD-A38.2 (b-iii) as A2-e's same-batch control decided it (rules-c2.md §10; a36\choice.md).
    stillSightAt: [['baku']],
    // LD-A38.9 as A2-e's same-batch control decided it (rules-c2.md §11; a36\choice.md): T1 with its exit gap.
    tunnelStill: ['bore'],
    tunnelStillAt: { monaco: { from: 1095, to: 1500, cams: [1190, 1340, 1490] } },
    // LD-A38.8: the pins kept and taken (rules-c2.md §12.2-§12.4: built only where the opening shot is restored on CPU);
    // LD-A131 §2: Las Vegas's and Yas Marina's.
    postSideAt: { spa: { 225: 1 }, baku: { 450: 1 }, vegas: { 495: -1 }, yas_marina: { 1215: -1 } },
    // LD-A131 §2 (the TV lens's steps 1 and 2).
    slotTypeAt: {
        albert_park: { 405: 'heli' },
        imola: { 855: 'post' },
        marina_bay: { 855: 'heli' },
        miami: { 855: 'post' },
        red_bull_ring: { 540: 'heli', 585: 'post' },
        rodriguez: { 270: 'heli', 360: 'post' },
        shanghai: { 855: 'heli' },
        spa: { 1350: 'heli' },
        villeneuve: { 765: 'post', 810: 'heli' },
        zandvoort: { 855: 'post' },
    },
    // W7 TV-CAR: the fitted lens of the phone's ranges, the looks of the car's camera (both off here: above), the raised posts.
    fit: { on: false, out: {}, also: { baku: [1632] }, step: 60, back: 300, sizes: [0.045, 0.035, 0.025], hold: 2.5, fovMin: 9, fovMax: 48, margin: 1.12, board: 1.55, streetUp: 4, bore: 45, boreEnd: 12, rows: 300 },
    carLooks: { on: false, pitch: {
        albert_park: { 720: 10, 2700: 10, 4680: 10 },
        americas: { 720: 10, 2700: 10, 4680: 10 },
        bahrain: { 720: 10, 2700: 10, 4680: 10 },
        baku: { 720: 10 },
        catalunya: { 720: 10, 2700: 10 },
        hungaroring: { 720: 10, 2700: 10 },
        imola: { 720: 10, 4680: 10 },
        interlagos: { 720: 10, 2700: 10 },
        jeddah: { 720: 10, 2700: 10, 4680: 10 },
        losail: { 720: 10, 2700: 10, 4680: 10 },
        marina_bay: { 720: 10, 2700: 10, 4680: 10 },
        miami: { 720: 10, 2700: 10, 4680: 10 },
        monaco: { 720: 10, 2700: 10 },
        monza: { 720: 10, 2700: 10, 4680: 10 },
        rodriguez: { 720: 10, 2700: 10 },
        shanghai: { 720: 10, 2700: 10, 4680: 10 },
        silverstone: { 720: 10, 2700: 10, 4680: 10 },
        spa: { 720: 10, 4680: 10, 6660: 10 },
        vegas: { 720: 10, 2700: 10, 4680: 10 },
        villeneuve: { 720: 10, 2700: 10 },
        yas_marina: { 720: 10, 2700: 10, 4680: 10 },
        zandvoort: { 720: 10, 2700: 10 },
    }, pod: {} },
    desktopStillRanges: { monaco: [1095, 1488] },
    postUpAt: {
        baku: { 45: 4, 495: 4, 630: 4, 720: 4, 900: 4, 945: 4, 990: 4, 1035: 4, 1125: 4, 1215: 4 },
        imola: { 450: 5, 855: 5 },
        jeddah: { 135: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 945: 4, 990: 4, 1395: 4, 1485: 4, 1530: 4 },
        marina_bay: { 45: 4, 135: 4, 225: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4, 810: 4, 900: 4, 990: 4, 1125: 4, 1215: 4 },
        monaco: { 45: 4, 135: 4, 225: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4 },
        spa: { 720: 5, 810: 7 },
        vegas: { 135: 4, 225: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4, 900: 4, 990: 4, 1125: 4, 1305: 4, 1395: 4, 1485: 4 },
    },
    lateAt: {
        bahrain: { 855: 95 },
        baku: { 630: 112 },
        hungaroring: { 270: 94 },
        imola: { 855: 98 },
        jeddah: { 270: 72 },
        monaco: { 630: 130 },
        shanghai: { 765: 98 },
        suzuka: { 360: 100 },
    },
});
/** The slots (centreline rows) whose type or side the director's own tables name on a circuit: another name's stadium has other ones there. */
const namedRows = (slug, tables = [GUARD.slotTypeAt, GUARD.postSideAt, GUARD.postUpAt ?? {}, GUARD.lateAt ?? {}]) => tables.flatMap((table) => Object.keys(table[slug] ?? {}).map(Number));
/**
 * W7 TV-CAR: PHONE_STILL's fitted lens is off for the older checks (they hold the lens that TV_GUARD.fit.out gives back
 * to a window) and on in its own; the looks of the car's camera likewise, whatever the shipped switch says.
 */
const FIT = tvDirectorModule.TV_GUARD?.fit ?? { on: false, out: {} };
const LOOKS = tvDirectorModule.TV_GUARD?.carLooks ?? { on: false, pitch: {}, pod: {} };
const SHIPPED = { fit: FIT.on, looks: LOOKS.on };
FIT.on = false;
LOOKS.on = false;
const switched = (holder, body) => {
    holder.on = true;
    try {
        return body();
    } finally {
        holder.on = false;
    }
};
/** The table a check falls back to when the director has none (a forced expectation on an older director). */
const PINNED_TABLE = PINNED_GUARD.phoneStillRanges.pass[0];
const KEEP_GOING = process.env.TVD_SELFTEST_KEEP_GOING === '1';
const failures = [];

const DT = 1 / 60;
const CAR_TYPES = ['tcam', 'pod'];
const EXTERNAL_NEAR = 0.5;
const FAST = 60;
const STRAIGHT = 1500;
const RADIUS = 120;
const TURN_COS = Math.cos(0.37);
const TURN_SIN = Math.sin(0.37);
const TRACK_OFFSET = [123.4, -56.7];
const deg = THREE.MathUtils.degToRad;
const rad = THREE.MathUtils.radToDeg;

/** The probe child's young generation (MB per semi-space): a 10,000-frame chunk stays far below it. */
const PROBE_SEMI_SPACE_MB = 64;
/**
 * Updates that warm the calm and phone heli before their probe (W3a): held from the first frame, they would otherwise
 * enter the measurement unoptimised and scavenge. TVD_PROBE_WARMUP overrides it (TVD-2 searched for the shortest that
 * keeps 0 scavenges).
 */
const PROBE_WARMUP = Number(process.env.TVD_PROBE_WARMUP ?? 30000);

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    const frame = probeFrame(process.argv[3]);
    // A scavenge inside a chunk empties new space and the chunk then reads
    // modulo its size: count them; the parent fails the probe on any.
    const gcProfiler = new v8.GCProfiler();
    gcProfiler.start();
    reportAllocations(frame, { frames: 10000 });
    const scavenges = gcProfiler.stop().statistics.filter((event) => event.gcType !== 'MarkSweepCompact').length;
    process.stderr.write(`young-gc ${scavenges}\n`);
    process.exit(0);
}

let checks = 0;
const TIMES = process.env.TVD_SELFTEST_TIMES === '1';
function check(name, test) {
    const started = TIMES ? performance.now() : 0;
    if (!KEEP_GOING) {
        test();
        checks++;
        console.log(`✓ ${name}${TIMES ? ` [${Math.round(performance.now() - started)} ms]` : ''}`);
        return;
    }
    try {
        test();
        checks++;
        console.log(`✓ ${name}`);
    } catch (error) {
        failures.push(name);
        console.log(`✗ ${name}\n    ${String(error?.message ?? error).split('\n')[0]}`);
    }
}

/** A game module's source without comments (a JSDoc `import('./car.js').CarRig` is no import, prose no code). */
function codeOf(file) {
    return readFileSync(new URL(`../../resources/js/game/${file}`, import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/**
 * A stadium (straight → 180° right-hander → straight → 180° right-hander),
 * sampled at ~4 m in the track JSON's frame ([x, y, north]), turned 0.37 rad
 * and offset. `slug` names it as a real circuit for the director's per-circuit
 * rules (W3a TVD-2: TV_GUARD.carSlotHeli, the Strip's 'vegas'); the geometry is
 * the same under any name, and so are the posts but those a table names (namedRows).
 *
 * @param {string} [slug]
 * @param {number} [radius] The bends' (W7: a small one lays the straights side by side)
 */
function stadiumTrack(slug = 'tv-synthetic', radius = RADIUS) {
    const corner = Math.PI * radius;
    const total = 2 * STRAIGHT + 2 * corner;
    const count = Math.round(total / 4);
    const spacing = total / count;
    const points = [];
    for (let i = 0; i < count; i++) {
        let s = i * spacing;
        let x;
        let north;
        if (s < STRAIGHT) {
            [x, north] = [0, s];
        } else if ((s -= STRAIGHT) < corner) {
            const a = s / radius;
            [x, north] = [radius - radius * Math.cos(a), STRAIGHT + radius * Math.sin(a)];
        } else if ((s -= corner) < STRAIGHT) {
            [x, north] = [2 * radius, STRAIGHT - s];
        } else {
            const a = (s - STRAIGHT) / radius;
            [x, north] = [radius + radius * Math.cos(a), -radius * Math.sin(a)];
        }
        // Turned and moved off the origin: no coordinate on a straight is an exact 0. A real track has
        // none, and on such a degenerate line the replay's zeros stay small integers: the prologue
        // reads ~100 B/frame less (168 vs 268, young generation pinned), which would flatter the probe.
        points.push([TRACK_OFFSET[0] + x * TURN_COS - north * TURN_SIN, 0, TRACK_OFFSET[1] + x * TURN_SIN + north * TURN_COS]);
    }
    return prepareTrack({ slug, name: 'TV synthetic', points, spacing, width: 12, length: total });
}

/**
 * 60 Hz replay frames [x, z, heading] along the centreline, the speed (m/s) a
 * function of the distance driven, for `seconds`.
 */
function framesAlong(track, speedAt, seconds) {
    const n = Math.round(seconds * 60);
    const frames = new Float32Array(n * FRAME_STRIDE);
    let s = 0;
    for (let k = 0; k < n; k++) {
        const u = (((s / track.spacing) % track.count) + track.count) % track.count;
        const i = Math.floor(u);
        const j = (i + 1) % track.count;
        const f = u - i;
        frames[k * FRAME_STRIDE] = track.xs[i] + (track.xs[j] - track.xs[i]) * f;
        frames[k * FRAME_STRIDE + 1] = track.zs[i] + (track.zs[j] - track.zs[i]) * f;
        frames[k * FRAME_STRIDE + 2] = Math.atan2(track.xs[j] - track.xs[i], track.zs[j] - track.zs[i]);
        s += speedAt(s) * DT;
    }
    return frames;
}

/** The P26 anchors as the descriptors carry them. */
function contractCams() {
    return padokDescriptors(PADOK_CAR_CONTRACT).cams;
}

/**
 * A procedural rig under a tilted, offset parent, carrying `cams`.
 *
 * @param {object|null} cams
 */
function makeRig(cams) {
    const rig = buildCar();
    const world = new THREE.Group();
    world.position.set(3.5, -1.25, 7);
    world.rotation.set(0.06, 0.4, -0.05);
    world.add(rig.root);
    rig.descriptors.cams = cams;
    return { rig, world };
}

/** The body's world matrix as an independent chain of local matrices. */
function bodyChain(rig, world) {
    for (const object of [world, rig.root, rig.body]) object.updateMatrix();
    return new THREE.Matrix4().multiplyMatrices(world.matrix, rig.root.matrix).multiply(rig.body.matrix);
}

function makeDirector(track, rig, chaseCamera = null, extra = {}) {
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const director = createTvDirector(camera, track, null, { rig, chaseCamera, loop: true, ...extra });
    return { camera, director };
}

/** Vertical FOV for a horizontal one, clamped to the car-shot range. */
function expectedFov(fovH, aspect) {
    return THREE.MathUtils.clamp(rad(2 * Math.atan(Math.tan(deg(fovH) / 2) / aspect)), CAR_SHOT.fovMin, CAR_SHOT.fovMax);
}

/** Which anchor the camera sits on (by position through the body chain), or null; 'pod' (W4.7) is the rig's own. */
function anchorOf(camera, rig, world, cams) {
    const chain = bodyChain(rig, world);
    const anchors = { ...cams, pod: podAnchor(rig) };
    for (const name of Object.keys(anchors)) {
        const p = anchors[name].position;
        if (new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(chain).distanceTo(camera.position) < 1e-6) return name;
    }
    return null;
}

/** Plays `count` frames; one log entry per frame. */
function play(director, camera, count, { rig = null, world = null, cams = null, each = null } = {}) {
    const log = [];
    for (let k = 0; k < count; k++) {
        director.update(DT);
        const entry = {
            k,
            type: director.shot.type,
            serial: director.cutSerial,
            near: camera.near,
            fov: camera.fov,
            v: director.car.vForward,
            distance: director.shot.distance,
            closing: director.shot.closing,
            onCar: director.onCar,
            up: camera.up.toArray(),
            anchor: rig !== null && CAR_TYPES.includes(director.shot.type) ? anchorOf(camera, rig, world, cams) : null,
        };
        log.push(entry);
        each?.(entry);
    }
    return log;
}

/** The car shots of a log: {type, anchor, start, end, serial}. */
function carShotsOf(log) {
    const shots = [];
    for (let k = 0; k < log.length; k++) {
        const entry = log[k];
        if (!CAR_TYPES.includes(entry.type)) continue;
        const last = shots[shots.length - 1];
        if (last && last.end === k - 1 && last.serial === entry.serial) {
            last.end = k;
        } else {
            shots.push({ type: entry.type, anchor: entry.anchor, start: k, end: k, serial: entry.serial });
        }
    }
    return shots;
}

const track = stadiumTrack();
const LAP = track.length;
const lapFrames = Math.round((LAP / FAST) * 60);
const fastFrames = framesAlong(track, () => FAST, (3 * LAP) / FAST);
const fastCount = fastFrames.length / FRAME_STRIDE;
const cams = contractCams();

/** A director in its first car shot of `type` on the fast replay. */
function inCarShot(type, chaseCamera = null) {
    const { rig, world } = makeRig(cams);
    const local = makeDirector(track, rig, chaseCamera);
    local.director.start(fastFrames);
    for (let k = 0; k < fastCount - 2 && local.director.shot.type !== type; k++) local.director.update(DT);
    assert.equal(local.director.shot.type, type, `reached a ${type} shot`);
    assert.equal(local.camera.near, CAR_SHOT.near);
    return { ...local, rig, world };
}

check('the constants: SHOT_CYCLE (11 entries, 1 car type, the nose slot a low shot), CAR_SHOTS anchors (tcam alone: LD-A121 R3-1 took W4.7 off the automatic path), CAR_SHOT numbers (no T-cam pitch; W4.7\'s pod from the front-left wheel, for setCamera(\'pod\')), SIGHT, PLACE; the contract carries every cams anchor at 70°', () => {
    assert.deepEqual([...SHOT_CYCLE], ['post', 'post', 'heli', 'post', 'tcam', 'post', 'low', 'post', 'low', 'post', 'post']);
    assert.deepEqual(JSON.parse(JSON.stringify(CAR_SHOTS)), { tcam: ['tcam'] });
    assert.deepEqual(JSON.parse(JSON.stringify(CAR_SHOT)), { near: 0.04, minSpeed: 12, fovMin: 30, fovMax: 80, pod: { hub: [0.734, 1.673, -4.436], direction: [0.13, -0.21, 0.97], fovDeg: 70 } });
    assert.deepEqual(JSON.parse(JSON.stringify(SIGHT)), { rows: [0, -40, -90, -150], reach: [-200, -260, -330, -400], step: 2, end: 8, cell: 10 });
    assert.deepEqual(JSON.parse(JSON.stringify(PLACE)), { shifts: [0, 20, -20, 40, -40], laterals: [16, 10, 6], heliGap: 3, standClear: 8 });
    assert.ok(Object.isFrozen(PLACE) && Object.isFrozen(PLACE.shifts) && Object.isFrozen(PLACE.laterals));
    for (const name of ['noseL', 'noseR', 'pos1']) {
        assert.ok(cams[name], `the contract keeps ${name}`);
    }
    assert.ok(Object.isFrozen(SHOT_CYCLE) && Object.isFrozen(CAR_SHOTS) && Object.isFrozen(CAR_SHOT));
    assert.ok(Object.values(CAR_SHOTS).every((names) => Object.isFrozen(names)));
    for (const name of Object.values(CAR_SHOTS).flat()) {
        assert.ok(cams[name], `anchors.cams.${name}`);
        assert.equal(cams[name].fovDeg, 70, `${name}: 70° (build_car.py CAMERA_FOV_DEG)`);
    }
});

check('car posts are placed exactly like \'post\' (16 m beyond the edge, 7 m up); \'low\' outside at 2.2 m; the types follow SHOT_CYCLE', () => {
    const { director } = makeDirector(track, null);
    const posts = director.posts;
    assert.ok(posts.length >= 2 * SHOT_CYCLE.length - 2, `${posts.length} posts on ${LAP.toFixed(0)} m`);
    posts.forEach((post, index) => {
        assert.equal(post.type, SHOT_CYCLE[index % SHOT_CYCLE.length], `post ${index}: the cycle's type`);
        const lateral = (post.x - track.xs[post.i]) * track.nx[post.i] + (post.z - track.zs[post.i]) * track.nz[post.i];
        const half = track.halfWidths[post.i];
        if (post.type === 'low') {
            assert.ok(Math.abs(Math.abs(lateral) - (half + 2.2)) < 1e-3, `low ${index}: ${lateral.toFixed(3)} m`);
            assert.ok(Math.abs(post.y - (track.ys[post.i] + 0.45)) < 1e-3);
        } else {
            assert.ok(Math.abs(Math.abs(lateral) - (half + 16)) < 1e-3, `${post.type} ${index}: ${lateral.toFixed(3)} m off the centreline`);
            assert.ok(Math.abs(post.y - (track.ys[post.i] + 7)) < 1e-3, `${post.type} ${index}: 7 m up`);
        }
        assert.equal(post.side, Math.sign(lateral));
    });
    console.log(`  ${posts.length} posts: ${posts.map((post) => post.type).join(' ')}`);
});

check('step 7 W2.2, the lazy chunk: tvDirector.js imports only three, ./drivetrain.js and ./replayDriver.js, all three imported statically by Game.js (the chunk carries the director alone), and nothing dynamically; it exports createTvDirector and the constants above, nothing else; the director has every member Game.js reads on it', () => {
    const source = codeOf('tvDirector.js');
    const imports = [...source.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+'([^']+)'/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imports, ['./drivetrain.js', './replayDriver.js', 'three']);
    assert.ok(!/\bimport\s*\(/.test(source), 'no dynamic import in the director');
    const game = codeOf('Game.js');
    for (const specifier of imports) {
        const escaped = specifier.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
        assert.ok(new RegExp(`^import [^;]+ from '${escaped}';`, 'm').test(game), `Game.js imports ${specifier} statically`);
    }
    assert.deepEqual(Object.keys(tvDirectorModule).sort(), ['CAR_SHOT', 'CAR_SHOTS', 'PLACE', 'SHOT_CYCLE', 'SIGHT', 'TV_GUARD', 'createTvDirector']);
    // this.tvDirector.x, and director.x where Game holds this.tvDirector in a local.
    const read = new Set([...game.matchAll(/\b(?:this\.tvDirector|director)\??\.(\w+)/g)].map((match) => match[1]));
    assert.ok(read.size >= 15, `Game.js reads ${[...read].join(', ')}`);
    const { director } = makeDirector(track, null);
    for (const name of read) {
        assert.ok(name in director, `Game.js reads director.${name}, which the director does not have`);
    }
    console.log(`  imports ${imports.join(', ')}; Game.js reads ${[...read].sort().join(', ')}`);
});

check('step 7 W2.2, the swap: before its first start() a director reads like Game\'s inert stand-in (inactive, off the car, cutSerial 0, cameraMode() \'tv\', update() false with the camera untouched), whatever Game calls on it; cutSerial never decreases over start, the cuts, seek, the loop wrap, setCamera, stop and dispose, so a stand-in at 0 hands over without a cut', () => {
    const chase = { setMode() {}, snap() {}, update() {} };
    const { camera, director } = makeDirector(track, null, chase);
    camera.position.set(1, 2, 3);
    camera.lookAt(4, 2, 9);
    camera.updateMatrixWorld();
    const pose = () => [...camera.position.toArray(), ...camera.quaternion.toArray(), ...camera.up.toArray(), camera.fov, camera.near];
    const before = pose();
    const inert = (when) => {
        assert.equal(director.active, false, `${when}: inactive`);
        assert.equal(director.onCar, false, `${when}: off the car`);
        // W3a TVD-2: Game reads shot?.follow (the stand-in has no shot); a director before its first start follows nothing.
        assert.equal(director.shot.follow, false, `${when}: shot.follow`);
        assert.equal(director.cutSerial, 0, `${when}: cutSerial`);
        assert.equal(director.cameraMode(), 'tv', `${when}: cameraMode()`);
        assert.equal(director.update(DT), false, `${when}: update() plays nothing`);
        assert.deepEqual(pose(), before, `${when}: the camera untouched`);
    };
    inert('fresh');
    director.setCarShots(false);
    director.setCarShots(true);
    director.setFlickerSafe(true);
    director.setFlickerSafe(false);
    director.setSpeed(1);
    director.seek(0.5);
    director.setCamera('tv');
    director.stop();
    inert('after setCarShots, setSpeed, seek, setCamera(\'tv\') and stop');
    assert.equal(director.start(new Float32Array(FRAME_STRIDE)), false, 'a single frame: nothing to play');
    inert('after a refused start');

    // A short replay (20 s), so the loop wraps inside the run.
    const short = framesAlong(track, () => FAST, 20);
    const live = makeDirector(track, null, chase).director;
    let last = live.cutSerial;
    let wraps = 0;
    const watch = (when) => {
        assert.ok(Number.isInteger(live.cutSerial) && live.cutSerial >= last, `${when}: cutSerial ${last} → ${live.cutSerial}`);
        last = live.cutSerial;
    };
    assert.equal(live.start(short), true);
    watch('start');
    for (let k = 0; k < short.length / FRAME_STRIDE + 240; k++) {
        const serial = live.cutSerial;
        if (live.update(DT)) {
            wraps++;
            assert.ok(live.cutSerial > serial, 'the loop wrap is a cut');
        }
        watch(`frame ${k}`);
    }
    live.seek(0.3);
    watch('seek');
    live.setCamera('chase');
    watch('chase');
    live.update(DT);
    watch('a chase frame');
    live.setCamera('tv');
    watch('back to tv');
    live.stop();
    watch('stop');
    assert.equal(live.start(short), true);
    watch('a second start');
    live.dispose();
    watch('dispose');
    assert.ok(wraps >= 1 && last > 10, `${wraps} wraps, cutSerial ${last}`);
    console.log(`  inert before a start; cutSerial 0 → ${last} without a step back (${wraps} loop wrap${wraps === 1 ? '' : 's'})`);
});

check('tv-replay-no-dof: the never-wired Bokeh is gone (no Bokeh pass, aperture or focus anywhere in tvDirector.js\'s code) and the shot is type, fov, distance, closing, pan, cuts and follow (W3a TVD-2), before and during a replay', () => {
    assert.ok(!/bokeh|aperture|focus/i.test(codeOf('tvDirector.js')), 'tvDirector.js still carries Bokeh or focus code');
    const { director } = makeDirector(track, null);
    const fields = ['type', 'fov', 'distance', 'closing', 'pan', 'cuts', 'follow'];
    assert.deepEqual(Object.keys(director.shot), fields);
    assert.equal(director.start(fastFrames), true);
    for (let k = 0; k < 600; k++) {
        director.update(DT);
    }
    assert.deepEqual(Object.keys(director.shot), fields, 'no field added in play');
});

// ── A fast replay, three laps ────────────────────────────────────────────
const main = makeRig(cams);
const { camera, director } = makeDirector(track, main.rig);
assert.equal(director.start(fastFrames), true);
const startSerial = director.cutSerial;
const geometry = [];
const fastLog = play(director, camera, fastCount - 2, {
    ...main,
    cams,
    each(entry) {
        if (!CAR_TYPES.includes(entry.type)) return;
        // The camera against an independent body chain, every car-shot frame.
        const chain = bodyChain(main.rig, main.world);
        const cam = entry.anchor === 'pod' ? podAnchor(main.rig) : cams[entry.anchor];
        const p = cam.position;
        const d = cam.direction;
        const expectedPos = new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(chain);
        // LD-A121 R3-1: every anchor along its own axis (W3-final's T-cam look; W4.7's pitch is out).
        const expectedDir = new THREE.Vector3(d[0], d[1], d[2]).transformDirection(chain);
        const bodyY = new THREE.Vector3().setFromMatrixColumn(chain, 1).normalize();
        const look = camera.getWorldDirection(new THREE.Vector3());
        const cameraX = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        geometry.push({
            type: entry.type,
            anchor: entry.anchor,
            pos: camera.position.distanceTo(expectedPos),
            dir: look.distanceTo(expectedDir),
            up: camera.up.distanceTo(bodyY),
            roll: Math.abs(cameraX.dot(bodyY)),
            tilt: rad(bodyY.angleTo(new THREE.Vector3(0, 1, 0))),
            shotFov: director.shot.fov,
            fov: camera.fov,
            near: camera.near,
            projection: camera.projectionMatrix.elements[10],
        });
    },
});
const fastShots = carShotsOf(fastLog);

check('a car shot: the camera at the anchor through the body\'s world matrix (1e-6), along its axis (LD-A121 R3-1: W3-final\'s T-cam look, no pitch), up = the body\'s Y (the shot rolls with the car), near 0.04, 43.0° vertical at 16:9 (horizontal 70°, E33); on the automatic path the T-cam alone films', () => {
    assert.ok(geometry.length > 300, `${geometry.length} car-shot frames`);
    assert.ok(geometry.every((g) => g.anchor === 'tcam' && g.type === 'tcam'), `the T-cam alone: ${[...new Set(geometry.map((g) => g.anchor))].join(', ')}`);
    const reference = new THREE.PerspectiveCamera(expectedFov(70, 16 / 9), 16 / 9, CAR_SHOT.near, 2200);
    for (const g of geometry) {
        assert.ok(g.anchor !== null, 'the camera sits on an anchor');
        assert.ok(CAR_SHOTS.tcam.includes(g.anchor) && g.type === g.anchor, `${g.type} films from ${g.anchor}`);
        assert.ok(g.pos < 1e-6, `${g.anchor}: ${g.pos} m off the anchor`);
        assert.ok(g.dir < 1e-6, `${g.anchor}: looks ${g.dir} off the anchor's axis`);
        assert.ok(g.up < 1e-9, `${g.anchor}: up is the body's Y`);
        assert.ok(g.roll < 1e-9, `${g.anchor}: the camera's X axis is square to the body's Y (${g.roll})`);
        assert.ok(g.tilt > 3, `the body's Y is ${g.tilt.toFixed(1)}° off vertical (the roll check is not vacuous)`);
        assert.equal(g.near, CAR_SHOT.near);
        assert.ok(Math.abs(g.fov - expectedFov(70, 16 / 9)) < 1e-9, `${g.fov}°`);
        assert.equal(g.shotFov, g.fov, 'shot.fov is the camera\'s');
        assert.ok(Math.abs(g.projection - reference.projectionMatrix.elements[10]) < 1e-9, 'the projection matrix carries the near plane');
    }
    assert.ok(Math.abs(expectedFov(70, 16 / 9) - 43.0) < 0.01, `2·atan(tan 35° / (16/9)) = ${expectedFov(70, 16 / 9).toFixed(3)}°`);
    console.log(`  ${geometry.length} frames on the car; worst position ${Math.max(...geometry.map((g) => g.pos)).toExponential(1)} m, `
        + `direction ${Math.max(...geometry.map((g) => g.dir)).toExponential(1)}; vertical FOV ${geometry[0].fov.toFixed(3)}° at 16:9`);
});

check('the tcam films from the car on a fast lap, one shot per tcam post passed, from the tcam anchor alone (never pos1, a nose or rear; LD-A121 R3-1: W4.7\'s pod not in turn)', () => {
    const anchors = fastShots.map((shot) => shot.anchor);
    assert.ok(anchors.length >= 2, JSON.stringify(anchors));
    assert.ok(fastShots.every((shot) => shot.type === 'tcam' && shot.anchor === 'tcam'), `car shots: ${anchors.join(' ')}`);
    assert.ok(!fastLog.some((entry) => entry.type === 'nose'), 'no nose shot');
    const carPosts = director.posts.filter((post) => CAR_TYPES.includes(post.type)).length;
    assert.ok(fastShots.length >= 3 * carPosts - 2 && fastShots.length <= 3 * carPosts, `${fastShots.length} car shots, ${carPosts} car posts a lap, three laps`);
    console.log(`  tcam ×${anchors.length}`);
});

check('cutSerial: +1 on the frame a car shot starts, constant through it, +1 when it ends; never more than one a frame', () => {
    assert.equal(startSerial, 2, 'start(): its own serial and the first frame\'s cut');
    let previous = startSerial;
    for (const entry of fastLog) {
        assert.ok(entry.serial - previous <= 1, `frame ${entry.k}: at most one cut a frame`);
        previous = entry.serial;
    }
    for (const shot of fastShots) {
        const before = shot.start > 0 ? fastLog[shot.start - 1].serial : startSerial;
        assert.equal(fastLog[shot.start].serial, before + 1, `${shot.anchor} at frame ${shot.start}: a cut`);
        for (let k = shot.start; k <= shot.end; k++) assert.equal(fastLog[k].serial, shot.serial, 'no cut inside the shot');
        const after = fastLog[shot.end + 1];
        if (after) assert.equal(after.serial, shot.serial + 1, 'the shot ends with a cut');
    }
    const seconds = fastShots.map((shot) => (shot.end - shot.start + 1) / 60);
    console.log(`  ${fastShots.length} car shots, ${Math.min(...seconds).toFixed(1)}–${Math.max(...seconds).toFixed(1)} s each`);
});

check('the next trackside shot after a car shot has the external near (0.5) and the world up again; no trackside frame carries the car\'s; onCar is true on exactly the car-shot frames', () => {
    let restored = 0;
    for (const shot of fastShots) {
        const next = fastLog[shot.end + 1];
        if (!next) continue;
        assert.ok(!CAR_TYPES.includes(next.type), `after ${shot.anchor}: a trackside shot (${next.type})`);
        assert.equal(next.near, EXTERNAL_NEAR, `after ${shot.anchor}: near`);
        assert.deepEqual(next.up, [0, 1, 0], `after ${shot.anchor}: up`);
        restored++;
    }
    assert.ok(restored >= fastShots.length - 1);
    for (const entry of fastLog) {
        assert.equal(entry.onCar, CAR_TYPES.includes(entry.type), `frame ${entry.k} (${entry.type}): onCar`);
        if (CAR_TYPES.includes(entry.type)) continue;
        assert.equal(entry.near, EXTERNAL_NEAR, `frame ${entry.k} (${entry.type}): near`);
        assert.deepEqual(entry.up, [0, 1, 0], `frame ${entry.k} (${entry.type}): the world up`);
    }
});

check('step 7 W2.2: options.near is the near plane a shot off the car restores (Game passes the one it built the camera with: the director is made when its chunk lands, maybe while the live camera sits onboard at 0.045); without it, camera.near at creation', () => {
    const { rig } = makeRig(cams);
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.045, 2200);
    const results = [];
    for (const [label, options, expected] of [['near 0.5', { near: EXTERNAL_NEAR }, EXTERNAL_NEAR], ['no near option', {}, 0.045]]) {
        camera.near = 0.045;
        camera.updateProjectionMatrix();
        const local = createTvDirector(camera, track, null, { rig, loop: true, ...options });
        local.start(fastFrames);
        let onCar = false;
        let restored = null;
        for (let k = 0; k < fastCount - 2 && restored === null; k++) {
            local.update(DT);
            if (local.onCar) {
                onCar = true;
            } else if (onCar) {
                restored = camera.near;
            }
        }
        assert.ok(onCar, `${label}: a car shot`);
        assert.equal(restored, expected, `${label}: the near after the car shot`);
        const reference = new THREE.PerspectiveCamera(camera.fov, camera.aspect, expected, 2200);
        assert.ok(Math.abs(camera.projectionMatrix.elements[14] - reference.projectionMatrix.elements[14]) < 1e-9, `${label}: the projection carries it`);
        local.dispose();
        results.push(`${label} → ${restored}`);
    }
    rig.dispose();
    console.log(`  created at 0.045: ${results.join(', ')}`);
});

check('the vertical FOV follows the aspect each frame: 4:3 → 55.4°, 21:9 → 33.4°, 32:9 → the 30° clamp, a portrait phone → the 80° clamp; at every aspect the T-cam looks along its anchor\'s axis (LD-A121 R3-1: no pitch on any screen)', () => {
    const local = inCarShot('tcam');
    const results = [];
    const offAxis = [];
    for (const aspect of [4 / 3, 21 / 9, 32 / 9, 390 / 844, 16 / 9]) {
        local.camera.aspect = aspect;
        local.camera.updateProjectionMatrix();
        local.director.update(DT);
        assert.equal(local.director.shot.type, 'tcam', 'still on the car');
        const d = cams.tcam.direction;
        const axis = new THREE.Vector3(d[0], d[1], d[2]).transformDirection(bodyChain(local.rig, local.world));
        if (local.camera.getWorldDirection(new THREE.Vector3()).distanceTo(axis) >= 1e-6) offAxis.push(aspect.toFixed(3));
        const expected = expectedFov(70, aspect);
        assert.ok(Math.abs(local.camera.fov - expected) < 1e-9, `${aspect.toFixed(3)}: ${local.camera.fov}° vs ${expected}°`);
        const reference = new THREE.PerspectiveCamera(expected, aspect, CAR_SHOT.near, 2200);
        assert.ok(Math.abs(local.camera.projectionMatrix.elements[5] - reference.projectionMatrix.elements[5]) < 1e-9, 'projection updated');
        results.push(`${aspect.toFixed(2)} → ${local.camera.fov.toFixed(2)}°`);
    }
    assert.deepEqual(offAxis, [], `the T-cam off its anchor's axis at the aspects ${offAxis.join(', ')}`);
    assert.ok(Math.abs(expectedFov(70, 4 / 3) - 55.41) < 0.01 && Math.abs(expectedFov(70, 21 / 9) - 33.41) < 0.01);
    assert.equal(expectedFov(70, 32 / 9), 30);
    assert.equal(expectedFov(70, 390 / 844), 80);
    local.rig.dispose();
    console.log(`  ${results.join(', ')}`);
});

check('stop() and setCamera() hand back the external near and the world up; setCamera does it before the chase camera takes over', () => {
    const stopped = inCarShot('tcam');
    assert.equal(stopped.director.onCar, true);
    stopped.director.stop();
    assert.equal(stopped.director.onCar, false, 'stop(): off the car');
    assert.equal(stopped.camera.near, EXTERNAL_NEAR, 'stop(): near');
    assert.deepEqual(stopped.camera.up.toArray(), [0, 1, 0], 'stop(): up');
    const reference = new THREE.PerspectiveCamera(stopped.camera.fov, stopped.camera.aspect, EXTERNAL_NEAR, 2200);
    assert.ok(Math.abs(stopped.camera.projectionMatrix.elements[14] - reference.projectionMatrix.elements[14]) < 1e-9, 'stop(): the projection');
    // A stop() with the camera elsewhere (the live onboard near) leaves it alone.
    stopped.camera.near = 0.045;
    stopped.director.stop();
    assert.equal(stopped.camera.near, 0.045, 'a stop() off the car touches nothing');
    stopped.rig.dispose();

    // A chase camera that records the near plane and up it finds when it takes over.
    const seen = [];
    let spyCamera = null;
    const spy = {
        setMode(mode) {
            if (spyCamera !== null) seen.push([mode, spyCamera.near, spyCamera.up.toArray()]);
        },
        snap() {},
        update() {},
    };
    for (const [type, mode] of [['tcam', 'chase'], ['tcam', 'onboard']]) {
        spyCamera = null;
        const local = inCarShot(type, spy);
        spyCamera = local.camera;
        local.director.setCamera(mode);
        const [setMode, near, up] = seen[seen.length - 1];
        assert.equal(setMode, mode);
        assert.equal(near, EXTERNAL_NEAR, `setCamera('${mode}'): the chase camera's setMode sees the external near`);
        assert.deepEqual(up, [0, 1, 0], `setCamera('${mode}'): and the world up`);
        assert.equal(local.director.onCar, false, `setCamera('${mode}'): off the car`);
        local.director.update(DT);
        assert.equal(local.director.onCar, false, `the ${mode} replay camera is not a car shot`);
        assert.equal(local.director.shot.type, mode, `the ${mode} replay camera`);
        assert.equal(local.camera.near, EXTERNAL_NEAR, `${mode}: the director leaves the near plane alone`);
        // Back to TV: a fresh cut (and the car again once a car post comes).
        const serial = local.director.cutSerial;
        local.director.setCamera('tv');
        assert.equal(local.director.cutSerial, serial + 1);
        local.director.dispose();
        assert.equal(local.camera.near, EXTERNAL_NEAR);
        local.rig.dispose();
    }
});

check('setCarShots(false) mid-shot cuts to the car post tower at the next frame (one serial; the line of sight placed it); back on, the next car post films from the car again', () => {
    const local = inCarShot('tcam');
    const serial = local.director.cutSerial;
    const tcam = local.director.posts.find((post) => post.type === 'tcam' && post.clear);
    local.director.setCarShots(false);
    local.director.update(DT);
    assert.equal(local.director.cutSerial, serial + 1, 'a cut');
    assert.equal(local.director.shot.type, 'tv', 'the same car post, from its tower');
    assert.ok(local.director.posts.some((post) => post.type === 'tcam' && local.camera.position.distanceTo(new THREE.Vector3(post.x, post.y, post.z)) < 1e-6), 'at a tcam post');
    assert.ok(tcam, 'an open track: every car post placed by the line of sight');
    assert.equal(local.director.onCar, false);
    assert.equal(local.camera.near, EXTERNAL_NEAR);
    assert.deepEqual(local.camera.up.toArray(), [0, 1, 0]);
    const off = play(local.director, local.camera, lapFrames);
    assert.ok(off.every((entry) => !CAR_TYPES.includes(entry.type)), 'no car shot while off');
    local.director.setCarShots(true);
    const on = play(local.director, local.camera, lapFrames);
    assert.ok(on.some((entry) => CAR_TYPES.includes(entry.type)), 'car shots again');
    local.rig.dispose();
});

check('Game.js asks for car shots (#applyCarShots, from #applyFlickerSafe and setWeather) unless reduced motion or „Без мигащи ефекти" is on, or, between street fences, it rains or the quality is below High', () => {
    const game = codeOf('Game.js');
    const methodOf = (head) => new RegExp(`\\n    ${head} \\{\\n([\\s\\S]*?)\\n    \\}\\n`).exec(game)?.[1] ?? '';
    const apply = new Function('realWorldFor', `return function () {${methodOf('#applyCarShots\\(\\)')}};`)(realWorldFor);
    const at = (csmQuality, lowPower = false) => ({ lowPower, visualsV2: true, quality: { postFx: true, shadows: 'high', csmQuality } });
    const asked = (slug, weather, { reducedMotion = false, flickerSafeSetting = null, session = at('high') } = {}) => {
        const calls = [];
        apply.call({ ...session, weather, circuit: CIRCUITS[slug], reducedMotion, flickerSafeSetting, tvDirector: { setCarShots: (on) => calls.push(on) } });
        assert.equal(calls.length, 1);
        return calls[0];
    };
    const streets = Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].streetWalls === true);
    assert.deepEqual([...streets].sort(), ['baku', 'jeddah', 'marina_bay', 'monaco', 'vegas']);
    for (const slug of streets) {
        assert.deepEqual(['high', 'ultra'].map((q) => asked(slug, 'dry', { session: at(q) })), [true, true], `${slug} in the dry, High and Ultra`);
        assert.equal(asked(slug, 'wet'), false, `${slug} in the rain`);
        assert.deepEqual([at('medium'), at('low'), at('high', true)].map((session) => asked(slug, 'dry', { session })), [false, false, false], `${slug} below High and on a phone`);
    }
    assert.equal(asked('monza', 'wet', { session: at('medium') }), true, 'no fence there');
    assert.equal(asked('monaco', 'dry', { reducedMotion: true }), false);
    assert.equal(asked('monaco', 'dry', { flickerSafeSetting: true }), false);
    for (const caller of ['#applyFlickerSafe\\(\\)', 'setWeather\\(mode\\)']) {
        assert.equal(methodOf(caller).split('this.#applyCarShots();').length, 2, `${caller} asks once`);
    }
});

check('no car shot with setCarShots(false), cams null, no rig, or a car below 12 m/s at the cut: the tcam post films from its tower (posts, heli and low only); at 14 m/s, as before Rascasse (LD-A131 §2), it films from the car', () => {
    const frames = Math.round(1.5 * lapFrames);
    const cases = [];
    const run = (label, cams, { carShots = true, rig = true, replay = fastFrames, count = frames } = {}) => {
        const made = rig ? makeRig(cams) : null;
        const local = makeDirector(track, made?.rig ?? null);
        local.director.setCarShots(carShots);
        local.director.start(replay);
        cases.push([label, play(local.director, local.camera, count), local]);
        made?.rig.dispose();
    };
    run('setCarShots(false)', cams, { carShots: false });
    run('cams null (the procedural car)', null);
    run('no rig', null, { rig: false });
    const SLOW = 11;
    const slowFrames = framesAlong(track, () => SLOW, (1.2 * LAP) / SLOW);
    run(`${SLOW} m/s`, cams, { replay: slowFrames, count: slowFrames.length / FRAME_STRIDE - 2 });
    for (const [label, log, local] of cases) {
        assert.ok(log.every((entry) => !CAR_TYPES.includes(entry.type)), `${label}: no car shot`);
        assert.ok(log.every((entry) => entry.near === EXTERNAL_NEAR), `${label}: the external near throughout`);
        assert.deepEqual([...new Set(log.map((entry) => entry.type))].sort(), ['heli', 'low', 'tv'], `${label}: post, heli and low shots`);
        // The tcam slot is a trackside post where the line of sight placed it (step 6: placed blind, 82 % posts in the trees).
        const tcamSlots = local.director.posts.filter((post) => post.type === 'tcam').length;
        assert.ok(tcamSlots > 0, `${label}: the track has tcam slots`);
        assert.ok(log.filter((entry) => entry.type === 'heli').length < log.length / 4, `${label}: the heli films its own slot, not the car posts'`);
        assert.deepEqual(local.camera.up.toArray(), [0, 1, 0]);
    }
    const corner = makeRig(cams);
    const local = makeDirector(track, corner.rig);
    const cornerFrames = framesAlong(track, () => 14, (0.5 * LAP) / 14);
    local.director.start(cornerFrames);
    assert.ok(play(local.director, local.camera, cornerFrames.length / FRAME_STRIDE - 2).some((entry) => entry.type === 'tcam'), '14 m/s: a car shot');
    corner.rig.dispose();
    console.log(`  ${cases.map(([label]) => label).join('; ')}: trackside only`);
});

check('the operator leads the car (step 6): at a steady 60 m/s with car shots off, at 60 fps and at 10 fps, every heli frame and every post frame with the car 25 m or more from the lens keep the car in the middle half of the frame, within 0.6 at 10 fps where the zoom lags too (the spring trailed it by 0.18 s, and by a whole second at 10 fps: at the heli\'s top edge, out of a near post\'s frame, behind the lens)', () => {
    const point = new THREE.Vector3();
    const lines = [];
    for (const fps of [60, 10]) {
        const local = makeDirector(track, null);
        local.director.setCarShots(false);
        local.director.start(fastFrames);
        const worst = { heli: 0, tv: 0 };
        const counted = { heli: 0, tv: 0 };
        const frames = Math.floor(((fastCount - 2) * fps) / 60);
        for (let k = 0; k < frames; k++) {
            local.director.update(1 / fps);
            const type = local.director.shot.type;
            if (type !== 'heli' && !(type === 'tv' && local.director.shot.distance >= 25)) continue;
            const car = local.director.car;
            point.set(car.x, car.y + 0.6, car.z).project(local.camera);
            worst[type] = Math.max(worst[type], Math.abs(point.x), Math.abs(point.y));
            counted[type]++;
        }
        const scale = fps / 60;
        const bound = fps === 60 ? 0.5 : 0.6;
        assert.ok(counted.heli > 600 * scale && counted.tv > 3000 * scale, `${fps} fps frames: heli ${counted.heli}, posts ${counted.tv}`);
        assert.ok(worst.heli < bound, `${fps} fps, heli: the car at |ndc| ${worst.heli.toFixed(2)}`);
        assert.ok(worst.tv < bound, `${fps} fps, posts: the car at |ndc| ${worst.tv.toFixed(2)}`);
        lines.push(`${fps} fps heli ${worst.heli.toFixed(2)} (${counted.heli} frames), posts ${worst.tv.toFixed(2)} (${counted.tv})`);
    }
    console.log(`  worst |ndc| of the car: ${lines.join('; ')}`);
});

check('decided once at the cut: a car that slows below 12 m/s mid-shot stays on the car until the next cut', () => {
    const first = fastShots.find((shot) => shot.type === 'tcam');
    // The fast lap cut to it at this distance; the same frames slow down 40 m later, inside the shot.
    const cutDistance = FAST * (first.start + 1) * DT;
    const slowAt = cutDistance + 40;
    const speedAt = (s) => (s < slowAt ? FAST : s < slowAt + 30 ? FAST - (FAST - 8) * ((s - slowAt) / 30) : 8);
    const frames = framesAlong(track, speedAt, 200);
    const { rig, world } = makeRig(cams);
    const local = makeDirector(track, rig);
    local.director.start(frames);
    const log = play(local.director, local.camera, frames.length / FRAME_STRIDE - 2, { rig, world, cams });
    const shots = carShotsOf(log);
    const shot = shots[0];
    assert.ok(shot && shot.type === 'tcam' && shot.start === first.start, 'the same cut as on the fast lap');
    const held = log.slice(shot.start, shot.end + 1);
    const slow = held.filter((entry) => Math.abs(entry.v) < CAR_SHOT.minSpeed);
    assert.ok(slow.length > 300, `${slow.length} frames below 12 m/s on the car`);
    assert.ok(held.every((entry) => entry.type === 'tcam' && entry.anchor === 'tcam' && entry.near === CAR_SHOT.near), 'no flip mid-shot');
    assert.equal(shots.length, 1, 'one car shot');
    console.log(`  tcam held ${((shot.end - shot.start + 1) / 60).toFixed(1)} s, ${slow.length} frames of it below 12 m/s`);
    rig.dispose();
});

check('two car slots in a row (LD-A131 §2; no circuit has them since LD-A136 §4, so the check makes Monaco\'s 1260 and 1440 m two): one shot on the car through both, no cut between them (nobody would see it, but Game snaps the exposure on a cut); it ends CUT_AFTER past the second', () => {
    const monaco = prepareTrack(JSON.parse(readFileSync(new URL('../../public/game-tracks/monaco.json', import.meta.url), 'utf8')));
    const { rig } = makeRig(cams);
    const local = makeDirector(monaco, rig);
    const pair = local.director.posts.filter((post) => post.i === 315 || post.i === 360);
    assert.ok(pair.length === 2 && pair.every((post) => post.type !== 'tcam'), 'Monaco\'s 1260 and 1440 m are the cycle\'s own, no car slots');
    pair.forEach((post) => { post.type = 'tcam'; });
    const SPEED = 40;
    const frames = framesAlong(monaco, () => SPEED, 1700 / SPEED);
    local.director.start(frames);
    const shots = carShotsOf(play(local.director, local.camera, frames.length / FRAME_STRIDE - 2))
        .map(({ start, end }) => [start, end].map((k) => (k + 1) * DT * SPEED))
        .filter(([from]) => from > 1000);
    assert.equal(shots.length, 1, `car shots from 1000 m on: ${JSON.stringify(shots)}`);
    const [[from, to]] = shots;
    assert.ok(from < 1160 && Math.abs(to - 1465) < 8, `on the car from ${from.toFixed(0)} to ${to.toFixed(0)} m`);
    rig.dispose();
    console.log(`  on the car from ${from.toFixed(0)} to ${to.toFixed(0)} m, one shot`);
});

check('start() restarts: after a tcam shot, the next replay opens with its first cut and the tcam anchor again', () => {
    const { rig, world } = makeRig(cams);
    const local = makeDirector(track, rig);
    local.director.start(fastFrames);
    const before = [];
    for (let k = 0; k < fastCount - 2; k++) {
        local.director.update(DT);
        before.push({ type: local.director.shot.type, serial: local.director.cutSerial });
        if (k > 0 && before[k - 1].type === 'tcam' && before[k].type !== 'tcam') break;
    }
    assert.deepEqual(carShotsOf(before).map((shot) => shot.type), ['tcam']);
    local.director.start(fastFrames);
    assert.equal(local.director.shot.cuts, 1, 'start(): the first frame\'s cut');
    const shots = carShotsOf(play(local.director, local.camera, 3000, { rig, world, cams }));
    assert.equal(shots[0]?.anchor, 'tcam');
    rig.dispose();
});

check('line of sight: a post whose lens stands in a crown, or that sees its road through one, moves to the other side of the road, else to the catch-fence line; buildings (mesh.js userData.sight rings) too; an open track keeps every post', () => {
    const open = makeDirector(track, null).director.posts;
    // A forest instance (a unit crown 3 m across, 10 m tall) on every 'post' and 'low' lens of the first lap's first half.
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 10, 6).translate(0, 5, 0);
    const victims = open.filter((post) => (post.type === 'post' || post.type === 'low') && post.i * track.spacing < LAP / 2);
    const forest = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), victims.length);
    forest.name = 'forest-conifer';
    victims.forEach((post, n) => forest.setMatrixAt(n, new THREE.Matrix4().makeTranslation(post.x, post.y - 7, post.z)));
    const obstacles = new THREE.Group();
    obstacles.add(forest);
    // A building over the far side of one more post (the other side of the road is open).
    const walled = open.find((post) => post.type === 'post' && post.i * track.spacing > LAP / 2 + 200);
    const other = { x: track.xs[walled.i] - (walled.x - track.xs[walled.i]), z: track.zs[walled.i] - (walled.z - track.zs[walled.i]) };
    const ring = [[walled.x - 4, walled.z - 4], [walled.x + 4, walled.z - 4], [walled.x + 4, walled.z + 4], [walled.x - 4, walled.z + 4]];
    const building = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    building.userData.sight = { rings: [ring], height: 20 };
    obstacles.add(building);
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const blocked = createTvDirector(camera, track, null, { loop: true, obstacles }).posts;
    assert.equal(blocked.length, open.length, 'no slot lost');
    let moved = 0;
    let heli = 0;
    blocked.forEach((post, n) => {
        const was = open[n];
        assert.equal(post.i, was.i, `slot ${n}: the same row`);
        if (victims.includes(was)) {
            // Its own side holds a crown; the other side is open: moved, the same type.
            assert.equal(post.type, was.type, `slot ${n}: still a ${was.type}`);
            assert.equal(post.side, -was.side, `slot ${n}: the other side of the road`);
            moved++;
        } else if (was === walled) {
            assert.ok(post.side === -was.side && Math.hypot(post.x - other.x, post.z - other.z) < 30, `the walled post moved across (${post.side})`);
            moved++;
        } else {
            assert.deepEqual([post.type, post.side, post.x, post.z], [was.type, was.side, was.x, was.z], `slot ${n}: untouched`);
        }
    });
    assert.ok(moved === victims.length + 1 && victims.length >= 3, `${moved} moved`);
    // Crowns on both sides of the 16 m tower: the catch-fence line (10 m) on the same row.
    const both = open.find((post) => post.type === 'post');
    const mirror = { x: 2 * track.xs[both.i] - both.x, z: 2 * track.zs[both.i] - both.z };
    const pair = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 2);
    pair.name = 'forest-deciduous';
    pair.setMatrixAt(0, new THREE.Matrix4().makeTranslation(both.x, both.y - 7, both.z));
    pair.setMatrixAt(1, new THREE.Matrix4().makeTranslation(mirror.x, both.y - 7, mirror.z));
    const boxed = createTvDirector(camera, track, null, { loop: true, obstacles: pair }).posts;
    const slot = boxed.find((post) => post.i === both.i);
    assert.equal(slot.type, 'post', 'both 16 m towers in a crown: still a post');
    assert.ok(Math.abs(Math.abs(lateralOf(slot)) - (track.halfWidths[slot.i] + PLACE.laterals[1])) < 1e-3, `at ${PLACE.laterals[1]} m (${lateralOf(slot).toFixed(2)})`);
    console.log(`  ${moved} posts moved across the road, 1 to the catch-fence line; ${open.length} slots kept`);
    geometry.dispose();
});

check('W3a (FOL\'s hunk): the line of sight holds every tree a forest chunk carries (userData.flickerGuard.full), not only the ones it draws now (count, which the foliage guard lowers under „Без мигащи ефекти“ and on tier R), so the posts never depend on that state when the index is built; without flickerGuard an undrawn tree blocks nothing', () => {
    const open = makeDirector(track, null).director.posts;
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 10, 6).translate(0, 5, 0);
    const victims = open.filter((post) => post.type === 'post' && post.i * track.spacing < LAP / 2);
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const postsWith = (drawn, guard) => {
        const forest = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), victims.length);
        forest.name = 'forest-conifer';
        victims.forEach((post, n) => forest.setMatrixAt(n, new THREE.Matrix4().makeTranslation(post.x, post.y - 7, post.z)));
        forest.count = drawn;
        if (guard) forest.userData.flickerGuard = { full: victims.length };
        return createTvDirector(camera, track, null, { loop: true, obstacles: forest }).posts.map((post) => [post.i, post.type, post.side, post.x, post.z]);
    };
    const drawn = postsWith(victims.length, false);
    const sides = (posts) => posts.map(([i, , side]) => `${i}${side > 0 ? '+' : '-'}`);
    assert.ok(victims.length >= 3 && sides(drawn).join() !== sides(open.map((post) => [post.i, post.type, post.side])).join(), `${victims.length} crowns move posts`);
    assert.deepEqual(postsWith(0, true), drawn, 'a guarded chunk drawing none of its trees moved a post');
    assert.deepEqual(sides(postsWith(0, false)), sides(open.map((post) => [post.i, post.type, post.side])), 'the control: an unguarded undrawn tree blocked a post');
    console.log(`  ${victims.length} crowns: drawn or guarded and undrawn, the same posts; unguarded and undrawn, the open track's`);
    geometry.dispose();
});

/** Signed lateral offset of a post from the centreline at its row (m). */
function lateralOf(post) {
    return (post.x - track.xs[post.i]) * track.nx[post.i] + (post.z - track.zs[post.i]) * track.nz[post.i];
}

/** A building (mesh.js userData.sight) whose ring boxes `points` with `margin` m, `height` m tall. */
function boxBuilding(points, margin = 5, height = 40) {
    const xs = points.map(([x]) => x);
    const zs = points.map(([, z]) => z);
    const [x0, x1, z0, z1] = [Math.min(...xs) - margin, Math.max(...xs) + margin, Math.min(...zs) - margin, Math.max(...zs) + margin];
    const building = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    building.userData.sight = { rings: [[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]], height };
    return building;
}

/** Every candidate lens of the slot at row i (PLACE: shifts × laterals × both sides, and the low lens). */
function candidateLenses(i) {
    const points = [];
    for (const metres of PLACE.shifts) {
        const row = (((i + Math.round(metres / track.spacing)) % track.count) + track.count) % track.count;
        for (const offset of [...PLACE.laterals, 2.2]) {
            for (const side of [1, -1]) {
                const lateral = side * (track.halfWidths[row] + offset);
                points.push([track.xs[row] + track.nx[row] * lateral, track.zs[row] + track.nz[row] * lateral]);
            }
        }
    }
    return points;
}

check('placement candidates (step 6 r2): a post blocked at its 16 m tower on both sides stands at 10 m, then 6 m (the catch-fence and barrier lines), then 20 m along the track; a slot blocked at every candidate is the heli, a car slot stays on its row and its tower is never filmed; no heli within PLACE.heliGap slots of another (the cycle\'s heli slot films from a post instead); a hill on the sight line moves a post too', () => {
    const open = makeDirector(track, null).director.posts;
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 10, 6).translate(0, 5, 0);
    const crowns = (points) => {
        const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), points.length);
        mesh.name = 'forest-deciduous';
        points.forEach(([x, z], n) => mesh.setMatrixAt(n, new THREE.Matrix4().makeTranslation(x, 0, z)));
        return mesh;
    };
    const lens = (i, offset, side) => {
        const lateral = side * (track.halfWidths[i] + offset);
        return [track.xs[i] + track.nx[i] * lateral, track.zs[i] + track.nz[i] * lateral];
    };
    const place = (obstacles, extra = {}) => createTvDirector(camera, track, null, { loop: true, obstacles, ...extra }).posts;
    // A post on the first straight, well clear of the corners.
    const index = open.findIndex((post) => post.type === 'post' && post.i * track.spacing > 400 && post.i * track.spacing < STRAIGHT - 400);
    const slot = open[index];
    const blockedAt = (offsets) => crowns(offsets.flatMap((offset) => [lens(slot.i, offset, 1), lens(slot.i, offset, -1)]));
    const at10 = place(blockedAt([16])).find((post) => post.i === slot.i);
    const at6 = place(blockedAt([16, 10])).find((post) => post.i === slot.i);
    assert.ok(at10 && Math.abs(Math.abs(lateralOf(at10)) - (track.halfWidths[slot.i] + 10)) < 1e-3, '16 m blocked: 10 m');
    assert.ok(at6 && Math.abs(Math.abs(lateralOf(at6)) - (track.halfWidths[slot.i] + 6)) < 1e-3, '16 and 10 m blocked: 6 m');
    const shifted = place(blockedAt([16, 10, 6]))[index];
    assert.equal(shifted.i, slot.i + Math.round(20 / track.spacing), 'every lateral blocked: 20 m along the track');
    assert.equal(shifted.type, 'post');
    // The crowns left behind still cut some of its sight lines: whichever PLACE lateral sees past them.
    assert.ok(PLACE.laterals.some((offset) => Math.abs(Math.abs(lateralOf(shifted)) - (track.halfWidths[shifted.i] + offset)) < 1e-3), `at a PLACE lateral (${lateralOf(shifted).toFixed(2)})`);

    // Every candidate inside a building: the heli (a post slot with no heli in the two slots before it).
    const wallIndex = open.findIndex((post, n) => n >= 2 && post.type === 'post' && open[n - 1].type !== 'heli' && open[n - 2].type !== 'heli');
    const walled = place(boxBuilding(candidateLenses(open[wallIndex].i)))[wallIndex];
    assert.deepEqual([walled.type, walled.i], ['heli', open[wallIndex].i], 'every candidate blocked: the heli on the row');

    // A car slot blocked everywhere stays on its row (it films from the car) and is not clear: off the car the heli films it.
    assert.ok(open.every((post) => post.clear === (post.type !== 'heli')), 'an open track: every post and car slot clear');
    const tcamIndex = open.findIndex((post) => post.type === 'tcam' && post.i * track.spacing > 300);
    const tcamSlot = open[tcamIndex];
    const tcamBuilding = boxBuilding(candidateLenses(tcamSlot.i));
    const tcamWalled = place(tcamBuilding)[tcamIndex];
    assert.deepEqual([tcamWalled.type, tcamWalled.i, tcamWalled.clear, tcamWalled.x, tcamWalled.z], ['tcam', tcamSlot.i, false, tcamSlot.x, tcamSlot.z], 'the car slot on its row, not clear');
    const offCar = createTvDirector(camera, track, null, { loop: true, obstacles: tcamBuilding });
    offCar.setCarShots(false);
    offCar.start(fastFrames);
    const tower = new THREE.Vector3(tcamWalled.x, tcamWalled.y, tcamWalled.z);
    let heliFrames = 0;
    for (let k = 0; k < lapFrames; k++) {
        offCar.update(DT);
        assert.ok(!(offCar.shot.type === 'tv' && camera.position.distanceTo(tower) < 1e-6), 'the blocked car slot\'s tower never films');
        heliFrames += offCar.shot.type === 'heli' ? 1 : 0;
    }
    assert.ok(heliFrames > 0, 'the heli films it');

    // The slot before the cycle's heli blocked everywhere: it is the heli, and the cycle's heli slot a post.
    const heliIndex = open.findIndex((post, n) => post.type === 'heli' && n >= 2);
    const before = place(boxBuilding(candidateLenses(open[heliIndex - 1].i)));
    assert.equal(before[heliIndex - 1].type, 'heli', 'the blocked slot: the heli');
    assert.equal(before[heliIndex].type, 'post', 'the cycle\'s heli slot right after it: a post');
    for (let n = 0; n < before.length; n++) {
        for (let d = 1; d < PLACE.heliGap; d++) {
            assert.ok(!(before[n].type === 'heli' && before[(n + d) % before.length].type === 'heli'), `helis at slots ${n} and ${n + d}`);
        }
    }

    // A hill on the sight line from the post to the road 70 m behind it (options.groundHeight): across the road.
    const back = slot.i - Math.round(70 / track.spacing);
    const towards = 5 * Math.sign(lateralOf(slot));
    const hx = track.xs[back] + track.nx[back] * towards;
    const hz = track.zs[back] + track.nz[back] * towards;
    const groundHeight = (x, z) => Math.max(0, 12 - Math.hypot(x - hx, z - hz) * 2);
    // One far crown: the line of sight is on (an empty index skips it).
    const hilly = place(crowns([[1e5, 1e5]]), { groundHeight })[index];
    assert.equal(hilly.i, slot.i);
    assert.equal(Math.sign(lateralOf(hilly)), -Math.sign(lateralOf(slot)), 'the hill side: across the road');
    console.log(`  16 m blocked → ${PLACE.laterals[1]} m, then ${PLACE.laterals[2]} m, then +20 m; all blocked → the heli; the car slot's tower unused off the car (${heliFrames} heli frames); a heli next to a heli → a post; a hill → across`);
    geometry.dispose();
});

check('an OSM grandstand is its ring (step 6 r2): posts inside its bounding circle but outside the ring stay, a lens inside the ring or within PLACE.standClear of its walls moves; a stand without a ring keeps its circle', () => {
    const open = makeDirector(track, null).director.posts;
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const slot = open.find((post) => post.type === 'post' && post.i * track.spacing > 400 && post.i * track.spacing < STRAIGHT - 400);
    const ring = [[slot.x - 6, slot.z - 6], [slot.x + 6, slot.z - 6], [slot.x + 6, slot.z + 6], [slot.x - 6, slot.z + 6]];
    const circle = { cx: slot.x, cz: slot.z, radius: 400, top: 20 };
    const near = open.filter((post) => Math.hypot(post.x - circle.cx, post.z - circle.cz) < circle.radius + 6);
    assert.ok(near.length >= 3, `${near.length} posts inside the circle`);
    const withRing = createTvDirector(camera, track, null, { loop: true, grandstandBounds: [{ ...circle, ring }] }).posts;
    const moved = withRing.find((post) => post.i === slot.i);
    assert.ok(moved && moved.side === -slot.side, 'the lens inside the ring: across the road');
    for (const post of near) {
        if (post !== slot) {
            assert.ok(withRing.some((kept) => kept.i === post.i && kept.type === post.type), `slot at row ${post.i} kept inside the circle`);
        }
    }
    // A stand wall 5 m beyond the lens (PLACE.standClear 8): across the road; 20 m beyond it: the post stays.
    const outward = { x: (slot.x - track.xs[slot.i]) / Math.hypot(slot.x - track.xs[slot.i], slot.z - track.zs[slot.i]), z: (slot.z - track.zs[slot.i]) / Math.hypot(slot.x - track.xs[slot.i], slot.z - track.zs[slot.i]) };
    const standAt = (gap) => {
        const cx = slot.x + outward.x * (gap + 10);
        const cz = slot.z + outward.z * (gap + 10);
        return { cx, cz, radius: 15, top: 20, ring: [[cx - 10, cz - 10], [cx + 10, cz - 10], [cx + 10, cz + 10], [cx - 10, cz + 10]] };
    };
    const nearWall = createTvDirector(camera, track, null, { loop: true, grandstandBounds: [standAt(5)] }).posts.find((post) => post.i === slot.i);
    const farWall = createTvDirector(camera, track, null, { loop: true, grandstandBounds: [standAt(20)] }).posts.find((post) => post.i === slot.i);
    assert.ok(nearWall && nearWall.side === -slot.side, 'a stand 5 m from the lens: across the road');
    assert.deepEqual([farWall?.side, farWall?.x, farWall?.z], [slot.side, slot.x, slot.z], 'a stand well clear: the post stays');
    const circleOnly = createTvDirector(camera, track, null, { loop: true, grandstandBounds: [circle] }).posts;
    assert.ok(circleOnly.every((post) => Math.hypot(post.x - circle.cx, post.z - circle.cz) >= circle.radius + 6), 'no ring: nothing inside the circle');
    console.log(`  ${near.length} posts inside a 400 m circle kept with its ring, the one in the ring moved across; ${open.length - circleOnly.length} slots lost to the circle alone`);
});

check('the low lens zooms from 45° to its wide 65° (step 6 r2: at a fixed 65° a car picked 110–170 m out opened the shot under 4 px tall; at the 12° of the posts it magnified the boards on the verge): every low frame frames a 1 m car at 4 px or more at 540p, a far car opens at 45°', () => {
    const { camera, director } = makeDirector(track, null);
    director.setCarShots(false);
    director.start(fastFrames);
    let low = 0;
    let smallest = Infinity;
    let opening = Infinity;
    let previous = null;
    for (let k = 0; k < lapFrames; k++) {
        director.update(DT);
        if (director.shot.type !== 'low') {
            previous = director.shot.type;
            continue;
        }
        const distance = camera.position.distanceTo(new THREE.Vector3(director.car.x, director.car.y + 0.6, director.car.z));
        const pixels = 270 / (distance * Math.tan(deg(camera.fov) / 2));
        smallest = Math.min(smallest, pixels);
        if (previous !== 'low' && distance > 100) {
            opening = Math.min(opening, camera.fov);
        }
        assert.ok(camera.fov <= 65 + 1e-6 && camera.fov >= 45 - 1e-6, `low at ${camera.fov.toFixed(1)}°`);
        previous = 'low';
        low++;
    }
    assert.ok(low > 120, `${low} low frames`);
    assert.ok(smallest >= 4, `the car ${smallest.toFixed(1)} px`);
    assert.ok(Math.abs(opening - 45) < 0.5, `a far car opens at ${opening.toFixed(1)}°`);
    console.log(`  ${low} low frames, the car ≥ ${smallest.toFixed(1)} px at 540p, a far car opens at ${opening.toFixed(1)}°`);
});

check('line of sight, reach (step 6): a post the car is picked toward from beyond 170 m (the fallback across a post gap) films from its last clear SIGHT.reach row at most — a crown on its sight line to the road 260 m back keeps it for 200 m and another post or the heli films until then; without the crown it films from up to 400 m; an open track gives every post 400 m', () => {
    assert.ok(makeDirector(track, null).director.posts.every((post) => post.reach === 400), 'no obstacles: 400 m');
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const ahead = (post, car) => ((((post.i - car.trackIndexHint) % track.count) + track.count) % track.count) * track.spacing - car.along;
    // A grandstand over the first straight (the gap test's): the first trackside post after it is picked from up to 400 m.
    let gap = null;
    for (const centre of [500, 650, 800, 950]) {
        const i = Math.round(centre / track.spacing);
        const bounds = [{ cx: track.xs[i], cz: track.zs[i], radius: 420 }];
        const after = createTvDirector(camera, track, null, { loop: true, grandstandBounds: bounds }).posts.find((post) => post.i > i);
        if (after && after.type === 'post') {
            gap = { bounds, after };
            break;
        }
    }
    assert.ok(gap !== null, 'a gap followed by a trackside post');
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 10, 6).translate(0, 5, 0);
    const far = gap.after.i - Math.round(260 / track.spacing);
    const crown = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 1);
    crown.name = 'forest-conifer';
    crown.setMatrixAt(0, new THREE.Matrix4().makeTranslation((gap.after.x + track.xs[far]) / 2, track.ys[far], (gap.after.z + track.zs[far]) / 2));
    const filmedFrom = (obstacles) => {
        const local = createTvDirector(camera, track, null, { loop: true, grandstandBounds: gap.bounds, obstacles });
        const post = local.posts.find((candidate) => candidate.i === gap.after.i);
        assert.deepEqual([post.type, post.side, post.x, post.z], [gap.after.type, gap.after.side, gap.after.x, gap.after.z], 'the same post');
        local.start(fastFrames);
        let farthest = 0;
        for (let k = 0; k < lapFrames; k++) {
            local.update(DT);
            if (local.shot.type === 'tv' && camera.position.distanceTo(new THREE.Vector3(post.x, post.y, post.z)) < 1e-6) {
                const metres = ahead(post, local.car);
                // Past the post (held 25 m beyond it) the distance ahead wraps to a lap.
                farthest = Math.max(farthest, metres < LAP / 2 ? metres : 0);
            }
        }
        return { reach: post.reach, farthest };
    };
    const blocked = filmedFrom(crown);
    const control = filmedFrom(undefined);
    assert.equal(blocked.reach, 200, 'reach: the 200 m row clear, the 260 m row behind the crown');
    assert.ok(blocked.farthest <= 200 + 1, `filmed from ${blocked.farthest.toFixed(0)} m ahead at most (reach 200)`);
    assert.ok(control.reach === 400 && control.farthest > 260, `the control films from ${control.farthest.toFixed(0)} m`);
    console.log(`  the post after the gap: filmed from ${blocked.farthest > 0 ? `≤ ${blocked.farthest.toFixed(0)} m` : 'nowhere (the next post, a heli, held the approach)'} with the crown (reach ${blocked.reach}), from ${control.farthest.toFixed(0)} m without`);
    geometry.dispose();
});

check('finishShot\'s Doppler: inside a shot shot.closing is (previous distance − distance) / dt; 0 on a cut frame and on a jump of 15 m or more', () => {
    let inside = 0;
    let cuts = 0;
    for (let k = 1; k < fastLog.length; k++) {
        const entry = fastLog[k];
        const before = fastLog[k - 1];
        const step = before.distance - entry.distance;
        if (entry.serial !== before.serial || Math.abs(step) >= 15) {
            assert.equal(entry.closing, 0, `frame ${k} (${entry.type}): a cut or a jump closes at 0`);
            cuts++;
        } else {
            assert.ok(Math.abs(entry.closing - step / DT) < 1e-9, `frame ${k} (${entry.type}): ${entry.closing} vs ${step / DT}`);
            inside++;
        }
    }
    assert.ok(inside > 1000 && cuts > 10, `${inside} frames inside shots, ${cuts} cut frames`);
    assert.ok(fastLog.some((entry) => Math.abs(entry.closing) > 10), 'a trackside post sees the car close in');
});

/**
 * The slot skeleton of ensurePosts before W3a (the alternation on the racing line alone): the negative control of the
 * side rule's check below.
 */
function oldSkeleton(raceCurv) {
    const every = Math.max(1, Math.round(180 / track.spacing));
    const around = Math.max(1, Math.round(40 / track.spacing));
    const sides = [];
    let alternate = 1;
    for (let i = 0; i < track.count; i += every) {
        let mean = 0;
        for (let n = -around; n <= around; n++) mean += raceCurv[(((i + n) % track.count) + track.count) % track.count];
        mean /= 2 * around + 1;
        if (Math.abs(mean) < 0.0025) {
            alternate = -alternate;
            sides.push(`${i}${alternate > 0 ? '+' : '-'}`);
        } else {
            sides.push(`${i}${mean > 0 ? '+' : '-'}`);
        }
    }
    return sides;
}

check('W3a LD-A4: a 30 fps frame is one spring step whatever the rAF clock\'s absolute value (on the lab, the page\'s start time): over 20 s of TV shots the aim from four clock origins agrees to 1e-9; the old step count (ceil without the tolerance) splits a spring on the same clocks by more than 1e-6', () => {
    const ORIGINS = [1515, 1890, 2273, 40211];
    const clockDts = (origin, count) => {
        const clock = new Float64Array([origin]);
        const dts = [];
        for (let k = 0; k < count; k++) {
            const before = clock[0];
            clock[0] += 1000 / 30;
            dts.push((clock[0] - before) / 1000);
        }
        return dts;
    };
    const aims = ORIGINS.map((origin) => {
        const { camera, director } = makeDirector(track, null);
        director.start(fastFrames);
        return clockDts(origin, 600).map((dt) => {
            director.update(dt);
            return camera.quaternion.toArray();
        });
    });
    let worst = 0;
    for (const run of aims.slice(1)) {
        for (let k = 0; k < run.length; k++) {
            for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(run[k][c] - aims[0][k][c]));
        }
    }
    assert.ok(worst < 1e-9, `the aim differs by ${worst.toExponential(2)} between clock origins`);
    // The negative control: the operator spring alone (omega 6, at most 1/30 s a step) on an accelerating target.
    const spring = (dts, tolerance) => {
        let pos = 0;
        let vel = 0;
        let target = 0;
        let speed = 40;
        const out = [];
        for (const dt of dts) {
            speed += 3 * dt;
            target += speed * dt;
            const steps = Math.min(Math.ceil(dt * 30 - tolerance), 4);
            const h = steps > 0 ? dt / steps : 0;
            for (let n = 0; n < steps; n++) {
                vel += (36 * (target - pos) - 12 * vel) * h;
                pos += vel * h;
            }
            out.push(pos);
        }
        return out;
    };
    const spread = (tolerance) => {
        const runs = ORIGINS.map((origin) => spring(clockDts(origin, 600), tolerance));
        return Math.max(...runs.slice(1).flatMap((run) => run.map((value, k) => Math.abs(value - runs[0][k]))));
    };
    assert.ok(spread(0) > 1e-6 && spread(1e-9) < 1e-9, `the spring alone: ${spread(0).toExponential(2)} m without the tolerance, ${spread(1e-9).toExponential(2)} with it`);
    console.log(`  aim spread ${worst.toExponential(2)} over ${ORIGINS.length} origins; the spring alone ${spread(0).toExponential(2)} m without the tolerance, ${spread(1e-9).toExponential(2)} with it`);
});

check('W3a, LD-A6 item 5: a post on a straight takes its side from the contract-pinned centreline — a racing line that wanders across the straights, or pushes one straight slot past the corner mean, moves no post (the old rule, alternating on the racing line alone, flips every later straight post); a corner keeps the racing line\'s inside', () => {
    const sidesOf = (raceCurv) => makeDirector({ ...track, raceCurv }, null).director.posts.map((post) => `${post.i}${post.side > 0 ? '+' : '-'}`);
    const base = sidesOf(track.raceCurv);
    const every = Math.max(1, Math.round(180 / track.spacing));
    // A new line's wave across the straights (under the corner mean everywhere) …
    const wave = Float64Array.from(track.raceCurv, (k, i) => (Math.abs(track.curvature[i]) < 1e-4 ? k + 0.0015 * Math.sin(i * 0.05) : k));
    // … and one straight slot (the third) pushed past the corner mean, 60 m each way.
    const straightSlots = [];
    for (let i = 0; i < track.count; i += every) {
        if (Math.abs(track.curvature[i]) < 1e-4) straightSlots.push(i);
    }
    const kinkAt = straightSlots[2];
    const kink = Float64Array.from(track.raceCurv, (k, i) => (Math.abs(i - kinkAt) * track.spacing <= 60 ? k + 0.004 : k));
    assert.deepEqual(sidesOf(wave), base, 'a wave on the straights moved a post');
    assert.deepEqual(sidesOf(kink), base, 'one straight slot past the corner mean moved a post');
    const moved = oldSkeleton(kink).filter((side, k) => side !== oldSkeleton(track.raceCurv)[k]).length;
    assert.ok(moved >= 3, `the negative control: the old rule moves ${moved} slots on the kinked line`);
    // The corners: the inside of the racing line's bend (+ = a right-hander, the normal's side).
    const corners = makeDirector(track, null).director.posts.filter((post) => Math.abs(track.curvature[post.i]) > 0.0025 && post.type === 'post');
    assert.ok(corners.length >= 2 && corners.every((post) => post.side === Math.sign(track.raceCurv[post.i])), 'a corner post stands on the inside');
    console.log(`  ${base.length} posts; wave and kink: 0 moved; the old rule moves ${moved} on the kink; ${corners.length} corner posts inside`);
});

if (GUARD.toggle === 'heli') check('W3a flicker-safe level (LD-3, LD-A16; TV_GUARD.toggle \'heli\'): setFlickerSafe(true) films every slot from one heli on a fixed bearing — no car shot with car shots on, no tower, no low shot, one cut at the switch and none over the next lap (a repeated setFlickerSafe(true) mid-lap, as Game\'s #applyFlickerSafe re-applies its settings, cuts nothing), the camera never jumps, the scenery\'s helicopter unused; off again, posts and car shots come back', () => {
    const { rig, world } = makeRig(cams);
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    // A scenery helicopter on the first straight: the ordinary heli filmed from it within 250 m (until LD-A131 §2).
    const helicopter = new THREE.Object3D();
    helicopter.position.set(track.xs[40] + 30, 60, track.zs[40]);
    helicopter.updateMatrixWorld();
    const director = createTvDirector(camera, track, null, { rig, helicopter, loop: true });
    director.start(fastFrames);
    play(director, camera, 30, { rig, world, cams });
    director.setFlickerSafe(true);
    const serial = director.cutSerial;
    let step = 0;
    let previous = null;
    let onHelicopter = 0;
    const calm = play(director, camera, lapFrames + 60, {
        each: (entry) => {
            // Re-applied with no change (the review's case: a settings re-apply during a replay): no cut.
            if (entry.k === 300) director.setFlickerSafe(true);
            if (previous !== null) step = Math.max(step, camera.position.distanceTo(previous));
            previous = camera.position.clone();
            if (camera.position.distanceTo(helicopter.position) < 1e-6) onHelicopter++;
        },
    });
    assert.ok(calm.every((entry) => entry.type === 'heli' && !entry.onCar && entry.near === EXTERNAL_NEAR), `types ${[...new Set(calm.map((entry) => entry.type))]}`);
    assert.ok(calm.every((entry) => entry.serial === serial + 1), `cutSerial ${serial} → ${[...new Set(calm.map((entry) => entry.serial))]}: one cut at the switch, none after`);
    // The car's travel (1 m a frame at 60 m/s) plus the orbit (HELI_RATE over 75 m) and the zoom's ease: well under 2 m.
    assert.ok(step < 2, `the camera moved ${step.toFixed(2)} m in one frame`);
    assert.equal(onHelicopter, 0, 'the scenery helicopter filmed under flicker-safe');
    director.setFlickerSafe(false);
    const back = play(director, camera, 2 * lapFrames, { rig, world, cams });
    const types = new Set(back.map((entry) => entry.type));
    assert.ok(types.has('tcam') && types.has('tv'), `types after: ${[...types]}`);
    console.log(`  ${calm.length} frames on one heli, largest step ${step.toFixed(2)} m; off again: ${[...types].join(', ')}`);
});

check(`W3a phone path (options.lowPower, Game passes its lowPower): every slot ${GUARD.phone === 'heli' ? '(TVD-3 L1: low slots too)' : 'but a low one'} films from one heli on a fixed bearing, no car shot with car shots on, no post or tower; a cut only into or out of a low shot; flicker-safe on top takes the low shots too`, () => {
    const { rig, world } = makeRig(cams);
    const { camera, director } = makeDirector(track, rig, null, { lowPower: true });
    director.start(fastFrames);
    const log = play(director, camera, 2 * lapFrames, { rig, world, cams });
    const types = new Set(log.map((entry) => entry.type));
    // TVD-3 L1 (TV_GUARD.phone 'heli'): the heli alone; L2 ('pass') and tvd-7 ('low', or a director without the key):
    // the heli and low shots.
    assert.deepEqual([...types].sort(), GUARD.phone === 'heli' ? ['heli'] : ['heli', 'low'], `types ${[...types]}`);
    assert.ok(log.every((entry) => !entry.onCar && entry.near === EXTERNAL_NEAR), 'no car shot on the phone path');
    let cuts = 0;
    for (let k = 1; k < log.length; k++) {
        if (log[k].serial !== log[k - 1].serial) {
            cuts++;
            assert.ok(log[k].type === 'low' || log[k - 1].type === 'low', `frame ${k}: a cut ${log[k - 1].type} → ${log[k].type}`);
        }
    }
    director.setFlickerSafe(true);
    const calm = play(director, camera, lapFrames, { rig, world, cams });
    // TV_GUARD.toggle 'still' (tvd-6c): the fixed cameras, filed as trackside 'tv' shots.
    const calmType = GUARD.toggle === 'still' ? 'tv' : 'heli';
    assert.ok(calm.every((entry) => entry.type === calmType), `flicker-safe on the phone path: ${calmType} alone`);
    console.log(`  ${log.length} frames: heli ${log.filter((entry) => entry.type === 'heli').length}, low ${log.filter((entry) => entry.type === 'low').length}, ${cuts} cuts (all at a low shot)`);
});

// ── W3a TVD-2 (LD-A22 as amended by LD-A23) ─────────────────────────────────

/** Per frame: shot type, follow, onCar, serial, camera position, quaternion and FOV, the car's position. */
function poseLog(director, camera, count, each = null) {
    const log = [];
    for (let k = 0; k < count; k++) {
        director.update(DT);
        const entry = {
            k,
            type: director.shot.type,
            follow: director.shot.follow,
            onCar: director.onCar,
            serial: director.cutSerial,
            position: camera.position.toArray(),
            quaternion: camera.quaternion.toArray(),
            fov: camera.fov,
            car: [director.car.x, director.car.y, director.car.z],
        };
        log.push(entry);
        each?.(entry, camera);
    }
    return log;
}

/** A scenery helicopter 30 m beside row `row`, 60 m up (until LD-A131 §2 the ordinary heli filmed from it within 250 m). */
function helicopterAt(onTrack, row) {
    const helicopter = new THREE.Object3D();
    helicopter.position.set(onTrack.xs[row] + 30, 60, onTrack.zs[row]);
    helicopter.updateMatrixWorld();
    return helicopter;
}

const distance3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

check(`W3a TVD-2, the pinned guard (part 2a; TVD-3): the director's own TV_GUARD is follow '${PINNED_GUARD.follow}', carSlotHeli ${PINNED_GUARD.carSlotHeli.join(' + ')}, strip '${PINNED_GUARD.strip}', toggle '${PINNED_GUARD.toggle}', heliHold ${PINNED_GUARD.heliHold} s, fixed cameras ${PINNED_GUARD.still.aim} m / ${PINNED_GUARD.still.fov}°, phone '${PINNED_GUARD.phone.join("' or '")}', stillSight '${PINNED_GUARD.stillSight.join("' or '")}', L2 ${PINNED_GUARD.pass.metres} m / ${PINNED_GUARD.pass.gap} s, phoneStill '${PINNED_GUARD.phoneStill.join("' or '")}' with one of its lens's ${PINNED_GUARD.phoneStillRanges.pass.length} tables, stillSightAt ${PINNED_GUARD.stillSightAt.map((list) => list.join(' + ')).join(' or ')}, tunnelStill '${PINNED_GUARD.tunnelStill.join("' or '")}' with its data, postSideAt ${JSON.stringify(PINNED_GUARD.postSideAt)}: a flipped switch line or a changed table fails here`, () => {
    const own = tvDirectorModule.TV_GUARD;
    assert.ok(own, 'the director exports no TV_GUARD (a director older than TVD-2)');
    assert.deepEqual(Object.keys(own).sort(), Object.keys(PINNED_GUARD).sort(), 'TV_GUARD has other keys than the pinned guard');
    // TVD-3 stage 1b: a key whose pinned value is an array holds one of the candidates' values until its rule chooses.
    // TVD-3c: the PHONE_STILL table is one of its phone lens's candidates' tables (rules-c.md's lists).
    const lists = [PINNED_GUARD.carSlotHeli];
    // TVD-3c c2b: stillSightAt holds one of its candidate lists (LD-A38.2's side and its g1 control) until c2b-2 narrows it.
    const special = ['phoneStillRanges', 'stillSightAt'];
    assert.ok(PINNED_GUARD.stillSightAt.some((list) => JSON.stringify(list) === JSON.stringify([...(own.stillSightAt ?? [])])), `TV_GUARD.stillSightAt ${JSON.stringify(own.stillSightAt)} is none of the pinned ${JSON.stringify(PINNED_GUARD.stillSightAt)}`);
    const chosen = Object.fromEntries(Object.entries(PINNED_GUARD).filter(([key, value]) => !special.includes(key) && (!Array.isArray(value) || typeof value[0] !== 'string' || lists.includes(value))));
    for (const [key, values] of Object.entries(PINNED_GUARD).filter(([key]) => !special.includes(key) && !(key in chosen))) {
        assert.ok(values.includes(own[key]), `TV_GUARD.${key} '${own[key]}' is none of the pinned candidates' ${values.join(', ')}`);
    }
    const plain = (guard) => JSON.parse(JSON.stringify(Object.fromEntries(Object.keys(chosen).map((key) => [key, guard[key]]))));
    assert.deepEqual(plain(own), plain(chosen), 'TV_GUARD differs from the pinned guard');
    const tables = PINNED_GUARD.phoneStillRanges[own.phone] ?? [];
    const asPlain = (table) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(table))).sort(([a], [b]) => a.localeCompare(b))));
    assert.ok(tables.some((table) => asPlain(table) === asPlain(own.phoneStillRanges)), `TV_GUARD.phoneStillRanges is none of the pinned ${own.phone} line's tables (${Object.keys(own.phoneStillRanges ?? {}).length} circuits: ${asPlain(own.phoneStillRanges ?? {}).slice(0, 160)})`);
});

check(`W3a TVD-2, hunk 4's key (LD-A22.1 as amended): shot.follow is true exactly on the frames of a heli on the orbit that rides with the car — under TV_GUARD.follow '${GUARD.follow}' ${GUARD.follow === 'all' ? 'every such heli' : 'only the calm and lowPower heli'} — never on a post, a low or a car shot; no frame from the scenery's helicopter, 30 m from the car's road (LD-A131 §2: the picture jumped to it and back inside a shot); a following camera moves with the car; false before start and after stop()`, () => {
    assert.ok(GUARD.follow === 'all' || GUARD.follow === 'calm', `TV_GUARD.follow '${GUARD.follow}' (a director without TVD-2's shot.follow)`);
    const heliPost = makeDirector(track, null).director.posts.find((post) => post.type === 'heli');
    assert.ok(heliPost, 'the stadium has a heli slot');
    const runs = [
        { label: 'desktop, no scenery helicopter', extra: {}, follows: GUARD.follow === 'all' },
        { label: 'desktop, the scenery helicopter at the heli slot', extra: { helicopter: helicopterAt(track, heliPost.i) }, follows: GUARD.follow === 'all' },
        { label: 'lowPower', extra: { lowPower: true }, follows: true },
        { label: 'flicker-safe', extra: { helicopter: helicopterAt(track, heliPost.i) }, calm: true, follows: GUARD.toggle === 'heli' },
    ];
    const summary = [];
    for (const run of runs) {
        const { rig, world } = makeRig(cams);
        const { camera, director } = makeDirector(track, rig, null, run.extra);
        assert.equal(director.shot.follow, false, `${run.label}: before start`);
        director.start(fastFrames);
        if (run.calm) {
            director.setFlickerSafe(true);
        }
        const helicopterPosition = run.extra.helicopter?.position.toArray() ?? null;
        let followed = 0;
        let onHelicopter = 0;
        let previous = null;
        const log = poseLog(director, camera, 2 * lapFrames, (entry) => {
            const atHelicopter = helicopterPosition !== null && distance3(entry.position, helicopterPosition) < 1e-6;
            const orbit = entry.type === 'heli' && !atHelicopter;
            assert.equal(entry.follow, orbit && run.follows, `${run.label}, frame ${entry.k}: ${entry.type}${atHelicopter ? ' (scenery helicopter)' : ''} follow ${entry.follow}`);
            if (atHelicopter) {
                onHelicopter++;
            }
            if (entry.follow && previous !== null && previous.serial === entry.serial) {
                // A following camera keeps pace with the car (the orbit turns at 0.15 rad/s: a small share of it).
                const moved = distance3(entry.position, previous.position);
                const carMoved = distance3(entry.car, previous.car);
                assert.ok(moved > 0.5 * carMoved, `${run.label}, frame ${entry.k}: the camera moved ${moved.toFixed(3)} m against the car's ${carMoved.toFixed(3)} m`);
                followed++;
            }
            previous = entry;
        });
        assert.equal(onHelicopter, 0, `${run.label}: ${onHelicopter} frames from the scenery helicopter`);
        // Under TV_GUARD.toggle 'still' the toggle films no heli: every frame must follow nothing (checked above).
        assert.ok(log.some((entry) => entry.type === 'heli') || (run.calm && GUARD.toggle === 'still'), `${run.label}: heli frames`);
        if (run.follows) {
            assert.ok(followed > 0, `${run.label}: no following heli frame`);
        }
        director.stop();
        assert.equal(director.shot.follow, false, `${run.label}: after stop()`);
        summary.push(`${run.label}: ${log.filter((entry) => entry.follow).length} following frames, ${onHelicopter} on the helicopter`);
        rig.dispose();
    }
    console.log(`  ${summary.join('; ')}`);
});

check('W3a TVD-2, hunk 4 in Game.js: #feedSurfaceMotion feeds the car\'s speed to the road in a TV shot on the car or under a following heli (tvDirector.shot?.follow), 0 in every other TV shot and for the stand-in, which has no shot (a replay waiting for the chunk); chase and onboard always the speed', () => {
    const game = codeOf('Game.js');
    // The regex pins the one literal expression; `along` below is that literal, evaluated on stand-ins for `this`.
    const line = /const alongSpeed = view === 'tv' && !this\.tvDirector\.onCar && this\.tvDirector\.shot\?\.follow !== true \? 0 : Math\.abs\(speed\);/.exec(game);
    assert.ok(line, 'Game.js #feedSurfaceMotion keys the road speed on tvDirector.shot?.follow (hunk 4)');
    const standIn = /const TV_DIRECTOR_STANDIN = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(game);
    assert.ok(standIn, 'Game.js holds TV_DIRECTOR_STANDIN');
    assert.ok(!/\bshot\b/.test(standIn[1]), 'the stand-in carries no shot (Game reads it optionally)');
    function along(view, speed) {
        return view === 'tv' && !this.tvDirector.onCar && this.tvDirector.shot?.follow !== true ? 0 : Math.abs(speed);
    }
    const speedOf = (director, view) => along.call({ tvDirector: director }, view, -42);
    const standInObject = { onCar: false };
    assert.equal(speedOf(standInObject, 'tv'), 0, 'the stand-in: 0');
    assert.equal(speedOf({ onCar: false, shot: { follow: false } }, 'tv'), 0, 'a post or the scenery helicopter: 0');
    assert.equal(speedOf({ onCar: false, shot: { follow: true } }, 'tv'), 42, 'a following heli: the speed');
    assert.equal(speedOf({ onCar: true, shot: { follow: false } }, 'tv'), 42, 'a car shot: the speed');
    assert.equal(speedOf(standInObject, 'chase'), 42, 'chase: the speed');
    assert.equal(speedOf(standInObject, 'onboard'), 42, 'onboard: the speed');
});

check(`W3a TVD-2, the desktop car slot (LD-A22.2 as amended): on ${GUARD.carSlotHeli.join(' and ')} no car shot — the car slot films from the heli on the following orbit (never the scenery's helicopter, even within range); every other circuit keeps its car shots`, () => {
    assert.deepEqual([...GUARD.carSlotHeli].sort(), ['red_bull_ring', 'suzuka'], `TV_GUARD.carSlotHeli ${GUARD.carSlotHeli}`);
    const run = (slug, withHelicopter) => {
        const onTrack = stadiumTrack(slug);
        const { rig, world } = makeRig(cams);
        const probe = makeDirector(onTrack, null).director;
        const carPost = probe.posts.find((post) => post.type === 'tcam');
        const helicopter = withHelicopter ? helicopterAt(onTrack, carPost.i) : null;
        const { camera, director } = makeDirector(onTrack, rig, null, helicopter ? { helicopter } : {});
        director.start(framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST));
        const log = poseLog(director, camera, 2 * lapFrames);
        rig.dispose();
        return { log, helicopter: helicopter?.position.toArray() ?? null };
    };
    const plain = run('tv-synthetic', true);
    const carFrames = plain.log.filter((entry) => entry.type === 'tcam').map((entry) => entry.k);
    assert.ok(carFrames.length > 60, `the synthetic circuit films car shots (${carFrames.length} frames)`);
    for (const slug of ['spa', 'vegas']) {
        const other = run(slug, true);
        assert.ok(other.log.filter((entry) => entry.type === 'tcam').length === carFrames.length, `${slug} keeps its car shots`);
    }
    for (const slug of GUARD.carSlotHeli) {
        const tree = run(slug, true);
        assert.ok(tree.log.every((entry) => entry.type !== 'tcam' && !entry.onCar), `${slug}: a car shot`);
        for (const k of carFrames) {
            const entry = tree.log[k];
            assert.equal(entry.type, 'heli', `${slug}, frame ${k} (a car shot on the synthetic circuit): ${entry.type}`);
            assert.ok(distance3(entry.position, tree.helicopter) > 1e-3, `${slug}, frame ${k}: the car slot filmed from the scenery helicopter`);
            assert.equal(entry.follow, GUARD.follow === 'all', `${slug}, frame ${k}: follow ${entry.follow} under TV_GUARD.follow '${GUARD.follow}'`);
        }
    }
    console.log(`  ${carFrames.length} car-shot frames on the synthetic circuit, Spa and Las Vegas; the heli on the orbit films them on ${GUARD.carSlotHeli.join(' and ')}`);
});

check(`W3a TVD-2, the Strip (LD-A22.1 item 6), TV_GUARD.strip '${GUARD.strip}': Las Vegas with a lowPower device ${GUARD.strip === 'w2' ? 'films W2\'s shot mix, frame for frame what a desktop films there (posts, car shots, the heli)' : GUARD.strip === 'hold' ? `re-cuts its heli every ${GUARD.heliHold} s at most (the orbit opens again)` : 'films like any circuit (the heli and low shots)'}; every other circuit keeps the phone path`, () => {
    assert.ok(['heli', 'w2', 'hold'].includes(GUARD.strip), `TV_GUARD.strip '${GUARD.strip}'`);
    const run = (slug, lowPower) => {
        const onTrack = stadiumTrack(slug);
        const { rig } = makeRig(cams);
        const { camera, director } = makeDirector(onTrack, rig, null, { lowPower });
        director.start(framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST));
        const log = poseLog(director, camera, 2 * lapFrames);
        rig.dispose();
        return log;
    };
    const same = (a, b) => a.length === b.length && a.every((entry, k) => entry.type === b[k].type && entry.serial === b[k].serial && entry.onCar === b[k].onCar && entry.fov === b[k].fov && entry.position.every((v, n) => v === b[k].position[n]) && entry.quaternion.every((v, n) => v === b[k].quaternion[n]));
    // The longest stretch of frames one heli films without a cut (s).
    const longestHeli = (log) => {
        let longest = 0;
        let run = 0;
        for (let k = 0; k < log.length; k++) {
            run = log[k].type === 'heli' && k > 0 && log[k - 1].type === 'heli' && log[k - 1].serial === log[k].serial ? run + 1 : log[k].type === 'heli' ? 1 : 0;
            longest = Math.max(longest, run);
        }
        return longest * DT;
    };
    const phoneElsewhere = run('tv-synthetic', true);
    const phoneVegas = run('vegas', true);
    const desktopVegas = run('vegas', false);
    // TVD-3 L1 (TV_GUARD.phone 'heli'): the phone path elsewhere is the heli alone.
    const phoneLenses = GUARD.phone === 'heli' ? ['heli'] : ['heli', 'low'];
    assert.deepEqual([...new Set(phoneElsewhere.map((entry) => entry.type))].sort(), phoneLenses, `the phone path elsewhere: ${phoneLenses.join(' and ')}`);
    const elsewhere = longestHeli(phoneElsewhere);
    assert.ok(elsewhere > GUARD.heliHold + 1, `the phone path's longest heli elsewhere ${elsewhere.toFixed(1)} s (the test needs one longer than ${GUARD.heliHold} s)`);
    if (GUARD.strip === 'w2') {
        assert.ok(same(phoneVegas, desktopVegas), 'Las Vegas on a lowPower device films frame for frame like a desktop (W2\'s mix)');
        assert.ok(phoneVegas.some((entry) => entry.type === 'tcam') && phoneVegas.some((entry) => entry.type === 'tv'), 'W2\'s mix holds posts and car shots');
    } else if (GUARD.strip === 'hold') {
        const vegas = longestHeli(phoneVegas);
        assert.ok(vegas <= GUARD.heliHold + DT + 1e-9, `Las Vegas: a heli held ${vegas.toFixed(2)} s (at most ${GUARD.heliHold} s)`);
        assert.ok(phoneVegas.some((entry, k) => k > 0 && entry.type === 'heli' && phoneVegas[k - 1].type === 'heli' && entry.serial !== phoneVegas[k - 1].serial), 'Las Vegas: a heli re-cut to a heli');
        assert.deepEqual([...new Set(phoneVegas.map((entry) => entry.type))].sort(), phoneLenses, 'Las Vegas keeps the phone path\'s lenses');
    } else {
        assert.ok(same(phoneVegas, phoneElsewhere), 'Las Vegas on a lowPower device films like any circuit');
    }
    console.log(`  longest phone heli elsewhere ${elsewhere.toFixed(1)} s, on Las Vegas ${longestHeli(phoneVegas).toFixed(1)} s; Las Vegas phone lenses ${[...new Set(phoneVegas.map((entry) => entry.type))].sort().join(', ')}`);
});

if (GUARD.toggle === 'still') check('W3a TVD-2, the toggle\'s fixed cameras (lead item 8, TV_GUARD.toggle \'still\'): under „Без мигащи ефекти" every frame comes from a fixed camera at a clear post (no low lens, no heli slot): within a shot the camera neither moves, turns nor zooms, it only cuts, and the car crosses its frame; no car shot; at most one cut a second, every shot 1 s or longer; a repeated setFlickerSafe(true) cuts nothing; off again, posts and car shots come back; the phone path too', () => {
    for (const lowPower of [false, true]) {
        const { rig, world } = makeRig(cams);
        const { camera, director } = makeDirector(track, rig, null, { lowPower, helicopter: helicopterAt(track, 40) });
        const posts = director.posts;
        director.start(fastFrames);
        play(director, camera, 30, { rig, world, cams });
        director.setFlickerSafe(true);
        const frustum = new THREE.Frustum();
        const projection = new THREE.Matrix4();
        const carPoint = new THREE.Vector3();
        let inFrame = 0;
        const shots = new Map();
        const log = poseLog(director, camera, 2 * lapFrames, (entry, cam) => {
            if (entry.k === 300) {
                director.setFlickerSafe(true);
            }
            projection.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
            frustum.setFromProjectionMatrix(projection);
            const seen = frustum.containsPoint(carPoint.set(entry.car[0], entry.car[1] + 0.6, entry.car[2]));
            inFrame += seen ? 1 : 0;
            const shot = shots.get(entry.serial) ?? { frames: 0, seen: 0, first: entry };
            shot.frames++;
            shot.seen += seen ? 1 : 0;
            shots.set(entry.serial, shot);
        });
        const label = lowPower ? 'lowPower' : 'desktop';
        assert.ok(log.every((entry) => entry.type === 'tv' && !entry.onCar && !entry.follow), `${label}: types ${[...new Set(log.map((entry) => entry.type))]}`);
        for (let k = 1; k < log.length; k++) {
            if (log[k].serial === log[k - 1].serial) {
                assert.deepEqual(log[k].position, log[k - 1].position, `${label}, frame ${k}: the camera moved inside a shot`);
                assert.deepEqual(log[k].quaternion, log[k - 1].quaternion, `${label}, frame ${k}: the camera turned inside a shot`);
                assert.equal(log[k].fov, log[k - 1].fov, `${label}, frame ${k}: the camera zoomed inside a shot`);
            }
        }
        const allowed = posts.filter((post) => post.clear === true && (post.type === 'post' || post.type === 'tcam'));
        for (const [serial, shot] of shots) {
            const at = allowed.find((post) => distance3([post.x, post.y, post.z], shot.first.position) < 1e-6);
            assert.ok(at, `${label}, shot ${serial}: the camera stands at no clear post`);
            if (shot !== shots.get(log[log.length - 1].serial) && shot !== shots.get(log[0].serial)) {
                assert.ok(shot.frames * DT >= 1, `${label}, shot ${serial}: ${(shot.frames * DT).toFixed(2)} s`);
                assert.ok(shot.seen > 0, `${label}, shot ${serial}: the car never crossed the frame`);
            }
        }
        const cuts = shots.size - 1;
        assert.ok(cuts / (log.length * DT) <= 1, `${label}: ${cuts} cuts in ${(log.length * DT).toFixed(1)} s`);
        assert.ok(inFrame / log.length >= 0.4, `${label}: the car in frame on ${(100 * inFrame / log.length).toFixed(0)} % of the frames`);
        director.setFlickerSafe(false);
        const back = play(director, camera, 2 * lapFrames, { rig, world, cams });
        const types = new Set(back.map((entry) => entry.type));
        assert.ok(lowPower ? types.has('heli') : types.has('tcam') && types.has('tv'), `${label}, off again: ${[...types]}`);
        console.log(`  ${label}: ${shots.size} fixed cameras over ${(log.length * DT).toFixed(1)} s, the car in frame on ${(100 * inFrame / log.length).toFixed(0)} % of the frames; off again: ${[...types].join(', ')}`);
        rig.dispose();
    }
});

// ── W3a TVD-3 (LD-A34) ────────────────────────────────────────────────────────

check(`W3a TVD-3 L1 (LD-A34.6), TV_GUARD.phone '${GUARD.phone}': the phone path (options.lowPower) with the toggle off ${GUARD.phone === 'heli' ? 'films no frame from a low lens: every slot, low slots too, from the heli that follows the car on a fixed bearing, one shot over two laps (no cut after the start) and the camera never jumps; a seek onto a low slot opens that heli at the long lens\'s seed (at most 30°, not the low lens\'s 45°)' : 'films its low slots with the low lens (tvd-7)'}; the desktop keeps its low shots, and so does Las Vegas on a phone (W2's mix, STRIP_W2)`, () => {
    assert.ok(['low', 'heli', 'pass'].includes(GUARD.phone), `TV_GUARD.phone '${GUARD.phone}' (a director without TVD-3's L1)`);
    const { rig, world } = makeRig(cams);
    const { camera, director } = makeDirector(track, rig, null, { lowPower: true });
    director.start(fastFrames);
    director.update(DT);
    const first = director.cutSerial;
    let step = 0;
    const previous = camera.position.clone();
    const log = play(director, camera, 2 * lapFrames, {
        rig,
        world,
        cams,
        each: () => {
            step = Math.max(step, camera.position.distanceTo(previous));
            previous.copy(camera.position);
        },
    });
    const lows = log.filter((entry) => entry.type === 'low').length;
    const cuts = log.filter((entry, k) => entry.serial !== (k === 0 ? first : log[k - 1].serial)).length;
    // A seek onto each low slot: the car 140 m before it, inside PICK_MIN–PICK_MAX, where a slot 180 m from the next is
    // the only pick. The desktop control films the same slot with the low lens (its 45° seed), so the seek lands on it.
    const lowSlots = director.posts.filter((post) => post.type === 'low');
    const desk = makeDirector(track, null);
    desk.director.setCarShots(false);
    desk.director.start(fastFrames);
    const opens = [];
    for (const slot of lowSlots) {
        const s = slot.i * track.spacing - 140;
        if (s < 0) {
            continue;
        }
        director.seek(s / (fastCount - 1));
        director.update(DT);
        desk.director.seek(s / (fastCount - 1));
        desk.director.update(DT);
        opens.push({ phone: [director.shot.type, camera.fov], desktop: [desk.director.shot.type, desk.camera.fov] });
    }
    assert.ok(opens.length >= 2 && opens.every((open) => open.desktop[0] === 'low' && open.desktop[1] >= 45 - 1e-6), `the desktop control: each seek lands on its low slot (${opens.map((open) => `${open.desktop[0]} ${open.desktop[1].toFixed(1)}°`).join(', ')})`);
    if (GUARD.phone === 'heli') {
        assert.equal(lows, 0, `${lows} frames from a low lens on the phone path`);
        assert.ok(log.every((entry) => entry.type === 'heli' && !entry.onCar && entry.near === EXTERNAL_NEAR), `types ${[...new Set(log.map((entry) => entry.type))]}`);
        assert.equal(cuts, 0, `${cuts} cuts over two laps after the start (one heli shot)`);
        // The car's travel (1 m a frame at 60 m/s) plus the orbit (HELI_RATE over 75 m) and the zoom's ease.
        assert.ok(step < 2, `the camera moved ${step.toFixed(2)} m in one frame`);
        assert.ok(opens.every((open) => open.phone[0] === 'heli' && open.phone[1] <= 30), `a seek onto a low slot opens the heli at ${opens.map((open) => `${open.phone[0]} ${open.phone[1].toFixed(1)}°`).join(', ')}`);
    } else {
        assert.ok(lows > 0 && cuts > 0, `the low lens films its slots (${lows} low frames, ${cuts} cuts)`);
        assert.ok(opens.every((open) => open.phone[0] === 'low'), 'a seek onto a low slot opens the low lens');
    }
    const deskLog = play(desk.director, desk.camera, lapFrames);
    assert.ok(deskLog.some((entry) => entry.type === 'low'), 'the desktop films its low slots');
    const vegasTrack = stadiumTrack('vegas');
    const vegas = makeDirector(vegasTrack, null, null, { lowPower: true });
    vegas.director.setCarShots(false);
    vegas.director.start(framesAlong(vegasTrack, () => FAST, (3 * vegasTrack.length) / FAST));
    const vegasLog = play(vegas.director, vegas.camera, lapFrames);
    assert.ok(GUARD.strip !== 'w2' || vegasLog.some((entry) => entry.type === 'low'), 'Las Vegas on a phone keeps its low shots (W2\'s mix)');
    console.log(`  phone: ${log.length} frames, ${lows} low, ${cuts} cuts after the start, largest step ${step.toFixed(2)} m; ${opens.length} seeks onto a low slot open at ${opens.map((open) => open.phone[1].toFixed(1)).join('/')}° (desktop ${opens.map((open) => open.desktop[1].toFixed(1)).join('/')}°); desktop low frames ${deskLog.filter((entry) => entry.type === 'low').length}, Las Vegas phone ${vegasLog.filter((entry) => entry.type === 'low').length}`);
    rig.dispose();
});

check(`W3a TVD-3 F6 (LD-A34.7 item 2), TV_GUARD.stillSight '${GUARD.stillSight}': under „Без мигащи ефекти" a cut to a fixed camera that does not see the car yet waits — ${GUARD.stillSight === 'row' ? 'until the director\'s own line test shows its line to the car\'s road row clear' : 'until the car is inside its sight-tested reach (choosePost\'s waiting camera)'} — and the camera on screen holds meanwhile (no cut, no move, the car out of its frame); the case: after a post gap, a fixed camera with a 200 m reach and a building across its far approach`, () => {
    assert.ok(['row', 'reach', 'drawn', 'car'].includes(GUARD.stillSight), `TV_GUARD.stillSight '${GUARD.stillSight}' (a director without TVD-3's F6)`);
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const still = (post) => post.clear === true && (post.type === 'post' || post.type === 'tcam');
    const ahead = (post, car) => ((((post.i - car.trackIndexHint) % track.count) + track.count) % track.count) * track.spacing - car.along;
    // The gap (the reach check's): a grandstand over the first straight; the first post after it is a fixed camera.
    let gap = null;
    for (const centre of [500, 650, 800, 950]) {
        const i = Math.round(centre / track.spacing);
        const bounds = [{ cx: track.xs[i], cz: track.zs[i], radius: 420 }];
        const posts = createTvDirector(camera, track, null, { loop: true, grandstandBounds: bounds }).posts;
        const at = posts.findIndex((post) => post.i > i);
        const before = posts.slice(0, Math.max(0, at)).reverse().find(still);
        if (at > 0 && posts[at].type === 'post' && before) {
            gap = { bounds, after: posts[at], before };
            break;
        }
    }
    assert.ok(gap !== null, 'a post gap between two fixed cameras');
    const { after, before } = gap;
    // Its reach: a crown on its line to the road 260 m back, so 200 m (the reach check's).
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 10, 6).translate(0, 5, 0);
    const far = after.i - Math.round(260 / track.spacing);
    const crownAt = [(after.x + track.xs[far]) / 2, track.ys[far], (after.z + track.zs[far]) / 2];
    const crown = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 1);
    crown.name = 'forest-conifer';
    crown.setMatrixAt(0, new THREE.Matrix4().makeTranslation(crownAt[0], crownAt[1], crownAt[2]));
    // A building across its far approach: on its line to the car's road row where the camera before the gap is passed
    // by 25 m, 60 % of the way out (beyond the 400 m of rows its placement tests), 6 m across, 20 m tall (15 m indexed).
    const dropRow = before.i + Math.round(25 / track.spacing) + 1;
    const across = [after.x + 0.6 * (track.xs[dropRow] - after.x), after.z + 0.6 * (track.zs[dropRow] - after.z)];
    const out = Math.hypot(across[0] - after.x, across[1] - after.z);
    assert.ok(out > 430, `the building ${out.toFixed(0)} m from the camera (beyond its 400 m of tested rows)`);
    const building = boxBuilding([across], 3, 20);
    const box = building.userData.sight.rings[0];
    const obstacles = new THREE.Group();
    obstacles.add(crown, building);
    obstacles.updateMatrixWorld(true);
    // The director's own line test (rowHidden) on this scene: the ray to the centreline row + 0.8 m every SIGHT.step m,
    // stopping SIGHT.end m short; the crown from a quarter of its 10 m to its top, the building to 0.75 of its height.
    const lineHidden = (carRow) => {
        const behind = (((after.i - carRow) % track.count) + track.count) % track.count;
        const j = (((after.i - behind) % track.count) + track.count) % track.count;
        const [tx, ty, tz] = [track.xs[j], track.ys[j] + 0.8, track.zs[j]];
        const length = Math.hypot(tx - after.x, tz - after.z);
        for (let along = SIGHT.step; along < length - SIGHT.end; along += SIGHT.step) {
            const t = along / length;
            const [px, py, pz] = [after.x + (tx - after.x) * t, after.y + (ty - after.y) * t, after.z + (tz - after.z) * t];
            if (Math.hypot(px - crownAt[0], pz - crownAt[2]) < 1.5 && py > crownAt[1] + 2.5 && py < crownAt[1] + 10) return true;
            if (px > box[0][0] && px < box[1][0] && pz > box[0][1] && pz < box[2][1] && py < 15) return true;
        }
        return false;
    };
    const { rig } = makeRig(cams);
    const director = createTvDirector(camera, track, null, { rig, loop: true, grandstandBounds: gap.bounds, obstacles });
    const placed = director.posts.find((post) => post.i === after.i);
    assert.deepEqual([placed.type, placed.x, placed.z, placed.reach], [after.type, after.x, after.z, 200], 'the camera after the gap: where it stands without the obstacles, reach 200');
    assert.ok(lineHidden(dropRow), 'the case: the building hides its line to the car where the camera before the gap is passed');
    const beforeAt = new THREE.Vector3(before.x, before.y, before.z);
    const afterAt = new THREE.Vector3(after.x, after.y, after.z);
    director.setCarShots(false);
    director.start(fastFrames);
    director.setFlickerSafe(true);
    const frustum = new THREE.Frustum();
    const projection = new THREE.Matrix4();
    const carPoint = new THREE.Vector3();
    let drop = null;
    let cut = null;
    let last = null;
    const hold = { frames: 0, moved: 0, cuts: 0, seen: 0 };
    for (let k = 0; k < lapFrames && cut === null; k++) {
        director.update(DT);
        const car = director.car;
        const passed = ahead(before, car) > LAP / 2 ? LAP - ahead(before, car) : 0;
        const onAfter = camera.position.distanceTo(afterAt) < 1e-6;
        if (drop === null && passed > 25) {
            drop = { k, serial: director.cutSerial, onBefore: camera.position.distanceTo(beforeAt) < 1e-6 };
        }
        if (drop !== null && onAfter) {
            cut = { k, ahead: ahead(after, car), row: car.trackIndexHint };
        } else if (drop !== null) {
            hold.frames++;
            hold.moved += camera.position.distanceTo(beforeAt) < 1e-6 ? 0 : 1;
            hold.cuts += director.cutSerial !== drop.serial ? 1 : 0;
            projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            frustum.setFromProjectionMatrix(projection);
            hold.seen += frustum.containsPoint(carPoint.set(car.x, car.y + 0.6, car.z)) ? 1 : 0;
            last = { ahead: ahead(after, car), row: car.trackIndexHint };
        }
    }
    assert.ok(drop !== null && cut !== null, 'the car passes the camera before the gap and the camera after it films');
    assert.ok(drop.onBefore && hold.frames >= 30, `no hold: ${drop.onBefore ? `${hold.frames} frames` : 'the camera before the gap was already gone'} when the car passed it (a cut to the camera after the gap at once)`);
    assert.deepEqual([hold.moved, hold.cuts], [0, 0], 'the camera on screen holds: no move, no cut');
    assert.equal(hold.seen, 0, `the car in the held camera's frame on ${hold.seen} frames (it has passed it)`);
    // TVD-3c: 'drawn' (g1) and 'car' (g2) act only on stillSightAt's circuits; on the stadium they are 'reach'.
    if (GUARD.stillSight !== 'row') {
        assert.ok(cut.ahead <= placed.reach + 1e-6 && last.ahead > placed.reach, `cut to it with the car ${cut.ahead.toFixed(1)} m out (a frame before: ${last.ahead.toFixed(1)} m), reach ${placed.reach} m`);
    } else {
        assert.ok(!lineHidden(cut.row) && lineHidden(last.row), `cut to it when its line to the car's row ${lineHidden(cut.row) ? 'was still hidden' : 'cleared'} (a frame before: ${lineHidden(last.row) ? 'hidden' : 'already clear'}), the car ${cut.ahead.toFixed(1)} m out`);
    }
    console.log(`  the camera before the gap held ${(hold.frames * DT).toFixed(2)} s with the car out of its frame; the camera after it (reach ${placed.reach} m, a building ${out.toFixed(0)} m out across its approach) cut to with the car ${cut.ahead.toFixed(0)} m out`);
    rig.dispose();
    geometry.dispose();
});

// ── W3a TVD-3 stage 1b (LD-A34): L2 and PHONE_STILL ─────────────────────────────

/** The director's pick window's near end (tvDirector.js PICK_MIN) and its hold after the pass (CUT_AFTER), m. */
const PICK_NEAR = 110;
const HOLD_PAST = 25;
/** Per frame: shot type, cutSerial, camera position, quaternion and FOV, the car's lap metre. */
function lapLog(director, camera, count) {
    const log = [];
    for (let k = 0; k < count; k++) {
        director.update(DT);
        log.push({ k, type: director.shot.type, serial: director.cutSerial, position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov, metres: director.car.distance, onCar: director.onCar, progress: director.progress() });
    }
    return log;
}
/** Metres from the car ahead to a post along the lap, [0, length). */
const aheadOf = (onTrack, post, metres) => (((post.i * onTrack.spacing - metres) % onTrack.length) + onTrack.length) % onTrack.length;
/** The shots of a log: {type, from, to, serial, position}. */
function shotsOf(log) {
    const shots = [];
    for (const entry of log) {
        const last = shots[shots.length - 1];
        if (last && last.serial === entry.serial && last.type === entry.type) {
            last.to = entry.k;
        } else {
            shots.push({ type: entry.type, from: entry.k, to: entry.k, serial: entry.serial, position: entry.position });
        }
    }
    return shots;
}

if (GUARD.phone === 'pass') check(`W3a TVD-3 L2 (LD-A34.6, rules.md L2), TV_GUARD.phone 'pass': the phone path (options.lowPower) with the toggle off keeps its low shots, but each ends with one cut to the following heli before the car comes within ${(GUARD.pass.metres > 0 ? GUARD.pass : PINNED_GUARD.pass).metres} m of the lens (the pass is never filmed from the low lens), lasts ${(GUARD.pass.metres > 0 ? GUARD.pass : PINNED_GUARD.pass).gap} s or more and opens with the car ${PICK_NEAR} m out or more; a seek closer than that, a car too fast to fill the second, or the ground hiding the car from the lens at the pick opens the heli instead; the desktop and Las Vegas on a phone keep their low shots through the pass`, () => {
    const PASS = GUARD.pass.metres > 0 ? GUARD.pass : PINNED_GUARD.pass;
    const { rig } = makeRig(cams);
    const { camera, director } = makeDirector(track, rig, null, { lowPower: true });
    director.start(fastFrames);
    const log = lapLog(director, camera, 2 * lapFrames);
    const lowPosts = director.posts.filter((post) => post.type === 'low');
    const at = (position) => lowPosts.find((post) => distance3([post.x, post.y, post.z], position) < 1e-6);
    const shots = shotsOf(log);
    const lows = shots.filter((shot) => shot.type === 'low');
    assert.ok(lows.length >= 2, `L2 keeps the phone low shot: ${lows.length} low shots over two laps`);
    for (const shot of lows) {
        const post = at(shot.position);
        assert.ok(post, `the low shot at frame ${shot.from} films from no low slot`);
        const nearest = Math.min(...log.slice(shot.from, shot.to + 1).map((entry) => aheadOf(track, post, entry.metres)));
        assert.ok(nearest > PASS.metres, `frame ${shot.from}: the low lens filmed the car ${nearest.toFixed(1)} m before it (the pass cut is at ${PASS.metres} m)`);
        const opened = aheadOf(track, post, log[shot.from].metres);
        assert.ok(shot.from === 0 || opened >= PICK_NEAR - 1, `frame ${shot.from}: a low shot opened with the car ${opened.toFixed(1)} m out (under ${PICK_NEAR})`);
        assert.ok((shot.to - shot.from + 1) * DT >= PASS.gap - DT, `frame ${shot.from}: a low shot of ${((shot.to - shot.from + 1) * DT).toFixed(2)} s`);
        const after = log[shot.to + 1];
        if (after) {
            assert.ok(after.type === 'heli' && after.serial !== log[shot.to].serial, `frame ${shot.to + 1}: the low shot ends with a cut to ${after.type}`);
            assert.ok(aheadOf(track, post, after.metres) <= PASS.metres + 1.5, `frame ${shot.to + 1}: the cut to the heli came with the car ${aheadOf(track, post, after.metres).toFixed(1)} m out (the pass at ${PASS.metres} m)`);
        }
    }
    for (let k = 1; k < log.length; k++) {
        if (log[k].serial !== log[k - 1].serial) {
            assert.ok(log[k].type === 'low' || log[k - 1].type === 'low', `frame ${k}: a cut ${log[k - 1].type} → ${log[k].type} (only into or out of a low shot)`);
        }
    }
    // Seeks onto a low slot (60 m/s: one frame a metre): 140 m out opens the low lens, under PICK_MIN the heli.
    const seekOpens = (dir, frames, slot, metres, metresPerFrame) => {
        const frameCount = frames.length / FRAME_STRIDE;
        dir.seek((slot.i * track.spacing - metres) / metresPerFrame / (frameCount - 1));
        dir.update(DT);
        return dir.shot.type;
    };
    const slots = lowPosts.filter((post) => post.i * track.spacing > 200);
    assert.ok(slots.length >= 2, 'two low slots past the start');
    for (const slot of slots) {
        assert.equal(seekOpens(director, fastFrames, slot, 140, 1), 'low', `a seek 140 m before the low slot at row ${slot.i}: the low lens`);
        assert.equal(seekOpens(director, fastFrames, slot, PICK_NEAR - 5, 1), 'heli', `a seek ${PICK_NEAR - 5} m before the low slot at row ${slot.i}: the heli (under PICK_MIN)`);
    }
    // At 90 m/s 120 m out leaves 0.89 s before the pass: the heli; 165 m out 1.39 s: the low lens.
    const fast90 = framesAlong(track, () => 90, (2 * LAP) / 90);
    const quick = makeDirector(track, null, null, { lowPower: true });
    quick.director.setCarShots(false);
    quick.director.start(fast90);
    for (const slot of slots) {
        assert.equal(seekOpens(quick.director, fast90, slot, 165, 1.5), 'low', `90 m/s, a seek 165 m before row ${slot.i}: the low lens`);
        assert.equal(seekOpens(quick.director, fast90, slot, 120, 1.5), 'heli', `90 m/s, a seek 120 m before row ${slot.i}: the heli (the shot would not last ${PASS.gap} s)`);
    }
    // The ground: a mound on the lens's line to the car's road row 165 m out (90 % of the way) hides the car there.
    const slot = slots[0];
    const j = slot.i - Math.round(165 / track.spacing);
    const tx = track.xs[j];
    const tz = track.zs[j];
    const mound = [slot.x + 0.9 * (tx - slot.x), slot.z + 0.9 * (tz - slot.z)];
    const groundHeight = (x, z) => (Math.hypot(x - mound[0], z - mound[1]) < 2 ? 3 : -50);
    const open = makeDirector(track, null, null, { lowPower: true, groundHeight: (x, z) => -50 + 0 * (x + z) });
    const hill = makeDirector(track, null, null, { lowPower: true, groundHeight });
    const same = hill.director.posts.find((post) => post.type === 'low' && distance3([post.x, post.y, post.z], [slot.x, slot.y, slot.z]) < 1e-6);
    assert.ok(same, 'the mound moves no low lens (placement tests the rows up to 150 m)');
    for (const d of [open, hill]) {
        d.director.setCarShots(false);
        d.director.start(fastFrames);
    }
    assert.equal(seekOpens(open.director, fastFrames, slot, 165, 1), 'low', 'without the mound a seek 165 m before the slot opens the low lens');
    assert.equal(seekOpens(hill.director, fastFrames, slot, 165, 1), 'heli', 'with the mound on its line to the car the slot films from the heli (L2\'s ground test)');
    // The desktop and Las Vegas on a phone keep the low shot through the pass.
    const throughPass = (onTrack, lowPower) => {
        const d = makeDirector(onTrack, null, null, { lowPower });
        d.director.setCarShots(false);
        d.director.start(framesAlong(onTrack, () => FAST, (2 * onTrack.length) / FAST));
        const l = lapLog(d.director, d.camera, lapFrames);
        const posts = d.director.posts.filter((post) => post.type === 'low');
        return l.filter((entry) => entry.type === 'low').some((entry) => posts.some((post) => distance3([post.x, post.y, post.z], entry.position) < 1e-6 && aheadOf(onTrack, post, entry.metres) < 5));
    };
    assert.ok(throughPass(track, false), 'the desktop low shot films the pass (L2 is the phone path\'s)');
    assert.ok(GUARD.strip !== 'w2' || throughPass(stadiumTrack('vegas'), true), 'Las Vegas on a phone films W2\'s low shot through the pass');
    console.log(`  phone: ${lows.length} low shots over two laps, ${lows.map((shot) => `${((shot.to - shot.from + 1) * DT).toFixed(2)} s`).join(' / ')}, each cut to the heli ${PASS.metres} m before its lens; ${slots.length} seeks each at 140 / ${PICK_NEAR - 5} m and at 90 m/s 165 / 120 m; the mound turns the slot to the heli`);
    rig.dispose();
});

if (GUARD.phoneStill === 'ranges') check(`W3a TVD-3 PHONE_STILL (LD-A34.2 item 2, LD-A34.3, LD-A34.9; stage 1b; the fix round's FIX-1), TV_GUARD.phoneStill 'ranges': on the phone path with the toggle off a circuit's phoneStillRanges are filmed from the fixed cameras (a static camera at a clear post) and the heli films everywhere else: one cut into a range as the car enters it and one cut out of it as the car leaves it, each at the edge or ${PINNED_GUARD.pass.gap} s after the last cut (the shot on screen holds until then, also when its post is dropped), no fixed camera past a range's end or before its start (a seek before a range opens on the heli), frame for frame as without ranges before the first; cuts ${PINNED_GUARD.pass.gap} s apart or more; the toggle path and the desktop unchanged`, () => {
    // TVD-3c: Monaco's first range is the check's; every Monaco range counts as inside (the candidate entry 3000–3308).
    const monacoRanges = GUARD.phoneStillRanges.monaco ?? PINNED_TABLE.monaco;
    const [from, to] = monacoRanges;
    const gap = GUARD.pass.gap > 0 ? GUARD.pass.gap : PINNED_GUARD.pass.gap;
    // The director's gap at 60 Hz: a cut may come once the frames since the last cut sum to `gap` s.
    const gapFrames = Math.round(gap / DT);
    // The first frame from `edge` on at which a cut may come: `gap` s after the log's last cut (its first frame counts as one).
    const cutAllowedFrom = (log, edge) => {
        let last = 0;
        for (let k = 1; k < edge; k++) {
            if (log[k].serial !== log[k - 1].serial) last = k;
        }
        return Math.max(edge, last + gapFrames);
    };
    const monaco = stadiumTrack('monaco');
    assert.ok(to < monaco.length, 'the range lies on the stadium lap');
    // Each run on a stadium named for the circuit (the geometry is the same under any name; so are the posts, but Monaco's namedRows).
    const run = (slug, lowPower, { calm = false, count = 2 * lapFrames, seekTo = null } = {}) => {
        const onTrack = stadiumTrack(slug);
        const { rig } = makeRig(cams);
        const d = makeDirector(onTrack, rig, null, { lowPower });
        const frames = framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST);
        d.director.start(frames);
        if (calm) {
            d.director.setFlickerSafe(true);
        }
        if (seekTo !== null) {
            // 60 m/s: one replay frame a metre.
            d.director.seek(seekTo / (frames.length / FRAME_STRIDE - 1));
        }
        const l = lapLog(d.director, d.camera, count);
        rig.dispose();
        return { log: l, posts: d.director.posts };
    };
    const same = (a, b, n = Math.min(a.length, b.length)) => a.slice(0, n).every((entry, k) => entry.type === b[k].type && entry.serial === b[k].serial && entry.fov === b[k].fov && entry.position.every((v, i) => v === b[k].position[i]) && entry.quaternion.every((v, i) => v === b[k].quaternion[i]));
    const phone = run('monaco', true);
    const plain = run('tv-synthetic', true);
    const fixed = phone.posts.filter((post) => post.clear === true && (post.type === 'post' || post.type === 'tcam'));
    const atFixed = (position) => fixed.find((post) => distance3([post.x, post.y, post.z], position) < 1e-6);
    const inside = (metres) => {
        for (let k = 0; k + 1 < monacoRanges.length; k += 2) {
            if (metres >= monacoRanges[k] && metres < monacoRanges[k + 1]) return true;
        }
        return false;
    };
    const firstIn = phone.log.findIndex((entry) => inside(entry.metres));
    assert.ok(firstIn > 0, 'the replay reaches the range');
    assert.ok(same(phone.log, plain.log, firstIn), 'before the first range the phone path films frame for frame as without ranges');
    const shots = shotsOf(phone.log);
    for (let n = 1; n < shots.length; n++) {
        assert.ok((shots[n].from - shots[n - 1].from) * DT >= gap - 1e-9 || shots[n - 1].from === 0, `frame ${shots[n].from}: a cut ${((shots[n].from - shots[n - 1].from) * DT).toFixed(2)} s after the last`);
    }
    for (const shot of shots.filter((s) => s.type === 'tv')) {
        // A fixed camera is cut to only inside a range (the car's metre at the shot's first frame).
        assert.ok(atFixed(shot.position) && inside(phone.log[shot.from].metres), `frame ${shot.from}: a fixed-camera shot opened at ${phone.log[shot.from].metres.toFixed(1)} m${atFixed(shot.position) ? '' : ' off a clear post'}`);
    }
    let entries = 0;
    let exits = 0;
    for (let k = 1; k < phone.log.length; k++) {
        const entry = phone.log[k];
        const prev = phone.log[k - 1];
        if (inside(entry.metres) && !inside(prev.metres)) {
            entries++;
            assert.ok(entry.type === 'tv' && entry.serial !== prev.serial, `frame ${k}: the car enters the range at ${entry.metres.toFixed(1)} m on a ${entry.type} shot${entry.serial === prev.serial ? ' (no cut)' : ''}`);
        }
        if (inside(entry.metres)) {
            assert.ok(entry.type === 'tv' && atFixed(entry.position), `frame ${k} at ${entry.metres.toFixed(1)} m (inside the range): ${entry.type}`);
        } else if (entry.type !== 'tv') {
            assert.equal(entry.type, GUARD.phone === 'heli' ? 'heli' : entry.type, `frame ${k} at ${entry.metres.toFixed(1)} m (outside): ${entry.type}`);
        }
        if (entry.type === 'tv' && prev.type === 'tv' && prev.serial === entry.serial) {
            assert.ok(prev.position.every((v, i) => v === entry.position[i]) && prev.quaternion.every((v, i) => v === entry.quaternion[i]) && prev.fov === entry.fov, `frame ${k}: the fixed camera moved, turned or zoomed`);
        }
        if (entry.type !== 'tv' && prev.type === 'tv') {
            exits++;
            // The cut out: the fixed shot's first frame outside the range is the edge; the cut comes there, or `gap` s
            // after the last cut when that is later (FIX-1: never held on until the car has passed the camera).
            let start = k - 1;
            while (start > 0 && phone.log[start - 1].serial === prev.serial) start--;
            let edge = start;
            while (edge < k && inside(phone.log[edge].metres)) edge++;
            const expected = cutAllowedFrom(phone.log, edge);
            assert.ok(!inside(entry.metres) && k === expected, `frame ${k}: the fixed camera on screen at the range's end cut away at ${entry.metres.toFixed(1)} m, ${((k - edge) * DT).toFixed(2)} s after the end (the cut belongs at frame ${expected}: the end, or ${gap} s after the last cut)`);
        }
    }
    assert.ok(entries >= 2 && exits >= 2, `${entries} entries and ${exits} exits over two laps`);
    // A range whose end falls inside a fixed camera's shot (Baku's 2500–3000 on the stadium: the camera at its 3,240 m
    // post is cut to before the end; stage 1b's held end filmed on with it until the car was HOLD_PAST m past it, 267 m
    // after the end): the cut out comes at the end, or `gap` s after the last cut, never later (FIX-1).
    // TVD-3c: Baku's 2500–3000 by its value (the lines add 1000–1500 before it). TVD-3c c2b: the range that ends at
    // 3,000 m (level 1 merges Baku 1000–3000 into one range; the end and its 3,240 m camera are the case's, unchanged).
    const bakuRanges = GUARD.phoneStillRanges.baku ?? PINNED_TABLE.baku;
    const bAt = bakuRanges.findIndex((v, k) => k % 2 === 1 && v === 3000) - 1;
    const [bFrom, bTo] = bakuRanges.slice(bAt, bAt + 2);
    const baku = run('baku', true);
    const bakuFixed = baku.posts.filter((post) => post.clear === true && (post.type === 'post' || post.type === 'tcam'));
    let ends = 0;
    let latest = 0;
    for (let k = 1; k < baku.log.length; k++) {
        const entry = baku.log[k];
        const prev = baku.log[k - 1];
        if (!(prev.metres < bTo && entry.metres >= bTo && prev.type === 'tv')) {
            continue;
        }
        // The fixed camera on screen as the car crosses the end stands more than HOLD_PAST m past it: a held end shows.
        const post = bakuFixed.find((p) => distance3([p.x, p.y, p.z], prev.position) < 1e-6);
        assert.ok(post && post.i * monaco.spacing - bTo > HOLD_PAST, `Baku ${bFrom}–${bTo}: the fixed camera on screen at the range's end stands at ${post ? (post.i * monaco.spacing).toFixed(0) : '-'} m (the case needs one more than ${HOLD_PAST} m past the end)`);
        let x = k;
        while (x < baku.log.length && baku.log[x].type === 'tv' && baku.log[x].serial === prev.serial) x++;
        const expected = cutAllowedFrom(baku.log, k);
        assert.ok(x === expected && x < baku.log.length && baku.log[x].type !== 'tv', `Baku ${bFrom}–${bTo}: the fixed camera at ${(post.i * monaco.spacing).toFixed(0)} m, on screen at the range's end, cut away at frame ${x} (${x < baku.log.length ? baku.log[x].metres.toFixed(1) : '-'} m, ${((x - k) * DT).toFixed(2)} s after the end; the cut belongs at frame ${expected})`);
        latest = Math.max(latest, (x - k) * DT);
        ends++;
    }
    assert.ok(ends >= 2, `Baku ${bFrom}–${bTo}: ${ends} range ends inside a fixed camera's shot over two laps`);
    // A seek 20 m before the range (under `gap` s at 60 m/s): outside the range the director films, so the shot it opens
    // is the heli, and the entry cut comes `gap` s after that opening with the car inside (stage 1b opened on the
    // range's fixed camera 20 m before it); 120 m before: the heli, and the entry cut at the range.
    const seek = run('monaco', true, { count: 180, seekTo: from - 20 });
    const seekEdge = seek.log.findIndex((entry) => inside(entry.metres));
    const seekEntry = seek.log.findIndex((entry) => entry.type === 'tv');
    const seekExpected = seekEdge > 0 ? cutAllowedFrom(seek.log, seekEdge) : -1;
    assert.ok(seek.log[0].type !== 'tv' && seekEdge > 0 && seekEntry === seekExpected && seek.log.slice(seekEntry).every((entry) => entry.type === 'tv' && atFixed(entry.position)), `a seek 20 m before the range: opens on ${seek.log[0].type} at ${seek.log[0].metres.toFixed(1)} m, the car in the range from frame ${seekEdge}, a fixed camera from frame ${seekEntry} (it belongs at frame ${seekExpected})`);
    assert.ok(seek.log.every((entry) => entry.type !== 'tv' || inside(entry.metres)), 'a seek 20 m before the range: a fixed-camera frame outside the range');
    // A seek 20 m before the range's end (inside it): the shot it opens is the range's fixed camera; the car leaves the
    // range at frame ~20, and the cut out waits for the `gap` s after the opening (held that long past the end, no more).
    const endSeek = run('monaco', true, { count: 180, seekTo: to - 20 });
    const endEdge = endSeek.log.findIndex((entry) => !inside(entry.metres));
    const endCut = endSeek.log.findIndex((entry, k) => k > 0 && entry.serial !== endSeek.log[k - 1].serial);
    const endExpected = endEdge > 0 ? cutAllowedFrom(endSeek.log, endEdge) : -1;
    assert.ok(endSeek.log[0].type === 'tv' && atFixed(endSeek.log[0].position) && inside(endSeek.log[0].metres) && endEdge > 0 && endCut === endExpected && endSeek.log[endCut].type !== 'tv', `a seek 20 m before the range's end: opens on ${endSeek.log[0].type} at ${endSeek.log[0].metres.toFixed(1)} m, leaves the range at frame ${endEdge}, the first cut at frame ${endCut} to ${endCut >= 0 ? endSeek.log[endCut].type : '-'} (it belongs at frame ${endExpected})`);
    // The exit's gap on the drop path (Baku's 0–500 on the stadium at 90 m/s): a seek 24 m before the range's end opens
    // on a fixed camera 64 m ahead, which the hold rules drop (the car HOLD_PAST m past it) inside the cut out's `gap` s
    // wait: the cut still waits for the gap (on the drop alone it came 1–2 frames early, 0.98 s after the opening).
    const [b0From, b0To] = bakuRanges.slice(0, 2);
    const inBaku0 = (metres) => metres >= b0From && metres < b0To;
    const drop = (() => {
        const onTrack = stadiumTrack('baku');
        const d = makeDirector(onTrack, null, null, { lowPower: true });
        const frames = framesAlong(onTrack, () => 90, (3 * onTrack.length) / 90);
        d.director.start(frames);
        d.director.seek((((b0To - 24) / 90) * 60) / (frames.length / FRAME_STRIDE - 1));
        return { log: lapLog(d.director, d.camera, 180), posts: d.director.posts };
    })();
    const dropEdge = drop.log.findIndex((entry) => !inBaku0(entry.metres));
    const dropCut = drop.log.findIndex((entry, k) => k > 0 && entry.serial !== drop.log[k - 1].serial);
    const dropPost = drop.posts.find((p) => p.clear === true && distance3([p.x, p.y, p.z], drop.log[0].position) < 1e-6);
    assert.ok(drop.log[0].type === 'tv' && dropPost && dropEdge > 0 && drop.log[gapFrames - 1].metres - dropPost.i * monaco.spacing > HOLD_PAST, `Baku ${b0From}–${b0To} at 90 m/s, a seek 24 m before the end: opens on ${drop.log[0].type}${dropPost ? ` at the ${(dropPost.i * monaco.spacing).toFixed(0)} m camera` : ''}; the case needs that camera dropped (the car ${HOLD_PAST} m past it) before ${gap} s`);
    assert.ok(dropCut === cutAllowedFrom(drop.log, dropEdge) && dropCut * DT >= gap - 1e-9, `Baku ${b0From}–${b0To} at 90 m/s, a seek 24 m before the end: leaves the range at frame ${dropEdge}, the first cut at frame ${dropCut} (${(dropCut * DT).toFixed(3)} s after the opening; it belongs at frame ${cutAllowedFrom(drop.log, dropEdge)})`);
    const farSeek = run('monaco', true, { count: 180, seekTo: from - 120 });
    const farEntry = farSeek.log.findIndex((entry, k) => k > 0 && entry.type === 'tv' && farSeek.log[k - 1].type !== 'tv');
    assert.ok(farSeek.log[0].type === 'heli' && farEntry > 0 && Math.abs(farSeek.log[farEntry].metres - from) <= 1.5, `a seek 120 m before the range: ${farSeek.log[0].type}, then the entry cut at ${farEntry > 0 ? farSeek.log[farEntry].metres.toFixed(1) : '-'} m`);
    // The lap's wrap counts as a cut: a replay that starts 10 m before the range and loops enters it again right after
    // the wrap, and the entry cut waits `gap` s from the wrap (the wrap and a cut within the second are a flash pair).
    const short = stadiumTrack('monaco');
    const loopFrames = (() => {
        const n = Math.round(short.length / FAST * 60);
        const frames = new Float32Array(n * FRAME_STRIDE);
        for (let k = 0; k < n; k++) {
            const s = from - 10 + k * FAST * DT;
            const u = (((s / short.spacing) % short.count) + short.count) % short.count;
            const i = Math.floor(u);
            const j = (i + 1) % short.count;
            const f = u - i;
            frames[k * FRAME_STRIDE] = short.xs[i] + (short.xs[j] - short.xs[i]) * f;
            frames[k * FRAME_STRIDE + 1] = short.zs[i] + (short.zs[j] - short.zs[i]) * f;
            frames[k * FRAME_STRIDE + 2] = Math.atan2(short.xs[j] - short.xs[i], short.zs[j] - short.zs[i]);
        }
        return frames;
    })();
    const wrapRun = makeDirector(short, null, null, { lowPower: true });
    wrapRun.director.start(loopFrames);
    const wrapLog = lapLog(wrapRun.director, wrapRun.camera, Math.round(short.length / FAST * 60) + 180);
    // The replay's own wrap (its time back to the start), not the start line (the lap metre back to 0).
    const wrapAt = wrapLog.findIndex((entry, k) => k > 0 && entry.progress < wrapLog[k - 1].progress - 0.5);
    const wrapEntry = wrapLog.findIndex((entry, k) => k > wrapAt && entry.type === 'tv' && wrapLog[k - 1].type !== 'tv');
    assert.ok(wrapAt > 0 && wrapLog[wrapAt - 1].type === 'heli' && wrapEntry > wrapAt, `the loop wraps on the heli (${wrapAt > 0 ? wrapLog[wrapAt - 1].type : '-'}) and re-enters the range`);
    assert.ok((wrapEntry - wrapAt) * DT >= gap - DT - 1e-9, `the entry cut came ${((wrapEntry - wrapAt) * DT).toFixed(2)} s after the wrap (at least ${gap} s)`);
    const entryAt = wrapEntry - wrapAt;
    // The real Baku (its range 0–500 starts on the line): a whole lap from the line loops, the slot the heli films at
    // the lap's end is passed right after the wrap, and the cut into the range still waits `gap` s from the wrap.
    const bakuData = JSON.parse(readFileSync(new URL('../../public/game-tracks/baku.json', import.meta.url), 'utf8'));
    const realBaku = createSimFromData(bakuData).track;
    const bakuLoop = makeDirector(realBaku, null, null, { lowPower: true });
    const bakuFrames = framesAlong(realBaku, () => FAST, realBaku.length / FAST);
    bakuLoop.director.start(bakuFrames);
    const bakuLog = lapLog(bakuLoop.director, bakuLoop.camera, bakuFrames.length / FRAME_STRIDE + 240);
    const bakuWrap = bakuLog.findIndex((entry, k) => k > 0 && entry.progress < bakuLog[k - 1].progress - 0.5);
    const bakuCut = bakuLog.findIndex((entry, k) => k > bakuWrap && entry.serial !== bakuLog[k - 1].serial);
    assert.ok(bakuWrap > 0 && bakuCut > bakuWrap && bakuLog[bakuCut].type === 'tv', `the real Baku: the lap wraps (frame ${bakuWrap}) and a fixed camera films its range from the line (${bakuCut > 0 ? bakuLog[bakuCut].type : '-'})`);
    assert.ok((bakuCut - bakuWrap) * DT >= gap - DT - 1e-9, `the real Baku: the first cut after the wrap came ${((bakuCut - bakuWrap) * DT).toFixed(2)} s after it (at least ${gap} s)`);
    // The toggle path and the desktop: no range acts there. On Losail, whose slots no table names.
    assert.ok((GUARD.phoneStillRanges.losail ?? PINNED_TABLE.losail)[0] < monaco.length && namedRows('losail').length === 0, 'Losail has a range on the stadium lap and no named slot');
    assert.ok(same(run('losail', true, { calm: true }).log, run('tv-synthetic', true, { calm: true }).log), 'the toggle path on the phone films as without ranges');
    assert.ok(same(run('losail', false).log, run('tv-synthetic', false).log), 'the desktop films as without ranges');
    console.log(`  Monaco's range ${from}–${to} m on the stadium: ${entries} entries, ${exits} exits over two laps, each at the edge, ${shots.filter((s) => s.type === 'tv').length} fixed-camera shots; Baku's ${bFrom}–${bTo} m ends inside a fixed shot ${ends} times, cut away ${latest.toFixed(2)} s after the end at the latest; a seek 20 m before Monaco's range opens on ${seek.log[0].type} and enters at frame ${seekEntry}, one 20 m before its end leaves at frame ${endCut}; Baku ${b0From}–${b0To} at 90 m/s: the cut out at frame ${dropCut} although its camera was dropped before; after the loop's wrap 10 m before Monaco's range the entry came ${(entryAt * DT).toFixed(2)} s later`);
});

// ── W3a TVD-3c (LD-A36): g1/g2, T1, the ranges ─────────────────────────────────

/** The first frame from `edge` on at which a cut may come: `gap` s after the log's last cut before it. */
function gapFrom(log, edge, gap) {
    let last = 0;
    for (let k = 1; k < edge; k++) {
        if (log[k].serial !== log[k - 1].serial) last = k;
    }
    return Math.max(edge, last + Math.round(gap / DT));
}

if (GUARD.stillSight === 'drawn' || GUARD.stillSight === 'car') check(`W3a TVD-3c g1/g2 (LD-A36.6 item 2), TV_GUARD.stillSight '${GUARD.stillSight}' on stillSightAt's circuits (${(GUARD.stillSightAt.length ? GUARD.stillSightAt : PINNED_GUARD.stillSightAt[0]).join(', ')}): the fixed cameras are placed by the placement rules on the OSM buildings at the height mesh.js draws them (ring r from the ground at its centroid − 0.4 m, height × (0.75 + 0.6 × its hash), not 0.75 × height): a camera whose line to its road passes over the 0.75 × top and under the drawn one stands elsewhere under „Без мигащи ефекти“; the posts the other views film from are unchanged, and another circuit's toggle films from the 0.75 × placement`, () => {
    const at = GUARD.stillSightAt.length ? GUARD.stillSightAt : PINNED_GUARD.stillSightAt[0];
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const plainPosts = createTvDirector(camera, track, null, { loop: true }).posts;
    // A fixed camera on the first straight, and its line to its own road row SIGHT.rows[1] (−40 m) back.
    const post = plainPosts.find((p) => p.type === 'post' && p.clear === true && p.i * track.spacing > 300 && p.i * track.spacing < 1300);
    assert.ok(post, 'a fixed camera on the first straight');
    const row = (((post.i + Math.round(SIGHT.rows[1] / track.spacing)) % track.count) + track.count) % track.count;
    const target = [track.xs[row], track.ys[row] + 0.8, track.zs[row]];
    const span = Math.hypot(target[0] - post.x, target[2] - post.z);
    const along = 4 / span;
    const mid = [post.x + (target[0] - post.x) * along, post.y + (target[1] - post.y) * along, post.z + (target[2] - post.z) * along];
    // mesh.js's own height: 0.75 + 0.6 × hash(7r + 1) of the base, from the ground (none here: 0) − 0.4 m; ring r = 0.
    const hash = Math.sin(1 * 12.9898) * 43758.5453;
    const drawnFactor = 0.75 + (hash - Math.floor(hash)) * 0.6;
    // The base height: its 0.75 × top 0.5 m under the line there, so the director's own model calls the line clear.
    const base = (mid[1] - 0.5) / 0.75;
    const drawnTop = base * drawnFactor - 0.4;
    assert.ok(0.75 * base < mid[1] && drawnTop > mid[1] + 0.2, `the case: the line at ${mid[1].toFixed(2)} m between the 0.75 × top ${(0.75 * base).toFixed(2)} m and the drawn top ${drawnTop.toFixed(2)} m`);
    const building = boxBuilding([[mid[0], mid[2]]], 1, base);
    const obstacles = new THREE.Group();
    obstacles.add(building);
    obstacles.updateMatrixWorld(true);
    const runToggle = (slug) => {
        const onTrack = stadiumTrack(slug);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const director = createTvDirector(cam, onTrack, null, { loop: true, obstacles });
        director.setCarShots(false);
        director.start(framesAlong(onTrack, () => FAST, (2 * onTrack.length) / FAST));
        director.setFlickerSafe(true);
        const log = lapLog(director, cam, lapFrames);
        return { log, posts: director.posts };
    };
    const inScope = runToggle(at[at.length - 1]);
    const outside = runToggle('tv-synthetic');
    const samePosts = (a, b) => a.length === b.length && a.every((p, k) => p.type === b[k].type && p.i === b[k].i && p.x === b[k].x && p.z === b[k].z && p.reach === b[k].reach && p.clear === b[k].clear);
    assert.ok(samePosts(inScope.posts, outside.posts), `the posts every other view films from differ on ${at[at.length - 1]}`);
    const shared = inScope.posts.find((p) => p.i === post.i && p.type === post.type);
    assert.ok(shared && shared.x === post.x && shared.z === post.z && shared.clear === true, 'the shared placement keeps the camera where the 0.75 × model clears it');
    const from = (log) => log.filter((e) => e.type === 'tv' && distance3(e.position, [post.x, post.y, post.z]) < 1e-6).length;
    const blockedThere = from(inScope.log);
    const usedOutside = from(outside.log);
    assert.equal(blockedThere, 0, `on ${at[at.length - 1]} the toggle filmed ${blockedThere} frames from the camera the drawn building blocks`);
    assert.ok(usedOutside > 0, `on tv-synthetic (no g1/g2) the toggle filmed none from it (${usedOutside} frames): the case shows no difference`);
    // The slot is filmed from another of its placement candidates (another side, line or shift), static within a shot.
    const slotRows = new Set(PLACE.shifts.map((m) => (((post.i + Math.round(m / track.spacing)) % track.count) + track.count) % track.count));
    const nearSlot = inScope.log.filter((e) => e.type === 'tv' && Math.abs(e.metres - post.i * track.spacing) < 60);
    assert.ok(nearSlot.length > 0, 'the car passes the slot under the toggle');
    console.log(`  a ${base.toFixed(2)} m building (0.75 × ${(0.75 * base).toFixed(2)} m, drawn ${drawnTop.toFixed(2)} m) 4 m from the camera at ${(post.i * track.spacing).toFixed(0)} m on the line to its −40 m row: on ${at[at.length - 1]} the toggle films 0 frames from it (tv-synthetic: ${usedOutside}); the slot's rows ${[...slotRows].length}, the shared posts unchanged`);
});

if (GUARD.tunnelStill === 'bore') check(`W3a TVD-3c T1 (LD-A36.10), TV_GUARD.tunnelStill 'bore': on a circuit of tunnelStillAt whose data has the gallery (circuit.tunnel), under „Без мигащи ефекти“ and on the phone path inside PHONE_STILL's range, the car inside the bore's metres is filmed only from fixed cameras inside the gallery (inside its walls, under its ceiling, at the listed metres), static within a shot, cut to at the first metre or ${PINNED_GUARD.pass.gap} s after the last cut and cut away at the last metre or ${PINNED_GUARD.pass.gap} s after the last cut, the cuts ${PINNED_GUARD.pass.gap} s apart or more; no bore camera outside those metres, on a circuit without the gallery, or under another name; none on the desktop's moving TV (LD-A118 §2 R2-1: FIX-2's desktop bore cameras out by name)`, () => {
    const cfg = (GUARD.tunnelStillAt.monaco ?? PINNED_GUARD.tunnelStillAt.monaco);
    const gap = GUARD.pass.gap > 0 ? GUARD.pass.gap : PINNED_GUARD.pass.gap;
    const tunnel = { from: 1140, to: 1500 };
    const onTrack = stadiumTrack('monaco');
    const rowFrom = Math.round(tunnel.from / onTrack.spacing);
    const rowTo = Math.round(tunnel.to / onTrack.spacing);
    let half = 0;
    for (let r = rowFrom; r <= rowTo; r++) half = Math.max(half, onTrack.halfWidths[r]);
    const wall = half + 1.6;
    const inGallery = (p) => {
        let best = 0;
        let bestD = Infinity;
        for (let r = rowFrom; r <= rowTo; r++) {
            const d = Math.hypot(p[0] - onTrack.xs[r], p[2] - onTrack.zs[r]);
            if (d < bestD) [best, bestD] = [r, d];
        }
        const lateral = (p[0] - onTrack.xs[best]) * onTrack.nx[best] + (p[2] - onTrack.zs[best]) * onTrack.nz[best];
        return bestD < wall + 2 && Math.abs(lateral) < wall - 0.5 && p[1] - onTrack.ys[best] < 4.6 && p[1] > onTrack.ys[best];
    };
    const run = (slug, { lowPower, calm, circuit }) => {
        const t = stadiumTrack(slug);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const director = createTvDirector(cam, t, circuit, { loop: true, lowPower });
        director.setCarShots(false);
        director.start(framesAlong(t, () => FAST, (2 * t.length) / FAST));
        if (calm) director.setFlickerSafe(true);
        return lapLog(director, cam, lapFrames);
    };
    const inBore = (m) => m >= cfg.from && m < cfg.to;
    for (const [label, opts] of [['the toggle (desktop)', { lowPower: false, calm: true }], ['the toggle (phone)', { lowPower: true, calm: true }], ['the phone path (PHONE_STILL)', { lowPower: true, calm: false }]]) {
        const log = run('monaco', { ...opts, circuit: { tunnel } });
        const enter = log.findIndex((e, k) => k > 0 && inBore(e.metres) && !inBore(log[k - 1].metres));
        const leave = log.findIndex((e, k) => k > enter && !inBore(e.metres) && inBore(log[k - 1].metres));
        assert.ok(enter > 0 && leave > enter, `${label}: the lap crosses the bore's metres`);
        const cutIn = gapFrom(log, enter, gap);
        const cutOut = gapFrom(log, leave, gap);
        for (let k = enter; k < cutOut; k++) {
            const e = log[k];
            if (k >= cutIn) {
                assert.ok(e.type === 'tv' && inGallery(e.position), `${label}, frame ${k} at ${e.metres.toFixed(1)} m: ${e.type} from ${e.position.map((v) => v.toFixed(1)).join(', ')}${e.type === 'tv' ? ' (not inside the gallery)' : ''}`);
                if (k > cutIn && log[k - 1].serial === e.serial) {
                    assert.ok(log[k - 1].position.every((v, i) => v === e.position[i]) && log[k - 1].quaternion.every((v, i) => v === e.quaternion[i]) && log[k - 1].fov === e.fov, `${label}, frame ${k}: the bore camera moved, turned or zoomed`);
                }
            }
        }
        assert.ok(log[cutIn].serial !== log[cutIn - 1].serial, `${label}: no cut into the bore at frame ${cutIn} (${log[cutIn].metres.toFixed(1)} m)`);
        assert.ok(log[cutOut].serial !== log[cutOut - 1].serial && !inGallery(log[cutOut].position), `${label}: no cut out of the bore at frame ${cutOut} (${log[cutOut].metres.toFixed(1)} m)`);
        const shots = shotsOf(log.slice(enter, cutOut + 1));
        for (let n = 1; n < shots.length; n++) {
            assert.ok((shots[n].from - shots[n - 1].from) * DT >= gap - 1e-9, `${label}: a cut ${((shots[n].from - shots[n - 1].from) * DT).toFixed(2)} s after the last inside the bore`);
        }
        const outsideBore = log.filter((e) => !inBore(e.metres) && e.type === 'tv' && inGallery(e.position) && log.indexOf(e) >= cutOut);
        assert.equal(outsideBore.length, 0, `${label}: ${outsideBore.length} frames from a bore camera outside the bore's metres`);
        console.log(`  ${label}: the car in ${cfg.from}–${cfg.to} m filmed from ${new Set(log.slice(cutIn, cutOut).map((e) => e.position.join(','))).size} bore cameras, cut in at ${log[cutIn].metres.toFixed(1)} m and out at ${log[cutOut].metres.toFixed(1)} m, ${shots.length - 1} cuts inside`);
    }
    // W7: the desktop TV with the gallery films from the bore again (desktopStillRanges, its own check below).
    for (const [label, slug, circuit, calm] of [['no gallery in the data', 'monaco', null, true], ['another name', 'tv-synthetic', { tunnel }, true], ['no gallery in the data, the desktop TV', 'monaco', null, false], ['another name, the desktop TV', 'tv-synthetic', { tunnel }, false]]) {
        const log = run(slug, { lowPower: false, calm, circuit });
        const bored = log.filter((e) => e.type === 'tv' && inGallery(e.position)).length;
        assert.equal(bored, 0, `${label}: ${bored} frames from inside the gallery`);
    }
});

if (GUARD.phoneStill === 'ranges') check(`W3a TVD-3c PHONE_STILL's ranges (a36\\rules-c.md's lists): every range of TV_GUARD.phoneStillRanges that lies on the stadium lap, on a stadium named for its circuit, is filmed on the phone path with the toggle off from fixed cameras only once the cut into it has come (at its edge or ${PINNED_GUARD.pass.gap} s after the last cut), and left with one cut at its end (or ${PINNED_GUARD.pass.gap} s after the last cut); the chosen director films outside every range`, () => {
    const table = Object.keys(GUARD.phoneStillRanges).length ? GUARD.phoneStillRanges : PINNED_TABLE;
    const gap = GUARD.pass.gap > 0 ? GUARD.pass.gap : PINNED_GUARD.pass.gap;
    const lapLength = stadiumTrack('tv-synthetic').length;
    let tested = 0;
    const skipped = [];
    for (const [slug, ranges] of Object.entries(table)) {
        const onTrack = stadiumTrack(slug);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const director = createTvDirector(cam, onTrack, null, { loop: true, lowPower: true });
        director.setCarShots(false);
        director.start(framesAlong(onTrack, () => FAST, (2 * onTrack.length) / FAST));
        const log = lapLog(director, cam, lapFrames);
        const fixed = director.posts.filter((p) => p.clear === true && (p.type === 'post' || p.type === 'tcam'));
        const inAny = (m) => {
            for (let k = 0; k + 1 < ranges.length; k += 2) if (m >= ranges[k] && m < ranges[k + 1]) return true;
            return false;
        };
        for (let k = 0; k + 1 < ranges.length; k += 2) {
            const [from, to] = [ranges[k], ranges[k + 1]];
            if (to > lapLength - 20 || from < 50) {
                skipped.push(`${slug} ${from}–${to}`);
                continue;
            }
            const enter = log.findIndex((e, n) => n > 0 && e.metres >= from && log[n - 1].metres < from);
            const leave = log.findIndex((e, n) => n > enter && e.metres >= to && log[n - 1].metres < to);
            assert.ok(enter > 0 && leave > enter, `${slug} ${from}–${to}: the lap crosses the range`);
            const cutIn = gapFrom(log, enter, gap);
            const cutOut = gapFrom(log, inAny(log[leave].metres) ? log.findIndex((e, n) => n > leave && !inAny(e.metres)) : leave, gap);
            assert.ok(log[cutIn].type === 'tv' && log[cutIn].serial !== log[cutIn - 1].serial, `${slug} ${from}–${to}: the cut into the range belongs at frame ${cutIn} (${log[cutIn].metres.toFixed(1)} m), it films ${log[cutIn].type}`);
            for (let n = cutIn; n < leave; n++) {
                const e = log[n];
                assert.ok(e.type === 'tv' && fixed.some((p) => distance3([p.x, p.y, p.z], e.position) < 1e-6), `${slug} ${from}–${to}, frame ${n} at ${e.metres.toFixed(1)} m: ${e.type}${e.type === 'tv' ? ' off a clear post' : ''}`);
            }
            assert.ok(log[cutOut].type !== 'tv' && log[cutOut].serial !== log[cutOut - 1].serial, `${slug} ${from}–${to}: the cut out belongs at frame ${cutOut} (${log[cutOut].metres.toFixed(1)} m), it films ${log[cutOut].type}`);
            tested++;
        }
        for (const e of log) {
            if (!inAny(e.metres) && e.type === 'tv') {
                const n = log.indexOf(e);
                let start = n;
                while (start > 0 && log[start - 1].serial === e.serial) start--;
                let edge = start;
                while (edge < n && inAny(log[edge].metres)) edge++;
                assert.ok(n < gapFrom(log, edge, gap), `${slug}: a fixed-camera frame at ${e.metres.toFixed(1)} m, outside every range past the cut out`);
            }
        }
    }
    assert.ok(tested >= 10, `${tested} ranges tested (skipped: ${skipped.join(', ')})`);
    console.log(`  ${tested} ranges filmed from fixed cameras between their cuts on stadiums named for their circuits; not on the stadium lap: ${skipped.join(', ') || 'none'}`);
});

if (GUARD.tunnelStill === 'bore') check(`W3a TVD-3c c2b, T1's exit gap (LD-A38.9 (T-ii); LD-A26 item 1's "cuts >= 1 s apart"): on a circuit of tunnelStillAt with the gallery, under „Без мигащи ефекти“ (desktop and phone) and on the phone path, a replay sought to a metre past the bore, where a bore camera still films the car's exit and is then cut away, keeps every cut ${PINNED_GUARD.pass.gap} s or more after the last: the cut that follows the bore camera's exit cut waits ${PINNED_GUARD.pass.gap} s from it; a circuit without the gallery is unchanged`, () => {
    const cfg = GUARD.tunnelStillAt.monaco ?? PINNED_GUARD.tunnelStillAt.monaco;
    const gap = GUARD.pass.gap > 0 ? GUARD.pass.gap : PINNED_GUARD.pass.gap;
    const tunnel = { from: 1140, to: 1500 };
    let exits = 0;
    let shortest = Infinity;
    for (const [label, opts] of [['the toggle (desktop)', { lowPower: false, calm: true }], ['the toggle (phone)', { lowPower: true, calm: true }], ['the phone path (PHONE_STILL)', { lowPower: true, calm: false }]]) {
        for (const speed of [FAST, 90]) for (let before = 1; before <= 61; before += 4) {
            const onTrack = stadiumTrack('monaco');
            const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
            const director = createTvDirector(cam, onTrack, { tunnel }, { loop: true, lowPower: opts.lowPower });
            director.setCarShots(false);
            const frames = framesAlong(onTrack, () => speed, (2 * onTrack.length) / speed);
            director.start(frames);
            if (opts.calm) director.setFlickerSafe(true);
            // A seek BEFORE m short of the bore's end on the first lap (the lab's seek protocol: a player who switches to
            // TV there): the replay opens on a bore camera and cuts it away after the car leaves the bore.
            director.seek((cfg.to - before) / speed / ((frames.length / FRAME_STRIDE - 1) / 60));
            const log = lapLog(director, cam, Math.round(4 / DT));
            const shots = shotsOf(log);
            const boreShot = shots.findIndex((s) => s.type === 'tv' && insideGallery(onTrack, tunnel, s.position));
            if (boreShot < 0 || boreShot + 1 >= shots.length) continue;
            exits++;
            for (let n = boreShot + 1; n < shots.length; n++) {
                const dt = (shots[n].from - shots[n - 1].from) * DT;
                if (n > boreShot + 1) shortest = Math.min(shortest, dt);
                assert.ok(dt >= gap - 1e-9, `${label}, sought ${before} m before the bore's end at ${speed} m/s: a cut ${dt.toFixed(2)} s after the last (shot ${n - boreShot} after the bore camera's exit cut)`);
            }
        }
    }
    assert.ok(exits >= 10, `only ${exits} sought replays open on a bore camera and cut it away (the case does not arise)`);
    console.log(`  ${exits} sought replays opened on a bore camera past the bore's end and cut it away; the shortest gap after the exit cut ${shortest.toFixed(2)} s`);
});

if (Object.keys(GUARD.postSideAt ?? {}).length) check(`W3a TVD-3c c2b, the post side pin (LD-A38.8; LD-A38.0 item 2 (f)), TV_GUARD.postSideAt ${JSON.stringify(GUARD.postSideAt)}: on the circuit's own track data (public/game-tracks) the pinned slot stands on its pinned side, where the side rule (LD-A6 item 5, TVD's form) puts it on the other; every other slot no table names — type, row, side, position, reach — is the one the same track builds under another name`, () => {
    for (const [slug, rows] of Object.entries(GUARD.postSideAt)) {
        const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
        const pinnedTrack = prepareTrack(data);
        const plainTrack = prepareTrack({ ...data, slug: `${slug}-unpinned` });
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const pinnedPosts = createTvDirector(cam, pinnedTrack, null, { loop: true }).posts;
        const plainPosts = createTvDirector(cam, plainTrack, null, { loop: true }).posts;
        assert.equal(pinnedTrack.slug, slug, `the track data names ${pinnedTrack.slug}, not ${slug}`);
        for (const [rowText, side] of Object.entries(rows)) {
            const row = Number(rowText);
            const pinned = pinnedPosts.find((p) => p.i === row);
            const plain = plainPosts.find((p) => p.i === row);
            assert.ok(pinned && plain, `${slug}: no slot at row ${row}`);
            assert.equal(pinned.side, side, `${slug} row ${row}: the slot stands on side ${pinned.side}, not the pinned ${side}`);
            assert.notEqual(plain.side, side, `${slug} row ${row}: the side rule already gives ${side} (the pin changes nothing)`);
            const lateral = (pinned.x - pinnedTrack.xs[row]) * pinnedTrack.nx[row] + (pinned.z - pinnedTrack.zs[row]) * pinnedTrack.nz[row];
            assert.ok(Math.sign(lateral) === side, `${slug} row ${row}: the camera stands ${lateral.toFixed(1)} m across the centreline, not on side ${side}`);
            console.log(`  ${slug} row ${row}: side ${pinned.side} at (${[pinned.x, pinned.y, pinned.z].map((v) => v.toFixed(1)).join(', ')}) — the side rule gives ${plain.side} at (${[plain.x, plain.y, plain.z].map((v) => v.toFixed(1)).join(', ')})`);
        }
        const others = pinnedPosts.filter((p) => !namedRows(slug).includes(p.i));
        const othersPlain = plainPosts.filter((p) => !namedRows(slug).includes(p.i));
        assert.equal(others.length, othersPlain.length, `${slug}: ${others.length} other slots against ${othersPlain.length}`);
        const moved = others.filter((p, k) => p.type !== othersPlain[k].type || p.i !== othersPlain[k].i || p.side !== othersPlain[k].side || p.x !== othersPlain[k].x || p.y !== othersPlain[k].y || p.z !== othersPlain[k].z || p.reach !== othersPlain[k].reach);
        assert.equal(moved.length, 0, `${slug}: the pin moves ${moved.length} other slots (rows ${moved.map((p) => p.i).slice(0, 8).join(', ')})`);
    }
});

if (GUARD.stillSight === 'drawn' || GUARD.stillSight === 'car') check(`W3a TVD-3c c2b, STILL_SIGHT_AT per circuit (LD-A38.2 (b-iii)), TV_GUARD.stillSightAt ${JSON.stringify(GUARD.stillSightAt)}: of the two circuits g1 was measured on, a listed one films its toggle with g1's placement (the camera a drawn building blocks is not filmed from), an unlisted one frame for frame as an unnamed stadium (the shared posts' placement, g0), up to its first slot that a table names`, () => {
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const plainPosts = createTvDirector(camera, track, null, { loop: true }).posts;
    const post = plainPosts.find((p) => p.type === 'post' && p.clear === true && p.i * track.spacing > 300 && p.i * track.spacing < 1300);
    assert.ok(post, 'a fixed camera on the first straight');
    const row = (((post.i + Math.round(SIGHT.rows[1] / track.spacing)) % track.count) + track.count) % track.count;
    const target = [track.xs[row], track.ys[row] + 0.8, track.zs[row]];
    const span = Math.hypot(target[0] - post.x, target[2] - post.z);
    const along = 4 / span;
    const mid = [post.x + (target[0] - post.x) * along, post.y + (target[1] - post.y) * along, post.z + (target[2] - post.z) * along];
    const base = (mid[1] - 0.5) / 0.75;
    const obstacles = new THREE.Group();
    obstacles.add(boxBuilding([[mid[0], mid[2]]], 1, base));
    obstacles.updateMatrixWorld(true);
    const runToggle = (slug) => {
        const onTrack = stadiumTrack(slug);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const director = createTvDirector(cam, onTrack, null, { loop: true, obstacles });
        director.setCarShots(false);
        director.start(framesAlong(onTrack, () => FAST, (2 * onTrack.length) / FAST));
        director.setFlickerSafe(true);
        return lapLog(director, cam, lapFrames);
    };
    const plain = runToggle('tv-synthetic');
    const fromPost = (log) => log.filter((e) => e.type === 'tv' && distance3(e.position, [post.x, post.y, post.z]) < 1e-6).length;
    assert.ok(fromPost(plain) > 0, 'the unnamed stadium films from the camera (the case shows no difference)');
    for (const slug of ['monaco', 'baku']) {
        const log = runToggle(slug);
        if (GUARD.stillSightAt.includes(slug)) {
            assert.equal(fromPost(log), 0, `${slug} is listed: its toggle filmed ${fromPost(log)} frames from the camera the drawn building blocks`);
        } else {
            // W7: a raised slot (postUpAt) differs in height alone, so the height is not compared.
            const until = Math.min(track.count, ...namedRows(slug, [GUARD.slotTypeAt, GUARD.postSideAt])) * track.spacing - 400;
            assert.ok(until > post.i * track.spacing, `${slug}: the blocked camera's shot is over before the first named slot is in reach`);
            const differing = log.slice(0, log.findIndex((e) => e.metres >= until)).findIndex((e, k) => e.type !== plain[k].type || e.serial !== plain[k].serial || e.position.some((v, i) => i !== 1 && v !== plain[k].position[i]));
            assert.equal(differing, -1, `${slug} is not listed, but its toggle differs from the unnamed stadium's from frame ${differing}`);
        }
        console.log(`  ${slug}: ${GUARD.stillSightAt.includes(slug) ? `listed, 0 frames from the blocked camera (unnamed: ${fromPost(plain)})` : 'not listed, frame for frame the unnamed stadium\'s toggle'}`);
    }
});

/** TVD-3c c2b: whether a point lies inside the gallery's walls and under its ceiling on a stadium track (the T1 check's test). */
function insideGallery(onTrack, tunnel, p) {
    const rowFrom = Math.round(tunnel.from / onTrack.spacing);
    const rowTo = Math.round(tunnel.to / onTrack.spacing);
    let half = 0;
    for (let r = rowFrom; r <= rowTo; r++) half = Math.max(half, onTrack.halfWidths[r]);
    const wall = half + 1.6;
    let best = 0;
    let bestD = Infinity;
    for (let r = rowFrom; r <= rowTo; r++) {
        const d = Math.hypot(p[0] - onTrack.xs[r], p[2] - onTrack.zs[r]);
        if (d < bestD) [best, bestD] = [r, d];
    }
    const lateral = (p[0] - onTrack.xs[best]) * onTrack.nx[best] + (p[2] - onTrack.zs[best]) * onTrack.nz[best];
    return bestD < wall + 2 && Math.abs(lateral) < wall - 0.5 && p[1] - onTrack.ys[best] < 4.6 && p[1] > onTrack.ys[best];
}

check('a replay that ends (loop: false) during a car shot opens parc fermé at its own 40° with the external near and the world up', () => {
    const first = fastShots.find((shot) => shot.type === 'tcam');
    const endFrame = first.start + 90;
    assert.ok(first.end > endFrame, 'the replay ends inside the tcam shot');
    const frames = fastFrames.slice(0, (endFrame + 2) * FRAME_STRIDE);
    const { rig } = makeRig(cams);
    const local = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const parcDirector = createTvDirector(local, track, null, { rig, loop: false });
    parcDirector.start(frames);
    let lastCarType = null;
    for (let k = 0; k < endFrame + 10 && parcDirector.shot.type !== 'parc'; k++) {
        parcDirector.update(DT);
        if (CAR_TYPES.includes(parcDirector.shot.type)) lastCarType = parcDirector.shot.type;
    }
    assert.equal(lastCarType, 'tcam', 'on the car until the halt');
    assert.equal(parcDirector.shot.type, 'parc');
    assert.equal(parcDirector.onCar, false, 'parc fermé: off the car');
    assert.equal(local.near, EXTERNAL_NEAR, 'parc fermé: the external near');
    assert.deepEqual(local.up.toArray(), [0, 1, 0], 'parc fermé: the world up');
    assert.ok(Math.abs(local.fov - 40) < 1e-9, `parc fermé opens at ${local.fov}°, not the car post's long-lens seed`);
    parcDirector.update(DT);
    assert.ok(Math.abs(local.fov - 40) < 1e-9, 'and holds it');
    rig.dispose();
});

// ── A post gap of more than LOST_DISTANCE (the review's re-cut loop) ──────────
{
    const GAP_CENTRE = [500, 650, 800, 950];
    const GAP_RADIUS = 420;
    const results = [];
    for (const centre of GAP_CENTRE) {
        // A grandstand over the first straight around `centre` m: both sides lose their posts for ~850 m.
        const i = Math.round(centre / track.spacing);
        const bounds = [{ cx: track.xs[i], cz: track.zs[i], radius: GAP_RADIUS }];
        const { rig, world } = makeRig(cams);
        const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const gapDirector = createTvDirector(camera, track, null, { rig, loop: true, grandstandBounds: bounds });
        assert.equal(gapDirector.start(fastFrames), true);
        const inverse = new THREE.Matrix4();
        const local = new THREE.Vector3();
        const result = { centre, gapFrames: 0, consecutive: 0, wraps: 0, carShots: [], helis: [], flips: 0 };
        let serial = gapDirector.cutSerial;
        let cuts = gapDirector.shot.cuts;
        let lastCut = -10;
        let carShot = null;
        let heli = null;
        for (let k = 0; k < fastCount - 2; k++) {
            const wrapped = gapDirector.update(DT);
            const car = gapDirector.car;
            // The gap: no post within 400 m of the car that it has not passed by 25 m or more.
            const inReach = gapDirector.posts.some((post) => {
                const ahead = ((((post.i - car.trackIndexHint) % track.count) + track.count) % track.count) * track.spacing - car.along;
                const passed = ahead > LAP / 2 ? LAP - ahead : 0;
                return passed <= 25 && Math.hypot(car.x - post.x, car.z - post.z) <= 400;
            });
            if (!inReach) result.gapFrames++;
            // cutSerial on two consecutive frames (a loop wrap bumps it without a cut: skipped).
            if (gapDirector.cutSerial !== serial) {
                if (wrapped) {
                    result.wraps++;
                } else {
                    if (k - lastCut === 1) result.consecutive++;
                    lastCut = k;
                }
            }
            serial = gapDirector.cutSerial;
            const cut = gapDirector.shot.cuts !== cuts;
            cuts = gapDirector.shot.cuts;
            // Every car shot: one body-space camera position, and its length.
            if (cut && carShot !== null) {
                result.carShots.push(k - carShot.start);
                carShot = null;
            }
            if (gapDirector.onCar) {
                rig.body.updateWorldMatrix(true, false);
                local.copy(camera.position).applyMatrix4(inverse.copy(rig.body.matrixWorld).invert());
                if (carShot === null) {
                    carShot = { start: k, at: local.clone() };
                } else if (local.distanceTo(carShot.at) > 1e-6) {
                    result.flips++;
                }
            }
            // Heli shots that start with no post in reach: the gap heli.
            if (cut && heli !== null) {
                result.helis.push(k - heli.start);
                heli = null;
            }
            if (cut && gapDirector.shot.type === 'heli' && !inReach) heli = { start: k };
        }
        results.push(result);
        rig.dispose();
        void world;
    }
    check('a post gap of more than 400 m (a grandstand over 850 m of straight, four places): never a post the hold rules drop — the heli films across the gap (2 s at least), cutSerial never advances on two consecutive frames, every car shot keeps one body-space camera position and lasts 1 s at least', () => {
        for (const r of results) {
            const label = `gap at ${r.centre} m`;
            assert.ok(r.gapFrames > 3 * 60, `${label}: ${r.gapFrames} frames with no trackside post in reach (the case is real)`);
            assert.equal(r.consecutive, 0, `${label}: cuts on consecutive frames`);
            assert.equal(r.flips, 0, `${label}: a car shot changed its anchor`);
            assert.ok(r.carShots.length >= 3, `${label}: ${r.carShots.length} car shots`);
            assert.ok(Math.min(...r.carShots) >= 60, `${label}: a car shot of ${Math.min(...r.carShots)} frames`);
            assert.ok(r.helis.length >= 3 && Math.min(...r.helis) >= 2 * 60, `${label}: gap heli shots ${r.helis.join(', ')} frames`);
        }
        const all = results.flatMap((r) => r.carShots);
        console.log(`  ${results.map((r) => `${r.centre} m: ${r.gapFrames} gap frames, heli ${r.helis.map((h) => (h / 60).toFixed(1)).join('/')} s`).join('; ')}; car shots ≥ ${(Math.min(...all) / 60).toFixed(1)} s`);
    });
}

{
    const clips = [
        await recordClip({ captureStream() { throw new Error('never reached'); } }),
        await recordClip(null),
        await recordClip({}, 99),
    ];
    check('clipRecorder.recordClip resolves null (never rejects) without MediaRecorder, a canvas or captureStream', () => {
        assert.equal(typeof globalThis.MediaRecorder, 'undefined', 'Node has no MediaRecorder');
        assert.deepEqual(clips, [null, null, null]);
    });
}

// ── W4 step 1 (W4/briefs/TVD.md §1, §5) ──────────────────────────────────────

/** W4.7: the pod anchor as the director derives it (CAR_SHOT.pod) from a rig's front-left wheel. */
function podAnchor(rig) {
    const { hub, radius } = rig.descriptors.wheels.fl;
    const [x, y, z] = CAR_SHOT.pod.hub;
    return { position: [hub[0] * x, hub[1] + radius * y, hub[2] + radius * z], direction: CAR_SHOT.pod.direction, fovDeg: CAR_SHOT.pod.fovDeg };
}

/** Replay frames of a car standing at `metres` along the centreline, for `seconds`. */
function framesAt(onTrack, metres, seconds) {
    const u = (((metres / onTrack.spacing) % onTrack.count) + onTrack.count) % onTrack.count;
    const i = Math.floor(u);
    const j = (i + 1) % onTrack.count;
    const f = u - i;
    const x = onTrack.xs[i] + (onTrack.xs[j] - onTrack.xs[i]) * f;
    const z = onTrack.zs[i] + (onTrack.zs[j] - onTrack.zs[i]) * f;
    const heading = Math.atan2(onTrack.xs[j] - onTrack.xs[i], onTrack.zs[j] - onTrack.zs[i]);
    const n = Math.round(seconds * 60);
    const frames = new Float32Array(n * FRAME_STRIDE);
    for (let k = 0; k < n; k++) {
        frames[k * FRAME_STRIDE] = x;
        frames[k * FRAME_STRIDE + 1] = z;
        frames[k * FRAME_STRIDE + 2] = heading;
    }
    return frames;
}

/** A chase camera stand-in: the camera 8 m behind and 3 m over the car, looking at it. */
function chaseStandIn(camera) {
    const place = (car) => {
        camera.position.set(car.x - Math.sin(car.heading) * 8, car.y + 3, car.z - Math.cos(car.heading) * 8);
        camera.up.set(0, 1, 0);
        camera.lookAt(car.x, car.y + 0.6, car.z);
        camera.updateMatrixWorld();
    };
    return { setMode() {}, snap: place, update: (dt, car) => place(car) };
}

check('FIX-1 (LD-A116 §3; W4.1 dropped by name): the moving director keeps W3-final\'s lens — on a car standing still a post frames 2·atan(9 / d) on the short axis, clamped to ZOOM_MIN 12°–50°, and so does a portrait screen and the phone path (no small-screen frame); the low lens 45°–65°; the heli from HELI_FOV_MIN 18° (the scenery\'s real helicopter from ZOOM_MIN)', () => {
    const clamp = THREE.MathUtils.clamp;
    const expected = (type, d) => {
        const framing = rad(2 * Math.atan(9 / Math.max(d, 1)));
        if (type === 'heli') return [clamp(framing, 18, 30), clamp(framing, 12, 30)];
        return [type === 'low' ? clamp(framing, 45, 65) : clamp(framing, 12, 50)];
    };
    const seen = { tv: 0, formula: 0, low: 0, heli: 0, portrait: 0, phone: 0 };
    const settle = (metres, aspect, extra = {}, forced = null) => {
        const cam = new THREE.PerspectiveCamera(48, aspect, EXTERNAL_NEAR, 2200);
        const local = createTvDirector(cam, track, null, { loop: true, ...extra });
        local.setCarShots(false);
        local.start(framesAt(track, metres, 4));
        if (forced) local.setCamera(forced);
        for (let k = 0; k < 150; k++) local.update(DT);
        const type = local.shot.type;
        const d = cam.position.distanceTo(new THREE.Vector3(local.car.x, local.car.y + 0.6, local.car.z));
        const shortAxis = aspect >= 1 ? cam.fov : rad(2 * Math.atan(Math.tan(deg(cam.fov) / 2) * aspect));
        const wanted = expected(type, d);
        assert.ok(wanted.some((fov) => Math.abs(shortAxis - fov) < 0.06), `${metres} m, ${aspect.toFixed(2)}${extra.lowPower ? ' phone' : ''}${forced ? ` ${forced}` : ''}: ${type} ${d.toFixed(1)} m out at ${shortAxis.toFixed(3)}° on the short axis, not ${wanted.map((fov) => fov.toFixed(3)).join(' or ')}°`);
        if (type === 'tv') {
            seen.tv++;
            if (wanted[0] > 12 && wanted[0] < 50) seen.formula++;
        }
        if (type === 'low' || type === 'heli') seen[type]++;
        return type;
    };
    for (let metres = 300; metres <= 1300; metres += 25) settle(metres, 16 / 9);
    for (let metres = 300; metres <= 1300; metres += 100) {
        settle(metres, 0.5);
        seen.portrait++;
        settle(metres, 16 / 9, { lowPower: true });
        seen.phone++;
    }
    for (const metres of [400, 800, 1200]) {
        assert.equal(settle(metres, 16 / 9, {}, 'heli'), 'heli', 'the forced heli');
    }
    assert.ok(seen.formula >= 3 && seen.low >= 1 && seen.heli >= 3, JSON.stringify(seen));
    console.log(`  ${JSON.stringify(seen)} (formula: post frames between the clamps)`);
});

check('W4.9, setSpeed(0): the frame holds — over 2 s at speed 0 the camera\'s position, quaternion and FOV, the shot, cutSerial and onCar are bit-identical in a post, heli, low, T-cam, forced-pod (LD-A121 R3-1: the pod films only when forced), fixed-camera, chase, forced-heli and parc-fermé shot; playbackSpeed() reads 0; a seek while held cuts to its new view and holds it (the rig on the new car); setSpeed(1) plays on', () => {
    const snapshot = (camera, local) => JSON.stringify([camera.position.toArray(), camera.quaternion.toArray(), camera.fov, { ...local.shot }, local.cutSerial, local.onCar]);
    const held = [];
    const cases = [
        ['tv', {}],
        ['heli', {}],
        ['low', {}],
        ['tcam', {}],
        ['pod', { camera: 'pod' }],
        ['still', { calm: true }],
        ['chase', { camera: 'chase' }],
        ['forced heli', { camera: 'heli' }],
        ['parc', { loop: false }],
    ];
    for (const [label, opts] of cases) {
        const { rig } = makeRig(cams);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const local = createTvDirector(cam, track, null, { rig, chaseCamera: chaseStandIn(cam), loop: opts.loop !== false });
        local.start(opts.loop === false ? fastFrames.slice(0, 400 * FRAME_STRIDE) : fastFrames);
        if (opts.calm) local.setFlickerSafe(true);
        if (opts.camera) local.setCamera(opts.camera);
        const wanted = label === 'still' ? 'tv' : label === 'forced heli' ? 'heli' : label;
        for (let k = 0; k < fastCount - 2 && !(local.shot.type === wanted && (label !== 'tv' || local.shot.distance > 40)); k++) local.update(DT);
        for (let more = 0; more < 20; more++) local.update(DT);
        assert.equal(local.shot.type, wanted, `${label}: reached`);
        local.setSpeed(0);
        assert.equal(local.playbackSpeed(), 0, 'playbackSpeed() 0');
        local.update(DT);
        const first = snapshot(cam, local);
        const progress = local.progress();
        for (let frame = 0; frame < 120; frame++) {
            local.update(DT);
            assert.equal(snapshot(cam, local), first, `${label}: held frame ${frame}`);
        }
        assert.equal(local.progress(), progress, `${label}: the replay clock`);
        if (label === 'tv') {
            const serial = local.cutSerial;
            local.seek(0.6);
            local.update(DT);
            assert.ok(local.cutSerial > serial, 'a seek while held: a cut');
            assert.notEqual(snapshot(cam, local), first, 'a seek while held: a new view');
            assert.ok(Math.hypot(rig.root.position.x - local.car.x, rig.root.position.z - local.car.z) < 1e-6, 'the rig on the sought car');
            const again = snapshot(cam, local);
            local.update(DT);
            assert.equal(snapshot(cam, local), again, 'and holds there');
            local.setSpeed(1);
            local.update(DT);
            assert.ok(local.progress() > 0.6, 'setSpeed(1): the replay plays on');
        }
        held.push(label);
        rig.dispose();
    }
    console.log(`  held 120 frames bit-identical: ${held.join(', ')}`);
});

check('LD-A106, the forced shots: setCamera(\'tcam\'|\'pod\'|\'heli\') films that shot at every frame and cameraMode() returns it at every frame, through a seek and with car shots off; a forced car shot reads shot.type \'tcam\' or \'pod\' from its anchor (LD-A121 R3-1: the T-cam with W3-final\'s look on the desktop, the phone path and a portrait screen), the forced heli rides the following orbit (shot.follow) without a cut; a car mode without the rig\'s anchor is \'tv\'; back to \'tv\': off the car, the external near and the world up', () => {
    const lines = [];
    const offAxis = [];
    for (const [screen, lowPower, aspect] of [['desktop', false, 16 / 9], ['phone path', true, 16 / 9], ['portrait', false, 390 / 844]]) {
        const { rig, world } = makeRig(cams);
        const cam = new THREE.PerspectiveCamera(48, aspect, EXTERNAL_NEAR, 2200);
        const local = createTvDirector(cam, track, null, { rig, loop: true, lowPower });
        local.start(fastFrames);
        for (let k = 0; k < 30; k++) local.update(DT);
        for (const mode of ['tcam', 'pod', 'heli']) {
            local.setCamera(mode);
            assert.equal(local.cameraMode(), mode, `${mode}: taken`);
            let serial = null;
            for (let k = 0; k < 400; k++) {
                if (k === 200) {
                    local.setCarShots(false);
                    local.seek(0.3);
                }
                local.update(DT);
                assert.equal(local.cameraMode(), mode, `${mode}: cameraMode() at frame ${k}`);
                assert.equal(local.shot.type, mode, `${mode}: shot.type at frame ${k}`);
                if (mode === 'heli') {
                    assert.ok(local.shot.follow && !local.onCar && cam.near === EXTERNAL_NEAR, 'the forced heli follows the car, off it');
                    if (k > 0 && k !== 200) assert.equal(local.cutSerial, serial, `the forced heli: no cut at frame ${k}`);
                    serial = local.cutSerial;
                } else {
                    assert.ok(local.onCar && cam.near === CAR_SHOT.near, `${mode}: on the car`);
                    assert.equal(anchorOf(cam, rig, world, cams), mode, `${mode}: from its anchor`);
                }
            }
            local.setCarShots(true);
            if (mode === 'tcam') {
                const chain = bodyChain(rig, world);
                const d = cams.tcam.direction;
                const expectedDir = new THREE.Vector3(d[0], d[1], d[2]).transformDirection(chain);
                if (cam.getWorldDirection(new THREE.Vector3()).distanceTo(expectedDir) >= 1e-6) offAxis.push(screen);
            }
        }
        local.setCamera('tv');
        local.update(DT);
        assert.equal(local.cameraMode(), 'tv');
        assert.ok(!local.onCar && cam.near === EXTERNAL_NEAR && cam.up.y === 1, 'back to tv: off the car, the external near, the world up');
        lines.push(`${screen}: tcam, pod, heli held 400 frames each`);
        rig.dispose();
    }
    assert.deepEqual(offAxis, [], `the forced T-cam off its anchor's axis on: ${offAxis.join(', ')}`);
    const bare = makeDirector(track, null);
    bare.director.start(fastFrames);
    for (const mode of ['tcam', 'pod']) {
        bare.director.setCamera(mode);
        assert.equal(bare.director.cameraMode(), 'tv', `${mode} without a rig: 'tv'`);
    }
    const { rig: noCams } = makeRig(null);
    const camless = makeDirector(track, noCams);
    camless.director.start(fastFrames);
    camless.director.setCamera('tcam');
    assert.equal(camless.director.cameraMode(), 'tv', 'tcam without the anchor: \'tv\'');
    camless.director.setCamera('pod');
    assert.equal(camless.director.cameraMode(), 'pod', 'pod: the wheels are enough');
    noCams.dispose();
    console.log(`  ${lines.join('; ')}; without the rig 'tv'`);
});

const shippedCar = await loadShippedCarTemplate();

check('W4.7, CAR_NEAR: no triangle of the procedural car or of the shipped padok-car.glb reaches into the pyramid between the lens and the near plane (0.04 m) over the widest car-shot frame (70° across, 80° tall: E33\'s clamp on a portrait phone), for the pod and the T-cam along its own axis (W3-final\'s look, LD-A121 R3-1); the control (the T-cam looking straight down) is cut; a pod shot frames the front-left hub', () => {
    const tanH = Math.tan(deg(35));
    const tanV = Math.tan(deg(40));
    const planes = [
        [new THREE.Vector3(0, 0, -1), -CAR_SHOT.near],
        [new THREE.Vector3(1, 0, tanH), 0],
        [new THREE.Vector3(-1, 0, tanH), 0],
        [new THREE.Vector3(0, 1, tanV), 0],
        [new THREE.Vector3(0, -1, tanV), 0],
    ];
    // Sutherland–Hodgman: what is left of a triangle on the side n·p + d <= 0 of each plane.
    const reaches = (polygon) => {
        let out = polygon;
        for (const [n, d] of planes) {
            const next = [];
            for (let k = 0; k < out.length; k++) {
                const a = out[k];
                const b = out[(k + 1) % out.length];
                const da = n.dot(a) + d;
                const db = n.dot(b) + d;
                if (da <= 0) next.push(a);
                if ((da < 0 && db > 0) || (da > 0 && db < 0)) next.push(a.clone().lerp(b, da / (da - db)));
            }
            out = next;
            if (out.length === 0) break;
        }
        return out.length >= 3;
    };
    const cuts = (meshes, position, direction) => {
        const lens = new THREE.PerspectiveCamera();
        lens.position.fromArray(position);
        lens.lookAt(new THREE.Vector3().fromArray(position).add(new THREE.Vector3().fromArray(direction)));
        lens.updateMatrixWorld();
        let count = 0;
        const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        for (const { geometry, matrix } of meshes) {
            const at = geometry.attributes.position;
            const n = geometry.index ? geometry.index.count : at.count;
            for (let k = 0; k < n; k += 3) {
                for (let c = 0; c < 3; c++) v[c].fromBufferAttribute(at, geometry.index ? geometry.index.getX(k + c) : k + c).applyMatrix4(matrix).applyMatrix4(lens.matrixWorldInverse);
                if (reaches([v[0].clone(), v[1].clone(), v[2].clone()])) count++;
            }
        }
        return count;
    };
    const procedural = buildCar();
    procedural.root.updateMatrixWorld(true);
    const bodyInverse = procedural.body.matrixWorld.clone().invert();
    const proceduralMeshes = [];
    procedural.root.traverse((o) => {
        if (o.isMesh) proceduralMeshes.push({ geometry: o.geometry, matrix: new THREE.Matrix4().multiplyMatrices(bodyInverse, o.matrixWorld) });
    });
    const shippedMeshes = Object.values(shippedCar.geometries.lod0).map((geometry) => ({ geometry, matrix: new THREE.Matrix4() }));
    for (const [key, geometry] of Object.entries(shippedCar.geometries.tyres.lod0)) {
        shippedMeshes.push({ geometry, matrix: new THREE.Matrix4().makeTranslation(...shippedCar.wheels[key].hub) });
    }
    const t = cams.tcam;
    const lenses = (rig) => [
        ['pod', podAnchor(rig).position, CAR_SHOT.pod.direction],
        ['tcam', t.position, t.direction],
    ];
    for (const [label, meshes, rig] of [['procedural', proceduralMeshes, procedural], ['padok-car.glb', shippedMeshes, { descriptors: { wheels: shippedCar.wheels } }]]) {
        for (const [name, position, direction] of lenses(rig)) {
            assert.equal(cuts(meshes, position, direction), 0, `${label} ${name}: triangles before the near plane`);
        }
    }
    const control = cuts(shippedMeshes, t.position, [0, -1, 0.01]);
    assert.ok(control > 0, `the control: ${control} triangles of the T-cam's housing before the near plane`);
    procedural.dispose?.();
    const { rig, world } = makeRig(cams);
    const local = makeDirector(track, rig);
    local.director.start(fastFrames);
    local.director.setCamera('pod');
    local.director.update(DT);
    const hub = new THREE.Vector3(...rig.descriptors.wheels.fl.hub).applyMatrix4(bodyChain(rig, world)).project(local.camera);
    assert.ok(Math.abs(hub.x) < 1 && Math.abs(hub.y) < 1 && hub.z < 1, `the front-left hub at ndc ${hub.x.toFixed(2)}, ${hub.y.toFixed(2)}`);
    rig.dispose();
    const shippedPod = podAnchor({ descriptors: { wheels: shippedCar.wheels } }).position;
    console.log(`  0 cuts for the pod and the T-cam on both cars (the control: ${control}); the shipped pod at [${shippedPod.map((v) => v.toFixed(3)).join(', ')}]; the procedural pod frames the front-left hub at ndc (${hub.x.toFixed(2)}, ${hub.y.toFixed(2)})`);
});

/**
 * The still's pose around the car that stands `lateral` m off the middle of row `row`, its nose turned `turn` rad off the road, placed as Game places
 * the live car. The pose is 9 m from the car's ground point and 1.6 m up, the car in the middle of the frame.
 *
 * @returns {number|null} How far off the car's nose the lens stands (rad), null without a pose
 */
function poseBeside({ director, rig, still, on = track }, row, lateral, turn) {
    const [tx, tz, nx, nz] = [on.tx[row], on.tz[row], on.nx[row], on.nz[row]];
    const at = { x: on.xs[row] + nx * lateral, z: on.zs[row] + nz * lateral, heading: Math.atan2(tx, tz) + turn, vForward: 0, vLateral: 0, yawRate: 0, steer: 0, slip: 0 };
    const height = on.ys[row] - lateral * on.bankSlope[row];
    updateCarRig(rig, at, { height, gradient: 0.03, bank: 0.05 }, 1);
    const before = still.matrixWorld.toArray();
    if (!director.parcFermePose(still, 1200 / 630)) {
        assert.deepEqual(still.matrixWorld.toArray(), before, 'no pose: nothing written');
        return null;
    }
    const [dx, dy, dz] = [still.position.x - at.x, still.position.y - height, still.position.z - at.z];
    assert.ok(Math.abs(Math.hypot(dx, dz) - 9) < 1e-6 && Math.abs(dy - 1.6) < 1e-6, `${Math.hypot(dx, dz)} m away, ${dy} m up`);
    const middle = new THREE.Vector3(at.x, height + 0.5, at.z).project(still);
    assert.ok(Math.abs(middle.x) < 1e-6 && Math.abs(middle.y) < 1e-6 && Math.abs(middle.z) < 1, 'the car in the middle of the frame');
    const off = Math.atan2(dx, dz) - at.heading;
    return Math.atan2(Math.sin(off), Math.cos(off));
}

check('parcFermePose around the finished car (E-4\'s fix round: the share cards ask under the result, where no replay runs): before start() and after stop() too, around the rig where it stands; from the first of four places, a front three-quarter on one side, on the other, then a rear one, whose lens stands between the walls 0.3 m off them, so no wall comes between; false, nothing written, when none does or without a rig', () => {
    const rig = buildCar();
    const still = new THREE.PerspectiveCamera(30, 1200 / 630, 0.1, 500);
    const { director } = makeDirector(track, rig);
    const stage = { director, rig, still };
    const near = (value, wanted) => value !== null && Math.abs(value - wanted) < 1e-6;
    const row = 40;
    assert.ok(near(poseBeside(stage, row, 0, 0), -0.7), 'mid-road: the front three-quarter it always had');
    const [left, right] = [track.wallLeft[row], track.wallRight[row]];
    // Rolled out to a wall, along it: the lens on the road's side, whichever way the car points.
    const besideWall = [[-left + 1.5, 0], [right - 1.5, 0], [-left + 1.5, Math.PI], [right - 1.5, Math.PI]].map(([lateral, turn]) => poseBeside(stage, row, lateral, turn));
    assert.ok(besideWall.every((angle) => near(Math.abs(angle), 0.7)) && near(besideWall[0], -besideWall[1]) && near(besideWall[0], -besideWall[2]) && near(besideWall[0], besideWall[3]), `beside a wall: ${besideWall.join(', ')}`);
    // Its nose at a wall: from behind.
    for (const [lateral, turn] of [[-left + 2.5, Math.PI / 2], [right - 2.5, -Math.PI / 2]]) {
        for (const way of [turn, -turn]) {
            const angle = poseBeside(stage, row, lateral, way);
            assert.ok(angle !== null && (near(Math.abs(angle), 0.7) || near(Math.abs(angle), 2.4)));
        }
    }
    let rear = 0;
    let worst = Infinity;
    for (let r = 0; r < track.count; r += 9) {
        for (const lateral of [-track.wallLeft[r] + 1.2, -3, 0, 3, track.wallRight[r] - 1.2]) {
            for (let turn = -Math.PI; turn < Math.PI; turn += Math.PI / 6) {
                const angle = poseBeside(stage, r, lateral, turn);
                assert.notEqual(angle, null, `row ${r}, ${lateral.toFixed(1)} m, ${rad(turn).toFixed(0)}°: some side is free on this road`);
                rear += Math.abs(angle) > 1 ? 1 : 0;
                // Against the whole lap's rows, not the few the director looks at.
                let best = 0;
                for (let i = 1; i < track.count; i++) {
                    best = Math.hypot(still.position.x - track.xs[i], still.position.z - track.zs[i]) < Math.hypot(still.position.x - track.xs[best], still.position.z - track.zs[best]) ? i : best;
                }
                const off = (still.position.x - track.xs[best]) * track.nx[best] + (still.position.z - track.zs[best]) * track.nz[best];
                worst = Math.min(worst, track.wallRight[best] - off, track.wallLeft[best] + off);
            }
        }
    }
    assert.ok(rear > 0 && worst > 0.29, `the lens ${worst.toFixed(2)} m off a wall at the least; ${rear} rear views`);
    // After a replay too: the rig back on the live car.
    director.start(fastFrames);
    director.update(DT);
    director.stop();
    assert.ok(near(poseBeside(stage, 200, 0, 0.3), -0.7), 'after stop()');
    // A lane too narrow for any of the four beside a car that points along it, and a director without a rig.
    const lane = { ...track, wallLeft: track.wallLeft.map(() => 2), wallRight: track.wallRight.map(() => 2) };
    assert.equal(poseBeside({ director: makeDirector(lane, rig).director, rig, still, on: lane }, row, 0, 0), null, 'no room: no pose');
    // Nor does another stretch that runs close by make room: rows of the far straight moved to 6 m beside this one, behind its wall.
    const beside = { ...lane, xs: track.xs.slice(), zs: track.zs.slice() };
    for (let k = -12; k <= 12; k++) {
        beside.xs[row + 500 + k] = track.xs[row + k] + 6 * track.nx[row + k];
        beside.zs[row + 500 + k] = track.zs[row + k] + 6 * track.nz[row + k];
    }
    assert.equal(poseBeside({ director: makeDirector(beside, rig).director, rig, still, on: beside }, row, 0, 0), null, 'a road behind the wall is no room');
    const at = still.position.toArray();
    assert.equal(makeDirector(track, null).director.parcFermePose(still, 1), false, 'no rig');
    assert.deepEqual(still.position.toArray(), at);
    rig.dispose();
    console.log(`  mid-road −40°, beside a wall ${besideWall.map((angle) => `${rad(angle).toFixed(0)}°`).join(', ')}; ${rear} rear views over the lap, the lens ${worst.toFixed(2)} m off a wall at the least`);
});

check('parcFermePose in a replay (W4.11, INT\'s game.captureParcFerme): the car\'s front three-quarter from PARC_RADIUS 9 m with PARC_FOV 40° across the width, the car 40 % or more of a 1200×630 frame\'s width (and of a 1080×1920 story\'s), written into the camera passed while the director\'s own camera, shot and replay go on as a twin\'s that never posed; around the car that is drawn, also between a seek and its first frame', () => {
    const flatRig = () => {
        const rig = buildCar();
        rig.descriptors.cams = cams;
        return rig;
    };
    const rig = flatRig();
    const twinRig = flatRig();
    const local = makeDirector(track, rig);
    const twin = makeDirector(track, twinRig);
    const still = new THREE.PerspectiveCamera(30, 1200 / 630, 0.1, 500);
    local.director.start(fastFrames);
    twin.director.start(fastFrames);
    for (let k = 0; k < 500; k++) {
        local.director.update(DT);
        twin.director.update(DT);
    }
    const own = () => JSON.stringify([local.camera.position.toArray(), local.camera.quaternion.toArray(), local.camera.fov, { ...local.director.shot }, local.director.cutSerial]);
    const before = own();
    const lines = [];
    for (const [width, height] of [[1200, 630], [1080, 1920]]) {
        still.aspect = width / height;
        assert.equal(local.director.parcFermePose(still, width / height), true);
        const box = new THREE.Box3().setFromObject(rig.root);
        let min = Infinity;
        let max = -Infinity;
        for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
                for (const z of [box.min.z, box.max.z]) {
                    const p = new THREE.Vector3(x, y, z).project(still);
                    min = Math.min(min, p.x);
                    max = Math.max(max, p.x);
                }
            }
        }
        const share = (Math.min(max, 1) - Math.max(min, -1)) / 2;
        assert.ok(share >= 0.4 && max - min <= 2, `${width}×${height}: the car ${(100 * share).toFixed(0)} % of the width, inside the frame`);
        assert.ok(Math.abs(Math.hypot(still.position.x - local.director.car.x, still.position.z - local.director.car.z) - 9) < 1e-6, 'PARC_RADIUS 9 m');
        lines.push(`${width}×${height}: ${(100 * share).toFixed(0)} %`);
    }
    assert.equal(own(), before, 'the director\'s camera and shot untouched');
    for (let k = 0; k < 120; k++) {
        local.director.update(DT);
        twin.director.update(DT);
    }
    assert.equal(JSON.stringify([local.camera.position.toArray(), local.director.cutSerial]), JSON.stringify([twin.camera.position.toArray(), twin.director.cutSerial]), 'its replay goes on as the twin\'s');
    // A seek moves the replay's car at once and the rig with the next frame: the still shows the car that is drawn.
    const drawn = rig.root.position.clone();
    local.director.seek(0.02);
    assert.ok(Math.hypot(local.director.car.x - drawn.x, local.director.car.z - drawn.z) > 100);
    assert.equal(local.director.parcFermePose(still, 1), true);
    assert.ok(Math.abs(Math.hypot(still.position.x - drawn.x, still.position.z - drawn.z) - 9) < 1e-6, 'around the car on the screen');
    rig.dispose();
    twinRig.dispose();
    console.log(`  ${lines.join('; ')} (the procedural car's bounds)`);
});

check('the fixed API (PLAN §4.3): onCar, shot and cutSerial keep their names and meaning — onCar a boolean, shot one object for the director\'s life with exactly type, fov, distance, closing, pan, cuts and follow, cutSerial an integer that never decreases', () => {
    const { rig } = makeRig(cams);
    const local = makeDirector(track, rig);
    const shot = local.director.shot;
    assert.deepEqual(Object.keys(shot).sort(), ['closing', 'cuts', 'distance', 'follow', 'fov', 'pan', 'type']);
    local.director.start(fastFrames);
    let serial = local.director.cutSerial;
    for (let k = 0; k < lapFrames; k++) {
        local.director.update(DT);
        assert.equal(typeof local.director.onCar, 'boolean');
        assert.equal(local.director.shot, shot, 'the same shot object');
        assert.ok(Number.isInteger(local.director.cutSerial) && local.director.cutSerial >= serial, 'cutSerial grows');
        serial = local.director.cutSerial;
    }
    rig.dispose();
});

check('W4.2, a tunnel (circuit.tunnel, here 600–960 m of a straight) on a circuit without bore cameras (LD-A116 FIX-2: the band\'s own shot is gone): from 20 m before to 20 m after it no chase shot with a chase camera given, car shots on or off, and no car or chase shot under the toggle; no gallery-row rule (LD-A118 §2 R2-1: Monaco\'s 1260 m slot back to W3-final\'s post): on a circuit with the gallery and an indexed scene every post, row and reach, is the one it has without the tunnel', () => {
    const tunnel = { from: 600, to: 960 };
    const lines = [];
    for (const [label, carShots, calm] of [['car shots on', true, false], ['car shots off', false, false], ['the toggle', false, true]]) {
        const { rig } = makeRig(cams);
        const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const local = createTvDirector(cam, track, { tunnel }, { rig, chaseCamera: chaseStandIn(cam), loop: true });
        local.setCarShots(carShots);
        local.setFlickerSafe(calm);
        local.start(fastFrames);
        let inBand = 0;
        const types = new Set();
        for (let k = 0; k < lapFrames; k++) {
            local.update(DT);
            const m = local.car.distance;
            if (m < tunnel.from - 20 || m >= tunnel.to + 20) continue;
            inBand++;
            types.add(local.shot.type);
            assert.notEqual(local.shot.type, 'chase', `${label}: a chase shot at ${m.toFixed(0)} m`);
            if (calm) assert.ok(!['tcam', 'pod'].includes(local.shot.type), `the toggle: ${local.shot.type} at ${m.toFixed(0)} m`);
        }
        assert.ok(inBand > 300, `${label}: ${inBand} frames in the band`);
        lines.push(`${label}: ${[...types].join('/')}`);
        rig.dispose();
    }
    // Monaco's gallery (a bore circuit, so the director holds it) on the stadium named monaco, with one building 300 m
    // off the road so the sight index is not empty: the gallery's rows hide nothing from the posts.
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const onMonaco = stadiumTrack('monaco');
    const gallery = { from: 1140, to: 1500 };
    const [bx, bz] = [onMonaco.xs[0] + onMonaco.nx[0] * 300, onMonaco.zs[0] + onMonaco.nz[0] * 300];
    const building = new THREE.Object3D();
    building.userData.sight = { rings: [[[bx - 5, bz - 5], [bx + 5, bz - 5], [bx + 5, bz + 5], [bx - 5, bz + 5]]], height: 20 };
    const scene = new THREE.Group();
    scene.add(building);
    const withTunnel = createTvDirector(cam, onMonaco, { tunnel: gallery }, { loop: true, obstacles: scene }).posts;
    const without = createTvDirector(cam, onMonaco, null, { loop: true, obstacles: scene }).posts;
    const rowFrom = Math.round(gallery.from / onMonaco.spacing);
    const rowTo = Math.round(gallery.to / onMonaco.spacing);
    const onGallery = (post) => post.type !== 'heli' && post.clear && post.i >= rowFrom && post.i <= rowTo;
    assert.ok(without.some(onGallery), 'the control: clear posts stand on the gallery\'s rows without the tunnel');
    assert.equal(JSON.stringify(withTunnel), JSON.stringify(without), 'every post as without the tunnel');
    console.log(`  ${lines.join('; ')}; with Monaco's gallery ${withTunnel.length} posts as without it (${withTunnel.filter(onGallery).length} clear on its rows)`);
});

check('W4.4, the sight index reads TVS-GEO\'s structure tags (on traverse, invisible tags too): a solid to its exact height (an OSM building stays at 0.75 of its own), a deck only between its slabs (the view under it clear), the armco (userData.barrierTopY) under a low lens\'s line beyond the wall line, high posts unchanged, a slot only the armco empties a post (not the heli); a scene without tags or barrierTopY (undefined or null) gives W3\'s posts; ARMCO_OUT\'s slots (LD-A118 §2 R2-4: Jeddah 1080 and 1440 m by name; LD-A121 R3-2/R3-3: Suzuka 1440 m, Jeddah 3060 m; LD-A122 R3-4: Monaco 3060 m, Miami 1080 m, Shanghai 3060 m) keep W3\'s low post behind the armco, every other slot no table names as on an unnamed circuit', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const open = createTvDirector(cam, track, null, { loop: true }).posts;
    const slot = open.find((post) => post.type === 'post' && post.clear && post.i * track.spacing > 400 && post.i * track.spacing < STRAIGHT);
    const scene = (sight, decorData = {}) => {
        const group = new THREE.Group();
        const decor = new THREE.Group();
        Object.assign(decor.userData, decorData);
        group.add(decor);
        if (sight) {
            const tag = new THREE.Object3D();
            tag.name = 'sight-test';
            tag.visible = false;
            tag.userData.sight = sight;
            decor.add(tag);
        }
        return group;
    };
    const postsWith = (obstacles, onTrack = track) => createTvDirector(cam, onTrack, null, { loop: true, obstacles }).posts;
    const at = (posts) => posts.find((post) => post.i === slot.i);
    // A 5 m square around the lens (7 m up), 8 m tall: the lens inside its exact top; 0.75 of it (6 m) passes under
    // the lens and under its lines' first samples 2 m out (6.4 m and up).
    const ring = [[slot.x - 2.5, slot.z - 2.5], [slot.x + 2.5, slot.z - 2.5], [slot.x + 2.5, slot.z + 2.5], [slot.x - 2.5, slot.z + 2.5]];
    const height = slot.y + 1;
    assert.notDeepEqual(at(postsWith(scene({ rings: [ring], height, slabs: [] }))), slot, 'a solid at its exact height moves the post');
    assert.deepEqual(at(postsWith(scene({ rings: [ring], height }))), slot, 'an OSM building (no slabs) at 0.75 of its height does not');
    assert.notDeepEqual(at(postsWith(scene({ rings: [ring], height: 0, slabs: [{ y0: slot.y - 0.5, y1: slot.y + 0.5 }] }))), slot, 'the lens in a deck\'s slab: moved');
    assert.deepEqual(at(postsWith(scene({ rings: [ring], height: 0, slabs: [{ y0: slot.y + 1, y1: slot.y + 2 }] }))), slot, 'under a deck: clear');
    for (const empty of [scene(null), scene(null, { barrierTopY: null }), scene(null, { barrierTopY: undefined })]) {
        assert.equal(JSON.stringify(postsWith(empty)), JSON.stringify(open), 'no tag, no armco: W3\'s posts');
    }
    // The armco: walls 1 m beyond the road's edges, so the low lens (LOW_LATERAL 2.2 m out, 0.45 m up) stands behind them.
    const walled = stadiumTrack();
    walled.wallRight.set(walled.halfWidths.map((h) => h + 1));
    walled.wallLeft.set(walled.halfWidths.map((h) => h + 1));
    const plain = postsWith(scene(null), walled);
    const armco = postsWith(scene(null, { barrierTopY: new Float32Array(walled.count * 2).fill(1) }), walled);
    assert.ok(plain.some((post) => post.type === 'low'), 'low posts without the armco');
    assert.equal(armco.filter((post) => post.type === 'low').length, 0, 'behind the armco no low lens stands');
    // A low slot the armco alone empties films from a post (a high lens sees over the armco): the heli slots stay, every
    // high post stands as it did.
    const placed = new Set(armco.map((post) => JSON.stringify(post)));
    const high = plain.filter((post) => post.type === 'post');
    const count = (list, type) => list.filter((post) => post.type === type).length;
    assert.ok(high.length > 5 && high.every((post) => placed.has(JSON.stringify(post))), 'the high posts unchanged');
    assert.equal(count(armco, 'heli'), count(plain, 'heli'), 'no slot the armco empties films from the heli');
    assert.equal(count(armco, 'post'), count(plain, 'post') + count(plain, 'low'), 'each emptied low slot a post');
    // ARMCO_OUT (R2-4, R3-2, R3-3, R3-4): the same walls and armco on tracks named jeddah, miami, monaco, shanghai and
    // suzuka; the named slots are low ones.
    const lines = [];
    const missed = [];
    for (const [slug, metresList] of [['jeddah', [1080, 1440, 3060]], ['miami', [1080]], ['monaco', [3060]], ['shanghai', [3060]], ['suzuka', [1440]]]) {
        const onNamed = stadiumTrack(slug);
        onNamed.wallRight.set(onNamed.halfWidths.map((h) => h + 1));
        onNamed.wallLeft.set(onNamed.halfWidths.map((h) => h + 1));
        const named = postsWith(scene(null, { barrierTopY: new Float32Array(onNamed.count * 2).fill(1) }), onNamed);
        const outRows = metresList.map((metres) => Math.round(metres / onNamed.spacing));
        for (const row of outRows) {
            const own = plain.find((post) => post.i === row);
            assert.ok(own?.type === 'low', `row ${row}: a low slot without the armco`);
            if (JSON.stringify(named.find((post) => post.i === row)) !== JSON.stringify(own)) missed.push(`${slug} row ${row}`);
        }
        const rest = (list) => JSON.stringify(list.filter((post) => !outRows.includes(post.i) && !namedRows(slug).includes(post.i)));
        assert.equal(rest(named), rest(armco), `${slug}: every other slot as on an unnamed circuit`);
        lines.push(`${slug} (ARMCO_OUT): ${count(named, 'low')} low posts, rows ${outRows.join(' and ')}`);
    }
    assert.deepEqual(missed, [], `W3's low post not kept behind the armco: ${missed.join(', ')}`);
    console.log(`  solid ${height} m: moved, as an OSM tag: not; slab ${slot.y - 0.5}–${slot.y + 0.5}: moved, ${slot.y + 1}–${slot.y + 2}: not; armco: ${count(plain, 'low')} → 0 low posts, posts ${count(plain, 'post')} → ${count(armco, 'post')}, heli ${count(plain, 'heli')} → ${count(armco, 'heli')}; ${lines.join('; ')}`);
});

check('LD-A131 §2, the slots by name, on every named circuit\'s own track data (public/game-tracks), on a desktop and on a phone: a named slot takes its type (slotTypeAt), which the cycle does not give it, and its side (postSideAt), on the open track and with the armco everywhere; on the open track every other slot is the one the same track builds under another name', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const { slotTypeAt, postSideAt } = tvDirectorModule.TV_GUARD;
    const lines = [];
    for (const slug of [...new Set([slotTypeAt, postSideAt].flatMap(Object.keys))].sort()) {
        const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
        const postsOn = (name, lowPower, armco) => {
            const onTrack = prepareTrack({ ...data, slug: name });
            onTrack.wallRight.set(onTrack.halfWidths.map((h) => h + 1));
            onTrack.wallLeft.set(onTrack.halfWidths.map((h) => h + 1));
            const obstacles = new THREE.Group();
            obstacles.userData.barrierTopY = armco ? new Float32Array(onTrack.count * 2).fill(1e4) : null;
            return createTvDirector(cam, onTrack, null, { loop: true, lowPower, obstacles }).posts;
        };
        for (const lowPower of [false, true]) {
            for (const armco of [false, true]) {
                const where = `${slug}, ${lowPower ? 'phone' : 'desktop'}${armco ? ', the armco' : ''}`;
                const posts = postsOn(slug, lowPower, armco);
                const at = (list, row) => list.find((post) => post.i === Number(row));
                for (const [row, type] of Object.entries(slotTypeAt[slug] ?? {})) {
                    assert.equal(at(posts, row)?.type, type, `${where}, row ${row}: its type`);
                }
                for (const [row, side] of Object.entries(postSideAt[slug] ?? {})) {
                    assert.equal(at(posts, row)?.side, side, `${where}, row ${row}: its side`);
                }
                if (armco) continue;
                const plain = postsOn(`${slug}-unnamed`, lowPower, armco);
                for (const [row, type] of Object.entries(slotTypeAt[slug] ?? {})) {
                    assert.notEqual(at(plain, row)?.type, type, `${where}, row ${row}: the cycle gives ${type} itself (the name changes nothing)`);
                }
                const others = (list) => list.filter((post) => !namedRows(slug).includes(post.i)).map((post) => JSON.stringify(post));
                assert.deepEqual(others(posts), others(plain), `${where}: another slot moved`);
            }
        }
        lines.push(`${slug} ${[...Object.entries(slotTypeAt[slug] ?? {}), ...Object.entries(postSideAt[slug] ?? {})].map(([row, value]) => `${row} ${value}`).join(', ')}`);
    }
    console.log(`  ${lines.join('; ')}`);
});

check('W4.6, a roof on a street circuit: where buildings line the road so that every candidate is blocked, a street circuit (circuit.streetWalls) puts the slot on the nearest roof, ROOF_UP 3 m over its drawn top at the facade point nearest the road, before the heli; a circuit without streetWalls keeps the heli, and so does one of ROOF_OUT (FIX-3: Baku by name; LD-A118 §2 R2-2: Monaco by name)', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    // Two blocks 4–40 m beyond each edge along 300–1300 m of the first straight, 25 m tall (an OSM tag: 0.75 of it).
    const group = new THREE.Group();
    const buildings = new THREE.Object3D();
    const rings = [];
    for (const side of [1, -1]) {
        const ring = [];
        for (const [metres, lateral] of [[300, 4], [1300, 4], [1300, 40], [300, 40]]) {
            const i = Math.round(metres / track.spacing);
            const l = side * (track.halfWidths[i] + lateral);
            ring.push([track.xs[i] + track.nx[i] * l, track.zs[i] + track.nz[i] * l]);
        }
        rings.push(ring);
    }
    buildings.userData.sight = { rings, height: 25 };
    group.add(buildings);
    const street = createTvDirector(cam, track, { streetWalls: true }, { loop: true, obstacles: group }).posts;
    const plain = createTvDirector(cam, track, null, { loop: true, obstacles: group }).posts;
    const inside = (post) => post.i * track.spacing >= 300 && post.i * track.spacing <= 1300;
    const roofs = street.filter((post) => inside(post) && post.type === 'post' && post.y > 18);
    assert.ok(roofs.length >= 2 && roofs.every((post) => post.clear), `${roofs.length} roof lenses`);
    for (const post of roofs) {
        const lateral = (post.x - track.xs[post.i]) * track.nx[post.i] + (post.z - track.zs[post.i]) * track.nz[post.i];
        assert.ok(Math.abs(Math.abs(lateral) - (track.halfWidths[post.i] + 4)) < 0.5, `on the facade line (${lateral.toFixed(1)} m)`);
    }
    const helis = (posts) => posts.filter((post) => inside(post) && post.type === 'heli').length;
    assert.ok(helis(street) < helis(plain), `heli slots: street ${helis(street)}, plain ${helis(plain)}`);
    // FIX-3 (LD-A116 §3) and R2-2 (LD-A118 §2): Baku's one roof slot and Monaco's 1080 m roof read worse than W3-final,
    // so a street circuit named baku or monaco keeps the heli.
    const out = [];
    for (const slug of ['baku', 'monaco']) {
        const named = createTvDirector(cam, stadiumTrack(slug), { streetWalls: true }, { loop: true, obstacles: group }).posts;
        const namedRoofs = named.filter((post) => inside(post) && post.type === 'post' && post.y > 18);
        assert.equal(namedRoofs.length, 0, `${slug}: ${namedRoofs.length} roof lenses`);
        for (const post of roofs) {
            const slot = named.find((other) => other.i === post.i);
            assert.ok(slot === undefined || slot.type === 'heli' || slot.y <= 18, `${slug}: the roof slot at row ${post.i} films ${slot?.type} ${slot?.y.toFixed(1)} m up`);
        }
        out.push(`${slug} (ROOF_OUT): 0 roofs, heli slots on the block ${helis(named)}`);
    }
    console.log(`  ${roofs.length} roof lenses at ${roofs.map((post) => post.y.toFixed(1)).join('/')} m; heli slots on the block: ${helis(plain)} → ${helis(street)}; ${out.join('; ')}`);
});

check('W6 B2, the drawn roof of a house (userData.sight.tops, world metres): the line of sight and the roof lens of W4.6 take it, not the share of `height` that a tag without tops gives', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const postsWith = (sight, circuit = null) => {
        const group = new THREE.Group();
        const houses = new THREE.Object3D();
        houses.userData.sight = sight;
        group.add(houses);
        return createTvDirector(cam, track, circuit, { loop: true, obstacles: group }).posts;
    };
    const open = createTvDirector(cam, track, null, { loop: true }).posts;
    const slot = open.find((post) => post.type === 'post' && post.clear && post.i * track.spacing > 400 && post.i * track.spacing < STRAIGHT);
    const at = (posts) => posts.find((post) => post.i === slot.i);
    // Two houses far off come first, so the lens's own is the third: its roof is tops[2].
    const far = [900, 940].map((out) => [[0, 0], [9, 0], [9, 9], [0, 9]].map(([a, c]) => [track.xs[0] + track.nx[0] * out + a, track.zs[0] + track.nz[0] * out + c]));
    const ring = [[slot.x - 2.5, slot.z - 2.5], [slot.x + 2.5, slot.z - 2.5], [slot.x + 2.5, slot.z + 2.5], [slot.x - 2.5, slot.z + 2.5]];
    const rings = [...far, ring];
    const [low, high] = [slot.y - 4, slot.y + 1];
    assert.notDeepEqual(at(postsWith({ rings, height: 20 })), slot, 'the control: without tops 0.75 of 20 m stands over the lens');
    assert.deepEqual(at(postsWith({ rings, height: 20, tops: [60, 60, low] })), slot, 'a roof under the lens and its lines hides nothing');
    assert.deepEqual(at(postsWith({ rings, height: 8 })), slot, 'the control: without tops 0.75 of 8 m passes under the lens');
    assert.notDeepEqual(at(postsWith({ rings, height: 8, tops: [0, 0, high] })), slot, 'a lens under the drawn roof moves');

    const blocks = [1, -1].map((side) => [[300, 4], [1300, 4], [1300, 40], [300, 40]].map(([metres, lateral]) => {
        const i = Math.round(metres / track.spacing);
        const l = side * (track.halfWidths[i] + lateral);
        return [track.xs[i] + track.nx[i] * l, track.zs[i] + track.nz[i] * l];
    }));
    const lenses = (tops) => postsWith({ rings: blocks, height: 25, tops }, { streetWalls: true })
        .filter((post) => post.type === 'post' && post.i * track.spacing >= 300 && post.i * track.spacing <= 1300 && post.y > 18);
    for (const roof of [22.4, 31]) {
        const own = lenses([roof, roof]);
        assert.ok(own.length > 0 && own.every((post) => Math.abs(post.y - roof - 3) < 0.05), `roof lenses at ${own.map((post) => post.y.toFixed(2)).join('/')} over a roof at ${roof} m`);
    }
});

// ── W7 TV-CAR: the roadside, the raised posts, the fitted lens of the phone's ranges, the car's looks ─────────────
check('W7, the roadside of W6 (the group \'scenery\', merged and untagged): a post whose lens stands in it, or whose car it hides, moves; the same mesh lower than the line, or in a group of another name, moves none', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const postsWith = (name, box) => {
        const group = new THREE.Group();
        const side = new THREE.Group();
        side.name = name;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(...box.size));
        mesh.position.set(...box.at);
        side.add(mesh);
        group.add(side);
        return createTvDirector(cam, track, null, { loop: true, obstacles: group }).posts;
    };
    const open = createTvDirector(cam, track, null, { loop: true }).posts;
    const slot = open.find((post) => post.type === 'post' && post.i * track.spacing > 400 && post.i * track.spacing < STRAIGHT);
    const at = (posts) => posts.find((post) => post.i === slot.i);
    const over = { size: [6, slot.y + 2, 6], at: [slot.x, (slot.y + 2) / 2, slot.z] };
    assert.notDeepEqual(at(postsWith('scenery', over)), slot, 'a lens inside a bank stays');
    assert.deepEqual(at(postsWith('else', over)), slot, 'the control: another group is no roadside');
    // Halfway to the road 90 m back: a tent over the line, then one under it.
    const j = slot.i - Math.round(90 / track.spacing);
    const mid = [(slot.x + track.xs[j]) / 2, (slot.z + track.zs[j]) / 2];
    const line = (slot.y + track.ys[j] + 0.8) / 2;
    for (const [high, moves] of [[line + 1.5, true], [line - 1.5, false]]) {
        const got = at(postsWith('scenery', { size: [6, high, 6], at: [mid[0], high / 2, mid[1]] }));
        assert[moves ? 'notDeepEqual' : 'deepEqual'](got, slot, `a tent ${high.toFixed(1)} m high on a line ${line.toFixed(1)} m up`);
    }
    // A lone trunk, in one square of the index: a moment, no wall, on the line and where the lens stands.
    const square = (v) => Math.floor(v / 2) * 2 + 1;
    for (const [x, z] of [mid, [slot.x, slot.z]]) {
        assert.deepEqual(at(postsWith('scenery', { size: [0.6, slot.y + 4, 0.6], at: [square(x), (slot.y + 4) / 2, square(z)] })), slot, 'a lone trunk moves a post');
    }
});

check('W7, the posts raised by name (TV_GUARD.postUpAt), on each circuit\'s own track data: the named slot stands so many metres higher than under another name, at the same place, and no other slot moves', () => {
    const cam = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
    const table = tvDirectorModule.TV_GUARD.postUpAt;
    assert.ok(table.imola?.[450] === 5, 'Imola\'s 1800 m is on the list');
    for (const slug of Object.keys(table)) {
        const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
        const postsOn = (name) => createTvDirector(cam, prepareTrack({ ...data, slug: name }), { streetWalls: circuitFor(slug).streetWalls }, { loop: true }).posts;
        const [named, plain] = [postsOn(slug), postsOn(`${slug}-unnamed`)];
        for (const [row, up] of Object.entries(table[slug])) {
            const [a, b] = [named, plain].map((posts) => posts.find((post) => post.i === Number(row)));
            assert.ok(a && b && (a.type === 'post' || a.type === 'tcam'), `${slug} row ${row}: a post stands there`);
            if (a.side === b.side) {
                assert.ok(Math.abs(a.y - b.y - up) < 1e-9 && a.x === b.x && a.z === b.z, `${slug} row ${row}: ${(a.y - b.y).toFixed(2)} m higher, not ${up}`);
            }
        }
        const rest = (posts) => posts.filter((post) => !(post.i in table[slug]) && !namedRows(slug).includes(post.i)).map((post) => JSON.stringify(post));
        assert.deepEqual(rest(named), rest(plain), `${slug}: another slot moved`);
    }
});

check('W7, Monaco\'s tunnel on a desktop (TV_GUARD.desktopStillRanges): from the tunnel\'s first metre to its last the bore\'s own cameras film, still ones, and every frame of theirs shows the car; no frame from the car, and nothing changes before the tunnel or on a circuit without the entry', () => {
    const data = JSON.parse(readFileSync(new URL('../../public/game-tracks/monaco.json', import.meta.url), 'utf8'));
    const onTrack = prepareTrack(data);
    const circuit = circuitFor('monaco');
    const [from, to] = tvDirectorModule.TV_GUARD.desktopStillRanges.monaco;
    const run = (fit) => {
        const { rig } = makeRig(cams);
        const camera = new THREE.PerspectiveCamera(48, 16 / 9, EXTERNAL_NEAR, 2200);
        const director = createTvDirector(camera, onTrack, circuit, { rig, loop: true });
        const p = new THREE.Vector3();
        FIT.on = fit;
        director.start(framesAlong(onTrack, () => 45, (1.2 * onTrack.length) / 45));
        const log = lapLog(director, camera, 0);
        for (let k = 0; k * DT * 45 < to + 200; k++) {
            director.update(DT);
            camera.updateMatrixWorld();
            p.set(director.car.x, director.car.y + 0.5, director.car.z).project(camera);
            log.push({ type: director.shot.type, serial: director.cutSerial, metres: director.car.distance, position: camera.position.toArray(), seen: p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1 });
        }
        FIT.on = false;
        rig.dispose();
        return log;
    };
    const log = run(true);
    const bore = log.filter((entry) => entry.metres >= from + 60 && entry.metres < to);
    assert.ok(bore.length > 300 && bore.every((entry) => entry.type === 'tv'), 'the tunnel from fixed cameras');
    const lost = bore.filter((entry) => !entry.seen);
    assert.ok(lost.length === 0, `${lost.length} of ${bore.length} frames in the tunnel without the car (${lost[0]?.metres.toFixed(0)} m)`);
    const beside = (entry) => Math.min(...Array.from({ length: onTrack.count }, (_, i) => Math.hypot(onTrack.xs[i] - entry.position[0], onTrack.zs[i] - entry.position[2]) - onTrack.halfWidths[i]));
    assert.ok(bore.filter((_, k) => k % 60 === 0).every((entry) => beside(entry) < 1.6), 'the lens stands inside the gallery');
    const older = run(false).filter((entry) => entry.metres >= from + 60 && entry.metres < to);
    assert.ok(older.some((entry) => !entry.seen), 'the control: with the older lens the bore\'s cameras lose the car');
});

check('W7, a late cut by name (TV_GUARD.lateAt): the named slot comes on screen only once the car is its metres before it, the camera before it holds until then; every other shot starts and ends as on an unnamed circuit, and under the toggle nothing changes', () => {
    const slug = 'baku';
    const [[row, metres]] = Object.entries(tvDirectorModule.TV_GUARD.lateAt[slug]).map((pair) => pair.map(Number));
    const run = (name, { calm = false, lowPower = false } = {}) => {
        const onTrack = stadiumTrack(name);
        const { rig } = makeRig(cams);
        const { camera, director } = makeDirector(onTrack, rig, null, { lowPower });
        director.start(framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST));
        if (calm) director.setFlickerSafe(true);
        const log = lapLog(director, camera, lapFrames);
        rig.dispose();
        return { log, posts: director.posts, onTrack, post: director.posts.find((post) => post.i === row), spacing: onTrack.spacing };
    };
    const flat = (entry) => JSON.stringify([entry.type, entry.position[0], entry.position[2]]);
    const [named, plain] = [run(slug), run('tv-synthetic')];
    const own = ({ log, post }) => log.filter((entry) => Math.hypot(entry.position[0] - post.x, entry.position[2] - post.z) < 1e-6);
    const at = named.post.i * named.spacing;
    const [first, before] = [own(named)[0], own(plain)[0]];
    assert.ok(at - before.metres > metres + 20, 'the control: unnamed, the slot opens farther out');
    assert.ok(Math.abs(at - first.metres - metres) < 2 * named.spacing, `the slot opens ${(at - first.metres).toFixed(0)} m before it, not ${metres}`);
    const [from, to] = [before.k, first.k];
    assert.ok(named.log.slice(from, to).every((entry) => entry.serial === named.log[from - 1].serial), 'the camera before holds');
    for (let k = 0; k < named.log.length; k++) {
        if ((k < from || k >= to) && plain.log[k].type !== 'heli') assert.equal(flat(named.log[k]), flat(plain.log[k]), `frame ${k}: another shot changed`);
    }
    const pose = ({ log }) => log.map((entry) => JSON.stringify([entry.type, entry.position, entry.quaternion, entry.fov]));
    assert.deepEqual(pose(run('bahrain', { calm: true })), pose(run('tv-synthetic', { calm: true })), 'under the toggle no slot is late');
    // How far past a camera beside the road the car is while it films: on a desktop the hold, on a phone none.
    const past = (options) => Object.keys(tvDirectorModule.TV_GUARD.lateAt).map((name) => {
        const { log, posts, onTrack } = run(name, options);
        return Math.max(...log.map((entry) => {
            const post = entry.type === 'heli' ? undefined : posts.find((one) => Math.hypot(entry.position[0] - one.x, entry.position[2] - one.z) < 1e-6);
            const gone = post ? (((entry.metres - post.i * onTrack.spacing) % onTrack.length) + onTrack.length) % onTrack.length : 0;
            return gone > onTrack.length / 2 ? 0 : gone;
        }));
    });
    const [held, phone] = [past({}), past({ lowPower: true })].map((list) => list.map(Math.round));
    assert.ok(Math.max(...held) > 50, `the control: on a desktop the camera before holds past its pass (${held})`);
    assert.ok(Math.max(...phone) < 30, `a phone holds a camera ${phone} m past its pass`);
});

check('W7, the fitted lens of the phone\'s ranges (TV_GUARD.fit): in a range every frame holds the car, no narrower than the smallest size, from a camera that only cuts, a second apart or more and off the road; a metre range in `out` films as before; the toggle, the desktop and the metres before the first range are untouched', () => {
    const slug = 'monaco';
    const wide = stadiumTrack(slug);
    const ranges = GUARD.phoneStillRanges[slug];
    const inside = (metres, list = ranges) => list.some((from, k) => k % 2 === 0 && metres >= from && metres < list[k + 1]);
    const run = ({ on, lowPower = true, calm = false, out = null, aspect = 844 / 390, onTrack = wide }) => {
        const frames = framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST);
        FIT.on = on;
        const before = FIT.out[slug];
        if (out) FIT.out[slug] = out;
        const { rig } = makeRig(cams);
        const { camera, director } = makeDirector(onTrack, rig, null, { lowPower });
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        director.start(frames);
        if (calm) director.setFlickerSafe(true);
        const log = [];
        const p = new THREE.Vector3();
        for (let k = 0; k < 2 * lapFrames; k++) {
            director.update(DT);
            const { car } = director;
            let [left, right, seen] = [9, -9, true];
            for (const [along, across] of [[2.6, 1], [2.6, -1], [-2.6, 1], [-2.6, -1]]) {
                p.set(car.x + Math.sin(car.heading) * along + Math.cos(car.heading) * across, car.y + 0.5, car.z + Math.cos(car.heading) * along - Math.sin(car.heading) * across).project(camera);
                left = Math.min(left, p.x);
                right = Math.max(right, p.x);
                seen &&= p.z < 1 && Math.abs(p.y) < 1;
            }
            log.push({ k, type: director.shot.type, serial: director.cutSerial, position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov, metres: car.distance, wide: (right - left) / 2, seen: seen && left > -1 && right < 1 });
        }
        rig.dispose();
        FIT.on = false;
        if (before === undefined) delete FIT.out[slug];
        else FIT.out[slug] = before;
        return log;
    };
    const bare = (log) => log.map(({ type, serial, position, quaternion, fov }) => JSON.stringify([type, serial, position, quaternion, fov]));
    const old = run({ on: false });
    for (const aspect of [844 / 390, 390 / 844]) {
        const log = run({ on: true, aspect });
        // The entry frames may still show the shot before the range (the second between two cuts).
        const held = log.filter((entry) => inside(entry.metres) && entry.type === 'tv');
        assert.ok(held.length > 0.9 * log.filter((entry) => inside(entry.metres)).length, 'the fixed cameras film the ranges');
        const lost = held.filter((entry) => !entry.seen);
        const small = held.filter((entry) => entry.wide < 0.9 * Math.min(...FIT.sizes));
        assert.ok(lost.length === 0 && small.length === 0, `aspect ${aspect.toFixed(2)}: ${lost.length} of ${held.length} frames without the car (${lost[0]?.metres.toFixed(0)} m), ${small.length} with a dot`);
        for (let k = 1; k < log.length; k++) {
            if (log[k].type === 'tv' && log[k].serial === log[k - 1].serial) {
                assert.ok(['position', 'quaternion'].every((key) => log[k][key].every((v, i) => v === log[k - 1][key][i])) && log[k].fov === log[k - 1].fov, `frame ${k}: the fixed camera moved, turned or zoomed`);
            }
        }
        const shots = shotsOf(log);
        shots.slice(1, -1).forEach((shot, n) => assert.ok(shot.type !== 'tv' || shots[n + 2].from - shot.from >= Math.round(GUARD.pass.gap / DT) - 1, `a shot of ${((shots[n + 2].from - shot.from) * DT).toFixed(2)} s at frame ${shot.from}`));
    }
    // Two straights 24 m apart: a place 16 m beside one stands on the other.
    const narrow = stadiumTrack(slug, 12);
    const lenses = shotsOf(run({ on: true, onTrack: narrow })).filter((shot) => shot.type === 'tv');
    assert.ok(lenses.length > 4, `${lenses.length} fixed shots between the two straights`);
    for (const { position } of lenses) {
        const off = Math.min(...Array.from(narrow.xs, (x, i) => Math.hypot(x - position[0], narrow.zs[i] - position[2]) - narrow.halfWidths[i]));
        assert.ok(off > 3, `a lens ${off.toFixed(1)} m off the edge of the other straight`);
    }
    const lostBefore = old.filter((entry) => inside(entry.metres) && !entry.seen).length;
    assert.ok(lostBefore > 0.2 * old.filter((entry) => inside(entry.metres)).length, 'the control: the older lens shows no car for a fifth of the ranges');
    const first = old.findIndex((entry) => inside(entry.metres));
    const fitted = run({ on: true });
    assert.deepEqual(bare(fitted).slice(0, first), bare(old).slice(0, first), 'the metres before the first range');
    assert.deepEqual(bare(run({ on: true, out: ranges })), bare(old), 'every range in `out`');
    for (const options of [{ calm: true }, { lowPower: false }, { lowPower: false, calm: true }]) {
        assert.deepEqual(bare(run({ on: true, ...options })), bare(run({ on: false, ...options })), JSON.stringify(options));
    }
});

check('W7, the fitted lens, its place and its hold: no camera stands inside a thing beside the road, a barrier higher than the line hides the car from it, and a picture of another shape (a turned phone, a clip) is framed anew at once', () => {
    const slug = 'monaco';
    const walls = stadiumTrack(slug);
    walls.wallLeft.set(walls.halfWidths.map((half) => half + 1));
    walls.wallRight.set(walls.halfWidths.map((half) => half + 1));
    const wide = 844 / 390;
    const run = ({ obstacles = null, turnAt = null } = {}) => {
        const { rig } = makeRig(cams);
        const { camera, director } = makeDirector(walls, rig, null, { lowPower: true, ...(obstacles ? { obstacles } : {}) });
        const shape = (aspect) => {
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
        };
        shape(wide);
        director.start(framesAlong(walls, () => FAST, (3 * walls.length) / FAST));
        const log = [];
        const p = new THREE.Vector3();
        for (let k = 0; k < lapFrames; k++) {
            if (k === turnAt) shape(1 / wide);
            director.update(DT);
            p.set(director.car.x, director.car.y + 0.5, director.car.z).project(camera);
            log.push({ k, type: director.shot.type, serial: director.cutSerial, position: camera.position.toArray(), metres: director.car.distance, seen: p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1 });
        }
        rig.dispose();
        return log;
    };
    const fixed = (log) => shotsOf(log).filter((shot) => shot.type === 'tv').map((shot) => log[shot.from]);
    const place = ({ position }) => position.map((v) => v.toFixed(3)).join();
    FIT.on = true;
    try {
        const open = run();
        const [, second] = fixed(open);
        const roadside = new THREE.Group();
        const things = new THREE.Group();
        things.name = 'scenery';
        const [x, y, z] = second.position;
        const box = new THREE.Mesh(new THREE.BoxGeometry(6, y + 2, 6));
        box.position.set(x, (y + 2) / 2, z);
        things.add(box);
        roadside.add(things);
        assert.ok(!fixed(run({ obstacles: roadside })).some((entry) => place(entry) === place(second)), 'a fitted lens inside a bank');

        // A barrier 3 m high on both sides, from 60 m before the second shot to its end.
        const barrier = new THREE.Group();
        const end = fixed(open)[2].metres;
        barrier.userData.barrierTopY = Float32Array.from({ length: walls.count * 2 }, (_, n) => {
            const metres = Math.floor(n / 2) * walls.spacing;
            return metres > second.metres - 60 && metres < end ? 3 : 0;
        });
        assert.notDeepEqual(fixed(run({ obstacles: barrier })).map(place), fixed(open).map(place), 'a high barrier changes no fitted shot');

        const turnAt = second.k + Math.round(1.1 / DT);
        const turned = run({ turnAt });
        assert.equal(open[turnAt + 1].serial, second.serial, 'the control: the shot goes on without the turn');
        assert.ok(turned[turnAt + 1].serial > second.serial && turned[turnAt + 1].seen, 'a turned phone keeps the frame of the other shape');
        // `also`: places between the grid's are offered too, on the circuit that names them.
        const step = Math.round(FIT.step / walls.spacing);
        const off = ({ position }) => Array.from(walls.xs, (x, i) => Math.hypot(x - position[0], walls.zs[i] - position[2]));
        const between = (log) => fixed(log).filter((entry) => off(entry).indexOf(Math.min(...off(entry))) % step !== 0);
        assert.equal(between(open).length, 0, 'the control: the grid alone');
        FIT.also[slug] = Array.from({ length: 100 }, (_, n) => second.metres + n * 12);
        assert.ok(between(run()).length > 0, 'a named place is never offered');
    } finally {
        delete FIT.also[slug];
        FIT.on = false;
    }
});

check('W7, the end of a phone\'s range with the fitted lens: the camera on screen films its stretch out past the range\'s last metre, with the car in the picture, then the helicopter comes; no fixed camera comes and goes in about a second there', () => {
    let across = 0;
    FIT.on = true;
    try {
        for (const slug of Object.keys(GUARD.phoneStillRanges)) {
            const walls = stadiumTrack(slug);
            const { rig } = makeRig(cams);
            const { camera, director } = makeDirector(walls, rig, null, { lowPower: true });
            camera.aspect = 844 / 390;
            camera.updateProjectionMatrix();
            director.start(framesAlong(walls, () => FAST, (3 * walls.length) / FAST));
            const log = [];
            const p = new THREE.Vector3();
            for (let k = 0; k < lapFrames; k++) {
                director.update(DT);
                p.set(director.car.x, director.car.y + 0.5, director.car.z).project(camera);
                log.push({ k, type: director.shot.type, serial: director.cutSerial, position: camera.position.toArray(), metres: director.car.distance, seen: p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1 });
            }
            rig.dispose();
            const shots = shotsOf(log);
            for (const end of GUARD.phoneStillRanges[slug].filter((_, k) => k % 2 === 1)) {
                const at = log.findIndex((entry) => entry.metres >= end);
                const n = shots.findIndex((shot) => shot.from < at && shot.to >= at - 1);
                if (at < 1 || shots[n].type !== 'tv' || n + 1 >= shots.length) continue;
                const shot = shots[n];
                const seconds = (shot.to + 1 - shot.from) * DT;
                assert.ok(seconds > 1.4, `${slug}: a fixed shot of ${seconds.toFixed(2)} s at the range's end, ${end} m`);
                assert.ok(log.slice(at, shot.to + 1).every((entry) => entry.seen), `${slug}: the shot past ${end} m loses the car`);
                assert.ok(shots[n + 1].type !== 'tv' && log[shot.to].metres < end + FIT.back, `${slug}: after ${end} m the helicopter films`);
                across += shot.to >= at + 1.5 / DT ? 1 : 0;
            }
        }
    } finally {
        FIT.on = false;
    }
    assert.ok(across > 3, `${across} shots go on past the end of their range`);
});

check('W7, the looks of the camera on the car (TV_GUARD.carLooks): off, every slot films the level T-camera; on, a slot in `pitch` looks down by its degrees from the same place and a slot in `pod` films from the pod, for that slot alone; no place of the lists lies near Monaco\'s tunnel, a roof over the road, or on a street circuit\'s pod', () => {
    const slug = 'monza';
    const onTrack = stadiumTrack(slug);
    const frames = framesAlong(onTrack, () => FAST, (3 * onTrack.length) / FAST);
    const [pitch, pods] = [LOOKS.pitch[slug], LOOKS.pod[slug]];
    const run = (on) => {
        LOOKS.on = on;
        const { rig } = makeRig(cams);
        const { camera, director } = makeDirector(onTrack, rig);
        director.start(frames);
        const log = [];
        const look = new THREE.Vector3();
        const inverse = new THREE.Quaternion();
        for (let k = 0; k < lapFrames; k++) {
            director.update(DT);
            camera.getWorldDirection(look).applyQuaternion(rig.body.getWorldQuaternion(inverse).invert());
            log.push({ type: director.shot.type, serial: director.cutSerial, position: camera.position.toArray(), down: -Math.asin(look.y) * (180 / Math.PI), pose: JSON.stringify([camera.position.toArray(), camera.quaternion.toArray(), camera.fov]) });
        }
        const slots = director.posts.filter((post) => post.type === 'tcam').map((post) => Math.round(post.i * onTrack.spacing));
        rig.dispose();
        LOOKS.on = false;
        return { log, slots };
    };
    const level = run(false);
    const { slots } = level;
    assert.ok(slots.length >= 1, 'the lap has a slot on the car');
    try {
        LOOKS.pitch[slug] = { [slots[0]]: 6 };
        delete LOOKS.pod[slug];
        const same = run(false);
        assert.deepEqual(same.log.map((e) => e.pose), level.log.map((e) => e.pose), 'switched off, the lists change nothing');
        const down = run(true);
        const first = level.log.findIndex((entry) => entry.type === 'tcam');
        const serial = level.log[first].serial;
        level.log.forEach((entry, k) => {
            const now = down.log[k];
            if (entry.type === 'tcam' && entry.serial === serial) {
                assert.ok(now.type === 'tcam' && now.position.every((v, i) => v === entry.position[i]) && Math.abs(now.down - entry.down - 6) < 1e-6, `frame ${k}: ${(now.down - entry.down).toFixed(3)} degrees down`);
            } else {
                assert.equal(now.pose, entry.pose, `frame ${k}: another shot changed`);
            }
        });
        delete LOOKS.pitch[slug];
        LOOKS.pod[slug] = [slots[0]];
        const pod = run(true);
        level.log.forEach((entry, k) => {
            if (entry.type === 'tcam' && entry.serial === serial) assert.equal(pod.log[k].type, 'pod', `frame ${k}`);
            else assert.equal(pod.log[k].pose, entry.pose, `frame ${k}: another shot changed`);
        });
    } finally {
        for (const [table, was] of [[LOOKS.pitch, pitch], [LOOKS.pod, pods]]) {
            if (was === undefined) delete table[slug];
            else table[slug] = was;
        }
    }
    // A slot films from 170 m before it to 25 m past it.
    const closed = { monaco: [[1095, 1500]], shanghai: [[5021, 5424]], yas_marina: [[1106, 1500]] };
    for (const [name, places] of [...Object.entries(LOOKS.pitch).map(([s, at]) => [s, Object.keys(at).map(Number)]), ...Object.entries(LOOKS.pod)]) {
        for (const metres of places) {
            assert.ok((closed[name] ?? []).every(([from, to]) => metres + 25 < from || metres - 170 > to), `${name} ${metres} m lies under a roof`);
        }
    }
    for (const name of Object.keys(LOOKS.pod)) assert.ok(circuitFor(name).streetWalls !== true, `${name}: the pod on a street circuit`);
    assert.equal(SHIPPED.looks, true, 'the looks are on as shipped');
    assert.ok(Object.values(LOOKS.pitch).flatMap(Object.values).every((down) => down === 10), 'ten degrees');
    for (const [name, metres] of [['baku', 2700], ['baku', 4680], ['imola', 2700], ['spa', 2700]]) assert.ok(!(metres in LOOKS.pitch[name]), `${name} ${metres} m failed its read: level`);
});

// ── Allocation: 10,000 updates a chunk, held in each shot type ─────────────
{
    const self = fileURLToPath(import.meta.url);
    /**
     * Bytes per frame in a fresh child (TurboFan only, the young generation
     * pinned); re-probed up to `attempts` processes while over `atMost`, the
     * lowest kept (one process's JIT decisions can box a double per call).
     */
    const probe = (mode, atMost = Infinity, attempts = 3) => {
        let lowest = Infinity;
        for (let attempt = 0; attempt < attempts && (attempt === 0 || lowest > atMost); attempt++) {
            const child = spawnSync(process.execPath, [
                '--no-maglev',
                '--expose-gc',
                `--min-semi-space-size=${PROBE_SEMI_SPACE_MB}`,
                `--max-semi-space-size=${PROBE_SEMI_SPACE_MB}`,
                self,
                ALLOCATION_PROBE_FLAG,
                mode,
            ], { encoding: 'utf8' });
            assert.equal(child.status, 0, `allocation probe (${mode}) failed:\n${child.stderr}`);
            const scavenges = Number(/young-gc (\d+)/.exec(child.stderr)?.[1]);
            assert.equal(scavenges, 0, `${mode}: ${scavenges} young-generation GCs inside the measured chunks (the reading would wrap)`);
            lowest = Math.min(lowest, JSON.parse(child.stdout).median);
        }
        return lowest;
    };
    const measured = {};
    measured.prologue = probe('prologue');
    for (const type of CAR_TYPES) measured[type] = probe(type, measured.prologue + 12);
    for (const type of ['tv', 'heli', 'low', 'calm', 'phone']) measured[type] = probe(type, measured.prologue + 100);
    measured.leak = probe('leak');
    const types = ['prologue', ...CAR_TYPES, 'tv', 'heli', 'low', 'calm', 'phone'];
    check(`allocation over 10,000 updates in each shot type, B/frame (young generation pinned): ${types.map((type) => `${type} ${measured[type].toFixed(1)}`).join(', ')} (leak control ${measured.leak.toFixed(1)})`, () => {
        assert.ok(measured.leak - measured.tcam >= 12, `the probe sees one small object a frame over the tcam hold (${measured.leak.toFixed(1)} vs ${measured.tcam.toFixed(1)} B)`);
        const cheapestTrackside = Math.min(measured.tv, measured.heli, measured.low);
        for (const type of CAR_TYPES) {
            const own = measured[type] - measured.prologue;
            assert.ok(own < 12, `${type}: the car shot adds ${own.toFixed(1)} B/frame to the replay prologue (under one boxed double)`);
            assert.ok(measured[type] < cheapestTrackside, `${type}: ${measured[type].toFixed(1)} B/frame vs the cheapest trackside shot ${cheapestTrackside.toFixed(1)}`);
        }
        // Wave 4's code, pinned against a regression: replayDriver.sample and the drivetrain (the
        // prologue), the operator's trackside spring, zoom and lookAt (each trackside type's own share).
        assert.ok(measured.prologue <= 300, `the replay prologue (replayDriver + drivetrain): ${measured.prologue.toFixed(1)} B/frame (ceiling 300)`);
        // W3a: the flicker-safe heli (setFlickerSafe) and the phone path's (options.lowPower), each slot swapped without
        // a cut, under the same ceiling.
        for (const type of ['tv', 'heli', 'low', 'calm', 'phone']) {
            const own = measured[type] - measured.prologue;
            assert.ok(own <= 100, `${type} (wave 4 code): ${own.toFixed(1)} B/frame over the prologue (ceiling 100)`);
        }
    });
}

main.rig.dispose();
if (failures.length > 0) {
    console.log(`\ntv director: ${checks} checks passed, ${failures.length} failed (TVD_SELFTEST_KEEP_GOING): ${failures.map((name) => name.slice(0, 70)).join(' | ')}`);
    process.exit(1);
}
console.log(`\ntv director: ${checks} checks passed.`);

/**
 * The probe child's frame: a director held in one shot type (a seek back to
 * where that shot began whenever it ends, at quarter speed), the leak control
 * (the tcam hold plus one small object a frame), or the prologue control (the
 * replay driver, rig and drivetrain alone over the tcam hold's stretch).
 *
 * @param {string} mode  A shot type, 'calm' (the flicker-safe heli), 'phone' (the phone path's heli), 'leak' or
 *        'prologue'
 * @returns {(i: number) => void}
 */
function probeFrame(mode) {
    const probeTrack = stadiumTrack();
    const frames = framesAlong(probeTrack, () => FAST, (2 * probeTrack.length) / FAST);
    const { rig } = makeRig(contractCams());
    const { director } = makeDirector(probeTrack, rig, null, { lowPower: mode === 'phone' });
    director.start(frames);
    director.setSpeed(0.25);
    // LD-A121 R3-1: the pod films only when setCamera('pod') forces it (held from the first frame, so warmed below).
    const forcedPod = mode === 'pod';
    if (forcedPod) {
        director.setCamera('pod');
    }
    // The leak control: the 'tcam' hold plus one small object a frame.
    const leak = mode === 'leak';
    const prologue = mode === 'prologue';
    // 'calm': the flicker-safe level (setFlickerSafe): one heli over the whole lap, or (TV_GUARD.toggle 'still',
    // W3a TVD-2) the fixed cameras, filed as 'tv' shots.
    const calm = mode === 'calm';
    const type = leak || prologue ? 'tcam' : calm ? (GUARD.toggle === 'still' ? 'tv' : 'heli') : mode === 'phone' ? 'heli' : mode;
    if (calm) {
        director.setFlickerSafe(true);
    }
    const kept = new Array(1024).fill(null);
    let held = -1;
    for (let k = 0; k < 40000 && held < 0; k++) {
        director.update(DT);
        if (director.shot.type === type) held = director.progress();
    }
    if (held < 0) {
        throw new Error(`no ${type} shot`);
    }
    if (calm || mode === 'phone' || forcedPod) {
        // The W3a heli is held from the first frame: warm the code (the other types warm while the loop above
        // looks for their first shot), or its unoptimised first chunk scavenges inside the measurement.
        for (let k = 0; k < PROBE_WARMUP; k++) {
            director.update(DT);
            if (director.shot.type !== type) director.seek(held);
        }
    }
    if (prologue) {
        // What every replay frame runs before the camera (tvDirector.update):
        // the replay driver on the same stretch at quarter speed, the rig and
        // the scratch drivetrain; the replay time is a double passed to sample.
        const driver = createReplayDriver(probeTrack, null);
        const car = createReplayOut();
        const drivetrain = createDrivetrain(false);
        const from = held * (frames.length / FRAME_STRIDE - 1);
        const clock = new Float64Array([from]);
        return () => {
            clock[0] += DT * 60 * 0.25;
            if (clock[0] > from + 180) {
                clock[0] = from;
                driver.reset();
            }
            driver.sample(frames, clock[0], car);
            driver.applyToRig(rig, car, DT);
            updateDrivetrain(drivetrain, car.vForward, car.throttle, DT);
        };
    }
    return (i) => {
        director.update(DT);
        if (director.shot.type !== type) {
            director.seek(held);
        }
        if (leak) {
            kept[i & 1] = { i };
        }
    };
}
